/*
 * Standalone freestanding C->WASM port of NT 5.1 User-Mode PnP Manager
 * (umpnpmgr.dll) devnode, hardware profile, conflict list, and event helpers.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/pnp/umpnpmgr/rdevnode.c  (PNP_CreateDevInst, status/problem logic)
 *   - base/pnp/umpnpmgr/rhwprof.c   (PNP_IsDockStationPresent, PNP_HwProfFlags)
 *   - base/pnp/umpnpmgr/rconflist.c (PNP_QueryResConfList validation)
 *   - base/pnp/umpnpmgr/revent.c    (HashClassGuid, notify lists/signatures)
 *   - base/pnp/umpnpmgr/rutil.c     (IsRootDeviceID, MapNtStatusToCmError)
 *   - base/pnp/lib/cutil.c          (IsLegalDeviceId, SplitDeviceInstanceString)
 *   - base/pnp/umpnpmgr/umpnpi.h    (PNP_* validation flags, GUID_STRING_LEN)
 *   - base/pnp/inc/cfgmgrp.h        (PNP_GET/SET_HWPROFFLAGS, DEVICE_NOTIFY_BITS)
 *   - public/sdk/inc/cfgmgr32.h     (CR_*, MAX_DEVICE_ID_LEN, ResType_*, flags)
 *   - public/sdk/inc/cfg.h          (DN_*, CM_PROB_*)
 *   - public/sdk/inc/regstr.h       (CSCONFIGFLAG_*)
 *   - public/halkit/inc/profiles.h  (HW_PROFILE_DOCKSTATE_*, HW_PROFILE_CAPS_*)
 *
 * Freestanding ABI rules:
 *   - uint32_t / pointer parameters only (avoid signext i8)
 *   - No 64-bit arithmetic (__multi3)
 *   - Large tables/buffers are static (64 KiB wasm stack)
 *   - Manual byte loops instead of memcpy/memset
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* public/sdk/inc/cfgmgr32.h limits */
#define MAX_DEVICE_ID_LEN        200u
#define MAX_GUID_STRING_LEN       39u
#define MAX_CLASS_NAME_LEN        32u
#define MAX_PROFILE_LEN           80u

/* public/sdk/inc/cfgmgr32.h CR_* status codes */
#define CR_SUCCESS               0x00000000u
#define CR_DEFAULT               0x00000001u
#define CR_OUT_OF_MEMORY         0x00000002u
#define CR_INVALID_POINTER       0x00000003u
#define CR_INVALID_FLAG          0x00000004u
#define CR_INVALID_DEVNODE       0x00000005u
#define CR_INVALID_DEVINST       CR_INVALID_DEVNODE
#define CR_INVALID_RES_DES       0x00000006u
#define CR_INVALID_LOG_CONF      0x00000007u
#define CR_INVALID_RESOURCEID    0x0000000Bu
#define CR_NO_SUCH_DEVNODE       0x0000000Du
#define CR_NO_SUCH_DEVINST       CR_NO_SUCH_DEVNODE
#define CR_ALREADY_SUCH_DEVNODE  0x00000010u
#define CR_FAILURE               0x00000013u
#define CR_BUFFER_SMALL          0x0000001Au
#define CR_REGISTRY_ERROR        0x0000001Du
#define CR_INVALID_DEVICE_ID     0x0000001Eu
#define CR_INVALID_DATA          0x0000001Fu
#define CR_INVALID_API           0x00000020u
#define CR_NO_MORE_HW_PROFILES   0x00000023u
#define CR_NO_SUCH_VALUE         0x00000025u
#define CR_NOT_DISABLEABLE       0x00000028u
#define CR_ACCESS_DENIED         0x00000033u
#define CR_CALL_NOT_IMPLEMENTED  0x00000034u
#define CR_INVALID_INDEX         0x0000003Au
#define CR_INVALID_STRUCTURE_SIZE 0x0000003Bu

/* NTSTATUS subset used by base/pnp/umpnpmgr/rutil.c:MapNtStatusToCmError */
#define NT_STATUS_SUCCESS                 0x00000000u
#define NT_STATUS_BUFFER_TOO_SMALL        0xC0000023u
#define NT_STATUS_NO_SUCH_DEVICE          0xC000000Eu
#define NT_STATUS_INVALID_PARAMETER       0xC000000Du
#define NT_STATUS_NOT_IMPLEMENTED         0xC0000002u
#define NT_STATUS_ACCESS_DENIED           0xC0000022u
#define NT_STATUS_OBJECT_NAME_NOT_FOUND   0xC0000034u

/* public/sdk/inc/cfgmgr32.h action flags */
#define CM_CREATE_DEVNODE_NORMAL           0x00000000u
#define CM_CREATE_DEVNODE_NO_WAIT_INSTALL  0x00000001u
#define CM_CREATE_DEVNODE_PHANTOM          0x00000002u
#define CM_CREATE_DEVNODE_GENERATE_ID      0x00000004u
#define CM_CREATE_DEVNODE_DO_NOT_INSTALL   0x00000008u
#define CM_CREATE_DEVNODE_BITS             0x0000000Fu

#define CM_DISABLE_POLITE                  0x00000000u
#define CM_DISABLE_ABSOLUTE                0x00000001u
#define CM_DISABLE_HARDWARE                0x00000002u
#define CM_DISABLE_UI_NOT_OK               0x00000004u
#define CM_DISABLE_BITS                    0x00000007u

#define CM_REMOVE_UI_OK                    0x00000000u
#define CM_REMOVE_UI_NOT_OK                0x00000001u
#define CM_REMOVE_NO_RESTART               0x00000002u
#define CM_REMOVE_BITS                     0x00000003u

#define CM_REENUMERATE_NORMAL              0x00000000u
#define CM_REENUMERATE_SYNCHRONOUS         0x00000001u
#define CM_REENUMERATE_RETRY_INSTALLATION  0x00000002u
#define CM_REENUMERATE_ASYNCHRONOUS        0x00000004u
#define CM_REENUMERATE_BITS                0x00000007u

/* public/sdk/inc/cfgmgr32.h resource widths and ResType_* */
#define CM_RESDES_WIDTH_DEFAULT            0x00000000u
#define CM_RESDES_WIDTH_32                 0x00000001u
#define CM_RESDES_WIDTH_64                 0x00000002u
#define CM_RESDES_WIDTH_BITS               0x00000003u

#define RESTYPE_ALL                        0x00000000u
#define RESTYPE_MEM                        0x00000001u
#define RESTYPE_IO                         0x00000002u
#define RESTYPE_DMA                        0x00000003u
#define RESTYPE_IRQ                        0x00000004u
#define RESTYPE_BUSNUMBER                  0x00000006u
#define RESTYPE_MAX                        0x00000006u
#define RESTYPE_IGNORED_BIT                0x00008000u

/* public/sdk/inc/cfg.h DN_* and CM_PROB_* */
#define DN_ROOT_ENUMERATED                 0x00000001u
#define DN_DRIVER_LOADED                   0x00000002u
#define DN_ENUM_LOADED                     0x00000004u
#define DN_STARTED                         0x00000008u
#define DN_MANUAL                          0x00000010u
#define DN_NEED_TO_ENUM                    0x00000020u
#define DN_NOT_FIRST_TIME                  0x00000040u
#define DN_HARDWARE_ENUM                   0x00000080u
#define DN_HAS_PROBLEM                     0x00000400u
#define DN_DISABLEABLE                     0x00002000u
#define DN_REMOVABLE                       0x00004000u
#define DN_WILL_BE_REMOVED                 0x00040000u

#define CM_PROB_NOT_CONFIGURED             0x00000001u
#define CM_PROB_FAILED_START               0x0000000Au
#define CM_PROB_NEED_RESTART               0x0000000Eu
#define CM_PROB_DISABLED                   0x00000016u
#define CM_PROB_DEVICE_NOT_THERE           0x00000018u
#define CM_PROB_FAILED_INSTALL             0x0000001Cu
#define CM_PROB_DISABLED_SERVICE           0x00000020u

/* public/sdk/inc/regstr.h CONFIGFLAG_* / CSCONFIGFLAG_* */
#define CONFIGFLAG_FAILEDINSTALL           0x00000040u
#define CSCONFIGFLAG_DISABLED              0x00000001u
#define CSCONFIGFLAG_DO_NOT_CREATE         0x00000002u
#define CSCONFIGFLAG_DO_NOT_START          0x00000004u
#define CSCONFIGFLAG_BITS                  0x00000007u

/* base/pnp/inc/cfgmgrp.h hardware profile and notify flags */
#define PNP_GET_HWPROFFLAGS                0x00000001u
#define PNP_SET_HWPROFFLAGS                0x00000002u
#define CM_SET_HW_PROF_FLAGS_UI_NOT_OK     0x00000001u
#define CM_SET_HW_PROF_FLAGS_BITS          0x00000001u

#define DEVICE_NOTIFY_HANDLE_MASK          0x00000003u
#define DEVICE_NOTIFY_ALL_INTERFACE_CLASSES 0x00000004u
#define DEVICE_NOTIFY_WOW64_CLIENT         0x01000000u
#define DEVICE_NOTIFY_BITS                 (DEVICE_NOTIFY_HANDLE_MASK | DEVICE_NOTIFY_ALL_INTERFACE_CLASSES | DEVICE_NOTIFY_WOW64_CLIENT)

/* public/halkit/inc/profiles.h dock states and capabilities */
#define HW_PROFILE_DOCKSTATE_UNSUPPORTED   0x0u
#define HW_PROFILE_DOCKSTATE_UNDOCKED      0x1u
#define HW_PROFILE_DOCKSTATE_DOCKED        0x2u
#define HW_PROFILE_DOCKSTATE_UNKNOWN       0x3u
#define HW_PROFILE_DOCKSTATE_USER_SUPPLIED 0x4u
#define HW_PROFILE_CAPS_VCR                0x0001u
#define HW_PROFILE_CAPS_DOCKING_WARM       0x0002u
#define HW_PROFILE_CAPS_DOCKING_HOT        0x0004u
#define HW_PROFILE_CAPS_RESERVED           0xFFF8u

/* base/pnp/umpnpmgr/revent.c signatures, hash buckets, session ids */
#define CLASS_ENTRY_SIGNATURE              0x07625100u
#define TARGET_ENTRY_SIGNATURE             0x17625100u
#define SERVICE_ENTRY_SIGNATURE            0x37625100u
#define LIST_ENTRY_SIGNATURE_MASK          0xFFFFFF00u
#define LIST_ENTRY_INDEX_MASK              0x000000FFu
#define TARGET_HASH_BUCKETS                13u
#define CLASS_GUID_HASH_BUCKETS            13u
#define SERVICE_NUM_CONTROLS               3u
#define MAIN_SESSION                       0u
#define INVALID_SESSION                    0xFFFFFFFFu

/* Table sizes (static to stay well under 64 KiB wasm stack) */
#define MAX_HWPROFILES                     16u
#define MAX_HWPROF_ALIASES                 32u
#define MAX_HWPROF_DEVS                    16u
#define MAX_NOTIFY_ENTRIES                 64u
#define MAX_EVENT_QUEUE                    64u
#define SCRATCH_BUF_SIZE                   256u

/* Stats indices for umpnpmgr_get_stats */
#define STAT_DEVID_VALIDATIONS             0u
#define STAT_DEVID_REJECTED                1u
#define STAT_CONFLIST_CHECKS               2u
#define STAT_CONFLIST_REJECTED             3u
#define STAT_HWPROF_OPS                    4u
#define STAT_NOTIFY_REGISTERED             5u
#define STAT_NOTIFY_UNREGISTERED           6u
#define STAT_EVENTS_ENQUEUED               7u
#define STAT_EVENTS_DEQUEUED               8u
#define STAT_EVENTS_DROPPED                9u
#define STAT_COUNT                         10u

/* Evaluation flags returned by umpnpmgr_devnode_eval_status */
#define EVAL_CAN_DISABLE                   0x00000001u
#define EVAL_IS_STARTED                    0x00000002u
#define EVAL_HAS_PROBLEM                   0x00000004u
#define EVAL_FAILED_INSTALL                0x00000008u
#define EVAL_IS_DISABLED                   0x00000010u
#define EVAL_IS_ROOT_ENUM                  0x00000020u
#define EVAL_IS_REMOVABLE                  0x00000040u
#define EVAL_WILL_BE_REMOVED               0x00000080u

struct hwprof_entry {
    uint32_t active;
    uint32_t profile_id;
    uint32_t dock_state;
    uint32_t caps;
    uint32_t dock_id;
    uint32_t serial;
    uint32_t csconfig[MAX_HWPROF_DEVS];
};

struct hwprof_alias {
    uint32_t active;
    uint32_t alias_id;
    uint32_t target_profile_id;
};

struct notify_entry {
    uint32_t active;
    uint32_t signature;
    uint32_t flags;
    uint32_t session_id;
    uint32_t guid_d0;
    uint32_t guid_d1;
    uint32_t guid_d2;
    uint32_t guid_d3;
};

struct pnp_event {
    uint32_t event_code;
    uint32_t session_id;
    uint32_t bucket;
    uint32_t target_mask;
    uint32_t delivered_count;
};

static uint32_t g_last_status = CR_SUCCESS;
static uint32_t g_current_profile = 1u;
static uint32_t g_stats[STAT_COUNT];
static struct hwprof_entry g_profiles[MAX_HWPROFILES];
static struct hwprof_alias g_aliases[MAX_HWPROF_ALIASES];
static struct notify_entry g_notify[MAX_NOTIFY_ENTRIES];
static struct pnp_event g_queue[MAX_EVENT_QUEUE];
static uint32_t g_q_head = 0u;
static uint32_t g_q_tail = 0u;
static uint32_t g_q_count = 0u;
static struct pnp_event g_last_event;
static uint32_t g_split_offsets[3];
static uint32_t g_split_lens[3];
static uint8_t g_scratch_in[SCRATCH_BUF_SIZE];

static void zero_bytes(uint8_t *p, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

/* base/pnp/umpnpmgr/rutil.c:MapNtStatusToCmError */
WASM_EXPORT uint32_t umpnpmgr_map_ntstatus(uint32_t ntstatus) {
    switch (ntstatus) {
    case NT_STATUS_SUCCESS:
        return CR_SUCCESS;
    case NT_STATUS_BUFFER_TOO_SMALL:
        return CR_BUFFER_SMALL;
    case NT_STATUS_NO_SUCH_DEVICE:
        return CR_NO_SUCH_DEVINST;
    case NT_STATUS_INVALID_PARAMETER:
        return CR_INVALID_DATA;
    case NT_STATUS_NOT_IMPLEMENTED:
        return CR_CALL_NOT_IMPLEMENTED;
    case NT_STATUS_ACCESS_DENIED:
        return CR_ACCESS_DENIED;
    case NT_STATUS_OBJECT_NAME_NOT_FOUND:
        return CR_NO_SUCH_VALUE;
    default:
        return CR_FAILURE;
    }
}

WASM_EXPORT uint32_t umpnpmgr_get_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t umpnpmgr_get_stats(uint32_t which) {
    if (which >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[which];
}

WASM_EXPORT uint32_t umpnpmgr_scratch_ptr(uint32_t which) {
    if (which == 0u) {
        return (uint32_t)(unsigned long)g_scratch_in;
    }
    if (which == 1u) {
        return (uint32_t)(unsigned long)g_split_offsets;
    }
    if (which == 2u) {
        return (uint32_t)(unsigned long)g_split_lens;
    }
    return 0u;
}

WASM_EXPORT void umpnpmgr_reset(void) {
    zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
    zero_bytes((uint8_t *)g_profiles, (uint32_t)sizeof(g_profiles));
    zero_bytes((uint8_t *)g_aliases, (uint32_t)sizeof(g_aliases));
    zero_bytes((uint8_t *)g_notify, (uint32_t)sizeof(g_notify));
    zero_bytes((uint8_t *)g_queue, (uint32_t)sizeof(g_queue));
    zero_bytes((uint8_t *)&g_last_event, (uint32_t)sizeof(g_last_event));
    zero_bytes((uint8_t *)g_split_offsets, (uint32_t)sizeof(g_split_offsets));
    zero_bytes((uint8_t *)g_split_lens, (uint32_t)sizeof(g_split_lens));
    zero_bytes(g_scratch_in, SCRATCH_BUF_SIZE);
    g_q_head = 0u;
    g_q_tail = 0u;
    g_q_count = 0u;
    g_current_profile = 1u;
    g_last_status = CR_SUCCESS;
}

/*
 * base/pnp/lib/cutil.c:IsLegalDeviceId
 * Rules:
 *   - Empty string (len == 0 or str[0] == '\0') is legal (optional devid).
 *   - Total length <= MAX_DEVICE_ID_LEN (200).
 *   - Invalid chars: c <= ' ' (0x20), c > 0x7F, c == ',' (0x2C).
 *   - No leading '\', no consecutive '\\', no trailing '\'.
 *   - Exactly 3 non-empty backslash-separated components.
 */
WASM_EXPORT uint32_t umpnpmgr_is_legal_devid(const uint8_t *str, uint32_t len) {
    uint32_t i;
    uint32_t total = 0u;
    uint32_t comp_len = 0u;
    uint32_t comps = 1u;

    g_stats[STAT_DEVID_VALIDATIONS]++;

    if (str == 0 || len == 0u || str[0] == 0u) {
        g_last_status = CR_SUCCESS;
        return 1u;
    }

    for (i = 0u; i < len && str[i] != 0u; i++) {
        uint8_t c = str[i];
        total++;
        if (total > MAX_DEVICE_ID_LEN) {
            g_stats[STAT_DEVID_REJECTED]++;
            g_last_status = CR_INVALID_DEVICE_ID;
            return 0u;
        }
        if (c <= (uint8_t)' ' || c > 0x7Fu || c == (uint8_t)',') {
            g_stats[STAT_DEVID_REJECTED]++;
            g_last_status = CR_INVALID_DEVICE_ID;
            return 0u;
        }
        if (c == (uint8_t)'\\') {
            if (comp_len == 0u) {
                g_stats[STAT_DEVID_REJECTED]++;
                g_last_status = CR_INVALID_DEVICE_ID;
                return 0u;
            }
            comp_len = 0u;
            comps++;
        } else {
            comp_len++;
        }
    }

    if (comp_len == 0u || comps != 3u) {
        g_stats[STAT_DEVID_REJECTED]++;
        g_last_status = CR_INVALID_DEVICE_ID;
        return 0u;
    }

    g_last_status = CR_SUCCESS;
    return 1u;
}

/*
 * base/pnp/umpnpmgr/rutil.c:IsRootDeviceID
 * Matches "HTREE\ROOT\0" (case-insensitive) or empty string.
 */
WASM_EXPORT uint32_t umpnpmgr_is_root_devid(const uint8_t *str, uint32_t len) {
    static const uint8_t root_id[] = "HTREE\\ROOT\\0";
    uint32_t i;

    if (str == 0 || len == 0u || str[0] == 0u) {
        return 1u;
    }

    for (i = 0u; i < 12u; i++) {
        if (i >= len || ascii_upper(str[i]) != root_id[i]) {
            return 0u;
        }
    }
    if (len == 12u || str[12] == 0u) {
        return 1u;
    }
    return 0u;
}

/*
 * base/pnp/lib/cutil.c:SplitDeviceInstanceString
 * Writes component start offsets and lengths into g_split_offsets[0..2]
 * and g_split_lens[0..2] (readable via umpnpmgr_scratch_ptr(1/2)).
 */
WASM_EXPORT uint32_t umpnpmgr_split_devid(const uint8_t *str, uint32_t len) {
    uint32_t i;
    uint32_t actual = 0u;
    uint32_t sep1 = 0u;
    uint32_t sep2 = 0u;
    uint32_t found = 0u;

    zero_bytes((uint8_t *)g_split_offsets, (uint32_t)sizeof(g_split_offsets));
    zero_bytes((uint8_t *)g_split_lens, (uint32_t)sizeof(g_split_lens));

    if (str == 0 || len == 0u || str[0] == 0u) {
        g_last_status = CR_INVALID_DEVICE_ID;
        return CR_INVALID_DEVICE_ID;
    }
    if (!umpnpmgr_is_legal_devid(str, len)) {
        return CR_INVALID_DEVICE_ID;
    }

    for (i = 0u; i < len && str[i] != 0u; i++) {
        actual++;
        if (str[i] == (uint8_t)'\\') {
            if (found == 0u) {
                sep1 = i;
            } else if (found == 1u) {
                sep2 = i;
            }
            found++;
        }
    }

    if (found != 2u || sep1 == 0u || sep2 <= sep1 + 1u || sep2 + 1u >= actual) {
        g_last_status = CR_INVALID_DEVICE_ID;
        return CR_INVALID_DEVICE_ID;
    }

    g_split_offsets[0] = 0u;
    g_split_lens[0] = sep1;
    g_split_offsets[1] = sep1 + 1u;
    g_split_lens[1] = sep2 - sep1 - 1u;
    g_split_offsets[2] = sep2 + 1u;
    g_split_lens[2] = actual - sep2 - 1u;

    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

/* base/pnp/umpnpmgr/rdevnode.c:PNP_CreateDevInst flag validation */
WASM_EXPORT uint32_t umpnpmgr_devnode_validate_create_flags(uint32_t flags) {
    if ((flags & ~CM_CREATE_DEVNODE_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    /* NT does not support CM_CREATE_DEVNODE_NO_WAIT_INSTALL */
    if ((flags & CM_CREATE_DEVNODE_NO_WAIT_INSTALL) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_devnode_validate_disable_flags(uint32_t flags) {
    if ((flags & ~CM_DISABLE_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_devnode_validate_remove_flags(uint32_t flags) {
    if ((flags & ~CM_REMOVE_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_devnode_validate_reenum_flags(uint32_t flags) {
    if ((flags & ~CM_REENUMERATE_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

/*
 * Evaluates devnode status/problem/config flags following rdevnode.c rules:
 *   - CONFIGFLAG_FAILEDINSTALL triggers DN_HAS_PROBLEM / CM_PROB_FAILED_INSTALL
 *   - Root-enumerated devnodes without DN_DISABLEABLE cannot be disabled
 */
WASM_EXPORT uint32_t umpnpmgr_devnode_eval_status(
    uint32_t status_flags,
    uint32_t problem,
    uint32_t config_flags
) {
    uint32_t out = 0u;

    if ((status_flags & DN_STARTED) != 0u) {
        out |= EVAL_IS_STARTED;
    }
    if ((status_flags & DN_ROOT_ENUMERATED) != 0u) {
        out |= EVAL_IS_ROOT_ENUM;
    }
    if ((status_flags & DN_REMOVABLE) != 0u) {
        out |= EVAL_IS_REMOVABLE;
    }
    if ((status_flags & DN_WILL_BE_REMOVED) != 0u) {
        out |= EVAL_WILL_BE_REMOVED;
    }
    if ((status_flags & DN_HAS_PROBLEM) != 0u) {
        out |= EVAL_HAS_PROBLEM;
        if (problem == CM_PROB_DISABLED) {
            out |= EVAL_IS_DISABLED;
        }
        if (problem == CM_PROB_FAILED_INSTALL) {
            out |= EVAL_FAILED_INSTALL;
        }
    } else if ((config_flags & CONFIGFLAG_FAILEDINSTALL) != 0u) {
        out |= (EVAL_HAS_PROBLEM | EVAL_FAILED_INSTALL);
    }

    if ((status_flags & DN_DISABLEABLE) != 0u) {
        out |= EVAL_CAN_DISABLE;
    } else if ((status_flags & DN_ROOT_ENUMERATED) == 0u &&
               (status_flags & DN_WILL_BE_REMOVED) == 0u) {
        out |= EVAL_CAN_DISABLE;
    }

    return out;
}

/* base/pnp/umpnpmgr/rhwprof.c:PNP_IsDockStationPresent */
WASM_EXPORT uint32_t umpnpmgr_hwprof_is_dock_present(
    uint32_t docking_state,
    uint32_t ejectable_docks
) {
    g_stats[STAT_HWPROF_OPS]++;
    if ((docking_state & HW_PROFILE_DOCKSTATE_UNKNOWN) == HW_PROFILE_DOCKSTATE_DOCKED &&
        ejectable_docks > 0u) {
        return 1u;
    }
    return 0u;
}

/* base/pnp/umpnpmgr/rhwprof.c:PNP_HwProfFlags validation */
WASM_EXPORT uint32_t umpnpmgr_hwprof_validate_flags(uint32_t action, uint32_t flags) {
    g_stats[STAT_HWPROF_OPS]++;
    if (action == PNP_GET_HWPROFFLAGS) {
        if (flags != 0u) {
            g_last_status = CR_INVALID_FLAG;
            return CR_INVALID_FLAG;
        }
        g_last_status = CR_SUCCESS;
        return CR_SUCCESS;
    }
    if (action == PNP_SET_HWPROFFLAGS) {
        if ((flags & ~CM_SET_HW_PROF_FLAGS_BITS) != 0u) {
            g_last_status = CR_INVALID_FLAG;
            return CR_INVALID_FLAG;
        }
        g_last_status = CR_SUCCESS;
        return CR_SUCCESS;
    }
    g_last_status = CR_INVALID_DATA;
    return CR_INVALID_DATA;
}

static struct hwprof_entry *find_profile(uint32_t profile_id) {
    uint32_t i;
    for (i = 0u; i < MAX_HWPROFILES; i++) {
        if (g_profiles[i].active && g_profiles[i].profile_id == profile_id) {
            return &g_profiles[i];
        }
    }
    return 0;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_register(
    uint32_t profile_id,
    uint32_t dock_state,
    uint32_t caps,
    uint32_t dock_id,
    uint32_t serial
) {
    uint32_t i;
    struct hwprof_entry *e;

    g_stats[STAT_HWPROF_OPS]++;
    if (profile_id == 0u || (caps & HW_PROFILE_CAPS_RESERVED) != 0u) {
        g_last_status = CR_INVALID_DATA;
        return CR_INVALID_DATA;
    }

    e = find_profile(profile_id);
    if (e == 0) {
        for (i = 0u; i < MAX_HWPROFILES; i++) {
            if (!g_profiles[i].active) {
                e = &g_profiles[i];
                break;
            }
        }
    }
    if (e == 0) {
        g_last_status = CR_NO_MORE_HW_PROFILES;
        return CR_NO_MORE_HW_PROFILES;
    }

    zero_bytes((uint8_t *)e, (uint32_t)sizeof(*e));
    e->active = 1u;
    e->profile_id = profile_id;
    e->dock_state = dock_state;
    e->caps = caps;
    e->dock_id = dock_id;
    e->serial = serial;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_set_current(uint32_t profile_id) {
    g_stats[STAT_HWPROF_OPS]++;
    if (find_profile(profile_id) == 0) {
        g_last_status = CR_INVALID_DATA;
        return CR_INVALID_DATA;
    }
    g_current_profile = profile_id;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_get_current(void) {
    return g_current_profile;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_set_alias(uint32_t alias_id, uint32_t target_profile_id) {
    uint32_t i;
    struct hwprof_alias *slot = 0;

    g_stats[STAT_HWPROF_OPS]++;
    if (alias_id == 0u || find_profile(target_profile_id) == 0) {
        g_last_status = CR_INVALID_DATA;
        return CR_INVALID_DATA;
    }

    for (i = 0u; i < MAX_HWPROF_ALIASES; i++) {
        if (g_aliases[i].active && g_aliases[i].alias_id == alias_id) {
            slot = &g_aliases[i];
            break;
        }
        if (!g_aliases[i].active && slot == 0) {
            slot = &g_aliases[i];
        }
    }
    if (slot == 0) {
        g_last_status = CR_OUT_OF_MEMORY;
        return CR_OUT_OF_MEMORY;
    }

    slot->active = 1u;
    slot->alias_id = alias_id;
    slot->target_profile_id = target_profile_id;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_resolve_alias(uint32_t alias_id) {
    uint32_t i;
    for (i = 0u; i < MAX_HWPROF_ALIASES; i++) {
        if (g_aliases[i].active && g_aliases[i].alias_id == alias_id) {
            g_last_status = CR_SUCCESS;
            return g_aliases[i].target_profile_id;
        }
    }
    g_last_status = CR_NO_SUCH_VALUE;
    return 0u;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_set_csconfig(
    uint32_t profile_id,
    uint32_t dev_slot,
    uint32_t cs_flags
) {
    struct hwprof_entry *e;
    g_stats[STAT_HWPROF_OPS]++;

    if (profile_id == 0u) {
        profile_id = g_current_profile;
    }
    if (dev_slot >= MAX_HWPROF_DEVS) {
        g_last_status = CR_INVALID_INDEX;
        return CR_INVALID_INDEX;
    }
    if ((cs_flags & ~CSCONFIGFLAG_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    e = find_profile(profile_id);
    if (e == 0) {
        g_last_status = CR_NO_SUCH_VALUE;
        return CR_NO_SUCH_VALUE;
    }
    e->csconfig[dev_slot] = cs_flags;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_hwprof_get_csconfig(uint32_t profile_id, uint32_t dev_slot) {
    struct hwprof_entry *e;
    if (profile_id == 0u) {
        profile_id = g_current_profile;
    }
    if (dev_slot >= MAX_HWPROF_DEVS) {
        g_last_status = CR_INVALID_INDEX;
        return 0u;
    }
    e = find_profile(profile_id);
    if (e == 0) {
        g_last_status = CR_NO_SUCH_VALUE;
        return 0u;
    }
    g_last_status = CR_SUCCESS;
    return e->csconfig[dev_slot];
}

/*
 * base/pnp/umpnpmgr/rconflist.c:PNP_QueryResConfList validation
 * Minimum descriptor sizes match 32/64-bit resource descriptor structs.
 */
static uint32_t min_resdes_size(uint32_t res_id, uint32_t flags) {
    uint32_t is64 = (flags & CM_RESDES_WIDTH_64) != 0u ? 1u : 0u;
    switch (res_id) {
    case RESTYPE_MEM:
        return 32u;
    case RESTYPE_IO:
        return 24u;
    case RESTYPE_DMA:
        return 12u;
    case RESTYPE_IRQ:
        return is64 ? 20u : 16u;
    case RESTYPE_BUSNUMBER:
        return 16u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t umpnpmgr_conflist_validate(
    uint32_t res_id,
    uint32_t res_len,
    uint32_t cl_buf_len,
    uint32_t flags,
    uint32_t is_root_devid
) {
    uint32_t min_sz;
    g_stats[STAT_CONFLIST_CHECKS]++;

    if ((flags & ~CM_RESDES_WIDTH_BITS) != 0u) {
        g_stats[STAT_CONFLIST_REJECTED]++;
        g_last_status = CR_INVALID_FLAG;
        return CR_INVALID_FLAG;
    }
    if (res_id == RESTYPE_ALL || (res_id > RESTYPE_MAX && (res_id & RESTYPE_IGNORED_BIT) == 0u)) {
        g_stats[STAT_CONFLIST_REJECTED]++;
        g_last_status = CR_INVALID_RESOURCEID;
        return CR_INVALID_RESOURCEID;
    }
    min_sz = min_resdes_size(res_id, flags);
    if (min_sz > 0u && res_len < min_sz) {
        g_stats[STAT_CONFLIST_REJECTED]++;
        g_last_status = CR_INVALID_DATA;
        return CR_INVALID_DATA;
    }
    if (is_root_devid != 0u) {
        g_stats[STAT_CONFLIST_REJECTED]++;
        g_last_status = CR_INVALID_LOG_CONF;
        return CR_INVALID_LOG_CONF;
    }
    if (cl_buf_len < 4u) {
        g_stats[STAT_CONFLIST_REJECTED]++;
        g_last_status = CR_INVALID_STRUCTURE_SIZE;
        return CR_INVALID_STRUCTURE_SIZE;
    }
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

/* base/pnp/umpnpmgr/revent.c:HashClassGuid */
WASM_EXPORT uint32_t umpnpmgr_hash_class_guid(
    uint32_t d0,
    uint32_t d1,
    uint32_t d2,
    uint32_t d3
) {
    uint32_t sum = d0 + d1 + d2 + d3;
    return sum % CLASS_GUID_HASH_BUCKETS;
}

/*
 * base/pnp/umpnpmgr/revent.c GUID classification:
 *   returns 1 for GUID_DEVNODE_CHANGE (blocked/unsupported in NT 5.1)
 *           2 for GUID_DEVINTERFACE_INCLUDE_ALL_INTERFACE_CLASSES
 *           0 otherwise
 */
WASM_EXPORT uint32_t umpnpmgr_event_classify_guid(
    uint32_t d0,
    uint32_t d1,
    uint32_t d2,
    uint32_t d3
) {
    /* {fa1fb208-f892-11d0-8a2e-0000f8753f55} little-endian DWORDs */
    if (d0 == 0xFA1FB208u && d1 == 0x11D0F892u && d2 == 0x00002E8Au && d3 == 0x553F75F8u) {
        return 1u;
    }
    /* {2121db68-0993-4a29-b8e0-1e519c4372e6} little-endian DWORDs */
    if (d0 == 0x2121DB68u && d1 == 0x4A290993u && d2 == 0x511EE0B8u && d3 == 0xE672439Cu) {
        return 2u;
    }
    return 0u;
}

/*
 * Registers a notification entry (kind: 0=class, 1=target, 2=service).
 * Returns 1-based handle index, or 0 on error (check umpnpmgr_get_last_status).
 */
WASM_EXPORT uint32_t umpnpmgr_event_register(
    uint32_t kind,
    uint32_t flags,
    uint32_t session_id,
    uint32_t d0,
    uint32_t d1,
    uint32_t d2,
    uint32_t d3
) {
    uint32_t i;
    uint32_t sig = 0u;
    uint32_t bucket = 0u;

    if ((flags & ~DEVICE_NOTIFY_BITS) != 0u) {
        g_last_status = CR_INVALID_FLAG;
        return 0u;
    }
    if (kind == 0u) {
        if (umpnpmgr_event_classify_guid(d0, d1, d2, d3) == 1u) {
            g_last_status = CR_INVALID_DATA;
            return 0u;
        }
        bucket = umpnpmgr_hash_class_guid(d0, d1, d2, d3);
        sig = CLASS_ENTRY_SIGNATURE | (bucket & LIST_ENTRY_INDEX_MASK);
    } else if (kind == 1u) {
        bucket = umpnpmgr_hash_class_guid(d0, d1, d2, d3);
        sig = TARGET_ENTRY_SIGNATURE | (bucket & LIST_ENTRY_INDEX_MASK);
    } else if (kind == 2u) {
        bucket = d0 % SERVICE_NUM_CONTROLS;
        sig = SERVICE_ENTRY_SIGNATURE | (bucket & LIST_ENTRY_INDEX_MASK);
    } else {
        g_last_status = CR_INVALID_DATA;
        return 0u;
    }

    for (i = 0u; i < MAX_NOTIFY_ENTRIES; i++) {
        if (!g_notify[i].active) {
            g_notify[i].active = 1u;
            g_notify[i].signature = sig;
            g_notify[i].flags = flags;
            g_notify[i].session_id = session_id;
            g_notify[i].guid_d0 = d0;
            g_notify[i].guid_d1 = d1;
            g_notify[i].guid_d2 = d2;
            g_notify[i].guid_d3 = d3;
            g_stats[STAT_NOTIFY_REGISTERED]++;
            g_last_status = CR_SUCCESS;
            return i + 1u;
        }
    }

    g_last_status = CR_OUT_OF_MEMORY;
    return 0u;
}

WASM_EXPORT uint32_t umpnpmgr_event_unregister(uint32_t handle_id) {
    uint32_t idx;
    if (handle_id == 0u || handle_id > MAX_NOTIFY_ENTRIES) {
        g_last_status = CR_INVALID_INDEX;
        return CR_INVALID_INDEX;
    }
    idx = handle_id - 1u;
    if (!g_notify[idx].active) {
        g_last_status = CR_NO_SUCH_VALUE;
        return CR_NO_SUCH_VALUE;
    }
    g_notify[idx].active = 0u;
    g_stats[STAT_NOTIFY_UNREGISTERED]++;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_event_count_matching(
    uint32_t sig_prefix,
    uint32_t bucket,
    uint32_t session_id
) {
    uint32_t i;
    uint32_t count = 0u;
    uint32_t want_sig = (sig_prefix & LIST_ENTRY_SIGNATURE_MASK) | (bucket & LIST_ENTRY_INDEX_MASK);

    for (i = 0u; i < MAX_NOTIFY_ENTRIES; i++) {
        if (!g_notify[i].active) {
            continue;
        }
        if (g_notify[i].signature != want_sig) {
            continue;
        }
        if (session_id != INVALID_SESSION && g_notify[i].session_id != session_id &&
            g_notify[i].session_id != MAIN_SESSION) {
            continue;
        }
        count++;
    }
    return count;
}

WASM_EXPORT uint32_t umpnpmgr_event_enqueue(
    uint32_t event_code,
    uint32_t session_id,
    uint32_t bucket,
    uint32_t target_mask
) {
    if (g_q_count >= MAX_EVENT_QUEUE) {
        g_stats[STAT_EVENTS_DROPPED]++;
        g_last_status = CR_OUT_OF_MEMORY;
        return CR_OUT_OF_MEMORY;
    }
    g_queue[g_q_tail].event_code = event_code;
    g_queue[g_q_tail].session_id = session_id;
    g_queue[g_q_tail].bucket = bucket % CLASS_GUID_HASH_BUCKETS;
    g_queue[g_q_tail].target_mask = target_mask;
    g_queue[g_q_tail].delivered_count = 0u;
    g_q_tail = (g_q_tail + 1u) % MAX_EVENT_QUEUE;
    g_q_count++;
    g_stats[STAT_EVENTS_ENQUEUED]++;
    g_last_status = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t umpnpmgr_event_dequeue(void) {
    struct pnp_event *ev;
    uint32_t delivered = 0u;

    if (g_q_count == 0u) {
        g_last_status = CR_NO_SUCH_VALUE;
        return 0u;
    }

    ev = &g_queue[g_q_head];
    if ((ev->target_mask & 1u) != 0u) {
        delivered += umpnpmgr_event_count_matching(CLASS_ENTRY_SIGNATURE, ev->bucket, ev->session_id);
    }
    if ((ev->target_mask & 2u) != 0u) {
        delivered += umpnpmgr_event_count_matching(TARGET_ENTRY_SIGNATURE, ev->bucket, ev->session_id);
    }
    if ((ev->target_mask & 4u) != 0u) {
        delivered += umpnpmgr_event_count_matching(SERVICE_ENTRY_SIGNATURE, ev->bucket % SERVICE_NUM_CONTROLS, ev->session_id);
    }

    g_last_event.event_code = ev->event_code;
    g_last_event.session_id = ev->session_id;
    g_last_event.bucket = ev->bucket;
    g_last_event.target_mask = ev->target_mask;
    g_last_event.delivered_count = delivered;

    g_q_head = (g_q_head + 1u) % MAX_EVENT_QUEUE;
    g_q_count--;
    g_stats[STAT_EVENTS_DEQUEUED]++;
    g_last_status = CR_SUCCESS;
    return 1u;
}

WASM_EXPORT uint32_t umpnpmgr_event_get_last(uint32_t field) {
    switch (field) {
    case 0u: return g_last_event.event_code;
    case 1u: return g_last_event.session_id;
    case 2u: return g_last_event.bucket;
    case 3u: return g_last_event.target_mask;
    case 4u: return g_last_event.delivered_count;
    case 5u: return g_q_count;
    default: return 0u;
    }
}
