/*
 * NT 5.1 (Windows XP SP1) Display Control Panel (desk.cpl) core logic
 * ported to standalone freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/cpls/desknt5/desk.h:
 *       MON_X (16), MON_Y (17), MON_DX (152), MON_DY (112),
 *       MON_W (184), MON_H (170), MON_RGB (RGB(0,128,128)),
 *       MON_TRAY (8), CDPI_NORMAL (96), BP_NEWPAT/BP_NEWWALL/BP_TILE/BP_REINIT,
 *       CMSEC_COVER_WINDOW_TIMEOUT (15000), MAX_PAGES (24)
 *   - shell/cpls/desknt5/look.h:
 *       NUM_FONTS (6), NUM_SIZES (9), NUM_ELEMENTS (26),
 *       DarkenColor, BrightenColor, AdjustLuma declarations
 *   - shell/cpls/desknt5/ocpage.cpp:
 *       DEFAULT_XRESOLUTION (640), DEFAULT_YRESOLUTION (480),
 *       DEFAULT_BPP (15), DEFAULT_VREFRESH (60),
 *       MIN_XRESOLUTION (800), MIN_YRESOLUTION (600)
 *   - shell/cpls/desknt5/backdlg.cpp:
 *       TileWallpaper registry value semantics
 *   - shell/themes/themeui/displaysettings.cpp:
 *       640x480 minimum display mode filter
 *   - shell/themes/themeui/color2.cpp:
 *       HLSMAX (240), RGBMAX (255), UNDEFINED (160),
 *       RGBtoHLS, HueToRGB, HLStoRGB, DarkenColor, BrightenColor, AdjustLuma
 *   - public/sdk/inc/wingdi.h:
 *       DM_BITSPERPEL, DM_PELSWIDTH, DM_DISPLAYFREQUENCY,
 *       DMDO_DEFAULT (0), DMDO_90 (1), DMDO_180 (2), DMDO_270 (3)
 *   - public/sdk/inc/shlobj.h:
 *       WPSTYLE_CENTER (0), WPSTYLE_TILE (1), WPSTYLE_STRETCH (2), WPSTYLE_MAX (3)
 *   - public/sdk/inc/winuser.h:
 *       COLOR_SCROLLBAR (0) through COLOR_MENUBAR (30)
 *
 * No UI stubs, no mocks, no external host imports, no memcpy/memset/__multi3.
 * Plain ASCII only.
 */

#include <stdint.h>
#include <stddef.h>

#define DESK_EXPORT __attribute__((visibility("default")))

/* Monitor bitmap constants from shell/cpls/desknt5/desk.h */
#define DESK_MON_X        16u
#define DESK_MON_Y        17u
#define DESK_MON_DX       152u
#define DESK_MON_DY       112u
#define DESK_MON_W        184u
#define DESK_MON_H        170u
#define DESK_MON_TRAY     8u
#define DESK_CDPI_NORMAL  96u
#define DESK_MON_RGB      0x00808000u /* RGB(0, 128, 128) */

/* DEVMODE orientation constants from public/sdk/inc/wingdi.h */
#define DMDO_DEFAULT  0u
#define DMDO_90       1u
#define DMDO_180      2u
#define DMDO_270      3u

/* Display mode bounds from ocpage.cpp and themeui/displaysettings.cpp */
#define DESK_DEFAULT_XRES     640u
#define DESK_DEFAULT_YRES     480u
#define DESK_DEFAULT_VREFRESH 60u
#define DESK_MIN_PREF_XRES    800u
#define DESK_MIN_PREF_YRES    600u

/* Validation error bitmasks for desk_validate_devmode */
#define DESK_DM_ERR_WIDTH   0x01u
#define DESK_DM_ERR_HEIGHT  0x02u
#define DESK_DM_ERR_BPP     0x04u
#define DESK_DM_ERR_FREQ    0x08u
#define DESK_DM_ERR_ORIENT  0x10u

/* Wallpaper style constants from public/sdk/inc/shlobj.h */
#define WPSTYLE_CENTER   0u
#define WPSTYLE_TILE     1u
#define WPSTYLE_STRETCH  2u
#define WPSTYLE_MAX      3u

/* COLOR_* slot count from public/sdk/inc/winuser.h (0..30 inclusive) */
#define DESK_NUM_SYS_COLORS 31u

/* Color scheme preset identifiers */
#define DESK_SCHEME_WIN_STANDARD        0u
#define DESK_SCHEME_WIN_CLASSIC         1u
#define DESK_SCHEME_BRICK               2u
#define DESK_SCHEME_ROSE                3u
#define DESK_SCHEME_HIGH_CONTRAST_BLACK 4u
#define DESK_SCHEME_HIGH_CONTRAST_WHITE 5u
#define DESK_NUM_COLOR_SCHEMES          6u

/* HLS constants from shell/themes/themeui/color2.cpp */
#define DESK_HLSMAX    240
#define DESK_RGBMAX    255
#define DESK_UNDEFINED ((DESK_HLSMAX * 2) / 3)

/* Screen saver and DPMS validation bounds (seconds) */
#define DESK_SS_MIN_TIMEOUT_SEC   60u
#define DESK_SS_MAX_TIMEOUT_SEC   36000u
#define DESK_SS_MAX_MINUTES       600u
#define DESK_SS_MAX_GRACE_SEC     300u
#define DESK_DPMS_MAX_TIMEOUT_SEC 86400u

/* Screen saver config error bitmasks */
#define DESK_SS_ERR_TIMEOUT  0x01u
#define DESK_SS_ERR_PASSWORD 0x02u
#define DESK_SS_ERR_GRACE    0x04u
#define DESK_SS_ERR_ACTIVE   0x08u

/* DPMS error bitmasks */
#define DESK_DPMS_ERR_LOW_RANGE   0x01u
#define DESK_DPMS_ERR_OFF_RANGE   0x02u
#define DESK_DPMS_ERR_ORDER       0x04u
#define DESK_DPMS_ERR_BEFORE_SS   0x08u

/* Static capacities */
#define DESK_MAX_MODES    128u
#define DESK_MAX_MONITORS 16u

/* Pack COLORREF (0x00BBGGRR) matching wingdi.h RGB(r,g,b) */
#define DESK_RGB(r, g, b) \
    (((uint32_t)((r) & 0xFFu)) | \
     ((uint32_t)((g) & 0xFFu) << 8) | \
     ((uint32_t)((b) & 0xFFu) << 16))

static uint32_t desk_abs_diff_u32(uint32_t a, uint32_t b) {
    return (a >= b) ? (a - b) : (b - a);
}

static uint32_t desk_sat_add_u32(uint32_t a, uint32_t b) {
    uint32_t sum = a + b;
    if (sum < a) {
        return 0xFFFFFFFFu;
    }
    return sum;
}

static uint32_t desk_sat_mul_u32(uint32_t a, uint32_t b) {
    if (a == 0u || b == 0u) {
        return 0u;
    }
    if (a > (0xFFFFFFFFu / b)) {
        return 0xFFFFFFFFu;
    }
    return a * b;
}

/* =========================================================================
 * Section 1: Monitor preview metrics (shell/cpls/desknt5/desk.h)
 * ========================================================================= */

DESK_EXPORT uint32_t desk_get_monitor_metric(uint32_t metric_id) {
    switch (metric_id) {
        case 0u: return DESK_MON_X;
        case 1u: return DESK_MON_Y;
        case 2u: return DESK_MON_DX;
        case 3u: return DESK_MON_DY;
        case 4u: return DESK_MON_W;
        case 5u: return DESK_MON_H;
        case 6u: return DESK_MON_RGB;
        case 7u: return DESK_MON_TRAY;
        case 8u: return DESK_CDPI_NORMAL;
        default: return 0xFFFFFFFFu;
    }
}

/* =========================================================================
 * Section 2: DEVMODE display mode validator & ranker
 * ========================================================================= */

typedef struct {
    uint32_t width;
    uint32_t height;
    uint32_t bpp;
    uint32_t freq;
    uint32_t orient_deg;
} DESK_MODE;

static DESK_MODE g_modes[DESK_MAX_MODES];
static uint32_t g_mode_count = 0u;

DESK_EXPORT uint32_t desk_orientation_deg_to_dmdo(uint32_t deg) {
    switch (deg) {
        case 0u:   return DMDO_DEFAULT;
        case 90u:  return DMDO_90;
        case 180u: return DMDO_180;
        case 270u: return DMDO_270;
        default:   return 0xFFFFFFFFu;
    }
}

DESK_EXPORT uint32_t desk_dmdo_to_orientation_deg(uint32_t dmdo) {
    switch (dmdo) {
        case DMDO_DEFAULT: return 0u;
        case DMDO_90:      return 90u;
        case DMDO_180:     return 180u;
        case DMDO_270:     return 270u;
        default:           return 0xFFFFFFFFu;
    }
}

DESK_EXPORT uint32_t desk_validate_bpp(uint32_t bpp) {
    return (bpp == 4u || bpp == 8u || bpp == 16u || bpp == 24u || bpp == 32u) ? 1u : 0u;
}

/*
 * Validates a DEVMODE tuple against NT 5.1 desk.cpl minimum constraints:
 *   width >= 640, height >= 480 (themeui/displaysettings.cpp, ocpage.cpp)
 *   bpp in {4, 8, 16, 24, 32}
 *   refresh rate >= 60 Hz (ocpage.cpp DEFAULT_VREFRESH)
 *   orientation in {0, 90, 180, 270} degrees (wingdi.h DMDO_*)
 * Returns 0 if valid, or a bitmask of DESK_DM_ERR_* flags.
 */
DESK_EXPORT uint32_t desk_validate_devmode(
    uint32_t width,
    uint32_t height,
    uint32_t bpp,
    uint32_t freq,
    uint32_t orientation_deg
) {
    uint32_t err = 0u;
    if (width < DESK_DEFAULT_XRES) {
        err |= DESK_DM_ERR_WIDTH;
    }
    if (height < DESK_DEFAULT_YRES) {
        err |= DESK_DM_ERR_HEIGHT;
    }
    if (!desk_validate_bpp(bpp)) {
        err |= DESK_DM_ERR_BPP;
    }
    if (freq < DESK_DEFAULT_VREFRESH) {
        err |= DESK_DM_ERR_FREQ;
    }
    if (desk_orientation_deg_to_dmdo(orientation_deg) == 0xFFFFFFFFu) {
        err |= DESK_DM_ERR_ORIENT;
    }
    return err;
}

/* Returns 1 if mode meets ocpage.cpp preferred minimum (800x600, >=16 bpp, >=60 Hz). */
DESK_EXPORT uint32_t desk_is_preferred_mode(
    uint32_t width,
    uint32_t height,
    uint32_t bpp,
    uint32_t freq
) {
    if (desk_validate_devmode(width, height, bpp, freq, 0u) != 0u) {
        return 0u;
    }
    if (width < DESK_MIN_PREF_XRES || height < DESK_MIN_PREF_YRES || bpp < 16u) {
        return 0u;
    }
    return 1u;
}

/*
 * Computes a lower-is-better match score between a target mode and a candidate.
 * Returns 0 for an exact match, 0xFFFFFFFF if candidate fails validation.
 * Resolution dominates, then color depth, then refresh rate.
 */
DESK_EXPORT uint32_t desk_score_devmode_match(
    uint32_t target_w,
    uint32_t target_h,
    uint32_t target_bpp,
    uint32_t target_freq,
    uint32_t cand_w,
    uint32_t cand_h,
    uint32_t cand_bpp,
    uint32_t cand_freq
) {
    if (desk_validate_devmode(cand_w, cand_h, cand_bpp, cand_freq, 0u) != 0u) {
        return 0xFFFFFFFFu;
    }
    uint32_t dw = desk_abs_diff_u32(target_w, cand_w);
    uint32_t dh = desk_abs_diff_u32(target_h, cand_h);
    uint32_t dbpp = desk_abs_diff_u32(target_bpp, cand_bpp);
    uint32_t df = desk_abs_diff_u32(target_freq, cand_freq);

    /* Slight preference against dropping below target bpp/freq */
    uint32_t bpp_pen = desk_sat_mul_u32(dbpp, (cand_bpp < target_bpp) ? 16u : 8u);
    uint32_t res_pen = desk_sat_mul_u32(desk_sat_add_u32(dw, dh), 64u);
    uint32_t freq_pen = (cand_freq < target_freq) ? desk_sat_mul_u32(df, 2u) : df;

    return desk_sat_add_u32(desk_sat_add_u32(res_pen, bpp_pen), freq_pen);
}

/*
 * Total order comparator matching displaysettings.cpp list sorting:
 * width ascending, height ascending, bpp ascending, frequency ascending.
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
DESK_EXPORT int32_t desk_compare_devmodes(
    uint32_t w1, uint32_t h1, uint32_t bpp1, uint32_t f1,
    uint32_t w2, uint32_t h2, uint32_t bpp2, uint32_t f2
) {
    if (w1 != w2) { return (w1 < w2) ? -1 : 1; }
    if (h1 != h2) { return (h1 < h2) ? -1 : 1; }
    if (bpp1 != bpp2) { return (bpp1 < bpp2) ? -1 : 1; }
    if (f1 != f2) { return (f1 < f2) ? -1 : 1; }
    return 0;
}

DESK_EXPORT void desk_mode_list_reset(void) {
    g_mode_count = 0u;
}

DESK_EXPORT uint32_t desk_mode_list_add(
    uint32_t width,
    uint32_t height,
    uint32_t bpp,
    uint32_t freq,
    uint32_t orientation_deg
) {
    if (g_mode_count >= DESK_MAX_MODES) {
        return 0xFFFFFFFFu;
    }
    if (desk_validate_devmode(width, height, bpp, freq, orientation_deg) != 0u) {
        return 0xFFFFFFFFu;
    }
    uint32_t idx = g_mode_count;
    g_modes[idx].width = width;
    g_modes[idx].height = height;
    g_modes[idx].bpp = bpp;
    g_modes[idx].freq = freq;
    g_modes[idx].orient_deg = orientation_deg;
    g_mode_count = idx + 1u;
    return idx;
}

DESK_EXPORT uint32_t desk_mode_list_count(void) {
    return g_mode_count;
}

DESK_EXPORT uint32_t desk_mode_list_find_nearest(
    uint32_t target_w,
    uint32_t target_h,
    uint32_t target_bpp,
    uint32_t target_freq
) {
    uint32_t best_idx = 0xFFFFFFFFu;
    uint32_t best_score = 0xFFFFFFFFu;
    uint32_t i;
    for (i = 0u; i < g_mode_count; i++) {
        uint32_t score = desk_score_devmode_match(
            target_w, target_h, target_bpp, target_freq,
            g_modes[i].width, g_modes[i].height, g_modes[i].bpp, g_modes[i].freq
        );
        if (score < best_score) {
            best_score = score;
            best_idx = i;
        }
    }
    return best_idx;
}

DESK_EXPORT uint32_t desk_aspect_gcd(uint32_t w, uint32_t h) {
    while (h != 0u) {
        uint32_t t = w % h;
        w = h;
        h = t;
    }
    return w;
}

/* =========================================================================
 * Section 3: Multi-monitor virtual desktop bounding-box & normalization
 * ========================================================================= */

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
    uint32_t attached;
    uint32_t primary;
} DESK_MONITOR;

static DESK_MONITOR g_monitors[DESK_MAX_MONITORS];
static int32_t g_union_bounds[6]; /* left, top, right, bottom, width, height */
static uint8_t g_mm_visited[DESK_MAX_MONITORS];
static uint8_t g_mm_queue[DESK_MAX_MONITORS];

DESK_EXPORT void desk_multimon_reset(void) {
    uint32_t i;
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        g_monitors[i].left = 0;
        g_monitors[i].top = 0;
        g_monitors[i].right = 0;
        g_monitors[i].bottom = 0;
        g_monitors[i].attached = 0u;
        g_monitors[i].primary = 0u;
        g_mm_visited[i] = 0u;
        g_mm_queue[i] = 0u;
    }
    for (i = 0u; i < 6u; i++) {
        g_union_bounds[i] = 0;
    }
}

DESK_EXPORT uint32_t desk_multimon_set_monitor(
    uint32_t idx,
    int32_t left,
    int32_t top,
    uint32_t width,
    uint32_t height,
    uint32_t attached,
    uint32_t primary
) {
    if (idx >= DESK_MAX_MONITORS || width == 0u || height == 0u) {
        return 0u;
    }
    if (width > 0x7FFFFFFFu || height > 0x7FFFFFFFu) {
        return 0u;
    }
    if (primary != 0u) {
        uint32_t i;
        for (i = 0u; i < DESK_MAX_MONITORS; i++) {
            g_monitors[i].primary = 0u;
        }
    }
    g_monitors[idx].left = left;
    g_monitors[idx].top = top;
    g_monitors[idx].right = left + (int32_t)width;
    g_monitors[idx].bottom = top + (int32_t)height;
    g_monitors[idx].attached = (attached != 0u) ? 1u : 0u;
    g_monitors[idx].primary = (primary != 0u) ? 1u : 0u;
    return 1u;
}

DESK_EXPORT uint32_t desk_multimon_get_monitor_rect(uint32_t idx, uint32_t field) {
    if (idx >= DESK_MAX_MONITORS) {
        return 0u;
    }
    switch (field) {
        case 0u: return (uint32_t)g_monitors[idx].left;
        case 1u: return (uint32_t)g_monitors[idx].top;
        case 2u: return (uint32_t)g_monitors[idx].right;
        case 3u: return (uint32_t)g_monitors[idx].bottom;
        case 4u: return g_monitors[idx].attached;
        case 5u: return g_monitors[idx].primary;
        default: return 0u;
    }
}

DESK_EXPORT uint32_t desk_multimon_normalize_primary_origin(void) {
    uint32_t i;
    int32_t ox = 0;
    int32_t oy = 0;
    uint32_t found = 0u;
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        if (g_monitors[i].attached && g_monitors[i].primary) {
            ox = g_monitors[i].left;
            oy = g_monitors[i].top;
            found = 1u;
            break;
        }
    }
    if (!found) {
        return 0u;
    }
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        if (g_monitors[i].attached) {
            g_monitors[i].left -= ox;
            g_monitors[i].right -= ox;
            g_monitors[i].top -= oy;
            g_monitors[i].bottom -= oy;
        }
    }
    return 1u;
}

DESK_EXPORT uint32_t desk_multimon_set_primary(uint32_t idx) {
    uint32_t i;
    if (idx >= DESK_MAX_MONITORS || !g_monitors[idx].attached) {
        return 0u;
    }
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        g_monitors[i].primary = (i == idx) ? 1u : 0u;
    }
    return desk_multimon_normalize_primary_origin();
}

DESK_EXPORT uint32_t desk_multimon_compute_bounds(void) {
    uint32_t i;
    uint32_t count = 0u;
    int32_t min_l = 0;
    int32_t min_t = 0;
    int32_t max_r = 0;
    int32_t max_b = 0;
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        if (!g_monitors[i].attached) {
            continue;
        }
        if (count == 0u) {
            min_l = g_monitors[i].left;
            min_t = g_monitors[i].top;
            max_r = g_monitors[i].right;
            max_b = g_monitors[i].bottom;
        } else {
            if (g_monitors[i].left < min_l)   { min_l = g_monitors[i].left; }
            if (g_monitors[i].top < min_t)    { min_t = g_monitors[i].top; }
            if (g_monitors[i].right > max_r)  { max_r = g_monitors[i].right; }
            if (g_monitors[i].bottom > max_b) { max_b = g_monitors[i].bottom; }
        }
        count++;
    }
    g_union_bounds[0] = min_l;
    g_union_bounds[1] = min_t;
    g_union_bounds[2] = max_r;
    g_union_bounds[3] = max_b;
    g_union_bounds[4] = (count > 0u) ? (max_r - min_l) : 0;
    g_union_bounds[5] = (count > 0u) ? (max_b - min_t) : 0;
    return count;
}

DESK_EXPORT int32_t desk_multimon_get_bound(uint32_t field) {
    if (field >= 6u) {
        return 0;
    }
    return g_union_bounds[field];
}

DESK_EXPORT const int32_t *desk_multimon_get_bounds_ptr(void) {
    return g_union_bounds;
}

DESK_EXPORT uint32_t desk_multimon_check_overlap(uint32_t idx_a, uint32_t idx_b) {
    if (idx_a >= DESK_MAX_MONITORS || idx_b >= DESK_MAX_MONITORS || idx_a == idx_b) {
        return 0u;
    }
    if (!g_monitors[idx_a].attached || !g_monitors[idx_b].attached) {
        return 0u;
    }
    if (g_monitors[idx_a].right <= g_monitors[idx_b].left ||
        g_monitors[idx_b].right <= g_monitors[idx_a].left ||
        g_monitors[idx_a].bottom <= g_monitors[idx_b].top ||
        g_monitors[idx_b].bottom <= g_monitors[idx_a].top) {
        return 0u;
    }
    return 1u;
}

DESK_EXPORT uint32_t desk_multimon_count_overlaps(void) {
    uint32_t i, j;
    uint32_t overlaps = 0u;
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        for (j = i + 1u; j < DESK_MAX_MONITORS; j++) {
            if (desk_multimon_check_overlap(i, j)) {
                overlaps++;
            }
        }
    }
    return overlaps;
}

static uint32_t desk_monitors_touch(uint32_t a, uint32_t b) {
    /* Two monitors are adjacent/connected if they share a non-zero edge segment or overlap. */
    uint32_t touch_x = (g_monitors[a].right == g_monitors[b].left ||
                        g_monitors[b].right == g_monitors[a].left) &&
                       (g_monitors[a].bottom > g_monitors[b].top &&
                        g_monitors[b].bottom > g_monitors[a].top);
    uint32_t touch_y = (g_monitors[a].bottom == g_monitors[b].top ||
                        g_monitors[b].bottom == g_monitors[a].top) &&
                       (g_monitors[a].right > g_monitors[b].left &&
                        g_monitors[b].right > g_monitors[a].left);
    if (touch_x || touch_y) {
        return 1u;
    }
    return desk_multimon_check_overlap(a, b);
}

/* Returns 1 if attached monitors are disconnected (have gaps), 0 if connected. */
DESK_EXPORT uint32_t desk_multimon_has_gaps(void) {
    uint32_t i;
    uint32_t attached_count = 0u;
    uint32_t first = DESK_MAX_MONITORS;
    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        g_mm_visited[i] = 0u;
        if (g_monitors[i].attached) {
            if (first == DESK_MAX_MONITORS) {
                first = i;
            }
            attached_count++;
        }
    }
    if (attached_count <= 1u) {
        return 0u;
    }
    uint32_t head = 0u;
    uint32_t tail = 0u;
    uint32_t visited_count = 0u;
    g_mm_visited[first] = 1u;
    g_mm_queue[tail++] = (uint8_t)first;
    visited_count++;

    while (head < tail) {
        uint32_t cur = g_mm_queue[head++];
        for (i = 0u; i < DESK_MAX_MONITORS; i++) {
            if (g_monitors[i].attached && !g_mm_visited[i] && desk_monitors_touch(cur, i)) {
                g_mm_visited[i] = 1u;
                g_mm_queue[tail++] = (uint8_t)i;
                visited_count++;
            }
        }
    }
    return (visited_count < attached_count) ? 1u : 0u;
}

static int32_t desk_abs_i32(int32_t v) {
    return (v < 0) ? -v : v;
}

/*
 * Snaps moving_idx's edges to the nearest edge of any other attached monitor
 * within threshold_px pixels. Returns bitmask: bit 0 = snapped X, bit 1 = snapped Y.
 */
DESK_EXPORT uint32_t desk_multimon_snap_edges(uint32_t moving_idx, uint32_t threshold_px) {
    uint32_t i;
    if (moving_idx >= DESK_MAX_MONITORS || !g_monitors[moving_idx].attached) {
        return 0u;
    }
    int32_t thr = (threshold_px > 0x7FFFFFFFu) ? 0x7FFFFFFF : (int32_t)threshold_px;
    int32_t best_dx = thr + 1;
    int32_t best_dy = thr + 1;
    int32_t shift_x = 0;
    int32_t shift_y = 0;
    uint32_t snapped = 0u;

    int32_t ml = g_monitors[moving_idx].left;
    int32_t mr = g_monitors[moving_idx].right;
    int32_t mt = g_monitors[moving_idx].top;
    int32_t mb = g_monitors[moving_idx].bottom;

    for (i = 0u; i < DESK_MAX_MONITORS; i++) {
        if (i == moving_idx || !g_monitors[i].attached) {
            continue;
        }
        int32_t ol = g_monitors[i].left;
        int32_t orr = g_monitors[i].right;
        int32_t ot = g_monitors[i].top;
        int32_t ob = g_monitors[i].bottom;

        int32_t x_cands[4];
        x_cands[0] = orr - ml;
        x_cands[1] = ol - mr;
        x_cands[2] = ol - ml;
        x_cands[3] = orr - mr;
        uint32_t k;
        for (k = 0u; k < 4u; k++) {
            int32_t d = desk_abs_i32(x_cands[k]);
            if (d <= thr && d < best_dx) {
                best_dx = d;
                shift_x = x_cands[k];
                snapped |= 1u;
            }
        }

        int32_t y_cands[4];
        y_cands[0] = ob - mt;
        y_cands[1] = ot - mb;
        y_cands[2] = ot - mt;
        y_cands[3] = ob - mb;
        for (k = 0u; k < 4u; k++) {
            int32_t d = desk_abs_i32(y_cands[k]);
            if (d <= thr && d < best_dy) {
                best_dy = d;
                shift_y = y_cands[k];
                snapped |= 2u;
            }
        }
    }

    if (snapped & 1u) {
        g_monitors[moving_idx].left += shift_x;
        g_monitors[moving_idx].right += shift_x;
    }
    if (snapped & 2u) {
        g_monitors[moving_idx].top += shift_y;
        g_monitors[moving_idx].bottom += shift_y;
    }
    return snapped;
}

/* =========================================================================
 * Section 4: Wallpaper placement math (WPSTYLE_CENTER/TILE/STRETCH)
 * ========================================================================= */

/*
 * Static layout output:
 *   [0] src_x, [1] src_y, [2] src_w, [3] src_h,
 *   [4] dst_x, [5] dst_y, [6] dst_w, [7] dst_h,
 *   [8] tiles_x, [9] tiles_y
 */
static int32_t g_wp_layout[10];

/*
 * Maps NT 5.1 HKCU\Control Panel\Desktop (TileWallpaper, WallpaperStyle)
 * values to shlobj.h WPSTYLE_* constants (backdlg.cpp).
 */
DESK_EXPORT uint32_t desk_wallpaper_from_reg_flags(uint32_t tile_wallpaper, uint32_t wallpaper_style) {
    if (tile_wallpaper != 0u) {
        return WPSTYLE_TILE;
    }
    if (wallpaper_style == 2u) {
        return WPSTYLE_STRETCH;
    }
    return WPSTYLE_CENTER;
}

DESK_EXPORT uint32_t desk_wallpaper_compute_layout(
    uint32_t style,
    uint32_t screen_w,
    uint32_t screen_h,
    uint32_t img_w,
    uint32_t img_h
) {
    uint32_t i;
    for (i = 0u; i < 10u; i++) {
        g_wp_layout[i] = 0;
    }
    if (style >= WPSTYLE_MAX || screen_w == 0u || screen_h == 0u || img_w == 0u || img_h == 0u) {
        return 0u;
    }

    if (style == WPSTYLE_CENTER) {
        int32_t src_x = 0;
        int32_t src_y = 0;
        int32_t src_w = (int32_t)img_w;
        int32_t src_h = (int32_t)img_h;
        int32_t dst_x = 0;
        int32_t dst_y = 0;
        int32_t dst_w = (int32_t)img_w;
        int32_t dst_h = (int32_t)img_h;

        if (img_w <= screen_w) {
            dst_x = (int32_t)((screen_w - img_w) / 2u);
        } else {
            src_x = (int32_t)((img_w - screen_w) / 2u);
            src_w = (int32_t)screen_w;
            dst_w = (int32_t)screen_w;
        }
        if (img_h <= screen_h) {
            dst_y = (int32_t)((screen_h - img_h) / 2u);
        } else {
            src_y = (int32_t)((img_h - screen_h) / 2u);
            src_h = (int32_t)screen_h;
            dst_h = (int32_t)screen_h;
        }

        g_wp_layout[0] = src_x;
        g_wp_layout[1] = src_y;
        g_wp_layout[2] = src_w;
        g_wp_layout[3] = src_h;
        g_wp_layout[4] = dst_x;
        g_wp_layout[5] = dst_y;
        g_wp_layout[6] = dst_w;
        g_wp_layout[7] = dst_h;
        g_wp_layout[8] = 1;
        g_wp_layout[9] = 1;
        return 1u;
    }

    if (style == WPSTYLE_TILE) {
        uint32_t tiles_x = (screen_w + img_w - 1u) / img_w;
        uint32_t tiles_y = (screen_h + img_h - 1u) / img_h;
        g_wp_layout[0] = 0;
        g_wp_layout[1] = 0;
        g_wp_layout[2] = (int32_t)img_w;
        g_wp_layout[3] = (int32_t)img_h;
        g_wp_layout[4] = 0;
        g_wp_layout[5] = 0;
        g_wp_layout[6] = (int32_t)img_w;
        g_wp_layout[7] = (int32_t)img_h;
        g_wp_layout[8] = (int32_t)tiles_x;
        g_wp_layout[9] = (int32_t)tiles_y;
        return 1u;
    }

    /* WPSTYLE_STRETCH */
    g_wp_layout[0] = 0;
    g_wp_layout[1] = 0;
    g_wp_layout[2] = (int32_t)img_w;
    g_wp_layout[3] = (int32_t)img_h;
    g_wp_layout[4] = 0;
    g_wp_layout[5] = 0;
    g_wp_layout[6] = (int32_t)screen_w;
    g_wp_layout[7] = (int32_t)screen_h;
    g_wp_layout[8] = 1;
    g_wp_layout[9] = 1;
    return 1u;
}

DESK_EXPORT int32_t desk_wallpaper_get_layout_field(uint32_t field) {
    if (field >= 10u) {
        return 0;
    }
    return g_wp_layout[field];
}

DESK_EXPORT const int32_t *desk_wallpaper_get_layout_ptr(void) {
    return g_wp_layout;
}

/* =========================================================================
 * Section 5: Classic COLOR_* scheme presets, COLORREF, HLS, luminance/contrast
 * ========================================================================= */

/*
 * System color slots 0..30 matching public/sdk/inc/winuser.h:
 *   0 COLOR_SCROLLBAR, 1 COLOR_BACKGROUND/DESKTOP, 2 COLOR_ACTIVECAPTION,
 *   3 COLOR_INACTIVECAPTION, 4 COLOR_MENU, 5 COLOR_WINDOW, 6 COLOR_WINDOWFRAME,
 *   7 COLOR_MENUTEXT, 8 COLOR_WINDOWTEXT, 9 COLOR_CAPTIONTEXT,
 *   10 COLOR_ACTIVEBORDER, 11 COLOR_INACTIVEBORDER, 12 COLOR_APPWORKSPACE,
 *   13 COLOR_HIGHLIGHT, 14 COLOR_HIGHLIGHTTEXT, 15 COLOR_BTNFACE,
 *   16 COLOR_BTNSHADOW, 17 COLOR_GRAYTEXT, 18 COLOR_BTNTEXT,
 *   19 COLOR_INACTIVECAPTIONTEXT, 20 COLOR_BTNHIGHLIGHT, 21 COLOR_3DDKSHADOW,
 *   22 COLOR_3DLIGHT, 23 COLOR_INFOTEXT, 24 COLOR_INFOBK, 25 (reserved),
 *   26 COLOR_HOTLIGHT, 27 COLOR_GRADIENTACTIVECAPTION,
 *   28 COLOR_GRADIENTINACTIVECAPTION, 29 COLOR_MENUHILIGHT, 30 COLOR_MENUBAR
 */
static const uint32_t g_color_schemes[DESK_NUM_COLOR_SCHEMES][DESK_NUM_SYS_COLORS] = {
    /* 0: Windows Standard (XP Classic / 2000 default palette) */
    {
        DESK_RGB(212, 208, 200), /* 0  SCROLLBAR */
        DESK_RGB( 58, 110, 165), /* 1  DESKTOP */
        DESK_RGB( 10,  36, 106), /* 2  ACTIVECAPTION */
        DESK_RGB(128, 128, 128), /* 3  INACTIVECAPTION */
        DESK_RGB(212, 208, 200), /* 4  MENU */
        DESK_RGB(255, 255, 255), /* 5  WINDOW */
        DESK_RGB(  0,   0,   0), /* 6  WINDOWFRAME */
        DESK_RGB(  0,   0,   0), /* 7  MENUTEXT */
        DESK_RGB(  0,   0,   0), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(212, 208, 200), /* 10 ACTIVEBORDER */
        DESK_RGB(212, 208, 200), /* 11 INACTIVEBORDER */
        DESK_RGB(128, 128, 128), /* 12 APPWORKSPACE */
        DESK_RGB( 10,  36, 106), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(212, 208, 200), /* 15 BTNFACE */
        DESK_RGB(128, 128, 128), /* 16 BTNSHADOW */
        DESK_RGB(128, 128, 128), /* 17 GRAYTEXT */
        DESK_RGB(  0,   0,   0), /* 18 BTNTEXT */
        DESK_RGB(212, 208, 200), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(255, 255, 255), /* 20 BTNHIGHLIGHT */
        DESK_RGB( 64,  64,  64), /* 21 3DDKSHADOW */
        DESK_RGB(212, 208, 200), /* 22 3DLIGHT */
        DESK_RGB(  0,   0,   0), /* 23 INFOTEXT */
        DESK_RGB(255, 255, 225), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(  0,   0, 128), /* 26 HOTLIGHT */
        DESK_RGB(166, 202, 240), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(192, 192, 192), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB( 10,  36, 106), /* 29 MENUHILIGHT */
        DESK_RGB(212, 208, 200)  /* 30 MENUBAR */
    },
    /* 1: Windows Classic (NT4/95 teal desktop, MON_RGB from desk.h) */
    {
        DESK_RGB(192, 192, 192), /* 0  SCROLLBAR */
        DESK_RGB(  0, 128, 128), /* 1  DESKTOP (MON_RGB) */
        DESK_RGB(  0,   0, 128), /* 2  ACTIVECAPTION */
        DESK_RGB(128, 128, 128), /* 3  INACTIVECAPTION */
        DESK_RGB(192, 192, 192), /* 4  MENU */
        DESK_RGB(255, 255, 255), /* 5  WINDOW */
        DESK_RGB(  0,   0,   0), /* 6  WINDOWFRAME */
        DESK_RGB(  0,   0,   0), /* 7  MENUTEXT */
        DESK_RGB(  0,   0,   0), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(192, 192, 192), /* 10 ACTIVEBORDER */
        DESK_RGB(192, 192, 192), /* 11 INACTIVEBORDER */
        DESK_RGB(128, 128, 128), /* 12 APPWORKSPACE */
        DESK_RGB(  0,   0, 128), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(192, 192, 192), /* 15 BTNFACE */
        DESK_RGB(128, 128, 128), /* 16 BTNSHADOW */
        DESK_RGB(128, 128, 128), /* 17 GRAYTEXT */
        DESK_RGB(  0,   0,   0), /* 18 BTNTEXT */
        DESK_RGB(192, 192, 192), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(255, 255, 255), /* 20 BTNHIGHLIGHT */
        DESK_RGB(  0,   0,   0), /* 21 3DDKSHADOW */
        DESK_RGB(223, 223, 223), /* 22 3DLIGHT */
        DESK_RGB(  0,   0,   0), /* 23 INFOTEXT */
        DESK_RGB(255, 255, 225), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(  0,   0, 128), /* 26 HOTLIGHT */
        DESK_RGB( 16, 132, 208), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(181, 181, 181), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB(  0,   0, 128), /* 29 MENUHILIGHT */
        DESK_RGB(192, 192, 192)  /* 30 MENUBAR */
    },
    /* 2: Brick */
    {
        DESK_RGB(194, 191, 165), /* 0  SCROLLBAR */
        DESK_RGB( 66,   0,   0), /* 1  DESKTOP */
        DESK_RGB(128,   0,   0), /* 2  ACTIVECAPTION */
        DESK_RGB(141, 137,  97), /* 3  INACTIVECAPTION */
        DESK_RGB(194, 191, 165), /* 4  MENU */
        DESK_RGB(255, 255, 255), /* 5  WINDOW */
        DESK_RGB(  0,   0,   0), /* 6  WINDOWFRAME */
        DESK_RGB(  0,   0,   0), /* 7  MENUTEXT */
        DESK_RGB(  0,   0,   0), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(194, 191, 165), /* 10 ACTIVEBORDER */
        DESK_RGB(194, 191, 165), /* 11 INACTIVEBORDER */
        DESK_RGB(141, 137,  97), /* 12 APPWORKSPACE */
        DESK_RGB(141, 137,  97), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(194, 191, 165), /* 15 BTNFACE */
        DESK_RGB(141, 137,  97), /* 16 BTNSHADOW */
        DESK_RGB(141, 137,  97), /* 17 GRAYTEXT */
        DESK_RGB(  0,   0,   0), /* 18 BTNTEXT */
        DESK_RGB(194, 191, 165), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(224, 223, 207), /* 20 BTNHIGHLIGHT */
        DESK_RGB(  0,   0,   0), /* 21 3DDKSHADOW */
        DESK_RGB(194, 191, 165), /* 22 3DLIGHT */
        DESK_RGB( 66,   0,   0), /* 23 INFOTEXT */
        DESK_RGB(224, 223, 207), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(128,   0,   0), /* 26 HOTLIGHT */
        DESK_RGB(204, 153, 102), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(194, 191, 165), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB(141, 137,  97), /* 29 MENUHILIGHT */
        DESK_RGB(194, 191, 165)  /* 30 MENUBAR */
    },
    /* 3: Rose */
    {
        DESK_RGB(207, 175, 183), /* 0  SCROLLBAR */
        DESK_RGB(128, 128, 128), /* 1  DESKTOP */
        DESK_RGB(159,  96, 112), /* 2  ACTIVECAPTION */
        DESK_RGB(160, 160, 164), /* 3  INACTIVECAPTION */
        DESK_RGB(207, 175, 183), /* 4  MENU */
        DESK_RGB(255, 255, 255), /* 5  WINDOW */
        DESK_RGB(  0,   0,   0), /* 6  WINDOWFRAME */
        DESK_RGB(  0,   0,   0), /* 7  MENUTEXT */
        DESK_RGB(  0,   0,   0), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(207, 175, 183), /* 10 ACTIVEBORDER */
        DESK_RGB(207, 175, 183), /* 11 INACTIVEBORDER */
        DESK_RGB(159,  96, 112), /* 12 APPWORKSPACE */
        DESK_RGB(159,  96, 112), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(207, 175, 183), /* 15 BTNFACE */
        DESK_RGB(159,  96, 112), /* 16 BTNSHADOW */
        DESK_RGB(159,  96, 112), /* 17 GRAYTEXT */
        DESK_RGB(  0,   0,   0), /* 18 BTNTEXT */
        DESK_RGB(231, 215, 219), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(231, 215, 219), /* 20 BTNHIGHLIGHT */
        DESK_RGB(  0,   0,   0), /* 21 3DDKSHADOW */
        DESK_RGB(207, 175, 183), /* 22 3DLIGHT */
        DESK_RGB(  0,   0,   0), /* 23 INFOTEXT */
        DESK_RGB(255, 255, 255), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(159,  96, 112), /* 26 HOTLIGHT */
        DESK_RGB(231, 215, 219), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(207, 175, 183), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB(159,  96, 112), /* 29 MENUHILIGHT */
        DESK_RGB(207, 175, 183)  /* 30 MENUBAR */
    },
    /* 4: High Contrast Black */
    {
        DESK_RGB(  0,   0,   0), /* 0  SCROLLBAR */
        DESK_RGB(  0,   0,   0), /* 1  DESKTOP */
        DESK_RGB(128,   0, 128), /* 2  ACTIVECAPTION */
        DESK_RGB(  0, 128,   0), /* 3  INACTIVECAPTION */
        DESK_RGB(  0,   0,   0), /* 4  MENU */
        DESK_RGB(  0,   0,   0), /* 5  WINDOW */
        DESK_RGB(255, 255, 255), /* 6  WINDOWFRAME */
        DESK_RGB(255, 255, 255), /* 7  MENUTEXT */
        DESK_RGB(255, 255, 255), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(128,   0, 128), /* 10 ACTIVEBORDER */
        DESK_RGB(  0, 128,   0), /* 11 INACTIVEBORDER */
        DESK_RGB(  0,   0,   0), /* 12 APPWORKSPACE */
        DESK_RGB(128,   0, 128), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(  0,   0,   0), /* 15 BTNFACE */
        DESK_RGB(128, 128, 128), /* 16 BTNSHADOW */
        DESK_RGB(  0, 255,   0), /* 17 GRAYTEXT */
        DESK_RGB(255, 255, 255), /* 18 BTNTEXT */
        DESK_RGB(255, 255, 255), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(192, 192, 192), /* 20 BTNHIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 21 3DDKSHADOW */
        DESK_RGB(192, 192, 192), /* 22 3DLIGHT */
        DESK_RGB(255, 255, 255), /* 23 INFOTEXT */
        DESK_RGB(  0,   0,   0), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(128, 128, 255), /* 26 HOTLIGHT */
        DESK_RGB(128,   0, 128), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(  0, 128,   0), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB(128,   0, 128), /* 29 MENUHILIGHT */
        DESK_RGB(  0,   0,   0)  /* 30 MENUBAR */
    },
    /* 5: High Contrast White */
    {
        DESK_RGB(255, 255, 255), /* 0  SCROLLBAR */
        DESK_RGB(255, 255, 255), /* 1  DESKTOP */
        DESK_RGB(  0,   0,   0), /* 2  ACTIVECAPTION */
        DESK_RGB(255, 255, 255), /* 3  INACTIVECAPTION */
        DESK_RGB(255, 255, 255), /* 4  MENU */
        DESK_RGB(255, 255, 255), /* 5  WINDOW */
        DESK_RGB(  0,   0,   0), /* 6  WINDOWFRAME */
        DESK_RGB(  0,   0,   0), /* 7  MENUTEXT */
        DESK_RGB(  0,   0,   0), /* 8  WINDOWTEXT */
        DESK_RGB(255, 255, 255), /* 9  CAPTIONTEXT */
        DESK_RGB(  0,   0,   0), /* 10 ACTIVEBORDER */
        DESK_RGB(255, 255, 255), /* 11 INACTIVEBORDER */
        DESK_RGB(255, 255, 255), /* 12 APPWORKSPACE */
        DESK_RGB(  0,   0,   0), /* 13 HIGHLIGHT */
        DESK_RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
        DESK_RGB(255, 255, 255), /* 15 BTNFACE */
        DESK_RGB(128, 128, 128), /* 16 BTNSHADOW */
        DESK_RGB(  0, 128,   0), /* 17 GRAYTEXT */
        DESK_RGB(  0,   0,   0), /* 18 BTNTEXT */
        DESK_RGB(  0,   0,   0), /* 19 INACTIVECAPTIONTEXT */
        DESK_RGB(192, 192, 192), /* 20 BTNHIGHLIGHT */
        DESK_RGB(  0,   0,   0), /* 21 3DDKSHADOW */
        DESK_RGB(192, 192, 192), /* 22 3DLIGHT */
        DESK_RGB(  0,   0,   0), /* 23 INFOTEXT */
        DESK_RGB(255, 255, 255), /* 24 INFOBK */
        DESK_RGB(181, 181, 181), /* 25 (reserved) */
        DESK_RGB(  0,   0, 255), /* 26 HOTLIGHT */
        DESK_RGB(  0,   0,   0), /* 27 GRADIENTACTIVECAPTION */
        DESK_RGB(255, 255, 255), /* 28 GRADIENTINACTIVECAPTION */
        DESK_RGB(  0,   0,   0), /* 29 MENUHILIGHT */
        DESK_RGB(255, 255, 255)  /* 30 MENUBAR */
    }
};

static uint32_t g_active_colors[DESK_NUM_SYS_COLORS];

/* Linearized sRGB LUT scaled to 0..10000 (gamma 2.2/sRGB curve, avoids libm pow). */
static const uint16_t g_srgb_lin_10000[256] = {
       0,    3,    6,    9,   12,   15,   18,   21,   24,   27,   30,   33,   37,   41,   45,   50,
      54,   59,   64,   70,   75,   81,   87,   93,   99,  106,  112,  119,  126,  134,  141,  149,
     157,  165,  173,  182,  191,  200,  209,  218,  228,  238,  248,  258,  269,  279,  290,  301,
     313,  324,  336,  348,  360,  373,  386,  399,  412,  425,  439,  453,  467,  481,  496,  511,
     526,  541,  557,  573,  589,  605,  621,  638,  655,  672,  690,  708,  726,  744,  763,  782,
     801,  820,  840,  859,  880,  900,  921,  941,  963,  984, 1006, 1028, 1050, 1072, 1095, 1118,
    1142, 1165, 1189, 1213, 1237, 1262, 1287, 1312, 1338, 1364, 1390, 1416, 1443, 1469, 1497, 1524,
    1552, 1580, 1608, 1637, 1666, 1695, 1724, 1754, 1784, 1814, 1845, 1876, 1907, 1938, 1970, 2002,
    2034, 2067, 2100, 2133, 2167, 2201, 2235, 2269, 2304, 2339, 2374, 2410, 2446, 2482, 2519, 2556,
    2593, 2630, 2668, 2706, 2745, 2784, 2823, 2862, 2902, 2942, 2982, 3023, 3064, 3106, 3147, 3189,
    3232, 3275, 3318, 3361, 3405, 3449, 3493, 3538, 3583, 3628, 3674, 3720, 3767, 3814, 3861, 3908,
    3956, 4004, 4053, 4102, 4151, 4201, 4251, 4301, 4352, 4403, 4454, 4506, 4558, 4610, 4663, 4716,
    4770, 4824, 4878, 4933, 4988, 5043, 5099, 5155, 5212, 5269, 5326, 5383, 5441, 5500, 5558, 5617,
    5677, 5737, 5797, 5858, 5919, 5980, 6042, 6104, 6166, 6229, 6292, 6356, 6420, 6484, 6549, 6614,
    6680, 6746, 6812, 6879, 6946, 7013, 7081, 7149, 7218, 7287, 7356, 7426, 7496, 7567, 7638, 7709,
    7781, 7853, 7926, 7999, 8072, 8146, 8220, 8295, 8370, 8445, 8521, 8597, 8674, 8751, 8829, 10000
};

DESK_EXPORT uint32_t desk_rgb(uint32_t r, uint32_t g, uint32_t b) {
    return DESK_RGB(r, g, b);
}

DESK_EXPORT uint32_t desk_get_r(uint32_t colorref) {
    return colorref & 0xFFu;
}

DESK_EXPORT uint32_t desk_get_g(uint32_t colorref) {
    return (colorref >> 8) & 0xFFu;
}

DESK_EXPORT uint32_t desk_get_b(uint32_t colorref) {
    return (colorref >> 16) & 0xFFu;
}

DESK_EXPORT uint32_t desk_color_scheme_count(void) {
    return DESK_NUM_COLOR_SCHEMES;
}

DESK_EXPORT uint32_t desk_color_scheme_get(uint32_t scheme_id, uint32_t color_index) {
    if (scheme_id >= DESK_NUM_COLOR_SCHEMES || color_index >= DESK_NUM_SYS_COLORS) {
        return 0xFFFFFFFFu;
    }
    return g_color_schemes[scheme_id][color_index];
}

DESK_EXPORT uint32_t desk_color_scheme_load_active(uint32_t scheme_id) {
    uint32_t i;
    if (scheme_id >= DESK_NUM_COLOR_SCHEMES) {
        return 0u;
    }
    for (i = 0u; i < DESK_NUM_SYS_COLORS; i++) {
        g_active_colors[i] = g_color_schemes[scheme_id][i];
    }
    return 1u;
}

DESK_EXPORT uint32_t desk_color_active_get(uint32_t color_index) {
    if (color_index >= DESK_NUM_SYS_COLORS) {
        return 0xFFFFFFFFu;
    }
    return g_active_colors[color_index];
}

DESK_EXPORT uint32_t desk_color_active_set(uint32_t color_index, uint32_t colorref) {
    if (color_index >= DESK_NUM_SYS_COLORS) {
        return 0u;
    }
    g_active_colors[color_index] = colorref & 0x00FFFFFFu;
    return 1u;
}

DESK_EXPORT const uint32_t *desk_color_active_ptr(void) {
    return g_active_colors;
}

/* NT 5.1 shell/themes/themeui/color2.cpp RGBtoHLS / HueToRGB / HLStoRGB */
static void desk_rgb_to_hls(uint32_t rgb, int32_t *out_h, int32_t *out_l, int32_t *out_s) {
    int32_t r = (int32_t)(rgb & 0xFFu);
    int32_t g = (int32_t)((rgb >> 8) & 0xFFu);
    int32_t b = (int32_t)((rgb >> 16) & 0xFFu);
    int32_t c_max = r;
    int32_t c_min = r;
    if (g > c_max) { c_max = g; }
    if (b > c_max) { c_max = b; }
    if (g < c_min) { c_min = g; }
    if (b < c_min) { c_min = b; }

    int32_t c_sum = c_max + c_min;
    int32_t l = ((c_sum * DESK_HLSMAX) + DESK_RGBMAX) / (2 * DESK_RGBMAX);
    int32_t c_dif = c_max - c_min;
    int32_t h;
    int32_t s;

    if (c_dif == 0) {
        s = 0;
        h = DESK_UNDEFINED;
    } else {
        if (l <= (DESK_HLSMAX / 2)) {
            s = ((c_dif * DESK_HLSMAX) + (c_sum / 2)) / c_sum;
        } else {
            int32_t denom = (2 * DESK_RGBMAX) - c_sum;
            s = ((c_dif * DESK_HLSMAX) + (denom / 2)) / denom;
        }

        int32_t r_delta = (((c_max - r) * (DESK_HLSMAX / 6)) + (c_dif / 2)) / c_dif;
        int32_t g_delta = (((c_max - g) * (DESK_HLSMAX / 6)) + (c_dif / 2)) / c_dif;
        int32_t b_delta = (((c_max - b) * (DESK_HLSMAX / 6)) + (c_dif / 2)) / c_dif;

        if (r == c_max) {
            h = b_delta - g_delta;
        } else if (g == c_max) {
            h = (DESK_HLSMAX / 3) + r_delta - b_delta;
        } else {
            h = ((2 * DESK_HLSMAX) / 3) + g_delta - r_delta;
        }
        if (h < 0) { h += DESK_HLSMAX; }
        if (h > DESK_HLSMAX) { h -= DESK_HLSMAX; }
    }
    *out_h = h;
    *out_l = l;
    *out_s = s;
}

static uint32_t desk_hue_to_rgb(uint32_t n1, uint32_t n2, uint32_t hue) {
    if (hue > (uint32_t)DESK_HLSMAX) {
        hue -= (uint32_t)DESK_HLSMAX;
    }
    if (hue < (uint32_t)(DESK_HLSMAX / 6)) {
        return n1 + ((((int32_t)n2 - (int32_t)n1) * (int32_t)hue + (DESK_HLSMAX / 12)) / (DESK_HLSMAX / 6));
    }
    if (hue < (uint32_t)(DESK_HLSMAX / 2)) {
        return n2;
    }
    if (hue < (uint32_t)((DESK_HLSMAX * 2) / 3)) {
        return n1 + ((((int32_t)n2 - (int32_t)n1) * ((DESK_HLSMAX * 2) / 3 - (int32_t)hue) + (DESK_HLSMAX / 12)) / (DESK_HLSMAX / 6));
    }
    return n1;
}

static uint32_t desk_hls_to_rgb(uint32_t hue, uint32_t lum, uint32_t sat) {
    uint32_t r, g, b;
    if (sat == 0u) {
        r = (lum * (uint32_t)DESK_RGBMAX) / (uint32_t)DESK_HLSMAX;
        g = r;
        b = r;
    } else {
        uint32_t m2;
        if (lum <= (uint32_t)(DESK_HLSMAX / 2)) {
            m2 = (lum * ((uint32_t)DESK_HLSMAX + sat) + (uint32_t)(DESK_HLSMAX / 2)) / (uint32_t)DESK_HLSMAX;
        } else {
            m2 = lum + sat - ((lum * sat + (uint32_t)(DESK_HLSMAX / 2)) / (uint32_t)DESK_HLSMAX);
        }
        uint32_t m1 = 2u * lum - m2;
        r = (desk_hue_to_rgb(m1, m2, hue + (uint32_t)(DESK_HLSMAX / 3)) * (uint32_t)DESK_RGBMAX + (uint32_t)(DESK_HLSMAX / 2)) / (uint32_t)DESK_HLSMAX;
        g = (desk_hue_to_rgb(m1, m2, hue) * (uint32_t)DESK_RGBMAX + (uint32_t)(DESK_HLSMAX / 2)) / (uint32_t)DESK_HLSMAX;
        b = (desk_hue_to_rgb(m1, m2, hue + (uint32_t)DESK_HLSMAX - (uint32_t)(DESK_HLSMAX / 3)) * (uint32_t)DESK_RGBMAX + (uint32_t)(DESK_HLSMAX / 2)) / (uint32_t)DESK_HLSMAX;
    }
    return DESK_RGB(r, g, b);
}

DESK_EXPORT uint32_t desk_darken_color(uint32_t rgb, uint32_t n) {
    int32_t h, l, s;
    desk_rgb_to_hls(rgb, &h, &l, &s);
    int32_t nl = (l * (int32_t)n) / 1000;
    if (nl < 0) { nl = 0; }
    if (nl > DESK_HLSMAX) { nl = DESK_HLSMAX; }
    return desk_hls_to_rgb((uint32_t)h, (uint32_t)nl, (uint32_t)s);
}

DESK_EXPORT uint32_t desk_brighten_color(uint32_t rgb, uint32_t n) {
    int32_t h, l, s;
    desk_rgb_to_hls(rgb, &h, &l, &s);
    int32_t ni = (int32_t)n;
    int32_t nl = (l * (1000 - ni) + (DESK_HLSMAX + 1) * ni) / 1000;
    if (nl < 0) { nl = 0; }
    if (nl > DESK_HLSMAX) { nl = DESK_HLSMAX; }
    return desk_hls_to_rgb((uint32_t)h, (uint32_t)nl, (uint32_t)s);
}

DESK_EXPORT uint32_t desk_adjust_luma(uint32_t rgb, int32_t n, uint32_t f_scale) {
    if (n == 0) {
        return rgb & 0x00FFFFFFu;
    }
    int32_t h, l, s;
    desk_rgb_to_hls(rgb, &h, &l, &s);
    if (f_scale != 0u) {
        int32_t nl;
        if (n > 0) {
            nl = (l * (1000 - n) + (DESK_HLSMAX + 1) * n) / 1000;
        } else {
            nl = (l * (n + 1000)) / 1000;
        }
        if (nl < 0) { nl = 0; }
        if (nl > DESK_HLSMAX) { nl = DESK_HLSMAX; }
        return desk_hls_to_rgb((uint32_t)h, (uint32_t)nl, (uint32_t)s);
    }
    l += (n * DESK_HLSMAX) / 1000;
    if (l < 0) { l = 0; }
    if (l > DESK_HLSMAX) { l = DESK_HLSMAX; }
    return desk_hls_to_rgb((uint32_t)h, (uint32_t)l, (uint32_t)s);
}

/* BT.601 integer luma in range 0..255 */
DESK_EXPORT uint32_t desk_color_luma_255(uint32_t colorref) {
    uint32_t r = colorref & 0xFFu;
    uint32_t g = (colorref >> 8) & 0xFFu;
    uint32_t b = (colorref >> 16) & 0xFFu;
    return (299u * r + 587u * g + 114u * b + 500u) / 1000u;
}

/* Linearized Rec.709 relative luminance scaled 0..10000 */
DESK_EXPORT uint32_t desk_color_relative_luma_10000(uint32_t colorref) {
    uint32_t r = g_srgb_lin_10000[colorref & 0xFFu];
    uint32_t g = g_srgb_lin_10000[(colorref >> 8) & 0xFFu];
    uint32_t b = g_srgb_lin_10000[(colorref >> 16) & 0xFFu];
    return (2126u * r + 7152u * g + 722u * b + 5000u) / 10000u;
}

/* Contrast ratio scaled by 100: 100 = 1.00:1, 2100 = 21.00:1 */
DESK_EXPORT uint32_t desk_color_contrast_ratio_x100(uint32_t fg, uint32_t bg) {
    uint32_t l1 = desk_color_relative_luma_10000(fg);
    uint32_t l2 = desk_color_relative_luma_10000(bg);
    if (l1 < l2) {
        uint32_t tmp = l1;
        l1 = l2;
        l2 = tmp;
    }
    return ((l1 + 500u) * 100u) / (l2 + 500u);
}

/* Returns 1 if contrast ratio >= 4.50:1 (450) */
DESK_EXPORT uint32_t desk_color_is_high_contrast(uint32_t fg, uint32_t bg) {
    return (desk_color_contrast_ratio_x100(fg, bg) >= 450u) ? 1u : 0u;
}

/* =========================================================================
 * Section 6: Screen saver & DPMS power-save timer validation helpers
 * ========================================================================= */

DESK_EXPORT uint32_t desk_screensaver_validate_timeout(uint32_t seconds) {
    if (seconds == 0u) {
        return 1u;
    }
    if (seconds >= DESK_SS_MIN_TIMEOUT_SEC && seconds <= DESK_SS_MAX_TIMEOUT_SEC) {
        return 1u;
    }
    return 0u;
}

DESK_EXPORT uint32_t desk_screensaver_clamp_timeout(uint32_t seconds) {
    if (seconds == 0u) {
        return 0u;
    }
    if (seconds < DESK_SS_MIN_TIMEOUT_SEC) {
        return DESK_SS_MIN_TIMEOUT_SEC;
    }
    if (seconds > DESK_SS_MAX_TIMEOUT_SEC) {
        return DESK_SS_MAX_TIMEOUT_SEC;
    }
    return seconds;
}

DESK_EXPORT uint32_t desk_screensaver_minutes_to_seconds(uint32_t minutes) {
    if (minutes > DESK_SS_MAX_MINUTES) {
        minutes = DESK_SS_MAX_MINUTES;
    }
    return minutes * 60u;
}

DESK_EXPORT uint32_t desk_screensaver_validate_config(
    uint32_t active,
    uint32_t timeout_sec,
    uint32_t password_protected,
    uint32_t grace_sec
) {
    uint32_t err = 0u;
    if (active > 1u) {
        err |= DESK_SS_ERR_ACTIVE;
    }
    if (password_protected > 1u) {
        err |= DESK_SS_ERR_PASSWORD;
    }
    if (grace_sec > DESK_SS_MAX_GRACE_SEC) {
        err |= DESK_SS_ERR_GRACE;
    }
    if (active == 1u) {
        if (timeout_sec < DESK_SS_MIN_TIMEOUT_SEC || timeout_sec > DESK_SS_MAX_TIMEOUT_SEC) {
            err |= DESK_SS_ERR_TIMEOUT;
        }
    } else if (!desk_screensaver_validate_timeout(timeout_sec)) {
        err |= DESK_SS_ERR_TIMEOUT;
    }
    return err;
}

DESK_EXPORT uint32_t desk_dpms_validate_timers(uint32_t low_power_sec, uint32_t power_off_sec) {
    uint32_t err = 0u;
    if (low_power_sec > DESK_DPMS_MAX_TIMEOUT_SEC) {
        err |= DESK_DPMS_ERR_LOW_RANGE;
    }
    if (power_off_sec > DESK_DPMS_MAX_TIMEOUT_SEC) {
        err |= DESK_DPMS_ERR_OFF_RANGE;
    }
    if (low_power_sec > 0u && power_off_sec > 0u && power_off_sec < low_power_sec) {
        err |= DESK_DPMS_ERR_ORDER;
    }
    return err;
}

DESK_EXPORT uint32_t desk_dpms_validate_with_screensaver(
    uint32_t ss_timeout_sec,
    uint32_t low_power_sec,
    uint32_t power_off_sec
) {
    uint32_t err = desk_dpms_validate_timers(low_power_sec, power_off_sec);
    if (ss_timeout_sec > 0u) {
        if ((low_power_sec > 0u && low_power_sec < ss_timeout_sec) ||
            (power_off_sec > 0u && power_off_sec < ss_timeout_sec)) {
            err |= DESK_DPMS_ERR_BEFORE_SS;
        }
    }
    return err;
}
