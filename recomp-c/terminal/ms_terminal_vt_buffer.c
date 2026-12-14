/*
 * Reference C11 implementation of microsoft/terminal core subsystems:
 *  - VT100 / xterm / Win32-Input StateMachine parser
 *    (modeled on src/terminal/parser/stateMachine.cpp)
 *  - TextBuffer with ring-buffered scrollback, alternate screen, selection,
 *    and soft-wrap reflow on resize
 *    (modeled on src/buffer/out/textBuffer.cpp & src/cascadia/TerminalCore/Terminal.cpp)
 *  - Software Atlas RGBA32 renderer with Windows Terminal Mica tab strip,
 *    monospace cell grid, selection highlight, scrollbar, and cursor overlay
 *    (modeled on src/renderer/atlas/)
 *
 * Compiles cleanly with:
 *   cc -std=c11 -Wall -Wextra -Werror -c recomp-c/terminal/ms_terminal_vt_buffer.c
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Constants & Limits                                                        */
/* ------------------------------------------------------------------------- */

#define MS_TERM_MAX_PARAMS          16u
#define MS_TERM_MAX_INTERMEDIATES   4u
#define MS_TERM_MAX_OSC_LEN         512u
#define MS_TERM_MAX_TITLE_LEN       256u
#define MS_TERM_MAX_CWD_LEN         256u
#define MS_TERM_MAX_URI_LEN         256u
#define MS_TERM_MAX_HYPERLINKS      64u
#define MS_TERM_MAX_TABS            8u
#define MS_TERM_DEFAULT_SCROLLBACK  1024u
#define MS_TERM_TAB_STRIP_HEIGHT    34u
#define MS_TERM_SCROLLBAR_WIDTH     12u

/* Cell attribute bitflags */
#define MS_ATTR_BOLD                (1u << 0)
#define MS_ATTR_DIM                 (1u << 1)
#define MS_ATTR_ITALIC              (1u << 2)
#define MS_ATTR_UNDERLINE           (1u << 3)
#define MS_ATTR_BLINK               (1u << 4)
#define MS_ATTR_INVERSE             (1u << 5)
#define MS_ATTR_INVISIBLE           (1u << 6)
#define MS_ATTR_STRIKETHROUGH       (1u << 7)
#define MS_ATTR_DOUBLE_UNDERLINE    (1u << 8)

/* ------------------------------------------------------------------------- */
/* Enums                                                                     */
/* ------------------------------------------------------------------------- */

typedef enum {
    MS_VT_GROUND = 0,
    MS_VT_ESCAPE,
    MS_VT_ESCAPE_INTERMEDIATE,
    MS_VT_CSI_ENTRY,
    MS_VT_CSI_PARAM,
    MS_VT_CSI_INTERMEDIATE,
    MS_VT_CSI_IGNORE,
    MS_VT_OSC_STRING,
    MS_VT_DCS_ENTRY,
    MS_VT_DCS_PARAM,
    MS_VT_DCS_IGNORE,
    MS_VT_DCS_PASSTHROUGH,
    MS_VT_SOS_PM_APC_STRING
} MsTermParserState;

typedef enum {
    MS_SCHEME_CAMPBELL = 0,
    MS_SCHEME_ONE_HALF_DARK = 1,
    MS_SCHEME_VINTAGE = 2
} MsTermColorSchemeId;

typedef enum {
    MS_CURSOR_BAR = 0,
    MS_CURSOR_VINTAGE = 1,
    MS_CURSOR_UNDERSCORE = 2,
    MS_CURSOR_FILLED_BOX = 3,
    MS_CURSOR_EMPTY_BOX = 4
} MsTermCursorShape;

/* ------------------------------------------------------------------------- */
/* Data Structures                                                           */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint8_t r;
    uint8_t g;
    uint8_t b;
    uint8_t a;
} MsTermRgba;

typedef struct {
    const char *name;
    MsTermRgba foreground;
    MsTermRgba background;
    MsTermRgba cursor_color;
    MsTermRgba selection_bg;
    MsTermRgba palette[16];
} MsTermColorScheme;

typedef struct {
    uint32_t ch;
    uint8_t fg[4];
    uint8_t bg[4];
    uint16_t attrs;
    bool wide_trail;
    uint16_t hyperlink_id;
} MsTermCell;

typedef struct {
    MsTermCell *cells;
    uint16_t cols;
    bool wrapped;
} MsTermRow;

typedef struct {
    int32_t row; /* logical row index from top of scrollback + viewport */
    int32_t col;
} MsTermSelectionAnchor;

typedef struct {
    uint16_t row;
    uint16_t col;
    uint8_t fg[4];
    uint8_t bg[4];
    uint16_t attrs;
    bool origin_mode;
    bool auto_wrap;
    bool wrap_pending;
} MsTermSavedCursor;

typedef struct {
    MsTermRow *rows;
    uint32_t capacity;     /* ring buffer row capacity (scrollback + viewport) */
    uint32_t head;         /* oldest row index in ring */
    uint32_t total_rows;   /* number of valid rows in ring (>= viewport_rows) */
    uint16_t cols;
    uint16_t viewport_rows;
    uint16_t cursor_row;   /* 0-based within viewport */
    uint16_t cursor_col;   /* 0-based within viewport */
    bool wrap_pending;
    uint16_t scroll_top;   /* 0-based inclusive */
    uint16_t scroll_bottom;/* 0-based inclusive */
    uint32_t scroll_offset;/* lines scrolled up into history (0 = bottom) */
    MsTermSavedCursor saved;
} MsTermTextBuffer;

typedef struct {
    MsTermParserState state;
    uint16_t params[MS_TERM_MAX_PARAMS];
    bool param_has_value[MS_TERM_MAX_PARAMS];
    uint8_t param_count;
    uint8_t intermediates[MS_TERM_MAX_INTERMEDIATES];
    uint8_t intermediate_count;
    uint8_t private_marker; /* '?' or '>' or '<' or '=' or 0 */
    char osc_buf[MS_TERM_MAX_OSC_LEN];
    uint16_t osc_len;
    bool osc_esc_seen;
    /* UTF-8 decoder state */
    uint32_t utf8_cp;
    uint8_t utf8_remaining;
} MsTermStateMachine;

typedef struct {
    char title[64];
    bool active;
    uint8_t profile_icon; /* 0=PowerShell, 1=CMD, 2=Ubuntu */
} MsTermTab;

typedef struct {
    MsTermStateMachine parser;
    MsTermTextBuffer main_buf;
    MsTermTextBuffer alt_buf;
    bool using_alt_buffer;

    MsTermColorSchemeId scheme_id;
    MsTermColorScheme scheme;

    /* Current SGR pen state */
    uint8_t pen_fg[4];
    uint8_t pen_bg[4];
    uint16_t pen_attrs;
    uint16_t active_hyperlink_id;

    /* Terminal modes (DECSET / DECRST) */
    bool cursor_visible;
    bool cursor_blink;
    bool cursor_blink_on;
    MsTermCursorShape cursor_shape;
    bool auto_wrap;
    bool origin_mode;
    bool app_cursor_keys;
    bool mouse_x10;
    bool mouse_button_event;
    bool mouse_any_event;
    bool mouse_sgr_mode;
    bool bracketed_paste;

    /* OSC metadata */
    char title[MS_TERM_MAX_TITLE_LEN];
    char cwd[MS_TERM_MAX_CWD_LEN];
    char hyperlinks[MS_TERM_MAX_HYPERLINKS][MS_TERM_MAX_URI_LEN];
    uint16_t hyperlink_count;

    /* Selection state */
    bool has_selection;
    MsTermSelectionAnchor sel_start;
    MsTermSelectionAnchor sel_end;

    /* Tab strip chrome */
    MsTermTab tabs[MS_TERM_MAX_TABS];
    uint8_t tab_count;
    uint8_t active_tab;
} MsTerminal;

/* ------------------------------------------------------------------------- */
/* Built-in Color Schemes (exact microsoft/terminal defaults.json values)    */
/* ------------------------------------------------------------------------- */

MsTermColorScheme ms_term_get_scheme(MsTermColorSchemeId id) {
    MsTermColorScheme s;
    memset(&s, 0, sizeof(s));

    if (id == MS_SCHEME_ONE_HALF_DARK) {
        s.name = "One Half Dark";
        s.foreground = (MsTermRgba){0xDC, 0xDF, 0xE4, 0xFF};
        s.background = (MsTermRgba){0x28, 0x2C, 0x34, 0xFF};
        s.cursor_color = (MsTermRgba){0xFF, 0xFF, 0xFF, 0xFF};
        s.selection_bg = (MsTermRgba){0x47, 0x4E, 0x5D, 0xFF};
        const MsTermRgba pal[16] = {
            {0x28, 0x2C, 0x34, 0xFF}, {0xE0, 0x6C, 0x75, 0xFF},
            {0x98, 0xC3, 0x79, 0xFF}, {0xE5, 0xC0, 0x7B, 0xFF},
            {0x61, 0xAF, 0xEF, 0xFF}, {0xC6, 0x78, 0xDD, 0xFF},
            {0x56, 0xB6, 0xC2, 0xFF}, {0xDC, 0xDF, 0xE4, 0xFF},
            {0x5A, 0x63, 0x74, 0xFF}, {0xE0, 0x6C, 0x75, 0xFF},
            {0x98, 0xC3, 0x79, 0xFF}, {0xE5, 0xC0, 0x7B, 0xFF},
            {0x61, 0xAF, 0xEF, 0xFF}, {0xC6, 0x78, 0xDD, 0xFF},
            {0x56, 0xB6, 0xC2, 0xFF}, {0xDC, 0xDF, 0xE4, 0xFF}
        };
        memcpy(s.palette, pal, sizeof(pal));
        return s;
    }

    if (id == MS_SCHEME_VINTAGE) {
        s.name = "Vintage";
        s.foreground = (MsTermRgba){0xC0, 0xC0, 0xC0, 0xFF};
        s.background = (MsTermRgba){0x00, 0x00, 0x00, 0xFF};
        s.cursor_color = (MsTermRgba){0xFF, 0xFF, 0xFF, 0xFF};
        s.selection_bg = (MsTermRgba){0x3F, 0x3F, 0x3F, 0xFF};
        const MsTermRgba pal[16] = {
            {0x00, 0x00, 0x00, 0xFF}, {0x80, 0x00, 0x00, 0xFF},
            {0x00, 0x80, 0x00, 0xFF}, {0x80, 0x80, 0x00, 0xFF},
            {0x00, 0x00, 0x80, 0xFF}, {0x80, 0x00, 0x80, 0xFF},
            {0x00, 0x80, 0x80, 0xFF}, {0xC0, 0xC0, 0xC0, 0xFF},
            {0x80, 0x80, 0x80, 0xFF}, {0xFF, 0x00, 0x00, 0xFF},
            {0x00, 0xFF, 0x00, 0xFF}, {0xFF, 0xFF, 0x00, 0xFF},
            {0x00, 0x00, 0xFF, 0xFF}, {0xFF, 0x00, 0xFF, 0xFF},
            {0x00, 0xFF, 0xFF, 0xFF}, {0xFF, 0xFF, 0xFF, 0xFF}
        };
        memcpy(s.palette, pal, sizeof(pal));
        return s;
    }

    /* Default: Campbell */
    s.name = "Campbell";
    s.foreground = (MsTermRgba){0xCC, 0xCC, 0xCC, 0xFF};
    s.background = (MsTermRgba){0x0C, 0x0C, 0x0C, 0xFF};
    s.cursor_color = (MsTermRgba){0xFF, 0xFF, 0xFF, 0xFF};
    s.selection_bg = (MsTermRgba){0x26, 0x4F, 0x78, 0xFF};
    const MsTermRgba pal[16] = {
        {0x0C, 0x0C, 0x0C, 0xFF}, {0xC5, 0x0F, 0x1F, 0xFF},
        {0x13, 0xA1, 0x0E, 0xFF}, {0xC1, 0x9C, 0x00, 0xFF},
        {0x00, 0x37, 0xDA, 0xFF}, {0x88, 0x17, 0x98, 0xFF},
        {0x3A, 0x96, 0xDD, 0xFF}, {0xCC, 0xCC, 0xCC, 0xFF},
        {0x76, 0x76, 0x76, 0xFF}, {0xE7, 0x48, 0x56, 0xFF},
        {0x16, 0xC6, 0x0C, 0xFF}, {0xF9, 0xF1, 0xA5, 0xFF},
        {0x3B, 0x78, 0xFF, 0xFF}, {0xB4, 0x00, 0x9E, 0xFF},
        {0x61, 0xD6, 0xD6, 0xFF}, {0xF2, 0xF2, 0xF2, 0xFF}
    };
    memcpy(s.palette, pal, sizeof(pal));
    return s;
}

static void ms_term_resolve_256_color(
    const MsTermColorScheme *scheme,
    uint8_t index,
    uint8_t out_rgba[4]
) {
    if (index < 16u) {
        MsTermRgba c = scheme->palette[index];
        out_rgba[0] = c.r;
        out_rgba[1] = c.g;
        out_rgba[2] = c.b;
        out_rgba[3] = 0xFFu;
        return;
    }
    if (index < 232u) {
        uint8_t idx = (uint8_t)(index - 16u);
        uint8_t r = (uint8_t)(idx / 36u);
        uint8_t g = (uint8_t)((idx / 6u) % 6u);
        uint8_t b = (uint8_t)(idx % 6u);
        out_rgba[0] = (r == 0u) ? 0u : (uint8_t)(55u + r * 40u);
        out_rgba[1] = (g == 0u) ? 0u : (uint8_t)(55u + g * 40u);
        out_rgba[2] = (b == 0u) ? 0u : (uint8_t)(55u + b * 40u);
        out_rgba[3] = 0xFFu;
        return;
    }
    uint8_t gray = (uint8_t)(8u + (index - 232u) * 10u);
    out_rgba[0] = gray;
    out_rgba[1] = gray;
    out_rgba[2] = gray;
    out_rgba[3] = 0xFFu;
}

/* ------------------------------------------------------------------------- */
/* TextBuffer Helpers                                                        */
/* ------------------------------------------------------------------------- */

static MsTermCell ms_term_blank_cell(const MsTermColorScheme *scheme) {
    MsTermCell c;
    c.ch = (uint32_t)' ';
    c.fg[0] = scheme->foreground.r;
    c.fg[1] = scheme->foreground.g;
    c.fg[2] = scheme->foreground.b;
    c.fg[3] = 0xFFu;
    c.bg[0] = scheme->background.r;
    c.bg[1] = scheme->background.g;
    c.bg[2] = scheme->background.b;
    c.bg[3] = 0xFFu;
    c.attrs = 0u;
    c.wide_trail = false;
    c.hyperlink_id = 0u;
    return c;
}

static MsTermCell ms_term_erase_cell(const MsTerminal *term) {
    MsTermCell c;
    c.ch = (uint32_t)' ';
    memcpy(c.fg, term->pen_fg, 4u);
    memcpy(c.bg, term->pen_bg, 4u);
    c.attrs = 0u;
    c.wide_trail = false;
    c.hyperlink_id = 0u;
    return c;
}

static void ms_term_fill_row(MsTermRow *row, MsTermCell blank) {
    for (uint16_t i = 0u; i < row->cols; ++i) {
        row->cells[i] = blank;
    }
    row->wrapped = false;
}

static bool ms_term_buffer_init(
    MsTermTextBuffer *buf,
    uint16_t cols,
    uint16_t rows,
    uint32_t scrollback,
    const MsTermColorScheme *scheme
) {
    memset(buf, 0, sizeof(*buf));
    if (cols == 0u) cols = 80u;
    if (rows == 0u) rows = 24u;
    buf->cols = cols;
    buf->viewport_rows = rows;
    buf->capacity = (uint32_t)rows + scrollback;
    buf->head = 0u;
    buf->total_rows = rows;
    buf->scroll_top = 0u;
    buf->scroll_bottom = (uint16_t)(rows - 1u);

    buf->rows = (MsTermRow *)calloc(buf->capacity, sizeof(MsTermRow));
    if (!buf->rows) {
        return false;
    }

    MsTermCell blank = ms_term_blank_cell(scheme);
    for (uint32_t i = 0u; i < buf->capacity; ++i) {
        buf->rows[i].cells = (MsTermCell *)calloc(cols, sizeof(MsTermCell));
        if (!buf->rows[i].cells) {
            return false;
        }
        buf->rows[i].cols = cols;
        ms_term_fill_row(&buf->rows[i], blank);
    }

    buf->saved.fg[0] = scheme->foreground.r;
    buf->saved.fg[1] = scheme->foreground.g;
    buf->saved.fg[2] = scheme->foreground.b;
    buf->saved.fg[3] = 0xFFu;
    buf->saved.bg[0] = scheme->background.r;
    buf->saved.bg[1] = scheme->background.g;
    buf->saved.bg[2] = scheme->background.b;
    buf->saved.bg[3] = 0xFFu;
    buf->saved.auto_wrap = true;
    return true;
}

static void ms_term_buffer_free(MsTermTextBuffer *buf) {
    if (!buf->rows) {
        return;
    }
    for (uint32_t i = 0u; i < buf->capacity; ++i) {
        free(buf->rows[i].cells);
    }
    free(buf->rows);
    buf->rows = NULL;
    buf->capacity = 0u;
}

static MsTermTextBuffer *ms_term_active_buf(MsTerminal *term) {
    return term->using_alt_buffer ? &term->alt_buf : &term->main_buf;
}

static const MsTermTextBuffer *ms_term_active_buf_const(const MsTerminal *term) {
    return term->using_alt_buffer ? &term->alt_buf : &term->main_buf;
}

static uint32_t ms_term_history_len(const MsTermTextBuffer *buf) {
    if (buf->total_rows <= buf->viewport_rows) {
        return 0u;
    }
    return buf->total_rows - buf->viewport_rows;
}

static MsTermRow *ms_term_logical_row(MsTermTextBuffer *buf, uint32_t logical_idx) {
    uint32_t phys = (buf->head + logical_idx) % buf->capacity;
    return &buf->rows[phys];
}

static const MsTermRow *ms_term_logical_row_const(
    const MsTermTextBuffer *buf,
    uint32_t logical_idx
) {
    uint32_t phys = (buf->head + logical_idx) % buf->capacity;
    return &buf->rows[phys];
}

static MsTermRow *ms_term_viewport_row(MsTermTextBuffer *buf, uint16_t vp_row) {
    uint32_t base = ms_term_history_len(buf);
    return ms_term_logical_row(buf, base + vp_row);
}

static void ms_term_scroll_up_region(
    MsTerminal *term,
    uint16_t top,
    uint16_t bottom,
    uint16_t count
) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    if (top > bottom || bottom >= buf->viewport_rows || count == 0u) {
        return;
    }
    MsTermCell blank = ms_term_erase_cell(term);

    /* Full-screen scroll on main buffer pushes lines into scrollback ring */
    if (!term->using_alt_buffer && top == 0u && bottom == buf->viewport_rows - 1u) {
        for (uint16_t n = 0u; n < count; ++n) {
            if (buf->total_rows < buf->capacity) {
                uint32_t phys = (buf->head + buf->total_rows) % buf->capacity;
                buf->total_rows += 1u;
                ms_term_fill_row(&buf->rows[phys], blank);
            } else {
                uint32_t recycled = buf->head;
                buf->head = (buf->head + 1u) % buf->capacity;
                ms_term_fill_row(&buf->rows[recycled], blank);
            }
        }
        return;
    }

    uint16_t region_len = (uint16_t)(bottom - top + 1u);
    if (count > region_len) {
        count = region_len;
    }

    for (uint16_t r = top; r + count <= bottom; ++r) {
        MsTermRow *dst = ms_term_viewport_row(buf, r);
        MsTermRow *src = ms_term_viewport_row(buf, (uint16_t)(r + count));
        memcpy(dst->cells, src->cells, (size_t)buf->cols * sizeof(MsTermCell));
        dst->wrapped = src->wrapped;
    }
    for (uint16_t r = (uint16_t)(bottom - count + 1u); r <= bottom; ++r) {
        ms_term_fill_row(ms_term_viewport_row(buf, r), blank);
    }
}

static void ms_term_scroll_down_region(
    MsTerminal *term,
    uint16_t top,
    uint16_t bottom,
    uint16_t count
) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    if (top > bottom || bottom >= buf->viewport_rows || count == 0u) {
        return;
    }
    uint16_t region_len = (uint16_t)(bottom - top + 1u);
    if (count > region_len) {
        count = region_len;
    }
    MsTermCell blank = ms_term_erase_cell(term);

    for (int32_t r = (int32_t)bottom; r >= (int32_t)top + (int32_t)count; --r) {
        MsTermRow *dst = ms_term_viewport_row(buf, (uint16_t)r);
        MsTermRow *src = ms_term_viewport_row(buf, (uint16_t)(r - (int32_t)count));
        memcpy(dst->cells, src->cells, (size_t)buf->cols * sizeof(MsTermCell));
        dst->wrapped = src->wrapped;
    }
    for (uint16_t r = top; r < (uint16_t)(top + count); ++r) {
        ms_term_fill_row(ms_term_viewport_row(buf, r), blank);
    }
}

/* ------------------------------------------------------------------------- */
/* Initialization & Teardown                                                 */
/* ------------------------------------------------------------------------- */

bool ms_term_init(
    MsTerminal *term,
    uint16_t cols,
    uint16_t rows,
    uint32_t scrollback,
    MsTermColorSchemeId scheme_id
) {
    memset(term, 0, sizeof(*term));
    term->scheme_id = scheme_id;
    term->scheme = ms_term_get_scheme(scheme_id);
    term->pen_fg[0] = term->scheme.foreground.r;
    term->pen_fg[1] = term->scheme.foreground.g;
    term->pen_fg[2] = term->scheme.foreground.b;
    term->pen_fg[3] = 0xFFu;
    term->pen_bg[0] = term->scheme.background.r;
    term->pen_bg[1] = term->scheme.background.g;
    term->pen_bg[2] = term->scheme.background.b;
    term->pen_bg[3] = 0xFFu;

    term->cursor_visible = true;
    term->cursor_blink = true;
    term->cursor_blink_on = true;
    term->cursor_shape = MS_CURSOR_BAR;
    term->auto_wrap = true;

    if (!ms_term_buffer_init(&term->main_buf, cols, rows, scrollback, &term->scheme)) {
        return false;
    }
    if (!ms_term_buffer_init(&term->alt_buf, cols, rows, 0u, &term->scheme)) {
        ms_term_buffer_free(&term->main_buf);
        return false;
    }

    strncpy(term->title, "Windows PowerShell", MS_TERM_MAX_TITLE_LEN - 1u);
    term->tab_count = 1u;
    term->active_tab = 0u;
    strncpy(term->tabs[0].title, "Windows PowerShell", sizeof(term->tabs[0].title) - 1u);
    term->tabs[0].active = true;
    term->tabs[0].profile_icon = 0u;
    return true;
}

void ms_term_free(MsTerminal *term) {
    ms_term_buffer_free(&term->main_buf);
    ms_term_buffer_free(&term->alt_buf);
}

/* ------------------------------------------------------------------------- */
/* Cursor Save / Restore & Alternate Screen                                  */
/* ------------------------------------------------------------------------- */

static void ms_term_save_cursor(MsTerminal *term) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    buf->saved.row = buf->cursor_row;
    buf->saved.col = buf->cursor_col;
    memcpy(buf->saved.fg, term->pen_fg, 4u);
    memcpy(buf->saved.bg, term->pen_bg, 4u);
    buf->saved.attrs = term->pen_attrs;
    buf->saved.origin_mode = term->origin_mode;
    buf->saved.auto_wrap = term->auto_wrap;
    buf->saved.wrap_pending = buf->wrap_pending;
}

static void ms_term_restore_cursor(MsTerminal *term) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    buf->cursor_row = (buf->saved.row < buf->viewport_rows)
        ? buf->saved.row
        : (uint16_t)(buf->viewport_rows - 1u);
    buf->cursor_col = (buf->saved.col < buf->cols)
        ? buf->saved.col
        : (uint16_t)(buf->cols - 1u);
    memcpy(term->pen_fg, buf->saved.fg, 4u);
    memcpy(term->pen_bg, buf->saved.bg, 4u);
    term->pen_attrs = buf->saved.attrs;
    term->origin_mode = buf->saved.origin_mode;
    term->auto_wrap = buf->saved.auto_wrap;
    buf->wrap_pending = buf->saved.wrap_pending;
}

static void ms_term_enter_alt_buffer(MsTerminal *term) {
    if (term->using_alt_buffer) {
        return;
    }
    ms_term_save_cursor(term);
    term->using_alt_buffer = true;
    MsTermCell blank = ms_term_blank_cell(&term->scheme);
    for (uint16_t r = 0u; r < term->alt_buf.viewport_rows; ++r) {
        ms_term_fill_row(ms_term_viewport_row(&term->alt_buf, r), blank);
    }
    term->alt_buf.cursor_row = 0u;
    term->alt_buf.cursor_col = 0u;
    term->alt_buf.wrap_pending = false;
    term->alt_buf.scroll_top = 0u;
    term->alt_buf.scroll_bottom = (uint16_t)(term->alt_buf.viewport_rows - 1u);
}

static void ms_term_leave_alt_buffer(MsTerminal *term) {
    if (!term->using_alt_buffer) {
        return;
    }
    term->using_alt_buffer = false;
    ms_term_restore_cursor(term);
}

/* ------------------------------------------------------------------------- */
/* SGR (Select Graphic Rendition)                                            */
/* ------------------------------------------------------------------------- */

static void ms_term_apply_sgr(MsTerminal *term) {
    MsTermStateMachine *p = &term->parser;
    uint8_t count = p->param_count;
    if (count == 0u) {
        count = 1u;
        p->params[0] = 0u;
    }

    for (uint8_t i = 0u; i < count; ++i) {
        uint16_t code = p->params[i];
        if (code == 0u) {
            term->pen_fg[0] = term->scheme.foreground.r;
            term->pen_fg[1] = term->scheme.foreground.g;
            term->pen_fg[2] = term->scheme.foreground.b;
            term->pen_fg[3] = 0xFFu;
            term->pen_bg[0] = term->scheme.background.r;
            term->pen_bg[1] = term->scheme.background.g;
            term->pen_bg[2] = term->scheme.background.b;
            term->pen_bg[3] = 0xFFu;
            term->pen_attrs = 0u;
        } else if (code == 1u) {
            term->pen_attrs |= MS_ATTR_BOLD;
        } else if (code == 2u) {
            term->pen_attrs |= MS_ATTR_DIM;
        } else if (code == 3u) {
            term->pen_attrs |= MS_ATTR_ITALIC;
        } else if (code == 4u) {
            term->pen_attrs |= MS_ATTR_UNDERLINE;
        } else if (code == 5u || code == 6u) {
            term->pen_attrs |= MS_ATTR_BLINK;
        } else if (code == 7u) {
            term->pen_attrs |= MS_ATTR_INVERSE;
        } else if (code == 8u) {
            term->pen_attrs |= MS_ATTR_INVISIBLE;
        } else if (code == 9u) {
            term->pen_attrs |= MS_ATTR_STRIKETHROUGH;
        } else if (code == 21u) {
            term->pen_attrs |= MS_ATTR_DOUBLE_UNDERLINE;
        } else if (code == 22u) {
            term->pen_attrs &= (uint16_t)~(MS_ATTR_BOLD | MS_ATTR_DIM);
        } else if (code == 23u) {
            term->pen_attrs &= (uint16_t)~MS_ATTR_ITALIC;
        } else if (code == 24u) {
            term->pen_attrs &= (uint16_t)~(MS_ATTR_UNDERLINE | MS_ATTR_DOUBLE_UNDERLINE);
        } else if (code == 25u) {
            term->pen_attrs &= (uint16_t)~MS_ATTR_BLINK;
        } else if (code == 27u) {
            term->pen_attrs &= (uint16_t)~MS_ATTR_INVERSE;
        } else if (code == 28u) {
            term->pen_attrs &= (uint16_t)~MS_ATTR_INVISIBLE;
        } else if (code == 29u) {
            term->pen_attrs &= (uint16_t)~MS_ATTR_STRIKETHROUGH;
        } else if (code >= 30u && code <= 37u) {
            MsTermRgba c = term->scheme.palette[code - 30u];
            term->pen_fg[0] = c.r;
            term->pen_fg[1] = c.g;
            term->pen_fg[2] = c.b;
            term->pen_fg[3] = 0xFFu;
        } else if (code == 38u) {
            if (i + 2u < count && p->params[i + 1u] == 5u) {
                ms_term_resolve_256_color(&term->scheme, (uint8_t)p->params[i + 2u], term->pen_fg);
                i = (uint8_t)(i + 2u);
            } else if (i + 4u < count && p->params[i + 1u] == 2u) {
                term->pen_fg[0] = (uint8_t)p->params[i + 2u];
                term->pen_fg[1] = (uint8_t)p->params[i + 3u];
                term->pen_fg[2] = (uint8_t)p->params[i + 4u];
                term->pen_fg[3] = 0xFFu;
                i = (uint8_t)(i + 4u);
            }
        } else if (code == 39u) {
            term->pen_fg[0] = term->scheme.foreground.r;
            term->pen_fg[1] = term->scheme.foreground.g;
            term->pen_fg[2] = term->scheme.foreground.b;
            term->pen_fg[3] = 0xFFu;
        } else if (code >= 40u && code <= 47u) {
            MsTermRgba c = term->scheme.palette[code - 40u];
            term->pen_bg[0] = c.r;
            term->pen_bg[1] = c.g;
            term->pen_bg[2] = c.b;
            term->pen_bg[3] = 0xFFu;
        } else if (code == 48u) {
            if (i + 2u < count && p->params[i + 1u] == 5u) {
                ms_term_resolve_256_color(&term->scheme, (uint8_t)p->params[i + 2u], term->pen_bg);
                i = (uint8_t)(i + 2u);
            } else if (i + 4u < count && p->params[i + 1u] == 2u) {
                term->pen_bg[0] = (uint8_t)p->params[i + 2u];
                term->pen_bg[1] = (uint8_t)p->params[i + 3u];
                term->pen_bg[2] = (uint8_t)p->params[i + 4u];
                term->pen_bg[3] = 0xFFu;
                i = (uint8_t)(i + 4u);
            }
        } else if (code == 49u) {
            term->pen_bg[0] = term->scheme.background.r;
            term->pen_bg[1] = term->scheme.background.g;
            term->pen_bg[2] = term->scheme.background.b;
            term->pen_bg[3] = 0xFFu;
        } else if (code >= 90u && code <= 97u) {
            MsTermRgba c = term->scheme.palette[8u + (code - 90u)];
            term->pen_fg[0] = c.r;
            term->pen_fg[1] = c.g;
            term->pen_fg[2] = c.b;
            term->pen_fg[3] = 0xFFu;
        } else if (code >= 100u && code <= 107u) {
            MsTermRgba c = term->scheme.palette[8u + (code - 100u)];
            term->pen_bg[0] = c.r;
            term->pen_bg[1] = c.g;
            term->pen_bg[2] = c.b;
            term->pen_bg[3] = 0xFFu;
        }
    }
}

/* ------------------------------------------------------------------------- */
/* CSI / ESC / OSC Dispatch                                                  */
/* ------------------------------------------------------------------------- */

static uint16_t ms_term_param_or(const MsTermStateMachine *p, uint8_t idx, uint16_t def) {
    if (idx >= p->param_count || !p->param_has_value[idx] || p->params[idx] == 0u) {
        return def;
    }
    return p->params[idx];
}

static uint16_t ms_term_param_raw(const MsTermStateMachine *p, uint8_t idx, uint16_t def) {
    if (idx >= p->param_count || !p->param_has_value[idx]) {
        return def;
    }
    return p->params[idx];
}

static void ms_term_set_private_mode(MsTerminal *term, uint16_t mode, bool enable) {
    switch (mode) {
        case 1u:
            term->app_cursor_keys = enable;
            break;
        case 6u:
            term->origin_mode = enable;
            ms_term_active_buf(term)->cursor_row = enable ? ms_term_active_buf(term)->scroll_top : 0u;
            ms_term_active_buf(term)->cursor_col = 0u;
            ms_term_active_buf(term)->wrap_pending = false;
            break;
        case 7u:
            term->auto_wrap = enable;
            break;
        case 12u:
            term->cursor_blink = enable;
            break;
        case 25u:
            term->cursor_visible = enable;
            break;
        case 1000u:
            term->mouse_x10 = enable;
            break;
        case 1002u:
            term->mouse_button_event = enable;
            break;
        case 1003u:
            term->mouse_any_event = enable;
            break;
        case 1006u:
            term->mouse_sgr_mode = enable;
            break;
        case 1049u:
            if (enable) {
                ms_term_enter_alt_buffer(term);
            } else {
                ms_term_leave_alt_buffer(term);
            }
            break;
        case 2004u:
            term->bracketed_paste = enable;
            break;
        default:
            break;
    }
}

static void ms_term_dispatch_csi(MsTerminal *term, uint8_t final_byte) {
    MsTermStateMachine *p = &term->parser;
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    MsTermCell blank = ms_term_erase_cell(term);

    if (p->private_marker == '?') {
        if (final_byte == 'h' || final_byte == 'l') {
            bool enable = (final_byte == 'h');
            for (uint8_t i = 0u; i < p->param_count; ++i) {
                ms_term_set_private_mode(term, p->params[i], enable);
            }
        }
        return;
    }

    switch (final_byte) {
        case 'A': { /* CUU - Cursor Up */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            uint16_t limit = (buf->cursor_row >= buf->scroll_top) ? buf->scroll_top : 0u;
            buf->cursor_row = (buf->cursor_row > limit + n) ? (uint16_t)(buf->cursor_row - n) : limit;
            buf->wrap_pending = false;
            break;
        }
        case 'B': { /* CUD - Cursor Down */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            uint16_t limit = (buf->cursor_row <= buf->scroll_bottom)
                ? buf->scroll_bottom
                : (uint16_t)(buf->viewport_rows - 1u);
            uint32_t next = (uint32_t)buf->cursor_row + n;
            buf->cursor_row = (next > limit) ? limit : (uint16_t)next;
            buf->wrap_pending = false;
            break;
        }
        case 'C': { /* CUF - Cursor Forward */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            uint32_t next = (uint32_t)buf->cursor_col + n;
            buf->cursor_col = (next >= buf->cols) ? (uint16_t)(buf->cols - 1u) : (uint16_t)next;
            buf->wrap_pending = false;
            break;
        }
        case 'D': { /* CUB - Cursor Backward */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            buf->cursor_col = (buf->cursor_col > n) ? (uint16_t)(buf->cursor_col - n) : 0u;
            buf->wrap_pending = false;
            break;
        }
        case 'E': { /* CNL - Cursor Next Line */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            uint32_t next = (uint32_t)buf->cursor_row + n;
            buf->cursor_row = (next >= buf->viewport_rows)
                ? (uint16_t)(buf->viewport_rows - 1u)
                : (uint16_t)next;
            buf->cursor_col = 0u;
            buf->wrap_pending = false;
            break;
        }
        case 'F': { /* CPL - Cursor Previous Line */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            buf->cursor_row = (buf->cursor_row > n) ? (uint16_t)(buf->cursor_row - n) : 0u;
            buf->cursor_col = 0u;
            buf->wrap_pending = false;
            break;
        }
        case 'G': { /* CHA - Cursor Horizontal Absolute */
            uint16_t col = (uint16_t)(ms_term_param_or(p, 0u, 1u) - 1u);
            buf->cursor_col = (col >= buf->cols) ? (uint16_t)(buf->cols - 1u) : col;
            buf->wrap_pending = false;
            break;
        }
        case 'd': { /* VPA - Vertical Position Absolute */
            uint16_t row = (uint16_t)(ms_term_param_or(p, 0u, 1u) - 1u);
            buf->cursor_row = (row >= buf->viewport_rows)
                ? (uint16_t)(buf->viewport_rows - 1u)
                : row;
            buf->wrap_pending = false;
            break;
        }
        case 'H':
        case 'f': { /* CUP / HVP - Cursor Position */
            uint16_t row = (uint16_t)(ms_term_param_or(p, 0u, 1u) - 1u);
            uint16_t col = (uint16_t)(ms_term_param_or(p, 1u, 1u) - 1u);
            if (term->origin_mode) {
                uint32_t abs_row = (uint32_t)buf->scroll_top + row;
                buf->cursor_row = (abs_row > buf->scroll_bottom) ? buf->scroll_bottom : (uint16_t)abs_row;
            } else {
                buf->cursor_row = (row >= buf->viewport_rows)
                    ? (uint16_t)(buf->viewport_rows - 1u)
                    : row;
            }
            buf->cursor_col = (col >= buf->cols) ? (uint16_t)(buf->cols - 1u) : col;
            buf->wrap_pending = false;
            break;
        }
        case 'J': { /* ED - Erase in Display */
            uint16_t mode = ms_term_param_raw(p, 0u, 0u);
            if (mode == 0u) {
                MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
                for (uint16_t c = buf->cursor_col; c < buf->cols; ++c) {
                    cur->cells[c] = blank;
                }
                for (uint16_t r = (uint16_t)(buf->cursor_row + 1u); r < buf->viewport_rows; ++r) {
                    ms_term_fill_row(ms_term_viewport_row(buf, r), blank);
                }
            } else if (mode == 1u) {
                for (uint16_t r = 0u; r < buf->cursor_row; ++r) {
                    ms_term_fill_row(ms_term_viewport_row(buf, r), blank);
                }
                MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
                for (uint16_t c = 0u; c <= buf->cursor_col && c < buf->cols; ++c) {
                    cur->cells[c] = blank;
                }
            } else if (mode == 2u || mode == 3u) {
                for (uint16_t r = 0u; r < buf->viewport_rows; ++r) {
                    ms_term_fill_row(ms_term_viewport_row(buf, r), blank);
                }
                if (mode == 3u && !term->using_alt_buffer) {
                    buf->head = (buf->head + ms_term_history_len(buf)) % buf->capacity;
                    buf->total_rows = buf->viewport_rows;
                    buf->scroll_offset = 0u;
                }
            }
            break;
        }
        case 'K': { /* EL - Erase in Line */
            uint16_t mode = ms_term_param_raw(p, 0u, 0u);
            MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
            if (mode == 0u) {
                for (uint16_t c = buf->cursor_col; c < buf->cols; ++c) {
                    cur->cells[c] = blank;
                }
            } else if (mode == 1u) {
                for (uint16_t c = 0u; c <= buf->cursor_col && c < buf->cols; ++c) {
                    cur->cells[c] = blank;
                }
            } else if (mode == 2u) {
                ms_term_fill_row(cur, blank);
            }
            break;
        }
        case 'L': { /* IL - Insert Lines */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            if (buf->cursor_row >= buf->scroll_top && buf->cursor_row <= buf->scroll_bottom) {
                ms_term_scroll_down_region(term, buf->cursor_row, buf->scroll_bottom, n);
            }
            break;
        }
        case 'M': { /* DL - Delete Lines */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            if (buf->cursor_row >= buf->scroll_top && buf->cursor_row <= buf->scroll_bottom) {
                ms_term_scroll_up_region(term, buf->cursor_row, buf->scroll_bottom, n);
            }
            break;
        }
        case '@': { /* ICH - Insert Characters */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
            if (buf->cursor_col < buf->cols) {
                uint16_t avail = (uint16_t)(buf->cols - buf->cursor_col);
                if (n > avail) n = avail;
                for (int32_t c = (int32_t)buf->cols - 1; c >= (int32_t)buf->cursor_col + (int32_t)n; --c) {
                    cur->cells[c] = cur->cells[c - (int32_t)n];
                }
                for (uint16_t c = buf->cursor_col; c < (uint16_t)(buf->cursor_col + n); ++c) {
                    cur->cells[c] = blank;
                }
            }
            break;
        }
        case 'P': { /* DCH - Delete Characters */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
            if (buf->cursor_col < buf->cols) {
                uint16_t avail = (uint16_t)(buf->cols - buf->cursor_col);
                if (n > avail) n = avail;
                for (uint16_t c = buf->cursor_col; c + n < buf->cols; ++c) {
                    cur->cells[c] = cur->cells[c + n];
                }
                for (uint16_t c = (uint16_t)(buf->cols - n); c < buf->cols; ++c) {
                    cur->cells[c] = blank;
                }
            }
            break;
        }
        case 'X': { /* ECH - Erase Characters */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
            for (uint16_t i = 0u; i < n && (uint32_t)buf->cursor_col + i < buf->cols; ++i) {
                cur->cells[buf->cursor_col + i] = blank;
            }
            break;
        }
        case 'S': { /* SU - Scroll Up */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            ms_term_scroll_up_region(term, buf->scroll_top, buf->scroll_bottom, n);
            break;
        }
        case 'T': { /* SD - Scroll Down */
            uint16_t n = ms_term_param_or(p, 0u, 1u);
            ms_term_scroll_down_region(term, buf->scroll_top, buf->scroll_bottom, n);
            break;
        }
        case 'm': { /* SGR */
            ms_term_apply_sgr(term);
            break;
        }
        case 'r': { /* DECSTBM - Set Top and Bottom Margins */
            uint16_t top = (uint16_t)(ms_term_param_or(p, 0u, 1u) - 1u);
            uint16_t bot = (uint16_t)(ms_term_param_or(p, 1u, buf->viewport_rows) - 1u);
            if (bot >= buf->viewport_rows) {
                bot = (uint16_t)(buf->viewport_rows - 1u);
            }
            if (top < bot) {
                buf->scroll_top = top;
                buf->scroll_bottom = bot;
            } else {
                buf->scroll_top = 0u;
                buf->scroll_bottom = (uint16_t)(buf->viewport_rows - 1u);
            }
            buf->cursor_row = term->origin_mode ? buf->scroll_top : 0u;
            buf->cursor_col = 0u;
            buf->wrap_pending = false;
            break;
        }
        case 's': { /* ANSI save cursor */
            ms_term_save_cursor(term);
            break;
        }
        case 'u': { /* ANSI restore cursor */
            ms_term_restore_cursor(term);
            break;
        }
        default:
            break;
    }
}

static void ms_term_dispatch_osc(MsTerminal *term) {
    MsTermStateMachine *p = &term->parser;
    p->osc_buf[p->osc_len] = '\0';

    /* Parse leading numeric OSC command before ';' */
    uint16_t cmd = 0u;
    uint16_t pos = 0u;
    bool has_digit = false;
    while (pos < p->osc_len && p->osc_buf[pos] >= '0' && p->osc_buf[pos] <= '9') {
        cmd = (uint16_t)(cmd * 10u + (uint16_t)(p->osc_buf[pos] - '0'));
        pos++;
        has_digit = true;
    }
    if (!has_digit || pos >= p->osc_len || p->osc_buf[pos] != ';') {
        return;
    }
    const char *payload = &p->osc_buf[pos + 1u];

    if (cmd == 0u || cmd == 2u) {
        strncpy(term->title, payload, MS_TERM_MAX_TITLE_LEN - 1u);
        term->title[MS_TERM_MAX_TITLE_LEN - 1u] = '\0';
        if (term->active_tab < term->tab_count) {
            strncpy(term->tabs[term->active_tab].title, payload,
                    sizeof(term->tabs[0].title) - 1u);
            term->tabs[term->active_tab].title[sizeof(term->tabs[0].title) - 1u] = '\0';
        }
    } else if (cmd == 7u) {
        strncpy(term->cwd, payload, MS_TERM_MAX_CWD_LEN - 1u);
        term->cwd[MS_TERM_MAX_CWD_LEN - 1u] = '\0';
    } else if (cmd == 8u) {
        /* OSC 8 ; params ; uri */
        const char *sep = strchr(payload, ';');
        if (!sep) {
            return;
        }
        const char *uri = sep + 1u;
        if (uri[0] == '\0') {
            term->active_hyperlink_id = 0u;
        } else if (term->hyperlink_count < MS_TERM_MAX_HYPERLINKS) {
            uint16_t id = (uint16_t)(term->hyperlink_count + 1u);
            strncpy(term->hyperlinks[term->hyperlink_count], uri, MS_TERM_MAX_URI_LEN - 1u);
            term->hyperlinks[term->hyperlink_count][MS_TERM_MAX_URI_LEN - 1u] = '\0';
            term->hyperlink_count = id;
            term->active_hyperlink_id = id;
        }
    }
}

static void ms_term_linefeed(MsTerminal *term) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    buf->wrap_pending = false;
    if (buf->cursor_row == buf->scroll_bottom) {
        ms_term_scroll_up_region(term, buf->scroll_top, buf->scroll_bottom, 1u);
    } else if (buf->cursor_row + 1u < buf->viewport_rows) {
        buf->cursor_row += 1u;
    }
}

static void ms_term_reverse_index(MsTerminal *term) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    buf->wrap_pending = false;
    if (buf->cursor_row == buf->scroll_top) {
        ms_term_scroll_down_region(term, buf->scroll_top, buf->scroll_bottom, 1u);
    } else if (buf->cursor_row > 0u) {
        buf->cursor_row -= 1u;
    }
}

static void ms_term_print_codepoint(MsTerminal *term, uint32_t cp) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);

    if (buf->wrap_pending) {
        if (term->auto_wrap) {
            MsTermRow *cur = ms_term_viewport_row(buf, buf->cursor_row);
            cur->wrapped = true;
            buf->cursor_col = 0u;
            ms_term_linefeed(term);
        } else {
            buf->wrap_pending = false;
        }
    }

    MsTermRow *row = ms_term_viewport_row(buf, buf->cursor_row);
    MsTermCell *cell = &row->cells[buf->cursor_col];
    cell->ch = cp;
    memcpy(cell->fg, term->pen_fg, 4u);
    memcpy(cell->bg, term->pen_bg, 4u);
    cell->attrs = term->pen_attrs;
    cell->wide_trail = false;
    cell->hyperlink_id = term->active_hyperlink_id;

    if (buf->cursor_col + 1u < buf->cols) {
        buf->cursor_col += 1u;
    } else if (term->auto_wrap) {
        buf->wrap_pending = true;
    }
    buf->scroll_offset = 0u;
}

static void ms_term_execute_c0(MsTerminal *term, uint8_t b) {
    MsTermTextBuffer *buf = ms_term_active_buf(term);
    switch (b) {
        case 0x08u: /* BS */
            buf->wrap_pending = false;
            if (buf->cursor_col > 0u) {
                buf->cursor_col -= 1u;
            }
            break;
        case 0x09u: { /* HT */
            buf->wrap_pending = false;
            uint16_t next_tab = (uint16_t)((buf->cursor_col / 8u + 1u) * 8u);
            buf->cursor_col = (next_tab < buf->cols) ? next_tab : (uint16_t)(buf->cols - 1u);
            break;
        }
        case 0x0Au: /* LF */
        case 0x0Bu: /* VT */
        case 0x0Cu: /* FF */
            ms_term_linefeed(term);
            break;
        case 0x0Du: /* CR */
            buf->wrap_pending = false;
            buf->cursor_col = 0u;
            break;
        default:
            break;
    }
}

static void ms_term_clear_parser_params(MsTermStateMachine *p) {
    memset(p->params, 0, sizeof(p->params));
    memset(p->param_has_value, 0, sizeof(p->param_has_value));
    p->param_count = 0u;
    p->intermediate_count = 0u;
    p->private_marker = 0u;
}

static void ms_term_feed_byte(MsTerminal *term, uint8_t b) {
    MsTermStateMachine *p = &term->parser;

    /* Anywhere transitions (Paul Williams VT500 table) */
    if (b == 0x18u || b == 0x1Au) {
        p->state = MS_VT_GROUND;
        p->utf8_remaining = 0u;
        return;
    }
    if (b == 0x1Bu) {
        if (p->state == MS_VT_OSC_STRING) {
            p->osc_esc_seen = true;
            return;
        }
        p->state = MS_VT_ESCAPE;
        p->intermediate_count = 0u;
        p->utf8_remaining = 0u;
        return;
    }

    switch (p->state) {
        case MS_VT_GROUND:
            if (b < 0x20u) {
                p->utf8_remaining = 0u;
                ms_term_execute_c0(term, b);
            } else if (b < 0x7Fu) {
                p->utf8_remaining = 0u;
                ms_term_print_codepoint(term, (uint32_t)b);
            } else if (b >= 0x80u) {
                /* UTF-8 multi-byte decode */
                if ((b & 0xE0u) == 0xC0u) {
                    p->utf8_cp = (uint32_t)(b & 0x1Fu);
                    p->utf8_remaining = 1u;
                } else if ((b & 0xF0u) == 0xE0u) {
                    p->utf8_cp = (uint32_t)(b & 0x0Fu);
                    p->utf8_remaining = 2u;
                } else if ((b & 0xF8u) == 0xF0u) {
                    p->utf8_cp = (uint32_t)(b & 0x07u);
                    p->utf8_remaining = 3u;
                } else if ((b & 0xC0u) == 0x80u && p->utf8_remaining > 0u) {
                    p->utf8_cp = (p->utf8_cp << 6) | (uint32_t)(b & 0x3Fu);
                    p->utf8_remaining -= 1u;
                    if (p->utf8_remaining == 0u) {
                        ms_term_print_codepoint(term, p->utf8_cp);
                    }
                } else {
                    p->utf8_remaining = 0u;
                }
            }
            break;

        case MS_VT_ESCAPE:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= 0x20u && b <= 0x2Fu) {
                if (p->intermediate_count < MS_TERM_MAX_INTERMEDIATES) {
                    p->intermediates[p->intermediate_count++] = b;
                }
                p->state = MS_VT_ESCAPE_INTERMEDIATE;
            } else if (b == '[') {
                ms_term_clear_parser_params(p);
                p->state = MS_VT_CSI_ENTRY;
            } else if (b == ']') {
                p->osc_len = 0u;
                p->osc_esc_seen = false;
                p->state = MS_VT_OSC_STRING;
            } else if (b == 'P') {
                ms_term_clear_parser_params(p);
                p->state = MS_VT_DCS_ENTRY;
            } else if (b == 'X' || b == '^' || b == '_') {
                p->state = MS_VT_SOS_PM_APC_STRING;
            } else {
                if (b == '7') {
                    ms_term_save_cursor(term);
                } else if (b == '8') {
                    ms_term_restore_cursor(term);
                } else if (b == 'D') {
                    ms_term_linefeed(term);
                } else if (b == 'E') {
                    ms_term_active_buf(term)->cursor_col = 0u;
                    ms_term_linefeed(term);
                } else if (b == 'M') {
                    ms_term_reverse_index(term);
                } else if (b == 'c') {
                    /* RIS - Full Reset */
                    term->using_alt_buffer = false;
                    term->pen_attrs = 0u;
                    term->pen_fg[0] = term->scheme.foreground.r;
                    term->pen_fg[1] = term->scheme.foreground.g;
                    term->pen_fg[2] = term->scheme.foreground.b;
                    term->pen_fg[3] = 0xFFu;
                    term->pen_bg[0] = term->scheme.background.r;
                    term->pen_bg[1] = term->scheme.background.g;
                    term->pen_bg[2] = term->scheme.background.b;
                    term->pen_bg[3] = 0xFFu;
                    MsTermCell blank = ms_term_blank_cell(&term->scheme);
                    for (uint16_t r = 0u; r < term->main_buf.viewport_rows; ++r) {
                        ms_term_fill_row(ms_term_viewport_row(&term->main_buf, r), blank);
                    }
                    term->main_buf.cursor_row = 0u;
                    term->main_buf.cursor_col = 0u;
                    term->main_buf.scroll_top = 0u;
                    term->main_buf.scroll_bottom = (uint16_t)(term->main_buf.viewport_rows - 1u);
                }
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_ESCAPE_INTERMEDIATE:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= 0x20u && b <= 0x2Fu) {
                if (p->intermediate_count < MS_TERM_MAX_INTERMEDIATES) {
                    p->intermediates[p->intermediate_count++] = b;
                }
            } else if (b >= 0x30u && b <= 0x7Eu) {
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_CSI_ENTRY:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= 0x20u && b <= 0x2Fu) {
                if (p->intermediate_count < MS_TERM_MAX_INTERMEDIATES) {
                    p->intermediates[p->intermediate_count++] = b;
                }
                p->state = MS_VT_CSI_INTERMEDIATE;
            } else if (b >= '0' && b <= '9') {
                p->param_count = 1u;
                p->params[0] = (uint16_t)(b - '0');
                p->param_has_value[0] = true;
                p->state = MS_VT_CSI_PARAM;
            } else if (b == ';') {
                p->param_count = 2u;
                p->state = MS_VT_CSI_PARAM;
            } else if (b == '?' || b == '>' || b == '<' || b == '=') {
                p->private_marker = b;
                p->state = MS_VT_CSI_PARAM;
            } else if (b == ':') {
                p->state = MS_VT_CSI_IGNORE;
            } else if (b >= 0x40u && b <= 0x7Eu) {
                ms_term_dispatch_csi(term, b);
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_CSI_PARAM:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= '0' && b <= '9') {
                if (p->param_count == 0u) {
                    p->param_count = 1u;
                }
                uint8_t idx = (uint8_t)(p->param_count - 1u);
                if (idx < MS_TERM_MAX_PARAMS) {
                    uint32_t v = (uint32_t)p->params[idx] * 10u + (uint32_t)(b - '0');
                    p->params[idx] = (v > 65535u) ? 65535u : (uint16_t)v;
                    p->param_has_value[idx] = true;
                }
            } else if (b == ';' || b == ':') {
                if (p->param_count == 0u) {
                    p->param_count = 1u;
                }
                if (p->param_count < MS_TERM_MAX_PARAMS) {
                    p->param_count += 1u;
                }
            } else if (b >= 0x20u && b <= 0x2Fu) {
                if (p->intermediate_count < MS_TERM_MAX_INTERMEDIATES) {
                    p->intermediates[p->intermediate_count++] = b;
                }
                p->state = MS_VT_CSI_INTERMEDIATE;
            } else if (b >= 0x3Cu && b <= 0x3Fu) {
                p->state = MS_VT_CSI_IGNORE;
            } else if (b >= 0x40u && b <= 0x7Eu) {
                ms_term_dispatch_csi(term, b);
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_CSI_INTERMEDIATE:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= 0x20u && b <= 0x2Fu) {
                if (p->intermediate_count < MS_TERM_MAX_INTERMEDIATES) {
                    p->intermediates[p->intermediate_count++] = b;
                }
            } else if (b >= 0x30u && b <= 0x3Fu) {
                p->state = MS_VT_CSI_IGNORE;
            } else if (b >= 0x40u && b <= 0x7Eu) {
                ms_term_dispatch_csi(term, b);
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_CSI_IGNORE:
            if (b < 0x20u) {
                ms_term_execute_c0(term, b);
            } else if (b >= 0x40u && b <= 0x7Eu) {
                p->state = MS_VT_GROUND;
            }
            break;

        case MS_VT_OSC_STRING:
            if (p->osc_esc_seen) {
                p->osc_esc_seen = false;
                if (b == '\\') {
                    ms_term_dispatch_osc(term);
                    p->state = MS_VT_GROUND;
                    break;
                }
                p->state = MS_VT_ESCAPE;
                break;
            }
            if (b == 0x07u) {
                ms_term_dispatch_osc(term);
                p->state = MS_VT_GROUND;
            } else if (b >= 0x20u && p->osc_len + 1u < MS_TERM_MAX_OSC_LEN) {
                p->osc_buf[p->osc_len++] = (char)b;
            }
            break;

        case MS_VT_DCS_ENTRY:
            if (b >= 0x30u && b <= 0x3Fu) {
                p->state = MS_VT_DCS_PARAM;
            } else if (b >= 0x40u && b <= 0x7Eu) {
                p->state = MS_VT_DCS_PASSTHROUGH;
            }
            break;

        case MS_VT_DCS_PARAM:
            if (b >= 0x40u && b <= 0x7Eu) {
                p->state = MS_VT_DCS_PASSTHROUGH;
            }
            break;

        case MS_VT_DCS_IGNORE:
        case MS_VT_DCS_PASSTHROUGH:
        case MS_VT_SOS_PM_APC_STRING:
            if (b == 0x9Cu) {
                p->state = MS_VT_GROUND;
            }
            break;
    }
}

void ms_term_process_bytes(MsTerminal *term, const uint8_t *data, size_t len) {
    for (size_t i = 0u; i < len; ++i) {
        ms_term_feed_byte(term, data[i]);
    }
}

/* ------------------------------------------------------------------------- */
/* Resize with Soft-Wrap Reflow                                              */
/* ------------------------------------------------------------------------- */

static uint16_t ms_term_row_trimmed_len(const MsTermRow *row) {
    if (row->wrapped) {
        return row->cols;
    }
    uint16_t len = row->cols;
    while (len > 0u && row->cells[len - 1u].ch == (uint32_t)' ' && row->cells[len - 1u].attrs == 0u) {
        len -= 1u;
    }
    return len;
}

bool ms_term_resize(MsTerminal *term, uint16_t new_cols, uint16_t new_rows) {
    if (new_cols == 0u || new_rows == 0u) {
        return false;
    }
    MsTermTextBuffer *old_buf = &term->main_buf;
    uint32_t scrollback = (old_buf->capacity > old_buf->viewport_rows)
        ? (old_buf->capacity - old_buf->viewport_rows)
        : MS_TERM_DEFAULT_SCROLLBACK;

    MsTermTextBuffer next;
    if (!ms_term_buffer_init(&next, new_cols, new_rows, scrollback, &term->scheme)) {
        return false;
    }

    /* Collect logical paragraphs from old_buf and re-wrap into next */
    MsTermCell blank = ms_term_blank_cell(&term->scheme);
    uint32_t out_row = 0u;
    uint32_t r = 0u;
    while (r < old_buf->total_rows) {
        /* Measure logical line spanning wrapped rows */
        uint32_t line_start = r;
        uint32_t total_cells = 0u;
        while (r < old_buf->total_rows) {
            const MsTermRow *row = ms_term_logical_row_const(old_buf, r);
            total_cells += ms_term_row_trimmed_len(row);
            r += 1u;
            if (!row->wrapped) {
                break;
            }
        }

        if (total_cells == 0u) {
            if (out_row < next.capacity) {
                ms_term_fill_row(&next.rows[out_row], blank);
                out_row += 1u;
            }
            continue;
        }

        uint16_t col = 0u;
        for (uint32_t src_r = line_start; src_r < r; ++src_r) {
            const MsTermRow *row = ms_term_logical_row_const(old_buf, src_r);
            uint16_t len = ms_term_row_trimmed_len(row);
            for (uint16_t c = 0u; c < len; ++c) {
                if (col >= new_cols) {
                    if (out_row < next.capacity) {
                        next.rows[out_row].wrapped = true;
                        out_row += 1u;
                    }
                    col = 0u;
                }
                if (out_row < next.capacity) {
                    next.rows[out_row].cells[col] = row->cells[c];
                }
                col += 1u;
            }
        }
        if (out_row < next.capacity) {
            next.rows[out_row].wrapped = false;
            out_row += 1u;
        }
    }

    next.total_rows = (out_row > new_rows) ? out_row : new_rows;
    next.cursor_row = (old_buf->cursor_row < new_rows)
        ? old_buf->cursor_row
        : (uint16_t)(new_rows - 1u);
    next.cursor_col = (old_buf->cursor_col < new_cols)
        ? old_buf->cursor_col
        : (uint16_t)(new_cols - 1u);

    ms_term_buffer_free(&term->main_buf);
    term->main_buf = next;

    ms_term_buffer_free(&term->alt_buf);
    return ms_term_buffer_init(&term->alt_buf, new_cols, new_rows, 0u, &term->scheme);
}

/* ------------------------------------------------------------------------- */
/* Text Selection & Extraction                                               */
/* ------------------------------------------------------------------------- */

void ms_term_set_selection(
    MsTerminal *term,
    int32_t start_row,
    int32_t start_col,
    int32_t end_row,
    int32_t end_col
) {
    term->has_selection = true;
    term->sel_start.row = start_row;
    term->sel_start.col = start_col;
    term->sel_end.row = end_row;
    term->sel_end.col = end_col;
}

void ms_term_clear_selection(MsTerminal *term) {
    term->has_selection = false;
}

static bool ms_term_cell_is_selected(const MsTerminal *term, int32_t row, int32_t col) {
    if (!term->has_selection) {
        return false;
    }
    MsTermSelectionAnchor a = term->sel_start;
    MsTermSelectionAnchor b = term->sel_end;
    if (a.row > b.row || (a.row == b.row && a.col > b.col)) {
        MsTermSelectionAnchor tmp = a;
        a = b;
        b = tmp;
    }
    if (row < a.row || row > b.row) {
        return false;
    }
    if (row == a.row && row == b.row) {
        return col >= a.col && col <= b.col;
    }
    if (row == a.row) {
        return col >= a.col;
    }
    if (row == b.row) {
        return col <= b.col;
    }
    return true;
}

size_t ms_term_extract_selected_text(const MsTerminal *term, char *out, size_t out_cap) {
    if (!term->has_selection || !out || out_cap == 0u) {
        return 0u;
    }
    const MsTermTextBuffer *buf = ms_term_active_buf_const(term);
    MsTermSelectionAnchor a = term->sel_start;
    MsTermSelectionAnchor b = term->sel_end;
    if (a.row > b.row || (a.row == b.row && a.col > b.col)) {
        MsTermSelectionAnchor tmp = a;
        a = b;
        b = tmp;
    }

    size_t pos = 0u;
    for (int32_t r = a.row; r <= b.row; ++r) {
        if (r < 0 || (uint32_t)r >= buf->total_rows) {
            continue;
        }
        const MsTermRow *row = ms_term_logical_row_const(buf, (uint32_t)r);
        int32_t c_start = (r == a.row) ? a.col : 0;
        int32_t c_end = (r == b.row) ? b.col : ((int32_t)buf->cols - 1);
        if (c_start < 0) c_start = 0;
        if (c_end >= (int32_t)buf->cols) c_end = (int32_t)buf->cols - 1;

        /* Trim trailing spaces on non-wrapped rows unless inside single-row range */
        if (r < b.row && !row->wrapped) {
            while (c_end >= c_start && row->cells[c_end].ch == (uint32_t)' ') {
                c_end -= 1;
            }
        }

        for (int32_t c = c_start; c <= c_end; ++c) {
            uint32_t cp = row->cells[c].ch;
            if (cp < 0x80u && pos + 1u < out_cap) {
                out[pos++] = (char)cp;
            }
        }
        if (r < b.row && !row->wrapped && pos + 1u < out_cap) {
            out[pos++] = '\n';
        }
    }
    out[pos] = '\0';
    return pos;
}

/* ------------------------------------------------------------------------- */
/* Software Atlas RGBA32 Renderer                                            */
/* ------------------------------------------------------------------------- */

static void ms_term_fill_rect(
    uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    uint8_t r,
    uint8_t g,
    uint8_t b,
    uint8_t a
) {
    if (w <= 0 || h <= 0) {
        return;
    }
    int32_t x0 = (x < 0) ? 0 : x;
    int32_t y0 = (y < 0) ? 0 : y;
    int32_t x1 = (x + w > (int32_t)width) ? (int32_t)width : (x + w);
    int32_t y1 = (y + h > (int32_t)height) ? (int32_t)height : (y + h);

    for (int32_t py = y0; py < y1; ++py) {
        for (int32_t px = x0; px < x1; ++px) {
            size_t off = ((size_t)py * (size_t)width + (size_t)px) * 4u;
            rgba[off + 0u] = r;
            rgba[off + 1u] = g;
            rgba[off + 2u] = b;
            rgba[off + 3u] = a;
        }
    }
}

void ms_term_render_rgba32(
    const MsTerminal *term,
    uint8_t *rgba,
    uint32_t width,
    uint32_t height,
    uint16_t cell_w,
    uint16_t cell_h
) {
    if (!rgba || width == 0u || height == 0u || cell_w == 0u || cell_h == 0u) {
        return;
    }

    /* 1. Clear full surface with terminal background */
    ms_term_fill_rect(
        rgba, width, height, 0, 0, (int32_t)width, (int32_t)height,
        term->scheme.background.r, term->scheme.background.g,
        term->scheme.background.b, 0xFFu
    );

    /* 2. Windows Terminal Mica tab strip */
    ms_term_fill_rect(
        rgba, width, height, 0, 0, (int32_t)width, (int32_t)MS_TERM_TAB_STRIP_HEIGHT,
        0x20u, 0x20u, 0x24u, 0xFFu
    );
    int32_t tab_x = 8;
    for (uint8_t t = 0u; t < term->tab_count; ++t) {
        bool active = (t == term->active_tab);
        uint8_t bg_r = active ? 0x2Du : 0x24u;
        uint8_t bg_g = active ? 0x2Du : 0x24u;
        uint8_t bg_b = active ? 0x32u : 0x29u;
        ms_term_fill_rect(rgba, width, height, tab_x, 6, 180, 28, bg_r, bg_g, bg_b, 0xFFu);
        tab_x += 184;
    }
    /* New tab '+' button and profile dropdown chevron */
    ms_term_fill_rect(rgba, width, height, tab_x + 4, 10, 22, 20, 0x2Cu, 0x2Cu, 0x32u, 0xFFu);
    ms_term_fill_rect(rgba, width, height, tab_x + 28, 10, 18, 20, 0x2Cu, 0x2Cu, 0x32u, 0xFFu);

    /* 3. Render visible cell grid */
    const MsTermTextBuffer *buf = ms_term_active_buf_const(term);
    uint32_t history = ms_term_history_len(buf);
    uint32_t clamped_scroll = (buf->scroll_offset > history) ? history : buf->scroll_offset;
    uint32_t top_logical = history - clamped_scroll;

    int32_t grid_y0 = (int32_t)MS_TERM_TAB_STRIP_HEIGHT + 4;
    int32_t grid_x0 = 6;

    for (uint16_t vr = 0u; vr < buf->viewport_rows; ++vr) {
        uint32_t logical_r = top_logical + vr;
        if (logical_r >= buf->total_rows) {
            break;
        }
        const MsTermRow *row = ms_term_logical_row_const(buf, logical_r);
        int32_t py = grid_y0 + (int32_t)vr * (int32_t)cell_h;
        if (py >= (int32_t)height) {
            break;
        }

        for (uint16_t c = 0u; c < buf->cols; ++c) {
            const MsTermCell *cell = &row->cells[c];
            int32_t px = grid_x0 + (int32_t)c * (int32_t)cell_w;
            if (px >= (int32_t)width - (int32_t)MS_TERM_SCROLLBAR_WIDTH) {
                break;
            }

            uint8_t fg[4];
            uint8_t bg[4];
            memcpy(fg, cell->fg, 4u);
            memcpy(bg, cell->bg, 4u);

            if ((cell->attrs & MS_ATTR_INVERSE) != 0u) {
                uint8_t tmp[4];
                memcpy(tmp, fg, 4u);
                memcpy(fg, bg, 4u);
                memcpy(bg, tmp, 4u);
            }
            if (ms_term_cell_is_selected(term, (int32_t)logical_r, (int32_t)c)) {
                bg[0] = term->scheme.selection_bg.r;
                bg[1] = term->scheme.selection_bg.g;
                bg[2] = term->scheme.selection_bg.b;
                bg[3] = 0xFFu;
            }

            ms_term_fill_rect(
                rgba, width, height, px, py, (int32_t)cell_w, (int32_t)cell_h,
                bg[0], bg[1], bg[2], 0xFFu
            );

            if ((cell->attrs & MS_ATTR_UNDERLINE) != 0u) {
                ms_term_fill_rect(
                    rgba, width, height, px, py + (int32_t)cell_h - 2, (int32_t)cell_w, 1,
                    fg[0], fg[1], fg[2], 0xFFu
                );
            }
            if ((cell->attrs & MS_ATTR_STRIKETHROUGH) != 0u) {
                ms_term_fill_rect(
                    rgba, width, height, px, py + (int32_t)cell_h / 2, (int32_t)cell_w, 1,
                    fg[0], fg[1], fg[2], 0xFFu
                );
            }
        }
    }

    /* 4. Cursor overlay (when scrolled to live viewport) */
    if (term->cursor_visible && (!term->cursor_blink || term->cursor_blink_on) && clamped_scroll == 0u) {
        int32_t cx = grid_x0 + (int32_t)buf->cursor_col * (int32_t)cell_w;
        int32_t cy = grid_y0 + (int32_t)buf->cursor_row * (int32_t)cell_h;
        MsTermRgba cc = term->scheme.cursor_color;
        switch (term->cursor_shape) {
            case MS_CURSOR_BAR:
                ms_term_fill_rect(rgba, width, height, cx, cy, 2, (int32_t)cell_h, cc.r, cc.g, cc.b, 0xFFu);
                break;
            case MS_CURSOR_VINTAGE:
                ms_term_fill_rect(rgba, width, height, cx, cy + (int32_t)cell_h - 4, (int32_t)cell_w, 4, cc.r, cc.g, cc.b, 0xFFu);
                break;
            case MS_CURSOR_UNDERSCORE:
                ms_term_fill_rect(rgba, width, height, cx, cy + (int32_t)cell_h - 2, (int32_t)cell_w, 2, cc.r, cc.g, cc.b, 0xFFu);
                break;
            case MS_CURSOR_FILLED_BOX:
                ms_term_fill_rect(rgba, width, height, cx, cy, (int32_t)cell_w, (int32_t)cell_h, cc.r, cc.g, cc.b, 0xFFu);
                break;
            case MS_CURSOR_EMPTY_BOX:
                ms_term_fill_rect(rgba, width, height, cx, cy, (int32_t)cell_w, 1, cc.r, cc.g, cc.b, 0xFFu);
                ms_term_fill_rect(rgba, width, height, cx, cy + (int32_t)cell_h - 1, (int32_t)cell_w, 1, cc.r, cc.g, cc.b, 0xFFu);
                ms_term_fill_rect(rgba, width, height, cx, cy, 1, (int32_t)cell_h, cc.r, cc.g, cc.b, 0xFFu);
                ms_term_fill_rect(rgba, width, height, cx + (int32_t)cell_w - 1, cy, 1, (int32_t)cell_h, cc.r, cc.g, cc.b, 0xFFu);
                break;
        }
    }

    /* 5. Scrollbar track and thumb */
    int32_t sb_x = (int32_t)width - (int32_t)MS_TERM_SCROLLBAR_WIDTH;
    int32_t sb_y = (int32_t)MS_TERM_TAB_STRIP_HEIGHT;
    int32_t sb_h = (int32_t)height - sb_y;
    if (sb_x > 0 && sb_h > 0) {
        ms_term_fill_rect(rgba, width, height, sb_x, sb_y, (int32_t)MS_TERM_SCROLLBAR_WIDTH, sb_h,
                          0x18u, 0x18u, 0x1Cu, 0xFFu);
        uint32_t total = (buf->total_rows > 0u) ? buf->total_rows : 1u;
        int32_t thumb_h = (int32_t)(((uint64_t)buf->viewport_rows * (uint64_t)sb_h) / total);
        if (thumb_h < 20) thumb_h = 20;
        if (thumb_h > sb_h) thumb_h = sb_h;
        int32_t travel = sb_h - thumb_h;
        int32_t thumb_y = sb_y + travel;
        if (history > 0u) {
            thumb_y = sb_y + (int32_t)(((uint64_t)(history - clamped_scroll) * (uint64_t)travel) / history);
        }
        ms_term_fill_rect(rgba, width, height, sb_x + 2, thumb_y, (int32_t)MS_TERM_SCROLLBAR_WIDTH - 4,
                          thumb_h, 0x5Au, 0x5Au, 0x62u, 0xFFu);
    }
}
