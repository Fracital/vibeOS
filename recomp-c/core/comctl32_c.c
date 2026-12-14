/*
 * Reference C11 implementation of Windows XP (NT 5.1) comctl32.dll core controls.
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 window classes, InitCommonControlsEx flags,
 *    message IDs (WM_*, HDM_*, LVM_*, TVM_*, TCM_*, TTM_*), notification codes
 *    (NM_*, HDN_*, LVN_*, TVN_*, TCN_*, TTN_*), styles, and internal IDs
 *  - SysHeader32: order array, hit-testing (HHT_ONDIVIDER / HHT_ONDIVOPEN),
 *    and exact divider drag state machine (HDS_FULLDRAG, XOR track line,
 *    HDN_BEGINTRACK/HDN_TRACK/HDN_ENDTRACK, Escape/capture cancel rollback)
 *  - SysListView32: report-mode column layout, order array sync with embedded
 *    SysHeader32, LVSCW_AUTOSIZE / LVSCW_AUTOSIZE_USEHEADER, LVM_GETSUBITEMRECT
 *    (LVIR_BOUNDS vs LVIR_LABEL vs LVIR_ICON), and deterministic merge sort
 *    (LVM_SORTITEMS, LVM_SORTITEMSEX, LVS_SORTASCENDING/DESCENDING)
 *  - SysTreeView32: exact expand/collapse (TVE_EXPAND, TVE_COLLAPSE, TVE_TOGGLE,
 *    TVE_COLLAPSERESET), selection fallback on collapse, indent math with
 *    TVS_LINESATROOT / TVS_HASBUTTONS / TVS_CHECKBOXES, and TVM_HITTEST
 *  - SysTabControl32: exact TCM_ADJUSTRECT (Top/Bottom/Left/Right, inverse
 *    display/window rect mapping), multi-row wrapping, justification, and
 *    selected-row rotation adjacent to the display area
 *  - tooltips_class32: exact TTDT_AUTOMATIC / TTDT_INITIAL / TTDT_RESHOW /
 *    TTDT_AUTOPOP delay derivation and hover/reshow/autopop/pop state machine
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Window class names and InitCommonControlsEx flags                         */
/* ------------------------------------------------------------------------- */

#define WC_HEADERA                  "SysHeader32"
#define WC_LISTVIEWA                "SysListView32"
#define WC_TREEVIEWA                "SysTreeView32"
#define WC_TABCONTROLA              "SysTabControl32"
#define TOOLTIPS_CLASSA             "tooltips_class32"

#define ICC_LISTVIEW_CLASSES        0x00000001u
#define ICC_TREEVIEW_CLASSES        0x00000002u
#define ICC_BAR_CLASSES             0x00000004u
#define ICC_TAB_CLASSES             0x00000008u
#define ICC_UPDOWN_CLASS            0x00000010u
#define ICC_PROGRESS_CLASS          0x00000020u
#define ICC_HOTKEY_CLASS            0x00000040u
#define ICC_ANIMATE_CLASS           0x00000080u
#define ICC_WIN95_CLASSES           0x000000FFu
#define ICC_STANDARD_CLASSES        0x00004000u

/* ------------------------------------------------------------------------- */
/* Standard Win32 messages and virtual keys                                  */
/* ------------------------------------------------------------------------- */

#define WM_CREATE                   0x0001u
#define WM_DESTROY                  0x0002u
#define WM_SIZE                     0x0005u
#define WM_SETFOCUS                 0x0007u
#define WM_KILLFOCUS                0x0008u
#define WM_PAINT                    0x000Fu
#define WM_SETFONT                  0x0030u
#define WM_GETFONT                  0x0031u
#define WM_NOTIFY                   0x004Eu
#define WM_KEYDOWN                  0x0100u
#define WM_TIMER                    0x0113u
#define WM_HSCROLL                  0x0114u
#define WM_VSCROLL                  0x0115u
#define WM_MOUSEMOVE                0x0200u
#define WM_LBUTTONDOWN              0x0201u
#define WM_LBUTTONUP                0x0202u
#define WM_LBUTTONDBLCLK            0x0203u
#define WM_RBUTTONDOWN              0x0204u
#define WM_MBUTTONDOWN              0x0207u
#define WM_CAPTURECHANGED           0x0215u
#define WM_MOUSELEAVE               0x02A3u
#define WM_USER                     0x0400u

#define VK_ESCAPE                   0x1Bu
#define VK_LEFT                     0x25u
#define VK_UP                       0x26u
#define VK_RIGHT                    0x27u
#define VK_DOWN                     0x28u
#define VK_ADD                      0x6Bu
#define VK_SUBTRACT                 0x6Du
#define VK_MULTIPLY                 0x6Au

/* ------------------------------------------------------------------------- */
/* Internal control and timer IDs                                            */
/* ------------------------------------------------------------------------- */

#define ID_LV_HEADER_CHILD          0u
#define ID_TT_TIMER_INITIAL         1u
#define ID_TT_TIMER_AUTOPOP         2u
#define ID_TT_TIMER_RESHOW          3u
#define ID_TT_TIMER_CHECK           4u

/* ------------------------------------------------------------------------- */
/* Generic notification codes (NM_*)                                         */
/* ------------------------------------------------------------------------- */

#define NM_FIRST                    0u
#define NM_OUTOFMEMORY              (NM_FIRST - 1u)
#define NM_CLICK                    (NM_FIRST - 2u)
#define NM_DBLCLK                   (NM_FIRST - 3u)
#define NM_RETURN                   (NM_FIRST - 4u)
#define NM_RCLICK                   (NM_FIRST - 5u)
#define NM_RDBLCLK                  (NM_FIRST - 6u)
#define NM_SETFOCUS                 (NM_FIRST - 7u)
#define NM_KILLFOCUS                (NM_FIRST - 8u)

/* ------------------------------------------------------------------------- */
/* Header control constants (SysHeader32)                                    */
/* ------------------------------------------------------------------------- */

#define HDS_HORZ                    0x0000u
#define HDS_BUTTONS                 0x0002u
#define HDS_HOTTRACK                0x0004u
#define HDS_HIDDEN                  0x0008u
#define HDS_DRAGDROP                0x0040u
#define HDS_FULLDRAG                0x0080u
#define HDS_FILTERBAR               0x0100u
#define HDS_FLAT                    0x0200u

#define HDI_WIDTH                   0x0001u
#define HDI_HEIGHT                  HDI_WIDTH
#define HDI_TEXT                    0x0002u
#define HDI_FORMAT                  0x0004u
#define HDI_LPARAM                  0x0008u
#define HDI_ORDER                   0x0080u

#define HDF_LEFT                    0x0000u
#define HDF_RIGHT                   0x0001u
#define HDF_CENTER                  0x0002u
#define HDF_JUSTIFYMASK             0x0003u
#define HDF_SORTDOWN                0x0200u
#define HDF_SORTUP                  0x0400u
#define HDF_STRING                  0x4000u

#define HHT_NOWHERE                 0x0001u
#define HHT_ONHEADER                0x0002u
#define HHT_ONDIVIDER               0x0004u
#define HHT_ONDIVOPEN               0x0008u

#define HDM_FIRST                   0x1200u
#define HDM_GETITEMCOUNT            (HDM_FIRST + 0u)
#define HDM_INSERTITEMA             (HDM_FIRST + 1u)
#define HDM_DELETEITEM              (HDM_FIRST + 2u)
#define HDM_GETITEMA                (HDM_FIRST + 3u)
#define HDM_SETITEMA                (HDM_FIRST + 4u)
#define HDM_LAYOUT                  (HDM_FIRST + 5u)
#define HDM_HITTEST                 (HDM_FIRST + 6u)
#define HDM_GETITEMRECT             (HDM_FIRST + 7u)
#define HDM_ORDERTOINDEX            (HDM_FIRST + 15u)
#define HDM_SETORDERARRAY           (HDM_FIRST + 18u)
#define HDM_GETORDERARRAY           (HDM_FIRST + 17u)

#define HDN_FIRST                   (0u - 300u)
#define HDN_ITEMCHANGINGA           (HDN_FIRST - 0u)
#define HDN_ITEMCHANGEDA            (HDN_FIRST - 1u)
#define HDN_ITEMCLICKA              (HDN_FIRST - 2u)
#define HDN_ITEMDBLCLICKA           (HDN_FIRST - 3u)
#define HDN_DIVIDERDBLCLICKA        (HDN_FIRST - 5u)
#define HDN_BEGINTRACKA             (HDN_FIRST - 6u)
#define HDN_ENDTRACKA               (HDN_FIRST - 7u)
#define HDN_TRACKA                  (HDN_FIRST - 8u)
#define HDN_BEGINDRAG               (HDN_FIRST - 10u)
#define HDN_ENDDRAG                 (HDN_FIRST - 11u)

#define CC_HD_DIVIDER_SLOP          4
#define CC_HD_DEFAULT_HEIGHT        20

/* ------------------------------------------------------------------------- */
/* ListView control constants (SysListView32)                                */
/* ------------------------------------------------------------------------- */

#define LVS_ICON                    0x0000u
#define LVS_REPORT                  0x0001u
#define LVS_SMALLICON               0x0002u
#define LVS_LIST                    0x0003u
#define LVS_TYPEMASK                0x0003u
#define LVS_SINGLESEL               0x0004u
#define LVS_SHOWSELALWAYS           0x0008u
#define LVS_SORTASCENDING           0x0010u
#define LVS_SORTDESCENDING          0x0020u
#define LVS_NOCOLUMNHEADER          0x4000u
#define LVS_NOSORTHEADER            0x8000u

#define LVS_EX_GRIDLINES            0x00000001u
#define LVS_EX_SUBITEMIMAGES        0x00000002u
#define LVS_EX_CHECKBOXES           0x00000004u
#define LVS_EX_HEADERDRAGDROP       0x00000010u
#define LVS_EX_FULLROWSELECT        0x00000020u

#define LVCF_FMT                    0x0001u
#define LVCF_WIDTH                  0x0002u
#define LVCF_TEXT                   0x0004u
#define LVCF_SUBITEM                0x0008u
#define LVCF_ORDER                  0x0020u

#define LVCFMT_LEFT                 0x0000u
#define LVCFMT_RIGHT                0x0001u
#define LVCFMT_CENTER               0x0002u
#define LVCFMT_JUSTIFYMASK          0x0003u

#define LVIF_TEXT                   0x0001u
#define LVIF_IMAGE                  0x0002u
#define LVIF_PARAM                  0x0004u
#define LVIF_STATE                  0x0008u

#define LVIS_FOCUSED                0x0001u
#define LVIS_SELECTED               0x0002u

#define LVIR_BOUNDS                 0u
#define LVIR_ICON                   1u
#define LVIR_LABEL                  2u
#define LVIR_SELECTBOUNDS           3u

#define LVSCW_AUTOSIZE              (-1)
#define LVSCW_AUTOSIZE_USEHEADER    (-2)

#define LVM_FIRST                   0x1000u
#define LVM_GETITEMCOUNT            (LVM_FIRST + 4u)
#define LVM_GETITEMA                (LVM_FIRST + 5u)
#define LVM_SETITEMA                (LVM_FIRST + 6u)
#define LVM_INSERTITEMA             (LVM_FIRST + 7u)
#define LVM_DELETEITEM              (LVM_FIRST + 8u)
#define LVM_DELETEALLITEMS          (LVM_FIRST + 9u)
#define LVM_GETITEMRECT             (LVM_FIRST + 14u)
#define LVM_HITTEST                 (LVM_FIRST + 18u)
#define LVM_GETCOLUMNA              (LVM_FIRST + 25u)
#define LVM_SETCOLUMNA              (LVM_FIRST + 26u)
#define LVM_INSERTCOLUMNA           (LVM_FIRST + 27u)
#define LVM_DELETECOLUMN            (LVM_FIRST + 28u)
#define LVM_GETCOLUMNWIDTH          (LVM_FIRST + 29u)
#define LVM_SETCOLUMNWIDTH          (LVM_FIRST + 30u)
#define LVM_GETHEADER               (LVM_FIRST + 31u)
#define LVM_SORTITEMS               (LVM_FIRST + 48u)
#define LVM_SETEXTENDEDLISTVIEWSTYLE (LVM_FIRST + 54u)
#define LVM_GETEXTENDEDLISTVIEWSTYLE (LVM_FIRST + 55u)
#define LVM_GETSUBITEMRECT          (LVM_FIRST + 56u)
#define LVM_SETCOLUMNORDERARRAY     (LVM_FIRST + 58u)
#define LVM_GETCOLUMNORDERARRAY     (LVM_FIRST + 59u)
#define LVM_SORTITEMSEX             (LVM_FIRST + 81u)

#define LVN_FIRST                   (0u - 100u)
#define LVN_ITEMCHANGING            (LVN_FIRST - 0u)
#define LVN_ITEMCHANGED             (LVN_FIRST - 1u)
#define LVN_INSERTITEM              (LVN_FIRST - 2u)
#define LVN_DELETEITEM              (LVN_FIRST - 3u)
#define LVN_DELETEALLITEMS          (LVN_FIRST - 4u)
#define LVN_COLUMNCLICK             (LVN_FIRST - 8u)

#define CC_LV_DEFAULT_ROW_HEIGHT    17
#define CC_LV_DEFAULT_CHAR_WIDTH    7
#define CC_LV_LABEL_PAD_X           12
#define CC_LV_SUBITEM_PAD_X         6
#define CC_LV_HEADER_PAD_X          16
#define CC_LV_CHECKBOX_WIDTH        16

/* ------------------------------------------------------------------------- */
/* TreeView control constants (SysTreeView32)                                */
/* ------------------------------------------------------------------------- */

#define TVS_HASBUTTONS              0x0001u
#define TVS_HASLINES                0x0002u
#define TVS_LINESATROOT             0x0004u
#define TVS_EDITLABELS              0x0008u
#define TVS_SHOWSELALWAYS           0x0020u
#define TVS_CHECKBOXES              0x0100u
#define TVS_FULLROWSELECT           0x1000u
#define TVS_NOHSCROLL               0x8000u

#define TVE_COLLAPSE                0x0001u
#define TVE_EXPAND                  0x0002u
#define TVE_TOGGLE                  0x0003u
#define TVE_EXPANDPARTIAL           0x4000u
#define TVE_COLLAPSERESET           0x8000u

#define TVIS_SELECTED               0x0002u
#define TVIS_EXPANDED               0x0020u
#define TVIS_EXPANDEDONCE           0x0040u
#define TVIS_EXPANDPARTIAL          0x0080u

#define TVI_ROOT                    0xFFFF0000u
#define TVI_FIRST                   0xFFFF0001u
#define TVI_LAST                    0xFFFF0002u
#define TVI_SORT                    0xFFFF0003u

#define TVGN_ROOT                   0x0000u
#define TVGN_NEXT                   0x0001u
#define TVGN_PREVIOUS               0x0002u
#define TVGN_PARENT                 0x0003u
#define TVGN_CHILD                  0x0004u
#define TVGN_FIRSTVISIBLE           0x0005u
#define TVGN_NEXTVISIBLE            0x0006u
#define TVGN_PREVIOUSVISIBLE        0x0007u
#define TVGN_CARET                  0x0009u

#define TVHT_NOWHERE                0x0001u
#define TVHT_ONITEMICON             0x0002u
#define TVHT_ONITEMLABEL            0x0004u
#define TVHT_ONITEMINDENT           0x0008u
#define TVHT_ONITEMBUTTON           0x0010u
#define TVHT_ONITEMRIGHT            0x0020u
#define TVHT_ONITEMSTATEICON        0x0040u
#define TVHT_ABOVE                  0x0100u
#define TVHT_BELOW                  0x0200u
#define TVHT_TORIGHT                0x0400u
#define TVHT_TOLEFT                 0x0800u

#define TV_FIRST                    0x1100u
#define TVM_INSERTITEMA             (TV_FIRST + 0u)
#define TVM_DELETEITEM              (TV_FIRST + 1u)
#define TVM_EXPAND                  (TV_FIRST + 2u)
#define TVM_GETITEMRECT             (TV_FIRST + 4u)
#define TVM_GETCOUNT                (TV_FIRST + 5u)
#define TVM_GETINDENT               (TV_FIRST + 6u)
#define TVM_SETINDENT               (TV_FIRST + 7u)
#define TVM_GETNEXTITEM             (TV_FIRST + 10u)
#define TVM_SELECTITEM              (TV_FIRST + 11u)
#define TVM_GETITEMA                (TV_FIRST + 12u)
#define TVM_SETITEMA                (TV_FIRST + 13u)
#define TVM_GETVISIBLECOUNT         (TV_FIRST + 16u)
#define TVM_HITTEST                 (TV_FIRST + 17u)
#define TVM_SETITEMHEIGHT           (TV_FIRST + 27u)
#define TVM_GETITEMHEIGHT           (TV_FIRST + 28u)

#define TVN_FIRST                   (0u - 400u)
#define TVN_SELCHANGINGA            (TVN_FIRST - 1u)
#define TVN_SELCHANGEDA             (TVN_FIRST - 2u)
#define TVN_ITEMEXPANDINGA          (TVN_FIRST - 5u)
#define TVN_ITEMEXPANDEDA           (TVN_FIRST - 6u)

#define CC_TV_MIN_INDENT            19
#define CC_TV_DEFAULT_ITEM_HEIGHT   16
#define CC_TV_BUTTON_SIZE           9
#define CC_TV_DEFAULT_CHAR_WIDTH    7
#define CC_TV_LABEL_PAD_X           4

/* ------------------------------------------------------------------------- */
/* TabControl constants (SysTabControl32)                                    */
/* ------------------------------------------------------------------------- */

#define TCS_TABS                    0x0000u
#define TCS_BOTTOM                  0x0002u
#define TCS_RIGHT                   0x0002u
#define TCS_VERTICAL                0x0080u
#define TCS_BUTTONS                 0x0100u
#define TCS_SINGLELINE              0x0000u
#define TCS_MULTILINE               0x0200u
#define TCS_RIGHTJUSTIFY            0x0000u
#define TCS_FIXEDWIDTH              0x0400u
#define TCS_RAGGEDRIGHT             0x0800u

#define TCHT_NOWHERE                0x0001u
#define TCHT_ONITEMICON             0x0002u
#define TCHT_ONITEMLABEL            0x0004u
#define TCHT_ONITEM                 (TCHT_ONITEMICON | TCHT_ONITEMLABEL)

#define TCM_FIRST                   0x1300u
#define TCM_GETITEMCOUNT            (TCM_FIRST + 4u)
#define TCM_GETITEMA                (TCM_FIRST + 5u)
#define TCM_SETITEMA                (TCM_FIRST + 6u)
#define TCM_INSERTITEMA             (TCM_FIRST + 7u)
#define TCM_DELETEITEM              (TCM_FIRST + 8u)
#define TCM_DELETEALLITEMS          (TCM_FIRST + 9u)
#define TCM_GETITEMRECT             (TCM_FIRST + 10u)
#define TCM_GETCURSEL               (TCM_FIRST + 11u)
#define TCM_SETCURSEL               (TCM_FIRST + 12u)
#define TCM_HITTEST                 (TCM_FIRST + 13u)
#define TCM_ADJUSTRECT              (TCM_FIRST + 40u)
#define TCM_SETITEMSIZE             (TCM_FIRST + 41u)
#define TCM_SETPADDING              (TCM_FIRST + 43u)
#define TCM_GETROWCOUNT             (TCM_FIRST + 44u)

#define TCN_FIRST                   (0u - 550u)
#define TCN_SELCHANGE               (TCN_FIRST - 1u)
#define TCN_SELCHANGING             (TCN_FIRST - 2u)

#define CC_CXEDGE                   2
#define CC_CYEDGE                   2
#define CC_TC_DEFAULT_PAD_X         6
#define CC_TC_DEFAULT_PAD_Y         3
#define CC_TC_DEFAULT_TAB_HEIGHT    22
#define CC_TC_DEFAULT_TAB_WIDTH     64
#define CC_TC_DEFAULT_CHAR_WIDTH    7

/* ------------------------------------------------------------------------- */
/* Tooltip control constants (tooltips_class32)                              */
/* ------------------------------------------------------------------------- */

#define TTS_ALWAYSTIP               0x0001u
#define TTS_NOPREFIX                0x0002u
#define TTS_NOANIMATE               0x0010u
#define TTS_NOFADE                  0x0020u
#define TTS_BALLOON                 0x0040u

#define TTDT_AUTOMATIC              0u
#define TTDT_RESHOW                 1u
#define TTDT_AUTOPOP                2u
#define TTDT_INITIAL                3u

#define TTM_ACTIVATE                (WM_USER + 1u)
#define TTM_SETDELAYTIME            (WM_USER + 3u)
#define TTM_ADDTOOLA                (WM_USER + 4u)
#define TTM_DELTOOLA                (WM_USER + 5u)
#define TTM_NEWTOOLRECTA            (WM_USER + 6u)
#define TTM_RELAYEVENT              (WM_USER + 7u)
#define TTM_GETTOOLINFOA            (WM_USER + 8u)
#define TTM_SETTOOLINFOA            (WM_USER + 9u)
#define TTM_HITTESTA                (WM_USER + 10u)
#define TTM_GETTOOLCOUNT            (WM_USER + 13u)
#define TTM_GETDELAYTIME            (WM_USER + 21u)
#define TTM_SETMAXTIPWIDTH          (WM_USER + 24u)
#define TTM_GETMAXTIPWIDTH          (WM_USER + 25u)
#define TTM_POP                     (WM_USER + 28u)
#define TTM_UPDATE                  (WM_USER + 29u)

#define TTN_FIRST                   (0u - 520u)
#define TTN_GETDISPINFOA            (TTN_FIRST - 0u)
#define TTN_SHOW                    (TTN_FIRST - 1u)
#define TTN_POP                     (TTN_FIRST - 2u)

#define CC_TT_DEFAULT_DBLCLK_MS     500u
#define CC_TT_DEFAULT_LINE_HEIGHT   16
#define CC_TT_DEFAULT_CHAR_WIDTH    7
#define CC_TT_MARGIN_X              4
#define CC_TT_MARGIN_Y              2

/* ------------------------------------------------------------------------- */
/* Fixed capacities for deterministic C11 storage                            */
/* ------------------------------------------------------------------------- */

#define CC_TEXT_MAX                 64u
#define CC_MAX_HEADER_ITEMS         32u
#define CC_MAX_LV_COLS              32u
#define CC_MAX_LV_ITEMS             128u
#define CC_MAX_TV_ITEMS             128u
#define CC_MAX_TC_ITEMS             32u
#define CC_MAX_TT_TOOLS             32u
#define CC_MAX_NOTIFY_LOG           32u

/* ------------------------------------------------------------------------- */
/* Shared geometry and notification types                                    */
/* ------------------------------------------------------------------------- */

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} CcRect;

typedef struct {
    int32_t x;
    int32_t y;
} CcPoint;

typedef struct {
    uint32_t code;
    int32_t item;
    int32_t subitem;
    int32_t extra;
} CcNotifyEvent;

typedef struct {
    CcNotifyEvent events[CC_MAX_NOTIFY_LOG];
    uint32_t count;
} CcNotifyLog;

static void cc_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0u) {
        return;
    }
    if (src == NULL) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0u;
    while (i + 1u < dst_cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static int32_t cc_stricmp(const char *a, const char *b) {
    size_t i = 0u;
    for (;;) {
        unsigned char ca = (unsigned char)a[i];
        unsigned char cb = (unsigned char)b[i];
        if (ca >= 'A' && ca <= 'Z') {
            ca = (unsigned char)(ca - 'A' + 'a');
        }
        if (cb >= 'A' && cb <= 'Z') {
            cb = (unsigned char)(cb - 'A' + 'a');
        }
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        if (ca == 0u) {
            return 0;
        }
        i++;
    }
}

static bool cc_pt_in_rect(const CcRect *r, int32_t x, int32_t y) {
    return x >= r->left && x < r->right && y >= r->top && y < r->bottom;
}

static void cc_notify_push(CcNotifyLog *log, uint32_t code, int32_t item, int32_t subitem, int32_t extra) {
    if (log == NULL || log->count >= CC_MAX_NOTIFY_LOG) {
        return;
    }
    CcNotifyEvent *ev = &log->events[log->count++];
    ev->code = code;
    ev->item = item;
    ev->subitem = subitem;
    ev->extra = extra;
}

/* ========================================================================= */
/* 1. SysHeader32: column header & exact divider drag state machine          */
/* ========================================================================= */

typedef struct {
    int32_t cxy;
    uint32_t fmt;
    intptr_t lparam;
    char text[CC_TEXT_MAX];
} CcHeaderItem;

typedef struct {
    uint32_t flags;
    int32_t item;
} CcHeaderHitTest;

typedef struct {
    uint32_t style;
    int32_t height;
    int32_t scroll_x;
    uint32_t count;
    CcHeaderItem items[CC_MAX_HEADER_ITEMS];
    int32_t order[CC_MAX_HEADER_ITEMS];

    /* Divider drag state machine */
    bool tracking;
    bool captured;
    bool veto_begin_track;
    bool veto_item_changing;
    bool veto_end_track;
    int32_t track_item;
    int32_t track_start_x;
    int32_t track_orig_cxy;
    int32_t track_live_cxy;
    int32_t track_divider_x;

    CcNotifyLog notify;
} CcHeader;

void cc_header_init(CcHeader *hd, uint32_t style) {
    memset(hd, 0, sizeof(*hd));
    hd->style = style;
    hd->height = (style & HDS_HIDDEN) ? 0 : CC_HD_DEFAULT_HEIGHT;
    hd->track_item = -1;
}

int32_t cc_header_insert_item(CcHeader *hd, int32_t index, int32_t cxy, uint32_t fmt, const char *text, intptr_t lparam) {
    if (hd->count >= CC_MAX_HEADER_ITEMS) {
        return -1;
    }
    if (index < 0 || (uint32_t)index > hd->count) {
        index = (int32_t)hd->count;
    }
    if (cxy < 0) {
        cxy = 0;
    }

    /* Shift items right to open slot at index */
    for (uint32_t i = hd->count; i > (uint32_t)index; i--) {
        hd->items[i] = hd->items[i - 1u];
    }
    /* Bump existing order references >= index */
    for (uint32_t i = 0u; i < hd->count; i++) {
        if (hd->order[i] >= index) {
            hd->order[i]++;
        }
    }

    CcHeaderItem *it = &hd->items[index];
    memset(it, 0, sizeof(*it));
    it->cxy = cxy;
    it->fmt = fmt | HDF_STRING;
    it->lparam = lparam;
    cc_copy_str(it->text, sizeof(it->text), text);

    hd->order[hd->count] = index;
    hd->count++;
    return index;
}

bool cc_header_delete_item(CcHeader *hd, int32_t index) {
    if (index < 0 || (uint32_t)index >= hd->count) {
        return false;
    }
    for (uint32_t i = (uint32_t)index; i + 1u < hd->count; i++) {
        hd->items[i] = hd->items[i + 1u];
    }
    /* Remove index from order array and decrement indices > index */
    uint32_t write_pos = 0u;
    for (uint32_t i = 0u; i < hd->count; i++) {
        int32_t ord = hd->order[i];
        if (ord == index) {
            continue;
        }
        if (ord > index) {
            ord--;
        }
        hd->order[write_pos++] = ord;
    }
    hd->count--;
    if (hd->tracking) {
        hd->tracking = false;
        hd->captured = false;
        hd->track_item = -1;
    }
    return true;
}

bool cc_header_set_order_array(CcHeader *hd, const int32_t *order, uint32_t count) {
    if (count != hd->count) {
        return false;
    }
    bool seen[CC_MAX_HEADER_ITEMS];
    memset(seen, 0, sizeof(seen));
    for (uint32_t i = 0u; i < count; i++) {
        int32_t idx = order[i];
        if (idx < 0 || (uint32_t)idx >= count || seen[idx]) {
            return false;
        }
        seen[idx] = true;
    }
    for (uint32_t i = 0u; i < count; i++) {
        hd->order[i] = order[i];
    }
    return true;
}

int32_t cc_header_order_to_index(const CcHeader *hd, int32_t order_pos) {
    if (order_pos < 0 || (uint32_t)order_pos >= hd->count) {
        return -1;
    }
    return hd->order[order_pos];
}

bool cc_header_get_item_rect(const CcHeader *hd, int32_t index, CcRect *out_rect) {
    if (index < 0 || (uint32_t)index >= hd->count || out_rect == NULL) {
        return false;
    }
    int32_t x = -hd->scroll_x;
    for (uint32_t pos = 0u; pos < hd->count; pos++) {
        int32_t idx = hd->order[pos];
        int32_t w = hd->items[idx].cxy;
        if (idx == index) {
            out_rect->left = x;
            out_rect->top = 0;
            out_rect->right = x + w;
            out_rect->bottom = hd->height;
            return true;
        }
        x += w;
    }
    return false;
}

CcHeaderHitTest cc_header_hit_test(const CcHeader *hd, int32_t x, int32_t y) {
    CcHeaderHitTest res;
    res.flags = HHT_NOWHERE;
    res.item = -1;

    if (hd->height <= 0 || y < 0 || y >= hd->height) {
        return res;
    }

    int32_t cur_x = -hd->scroll_x;
    for (uint32_t pos = 0u; pos < hd->count; pos++) {
        int32_t idx = hd->order[pos];
        int32_t w = hd->items[idx].cxy;
        int32_t left = cur_x;
        int32_t right = cur_x + w;

        /* Check divider slop around the right edge of this column.
         * Win32 ComCtl32 checks HHT_ONDIVOPEN when a zero-width column sits
         * immediately to the right and x is on the right half of the divider. */
        if (x >= right - CC_HD_DIVIDER_SLOP && x <= right + CC_HD_DIVIDER_SLOP) {
            if (x > right && pos + 1u < hd->count) {
                int32_t next_idx = hd->order[pos + 1u];
                if (hd->items[next_idx].cxy == 0) {
                    res.flags = HHT_ONDIVOPEN;
                    res.item = next_idx;
                    return res;
                }
            }
            if (w == 0) {
                res.flags = HHT_ONDIVOPEN;
                res.item = idx;
                return res;
            }
            res.flags = HHT_ONDIVIDER;
            res.item = idx;
            return res;
        }

        if (x >= left && x < right) {
            res.flags = HHT_ONHEADER;
            res.item = idx;
            return res;
        }

        cur_x = right;
    }

    return res;
}

bool cc_header_on_lbutton_down(CcHeader *hd, int32_t x, int32_t y) {
    CcHeaderHitTest ht = cc_header_hit_test(hd, x, y);
    if (ht.item < 0) {
        return false;
    }

    if (ht.flags == HHT_ONDIVIDER || ht.flags == HHT_ONDIVOPEN) {
        CcRect rc;
        cc_header_get_item_rect(hd, ht.item, &rc);
        cc_notify_push(&hd->notify, HDN_BEGINTRACKA, ht.item, 0, hd->items[ht.item].cxy);
        if (hd->veto_begin_track) {
            return false;
        }
        hd->tracking = true;
        hd->captured = true;
        hd->track_item = ht.item;
        hd->track_start_x = x;
        hd->track_orig_cxy = hd->items[ht.item].cxy;
        hd->track_live_cxy = hd->track_orig_cxy;
        hd->track_divider_x = rc.right;
        return true;
    }

    if (ht.flags == HHT_ONHEADER && (hd->style & HDS_BUTTONS)) {
        cc_notify_push(&hd->notify, HDN_ITEMCLICKA, ht.item, 0, 0);
        return true;
    }

    return false;
}

bool cc_header_on_mouse_move(CcHeader *hd, int32_t x) {
    if (!hd->tracking || hd->track_item < 0 || (uint32_t)hd->track_item >= hd->count) {
        return false;
    }

    int32_t delta = x - hd->track_start_x;
    int32_t new_cxy = hd->track_orig_cxy + delta;
    if (new_cxy < 0) {
        new_cxy = 0;
    }

    CcRect rc;
    cc_header_get_item_rect(hd, hd->track_item, &rc);

    if (hd->style & HDS_FULLDRAG) {
        cc_notify_push(&hd->notify, HDN_ITEMCHANGINGA, hd->track_item, 0, new_cxy);
        if (!hd->veto_item_changing) {
            hd->items[hd->track_item].cxy = new_cxy;
            hd->track_live_cxy = new_cxy;
            hd->track_divider_x = rc.left + new_cxy;
            cc_notify_push(&hd->notify, HDN_ITEMCHANGEDA, hd->track_item, 0, new_cxy);
        }
    } else {
        hd->track_live_cxy = new_cxy;
        hd->track_divider_x = rc.left + new_cxy;
        cc_notify_push(&hd->notify, HDN_TRACKA, hd->track_item, 0, new_cxy);
    }
    return true;
}

bool cc_header_on_lbutton_up(CcHeader *hd, int32_t x) {
    if (!hd->tracking || hd->track_item < 0 || (uint32_t)hd->track_item >= hd->count) {
        return false;
    }

    int32_t delta = x - hd->track_start_x;
    int32_t final_cxy = hd->track_orig_cxy + delta;
    if (final_cxy < 0) {
        final_cxy = 0;
    }

    int32_t item = hd->track_item;
    hd->tracking = false;
    hd->captured = false;
    hd->track_item = -1;
    hd->track_live_cxy = final_cxy;

    cc_notify_push(&hd->notify, HDN_ENDTRACKA, item, 0, final_cxy);
    if (!hd->veto_end_track) {
        if (hd->items[item].cxy != final_cxy) {
            cc_notify_push(&hd->notify, HDN_ITEMCHANGINGA, item, 0, final_cxy);
            if (!hd->veto_item_changing) {
                hd->items[item].cxy = final_cxy;
                cc_notify_push(&hd->notify, HDN_ITEMCHANGEDA, item, 0, final_cxy);
            }
        }
    } else if (hd->items[item].cxy != hd->track_orig_cxy) {
        hd->items[item].cxy = hd->track_orig_cxy;
        cc_notify_push(&hd->notify, HDN_ITEMCHANGEDA, item, 0, hd->track_orig_cxy);
    }
    return true;
}

bool cc_header_cancel_track(CcHeader *hd) {
    if (!hd->tracking || hd->track_item < 0 || (uint32_t)hd->track_item >= hd->count) {
        return false;
    }
    int32_t item = hd->track_item;
    int32_t orig_cxy = hd->track_orig_cxy;

    hd->tracking = false;
    hd->captured = false;
    hd->track_item = -1;
    hd->track_live_cxy = orig_cxy;

    if (hd->items[item].cxy != orig_cxy) {
        hd->items[item].cxy = orig_cxy;
        cc_notify_push(&hd->notify, HDN_ITEMCHANGEDA, item, 0, orig_cxy);
    }
    return true;
}

bool cc_header_on_lbutton_dblclk(CcHeader *hd, int32_t x, int32_t y) {
    CcHeaderHitTest ht = cc_header_hit_test(hd, x, y);
    if (ht.item < 0) {
        return false;
    }
    if (ht.flags == HHT_ONDIVIDER || ht.flags == HHT_ONDIVOPEN) {
        cc_notify_push(&hd->notify, HDN_DIVIDERDBLCLICKA, ht.item, 0, 0);
        return true;
    }
    if (ht.flags == HHT_ONHEADER) {
        cc_notify_push(&hd->notify, HDN_ITEMDBLCLICKA, ht.item, 0, 0);
        return true;
    }
    return false;
}

/* ========================================================================= */
/* 2. SysListView32: exact report column layout and deterministic sort       */
/* ========================================================================= */

typedef int32_t (*CcLvCompareFn)(intptr_t lparam1, intptr_t lparam2, intptr_t lparam_sort);

typedef struct {
    uint32_t fmt;
    int32_t cx;
    int32_t subitem;
    char text[CC_TEXT_MAX];
} CcLvColumn;

typedef struct {
    uint32_t state;
    int32_t image;
    intptr_t lparam;
    char cells[CC_MAX_LV_COLS][CC_TEXT_MAX];
} CcLvItem;

typedef struct {
    uint32_t style;
    uint32_t ex_style;
    int32_t client_width;
    int32_t client_height;
    int32_t row_height;
    int32_t char_width;
    int32_t icon_width;
    int32_t scroll_x;
    int32_t scroll_y;
    int32_t focused_index;
    int32_t sort_column;
    bool sort_ascending;

    uint32_t col_count;
    CcLvColumn cols[CC_MAX_LV_COLS];
    uint32_t item_count;
    CcLvItem items[CC_MAX_LV_ITEMS];

    CcHeader header;
    CcNotifyLog notify;
} CcListView;

void cc_lv_init(CcListView *lv, uint32_t style, int32_t client_w, int32_t client_h) {
    memset(lv, 0, sizeof(*lv));
    lv->style = style;
    lv->client_width = client_w;
    lv->client_height = client_h;
    lv->row_height = CC_LV_DEFAULT_ROW_HEIGHT;
    lv->char_width = CC_LV_DEFAULT_CHAR_WIDTH;
    lv->focused_index = -1;
    lv->sort_column = -1;
    lv->sort_ascending = true;

    uint32_t hd_style = HDS_HORZ | HDS_FULLDRAG;
    if (style & LVS_NOCOLUMNHEADER) {
        hd_style |= HDS_HIDDEN;
    } else if (!(style & LVS_NOSORTHEADER)) {
        hd_style |= HDS_BUTTONS;
    }
    cc_header_init(&lv->header, hd_style);
}

int32_t cc_lv_insert_column(CcListView *lv, int32_t col_index, int32_t cx, uint32_t fmt, const char *text) {
    if (lv->col_count >= CC_MAX_LV_COLS) {
        return -1;
    }
    if (col_index < 0 || (uint32_t)col_index > lv->col_count) {
        col_index = (int32_t)lv->col_count;
    }
    if (cx < 0) {
        cx = 0;
    }

    for (uint32_t i = lv->col_count; i > (uint32_t)col_index; i--) {
        lv->cols[i] = lv->cols[i - 1u];
    }
    /* Shift subitem strings in existing rows */
    for (uint32_t r = 0u; r < lv->item_count; r++) {
        for (uint32_t c = lv->col_count; c > (uint32_t)col_index; c--) {
            cc_copy_str(lv->items[r].cells[c], CC_TEXT_MAX, lv->items[r].cells[c - 1u]);
        }
        lv->items[r].cells[col_index][0] = '\0';
    }

    CcLvColumn *col = &lv->cols[col_index];
    memset(col, 0, sizeof(*col));
    col->fmt = fmt;
    col->cx = cx;
    col->subitem = col_index;
    cc_copy_str(col->text, sizeof(col->text), text);
    lv->col_count++;

    cc_header_insert_item(&lv->header, col_index, cx, fmt & HDF_JUSTIFYMASK, text, 0);
    return col_index;
}

bool cc_lv_delete_column(CcListView *lv, int32_t col_index) {
    if (col_index < 0 || (uint32_t)col_index >= lv->col_count) {
        return false;
    }
    for (uint32_t i = (uint32_t)col_index; i + 1u < lv->col_count; i++) {
        lv->cols[i] = lv->cols[i + 1u];
    }
    for (uint32_t r = 0u; r < lv->item_count; r++) {
        for (uint32_t c = (uint32_t)col_index; c + 1u < lv->col_count; c++) {
            cc_copy_str(lv->items[r].cells[c], CC_TEXT_MAX, lv->items[r].cells[c + 1u]);
        }
        lv->items[r].cells[lv->col_count - 1u][0] = '\0';
    }
    lv->col_count--;
    cc_header_delete_item(&lv->header, col_index);
    return true;
}

bool cc_lv_set_column_order_array(CcListView *lv, const int32_t *order, uint32_t count) {
    if (count != lv->col_count) {
        return false;
    }
    return cc_header_set_order_array(&lv->header, order, count);
}

int32_t cc_lv_total_row_width(const CcListView *lv) {
    int32_t total = 0;
    for (uint32_t i = 0u; i < lv->col_count; i++) {
        total += lv->cols[i].cx;
    }
    return total;
}

bool cc_lv_set_column_width(CcListView *lv, int32_t col_index, int32_t cx) {
    if (col_index < 0 || (uint32_t)col_index >= lv->col_count) {
        return false;
    }

    int32_t computed = cx;
    if (cx == LVSCW_AUTOSIZE || cx == LVSCW_AUTOSIZE_USEHEADER) {
        int32_t max_w = 0;
        int32_t extra_col0 = 0;
        if (col_index == 0) {
            extra_col0 += lv->icon_width;
            if (lv->ex_style & LVS_EX_CHECKBOXES) {
                extra_col0 += CC_LV_CHECKBOX_WIDTH;
            }
        }
        for (uint32_t r = 0u; r < lv->item_count; r++) {
            int32_t len = (int32_t)strlen(lv->items[r].cells[col_index]);
            int32_t w = len * lv->char_width + CC_LV_LABEL_PAD_X + extra_col0;
            if (w > max_w) {
                max_w = w;
            }
        }
        if (cx == LVSCW_AUTOSIZE_USEHEADER) {
            int32_t hdr_len = (int32_t)strlen(lv->cols[col_index].text);
            int32_t hdr_w = hdr_len * lv->char_width + CC_LV_HEADER_PAD_X;
            if (hdr_w > max_w) {
                max_w = hdr_w;
            }
            /* Authentic Win32 behavior: if col_index is the last visual column,
             * LVSCW_AUTOSIZE_USEHEADER stretches it to fill remaining client width. */
            if (lv->header.count > 0u && lv->header.order[lv->header.count - 1u] == col_index) {
                int32_t other_w = 0;
                for (uint32_t i = 0u; i < lv->col_count; i++) {
                    if ((int32_t)i != col_index) {
                        other_w += lv->cols[i].cx;
                    }
                }
                int32_t rem = lv->client_width - other_w;
                if (rem > max_w) {
                    max_w = rem;
                }
            }
        }
        computed = max_w;
    }

    if (computed < 0) {
        computed = 0;
    }
    lv->cols[col_index].cx = computed;
    if ((uint32_t)col_index < lv->header.count) {
        lv->header.items[col_index].cxy = computed;
    }
    return true;
}

int32_t cc_lv_insert_item(CcListView *lv, int32_t index, const char *text, intptr_t lparam, uint32_t state) {
    if (lv->item_count >= CC_MAX_LV_ITEMS) {
        return -1;
    }

    /* LVS_SORTASCENDING / LVS_SORTDESCENDING override insertion index */
    if ((lv->style & LVS_SORTASCENDING) || (lv->style & LVS_SORTDESCENDING)) {
        bool asc = (lv->style & LVS_SORTASCENDING) != 0u;
        const char *probe = (text != NULL) ? text : "";
        index = (int32_t)lv->item_count;
        for (uint32_t i = 0u; i < lv->item_count; i++) {
            int32_t cmp = cc_stricmp(probe, lv->items[i].cells[0]);
            if ((asc && cmp < 0) || (!asc && cmp > 0)) {
                index = (int32_t)i;
                break;
            }
        }
    } else if (index < 0 || (uint32_t)index > lv->item_count) {
        index = (int32_t)lv->item_count;
    }

    for (uint32_t i = lv->item_count; i > (uint32_t)index; i--) {
        lv->items[i] = lv->items[i - 1u];
    }

    CcLvItem *it = &lv->items[index];
    memset(it, 0, sizeof(*it));
    it->state = state;
    it->lparam = lparam;
    cc_copy_str(it->cells[0], CC_TEXT_MAX, text);

    if (lv->focused_index >= index) {
        lv->focused_index++;
    }
    if (state & LVIS_FOCUSED) {
        lv->focused_index = index;
    }

    lv->item_count++;
    cc_notify_push(&lv->notify, LVN_INSERTITEM, index, 0, 0);
    return index;
}

bool cc_lv_set_subitem_text(CcListView *lv, int32_t item, int32_t subitem, const char *text) {
    if (item < 0 || (uint32_t)item >= lv->item_count) {
        return false;
    }
    if (subitem < 0 || (uint32_t)subitem >= CC_MAX_LV_COLS) {
        return false;
    }
    cc_copy_str(lv->items[item].cells[subitem], CC_TEXT_MAX, text);
    return true;
}

bool cc_lv_get_subitem_rect(const CcListView *lv, int32_t item, int32_t subitem, uint32_t code, CcRect *out_rect) {
    if (item < 0 || (uint32_t)item >= lv->item_count || out_rect == NULL) {
        return false;
    }
    if (subitem < 0 || (uint32_t)subitem >= lv->col_count) {
        return false;
    }

    int32_t header_h = (lv->style & LVS_NOCOLUMNHEADER) ? 0 : lv->header.height;
    int32_t top = header_h + item * lv->row_height - lv->scroll_y;
    int32_t bottom = top + lv->row_height;

    /* Find visual x range of subitem by walking header order array */
    int32_t x = -lv->scroll_x;
    int32_t col_left = x;
    int32_t col_right = x;
    bool found = false;
    for (uint32_t pos = 0u; pos < lv->header.count; pos++) {
        int32_t idx = lv->header.order[pos];
        int32_t w = lv->cols[idx].cx;
        if (idx == subitem) {
            col_left = x;
            col_right = x + w;
            found = true;
            break;
        }
        x += w;
    }
    if (!found) {
        return false;
    }

    if (subitem == 0) {
        int32_t checkbox_w = (lv->ex_style & LVS_EX_CHECKBOXES) ? CC_LV_CHECKBOX_WIDTH : 0;
        if (code == LVIR_BOUNDS) {
            /* Authentic Win32 behavior: LVIR_BOUNDS for subitem 0 spans all columns */
            out_rect->left = -lv->scroll_x;
            out_rect->top = top;
            out_rect->right = -lv->scroll_x + cc_lv_total_row_width(lv);
            out_rect->bottom = bottom;
            return true;
        }
        if (code == LVIR_ICON) {
            out_rect->left = col_left + checkbox_w;
            out_rect->top = top;
            out_rect->right = col_left + checkbox_w + lv->icon_width;
            out_rect->bottom = bottom;
            return true;
        }
        /* LVIR_LABEL or LVIR_SELECTBOUNDS */
        out_rect->left = col_left + checkbox_w + lv->icon_width;
        out_rect->top = top;
        out_rect->right = col_right;
        out_rect->bottom = bottom;
        return true;
    }

    if (code == LVIR_ICON) {
        out_rect->left = col_left;
        out_rect->top = top;
        out_rect->right = col_left + ((lv->ex_style & LVS_EX_SUBITEMIMAGES) ? lv->icon_width : 0);
        out_rect->bottom = bottom;
        return true;
    }

    if (code == LVIR_LABEL) {
        int32_t l = col_left + CC_LV_SUBITEM_PAD_X;
        int32_t r = col_right - CC_LV_SUBITEM_PAD_X;
        if (r < l) {
            r = l;
        }
        out_rect->left = l;
        out_rect->top = top;
        out_rect->right = r;
        out_rect->bottom = bottom;
        return true;
    }

    /* LVIR_BOUNDS for subitem > 0 */
    out_rect->left = col_left;
    out_rect->top = top;
    out_rect->right = col_right;
    out_rect->bottom = bottom;
    return true;
}

/* Stable deterministic merge sort on index permutation (matches DPA_Sort) */
static void cc_lv_merge_sort_indices(
    const CcListView *lv,
    int32_t *idx,
    int32_t *tmp,
    uint32_t left,
    uint32_t right,
    CcLvCompareFn cmp,
    intptr_t lparam_sort,
    bool pass_index
) {
    if (right - left <= 1u) {
        return;
    }
    uint32_t mid = left + (right - left) / 2u;
    cc_lv_merge_sort_indices(lv, idx, tmp, left, mid, cmp, lparam_sort, pass_index);
    cc_lv_merge_sort_indices(lv, idx, tmp, mid, right, cmp, lparam_sort, pass_index);

    uint32_t i = left;
    uint32_t j = mid;
    uint32_t k = left;
    while (i < mid && j < right) {
        intptr_t a = pass_index ? (intptr_t)idx[i] : lv->items[idx[i]].lparam;
        intptr_t b = pass_index ? (intptr_t)idx[j] : lv->items[idx[j]].lparam;
        if (cmp(a, b, lparam_sort) <= 0) {
            tmp[k++] = idx[i++];
        } else {
            tmp[k++] = idx[j++];
        }
    }
    while (i < mid) {
        tmp[k++] = idx[i++];
    }
    while (j < right) {
        tmp[k++] = idx[j++];
    }
    for (uint32_t m = left; m < right; m++) {
        idx[m] = tmp[m];
    }
}

static bool cc_lv_sort_internal(CcListView *lv, CcLvCompareFn cmp, intptr_t lparam_sort, bool pass_index) {
    if (cmp == NULL) {
        return false;
    }
    if (lv->item_count <= 1u) {
        return true;
    }

    int32_t perm[CC_MAX_LV_ITEMS];
    int32_t tmp[CC_MAX_LV_ITEMS];
    for (uint32_t i = 0u; i < lv->item_count; i++) {
        perm[i] = (int32_t)i;
    }

    cc_lv_merge_sort_indices(lv, perm, tmp, 0u, lv->item_count, cmp, lparam_sort, pass_index);

    CcLvItem reordered[CC_MAX_LV_ITEMS];
    int32_t new_focus = -1;
    for (uint32_t i = 0u; i < lv->item_count; i++) {
        reordered[i] = lv->items[perm[i]];
        if (perm[i] == lv->focused_index) {
            new_focus = (int32_t)i;
        }
    }
    for (uint32_t i = 0u; i < lv->item_count; i++) {
        lv->items[i] = reordered[i];
    }
    lv->focused_index = new_focus;
    return true;
}

bool cc_lv_sort_items(CcListView *lv, CcLvCompareFn cmp, intptr_t lparam_sort) {
    return cc_lv_sort_internal(lv, cmp, lparam_sort, false);
}

bool cc_lv_sort_items_ex(CcListView *lv, CcLvCompareFn cmp, intptr_t lparam_sort) {
    return cc_lv_sort_internal(lv, cmp, lparam_sort, true);
}

void cc_lv_on_header_click(CcListView *lv, int32_t col_index) {
    if (col_index < 0 || (uint32_t)col_index >= lv->col_count) {
        return;
    }
    if (lv->sort_column == col_index) {
        lv->sort_ascending = !lv->sort_ascending;
    } else {
        lv->sort_column = col_index;
        lv->sort_ascending = true;
    }
    for (uint32_t i = 0u; i < lv->header.count; i++) {
        lv->header.items[i].fmt &= ~(HDF_SORTUP | HDF_SORTDOWN);
    }
    lv->header.items[col_index].fmt |= lv->sort_ascending ? HDF_SORTUP : HDF_SORTDOWN;
    cc_notify_push(&lv->notify, LVN_COLUMNCLICK, -1, col_index, lv->sort_ascending ? 1 : 0);
}

/* ========================================================================= */
/* 3. SysTreeView32: exact expand/collapse and indent/hit-test math          */
/* ========================================================================= */

typedef struct {
    bool used;
    uint32_t handle;
    uint32_t parent;
    uint32_t first_child;
    uint32_t next_sibling;
    uint32_t prev_sibling;
    uint32_t state;
    intptr_t lparam;
    char text[CC_TEXT_MAX];
} CcTvNode;

typedef struct {
    uint32_t flags;
    uint32_t hitem;
} CcTvHitTest;

typedef struct {
    uint32_t style;
    int32_t client_width;
    int32_t client_height;
    int32_t indent;
    int32_t item_height;
    int32_t icon_width;
    int32_t state_icon_width;
    int32_t char_width;
    int32_t scroll_x;
    int32_t first_visible_row;

    uint32_t next_handle;
    uint32_t root_head;
    uint32_t selected;
    uint32_t total_count;
    bool veto_expanding;

    CcTvNode nodes[CC_MAX_TV_ITEMS];
    uint32_t visible_handles[CC_MAX_TV_ITEMS];
    uint32_t visible_depths[CC_MAX_TV_ITEMS];
    uint32_t visible_count;

    CcNotifyLog notify;
} CcTreeView;

static int32_t cc_tv_find_slot(const CcTreeView *tv, uint32_t handle) {
    if (handle == 0u || handle == TVI_ROOT) {
        return -1;
    }
    for (uint32_t i = 0u; i < CC_MAX_TV_ITEMS; i++) {
        if (tv->nodes[i].used && tv->nodes[i].handle == handle) {
            return (int32_t)i;
        }
    }
    return -1;
}

static void cc_tv_rebuild_visible_dfs(CcTreeView *tv, uint32_t head, uint32_t depth) {
    uint32_t cur = head;
    while (cur != 0u && tv->visible_count < CC_MAX_TV_ITEMS) {
        int32_t slot = cc_tv_find_slot(tv, cur);
        if (slot < 0) {
            break;
        }
        tv->visible_handles[tv->visible_count] = cur;
        tv->visible_depths[tv->visible_count] = depth;
        tv->visible_count++;

        if ((tv->nodes[slot].state & TVIS_EXPANDED) && tv->nodes[slot].first_child != 0u) {
            cc_tv_rebuild_visible_dfs(tv, tv->nodes[slot].first_child, depth + 1u);
        }
        cur = tv->nodes[slot].next_sibling;
    }
}

static void cc_tv_rebuild_visible(CcTreeView *tv) {
    tv->visible_count = 0u;
    cc_tv_rebuild_visible_dfs(tv, tv->root_head, 0u);
    if (tv->first_visible_row < 0) {
        tv->first_visible_row = 0;
    }
    if (tv->visible_count > 0u && (uint32_t)tv->first_visible_row >= tv->visible_count) {
        tv->first_visible_row = (int32_t)(tv->visible_count - 1u);
    }
}

void cc_tv_init(CcTreeView *tv, uint32_t style, int32_t client_w, int32_t client_h) {
    memset(tv, 0, sizeof(*tv));
    tv->style = style;
    tv->client_width = client_w;
    tv->client_height = client_h;
    tv->indent = CC_TV_MIN_INDENT;
    tv->item_height = CC_TV_DEFAULT_ITEM_HEIGHT;
    tv->icon_width = 0;
    tv->state_icon_width = (style & TVS_CHECKBOXES) ? 16 : 0;
    tv->char_width = CC_TV_DEFAULT_CHAR_WIDTH;
    tv->next_handle = 1u;
}

void cc_tv_set_indent(CcTreeView *tv, int32_t indent) {
    int32_t min_indent = CC_TV_MIN_INDENT;
    if (tv->icon_width > min_indent) {
        min_indent = tv->icon_width;
    }
    if (indent < min_indent) {
        indent = min_indent;
    }
    tv->indent = indent;
}

int32_t cc_tv_get_indent(const CcTreeView *tv) {
    return tv->indent;
}

uint32_t cc_tv_insert_item(CcTreeView *tv, uint32_t parent, uint32_t insert_after, const char *text, intptr_t lparam) {
    int32_t free_slot = -1;
    for (uint32_t i = 0u; i < CC_MAX_TV_ITEMS; i++) {
        if (!tv->nodes[i].used) {
            free_slot = (int32_t)i;
            break;
        }
    }
    if (free_slot < 0) {
        return 0u;
    }

    uint32_t norm_parent = (parent == TVI_ROOT) ? 0u : parent;
    int32_t parent_slot = -1;
    if (norm_parent != 0u) {
        parent_slot = cc_tv_find_slot(tv, norm_parent);
        if (parent_slot < 0) {
            return 0u;
        }
    }

    CcTvNode *node = &tv->nodes[free_slot];
    memset(node, 0, sizeof(*node));
    node->used = true;
    node->handle = tv->next_handle++;
    node->parent = norm_parent;
    node->lparam = lparam;
    cc_copy_str(node->text, sizeof(node->text), text);

    uint32_t *head_ptr = (parent_slot < 0) ? &tv->root_head : &tv->nodes[parent_slot].first_child;
    if (*head_ptr == 0u || insert_after == TVI_FIRST) {
        node->next_sibling = *head_ptr;
        if (*head_ptr != 0u) {
            int32_t old_head = cc_tv_find_slot(tv, *head_ptr);
            if (old_head >= 0) {
                tv->nodes[old_head].prev_sibling = node->handle;
            }
        }
        *head_ptr = node->handle;
    } else if (insert_after == TVI_SORT) {
        uint32_t prev = 0u;
        uint32_t cur = *head_ptr;
        while (cur != 0u) {
            int32_t cs = cc_tv_find_slot(tv, cur);
            if (cs < 0 || cc_stricmp(node->text, tv->nodes[cs].text) < 0) {
                break;
            }
            prev = cur;
            cur = tv->nodes[cs].next_sibling;
        }
        node->prev_sibling = prev;
        node->next_sibling = cur;
        if (prev == 0u) {
            *head_ptr = node->handle;
        } else {
            int32_t ps = cc_tv_find_slot(tv, prev);
            if (ps >= 0) {
                tv->nodes[ps].next_sibling = node->handle;
            }
        }
        if (cur != 0u) {
            int32_t cs = cc_tv_find_slot(tv, cur);
            if (cs >= 0) {
                tv->nodes[cs].prev_sibling = node->handle;
            }
        }
    } else {
        /* TVI_LAST or explicit sibling handle */
        uint32_t cur = *head_ptr;
        int32_t target_slot = -1;
        while (cur != 0u) {
            int32_t cs = cc_tv_find_slot(tv, cur);
            if (cs < 0) {
                break;
            }
            target_slot = cs;
            if (insert_after != TVI_LAST && cur == insert_after) {
                break;
            }
            cur = tv->nodes[cs].next_sibling;
        }
        if (target_slot >= 0) {
            uint32_t after = tv->nodes[target_slot].next_sibling;
            node->prev_sibling = tv->nodes[target_slot].handle;
            node->next_sibling = after;
            tv->nodes[target_slot].next_sibling = node->handle;
            if (after != 0u) {
                int32_t as = cc_tv_find_slot(tv, after);
                if (as >= 0) {
                    tv->nodes[as].prev_sibling = node->handle;
                }
            }
        }
    }

    tv->total_count++;
    cc_tv_rebuild_visible(tv);
    return node->handle;
}

static void cc_tv_delete_subtree(CcTreeView *tv, uint32_t handle) {
    int32_t slot = cc_tv_find_slot(tv, handle);
    if (slot < 0) {
        return;
    }
    uint32_t child = tv->nodes[slot].first_child;
    while (child != 0u) {
        int32_t cs = cc_tv_find_slot(tv, child);
        uint32_t next = (cs >= 0) ? tv->nodes[cs].next_sibling : 0u;
        cc_tv_delete_subtree(tv, child);
        child = next;
    }
    if (tv->selected == handle) {
        tv->selected = 0u;
    }
    tv->nodes[slot].used = false;
    if (tv->total_count > 0u) {
        tv->total_count--;
    }
}

static bool cc_tv_is_descendant(const CcTreeView *tv, uint32_t ancestor, uint32_t candidate) {
    uint32_t cur = candidate;
    uint32_t guard = 0u;
    while (cur != 0u && guard < CC_MAX_TV_ITEMS) {
        int32_t slot = cc_tv_find_slot(tv, cur);
        if (slot < 0) {
            return false;
        }
        if (tv->nodes[slot].parent == ancestor) {
            return true;
        }
        cur = tv->nodes[slot].parent;
        guard++;
    }
    return false;
}

bool cc_tv_select_item(CcTreeView *tv, uint32_t handle) {
    if (handle == tv->selected) {
        return true;
    }
    int32_t old_slot = cc_tv_find_slot(tv, tv->selected);
    int32_t new_slot = (handle == 0u) ? -1 : cc_tv_find_slot(tv, handle);
    if (handle != 0u && new_slot < 0) {
        return false;
    }

    cc_notify_push(&tv->notify, TVN_SELCHANGINGA, (int32_t)handle, (int32_t)tv->selected, 0);
    if (old_slot >= 0) {
        tv->nodes[old_slot].state &= ~TVIS_SELECTED;
    }
    tv->selected = handle;
    if (new_slot >= 0) {
        tv->nodes[new_slot].state |= TVIS_SELECTED;
    }
    cc_notify_push(&tv->notify, TVN_SELCHANGEDA, (int32_t)handle, 0, 0);
    return true;
}

bool cc_tv_expand(CcTreeView *tv, uint32_t handle, uint32_t flags) {
    int32_t slot = cc_tv_find_slot(tv, handle);
    if (slot < 0) {
        return false;
    }
    if (tv->nodes[slot].first_child == 0u) {
        return false;
    }

    uint32_t action = flags & 0x0003u;
    bool is_expanded = (tv->nodes[slot].state & TVIS_EXPANDED) != 0u;
    if (action == TVE_TOGGLE) {
        action = is_expanded ? TVE_COLLAPSE : TVE_EXPAND;
    }
    if (action == TVE_EXPAND && is_expanded) {
        return false;
    }
    if (action == TVE_COLLAPSE && !is_expanded && !(flags & TVE_COLLAPSERESET)) {
        return false;
    }

    cc_notify_push(&tv->notify, TVN_ITEMEXPANDINGA, (int32_t)handle, (int32_t)action, 0);
    if (tv->veto_expanding) {
        return false;
    }

    if (action == TVE_EXPAND) {
        tv->nodes[slot].state |= TVIS_EXPANDED | TVIS_EXPANDEDONCE;
        if (flags & TVE_EXPANDPARTIAL) {
            tv->nodes[slot].state |= TVIS_EXPANDPARTIAL;
        } else {
            tv->nodes[slot].state &= ~TVIS_EXPANDPARTIAL;
        }
    } else if (action == TVE_COLLAPSE) {
        tv->nodes[slot].state &= ~(TVIS_EXPANDED | TVIS_EXPANDPARTIAL);
        if (flags & TVE_COLLAPSERESET) {
            tv->nodes[slot].state &= ~TVIS_EXPANDEDONCE;
            uint32_t child = tv->nodes[slot].first_child;
            while (child != 0u) {
                int32_t cs = cc_tv_find_slot(tv, child);
                uint32_t next = (cs >= 0) ? tv->nodes[cs].next_sibling : 0u;
                cc_tv_delete_subtree(tv, child);
                child = next;
            }
            tv->nodes[slot].first_child = 0u;
        }
        /* Authentic Win32 behavior: if selected node is hidden by collapse,
         * move selection up to the collapsed ancestor. */
        if (tv->selected != 0u && cc_tv_is_descendant(tv, handle, tv->selected)) {
            cc_tv_select_item(tv, handle);
        }
    }

    cc_tv_rebuild_visible(tv);
    cc_notify_push(&tv->notify, TVN_ITEMEXPANDEDA, (int32_t)handle, (int32_t)action, 0);
    return true;
}

bool cc_tv_get_item_rect(const CcTreeView *tv, uint32_t handle, bool item_rect_only, CcRect *out_rect) {
    if (out_rect == NULL) {
        return false;
    }
    int32_t vis_row = -1;
    uint32_t depth = 0u;
    for (uint32_t i = 0u; i < tv->visible_count; i++) {
        if (tv->visible_handles[i] == handle) {
            vis_row = (int32_t)i;
            depth = tv->visible_depths[i];
            break;
        }
    }
    if (vis_row < 0) {
        return false;
    }

    int32_t slot = cc_tv_find_slot(tv, handle);
    if (slot < 0) {
        return false;
    }

    int32_t top = (vis_row - tv->first_visible_row) * tv->item_height;
    int32_t bottom = top + tv->item_height;

    if (!item_rect_only) {
        out_rect->left = 0;
        out_rect->top = top;
        out_rect->right = tv->client_width;
        out_rect->bottom = bottom;
        return true;
    }

    int32_t base_level = (tv->style & TVS_LINESATROOT) ? 1 : 0;
    int32_t indent_px = ((int32_t)depth + base_level) * tv->indent;
    int32_t label_left = indent_px + tv->state_icon_width + tv->icon_width - tv->scroll_x;
    int32_t label_w = (int32_t)strlen(tv->nodes[slot].text) * tv->char_width + CC_TV_LABEL_PAD_X;

    out_rect->left = label_left;
    out_rect->top = top;
    out_rect->right = label_left + label_w;
    out_rect->bottom = bottom;
    return true;
}

bool cc_tv_get_button_rect(const CcTreeView *tv, uint32_t handle, CcRect *out_rect) {
    if (out_rect == NULL || !(tv->style & TVS_HASBUTTONS)) {
        return false;
    }
    int32_t slot = cc_tv_find_slot(tv, handle);
    if (slot < 0 || tv->nodes[slot].first_child == 0u) {
        return false;
    }

    int32_t vis_row = -1;
    uint32_t depth = 0u;
    for (uint32_t i = 0u; i < tv->visible_count; i++) {
        if (tv->visible_handles[i] == handle) {
            vis_row = (int32_t)i;
            depth = tv->visible_depths[i];
            break;
        }
    }
    if (vis_row < 0) {
        return false;
    }
    if (depth == 0u && !(tv->style & TVS_LINESATROOT)) {
        return false;
    }

    int32_t base_level = (tv->style & TVS_LINESATROOT) ? 1 : 0;
    int32_t indent_px = ((int32_t)depth + base_level) * tv->indent;
    int32_t btn_left = indent_px - tv->indent + (tv->indent - CC_TV_BUTTON_SIZE) / 2 - tv->scroll_x;
    int32_t row_top = (vis_row - tv->first_visible_row) * tv->item_height;
    int32_t btn_top = row_top + (tv->item_height - CC_TV_BUTTON_SIZE) / 2;

    out_rect->left = btn_left;
    out_rect->top = btn_top;
    out_rect->right = btn_left + CC_TV_BUTTON_SIZE;
    out_rect->bottom = btn_top + CC_TV_BUTTON_SIZE;
    return true;
}

CcTvHitTest cc_tv_hit_test(const CcTreeView *tv, int32_t x, int32_t y) {
    CcTvHitTest ht;
    ht.flags = 0u;
    ht.hitem = 0u;

    if (y < 0) {
        ht.flags |= TVHT_ABOVE;
    } else if (y >= tv->client_height) {
        ht.flags |= TVHT_BELOW;
    }
    if (x < 0) {
        ht.flags |= TVHT_TOLEFT;
    } else if (x >= tv->client_width) {
        ht.flags |= TVHT_TORIGHT;
    }
    if (ht.flags != 0u) {
        return ht;
    }

    int32_t row = tv->first_visible_row + (y / tv->item_height);
    if (row < 0 || (uint32_t)row >= tv->visible_count) {
        ht.flags = TVHT_NOWHERE;
        return ht;
    }

    uint32_t handle = tv->visible_handles[row];
    uint32_t depth = tv->visible_depths[row];
    ht.hitem = handle;

    CcRect btn_rc;
    if (cc_tv_get_button_rect(tv, handle, &btn_rc) && cc_pt_in_rect(&btn_rc, x, y)) {
        ht.flags = TVHT_ONITEMBUTTON;
        return ht;
    }

    int32_t base_level = (tv->style & TVS_LINESATROOT) ? 1 : 0;
    int32_t indent_px = ((int32_t)depth + base_level) * tv->indent - tv->scroll_x;
    int32_t state_end = indent_px + tv->state_icon_width;
    int32_t icon_end = state_end + tv->icon_width;

    CcRect label_rc;
    cc_tv_get_item_rect(tv, handle, true, &label_rc);

    if (x < indent_px) {
        ht.flags = TVHT_ONITEMINDENT;
    } else if (x < state_end) {
        ht.flags = TVHT_ONITEMSTATEICON;
    } else if (x < icon_end) {
        ht.flags = TVHT_ONITEMICON;
    } else if (x < label_rc.right) {
        ht.flags = TVHT_ONITEMLABEL;
    } else {
        ht.flags = TVHT_ONITEMRIGHT;
    }
    return ht;
}

/* ========================================================================= */
/* 4. SysTabControl32: exact TCM_ADJUSTRECT and multi-row tab layout         */
/* ========================================================================= */

typedef struct {
    char text[CC_TEXT_MAX];
    intptr_t lparam;
    CcRect rect;
    int32_t row;
} CcTabItem;

typedef struct {
    uint32_t style;
    int32_t client_width;
    int32_t client_height;
    int32_t pad_x;
    int32_t pad_y;
    int32_t tab_height;
    int32_t fixed_width;
    int32_t char_width;
    int32_t cur_sel;
    uint32_t count;
    uint32_t row_count;
    CcTabItem items[CC_MAX_TC_ITEMS];
    CcNotifyLog notify;
} CcTabCtrl;

void cc_tab_relayout(CcTabCtrl *tc) {
    if (tc->count == 0u) {
        tc->row_count = 0u;
        return;
    }

    bool vertical = (tc->style & TCS_VERTICAL) != 0u;
    bool bottom_or_right = (tc->style & TCS_BOTTOM) != 0u;
    bool multiline = (tc->style & TCS_MULTILINE) != 0u;
    bool fixed = (tc->style & TCS_FIXEDWIDTH) != 0u;
    bool ragged = (tc->style & TCS_RAGGEDRIGHT) != 0u;

    int32_t avail_span = vertical ? (tc->client_height - 2 * CC_CYEDGE) : (tc->client_width - 2 * CC_CXEDGE);
    if (avail_span < 1) {
        avail_span = 1;
    }

    int32_t cur_pos = 0;
    int32_t cur_row = 0;
    int32_t tab_span[CC_MAX_TC_ITEMS];
    int32_t tab_row[CC_MAX_TC_ITEMS];

    for (uint32_t i = 0u; i < tc->count; i++) {
        int32_t span = fixed
            ? tc->fixed_width
            : ((int32_t)strlen(tc->items[i].text) * tc->char_width + 2 * tc->pad_x + 4);
        if (span < 16) {
            span = 16;
        }
        if (multiline && cur_pos > 0 && cur_pos + span > avail_span) {
            cur_row++;
            cur_pos = 0;
        }
        tab_span[i] = span;
        tab_row[i] = cur_row;
        cur_pos += span;
    }

    tc->row_count = (uint32_t)(cur_row + 1);

    /* Authentic Win32 multi-row justification: when row_count > 1 and
     * !TCS_RAGGEDRIGHT, distribute leftover width across tabs in each row. */
    if (tc->row_count > 1u && !ragged) {
        for (uint32_t r = 0u; r < tc->row_count; r++) {
            int32_t row_sum = 0;
            uint32_t row_items = 0u;
            for (uint32_t i = 0u; i < tc->count; i++) {
                if ((uint32_t)tab_row[i] == r) {
                    row_sum += tab_span[i];
                    row_items++;
                }
            }
            if (row_items > 0u && row_sum < avail_span) {
                int32_t slack = avail_span - row_sum;
                int32_t per_item = slack / (int32_t)row_items;
                int32_t rem = slack % (int32_t)row_items;
                for (uint32_t i = 0u; i < tc->count; i++) {
                    if ((uint32_t)tab_row[i] == r) {
                        tab_span[i] += per_item + (rem > 0 ? 1 : 0);
                        if (rem > 0) {
                            rem--;
                        }
                    }
                }
            }
        }
    }

    /* Authentic Win32 row rotation: the row containing cur_sel is always placed
     * immediately adjacent to the display area (visual row = row_count - 1 for
     * top/left tabs, or visual row = 0 for bottom/right tabs). */
    int32_t sel_row = (tc->cur_sel >= 0 && (uint32_t)tc->cur_sel < tc->count) ? tab_row[tc->cur_sel] : 0;
    int32_t target_row = bottom_or_right ? 0 : (int32_t)(tc->row_count - 1u);

    for (uint32_t i = 0u; i < tc->count; i++) {
        int32_t r = tab_row[i];
        int32_t vr;
        if (tc->row_count <= 1u) {
            vr = 0;
        } else if (r == sel_row) {
            vr = target_row;
        } else if (!bottom_or_right) {
            vr = (r > sel_row) ? (r - 1) : r;
        } else {
            vr = (r < sel_row) ? (r + 1) : r;
        }
        tc->items[i].row = vr;
    }

    /* Compute final pixel rects per visual row */
    for (uint32_t vr = 0u; vr < tc->row_count; vr++) {
        int32_t offset = vertical ? CC_CYEDGE : CC_CXEDGE;
        for (uint32_t i = 0u; i < tc->count; i++) {
            if ((uint32_t)tc->items[i].row != vr) {
                continue;
            }
            if (!vertical) {
                int32_t top = bottom_or_right
                    ? (tc->client_height - CC_CYEDGE - (int32_t)(tc->row_count - vr) * tc->tab_height)
                    : (CC_CYEDGE + (int32_t)vr * tc->tab_height);
                tc->items[i].rect.left = offset;
                tc->items[i].rect.top = top;
                tc->items[i].rect.right = offset + tab_span[i];
                tc->items[i].rect.bottom = top + tc->tab_height;
            } else {
                int32_t left = bottom_or_right
                    ? (tc->client_width - CC_CXEDGE - (int32_t)(tc->row_count - vr) * tc->tab_height)
                    : (CC_CXEDGE + (int32_t)vr * tc->tab_height);
                tc->items[i].rect.left = left;
                tc->items[i].rect.top = offset;
                tc->items[i].rect.right = left + tc->tab_height;
                tc->items[i].rect.bottom = offset + tab_span[i];
            }
            offset += tab_span[i];
        }
    }
}

void cc_tab_init(CcTabCtrl *tc, uint32_t style, int32_t client_w, int32_t client_h) {
    memset(tc, 0, sizeof(*tc));
    tc->style = style;
    tc->client_width = client_w;
    tc->client_height = client_h;
    tc->pad_x = CC_TC_DEFAULT_PAD_X;
    tc->pad_y = CC_TC_DEFAULT_PAD_Y;
    tc->tab_height = CC_TC_DEFAULT_TAB_HEIGHT;
    tc->fixed_width = CC_TC_DEFAULT_TAB_WIDTH;
    tc->char_width = CC_TC_DEFAULT_CHAR_WIDTH;
    tc->cur_sel = -1;
}

int32_t cc_tab_insert_item(CcTabCtrl *tc, int32_t index, const char *text, intptr_t lparam) {
    if (tc->count >= CC_MAX_TC_ITEMS) {
        return -1;
    }
    if (index < 0 || (uint32_t)index > tc->count) {
        index = (int32_t)tc->count;
    }
    for (uint32_t i = tc->count; i > (uint32_t)index; i--) {
        tc->items[i] = tc->items[i - 1u];
    }
    memset(&tc->items[index], 0, sizeof(CcTabItem));
    cc_copy_str(tc->items[index].text, CC_TEXT_MAX, text);
    tc->items[index].lparam = lparam;
    tc->count++;
    if (tc->cur_sel < 0) {
        tc->cur_sel = 0;
    } else if (index <= tc->cur_sel) {
        tc->cur_sel++;
    }
    cc_tab_relayout(tc);
    return index;
}

int32_t cc_tab_set_cur_sel(CcTabCtrl *tc, int32_t index) {
    if (index < 0 || (uint32_t)index >= tc->count) {
        return -1;
    }
    int32_t prev = tc->cur_sel;
    tc->cur_sel = index;
    cc_tab_relayout(tc);
    return prev;
}

/*
 * Exact TCM_ADJUSTRECT implementation:
 *   f_larger == false: window rect -> interior display rect
 *   f_larger == true:  interior display rect -> required window rect
 * Guaranteed exact inverse across all 4 orientations (Top/Bottom/Left/Right)
 * and single/multi-row layouts.
 */
void cc_tab_adjust_rect(const CcTabCtrl *tc, bool f_larger, CcRect *rc) {
    if (rc == NULL) {
        return;
    }
    bool vertical = (tc->style & TCS_VERTICAL) != 0u;
    bool bottom_or_right = (tc->style & TCS_BOTTOM) != 0u;
    int32_t rows = (tc->row_count > 0u) ? (int32_t)tc->row_count : 1;
    int32_t strip = rows * tc->tab_height;
    int32_t bx = CC_CXEDGE * 2;
    int32_t by = CC_CYEDGE * 2;
    int32_t sign = f_larger ? -1 : 1;

    if (!vertical) {
        rc->left += sign * bx;
        rc->right -= sign * bx;
        if (!bottom_or_right) {
            rc->top += sign * (strip + by);
            rc->bottom -= sign * by;
        } else {
            rc->top += sign * by;
            rc->bottom -= sign * (strip + by);
        }
    } else {
        rc->top += sign * by;
        rc->bottom -= sign * by;
        if (!bottom_or_right) {
            rc->left += sign * (strip + bx);
            rc->right -= sign * bx;
        } else {
            rc->left += sign * bx;
            rc->right -= sign * (strip + bx);
        }
    }
}

int32_t cc_tab_hit_test(const CcTabCtrl *tc, int32_t x, int32_t y, uint32_t *out_flags) {
    for (uint32_t i = 0u; i < tc->count; i++) {
        if (cc_pt_in_rect(&tc->items[i].rect, x, y)) {
            if (out_flags != NULL) {
                *out_flags = TCHT_ONITEMLABEL;
            }
            return (int32_t)i;
        }
    }
    if (out_flags != NULL) {
        *out_flags = TCHT_NOWHERE;
    }
    return -1;
}

/* ========================================================================= */
/* 5. tooltips_class32: TTDT_INITIAL / TTDT_RESHOW / TTDT_AUTOPOP machine    */
/* ========================================================================= */

typedef enum {
    CC_TT_IDLE = 0,
    CC_TT_PENDING_INITIAL = 1,
    CC_TT_VISIBLE = 2,
    CC_TT_PENDING_RESHOW = 3,
    CC_TT_POPPED = 4
} CcTooltipState;

typedef struct {
    bool used;
    uint32_t id;
    CcRect rect;
    char text[CC_TEXT_MAX];
} CcTooltipTool;

typedef struct {
    uint32_t style;
    bool active;
    uint32_t dblclk_ms;
    uint32_t delay_initial;
    uint32_t delay_reshow;
    uint32_t delay_autopop;
    int32_t max_tip_width;

    CcTooltipState state;
    int32_t current_tool;
    uint32_t active_timer_id;
    uint64_t timer_deadline_ms;
    uint64_t last_hide_ms;
    bool has_last_hide;
    CcPoint last_mouse;
    CcRect tip_rect;

    uint32_t tool_count;
    CcTooltipTool tools[CC_MAX_TT_TOOLS];
    CcNotifyLog notify;
} CcTooltip;

void cc_tt_set_delay_time(CcTooltip *tt, uint32_t flag, int32_t duration_ms) {
    uint32_t base = (duration_ms < 0) ? tt->dblclk_ms : (uint32_t)duration_ms;
    switch (flag) {
    case TTDT_AUTOMATIC:
        tt->delay_initial = base;
        tt->delay_autopop = base * 10u;
        tt->delay_reshow = base / 5u;
        break;
    case TTDT_INITIAL:
        tt->delay_initial = (duration_ms < 0) ? tt->dblclk_ms : (uint32_t)duration_ms;
        break;
    case TTDT_AUTOPOP:
        tt->delay_autopop = (duration_ms < 0) ? (tt->dblclk_ms * 10u) : (uint32_t)duration_ms;
        break;
    case TTDT_RESHOW:
        tt->delay_reshow = (duration_ms < 0) ? (tt->dblclk_ms / 5u) : (uint32_t)duration_ms;
        break;
    default:
        break;
    }
}

uint32_t cc_tt_get_delay_time(const CcTooltip *tt, uint32_t flag) {
    switch (flag) {
    case TTDT_INITIAL:
        return tt->delay_initial;
    case TTDT_AUTOPOP:
        return tt->delay_autopop;
    case TTDT_RESHOW:
        return tt->delay_reshow;
    default:
        return tt->delay_initial;
    }
}

void cc_tt_init(CcTooltip *tt, uint32_t style, uint32_t dblclk_ms) {
    memset(tt, 0, sizeof(*tt));
    tt->style = style;
    tt->active = true;
    tt->dblclk_ms = (dblclk_ms == 0u) ? CC_TT_DEFAULT_DBLCLK_MS : dblclk_ms;
    tt->max_tip_width = -1;
    tt->state = CC_TT_IDLE;
    tt->current_tool = -1;
    cc_tt_set_delay_time(tt, TTDT_AUTOMATIC, -1);
}

bool cc_tt_add_tool(CcTooltip *tt, uint32_t id, CcRect rect, const char *text) {
    if (tt->tool_count >= CC_MAX_TT_TOOLS) {
        return false;
    }
    for (uint32_t i = 0u; i < CC_MAX_TT_TOOLS; i++) {
        if (!tt->tools[i].used) {
            tt->tools[i].used = true;
            tt->tools[i].id = id;
            tt->tools[i].rect = rect;
            cc_copy_str(tt->tools[i].text, CC_TEXT_MAX, text);
            tt->tool_count++;
            return true;
        }
    }
    return false;
}

static int32_t cc_tt_hit_test(const CcTooltip *tt, int32_t x, int32_t y) {
    for (uint32_t i = 0u; i < CC_MAX_TT_TOOLS; i++) {
        if (tt->tools[i].used && cc_pt_in_rect(&tt->tools[i].rect, x, y)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static void cc_tt_compute_tip_rect(CcTooltip *tt, int32_t tool_slot) {
    const char *text = tt->tools[tool_slot].text;
    int32_t len = (int32_t)strlen(text);
    int32_t text_w = len * CC_TT_DEFAULT_CHAR_WIDTH;
    int32_t lines = 1;
    if (tt->max_tip_width > 0 && text_w > tt->max_tip_width) {
        lines = (text_w + tt->max_tip_width - 1) / tt->max_tip_width;
        text_w = tt->max_tip_width;
    }
    int32_t w = text_w + 2 * CC_TT_MARGIN_X;
    int32_t h = lines * CC_TT_DEFAULT_LINE_HEIGHT + 2 * CC_TT_MARGIN_Y;
    tt->tip_rect.left = tt->last_mouse.x;
    tt->tip_rect.top = tt->last_mouse.y + 18;
    tt->tip_rect.right = tt->tip_rect.left + w;
    tt->tip_rect.bottom = tt->tip_rect.top + h;
}

void cc_tt_pop(CcTooltip *tt, uint64_t now_ms) {
    if (tt->state == CC_TT_VISIBLE) {
        cc_notify_push(&tt->notify, TTN_POP, tt->current_tool, 0, 0);
        tt->last_hide_ms = now_ms;
        tt->has_last_hide = true;
    }
    tt->active_timer_id = 0u;
    tt->timer_deadline_ms = 0u;
    tt->state = (tt->current_tool >= 0) ? CC_TT_POPPED : CC_TT_IDLE;
}

void cc_tt_activate(CcTooltip *tt, bool activate, uint64_t now_ms) {
    tt->active = activate;
    if (!activate) {
        cc_tt_pop(tt, now_ms);
        tt->state = CC_TT_IDLE;
        tt->current_tool = -1;
    }
}

void cc_tt_relay_event(CcTooltip *tt, uint32_t msg, int32_t x, int32_t y, uint64_t now_ms) {
    tt->last_mouse.x = x;
    tt->last_mouse.y = y;

    if (!tt->active) {
        return;
    }

    if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN) {
        cc_tt_pop(tt, now_ms);
        return;
    }

    if (msg == WM_MOUSELEAVE) {
        if (tt->state == CC_TT_VISIBLE) {
            cc_notify_push(&tt->notify, TTN_POP, tt->current_tool, 0, 0);
            tt->last_hide_ms = now_ms;
            tt->has_last_hide = true;
        }
        tt->state = CC_TT_IDLE;
        tt->current_tool = -1;
        tt->active_timer_id = 0u;
        tt->timer_deadline_ms = 0u;
        return;
    }

    if (msg != WM_MOUSEMOVE) {
        return;
    }

    int32_t hit = cc_tt_hit_test(tt, x, y);
    if (hit < 0) {
        if (tt->state == CC_TT_VISIBLE) {
            cc_notify_push(&tt->notify, TTN_POP, tt->current_tool, 0, 0);
            tt->last_hide_ms = now_ms;
            tt->has_last_hide = true;
        }
        tt->state = CC_TT_IDLE;
        tt->current_tool = -1;
        tt->active_timer_id = 0u;
        tt->timer_deadline_ms = 0u;
        return;
    }

    switch (tt->state) {
    case CC_TT_IDLE: {
        tt->current_tool = hit;
        bool within_reshow = tt->has_last_hide && (now_ms >= tt->last_hide_ms)
            && ((now_ms - tt->last_hide_ms) <= (uint64_t)tt->delay_reshow);
        if (within_reshow) {
            tt->state = CC_TT_PENDING_RESHOW;
            tt->active_timer_id = ID_TT_TIMER_RESHOW;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_reshow;
        } else {
            tt->state = CC_TT_PENDING_INITIAL;
            tt->active_timer_id = ID_TT_TIMER_INITIAL;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_initial;
        }
        break;
    }
    case CC_TT_PENDING_INITIAL:
        if (hit != tt->current_tool) {
            tt->current_tool = hit;
            tt->active_timer_id = ID_TT_TIMER_INITIAL;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_initial;
        }
        break;
    case CC_TT_VISIBLE:
        if (hit != tt->current_tool) {
            cc_notify_push(&tt->notify, TTN_POP, tt->current_tool, 0, 0);
            tt->last_hide_ms = now_ms;
            tt->has_last_hide = true;
            tt->current_tool = hit;
            tt->state = CC_TT_PENDING_RESHOW;
            tt->active_timer_id = ID_TT_TIMER_RESHOW;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_reshow;
        }
        break;
    case CC_TT_PENDING_RESHOW:
        if (hit != tt->current_tool) {
            tt->current_tool = hit;
            tt->active_timer_id = ID_TT_TIMER_RESHOW;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_reshow;
        }
        break;
    case CC_TT_POPPED:
        if (hit != tt->current_tool) {
            tt->current_tool = hit;
            tt->state = CC_TT_PENDING_RESHOW;
            tt->active_timer_id = ID_TT_TIMER_RESHOW;
            tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_reshow;
        }
        break;
    }
}

bool cc_tt_tick(CcTooltip *tt, uint64_t now_ms) {
    if (!tt->active || tt->active_timer_id == 0u || now_ms < tt->timer_deadline_ms) {
        return false;
    }

    if (tt->state == CC_TT_PENDING_INITIAL || tt->state == CC_TT_PENDING_RESHOW) {
        if (tt->current_tool < 0 || !tt->tools[tt->current_tool].used) {
            tt->state = CC_TT_IDLE;
            tt->active_timer_id = 0u;
            return false;
        }
        cc_tt_compute_tip_rect(tt, tt->current_tool);
        tt->state = CC_TT_VISIBLE;
        tt->active_timer_id = ID_TT_TIMER_AUTOPOP;
        tt->timer_deadline_ms = now_ms + (uint64_t)tt->delay_autopop;
        cc_notify_push(&tt->notify, TTN_SHOW, tt->current_tool, 0, 0);
        return true;
    }

    if (tt->state == CC_TT_VISIBLE) {
        cc_notify_push(&tt->notify, TTN_POP, tt->current_tool, 0, 0);
        tt->state = CC_TT_POPPED;
        tt->active_timer_id = 0u;
        tt->timer_deadline_ms = 0u;
        tt->last_hide_ms = now_ms;
        tt->has_last_hide = true;
        return true;
    }

    return false;
}
