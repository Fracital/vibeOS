/*
 * Reference C11 decompilation of Windows 11 Tabbed UWP Notepad (Notepad.exe).
 * Package: Microsoft.WindowsNotepad_8wekyb3d8bbwe (version 11.2405.13.0, x64, WinUI 3 / Mica).
 *
 * Self-contained C11 source modeling:
 *  - Win32 / UWP command IDs, dialog IDs, and control IDs
 *  - Mica tab strip (+ new tab, unsaved dot indicator, per-tab close button, caption buttons)
 *  - Menu bar (File, Edit, View) and Settings gear button
 *  - Floating Find / Replace bar (compact and expanded modes, Match case, Wrap around)
 *  - Multi-tab document state (cursor Ln/Col, char count, zoom, EOL, encoding, undo/redo)
 *  - Settings overlay, Go To Line dialog, Unsaved Changes prompt, and About dialog
 *  - Layout geometry calculation, hit-testing, and WndProc command/input dispatch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* PE / Package metadata constants                                           */
/* ------------------------------------------------------------------------- */

#define UWP_NOTEPAD_PE_FILE_NAME       "Notepad.exe"
#define UWP_NOTEPAD_PACKAGE_FAMILY     "Microsoft.WindowsNotepad_8wekyb3d8bbwe"
#define UWP_NOTEPAD_FILE_VERSION       "11.2405.13.0"
#define UWP_NOTEPAD_CLASS_FRAME        "Notepad"
#define UWP_NOTEPAD_CLASS_TAB_STRIP    "NotepadTabStrip"
#define UWP_NOTEPAD_CLASS_RICHEDIT     "RichEditD2DPT"

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

#define UWP_WM_CLOSE                   0x0010u
#define UWP_WM_SIZE                    0x0005u
#define UWP_WM_KEYDOWN                 0x0100u
#define UWP_WM_CHAR                    0x0102u
#define UWP_WM_COMMAND                 0x0111u
#define UWP_WM_LBUTTONDOWN             0x0201u

/* ------------------------------------------------------------------------- */
/* Win32 virtual key constants                                               */
/* ------------------------------------------------------------------------- */

#define UWP_VK_BACK                    0x08u
#define UWP_VK_TAB                     0x09u
#define UWP_VK_RETURN                  0x0Du
#define UWP_VK_ESCAPE                  0x1Bu
#define UWP_VK_LEFT                    0x25u
#define UWP_VK_UP                      0x26u
#define UWP_VK_RIGHT                   0x27u
#define UWP_VK_DOWN                    0x28u
#define UWP_VK_DELETE                  0x2Eu
#define UWP_VK_F3                      0x72u
#define UWP_VK_F5                      0x74u

/* ------------------------------------------------------------------------- */
/* Command IDs (WM_COMMAND dispatch)                                         */
/* ------------------------------------------------------------------------- */

/* File menu */
#define IDM_FILE_NEW_TAB               1001u
#define IDM_FILE_NEW_WINDOW            1002u
#define IDM_FILE_OPEN                  1003u
#define IDM_FILE_SAVE                  1004u
#define IDM_FILE_SAVE_AS               1005u
#define IDM_FILE_SAVE_ALL              1006u
#define IDM_FILE_PAGE_SETUP            1007u
#define IDM_FILE_PRINT                 1008u
#define IDM_FILE_CLOSE_TAB             1009u
#define IDM_FILE_CLOSE_WINDOW          1010u
#define IDM_FILE_EXIT                  1011u
#define IDM_TAB_NEXT                   1012u
#define IDM_TAB_PREV                   1013u

/* Edit menu */
#define IDM_EDIT_UNDO                  2001u
#define IDM_EDIT_REDO                  2002u
#define IDM_EDIT_CUT                   2003u
#define IDM_EDIT_COPY                  2004u
#define IDM_EDIT_PASTE                 2005u
#define IDM_EDIT_DELETE                2006u
#define IDM_EDIT_FIND                  2007u
#define IDM_EDIT_FIND_NEXT             2008u
#define IDM_EDIT_FIND_PREV             2009u
#define IDM_EDIT_REPLACE               2010u
#define IDM_EDIT_GOTO                  2011u
#define IDM_EDIT_SELECT_ALL            2012u
#define IDM_EDIT_TIME_DATE             2013u
#define IDM_EDIT_FONT                  2014u

/* View menu */
#define IDM_VIEW_ZOOM_IN               3001u
#define IDM_VIEW_ZOOM_OUT              3002u
#define IDM_VIEW_ZOOM_RESTORE          3003u
#define IDM_VIEW_STATUS_BAR            3004u
#define IDM_VIEW_WORD_WRAP             3005u

/* Settings, Theme, EOL, Encoding, About */
#define IDM_OPEN_SETTINGS              4001u
#define IDM_CLOSE_SETTINGS             4002u
#define IDM_THEME_LIGHT                4010u
#define IDM_THEME_DARK                 4011u
#define IDM_THEME_SYSTEM               4012u
#define IDM_EOL_CRLF                   4020u
#define IDM_EOL_LF                     4021u
#define IDM_EOL_CR                     4022u
#define IDM_ENC_UTF8                   4030u
#define IDM_ENC_UTF8_BOM               4031u
#define IDM_ENC_UTF16_LE               4032u
#define IDM_ENC_UTF16_BE               4033u
#define IDM_ENC_ANSI                   4034u
#define IDM_ABOUT                      4040u

/* ------------------------------------------------------------------------- */
/* Dialog and Control IDs                                                    */
/* ------------------------------------------------------------------------- */

#define IDD_FIND_REPLACE               5001u
#define IDD_GOTO_LINE                  5002u
#define IDD_SETTINGS_PAGE              5003u
#define IDD_UNSAVED_PROMPT             5004u
#define IDD_ABOUT_NOTEPAD              5005u

#define ID_NONE                        0u
#define ID_OK                          1u
#define ID_CANCEL                      2u

/* Mica Tab Strip controls */
#define ID_TAB_ADD_BTN                 6001u
#define ID_TAB_ITEM_BASE               6100u
#define ID_TAB_CLOSE_BASE              6200u

/* Menu bar and caption controls */
#define ID_MENU_FILE                   6301u
#define ID_MENU_EDIT                   6302u
#define ID_MENU_VIEW                   6303u
#define ID_BTN_SETTINGS_GEAR           6304u
#define ID_CAPTION_MINIMIZE            6310u
#define ID_CAPTION_MAXIMIZE            6311u
#define ID_CAPTION_CLOSE               6312u

/* Editor surface */
#define ID_EDITOR_CANVAS               6401u

/* Floating Find / Replace bar controls */
#define ID_FIND_EDIT                   6501u
#define ID_FIND_PREV_BTN               6502u
#define ID_FIND_NEXT_BTN               6503u
#define ID_FIND_EXPAND_REPLACE_BTN     6504u
#define ID_FIND_CLOSE_BTN              6505u
#define ID_FIND_MATCH_CASE             6506u
#define ID_FIND_WRAP_AROUND            6507u
#define ID_REPLACE_EDIT                6508u
#define ID_REPLACE_ONE_BTN             6509u
#define ID_REPLACE_ALL_BTN             6510u

/* Status bar segments */
#define ID_STATUS_LN_COL               6601u
#define ID_STATUS_CHAR_COUNT           6602u
#define ID_STATUS_ZOOM                 6603u
#define ID_STATUS_EOL                  6604u
#define ID_STATUS_ENCODING             6605u

/* Go To Line dialog controls */
#define ID_GOTO_LINE_EDIT              6701u
#define ID_GOTO_OK_BTN                 6702u
#define ID_GOTO_CANCEL_BTN             6703u

/* Settings page controls */
#define ID_SETTINGS_BACK_BTN           6801u
#define ID_SETTINGS_THEME_COMBO        6802u
#define ID_SETTINGS_FONT_FAMILY        6803u
#define ID_SETTINGS_FONT_STYLE         6804u
#define ID_SETTINGS_FONT_SIZE          6805u
#define ID_SETTINGS_WORD_WRAP_TOGGLE   6806u
#define ID_SETTINGS_STATUS_BAR_TOGGLE  6807u
#define ID_SETTINGS_OPENING_BEHAVIOR   6808u

/* Unsaved Changes prompt controls */
#define ID_UNSAVED_SAVE_BTN            6901u
#define ID_UNSAVED_DONTSAVE_BTN        6902u
#define ID_UNSAVED_CANCEL_BTN          6903u

/* ------------------------------------------------------------------------- */
/* Layout geometry constants (pixels at 100% DPI, Win11 Fluent / Mica)       */
/* ------------------------------------------------------------------------- */

#define UWP_MAX_TABS                   16
#define UWP_TEXT_CAPACITY              4096
#define UWP_TITLE_CAPACITY             128
#define UWP_QUERY_CAPACITY             128

#define UWP_TAB_STRIP_HEIGHT           40
#define UWP_MENU_BAR_HEIGHT            32
#define UWP_STATUS_BAR_HEIGHT          28
#define UWP_APP_ICON_PAD_LEFT          12
#define UWP_APP_ICON_WIDTH             28
#define UWP_TAB_MIN_WIDTH              120
#define UWP_TAB_MAX_WIDTH              240
#define UWP_TAB_HEIGHT                 32
#define UWP_TAB_TOP_MARGIN             8
#define UWP_TAB_GAP                    4
#define UWP_TAB_CLOSE_SIZE             20
#define UWP_ADD_BTN_SIZE               28
#define UWP_CAPTION_BTN_WIDTH          46
#define UWP_MENU_ITEM_WIDTH            48
#define UWP_SETTINGS_GEAR_SIZE         28
#define UWP_FIND_BAR_WIDTH             420
#define UWP_FIND_BAR_HEIGHT_COMPACT    46
#define UWP_FIND_BAR_HEIGHT_REPLACE    86
#define UWP_FIND_BAR_MARGIN_RIGHT      16
#define UWP_FIND_BAR_MARGIN_TOP        8
#define UWP_ZOOM_MIN                   10
#define UWP_ZOOM_MAX                   500
#define UWP_ZOOM_STEP                  10
#define UWP_ZOOM_DEFAULT               100

/* ------------------------------------------------------------------------- */
/* Core structs and enums                                                    */
/* ------------------------------------------------------------------------- */

typedef struct UwpRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} UwpRect;

typedef enum UwpThemeMode {
    UWP_THEME_LIGHT  = 0,
    UWP_THEME_DARK   = 1,
    UWP_THEME_SYSTEM = 2
} UwpThemeMode;

typedef enum UwpEolMode {
    UWP_EOL_CRLF = 0,
    UWP_EOL_LF   = 1,
    UWP_EOL_CR   = 2
} UwpEolMode;

typedef enum UwpEncoding {
    UWP_ENC_UTF8     = 0,
    UWP_ENC_UTF8_BOM = 1,
    UWP_ENC_UTF16_LE = 2,
    UWP_ENC_UTF16_BE = 3,
    UWP_ENC_ANSI     = 4
} UwpEncoding;

typedef enum UwpActiveMenu {
    UWP_MENU_NONE = 0,
    UWP_MENU_FILE = 1,
    UWP_MENU_EDIT = 2,
    UWP_MENU_VIEW = 3
} UwpActiveMenu;

typedef struct UwpNotepadTab {
    uint32_t    tab_id;
    char        title[UWP_TITLE_CAPACITY];
    char        file_path[UWP_TITLE_CAPACITY];
    char        text[UWP_TEXT_CAPACITY];
    size_t      text_len;
    char        undo_text[UWP_TEXT_CAPACITY];
    size_t      undo_len;
    bool        has_undo;
    char        redo_text[UWP_TEXT_CAPACITY];
    size_t      redo_len;
    bool        has_redo;
    bool        dirty;
    size_t      cursor_pos;
    size_t      sel_start;
    size_t      sel_end;
    uint32_t    line;
    uint32_t    col;
    UwpEolMode  eol;
    UwpEncoding encoding;
    int32_t     zoom_pct;
} UwpNotepadTab;

typedef struct UwpNotepadLayout {
    int32_t width;
    int32_t height;
    UwpRect tab_strip;
    UwpRect tab_rects[UWP_MAX_TABS];
    UwpRect tab_close_rects[UWP_MAX_TABS];
    size_t  tab_count;
    UwpRect add_tab_btn;
    UwpRect caption_min;
    UwpRect caption_max;
    UwpRect caption_close;
    UwpRect menu_bar;
    UwpRect menu_file;
    UwpRect menu_edit;
    UwpRect menu_view;
    UwpRect settings_gear;
    UwpRect editor;
    UwpRect find_overlay;
    UwpRect find_expand_btn;
    UwpRect find_input;
    UwpRect find_prev_btn;
    UwpRect find_next_btn;
    UwpRect find_close_btn;
    UwpRect replace_input;
    UwpRect replace_one_btn;
    UwpRect replace_all_btn;
    UwpRect find_match_case_btn;
    UwpRect find_wrap_btn;
    UwpRect status_bar;
    UwpRect status_ln_col;
    UwpRect status_chars;
    UwpRect status_zoom;
    UwpRect status_eol;
    UwpRect status_encoding;
    UwpRect settings_back_btn;
} UwpNotepadLayout;

typedef struct UwpNotepadState {
    int32_t       client_width;
    int32_t       client_height;
    UwpNotepadTab tabs[UWP_MAX_TABS];
    size_t        tab_count;
    size_t        active_tab;
    uint32_t      next_tab_id;

    bool          word_wrap;
    bool          status_bar_visible;
    UwpThemeMode  theme_mode;
    char          font_family[64];
    char          font_style[32];
    int32_t       font_size;
    bool          open_previous_session;

    UwpActiveMenu active_menu;
    bool          settings_open;
    bool          goto_open;
    bool          about_open;
    bool          has_unsaved_prompt;
    size_t        unsaved_prompt_tab;
    bool          should_close;
    bool          is_maximized;
    bool          is_minimized;

    bool          find_open;
    bool          replace_expanded;
    char          find_query[UWP_QUERY_CAPACITY];
    char          replace_query[UWP_QUERY_CAPACITY];
    bool          match_case;
    bool          wrap_around;
    uint32_t      match_count;
    int32_t       active_match_idx;

    char          clipboard[UWP_TEXT_CAPACITY];
    size_t        clipboard_len;
} UwpNotepadState;

/* ------------------------------------------------------------------------- */
/* Geometry helpers                                                          */
/* ------------------------------------------------------------------------- */

static bool uwp_rect_contains(UwpRect r, int32_t px, int32_t py) {
    return r.w > 0 && r.h > 0 &&
           px >= r.x && py >= r.y &&
           px < (r.x + r.w) && py < (r.y + r.h);
}

static UwpRect uwp_rect_make(int32_t x, int32_t y, int32_t w, int32_t h) {
    UwpRect r;
    r.x = x;
    r.y = y;
    r.w = w > 0 ? w : 0;
    r.h = h > 0 ? h : 0;
    return r;
}

static char uwp_ascii_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static bool uwp_mem_eq(const char *a, const char *b, size_t len, bool match_case) {
    size_t i;
    for (i = 0; i < len; ++i) {
        char ca = match_case ? a[i] : uwp_ascii_lower(a[i]);
        char cb = match_case ? b[i] : uwp_ascii_lower(b[i]);
        if (ca != cb) {
            return false;
        }
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* Document cursor & search helpers                                          */
/* ------------------------------------------------------------------------- */

static void uwp_tab_recompute_cursor(UwpNotepadTab *tab) {
    uint32_t line = 1;
    uint32_t col = 1;
    size_t i;
    if (tab->cursor_pos > tab->text_len) {
        tab->cursor_pos = tab->text_len;
    }
    for (i = 0; i < tab->cursor_pos; ++i) {
        if (tab->text[i] == '\n') {
            line += 1;
            col = 1;
        } else if (tab->text[i] != '\r') {
            col += 1;
        }
    }
    tab->line = line;
    tab->col = col;
}

static void uwp_tab_push_undo(UwpNotepadTab *tab) {
    memcpy(tab->undo_text, tab->text, tab->text_len + 1);
    tab->undo_len = tab->text_len;
    tab->has_undo = true;
    tab->has_redo = false;
    tab->redo_len = 0;
    tab->redo_text[0] = '\0';
}

static void uwp_tab_init(UwpNotepadTab *tab, uint32_t tab_id, const char *title) {
    memset(tab, 0, sizeof(*tab));
    tab->tab_id = tab_id;
    snprintf(tab->title, sizeof(tab->title), "%s", title ? title : "Untitled");
    tab->line = 1;
    tab->col = 1;
    tab->eol = UWP_EOL_CRLF;
    tab->encoding = UWP_ENC_UTF8;
    tab->zoom_pct = UWP_ZOOM_DEFAULT;
}

void uwp_notepad_recount_matches(UwpNotepadState *st) {
    UwpNotepadTab *tab;
    size_t qlen;
    size_t i;
    uint32_t count = 0;

    st->match_count = 0;
    st->active_match_idx = -1;
    if (st->tab_count == 0) {
        return;
    }
    qlen = strlen(st->find_query);
    if (qlen == 0) {
        return;
    }
    tab = &st->tabs[st->active_tab];
    if (tab->text_len < qlen) {
        return;
    }
    for (i = 0; i + qlen <= tab->text_len; ++i) {
        if (uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
            if (tab->sel_start == i && tab->sel_end == i + qlen) {
                st->active_match_idx = (int32_t)count;
            }
            count += 1;
            i += qlen - 1;
        }
    }
    st->match_count = count;
}

bool uwp_notepad_find_next(UwpNotepadState *st, bool forward) {
    UwpNotepadTab *tab;
    size_t qlen;
    size_t start;
    size_t i;
    bool found = false;
    size_t match_pos = 0;

    if (st->tab_count == 0) {
        return false;
    }
    qlen = strlen(st->find_query);
    if (qlen == 0) {
        return false;
    }
    tab = &st->tabs[st->active_tab];
    if (tab->text_len < qlen) {
        return false;
    }

    if (forward) {
        start = tab->sel_end > tab->sel_start ? tab->sel_end : tab->cursor_pos;
        if (start > tab->text_len) {
            start = tab->text_len;
        }
        for (i = start; i + qlen <= tab->text_len; ++i) {
            if (uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
                match_pos = i;
                found = true;
                break;
            }
        }
        if (!found && st->wrap_around) {
            for (i = 0; i < start && i + qlen <= tab->text_len; ++i) {
                if (uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
                    match_pos = i;
                    found = true;
                    break;
                }
            }
        }
    } else {
        start = tab->sel_start;
        if (start > 0) {
            i = start;
            while (i > 0) {
                i -= 1;
                if (i + qlen <= tab->text_len &&
                    uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
                    match_pos = i;
                    found = true;
                    break;
                }
            }
        }
        if (!found && st->wrap_around) {
            i = tab->text_len - qlen + 1;
            while (i > 0) {
                i -= 1;
                if (uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
                    match_pos = i;
                    found = true;
                    break;
                }
            }
        }
    }

    if (found) {
        tab->sel_start = match_pos;
        tab->sel_end = match_pos + qlen;
        tab->cursor_pos = match_pos + qlen;
        uwp_tab_recompute_cursor(tab);
    }
    uwp_notepad_recount_matches(st);
    return found;
}

bool uwp_notepad_replace_one(UwpNotepadState *st) {
    UwpNotepadTab *tab;
    size_t qlen;
    size_t rlen;
    size_t sel_len;
    size_t tail_len;

    if (st->tab_count == 0) {
        return false;
    }
    qlen = strlen(st->find_query);
    rlen = strlen(st->replace_query);
    if (qlen == 0) {
        return false;
    }
    tab = &st->tabs[st->active_tab];
    sel_len = tab->sel_end >= tab->sel_start ? (tab->sel_end - tab->sel_start) : 0;
    if (sel_len != qlen ||
        !uwp_mem_eq(&tab->text[tab->sel_start], st->find_query, qlen, st->match_case)) {
        if (!uwp_notepad_find_next(st, true)) {
            return false;
        }
    }

    if (tab->text_len - qlen + rlen >= UWP_TEXT_CAPACITY) {
        return false;
    }
    uwp_tab_push_undo(tab);
    tail_len = tab->text_len - tab->sel_end;
    memmove(&tab->text[tab->sel_start + rlen], &tab->text[tab->sel_end], tail_len + 1);
    if (rlen > 0) {
        memcpy(&tab->text[tab->sel_start], st->replace_query, rlen);
    }
    tab->text_len = tab->text_len - qlen + rlen;
    tab->sel_end = tab->sel_start + rlen;
    tab->cursor_pos = tab->sel_end;
    tab->dirty = true;
    uwp_tab_recompute_cursor(tab);
    uwp_notepad_recount_matches(st);
    return true;
}

uint32_t uwp_notepad_replace_all(UwpNotepadState *st) {
    UwpNotepadTab *tab;
    size_t qlen;
    size_t rlen;
    char out[UWP_TEXT_CAPACITY];
    size_t out_len = 0;
    size_t i = 0;
    uint32_t replaced = 0;

    if (st->tab_count == 0) {
        return 0;
    }
    qlen = strlen(st->find_query);
    rlen = strlen(st->replace_query);
    if (qlen == 0) {
        return 0;
    }
    tab = &st->tabs[st->active_tab];

    while (i < tab->text_len) {
        if (i + qlen <= tab->text_len &&
            uwp_mem_eq(&tab->text[i], st->find_query, qlen, st->match_case)) {
            if (out_len + rlen >= UWP_TEXT_CAPACITY) {
                break;
            }
            if (rlen > 0) {
                memcpy(&out[out_len], st->replace_query, rlen);
            }
            out_len += rlen;
            i += qlen;
            replaced += 1;
        } else {
            if (out_len + 1 >= UWP_TEXT_CAPACITY) {
                break;
            }
            out[out_len++] = tab->text[i++];
        }
    }
    out[out_len] = '\0';

    if (replaced > 0) {
        uwp_tab_push_undo(tab);
        memcpy(tab->text, out, out_len + 1);
        tab->text_len = out_len;
        tab->sel_start = out_len;
        tab->sel_end = out_len;
        tab->cursor_pos = out_len;
        tab->dirty = true;
        uwp_tab_recompute_cursor(tab);
    }
    uwp_notepad_recount_matches(st);
    return replaced;
}

/* ------------------------------------------------------------------------- */
/* Initialization and tab operations                                         */
/* ------------------------------------------------------------------------- */

void uwp_notepad_init(UwpNotepadState *st, int32_t width, int32_t height) {
    memset(st, 0, sizeof(*st));
    st->client_width = width > 0 ? width : 960;
    st->client_height = height > 0 ? height : 640;
    st->next_tab_id = 1;
    uwp_tab_init(&st->tabs[0], st->next_tab_id++, "Untitled");
    st->tab_count = 1;
    st->active_tab = 0;
    st->word_wrap = true;
    st->status_bar_visible = true;
    st->theme_mode = UWP_THEME_LIGHT;
    snprintf(st->font_family, sizeof(st->font_family), "%s", "Consolas");
    snprintf(st->font_style, sizeof(st->font_style), "%s", "Regular");
    st->font_size = 11;
    st->open_previous_session = true;
    st->wrap_around = true;
    st->active_match_idx = -1;
}

bool uwp_notepad_new_tab(UwpNotepadState *st, const char *title) {
    if (st->tab_count >= UWP_MAX_TABS) {
        return false;
    }
    uwp_tab_init(&st->tabs[st->tab_count], st->next_tab_id++, title ? title : "Untitled");
    st->active_tab = st->tab_count;
    st->tab_count += 1;
    st->active_menu = UWP_MENU_NONE;
    st->settings_open = false;
    uwp_notepad_recount_matches(st);
    return true;
}

bool uwp_notepad_force_close_tab(UwpNotepadState *st, size_t idx) {
    size_t i;
    if (idx >= st->tab_count) {
        return false;
    }
    for (i = idx; i + 1 < st->tab_count; ++i) {
        st->tabs[i] = st->tabs[i + 1];
    }
    st->tab_count -= 1;
    if (st->tab_count == 0) {
        uwp_tab_init(&st->tabs[0], st->next_tab_id++, "Untitled");
        st->tab_count = 1;
        st->active_tab = 0;
    } else if (st->active_tab >= st->tab_count) {
        st->active_tab = st->tab_count - 1;
    }
    st->has_unsaved_prompt = false;
    uwp_notepad_recount_matches(st);
    return true;
}

bool uwp_notepad_request_close_tab(UwpNotepadState *st, size_t idx) {
    if (idx >= st->tab_count) {
        return false;
    }
    if (st->tabs[idx].dirty) {
        st->has_unsaved_prompt = true;
        st->unsaved_prompt_tab = idx;
        return false;
    }
    return uwp_notepad_force_close_tab(st, idx);
}

bool uwp_notepad_insert_text(UwpNotepadState *st, const char *s) {
    UwpNotepadTab *tab;
    size_t slen;
    size_t sel_len;
    size_t tail_len;

    if (st->tab_count == 0 || !s) {
        return false;
    }
    slen = strlen(s);
    if (slen == 0) {
        return true;
    }
    tab = &st->tabs[st->active_tab];
    sel_len = tab->sel_end >= tab->sel_start ? (tab->sel_end - tab->sel_start) : 0;
    if (tab->text_len - sel_len + slen >= UWP_TEXT_CAPACITY) {
        return false;
    }
    uwp_tab_push_undo(tab);
    if (sel_len > 0) {
        tail_len = tab->text_len - tab->sel_end;
        memmove(&tab->text[tab->sel_start + slen], &tab->text[tab->sel_end], tail_len + 1);
        memcpy(&tab->text[tab->sel_start], s, slen);
        tab->text_len = tab->text_len - sel_len + slen;
        tab->cursor_pos = tab->sel_start + slen;
    } else {
        tail_len = tab->text_len - tab->cursor_pos;
        memmove(&tab->text[tab->cursor_pos + slen], &tab->text[tab->cursor_pos], tail_len + 1);
        memcpy(&tab->text[tab->cursor_pos], s, slen);
        tab->text_len += slen;
        tab->cursor_pos += slen;
    }
    tab->sel_start = tab->cursor_pos;
    tab->sel_end = tab->cursor_pos;
    tab->dirty = true;
    uwp_tab_recompute_cursor(tab);
    uwp_notepad_recount_matches(st);
    return true;
}

bool uwp_notepad_goto_line(UwpNotepadState *st, uint32_t target_line) {
    UwpNotepadTab *tab;
    uint32_t line = 1;
    size_t i;

    if (st->tab_count == 0 || target_line == 0) {
        return false;
    }
    tab = &st->tabs[st->active_tab];
    if (target_line == 1) {
        tab->cursor_pos = 0;
        tab->sel_start = 0;
        tab->sel_end = 0;
        uwp_tab_recompute_cursor(tab);
        st->goto_open = false;
        return true;
    }
    for (i = 0; i < tab->text_len; ++i) {
        if (tab->text[i] == '\n') {
            line += 1;
            if (line == target_line) {
                tab->cursor_pos = i + 1;
                tab->sel_start = tab->cursor_pos;
                tab->sel_end = tab->cursor_pos;
                uwp_tab_recompute_cursor(tab);
                st->goto_open = false;
                return true;
            }
        }
    }
    return false;
}

/* ------------------------------------------------------------------------- */
/* Layout geometry computation (exact 1:1 with Rust port)                    */
/* ------------------------------------------------------------------------- */

void uwp_notepad_compute_layout(const UwpNotepadState *st, UwpNotepadLayout *out) {
    int32_t w = st->client_width > 320 ? st->client_width : 320;
    int32_t h = st->client_height > 200 ? st->client_height : 200;
    int32_t caption_total_w = UWP_CAPTION_BTN_WIDTH * 3;
    int32_t tabs_start_x = UWP_APP_ICON_PAD_LEFT + UWP_APP_ICON_WIDTH + 8;
    int32_t tabs_avail_w = w - tabs_start_x - caption_total_w - UWP_ADD_BTN_SIZE - 16;
    int32_t tab_w = UWP_TAB_MAX_WIDTH;
    int32_t cur_x = tabs_start_x;
    int32_t editor_top = UWP_TAB_STRIP_HEIGHT + UWP_MENU_BAR_HEIGHT;
    int32_t status_h = st->status_bar_visible ? UWP_STATUS_BAR_HEIGHT : 0;
    int32_t editor_h = h - editor_top - status_h;
    size_t i;

    memset(out, 0, sizeof(*out));
    out->width = w;
    out->height = h;
    out->tab_count = st->tab_count;

    /* 1. Mica Tab Strip */
    out->tab_strip = uwp_rect_make(0, 0, w, UWP_TAB_STRIP_HEIGHT);

    if (st->tab_count > 0 && tabs_avail_w > 0) {
        int32_t per_tab = (tabs_avail_w - (int32_t)(st->tab_count - 1) * UWP_TAB_GAP) /
                          (int32_t)st->tab_count;
        if (per_tab < UWP_TAB_MIN_WIDTH) {
            per_tab = UWP_TAB_MIN_WIDTH;
        }
        if (per_tab > UWP_TAB_MAX_WIDTH) {
            per_tab = UWP_TAB_MAX_WIDTH;
        }
        tab_w = per_tab;
    }

    for (i = 0; i < st->tab_count && i < UWP_MAX_TABS; ++i) {
        out->tab_rects[i] = uwp_rect_make(cur_x, UWP_TAB_TOP_MARGIN, tab_w, UWP_TAB_HEIGHT);
        out->tab_close_rects[i] = uwp_rect_make(
            cur_x + tab_w - UWP_TAB_CLOSE_SIZE - 6,
            UWP_TAB_TOP_MARGIN + (UWP_TAB_HEIGHT - UWP_TAB_CLOSE_SIZE) / 2,
            UWP_TAB_CLOSE_SIZE,
            UWP_TAB_CLOSE_SIZE
        );
        cur_x += tab_w + UWP_TAB_GAP;
    }

    out->add_tab_btn = uwp_rect_make(
        cur_x + 2,
        UWP_TAB_TOP_MARGIN + (UWP_TAB_HEIGHT - UWP_ADD_BTN_SIZE) / 2,
        UWP_ADD_BTN_SIZE,
        UWP_ADD_BTN_SIZE
    );

    out->caption_min = uwp_rect_make(w - caption_total_w, 0, UWP_CAPTION_BTN_WIDTH, UWP_TAB_STRIP_HEIGHT);
    out->caption_max = uwp_rect_make(w - UWP_CAPTION_BTN_WIDTH * 2, 0, UWP_CAPTION_BTN_WIDTH, UWP_TAB_STRIP_HEIGHT);
    out->caption_close = uwp_rect_make(w - UWP_CAPTION_BTN_WIDTH, 0, UWP_CAPTION_BTN_WIDTH, UWP_TAB_STRIP_HEIGHT);

    /* 2. Menu Bar (File / Edit / View + Settings Gear) */
    out->menu_bar = uwp_rect_make(0, UWP_TAB_STRIP_HEIGHT, w, UWP_MENU_BAR_HEIGHT);
    out->menu_file = uwp_rect_make(8, UWP_TAB_STRIP_HEIGHT + 2, UWP_MENU_ITEM_WIDTH, UWP_MENU_BAR_HEIGHT - 4);
    out->menu_edit = uwp_rect_make(8 + UWP_MENU_ITEM_WIDTH + 4, UWP_TAB_STRIP_HEIGHT + 2, UWP_MENU_ITEM_WIDTH, UWP_MENU_BAR_HEIGHT - 4);
    out->menu_view = uwp_rect_make(8 + (UWP_MENU_ITEM_WIDTH + 4) * 2, UWP_TAB_STRIP_HEIGHT + 2, UWP_MENU_ITEM_WIDTH, UWP_MENU_BAR_HEIGHT - 4);
    out->settings_gear = uwp_rect_make(
        w - UWP_SETTINGS_GEAR_SIZE - 10,
        UWP_TAB_STRIP_HEIGHT + (UWP_MENU_BAR_HEIGHT - UWP_SETTINGS_GEAR_SIZE) / 2,
        UWP_SETTINGS_GEAR_SIZE,
        UWP_SETTINGS_GEAR_SIZE
    );

    /* 3. Editor Canvas */
    out->editor = uwp_rect_make(0, editor_top, w, editor_h > 0 ? editor_h : 0);

    /* 4. Floating Find / Replace Overlay */
    if (st->find_open && !st->settings_open) {
        int32_t fb_w = w - 32 < UWP_FIND_BAR_WIDTH ? (w - 32) : UWP_FIND_BAR_WIDTH;
        int32_t fb_h = st->replace_expanded ? UWP_FIND_BAR_HEIGHT_REPLACE : UWP_FIND_BAR_HEIGHT_COMPACT;
        int32_t fb_x = w - fb_w - UWP_FIND_BAR_MARGIN_RIGHT;
        int32_t fb_y = editor_top + UWP_FIND_BAR_MARGIN_TOP;
        int32_t row1_y = fb_y + 9;
        int32_t input_x = fb_x + 36;
        int32_t input_w = fb_w - 176;
        if (input_w < 80) {
            input_w = 80;
        }
        out->find_overlay = uwp_rect_make(fb_x, fb_y, fb_w, fb_h);
        out->find_expand_btn = uwp_rect_make(fb_x + 6, row1_y, 24, 28);
        out->find_input = uwp_rect_make(input_x, row1_y, input_w, 28);
        out->find_match_case_btn = uwp_rect_make(input_x + input_w + 4, row1_y, 26, 28);
        out->find_wrap_btn = uwp_rect_make(input_x + input_w + 32, row1_y, 26, 28);
        out->find_prev_btn = uwp_rect_make(input_x + input_w + 60, row1_y, 24, 28);
        out->find_next_btn = uwp_rect_make(input_x + input_w + 86, row1_y, 24, 28);
        out->find_close_btn = uwp_rect_make(input_x + input_w + 112, row1_y, 24, 28);

        if (st->replace_expanded) {
            int32_t row2_y = fb_y + 47;
            out->replace_input = uwp_rect_make(input_x, row2_y, input_w, 28);
            out->replace_one_btn = uwp_rect_make(input_x + input_w + 4, row2_y, 62, 28);
            out->replace_all_btn = uwp_rect_make(input_x + input_w + 70, row2_y, 66, 28);
        }
    }

    /* 5. Status Bar */
    if (st->status_bar_visible && !st->settings_open) {
        int32_t sy = h - UWP_STATUS_BAR_HEIGHT;
        out->status_bar = uwp_rect_make(0, sy, w, UWP_STATUS_BAR_HEIGHT);
        out->status_ln_col = uwp_rect_make(12, sy, 128, UWP_STATUS_BAR_HEIGHT);
        out->status_chars = uwp_rect_make(148, sy, 120, UWP_STATUS_BAR_HEIGHT);
        out->status_encoding = uwp_rect_make(w - 110, sy, 102, UWP_STATUS_BAR_HEIGHT);
        out->status_eol = uwp_rect_make(w - 242, sy, 124, UWP_STATUS_BAR_HEIGHT);
        out->status_zoom = uwp_rect_make(w - 314, sy, 64, UWP_STATUS_BAR_HEIGHT);
    }

    /* 6. Settings Page Back Button */
    if (st->settings_open) {
        out->settings_back_btn = uwp_rect_make(12, UWP_TAB_STRIP_HEIGHT + 8, 36, 32);
    }
}

/* ------------------------------------------------------------------------- */
/* Hit-testing (exact 1:1 with Rust port)                                    */
/* ------------------------------------------------------------------------- */

uint32_t uwp_notepad_hit_test(const UwpNotepadState *st, int32_t px, int32_t py) {
    UwpNotepadLayout layout;
    size_t i;

    uwp_notepad_compute_layout(st, &layout);

    if (uwp_rect_contains(layout.caption_close, px, py)) {
        return ID_CAPTION_CLOSE;
    }
    if (uwp_rect_contains(layout.caption_max, px, py)) {
        return ID_CAPTION_MAXIMIZE;
    }
    if (uwp_rect_contains(layout.caption_min, px, py)) {
        return ID_CAPTION_MINIMIZE;
    }

    if (st->settings_open) {
        if (uwp_rect_contains(layout.settings_back_btn, px, py)) {
            return ID_SETTINGS_BACK_BTN;
        }
    }

    for (i = 0; i < layout.tab_count; ++i) {
        if (uwp_rect_contains(layout.tab_close_rects[i], px, py)) {
            return ID_TAB_CLOSE_BASE + (uint32_t)i;
        }
        if (uwp_rect_contains(layout.tab_rects[i], px, py)) {
            return ID_TAB_ITEM_BASE + (uint32_t)i;
        }
    }

    if (uwp_rect_contains(layout.add_tab_btn, px, py)) {
        return ID_TAB_ADD_BTN;
    }

    if (!st->settings_open) {
        if (uwp_rect_contains(layout.menu_file, px, py)) {
            return ID_MENU_FILE;
        }
        if (uwp_rect_contains(layout.menu_edit, px, py)) {
            return ID_MENU_EDIT;
        }
        if (uwp_rect_contains(layout.menu_view, px, py)) {
            return ID_MENU_VIEW;
        }
        if (uwp_rect_contains(layout.settings_gear, px, py)) {
            return ID_BTN_SETTINGS_GEAR;
        }

        if (st->find_open && uwp_rect_contains(layout.find_overlay, px, py)) {
            if (uwp_rect_contains(layout.find_expand_btn, px, py)) {
                return ID_FIND_EXPAND_REPLACE_BTN;
            }
            if (uwp_rect_contains(layout.find_close_btn, px, py)) {
                return ID_FIND_CLOSE_BTN;
            }
            if (uwp_rect_contains(layout.find_prev_btn, px, py)) {
                return ID_FIND_PREV_BTN;
            }
            if (uwp_rect_contains(layout.find_next_btn, px, py)) {
                return ID_FIND_NEXT_BTN;
            }
            if (uwp_rect_contains(layout.find_match_case_btn, px, py)) {
                return ID_FIND_MATCH_CASE;
            }
            if (uwp_rect_contains(layout.find_wrap_btn, px, py)) {
                return ID_FIND_WRAP_AROUND;
            }
            if (uwp_rect_contains(layout.find_input, px, py)) {
                return ID_FIND_EDIT;
            }
            if (st->replace_expanded) {
                if (uwp_rect_contains(layout.replace_one_btn, px, py)) {
                    return ID_REPLACE_ONE_BTN;
                }
                if (uwp_rect_contains(layout.replace_all_btn, px, py)) {
                    return ID_REPLACE_ALL_BTN;
                }
                if (uwp_rect_contains(layout.replace_input, px, py)) {
                    return ID_REPLACE_EDIT;
                }
            }
            return IDD_FIND_REPLACE;
        }

        if (st->status_bar_visible && uwp_rect_contains(layout.status_bar, px, py)) {
            if (uwp_rect_contains(layout.status_ln_col, px, py)) {
                return ID_STATUS_LN_COL;
            }
            if (uwp_rect_contains(layout.status_chars, px, py)) {
                return ID_STATUS_CHAR_COUNT;
            }
            if (uwp_rect_contains(layout.status_zoom, px, py)) {
                return ID_STATUS_ZOOM;
            }
            if (uwp_rect_contains(layout.status_eol, px, py)) {
                return ID_STATUS_EOL;
            }
            if (uwp_rect_contains(layout.status_encoding, px, py)) {
                return ID_STATUS_ENCODING;
            }
        }

        if (uwp_rect_contains(layout.editor, px, py)) {
            return ID_EDITOR_CANVAS;
        }
    }

    return ID_NONE;
}

/* ------------------------------------------------------------------------- */
/* Command dispatch & WndProc (exact 1:1 with Rust port)                     */
/* ------------------------------------------------------------------------- */

bool uwp_notepad_dispatch_command(UwpNotepadState *st, uint32_t cmd_id) {
    UwpNotepadTab *tab = st->tab_count > 0 ? &st->tabs[st->active_tab] : NULL;
    size_t i;

    switch (cmd_id) {
        case IDM_FILE_NEW_TAB:
            return uwp_notepad_new_tab(st, "Untitled");

        case IDM_FILE_SAVE:
            if (tab) {
                tab->dirty = false;
                st->active_menu = UWP_MENU_NONE;
                return true;
            }
            return false;

        case IDM_FILE_SAVE_ALL:
            for (i = 0; i < st->tab_count; ++i) {
                st->tabs[i].dirty = false;
            }
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_FILE_CLOSE_TAB:
            st->active_menu = UWP_MENU_NONE;
            return uwp_notepad_request_close_tab(st, st->active_tab);

        case IDM_FILE_CLOSE_WINDOW:
        case IDM_FILE_EXIT:
            st->should_close = true;
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_TAB_NEXT:
            if (st->tab_count > 1) {
                st->active_tab = (st->active_tab + 1) % st->tab_count;
                uwp_notepad_recount_matches(st);
            }
            return true;

        case IDM_TAB_PREV:
            if (st->tab_count > 1) {
                st->active_tab = (st->active_tab + st->tab_count - 1) % st->tab_count;
                uwp_notepad_recount_matches(st);
            }
            return true;

        case IDM_EDIT_UNDO:
            if (tab && tab->has_undo) {
                memcpy(tab->redo_text, tab->text, tab->text_len + 1);
                tab->redo_len = tab->text_len;
                tab->has_redo = true;
                memcpy(tab->text, tab->undo_text, tab->undo_len + 1);
                tab->text_len = tab->undo_len;
                tab->has_undo = false;
                tab->cursor_pos = tab->text_len;
                tab->sel_start = tab->cursor_pos;
                tab->sel_end = tab->cursor_pos;
                tab->dirty = true;
                uwp_tab_recompute_cursor(tab);
                uwp_notepad_recount_matches(st);
                return true;
            }
            return false;

        case IDM_EDIT_REDO:
            if (tab && tab->has_redo) {
                memcpy(tab->undo_text, tab->text, tab->text_len + 1);
                tab->undo_len = tab->text_len;
                tab->has_undo = true;
                memcpy(tab->text, tab->redo_text, tab->redo_len + 1);
                tab->text_len = tab->redo_len;
                tab->has_redo = false;
                tab->cursor_pos = tab->text_len;
                tab->sel_start = tab->cursor_pos;
                tab->sel_end = tab->cursor_pos;
                tab->dirty = true;
                uwp_tab_recompute_cursor(tab);
                uwp_notepad_recount_matches(st);
                return true;
            }
            return false;

        case IDM_EDIT_COPY:
            if (tab && tab->sel_end > tab->sel_start) {
                size_t n = tab->sel_end - tab->sel_start;
                if (n >= UWP_TEXT_CAPACITY) {
                    n = UWP_TEXT_CAPACITY - 1;
                }
                memcpy(st->clipboard, &tab->text[tab->sel_start], n);
                st->clipboard[n] = '\0';
                st->clipboard_len = n;
                return true;
            }
            return false;

        case IDM_EDIT_CUT:
            if (tab && tab->sel_end > tab->sel_start) {
                size_t n = tab->sel_end - tab->sel_start;
                size_t tail = tab->text_len - tab->sel_end;
                uwp_tab_push_undo(tab);
                memcpy(st->clipboard, &tab->text[tab->sel_start], n);
                st->clipboard[n] = '\0';
                st->clipboard_len = n;
                memmove(&tab->text[tab->sel_start], &tab->text[tab->sel_end], tail + 1);
                tab->text_len -= n;
                tab->cursor_pos = tab->sel_start;
                tab->sel_end = tab->sel_start;
                tab->dirty = true;
                uwp_tab_recompute_cursor(tab);
                uwp_notepad_recount_matches(st);
                return true;
            }
            return false;

        case IDM_EDIT_PASTE:
            if (st->clipboard_len > 0) {
                return uwp_notepad_insert_text(st, st->clipboard);
            }
            return false;

        case IDM_EDIT_DELETE:
            if (tab && tab->sel_end > tab->sel_start) {
                size_t n = tab->sel_end - tab->sel_start;
                size_t tail = tab->text_len - tab->sel_end;
                uwp_tab_push_undo(tab);
                memmove(&tab->text[tab->sel_start], &tab->text[tab->sel_end], tail + 1);
                tab->text_len -= n;
                tab->cursor_pos = tab->sel_start;
                tab->sel_end = tab->sel_start;
                tab->dirty = true;
                uwp_tab_recompute_cursor(tab);
                uwp_notepad_recount_matches(st);
                return true;
            }
            return false;

        case IDM_EDIT_SELECT_ALL:
            if (tab) {
                tab->sel_start = 0;
                tab->sel_end = tab->text_len;
                tab->cursor_pos = tab->text_len;
                uwp_tab_recompute_cursor(tab);
                return true;
            }
            return false;

        case IDM_EDIT_FIND:
            st->find_open = true;
            st->replace_expanded = false;
            st->settings_open = false;
            st->active_menu = UWP_MENU_NONE;
            uwp_notepad_recount_matches(st);
            return true;

        case IDM_EDIT_REPLACE:
            st->find_open = true;
            st->replace_expanded = true;
            st->settings_open = false;
            st->active_menu = UWP_MENU_NONE;
            uwp_notepad_recount_matches(st);
            return true;

        case IDM_EDIT_FIND_NEXT:
            return uwp_notepad_find_next(st, true);

        case IDM_EDIT_FIND_PREV:
            return uwp_notepad_find_next(st, false);

        case IDM_EDIT_GOTO:
            st->goto_open = true;
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_EDIT_TIME_DATE:
            return uwp_notepad_insert_text(st, "12:00 PM 12/14/2026");

        case IDM_EDIT_FONT:
        case IDM_OPEN_SETTINGS:
            st->settings_open = true;
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_CLOSE_SETTINGS:
            st->settings_open = false;
            return true;

        case IDM_VIEW_ZOOM_IN:
            if (tab && tab->zoom_pct + UWP_ZOOM_STEP <= UWP_ZOOM_MAX) {
                tab->zoom_pct += UWP_ZOOM_STEP;
            }
            return true;

        case IDM_VIEW_ZOOM_OUT:
            if (tab && tab->zoom_pct - UWP_ZOOM_STEP >= UWP_ZOOM_MIN) {
                tab->zoom_pct -= UWP_ZOOM_STEP;
            }
            return true;

        case IDM_VIEW_ZOOM_RESTORE:
            if (tab) {
                tab->zoom_pct = UWP_ZOOM_DEFAULT;
            }
            return true;

        case IDM_VIEW_STATUS_BAR:
            st->status_bar_visible = !st->status_bar_visible;
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_VIEW_WORD_WRAP:
            st->word_wrap = !st->word_wrap;
            st->active_menu = UWP_MENU_NONE;
            return true;

        case IDM_THEME_LIGHT:
            st->theme_mode = UWP_THEME_LIGHT;
            return true;

        case IDM_THEME_DARK:
            st->theme_mode = UWP_THEME_DARK;
            return true;

        case IDM_THEME_SYSTEM:
            st->theme_mode = UWP_THEME_SYSTEM;
            return true;

        case IDM_EOL_CRLF:
            if (tab) {
                tab->eol = UWP_EOL_CRLF;
                return true;
            }
            return false;

        case IDM_EOL_LF:
            if (tab) {
                tab->eol = UWP_EOL_LF;
                return true;
            }
            return false;

        case IDM_EOL_CR:
            if (tab) {
                tab->eol = UWP_EOL_CR;
                return true;
            }
            return false;

        case IDM_ENC_UTF8:
            if (tab) {
                tab->encoding = UWP_ENC_UTF8;
                return true;
            }
            return false;

        case IDM_ENC_UTF8_BOM:
            if (tab) {
                tab->encoding = UWP_ENC_UTF8_BOM;
                return true;
            }
            return false;

        case IDM_ENC_UTF16_LE:
            if (tab) {
                tab->encoding = UWP_ENC_UTF16_LE;
                return true;
            }
            return false;

        case IDM_ENC_UTF16_BE:
            if (tab) {
                tab->encoding = UWP_ENC_UTF16_BE;
                return true;
            }
            return false;

        case IDM_ENC_ANSI:
            if (tab) {
                tab->encoding = UWP_ENC_ANSI;
                return true;
            }
            return false;

        case IDM_ABOUT:
            st->about_open = true;
            st->active_menu = UWP_MENU_NONE;
            return true;

        default:
            return false;
    }
}

int32_t uwp_notepad_wnd_proc(UwpNotepadState *st, uint32_t msg, uint32_t wparam, int32_t lparam) {
    switch (msg) {
        case UWP_WM_SIZE:
            st->client_width = (int32_t)(lparam & 0xFFFF);
            st->client_height = (int32_t)((lparam >> 16) & 0xFFFF);
            return 0;

        case UWP_WM_COMMAND:
            return uwp_notepad_dispatch_command(st, wparam & 0xFFFFu) ? 0 : 1;

        case UWP_WM_LBUTTONDOWN: {
            int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            uint32_t hit = uwp_notepad_hit_test(st, px, py);

            if (hit == ID_TAB_ADD_BTN) {
                uwp_notepad_new_tab(st, "Untitled");
                return 0;
            }
            if (hit >= ID_TAB_ITEM_BASE && hit < ID_TAB_ITEM_BASE + UWP_MAX_TABS) {
                size_t idx = (size_t)(hit - ID_TAB_ITEM_BASE);
                if (idx < st->tab_count) {
                    st->active_tab = idx;
                    st->settings_open = false;
                    st->active_menu = UWP_MENU_NONE;
                    uwp_notepad_recount_matches(st);
                }
                return 0;
            }
            if (hit >= ID_TAB_CLOSE_BASE && hit < ID_TAB_CLOSE_BASE + UWP_MAX_TABS) {
                size_t idx = (size_t)(hit - ID_TAB_CLOSE_BASE);
                uwp_notepad_request_close_tab(st, idx);
                return 0;
            }
            if (hit == ID_MENU_FILE) {
                st->active_menu = (st->active_menu == UWP_MENU_FILE) ? UWP_MENU_NONE : UWP_MENU_FILE;
                return 0;
            }
            if (hit == ID_MENU_EDIT) {
                st->active_menu = (st->active_menu == UWP_MENU_EDIT) ? UWP_MENU_NONE : UWP_MENU_EDIT;
                return 0;
            }
            if (hit == ID_MENU_VIEW) {
                st->active_menu = (st->active_menu == UWP_MENU_VIEW) ? UWP_MENU_NONE : UWP_MENU_VIEW;
                return 0;
            }
            if (hit == ID_BTN_SETTINGS_GEAR) {
                st->settings_open = !st->settings_open;
                st->active_menu = UWP_MENU_NONE;
                return 0;
            }
            if (hit == ID_SETTINGS_BACK_BTN) {
                st->settings_open = false;
                return 0;
            }
            if (hit == ID_CAPTION_MINIMIZE) {
                st->is_minimized = true;
                return 0;
            }
            if (hit == ID_CAPTION_MAXIMIZE) {
                st->is_maximized = !st->is_maximized;
                return 0;
            }
            if (hit == ID_CAPTION_CLOSE) {
                st->should_close = true;
                return 0;
            }
            if (hit == ID_FIND_EXPAND_REPLACE_BTN) {
                st->replace_expanded = !st->replace_expanded;
                return 0;
            }
            if (hit == ID_FIND_CLOSE_BTN) {
                st->find_open = false;
                return 0;
            }
            if (hit == ID_FIND_PREV_BTN) {
                uwp_notepad_find_next(st, false);
                return 0;
            }
            if (hit == ID_FIND_NEXT_BTN) {
                uwp_notepad_find_next(st, true);
                return 0;
            }
            if (hit == ID_FIND_MATCH_CASE) {
                st->match_case = !st->match_case;
                uwp_notepad_recount_matches(st);
                return 0;
            }
            if (hit == ID_FIND_WRAP_AROUND) {
                st->wrap_around = !st->wrap_around;
                return 0;
            }
            if (hit == ID_REPLACE_ONE_BTN) {
                uwp_notepad_replace_one(st);
                return 0;
            }
            if (hit == ID_REPLACE_ALL_BTN) {
                uwp_notepad_replace_all(st);
                return 0;
            }
            if (hit == ID_STATUS_EOL && st->tab_count > 0) {
                UwpNotepadTab *t = &st->tabs[st->active_tab];
                t->eol = (UwpEolMode)(((int)t->eol + 1) % 3);
                return 0;
            }
            if (hit == ID_STATUS_ENCODING && st->tab_count > 0) {
                UwpNotepadTab *t = &st->tabs[st->active_tab];
                t->encoding = (UwpEncoding)(((int)t->encoding + 1) % 5);
                return 0;
            }
            if (hit == ID_STATUS_ZOOM && st->tab_count > 0) {
                st->tabs[st->active_tab].zoom_pct = UWP_ZOOM_DEFAULT;
                return 0;
            }
            if (hit == ID_EDITOR_CANVAS) {
                st->active_menu = UWP_MENU_NONE;
                return 0;
            }
            return 0;
        }

        case UWP_WM_KEYDOWN:
            if (wparam == UWP_VK_ESCAPE) {
                if (st->active_menu != UWP_MENU_NONE) {
                    st->active_menu = UWP_MENU_NONE;
                } else if (st->goto_open) {
                    st->goto_open = false;
                } else if (st->about_open) {
                    st->about_open = false;
                } else if (st->has_unsaved_prompt) {
                    st->has_unsaved_prompt = false;
                } else if (st->find_open) {
                    st->find_open = false;
                } else if (st->settings_open) {
                    st->settings_open = false;
                }
                return 0;
            }
            if (wparam == UWP_VK_F3) {
                uwp_notepad_find_next(st, true);
                return 0;
            }
            if (wparam == UWP_VK_F5) {
                uwp_notepad_dispatch_command(st, IDM_EDIT_TIME_DATE);
                return 0;
            }
            return 0;

        case UWP_WM_CHAR:
            if (wparam >= 0x20u && wparam <= 0x7Eu) {
                char buf[2];
                buf[0] = (char)wparam;
                buf[1] = '\0';
                uwp_notepad_insert_text(st, buf);
            } else if (wparam == UWP_VK_RETURN) {
                uwp_notepad_insert_text(st, "\n");
            }
            return 0;

        case UWP_WM_CLOSE:
            st->should_close = true;
            return 0;

        default:
            return 0;
    }
}
