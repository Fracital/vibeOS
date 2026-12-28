/*
 * NT 5.1 (Windows XP SP1) winver.exe and ShellAbout core logic ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/osshell/winver/winverp.h:  IDS_APPTITLE (101), IDS_EVALUATION (102)
 *   - shell/osshell/winver/res.rc:     "Windows", "Evaluation copy. Expires "
 *   - shell/osshell/winver/winver.c:   FileTimeToDateTimeString, ModuleEntry
 *   - shell/shell32/ids.h:             DLG_ABOUT, IDS_VERSIONMSG, IDS_DEBUG,
 *                                      IDS_LDK, IDB_ABOUT*, IDD_*
 *   - shell/shell32/shell32.rc:        DLG_ABOUT geometry (20, 20, 275, 198),
 *                                      caption and string templates
 *   - shell/shell32/about.c:           BytesToK, STRING_SEPARATOR ('#'),
 *                                      _InitAboutDlg version/BuildLab/CSD/Debug
 *                                      and OEMID/ProductID visibility logic,
 *                                      AboutDlgProc banner and band scaling
 *   - public/sdk/inc/ntverp.h:         5.1.2600.1106 version constants
 *   - public/sdk/inc/common.ver:       VER_LEGALCOPYRIGHT_YEARS ("1981-2001")
 *
 * Freestanding C module with zero host imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- shell/osshell/winver/winverp.h ---- */

#define IDS_APPTITLE    101u
#define IDS_EVALUATION  102u

/* ---- shell/shell32/ids.h ---- */

#define IDB_ABOUT16           130u
#define IDB_ABOUT256          131u
#define IDB_ABOUTBAND16       137u
#define IDB_ABOUTBAND256      138u
#define IDB_ABOUTPERSONAL16   146u
#define IDB_ABOUTPERSONAL256  147u
#define IDB_ABOUTEMBEDDED16   148u
#define IDB_ABOUTEMBEDDED256  149u

/* Symbolic IDs for XP SP1 winbrand.dll resources (header not in tree) */
#define IDB_ABOUTTABLETPC16_WINBRAND     0x00010001u
#define IDB_ABOUTTABLETPC256_WINBRAND    0x00010002u
#define IDB_ABOUTMEDIACENTER16_WINBRAND  0x00010003u
#define IDB_ABOUTMEDIACENTER256_WINBRAND 0x00010004u

#define IDS_VERSIONMSG  60u
#define IDS_DEBUG       61u
#define IDS_LDK         62u

#define IDD_ICON             0x3009u
#define IDD_LINE_1           0x3327u
#define IDD_APPNAME          0x3500u
#define IDD_CONVTITLE        0x3502u
#define IDD_CONVENTIONAL     0x3503u
#define IDD_USERNAME         0x3507u
#define IDD_COMPANYNAME      0x3508u
#define IDD_SERIALNUM        0x3509u
#define IDD_COPYRIGHTSTRING  0x350au
#define IDD_VERSION          0x350bu
#define IDD_OTHERSTUFF       0x350du
#define IDD_PRODUCTID        0x3510u
#define IDD_OEMID            0x3511u
#define IDD_EULA             0x3512u
#define DLG_ABOUT            0x3810u

/* ---- public/sdk/inc/ntverp.h and common.ver ---- */

#define VER_PRODUCTMAJORVERSION   5u
#define VER_PRODUCTMINORVERSION   1u
#define VER_PRODUCTBUILD          2600u
#define VER_PRODUCTBUILD_QFE      1106u
#define VER_PRODUCTVERSION_W      0x0501u
#define VER_PRODUCTVERSION_DW     (0x05010000u | VER_PRODUCTBUILD)
#define VER_LEGALCOPYRIGHT_YEARS  "1981-2001"

/* ---- shell/shell32/about.c constants ---- */

#define STRING_SEPARATOR  '#'
#define MAX_REG_VALUE     256u
#define ABOUT_BANNER_W    413
#define ABOUT_BANNER_H    72
#define ABOUT_BAND_H      5

/* OS edition bitmask for winver_select_banner */
#define OS_FLAG_PERSONAL     0x01u
#define OS_FLAG_EMBEDDED     0x02u
#define OS_FLAG_TABLETPC     0x04u
#define OS_FLAG_MEDIACENTER  0x08u
#define OS_FLAG_HAS_WINBRAND 0x10u

/* Control visibility bitmask matching _InitAboutDlg */
#define CTRL_SHOW_ICON       0x01u
#define CTRL_SHOW_PRODUCTID  0x02u
#define CTRL_SHOW_SERIALNUM  0x04u
#define CTRL_SHOW_OEMID      0x08u

/* DLG_ABOUT geometry in dialog units (shell32.rc:2030) */
#define DLG_ABOUT_X   20
#define DLG_ABOUT_Y   20
#define DLG_ABOUT_CX  275
#define DLG_ABOUT_CY  198

/* Static resource strings from res.rc and shell32.rc */
static const char g_str_apptitle[]   = "Windows";
static const char g_str_evaluation[] = "Evaluation copy. Expires ";
static const char g_str_debug[]      = "(Debug)";
static const char g_str_years[]      = VER_LEGALCOPYRIGHT_YEARS;
static const char g_str_eula_path[]  = "%windir%\\system32\\eula.txt";

/* Reusable freestanding scratch buffer for JS <-> WASM string calls */
#define SCRATCH_SIZE 4096u
static uint8_t g_scratch[SCRATCH_SIZE];

/* Output state populated by winver_module_entry / winver_init_about */
typedef struct {
    char window_title[128];
    char app_name[128];
    char version_line[200];
    char copyright_line[128];
    char other_stuff[192];
    char username[128];
    char company[128];
    char product_id[128];
    char oem_id[128];
    char memory_kb_text[64];
    char expiration_text[128];
    uint64_t total_phys_bytes;
    uint64_t total_phys_kb;
    uint32_t major;
    uint32_t minor;
    uint32_t build;
    uint32_t qfe;
    uint32_t is_debug;
    uint32_t is_evaluation;
    uint32_t ctrl_visibility;
    uint32_t banner_id;
    uint32_t band_id;
    uint32_t used_winbrand;
    int32_t  banner_cx;
    int32_t  banner_cy;
    int32_t  band_cy;
} WINVER_STATE;

static WINVER_STATE g_state;

/* ---- Freestanding string helpers ---- */

static uint32_t wv_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void wv_zero(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    for (uint32_t i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static uint32_t wv_strcopy(char *dst, uint32_t dst_cap, const char *src) {
    uint32_t i = 0;
    if (!dst || dst_cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (src[i] != '\0' && i + 1u < dst_cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static uint32_t wv_strappend(char *dst, uint32_t dst_cap, const char *src) {
    uint32_t len = wv_strlen(dst);
    if (!src || len >= dst_cap) {
        return len;
    }
    uint32_t i = 0;
    while (src[i] != '\0' && len + 1u < dst_cap) {
        dst[len++] = src[i++];
    }
    dst[len] = '\0';
    return len;
}

static uint32_t wv_append_u32(char *dst, uint32_t dst_cap, uint32_t val) {
    char tmp[16];
    uint32_t pos = 0;
    if (val == 0) {
        tmp[pos++] = '0';
    } else {
        while (val > 0 && pos < 15u) {
            tmp[pos++] = (char)('0' + (val % 10u));
            val /= 10u;
        }
    }
    uint32_t len = wv_strlen(dst);
    while (pos > 0 && len + 1u < dst_cap) {
        dst[len++] = tmp[--pos];
    }
    if (dst_cap > 0) {
        dst[len] = '\0';
    }
    return len;
}

static uint32_t wv_append_u32_pad(char *dst, uint32_t dst_cap, uint32_t val, uint32_t width) {
    char tmp[16];
    uint32_t pos = 0;
    if (val == 0) {
        tmp[pos++] = '0';
    } else {
        while (val > 0 && pos < 15u) {
            tmp[pos++] = (char)('0' + (val % 10u));
            val /= 10u;
        }
    }
    uint32_t len = wv_strlen(dst);
    while (pos < width && len + 1u < dst_cap) {
        dst[len++] = '0';
        width--;
    }
    while (pos > 0 && len + 1u < dst_cap) {
        dst[len++] = tmp[--pos];
    }
    if (dst_cap > 0) {
        dst[len] = '\0';
    }
    return len;
}

/* ---- Arithmetic matching Windows MulDiv ---- */

static int32_t wv_muldiv(int32_t num, int32_t mul, int32_t div) {
    if (div == 0) {
        return -1;
    }
    int64_t prod = (int64_t)num * (int64_t)mul;
    int64_t neg = (prod < 0) ^ (div < 0);
    uint64_t ap = prod < 0 ? (uint64_t)(-prod) : (uint64_t)prod;
    uint64_t ad = div < 0 ? (uint64_t)(-(int64_t)div) : (uint64_t)div;
    uint64_t q = (ap + (ad / 2u)) / ad;
    return neg ? -(int32_t)q : (int32_t)q;
}

/* ---- FILETIME (100-ns ticks since 1601-01-01) to civil date/time ---- */

static int32_t wv_is_leap_year(int32_t year) {
    if ((year % 4) != 0) {
        return 0;
    }
    if ((year % 100) != 0) {
        return 1;
    }
    return (year % 400) == 0 ? 1 : 0;
}

static uint32_t wv_days_in_month(int32_t year, uint32_t month) {
    static const uint8_t days[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (month == 2u && wv_is_leap_year(year)) {
        return 29u;
    }
    if (month >= 1u && month <= 12u) {
        return (uint32_t)days[month - 1u];
    }
    return 0u;
}

typedef struct {
    uint16_t year;
    uint16_t month;
    uint16_t day;
    uint16_t hour;
    uint16_t minute;
    uint16_t second;
} WV_SYSTEMTIME;

/* Exact conversion from 1601-01-01 00:00:00 UTC FILETIME with tz offset (minutes) */
static void wv_filetime_to_systemtime(
    uint64_t filetime_100ns,
    int32_t tz_offset_minutes,
    WV_SYSTEMTIME *out
) {
    int64_t total_sec = (int64_t)(filetime_100ns / 10000000ULL) + ((int64_t)tz_offset_minutes * 60LL);
    if (total_sec < 0) {
        total_sec = 0;
    }

    uint64_t days = (uint64_t)(total_sec / 86400LL);
    uint64_t sod = (uint64_t)(total_sec % 86400LL);

    int32_t year = 1601;
    while (1) {
        uint64_t ydays = wv_is_leap_year(year) ? 366ULL : 365ULL;
        if (days < ydays) {
            break;
        }
        days -= ydays;
        year++;
    }

    uint32_t month = 1u;
    while (month <= 12u) {
        uint64_t mdays = (uint64_t)wv_days_in_month(year, month);
        if (days < mdays) {
            break;
        }
        days -= mdays;
        month++;
    }

    out->year = (uint16_t)year;
    out->month = (uint16_t)month;
    out->day = (uint16_t)(days + 1ULL);
    out->hour = (uint16_t)(sod / 3600ULL);
    out->minute = (uint16_t)((sod % 3600ULL) / 60ULL);
    out->second = (uint16_t)(sod % 60ULL);
}

/* ---- Exported API ---- */

WASM_EXPORT uint8_t *winver_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t winver_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT const WINVER_STATE *winver_state_ptr(void) {
    return &g_state;
}

WASM_EXPORT void winver_reset(void) {
    wv_zero(&g_state, (uint32_t)sizeof(g_state));
    g_state.major = VER_PRODUCTMAJORVERSION;
    g_state.minor = VER_PRODUCTMINORVERSION;
    g_state.build = VER_PRODUCTBUILD;
    g_state.qfe = VER_PRODUCTBUILD_QFE;
}

/* Compile-time NT 5.1 SP1 version getters */
WASM_EXPORT uint32_t winver_get_major(void) { return VER_PRODUCTMAJORVERSION; }
WASM_EXPORT uint32_t winver_get_minor(void) { return VER_PRODUCTMINORVERSION; }
WASM_EXPORT uint32_t winver_get_build(void) { return VER_PRODUCTBUILD; }
WASM_EXPORT uint32_t winver_get_qfe(void)   { return VER_PRODUCTBUILD_QFE; }
WASM_EXPORT uint32_t winver_get_version_word(void)  { return VER_PRODUCTVERSION_W; }
WASM_EXPORT uint32_t winver_get_version_dword(void) { return VER_PRODUCTVERSION_DW; }

/* Resource ID getters from winverp.h and shell32/ids.h */
WASM_EXPORT uint32_t winver_get_dlg_about_id(void) { return DLG_ABOUT; }
WASM_EXPORT uint32_t winver_get_string_id(uint32_t index) {
    switch (index) {
        case 0: return IDS_APPTITLE;
        case 1: return IDS_EVALUATION;
        case 2: return IDS_VERSIONMSG;
        case 3: return IDS_DEBUG;
        case 4: return IDS_LDK;
        default: return 0u;
    }
}
WASM_EXPORT uint32_t winver_get_dialog_metric(uint32_t index) {
    switch (index) {
        case 0: return (uint32_t)DLG_ABOUT_X;
        case 1: return (uint32_t)DLG_ABOUT_Y;
        case 2: return (uint32_t)DLG_ABOUT_CX;
        case 3: return (uint32_t)DLG_ABOUT_CY;
        case 4: return (uint32_t)ABOUT_BANNER_W;
        case 5: return (uint32_t)ABOUT_BANNER_H;
        case 6: return (uint32_t)ABOUT_BAND_H;
        default: return 0u;
    }
}
WASM_EXPORT uint32_t winver_get_control_id(uint32_t index) {
    switch (index) {
        case 0:  return IDD_ICON;
        case 1:  return IDD_APPNAME;
        case 2:  return IDD_VERSION;
        case 3:  return IDD_COPYRIGHTSTRING;
        case 4:  return IDD_OTHERSTUFF;
        case 5:  return IDD_EULA;
        case 6:  return IDD_USERNAME;
        case 7:  return IDD_COMPANYNAME;
        case 8:  return IDD_LINE_1;
        case 9:  return IDD_CONVTITLE;
        case 10: return IDD_CONVENTIONAL;
        case 11: return IDD_PRODUCTID;
        case 12: return IDD_SERIALNUM;
        case 13: return IDD_OEMID;
        default: return 0u;
    }
}

WASM_EXPORT const char *winver_get_eula_path(void) {
    return g_str_eula_path;
}

/* shell/shell32/about.c BytesToK macro: round up to nearest KB */
WASM_EXPORT uint64_t winver_bytes_to_k(uint64_t bytes) {
    return (bytes + 512ULL) / 1024ULL;
}

/* AddCommas64 used in _InitAboutDlg for IDD_CONVENTIONAL */
WASM_EXPORT uint32_t winver_add_commas64(uint64_t value, char *out, uint32_t out_cap) {
    char rev[32];
    uint32_t digits = 0;
    uint32_t pos = 0;

    if (!out || out_cap == 0) {
        return 0;
    }

    if (value == 0) {
        if (out_cap >= 2u) {
            out[0] = '0';
            out[1] = '\0';
            return 1u;
        }
        out[0] = '\0';
        return 0u;
    }

    while (value > 0 && pos < 31u) {
        if (digits > 0 && (digits % 3u) == 0u) {
            rev[pos++] = ',';
        }
        rev[pos++] = (char)('0' + (value % 10ULL));
        value /= 10ULL;
        digits++;
    }

    uint32_t out_len = 0;
    while (pos > 0 && out_len + 1u < out_cap) {
        out[out_len++] = rev[--pos];
    }
    out[out_len] = '\0';
    return out_len;
}

/* Format physical memory line matching IDS_LDK ("%s KB") */
WASM_EXPORT uint32_t winver_format_memory_kb(uint64_t total_phys_bytes, char *out, uint32_t out_cap) {
    uint64_t kb = winver_bytes_to_k(total_phys_bytes);
    uint32_t n = winver_add_commas64(kb, out, out_cap);
    if (n > 0) {
        n = wv_strappend(out, out_cap, " KB");
    }
    return n;
}

/*
 * FileTimeToDateTimeString from shell/osshell/winver/winver.c
 * Formats as "M/D/YYYY H:MM" (DATE_SHORTDATE + ' ' + TIME_NOSECONDS).
 */
WASM_EXPORT uint32_t winver_filetime_to_datetime(
    uint64_t filetime_100ns,
    int32_t tz_offset_minutes,
    char *out,
    uint32_t out_cap
) {
    WV_SYSTEMTIME st;
    if (!out || out_cap == 0) {
        return 0;
    }
    out[0] = '\0';
    wv_filetime_to_systemtime(filetime_100ns, tz_offset_minutes, &st);

    wv_append_u32(out, out_cap, (uint32_t)st.month);
    wv_strappend(out, out_cap, "/");
    wv_append_u32(out, out_cap, (uint32_t)st.day);
    wv_strappend(out, out_cap, "/");
    wv_append_u32(out, out_cap, (uint32_t)st.year);
    wv_strappend(out, out_cap, " ");
    wv_append_u32(out, out_cap, (uint32_t)st.hour);
    wv_strappend(out, out_cap, ":");
    return wv_append_u32_pad(out, out_cap, (uint32_t)st.minute, 2u);
}

/*
 * STRING_SEPARATOR ('#') title splitter from shell/shell32/about.c.
 * If sz_app contains '#', text before '#' becomes window title verbatim,
 * and text after '#' becomes app name in "Microsoft %s".
 * Otherwise window title is "About %s" and app name is sz_app.
 */
WASM_EXPORT uint32_t winver_split_app_title(
    const char *sz_app,
    char *out_window_title,
    uint32_t title_cap,
    char *out_app_name,
    uint32_t app_cap
) {
    const char *src = sz_app ? sz_app : "";
    uint32_t sep = 0;
    int32_t found = 0;

    while (src[sep] != '\0') {
        if (src[sep] == STRING_SEPARATOR) {
            found = 1;
            break;
        }
        sep++;
    }

    if (found) {
        uint32_t i = 0;
        if (out_window_title && title_cap > 0) {
            while (i < sep && i + 1u < title_cap) {
                out_window_title[i] = src[i];
                i++;
            }
            out_window_title[i] = '\0';
        }
        wv_strcopy(out_app_name, app_cap, src + sep + 1u);
        return 1u;
    }

    if (out_window_title && title_cap > 0) {
        wv_strcopy(out_window_title, title_cap, "About ");
        wv_strappend(out_window_title, title_cap, src);
    }
    wv_strcopy(out_app_name, app_cap, src);
    return 0u;
}

/*
 * Format version string matching _InitAboutDlg in shell/shell32/about.c:
 *   "Version %d.%d (Build %d%s)%s"
 * When build_lab is non-empty and length >= 4, strips the first 4 chars
 * (the duplicated build number prefix) just like about.c:262.
 * If csd_version is non-empty, appends ": <csd_version>" (prefixed with
 * a space when build_lab was also present).
 * If is_debug != 0, appends " (Debug)".
 */
WASM_EXPORT uint32_t winver_format_version_line(
    uint32_t major,
    uint32_t minor,
    uint32_t build,
    const char *csd_version,
    const char *build_lab,
    uint32_t is_debug,
    char *out,
    uint32_t out_cap
) {
    char csd_part[96];
    char mid_part[128];

    if (!out || out_cap == 0) {
        return 0;
    }
    out[0] = '\0';
    csd_part[0] = '\0';
    mid_part[0] = '\0';

    if (csd_version && csd_version[0] != '\0') {
        wv_strcopy(csd_part, sizeof(csd_part), ": ");
        wv_strappend(csd_part, sizeof(csd_part), csd_version);
    }

    if (build_lab && build_lab[0] != '\0') {
        uint32_t bl_len = wv_strlen(build_lab);
        const char *bl_tail = (bl_len >= 4u) ? (build_lab + 4u) : build_lab;
        wv_strcopy(mid_part, sizeof(mid_part), bl_tail);
        if (csd_part[0] != '\0') {
            wv_strappend(mid_part, sizeof(mid_part), " ");
            wv_strappend(mid_part, sizeof(mid_part), csd_part);
        }
    } else if (csd_part[0] != '\0') {
        wv_strcopy(mid_part, sizeof(mid_part), csd_part);
    }

    wv_strcopy(out, out_cap, "Version ");
    wv_append_u32(out, out_cap, major);
    wv_strappend(out, out_cap, ".");
    wv_append_u32(out, out_cap, minor);
    wv_strappend(out, out_cap, " (Build ");
    wv_append_u32(out, out_cap, build);
    wv_strappend(out, out_cap, mid_part);
    wv_strappend(out, out_cap, ")");
    if (is_debug) {
        wv_strappend(out, out_cap, " ");
        wv_strappend(out, out_cap, g_str_debug);
    }
    return wv_strlen(out);
}

/*
 * Banner and blue-band bitmap selection matching AboutDlgProc WM_PAINT
 * in shell/shell32/about.c.
 */
WASM_EXPORT uint32_t winver_select_banner_id(uint32_t color_bpp, uint32_t os_flags) {
    uint32_t f_deep = (color_bpp > 8u) ? 1u : 0u;
    uint32_t has_winbrand = (os_flags & OS_FLAG_HAS_WINBRAND) ? 1u : 0u;

    if (os_flags & OS_FLAG_PERSONAL) {
        return f_deep ? IDB_ABOUTPERSONAL256 : IDB_ABOUTPERSONAL16;
    }
    if (os_flags & OS_FLAG_EMBEDDED) {
        return f_deep ? IDB_ABOUTEMBEDDED256 : IDB_ABOUTEMBEDDED16;
    }
    if (os_flags & OS_FLAG_TABLETPC) {
        if (has_winbrand) {
            return f_deep ? IDB_ABOUTTABLETPC256_WINBRAND : IDB_ABOUTTABLETPC16_WINBRAND;
        }
        return f_deep ? IDB_ABOUT256 : IDB_ABOUT16;
    }
    if (os_flags & OS_FLAG_MEDIACENTER) {
        if (has_winbrand) {
            return f_deep ? IDB_ABOUTMEDIACENTER256_WINBRAND : IDB_ABOUTMEDIACENTER16_WINBRAND;
        }
        return f_deep ? IDB_ABOUT256 : IDB_ABOUT16;
    }
    return f_deep ? IDB_ABOUT256 : IDB_ABOUT16;
}

WASM_EXPORT uint32_t winver_select_band_id(uint32_t color_bpp) {
    return (color_bpp > 8u) ? IDB_ABOUTBAND256 : IDB_ABOUTBAND16;
}

WASM_EXPORT int32_t winver_calc_banner_height(int32_t dlg_cx) {
    return wv_muldiv(ABOUT_BANNER_H, dlg_cx, ABOUT_BANNER_W);
}

WASM_EXPORT int32_t winver_calc_band_height(int32_t dlg_cx) {
    return wv_muldiv(ABOUT_BAND_H, dlg_cx, ABOUT_BANNER_W);
}

/*
 * Full _InitAboutDlg + ModuleEntry execution path.
 * Populates g_state directly from the caller's real NT version, registry
 * strings, memory size, expiration FILETIME, display color depth, and OS flags.
 */
WASM_EXPORT uint32_t winver_module_entry(
    uint64_t expiration_filetime_100ns,
    int32_t  tz_offset_minutes,
    uint64_t total_phys_bytes,
    uint32_t major,
    uint32_t minor,
    uint32_t build,
    uint32_t is_debug,
    uint32_t color_bpp,
    uint32_t os_flags,
    int32_t  dlg_cx,
    const char *csd_version,
    const char *build_lab,
    const char *username,
    const char *company,
    const char *oem_id,
    const char *product_id
) {
    winver_reset();

    g_state.major = major;
    g_state.minor = minor;
    g_state.build = build;
    g_state.qfe = VER_PRODUCTBUILD_QFE;
    g_state.is_debug = is_debug ? 1u : 0u;
    g_state.total_phys_bytes = total_phys_bytes;
    g_state.total_phys_kb = winver_bytes_to_k(total_phys_bytes);

    winver_split_app_title(
        g_str_apptitle,
        g_state.window_title,
        (uint32_t)sizeof(g_state.window_title),
        g_state.app_name,
        (uint32_t)sizeof(g_state.app_name)
    );

    if (expiration_filetime_100ns != 0ULL) {
        g_state.is_evaluation = 1u;
        winver_filetime_to_datetime(
            expiration_filetime_100ns,
            tz_offset_minutes,
            g_state.expiration_text,
            (uint32_t)sizeof(g_state.expiration_text)
        );
        wv_strcopy(g_state.other_stuff, (uint32_t)sizeof(g_state.other_stuff), g_str_evaluation);
        wv_strappend(g_state.other_stuff, (uint32_t)sizeof(g_state.other_stuff), g_state.expiration_text);
    }

    wv_strcopy(g_state.copyright_line, (uint32_t)sizeof(g_state.copyright_line), "Copyright (C) ");
    wv_strappend(g_state.copyright_line, (uint32_t)sizeof(g_state.copyright_line), g_str_years);
    wv_strappend(g_state.copyright_line, (uint32_t)sizeof(g_state.copyright_line), " Microsoft Corporation");

    winver_format_memory_kb(
        total_phys_bytes,
        g_state.memory_kb_text,
        (uint32_t)sizeof(g_state.memory_kb_text)
    );

    winver_format_version_line(
        major,
        minor,
        build,
        csd_version,
        build_lab,
        is_debug,
        g_state.version_line,
        (uint32_t)sizeof(g_state.version_line)
    );

    wv_strcopy(g_state.username, (uint32_t)sizeof(g_state.username), username);
    wv_strcopy(g_state.company, (uint32_t)sizeof(g_state.company), company);

    /* OEMID vs ProductID visibility matching _InitAboutDlg */
    g_state.ctrl_visibility = 0u;
    if (oem_id && oem_id[0] != '\0') {
        wv_strcopy(g_state.oem_id, (uint32_t)sizeof(g_state.oem_id), oem_id);
        g_state.ctrl_visibility |= CTRL_SHOW_OEMID;
    } else if (product_id && product_id[0] != '\0') {
        wv_strcopy(g_state.product_id, (uint32_t)sizeof(g_state.product_id), product_id);
        g_state.ctrl_visibility |= (CTRL_SHOW_PRODUCTID | CTRL_SHOW_SERIALNUM);
    }

    g_state.banner_id = winver_select_banner_id(color_bpp, os_flags);
    g_state.band_id = winver_select_band_id(color_bpp);
    g_state.used_winbrand =
        ((os_flags & (OS_FLAG_TABLETPC | OS_FLAG_MEDIACENTER)) &&
         (os_flags & OS_FLAG_HAS_WINBRAND)) ? 1u : 0u;

    g_state.banner_cx = wv_muldiv(ABOUT_BANNER_W, dlg_cx, ABOUT_BANNER_W);
    g_state.banner_cy = winver_calc_banner_height(dlg_cx);
    g_state.band_cy = winver_calc_band_height(dlg_cx);

    return 0u;
}
