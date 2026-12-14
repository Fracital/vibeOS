/*
 * C11 reference implementation of Notepad++ (Scintilla editor, multi-tab heap
 * engine, 7 syntax lexers, code folding, Find-in-Files, Macro record/replay,
 * RGBA32 renderer, and NPPH + CRC-32 HWND/Heap snapshot/restore).
 *
 * Compiles cleanly with:
 *   cc -std=c11 -Wall -Wextra -Werror -c recomp-c/thirdparty/notepadpp_c.c
 */

#include <ctype.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Window classes, HWNDs, menu command IDs, and Scintilla messages           */
/* ------------------------------------------------------------------------- */

#define NPP_CLASS_MAIN      "Notepad++"
#define NPP_CLASS_SCINTILLA "Scintilla"
#define NPP_CLASS_TAB       "SysTabControl32"
#define NPP_CLASS_STATUSBAR "msctls_statusbar32"
#define NPP_CLASS_FINDDLG   "#32770"

#define NPP_SNAPSHOT_MAGIC_0 'N'
#define NPP_SNAPSHOT_MAGIC_1 'P'
#define NPP_SNAPSHOT_MAGIC_2 'P'
#define NPP_SNAPSHOT_MAGIC_3 'H'
#define NPP_SNAPSHOT_VERSION 1u

/* Notepad++ menu command IDs (menuCmdID.h) */
#define IDM_FILE_NEW                   41001u
#define IDM_FILE_OPEN                  41002u
#define IDM_FILE_CLOSE                 41003u
#define IDM_FILE_CLOSEALL              41004u
#define IDM_FILE_SAVE                  41006u
#define IDM_FILE_SAVEAS                41008u
#define IDM_FILE_EXIT                  41011u

#define IDM_EDIT_CUT                   42001u
#define IDM_EDIT_COPY                  42002u
#define IDM_EDIT_UNDO                  42003u
#define IDM_EDIT_REDO                  42004u
#define IDM_EDIT_PASTE                 42005u
#define IDM_EDIT_DELETE                42006u
#define IDM_EDIT_SELECTALL             42007u

#define IDM_MACRO_STARTRECORDINGMACRO  42018u
#define IDM_MACRO_STOPRECORDINGMACRO   42019u
#define IDM_MACRO_PLAYBACKRECORDEDMACRO 42021u

#define IDM_SEARCH_FIND                43001u
#define IDM_SEARCH_FINDNEXT            43002u
#define IDM_SEARCH_REPLACE             43003u
#define IDM_SEARCH_GOTOLINE            43004u
#define IDM_SEARCH_TOGGLE_BOOKMARK     43005u
#define IDM_SEARCH_NEXT_BOOKMARK       43006u
#define IDM_SEARCH_PREV_BOOKMARK       43007u
#define IDM_SEARCH_FINDINFILES         43013u

#define IDM_VIEW_CLONE_TO_OTHER_VIEW   44010u
#define IDM_VIEW_FOLD_CURRENT          44029u
#define IDM_VIEW_UNFOLD_CURRENT        44030u
#define IDM_VIEW_DARKMODE              44099u

/* Scintilla message constants (Scintilla.h) */
#define SCI_ADDTEXT                    2001u
#define SCI_GETLENGTH                  2006u
#define SCI_GETCURRENTPOS              2008u
#define SCI_GETANCHOR                  2009u
#define SCI_REDO                       2011u
#define SCI_CANREDO                    2016u
#define SCI_GOTOLINE                   2024u
#define SCI_GOTOPOS                    2025u
#define SCI_GETEOLMODE                 2030u
#define SCI_SETEOLMODE                 2031u
#define SCI_MARKERADD                  2043u
#define SCI_MARKERDELETE               2044u
#define SCI_MARKERGET                  2046u
#define SCI_SETSEL                     2160u
#define SCI_LINESCROLL                 2168u
#define SCI_CANUNDO                    2174u
#define SCI_UNDO                       2176u
#define SCI_SETTEXT                    2181u
#define SCI_GETTEXT                    2182u
#define SCI_SETOVERTYPE                2186u
#define SCI_GETOVERTYPE                2187u
#define SCI_TOGGLEFOLD                 2231u
#define SCI_STARTRECORD                3001u
#define SCI_STOPRECORD                 3002u

/* ------------------------------------------------------------------------- */
/* Enumerations                                                              */
/* ------------------------------------------------------------------------- */

typedef enum {
    NPP_LANG_PLAIN = 0,
    NPP_LANG_CPP = 1,
    NPP_LANG_RUST = 2,
    NPP_LANG_JSTS = 3,
    NPP_LANG_PYTHON = 4,
    NPP_LANG_HTMLXML = 5,
    NPP_LANG_JSON = 6,
    NPP_LANG_BATCH = 7
} NppLang;

typedef enum {
    NPP_TOK_DEFAULT = 0,
    NPP_TOK_KEYWORD = 1,
    NPP_TOK_TYPE = 2,
    NPP_TOK_STRING = 3,
    NPP_TOK_COMMENT = 4,
    NPP_TOK_NUMBER = 5,
    NPP_TOK_PREPROC = 6,
    NPP_TOK_OPERATOR = 7,
    NPP_TOK_TAG = 8,
    NPP_TOK_ATTR = 9,
    NPP_TOK_VARIABLE = 10
} NppTokenKind;

typedef enum {
    NPP_EOL_CRLF = 0,
    NPP_EOL_LF = 1
} NppEolMode;

typedef enum {
    NPP_THEME_CLASSIC = 0,
    NPP_THEME_DARK = 1
} NppTheme;

typedef enum {
    NPP_MACRO_INSERT_TEXT = 0,
    NPP_MACRO_DELETE_BACK = 1,
    NPP_MACRO_DELETE_FORWARD = 2,
    NPP_MACRO_MOVE_CARET = 3,
    NPP_MACRO_NEWLINE = 4,
    NPP_MACRO_TAB = 5,
    NPP_MACRO_TOGGLE_BOOKMARK = 6
} NppMacroOpKind;

/* ------------------------------------------------------------------------- */
/* Data structures                                                           */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t start;
    uint32_t end;
    NppTokenKind kind;
} NppToken;

typedef struct {
    uint32_t offset;
    char *removed;
    size_t removed_len;
    char *inserted;
    size_t inserted_len;
    uint32_t caret_before;
    uint32_t anchor_before;
    uint32_t caret_after;
    uint32_t anchor_after;
} NppUndoEntry;

typedef struct {
    uint32_t id;
    char title[128];
    char path[260];
    char *buf;
    size_t len;
    size_t cap;
    uint32_t *line_starts;
    uint32_t line_count;
    uint32_t line_cap;
    uint32_t caret;
    uint32_t anchor;
    uint32_t scroll_line;
    uint32_t scroll_col;
    uint32_t *bookmarks;
    uint32_t bookmark_count;
    uint32_t bookmark_cap;
    uint32_t *folded_lines;
    uint32_t folded_count;
    uint32_t folded_cap;
    NppUndoEntry *undo_stack;
    uint32_t undo_count;
    uint32_t undo_cap;
    NppUndoEntry *redo_stack;
    uint32_t redo_count;
    uint32_t redo_cap;
    NppLang lang;
    NppEolMode eol_mode;
    bool dirty;
    bool pinned;
    bool overtype;
} NppDocument;

typedef struct {
    NppMacroOpKind kind;
    int32_t delta;
    char *text;
    size_t text_len;
} NppMacroOp;

typedef struct {
    uint32_t tab_id;
    char title[128];
    uint32_t line_1based;
    uint32_t col_1based;
    uint32_t byte_offset;
    char preview[160];
} NppFindMatch;

typedef struct {
    uint32_t main_hwnd;
    uint32_t scintilla_hwnd;
    uint32_t tab_hwnd;
    uint32_t status_hwnd;
    uint32_t find_dlg_hwnd;

    NppDocument *tabs;
    uint32_t tab_count;
    uint32_t tab_cap;
    uint32_t active_tab;
    uint32_t next_tab_id;

    bool split_view;
    uint32_t secondary_tab;
    bool secondary_focused;

    NppTheme theme;
    bool find_dlg_open;
    char find_query[256];
    char replace_text[256];
    bool find_match_case;
    bool find_whole_word;

    bool macro_recording;
    NppMacroOp *macro_ops;
    uint32_t macro_count;
    uint32_t macro_cap;

    char *clipboard;
    size_t clipboard_len;
} NppState;

/* ------------------------------------------------------------------------- */
/* Utility helpers                                                           */
/* ------------------------------------------------------------------------- */

static uint32_t npp_crc32(const uint8_t *data, size_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= (uint32_t)data[i];
        for (int b = 0; b < 8; ++b) {
            uint32_t mask = (uint32_t)(-(int32_t)(crc & 1u));
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return ~crc;
}

static char *npp_strdup_n(const char *s, size_t n) {
    char *out = (char *)malloc(n + 1);
    if (!out) return NULL;
    if (n > 0 && s) {
        memcpy(out, s, n);
    }
    out[n] = '\0';
    return out;
}

static void npp_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t n = strlen(src);
    if (n >= dst_cap) n = dst_cap - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

static bool npp_is_ident_start(char c) {
    unsigned char u = (unsigned char)c;
    return isalpha(u) || c == '_' || c == '$';
}

static bool npp_is_ident_char(char c) {
    unsigned char u = (unsigned char)c;
    return isalnum(u) || c == '_' || c == '$';
}

static bool npp_str_eq_ci(const char *a, size_t alen, const char *b) {
    size_t blen = strlen(b);
    if (alen != blen) return false;
    for (size_t i = 0; i < alen; ++i) {
        if (tolower((unsigned char)a[i]) != tolower((unsigned char)b[i])) {
            return false;
        }
    }
    return true;
}

static bool npp_str_eq_n(const char *a, size_t alen, const char *b) {
    size_t blen = strlen(b);
    return alen == blen && memcmp(a, b, alen) == 0;
}

const char *npp_lang_name(NppLang lang) {
    switch (lang) {
        case NPP_LANG_CPP: return "C++";
        case NPP_LANG_RUST: return "Rust";
        case NPP_LANG_JSTS: return "JavaScript/TypeScript";
        case NPP_LANG_PYTHON: return "Python";
        case NPP_LANG_HTMLXML: return "HTML/XML";
        case NPP_LANG_JSON: return "JSON";
        case NPP_LANG_BATCH: return "Batch";
        default: return "Normal text file";
    }
}

NppLang npp_detect_lang(const char *filename) {
    if (!filename) return NPP_LANG_PLAIN;
    const char *dot = strrchr(filename, '.');
    if (!dot || dot[1] == '\0') return NPP_LANG_PLAIN;
    const char *ext = dot + 1;
    size_t elen = strlen(ext);
    if (npp_str_eq_ci(ext, elen, "c") || npp_str_eq_ci(ext, elen, "h") ||
        npp_str_eq_ci(ext, elen, "cpp") || npp_str_eq_ci(ext, elen, "hpp") ||
        npp_str_eq_ci(ext, elen, "cc") || npp_str_eq_ci(ext, elen, "cxx")) {
        return NPP_LANG_CPP;
    }
    if (npp_str_eq_ci(ext, elen, "rs")) return NPP_LANG_RUST;
    if (npp_str_eq_ci(ext, elen, "js") || npp_str_eq_ci(ext, elen, "ts") ||
        npp_str_eq_ci(ext, elen, "jsx") || npp_str_eq_ci(ext, elen, "tsx") ||
        npp_str_eq_ci(ext, elen, "mjs")) {
        return NPP_LANG_JSTS;
    }
    if (npp_str_eq_ci(ext, elen, "py") || npp_str_eq_ci(ext, elen, "pyw")) {
        return NPP_LANG_PYTHON;
    }
    if (npp_str_eq_ci(ext, elen, "html") || npp_str_eq_ci(ext, elen, "htm") ||
        npp_str_eq_ci(ext, elen, "xml") || npp_str_eq_ci(ext, elen, "svg")) {
        return NPP_LANG_HTMLXML;
    }
    if (npp_str_eq_ci(ext, elen, "json")) return NPP_LANG_JSON;
    if (npp_str_eq_ci(ext, elen, "bat") || npp_str_eq_ci(ext, elen, "cmd")) {
        return NPP_LANG_BATCH;
    }
    return NPP_LANG_PLAIN;
}

/* ------------------------------------------------------------------------- */
/* Document buffer, line index, bookmarks, folding, and undo/redo            */
/* ------------------------------------------------------------------------- */

static void npp_free_undo_entries(NppUndoEntry *arr, uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) {
        free(arr[i].removed);
        free(arr[i].inserted);
    }
    free(arr);
}

static void npp_doc_rebuild_lines(NppDocument *doc) {
    uint32_t needed = 1;
    for (size_t i = 0; i < doc->len; ++i) {
        if (doc->buf[i] == '\n') needed++;
    }
    if (needed > doc->line_cap) {
        uint32_t new_cap = needed + 16;
        uint32_t *nl = (uint32_t *)realloc(doc->line_starts, (size_t)new_cap * sizeof(uint32_t));
        if (!nl) return;
        doc->line_starts = nl;
        doc->line_cap = new_cap;
    }
    uint32_t idx = 0;
    doc->line_starts[idx++] = 0;
    for (size_t i = 0; i < doc->len; ++i) {
        if (doc->buf[i] == '\n') {
            doc->line_starts[idx++] = (uint32_t)(i + 1);
        }
    }
    doc->line_count = idx;
}

static void npp_doc_init(NppDocument *doc, uint32_t id, const char *title, const char *text) {
    memset(doc, 0, sizeof(*doc));
    doc->id = id;
    npp_copy_str(doc->title, sizeof(doc->title), title ? title : "new 1");
    doc->lang = npp_detect_lang(doc->title);
    doc->eol_mode = NPP_EOL_CRLF;
    size_t tlen = text ? strlen(text) : 0;
    doc->cap = tlen + 64;
    doc->buf = (char *)malloc(doc->cap);
    if (doc->buf) {
        if (tlen > 0) memcpy(doc->buf, text, tlen);
        doc->buf[tlen] = '\0';
        doc->len = tlen;
    }
    npp_doc_rebuild_lines(doc);
}

static void npp_doc_free(NppDocument *doc) {
    free(doc->buf);
    free(doc->line_starts);
    free(doc->bookmarks);
    free(doc->folded_lines);
    npp_free_undo_entries(doc->undo_stack, doc->undo_count);
    npp_free_undo_entries(doc->redo_stack, doc->redo_count);
    memset(doc, 0, sizeof(*doc));
}

static bool npp_u32_set_contains(const uint32_t *arr, uint32_t count, uint32_t val) {
    for (uint32_t i = 0; i < count; ++i) {
        if (arr[i] == val) return true;
    }
    return false;
}

static void npp_u32_set_toggle(uint32_t **arr, uint32_t *count, uint32_t *cap, uint32_t val) {
    for (uint32_t i = 0; i < *count; ++i) {
        if ((*arr)[i] == val) {
            for (uint32_t j = i + 1; j < *count; ++j) {
                (*arr)[j - 1] = (*arr)[j];
            }
            (*count)--;
            return;
        }
    }
    if (*count >= *cap) {
        uint32_t nc = (*cap == 0) ? 8u : (*cap * 2u);
        uint32_t *na = (uint32_t *)realloc(*arr, (size_t)nc * sizeof(uint32_t));
        if (!na) return;
        *arr = na;
        *cap = nc;
    }
    (*arr)[(*count)++] = val;
}

void npp_doc_line_span(const NppDocument *doc, uint32_t line, uint32_t *out_start, uint32_t *out_end) {
    if (line >= doc->line_count) {
        *out_start = (uint32_t)doc->len;
        *out_end = (uint32_t)doc->len;
        return;
    }
    uint32_t s = doc->line_starts[line];
    uint32_t e = (line + 1 < doc->line_count) ? doc->line_starts[line + 1] : (uint32_t)doc->len;
    while (e > s && (doc->buf[e - 1] == '\n' || doc->buf[e - 1] == '\r')) {
        e--;
    }
    *out_start = s;
    *out_end = e;
}

uint32_t npp_doc_line_from_offset(const NppDocument *doc, uint32_t offset) {
    if (doc->line_count == 0) return 0;
    uint32_t lo = 0;
    uint32_t hi = doc->line_count - 1;
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo + 1) / 2;
        if (doc->line_starts[mid] <= offset) {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    return lo;
}

static void npp_doc_replace_raw(NppDocument *doc, uint32_t start, uint32_t end, const char *ins, size_t ins_len) {
    if (start > doc->len) start = (uint32_t)doc->len;
    if (end > doc->len) end = (uint32_t)doc->len;
    if (end < start) end = start;
    size_t rem_len = (size_t)(end - start);
    size_t new_len = doc->len - rem_len + ins_len;
    if (new_len + 1 > doc->cap) {
        size_t nc = (new_len + 1) * 2;
        char *nb = (char *)realloc(doc->buf, nc);
        if (!nb) return;
        doc->buf = nb;
        doc->cap = nc;
    }
    memmove(doc->buf + start + ins_len, doc->buf + end, doc->len - end);
    if (ins_len > 0 && ins) {
        memcpy(doc->buf + start, ins, ins_len);
    }
    doc->len = new_len;
    doc->buf[doc->len] = '\0';
    npp_doc_rebuild_lines(doc);
}

static void npp_push_undo(NppUndoEntry **stack, uint32_t *count, uint32_t *cap, NppUndoEntry e) {
    if (*count >= *cap) {
        uint32_t nc = (*cap == 0) ? 16u : (*cap * 2u);
        NppUndoEntry *ns = (NppUndoEntry *)realloc(*stack, (size_t)nc * sizeof(NppUndoEntry));
        if (!ns) {
            free(e.removed);
            free(e.inserted);
            return;
        }
        *stack = ns;
        *cap = nc;
    }
    (*stack)[(*count)++] = e;
}

void npp_doc_edit(NppDocument *doc, uint32_t start, uint32_t end, const char *ins, size_t ins_len) {
    if (start > doc->len) start = (uint32_t)doc->len;
    if (end > doc->len) end = (uint32_t)doc->len;
    if (end < start) {
        uint32_t tmp = start;
        start = end;
        end = tmp;
    }
    NppUndoEntry e;
    e.offset = start;
    e.removed_len = (size_t)(end - start);
    e.removed = npp_strdup_n(doc->buf + start, e.removed_len);
    e.inserted_len = ins_len;
    e.inserted = npp_strdup_n(ins, ins_len);
    e.caret_before = doc->caret;
    e.anchor_before = doc->anchor;

    npp_doc_replace_raw(doc, start, end, ins, ins_len);
    doc->caret = start + (uint32_t)ins_len;
    doc->anchor = doc->caret;
    e.caret_after = doc->caret;
    e.anchor_after = doc->anchor;
    doc->dirty = true;

    npp_push_undo(&doc->undo_stack, &doc->undo_count, &doc->undo_cap, e);
    npp_free_undo_entries(doc->redo_stack, doc->redo_count);
    doc->redo_stack = NULL;
    doc->redo_count = 0;
    doc->redo_cap = 0;
}

bool npp_doc_undo(NppDocument *doc) {
    if (doc->undo_count == 0) return false;
    NppUndoEntry e = doc->undo_stack[--doc->undo_count];
    npp_doc_replace_raw(doc, e.offset, e.offset + (uint32_t)e.inserted_len, e.removed, e.removed_len);
    doc->caret = e.caret_before;
    doc->anchor = e.anchor_before;
    doc->dirty = true;
    npp_push_undo(&doc->redo_stack, &doc->redo_count, &doc->redo_cap, e);
    return true;
}

bool npp_doc_redo(NppDocument *doc) {
    if (doc->redo_count == 0) return false;
    NppUndoEntry e = doc->redo_stack[--doc->redo_count];
    npp_doc_replace_raw(doc, e.offset, e.offset + (uint32_t)e.removed_len, e.inserted, e.inserted_len);
    doc->caret = e.caret_after;
    doc->anchor = e.anchor_after;
    doc->dirty = true;
    npp_push_undo(&doc->undo_stack, &doc->undo_count, &doc->undo_cap, e);
    return true;
}

/* ------------------------------------------------------------------------- */
/* Brace-depth / indentation code folding                                    */
/* ------------------------------------------------------------------------- */

int32_t npp_doc_fold_end_line(const NppDocument *doc, uint32_t header_line) {
    if (header_line >= doc->line_count) return -1;
    uint32_t s = 0, e = 0;
    npp_doc_line_span(doc, header_line, &s, &e);
    int32_t opens = 0;
    int32_t closes = 0;
    for (uint32_t i = s; i < e; ++i) {
        if (doc->buf[i] == '{') opens++;
        else if (doc->buf[i] == '}') closes++;
    }
    if (opens > closes) {
        int32_t depth = opens - closes;
        for (uint32_t ln = header_line + 1; ln < doc->line_count; ++ln) {
            uint32_t ls = 0, le = 0;
            npp_doc_line_span(doc, ln, &ls, &le);
            for (uint32_t i = ls; i < le; ++i) {
                if (doc->buf[i] == '{') depth++;
                else if (doc->buf[i] == '}') depth--;
            }
            if (depth <= 0) {
                return (int32_t)ln;
            }
        }
        return (int32_t)(doc->line_count - 1);
    }
    if (doc->lang == NPP_LANG_PYTHON) {
        uint32_t trim_end = e;
        while (trim_end > s && (doc->buf[trim_end - 1] == ' ' || doc->buf[trim_end - 1] == '\t')) {
            trim_end--;
        }
        if (trim_end > s && doc->buf[trim_end - 1] == ':') {
            uint32_t base_indent = 0;
            while (s + base_indent < e && (doc->buf[s + base_indent] == ' ' || doc->buf[s + base_indent] == '\t')) {
                base_indent++;
            }
            int32_t last_body = -1;
            for (uint32_t ln = header_line + 1; ln < doc->line_count; ++ln) {
                uint32_t ls = 0, le = 0;
                npp_doc_line_span(doc, ln, &ls, &le);
                uint32_t ind = 0;
                while (ls + ind < le && (doc->buf[ls + ind] == ' ' || doc->buf[ls + ind] == '\t')) {
                    ind++;
                }
                if (ls + ind == le) continue;
                if (ind > base_indent) {
                    last_body = (int32_t)ln;
                } else {
                    break;
                }
            }
            return last_body;
        }
    }
    return -1;
}

bool npp_doc_is_line_hidden(const NppDocument *doc, uint32_t line) {
    for (uint32_t i = 0; i < doc->folded_count; ++i) {
        uint32_t hdr = doc->folded_lines[i];
        if (hdr < line) {
            int32_t end_ln = npp_doc_fold_end_line(doc, hdr);
            if (end_ln >= 0 && line <= (uint32_t)end_ln) {
                return true;
            }
        }
    }
    return false;
}

void npp_doc_toggle_fold(NppDocument *doc, uint32_t line) {
    if (npp_doc_fold_end_line(doc, line) < 0) return;
    npp_u32_set_toggle(&doc->folded_lines, &doc->folded_count, &doc->folded_cap, line);
}

/* ------------------------------------------------------------------------- */
/* Syntax lexers (C/C++, Rust, JS/TS, Python, HTML/XML, JSON, Batch/CMD)     */
/* ------------------------------------------------------------------------- */

static bool npp_in_word_list(const char *w, size_t wlen, const char *const *list, bool ci) {
    for (size_t i = 0; list[i] != NULL; ++i) {
        if (ci ? npp_str_eq_ci(w, wlen, list[i]) : npp_str_eq_n(w, wlen, list[i])) {
            return true;
        }
    }
    return false;
}

static const char *const CPP_KEYWORDS[] = {
    "auto", "break", "case", "const", "continue", "default", "do", "else",
    "enum", "extern", "for", "goto", "if", "inline", "namespace", "return",
    "sizeof", "static", "struct", "switch", "template", "typedef", "union",
    "using", "virtual", "volatile", "while", "class", "public", "private",
    "protected", "nullptr", "true", "false", NULL
};
static const char *const CPP_TYPES[] = {
    "void", "bool", "char", "short", "int", "long", "float", "double",
    "signed", "unsigned", "size_t", "uint8_t", "uint16_t", "uint32_t",
    "uint64_t", "int32_t", "int64_t", NULL
};

static const char *const RUST_KEYWORDS[] = {
    "as", "async", "await", "break", "const", "continue", "crate", "else",
    "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
    "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self",
    "static", "struct", "super", "trait", "true", "type", "unsafe", "use",
    "where", "while", NULL
};
static const char *const RUST_TYPES[] = {
    "bool", "char", "str", "u8", "u16", "u32", "u64", "u128", "usize",
    "i8", "i16", "i32", "i64", "i128", "isize", "f32", "f64",
    "String", "Vec", "Option", "Result", NULL
};

static const char *const JSTS_KEYWORDS[] = {
    "async", "await", "break", "case", "catch", "class", "const", "continue",
    "default", "delete", "do", "else", "export", "extends", "false", "finally",
    "for", "function", "if", "import", "in", "instanceof", "interface", "let",
    "new", "null", "of", "return", "static", "super", "switch", "this",
    "throw", "true", "try", "type", "typeof", "undefined", "var", "void",
    "while", "yield", NULL
};

static const char *const PY_KEYWORDS[] = {
    "False", "None", "True", "and", "as", "assert", "async", "await", "break",
    "class", "continue", "def", "del", "elif", "else", "except", "finally",
    "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal",
    "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", NULL
};

static const char *const BATCH_KEYWORDS[] = {
    "echo", "off", "on", "set", "setlocal", "endlocal", "if", "else", "for",
    "in", "do", "goto", "call", "exit", "start", "cd", "dir", "copy", "del",
    "mkdir", "rmdir", "exist", "not", "defined", "errorlevel", "pause", NULL
};

static void npp_push_tok(NppToken *out, uint32_t *count, uint32_t max_toks, uint32_t s, uint32_t e, NppTokenKind k) {
    if (*count < max_toks && e > s) {
        out[*count].start = s;
        out[*count].end = e;
        out[*count].kind = k;
        (*count)++;
    }
}

uint32_t npp_lex_line(NppLang lang, const char *line, uint32_t len, NppToken *out, uint32_t max_toks) {
    uint32_t count = 0;
    if (lang == NPP_LANG_PLAIN || len == 0) {
        npp_push_tok(out, &count, max_toks, 0, len, NPP_TOK_DEFAULT);
        return count;
    }

    uint32_t i = 0;
    if (lang == NPP_LANG_HTMLXML) {
        while (i < len) {
            if (i + 3 < len && memcmp(line + i, "<!--", 4) == 0) {
                uint32_t s = i;
                i += 4;
                while (i + 2 < len && memcmp(line + i, "-->", 3) != 0) i++;
                if (i + 2 < len) i += 3;
                else i = len;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_COMMENT);
            } else if (line[i] == '<') {
                uint32_t s = i++;
                if (i < len && (line[i] == '/' || line[i] == '!' || line[i] == '?')) i++;
                while (i < len && (isalnum((unsigned char)line[i]) || line[i] == '-' || line[i] == ':' || line[i] == '_')) i++;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_TAG);
                while (i < len && line[i] != '>') {
                    if (isspace((unsigned char)line[i])) {
                        uint32_t ws = i;
                        while (i < len && isspace((unsigned char)line[i])) i++;
                        npp_push_tok(out, &count, max_toks, ws, i, NPP_TOK_DEFAULT);
                    } else if (line[i] == '"' || line[i] == '\'') {
                        char q = line[i];
                        uint32_t qs = i++;
                        while (i < len && line[i] != q) i++;
                        if (i < len) i++;
                        npp_push_tok(out, &count, max_toks, qs, i, NPP_TOK_STRING);
                    } else if (isalpha((unsigned char)line[i]) || line[i] == '_') {
                        uint32_t as = i++;
                        while (i < len && (isalnum((unsigned char)line[i]) || line[i] == '-' || line[i] == ':' || line[i] == '_')) i++;
                        npp_push_tok(out, &count, max_toks, as, i, NPP_TOK_ATTR);
                    } else {
                        npp_push_tok(out, &count, max_toks, i, i + 1, NPP_TOK_OPERATOR);
                        i++;
                    }
                }
                if (i < len && line[i] == '>') {
                    npp_push_tok(out, &count, max_toks, i, i + 1, NPP_TOK_TAG);
                    i++;
                }
            } else {
                uint32_t s = i;
                while (i < len && line[i] != '<') i++;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_DEFAULT);
            }
        }
        return count;
    }

    if (lang == NPP_LANG_BATCH) {
        while (i < len && isspace((unsigned char)line[i])) i++;
        if (i < len && ((i + 1 < len && line[i] == ':' && line[i + 1] == ':') ||
                        (i + 3 <= len && npp_str_eq_ci(line + i, 3, "rem") &&
                         (i + 3 == len || isspace((unsigned char)line[i + 3]))))) {
            npp_push_tok(out, &count, max_toks, 0, len, NPP_TOK_COMMENT);
            return count;
        }
        i = 0;
        while (i < len) {
            if (line[i] == '%') {
                uint32_t s = i++;
                while (i < len && line[i] != '%' && !isspace((unsigned char)line[i])) i++;
                if (i < len && line[i] == '%') i++;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_VARIABLE);
            } else if (line[i] == '"') {
                uint32_t s = i++;
                while (i < len && line[i] != '"') i++;
                if (i < len) i++;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_STRING);
            } else if (isalpha((unsigned char)line[i])) {
                uint32_t s = i++;
                while (i < len && (isalnum((unsigned char)line[i]) || line[i] == '_')) i++;
                NppTokenKind k = npp_in_word_list(line + s, i - s, BATCH_KEYWORDS, true)
                                     ? NPP_TOK_KEYWORD
                                     : NPP_TOK_DEFAULT;
                npp_push_tok(out, &count, max_toks, s, i, k);
            } else if (isdigit((unsigned char)line[i])) {
                uint32_t s = i++;
                while (i < len && isdigit((unsigned char)line[i])) i++;
                npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_NUMBER);
            } else {
                npp_push_tok(out, &count, max_toks, i, i + 1,
                             (line[i] == '@' || line[i] == '=' || line[i] == '|')
                                 ? NPP_TOK_OPERATOR
                                 : NPP_TOK_DEFAULT);
                i++;
            }
        }
        return count;
    }

    /* C/C++, Rust, JS/TS, Python, JSON */
    if (lang == NPP_LANG_CPP) {
        uint32_t p = 0;
        while (p < len && isspace((unsigned char)line[p])) p++;
        if (p < len && line[p] == '#') {
            npp_push_tok(out, &count, max_toks, p, len, NPP_TOK_PREPROC);
            return count;
        }
    }

    while (i < len) {
        char c = line[i];
        if (isspace((unsigned char)c)) {
            uint32_t s = i++;
            while (i < len && isspace((unsigned char)line[i])) i++;
            npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_DEFAULT);
        } else if (lang == NPP_LANG_PYTHON && c == '#') {
            npp_push_tok(out, &count, max_toks, i, len, NPP_TOK_COMMENT);
            break;
        } else if (lang != NPP_LANG_PYTHON && lang != NPP_LANG_JSON &&
                   i + 1 < len && c == '/' && line[i + 1] == '/') {
            npp_push_tok(out, &count, max_toks, i, len, NPP_TOK_COMMENT);
            break;
        } else if (lang != NPP_LANG_PYTHON && lang != NPP_LANG_JSON &&
                   i + 1 < len && c == '/' && line[i + 1] == '*') {
            uint32_t s = i;
            i += 2;
            while (i + 1 < len && !(line[i] == '*' && line[i + 1] == '/')) i++;
            if (i + 1 < len) i += 2;
            else i = len;
            npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_COMMENT);
        } else if (lang == NPP_LANG_RUST && c == '#' && i + 1 < len &&
                   (line[i + 1] == '[' || line[i + 1] == '!')) {
            uint32_t s = i++;
            while (i < len && line[i] != ']') i++;
            if (i < len) i++;
            npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_PREPROC);
        } else if (c == '"' || (c == '\'' && lang != NPP_LANG_JSON) ||
                   (c == '`' && lang == NPP_LANG_JSTS)) {
            char q = c;
            uint32_t s = i++;
            while (i < len && line[i] != q) {
                if (line[i] == '\\' && i + 1 < len) i += 2;
                else i++;
            }
            if (i < len) i++;
            NppTokenKind k = NPP_TOK_STRING;
            if (lang == NPP_LANG_JSON) {
                uint32_t peek = i;
                while (peek < len && isspace((unsigned char)line[peek])) peek++;
                if (peek < len && line[peek] == ':') k = NPP_TOK_ATTR;
            }
            npp_push_tok(out, &count, max_toks, s, i, k);
        } else if (isdigit((unsigned char)c) || (c == '-' && lang == NPP_LANG_JSON && i + 1 < len && isdigit((unsigned char)line[i + 1]))) {
            uint32_t s = i++;
            while (i < len && (isalnum((unsigned char)line[i]) || line[i] == '.' || line[i] == '_')) i++;
            npp_push_tok(out, &count, max_toks, s, i, NPP_TOK_NUMBER);
        } else if (npp_is_ident_start(c)) {
            uint32_t s = i++;
            while (i < len && npp_is_ident_char(line[i])) i++;
            NppTokenKind k = NPP_TOK_DEFAULT;
            if (lang == NPP_LANG_CPP) {
                if (npp_in_word_list(line + s, i - s, CPP_KEYWORDS, false)) k = NPP_TOK_KEYWORD;
                else if (npp_in_word_list(line + s, i - s, CPP_TYPES, false)) k = NPP_TOK_TYPE;
            } else if (lang == NPP_LANG_RUST) {
                if (npp_in_word_list(line + s, i - s, RUST_KEYWORDS, false)) k = NPP_TOK_KEYWORD;
                else if (npp_in_word_list(line + s, i - s, RUST_TYPES, false)) k = NPP_TOK_TYPE;
            } else if (lang == NPP_LANG_JSTS) {
                if (npp_in_word_list(line + s, i - s, JSTS_KEYWORDS, false)) k = NPP_TOK_KEYWORD;
            } else if (lang == NPP_LANG_PYTHON) {
                if (npp_in_word_list(line + s, i - s, PY_KEYWORDS, false)) k = NPP_TOK_KEYWORD;
            } else if (lang == NPP_LANG_JSON) {
                if (npp_str_eq_n(line + s, i - s, "true") ||
                    npp_str_eq_n(line + s, i - s, "false") ||
                    npp_str_eq_n(line + s, i - s, "null")) {
                    k = NPP_TOK_KEYWORD;
                }
            }
            npp_push_tok(out, &count, max_toks, s, i, k);
        } else {
            npp_push_tok(out, &count, max_toks, i, i + 1, NPP_TOK_OPERATOR);
            i++;
        }
    }
    return count;
}

/* ------------------------------------------------------------------------- */
/* Multi-tab manager, Find / Replace / Find in Files, and Macro engine       */
/* ------------------------------------------------------------------------- */

void npp_init(NppState *st) {
    memset(st, 0, sizeof(*st));
    st->main_hwnd = 0x00070001u;
    st->scintilla_hwnd = 0x00070002u;
    st->tab_hwnd = 0x00070003u;
    st->status_hwnd = 0x00070004u;
    st->find_dlg_hwnd = 0x00070005u;
    st->next_tab_id = 1u;
    st->theme = NPP_THEME_CLASSIC;
}

void npp_free(NppState *st) {
    for (uint32_t i = 0; i < st->tab_count; ++i) {
        npp_doc_free(&st->tabs[i]);
    }
    free(st->tabs);
    for (uint32_t i = 0; i < st->macro_count; ++i) {
        free(st->macro_ops[i].text);
    }
    free(st->macro_ops);
    free(st->clipboard);
    memset(st, 0, sizeof(*st));
}

uint32_t npp_open_tab(NppState *st, const char *title, const char *text) {
    if (st->tab_count >= st->tab_cap) {
        uint32_t nc = (st->tab_cap == 0) ? 8u : (st->tab_cap * 2u);
        NppDocument *nt = (NppDocument *)realloc(st->tabs, (size_t)nc * sizeof(NppDocument));
        if (!nt) return 0;
        st->tabs = nt;
        st->tab_cap = nc;
    }
    uint32_t id = st->next_tab_id++;
    npp_doc_init(&st->tabs[st->tab_count], id, title, text);
    st->active_tab = st->tab_count;
    st->tab_count++;
    return id;
}

bool npp_close_tab(NppState *st, uint32_t index) {
    if (index >= st->tab_count) return false;
    if (st->tabs[index].pinned) return false;
    npp_doc_free(&st->tabs[index]);
    for (uint32_t i = index + 1; i < st->tab_count; ++i) {
        st->tabs[i - 1] = st->tabs[i];
    }
    st->tab_count--;
    if (st->tab_count == 0) {
        npp_open_tab(st, "new 1", "");
    } else if (st->active_tab >= st->tab_count) {
        st->active_tab = st->tab_count - 1;
    }
    if (st->secondary_tab >= st->tab_count) {
        st->secondary_tab = st->tab_count - 1;
    }
    return true;
}

NppDocument *npp_active_doc(NppState *st) {
    if (st->tab_count == 0) return NULL;
    uint32_t idx = (st->split_view && st->secondary_focused) ? st->secondary_tab : st->active_tab;
    if (idx >= st->tab_count) idx = 0;
    return &st->tabs[idx];
}

static bool npp_match_at(const char *hay, size_t hlen, size_t pos, const char *needle, size_t nlen, bool match_case, bool whole_word) {
    if (nlen == 0 || pos + nlen > hlen) return false;
    for (size_t i = 0; i < nlen; ++i) {
        unsigned char a = (unsigned char)hay[pos + i];
        unsigned char b = (unsigned char)needle[i];
        if (match_case ? (a != b) : (tolower(a) != tolower(b))) return false;
    }
    if (whole_word) {
        if (pos > 0 && npp_is_ident_char(hay[pos - 1])) return false;
        if (pos + nlen < hlen && npp_is_ident_char(hay[pos + nlen])) return false;
    }
    return true;
}

bool npp_find_next(NppState *st, const char *query, bool match_case, bool whole_word) {
    NppDocument *doc = npp_active_doc(st);
    if (!doc || !query || query[0] == '\0') return false;
    npp_copy_str(st->find_query, sizeof(st->find_query), query);
    st->find_match_case = match_case;
    st->find_whole_word = whole_word;
    size_t qlen = strlen(query);
    size_t start = doc->caret;
    for (size_t i = start; i + qlen <= doc->len; ++i) {
        if (npp_match_at(doc->buf, doc->len, i, query, qlen, match_case, whole_word)) {
            doc->anchor = (uint32_t)i;
            doc->caret = (uint32_t)(i + qlen);
            return true;
        }
    }
    for (size_t i = 0; i < start && i + qlen <= doc->len; ++i) {
        if (npp_match_at(doc->buf, doc->len, i, query, qlen, match_case, whole_word)) {
            doc->anchor = (uint32_t)i;
            doc->caret = (uint32_t)(i + qlen);
            return true;
        }
    }
    return false;
}

uint32_t npp_replace_all(NppState *st, const char *query, const char *replacement, bool match_case, bool whole_word) {
    NppDocument *doc = npp_active_doc(st);
    if (!doc || !query || query[0] == '\0') return 0;
    size_t qlen = strlen(query);
    size_t rlen = replacement ? strlen(replacement) : 0;
    uint32_t count = 0;
    size_t pos = 0;
    while (pos + qlen <= doc->len) {
        if (npp_match_at(doc->buf, doc->len, pos, query, qlen, match_case, whole_word)) {
            npp_doc_edit(doc, (uint32_t)pos, (uint32_t)(pos + qlen), replacement, rlen);
            pos += rlen;
            count++;
        } else {
            pos++;
        }
    }
    return count;
}

uint32_t npp_find_in_files(const NppState *st, const char *query, bool match_case, bool whole_word, NppFindMatch *out, uint32_t max_out) {
    if (!query || query[0] == '\0' || !out || max_out == 0) return 0;
    size_t qlen = strlen(query);
    uint32_t found = 0;
    for (uint32_t t = 0; t < st->tab_count && found < max_out; ++t) {
        const NppDocument *doc = &st->tabs[t];
        for (size_t pos = 0; pos + qlen <= doc->len && found < max_out; ++pos) {
            if (npp_match_at(doc->buf, doc->len, pos, query, qlen, match_case, whole_word)) {
                uint32_t ln = npp_doc_line_from_offset(doc, (uint32_t)pos);
                uint32_t ls = 0, le = 0;
                npp_doc_line_span(doc, ln, &ls, &le);
                NppFindMatch *m = &out[found++];
                m->tab_id = doc->id;
                npp_copy_str(m->title, sizeof(m->title), doc->title);
                m->line_1based = ln + 1;
                m->col_1based = (uint32_t)(pos - ls) + 1;
                m->byte_offset = (uint32_t)pos;
                size_t plen = (size_t)(le - ls);
                if (plen >= sizeof(m->preview)) plen = sizeof(m->preview) - 1;
                memcpy(m->preview, doc->buf + ls, plen);
                m->preview[plen] = '\0';
                pos += qlen - 1;
            }
        }
    }
    return found;
}

void npp_goto_line(NppState *st, uint32_t line_1based) {
    NppDocument *doc = npp_active_doc(st);
    if (!doc || doc->line_count == 0) return;
    uint32_t ln = (line_1based == 0) ? 0 : (line_1based - 1);
    if (ln >= doc->line_count) ln = doc->line_count - 1;
    doc->caret = doc->line_starts[ln];
    doc->anchor = doc->caret;
    doc->scroll_line = ln;
}

static void npp_macro_push(NppState *st, NppMacroOpKind kind, int32_t delta, const char *text, size_t len) {
    if (!st->macro_recording) return;
    if (st->macro_count >= st->macro_cap) {
        uint32_t nc = (st->macro_cap == 0) ? 16u : (st->macro_cap * 2u);
        NppMacroOp *nm = (NppMacroOp *)realloc(st->macro_ops, (size_t)nc * sizeof(NppMacroOp));
        if (!nm) return;
        st->macro_ops = nm;
        st->macro_cap = nc;
    }
    NppMacroOp *op = &st->macro_ops[st->macro_count++];
    op->kind = kind;
    op->delta = delta;
    op->text = (len > 0 && text) ? npp_strdup_n(text, len) : NULL;
    op->text_len = len;
}

void npp_macro_start(NppState *st) {
    for (uint32_t i = 0; i < st->macro_count; ++i) {
        free(st->macro_ops[i].text);
    }
    st->macro_count = 0;
    st->macro_recording = true;
}

void npp_macro_stop(NppState *st) {
    st->macro_recording = false;
}

void npp_insert_text(NppState *st, const char *text, size_t len) {
    NppDocument *doc = npp_active_doc(st);
    if (!doc) return;
    uint32_t s = doc->anchor < doc->caret ? doc->anchor : doc->caret;
    uint32_t e = doc->anchor > doc->caret ? doc->anchor : doc->caret;
    if (s == e && doc->overtype && s < doc->len && doc->buf[s] != '\n' && doc->buf[s] != '\r') {
        e = s + (uint32_t)len;
        if (e > doc->len) e = (uint32_t)doc->len;
    }
    npp_doc_edit(doc, s, e, text, len);
    npp_macro_push(st, NPP_MACRO_INSERT_TEXT, 0, text, len);
}

void npp_macro_playback(NppState *st) {
    if (st->macro_recording || st->macro_count == 0) return;
    NppDocument *doc = npp_active_doc(st);
    if (!doc) return;
    for (uint32_t i = 0; i < st->macro_count; ++i) {
        const NppMacroOp *op = &st->macro_ops[i];
        switch (op->kind) {
            case NPP_MACRO_INSERT_TEXT:
                if (op->text && op->text_len > 0) {
                    uint32_t s = doc->anchor < doc->caret ? doc->anchor : doc->caret;
                    uint32_t e = doc->anchor > doc->caret ? doc->anchor : doc->caret;
                    npp_doc_edit(doc, s, e, op->text, op->text_len);
                }
                break;
            case NPP_MACRO_DELETE_BACK:
                if (doc->caret > 0) {
                    npp_doc_edit(doc, doc->caret - 1, doc->caret, "", 0);
                }
                break;
            case NPP_MACRO_DELETE_FORWARD:
                if (doc->caret < doc->len) {
                    npp_doc_edit(doc, doc->caret, doc->caret + 1, "", 0);
                }
                break;
            case NPP_MACRO_MOVE_CARET: {
                int64_t next = (int64_t)doc->caret + (int64_t)op->delta;
                if (next < 0) next = 0;
                if ((size_t)next > doc->len) next = (int64_t)doc->len;
                doc->caret = (uint32_t)next;
                doc->anchor = doc->caret;
                break;
            }
            case NPP_MACRO_NEWLINE: {
                const char *nl = (doc->eol_mode == NPP_EOL_CRLF) ? "\r\n" : "\n";
                npp_doc_edit(doc, doc->caret, doc->caret, nl, strlen(nl));
                break;
            }
            case NPP_MACRO_TAB:
                npp_doc_edit(doc, doc->caret, doc->caret, "    ", 4);
                break;
            case NPP_MACRO_TOGGLE_BOOKMARK: {
                uint32_t ln = npp_doc_line_from_offset(doc, doc->caret);
                npp_u32_set_toggle(&doc->bookmarks, &doc->bookmark_count, &doc->bookmark_cap, ln);
                break;
            }
        }
    }
}

void npp_format_status_bar(const NppState *st, char *out, size_t out_cap) {
    const NppDocument *doc = (st->tab_count > 0) ? &st->tabs[st->active_tab] : NULL;
    if (!doc) {
        npp_copy_str(out, out_cap, "Normal text file | Ln: 1 Col: 1 Sel: 0 | CRLF | UTF-8 | INS");
        return;
    }
    uint32_t ln = npp_doc_line_from_offset(doc, doc->caret);
    uint32_t ls = (ln < doc->line_count) ? doc->line_starts[ln] : 0;
    uint32_t col = (doc->caret >= ls) ? (doc->caret - ls) + 1 : 1;
    uint32_t sel = (doc->caret > doc->anchor) ? (doc->caret - doc->anchor) : (doc->anchor - doc->caret);
    snprintf(out, out_cap, "%s | Ln: %u  Col: %u  Sel: %u | %s | UTF-8 | %s%s",
             npp_lang_name(doc->lang),
             ln + 1,
             col,
             sel,
             doc->eol_mode == NPP_EOL_CRLF ? "CRLF" : "LF",
             doc->overtype ? "OVR" : "INS",
             st->macro_recording ? " | REC" : "");
}

/* ------------------------------------------------------------------------- */
/* NPPH + CRC-32 HWND + Heap Memory Snapshot / Restore                       */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint8_t *data;
    size_t len;
    size_t cap;
} NppBufWriter;

static bool npp_bw_ensure(NppBufWriter *w, size_t add) {
    if (w->len + add <= w->cap) return true;
    size_t nc = (w->cap == 0) ? 256u : w->cap * 2u;
    while (nc < w->len + add) nc *= 2u;
    uint8_t *nd = (uint8_t *)realloc(w->data, nc);
    if (!nd) return false;
    w->data = nd;
    w->cap = nc;
    return true;
}

static bool npp_bw_u8(NppBufWriter *w, uint8_t v) {
    if (!npp_bw_ensure(w, 1)) return false;
    w->data[w->len++] = v;
    return true;
}

static bool npp_bw_u32(NppBufWriter *w, uint32_t v) {
    if (!npp_bw_ensure(w, 4)) return false;
    w->data[w->len++] = (uint8_t)(v & 0xFFu);
    w->data[w->len++] = (uint8_t)((v >> 8) & 0xFFu);
    w->data[w->len++] = (uint8_t)((v >> 16) & 0xFFu);
    w->data[w->len++] = (uint8_t)((v >> 24) & 0xFFu);
    return true;
}

static bool npp_bw_bytes(NppBufWriter *w, const void *p, uint32_t n) {
    if (!npp_bw_u32(w, n)) return false;
    if (n == 0) return true;
    if (!npp_bw_ensure(w, n)) return false;
    memcpy(w->data + w->len, p, n);
    w->len += n;
    return true;
}

static bool npp_br_u8(const uint8_t *b, size_t len, size_t *pos, uint8_t *out) {
    if (*pos + 1 > len) return false;
    *out = b[(*pos)++];
    return true;
}

static bool npp_br_u32(const uint8_t *b, size_t len, size_t *pos, uint32_t *out) {
    if (*pos + 4 > len) return false;
    *out = (uint32_t)b[*pos] |
           ((uint32_t)b[*pos + 1] << 8) |
           ((uint32_t)b[*pos + 2] << 16) |
           ((uint32_t)b[*pos + 3] << 24);
    *pos += 4;
    return true;
}

uint8_t *npp_save_heap_snapshot(const NppState *st, size_t *out_len) {
    NppBufWriter w = { NULL, 0, 0 };
    if (!npp_bw_u8(&w, NPP_SNAPSHOT_MAGIC_0) ||
        !npp_bw_u8(&w, NPP_SNAPSHOT_MAGIC_1) ||
        !npp_bw_u8(&w, NPP_SNAPSHOT_MAGIC_2) ||
        !npp_bw_u8(&w, NPP_SNAPSHOT_MAGIC_3) ||
        !npp_bw_u32(&w, NPP_SNAPSHOT_VERSION)) {
        free(w.data);
        return NULL;
    }

    /* HWNDs */
    npp_bw_u32(&w, st->main_hwnd);
    npp_bw_u32(&w, st->scintilla_hwnd);
    npp_bw_u32(&w, st->tab_hwnd);
    npp_bw_u32(&w, st->status_hwnd);
    npp_bw_u32(&w, st->find_dlg_hwnd);

    /* Global UI state */
    npp_bw_u32(&w, st->active_tab);
    npp_bw_u32(&w, st->next_tab_id);
    npp_bw_u8(&w, st->split_view ? 1u : 0u);
    npp_bw_u32(&w, st->secondary_tab);
    npp_bw_u8(&w, st->secondary_focused ? 1u : 0u);
    npp_bw_u8(&w, (uint8_t)st->theme);
    npp_bw_u8(&w, st->find_dlg_open ? 1u : 0u);
    npp_bw_bytes(&w, st->find_query, (uint32_t)strlen(st->find_query));
    npp_bw_bytes(&w, st->replace_text, (uint32_t)strlen(st->replace_text));
    npp_bw_u8(&w, st->find_match_case ? 1u : 0u);
    npp_bw_u8(&w, st->find_whole_word ? 1u : 0u);

    /* Tabs */
    npp_bw_u32(&w, st->tab_count);
    for (uint32_t t = 0; t < st->tab_count; ++t) {
        const NppDocument *d = &st->tabs[t];
        npp_bw_u32(&w, d->id);
        npp_bw_bytes(&w, d->title, (uint32_t)strlen(d->title));
        npp_bw_bytes(&w, d->path, (uint32_t)strlen(d->path));
        npp_bw_bytes(&w, d->buf, (uint32_t)d->len);
        npp_bw_u32(&w, d->caret);
        npp_bw_u32(&w, d->anchor);
        npp_bw_u32(&w, d->scroll_line);
        npp_bw_u32(&w, d->scroll_col);
        npp_bw_u8(&w, (uint8_t)d->lang);
        npp_bw_u8(&w, (uint8_t)d->eol_mode);
        npp_bw_u8(&w, d->dirty ? 1u : 0u);
        npp_bw_u8(&w, d->pinned ? 1u : 0u);
        npp_bw_u8(&w, d->overtype ? 1u : 0u);

        npp_bw_u32(&w, d->bookmark_count);
        for (uint32_t i = 0; i < d->bookmark_count; ++i) {
            npp_bw_u32(&w, d->bookmarks[i]);
        }
        npp_bw_u32(&w, d->folded_count);
        for (uint32_t i = 0; i < d->folded_count; ++i) {
            npp_bw_u32(&w, d->folded_lines[i]);
        }
    }

    /* Macro buffer */
    npp_bw_u8(&w, st->macro_recording ? 1u : 0u);
    npp_bw_u32(&w, st->macro_count);
    for (uint32_t i = 0; i < st->macro_count; ++i) {
        npp_bw_u8(&w, (uint8_t)st->macro_ops[i].kind);
        npp_bw_u32(&w, (uint32_t)st->macro_ops[i].delta);
        npp_bw_bytes(&w, st->macro_ops[i].text, (uint32_t)st->macro_ops[i].text_len);
    }

    uint32_t crc = npp_crc32(w.data, w.len);
    npp_bw_u32(&w, crc);
    *out_len = w.len;
    return w.data;
}

bool npp_restore_heap_snapshot(const uint8_t *bytes, size_t len, NppState *out) {
    if (!bytes || len < 12 || !out) return false;
    if (bytes[0] != NPP_SNAPSHOT_MAGIC_0 || bytes[1] != NPP_SNAPSHOT_MAGIC_1 ||
        bytes[2] != NPP_SNAPSHOT_MAGIC_2 || bytes[3] != NPP_SNAPSHOT_MAGIC_3) {
        return false;
    }
    size_t payload_len = len - 4;
    uint32_t stored_crc = (uint32_t)bytes[payload_len] |
                          ((uint32_t)bytes[payload_len + 1] << 8) |
                          ((uint32_t)bytes[payload_len + 2] << 16) |
                          ((uint32_t)bytes[payload_len + 3] << 24);
    if (npp_crc32(bytes, payload_len) != stored_crc) return false;

    size_t pos = 4;
    uint32_t ver = 0;
    if (!npp_br_u32(bytes, payload_len, &pos, &ver) || ver != NPP_SNAPSHOT_VERSION) return false;

    NppState st;
    npp_init(&st);
    uint8_t flag = 0;
    uint32_t slen = 0;

    if (!npp_br_u32(bytes, payload_len, &pos, &st.main_hwnd) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.scintilla_hwnd) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.tab_hwnd) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.status_hwnd) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.find_dlg_hwnd) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.active_tab) ||
        !npp_br_u32(bytes, payload_len, &pos, &st.next_tab_id) ||
        !npp_br_u8(bytes, payload_len, &pos, &flag)) {
        npp_free(&st);
        return false;
    }
    st.split_view = flag != 0;
    if (!npp_br_u32(bytes, payload_len, &pos, &st.secondary_tab) ||
        !npp_br_u8(bytes, payload_len, &pos, &flag)) {
        npp_free(&st);
        return false;
    }
    st.secondary_focused = flag != 0;
    if (!npp_br_u8(bytes, payload_len, &pos, &flag)) {
        npp_free(&st);
        return false;
    }
    st.theme = (flag == 1u) ? NPP_THEME_DARK : NPP_THEME_CLASSIC;
    if (!npp_br_u8(bytes, payload_len, &pos, &flag)) {
        npp_free(&st);
        return false;
    }
    st.find_dlg_open = flag != 0;

    if (!npp_br_u32(bytes, payload_len, &pos, &slen) || pos + slen > payload_len) {
        npp_free(&st);
        return false;
    }
    size_t fq_copy = slen < sizeof(st.find_query) - 1 ? slen : sizeof(st.find_query) - 1;
    memcpy(st.find_query, bytes + pos, fq_copy);
    st.find_query[fq_copy] = '\0';
    pos += slen;

    if (!npp_br_u32(bytes, payload_len, &pos, &slen) || pos + slen > payload_len) {
        npp_free(&st);
        return false;
    }
    size_t rt_copy = slen < sizeof(st.replace_text) - 1 ? slen : sizeof(st.replace_text) - 1;
    memcpy(st.replace_text, bytes + pos, rt_copy);
    st.replace_text[rt_copy] = '\0';
    pos += slen;

    if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
    st.find_match_case = flag != 0;
    if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
    st.find_whole_word = flag != 0;

    uint32_t tab_count = 0;
    if (!npp_br_u32(bytes, payload_len, &pos, &tab_count)) { npp_free(&st); return false; }
    for (uint32_t t = 0; t < tab_count; ++t) {
        uint32_t id = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &id)) { npp_free(&st); return false; }
        uint32_t tlen = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &tlen) || pos + tlen > payload_len) { npp_free(&st); return false; }
        char title[128];
        size_t tc = tlen < sizeof(title) - 1 ? tlen : sizeof(title) - 1;
        memcpy(title, bytes + pos, tc);
        title[tc] = '\0';
        pos += tlen;

        uint32_t plen = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &plen) || pos + plen > payload_len) { npp_free(&st); return false; }
        char path[260];
        size_t pc = plen < sizeof(path) - 1 ? plen : sizeof(path) - 1;
        memcpy(path, bytes + pos, pc);
        path[pc] = '\0';
        pos += plen;

        uint32_t blen = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &blen) || pos + blen > payload_len) { npp_free(&st); return false; }
        char *text_copy = npp_strdup_n((const char *)(bytes + pos), blen);
        pos += blen;
        npp_open_tab(&st, title, text_copy ? text_copy : "");
        free(text_copy);
        NppDocument *d = &st.tabs[st.tab_count - 1];
        d->id = id;
        npp_copy_str(d->path, sizeof(d->path), path);

        if (!npp_br_u32(bytes, payload_len, &pos, &d->caret) ||
            !npp_br_u32(bytes, payload_len, &pos, &d->anchor) ||
            !npp_br_u32(bytes, payload_len, &pos, &d->scroll_line) ||
            !npp_br_u32(bytes, payload_len, &pos, &d->scroll_col) ||
            !npp_br_u8(bytes, payload_len, &pos, &flag)) {
            npp_free(&st);
            return false;
        }
        d->lang = (NppLang)flag;
        if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
        d->eol_mode = (flag == 1u) ? NPP_EOL_LF : NPP_EOL_CRLF;
        if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
        d->dirty = flag != 0;
        if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
        d->pinned = flag != 0;
        if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
        d->overtype = flag != 0;

        uint32_t bm_count = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &bm_count)) { npp_free(&st); return false; }
        for (uint32_t i = 0; i < bm_count; ++i) {
            uint32_t ln = 0;
            if (!npp_br_u32(bytes, payload_len, &pos, &ln)) { npp_free(&st); return false; }
            npp_u32_set_toggle(&d->bookmarks, &d->bookmark_count, &d->bookmark_cap, ln);
        }
        uint32_t fl_count = 0;
        if (!npp_br_u32(bytes, payload_len, &pos, &fl_count)) { npp_free(&st); return false; }
        for (uint32_t i = 0; i < fl_count; ++i) {
            uint32_t ln = 0;
            if (!npp_br_u32(bytes, payload_len, &pos, &ln)) { npp_free(&st); return false; }
            npp_u32_set_toggle(&d->folded_lines, &d->folded_count, &d->folded_cap, ln);
        }
    }

    if (!npp_br_u8(bytes, payload_len, &pos, &flag)) { npp_free(&st); return false; }
    bool rec_flag = flag != 0;
    uint32_t mcount = 0;
    if (!npp_br_u32(bytes, payload_len, &pos, &mcount)) { npp_free(&st); return false; }
    st.macro_recording = true;
    for (uint32_t i = 0; i < mcount; ++i) {
        uint8_t mk = 0;
        uint32_t md = 0;
        uint32_t mlen = 0;
        if (!npp_br_u8(bytes, payload_len, &pos, &mk) ||
            !npp_br_u32(bytes, payload_len, &pos, &md) ||
            !npp_br_u32(bytes, payload_len, &pos, &mlen) ||
            pos + mlen > payload_len) {
            npp_free(&st);
            return false;
        }
        npp_macro_push(&st, (NppMacroOpKind)mk, (int32_t)md, (const char *)(bytes + pos), mlen);
        pos += mlen;
    }
    st.macro_recording = rec_flag;
    if (st.active_tab >= st.tab_count && st.tab_count > 0) {
        st.active_tab = st.tab_count - 1;
    }
    *out = st;
    return true;
}

/* ------------------------------------------------------------------------- */
/* Crisp RGBA32 Renderer                                                     */
/* ------------------------------------------------------------------------- */

static void npp_fill_rect(uint8_t *fb, uint32_t w, uint32_t h, int32_t x, int32_t y, int32_t rw, int32_t rh, uint32_t rgba) {
    if (rw <= 0 || rh <= 0) return;
    int32_t x0 = x < 0 ? 0 : x;
    int32_t y0 = y < 0 ? 0 : y;
    int32_t x1 = (x + rw > (int32_t)w) ? (int32_t)w : (x + rw);
    int32_t y1 = (y + rh > (int32_t)h) ? (int32_t)h : (y + rh);
    uint8_t r = (uint8_t)((rgba >> 24) & 0xFFu);
    uint8_t g = (uint8_t)((rgba >> 16) & 0xFFu);
    uint8_t b = (uint8_t)((rgba >> 8) & 0xFFu);
    uint8_t a = (uint8_t)(rgba & 0xFFu);
    for (int32_t py = y0; py < y1; ++py) {
        for (int32_t px = x0; px < x1; ++px) {
            size_t idx = ((size_t)py * (size_t)w + (size_t)px) * 4u;
            fb[idx] = r;
            fb[idx + 1] = g;
            fb[idx + 2] = b;
            fb[idx + 3] = a;
        }
    }
}

static uint32_t npp_token_color(NppTheme theme, NppTokenKind k) {
    if (theme == NPP_THEME_DARK) {
        switch (k) {
            case NPP_TOK_KEYWORD:  return 0x569CD6FFu;
            case NPP_TOK_TYPE:     return 0x4EC9B0FFu;
            case NPP_TOK_STRING:   return 0xCE9178FFu;
            case NPP_TOK_COMMENT:  return 0x6A9955FFu;
            case NPP_TOK_NUMBER:   return 0xB5CEA8FFu;
            case NPP_TOK_PREPROC:  return 0xC586C0FFu;
            case NPP_TOK_OPERATOR: return 0xD4D4D4FFu;
            case NPP_TOK_TAG:      return 0x569CD6FFu;
            case NPP_TOK_ATTR:     return 0x9CDCFEFFu;
            case NPP_TOK_VARIABLE: return 0xDCDCAAFFu;
            default:               return 0xD4D4D4FFu;
        }
    }
    switch (k) {
        case NPP_TOK_KEYWORD:  return 0x0000FFFFu;
        case NPP_TOK_TYPE:     return 0x8000FFFFu;
        case NPP_TOK_STRING:   return 0x808080FFu;
        case NPP_TOK_COMMENT:  return 0x008000FFu;
        case NPP_TOK_NUMBER:   return 0xFF8000FFu;
        case NPP_TOK_PREPROC:  return 0x804000FFu;
        case NPP_TOK_OPERATOR: return 0x000080FFu;
        case NPP_TOK_TAG:      return 0x0000FFFFu;
        case NPP_TOK_ATTR:     return 0xFF0000FFu;
        case NPP_TOK_VARIABLE: return 0x800080FFu;
        default:               return 0x000000FFu;
    }
}

void npp_render_rgba32(const NppState *st, uint32_t width, uint32_t height, uint8_t *rgba_out) {
    if (!st || !rgba_out || width == 0 || height == 0) return;
    bool dark = st->theme == NPP_THEME_DARK;
    uint32_t bg_editor = dark ? 0x1E1E1EFFu : 0xFFFFFFFFu;
    uint32_t bg_chrome = dark ? 0x2D2D30FFu : 0xF0F0F0FFu;
    uint32_t bg_gutter = dark ? 0x252526FFu : 0xE4E4E4FFu;
    uint32_t bg_active_line = dark ? 0x2A2D2EFFu : 0xE8E8FFFFu;
    uint32_t bg_tab_active = dark ? 0x1E1E1EFFu : 0xFFFFFFFFu;
    uint32_t bg_tab_idle = dark ? 0x333337FFu : 0xDCDCDCFFu;
    uint32_t border_col = dark ? 0x3F3F46FFu : 0xBDBDBDFFu;
    uint32_t accent_col = dark ? 0x007ACCFFu : 0xF7941DFFu;

    npp_fill_rect(rgba_out, width, height, 0, 0, (int32_t)width, (int32_t)height, bg_editor);

    /* Menu bar (22px), toolbar (26px), tab bar (24px), status bar (22px) */
    npp_fill_rect(rgba_out, width, height, 0, 0, (int32_t)width, 22, bg_chrome);
    npp_fill_rect(rgba_out, width, height, 0, 22, (int32_t)width, 26, bg_chrome);
    npp_fill_rect(rgba_out, width, height, 0, 47, (int32_t)width, 1, border_col);
    npp_fill_rect(rgba_out, width, height, 0, 48, (int32_t)width, 24, bg_chrome);
    npp_fill_rect(rgba_out, width, height, 0, 71, (int32_t)width, 1, border_col);

    int32_t tx = 4;
    for (uint32_t t = 0; t < st->tab_count && tx < (int32_t)width; ++t) {
        bool active = (t == st->active_tab);
        int32_t tw = 112;
        npp_fill_rect(rgba_out, width, height, tx, 50, tw, 22, active ? bg_tab_active : bg_tab_idle);
        if (active) {
            npp_fill_rect(rgba_out, width, height, tx, 50, tw, 3, accent_col);
        }
        /* Dirty dot */
        npp_fill_rect(rgba_out, width, height, tx + 6, 58, 6, 6, st->tabs[t].dirty ? 0xE53935FFu : 0x2196F3FFu);
        /* Close x box */
        npp_fill_rect(rgba_out, width, height, tx + tw - 14, 57, 8, 8, border_col);
        tx += tw + 2;
    }

    int32_t editor_top = 72;
    int32_t status_top = (int32_t)height - 22;
    int32_t editor_h = status_top - editor_top;
    if (editor_h > 0) {
        int32_t gutter_w = 56;
        npp_fill_rect(rgba_out, width, height, 0, editor_top, gutter_w, editor_h, bg_gutter);
        npp_fill_rect(rgba_out, width, height, gutter_w, editor_top, 1, editor_h, border_col);

        const NppDocument *doc = (st->tab_count > 0) ? &st->tabs[st->active_tab] : NULL;
        if (doc) {
            uint32_t caret_line = npp_doc_line_from_offset(doc, doc->caret);
            int32_t row_y = editor_top + 2;
            int32_t line_h = 16;
            NppToken toks[128];
            for (uint32_t ln = doc->scroll_line; ln < doc->line_count && row_y + line_h <= status_top; ++ln) {
                if (npp_doc_is_line_hidden(doc, ln)) continue;
                if (ln == caret_line) {
                    npp_fill_rect(rgba_out, width, height, gutter_w + 1, row_y, (int32_t)width - gutter_w - 1, line_h, bg_active_line);
                }
                if (npp_u32_set_contains(doc->bookmarks, doc->bookmark_count, ln)) {
                    npp_fill_rect(rgba_out, width, height, 4, row_y + 4, 8, 8, 0x42A5F5FFu);
                }
                if (npp_doc_fold_end_line(doc, ln) >= 0) {
                    bool folded = npp_u32_set_contains(doc->folded_lines, doc->folded_count, ln);
                    npp_fill_rect(rgba_out, width, height, 44, row_y + 4, 9, 9, border_col);
                    npp_fill_rect(rgba_out, width, height, 46, row_y + 8, 5, 1, dark ? 0xFFFFFFFFu : 0x000000FFu);
                    if (folded) {
                        npp_fill_rect(rgba_out, width, height, 48, row_y + 6, 1, 5, dark ? 0xFFFFFFFFu : 0x000000FFu);
                    }
                }
                uint32_t ls = 0, le = 0;
                npp_doc_line_span(doc, ln, &ls, &le);
                uint32_t tcount = npp_lex_line(doc->lang, doc->buf + ls, le - ls, toks, 128);
                for (uint32_t k = 0; k < tcount; ++k) {
                    int32_t rx = gutter_w + 6 + (int32_t)toks[k].start * 7;
                    int32_t rw = (int32_t)(toks[k].end - toks[k].start) * 7;
                    if (rx < (int32_t)width && rw > 0) {
                        uint32_t col = npp_token_color(st->theme, toks[k].kind);
                        npp_fill_rect(rgba_out, width, height, rx, row_y + 4, rw, 8, col);
                    }
                }
                row_y += line_h;
            }
        }
    }

    if (status_top >= 0) {
        npp_fill_rect(rgba_out, width, height, 0, status_top, (int32_t)width, 1, border_col);
        npp_fill_rect(rgba_out, width, height, 0, status_top + 1, (int32_t)width, 21, bg_chrome);
    }
}
