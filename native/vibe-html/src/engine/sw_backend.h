#pragma once
// Software raster backend of vibe-html: draws the same DisplayLists as gl_backend.c
// (paint_types.h) into a premultiplied RGBA8 surface on the CPU. It needs no GPU and no
// OS services beyond malloc, so the same code runs headless on Linux, on bare metal
// over a framebuffer and in a wasm build.
//
// The per-pixel math is html_ui.frag ported to C (rounded-rect SDFs, borders with
// dash/dot patterns, analytic box shadows, gradient LUTs, the glyph gamma LUT, Skia's
// floored mip level for images). Where the GL backend falls back to an aliased stencil
// (nested or rotated rounded clips, nested clip-path polygons) this backend keeps the
// analytic, anti-aliased coverage, and blur() is an exact separable Gaussian instead of
// the 7-tap approximation.
//
// Frame protocol:
//   swb_begin(b, &surface, device_scale);
//   swb_submit(b, &list);              // any number of lists
//   swb_end(b);
// Textures named by the lists are read through vh_tex.h (software mode).
#include <stdint.h>
#include "paint_types.h"

typedef struct SwBackend SwBackend;

typedef struct SwSurfaceTag {
    uint8_t *px;        // premultiplied RGBA8, row 0 at the top
    int w, h;
    int stride;         // bytes per row
    float ox, oy;       // device px of the page at the surface's top left (a region render)
} SwSurface;

typedef struct {
    int items;          // display-list items drawn in the last frame (summed over bands)
    int layers;         // offscreen layers (groups, blurs, masks, backdrops)
    int culled;         // primitives outside the clip / surface
    uint64_t pixels;    // pixels shaded
} SwbStats;

// Same contracts as gl_backend.h's resolvers (texture ids are vh_tex ids).
typedef unsigned (*SwbImageResolver)(void *user, const void *vector, int nearest, float dev_w, float dev_h, float frac_x,
                                     float frac_y, float view_w, float view_h, int *tex_w, int *tex_h);
typedef unsigned (*SwbLazyImageResolver)(void *user, const void *lazy, int nearest);

SwBackend *swb_create(void);
void swb_destroy(SwBackend *b);
void swb_set_text_gamma(SwBackend *b, const uint8_t lut[8][256]);
// Raster threads (default: the online CPUs up to 16, or VIBE_HTML_RASTER_THREADS); 1 draws on
// the calling thread only.
void swb_set_threads(SwBackend *b, int n);
void swb_set_image_resolver(SwBackend *b, SwbImageResolver fn, void *user);
void swb_set_lazy_image_resolver(SwBackend *b, SwbLazyImageResolver fn, void *user);

void swb_begin(SwBackend *b, const SwSurface *target, float device_scale);
void swb_submit(SwBackend *b, const DisplayList *list);
void swb_end(SwBackend *b);
SwbStats swb_stats(const SwBackend *b);
