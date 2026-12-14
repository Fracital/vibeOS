/*
 * Reference C11 decompilation of Windows XP (NT 5.1) Notepad (NOTEPAD.EXE).
 * Binary: NOTEPAD.EXE, 69120 bytes, x86, PE entry RVA 0x739D.
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 message IDs, menu command IDs (Menu 1), dialog IDs,
 *    control IDs, edit styles, and Find/Replace flags
 *  - Exact NPWndProc message dispatch (WM_CREATE, WM_SIZE, WM_SETFOCUS,
 *    WM_ACTIVATE, WM_INITMENUPOPUP, WM_COMMAND, WM_FINDMSGSTRING, WM_CLOSE,
 *    WM_QUERYENDSESSION, WM_KEYDOWN, WM_CHAR)
 *  - Document buffer with single-level undo, selection, clipboard, BOM detection,
 *    and .LOG auto-timestamp insertion
 *  - Find, FindNext, Replace, and ReplaceAll (FR_DOWN, FR_MATCHCASE, no wrap)
 *  - GoTo Line dialog logic (1-based line navigation, disabled during Word Wrap)
 *  - Word Wrap toggle (style recreation, status bar suppression, visual line wrap)
 *  - Page Setup header/footer token expansion (&f, &p, &d, &t, &l, &c, &r, &&)
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* PE metadata and window class constants                                    */
/* ------------------------------------------------------------------------- */

#define NP_PE_FILE_NAME         "NOTEPAD.EXE"
#define NP_PE_IMAGE_BYTES       69120u
#define NP_PE_ENTRY_RVA         0x739Du
#define NP_CLASS_MAIN           "Notepad"
#define NP_CLASS_EDIT           "Edit"
#define NP_CLASS_STATUSBAR      "msctls_statusbar32"
#define NP_UNTITLED_NAME        "Untitled"
#define NP_DEFAULT_HEADER       "&f"
#define NP_DEFAULT_FOOTER       "Page &p"

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

#define WM_CREATE               0x0001u
#define WM_DESTROY              0x0002u
#define WM_SIZE                 0x0005u
#define WM_ACTIVATE             0x0006u
#define WM_SETFOCUS             0x0007u
#define WM_CLOSE                0x0010u
#define WM_QUERYENDSESSION      0x0011u
#define WM_ENDSESSION           0x0016u
#define WM_KEYDOWN              0x0100u
#define WM_CHAR                 0x0102u
#define WM_COMMAND              0x0111u
#define WM_INITMENUPOPUP        0x0117u
#define WM_DROPFILES            0x0233u
#define WM_CUT                  0x0300u
#define WM_COPY                 0x0301u
#define WM_PASTE                0x0302u
#define WM_CLEAR                0x0303u
#define WM_UNDO                 0x0304u
#define WM_USER                 0x0400u
/* Registered FINDMSGSTRING message identifier (RegisterWindowMessage). */
#define WM_FINDMSGSTRING        0xC001u

/* ------------------------------------------------------------------------- */
/* Win32 virtual key constants                                               */
/* ------------------------------------------------------------------------- */

#define VK_BACK                 0x08u
#define VK_TAB                  0x09u
#define VK_RETURN               0x0Du
#define VK_ESCAPE               0x1Bu
#define VK_LEFT                 0x25u
#define VK_UP                   0x26u
#define VK_RIGHT                0x27u
#define VK_DOWN                 0x28u
#define VK_DELETE               0x2Eu
#define VK_F3                   0x72u
#define VK_F5                   0x74u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 NOTEPAD.EXE menu command IDs (RT_MENU resource 1)        */
/* ------------------------------------------------------------------------- */

/* File menu */
#define ID_FILE_NEW             1u
#define ID_FILE_OPEN            2u
#define ID_FILE_SAVE            3u
#define ID_FILE_SAVEAS          4u
#define ID_FILE_PAGESETUP       5u
#define ID_FILE_PRINT           6u
#define ID_FILE_EXIT            7u

/* Edit menu */
#define ID_EDIT_UNDO            16u
#define ID_EDIT_FIND            21u
#define ID_EDIT_FINDNEXT        22u
#define ID_EDIT_REPLACE         23u
#define ID_EDIT_GOTO            24u
#define ID_EDIT_SELECTALL       25u
#define ID_EDIT_TIMEDATE        26u
#define ID_EDIT_CUT             768u
#define ID_EDIT_COPY            769u
#define ID_EDIT_PASTE           770u
#define ID_EDIT_DELETE          771u

/* View menu */
#define ID_VIEW_STATUSBAR       27u

/* Format menu */
#define ID_FORMAT_WORDWRAP      32u
#define ID_FORMAT_FONT          33u

/* Help menu */
#define ID_HELP_TOPICS          64u
#define ID_HELP_ABOUT           65u

/* ------------------------------------------------------------------------- */
/* Child control IDs, dialog resource IDs, and dialog control IDs            */
/* ------------------------------------------------------------------------- */

#define ID_EDIT                 15u
#define ID_STATUSBAR            1025u

#define IDD_PRINT_ABORT         11u
#define IDD_PAGE_SETUP          12u
#define IDD_GOTO                14u

#define IDC_PRINT_FILE          20u
#define IDC_PRINT_PAGE          21u
#define IDC_HEADER_EDIT         30u
#define IDC_FOOTER_EDIT         31u
#define IDC_ENCODING_COMBO      257u
#define IDC_GOTO_LINE_EDIT      258u
#define IDC_MARGIN_LEFT         1155u
#define IDC_MARGIN_TOP          1156u
#define IDC_MARGIN_RIGHT        1157u
#define IDC_MARGIN_BOTTOM       1158u
#define IDC_ORIENT_PORTRAIT     1056u
#define IDC_ORIENT_LANDSCAPE    1057u

#define IDOK                    1u
#define IDCANCEL                2u
#define IDYES                   6u
#define IDNO                    7u

/* ------------------------------------------------------------------------- */
/* Edit control notification codes and window styles                         */
/* ------------------------------------------------------------------------- */

#define EN_CHANGE               0x0300u
#define EN_UPDATE               0x0400u
#define EN_ERRSPACE             0x0500u
#define EN_MAXTEXT              0x0501u

#define WS_CHILD                0x40000000u
#define WS_VISIBLE              0x10000000u
#define WS_VSCROLL              0x00200000u
#define WS_HSCROLL              0x00100000u
#define ES_MULTILINE            0x0004u
#define ES_AUTOVSCROLL          0x0040u
#define ES_AUTOHSCROLL          0x0080u
#define ES_NOHIDESEL            0x0100u
#define SBARS_SIZEGRIP          0x0100u

/* ------------------------------------------------------------------------- */
/* CommDlg Find/Replace flags (FR_*)                                         */
/* ------------------------------------------------------------------------- */

#define FR_DOWN                 0x00000001u
#define FR_WHOLEWORD            0x00000002u
#define FR_MATCHCASE            0x00000004u
#define FR_FINDNEXT             0x00000008u
#define FR_REPLACE              0x00000010u
#define FR_REPLACEALL           0x00000020u
#define FR_DIALOGTERM           0x00000040u

/* ------------------------------------------------------------------------- */
/* Menu popup indices and menu state flags                                   */
/* ------------------------------------------------------------------------- */

#define NP_MENU_FILE            0u
#define NP_MENU_EDIT            1u
#define NP_MENU_FORMAT          2u
#define NP_MENU_VIEW            3u
#define NP_MENU_HELP            4u

#define NP_MF_ENABLED           0x0000u
#define NP_MF_GRAYED            0x0001u
#define NP_MF_CHECKED           0x0008u

/* ------------------------------------------------------------------------- */
/* Layout and buffer limits                                                  */
/* ------------------------------------------------------------------------- */

#define NP_STATUSBAR_HEIGHT     20
#define NP_MAX_TEXT             65536u
#define NP_MAX_FIND             256u
#define NP_MAX_PATH             260u
#define NP_MAX_TITLE            300u
#define NP_MAX_HEADER_FOOTER    256u
#define NP_MAX_STATUS_TEXT      64u
#define NP_MAX_WRAPPED_LINES    4096u

/* Default page margins in 1/1000 inch (0.75" left/right, 1.00" top/bottom). */
#define NP_DEFAULT_MARGIN_LR    750u
#define NP_DEFAULT_MARGIN_TB    1000u

/* ------------------------------------------------------------------------- */
/* Enumerations                                                              */
/* ------------------------------------------------------------------------- */

typedef enum {
    NP_ENC_ANSI     = 0,
    NP_ENC_UTF16_LE = 1,
    NP_ENC_UTF16_BE = 2,
    NP_ENC_UTF8     = 3
} NpEncoding;

typedef enum {
    NP_ORIENT_PORTRAIT  = 1,
    NP_ORIENT_LANDSCAPE = 2
} NpOrientation;

typedef enum {
    NP_DIALOG_NONE       = 0,
    NP_DIALOG_FIND       = 1,
    NP_DIALOG_REPLACE    = 2,
    NP_DIALOG_GOTO       = 3,
    NP_DIALOG_PAGESETUP  = 4,
    NP_DIALOG_FONT       = 5,
    NP_DIALOG_ABOUT      = 6,
    NP_DIALOG_SAVE_PROMPT = 7,
    NP_DIALOG_OPEN       = 8,
    NP_DIALOG_SAVEAS     = 9,
    NP_DIALOG_PRINT      = 10
} NpActiveDialog;

typedef enum {
    NP_GOTO_OK           = 0,
    NP_GOTO_ERR_WORDWRAP = 1,
    NP_GOTO_ERR_RANGE    = 2
} NpGotoResult;

typedef enum {
    NP_ALIGN_LEFT   = 0,
    NP_ALIGN_CENTER = 1,
    NP_ALIGN_RIGHT  = 2
} NpHeaderAlign;

/* ------------------------------------------------------------------------- */
/* Structures                                                                */
/* ------------------------------------------------------------------------- */

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} NpRect;

typedef struct {
    uint32_t start;
    uint32_t length;
} NpVisualLine;

typedef struct {
    char header[NP_MAX_HEADER_FOOTER];
    char footer[NP_MAX_HEADER_FOOTER];
    uint32_t margin_left;
    uint32_t margin_right;
    uint32_t margin_top;
    uint32_t margin_bottom;
    NpOrientation orientation;
} NpPageSetup;

typedef struct {
    char left[NP_MAX_HEADER_FOOTER];
    char center[NP_MAX_HEADER_FOOTER];
    char right[NP_MAX_HEADER_FOOTER];
} NpFormattedBand;

typedef struct {
    uint32_t flags;
    char find_what[NP_MAX_FIND];
    char replace_with[NP_MAX_FIND];
} NpFindReplace;

typedef struct {
    uint32_t undo_state;
    uint32_t cut_state;
    uint32_t copy_state;
    uint32_t paste_state;
    uint32_t delete_state;
    uint32_t find_state;
    uint32_t findnext_state;
    uint32_t replace_state;
    uint32_t goto_state;
    uint32_t selectall_state;
    uint32_t wordwrap_state;
    uint32_t statusbar_state;
} NpMenuState;

typedef struct {
    char text[NP_MAX_TEXT];
    uint32_t text_len;

    char undo_text[NP_MAX_TEXT];
    uint32_t undo_len;
    uint32_t undo_sel_start;
    uint32_t undo_sel_end;
    bool can_undo;

    char clipboard[NP_MAX_TEXT];
    uint32_t clipboard_len;

    uint32_t sel_start;
    uint32_t sel_end;

    char file_path[NP_MAX_PATH];
    bool has_file;
    bool dirty;
    NpEncoding encoding;

    /* NT 5.1 Word Wrap and Status Bar state */
    bool f_wrap;
    bool f_status;
    bool status_visible;
    uint32_t edit_style;
    uint32_t edit_recreate_count;

    /* Window / layout state */
    int32_t client_width;
    int32_t client_height;
    NpRect edit_rect;
    NpRect status_rect;
    bool active;
    bool edit_focused;
    bool close_requested;
    bool destroyed;
    bool oom_alert;

    /* Find/Replace and dialogs */
    NpFindReplace find;
    bool last_search_failed;
    uint32_t last_replace_count;
    NpActiveDialog active_dialog;
    uint32_t pending_save_action;

    /* Page setup and clock strings */
    NpPageSetup page_setup;
    char current_date[64];
    char current_time[64];

    /* Derived UI strings and menu state */
    char window_title[NP_MAX_TITLE];
    char status_text[NP_MAX_STATUS_TEXT];
    NpMenuState menu;
} NpState;

/* ------------------------------------------------------------------------- */
/* Small ASCII helpers (locale-independent, identical to Rust port)          */
/* ------------------------------------------------------------------------- */

static uint8_t np_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static bool np_chars_equal(char a, char b, bool match_case) {
    if (match_case) {
        return a == b;
    }
    return np_ascii_lower((uint8_t)a) == np_ascii_lower((uint8_t)b);
}

static void np_copy_cstr(char *dst, size_t dst_cap, const char *src) {
    size_t i = 0;
    if (dst_cap == 0u) {
        return;
    }
    if (src != NULL) {
        while (i + 1u < dst_cap && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static void np_append_cstr(char *dst, size_t dst_cap, const char *src) {
    size_t len = 0;
    size_t i = 0;
    if (dst_cap == 0u || src == NULL) {
        return;
    }
    while (len < dst_cap && dst[len] != '\0') {
        len++;
    }
    if (len >= dst_cap) {
        dst[dst_cap - 1u] = '\0';
        return;
    }
    while (len + 1u < dst_cap && src[i] != '\0') {
        dst[len] = src[i];
        len++;
        i++;
    }
    dst[len] = '\0';
}

static void np_append_char(char *dst, size_t dst_cap, char ch) {
    size_t len = 0;
    if (dst_cap == 0u) {
        return;
    }
    while (len < dst_cap && dst[len] != '\0') {
        len++;
    }
    if (len + 1u < dst_cap) {
        dst[len] = ch;
        dst[len + 1u] = '\0';
    }
}

static const char *np_file_basename(const char *path) {
    const char *base = path;
    const char *p = path;
    if (path == NULL || path[0] == '\0') {
        return NP_UNTITLED_NAME;
    }
    while (*p != '\0') {
        if (*p == '\\' || *p == '/') {
            base = p + 1;
        }
        p++;
    }
    if (base[0] == '\0') {
        return NP_UNTITLED_NAME;
    }
    return base;
}

/* ------------------------------------------------------------------------- */
/* Line and column calculation (1-based Ln/Col for status bar and GoTo)      */
/* ------------------------------------------------------------------------- */

uint32_t np_count_lines(const NpState *st) {
    uint32_t lines = 1u;
    uint32_t i = 0u;
    while (i < st->text_len) {
        if (st->text[i] == '\r') {
            lines++;
            if (i + 1u < st->text_len && st->text[i + 1u] == '\n') {
                i += 2u;
                continue;
            }
        } else if (st->text[i] == '\n') {
            lines++;
        }
        i++;
    }
    return lines;
}

void np_get_caret_line_col(const NpState *st, uint32_t *out_line, uint32_t *out_col) {
    uint32_t pos = st->sel_end;
    uint32_t line = 1u;
    uint32_t col = 1u;
    uint32_t i = 0u;

    if (pos > st->text_len) {
        pos = st->text_len;
    }

    while (i < pos) {
        if (st->text[i] == '\r') {
            line++;
            col = 1u;
            if (i + 1u < pos && st->text[i + 1u] == '\n') {
                i += 2u;
                continue;
            }
        } else if (st->text[i] == '\n') {
            line++;
            col = 1u;
        } else {
            col++;
        }
        i++;
    }

    if (out_line != NULL) {
        *out_line = line;
    }
    if (out_col != NULL) {
        *out_col = col;
    }
}

static void np_update_status_text(NpState *st) {
    uint32_t line = 1u;
    uint32_t col = 1u;
    np_get_caret_line_col(st, &line, &col);
    (void)snprintf(
        st->status_text,
        sizeof(st->status_text),
        "Ln %u, Col %u",
        (unsigned)line,
        (unsigned)col
    );
}

static void np_update_title(NpState *st) {
    const char *name = st->has_file ? np_file_basename(st->file_path) : NP_UNTITLED_NAME;
    (void)snprintf(
        st->window_title,
        sizeof(st->window_title),
        "%s - Notepad",
        name
    );
}

static uint32_t np_compute_edit_style(bool f_wrap) {
    uint32_t base = WS_CHILD | WS_VISIBLE | WS_VSCROLL | ES_MULTILINE | ES_AUTOVSCROLL | ES_NOHIDESEL;
    if (!f_wrap) {
        base |= WS_HSCROLL | ES_AUTOHSCROLL;
    }
    return base;
}

static void np_update_layout(NpState *st) {
    int32_t w = st->client_width > 0 ? st->client_width : 0;
    int32_t h = st->client_height > 0 ? st->client_height : 0;
    int32_t sb_h = (st->status_visible && !st->f_wrap && h >= NP_STATUSBAR_HEIGHT)
        ? NP_STATUSBAR_HEIGHT
        : 0;

    st->edit_rect.left = 0;
    st->edit_rect.top = 0;
    st->edit_rect.right = w;
    st->edit_rect.bottom = h - sb_h;

    st->status_rect.left = 0;
    st->status_rect.top = h - sb_h;
    st->status_rect.right = w;
    st->status_rect.bottom = h;
}

/* ------------------------------------------------------------------------- */
/* Initialization and undo snapshot management                               */
/* ------------------------------------------------------------------------- */

void np_init(NpState *st) {
    memset(st, 0, sizeof(*st));
    st->encoding = NP_ENC_ANSI;
    st->f_wrap = false;
    st->f_status = false;
    st->status_visible = false;
    st->edit_style = np_compute_edit_style(false);
    st->find.flags = FR_DOWN;
    st->page_setup.margin_left = NP_DEFAULT_MARGIN_LR;
    st->page_setup.margin_right = NP_DEFAULT_MARGIN_LR;
    st->page_setup.margin_top = NP_DEFAULT_MARGIN_TB;
    st->page_setup.margin_bottom = NP_DEFAULT_MARGIN_TB;
    st->page_setup.orientation = NP_ORIENT_PORTRAIT;
    np_copy_cstr(st->page_setup.header, sizeof(st->page_setup.header), NP_DEFAULT_HEADER);
    np_copy_cstr(st->page_setup.footer, sizeof(st->page_setup.footer), NP_DEFAULT_FOOTER);
    np_copy_cstr(st->current_date, sizeof(st->current_date), "1/1/2001");
    np_copy_cstr(st->current_time, sizeof(st->current_time), "12:00 PM");
    np_update_title(st);
    np_update_status_text(st);
    np_update_layout(st);
}

static void np_save_undo(NpState *st) {
    memcpy(st->undo_text, st->text, st->text_len);
    st->undo_text[st->text_len] = '\0';
    st->undo_len = st->text_len;
    st->undo_sel_start = st->sel_start;
    st->undo_sel_end = st->sel_end;
    st->can_undo = true;
}

static void np_normalize_selection(NpState *st) {
    if (st->sel_start > st->text_len) {
        st->sel_start = st->text_len;
    }
    if (st->sel_end > st->text_len) {
        st->sel_end = st->text_len;
    }
    if (st->sel_start > st->sel_end) {
        uint32_t tmp = st->sel_start;
        st->sel_start = st->sel_end;
        st->sel_end = tmp;
    }
}

bool np_replace_selection(NpState *st, const char *replacement, uint32_t rep_len, bool record_undo) {
    uint32_t sel_len;
    uint32_t tail_len;
    uint32_t new_len;

    np_normalize_selection(st);
    sel_len = st->sel_end - st->sel_start;
    tail_len = st->text_len - st->sel_end;
    new_len = st->text_len - sel_len + rep_len;

    if (new_len >= NP_MAX_TEXT) {
        st->oom_alert = true;
        return false;
    }

    if (record_undo) {
        np_save_undo(st);
    }

    if (tail_len > 0u) {
        memmove(
            st->text + st->sel_start + rep_len,
            st->text + st->sel_end,
            tail_len
        );
    }
    if (rep_len > 0u && replacement != NULL) {
        memcpy(st->text + st->sel_start, replacement, rep_len);
    }
    st->text_len = new_len;
    st->text[st->text_len] = '\0';
    st->sel_start = st->sel_start + rep_len;
    st->sel_end = st->sel_start;
    st->dirty = true;
    np_update_status_text(st);
    return true;
}

/* Single-level toggle Undo (authentic Win32 multiline Edit control behavior). */
bool np_undo(NpState *st) {
    char tmp_buf[NP_MAX_TEXT];
    uint32_t tmp_len;
    uint32_t tmp_sel_start;
    uint32_t tmp_sel_end;

    if (!st->can_undo) {
        return false;
    }

    memcpy(tmp_buf, st->text, st->text_len);
    tmp_len = st->text_len;
    tmp_sel_start = st->sel_start;
    tmp_sel_end = st->sel_end;

    memcpy(st->text, st->undo_text, st->undo_len);
    st->text_len = st->undo_len;
    st->text[st->text_len] = '\0';
    st->sel_start = st->undo_sel_start;
    st->sel_end = st->undo_sel_end;

    memcpy(st->undo_text, tmp_buf, tmp_len);
    st->undo_len = tmp_len;
    st->undo_text[st->undo_len] = '\0';
    st->undo_sel_start = tmp_sel_start;
    st->undo_sel_end = tmp_sel_end;

    st->dirty = true;
    np_update_status_text(st);
    return true;
}

/* ------------------------------------------------------------------------- */
/* Encoding BOM detection and .LOG auto-timestamp                            */
/* ------------------------------------------------------------------------- */

NpEncoding np_detect_bom(const uint8_t *bytes, size_t len, size_t *out_bom_len) {
    if (len >= 3u && bytes[0] == 0xEFu && bytes[1] == 0xBBu && bytes[2] == 0xBFu) {
        if (out_bom_len != NULL) {
            *out_bom_len = 3u;
        }
        return NP_ENC_UTF8;
    }
    if (len >= 2u && bytes[0] == 0xFFu && bytes[1] == 0xFEu) {
        if (out_bom_len != NULL) {
            *out_bom_len = 2u;
        }
        return NP_ENC_UTF16_LE;
    }
    if (len >= 2u && bytes[0] == 0xFEu && bytes[1] == 0xFFu) {
        if (out_bom_len != NULL) {
            *out_bom_len = 2u;
        }
        return NP_ENC_UTF16_BE;
    }
    if (out_bom_len != NULL) {
        *out_bom_len = 0u;
    }
    return NP_ENC_ANSI;
}

bool np_has_log_header(const char *text, uint32_t len) {
    if (len < 4u) {
        return false;
    }
    if (text[0] != '.' || text[1] != 'L' || text[2] != 'O' || text[3] != 'G') {
        return false;
    }
    if (len == 4u) {
        return true;
    }
    return text[4] == '\r' || text[4] == '\n';
}

bool np_insert_date_time(NpState *st, bool prepend_crlf) {
    char stamp[160];
    size_t stamp_len;
    if (prepend_crlf) {
        (void)snprintf(
            stamp,
            sizeof(stamp),
            "\r\n%s %s\r\n",
            st->current_time,
            st->current_date
        );
    } else {
        (void)snprintf(
            stamp,
            sizeof(stamp),
            "%s %s",
            st->current_time,
            st->current_date
        );
    }
    stamp_len = strlen(stamp);
    return np_replace_selection(st, stamp, (uint32_t)stamp_len, true);
}

bool np_load_document(NpState *st, const char *path, const char *text, uint32_t len, NpEncoding enc) {
    if (len >= NP_MAX_TEXT) {
        st->oom_alert = true;
        return false;
    }
    if (len > 0u && text != NULL) {
        memcpy(st->text, text, len);
    }
    st->text_len = len;
    st->text[st->text_len] = '\0';
    st->sel_start = 0u;
    st->sel_end = 0u;
    st->can_undo = false;
    st->undo_len = 0u;
    st->undo_text[0] = '\0';
    st->encoding = enc;
    st->dirty = false;
    if (path != NULL && path[0] != '\0') {
        np_copy_cstr(st->file_path, sizeof(st->file_path), path);
        st->has_file = true;
    } else {
        st->file_path[0] = '\0';
        st->has_file = false;
    }
    np_update_title(st);

    /* Authentic NT 5.1 .LOG check on file load. */
    if (np_has_log_header(st->text, st->text_len)) {
        st->sel_start = st->text_len;
        st->sel_end = st->text_len;
        (void)np_insert_date_time(st, true);
    } else {
        np_update_status_text(st);
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* Find / Replace (authentic NT 5.1 Search, Replace, ReplaceAll)             */
/* ------------------------------------------------------------------------- */

static bool np_match_at(
    const char *haystack,
    uint32_t pos,
    const char *needle,
    uint32_t needle_len,
    bool match_case
) {
    uint32_t i;
    for (i = 0u; i < needle_len; i++) {
        if (!np_chars_equal(haystack[pos + i], needle[i], match_case)) {
            return false;
        }
    }
    return true;
}

bool np_search(NpState *st) {
    uint32_t key_len = (uint32_t)strlen(st->find.find_what);
    bool match_case = (st->find.flags & FR_MATCHCASE) != 0u;
    bool down = (st->find.flags & FR_DOWN) != 0u;

    np_normalize_selection(st);

    if (key_len == 0u || key_len > st->text_len) {
        st->last_search_failed = true;
        return false;
    }

    if (down) {
        uint32_t start = st->sel_end;
        uint32_t limit = st->text_len - key_len;
        uint32_t pos;
        if (start > limit) {
            st->last_search_failed = true;
            return false;
        }
        for (pos = start; pos <= limit; pos++) {
            if (np_match_at(st->text, pos, st->find.find_what, key_len, match_case)) {
                st->sel_start = pos;
                st->sel_end = pos + key_len;
                st->last_search_failed = false;
                np_update_status_text(st);
                return true;
            }
        }
    } else {
        /* Upward search: match must end at or before sel_start and start strictly before sel_start. */
        uint32_t max_pos;
        uint32_t pos;
        if (st->sel_start < key_len) {
            st->last_search_failed = true;
            return false;
        }
        max_pos = st->sel_start - key_len;
        pos = max_pos;
        for (;;) {
            if (np_match_at(st->text, pos, st->find.find_what, key_len, match_case)) {
                st->sel_start = pos;
                st->sel_end = pos + key_len;
                st->last_search_failed = false;
                np_update_status_text(st);
                return true;
            }
            if (pos == 0u) {
                break;
            }
            pos--;
        }
    }

    st->last_search_failed = true;
    return false;
}

bool np_replace_one(NpState *st) {
    uint32_t key_len = (uint32_t)strlen(st->find.find_what);
    uint32_t rep_len = (uint32_t)strlen(st->find.replace_with);
    bool match_case = (st->find.flags & FR_MATCHCASE) != 0u;

    np_normalize_selection(st);

    if (key_len == 0u) {
        st->last_search_failed = true;
        return false;
    }

    if ((st->sel_end - st->sel_start) == key_len &&
        np_match_at(st->text, st->sel_start, st->find.find_what, key_len, match_case)) {
        if (!np_replace_selection(st, st->find.replace_with, rep_len, true)) {
            return false;
        }
        /* Advance to next occurrence just like NT 5.1 Replace dialog. */
        st->find.flags |= FR_DOWN;
        (void)np_search(st);
        return true;
    }

    st->find.flags |= FR_DOWN;
    return np_search(st);
}

uint32_t np_replace_all(NpState *st) {
    char out_buf[NP_MAX_TEXT];
    uint32_t out_len = 0u;
    uint32_t key_len = (uint32_t)strlen(st->find.find_what);
    uint32_t rep_len = (uint32_t)strlen(st->find.replace_with);
    bool match_case = (st->find.flags & FR_MATCHCASE) != 0u;
    uint32_t count = 0u;
    uint32_t i = 0u;

    if (key_len == 0u) {
        st->last_replace_count = 0u;
        return 0u;
    }

    while (i < st->text_len) {
        if (i + key_len <= st->text_len &&
            np_match_at(st->text, i, st->find.find_what, key_len, match_case)) {
            if (out_len + rep_len >= NP_MAX_TEXT) {
                st->oom_alert = true;
                st->last_replace_count = count;
                return count;
            }
            if (rep_len > 0u) {
                memcpy(out_buf + out_len, st->find.replace_with, rep_len);
                out_len += rep_len;
            }
            i += key_len;
            count++;
        } else {
            if (out_len + 1u >= NP_MAX_TEXT) {
                st->oom_alert = true;
                st->last_replace_count = count;
                return count;
            }
            out_buf[out_len++] = st->text[i++];
        }
    }

    if (count > 0u) {
        np_save_undo(st);
        memcpy(st->text, out_buf, out_len);
        st->text_len = out_len;
        st->text[st->text_len] = '\0';
        st->sel_start = 0u;
        st->sel_end = 0u;
        st->dirty = true;
        st->last_search_failed = false;
        np_update_status_text(st);
    }

    st->last_replace_count = count;
    return count;
}

/* ------------------------------------------------------------------------- */
/* GoTo Line (authentic NT 5.1 GotoDlgProc / line offset lookup)             */
/* ------------------------------------------------------------------------- */

NpGotoResult np_goto_line(NpState *st, uint32_t target_line) {
    uint32_t total_lines;
    uint32_t current_line = 1u;
    uint32_t i = 0u;

    if (st->f_wrap) {
        return NP_GOTO_ERR_WORDWRAP;
    }

    total_lines = np_count_lines(st);
    if (target_line < 1u || target_line > total_lines) {
        return NP_GOTO_ERR_RANGE;
    }

    while (i < st->text_len && current_line < target_line) {
        if (st->text[i] == '\r') {
            current_line++;
            if (i + 1u < st->text_len && st->text[i + 1u] == '\n') {
                i += 2u;
                continue;
            }
        } else if (st->text[i] == '\n') {
            current_line++;
        }
        i++;
    }

    st->sel_start = i;
    st->sel_end = i;
    np_update_status_text(st);
    return NP_GOTO_OK;
}

/* ------------------------------------------------------------------------- */
/* Word Wrap toggle and visual line wrapping                                 */
/* ------------------------------------------------------------------------- */

void np_set_word_wrap(NpState *st, bool enable) {
    if (st->f_wrap == enable) {
        return;
    }
    st->f_wrap = enable;
    st->edit_style = np_compute_edit_style(enable);
    st->edit_recreate_count++;

    /* Authentic NT 5.1: Status Bar is hidden while Word Wrap is ON and
     * restored to the saved f_status preference when Word Wrap turns OFF. */
    if (enable) {
        st->status_visible = false;
    } else {
        st->status_visible = st->f_status;
    }
    np_update_layout(st);
}

uint32_t np_compute_wrapped_lines(
    const NpState *st,
    uint32_t max_cols,
    NpVisualLine *out_lines,
    uint32_t max_lines
) {
    uint32_t count = 0u;
    uint32_t pos = 0u;
    uint32_t wrap_cols = max_cols > 0u ? max_cols : 1u;

    if (out_lines == NULL || max_lines == 0u) {
        return 0u;
    }

    if (st->text_len == 0u) {
        out_lines[0].start = 0u;
        out_lines[0].length = 0u;
        return 1u;
    }

    while (pos <= st->text_len && count < max_lines) {
        uint32_t line_start = pos;
        uint32_t line_end = pos;
        bool has_eol = false;
        uint32_t next_pos = pos;

        while (line_end < st->text_len &&
               st->text[line_end] != '\r' &&
               st->text[line_end] != '\n') {
            line_end++;
        }

        if (line_end < st->text_len) {
            has_eol = true;
            if (st->text[line_end] == '\r' &&
                line_end + 1u < st->text_len &&
                st->text[line_end + 1u] == '\n') {
                next_pos = line_end + 2u;
            } else {
                next_pos = line_end + 1u;
            }
        } else {
            next_pos = st->text_len + 1u;
        }

        if (!st->f_wrap) {
            out_lines[count].start = line_start;
            out_lines[count].length = line_end - line_start;
            count++;
        } else {
            uint32_t seg_start = line_start;
            if (seg_start == line_end) {
                out_lines[count].start = seg_start;
                out_lines[count].length = 0u;
                count++;
            } else {
                while (seg_start < line_end && count < max_lines) {
                    uint32_t rem = line_end - seg_start;
                    if (rem <= wrap_cols) {
                        out_lines[count].start = seg_start;
                        out_lines[count].length = rem;
                        count++;
                        seg_start = line_end;
                    } else {
                        uint32_t break_pos = seg_start + wrap_cols;
                        uint32_t scan = break_pos;
                        bool found_space = false;
                        while (scan > seg_start) {
                            char c = st->text[scan - 1u];
                            if (c == ' ' || c == '\t') {
                                break_pos = scan;
                                found_space = true;
                                break;
                            }
                            scan--;
                        }
                        if (!found_space) {
                            break_pos = seg_start + wrap_cols;
                        }
                        out_lines[count].start = seg_start;
                        out_lines[count].length = break_pos - seg_start;
                        count++;
                        seg_start = break_pos;
                    }
                }
            }
        }

        if (!has_eol) {
            break;
        }
        pos = next_pos;
    }

    return count;
}

/* ------------------------------------------------------------------------- */
/* Page Setup header/footer token expansion (authentic NT 5.1 TranslateString) */
/* ------------------------------------------------------------------------- */

void np_format_header_footer(
    const NpState *st,
    const char *pattern,
    uint32_t page_number,
    NpFormattedBand *out_band
) {
    NpHeaderAlign align = NP_ALIGN_CENTER;
    const char *p = pattern;
    char page_buf[32];
    const char *file_name = st->has_file ? np_file_basename(st->file_path) : NP_UNTITLED_NAME;

    memset(out_band, 0, sizeof(*out_band));
    if (pattern == NULL) {
        return;
    }

    (void)snprintf(page_buf, sizeof(page_buf), "%u", (unsigned)page_number);

    while (*p != '\0') {
        char *target;
        if (align == NP_ALIGN_LEFT) {
            target = out_band->left;
        } else if (align == NP_ALIGN_CENTER) {
            target = out_band->center;
        } else {
            target = out_band->right;
        }

        if (*p == '&') {
            p++;
            if (*p == '\0') {
                break;
            }
            switch (np_ascii_lower((uint8_t)*p)) {
                case 'l':
                    align = NP_ALIGN_LEFT;
                    break;
                case 'c':
                    align = NP_ALIGN_CENTER;
                    break;
                case 'r':
                    align = NP_ALIGN_RIGHT;
                    break;
                case 'f':
                    np_append_cstr(target, NP_MAX_HEADER_FOOTER, file_name);
                    break;
                case 'p':
                    np_append_cstr(target, NP_MAX_HEADER_FOOTER, page_buf);
                    break;
                case 'd':
                    np_append_cstr(target, NP_MAX_HEADER_FOOTER, st->current_date);
                    break;
                case 't':
                    np_append_cstr(target, NP_MAX_HEADER_FOOTER, st->current_time);
                    break;
                case '&':
                    np_append_char(target, NP_MAX_HEADER_FOOTER, '&');
                    break;
                default:
                    /* Authentic NT 5.1 TranslateString skips unrecognized &x tokens. */
                    break;
            }
            p++;
        } else {
            np_append_char(target, NP_MAX_HEADER_FOOTER, *p);
            p++;
        }
    }
}

void np_render_band_line(
    const NpFormattedBand *band,
    uint32_t line_width,
    char *out_buf,
    size_t out_cap
) {
    size_t width = (size_t)line_width;
    size_t left_len;
    size_t center_len;
    size_t right_len;
    size_t i;

    if (out_cap == 0u) {
        return;
    }
    if (width + 1u > out_cap) {
        width = out_cap - 1u;
    }
    for (i = 0u; i < width; i++) {
        out_buf[i] = ' ';
    }
    out_buf[width] = '\0';

    left_len = strlen(band->left);
    for (i = 0u; i < left_len && i < width; i++) {
        out_buf[i] = band->left[i];
    }

    center_len = strlen(band->center);
    if (center_len > 0u) {
        size_t start = width > center_len ? (width - center_len) / 2u : 0u;
        for (i = 0u; i < center_len && (start + i) < width; i++) {
            out_buf[start + i] = band->center[i];
        }
    }

    right_len = strlen(band->right);
    if (right_len > 0u) {
        size_t start = width > right_len ? (width - right_len) : 0u;
        for (i = 0u; i < right_len && (start + i) < width; i++) {
            out_buf[start + i] = band->right[i];
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Menu state update (authentic NT 5.1 NPInitMenuPopup)                      */
/* ------------------------------------------------------------------------- */

void np_init_menu_popup(NpState *st, uint32_t popup_index) {
    bool has_sel;
    bool has_text;

    np_normalize_selection(st);
    has_sel = st->sel_start != st->sel_end;
    has_text = st->text_len > 0u;

    if (popup_index == NP_MENU_EDIT) {
        st->menu.undo_state = st->can_undo ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.cut_state = has_sel ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.copy_state = has_sel ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.paste_state = st->clipboard_len > 0u ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.delete_state = has_sel ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.find_state = has_text ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.findnext_state = has_text ? NP_MF_ENABLED : NP_MF_GRAYED;
        st->menu.replace_state = NP_MF_ENABLED;
        st->menu.goto_state = st->f_wrap ? NP_MF_GRAYED : NP_MF_ENABLED;
        st->menu.selectall_state = has_text ? NP_MF_ENABLED : NP_MF_GRAYED;
    } else if (popup_index == NP_MENU_FORMAT) {
        st->menu.wordwrap_state = st->f_wrap ? (NP_MF_ENABLED | NP_MF_CHECKED) : NP_MF_ENABLED;
    } else if (popup_index == NP_MENU_VIEW) {
        if (st->f_wrap) {
            st->menu.statusbar_state = NP_MF_GRAYED;
        } else {
            st->menu.statusbar_state = st->f_status
                ? (NP_MF_ENABLED | NP_MF_CHECKED)
                : NP_MF_ENABLED;
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Command dispatcher (authentic NT 5.1 NPCommand)                           */
/* ------------------------------------------------------------------------- */

static void np_reset_new_document(NpState *st) {
    st->text_len = 0u;
    st->text[0] = '\0';
    st->undo_len = 0u;
    st->undo_text[0] = '\0';
    st->can_undo = false;
    st->sel_start = 0u;
    st->sel_end = 0u;
    st->file_path[0] = '\0';
    st->has_file = false;
    st->dirty = false;
    st->encoding = NP_ENC_ANSI;
    st->pending_save_action = 0u;
    st->active_dialog = NP_DIALOG_NONE;
    np_update_title(st);
    np_update_status_text(st);
}

intptr_t np_command(NpState *st, uint32_t wparam, intptr_t lparam) {
    uint32_t cmd_id = wparam & 0xFFFFu;
    uint32_t notify = (wparam >> 16u) & 0xFFFFu;
    (void)lparam;

    /* Notifications from child Edit control (ID_EDIT = 15). */
    if (cmd_id == ID_EDIT) {
        if (notify == EN_CHANGE) {
            st->dirty = true;
            np_update_status_text(st);
        } else if (notify == EN_ERRSPACE || notify == EN_MAXTEXT) {
            st->oom_alert = true;
        }
        return 0;
    }

    switch (cmd_id) {
        case ID_FILE_NEW:
            if (st->dirty) {
                st->pending_save_action = ID_FILE_NEW;
                st->active_dialog = NP_DIALOG_SAVE_PROMPT;
            } else {
                np_reset_new_document(st);
            }
            return 0;

        case ID_FILE_OPEN:
            if (st->dirty) {
                st->pending_save_action = ID_FILE_OPEN;
                st->active_dialog = NP_DIALOG_SAVE_PROMPT;
            } else {
                st->active_dialog = NP_DIALOG_OPEN;
            }
            return 0;

        case ID_FILE_SAVE:
            if (st->has_file) {
                st->dirty = false;
            } else {
                st->active_dialog = NP_DIALOG_SAVEAS;
            }
            return 0;

        case ID_FILE_SAVEAS:
            st->active_dialog = NP_DIALOG_SAVEAS;
            return 0;

        case ID_FILE_PAGESETUP:
            st->active_dialog = NP_DIALOG_PAGESETUP;
            return 0;

        case ID_FILE_PRINT:
            st->active_dialog = NP_DIALOG_PRINT;
            return 0;

        case ID_FILE_EXIT:
            if (st->dirty) {
                st->pending_save_action = ID_FILE_EXIT;
                st->active_dialog = NP_DIALOG_SAVE_PROMPT;
            } else {
                st->close_requested = true;
            }
            return 0;

        case ID_EDIT_UNDO:
            (void)np_undo(st);
            return 0;

        case ID_EDIT_CUT:
            np_normalize_selection(st);
            if (st->sel_start != st->sel_end) {
                uint32_t sel_len = st->sel_end - st->sel_start;
                memcpy(st->clipboard, st->text + st->sel_start, sel_len);
                st->clipboard_len = sel_len;
                st->clipboard[st->clipboard_len] = '\0';
                (void)np_replace_selection(st, "", 0u, true);
            }
            return 0;

        case ID_EDIT_COPY:
            np_normalize_selection(st);
            if (st->sel_start != st->sel_end) {
                uint32_t sel_len = st->sel_end - st->sel_start;
                memcpy(st->clipboard, st->text + st->sel_start, sel_len);
                st->clipboard_len = sel_len;
                st->clipboard[st->clipboard_len] = '\0';
            }
            return 0;

        case ID_EDIT_PASTE:
            if (st->clipboard_len > 0u) {
                (void)np_replace_selection(st, st->clipboard, st->clipboard_len, true);
            }
            return 0;

        case ID_EDIT_DELETE:
            np_normalize_selection(st);
            if (st->sel_start != st->sel_end) {
                (void)np_replace_selection(st, "", 0u, true);
            } else if (st->sel_start < st->text_len) {
                st->sel_end = st->sel_start + 1u;
                (void)np_replace_selection(st, "", 0u, true);
            }
            return 0;

        case ID_EDIT_FIND:
            st->active_dialog = NP_DIALOG_FIND;
            return 0;

        case ID_EDIT_FINDNEXT:
            if (st->find.find_what[0] == '\0') {
                st->active_dialog = NP_DIALOG_FIND;
            } else {
                (void)np_search(st);
            }
            return 0;

        case ID_EDIT_REPLACE:
            st->active_dialog = NP_DIALOG_REPLACE;
            return 0;

        case ID_EDIT_GOTO:
            if (!st->f_wrap) {
                st->active_dialog = NP_DIALOG_GOTO;
            }
            return 0;

        case ID_EDIT_SELECTALL:
            st->sel_start = 0u;
            st->sel_end = st->text_len;
            np_update_status_text(st);
            return 0;

        case ID_EDIT_TIMEDATE:
            (void)np_insert_date_time(st, false);
            return 0;

        case ID_FORMAT_WORDWRAP:
            np_set_word_wrap(st, !st->f_wrap);
            return 0;

        case ID_FORMAT_FONT:
            st->active_dialog = NP_DIALOG_FONT;
            return 0;

        case ID_VIEW_STATUSBAR:
            if (!st->f_wrap) {
                st->f_status = !st->f_status;
                st->status_visible = st->f_status;
                np_update_layout(st);
            }
            return 0;

        case ID_HELP_TOPICS:
            return 0;

        case ID_HELP_ABOUT:
            st->active_dialog = NP_DIALOG_ABOUT;
            return 0;

        default:
            return 1;
    }
}

void np_resolve_save_prompt(NpState *st, uint32_t button_id) {
    uint32_t action = st->pending_save_action;
    st->active_dialog = NP_DIALOG_NONE;
    st->pending_save_action = 0u;

    if (button_id == IDCANCEL) {
        return;
    }
    if (button_id == IDYES) {
        if (!st->has_file) {
            st->active_dialog = NP_DIALOG_SAVEAS;
            return;
        }
        st->dirty = false;
    }
    /* Both IDYES (with file) and IDNO proceed with the pending action. */
    if (action == ID_FILE_NEW) {
        np_reset_new_document(st);
    } else if (action == ID_FILE_OPEN) {
        st->active_dialog = NP_DIALOG_OPEN;
    } else if (action == ID_FILE_EXIT) {
        st->close_requested = true;
    }
}

/* ------------------------------------------------------------------------- */
/* Exact NPWndProc (NT 5.1 main window procedure)                            */
/* ------------------------------------------------------------------------- */

intptr_t np_wnd_proc(NpState *st, uint32_t msg, uint32_t wparam, intptr_t lparam) {
    if (msg == WM_FINDMSGSTRING) {
        uint32_t flags = st->find.flags;
        if ((flags & FR_DIALOGTERM) != 0u) {
            st->active_dialog = NP_DIALOG_NONE;
            st->find.flags &= ~FR_DIALOGTERM;
        } else if ((flags & FR_FINDNEXT) != 0u) {
            (void)np_search(st);
        } else if ((flags & FR_REPLACE) != 0u) {
            (void)np_replace_one(st);
        } else if ((flags & FR_REPLACEALL) != 0u) {
            (void)np_replace_all(st);
        }
        return 0;
    }

    switch (msg) {
        case WM_CREATE:
            st->edit_style = np_compute_edit_style(st->f_wrap);
            st->status_visible = st->f_status && !st->f_wrap;
            np_update_title(st);
            np_update_status_text(st);
            np_update_layout(st);
            return 0;

        case WM_SIZE:
            st->client_width = (int32_t)(lparam & 0xFFFF);
            st->client_height = (int32_t)((lparam >> 16) & 0xFFFF);
            np_update_layout(st);
            return 0;

        case WM_SETFOCUS:
            st->edit_focused = true;
            return 0;

        case WM_ACTIVATE:
            st->active = (wparam & 0xFFFFu) != 0u;
            if (st->active) {
                st->edit_focused = true;
            }
            return 0;

        case WM_INITMENUPOPUP:
            np_init_menu_popup(st, (uint32_t)(lparam & 0xFFFF));
            return 0;

        case WM_COMMAND:
            return np_command(st, wparam, lparam);

        case WM_KEYDOWN:
            if (wparam == VK_F3) {
                return np_command(st, ID_EDIT_FINDNEXT, 0);
            }
            if (wparam == VK_F5) {
                return np_command(st, ID_EDIT_TIMEDATE, 0);
            }
            if (wparam == VK_DELETE) {
                return np_command(st, ID_EDIT_DELETE, 0);
            }
            if (wparam == VK_BACK) {
                np_normalize_selection(st);
                if (st->sel_start != st->sel_end) {
                    (void)np_replace_selection(st, "", 0u, true);
                } else if (st->sel_start > 0u) {
                    if (st->sel_start >= 2u &&
                        st->text[st->sel_start - 2u] == '\r' &&
                        st->text[st->sel_start - 1u] == '\n') {
                        st->sel_start -= 2u;
                    } else {
                        st->sel_start -= 1u;
                    }
                    (void)np_replace_selection(st, "", 0u, true);
                }
                return 0;
            }
            return 0;

        case WM_CHAR:
            if (wparam == VK_RETURN) {
                (void)np_replace_selection(st, "\r\n", 2u, true);
                return 0;
            }
            if (wparam == VK_TAB) {
                (void)np_replace_selection(st, "\t", 1u, true);
                return 0;
            }
            if (wparam >= 0x20u && wparam <= 0x7Eu) {
                char ch = (char)wparam;
                (void)np_replace_selection(st, &ch, 1u, true);
                return 0;
            }
            return 0;

        case WM_CLOSE:
            if (st->dirty) {
                st->pending_save_action = ID_FILE_EXIT;
                st->active_dialog = NP_DIALOG_SAVE_PROMPT;
            } else {
                st->close_requested = true;
            }
            return 0;

        case WM_QUERYENDSESSION:
            if (st->dirty) {
                st->pending_save_action = ID_FILE_EXIT;
                st->active_dialog = NP_DIALOG_SAVE_PROMPT;
                return 0;
            }
            return 1;

        case WM_ENDSESSION:
            if (wparam != 0u) {
                st->destroyed = true;
            }
            return 0;

        case WM_DESTROY:
            st->destroyed = true;
            return 0;

        default:
            return 0;
    }
}
