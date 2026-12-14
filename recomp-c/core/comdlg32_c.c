/*
 * Reference C11 decompilation of Windows XP (NT 5.1) Common Dialog Library
 * (COMDLG32.DLL).
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 message IDs, control IDs (dlgs.h), dialog template
 *    ordinals, extended error codes (cderr.h), and dialog flags
 *  - CommDlgExtendedError state management
 *  - GetOpenFileNameW / GetSaveFileNameW: double-NUL filter list parsing,
 *    semicolon-separated wildcard matching, default extension logic,
 *    nFileOffset/nFileExtension calculation, Explorer multi-select encoding,
 *    and modal dialog state machine
 *  - ChooseColorW: authentic 240-scale integer RGB <-> HLS math (HLSMAX=240,
 *    RGBMAX=255, UNDEFINED_HUE=160), 48 basic colors, 16 custom color slots,
 *    and modal dialog state machine
 *  - ChooseFontW: exact Win32 MulDiv rounding, point-size to LOGFONTW lfHeight
 *    conversion, style/weight/charset/limit-size handling, and modal dialog
 *    state machine
 *  - PrintDlgW: PRINTDLGW, DEVMODEW, DEVNAMES, PD_RETURNDEFAULT fast path,
 *    page range and copy/collate validation, and modal dialog state machine
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Module metadata constants                                                 */
/* ------------------------------------------------------------------------- */

#define COMDLG32_PE_FILE_NAME   "COMDLG32.DLL"
#define COMDLG32_NT_VERSION     0x0501u
#define COMDLG32_MAX_PATH       260u
#define COMDLG32_MAX_BUFFER     4096u
#define COMDLG32_MAX_FILTERS    32u
#define COMDLG32_MAX_FILES      64u
#define COMDLG32_MAX_PRINTERS   16u
#define COMDLG32_MAX_FONTS      64u
#define COMDLG32_LF_FACESIZE    32u
#define COMDLG32_CCHDEVICENAME  32u

/* ------------------------------------------------------------------------- */
/* Win32 message constants                                                   */
/* ------------------------------------------------------------------------- */

#define WM_DESTROY              0x0002u
#define WM_CLOSE                0x0010u
#define WM_NOTIFY               0x004Eu
#define WM_KEYDOWN              0x0100u
#define WM_INITDIALOG           0x0110u
#define WM_COMMAND              0x0111u
#define WM_LBUTTONDOWN          0x0201u
#define WM_LBUTTONUP            0x0202u
#define WM_MOUSEMOVE            0x0200u
#define WM_USER                 0x0400u

/* Common dialog Explorer file dialog messages (commdlg.h) */
#define CDM_FIRST               (WM_USER + 100u)
#define CDM_GETSPEC             (CDM_FIRST + 0x0000u)
#define CDM_GETFILEPATH         (CDM_FIRST + 0x0001u)
#define CDM_GETFOLDERPATH       (CDM_FIRST + 0x0002u)
#define CDM_SETCONTROLTEXT      (CDM_FIRST + 0x0004u)
#define CDM_HIDECONTROL         (CDM_FIRST + 0x0005u)
#define CDM_SETDEFEXT           (CDM_FIRST + 0x0006u)

/* ChooseFont custom messages (commdlg.h) */
#define WM_CHOOSEFONT_GETLOGFONT (WM_USER + 1u)
#define WM_CHOOSEFONT_SETLOGFONT (WM_USER + 101u)
#define WM_CHOOSEFONT_SETFLAGS   (WM_USER + 102u)

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog button & control IDs (winuser.h / dlgs.h)           */
/* ------------------------------------------------------------------------- */

#define ID_OK                   1u
#define ID_CANCEL               2u
#define ID_ABORT                3u
#define ID_RETRY                4u
#define ID_IGNORE               5u
#define ID_YES                  6u
#define ID_NO                   7u
#define ID_HELP                 1038u /* pshHelp / psh15 */

/* Standard dialog template ordinals (dlgs.h) */
#define ID_DLG_COLORDLG         10u
#define ID_DLG_FILEOPENORD      1536u
#define ID_DLG_MULTIFILEOPENORD 1537u
#define ID_DLG_PRINTDLGORD      1538u
#define ID_DLG_PRNSETUPDLGORD   1539u
#define ID_DLG_FINDDLGORD       1540u
#define ID_DLG_REPLACEDLGORD    1541u
#define ID_DLG_FONTDLGORD       1543u

/* Control IDs from dlgs.h */
#define ID_CHX1                 0x0410u /* 1040: Read-only / Strikeout / Print to file */
#define ID_CHX2                 0x0411u /* 1041: Underline / Collate */
#define ID_RAD1                 0x0420u /* 1056: All pages */
#define ID_RAD2                 0x0421u /* 1057: Selection */
#define ID_RAD3                 0x0422u /* 1058: Pages range */
#define ID_GRP1                 0x0430u /* 1072: Effects / Print range group */
#define ID_STC1                 0x0440u /* 1088 */
#define ID_STC2                 0x0441u /* 1089 */
#define ID_STC3                 0x0442u /* 1090 */
#define ID_STC4                 0x0443u /* 1091 */
#define ID_STC5                 0x0444u /* 1092: Sample text box */
#define ID_LST1                 0x0460u /* 1120: File list */
#define ID_LST2                 0x0461u /* 1121: Directory list */
#define ID_CMB1                 0x0470u /* 1136: Filter / Font face combo */
#define ID_CMB2                 0x0471u /* 1137: Drive / Font style combo */
#define ID_CMB3                 0x0472u /* 1138: Font size combo */
#define ID_CMB4                 0x0473u /* 1139: Font color / Printer combo */
#define ID_CMB5                 0x0474u /* 1140: Font script combo */
#define ID_EDT1                 0x0480u /* 1152: File name / From page */
#define ID_EDT2                 0x0481u /* 1153: To page */
#define ID_EDT3                 0x0482u /* 1154: Copies */
#define ID_PSH1                 0x0400u /* 1024: Properties / Printer setup */
#define ID_PSH2                 0x0401u /* 1025 */
#define ID_PSH3                 0x0402u /* 1026: Apply button (ChooseFont) */

/* ChooseColor control IDs (colordlg.h) */
#define ID_COLOR_HUE            703u
#define ID_COLOR_SAT            704u
#define ID_COLOR_LUM            705u
#define ID_COLOR_RED            706u
#define ID_COLOR_GREEN          707u
#define ID_COLOR_BLUE           708u
#define ID_COLOR_CURRENT        709u
#define ID_COLOR_RAINBOW        710u
#define ID_COLOR_SAVE           711u
#define ID_COLOR_ADD            712u
#define ID_COLOR_SOLID          713u
#define ID_COLOR_MIX            719u
#define ID_COLOR_BOX1           720u
#define ID_COLOR_CUSTOM1        721u

/* Notification codes (high word of wParam in WM_COMMAND) */
#define BN_CLICKED              0u
#define CBN_SELCHANGE           1u
#define EN_CHANGE               0x0300u

/* ------------------------------------------------------------------------- */
/* CommDlgExtendedError constants (cderr.h)                                  */
/* ------------------------------------------------------------------------- */

#define CDERR_NONE              0x0000u
#define CDERR_DIALOGFAILURE     0xFFFFu
#define CDERR_GENERALCODES      0x0000u
#define CDERR_STRUCTSIZE        0x0001u
#define CDERR_INITIALIZATION    0x0002u
#define CDERR_NOTEMPLATE        0x0003u
#define CDERR_NOHINSTANCE       0x0004u
#define CDERR_LOADSTRFAILURE    0x0005u
#define CDERR_FINDRESFAILURE    0x0006u
#define CDERR_LOADRESFAILURE    0x0007u
#define CDERR_LOCKRESFAILURE    0x0008u
#define CDERR_MEMALLOCFAILURE   0x0009u
#define CDERR_MEMLOCKFAILURE    0x000Au
#define CDERR_NOHOOK            0x000Bu

#define PDERR_PRINTERCODES      0x1000u
#define PDERR_SETUPFAILURE      0x1001u
#define PDERR_PARSEFAILURE      0x1002u
#define PDERR_RETDEFFAILURE     0x1003u
#define PDERR_LOADDRVFAILURE    0x1004u
#define PDERR_GETDEVMODEFAIL    0x1005u
#define PDERR_INITFAILURE       0x1006u
#define PDERR_NODEVICES         0x1007u
#define PDERR_NODEFAULTPRN      0x1008u
#define PDERR_DNDMMISMATCH      0x1009u
#define PDERR_CREATEICFAILURE   0x100Au
#define PDERR_PRINTERNOTFOUND   0x100Bu
#define PDERR_DEFAULTDIFFERENT  0x100Cu

#define CFERR_CHOOSEFONTCODES   0x2000u
#define CFERR_NOFONTS           0x2001u
#define CFERR_MAXLESSTHANMIN    0x2002u

#define FNERR_FILENAMECODES     0x3000u
#define FNERR_SUBCLASSFAILURE   0x3001u
#define FNERR_INVALIDFILENAME   0x3002u
#define FNERR_BUFFERTOOSMALL    0x3003u

#define FRERR_FINDREPLACECODES  0x4000u
#define FRERR_BUFFERLENGTHZERO  0x4001u

/* ------------------------------------------------------------------------- */
/* Open/Save file dialog flags (OFN_*)                                       */
/* ------------------------------------------------------------------------- */

#define OFN_READONLY            0x00000001u
#define OFN_OVERWRITEPROMPT     0x00000002u
#define OFN_HIDEREADONLY        0x00000004u
#define OFN_NOCHANGEDIR         0x00000008u
#define OFN_SHOWHELP            0x00000010u
#define OFN_NOVALIDATE          0x00000100u
#define OFN_ALLOWMULTISELECT    0x00000200u
#define OFN_EXTENSIONDIFFERENT  0x00000400u
#define OFN_PATHMUSTEXIST       0x00000800u
#define OFN_FILEMUSTEXIST       0x00001000u
#define OFN_CREATEPROMPT        0x00002000u
#define OFN_NOREADONLYRETURN    0x00008000u
#define OFN_EXPLORER            0x00080000u
#define OFN_NODEREFERENCELINKS  0x00100000u
#define OFN_LONGNAMES           0x00200000u
#define OFN_ENABLESIZING        0x00800000u
#define OFN_DONTADDTORECENT     0x02000000u

/* ------------------------------------------------------------------------- */
/* ChooseColor flags (CC_*) and HLS/RGB scale constants                      */
/* ------------------------------------------------------------------------- */

#define CC_RGBINIT              0x00000001u
#define CC_FULLOPEN             0x00000002u
#define CC_PREVENTFULLOPEN      0x00000004u
#define CC_SHOWHELP             0x00000008u
#define CC_ENABLEHOOK           0x00000010u
#define CC_ENABLETEMPLATE       0x00000020u
#define CC_SOLIDCOLOR           0x00000080u
#define CC_ANYCOLOR             0x00000100u

#define HLSMAX                  240
#define RGBMAX                  255
#define UNDEFINED_HUE           160u
#define CD_BASIC_COLOR_COUNT    48u
#define CD_CUSTOM_COLOR_COUNT   16u

/* ------------------------------------------------------------------------- */
/* ChooseFont flags (CF_*), weights (FW_*), and font type flags              */
/* ------------------------------------------------------------------------- */

#define CF_SCREENFONTS          0x00000001u
#define CF_PRINTERFONTS         0x00000002u
#define CF_BOTH                 (CF_SCREENFONTS | CF_PRINTERFONTS)
#define CF_SHOWHELP             0x00000004u
#define CF_INITTOLOGFONTSTRUCT  0x00000040u
#define CF_EFFECTS              0x00000100u
#define CF_APPLY                0x00000200u
#define CF_ANSIONLY             0x00000400u
#define CF_NOVECTORFONTS        0x00000800u
#define CF_NOSIMULATIONS        0x00001000u
#define CF_LIMITSIZE            0x00002000u
#define CF_FIXEDPITCHONLY       0x00004000u
#define CF_WYSIWYG              0x00008000u
#define CF_FORCEFONTEXIST       0x00010000u
#define CF_SCALABLEONLY         0x00020000u
#define CF_TTONLY               0x00040000u
#define CF_NOFACESEL            0x00080000u
#define CF_NOSTYLESEL           0x00100000u
#define CF_NOSIZESEL            0x00200000u
#define CF_SELECTSCRIPT         0x00400000u
#define CF_NOSCRIPTSEL          0x00800000u
#define CF_NOVERTFONTS          0x01000000u

#define SIMULATED_FONTTYPE      0x8000u
#define PRINTER_FONTTYPE        0x4000u
#define SCREEN_FONTTYPE         0x2000u
#define BOLD_FONTTYPE           0x0100u
#define ITALIC_FONTTYPE         0x0200u
#define REGULAR_FONTTYPE        0x0400u

#define FW_DONTCARE             0
#define FW_THIN                 100
#define FW_EXTRALIGHT           200
#define FW_LIGHT                300
#define FW_NORMAL               400
#define FW_MEDIUM               500
#define FW_SEMIBOLD             600
#define FW_BOLD                 700
#define FW_EXTRABOLD            800
#define FW_HEAVY                900

#define FIXED_PITCH             1u
#define VARIABLE_PITCH          2u
#define ANSI_CHARSET            0u
#define DEFAULT_CHARSET         1u
#define SYMBOL_CHARSET          2u
#define OEM_CHARSET             255u

/* ------------------------------------------------------------------------- */
/* PrintDlg flags (PD_*), DEVMODEW fields (DM_*), and DEVNAMES flags         */
/* ------------------------------------------------------------------------- */

#define PD_ALLPAGES                     0x00000000u
#define PD_SELECTION                    0x00000001u
#define PD_PAGENUMS                     0x00000002u
#define PD_NOSELECTION                  0x00000004u
#define PD_NOPAGENUMS                   0x00000008u
#define PD_COLLATE                      0x00000010u
#define PD_PRINTTOFILE                  0x00000020u
#define PD_PRINTSETUP                   0x00000040u
#define PD_NOWARNING                    0x00000080u
#define PD_RETURNDC                     0x00000100u
#define PD_RETURNIC                     0x00000200u
#define PD_RETURNDEFAULT                0x00000400u
#define PD_SHOWHELP                     0x00000800u
#define PD_USEDEVMODECOPIES             0x00040000u
#define PD_USEDEVMODECOPIESANDCOLLATE   0x00040000u
#define PD_DISABLEPRINTTOFILE           0x00080000u
#define PD_HIDEPRINTTOFILE              0x00100000u
#define PD_NONETWORKBUTTON              0x00200000u
#define PD_CURRENTPAGE                  0x00400000u
#define PD_NOCURRENTPAGE                0x00800000u

#define DM_SPECVERSION          0x0401u
#define DM_ORIENTATION          0x00000001u
#define DM_PAPERSIZE            0x00000002u
#define DM_COPIES               0x00000100u
#define DM_COLOR                0x00000800u
#define DM_DUPLEX               0x00001000u
#define DM_COLLATE              0x00008000u

#define DMORIENT_PORTRAIT       1
#define DMORIENT_LANDSCAPE      2
#define DMPAPER_LETTER          1
#define DMPAPER_A4              9
#define DMCOLOR_MONOCHROME      1
#define DMCOLOR_COLOR           2
#define DMDUP_SIMPLEX           1
#define DMDUP_VERTICAL          2
#define DMDUP_HORIZONTAL        3
#define DMCOLLATE_FALSE         0
#define DMCOLLATE_TRUE          1

#define DN_DEFAULTPRN           0x0001u

/* ------------------------------------------------------------------------- */
/* Common dialog outcome and thread-local error context                      */
/* ------------------------------------------------------------------------- */

typedef enum {
    CD_OUTCOME_PENDING = 0,
    CD_OUTCOME_OK      = 1,
    CD_OUTCOME_CANCEL  = 2,
    CD_OUTCOME_ERROR   = 3
} CdDialogOutcome;

typedef struct {
    uint32_t last_error;
} CdContext;

void cd_context_init(CdContext *ctx) {
    ctx->last_error = CDERR_NONE;
}

uint32_t cd_comm_dlg_extended_error(const CdContext *ctx) {
    return ctx->last_error;
}

void cd_set_extended_error(CdContext *ctx, uint32_t err) {
    ctx->last_error = err;
}

/* ------------------------------------------------------------------------- */
/* Small UTF-16 helpers (portable, no platform wchar_t assumptions)          */
/* ------------------------------------------------------------------------- */

static uint16_t cd_ascii_lower_u16(uint16_t ch) {
    if (ch >= (uint16_t)'A' && ch <= (uint16_t)'Z') {
        return (uint16_t)(ch + 32u);
    }
    return ch;
}

static size_t cd_u16_len(const uint16_t *s, size_t max_len) {
    size_t n = 0;
    while (n < max_len && s[n] != 0u) {
        n++;
    }
    return n;
}

static size_t cd_u16_copy(uint16_t *dst, size_t dst_cap, const uint16_t *src, size_t src_len) {
    if (dst_cap == 0) {
        return 0;
    }
    size_t n = src_len < (dst_cap - 1u) ? src_len : (dst_cap - 1u);
    for (size_t i = 0; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

static size_t cd_u16_from_ascii(uint16_t *dst, size_t dst_cap, const char *ascii) {
    if (dst_cap == 0) {
        return 0;
    }
    size_t i = 0;
    while (ascii[i] != '\0' && i + 1u < dst_cap) {
        dst[i] = (uint16_t)(unsigned char)ascii[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static bool cd_u16_eq_ignore_case(const uint16_t *a, size_t a_len,
                                  const uint16_t *b, size_t b_len) {
    if (a_len != b_len) {
        return false;
    }
    for (size_t i = 0; i < a_len; i++) {
        if (cd_ascii_lower_u16(a[i]) != cd_ascii_lower_u16(b[i])) {
            return false;
        }
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* Exact Win32 MulDiv (kernel32!MulDiv semantics)                            */
/* ------------------------------------------------------------------------- */

int32_t cd_mul_div(int32_t number, int32_t numerator, int32_t denominator) {
    if (denominator == 0) {
        return -1;
    }
    int64_t prod = (int64_t)number * (int64_t)numerator;
    int64_t den = (int64_t)denominator;
    bool neg = (prod < 0) != (den < 0);
    uint64_t abs_prod = (prod < 0) ? (uint64_t)(-(prod + 1)) + 1u : (uint64_t)prod;
    uint64_t abs_den = (den < 0) ? (uint64_t)(-(den + 1)) + 1u : (uint64_t)den;

    /* Round half away from zero: (abs_prod + abs_den / 2) / abs_den. */
    uint64_t half = abs_den / 2u;
    if (abs_prod > UINT64_MAX - half) {
        return -1;
    }
    uint64_t q = (abs_prod + half) / abs_den;

    if (neg) {
        if (q > 0x80000000u) {
            return -1;
        }
        if (q == 0x80000000u) {
            return INT32_MIN;
        }
        return -(int32_t)q;
    }
    if (q > (uint64_t)INT32_MAX) {
        return -1;
    }
    return (int32_t)q;
}

/* ========================================================================= */
/* 1. GetOpenFileNameW / GetSaveFileNameW                                    */
/* ========================================================================= */

typedef struct {
    uint16_t label[128];
    size_t   label_len;
    uint16_t pattern[128];
    size_t   pattern_len;
} OfnFilterEntry;

typedef struct {
    OfnFilterEntry entries[COMDLG32_MAX_FILTERS];
    size_t         count;
} OfnFilterList;

typedef struct {
    uint16_t name[COMDLG32_MAX_PATH];
    size_t   name_len;
    bool     is_dir;
    bool     is_readonly;
} OfnDirEntry;

typedef struct {
    uint32_t l_struct_size;
    uint32_t hwnd_owner;
    uint32_t flags;
    uint32_t n_filter_index;       /* 1-based */
    uint16_t n_file_offset;
    uint16_t n_file_extension;
    uint16_t file_buf[COMDLG32_MAX_BUFFER];
    size_t   file_buf_cap;         /* nMaxFile in UTF-16 code units */
    size_t   file_buf_len;
    uint16_t initial_dir[COMDLG32_MAX_PATH];
    size_t   initial_dir_len;
    uint16_t def_ext[32];
    size_t   def_ext_len;
    uint16_t title[128];
    size_t   title_len;
    OfnFilterList filters;
} OpenFileNameW;

typedef struct {
    bool            is_save;
    CdDialogOutcome outcome;
    uint32_t        error_code;
    OpenFileNameW   ofn;
    uint16_t        current_dir[COMDLG32_MAX_PATH];
    size_t          current_dir_len;
    uint16_t        edit_text[COMDLG32_MAX_PATH];
    size_t          edit_text_len;
    bool            readonly_checked;
    bool            overwrite_confirmed;
    OfnDirEntry     dir_entries[COMDLG32_MAX_FILES];
    size_t          dir_entry_count;
    size_t          selected_indices[COMDLG32_MAX_FILES];
    size_t          selected_count;
} OfnDialogState;

/*
 * Parse a Win32 double-NUL-terminated filter string:
 * "Text Files (*.txt)\0*.txt\0All Files (*.*)\0*.*\0\0"
 */
size_t ofn_parse_filter_string(const uint16_t *filter_buf, size_t buf_len, OfnFilterList *out) {
    out->count = 0;
    if (filter_buf == NULL || buf_len == 0) {
        return 0;
    }
    size_t pos = 0;
    while (pos < buf_len && out->count < COMDLG32_MAX_FILTERS) {
        if (filter_buf[pos] == 0u) {
            break;
        }
        size_t label_start = pos;
        while (pos < buf_len && filter_buf[pos] != 0u) {
            pos++;
        }
        size_t label_len = pos - label_start;
        if (pos >= buf_len) {
            break;
        }
        pos++; /* skip NUL after label */

        if (pos >= buf_len || filter_buf[pos] == 0u) {
            break; /* missing pattern string terminates list */
        }
        size_t pat_start = pos;
        while (pos < buf_len && filter_buf[pos] != 0u) {
            pos++;
        }
        size_t pat_len = pos - pat_start;
        if (pos < buf_len) {
            pos++; /* skip NUL after pattern */
        }

        OfnFilterEntry *e = &out->entries[out->count];
        e->label_len = cd_u16_copy(e->label, sizeof(e->label) / sizeof(e->label[0]),
                                   &filter_buf[label_start], label_len);
        e->pattern_len = cd_u16_copy(e->pattern, sizeof(e->pattern) / sizeof(e->pattern[0]),
                                     &filter_buf[pat_start], pat_len);
        out->count++;
    }
    return out->count;
}

/*
 * Match a single Win32 wildcard pattern against a filename (case-insensitive).
 * Handles Win32 GetOpenFileNameW conventions:
 *  - '*' matches zero or more characters
 *  - '?' matches any single character (except a dot only when not at end; in
 *    NT file dialog matching, '?' matches any single char or trailing dot-end)
 *  - "*.*" matches every filename, including files with no extension (exact
 *    Win32 DOS/NT common dialog rule)
 */
bool ofn_match_single_pattern(const uint16_t *pat, size_t pat_len,
                              const uint16_t *name, size_t name_len) {
    /* Trim leading and trailing spaces from pattern token. */
    while (pat_len > 0 && pat[0] == (uint16_t)' ') {
        pat++;
        pat_len--;
    }
    while (pat_len > 0 && pat[pat_len - 1u] == (uint16_t)' ') {
        pat_len--;
    }
    if (pat_len == 0) {
        return false;
    }

    /* Win32 rule: "*.*" or "*" matches any non-empty filename. */
    if ((pat_len == 1u && pat[0] == (uint16_t)'*') ||
        (pat_len == 3u && pat[0] == (uint16_t)'*' &&
         pat[1] == (uint16_t)'.' && pat[2] == (uint16_t)'*')) {
        return name_len > 0;
    }

    /* Win32 rule: "foo." matches "foo" with no extension. */
    bool require_no_ext = false;
    if (pat_len > 1u && pat[pat_len - 1u] == (uint16_t)'.') {
        bool has_dot_in_name = false;
        for (size_t i = 0; i < name_len; i++) {
            if (name[i] == (uint16_t)'.') {
                has_dot_in_name = true;
                break;
            }
        }
        if (!has_dot_in_name) {
            pat_len--;
            require_no_ext = true;
        }
    }
    (void)require_no_ext;

    /* Iterative backtracking wildcard matcher (O(N*M) worst-case, no recursion). */
    size_t pi = 0;
    size_t ni = 0;
    size_t star_pi = (size_t)-1;
    size_t star_ni = 0;

    while (ni < name_len) {
        if (pi < pat_len && pat[pi] == (uint16_t)'*') {
            star_pi = pi;
            star_ni = ni;
            pi++;
        } else if (pi < pat_len &&
                   (pat[pi] == (uint16_t)'?' ||
                    cd_ascii_lower_u16(pat[pi]) == cd_ascii_lower_u16(name[ni]))) {
            pi++;
            ni++;
        } else if (star_pi != (size_t)-1) {
            pi = star_pi + 1u;
            star_ni++;
            ni = star_ni;
        } else {
            return false;
        }
    }

    while (pi < pat_len && pat[pi] == (uint16_t)'*') {
        pi++;
    }
    return pi == pat_len;
}

/*
 * Match a filename against a semicolon-separated Win32 filter pattern string
 * such as "*.c;*.h;*.cpp".
 */
bool ofn_match_filter_pattern(const uint16_t *pattern_list, size_t pattern_len,
                              const uint16_t *filename, size_t filename_len) {
    if (pattern_len == 0) {
        return true;
    }
    size_t start = 0;
    while (start <= pattern_len) {
        size_t end = start;
        while (end < pattern_len && pattern_list[end] != (uint16_t)';') {
            end++;
        }
        if (end > start) {
            if (ofn_match_single_pattern(&pattern_list[start], end - start,
                                         filename, filename_len)) {
                return true;
            }
        }
        if (end >= pattern_len) {
            break;
        }
        start = end + 1u;
    }
    return false;
}

/*
 * Compute Win32 OPENFILENAMEW.nFileOffset and nFileExtension for a single path.
 * - nFileOffset: 0-based index of the first char after the last '\\' or '/', or 0.
 * - nFileExtension: 0-based index of the first char after the last '.' in the
 *   filename component, or 0 if there is no extension or a trailing dot.
 */
void ofn_compute_path_offsets(const uint16_t *path, size_t path_len,
                              uint16_t *out_file_offset, uint16_t *out_file_ext) {
    size_t file_off = 0;
    for (size_t i = 0; i < path_len; i++) {
        if (path[i] == (uint16_t)'\\' || path[i] == (uint16_t)'/') {
            file_off = i + 1u;
        }
    }

    size_t ext_off = 0;
    for (size_t i = path_len; i > file_off; i--) {
        if (path[i - 1u] == (uint16_t)'.') {
            if (i < path_len) {
                ext_off = i;
            }
            break;
        }
    }

    *out_file_offset = (uint16_t)file_off;
    *out_file_ext = (uint16_t)ext_off;
}

/*
 * Extract the first concrete extension (without leading dot or wildcards)
 * from a filter pattern such as "*.txt;*.log" -> "txt".
 */
size_t ofn_extract_filter_ext(const uint16_t *pattern, size_t pattern_len,
                              uint16_t *out_ext, size_t out_cap) {
    size_t start = 0;
    while (start < pattern_len) {
        size_t end = start;
        while (end < pattern_len && pattern[end] != (uint16_t)';') {
            end++;
        }
        /* Find last dot inside token. */
        size_t dot = end;
        for (size_t i = end; i > start; i--) {
            if (pattern[i - 1u] == (uint16_t)'.') {
                dot = i - 1u;
                break;
            }
        }
        if (dot + 1u < end) {
            bool concrete = true;
            for (size_t i = dot + 1u; i < end; i++) {
                if (pattern[i] == (uint16_t)'*' || pattern[i] == (uint16_t)'?' ||
                    pattern[i] == (uint16_t)' ') {
                    concrete = false;
                    break;
                }
            }
            if (concrete) {
                return cd_u16_copy(out_ext, out_cap, &pattern[dot + 1u], end - (dot + 1u));
            }
        }
        if (end >= pattern_len) {
            break;
        }
        start = end + 1u;
    }
    if (out_cap > 0) {
        out_ext[0] = 0u;
    }
    return 0;
}

/*
 * Apply Win32 default extension rules to `path`:
 *  - If path has no extension and does not end with '.', append '.' + ext.
 *  - If path ends with '.', strip the trailing '.' without appending.
 *  - Update OFN_EXTENSIONDIFFERENT when def_ext is non-empty and differs from
 *    the final extension (case-insensitive).
 */
size_t ofn_apply_default_extension(uint16_t *path, size_t path_len, size_t path_cap,
                                   const uint16_t *def_ext, size_t def_ext_len,
                                   const uint16_t *filter_pat, size_t filter_pat_len,
                                   uint32_t *flags) {
    uint16_t file_off = 0;
    uint16_t ext_off = 0;
    ofn_compute_path_offsets(path, path_len, &file_off, &ext_off);

    /* Strip leading dot from def_ext if caller supplied ".txt". */
    if (def_ext_len > 0 && def_ext[0] == (uint16_t)'.') {
        def_ext++;
        def_ext_len--;
    }

    if (ext_off == 0) {
        if (path_len > file_off && path[path_len - 1u] == (uint16_t)'.') {
            /* Trailing dot suppresses automatic extension appending. */
            path_len--;
            path[path_len] = 0u;
        } else {
            uint16_t chosen_ext[32];
            size_t chosen_len = 0;
            if (def_ext_len > 0) {
                chosen_len = cd_u16_copy(chosen_ext, 32u, def_ext, def_ext_len);
            } else if (filter_pat != NULL && filter_pat_len > 0) {
                chosen_len = ofn_extract_filter_ext(filter_pat, filter_pat_len, chosen_ext, 32u);
            }
            if (chosen_len > 0 && path_len + 1u + chosen_len < path_cap) {
                path[path_len++] = (uint16_t)'.';
                for (size_t i = 0; i < chosen_len; i++) {
                    path[path_len++] = chosen_ext[i];
                }
                path[path_len] = 0u;
            }
        }
    }

    ofn_compute_path_offsets(path, path_len, &file_off, &ext_off);
    if (def_ext_len > 0) {
        bool same = false;
        if (ext_off > 0) {
            same = cd_u16_eq_ignore_case(&path[ext_off], path_len - (size_t)ext_off,
                                         def_ext, def_ext_len);
        }
        if (same) {
            *flags &= ~OFN_EXTENSIONDIFFERENT;
        } else {
            *flags |= OFN_EXTENSIONDIFFERENT;
        }
    }
    return path_len;
}

/*
 * Check if a filename contains characters forbidden in Win32 paths.
 */
bool ofn_is_valid_filename(const uint16_t *name, size_t len) {
    if (len == 0) {
        return false;
    }
    for (size_t i = 0; i < len; i++) {
        uint16_t c = name[i];
        if (c < 0x20u || c == (uint16_t)'<' || c == (uint16_t)'>' ||
            c == (uint16_t)'"' || c == (uint16_t)'|' ||
            c == (uint16_t)'?' || c == (uint16_t)'*') {
            return false;
        }
    }
    return true;
}

/*
 * Join dir and file into out_buf (UTF-16). Returns length without NUL.
 */
static size_t ofn_join_path(uint16_t *out_buf, size_t out_cap,
                            const uint16_t *dir, size_t dir_len,
                            const uint16_t *file, size_t file_len) {
    /* If file is already absolute (e.g. "C:\..." or "\\server\..."), copy it directly. */
    bool is_abs = (file_len >= 2u && file[1] == (uint16_t)':') ||
                  (file_len >= 2u && file[0] == (uint16_t)'\\' && file[1] == (uint16_t)'\\') ||
                  (file_len >= 1u && (file[0] == (uint16_t)'\\' || file[0] == (uint16_t)'/'));
    if (is_abs || dir_len == 0) {
        return cd_u16_copy(out_buf, out_cap, file, file_len);
    }

    size_t pos = cd_u16_copy(out_buf, out_cap, dir, dir_len);
    bool has_sep = (pos > 0 && (out_buf[pos - 1u] == (uint16_t)'\\' ||
                                out_buf[pos - 1u] == (uint16_t)'/'));
    if (!has_sep && pos + 1u < out_cap) {
        out_buf[pos++] = (uint16_t)'\\';
    }
    for (size_t i = 0; i < file_len && pos + 1u < out_cap; i++) {
        out_buf[pos++] = file[i];
    }
    if (out_cap > 0) {
        out_buf[pos] = 0u;
    }
    return pos;
}

void ofn_state_init(OfnDialogState *st, const OpenFileNameW *ofn, bool is_save) {
    memset(st, 0, sizeof(*st));
    st->is_save = is_save;
    st->outcome = CD_OUTCOME_PENDING;
    st->error_code = CDERR_NONE;
    st->ofn = *ofn;

    if (st->ofn.file_buf_cap == 0 || st->ofn.file_buf_cap > COMDLG32_MAX_BUFFER) {
        st->ofn.file_buf_cap = COMDLG32_MAX_BUFFER;
    }
    if (st->ofn.filters.count > 0) {
        if (st->ofn.n_filter_index == 0 || st->ofn.n_filter_index > st->ofn.filters.count) {
            st->ofn.n_filter_index = 1u;
        }
    }
    if (st->ofn.initial_dir_len > 0) {
        st->current_dir_len = cd_u16_copy(st->current_dir, COMDLG32_MAX_PATH,
                                          st->ofn.initial_dir, st->ofn.initial_dir_len);
    }
    if (st->ofn.file_buf_len > 0) {
        st->edit_text_len = cd_u16_copy(st->edit_text, COMDLG32_MAX_PATH,
                                        st->ofn.file_buf, st->ofn.file_buf_len);
    }
    st->readonly_checked = (st->ofn.flags & OFN_READONLY) != 0u;
}

bool ofn_entry_matches_active_filter(const OfnDialogState *st, const OfnDirEntry *entry) {
    if (entry->is_dir) {
        return true;
    }
    if (st->ofn.filters.count == 0) {
        return true;
    }
    size_t idx = (st->ofn.n_filter_index > 0 && st->ofn.n_filter_index <= st->ofn.filters.count)
                 ? (size_t)(st->ofn.n_filter_index - 1u)
                 : 0u;
    const OfnFilterEntry *f = &st->ofn.filters.entries[idx];
    return ofn_match_filter_pattern(f->pattern, f->pattern_len, entry->name, entry->name_len);
}

static bool ofn_find_file_in_dir(const OfnDialogState *st, const uint16_t *name, size_t len,
                                 bool *out_readonly) {
    for (size_t i = 0; i < st->dir_entry_count; i++) {
        if (!st->dir_entries[i].is_dir &&
            cd_u16_eq_ignore_case(st->dir_entries[i].name, st->dir_entries[i].name_len,
                                  name, len)) {
            if (out_readonly != NULL) {
                *out_readonly = st->dir_entries[i].is_readonly;
            }
            return true;
        }
    }
    return false;
}

/*
 * Commit Open/Save dialog selection (IDOK).
 * Handles single-file and Explorer multi-select double-NUL encoding, default
 * extension appending, OFN_FILEMUSTEXIST, OFN_OVERWRITEPROMPT, and
 * FNERR_BUFFERTOOSMALL.
 */
bool ofn_commit_ok(OfnDialogState *st, CdContext *ctx) {
    const uint16_t *active_pat = NULL;
    size_t active_pat_len = 0;
    if (st->ofn.filters.count > 0 && st->ofn.n_filter_index >= 1u &&
        st->ofn.n_filter_index <= st->ofn.filters.count) {
        const OfnFilterEntry *f = &st->ofn.filters.entries[st->ofn.n_filter_index - 1u];
        active_pat = f->pattern;
        active_pat_len = f->pattern_len;
    }

    bool multiselect = !st->is_save &&
                       (st->ofn.flags & OFN_ALLOWMULTISELECT) != 0u &&
                       st->selected_count > 1u;

    if (multiselect) {
        /* Explorer multi-select format: dir\0file1\0file2\0\0 */
        size_t needed = st->current_dir_len + 1u;
        for (size_t i = 0; i < st->selected_count; i++) {
            size_t idx = st->selected_indices[i];
            if (idx < st->dir_entry_count) {
                needed += st->dir_entries[idx].name_len + 1u;
            }
        }
        needed += 1u; /* trailing double NUL */

        if (needed > st->ofn.file_buf_cap) {
            /* Win32 writes required size into first 2 bytes of lpstrFile. */
            if (st->ofn.file_buf_cap >= 1u) {
                st->ofn.file_buf[0] = (uint16_t)(needed <= 0xFFFFu ? needed : 0xFFFFu);
            }
            st->outcome = CD_OUTCOME_ERROR;
            st->error_code = FNERR_BUFFERTOOSMALL;
            cd_set_extended_error(ctx, FNERR_BUFFERTOOSMALL);
            return false;
        }

        size_t pos = 0;
        for (size_t i = 0; i < st->current_dir_len; i++) {
            st->ofn.file_buf[pos++] = st->current_dir[i];
        }
        st->ofn.file_buf[pos++] = 0u;
        st->ofn.n_file_offset = (uint16_t)pos;
        st->ofn.n_file_extension = 0u;

        for (size_t i = 0; i < st->selected_count; i++) {
            size_t idx = st->selected_indices[i];
            if (idx < st->dir_entry_count) {
                const OfnDirEntry *e = &st->dir_entries[idx];
                for (size_t j = 0; j < e->name_len; j++) {
                    st->ofn.file_buf[pos++] = e->name[j];
                }
                st->ofn.file_buf[pos++] = 0u;
            }
        }
        st->ofn.file_buf[pos++] = 0u;
        st->ofn.file_buf_len = pos;
        if (st->readonly_checked) {
            st->ofn.flags |= OFN_READONLY;
        } else {
            st->ofn.flags &= ~OFN_READONLY;
        }
        st->outcome = CD_OUTCOME_OK;
        cd_set_extended_error(ctx, CDERR_NONE);
        return true;
    }

    if (!ofn_is_valid_filename(st->edit_text, st->edit_text_len)) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = FNERR_INVALIDFILENAME;
        cd_set_extended_error(ctx, FNERR_INVALIDFILENAME);
        return false;
    }

    uint16_t full[COMDLG32_MAX_PATH];
    size_t full_len = ofn_join_path(full, COMDLG32_MAX_PATH,
                                    st->current_dir, st->current_dir_len,
                                    st->edit_text, st->edit_text_len);

    full_len = ofn_apply_default_extension(full, full_len, COMDLG32_MAX_PATH,
                                           st->ofn.def_ext, st->ofn.def_ext_len,
                                           active_pat, active_pat_len,
                                           &st->ofn.flags);

    uint16_t file_off = 0;
    uint16_t ext_off = 0;
    ofn_compute_path_offsets(full, full_len, &file_off, &ext_off);

    bool is_ro = false;
    bool exists = ofn_find_file_in_dir(st, &full[file_off], full_len - (size_t)file_off, &is_ro);

    if (!st->is_save && (st->ofn.flags & OFN_FILEMUSTEXIST) != 0u && !exists) {
        /* Dialog stays open until user picks an existing file. */
        return false;
    }
    if (st->is_save && (st->ofn.flags & OFN_NOREADONLYRETURN) != 0u && exists && is_ro) {
        return false;
    }
    if (st->is_save && (st->ofn.flags & OFN_OVERWRITEPROMPT) != 0u && exists &&
        !st->overwrite_confirmed) {
        return false;
    }

    if (full_len + 1u > st->ofn.file_buf_cap) {
        if (st->ofn.file_buf_cap >= 1u) {
            st->ofn.file_buf[0] = (uint16_t)(full_len + 1u);
        }
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = FNERR_BUFFERTOOSMALL;
        cd_set_extended_error(ctx, FNERR_BUFFERTOOSMALL);
        return false;
    }

    st->ofn.file_buf_len = cd_u16_copy(st->ofn.file_buf, st->ofn.file_buf_cap, full, full_len);
    st->ofn.n_file_offset = file_off;
    st->ofn.n_file_extension = ext_off;
    if (st->readonly_checked) {
        st->ofn.flags |= OFN_READONLY;
    } else {
        st->ofn.flags &= ~OFN_READONLY;
    }

    st->outcome = CD_OUTCOME_OK;
    cd_set_extended_error(ctx, CDERR_NONE);
    return true;
}

bool ofn_dlg_proc(OfnDialogState *st, CdContext *ctx,
                  uint32_t msg, uint32_t wparam, uint32_t lparam) {
    switch (msg) {
        case WM_INITDIALOG:
            st->outcome = CD_OUTCOME_PENDING;
            return true;

        case WM_COMMAND: {
            uint32_t ctrl_id = wparam & 0xFFFFu;
            uint32_t notify = (wparam >> 16) & 0xFFFFu;
            if (ctrl_id == ID_OK) {
                return ofn_commit_ok(st, ctx);
            }
            if (ctrl_id == ID_CANCEL) {
                st->outcome = CD_OUTCOME_CANCEL;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_CMB1 && notify == CBN_SELCHANGE) {
                uint32_t new_idx = lparam + 1u;
                if (new_idx >= 1u && new_idx <= st->ofn.filters.count) {
                    st->ofn.n_filter_index = new_idx;
                    return true;
                }
            }
            if (ctrl_id == ID_CHX1 && notify == BN_CLICKED) {
                st->readonly_checked = !st->readonly_checked;
                return true;
            }
            return false;
        }

        case WM_CLOSE:
            st->outcome = CD_OUTCOME_CANCEL;
            cd_set_extended_error(ctx, CDERR_NONE);
            return true;

        default:
            return false;
    }
}

/* ========================================================================= */
/* 2. ChooseColorW: Authentic 240-scale HLS <-> RGB math and dialog          */
/* ========================================================================= */

static inline uint32_t cd_make_rgb(uint8_t r, uint8_t g, uint8_t b) {
    return (uint32_t)r | ((uint32_t)g << 8) | ((uint32_t)b << 16);
}

static inline uint8_t cd_get_r(uint32_t rgb) {
    return (uint8_t)(rgb & 0xFFu);
}

static inline uint8_t cd_get_g(uint32_t rgb) {
    return (uint8_t)((rgb >> 8) & 0xFFu);
}

static inline uint8_t cd_get_b(uint32_t rgb) {
    return (uint8_t)((rgb >> 16) & 0xFFu);
}

/*
 * Authentic Windows XP comdlg32.dll 48 basic colors (6 rows x 8 columns),
 * stored as Win32 COLORREF (0x00BBGGRR).
 */
static const uint32_t CD_BASIC_COLORS[CD_BASIC_COLOR_COUNT] = {
    /* Row 0 */
    0x008080FFu, 0x0080FFFFu, 0x0080FF80u, 0x0080FF00u,
    0x00FFFF80u, 0x00FF8000u, 0x00C080FFu, 0x00FF80FFu,
    /* Row 1 */
    0x000000FFu, 0x0000FFFFu, 0x0000FF80u, 0x0040FF00u,
    0x00FFFF00u, 0x00C08000u, 0x00C08080u, 0x00FF00FFu,
    /* Row 2 */
    0x00404080u, 0x004080FFu, 0x0000FF00u, 0x00808000u,
    0x00804000u, 0x00FF8080u, 0x00400080u, 0x008000FFu,
    /* Row 3 */
    0x00000080u, 0x000080FFu, 0x00008000u, 0x00408000u,
    0x00FF0000u, 0x00A00000u, 0x00800080u, 0x00FF0080u,
    /* Row 4 */
    0x00000040u, 0x00004080u, 0x00004000u, 0x00404000u,
    0x00800000u, 0x00400000u, 0x00400040u, 0x00800040u,
    /* Row 5 */
    0x00000000u, 0x00008080u, 0x00408080u, 0x00808080u,
    0x00808040u, 0x00C0C0C0u, 0x00400040u, 0x00FFFFFFu
};

/*
 * Authentic Windows comdlg32.dll RGBtoHLS (KB29240).
 * Input: COLORREF (0x00BBGGRR).
 * Output: H in 0..239 (or UNDEFINED_HUE = 160 when achromatic), L in 0..240,
 * S in 0..240.
 */
void cd_rgb_to_hls(uint32_t colorref, uint16_t *out_h, uint16_t *out_l, uint16_t *out_s) {
    int32_t r = (int32_t)cd_get_r(colorref);
    int32_t g = (int32_t)cd_get_g(colorref);
    int32_t b = (int32_t)cd_get_b(colorref);

    int32_t c_max = r;
    if (g > c_max) {
        c_max = g;
    }
    if (b > c_max) {
        c_max = b;
    }

    int32_t c_min = r;
    if (g < c_min) {
        c_min = g;
    }
    if (b < c_min) {
        c_min = b;
    }

    int32_t lum = (((c_max + c_min) * HLSMAX) + RGBMAX) / (2 * RGBMAX);
    int32_t sat;
    int32_t hue;

    if (c_max == c_min) {
        sat = 0;
        hue = (int32_t)UNDEFINED_HUE;
    } else {
        int32_t delta = c_max - c_min;
        int32_t sum = c_max + c_min;

        if (lum <= (HLSMAX / 2)) {
            sat = ((delta * HLSMAX) + (sum / 2)) / sum;
        } else {
            int32_t denom = 2 * RGBMAX - sum;
            sat = ((delta * HLSMAX) + (denom / 2)) / denom;
        }

        int32_t r_delta = (((c_max - r) * (HLSMAX / 6)) + (delta / 2)) / delta;
        int32_t g_delta = (((c_max - g) * (HLSMAX / 6)) + (delta / 2)) / delta;
        int32_t b_delta = (((c_max - b) * (HLSMAX / 6)) + (delta / 2)) / delta;

        if (r == c_max) {
            hue = b_delta - g_delta;
        } else if (g == c_max) {
            hue = (HLSMAX / 3) + r_delta - b_delta;
        } else {
            hue = ((2 * HLSMAX) / 3) + g_delta - r_delta;
        }

        if (hue < 0) {
            hue += HLSMAX;
        }
        if (hue >= HLSMAX) {
            hue -= HLSMAX;
        }
    }

    if (lum < 0) {
        lum = 0;
    } else if (lum > HLSMAX) {
        lum = HLSMAX;
    }
    if (sat < 0) {
        sat = 0;
    } else if (sat > HLSMAX) {
        sat = HLSMAX;
    }

    *out_h = (uint16_t)hue;
    *out_l = (uint16_t)lum;
    *out_s = (uint16_t)sat;
}

static int32_t cd_hue_to_rgb(int32_t n1, int32_t n2, int32_t hue) {
    if (hue < 0) {
        hue += HLSMAX;
    }
    if (hue > HLSMAX) {
        hue -= HLSMAX;
    }

    if (hue < (HLSMAX / 6)) {
        return n1 + (((n2 - n1) * hue + (HLSMAX / 12)) / (HLSMAX / 6));
    }
    if (hue < (HLSMAX / 2)) {
        return n2;
    }
    if (hue < ((HLSMAX * 2) / 3)) {
        return n1 + (((n2 - n1) * (((HLSMAX * 2) / 3) - hue) + (HLSMAX / 12)) / (HLSMAX / 6));
    }
    return n1;
}

/*
 * Authentic Windows comdlg32.dll HLStoRGB (KB29240).
 * Input: H in 0..239, L in 0..240, S in 0..240.
 * Output: Win32 COLORREF (0x00BBGGRR).
 */
uint32_t cd_hls_to_rgb(uint16_t hue_in, uint16_t lum_in, uint16_t sat_in) {
    int32_t hue = (int32_t)(hue_in % (uint16_t)HLSMAX);
    int32_t lum = (int32_t)(lum_in > (uint16_t)HLSMAX ? (uint16_t)HLSMAX : lum_in);
    int32_t sat = (int32_t)(sat_in > (uint16_t)HLSMAX ? (uint16_t)HLSMAX : sat_in);

    int32_t r;
    int32_t g;
    int32_t b;

    if (sat == 0) {
        r = (lum * RGBMAX) / HLSMAX;
        g = r;
        b = r;
    } else {
        int32_t magic2;
        if (lum <= (HLSMAX / 2)) {
            magic2 = (lum * (HLSMAX + sat) + (HLSMAX / 2)) / HLSMAX;
        } else {
            magic2 = lum + sat - ((lum * sat) + (HLSMAX / 2)) / HLSMAX;
        }
        int32_t magic1 = 2 * lum - magic2;

        r = (cd_hue_to_rgb(magic1, magic2, hue + (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
        g = (cd_hue_to_rgb(magic1, magic2, hue) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
        b = (cd_hue_to_rgb(magic1, magic2, hue - (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
    }

    if (r < 0) r = 0; else if (r > RGBMAX) r = RGBMAX;
    if (g < 0) g = 0; else if (g > RGBMAX) g = RGBMAX;
    if (b < 0) b = 0; else if (b > RGBMAX) b = RGBMAX;

    return cd_make_rgb((uint8_t)r, (uint8_t)g, (uint8_t)b);
}

typedef struct {
    uint32_t l_struct_size;
    uint32_t hwnd_owner;
    uint32_t rgb_result;
    uint32_t cust_colors[CD_CUSTOM_COLOR_COUNT];
    uint32_t flags;
} ChooseColorW;

typedef struct {
    CdDialogOutcome outcome;
    uint32_t        error_code;
    ChooseColorW    cc;
    bool            full_open;
    uint16_t        hue;
    uint16_t        lum;
    uint16_t        sat;
    uint8_t         red;
    uint8_t         green;
    uint8_t         blue;
    size_t          selected_basic;
    size_t          selected_custom;
    bool            using_custom_slot;
} ChooseColorState;

static void cc_sync_from_rgb(ChooseColorState *st, uint32_t rgb) {
    st->cc.rgb_result = rgb & 0x00FFFFFFu;
    st->red = cd_get_r(st->cc.rgb_result);
    st->green = cd_get_g(st->cc.rgb_result);
    st->blue = cd_get_b(st->cc.rgb_result);
    cd_rgb_to_hls(st->cc.rgb_result, &st->hue, &st->lum, &st->sat);
}

static void cc_sync_from_hls(ChooseColorState *st, uint16_t h, uint16_t l, uint16_t s) {
    st->hue = (uint16_t)(h % (uint16_t)HLSMAX);
    st->lum = l > (uint16_t)HLSMAX ? (uint16_t)HLSMAX : l;
    st->sat = s > (uint16_t)HLSMAX ? (uint16_t)HLSMAX : s;
    st->cc.rgb_result = cd_hls_to_rgb(st->hue, st->lum, st->sat);
    st->red = cd_get_r(st->cc.rgb_result);
    st->green = cd_get_g(st->cc.rgb_result);
    st->blue = cd_get_b(st->cc.rgb_result);
}

bool cc_state_init(ChooseColorState *st, const ChooseColorW *cc, CdContext *ctx) {
    memset(st, 0, sizeof(*st));
    if (cc->l_struct_size == 0) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CDERR_STRUCTSIZE;
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return false;
    }
    st->outcome = CD_OUTCOME_PENDING;
    st->error_code = CDERR_NONE;
    st->cc = *cc;

    bool prevent_full = (st->cc.flags & CC_PREVENTFULLOPEN) != 0u;
    st->full_open = !prevent_full && ((st->cc.flags & CC_FULLOPEN) != 0u);

    uint32_t initial_rgb = ((st->cc.flags & CC_RGBINIT) != 0u) ? st->cc.rgb_result : 0x00000000u;
    cc_sync_from_rgb(st, initial_rgb);
    cd_set_extended_error(ctx, CDERR_NONE);
    return true;
}

bool cc_dlg_proc(ChooseColorState *st, CdContext *ctx,
                 uint32_t msg, uint32_t wparam, uint32_t lparam) {
    switch (msg) {
        case WM_INITDIALOG:
            st->outcome = CD_OUTCOME_PENDING;
            return true;

        case WM_COMMAND: {
            uint32_t ctrl_id = wparam & 0xFFFFu;
            uint32_t notify = (wparam >> 16) & 0xFFFFu;

            if (ctrl_id == ID_OK) {
                st->outcome = CD_OUTCOME_OK;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_CANCEL) {
                st->outcome = CD_OUTCOME_CANCEL;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_COLOR_MIX && notify == BN_CLICKED) {
                if ((st->cc.flags & CC_PREVENTFULLOPEN) == 0u) {
                    st->full_open = true;
                }
                return true;
            }
            if (ctrl_id == ID_COLOR_ADD && notify == BN_CLICKED) {
                st->cc.cust_colors[st->selected_custom] = st->cc.rgb_result;
                st->selected_custom = (st->selected_custom + 1u) % CD_CUSTOM_COLOR_COUNT;
                return true;
            }
            if (ctrl_id == ID_COLOR_BOX1) {
                if (lparam < CD_BASIC_COLOR_COUNT) {
                    st->selected_basic = (size_t)lparam;
                    st->using_custom_slot = false;
                    cc_sync_from_rgb(st, CD_BASIC_COLORS[lparam]);
                    return true;
                }
            }
            if (ctrl_id == ID_COLOR_CUSTOM1) {
                if (lparam < CD_CUSTOM_COLOR_COUNT) {
                    st->selected_custom = (size_t)lparam;
                    st->using_custom_slot = true;
                    cc_sync_from_rgb(st, st->cc.cust_colors[lparam]);
                    return true;
                }
            }
            if (ctrl_id == ID_COLOR_RED && notify == EN_CHANGE) {
                uint8_t v = (uint8_t)(lparam > 255u ? 255u : lparam);
                cc_sync_from_rgb(st, cd_make_rgb(v, st->green, st->blue));
                return true;
            }
            if (ctrl_id == ID_COLOR_GREEN && notify == EN_CHANGE) {
                uint8_t v = (uint8_t)(lparam > 255u ? 255u : lparam);
                cc_sync_from_rgb(st, cd_make_rgb(st->red, v, st->blue));
                return true;
            }
            if (ctrl_id == ID_COLOR_BLUE && notify == EN_CHANGE) {
                uint8_t v = (uint8_t)(lparam > 255u ? 255u : lparam);
                cc_sync_from_rgb(st, cd_make_rgb(st->red, st->green, v));
                return true;
            }
            if (ctrl_id == ID_COLOR_HUE && notify == EN_CHANGE) {
                uint16_t v = (uint16_t)(lparam >= (uint32_t)HLSMAX ? (uint32_t)(HLSMAX - 1) : lparam);
                cc_sync_from_hls(st, v, st->lum, st->sat);
                return true;
            }
            if (ctrl_id == ID_COLOR_SAT && notify == EN_CHANGE) {
                uint16_t v = (uint16_t)(lparam > (uint32_t)HLSMAX ? (uint32_t)HLSMAX : lparam);
                cc_sync_from_hls(st, st->hue, st->lum, v);
                return true;
            }
            if (ctrl_id == ID_COLOR_LUM && notify == EN_CHANGE) {
                uint16_t v = (uint16_t)(lparam > (uint32_t)HLSMAX ? (uint32_t)HLSMAX : lparam);
                cc_sync_from_hls(st, st->hue, v, st->sat);
                return true;
            }
            return false;
        }

        case WM_CLOSE:
            st->outcome = CD_OUTCOME_CANCEL;
            cd_set_extended_error(ctx, CDERR_NONE);
            return true;

        default:
            return false;
    }
}

/* ========================================================================= */
/* 3. ChooseFontW: Point-to-height MulDiv, LOGFONTW, and dialog state        */
/* ========================================================================= */

typedef struct {
    int32_t  lf_height;
    int32_t  lf_width;
    int32_t  lf_escapement;
    int32_t  lf_orientation;
    int32_t  lf_weight;
    uint8_t  lf_italic;
    uint8_t  lf_underline;
    uint8_t  lf_strikeout;
    uint8_t  lf_charset;
    uint8_t  lf_out_precision;
    uint8_t  lf_clip_precision;
    uint8_t  lf_quality;
    uint8_t  lf_pitch_and_family;
    uint16_t lf_face_name[COMDLG32_LF_FACESIZE];
    size_t   lf_face_name_len;
} LogFontW;

typedef struct {
    uint16_t face_name[COMDLG32_LF_FACESIZE];
    size_t   face_name_len;
    bool     is_truetype;
    bool     is_fixed_pitch;
    bool     is_printer_font;
    uint8_t  charset;
} CfFontCatalogEntry;

typedef struct {
    uint32_t l_struct_size;
    uint32_t hwnd_owner;
    LogFontW log_font;
    int32_t  i_point_size;   /* in 1/10 of a point (e.g. 120 = 12 pt) */
    uint32_t flags;
    uint32_t rgb_colors;
    uint16_t n_font_type;
    int32_t  n_size_min;     /* in whole points */
    int32_t  n_size_max;     /* in whole points */
    int32_t  dpi_y;          /* LOGPIXELSY, typically 96 */
} ChooseFontW;

typedef struct {
    CdDialogOutcome    outcome;
    uint32_t           error_code;
    ChooseFontW        cf;
    CfFontCatalogEntry catalog[COMDLG32_MAX_FONTS];
    size_t             catalog_count;
    size_t             selected_font;
    uint32_t           selected_style; /* 0=Regular, 1=Italic, 2=Bold, 3=Bold Italic */
    int32_t            point_size_tenths;
} ChooseFontState;

static const int32_t CF_STANDARD_POINT_SIZES[16] = {
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72
};

static const uint32_t CF_EFFECT_COLORS[16] = {
    0x00000000u, /* Black */
    0x00000080u, /* Maroon */
    0x00008000u, /* Green */
    0x00008080u, /* Olive */
    0x00800000u, /* Navy */
    0x00800080u, /* Purple */
    0x00808000u, /* Teal */
    0x00808080u, /* Gray */
    0x00C0C0C0u, /* Silver */
    0x000000FFu, /* Red */
    0x0000FF00u, /* Lime */
    0x0000FFFFu, /* Yellow */
    0x00FF0000u, /* Blue */
    0x00FF00FFu, /* Fuchsia */
    0x00FFFF00u, /* Aqua */
    0x00FFFFFFu  /* White */
};

/*
 * Win32 ChooseFontW point size -> LOGFONTW.lfHeight conversion:
 *   lfHeight = -MulDiv(point_size_tenths, dpi_y, 720)
 */
int32_t cf_point_tenths_to_lf_height(int32_t point_size_tenths, int32_t dpi_y) {
    if (dpi_y <= 0) {
        dpi_y = 96;
    }
    return -cd_mul_div(point_size_tenths, dpi_y, 720);
}

int32_t cf_points_to_lf_height(int32_t points, int32_t dpi_y) {
    if (dpi_y <= 0) {
        dpi_y = 96;
    }
    return -cd_mul_div(points, dpi_y, 72);
}

/*
 * Win32 LOGFONTW.lfHeight -> iPointSize (in tenths of a point):
 *   iPointSize = MulDiv(|lfHeight|, 720, dpi_y)
 */
int32_t cf_lf_height_to_point_tenths(int32_t lf_height, int32_t dpi_y) {
    if (dpi_y <= 0) {
        dpi_y = 96;
    }
    int32_t abs_h = lf_height < 0 ? -lf_height : lf_height;
    return cd_mul_div(abs_h, 720, dpi_y);
}

static uint16_t cf_compute_font_type(const LogFontW *lf, bool is_printer) {
    uint16_t ft = is_printer ? (uint16_t)PRINTER_FONTTYPE : (uint16_t)SCREEN_FONTTYPE;
    bool is_bold = lf->lf_weight >= FW_BOLD;
    bool is_italic = lf->lf_italic != 0u;
    if (is_bold) {
        ft |= (uint16_t)BOLD_FONTTYPE;
    }
    if (is_italic) {
        ft |= (uint16_t)ITALIC_FONTTYPE;
    }
    if (!is_bold && !is_italic) {
        ft |= (uint16_t)REGULAR_FONTTYPE;
    }
    return ft;
}

static uint32_t cf_style_from_logfont(const LogFontW *lf) {
    bool is_bold = lf->lf_weight >= FW_BOLD;
    bool is_italic = lf->lf_italic != 0u;
    if (is_bold && is_italic) return 3u;
    if (is_bold) return 2u;
    if (is_italic) return 1u;
    return 0u;
}

static void cf_apply_style_to_logfont(LogFontW *lf, uint32_t style) {
    switch (style) {
        case 1u:
            lf->lf_weight = FW_NORMAL;
            lf->lf_italic = 1u;
            break;
        case 2u:
            lf->lf_weight = FW_BOLD;
            lf->lf_italic = 0u;
            break;
        case 3u:
            lf->lf_weight = FW_BOLD;
            lf->lf_italic = 1u;
            break;
        default:
            lf->lf_weight = FW_NORMAL;
            lf->lf_italic = 0u;
            break;
    }
}

bool cf_entry_allowed(const ChooseFontW *cf, const CfFontCatalogEntry *entry) {
    if ((cf->flags & CF_FIXEDPITCHONLY) != 0u && !entry->is_fixed_pitch) {
        return false;
    }
    if ((cf->flags & CF_TTONLY) != 0u && !entry->is_truetype) {
        return false;
    }
    bool allow_screen = (cf->flags & CF_SCREENFONTS) != 0u;
    bool allow_printer = (cf->flags & CF_PRINTERFONTS) != 0u;
    if (allow_screen || allow_printer) {
        if (entry->is_printer_font && !allow_printer) {
            return false;
        }
        if (!entry->is_printer_font && !allow_screen) {
            return false;
        }
    }
    return true;
}

bool cf_state_init(ChooseFontState *st, const ChooseFontW *cf,
                   const CfFontCatalogEntry *catalog, size_t catalog_count,
                   CdContext *ctx) {
    memset(st, 0, sizeof(*st));
    if (cf->l_struct_size == 0) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CDERR_STRUCTSIZE;
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return false;
    }
    if ((cf->flags & (CF_SCREENFONTS | CF_PRINTERFONTS)) == 0u) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CFERR_NOFONTS;
        cd_set_extended_error(ctx, CFERR_NOFONTS);
        return false;
    }
    if ((cf->flags & CF_LIMITSIZE) != 0u && cf->n_size_max < cf->n_size_min) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CFERR_MAXLESSTHANMIN;
        cd_set_extended_error(ctx, CFERR_MAXLESSTHANMIN);
        return false;
    }

    st->cf = *cf;
    if (st->cf.dpi_y <= 0) {
        st->cf.dpi_y = 96;
    }

    for (size_t i = 0; i < catalog_count && st->catalog_count < COMDLG32_MAX_FONTS; i++) {
        if (cf_entry_allowed(&st->cf, &catalog[i])) {
            st->catalog[st->catalog_count++] = catalog[i];
        }
    }
    if (st->catalog_count == 0) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CFERR_NOFONTS;
        cd_set_extended_error(ctx, CFERR_NOFONTS);
        return false;
    }

    if ((st->cf.flags & CF_INITTOLOGFONTSTRUCT) != 0u) {
        st->selected_style = cf_style_from_logfont(&st->cf.log_font);
        if (st->cf.log_font.lf_height != 0) {
            st->point_size_tenths = cf_lf_height_to_point_tenths(
                st->cf.log_font.lf_height, st->cf.dpi_y);
        } else {
            st->point_size_tenths = 100; /* 10 pt default */
        }
        /* Match initial face name in filtered catalog. */
        for (size_t i = 0; i < st->catalog_count; i++) {
            if (cd_u16_eq_ignore_case(st->catalog[i].face_name, st->catalog[i].face_name_len,
                                      st->cf.log_font.lf_face_name,
                                      st->cf.log_font.lf_face_name_len)) {
                st->selected_font = i;
                break;
            }
        }
    } else {
        st->selected_font = 0;
        st->selected_style = 0;
        st->point_size_tenths = 100;
        st->cf.log_font.lf_face_name_len = cd_u16_copy(
            st->cf.log_font.lf_face_name, COMDLG32_LF_FACESIZE,
            st->catalog[0].face_name, st->catalog[0].face_name_len);
        cf_apply_style_to_logfont(&st->cf.log_font, 0u);
    }

    if ((st->cf.flags & CF_LIMITSIZE) != 0u) {
        int32_t min_t = st->cf.n_size_min * 10;
        int32_t max_t = st->cf.n_size_max * 10;
        if (st->point_size_tenths < min_t) st->point_size_tenths = min_t;
        if (st->point_size_tenths > max_t) st->point_size_tenths = max_t;
    }

    st->cf.i_point_size = st->point_size_tenths;
    st->cf.log_font.lf_height = cf_point_tenths_to_lf_height(st->point_size_tenths, st->cf.dpi_y);
    st->cf.n_font_type = cf_compute_font_type(&st->cf.log_font,
                                              st->catalog[st->selected_font].is_printer_font);

    st->outcome = CD_OUTCOME_PENDING;
    st->error_code = CDERR_NONE;
    cd_set_extended_error(ctx, CDERR_NONE);
    return true;
}

static void cf_sync_logfont(ChooseFontState *st) {
    const CfFontCatalogEntry *e = &st->catalog[st->selected_font];
    st->cf.log_font.lf_face_name_len = cd_u16_copy(
        st->cf.log_font.lf_face_name, COMDLG32_LF_FACESIZE,
        e->face_name, e->face_name_len);
    st->cf.log_font.lf_charset = e->charset;
    st->cf.log_font.lf_pitch_and_family = e->is_fixed_pitch ? (uint8_t)FIXED_PITCH : (uint8_t)VARIABLE_PITCH;
    cf_apply_style_to_logfont(&st->cf.log_font, st->selected_style);

    if ((st->cf.flags & CF_LIMITSIZE) != 0u) {
        int32_t min_t = st->cf.n_size_min * 10;
        int32_t max_t = st->cf.n_size_max * 10;
        if (st->point_size_tenths < min_t) st->point_size_tenths = min_t;
        if (st->point_size_tenths > max_t) st->point_size_tenths = max_t;
    }

    st->cf.i_point_size = st->point_size_tenths;
    st->cf.log_font.lf_height = cf_point_tenths_to_lf_height(st->point_size_tenths, st->cf.dpi_y);
    st->cf.n_font_type = cf_compute_font_type(&st->cf.log_font, e->is_printer_font);
}

bool cf_dlg_proc(ChooseFontState *st, CdContext *ctx,
                 uint32_t msg, uint32_t wparam, uint32_t lparam) {
    switch (msg) {
        case WM_INITDIALOG:
            st->outcome = CD_OUTCOME_PENDING;
            return true;

        case WM_CHOOSEFONT_SETFLAGS:
            st->cf.flags = lparam;
            return true;

        case WM_COMMAND: {
            uint32_t ctrl_id = wparam & 0xFFFFu;
            uint32_t notify = (wparam >> 16) & 0xFFFFu;

            if (ctrl_id == ID_OK) {
                cf_sync_logfont(st);
                st->outcome = CD_OUTCOME_OK;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_CANCEL) {
                st->outcome = CD_OUTCOME_CANCEL;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_CMB1 && notify == CBN_SELCHANGE) {
                if (lparam < st->catalog_count) {
                    st->selected_font = (size_t)lparam;
                    cf_sync_logfont(st);
                    return true;
                }
            }
            if (ctrl_id == ID_CMB2 && notify == CBN_SELCHANGE) {
                if (lparam <= 3u) {
                    st->selected_style = lparam;
                    cf_sync_logfont(st);
                    return true;
                }
            }
            if (ctrl_id == ID_CMB3 && notify == CBN_SELCHANGE) {
                if (lparam < 16u) {
                    st->point_size_tenths = CF_STANDARD_POINT_SIZES[lparam] * 10;
                    cf_sync_logfont(st);
                    return true;
                }
            }
            if (ctrl_id == ID_CMB4 && notify == CBN_SELCHANGE) {
                if ((st->cf.flags & CF_EFFECTS) != 0u && lparam < 16u) {
                    st->cf.rgb_colors = CF_EFFECT_COLORS[lparam];
                    return true;
                }
            }
            if (ctrl_id == ID_CHX1 && notify == BN_CLICKED) {
                if ((st->cf.flags & CF_EFFECTS) != 0u) {
                    st->cf.log_font.lf_strikeout = st->cf.log_font.lf_strikeout ? 0u : 1u;
                    return true;
                }
            }
            if (ctrl_id == ID_CHX2 && notify == BN_CLICKED) {
                if ((st->cf.flags & CF_EFFECTS) != 0u) {
                    st->cf.log_font.lf_underline = st->cf.log_font.lf_underline ? 0u : 1u;
                    return true;
                }
            }
            return false;
        }

        case WM_CLOSE:
            st->outcome = CD_OUTCOME_CANCEL;
            cd_set_extended_error(ctx, CDERR_NONE);
            return true;

        default:
            return false;
    }
}

/* ========================================================================= */
/* 4. PrintDlgW: PRINTDLGW, DEVMODEW, DEVNAMES, and dialog state machine     */
/* ========================================================================= */

typedef struct {
    uint16_t dm_device_name[COMDLG32_CCHDEVICENAME];
    size_t   dm_device_name_len;
    uint16_t dm_spec_version;
    uint16_t dm_driver_version;
    uint16_t dm_size;
    uint32_t dm_fields;
    int16_t  dm_orientation;
    int16_t  dm_paper_size;
    int16_t  dm_copies;
    int16_t  dm_color;
    int16_t  dm_duplex;
    int16_t  dm_collate;
} DevModeW;

typedef struct {
    uint16_t driver[64];
    size_t   driver_len;
    uint16_t device[COMDLG32_CCHDEVICENAME];
    size_t   device_len;
    uint16_t output[64];
    size_t   output_len;
    uint16_t w_default;
} DevNamesW;

typedef struct {
    uint16_t name[COMDLG32_CCHDEVICENAME];
    size_t   name_len;
    uint16_t driver[64];
    size_t   driver_len;
    uint16_t port[64];
    size_t   port_len;
    bool     is_default;
    bool     supports_color;
    bool     supports_duplex;
    uint16_t max_copies;
} PrintDeviceInfo;

typedef struct {
    uint32_t  l_struct_size;
    uint32_t  hwnd_owner;
    bool      has_devmode;
    DevModeW  devmode;
    bool      has_devnames;
    DevNamesW devnames;
    uint32_t  flags;
    uint16_t  n_from_page;
    uint16_t  n_to_page;
    uint16_t  n_min_page;
    uint16_t  n_max_page;
    uint16_t  n_copies;
    uint32_t  hdc;
} PrintDlgW;

typedef struct {
    CdDialogOutcome outcome;
    uint32_t        error_code;
    PrintDlgW       pd;
    PrintDeviceInfo printers[COMDLG32_MAX_PRINTERS];
    size_t          printer_count;
    size_t          selected_printer;
} PrintDlgState;

static void pd_populate_device(PrintDlgW *pd, const PrintDeviceInfo *dev) {
    memset(&pd->devmode, 0, sizeof(pd->devmode));
    pd->devmode.dm_device_name_len = cd_u16_copy(
        pd->devmode.dm_device_name, COMDLG32_CCHDEVICENAME, dev->name, dev->name_len);
    pd->devmode.dm_spec_version = DM_SPECVERSION;
    pd->devmode.dm_driver_version = 0x0501u;
    pd->devmode.dm_size = (uint16_t)sizeof(DevModeW);
    pd->devmode.dm_fields = DM_ORIENTATION | DM_PAPERSIZE | DM_COPIES | DM_COLLATE;
    pd->devmode.dm_orientation = DMORIENT_PORTRAIT;
    pd->devmode.dm_paper_size = DMPAPER_LETTER;
    pd->devmode.dm_copies = (int16_t)(pd->n_copies > 0 ? pd->n_copies : 1u);
    pd->devmode.dm_color = dev->supports_color ? DMCOLOR_COLOR : DMCOLOR_MONOCHROME;
    pd->devmode.dm_duplex = DMDUP_SIMPLEX;
    pd->devmode.dm_collate = ((pd->flags & PD_COLLATE) != 0u) ? DMCOLLATE_TRUE : DMCOLLATE_FALSE;
    if (dev->supports_color) {
        pd->devmode.dm_fields |= DM_COLOR;
    }
    if (dev->supports_duplex) {
        pd->devmode.dm_fields |= DM_DUPLEX;
    }
    pd->has_devmode = true;

    memset(&pd->devnames, 0, sizeof(pd->devnames));
    pd->devnames.driver_len = cd_u16_copy(pd->devnames.driver, 64u, dev->driver, dev->driver_len);
    pd->devnames.device_len = cd_u16_copy(pd->devnames.device, COMDLG32_CCHDEVICENAME,
                                          dev->name, dev->name_len);
    pd->devnames.output_len = cd_u16_copy(pd->devnames.output, 64u, dev->port, dev->port_len);
    pd->devnames.w_default = dev->is_default ? (uint16_t)DN_DEFAULTPRN : 0u;
    pd->has_devnames = true;
}

bool pd_state_init(PrintDlgState *st, const PrintDlgW *pd,
                   const PrintDeviceInfo *printers, size_t printer_count,
                   CdContext *ctx) {
    memset(st, 0, sizeof(*st));
    if (pd->l_struct_size == 0) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = CDERR_STRUCTSIZE;
        cd_set_extended_error(ctx, CDERR_STRUCTSIZE);
        return false;
    }

    st->pd = *pd;
    if (st->pd.n_copies == 0) {
        st->pd.n_copies = 1u;
    }

    for (size_t i = 0; i < printer_count && st->printer_count < COMDLG32_MAX_PRINTERS; i++) {
        st->printers[st->printer_count++] = printers[i];
    }

    if (st->printer_count == 0) {
        st->outcome = CD_OUTCOME_ERROR;
        st->error_code = PDERR_NODEVICES;
        cd_set_extended_error(ctx, PDERR_NODEVICES);
        return false;
    }

    bool found_default = false;
    size_t default_idx = 0;
    for (size_t i = 0; i < st->printer_count; i++) {
        if (st->printers[i].is_default) {
            default_idx = i;
            found_default = true;
            break;
        }
    }

    /* PD_RETURNDEFAULT fast-path: return default printer without showing UI. */
    if ((st->pd.flags & PD_RETURNDEFAULT) != 0u) {
        if (st->pd.has_devmode || st->pd.has_devnames) {
            st->outcome = CD_OUTCOME_ERROR;
            st->error_code = PDERR_RETDEFFAILURE;
            cd_set_extended_error(ctx, PDERR_RETDEFFAILURE);
            return false;
        }
        if (!found_default) {
            st->outcome = CD_OUTCOME_ERROR;
            st->error_code = PDERR_NODEFAULTPRN;
            cd_set_extended_error(ctx, PDERR_NODEFAULTPRN);
            return false;
        }
        st->selected_printer = default_idx;
        pd_populate_device(&st->pd, &st->printers[default_idx]);
        if ((st->pd.flags & (PD_RETURNDC | PD_RETURNIC)) != 0u) {
            st->pd.hdc = 0x1000u + (uint32_t)default_idx;
        }
        st->outcome = CD_OUTCOME_OK;
        st->error_code = CDERR_NONE;
        cd_set_extended_error(ctx, CDERR_NONE);
        return true;
    }

    st->selected_printer = found_default ? default_idx : 0u;
    if (!st->pd.has_devmode || !st->pd.has_devnames) {
        pd_populate_device(&st->pd, &st->printers[st->selected_printer]);
    }

    if ((st->pd.flags & PD_NOSELECTION) != 0u) {
        st->pd.flags &= ~PD_SELECTION;
    }
    if ((st->pd.flags & PD_NOPAGENUMS) != 0u) {
        st->pd.flags &= ~PD_PAGENUMS;
    }

    st->outcome = CD_OUTCOME_PENDING;
    st->error_code = CDERR_NONE;
    cd_set_extended_error(ctx, CDERR_NONE);
    return true;
}

bool pd_commit_ok(PrintDlgState *st, CdContext *ctx) {
    const PrintDeviceInfo *dev = &st->printers[st->selected_printer];
    uint16_t max_copies = dev->max_copies > 0 ? dev->max_copies : 9999u;

    if (st->pd.n_copies < 1u || st->pd.n_copies > max_copies) {
        return false;
    }

    if ((st->pd.flags & PD_PAGENUMS) != 0u) {
        if (st->pd.n_from_page < st->pd.n_min_page ||
            st->pd.n_to_page > st->pd.n_max_page ||
            st->pd.n_from_page > st->pd.n_to_page) {
            return false;
        }
    }

    if ((st->pd.flags & PD_USEDEVMODECOPIESANDCOLLATE) != 0u) {
        st->pd.devmode.dm_copies = (int16_t)st->pd.n_copies;
        st->pd.devmode.dm_collate = ((st->pd.flags & PD_COLLATE) != 0u)
                                    ? DMCOLLATE_TRUE : DMCOLLATE_FALSE;
        st->pd.n_copies = 1u;
    }

    if ((st->pd.flags & (PD_RETURNDC | PD_RETURNIC)) != 0u) {
        st->pd.hdc = 0x1000u + (uint32_t)st->selected_printer;
    }

    st->outcome = CD_OUTCOME_OK;
    st->error_code = CDERR_NONE;
    cd_set_extended_error(ctx, CDERR_NONE);
    return true;
}

bool pd_dlg_proc(PrintDlgState *st, CdContext *ctx,
                 uint32_t msg, uint32_t wparam, uint32_t lparam) {
    switch (msg) {
        case WM_INITDIALOG:
            st->outcome = CD_OUTCOME_PENDING;
            return true;

        case WM_COMMAND: {
            uint32_t ctrl_id = wparam & 0xFFFFu;
            uint32_t notify = (wparam >> 16) & 0xFFFFu;

            if (ctrl_id == ID_OK) {
                return pd_commit_ok(st, ctx);
            }
            if (ctrl_id == ID_CANCEL) {
                st->outcome = CD_OUTCOME_CANCEL;
                cd_set_extended_error(ctx, CDERR_NONE);
                return true;
            }
            if (ctrl_id == ID_CMB4 && notify == CBN_SELCHANGE) {
                if (lparam < st->printer_count) {
                    st->selected_printer = (size_t)lparam;
                    pd_populate_device(&st->pd, &st->printers[st->selected_printer]);
                    return true;
                }
            }
            if (ctrl_id == ID_RAD1 && notify == BN_CLICKED) {
                st->pd.flags &= ~(PD_SELECTION | PD_PAGENUMS | PD_CURRENTPAGE);
                return true;
            }
            if (ctrl_id == ID_RAD2 && notify == BN_CLICKED) {
                if ((st->pd.flags & PD_NOSELECTION) == 0u) {
                    st->pd.flags &= ~(PD_PAGENUMS | PD_CURRENTPAGE);
                    st->pd.flags |= PD_SELECTION;
                    return true;
                }
            }
            if (ctrl_id == ID_RAD3 && notify == BN_CLICKED) {
                if ((st->pd.flags & PD_NOPAGENUMS) == 0u) {
                    st->pd.flags &= ~(PD_SELECTION | PD_CURRENTPAGE);
                    st->pd.flags |= PD_PAGENUMS;
                    return true;
                }
            }
            if (ctrl_id == ID_EDT1 && notify == EN_CHANGE) {
                st->pd.n_from_page = (uint16_t)lparam;
                if ((st->pd.flags & PD_NOPAGENUMS) == 0u) {
                    st->pd.flags &= ~(PD_SELECTION | PD_CURRENTPAGE);
                    st->pd.flags |= PD_PAGENUMS;
                }
                return true;
            }
            if (ctrl_id == ID_EDT2 && notify == EN_CHANGE) {
                st->pd.n_to_page = (uint16_t)lparam;
                if ((st->pd.flags & PD_NOPAGENUMS) == 0u) {
                    st->pd.flags &= ~(PD_SELECTION | PD_CURRENTPAGE);
                    st->pd.flags |= PD_PAGENUMS;
                }
                return true;
            }
            if (ctrl_id == ID_EDT3 && notify == EN_CHANGE) {
                st->pd.n_copies = (uint16_t)lparam;
                return true;
            }
            if (ctrl_id == ID_CHX1 && notify == BN_CLICKED) {
                if ((st->pd.flags & (PD_DISABLEPRINTTOFILE | PD_HIDEPRINTTOFILE)) == 0u) {
                    st->pd.flags ^= PD_PRINTTOFILE;
                    return true;
                }
            }
            if (ctrl_id == ID_CHX2 && notify == BN_CLICKED) {
                st->pd.flags ^= PD_COLLATE;
                return true;
            }
            return false;
        }

        case WM_CLOSE:
            st->outcome = CD_OUTCOME_CANCEL;
            cd_set_extended_error(ctx, CDERR_NONE);
            return true;

        default:
            return false;
    }
}

/* Keep helper symbols referenced for clean -Wall -Wextra -Werror builds. */
size_t comdlg32_c_internal_selfcheck(void) {
    uint16_t tmp[16];
    size_t n = cd_u16_from_ascii(tmp, 16u, "test");
    return cd_u16_len(tmp, 16u) + n;
}
