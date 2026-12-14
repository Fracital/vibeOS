/*
 * mspaint.exe (Windows XP / NT 5.1) - Reference Implementation (C11)
 * PE Image: mspaint.exe (343040 bytes, x86, entry RVA 0x34BBF)
 *
 * Self-contained C11 reference covering:
 * - Authentic NT 5.1 Win32 WM_COMMAND, tool (IDMB_*), dialog (IDD_*), and control (IDC_*) IDs
 * - Authentic 28-color Windows XP Paint default palette (ARGB32 0xAARRGGBB)
 * - Exact 4-connected scanline flood-fill algorithm (CFloodTool / ExtFloodFill)
 * - Integer Bresenham line with 1-5 px widths and 45-degree Shift constraint
 * - Integer midpoint ellipse (two-region 64-bit decision) with outline/both/solid fill modes
 * - Rectangle and rounded rectangle with quarter-ellipse corner arcs and scanline fill
 * - Deterministic airbrush spray (3 radii) and eraser / right-drag color eraser (4 sizes)
 * - Pencil, 12-shape brush, and eyedropper tools
 * - Selection lift, move, transparent/opaque composite, cut, copy, paste, clear, select all
 * - 3-level Windows XP undo/redo ring, flip/rotate/invert transforms, and WndProc dispatch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* -------------------------------------------------------------------------
 * PE Metadata & Window Classes
 * ------------------------------------------------------------------------- */

#define MSPAINT_PE_FILE_NAME        "mspaint.exe"
#define MSPAINT_PE_IMAGE_BYTES      343040U
#define MSPAINT_PE_ENTRY_RVA        0x34BBFU
#define MSPAINT_WND_CLASS           "MSPaintApp"
#define MSPAINT_CANVAS_CLASS        "AfxFrameOrView42u"

/* -------------------------------------------------------------------------
 * Win32 Message, Mouse Flag, and Virtual Key Constants
 * ------------------------------------------------------------------------- */

#define WM_PAINT                    0x000FU
#define WM_ERASEBKGND               0x0014U
#define WM_KEYDOWN                  0x0100U
#define WM_COMMAND                  0x0111U
#define WM_TIMER                    0x0113U
#define WM_MOUSEMOVE                0x0200U
#define WM_LBUTTONDOWN              0x0201U
#define WM_LBUTTONUP                0x0202U
#define WM_RBUTTONDOWN              0x0204U
#define WM_RBUTTONUP                0x0205U

#define MK_LBUTTON                  0x0001U
#define MK_RBUTTON                  0x0002U
#define MK_SHIFT                    0x0004U
#define MK_CONTROL                  0x0008U

#define VK_ESCAPE                   0x1BU
#define VK_LEFT                     0x25U
#define VK_UP                       0x26U
#define VK_RIGHT                    0x27U
#define VK_DOWN                     0x28U
#define VK_DELETE                   0x2EU
#define VK_ADD                      0x6BU
#define VK_SUBTRACT                 0x6DU

#define MSPAINT_TIMER_AIRBRUSH      1U

/* -------------------------------------------------------------------------
 * Authentic mspaint.exe (NT 5.1) WM_COMMAND Identifiers
 * ------------------------------------------------------------------------- */

#define ID_FILE_NEW                 57600U
#define ID_FILE_OPEN                57601U
#define ID_FILE_SAVE                57603U
#define ID_FILE_SAVE_AS             57604U
#define ID_FILE_PAGE_SETUP          57605U
#define ID_FILE_PRINT               57607U
#define ID_FILE_PRINT_PREVIEW       57609U
#define ID_APP_ABOUT                57664U
#define ID_APP_EXIT                 57665U
#define ID_HELP_TOPICS              57670U

#define ID_EDIT_CLEAR               57632U
#define ID_EDIT_COPY                57634U
#define ID_EDIT_CUT                 57635U
#define ID_EDIT_PASTE               57637U
#define ID_EDIT_SELECT_ALL          57642U
#define ID_EDIT_UNDO                57643U
#define ID_EDIT_REDO                57644U

#define ID_VIEW_STATUSBAR           59393U
#define ID_VIEW_TOOLBOX             59415U
#define ID_VIEW_COLORBOX            59416U
#define ID_VIEW_ZOOM_100            37670U
#define ID_VIEW_ZOOM_400            37671U
#define ID_VIEW_ZOOM_CUSTOM         37672U
#define ID_VIEW_BITMAP              37673U
#define ID_VIEW_THUMBNAIL           37676U
#define ID_VIEW_GRID                37677U
#define ID_VIEW_TEXT_TOOLBAR        37678U

#define ID_IMAGE_FLIP_ROTATE        37680U
#define ID_IMAGE_STRETCH_SKEW       37681U
#define ID_IMAGE_INVERT_COLORS      37682U
#define ID_IMAGE_ATTRIBUTES         37683U
#define ID_IMAGE_CLEAR              37684U

#define IDM_ZOOM_OUT                6810U
#define IDM_ZOOM_IN                 6811U
#define IDM_TGLOPAQUE               6868U
#define IDM_EDITCOLORS              6869U

/* Authentic mspaint.exe tool selection command IDs (RT_STRING 620..643) */
#define IDMB_PICKTOOL               620U
#define IDMB_PICKRGNTOOL            621U
#define IDMB_TEXTTOOL               622U
#define IDMB_FILLTOOL               623U
#define IDMB_LINETOOL               624U
#define IDMB_AIRBTOOL               627U
#define IDMB_CURVETOOL              628U
#define IDMB_POLYTOOL               632U
#define IDMB_RNDRECTTOOL            634U
#define IDMB_PENCILTOOL             636U
#define IDMB_ERASERTOOL             637U
#define IDMB_ZOOMTOOL               638U
#define IDMB_EDROPPTOOL             639U
#define IDMB_BRUSHTOOL              640U
#define IDMB_RECTTOOL               641U
#define IDMB_ELLIPSETOOL            643U

/* Dialog resource IDs */
#define IDD_TEXT_TOOLBAR            37U
#define IDD_ATTRIBUTES              105U
#define IDD_CUSTOM_ZOOM             108U
#define IDD_FLIP_ROTATE             112U
#define IDD_STRETCH_SKEW            113U
#define IDD_COLOR_TABLE             132U
#define IDD_PAGE_SETUP              133U
#define IDD_GRID_SETTINGS           4001U

/* Dialog control IDs */
#define IDC_ATTR_WIDTH              264U
#define IDC_ATTR_HEIGHT             266U
#define IDC_ATTR_INCHES             1028U
#define IDC_ATTR_CM                 1029U
#define IDC_ATTR_PIXELS             1030U
#define IDC_ATTR_BW                 1079U
#define IDC_ATTR_COLORS             1080U

#define IDC_ZOOM_CURRENT            1081U
#define IDC_ZOOM_100                1082U
#define IDC_ZOOM_200                1083U
#define IDC_ZOOM_400                1084U
#define IDC_ZOOM_600                1085U
#define IDC_ZOOM_800                1086U

#define IDC_FLIP_HORZ               1087U
#define IDC_FLIP_VERT               1088U
#define IDC_ROTATE_BY_ANGLE         1089U
#define IDC_ROTATE_90               1090U
#define IDC_ROTATE_180              1091U
#define IDC_ROTATE_270              1092U

#define IDC_STRETCH_HORZ            1019U
#define IDC_STRETCH_VERT            1020U
#define IDC_SKEW_HORZ               1021U
#define IDC_SKEW_VERT               1022U

#define IDC_GRID_TILE               727U
#define IDC_GRID_PIXEL              728U

/* -------------------------------------------------------------------------
 * Engine Limits, Fill Modes, Brush/Airbrush/Eraser Constants
 * ------------------------------------------------------------------------- */

#define MSPAINT_MAX_UNDO            3U
#define MSPAINT_PALETTE_COUNT       28U
#define MSPAINT_DEFAULT_WIDTH       640U
#define MSPAINT_DEFAULT_HEIGHT      480U
#define MSPAINT_MAX_DIM             4096U

#define MSPAINT_FILL_OUTLINE        0U
#define MSPAINT_FILL_BOTH           1U
#define MSPAINT_FILL_SOLID          2U

#define MSPAINT_AIRBRUSH_SMALL      4
#define MSPAINT_AIRBRUSH_MEDIUM     8
#define MSPAINT_AIRBRUSH_LARGE      12

#define MSPAINT_ERASER_4            4
#define MSPAINT_ERASER_6            6
#define MSPAINT_ERASER_8            8
#define MSPAINT_ERASER_10           10

#define MSPAINT_BRUSH_CIRCLE_LG     0U
#define MSPAINT_BRUSH_CIRCLE_MD     1U
#define MSPAINT_BRUSH_CIRCLE_SM     2U
#define MSPAINT_BRUSH_SQUARE_LG     3U
#define MSPAINT_BRUSH_SQUARE_MD     4U
#define MSPAINT_BRUSH_SQUARE_SM     5U
#define MSPAINT_BRUSH_FSLASH_LG     6U
#define MSPAINT_BRUSH_FSLASH_MD     7U
#define MSPAINT_BRUSH_FSLASH_SM     8U
#define MSPAINT_BRUSH_BSLASH_LG     9U
#define MSPAINT_BRUSH_BSLASH_MD     10U
#define MSPAINT_BRUSH_BSLASH_SM     11U

#define MSPAINT_COLOR_BLACK         0xFF000000U
#define MSPAINT_COLOR_WHITE         0xFFFFFFFFU

/* Authentic 28-color Windows XP mspaint.exe default palette (top 14, bottom 14) */
static const uint32_t MSPAINT_XP_PALETTE[MSPAINT_PALETTE_COUNT] = {
    /* Top row (14 colors) */
    0xFF000000U, 0xFF808080U, 0xFF800000U, 0xFF808000U,
    0xFF008000U, 0xFF008080U, 0xFF000080U, 0xFF800080U,
    0xFF808040U, 0xFF004040U, 0xFF0080FFU, 0xFF004080U,
    0xFF4000FFU, 0xFF804000U,
    /* Bottom row (14 colors) */
    0xFFFFFFFFU, 0xFFC0C0C0U, 0xFFFF0000U, 0xFFFFFF00U,
    0xFF00FF00U, 0xFF00FFFFU, 0xFF0000FFU, 0xFFFF00FFU,
    0xFFFFFF80U, 0xFF00FF80U, 0xFF80FFFFU, 0xFF8080FFU,
    0xFFFF0080U, 0xFFFF8040U
};

/* -------------------------------------------------------------------------
 * Core Data Structures
 * ------------------------------------------------------------------------- */

typedef struct {
    int32_t x;
    int32_t y;
} MspaintPoint;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} MspaintRect;

typedef struct {
    uint32_t width;
    uint32_t height;
    uint32_t *pixels;
} MspaintBitmap;

typedef struct {
    bool active;
    bool lifted;
    int32_t x;
    int32_t y;
    MspaintBitmap buffer;
} MspaintSelection;

typedef struct {
    MspaintBitmap frames[MSPAINT_MAX_UNDO];
    uint32_t count;
} MspaintHistory;

typedef struct {
    MspaintBitmap canvas;
    MspaintSelection selection;
    MspaintBitmap clipboard;
    MspaintHistory undo_stack;
    MspaintHistory redo_stack;

    uint32_t active_tool;
    uint32_t fg_color;
    uint32_t bg_color;
    uint32_t palette[MSPAINT_PALETTE_COUNT];

    uint32_t line_width;      /* 1..5 */
    uint32_t shape_fill_mode; /* MSPAINT_FILL_* */
    int32_t airbrush_radius;  /* 4, 8, or 12 */
    int32_t eraser_size;      /* 4, 6, 8, or 10 */
    uint32_t brush_style;     /* 0..11 */
    uint32_t zoom_percent;    /* 100, 200, 400, 600, 800 */

    bool opaque_mode;         /* true = opaque selection, false = bg_color transparent */
    bool show_toolbox;
    bool show_colorbox;
    bool show_statusbar;
    bool show_grid;
    bool dirty;

    /* Interactive drag state */
    bool dragging;
    bool drag_right_button;
    int32_t drag_start_x;
    int32_t drag_start_y;
    int32_t drag_last_x;
    int32_t drag_last_y;
    int32_t sel_drag_off_x;
    int32_t sel_drag_off_y;
    bool dragging_selection;

    /* Deterministic PRNG state for airbrush */
    uint32_t rng_state;
} MspaintState;

/* -------------------------------------------------------------------------
 * Utility Helpers
 * ------------------------------------------------------------------------- */

static int32_t mspaint_abs_i32(int32_t v) {
    return (v < 0) ? -v : v;
}

static int32_t mspaint_min_i32(int32_t a, int32_t b) {
    return (a < b) ? a : b;
}

static int32_t mspaint_max_i32(int32_t a, int32_t b) {
    return (a > b) ? a : b;
}

/* Linear congruential generator matching MSVC rand() recurrence */
uint32_t mspaint_prng_next(uint32_t *state) {
    *state = (*state) * 1103515245U + 12345U;
    return ((*state) >> 16) & 0x7FFFU;
}

/* -------------------------------------------------------------------------
 * Bitmap Lifecycle & Pixel Access
 * ------------------------------------------------------------------------- */

bool mspaint_bitmap_init(MspaintBitmap *bmp, uint32_t w, uint32_t h, uint32_t fill_color) {
    if (!bmp || w == 0 || h == 0 || w > MSPAINT_MAX_DIM || h > MSPAINT_MAX_DIM) {
        return false;
    }
    size_t count = (size_t)w * (size_t)h;
    uint32_t *buf = (uint32_t *)malloc(count * sizeof(uint32_t));
    if (!buf) {
        return false;
    }
    for (size_t i = 0; i < count; ++i) {
        buf[i] = fill_color;
    }
    bmp->width = w;
    bmp->height = h;
    bmp->pixels = buf;
    return true;
}

void mspaint_bitmap_free(MspaintBitmap *bmp) {
    if (!bmp) {
        return;
    }
    free(bmp->pixels);
    bmp->pixels = NULL;
    bmp->width = 0;
    bmp->height = 0;
}

bool mspaint_bitmap_clone(const MspaintBitmap *src, MspaintBitmap *dst) {
    if (!src || !dst || !src->pixels || src->width == 0 || src->height == 0) {
        return false;
    }
    size_t count = (size_t)src->width * (size_t)src->height;
    uint32_t *buf = (uint32_t *)malloc(count * sizeof(uint32_t));
    if (!buf) {
        return false;
    }
    memcpy(buf, src->pixels, count * sizeof(uint32_t));
    mspaint_bitmap_free(dst);
    dst->width = src->width;
    dst->height = src->height;
    dst->pixels = buf;
    return true;
}

static inline bool mspaint_in_bounds(const MspaintBitmap *bmp, int32_t x, int32_t y) {
    return bmp && bmp->pixels && x >= 0 && y >= 0 &&
           (uint32_t)x < bmp->width && (uint32_t)y < bmp->height;
}

uint32_t mspaint_get_pixel(const MspaintBitmap *bmp, int32_t x, int32_t y) {
    if (!mspaint_in_bounds(bmp, x, y)) {
        return 0U;
    }
    return bmp->pixels[(size_t)y * (size_t)bmp->width + (size_t)x];
}

void mspaint_set_pixel(MspaintBitmap *bmp, int32_t x, int32_t y, uint32_t color) {
    if (!mspaint_in_bounds(bmp, x, y)) {
        return;
    }
    bmp->pixels[(size_t)y * (size_t)bmp->width + (size_t)x] = color;
}

void mspaint_draw_hline(MspaintBitmap *bmp, int32_t x0, int32_t x1, int32_t y, uint32_t color) {
    if (!bmp || !bmp->pixels || y < 0 || (uint32_t)y >= bmp->height) {
        return;
    }
    if (x0 > x1) {
        int32_t tmp = x0;
        x0 = x1;
        x1 = tmp;
    }
    if (x1 < 0 || (uint32_t)x0 >= bmp->width) {
        return;
    }
    if (x0 < 0) {
        x0 = 0;
    }
    if ((uint32_t)x1 >= bmp->width) {
        x1 = (int32_t)bmp->width - 1;
    }
    uint32_t *row = bmp->pixels + (size_t)y * (size_t)bmp->width;
    for (int32_t x = x0; x <= x1; ++x) {
        row[x] = color;
    }
}

void mspaint_fill_rect_raw(MspaintBitmap *bmp, int32_t x0, int32_t y0, int32_t x1, int32_t y1, uint32_t color) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t left = mspaint_min_i32(x0, x1);
    int32_t right = mspaint_max_i32(x0, x1);
    int32_t top = mspaint_min_i32(y0, y1);
    int32_t bottom = mspaint_max_i32(y0, y1);
    for (int32_t y = top; y <= bottom; ++y) {
        mspaint_draw_hline(bmp, left, right, y, color);
    }
}

/* -------------------------------------------------------------------------
 * 1. Exact 4-Connected Scanline Flood Fill (CFloodTool / ExtFloodFill)
 * ------------------------------------------------------------------------- */

typedef struct {
    int32_t x_left;
    int32_t x_right;
    int32_t y;
    int32_t dy;
} MspaintFloodSpan;

typedef struct {
    MspaintFloodSpan *items;
    size_t len;
    size_t cap;
} MspaintFloodStack;

static bool mspaint_flood_push(MspaintFloodStack *st, int32_t xl, int32_t xr, int32_t y, int32_t dy) {
    if (st->len == st->cap) {
        size_t new_cap = (st->cap == 0) ? 256U : st->cap * 2U;
        MspaintFloodSpan *next = (MspaintFloodSpan *)realloc(st->items, new_cap * sizeof(MspaintFloodSpan));
        if (!next) {
            return false;
        }
        st->items = next;
        st->cap = new_cap;
    }
    st->items[st->len].x_left = xl;
    st->items[st->len].x_right = xr;
    st->items[st->len].y = y;
    st->items[st->len].dy = dy;
    st->len += 1U;
    return true;
}

/*
 * Scanline span flood-fill matching Windows GDI ExtFloodFill(FLOODFILLSURFACE).
 * Scans horizontal spans of target_color, replaces with fill_color, and queues
 * adjacent spans above and below without revisiting already-filled segments.
 * Returns the exact number of pixels recolored.
 */
uint32_t mspaint_flood_fill(MspaintBitmap *bmp, int32_t seed_x, int32_t seed_y, uint32_t fill_color) {
    if (!mspaint_in_bounds(bmp, seed_x, seed_y)) {
        return 0U;
    }
    uint32_t target_color = mspaint_get_pixel(bmp, seed_x, seed_y);
    if (target_color == fill_color) {
        return 0U;
    }

    int32_t w = (int32_t)bmp->width;
    int32_t h = (int32_t)bmp->height;
    uint32_t filled = 0U;

    MspaintFloodStack stack;
    stack.items = NULL;
    stack.len = 0U;
    stack.cap = 0U;

    /* Seed initial horizontal scan in both vertical directions */
    if (!mspaint_flood_push(&stack, seed_x, seed_x, seed_y, 1)) {
        return 0U;
    }
    if (seed_y > 0) {
        if (!mspaint_flood_push(&stack, seed_x, seed_x, seed_y - 1, -1)) {
            free(stack.items);
            return 0U;
        }
    }

    while (stack.len > 0U) {
        stack.len -= 1U;
        MspaintFloodSpan sp = stack.items[stack.len];
        int32_t y = sp.y;
        if (y < 0 || y >= h) {
            continue;
        }
        uint32_t *row = bmp->pixels + (size_t)y * (size_t)bmp->width;
        int32_t x = sp.x_left;

        /* Extend left from sp.x_left if the starting pixel matches target_color */
        if (row[x] == target_color) {
            while (x > 0 && row[x - 1] == target_color) {
                x -= 1;
            }
            if (x < sp.x_left) {
                int32_t rev_y = y - sp.dy;
                if (rev_y >= 0 && rev_y < h) {
                    (void)mspaint_flood_push(&stack, x, sp.x_left - 1, rev_y, -sp.dy);
                }
            }
        }

        int32_t cur_x1 = sp.x_left;
        while (cur_x1 <= sp.x_right) {
            while (cur_x1 < w && row[cur_x1] == target_color) {
                row[cur_x1] = fill_color;
                filled += 1U;
                cur_x1 += 1;
            }
            /* Also fill the leftward extension before sp.x_left on the first segment */
            if (x < sp.x_left) {
                for (int32_t lx = x; lx < sp.x_left; ++lx) {
                    if (row[lx] == target_color) {
                        row[lx] = fill_color;
                        filled += 1U;
                    }
                }
            }

            if (cur_x1 > x) {
                int32_t next_y = y + sp.dy;
                if (next_y >= 0 && next_y < h) {
                    (void)mspaint_flood_push(&stack, x, cur_x1 - 1, next_y, sp.dy);
                }
                if (cur_x1 - 1 > sp.x_right) {
                    int32_t rev_y = y - sp.dy;
                    if (rev_y >= 0 && rev_y < h) {
                        (void)mspaint_flood_push(&stack, sp.x_right + 1, cur_x1 - 1, rev_y, -sp.dy);
                    }
                }
            }

            cur_x1 += 1;
            while (cur_x1 <= sp.x_right && row[cur_x1] != target_color) {
                cur_x1 += 1;
            }
            x = cur_x1;
        }
    }

    free(stack.items);
    return filled;
}

/* -------------------------------------------------------------------------
 * 2. Integer Bresenham Line & 45-Degree Shift Constraint
 * ------------------------------------------------------------------------- */

static void mspaint_stamp_square(MspaintBitmap *bmp, int32_t cx, int32_t cy, int32_t size, uint32_t color) {
    if (size <= 1) {
        mspaint_set_pixel(bmp, cx, cy, color);
        return;
    }
    int32_t half = size / 2;
    int32_t x0 = cx - half;
    int32_t y0 = cy - half;
    mspaint_fill_rect_raw(bmp, x0, y0, x0 + size - 1, y0 + size - 1, color);
}

static void mspaint_stamp_disc(MspaintBitmap *bmp, int32_t cx, int32_t cy, int32_t diameter, uint32_t color) {
    if (diameter <= 1) {
        mspaint_set_pixel(bmp, cx, cy, color);
        return;
    }
    if (diameter == 2) {
        mspaint_fill_rect_raw(bmp, cx, cy, cx + 1, cy + 1, color);
        return;
    }
    int32_t r = diameter / 2;
    int32_t r2 = r * r;
    for (int32_t dy = -r; dy <= r; ++dy) {
        for (int32_t dx = -r; dx <= r; ++dx) {
            if (dx * dx + dy * dy <= r2) {
                mspaint_set_pixel(bmp, cx + dx, cy + dy, color);
            }
        }
    }
}

MspaintPoint mspaint_constrain_line_45deg(int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
    int32_t dx = x1 - x0;
    int32_t dy = y1 - y0;
    int32_t adx = mspaint_abs_i32(dx);
    int32_t ady = mspaint_abs_i32(dy);
    MspaintPoint out;

    /* tan(22.5 deg) ~= 0.4142 ~= 5 / 12 */
    if (ady * 12 < adx * 5) {
        out.x = x1;
        out.y = y0;
    } else if (adx * 12 < ady * 5) {
        out.x = x0;
        out.y = y1;
    } else {
        int32_t d = mspaint_max_i32(adx, ady);
        out.x = x0 + ((dx < 0) ? -d : d);
        out.y = y0 + ((dy < 0) ? -d : d);
    }
    return out;
}

void mspaint_draw_line(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    uint32_t color,
    uint32_t width
) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t w = (width < 1U) ? 1 : (int32_t)width;
    int32_t dx = mspaint_abs_i32(x1 - x0);
    int32_t dy = -mspaint_abs_i32(y1 - y0);
    int32_t sx = (x0 < x1) ? 1 : -1;
    int32_t sy = (y0 < y1) ? 1 : -1;
    int32_t err = dx + dy;

    for (;;) {
        mspaint_stamp_disc(bmp, x0, y0, w, color);
        if (x0 == x1 && y0 == y1) {
            break;
        }
        int32_t e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y0 += sy;
        }
    }
}

/* -------------------------------------------------------------------------
 * 3. Integer Midpoint Ellipse (Outline, Both, and Solid Modes)
 * ------------------------------------------------------------------------- */

static void mspaint_ellipse_plot_4(
    MspaintBitmap *bmp,
    int32_t cx,
    int32_t cy,
    int32_t dx,
    int32_t dy,
    int32_t x_odd,
    int32_t y_odd,
    uint32_t color,
    int32_t stroke_w
) {
    int32_t rx = cx + dx + x_odd;
    int32_t lx = cx - dx;
    int32_t by = cy + dy + y_odd;
    int32_t ty = cy - dy;

    mspaint_stamp_disc(bmp, rx, by, stroke_w, color);
    mspaint_stamp_disc(bmp, lx, by, stroke_w, color);
    mspaint_stamp_disc(bmp, rx, ty, stroke_w, color);
    mspaint_stamp_disc(bmp, lx, ty, stroke_w, color);
}

void mspaint_draw_ellipse(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    uint32_t fg_color,
    uint32_t bg_color,
    uint32_t fill_mode,
    uint32_t stroke_width
) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t left = mspaint_min_i32(x0, x1);
    int32_t right = mspaint_max_i32(x0, x1);
    int32_t top = mspaint_min_i32(y0, y1);
    int32_t bottom = mspaint_max_i32(y0, y1);

    int32_t bw = right - left;
    int32_t bh = bottom - top;
    int32_t sw = (stroke_width < 1U) ? 1 : (int32_t)stroke_width;

    if (bw == 0 && bh == 0) {
        mspaint_set_pixel(bmp, left, top, fg_color);
        return;
    }
    if (bw == 0 || bh == 0) {
        mspaint_draw_line(bmp, left, top, right, bottom, fg_color, (uint32_t)sw);
        return;
    }

    int32_t rx = bw / 2;
    int32_t ry = bh / 2;
    int32_t x_odd = bw & 1;
    int32_t y_odd = bh & 1;
    int32_t cx = left + rx;
    int32_t cy = top + ry;

    int64_t rx2 = (int64_t)rx * (int64_t)rx;
    int64_t ry2 = (int64_t)ry * (int64_t)ry;
    int64_t two_rx2 = 2 * rx2;
    int64_t two_ry2 = 2 * ry2;

    /* Pass 1: Interior scanline fill for BOTH (bg_color) or SOLID (fg_color) */
    if (fill_mode == MSPAINT_FILL_BOTH || fill_mode == MSPAINT_FILL_SOLID) {
        uint32_t interior_color = (fill_mode == MSPAINT_FILL_SOLID) ? fg_color : bg_color;
        int32_t x = 0;
        int32_t y = ry;
        int64_t px = 0;
        int64_t py = two_rx2 * (int64_t)y;

        /* Region 1 */
        int64_t d1 = ry2 - (rx2 * (int64_t)ry) + (rx2 / 4);
        while (px < py) {
            mspaint_draw_hline(bmp, cx - x, cx + x + x_odd, cy - y, interior_color);
            mspaint_draw_hline(bmp, cx - x, cx + x + x_odd, cy + y + y_odd, interior_color);
            x += 1;
            px += two_ry2;
            if (d1 < 0) {
                d1 += ry2 + px;
            } else {
                y -= 1;
                py -= two_rx2;
                d1 += ry2 + px - py;
            }
        }

        /* Region 2 */
        int64_t d2 = (ry2 * ((int64_t)(2 * x + 1) * (int64_t)(2 * x + 1))) / 4
                   + rx2 * ((int64_t)(y - 1) * (int64_t)(y - 1))
                   - rx2 * ry2;
        while (y >= 0) {
            mspaint_draw_hline(bmp, cx - x, cx + x + x_odd, cy - y, interior_color);
            mspaint_draw_hline(bmp, cx - x, cx + x + x_odd, cy + y + y_odd, interior_color);
            y -= 1;
            py -= two_rx2;
            if (d2 > 0) {
                d2 += rx2 - py;
            } else {
                x += 1;
                px += two_ry2;
                d2 += rx2 - py + px;
            }
        }
    }

    /* Pass 2: Outline for OUTLINE or BOTH modes */
    if (fill_mode == MSPAINT_FILL_OUTLINE || fill_mode == MSPAINT_FILL_BOTH) {
        int32_t x = 0;
        int32_t y = ry;
        int64_t px = 0;
        int64_t py = two_rx2 * (int64_t)y;

        int64_t d1 = ry2 - (rx2 * (int64_t)ry) + (rx2 / 4);
        while (px < py) {
            mspaint_ellipse_plot_4(bmp, cx, cy, x, y, x_odd, y_odd, fg_color, sw);
            x += 1;
            px += two_ry2;
            if (d1 < 0) {
                d1 += ry2 + px;
            } else {
                y -= 1;
                py -= two_rx2;
                d1 += ry2 + px - py;
            }
        }

        int64_t d2 = (ry2 * ((int64_t)(2 * x + 1) * (int64_t)(2 * x + 1))) / 4
                   + rx2 * ((int64_t)(y - 1) * (int64_t)(y - 1))
                   - rx2 * ry2;
        while (y >= 0) {
            mspaint_ellipse_plot_4(bmp, cx, cy, x, y, x_odd, y_odd, fg_color, sw);
            y -= 1;
            py -= two_rx2;
            if (d2 > 0) {
                d2 += rx2 - py;
            } else {
                x += 1;
                px += two_ry2;
                d2 += rx2 - py + px;
            }
        }
    }
}

/* -------------------------------------------------------------------------
 * 4. Rectangle & Rounded Rectangle (IDMB_RECTTOOL / IDMB_RNDRECTTOOL)
 * ------------------------------------------------------------------------- */

void mspaint_draw_rect(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    uint32_t fg_color,
    uint32_t bg_color,
    uint32_t fill_mode,
    uint32_t stroke_width
) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t left = mspaint_min_i32(x0, x1);
    int32_t right = mspaint_max_i32(x0, x1);
    int32_t top = mspaint_min_i32(y0, y1);
    int32_t bottom = mspaint_max_i32(y0, y1);
    int32_t sw = (stroke_width < 1U) ? 1 : (int32_t)stroke_width;

    if (fill_mode == MSPAINT_FILL_SOLID) {
        mspaint_fill_rect_raw(bmp, left, top, right, bottom, fg_color);
        return;
    }
    if (fill_mode == MSPAINT_FILL_BOTH) {
        mspaint_fill_rect_raw(bmp, left, top, right, bottom, bg_color);
    }

    /* Draw 4 borders inward by sw pixels */
    for (int32_t i = 0; i < sw; ++i) {
        if (top + i <= bottom - i) {
            mspaint_draw_hline(bmp, left, right, top + i, fg_color);
            mspaint_draw_hline(bmp, left, right, bottom - i, fg_color);
        }
        if (left + i <= right - i) {
            for (int32_t y = top; y <= bottom; ++y) {
                mspaint_set_pixel(bmp, left + i, y, fg_color);
                mspaint_set_pixel(bmp, right - i, y, fg_color);
            }
        }
    }
}

void mspaint_draw_round_rect(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    int32_t corner_rx,
    int32_t corner_ry,
    uint32_t fg_color,
    uint32_t bg_color,
    uint32_t fill_mode,
    uint32_t stroke_width
) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t left = mspaint_min_i32(x0, x1);
    int32_t right = mspaint_max_i32(x0, x1);
    int32_t top = mspaint_min_i32(y0, y1);
    int32_t bottom = mspaint_max_i32(y0, y1);
    int32_t bw = right - left;
    int32_t bh = bottom - top;
    int32_t sw = (stroke_width < 1U) ? 1 : (int32_t)stroke_width;

    /* Default XP Paint corner radius when 0 is passed: min(w, h) / 4, capped at 16 */
    if (corner_rx <= 0 || corner_ry <= 0) {
        int32_t auto_r = mspaint_min_i32(bw, bh) / 4;
        if (auto_r > 16) {
            auto_r = 16;
        }
        corner_rx = auto_r;
        corner_ry = auto_r;
    }
    int32_t rx = mspaint_min_i32(corner_rx, bw / 2);
    int32_t ry = mspaint_min_i32(corner_ry, bh / 2);

    if (rx <= 0 || ry <= 0) {
        mspaint_draw_rect(bmp, left, top, right, bottom, fg_color, bg_color, fill_mode, stroke_width);
        return;
    }

    int32_t cx_l = left + rx;
    int32_t cx_r = right - rx;
    int32_t cy_t = top + ry;
    int32_t cy_b = bottom - ry;

    int64_t rx2 = (int64_t)rx * (int64_t)rx;
    int64_t ry2 = (int64_t)ry * (int64_t)ry;
    int64_t two_rx2 = 2 * rx2;
    int64_t two_ry2 = 2 * ry2;

    /* Pass 1: Interior fill for BOTH or SOLID */
    if (fill_mode == MSPAINT_FILL_BOTH || fill_mode == MSPAINT_FILL_SOLID) {
        uint32_t interior_color = (fill_mode == MSPAINT_FILL_SOLID) ? fg_color : bg_color;
        /* Center rectangular band */
        mspaint_fill_rect_raw(bmp, left, cy_t, right, cy_b, interior_color);

        /* Top and bottom rounded caps via midpoint quarter-ellipse */
        int32_t x = 0;
        int32_t y = ry;
        int64_t px = 0;
        int64_t py = two_rx2 * (int64_t)y;
        int64_t d1 = ry2 - (rx2 * (int64_t)ry) + (rx2 / 4);
        while (px < py) {
            mspaint_draw_hline(bmp, cx_l - x, cx_r + x, cy_t - y, interior_color);
            mspaint_draw_hline(bmp, cx_l - x, cx_r + x, cy_b + y, interior_color);
            x += 1;
            px += two_ry2;
            if (d1 < 0) {
                d1 += ry2 + px;
            } else {
                y -= 1;
                py -= two_rx2;
                d1 += ry2 + px - py;
            }
        }
        int64_t d2 = (ry2 * ((int64_t)(2 * x + 1) * (int64_t)(2 * x + 1))) / 4
                   + rx2 * ((int64_t)(y - 1) * (int64_t)(y - 1))
                   - rx2 * ry2;
        while (y >= 0) {
            mspaint_draw_hline(bmp, cx_l - x, cx_r + x, cy_t - y, interior_color);
            mspaint_draw_hline(bmp, cx_l - x, cx_r + x, cy_b + y, interior_color);
            y -= 1;
            py -= two_rx2;
            if (d2 > 0) {
                d2 += rx2 - py;
            } else {
                x += 1;
                px += two_ry2;
                d2 += rx2 - py + px;
            }
        }
    }

    /* Pass 2: Outline for OUTLINE or BOTH */
    if (fill_mode == MSPAINT_FILL_OUTLINE || fill_mode == MSPAINT_FILL_BOTH) {
        /* 4 straight edge segments */
        mspaint_draw_line(bmp, cx_l, top, cx_r, top, fg_color, (uint32_t)sw);
        mspaint_draw_line(bmp, cx_l, bottom, cx_r, bottom, fg_color, (uint32_t)sw);
        mspaint_draw_line(bmp, left, cy_t, left, cy_b, fg_color, (uint32_t)sw);
        mspaint_draw_line(bmp, right, cy_t, right, cy_b, fg_color, (uint32_t)sw);

        /* 4 quarter-ellipse corner arcs */
        int32_t x = 0;
        int32_t y = ry;
        int64_t px = 0;
        int64_t py = two_rx2 * (int64_t)y;
        int64_t d1 = ry2 - (rx2 * (int64_t)ry) + (rx2 / 4);
        while (px < py) {
            mspaint_stamp_disc(bmp, cx_l - x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_l - x, cy_b + y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_b + y, sw, fg_color);
            x += 1;
            px += two_ry2;
            if (d1 < 0) {
                d1 += ry2 + px;
            } else {
                y -= 1;
                py -= two_rx2;
                d1 += ry2 + px - py;
            }
        }
        int64_t d2 = (ry2 * ((int64_t)(2 * x + 1) * (int64_t)(2 * x + 1))) / 4
                   + rx2 * ((int64_t)(y - 1) * (int64_t)(y - 1))
                   - rx2 * ry2;
        while (y >= 0) {
            mspaint_stamp_disc(bmp, cx_l - x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_t - y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_l - x, cy_b + y, sw, fg_color);
            mspaint_stamp_disc(bmp, cx_r + x, cy_b + y, sw, fg_color);
            y -= 1;
            py -= two_rx2;
            if (d2 > 0) {
                d2 += rx2 - py;
            } else {
                x += 1;
                px += two_ry2;
                d2 += rx2 - py + px;
            }
        }
    }
}

/* -------------------------------------------------------------------------
 * 5. Airbrush, Eraser (Normal & Color Eraser), Pencil, Brush, Eyedropper
 * ------------------------------------------------------------------------- */

uint32_t mspaint_airbrush_spray(
    MspaintBitmap *bmp,
    int32_t cx,
    int32_t cy,
    int32_t radius,
    uint32_t color,
    uint32_t drops,
    uint32_t *rng_state
) {
    if (!bmp || !bmp->pixels || !rng_state || radius <= 0) {
        return 0U;
    }
    int32_t span = 2 * radius + 1;
    int32_t r2 = radius * radius;
    uint32_t plotted = 0U;

    for (uint32_t i = 0; i < drops; ++i) {
        int32_t dx = (int32_t)(mspaint_prng_next(rng_state) % (uint32_t)span) - radius;
        int32_t dy = (int32_t)(mspaint_prng_next(rng_state) % (uint32_t)span) - radius;
        if (dx * dx + dy * dy <= r2) {
            int32_t px = cx + dx;
            int32_t py = cy + dy;
            if (mspaint_in_bounds(bmp, px, py)) {
                mspaint_set_pixel(bmp, px, py, color);
                plotted += 1U;
            }
        }
    }
    return plotted;
}

static void mspaint_eraser_stamp(
    MspaintBitmap *bmp,
    int32_t cx,
    int32_t cy,
    int32_t size,
    uint32_t fg_color,
    uint32_t bg_color,
    bool color_eraser
) {
    int32_t half = size / 2;
    int32_t x0 = cx - half;
    int32_t y0 = cy - half;
    int32_t x1 = x0 + size - 1;
    int32_t y1 = y0 + size - 1;

    for (int32_t y = y0; y <= y1; ++y) {
        for (int32_t x = x0; x <= x1; ++x) {
            if (!mspaint_in_bounds(bmp, x, y)) {
                continue;
            }
            if (!color_eraser || mspaint_get_pixel(bmp, x, y) == fg_color) {
                mspaint_set_pixel(bmp, x, y, bg_color);
            }
        }
    }
}

void mspaint_eraser_stroke(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    int32_t size,
    uint32_t fg_color,
    uint32_t bg_color,
    bool color_eraser
) {
    if (!bmp || !bmp->pixels || size <= 0) {
        return;
    }
    int32_t dx = mspaint_abs_i32(x1 - x0);
    int32_t dy = -mspaint_abs_i32(y1 - y0);
    int32_t sx = (x0 < x1) ? 1 : -1;
    int32_t sy = (y0 < y1) ? 1 : -1;
    int32_t err = dx + dy;

    for (;;) {
        mspaint_eraser_stamp(bmp, x0, y0, size, fg_color, bg_color, color_eraser);
        if (x0 == x1 && y0 == y1) {
            break;
        }
        int32_t e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y0 += sy;
        }
    }
}

static void mspaint_brush_stamp(MspaintBitmap *bmp, int32_t cx, int32_t cy, uint32_t style, uint32_t color) {
    switch (style) {
    case MSPAINT_BRUSH_CIRCLE_LG:
        mspaint_stamp_disc(bmp, cx, cy, 7, color);
        break;
    case MSPAINT_BRUSH_CIRCLE_MD:
        mspaint_stamp_disc(bmp, cx, cy, 5, color);
        break;
    case MSPAINT_BRUSH_CIRCLE_SM:
        mspaint_stamp_disc(bmp, cx, cy, 3, color);
        break;
    case MSPAINT_BRUSH_SQUARE_LG:
        mspaint_stamp_square(bmp, cx, cy, 8, color);
        break;
    case MSPAINT_BRUSH_SQUARE_MD:
        mspaint_stamp_square(bmp, cx, cy, 5, color);
        break;
    case MSPAINT_BRUSH_SQUARE_SM:
        mspaint_stamp_square(bmp, cx, cy, 2, color);
        break;
    case MSPAINT_BRUSH_FSLASH_LG:
        mspaint_draw_line(bmp, cx - 3, cy + 3, cx + 3, cy - 3, color, 1U);
        break;
    case MSPAINT_BRUSH_FSLASH_MD:
        mspaint_draw_line(bmp, cx - 2, cy + 2, cx + 2, cy - 2, color, 1U);
        break;
    case MSPAINT_BRUSH_FSLASH_SM:
        mspaint_draw_line(bmp, cx - 1, cy + 1, cx + 1, cy - 1, color, 1U);
        break;
    case MSPAINT_BRUSH_BSLASH_LG:
        mspaint_draw_line(bmp, cx - 3, cy - 3, cx + 3, cy + 3, color, 1U);
        break;
    case MSPAINT_BRUSH_BSLASH_MD:
        mspaint_draw_line(bmp, cx - 2, cy - 2, cx + 2, cy + 2, color, 1U);
        break;
    case MSPAINT_BRUSH_BSLASH_SM:
    default:
        mspaint_draw_line(bmp, cx - 1, cy - 1, cx + 1, cy + 1, color, 1U);
        break;
    }
}

void mspaint_brush_stroke(
    MspaintBitmap *bmp,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1,
    uint32_t style,
    uint32_t color
) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    int32_t dx = mspaint_abs_i32(x1 - x0);
    int32_t dy = -mspaint_abs_i32(y1 - y0);
    int32_t sx = (x0 < x1) ? 1 : -1;
    int32_t sy = (y0 < y1) ? 1 : -1;
    int32_t err = dx + dy;

    for (;;) {
        mspaint_brush_stamp(bmp, x0, y0, style, color);
        if (x0 == x1 && y0 == y1) {
            break;
        }
        int32_t e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y0 += sy;
        }
    }
}

/* -------------------------------------------------------------------------
 * 6. 3-Level Windows XP Undo / Redo History
 * ------------------------------------------------------------------------- */

static void mspaint_history_clear(MspaintHistory *hist) {
    for (uint32_t i = 0; i < hist->count; ++i) {
        mspaint_bitmap_free(&hist->frames[i]);
    }
    hist->count = 0U;
}

static bool mspaint_history_push(MspaintHistory *hist, const MspaintBitmap *bmp) {
    if (hist->count == MSPAINT_MAX_UNDO) {
        mspaint_bitmap_free(&hist->frames[0]);
        for (uint32_t i = 1; i < MSPAINT_MAX_UNDO; ++i) {
            hist->frames[i - 1] = hist->frames[i];
        }
        hist->frames[MSPAINT_MAX_UNDO - 1].pixels = NULL;
        hist->frames[MSPAINT_MAX_UNDO - 1].width = 0U;
        hist->frames[MSPAINT_MAX_UNDO - 1].height = 0U;
        hist->count = MSPAINT_MAX_UNDO - 1U;
    }
    MspaintBitmap copy = {0, 0, NULL};
    if (!mspaint_bitmap_clone(bmp, &copy)) {
        return false;
    }
    hist->frames[hist->count] = copy;
    hist->count += 1U;
    return true;
}

void mspaint_push_undo(MspaintState *st) {
    if (!st) {
        return;
    }
    mspaint_history_clear(&st->redo_stack);
    (void)mspaint_history_push(&st->undo_stack, &st->canvas);
}

bool mspaint_undo(MspaintState *st) {
    if (!st || st->undo_stack.count == 0U) {
        return false;
    }
    /* Dismiss active selection without committing on undo */
    mspaint_bitmap_free(&st->selection.buffer);
    st->selection.active = false;
    st->selection.lifted = false;

    (void)mspaint_history_push(&st->redo_stack, &st->canvas);
    st->undo_stack.count -= 1U;
    MspaintBitmap restored = st->undo_stack.frames[st->undo_stack.count];
    st->undo_stack.frames[st->undo_stack.count].pixels = NULL;
    st->undo_stack.frames[st->undo_stack.count].width = 0U;
    st->undo_stack.frames[st->undo_stack.count].height = 0U;

    mspaint_bitmap_free(&st->canvas);
    st->canvas = restored;
    st->dirty = true;
    return true;
}

bool mspaint_redo(MspaintState *st) {
    if (!st || st->redo_stack.count == 0U) {
        return false;
    }
    mspaint_bitmap_free(&st->selection.buffer);
    st->selection.active = false;
    st->selection.lifted = false;

    (void)mspaint_history_push(&st->undo_stack, &st->canvas);
    st->redo_stack.count -= 1U;
    MspaintBitmap restored = st->redo_stack.frames[st->redo_stack.count];
    st->redo_stack.frames[st->redo_stack.count].pixels = NULL;
    st->redo_stack.frames[st->redo_stack.count].width = 0U;
    st->redo_stack.frames[st->redo_stack.count].height = 0U;

    mspaint_bitmap_free(&st->canvas);
    st->canvas = restored;
    st->dirty = true;
    return true;
}

/* -------------------------------------------------------------------------
 * 7. Selection Lift, Move, Transparent/Opaque Composite, Cut, Copy, Paste
 * ------------------------------------------------------------------------- */

void mspaint_selection_commit(MspaintState *st) {
    if (!st || !st->selection.active) {
        return;
    }
    if (st->selection.lifted && st->selection.buffer.pixels) {
        uint32_t sw = st->selection.buffer.width;
        uint32_t sh = st->selection.buffer.height;
        for (uint32_t sy = 0; sy < sh; ++sy) {
            for (uint32_t sx = 0; sx < sw; ++sx) {
                uint32_t px = st->selection.buffer.pixels[(size_t)sy * (size_t)sw + (size_t)sx];
                if (!st->opaque_mode && px == st->bg_color) {
                    continue;
                }
                mspaint_set_pixel(&st->canvas, st->selection.x + (int32_t)sx, st->selection.y + (int32_t)sy, px);
            }
        }
        st->dirty = true;
    }
    mspaint_bitmap_free(&st->selection.buffer);
    st->selection.active = false;
    st->selection.lifted = false;
}

bool mspaint_selection_begin(MspaintState *st, int32_t x0, int32_t y0, int32_t x1, int32_t y1) {
    if (!st || !st->canvas.pixels) {
        return false;
    }
    mspaint_selection_commit(st);

    int32_t left = mspaint_max_i32(0, mspaint_min_i32(x0, x1));
    int32_t top = mspaint_max_i32(0, mspaint_min_i32(y0, y1));
    int32_t right = mspaint_min_i32((int32_t)st->canvas.width - 1, mspaint_max_i32(x0, x1));
    int32_t bottom = mspaint_min_i32((int32_t)st->canvas.height - 1, mspaint_max_i32(y0, y1));
    if (right < left || bottom < top) {
        return false;
    }

    uint32_t sw = (uint32_t)(right - left + 1);
    uint32_t sh = (uint32_t)(bottom - top + 1);
    if (!mspaint_bitmap_init(&st->selection.buffer, sw, sh, st->bg_color)) {
        return false;
    }
    for (uint32_t sy = 0; sy < sh; ++sy) {
        for (uint32_t sx = 0; sx < sw; ++sx) {
            uint32_t px = mspaint_get_pixel(&st->canvas, left + (int32_t)sx, top + (int32_t)sy);
            st->selection.buffer.pixels[(size_t)sy * (size_t)sw + (size_t)sx] = px;
        }
    }
    st->selection.active = true;
    st->selection.lifted = false;
    st->selection.x = left;
    st->selection.y = top;
    return true;
}

void mspaint_selection_lift(MspaintState *st) {
    if (!st || !st->selection.active || st->selection.lifted) {
        return;
    }
    mspaint_push_undo(st);
    int32_t x0 = st->selection.x;
    int32_t y0 = st->selection.y;
    int32_t x1 = x0 + (int32_t)st->selection.buffer.width - 1;
    int32_t y1 = y0 + (int32_t)st->selection.buffer.height - 1;
    mspaint_fill_rect_raw(&st->canvas, x0, y0, x1, y1, st->bg_color);
    st->selection.lifted = true;
    st->dirty = true;
}

void mspaint_selection_move(MspaintState *st, int32_t new_x, int32_t new_y) {
    if (!st || !st->selection.active) {
        return;
    }
    if (!st->selection.lifted) {
        mspaint_selection_lift(st);
    }
    st->selection.x = new_x;
    st->selection.y = new_y;
}

bool mspaint_edit_copy(MspaintState *st) {
    if (!st) {
        return false;
    }
    if (st->selection.active && st->selection.buffer.pixels) {
        return mspaint_bitmap_clone(&st->selection.buffer, &st->clipboard);
    }
    return mspaint_bitmap_clone(&st->canvas, &st->clipboard);
}

bool mspaint_edit_cut(MspaintState *st) {
    if (!st || !st->selection.active || !st->selection.buffer.pixels) {
        return false;
    }
    if (!mspaint_bitmap_clone(&st->selection.buffer, &st->clipboard)) {
        return false;
    }
    if (!st->selection.lifted) {
        mspaint_push_undo(st);
        int32_t x0 = st->selection.x;
        int32_t y0 = st->selection.y;
        int32_t x1 = x0 + (int32_t)st->selection.buffer.width - 1;
        int32_t y1 = y0 + (int32_t)st->selection.buffer.height - 1;
        mspaint_fill_rect_raw(&st->canvas, x0, y0, x1, y1, st->bg_color);
    }
    mspaint_bitmap_free(&st->selection.buffer);
    st->selection.active = false;
    st->selection.lifted = false;
    st->dirty = true;
    return true;
}

bool mspaint_edit_clear(MspaintState *st) {
    if (!st || !st->selection.active) {
        return false;
    }
    if (!st->selection.lifted) {
        mspaint_push_undo(st);
        int32_t x0 = st->selection.x;
        int32_t y0 = st->selection.y;
        int32_t x1 = x0 + (int32_t)st->selection.buffer.width - 1;
        int32_t y1 = y0 + (int32_t)st->selection.buffer.height - 1;
        mspaint_fill_rect_raw(&st->canvas, x0, y0, x1, y1, st->bg_color);
    }
    mspaint_bitmap_free(&st->selection.buffer);
    st->selection.active = false;
    st->selection.lifted = false;
    st->dirty = true;
    return true;
}

static bool mspaint_canvas_expand(MspaintState *st, uint32_t min_w, uint32_t min_h) {
    uint32_t new_w = (min_w > st->canvas.width) ? min_w : st->canvas.width;
    uint32_t new_h = (min_h > st->canvas.height) ? min_h : st->canvas.height;
    if (new_w == st->canvas.width && new_h == st->canvas.height) {
        return true;
    }
    MspaintBitmap grown = {0, 0, NULL};
    if (!mspaint_bitmap_init(&grown, new_w, new_h, st->bg_color)) {
        return false;
    }
    for (uint32_t y = 0; y < st->canvas.height; ++y) {
        memcpy(
            grown.pixels + (size_t)y * (size_t)new_w,
            st->canvas.pixels + (size_t)y * (size_t)st->canvas.width,
            (size_t)st->canvas.width * sizeof(uint32_t)
        );
    }
    mspaint_bitmap_free(&st->canvas);
    st->canvas = grown;
    return true;
}

bool mspaint_edit_paste(MspaintState *st) {
    if (!st || !st->clipboard.pixels || st->clipboard.width == 0U || st->clipboard.height == 0U) {
        return false;
    }
    mspaint_selection_commit(st);
    mspaint_push_undo(st);

    if (!mspaint_canvas_expand(st, st->clipboard.width, st->clipboard.height)) {
        return false;
    }
    if (!mspaint_bitmap_clone(&st->clipboard, &st->selection.buffer)) {
        return false;
    }
    st->selection.active = true;
    st->selection.lifted = true;
    st->selection.x = 0;
    st->selection.y = 0;
    st->active_tool = IDMB_PICKTOOL;
    st->dirty = true;
    return true;
}

bool mspaint_edit_select_all(MspaintState *st) {
    if (!st || !st->canvas.pixels) {
        return false;
    }
    st->active_tool = IDMB_PICKTOOL;
    return mspaint_selection_begin(
        st,
        0,
        0,
        (int32_t)st->canvas.width - 1,
        (int32_t)st->canvas.height - 1
    );
}

/* -------------------------------------------------------------------------
 * 8. Image Operations (Invert, Clear, Flip, Rotate 90 CW)
 * ------------------------------------------------------------------------- */

void mspaint_invert_colors(MspaintState *st) {
    if (!st) {
        return;
    }
    if (st->selection.active && st->selection.buffer.pixels) {
        if (!st->selection.lifted) {
            mspaint_selection_lift(st);
        }
        size_t n = (size_t)st->selection.buffer.width * (size_t)st->selection.buffer.height;
        for (size_t i = 0; i < n; ++i) {
            st->selection.buffer.pixels[i] ^= 0x00FFFFFFU;
        }
    } else if (st->canvas.pixels) {
        mspaint_push_undo(st);
        size_t n = (size_t)st->canvas.width * (size_t)st->canvas.height;
        for (size_t i = 0; i < n; ++i) {
            st->canvas.pixels[i] ^= 0x00FFFFFFU;
        }
    }
    st->dirty = true;
}

void mspaint_flip_horizontal(MspaintBitmap *bmp) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    for (uint32_t y = 0; y < bmp->height; ++y) {
        uint32_t *row = bmp->pixels + (size_t)y * (size_t)bmp->width;
        for (uint32_t x = 0; x < bmp->width / 2U; ++x) {
            uint32_t opp = bmp->width - 1U - x;
            uint32_t tmp = row[x];
            row[x] = row[opp];
            row[opp] = tmp;
        }
    }
}

void mspaint_flip_vertical(MspaintBitmap *bmp) {
    if (!bmp || !bmp->pixels) {
        return;
    }
    for (uint32_t y = 0; y < bmp->height / 2U; ++y) {
        uint32_t opp = bmp->height - 1U - y;
        uint32_t *r0 = bmp->pixels + (size_t)y * (size_t)bmp->width;
        uint32_t *r1 = bmp->pixels + (size_t)opp * (size_t)bmp->width;
        for (uint32_t x = 0; x < bmp->width; ++x) {
            uint32_t tmp = r0[x];
            r0[x] = r1[x];
            r1[x] = tmp;
        }
    }
}

bool mspaint_rotate_90_cw(MspaintBitmap *bmp) {
    if (!bmp || !bmp->pixels || bmp->width == 0U || bmp->height == 0U) {
        return false;
    }
    MspaintBitmap rot = {0, 0, NULL};
    if (!mspaint_bitmap_init(&rot, bmp->height, bmp->width, 0U)) {
        return false;
    }
    for (uint32_t y = 0; y < bmp->height; ++y) {
        for (uint32_t x = 0; x < bmp->width; ++x) {
            uint32_t dst_x = bmp->height - 1U - y;
            uint32_t dst_y = x;
            rot.pixels[(size_t)dst_y * (size_t)rot.width + (size_t)dst_x] =
                bmp->pixels[(size_t)y * (size_t)bmp->width + (size_t)x];
        }
    }
    mspaint_bitmap_free(bmp);
    *bmp = rot;
    return true;
}

/* -------------------------------------------------------------------------
 * 9. State Lifecycle & Win32 WndProc Dispatch
 * ------------------------------------------------------------------------- */

bool mspaint_state_init(MspaintState *st, uint32_t width, uint32_t height) {
    if (!st) {
        return false;
    }
    memset(st, 0, sizeof(*st));
    if (!mspaint_bitmap_init(&st->canvas, width, height, MSPAINT_COLOR_WHITE)) {
        return false;
    }
    memcpy(st->palette, MSPAINT_XP_PALETTE, sizeof(st->palette));
    st->active_tool = IDMB_PENCILTOOL;
    st->fg_color = MSPAINT_COLOR_BLACK;
    st->bg_color = MSPAINT_COLOR_WHITE;
    st->line_width = 1U;
    st->shape_fill_mode = MSPAINT_FILL_OUTLINE;
    st->airbrush_radius = MSPAINT_AIRBRUSH_SMALL;
    st->eraser_size = MSPAINT_ERASER_8;
    st->brush_style = MSPAINT_BRUSH_CIRCLE_MD;
    st->zoom_percent = 100U;
    st->opaque_mode = true;
    st->show_toolbox = true;
    st->show_colorbox = true;
    st->show_statusbar = true;
    st->show_grid = false;
    st->dirty = false;
    st->rng_state = 0x12345678U;
    return true;
}

void mspaint_state_free(MspaintState *st) {
    if (!st) {
        return;
    }
    mspaint_bitmap_free(&st->canvas);
    mspaint_bitmap_free(&st->selection.buffer);
    mspaint_bitmap_free(&st->clipboard);
    mspaint_history_clear(&st->undo_stack);
    mspaint_history_clear(&st->redo_stack);
}

static bool mspaint_point_in_selection(const MspaintState *st, int32_t x, int32_t y) {
    if (!st->selection.active) {
        return false;
    }
    return x >= st->selection.x &&
           y >= st->selection.y &&
           x < st->selection.x + (int32_t)st->selection.buffer.width &&
           y < st->selection.y + (int32_t)st->selection.buffer.height;
}

static int32_t mspaint_unpack_x(uint32_t lparam) {
    return (int32_t)(int16_t)(lparam & 0xFFFFU);
}

static int32_t mspaint_unpack_y(uint32_t lparam) {
    return (int32_t)(int16_t)((lparam >> 16) & 0xFFFFU);
}

int32_t mspaint_wndproc(MspaintState *st, uint32_t msg, uint32_t wparam, uint32_t lparam) {
    if (!st) {
        return 0;
    }

    switch (msg) {
    case WM_COMMAND: {
        uint32_t cmd = wparam & 0xFFFFU;
        switch (cmd) {
        case IDMB_PICKTOOL:
        case IDMB_PICKRGNTOOL:
        case IDMB_TEXTTOOL:
        case IDMB_FILLTOOL:
        case IDMB_LINETOOL:
        case IDMB_AIRBTOOL:
        case IDMB_CURVETOOL:
        case IDMB_POLYTOOL:
        case IDMB_RNDRECTTOOL:
        case IDMB_PENCILTOOL:
        case IDMB_ERASERTOOL:
        case IDMB_ZOOMTOOL:
        case IDMB_EDROPPTOOL:
        case IDMB_BRUSHTOOL:
        case IDMB_RECTTOOL:
        case IDMB_ELLIPSETOOL:
            if (cmd != IDMB_PICKTOOL && cmd != IDMB_PICKRGNTOOL) {
                mspaint_selection_commit(st);
            }
            st->active_tool = cmd;
            return 1;

        case ID_EDIT_UNDO:
            return mspaint_undo(st) ? 1 : 0;
        case ID_EDIT_REDO:
            return mspaint_redo(st) ? 1 : 0;
        case ID_EDIT_COPY:
            return mspaint_edit_copy(st) ? 1 : 0;
        case ID_EDIT_CUT:
            return mspaint_edit_cut(st) ? 1 : 0;
        case ID_EDIT_PASTE:
            return mspaint_edit_paste(st) ? 1 : 0;
        case ID_EDIT_CLEAR:
            return mspaint_edit_clear(st) ? 1 : 0;
        case ID_EDIT_SELECT_ALL:
            return mspaint_edit_select_all(st) ? 1 : 0;

        case ID_IMAGE_INVERT_COLORS:
            mspaint_invert_colors(st);
            return 1;
        case ID_IMAGE_CLEAR:
            mspaint_selection_commit(st);
            mspaint_push_undo(st);
            mspaint_fill_rect_raw(
                &st->canvas,
                0,
                0,
                (int32_t)st->canvas.width - 1,
                (int32_t)st->canvas.height - 1,
                st->bg_color
            );
            st->dirty = true;
            return 1;

        case IDM_TGLOPAQUE:
            st->opaque_mode = !st->opaque_mode;
            return 1;
        case ID_VIEW_ZOOM_100:
            st->zoom_percent = 100U;
            return 1;
        case ID_VIEW_ZOOM_400:
            st->zoom_percent = 400U;
            return 1;
        case IDM_ZOOM_IN:
            if (st->zoom_percent == 100U) st->zoom_percent = 200U;
            else if (st->zoom_percent == 200U) st->zoom_percent = 400U;
            else if (st->zoom_percent == 400U) st->zoom_percent = 600U;
            else if (st->zoom_percent == 600U) st->zoom_percent = 800U;
            return 1;
        case IDM_ZOOM_OUT:
            if (st->zoom_percent == 800U) st->zoom_percent = 600U;
            else if (st->zoom_percent == 600U) st->zoom_percent = 400U;
            else if (st->zoom_percent == 400U) st->zoom_percent = 200U;
            else if (st->zoom_percent == 200U) st->zoom_percent = 100U;
            return 1;
        case ID_VIEW_TOOLBOX:
            st->show_toolbox = !st->show_toolbox;
            return 1;
        case ID_VIEW_COLORBOX:
            st->show_colorbox = !st->show_colorbox;
            return 1;
        case ID_VIEW_STATUSBAR:
            st->show_statusbar = !st->show_statusbar;
            return 1;
        case ID_VIEW_GRID:
            st->show_grid = !st->show_grid;
            return 1;
        default:
            return 0;
        }
    }

    case WM_LBUTTONDOWN:
    case WM_RBUTTONDOWN: {
        bool right_btn = (msg == WM_RBUTTONDOWN);
        int32_t x = mspaint_unpack_x(lparam);
        int32_t y = mspaint_unpack_y(lparam);
        uint32_t draw_color = right_btn ? st->bg_color : st->fg_color;

        if (st->active_tool == IDMB_EDROPPTOOL) {
            if (mspaint_in_bounds(&st->canvas, x, y)) {
                uint32_t picked = mspaint_get_pixel(&st->canvas, x, y);
                if (right_btn) st->bg_color = picked;
                else st->fg_color = picked;
            }
            return 1;
        }

        if (st->active_tool == IDMB_FILLTOOL) {
            mspaint_push_undo(st);
            if (mspaint_flood_fill(&st->canvas, x, y, draw_color) > 0U) {
                st->dirty = true;
            }
            return 1;
        }

        if (st->active_tool == IDMB_PICKTOOL && !right_btn) {
            if (mspaint_point_in_selection(st, x, y)) {
                st->dragging = true;
                st->dragging_selection = true;
                st->sel_drag_off_x = x - st->selection.x;
                st->sel_drag_off_y = y - st->selection.y;
                mspaint_selection_lift(st);
                return 1;
            }
            mspaint_selection_commit(st);
            st->dragging = true;
            st->dragging_selection = false;
            st->drag_start_x = x;
            st->drag_start_y = y;
            st->drag_last_x = x;
            st->drag_last_y = y;
            return 1;
        }

        st->dragging = true;
        st->drag_right_button = right_btn;
        st->dragging_selection = false;
        st->drag_start_x = x;
        st->drag_start_y = y;
        st->drag_last_x = x;
        st->drag_last_y = y;

        if (st->active_tool == IDMB_PENCILTOOL) {
            mspaint_push_undo(st);
            mspaint_set_pixel(&st->canvas, x, y, draw_color);
            st->dirty = true;
        } else if (st->active_tool == IDMB_BRUSHTOOL) {
            mspaint_push_undo(st);
            mspaint_brush_stroke(&st->canvas, x, y, x, y, st->brush_style, draw_color);
            st->dirty = true;
        } else if (st->active_tool == IDMB_ERASERTOOL) {
            mspaint_push_undo(st);
            mspaint_eraser_stroke(
                &st->canvas, x, y, x, y, st->eraser_size, st->fg_color, st->bg_color, right_btn
            );
            st->dirty = true;
        } else if (st->active_tool == IDMB_AIRBTOOL) {
            mspaint_push_undo(st);
            (void)mspaint_airbrush_spray(
                &st->canvas, x, y, st->airbrush_radius, draw_color, 12U, &st->rng_state
            );
            st->dirty = true;
        }
        return 1;
    }

    case WM_MOUSEMOVE: {
        if (!st->dragging) {
            return 0;
        }
        int32_t x = mspaint_unpack_x(lparam);
        int32_t y = mspaint_unpack_y(lparam);
        uint32_t draw_color = st->drag_right_button ? st->bg_color : st->fg_color;

        if (st->active_tool == IDMB_PICKTOOL && st->dragging_selection) {
            mspaint_selection_move(st, x - st->sel_drag_off_x, y - st->sel_drag_off_y);
        } else if (st->active_tool == IDMB_PENCILTOOL) {
            mspaint_draw_line(&st->canvas, st->drag_last_x, st->drag_last_y, x, y, draw_color, 1U);
            st->dirty = true;
        } else if (st->active_tool == IDMB_BRUSHTOOL) {
            mspaint_brush_stroke(&st->canvas, st->drag_last_x, st->drag_last_y, x, y, st->brush_style, draw_color);
            st->dirty = true;
        } else if (st->active_tool == IDMB_ERASERTOOL) {
            mspaint_eraser_stroke(
                &st->canvas,
                st->drag_last_x,
                st->drag_last_y,
                x,
                y,
                st->eraser_size,
                st->fg_color,
                st->bg_color,
                st->drag_right_button
            );
            st->dirty = true;
        } else if (st->active_tool == IDMB_AIRBTOOL) {
            (void)mspaint_airbrush_spray(
                &st->canvas, x, y, st->airbrush_radius, draw_color, 12U, &st->rng_state
            );
            st->dirty = true;
        }
        st->drag_last_x = x;
        st->drag_last_y = y;
        return 1;
    }

    case WM_LBUTTONUP:
    case WM_RBUTTONUP: {
        if (!st->dragging) {
            return 0;
        }
        int32_t x = mspaint_unpack_x(lparam);
        int32_t y = mspaint_unpack_y(lparam);
        bool shift = (wparam & MK_SHIFT) != 0U;
        uint32_t primary = st->drag_right_button ? st->bg_color : st->fg_color;
        uint32_t secondary = st->drag_right_button ? st->fg_color : st->bg_color;

        if (st->active_tool == IDMB_PICKTOOL) {
            if (!st->dragging_selection) {
                (void)mspaint_selection_begin(st, st->drag_start_x, st->drag_start_y, x, y);
            }
        } else if (st->active_tool == IDMB_LINETOOL) {
            mspaint_push_undo(st);
            if (shift) {
                MspaintPoint pt = mspaint_constrain_line_45deg(st->drag_start_x, st->drag_start_y, x, y);
                x = pt.x;
                y = pt.y;
            }
            mspaint_draw_line(&st->canvas, st->drag_start_x, st->drag_start_y, x, y, primary, st->line_width);
            st->dirty = true;
        } else if (st->active_tool == IDMB_RECTTOOL) {
            mspaint_push_undo(st);
            if (shift) {
                int32_t d = mspaint_max_i32(mspaint_abs_i32(x - st->drag_start_x), mspaint_abs_i32(y - st->drag_start_y));
                x = st->drag_start_x + ((x < st->drag_start_x) ? -d : d);
                y = st->drag_start_y + ((y < st->drag_start_y) ? -d : d);
            }
            mspaint_draw_rect(
                &st->canvas, st->drag_start_x, st->drag_start_y, x, y,
                primary, secondary, st->shape_fill_mode, st->line_width
            );
            st->dirty = true;
        } else if (st->active_tool == IDMB_RNDRECTTOOL) {
            mspaint_push_undo(st);
            if (shift) {
                int32_t d = mspaint_max_i32(mspaint_abs_i32(x - st->drag_start_x), mspaint_abs_i32(y - st->drag_start_y));
                x = st->drag_start_x + ((x < st->drag_start_x) ? -d : d);
                y = st->drag_start_y + ((y < st->drag_start_y) ? -d : d);
            }
            mspaint_draw_round_rect(
                &st->canvas, st->drag_start_x, st->drag_start_y, x, y,
                0, 0, primary, secondary, st->shape_fill_mode, st->line_width
            );
            st->dirty = true;
        } else if (st->active_tool == IDMB_ELLIPSETOOL) {
            mspaint_push_undo(st);
            if (shift) {
                int32_t d = mspaint_max_i32(mspaint_abs_i32(x - st->drag_start_x), mspaint_abs_i32(y - st->drag_start_y));
                x = st->drag_start_x + ((x < st->drag_start_x) ? -d : d);
                y = st->drag_start_y + ((y < st->drag_start_y) ? -d : d);
            }
            mspaint_draw_ellipse(
                &st->canvas, st->drag_start_x, st->drag_start_y, x, y,
                primary, secondary, st->shape_fill_mode, st->line_width
            );
            st->dirty = true;
        }

        st->dragging = false;
        st->dragging_selection = false;
        return 1;
    }

    case WM_TIMER: {
        if (wparam == MSPAINT_TIMER_AIRBRUSH && st->dragging && st->active_tool == IDMB_AIRBTOOL) {
            uint32_t draw_color = st->drag_right_button ? st->bg_color : st->fg_color;
            (void)mspaint_airbrush_spray(
                &st->canvas,
                st->drag_last_x,
                st->drag_last_y,
                st->airbrush_radius,
                draw_color,
                12U,
                &st->rng_state
            );
            st->dirty = true;
            return 1;
        }
        return 0;
    }

    case WM_KEYDOWN: {
        switch (wparam) {
        case VK_DELETE:
            return mspaint_edit_clear(st) ? 1 : 0;
        case VK_ESCAPE:
            if (st->selection.active) {
                mspaint_selection_commit(st);
                return 1;
            }
            st->dragging = false;
            return 1;
        case VK_LEFT:
            if (st->selection.active) {
                mspaint_selection_move(st, st->selection.x - 1, st->selection.y);
                return 1;
            }
            return 0;
        case VK_RIGHT:
            if (st->selection.active) {
                mspaint_selection_move(st, st->selection.x + 1, st->selection.y);
                return 1;
            }
            return 0;
        case VK_UP:
            if (st->selection.active) {
                mspaint_selection_move(st, st->selection.x, st->selection.y - 1);
                return 1;
            }
            return 0;
        case VK_DOWN:
            if (st->selection.active) {
                mspaint_selection_move(st, st->selection.x, st->selection.y + 1);
                return 1;
            }
            return 0;
        default:
            return 0;
        }
    }

    default:
        return 0;
    }
}
