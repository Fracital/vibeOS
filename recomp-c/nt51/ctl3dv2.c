/*
 * NT 5.1 (Windows XP SP1) WOW16 CTL3DV2 (base/mvdm/wow16/ctl3dv2)
 * 3D beveled dialog/control color table, border rect geometry, control style
 * classification, and subclass registration / dialog nesting state machine
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/ctl3dv2/:
 *   - ctl3d.h:
 *       CTL3D_SUBCLASS_DYNCREATE (0x0001), CTL3D_NOSUBCLASS_DYNCREATE (0x0002),
 *       CTL3D_BUTTON_CTL (0) .. CTL3D_STATIC_CTL (4),
 *       CTL3D_BUTTONS (0x0001), CTL3D_LISTBOXES (0x0002),
 *       CTL3D_EDITS (0x0004), CTL3D_COMBOS (0x0008),
 *       CTL3D_STATICTEXTS (0x0010), CTL3D_STATICFRAMES (0x0020),
 *       CTL3D_NODLGWINDOW (0x00010000), CTL3D_ALL (0xffff),
 *       WM_DLGBORDER (WM_USER+3567), WM_DLGSUBCLASS (WM_USER+3568).
 *   - ctl3d.c:
 *       Windows version constants: ver30 (0x0300), ver31 (0x030a), ver40 (0x035F).
 *       icv index color table: icvBtnHilite (0), icvBtnFace (1), icvBtnShadow (2),
 *       icvBtnText (3), icvWindow (4), icvWindowText (5), icvGrayText (6),
 *       icvWindowFrame (7), icvMax (8).
 *       mpicvSysColor[icvMax]: COLOR_BTNHIGHLIGHT (20), COLOR_BTNFACE (15),
 *       COLOR_BTNSHADOW (16), COLOR_BTNTEXT (18), COLOR_WINDOW (5),
 *       COLOR_WINDOWTEXT (8), COLOR_GRAYTEXT (17), COLOR_WINDOWFRAME (6).
 *       dr3 flags: dr3Left (0x0001), dr3Top (0x0002), dr3Right (0x0004),
 *       dr3Bot (0x0008), dr3HackBotRight (0x1000), dr3All (0x000f).
 *       Control types: ctButton (0), ctList (1), ctEdit (2), ctCombo (3),
 *       ctStatic (4), ctComboLBox (5), ctMax (6).
 *       mpctcdef[ctMax], DrawRec3d, DrawInsetRect3d, FInit3dDialogs,
 *       InternalCtl3dColorChange, Ctl3dGetVer (returns 0x0231), Ctl3dEnabled,
 *       Ctl3dRegister, Ctl3dUnregister, Ctl3dAutoSubclass, Ctl3dAutoSubclassEx,
 *       Ctl3dIsAutoSubclass, Ctl3dUnAutoSubclass, FBtn, FEdit, FList,
 *       FComboList, FCombo, FStatic.
 *   - version.h:
 *       VERSION "2.1.500", VER_PRODUCTVERSION 2,1,5,00.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Freestanding helpers (avoid libc memcpy/memset imports) --- */

static void c3d_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static uint32_t c3d_streq_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (i >= len || buf[i] != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

/* --- Constants from NT 5.1 ctl3d.h and ctl3d.c --- */

#define CTL3D_VER_RET               0x0231u /* Ctl3dGetVer() in ctl3d.c:1214 */

/* Windows versions (byte order flipped from GetWindowsVersion) */
#define VER_30                      0x0300u
#define VER_31                      0x030Au
#define VER_40                      0x035Fu

/* Ctl3dAutoSubclassEx flags (ctl3d.h) */
#define CTL3D_SUBCLASS_DYNCREATE    0x0001u
#define CTL3D_NOSUBCLASS_DYNCREATE  0x0002u

/* Control types (ctl3d.c) */
#define CT_BUTTON                   0u
#define CT_LIST                     1u
#define CT_EDIT                     2u
#define CT_COMBO                    3u
#define CT_STATIC                   4u
#define CT_COMBOLBOX                5u
#define CT_MAX                      6u
#define CT_SCROLL                   6u
#define CT_DIALOG                   7u
#define CT_UNKNOWN                  0xFFFFFFFFu

/* Ctl3dSubclassDlg flags (ctl3d.h) */
#define CTL3D_BUTTONS               0x0001u
#define CTL3D_LISTBOXES             0x0002u
#define CTL3D_EDITS                 0x0004u
#define CTL3D_COMBOS                0x0008u
#define CTL3D_STATICTEXTS           0x0010u
#define CTL3D_STATICFRAMES          0x0020u
#define CTL3D_NODLGWINDOW           0x00010000u
#define CTL3D_ALL                   0x0000FFFFu
#define CTL3D_KNOWN_FLAGS           (CTL3D_ALL | CTL3D_NODLGWINDOW)

/* Win32 control style constants */
#define BS_PUSHBUTTON               0x0000u
#define BS_AUTORADIOBUTTON          0x0009u
#define BS_LEFTTEXT                 0x0020u

#define CBS_SIMPLE                  0x0001u
#define CBS_DROPDOWN                0x0002u
#define CBS_DROPDOWNLIST            0x0003u

#define SS_LEFT                     0x0000u
#define SS_RIGHT                    0x0002u
#define SS_ICON                     0x0003u
#define SS_BLACKRECT                0x0004u
#define SS_WHITEFRAME               0x0009u
#define SS_LEFTNOWORDWRAP           0x000Cu

/* DrawRec3d flags (ctl3d.c:309-315) */
#define DR3_LEFT                    0x0001u
#define DR3_TOP                     0x0002u
#define DR3_RIGHT                   0x0004u
#define DR3_BOT                     0x0008u
#define DR3_HACK_BOT_RIGHT          0x1000u
#define DR3_ALL                     0x000Fu

/* Index Color Table (ctl3d.c:279-290) */
#define ICV_BTN_HILITE              0u
#define ICV_BTN_FACE                1u
#define ICV_BTN_SHADOW              2u
#define ICV_BRUSH_MAX               3u
#define ICV_BTN_TEXT                3u
#define ICV_WINDOW                  4u
#define ICV_WINDOW_TEXT             5u
#define ICV_GRAY_TEXT               6u
#define ICV_WINDOW_FRAME            7u
#define ICV_MAX                     8u

/* Win32 GetSysColor indices (mpicvSysColor[] in ctl3d.c:556) */
#define COLOR_WINDOW                5u
#define COLOR_WINDOWFRAME           6u
#define COLOR_WINDOWTEXT            8u
#define COLOR_BTNFACE               15u
#define COLOR_BTNSHADOW             16u
#define COLOR_GRAYTEXT              17u
#define COLOR_BTNTEXT               18u
#define COLOR_BTNHIGHLIGHT          20u

#define RGB_PACK(r, g, b)           (((uint32_t)(r) & 0xFFu) | (((uint32_t)(g) & 0xFFu) << 8) | (((uint32_t)(b) & 0xFFu) << 16))
#define RGB_BLACK                   RGB_PACK(0x00u, 0x00u, 0x00u)
#define RGB_DKGRAY                  RGB_PACK(0x80u, 0x80u, 0x80u)
#define RGB_LTGRAY                  RGB_PACK(0xC0u, 0xC0u, 0xC0u)
#define RGB_WHITE                   RGB_PACK(0xFFu, 0xFFu, 0xFFu)

/* Limits */
#define MAX_CLIHK                   32u
#define MAX_DLG_DEPTH               64u
#define MAX_SEGS                    8u
#define STR_BUF_SIZE                256u

/* --- Lookup tables matching ctl3d.c --- */

static const uint32_t k_mpicv_syscolor[ICV_MAX] = {
    COLOR_BTNHIGHLIGHT, /* icvBtnHilite */
    COLOR_BTNFACE,      /* icvBtnFace */
    COLOR_BTNSHADOW,    /* icvBtnShadow */
    COLOR_BTNTEXT,      /* icvBtnText */
    COLOR_WINDOW,       /* icvWindow */
    COLOR_WINDOWTEXT,   /* icvWindowText */
    COLOR_GRAYTEXT,     /* icvGrayText */
    COLOR_WINDOWFRAME   /* icvWindowFrame */
};

static const uint32_t k_ct_mask[CT_MAX] = {
    CTL3D_BUTTONS,                          /* ctButton */
    CTL3D_LISTBOXES,                        /* ctList */
    CTL3D_EDITS,                            /* ctEdit */
    CTL3D_COMBOS,                           /* ctCombo */
    CTL3D_STATICTEXTS | CTL3D_STATICFRAMES, /* ctStatic */
    CTL3D_LISTBOXES                         /* ctComboLBox */
};

/* --- State structures (all static to respect 64 KiB wasm32 stack) --- */

typedef struct {
    int32_t x_left;
    int32_t y_top;
    int32_t x_right;
    int32_t y_bot;
    uint32_t icv;
} BevelSeg;

typedef struct {
    uint32_t hinst_app;
    uint32_t htask;
    uint32_t count;
    uint32_t flags;
} ClihkEntry;

typedef struct {
    uint32_t hwnd_dlg;
    uint32_t grbit;
} DlgFrame;

static uint32_t g_ver_windows = VER_31;
static uint32_t g_f3d_dialogs = 0u;
static uint32_t g_c_inited = 0u;
static uint32_t g_iclihk_mac = 0u;
static uint32_t g_dlg_depth = 0u;
static uint32_t g_default_task = 1u;
static uint32_t g_colors_inited = 0u;
static uint32_t g_rgcv[ICV_MAX];
static uint32_t g_rgcv_active[ICV_MAX];
static ClihkEntry g_rgclihk[MAX_CLIHK];
static DlgFrame g_dlg_stack[MAX_DLG_DEPTH];
static BevelSeg g_segs[MAX_SEGS];
static uint32_t g_seg_count = 0u;
static uint8_t g_str_buf[STR_BUF_SIZE];

static void init_default_colors_internal(void) {
    g_rgcv[ICV_BTN_HILITE]   = RGB_WHITE;
    g_rgcv[ICV_BTN_FACE]     = RGB_LTGRAY;
    g_rgcv[ICV_BTN_SHADOW]   = RGB_DKGRAY;
    g_rgcv[ICV_BTN_TEXT]     = RGB_BLACK;
    g_rgcv[ICV_WINDOW]       = RGB_WHITE;
    g_rgcv[ICV_WINDOW_TEXT]  = RGB_BLACK;
    g_rgcv[ICV_GRAY_TEXT]    = RGB_DKGRAY;
    g_rgcv[ICV_WINDOW_FRAME] = RGB_BLACK;
    g_colors_inited = 1u;
}

static uint32_t is_display_3d_ok(uint32_t bits_pixel, uint32_t planes,
                                 uint32_t cx_screen, uint32_t cy_screen) {
    /* FInit3dDialogs in ctl3d.c:1869-1873 */
    if (bits_pixel == 0u || planes == 0u) {
        return 0u;
    }
    if ((bits_pixel * planes) < 4u) {
        return 0u;
    }
    /* Win 3.1 EGA 640x350 reports >= 4 bpp but cannot render 3D controls */
    if (cx_screen == 640u && cy_screen == 350u) {
        return 0u;
    }
    return 1u;
}

static uint32_t apply_color_change_internal(uint32_t force) {
    uint32_t i;
    uint32_t changed = 0u;
    uint32_t tmp[ICV_MAX];

    if (!g_colors_inited) {
        init_default_colors_internal();
    }

    for (i = 0u; i < ICV_MAX; i++) {
        tmp[i] = g_rgcv[i];
    }

    /* InternalCtl3dColorChange in ctl3d.c:2001-2010 */
    if (g_ver_windows == VER_30) {
        tmp[ICV_BTN_HILITE] = RGB_WHITE;
    }

    if (tmp[ICV_GRAY_TEXT] == RGB_BLACK || tmp[ICV_GRAY_TEXT] == tmp[ICV_BTN_FACE]) {
        if (tmp[ICV_BTN_FACE] == RGB_DKGRAY) {
            tmp[ICV_GRAY_TEXT] = RGB_LTGRAY;
        } else {
            tmp[ICV_GRAY_TEXT] = RGB_DKGRAY;
        }
    }

    for (i = 0u; i < ICV_MAX; i++) {
        if (g_rgcv_active[i] != tmp[i]) {
            changed = 1u;
        }
    }

    if (force || changed) {
        for (i = 0u; i < ICV_MAX; i++) {
            g_rgcv_active[i] = tmp[i];
        }
        return 1u;
    }
    return 0u;
}

static void push_seg(int32_t xl, int32_t yt, int32_t xr, int32_t yb, uint32_t icv) {
    if (g_seg_count >= MAX_SEGS) {
        return;
    }
    g_segs[g_seg_count].x_left = xl;
    g_segs[g_seg_count].y_top = yt;
    g_segs[g_seg_count].x_right = xr;
    g_segs[g_seg_count].y_bot = yb;
    g_segs[g_seg_count].icv = icv;
    g_seg_count++;
}

static void emit_rec3d(int32_t xl, int32_t yt, int32_t xr, int32_t yb,
                       uint32_t icv_ul, uint32_t icv_lr, uint32_t dr3,
                       uint32_t border_w) {
    int32_t bw = (border_w == 0u) ? 1 : (int32_t)border_w;

    /* DrawRec3d in ctl3d.c:755-799 */
    if (dr3 & DR3_TOP) {
        push_seg(xl, yt, xr, yt + bw, icv_ul);
    }
    if (dr3 & DR3_LEFT) {
        push_seg(xl, yt, xl + bw, yb, icv_ul);
    }
    if (dr3 & DR3_RIGHT) {
        push_seg(xr - bw, yt, xr, yb, icv_lr);
    }
    if (dr3 & DR3_BOT) {
        int32_t bot_xr = xr;
        if (dr3 & DR3_HACK_BOT_RIGHT) {
            bot_xr -= 2;
        }
        push_seg(xl, yb - bw, bot_xr, yb, icv_lr);
    }
}

/* --- Exported Version & Display Helpers --- */

WASM_EXPORT uint32_t ctl3dv2_get_ver(void) {
    return CTL3D_VER_RET;
}

WASM_EXPORT uint32_t ctl3dv2_enabled(void) {
    return g_f3d_dialogs;
}

WASM_EXPORT void ctl3dv2_set_win_ver(uint32_t ver_windows) {
    g_ver_windows = ver_windows;
}

WASM_EXPORT uint32_t ctl3dv2_get_win_ver(void) {
    return g_ver_windows;
}

WASM_EXPORT uint32_t ctl3dv2_check_display_3d(uint32_t bits_pixel, uint32_t planes,
                                              uint32_t cx_screen, uint32_t cy_screen) {
    return is_display_3d_ok(bits_pixel, planes, cx_screen, cy_screen);
}

WASM_EXPORT uint32_t ctl3dv2_detect_mono_fallback(uint32_t bits_pixel, uint32_t planes,
                                                  uint32_t cx_screen, uint32_t cy_screen) {
    return is_display_3d_ok(bits_pixel, planes, cx_screen, cy_screen) ? 0u : 1u;
}

/* --- Exported Scratch Buffer Helper --- */

WASM_EXPORT uint32_t ctl3dv2_get_str_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_str_buf;
}

/* --- Exported Control Classification & Flag Validation --- */

WASM_EXPORT uint32_t ctl3dv2_classify_class_name(uint32_t name_ptr, uint32_t name_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)name_ptr;
    if (name_ptr == 0u || name_len == 0u) {
        return CT_UNKNOWN;
    }
    if (c3d_streq_lit(p, name_len, "Button"))    { return CT_BUTTON; }
    if (c3d_streq_lit(p, name_len, "ListBox"))   { return CT_LIST; }
    if (c3d_streq_lit(p, name_len, "Edit"))      { return CT_EDIT; }
    if (c3d_streq_lit(p, name_len, "ComboBox"))  { return CT_COMBO; }
    if (c3d_streq_lit(p, name_len, "Static"))    { return CT_STATIC; }
    if (c3d_streq_lit(p, name_len, "ComboLBox")) { return CT_COMBOLBOX; }
    if (c3d_streq_lit(p, name_len, "ScrollBar")) { return CT_SCROLL; }
    if (c3d_streq_lit(p, name_len, "#32770"))    { return CT_DIALOG; }
    return CT_UNKNOWN;
}

WASM_EXPORT uint32_t ctl3dv2_validate_flags(uint32_t grbit) {
    if ((grbit & ~CTL3D_KNOWN_FLAGS) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_normalize_flags(uint32_t grbit) {
    return grbit & CTL3D_KNOWN_FLAGS;
}

WASM_EXPORT uint32_t ctl3dv2_class_mask(uint32_t ct) {
    if (ct >= CT_MAX) {
        return 0u;
    }
    return k_ct_mask[ct];
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_btn(uint32_t style) {
    /* FBtn in ctl3d.c:2309 */
    uint32_t low;
    if (g_ver_windows >= VER_40) {
        return 0u;
    }
    style &= ~BS_LEFTTEXT;
    low = style & 0xFFFFu;
    return (low <= BS_AUTORADIOBUTTON) ? 1u : 0u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_edit(uint32_t parent_ct) {
    /* FEdit in ctl3d.c:2319 */
    if (g_ver_windows >= VER_40 && parent_ct == CT_COMBO) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_list(uint32_t parent_ct) {
    /* FList in ctl3d.c:2334 */
    if (g_ver_windows >= VER_40 && parent_ct == CT_COMBO) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_combo_list(uint32_t parent_style,
                                                     uint32_t in_cbt_hook) {
    /* FComboList in ctl3d.c:2349 */
    uint32_t cbs;
    if (g_ver_windows >= VER_40) {
        return 0u;
    }
    if (in_cbt_hook) {
        cbs = parent_style & 0x0003u;
        if (cbs == CBS_DROPDOWN || cbs == CBS_DROPDOWNLIST) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_combo(uint32_t style, uint32_t in_cbt_hook) {
    /* FCombo in ctl3d.c:2368 */
    uint32_t cbs;
    if (g_ver_windows >= VER_40) {
        return 0u;
    }
    cbs = style & 0x0003u;
    if (cbs == CBS_DROPDOWN) {
        return in_cbt_hook ? 0u : 1u;
    }
    if (cbs == CBS_DROPDOWNLIST) {
        return 1u;
    }
    /* CBS_SIMPLE */
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_static(uint32_t style, uint32_t grbit) {
    /* FStatic in ctl3d.c:2416 */
    uint32_t wstyle = style & 0x1Fu;
    if (wstyle == SS_ICON) {
        return 0u;
    }
    if ((grbit & CTL3D_STATICTEXTS) &&
        (wstyle <= SS_RIGHT || wstyle == SS_LEFTNOWORDWRAP)) {
        return 1u;
    }
    if ((grbit & CTL3D_STATICFRAMES) &&
        ((wstyle >= SS_BLACKRECT && wstyle <= SS_WHITEFRAME) ||
         (g_ver_windows < VER_40 && wstyle >= 0x10u && wstyle <= 0x12u))) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t ctl3dv2_can_subclass_ctl(uint32_t ct, uint32_t style,
                                              uint32_t grbit, uint32_t in_cbt_hook,
                                              uint32_t parent_ct,
                                              uint32_t parent_style) {
    if (ct >= CT_MAX) {
        return 0u;
    }
    if ((k_ct_mask[ct] & grbit) == 0u) {
        return 0u;
    }
    switch (ct) {
        case CT_BUTTON:    return ctl3dv2_can_subclass_btn(style);
        case CT_LIST:      return ctl3dv2_can_subclass_list(parent_ct);
        case CT_EDIT:      return ctl3dv2_can_subclass_edit(parent_ct);
        case CT_COMBO:     return ctl3dv2_can_subclass_combo(style, in_cbt_hook);
        case CT_STATIC:    return ctl3dv2_can_subclass_static(style, grbit);
        case CT_COMBOLBOX: return ctl3dv2_can_subclass_combo_list(parent_style, in_cbt_hook);
        default:           return 0u;
    }
}

/* --- Exported 3D Bevel Edge Geometry Calculator --- */

WASM_EXPORT uint32_t ctl3dv2_draw_rec3d(int32_t x_left, int32_t y_top,
                                        int32_t x_right, int32_t y_bot,
                                        uint32_t icv_ul, uint32_t icv_lr,
                                        uint32_t dr3, uint32_t border_w) {
    g_seg_count = 0u;
    emit_rec3d(x_left, y_top, x_right, y_bot, icv_ul, icv_lr, dr3, border_w);
    return g_seg_count;
}

WASM_EXPORT uint32_t ctl3dv2_draw_inset_rect3d(int32_t x_left, int32_t y_top,
                                               int32_t x_right, int32_t y_bot,
                                               uint32_t dr3, uint32_t raised,
                                               uint32_t border_w) {
    /* DrawInsetRect3d in ctl3d.c:832-843 */
    int32_t bw = (border_w == 0u) ? 1 : (int32_t)border_w;
    g_seg_count = 0u;

    if (raised) {
        emit_rec3d(x_left, y_top, x_right, y_bot,
                   ICV_BTN_FACE, ICV_WINDOW_FRAME, dr3 & DR3_ALL, border_w);
        emit_rec3d(x_left - bw, y_top - bw, x_right + bw, y_bot + bw,
                   ICV_BTN_HILITE, ICV_BTN_SHADOW, dr3, border_w);
    } else {
        emit_rec3d(x_left, y_top, x_right, y_bot,
                   ICV_WINDOW_FRAME, ICV_BTN_FACE, dr3 & DR3_ALL, border_w);
        emit_rec3d(x_left - bw, y_top - bw, x_right + bw, y_bot + bw,
                   ICV_BTN_SHADOW, ICV_BTN_HILITE, dr3, border_w);
    }
    return g_seg_count;
}

WASM_EXPORT uint32_t ctl3dv2_get_seg_ptr(void) {
    return (uint32_t)(uintptr_t)g_segs;
}

WASM_EXPORT int32_t ctl3dv2_get_seg_field(uint32_t idx, uint32_t field) {
    if (idx >= g_seg_count) {
        return 0;
    }
    switch (field) {
        case 0u: return g_segs[idx].x_left;
        case 1u: return g_segs[idx].y_top;
        case 2u: return g_segs[idx].x_right;
        case 3u: return g_segs[idx].y_bot;
        case 4u: return (int32_t)g_segs[idx].icv;
        default: return 0;
    }
}

/* --- Exported System Color Index Mapping & Fallback Detection --- */

WASM_EXPORT uint32_t ctl3dv2_icv_to_syscolor(uint32_t icv) {
    if (icv >= ICV_MAX) {
        return 0xFFFFFFFFu;
    }
    return k_mpicv_syscolor[icv];
}

WASM_EXPORT uint32_t ctl3dv2_syscolor_to_icv(uint32_t syscolor) {
    uint32_t i;
    for (i = 0u; i < ICV_MAX; i++) {
        if (k_mpicv_syscolor[i] == syscolor) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT void ctl3dv2_load_default_colors(void) {
    init_default_colors_internal();
    apply_color_change_internal(1u);
}

WASM_EXPORT void ctl3dv2_set_sys_color(uint32_t icv, uint32_t rgb) {
    if (!g_colors_inited) {
        init_default_colors_internal();
    }
    if (icv < ICV_MAX) {
        g_rgcv[icv] = rgb & 0x00FFFFFFu;
    }
}

WASM_EXPORT uint32_t ctl3dv2_get_color(uint32_t icv) {
    if (!g_colors_inited) {
        init_default_colors_internal();
        apply_color_change_internal(1u);
    }
    if (icv >= ICV_MAX) {
        return 0u;
    }
    return g_rgcv_active[icv];
}

WASM_EXPORT uint32_t ctl3dv2_color_change(uint32_t force) {
    return apply_color_change_internal(force);
}

WASM_EXPORT uint32_t ctl3dv2_contrast_fallback_needed(void) {
    if (!g_colors_inited) {
        init_default_colors_internal();
    }
    if (g_rgcv[ICV_GRAY_TEXT] == RGB_BLACK ||
        g_rgcv[ICV_GRAY_TEXT] == g_rgcv[ICV_BTN_FACE] ||
        g_rgcv[ICV_BTN_HILITE] == g_rgcv[ICV_BTN_SHADOW]) {
        return 1u;
    }
    return 0u;
}

/* --- Exported Subclass Registration & Dialog Nesting State Machine --- */

WASM_EXPORT void ctl3dv2_reset(void) {
    g_ver_windows = VER_31;
    g_f3d_dialogs = 0u;
    g_c_inited = 0u;
    g_iclihk_mac = 0u;
    g_dlg_depth = 0u;
    g_seg_count = 0u;
    g_colors_inited = 0u;
    c3d_zero((uint8_t *)g_rgcv, (uint32_t)sizeof(g_rgcv));
    c3d_zero((uint8_t *)g_rgcv_active, (uint32_t)sizeof(g_rgcv_active));
    c3d_zero((uint8_t *)g_rgclihk, (uint32_t)sizeof(g_rgclihk));
    c3d_zero((uint8_t *)g_dlg_stack, (uint32_t)sizeof(g_dlg_stack));
    c3d_zero((uint8_t *)g_segs, (uint32_t)sizeof(g_segs));
}

WASM_EXPORT uint32_t ctl3dv2_is_auto_subclass(uint32_t htask) {
    uint32_t i;
    for (i = 0u; i < g_iclihk_mac; i++) {
        if (g_rgclihk[i].htask == htask) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ctl3dv2_auto_subclass_ex(uint32_t hinst_app, uint32_t htask,
                                              uint32_t dw_flags) {
    uint32_t i;
    /* Ctl3dAutoSubclassEx in ctl3d.c:1032-1102 */
    if (g_ver_windows < VER_31) {
        return 0u;
    }
    if (!g_f3d_dialogs) {
        return 0u;
    }
    if (dw_flags & CTL3D_NOSUBCLASS_DYNCREATE) {
        dw_flags &= ~(CTL3D_NOSUBCLASS_DYNCREATE | CTL3D_SUBCLASS_DYNCREATE);
    }
    for (i = 0u; i < g_iclihk_mac; i++) {
        if (g_rgclihk[i].htask == htask) {
            g_rgclihk[i].count++;
            return 1u;
        }
    }
    if (g_iclihk_mac >= MAX_CLIHK) {
        return 0u;
    }
    g_rgclihk[g_iclihk_mac].hinst_app = hinst_app;
    g_rgclihk[g_iclihk_mac].htask = htask;
    g_rgclihk[g_iclihk_mac].count = 1u;
    g_rgclihk[g_iclihk_mac].flags = dw_flags;
    g_iclihk_mac++;
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_auto_subclass(uint32_t hinst_app, uint32_t htask) {
    return ctl3dv2_auto_subclass_ex(hinst_app, htask, 0u);
}

WASM_EXPORT uint32_t ctl3dv2_unauto_subclass(uint32_t htask) {
    uint32_t i;
    /* Ctl3dUnAutoSubclass in ctl3d.c:1126-1161 */
    for (i = 0u; i < g_iclihk_mac; i++) {
        if (g_rgclihk[i].htask == htask) {
            g_rgclihk[i].count--;
            if (g_rgclihk[i].count == 0u) {
                uint32_t j = i;
                g_iclihk_mac--;
                while (j < g_iclihk_mac) {
                    g_rgclihk[j].hinst_app = g_rgclihk[j + 1u].hinst_app;
                    g_rgclihk[j].htask = g_rgclihk[j + 1u].htask;
                    g_rgclihk[j].count = g_rgclihk[j + 1u].count;
                    g_rgclihk[j].flags = g_rgclihk[j + 1u].flags;
                    j++;
                }
            }
            return 1u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_register(uint32_t hinst_app, uint32_t bits_pixel,
                                      uint32_t planes, uint32_t cx_screen,
                                      uint32_t cy_screen) {
    /* Ctl3dRegister in ctl3d.c:930-965 */
    g_c_inited++;
    if (g_c_inited == 1u) {
        g_f3d_dialogs = is_display_3d_ok(bits_pixel, planes, cx_screen, cy_screen);
        if (g_f3d_dialogs) {
            init_default_colors_internal();
            apply_color_change_internal(1u);
        }
    }
    if (ctl3dv2_is_auto_subclass(g_default_task)) {
        ctl3dv2_auto_subclass(hinst_app, g_default_task);
    }
    return g_f3d_dialogs;
}

WASM_EXPORT uint32_t ctl3dv2_unregister(uint32_t hinst_app, uint32_t htask) {
    uint32_t i = 0u;
    /* Ctl3dUnregister in ctl3d.c:968-1012 */
    while (i < g_iclihk_mac) {
        if (g_rgclihk[i].htask == htask) {
            if (g_rgclihk[i].count > 0u) {
                g_rgclihk[i].count--;
            }
            if (g_rgclihk[i].count == 0u || hinst_app == g_rgclihk[i].hinst_app) {
                uint32_t j = i;
                g_iclihk_mac--;
                while (j < g_iclihk_mac) {
                    g_rgclihk[j].hinst_app = g_rgclihk[j + 1u].hinst_app;
                    g_rgclihk[j].htask = g_rgclihk[j + 1u].htask;
                    g_rgclihk[j].count = g_rgclihk[j + 1u].count;
                    g_rgclihk[j].flags = g_rgclihk[j + 1u].flags;
                    j++;
                }
                continue;
            }
        }
        i++;
    }
    if (g_c_inited > 0u) {
        g_c_inited--;
    }
    if (g_c_inited == 0u) {
        g_f3d_dialogs = 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t ctl3dv2_get_init_count(void) {
    return g_c_inited;
}

WASM_EXPORT uint32_t ctl3dv2_get_hook_count(void) {
    return g_iclihk_mac;
}

WASM_EXPORT uint32_t ctl3dv2_get_task_hook_refcount(uint32_t htask) {
    uint32_t i;
    for (i = 0u; i < g_iclihk_mac; i++) {
        if (g_rgclihk[i].htask == htask) {
            return g_rgclihk[i].count;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ctl3dv2_get_task_hook_flags(uint32_t htask) {
    uint32_t i;
    for (i = 0u; i < g_iclihk_mac; i++) {
        if (g_rgclihk[i].htask == htask) {
            return g_rgclihk[i].flags;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ctl3dv2_dlg_enter(uint32_t hwnd_dlg, uint32_t grbit) {
    if (!ctl3dv2_validate_flags(grbit)) {
        return 0u;
    }
    if (g_dlg_depth >= MAX_DLG_DEPTH) {
        return 0u;
    }
    g_dlg_stack[g_dlg_depth].hwnd_dlg = hwnd_dlg;
    g_dlg_stack[g_dlg_depth].grbit = grbit;
    g_dlg_depth++;
    return g_dlg_depth;
}

WASM_EXPORT uint32_t ctl3dv2_dlg_leave(void) {
    if (g_dlg_depth > 0u) {
        g_dlg_depth--;
    }
    return g_dlg_depth;
}

WASM_EXPORT uint32_t ctl3dv2_get_dlg_depth(void) {
    return g_dlg_depth;
}
