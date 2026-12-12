#pragma once
// vibe-html public API: load an HTML page with its stylesheets, lay it out at a viewport
// and rasterize it on the CPU (premultiplied RGBA8). No GL and no window system.
//
// One document at a time (the engine is a singleton, like the browser tab it stands in
// for). Not thread safe: call everything from one thread.
#include <stddef.h>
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

// ---- Documents: several pages alive at once, one per script app (vibeNative,
// docs/VIBENATIVE_RUNTIME.md). Every call below and the DOM-ops API act on the selected
// document. The engine is still single threaded: the caller serializes all calls.
typedef struct VibeHtmlDoc VibeHtmlDoc;
VibeHtmlDoc *vibe_html_doc_open(const char *html_path, int css_w, int css_h, float dpr);
// The same with the markup given: `dir` is the base of its URLs ("/x.png" and "x.png" both
// name dir/x.png).
VibeHtmlDoc *vibe_html_doc_open_html(const char *dir, const char *html, int css_w, int css_h, float dpr);
void vibe_html_doc_select(VibeHtmlDoc *doc);
void vibe_html_doc_close(VibeHtmlDoc *doc);
void vibe_html_doc_resize(int fb_w, int fb_h);       // device px
void vibe_html_doc_update(void);                     // animations, observers (no timers: the runtime owns them)
int vibe_html_doc_wants_frame(void);                 // 1: a render now draws something new
// Renders the page region whose top left is (ox, oy) device px into px (w x h, cleared by the
// caller): a view onto part of a large page.
int vibe_html_doc_render(uint8_t *px, int w, int h, int stride, float ox, float oy);
// Input in device px of the page; GLFW button, action (1 press, 0 release, 2 repeat), key
// codes and modifier bits (1 Shift, 2 Control, 4 Alt, 8 Super).
void vibe_html_doc_mouse_move(double x, double y);
void vibe_html_doc_mouse_leave(void);
void vibe_html_doc_mouse_button(int button, int action, int mods);
void vibe_html_doc_scroll(double dx, double dy);     // wheel clicks, positive dy = up
void vibe_html_doc_key(int key, int scancode, int action, int mods);
void vibe_html_doc_char(unsigned codepoint);
const char *vibe_html_doc_cursor(void);              // CSS cursor name of the hovered element

// Every DOM event the engine fires (click, mousedown, keydown, input, focus, wheel, ...) goes to
// fn instead of the page's inline handlers: target is the lexbor node of the target element
// (NULL: the document); ev is an HtmlEvent (html_dom.h). Returns 0 to prevent the default.
// Remote images (http:, https:): fetch(url, path, cap) writes the local file that holds or will
// hold the body into path and returns 1 ready, 0 downloading (call vibe_html_asset_arrived when
// the file is complete), -1 refused. Called with the engine lock held; must not block.
typedef int (*VibeHtmlRemoteFetch)(const char *url, char *path, size_t cap);
void vibe_html_set_remote_fetcher(VibeHtmlRemoteFetch fetch);
void vibe_html_asset_arrived(void);

typedef int (*VibeHtmlEventHook)(void *user, const void *ev, void *target, int bubbles);
void vibe_html_set_event_hook(VibeHtmlEventHook fn, void *user);

#ifdef __cplusplus
}
#endif
