/*
 * NT 5.1 (Windows XP SP1) browseui.dll (Shell Browser UI Library) core helpers
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/shldisp.idl:
 *       AUTOCOMPLETEOPTIONS (ACO_NONE..ACO_RTLREADING)
 *   - public/sdk/inc/shobjidl.idl:
 *       FOLDERVIEWMODE (FVM_FIRST..FVM_LAST)
 *   - public/sdk/inc/shlobj.h:
 *       FCIDM_SHVIEWFIRST (0x0000), FCIDM_GLOBALFIRST (0x8000),
 *       FCIDM_BROWSERFIRST (0xA000)
 *   - public/sdk/inc/commctrl.h:
 *       RBBS_* rebar band style flags, TBSTATE_* toolbar button state flags
 *   - shell/browseui/autocomp.h:
 *       ACO_UNINITIALIZED (0x80000000)
 *   - shell/browseui/acthread.cpp:
 *       g_rgSpecialPrefix[], CACThread::MatchesSpecialPrefix,
 *       CACThread::GetSpecialPrefixLen, protocol/www. prefix stripping
 *   - shell/browseui/autocomp.cpp:
 *       ACO_FILTERPREFIXES option handling
 *   - shell/browseui/mrulist.cpp:
 *       MRU_LIST_MAX_CONST (25), CMRUList dedup/move-to-top semantics
 *   - shell/browseui/itbar.h and shell/browseui/itbar.cpp:
 *       CBIDX_MENU..CBIDX_BRAND, MAXEXTERNALBANDS, CBANDSMAX,
 *       ITBS_SHELL/ITBS_WEB/ITBS_EXPLORER, CInternetToolbar::_GetMinRowHeight
 *   - shell/browseui/shellurl.h and shell/browseui/shellurl.cpp:
 *       CShellUrl classification and normalization semantics
 *   - shell/browseui/resource.h:
 *       FCIDM_BROWSER_EXPLORE, FCIDM_NAVIGATEBACK, FCIDM_NAVIGATEFORWARD,
 *       FCIDM_BROWSER_VIEW, FCIDM_VIEWTOOLBAR, FCIDM_VIEWSTATUSBAR,
 *       FCIDM_VIEWADDRESS, FCIDM_VIEWLINKS, FCIDM_VIEWTEXTLABELS,
 *       FCIDM_VIEWGOBUTTON, FCIDM_VIEWLOCKTOOLBAR, FCIDM_STOP, FCIDM_REFRESH,
 *       FCIDM_VIEWITBAR
 *
 * Plain ASCII only. Zero imports. No UI stubs, no mocks, no fake shells.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- AutoComplete options (public/sdk/inc/shldisp.idl) ---- */
#define ACO_NONE               0x00u
#define ACO_AUTOSUGGEST        0x01u
#define ACO_AUTOAPPEND         0x02u
#define ACO_SEARCH             0x04u
#define ACO_FILTERPREFIXES     0x08u
#define ACO_USETAB             0x10u
#define ACO_UPDOWNKEYDROPSLIST 0x20u
#define ACO_RTLREADING         0x40u
#define ACO_VALID_MASK         0x7Fu
/* shell/browseui/autocomp.h */
#define ACO_UNINITIALIZED      0x80000000u

/* ---- MRU constants (shell/browseui/mrulist.cpp) ---- */
#define MRU_LIST_MAX_CONST     25u
#define MRU_ENTRY_MAX_BYTES    256u

/* ---- Rebar / Coolbar constants (public/sdk/inc/commctrl.h, itbar.h) ---- */
#define RBBS_BREAK             0x00000001u
#define RBBS_FIXEDSIZE         0x00000002u
#define RBBS_CHILDEDGE         0x00000004u
#define RBBS_HIDDEN            0x00000008u
#define RBBS_NOVERT            0x00000010u
#define RBBS_FIXEDBMP          0x00000020u
#define RBBS_VARIABLEHEIGHT    0x00000040u
#define RBBS_GRIPPERALWAYS     0x00000080u
#define RBBS_NOGRIPPER         0x00000100u
#define RBBS_USECHEVRON        0x00000200u
#define RBBS_HIDETITLE         0x00000400u
#define RBBS_TOPALIGN          0x00000800u

#define CBIDX_MENU             1u
#define CBIDX_TOOLS            2u
#define CBIDX_LINKS            3u
#define CBIDX_ADDRESS          4u
#define CBIDX_BRAND            5u
#define MAXEXTERNALBANDS       16u
#define CBANDSMAX              (CBIDX_BRAND + MAXEXTERNALBANDS) /* 21 */

#define ITBS_SHELL             0u
#define ITBS_WEB               1u
#define ITBS_EXPLORER          2u

#define REBAR_GRIPPER_WIDTH    8u
#define REBAR_CHEVRON_WIDTH    16u
#define REBAR_EDGE_PAD_Y       2u

/* ---- Address bar classification ---- */
#define BROWSEUI_ADDR_EMPTY       0u
#define BROWSEUI_ADDR_LOCAL_PATH  1u
#define BROWSEUI_ADDR_UNC_PATH    2u
#define BROWSEUI_ADDR_URI_SCHEME  3u
#define BROWSEUI_ADDR_DOMAIN_LIKE 4u
#define BROWSEUI_ADDR_SEARCH      5u

#define ADDR_NORM_STRIP_TRAILING_SLASH 0x01u
#define ADDR_NORM_KEEP_DRIVE_SLASH     0x02u

/* ---- FOLDERVIEWMODE (public/sdk/inc/shobjidl.idl) ---- */
#define FVM_FIRST              1u
#define FVM_ICON               1u
#define FVM_SMALLICON          2u
#define FVM_LIST               3u
#define FVM_DETAILS            4u
#define FVM_THUMBNAIL          5u
#define FVM_TILE               6u
#define FVM_THUMBSTRIP         7u
#define FVM_LAST               7u

/* ---- Toolbar button states (public/sdk/inc/commctrl.h) ---- */
#define TBSTATE_CHECKED        0x01u
#define TBSTATE_PRESSED        0x02u
#define TBSTATE_ENABLED        0x04u
#define TBSTATE_HIDDEN         0x08u
#define TBSTATE_INDETERMINATE  0x10u
#define TBSTATE_WRAP           0x20u
#define TBSTATE_ELLIPSES       0x40u
#define TBSTATE_MARKED         0x80u

/* ---- Command IDs (shlobj.h, shell/browseui/resource.h) ---- */
#define FCIDM_BROWSERFIRST      0xA000u
#define FCIDM_BROWSERLAST       0xBFFFu
#define FCIDM_BROWSER_EXPLORE   (FCIDM_BROWSERFIRST + 0x0120u)
#define FCIDM_NAVIGATEBACK      (FCIDM_BROWSER_EXPLORE + 0x0001u)
#define FCIDM_NAVIGATEFORWARD   (FCIDM_BROWSER_EXPLORE + 0x0002u)
#define FCIDM_BROWSER_VIEW      (FCIDM_BROWSERFIRST + 0x0200u)
#define FCIDM_VIEWTOOLBAR       (FCIDM_BROWSER_VIEW + 0x0001u)
#define FCIDM_VIEWSTATUSBAR     (FCIDM_BROWSER_VIEW + 0x0002u)
#define FCIDM_VIEWADDRESS       (FCIDM_BROWSER_VIEW + 0x0005u)
#define FCIDM_VIEWLINKS         (FCIDM_BROWSER_VIEW + 0x0006u)
#define FCIDM_VIEWTEXTLABELS    (FCIDM_BROWSER_VIEW + 0x0007u)
#define FCIDM_VIEWGOBUTTON      (FCIDM_BROWSER_VIEW + 0x000Bu)
#define FCIDM_VIEWLOCKTOOLBAR   (FCIDM_BROWSER_VIEW + 0x000Cu)
#define FCIDM_STOP              (FCIDM_BROWSER_VIEW + 0x001Au)
#define FCIDM_REFRESH           (FCIDM_BROWSER_VIEW + 0x0020u)
#define FCIDM_VIEWITBAR         (FCIDM_BROWSER_VIEW + 0x0022u)

#define BROWSEUI_NONE          0xFFFFFFFFu

/* ---- Static scratch buffer for freestanding host interop ---- */
#define BROWSEUI_SCRATCH_CAP   1024u
static uint8_t g_scratch[BROWSEUI_SCRATCH_CAP];

WASM_EXPORT uint32_t browseui_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t browseui_get_scratch_cap(void) {
    return BROWSEUI_SCRATCH_CAP;
}

/* ---- Local freestanding ASCII helpers ---- */
static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_ascii_alpha(uint8_t c) {
    uint8_t lc = ascii_lower(c);
    return (lc >= (uint8_t)'a' && lc <= (uint8_t)'z') ? 1u : 0u;
}

static uint32_t is_ascii_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_ascii_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t strncasecmp_ascii(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        uint8_t la = ascii_lower(a[i]);
        uint8_t lb = ascii_lower(b[i]);
        if (la != lb) {
            return (la < lb) ? 0xFFFFFFFFu : 1u;
        }
    }
    return 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    if (alen != blen) {
        return 0u;
    }
    return (strncasecmp_ascii(a, b, alen) == 0u) ? 1u : 0u;
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

/* =========================================================================
 * 1. AutoComplete options and prefix matcher
 *    Source: shell/browseui/acthread.cpp, autocomp.h, autocomp.cpp,
 *            public/sdk/inc/shldisp.idl
 * ========================================================================= */

typedef struct {
    uint32_t cch;
    const uint8_t *psz;
} SpecialPrefix;

/* Exact order from shell/browseui/acthread.cpp g_rgSpecialPrefix[] */
static const uint8_t g_pref_www[]      = "www.";
static const uint8_t g_pref_http_www[] = "http://www.";
static const uint8_t g_pref_http[]     = "http://";
static const uint8_t g_pref_https[]    = "https://";
static const uint8_t g_pref_file3[]    = "file:///";

static const SpecialPrefix g_rgSpecialPrefix[4] = {
    { 4u,  g_pref_www },
    { 11u, g_pref_http_www }, /* must precede "http://" */
    { 7u,  g_pref_http },
    { 8u,  g_pref_https }
};

WASM_EXPORT uint32_t browseui_aco_get_valid_mask(void) {
    return ACO_VALID_MASK;
}

WASM_EXPORT uint32_t browseui_aco_validate_options(uint32_t flags) {
    return ((flags & ~ACO_VALID_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_aco_normalize_options(uint32_t flags) {
    if ((flags & ACO_UNINITIALIZED) != 0u) {
        return ACO_NONE;
    }
    return flags & ACO_VALID_MASK;
}

WASM_EXPORT uint32_t browseui_aco_has_autosuggest(uint32_t flags) {
    return ((flags & ACO_AUTOSUGGEST) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_aco_has_autoappend(uint32_t flags) {
    return ((flags & ACO_AUTOAPPEND) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_aco_has_search(uint32_t flags) {
    return ((flags & ACO_SEARCH) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_aco_has_filter_prefixes(uint32_t flags) {
    return ((flags & ACO_FILTERPREFIXES) != 0u) ? 1u : 0u;
}

/* Matches CACThread::GetSpecialPrefixLen (acthread.cpp:602) */
WASM_EXPORT uint32_t browseui_aco_special_prefix_len(const uint8_t *s, uint32_t len) {
    uint32_t i;
    if (!s || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < 4u; i++) {
        uint32_t plen = g_rgSpecialPrefix[i].cch;
        if (len >= plen && strncasecmp_ascii(g_rgSpecialPrefix[i].psz, s, plen) == 0u) {
            return plen;
        }
    }
    return 0u;
}

/* Matches CACThread::MatchesSpecialPrefix (acthread.cpp:581) */
WASM_EXPORT uint32_t browseui_aco_matches_special_prefix(const uint8_t *s, uint32_t len) {
    uint32_t i;
    if (!s || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < 4u; i++) {
        if (len <= g_rgSpecialPrefix[i].cch &&
            strncasecmp_ascii(g_rgSpecialPrefix[i].psz, s, len) == 0u) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Case-insensitive ASCII prefix match matching CACThread logic in acthread.cpp.
 * Returns the byte offset inside candidate where query matched (0, 4, 7, 8, 11, 12),
 * or BROWSEUI_NONE (0xFFFFFFFF) if no match.
 */
WASM_EXPORT uint32_t browseui_aco_prefix_match(
    const uint8_t *cand,
    uint32_t cand_len,
    const uint8_t *query,
    uint32_t query_len,
    uint32_t options
) {
    uint32_t filter;
    uint32_t proto_len;

    if (!cand || !query || query_len == 0u) {
        return BROWSEUI_NONE;
    }

    filter = ((options & ACO_FILTERPREFIXES) != 0u &&
              browseui_aco_matches_special_prefix(query, query_len) != 0u) ? 1u : 0u;

    /* Direct prefix match */
    if (cand_len >= query_len && strncasecmp_ascii(cand, query, query_len) == 0u) {
        if (filter == 0u || browseui_aco_special_prefix_len(cand, cand_len) == 0u) {
            return 0u;
        }
    }

    /* Optional scheme and www. stripping (acthread.cpp:715-745) */
    if ((options & ACO_FILTERPREFIXES) != 0u) {
        proto_len = 0u;
        if (cand_len >= 7u && strncasecmp_ascii(cand, g_pref_http, 7u) == 0u) {
            proto_len = 7u;
        } else if (cand_len >= 8u && strncasecmp_ascii(cand, g_pref_https, 8u) == 0u) {
            proto_len = 8u;
        } else if (cand_len >= 8u && strncasecmp_ascii(cand, g_pref_file3, 8u) == 0u) {
            proto_len = 8u;
        }

        if (proto_len > 0u) {
            const uint8_t *after_proto = cand + proto_len;
            uint32_t rem = cand_len - proto_len;
            if (rem >= query_len && strncasecmp_ascii(after_proto, query, query_len) == 0u) {
                if (filter == 0u || browseui_aco_special_prefix_len(after_proto, rem) == 0u) {
                    return proto_len;
                }
            }
            if (rem >= 4u && strncasecmp_ascii(after_proto, g_pref_www, 4u) == 0u) {
                const uint8_t *after_www = after_proto + 4u;
                uint32_t rem2 = rem - 4u;
                if (rem2 >= query_len && strncasecmp_ascii(after_www, query, query_len) == 0u) {
                    return proto_len + 4u;
                }
            }
        } else if (cand_len >= 4u && strncasecmp_ascii(cand, g_pref_www, 4u) == 0u) {
            const uint8_t *after_www = cand + 4u;
            uint32_t rem = cand_len - 4u;
            if (rem >= query_len && strncasecmp_ascii(after_www, query, query_len) == 0u) {
                return 4u;
            }
        }
    }

    return BROWSEUI_NONE;
}

/* =========================================================================
 * 2. MRU (Most Recently Used) slot table
 *    Source: shell/browseui/mrulist.cpp (MRU_LIST_MAX_CONST = 25)
 * ========================================================================= */

static uint8_t  g_mru_buf[MRU_LIST_MAX_CONST][MRU_ENTRY_MAX_BYTES];
static uint32_t g_mru_len[MRU_LIST_MAX_CONST];
static uint32_t g_mru_count = 0u;
static uint32_t g_mru_max = MRU_LIST_MAX_CONST;

WASM_EXPORT void browseui_mru_clear(void) {
    uint32_t i;
    for (i = 0u; i < MRU_LIST_MAX_CONST; i++) {
        g_mru_len[i] = 0u;
        g_mru_buf[i][0] = 0u;
    }
    g_mru_count = 0u;
}

WASM_EXPORT uint32_t browseui_mru_set_max(uint32_t max_entries) {
    uint32_t clamped = max_entries;
    if (clamped < 1u) {
        clamped = 1u;
    }
    if (clamped > MRU_LIST_MAX_CONST) {
        clamped = MRU_LIST_MAX_CONST;
    }
    g_mru_max = clamped;
    if (g_mru_count > g_mru_max) {
        g_mru_count = g_mru_max;
    }
    return g_mru_max;
}

WASM_EXPORT uint32_t browseui_mru_get_max(void) {
    return g_mru_max;
}

WASM_EXPORT uint32_t browseui_mru_count(void) {
    return g_mru_count;
}

/* Matches CMRUList::_FindInMRU (case-insensitive) */
WASM_EXPORT uint32_t browseui_mru_find(const uint8_t *str, uint32_t len) {
    uint32_t i;
    uint32_t eff_len;
    if (!str || len == 0u) {
        return BROWSEUI_NONE;
    }
    eff_len = (len >= MRU_ENTRY_MAX_BYTES) ? (MRU_ENTRY_MAX_BYTES - 1u) : len;
    for (i = 0u; i < g_mru_count; i++) {
        if (str_eq_ci(g_mru_buf[i], g_mru_len[i], str, eff_len) != 0u) {
            return i;
        }
    }
    return BROWSEUI_NONE;
}

/* Push to front with case-insensitive dedup and eviction at g_mru_max */
WASM_EXPORT uint32_t browseui_mru_push(const uint8_t *str, uint32_t len) {
    uint32_t eff_len;
    uint32_t existing;
    uint32_t shift_top;
    uint32_t i;

    if (!str || len == 0u) {
        return g_mru_count;
    }
    eff_len = (len >= MRU_ENTRY_MAX_BYTES) ? (MRU_ENTRY_MAX_BYTES - 1u) : len;

    existing = browseui_mru_find(str, eff_len);
    if (existing == 0u) {
        /* Already at front; refresh bytes in case casing changed */
        copy_bytes(g_mru_buf[0], str, eff_len);
        g_mru_buf[0][eff_len] = 0u;
        g_mru_len[0] = eff_len;
        return g_mru_count;
    }

    if (existing != BROWSEUI_NONE) {
        shift_top = existing;
    } else if (g_mru_count < g_mru_max) {
        shift_top = g_mru_count;
        g_mru_count++;
    } else {
        shift_top = g_mru_max - 1u;
    }

    for (i = shift_top; i > 0u; i--) {
        uint32_t prev_len = g_mru_len[i - 1u];
        copy_bytes(g_mru_buf[i], g_mru_buf[i - 1u], prev_len);
        g_mru_buf[i][prev_len] = 0u;
        g_mru_len[i] = prev_len;
    }

    copy_bytes(g_mru_buf[0], str, eff_len);
    g_mru_buf[0][eff_len] = 0u;
    g_mru_len[0] = eff_len;
    return g_mru_count;
}

WASM_EXPORT uint32_t browseui_mru_get_len(uint32_t index) {
    if (index >= g_mru_count) {
        return BROWSEUI_NONE;
    }
    return g_mru_len[index];
}

WASM_EXPORT uint32_t browseui_mru_get(uint32_t index, uint8_t *out, uint32_t out_cap) {
    uint32_t len;
    if (index >= g_mru_count || !out || out_cap == 0u) {
        return 0u;
    }
    len = g_mru_len[index];
    if (len >= out_cap) {
        len = out_cap - 1u;
    }
    copy_bytes(out, g_mru_buf[index], len);
    out[len] = 0u;
    return len;
}

WASM_EXPORT uint32_t browseui_mru_delete(uint32_t index) {
    uint32_t i;
    if (index >= g_mru_count) {
        return 0u;
    }
    for (i = index; i + 1u < g_mru_count; i++) {
        uint32_t next_len = g_mru_len[i + 1u];
        copy_bytes(g_mru_buf[i], g_mru_buf[i + 1u], next_len);
        g_mru_buf[i][next_len] = 0u;
        g_mru_len[i] = next_len;
    }
    g_mru_count--;
    g_mru_len[g_mru_count] = 0u;
    g_mru_buf[g_mru_count][0] = 0u;
    return 1u;
}

/* =========================================================================
 * 3. Rebar / Internet Toolbar band layout state
 *    Source: shell/browseui/itbar.h, itbar.cpp, public/sdk/inc/commctrl.h
 * ========================================================================= */

typedef struct {
    uint32_t id;
    uint32_t style;
    uint32_t cx;
    uint32_t cx_min_child;
    uint32_t cy_min_child;
    uint32_t cy_integral;
    uint32_t cx_ideal;
    /* Computed layout output */
    uint32_t x;
    uint32_t y;
    uint32_t width;
    uint32_t height;
    uint32_t row;
    uint32_t chevron_visible;
} RebarBand;

static RebarBand g_bands[CBANDSMAX];
static uint32_t  g_band_count = 0u;
static uint32_t  g_row_count = 0u;

WASM_EXPORT void browseui_rebar_reset(void) {
    uint32_t i;
    for (i = 0u; i < CBANDSMAX; i++) {
        zero_bytes((uint8_t *)&g_bands[i], (uint32_t)sizeof(RebarBand));
    }
    g_band_count = 0u;
    g_row_count = 0u;
}

WASM_EXPORT uint32_t browseui_rebar_band_count(void) {
    return g_band_count;
}

WASM_EXPORT uint32_t browseui_rebar_find_band(uint32_t id) {
    uint32_t i;
    for (i = 0u; i < g_band_count; i++) {
        if (g_bands[i].id == id) {
            return i;
        }
    }
    return BROWSEUI_NONE;
}

WASM_EXPORT uint32_t browseui_rebar_add_band(
    uint32_t id,
    uint32_t style,
    uint32_t cx,
    uint32_t cx_min_child,
    uint32_t cy_min_child,
    uint32_t cy_integral,
    uint32_t cx_ideal
) {
    uint32_t idx;
    if (g_band_count >= CBANDSMAX) {
        return BROWSEUI_NONE;
    }
    idx = g_band_count++;
    zero_bytes((uint8_t *)&g_bands[idx], (uint32_t)sizeof(RebarBand));
    g_bands[idx].id = id;
    g_bands[idx].style = style;
    g_bands[idx].cx = cx;
    g_bands[idx].cx_min_child = cx_min_child;
    g_bands[idx].cy_min_child = cy_min_child;
    g_bands[idx].cy_integral = (cy_integral == 0u) ? 1u : cy_integral;
    g_bands[idx].cx_ideal = cx_ideal;
    return idx;
}

WASM_EXPORT uint32_t browseui_rebar_set_style(uint32_t index, uint32_t style) {
    if (index >= g_band_count) {
        return 0u;
    }
    g_bands[index].style = style;
    return 1u;
}

WASM_EXPORT uint32_t browseui_rebar_set_sizes(
    uint32_t index,
    uint32_t cx,
    uint32_t cx_min_child,
    uint32_t cy_min_child,
    uint32_t cy_integral,
    uint32_t cx_ideal
) {
    if (index >= g_band_count) {
        return 0u;
    }
    g_bands[index].cx = cx;
    g_bands[index].cx_min_child = cx_min_child;
    g_bands[index].cy_min_child = cy_min_child;
    g_bands[index].cy_integral = (cy_integral == 0u) ? 1u : cy_integral;
    g_bands[index].cx_ideal = cx_ideal;
    return 1u;
}

static uint32_t band_overhead_width(uint32_t style) {
    if ((style & RBBS_NOGRIPPER) != 0u) {
        return 0u;
    }
    return REBAR_GRIPPER_WIDTH;
}

static uint32_t band_min_height(const RebarBand *b) {
    uint32_t h = b->cy_min_child;
    if ((b->style & RBBS_CHILDEDGE) != 0u) {
        h += REBAR_EDGE_PAD_Y * 2u;
    }
    if (b->cy_integral > 1u && h > 0u) {
        uint32_t rem = h % b->cy_integral;
        if (rem != 0u) {
            h += (b->cy_integral - rem);
        }
    }
    return h;
}

/*
 * Computes row wrapping and geometry for all non-hidden bands.
 * Returns total rebar height in pixels.
 */
WASM_EXPORT uint32_t browseui_rebar_layout(uint32_t container_width, uint32_t row_gap) {
    uint32_t i;
    uint32_t cur_x = 0u;
    uint32_t cur_y = 0u;
    uint32_t cur_row = 0u;
    uint32_t row_height = 0u;
    uint32_t row_has_band = 0u;
    uint32_t row_first_idx = 0u;

    g_row_count = 0u;

    for (i = 0u; i < g_band_count; i++) {
        RebarBand *b = &g_bands[i];
        uint32_t overhead;
        uint32_t desired_w;
        uint32_t min_w;
        uint32_t child_w;
        uint32_t band_h;

        b->x = 0u;
        b->y = 0u;
        b->width = 0u;
        b->height = 0u;
        b->row = 0u;
        b->chevron_visible = 0u;

        if ((b->style & RBBS_HIDDEN) != 0u) {
            continue;
        }

        overhead = band_overhead_width(b->style);
        min_w = overhead + b->cx_min_child;
        if ((b->style & RBBS_FIXEDSIZE) != 0u) {
            desired_w = (b->cx > 0u) ? b->cx : min_w;
        } else {
            desired_w = (b->cx > min_w) ? b->cx : min_w;
        }

        /* Start new row on RBBS_BREAK or horizontal overflow */
        if (row_has_band != 0u) {
            uint32_t need_break = ((b->style & RBBS_BREAK) != 0u) ? 1u : 0u;
            uint32_t overflow = (container_width > 0u && cur_x + min_w > container_width) ? 1u : 0u;
            if (need_break != 0u || overflow != 0u) {
                /* Finalize heights for the row that just ended */
                uint32_t j;
                for (j = row_first_idx; j < i; j++) {
                    if ((g_bands[j].style & RBBS_HIDDEN) == 0u && g_bands[j].row == cur_row) {
                        g_bands[j].height = row_height;
                    }
                }
                cur_y += row_height + row_gap;
                cur_x = 0u;
                cur_row++;
                row_height = 0u;
                row_has_band = 0u;
            }
        }

        if (row_has_band == 0u) {
            row_first_idx = i;
        }

        /* Clamp band width to remaining container width when available */
        if (container_width > 0u && (b->style & RBBS_FIXEDSIZE) == 0u) {
            uint32_t avail = (container_width > cur_x) ? (container_width - cur_x) : 0u;
            if (desired_w > avail) {
                desired_w = (avail >= min_w) ? avail : min_w;
            }
        }

        child_w = (desired_w > overhead) ? (desired_w - overhead) : 0u;
        if ((b->style & RBBS_USECHEVRON) != 0u && b->cx_ideal > child_w) {
            b->chevron_visible = 1u;
            if (desired_w < min_w + REBAR_CHEVRON_WIDTH && container_width > cur_x + min_w) {
                /* Chevron flag remains active when child width is less than ideal */
                b->chevron_visible = 1u;
            }
        }

        band_h = band_min_height(b);
        b->x = cur_x;
        b->y = cur_y;
        b->width = desired_w;
        b->height = band_h;
        b->row = cur_row;

        cur_x += desired_w;
        if (band_h > row_height) {
            row_height = band_h;
        }
        row_has_band = 1u;
    }

    if (row_has_band != 0u) {
        uint32_t j;
        for (j = row_first_idx; j < g_band_count; j++) {
            if ((g_bands[j].style & RBBS_HIDDEN) == 0u && g_bands[j].row == cur_row) {
                g_bands[j].height = row_height;
            }
        }
        g_row_count = cur_row + 1u;
        return cur_y + row_height;
    }

    return 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_row_count(void) {
    return g_row_count;
}

/* Matches CInternetToolbar::_GetMinRowHeight (itbar.cpp:5471) */
WASM_EXPORT uint32_t browseui_rebar_get_min_row_height(void) {
    uint32_t i;
    uint32_t max_h = 0u;
    for (i = 0u; i < g_band_count; i++) {
        if ((g_bands[i].style & RBBS_BREAK) != 0u) {
            break;
        }
        if ((g_bands[i].style & RBBS_HIDDEN) == 0u) {
            if (g_bands[i].cy_min_child > max_h) {
                max_h = g_bands[i].cy_min_child;
            }
        }
    }
    return max_h;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_x(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].x : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_y(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].y : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_width(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].width : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_height(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].height : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_row(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].row : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_chevron(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].chevron_visible : 0u;
}

WASM_EXPORT uint32_t browseui_rebar_get_band_style(uint32_t index) {
    return (index < g_band_count) ? g_bands[index].style : 0u;
}

/* =========================================================================
 * 4. Address bar / ComboBoxEx navigation input classifier & normalizer
 *    Source: shell/browseui/shellurl.h, shellurl.cpp, addrband.cpp
 * ========================================================================= */

static void trim_span(const uint8_t *s, uint32_t len, uint32_t *out_start, uint32_t *out_len) {
    uint32_t start = 0u;
    uint32_t end = len;
    while (start < end && is_ascii_space(s[start]) != 0u) {
        start++;
    }
    while (end > start && is_ascii_space(s[end - 1u]) != 0u) {
        end--;
    }
    *out_start = start;
    *out_len = end - start;
}

static uint32_t is_scheme_char(uint8_t c) {
    return (is_ascii_alpha(c) != 0u || is_ascii_digit(c) != 0u ||
            c == (uint8_t)'+' || c == (uint8_t)'-' || c == (uint8_t)'.') ? 1u : 0u;
}

/* Returns length of URI scheme before ':', or 0 if not a URI scheme */
WASM_EXPORT uint32_t browseui_addr_scheme_len(const uint8_t *input, uint32_t len) {
    uint32_t start = 0u;
    uint32_t tlen = 0u;
    uint32_t i;
    const uint8_t *s;

    if (!input || len == 0u) {
        return 0u;
    }
    trim_span(input, len, &start, &tlen);
    if (tlen < 2u) {
        return 0u;
    }
    s = input + start;

    if (is_ascii_alpha(s[0]) == 0u) {
        return 0u;
    }
    /* Single drive letter like "C:" or "C:\" is a local path, not a URI scheme */
    if (s[1] == (uint8_t)':') {
        return 0u;
    }
    for (i = 1u; i < tlen; i++) {
        uint8_t c = s[i];
        if (c == (uint8_t)':') {
            return i;
        }
        if (is_scheme_char(c) == 0u) {
            return 0u;
        }
    }
    return 0u;
}

static uint32_t is_domain_like(const uint8_t *s, uint32_t len) {
    uint32_t i;
    uint32_t has_dot = 0u;
    uint32_t label_len = 0u;

    if (len < 3u) {
        return 0u;
    }
    if (s[0] == (uint8_t)'.' || s[0] == (uint8_t)'-') {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c == (uint8_t)'/' || c == (uint8_t)'?' || c == (uint8_t)'#') {
            break;
        }
        if (is_ascii_space(c) != 0u || c == (uint8_t)'\\') {
            return 0u;
        }
        if (c == (uint8_t)'.') {
            if (label_len == 0u) {
                return 0u;
            }
            has_dot = 1u;
            label_len = 0u;
        } else {
            label_len++;
        }
    }
    return (has_dot != 0u && label_len >= 2u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_addr_classify(const uint8_t *input, uint32_t len) {
    uint32_t start = 0u;
    uint32_t tlen = 0u;
    const uint8_t *s;

    if (!input || len == 0u) {
        return BROWSEUI_ADDR_EMPTY;
    }
    trim_span(input, len, &start, &tlen);
    if (tlen == 0u) {
        return BROWSEUI_ADDR_EMPTY;
    }
    s = input + start;

    /* UNC path: \\server or \\server\share */
    if (tlen >= 2u && s[0] == (uint8_t)'\\' && s[1] == (uint8_t)'\\') {
        if (tlen >= 3u && s[2] != (uint8_t)'\\') {
            return BROWSEUI_ADDR_UNC_PATH;
        }
        return BROWSEUI_ADDR_SEARCH;
    }

    /* Local DOS drive path: C: or C:\... or C:/... */
    if (tlen >= 2u && is_ascii_alpha(s[0]) != 0u && s[1] == (uint8_t)':') {
        if (tlen == 2u || s[2] == (uint8_t)'\\' || s[2] == (uint8_t)'/') {
            return BROWSEUI_ADDR_LOCAL_PATH;
        }
    }

    /* URI scheme: http://, https://, ftp://, file:///, about:, etc. */
    if (browseui_addr_scheme_len(s, tlen) > 0u) {
        return BROWSEUI_ADDR_URI_SCHEME;
    }

    /* Domain-like bare host: www.example.com, example.com/path */
    if (is_domain_like(s, tlen) != 0u) {
        return BROWSEUI_ADDR_DOMAIN_LIKE;
    }

    return BROWSEUI_ADDR_SEARCH;
}

/*
 * Normalizes address bar input:
 *   - trims leading/trailing ASCII whitespace
 *   - converts '/' to '\' for local/UNC paths
 *   - optionally strips redundant trailing slashes while keeping drive root
 *     ("C:\") when ADDR_NORM_KEEP_DRIVE_SLASH is set and preserving "scheme://".
 */
WASM_EXPORT uint32_t browseui_addr_normalize(
    const uint8_t *input,
    uint32_t len,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t flags
) {
    uint32_t start = 0u;
    uint32_t tlen = 0u;
    uint32_t kind;
    uint32_t copy_len;
    uint32_t i;
    const uint8_t *s;

    if (!input || !out || out_cap == 0u) {
        return 0u;
    }
    trim_span(input, len, &start, &tlen);
    if (tlen == 0u) {
        out[0] = 0u;
        return 0u;
    }
    s = input + start;
    kind = browseui_addr_classify(s, tlen);

    copy_len = (tlen >= out_cap) ? (out_cap - 1u) : tlen;
    for (i = 0u; i < copy_len; i++) {
        uint8_t c = s[i];
        if ((kind == BROWSEUI_ADDR_LOCAL_PATH || kind == BROWSEUI_ADDR_UNC_PATH) &&
            c == (uint8_t)'/') {
            c = (uint8_t)'\\';
        }
        out[i] = c;
    }

    if ((flags & ADDR_NORM_STRIP_TRAILING_SLASH) != 0u) {
        if (kind == BROWSEUI_ADDR_LOCAL_PATH) {
            uint32_t min_len = ((flags & ADDR_NORM_KEEP_DRIVE_SLASH) != 0u &&
                                copy_len >= 3u && out[1] == (uint8_t)':') ? 3u : 2u;
            while (copy_len > min_len && out[copy_len - 1u] == (uint8_t)'\\') {
                copy_len--;
            }
        } else if (kind == BROWSEUI_ADDR_UNC_PATH) {
            while (copy_len > 2u && out[copy_len - 1u] == (uint8_t)'\\') {
                copy_len--;
            }
        } else if (kind == BROWSEUI_ADDR_URI_SCHEME || kind == BROWSEUI_ADDR_DOMAIN_LIKE) {
            uint32_t slen = browseui_addr_scheme_len(out, copy_len);
            uint32_t min_len = (slen > 0u) ? (slen + 3u) : 1u;
            if (min_len > copy_len) {
                min_len = copy_len;
            }
            while (copy_len > min_len && out[copy_len - 1u] == (uint8_t)'/') {
                copy_len--;
            }
        }
    }

    out[copy_len] = 0u;
    return copy_len;
}

/* =========================================================================
 * 5. Shell Browser view mode and toolbar button command state helpers
 *    Source: public/sdk/inc/shobjidl.idl, commctrl.h,
 *            shell/browseui/resource.h
 * ========================================================================= */

WASM_EXPORT uint32_t browseui_fvm_is_valid(uint32_t mode) {
    return (mode >= FVM_FIRST && mode <= FVM_LAST) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_fvm_clamp(uint32_t mode) {
    if (mode < FVM_FIRST) {
        return FVM_ICON;
    }
    if (mode > FVM_LAST) {
        return FVM_LAST;
    }
    return mode;
}

WASM_EXPORT uint32_t browseui_fvm_next(uint32_t mode) {
    uint32_t cur = browseui_fvm_clamp(mode);
    if (cur >= FVM_LAST) {
        return FVM_FIRST;
    }
    return cur + 1u;
}

WASM_EXPORT uint32_t browseui_tb_state_set(uint32_t state, uint32_t mask, uint32_t enable) {
    if (enable != 0u) {
        return state | mask;
    }
    return state & ~mask;
}

WASM_EXPORT uint32_t browseui_tb_state_is_enabled(uint32_t state) {
    return ((state & TBSTATE_ENABLED) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_tb_state_is_checked(uint32_t state) {
    return ((state & TBSTATE_CHECKED) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_tb_state_is_hidden(uint32_t state) {
    return ((state & TBSTATE_HIDDEN) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_tb_state_is_interactive(uint32_t state) {
    if ((state & TBSTATE_ENABLED) == 0u) {
        return 0u;
    }
    if ((state & (TBSTATE_HIDDEN | TBSTATE_INDETERMINATE)) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t browseui_cmd_is_browser_range(uint32_t cmd_id) {
    return (cmd_id >= FCIDM_BROWSERFIRST && cmd_id <= FCIDM_BROWSERLAST) ? 1u : 0u;
}

WASM_EXPORT uint32_t browseui_cmd_is_view_command(uint32_t cmd_id) {
    return (cmd_id >= FCIDM_BROWSER_VIEW && cmd_id < (FCIDM_BROWSER_VIEW + 0x0100u)) ? 1u : 0u;
}

/*
 * Computes TBSTATE_* flags for core NT 5.1 browser toolbar commands.
 */
WASM_EXPORT uint32_t browseui_cmd_nav_button_state(
    uint32_t cmd_id,
    uint32_t can_back,
    uint32_t can_forward,
    uint32_t is_loading,
    uint32_t is_locked
) {
    switch (cmd_id) {
    case FCIDM_NAVIGATEBACK:
        return (can_back != 0u) ? TBSTATE_ENABLED : 0u;
    case FCIDM_NAVIGATEFORWARD:
        return (can_forward != 0u) ? TBSTATE_ENABLED : 0u;
    case FCIDM_STOP:
        return (is_loading != 0u) ? TBSTATE_ENABLED : 0u;
    case FCIDM_REFRESH:
        return TBSTATE_ENABLED;
    case FCIDM_VIEWLOCKTOOLBAR:
        return TBSTATE_ENABLED | ((is_locked != 0u) ? TBSTATE_CHECKED : 0u);
    case FCIDM_VIEWTOOLBAR:
    case FCIDM_VIEWSTATUSBAR:
    case FCIDM_VIEWADDRESS:
    case FCIDM_VIEWLINKS:
    case FCIDM_VIEWTEXTLABELS:
    case FCIDM_VIEWGOBUTTON:
    case FCIDM_VIEWITBAR:
        return TBSTATE_ENABLED;
    default:
        return 0u;
    }
}
