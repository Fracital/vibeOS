// vibe-html-render: renders an HTML page headless to PNG with the software rasterizer.
//
//   vibe-html-render page.html out.png [--size 1280x800] [--dpr 1] [--bg #ffffff|transparent]
//                    [--clock MS] [--frames N] [--css extra.css] [--repeat N] [--hide-scrollbars]
//                    [--rects "sel1;sel2"]
//
// --rects prints getBoundingClientRect of the first match of each selector after the render.
//
// --bg is what the page is drawn over (a browser tab's white by default). --clock pins the
// engine clock for deterministic animation states (default 0). --frames renders that many
// frames first (images decode, observers settle) and keeps the last one. --repeat times the
// final frame N more times and prints the median. Prints the stage timings to stdout.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "vibe_html.h"
#include "html_dom.h"

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double) ts.tv_sec * 1000.0 + (double) ts.tv_nsec / 1e6;
}

// ---------------------------------------------------------------- PNG writer (stored deflate)

static uint32_t crc_table[256];

static void crc_init(void) {
    for (uint32_t n = 0; n < 256; n++) {
        uint32_t c = n;
        for (int k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
        crc_table[n] = c;
    }
}

static uint32_t crc_update(uint32_t c, const uint8_t *p, size_t n) {
    for (size_t i = 0; i < n; i++) c = crc_table[(c ^ p[i]) & 0xFF] ^ (c >> 8);
    return c;
}

static void be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t) (v >> 24); p[1] = (uint8_t) (v >> 16); p[2] = (uint8_t) (v >> 8); p[3] = (uint8_t) v;
}

static void chunk(FILE *f, const char *type, const uint8_t *data, size_t n) {
    uint8_t hdr[8];
    be32(hdr, (uint32_t) n);
    memcpy(hdr + 4, type, 4);
    fwrite(hdr, 1, 8, f);
    if (n) fwrite(data, 1, n, f);
    uint32_t c = crc_update(0xFFFFFFFFu, (const uint8_t *) type, 4);
    c = crc_update(c, data, n) ^ 0xFFFFFFFFu;
    uint8_t t[4];
    be32(t, c);
    fwrite(t, 1, 4, f);
}

// rgba: straight alpha, w x h, tightly packed.
static int write_png(const char *path, const uint8_t *rgba, int w, int h) {
    FILE *f = fopen(path, "wb");
    if (!f) return 0;
    crc_init();
    static const uint8_t sig[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};
    fwrite(sig, 1, 8, f);
    uint8_t ihdr[13];
    be32(ihdr, (uint32_t) w);
    be32(ihdr + 4, (uint32_t) h);
    ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    chunk(f, "IHDR", ihdr, 13);

    const size_t row = (size_t) w * 4 + 1, raw = row * (size_t) h;
    const size_t blocks = raw / 65535 + 1;
    uint8_t *z = malloc(2 + raw + blocks * 5 + 4);
    if (!z) { fclose(f); return 0; }
    size_t o = 0;
    z[o++] = 0x78; z[o++] = 0x01;
    uint32_t s1 = 1, s2 = 0;
    size_t done = 0, y = 0, x = 0;   // position in the filtered stream: row y, byte x
    while (done < raw) {
        const size_t n = raw - done > 65535 ? 65535 : raw - done;
        z[o++] = done + n == raw ? 1 : 0;
        z[o++] = (uint8_t) n; z[o++] = (uint8_t) (n >> 8);
        z[o++] = (uint8_t) ~n; z[o++] = (uint8_t) (~n >> 8);
        for (size_t i = 0; i < n; i++) {
            const uint8_t v = x == 0 ? 0 : rgba[y * (size_t) w * 4 + x - 1];
            z[o++] = v;
            s1 = (s1 + v) % 65521;
            s2 = (s2 + s1) % 65521;
            if (++x == row) { x = 0; y++; }
        }
        done += n;
    }
    be32(z + o, (s2 << 16) | s1);
    o += 4;
    chunk(f, "IDAT", z, o);
    free(z);
    chunk(f, "IEND", NULL, 0);
    return fclose(f) == 0;
}

// ---------------------------------------------------------------- main

static int cmp_double(const void *a, const void *b) {
    const double x = *(const double *) a, y = *(const double *) b;
    return x < y ? -1 : x > y;
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "usage: vibe-html-render page.html out.png [--size WxH] [--dpr N] [--bg #rrggbb|transparent]\n"
                        "                        [--clock MS] [--frames N] [--css href] [--repeat N] [--hide-scrollbars]\n");
        return 2;
    }
    const char *page = argv[1], *out = argv[2];
    int cw = 1280, ch = 800, frames = 2, repeat = 0;
    float dpr = 1.0f;
    double clock = 0.0;
    int transparent = 0;
    uint8_t bg[3] = {255, 255, 255};
    const char *css[16];
    const char *rects = NULL;
    int n_css = 0;
    for (int i = 3; i < argc; i++) {
        const char *a = argv[i], *v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!strcmp(a, "--size") && v) { sscanf(v, "%dx%d", &cw, &ch); i++; }
        else if (!strcmp(a, "--dpr") && v) { dpr = (float) atof(v); i++; }
        else if (!strcmp(a, "--clock") && v) { clock = atof(v); i++; }
        else if (!strcmp(a, "--frames") && v) { frames = atoi(v); i++; }
        else if (!strcmp(a, "--repeat") && v) { repeat = atoi(v); i++; }
        else if (!strcmp(a, "--hide-scrollbars")) vibe_html_set_hide_scrollbars(1);
        else if (!strcmp(a, "--rects") && v) { rects = v; i++; }
        else if (!strcmp(a, "--css") && v) { if (n_css < 16) css[n_css++] = v; i++; }
        else if (!strcmp(a, "--bg") && v) {
            if (!strcmp(v, "transparent")) transparent = 1;
            else {
                unsigned c = 0;
                sscanf(v[0] == '#' ? v + 1 : v, "%x", &c);
                bg[0] = (uint8_t) (c >> 16); bg[1] = (uint8_t) (c >> 8); bg[2] = (uint8_t) c;
            }
            i++;
        } else {
            fprintf(stderr, "unknown option %s\n", a);
            return 2;
        }
    }
    if (frames < 1) frames = 1;

    const double t0 = now_ms();
    vibe_html_set_clock(clock);
    if (!vibe_html_open(page, cw, ch, dpr)) {
        fprintf(stderr, "vibe-html-render: cannot load %s\n", page);
        return 1;
    }
    for (int i = 0; i < n_css; i++) vibe_html_add_stylesheet(css[i]);
    const double t_load = now_ms() - t0;

    const int w = (int) ((float) cw * dpr + 0.5f), h = (int) ((float) ch * dpr + 0.5f);
    uint8_t *px = malloc((size_t) w * (size_t) h * 4);
    if (!px) return 1;
    double t_first = 0.0;
    VibeHtmlTimings tm = {0};
    for (int f = 0; f < frames; f++) {
        memset(px, 0, (size_t) w * (size_t) h * 4);
        const double t = now_ms();
        vibe_html_render(px, w, h, w * 4);
        if (f == 0) {
            t_first = now_ms() - t;
            vibe_html_timings(&tm);
        }
    }
    double median = 0.0;
    if (repeat > 0) {
        double *ts = malloc(sizeof(double) * (size_t) repeat);
        uint8_t *tmp = malloc((size_t) w * (size_t) h * 4);
        for (int r = 0; r < repeat && ts && tmp; r++) {
            memset(tmp, 0, (size_t) w * (size_t) h * 4);
            vibe_html_set_clock(clock);
            const double t = now_ms();
            vibe_html_render(tmp, w, h, w * 4);
            ts[r] = now_ms() - t;
        }
        if (ts && tmp) {
            qsort(ts, (size_t) repeat, sizeof(double), cmp_double);
            median = ts[repeat / 2];
        }
        free(ts);
        free(tmp);
    }

    // premultiplied -> straight, over the background unless transparent
    for (size_t i = 0; i < (size_t) w * (size_t) h; i++) {
        uint8_t *p = px + i * 4;
        if (transparent) {
            if (p[3] && p[3] < 255) for (int c = 0; c < 3; c++) p[c] = (uint8_t) ((p[c] * 255 + p[3] / 2) / p[3]);
        } else {
            for (int c = 0; c < 3; c++) p[c] = (uint8_t) (p[c] + (bg[c] * (255 - p[3]) + 127) / 255);
            p[3] = 255;
        }
    }
    if (!write_png(out, px, w, h)) {
        fprintf(stderr, "vibe-html-render: cannot write %s\n", out);
        return 1;
    }
    printf("render %s %dx%d dpr %.2f -> %s\n", page, w, h, dpr, out);
    printf("load %.1f ms, first frame %.1f ms (restyle %.1f, layout %.1f, paint %.1f, raster %.1f, %d items)",
           t_load, t_first, tm.restyle_ms, tm.layout_ms, tm.paint_ms, tm.raster_ms, tm.dl_items);
    if (repeat > 0) printf(", median frame %.1f ms over %d", median, repeat);
    printf("\n");
    if (rects) {
        char buf[4096];
        snprintf(buf, sizeof buf, "%s", rects);
        for (char *sel = strtok(buf, ";"); sel; sel = strtok(NULL, ";")) {
            HtmlRect r = {0, 0, 0, 0};
            const HtmlElem e = html_dom_query(0, sel);
            if (e && html_dom_get_rect(e, &r)) printf("rect %s: %.2f %.2f %.2f %.2f\n", sel, r.x, r.y, r.w, r.h);
            else printf("rect %s: none\n", sel);
        }
    }
    free(px);
    vibe_html_close();
    return 0;
}
