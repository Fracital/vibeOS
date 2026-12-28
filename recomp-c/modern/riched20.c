/*
 * Modern Windows riched20.dll / msftedit.dll core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows RichEdit SDK contracts:
 *       richedit.h (CHARRANGE, TEXTRANGEW, FINDTEXTW, FINDTEXTEXW,
 *                   CHARFORMAT2W, PARAFORMAT2, UNDONAMEID,
 *                   CFM_*, CFE_*, PFM_*, PFA_*, SCF_*, GT_*, SF_*,
 *                   FR_DOWN, FR_MATCHCASE, FR_WHOLEWORD,
 *                   EM_EXGETSEL, EM_EXSETSEL, EM_EXLIMITTEXT, EM_REPLACESEL,
 *                   EM_GETTEXTEX, EM_SETTEXTEX, EM_FINDTEXTEXW,
 *                   EM_CANUNDO, EM_CANREDO, EM_UNDO, EM_REDO,
 *                   EM_EMPTYUNDOBUFFER, EM_GETUNDONAME, EM_GETREDONAME,
 *                   EM_SETUNDOLIMIT, EM_GETCHARFORMAT, EM_SETCHARFORMAT,
 *                   EM_GETPARAFORMAT, EM_SETPARAFORMAT, EM_LINEFROMCHAR,
 *                   EM_LINEINDEX, EM_LINELENGTH, EM_GETLINECOUNT,
 *                   EM_GETLINE, EM_GETMODIFY, EM_SETMODIFY,
 *                   EM_GETTEXTLENGTHEX, EM_GETSELTEXT)
 *       richole.h  (IRichEditOle interface contract context)
 *       winerror.h (S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_OUTOFMEMORY,
 *                   E_FAIL)
 *   - Microsoft Rich Text Format (RTF) Specification Version 1.9.1:
 *       Group nesting ({ }), control word syntax (\[a-zA-Z]+(-?[0-9]+)? ?),
 *       control symbol syntax (\'xx, \\, \{, \}, \~, \-, \_, \*, \:),
 *       Unicode escapes (\uN? with signed N and group-scoped \ucN skip),
 *       ignorable destinations (\*, \fonttbl, \colortbl, \stylesheet, \info,
 *       \pict, \object, etc.), color table parsing (\red\green\blue;),
 *       CP1252 hex escape decoding, paragraph/character control words
 *       (\par, \line, \tab, \b, \i, \ul, \ulnone, \strike, \plain, \pard,
 *       \fsN, \cfN, \ql, \qr, \qc, \qj, typographic symbols).
 *
 * Zero imports, static pools, no mocks/stubs/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Standard HRESULTs (winerror.h) ---- */

#define S_OK            ((HRESULT)0x00000000)
#define S_FALSE         ((HRESULT)0x00000001)
#define E_POINTER       ((HRESULT)0x80004003)
#define E_FAIL          ((HRESULT)0x80004005)
#define E_OUTOFMEMORY   ((HRESULT)0x8007000E)
#define E_INVALIDARG    ((HRESULT)0x80070057)

/* ---- RichEdit constants (richedit.h) ---- */

#define RICHED20_CORE_VERSION  0x00040100u /* RichEdit 4.1 (msftedit) core */

/* Undo name IDs (UNDONAMEID) */
#define UID_UNKNOWN   0
#define UID_TYPING    1
#define UID_DELETE    2
#define UID_DRAGDROP  3
#define UID_CUT       4
#define UID_PASTE     5

/* Find flags */
#define FR_DOWN       0x00000001u
#define FR_WHOLEWORD  0x00000002u
#define FR_MATCHCASE  0x00000004u

/* SetCharFormat / GetCharFormat scope flags */
#define SCF_DEFAULT   0x0000u
#define SCF_SELECTION 0x0001u
#define SCF_WORD      0x0002u
#define SCF_ALL       0x0004u

/* CHARFORMAT2W masks and effects */
#define CFM_BOLD       0x00000001u
#define CFM_ITALIC     0x00000002u
#define CFM_UNDERLINE  0x00000004u
#define CFM_STRIKEOUT  0x00000008u
#define CFM_PROTECTED  0x00000010u
#define CFM_LINK       0x00000020u
#define CFM_COLOR      0x40000000u
#define CFM_SIZE       0x80000000u

#define CFE_BOLD       0x00000001u
#define CFE_ITALIC     0x00000002u
#define CFE_UNDERLINE  0x00000004u
#define CFE_STRIKEOUT  0x00000008u
#define CFE_PROTECTED  0x00000010u
#define CFE_LINK       0x00000020u
#define CFE_AUTOCOLOR  0x40000000u

/* PARAFORMAT2 masks and alignments */
#define PFM_STARTINDENT  0x00000001u
#define PFM_RIGHTINDENT  0x00000002u
#define PFM_OFFSET       0x00000004u
#define PFM_ALIGNMENT    0x00000008u
#define PFM_SPACEBEFORE  0x00000040u
#define PFM_SPACEAFTER   0x00000100u

#define PFA_LEFT         1
#define PFA_RIGHT        2
#define PFA_CENTER       3
#define PFA_JUSTIFY      4

/* GETTEXTEX flags */
#define GT_DEFAULT       0u
#define GT_USECRLF       1u
#define GT_SELECTION     2u
#define GT_RAWTEXT       4u
#define GT_NOHIDDENTEXT  8u

/* Stream format flags */
#define SF_TEXT          0x0001u
#define SF_RTF           0x0002u
#define SF_UNICODE       0x0010u
#define SF_SELECTION     0x8000u

/* Window messages (richedit.h / winuser.h) */
#define EM_GETMODIFY        0x00B8u
#define EM_SETMODIFY        0x00B9u
#define EM_GETLINECOUNT     0x00BAu
#define EM_LINEINDEX        0x00BBu
#define EM_LINELENGTH       0x00C1u
#define EM_REPLACESEL       0x00C2u
#define EM_GETLINE          0x00C4u
#define EM_CANUNDO          0x00C6u
#define EM_UNDO             0x00C7u
#define EM_LINEFROMCHAR     0x00C9u
#define EM_EMPTYUNDOBUFFER  0x00CDu
#define EM_EXGETSEL         0x0434u
#define EM_EXLIMITTEXT      0x0435u
#define EM_EXSETSEL         0x0437u
#define EM_FINDTEXTW        0x047Bu
#define EM_GETCHARFORMAT    0x043Au
#define EM_GETPARAFORMAT    0x043Du
#define EM_GETSELTEXT       0x043Eu
#define EM_SETCHARFORMAT    0x0444u
#define EM_SETPARAFORMAT    0x0447u
#define EM_SETUNDOLIMIT     0x0452u
#define EM_REDO             0x0454u
#define EM_CANREDO          0x0455u
#define EM_GETUNDONAME      0x0456u
#define EM_GETREDONAME      0x0457u
#define EM_GETTEXTEX        0x045Eu
#define EM_GETTEXTLENGTHEX  0x045Fu
#define EM_SETTEXTEX        0x0461u

/* RTF token kinds */
#define RTF_TOK_EOF           0
#define RTF_TOK_GROUP_START   1
#define RTF_TOK_GROUP_END     2
#define RTF_TOK_CONTROL_WORD  3
#define RTF_TOK_CONTROL_SYM   4
#define RTF_TOK_HEX_ESCAPE    5
#define RTF_TOK_UNICODE       6
#define RTF_TOK_TEXT          7
#define RTF_TOK_ERROR         (-1)

/* RTF error codes */
#define RTF_ERR_NONE            0
#define RTF_ERR_UNEXPECTED_END  1
#define RTF_ERR_BAD_HEX         2
#define RTF_ERR_STACK_OVERFLOW  3
#define RTF_ERR_STACK_UNDERFLOW 4
#define RTF_ERR_BAD_HEADER      5

/* RTF destination kinds */
#define RTF_DEST_DOCUMENT   0
#define RTF_DEST_IGNORABLE  1
#define RTF_DEST_COLORTBL   2
#define RTF_DEST_FONTTBL    3

/* Static pool dimensions */
#define SCRATCH_BYTES_CAP  65536
#define SCRATCH_W_CAP      32768

#define MAX_DOCS           8
#define DOC_TEXT_CAP       32768
#define DOC_MAX_LINES      4096
#define UNDO_MAX_ENTRIES   64
#define UNDO_DATA_CAP      16384

#define MAX_RTF_PARSERS    4
#define RTF_MAX_DEPTH      64
#define RTF_MAX_COLORS     32
#define RTF_TOK_NAME_CAP   32
#define RTF_INPUT_CAP      65536

/* ---- Freestanding memory and string helpers ---- */

static void re_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
}

static void re_memmove(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        while (n > 0) {
            *d++ = *s++;
            n--;
        }
    } else {
        d += n;
        s += n;
        while (n > 0) {
            *--d = *--s;
            n--;
        }
    }
}

static void re_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    while (n > 0) {
        *d++ = val;
        n--;
    }
}

static BOOL re_streq(const char *a, const char *b) {
    while (*a && *b) {
        if (*a != *b) {
            return FALSE;
        }
        a++;
        b++;
    }
    return (*a == '\0' && *b == '\0') ? TRUE : FALSE;
}

static BOOL re_is_alpha(BYTE c) {
    return ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) ? TRUE : FALSE;
}

static BOOL re_is_digit(BYTE c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

static INT re_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') {
        return (INT)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (INT)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (INT)(c - 'A' + 10);
    }
    return -1;
}

static WCHAR re_towlower_bmp(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + 32);
    }
    if (c >= 0x00C0u && c <= 0x00D6u) {
        return (WCHAR)(c + 32);
    }
    if (c >= 0x00D8u && c <= 0x00DEu) {
        return (WCHAR)(c + 32);
    }
    return c;
}

static BOOL re_is_word_char(WCHAR c) {
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return TRUE;
    }
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return TRUE;
    }
    if (c >= (WCHAR)'0' && c <= (WCHAR)'9') {
        return TRUE;
    }
    if (c == (WCHAR)'_') {
        return TRUE;
    }
    return FALSE;
}

/* Windows-1252 mapping table for 0x80..0x9F */
static const WCHAR g_cp1252_80_9f[32] = {
    0x20ACu, 0x0081u, 0x201Au, 0x0192u, 0x201Eu, 0x2026u, 0x2020u, 0x2021u,
    0x02C6u, 0x2030u, 0x0160u, 0x2039u, 0x0152u, 0x008Du, 0x017Du, 0x008Fu,
    0x0090u, 0x2018u, 0x2019u, 0x201Cu, 0x201Du, 0x2022u, 0x2013u, 0x2014u,
    0x02DCu, 0x2122u, 0x0161u, 0x203Au, 0x0153u, 0x009Du, 0x017Eu, 0x0178u
};

WASM_EXPORT INT riched20_rtf_cp1252_to_utf16(BYTE ch) {
    if (ch >= 0x80u && ch <= 0x9Fu) {
        return (INT)g_cp1252_80_9f[ch - 0x80u];
    }
    return (INT)ch;
}

/* ---- Data structures ---- */

typedef struct {
    INT cp_min;
    INT cp_max;
} ReCharRange;

typedef struct {
    DWORD effects;
    INT   height_twips; /* default 200 = 10pt */
    DWORD color_ref;    /* COLORREF 0x00BBGGRR */
} ReCharFormat;

typedef struct {
    INT alignment;      /* PFA_LEFT..PFA_JUSTIFY */
    INT start_indent;
    INT right_indent;
    INT offset;
    INT space_before;
    INT space_after;
} ReParaFormat;

typedef struct {
    INT cp;
    INT old_len;
    INT new_len;
    INT old_data_off;
    INT new_data_off;
    INT name_id;
    ReCharRange sel_before;
    ReCharRange sel_after;
} ReUndoEntry;

typedef struct {
    BOOL in_use;

    /* Gap buffer text store: logical length = cap - (gap_end - gap_start) */
    WCHAR buf[DOC_TEXT_CAP];
    INT   gap_start;
    INT   gap_end;
    DWORD limit_text;
    BOOL  modified;

    /* Selection */
    ReCharRange sel;

    /* Cached line start indices */
    INT  line_starts[DOC_MAX_LINES];
    INT  line_count;
    BOOL lines_dirty;

    /* Active formatting */
    ReCharFormat char_fmt;
    ReParaFormat para_fmt;

    /* Undo/redo ring (contiguous window inside fixed circular array) */
    ReUndoEntry undo_entries[UNDO_MAX_ENTRIES];
    INT undo_base;      /* index of oldest valid entry */
    INT undo_total;     /* total valid entries (undo + redo) */
    INT undo_pos;       /* number of undoable entries (0..undo_total) */
    INT undo_limit;     /* max undo entries allowed (1..UNDO_MAX_ENTRIES) */
    WCHAR undo_data[UNDO_DATA_CAP];
    INT undo_data_head; /* ring write cursor */
} ReDoc;

typedef struct {
    INT  uc_skip;
    INT  dest_kind;
    BOOL bold;
    BOOL italic;
    BOOL underline;
    BOOL strike;
    INT  font_size_hp; /* half-points, default 24 (12pt) */
    INT  color_idx;
    INT  align;        /* PFA_* */
} ReRtfState;

typedef struct {
    BOOL in_use;
    BYTE input[RTF_INPUT_CAP];
    INT  len;
    INT  pos;

    ReRtfState stack[RTF_MAX_DEPTH];
    INT        depth; /* 0 = root state before first '{' */

    /* Pending control-word ignore flag from \* */
    BOOL next_group_ignorable;

    /* Color table state */
    DWORD colors[RTF_MAX_COLORS];
    INT   color_count;
    INT   pending_r;
    INT   pending_g;
    INT   pending_b;

    /* Unicode fallback skip counter */
    INT skip_remaining;

    /* Current token */
    INT   tok_kind;
    char  tok_name[RTF_TOK_NAME_CAP];
    BOOL  tok_has_param;
    INT   tok_param;
    BYTE  tok_sym;
    INT   tok_hex;
    INT   tok_unicode;
    WCHAR tok_text_ch;
    INT   error_code;

    /* Diagnostic counters */
    INT stat_groups;
    INT stat_max_depth;
    INT stat_ctrl_words;
    INT stat_hex_esc;
    INT stat_uni_esc;
} ReRtfParser;

/* ---- Global static pools ---- */

static BYTE  g_scratch_bytes[SCRATCH_BYTES_CAP];
static WCHAR g_scratch_w[SCRATCH_W_CAP];

static ReDoc       g_docs[MAX_DOCS];
static ReRtfParser g_rtf_parsers[MAX_RTF_PARSERS];
static WCHAR       g_undo_tmp[UNDO_DATA_CAP];

/* ---- Internal helpers: gap buffer & document ---- */

static ReDoc *get_doc(INT doc) {
    if (doc < 1 || doc > MAX_DOCS) {
        return NULL;
    }
    if (!g_docs[doc - 1].in_use) {
        return NULL;
    }
    return &g_docs[doc - 1];
}

static INT doc_length(const ReDoc *d) {
    return DOC_TEXT_CAP - (d->gap_end - d->gap_start);
}

static WCHAR doc_char_at_raw(const ReDoc *d, INT cp) {
    if (cp < d->gap_start) {
        return d->buf[cp];
    }
    return d->buf[d->gap_end + (cp - d->gap_start)];
}

static void doc_move_gap(ReDoc *d, INT pos) {
    INT len = doc_length(d);
    if (pos < 0) {
        pos = 0;
    }
    if (pos > len) {
        pos = len;
    }
    if (pos == d->gap_start) {
        return;
    }
    if (pos < d->gap_start) {
        INT move_n = d->gap_start - pos;
        re_memmove(&d->buf[d->gap_end - move_n], &d->buf[pos], (size_t)move_n * sizeof(WCHAR));
        d->gap_start = pos;
        d->gap_end -= move_n;
    } else {
        INT move_n = pos - d->gap_start;
        re_memmove(&d->buf[d->gap_start], &d->buf[d->gap_end], (size_t)move_n * sizeof(WCHAR));
        d->gap_start += move_n;
        d->gap_end += move_n;
    }
}

static void doc_clamp_sel(ReDoc *d) {
    INT len = doc_length(d);
    if (d->sel.cp_min < 0) {
        d->sel.cp_min = 0;
    }
    if (d->sel.cp_max < 0) {
        d->sel.cp_max = 0;
    }
    if (d->sel.cp_min > len) {
        d->sel.cp_min = len;
    }
    if (d->sel.cp_max > len) {
        d->sel.cp_max = len;
    }
    if (d->sel.cp_min > d->sel.cp_max) {
        INT tmp = d->sel.cp_min;
        d->sel.cp_min = d->sel.cp_max;
        d->sel.cp_max = tmp;
    }
}

static void doc_rebuild_lines(ReDoc *d) {
    INT len;
    INT i;
    INT count = 1;
    if (!d->lines_dirty) {
        return;
    }
    len = doc_length(d);
    d->line_starts[0] = 0;
    for (i = 0; i < len; i++) {
        WCHAR ch = doc_char_at_raw(d, i);
        if (ch == (WCHAR)'\r') {
            if (i + 1 < len && doc_char_at_raw(d, i + 1) == (WCHAR)'\n') {
                i++;
            }
            if (count < DOC_MAX_LINES) {
                d->line_starts[count++] = i + 1;
            }
        } else if (ch == (WCHAR)'\n') {
            if (count < DOC_MAX_LINES) {
                d->line_starts[count++] = i + 1;
            }
        }
    }
    d->line_count = count;
    d->lines_dirty = FALSE;
}

static void doc_clear_undo(ReDoc *d) {
    d->undo_base = 0;
    d->undo_total = 0;
    d->undo_pos = 0;
    d->undo_data_head = 0;
}

static INT doc_store_undo_data(ReDoc *d, const WCHAR *src, INT len) {
    INT off;
    INT i;
    if (len <= 0) {
        return 0;
    }
    if (len > UNDO_DATA_CAP) {
        return -1;
    }
    off = d->undo_data_head;
    for (i = 0; i < len; i++) {
        d->undo_data[(off + i) % UNDO_DATA_CAP] = src[i];
    }
    d->undo_data_head = (off + len) % UNDO_DATA_CAP;
    return off;
}

static void doc_read_undo_data(const ReDoc *d, INT off, WCHAR *dst, INT len) {
    INT i;
    for (i = 0; i < len; i++) {
        dst[i] = d->undo_data[(off + i) % UNDO_DATA_CAP];
    }
}

static void doc_raw_replace(ReDoc *d, INT cp_min, INT cp_max, const WCHAR *text, INT text_len) {
    INT del_len = cp_max - cp_min;
    if (del_len > 0) {
        doc_move_gap(d, cp_min);
        d->gap_end += del_len;
    }
    if (text_len > 0 && text != NULL) {
        doc_move_gap(d, cp_min);
        re_memcpy(&d->buf[d->gap_start], text, (size_t)text_len * sizeof(WCHAR));
        d->gap_start += text_len;
    }
    d->lines_dirty = TRUE;
}

static void doc_init_defaults(ReDoc *d) {
    re_memset(d, 0, sizeof(*d));
    d->in_use = TRUE;
    d->gap_start = 0;
    d->gap_end = DOC_TEXT_CAP;
    d->limit_text = DOC_TEXT_CAP;
    d->modified = FALSE;
    d->sel.cp_min = 0;
    d->sel.cp_max = 0;
    d->line_starts[0] = 0;
    d->line_count = 1;
    d->lines_dirty = FALSE;
    d->char_fmt.effects = CFE_AUTOCOLOR;
    d->char_fmt.height_twips = 200;
    d->char_fmt.color_ref = 0x00000000u;
    d->para_fmt.alignment = PFA_LEFT;
    d->undo_limit = UNDO_MAX_ENTRIES;
}

static INT doc_record_and_replace(ReDoc *d, INT cp_min, INT cp_max,
                                  const WCHAR *text, INT text_len,
                                  BOOL record_undo, INT name_id) {
    INT len = doc_length(d);
    INT gap_free;
    INT max_insert;
    INT old_len;
    INT actual_insert;
    ReCharRange sel_before;

    if (cp_min < 0) {
        cp_min = 0;
    }
    if (cp_max < 0) {
        cp_max = 0;
    }
    if (cp_min > len) {
        cp_min = len;
    }
    if (cp_max > len) {
        cp_max = len;
    }
    if (cp_min > cp_max) {
        INT tmp = cp_min;
        cp_min = cp_max;
        cp_max = tmp;
    }
    if (text_len < 0) {
        return E_INVALIDARG;
    }
    if (text_len > 0 && text == NULL) {
        return E_POINTER;
    }

    old_len = cp_max - cp_min;
    gap_free = d->gap_end - d->gap_start;
    max_insert = gap_free + old_len;
    if ((INT)d->limit_text < DOC_TEXT_CAP) {
        INT limit_free = (INT)d->limit_text - (len - old_len);
        if (limit_free < max_insert) {
            max_insert = limit_free;
        }
    }
    if (max_insert < 0) {
        max_insert = 0;
    }
    actual_insert = text_len;
    if (actual_insert > max_insert) {
        actual_insert = max_insert;
    }

    if (old_len == 0 && actual_insert == 0) {
        return 0;
    }

    sel_before = d->sel;

    if (record_undo && d->undo_limit > 0) {
        INT old_off = 0;
        INT new_off = 0;
        BOOL can_store = (old_len <= UNDO_DATA_CAP && actual_insert <= UNDO_DATA_CAP);
        if (can_store) {
            INT i;
            if (old_len > 0) {
                old_off = d->undo_data_head;
                for (i = 0; i < old_len; i++) {
                    d->undo_data[(old_off + i) % UNDO_DATA_CAP] = doc_char_at_raw(d, cp_min + i);
                }
                d->undo_data_head = (old_off + old_len) % UNDO_DATA_CAP;
            }
            if (actual_insert > 0) {
                new_off = doc_store_undo_data(d, text, actual_insert);
                if (new_off < 0) {
                    can_store = FALSE;
                }
            }
        }
        if (can_store) {
            ReUndoEntry *ent;
            INT idx;
            /* Truncate any redo tail */
            d->undo_total = d->undo_pos;
            /* Evict oldest entry if at limit */
            if (d->undo_total >= d->undo_limit) {
                d->undo_base = (d->undo_base + 1) % UNDO_MAX_ENTRIES;
                d->undo_total--;
                d->undo_pos--;
            }
            idx = (d->undo_base + d->undo_pos) % UNDO_MAX_ENTRIES;
            ent = &d->undo_entries[idx];
            ent->cp = cp_min;
            ent->old_len = old_len;
            ent->new_len = actual_insert;
            ent->old_data_off = old_off;
            ent->new_data_off = new_off;
            ent->name_id = name_id;
            ent->sel_before = sel_before;
            ent->sel_after.cp_min = cp_min + actual_insert;
            ent->sel_after.cp_max = cp_min + actual_insert;
            d->undo_pos++;
            d->undo_total = d->undo_pos;
        } else {
            doc_clear_undo(d);
        }
    }

    doc_raw_replace(d, cp_min, cp_max, text, actual_insert);
    d->sel.cp_min = cp_min + actual_insert;
    d->sel.cp_max = cp_min + actual_insert;
    doc_clamp_sel(d);
    d->modified = TRUE;
    return actual_insert;
}

/* ---- Internal helpers: RTF parser ---- */

static ReRtfParser *get_rtf_parser(INT parser) {
    if (parser < 1 || parser > MAX_RTF_PARSERS) {
        return NULL;
    }
    if (!g_rtf_parsers[parser - 1].in_use) {
        return NULL;
    }
    return &g_rtf_parsers[parser - 1];
}

static void rtf_init_state(ReRtfParser *p, const BYTE *src, INT len) {
    ReRtfState *st;
    re_memset(p, 0, sizeof(*p));
    p->in_use = TRUE;
    if (len < 0) {
        len = 0;
    }
    if (len > RTF_INPUT_CAP) {
        len = RTF_INPUT_CAP;
    }
    if (len > 0 && src != NULL) {
        re_memcpy(p->input, src, (size_t)len);
    }
    p->len = len;
    p->pos = 0;
    p->depth = 0;
    st = &p->stack[0];
    st->uc_skip = 1;
    st->dest_kind = RTF_DEST_DOCUMENT;
    st->font_size_hp = 24;
    st->color_idx = 0;
    st->align = PFA_LEFT;
    p->pending_r = -1;
    p->pending_g = -1;
    p->pending_b = -1;
    p->tok_hex = -1;
    p->tok_unicode = -1;
    p->error_code = RTF_ERR_NONE;
}

static void rtf_clear_token(ReRtfParser *p) {
    p->tok_kind = RTF_TOK_EOF;
    p->tok_name[0] = '\0';
    p->tok_has_param = FALSE;
    p->tok_param = 0;
    p->tok_sym = 0;
    p->tok_hex = -1;
    p->tok_unicode = -1;
    p->tok_text_ch = 0;
}

static void rtf_commit_color(ReRtfParser *p) {
    if (p->color_count >= RTF_MAX_COLORS) {
        return;
    }
    if (p->pending_r < 0 && p->pending_g < 0 && p->pending_b < 0) {
        /* Auto color entry (empty entry before ';') */
        p->colors[p->color_count++] = 0x00000000u;
    } else {
        DWORD r = (DWORD)(p->pending_r < 0 ? 0 : (p->pending_r > 255 ? 255 : p->pending_r));
        DWORD g = (DWORD)(p->pending_g < 0 ? 0 : (p->pending_g > 255 ? 255 : p->pending_g));
        DWORD b = (DWORD)(p->pending_b < 0 ? 0 : (p->pending_b > 255 ? 255 : p->pending_b));
        p->colors[p->color_count++] = r | (g << 8) | (b << 16);
    }
    p->pending_r = -1;
    p->pending_g = -1;
    p->pending_b = -1;
}

static BOOL rtf_is_ignorable_dest_word(const char *name) {
    return (re_streq(name, "stylesheet") ||
            re_streq(name, "info") ||
            re_streq(name, "pict") ||
            re_streq(name, "object") ||
            re_streq(name, "listtable") ||
            re_streq(name, "listoverridetable") ||
            re_streq(name, "revtbl") ||
            re_streq(name, "rsidtbl") ||
            re_streq(name, "generator") ||
            re_streq(name, "xmlnstbl") ||
            re_streq(name, "mmathPr") ||
            re_streq(name, "themedata") ||
            re_streq(name, "colorschememapping") ||
            re_streq(name, "datastore") ||
            re_streq(name, "latentstyles") ||
            re_streq(name, "pgdsctbl") ||
            re_streq(name, "header") ||
            re_streq(name, "footer") ||
            re_streq(name, "headerl") ||
            re_streq(name, "headerr") ||
            re_streq(name, "headerf") ||
            re_streq(name, "footerl") ||
            re_streq(name, "footerr") ||
            re_streq(name, "footerf") ||
            re_streq(name, "footnote") ||
            re_streq(name, "filetbl") ||
            re_streq(name, "expandedcolortbl") ||
            re_streq(name, "cs") ||
            re_streq(name, "ts") ||
            re_streq(name, "blipuid") ||
            re_streq(name, "shppict") ||
            re_streq(name, "nonshppict")) ? TRUE : FALSE;
}

static void rtf_apply_control_word(ReRtfParser *p) {
    ReRtfState *st = &p->stack[p->depth];
    const char *name = p->tok_name;
    INT param = p->tok_has_param ? p->tok_param : 1;

    if (p->next_group_ignorable) {
        st->dest_kind = RTF_DEST_IGNORABLE;
        p->next_group_ignorable = FALSE;
    }

    if (re_streq(name, "colortbl")) {
        st->dest_kind = RTF_DEST_COLORTBL;
        p->pending_r = -1;
        p->pending_g = -1;
        p->pending_b = -1;
        return;
    }
    if (re_streq(name, "fonttbl")) {
        st->dest_kind = RTF_DEST_FONTTBL;
        return;
    }
    if (rtf_is_ignorable_dest_word(name)) {
        st->dest_kind = RTF_DEST_IGNORABLE;
        return;
    }

    if (st->dest_kind == RTF_DEST_COLORTBL) {
        if (re_streq(name, "red") && p->tok_has_param) {
            p->pending_r = p->tok_param;
        } else if (re_streq(name, "green") && p->tok_has_param) {
            p->pending_g = p->tok_param;
        } else if (re_streq(name, "blue") && p->tok_has_param) {
            p->pending_b = p->tok_param;
        }
        return;
    }

    if (re_streq(name, "uc") && p->tok_has_param) {
        st->uc_skip = p->tok_param < 0 ? 0 : p->tok_param;
        return;
    }
    if (re_streq(name, "b")) {
        st->bold = (param != 0) ? TRUE : FALSE;
        return;
    }
    if (re_streq(name, "i")) {
        st->italic = (param != 0) ? TRUE : FALSE;
        return;
    }
    if (re_streq(name, "ul")) {
        st->underline = (param != 0) ? TRUE : FALSE;
        return;
    }
    if (re_streq(name, "ulnone")) {
        st->underline = FALSE;
        return;
    }
    if (re_streq(name, "strike")) {
        st->strike = (param != 0) ? TRUE : FALSE;
        return;
    }
    if (re_streq(name, "plain")) {
        st->bold = FALSE;
        st->italic = FALSE;
        st->underline = FALSE;
        st->strike = FALSE;
        st->font_size_hp = 24;
        st->color_idx = 0;
        return;
    }
    if (re_streq(name, "pard")) {
        st->align = PFA_LEFT;
        return;
    }
    if (re_streq(name, "fs") && p->tok_has_param && p->tok_param > 0) {
        st->font_size_hp = p->tok_param;
        return;
    }
    if (re_streq(name, "cf") && p->tok_has_param && p->tok_param >= 0) {
        st->color_idx = p->tok_param;
        return;
    }
    if (re_streq(name, "ql")) {
        st->align = PFA_LEFT;
        return;
    }
    if (re_streq(name, "qr")) {
        st->align = PFA_RIGHT;
        return;
    }
    if (re_streq(name, "qc")) {
        st->align = PFA_CENTER;
        return;
    }
    if (re_streq(name, "qj")) {
        st->align = PFA_JUSTIFY;
        return;
    }
}

/* ---- Exported API: scratch & version ---- */

WASM_EXPORT void riched20_reset_all(void) {
    re_memset(g_docs, 0, sizeof(g_docs));
    re_memset(g_rtf_parsers, 0, sizeof(g_rtf_parsers));
    re_memset(g_scratch_bytes, 0, sizeof(g_scratch_bytes));
    re_memset(g_scratch_w, 0, sizeof(g_scratch_w));
}

WASM_EXPORT DWORD riched20_get_version(void) {
    return RICHED20_CORE_VERSION;
}

WASM_EXPORT BYTE *riched20_get_scratch_ptr(void) {
    return g_scratch_bytes;
}

WASM_EXPORT INT riched20_get_scratch_size(void) {
    return SCRATCH_BYTES_CAP;
}

WASM_EXPORT WCHAR *riched20_get_scratch_w_ptr(void) {
    return g_scratch_w;
}

WASM_EXPORT INT riched20_get_scratch_w_cap(void) {
    return SCRATCH_W_CAP;
}

/* ---- Exported API: document lifecycle ---- */

WASM_EXPORT INT riched20_doc_create(void) {
    INT i;
    for (i = 0; i < MAX_DOCS; i++) {
        if (!g_docs[i].in_use) {
            doc_init_defaults(&g_docs[i]);
            return i + 1;
        }
    }
    return 0;
}

WASM_EXPORT BOOL riched20_doc_destroy(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    re_memset(d, 0, sizeof(*d));
    return TRUE;
}

WASM_EXPORT BOOL riched20_doc_clear(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    doc_init_defaults(d);
    return TRUE;
}

WASM_EXPORT INT riched20_doc_get_length(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    return doc_length(d);
}

WASM_EXPORT DWORD riched20_doc_set_limit(INT doc, DWORD limit) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    if (limit == 0 || limit > (DWORD)DOC_TEXT_CAP) {
        d->limit_text = (DWORD)DOC_TEXT_CAP;
    } else {
        d->limit_text = limit;
    }
    return d->limit_text;
}

WASM_EXPORT DWORD riched20_doc_get_limit(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    return d->limit_text;
}

WASM_EXPORT BOOL riched20_doc_get_modify(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    return d->modified;
}

WASM_EXPORT BOOL riched20_doc_set_modify(INT doc, BOOL modified) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    d->modified = modified ? TRUE : FALSE;
    return TRUE;
}

/* ---- Exported API: gap-buffer text store ---- */

WASM_EXPORT HRESULT riched20_doc_set_text_w(INT doc, const WCHAR *text, INT len) {
    ReDoc *d = get_doc(doc);
    INT copy_len;
    if (!d) {
        return E_INVALIDARG;
    }
    if (len < 0) {
        return E_INVALIDARG;
    }
    if (len > 0 && text == NULL) {
        return E_POINTER;
    }
    copy_len = len;
    if (copy_len > (INT)d->limit_text) {
        copy_len = (INT)d->limit_text;
    }
    if (copy_len > DOC_TEXT_CAP) {
        copy_len = DOC_TEXT_CAP;
    }
    d->gap_start = 0;
    d->gap_end = DOC_TEXT_CAP;
    if (copy_len > 0) {
        re_memcpy(d->buf, text, (size_t)copy_len * sizeof(WCHAR));
        d->gap_start = copy_len;
    }
    d->sel.cp_min = 0;
    d->sel.cp_max = 0;
    d->lines_dirty = TRUE;
    d->modified = FALSE;
    doc_clear_undo(d);
    return S_OK;
}

WASM_EXPORT HRESULT riched20_doc_set_text_ascii(INT doc, const BYTE *text, INT len) {
    ReDoc *d = get_doc(doc);
    INT copy_len;
    INT i;
    if (!d) {
        return E_INVALIDARG;
    }
    if (len < 0) {
        return E_INVALIDARG;
    }
    if (len > 0 && text == NULL) {
        return E_POINTER;
    }
    copy_len = len;
    if (copy_len > (INT)d->limit_text) {
        copy_len = (INT)d->limit_text;
    }
    if (copy_len > DOC_TEXT_CAP) {
        copy_len = DOC_TEXT_CAP;
    }
    d->gap_start = 0;
    d->gap_end = DOC_TEXT_CAP;
    for (i = 0; i < copy_len; i++) {
        d->buf[i] = (WCHAR)text[i];
    }
    d->gap_start = copy_len;
    d->sel.cp_min = 0;
    d->sel.cp_max = 0;
    d->lines_dirty = TRUE;
    d->modified = FALSE;
    doc_clear_undo(d);
    return S_OK;
}

WASM_EXPORT INT riched20_doc_get_text_range_w(INT doc, INT cp_min, INT cp_max,
                                              WCHAR *out_buf, INT out_cap) {
    ReDoc *d = get_doc(doc);
    INT len;
    INT copy_n;
    INT i;
    if (!d || out_cap < 0) {
        return -1;
    }
    if (out_cap > 0 && out_buf == NULL) {
        return -1;
    }
    len = doc_length(d);
    if (cp_min < 0) {
        cp_min = 0;
    }
    if (cp_max < 0 || cp_max > len) {
        cp_max = len;
    }
    if (cp_min > len) {
        cp_min = len;
    }
    if (cp_min > cp_max) {
        INT tmp = cp_min;
        cp_min = cp_max;
        cp_max = tmp;
    }
    copy_n = cp_max - cp_min;
    if (copy_n > out_cap) {
        copy_n = out_cap;
    }
    for (i = 0; i < copy_n; i++) {
        out_buf[i] = doc_char_at_raw(d, cp_min + i);
    }
    return copy_n;
}

WASM_EXPORT INT riched20_doc_get_text_w(INT doc, WCHAR *out_buf, INT out_cap) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    return riched20_doc_get_text_range_w(doc, 0, doc_length(d), out_buf, out_cap);
}

WASM_EXPORT INT riched20_doc_get_text_ex_w(INT doc, DWORD flags,
                                           WCHAR *out_buf, INT out_cap) {
    ReDoc *d = get_doc(doc);
    INT start_cp = 0;
    INT end_cp;
    INT i;
    INT out_n = 0;
    BOOL use_crlf = (flags & GT_USECRLF) != 0;

    if (!d || out_cap < 0) {
        return -1;
    }
    if (out_cap > 0 && out_buf == NULL) {
        return -1;
    }
    end_cp = doc_length(d);
    if (flags & GT_SELECTION) {
        doc_clamp_sel(d);
        start_cp = d->sel.cp_min;
        end_cp = d->sel.cp_max;
    }
    for (i = start_cp; i < end_cp && out_n < out_cap; i++) {
        WCHAR ch = doc_char_at_raw(d, i);
        if (use_crlf && ch == (WCHAR)'\r') {
            if (i + 1 < end_cp && doc_char_at_raw(d, i + 1) == (WCHAR)'\n') {
                if (out_n + 2 > out_cap) {
                    break;
                }
                out_buf[out_n++] = (WCHAR)'\r';
                out_buf[out_n++] = (WCHAR)'\n';
                i++;
            } else {
                if (out_n + 2 > out_cap) {
                    break;
                }
                out_buf[out_n++] = (WCHAR)'\r';
                out_buf[out_n++] = (WCHAR)'\n';
            }
        } else if (use_crlf && ch == (WCHAR)'\n') {
            if (out_n + 2 > out_cap) {
                break;
            }
            out_buf[out_n++] = (WCHAR)'\r';
            out_buf[out_n++] = (WCHAR)'\n';
        } else {
            out_buf[out_n++] = ch;
        }
    }
    return out_n;
}

WASM_EXPORT INT riched20_doc_get_char_at(INT doc, INT cp) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    if (cp < 0 || cp >= doc_length(d)) {
        return -1;
    }
    return (INT)doc_char_at_raw(d, cp);
}

WASM_EXPORT BOOL riched20_doc_get_gap_info(INT doc, INT *out_gap_start,
                                           INT *out_gap_end, INT *out_cap) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    if (out_gap_start) {
        *out_gap_start = d->gap_start;
    }
    if (out_gap_end) {
        *out_gap_end = d->gap_end;
    }
    if (out_cap) {
        *out_cap = DOC_TEXT_CAP;
    }
    return TRUE;
}

WASM_EXPORT INT riched20_doc_insert_w(INT doc, INT cp, const WCHAR *text, INT len) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    return doc_record_and_replace(d, cp, cp, text, len, TRUE, UID_TYPING);
}

WASM_EXPORT INT riched20_doc_delete_range(INT doc, INT cp_min, INT cp_max) {
    ReDoc *d = get_doc(doc);
    INT len;
    INT del_len;
    if (!d) {
        return -1;
    }
    len = doc_length(d);
    if (cp_min < 0) {
        cp_min = 0;
    }
    if (cp_max < 0 || cp_max > len) {
        cp_max = len;
    }
    if (cp_min > len) {
        cp_min = len;
    }
    if (cp_min > cp_max) {
        INT tmp = cp_min;
        cp_min = cp_max;
        cp_max = tmp;
    }
    del_len = cp_max - cp_min;
    if (del_len == 0) {
        return 0;
    }
    if (doc_record_and_replace(d, cp_min, cp_max, NULL, 0, TRUE, UID_DELETE) < 0) {
        return -1;
    }
    return del_len;
}

WASM_EXPORT INT riched20_doc_replace_range_w(INT doc, INT cp_min, INT cp_max,
                                             const WCHAR *text, INT len) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    return doc_record_and_replace(d, cp_min, cp_max, text, len, TRUE, UID_TYPING);
}

WASM_EXPORT INT riched20_doc_find_text_w(INT doc, const WCHAR *needle, INT needle_len,
                                         INT cp_min, INT cp_max, DWORD flags,
                                         INT *out_end) {
    ReDoc *d = get_doc(doc);
    INT len;
    BOOL down = (flags & FR_DOWN) != 0;
    BOOL match_case = (flags & FR_MATCHCASE) != 0;
    BOOL whole_word = (flags & FR_WHOLEWORD) != 0;
    INT start;
    INT end;
    INT i;

    if (!d || needle == NULL || needle_len <= 0) {
        return -1;
    }
    len = doc_length(d);
    if (needle_len > len) {
        return -1;
    }

    if (cp_min < 0) {
        cp_min = 0;
    }
    if (cp_max < 0 || cp_max > len) {
        cp_max = len;
    }
    if (cp_min > len) {
        cp_min = len;
    }

    if (down) {
        start = cp_min;
        end = cp_max - needle_len;
        if (start > end) {
            return -1;
        }
        for (i = start; i <= end; i++) {
            INT j;
            BOOL ok = TRUE;
            for (j = 0; j < needle_len; j++) {
                WCHAR a = doc_char_at_raw(d, i + j);
                WCHAR b = needle[j];
                if (!match_case) {
                    a = re_towlower_bmp(a);
                    b = re_towlower_bmp(b);
                }
                if (a != b) {
                    ok = FALSE;
                    break;
                }
            }
            if (ok && whole_word) {
                if (i > 0 && re_is_word_char(doc_char_at_raw(d, i - 1))) {
                    ok = FALSE;
                }
                if (i + needle_len < len && re_is_word_char(doc_char_at_raw(d, i + needle_len))) {
                    ok = FALSE;
                }
            }
            if (ok) {
                if (out_end) {
                    *out_end = i + needle_len;
                }
                return i;
            }
        }
    } else {
        start = cp_min - needle_len;
        if (start > len - needle_len) {
            start = len - needle_len;
        }
        end = cp_max;
        if (end < 0) {
            end = 0;
        }
        for (i = start; i >= end; i--) {
            INT j;
            BOOL ok = TRUE;
            for (j = 0; j < needle_len; j++) {
                WCHAR a = doc_char_at_raw(d, i + j);
                WCHAR b = needle[j];
                if (!match_case) {
                    a = re_towlower_bmp(a);
                    b = re_towlower_bmp(b);
                }
                if (a != b) {
                    ok = FALSE;
                    break;
                }
            }
            if (ok && whole_word) {
                if (i > 0 && re_is_word_char(doc_char_at_raw(d, i - 1))) {
                    ok = FALSE;
                }
                if (i + needle_len < len && re_is_word_char(doc_char_at_raw(d, i + needle_len))) {
                    ok = FALSE;
                }
            }
            if (ok) {
                if (out_end) {
                    *out_end = i + needle_len;
                }
                return i;
            }
        }
    }
    return -1;
}

/* ---- Exported API: selection / CHARRANGE ---- */

WASM_EXPORT INT riched20_doc_set_sel(INT doc, INT cp_min, INT cp_max) {
    ReDoc *d = get_doc(doc);
    INT len;
    if (!d) {
        return -1;
    }
    len = doc_length(d);
    if (cp_min == -1) {
        /* Per Win32 RichEdit EM_EXSETSEL: cpMin == -1 removes selection */
        d->sel.cp_min = len;
        d->sel.cp_max = len;
        return len;
    }
    if (cp_max == -1) {
        cp_max = len;
    }
    d->sel.cp_min = cp_min;
    d->sel.cp_max = cp_max;
    doc_clamp_sel(d);
    return d->sel.cp_max;
}

WASM_EXPORT BOOL riched20_doc_get_sel(INT doc, INT *out_cp_min, INT *out_cp_max) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    doc_clamp_sel(d);
    if (out_cp_min) {
        *out_cp_min = d->sel.cp_min;
    }
    if (out_cp_max) {
        *out_cp_max = d->sel.cp_max;
    }
    return TRUE;
}

WASM_EXPORT INT riched20_doc_get_sel_text_w(INT doc, WCHAR *out_buf, INT out_cap) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    doc_clamp_sel(d);
    return riched20_doc_get_text_range_w(doc, d->sel.cp_min, d->sel.cp_max, out_buf, out_cap);
}

WASM_EXPORT INT riched20_doc_replace_sel_w(INT doc, const WCHAR *text, INT len, BOOL can_undo) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    doc_clamp_sel(d);
    if (!can_undo) {
        doc_clear_undo(d);
    }
    return doc_record_and_replace(d, d->sel.cp_min, d->sel.cp_max, text, len,
                                  can_undo ? TRUE : FALSE, UID_PASTE);
}

/* ---- Exported API: line / char index math ---- */

WASM_EXPORT INT riched20_doc_get_line_count(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    doc_rebuild_lines(d);
    return d->line_count;
}

WASM_EXPORT INT riched20_doc_line_from_char(INT doc, INT cp) {
    ReDoc *d = get_doc(doc);
    INT len;
    INT lo;
    INT hi;
    INT ans = 0;

    if (!d) {
        return -1;
    }
    len = doc_length(d);
    if (cp == -1) {
        doc_clamp_sel(d);
        cp = d->sel.cp_min;
    }
    if (cp < 0) {
        cp = 0;
    }
    if (cp > len) {
        cp = len;
    }
    doc_rebuild_lines(d);

    lo = 0;
    hi = d->line_count - 1;
    while (lo <= hi) {
        INT mid = lo + ((hi - lo) >> 1);
        if (d->line_starts[mid] <= cp) {
            ans = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return ans;
}

WASM_EXPORT INT riched20_doc_line_index(INT doc, INT line) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return -1;
    }
    doc_rebuild_lines(d);
    if (line == -1) {
        line = riched20_doc_line_from_char(doc, -1);
    }
    if (line < 0 || line >= d->line_count) {
        return -1;
    }
    return d->line_starts[line];
}

static INT doc_single_line_length(ReDoc *d, INT line) {
    INT start;
    INT end;
    if (line < 0 || line >= d->line_count) {
        return 0;
    }
    start = d->line_starts[line];
    if (line + 1 < d->line_count) {
        end = d->line_starts[line + 1];
        /* Exclude line terminator (\r\n, \r, or \n) */
        if (end > start && doc_char_at_raw(d, end - 1) == (WCHAR)'\n') {
            end--;
        }
        if (end > start && doc_char_at_raw(d, end - 1) == (WCHAR)'\r') {
            end--;
        }
    } else {
        end = doc_length(d);
    }
    return end - start;
}

WASM_EXPORT INT riched20_doc_line_length(INT doc, INT cp) {
    ReDoc *d = get_doc(doc);
    INT line;
    if (!d) {
        return -1;
    }
    doc_rebuild_lines(d);
    if (cp == -1) {
        INT l1;
        INT l2;
        doc_clamp_sel(d);
        l1 = riched20_doc_line_from_char(doc, d->sel.cp_min);
        l2 = riched20_doc_line_from_char(doc, d->sel.cp_max);
        if (l1 == l2) {
            return doc_single_line_length(d, l1) - (d->sel.cp_max - d->sel.cp_min);
        }
        {
            INT first_unselected = d->sel.cp_min - d->line_starts[l1];
            INT l2_end = d->line_starts[l2] + doc_single_line_length(d, l2);
            INT last_unselected = l2_end - d->sel.cp_max;
            if (first_unselected < 0) {
                first_unselected = 0;
            }
            if (last_unselected < 0) {
                last_unselected = 0;
            }
            return first_unselected + last_unselected;
        }
    }
    if (cp < 0 || cp > doc_length(d)) {
        return 0;
    }
    line = riched20_doc_line_from_char(doc, cp);
    return doc_single_line_length(d, line);
}

WASM_EXPORT INT riched20_doc_get_line_w(INT doc, INT line, WCHAR *out_buf, INT out_cap) {
    ReDoc *d = get_doc(doc);
    INT start;
    INT line_len;
    if (!d || out_cap < 0) {
        return -1;
    }
    if (out_cap > 0 && out_buf == NULL) {
        return -1;
    }
    doc_rebuild_lines(d);
    if (line < 0 || line >= d->line_count) {
        return 0;
    }
    start = d->line_starts[line];
    line_len = doc_single_line_length(d, line);
    if (line_len > out_cap) {
        line_len = out_cap;
    }
    return riched20_doc_get_text_range_w(doc, start, start + line_len, out_buf, line_len);
}

/* ---- Exported API: undo / redo ring ---- */

WASM_EXPORT INT riched20_doc_set_undo_limit(INT doc, INT limit) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    if (limit < 0) {
        limit = 0;
    }
    if (limit > UNDO_MAX_ENTRIES) {
        limit = UNDO_MAX_ENTRIES;
    }
    d->undo_limit = limit;
    if (limit == 0) {
        doc_clear_undo(d);
    } else if (d->undo_total > limit) {
        INT drop = d->undo_total - limit;
        d->undo_base = (d->undo_base + drop) % UNDO_MAX_ENTRIES;
        d->undo_total = limit;
        if (d->undo_pos > drop) {
            d->undo_pos -= drop;
        } else {
            d->undo_pos = 0;
        }
    }
    return d->undo_limit;
}

WASM_EXPORT BOOL riched20_doc_can_undo(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    return (d->undo_pos > 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL riched20_doc_can_redo(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    return (d->undo_pos < d->undo_total) ? TRUE : FALSE;
}

WASM_EXPORT BOOL riched20_doc_undo(INT doc) {
    ReDoc *d = get_doc(doc);
    INT idx;
    ReUndoEntry *ent;
    if (!d || d->undo_pos <= 0) {
        return FALSE;
    }
    d->undo_pos--;
    idx = (d->undo_base + d->undo_pos) % UNDO_MAX_ENTRIES;
    ent = &d->undo_entries[idx];
    if (ent->old_len > 0) {
        doc_read_undo_data(d, ent->old_data_off, g_undo_tmp, ent->old_len);
    }
    doc_raw_replace(d, ent->cp, ent->cp + ent->new_len,
                    ent->old_len > 0 ? g_undo_tmp : NULL, ent->old_len);
    d->sel = ent->sel_before;
    doc_clamp_sel(d);
    d->modified = TRUE;
    return TRUE;
}

WASM_EXPORT BOOL riched20_doc_redo(INT doc) {
    ReDoc *d = get_doc(doc);
    INT idx;
    ReUndoEntry *ent;
    if (!d || d->undo_pos >= d->undo_total) {
        return FALSE;
    }
    idx = (d->undo_base + d->undo_pos) % UNDO_MAX_ENTRIES;
    ent = &d->undo_entries[idx];
    d->undo_pos++;
    if (ent->new_len > 0) {
        doc_read_undo_data(d, ent->new_data_off, g_undo_tmp, ent->new_len);
    }
    doc_raw_replace(d, ent->cp, ent->cp + ent->old_len,
                    ent->new_len > 0 ? g_undo_tmp : NULL, ent->new_len);
    d->sel = ent->sel_after;
    doc_clamp_sel(d);
    d->modified = TRUE;
    return TRUE;
}

WASM_EXPORT BOOL riched20_doc_empty_undo_buffer(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return FALSE;
    }
    doc_clear_undo(d);
    return TRUE;
}

WASM_EXPORT INT riched20_doc_get_undo_name(INT doc) {
    ReDoc *d = get_doc(doc);
    INT idx;
    if (!d || d->undo_pos <= 0) {
        return UID_UNKNOWN;
    }
    idx = (d->undo_base + d->undo_pos - 1) % UNDO_MAX_ENTRIES;
    return d->undo_entries[idx].name_id;
}

WASM_EXPORT INT riched20_doc_get_redo_name(INT doc) {
    ReDoc *d = get_doc(doc);
    INT idx;
    if (!d || d->undo_pos >= d->undo_total) {
        return UID_UNKNOWN;
    }
    idx = (d->undo_base + d->undo_pos) % UNDO_MAX_ENTRIES;
    return d->undo_entries[idx].name_id;
}

WASM_EXPORT INT riched20_doc_get_undo_count(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    return d->undo_pos;
}

WASM_EXPORT INT riched20_doc_get_redo_count(INT doc) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    return d->undo_total - d->undo_pos;
}

/* ---- Exported API: formatting (CHARFORMAT2W / PARAFORMAT2 core) ---- */

WASM_EXPORT HRESULT riched20_doc_set_char_format(INT doc, DWORD mask, DWORD effects,
                                                   INT height_twips, DWORD color_ref) {
    ReDoc *d = get_doc(doc);
    DWORD fx_mask = CFM_BOLD | CFM_ITALIC | CFM_UNDERLINE | CFM_STRIKEOUT |
                    CFM_PROTECTED | CFM_LINK;
    if (!d) {
        return E_INVALIDARG;
    }
    if (mask & fx_mask) {
        DWORD apply = mask & fx_mask;
        d->char_fmt.effects = (d->char_fmt.effects & ~apply) | (effects & apply);
    }
    if (mask & CFM_SIZE) {
        if (height_twips > 0) {
            d->char_fmt.height_twips = height_twips;
        }
    }
    if (mask & CFM_COLOR) {
        if (effects & CFE_AUTOCOLOR) {
            d->char_fmt.effects |= CFE_AUTOCOLOR;
            d->char_fmt.color_ref = 0x00000000u;
        } else {
            d->char_fmt.effects &= ~CFE_AUTOCOLOR;
            d->char_fmt.color_ref = color_ref & 0x00FFFFFFu;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT riched20_doc_get_char_format(INT doc, DWORD *out_effects,
                                                   INT *out_height_twips,
                                                   DWORD *out_color_ref) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return E_INVALIDARG;
    }
    if (out_effects) {
        *out_effects = d->char_fmt.effects;
    }
    if (out_height_twips) {
        *out_height_twips = d->char_fmt.height_twips;
    }
    if (out_color_ref) {
        *out_color_ref = d->char_fmt.color_ref;
    }
    return S_OK;
}

WASM_EXPORT HRESULT riched20_doc_set_para_format(INT doc, DWORD mask, INT alignment,
                                                   INT start_indent, INT right_indent,
                                                   INT offset, INT space_before,
                                                   INT space_after) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return E_INVALIDARG;
    }
    if (mask & PFM_ALIGNMENT) {
        if (alignment < PFA_LEFT || alignment > PFA_JUSTIFY) {
            return E_INVALIDARG;
        }
        d->para_fmt.alignment = alignment;
    }
    if (mask & PFM_STARTINDENT) {
        d->para_fmt.start_indent = start_indent;
    }
    if (mask & PFM_RIGHTINDENT) {
        d->para_fmt.right_indent = right_indent;
    }
    if (mask & PFM_OFFSET) {
        d->para_fmt.offset = offset;
    }
    if (mask & PFM_SPACEBEFORE) {
        d->para_fmt.space_before = space_before;
    }
    if (mask & PFM_SPACEAFTER) {
        d->para_fmt.space_after = space_after;
    }
    return S_OK;
}

WASM_EXPORT HRESULT riched20_doc_get_para_format(INT doc, INT *out_alignment,
                                                   INT *out_start_indent,
                                                   INT *out_right_indent,
                                                   INT *out_offset,
                                                   INT *out_space_before,
                                                   INT *out_space_after) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return E_INVALIDARG;
    }
    if (out_alignment) {
        *out_alignment = d->para_fmt.alignment;
    }
    if (out_start_indent) {
        *out_start_indent = d->para_fmt.start_indent;
    }
    if (out_right_indent) {
        *out_right_indent = d->para_fmt.right_indent;
    }
    if (out_offset) {
        *out_offset = d->para_fmt.offset;
    }
    if (out_space_before) {
        *out_space_before = d->para_fmt.space_before;
    }
    if (out_space_after) {
        *out_space_after = d->para_fmt.space_after;
    }
    return S_OK;
}

/* ---- Exported API: RTF tokenizer ---- */

WASM_EXPORT INT riched20_rtf_create(const BYTE *src, INT len) {
    INT i;
    if (len < 0) {
        return 0;
    }
    if (len > 0 && src == NULL) {
        return 0;
    }
    for (i = 0; i < MAX_RTF_PARSERS; i++) {
        if (!g_rtf_parsers[i].in_use) {
            rtf_init_state(&g_rtf_parsers[i], src, len);
            return i + 1;
        }
    }
    return 0;
}

WASM_EXPORT BOOL riched20_rtf_destroy(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return FALSE;
    }
    re_memset(p, 0, sizeof(*p));
    return TRUE;
}

WASM_EXPORT BOOL riched20_rtf_reset(INT parser, const BYTE *src, INT len) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p || len < 0 || (len > 0 && src == NULL)) {
        return FALSE;
    }
    rtf_init_state(p, src, len);
    return TRUE;
}

WASM_EXPORT INT riched20_rtf_next_token(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    BYTE ch;

    if (!p) {
        return RTF_TOK_ERROR;
    }

    rtf_clear_token(p);

    while (p->pos < p->len) {
        ch = p->input[p->pos];

        /* Per RTF 1.9.1, unescaped CR and LF are ignored in tokenization
         * (line breaks in content are encoded as \par or \line). */
        if (ch == '\r' || ch == '\n') {
            p->pos++;
            continue;
        }

        if (ch == '{') {
            p->pos++;
            if (p->depth + 1 >= RTF_MAX_DEPTH) {
                p->error_code = RTF_ERR_STACK_OVERFLOW;
                p->tok_kind = RTF_TOK_ERROR;
                return RTF_TOK_ERROR;
            }
            p->stack[p->depth + 1] = p->stack[p->depth];
            p->depth++;
            p->next_group_ignorable = FALSE;
            p->stat_groups++;
            if (p->depth > p->stat_max_depth) {
                p->stat_max_depth = p->depth;
            }
            p->tok_kind = RTF_TOK_GROUP_START;
            return RTF_TOK_GROUP_START;
        }

        if (ch == '}') {
            p->pos++;
            if (p->depth <= 0) {
                p->error_code = RTF_ERR_STACK_UNDERFLOW;
                p->tok_kind = RTF_TOK_ERROR;
                return RTF_TOK_ERROR;
            }
            p->depth--;
            p->next_group_ignorable = FALSE;
            p->tok_kind = RTF_TOK_GROUP_END;
            return RTF_TOK_GROUP_END;
        }

        if (ch == '\\') {
            BYTE next;
            p->pos++;
            if (p->pos >= p->len) {
                p->error_code = RTF_ERR_UNEXPECTED_END;
                p->tok_kind = RTF_TOK_ERROR;
                return RTF_TOK_ERROR;
            }
            next = p->input[p->pos];

            if (re_is_alpha(next)) {
                INT nlen = 0;
                BOOL has_param = FALSE;
                BOOL neg = FALSE;
                INT val = 0;

                while (p->pos < p->len && re_is_alpha(p->input[p->pos])) {
                    if (nlen < RTF_TOK_NAME_CAP - 1) {
                        p->tok_name[nlen++] = (char)p->input[p->pos];
                    }
                    p->pos++;
                }
                p->tok_name[nlen] = '\0';

                if (p->pos < p->len && p->input[p->pos] == '-') {
                    neg = TRUE;
                    p->pos++;
                }
                while (p->pos < p->len && re_is_digit(p->input[p->pos])) {
                    has_param = TRUE;
                    if (val < 100000000) {
                        val = val * 10 + (INT)(p->input[p->pos] - '0');
                    }
                    p->pos++;
                }
                if (neg) {
                    val = -val;
                }
                /* Single optional space delimiter ends the control word */
                if (p->pos < p->len && p->input[p->pos] == ' ') {
                    p->pos++;
                }

                p->tok_has_param = has_param;
                p->tok_param = val;
                p->stat_ctrl_words++;

                if (re_streq(p->tok_name, "u") && has_param) {
                    INT cp = val;
                    if (cp < 0) {
                        cp += 65536;
                    }
                    if (cp < 0) {
                        cp = 0;
                    }
                    if (cp > 0xFFFF) {
                        cp = '?';
                    }
                    p->tok_unicode = cp;
                    p->skip_remaining = p->stack[p->depth].uc_skip;
                    p->stat_uni_esc++;
                    p->tok_kind = RTF_TOK_UNICODE;
                    return RTF_TOK_UNICODE;
                }

                rtf_apply_control_word(p);
                p->tok_kind = RTF_TOK_CONTROL_WORD;
                return RTF_TOK_CONTROL_WORD;
            }

            /* Control symbol */
            p->pos++;
            if (next == '\'') {
                INT hi;
                INT lo;
                if (p->pos + 1 >= p->len) {
                    p->error_code = RTF_ERR_BAD_HEX;
                    p->tok_kind = RTF_TOK_ERROR;
                    return RTF_TOK_ERROR;
                }
                hi = re_hex_val(p->input[p->pos]);
                lo = re_hex_val(p->input[p->pos + 1]);
                if (hi < 0 || lo < 0) {
                    p->error_code = RTF_ERR_BAD_HEX;
                    p->tok_kind = RTF_TOK_ERROR;
                    return RTF_TOK_ERROR;
                }
                p->pos += 2;
                p->tok_hex = (hi << 4) | lo;
                p->tok_sym = '\'';
                p->tok_text_ch = (WCHAR)riched20_rtf_cp1252_to_utf16((BYTE)p->tok_hex);
                p->stat_hex_esc++;
                p->tok_kind = RTF_TOK_HEX_ESCAPE;
                return RTF_TOK_HEX_ESCAPE;
            }

            if (next == '*') {
                p->next_group_ignorable = TRUE;
                p->stack[p->depth].dest_kind = RTF_DEST_IGNORABLE;
            }
            p->tok_sym = next;
            p->tok_kind = RTF_TOK_CONTROL_SYM;
            return RTF_TOK_CONTROL_SYM;
        }

        /* Plain character */
        p->pos++;
        if (p->stack[p->depth].dest_kind == RTF_DEST_COLORTBL && ch == ';') {
            rtf_commit_color(p);
        }
        p->tok_text_ch = (WCHAR)riched20_rtf_cp1252_to_utf16(ch);
        p->tok_kind = RTF_TOK_TEXT;
        return RTF_TOK_TEXT;
    }

    p->tok_kind = RTF_TOK_EOF;
    return RTF_TOK_EOF;
}

WASM_EXPORT INT riched20_rtf_get_token_name(INT parser, BYTE *out_buf, INT out_cap) {
    ReRtfParser *p = get_rtf_parser(parser);
    INT n = 0;
    if (!p || out_cap < 0 || (out_cap > 0 && out_buf == NULL)) {
        return -1;
    }
    while (p->tok_name[n] != '\0' && n < out_cap) {
        out_buf[n] = (BYTE)p->tok_name[n];
        n++;
    }
    if (n < out_cap) {
        out_buf[n] = 0;
    }
    return n;
}

WASM_EXPORT INT riched20_rtf_get_token_param(INT parser, INT *out_has_param) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        if (out_has_param) {
            *out_has_param = 0;
        }
        return 0;
    }
    if (out_has_param) {
        *out_has_param = p->tok_has_param ? 1 : 0;
    }
    return p->tok_param;
}

WASM_EXPORT INT riched20_rtf_get_token_sym(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return (INT)p->tok_sym;
}

WASM_EXPORT INT riched20_rtf_get_token_hex(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return p->tok_hex;
}

WASM_EXPORT INT riched20_rtf_get_token_unicode(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return p->tok_unicode;
}

WASM_EXPORT INT riched20_rtf_get_token_text_char(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return (INT)p->tok_text_ch;
}

WASM_EXPORT INT riched20_rtf_get_depth(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return p->depth;
}

WASM_EXPORT INT riched20_rtf_get_uc_skip(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return -1;
    }
    return p->stack[p->depth].uc_skip;
}

WASM_EXPORT BOOL riched20_rtf_is_ignorable(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return FALSE;
    }
    return (p->stack[p->depth].dest_kind != RTF_DEST_DOCUMENT) ? TRUE : FALSE;
}

WASM_EXPORT DWORD riched20_rtf_get_color(INT parser, INT index) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p || index < 0 || index >= p->color_count) {
        return 0xFFFFFFFFu;
    }
    return p->colors[index];
}

WASM_EXPORT INT riched20_rtf_get_color_count(INT parser) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return 0;
    }
    return p->color_count;
}

WASM_EXPORT BOOL riched20_rtf_get_stats(INT parser, INT *out_groups, INT *out_max_depth,
                                        INT *out_ctrl_words, INT *out_hex_esc,
                                        INT *out_uni_esc, INT *out_error) {
    ReRtfParser *p = get_rtf_parser(parser);
    if (!p) {
        return FALSE;
    }
    if (out_groups) {
        *out_groups = p->stat_groups;
    }
    if (out_max_depth) {
        *out_max_depth = p->stat_max_depth;
    }
    if (out_ctrl_words) {
        *out_ctrl_words = p->stat_ctrl_words;
    }
    if (out_hex_esc) {
        *out_hex_esc = p->stat_hex_esc;
    }
    if (out_uni_esc) {
        *out_uni_esc = p->stat_uni_esc;
    }
    if (out_error) {
        *out_error = p->error_code;
    }
    return TRUE;
}

/* ---- Exported API: RTF plain-text extraction & doc loading ---- */

static void emit_w(WCHAR *out_buf, INT out_cap, INT *out_n, WCHAR ch) {
    if (*out_n < out_cap) {
        out_buf[*out_n] = ch;
    }
    (*out_n)++;
}

static HRESULT rtf_extract_via_parser(const BYTE *src, INT len, WCHAR *out_buf,
                                      INT out_cap, INT *out_chars_written,
                                      ReCharFormat *out_cf, ReParaFormat *out_pf) {
    INT pid;
    ReRtfParser *p;
    INT tok;
    INT out_n = 0;
    BOOL skip_fallback_active = FALSE;
    INT skip_count = 0;

    if (len < 0 || out_cap < 0) {
        return E_INVALIDARG;
    }
    if (len > 0 && src == NULL) {
        return E_POINTER;
    }
    if (out_cap > 0 && out_buf == NULL) {
        return E_POINTER;
    }

    pid = riched20_rtf_create(src, len);
    if (pid == 0) {
        return E_OUTOFMEMORY;
    }
    p = get_rtf_parser(pid);

    while ((tok = riched20_rtf_next_token(pid)) != RTF_TOK_EOF) {
        ReRtfState *st;
        if (tok == RTF_TOK_ERROR) {
            riched20_rtf_destroy(pid);
            if (out_chars_written) {
                *out_chars_written = (out_n > out_cap) ? out_cap : out_n;
            }
            return E_FAIL;
        }
        st = &p->stack[p->depth];

        if (tok == RTF_TOK_GROUP_START || tok == RTF_TOK_GROUP_END) {
            continue;
        }

        if (st->dest_kind != RTF_DEST_DOCUMENT) {
            continue;
        }

        if (tok == RTF_TOK_UNICODE) {
            emit_w(out_buf, out_cap, &out_n, (WCHAR)p->tok_unicode);
            skip_count = p->skip_remaining;
            skip_fallback_active = (skip_count > 0) ? TRUE : FALSE;
            continue;
        }

        if (tok == RTF_TOK_HEX_ESCAPE) {
            if (skip_fallback_active && skip_count > 0) {
                skip_count--;
                if (skip_count == 0) {
                    skip_fallback_active = FALSE;
                }
                continue;
            }
            emit_w(out_buf, out_cap, &out_n, p->tok_text_ch);
            continue;
        }

        if (tok == RTF_TOK_TEXT) {
            if (skip_fallback_active && skip_count > 0) {
                skip_count--;
                if (skip_count == 0) {
                    skip_fallback_active = FALSE;
                }
                continue;
            }
            emit_w(out_buf, out_cap, &out_n, p->tok_text_ch);
            continue;
        }

        if (tok == RTF_TOK_CONTROL_SYM) {
            BYTE sym = p->tok_sym;
            if (sym == '\\' || sym == '{' || sym == '}') {
                emit_w(out_buf, out_cap, &out_n, (WCHAR)sym);
            } else if (sym == '~') {
                emit_w(out_buf, out_cap, &out_n, 0x00A0u);
            } else if (sym == '-') {
                emit_w(out_buf, out_cap, &out_n, 0x00ADu);
            } else if (sym == '_') {
                emit_w(out_buf, out_cap, &out_n, 0x2011u);
            } else if (sym == '\r' || sym == '\n') {
                emit_w(out_buf, out_cap, &out_n, (WCHAR)'\r');
            }
            continue;
        }

        if (tok == RTF_TOK_CONTROL_WORD) {
            const char *name = p->tok_name;
            if (re_streq(name, "par") || re_streq(name, "line")) {
                emit_w(out_buf, out_cap, &out_n, (WCHAR)'\r');
            } else if (re_streq(name, "tab")) {
                emit_w(out_buf, out_cap, &out_n, (WCHAR)'\t');
            } else if (re_streq(name, "emdash")) {
                emit_w(out_buf, out_cap, &out_n, 0x2014u);
            } else if (re_streq(name, "endash")) {
                emit_w(out_buf, out_cap, &out_n, 0x2013u);
            } else if (re_streq(name, "emspace")) {
                emit_w(out_buf, out_cap, &out_n, 0x2003u);
            } else if (re_streq(name, "enspace")) {
                emit_w(out_buf, out_cap, &out_n, 0x2002u);
            } else if (re_streq(name, "qmspace")) {
                emit_w(out_buf, out_cap, &out_n, 0x2005u);
            } else if (re_streq(name, "bullet")) {
                emit_w(out_buf, out_cap, &out_n, 0x2022u);
            } else if (re_streq(name, "lquote")) {
                emit_w(out_buf, out_cap, &out_n, 0x2018u);
            } else if (re_streq(name, "rquote")) {
                emit_w(out_buf, out_cap, &out_n, 0x2019u);
            } else if (re_streq(name, "ldblquote")) {
                emit_w(out_buf, out_cap, &out_n, 0x201Cu);
            } else if (re_streq(name, "rdblquote")) {
                emit_w(out_buf, out_cap, &out_n, 0x201Du);
            }
            if (out_cf) {
                DWORD fx = 0;
                if (st->bold) fx |= CFE_BOLD;
                if (st->italic) fx |= CFE_ITALIC;
                if (st->underline) fx |= CFE_UNDERLINE;
                if (st->strike) fx |= CFE_STRIKEOUT;
                if (st->color_idx > 0 && st->color_idx < p->color_count) {
                    out_cf->color_ref = p->colors[st->color_idx];
                } else {
                    fx |= CFE_AUTOCOLOR;
                    out_cf->color_ref = 0x00000000u;
                }
                out_cf->effects = fx;
                out_cf->height_twips = st->font_size_hp * 10;
            }
            if (out_pf) {
                out_pf->alignment = st->align;
            }
        }
    }

    riched20_rtf_destroy(pid);
    if (out_chars_written) {
        *out_chars_written = (out_n > out_cap) ? out_cap : out_n;
    }
    return S_OK;
}

WASM_EXPORT HRESULT riched20_rtf_to_plain_text_w(const BYTE *src, INT len,
                                                 WCHAR *out_buf, INT out_cap,
                                                 INT *out_chars_written) {
    return rtf_extract_via_parser(src, len, out_buf, out_cap, out_chars_written, NULL, NULL);
}

WASM_EXPORT HRESULT riched20_doc_load_rtf(INT doc, const BYTE *src, INT len) {
    ReDoc *d = get_doc(doc);
    ReCharFormat cf;
    ReParaFormat pf;
    INT written = 0;
    HRESULT hr;

    if (!d) {
        return E_INVALIDARG;
    }
    cf = d->char_fmt;
    pf = d->para_fmt;
    hr = rtf_extract_via_parser(src, len, g_scratch_w, SCRATCH_W_CAP, &written, &cf, &pf);
    if (hr != S_OK) {
        return hr;
    }
    hr = riched20_doc_set_text_w(doc, g_scratch_w, written);
    if (hr != S_OK) {
        return hr;
    }
    d->char_fmt = cf;
    d->para_fmt = pf;
    return S_OK;
}

/* ---- Exported API: lightweight EM_* message dispatch ---- */

WASM_EXPORT INT riched20_doc_send_message(INT doc, DWORD msg, DWORD wparam, DWORD lparam) {
    ReDoc *d = get_doc(doc);
    if (!d) {
        return 0;
    }
    switch (msg) {
        case EM_GETMODIFY:
            return d->modified ? 1 : 0;
        case EM_SETMODIFY:
            d->modified = wparam ? TRUE : FALSE;
            return 1;
        case EM_GETLINECOUNT:
            return riched20_doc_get_line_count(doc);
        case EM_LINEINDEX:
            return riched20_doc_line_index(doc, (INT)wparam);
        case EM_LINELENGTH:
            return riched20_doc_line_length(doc, (INT)wparam);
        case EM_LINEFROMCHAR:
            return riched20_doc_line_from_char(doc, (INT)wparam);
        case EM_CANUNDO:
            return riched20_doc_can_undo(doc) ? 1 : 0;
        case EM_CANREDO:
            return riched20_doc_can_redo(doc) ? 1 : 0;
        case EM_UNDO:
            return riched20_doc_undo(doc) ? 1 : 0;
        case EM_REDO:
            return riched20_doc_redo(doc) ? 1 : 0;
        case EM_EMPTYUNDOBUFFER:
            doc_clear_undo(d);
            return 0;
        case EM_GETUNDONAME:
            return riched20_doc_get_undo_name(doc);
        case EM_GETREDONAME:
            return riched20_doc_get_redo_name(doc);
        case EM_SETUNDOLIMIT:
            return riched20_doc_set_undo_limit(doc, (INT)wparam);
        case EM_EXLIMITTEXT:
            return (INT)riched20_doc_set_limit(doc, lparam);
        case EM_EXGETSEL:
            if (lparam != 0) {
                ReCharRange *cr = (ReCharRange *)(uintptr_t)lparam;
                doc_clamp_sel(d);
                cr->cp_min = d->sel.cp_min;
                cr->cp_max = d->sel.cp_max;
            }
            return 0;
        case EM_EXSETSEL:
            if (lparam != 0) {
                const ReCharRange *cr = (const ReCharRange *)(uintptr_t)lparam;
                return riched20_doc_set_sel(doc, cr->cp_min, cr->cp_max);
            }
            return 0;
        case EM_GETTEXTLENGTHEX:
            return doc_length(d);
        default:
            return 0;
    }
}
