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

// Renders code point cp at px: an 8-bit coverage bitmap (w x h, pitch bytes per row) owned by the
// face until the next call, its offset from the pen (left, top = rows above the baseline) and the
// advance in px. Returns 0 when the face has no glyph for cp.
const uint8_t *vhc_glyph(int face, float px, uint32_t cp, int *w, int *h, int *pitch, int *left, int *top, float *advance)
{
    *w = *h = *pitch = *left = *top = 0;
    *advance = 0.0f;
    if (face < 0 || face >= g_nfaces) return NULL;
    FT_Face f = g_faces[face];
    if (FT_Set_Pixel_Sizes(f, 0, (FT_UInt) (px + 0.5f))) return NULL;
    const FT_UInt gi = FT_Get_Char_Index(f, cp);
    if (!gi) return NULL;
    if (FT_Load_Glyph(f, gi, FT_LOAD_RENDER | FT_LOAD_TARGET_LIGHT)) return NULL;
    const FT_GlyphSlot g = f->glyph;
    *w = (int) g->bitmap.width;
    *h = (int) g->bitmap.rows;
    *pitch = g->bitmap.pitch;
    *left = g->bitmap_left;
    *top = g->bitmap_top;
    *advance = (float) g->advance.x / 64.0f;
    return g->bitmap.buffer ? g->bitmap.buffer : (const uint8_t *) "";
}
