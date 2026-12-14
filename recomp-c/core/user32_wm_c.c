/*
 * Reference C11 implementation of Windows XP (NT 5.1) user32.dll window manager
 * geometry, non-client hit-testing, dialog unit conversion, and popup menu
 * placement.
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 constants: WM_*, ID_*, HT*, WS_*, WS_EX_*, SM_*,
 *    SC_*, WMSZ_*, IDC_*, TPM_*, MF_*, VK_*
 *  - Exact AdjustWindowRectEx and WM_NCCALCSIZE non-client geometry
 *    (frame borders, WS_EX_CLIENTEDGE/STATICEDGE, normal/tool captions,
 *    menu bar, horizontal/vertical scrollbars, WS_EX_LEFTSCROLLBAR, sizebox)
 *  - Exact DefWindowProcW hit-testing (HTNOWHERE, HTCLIENT, HTCAPTION,
 *    HTSYSMENU, HTCLOSE, HTMAXBUTTON, HTMINBUTTON, HTHELP, HTMENU,
 *    HTHSCROLL, HTVSCROLL, HTGROWBOX, HTBORDER, and HTLEFT..HTBOTTOMRIGHT
 *    with NT 5.1 corner grab zones and RTL caption mirroring)
 *  - DefWindowProcW non-client message dispatch (WM_NCHITTEST, WM_NCCALCSIZE,
 *    WM_NCLBUTTONDOWN, WM_NCLBUTTONDBLCLK, WM_SETCURSOR, WM_GETMINMAXINFO)
 *  - Exact MulDiv (round-half-away-from-zero, 64-bit intermediate, overflow
 *    guard), GetDialogBaseUnits, font-based dialog unit derivation, and
 *    MapDialogRect
 *  - Exact TrackPopupMenuEx flip/clamp placement (alignment flags,
 *    TPM_LAYOUTRTL, TPMPARAMS exclusion rect with TPM_HORIZONTAL vs
 *    TPM_VERTICAL preference, monitor clamping, cascading submenu placement,
 *    and popup menu tracking state machine)
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Window messages (WM_*)                                                    */
/* ------------------------------------------------------------------------- */

#define WM_NULL                     0x0000u
#define WM_CREATE                   0x0001u
#define WM_DESTROY                  0x0002u
#define WM_MOVE                     0x0003u
#define WM_SIZE                     0x0005u
#define WM_ACTIVATE                 0x0006u
#define WM_SETFOCUS                 0x0007u
#define WM_KILLFOCUS                0x0008u
#define WM_CLOSE                    0x0010u
#define WM_QUIT                     0x0012u
#define WM_ERASEBKGND               0x0014u
#define WM_SHOWWINDOW               0x0018u
#define WM_SETCURSOR                0x0020u
#define WM_MOUSEACTIVATE            0x0021u
#define WM_GETMINMAXINFO            0x0024u
#define WM_WINDOWPOSCHANGING        0x0046u
#define WM_WINDOWPOSCHANGED         0x0047u
#define WM_CONTEXTMENU              0x007Bu
#define WM_NCCREATE                 0x0081u
#define WM_NCDESTROY                0x0082u
#define WM_NCCALCSIZE               0x0083u
#define WM_NCHITTEST                0x0084u
#define WM_NCPAINT                  0x0085u
#define WM_NCACTIVATE               0x0086u
#define WM_NCMOUSEMOVE              0x00A0u
#define WM_NCLBUTTONDOWN            0x00A1u
#define WM_NCLBUTTONUP              0x00A2u
#define WM_NCLBUTTONDBLCLK          0x00A3u
#define WM_NCRBUTTONDOWN            0x00A4u
#define WM_NCRBUTTONUP              0x00A5u
#define WM_KEYDOWN                  0x0100u
#define WM_COMMAND                  0x0111u
#define WM_SYSCOMMAND               0x0112u
#define WM_INITMENU                 0x0116u
#define WM_INITMENUPOPUP            0x0117u
#define WM_MENUSELECT               0x011Fu
#define WM_MOUSEMOVE                0x0200u
#define WM_LBUTTONDOWN              0x0201u
#define WM_LBUTTONUP                0x0202u
#define WM_RBUTTONDOWN              0x0204u
#define WM_RBUTTONUP                0x0205u
#define WM_ENTERMENULOOP            0x0211u
#define WM_EXITMENULOOP             0x0212u
#define WM_SIZING                   0x0214u
#define WM_CAPTURECHANGED           0x0215u
#define WM_MOVING                   0x0216u
#define WM_ENTERSIZEMOVE            0x0231u
#define WM_EXITSIZEMOVE             0x0232u

/* ------------------------------------------------------------------------- */
/* Standard Win32 dialog IDs and internal window manager IDs (ID_*)          */
/* ------------------------------------------------------------------------- */

#define ID_OK                       1u
#define ID_CANCEL                   2u
#define ID_ABORT                    3u
#define ID_RETRY                    4u
#define ID_IGNORE                   5u
#define ID_YES                      6u
#define ID_NO                       7u
#define ID_CLOSE                    8u
#define ID_HELP                     9u

#define ID_NC_NONE                  0u
#define ID_NC_SYSMENU               100u
#define ID_NC_MINIMIZE              101u
#define ID_NC_MAXIMIZE              102u
#define ID_NC_CLOSE                 103u
#define ID_NC_HELP                  104u
#define ID_NC_MENUBAR               105u
#define ID_NC_HSCROLL               106u
#define ID_NC_VSCROLL               107u
#define ID_NC_SIZEBOX               108u
#define ID_MENU_POPUP_ROOT          200u
#define ID_MENU_SUBMENU_TIMER       201u

/* ------------------------------------------------------------------------- */
/* Non-client hit-test codes (HT*)                                           */
/* ------------------------------------------------------------------------- */

#define HTERROR                     (-2)
#define HTTRANSPARENT               (-1)
#define HTNOWHERE                   0
#define HTCLIENT                    1
#define HTCAPTION                   2
#define HTSYSMENU                   3
#define HTGROWBOX                   4
#define HTSIZE                      HTGROWBOX
#define HTMENU                      5
#define HTHSCROLL                   6
#define HTVSCROLL                   7
#define HTMINBUTTON                 8
#define HTREDUCE                    HTMINBUTTON
#define HTMAXBUTTON                 9
#define HTZOOM                      HTMAXBUTTON
#define HTLEFT                      10
#define HTRIGHT                     11
#define HTTOP                       12
#define HTTOPLEFT                   13
#define HTTOPRIGHT                  14
#define HTBOTTOM                    15
#define HTBOTTOMLEFT                16
#define HTBOTTOMRIGHT               17
#define HTBORDER                    18
#define HTOBJECT                    19
#define HTCLOSE                     20
#define HTHELP                      21

/* ------------------------------------------------------------------------- */
/* Window styles (WS_*) and extended styles (WS_EX_*)                        */
/* ------------------------------------------------------------------------- */

#define WS_OVERLAPPED               0x00000000u
#define WS_POPUP                    0x80000000u
#define WS_CHILD                    0x40000000u
#define WS_MINIMIZE                 0x20000000u
#define WS_VISIBLE                  0x10000000u
#define WS_DISABLED                 0x08000000u
#define WS_CLIPSIBLINGS             0x04000000u
#define WS_CLIPCHILDREN             0x02000000u
#define WS_MAXIMIZE                 0x01000000u
#define WS_CAPTION                  0x00C00000u
#define WS_BORDER                   0x00800000u
#define WS_DLGFRAME                 0x00400000u
#define WS_VSCROLL                  0x00200000u
#define WS_HSCROLL                  0x00100000u
#define WS_SYSMENU                  0x00080000u
#define WS_THICKFRAME               0x00040000u
#define WS_SIZEBOX                  WS_THICKFRAME
#define WS_MINIMIZEBOX              0x00020000u
#define WS_MAXIMIZEBOX              0x00010000u

#define WS_OVERLAPPEDWINDOW         (WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | \
                                     WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)
#define WS_POPUPWINDOW              (WS_POPUP | WS_BORDER | WS_SYSMENU)

#define WS_EX_DLGMODALFRAME         0x00000001u
#define WS_EX_NOPARENTNOTIFY        0x00000004u
#define WS_EX_TOPMOST               0x00000008u
#define WS_EX_TOOLWINDOW            0x00000080u
#define WS_EX_WINDOWEDGE            0x00000100u
#define WS_EX_CLIENTEDGE            0x00000200u
#define WS_EX_CONTEXTHELP           0x00000400u
#define WS_EX_RIGHT                 0x00001000u
#define WS_EX_RTLREADING            0x00002000u
#define WS_EX_LEFTSCROLLBAR         0x00004000u
#define WS_EX_CONTROLPARENT         0x00010000u
#define WS_EX_STATICEDGE            0x00020000u
#define WS_EX_APPWINDOW             0x00040000u
#define WS_EX_OVERLAPPEDWINDOW      (WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE)
#define WS_EX_PALETTEWINDOW         (WS_EX_WINDOWEDGE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST)
#define WS_EX_LAYOUTRTL             0x00400000u

/* ------------------------------------------------------------------------- */
/* System metrics (SM_*) and NT 5.1 Classic defaults                         */
/* ------------------------------------------------------------------------- */

#define SM_CXVSCROLL                2u
#define SM_CYHSCROLL                3u
#define SM_CYCAPTION                4u
#define SM_CXBORDER                 5u
#define SM_CYBORDER                 6u
#define SM_CXFIXEDFRAME             7u
#define SM_CYFIXEDFRAME             8u
#define SM_CYMENU                   15u
#define SM_CXMIN                    28u
#define SM_CYMIN                    29u
#define SM_CXSIZE                   30u
#define SM_CYSIZE                   31u
#define SM_CXSIZEFRAME              32u
#define SM_CYSIZEFRAME              33u
#define SM_CXMINTRACK               34u
#define SM_CYMINTRACK               35u
#define SM_CXEDGE                   45u
#define SM_CYEDGE                   46u
#define SM_CXSMICON                 49u
#define SM_CYSMICON                 50u
#define SM_CYSMCAPTION              51u
#define SM_CXSMSIZE                 52u
#define SM_CYSMSIZE                 53u
#define SM_CXMAXTRACK               59u
#define SM_CYMAXTRACK               60u

/* ------------------------------------------------------------------------- */
/* System commands (SC_*), sizing edges (WMSZ_*), and cursor IDs (IDC_*)     */
/* ------------------------------------------------------------------------- */

#define SC_SIZE                     0xF000u
#define SC_MOVE                     0xF010u
#define SC_MINIMIZE                 0xF020u
#define SC_MAXIMIZE                 0xF030u
#define SC_CLOSE                    0xF060u
#define SC_VSCROLL                  0xF070u
#define SC_HSCROLL                  0xF080u
#define SC_MOUSEMENU                0xF090u
#define SC_KEYMENU                  0xF100u
#define SC_RESTORE                  0xF120u
#define SC_CONTEXTHELP              0xF180u

#define WMSZ_LEFT                   1u
#define WMSZ_RIGHT                  2u
#define WMSZ_TOP                    3u
#define WMSZ_TOPLEFT                4u
#define WMSZ_TOPRIGHT               5u
#define WMSZ_BOTTOM                 6u
#define WMSZ_BOTTOMLEFT             7u
#define WMSZ_BOTTOMRIGHT            8u

#define IDC_ARROW                   32512u
#define IDC_SIZENWSE                32642u
#define IDC_SIZENESW                32643u
#define IDC_SIZEWE                  32644u
#define IDC_SIZENS                  32645u
#define IDC_SIZEALL                 32646u

/* ------------------------------------------------------------------------- */
/* TrackPopupMenuEx flags (TPM_*), menu item flags (MF_*), virtual keys      */
/* ------------------------------------------------------------------------- */

#define TPM_LEFTBUTTON              0x0000u
#define TPM_RECURSE                 0x0001u
#define TPM_RIGHTBUTTON             0x0002u
#define TPM_LEFTALIGN               0x0000u
#define TPM_CENTERALIGN             0x0004u
#define TPM_RIGHTALIGN              0x0008u
#define TPM_TOPALIGN                0x0000u
#define TPM_VCENTERALIGN            0x0010u
#define TPM_BOTTOMALIGN             0x0020u
#define TPM_HORIZONTAL              0x0000u
#define TPM_VERTICAL                0x0040u
#define TPM_NONOTIFY                0x0080u
#define TPM_RETURNCMD               0x0100u
#define TPM_HORPOSANIMATION         0x0400u
#define TPM_HORNEGANIMATION         0x0800u
#define TPM_VERPOSANIMATION         0x1000u
#define TPM_VERNEGANIMATION         0x2000u
#define TPM_NOANIMATION             0x4000u
#define TPM_LAYOUTRTL               0x8000u

#define MF_ENABLED                  0x0000u
#define MF_GRAYED                   0x0001u
#define MF_DISABLED                 0x0002u
#define MF_POPUP                    0x0010u
#define MF_SEPARATOR                0x0800u

#define VK_RETURN                   0x0Du
#define VK_ESCAPE                   0x1Bu
#define VK_LEFT                     0x25u
#define VK_UP                       0x26u
#define VK_RIGHT                    0x27u
#define VK_DOWN                     0x28u

#define USER32_MAX_MENU_ITEMS       64u
#define USER32_MAX_MENU_DEPTH       8u
#define USER32_SUBMENU_OVERLAP_X    3
#define USER32_MENU_BORDER_Y        3

/* ------------------------------------------------------------------------- */
/* Core Win32 geometry and configuration structures                          */
/* ------------------------------------------------------------------------- */

typedef struct {
    int32_t x;
    int32_t y;
} U32Point;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} U32Rect;

typedef struct {
    int32_t cx_border;
    int32_t cy_border;
    int32_t cx_edge;
    int32_t cy_edge;
    int32_t cx_fixedframe;
    int32_t cy_fixedframe;
    int32_t cx_sizeframe;
    int32_t cy_sizeframe;
    int32_t cy_caption;
    int32_t cy_smcaption;
    int32_t cx_size;
    int32_t cy_size;
    int32_t cx_smsize;
    int32_t cy_smsize;
    int32_t cy_menu;
    int32_t cx_vscroll;
    int32_t cy_hscroll;
    int32_t cx_min;
    int32_t cy_min;
    int32_t cx_mintrack;
    int32_t cy_mintrack;
} U32Metrics;

typedef struct {
    U32Rect window_rect;
    uint32_t style;
    uint32_t ex_style;
    bool has_menu;
    int32_t menu_lines;
    bool has_hscroll;
    bool has_vscroll;
} U32WindowSpec;

typedef struct {
    int32_t frame_x;
    int32_t frame_y;
    int32_t client_border_x;
    int32_t client_border_y;
    bool has_caption;
    bool has_menu;
    bool has_hscroll;
    bool has_vscroll;
    bool has_sizebox;
    U32Rect caption_rect;
    U32Rect menu_rect;
    U32Rect vscroll_rect;
    U32Rect hscroll_rect;
    U32Rect sizebox_rect;
    U32Rect client_rect;
} U32NonClientLayout;

typedef struct {
    U32Point pt_reserved;
    U32Point pt_max_size;
    U32Point pt_max_position;
    U32Point pt_min_track_size;
    U32Point pt_max_track_size;
} U32MinMaxInfo;

typedef struct {
    uint32_t sys_command;
    uint32_t cursor_id;
    int32_t hit_test;
    bool handled;
} U32DefProcAction;

typedef struct {
    uint32_t cb_size;
    U32Rect rc_exclude;
} U32TpmParams;

typedef struct {
    U32Rect menu_rect;
    bool flipped_h;
    bool flipped_v;
    bool clamped_h;
    bool clamped_v;
    bool avoided_exclude;
} U32PopupPlacement;

typedef struct {
    uint32_t cmd_id;
    uint32_t flags;
    int32_t height;
    int32_t submenu_index;
} U32PopupMenuItem;

typedef struct {
    U32PopupMenuItem items[USER32_MAX_MENU_ITEMS];
    uint32_t item_count;
    int32_t width;
    int32_t selected_index;
    U32Rect screen_rect;
} U32PopupMenuLevel;

typedef struct {
    U32PopupMenuLevel levels[USER32_MAX_MENU_DEPTH];
    uint32_t depth;
    uint32_t flags;
    bool active;
    bool dismissed;
    uint32_t result_cmd;
} U32PopupMenuTracker;

/* ------------------------------------------------------------------------- */
/* Small integer and geometry helpers                                        */
/* ------------------------------------------------------------------------- */

static int32_t u32_min_i32(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static int32_t u32_max_i32(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static int32_t u32_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static int16_t u32_loword_i16(uint32_t lparam) {
    return (int16_t)(lparam & 0xFFFFu);
}

static int16_t u32_hiword_i16(uint32_t lparam) {
    return (int16_t)((lparam >> 16) & 0xFFFFu);
}

uint32_t u32_make_lparam(int32_t x, int32_t y) {
    return ((uint32_t)(uint16_t)(int16_t)x) |
           (((uint32_t)(uint16_t)(int16_t)y) << 16);
}

bool u32_rect_is_empty(U32Rect r) {
    return r.left >= r.right || r.top >= r.bottom;
}

bool u32_pt_in_rect(U32Rect r, U32Point pt) {
    return pt.x >= r.left && pt.x < r.right && pt.y >= r.top && pt.y < r.bottom;
}

bool u32_rects_intersect(U32Rect a, U32Rect b) {
    if (u32_rect_is_empty(a) || u32_rect_is_empty(b)) {
        return false;
    }
    return a.left < b.right && a.right > b.left &&
           a.top < b.bottom && a.bottom > b.top;
}

U32Rect u32_rect_intersect(U32Rect a, U32Rect b) {
    U32Rect out;
    out.left = u32_max_i32(a.left, b.left);
    out.top = u32_max_i32(a.top, b.top);
    out.right = u32_min_i32(a.right, b.right);
    out.bottom = u32_min_i32(a.bottom, b.bottom);
    if (out.left >= out.right || out.top >= out.bottom) {
        out.left = 0;
        out.top = 0;
        out.right = 0;
        out.bottom = 0;
    }
    return out;
}

/* ------------------------------------------------------------------------- */
/* Default NT 5.1 system metrics                                             */
/* ------------------------------------------------------------------------- */

U32Metrics u32_metrics_xp_classic(void) {
    U32Metrics m;
    m.cx_border = 1;
    m.cy_border = 1;
    m.cx_edge = 2;
    m.cy_edge = 2;
    m.cx_fixedframe = 3;
    m.cy_fixedframe = 3;
    m.cx_sizeframe = 4;
    m.cy_sizeframe = 4;
    m.cy_caption = 19;
    m.cy_smcaption = 16;
    m.cx_size = 18;
    m.cy_size = 18;
    m.cx_smsize = 15;
    m.cy_smsize = 15;
    m.cy_menu = 19;
    m.cx_vscroll = 16;
    m.cy_hscroll = 16;
    m.cx_min = 112;
    m.cy_min = 27;
    m.cx_mintrack = 112;
    m.cy_mintrack = 27;
    return m;
}

U32Metrics u32_metrics_xp_luna(void) {
    U32Metrics m = u32_metrics_xp_classic();
    m.cy_caption = 25;
    m.cy_smcaption = 18;
    m.cx_size = 25;
    m.cy_size = 25;
    m.cx_smsize = 17;
    m.cy_smsize = 17;
    m.cy_min = 34;
    m.cy_mintrack = 34;
    return m;
}

/* ------------------------------------------------------------------------- */
/* Border calculation, AdjustWindowRectEx, and WM_NCCALCSIZE                 */
/* ------------------------------------------------------------------------- */

void u32_calc_window_borders(
    uint32_t style,
    uint32_t ex_style,
    const U32Metrics *metrics,
    int32_t *out_frame_x,
    int32_t *out_frame_y,
    int32_t *out_client_x,
    int32_t *out_client_y
) {
    int32_t fx = 0;
    int32_t fy = 0;
    int32_t cx = 0;
    int32_t cy = 0;

    /*
     * NT 5.1 outer frame precedence:
     *  - WS_THICKFRAME uses SM_CXSIZEFRAME / SM_CYSIZEFRAME (4 px Classic)
     *  - WS_DLGFRAME (including WS_CAPTION) or WS_EX_DLGMODALFRAME uses
     *    SM_CXFIXEDFRAME / SM_CYFIXEDFRAME (3 px Classic)
     *  - WS_EX_WINDOWEDGE alone uses SM_CXEDGE / SM_CYEDGE (2 px Classic)
     *  - WS_BORDER alone uses SM_CXBORDER / SM_CYBORDER (1 px Classic)
     */
    if ((style & WS_THICKFRAME) != 0u) {
        fx = metrics->cx_sizeframe;
        fy = metrics->cy_sizeframe;
    } else if ((style & WS_DLGFRAME) != 0u || (ex_style & WS_EX_DLGMODALFRAME) != 0u) {
        fx = metrics->cx_fixedframe;
        fy = metrics->cy_fixedframe;
    } else if ((ex_style & WS_EX_WINDOWEDGE) != 0u) {
        fx = metrics->cx_edge;
        fy = metrics->cy_edge;
    } else if ((style & WS_BORDER) != 0u) {
        fx = metrics->cx_border;
        fy = metrics->cy_border;
    }

    if ((ex_style & WS_EX_CLIENTEDGE) != 0u) {
        cx += metrics->cx_edge;
        cy += metrics->cy_edge;
    }
    if ((ex_style & WS_EX_STATICEDGE) != 0u) {
        cx += metrics->cx_border;
        cy += metrics->cy_border;
    }

    if (out_frame_x != NULL) {
        *out_frame_x = fx;
    }
    if (out_frame_y != NULL) {
        *out_frame_y = fy;
    }
    if (out_client_x != NULL) {
        *out_client_x = cx;
    }
    if (out_client_y != NULL) {
        *out_client_y = cy;
    }
}

bool u32_adjust_window_rect_ex(
    U32Rect *rect,
    uint32_t style,
    bool has_menu,
    uint32_t ex_style,
    const U32Metrics *metrics
) {
    int32_t fx = 0;
    int32_t fy = 0;
    int32_t cx = 0;
    int32_t cy = 0;

    if (rect == NULL || metrics == NULL) {
        return false;
    }

    /*
     * Win32 AdjustWindowRectEx adds the caption height when both WS_BORDER
     * and WS_DLGFRAME (i.e. WS_CAPTION) are present, adds single-line menu
     * bar height when has_menu is true, and inflates by outer + client edges.
     * Scrollbars are not included in AdjustWindowRectEx.
     */
    if (has_menu) {
        rect->top -= metrics->cy_menu;
    }

    if ((style & WS_CAPTION) == WS_CAPTION) {
        int32_t cap_h = (ex_style & WS_EX_TOOLWINDOW) != 0u
                            ? metrics->cy_smcaption
                            : metrics->cy_caption;
        rect->top -= cap_h;
    }

    u32_calc_window_borders(style, ex_style, metrics, &fx, &fy, &cx, &cy);
    rect->left -= (fx + cx);
    rect->right += (fx + cx);
    rect->top -= (fy + cy);
    rect->bottom += (fy + cy);
    return true;
}

U32NonClientLayout u32_calc_non_client_layout(
    const U32WindowSpec *spec,
    const U32Metrics *metrics
) {
    U32NonClientLayout lay;
    memset(&lay, 0, sizeof(lay));

    if (spec == NULL || metrics == NULL) {
        return lay;
    }

    u32_calc_window_borders(
        spec->style,
        spec->ex_style,
        metrics,
        &lay.frame_x,
        &lay.frame_y,
        &lay.client_border_x,
        &lay.client_border_y
    );

    U32Rect wr = spec->window_rect;
    int32_t inner_left = wr.left + lay.frame_x;
    int32_t inner_right = wr.right - lay.frame_x;
    int32_t inner_top = wr.top + lay.frame_y;
    int32_t inner_bottom = wr.bottom - lay.frame_y;

    if (inner_left > inner_right) {
        inner_right = inner_left;
    }
    if (inner_top > inner_bottom) {
        inner_bottom = inner_top;
    }

    bool is_minimized = (spec->style & WS_MINIMIZE) != 0u;

    if ((spec->style & WS_CAPTION) == WS_CAPTION) {
        int32_t cap_h = (spec->ex_style & WS_EX_TOOLWINDOW) != 0u
                            ? metrics->cy_smcaption
                            : metrics->cy_caption;
        lay.has_caption = true;
        lay.caption_rect.left = inner_left;
        lay.caption_rect.right = inner_right;
        lay.caption_rect.top = inner_top;
        lay.caption_rect.bottom = u32_min_i32(inner_top + cap_h, inner_bottom);
        inner_top = lay.caption_rect.bottom;
    }

    if (spec->has_menu && (spec->style & WS_CHILD) == 0u && !is_minimized) {
        int32_t lines = spec->menu_lines > 0 ? spec->menu_lines : 1;
        int32_t menu_h = metrics->cy_menu * lines;
        lay.has_menu = true;
        lay.menu_rect.left = inner_left;
        lay.menu_rect.right = inner_right;
        lay.menu_rect.top = inner_top;
        lay.menu_rect.bottom = u32_min_i32(inner_top + menu_h, inner_bottom);
        inner_top = lay.menu_rect.bottom;
    }

    int32_t c_left = inner_left + lay.client_border_x;
    int32_t c_right = inner_right - lay.client_border_x;
    int32_t c_top = inner_top + lay.client_border_y;
    int32_t c_bottom = inner_bottom - lay.client_border_y;

    if (c_left > c_right) {
        c_right = c_left;
    }
    if (c_top > c_bottom) {
        c_bottom = c_top;
    }

    bool want_vscroll = !is_minimized &&
                        (((spec->style & WS_VSCROLL) != 0u) || spec->has_vscroll);
    bool want_hscroll = !is_minimized &&
                        (((spec->style & WS_HSCROLL) != 0u) || spec->has_hscroll);

    if (want_vscroll && (c_right - c_left) >= metrics->cx_vscroll) {
        lay.has_vscroll = true;
    }
    if (want_hscroll && (c_bottom - c_top) >= metrics->cy_hscroll) {
        lay.has_hscroll = true;
    }

    bool left_vscroll = (spec->ex_style & WS_EX_LEFTSCROLLBAR) != 0u;
    if ((spec->ex_style & WS_EX_LAYOUTRTL) != 0u) {
        left_vscroll = !left_vscroll;
    }

    int32_t sb_bottom = lay.has_hscroll ? (c_bottom - metrics->cy_hscroll) : c_bottom;

    if (lay.has_vscroll) {
        if (left_vscroll) {
            lay.vscroll_rect.left = c_left;
            lay.vscroll_rect.right = c_left + metrics->cx_vscroll;
            lay.vscroll_rect.top = c_top;
            lay.vscroll_rect.bottom = sb_bottom;
            c_left += metrics->cx_vscroll;
        } else {
            lay.vscroll_rect.left = c_right - metrics->cx_vscroll;
            lay.vscroll_rect.right = c_right;
            lay.vscroll_rect.top = c_top;
            lay.vscroll_rect.bottom = sb_bottom;
            c_right -= metrics->cx_vscroll;
        }
    }

    if (lay.has_hscroll) {
        lay.hscroll_rect.left = c_left;
        lay.hscroll_rect.right = c_right;
        lay.hscroll_rect.top = c_bottom - metrics->cy_hscroll;
        lay.hscroll_rect.bottom = c_bottom;
        c_bottom -= metrics->cy_hscroll;
    }

    if (lay.has_vscroll && lay.has_hscroll) {
        lay.has_sizebox = true;
        lay.sizebox_rect.left = lay.vscroll_rect.left;
        lay.sizebox_rect.right = lay.vscroll_rect.right;
        lay.sizebox_rect.top = lay.hscroll_rect.top;
        lay.sizebox_rect.bottom = lay.hscroll_rect.bottom;
    }

    lay.client_rect.left = c_left;
    lay.client_rect.top = c_top;
    lay.client_rect.right = c_right;
    lay.client_rect.bottom = c_bottom;
    return lay;
}

/* ------------------------------------------------------------------------- */
/* Exact DefWindowProcW hit-testing (WM_NCHITTEST)                           */
/* ------------------------------------------------------------------------- */

static int32_t u32_hittest_caption(
    const U32WindowSpec *spec,
    const U32Metrics *metrics,
    U32Rect cap,
    U32Point pt
) {
    bool is_tool = (spec->ex_style & WS_EX_TOOLWINDOW) != 0u;
    bool is_rtl = (spec->ex_style & WS_EX_LAYOUTRTL) != 0u;
    bool has_sysmenu = (spec->style & WS_SYSMENU) != 0u;
    bool has_minbox = (spec->style & WS_MINIMIZEBOX) != 0u;
    bool has_maxbox = (spec->style & WS_MAXIMIZEBOX) != 0u;
    bool has_help = (spec->ex_style & WS_EX_CONTEXTHELP) != 0u;
    int32_t btn_w = is_tool ? metrics->cx_smsize : metrics->cx_size;

    /* Mirror x into logical LTR coordinates relative to cap.left when RTL. */
    int32_t rel_x = is_rtl ? (cap.right - 1 - pt.x) : (pt.x - cap.left);
    int32_t cap_w = cap.right - cap.left;
    if (rel_x < 0 || rel_x >= cap_w) {
        return HTCAPTION;
    }

    int32_t left_edge = 0;
    int32_t right_edge = cap_w;

    /* System menu icon on the leading side (omitted on tool and modal dialogs). */
    bool has_sysicon = has_sysmenu && !is_tool &&
                       ((spec->ex_style & WS_EX_DLGMODALFRAME) == 0u);
    if (has_sysicon) {
        if (rel_x < left_edge + btn_w) {
            return HTSYSMENU;
        }
        left_edge += btn_w;
    }

    /* Trailing caption buttons scanned from outer trailing edge inward. */
    if (has_sysmenu) {
        if (right_edge - btn_w >= left_edge) {
            if (rel_x >= right_edge - btn_w && rel_x < right_edge) {
                return HTCLOSE;
            }
            right_edge -= btn_w;
        }

        if (!is_tool) {
            if (has_minbox || has_maxbox) {
                /* NT 5.1 always reserves both max and min slots when either exists. */
                if (right_edge - btn_w >= left_edge) {
                    if (rel_x >= right_edge - btn_w && rel_x < right_edge) {
                        return has_maxbox ? HTMAXBUTTON : HTCAPTION;
                    }
                    right_edge -= btn_w;
                }
                if (right_edge - btn_w >= left_edge) {
                    if (rel_x >= right_edge - btn_w && rel_x < right_edge) {
                        return has_minbox ? HTMINBUTTON : HTCAPTION;
                    }
                    right_edge -= btn_w;
                }
            } else if (has_help) {
                if (right_edge - btn_w >= left_edge) {
                    if (rel_x >= right_edge - btn_w && rel_x < right_edge) {
                        return HTHELP;
                    }
                    right_edge -= btn_w;
                }
            }
        }
    }

    return HTCAPTION;
}

int32_t u32_def_window_proc_nchittest(
    const U32WindowSpec *spec,
    const U32Metrics *metrics,
    U32Point pt
) {
    if (spec == NULL || metrics == NULL) {
        return HTNOWHERE;
    }

    U32Rect wr = spec->window_rect;
    if (!u32_pt_in_rect(wr, pt)) {
        return HTNOWHERE;
    }

    U32NonClientLayout lay = u32_calc_non_client_layout(spec, metrics);
    bool is_minimized = (spec->style & WS_MINIMIZE) != 0u;
    bool is_maximized = (spec->style & WS_MAXIMIZE) != 0u;

    /* Minimized windows expose only caption buttons and HTCAPTION. */
    if (is_minimized) {
        if (lay.has_caption && u32_pt_in_rect(lay.caption_rect, pt)) {
            return u32_hittest_caption(spec, metrics, lay.caption_rect, pt);
        }
        return HTCAPTION;
    }

    /* Fast path: inside client area. */
    if (u32_pt_in_rect(lay.client_rect, pt)) {
        return HTCLIENT;
    }

    /* Outer window frame ring. */
    int32_t bx = lay.frame_x;
    int32_t by = lay.frame_y;
    bool in_left = pt.x < wr.left + bx;
    bool in_right = pt.x >= wr.right - bx;
    bool in_top = pt.y < wr.top + by;
    bool in_bottom = pt.y >= wr.bottom - by;

    if (in_left || in_right || in_top || in_bottom) {
        bool resizable = ((spec->style & WS_THICKFRAME) != 0u) && !is_maximized;
        if (!resizable) {
            return HTBORDER;
        }

        bool is_tool = (spec->ex_style & WS_EX_TOOLWINDOW) != 0u;
        int32_t w = wr.right - wr.left;
        int32_t h = wr.bottom - wr.top;
        int32_t corner_x = u32_min_i32(
            u32_max_i32(bx, is_tool ? metrics->cx_smsize : metrics->cx_size),
            w / 2
        );
        int32_t corner_y = u32_min_i32(
            u32_max_i32(by, is_tool ? metrics->cy_smsize : metrics->cy_size),
            h / 2
        );

        bool near_left = pt.x < wr.left + corner_x;
        bool near_right = pt.x >= wr.right - corner_x;
        bool near_top = pt.y < wr.top + corner_y;
        bool near_bottom = pt.y >= wr.bottom - corner_y;

        if (in_top) {
            if (near_left) {
                return HTTOPLEFT;
            }
            if (near_right) {
                return HTTOPRIGHT;
            }
            return HTTOP;
        }
        if (in_bottom) {
            if (near_left) {
                return HTBOTTOMLEFT;
            }
            if (near_right) {
                return HTBOTTOMRIGHT;
            }
            return HTBOTTOM;
        }
        if (in_left) {
            if (near_top) {
                return HTTOPLEFT;
            }
            if (near_bottom) {
                return HTBOTTOMLEFT;
            }
            return HTLEFT;
        }
        /* in_right */
        if (near_top) {
            return HTTOPRIGHT;
        }
        if (near_bottom) {
            return HTBOTTOMRIGHT;
        }
        return HTRIGHT;
    }

    if (lay.has_caption && u32_pt_in_rect(lay.caption_rect, pt)) {
        return u32_hittest_caption(spec, metrics, lay.caption_rect, pt);
    }

    if (lay.has_menu && u32_pt_in_rect(lay.menu_rect, pt)) {
        return HTMENU;
    }

    if (lay.has_vscroll && u32_pt_in_rect(lay.vscroll_rect, pt)) {
        return HTVSCROLL;
    }

    if (lay.has_hscroll && u32_pt_in_rect(lay.hscroll_rect, pt)) {
        return HTHSCROLL;
    }

    if (lay.has_sizebox && u32_pt_in_rect(lay.sizebox_rect, pt)) {
        if ((spec->style & WS_THICKFRAME) != 0u && !is_maximized) {
            return HTGROWBOX;
        }
        return HTNOWHERE;
    }

    return HTBORDER;
}

/* ------------------------------------------------------------------------- */
/* DefWindowProcW message dispatch helpers                                   */
/* ------------------------------------------------------------------------- */

uint32_t u32_hittest_to_cursor(int32_t ht) {
    switch (ht) {
        case HTLEFT:
        case HTRIGHT:
            return IDC_SIZEWE;
        case HTTOP:
        case HTBOTTOM:
            return IDC_SIZENS;
        case HTTOPLEFT:
        case HTBOTTOMRIGHT:
            return IDC_SIZENWSE;
        case HTTOPRIGHT:
        case HTBOTTOMLEFT:
            return IDC_SIZENESW;
        default:
            return IDC_ARROW;
    }
}

uint32_t u32_hittest_to_syscommand(int32_t ht, uint32_t style) {
    switch (ht) {
        case HTCAPTION:
            return SC_MOVE;
        case HTSYSMENU:
            return SC_MOUSEMENU;
        case HTCLOSE:
            return SC_CLOSE;
        case HTMINBUTTON:
            return (style & WS_MINIMIZE) != 0u ? SC_RESTORE : SC_MINIMIZE;
        case HTMAXBUTTON:
            return (style & WS_MAXIMIZE) != 0u ? SC_RESTORE : SC_MAXIMIZE;
        case HTHELP:
            return SC_CONTEXTHELP;
        case HTHSCROLL:
            return SC_HSCROLL;
        case HTVSCROLL:
            return SC_VSCROLL;
        case HTLEFT:
            return SC_SIZE + WMSZ_LEFT;
        case HTRIGHT:
            return SC_SIZE + WMSZ_RIGHT;
        case HTTOP:
            return SC_SIZE + WMSZ_TOP;
        case HTTOPLEFT:
            return SC_SIZE + WMSZ_TOPLEFT;
        case HTTOPRIGHT:
            return SC_SIZE + WMSZ_TOPRIGHT;
        case HTBOTTOM:
            return SC_SIZE + WMSZ_BOTTOM;
        case HTBOTTOMLEFT:
            return SC_SIZE + WMSZ_BOTTOMLEFT;
        case HTBOTTOMRIGHT:
        case HTGROWBOX:
            return SC_SIZE + WMSZ_BOTTOMRIGHT;
        default:
            return 0u;
    }
}

U32MinMaxInfo u32_def_get_minmax_info(
    const U32WindowSpec *spec,
    const U32Metrics *metrics,
    U32Rect work_area
) {
    U32MinMaxInfo mmi;
    memset(&mmi, 0, sizeof(mmi));
    if (spec == NULL || metrics == NULL) {
        return mmi;
    }

    int32_t fx = 0;
    int32_t fy = 0;
    u32_calc_window_borders(spec->style, spec->ex_style, metrics, &fx, &fy, NULL, NULL);

    int32_t work_w = work_area.right - work_area.left;
    int32_t work_h = work_area.bottom - work_area.top;

    mmi.pt_max_position.x = -fx;
    mmi.pt_max_position.y = -fy;
    mmi.pt_max_size.x = work_w + 2 * fx;
    mmi.pt_max_size.y = work_h + 2 * fy;

    if ((spec->style & WS_THICKFRAME) != 0u) {
        mmi.pt_min_track_size.x = metrics->cx_mintrack;
        mmi.pt_min_track_size.y = metrics->cy_mintrack;
    } else {
        mmi.pt_min_track_size.x = 2 * fx;
        mmi.pt_min_track_size.y = 2 * fy;
    }
    mmi.pt_max_track_size.x = work_w + 2 * metrics->cx_sizeframe + 4;
    mmi.pt_max_track_size.y = work_h + 2 * metrics->cy_sizeframe + 4;
    return mmi;
}

U32DefProcAction u32_def_window_proc_dispatch(
    const U32WindowSpec *spec,
    const U32Metrics *metrics,
    uint32_t msg,
    uint32_t wparam,
    uint32_t lparam
) {
    U32DefProcAction act;
    memset(&act, 0, sizeof(act));

    if (spec == NULL || metrics == NULL) {
        return act;
    }

    switch (msg) {
        case WM_NCHITTEST: {
            U32Point pt;
            pt.x = (int32_t)u32_loword_i16(lparam);
            pt.y = (int32_t)u32_hiword_i16(lparam);
            act.hit_test = u32_def_window_proc_nchittest(spec, metrics, pt);
            act.handled = true;
            break;
        }
        case WM_NCLBUTTONDOWN: {
            int32_t ht = (int32_t)(int16_t)(wparam & 0xFFFFu);
            act.hit_test = ht;
            act.sys_command = u32_hittest_to_syscommand(ht, spec->style);
            act.handled = (act.sys_command != 0u);
            break;
        }
        case WM_NCLBUTTONDBLCLK: {
            int32_t ht = (int32_t)(int16_t)(wparam & 0xFFFFu);
            act.hit_test = ht;
            if (ht == HTCAPTION && (spec->style & WS_MAXIMIZEBOX) != 0u) {
                act.sys_command = (spec->style & WS_MAXIMIZE) != 0u ? SC_RESTORE : SC_MAXIMIZE;
                act.handled = true;
            } else if (ht == HTSYSMENU && (spec->style & WS_SYSMENU) != 0u) {
                act.sys_command = SC_CLOSE;
                act.handled = true;
            }
            break;
        }
        case WM_SETCURSOR: {
            int32_t ht = (int32_t)u32_loword_i16(lparam);
            act.hit_test = ht;
            act.cursor_id = u32_hittest_to_cursor(ht);
            act.handled = true;
            break;
        }
        default:
            break;
    }

    return act;
}

/* ------------------------------------------------------------------------- */
/* MulDiv, GetDialogBaseUnits, and MapDialogRect                             */
/* ------------------------------------------------------------------------- */

int32_t u32_mul_div(int32_t number, int32_t numerator, int32_t denominator) {
    if (denominator == 0) {
        return -1;
    }

    int64_t prod = (int64_t)number * (int64_t)numerator;
    int64_t den = (int64_t)denominator;
    bool negative = (prod < 0) != (den < 0);

    uint64_t uprod = prod < 0 ? (uint64_t)(-(prod + 1)) + 1u : (uint64_t)prod;
    uint64_t uden = den < 0 ? (uint64_t)(-(den + 1)) + 1u : (uint64_t)den;

    /* Round half away from zero, matching kernel32!MulDiv. */
    uint64_t half = uden >> 1;
    if (uprod > UINT64_MAX - half) {
        return -1;
    }
    uint64_t q = (uprod + half) / uden;

    if (negative) {
        if (q > 0x80000000u) {
            return -1;
        }
        if (q == 0x80000000u) {
            return INT32_MIN;
        }
        return -(int32_t)q;
    }

    if (q > 0x7FFFFFFFu) {
        return -1;
    }
    return (int32_t)q;
}

uint32_t u32_get_dialog_base_units(void) {
    /* System font default: base_x = 8 (LOWORD), base_y = 16 (HIWORD). */
    return (16u << 16) | 8u;
}

void u32_calc_dialog_base_units_from_font(
    int32_t width_52_alpha_chars,
    int32_t tm_height,
    int32_t *out_base_x,
    int32_t *out_base_y
) {
    /*
     * Exact Win32 / KB145994 formula:
     *   base_x = ((width("A..Za..z") / 26) + 1) / 2
     *   base_y = tmHeight
     */
    int32_t bx = ((width_52_alpha_chars / 26) + 1) / 2;
    if (out_base_x != NULL) {
        *out_base_x = bx;
    }
    if (out_base_y != NULL) {
        *out_base_y = tm_height;
    }
}

bool u32_map_dialog_rect(U32Rect *rect, int32_t base_unit_x, int32_t base_unit_y) {
    if (rect == NULL || base_unit_x <= 0 || base_unit_y <= 0) {
        return false;
    }
    rect->left = u32_mul_div(rect->left, base_unit_x, 4);
    rect->right = u32_mul_div(rect->right, base_unit_x, 4);
    rect->top = u32_mul_div(rect->top, base_unit_y, 8);
    rect->bottom = u32_mul_div(rect->bottom, base_unit_y, 8);
    return true;
}

/* ------------------------------------------------------------------------- */
/* TrackPopupMenuEx flip / clamp placement and submenu cascade               */
/* ------------------------------------------------------------------------- */

U32PopupPlacement u32_track_popup_menu_place(
    int32_t x,
    int32_t y,
    int32_t menu_w,
    int32_t menu_h,
    uint32_t flags,
    const U32TpmParams *tpm_params,
    U32Rect monitor_rect
) {
    U32PopupPlacement res;
    memset(&res, 0, sizeof(res));

    if (menu_w < 0) {
        menu_w = 0;
    }
    if (menu_h < 0) {
        menu_h = 0;
    }

    uint32_t halign = flags & (TPM_CENTERALIGN | TPM_RIGHTALIGN);
    uint32_t valign = flags & (TPM_VCENTERALIGN | TPM_BOTTOMALIGN);

    /* TPM_LAYOUTRTL swaps LEFTALIGN and RIGHTALIGN. */
    if ((flags & TPM_LAYOUTRTL) != 0u) {
        if (halign == TPM_LEFTALIGN) {
            halign = TPM_RIGHTALIGN;
        } else if (halign == TPM_RIGHTALIGN) {
            halign = TPM_LEFTALIGN;
        }
    }

    int32_t px = x;
    if (halign == TPM_RIGHTALIGN) {
        px = x - menu_w;
    } else if (halign == TPM_CENTERALIGN) {
        px = x - (menu_w / 2);
    }

    int32_t py = y;
    if (valign == TPM_BOTTOMALIGN) {
        py = y - menu_h;
    } else if (valign == TPM_VCENTERALIGN) {
        py = y - (menu_h / 2);
    }

    bool has_exclude = false;
    U32Rect excl;
    excl.left = x;
    excl.top = y;
    excl.right = x;
    excl.bottom = y;

    if (tpm_params != NULL &&
        tpm_params->cb_size >= sizeof(U32TpmParams) &&
        !u32_rect_is_empty(tpm_params->rc_exclude)) {
        U32Rect clipped = u32_rect_intersect(tpm_params->rc_exclude, monitor_rect);
        if (!u32_rect_is_empty(clipped)) {
            excl = clipped;
            has_exclude = true;
        }
    }

    /* Step 1: Horizontal fit / flip / clamp against monitor bounds. */
    if (px + menu_w > monitor_rect.right) {
        int32_t flipped = excl.left - menu_w;
        if (halign != TPM_RIGHTALIGN && flipped >= monitor_rect.left) {
            px = flipped;
            res.flipped_h = true;
        } else {
            px = monitor_rect.right - menu_w;
            if (px < monitor_rect.left) {
                px = monitor_rect.left;
            }
            res.clamped_h = true;
        }
    } else if (px < monitor_rect.left) {
        int32_t flipped = excl.right;
        if (halign != TPM_LEFTALIGN && flipped + menu_w <= monitor_rect.right) {
            px = flipped;
            res.flipped_h = true;
        } else {
            px = monitor_rect.left;
            res.clamped_h = true;
        }
    }

    /* Step 2: Vertical fit / flip / clamp against monitor bounds. */
    if (py + menu_h > monitor_rect.bottom) {
        int32_t flipped = excl.top - menu_h;
        if (valign != TPM_BOTTOMALIGN && flipped >= monitor_rect.top) {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.bottom - menu_h;
            if (py < monitor_rect.top) {
                py = monitor_rect.top;
            }
            res.clamped_v = true;
        }
    } else if (py < monitor_rect.top) {
        int32_t flipped = excl.bottom;
        if (valign != TPM_TOPALIGN && flipped + menu_h <= monitor_rect.bottom) {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.top;
            res.clamped_v = true;
        }
    }

    /* Step 3: Resolve remaining overlap with TPMPARAMS exclusion rect. */
    if (has_exclude) {
        U32Rect cand;
        cand.left = px;
        cand.top = py;
        cand.right = px + menu_w;
        cand.bottom = py + menu_h;

        if (u32_rects_intersect(cand, excl)) {
            bool prefer_vertical = (flags & TPM_VERTICAL) != 0u;
            bool moved = false;

            if (prefer_vertical) {
                if (excl.bottom + menu_h <= monitor_rect.bottom) {
                    py = excl.bottom;
                    moved = true;
                } else if (excl.top - menu_h >= monitor_rect.top) {
                    py = excl.top - menu_h;
                    res.flipped_v = true;
                    moved = true;
                } else if (excl.right + menu_w <= monitor_rect.right) {
                    px = excl.right;
                    moved = true;
                } else if (excl.left - menu_w >= monitor_rect.left) {
                    px = excl.left - menu_w;
                    res.flipped_h = true;
                    moved = true;
                }
            } else {
                if (excl.right + menu_w <= monitor_rect.right) {
                    px = excl.right;
                    moved = true;
                } else if (excl.left - menu_w >= monitor_rect.left) {
                    px = excl.left - menu_w;
                    res.flipped_h = true;
                    moved = true;
                } else if (excl.bottom + menu_h <= monitor_rect.bottom) {
                    py = excl.bottom;
                    moved = true;
                } else if (excl.top - menu_h >= monitor_rect.top) {
                    py = excl.top - menu_h;
                    res.flipped_v = true;
                    moved = true;
                }
            }
            res.avoided_exclude = moved;
        }
    }

    /* Step 4: Final safety clamp inside monitor bounds. */
    if (px + menu_w > monitor_rect.right) {
        px = monitor_rect.right - menu_w;
        res.clamped_h = true;
    }
    if (px < monitor_rect.left) {
        px = monitor_rect.left;
        res.clamped_h = true;
    }
    if (py + menu_h > monitor_rect.bottom) {
        py = monitor_rect.bottom - menu_h;
        res.clamped_v = true;
    }
    if (py < monitor_rect.top) {
        py = monitor_rect.top;
        res.clamped_v = true;
    }

    res.menu_rect.left = px;
    res.menu_rect.top = py;
    res.menu_rect.right = px + menu_w;
    res.menu_rect.bottom = py + menu_h;
    return res;
}

U32PopupPlacement u32_track_submenu_place(
    U32Rect parent_menu_rect,
    U32Rect parent_item_rect,
    int32_t sub_w,
    int32_t sub_h,
    bool rtl,
    U32Rect monitor_rect
) {
    U32PopupPlacement res;
    memset(&res, 0, sizeof(res));

    if (sub_w < 0) {
        sub_w = 0;
    }
    if (sub_h < 0) {
        sub_h = 0;
    }

    int32_t px;
    if (!rtl) {
        px = parent_menu_rect.right - USER32_SUBMENU_OVERLAP_X;
        if (px + sub_w > monitor_rect.right) {
            int32_t flipped = parent_menu_rect.left - sub_w + USER32_SUBMENU_OVERLAP_X;
            if (flipped >= monitor_rect.left) {
                px = flipped;
                res.flipped_h = true;
            } else {
                px = monitor_rect.right - sub_w;
                if (px < monitor_rect.left) {
                    px = monitor_rect.left;
                }
                res.clamped_h = true;
            }
        }
    } else {
        px = parent_menu_rect.left - sub_w + USER32_SUBMENU_OVERLAP_X;
        if (px < monitor_rect.left) {
            int32_t flipped = parent_menu_rect.right - USER32_SUBMENU_OVERLAP_X;
            if (flipped + sub_w <= monitor_rect.right) {
                px = flipped;
                res.flipped_h = true;
            } else {
                px = monitor_rect.left;
                res.clamped_h = true;
            }
        }
    }

    int32_t py = parent_item_rect.top - USER32_MENU_BORDER_Y;
    if (py + sub_h > monitor_rect.bottom) {
        int32_t flipped = parent_item_rect.bottom + USER32_MENU_BORDER_Y - sub_h;
        if (flipped >= monitor_rect.top) {
            py = flipped;
            res.flipped_v = true;
        } else {
            py = monitor_rect.bottom - sub_h;
            if (py < monitor_rect.top) {
                py = monitor_rect.top;
            }
            res.clamped_v = true;
        }
    }
    if (py < monitor_rect.top) {
        py = monitor_rect.top;
        res.clamped_v = true;
    }

    res.menu_rect.left = px;
    res.menu_rect.top = py;
    res.menu_rect.right = px + sub_w;
    res.menu_rect.bottom = py + sub_h;
    return res;
}

/* ------------------------------------------------------------------------- */
/* Popup menu tracking state machine                                         */
/* ------------------------------------------------------------------------- */

static bool u32_menu_item_selectable(const U32PopupMenuItem *item) {
    return (item->flags & (MF_SEPARATOR | MF_GRAYED | MF_DISABLED)) == 0u;
}

void u32_popup_tracker_init(U32PopupMenuTracker *t, uint32_t flags) {
    if (t == NULL) {
        return;
    }
    memset(t, 0, sizeof(*t));
    t->flags = flags;
}

bool u32_popup_tracker_push_level(
    U32PopupMenuTracker *t,
    const U32PopupMenuLevel *level
) {
    if (t == NULL || level == NULL || t->depth >= USER32_MAX_MENU_DEPTH) {
        return false;
    }
    t->levels[t->depth] = *level;
    t->levels[t->depth].selected_index = -1;
    t->depth++;
    t->active = true;
    t->dismissed = false;
    return true;
}

int32_t u32_popup_level_hittest(const U32PopupMenuLevel *lvl, U32Point pt) {
    if (lvl == NULL || !u32_pt_in_rect(lvl->screen_rect, pt)) {
        return -1;
    }
    int32_t y = lvl->screen_rect.top + USER32_MENU_BORDER_Y;
    for (uint32_t i = 0; i < lvl->item_count && i < USER32_MAX_MENU_ITEMS; i++) {
        int32_t next_y = y + lvl->items[i].height;
        if (pt.y >= y && pt.y < next_y) {
            return (int32_t)i;
        }
        y = next_y;
    }
    return -1;
}

static void u32_popup_step_selection(U32PopupMenuLevel *lvl, int32_t delta) {
    if (lvl->item_count == 0u) {
        lvl->selected_index = -1;
        return;
    }
    int32_t n = (int32_t)lvl->item_count;
    int32_t start = lvl->selected_index;
    if (start < 0 || start >= n) {
        start = delta > 0 ? -1 : n;
    }
    for (int32_t step = 0; step < n; step++) {
        start += delta;
        if (start < 0) {
            start = n - 1;
        } else if (start >= n) {
            start = 0;
        }
        if (u32_menu_item_selectable(&lvl->items[start])) {
            lvl->selected_index = start;
            return;
        }
    }
}

bool u32_popup_tracker_on_key(U32PopupMenuTracker *t, uint32_t vk) {
    if (t == NULL || !t->active || t->depth == 0u) {
        return false;
    }
    U32PopupMenuLevel *top = &t->levels[t->depth - 1u];

    if (vk == VK_ESCAPE) {
        if (t->depth > 1u) {
            t->depth--;
        } else {
            t->active = false;
            t->dismissed = true;
            t->result_cmd = 0u;
        }
        return true;
    }
    if (vk == VK_LEFT && t->depth > 1u) {
        t->depth--;
        return true;
    }
    if (vk == VK_DOWN) {
        u32_popup_step_selection(top, 1);
        return true;
    }
    if (vk == VK_UP) {
        u32_popup_step_selection(top, -1);
        return true;
    }
    if (vk == VK_RETURN) {
        if (top->selected_index >= 0 &&
            (uint32_t)top->selected_index < top->item_count) {
            const U32PopupMenuItem *item = &top->items[top->selected_index];
            if (u32_menu_item_selectable(item) && (item->flags & MF_POPUP) == 0u) {
                t->result_cmd = (t->flags & TPM_RETURNCMD) != 0u ? item->cmd_id : 1u;
                t->active = false;
                t->dismissed = true;
                return true;
            }
        }
    }
    return false;
}

bool u32_popup_tracker_on_mouse_up(
    U32PopupMenuTracker *t,
    uint32_t msg,
    U32Point pt
) {
    if (t == NULL || !t->active || t->depth == 0u) {
        return false;
    }

    bool accept_right = (t->flags & TPM_RIGHTBUTTON) != 0u;
    if (msg == WM_RBUTTONUP && !accept_right) {
        return false;
    }
    if (msg != WM_LBUTTONUP && msg != WM_RBUTTONUP) {
        return false;
    }

    for (uint32_t d = t->depth; d > 0u; d--) {
        U32PopupMenuLevel *lvl = &t->levels[d - 1u];
        int32_t idx = u32_popup_level_hittest(lvl, pt);
        if (idx >= 0) {
            const U32PopupMenuItem *item = &lvl->items[idx];
            if (u32_menu_item_selectable(item) && (item->flags & MF_POPUP) == 0u) {
                t->result_cmd = (t->flags & TPM_RETURNCMD) != 0u ? item->cmd_id : 1u;
                t->active = false;
                t->dismissed = true;
                return true;
            }
            return false;
        }
    }

    /* Click outside all open menu levels dismisses the popup. */
    t->active = false;
    t->dismissed = true;
    t->result_cmd = 0u;
    return true;
}

/* Suppress unused helper warning when compiled as standalone translation unit. */
int32_t u32_clamp_coord(int32_t v, int32_t lo, int32_t hi) {
    return u32_clamp_i32(v, lo, hi);
}
