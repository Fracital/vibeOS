/*
 * Independent freestanding C core for the vibeOS Explorer shell view.
 * Built to WebAssembly with Emscripten (-s STANDALONE_WASM=1 --no-entry)
 * for zero-import, sub-millisecond load inside both winxp and winxp-x64.
 *
 * Implements the minimal C ABI surface:
 *   explorer_create, explorer_destroy, explorer_set_root,
 *   explorer_clear_items, explorer_add_item, explorer_handle_key,
 *   explorer_handle_click, explorer_set_view_mode, explorer_render.
 */

#include <stdint.h>
#include "explorer_font8x16.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define EXP_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXP_EXPORT
#endif

#define MAX_INSTANCES   4
#define MAX_ITEMS       128
#define MAX_PATH_LEN    260
#define MAX_NAME_LEN    128
#define MAX_HISTORY     16
#define MAX_FB_WIDTH    1024
#define MAX_FB_HEIGHT   768
#define MAX_FB_PIXELS   (MAX_FB_WIDTH * MAX_FB_HEIGHT)
#define SCRATCH_CAP     4096

/* Win32 virtual key codes */
#define VK_BACK    0x08
#define VK_TAB     0x09
#define VK_RETURN  0x0D
#define VK_END     0x23
#define VK_HOME    0x24
#define VK_LEFT    0x25
#define VK_UP      0x26
#define VK_RIGHT   0x27
#define VK_DOWN    0x28

/* Item kinds */
#define ITEM_FILE   0
#define ITEM_FOLDER 1
#define ITEM_DRIVE  2

/* View modes */
#define VIEW_DETAILS 0
#define VIEW_ICONS   1
#define VIEW_LIST    2

/* Era palettes */
#define ERA_XP_LUNA_BLUE 0
#define ERA_CLASSIC      1

/* Handle return flags from explorer_handle_key / explorer_handle_click / explorer_handle_wheel */
#define ACTION_NONE      0
#define ACTION_NAVIGATED 1
#define ACTION_ACTIVATED 2
#define ACTION_SELECTION 3
#define ACTION_BACK      4
#define ACTION_SCROLL    5

/* Layout metrics */
#define TOOLBAR_H        56
#define STATUS_H         20
#define HEADER_H         22
#define DETAILS_ROW_H    20
#define ICON_CELL_W      96
#define ICON_CELL_H      76
#define LIST_COL_W       180
#define LIST_ROW_H       20
#define SCROLLBAR_W      16
#define SCROLL_BTN_H     16
#define SCROLL_THUMB_MIN 20

typedef struct {
    char     name[MAX_NAME_LEN];
    uint32_t name_len;
    uint32_t kind;
    uint32_t size_lo;
} ExplorerItem;

typedef struct {
    uint32_t     in_use;
    uint32_t     width;
    uint32_t     height;
    uint32_t     era;
    uint32_t     view_mode;
    uint32_t     dirty;
    uint32_t     focus_pane; /* 0 = folder view, 1 = tasks pane */
    int32_t      selected;
    uint32_t     scroll_y;
    uint32_t     item_count;
    char         root[MAX_PATH_LEN];
    uint32_t     root_len;
    char         history[MAX_HISTORY][MAX_PATH_LEN];
    uint32_t     history_len[MAX_HISTORY];
    uint32_t     history_count;
    uint32_t     history_pos;
    ExplorerItem items[MAX_ITEMS];
    uint32_t     last_activated_index;
} ExplorerState;

static ExplorerState g_instances[MAX_INSTANCES];
/* Separate framebuffer pool keeps ExplorerState small in BSS. */
static uint32_t      g_framebuffers[MAX_INSTANCES][MAX_FB_PIXELS];
static uint8_t       g_scratch[SCRATCH_CAP];

static uint32_t clamp_u32(uint32_t v, uint32_t lo, uint32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static void copy_bytes(char *dst, const char *src, uint32_t n) {
    for (uint32_t i = 0; i < n; ++i) {
        dst[i] = src[i];
    }
}

static ExplorerState *get_state(uint32_t handle) {
    if (handle == 0 || handle > MAX_INSTANCES) return 0;
    ExplorerState *st = &g_instances[handle - 1];
    return st->in_use ? st : 0;
}

static uint32_t *get_fb(uint32_t handle) {
    if (handle == 0 || handle > MAX_INSTANCES) return 0;
    return g_framebuffers[handle - 1];
}

/* Pack RGBA8888 little-endian (R in byte 0, A in byte 3) for Canvas ImageData. */
static uint32_t rgba(uint32_t r, uint32_t g, uint32_t b, uint32_t a) {
    return (r & 0xffu) | ((g & 0xffu) << 8) | ((b & 0xffu) << 16) | ((a & 0xffu) << 24);
}

static void fill_rect(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    uint32_t color
) {
    if (w <= 0 || h <= 0) return;
    int32_t x0 = x < 0 ? 0 : x;
    int32_t y0 = y < 0 ? 0 : y;
    int32_t x1 = x + w;
    int32_t y1 = y + h;
    if (x1 > (int32_t)fb_w) x1 = (int32_t)fb_w;
    if (y1 > (int32_t)fb_h) y1 = (int32_t)fb_h;
    for (int32_t py = y0; py < y1; ++py) {
        uint32_t *row = fb + (uint32_t)py * fb_w;
        for (int32_t px = x0; px < x1; ++px) {
            row[px] = color;
        }
    }
}

static void fill_vgrad(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    uint32_t r0, uint32_t g0, uint32_t b0,
    uint32_t r1, uint32_t g1, uint32_t b1
) {
    if (w <= 0 || h <= 0) return;
    int32_t x0 = x < 0 ? 0 : x;
    int32_t x1 = x + w;
    if (x1 > (int32_t)fb_w) x1 = (int32_t)fb_w;
    for (int32_t dy = 0; dy < h; ++dy) {
        int32_t py = y + dy;
        if (py < 0 || py >= (int32_t)fb_h) continue;
        uint32_t t = (h > 1) ? (uint32_t)(dy * 255 / (h - 1)) : 0;
        uint32_t r = r0 + (uint32_t)(((int32_t)r1 - (int32_t)r0) * (int32_t)t / 255);
        uint32_t g = g0 + (uint32_t)(((int32_t)g1 - (int32_t)g0) * (int32_t)t / 255);
        uint32_t b = b0 + (uint32_t)(((int32_t)b1 - (int32_t)b0) * (int32_t)t / 255);
        uint32_t c = rgba(r, g, b, 255);
        uint32_t *row = fb + (uint32_t)py * fb_w;
        for (int32_t px = x0; px < x1; ++px) {
            row[px] = c;
        }
    }
}

static void draw_rect_border(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    uint32_t color
) {
    fill_rect(fb, fb_w, fb_h, x, y, w, 1, color);
    fill_rect(fb, fb_w, fb_h, x, y + h - 1, w, 1, color);
    fill_rect(fb, fb_w, fb_h, x, y, 1, h, color);
    fill_rect(fb, fb_w, fb_h, x + w - 1, y, 1, h, color);
}

static void draw_item_icon(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    uint32_t kind
) {
    if (kind == ITEM_FOLDER) {
        fill_rect(fb, fb_w, fb_h, x + 1, y + 1, 6, 3, rgba(235, 192, 76, 255));
        fill_rect(fb, fb_w, fb_h, x + 1, y + 3, 13, 10, rgba(248, 214, 102, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 1, y + 3, 13, 10, rgba(168, 128, 36, 255));
    } else if (kind == ITEM_DRIVE) {
        fill_rect(fb, fb_w, fb_h, x + 1, y + 4, 13, 8, rgba(204, 210, 218, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 1, y + 4, 13, 8, rgba(96, 104, 114, 255));
        fill_rect(fb, fb_w, fb_h, x + 10, y + 9, 2, 2, rgba(72, 180, 72, 255));
    } else {
        fill_rect(fb, fb_w, fb_h, x + 2, y + 1, 10, 12, rgba(252, 252, 254, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 2, y + 1, 10, 12, rgba(128, 136, 150, 255));
        fill_rect(fb, fb_w, fb_h, x + 4, y + 4, 6, 1, rgba(110, 122, 148, 255));
        fill_rect(fb, fb_w, fb_h, x + 4, y + 6, 6, 1, rgba(110, 122, 148, 255));
        fill_rect(fb, fb_w, fb_h, x + 4, y + 8, 4, 1, rgba(110, 122, 148, 255));
    }
}

static void draw_large_item_icon(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    uint32_t kind
) {
    if (kind == ITEM_FOLDER) {
        fill_rect(fb, fb_w, fb_h, x + 2, y + 4, 12, 5, rgba(235, 192, 76, 255));
        fill_rect(fb, fb_w, fb_h, x + 2, y + 8, 28, 20, rgba(248, 214, 102, 255));
        fill_rect(fb, fb_w, fb_h, x + 3, y + 9, 26, 4, rgba(255, 232, 142, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 2, y + 8, 28, 20, rgba(168, 128, 36, 255));
    } else if (kind == ITEM_DRIVE) {
        fill_rect(fb, fb_w, fb_h, x + 2, y + 10, 28, 14, rgba(204, 210, 218, 255));
        fill_rect(fb, fb_w, fb_h, x + 3, y + 11, 26, 3, rgba(234, 238, 244, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 2, y + 10, 28, 14, rgba(96, 104, 114, 255));
        fill_rect(fb, fb_w, fb_h, x + 22, y + 18, 4, 3, rgba(72, 180, 72, 255));
    } else {
        fill_rect(fb, fb_w, fb_h, x + 5, y + 2, 22, 28, rgba(252, 252, 254, 255));
        draw_rect_border(fb, fb_w, fb_h, x + 5, y + 2, 22, 28, rgba(128, 136, 150, 255));
        fill_rect(fb, fb_w, fb_h, x + 9, y + 8, 14, 2, rgba(110, 122, 148, 255));
        fill_rect(fb, fb_w, fb_h, x + 9, y + 13, 14, 2, rgba(110, 122, 148, 255));
        fill_rect(fb, fb_w, fb_h, x + 9, y + 18, 14, 2, rgba(110, 122, 148, 255));
        fill_rect(fb, fb_w, fb_h, x + 9, y + 23, 9, 2, rgba(110, 122, 148, 255));
    }
}

/* Draws one 8x16 ASCII glyph clipped to the framebuffer bounds. */
static void draw_glyph(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    uint8_t ch,
    uint32_t color
) {
    if (ch < 0x20u || ch > 0x7eu) ch = '?';
    const uint8_t *rows = g_font8x16[ch - 0x20u];
    for (int32_t gy = 0; gy < 16; ++gy) {
        int32_t py = y + gy;
        if (py < 0 || py >= (int32_t)fb_h) continue;
        uint8_t bits = rows[gy];
        if (bits == 0) continue;
        uint32_t *dst = fb + (uint32_t)py * fb_w;
        for (int32_t gx = 0; gx < 8; ++gx) {
            if ((bits & (0x80u >> gx)) == 0) continue;
            int32_t px = x + gx;
            if (px >= 0 && px < (int32_t)fb_w) {
                dst[px] = color;
            }
        }
    }
}

/* Draws a string using the built-in 8x16 bitmap font, stopping at max_w pixels. */
static void draw_text_len(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    const char *text,
    uint32_t len,
    int32_t max_w,
    uint32_t color
) {
    if (!text || max_w < 8) return;
    int32_t cx = x;
    int32_t limit = x + max_w;
    for (uint32_t i = 0; i < len; ++i) {
        if (cx + 8 > limit) break;
        uint8_t ch = (uint8_t)text[i];
        if (ch == 0) break;
        draw_glyph(fb, fb_w, fb_h, cx, y, ch, color);
        cx += 8;
    }
}

static void draw_cstr(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    const char *text,
    int32_t max_w,
    uint32_t color
) {
    if (!text) return;
    uint32_t len = 0;
    while (text[len] != '\0') len++;
    draw_text_len(fb, fb_w, fb_h, x, y, text, len, max_w, color);
}

static uint32_t format_u32(uint32_t v, char *out) {
    char tmp[16];
    uint32_t n = 0;
    if (v == 0) {
        out[0] = '0';
        return 1;
    }
    while (v > 0 && n < 16) {
        tmp[n++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    for (uint32_t i = 0; i < n; ++i) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

static void draw_item_size(
    uint32_t *fb,
    uint32_t fb_w,
    uint32_t fb_h,
    int32_t x,
    int32_t y,
    uint32_t kind,
    uint32_t size_lo,
    int32_t max_w,
    uint32_t color
) {
    if (kind == ITEM_FOLDER) {
        draw_cstr(fb, fb_w, fb_h, x, y, "<DIR>", max_w, color);
        return;
    }
    if (kind == ITEM_DRIVE) {
        draw_cstr(fb, fb_w, fb_h, x, y, "Drive", max_w, color);
        return;
    }
    char buf[24];
    uint32_t n;
    if (size_lo >= 1024u) {
        n = format_u32((size_lo + 1023u) / 1024u, buf);
        buf[n++] = ' ';
        buf[n++] = 'K';
        buf[n++] = 'B';
    } else {
        n = format_u32(size_lo, buf);
        buf[n++] = ' ';
        buf[n++] = 'B';
    }
    draw_text_len(fb, fb_w, fb_h, x, y, buf, n, max_w, color);
}

static int32_t get_pane_w(const ExplorerState *st) {
    return (st->era == ERA_XP_LUNA_BLUE) ? 180 : 0;
}

static int32_t get_list_top(const ExplorerState *st) {
    return (st->view_mode == VIEW_DETAILS) ? (TOOLBAR_H + HEADER_H) : TOOLBAR_H;
}

static int32_t get_view_h(const ExplorerState *st) {
    int32_t vh = (int32_t)st->height - STATUS_H - get_list_top(st);
    return vh > 0 ? vh : 0;
}

static int32_t get_row_h(const ExplorerState *st) {
    if (st->view_mode == VIEW_ICONS) return ICON_CELL_H;
    if (st->view_mode == VIEW_LIST) return LIST_ROW_H;
    return DETAILS_ROW_H;
}

static int32_t get_cols_for_width(const ExplorerState *st, int32_t avail_w) {
    if (st->view_mode == VIEW_ICONS) {
        int32_t c = avail_w / ICON_CELL_W;
        return c > 0 ? c : 1;
    }
    if (st->view_mode == VIEW_LIST) {
        int32_t c = avail_w / LIST_COL_W;
        return c > 0 ? c : 1;
    }
    return 1;
}

static int32_t get_total_h_for_width(const ExplorerState *st, int32_t avail_w) {
    if (st->item_count == 0) return 0;
    int32_t cols = get_cols_for_width(st, avail_w);
    int32_t rows = ((int32_t)st->item_count + cols - 1) / cols;
    return rows * get_row_h(st);
}

typedef struct {
    int32_t pane_w;
    int32_t content_w;
    int32_t avail_w;
    int32_t list_top;
    int32_t view_h;
    int32_t cols;
    int32_t row_h;
    int32_t total_h;
    int32_t max_scroll_y;
    int32_t has_vscroll;
    int32_t sb_x;
    int32_t sb_top;
    int32_t sb_bot;
    int32_t track_y;
    int32_t track_h;
    int32_t thumb_y;
    int32_t thumb_h;
} ViewLayout;

static void compute_layout(const ExplorerState *st, ViewLayout *out) {
    out->pane_w = get_pane_w(st);
    out->content_w = (int32_t)st->width - out->pane_w;
    out->list_top = get_list_top(st);
    out->view_h = get_view_h(st);
    out->row_h = get_row_h(st);

    int32_t total_no_sb = get_total_h_for_width(st, out->content_w);
    if (total_no_sb > out->view_h && out->content_w > SCROLLBAR_W + 40 && out->view_h > 0) {
        out->has_vscroll = 1;
        out->avail_w = out->content_w - SCROLLBAR_W;
    } else {
        out->has_vscroll = 0;
        out->avail_w = out->content_w;
    }

    out->cols = get_cols_for_width(st, out->avail_w);
    out->total_h = get_total_h_for_width(st, out->avail_w);
    out->max_scroll_y = out->total_h > out->view_h ? (out->total_h - out->view_h) : 0;

    out->sb_x = (int32_t)st->width - SCROLLBAR_W;
    out->sb_top = out->list_top;
    out->sb_bot = out->list_top + out->view_h;
    out->track_y = out->sb_top + SCROLL_BTN_H;
    out->track_h = out->view_h - 2 * SCROLL_BTN_H;
    if (out->track_h < 0) out->track_h = 0;

    if (out->has_vscroll && out->track_h > 0 && out->total_h > 0) {
        int32_t th = (out->track_h * out->view_h) / out->total_h;
        if (th < SCROLL_THUMB_MIN) th = SCROLL_THUMB_MIN;
        if (th > out->track_h) th = out->track_h;
        out->thumb_h = th;
        int32_t sy = (int32_t)st->scroll_y;
        if (sy < 0) sy = 0;
        if (sy > out->max_scroll_y) sy = out->max_scroll_y;
        int32_t travel = out->track_h - th;
        out->thumb_y = (out->max_scroll_y > 0 && travel > 0)
            ? (out->track_y + (travel * sy) / out->max_scroll_y)
            : out->track_y;
    } else {
        out->thumb_h = 0;
        out->thumb_y = out->track_y;
    }
}

static void clamp_scroll(ExplorerState *st) {
    ViewLayout lay;
    compute_layout(st, &lay);
    if ((int32_t)st->scroll_y > lay.max_scroll_y) {
        st->scroll_y = (uint32_t)lay.max_scroll_y;
    }
}

static void ensure_selected_visible(ExplorerState *st) {
    if (!st || st->selected < 0) return;
    ViewLayout lay;
    compute_layout(st, &lay);
    if (lay.view_h <= lay.row_h) return;
    int32_t row = st->selected / lay.cols;
    int32_t item_top = row * lay.row_h;
    int32_t item_bot = item_top + lay.row_h;
    if (item_top < (int32_t)st->scroll_y) {
        st->scroll_y = (uint32_t)item_top;
    } else if (item_bot > (int32_t)st->scroll_y + lay.view_h) {
        st->scroll_y = (uint32_t)(item_bot - lay.view_h);
    }
    if ((int32_t)st->scroll_y > lay.max_scroll_y) {
        st->scroll_y = (uint32_t)lay.max_scroll_y;
    }
}

static int32_t hit_test_item_internal(const ExplorerState *st, int32_t x, int32_t y) {
    ViewLayout lay;
    compute_layout(st, &lay);
    if (x < lay.pane_w || x >= lay.pane_w + lay.avail_w) return -1;
    if (y < lay.list_top || y >= lay.list_top + lay.view_h) return -1;

    int32_t rel_x = x - lay.pane_w;
    int32_t rel_y = y - lay.list_top + (int32_t)st->scroll_y;
    if (rel_y < 0) return -1;

    int32_t row = rel_y / lay.row_h;
    int32_t col = 0;
    if (st->view_mode == VIEW_ICONS) {
        col = rel_x / ICON_CELL_W;
        if (col >= lay.cols) return -1;
    } else if (st->view_mode == VIEW_LIST) {
        col = rel_x / LIST_COL_W;
        if (col >= lay.cols) return -1;
    }
    int32_t idx = row * lay.cols + col;
    if (idx >= 0 && idx < (int32_t)st->item_count) {
        return idx;
    }
    return -1;
}

static uint32_t navigate_back(ExplorerState *st) {
    if (!st || st->history_pos == 0) return ACTION_NONE;
    st->history_pos--;
    uint32_t n = st->history_len[st->history_pos];
    copy_bytes(st->root, st->history[st->history_pos], n + 1);
    st->root_len = n;
    st->scroll_y = 0;
    st->dirty = 1;
    return ACTION_BACK;
}

EXP_EXPORT uint32_t explorer_get_version(void) {
    return 0x00010001u;
}

EXP_EXPORT uint32_t explorer_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

EXP_EXPORT uint32_t explorer_scratch_cap(void) {
    return SCRATCH_CAP;
}

EXP_EXPORT uint32_t explorer_create(uint32_t width, uint32_t height, uint32_t era) {
    for (uint32_t i = 0; i < MAX_INSTANCES; ++i) {
        if (!g_instances[i].in_use) {
            ExplorerState *st = &g_instances[i];
            uint8_t *raw = (uint8_t *)st;
            for (uint32_t b = 0; b < sizeof(ExplorerState); ++b) raw[b] = 0;
            st->in_use = 1;
            st->width = clamp_u32(width, 160, MAX_FB_WIDTH);
            st->height = clamp_u32(height, 120, MAX_FB_HEIGHT);
            st->era = (era == ERA_CLASSIC) ? ERA_CLASSIC : ERA_XP_LUNA_BLUE;
            st->view_mode = VIEW_DETAILS;
            st->selected = -1;
            st->dirty = 1;
            return i + 1;
        }
    }
    return 0;
}

EXP_EXPORT void explorer_destroy(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return;
    st->in_use = 0;
}

EXP_EXPORT uint32_t explorer_set_root(uint32_t handle, const char *path, uint32_t path_len) {
    ExplorerState *st = get_state(handle);
    if (!st || !path) return 0;
    uint32_t n = clamp_u32(path_len, 0, MAX_PATH_LEN - 1);
    copy_bytes(st->root, path, n);
    st->root[n] = '\0';
    st->root_len = n;

    if (st->history_count < MAX_HISTORY) {
        copy_bytes(st->history[st->history_count], st->root, n + 1);
        st->history_len[st->history_count] = n;
        st->history_pos = st->history_count;
        st->history_count++;
    } else {
        for (uint32_t i = 1; i < MAX_HISTORY; ++i) {
            copy_bytes(st->history[i - 1], st->history[i], MAX_PATH_LEN);
            st->history_len[i - 1] = st->history_len[i];
        }
        copy_bytes(st->history[MAX_HISTORY - 1], st->root, n + 1);
        st->history_len[MAX_HISTORY - 1] = n;
        st->history_pos = MAX_HISTORY - 1;
    }

    st->scroll_y = 0;
    st->dirty = 1;
    return 1;
}

EXP_EXPORT void explorer_clear_items(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return;
    st->item_count = 0;
    st->selected = -1;
    st->scroll_y = 0;
    st->dirty = 1;
}

EXP_EXPORT uint32_t explorer_add_item(
    uint32_t handle,
    const char *name,
    uint32_t name_len,
    uint32_t kind,
    uint32_t size_lo
) {
    ExplorerState *st = get_state(handle);
    if (!st || !name || st->item_count >= MAX_ITEMS) return 0;
    uint32_t idx = st->item_count++;
    ExplorerItem *it = &st->items[idx];
    uint32_t n = clamp_u32(name_len, 0, MAX_NAME_LEN - 1);
    copy_bytes(it->name, name, n);
    it->name[n] = '\0';
    it->name_len = n;
    it->kind = kind;
    it->size_lo = size_lo;
    if (st->selected < 0) st->selected = 0;
    st->dirty = 1;
    return idx + 1;
}

EXP_EXPORT uint32_t explorer_get_item_count(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->item_count : 0;
}

EXP_EXPORT int32_t explorer_get_selected_index(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->selected : -1;
}

EXP_EXPORT uint32_t explorer_get_root_ptr(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? (uint32_t)(uintptr_t)st->root : 0;
}

EXP_EXPORT uint32_t explorer_get_root_len(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->root_len : 0;
}

EXP_EXPORT uint32_t explorer_get_item_name_ptr(uint32_t handle, uint32_t idx) {
    ExplorerState *st = get_state(handle);
    if (!st || idx >= st->item_count) return 0;
    return (uint32_t)(uintptr_t)st->items[idx].name;
}

EXP_EXPORT uint32_t explorer_get_item_name_len(uint32_t handle, uint32_t idx) {
    ExplorerState *st = get_state(handle);
    if (!st || idx >= st->item_count) return 0;
    return st->items[idx].name_len;
}

EXP_EXPORT uint32_t explorer_get_item_kind(uint32_t handle, uint32_t idx) {
    ExplorerState *st = get_state(handle);
    if (!st || idx >= st->item_count) return 0;
    return st->items[idx].kind;
}

EXP_EXPORT uint32_t explorer_get_item_size(uint32_t handle, uint32_t idx) {
    ExplorerState *st = get_state(handle);
    if (!st || idx >= st->item_count) return 0;
    return st->items[idx].size_lo;
}

EXP_EXPORT uint32_t explorer_get_last_activated_index(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->last_activated_index : 0;
}

EXP_EXPORT uint32_t explorer_get_scroll_y(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->scroll_y : 0;
}

EXP_EXPORT uint32_t explorer_get_focus_pane(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->focus_pane : 0;
}

EXP_EXPORT uint32_t explorer_get_view_mode(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->view_mode : VIEW_DETAILS;
}

EXP_EXPORT uint32_t explorer_get_max_scroll_y(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    ViewLayout lay;
    compute_layout(st, &lay);
    return (uint32_t)lay.max_scroll_y;
}

EXP_EXPORT uint32_t explorer_set_scroll_y(uint32_t handle, uint32_t scroll_y) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    ViewLayout lay;
    compute_layout(st, &lay);
    uint32_t next = scroll_y;
    if ((int32_t)next > lay.max_scroll_y) next = (uint32_t)lay.max_scroll_y;
    if (next != st->scroll_y) {
        st->scroll_y = next;
        st->dirty = 1;
    }
    return st->scroll_y;
}

EXP_EXPORT uint32_t explorer_get_scrollbar_visible(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    ViewLayout lay;
    compute_layout(st, &lay);
    return (uint32_t)lay.has_vscroll;
}

EXP_EXPORT int32_t explorer_get_scrollbar_thumb_y(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    ViewLayout lay;
    compute_layout(st, &lay);
    return lay.thumb_y;
}

EXP_EXPORT int32_t explorer_get_scrollbar_thumb_h(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    ViewLayout lay;
    compute_layout(st, &lay);
    return lay.thumb_h;
}

EXP_EXPORT int32_t explorer_hit_test_item(uint32_t handle, int32_t x, int32_t y) {
    ExplorerState *st = get_state(handle);
    if (!st) return -1;
    return hit_test_item_internal(st, x, y);
}

EXP_EXPORT uint32_t explorer_rename_item(
    uint32_t handle,
    uint32_t idx,
    const char *name,
    uint32_t name_len
) {
    ExplorerState *st = get_state(handle);
    if (!st || !name || idx >= st->item_count) return 0;
    uint32_t n = clamp_u32(name_len, 1, MAX_NAME_LEN - 1);
    ExplorerItem *it = &st->items[idx];
    copy_bytes(it->name, name, n);
    it->name[n] = '\0';
    it->name_len = n;
    st->dirty = 1;
    return 1;
}

EXP_EXPORT uint32_t explorer_remove_item(uint32_t handle, uint32_t idx) {
    ExplorerState *st = get_state(handle);
    if (!st || idx >= st->item_count) return 0;
    for (uint32_t i = idx + 1; i < st->item_count; ++i) {
        st->items[i - 1] = st->items[i];
    }
    st->item_count--;
    if (st->item_count == 0) {
        st->selected = -1;
    } else if (st->selected >= (int32_t)st->item_count) {
        st->selected = (int32_t)st->item_count - 1;
    }
    clamp_scroll(st);
    st->dirty = 1;
    return 1;
}

EXP_EXPORT uint32_t explorer_handle_wheel(uint32_t handle, int32_t delta_y) {
    ExplorerState *st = get_state(handle);
    if (!st || delta_y == 0) return ACTION_NONE;
    ViewLayout lay;
    compute_layout(st, &lay);
    if (lay.max_scroll_y <= 0) return ACTION_NONE;
    int32_t next = (int32_t)st->scroll_y + delta_y;
    if (next < 0) next = 0;
    if (next > lay.max_scroll_y) next = lay.max_scroll_y;
    if ((uint32_t)next == st->scroll_y) return ACTION_NONE;
    st->scroll_y = (uint32_t)next;
    st->dirty = 1;
    return ACTION_SCROLL;
}

EXP_EXPORT uint32_t explorer_handle_scroll_drag(uint32_t handle, int32_t y) {
    ExplorerState *st = get_state(handle);
    if (!st) return ACTION_NONE;
    ViewLayout lay;
    compute_layout(st, &lay);
    if (!lay.has_vscroll || lay.max_scroll_y <= 0) return ACTION_NONE;
    int32_t travel = lay.track_h - lay.thumb_h;
    if (travel <= 0) return ACTION_NONE;
    int32_t target = y - lay.track_y - lay.thumb_h / 2;
    if (target < 0) target = 0;
    if (target > travel) target = travel;
    uint32_t next = (uint32_t)((target * lay.max_scroll_y) / travel);
    if (next == st->scroll_y) return ACTION_NONE;
    st->scroll_y = next;
    st->dirty = 1;
    return ACTION_SCROLL;
}

EXP_EXPORT void explorer_resize(uint32_t handle, uint32_t width, uint32_t height) {
    ExplorerState *st = get_state(handle);
    if (!st) return;
    st->width = clamp_u32(width, 160, MAX_FB_WIDTH);
    st->height = clamp_u32(height, 120, MAX_FB_HEIGHT);
    clamp_scroll(st);
    ensure_selected_visible(st);
    st->dirty = 1;
}

EXP_EXPORT void explorer_set_view_mode(uint32_t handle, uint32_t mode) {
    ExplorerState *st = get_state(handle);
    if (!st) return;
    st->view_mode = (mode <= VIEW_LIST) ? mode : VIEW_DETAILS;
    clamp_scroll(st);
    ensure_selected_visible(st);
    st->dirty = 1;
}

EXP_EXPORT uint32_t explorer_handle_key(uint32_t handle, uint32_t vk) {
    ExplorerState *st = get_state(handle);
    if (!st) return ACTION_NONE;

    if (vk == VK_TAB) {
        st->focus_pane ^= 1u;
        st->dirty = 1;
        return ACTION_SELECTION;
    }

    if (vk == VK_BACK) {
        return navigate_back(st);
    }

    if (st->item_count == 0) return ACTION_NONE;

    ViewLayout lay;
    compute_layout(st, &lay);
    int32_t prev = st->selected;
    switch (vk) {
        case VK_RIGHT:
            st->selected = (st->selected + 1 < (int32_t)st->item_count)
                ? st->selected + 1
                : (int32_t)st->item_count - 1;
            break;
        case VK_LEFT:
            st->selected = (st->selected > 0) ? st->selected - 1 : 0;
            break;
        case VK_DOWN:
            if (st->selected + lay.cols < (int32_t)st->item_count) {
                st->selected += lay.cols;
            } else {
                st->selected = (int32_t)st->item_count - 1;
            }
            break;
        case VK_UP:
            if (st->selected - lay.cols >= 0) {
                st->selected -= lay.cols;
            } else {
                st->selected = 0;
            }
            break;
        case VK_HOME:
            st->selected = 0;
            break;
        case VK_END:
            st->selected = (int32_t)st->item_count - 1;
            break;
        case VK_RETURN:
            if (st->selected >= 0 && st->selected < (int32_t)st->item_count) {
                st->last_activated_index = (uint32_t)st->selected;
                st->dirty = 1;
                return ACTION_ACTIVATED;
            }
            return ACTION_NONE;
        default:
            return ACTION_NONE;
    }

    if (st->selected != prev) {
        ensure_selected_visible(st);
        st->dirty = 1;
        return ACTION_SELECTION;
    }
    return ACTION_NONE;
}

EXP_EXPORT uint32_t explorer_handle_click(uint32_t handle, int32_t x, int32_t y) {
    ExplorerState *st = get_state(handle);
    if (!st) return ACTION_NONE;

    /* Green Back button hit box in the toolbar. */
    if (x >= 8 && x < 30 && y >= 6 && y < 28) {
        return navigate_back(st);
    }

    ViewLayout lay;
    compute_layout(st, &lay);

    /* Vertical scrollbar hit testing */
    if (lay.has_vscroll && x >= lay.sb_x && x < (int32_t)st->width &&
        y >= lay.sb_top && y < lay.sb_bot) {
        int32_t page = lay.view_h - lay.row_h;
        if (page < lay.row_h) page = lay.row_h;
        int32_t next = (int32_t)st->scroll_y;
        if (y < lay.track_y) {
            next -= lay.row_h;
        } else if (y >= lay.sb_bot - SCROLL_BTN_H) {
            next += lay.row_h;
        } else if (y < lay.thumb_y) {
            next -= page;
        } else if (y >= lay.thumb_y + lay.thumb_h) {
            next += page;
        } else {
            return ACTION_SCROLL;
        }
        if (next < 0) next = 0;
        if (next > lay.max_scroll_y) next = lay.max_scroll_y;
        st->scroll_y = (uint32_t)next;
        st->dirty = 1;
        return ACTION_SCROLL;
    }

    int32_t idx = hit_test_item_internal(st, x, y);
    if (idx >= 0) {
        st->selected = idx;
        st->dirty = 1;
        return ACTION_SELECTION;
    }
    return ACTION_NONE;
}

EXP_EXPORT uint32_t explorer_handle_dblclick(uint32_t handle, int32_t x, int32_t y) {
    ExplorerState *st = get_state(handle);
    if (!st) return ACTION_NONE;

    int32_t idx = hit_test_item_internal(st, x, y);
    if (idx >= 0) {
        st->selected = idx;
        st->last_activated_index = (uint32_t)idx;
        st->dirty = 1;
        return ACTION_ACTIVATED;
    }
    return ACTION_NONE;
}

static void draw_vscrollbar(
    uint32_t *fb,
    uint32_t w,
    uint32_t h,
    const ViewLayout *lay,
    int32_t xp
) {
    if (!lay->has_vscroll || lay->view_h <= 0) return;
    uint32_t track_bg = xp ? rgba(242, 240, 232, 255) : rgba(224, 224, 224, 255);
    uint32_t btn_bg = xp ? rgba(206, 221, 248, 255) : rgba(212, 208, 200, 255);
    uint32_t btn_bdr = xp ? rgba(132, 162, 214, 255) : rgba(128, 128, 128, 255);
    uint32_t arrow_fg = xp ? rgba(77, 97, 133, 255) : rgba(32, 32, 32, 255);

    /* Track */
    fill_rect(fb, w, h, lay->sb_x, lay->sb_top, SCROLLBAR_W, lay->view_h, track_bg);
    fill_rect(fb, w, h, lay->sb_x, lay->sb_top, 1, lay->view_h, rgba(188, 186, 174, 255));

    /* Up button */
    fill_rect(fb, w, h, lay->sb_x + 1, lay->sb_top, SCROLLBAR_W - 1, SCROLL_BTN_H, btn_bg);
    draw_rect_border(fb, w, h, lay->sb_x + 1, lay->sb_top, SCROLLBAR_W - 1, SCROLL_BTN_H, btn_bdr);
    fill_rect(fb, w, h, lay->sb_x + 8, lay->sb_top + 5, 1, 2, arrow_fg);
    fill_rect(fb, w, h, lay->sb_x + 7, lay->sb_top + 7, 3, 2, arrow_fg);
    fill_rect(fb, w, h, lay->sb_x + 6, lay->sb_top + 9, 5, 2, arrow_fg);

    /* Down button */
    int32_t dy = lay->sb_bot - SCROLL_BTN_H;
    fill_rect(fb, w, h, lay->sb_x + 1, dy, SCROLLBAR_W - 1, SCROLL_BTN_H, btn_bg);
    draw_rect_border(fb, w, h, lay->sb_x + 1, dy, SCROLLBAR_W - 1, SCROLL_BTN_H, btn_bdr);
    fill_rect(fb, w, h, lay->sb_x + 6, dy + 5, 5, 2, arrow_fg);
    fill_rect(fb, w, h, lay->sb_x + 7, dy + 7, 3, 2, arrow_fg);
    fill_rect(fb, w, h, lay->sb_x + 8, dy + 9, 1, 2, arrow_fg);

    /* Thumb */
    if (lay->thumb_h > 0) {
        if (xp) {
            fill_vgrad(fb, w, h, lay->sb_x + 1, lay->thumb_y, SCROLLBAR_W - 1, lay->thumb_h,
                       220, 232, 252, 182, 206, 245);
        } else {
            fill_rect(fb, w, h, lay->sb_x + 1, lay->thumb_y, SCROLLBAR_W - 1, lay->thumb_h, btn_bg);
        }
        draw_rect_border(fb, w, h, lay->sb_x + 1, lay->thumb_y, SCROLLBAR_W - 1, lay->thumb_h, btn_bdr);
        if (lay->thumb_h >= 16) {
            int32_t gy = lay->thumb_y + lay->thumb_h / 2 - 2;
            fill_rect(fb, w, h, lay->sb_x + 5, gy, 7, 1, arrow_fg);
            fill_rect(fb, w, h, lay->sb_x + 5, gy + 2, 7, 1, arrow_fg);
            fill_rect(fb, w, h, lay->sb_x + 5, gy + 4, 7, 1, arrow_fg);
        }
    }
}

EXP_EXPORT uint32_t explorer_render(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    uint32_t *fb = get_fb(handle);
    if (!st || !fb) return 0;

    const uint32_t w = st->width;
    const uint32_t h = st->height;
    const int32_t xp = (st->era == ERA_XP_LUNA_BLUE);

    /* Background fill */
    fill_rect(fb, w, h, 0, 0, (int32_t)w, (int32_t)h, rgba(255, 255, 255, 255));

    /* Top toolbar + address bar */
    if (xp) {
        fill_vgrad(fb, w, h, 0, 0, (int32_t)w, 34, 244, 243, 236, 224, 223, 212);
        fill_rect(fb, w, h, 0, 34, (int32_t)w, 1, rgba(188, 186, 174, 255));
        fill_rect(fb, w, h, 0, 35, (int32_t)w, 21, rgba(236, 233, 216, 255));
    } else {
        fill_rect(fb, w, h, 0, 0, (int32_t)w, 56, rgba(212, 208, 200, 255));
        fill_rect(fb, w, h, 0, 34, (int32_t)w, 1, rgba(128, 128, 128, 255));
    }

    /* Address label + input box */
    draw_cstr(fb, w, h, 8, 38, "Addr:", 48, rgba(32, 32, 32, 255));
    fill_rect(fb, w, h, 58, 37, (int32_t)w - 110, 18, rgba(255, 255, 255, 255));
    draw_rect_border(
        fb, w, h, 58, 37, (int32_t)w - 110, 18,
        xp ? rgba(127, 157, 185, 255) : rgba(128, 128, 128, 255)
    );
    draw_text_len(fb, w, h, 64, 38, st->root, st->root_len, (int32_t)w - 122, rgba(24, 24, 24, 255));

    /* Back button glyph */
    fill_rect(fb, w, h, 8, 6, 22, 22, xp ? rgba(82, 168, 72, 255) : rgba(192, 192, 192, 255));
    draw_rect_border(fb, w, h, 8, 6, 22, 22, rgba(60, 110, 56, 255));
    draw_cstr(fb, w, h, 15, 9, "<", 12, xp ? rgba(255, 255, 255, 255) : rgba(24, 24, 24, 255));
    draw_cstr(fb, w, h, 36, 9, "Back", 40, rgba(32, 32, 32, 255));

    const int32_t toolbar_h = 56;
    const int32_t pane_w = xp ? 180 : 0;

    /* XP Common Tasks left pane */
    if (xp) {
        fill_vgrad(fb, w, h, 0, toolbar_h, pane_w, (int32_t)h - toolbar_h, 123, 162, 231, 99, 117, 214);
        /* Two task cards */
        fill_rect(fb, w, h, 12, toolbar_h + 14, pane_w - 24, 92, rgba(214, 223, 247, 255));
        fill_vgrad(fb, w, h, 12, toolbar_h + 14, pane_w - 24, 22, 255, 255, 255, 198, 211, 247);
        draw_cstr(fb, w, h, 20, toolbar_h + 17, "File Tasks", pane_w - 40, rgba(33, 93, 198, 255));
        draw_cstr(fb, w, h, 20, toolbar_h + 42, "Open", pane_w - 40, rgba(33, 93, 198, 255));
        draw_cstr(fb, w, h, 20, toolbar_h + 62, "Go Back", pane_w - 40, rgba(33, 93, 198, 255));

        fill_rect(fb, w, h, 12, toolbar_h + 120, pane_w - 24, 80, rgba(214, 223, 247, 255));
        fill_vgrad(fb, w, h, 12, toolbar_h + 120, pane_w - 24, 22, 255, 255, 255, 198, 211, 247);
        draw_cstr(fb, w, h, 20, toolbar_h + 123, "Other Places", pane_w - 40, rgba(33, 93, 198, 255));
        draw_cstr(fb, w, h, 20, toolbar_h + 148, "My Computer", pane_w - 40, rgba(33, 93, 198, 255));
        draw_cstr(fb, w, h, 20, toolbar_h + 168, "Desktop", pane_w - 40, rgba(33, 93, 198, 255));
    }

    /* Compute shared view layout */
    ViewLayout lay;
    compute_layout(st, &lay);
    const int32_t content_w = lay.avail_w;
    const int32_t list_top = lay.list_top;
    const uint32_t sel_bg = xp ? rgba(49, 106, 197, 255) : rgba(10, 36, 106, 255);
    uint32_t drawn = 0;

    if (st->view_mode == VIEW_DETAILS) {
        /* Column header bar */
        fill_vgrad(fb, w, h, pane_w, toolbar_h, lay.content_w, HEADER_H, 252, 252, 250, 228, 225, 216);
        fill_rect(fb, w, h, pane_w, toolbar_h + HEADER_H - 1, lay.content_w, 1, rgba(172, 168, 153, 255));
        int32_t size_col_x = pane_w + content_w - 110;
        if (size_col_x < pane_w + 120) size_col_x = pane_w + content_w;
        draw_cstr(fb, w, h, pane_w + 28, toolbar_h + 3, "Name", size_col_x - (pane_w + 34), rgba(32, 32, 32, 255));
        if (size_col_x < pane_w + content_w) {
            draw_cstr(fb, w, h, size_col_x, toolbar_h + 3, "Size", 96, rgba(32, 32, 32, 255));
        }

        const int32_t row_h = DETAILS_ROW_H;
        for (uint32_t i = 0; i < st->item_count; ++i) {
            int32_t ry = list_top + (int32_t)i * row_h - (int32_t)st->scroll_y;
            if (ry + row_h <= list_top) continue;
            if (ry >= (int32_t)h - STATUS_H) break;

            int is_sel = ((int32_t)i == st->selected);
            if (is_sel) {
                fill_rect(fb, w, h, pane_w + 2, ry, content_w - 4, row_h, sel_bg);
            }

            uint32_t fg = is_sel ? rgba(255, 255, 255, 255) : rgba(24, 24, 24, 255);
            int32_t name_max_w = (size_col_x < pane_w + content_w)
                ? (size_col_x - (pane_w + 34))
                : (content_w - 36);
            draw_item_icon(fb, w, h, pane_w + 8, ry + 3, st->items[i].kind);
            draw_text_len(
                fb, w, h,
                pane_w + 28, ry + 2,
                st->items[i].name,
                st->items[i].name_len,
                name_max_w,
                fg
            );
            if (size_col_x < pane_w + content_w) {
                draw_item_size(
                    fb, w, h,
                    size_col_x, ry + 2,
                    st->items[i].kind,
                    st->items[i].size_lo,
                    96,
                    fg
                );
            }
            drawn++;
        }
    } else if (st->view_mode == VIEW_ICONS) {
        const int32_t cols = lay.cols;
        const int32_t cell_w = ICON_CELL_W;
        const int32_t cell_h = ICON_CELL_H;
        for (uint32_t i = 0; i < st->item_count; ++i) {
            int32_t row = (int32_t)i / cols;
            int32_t col = (int32_t)i % cols;
            int32_t cx = pane_w + col * cell_w;
            int32_t cy = list_top + row * cell_h - (int32_t)st->scroll_y;
            if (cy + cell_h <= list_top) continue;
            if (cy >= (int32_t)h - STATUS_H) break;

            int is_sel = ((int32_t)i == st->selected);
            if (is_sel) {
                fill_rect(fb, w, h, cx + 6, cy + 4, cell_w - 12, cell_h - 8,
                          xp ? rgba(214, 228, 250, 255) : rgba(208, 216, 232, 255));
                draw_rect_border(fb, w, h, cx + 6, cy + 4, cell_w - 12, cell_h - 8, sel_bg);
                fill_rect(fb, w, h, cx + 8, cy + 46, cell_w - 16, 20, sel_bg);
            }

            draw_large_item_icon(fb, w, h, cx + (cell_w - 32) / 2, cy + 10, st->items[i].kind);

            uint32_t fg = is_sel ? rgba(255, 255, 255, 255) : rgba(24, 24, 24, 255);
            int32_t max_chars = (cell_w - 16) / 8;
            if (max_chars < 1) max_chars = 1;
            int32_t draw_chars = (int32_t)st->items[i].name_len;
            if (draw_chars > max_chars) draw_chars = max_chars;
            int32_t text_x = cx + (cell_w - draw_chars * 8) / 2;
            draw_text_len(
                fb, w, h,
                text_x, cy + 48,
                st->items[i].name,
                (uint32_t)draw_chars,
                cell_w - 16,
                fg
            );
            drawn++;
        }
    } else {
        /* VIEW_LIST: compact multi-column list */
        const int32_t cols = lay.cols;
        const int32_t col_w = LIST_COL_W;
        const int32_t row_h = LIST_ROW_H;
        for (uint32_t i = 0; i < st->item_count; ++i) {
            int32_t row = (int32_t)i / cols;
            int32_t col = (int32_t)i % cols;
            int32_t cx = pane_w + col * col_w;
            int32_t cy = list_top + row * row_h - (int32_t)st->scroll_y;
            if (cy + row_h <= list_top) continue;
            if (cy >= (int32_t)h - STATUS_H) break;

            int is_sel = ((int32_t)i == st->selected);
            if (is_sel) {
                fill_rect(fb, w, h, cx + 2, cy, col_w - 4, row_h, sel_bg);
            }
            uint32_t fg = is_sel ? rgba(255, 255, 255, 255) : rgba(24, 24, 24, 255);
            draw_item_icon(fb, w, h, cx + 6, cy + 3, st->items[i].kind);
            draw_text_len(
                fb, w, h,
                cx + 26, cy + 2,
                st->items[i].name,
                st->items[i].name_len,
                col_w - 32,
                fg
            );
            drawn++;
        }
    }

    draw_vscrollbar(fb, w, h, &lay, xp);

    /* Status bar */
    fill_rect(fb, w, h, 0, (int32_t)h - 20, (int32_t)w, 20, xp ? rgba(236, 233, 216, 255) : rgba(212, 208, 200, 255));
    fill_rect(fb, w, h, 0, (int32_t)h - 20, (int32_t)w, 1, rgba(172, 168, 153, 255));
    char status[40];
    uint32_t sn = format_u32(st->item_count, status);
    const char *suffix = (st->item_count == 1u) ? " object" : " objects";
    uint32_t k = 0;
    while (suffix[k] != '\0' && sn < sizeof(status) - 1u) status[sn++] = suffix[k++];
    draw_text_len(fb, w, h, 8, (int32_t)h - 18, status, sn, (int32_t)w - 16, rgba(32, 32, 32, 255));

    st->dirty = 0;
    return drawn;
}

EXP_EXPORT uint32_t explorer_fb_ptr(uint32_t handle) {
    uint32_t *fb = get_fb(handle);
    return fb ? (uint32_t)(uintptr_t)fb : 0;
}

EXP_EXPORT uint32_t explorer_fb_len(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (!st) return 0;
    return st->width * st->height * 4u;
}

EXP_EXPORT uint32_t explorer_width(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->width : 0;
}

EXP_EXPORT uint32_t explorer_height(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->height : 0;
}

EXP_EXPORT uint32_t explorer_get_dirty(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    return st ? st->dirty : 0;
}

EXP_EXPORT void explorer_clear_dirty(uint32_t handle) {
    ExplorerState *st = get_state(handle);
    if (st) st->dirty = 0;
}
