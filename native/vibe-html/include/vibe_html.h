#pragma once
// vibe-html public API: load an HTML page with its stylesheets, lay it out at a viewport
// and rasterize it on the CPU (premultiplied RGBA8). No GL and no window system.
//
// One document at a time (the engine is a singleton, like the browser tab it stands in
// for). Not thread safe: call everything from one thread.
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Cursor shapes a host receives through VhPlatform.set_cursor (vh_platform.h).
enum {
    VH_CURSOR_DEFAULT = 0,
    VH_CURSOR_POINTER = 1,
    VH_CURSOR_TEXT = 2,
    VH_CURSOR_CROSSHAIR = 3,
    VH_CURSOR_EW_RESIZE = 4,
    VH_CURSOR_NS_RESIZE = 5,
    VH_CURSOR_NWSE_RESIZE = 6,
    VH_CURSOR_NESW_RESIZE = 7,
    VH_CURSOR_MOVE = 8
};

// Loads `html_path` (its directory is the base for relative URLs: stylesheets, images,
// fonts) with a viewport of css_w x css_h CSS px at `dpr` device px per CSS px. Returns 0
// on failure. A second call replaces the document.
int vibe_html_open(const char *html_path, int css_w, int css_h, float dpr);
void vibe_html_close(void);

// Appends a stylesheet, like <link rel=stylesheet href> added to <head>. href is relative
// to the page. Returns 1 when the sheet is part of the page.
int vibe_html_add_stylesheet(const char *href);

// Pins the engine clock (ms) so animations, transitions and caret blinks render
// deterministically; a negative value returns to the monotonic clock.
void vibe_html_set_clock(double ms);

// 1: scrollbars take no space and are not painted (headless Chromium's --hide-scrollbars,
// for pixel diffs). Call before vibe_html_open.
void vibe_html_set_hide_scrollbars(int hide);

// Runs timers and observers, then restyles, lays out, paints and rasterizes the page into
// `px`: w x h device pixels (css size x dpr, rounded), premultiplied RGBA8, row 0 on top,
// `stride` bytes per row. The buffer is drawn over, not cleared: clear it first (to the
// page background or transparent). Returns 0 when no document is loaded.
int vibe_html_render(uint8_t *px, int w, int h, int stride);

// Per-stage timings (ms) of the last vibe_html_render.
typedef struct VibeHtmlTimings {
    double restyle_ms, layout_ms, paint_ms, raster_ms;
    int dl_items;
} VibeHtmlTimings;
void vibe_html_timings(VibeHtmlTimings *out);

#ifdef __cplusplus
}
#endif
