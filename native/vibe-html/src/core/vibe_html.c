// vibe_html.c: the public API (include/vibe_html.h) over the html_ui dispatcher and the
// engine's software raster target.
#include "vibe_html.h"

#include <stdio.h>
#include <string.h>

#include "engine.h"
#include "html_ui.h"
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
