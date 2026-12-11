#pragma once
// Host services the engine used to take from KrunkNative's client (GLFW time,
// clipboard and cursors, shared.h file helpers, the game asset tree). vibe-html has no
// window system: a host installs callbacks with vh_platform_set(); without them time is
// the monotonic clock, the clipboard is process-local and cursor changes are dropped.
#include <stddef.h>

typedef struct VhPlatform {
    void *user;
    const char *(*clipboard_get)(void *user);              // UTF-8 or NULL
    void (*clipboard_set)(void *user, const char *utf8);
    void (*set_cursor)(void *user, int shape);             // VH_CURSOR_* (vibe_html.h)
} VhPlatform;

void vh_platform_set(const VhPlatform *p);

// Monotonic milliseconds since the first call.
double vh_now_ms(void);
const char *vh_clipboard_get(void);
void vh_clipboard_set(const char *utf8);
void vh_set_cursor(int shape);

// shared.h replacements. read_file returns 0 on success and a malloc'd, NUL-terminated
// buffer; concat returns a malloc'd a + b.
int read_file(const char *path, unsigned char **buf, size_t *len);
char *concat(const char *a, const char *b);
// The game asset tree of KrunkNative ("assets/<path>" URLs). vibe-html pages have none:
// NULL unless VIBE_HTML_ASSETS names a directory (with a trailing slash).
const char *assets_path(void);
// Downloads a managed asset on demand in KrunkNative; files are local here.
int ensure_asset_file(const char *path);
// Bumped when on-demand assets arrive (KrunkNative's fetcher); local files never do: 0.
unsigned asset_arrival_generation(void);
