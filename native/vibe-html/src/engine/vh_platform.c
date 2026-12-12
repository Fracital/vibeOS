// vh_platform.c: host services (vh_platform.h).
#if !defined(_WIN32) && !defined(_POSIX_C_SOURCE)
#define _POSIX_C_SOURCE 200809L /* clock_gettime */
#endif
#include "vh_platform.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static VhPlatform g_platform;
static char *g_clipboard;

void vh_platform_set(const VhPlatform *p)
{
    if (p) g_platform = *p;
    else memset(&g_platform, 0, sizeof g_platform);
}

double vh_now_ms(void)
{
    static double origin = -1.0;
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    const double ms = (double) ts.tv_sec * 1000.0 + (double) ts.tv_nsec / 1e6;
    if (origin < 0.0) origin = ms;
    return ms - origin;
}

const char *vh_clipboard_get(void)
{
    if (g_platform.clipboard_get) return g_platform.clipboard_get(g_platform.user);
    return g_clipboard;
}

void vh_clipboard_set(const char *utf8)
{
    if (!utf8) return;
    if (g_platform.clipboard_set) {
        g_platform.clipboard_set(g_platform.user, utf8);
        return;
    }
    const size_t n = strlen(utf8);
    char *copy = malloc(n + 1);
    if (!copy) return;
    memcpy(copy, utf8, n + 1);
    free(g_clipboard);
    g_clipboard = copy;
}

void vh_set_cursor(const int shape)
{
    if (g_platform.set_cursor) g_platform.set_cursor(g_platform.user, shape);
}

int read_file(const char *path, unsigned char **buf, size_t *len)
{
    *buf = NULL;
    if (len) *len = 0;
    FILE *f = path ? fopen(path, "rb") : NULL;
    if (!f) return -1;
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return -1;
    }
    const long size = ftell(f);
    if (size < 0 || fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return -1;
    }
    unsigned char *data = malloc((size_t) size + 1);
    if (!data) {
        fclose(f);
        return -1;
    }
    const size_t got = fread(data, 1, (size_t) size, f);
    fclose(f);
    if (got != (size_t) size) {
        free(data);
        return -1;
    }
    data[size] = 0;
    *buf = data;
    if (len) *len = (size_t) size;
    return 0;
}

char *concat(const char *a, const char *b)
{
    if (!a) a = "";
    if (!b) b = "";
    const size_t na = strlen(a), nb = strlen(b);
    char *s = malloc(na + nb + 1);
    if (!s) return NULL;
    memcpy(s, a, na);
    memcpy(s + na, b, nb + 1);
    return s;
}

const char *assets_path(void)
{
    const char *env = getenv("VIBE_HTML_ASSETS");
    return env && *env ? env : NULL;
}

int ensure_asset_file(const char *path)
{
    (void) path;
    return 1;
}

static unsigned g_arrivals;

/* an embedder's remote image fetcher finished a download (vibe_html_asset_arrived) */
void vibe_html_asset_arrived(void)
{
    g_arrivals++;
}

unsigned asset_arrival_generation(void)
{
    return g_arrivals;
}
