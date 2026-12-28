/*
 * NT 5.1 (Windows XP) sfilter.sys file system filter driver helpers
 * ported to standalone freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/fltsamples/sfilter/sfilter.c:
 *       MAX_DEVNAME_LENGTH, SFLT_POOL_TAG, SFDEBUG_* flags,
 *       IS_DESIRED_DEVICE_TYPE, IS_WINDOWS2000 / IS_WINDOWSXP /
 *       IS_WINDOWSXP_OR_LATER / IS_WINDOWSDOTNET_OR_LATER,
 *       DeviceTypeNames[], DriverEntry MajorFunction & FastIoDispatch
 *       wiring, SfFsNotification, SfPassThrough, SfCreate,
 *       SfCleanupClose, SfFsControl, SfAttachToFileSystemDevice,
 *       SfDetachFromFileSystemDevice, SfIsAttachedToDevice,
 *       SfPreFsFilterPassThrough, SfPostFsFilterPassThrough
 *   - base/ntos/inc/io.h & public/ddk/inc/ntddk.h:
 *       FILE_DEVICE_CD_ROM_FILE_SYSTEM, FILE_DEVICE_DISK_FILE_SYSTEM,
 *       FILE_DEVICE_NETWORK_FILE_SYSTEM, FILE_DEVICE_SECURE_OPEN,
 *       DO_BUFFERED_IO, DO_DIRECT_IO, DO_DEVICE_INITIALIZING,
 *       DO_POWER_PAGABLE, IRP_MJ_*, IRP_MN_*
 *   - public/sdk/inc/winioctl.h:
 *       FSCTL_DISMOUNT_VOLUME
 *   - public/sdk/inc/ntstatus.h:
 *       NTSTATUS return codes
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * No 64-bit arithmetic, no memcpy/memset emission, uint32_t/uint8_t exports.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                  0x00000000U
#define STATUS_INVALID_PARAMETER        0xC000000DU
#define STATUS_NO_SUCH_DEVICE           0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST   0xC0000010U
#define STATUS_MORE_PROCESSING_REQUIRED 0xC0000016U
#define STATUS_OBJECT_NAME_COLLISION    0xC0000035U
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009AU
#define STATUS_NOT_FOUND                0xC0000225U

/* ---- Pool tag and limits (base/fs/fltsamples/sfilter/sfilter.c) ---- */

#define SFLT_POOL_TAG                   0x746C4653U /* 'tlFS' */
#define MAX_DEVNAME_LENGTH              64U
#define SF_MAX_ATTACHED_DEVICES         32U
#define SF_INVALID_SLOT                 0xFFFFFFFFU

/* ---- SFDEBUG_* flags (base/fs/fltsamples/sfilter/sfilter.c:498-503) ---- */

#define SFDEBUG_DISPLAY_ATTACHMENT_NAMES 0x00000001U
#define SFDEBUG_DISPLAY_CREATE_NAMES     0x00000002U
#define SFDEBUG_GET_CREATE_NAMES         0x00000004U
#define SFDEBUG_DO_CREATE_COMPLETION     0x00000008U
#define SFDEBUG_ATTACH_TO_FSRECOGNIZER   0x00000010U
#define SFDEBUG_ATTACH_TO_SHADOW_COPIES  0x00000020U
#define SFDEBUG_VALID_MASK               0x0000003FU

#define SFDEBUG_CREATE_COMPLETION_MASK \
    (SFDEBUG_DO_CREATE_COMPLETION | SFDEBUG_GET_CREATE_NAMES | SFDEBUG_DISPLAY_CREATE_NAMES)

/* ---- Device types & flags (base/ntos/inc/io.h, public/ddk/inc/ntddk.h) ---- */

#define FILE_DEVICE_CD_ROM_FILE_SYSTEM  0x00000003U
#define FILE_DEVICE_DISK_FILE_SYSTEM    0x00000008U
#define FILE_DEVICE_FILE_SYSTEM         0x00000009U
#define FILE_DEVICE_NETWORK_FILE_SYSTEM 0x00000014U
#define FILE_DEVICE_SECURE_OPEN         0x00000100U

#define DO_BUFFERED_IO                  0x00000004U
#define DO_DIRECT_IO                    0x00000010U
#define DO_DEVICE_INITIALIZING          0x00000080U
#define DO_POWER_PAGABLE                0x00002000U

#define SF_PROPAGATE_FLAGS_MASK \
    (DO_BUFFERED_IO | DO_DIRECT_IO | DO_POWER_PAGABLE)

/* ---- IRP major/minor & FSCTL codes (base/ntos/inc/io.h, winioctl.h) ---- */

#define IRP_MJ_CREATE                   0x00U
#define IRP_MJ_CREATE_NAMED_PIPE        0x01U
#define IRP_MJ_CLOSE                    0x02U
#define IRP_MJ_FILE_SYSTEM_CONTROL      0x0DU
#define IRP_MJ_CLEANUP                  0x12U
#define IRP_MJ_CREATE_MAILSLOT          0x13U
#define IRP_MJ_MAXIMUM_FUNCTION         0x1BU

#define IRP_MN_USER_FS_REQUEST          0x00U
#define IRP_MN_MOUNT_VOLUME             0x01U
#define IRP_MN_LOAD_FILE_SYSTEM         0x03U

/* CTL_CODE(FILE_DEVICE_FILE_SYSTEM, 8, METHOD_BUFFERED, FILE_ANY_ACCESS) */
#define FSCTL_DISMOUNT_VOLUME           0x00090020U

/* ---- OS version classes (base/fs/fltsamples/sfilter/sfilter.c:373-395) ---- */

#define SF_OS_OTHER                     0U
#define SF_OS_WINDOWS2000               1U
#define SF_OS_WINDOWSXP                 2U
#define SF_OS_WINDOWSDOTNET_OR_LATER    3U

/* ---- FS notification decisions ---- */

#define SF_FSNOTIFY_SKIP_TYPE           0U
#define SF_FSNOTIFY_SKIP_FSREC          1U
#define SF_FSNOTIFY_SKIP_SHADOW         2U
#define SF_FSNOTIFY_ATTACH              3U
#define SF_FSNOTIFY_DETACH              4U

/* ---- IRP classification actions ---- */

#define SF_IRP_INVALID                  0U
#define SF_IRP_PASS_THROUGH             1U
#define SF_IRP_REJECT_CONTROL_CREATE    2U
#define SF_IRP_CREATE_PASS_THROUGH      3U
#define SF_IRP_CREATE_WITH_COMPLETION   4U
#define SF_IRP_CLEANUP_CLOSE            5U
#define SF_IRP_FSCTRL_PASS_THROUGH      6U
#define SF_IRP_FSCTRL_MOUNT_VOLUME      7U
#define SF_IRP_FSCTRL_LOAD_FS           8U
#define SF_IRP_FSCTRL_DISMOUNT_VOLUME   9U

/* ---- FastIO operation ids (sfilter.c DriverEntry lines 1249-1270) ---- */

#define SF_FASTIO_CHECK_IF_POSSIBLE          0U
#define SF_FASTIO_READ                       1U
#define SF_FASTIO_WRITE                      2U
#define SF_FASTIO_QUERY_BASIC_INFO           3U
#define SF_FASTIO_QUERY_STANDARD_INFO        4U
#define SF_FASTIO_LOCK                       5U
#define SF_FASTIO_UNLOCK_SINGLE              6U
#define SF_FASTIO_UNLOCK_ALL                 7U
#define SF_FASTIO_UNLOCK_ALL_BY_KEY          8U
#define SF_FASTIO_DEVICE_CONTROL             9U
#define SF_FASTIO_DETACH_DEVICE             10U
#define SF_FASTIO_QUERY_NETWORK_OPEN_INFO   11U
#define SF_FASTIO_MDL_READ                  12U
#define SF_FASTIO_MDL_READ_COMPLETE         13U
#define SF_FASTIO_PREPARE_MDL_WRITE         14U
#define SF_FASTIO_MDL_WRITE_COMPLETE        15U
#define SF_FASTIO_READ_COMPRESSED           16U
#define SF_FASTIO_WRITE_COMPRESSED          17U
#define SF_FASTIO_MDL_READ_COMPLETE_COMP    18U
#define SF_FASTIO_MDL_WRITE_COMPLETE_COMP   19U
#define SF_FASTIO_QUERY_OPEN                20U
/* 6 FastIO callbacks bypassed by legacy filters (sfilter.c lines 1226-1232) */
#define SF_FASTIO_ACQUIRE_FOR_CREATE_SEC    21U
#define SF_FASTIO_RELEASE_FOR_CREATE_SEC    22U
#define SF_FASTIO_ACQUIRE_FOR_MOD_WRITE     23U
#define SF_FASTIO_RELEASE_FOR_MOD_WRITE     24U
#define SF_FASTIO_ACQUIRE_FOR_CC_FLUSH      25U
#define SF_FASTIO_RELEASE_FOR_CC_FLUSH      26U
#define SF_FASTIO_OP_COUNT                  27U

/* ---- FastIO classification actions ---- */

#define SF_FASTIO_INVALID               0U
#define SF_FASTIO_PASS_THROUGH          1U
#define SF_FASTIO_RETURN_FALSE          2U
#define SF_FASTIO_DETACH                3U
#define SF_FASTIO_BYPASS_FSFILTER_CB    4U

/* ---- Slot field selectors ---- */

#define SF_FIELD_IN_USE                 0U
#define SF_FIELD_FILTER_DEV_OBJ         1U
#define SF_FIELD_ATTACHED_TO_DEV_OBJ    2U
#define SF_FIELD_STORAGE_STACK_DEV_OBJ  3U
#define SF_FIELD_DEVICE_TYPE            4U
#define SF_FIELD_TARGET_FLAGS           5U
#define SF_FIELD_PROPAGATED_FLAGS       6U
#define SF_FIELD_FLAGS_BITS             7U
#define SF_FIELD_ATTACH_GEN             8U
#define SF_FIELD_IRP_COUNT              9U
#define SF_FIELD_FASTIO_COUNT          10U
#define SF_FIELD_FSCTRL_COUNT          11U
#define SF_FIELD_DISMOUNT_COUNT        12U

/* Bitmask returned by SF_FIELD_FLAGS_BITS */
#define SF_ENTRY_IS_FS_RECOGNIZER       0x01U
#define SF_ENTRY_IS_SHADOW_COPY         0x02U
#define SF_ENTRY_IS_MOUNTED_VOLUME      0x04U

/* ---- Stat selectors ---- */

#define SF_STAT_ATTACH_OK               0U
#define SF_STAT_ATTACH_SKIP_TYPE        1U
#define SF_STAT_ATTACH_SKIP_FSREC       2U
#define SF_STAT_ATTACH_SKIP_SHADOW      3U
#define SF_STAT_ATTACH_DUPLICATE        4U
#define SF_STAT_ATTACH_FULL             5U
#define SF_STAT_DETACH_OK               6U
#define SF_STAT_DETACH_MISS             7U
#define SF_STAT_IRP_TOTAL               8U
#define SF_STAT_IRP_CREATE_PASS         9U
#define SF_STAT_IRP_CREATE_COMPLETION  10U
#define SF_STAT_IRP_CREATE_REJECT_CDO  11U
#define SF_STAT_IRP_CLEANUP_CLOSE      12U
#define SF_STAT_IRP_FSCTRL_MOUNT       13U
#define SF_STAT_IRP_FSCTRL_LOAD_FS     14U
#define SF_STAT_IRP_FSCTRL_DISMOUNT    15U
#define SF_STAT_IRP_PASS_THROUGH       16U
#define SF_STAT_FASTIO_PASS            17U
#define SF_STAT_FASTIO_RETURN_FALSE    18U
#define SF_STAT_FASTIO_BYPASS_CB       19U
#define SF_STAT_FSFILTER_PRE_CB        20U
#define SF_STAT_FSFILTER_POST_CB       21U
#define SF_STAT_COUNT                  22U

/* ---- Device type names (base/fs/fltsamples/sfilter/sfilter.c:521-580) ---- */

static const char *const g_device_type_names[] = {
    "",
    "BEEP",
    "CD_ROM",
    "CD_ROM_FILE_SYSTEM",
    "CONTROLLER",
    "DATALINK",
    "DFS",
    "DISK",
    "DISK_FILE_SYSTEM",
    "FILE_SYSTEM",
    "INPORT_PORT",
    "KEYBOARD",
    "MAILSLOT",
    "MIDI_IN",
    "MIDI_OUT",
    "MOUSE",
    "MULTI_UNC_PROVIDER",
    "NAMED_PIPE",
    "NETWORK",
    "NETWORK_BROWSER",
    "NETWORK_FILE_SYSTEM",
    "NULL",
    "PARALLEL_PORT",
    "PHYSICAL_NETCARD",
    "PRINTER",
    "SCANNER",
    "SERIAL_MOUSE_PORT",
    "SERIAL_PORT",
    "SCREEN",
    "SOUND",
    "STREAMS",
    "TAPE",
    "TAPE_FILE_SYSTEM",
    "TRANSPORT",
    "UNKNOWN",
    "VIDEO",
    "VIRTUAL_DISK",
    "WAVE_IN",
    "WAVE_OUT",
    "8042_PORT",
    "NETWORK_REDIRECTOR",
    "BATTERY",
    "BUS_EXTENDER",
    "MODEM",
    "VDM",
    "MASS_STORAGE",
    "SMB",
    "KS",
    "CHANGER",
    "SMARTCARD",
    "ACPI",
    "DVD",
    "FULLSCREEN_VIDEO",
    "DFS_FILE_SYSTEM",
    "DFS_VOLUME",
    "SERENUM",
    "TERMSRV",
    "KSEC"
};

#define SF_DEVICE_TYPE_COUNT \
    ((uint32_t)(sizeof(g_device_type_names) / sizeof(g_device_type_names[0])))

static const char g_unknown_device_type[] = "[Unknown]";

/* ---- Static state ---- */

typedef struct {
    uint32_t in_use;
    uint32_t filter_dev_obj;
    uint32_t attached_to_dev_obj;
    uint32_t storage_stack_dev_obj;
    uint32_t device_type;
    uint32_t target_flags;
    uint32_t propagated_flags;
    uint32_t entry_flags;
    uint32_t attach_gen;
    uint32_t irp_count;
    uint32_t fastio_count;
    uint32_t fsctrl_count;
    uint32_t dismount_count;
} sf_device_slot_t;

static sf_device_slot_t g_slots[SF_MAX_ATTACHED_DEVICES];
static uint32_t g_stats[SF_STAT_COUNT];
static uint32_t g_sf_debug = 0U;
static uint32_t g_os_major = 5U;
static uint32_t g_os_minor = 1U;
static uint32_t g_next_gen = 1U;

/* Byte-loop zero helper to avoid libc memset emission in freestanding wasm. */
static void sf_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = 0U;
    }
}

static uint32_t sf_cstr_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Core predicates matching sfilter.c macros ---- */

WASM_EXPORT uint32_t sf_get_pool_tag(void) {
    return SFLT_POOL_TAG;
}

WASM_EXPORT uint32_t sf_is_desired_device_type(uint32_t device_type) {
    return (device_type == FILE_DEVICE_DISK_FILE_SYSTEM ||
            device_type == FILE_DEVICE_CD_ROM_FILE_SYSTEM ||
            device_type == FILE_DEVICE_NETWORK_FILE_SYSTEM) ? 1U : 0U;
}

WASM_EXPORT uint32_t sf_get_os_version_class(void) {
    if (g_os_major == 5U && g_os_minor == 0U) {
        return SF_OS_WINDOWS2000;
    }
    if (g_os_major == 5U && g_os_minor == 1U) {
        return SF_OS_WINDOWSXP;
    }
    if ((g_os_major == 5U && g_os_minor >= 2U) || g_os_major > 5U) {
        return SF_OS_WINDOWSDOTNET_OR_LATER;
    }
    return SF_OS_OTHER;
}

WASM_EXPORT void sf_set_os_version(uint32_t os_major, uint32_t os_minor) {
    g_os_major = os_major;
    g_os_minor = os_minor;
}

WASM_EXPORT void sf_set_debug_flags(uint32_t debug_flags) {
    g_sf_debug = debug_flags & SFDEBUG_VALID_MASK;
}

WASM_EXPORT uint32_t sf_get_debug_flags(void) {
    return g_sf_debug;
}

WASM_EXPORT void sf_reset(uint32_t os_major, uint32_t os_minor, uint32_t debug_flags) {
    sf_zero_bytes((uint8_t *)g_slots, (uint32_t)sizeof(g_slots));
    sf_zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
    g_os_major = os_major;
    g_os_minor = os_minor;
    g_sf_debug = debug_flags & SFDEBUG_VALID_MASK;
    g_next_gen = 1U;
}

WASM_EXPORT uint32_t sf_device_type_name_ptr(uint32_t device_type) {
    if (device_type > 0U && device_type < SF_DEVICE_TYPE_COUNT) {
        return (uint32_t)(uintptr_t)g_device_type_names[device_type];
    }
    return (uint32_t)(uintptr_t)g_unknown_device_type;
}

WASM_EXPORT uint32_t sf_device_type_name_len(uint32_t device_type) {
    if (device_type > 0U && device_type < SF_DEVICE_TYPE_COUNT) {
        return sf_cstr_len(g_device_type_names[device_type]);
    }
    return sf_cstr_len(g_unknown_device_type);
}

/*
 * Mirrors flag propagation before IoAttachDeviceToDeviceStack in
 * SfAttachToFileSystemDevice / SfAttachToMountedDevice.
 */
WASM_EXPORT uint32_t sf_propagate_device_flags(uint32_t target_flags) {
    return target_flags & SF_PROPAGATE_FLAGS_MASK;
}

/* ---- SfFsNotification decision helper ---- */

WASM_EXPORT uint32_t sf_fs_notification_decide(
    uint32_t device_type,
    uint8_t fs_active,
    uint8_t is_fs_recognizer,
    uint8_t is_shadow_copy
) {
    if (!fs_active) {
        return SF_FSNOTIFY_DETACH;
    }
    if (!sf_is_desired_device_type(device_type)) {
        return SF_FSNOTIFY_SKIP_TYPE;
    }
    if (is_fs_recognizer && ((g_sf_debug & SFDEBUG_ATTACH_TO_FSRECOGNIZER) == 0U)) {
        return SF_FSNOTIFY_SKIP_FSREC;
    }
    if (is_shadow_copy && ((g_sf_debug & SFDEBUG_ATTACH_TO_SHADOW_COPIES) == 0U)) {
        return SF_FSNOTIFY_SKIP_SHADOW;
    }
    return SF_FSNOTIFY_ATTACH;
}

/* ---- Device attachment table ---- */

WASM_EXPORT uint32_t sf_find_attached_slot(uint32_t target_dev_obj) {
    uint32_t i;
    if (target_dev_obj == 0U) {
        return SF_INVALID_SLOT;
    }
    for (i = 0U; i < SF_MAX_ATTACHED_DEVICES; i++) {
        if (g_slots[i].in_use && g_slots[i].attached_to_dev_obj == target_dev_obj) {
            return i;
        }
    }
    return SF_INVALID_SLOT;
}

WASM_EXPORT uint32_t sf_is_attached(uint32_t target_dev_obj) {
    return (sf_find_attached_slot(target_dev_obj) != SF_INVALID_SLOT) ? 1U : 0U;
}

WASM_EXPORT uint32_t sf_get_attached_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < SF_MAX_ATTACHED_DEVICES; i++) {
        if (g_slots[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t sf_attach_device(
    uint32_t filter_dev_obj,
    uint32_t target_dev_obj,
    uint32_t storage_dev_obj,
    uint32_t device_type,
    uint32_t target_flags,
    uint8_t is_fs_recognizer,
    uint8_t is_shadow_copy,
    uint8_t is_mounted_volume
) {
    uint32_t i;
    uint32_t decision;
    uint32_t entry_flags = 0U;

    if (filter_dev_obj == 0U || target_dev_obj == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    decision = sf_fs_notification_decide(device_type, 1U, is_fs_recognizer, is_shadow_copy);
    if (decision == SF_FSNOTIFY_SKIP_TYPE) {
        g_stats[SF_STAT_ATTACH_SKIP_TYPE]++;
        return STATUS_SUCCESS;
    }
    if (decision == SF_FSNOTIFY_SKIP_FSREC) {
        g_stats[SF_STAT_ATTACH_SKIP_FSREC]++;
        return STATUS_SUCCESS;
    }
    if (decision == SF_FSNOTIFY_SKIP_SHADOW) {
        g_stats[SF_STAT_ATTACH_SKIP_SHADOW]++;
        return STATUS_SUCCESS;
    }

    if (sf_find_attached_slot(target_dev_obj) != SF_INVALID_SLOT) {
        g_stats[SF_STAT_ATTACH_DUPLICATE]++;
        return STATUS_OBJECT_NAME_COLLISION;
    }

    for (i = 0U; i < SF_MAX_ATTACHED_DEVICES; i++) {
        if (!g_slots[i].in_use) {
            if (is_fs_recognizer) {
                entry_flags |= SF_ENTRY_IS_FS_RECOGNIZER;
            }
            if (is_shadow_copy) {
                entry_flags |= SF_ENTRY_IS_SHADOW_COPY;
            }
            if (is_mounted_volume) {
                entry_flags |= SF_ENTRY_IS_MOUNTED_VOLUME;
            }
            g_slots[i].in_use = 1U;
            g_slots[i].filter_dev_obj = filter_dev_obj;
            g_slots[i].attached_to_dev_obj = target_dev_obj;
            g_slots[i].storage_stack_dev_obj = storage_dev_obj;
            g_slots[i].device_type = device_type;
            g_slots[i].target_flags = target_flags;
            g_slots[i].propagated_flags = sf_propagate_device_flags(target_flags);
            g_slots[i].entry_flags = entry_flags;
            g_slots[i].attach_gen = g_next_gen++;
            g_slots[i].irp_count = 0U;
            g_slots[i].fastio_count = 0U;
            g_slots[i].fsctrl_count = 0U;
            g_slots[i].dismount_count = 0U;
            g_stats[SF_STAT_ATTACH_OK]++;
            return STATUS_SUCCESS;
        }
    }

    g_stats[SF_STAT_ATTACH_FULL]++;
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT uint32_t sf_detach_device(uint32_t target_dev_obj) {
    uint32_t slot = sf_find_attached_slot(target_dev_obj);
    if (slot == SF_INVALID_SLOT) {
        g_stats[SF_STAT_DETACH_MISS]++;
        return STATUS_NO_SUCH_DEVICE;
    }
    sf_zero_bytes((uint8_t *)&g_slots[slot], (uint32_t)sizeof(sf_device_slot_t));
    g_stats[SF_STAT_DETACH_OK]++;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t sf_get_slot_info(uint32_t slot, uint32_t field) {
    if (slot >= SF_MAX_ATTACHED_DEVICES) {
        return 0U;
    }
    switch (field) {
        case SF_FIELD_IN_USE:                return g_slots[slot].in_use;
        case SF_FIELD_FILTER_DEV_OBJ:        return g_slots[slot].filter_dev_obj;
        case SF_FIELD_ATTACHED_TO_DEV_OBJ:   return g_slots[slot].attached_to_dev_obj;
        case SF_FIELD_STORAGE_STACK_DEV_OBJ: return g_slots[slot].storage_stack_dev_obj;
        case SF_FIELD_DEVICE_TYPE:           return g_slots[slot].device_type;
        case SF_FIELD_TARGET_FLAGS:          return g_slots[slot].target_flags;
        case SF_FIELD_PROPAGATED_FLAGS:      return g_slots[slot].propagated_flags;
        case SF_FIELD_FLAGS_BITS:            return g_slots[slot].entry_flags;
        case SF_FIELD_ATTACH_GEN:            return g_slots[slot].attach_gen;
        case SF_FIELD_IRP_COUNT:             return g_slots[slot].irp_count;
        case SF_FIELD_FASTIO_COUNT:          return g_slots[slot].fastio_count;
        case SF_FIELD_FSCTRL_COUNT:          return g_slots[slot].fsctrl_count;
        case SF_FIELD_DISMOUNT_COUNT:        return g_slots[slot].dismount_count;
        default:                             return 0U;
    }
}

/* ---- IRP classifier & dispatcher (sfilter.c DriverEntry/SfCreate/SfFsControl) ---- */

WASM_EXPORT uint32_t sf_classify_irp(
    uint8_t is_control_dev,
    uint32_t major_fn,
    uint32_t minor_fn,
    uint32_t fsctl_code
) {
    if (major_fn > IRP_MJ_MAXIMUM_FUNCTION) {
        return SF_IRP_INVALID;
    }
    if (major_fn == IRP_MJ_CREATE ||
        major_fn == IRP_MJ_CREATE_NAMED_PIPE ||
        major_fn == IRP_MJ_CREATE_MAILSLOT) {
        if (is_control_dev) {
            return SF_IRP_REJECT_CONTROL_CREATE;
        }
        if ((g_sf_debug & SFDEBUG_CREATE_COMPLETION_MASK) != 0U) {
            return SF_IRP_CREATE_WITH_COMPLETION;
        }
        return SF_IRP_CREATE_PASS_THROUGH;
    }
    if (is_control_dev) {
        return SF_IRP_INVALID;
    }
    if (major_fn == IRP_MJ_CLEANUP || major_fn == IRP_MJ_CLOSE) {
        return SF_IRP_CLEANUP_CLOSE;
    }
    if (major_fn == IRP_MJ_FILE_SYSTEM_CONTROL) {
        if (minor_fn == IRP_MN_MOUNT_VOLUME) {
            return SF_IRP_FSCTRL_MOUNT_VOLUME;
        }
        if (minor_fn == IRP_MN_LOAD_FILE_SYSTEM) {
            return SF_IRP_FSCTRL_LOAD_FS;
        }
        if (minor_fn == IRP_MN_USER_FS_REQUEST && fsctl_code == FSCTL_DISMOUNT_VOLUME) {
            return SF_IRP_FSCTRL_DISMOUNT_VOLUME;
        }
        return SF_IRP_FSCTRL_PASS_THROUGH;
    }
    return SF_IRP_PASS_THROUGH;
}

WASM_EXPORT uint32_t sf_dispatch_irp(
    uint32_t target_dev_obj,
    uint8_t is_control_dev,
    uint32_t major_fn,
    uint32_t minor_fn,
    uint32_t fsctl_code
) {
    uint32_t action = sf_classify_irp(is_control_dev, major_fn, minor_fn, fsctl_code);
    uint32_t slot;

    g_stats[SF_STAT_IRP_TOTAL]++;

    if (action == SF_IRP_INVALID) {
        return STATUS_INVALID_PARAMETER;
    }
    if (action == SF_IRP_REJECT_CONTROL_CREATE) {
        g_stats[SF_STAT_IRP_CREATE_REJECT_CDO]++;
        return STATUS_INVALID_DEVICE_REQUEST;
    }

    slot = sf_find_attached_slot(target_dev_obj);
    if (slot == SF_INVALID_SLOT) {
        return STATUS_NO_SUCH_DEVICE;
    }

    g_slots[slot].irp_count++;

    switch (action) {
        case SF_IRP_CREATE_PASS_THROUGH:
            g_stats[SF_STAT_IRP_CREATE_PASS]++;
            return STATUS_SUCCESS;
        case SF_IRP_CREATE_WITH_COMPLETION:
            g_stats[SF_STAT_IRP_CREATE_COMPLETION]++;
            return STATUS_MORE_PROCESSING_REQUIRED;
        case SF_IRP_CLEANUP_CLOSE:
            g_stats[SF_STAT_IRP_CLEANUP_CLOSE]++;
            return STATUS_SUCCESS;
        case SF_IRP_FSCTRL_MOUNT_VOLUME:
            g_slots[slot].fsctrl_count++;
            g_stats[SF_STAT_IRP_FSCTRL_MOUNT]++;
            return STATUS_MORE_PROCESSING_REQUIRED;
        case SF_IRP_FSCTRL_LOAD_FS:
            g_slots[slot].fsctrl_count++;
            g_stats[SF_STAT_IRP_FSCTRL_LOAD_FS]++;
            return STATUS_MORE_PROCESSING_REQUIRED;
        case SF_IRP_FSCTRL_DISMOUNT_VOLUME:
            g_slots[slot].fsctrl_count++;
            g_slots[slot].dismount_count++;
            g_stats[SF_STAT_IRP_FSCTRL_DISMOUNT]++;
            return STATUS_SUCCESS;
        case SF_IRP_FSCTRL_PASS_THROUGH:
            g_slots[slot].fsctrl_count++;
            g_stats[SF_STAT_IRP_PASS_THROUGH]++;
            return STATUS_SUCCESS;
        default:
            g_stats[SF_STAT_IRP_PASS_THROUGH]++;
            return STATUS_SUCCESS;
    }
}

/* ---- FastIO classifier & dispatcher (sfilter.c lines 1223-1272) ---- */

WASM_EXPORT uint32_t sf_classify_fastio(uint32_t fastio_op, uint8_t lower_has_handler) {
    if (fastio_op >= SF_FASTIO_OP_COUNT) {
        return SF_FASTIO_INVALID;
    }
    if (fastio_op == SF_FASTIO_DETACH_DEVICE) {
        return SF_FASTIO_DETACH;
    }
    if (fastio_op >= SF_FASTIO_ACQUIRE_FOR_CREATE_SEC) {
        return SF_FASTIO_BYPASS_FSFILTER_CB;
    }
    if (!lower_has_handler) {
        return SF_FASTIO_RETURN_FALSE;
    }
    return SF_FASTIO_PASS_THROUGH;
}

WASM_EXPORT uint32_t sf_dispatch_fastio(
    uint32_t target_dev_obj,
    uint32_t fastio_op,
    uint8_t lower_has_handler
) {
    uint32_t action = sf_classify_fastio(fastio_op, lower_has_handler);
    uint32_t slot;

    if (action == SF_FASTIO_INVALID) {
        return SF_FASTIO_INVALID;
    }
    if (action == SF_FASTIO_BYPASS_FSFILTER_CB) {
        g_stats[SF_STAT_FASTIO_BYPASS_CB]++;
        return action;
    }

    slot = sf_find_attached_slot(target_dev_obj);
    if (slot == SF_INVALID_SLOT) {
        return SF_FASTIO_RETURN_FALSE;
    }

    g_slots[slot].fastio_count++;

    if (action == SF_FASTIO_DETACH) {
        sf_detach_device(target_dev_obj);
        return SF_FASTIO_DETACH;
    }
    if (action == SF_FASTIO_RETURN_FALSE) {
        g_stats[SF_STAT_FASTIO_RETURN_FALSE]++;
        return SF_FASTIO_RETURN_FALSE;
    }
    g_stats[SF_STAT_FASTIO_PASS]++;
    return SF_FASTIO_PASS_THROUGH;
}

/* ---- XP+ FsFilter callbacks (SfPreFsFilterPassThrough / SfPostFsFilterPassThrough) ---- */

WASM_EXPORT uint32_t sf_fs_filter_callback(uint32_t callback_id, uint8_t is_post) {
    if (callback_id < SF_FASTIO_ACQUIRE_FOR_CREATE_SEC || callback_id >= SF_FASTIO_OP_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    if (sf_get_os_version_class() < SF_OS_WINDOWSXP) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if (is_post) {
        g_stats[SF_STAT_FSFILTER_POST_CB]++;
    } else {
        g_stats[SF_STAT_FSFILTER_PRE_CB]++;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t sf_get_stat(uint32_t stat_id) {
    if (stat_id >= SF_STAT_COUNT) {
        return 0U;
    }
    return g_stats[stat_id];
}
