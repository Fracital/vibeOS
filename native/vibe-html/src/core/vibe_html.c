// vibe_html.c: the public API (include/vibe_html.h) over the html_ui dispatcher and the
// engine's software raster target.
#include "vibe_html.h"

#include <stdio.h>
#include <string.h>

#include "engine.h"
#include "html_ui.h"
#include "html_ui_backend.h"
#include "sw_backend.h"

static float g_dpr = 1.0f;
static VibeHtmlTimings g_timings;

int vibe_html_open(const char *html_path, const int css_w, const int css_h, const float dpr)
{
    if (!html_path || css_w <= 0 || css_h <= 0) return 0;
    char dir[4096];
    const char *slash = strrchr(html_path, '/');
    const char *file = slash ? slash + 1 : html_path;
    if (slash) snprintf(dir, sizeof dir, "%.*s/", (int) (slash - html_path), html_path);
    else snprintf(dir, sizeof dir, "./");
    if (!*file) return 0;

    g_dpr = dpr > 0.0f ? dpr : 1.0f;
    engine_set_first_page(file);
    const int fb_w = (int) ((float) css_w * g_dpr + 0.5f), fb_h = (int) ((float) css_h * g_dpr + 0.5f);
    if (!html_ui_init(NULL, dir, fb_w, fb_h)) return 0;
    if (g_dpr != 1.0f) engine_set_device_pixel_ratio(engine_get(), g_dpr);
    html_ui_set_menu_open(1);
    return 1;
}

void vibe_html_close(void)
{
    html_ui_fini();
}

int vibe_html_add_stylesheet(const char *href)
{
    return html_ui_add_stylesheet(href);
}

void vibe_html_set_clock(const double ms)
{
    engine_set_clock_override(ms);
}

void vibe_html_set_hide_scrollbars(const int hide)
{
    engine_set_hide_scrollbars(hide);
}

int vibe_html_render(uint8_t *px, const int w, const int h, const int stride)
{
    Engine *g = engine_get();
    if (!g || !px || w <= 0 || h <= 0) return 0;
    const SwSurface s = {px, w, h, stride};
    engine_set_sw_target(g, &s);
    EngineStats st;
    engine_stats(&st, 1);
    html_ui_update();
    html_ui_render(NULL);
    engine_set_sw_target(g, NULL);
    engine_stats(&st, 1);
    g_timings.restyle_ms = st.restyle_ms;
    g_timings.layout_ms = st.layout_ms;
    g_timings.paint_ms = st.paint_ms;
    g_timings.raster_ms = st.submit_ms;
    g_timings.dl_items = st.dl_items;
    return 1;
}

void vibe_html_timings(VibeHtmlTimings *out)
{
    if (out) *out = g_timings;
}

// ---- several documents (vibe_html.h "Documents")

#include "events.h"

VibeHtmlDoc *vibe_html_doc_open(const char *html_path, const int css_w, const int css_h, const float dpr)
{
    if (!html_path || css_w <= 0 || css_h <= 0) return NULL;
    char dir[4096];
    const char *slash = strrchr(html_path, '/');
    const char *file = slash ? slash + 1 : html_path;
    if (slash) snprintf(dir, sizeof dir, "%.*s/", (int) (slash - html_path), html_path);
    else snprintf(dir, sizeof dir, "./");
    if (!*file) return NULL;
    const float d = dpr > 0.0f ? dpr : 1.0f;
    const int fb_w = (int) ((float) css_w * d + 0.5f), fb_h = (int) ((float) css_h * d + 0.5f);
    Engine *g = engine_doc_create(dir, file, fb_w, fb_h);
    if (g && d != 1.0f) {
        Engine *prev = engine_get();
        engine_doc_select(g);
        engine_set_device_pixel_ratio(g, d);
        engine_doc_select(prev);
    }
    return (VibeHtmlDoc *) g;
}

VibeHtmlDoc *vibe_html_doc_open_html(const char *dir, const char *html, const int css_w, const int css_h, const float dpr)
{
    if (!dir || !html || css_w <= 0 || css_h <= 0) return NULL;
    char base[4096];
    const size_t n = strlen(dir);
    snprintf(base, sizeof base, "%s%s", dir, n && dir[n - 1] == '/' ? "" : "/");
    const float d = dpr > 0.0f ? dpr : 1.0f;
    const int fb_w = (int) ((float) css_w * d + 0.5f), fb_h = (int) ((float) css_h * d + 0.5f);
    Engine *g = engine_doc_create_html(base, "index.html", html, fb_w, fb_h);
    if (g && d != 1.0f) {
        Engine *prev = engine_get();
        engine_doc_select(g);
        engine_set_device_pixel_ratio(g, d);
        engine_doc_select(prev);
    }
    return (VibeHtmlDoc *) g;
}

void vibe_html_doc_select(VibeHtmlDoc *doc)
{
    engine_doc_select((Engine *) doc);
}

void vibe_html_doc_close(VibeHtmlDoc *doc)
{
    engine_doc_destroy((Engine *) doc);
}

void vibe_html_doc_resize(const int fb_w, const int fb_h)
{
    html_ui_backend_resize(fb_w, fb_h);
    engine_doc_select(engine_get()); // the viewport the value parser reads moved
}

void vibe_html_doc_update(void)
{
    html_ui_backend_update();
}

int vibe_html_doc_wants_frame(void)
{
    return engine_wants_frame(engine_get());
}

int vibe_html_doc_render(uint8_t *px, const int w, const int h, const int stride, const float ox, const float oy)
{
    Engine *g = engine_get();
    if (!g || !px || w <= 0 || h <= 0) return 0;
    const SwSurface s = {px, w, h, stride, ox, oy};
    engine_set_sw_target(g, &s);
    EngineStats st;
    engine_stats(&st, 1);
    html_ui_backend_render(NULL, HTML_LAYER_PAGE | HTML_LAYER_TOP);
    engine_set_sw_target(g, NULL);
    engine_stats(&st, 1);
    g_timings.restyle_ms = st.restyle_ms;
    g_timings.layout_ms = st.layout_ms;
    g_timings.paint_ms = st.paint_ms;
    g_timings.raster_ms = st.submit_ms;
    g_timings.dl_items = st.dl_items;
    return 1;
}

void vibe_html_doc_mouse_move(const double x, const double y) { html_ui_backend_mouse_move(x, y); }
void vibe_html_doc_mouse_leave(void) { html_ui_backend_mouse_leave(); }
void vibe_html_doc_mouse_button(const int button, const int action, const int mods) { html_ui_backend_mouse_button(button, action, mods); }
void vibe_html_doc_scroll(const double dx, const double dy) { html_ui_backend_scroll(dx, dy); }
void vibe_html_doc_key(const int key, const int scancode, const int action, const int mods) { html_ui_backend_key(key, scancode, action, mods); }
void vibe_html_doc_char(const unsigned codepoint) { html_ui_backend_char(codepoint); }

const char *vibe_html_doc_cursor(void)
{
    Engine *g = engine_get();
    return g ? events_cursor_name(events_cursor(engine_events(g))) : "default";
}

void vibe_html_set_event_hook(VibeHtmlEventHook fn, void *user)
{
    events_set_script_hook((EventsScriptHook) fn, user);
}

void vibe_html_set_remote_fetcher(VibeHtmlRemoteFetch fetch)
{
    html_ui_backend_set_remote_image_fetcher((HtmlRemoteImageFetch) fetch);
}
