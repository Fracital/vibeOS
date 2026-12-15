// vh_canvas_text.c: glyph bitmaps for a script runtime's canvas 2D fillText / measureText
// (vibeNative, rust/crates/vibe-box/src/native/text.rs). Thin FreeType wrapper, so the Rust side
// needs no FreeType struct layouts. Faces are loaded from files (TTF, OTF, WOFF, WOFF2).
// Not thread safe: callers serialize like every other vibe-html call.
#include <ft2build.h>
#include FT_FREETYPE_H
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static FT_Library g_ft;
static FT_Face g_faces[64];
static int g_nfaces;
static uint8_t *g_scratch_buf;
static size_t g_scratch_cap;

enum {
    VHC_GLYPH_MODE_GRAY = 0,
    VHC_GLYPH_MODE_MONO = 1,
    VHC_GLYPH_MODE_LCD  = 2,
};

static uint8_t *vhc_scratch(size_t need)
{
    if (need == 0) return (uint8_t *) "";
    if (need > g_scratch_cap) {
        size_t cap = need < 4096 ? 4096 : need;
        uint8_t *nb = (uint8_t *) realloc(g_scratch_buf, cap);
        if (!nb) return NULL;
        g_scratch_buf = nb;
        g_scratch_cap = cap;
    }
    return g_scratch_buf;
}

// Returns a face id >= 0, -1 on failure.
int vhc_font_open(const char *path)
{
    if (!g_ft && FT_Init_FreeType(&g_ft)) return -1;
    if (g_nfaces >= 64) return -1;
    FT_Face f;
    if (FT_New_Face(g_ft, path, 0, &f)) return -1;
    g_faces[g_nfaces] = f;
    return g_nfaces++;
}

// The face's line metrics at px: ascender and descender (positive down), in px.
void vhc_font_metrics(int face, float px, float *ascent, float *descent)
{
    *ascent = px * 0.8f;
    *descent = px * 0.2f;
    if (face < 0 || face >= g_nfaces) return;
    FT_Face f = g_faces[face];
    if (FT_Set_Pixel_Sizes(f, 0, (FT_UInt) (px + 0.5f))) return;
    *ascent = (float) f->size->metrics.ascender / 64.0f;
    *descent = (float) -f->size->metrics.descender / 64.0f;
}

// Renders code point cp at px using the requested FreeType smoothing mode:
//   0 (VHC_GLYPH_MODE_GRAY): 8-bit grayscale AA (FT_LOAD_TARGET_LIGHT), 1 byte/px.
//   1 (VHC_GLYPH_MODE_MONO): 1-bit monochrome (FT_LOAD_TARGET_MONO / FT_RENDER_MODE_MONO),
//     unpacked to 1 byte/px (0 or 255).
//   2 (VHC_GLYPH_MODE_LCD): 3-channel RGB ClearType LCD (FT_LOAD_TARGET_LCD / FT_RENDER_MODE_LCD),
//     3 bytes/px (R, G, B coverage) with *w in whole pixels and *channels = 3.
// The returned buffer is valid until the next vhc_glyph* call. Returns NULL when the face has no glyph.
const uint8_t *vhc_glyph_mode(
    int face, float px, uint32_t cp, int mode,
    int *w, int *h, int *pitch, int *left, int *top, float *advance, int *channels)
{
    *w = *h = *pitch = *left = *top = 0;
    *advance = 0.0f;
    if (channels) *channels = 1;
    if (face < 0 || face >= g_nfaces) return NULL;
    FT_Face f = g_faces[face];
    if (FT_Set_Pixel_Sizes(f, 0, (FT_UInt) (px + 0.5f))) return NULL;
    const FT_UInt gi = FT_Get_Char_Index(f, cp);
    if (!gi) return NULL;

    if (mode == VHC_GLYPH_MODE_MONO) {
        if (FT_Load_Glyph(f, gi, FT_LOAD_TARGET_MONO)) return NULL;
        if (f->glyph->format != FT_GLYPH_FORMAT_BITMAP &&
            FT_Render_Glyph(f->glyph, FT_RENDER_MODE_MONO)) return NULL;
    } else if (mode == VHC_GLYPH_MODE_LCD) {
        if (FT_Load_Glyph(f, gi, FT_LOAD_TARGET_LCD | FT_LOAD_NO_BITMAP)) {
            if (FT_Load_Glyph(f, gi, FT_LOAD_TARGET_LCD)) return NULL;
        }
        if (f->glyph->format != FT_GLYPH_FORMAT_BITMAP &&
            FT_Render_Glyph(f->glyph, FT_RENDER_MODE_LCD)) return NULL;
    } else {
        if (FT_Load_Glyph(f, gi, FT_LOAD_RENDER | FT_LOAD_TARGET_LIGHT)) return NULL;
    }

    const FT_GlyphSlot g = f->glyph;
    const FT_Bitmap *bm = &g->bitmap;
    *left = g->bitmap_left;
    *top = g->bitmap_top;
    *advance = (float) g->advance.x / 64.0f;

    if (bm->rows == 0 || bm->width == 0 || !bm->buffer) {
        if (channels) *channels = (mode == VHC_GLYPH_MODE_LCD) ? 3 : 1;
        return (const uint8_t *) "";
    }

    const int ph = (int) bm->rows;
    if (bm->pixel_mode == FT_PIXEL_MODE_MONO) {
        const int pw = (int) bm->width;
        uint8_t *dst = vhc_scratch((size_t) pw * (size_t) ph);
        if (!dst) return NULL;
        for (int y = 0; y < ph; y++) {
            const uint8_t *src = bm->pitch >= 0
                ? bm->buffer + (size_t) y * (size_t) bm->pitch
                : bm->buffer + (size_t) (ph - 1 - y) * (size_t) (-bm->pitch);
            uint8_t *out = dst + (size_t) y * (size_t) pw;
            for (int x = 0; x < pw; x++) {
                out[x] = (src[x >> 3] & (0x80 >> (x & 7))) ? 255 : 0;
            }
        }
        *w = pw;
        *h = ph;
        *pitch = pw;
        if (channels) *channels = 1;
        return dst;
    }

    if (bm->pixel_mode == FT_PIXEL_MODE_LCD) {
        const int pw = (int) (bm->width / 3);
        const int row_bytes = pw * 3;
        if (channels) *channels = 3;
        *w = pw;
        *h = ph;
        if (bm->pitch >= 0) {
            *pitch = bm->pitch;
            return bm->buffer;
        }
        uint8_t *dst = vhc_scratch((size_t) row_bytes * (size_t) ph);
        if (!dst) return NULL;
        for (int y = 0; y < ph; y++) {
            const uint8_t *src = bm->buffer + (size_t) (ph - 1 - y) * (size_t) (-bm->pitch);
            memcpy(dst + (size_t) y * (size_t) row_bytes, src, (size_t) row_bytes);
        }
        *pitch = row_bytes;
        return dst;
    }

    const int pw = (int) bm->width;
    *w = pw;
    *h = ph;
    if (channels) *channels = 1;
    if (mode == VHC_GLYPH_MODE_MONO) {
        uint8_t *dst = vhc_scratch((size_t) pw * (size_t) ph);
        if (!dst) return NULL;
        for (int y = 0; y < ph; y++) {
            const uint8_t *src = bm->pitch >= 0
                ? bm->buffer + (size_t) y * (size_t) bm->pitch
                : bm->buffer + (size_t) (ph - 1 - y) * (size_t) (-bm->pitch);
            uint8_t *out = dst + (size_t) y * (size_t) pw;
            for (int x = 0; x < pw; x++) {
                out[x] = src[x] >= 128 ? 255 : 0;
            }
        }
        *pitch = pw;
        return dst;
    }
    if (bm->pitch >= 0) {
        *pitch = bm->pitch;
        return bm->buffer;
    }
    uint8_t *dst = vhc_scratch((size_t) pw * (size_t) ph);
    if (!dst) return NULL;
    for (int y = 0; y < ph; y++) {
        const uint8_t *src = bm->buffer + (size_t) (ph - 1 - y) * (size_t) (-bm->pitch);
        memcpy(dst + (size_t) y * (size_t) pw, src, (size_t) pw);
    }
    *pitch = pw;
    return dst;
}

// Renders code point cp at px: an 8-bit coverage bitmap (w x h, pitch bytes per row) owned by the
// face until the next call, its offset from the pen (left, top = rows above the baseline) and the
// advance in px. Returns 0 when the face has no glyph for cp.
const uint8_t *vhc_glyph(int face, float px, uint32_t cp, int *w, int *h, int *pitch, int *left, int *top, float *advance)
{
    int channels = 1;
    return vhc_glyph_mode(face, px, cp, VHC_GLYPH_MODE_GRAY, w, h, pitch, left, top, advance, &channels);
}
