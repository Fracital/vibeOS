/*
 * NT 5.1 (Windows XP SP1) Kernel I/O PnP Manager (base/ntos/io/pnpmgr)
 * DevNode state machine, flags/problems, CM resource descriptors & conflict
 * checker, device relation classifier, device interface symlink/GUID
 * validator, and in-memory DevNode table ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/io/pnpmgr/pnpiop.h:
 *       PNP_DEVNODE_STATE (DeviceNodeUnspecified = 0x300 .. DeviceNodeDeleted = 0x314),
 *       STATE_HISTORY_SIZE (20),
 *       DNF_MADEUP (0x00000001) .. DNF_CHILD_WITH_INVALID_ID (0x00200000),
 *       PipDoesDevNodeHaveProblem, IopIsDeviceNodeDeleted.
 *   - base/ntos/io/pnpmgr/devnode.c:
 *       PipAreDriversLoadedWorker, PipIsDevNodeDNStarted,
 *       PipClearDevNodeProblem, PipSetDevNodeProblem,
 *       PipSetDevNodeState, PipRestoreDevNodeState.
 *   - base/ntos/io/pnpmgr/assign.c:
 *       IoAssignResources semantics (legacy resource devnode checks).
 *   - base/ntos/io/pnpmgr/devices.c:
 *       IopDeviceObjectFromDeviceInstance / devnode lookup context.
 *   - base/ntos/io/pnpmgr/devintrf.c:
 *       GUID_STRING_LENGTH (38),
 *       USER_SYMLINK_STRING_PREFIX ("\\\\?\\"),
 *       KERNEL_SYMLINK_STRING_PREFIX ("\\??\\"),
 *       GLOBAL_SYMLINK_STRING_PREFIX ("\\GLOBAL??\\").
 *   - base/ntos/io/pnpmgr/convert.c & pnpmemio.c:
 *       CmResourceType* translation and range conflict concepts.
 *   - base/ntos/inc/io.h:
 *       DEVICE_RELATION_TYPE (BusRelations .. SingleBusRelations).
 *   - public/sdk/inc/ntconfig.h:
 *       CmResourceTypeNull (0) .. CmResourceTypeMaximum (7),
 *       CmResourceTypeNonArbitrated (0x80) .. CmResourceTypeMfCardConfig (131),
 *       CM_SHARE_DISPOSITION, CM_RESOURCE_* flags,
 *       CM_PARTIAL_RESOURCE_DESCRIPTOR (16 bytes, pshpack4).
 *   - public/ddk/inc/cfg.h:
 *       CM_PROB_NOT_CONFIGURED (1) .. CM_PROB_REGISTRY_TOO_LARGE (49),
 *       DN_* status bits.
 *
 * Zero imports, static scratch buffer, no stubs, plain ASCII only.
 * All exported parameters use uint8_t/uint32_t to avoid wasm32 signext issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS                  0x00000000U
#define STATUS_UNSUCCESSFUL             0xC0000001U
#define STATUS_INVALID_PARAMETER        0xC000000DU
#define STATUS_NO_SUCH_DEVICE           0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST   0xC0000010U
#define STATUS_CONFLICTING_ADDRESSES    0xC0000018U
#define STATUS_BUFFER_TOO_SMALL         0xC0000023U
#define STATUS_OBJECT_NAME_INVALID      0xC0000033U
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009AU
#define STATUS_INVALID_DEVICE_STATE     0xC0000184U
#define STATUS_NOT_FOUND                0xC0000225U

/* ---- PNP_DEVNODE_STATE (base/ntos/io/pnpmgr/pnpiop.h) ---- */

#define DeviceNodeUnspecified             0x300U /* 768 */
#define DeviceNodeUninitialized           0x301U /* 769 */
#define DeviceNodeInitialized             0x302U /* 770 */
#define DeviceNodeDriversAdded            0x303U /* 771 */
#define DeviceNodeResourcesAssigned       0x304U /* 772 */
#define DeviceNodeStartPending            0x305U /* 773 */
#define DeviceNodeStartCompletion         0x306U /* 774 */
#define DeviceNodeStartPostWork           0x307U /* 775 */
#define DeviceNodeStarted                 0x308U /* 776 */
#define DeviceNodeQueryStopped            0x309U /* 777 */
#define DeviceNodeStopped                 0x30AU /* 778 */
#define DeviceNodeRestartCompletion       0x30BU /* 779 */
#define DeviceNodeEnumeratePending        0x30CU /* 780 */
#define DeviceNodeEnumerateCompletion     0x30DU /* 781 */
#define DeviceNodeAwaitingQueuedDeletion  0x30EU /* 782 */
#define DeviceNodeAwaitingQueuedRemoval   0x30FU /* 783 */
#define DeviceNodeQueryRemoved            0x310U /* 784 */
#define DeviceNodeRemovePendingCloses     0x311U /* 785 */
#define DeviceNodeRemoved                 0x312U /* 786 */
#define DeviceNodeDeletePendingCloses     0x313U /* 787 */
#define DeviceNodeDeleted                 0x314U /* 788 */

#define DEVNODE_STATE_COUNT               21U
#define STATE_HISTORY_SIZE                20U

/* ---- DNF_* flags (base/ntos/io/pnpmgr/pnpiop.h) ---- */

#define DNF_MADEUP                               0x00000001U
#define DNF_DUPLICATE                            0x00000002U
#define DNF_HAL_NODE                             0x00000004U
#define DNF_REENUMERATE                          0x00000008U
#define DNF_ENUMERATED                           0x00000010U
#define DNF_IDS_QUERIED                          0x00000020U
#define DNF_HAS_BOOT_CONFIG                      0x00000040U
#define DNF_BOOT_CONFIG_RESERVED                 0x00000080U
#define DNF_NO_RESOURCE_REQUIRED                 0x00000100U
#define DNF_RESOURCE_REQUIREMENTS_NEED_FILTERED  0x00000200U
#define DNF_RESOURCE_REQUIREMENTS_CHANGED        0x00000400U
#define DNF_NON_STOPPED_REBALANCE                0x00000800U
#define DNF_LEGACY_DRIVER                        0x00001000U
#define DNF_HAS_PROBLEM                          0x00002000U
#define DNF_HAS_PRIVATE_PROBLEM                  0x00004000U
#define DNF_HARDWARE_VERIFICATION                0x00008000U
#define DNF_DEVICE_GONE                          0x00010000U
#define DNF_LEGACY_RESOURCE_DEVICENODE           0x00020000U
#define DNF_NEEDS_REBALANCE                      0x00040000U
#define DNF_LOCKED_FOR_EJECT                     0x00080000U
#define DNF_DRIVER_BLOCKED                       0x00100000U
#define DNF_CHILD_WITH_INVALID_ID                0x00200000U
#define DNF_KNOWN_MASK                           0x003FFFFFU

/* ---- User-mode DN_* status bits (public/ddk/inc/cfg.h) ---- */

#define DN_ROOT_ENUMERATED      0x00000001U
#define DN_DRIVER_LOADED        0x00000002U
#define DN_ENUM_LOADED          0x00000004U
#define DN_STARTED              0x00000008U
#define DN_HAS_PROBLEM          0x00000400U
#define DN_NEED_TO_ENUM         0x00000080U
#define DN_DRIVER_BLOCKED       0x00000040U
#define DN_LEGACY_DRIVER        0x00001000U
#define DN_PRIVATE_PROBLEM      0x00002000U
#define DN_CHILD_WITH_INVALID_ID 0x00000200U
#define DN_HAL_NODE             0x00008000U
#define DN_DEVICE_DISCONNECTED  0x02000000U

/* ---- CM_PROB_* problem codes (public/ddk/inc/cfg.h) ---- */

#define CM_PROB_NOT_CONFIGURED             1U
#define CM_PROB_INVALID_DATA               9U
#define CM_PROB_FAILED_START               10U
#define CM_PROB_NORMAL_CONFLICT            12U
#define CM_PROB_DISABLED                   22U
#define CM_PROB_FAILED_INSTALL             28U
#define CM_PROB_REGISTRY_TOO_LARGE         49U

/* ---- CM_RESOURCE_TYPE & share disposition (public/sdk/inc/ntconfig.h) ---- */

#define CmResourceTypeNull                 0U
#define CmResourceTypePort                 1U
#define CmResourceTypeInterrupt            2U
#define CmResourceTypeMemory               3U
#define CmResourceTypeDma                  4U
#define CmResourceTypeDeviceSpecific       5U
#define CmResourceTypeBusNumber            6U
#define CmResourceTypeMaximum              7U
#define CmResourceTypeNonArbitrated        128U
#define CmResourceTypeConfigData           128U
#define CmResourceTypeDevicePrivate        129U
#define CmResourceTypePcCardConfig         130U
#define CmResourceTypeMfCardConfig         131U

#define CmResourceShareUndetermined        0U
#define CmResourceShareDeviceExclusive     1U
#define CmResourceShareDriverExclusive     2U
#define CmResourceShareShared              3U

#define CM_PARTIAL_DESC_SIZE               16U
#define CM_RESOURCE_LIST_HEADER_SIZE       20U

/* ---- DEVICE_RELATION_TYPE (base/ntos/inc/io.h) ---- */

#define BusRelations                       0U
#define EjectionRelations                  1U
#define PowerRelations                     2U
#define RemovalRelations                   3U
#define TargetDeviceRelation               4U
#define SingleBusRelations                 5U

#define REL_CLASS_ENUMERATION              0x01U
#define REL_CLASS_REMOVAL                  0x02U
#define REL_CLASS_POWER                    0x04U
#define REL_CLASS_TARGET                   0x08U
#define REL_CLASS_DEPENDENT                0x10U

/* ---- Device interface symlink constants (base/ntos/io/pnpmgr/devintrf.c) ---- */

#define GUID_STRING_LENGTH                 38U

/* ---- Static scratch buffer & DevNode table ---- */

#define SCRATCH_BUFFER_SIZE                4096U
#define MAX_DEVNODES                       64U
#define MAX_DEVNODE_RESOURCES              8U
#define INVALID_INDEX                      0xFFFFU

static uint8_t g_scratch[SCRATCH_BUFFER_SIZE];

typedef struct {
    uint8_t  in_use;
    uint8_t  state_history_entry;
    uint8_t  res_count;
    uint8_t  pad0;
    uint16_t generation;
    uint16_t parent_idx;
    uint16_t first_child_idx;
    uint16_t next_sibling_idx;
    uint32_t state;
    uint32_t previous_state;
    uint32_t state_history[STATE_HISTORY_SIZE];
    uint32_t flags;
    uint32_t problem;
    uint32_t interface_type;
    uint32_t bus_number;
    uint8_t  res_descs[MAX_DEVNODE_RESOURCES][CM_PARTIAL_DESC_SIZE];
} PnpDevNode;

static PnpDevNode g_devnodes[MAX_DEVNODES];
static uint16_t g_next_gen = 1U;

/* ---- Internal freestanding byte helpers (avoid memset/memcpy imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t write_ascii(uint32_t out_ptr, uint32_t out_cap, const char *s) {
    uint32_t len = 0U;
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    while (s[len] != '\0') {
        len++;
    }
    if (out_ptr == 0U || out_cap == 0U) {
        return len;
    }
    uint32_t n = len < (out_cap - 1U) ? len : (out_cap - 1U);
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = (uint8_t)s[i];
    }
    dst[n] = 0U;
    return len;
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static int is_hex_char(uint8_t c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

/* Overflow-safe 64-bit unsigned comparison using (hi, lo) pairs. */
static int u64_lt(uint32_t a_hi, uint32_t a_lo, uint32_t b_hi, uint32_t b_lo) {
    if (a_hi != b_hi) {
        return a_hi < b_hi;
    }
    return a_lo < b_lo;
}

/* Compute exclusive end = start + len, clamping at 0xFFFFFFFF:0xFFFFFFFF. */
static void u64_add_u32_sat(uint32_t s_hi, uint32_t s_lo, uint32_t len,
                            uint32_t *e_hi, uint32_t *e_lo) {
    uint32_t lo = s_lo + len;
    uint32_t carry = lo < s_lo ? 1U : 0U;
    uint32_t hi = s_hi + carry;
    if (hi < s_hi) {
        *e_hi = 0xFFFFFFFFU;
        *e_lo = 0xFFFFFFFFU;
    } else {
        *e_hi = hi;
        *e_lo = lo;
    }
}

/* Half-open overlap check: [a_start, a_start + a_len) vs [b_start, b_start + b_len). */
static int ranges_overlap_64(uint32_t a_hi, uint32_t a_lo, uint32_t a_len,
                             uint32_t b_hi, uint32_t b_lo, uint32_t b_len) {
    uint32_t a_end_hi, a_end_lo;
    uint32_t b_end_hi, b_end_lo;
    if (a_len == 0U || b_len == 0U) {
        return 0;
    }
    u64_add_u32_sat(a_hi, a_lo, a_len, &a_end_hi, &a_end_lo);
    u64_add_u32_sat(b_hi, b_lo, b_len, &b_end_hi, &b_end_lo);
    return u64_lt(a_hi, a_lo, b_end_hi, b_end_lo) &&
           u64_lt(b_hi, b_lo, a_end_hi, a_end_lo);
}

/* ---- Scratch buffer exports ---- */

WASM_EXPORT uint32_t pnpmgr_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t pnpmgr_get_scratch_size(void) {
    return SCRATCH_BUFFER_SIZE;
}

/* ---- PNP_DEVNODE_STATE machine exports ---- */

WASM_EXPORT uint32_t pnpmgr_devnode_state_is_valid(uint32_t state) {
    return (state >= DeviceNodeUnspecified && state <= DeviceNodeDeleted) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_devnode_state_name(uint32_t state, uint32_t out_ptr, uint32_t out_cap) {
    static const char *const k_names[DEVNODE_STATE_COUNT] = {
        "DeviceNodeUnspecified",
        "DeviceNodeUninitialized",
        "DeviceNodeInitialized",
        "DeviceNodeDriversAdded",
        "DeviceNodeResourcesAssigned",
        "DeviceNodeStartPending",
        "DeviceNodeStartCompletion",
        "DeviceNodeStartPostWork",
        "DeviceNodeStarted",
        "DeviceNodeQueryStopped",
        "DeviceNodeStopped",
        "DeviceNodeRestartCompletion",
        "DeviceNodeEnumeratePending",
        "DeviceNodeEnumerateCompletion",
        "DeviceNodeAwaitingQueuedDeletion",
        "DeviceNodeAwaitingQueuedRemoval",
        "DeviceNodeQueryRemoved",
        "DeviceNodeRemovePendingCloses",
        "DeviceNodeRemoved",
        "DeviceNodeDeletePendingCloses",
        "DeviceNodeDeleted"
    };
    if (!pnpmgr_devnode_state_is_valid(state)) {
        return write_ascii(out_ptr, out_cap, "DeviceNodeInvalid");
    }
    return write_ascii(out_ptr, out_cap, k_names[state - DeviceNodeUnspecified]);
}

/*
 * Valid NT 5.1 DevNode state transitions grounded in devnode.c PipSetDevNodeState,
 * pnpenum.c, pnpstart.c, and pnpdel.c. Self-transitions are treated as valid no-ops.
 */
WASM_EXPORT uint32_t pnpmgr_devnode_state_transition_valid(uint32_t from_state, uint32_t to_state) {
    uint32_t f, t;
    if (!pnpmgr_devnode_state_is_valid(from_state) ||
        !pnpmgr_devnode_state_is_valid(to_state)) {
        return 0U;
    }
    if (from_state == to_state) {
        return 1U;
    }
    /* PipSetDevNodeState assertion: QueryStopped only from Started. */
    if (to_state == DeviceNodeQueryStopped && from_state != DeviceNodeStarted) {
        return 0U;
    }
    /* DeviceNodeDeleted is terminal. */
    if (from_state == DeviceNodeDeleted) {
        return 0U;
    }

    f = from_state - DeviceNodeUnspecified;
    t = to_state - DeviceNodeUnspecified;

    /* Bitmask row per source state, bit i corresponds to (0x300 + i). */
    static const uint32_t k_allowed[DEVNODE_STATE_COUNT] = {
        /* Unspecified (0) */
        (1U << 1),
        /* Uninitialized (1) -> Initialized, Removed, DeletePendingCloses, Deleted, AwaitingQueuedDeletion */
        (1U << 2) | (1U << 14) | (1U << 18) | (1U << 19) | (1U << 20),
        /* Initialized (2) -> DriversAdded, Uninitialized, AwaitingQueuedDeletion, AwaitingQueuedRemoval, Removed, DeletePendingCloses, Deleted */
        (1U << 1) | (1U << 3) | (1U << 14) | (1U << 15) | (1U << 18) | (1U << 19) | (1U << 20),
        /* DriversAdded (3) -> ResourcesAssigned, StartPending, Initialized, QueryRemoved, AwaitingQueuedRemoval, AwaitingQueuedDeletion, RemovePendingCloses, Removed, DeletePendingCloses */
        (1U << 2) | (1U << 4) | (1U << 5) | (1U << 14) | (1U << 15) | (1U << 16) | (1U << 17) | (1U << 18) | (1U << 19),
        /* ResourcesAssigned (4) -> StartPending, DriversAdded, AwaitingQueuedRemoval, AwaitingQueuedDeletion, QueryRemoved, Removed */
        (1U << 3) | (1U << 5) | (1U << 14) | (1U << 15) | (1U << 16) | (1U << 18),
        /* StartPending (5) -> StartCompletion, ResourcesAssigned, DriversAdded, Removed, AwaitingQueuedRemoval */
        (1U << 3) | (1U << 4) | (1U << 6) | (1U << 15) | (1U << 18),
        /* StartCompletion (6) -> StartPostWork, Started, DriversAdded, Removed, AwaitingQueuedRemoval */
        (1U << 3) | (1U << 7) | (1U << 8) | (1U << 15) | (1U << 18),
        /* StartPostWork (7) -> Started, DriversAdded, Removed, AwaitingQueuedRemoval */
        (1U << 3) | (1U << 8) | (1U << 15) | (1U << 18),
        /* Started (8) -> QueryStopped, EnumeratePending, AwaitingQueuedDeletion, AwaitingQueuedRemoval, QueryRemoved, RemovePendingCloses, Removed */
        (1U << 9) | (1U << 12) | (1U << 14) | (1U << 15) | (1U << 16) | (1U << 17) | (1U << 18),
        /* QueryStopped (9) -> Started, Stopped */
        (1U << 8) | (1U << 10),
        /* Stopped (10) -> RestartCompletion, Started, AwaitingQueuedDeletion, AwaitingQueuedRemoval, QueryRemoved, RemovePendingCloses, Removed */
        (1U << 8) | (1U << 11) | (1U << 14) | (1U << 15) | (1U << 16) | (1U << 17) | (1U << 18),
        /* RestartCompletion (11) -> Started, Stopped, Removed */
        (1U << 8) | (1U << 10) | (1U << 18),
        /* EnumeratePending (12) -> EnumerateCompletion, Started */
        (1U << 8) | (1U << 13),
        /* EnumerateCompletion (13) -> Started */
        (1U << 8),
        /* AwaitingQueuedDeletion (14) -> RemovePendingCloses, DeletePendingCloses, Removed, Deleted */
        (1U << 17) | (1U << 18) | (1U << 19) | (1U << 20),
        /* AwaitingQueuedRemoval (15) -> RemovePendingCloses, Removed, QueryRemoved, AwaitingQueuedDeletion */
        (1U << 14) | (1U << 16) | (1U << 17) | (1U << 18),
        /* QueryRemoved (16) -> Started, Stopped, DriversAdded, RemovePendingCloses, Removed, AwaitingQueuedRemoval, AwaitingQueuedDeletion */
        (1U << 3) | (1U << 8) | (1U << 10) | (1U << 14) | (1U << 15) | (1U << 17) | (1U << 18),
        /* RemovePendingCloses (17) -> Removed, DeletePendingCloses, Deleted */
        (1U << 18) | (1U << 19) | (1U << 20),
        /* Removed (18) -> Uninitialized, Initialized, DeletePendingCloses, Deleted */
        (1U << 1) | (1U << 2) | (1U << 19) | (1U << 20),
        /* DeletePendingCloses (19) -> Deleted */
        (1U << 20),
        /* Deleted (20) -> terminal */
        0U
    };

    return ((k_allowed[f] >> t) & 1U);
}

/* Exact PipAreDriversLoadedWorker semantics from devnode.c lines 101-162. */
WASM_EXPORT uint32_t pnpmgr_are_drivers_loaded(uint32_t current_state, uint32_t previous_state) {
    switch (current_state) {
        case DeviceNodeDriversAdded:
        case DeviceNodeResourcesAssigned:
        case DeviceNodeStartCompletion:
        case DeviceNodeStartPostWork:
        case DeviceNodeStarted:
        case DeviceNodeQueryStopped:
        case DeviceNodeStopped:
        case DeviceNodeRestartCompletion:
        case DeviceNodeEnumerateCompletion:
        case DeviceNodeQueryRemoved:
        case DeviceNodeRemovePendingCloses:
        case DeviceNodeDeletePendingCloses:
        case DeviceNodeAwaitingQueuedRemoval:
            return 1U;

        case DeviceNodeAwaitingQueuedDeletion:
            if (previous_state == DeviceNodeAwaitingQueuedDeletion) {
                return 0U;
            }
            return pnpmgr_are_drivers_loaded(previous_state, DeviceNodeUnspecified);

        case DeviceNodeUninitialized:
        case DeviceNodeInitialized:
        case DeviceNodeRemoved:
        case DeviceNodeDeleted:
        case DeviceNodeStartPending:
        case DeviceNodeEnumeratePending:
        case DeviceNodeUnspecified:
        default:
            return 0U;
    }
}

/* Exact PipIsDevNodeDNStarted semantics from devnode.c lines 166-225. */
WASM_EXPORT uint32_t pnpmgr_is_devnode_dn_started(uint32_t state) {
    switch (state) {
        case DeviceNodeStartPending:
        case DeviceNodeStartCompletion:
        case DeviceNodeStartPostWork:
        case DeviceNodeStarted:
        case DeviceNodeQueryStopped:
        case DeviceNodeEnumeratePending:
        case DeviceNodeEnumerateCompletion:
        case DeviceNodeStopped:
        case DeviceNodeRestartCompletion:
            return 1U;

        case DeviceNodeUninitialized:
        case DeviceNodeInitialized:
        case DeviceNodeDriversAdded:
        case DeviceNodeResourcesAssigned:
        case DeviceNodeRemoved:
        case DeviceNodeQueryRemoved:
        case DeviceNodeRemovePendingCloses:
        case DeviceNodeDeletePendingCloses:
        case DeviceNodeAwaitingQueuedRemoval:
        case DeviceNodeAwaitingQueuedDeletion:
        case DeviceNodeDeleted:
        case DeviceNodeUnspecified:
        default:
            return 0U;
    }
}

/* IopIsDeviceNodeDeleted macro from pnpiop.h line 809. */
WASM_EXPORT uint32_t pnpmgr_is_devnode_deleted(uint32_t state) {
    return (state == DeviceNodeDeletePendingCloses || state == DeviceNodeDeleted) ? 1U : 0U;
}

/* ---- DNF_* flags and CM_PROB_* helpers ---- */

WASM_EXPORT uint32_t pnpmgr_dnf_known_mask(void) {
    return DNF_KNOWN_MASK;
}

/* PipDoesDevNodeHaveProblem macro from pnpiop.h line 803. */
WASM_EXPORT uint32_t pnpmgr_dnf_has_problem(uint32_t flags) {
    return (flags & (DNF_HAS_PROBLEM | DNF_HAS_PRIVATE_PROBLEM)) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_dnf_is_boot_config_present(uint32_t flags) {
    return (flags & DNF_HAS_BOOT_CONFIG) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_prob_is_valid(uint32_t problem) {
    return (problem >= CM_PROB_NOT_CONFIGURED && problem <= CM_PROB_REGISTRY_TOO_LARGE) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_prob_to_name(uint32_t problem, uint32_t out_ptr, uint32_t out_cap) {
    const char *name = "CM_PROB_UNKNOWN";
    switch (problem) {
        case 1U:  name = "CM_PROB_NOT_CONFIGURED"; break;
        case 2U:  name = "CM_PROB_DEVLOADER_FAILED"; break;
        case 3U:  name = "CM_PROB_OUT_OF_MEMORY"; break;
        case 5U:  name = "CM_PROB_LACKED_ARBITRATOR"; break;
        case 6U:  name = "CM_PROB_BOOT_CONFIG_CONFLICT"; break;
        case 9U:  name = "CM_PROB_INVALID_DATA"; break;
        case 10U: name = "CM_PROB_FAILED_START"; break;
        case 12U: name = "CM_PROB_NORMAL_CONFLICT"; break;
        case 14U: name = "CM_PROB_NEED_RESTART"; break;
        case 18U: name = "CM_PROB_REINSTALL"; break;
        case 19U: name = "CM_PROB_REGISTRY"; break;
        case 22U: name = "CM_PROB_DISABLED"; break;
        case 24U: name = "CM_PROB_DEVICE_NOT_THERE"; break;
        case 28U: name = "CM_PROB_FAILED_INSTALL"; break;
        case 29U: name = "CM_PROB_HARDWARE_DISABLED"; break;
        case 31U: name = "CM_PROB_FAILED_ADD"; break;
        case 32U: name = "CM_PROB_DISABLED_SERVICE"; break;
        case 33U: name = "CM_PROB_TRANSLATION_FAILED"; break;
        case 37U: name = "CM_PROB_FAILED_DRIVER_ENTRY"; break;
        case 39U: name = "CM_PROB_DRIVER_FAILED_LOAD"; break;
        case 42U: name = "CM_PROB_DUPLICATE_DEVICE"; break;
        case 43U: name = "CM_PROB_FAILED_POST_START"; break;
        case 45U: name = "CM_PROB_PHANTOM"; break;
        case 48U: name = "CM_PROB_DRIVER_BLOCKED"; break;
        case 49U: name = "CM_PROB_REGISTRY_TOO_LARGE"; break;
        default: break;
    }
    return write_ascii(out_ptr, out_cap, name);
}

/* Map kernel DNF_* flags + PNP_DEVNODE_STATE to user-mode DN_* bits. */
WASM_EXPORT uint32_t pnpmgr_flags_to_dn_status(uint32_t dnf_flags, uint32_t state) {
    uint32_t dn = 0U;
    if (dnf_flags & DNF_MADEUP)               dn |= DN_ROOT_ENUMERATED;
    if (dnf_flags & DNF_HAL_NODE)             dn |= DN_HAL_NODE;
    if (dnf_flags & DNF_REENUMERATE)          dn |= DN_NEED_TO_ENUM;
    if (dnf_flags & DNF_LEGACY_DRIVER)        dn |= DN_LEGACY_DRIVER;
    if (dnf_flags & DNF_HAS_PROBLEM)          dn |= DN_HAS_PROBLEM;
    if (dnf_flags & DNF_HAS_PRIVATE_PROBLEM)  dn |= DN_PRIVATE_PROBLEM;
    if (dnf_flags & DNF_DRIVER_BLOCKED)       dn |= DN_DRIVER_BLOCKED;
    if (dnf_flags & DNF_CHILD_WITH_INVALID_ID) dn |= DN_CHILD_WITH_INVALID_ID;
    if (dnf_flags & DNF_DEVICE_GONE)          dn |= DN_DEVICE_DISCONNECTED;
    if (pnpmgr_are_drivers_loaded(state, DeviceNodeUnspecified)) dn |= DN_DRIVER_LOADED;
    if (pnpmgr_is_devnode_dn_started(state))  dn |= DN_STARTED;
    return dn;
}

/* ---- CM_PARTIAL_RESOURCE_DESCRIPTOR / CM_RESOURCE_LIST helpers ---- */

WASM_EXPORT uint32_t pnpmgr_res_desc_size(void) {
    return CM_PARTIAL_DESC_SIZE;
}

WASM_EXPORT uint32_t pnpmgr_res_type_is_arbitrated(uint32_t res_type) {
    if (res_type == CmResourceTypeNull ||
        res_type == CmResourceTypeDeviceSpecific ||
        (res_type & CmResourceTypeNonArbitrated) != 0U) {
        return 0U;
    }
    return (res_type < CmResourceTypeMaximum) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_res_desc_encode(
    uint32_t out_ptr,
    uint8_t type,
    uint8_t share,
    uint32_t flags,
    uint32_t start_lo,
    uint32_t start_hi,
    uint32_t length_or_vec,
    uint32_t aux
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    zero_bytes(p, CM_PARTIAL_DESC_SIZE);
    p[0] = type;
    p[1] = share;
    write_u16_le(p + 2, (uint16_t)(flags & 0xFFFFU));

    switch (type) {
        case CmResourceTypePort:
        case CmResourceTypeMemory:
            write_u32_le(p + 4, start_lo);
            write_u32_le(p + 8, start_hi);
            write_u32_le(p + 12, length_or_vec);
            break;
        case CmResourceTypeInterrupt:
            /* Level = start_lo, Vector = length_or_vec, Affinity = aux */
            write_u32_le(p + 4, start_lo);
            write_u32_le(p + 8, length_or_vec);
            write_u32_le(p + 12, aux);
            break;
        case CmResourceTypeDma:
            /* Channel = start_lo, Port = aux, Reserved1 = 0 */
            write_u32_le(p + 4, start_lo);
            write_u32_le(p + 8, aux);
            write_u32_le(p + 12, 0U);
            break;
        case CmResourceTypeBusNumber:
            /* Start = start_lo, Length = length_or_vec, Reserved = 0 */
            write_u32_le(p + 4, start_lo);
            write_u32_le(p + 8, length_or_vec);
            write_u32_le(p + 12, 0U);
            break;
        default:
            write_u32_le(p + 4, start_lo);
            write_u32_le(p + 8, start_hi);
            write_u32_le(p + 12, length_or_vec);
            break;
    }
    return STATUS_SUCCESS;
}

/* Decodes a 16-byte descriptor into 7 uint32_t words at out_fields_ptr. */
WASM_EXPORT uint32_t pnpmgr_res_desc_decode(uint32_t in_ptr, uint32_t out_fields_ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_fields_ptr;
    uint8_t type;
    if (in_ptr == 0U || out_fields_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    type = p[0];
    write_u32_le(out + 0, (uint32_t)type);
    write_u32_le(out + 4, (uint32_t)p[1]);
    write_u32_le(out + 8, (uint32_t)read_u16_le(p + 2));

    switch (type) {
        case CmResourceTypePort:
        case CmResourceTypeMemory:
            write_u32_le(out + 12, read_u32_le(p + 4));   /* start_lo */
            write_u32_le(out + 16, read_u32_le(p + 8));   /* start_hi */
            write_u32_le(out + 20, read_u32_le(p + 12));  /* length */
            write_u32_le(out + 24, 0U);                   /* aux */
            break;
        case CmResourceTypeInterrupt:
            write_u32_le(out + 12, read_u32_le(p + 4));   /* level */
            write_u32_le(out + 16, 0U);
            write_u32_le(out + 20, read_u32_le(p + 8));   /* vector */
            write_u32_le(out + 24, read_u32_le(p + 12));  /* affinity */
            break;
        case CmResourceTypeDma:
            write_u32_le(out + 12, read_u32_le(p + 4));   /* channel */
            write_u32_le(out + 16, 0U);
            write_u32_le(out + 20, 1U);                   /* implicit width 1 */
            write_u32_le(out + 24, read_u32_le(p + 8));   /* port */
            break;
        case CmResourceTypeBusNumber:
            write_u32_le(out + 12, read_u32_le(p + 4));   /* start */
            write_u32_le(out + 16, 0U);
            write_u32_le(out + 20, read_u32_le(p + 8));   /* length */
            write_u32_le(out + 24, 0U);
            break;
        default:
            write_u32_le(out + 12, read_u32_le(p + 4));
            write_u32_le(out + 16, read_u32_le(p + 8));
            write_u32_le(out + 20, read_u32_le(p + 12));
            write_u32_le(out + 24, 0U);
            break;
    }
    return STATUS_SUCCESS;
}

static uint32_t res_desc_conflicts_ptr(const uint8_t *a, const uint8_t *b) {
    uint8_t type_a = a[0];
    uint8_t type_b = b[0];
    uint8_t share_a = a[1];
    uint8_t share_b = b[1];

    if (type_a != type_b || !pnpmgr_res_type_is_arbitrated((uint32_t)type_a)) {
        return 0U;
    }
    /* Two shared resources of the same type do not conflict. */
    if (share_a == CmResourceShareShared && share_b == CmResourceShareShared) {
        return 0U;
    }

    switch (type_a) {
        case CmResourceTypePort:
        case CmResourceTypeMemory:
            return (uint32_t)ranges_overlap_64(
                read_u32_le(a + 8), read_u32_le(a + 4), read_u32_le(a + 12),
                read_u32_le(b + 8), read_u32_le(b + 4), read_u32_le(b + 12)
            );

        case CmResourceTypeInterrupt: {
            uint32_t vec_a = read_u32_le(a + 8);
            uint32_t vec_b = read_u32_le(b + 8);
            uint32_t aff_a = read_u32_le(a + 12);
            uint32_t aff_b = read_u32_le(b + 12);
            if (vec_a != vec_b) {
                return 0U;
            }
            if (aff_a != 0U && aff_b != 0U && (aff_a & aff_b) == 0U) {
                return 0U;
            }
            return 1U;
        }

        case CmResourceTypeDma:
            return (read_u32_le(a + 4) == read_u32_le(b + 4)) ? 1U : 0U;

        case CmResourceTypeBusNumber:
            return (uint32_t)ranges_overlap_64(
                0U, read_u32_le(a + 4), read_u32_le(a + 8),
                0U, read_u32_le(b + 4), read_u32_le(b + 8)
            );

        default:
            return 0U;
    }
}

WASM_EXPORT uint32_t pnpmgr_res_desc_conflicts(uint32_t desc_a_ptr, uint32_t desc_b_ptr) {
    if (desc_a_ptr == 0U || desc_b_ptr == 0U) {
        return 0U;
    }
    return res_desc_conflicts_ptr(
        (const uint8_t *)(uintptr_t)desc_a_ptr,
        (const uint8_t *)(uintptr_t)desc_b_ptr
    );
}

WASM_EXPORT uint32_t pnpmgr_res_list_encode_header(
    uint32_t out_ptr,
    uint32_t interface_type,
    uint32_t bus_number,
    uint32_t count
) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    write_u32_le(p + 0, 1U);              /* CM_RESOURCE_LIST.Count */
    write_u32_le(p + 4, interface_type);  /* List[0].InterfaceType */
    write_u32_le(p + 8, bus_number);      /* List[0].BusNumber */
    write_u16_le(p + 12, 1U);             /* PartialResourceList.Version */
    write_u16_le(p + 14, 1U);             /* PartialResourceList.Revision */
    write_u32_le(p + 16, count);          /* PartialResourceList.Count */
    return CM_RESOURCE_LIST_HEADER_SIZE;
}

WASM_EXPORT uint32_t pnpmgr_res_list_has_conflict(
    uint32_t list_a_ptr,
    uint32_t count_a,
    uint32_t list_b_ptr,
    uint32_t count_b
) {
    const uint8_t *a = (const uint8_t *)(uintptr_t)list_a_ptr;
    const uint8_t *b = (const uint8_t *)(uintptr_t)list_b_ptr;
    uint32_t i, j;
    if (list_a_ptr == 0U || list_b_ptr == 0U) {
        return 0U;
    }
    for (i = 0U; i < count_a; i++) {
        for (j = 0U; j < count_b; j++) {
            if (res_desc_conflicts_ptr(a + i * CM_PARTIAL_DESC_SIZE,
                                       b + j * CM_PARTIAL_DESC_SIZE)) {
                return 1U;
            }
        }
    }
    return 0U;
}

/* Returns packed (i << 16) | j on first intra-list conflict, or 0xFFFFFFFFU. */
WASM_EXPORT uint32_t pnpmgr_res_list_find_conflict(uint32_t list_ptr, uint32_t count) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)list_ptr;
    uint32_t i, j;
    if (list_ptr == 0U || count < 2U) {
        return 0xFFFFFFFFU;
    }
    for (i = 0U; i < count; i++) {
        for (j = i + 1U; j < count; j++) {
            if (res_desc_conflicts_ptr(p + i * CM_PARTIAL_DESC_SIZE,
                                       p + j * CM_PARTIAL_DESC_SIZE)) {
                return (i << 16) | (j & 0xFFFFU);
            }
        }
    }
    return 0xFFFFFFFFU;
}

/* ---- DEVICE_RELATION_TYPE classifier & device interface GUID validator ---- */

WASM_EXPORT uint32_t pnpmgr_relation_type_is_valid(uint32_t rel_type) {
    return (rel_type <= SingleBusRelations) ? 1U : 0U;
}

WASM_EXPORT uint32_t pnpmgr_relation_type_class(uint32_t rel_type) {
    switch (rel_type) {
        case BusRelations:
            return REL_CLASS_ENUMERATION | REL_CLASS_DEPENDENT;
        case EjectionRelations:
            return REL_CLASS_REMOVAL | REL_CLASS_DEPENDENT;
        case PowerRelations:
            return REL_CLASS_POWER | REL_CLASS_DEPENDENT;
        case RemovalRelations:
            return REL_CLASS_REMOVAL | REL_CLASS_DEPENDENT;
        case TargetDeviceRelation:
            return REL_CLASS_TARGET;
        case SingleBusRelations:
            return REL_CLASS_ENUMERATION;
        default:
            return 0U;
    }
}

WASM_EXPORT uint32_t pnpmgr_relation_type_name(uint32_t rel_type, uint32_t out_ptr, uint32_t out_cap) {
    switch (rel_type) {
        case BusRelations:         return write_ascii(out_ptr, out_cap, "BusRelations");
        case EjectionRelations:    return write_ascii(out_ptr, out_cap, "EjectionRelations");
        case PowerRelations:       return write_ascii(out_ptr, out_cap, "PowerRelations");
        case RemovalRelations:     return write_ascii(out_ptr, out_cap, "RemovalRelations");
        case TargetDeviceRelation: return write_ascii(out_ptr, out_cap, "TargetDeviceRelation");
        case SingleBusRelations:   return write_ascii(out_ptr, out_cap, "SingleBusRelations");
        default:                   return write_ascii(out_ptr, out_cap, "UnknownRelation");
    }
}

/* Validates "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}" (GUID_STRING_LENGTH = 38). */
static uint32_t validate_guid_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    if (len != GUID_STRING_LENGTH) {
        return 0U;
    }
    if (s[0] != '{' || s[37] != '}') {
        return 0U;
    }
    if (s[9] != '-' || s[14] != '-' || s[19] != '-' || s[24] != '-') {
        return 0U;
    }
    for (i = 1U; i < 37U; i++) {
        if (i == 9U || i == 14U || i == 19U || i == 24U) {
            continue;
        }
        if (!is_hex_char(s[i])) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t pnpmgr_validate_guid_string(uint32_t str_ptr, uint32_t len) {
    if (str_ptr == 0U) {
        return 0U;
    }
    return validate_guid_bytes((const uint8_t *)(uintptr_t)str_ptr, len);
}

/*
 * Validates NT 5.1 device interface symbolic link paths from devintrf.c:
 *   1 = user prefix "\\?\"
 *   2 = kernel prefix "\??\"
 *   3 = global prefix "\GLOBAL??\"
 *   0 = invalid
 * Checks that the link contains "#{" followed by a valid 38-char class GUID.
 */
WASM_EXPORT uint32_t pnpmgr_validate_dev_interface_symlink(uint32_t str_ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)str_ptr;
    uint32_t kind = 0U;
    uint32_t start = 0U;
    uint32_t i;

    if (str_ptr == 0U || len < 4U + 1U + GUID_STRING_LENGTH) {
        return 0U;
    }
    if (s[0] == '\\' && s[1] == '\\' && s[2] == '?' && s[3] == '\\') {
        kind = 1U;
        start = 4U;
    } else if (s[0] == '\\' && s[1] == '?' && s[2] == '?' && s[3] == '\\') {
        kind = 2U;
        start = 4U;
    } else if (len >= 10U &&
               s[0] == '\\' && s[1] == 'G' && s[2] == 'L' && s[3] == 'O' &&
               s[4] == 'B' && s[5] == 'A' && s[6] == 'L' &&
               s[7] == '?' && s[8] == '?' && s[9] == '\\') {
        kind = 3U;
        start = 10U;
    } else {
        return 0U;
    }

    for (i = start; i + 1U + GUID_STRING_LENGTH <= len; i++) {
        if (s[i] == '#' && s[i + 1U] == '{') {
            uint32_t gstart = i + 1U;
            if (gstart + GUID_STRING_LENGTH <= len &&
                validate_guid_bytes(s + gstart, GUID_STRING_LENGTH)) {
                uint32_t after = gstart + GUID_STRING_LENGTH;
                if (after == len || s[after] == '\\') {
                    return kind;
                }
            }
        }
    }
    return 0U;
}

/* ---- In-memory PnP DevNode table ---- */

static PnpDevNode *resolve_handle(uint32_t handle, uint16_t *out_idx) {
    uint16_t idx;
    uint16_t gen;
    if (handle == 0U) {
        return (PnpDevNode *)0;
    }
    idx = (uint16_t)((handle & 0xFFFFU) - 1U);
    gen = (uint16_t)((handle >> 16) & 0xFFFFU);
    if (idx >= MAX_DEVNODES || gen == 0U) {
        return (PnpDevNode *)0;
    }
    if (!g_devnodes[idx].in_use || g_devnodes[idx].generation != gen) {
        return (PnpDevNode *)0;
    }
    if (out_idx != (uint16_t *)0) {
        *out_idx = idx;
    }
    return &g_devnodes[idx];
}

static uint32_t make_handle(uint16_t idx) {
    return ((uint32_t)g_devnodes[idx].generation << 16) | (uint32_t)(idx + 1U);
}

static void detach_node_idx(uint16_t child_idx) {
    PnpDevNode *child = &g_devnodes[child_idx];
    uint16_t p_idx = child->parent_idx;
    if (p_idx == INVALID_INDEX) {
        return;
    }
    PnpDevNode *parent = &g_devnodes[p_idx];
    if (parent->first_child_idx == child_idx) {
        parent->first_child_idx = child->next_sibling_idx;
    } else {
        uint16_t cur = parent->first_child_idx;
        while (cur != INVALID_INDEX) {
            if (g_devnodes[cur].next_sibling_idx == child_idx) {
                g_devnodes[cur].next_sibling_idx = child->next_sibling_idx;
                break;
            }
            cur = g_devnodes[cur].next_sibling_idx;
        }
    }
    child->parent_idx = INVALID_INDEX;
    child->next_sibling_idx = INVALID_INDEX;
}

WASM_EXPORT void pnpmgr_table_reset(void) {
    uint32_t i;
    for (i = 0U; i < MAX_DEVNODES; i++) {
        zero_bytes((uint8_t *)&g_devnodes[i], (uint32_t)sizeof(PnpDevNode));
        g_devnodes[i].parent_idx = INVALID_INDEX;
        g_devnodes[i].first_child_idx = INVALID_INDEX;
        g_devnodes[i].next_sibling_idx = INVALID_INDEX;
    }
    g_next_gen = 1U;
}

WASM_EXPORT uint32_t pnpmgr_table_count(void) {
    uint32_t i;
    uint32_t c = 0U;
    for (i = 0U; i < MAX_DEVNODES; i++) {
        if (g_devnodes[i].in_use) {
            c++;
        }
    }
    return c;
}

WASM_EXPORT uint32_t pnpmgr_devnode_alloc(uint32_t initial_flags, uint32_t interface_type, uint32_t bus_number) {
    uint16_t i;
    for (i = 0U; i < MAX_DEVNODES; i++) {
        if (!g_devnodes[i].in_use) {
            PnpDevNode *n = &g_devnodes[i];
            zero_bytes((uint8_t *)n, (uint32_t)sizeof(PnpDevNode));
            n->in_use = 1U;
            n->generation = g_next_gen++;
            if (g_next_gen == 0U) {
                g_next_gen = 1U;
            }
            n->parent_idx = INVALID_INDEX;
            n->first_child_idx = INVALID_INDEX;
            n->next_sibling_idx = INVALID_INDEX;
            n->state = DeviceNodeUninitialized;
            n->previous_state = DeviceNodeUnspecified;
            n->flags = initial_flags & DNF_KNOWN_MASK;
            n->interface_type = interface_type;
            n->bus_number = bus_number;
            return make_handle(i);
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t pnpmgr_devnode_free(uint32_t handle) {
    uint16_t idx;
    PnpDevNode *n = resolve_handle(handle, &idx);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    detach_node_idx(idx);
    while (n->first_child_idx != INVALID_INDEX) {
        detach_node_idx(n->first_child_idx);
    }
    n->in_use = 0U;
    n->generation = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_transition(uint32_t handle, uint32_t new_state) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    if (!pnpmgr_devnode_state_transition_valid(n->state, new_state)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    /* PipSetDevNodeState DBG check: cannot delete while DNF_ENUMERATED is set. */
    if ((new_state == DeviceNodeDeleted || new_state == DeviceNodeDeletePendingCloses) &&
        (n->flags & DNF_ENUMERATED) != 0U) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    if (n->state != new_state) {
        n->previous_state = n->state;
        n->state = new_state;
        n->state_history[n->state_history_entry] = n->previous_state;
        n->state_history_entry = (uint8_t)((n->state_history_entry + 1U) % STATE_HISTORY_SIZE);
    }
    return STATUS_SUCCESS;
}

/* Mirrors PipRestoreDevNodeState from devnode.c. */
WASM_EXPORT uint32_t pnpmgr_devnode_restore_state(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    if (n->previous_state == DeviceNodeUnspecified) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    n->state = n->previous_state;
    n->previous_state = DeviceNodeUnspecified;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_state(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    return n ? n->state : 0U;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_prev_state(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    return n ? n->previous_state : 0U;
}

WASM_EXPORT uint32_t pnpmgr_devnode_set_flags(uint32_t handle, uint32_t flags_mask) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    n->flags |= (flags_mask & DNF_KNOWN_MASK);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_clear_flags(uint32_t handle, uint32_t flags_mask) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    n->flags &= ~flags_mask;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_flags(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    return n ? n->flags : 0U;
}

/* Mirrors PipSetDevNodeProblem from devnode.c lines 237-247. */
WASM_EXPORT uint32_t pnpmgr_devnode_set_problem(uint32_t handle, uint32_t problem) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    if (problem == 0U || !pnpmgr_prob_is_valid(problem)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (n->state == DeviceNodeStarted) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    if (n->state == DeviceNodeUninitialized &&
        (n->flags & DNF_ENUMERATED) != 0U &&
        problem != CM_PROB_INVALID_DATA) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    n->flags |= DNF_HAS_PROBLEM;
    n->problem = problem;
    return STATUS_SUCCESS;
}

/* Mirrors PipClearDevNodeProblem from devnode.c lines 228-235. */
WASM_EXPORT uint32_t pnpmgr_devnode_clear_problem(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    n->flags &= ~DNF_HAS_PROBLEM;
    n->problem = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_problem(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    return n ? n->problem : 0U;
}

WASM_EXPORT uint32_t pnpmgr_devnode_attach_child(uint32_t parent_handle, uint32_t child_handle) {
    uint16_t p_idx, c_idx, anc;
    PnpDevNode *parent = resolve_handle(parent_handle, &p_idx);
    PnpDevNode *child = resolve_handle(child_handle, &c_idx);
    if (parent == (PnpDevNode *)0 || child == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    if (p_idx == c_idx) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Reject attaching an ancestor as a child of its own descendant. */
    anc = parent->parent_idx;
    while (anc != INVALID_INDEX) {
        if (anc == c_idx) {
            return STATUS_INVALID_PARAMETER;
        }
        anc = g_devnodes[anc].parent_idx;
    }
    detach_node_idx(c_idx);
    child->parent_idx = p_idx;
    child->next_sibling_idx = parent->first_child_idx;
    parent->first_child_idx = c_idx;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_detach_child(uint32_t child_handle) {
    uint16_t c_idx;
    PnpDevNode *child = resolve_handle(child_handle, &c_idx);
    if (child == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    detach_node_idx(c_idx);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_parent(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0 || n->parent_idx == INVALID_INDEX) {
        return 0U;
    }
    return make_handle(n->parent_idx);
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_first_child(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0 || n->first_child_idx == INVALID_INDEX) {
        return 0U;
    }
    return make_handle(n->first_child_idx);
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_next_sibling(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0 || n->next_sibling_idx == INVALID_INDEX) {
        return 0U;
    }
    return make_handle(n->next_sibling_idx);
}

WASM_EXPORT uint32_t pnpmgr_devnode_assign_resource(uint32_t handle, uint32_t desc_ptr) {
    uint16_t idx, i;
    uint32_t j;
    const uint8_t *desc = (const uint8_t *)(uintptr_t)desc_ptr;
    PnpDevNode *n = resolve_handle(handle, &idx);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    if (desc_ptr == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (n->res_count >= MAX_DEVNODE_RESOURCES) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    /* Check against all other active devnodes in the table. */
    for (i = 0U; i < MAX_DEVNODES; i++) {
        if (!g_devnodes[i].in_use || i == idx) {
            continue;
        }
        for (j = 0U; j < g_devnodes[i].res_count; j++) {
            if (res_desc_conflicts_ptr(g_devnodes[i].res_descs[j], desc)) {
                return STATUS_CONFLICTING_ADDRESSES;
            }
        }
    }
    copy_bytes(n->res_descs[n->res_count], desc, CM_PARTIAL_DESC_SIZE);
    n->res_count++;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_clear_resources(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    if (n == (PnpDevNode *)0) {
        return STATUS_NO_SUCH_DEVICE;
    }
    n->res_count = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t pnpmgr_devnode_get_resource_count(uint32_t handle) {
    PnpDevNode *n = resolve_handle(handle, (uint16_t *)0);
    return n ? (uint32_t)n->res_count : 0U;
}
