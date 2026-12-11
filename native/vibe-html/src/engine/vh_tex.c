// vh_tex.c: the texture seam (vh_tex.h). Software mode keeps texels in a table of
// VhTexData; GL mode forwards to vh_tex_gl.c (built with VIBE_HTML_GL only).
#include "vh_tex.h"

#include <stdlib.h>
#include <string.h>

#ifdef VIBE_HTML_GL
unsigned vh_tex_gl_create(int w, int h, VhTexFormat fmt, const void *px, int flags);
int vh_tex_gl_update(unsigned tex, int x, int y, int w, int h, VhTexFormat fmt, int smooth, const void *px);
void vh_tex_gl_destroy(unsigned tex);
int vh_tex_gl_read(unsigned tex, VhTexFormat fmt, void *out);
#endif

static int g_gl;

// Software table: slot i holds id i + 1. Freed slots are reused (free list through `next_free`).
typedef struct Slot {
    VhTexData *data;
    unsigned next_free;
} Slot;

static Slot *g_slots;
static unsigned g_n, g_cap, g_free;

// GL mode needs the format and smoothing of a GL name for updates; a small side table.
typedef struct GlInfo { unsigned tex; VhTexFormat fmt; int flags; } GlInfo;
static GlInfo *g_gl_info;
static unsigned g_gl_n, g_gl_cap;

void vh_tex_use_gl(const int on)
{
#ifdef VIBE_HTML_GL
    g_gl = on ? 1 : 0;
#else
    (void) on;
    g_gl = 0;
#endif
}

int vh_tex_is_gl(void) { return g_gl; }

static GlInfo *gl_info(const unsigned tex)
{
    for (unsigned i = 0; i < g_gl_n; i++)
        if (g_gl_info[i].tex == tex) return &g_gl_info[i];
    return NULL;
}

static void free_levels(VhTexData *t)
{
    for (int i = 0; i < VH_TEX_MAX_LEVELS; i++) {
        free(t->level[i]);
        t->level[i] = NULL;
    }
}

unsigned vh_tex_create(const int w, const int h, const VhTexFormat fmt, const void *px, const int flags)
{
    if (w <= 0 || h <= 0) return 0;
#ifdef VIBE_HTML_GL
    if (g_gl) {
        const unsigned tex = vh_tex_gl_create(w, h, fmt, px, flags);
        if (!tex) return 0;
        if (g_gl_n == g_gl_cap) {
            const unsigned cap = g_gl_cap ? g_gl_cap * 2 : 64;
            GlInfo *n = realloc(g_gl_info, cap * sizeof *n);
            if (!n) return tex;
            g_gl_info = n;
            g_gl_cap = cap;
        }
        g_gl_info[g_gl_n++] = (GlInfo){tex, fmt, flags};
        return tex;
    }
#endif
    VhTexData *t = calloc(1, sizeof *t);
    if (!t) return 0;
    const size_t bytes = (size_t) w * (size_t) h * (size_t) fmt;
    t->level[0] = px ? malloc(bytes) : calloc(bytes, 1);
    if (!t->level[0]) {
        free(t);
        return 0;
    }
    if (px) memcpy(t->level[0], px, bytes);
    t->w = t->lw[0] = w;
    t->h = t->lh[0] = h;
    t->fmt = fmt;
    t->flags = flags;
    t->levels = 1;
    t->mips_dirty = (flags & VH_TEX_SMOOTH) != 0;

    unsigned idx;
    if (g_free) {
        idx = g_free - 1;
        g_free = g_slots[idx].next_free;
    } else {
        if (g_n == g_cap) {
            const unsigned cap = g_cap ? g_cap * 2 : 256;
            Slot *n = realloc(g_slots, cap * sizeof *n);
            if (!n) {
                free_levels(t);
                free(t);
                return 0;
            }
            g_slots = n;
            g_cap = cap;
        }
        idx = g_n++;
    }
    g_slots[idx].data = t;
    g_slots[idx].next_free = 0;
    return idx + 1;
}

VhTexData *vh_tex_data(const unsigned tex)
{
    if (g_gl || !tex || tex > g_n) return NULL;
    return g_slots[tex - 1].data;
}

int vh_tex_update(const unsigned tex, const int x, const int y, const int w, const int h, const void *px)
{
    if (!tex || !px || w <= 0 || h <= 0) return 0;
#ifdef VIBE_HTML_GL
    if (g_gl) {
        const GlInfo *gi = gl_info(tex);
        const VhTexFormat fmt = gi ? gi->fmt : VH_TEX_RGBA8;
        return vh_tex_gl_update(tex, x, y, w, h, fmt, gi && (gi->flags & VH_TEX_SMOOTH), px);
    }
#endif
    VhTexData *t = vh_tex_data(tex);
    if (!t || x < 0 || y < 0 || x + w > t->w || y + h > t->h) return 0;
    const size_t bpp = (size_t) t->fmt;
    for (int r = 0; r < h; r++)
        memcpy(t->level[0] + ((size_t) (y + r) * (size_t) t->w + (size_t) x) * bpp,
               (const uint8_t *) px + (size_t) r * (size_t) w * bpp, (size_t) w * bpp);
    if (t->flags & VH_TEX_SMOOTH) t->mips_dirty = 1;
    return 1;
}

void vh_tex_destroy(const unsigned tex)
{
    if (!tex) return;
#ifdef VIBE_HTML_GL
    if (g_gl) {
        GlInfo *gi = gl_info(tex);
        if (gi) *gi = g_gl_info[--g_gl_n];
        vh_tex_gl_destroy(tex);
        return;
    }
#endif
    VhTexData *t = vh_tex_data(tex);
    if (!t) return;
    free_levels(t);
    free(t);
    g_slots[tex - 1].data = NULL;
    g_slots[tex - 1].next_free = g_free;
    g_free = tex;
}

int vh_tex_read(const unsigned tex, void *out)
{
#ifdef VIBE_HTML_GL
    if (g_gl) {
        const GlInfo *gi = gl_info(tex);
        return vh_tex_gl_read(tex, gi ? gi->fmt : VH_TEX_RGBA8, out);
    }
#endif
    const VhTexData *t = vh_tex_data(tex);
    if (!t || !out) return 0;
    memcpy(out, t->level[0], (size_t) t->w * (size_t) t->h * (size_t) t->fmt);
    return 1;
}

// One 2x2 box-filter step, like glGenerateMipmap on the premultiplied texels (odd sizes
// fold the last row / column in with a 3-tap weight so no texel is dropped).
static uint8_t *downsample(const uint8_t *src, const int sw, const int sh, const int bpp, int *dw, int *dh)
{
    const int w = sw > 1 ? sw / 2 : 1, h = sh > 1 ? sh / 2 : 1;
    uint8_t *dst = malloc((size_t) w * (size_t) h * (size_t) bpp);
    if (!dst) return NULL;
    for (int y = 0; y < h; y++) {
        const int y0 = sh > 1 ? 2 * y : 0;
        const int ny = (sh > 1 && (sh & 1) && y == h - 1) ? 3 : (sh > 1 ? 2 : 1);
        for (int x = 0; x < w; x++) {
            const int x0 = sw > 1 ? 2 * x : 0;
            const int nx = (sw > 1 && (sw & 1) && x == w - 1) ? 3 : (sw > 1 ? 2 : 1);
            for (int c = 0; c < bpp; c++) {
                unsigned sum = 0;
                for (int j = 0; j < ny; j++)
                    for (int i = 0; i < nx; i++) sum += src[((size_t) (y0 + j) * (size_t) sw + (size_t) (x0 + i)) * (size_t) bpp + (size_t) c];
                const unsigned n = (unsigned) (nx * ny);
                dst[((size_t) y * (size_t) w + (size_t) x) * (size_t) bpp + (size_t) c] = (uint8_t) ((sum + n / 2) / n);
            }
        }
    }
    *dw = w;
    *dh = h;
    return dst;
}

static void build_mips(VhTexData *t)
{
    for (int i = 1; i < VH_TEX_MAX_LEVELS; i++) {
        free(t->level[i]);
        t->level[i] = NULL;
    }
    t->levels = 1;
    int w = t->w, h = t->h;
    while ((w > 1 || h > 1) && t->levels < VH_TEX_MAX_LEVELS) {
        int nw, nh;
        uint8_t *n = downsample(t->level[t->levels - 1], w, h, (int) t->fmt, &nw, &nh);
        if (!n) break;
        t->level[t->levels] = n;
        t->lw[t->levels] = nw;
        t->lh[t->levels] = nh;
        t->levels++;
        w = nw;
        h = nh;
    }
    t->mips_dirty = 0;
}

const uint8_t *vh_tex_level(VhTexData *t, int lvl, int *w, int *h)
{
    if (!t) return NULL;
    if (lvl > 0 && (t->flags & VH_TEX_SMOOTH) && t->mips_dirty) build_mips(t);
    if (lvl >= t->levels) lvl = t->levels - 1;
    if (lvl < 0) lvl = 0;
    *w = t->lw[lvl];
    *h = t->lh[lvl];
    return t->level[lvl];
}
