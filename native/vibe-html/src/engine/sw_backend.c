// Software raster backend (sw_backend.h). It mirrors gl_backend.c item by item: every
// primitive is emitted as the same quads (two triangles each, sampled at pixel centres like
// GL rasterization) with the same per-pixel parametrisation, and the per-pixel math is
// shaders/html_ui.frag in C. Differences from the GL backend, all on the side of the
// analytic result: clips other than plain rects are anti-aliased coverage masks (GL falls
// back to an aliased stencil for nested, rotated or mixed-radius clips), blur() is an exact
// separable Gaussian (GL: a 7-tap approximation plus downsampling), and the group composites
// work on pixels directly instead of through textured quads.
//
// Targets are premultiplied RGBA8, like the GL framebuffer and FBO pool; blending is
// source-over on premultiplied colors (GL_ONE, GL_ONE_MINUS_SRC_ALPHA).
//
// Threads: each submit is split into horizontal bands that worker backends draw in parallel,
// every band replaying the whole list under a band scissor (culling drops what misses it).
// A group's layer is sized to the band plus its filter reach, so blurs and shadows match the
// single-threaded result. The image resolvers and mip chain builds run under one lock. A
// backdrop-filter reads pixels across its band edge that a neighbour may still be drawing.
#include "sw_backend.h"

#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "css_values.h"
#include "vh_tex.h"

#define SWB_MAX_CLIPS 64
#define SWB_MAX_XFORMS 64
#define SWB_MAX_GROUPS 32
#define SWB_MAX_POLY 256
#define SWB_GRADIENT_W 1024
#define SWB_CULL_PAD 2.0f
#define SWB_PROJ_MAX 4096
#define SWB_MAX_THREADS 32
#define SWB_BAND_ROWS 48

typedef struct {
    uint8_t *px;
    int w, h, stride;
    float ox, oy;               // device-space origin of pixel (0, 0)
    int owned;                  // px is ours (offscreen layer)
} Target;

// Mutable clip state; frames snapshot it so POP restores it. The scissor is a float rect in
// target px applied with floor / ceil (GL glScissor); `mask` is the anti-aliased coverage of
// every non-rect clip so far, one byte per pixel of the scissor box it was made for (origin
// mx, my, row length mw; later scissors only shrink inside it), NULL when there is none.
typedef struct {
    int sc_on;
    float sc[4];
    uint8_t *mask;
    int mx, my, mw, mh;
} ClipState;

typedef struct {
    ClipState saved;
    Mat2D saved_xform;
    int saved_n_xform;
    uint8_t *own_mask;          // mask allocated by this frame (freed at its pop)
} ClipFrame;

typedef struct {
    int fast, skip;
    float opacity;
    DlGroup group;
    Target saved_target;
    ClipState saved_clip;
    Mat2D saved_xform;
    int saved_n_xform;
    float saved_opacity_mul;
    Target content;
    Target mask;                // masked groups: the mask layer (px NULL until DL_MASK_BEGIN)
    int in_mask;
    int bx, by;                 // content pixel (0, 0) in the saved target
    float pk;                   // projective: device px per local px of the content
    DlRect prect;               // projective: local rect rendered
} GroupFrame;

// One primitive's shading inputs (the GL vertex payload) plus its derivatives.
typedef struct {
    int mode;
    float col[4];               // premultiplied, 0..1
    float p0[4], p1[4], p2[4];
    VhTexData *tex;
    int nearest;
    const uint8_t *lut;         // gradient: SWB_GRADIENT_W premultiplied RGBA8 texels
    const uint8_t (*gamma)[256]; // glyphs: the text gamma table
    float dudx, dudy, dvdx, dvdy;
    float lpx;                  // local units per pixel (html_ui.frag local_px), per triangle
    int aniso;                  // anisotropic map: edge AA from the distance gradient
    int lod;                    // image mip level, per triangle
} Prim;

enum {
    MODE_SOLID = 0,
    MODE_RRECT = 1,
    MODE_IMAGE = 2,
    MODE_GLYPH = 3,
    MODE_GRADIENT = 4,
    MODE_SHADOW = 5,
    MODE_BORDER = 6,
    MODE_SHADOW_INSET = 9
};

struct SwBackend {
    SwbImageResolver image_resolver;
    void *image_resolver_user;
    SwbLazyImageResolver lazy_resolver;
    void *lazy_resolver_user;
    uint8_t gamma[8][256];

    int in_frame;
    float scale;
    Target root;
    Target target;

    Mat2D xform;
    Mat2D xform_stack[SWB_MAX_XFORMS];
    int n_xform;

    ClipState clip;
    ClipFrame clips[SWB_MAX_CLIPS];
    int n_clips;

    GroupFrame groups[SWB_MAX_GROUPS];
    int n_groups;
    float opacity_mul;
    int skip_depth;

    uint8_t lut[SWB_GRADIENT_W * 4];
    SwbStats stats, frame;

    int threads;                // raster threads (1 = draw on the caller's thread)
    int is_worker;
    SwBackend *workers[SWB_MAX_THREADS];
};

// Serializes what the bands share: the engine's image cache (resolvers decode, rasterize and
// touch entries) and lazily built mip chains.
static pthread_mutex_t g_shared_lock = PTHREAD_MUTEX_INITIALIZER;

// ---------------------------------------------------------------------------
// small math
// ---------------------------------------------------------------------------

static float clampf(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }
static float maxf(float a, float b) { return a > b ? a : b; }
static float minf(float a, float b) { return a < b ? a : b; }

static void xf_point(const Mat2D *m, float x, float y, float *ox, float *oy) {
    *ox = m->a * x + m->c * y + m->e;
    *oy = m->b * x + m->d * y + m->f;
}

static Mat2D mat_mul(const Mat2D *cur, const Mat2D *m) {
    Mat2D r;
    r.a = cur->a * m->a + cur->c * m->b;
    r.b = cur->b * m->a + cur->d * m->b;
    r.c = cur->a * m->c + cur->c * m->d;
    r.d = cur->b * m->c + cur->d * m->d;
    r.e = cur->a * m->e + cur->c * m->f + cur->e;
    r.f = cur->b * m->e + cur->d * m->f + cur->f;
    return r;
}

static int mat_axis_aligned(const Mat2D *m) {
    return fabsf(m->b) < 1e-5f && fabsf(m->c) < 1e-5f && m->a > 0.0f && m->d > 0.0f;
}

static float css_len(CssLength l, float ref) { return css_len_value(&l, ref); }

// Straight CssColor -> premultiplied, quantized to 8 bits like the GL vertex color.
static void color_premul(CssColor c, float opacity, float out[4]) {
    const float a = clampf((float) c.a / 255.0f * opacity, 0.0f, 1.0f);
    out[0] = (float) (uint8_t) (c.r * a + 0.5f) / 255.0f;
    out[1] = (float) (uint8_t) (c.g * a + 0.5f) / 255.0f;
    out[2] = (float) (uint8_t) (c.b * a + 0.5f) / 255.0f;
    out[3] = (float) (uint8_t) (a * 255.0f + 0.5f) / 255.0f;
}

static int color_visible(CssColor c) { return c.a != 0; }

static void set4(float *d, float a, float b, float c, float e) { d[0] = a; d[1] = b; d[2] = c; d[3] = e; }

// CSS px in the current local space -> target px.
static void to_target(const SwBackend *b, float x, float y, float *tx, float *ty) {
    float dx, dy;
    xf_point(&b->xform, x, y, &dx, &dy);
    *tx = dx * b->scale - b->target.ox;
    *ty = dy * b->scale - b->target.oy;
}

static void local_rect_bounds(const SwBackend *b, DlRect r, float out[4]) {
    const float xs[4] = {r.x, r.x + r.w, r.x + r.w, r.x};
    const float ys[4] = {r.y, r.y, r.y + r.h, r.y + r.h};
    out[0] = out[1] = 1e30f;
    out[2] = out[3] = -1e30f;
    for (int i = 0; i < 4; i++) {
        float tx, ty;
        to_target(b, xs[i], ys[i], &tx, &ty);
        out[0] = minf(out[0], tx); out[1] = minf(out[1], ty);
        out[2] = maxf(out[2], tx); out[3] = maxf(out[3], ty);
    }
}

static float aa_pad(const SwBackend *b) {
    const float k = sqrtf(fabsf(b->xform.a * b->xform.d - b->xform.b * b->xform.c)) * b->scale;
    return k > 1e-6f ? 1.0f / k : 0.0f;
}

static int xform_axis_aligned(const SwBackend *b) {
    return fabsf(b->xform.b) < 1e-6f && fabsf(b->xform.c) < 1e-6f;
}

static void target_rect(const SwBackend *b, DlRect r, float out[4]) {
    float x0, y0, x1, y1;
    to_target(b, r.x, r.y, &x0, &y0);
    to_target(b, r.x + r.w, r.y + r.h, &x1, &y1);
    out[0] = minf(x0, x1); out[1] = minf(y0, y1);
    out[2] = maxf(x0, x1); out[3] = maxf(y0, y1);
}

static float group_device_scale(const SwBackend *b) {
    const float k = sqrtf(fabsf(b->xform.a * b->xform.d - b->xform.b * b->xform.c)) * b->scale;
    return k > 1e-6f ? k : b->scale;
}

// ---------------------------------------------------------------------------
// targets and clip state
// ---------------------------------------------------------------------------

static int target_alloc(Target *t, int w, int h, float ox, float oy) {
    memset(t, 0, sizeof(*t));
    if (w <= 0 || h <= 0) return 0;
    t->px = calloc((size_t) w * (size_t) h, 4);
    if (!t->px) return 0;
    t->w = w;
    t->h = h;
    t->stride = w * 4;
    t->ox = ox;
    t->oy = oy;
    t->owned = 1;
    return 1;
}

static void target_free(Target *t) {
    if (t->owned) free(t->px);
    memset(t, 0, sizeof(*t));
}

// Integer scissor box of the current clip, inside the target: x0, y0, x1, y1 (exclusive).
static void clip_box(const SwBackend *b, int out[4]) {
    out[0] = 0; out[1] = 0; out[2] = b->target.w; out[3] = b->target.h;
    if (b->clip.sc_on) {
        if (b->clip.sc[2] <= b->clip.sc[0] || b->clip.sc[3] <= b->clip.sc[1]) {
            out[2] = out[0]; out[3] = out[1];
            return;
        }
        const int x0 = (int) floorf(b->clip.sc[0]), y0 = (int) floorf(b->clip.sc[1]);
        const int x1 = (int) ceilf(b->clip.sc[2]), y1 = (int) ceilf(b->clip.sc[3]);
        if (x0 > out[0]) out[0] = x0;
        if (y0 > out[1]) out[1] = y0;
        if (x1 < out[2]) out[2] = x1;
        if (y1 < out[3]) out[3] = y1;
    }
    if (b->clip.mask) {
        if (b->clip.mx > out[0]) out[0] = b->clip.mx;
        if (b->clip.my > out[1]) out[1] = b->clip.my;
        if (b->clip.mx + b->clip.mw < out[2]) out[2] = b->clip.mx + b->clip.mw;
        if (b->clip.my + b->clip.mh < out[3]) out[3] = b->clip.my + b->clip.mh;
    }
    if (out[2] < out[0]) out[2] = out[0];
    if (out[3] < out[1]) out[3] = out[1];
}

static void intersect_scissor(SwBackend *b, const float r[4]) {
    if (!b->clip.sc_on) {
        memcpy(b->clip.sc, r, sizeof(float) * 4);
        b->clip.sc_on = 1;
    } else {
        b->clip.sc[0] = maxf(b->clip.sc[0], r[0]);
        b->clip.sc[1] = maxf(b->clip.sc[1], r[1]);
        b->clip.sc[2] = minf(b->clip.sc[2], r[2]);
        b->clip.sc[3] = minf(b->clip.sc[3], r[3]);
    }
    if (b->clip.sc[2] < b->clip.sc[0]) b->clip.sc[2] = b->clip.sc[0];
    if (b->clip.sc[3] < b->clip.sc[1]) b->clip.sc[3] = b->clip.sc[1];
}

// Source-over of one premultiplied color (0..1, coverage folded in) onto a target pixel.
static inline void blend_px(uint8_t *d, const float s[4]) {
    const float k = 1.0f - s[3];
    for (int c = 0; c < 4; c++) {
        const float v = s[c] * 255.0f + (float) d[c] * k;
        d[c] = (uint8_t) (v >= 255.0f ? 255 : v <= 0.0f ? 0 : (int) (v + 0.5f));
    }
}

// Clip coverage (0..1) of a target pixel already inside the scissor box.
static inline float clip_cov(const SwBackend *b, int x, int y) {
    return b->clip.mask ? (float) b->clip.mask[(size_t) (y - b->clip.my) * (size_t) b->clip.mw + (size_t) (x - b->clip.mx)] / 255.0f : 1.0f;
}

static inline void put_px(SwBackend *b, int x, int y, float s[4]) {
    if (s[3] <= 0.0f && s[0] <= 0.0f && s[1] <= 0.0f && s[2] <= 0.0f) return;
    float k = clip_cov(b, x, y);
    if (k <= 0.0f) return;
    if (k < 1.0f) for (int c = 0; c < 4; c++) s[c] *= k;
    if (s[3] <= 0.0f && s[0] <= 0.0f && s[1] <= 0.0f && s[2] <= 0.0f) return;
    blend_px(b->target.px + (size_t) y * (size_t) b->target.stride + (size_t) x * 4, s);
    b->frame.pixels++;
}

// ---------------------------------------------------------------------------
// html_ui.frag in C
// ---------------------------------------------------------------------------

static float sd_rrect(float px, float py, float hx, float hy, const float r[4]) {
    float rr = px < 0.0f ? (py < 0.0f ? r[0] : r[3]) : (py < 0.0f ? r[1] : r[2]);
    rr = minf(rr, minf(hx, hy));
    const float qx = fabsf(px) - hx + rr, qy = fabsf(py) - hy + rr;
    if (qx <= 0.0f && qy <= 0.0f) return maxf(qx, qy) - rr;   // inside: no square root
    const float mx = maxf(qx, 0.0f), my = maxf(qy, 0.0f);
    return minf(maxf(qx, qy), 0.0f) + sqrtf(mx * mx + my * my) - rr;
}

static float aa(float d, float px) { return clampf(0.5f - d / maxf(px, 1e-4f), 0.0f, 1.0f); }

static float rect_coverage(const float r[4], float x, float y) {
    const float cx = clampf(minf(x - r[0], r[2] - x) + 0.5f, 0.0f, 1.0f);
    const float cy = clampf(minf(y - r[1], r[3] - y) + 0.5f, 0.0f, 1.0f);
    return cx * cy;
}

static float erf1(float x) {
    const float s = x < 0.0f ? -1.0f : 1.0f, a = fabsf(x);
    float t = 1.0f + (0.278393f + (0.230389f + 0.078108f * (a * a)) * a) * a;
    t *= t;
    return s - s / (t * t);
}

static float gaussian(float x, float sigma) {
    return expf(-(x * x) / (2.0f * sigma * sigma)) / (2.5066282746f * sigma);
}

static float shadow_x(float x, float y, float sigma, float corner, float hx, float hy) {
    const float delta = minf(hy - corner - fabsf(y), 0.0f);
    const float curved = hx - corner + sqrtf(maxf(0.0f, corner * corner - delta * delta));
    const float k = 0.70710678f / sigma;
    return (0.5f + 0.5f * erf1((x + curved) * k)) - (0.5f + 0.5f * erf1((x - curved) * k));
}

static float rrect_shadow(float px, float py, float hx, float hy, const float r[4], float sigma) {
    float corner = px < 0.0f ? (py < 0.0f ? r[0] : r[3]) : (py < 0.0f ? r[1] : r[2]);
    corner = minf(corner, minf(hx, hy));
    const float low = py - hy, high = py + hy;
    const float start = clampf(-3.0f * sigma, low, high), end = clampf(3.0f * sigma, low, high);
    const float step = (end - start) / 4.0f;
    float y = start + step * 0.5f, value = 0.0f;
    for (int i = 0; i < 4; i++) {
        value += shadow_x(px, py - y, sigma, corner, hx, hy) * gaussian(y, sigma) * step;
        y += step;
    }
    return value;
}

static float shadow_coverage(float px, float py, float hx, float hy, const float r[4], float sigma, float lpx) {
    if (sigma < 0.05f) return aa(sd_rrect(px, py, hx, hy, r), lpx);
    return rrect_shadow(px, py, hx, hy, r, sigma);
}

static float edge_pattern(float style, float s, float t, float w, float period, float px) {
    if (style < 1.5f) return 1.0f;
    if (style < 2.5f) {
        const float f = s - period * floorf(s / period);
        const float d = maxf(-f, f - period * 0.6f);
        return aa(d, px);
    }
    const float k = floorf(s / period);
    const float sc = (k + 0.5f) * period;
    const float dx = s - sc;
    return aa(sqrtf(dx * dx + t * t) - 0.5f * w, px);
}

// Bilinear sample (clamp to edge) of level `lvl`, uv in 0..1; premultiplied RGBA 0..1 for
// RGBA8 textures (premultiplying each tap before interpolation when `premul` is set so
// straight-alpha transparent edges do not fringe), the coverage in [0] for R8 ones.
static void tex_sample(VhTexData *t, int lvl, int nearest, int premul, float u, float v, float out[4]) {
    int w = t->w, h = t->h;
    const uint8_t *p = t->level[0];
    if (lvl > 0) {
        const uint8_t *q = vh_tex_level(t, lvl, &w, &h);
        if (q) p = q;
        else { w = t->w; h = t->h; }
    }
    const int bpp = (int) t->fmt;
    if (nearest) {
        int x = (int) floorf(u * (float) w), y = (int) floorf(v * (float) h);
        x = x < 0 ? 0 : x >= w ? w - 1 : x;
        y = y < 0 ? 0 : y >= h ? h - 1 : y;
        const uint8_t *s = p + ((size_t) y * (size_t) w + (size_t) x) * (size_t) bpp;
        for (int c = 0; c < bpp; c++) out[c] = (float) s[c] / 255.0f;
        if (premul && bpp == 4) { out[0] *= out[3]; out[1] *= out[3]; out[2] *= out[3]; }
        return;
    }
    const float fx = u * (float) w - 0.5f, fy = v * (float) h - 0.5f;
    const float x0f = floorf(fx), y0f = floorf(fy);
    const float ax = fx - x0f, ay = fy - y0f;
    int x0 = (int) x0f, y0 = (int) y0f, x1 = x0 + 1, y1 = y0 + 1;
    x0 = x0 < 0 ? 0 : x0 >= w ? w - 1 : x0;
    x1 = x1 < 0 ? 0 : x1 >= w ? w - 1 : x1;
    y0 = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0;
    y1 = y1 < 0 ? 0 : y1 >= h ? h - 1 : y1;
    const uint8_t *a = p + ((size_t) y0 * (size_t) w + (size_t) x0) * (size_t) bpp;
    const uint8_t *bb = p + ((size_t) y0 * (size_t) w + (size_t) x1) * (size_t) bpp;
    const uint8_t *c = p + ((size_t) y1 * (size_t) w + (size_t) x0) * (size_t) bpp;
    const uint8_t *d = p + ((size_t) y1 * (size_t) w + (size_t) x1) * (size_t) bpp;
    if (premul && bpp == 4) {
        const float w00 = (1.0f - ax) * (1.0f - ay), w10 = ax * (1.0f - ay);
        const float w01 = (1.0f - ax) * ay, w11 = ax * ay;
        const float aa0 = (float) a[3] / 255.0f, ab0 = (float) bb[3] / 255.0f;
        const float ac0 = (float) c[3] / 255.0f, ad0 = (float) d[3] / 255.0f;
        for (int k = 0; k < 3; k++) {
            out[k] = ((float) a[k] * aa0 * w00 + (float) bb[k] * ab0 * w10 +
                      (float) c[k] * ac0 * w01 + (float) d[k] * ad0 * w11) / 255.0f;
        }
        out[3] = aa0 * w00 + ab0 * w10 + ac0 * w01 + ad0 * w11;
        return;
    }
    for (int k = 0; k < bpp; k++) {
        const float top = (float) a[k] + ((float) bb[k] - (float) a[k]) * ax;
        const float bot = (float) c[k] + ((float) d[k] - (float) c[k]) * ax;
        out[k] = (top + (bot - top) * ay) / 255.0f;
    }
}

// Skia's floored mip level (html_ui.frag sample_image).
static int image_lod(const Prim *p) {
    if (p->nearest || !(p->tex->flags & VH_TEX_SMOOTH)) return 0;
    const float w = (float) p->tex->w, h = (float) p->tex->h;
    const float rx = w * sqrtf(p->dudx * p->dudx + p->dudy * p->dudy);
    const float ry = h * sqrtf(p->dvdx * p->dvdx + p->dvdy * p->dvdy);
    const float rho = maxf(rx, ry);
    int lod = (int) floorf(log2f(maxf(rho, 1e-6f)) + 1e-4f);
    if (lod < 0) lod = 0;
    if (lod >= VH_TEX_MAX_LEVELS) lod = VH_TEX_MAX_LEVELS - 1;
    int maxl = 0;
    for (int s = p->tex->w > p->tex->h ? p->tex->w : p->tex->h; s > 1; s >>= 1) maxl++;
    return lod > maxl ? maxl : lod;
}

static float local_px(const Prim *p) { return p->lpx; }

// html_ui.frag edge_px: under an anisotropic map, the screen gradient of the distance field.
static int anisotropic(const Prim *p) {
    const float lx = sqrtf(p->dudx * p->dudx + p->dudy * p->dudy);
    const float ly = sqrtf(p->dvdx * p->dvdx + p->dvdy * p->dvdy);
    return fabsf(lx - ly) > 0.02f * maxf(lx, ly);
}

static float rrect_d(const Prim *p, float u, float v) { return sd_rrect(u, v, p->p1[0], p->p1[1], p->p0); }

static void border_inner(const Prim *p, float *ihx, float *ihy, float *icx, float *icy, float ir[4]) {
    const float *w = p->p2;
    *ihx = p->p1[0] - 0.5f * (w[3] + w[1]);
    *ihy = p->p1[1] - 0.5f * (w[0] + w[2]);
    *icx = 0.5f * (w[3] - w[1]);
    *icy = 0.5f * (w[0] - w[2]);
    ir[0] = maxf(p->p0[0] - maxf(w[0], w[3]), 0.0f);
    ir[1] = maxf(p->p0[1] - maxf(w[0], w[1]), 0.0f);
    ir[2] = maxf(p->p0[2] - maxf(w[2], w[1]), 0.0f);
    ir[3] = maxf(p->p0[3] - maxf(w[2], w[3]), 0.0f);
}

static float border_id(const Prim *p, float u, float v) {
    float ihx, ihy, icx, icy, ir[4];
    border_inner(p, &ihx, &ihy, &icx, &icy, ir);
    return sd_rrect(u - icx, v - icy, maxf(ihx, 1e-4f), maxf(ihy, 1e-4f), ir);
}

typedef float (*DistFn)(const Prim *p, float u, float v);

static float edge_px_of(const Prim *p, DistFn fn, float d, float u, float v, float px) {
    if (!p->aniso) return px;
    const float gx = fn(p, u + p->dudx, v + p->dvdx) - d;
    const float gy = fn(p, u + p->dudy, v + p->dvdy) - d;
    return maxf(sqrtf(gx * gx + gy * gy), 1e-4f);
}


// Premultiplied color with coverage at target point (x, y), local parameters (u, v).
static void shade(const Prim *p, float x, float y, float u, float v, float out[4]) {
    float cov = 1.0f;
    memcpy(out, p->col, sizeof(float) * 4);
    switch (p->mode) {
        case MODE_RRECT: {
            const float d = rrect_d(p, u, v);
            cov = aa(d, edge_px_of(p, rrect_d, d, u, v, local_px(p)));
            break;
        }
        case MODE_IMAGE: {
            float t[4];
            tex_sample(p->tex, p->lod, p->nearest, p->p0[0] > 0.5f, u, v, t);
            for (int c = 0; c < 4; c++) out[c] = t[c] * p->col[c];
            if (p->p0[1] > 0.5f) cov = rect_coverage(p->p2, x, y);
            break;
        }
        case MODE_GLYPH: {
            float t[4];
            tex_sample(p->tex, 0, 0, 0, u, v, t);
            const float a = p->col[3];
            float lum = 0.0f;
            if (a > 1e-5f) lum = (0.299f * p->col[0] + 0.587f * p->col[1] + 0.114f * p->col[2]) / a;
            const int row = (int) floorf(clampf(lum, 0.0f, 1.0f) * 7.0f + 0.5f);
            int idx = (int) (t[0] * 255.0f + 0.5f);
            idx = idx < 0 ? 0 : idx > 255 ? 255 : idx;
            cov = (float) p->gamma[row][idx] / 255.0f;
            break;
        }
        case MODE_GRADIENT: {
            float t;
            if (p->p0[0] < 0.5f) t = 0.5f + ((u - p->p1[0]) * p->p0[1] + (v - p->p1[1]) * p->p0[2]) * p->p0[3];
            else {
                const float dx = (u - p->p1[0]) * p->p0[1], dy = (v - p->p1[1]) * p->p0[2];
                t = sqrtf(dx * dx + dy * dy);
            }
            const float f = clampf(t, 0.0f, 1.0f) * (float) (SWB_GRADIENT_W - 1);
            int i0 = (int) floorf(f);
            const float fr = f - (float) i0;
            int i1 = i0 + 1;
            i0 = i0 < 0 ? 0 : i0 >= SWB_GRADIENT_W ? SWB_GRADIENT_W - 1 : i0;
            i1 = i1 < 0 ? 0 : i1 >= SWB_GRADIENT_W ? SWB_GRADIENT_W - 1 : i1;
            for (int c = 0; c < 4; c++) {
                const float g = ((float) p->lut[i0 * 4 + c] + ((float) p->lut[i1 * 4 + c] - (float) p->lut[i0 * 4 + c]) * fr) / 255.0f;
                out[c] = g * p->col[c];
            }
            if (p->p1[3] > 0.5f) cov = rect_coverage(p->p2, x, y);
            break;
        }
        case MODE_SHADOW:
        case MODE_SHADOW_INSET: {
            const float px = local_px(p);
            float br[4];
            for (int i = 0; i < 4; i++) br[i] = maxf(p->p0[i] + p->p1[3], 0.0f);
            const float inside = aa(sd_rrect(u - p->p2[0], v - p->p2[1], p->p2[2], p->p2[3], br), px);
            // the element box cuts an outset shadow out (and bounds an inset one): skip the
            // Gaussian where that alone decides the pixel
            if (p->mode == MODE_SHADOW ? inside >= 1.0f : inside <= 0.0f) { cov = 0.0f; break; }
            const float s = shadow_coverage(u, v, p->p1[0], p->p1[1], p->p0, p->p1[2], px);
            cov = p->mode == MODE_SHADOW ? s * (1.0f - inside) : (1.0f - s) * inside;
            break;
        }
        case MODE_BORDER: {
            const float px = local_px(p);
            const float hx = p->p1[0], hy = p->p1[1];
            const float *w = p->p2;
            const float od = rrect_d(p, u, v);
            const float outer = aa(od, edge_px_of(p, rrect_d, od, u, v, px));
            float ihx, ihy, icx, icy, ir[4];
            border_inner(p, &ihx, &ihy, &icx, &icy, ir);
            const int hard = p->p1[2] > 15.5f;
            const float code = hard ? p->p1[2] - 16.0f : p->p1[2];
            float inner = 0.0f;
            if (ihx > 0.0f && ihy > 0.0f) {
                const float id = border_id(p, u, v);
                inner = hard && id < 0.0f ? 1.0f : aa(id, edge_px_of(p, border_id, id, u, v, px));
            }
            const float style = code - 4.0f * floorf(code / 4.0f);
            const float edge = floorf(code / 4.0f);
            float s, t, ew;
            if (edge < 0.5f) { s = u + hx; t = v + hy - 0.5f * w[0]; ew = w[0]; }
            else if (edge < 1.5f) { s = v + hy; t = hx - u - 0.5f * w[1]; ew = w[1]; }
            else if (edge < 2.5f) { s = u + hx; t = hy - v - 0.5f * w[2]; ew = w[2]; }
            else { s = v + hy; t = u + hx - 0.5f * w[3]; ew = w[3]; }
            cov = outer * (1.0f - inner) * edge_pattern(style, s, t, ew, p->p1[3], px);
            break;
        }
        default:
            break;
    }
    if (cov != 1.0f) for (int c = 0; c < 4; c++) out[c] *= cov;
}

// ---------------------------------------------------------------------------
// rasterization: triangles sampled at pixel centres (GL's rule, top-left ties)
// ---------------------------------------------------------------------------

typedef struct { float x, y, u, v; } SwVert;

static int edge_top_left(float ax, float ay, float bx, float by) {
    // counter-clockwise in y-down screen space after normalisation: top edge is horizontal
    // going left, left edge goes down
    return (ay == by && bx < ax) || (by > ay);
}

static void raster_tri(SwBackend *b, Prim *pr, SwVert a, SwVert bb, SwVert c) {
    float area = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x);
    if (fabsf(area) < 1e-12f) return;
    if (area > 0.0f) { const SwVert t = bb; bb = c; c = t; area = -area; }
    // affine attribute map
    const float inv = 1.0f / area;
    const float e1x = bb.x - a.x, e1y = bb.y - a.y, e2x = c.x - a.x, e2y = c.y - a.y;
    const float du1 = bb.u - a.u, du2 = c.u - a.u, dv1 = bb.v - a.v, dv2 = c.v - a.v;
    pr->dudx = (du1 * e2y - du2 * e1y) * inv;
    pr->dudy = (du2 * e1x - du1 * e2x) * inv;
    pr->dvdx = (dv1 * e2y - dv2 * e1y) * inv;
    pr->dvdy = (dv2 * e1x - dv1 * e2x) * inv;
    pr->lpx = maxf(sqrtf(pr->dudx * pr->dudx + pr->dudy * pr->dudy), 1e-4f);
    pr->aniso = anisotropic(pr);
    pr->lod = pr->mode == MODE_IMAGE && pr->tex ? image_lod(pr) : 0;
    if (pr->lod > 0) {
        // build the chain once, under the lock, before the pixels read it
        int lw, lh;
        pthread_mutex_lock(&g_shared_lock);
        vh_tex_level(pr->tex, pr->lod, &lw, &lh);
        pthread_mutex_unlock(&g_shared_lock);
    }

    int box[4];
    clip_box(b, box);
    int x0 = (int) floorf(minf(a.x, minf(bb.x, c.x)) - 0.5f), x1 = (int) ceilf(maxf(a.x, maxf(bb.x, c.x)) + 0.5f);
    int y0 = (int) floorf(minf(a.y, minf(bb.y, c.y)) - 0.5f), y1 = (int) ceilf(maxf(a.y, maxf(bb.y, c.y)) + 0.5f);
    if (x0 < box[0]) x0 = box[0];
    if (y0 < box[1]) y0 = box[1];
    if (x1 > box[2]) x1 = box[2];
    if (y1 > box[3]) y1 = box[3];
    if (x0 >= x1 || y0 >= y1) return;

    // edge functions, positive inside (clockwise winding in math terms after the swap)
    const SwVert v[3] = {a, bb, c};
    float ex[3], ey[3], ec[3];
    int tl[3];
    for (int i = 0; i < 3; i++) {
        const SwVert p = v[i], q = v[(i + 1) % 3];
        ex[i] = -(q.y - p.y);
        ey[i] = q.x - p.x;
        ec[i] = -(ex[i] * p.x + ey[i] * p.y);
        tl[i] = edge_top_left(q.x, q.y, p.x, p.y);
    }
    // Span fast paths, exact against shade(): the interior of an axis-aligned rounded rect,
    // where the coverage clamps to 1 (window, panel and menu backgrounds), and an RGBA image
    // drawn 1:1 on texel centres (the desktop backdrop), where bilinear and nearest sampling
    // both return the texel.
    const int axis = pr->dudy == 0.0f && pr->dvdx == 0.0f && !pr->aniso && pr->dudx > 0.0f && pr->dvdy > 0.0f;
    int solid = 0;
    float solid_u = 0.0f, solid_v = 0.0f;
    uint8_t solid_px[4] = {0, 0, 0, 0};
    if (axis && pr->mode == MODE_RRECT) {
        const float hx = pr->p1[0], hy = pr->p1[1];
        float rmax = maxf(maxf(pr->p0[0], pr->p0[1]), maxf(pr->p0[2], pr->p0[3]));
        rmax = minf(rmax, minf(hx, hy));
        solid_u = hx - rmax - pr->lpx;
        solid_v = hy - rmax - pr->lpx;
        solid = solid_u > 0.0f && solid_v > 0.0f;
        for (int c = 0; c < 4; c++) {
            const float q = pr->col[c] * 255.0f;
            solid_px[c] = (uint8_t) (q >= 255.0f ? 255 : q <= 0.0f ? 0 : (int) (q + 0.5f));
        }
    }
    int copy = 0;
    // (the image parametrisation is normalised 0..1 per axis, so `aniso` says nothing here)
    if (pr->dudy == 0.0f && pr->dvdx == 0.0f && pr->dudx > 0.0f && pr->dvdy > 0.0f && pr->mode == MODE_IMAGE
        && pr->lod == 0 && pr->tex && pr->tex->fmt == 4
        && fabsf(pr->dudx * (float) pr->tex->w - 1.0f) < 1e-5f && fabsf(pr->dvdy * (float) pr->tex->h - 1.0f) < 1e-5f)
        copy = 1;
    const int plain_col = pr->col[0] >= 1.0f && pr->col[1] >= 1.0f && pr->col[2] >= 1.0f && pr->col[3] >= 1.0f;

    // per row, the span of pixel centres inside all three edges
    for (int y = y0; y < y1; y++) {
        const float py = (float) y + 0.5f;
        int lo = x0, hi = x1;
        for (int i = 0; i < 3 && lo < hi; i++) {
            const float c = ey[i] * py + ec[i];
            if (ex[i] == 0.0f) {
                if (!(c < 0.0f || (c == 0.0f && tl[i]))) hi = lo;
                continue;
            }
            const float t = -c / ex[i] - 0.5f;   // x where the centre lies on the edge
            if (ex[i] > 0.0f) {
                const int h = tl[i] ? (int) floorf(t) + 1 : (int) ceilf(t);
                if (h < hi) hi = h;
            } else {
                const int l = tl[i] ? (int) ceilf(t) : (int) floorf(t) + 1;
                if (l > lo) lo = l;
            }
        }
        if (lo >= hi) continue;
        float u = a.u + pr->dudx * ((float) lo + 0.5f - a.x) + pr->dudy * (py - a.y);
        float vv = a.v + pr->dvdx * ((float) lo + 0.5f - a.x) + pr->dvdy * (py - a.y);
        if (solid && fabsf(vv) <= solid_v) {
            // x range whose centre has |u| <= solid_u, pixels on either side go through shade()
            int s0 = lo + (int) ceilf((-solid_u - u) / pr->dudx), s1 = lo + (int) floorf((solid_u - u) / pr->dudx) + 1;
            if (s0 < lo) s0 = lo;
            if (s1 > hi) s1 = hi;
            if (s0 < s1) {
                for (int x = lo; x < s0; x++) {
                    float sp[4];
                    shade(pr, (float) x + 0.5f, py, u, vv, sp);
                    put_px(b, x, y, sp);
                    u += pr->dudx;
                }
                uint8_t *row = b->target.px + (size_t) y * (size_t) b->target.stride;
                if (solid_px[3] == 255 && pr->col[3] >= 1.0f && !b->clip.mask) {
                    for (int x = s0; x < s1; x++) memcpy(row + (size_t) x * 4, solid_px, 4);
                    b->frame.pixels += (unsigned) (s1 - s0);
                } else {
                    for (int x = s0; x < s1; x++) {
                        float sp[4] = {pr->col[0], pr->col[1], pr->col[2], pr->col[3]};
                        put_px(b, x, y, sp);
                    }
                }
                u = a.u + pr->dudx * ((float) s1 + 0.5f - a.x);
                for (int x = s1; x < hi; x++) {
                    float sp[4];
                    shade(pr, (float) x + 0.5f, py, u, vv, sp);
                    put_px(b, x, y, sp);
                    u += pr->dudx;
                }
                continue;
            }
        }
        if (copy) {
            const VhTexData *t = pr->tex;
            const float fx = u * (float) t->w - 0.5f, fy = vv * (float) t->h - 0.5f;
            const float rx = roundf(fx), ry = roundf(fy);
            if (fabsf(fx - rx) < 1e-3f && fabsf(fy - ry) < 1e-3f) {
                int ty = (int) ry;
                ty = ty < 0 ? 0 : ty >= t->h ? t->h - 1 : ty;
                const uint8_t *src = t->level[0] + (size_t) ty * (size_t) t->w * 4;
                uint8_t *row = b->target.px + (size_t) y * (size_t) b->target.stride;
                const int premul = pr->p0[0] > 0.5f, rect_cov = pr->p0[1] > 0.5f;
                for (int x = lo, tx = (int) rx; x < hi; x++, tx++) {
                    const uint8_t *q = src + (size_t) (tx < 0 ? 0 : tx >= t->w ? t->w - 1 : tx) * 4;
                    const float cov = rect_cov ? rect_coverage(pr->p2, (float) x + 0.5f, py) : 1.0f;
                    if (plain_col && q[3] == 255 && !b->clip.mask && cov == 1.0f) {
                        memcpy(row + (size_t) x * 4, q, 4);
                        b->frame.pixels++;
                        continue;
                    }
                    float sp[4];
                    for (int c = 0; c < 4; c++) sp[c] = (float) q[c] / 255.0f;
                    if (premul) { sp[0] *= sp[3]; sp[1] *= sp[3]; sp[2] *= sp[3]; }
                    for (int c = 0; c < 4; c++) sp[c] *= pr->col[c];
                    if (cov != 1.0f) for (int c = 0; c < 4; c++) sp[c] *= cov;
                    put_px(b, x, y, sp);
                }
                continue;
            }
        }
        for (int x = lo; x < hi; x++) {
            float s[4];
            shade(pr, (float) x + 0.5f, py, u, vv, s);
            put_px(b, x, y, s);
            u += pr->dudx;
            vv += pr->dvdx;
        }
    }
}

static void emit_quad(SwBackend *b, Prim *pr, const SwVert q[4]) {
    raster_tri(b, pr, q[0], q[1], q[2]);
    raster_tri(b, pr, q[0], q[2], q[3]);
}

// Local quad with the SDF parametrisation uv = (local - centre) * scale.
static void emit_local_quad(SwBackend *b, Prim *pr, const float xy[8], float cx, float cy) {
    SwVert q[4];
    for (int i = 0; i < 4; i++) {
        to_target(b, xy[i * 2], xy[i * 2 + 1], &q[i].x, &q[i].y);
        q[i].u = (xy[i * 2] - cx) * b->scale;
        q[i].v = (xy[i * 2 + 1] - cy) * b->scale;
    }
    emit_quad(b, pr, q);
}

static void rect_corners(DlRect r, float e, float xy[8]) {
    const float x0 = r.x - e, y0 = r.y - e, x1 = r.x + r.w + e, y1 = r.y + r.h + e;
    xy[0] = x0; xy[1] = y0; xy[2] = x1; xy[3] = y0; xy[4] = x1; xy[5] = y1; xy[6] = x0; xy[7] = y1;
}

static void emit_textured_quad(SwBackend *b, Prim *pr, DlRect r, const float uv[4]) {
    float xy[8];
    rect_corners(r, 0.0f, xy);
    const float us[4] = {uv[0], uv[2], uv[2], uv[0]};
    const float vs[4] = {uv[1], uv[1], uv[3], uv[3]};
    SwVert q[4];
    for (int i = 0; i < 4; i++) {
        to_target(b, xy[i * 2], xy[i * 2 + 1], &q[i].x, &q[i].y);
        q[i].u = us[i];
        q[i].v = vs[i];
    }
    emit_quad(b, pr, q);
}

static void prim_init(Prim *p, int mode, const float col[4]) {
    memset(p, 0, sizeof(*p));
    p->mode = mode;
    memcpy(p->col, col, sizeof(p->col));
}

// ---------------------------------------------------------------------------
// primitives (gl_backend.c draw_*)
// ---------------------------------------------------------------------------

static void draw_rrect(SwBackend *b, DlRect r, DlRadii rad, CssColor color) {
    if (!color_visible(color) || r.w <= 0.0f || r.h <= 0.0f) return;
    float col[4];
    color_premul(color, b->opacity_mul, col);
    Prim p;
    prim_init(&p, MODE_RRECT, col);
    const float s = b->scale;
    set4(p.p0, rad.tl * s, rad.tr * s, rad.br * s, rad.bl * s);
    set4(p.p1, r.w * 0.5f * s, r.h * 0.5f * s, 0.0f, 0.0f);
    float xy[8];
    rect_corners(r, aa_pad(b), xy);
    emit_local_quad(b, &p, xy, r.x + r.w * 0.5f, r.y + r.h * 0.5f);
}

static unsigned image_draw_texture(SwBackend *b, const DlItem *it) {
    const DlRect d = it->u.image.dst;
    const float su = fabsf(it->u.image.uv[2] - it->u.image.uv[0]), sv = fabsf(it->u.image.uv[3] - it->u.image.uv[1]);
    if (!it->u.image.vector || !b->image_resolver || d.w <= 0.0f || d.h <= 0.0f || su <= 1e-6f || sv <= 1e-6f)
        return it->u.image.tex;
    const float k = group_device_scale(b);
    const float w = roundf(d.w * k / su), h = roundf(d.h * k / sv);
    int tw = 0, th = 0;
    pthread_mutex_lock(&g_shared_lock);
    const unsigned tex = b->image_resolver(b->image_resolver_user, it->u.image.vector, it->u.image.nearest, w < 1 ? 1 : w,
                                           h < 1 ? 1 : h, 0.0f, 0.0f, 0.0f, 0.0f, &tw, &th);
    pthread_mutex_unlock(&g_shared_lock);
    return tex ? tex : it->u.image.tex;
}

static int draw_vector_image(SwBackend *b, const DlItem *it, const float col[4]) {
    const DlRect d = it->u.image.dst;
    const float *uv = it->u.image.uv;
    if (!it->u.image.vector || !b->image_resolver || !xform_axis_aligned(b) || d.w <= 0.0f || d.h <= 0.0f) return 0;
    if (fabsf(uv[0]) > 1e-6f || fabsf(uv[1]) > 1e-6f || fabsf(uv[2] - 1.0f) > 1e-6f || fabsf(uv[3] - 1.0f) > 1e-6f) return 0;
    float r[4];
    target_rect(b, d, r);
    const float tw = r[2] - r[0], th = r[3] - r[1];
    if (tw <= 0.0f || th <= 0.0f) return 0;
    const float ix = floorf(r[0]), iy = floorf(r[1]);
    const float vw = it->u.image.fit_w > 0.0f ? it->u.image.fit_w * tw / d.w : 0.0f;
    const float vh = it->u.image.fit_h > 0.0f ? it->u.image.fit_h * th / d.h : 0.0f;
    int w = 0, h = 0;
    pthread_mutex_lock(&g_shared_lock);
    const unsigned tex = b->image_resolver(b->image_resolver_user, it->u.image.vector, it->u.image.nearest, tw, th, r[0] - ix,
                                           r[1] - iy, vw, vh, &w, &h);
    pthread_mutex_unlock(&g_shared_lock);
    VhTexData *t = vh_tex_data(tex);
    if (!t || w <= 0 || h <= 0) return 0;
    const float sx = d.w / tw, sy = d.h / th;
    const DlRect q = dl_rect(d.x + (ix - r[0]) * sx, d.y + (iy - r[1]) * sy, (float) w * sx, (float) h * sy);
    const float full[4] = {0.0f, 0.0f, 1.0f, 1.0f};
    Prim p;
    prim_init(&p, MODE_IMAGE, col);
    p.tex = t;
    p.p0[0] = it->u.image.premultiplied ? 0.0f : 1.0f;
    emit_textured_quad(b, &p, q, full);
    return 1;
}

static void draw_image(SwBackend *b, const DlItem *it) {
    const float op = it->u.image.opacity * b->opacity_mul;
    if (op <= 0.0f) return;
    unsigned tex = it->u.image.tex;
    if (it->u.image.lazy) {
        pthread_mutex_lock(&g_shared_lock);
        tex = b->lazy_resolver ? b->lazy_resolver(b->lazy_resolver_user, it->u.image.lazy, it->u.image.nearest) : 0;
        pthread_mutex_unlock(&g_shared_lock);
    }
    if (!tex) return;
    const CssColor white = {255, 255, 255, 255, CSS_COLOR_RGBA};
    float col[4];
    color_premul(white, op, col);
    if (draw_vector_image(b, it, col)) return;
    VhTexData *t = vh_tex_data(it->u.image.lazy ? tex : image_draw_texture(b, it));
    if (!t) return;
    Prim p;
    prim_init(&p, MODE_IMAGE, col);
    p.tex = t;
    p.nearest = it->u.image.nearest ? 1 : 0;
    p.p0[0] = it->u.image.premultiplied ? 0.0f : 1.0f;
    const DlRect d = it->u.image.dst;
    if (!xform_axis_aligned(b) || d.w <= 0.0f || d.h <= 0.0f) {
        emit_textured_quad(b, &p, d, it->u.image.uv);
        return;
    }
    const float pad = aa_pad(b);
    const float du = (it->u.image.uv[2] - it->u.image.uv[0]) / d.w, dv = (it->u.image.uv[3] - it->u.image.uv[1]) / d.h;
    const float uv[4] = {it->u.image.uv[0] - pad * du, it->u.image.uv[1] - pad * dv,
                         it->u.image.uv[2] + pad * du, it->u.image.uv[3] + pad * dv};
    p.p0[1] = 1.0f;
    target_rect(b, d, p.p2);
    emit_textured_quad(b, &p, dl_rect(d.x - pad, d.y - pad, d.w + 2.0f * pad, d.h + 2.0f * pad), uv);
}

static void draw_glyphs(SwBackend *b, const DlGlyphQuad *quads, int n, CssColor color, float dx, float dy) {
    if (!color_visible(color) || n <= 0 || !quads) return;
    float col[4];
    color_premul(color, b->opacity_mul, col);
    Prim p;
    prim_init(&p, MODE_GLYPH, col);
    p.gamma = (const uint8_t (*)[256]) b->gamma;
    const int snap_x = xform_axis_aligned(b) && fabsf(b->xform.a * b->scale) > 1e-6f;
    const int snap_y = xform_axis_aligned(b) && fabsf(b->xform.d * b->scale) > 1e-6f;
    for (int i = 0; i < n; i++) {
        const DlGlyphQuad *q = &quads[i];
        if (!q->tex || q->w <= 0.0f || q->h <= 0.0f) continue;
        p.tex = vh_tex_data(q->tex);
        if (!p.tex) continue;
        DlRect r = dl_rect(q->x + dx, q->y + dy, q->w, q->h);
        if (snap_x || snap_y) {
            float tx, ty;
            to_target(b, r.x, r.y, &tx, &ty);
            if (snap_x) r.x += (floorf(tx + 0.5f) - tx) / (b->xform.a * b->scale);
            if (snap_y) r.y += (floorf(ty + 0.5f) - ty) / (b->xform.d * b->scale);
        }
        emit_textured_quad(b, &p, r, q->uv);
    }
}

static int resolve_stops(const CssGradient *g, float len, float t[CSS_MAX_GRADIENT_STOPS], CssColor c[CSS_MAX_GRADIENT_STOPS]) {
    int n = g->stop_count;
    if (n > CSS_MAX_GRADIENT_STOPS) n = CSS_MAX_GRADIENT_STOPS;
    if (n == 0) return 0;
    int has[CSS_MAX_GRADIENT_STOPS];
    for (int i = 0; i < n; i++) {
        c[i] = g->stops[i].color;
        has[i] = g->stops[i].has_pos;
        t[i] = has[i] ? (len > 0.0f ? css_len(g->stops[i].pos, len) / len : 0.0f) : 0.0f;
    }
    if (!has[0]) { t[0] = 0.0f; has[0] = 1; }
    if (!has[n - 1]) { t[n - 1] = 1.0f; has[n - 1] = 1; }
    for (int i = 1; i < n; i++) {
        if (has[i]) {
            if (t[i] < t[i - 1]) t[i] = t[i - 1];
            continue;
        }
        int j = i;
        while (!has[j]) j++;
        const int gap = j - i + 1;
        for (int k = i; k < j; k++) {
            t[k] = t[i - 1] + (t[j] - t[i - 1]) * (float) (k - i + 1) / (float) gap;
            has[k] = 1;
        }
        i = j;
    }
    return n;
}

// The gradient's 256-texel premultiplied LUT (gl_backend.c gradient_row).
static void gradient_lut(const CssGradient *g, float len, uint8_t *texels) {
    float t[CSS_MAX_GRADIENT_STOPS];
    CssColor c[CSS_MAX_GRADIENT_STOPS];
    const int n = resolve_stops(g, len, t, c);
    float hint[CSS_MAX_GRADIENT_STOPS];
    for (int i = 0; i < n; i++)
        hint[i] = i + 1 < n && g->stops[i].has_hint && len > 0.0f ? css_len(g->stops[i].hint, len) / len : -1.0f;
    for (int x = 0; x < SWB_GRADIENT_W; x++) {
        const float u = (float) x / (float) (SWB_GRADIENT_W - 1);
        float rgba[4] = {0, 0, 0, 0};
        if (n > 0) {
            int i = 0;
            while (i + 1 < n && u >= t[i + 1]) i++;
            const int j = i + 1 < n ? i + 1 : i;
            float f = 0.0f;
            if (u < t[0]) f = 0.0f;
            else if (j > i && t[j] > t[i]) f = clampf((u - t[i]) / (t[j] - t[i]), 0.0f, 1.0f);
            if (j > i && hint[i] >= 0.0f && t[j] > t[i]) {
                const float hh = (hint[i] - t[i]) / (t[j] - t[i]);
                if (hh <= 0.0f) f = f > 0.0f ? 1.0f : 0.0f;
                else if (hh >= 1.0f) f = f < 1.0f ? 0.0f : 1.0f;
                else if (f > 0.0f) f = powf(f, logf(0.5f) / logf(hh));
            }
            const CssColor a = c[i], d = c[j];
            const float aa_ = a.a / 255.0f, da = d.a / 255.0f;
            const float p0[4] = {a.r / 255.0f * aa_, a.g / 255.0f * aa_, a.b / 255.0f * aa_, aa_};
            const float p1[4] = {d.r / 255.0f * da, d.g / 255.0f * da, d.b / 255.0f * da, da};
            for (int k = 0; k < 4; k++) rgba[k] = p0[k] + (p1[k] - p0[k]) * f;
        }
        for (int k = 0; k < 4; k++) texels[x * 4 + k] = (uint8_t) (clampf(rgba[k], 0.0f, 1.0f) * 255.0f + 0.5f);
    }
}

static void radial_radii(const CssGradient *g, DlRect box, float cx, float cy, float *rx, float *ry) {
    const float dl = fabsf(cx), dr = fabsf(box.w - cx), dt = fabsf(cy), db = fabsf(box.h - cy);
    const float closest_x = minf(dl, dr), farthest_x = maxf(dl, dr);
    const float closest_y = minf(dt, db), farthest_y = maxf(dt, db);
    const int circle = g->shape == CSS_RADIAL_CIRCLE;
    switch (g->extent) {
        case CSS_RADIAL_CLOSEST_SIDE:
            if (circle) *rx = *ry = minf(closest_x, closest_y);
            else { *rx = closest_x; *ry = closest_y; }
            break;
        case CSS_RADIAL_FARTHEST_SIDE:
            if (circle) *rx = *ry = maxf(farthest_x, farthest_y);
            else { *rx = farthest_x; *ry = farthest_y; }
            break;
        case CSS_RADIAL_CLOSEST_CORNER:
            if (circle) *rx = *ry = sqrtf(closest_x * closest_x + closest_y * closest_y);
            else {
                const float k = closest_x > 0.0f ? closest_y / closest_x : 1.0f;
                *rx = sqrtf(closest_x * closest_x + (k > 0.0f ? closest_y * closest_y / (k * k) : 0.0f));
                *ry = *rx * k;
            }
            break;
        case CSS_RADIAL_FARTHEST_CORNER:
        default:
            if (circle) *rx = *ry = sqrtf(farthest_x * farthest_x + farthest_y * farthest_y);
            else {
                const float k = farthest_x > 0.0f ? farthest_y / farthest_x : 1.0f;
                *rx = sqrtf(farthest_x * farthest_x + (k > 0.0f ? farthest_y * farthest_y / (k * k) : 0.0f));
                *ry = *rx * k;
            }
            break;
    }
    if (*rx < 1e-3f) *rx = 1e-3f;
    if (*ry < 1e-3f) *ry = 1e-3f;
}

static void draw_gradient(SwBackend *b, const DlItem *it) {
    const CssGradient *g = &it->u.gradient.gradient;
    const DlRect rect = it->u.gradient.rect;
    DlRect box = it->u.gradient.box;
    if (box.w <= 0.0f || box.h <= 0.0f) box = rect;
    if (rect.w <= 0.0f || rect.h <= 0.0f || g->stop_count == 0) return;
    const float s = b->scale;
    const CssColor white = {255, 255, 255, 255, CSS_COLOR_RGBA};
    float col[4];
    color_premul(white, b->opacity_mul, col);
    Prim p;
    prim_init(&p, MODE_GRADIENT, col);
    float len, cx, cy;
    if (g->kind == CSS_GRADIENT_RADIAL) {
        cx = css_len(g->cx, box.w);
        cy = css_len(g->cy, box.h);
        float rx, ry;
        radial_radii(g, box, cx, cy, &rx, &ry);
        len = rx;
        set4(p.p0, 1.0f, 1.0f / (rx * s), 1.0f / (ry * s), 0.0f);
    } else {
        const float a = g->angle_deg * 3.14159265358979f / 180.0f;
        const float dx = sinf(a), dy = -cosf(a);
        len = fabsf(box.w * dx) + fabsf(box.h * dy);
        if (len < 1e-3f) len = 1e-3f;
        cx = box.w * 0.5f;
        cy = box.h * 0.5f;
        set4(p.p0, 0.0f, dx, dy, 1.0f / (len * s));
    }
    gradient_lut(g, len, b->lut);
    p.lut = b->lut;
    set4(p.p1, cx * s, cy * s, 0.0f, 0.0f);
    float xy[8];
    float pad = 0.0f;
    if (xform_axis_aligned(b)) {
        pad = aa_pad(b);
        p.p1[3] = 1.0f;
        target_rect(b, rect, p.p2);
    }
    rect_corners(rect, pad, xy);
    emit_local_quad(b, &p, xy, box.x, box.y);
}

static float spread_radius(float r, float spread) { return r <= 0.0f ? 0.0f : maxf(0.0f, r + spread); }

static void draw_box_shadow(SwBackend *b, const DlItem *it) {
    if (!color_visible(it->u.box_shadow.color)) return;
    const float s = b->scale;
    const float sigma = maxf(it->u.box_shadow.blur, 0.0f) * 0.5f;
    float col[4];
    color_premul(it->u.box_shadow.color, b->opacity_mul, col);
    const float sp = it->u.box_shadow.spread;
    Prim p;
    if (!it->u.box_shadow.inset) {
        const DlRect box = it->u.box_shadow.rect;
        const DlRect sr_ = dl_rect(box.x + it->u.box_shadow.dx - sp, box.y + it->u.box_shadow.dy - sp, box.w + 2.0f * sp, box.h + 2.0f * sp);
        if (sr_.w <= 0.0f || sr_.h <= 0.0f) return;
        const DlRadii ra = it->u.box_shadow.radii;
        const DlRadii sr = dl_radii(spread_radius(ra.tl, sp), spread_radius(ra.tr, sp), spread_radius(ra.br, sp), spread_radius(ra.bl, sp));
        const float scx = sr_.x + sr_.w * 0.5f, scy = sr_.y + sr_.h * 0.5f;
        const float bcx = box.x + box.w * 0.5f, bcy = box.y + box.h * 0.5f;
        prim_init(&p, MODE_SHADOW, col);
        set4(p.p0, sr.tl * s, sr.tr * s, sr.br * s, sr.bl * s);
        set4(p.p1, sr_.w * 0.5f * s, sr_.h * 0.5f * s, sigma * s, -sp * s);
        set4(p.p2, (bcx - scx) * s, (bcy - scy) * s, box.w * 0.5f * s, box.h * 0.5f * s);
        float xy[8];
        rect_corners(sr_, 3.0f * sigma + 1.0f, xy);
        emit_local_quad(b, &p, xy, scx, scy);
        return;
    }
    const float *pad = it->u.box_shadow.inset_pad;
    DlRect box = dl_rect(it->u.box_shadow.rect.x + pad[3], it->u.box_shadow.rect.y + pad[0],
                         it->u.box_shadow.rect.w - pad[1] - pad[3], it->u.box_shadow.rect.h - pad[0] - pad[2]);
    if (box.w <= 0.0f || box.h <= 0.0f) return;
    const DlRadii ra = it->u.box_shadow.radii;
    const DlRadii br = dl_radii(maxf(0.0f, ra.tl - maxf(pad[0], pad[3])), maxf(0.0f, ra.tr - maxf(pad[0], pad[1])),
                                maxf(0.0f, ra.br - maxf(pad[2], pad[1])), maxf(0.0f, ra.bl - maxf(pad[2], pad[3])));
    // Snap hard 0-blur rectangular inset bevels (classic 1px 3D borders) to device pixels.
    float dx = it->u.box_shadow.dx, dy = it->u.box_shadow.dy, sp_eff = sp;
    if (sigma < 0.05f && br.tl <= 0.0f && br.tr <= 0.0f && br.br <= 0.0f && br.bl <= 0.0f &&
        xform_axis_aligned(b) && fabsf(b->xform.a - 1.0f) < 1e-4f && fabsf(b->xform.d - 1.0f) < 1e-4f) {
        const float x0 = roundf(box.x * s) / s, y0 = roundf(box.y * s) / s;
        const float x1 = roundf((box.x + box.w) * s) / s, y1 = roundf((box.y + box.h) * s) / s;
        box = dl_rect(x0, y0, maxf(0.0f, x1 - x0), maxf(0.0f, y1 - y0));
        dx = roundf(dx * s) / s;
        dy = roundf(dy * s) / s;
        sp_eff = roundf(sp_eff * s) / s;
    }
    const DlRect sr_ = dl_rect(box.x + dx + sp_eff, box.y + dy + sp_eff, box.w - 2.0f * sp_eff, box.h - 2.0f * sp_eff);
    const DlRadii sr = dl_radii(maxf(0.0f, br.tl - sp_eff), maxf(0.0f, br.tr - sp_eff), maxf(0.0f, br.br - sp_eff), maxf(0.0f, br.bl - sp_eff));
    const float scx = sr_.x + sr_.w * 0.5f, scy = sr_.y + sr_.h * 0.5f;
    const float bcx = box.x + box.w * 0.5f, bcy = box.y + box.h * 0.5f;
    prim_init(&p, MODE_SHADOW_INSET, col);
    set4(p.p0, sr.tl * s, sr.tr * s, sr.br * s, sr.bl * s);
    set4(p.p1, maxf(sr_.w, 0.0f) * 0.5f * s, maxf(sr_.h, 0.0f) * 0.5f * s, sigma * s, sp_eff * s);
    set4(p.p2, (bcx - scx) * s, (bcy - scy) * s, box.w * 0.5f * s, box.h * 0.5f * s);
    float xy[8];
    rect_corners(box, aa_pad(b), xy);
    emit_local_quad(b, &p, xy, scx, scy);
}

// A uniform border whose radius equals its width: Skia does not anti-alias the inner edge
// (gl_backend.c border_hard_inner_edge has the measurements).
static int border_hard_inner_edge(const DlItem *it) {
    const float w = it->u.border.width[0];
    const float rad = it->u.border.radii.tl;
    if (!(w > 0.0f) || !(rad > 0.0f) || fabsf(rad - w) > 1e-3f * w) return 0;
    for (int e = 0; e < 4; e++) {
        if (it->u.border.width[e] != w || it->u.border.style[e] != DL_BORDER_SOLID) return 0;
        const CssColor c = it->u.border.color[e], c0 = it->u.border.color[0];
        if (c.r != c0.r || c.g != c0.g || c.b != c0.b || c.a != c0.a) return 0;
    }
    const DlRadii ra = it->u.border.radii;
    return ra.tr == rad && ra.br == rad && ra.bl == rad;
}

static void draw_border(SwBackend *b, const DlItem *it) {
    DlRect r = it->u.border.rect;
    if (r.w <= 0.0f || r.h <= 0.0f) return;
    const float s = b->scale;
    const DlRadii orad = it->u.border.radii;
    // Snap axis-aligned non-rounded border boxes to device pixels so 1px borders stay crisp.
    if (orad.tl <= 0.0f && orad.tr <= 0.0f && orad.br <= 0.0f && orad.bl <= 0.0f &&
        xform_axis_aligned(b) && fabsf(b->xform.a - 1.0f) < 1e-4f && fabsf(b->xform.d - 1.0f) < 1e-4f) {
        const float x0 = roundf(r.x * s) / s, y0 = roundf(r.y * s) / s;
        const float x1 = roundf((r.x + r.w) * s) / s, y1 = roundf((r.y + r.h) * s) / s;
        r = dl_rect(x0, y0, maxf(0.0f, x1 - x0), maxf(0.0f, y1 - y0));
        if (r.w <= 0.0f || r.h <= 0.0f) return;
    }
    const float wt = maxf(it->u.border.width[0], 0.0f), wr = maxf(it->u.border.width[1], 0.0f);
    const float wb = maxf(it->u.border.width[2], 0.0f), wl = maxf(it->u.border.width[3], 0.0f);
    float ix0 = minf(r.x + wl, r.x + r.w);
    float ix1 = maxf(r.x + r.w - wr, ix0);
    float iy0 = minf(r.y + wt, r.y + r.h);
    float iy1 = maxf(r.y + r.h - wb, iy0);
    {
        const float ip = aa_pad(b);
        if (ix1 - ix0 > 2.0f * ip && iy1 - iy0 > 2.0f * ip) { ix0 += ip; ix1 -= ip; iy0 += ip; iy1 -= ip; }
    }
    const float rtl = maxf(0.0f, orad.tl - minf(wt, wl)), rtr = maxf(0.0f, orad.tr - minf(wt, wr));
    const float rbr = maxf(0.0f, orad.br - minf(wb, wr)), rbl = maxf(0.0f, orad.bl - minf(wb, wl));
    float tlx = ix0 + rtl, tly = iy0 + rtl, trx = ix1 - rtr, try_ = iy0 + rtr;
    float brx = ix1 - rbr, bry = iy1 - rbr, blx = ix0 + rbl, bly = iy1 - rbl;
    const float mx = (ix0 + ix1) * 0.5f, my = (iy0 + iy1) * 0.5f;
    if (tlx > trx) { tlx = trx = mx; }
    if (blx > brx) { blx = brx = mx; }
    if (tly > bly) { tly = bly = my; }
    if (try_ > bry) { try_ = bry = my; }
    const float pad = aa_pad(b);
    const float ox0 = r.x - pad, oy0 = r.y - pad, ox1 = r.x + r.w + pad, oy1 = r.y + r.h + pad;
    const float cx = r.x + r.w * 0.5f, cy = r.y + r.h * 0.5f;
    const float edge_len[4] = {r.w, r.h, r.w, r.h};
    const int hard_inner = border_hard_inner_edge(it);
    for (int e = 0; e < 4; e++) {
        const float w = it->u.border.width[e];
        if (w <= 0.0f || it->u.border.style[e] == DL_BORDER_NONE || !color_visible(it->u.border.color[e])) continue;
        float period = 0.0f;
        if (it->u.border.style[e] == DL_BORDER_DASHED || it->u.border.style[e] == DL_BORDER_DOTTED) {
            const float base = it->u.border.style[e] == DL_BORDER_DASHED ? 5.0f * w : 2.0f * w;
            float n = floorf(edge_len[e] / base + 0.5f);
            if (n < 1.0f) n = 1.0f;
            period = edge_len[e] / n;
        }
        float col[4];
        color_premul(it->u.border.color[e], b->opacity_mul, col);
        Prim p;
        prim_init(&p, MODE_BORDER, col);
        set4(p.p0, orad.tl * s, orad.tr * s, orad.br * s, orad.bl * s);
        set4(p.p1, r.w * 0.5f * s, r.h * 0.5f * s, (float) it->u.border.style[e] + 4.0f * (float) e + (hard_inner ? 16.0f : 0.0f), period * s);
        set4(p.p2, wt * s, wr * s, wb * s, wl * s);
        float xy[8];
        switch (e) {
            case DL_EDGE_TOP:    xy[0] = ox0; xy[1] = oy0; xy[2] = ox1; xy[3] = oy0; xy[4] = trx; xy[5] = try_; xy[6] = tlx; xy[7] = tly; break;
            case DL_EDGE_RIGHT:  xy[0] = ox1; xy[1] = oy0; xy[2] = ox1; xy[3] = oy1; xy[4] = brx; xy[5] = bry; xy[6] = trx; xy[7] = try_; break;
            case DL_EDGE_BOTTOM: xy[0] = ox1; xy[1] = oy1; xy[2] = ox0; xy[3] = oy1; xy[4] = blx; xy[5] = bly; xy[6] = brx; xy[7] = bry; break;
            default:             xy[0] = ox0; xy[1] = oy1; xy[2] = ox0; xy[3] = oy0; xy[4] = tlx; xy[5] = tly; xy[6] = blx; xy[7] = bly; break;
        }
        emit_local_quad(b, &p, xy, cx, cy);
    }
}

// ---------------------------------------------------------------------------
// clips
// ---------------------------------------------------------------------------

static ClipFrame *clip_frame_begin(SwBackend *b) {
    if (b->n_clips == SWB_MAX_CLIPS) return NULL;
    ClipFrame *f = &b->clips[b->n_clips++];
    memset(f, 0, sizeof(*f));
    f->saved = b->clip;
    f->saved_xform = b->xform;
    f->saved_n_xform = b->n_xform;
    return f;
}

static int radii_zero(DlRadii r) { return r.tl <= 0.0f && r.tr <= 0.0f && r.br <= 0.0f && r.bl <= 0.0f; }

typedef float (*CovFn)(const void *shape, float x, float y);
// Pixel columns [*x0, *x1) of row y (centre py) that the shape fully covers; 0 when unknown.
typedef int (*SpanFn)(const void *shape, float py, int *x0, int *x1);

// New mask = parent mask x shape coverage over the scissor box (outside it the scissor
// rejects every pixel, so the bytes there stay 0).
static void clip_apply_mask(SwBackend *b, ClipFrame *f, CovFn fn, SpanFn span, const void *shape) {
    int box[4];
    clip_box(b, box);
    const int bw = box[2] - box[0], bh = box[3] - box[1];
    uint8_t *m = calloc(bw > 0 && bh > 0 ? (size_t) bw * (size_t) bh : 1, 1);
    if (!m) return;
    const ClipState *pc = &b->clip;
    for (int y = box[1]; y < box[3]; y++) {
        uint8_t *row = m + (size_t) (y - box[1]) * (size_t) bw - box[0];   // indexed by x
        const uint8_t *prow = pc->mask ? pc->mask + (size_t) (y - pc->my) * (size_t) pc->mw - pc->mx : NULL;
        int s0 = 0, s1 = 0;
        if (span && span(shape, (float) y + 0.5f, &s0, &s1)) {
            if (s0 < box[0]) s0 = box[0];
            if (s1 > box[2]) s1 = box[2];
        }
        if (s1 > s0) {
            // fully covered columns: the parent's coverage as is
            if (prow) memcpy(row + s0, prow + s0, (size_t) (s1 - s0));
            else memset(row + s0, 255, (size_t) (s1 - s0));
        } else {
            s0 = s1 = box[2];
        }
        for (int x = box[0]; x < box[2]; x++) {
            if (x == s0) { x = s1 - 1; continue; }
            const float parent = prow ? (float) prow[x] / 255.0f : 1.0f;
            if (parent <= 0.0f) continue;
            const float c = fn(shape, (float) x + 0.5f, (float) y + 0.5f) * parent;
            row[x] = (uint8_t) (clampf(c, 0.0f, 1.0f) * 255.0f + 0.5f);
        }
    }
    f->own_mask = m;
    b->clip.mask = m;
    b->clip.mx = box[0];
    b->clip.my = box[1];
    b->clip.mw = bw;
    b->clip.mh = bh;
}

typedef struct {
    float ia, ib, ic, id, ie, iff;  // target px -> local CSS px
    float cx, cy, hx, hy;
    float r[4];
} RRectShape;

static float rrect_local_d(const RRectShape *s, float x, float y) {
    const float lx = s->ia * x + s->ic * y + s->ie, ly = s->ib * x + s->id * y + s->iff;
    return sd_rrect(lx - s->cx, ly - s->cy, s->hx, s->hy, s->r);
}

static float rrect_cov(const void *shape, float x, float y) {
    const RRectShape *s = shape;
    if (s->ib == 0.0f && s->ic == 0.0f && s->ia > 0.0f && s->id > 0.0f) {
        // axis-aligned: points well inside the straight part are covered, the rest uses the
        // distance with the map's own pixel size
        const float lx = s->ia * x + s->ie - s->cx, ly = s->id * y + s->iff - s->cy;
        const float ax = fabsf(lx), ay = fabsf(ly);
        const float rmax = maxf(maxf(s->r[0], s->r[1]), maxf(s->r[2], s->r[3]));
        const float mx = s->hx - s->ia, my = s->hy - s->id;
        if (ax <= mx && ay <= my && (ax <= s->hx - rmax || ay <= s->hy - rmax)) return 1.0f;
        if (ax >= s->hx + s->ia || ay >= s->hy + s->id) return 0.0f;
        const float d = sd_rrect(lx, ly, s->hx, s->hy, s->r);
        return aa(d, maxf(s->ia, s->id));
    }
    const float d = rrect_local_d(s, x, y);
    const float gx = rrect_local_d(s, x + 1.0f, y) - d, gy = rrect_local_d(s, x, y + 1.0f) - d;
    return aa(d, maxf(sqrtf(gx * gx + gy * gy), 1e-4f));
}

// Axis-aligned rounded rects: the columns between the corner zones are covered on rows
// inside the rect by more than a pixel.
static int rrect_span(const void *shape, float py, int *x0, int *x1) {
    const RRectShape *s = shape;
    if (s->ib != 0.0f || s->ic != 0.0f || s->ia <= 0.0f || s->id <= 0.0f) return 0;
    const float ly = s->id * py + s->iff - s->cy;
    const float ay = fabsf(ly);
    if (ay > s->hy - s->id) return 0;
    const float rmax = maxf(maxf(s->r[0], s->r[1]), maxf(s->r[2], s->r[3]));
    const float inset = ay <= s->hy - rmax ? s->ia : maxf(rmax, s->ia);
    // local x range [cx - hx + inset, cx + hx - inset] -> pixel centres
    const float lx0 = s->cx - s->hx + inset, lx1 = s->cx + s->hx - inset;
    const float px0 = (lx0 - s->ie) / s->ia, px1 = (lx1 - s->ie) / s->ia;
    *x0 = (int) ceilf(px0 - 0.5f);
    *x1 = (int) floorf(px1 - 0.5f) + 1;
    return *x1 > *x0;
}

static void push_clip_rrect(SwBackend *b, DlRect rect, DlRadii radii) {
    ClipFrame *f = clip_frame_begin(b);
    if (!f) return;
    float bounds[4];
    local_rect_bounds(b, rect, bounds);
    intersect_scissor(b, bounds);
    if (mat_axis_aligned(&b->xform) && radii_zero(radii)) return;
    // target px -> device -> local: inverse of (xform scaled by scale, minus the target origin)
    const Mat2D m = b->xform;
    const float s = b->scale;
    const float a = m.a * s, bb = m.b * s, c = m.c * s, d = m.d * s;
    const float e = m.e * s - b->target.ox, ff = m.f * s - b->target.oy;
    const float det = a * d - bb * c;
    if (fabsf(det) < 1e-12f) {
        const float empty[4] = {0, 0, 0, 0};
        intersect_scissor(b, empty);
        return;
    }
    RRectShape sh;
    sh.ia = d / det; sh.ib = -bb / det; sh.ic = -c / det; sh.id = a / det;
    sh.ie = (c * ff - d * e) / det;
    sh.iff = (bb * e - a * ff) / det;
    sh.cx = rect.x + rect.w * 0.5f;
    sh.cy = rect.y + rect.h * 0.5f;
    sh.hx = rect.w * 0.5f;
    sh.hy = rect.h * 0.5f;
    sh.r[0] = radii.tl; sh.r[1] = radii.tr; sh.r[2] = radii.br; sh.r[3] = radii.bl;
    clip_apply_mask(b, f, rrect_cov, rrect_span, &sh);
}

typedef struct {
    float e[SWB_MAX_POLY][4];
    int n;
    int evenodd;
} PolyShape;

static float poly_cov(const void *shape, float px, float py) {
    const PolyShape *s = shape;
    int wind = 0;
    float dmin = 1e9f;
    for (int i = 0; i < s->n; i++) {
        const float *e = s->e[i];
        const float ax = e[0], ay = e[1], dx = e[2] - e[0], dy = e[3] - e[1];
        const float wx = px - ax, wy = py - ay;
        const float dd = maxf(dx * dx + dy * dy, 1e-12f);
        const float t = clampf((wx * dx + wy * dy) / dd, 0.0f, 1.0f);
        const float len = maxf(sqrtf(dx * dx + dy * dy), 1e-6f);
        const float nx = fabsf(dx) / len, ny = fabsf(dy) / len;
        const float qx = wx - dx * t, qy = wy - dy * t;
        dmin = minf(dmin, sqrtf(qx * qx + qy * qy) / (nx + ny));
        const float side = dx * wy - dy * wx;
        if (ay <= py) {
            if (e[3] > py && side > 0.0f) wind++;
        } else if (e[3] <= py && side < 0.0f) {
            wind--;
        }
    }
    const int inside = s->evenodd ? (abs(wind) % 2) == 1 : wind != 0;
    return clampf(0.5f + (inside ? dmin : -dmin), 0.0f, 1.0f);
}

static void push_clip_poly(SwBackend *b, const float *pts, int n, int evenodd) {
    ClipFrame *f = clip_frame_begin(b);
    if (!f) return;
    if (n > SWB_MAX_POLY) n = SWB_MAX_POLY;
    if (n < 3) {
        const float empty[4] = {0, 0, 0, 0};
        intersect_scissor(b, empty);
        return;
    }
    static PolyShape sh;
    float tp[SWB_MAX_POLY * 2];
    float bounds[4] = {1e30f, 1e30f, -1e30f, -1e30f};
    for (int i = 0; i < n; i++) {
        to_target(b, pts[i * 2], pts[i * 2 + 1], &tp[i * 2], &tp[i * 2 + 1]);
        bounds[0] = minf(bounds[0], tp[i * 2]); bounds[1] = minf(bounds[1], tp[i * 2 + 1]);
        bounds[2] = maxf(bounds[2], tp[i * 2]); bounds[3] = maxf(bounds[3], tp[i * 2 + 1]);
    }
    // edges without zero-length ones and without coincident opposite pairs (the bridge
    // between two rings of one path cancels in the winding and is no boundary)
    int ne = 0;
    for (int i = 0; i < n; i++) {
        const int j = (i + 1) % n;
        if (tp[i * 2] == tp[j * 2] && tp[i * 2 + 1] == tp[j * 2 + 1]) continue;
        sh.e[ne][0] = tp[i * 2]; sh.e[ne][1] = tp[i * 2 + 1]; sh.e[ne][2] = tp[j * 2]; sh.e[ne][3] = tp[j * 2 + 1];
        ne++;
    }
    char dead[SWB_MAX_POLY] = {0};
    for (int i = 0; i < ne; i++)
        for (int j = i + 1; j < ne && !dead[i]; j++) {
            if (dead[j]) continue;
            if (fabsf(sh.e[i][0] - sh.e[j][2]) < 1e-3f && fabsf(sh.e[i][1] - sh.e[j][3]) < 1e-3f &&
                fabsf(sh.e[i][2] - sh.e[j][0]) < 1e-3f && fabsf(sh.e[i][3] - sh.e[j][1]) < 1e-3f) dead[i] = dead[j] = 1;
        }
    int k = 0;
    for (int i = 0; i < ne; i++) if (!dead[i]) memmove(sh.e[k++], sh.e[i], sizeof sh.e[i]);
    sh.n = k;
    sh.evenodd = evenodd;
    const float aab[4] = {floorf(bounds[0]) - 1.0f, floorf(bounds[1]) - 1.0f, ceilf(bounds[2]) + 1.0f, ceilf(bounds[3]) + 1.0f};
    intersect_scissor(b, aab);
    if (k < 2) {
        const float empty[4] = {0, 0, 0, 0};
        intersect_scissor(b, empty);
        return;
    }
    clip_apply_mask(b, f, poly_cov, NULL, &sh);
}

static void pop_clip(SwBackend *b) {
    if (!b->n_clips) return;
    ClipFrame *f = &b->clips[--b->n_clips];
    free(f->own_mask);
    b->clip = f->saved;
    b->xform = f->saved_xform;
    b->n_xform = f->saved_n_xform;
}

// ---------------------------------------------------------------------------
// layers: float working buffers for filters and composites
// ---------------------------------------------------------------------------

typedef struct {
    float *px;                  // premultiplied RGBA, 0..1
    int w, h;
} FBuf;

static int fbuf_from_target(const Target *t, FBuf *out) {
    out->w = t->w;
    out->h = t->h;
    out->px = malloc((size_t) t->w * (size_t) t->h * 4 * sizeof(float));
    if (!out->px) return 0;
    for (int y = 0; y < t->h; y++) {
        const uint8_t *s = t->px + (size_t) y * (size_t) t->stride;
        float *d = out->px + (size_t) y * (size_t) t->w * 4;
        for (int i = 0; i < t->w * 4; i++) d[i] = (float) s[i] / 255.0f;
    }
    return 1;
}

static void fbuf_free(FBuf *f) {
    free(f->px);
    f->px = NULL;
}

// Bilinear read with transparent texels outside (the pool entries' cleared rest in GL).
static void fbuf_sample(const FBuf *f, float x, float y, float out[4]) {
    const float fx = x - 0.5f, fy = y - 0.5f;
    const int x0 = (int) floorf(fx), y0 = (int) floorf(fy);
    const float ax = fx - (float) x0, ay = fy - (float) y0;
    out[0] = out[1] = out[2] = out[3] = 0.0f;
    for (int j = 0; j < 2; j++) {
        const int yy = y0 + j;
        if (yy < 0 || yy >= f->h) continue;
        const float wy = j ? ay : 1.0f - ay;
        for (int i = 0; i < 2; i++) {
            const int xx = x0 + i;
            if (xx < 0 || xx >= f->w) continue;
            const float w = wy * (i ? ax : 1.0f - ax);
            const float *p = f->px + ((size_t) yy * (size_t) f->w + (size_t) xx) * 4;
            for (int c = 0; c < 4; c++) out[c] += p[c] * w;
        }
    }
}

// Exact separable Gaussian. clamp: taps outside repeat the edge pixels (backdrop-filter);
// else they read transparent.
static void fbuf_blur(FBuf *f, float sigma, int clamp) {
    if (sigma <= 0.05f || f->w <= 0 || f->h <= 0) return;
    int r = (int) ceilf(3.0f * sigma);
    if (r > 256) r = 256;
    float *k = malloc((size_t) (2 * r + 1) * sizeof(float));
    float *tmp = malloc((size_t) f->w * (size_t) f->h * 4 * sizeof(float));
    if (!k || !tmp) { free(k); free(tmp); return; }
    float sum = 0.0f;
    for (int i = -r; i <= r; i++) { k[i + r] = expf(-(float) (i * i) / (2.0f * sigma * sigma)); sum += k[i + r]; }
    for (int i = 0; i <= 2 * r; i++) k[i] /= sum;
    for (int pass = 0; pass < 2; pass++) {
        const float *src = pass ? tmp : f->px;
        float *dst = pass ? f->px : tmp;
        const int n = pass ? f->h : f->w, lines = pass ? f->w : f->h;
        for (int l = 0; l < lines; l++) {
            for (int i = 0; i < n; i++) {
                float acc[4] = {0, 0, 0, 0};
                for (int t = -r; t <= r; t++) {
                    int j = i + t;
                    if (j < 0 || j >= n) {
                        if (!clamp) continue;
                        j = j < 0 ? 0 : n - 1;
                    }
                    const float *p = pass ? src + ((size_t) j * (size_t) f->w + (size_t) l) * 4 : src + ((size_t) l * (size_t) f->w + (size_t) j) * 4;
                    const float w = k[t + r];
                    acc[0] += p[0] * w; acc[1] += p[1] * w; acc[2] += p[2] * w; acc[3] += p[3] * w;
                }
                float *d = pass ? dst + ((size_t) i * (size_t) f->w + (size_t) l) * 4 : dst + ((size_t) l * (size_t) f->w + (size_t) i) * 4;
                memcpy(d, acc, sizeof acc);
            }
        }
    }
    free(k);
    free(tmp);
}

// Color matrix (column-major mat4 + offset) of a group's color filters, CSS Filter Effects 1.
static void filter_matrix(const DlGroup *g, float m[16], float off[4]) {
    float cur[4][4] = {{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}, {0, 0, 0, 1}};
    float cur_off[4] = {0, 0, 0, 0};
    for (int i = 0; i < g->n_filters && i < CSS_MAX_FILTER_OPS; i++) {
        const CssFilterOp *f = &g->filters[i];
        float k[4][4] = {{1, 0, 0, 0}, {0, 1, 0, 0}, {0, 0, 1, 0}, {0, 0, 0, 1}};
        float k_off[4] = {0, 0, 0, 0};
        const float a = f->amount;
        float s;
        switch (f->kind) {
            case CSS_FILTER_GRAYSCALE:
                s = 1.0f - clampf(a, 0.0f, 1.0f);
                k[0][0] = 0.2126f + 0.7874f * s; k[0][1] = 0.7152f - 0.7152f * s; k[0][2] = 0.0722f - 0.0722f * s;
                k[1][0] = 0.2126f - 0.2126f * s; k[1][1] = 0.7152f + 0.2848f * s; k[1][2] = 0.0722f - 0.0722f * s;
                k[2][0] = 0.2126f - 0.2126f * s; k[2][1] = 0.7152f - 0.7152f * s; k[2][2] = 0.0722f + 0.9278f * s;
                break;
            case CSS_FILTER_SEPIA:
                s = 1.0f - clampf(a, 0.0f, 1.0f);
                k[0][0] = 0.393f + 0.607f * s; k[0][1] = 0.769f - 0.769f * s; k[0][2] = 0.189f - 0.189f * s;
                k[1][0] = 0.349f - 0.349f * s; k[1][1] = 0.686f + 0.314f * s; k[1][2] = 0.168f - 0.168f * s;
                k[2][0] = 0.272f - 0.272f * s; k[2][1] = 0.534f - 0.534f * s; k[2][2] = 0.131f + 0.869f * s;
                break;
            case CSS_FILTER_SATURATE:
                s = maxf(a, 0.0f);
                k[0][0] = 0.213f + 0.787f * s; k[0][1] = 0.715f - 0.715f * s; k[0][2] = 0.072f - 0.072f * s;
                k[1][0] = 0.213f - 0.213f * s; k[1][1] = 0.715f + 0.285f * s; k[1][2] = 0.072f - 0.072f * s;
                k[2][0] = 0.213f - 0.213f * s; k[2][1] = 0.715f - 0.715f * s; k[2][2] = 0.072f + 0.928f * s;
                break;
            case CSS_FILTER_HUE_ROTATE: {
                const float rad = a * 3.14159265358979f / 180.0f, c = cosf(rad), sn = sinf(rad);
                k[0][0] = 0.213f + c * 0.787f - sn * 0.213f; k[0][1] = 0.715f - c * 0.715f - sn * 0.715f; k[0][2] = 0.072f - c * 0.072f + sn * 0.928f;
                k[1][0] = 0.213f - c * 0.213f + sn * 0.143f; k[1][1] = 0.715f + c * 0.285f + sn * 0.140f; k[1][2] = 0.072f - c * 0.072f - sn * 0.283f;
                k[2][0] = 0.213f - c * 0.213f - sn * 0.787f; k[2][1] = 0.715f - c * 0.715f + sn * 0.715f; k[2][2] = 0.072f + c * 0.928f + sn * 0.072f;
                break;
            }
            case CSS_FILTER_BRIGHTNESS:
                k[0][0] = k[1][1] = k[2][2] = maxf(a, 0.0f);
                break;
            case CSS_FILTER_CONTRAST:
                k[0][0] = k[1][1] = k[2][2] = maxf(a, 0.0f);
                k_off[0] = k_off[1] = k_off[2] = 0.5f - 0.5f * maxf(a, 0.0f);
                break;
            case CSS_FILTER_INVERT:
                s = clampf(a, 0.0f, 1.0f);
                k[0][0] = k[1][1] = k[2][2] = 1.0f - 2.0f * s;
                k_off[0] = k_off[1] = k_off[2] = s;
                break;
            case CSS_FILTER_OPACITY:
                k[3][3] = clampf(a, 0.0f, 1.0f);
                break;
            default:
                continue;
        }
        float next[4][4], next_off[4];
        for (int r = 0; r < 4; r++) {
            next_off[r] = k_off[r];
            for (int c = 0; c < 4; c++) {
                float v = 0.0f;
                for (int t = 0; t < 4; t++) v += k[r][t] * cur[t][c];
                next[r][c] = v;
                next_off[r] += k[r][c] * cur_off[c];
            }
        }
        memcpy(cur, next, sizeof(cur));
        memcpy(cur_off, next_off, sizeof(cur_off));
    }
    for (int c = 0; c < 4; c++)
        for (int r = 0; r < 4; r++) m[c * 4 + r] = cur[r][c];
    memcpy(off, cur_off, sizeof(float) * 4);
}

static void filter_matrix_range(const DlGroup *g, int i0, int i1, float m[16], float off[4]) {
    DlGroup sub = *g;
    sub.n_filters = 0;
    for (int i = i0; i < i1 && i < CSS_MAX_FILTER_OPS; i++)
        if (g->filters[i].kind != CSS_FILTER_DROP_SHADOW) sub.filters[sub.n_filters++] = g->filters[i];
    filter_matrix(&sub, m, off);
}

static int matrix_identity(const float m[16], const float off[4]) {
    for (int i = 0; i < 16; i++) if (fabsf(m[i] - ((i % 5) == 0 ? 1.0f : 0.0f)) > 1e-6f) return 0;
    return fabsf(off[0]) + fabsf(off[1]) + fabsf(off[2]) + fabsf(off[3]) < 1e-6f;
}

// html_ui.frag mode 7 color path on one premultiplied pixel.
static void apply_matrix(float p[4], const float m[16], const float off[4]) {
    if (p[3] <= 1e-5f) { p[0] = p[1] = p[2] = p[3] = 0.0f; return; }
    const float u[4] = {p[0] / p[3], p[1] / p[3], p[2] / p[3], p[3]};
    float o[4];
    for (int r = 0; r < 4; r++) o[r] = clampf(m[r] * u[0] + m[4 + r] * u[1] + m[8 + r] * u[2] + m[12 + r] * u[3] + off[r], 0.0f, 1.0f);
    p[0] = o[0] * o[3]; p[1] = o[1] * o[3]; p[2] = o[2] * o[3]; p[3] = o[3];
}

static void fbuf_matrix(FBuf *f, const float m[16], const float off[4]) {
    if (matrix_identity(m, off)) return;
    const size_t n = (size_t) f->w * (size_t) f->h;
    for (size_t i = 0; i < n; i++) apply_matrix(f->px + i * 4, m, off);
}

static void fbuf_drop_shadow(FBuf *f, const CssFilterOp *ds, float k) {
    if (!color_visible(ds->shadow.color)) return;
    FBuf sh = {malloc((size_t) f->w * (size_t) f->h * 4 * sizeof(float)), f->w, f->h};
    float *out = malloc((size_t) f->w * (size_t) f->h * 4 * sizeof(float));
    if (!sh.px || !out) { free(sh.px); free(out); return; }
    memcpy(sh.px, f->px, (size_t) f->w * (size_t) f->h * 4 * sizeof(float));
    if (ds->shadow.blur > 0.0f) fbuf_blur(&sh, ds->shadow.blur * 0.5f * k, 0);
    float tint[4];
    color_premul(ds->shadow.color, 1.0f, tint);
    const float dx = ds->shadow.x * k, dy = ds->shadow.y * k;
    for (int y = 0; y < f->h; y++)
        for (int x = 0; x < f->w; x++) {
            float s[4];
            fbuf_sample(&sh, (float) x + 0.5f - dx, (float) y + 0.5f - dy, s);
            const float *c = f->px + ((size_t) y * (size_t) f->w + (size_t) x) * 4;
            float *o = out + ((size_t) y * (size_t) f->w + (size_t) x) * 4;
            for (int i = 0; i < 4; i++) o[i] = c[i] + tint[i] * s[3] * (1.0f - c[3]);
        }
    free(sh.px);
    free(f->px);
    f->px = out;
}

// Filters in order; runs of color matrices fold, drop-shadow and blur are passes of their
// own. The last matrix run [*seg_out, n) is left for the composite.
static void filter_chain(FBuf *f, const DlGroup *g, float k, int clamp, int *seg_out) {
    int seg = 0;
    for (int i = 0; i < g->n_filters && i < CSS_MAX_FILTER_OPS; i++) {
        const uint8_t kind = g->filters[i].kind;
        if (kind != CSS_FILTER_DROP_SHADOW && kind != CSS_FILTER_BLUR) continue;
        if (i > seg) {
            float m[16], off[4];
            filter_matrix_range(g, seg, i, m, off);
            fbuf_matrix(f, m, off);
        }
        if (kind == CSS_FILTER_DROP_SHADOW) fbuf_drop_shadow(f, &g->filters[i], k);
        else if (g->filters[i].amount > 0.0f) fbuf_blur(f, g->filters[i].amount * k, clamp);
        seg = i + 1;
    }
    *seg_out = seg;
}

// Compositing and Blending 1, section 10.
static float blend_soft(float cb, float cs) {
    if (cs <= 0.5f) return cb - (1.0f - 2.0f * cs) * cb * (1.0f - cb);
    const float d = cb <= 0.25f ? ((16.0f * cb - 12.0f) * cb + 4.0f) * cb : sqrtf(cb);
    return cb + (2.0f * cs - 1.0f) * (d - cb);
}
static float blend_dodge(float cb, float cs) { return cb <= 0.0f ? 0.0f : (cs >= 1.0f ? 1.0f : minf(1.0f, cb / (1.0f - cs))); }
static float blend_burn(float cb, float cs) { return cb >= 1.0f ? 1.0f : (cs <= 0.0f ? 0.0f : 1.0f - minf(1.0f, (1.0f - cb) / cs)); }
static float blend_hard1(float cb, float cs) { return cs > 0.5f ? cb + (2.0f * cs - 1.0f) - cb * (2.0f * cs - 1.0f) : cb * 2.0f * cs; }
static float lum3(const float c[3]) { return 0.3f * c[0] + 0.59f * c[1] + 0.11f * c[2]; }
static void clip_color(float c[3]) {
    const float l = lum3(c), n = minf(minf(c[0], c[1]), c[2]), x = maxf(maxf(c[0], c[1]), c[2]);
    for (int i = 0; i < 3; i++) {
        if (n < 0.0f) c[i] = l + (c[i] - l) * l / maxf(l - n, 1e-6f);
        if (x > 1.0f) c[i] = l + (c[i] - l) * (1.0f - l) / maxf(x - l, 1e-6f);
    }
}
static void set_lum(float c[3], float l) {
    const float d = l - lum3(c);
    for (int i = 0; i < 3; i++) c[i] += d;
    clip_color(c);
}
static float sat3(const float c[3]) { return maxf(maxf(c[0], c[1]), c[2]) - minf(minf(c[0], c[1]), c[2]); }
static void set_sat(float c[3], float s) {
    const float mx = maxf(maxf(c[0], c[1]), c[2]), mn = minf(minf(c[0], c[1]), c[2]);
    for (int i = 0; i < 3; i++) c[i] = mx > mn ? (c[i] - mn) * s / (mx - mn) : 0.0f;
}
static void blend_mode(int m, const float cb[3], const float cs[3], float out[3]) {
    float t[3];
    switch (m) {
        case 1: for (int i = 0; i < 3; i++) out[i] = cb[i] * cs[i]; return;
        case 2: for (int i = 0; i < 3; i++) out[i] = cb[i] + cs[i] - cb[i] * cs[i]; return;
        case 3: for (int i = 0; i < 3; i++) out[i] = blend_hard1(cs[i], cb[i]); return;
        case 4: for (int i = 0; i < 3; i++) out[i] = minf(cb[i], cs[i]); return;
        case 5: for (int i = 0; i < 3; i++) out[i] = maxf(cb[i], cs[i]); return;
        case 6: for (int i = 0; i < 3; i++) out[i] = blend_dodge(cb[i], cs[i]); return;
        case 7: for (int i = 0; i < 3; i++) out[i] = blend_burn(cb[i], cs[i]); return;
        case 8: for (int i = 0; i < 3; i++) out[i] = blend_hard1(cb[i], cs[i]); return;
        case 9: for (int i = 0; i < 3; i++) out[i] = blend_soft(cb[i], cs[i]); return;
        case 10: for (int i = 0; i < 3; i++) out[i] = fabsf(cb[i] - cs[i]); return;
        case 11: for (int i = 0; i < 3; i++) out[i] = cb[i] + cs[i] - 2.0f * cb[i] * cs[i]; return;
        case 12: memcpy(t, cs, sizeof t); set_sat(t, sat3(cb)); set_lum(t, lum3(cb)); break;
        case 13: memcpy(t, cb, sizeof t); set_sat(t, sat3(cs)); set_lum(t, lum3(cb)); break;
        case 14: memcpy(t, cs, sizeof t); set_lum(t, lum3(cb)); break;
        case 15: memcpy(t, cb, sizeof t); set_lum(t, lum3(cs)); break;
        default: memcpy(out, cs, sizeof t); return;
    }
    memcpy(out, t, sizeof t);
}

// ---------------------------------------------------------------------------
// groups
// ---------------------------------------------------------------------------

static int item_is_primitive(DlOp op) {
    return op == DL_RECT || op == DL_RRECT || op == DL_BORDER || op == DL_IMAGE || op == DL_GRADIENT ||
           op == DL_GLYPHS || op == DL_BOX_SHADOW || op == DL_TEXT_SHADOW;
}

static int count_group_primitives(const DisplayList *list, int start) {
    int depth = 0, prims = 0;
    for (int i = start; i < list->n; i++) {
        const DlOp op = list->items[i].op;
        if (op == DL_PUSH_GROUP) depth++;
        else if (op == DL_POP_GROUP && --depth == 0) return prims;
        else if (item_is_primitive(op)) prims++;
    }
    return prims;
}

// Switches drawing to layer `t` and resets the clip to its content rect.
static void begin_layer(SwBackend *b, const Target *t) {
    b->target = *t;
    memset(&b->clip, 0, sizeof(b->clip));
    const float r[4] = {0.0f, 0.0f, (float) t->w, (float) t->h};
    intersect_scissor(b, r);
    b->frame.layers++;
}

static void push_group(SwBackend *b, const DisplayList *list, int index) {
    const DlGroup *g = &list->items[index].u.group;
    if (b->n_groups == SWB_MAX_GROUPS) {
        b->skip_depth = 1;
        return;
    }
    GroupFrame *f = &b->groups[b->n_groups++];
    memset(f, 0, sizeof(*f));
    f->group = *g;
    f->opacity = clampf(g->opacity, 0.0f, 1.0f);
    f->saved_opacity_mul = b->opacity_mul;
    if (count_group_primitives(list, index) <= 1 && g->n_filters == 0 && !g->masked && !g->projective && g->blend == CSS_BLEND_NORMAL) {
        f->fast = 1;
        b->opacity_mul *= f->opacity;
        return;
    }
    float pad = 0.0f;
    {
        const float k = group_device_scale(b);
        for (int i = 0; i < g->n_filters && i < CSS_MAX_FILTER_OPS; i++) {
            const CssFilterOp *ds = &g->filters[i];
            if (ds->kind == CSS_FILTER_BLUR) pad += 3.0f * maxf(ds->amount, 0.0f) * k;
            if (ds->kind != CSS_FILTER_DROP_SHADOW) continue;
            pad += ds->shadow.blur * 1.5f * k + maxf(fabsf(ds->shadow.x), fabsf(ds->shadow.y)) * k;
        }
        if (pad > 0.0f) pad = ceilf(pad + 1.0f);
    }
    f->saved_target = b->target;
    f->saved_clip = b->clip;
    f->saved_xform = b->xform;
    f->saved_n_xform = b->n_xform;

    if (g->projective) {
        float pk = group_device_scale(b);
        DlRect r = g->rect;
        const float e = (pad + 2.0f) / pk;
        r = dl_rect(r.x - e, r.y - e, r.w + 2.0f * e, r.h + 2.0f * e);
        if (r.w * pk > SWB_PROJ_MAX) pk = SWB_PROJ_MAX / r.w;
        if (r.h * pk > SWB_PROJ_MAX) pk = SWB_PROJ_MAX / r.h;
        const int pw = (int) ceilf(r.w * pk), ph = (int) ceilf(r.h * pk);
        if (pw <= 0 || ph <= 0 || f->opacity <= 0.0f || !target_alloc(&f->content, pw, ph, r.x * pk, r.y * pk)) {
            f->skip = 1;
            b->skip_depth = 1;
            return;
        }
        f->pk = pk;
        f->prect = r;
        const Mat2D content = {pk / b->scale, 0.0f, 0.0f, pk / b->scale, 0.0f, 0.0f};
        b->xform = content;
        begin_layer(b, &f->content);
        return;
    }

    float bounds[4];
    local_rect_bounds(b, g->rect, bounds);
    bounds[0] = floorf(bounds[0]) - pad; bounds[1] = floorf(bounds[1]) - pad;
    bounds[2] = ceilf(bounds[2]) + pad;  bounds[3] = ceilf(bounds[3]) + pad;
    float limit[4] = {-pad, -pad, (float) b->target.w + pad, (float) b->target.h + pad};
    if (b->clip.sc_on) {
        limit[0] = floorf(b->clip.sc[0]) - pad; limit[1] = floorf(b->clip.sc[1]) - pad;
        limit[2] = ceilf(b->clip.sc[2]) + pad;  limit[3] = ceilf(b->clip.sc[3]) + pad;
    }
    bounds[0] = maxf(bounds[0], limit[0]); bounds[1] = maxf(bounds[1], limit[1]);
    bounds[2] = minf(bounds[2], limit[2]); bounds[3] = minf(bounds[3], limit[3]);
    const int bw = (int) ceilf(bounds[2] - bounds[0]), bh = (int) ceilf(bounds[3] - bounds[1]);
    f->bx = (int) bounds[0];
    f->by = (int) bounds[1];
    if (bw <= 0 || bh <= 0 || f->opacity <= 0.0f ||
        !target_alloc(&f->content, bw, bh, b->target.ox + (float) f->bx, b->target.oy + (float) f->by)) {
        f->skip = 1;
        b->skip_depth = 1;
        return;
    }
    begin_layer(b, &f->content);
}

static void begin_mask(SwBackend *b) {
    if (!b->n_groups) return;
    GroupFrame *f = &b->groups[b->n_groups - 1];
    if (f->fast || f->skip || f->in_mask || !f->group.masked) return;
    f->in_mask = 1;
    if (!target_alloc(&f->mask, f->content.w, f->content.h, f->content.ox, f->content.oy)) {
        b->skip_depth = 1;
        return;
    }
    begin_layer(b, &f->mask);
}

// Draws a projective group's content through its homography (inverse mapped per pixel).
static void composite_projective(SwBackend *b, const GroupFrame *f, const FBuf *src, const float m[16], const float off[4], float op) {
    const float *h = f->group.h;
    const DlRect r = f->prect;
    // bounds of the projected rect
    float bx0 = 1e30f, by0 = 1e30f, bx1 = -1e30f, by1 = -1e30f;
    const float cx[4] = {r.x, r.x + r.w, r.x + r.w, r.x}, cy[4] = {r.y, r.y, r.y + r.h, r.y + r.h};
    for (int i = 0; i < 4; i++) {
        const float w = h[6] * cx[i] + h[7] * cy[i] + h[8];
        if (w <= 1e-4f) return;
        float tx, ty;
        to_target(b, (h[0] * cx[i] + h[1] * cy[i] + h[2]) / w, (h[3] * cx[i] + h[4] * cy[i] + h[5]) / w, &tx, &ty);
        bx0 = minf(bx0, tx); by0 = minf(by0, ty); bx1 = maxf(bx1, tx); by1 = maxf(by1, ty);
    }
    // inverse homography (adjugate)
    float hi[9];
    hi[0] = h[4] * h[8] - h[5] * h[7]; hi[1] = h[2] * h[7] - h[1] * h[8]; hi[2] = h[1] * h[5] - h[2] * h[4];
    hi[3] = h[5] * h[6] - h[3] * h[8]; hi[4] = h[0] * h[8] - h[2] * h[6]; hi[5] = h[2] * h[3] - h[0] * h[5];
    hi[6] = h[3] * h[7] - h[4] * h[6]; hi[7] = h[1] * h[6] - h[0] * h[7]; hi[8] = h[0] * h[4] - h[1] * h[3];
    const Mat2D xm = b->xform;
    const float det = xm.a * xm.d - xm.b * xm.c;
    if (fabsf(det) < 1e-12f) return;
    int box[4];
    clip_box(b, box);
    const int x0 = (int) maxf((float) box[0], floorf(bx0)), y0 = (int) maxf((float) box[1], floorf(by0));
    const int x1 = (int) minf((float) box[2], ceilf(bx1)), y1 = (int) minf((float) box[3], ceilf(by1));
    for (int y = y0; y < y1; y++)
        for (int x = x0; x < x1; x++) {
            const float dx = ((float) x + 0.5f + b->target.ox) / b->scale - xm.e;
            const float dy = ((float) y + 0.5f + b->target.oy) / b->scale - xm.f;
            const float X = (xm.d * dx - xm.c * dy) / det, Y = (-xm.b * dx + xm.a * dy) / det;
            const float w = hi[6] * X + hi[7] * Y + hi[8];
            if (fabsf(w) < 1e-9f) continue;
            const float lx = (hi[0] * X + hi[1] * Y + hi[2]) / w, ly = (hi[3] * X + hi[4] * Y + hi[5]) / w;
            float s[4];
            fbuf_sample(src, (lx - r.x) * f->pk, (ly - r.y) * f->pk, s);
            apply_matrix(s, m, off);
            for (int c = 0; c < 4; c++) s[c] *= op;
            put_px(b, x, y, s);
        }
}

static void pop_group(SwBackend *b) {
    if (!b->n_groups) return;
    GroupFrame *f = &b->groups[--b->n_groups];
    if (f->fast) {
        b->opacity_mul = f->saved_opacity_mul;
        return;
    }
    if (f->skip) return;
    b->target = f->saved_target;
    b->clip = f->saved_clip;
    b->xform = f->saved_xform;
    b->n_xform = f->saved_n_xform;

    const DlGroup *g = &f->group;
    const float k = g->projective ? f->pk : group_device_scale(b);
    FBuf src;
    if (!fbuf_from_target(&f->content, &src)) {
        target_free(&f->content);
        target_free(&f->mask);
        return;
    }
    int seg = 0;
    filter_chain(&src, g, k, 0, &seg);
    float m[16], off[4];
    filter_matrix_range(g, seg, g->n_filters, m, off);
    const int ident = matrix_identity(m, off);
    const float op = f->opacity * b->opacity_mul;
    const int masked = g->masked && f->mask.px;

    if (g->projective) {
        composite_projective(b, f, &src, m, off, op);
    } else {
        int box[4];
        clip_box(b, box);
        const int blend = g->blend != CSS_BLEND_NORMAL && !masked;
        for (int j = 0; j < src.h; j++) {
            const int y = f->by + j;
            if (y < box[1] || y >= box[3]) continue;
            for (int i = 0; i < src.w; i++) {
                const int x = f->bx + i;
                if (x < box[0] || x >= box[2]) continue;
                float s[4];
                memcpy(s, src.px + ((size_t) j * (size_t) src.w + (size_t) i) * 4, sizeof s);
                if (!ident) apply_matrix(s, m, off);
                float a = op;
                if (masked) a *= (float) f->mask.px[(size_t) j * (size_t) f->mask.stride + (size_t) i * 4 + 3] / 255.0f;
                if (blend && s[3] > 1e-5f) {
                    const uint8_t *d = b->target.px + (size_t) y * (size_t) b->target.stride + (size_t) x * 4;
                    const float ab = (float) d[3] / 255.0f;
                    float cb[3] = {0, 0, 0}, cs[3] = {s[0] / s[3], s[1] / s[3], s[2] / s[3]}, bm[3];
                    if (ab > 1e-5f) for (int c = 0; c < 3; c++) cb[c] = (float) d[c] / 255.0f / ab;
                    blend_mode(g->blend, cb, cs, bm);
                    for (int c = 0; c < 3; c++) s[c] = (cs[c] + (bm[c] - cs[c]) * ab) * s[3];
                }
                for (int c = 0; c < 4; c++) s[c] *= a;
                put_px(b, x, y, s);
            }
        }
    }
    fbuf_free(&src);
    target_free(&f->content);
    target_free(&f->mask);
}

// backdrop-filter: the pixels already under the element are filtered (edges clamped) and
// drawn back through its rounded border box.
static void draw_backdrop(SwBackend *b, const DlItem *it) {
    const float op = clampf(it->u.backdrop.opacity, 0.0f, 1.0f) * b->opacity_mul;
    const int n = it->u.backdrop.n_filters;
    if (op <= 0.0f || n <= 0) return;
    const float k = group_device_scale(b);
    float pad = 0.0f;
    for (int i = 0; i < n && i < CSS_MAX_FILTER_OPS; i++)
        if (it->u.backdrop.filters[i].kind == CSS_FILTER_BLUR) pad += 3.0f * maxf(it->u.backdrop.filters[i].amount, 0.0f) * k;
    pad = ceilf(pad);
    Target src_t = b->target;
    int sdx = 0, sdy = 0;
    if (it->u.backdrop.from_parent && b->n_groups > 0) {
        const GroupFrame *gf = &b->groups[b->n_groups - 1];
        if (!gf->fast && !gf->skip && !gf->group.projective && gf->content.px) {
            src_t = gf->saved_target;
            sdx = gf->bx;
            sdy = gf->by;
        }
    }
    float r[4];
    local_rect_bounds(b, it->u.backdrop.rect, r);
    int box[4];
    clip_box(b, box);
    const int vx0 = (int) maxf(floorf(r[0]), (float) box[0]), vy0 = (int) maxf(floorf(r[1]), (float) box[1]);
    const int vx1 = (int) minf(ceilf(r[2]), (float) box[2]), vy1 = (int) minf(ceilf(r[3]), (float) box[3]);
    if (vx1 <= vx0 || vy1 <= vy0) return;
    const int x0 = (int) maxf((float) -sdx, (float) vx0 - pad), y0 = (int) maxf((float) -sdy, (float) vy0 - pad);
    const int x1 = (int) minf((float) (src_t.w - sdx), (float) vx1 + pad), y1 = (int) minf((float) (src_t.h - sdy), (float) vy1 + pad);
    const int rw = x1 - x0, rh = y1 - y0;
    if (rw <= 0 || rh <= 0) return;
    FBuf f = {malloc((size_t) rw * (size_t) rh * 4 * sizeof(float)), rw, rh};
    if (!f.px) return;
    for (int y = 0; y < rh; y++) {
        const uint8_t *s = src_t.px + (size_t) (y0 + sdy + y) * (size_t) src_t.stride + (size_t) (x0 + sdx) * 4;
        for (int i = 0; i < rw * 4; i++) f.px[(size_t) y * (size_t) rw * 4 + (size_t) i] = (float) s[i] / 255.0f;
    }
    DlGroup g;
    memset(&g, 0, sizeof(g));
    g.n_filters = n < CSS_MAX_FILTER_OPS ? n : CSS_MAX_FILTER_OPS;
    memcpy(g.filters, it->u.backdrop.filters, sizeof(g.filters));
    int seg = 0;
    filter_chain(&f, &g, k, 1, &seg);
    float m[16], off[4];
    filter_matrix_range(&g, seg, g.n_filters, m, off);
    push_clip_rrect(b, it->u.backdrop.rect, it->u.backdrop.radii);
    clip_box(b, box);
    for (int y = 0; y < rh; y++) {
        const int ty = y0 + y;
        if (ty < box[1] || ty >= box[3]) continue;
        for (int x = 0; x < rw; x++) {
            const int tx = x0 + x;
            if (tx < box[0] || tx >= box[2]) continue;
            float s[4];
            memcpy(s, f.px + ((size_t) y * (size_t) rw + (size_t) x) * 4, sizeof s);
            apply_matrix(s, m, off);
            for (int c = 0; c < 4; c++) s[c] *= op;
            put_px(b, tx, ty, s);
        }
    }
    pop_clip(b);
    fbuf_free(&f);
}

static void draw_text_shadow_blurred(SwBackend *b, const DlItem *it) {
    const float pad = ceilf(it->u.text_shadow.blur * 1.5f * b->scale + 1.0f);
    float bounds[4];
    local_rect_bounds(b, dl_rect(it->u.text_shadow.bounds.x + it->u.text_shadow.dx, it->u.text_shadow.bounds.y + it->u.text_shadow.dy,
                                 it->u.text_shadow.bounds.w, it->u.text_shadow.bounds.h), bounds);
    bounds[0] = floorf(bounds[0]) - pad; bounds[1] = floorf(bounds[1]) - pad;
    bounds[2] = ceilf(bounds[2]) + pad;  bounds[3] = ceilf(bounds[3]) + pad;
    const int bw = (int) (bounds[2] - bounds[0]), bh = (int) (bounds[3] - bounds[1]);
    if (bw <= 0 || bh <= 0 || bw > 16384 || bh > 16384) return;
    Target layer;
    if (!target_alloc(&layer, bw, bh, b->target.ox + bounds[0], b->target.oy + bounds[1])) return;
    const Target saved_t = b->target;
    const ClipState saved_c = b->clip;
    const float saved_op = b->opacity_mul;
    begin_layer(b, &layer);
    b->opacity_mul = 1.0f;
    draw_glyphs(b, it->u.text_shadow.quads, it->u.text_shadow.n, it->u.text_shadow.color, it->u.text_shadow.dx, it->u.text_shadow.dy);
    b->opacity_mul = saved_op;
    b->target = saved_t;
    b->clip = saved_c;
    FBuf f;
    if (!fbuf_from_target(&layer, &f)) { target_free(&layer); return; }
    target_free(&layer);
    fbuf_blur(&f, it->u.text_shadow.blur * 0.5f * b->scale, 0);
    int box[4];
    clip_box(b, box);
    const int ox = (int) bounds[0], oy = (int) bounds[1];
    for (int y = 0; y < bh; y++) {
        const int ty = oy + y;
        if (ty < box[1] || ty >= box[3]) continue;
        for (int x = 0; x < bw; x++) {
            const int tx = ox + x;
            if (tx < box[0] || tx >= box[2]) continue;
            float s[4];
            memcpy(s, f.px + ((size_t) y * (size_t) bw + (size_t) x) * 4, sizeof s);
            for (int c = 0; c < 4; c++) s[c] *= b->opacity_mul;
            put_px(b, tx, ty, s);
        }
    }
    fbuf_free(&f);
}

// ---------------------------------------------------------------------------
// culling and submission
// ---------------------------------------------------------------------------

static int glyph_bounds(const DlGlyphQuad *q, int n, float dx, float dy, DlRect *out) {
    if (!q || n <= 0) return 0;
    float x0 = 1e30f, y0 = 1e30f, x1 = -1e30f, y1 = -1e30f;
    for (int i = 0; i < n; i++) {
        x0 = minf(x0, q[i].x); y0 = minf(y0, q[i].y);
        x1 = maxf(x1, q[i].x + q[i].w); y1 = maxf(y1, q[i].y + q[i].h);
    }
    *out = dl_rect(x0 + dx, y0 + dy, x1 - x0, y1 - y0);
    return 1;
}

static int item_culled(const SwBackend *b, const DlItem *it) {
    DlRect r;
    float pad = 0.0f;
    switch (it->op) {
        case DL_RECT: r = it->u.rect.rect; break;
        case DL_RRECT: r = it->u.rrect.rect; break;
        case DL_BORDER: r = it->u.border.rect; break;
        case DL_IMAGE: r = it->u.image.dst; break;
        case DL_GRADIENT: r = it->u.gradient.rect; break;
        case DL_GLYPHS:
            if (!glyph_bounds(it->u.glyphs.quads, it->u.glyphs.n, 0.0f, 0.0f, &r)) return 0;
            break;
        case DL_TEXT_SHADOW:
            if (!glyph_bounds(it->u.text_shadow.quads, it->u.text_shadow.n, it->u.text_shadow.dx, it->u.text_shadow.dy, &r)) return 0;
            pad = it->u.text_shadow.blur * 1.5f;
            break;
        case DL_BOX_SHADOW:
            r = it->u.box_shadow.rect;
            if (!it->u.box_shadow.inset) {
                r.x += it->u.box_shadow.dx;
                r.y += it->u.box_shadow.dy;
                pad = it->u.box_shadow.blur * 1.5f + fabsf(it->u.box_shadow.spread);
            }
            break;
        default: return 0;
    }
    if (!(r.w >= 0.0f) || !(r.h >= 0.0f)) return 0;
    float t[4];
    local_rect_bounds(b, dl_rect(r.x - pad, r.y - pad, r.w + 2.0f * pad, r.h + 2.0f * pad), t);
    float lim[4] = {0.0f, 0.0f, (float) b->target.w, (float) b->target.h};
    if (b->clip.sc_on) memcpy(lim, b->clip.sc, sizeof(lim));
    return t[2] + SWB_CULL_PAD < lim[0] || t[0] - SWB_CULL_PAD > lim[2] || t[3] + SWB_CULL_PAD < lim[1] || t[1] - SWB_CULL_PAD > lim[3];
}

static int default_threads(void) {
    const char *env = getenv("VIBE_HTML_RASTER_THREADS");
    long n = env && *env ? atol(env) : sysconf(_SC_NPROCESSORS_ONLN);
    if (n < 1) n = 1;
    if (n > 16) n = 16;
    return (int) n;
}

SwBackend *swb_create(void) {
    SwBackend *b = calloc(1, sizeof(SwBackend));
    if (!b) return NULL;
    for (int r = 0; r < 8; r++)
        for (int i = 0; i < 256; i++) b->gamma[r][i] = (uint8_t) i;
    b->threads = default_threads();
    return b;
}

static void backend_reset_frame(SwBackend *b) {
    while (b->n_clips) pop_clip(b);
    for (int i = 0; i < b->n_groups; i++) {
        target_free(&b->groups[i].content);
        target_free(&b->groups[i].mask);
    }
    b->n_groups = 0;
}

void swb_destroy(SwBackend *b) {
    if (!b) return;
    backend_reset_frame(b);
    for (int i = 0; i < SWB_MAX_THREADS; i++) swb_destroy(b->workers[i]);
    free(b);
}

void swb_set_threads(SwBackend *b, int n) {
    if (!b) return;
    b->threads = n < 1 ? 1 : n > SWB_MAX_THREADS ? SWB_MAX_THREADS : n;
}

void swb_set_text_gamma(SwBackend *b, const uint8_t lut[8][256]) {
    if (b && lut) memcpy(b->gamma, lut, sizeof(b->gamma));
}

void swb_set_image_resolver(SwBackend *b, SwbImageResolver fn, void *user) {
    if (!b) return;
    b->image_resolver = fn;
    b->image_resolver_user = user;
}

void swb_set_lazy_image_resolver(SwBackend *b, SwbLazyImageResolver fn, void *user) {
    if (!b) return;
    b->lazy_resolver = fn;
    b->lazy_resolver_user = user;
}

void swb_begin(SwBackend *b, const SwSurface *target, float device_scale) {
    if (!b || b->in_frame || !target || !target->px) return;
    b->in_frame = 1;
    b->scale = device_scale > 0.0f ? device_scale : 1.0f;
    memset(&b->frame, 0, sizeof(b->frame));
    memset(&b->root, 0, sizeof(b->root));
    b->root.px = target->px;
    b->root.w = target->w;
    b->root.h = target->h;
    b->root.stride = target->stride;
    b->root.ox = target->ox;
    b->root.oy = target->oy;
    b->target = b->root;
    b->xform = dl_mat2d_identity();
    b->n_xform = 0;
    memset(&b->clip, 0, sizeof(b->clip));
    b->n_clips = 0;
    b->n_groups = 0;
    b->opacity_mul = 1.0f;
    b->skip_depth = 0;
}

// Draws `list` under the current clip (the whole target, or a worker's band).
static void submit_items(SwBackend *b, const DisplayList *list) {
    const ClipState base = b->clip;
    for (int i = 0; i < list->n; i++) {
        const DlItem *it = &list->items[i];
        if (b->skip_depth) {
            if (it->op == DL_PUSH_GROUP) b->skip_depth++;
            else if (it->op == DL_POP_GROUP && --b->skip_depth == 0) pop_group(b);
            continue;
        }
        if (item_is_primitive(it->op)) {
            if (item_culled(b, it)) {
                b->frame.culled++;
                continue;
            }
            b->frame.items++;
        }
        switch (it->op) {
            case DL_RECT: draw_rrect(b, it->u.rect.rect, dl_radii_all(0.0f), it->u.rect.color); break;
            case DL_RRECT: draw_rrect(b, it->u.rrect.rect, it->u.rrect.radii, it->u.rrect.color); break;
            case DL_BORDER: draw_border(b, it); break;
            case DL_IMAGE: draw_image(b, it); break;
            case DL_GRADIENT: draw_gradient(b, it); break;
            case DL_GLYPHS: draw_glyphs(b, it->u.glyphs.quads, it->u.glyphs.n, it->u.glyphs.color, 0.0f, 0.0f); break;
            case DL_BOX_SHADOW: draw_box_shadow(b, it); break;
            case DL_TEXT_SHADOW:
                if (it->u.text_shadow.blur > 0.0f) draw_text_shadow_blurred(b, it);
                else draw_glyphs(b, it->u.text_shadow.quads, it->u.text_shadow.n, it->u.text_shadow.color, it->u.text_shadow.dx, it->u.text_shadow.dy);
                break;
            case DL_PUSH_CLIP_RECT: push_clip_rrect(b, it->u.clip_rect.rect, dl_radii_all(0.0f)); break;
            case DL_PUSH_CLIP_RRECT: push_clip_rrect(b, it->u.clip_rrect.rect, it->u.clip_rrect.radii); break;
            case DL_PUSH_CLIP_POLY: push_clip_poly(b, it->u.clip_poly.pts, it->u.clip_poly.n, it->u.clip_poly.evenodd); break;
            case DL_POP_CLIP: pop_clip(b); break;
            case DL_PUSH_TRANSFORM:
                if (b->n_xform < SWB_MAX_XFORMS) {
                    b->xform_stack[b->n_xform++] = b->xform;
                    b->xform = mat_mul(&b->xform, &it->u.transform.m);
                }
                break;
            case DL_POP_TRANSFORM:
                if (b->n_xform > 0) b->xform = b->xform_stack[--b->n_xform];
                break;
            case DL_PUSH_GROUP: push_group(b, list, i); break;
            case DL_POP_GROUP: pop_group(b); break;
            case DL_MASK_BEGIN: begin_mask(b); break;
            case DL_BACKDROP: draw_backdrop(b, it); break;
            case DL_SCROLL_OFFSET: {
                const Mat2D t = {1, 0, 0, 1, it->u.scroll.dx, it->u.scroll.dy};
                b->xform = mat_mul(&b->xform, &t);
                break;
            }
            default: break;
        }
    }
    // unbalanced lists: unwind so the next list starts clean
    while (b->n_groups) pop_group(b);
    while (b->n_clips) pop_clip(b);
    b->target = b->root;
    b->clip = base;
    b->xform = dl_mat2d_identity();
    b->n_xform = 0;
    b->skip_depth = 0;
    b->opacity_mul = 1.0f;
}

typedef struct {
    SwBackend *worker;
    const DisplayList *list;
    atomic_int *next_band;
    int bands, band_rows;
} BandJob;

static void *band_main(void *arg) {
    BandJob *job = arg;
    SwBackend *w = job->worker;
    for (;;) {
        const int band = atomic_fetch_add(job->next_band, 1);
        if (band >= job->bands) break;
        const float y0 = (float) (band * job->band_rows);
        const float y1 = minf((float) ((band + 1) * job->band_rows), (float) w->root.h);
        memset(&w->clip, 0, sizeof(w->clip));
        const float r[4] = {0.0f, y0, (float) w->root.w, y1};
        intersect_scissor(w, r);
        submit_items(w, job->list);
    }
    return NULL;
}

void swb_submit(SwBackend *b, const DisplayList *list) {
    if (!b || !b->in_frame || !list) return;
    // backdrop-filter reads pixels across horizontal band edges that a neighbour band may
    // still be drawing; run single-threaded whenever the list has any DL_BACKDROP item.
    int has_backdrop = 0;
    for (int i = 0; i < list->n; i++) {
        if (list->items[i].op == DL_BACKDROP) { has_backdrop = 1; break; }
    }
    const int bands = (b->root.h + SWB_BAND_ROWS - 1) / SWB_BAND_ROWS;
    int nt = b->threads < bands ? b->threads : bands;
    if (nt <= 1 || b->is_worker || has_backdrop) {
        submit_items(b, list);
        return;
    }
    pthread_t tids[SWB_MAX_THREADS];
    BandJob jobs[SWB_MAX_THREADS];
    atomic_int next_band = 0;
    int started = 0;
    for (int t = 0; t < nt; t++) {
        SwBackend *w = b->workers[t];
        if (!w) {
            w = b->workers[t] = calloc(1, sizeof(SwBackend));
            if (!w) break;
            w->is_worker = 1;
            w->threads = 1;
        }
        w->image_resolver = b->image_resolver;
        w->image_resolver_user = b->image_resolver_user;
        w->lazy_resolver = b->lazy_resolver;
        w->lazy_resolver_user = b->lazy_resolver_user;
        memcpy(w->gamma, b->gamma, sizeof(w->gamma));
        w->in_frame = 0;
        const SwSurface surf = {b->root.px, b->root.w, b->root.h, b->root.stride, b->root.ox, b->root.oy};
        swb_begin(w, &surf, b->scale);
        jobs[t] = (BandJob){w, list, &next_band, bands, SWB_BAND_ROWS};
        if (t == 0) continue;   // band 0's worker runs on this thread
        if (pthread_create(&tids[t], NULL, band_main, &jobs[t]) != 0) break;
        started = t;
    }
    if (b->workers[0]) band_main(&jobs[0]);
    for (int t = 1; t <= started; t++) pthread_join(tids[t], NULL);
    for (int t = 0; t <= started && t < nt; t++) {
        SwBackend *w = b->workers[t];
        if (!w) continue;
        b->frame.items += w->frame.items;
        b->frame.culled += w->frame.culled;
        b->frame.layers += w->frame.layers;
        b->frame.pixels += w->frame.pixels;
        w->in_frame = 0;
    }
}

void swb_end(SwBackend *b) {
    if (!b || !b->in_frame) return;
    b->in_frame = 0;
    b->stats = b->frame;
}

SwbStats swb_stats(const SwBackend *b) {
    SwbStats s = {0, 0, 0, 0};
    return b ? b->stats : s;
}
