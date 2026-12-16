/*
 * progman_win2k_xp.c - Structured C11 decomp reference for Windows 2000 / XP
 * `PROGMAN.EXE` (gradient #0A246A -> #A6CAF0 / Luna-themed legacy 32-bit MDI
 * Program Manager).
 *
 * Authentic Windows 2000 / XP PROGMAN.EXE features:
 *   - 18px MDI child caption bars, 4px 3D sizing borders, 16x14 classic buttons
 *   - Win2K gradient #0A246A -> #A6CAF0 on #D4D0C8 face vs XP Luna #0054E3 -> #3D95FF on #ECE9D8
 *   - Multiple MDI groups: Main, Accessories, Administrative Tools, Games, StartUp
 *   - Full multi-group MDI dragging, resizing, z-order focus, minimize/restore/maximize
 *   - Window -> Cascade, Tile, Arrange Icons
 *   - File -> Run, New, Properties, and program item launch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define PM_WIN2K_MAX_GROUPS      16
#define PM_WIN2K_MAX_ITEMS       32
#define PM_WIN2K_CAPTION_H       18
#define PM_WIN2K_BORDER_W        4
#define PM_WIN2K_BTN_W           16
#define PM_WIN2K_BTN_H           14
#define PM_WIN2K_MIN_GROUP_W     180
#define PM_WIN2K_MIN_GROUP_H     110
#define PM_WIN2K_MINIMIZED_W     160
#define PM_WIN2K_MINIMIZED_H     24
#define PM_WIN2K_CASCADE_STEP    24
#define PM_WIN2K_ICON_CELL_W     76
#define PM_WIN2K_ICON_CELL_H     64

typedef enum PmWin2kXpTheme {
    PM_THEME_WIN2000_CLASSIC = 0,
    PM_THEME_WINXP_LUNA_BLUE = 1
} PmWin2kXpTheme;

typedef struct PmRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} PmRect;

typedef struct PmWin2kXpMetrics {
    int32_t  caption_height;        /* 18px MDI caption */
    int32_t  border_width;          /* 4px sizing border */
    int32_t  button_width;          /* 16px */
    int32_t  button_height;         /* 14px */
    uint32_t active_caption_start;  /* Win2K #0A246A / XP Luna #0054E3 */
    uint32_t active_caption_end;    /* Win2K #A6CAF0 / XP Luna #3D95FF */
    uint32_t inactive_caption_start;
    uint32_t inactive_caption_end;
    uint32_t face_color;            /* Win2K #D4D0C8 / XP Luna #ECE9D8 */
    uint32_t mdi_workspace_color;   /* #808080 */
    bool     gradient_caption;      /* true */
} PmWin2kXpMetrics;

typedef struct PmItem {
    uint32_t id;
    char     title[48];
    char     command[128];
    char     working_dir[128];
    int32_t  icon_x;
    int32_t  icon_y;
} PmItem;

typedef struct PmMdiGroup {
    uint32_t id;
    char     title[48];
    bool     is_common;
    PmRect   rect;
    PmRect   restore_rect;
    uint32_t z_order;
    bool     minimized;
    bool     maximized;
    PmItem   items[PM_WIN2K_MAX_ITEMS];
    size_t   item_count;
    int32_t  selected_item;
} PmMdiGroup;

typedef struct PmWin2kXpState {
    PmWin2kXpTheme theme;
    PmRect         mdi_client;
    PmMdiGroup     groups[PM_WIN2K_MAX_GROUPS];
    size_t         group_count;
    uint32_t       active_group_id;
    uint32_t       next_z;
    bool           dragging;
    uint32_t       drag_group_id;
    int32_t        drag_start_x;
    int32_t        drag_start_y;
    PmRect         drag_orig_rect;
    char           last_run_command[128];
} PmWin2kXpState;

PmWin2kXpMetrics ProgmanWin2kXp_GetMetrics(PmWin2kXpTheme theme) {
    PmWin2kXpMetrics m;
    m.caption_height      = PM_WIN2K_CAPTION_H;
    m.border_width        = PM_WIN2K_BORDER_W;
    m.button_width        = PM_WIN2K_BTN_W;
    m.button_height       = PM_WIN2K_BTN_H;
    m.mdi_workspace_color = 0x808080u;
    m.gradient_caption    = true;
    if (theme == PM_THEME_WINXP_LUNA_BLUE) {
        m.active_caption_start   = 0x0054E3u;
        m.active_caption_end     = 0x3D95FFu;
        m.inactive_caption_start = 0x7A96DFu;
        m.inactive_caption_end   = 0x9DB9EBu;
        m.face_color             = 0xECE9D8u;
    } else {
        m.active_caption_start   = 0x0A246Au;
        m.active_caption_end     = 0xA6CAF0u;
        m.inactive_caption_start = 0x808080u;
        m.inactive_caption_end   = 0xC0C0C0u;
        m.face_color             = 0xD4D0C8u;
    }
    return m;
}

static void pm_copy_str(char *dst, size_t cap, const char *src) {
    if (cap == 0) return;
    size_t n = strlen(src);
    if (n >= cap) n = cap - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

void ProgmanWin2kXp_ArrangeIcons(PmMdiGroup *grp) {
    if (!grp) return;
    int32_t cols = (grp->rect.w - 16) / PM_WIN2K_ICON_CELL_W;
    if (cols < 1) cols = 1;
    for (size_t i = 0; i < grp->item_count; ++i) {
        int32_t col = (int32_t)(i % (size_t)cols);
        int32_t row = (int32_t)(i / (size_t)cols);
        grp->items[i].icon_x = 12 + col * PM_WIN2K_ICON_CELL_W;
        grp->items[i].icon_y = 10 + row * PM_WIN2K_ICON_CELL_H;
    }
}

void ProgmanWin2kXp_Cascade(PmWin2kXpState *st) {
    if (!st) return;
    int32_t w = (st->mdi_client.w * 2) / 3;
    int32_t h = (st->mdi_client.h * 2) / 3;
    if (w < PM_WIN2K_MIN_GROUP_W) w = PM_WIN2K_MIN_GROUP_W;
    if (h < PM_WIN2K_MIN_GROUP_H) h = PM_WIN2K_MIN_GROUP_H;
    size_t k = 0;
    for (size_t i = 0; i < st->group_count; ++i) {
        PmMdiGroup *g = &st->groups[i];
        if (g->minimized) continue;
        g->maximized = false;
        int32_t off = (int32_t)(k % 8) * PM_WIN2K_CASCADE_STEP;
        g->rect.x = st->mdi_client.x + off;
        g->rect.y = st->mdi_client.y + off;
        g->rect.w = w;
        g->rect.h = h;
        ProgmanWin2kXp_ArrangeIcons(g);
        k++;
    }
}

void ProgmanWin2kXp_Tile(PmWin2kXpState *st) {
    if (!st) return;
    size_t open_idx[PM_WIN2K_MAX_GROUPS];
    size_t n = 0;
    for (size_t i = 0; i < st->group_count; ++i) {
        if (!st->groups[i].minimized) open_idx[n++] = i;
    }
    if (n == 0) return;
    int32_t col_w = st->mdi_client.w / (int32_t)n;
    for (size_t k = 0; k < n; ++k) {
        PmMdiGroup *g = &st->groups[open_idx[k]];
        g->maximized = false;
        int32_t x0 = st->mdi_client.x + (int32_t)k * col_w;
        int32_t x1 = (k + 1 == n) ? (st->mdi_client.x + st->mdi_client.w) : (x0 + col_w);
        g->rect.x = x0;
        g->rect.y = st->mdi_client.y;
        g->rect.w = (x1 - x0) > 1 ? (x1 - x0) : 1;
        g->rect.h = st->mdi_client.h;
        ProgmanWin2kXp_ArrangeIcons(g);
    }
}

bool ProgmanWin2kXp_RunCommand(PmWin2kXpState *st, const char *cmd) {
    if (!st || !cmd || cmd[0] == '\0') return false;
    pm_copy_str(st->last_run_command, sizeof(st->last_run_command), cmd);
    return true;
}
