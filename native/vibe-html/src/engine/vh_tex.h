#pragma once
// Texture seam between the engine modules that own pixels (text.c's glyph atlas,
// image.c, video.c, engine.c's canvases) and the raster backend that draws them.
// KrunkNative called GL directly from those modules; vibe-html routes every texture
// through here so the same display lists draw on the CPU (sw_backend.c, the default:
// headless, bare metal, wasm) or through GL (gl_backend.c, VIBE_HTML_GL=ON).
//
// A texture id is what DL_IMAGE.tex and DlGlyphQuad.tex carry. In software mode ids
// index vh_tex.c's table and the pixels stay in memory; in GL mode they are GL names.
// Pixels: VH_TEX_R8 one byte per texel (glyph coverage), VH_TEX_RGBA8 four bytes per
// texel, rows top first, tightly packed.
#include <stdint.h>

typedef enum { VH_TEX_R8 = 1, VH_TEX_RGBA8 = 4 } VhTexFormat;

enum {
    VH_TEX_LINEAR = 0,       // bilinear, level 0 only
    VH_TEX_SMOOTH = 1,       // mipmapped bilinear (images: Skia's mipmapped downscale)
    VH_TEX_NEAREST = 2       // image-rendering: pixelated / crisp-edges twin
};

// Software texel store (valid in software mode only).
#define VH_TEX_MAX_LEVELS 16
typedef struct VhTexData {
    int w, h;
    VhTexFormat fmt;
    int flags;
    int levels;                          // 1 + generated mip levels (VH_TEX_SMOOTH)
    int mips_dirty;                      // level 0 changed since the chain was built
    uint8_t *level[VH_TEX_MAX_LEVELS];   // level[0] = base; levels >= 1 built on demand
    int lw[VH_TEX_MAX_LEVELS], lh[VH_TEX_MAX_LEVELS];
} VhTexData;

// 1: GL textures (requires VIBE_HTML_GL and a current context); 0: software (default).
void vh_tex_use_gl(int on);
int vh_tex_is_gl(void);

// Creates a w x h texture with the given pixels (NULL = zero filled). 0 on failure.
unsigned vh_tex_create(int w, int h, VhTexFormat fmt, const void *px, int flags);
// Replaces the sub-rectangle (x, y, w, h) with tightly packed pixels; a VH_TEX_SMOOTH
// texture's mip chain is rebuilt. 0 on failure.
int vh_tex_update(unsigned tex, int x, int y, int w, int h, const void *px);
void vh_tex_destroy(unsigned tex);
// Copies level 0 into out (w * h * bytes per texel). 0 when unsupported.
int vh_tex_read(unsigned tex, void *out);

// Software mode: the texel store of `tex`, NULL for 0 / unknown ids or in GL mode.
VhTexData *vh_tex_data(unsigned tex);
// Software mode: level `lvl` of a VH_TEX_SMOOTH texture, building the chain when needed.
const uint8_t *vh_tex_level(VhTexData *t, int lvl, int *w, int *h);
