/*
 * NT 5.1 (Windows XP SP1) Found New Hardware Wizard library (newdev.dll)
 * core logic ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/pnp/newdev/newdevp.h:
 *       NDWTYPE_FOUNDNEW (1), NDWTYPE_UPDATE (2), NDWTYPE_UPDATE_SILENT (3),
 *       DEVICE_COUNT_FOR_DELAY (10), DEVICE_COUNT_DELAY (2000),
 *       INSTALL_COMPLETE_CHECK_TIMERID (1000),
 *       INSTALL_COMPLETE_CHECK_TIMEOUT (5000),
 *       MAX_PASSWORD_TRIES (3),
 *       IDI_FLAG_SILENTINSTALL .. IDI_FLAG_SETRESTOREPOINT,
 *       ROLLBACK_FLAG_FORCE, ROLLBACK_FLAG_DO_CLEANUP, ROLLBACK_BITS,
 *       SEARCH_DEFAULT_EXCLUDE_OLD_INET (0x0001) ..
 *       SEARCH_INET_IF_CONNECTED (0x0200),
 *       TIP_LPARAM_IS_DEVICEINSTANCEID (0x01), TIP_PLAY_SOUND (0x02),
 *       TIP_HIDE_BALLOON (0x04),
 *       DRIVER_LIST_CURRENT_DRIVER (0x01), DRIVER_LIST_SELECTED_DRIVER (0x02),
 *       DRIVER_LIST_SIGNED_DRIVER (0x04),
 *       INSTALLOP_COPY .. INSTALLOP_SETTEXT.
 *   - base/pnp/newdev/resource.h:
 *       IDD_NEWDEVWIZ_INTRO (10125) .. IDD_NEWDEVWIZ_NODRIVER_FINISH (10158),
 *       IDS_FINISH_BALLOON_SUCCESS (2151), IDS_FINISH_BALLOON_REBOOT (2152),
 *       IDS_FINISH_BALLOON_ERROR (2153).
 *   - base/pnp/newdev/search.c:
 *       GetDriverSearchPolicy, GetWUDriverRank, IsWUDriverBetter,
 *       DoDriverSearch ordering.
 *   - base/pnp/newdev/update.c:
 *       GetNextDriveByType, GetPathPart, InstallSilentChildSiblings.
 *   - base/pnp/newdev/miscutil.c:
 *       ConcatenatePaths, pSetupGetDriverDate.
 *   - base/pnp/newdev/analyze.c:
 *       NDW_AnalyzeDlgProc conflict detection and auto-advance/auto-back.
 *   - base/pnp/newdev/newdev.c:
 *       InitNDWPropSheet start page selection, DoDeviceWizard cancel result.
 *   - base/pnp/newdev/finish.c:
 *       Install error classification, reboot classification, NULL driver rule.
 *   - public/sdk/inc/setupapi.h, winerror.h, cfg.h, regstr.h, cfgmgr32.h:
 *       DI_NEEDRESTART (0x80), DI_NEEDREBOOT (0x100),
 *       ERROR_SUCCESS (0), ERROR_ACCESS_DENIED (5),
 *       ERROR_NOT_ENOUGH_MEMORY (8), ERROR_INVALID_PARAMETER (87),
 *       ERROR_NOT_FOUND (1168), ERROR_CANCELLED (1223),
 *       ERROR_DI_DO_DEFAULT (0xE000020E), ERROR_DI_BAD_PATH (0xE0000214),
 *       ERROR_NO_ASSOCIATED_SERVICE (0xE0000219),
 *       TRUST_E_SUBJECT_FORM_UNKNOWN (0x800B0003),
 *       CERT_E_EXPIRED (0x800B0101), TYPE_E_ELEMENTNOTFOUND (0x8002802B),
 *       CM_PROB_NOT_CONFIGURED (0x01), CM_PROB_NEED_RESTART (0x0E),
 *       CM_PROB_REINSTALL (0x12), CM_PROB_DISABLED (0x16),
 *       CM_PROB_FAILED_INSTALL (0x1C), CM_PROB_DISABLED_SERVICE (0x20),
 *       CM_DEVCAP_SILENTINSTALL (0x20), CONFIGFLAG_FINISH_INSTALL (0x400).
 *
 * Zero imports, static buffers only, no heap, no memcpy/memset builtins,
 * no 64-bit arithmetic, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Install types (base/pnp/newdev/newdevp.h) ---- */

#define NDWTYPE_FOUNDNEW                    1U
#define NDWTYPE_UPDATE                      2U
#define NDWTYPE_UPDATE_SILENT               3U

#define DEVICE_COUNT_FOR_DELAY              10U
#define DEVICE_COUNT_DELAY                  2000U
#define INSTALL_COMPLETE_CHECK_TIMERID      1000U
#define INSTALL_COMPLETE_CHECK_TIMEOUT      5000U
#define MAX_PASSWORD_TRIES                  3U

/* ---- InstallDeviceInstance flags (base/pnp/newdev/newdevp.h) ---- */

#define IDI_FLAG_SILENTINSTALL              0x00000001U
#define IDI_FLAG_SECONDNEWDEVINSTANCE       0x00000002U
#define IDI_FLAG_NOBACKUP                   0x00000004U
#define IDI_FLAG_READONLY_INSTALL           0x00000008U
#define IDI_FLAG_NONINTERACTIVE             0x00000010U
#define IDI_FLAG_ROLLBACK                   0x00000020U
#define IDI_FLAG_FORCE                      0x00000040U
#define IDI_FLAG_MANUALINSTALL              0x00000080U
#define IDI_FLAG_SETRESTOREPOINT            0x00000100U

/* ---- RollbackDriver flags (base/pnp/newdev/newdevp.h) ---- */

#define ROLLBACK_FLAG_FORCE                 0x00000001U
#define ROLLBACK_FLAG_DO_CLEANUP            0x00000002U
#define ROLLBACK_BITS                       0x00000003U

/* ---- Driver search options (base/pnp/newdev/newdevp.h) ---- */

#define SEARCH_DEFAULT_EXCLUDE_OLD_INET     0x00000001U
#define SEARCH_DEFAULT                      0x00000002U
#define SEARCH_FLOPPY                       0x00000004U
#define SEARCH_CDROM                        0x00000008U
#define SEARCH_DIRECTORY                    0x00000010U
#define SEARCH_INET                         0x00000020U
#define SEARCH_WINDOWSUPDATE                0x00000040U
#define SEARCH_SINGLEINF                    0x00000080U
#define SEARCH_CURRENTDRIVER                0x00000100U
#define SEARCH_INET_IF_CONNECTED            0x00000200U

/* Policy input bits for newdev_compute_search_options (search.c) */
#define POLICY_DONT_SEARCH_CD               0x00000001U
#define POLICY_DONT_SEARCH_FLOPPIES         0x00000002U
#define POLICY_DONT_SEARCH_WINDOWS_UPDATE   0x00000004U
#define POLICY_DATACENTER_SUITE             0x00000008U
#define POLICY_DONT_SEARCH_LOCALLY          0x00000010U

/* ---- Balloon tip and driver list flags (base/pnp/newdev/newdevp.h) ---- */

#define TIP_LPARAM_IS_DEVICEINSTANCEID      0x00000001U
#define TIP_PLAY_SOUND                      0x00000002U
#define TIP_HIDE_BALLOON                    0x00000004U

#define DRIVER_LIST_CURRENT_DRIVER          0x00000001U
#define DRIVER_LIST_SELECTED_DRIVER         0x00000002U
#define DRIVER_LIST_SIGNED_DRIVER           0x00000004U

/* ---- Install operation notifications (base/pnp/newdev/newdevp.h) ---- */

#define INSTALLOP_COPY                      0x00000100U
#define INSTALLOP_RENAME                    0x00000101U
#define INSTALLOP_DELETE                    0x00000102U
#define INSTALLOP_BACKUP                    0x00000103U
#define INSTALLOP_SETTEXT                   0x00000104U

/* ---- Wizard page resource IDs (base/pnp/newdev/resource.h) ---- */

#define IDD_NEWDEVWIZ_INTRO                 10125U
#define IDD_NEWDEVWIZ_SELECTCLASS           10126U
#define IDD_NEWDEVWIZ_SELECTDEVICE          10127U
#define IDD_WIZARDEXT_PRESELECT             10128U
#define IDD_WIZARDEXT_PREANALYZE_END        10129U
#define IDD_NEWDEVWIZ_ANALYZEDEV            10130U
#define IDD_WIZARDEXT_POSTANALYZE           10131U
#define IDD_WIZARDEXT_POSTANALYZE_END       10132U
#define IDD_NEWDEVWIZ_INSTALLDEV            10133U
#define IDD_NEWDEVWIZ_FINISHINSTALL_INTRO   10134U
#define IDD_WIZARDEXT_FINISHINSTALL         10135U
#define IDD_WIZARDEXT_FINISHINSTALL_END     10136U
#define IDD_NEWDEVWIZ_FINISH                10137U
#define IDD_NEWDEVWIZ_ADVANCEDSEARCH        10153U
#define IDD_NEWDEVWIZ_SEARCHING             10154U
#define IDD_NEWDEVWIZ_LISTDRIVERS           10155U
#define IDD_NEWDEVWIZ_WUPROMPT              10156U
#define IDD_NEWDEVWIZ_USECURRENT_FINISH     10157U
#define IDD_NEWDEVWIZ_NODRIVER_FINISH       10158U

/* ---- Balloon tip string IDs (base/pnp/newdev/resource.h) ---- */

#define IDS_FINISH_BALLOON_SUCCESS          2151U
#define IDS_FINISH_BALLOON_REBOOT           2152U
#define IDS_FINISH_BALLOON_ERROR            2153U

/* ---- SetupAPI / WinError / CfgMgr32 constants ---- */

#define DI_NEEDRESTART                      0x00000080U
#define DI_NEEDREBOOT                       0x00000100U

#define ERROR_SUCCESS                       0x00000000U
#define ERROR_ACCESS_DENIED                 0x00000005U
#define ERROR_NOT_ENOUGH_MEMORY             0x00000008U
#define ERROR_INVALID_PARAMETER             0x00000057U
#define ERROR_NOT_FOUND                     0x00000490U
#define ERROR_CANCELLED                     0x000004C7U
#define ERROR_DI_DO_DEFAULT                 0xE000020EU
#define ERROR_DI_BAD_PATH                   0xE0000214U
#define ERROR_NO_ASSOCIATED_SERVICE         0xE0000219U
#define TRUST_E_SUBJECT_FORM_UNKNOWN        0x800B0003U
#define CERT_E_EXPIRED                      0x800B0101U
#define TYPE_E_ELEMENTNOTFOUND              0x8002802BU

#define CM_PROB_NOT_CONFIGURED              0x00000001U
#define CM_PROB_NEED_RESTART                0x0000000EU
#define CM_PROB_REINSTALL                   0x00000012U
#define CM_PROB_DISABLED                    0x00000016U
#define CM_PROB_FAILED_INSTALL              0x0000001CU
#define CM_PROB_DISABLED_SERVICE            0x00000020U
#define CM_DEVCAP_SILENTINSTALL             0x00000020U
#define CONFIGFLAG_FINISH_INSTALL           0x00000400U

#define DRIVE_REMOVABLE                     2U
#define DRIVE_FIXED                         3U
#define DRIVE_CDROM                         5U

/* ---- Wizard transition actions ---- */

#define NDW_ACT_NEXT                        1U
#define NDW_ACT_BACK                        2U
#define NDW_ACT_CANCEL                      3U
#define NDW_ACT_SEARCH_DONE                 4U
#define NDW_ACT_INSTALL_DONE                5U
#define NDW_ACT_ADVANCED_SELECT             6U
#define NDW_ACT_MANUAL_SELECT               7U

/* ---- Error classification categories (base/pnp/newdev/finish.c) ---- */

#define NDW_ERR_OK                          0U
#define NDW_ERR_CANCELLED                   1U
#define NDW_ERR_SIGNATURE_OR_NOT_FOUND      2U
#define NDW_ERR_NO_SERVICE                  3U
#define NDW_ERR_BAD_PATH                    4U
#define NDW_ERR_ACCESS_DENIED               5U
#define NDW_ERR_OUT_OF_MEMORY               6U
#define NDW_ERR_PNP_GENERIC                 7U

/* ---- Rank constants (base/pnp/newdev/search.c:GetWUDriverRank) ---- */

#define NDW_RANK_HWID_BASE                  0x0000U
#define NDW_RANK_COMPAT_BASE                0x2000U
#define NDW_RANK_WORST                      0xFFFFU

/* ---- Status bits returned by newdev_wiz_get_status_flags ---- */

#define NDW_STATUS_INSTALLED                0x00000001U
#define NDW_STATUS_NO_DRIVERS_FOUND         0x00000002U
#define NDW_STATUS_MULTIPLE_DRIVERS         0x00000004U
#define NDW_STATUS_CURRENT_IS_SELECTED      0x00000008U
#define NDW_STATUS_HAS_SELECTED_DEVICE      0x00000010U
#define NDW_STATUS_CANCELED                 0x00000020U
#define NDW_STATUS_NULL_DRIVER_NEEDED       0x00000040U

/* ---- Static limits and state ---- */

#define NDW_SCRATCH_SIZE                    1024U
#define NDW_MAX_IDS                         16U
#define NDW_MAX_ID_LEN                      64U
#define NDW_MAX_DRIVERS                     32U
#define NDW_MAX_DRIVES                      26U

typedef struct {
    uint32_t rank;
    uint32_t packed_date;
    uint32_t flags;
    uint32_t source_flag;
    uint8_t  valid;
} ndw_driver_node_t;

typedef struct {
    uint32_t install_type;
    uint32_t flags;
    uint32_t search_options;
    uint32_t current_page;
    uint32_t prev_page;
    uint32_t analyze_result;
    uint32_t last_error;
    uint32_t reboot_flags;
    uint32_t status_flags;
    uint32_t selected_driver_idx;
} ndw_wizard_state_t;

static uint8_t g_scratch[NDW_SCRATCH_SIZE];
static uint8_t g_hw_ids[NDW_MAX_IDS][NDW_MAX_ID_LEN];
static uint32_t g_hw_id_count;
static uint8_t g_compat_ids[NDW_MAX_IDS][NDW_MAX_ID_LEN];
static uint32_t g_compat_id_count;
static ndw_driver_node_t g_drivers[NDW_MAX_DRIVERS];
static uint32_t g_driver_count;
static uint32_t g_drive_map;
static uint8_t g_drive_types[NDW_MAX_DRIVES];
static ndw_wizard_state_t g_wiz;

/* Search order table matching DoDriverSearch in base/pnp/newdev/search.c */
static const uint32_t g_search_order[9] = {
    SEARCH_SINGLEINF,
    SEARCH_CURRENTDRIVER,
    SEARCH_DEFAULT | SEARCH_DEFAULT_EXCLUDE_OLD_INET,
    SEARCH_DIRECTORY,
    SEARCH_WINDOWSUPDATE,
    SEARCH_FLOPPY,
    SEARCH_CDROM,
    SEARCH_INET_IF_CONNECTED,
    SEARCH_INET
};

/* ---- Static freestanding byte/string helpers (no libc builtins) ---- */

static void ndw_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t ndw_strlen_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0U;
    if (!s) {
        return 0U;
    }
    while (i < max_len && s[i] != 0U) {
        i++;
    }
    return i;
}

static uint8_t ndw_toupper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32U);
    }
    return c;
}

static uint32_t ndw_stricmp_bounded(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i = 0U;
    while (i < max_len) {
        uint8_t ca = ndw_toupper(a[i]);
        uint8_t cb = ndw_toupper(b[i]);
        if (ca != cb) {
            return (ca < cb) ? 0xFFFFFFFFU : 1U;
        }
        if (ca == 0U) {
            return 0U;
        }
        i++;
    }
    return 0U;
}

static void ndw_copy_cstr(uint8_t *dst, const uint8_t *src, uint32_t dst_cap) {
    uint32_t i = 0U;
    if (dst_cap == 0U) {
        return;
    }
    if (src) {
        while (i + 1U < dst_cap && src[i] != 0U) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = 0U;
}

static uint32_t ndw_parse_dec_u32(const uint8_t *s, uint32_t *pos, uint32_t max_len, uint32_t *ok) {
    uint32_t val = 0U;
    uint32_t digits = 0U;
    while (*pos < max_len) {
        uint8_t c = s[*pos];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            break;
        }
        val = val * 10U + (uint32_t)(c - (uint8_t)'0');
        digits++;
        (*pos)++;
        if (digits >= 4U) {
            break;
        }
    }
    *ok = (digits > 0U) ? 1U : 0U;
    return val;
}

/* ---- Public scratch buffer and reset API ---- */

WASM_EXPORT uint32_t newdev_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t newdev_get_scratch_size(void) {
    return NDW_SCRATCH_SIZE;
}

WASM_EXPORT void newdev_reset(void) {
    uint32_t i;
    ndw_zero_bytes(g_scratch, NDW_SCRATCH_SIZE);
    for (i = 0U; i < NDW_MAX_IDS; i++) {
        ndw_zero_bytes(g_hw_ids[i], NDW_MAX_ID_LEN);
        ndw_zero_bytes(g_compat_ids[i], NDW_MAX_ID_LEN);
    }
    g_hw_id_count = 0U;
    g_compat_id_count = 0U;
    for (i = 0U; i < NDW_MAX_DRIVERS; i++) {
        g_drivers[i].rank = NDW_RANK_WORST;
        g_drivers[i].packed_date = 0U;
        g_drivers[i].flags = 0U;
        g_drivers[i].source_flag = 0U;
        g_drivers[i].valid = 0U;
    }
    g_driver_count = 0U;
    g_drive_map = 0U;
    ndw_zero_bytes(g_drive_types, NDW_MAX_DRIVES);
    g_wiz.install_type = NDWTYPE_FOUNDNEW;
    g_wiz.flags = 0U;
    g_wiz.search_options = 0U;
    g_wiz.current_page = IDD_NEWDEVWIZ_INTRO;
    g_wiz.prev_page = 0U;
    g_wiz.analyze_result = ERROR_SUCCESS;
    g_wiz.last_error = ERROR_SUCCESS;
    g_wiz.reboot_flags = 0U;
    g_wiz.status_flags = 0U;
    g_wiz.selected_driver_idx = 0xFFFFFFFFU;
}

/* ---- Driver date parsing and comparison (miscutil.c:pSetupGetDriverDate) ---- */

/*
 * Parses "MM/DD/YYYY" or "MM-DD-YYYY" (optional ",version" suffix).
 * Packs date into sortable uint32_t: (year << 9) | (month << 5) | day.
 * Returns 0 on invalid input. Year is preserved verbatim (2-digit year
 * stays < 100, matching pSetupGetDriverDate comment in miscutil.c).
 */
WASM_EXPORT uint32_t newdev_parse_driver_date(const uint8_t *str_ptr, uint32_t max_len) {
    uint32_t pos = 0U;
    uint32_t ok = 0U;
    uint32_t month, day, year;

    if (!str_ptr || max_len == 0U) {
        return 0U;
    }

    while (pos < max_len && (str_ptr[pos] == (uint8_t)' ' || str_ptr[pos] == (uint8_t)'\t')) {
        pos++;
    }

    month = ndw_parse_dec_u32(str_ptr, &pos, max_len, &ok);
    if (!ok || month < 1U || month > 12U) {
        return 0U;
    }
    if (pos >= max_len || (str_ptr[pos] != (uint8_t)'/' && str_ptr[pos] != (uint8_t)'-')) {
        return 0U;
    }
    pos++;

    day = ndw_parse_dec_u32(str_ptr, &pos, max_len, &ok);
    if (!ok || day < 1U || day > 31U) {
        return 0U;
    }
    if (pos >= max_len || (str_ptr[pos] != (uint8_t)'/' && str_ptr[pos] != (uint8_t)'-')) {
        return 0U;
    }
    pos++;

    year = ndw_parse_dec_u32(str_ptr, &pos, max_len, &ok);
    if (!ok || year > 9999U) {
        return 0U;
    }

    /* Reject unexpected trailing characters before end or comma. */
    if (pos < max_len && str_ptr[pos] != 0U && str_ptr[pos] != (uint8_t)',' &&
        str_ptr[pos] != (uint8_t)' ' && str_ptr[pos] != (uint8_t)'\t') {
        return 0U;
    }

    return (year << 9U) | (month << 5U) | day;
}

/*
 * Compares two packed driver dates with CompareFileTime semantics:
 * returns 0xFFFFFFFF (-1) if a < b, 0 if a == b, 1 if a > b.
 */
WASM_EXPORT uint32_t newdev_compare_driver_date(uint32_t a, uint32_t b) {
    if (a < b) {
        return 0xFFFFFFFFU;
    }
    if (a > b) {
        return 1U;
    }
    return 0U;
}

/* ---- Path helpers (miscutil.c:ConcatenatePaths, update.c:GetPathPart) ---- */

/*
 * Concatenates two null-terminated paths in target buffer with exactly
 * one backslash at the junction. Returns resulting length (excluding NUL),
 * or 0xFFFFFFFF if truncated.
 */
WASM_EXPORT uint32_t newdev_concat_paths(
    uint8_t *target,
    uint32_t target_cap,
    const uint8_t *path,
    uint32_t path_max
) {
    uint32_t tlen, plen, i;
    uint32_t need_slash;
    uint32_t start_p = 0U;
    uint32_t out_len;

    if (!target || !path || target_cap == 0U) {
        return 0xFFFFFFFFU;
    }

    tlen = ndw_strlen_bounded(target, target_cap);
    plen = ndw_strlen_bounded(path, path_max);

    if (tlen > 0U && target[tlen - 1U] == (uint8_t)'\\') {
        tlen--;
    }
    if (plen > 0U && path[0] == (uint8_t)'\\') {
        start_p = 1U;
        plen--;
    }

    need_slash = (tlen > 0U) ? 1U : 0U;
    out_len = tlen + need_slash + plen;
    if (out_len + 1U > target_cap) {
        return 0xFFFFFFFFU;
    }

    if (need_slash) {
        target[tlen++] = (uint8_t)'\\';
    }
    for (i = 0U; i < plen; i++) {
        target[tlen + i] = path[start_p + i];
    }
    target[tlen + plen] = 0U;
    return tlen + plen;
}

/*
 * Returns byte offset to the path portion after drive letter or UNC server
 * name, matching GetPathPart in base/pnp/newdev/update.c.
 */
WASM_EXPORT uint32_t newdev_get_path_part_offset(const uint8_t *path, uint32_t max_len) {
    uint32_t pos = 0U;
    if (!path || max_len == 0U) {
        return 0U;
    }
    if (path[0] == (uint8_t)'\\' && max_len >= 2U) {
        pos = 2U;
    }
    while (pos < max_len && path[pos] != 0U) {
        if (path[pos++] == (uint8_t)'\\') {
            break;
        }
    }
    return pos;
}

/* ---- Search policy & drive enumeration (search.c, update.c) ---- */

/*
 * Computes the effective SEARCH_* mask given requested options and policy
 * bits derived from GetDriverSearchPolicy in base/pnp/newdev/search.c.
 */
WASM_EXPORT uint32_t newdev_compute_search_options(uint32_t requested, uint32_t policy_flags) {
    uint32_t blocked = 0U;

    if (policy_flags & POLICY_DONT_SEARCH_CD) {
        blocked |= SEARCH_CDROM;
    }
    if (policy_flags & POLICY_DONT_SEARCH_FLOPPIES) {
        blocked |= SEARCH_FLOPPY;
    }
    if ((policy_flags & POLICY_DATACENTER_SUITE) ||
        (policy_flags & POLICY_DONT_SEARCH_WINDOWS_UPDATE)) {
        blocked |= (SEARCH_INET | SEARCH_INET_IF_CONNECTED);
    }
    if (policy_flags & POLICY_DONT_SEARCH_LOCALLY) {
        blocked |= (SEARCH_DEFAULT | SEARCH_DEFAULT_EXCLUDE_OLD_INET);
    }

    return requested & ~blocked;
}

/*
 * Returns the step-th SEARCH_* flag checked by DoDriverSearch in search.c
 * (step 0..8). Returns 0 for out-of-range step.
 */
WASM_EXPORT uint32_t newdev_get_search_order_step(uint32_t step) {
    if (step >= 9U) {
        return 0U;
    }
    return g_search_order[step];
}

/*
 * Returns the next enabled search step mask at or after *step_idx
 * (encoded directly: returns 0 if none remain).
 */
WASM_EXPORT uint32_t newdev_get_next_search_flag(uint32_t effective_opts, uint32_t start_step) {
    uint32_t i;
    for (i = start_step; i < 9U; i++) {
        if (effective_opts & g_search_order[i]) {
            return g_search_order[i];
        }
    }
    return 0U;
}

WASM_EXPORT void newdev_set_drive_map(uint32_t drive_map) {
    g_drive_map = drive_map;
}

WASM_EXPORT void newdev_set_drive_type(uint32_t drive_num_1based, uint32_t drive_type) {
    if (drive_num_1based >= 1U && drive_num_1based <= NDW_MAX_DRIVES) {
        g_drive_types[drive_num_1based - 1U] = (uint8_t)drive_type;
    }
}

/*
 * Exact port of GetNextDriveByType in base/pnp/newdev/update.c.
 * Inspects drives starting at 1-based drive_number in ascending order.
 * Returns 1-based drive number if found, or 0 otherwise.
 */
WASM_EXPORT uint32_t newdev_get_next_drive_by_type(uint32_t drive_type, uint32_t drive_number) {
    uint32_t idx;
    if (drive_number == 0U) {
        idx = 0U;
    } else {
        idx = drive_number - 1U;
    }
    while (idx < NDW_MAX_DRIVES) {
        if ((g_drive_map & (1U << idx)) && (uint32_t)g_drive_types[idx] == drive_type) {
            return idx + 1U;
        }
        idx++;
    }
    return 0U;
}

/* ---- Hardware ID / Compatible ID matching (search.c:GetWUDriverRank) ---- */

WASM_EXPORT void newdev_clear_device_ids(void) {
    uint32_t i;
    for (i = 0U; i < NDW_MAX_IDS; i++) {
        ndw_zero_bytes(g_hw_ids[i], NDW_MAX_ID_LEN);
        ndw_zero_bytes(g_compat_ids[i], NDW_MAX_ID_LEN);
    }
    g_hw_id_count = 0U;
    g_compat_id_count = 0U;
}

WASM_EXPORT uint32_t newdev_add_hardware_id(const uint8_t *id_ptr, uint32_t max_len) {
    uint32_t cap;
    if (!id_ptr || max_len == 0U || g_hw_id_count >= NDW_MAX_IDS) {
        return 0U;
    }
    cap = (max_len < NDW_MAX_ID_LEN) ? max_len : NDW_MAX_ID_LEN;
    ndw_copy_cstr(g_hw_ids[g_hw_id_count], id_ptr, cap);
    g_hw_ids[g_hw_id_count][NDW_MAX_ID_LEN - 1U] = 0U;
    g_hw_id_count++;
    return g_hw_id_count;
}

WASM_EXPORT uint32_t newdev_add_compat_id(const uint8_t *id_ptr, uint32_t max_len) {
    uint32_t cap;
    if (!id_ptr || max_len == 0U || g_compat_id_count >= NDW_MAX_IDS) {
        return 0U;
    }
    cap = (max_len < NDW_MAX_ID_LEN) ? max_len : NDW_MAX_ID_LEN;
    ndw_copy_cstr(g_compat_ids[g_compat_id_count], id_ptr, cap);
    g_compat_ids[g_compat_id_count][NDW_MAX_ID_LEN - 1U] = 0U;
    g_compat_id_count++;
    return g_compat_id_count;
}

/*
 * Exact rank computation from GetWUDriverRank in base/pnp/newdev/search.c:
 *   - HardwareId match at index i -> 0x0000 + i
 *   - CompatibleId match at index j -> 0x2000 + j
 *   - No match -> 0xFFFF
 */
WASM_EXPORT uint32_t newdev_get_driver_rank(const uint8_t *candidate_id, uint32_t max_len) {
    uint32_t i;
    uint32_t cmp_len;

    if (!candidate_id || max_len == 0U || candidate_id[0] == 0U) {
        return NDW_RANK_WORST;
    }
    cmp_len = (max_len < NDW_MAX_ID_LEN) ? max_len : NDW_MAX_ID_LEN;

    for (i = 0U; i < g_hw_id_count; i++) {
        if (ndw_stricmp_bounded(g_hw_ids[i], candidate_id, cmp_len) == 0U) {
            return NDW_RANK_HWID_BASE + i;
        }
    }

    for (i = 0U; i < g_compat_id_count; i++) {
        if (ndw_stricmp_bounded(g_compat_ids[i], candidate_id, cmp_len) == 0U) {
            return NDW_RANK_COMPAT_BASE + i;
        }
    }

    return NDW_RANK_WORST;
}

/* ---- Driver node scoring & selection (search.c:IsWUDriverBetter) ---- */

WASM_EXPORT void newdev_clear_drivers(void) {
    uint32_t i;
    for (i = 0U; i < NDW_MAX_DRIVERS; i++) {
        g_drivers[i].rank = NDW_RANK_WORST;
        g_drivers[i].packed_date = 0U;
        g_drivers[i].flags = 0U;
        g_drivers[i].source_flag = 0U;
        g_drivers[i].valid = 0U;
    }
    g_driver_count = 0U;
    g_wiz.selected_driver_idx = 0xFFFFFFFFU;
    g_wiz.status_flags &= ~(NDW_STATUS_MULTIPLE_DRIVERS |
                            NDW_STATUS_CURRENT_IS_SELECTED |
                            NDW_STATUS_NO_DRIVERS_FOUND);
}

WASM_EXPORT uint32_t newdev_add_driver_node(
    uint32_t rank,
    uint32_t packed_date,
    uint32_t flags,
    uint32_t source_flag
) {
    uint32_t idx;
    if (g_driver_count >= NDW_MAX_DRIVERS) {
        return 0xFFFFFFFFU;
    }
    idx = g_driver_count;
    g_drivers[idx].rank = rank;
    g_drivers[idx].packed_date = packed_date;
    g_drivers[idx].flags = flags & ~DRIVER_LIST_SELECTED_DRIVER;
    g_drivers[idx].source_flag = source_flag;
    g_drivers[idx].valid = 1U;
    g_driver_count++;
    if (g_driver_count > 1U) {
        g_wiz.status_flags |= NDW_STATUS_MULTIPLE_DRIVERS;
    }
    return idx;
}

WASM_EXPORT uint32_t newdev_get_driver_count(void) {
    return g_driver_count;
}

WASM_EXPORT uint32_t newdev_get_driver_rank_at(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].valid) {
        return NDW_RANK_WORST;
    }
    return g_drivers[idx].rank;
}

WASM_EXPORT uint32_t newdev_get_driver_flags_at(uint32_t idx) {
    if (idx >= g_driver_count || !g_drivers[idx].valid) {
        return 0U;
    }
    return g_drivers[idx].flags;
}

/*
 * Exact comparison from IsWUDriverBetter in base/pnp/newdev/search.c:
 * Returns 1 if candidate is strictly better rank, or equal rank and
 * equal-or-newer driver date (CompareFileTime != 1).
 */
WASM_EXPORT uint32_t newdev_is_candidate_better(
    uint32_t best_rank,
    uint32_t best_date,
    uint32_t cand_rank,
    uint32_t cand_date
) {
    if (cand_rank < best_rank) {
        return 1U;
    }
    if (cand_rank == best_rank) {
        if (cand_date != 0U && newdev_compare_driver_date(best_date, cand_date) != 1U) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Selects the best driver node from the static pool.
 * Prefers lowest rank, then newest packed_date, then digitally signed
 * (DRIVER_LIST_SIGNED_DRIVER). Returns selected index or 0xFFFFFFFF.
 */
WASM_EXPORT uint32_t newdev_select_best_driver(void) {
    uint32_t i;
    uint32_t best_idx = 0xFFFFFFFFU;
    uint32_t best_rank = NDW_RANK_WORST;
    uint32_t best_date = 0U;
    uint32_t best_signed = 0U;

    for (i = 0U; i < g_driver_count; i++) {
        g_drivers[i].flags &= ~DRIVER_LIST_SELECTED_DRIVER;
    }

    for (i = 0U; i < g_driver_count; i++) {
        uint32_t r, d, s;
        if (!g_drivers[i].valid) {
            continue;
        }
        r = g_drivers[i].rank;
        d = g_drivers[i].packed_date;
        s = (g_drivers[i].flags & DRIVER_LIST_SIGNED_DRIVER) ? 1U : 0U;

        if (best_idx == 0xFFFFFFFFU ||
            r < best_rank ||
            (r == best_rank && d > best_date) ||
            (r == best_rank && d == best_date && s > best_signed)) {
            best_idx = i;
            best_rank = r;
            best_date = d;
            best_signed = s;
        }
    }

    if (best_idx != 0xFFFFFFFFU) {
        g_drivers[best_idx].flags |= DRIVER_LIST_SELECTED_DRIVER;
        g_wiz.selected_driver_idx = best_idx;
        g_wiz.status_flags &= ~NDW_STATUS_NO_DRIVERS_FOUND;
        if (g_drivers[best_idx].flags & DRIVER_LIST_CURRENT_DRIVER) {
            g_wiz.status_flags |= NDW_STATUS_CURRENT_IS_SELECTED;
        } else {
            g_wiz.status_flags &= ~NDW_STATUS_CURRENT_IS_SELECTED;
        }
    } else {
        g_wiz.selected_driver_idx = 0xFFFFFFFFU;
        g_wiz.status_flags |= NDW_STATUS_NO_DRIVERS_FOUND;
        g_wiz.status_flags &= ~NDW_STATUS_CURRENT_IS_SELECTED;
    }
    return best_idx;
}

/*
 * Silent child install eligibility rule from update.c:InstallSilentChildSiblings.
 */
WASM_EXPORT uint32_t newdev_device_needs_install(
    uint32_t dev_caps,
    uint32_t config_flags,
    uint32_t problem_code,
    uint32_t reinstall_all
) {
    uint32_t is_silent = (dev_caps & CM_DEVCAP_SILENTINSTALL) ? 1U : 0U;
    if (!is_silent && !reinstall_all) {
        return 0U;
    }
    if (config_flags & CONFIGFLAG_FINISH_INSTALL) {
        return 1U;
    }
    if (problem_code == CM_PROB_REINSTALL || problem_code == CM_PROB_NOT_CONFIGURED) {
        return 1U;
    }
    return 0U;
}

/* ---- Error and reboot classification (base/pnp/newdev/finish.c) ---- */

WASM_EXPORT uint32_t newdev_classify_error(uint32_t error_code) {
    switch (error_code) {
    case ERROR_SUCCESS:
        return NDW_ERR_OK;
    case ERROR_CANCELLED:
        return NDW_ERR_CANCELLED;
    case TRUST_E_SUBJECT_FORM_UNKNOWN:
    case CERT_E_EXPIRED:
    case TYPE_E_ELEMENTNOTFOUND:
    case ERROR_NOT_FOUND:
        return NDW_ERR_SIGNATURE_OR_NOT_FOUND;
    case ERROR_NO_ASSOCIATED_SERVICE:
        return NDW_ERR_NO_SERVICE;
    case ERROR_DI_BAD_PATH:
        return NDW_ERR_BAD_PATH;
    case ERROR_ACCESS_DENIED:
        return NDW_ERR_ACCESS_DENIED;
    case ERROR_NOT_ENOUGH_MEMORY:
        return NDW_ERR_OUT_OF_MEMORY;
    default:
        return NDW_ERR_PNP_GENERIC;
    }
}

/*
 * Mirrors finish.c lines 1029-1046:
 * DI_NEEDRESTART, DI_NEEDREBOOT, or CM_PROB_NEED_RESTART sets DI_NEEDREBOOT.
 */
WASM_EXPORT uint32_t newdev_classify_reboot(uint32_t di_flags, uint32_t devnode_problem) {
    if ((di_flags & (DI_NEEDRESTART | DI_NEEDREBOOT)) != 0U) {
        return DI_NEEDREBOOT;
    }
    if (devnode_problem == CM_PROB_NEED_RESTART) {
        return DI_NEEDREBOOT;
    }
    return 0U;
}

/* Mirrors finish.c line 989 */
WASM_EXPORT uint32_t newdev_should_install_null_driver(uint32_t error_code) {
    return (error_code != ERROR_SUCCESS && error_code != ERROR_CANCELLED) ? 1U : 0U;
}

/* Maps install outcome to resource.h balloon tip string ID */
WASM_EXPORT uint32_t newdev_get_balloon_string_id(
    uint32_t installed,
    uint32_t error_code,
    uint32_t reboot_flags
) {
    if (!installed || error_code != ERROR_SUCCESS) {
        return IDS_FINISH_BALLOON_ERROR;
    }
    if ((reboot_flags & (DI_NEEDRESTART | DI_NEEDREBOOT)) != 0U) {
        return IDS_FINISH_BALLOON_REBOOT;
    }
    return IDS_FINISH_BALLOON_SUCCESS;
}

/* ---- Install wizard state machine (newdev.c, analyze.c, finish.c) ---- */

WASM_EXPORT uint32_t newdev_wiz_init(
    uint32_t install_type,
    uint32_t flags,
    uint32_t best_rank,
    uint32_t has_selected_device
) {
    g_wiz.install_type = install_type;
    g_wiz.flags = flags;
    g_wiz.search_options = SEARCH_DEFAULT | SEARCH_FLOPPY | SEARCH_CDROM | SEARCH_INET_IF_CONNECTED;
    g_wiz.prev_page = 0U;
    g_wiz.analyze_result = ERROR_SUCCESS;
    g_wiz.last_error = ERROR_SUCCESS;
    g_wiz.reboot_flags = 0U;
    g_wiz.status_flags = has_selected_device ? NDW_STATUS_HAS_SELECTED_DEVICE : 0U;

    /*
     * InitNDWPropSheet (newdev.c): Found New Hardware with a rank-zero
     * compatible driver jumps straight to IDD_NEWDEVWIZ_INSTALLDEV.
     */
    if (install_type == NDWTYPE_FOUNDNEW && best_rank == 0U && has_selected_device) {
        g_wiz.current_page = IDD_NEWDEVWIZ_INSTALLDEV;
    } else if (install_type == NDWTYPE_UPDATE_SILENT) {
        g_wiz.current_page = IDD_NEWDEVWIZ_SEARCHING;
    } else {
        g_wiz.current_page = IDD_NEWDEVWIZ_INTRO;
    }
    return g_wiz.current_page;
}

static void ndw_goto_page(uint32_t next_page) {
    g_wiz.prev_page = g_wiz.current_page;
    g_wiz.current_page = next_page;
}

/*
 * Advances the Found New Hardware Wizard state machine.
 * action: NDW_ACT_NEXT / BACK / CANCEL / SEARCH_DONE / INSTALL_DONE /
 *         ADVANCED_SELECT / MANUAL_SELECT.
 * param:  for SEARCH_DONE, driver count found;
 *         for INSTALL_DONE, Win32/SetupAPI error code.
 * Returns the new current page ID.
 */
WASM_EXPORT uint32_t newdev_wiz_step(uint32_t action, uint32_t param) {
    uint32_t cur = g_wiz.current_page;

    if (action == NDW_ACT_CANCEL) {
        /* DoDeviceWizard (newdev.c): cancel sets ERROR_CANCELLED if no prior error. */
        if (g_wiz.last_error == ERROR_SUCCESS) {
            g_wiz.last_error = ERROR_CANCELLED;
        }
        g_wiz.status_flags |= NDW_STATUS_CANCELED;
        ndw_goto_page(IDD_NEWDEVWIZ_FINISH);
        return g_wiz.current_page;
    }

    switch (cur) {
    case IDD_NEWDEVWIZ_INTRO:
        if (action == NDW_ACT_ADVANCED_SELECT) {
            ndw_goto_page(IDD_NEWDEVWIZ_ADVANCEDSEARCH);
        } else if (action == NDW_ACT_NEXT) {
            ndw_goto_page(IDD_NEWDEVWIZ_SEARCHING);
        }
        break;

    case IDD_NEWDEVWIZ_ADVANCEDSEARCH:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_INTRO);
        } else if (action == NDW_ACT_MANUAL_SELECT) {
            ndw_goto_page(IDD_NEWDEVWIZ_SELECTCLASS);
        } else if (action == NDW_ACT_NEXT) {
            ndw_goto_page(IDD_NEWDEVWIZ_SEARCHING);
        }
        break;

    case IDD_NEWDEVWIZ_SEARCHING:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_INTRO);
        } else if (action == NDW_ACT_SEARCH_DONE) {
            if (param == 0U) {
                g_wiz.status_flags |= NDW_STATUS_NO_DRIVERS_FOUND;
                ndw_goto_page(IDD_NEWDEVWIZ_NODRIVER_FINISH);
            } else if (param > 1U) {
                g_wiz.status_flags |= NDW_STATUS_MULTIPLE_DRIVERS;
                g_wiz.status_flags &= ~NDW_STATUS_NO_DRIVERS_FOUND;
                ndw_goto_page(IDD_NEWDEVWIZ_LISTDRIVERS);
            } else {
                g_wiz.status_flags &= ~(NDW_STATUS_NO_DRIVERS_FOUND | NDW_STATUS_MULTIPLE_DRIVERS);
                if (g_wiz.status_flags & NDW_STATUS_CURRENT_IS_SELECTED) {
                    ndw_goto_page(IDD_NEWDEVWIZ_USECURRENT_FINISH);
                } else {
                    ndw_goto_page(IDD_NEWDEVWIZ_INSTALLDEV);
                }
            }
        }
        break;

    case IDD_NEWDEVWIZ_LISTDRIVERS:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_ADVANCEDSEARCH);
        } else if (action == NDW_ACT_NEXT) {
            if (g_wiz.status_flags & NDW_STATUS_CURRENT_IS_SELECTED) {
                ndw_goto_page(IDD_NEWDEVWIZ_USECURRENT_FINISH);
            } else {
                ndw_goto_page(IDD_NEWDEVWIZ_INSTALLDEV);
            }
        }
        break;

    case IDD_NEWDEVWIZ_SELECTCLASS:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_ADVANCEDSEARCH);
        } else if (action == NDW_ACT_NEXT) {
            ndw_goto_page(IDD_NEWDEVWIZ_SELECTDEVICE);
        }
        break;

    case IDD_NEWDEVWIZ_SELECTDEVICE:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_SELECTCLASS);
        } else if (action == NDW_ACT_NEXT) {
            g_wiz.status_flags |= NDW_STATUS_HAS_SELECTED_DEVICE;
            /*
             * AnalyzeDlgProc (analyze.c): skip analyze page when there is
             * no device registration error; stop on conflict/error.
             */
            if (g_wiz.analyze_result == ERROR_SUCCESS) {
                ndw_goto_page(IDD_NEWDEVWIZ_INSTALLDEV);
            } else {
                ndw_goto_page(IDD_NEWDEVWIZ_ANALYZEDEV);
            }
        }
        break;

    case IDD_NEWDEVWIZ_ANALYZEDEV:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_SELECTDEVICE);
        } else if (action == NDW_ACT_NEXT) {
            ndw_goto_page(IDD_NEWDEVWIZ_INSTALLDEV);
        }
        break;

    case IDD_NEWDEVWIZ_INSTALLDEV:
        if (action == NDW_ACT_INSTALL_DONE) {
            g_wiz.last_error = param;
            if (param == ERROR_SUCCESS) {
                g_wiz.status_flags |= NDW_STATUS_INSTALLED;
                g_wiz.status_flags &= ~NDW_STATUS_NULL_DRIVER_NEEDED;
            } else {
                g_wiz.status_flags &= ~NDW_STATUS_INSTALLED;
                if (newdev_should_install_null_driver(param)) {
                    g_wiz.status_flags |= NDW_STATUS_NULL_DRIVER_NEEDED;
                }
            }
            ndw_goto_page(IDD_NEWDEVWIZ_FINISH);
        }
        break;

    case IDD_NEWDEVWIZ_USECURRENT_FINISH:
    case IDD_NEWDEVWIZ_NODRIVER_FINISH:
        if (action == NDW_ACT_BACK) {
            ndw_goto_page(IDD_NEWDEVWIZ_ADVANCEDSEARCH);
        } else if (action == NDW_ACT_NEXT) {
            ndw_goto_page(IDD_NEWDEVWIZ_FINISH);
        }
        break;

    default:
        break;
    }

    return g_wiz.current_page;
}

WASM_EXPORT void newdev_wiz_set_analyze_result(uint32_t error_code) {
    g_wiz.analyze_result = error_code;
}

WASM_EXPORT void newdev_wiz_set_reboot_flags(uint32_t di_flags, uint32_t devnode_problem) {
    g_wiz.reboot_flags |= newdev_classify_reboot(di_flags, devnode_problem);
}

WASM_EXPORT uint32_t newdev_wiz_get_page(void) {
    return g_wiz.current_page;
}

WASM_EXPORT uint32_t newdev_wiz_get_prev_page(void) {
    return g_wiz.prev_page;
}

WASM_EXPORT uint32_t newdev_wiz_get_last_error(void) {
    return g_wiz.last_error;
}

WASM_EXPORT uint32_t newdev_wiz_get_reboot_flags(void) {
    return g_wiz.reboot_flags;
}

WASM_EXPORT uint32_t newdev_wiz_get_status_flags(void) {
    return g_wiz.status_flags;
}
