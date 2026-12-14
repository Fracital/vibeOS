/*
 * Windows 7 uxtheme.dll (6.1.7600, ImageBase 0x6ce70000, UxTheme.pdb, ts 0x4a5bdb38)
 * C11 reference decompilation for 1:1 #![forbid(unsafe_code)] Rust port.
 *
 * PORT-REF: uxtheme.dll:OpenThemeData (ord 134, VA 0x6ce773d2)
 * PORT-REF: uxtheme.dll:OpenThemeDataEx (ord 61, VA 0x6ce93d43)
 * PORT-REF: uxtheme.dll:CloseThemeData (ord 53, VA 0x6ce76a18)
 * PORT-REF: uxtheme.dll:CRenderObj::GetDrawObj (VA 0x6ce735ff)
 * PORT-REF: uxtheme.dll:CRenderObj::GetTextObj (VA 0x6ce72cb1)
 * PORT-REF: uxtheme.dll:DrawThemeBackground (ord 54, VA 0x6ce73982)
 * PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (ord 47, VA 0x6ce8d9da)
 * PORT-REF: uxtheme.dll:CImageFile::DrawBackground (VA 0x6ce73adf)
 * PORT-REF: uxtheme.dll:CImageFile::DrawImageInfo (VA 0x6ce73adf callee)
 * PORT-REF: uxtheme.dll:CBorderFill::DrawBackground (VA 0x6ce8dade target)
 * PORT-REF: uxtheme.dll:DrawThemeText (ord 59, VA 0x6ce74ea1)
 * PORT-REF: uxtheme.dll:DrawThemeTextEx (ord 70, VA 0x6ce763e6)
 * PORT-REF: uxtheme.dll:GetThemeBackgroundContentRect (ord 96, VA 0x6ce7cd2e)
 * PORT-REF: uxtheme.dll:CImageFile::GetBackgroundContentRect (VA 0x6ce7ccdf)
 * PORT-REF: uxtheme.dll:CBorderFill::GetBackgroundContentRect (VA 0x6ce98cb2)
 * PORT-REF: uxtheme.dll:GetThemeBackgroundExtent (ord 97, VA 0x6ce7f8bf)
 * PORT-REF: uxtheme.dll:GetThemePartSize (ord 110, VA 0x6ce7cdb1)
 * PORT-REF: uxtheme.dll:GetThemeColor (ord 101, VA 0x6ce7616c)
 * PORT-REF: uxtheme.dll:GetThemeMetric (ord 109, VA 0x6ce806e2)
 * PORT-REF: uxtheme.dll:IsThemePartDefined (ord 133, VA 0x6ce785b4)
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Win32 HRESULT and theme constants                                         */
/* ------------------------------------------------------------------------- */

typedef int32_t ux_hresult_t;

#define UX_S_OK              ((ux_hresult_t)0x00000000)
#define UX_E_POINTER         ((ux_hresult_t)0x80004003u)
#define UX_E_FAIL            ((ux_hresult_t)0x80004005u)
#define UX_E_INVALIDARG      ((ux_hresult_t)0x80070057u)
#define UX_E_HANDLE          ((ux_hresult_t)0x80070006u)
#define UX_E_PROP_NOT_FOUND  ((ux_hresult_t)0x80070490u)

/* BGTYPE (TMT_BGTYPE) */
#define UX_BG_IMAGEFILE      0
#define UX_BG_BORDERFILL     1
#define UX_BG_NONE           2

/* SIZINGTYPE (TMT_SIZINGTYPE) */
#define UX_ST_TRUESIZE       0
#define UX_ST_STRETCH        1
#define UX_ST_TILE           2

/* HALIGN / VALIGN */
#define UX_HA_LEFT           0
#define UX_HA_CENTER         1
#define UX_HA_RIGHT          2

#define UX_VA_TOP            0
#define UX_VA_CENTER         1
#define UX_VA_BOTTOM         2

/* BORDERTYPE (TMT_BORDERTYPE) */
#define UX_BT_RECT           0
#define UX_BT_ROUNDRECT      1
#define UX_BT_ELLIPSE        2

/* FILLTYPE (TMT_FILLTYPE) */
#define UX_FT_SOLID          0
#define UX_FT_VERTGRADIENT   1
#define UX_FT_HORZGRADIENT   2
#define UX_FT_RADIALGRADIENT 3
#define UX_FT_TILEIMAGE      4

/* DTBGOPTS flags */
#define UX_DTBG_CLIPRECT        0x00000001u
#define UX_DTBG_DRAWSOLID       0x00000002u
#define UX_DTBG_OMITBORDER      0x00000004u
#define UX_DTBG_OMITCONTENT     0x00000008u
#define UX_DTBG_COMPUTINGREGION 0x00000010u
#define UX_DTBG_MIRRORDC        0x00000020u
#define UX_DTBG_NOMIRROR        0x00000040u

/* DTTOPTS flags */
#define UX_DTT_TEXTCOLOR     0x00000001u
#define UX_DTT_BORDERCOLOR   0x00000002u
#define UX_DTT_SHADOWCOLOR   0x00000004u
#define UX_DTT_SHADOWTYPE    0x00000008u
#define UX_DTT_SHADOWOFFSET  0x00000010u
#define UX_DTT_BORDERSIZE    0x00000020u
#define UX_DTT_CALCRECT      0x00000200u
#define UX_DTT_GLOWSIZE      0x00000800u
#define UX_DTT_COMPOSITED    0x00002000u

/* TEXTSHADOWTYPE */
#define UX_TST_NONE          0
#define UX_TST_SINGLE        1
#define UX_TST_CONTINUOUS    2

/* DrawText alignment flags */
#define UX_DT_TOP            0x00000000u
#define UX_DT_LEFT           0x00000000u
#define UX_DT_CENTER         0x00000001u
#define UX_DT_RIGHT          0x00000002u
#define UX_DT_VCENTER        0x00000004u
#define UX_DT_BOTTOM         0x00000008u
#define UX_DT_SINGLELINE     0x00000020u
#define UX_DT_CALCRECT       0x00000400u

/* THEMESIZE (GetThemePartSize) */
#define UX_TS_MIN            0
#define UX_TS_TRUE           1
#define UX_TS_DRAW           2

/* Common TMT_* property IDs (vssym32.h / tmschema.h) */
#define UX_TMT_BORDERSIZE        2403
#define UX_TMT_ROUNDCORNERWIDTH  2404
#define UX_TMT_ROUNDCORNERHEIGHT 2405
#define UX_TMT_GRADIENTRATIO1    2406
#define UX_TMT_GRADIENTRATIO2    2407
#define UX_TMT_GRADIENTRATIO3    2408
#define UX_TMT_GRADIENTRATIO4    2409
#define UX_TMT_GRADIENTRATIO5    2410
#define UX_TMT_WIDTH             2416
#define UX_TMT_HEIGHT            2417
#define UX_TMT_TEXTGLOWSIZE      2425
#define UX_TMT_CAPTIONBARHEIGHT  1205
#define UX_TMT_SCROLLBARWIDTH    1202
#define UX_TMT_SCROLLBARHEIGHT   1203

#define UX_TMT_BORDERCOLOR       3801
#define UX_TMT_FILLCOLOR         3802
#define UX_TMT_TEXTCOLOR         3803
#define UX_TMT_GRADIENTCOLOR1    3810
#define UX_TMT_GRADIENTCOLOR2    3811
#define UX_TMT_GRADIENTCOLOR3    3812
#define UX_TMT_GRADIENTCOLOR4    3813
#define UX_TMT_GRADIENTCOLOR5    3814
#define UX_TMT_TEXTSHADOWCOLOR   3818
#define UX_TMT_GLOWCOLOR         3816

/* Canonical theme class IDs */
typedef enum ux_theme_class_id {
    UX_CLASS_UNKNOWN = 0,
    UX_CLASS_BUTTON = 1,
    UX_CLASS_EDIT = 2,
    UX_CLASS_COMBOBOX = 3,
    UX_CLASS_LISTVIEW = 4,
    UX_CLASS_TREEVIEW = 5,
    UX_CLASS_HEADER = 6,
    UX_CLASS_SCROLLBAR = 7,
    UX_CLASS_TAB = 8,
    UX_CLASS_PROGRESS = 9,
    UX_CLASS_TRACKBAR = 10,
    UX_CLASS_MENU = 11,
    UX_CLASS_TOOLTIP = 12,
    UX_CLASS_TASKBAR = 13,
    UX_CLASS_TASKBAND = 14,
    UX_CLASS_STARTPANEL = 15,
    UX_CLASS_WINDOW = 16
} ux_theme_class_id_t;

/* Canonical control state IDs (matches PBS/CBS/ETS/LISS/etc. conventions) */
#define UX_STATE_DEFAULT         0
#define UX_STATE_NORMAL          1
#define UX_STATE_HOT             2
#define UX_STATE_PRESSED         3
#define UX_STATE_DISABLED        4
#define UX_STATE_DEFAULTED       5
#define UX_STATE_CHECKEDNORMAL   5
#define UX_STATE_CHECKEDHOT      6
#define UX_STATE_CHECKEDPRESSED  7
#define UX_STATE_CHECKEDDISABLED 8
#define UX_STATE_MIXEDNORMAL     9
#define UX_STATE_MIXEDHOT        10
#define UX_STATE_MIXEDPRESSED    11
#define UX_STATE_MIXEDDISABLED   12

/* Default chroma key magenta (#FF00FF in RGBA: R=255, G=0, B=255) */
#define UX_CHROMA_MAGENTA_RGB    0x00FF00FFu

/* ------------------------------------------------------------------------- */
/* Geometry and framebuffer structures                                       */
/* ------------------------------------------------------------------------- */

typedef struct ux_rect {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} ux_rect_t;

typedef struct ux_point {
    int32_t x;
    int32_t y;
} ux_point_t;

typedef struct ux_size {
    int32_t cx;
    int32_t cy;
} ux_size_t;

/* Win32 MARGINS layout: offsets 0x0, 0x4, 0x8, 0xC */
typedef struct ux_margins {
    int32_t cx_left_width;
    int32_t cx_right_width;
    int32_t cy_top_height;
    int32_t cy_bottom_height;
} ux_margins_t;

typedef struct ux_rgba_surface {
    uint8_t *pixels;
    uint32_t width;
    uint32_t height;
    uint32_t stride_px;
} ux_rgba_surface_t;

typedef struct ux_rgba_image {
    const uint8_t *pixels;
    uint32_t width;
    uint32_t height;
    uint32_t stride_px;
} ux_rgba_image_t;

/* Win32 DTBGOPTS (sizeof == 24 on x86) */
typedef struct ux_dtbgopts {
    uint32_t dw_size;
    uint32_t dw_flags;
    ux_rect_t rc_clip;
} ux_dtbgopts_t;

/* Win32 DTTOPTS */
typedef struct ux_dttopts {
    uint32_t dw_size;
    uint32_t dw_flags;
    uint32_t cr_text;        /* 0x00BBGGRR (Win32 COLORREF) or 0xAARRGGBB helper */
    uint32_t cr_border;
    uint32_t cr_shadow;
    int32_t i_text_shadow_type;
    ux_point_t pt_shadow_offset;
    int32_t i_border_size;
    int32_t i_glow_size;
} ux_dttopts_t;

typedef struct ux_image_info {
    ux_rgba_image_t image;
    ux_margins_t sizing_margins;
    ux_margins_t content_margins;
    int32_t sizing_type;           /* UX_ST_* */
    int32_t halign;                /* UX_HA_* */
    int32_t valign;                /* UX_VA_* */
    bool transparent;              /* chroma-key transparency */
    uint32_t transparent_rgb;      /* 0x00RRGGBB, default 0x00FF00FF */
    bool premultiplied_alpha;      /* true for GDI AlphaBlend premul RGBA */
    bool border_only;
} ux_image_info_t;

typedef struct ux_border_fill {
    int32_t border_type;           /* UX_BT_* */
    int32_t fill_type;             /* UX_FT_* */
    int32_t border_size;
    int32_t round_corner_width;
    int32_t round_corner_height;
    uint8_t border_rgba[4];
    uint8_t fill_rgba[4];
    uint8_t gradient_colors[5][4];
    uint8_t gradient_ratios[5];    /* 0..255 weights summing to 255 */
    uint32_t gradient_stop_count;  /* 2..5 */
    ux_margins_t content_margins;
} ux_border_fill_t;

typedef struct ux_prop_color {
    int32_t prop_id;
    uint8_t rgba[4];
} ux_prop_color_t;

typedef struct ux_prop_metric {
    int32_t prop_id;
    int32_t value;
} ux_prop_metric_t;

typedef struct ux_part_state_entry {
    int32_t part_id;
    int32_t state_id;
    int32_t bg_type;               /* UX_BG_IMAGEFILE / UX_BG_BORDERFILL / UX_BG_NONE */
    ux_image_info_t image_info;
    ux_border_fill_t border_fill;
    ux_size_t true_size;
    ux_prop_color_t colors[12];
    uint32_t color_count;
    ux_prop_metric_t metrics[12];
    uint32_t metric_count;
} ux_part_state_entry_t;

typedef struct ux_render_obj {
    ux_theme_class_id_t class_id;
    uint32_t open_flags;
    const ux_part_state_entry_t *entries;
    uint32_t entry_count;
} ux_render_obj_t;

/* Text rendering callback hook (matches crate::ported::text_render::draw_text_rgba32) */
typedef void (*ux_draw_text_fn)(
    uint8_t *buf,
    size_t stride_px,
    int32_t x,
    int32_t y,
    const char *text,
    const uint8_t rgba[4],
    float size_px,
    int32_t max_x
);

typedef int32_t (*ux_measure_text_fn)(const char *text, float size_px);

/* ------------------------------------------------------------------------- */
/* Small integer and color helpers                                           */
/* ------------------------------------------------------------------------- */

static inline int32_t ux_min_i32(int32_t a, int32_t b) { return a < b ? a : b; }
static inline int32_t ux_max_i32(int32_t a, int32_t b) { return a > b ? a : b; }

static inline int32_t ux_clamp_i32(int32_t v, int32_t lo, int32_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline uint8_t ux_clamp_u8(int32_t v) {
    if (v < 0) return 0u;
    if (v > 255) return 255u;
    return (uint8_t)v;
}

static inline void ux_colorref_to_rgba(uint32_t colorref, uint8_t out_rgba[4]) {
    out_rgba[0] = (uint8_t)(colorref & 0xFFu);
    out_rgba[1] = (uint8_t)((colorref >> 8) & 0xFFu);
    out_rgba[2] = (uint8_t)((colorref >> 16) & 0xFFu);
    out_rgba[3] = 0xFFu;
}

static inline ux_rect_t ux_rect_intersect(ux_rect_t a, ux_rect_t b) {
    ux_rect_t r;
    r.left = ux_max_i32(a.left, b.left);
    r.top = ux_max_i32(a.top, b.top);
    r.right = ux_min_i32(a.right, b.right);
    r.bottom = ux_min_i32(a.bottom, b.bottom);
    return r;
}

static inline bool ux_rect_is_empty(ux_rect_t r) {
    return r.left >= r.right || r.top >= r.bottom;
}

/* Straight-alpha SRC_OVER blend into straight-alpha RGBA32 destination */
static inline void ux_blend_straight_px(uint8_t *dst, uint8_t sr, uint8_t sg, uint8_t sb, uint8_t sa) {
    if (sa == 0u) return;
    if (sa == 255u) {
        dst[0] = sr;
        dst[1] = sg;
        dst[2] = sb;
        dst[3] = 255u;
        return;
    }
    uint32_t a = (uint32_t)sa;
    uint32_t inv = 255u - a;
    dst[0] = (uint8_t)(((uint32_t)sr * a + (uint32_t)dst[0] * inv + 127u) / 255u);
    dst[1] = (uint8_t)(((uint32_t)sg * a + (uint32_t)dst[1] * inv + 127u) / 255u);
    dst[2] = (uint8_t)(((uint32_t)sb * a + (uint32_t)dst[2] * inv + 127u) / 255u);
    uint32_t out_a = a + (((uint32_t)dst[3] * inv + 127u) / 255u);
    dst[3] = (uint8_t)(out_a > 255u ? 255u : out_a);
}

/* Premultiplied-alpha SRC_OVER blend (GdiAlphaBlend AC_SRC_ALPHA) */
static inline void ux_blend_premul_px(uint8_t *dst, uint8_t sr, uint8_t sg, uint8_t sb, uint8_t sa) {
    if (sa == 0u && sr == 0u && sg == 0u && sb == 0u) return;
    if (sa == 255u) {
        dst[0] = sr;
        dst[1] = sg;
        dst[2] = sb;
        dst[3] = 255u;
        return;
    }
    uint32_t inv = 255u - (uint32_t)sa;
    uint32_t r = (uint32_t)sr + (((uint32_t)dst[0] * inv + 127u) / 255u);
    uint32_t g = (uint32_t)sg + (((uint32_t)dst[1] * inv + 127u) / 255u);
    uint32_t b = (uint32_t)sb + (((uint32_t)dst[2] * inv + 127u) / 255u);
    uint32_t a = (uint32_t)sa + (((uint32_t)dst[3] * inv + 127u) / 255u);
    dst[0] = (uint8_t)(r > 255u ? 255u : r);
    dst[1] = (uint8_t)(g > 255u ? 255u : g);
    dst[2] = (uint8_t)(b > 255u ? 255u : b);
    dst[3] = (uint8_t)(a > 255u ? 255u : a);
}

static inline char ux_ascii_upper(char c) {
    if (c >= 'a' && c <= 'z') return (char)(c - ('a' - 'A'));
    return c;
}

static bool ux_str_eq_ci_n(const char *a, size_t a_len, const char *b) {
    size_t b_len = strlen(b);
    if (a_len != b_len) return false;
    for (size_t i = 0; i < a_len; ++i) {
        if (ux_ascii_upper(a[i]) != ux_ascii_upper(b[i])) return false;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* 1. OpenThemeData / CRenderObj::GetPartState                               */
/* ------------------------------------------------------------------------- */

/*
 * PORT-REF: uxtheme.dll:OpenThemeData (ord 134, VA 0x6ce773d2)
 * PORT-REF: uxtheme.dll:OpenThemeDataEx (ord 61, VA 0x6ce93d43)
 *
 * Parses a semicolon-delimited Win32 class list (for example
 * "Explorer::ListView;ListView" or "BUTTON"). Strips optional "App::"
 * subclass prefix and matches the first known theme class case-insensitively.
 */
static ux_theme_class_id_t ux_match_single_class(const char *tok, size_t len) {
    /* Strip optional "AppName::" prefix */
    for (size_t i = 0; i + 1 < len; ++i) {
        if (tok[i] == ':' && tok[i + 1] == ':') {
            tok += i + 2;
            len -= i + 2;
            break;
        }
    }
    while (len > 0 && (*tok == ' ' || *tok == '\t')) {
        ++tok;
        --len;
    }
    while (len > 0 && (tok[len - 1] == ' ' || tok[len - 1] == '\t')) {
        --len;
    }
    if (len == 0) return UX_CLASS_UNKNOWN;

    if (ux_str_eq_ci_n(tok, len, "BUTTON"))     return UX_CLASS_BUTTON;
    if (ux_str_eq_ci_n(tok, len, "EDIT"))       return UX_CLASS_EDIT;
    if (ux_str_eq_ci_n(tok, len, "COMBOBOX"))   return UX_CLASS_COMBOBOX;
    if (ux_str_eq_ci_n(tok, len, "LISTVIEW"))   return UX_CLASS_LISTVIEW;
    if (ux_str_eq_ci_n(tok, len, "TREEVIEW"))   return UX_CLASS_TREEVIEW;
    if (ux_str_eq_ci_n(tok, len, "HEADER"))     return UX_CLASS_HEADER;
    if (ux_str_eq_ci_n(tok, len, "SCROLLBAR"))  return UX_CLASS_SCROLLBAR;
    if (ux_str_eq_ci_n(tok, len, "TAB"))        return UX_CLASS_TAB;
    if (ux_str_eq_ci_n(tok, len, "PROGRESS"))   return UX_CLASS_PROGRESS;
    if (ux_str_eq_ci_n(tok, len, "TRACKBAR"))   return UX_CLASS_TRACKBAR;
    if (ux_str_eq_ci_n(tok, len, "MENU"))       return UX_CLASS_MENU;
    if (ux_str_eq_ci_n(tok, len, "TOOLTIP"))    return UX_CLASS_TOOLTIP;
    if (ux_str_eq_ci_n(tok, len, "TASKBAR"))    return UX_CLASS_TASKBAR;
    if (ux_str_eq_ci_n(tok, len, "TASKBAND"))   return UX_CLASS_TASKBAND;
    if (ux_str_eq_ci_n(tok, len, "STARTPANEL")) return UX_CLASS_STARTPANEL;
    if (ux_str_eq_ci_n(tok, len, "WINDOW"))     return UX_CLASS_WINDOW;
    return UX_CLASS_UNKNOWN;
}

ux_theme_class_id_t ux_parse_class_list(const char *psz_class_list) {
    if (psz_class_list == NULL) return UX_CLASS_UNKNOWN;
    const char *p = psz_class_list;
    while (*p != '\0') {
        const char *start = p;
        while (*p != '\0' && *p != ';') {
            ++p;
        }
        size_t len = (size_t)(p - start);
        ux_theme_class_id_t cid = ux_match_single_class(start, len);
        if (cid != UX_CLASS_UNKNOWN) {
            return cid;
        }
        if (*p == ';') ++p;
    }
    return UX_CLASS_UNKNOWN;
}

ux_hresult_t ux_open_theme_data_ex(
    const char *psz_class_list,
    uint32_t dw_flags,
    const ux_part_state_entry_t *entries,
    uint32_t entry_count,
    ux_render_obj_t *out_obj
) {
    if (out_obj == NULL || psz_class_list == NULL) return UX_E_POINTER;
    ux_theme_class_id_t cid = ux_parse_class_list(psz_class_list);
    if (cid == UX_CLASS_UNKNOWN) {
        memset(out_obj, 0, sizeof(*out_obj));
        return UX_E_FAIL;
    }
    out_obj->class_id = cid;
    out_obj->open_flags = dw_flags;
    out_obj->entries = entries;
    out_obj->entry_count = entry_count;
    return UX_S_OK;
}

ux_hresult_t ux_open_theme_data(
    const char *psz_class_list,
    const ux_part_state_entry_t *entries,
    uint32_t entry_count,
    ux_render_obj_t *out_obj
) {
    return ux_open_theme_data_ex(psz_class_list, 0u, entries, entry_count, out_obj);
}

static const ux_part_state_entry_t *ux_find_exact_entry(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id
) {
    if (obj == NULL || obj->entries == NULL) return NULL;
    for (uint32_t i = 0; i < obj->entry_count; ++i) {
        if (obj->entries[i].part_id == part_id && obj->entries[i].state_id == state_id) {
            return &obj->entries[i];
        }
    }
    return NULL;
}

/*
 * State fallback parent:
 *   HOT(2) -> NORMAL(1)
 *   PRESSED(3) -> NORMAL(1)
 *   DISABLED(4) -> NORMAL(1)
 *   CHECKEDHOT(6) / CHECKEDPRESSED(7) / CHECKEDDISABLED(8) -> CHECKEDNORMAL(5) -> NORMAL(1)
 *   MIXEDHOT(10) / MIXEDPRESSED(11) / MIXEDDISABLED(12) -> MIXEDNORMAL(9) -> NORMAL(1)
 *   any state > 1 -> NORMAL(1) -> DEFAULT(0)
 */
static int32_t ux_fallback_state(int32_t state_id) {
    switch (state_id) {
        case UX_STATE_HOT:
        case UX_STATE_PRESSED:
        case UX_STATE_DISABLED:
        case UX_STATE_CHECKEDNORMAL:
        case UX_STATE_MIXEDNORMAL:
            return UX_STATE_NORMAL;
        case UX_STATE_CHECKEDHOT:
        case UX_STATE_CHECKEDPRESSED:
        case UX_STATE_CHECKEDDISABLED:
            return UX_STATE_CHECKEDNORMAL;
        case UX_STATE_MIXEDHOT:
        case UX_STATE_MIXEDPRESSED:
        case UX_STATE_MIXEDDISABLED:
            return UX_STATE_MIXEDNORMAL;
        case UX_STATE_NORMAL:
            return UX_STATE_DEFAULT;
        case UX_STATE_DEFAULT:
            return -1;
        default:
            return state_id > UX_STATE_NORMAL ? UX_STATE_NORMAL : UX_STATE_DEFAULT;
    }
}

/*
 * PORT-REF: uxtheme.dll:CRenderObj::GetDrawObj (VA 0x6ce735ff)
 * PORT-REF: uxtheme.dll:CRenderObj::GetTextObj (VA 0x6ce72cb1)
 */
const ux_part_state_entry_t *ux_render_obj_get_part_state(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id
) {
    if (obj == NULL || obj->entries == NULL || obj->entry_count == 0u) return NULL;
    if (part_id < 0) part_id = 0;
    if (state_id < 0) state_id = 0;

    int32_t cur = state_id;
    for (int32_t step = 0; step < 8 && cur >= 0; ++step) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, part_id, cur);
        if (e != NULL) return e;
        cur = ux_fallback_state(cur);
    }

    if (part_id != 0) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, 0, UX_STATE_NORMAL);
        if (e != NULL) return e;
        e = ux_find_exact_entry(obj, 0, UX_STATE_DEFAULT);
        if (e != NULL) return e;
    }
    return NULL;
}

/* PORT-REF: uxtheme.dll:IsThemePartDefined (ord 133, VA 0x6ce785b4) */
bool ux_is_theme_part_defined(const ux_render_obj_t *obj, int32_t part_id, int32_t state_id) {
    if (obj == NULL || obj->entries == NULL) return false;
    if (state_id == 0) {
        for (uint32_t i = 0; i < obj->entry_count; ++i) {
            if (obj->entries[i].part_id == part_id) return true;
        }
        return false;
    }
    return ux_find_exact_entry(obj, part_id, state_id) != NULL;
}

/* ------------------------------------------------------------------------- */
/* 2. CImageFile::DrawImageInfo (9-Slice + SIZINGTYPE + DTBGOPTS)            */
/* ------------------------------------------------------------------------- */

static void ux_blit_region_stretch_or_tile(
    ux_rgba_surface_t *dst,
    const ux_image_info_t *info,
    ux_rect_t src_rc,
    ux_rect_t dst_rc,
    ux_rect_t clip_rc,
    bool tile_x,
    bool tile_y
) {
    ux_rect_t vis = ux_rect_intersect(dst_rc, clip_rc);
    if (ux_rect_is_empty(vis)) return;

    int32_t sw = src_rc.right - src_rc.left;
    int32_t sh = src_rc.bottom - src_rc.top;
    int32_t dw = dst_rc.right - dst_rc.left;
    int32_t dh = dst_rc.bottom - dst_rc.top;
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;

    uint8_t key_r = (uint8_t)((info->transparent_rgb >> 16) & 0xFFu);
    uint8_t key_g = (uint8_t)((info->transparent_rgb >> 8) & 0xFFu);
    uint8_t key_b = (uint8_t)(info->transparent_rgb & 0xFFu);

    for (int32_t y = vis.top; y < vis.bottom; ++y) {
        int32_t rel_y = y - dst_rc.top;
        int32_t sy = tile_y ? (src_rc.top + (rel_y % sh))
                            : (src_rc.top + (int32_t)(((int64_t)rel_y * (int64_t)sh) / (int64_t)dh));
        sy = ux_clamp_i32(sy, 0, (int32_t)info->image.height - 1);

        const uint8_t *src_row = info->image.pixels + ((size_t)sy * (size_t)info->image.stride_px * 4u);
        uint8_t *dst_row = dst->pixels + ((size_t)y * (size_t)dst->stride_px * 4u);

        for (int32_t x = vis.left; x < vis.right; ++x) {
            int32_t rel_x = x - dst_rc.left;
            int32_t sx = tile_x ? (src_rc.left + (rel_x % sw))
                                : (src_rc.left + (int32_t)(((int64_t)rel_x * (int64_t)sw) / (int64_t)dw));
            sx = ux_clamp_i32(sx, 0, (int32_t)info->image.width - 1);

            const uint8_t *sp = src_row + ((size_t)sx * 4u);
            if (info->transparent && sp[0] == key_r && sp[1] == key_g && sp[2] == key_b) {
                continue;
            }
            uint8_t *dp = dst_row + ((size_t)x * 4u);
            if (info->premultiplied_alpha) {
                ux_blend_premul_px(dp, sp[0], sp[1], sp[2], sp[3]);
            } else {
                ux_blend_straight_px(dp, sp[0], sp[1], sp[2], sp[3]);
            }
        }
    }
}

/*
 * PORT-REF: uxtheme.dll:CImageFile::DrawBackground (VA 0x6ce73adf)
 * PORT-REF: uxtheme.dll:CImageFile::DrawImageInfo
 */
ux_hresult_t ux_image_file_draw_image_info(
    ux_rgba_surface_t *dst,
    const ux_image_info_t *info,
    ux_rect_t rc,
    const ux_dtbgopts_t *opts
) {
    if (dst == NULL || dst->pixels == NULL || info == NULL || info->image.pixels == NULL) {
        return UX_E_POINTER;
    }
    if (opts != NULL && opts->dw_size != 0u && opts->dw_size != (uint32_t)sizeof(ux_dtbgopts_t)) {
        return UX_E_INVALIDARG;
    }
    if (info->image.width == 0u || info->image.height == 0u) return UX_S_OK;
    if (ux_rect_is_empty(rc)) return UX_S_OK;

    ux_rect_t fb_rc = { 0, 0, (int32_t)dst->width, (int32_t)dst->height };
    ux_rect_t clip_rc = fb_rc;
    uint32_t flags = (opts != NULL) ? opts->dw_flags : 0u;
    if ((flags & UX_DTBG_CLIPRECT) != 0u) {
        clip_rc = ux_rect_intersect(clip_rc, opts->rc_clip);
    }
    if (ux_rect_is_empty(clip_rc)) return UX_S_OK;

    int32_t img_w = (int32_t)info->image.width;
    int32_t img_h = (int32_t)info->image.height;

    /* ST_TRUESIZE: unscaled glyph aligned by HALIGN / VALIGN */
    if (info->sizing_type == UX_ST_TRUESIZE) {
        if ((flags & UX_DTBG_OMITCONTENT) != 0u) return UX_S_OK;
        int32_t dx = rc.left;
        if (info->halign == UX_HA_CENTER) {
            dx = rc.left + ((rc.right - rc.left) - img_w) / 2;
        } else if (info->halign == UX_HA_RIGHT) {
            dx = rc.right - img_w;
        }
        int32_t dy = rc.top;
        if (info->valign == UX_VA_CENTER) {
            dy = rc.top + ((rc.bottom - rc.top) - img_h) / 2;
        } else if (info->valign == UX_VA_BOTTOM) {
            dy = rc.bottom - img_h;
        }
        ux_rect_t src_all = { 0, 0, img_w, img_h };
        ux_rect_t dst_true = { dx, dy, dx + img_w, dy + img_h };
        ux_rect_t dst_clip = ux_rect_intersect(clip_rc, rc);
        ux_blit_region_stretch_or_tile(dst, info, src_all, dst_true, dst_clip, false, false);
        return UX_S_OK;
    }

    /* 9-slice grid partitioning using SizingMargins */
    int32_t ml = ux_clamp_i32(info->sizing_margins.cx_left_width, 0, img_w);
    int32_t mr = ux_clamp_i32(info->sizing_margins.cx_right_width, 0, img_w - ml);
    int32_t mt = ux_clamp_i32(info->sizing_margins.cy_top_height, 0, img_h);
    int32_t mb = ux_clamp_i32(info->sizing_margins.cy_bottom_height, 0, img_h - mt);

    int32_t dw = rc.right - rc.left;
    int32_t dh = rc.bottom - rc.top;

    /* Clamp destination corner margins when destination is narrower/shorter than corners */
    int32_t dl = ml;
    int32_t dr = mr;
    if (dl + dr > dw && (dl + dr) > 0) {
        dl = (int32_t)(((int64_t)ml * (int64_t)dw) / (int64_t)(ml + mr));
        dr = dw - dl;
    }
    int32_t dt = mt;
    int32_t db = mb;
    if (dt + db > dh && (dt + db) > 0) {
        dt = (int32_t)(((int64_t)mt * (int64_t)dh) / (int64_t)(mt + mb));
        db = dh - dt;
    }

    int32_t sx[4] = { 0, ml, img_w - mr, img_w };
    int32_t sy[4] = { 0, mt, img_h - mb, img_h };
    int32_t dx[4] = { rc.left, rc.left + dl, rc.right - dr, rc.right };
    int32_t dy[4] = { rc.top,  rc.top + dt,  rc.bottom - db, rc.bottom };

    bool omit_border = (flags & UX_DTBG_OMITBORDER) != 0u;
    bool omit_content = (flags & UX_DTBG_OMITCONTENT) != 0u || info->border_only;
    bool is_tile = (info->sizing_type == UX_ST_TILE);

    for (int32_t row = 0; row < 3; ++row) {
        for (int32_t col = 0; col < 3; ++col) {
            bool is_center = (row == 1 && col == 1);
            if (is_center && omit_content) continue;
            if (!is_center && omit_border) continue;

            ux_rect_t src_cell = { sx[col], sy[row], sx[col + 1], sy[row + 1] };
            ux_rect_t dst_cell = { dx[col], dy[row], dx[col + 1], dy[row + 1] };
            if (ux_rect_is_empty(src_cell) || ux_rect_is_empty(dst_cell)) continue;

            bool tile_x = is_tile && (col == 1);
            bool tile_y = is_tile && (row == 1);
            ux_blit_region_stretch_or_tile(dst, info, src_cell, dst_cell, clip_rc, tile_x, tile_y);
        }
    }
    return UX_S_OK;
}

/* ------------------------------------------------------------------------- */
/* 3. CBorderFill::DrawBackground                                            */
/* ------------------------------------------------------------------------- */

static bool ux_point_in_shape(
    int32_t x,
    int32_t y,
    ux_rect_t rc,
    int32_t border_type,
    int32_t rx,
    int32_t ry
) {
    if (x < rc.left || x >= rc.right || y < rc.top || y >= rc.bottom) return false;
    int32_t w = rc.right - rc.left;
    int32_t h = rc.bottom - rc.top;
    if (w <= 0 || h <= 0) return false;

    if (border_type == UX_BT_RECT) {
        return true;
    }
    if (border_type == UX_BT_ELLIPSE) {
        double cx = (double)rc.left + (double)w * 0.5;
        double cy = (double)rc.top + (double)h * 0.5;
        double a = (double)w * 0.5;
        double b = (double)h * 0.5;
        double nx = ((double)x + 0.5 - cx) / a;
        double ny = ((double)y + 0.5 - cy) / b;
        return (nx * nx + ny * ny) <= 1.0;
    }
    /* UX_BT_ROUNDRECT */
    int32_t crx = ux_clamp_i32(rx, 0, w / 2);
    int32_t cry = ux_clamp_i32(ry, 0, h / 2);
    if (crx <= 0 || cry <= 0) return true;

    int32_t lx = x - rc.left;
    int32_t ly = y - rc.top;
    int32_t dx = 0;
    int32_t dy = 0;
    if (lx < crx) dx = crx - lx - 1;
    else if (lx >= w - crx) dx = lx - (w - crx);
    if (ly < cry) dy = cry - ly - 1;
    else if (ly >= h - cry) dy = ly - (h - cry);

    if (dx == 0 || dy == 0) return true;
    double nx = ((double)dx + 0.5) / (double)crx;
    double ny = ((double)dy + 0.5) / (double)cry;
    return (nx * nx + ny * ny) <= 1.0;
}

static void ux_eval_gradient(const ux_border_fill_t *bf, double t, uint8_t out_rgba[4]) {
    if (t < 0.0) t = 0.0;
    if (t > 1.0) t = 1.0;

    uint32_t n = bf->gradient_stop_count;
    if (n < 2u) {
        memcpy(out_rgba, bf->fill_rgba, 4u);
        return;
    }
    if (n > 5u) n = 5u;

    /* Compute cumulative stop positions from gradient_ratios (0..255) */
    double total = 0.0;
    for (uint32_t i = 0; i < n; ++i) {
        total += (double)bf->gradient_ratios[i];
    }
    double pos[5];
    if (total <= 0.0) {
        for (uint32_t i = 0; i < n; ++i) {
            pos[i] = (double)i / (double)(n - 1u);
        }
    } else {
        double acc = 0.0;
        pos[0] = 0.0;
        for (uint32_t i = 1; i < n; ++i) {
            acc += (double)bf->gradient_ratios[i - 1u];
            pos[i] = acc / total;
        }
        pos[n - 1u] = 1.0;
    }

    uint32_t seg = n - 2u;
    for (uint32_t i = 0; i + 1u < n; ++i) {
        if (t <= pos[i + 1u] || i + 2u == n) {
            seg = i;
            break;
        }
    }
    double span = pos[seg + 1u] - pos[seg];
    double f = (span > 1e-9) ? ((t - pos[seg]) / span) : 0.0;
    if (f < 0.0) f = 0.0;
    if (f > 1.0) f = 1.0;

    for (int c = 0; c < 4; ++c) {
        double v0 = (double)bf->gradient_colors[seg][c];
        double v1 = (double)bf->gradient_colors[seg + 1u][c];
        out_rgba[c] = ux_clamp_u8((int32_t)(v0 + (v1 - v0) * f + 0.5));
    }
}

/*
 * PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (VA 0x6ce8d9da -> 0x6ce8dade)
 * PORT-REF: uxtheme.dll:CBorderFill::DrawBackground
 */
ux_hresult_t ux_border_fill_draw_background(
    ux_rgba_surface_t *dst,
    const ux_border_fill_t *bf,
    ux_rect_t rc,
    const ux_dtbgopts_t *opts
) {
    if (dst == NULL || dst->pixels == NULL || bf == NULL) return UX_E_POINTER;
    if (opts != NULL && opts->dw_size != 0u && opts->dw_size != (uint32_t)sizeof(ux_dtbgopts_t)) {
        return UX_E_INVALIDARG;
    }
    if (ux_rect_is_empty(rc)) return UX_S_OK;

    ux_rect_t fb_rc = { 0, 0, (int32_t)dst->width, (int32_t)dst->height };
    ux_rect_t clip_rc = fb_rc;
    uint32_t flags = (opts != NULL) ? opts->dw_flags : 0u;
    if ((flags & UX_DTBG_CLIPRECT) != 0u) {
        clip_rc = ux_rect_intersect(clip_rc, opts->rc_clip);
    }
    ux_rect_t vis = ux_rect_intersect(rc, clip_rc);
    if (ux_rect_is_empty(vis)) return UX_S_OK;

    bool omit_border = (flags & UX_DTBG_OMITBORDER) != 0u;
    bool omit_content = (flags & UX_DTBG_OMITCONTENT) != 0u;
    int32_t bsz = bf->border_size > 0 ? bf->border_size : 0;

    ux_rect_t inner_rc = {
        rc.left + bsz,
        rc.top + bsz,
        rc.right - bsz,
        rc.bottom - bsz
    };
    int32_t inner_rx = ux_max_i32(0, bf->round_corner_width - bsz);
    int32_t inner_ry = ux_max_i32(0, bf->round_corner_height - bsz);

    int32_t w = rc.right - rc.left;
    int32_t h = rc.bottom - rc.top;
    double cx = (double)rc.left + (double)w * 0.5;
    double cy = (double)rc.top + (double)h * 0.5;
    double rad_x = (double)w * 0.5;
    double rad_y = (double)h * 0.5;

    for (int32_t y = vis.top; y < vis.bottom; ++y) {
        uint8_t *row = dst->pixels + ((size_t)y * (size_t)dst->stride_px * 4u);
        for (int32_t x = vis.left; x < vis.right; ++x) {
            bool in_outer = ux_point_in_shape(x, y, rc, bf->border_type, bf->round_corner_width, bf->round_corner_height);
            if (!in_outer) continue;

            bool in_inner = (bsz == 0)
                ? true
                : (!ux_rect_is_empty(inner_rc) &&
                   ux_point_in_shape(x, y, inner_rc, bf->border_type, inner_rx, inner_ry));

            uint8_t *dp = row + ((size_t)x * 4u);
            if (!in_inner) {
                if (!omit_border) {
                    ux_blend_straight_px(dp, bf->border_rgba[0], bf->border_rgba[1], bf->border_rgba[2], bf->border_rgba[3]);
                }
            } else if (!omit_content) {
                uint8_t fill[4];
                if (bf->fill_type == UX_FT_VERTGRADIENT) {
                    double t = (h > 1) ? ((double)(y - rc.top) / (double)(h - 1)) : 0.0;
                    ux_eval_gradient(bf, t, fill);
                } else if (bf->fill_type == UX_FT_HORZGRADIENT) {
                    double t = (w > 1) ? ((double)(x - rc.left) / (double)(w - 1)) : 0.0;
                    ux_eval_gradient(bf, t, fill);
                } else if (bf->fill_type == UX_FT_RADIALGRADIENT) {
                    double nx = (rad_x > 0.0) ? (((double)x + 0.5 - cx) / rad_x) : 0.0;
                    double ny = (rad_y > 0.0) ? (((double)y + 0.5 - cy) / rad_y) : 0.0;
                    double dist2 = nx * nx + ny * ny;
                    /* Simple Newton sqrt without requiring -lm */
                    double dist = 0.0;
                    if (dist2 > 0.0) {
                        dist = dist2 > 1.0 ? 1.0 : dist2;
                        for (int it = 0; it < 6; ++it) {
                            dist = 0.5 * (dist + dist2 / dist);
                        }
                    }
                    ux_eval_gradient(bf, dist, fill);
                } else {
                    memcpy(fill, bf->fill_rgba, 4u);
                }
                ux_blend_straight_px(dp, fill[0], fill[1], fill[2], fill[3]);
            }
        }
    }
    return UX_S_OK;
}

/* PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (ord 47, VA 0x6ce8d9da) */
ux_hresult_t ux_draw_theme_background_ex(
    const ux_render_obj_t *obj,
    ux_rgba_surface_t *dst,
    int32_t part_id,
    int32_t state_id,
    ux_rect_t rc,
    const ux_dtbgopts_t *opts
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (dst == NULL || dst->pixels == NULL) return UX_E_POINTER;
    const ux_part_state_entry_t *entry = ux_render_obj_get_part_state(obj, part_id, state_id);
    if (entry == NULL) return UX_E_FAIL;
    if (entry->bg_type == UX_BG_BORDERFILL) {
        return ux_border_fill_draw_background(dst, &entry->border_fill, rc, opts);
    }
    if (entry->bg_type == UX_BG_IMAGEFILE) {
        return ux_image_file_draw_image_info(dst, &entry->image_info, rc, opts);
    }
    return UX_S_OK;
}

/* ------------------------------------------------------------------------- */
/* 4. DrawThemeTextEx (DTTOPTS: DTT_TEXTCOLOR, DTT_GLOWSIZE, SHADOWTYPE)     */
/* ------------------------------------------------------------------------- */

/*
 * PORT-REF: uxtheme.dll:DrawThemeText (ord 59, VA 0x6ce74ea1)
 * PORT-REF: uxtheme.dll:DrawThemeTextEx (ord 70, VA 0x6ce763e6)
 *
 * Applies Aero glass caption white glow halo (DTT_GLOWSIZE), single or
 * continuous text shadows (TST_SINGLE / TST_CONTINUOUS with DTT_SHADOWOFFSET
 * and DTT_SHADOWCOLOR), and foreground text color (DTT_TEXTCOLOR).
 */
ux_hresult_t ux_draw_theme_text_ex(
    const ux_render_obj_t *obj,
    ux_rgba_surface_t *dst,
    int32_t part_id,
    int32_t state_id,
    const char *text,
    uint32_t dw_text_flags,
    ux_rect_t *p_rect,
    const ux_dttopts_t *p_options,
    float font_size_px,
    ux_draw_text_fn draw_fn,
    ux_measure_text_fn measure_fn
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (text == NULL || p_rect == NULL) return UX_E_POINTER;
    if (p_options != NULL && p_options->dw_size != 0u &&
        (p_options->dw_size < 0x20u || p_options->dw_size > 0x48u)) {
        return UX_E_INVALIDARG;
    }

    int32_t text_w = (measure_fn != NULL) ? measure_fn(text, font_size_px)
                                          : (int32_t)(strlen(text) * 6u);
    int32_t text_h = (int32_t)(font_size_px + 2.0f);

    uint32_t dtt_flags = (p_options != NULL) ? p_options->dw_flags : 0u;
    if ((dw_text_flags & UX_DT_CALCRECT) != 0u || (dtt_flags & UX_DTT_CALCRECT) != 0u) {
        p_rect->right = p_rect->left + text_w;
        p_rect->bottom = p_rect->top + text_h;
        return UX_S_OK;
    }
    if (dst == NULL || dst->pixels == NULL || draw_fn == NULL) return UX_E_POINTER;

    ux_rect_t rc = *p_rect;
    int32_t x = rc.left;
    if ((dw_text_flags & UX_DT_CENTER) != 0u) {
        x = rc.left + ((rc.right - rc.left) - text_w) / 2;
    } else if ((dw_text_flags & UX_DT_RIGHT) != 0u) {
        x = rc.right - text_w;
    }
    int32_t y = rc.top;
    if ((dw_text_flags & UX_DT_VCENTER) != 0u) {
        y = rc.top + ((rc.bottom - rc.top) - text_h) / 2;
    } else if ((dw_text_flags & UX_DT_BOTTOM) != 0u) {
        y = rc.bottom - text_h;
    }

    /* Resolve foreground text color */
    uint8_t fg[4] = { 0u, 0u, 0u, 255u };
    if ((dtt_flags & UX_DTT_TEXTCOLOR) != 0u) {
        ux_colorref_to_rgba(p_options->cr_text, fg);
    } else {
        const ux_part_state_entry_t *e = ux_render_obj_get_part_state(obj, part_id, state_id);
        if (e != NULL) {
            for (uint32_t i = 0; i < e->color_count; ++i) {
                if (e->colors[i].prop_id == UX_TMT_TEXTCOLOR) {
                    memcpy(fg, e->colors[i].rgba, 4u);
                    break;
                }
            }
        }
    }

    /* Aero glass caption white glow halo (DTT_GLOWSIZE) */
    int32_t glow_size = ((dtt_flags & UX_DTT_GLOWSIZE) != 0u) ? p_options->i_glow_size : 0;
    if (glow_size > 0) {
        int32_t rad = ux_clamp_i32(glow_size, 1, 20);
        int32_t scratch_w = text_w + rad * 2 + 4;
        int32_t scratch_h = text_h + rad * 2 + 4;
        if (scratch_w > 0 && scratch_h > 0 && scratch_w <= 2048 && scratch_h <= 256) {
            size_t npx = (size_t)scratch_w * (size_t)scratch_h;
            uint8_t *mask = (uint8_t *)calloc(npx * 4u, 1u);
            uint8_t *tmp = (uint8_t *)calloc(npx, 1u);
            uint8_t *blur = (uint8_t *)calloc(npx, 1u);
            if (mask != NULL && tmp != NULL && blur != NULL) {
                uint8_t white[4] = { 255u, 255u, 255u, 255u };
                draw_fn(mask, (size_t)scratch_w, rad + 2, rad + 2, text, white, font_size_px, scratch_w);
                /* Horizontal box blur pass */
                int32_t k = rad / 2 + 1;
                for (int32_t py = 0; py < scratch_h; ++py) {
                    for (int32_t px = 0; px < scratch_w; ++px) {
                        uint32_t sum = 0u;
                        uint32_t cnt = 0u;
                        int32_t x0 = ux_max_i32(0, px - k);
                        int32_t x1 = ux_min_i32(scratch_w - 1, px + k);
                        for (int32_t sx = x0; sx <= x1; ++sx) {
                            sum += mask[((size_t)py * (size_t)scratch_w + (size_t)sx) * 4u + 3u];
                            ++cnt;
                        }
                        tmp[(size_t)py * (size_t)scratch_w + (size_t)px] = (uint8_t)(sum / (cnt > 0u ? cnt : 1u));
                    }
                }
                /* Vertical box blur pass */
                for (int32_t py = 0; py < scratch_h; ++py) {
                    for (int32_t px = 0; px < scratch_w; ++px) {
                        uint32_t sum = 0u;
                        uint32_t cnt = 0u;
                        int32_t y0 = ux_max_i32(0, py - k);
                        int32_t y1 = ux_min_i32(scratch_h - 1, py + k);
                        for (int32_t sy = y0; sy <= y1; ++sy) {
                            sum += tmp[(size_t)sy * (size_t)scratch_w + (size_t)px];
                            ++cnt;
                        }
                        uint32_t avg = sum / (cnt > 0u ? cnt : 1u);
                        uint32_t boosted = (avg * 220u) / 100u;
                        blur[(size_t)py * (size_t)scratch_w + (size_t)px] = (uint8_t)(boosted > 235u ? 235u : boosted);
                    }
                }
                /* Composite white Aero halo onto dst */
                int32_t origin_x = x - (rad + 2);
                int32_t origin_y = y - (rad + 2);
                for (int32_t py = 0; py < scratch_h; ++py) {
                    int32_t dy = origin_y + py;
                    if (dy < 0 || dy >= (int32_t)dst->height) continue;
                    for (int32_t px = 0; px < scratch_w; ++px) {
                        int32_t dx = origin_x + px;
                        if (dx < 0 || dx >= (int32_t)dst->width) continue;
                        uint8_t ga = blur[(size_t)py * (size_t)scratch_w + (size_t)px];
                        if (ga == 0u) continue;
                        uint8_t *dp = dst->pixels + (((size_t)dy * (size_t)dst->stride_px + (size_t)dx) * 4u);
                        ux_blend_straight_px(dp, 255u, 255u, 255u, ga);
                    }
                }
            }
            free(mask);
            free(tmp);
            free(blur);
        }
    }

    /* Text shadow (TST_SINGLE / TST_CONTINUOUS) */
    int32_t shadow_type = ((dtt_flags & UX_DTT_SHADOWTYPE) != 0u) ? p_options->i_text_shadow_type : UX_TST_NONE;
    if (shadow_type != UX_TST_NONE) {
        uint8_t sh[4] = { 0u, 0u, 0u, 160u };
        if ((dtt_flags & UX_DTT_SHADOWCOLOR) != 0u) {
            ux_colorref_to_rgba(p_options->cr_shadow, sh);
            sh[3] = (shadow_type == UX_TST_CONTINUOUS) ? 96u : 180u;
        }
        int32_t ox = ((dtt_flags & UX_DTT_SHADOWOFFSET) != 0u) ? p_options->pt_shadow_offset.x : 1;
        int32_t oy = ((dtt_flags & UX_DTT_SHADOWOFFSET) != 0u) ? p_options->pt_shadow_offset.y : 1;
        if (shadow_type == UX_TST_SINGLE) {
            draw_fn(dst->pixels, (size_t)dst->stride_px, x + ox, y + oy, text, sh, font_size_px, rc.right);
        } else if (shadow_type == UX_TST_CONTINUOUS) {
            static const int32_t k_dx[4] = { -1, 1, 0, 0 };
            static const int32_t k_dy[4] = { 0, 0, -1, 1 };
            for (int i = 0; i < 4; ++i) {
                draw_fn(dst->pixels, (size_t)dst->stride_px, x + ox + k_dx[i], y + oy + k_dy[i], text, sh, font_size_px, rc.right);
            }
            sh[3] = 160u;
            draw_fn(dst->pixels, (size_t)dst->stride_px, x + ox, y + oy, text, sh, font_size_px, rc.right);
        }
    }

    /* Foreground text pass */
    draw_fn(dst->pixels, (size_t)dst->stride_px, x, y, text, fg, font_size_px, rc.right);
    return UX_S_OK;
}

/* ------------------------------------------------------------------------- */
/* 5. ContentRect / Extent / PartSize / Color / Metric                       */
/* ------------------------------------------------------------------------- */

static ux_margins_t ux_effective_content_margins(const ux_part_state_entry_t *e) {
    if (e->bg_type == UX_BG_BORDERFILL) {
        ux_margins_t m = e->border_fill.content_margins;
        if (m.cx_left_width == 0 && m.cx_right_width == 0 &&
            m.cy_top_height == 0 && m.cy_bottom_height == 0 &&
            e->border_fill.border_size > 0) {
            int32_t b = e->border_fill.border_size;
            m.cx_left_width = b;
            m.cx_right_width = b;
            m.cy_top_height = b;
            m.cy_bottom_height = b;
        }
        return m;
    }
    return e->image_info.content_margins;
}

/*
 * PORT-REF: uxtheme.dll:GetThemeBackgroundContentRect (ord 96, VA 0x6ce7cd2e)
 * PORT-REF: uxtheme.dll:CImageFile::GetBackgroundContentRect (VA 0x6ce7ccdf)
 * PORT-REF: uxtheme.dll:CBorderFill::GetBackgroundContentRect (VA 0x6ce98cb2)
 */
ux_hresult_t ux_get_theme_background_content_rect(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id,
    const ux_rect_t *p_bounding_rect,
    ux_rect_t *p_content_rect
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (p_bounding_rect == NULL || p_content_rect == NULL) return UX_E_POINTER;
    const ux_part_state_entry_t *e = ux_render_obj_get_part_state(obj, part_id, state_id);
    if (e == NULL) return UX_E_FAIL;

    ux_margins_t m = ux_effective_content_margins(e);
    p_content_rect->left   = p_bounding_rect->left   + m.cx_left_width;
    p_content_rect->top    = p_bounding_rect->top    + m.cy_top_height;
    p_content_rect->right  = p_bounding_rect->right  - m.cx_right_width;
    p_content_rect->bottom = p_bounding_rect->bottom - m.cy_bottom_height;
    return UX_S_OK;
}

/* PORT-REF: uxtheme.dll:GetThemeBackgroundExtent (ord 97, VA 0x6ce7f8bf) */
ux_hresult_t ux_get_theme_background_extent(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id,
    const ux_rect_t *p_content_rect,
    ux_rect_t *p_extent_rect
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (p_content_rect == NULL || p_extent_rect == NULL) return UX_E_POINTER;
    const ux_part_state_entry_t *e = ux_render_obj_get_part_state(obj, part_id, state_id);
    if (e == NULL) return UX_E_FAIL;

    ux_margins_t m = ux_effective_content_margins(e);
    p_extent_rect->left   = p_content_rect->left   - m.cx_left_width;
    p_extent_rect->top    = p_content_rect->top    - m.cy_top_height;
    p_extent_rect->right  = p_content_rect->right  + m.cx_right_width;
    p_extent_rect->bottom = p_content_rect->bottom + m.cy_bottom_height;
    return UX_S_OK;
}

/* PORT-REF: uxtheme.dll:GetThemePartSize (ord 110, VA 0x6ce7cdb1) */
ux_hresult_t ux_get_theme_part_size(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id,
    const ux_rect_t *p_rc,
    int32_t e_size,
    ux_size_t *p_sz
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (p_sz == NULL) return UX_E_POINTER;
    const ux_part_state_entry_t *e = ux_render_obj_get_part_state(obj, part_id, state_id);
    if (e == NULL) return UX_E_FAIL;

    int32_t true_w = e->true_size.cx > 0 ? e->true_size.cx : (int32_t)e->image_info.image.width;
    int32_t true_h = e->true_size.cy > 0 ? e->true_size.cy : (int32_t)e->image_info.image.height;

    if (e_size == UX_TS_MIN) {
        if (e->bg_type == UX_BG_BORDERFILL) {
            int32_t b2 = e->border_fill.border_size * 2;
            p_sz->cx = ux_max_i32(1, b2);
            p_sz->cy = ux_max_i32(1, b2);
        } else {
            p_sz->cx = ux_max_i32(1, e->image_info.sizing_margins.cx_left_width + e->image_info.sizing_margins.cx_right_width);
            p_sz->cy = ux_max_i32(1, e->image_info.sizing_margins.cy_top_height + e->image_info.sizing_margins.cy_bottom_height);
        }
        return UX_S_OK;
    }
    if (e_size == UX_TS_TRUE) {
        p_sz->cx = true_w;
        p_sz->cy = true_h;
        return UX_S_OK;
    }
    if (e_size == UX_TS_DRAW) {
        if (p_rc != NULL) {
            p_sz->cx = ux_max_i32(0, p_rc->right - p_rc->left);
            p_sz->cy = ux_max_i32(0, p_rc->bottom - p_rc->top);
        } else {
            p_sz->cx = true_w;
            p_sz->cy = true_h;
        }
        return UX_S_OK;
    }
    return UX_E_INVALIDARG;
}

/* PORT-REF: uxtheme.dll:GetThemeColor (ord 101, VA 0x6ce7616c) */
ux_hresult_t ux_get_theme_color(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id,
    int32_t prop_id,
    uint8_t out_rgba[4]
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (out_rgba == NULL) return UX_E_POINTER;

    int32_t cur = state_id < 0 ? 0 : state_id;
    for (int32_t step = 0; step < 8 && cur >= 0; ++step) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, part_id, cur);
        if (e != NULL) {
            for (uint32_t i = 0; i < e->color_count; ++i) {
                if (e->colors[i].prop_id == prop_id) {
                    memcpy(out_rgba, e->colors[i].rgba, 4u);
                    return UX_S_OK;
                }
            }
        }
        cur = ux_fallback_state(cur);
    }
    if (part_id != 0) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, 0, 0);
        if (e != NULL) {
            for (uint32_t i = 0; i < e->color_count; ++i) {
                if (e->colors[i].prop_id == prop_id) {
                    memcpy(out_rgba, e->colors[i].rgba, 4u);
                    return UX_S_OK;
                }
            }
        }
    }
    return UX_E_PROP_NOT_FOUND;
}

/* PORT-REF: uxtheme.dll:GetThemeMetric (ord 109, VA 0x6ce806e2) */
ux_hresult_t ux_get_theme_metric(
    const ux_render_obj_t *obj,
    int32_t part_id,
    int32_t state_id,
    int32_t prop_id,
    int32_t *p_val
) {
    if (obj == NULL) return UX_E_HANDLE;
    if (p_val == NULL) return UX_E_POINTER;

    int32_t cur = state_id < 0 ? 0 : state_id;
    for (int32_t step = 0; step < 8 && cur >= 0; ++step) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, part_id, cur);
        if (e != NULL) {
            for (uint32_t i = 0; i < e->metric_count; ++i) {
                if (e->metrics[i].prop_id == prop_id) {
                    *p_val = e->metrics[i].value;
                    return UX_S_OK;
                }
            }
        }
        cur = ux_fallback_state(cur);
    }
    if (part_id != 0) {
        const ux_part_state_entry_t *e = ux_find_exact_entry(obj, 0, 0);
        if (e != NULL) {
            for (uint32_t i = 0; i < e->metric_count; ++i) {
                if (e->metrics[i].prop_id == prop_id) {
                    *p_val = e->metrics[i].value;
                    return UX_S_OK;
                }
            }
        }
    }
    return UX_E_PROP_NOT_FOUND;
}
