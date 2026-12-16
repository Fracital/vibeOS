/*
 * Structured C11 decomp reference for Windows Vista dwm.exe / uDWM.dll 1.0
 * (6.0.6000 - 6.0.6002 Desktop Window Manager).
 *
 * Models:
 *   - CDesktopManager / CTopLevelWindow Aero Glass frame geometry:
 *     8px rounded top corners (0px bottom corners, 0px when maximized),
 *     8px visible glass border, 29px caption bar, glass glow caption buttons
 *     (Close 45x19 red glow, Maximize/Minimize 26x19 cyan-blue glass glow),
 *     Gaussian blur backdrop + diagonal specular reflection streak.
 *   - Vista's iconic opaque-black maximized window titlebar: when maximized,
 *     uDWM.dll disables glass translucency on the chrome and renders an opaque
 *     black (#000000) titlebar with subtle top specular sheen and square corners.
 *   - CWindowList / CFlip3D Z-order stack (Win+Tab): live 3D perspective cascade
 *     of visible non-minimized windows with cyclic forward/backward rotation.
 *   - Magnetic edge docking to workarea edges and neighboring window borders
 *     within 8px tolerance.
 *   - Automatic adjacent-border split-screen detection (<= 8px tolerance,
 *     >= 32px shared overlap) and synchronized divider drag resizing both
 *     paired windows in lockstep while enforcing min_width/min_height and
 *     workarea bounds.
 */

#ifndef DWM_VISTA_C_REF_H
#define DWM_VISTA_C_REF_H

#include <stdbool.h>
#include <stdint.h>

/* Vista uDWM.dll 1.0 frame geometry constants */
#define DWM_VISTA_TOP_CORNER_RADIUS_PX       8
#define DWM_VISTA_BOTTOM_CORNER_RADIUS_PX    0
#define DWM_VISTA_MAXIMIZED_CORNER_RADIUS_PX 0
#define DWM_VISTA_BORDER_WIDTH_PX            8
#define DWM_VISTA_CAPTION_HEIGHT_PX          29
#define DWM_VISTA_CLOSE_BTN_WIDTH_PX         45
#define DWM_VISTA_MINMAX_BTN_WIDTH_PX        26
#define DWM_VISTA_CAPTION_BTN_HEIGHT_PX      19
#define DWM_VISTA_CAPTION_BTN_GAP_PX         1
#define DWM_VISTA_CAPTION_BTN_TOP_INSET_PX   1
#define DWM_VISTA_CAPTION_BTN_RIGHT_INSET_PX 6

/* Aero Glass blur and specular reflection constants */
#define DWM_VISTA_GLASS_BLUR_RADIUS_PX       20
#define DWM_VISTA_GLASS_COLORIZATION_BGRA    0xA64B89B8u /* Default Vista Aero Glass tint */
#define DWM_VISTA_GLASS_INACTIVE_BGRA        0x6692B8D4u /* Softened inactive glass tint */
#define DWM_VISTA_GLASS_SPECULAR_INTENSITY   72u         /* 0..255 diagonal sheen strength */
#define DWM_VISTA_GLASS_SPECULAR_ANGLE_DEG   45

/* Opaque black maximized titlebar constants (unique to Windows Vista) */
#define DWM_VISTA_MAXIMIZED_TITLEBAR_BGRA    0xFF000000u /* Opaque black #000000 */
#define DWM_VISTA_MAXIMIZED_INACTIVE_BGRA    0xFF1A1A1Au /* Opaque dark charcoal #1A1A1A */
#define DWM_VISTA_MAXIMIZED_SHEEN_BGRA       0x28FFFFFFu /* Subtle glossy top highlight */

/* Glass glow caption button colors (BGRA) */
#define DWM_VISTA_CLOSE_GLOW_BGRA            0xE02424E0u /* Red glass glow on hover */
#define DWM_VISTA_MINMAX_GLOW_BGRA           0xC8F0B446u /* Cyan-blue glass glow on hover */
#define DWM_VISTA_BTN_IDLE_GLASS_BGRA        0x55FFFFFFu /* Subtle translucent glass cap */

/* Magnetic docking and split-screen divider constants */
#define DWM_VISTA_DOCK_TOLERANCE_PX          8
#define DWM_VISTA_SPLIT_TOLERANCE_PX         8
#define DWM_VISTA_SPLIT_MIN_OVERLAP_PX       32
#define DWM_VISTA_DIVIDER_HIT_HALF_PX        6
#define DWM_VISTA_DIVIDER_BAR_WIDTH_PX       8

/* Flip 3D perspective stack constants */
#define DWM_VISTA_FLIP3D_TILT_DEG            35
#define DWM_VISTA_FLIP3D_Z_STEP              120
#define DWM_VISTA_FLIP3D_X_STEP_PX           48
#define DWM_VISTA_FLIP3D_Y_STEP_PX           24
#define DWM_VISTA_FLIP3D_MAX_VISIBLE_SLOTS   12

typedef struct DwmVistaRect {
    int32_t x;
    int32_t y;
    int32_t width;
    int32_t height;
} DwmVistaRect;

typedef enum DwmVistaWindowState {
    DWM_VISTA_STATE_NORMAL = 0,
    DWM_VISTA_STATE_MAXIMIZED = 1,
    DWM_VISTA_STATE_MINIMIZED = 2
} DwmVistaWindowState;

typedef enum DwmVistaSplitAxis {
    DWM_VISTA_SPLIT_VERTICAL = 0,   /* Left | Right shared vertical border */
    DWM_VISTA_SPLIT_HORIZONTAL = 1  /* Top / Bottom shared horizontal border */
} DwmVistaSplitAxis;

typedef enum DwmVistaTitlebarMode {
    DWM_VISTA_TITLEBAR_AERO_GLASS = 0,   /* Translucent glass blur + specular reflection */
    DWM_VISTA_TITLEBAR_OPAQUE_BLACK = 1, /* Maximized window opaque black chrome */
    DWM_VISTA_TITLEBAR_BASIC = 2         /* Fallback when composition is disabled */
} DwmVistaTitlebarMode;

typedef struct DwmVistaFrameMetrics {
    int32_t top_corner_radius;
    int32_t bottom_corner_radius;
    int32_t border_width;
    int32_t caption_height;
    int32_t close_btn_width;
    int32_t minmax_btn_width;
    int32_t caption_btn_height;
    int32_t glass_blur_radius;
    uint8_t specular_intensity;
    int32_t specular_angle_deg;
    uint32_t active_glass_color;
    uint32_t inactive_glass_color;
    uint32_t maximized_active_color;
    uint32_t maximized_inactive_color;
    uint32_t close_glow_color;
    uint32_t minmax_glow_color;
} DwmVistaFrameMetrics;

typedef struct DwmVistaTopLevelWindow {
    uint32_t hwnd;
    DwmVistaRect rect;
    DwmVistaRect restore_rect;
    int32_t min_width;
    int32_t min_height;
    DwmVistaWindowState state;
    bool visible;
    bool active;
    bool glass_enabled;
    int32_t z_order;
} DwmVistaTopLevelWindow;

typedef struct DwmVistaSplitPair {
    uint32_t primary_hwnd;   /* Left (vertical) or Top (horizontal) */
    uint32_t secondary_hwnd; /* Right (vertical) or Bottom (horizontal) */
    DwmVistaSplitAxis axis;
    int32_t divider_pos;     /* X for vertical, Y for horizontal */
    int32_t span_start;      /* Shared overlap start */
    int32_t span_end;        /* Shared overlap end */
} DwmVistaSplitPair;

typedef struct DwmVistaFlip3dSlot {
    uint32_t hwnd;
    uint32_t slot_index;     /* 0 = front-most selected window */
    int32_t offset_x;
    int32_t offset_y;
    int32_t z_depth;
    int32_t tilt_deg;
    uint16_t scale_permille; /* 1000 = 1.0x */
    uint8_t opacity;         /* 0..255 */
} DwmVistaFlip3dSlot;

static inline DwmVistaFrameMetrics dwm_vista_default_frame_metrics(void) {
    DwmVistaFrameMetrics m;
    m.top_corner_radius = DWM_VISTA_TOP_CORNER_RADIUS_PX;
    m.bottom_corner_radius = DWM_VISTA_BOTTOM_CORNER_RADIUS_PX;
    m.border_width = DWM_VISTA_BORDER_WIDTH_PX;
    m.caption_height = DWM_VISTA_CAPTION_HEIGHT_PX;
    m.close_btn_width = DWM_VISTA_CLOSE_BTN_WIDTH_PX;
    m.minmax_btn_width = DWM_VISTA_MINMAX_BTN_WIDTH_PX;
    m.caption_btn_height = DWM_VISTA_CAPTION_BTN_HEIGHT_PX;
    m.glass_blur_radius = DWM_VISTA_GLASS_BLUR_RADIUS_PX;
    m.specular_intensity = DWM_VISTA_GLASS_SPECULAR_INTENSITY;
    m.specular_angle_deg = DWM_VISTA_GLASS_SPECULAR_ANGLE_DEG;
    m.active_glass_color = DWM_VISTA_GLASS_COLORIZATION_BGRA;
    m.inactive_glass_color = DWM_VISTA_GLASS_INACTIVE_BGRA;
    m.maximized_active_color = DWM_VISTA_MAXIMIZED_TITLEBAR_BGRA;
    m.maximized_inactive_color = DWM_VISTA_MAXIMIZED_INACTIVE_BGRA;
    m.close_glow_color = DWM_VISTA_CLOSE_GLOW_BGRA;
    m.minmax_glow_color = DWM_VISTA_MINMAX_GLOW_BGRA;
    return m;
}

/*
 * Resolves the Vista titlebar rendering mode for a window:
 *   - Composition disabled -> Vista Basic opaque chrome
 *   - Maximized -> Opaque black titlebar (Vista uDWM.dll 1.0 signature behavior)
 *   - Normal with glass -> Aero Glass blur + diagonal specular reflection
 */
static inline DwmVistaTitlebarMode dwm_vista_resolve_titlebar_mode(
    const DwmVistaTopLevelWindow *win,
    bool composition_enabled
) {
    if (!composition_enabled || !win || !win->glass_enabled) {
        return DWM_VISTA_TITLEBAR_BASIC;
    }
    if (win->state == DWM_VISTA_STATE_MAXIMIZED) {
        return DWM_VISTA_TITLEBAR_OPAQUE_BLACK;
    }
    return DWM_VISTA_TITLEBAR_AERO_GLASS;
}

/*
 * Computes the effective top corner radius: 8px on restored Aero Glass windows,
 * 0px on maximized windows.
 */
static inline int32_t dwm_vista_effective_top_corner_radius(
    const DwmVistaTopLevelWindow *win
) {
    if (!win || win->state == DWM_VISTA_STATE_MAXIMIZED) {
        return DWM_VISTA_MAXIMIZED_CORNER_RADIUS_PX;
    }
    return DWM_VISTA_TOP_CORNER_RADIUS_PX;
}

/*
 * Computes Flip 3D perspective slot geometry for a window at slot_index in the
 * cyclic Win+Tab stack (slot 0 is the front-most candidate).
 */
static inline DwmVistaFlip3dSlot dwm_vista_compute_flip3d_slot(
    uint32_t hwnd,
    uint32_t slot_index
) {
    DwmVistaFlip3dSlot slot;
    slot.hwnd = hwnd;
    slot.slot_index = slot_index;
    slot.offset_x = (int32_t)slot_index * DWM_VISTA_FLIP3D_X_STEP_PX;
    slot.offset_y = -(int32_t)slot_index * DWM_VISTA_FLIP3D_Y_STEP_PX;
    slot.z_depth = (int32_t)slot_index * DWM_VISTA_FLIP3D_Z_STEP;
    slot.tilt_deg = DWM_VISTA_FLIP3D_TILT_DEG;

    int32_t scale = 1000 - (int32_t)slot_index * 55;
    if (scale < 450) scale = 450;
    slot.scale_permille = (uint16_t)scale;

    int32_t alpha = 255 - (int32_t)slot_index * 18;
    if (alpha < 75) alpha = 75;
    slot.opacity = (uint8_t)alpha;
    return slot;
}

/*
 * Applies magnetic edge docking for a candidate window rectangle against the
 * desktop workarea and an array of neighbor windows within DWM_VISTA_DOCK_TOLERANCE_PX.
 */
static inline DwmVistaRect dwm_vista_magnetic_dock(
    DwmVistaRect candidate,
    uint32_t moving_hwnd,
    DwmVistaRect workarea,
    const DwmVistaTopLevelWindow *neighbors,
    uint32_t neighbor_count
) {
    DwmVistaRect out = candidate;
    int32_t tol = DWM_VISTA_DOCK_TOLERANCE_PX;

    /* Workarea edges */
    int32_t wa_right = workarea.x + workarea.width;
    int32_t wa_bottom = workarea.y + workarea.height;

    int32_t dx_left = out.x - workarea.x;
    if (dx_left < 0) dx_left = -dx_left;
    if (dx_left <= tol) {
        out.x = workarea.x;
    } else {
        int32_t dx_right = (out.x + out.width) - wa_right;
        if (dx_right < 0) dx_right = -dx_right;
        if (dx_right <= tol) {
            out.x = wa_right - out.width;
        }
    }

    int32_t dy_top = out.y - workarea.y;
    if (dy_top < 0) dy_top = -dy_top;
    if (dy_top <= tol) {
        out.y = workarea.y;
    } else {
        int32_t dy_bottom = (out.y + out.height) - wa_bottom;
        if (dy_bottom < 0) dy_bottom = -dy_bottom;
        if (dy_bottom <= tol) {
            out.y = wa_bottom - out.height;
        }
    }

    /* Neighboring visible non-minimized window borders */
    for (uint32_t i = 0; i < neighbor_count; ++i) {
        const DwmVistaTopLevelWindow *n = &neighbors[i];
        if (n->hwnd == moving_hwnd || !n->visible || n->state == DWM_VISTA_STATE_MINIMIZED) {
            continue;
        }
        int32_t n_right = n->rect.x + n->rect.width;
        int32_t n_bottom = n->rect.y + n->rect.height;

        /* Vertical overlap check for horizontal docking */
        int32_t ov_y_start = out.y > n->rect.y ? out.y : n->rect.y;
        int32_t ov_y_end = (out.y + out.height) < n_bottom ? (out.y + out.height) : n_bottom;
        if ((ov_y_end - ov_y_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX) {
            int32_t d_left_to_right = out.x - n_right;
            if (d_left_to_right < 0) d_left_to_right = -d_left_to_right;
            if (d_left_to_right <= tol) {
                out.x = n_right;
            } else {
                int32_t d_right_to_left = (out.x + out.width) - n->rect.x;
                if (d_right_to_left < 0) d_right_to_left = -d_right_to_left;
                if (d_right_to_left <= tol) {
                    out.x = n->rect.x - out.width;
                }
            }
        }

        /* Horizontal overlap check for vertical docking */
        int32_t ov_x_start = out.x > n->rect.x ? out.x : n->rect.x;
        int32_t ov_x_end = (out.x + out.width) < n_right ? (out.x + out.width) : n_right;
        if ((ov_x_end - ov_x_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX) {
            int32_t d_top_to_bottom = out.y - n_bottom;
            if (d_top_to_bottom < 0) d_top_to_bottom = -d_top_to_bottom;
            if (d_top_to_bottom <= tol) {
                out.y = n_bottom;
            } else {
                int32_t d_bottom_to_top = (out.y + out.height) - n->rect.y;
                if (d_bottom_to_top < 0) d_bottom_to_top = -d_bottom_to_top;
                if (d_bottom_to_top <= tol) {
                    out.y = n->rect.y - out.height;
                }
            }
        }
    }

    return out;
}

/*
 * Detects whether two visible non-minimized windows share an adjacent vertical
 * or horizontal border within DWM_VISTA_SPLIT_TOLERANCE_PX (8px).
 */
static inline bool dwm_vista_detect_shared_border(
    const DwmVistaTopLevelWindow *a,
    const DwmVistaTopLevelWindow *b,
    DwmVistaSplitPair *out_pair
) {
    if (!a || !b || a->hwnd == b->hwnd) return false;
    if (!a->visible || !b->visible) return false;
    if (a->state == DWM_VISTA_STATE_MINIMIZED || b->state == DWM_VISTA_STATE_MINIMIZED) {
        return false;
    }

    int32_t a_right = a->rect.x + a->rect.width;
    int32_t b_right = b->rect.x + b->rect.width;
    int32_t a_bottom = a->rect.y + a->rect.height;
    int32_t b_bottom = b->rect.y + b->rect.height;

    /* Vertical shared border: a on left, b on right */
    int32_t v_gap = b->rect.x - a_right;
    if (v_gap < 0) v_gap = -v_gap;
    int32_t y_start = a->rect.y > b->rect.y ? a->rect.y : b->rect.y;
    int32_t y_end = a_bottom < b_bottom ? a_bottom : b_bottom;
    if (v_gap <= DWM_VISTA_SPLIT_TOLERANCE_PX && (y_end - y_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_VISTA_SPLIT_VERTICAL;
            out_pair->divider_pos = (a_right + b->rect.x) / 2;
            out_pair->span_start = y_start;
            out_pair->span_end = y_end;
        }
        return true;
    }

    /* Horizontal shared border: a on top, b on bottom */
    int32_t h_gap = b->rect.y - a_bottom;
    if (h_gap < 0) h_gap = -h_gap;
    int32_t x_start = a->rect.x > b->rect.x ? a->rect.x : b->rect.x;
    int32_t x_end = a_right < b_right ? a_right : b_right;
    if (h_gap <= DWM_VISTA_SPLIT_TOLERANCE_PX && (x_end - x_start) >= DWM_VISTA_SPLIT_MIN_OVERLAP_PX) {
        if (out_pair) {
            out_pair->primary_hwnd = a->hwnd;
            out_pair->secondary_hwnd = b->hwnd;
            out_pair->axis = DWM_VISTA_SPLIT_HORIZONTAL;
            out_pair->divider_pos = (a_bottom + b->rect.y) / 2;
            out_pair->span_start = x_start;
            out_pair->span_end = x_end;
        }
        return true;
    }

    return false;
}

/*
 * Synchronized divider drag: resizes both paired windows proportionally in
 * lockstep while clamping to each window's min_width/min_height and workarea.
 */
static inline int32_t dwm_vista_apply_split_divider_drag(
    DwmVistaTopLevelWindow *primary,
    DwmVistaTopLevelWindow *secondary,
    DwmVistaSplitAxis axis,
    int32_t requested_pos,
    DwmVistaRect workarea
) {
    if (axis == DWM_VISTA_SPLIT_VERTICAL) {
        int32_t left_edge = primary->rect.x;
        int32_t right_edge = secondary->rect.x + secondary->rect.width;
        if (left_edge < workarea.x) left_edge = workarea.x;
        if (right_edge > workarea.x + workarea.width) right_edge = workarea.x + workarea.width;

        int32_t min_pos = left_edge + primary->min_width;
        int32_t max_pos = right_edge - secondary->min_width;
        if (min_pos > max_pos) {
            int32_t mid = (left_edge + right_edge) / 2;
            min_pos = mid;
            max_pos = mid;
        }
        int32_t clamped = requested_pos;
        if (clamped < min_pos) clamped = min_pos;
        if (clamped > max_pos) clamped = max_pos;

        primary->rect.width = clamped - primary->rect.x;
        secondary->rect.x = clamped;
        secondary->rect.width = right_edge - clamped;
        return clamped;
    } else {
        int32_t top_edge = primary->rect.y;
        int32_t bottom_edge = secondary->rect.y + secondary->rect.height;
        if (top_edge < workarea.y) top_edge = workarea.y;
        if (bottom_edge > workarea.y + workarea.height) bottom_edge = workarea.y + workarea.height;

        int32_t min_pos = top_edge + primary->min_height;
        int32_t max_pos = bottom_edge - secondary->min_height;
        if (min_pos > max_pos) {
            int32_t mid = (top_edge + bottom_edge) / 2;
            min_pos = mid;
            max_pos = mid;
        }
        int32_t clamped = requested_pos;
        if (clamped < min_pos) clamped = min_pos;
        if (clamped > max_pos) clamped = max_pos;

        primary->rect.height = clamped - primary->rect.y;
        secondary->rect.y = clamped;
        secondary->rect.height = bottom_edge - clamped;
        return clamped;
    }
}

#endif /* DWM_VISTA_C_REF_H */
