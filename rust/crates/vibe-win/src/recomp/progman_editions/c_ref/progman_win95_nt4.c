/*
 * Windows 95 / NT 4.0 PROGMAN.EXE (Chicago / NT4 3D Beveled MDI Program Manager)
 * Structured C11 decompilation reference for 1:1 Rust port (progman_editions/win95_nt4.rs).
 *
 * Authentic Win95 / NT 4.0 MDI Program Manager characteristics:
 * - Classic 3D beveled #C0C0C0 MDI child frames (4px border, raised outer / sunken inner).
 * - 18px solid #000080 active caption bar (#808080 inactive), zero Win2K gradient.
 * - 16x14 caption buttons: Minimize [_], Maximize/Restore [O], Close [X].
 * - Multiple MDI child groups: Main, Accessories, Administrative Tools (Common),
 *   Games, StartUp.
 * - Full MDI child dragging, resizing, z-order focus, minimize-to-titlebar-bar,
 *   restore, maximize, Window -> Cascade / Tile / Arrange Icons, and item launch.
 */

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

#define PROGMAN95_CAPTION_HEIGHT     18
#define PROGMAN95_BORDER_WIDTH       4
#define PROGMAN95_BTN_WIDTH          16
#define PROGMAN95_BTN_HEIGHT         14
#define PROGMAN95_BTN_GAP            2
#define PROGMAN95_MENUBAR_HEIGHT     19
#define PROGMAN95_MINIMIZED_BAR_W    160
#define PROGMAN95_MINIMIZED_BAR_H    24
#define PROGMAN95_MIN_ICON_SIZE      32
#define PROGMAN95_MIN_ICON_SPACING_X 75
#define PROGMAN95_MIN_ICON_ROW_H     56
#define PROGMAN95_MIN_ICON_LABEL_H   16
#define PROGMAN95_COMMON_BADGE_RGBA  0x008080FF
#define PROGMAN95_CASCADE_STEP       22
#define PROGMAN95_MIN_GROUP_W        160
#define PROGMAN95_MIN_GROUP_H        100
#define PROGMAN95_MAX_GROUPS         16
#define PROGMAN95_MAX_ITEMS          32

typedef enum Progman95GroupState {
    PROGMAN95_STATE_NORMAL = 0,
    PROGMAN95_STATE_MINIMIZED = 1,
    PROGMAN95_STATE_MAXIMIZED = 2
} Progman95GroupState;

typedef struct Progman95Rect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} Progman95Rect;

typedef struct Progman95FrameMetrics {
    int32_t caption_height;
    int32_t border_width;
    int32_t button_width;
    int32_t button_height;
    int32_t button_gap;
    int32_t menubar_height;
    uint32_t frame_face_rgba;
    uint32_t active_caption_rgba;
    uint32_t inactive_caption_rgba;
    uint32_t active_caption_text_rgba;
    uint32_t inactive_caption_text_rgba;
    uint32_t highlight_3d_rgba;
    uint32_t shadow_3d_rgba;
    uint32_t dark_shadow_3d_rgba;
    bool has_caption_gradient;
    bool has_3d_bevel;
} Progman95FrameMetrics;

typedef struct Progman95Item {
    uint32_t id;
    char title[48];
    char command[64];
    int32_t icon_x;
    int32_t icon_y;
} Progman95Item;

typedef struct Progman95Group {
    uint32_t id;
    char title[48];
    bool is_common;
    Progman95Rect rect;
    Progman95Rect restore_rect;
    Progman95GroupState state;
    uint32_t z_order;
    size_t item_count;
    Progman95Item items[PROGMAN95_MAX_ITEMS];
} Progman95Group;

typedef struct Progman95Manager {
    Progman95Rect mdi_client;
    size_t group_count;
    Progman95Group groups[PROGMAN95_MAX_GROUPS];
    uint32_t active_group_id;
    uint32_t next_z_order;
} Progman95Manager;

Progman95FrameMetrics progman95_frame_metrics(void);
void progman95_focus_group(Progman95Manager *pm, uint32_t group_id);
bool progman95_move_group(Progman95Manager *pm, uint32_t group_id, int32_t new_x, int32_t new_y);
bool progman95_resize_group(Progman95Manager *pm, uint32_t group_id, int32_t new_w, int32_t new_h);
bool progman95_minimize_group(Progman95Manager *pm, uint32_t group_id);
bool progman95_restore_group(Progman95Manager *pm, uint32_t group_id);
bool progman95_maximize_group(Progman95Manager *pm, uint32_t group_id);
size_t progman95_cascade_groups(Progman95Manager *pm);
size_t progman95_tile_groups(Progman95Manager *pm, bool horizontal);

static inline int32_t pm95_max(int32_t a, int32_t b) { return a > b ? a : b; }
static inline int32_t pm95_min(int32_t a, int32_t b) { return a < b ? a : b; }
static inline int32_t pm95_clamp(int32_t v, int32_t lo, int32_t hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

Progman95FrameMetrics progman95_frame_metrics(void) {
    Progman95FrameMetrics m;
    m.caption_height = PROGMAN95_CAPTION_HEIGHT;
    m.border_width = PROGMAN95_BORDER_WIDTH;
    m.button_width = PROGMAN95_BTN_WIDTH;
    m.button_height = PROGMAN95_BTN_HEIGHT;
    m.button_gap = PROGMAN95_BTN_GAP;
    m.menubar_height = PROGMAN95_MENUBAR_HEIGHT;
    m.frame_face_rgba = 0xC0C0C0FF;
    m.active_caption_rgba = 0x000080FF;
    m.inactive_caption_rgba = 0x808080FF;
    m.active_caption_text_rgba = 0xFFFFFFFF;
    m.inactive_caption_text_rgba = 0xC0C0C0FF;
    m.highlight_3d_rgba = 0xFFFFFFFF;
    m.shadow_3d_rgba = 0x808080FF;
    m.dark_shadow_3d_rgba = 0x000000FF;
    m.has_caption_gradient = false;
    m.has_3d_bevel = true;
    return m;
}

static Progman95Group *pm95_find_group(Progman95Manager *pm, uint32_t group_id) {
    for (size_t i = 0; i < pm->group_count; ++i) {
        if (pm->groups[i].id == group_id) {
            return &pm->groups[i];
        }
    }
    return NULL;
}

void progman95_focus_group(Progman95Manager *pm, uint32_t group_id) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g) return;
    pm->next_z_order += 1;
    g->z_order = pm->next_z_order;
    pm->active_group_id = group_id;
}

bool progman95_move_group(Progman95Manager *pm, uint32_t group_id, int32_t new_x, int32_t new_y) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g || g->state == PROGMAN95_STATE_MAXIMIZED) return false;
    int32_t max_x = pm95_max(pm->mdi_client.x, pm->mdi_client.x + pm->mdi_client.w - 40);
    int32_t max_y = pm95_max(pm->mdi_client.y, pm->mdi_client.y + pm->mdi_client.h - PROGMAN95_CAPTION_HEIGHT);
    g->rect.x = pm95_clamp(new_x, pm->mdi_client.x, max_x);
    g->rect.y = pm95_clamp(new_y, pm->mdi_client.y, max_y);
    if (g->state == PROGMAN95_STATE_NORMAL) {
        g->restore_rect = g->rect;
    }
    return true;
}

bool progman95_resize_group(Progman95Manager *pm, uint32_t group_id, int32_t new_w, int32_t new_h) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g || g->state != PROGMAN95_STATE_NORMAL) return false;
    g->rect.w = pm95_clamp(new_w, PROGMAN95_MIN_GROUP_W, pm95_max(PROGMAN95_MIN_GROUP_W, pm->mdi_client.w));
    g->rect.h = pm95_clamp(new_h, PROGMAN95_MIN_GROUP_H, pm95_max(PROGMAN95_MIN_GROUP_H, pm->mdi_client.h));
    g->restore_rect = g->rect;
    return true;
}

bool progman95_minimize_group(Progman95Manager *pm, uint32_t group_id) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g) return false;
    if (g->state == PROGMAN95_STATE_NORMAL) {
        g->restore_rect = g->rect;
    }
    size_t slot = 0;
    for (size_t i = 0; i < pm->group_count; ++i) {
        if (pm->groups[i].id != group_id && pm->groups[i].state == PROGMAN95_STATE_MINIMIZED) {
            slot += 1;
        }
    }
    g->state = PROGMAN95_STATE_MINIMIZED;
    g->rect.x = pm->mdi_client.x + (int32_t)slot * (PROGMAN95_MINIMIZED_BAR_W + 4);
    g->rect.y = pm95_max(pm->mdi_client.y, pm->mdi_client.y + pm->mdi_client.h - PROGMAN95_MINIMIZED_BAR_H - 2);
    g->rect.w = PROGMAN95_MINIMIZED_BAR_W;
    g->rect.h = PROGMAN95_MINIMIZED_BAR_H;
    return true;
}

bool progman95_restore_group(Progman95Manager *pm, uint32_t group_id) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g) return false;
    g->state = PROGMAN95_STATE_NORMAL;
    g->rect = g->restore_rect;
    progman95_focus_group(pm, group_id);
    return true;
}

bool progman95_maximize_group(Progman95Manager *pm, uint32_t group_id) {
    Progman95Group *g = pm95_find_group(pm, group_id);
    if (!g) return false;
    if (g->state == PROGMAN95_STATE_NORMAL) {
        g->restore_rect = g->rect;
    }
    g->state = PROGMAN95_STATE_MAXIMIZED;
    g->rect = pm->mdi_client;
    progman95_focus_group(pm, group_id);
    return true;
}

size_t progman95_cascade_groups(Progman95Manager *pm) {
    size_t placed = 0;
    int32_t base_w = pm95_max((pm->mdi_client.w * 2) / 3, PROGMAN95_MIN_GROUP_W);
    int32_t base_h = pm95_max((pm->mdi_client.h * 2) / 3, PROGMAN95_MIN_GROUP_H);
    for (size_t i = 0; i < pm->group_count; ++i) {
        Progman95Group *g = &pm->groups[i];
        if (g->state == PROGMAN95_STATE_MINIMIZED) continue;
        int32_t off = (int32_t)placed * PROGMAN95_CASCADE_STEP;
        g->state = PROGMAN95_STATE_NORMAL;
        g->rect.x = pm->mdi_client.x + off;
        g->rect.y = pm->mdi_client.y + off;
        g->rect.w = pm95_min(base_w, pm95_max(pm->mdi_client.w - off, PROGMAN95_MIN_GROUP_W));
        g->rect.h = pm95_min(base_h, pm95_max(pm->mdi_client.h - off, PROGMAN95_MIN_GROUP_H));
        g->restore_rect = g->rect;
        pm->next_z_order += 1;
        g->z_order = pm->next_z_order;
        pm->active_group_id = g->id;
        placed += 1;
    }
    return placed;
}

size_t progman95_tile_groups(Progman95Manager *pm, bool horizontal) {
    size_t open_idx[PROGMAN95_MAX_GROUPS];
    size_t n = 0;
    for (size_t i = 0; i < pm->group_count; ++i) {
        if (pm->groups[i].state != PROGMAN95_STATE_MINIMIZED) {
            open_idx[n++] = i;
        }
    }
    if (n == 0) return 0;
    for (size_t k = 0; k < n; ++k) {
        Progman95Group *g = &pm->groups[open_idx[k]];
        g->state = PROGMAN95_STATE_NORMAL;
        if (horizontal) {
            int32_t row_h = pm->mdi_client.h / (int32_t)n;
            int32_t y = pm->mdi_client.y + (int32_t)k * row_h;
            int32_t h = (k + 1 == n) ? (pm->mdi_client.y + pm->mdi_client.h - y) : row_h;
            g->rect = (Progman95Rect){ pm->mdi_client.x, y, pm->mdi_client.w, pm95_max(h, PROGMAN95_MIN_GROUP_H) };
        } else {
            int32_t col_w = pm->mdi_client.w / (int32_t)n;
            int32_t x = pm->mdi_client.x + (int32_t)k * col_w;
            int32_t w = (k + 1 == n) ? (pm->mdi_client.x + pm->mdi_client.w - x) : col_w;
            g->rect = (Progman95Rect){ x, pm->mdi_client.y, pm95_max(w, PROGMAN95_MIN_GROUP_W), pm->mdi_client.h };
        }
        g->restore_rect = g->rect;
    }
    return n;
}
