/*
 * Standalone freestanding C -> WASM port of NT 5.1 ASR Format (asr_fmt.exe)
 * disaster-recovery volume state helpers, filesystem/label/cluster validators,
 * boot/system volume protection checks, FMIFS format callback state machine,
 * command-line parser, and recovery progress/stats tracking.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/asr_fmt/inc/dr_state.h
 *   base/fs/utils/asr_fmt/inc/asr_dlg.h
 *   base/fs/utils/asr_fmt/asr_fmt.cpp
 *   base/fs/utils/asr_fmt/asr_dlg.cpp
 *   base/fs/utils/asr_fmt/dr_state.cpp
 *   base/fs/utils/asr_fmt/format.cpp
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/asr_fmt/inc/dr_state.h */
#define ASRFMT_CB_DOS_DEVICES_PREFIX    24u  /* sizeof(L"\\DosDevices\\") - 2 */
#define ASRFMT_CCH_DOS_DEVICES_PREFIX   12u
#define ASRFMT_CB_VOLUME_GUID_PREFIX    22u  /* sizeof(L"\\??\\Volume{") - 2 */
#define ASRFMT_CCH_VOLUME_GUID_PREFIX   11u

#define ASRFMT_CCH_VOLUME_GUID          64u
#define ASRFMT_CCH_DOS_PATH             1024u
#define ASRFMT_CCH_FS_NAME              16u
#define ASRFMT_CCH_VOLUME_LABEL         256u
#define ASRFMT_CCH_DEVICE_PATH          1024u

/* Fixed static capacities matching freestanding WASM constraints */
#define ASRFMT_MAX_VOLUMES              32u
#define ASRFMT_MAX_REMOVABLE            16u
#define ASRFMT_MAX_GUID_CHARS           64u
#define ASRFMT_MAX_PATH_CHARS           128u
#define ASRFMT_MAX_LABEL_CHARS          64u
#define ASRFMT_MAX_FS_CHARS             16u
#define ASRFMT_SCRATCH_BYTES            2048u

/* ASRFMT_CMD_OPTION from base/fs/utils/asr_fmt/inc/asr_dlg.h */
#define ASRFMT_CMD_UNDEFINED            0u
#define ASRFMT_CMD_DISPLAY_HELP         1u
#define ASRFMT_CMD_BACKUP               2u
#define ASRFMT_CMD_RESTORE              3u

/* _AsrfmtpMessageSeverity from base/fs/utils/asr_fmt/inc/dr_state.h */
#define ASRFMT_SEVERITY_INFO            0u
#define ASRFMT_SEVERITY_WARNING         1u
#define ASRFMT_SEVERITY_ERROR           2u

/* ASRFMT_MM_FUNCTION from base/fs/utils/asr_fmt/dr_state.cpp */
#define ASRFMT_MMF_UNDEFINED            0u
#define ASRFMT_MMF_GET_DEVICE_NAME      1u
#define ASRFMT_MMF_DELETE_DOS_NAME      2u
#define ASRFMT_MMF_DELETE_VOLUME_GUID   3u
#define ASRFMT_MMF_CREATE_SYMLINK       4u

/* Win32 GetDriveType return values used in dr_state.cpp and asr_dlg.cpp */
#define ASRFMT_DRIVE_UNKNOWN            0u
#define ASRFMT_DRIVE_NO_ROOT_DIR        1u
#define ASRFMT_DRIVE_REMOVABLE          2u
#define ASRFMT_DRIVE_FIXED              3u
#define ASRFMT_DRIVE_REMOTE             4u
#define ASRFMT_DRIVE_CDROM              5u
#define ASRFMT_DRIVE_RAMDISK            6u

/* Filesystem types supported by NT 5.1 format / ASR */
#define ASRFMT_FS_RAW                   0u
#define ASRFMT_FS_FAT                   1u
#define ASRFMT_FS_FAT32                 2u
#define ASRFMT_FS_NTFS                  3u
#define ASRFMT_FS_UNKNOWN               4u

/* Protection flags for format safety checks */
#define ASRFMT_PROT_NONE                0x00000000u
#define ASRFMT_PROT_SYSTEM_VOL          0x00000001u
#define ASRFMT_PROT_BOOT_VOL            0x00000002u
#define ASRFMT_PROT_CLUSTER_SHARED      0x00000004u
#define ASRFMT_PROT_PAGEFILE_VOL        0x00000008u

/* Volume recovery state machine states */
#define ASRFMT_VOL_FREE                 0u
#define ASRFMT_VOL_REGISTERED           1u
#define ASRFMT_VOL_LINK_ASSIGNED        2u
#define ASRFMT_VOL_CHECKED              3u
#define ASRFMT_VOL_FORMATTING           4u
#define ASRFMT_VOL_MOUNTED              5u
#define ASRFMT_VOL_READY                6u
#define ASRFMT_VOL_ERROR                7u

/* FMIFS_PACKET_TYPE values handled in format.cpp:FmIfsCallback */
#define FMIFS_PERCENT_COMPLETED         0u
#define FMIFS_FORMATTING_DESTINATION    1u
#define FMIFS_INSERT_DISK               2u
#define FMIFS_FORMAT_REPORT             3u
#define FMIFS_HIDDEN_STATUS             4u
#define FMIFS_FINISHED                  11u
#define FMIFS_INCOMPATIBLE_FS           12u
#define FMIFS_INCOMPATIBLE_MEDIA        13u
#define FMIFS_ACCESS_DENIED             14u
#define FMIFS_MEDIA_WRITE_PROTECTED     15u
#define FMIFS_CANT_LOCK                 16u
#define FMIFS_BAD_LABEL                 17u
#define FMIFS_CANT_QUICK_FORMAT         18u
#define FMIFS_IO_ERROR                  19u
#define FMIFS_VOLUME_TOO_SMALL          20u
#define FMIFS_VOLUME_TOO_BIG            21u
#define FMIFS_CLUSTER_SIZE_TOO_SMALL    22u
#define FMIFS_CLUSTER_SIZE_TOO_BIG      23u

/* Format rejection reasons returned by asr_fmt_can_format_volume */
#define ASRFMT_CANFMT_OK                0u
#define ASRFMT_CANFMT_NOT_FOUND         1u
#define ASRFMT_CANFMT_NOT_FIXED         2u
#define ASRFMT_CANFMT_PROTECTED_SYSTEM  3u
#define ASRFMT_CANFMT_PROTECTED_BOOT    4u
#define ASRFMT_CANFMT_PROTECTED_CLUSTER 5u
#define ASRFMT_CANFMT_PROTECTED_PAGE    6u
#define ASRFMT_CANFMT_BAD_FS            7u
#define ASRFMT_CANFMT_BAD_CLUSTER       8u
#define ASRFMT_CANFMT_BAD_LABEL         9u
#define ASRFMT_CANFMT_BUSY              10u

/* Label validation results */
#define ASRFMT_LABEL_OK                 0u
#define ASRFMT_LABEL_TOO_LONG           1u
#define ASRFMT_LABEL_BAD_CHAR           2u

/* Cluster size validation results */
#define ASRFMT_CLUSTER_OK               0u
#define ASRFMT_CLUSTER_NOT_POW2         1u
#define ASRFMT_CLUSTER_TOO_SMALL        2u
#define ASRFMT_CLUSTER_TOO_BIG          3u
#define ASRFMT_CLUSTER_FS_MISMATCH      4u

/*
 * Static volume entry mirroring ASRFMT_VOLUME_INFO in inc/dr_state.h.
 * Fixed-size arrays avoid dynamic allocation and keep WASM stack usage tiny.
 */
typedef struct {
    uint32_t in_use;
    uint32_t dw_index;
    uint32_t drive_type;
    uint32_t fs_type;
    uint32_t dw_cluster_size;
    uint32_t protection_flags;
    uint32_t state;
    uint32_t is_dos_path_assigned;
    uint32_t is_fs_okay;
    uint32_t is_label_intact;
    uint32_t is_volume_intact;
    uint32_t needs_format;
    uint32_t format_attempts;
    uint32_t last_error;
    uint8_t sz_guid[ASRFMT_MAX_GUID_CHARS];
    uint8_t sz_dos_path[ASRFMT_MAX_PATH_CHARS];
    uint8_t sz_label[ASRFMT_MAX_LABEL_CHARS];
} asrfmt_volume_slot_t;

/*
 * Static removable media entry mirroring ASRFMT_REMOVABLE_MEDIA_INFO
 * in base/fs/utils/asr_fmt/inc/dr_state.h.
 */
typedef struct {
    uint32_t in_use;
    uint32_t dw_index;
    uint32_t guid_assigned;
    uint32_t dos_assigned;
    uint8_t sz_device_path[ASRFMT_MAX_PATH_CHARS];
    uint8_t sz_volume_guid[ASRFMT_MAX_GUID_CHARS];
    uint8_t sz_dos_path[ASRFMT_MAX_PATH_CHARS];
} asrfmt_media_slot_t;

/* Module-wide static state (all zero-initialized in BSS) */
static asrfmt_volume_slot_t g_volumes[ASRFMT_MAX_VOLUMES];
static asrfmt_media_slot_t g_media[ASRFMT_MAX_REMOVABLE];
static uint32_t g_count_volume = 0u;
static uint32_t g_count_media = 0u;

/* Globals mirroring format.cpp and asr_dlg.cpp */
static uint32_t g_bFormatInProgress = 0u;
static uint32_t g_bFormatSuccessful = 0u;
static uint32_t g_iFormatPercentComplete = 0u;
static uint32_t g_bQuickFormat = 0u;
static uint32_t g_active_format_slot = ASRFMT_MAX_VOLUMES;

/* Command-line parse state from CAsr_fmtDlg::ParseCommandLine */
static uint32_t g_cmd_option = ASRFMT_CMD_UNDEFINED;
static uint32_t g_asr_context = 0u;

/* Logging / recovery counters */
static uint32_t g_log_counts[3];
static uint32_t g_volumes_checked = 0u;
static uint32_t g_volumes_formatted = 0u;
static uint32_t g_volumes_mounted = 0u;
static uint32_t g_volumes_failed = 0u;

/* Shared scratch buffer for host/WASM string exchange (zero imports) */
static uint8_t g_scratch[ASRFMT_SCRATCH_BYTES];

/* Constant SIF section strings from dr_state.cpp */
static const uint8_t k_commands_entry[] =
    "1,3000,0,\"%SystemRoot%\\system32\\asr_fmt.exe\",\"/restore\"";
static const uint8_t k_volumes_section[] = "[ASRFMT.FIXEDVOLUMES]";
static const uint8_t k_media_section[] = "[ASRFMT.REMOVABLEMEDIA]";

/* Byte-loop helpers avoid compiler emitting imported memset/memcpy */
static void c_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t c_strlen_max(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    if (!s) {
        return 0u;
    }
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static void c_copy_str(uint8_t *dst, uint32_t dst_cap, const uint8_t *src) {
    uint32_t i = 0u;
    if (!dst || dst_cap == 0u) {
        return;
    }
    if (src) {
        while (i + 1u < dst_cap && src[i] != 0u) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = 0u;
}

static uint8_t c_tolower(uint8_t ch) {
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') {
        return (uint8_t)(ch + 32u);
    }
    return ch;
}

static uint32_t c_streq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i = 0u;
    if (!a || !b) {
        return 0u;
    }
    while (i < max_len) {
        uint8_t ca = c_tolower(a[i]);
        uint8_t cb = c_tolower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        i++;
    }
    return 1u;
}

static uint32_t c_startswith_ci(const uint8_t *s, const uint8_t *prefix, uint32_t max_len) {
    uint32_t i = 0u;
    if (!s || !prefix) {
        return 0u;
    }
    while (i < max_len && prefix[i] != 0u) {
        if (c_tolower(s[i]) != c_tolower(prefix[i])) {
            return 0u;
        }
        i++;
    }
    return (prefix[i] == 0u) ? 1u : 0u;
}

static uint32_t c_find_substr_ci(const uint8_t *haystack, uint32_t hay_len, const uint8_t *needle) {
    uint32_t nlen = c_strlen_max(needle, 64u);
    uint32_t i;
    if (!haystack || !needle || nlen == 0u || hay_len < nlen) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i + nlen <= hay_len; i++) {
        uint32_t j = 0u;
        while (j < nlen && c_tolower(haystack[i + j]) == c_tolower(needle[j])) {
            j++;
        }
        if (j == nlen) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static uint32_t c_parse_uint(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    if (!s) {
        return 0u;
    }
    while (i < max_len && s[i] >= (uint8_t)'0' && s[i] <= (uint8_t)'9') {
        val = val * 10u + (uint32_t)(s[i] - (uint8_t)'0');
        i++;
    }
    return val;
}

static uint32_t find_volume_slot(uint32_t dw_index) {
    uint32_t i;
    for (i = 0u; i < ASRFMT_MAX_VOLUMES; i++) {
        if (g_volumes[i].in_use && g_volumes[i].dw_index == dw_index) {
            return i;
        }
    }
    return ASRFMT_MAX_VOLUMES;
}

static uint32_t find_media_slot(uint32_t dw_index) {
    uint32_t i;
    for (i = 0u; i < ASRFMT_MAX_REMOVABLE; i++) {
        if (g_media[i].in_use && g_media[i].dw_index == dw_index) {
            return i;
        }
    }
    return ASRFMT_MAX_REMOVABLE;
}

WASM_EXPORT uint32_t asr_fmt_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t asr_fmt_get_scratch_len(void) {
    return ASRFMT_SCRATCH_BYTES;
}

WASM_EXPORT uint32_t asr_fmt_get_commands_entry_ptr(void) {
    return (uint32_t)(uintptr_t)&k_commands_entry[0];
}

WASM_EXPORT uint32_t asr_fmt_get_volumes_section_ptr(void) {
    return (uint32_t)(uintptr_t)&k_volumes_section[0];
}

WASM_EXPORT uint32_t asr_fmt_get_media_section_ptr(void) {
    return (uint32_t)(uintptr_t)&k_media_section[0];
}

WASM_EXPORT void asr_fmt_reset(void) {
    c_zero_bytes((uint8_t *)g_volumes, (uint32_t)sizeof(g_volumes));
    c_zero_bytes((uint8_t *)g_media, (uint32_t)sizeof(g_media));
    g_count_volume = 0u;
    g_count_media = 0u;
    g_bFormatInProgress = 0u;
    g_bFormatSuccessful = 0u;
    g_iFormatPercentComplete = 0u;
    g_bQuickFormat = 0u;
    g_active_format_slot = ASRFMT_MAX_VOLUMES;
    g_cmd_option = ASRFMT_CMD_UNDEFINED;
    g_asr_context = 0u;
    g_log_counts[0] = 0u;
    g_log_counts[1] = 0u;
    g_log_counts[2] = 0u;
    g_volumes_checked = 0u;
    g_volumes_formatted = 0u;
    g_volumes_mounted = 0u;
    g_volumes_failed = 0u;
}

/*
 * Mirrors ASRFMT_LOOKS_LIKE_DOS_DEVICE(name, length) from inc/dr_state.h.
 * Checks for "\DosDevices\" prefix with additional drive/path characters.
 */
WASM_EXPORT uint32_t asr_fmt_looks_like_dos_device(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (!s || len <= ASRFMT_CCH_DOS_DEVICES_PREFIX) {
        return 0u;
    }
    return c_startswith_ci(s, (const uint8_t *)"\\DosDevices\\", len);
}

/*
 * Mirrors ASRFMT_LOOKS_LIKE_VOLUME_GUID(name, length) from inc/dr_state.h.
 * Checks for "\??\Volume{" prefix with trailing GUID characters.
 */
WASM_EXPORT uint32_t asr_fmt_looks_like_volume_guid(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (!s || len <= ASRFMT_CCH_VOLUME_GUID_PREFIX) {
        return 0u;
    }
    return c_startswith_ci(s, (const uint8_t *)"\\??\\Volume{", len);
}

/*
 * Converts NT-namespace volume GUID "\??\Volume{...}" to DOS-namespace
 * "\\?\Volume{...}\" as done in format.cpp:108-115 and asr_dlg.cpp:440-445.
 * Returns written length, or 0 on invalid input or insufficient output capacity.
 */
WASM_EXPORT uint32_t asr_fmt_nt_guid_to_dos_guid(uint32_t src_ptr, uint32_t dst_ptr, uint32_t dst_cap) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t len;
    uint32_t i;

    if (!src || !dst) {
        return 0u;
    }
    len = c_strlen_max(src, ASRFMT_CCH_VOLUME_GUID);
    if (len == 0u || len >= ASRFMT_CCH_VOLUME_GUID) {
        return 0u;
    }
    if (!asr_fmt_looks_like_volume_guid(src_ptr, len)) {
        return 0u;
    }
    if (len + 2u > dst_cap) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
    dst[1] = (uint8_t)'\\';
    dst[len] = (uint8_t)'\\';
    dst[len + 1u] = 0u;
    return len + 1u;
}

/* Classify filesystem name string to ASRFMT_FS_* constant. */
WASM_EXPORT uint32_t asr_fmt_classify_fs(uint32_t fs_ptr) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)fs_ptr;
    uint32_t len;
    if (!s) {
        return ASRFMT_FS_RAW;
    }
    len = c_strlen_max(s, ASRFMT_CCH_FS_NAME);
    if (len == 0u || c_streq_ci(s, (const uint8_t *)"RAW", ASRFMT_CCH_FS_NAME)) {
        return ASRFMT_FS_RAW;
    }
    if (c_streq_ci(s, (const uint8_t *)"FAT", ASRFMT_CCH_FS_NAME) ||
        c_streq_ci(s, (const uint8_t *)"FAT16", ASRFMT_CCH_FS_NAME)) {
        return ASRFMT_FS_FAT;
    }
    if (c_streq_ci(s, (const uint8_t *)"FAT32", ASRFMT_CCH_FS_NAME)) {
        return ASRFMT_FS_FAT32;
    }
    if (c_streq_ci(s, (const uint8_t *)"NTFS", ASRFMT_CCH_FS_NAME)) {
        return ASRFMT_FS_NTFS;
    }
    return ASRFMT_FS_UNKNOWN;
}

/*
 * Validate cluster size for a given filesystem type.
 * 0 is allowed to mean filesystem default (as passed to FMIFS FormatEx).
 */
WASM_EXPORT uint32_t asr_fmt_validate_cluster_size(uint32_t fs_type, uint32_t cluster_size) {
    if (cluster_size == 0u) {
        return ASRFMT_CLUSTER_OK;
    }
    if ((cluster_size & (cluster_size - 1u)) != 0u) {
        return ASRFMT_CLUSTER_NOT_POW2;
    }
    if (cluster_size < 512u) {
        return ASRFMT_CLUSTER_TOO_SMALL;
    }
    if (cluster_size > 65536u) {
        return ASRFMT_CLUSTER_TOO_BIG;
    }
    if (fs_type == ASRFMT_FS_RAW) {
        return ASRFMT_CLUSTER_OK;
    }
    if (fs_type == ASRFMT_FS_NTFS || fs_type == ASRFMT_FS_FAT || fs_type == ASRFMT_FS_FAT32) {
        return ASRFMT_CLUSTER_OK;
    }
    return ASRFMT_CLUSTER_FS_MISMATCH;
}

/* Validate volume label length and forbidden Windows volume label characters. */
WASM_EXPORT uint32_t asr_fmt_validate_label(uint32_t fs_type, uint32_t label_ptr) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)label_ptr;
    uint32_t max_len = (fs_type == ASRFMT_FS_NTFS) ? 32u : 11u;
    uint32_t i;
    if (!s) {
        return ASRFMT_LABEL_OK;
    }
    if (fs_type == ASRFMT_FS_RAW) {
        return ASRFMT_LABEL_OK;
    }
    for (i = 0u; i < ASRFMT_CCH_VOLUME_LABEL && s[i] != 0u; i++) {
        uint8_t ch = s[i];
        if (i >= max_len) {
            return ASRFMT_LABEL_TOO_LONG;
        }
        if (ch < 32u) {
            return ASRFMT_LABEL_BAD_CHAR;
        }
        if (fs_type != ASRFMT_FS_NTFS) {
            /* FAT/FAT32 disallow * ? / \ | . , ; : + = [ ] < > " */
            if (ch == (uint8_t)'*' || ch == (uint8_t)'?' || ch == (uint8_t)'/' ||
                ch == (uint8_t)'\\' || ch == (uint8_t)'|' || ch == (uint8_t)'.' ||
                ch == (uint8_t)',' || ch == (uint8_t)';' || ch == (uint8_t)':' ||
                ch == (uint8_t)'+' || ch == (uint8_t)'=' || ch == (uint8_t)'[' ||
                ch == (uint8_t)']' || ch == (uint8_t)'<' || ch == (uint8_t)'>' ||
                ch == (uint8_t)'"') {
                return ASRFMT_LABEL_BAD_CHAR;
            }
        }
    }
    return ASRFMT_LABEL_OK;
}

/*
 * Register a fixed/discovered volume entry in the static state table.
 * Returns 1 on success, 0 if table is full or index already exists.
 */
WASM_EXPORT uint32_t asr_fmt_add_volume(
    uint32_t dw_index,
    uint32_t drive_type,
    uint32_t fs_type,
    uint32_t cluster_size,
    uint32_t protection_flags,
    uint32_t guid_ptr,
    uint32_t dos_path_ptr,
    uint32_t label_ptr
) {
    uint32_t slot = ASRFMT_MAX_VOLUMES;
    uint32_t i;
    if (find_volume_slot(dw_index) < ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    for (i = 0u; i < ASRFMT_MAX_VOLUMES; i++) {
        if (!g_volumes[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    c_zero_bytes((uint8_t *)&g_volumes[slot], (uint32_t)sizeof(asrfmt_volume_slot_t));
    g_volumes[slot].in_use = 1u;
    g_volumes[slot].dw_index = dw_index;
    g_volumes[slot].drive_type = drive_type;
    g_volumes[slot].fs_type = fs_type;
    g_volumes[slot].dw_cluster_size = cluster_size;
    g_volumes[slot].protection_flags = protection_flags;
    g_volumes[slot].state = ASRFMT_VOL_REGISTERED;
    g_volumes[slot].is_label_intact = 1u;
    c_copy_str(g_volumes[slot].sz_guid, ASRFMT_MAX_GUID_CHARS, (const uint8_t *)(uintptr_t)guid_ptr);
    c_copy_str(g_volumes[slot].sz_dos_path, ASRFMT_MAX_PATH_CHARS, (const uint8_t *)(uintptr_t)dos_path_ptr);
    c_copy_str(g_volumes[slot].sz_label, ASRFMT_MAX_LABEL_CHARS, (const uint8_t *)(uintptr_t)label_ptr);
    g_count_volume++;
    return 1u;
}

/*
 * Two-pass symlink assignment check matching asr_dlg.cpp:399-424.
 * Marks volumes whose szDosPath looks like a volume GUID as assigned.
 * Returns count of entries assigned during this pass.
 */
WASM_EXPORT uint32_t asr_fmt_run_guid_link_pass(void) {
    uint32_t pass;
    uint32_t assigned = 0u;
    uint32_t i;
    for (pass = 0u; pass < 2u; pass++) {
        for (i = 0u; i < ASRFMT_MAX_VOLUMES; i++) {
            if (!g_volumes[i].in_use || g_volumes[i].is_dos_path_assigned) {
                continue;
            }
            uint32_t plen = c_strlen_max(g_volumes[i].sz_dos_path, ASRFMT_MAX_PATH_CHARS);
            if (asr_fmt_looks_like_volume_guid((uint32_t)(uintptr_t)g_volumes[i].sz_dos_path, plen)) {
                g_volumes[i].is_dos_path_assigned = 1u;
                g_volumes[i].state = ASRFMT_VOL_LINK_ASSIGNED;
                assigned++;
            }
        }
    }
    return assigned;
}

WASM_EXPORT uint32_t asr_fmt_set_dos_assigned(uint32_t dw_index, uint32_t assigned) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    g_volumes[slot].is_dos_path_assigned = assigned ? 1u : 0u;
    if (assigned && g_volumes[slot].state == ASRFMT_VOL_REGISTERED) {
        g_volumes[slot].state = ASRFMT_VOL_LINK_ASSIGNED;
    }
    return 1u;
}

/*
 * Evaluates IsFsTypeOkay() from base/fs/utils/asr_fmt/format.cpp:74-142.
 * Returns 1 if filesystem matches (or expected FS is RAW), 0 otherwise.
 * Updates volume is_fs_okay, is_label_intact, is_volume_intact, needs_format.
 */
WASM_EXPORT uint32_t asr_fmt_check_fs_type_okay(
    uint32_t dw_index,
    uint32_t actual_fs_type,
    uint32_t actual_label_ptr,
    uint32_t volume_accessible,
    uint32_t volume_intact
) {
    uint32_t slot = find_volume_slot(dw_index);
    uint32_t fs_okay = 1u;
    uint32_t label_intact = 1u;
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    if (g_volumes[slot].state < ASRFMT_VOL_CHECKED) {
        g_volumes_checked++;
    }
    if (g_volumes[slot].fs_type == ASRFMT_FS_RAW) {
        /* format.cpp:95: no check for RAW volumes */
        fs_okay = 1u;
        label_intact = 1u;
    } else if (!volume_accessible || actual_fs_type != g_volumes[slot].fs_type) {
        fs_okay = 0u;
        label_intact = 0u;
    } else if (!c_streq_ci((const uint8_t *)(uintptr_t)actual_label_ptr,
                           g_volumes[slot].sz_label, ASRFMT_MAX_LABEL_CHARS)) {
        label_intact = 0u;
    }
    g_volumes[slot].is_fs_okay = fs_okay;
    g_volumes[slot].is_label_intact = label_intact;
    g_volumes[slot].is_volume_intact = (fs_okay && volume_intact) ? 1u : 0u;
    g_volumes[slot].needs_format = g_volumes[slot].is_volume_intact ? 0u : 1u;
    g_volumes[slot].state = g_volumes[slot].is_volume_intact ? ASRFMT_VOL_READY : ASRFMT_VOL_CHECKED;
    return fs_okay;
}

/*
 * Check whether a volume may be formatted by ASR recovery.
 * Enforces DRIVE_FIXED (asr_dlg.cpp:463) plus boot/system/cluster/pagefile
 * protection flags and FS/cluster/label validation.
 */
WASM_EXPORT uint32_t asr_fmt_can_format_volume(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return ASRFMT_CANFMT_NOT_FOUND;
    }
    if (g_bFormatInProgress) {
        return ASRFMT_CANFMT_BUSY;
    }
    if (g_volumes[slot].drive_type != ASRFMT_DRIVE_FIXED) {
        return ASRFMT_CANFMT_NOT_FIXED;
    }
    if (g_volumes[slot].protection_flags & ASRFMT_PROT_SYSTEM_VOL) {
        return ASRFMT_CANFMT_PROTECTED_SYSTEM;
    }
    if (g_volumes[slot].protection_flags & ASRFMT_PROT_BOOT_VOL) {
        return ASRFMT_CANFMT_PROTECTED_BOOT;
    }
    if (g_volumes[slot].protection_flags & ASRFMT_PROT_CLUSTER_SHARED) {
        return ASRFMT_CANFMT_PROTECTED_CLUSTER;
    }
    if (g_volumes[slot].protection_flags & ASRFMT_PROT_PAGEFILE_VOL) {
        return ASRFMT_CANFMT_PROTECTED_PAGE;
    }
    if (g_volumes[slot].fs_type == ASRFMT_FS_UNKNOWN) {
        return ASRFMT_CANFMT_BAD_FS;
    }
    if (asr_fmt_validate_cluster_size(g_volumes[slot].fs_type, g_volumes[slot].dw_cluster_size) != ASRFMT_CLUSTER_OK) {
        return ASRFMT_CANFMT_BAD_CLUSTER;
    }
    if (asr_fmt_validate_label(g_volumes[slot].fs_type, (uint32_t)(uintptr_t)g_volumes[slot].sz_label) != ASRFMT_LABEL_OK) {
        return ASRFMT_CANFMT_BAD_LABEL;
    }
    return ASRFMT_CANFMT_OK;
}

/* Begin format state transition mirroring FormatVolume() in format.cpp. */
WASM_EXPORT uint32_t asr_fmt_begin_format(uint32_t dw_index, uint32_t quick_format) {
    uint32_t reason = asr_fmt_can_format_volume(dw_index);
    uint32_t slot;
    if (reason != ASRFMT_CANFMT_OK) {
        return reason;
    }
    slot = find_volume_slot(dw_index);
    g_bQuickFormat = quick_format ? 1u : 0u;
    g_bFormatInProgress = 1u;
    g_bFormatSuccessful = 1u;
    g_iFormatPercentComplete = 0u;
    g_active_format_slot = slot;
    g_volumes[slot].state = ASRFMT_VOL_FORMATTING;
    g_volumes[slot].format_attempts++;
    g_volumes[slot].last_error = 0u;
    return ASRFMT_CANFMT_OK;
}

/*
 * Direct port of FmIfsCallback() from base/fs/utils/asr_fmt/format.cpp:251-294.
 * param carries PercentCompleted for FMIFS_PERCENT_COMPLETED or Success (0/1)
 * for FMIFS_FINISHED.
 */
WASM_EXPORT uint32_t asr_fmt_fmifs_callback(uint32_t packet_type, uint32_t param) {
    switch (packet_type) {
    case FMIFS_PERCENT_COMPLETED:
        g_iFormatPercentComplete = param;
        break;

    case FMIFS_FORMATTING_DESTINATION:
    case FMIFS_INSERT_DISK:
    case FMIFS_FORMAT_REPORT:
    case FMIFS_HIDDEN_STATUS:
        break;

    case FMIFS_FINISHED:
        g_bFormatSuccessful = (g_bFormatSuccessful && param) ? 1u : 0u;
        g_iFormatPercentComplete = 101u;
        g_bFormatInProgress = 0u;
        if (g_active_format_slot < ASRFMT_MAX_VOLUMES) {
            if (g_bFormatSuccessful) {
                g_volumes[g_active_format_slot].needs_format = 0u;
                g_volumes[g_active_format_slot].state = ASRFMT_VOL_MOUNTED;
                g_volumes_formatted++;
            } else {
                g_volumes[g_active_format_slot].state = ASRFMT_VOL_ERROR;
                g_volumes_failed++;
            }
        }
        g_active_format_slot = ASRFMT_MAX_VOLUMES;
        break;

    case FMIFS_INCOMPATIBLE_FS:
    case FMIFS_INCOMPATIBLE_MEDIA:
    case FMIFS_ACCESS_DENIED:
    case FMIFS_MEDIA_WRITE_PROTECTED:
    case FMIFS_CANT_LOCK:
    case FMIFS_BAD_LABEL:
    case FMIFS_CANT_QUICK_FORMAT:
    case FMIFS_IO_ERROR:
    case FMIFS_VOLUME_TOO_SMALL:
    case FMIFS_VOLUME_TOO_BIG:
    case FMIFS_CLUSTER_SIZE_TOO_SMALL:
    case FMIFS_CLUSTER_SIZE_TOO_BIG:
        g_bFormatSuccessful = 0u;
        if (g_active_format_slot < ASRFMT_MAX_VOLUMES) {
            g_volumes[g_active_format_slot].last_error = packet_type;
        }
        break;

    default:
        break;
    }
    return 1u;
}

/* Mark a formatted volume as mounted and ready (mirrors MountFileSystem). */
WASM_EXPORT uint32_t asr_fmt_mount_volume(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    if (g_volumes[slot].state == ASRFMT_VOL_ERROR || g_volumes[slot].state == ASRFMT_VOL_FORMATTING) {
        return 0u;
    }
    if (g_volumes[slot].state < ASRFMT_VOL_READY) {
        g_volumes[slot].state = ASRFMT_VOL_READY;
        g_volumes_mounted++;
    }
    return 1u;
}

/* Register removable media entry from [ASRFMT.REMOVABLEMEDIA]. */
WASM_EXPORT uint32_t asr_fmt_add_removable(
    uint32_t dw_index,
    uint32_t device_ptr,
    uint32_t guid_ptr,
    uint32_t dos_path_ptr
) {
    uint32_t slot = ASRFMT_MAX_REMOVABLE;
    uint32_t i;
    if (find_media_slot(dw_index) < ASRFMT_MAX_REMOVABLE) {
        return 0u;
    }
    for (i = 0u; i < ASRFMT_MAX_REMOVABLE; i++) {
        if (!g_media[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == ASRFMT_MAX_REMOVABLE) {
        return 0u;
    }
    c_zero_bytes((uint8_t *)&g_media[slot], (uint32_t)sizeof(asrfmt_media_slot_t));
    g_media[slot].in_use = 1u;
    g_media[slot].dw_index = dw_index;
    c_copy_str(g_media[slot].sz_device_path, ASRFMT_MAX_PATH_CHARS, (const uint8_t *)(uintptr_t)device_ptr);
    c_copy_str(g_media[slot].sz_volume_guid, ASRFMT_MAX_GUID_CHARS, (const uint8_t *)(uintptr_t)guid_ptr);
    c_copy_str(g_media[slot].sz_dos_path, ASRFMT_MAX_PATH_CHARS, (const uint8_t *)(uintptr_t)dos_path_ptr);
    g_count_media++;
    return 1u;
}

WASM_EXPORT uint32_t asr_fmt_assign_removable(uint32_t dw_index, uint32_t guid_ok, uint32_t dos_ok) {
    uint32_t slot = find_media_slot(dw_index);
    if (slot == ASRFMT_MAX_REMOVABLE) {
        return 0u;
    }
    g_media[slot].guid_assigned = guid_ok ? 1u : 0u;
    g_media[slot].dos_assigned = dos_ok ? 1u : 0u;
    return 1u;
}

/*
 * Direct port of CAsr_fmtDlg::ParseCommandLine() from asr_dlg.cpp:645-731.
 * Sets g_cmd_option, g_asr_context, and g_bQuickFormat.
 */
WASM_EXPORT uint32_t asr_fmt_parse_cmdline(uint32_t cmd_ptr, uint32_t is_gui_mode_asr) {
    const uint8_t *cmd = (const uint8_t *)(uintptr_t)cmd_ptr;
    uint32_t len = c_strlen_max(cmd, 1024u);
    uint32_t pos;

    g_asr_context = 0u;
    g_cmd_option = ASRFMT_CMD_DISPLAY_HELP;

    if (len == 0u) {
        return g_cmd_option;
    }

    if (c_find_substr_ci(cmd, len, (const uint8_t *)"/backup") != 0xFFFFFFFFu) {
        pos = c_find_substr_ci(cmd, len, (const uint8_t *)"/context=");
        if (pos != 0xFFFFFFFFu) {
            g_asr_context = c_parse_uint(cmd + pos + 9u, len - (pos + 9u));
            g_cmd_option = ASRFMT_CMD_BACKUP;
            return g_cmd_option;
        }
    } else if (c_find_substr_ci(cmd, len, (const uint8_t *)"/restore") != 0xFFFFFFFFu) {
        if (c_find_substr_ci(cmd, len, (const uint8_t *)"/full") != 0xFFFFFFFFu) {
            g_bQuickFormat = 0u;
        } else if (c_find_substr_ci(cmd, len, (const uint8_t *)"/quick") != 0xFFFFFFFFu) {
            g_bQuickFormat = 1u;
        } else if (is_gui_mode_asr) {
            g_bQuickFormat = 0u;
        } else {
            g_bQuickFormat = 1u;
        }
        if (c_find_substr_ci(cmd, len, (const uint8_t *)"/sifpath=") != 0xFFFFFFFFu) {
            g_cmd_option = ASRFMT_CMD_RESTORE;
            return g_cmd_option;
        }
    }

    return g_cmd_option;
}

WASM_EXPORT uint32_t asr_fmt_log_message(uint32_t severity) {
    if (severity > ASRFMT_SEVERITY_ERROR) {
        return 0u;
    }
    g_log_counts[severity]++;
    return g_log_counts[severity];
}

WASM_EXPORT uint32_t asr_fmt_get_log_count(uint32_t severity) {
    if (severity > ASRFMT_SEVERITY_ERROR) {
        return 0u;
    }
    return g_log_counts[severity];
}

WASM_EXPORT uint32_t asr_fmt_get_cmd_option(void) {
    return g_cmd_option;
}

WASM_EXPORT uint32_t asr_fmt_get_asr_context(void) {
    return g_asr_context;
}

WASM_EXPORT uint32_t asr_fmt_get_quick_format(void) {
    return g_bQuickFormat;
}

WASM_EXPORT uint32_t asr_fmt_get_format_in_progress(void) {
    return g_bFormatInProgress;
}

WASM_EXPORT uint32_t asr_fmt_get_format_successful(void) {
    return g_bFormatSuccessful;
}

WASM_EXPORT uint32_t asr_fmt_get_format_percent(void) {
    return g_iFormatPercentComplete;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_count(void) {
    return g_count_volume;
}

WASM_EXPORT uint32_t asr_fmt_get_removable_count(void) {
    return g_count_media;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_state(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return ASRFMT_VOL_FREE;
    }
    return g_volumes[slot].state;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_needs_format(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    return g_volumes[slot].needs_format;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_label_intact(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    return g_volumes[slot].is_label_intact;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_dos_assigned(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    return g_volumes[slot].is_dos_path_assigned;
}

WASM_EXPORT uint32_t asr_fmt_get_volume_last_error(uint32_t dw_index) {
    uint32_t slot = find_volume_slot(dw_index);
    if (slot == ASRFMT_MAX_VOLUMES) {
        return 0u;
    }
    return g_volumes[slot].last_error;
}

WASM_EXPORT uint32_t asr_fmt_get_volumes_checked(void) {
    return g_volumes_checked;
}

WASM_EXPORT uint32_t asr_fmt_get_volumes_formatted(void) {
    return g_volumes_formatted;
}

WASM_EXPORT uint32_t asr_fmt_get_volumes_mounted(void) {
    return g_volumes_mounted;
}

WASM_EXPORT uint32_t asr_fmt_get_volumes_failed(void) {
    return g_volumes_failed;
}

WASM_EXPORT uint32_t asr_fmt_get_overall_progress_pct(void) {
    uint32_t done = 0u;
    uint32_t i;
    if (g_count_volume == 0u) {
        return 100u;
    }
    for (i = 0u; i < ASRFMT_MAX_VOLUMES; i++) {
        if (!g_volumes[i].in_use) {
            continue;
        }
        if (g_volumes[i].state == ASRFMT_VOL_READY || g_volumes[i].state == ASRFMT_VOL_ERROR) {
            done++;
        }
    }
    return (done * 100u) / g_count_volume;
}
