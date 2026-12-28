/*
 * NT 5.1 (Windows XP SP1) Add/Remove Programs Control Panel (appwiz.cpl)
 * core uninstall entry, ARP metadata, install-size/date, command-line,
 * app list, and version helpers ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/cpls/appwzdui/instapp.cpp:
 *       APPACTION_STANDARD, CInstalledApp constructors,
 *       _QueryActionBlockInfo (NoRemove/NoModify/NoRepair),
 *       ModifyPath override of APPACTION_MODIFYREMOVE,
 *       EstimatedSize (in KB)
 *   - shell/cpls/appwzdui/instapp.h:
 *       CIA_LM, CIA_CU, CIA_NATIVE, CIA_ALT,
 *       IA_LEGACY, IA_DARWIN, IA_SMS
 *   - shell/cpls/appwzdui/instenum.cpp:
 *       REGSTR_VAL_UNINSTALLER_WINDOWSINSTALLER ("WindowsInstaller"),
 *       REGSTR_VAL_UNINSTALLER_SYSTEMCOMPONENT ("SystemComponent"),
 *       CEnumInstalledApps::_GetNextLegacyAppFromRegistry filter logic
 *   - shell/cpls/appwzdui/arp.cpp:
 *       IsValidFrequency, frequency tiers (<=2 rarely, <=10 occasionally,
 *       >10 frequently), CompareElementDataName, CompareElementDataSize,
 *       CompareElementDataFreq, CompareElementDataLast
 *   - shell/cpls/appwzdui/slowfind.cpp:
 *       CProgFilesAppFinder::EnterFolder directory skip rules
 *   - shell/cpls/appwzdui/findapp.h:
 *       MATCH_LEVEL_NOMATCH..MATCH_LEVEL_HIGH
 *   - shell/cpls/appwzdui/util.cpp:
 *       IsSlowAppInfoChanged comparison rules
 *   - shell/published/inc/shappmgr.idl:
 *       APPACTION_* flags, AIM_* flags
 *
 * Freestanding constraints:
 *   - No libc imports (no memcpy, memset, __multi3, or host imports).
 *   - Static buffers only (no large stack frames).
 *   - Exported scalar params use uint8_t/uint32_t only.
 *   - Plain ASCII only.
 */

#include <stdint.h>
#include <stddef.h>

#define APPWIZ_EXPORT __attribute__((visibility("default")))

/* APPACTIONFLAGS from shell/published/inc/shappmgr.idl */
#define APPACTION_INSTALL      0x00000001u
#define APPACTION_UNINSTALL    0x00000002u
#define APPACTION_MODIFY       0x00000004u
#define APPACTION_REPAIR       0x00000008u
#define APPACTION_UPGRADE      0x00000010u
#define APPACTION_CANGETSIZE   0x00000020u
#define APPACTION_MODIFYREMOVE 0x00000080u
#define APPACTION_ADDLATER     0x00000100u
#define APPACTION_UNSCHEDULE   0x00000200u
#define APPACTION_STANDARD     (APPACTION_UNINSTALL | APPACTION_MODIFY | APPACTION_REPAIR)

/* APPINFODATAFLAGS from shell/published/inc/shappmgr.idl */
#define AIM_DISPLAYNAME       0x00000001u
#define AIM_VERSION           0x00000002u
#define AIM_PUBLISHER         0x00000004u
#define AIM_PRODUCTID         0x00000008u
#define AIM_REGISTEREDOWNER   0x00000010u
#define AIM_REGISTEREDCOMPANY 0x00000020u
#define AIM_LANGUAGE          0x00000040u
#define AIM_SUPPORTURL        0x00000080u
#define AIM_SUPPORTTELEPHONE  0x00000100u
#define AIM_HELPLINK          0x00000200u
#define AIM_INSTALLLOCATION   0x00000400u
#define AIM_INSTALLSOURCE     0x00000800u
#define AIM_INSTALLDATE       0x00001000u
#define AIM_CONTACT           0x00004000u
#define AIM_COMMENTS          0x00008000u
#define AIM_IMAGE             0x00020000u
#define AIM_READMEURL         0x00040000u
#define AIM_UPDATEINFOURL     0x00080000u

/* CIA_* registry scope flags from shell/cpls/appwzdui/instapp.h */
#define CIA_LM     0x0000u
#define CIA_CU     0x0001u
#define CIA_NATIVE 0x0000u
#define CIA_ALT    0x0002u

/* IA_* install source flags from shell/cpls/appwzdui/instapp.h */
#define IA_LEGACY 1u
#define IA_DARWIN 2u
#define IA_SMS    4u

/* MATCH_LEVEL_* from shell/cpls/appwzdui/findapp.h */
#define MATCH_LEVEL_NOMATCH 0u
#define MATCH_LEVEL_LOW     1u
#define MATCH_LEVEL_NORMAL  2u
#define MATCH_LEVEL_HIGH    3u

/* Normalized ARP registry metadata flags */
#define ARP_FLAG_NO_REMOVE         (1u << 0)
#define ARP_FLAG_NO_MODIFY         (1u << 1)
#define ARP_FLAG_NO_REPAIR         (1u << 2)
#define ARP_FLAG_SYSTEM_COMPONENT  (1u << 3)
#define ARP_FLAG_WINDOWS_INSTALLER (1u << 4)
#define ARP_FLAG_HAS_UNINSTALL     (1u << 5)
#define ARP_FLAG_HAS_MODIFY        (1u << 6)
#define ARP_FLAG_HAS_PARENT        (1u << 7)
#define ARP_FLAG_HAS_RELEASE_TYPE  (1u << 8)
#define ARP_FLAG_HAS_EST_SIZE      (1u << 9)
#define ARP_FLAG_MACHINE_ASSIGNED  (1u << 10)
#define ARP_FLAG_IS_ADMIN          (1u << 11)
#define ARP_FLAG_HAS_UPDATE_URL    (1u << 12)
#define ARP_FLAG_HAS_QUIET_UNINST  (1u << 13)

/* ReleaseType classification codes */
#define ARP_REL_UNKNOWN         0u
#define ARP_REL_HOTFIX          1u
#define ARP_REL_SECURITY_UPDATE 2u
#define ARP_REL_UPDATE          3u
#define ARP_REL_SERVICE_PACK    4u
#define ARP_REL_UPDATE_ROLLUP   5u
#define ARP_REL_OTHER           6u

/* Usage frequency tiers from shell/cpls/appwzdui/arp.cpp */
#define ARP_FREQ_UNKNOWN      0u
#define ARP_FREQ_RARELY       1u
#define ARP_FREQ_OCCASIONALLY 2u
#define ARP_FREQ_FREQUENTLY   3u
#define ARP_FREQ_NONE_VALUE   0xFFFFFFFFu

/* Size tier codes */
#define APPWIZ_SIZE_BYTES 0u
#define APPWIZ_SIZE_KB    1u
#define APPWIZ_SIZE_MB    2u
#define APPWIZ_SIZE_GB    3u

/* Command-line splitter flags */
#define CMD_FLAG_QUOTED_EXE    (1u << 0)
#define CMD_FLAG_IS_MSIEXEC    (1u << 1)
#define CMD_FLAG_MSI_INSTALL   (1u << 2)
#define CMD_FLAG_MSI_UNINSTALL (1u << 3)
#define CMD_FLAG_MSI_QUIET     (1u << 4)
#define CMD_FLAG_HAS_GUID      (1u << 5)
#define CMD_FLAG_MSI_REPAIR    (1u << 6)

/* App list sort modes matching arp.cpp */
#define APPWIZ_SORT_NAME 0u
#define APPWIZ_SORT_SIZE 1u
#define APPWIZ_SORT_DATE 2u
#define APPWIZ_SORT_FREQ 3u

#define APPWIZ_MAX_APPS      64u
#define APPWIZ_INVALID_SLOT  0xFFFFFFFFu
#define APPWIZ_SCRATCH_BYTES 4096u

typedef struct {
    uint8_t  in_use;
    uint8_t  source;
    uint8_t  cia;
    uint8_t  reserved;
    uint32_t arp_flags;
    uint32_t actions;
    uint32_t size_lo;
    uint32_t size_hi;
    uint32_t install_date; /* Packed YYYYMMDD or 0 */
    uint32_t times_used;   /* ARP_FREQ_NONE_VALUE (-1) if unknown */
    uint8_t  key_name[64];
    uint8_t  display_name[96];
    uint8_t  version[32];
    uint8_t  release_type[32];
    uint8_t  parent_key[64];
    uint8_t  uninstall_str[160];
    uint8_t  modify_str[160];
} AppEntry;

static AppEntry g_apps[APPWIZ_MAX_APPS];
static uint32_t g_order[APPWIZ_MAX_APPS];
static uint32_t g_sorted_count = 0u;
static uint8_t  g_scratch[APPWIZ_SCRATCH_BYTES];

/* Static byte helpers to avoid compiler-generated memcpy/memset calls. */
static void zero_bytes(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static uint32_t ascii_len(const uint8_t *s) {
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_hex_digit(uint8_t c) {
    uint8_t lc = ascii_lower(c);
    return (is_digit(c) || (lc >= (uint8_t)'a' && lc <= (uint8_t)'f')) ? 1u : 0u;
}

static uint32_t copy_str_bounded(uint8_t *dst, uint32_t cap, const uint8_t *src) {
    uint32_t i = 0u;
    if (!dst || cap == 0u) {
        return 0u;
    }
    if (!src) {
        dst[0] = 0u;
        return 0u;
    }
    while (src[i] != 0u && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint32_t copy_slice_bounded(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i = 0u;
    if (!dst || cap == 0u) {
        return 0u;
    }
    if (!src) {
        dst[0] = 0u;
        return 0u;
    }
    while (i < len && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static int32_t str_cmp_i(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    if (!a) {
        a = (const uint8_t *)"";
    }
    if (!b) {
        b = (const uint8_t *)"";
    }
    while (a[i] != 0u && b[i] != 0u) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        i++;
    }
    if (a[i] == b[i]) {
        return 0;
    }
    return (a[i] == 0u) ? -1 : 1;
}

static uint32_t str_contains_i(const uint8_t *haystack, const uint8_t *needle) {
    uint32_t i, j;
    if (!haystack || !needle) {
        return 0u;
    }
    if (needle[0] == 0u) {
        return 1u;
    }
    for (i = 0u; haystack[i] != 0u; i++) {
        j = 0u;
        while (needle[j] != 0u && haystack[i + j] != 0u &&
               ascii_lower(haystack[i + j]) == ascii_lower(needle[j])) {
            j++;
        }
        if (needle[j] == 0u) {
            return 1u;
        }
    }
    return 0u;
}

/* Write unsigned 32-bit decimal into dst, returning chars written. */
static uint32_t fmt_u32(uint8_t *dst, uint32_t cap, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    if (val == 0u) {
        dst[0] = (uint8_t)'0';
        return 1u;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u && i < cap) {
        dst[i++] = tmp[--n];
    }
    return i;
}

/* Scratch buffer exports for zero-malloc JS callers. */
APPWIZ_EXPORT uint8_t *appwiz_scratch_ptr(void) {
    return g_scratch;
}

APPWIZ_EXPORT uint32_t appwiz_scratch_size(void) {
    return APPWIZ_SCRATCH_BYTES;
}

/*
 * Computes possible APPACTION_* flags from normalized ARP metadata flags
 * and policy-blocked actions (NoRemove/NoModify/NoRepair), matching
 * CInstalledApp constructors in shell/cpls/appwzdui/instapp.cpp.
 */
APPWIZ_EXPORT uint32_t arp_compute_actions(uint32_t arp_flags, uint32_t policy_blocked) {
    uint32_t blocked = policy_blocked & APPACTION_STANDARD;
    uint32_t actions = 0u;

    if (arp_flags & ARP_FLAG_NO_REMOVE) {
        blocked |= APPACTION_UNINSTALL;
    }
    if (arp_flags & ARP_FLAG_NO_MODIFY) {
        blocked |= APPACTION_MODIFY;
    }
    if (arp_flags & ARP_FLAG_NO_REPAIR) {
        blocked |= APPACTION_REPAIR;
    }

    if (arp_flags & ARP_FLAG_WINDOWS_INSTALLER) {
        /* Darwin path: instapp.cpp lines 169-174 */
        if ((arp_flags & ARP_FLAG_MACHINE_ASSIGNED) && !(arp_flags & ARP_FLAG_IS_ADMIN)) {
            actions |= APPACTION_REPAIR & (~blocked);
        } else {
            actions |= APPACTION_STANDARD & (~blocked);
            if (arp_flags & ARP_FLAG_HAS_UPDATE_URL) {
                actions |= APPACTION_UPGRADE;
            }
        }
    } else {
        /* Legacy path: instapp.cpp lines 79-115 */
        if (blocked != 0u) {
            actions |= APPACTION_STANDARD & (~blocked);
        } else {
            actions |= APPACTION_MODIFYREMOVE;
        }
        if (!(blocked & APPACTION_UNINSTALL) && (arp_flags & ARP_FLAG_HAS_UNINSTALL)) {
            actions |= APPACTION_UNINSTALL;
        }
        if (arp_flags & ARP_FLAG_HAS_MODIFY) {
            actions &= ~APPACTION_MODIFYREMOVE;
            if (!(blocked & APPACTION_MODIFY)) {
                actions |= APPACTION_MODIFY;
            }
        }
        if (arp_flags & ARP_FLAG_HAS_UPDATE_URL) {
            actions |= APPACTION_UPGRADE;
        }
    }

    if (arp_flags & ARP_FLAG_HAS_EST_SIZE) {
        actions |= APPACTION_CANGETSIZE;
    }

    return actions;
}

/*
 * Mirrors CEnumInstalledApps::_GetNextLegacyAppFromRegistry in
 * shell/cpls/appwzdui/instenum.cpp lines 105-145:
 * skips SystemComponent==1, WindowsInstaller==1, missing/empty DisplayName,
 * or missing UninstallString.
 */
APPWIZ_EXPORT uint32_t arp_should_enumerate_legacy(
    uint32_t arp_flags,
    const uint8_t *display_name,
    const uint8_t *uninstall_str
) {
    if (arp_flags & ARP_FLAG_SYSTEM_COMPONENT) {
        return 0u;
    }
    if (arp_flags & ARP_FLAG_WINDOWS_INSTALLER) {
        return 0u;
    }
    if (!display_name || display_name[0] == 0u) {
        return 0u;
    }
    if (!uninstall_str || uninstall_str[0] == 0u) {
        return 0u;
    }
    return 1u;
}

/* Classifies ARP ReleaseType string. */
APPWIZ_EXPORT uint32_t arp_classify_release_type(const uint8_t *release_type) {
    if (!release_type || release_type[0] == 0u) {
        return ARP_REL_UNKNOWN;
    }
    if (str_cmp_i(release_type, (const uint8_t *)"Hotfix") == 0) {
        return ARP_REL_HOTFIX;
    }
    if (str_cmp_i(release_type, (const uint8_t *)"Security Update") == 0) {
        return ARP_REL_SECURITY_UPDATE;
    }
    if (str_cmp_i(release_type, (const uint8_t *)"Update Rollup") == 0) {
        return ARP_REL_UPDATE_ROLLUP;
    }
    if (str_cmp_i(release_type, (const uint8_t *)"Update") == 0) {
        return ARP_REL_UPDATE;
    }
    if (str_cmp_i(release_type, (const uint8_t *)"Service Pack") == 0) {
        return ARP_REL_SERVICE_PACK;
    }
    return ARP_REL_OTHER;
}

/*
 * Classifies usage frequency from iTimesUsed, matching
 * shell/cpls/appwzdui/arp.cpp lines 864 and 2114-2120.
 */
APPWIZ_EXPORT uint32_t arp_classify_frequency(uint32_t times_used) {
    if (times_used == ARP_FREQ_NONE_VALUE) {
        return ARP_FREQ_UNKNOWN;
    }
    if (times_used <= 2u) {
        return ARP_FREQ_RARELY;
    }
    if (times_used <= 10u) {
        return ARP_FREQ_OCCASIONALLY;
    }
    return ARP_FREQ_FREQUENTLY;
}

/*
 * Mirrors CProgFilesAppFinder::EnterFolder skip checks in
 * shell/cpls/appwzdui/slowfind.cpp lines 106-116.
 */
APPWIZ_EXPORT uint32_t arp_slowfind_skip_dir(const uint8_t *dir_name, uint32_t root_search) {
    if (!dir_name || dir_name[0] == 0u) {
        return 1u;
    }
    if (root_search) {
        if (str_cmp_i(dir_name, (const uint8_t *)"Program Files") == 0 ||
            str_cmp_i(dir_name, (const uint8_t *)"Windows") == 0 ||
            str_cmp_i(dir_name, (const uint8_t *)"Temp") == 0 ||
            str_cmp_i(dir_name, (const uint8_t *)"Users") == 0 ||
            str_contains_i(dir_name, (const uint8_t *)"WINNT")) {
            return 1u;
        }
        return 0u;
    }
    if (str_cmp_i(dir_name, (const uint8_t *)"Common Files") == 0 ||
        str_cmp_i(dir_name, (const uint8_t *)"Windows NT") == 0 ||
        str_cmp_i(dir_name, (const uint8_t *)"Plus!") == 0 ||
        str_cmp_i(dir_name, (const uint8_t *)"Uninstall Information") == 0) {
        return 1u;
    }
    return 0u;
}

/* Gregorian leap year check. */
APPWIZ_EXPORT uint32_t appwiz_is_leap_year(uint32_t year) {
    if ((year % 4u) != 0u) {
        return 0u;
    }
    if ((year % 100u) != 0u) {
        return 1u;
    }
    return ((year % 400u) == 0u) ? 1u : 0u;
}

static uint32_t days_in_month(uint32_t year, uint32_t month) {
    static const uint8_t k_days[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && appwiz_is_leap_year(year)) {
        return 29u;
    }
    return (uint32_t)k_days[month - 1u];
}

/*
 * Parses and validates an ARP InstallDate string in strict YYYYMMDD format.
 * Returns 1 if valid (1970 <= year <= 2099 and valid calendar date), 0 otherwise.
 */
APPWIZ_EXPORT uint32_t appwiz_parse_install_date(
    const uint8_t *s,
    uint32_t *out_year,
    uint32_t *out_month,
    uint32_t *out_day,
    uint32_t *out_packed
) {
    uint32_t i, y, m, d, max_d;
    if (!s) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        if (!is_digit(s[i])) {
            return 0u;
        }
    }
    if (s[8] != 0u) {
        return 0u;
    }
    y = (uint32_t)(s[0] - '0') * 1000u +
        (uint32_t)(s[1] - '0') * 100u +
        (uint32_t)(s[2] - '0') * 10u +
        (uint32_t)(s[3] - '0');
    m = (uint32_t)(s[4] - '0') * 10u + (uint32_t)(s[5] - '0');
    d = (uint32_t)(s[6] - '0') * 10u + (uint32_t)(s[7] - '0');

    if (y < 1970u || y > 2099u) {
        return 0u;
    }
    max_d = days_in_month(y, m);
    if (max_d == 0u || d < 1u || d > max_d) {
        return 0u;
    }

    if (out_year) {
        *out_year = y;
    }
    if (out_month) {
        *out_month = m;
    }
    if (out_day) {
        *out_day = d;
    }
    if (out_packed) {
        *out_packed = y * 10000u + m * 100u + d;
    }
    return 1u;
}

/* Converts EstimatedSize registry value (KB, per instapp.cpp line 673) to 64-bit bytes. */
APPWIZ_EXPORT void appwiz_size_from_estimated_kb(
    uint32_t kb,
    uint32_t *out_lo,
    uint32_t *out_hi
) {
    if (out_lo) {
        *out_lo = kb << 10;
    }
    if (out_hi) {
        *out_hi = kb >> 22;
    }
}

/*
 * Formats a 64-bit byte size (size_lo, size_hi) into a human-readable string
 * using 32-bit shifts only (no __multi3 or 64-bit division helpers).
 * Returns tier code APPWIZ_SIZE_{BYTES,KB,MB,GB}, or 0xFFFFFFFFu on bad args.
 */
APPWIZ_EXPORT uint32_t appwiz_format_size(
    uint32_t size_lo,
    uint32_t size_hi,
    uint8_t *out_buf,
    uint32_t out_cap
) {
    uint32_t tier;
    uint32_t whole;
    uint32_t frac_rem;
    uint32_t frac;
    uint32_t pos = 0u;
    const uint8_t *unit;

    if (!out_buf || out_cap < 4u) {
        return 0xFFFFFFFFu;
    }

    if (size_hi == 0u && size_lo < 1024u) {
        tier = APPWIZ_SIZE_BYTES;
        whole = size_lo;
        frac = 0u;
        unit = (const uint8_t *)" B";
    } else if (size_hi == 0u && size_lo < (1024u * 1024u)) {
        tier = APPWIZ_SIZE_KB;
        whole = size_lo >> 10;
        frac_rem = size_lo & 1023u;
        frac = (frac_rem * 100u) >> 10;
        unit = (const uint8_t *)" KB";
    } else if (size_hi == 0u && size_lo < (1024u * 1024u * 1024u)) {
        tier = APPWIZ_SIZE_MB;
        whole = size_lo >> 20;
        frac_rem = (size_lo >> 10) & 1023u;
        frac = (frac_rem * 100u) >> 10;
        unit = (const uint8_t *)" MB";
    } else {
        /* GB = bytes >> 30 = (size_hi << 2) | (size_lo >> 30) */
        tier = APPWIZ_SIZE_GB;
        whole = (size_hi << 2) | (size_lo >> 30);
        frac_rem = (size_lo >> 20) & 1023u;
        frac = (frac_rem * 100u) >> 10;
        unit = (const uint8_t *)" GB";
    }

    pos += fmt_u32(out_buf + pos, out_cap - pos - 1u, whole);
    if (tier != APPWIZ_SIZE_BYTES && pos + 3u < out_cap) {
        out_buf[pos++] = (uint8_t)'.';
        out_buf[pos++] = (uint8_t)('0' + (frac / 10u));
        out_buf[pos++] = (uint8_t)('0' + (frac % 10u));
    }
    while (*unit != 0u && pos + 1u < out_cap) {
        out_buf[pos++] = *unit++;
    }
    out_buf[pos] = 0u;
    return tier;
}

/*
 * Extracts and validates a registry/MSI GUID ({XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX})
 * from s, writing the normalized uppercase 38-char GUID into out_guid.
 * Returns 1 if found, 0 otherwise.
 */
APPWIZ_EXPORT uint32_t appwiz_extract_guid(
    const uint8_t *s,
    uint8_t *out_guid,
    uint32_t out_cap
) {
    uint32_t i, j;
    if (!s) {
        return 0u;
    }
    for (i = 0u; s[i] != 0u; i++) {
        if (s[i] != (uint8_t)'{') {
            continue;
        }
        /* Total length including braces is 38 characters. */
        uint32_t ok = 1u;
        for (j = 1u; j <= 36u; j++) {
            uint8_t c = s[i + j];
            if (c == 0u) {
                ok = 0u;
                break;
            }
            if (j == 9u || j == 14u || j == 19u || j == 24u) {
                if (c != (uint8_t)'-') {
                    ok = 0u;
                    break;
                }
            } else {
                if (!is_hex_digit(c)) {
                    ok = 0u;
                    break;
                }
            }
        }
        if (ok && s[i + 37u] == (uint8_t)'}') {
            if (out_guid && out_cap > 0u) {
                uint32_t k;
                for (k = 0u; k < 38u && k + 1u < out_cap; k++) {
                    out_guid[k] = ascii_upper(s[i + k]);
                }
                out_guid[k] = 0u;
            }
            return 1u;
        }
    }
    if (out_guid && out_cap > 0u) {
        out_guid[0] = 0u;
    }
    return 0u;
}

static uint32_t is_msiexec_path(const uint8_t *exe) {
    uint32_t len = ascii_len(exe);
    uint32_t start = len;
    while (start > 0u && exe[start - 1u] != (uint8_t)'\\' && exe[start - 1u] != (uint8_t)'/') {
        start--;
    }
    if (str_cmp_i(exe + start, (const uint8_t *)"msiexec.exe") == 0 ||
        str_cmp_i(exe + start, (const uint8_t *)"msiexec") == 0) {
        return 1u;
    }
    return 0u;
}

static uint32_t scan_msi_flags(const uint8_t *args) {
    uint32_t flags = 0u;
    uint32_t i = 0u;
    if (!args) {
        return 0u;
    }
    while (args[i] != 0u) {
        while (is_space(args[i])) {
            i++;
        }
        if (args[i] == 0u) {
            break;
        }
        if (args[i] == (uint8_t)'/' || args[i] == (uint8_t)'-') {
            uint8_t sw = ascii_upper(args[i + 1u]);
            if (sw == (uint8_t)'I') {
                flags |= CMD_FLAG_MSI_INSTALL;
            } else if (sw == (uint8_t)'X') {
                flags |= CMD_FLAG_MSI_UNINSTALL;
            } else if (sw == (uint8_t)'F') {
                flags |= CMD_FLAG_MSI_REPAIR;
            } else if (sw == (uint8_t)'Q') {
                flags |= CMD_FLAG_MSI_QUIET;
            }
        }
        /* Advance to end of token, respecting quotes. */
        if (args[i] == (uint8_t)'"') {
            i++;
            while (args[i] != 0u && args[i] != (uint8_t)'"') {
                i++;
            }
            if (args[i] == (uint8_t)'"') {
                i++;
            }
        } else {
            while (args[i] != 0u && !is_space(args[i]) && args[i] != (uint8_t)'{') {
                i++;
            }
            if (args[i] == (uint8_t)'{') {
                i++;
            }
        }
    }
    return flags;
}

/*
 * Splits an UninstallString / ModifyPath / QuietUninstallString command line
 * into executable path and trimmed arguments. Detects quoted exe paths,
 * msiexec.exe invocations, /I /X /F /Q switches, and embedded GUIDs.
 * Returns length of executable path copied to out_exe.
 */
APPWIZ_EXPORT uint32_t appwiz_split_cmdline(
    const uint8_t *cmdline,
    uint8_t *out_exe,
    uint32_t exe_cap,
    uint8_t *out_args,
    uint32_t args_cap,
    uint32_t *out_flags
) {
    uint32_t i = 0u;
    uint32_t exe_start, exe_len;
    uint32_t args_start, args_end;
    uint32_t flags = 0u;

    if (out_exe && exe_cap > 0u) {
        out_exe[0] = 0u;
    }
    if (out_args && args_cap > 0u) {
        out_args[0] = 0u;
    }
    if (out_flags) {
        *out_flags = 0u;
    }
    if (!cmdline) {
        return 0u;
    }

    while (is_space(cmdline[i])) {
        i++;
    }
    if (cmdline[i] == 0u) {
        return 0u;
    }

    if (cmdline[i] == (uint8_t)'"') {
        flags |= CMD_FLAG_QUOTED_EXE;
        i++;
        exe_start = i;
        while (cmdline[i] != 0u && cmdline[i] != (uint8_t)'"') {
            i++;
        }
        exe_len = i - exe_start;
        if (cmdline[i] == (uint8_t)'"') {
            i++;
        }
    } else {
        exe_start = i;
        while (cmdline[i] != 0u && !is_space(cmdline[i])) {
            i++;
        }
        exe_len = i - exe_start;
    }

    exe_len = copy_slice_bounded(out_exe, exe_cap, cmdline + exe_start, exe_len);

    while (is_space(cmdline[i])) {
        i++;
    }
    args_start = i;
    args_end = args_start + ascii_len(cmdline + args_start);
    while (args_end > args_start && is_space(cmdline[args_end - 1u])) {
        args_end--;
    }
    copy_slice_bounded(out_args, args_cap, cmdline + args_start, args_end - args_start);

    if (out_exe && is_msiexec_path(out_exe)) {
        flags |= CMD_FLAG_IS_MSIEXEC;
        flags |= scan_msi_flags(cmdline + args_start);
    }
    if (appwiz_extract_guid(cmdline + args_start, NULL, 0u)) {
        flags |= CMD_FLAG_HAS_GUID;
    }

    if (out_flags) {
        *out_flags = flags;
    }
    return exe_len;
}

/*
 * Parses a dotted quad version string (major.minor.build.revision).
 * Optional leading 'v'/'V' is skipped. Missing components default to 0.
 * Returns count of parsed components (1..4), or 0 if invalid.
 */
APPWIZ_EXPORT uint32_t appwiz_parse_version(const uint8_t *s, uint32_t *out_parts) {
    uint32_t parts[4];
    uint32_t count = 0u;
    uint32_t i = 0u;

    parts[0] = 0u;
    parts[1] = 0u;
    parts[2] = 0u;
    parts[3] = 0u;

    if (!s) {
        return 0u;
    }
    while (is_space(s[i])) {
        i++;
    }
    if (s[i] == (uint8_t)'v' || s[i] == (uint8_t)'V') {
        i++;
    }
    if (!is_digit(s[i])) {
        return 0u;
    }

    while (count < 4u) {
        uint32_t val = 0u;
        uint32_t digits = 0u;
        while (is_digit(s[i])) {
            uint32_t d = (uint32_t)(s[i] - '0');
            if (val > 429496729u || (val == 429496729u && d > 5u)) {
                val = 0xFFFFFFFFu;
            } else {
                val = val * 10u + d;
            }
            digits++;
            i++;
        }
        if (digits == 0u) {
            return 0u;
        }
        parts[count++] = val;
        if (s[i] == (uint8_t)'.') {
            i++;
            if (count == 4u || !is_digit(s[i])) {
                return 0u;
            }
        } else {
            break;
        }
    }

    while (is_space(s[i])) {
        i++;
    }
    if (s[i] != 0u) {
        return 0u;
    }

    if (out_parts) {
        out_parts[0] = parts[0];
        out_parts[1] = parts[1];
        out_parts[2] = parts[2];
        out_parts[3] = parts[3];
    }
    return count;
}

/*
 * Compares two dotted-quad version strings.
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 * Invalid strings sort before valid strings; two invalid strings fall back to str_cmp_i.
 */
APPWIZ_EXPORT int32_t appwiz_compare_versions(const uint8_t *a, const uint8_t *b) {
    uint32_t pa[4];
    uint32_t pb[4];
    uint32_t na = appwiz_parse_version(a, pa);
    uint32_t nb = appwiz_parse_version(b, pb);
    uint32_t i;

    if (na == 0u && nb == 0u) {
        return str_cmp_i(a, b);
    }
    if (na == 0u) {
        return -1;
    }
    if (nb == 0u) {
        return 1;
    }
    for (i = 0u; i < 4u; i++) {
        if (pa[i] < pb[i]) {
            return -1;
        }
        if (pa[i] > pb[i]) {
            return 1;
        }
    }
    return 0;
}

/* App list slot table management. */
APPWIZ_EXPORT void appwiz_list_reset(void) {
    uint32_t i;
    zero_bytes(g_apps, sizeof(g_apps));
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        g_order[i] = APPWIZ_INVALID_SLOT;
    }
    g_sorted_count = 0u;
}

APPWIZ_EXPORT uint32_t appwiz_list_add(
    const uint8_t *key_name,
    const uint8_t *display_name,
    const uint8_t *version,
    uint32_t arp_flags,
    uint32_t size_lo,
    uint32_t size_hi,
    uint32_t install_date_packed,
    uint32_t times_used
) {
    uint32_t i;
    if (!key_name || key_name[0] == 0u) {
        return APPWIZ_INVALID_SLOT;
    }
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        if (!g_apps[i].in_use) {
            AppEntry *e = &g_apps[i];
            zero_bytes(e, sizeof(AppEntry));
            e->in_use = 1u;
            e->source = (arp_flags & ARP_FLAG_WINDOWS_INSTALLER) ? (uint8_t)IA_DARWIN : (uint8_t)IA_LEGACY;
            e->cia = (uint8_t)CIA_LM;
            e->arp_flags = arp_flags;
            e->size_lo = size_lo;
            e->size_hi = size_hi;
            if (size_lo != 0u || size_hi != 0u) {
                e->arp_flags |= ARP_FLAG_HAS_EST_SIZE;
            }
            e->install_date = install_date_packed;
            e->times_used = times_used;
            copy_str_bounded(e->key_name, sizeof(e->key_name), key_name);
            copy_str_bounded(e->display_name, sizeof(e->display_name), display_name);
            copy_str_bounded(e->version, sizeof(e->version), version);
            e->actions = arp_compute_actions(e->arp_flags, 0u);
            return i;
        }
    }
    return APPWIZ_INVALID_SLOT;
}

APPWIZ_EXPORT uint32_t appwiz_list_set_meta(
    uint32_t slot,
    const uint8_t *uninstall_str,
    const uint8_t *modify_str,
    const uint8_t *release_type,
    const uint8_t *parent_key
) {
    AppEntry *e;
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    e = &g_apps[slot];
    if (uninstall_str && uninstall_str[0] != 0u) {
        copy_str_bounded(e->uninstall_str, sizeof(e->uninstall_str), uninstall_str);
        e->arp_flags |= ARP_FLAG_HAS_UNINSTALL;
    }
    if (modify_str && modify_str[0] != 0u) {
        copy_str_bounded(e->modify_str, sizeof(e->modify_str), modify_str);
        e->arp_flags |= ARP_FLAG_HAS_MODIFY;
    }
    if (release_type && release_type[0] != 0u) {
        copy_str_bounded(e->release_type, sizeof(e->release_type), release_type);
        e->arp_flags |= ARP_FLAG_HAS_RELEASE_TYPE;
    }
    if (parent_key && parent_key[0] != 0u) {
        copy_str_bounded(e->parent_key, sizeof(e->parent_key), parent_key);
        e->arp_flags |= ARP_FLAG_HAS_PARENT;
    }
    e->actions = arp_compute_actions(e->arp_flags, 0u);
    return 1u;
}

APPWIZ_EXPORT uint32_t appwiz_list_remove(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    zero_bytes(&g_apps[slot], sizeof(AppEntry));
    return 1u;
}

APPWIZ_EXPORT uint32_t appwiz_list_count(void) {
    uint32_t i, count = 0u;
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        if (g_apps[i].in_use) {
            count++;
        }
    }
    return count;
}

static uint32_t entry_is_visible(const AppEntry *e, uint32_t include_system) {
    if (!e->in_use) {
        return 0u;
    }
    if (e->display_name[0] == 0u) {
        return 0u;
    }
    if (!include_system && (e->arp_flags & ARP_FLAG_SYSTEM_COMPONENT)) {
        return 0u;
    }
    return 1u;
}

APPWIZ_EXPORT uint32_t appwiz_list_visible_count(uint32_t include_system) {
    uint32_t i, count = 0u;
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        if (entry_is_visible(&g_apps[i], include_system)) {
            count++;
        }
    }
    return count;
}

APPWIZ_EXPORT uint32_t appwiz_list_find_by_key(const uint8_t *key_name) {
    uint32_t i;
    if (!key_name || key_name[0] == 0u) {
        return APPWIZ_INVALID_SLOT;
    }
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        if (g_apps[i].in_use && str_cmp_i(g_apps[i].key_name, key_name) == 0) {
            return i;
        }
    }
    return APPWIZ_INVALID_SLOT;
}

APPWIZ_EXPORT uint32_t appwiz_list_find_by_name(const uint8_t *display_name) {
    uint32_t i;
    if (!display_name || display_name[0] == 0u) {
        return APPWIZ_INVALID_SLOT;
    }
    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        if (g_apps[i].in_use && str_cmp_i(g_apps[i].display_name, display_name) == 0) {
            return i;
        }
    }
    return APPWIZ_INVALID_SLOT;
}

static int32_t compare_entries(const AppEntry *a, const AppEntry *b, uint32_t sort_mode) {
    if (sort_mode == APPWIZ_SORT_SIZE) {
        /* Descending size (CompareElementDataSize in arp.cpp). */
        if (a->size_hi != b->size_hi) {
            return (a->size_hi > b->size_hi) ? -1 : 1;
        }
        if (a->size_lo != b->size_lo) {
            return (a->size_lo > b->size_lo) ? -1 : 1;
        }
    } else if (sort_mode == APPWIZ_SORT_DATE) {
        /* Descending InstallDate YYYYMMDD, 0 (unknown) last. */
        if (a->install_date != b->install_date) {
            if (a->install_date == 0u) {
                return 1;
            }
            if (b->install_date == 0u) {
                return -1;
            }
            return (a->install_date > b->install_date) ? -1 : 1;
        }
    } else if (sort_mode == APPWIZ_SORT_FREQ) {
        /* Ascending unsigned times_used so unknown (-1) sorts last (arp.cpp). */
        if (a->times_used != b->times_used) {
            return (a->times_used < b->times_used) ? -1 : 1;
        }
    }
    return str_cmp_i(a->display_name, b->display_name);
}

/*
 * Builds and sorts the visible app order array using insertion sort.
 * Filters out missing DisplayName and (unless include_system!=0) SystemComponent.
 * Returns number of visible sorted entries.
 */
APPWIZ_EXPORT uint32_t appwiz_list_sort(uint32_t sort_mode, uint32_t include_system) {
    uint32_t i, j, count = 0u;

    for (i = 0u; i < APPWIZ_MAX_APPS; i++) {
        g_order[i] = APPWIZ_INVALID_SLOT;
        if (entry_is_visible(&g_apps[i], include_system)) {
            g_order[count++] = i;
        }
    }

    for (i = 1u; i < count; i++) {
        uint32_t key_slot = g_order[i];
        j = i;
        while (j > 0u && compare_entries(&g_apps[g_order[j - 1u]], &g_apps[key_slot], sort_mode) > 0) {
            g_order[j] = g_order[j - 1u];
            j--;
        }
        g_order[j] = key_slot;
    }

    g_sorted_count = count;
    return count;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_sorted_slot(uint32_t sorted_pos) {
    if (sorted_pos >= g_sorted_count) {
        return APPWIZ_INVALID_SLOT;
    }
    return g_order[sorted_pos];
}

APPWIZ_EXPORT uint32_t appwiz_list_get_name(uint32_t slot, uint8_t *out_buf, uint32_t out_cap) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        if (out_buf && out_cap > 0u) {
            out_buf[0] = 0u;
        }
        return 0u;
    }
    return copy_str_bounded(out_buf, out_cap, g_apps[slot].display_name);
}

APPWIZ_EXPORT uint32_t appwiz_list_get_flags(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    return g_apps[slot].arp_flags;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_actions(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    return g_apps[slot].actions;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_size_lo(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    return g_apps[slot].size_lo;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_size_hi(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    return g_apps[slot].size_hi;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_date(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return 0u;
    }
    return g_apps[slot].install_date;
}

APPWIZ_EXPORT uint32_t appwiz_list_get_freq(uint32_t slot) {
    if (slot >= APPWIZ_MAX_APPS || !g_apps[slot].in_use) {
        return ARP_FREQ_NONE_VALUE;
    }
    return g_apps[slot].times_used;
}
