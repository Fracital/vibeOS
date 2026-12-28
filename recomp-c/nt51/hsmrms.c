/*
 * Standalone freestanding C -> WASM port of NT 5.1 HSM Removable Media Service
 * (hsmrms / rms.dll) server helpers.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/hsm/inc/rms.h
 *   base/fs/hsm/types/wsb/wsberror.mc
 *   base/fs/hsm/rms/server/rms.cpp
 *   base/fs/hsm/rms/server/rmscartg.h
 *   base/fs/hsm/rms/server/rmscartg.cpp
 *   base/fs/hsm/rms/server/rmsmdset.h
 *   base/fs/hsm/rms/server/rmsreqst.h
 *   base/fs/hsm/rms/server/rmsreqst.cpp
 *   base/fs/hsm/fsa/fsafltr.cpp
 *
 * ABI notes:
 *   - All exported scalar parameters and return values use uint32_t to avoid
 *     wasm signext i8 ABI mismatches.
 *   - All tables and state are static globals to respect the 64 KiB wasm stack.
 *   - Static byte loops are used instead of memcpy, memset, or struct copies.
 *   - Only 32-bit integer arithmetic is used (no __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Common HRESULT constants */
#define RMS_S_OK         0x00000000u
#define RMS_S_FALSE      0x00000001u
#define RMS_E_NOTIMPL    0x80004001u
#define RMS_E_UNEXPECTED 0x8000FFFFu

/*
 * base/fs/hsm/types/wsb/wsberror.mc:
 *   SeverityNames=(Success=0x0 Fail=0x2)
 *   FacilityNames=(Rms=0x101)
 *   Base HRESULT = (0x2u << 30) | (0x101u << 16) = 0x81010000u
 */
#define RMS_HR_BASE                        0x81010000u
#define RMS_E_FIRST                        (RMS_HR_BASE + 0x00u)
#define RMS_E_NOT_FOUND                    (RMS_HR_BASE + 0x01u)
#define RMS_E_NOT_SUPPORTED                (RMS_HR_BASE + 0x02u)
#define RMS_E_RESOURCE_BUSY                (RMS_HR_BASE + 0x03u)
#define RMS_E_CARTRIDGE_BUSY               (RMS_HR_BASE + 0x04u)
#define RMS_E_DRIVE_BUSY                   (RMS_HR_BASE + 0x05u)
#define RMS_E_RESOURCE_UNAVAILABLE         (RMS_HR_BASE + 0x06u)
#define RMS_E_CARTRIDGE_UNAVAILABLE        (RMS_HR_BASE + 0x07u)
#define RMS_E_DRIVE_UNAVAILABLE            (RMS_HR_BASE + 0x08u)
#define RMS_E_LIBRARY_UNAVAILABLE          (RMS_HR_BASE + 0x09u)
#define RMS_E_ACCESS_DENIED                (RMS_HR_BASE + 0x0Au)
#define RMS_E_INVALIDARG                   (RMS_HR_BASE + 0x0Bu)
#define RMS_E_CANCELLED                    (RMS_HR_BASE + 0x0Cu)
#define RMS_E_REQUEST_REFUSED              (RMS_HR_BASE + 0x0Du)
#define RMS_E_WRITE_PROTECT                (RMS_HR_BASE + 0x0Eu)
#define RMS_E_MEDIA_OFFLINE                (RMS_HR_BASE + 0x0Fu)
#define RMS_E_TIMEOUT                      (RMS_HR_BASE + 0x10u)
#define RMS_E_SCRATCH_NOT_FOUND            (RMS_HR_BASE + 0x11u)
#define RMS_E_SCRATCH_NOT_FOUND_FINAL      (RMS_HR_BASE + 0x12u)
#define RMS_E_CARTRIDGE_NOT_FOUND          (RMS_HR_BASE + 0x13u)
#define RMS_E_CARTRIDGE_DISABLED           (RMS_HR_BASE + 0x14u)
#define RMS_E_CARTRIDGE_NOT_MOUNTED        (RMS_HR_BASE + 0x15u)
#define RMS_E_LIBRARY_NOT_FOUND            (RMS_HR_BASE + 0x16u)
#define RMS_E_MEDIASET_NOT_FOUND           (RMS_HR_BASE + 0x17u)
#define RMS_E_ALREADY_EXISTS               (RMS_HR_BASE + 0x18u)
#define RMS_E_NTMS_OBJECT_NOT_FOUND        (RMS_HR_BASE + 0x19u)
#define RMS_E_NTMS_NOT_CONNECTED           (RMS_HR_BASE + 0x1Au)
#define RMS_E_NOT_CONFIGURED_FOR_NTMS      (RMS_HR_BASE + 0x1Bu)
#define RMS_E_NTMS_NOT_REGISTERED          (RMS_HR_BASE + 0x1Cu)
#define RMS_E_NOT_READY_SERVER_STARTING    (RMS_HR_BASE + 0x1Du)
#define RMS_E_NOT_READY_SERVER_STARTED     (RMS_HR_BASE + 0x1Eu)
#define RMS_E_NOT_READY_SERVER_INITIALIZING (RMS_HR_BASE + 0x1Fu)
#define RMS_E_NOT_READY_SERVER_STOPPING    (RMS_HR_BASE + 0x20u)
#define RMS_E_NOT_READY_SERVER_STOPPED     (RMS_HR_BASE + 0x21u)
#define RMS_E_NOT_READY_SERVER_SUSPENDING  (RMS_HR_BASE + 0x22u)
#define RMS_E_NOT_READY_SERVER_SUSPENDED   (RMS_HR_BASE + 0x23u)
#define RMS_E_NOT_READY_SERVER_RESUMING    (RMS_HR_BASE + 0x24u)
#define RMS_E_NOT_READY_SERVER_DISABLED    (RMS_HR_BASE + 0x25u)
#define RMS_E_NOT_READY_SERVER_LOCKED      (RMS_HR_BASE + 0x26u)
#define RMS_E_DATABASE_MISMATCH            (RMS_HR_BASE + 0x27u)
#define RMS_E_DATABASE_VERSION_MISMATCH    (RMS_HR_BASE + 0x28u)
#define RMS_E_POWER_EVENT                  (RMS_HR_BASE + 0x29u)
#define RMS_E_LAST                         (RMS_HR_BASE + 0x2Au)

/* base/fs/hsm/inc/rms.h: RmsServerState */
#define RmsServerStateUnknown      0u
#define RmsServerStateStarting     1u
#define RmsServerStateStarted      2u
#define RmsServerStateInitializing 3u
#define RmsServerStateReady        4u
#define RmsServerStateStopping     5u
#define RmsServerStateStopped      6u
#define RmsServerStateSuspending   7u
#define RmsServerStateSuspended    8u
#define RmsServerStateResuming     9u
#define NumberOfRmsServerStates    10u

/* base/fs/hsm/inc/rms.h: RmsElement */
#define RmsElementUnknown 0u
#define RmsElementStage   1u
#define RmsElementStorage 2u
#define RmsElementShelf   3u
#define RmsElementOffSite 4u
#define RmsElementDrive   5u
#define RmsElementChanger 6u
#define RmsElementIEPort  7u

/* base/fs/hsm/inc/rms.h: RmsStatus */
#define RmsStatusUnknown  0u
#define RmsStatusPrivate  1u
#define RmsStatusScratch  2u
#define RmsStatusCleaning 3u

/* base/fs/hsm/inc/rms.h: RmsState */
#define RmsStateUnknown  0u
#define RmsStateEnabled  1u
#define RmsStateDisabled 2u
#define RmsStateError    3u

/* base/fs/hsm/inc/rms.h: RmsMedia */
#define RmsMediaUnknown 0x0000u
#define RmsMedia8mm     0x0001u
#define RmsMedia4mm     0x0002u
#define RmsMediaDLT     0x0004u
#define RmsMediaOptical 0x0008u
#define RmsMediaMO35    0x0010u
#define RmsMediaWORM    0x0020u
#define RmsMediaCDR     0x0040u
#define RmsMediaDVD     0x0080u
#define RmsMediaDisk    0x0100u
#define RmsMediaFixed   0x0200u
#define RmsMediaTape    0x0400u
#define RmsMediaAllMask 0x07FFu

/* base/fs/hsm/inc/rms.h: RmsDevice */
#define RmsDeviceUnknown       0u
#define RmsDeviceFixedDisk     1u
#define RmsDeviceRemovableDisk 2u
#define RmsDeviceTape          3u
#define RmsDeviceCDROM         4u
#define RmsDeviceWORM          5u
#define RmsDeviceOptical       6u
#define RmsDeviceChanger       7u

/* base/fs/hsm/inc/rms.h: SCSI inquiry device types */
#define DIRECT_ACCESS_DEVICE           0x00u
#define SEQUENTIAL_ACCESS_DEVICE       0x01u
#define WRITE_ONCE_READ_MULTIPLE_DEV   0x04u
#define READ_ONLY_DIRECT_ACCESS_DEVICE 0x05u
#define OPTICAL_DEVICE                 0x07u
#define MEDIUM_CHANGER                 0x08u

/* base/fs/hsm/inc/rms.h: RmsMediaSet */
#define RmsMediaSetUnknown 1300u
#define RmsMediaSetFolder  1301u
#define RmsMediaSetLibrary 1302u
#define RmsMediaSetShelf   1303u
#define RmsMediaSetOffSite 1304u
#define RmsMediaSetNTMS    1305u
#define RmsMediaSetLAST    1306u

/* base/fs/hsm/inc/rms.h: RmsMediaManager */
#define RmsMediaManagerUnknown 1400u
#define RmsMediaManagerNative  1401u
#define RmsMediaManagerNTMS    1402u
#define RmsMediaManagerLAST    1403u

/* base/fs/hsm/inc/rms.h: mount/dismount/allocate option flags */
#define RMS_NONE                   0x00000000u
#define RMS_MOUNT_NO_BLOCK         0x00000001u
#define RMS_DISMOUNT_IMMEDIATE     0x00000002u
#define RMS_SHORT_TIMEOUT          0x00000004u
#define RMS_DISMOUNT_DEFERRED_ONLY 0x00000008u
#define RMS_ALLOCATE_NO_BLOCK      0x00000010u
#define RMS_USE_MOUNT_NO_DEADLOCK  0x00000020u
#define RMS_SERIALIZE_MOUNT        0x00000040u
#define RMS_DUPLICATE_RECYCLEONERR 0x00010000u

/* base/fs/hsm/inc/rms.h: default parameter values */
#define RMS_DEFAULT_BLOCK_SIZE               1024u
#define RMS_DEFAULT_BUFFER_SIZE              65536u
#define RMS_DEFAULT_FORMAT_WAIT_TIME         1200000u
#define RMS_DEFAULT_NOTIFICATION_WAIT_TIME   10000u
#define RMS_DEFAULT_ALLOCATE_WAIT_TIME       3600000u
#define RMS_DEFAULT_MOUNT_WAIT_TIME          14400000u
#define RMS_DEFAULT_REQUEST_WAIT_TIME        3600000u
#define RMS_DEFAULT_DISMOUNT_WAIT_TIME       5000u
#define RMS_DEFAULT_AFTER_DISMOUNT_WAIT_TIME 1000u
#define RMS_DEFAULT_SHORT_WAIT_TIME          1800000u
#define RMS_DEFAULT_MEDIA_COPY_TOLERANCE     2u

/* Table limits */
#define HSMRMS_MAX_MEDIASETS  16u
#define HSMRMS_MAX_CARTRIDGES 64u
#define HSMRMS_MAX_REQUESTS   32u
#define HSMRMS_INVALID_INDEX  0xFFFFFFFFu

/* Error classification categories */
#define HSMRMS_ERR_OK        0u
#define HSMRMS_ERR_RETRYABLE 1u
#define HSMRMS_ERR_NOT_READY 2u
#define HSMRMS_ERR_NOT_FOUND 3u
#define HSMRMS_ERR_POLICY    4u
#define HSMRMS_ERR_CONFIG    5u
#define HSMRMS_ERR_ARGUMENT  6u
#define HSMRMS_ERR_OTHER     7u

/* Request operation codes */
#define HSMRMS_OP_NONE       0u
#define HSMRMS_OP_MOUNT      1u
#define HSMRMS_OP_DISMOUNT   2u
#define HSMRMS_OP_HOME       3u
#define HSMRMS_OP_AUDIT      4u
#define HSMRMS_OP_ALLOCATE   5u
#define HSMRMS_OP_DEALLOCATE 6u

/* Cartridge query field IDs */
#define HSMRMS_CF_STATUS         0u
#define HSMRMS_CF_MEDIA_TYPE     1u
#define HSMRMS_CF_MANAGED_BY     2u
#define HSMRMS_CF_IS_MOUNTED     3u
#define HSMRMS_CF_IS_SERIALIZED  4u
#define HSMRMS_CF_REFCOUNT       5u
#define HSMRMS_CF_MOUNT_COUNT    6u
#define HSMRMS_CF_DISMOUNT_COUNT 7u
#define HSMRMS_CF_HOME_ELEMENT   8u
#define HSMRMS_CF_CUR_ELEMENT    9u
#define HSMRMS_CF_MEDIASET_IDX   10u
#define HSMRMS_CF_BLOCK_SIZE     11u
#define HSMRMS_CF_OWNER_THREAD   12u
#define HSMRMS_CF_OBJECT_STATE   13u

/* Request query field IDs */
#define HSMRMS_RF_REQUEST_NO  0u
#define HSMRMS_RF_CART_IDX    1u
#define HSMRMS_RF_OP_CODE     2u
#define HSMRMS_RF_OPTIONS     3u
#define HSMRMS_RF_IS_DONE     4u
#define HSMRMS_RF_PERCENT     5u
#define HSMRMS_RF_START_TICK  6u
#define HSMRMS_RF_STOP_TICK   7u
#define HSMRMS_RF_RESULT_HR   8u

/* Stats IDs */
#define HSMRMS_STAT_MOUNTS_OK        0u
#define HSMRMS_STAT_MOUNTS_FAILED    1u
#define HSMRMS_STAT_MOUNTS_BUSY      2u
#define HSMRMS_STAT_DISMOUNTS_OK     3u
#define HSMRMS_STAT_DISMOUNTS_DEFER  4u
#define HSMRMS_STAT_REQ_SUBMITTED    5u
#define HSMRMS_STAT_REQ_DONE         6u
#define HSMRMS_STAT_REQ_FAILED       7u
#define HSMRMS_STAT_MEDIASET_COUNT   8u
#define HSMRMS_STAT_CARTRIDGE_COUNT  9u
#define HSMRMS_STAT_ACTIVE_REQUESTS  10u

/* Default parameter IDs */
#define HSMRMS_PARAM_BLOCK_SIZE        0u
#define HSMRMS_PARAM_BUFFER_SIZE       1u
#define HSMRMS_PARAM_FORMAT_WAIT       2u
#define HSMRMS_PARAM_NOTIFY_WAIT       3u
#define HSMRMS_PARAM_ALLOCATE_WAIT     4u
#define HSMRMS_PARAM_MOUNT_WAIT        5u
#define HSMRMS_PARAM_REQUEST_WAIT      6u
#define HSMRMS_PARAM_DISMOUNT_WAIT     7u
#define HSMRMS_PARAM_AFTER_DISMOUNT    8u
#define HSMRMS_PARAM_SHORT_WAIT        9u
#define HSMRMS_PARAM_COPY_TOLERANCE    10u

/* CRmsMediaSet state */
typedef struct {
    uint32_t in_use;
    uint32_t set_type;
    uint32_t media_supported;
    uint32_t max_cartridges;
    uint32_t occupancy;
    uint32_t copy_supported;
} hsmrms_mediaset_t;

/* CRmsCartridge state */
typedef struct {
    uint32_t in_use;
    uint32_t mediaset_idx;
    uint32_t media_type;
    uint32_t status;
    uint32_t object_state;
    uint32_t managed_by;
    uint32_t block_size;
    uint32_t home_element;
    uint32_t cur_element;
    uint32_t is_mounted;
    uint32_t is_serialized;
    uint32_t refcount;
    uint32_t owner_thread;
    uint32_t mount_count;
    uint32_t dismount_count;
} hsmrms_cart_t;

/* CRmsRequest state */
typedef struct {
    uint32_t in_use;
    uint32_t request_no;
    uint32_t cart_idx;
    uint32_t op_code;
    uint32_t options;
    uint32_t is_done;
    uint32_t percent_complete;
    uint32_t start_tick;
    uint32_t stop_tick;
    uint32_t result_hr;
} hsmrms_req_t;

static uint32_t g_server_state = RmsServerStateStopped;
static uint32_t g_server_enabled = 0u;
static uint32_t g_server_locked = 0u;
static uint32_t g_next_request_no = 1u;

static uint32_t g_mounts_ok = 0u;
static uint32_t g_mounts_failed = 0u;
static uint32_t g_mounts_busy = 0u;
static uint32_t g_dismounts_ok = 0u;
static uint32_t g_dismounts_defer = 0u;
static uint32_t g_req_submitted = 0u;
static uint32_t g_req_done = 0u;
static uint32_t g_req_failed = 0u;
static uint32_t g_mediaset_count = 0u;
static uint32_t g_cart_count = 0u;

static hsmrms_mediaset_t g_mediasets[HSMRMS_MAX_MEDIASETS];
static hsmrms_cart_t g_carts[HSMRMS_MAX_CARTRIDGES];
static hsmrms_req_t g_reqs[HSMRMS_MAX_REQUESTS];

static void zero_bytes(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

WASM_EXPORT uint32_t hsmrms_version(void) {
    return 0x05010001u;
}

WASM_EXPORT void hsmrms_reset(void) {
    zero_bytes(g_mediasets, (uint32_t)sizeof(g_mediasets));
    zero_bytes(g_carts, (uint32_t)sizeof(g_carts));
    zero_bytes(g_reqs, (uint32_t)sizeof(g_reqs));
    g_server_state = RmsServerStateStopped;
    g_server_enabled = 0u;
    g_server_locked = 0u;
    g_next_request_no = 1u;
    g_mounts_ok = 0u;
    g_mounts_failed = 0u;
    g_mounts_busy = 0u;
    g_dismounts_ok = 0u;
    g_dismounts_defer = 0u;
    g_req_submitted = 0u;
    g_req_done = 0u;
    g_req_failed = 0u;
    g_mediaset_count = 0u;
    g_cart_count = 0u;
}

/* Server state and CRmsSink readiness logic (base/fs/hsm/inc/rms.h) */
WASM_EXPORT uint32_t hsmrms_server_set_state(uint32_t new_state, uint32_t enabled, uint32_t locked) {
    if (new_state >= NumberOfRmsServerStates) {
        return RMS_E_INVALIDARG;
    }
    g_server_state = new_state;
    g_server_enabled = enabled ? 1u : 0u;
    g_server_locked = locked ? 1u : 0u;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_server_get_state(void) {
    return g_server_state;
}

WASM_EXPORT uint32_t hsmrms_server_is_ready(void) {
    if (!g_server_enabled) {
        return RMS_E_NOT_READY_SERVER_DISABLED;
    }
    if (g_server_locked) {
        return RMS_E_NOT_READY_SERVER_LOCKED;
    }
    switch (g_server_state) {
        case RmsServerStateStarting:     return RMS_E_NOT_READY_SERVER_STARTING;
        case RmsServerStateStarted:      return RMS_E_NOT_READY_SERVER_STARTED;
        case RmsServerStateInitializing: return RMS_E_NOT_READY_SERVER_INITIALIZING;
        case RmsServerStateReady:        return RMS_S_OK;
        case RmsServerStateStopping:     return RMS_E_NOT_READY_SERVER_STOPPING;
        case RmsServerStateStopped:      return RMS_E_NOT_READY_SERVER_STOPPED;
        case RmsServerStateSuspending:   return RMS_E_NOT_READY_SERVER_SUSPENDING;
        case RmsServerStateSuspended:    return RMS_E_NOT_READY_SERVER_SUSPENDED;
        case RmsServerStateResuming:     return RMS_E_NOT_READY_SERVER_RESUMING;
        default:                         return RMS_E_NOT_READY_SERVER_STOPPED;
    }
}

/* Matches CRmsSink::WaitForReady switch in base/fs/hsm/inc/rms.h */
WASM_EXPORT uint32_t hsmrms_server_wait_needed(uint32_t hr) {
    switch (hr) {
        case RMS_E_NOT_READY_SERVER_STARTING:
        case RMS_E_NOT_READY_SERVER_STARTED:
        case RMS_E_NOT_READY_SERVER_INITIALIZING:
        case RMS_E_NOT_READY_SERVER_LOCKED:
            return 1u;
        default:
            return 0u;
    }
}

/* Error classification (base/fs/hsm/types/wsb/wsberror.mc, fsa/fsafltr.cpp) */
WASM_EXPORT uint32_t hsmrms_is_rms_hr(uint32_t hr) {
    if ((hr & 0xFFFF0000u) == RMS_HR_BASE && hr < RMS_E_LAST) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t hsmrms_classify_error(uint32_t hr) {
    if (hr == RMS_S_OK || hr == RMS_S_FALSE) {
        return HSMRMS_ERR_OK;
    }
    switch (hr) {
        /* Retryable set matches fsafltr.cpp:1676-1687 plus resource busy */
        case RMS_E_RESOURCE_BUSY:
        case RMS_E_CARTRIDGE_BUSY:
        case RMS_E_DRIVE_BUSY:
        case RMS_E_TIMEOUT:
        case RMS_E_CARTRIDGE_UNAVAILABLE:
        case RMS_E_LIBRARY_UNAVAILABLE:
        case RMS_E_DRIVE_UNAVAILABLE:
        case RMS_E_RESOURCE_UNAVAILABLE:
        case RMS_E_NTMS_NOT_CONNECTED:
            return HSMRMS_ERR_RETRYABLE;

        case RMS_E_NOT_READY_SERVER_STARTING:
        case RMS_E_NOT_READY_SERVER_STARTED:
        case RMS_E_NOT_READY_SERVER_INITIALIZING:
        case RMS_E_NOT_READY_SERVER_STOPPING:
        case RMS_E_NOT_READY_SERVER_STOPPED:
        case RMS_E_NOT_READY_SERVER_SUSPENDING:
        case RMS_E_NOT_READY_SERVER_SUSPENDED:
        case RMS_E_NOT_READY_SERVER_RESUMING:
        case RMS_E_NOT_READY_SERVER_DISABLED:
        case RMS_E_NOT_READY_SERVER_LOCKED:
            return HSMRMS_ERR_NOT_READY;

        case RMS_E_NOT_FOUND:
        case RMS_E_SCRATCH_NOT_FOUND:
        case RMS_E_SCRATCH_NOT_FOUND_FINAL:
        case RMS_E_CARTRIDGE_NOT_FOUND:
        case RMS_E_LIBRARY_NOT_FOUND:
        case RMS_E_MEDIASET_NOT_FOUND:
        case RMS_E_NTMS_OBJECT_NOT_FOUND:
            return HSMRMS_ERR_NOT_FOUND;

        case RMS_E_ACCESS_DENIED:
        case RMS_E_CANCELLED:
        case RMS_E_REQUEST_REFUSED:
        case RMS_E_WRITE_PROTECT:
        case RMS_E_CARTRIDGE_DISABLED:
        case RMS_E_MEDIA_OFFLINE:
            return HSMRMS_ERR_POLICY;

        case RMS_E_NOT_CONFIGURED_FOR_NTMS:
        case RMS_E_NTMS_NOT_REGISTERED:
        case RMS_E_DATABASE_MISMATCH:
        case RMS_E_DATABASE_VERSION_MISMATCH:
        case RMS_E_POWER_EVENT:
            return HSMRMS_ERR_CONFIG;

        case RMS_E_INVALIDARG:
        case RMS_E_NOT_SUPPORTED:
        case RMS_E_CARTRIDGE_NOT_MOUNTED:
        case RMS_E_ALREADY_EXISTS:
            return HSMRMS_ERR_ARGUMENT;

        default:
            return HSMRMS_ERR_OTHER;
    }
}

/* Matches rmscartg.cpp:2010-2075 concurrent mount eligibility */
WASM_EXPORT uint32_t hsmrms_media_allows_concurrent(uint32_t media_type) {
    switch (media_type) {
        case RmsMediaMO35:
        case RmsMediaCDR:
        case RmsMediaDVD:
        case RmsMediaOptical:
        case RmsMediaDisk:
        case RmsMediaFixed:
            return 1u;
        default:
            return 0u;
    }
}

/* Maps SCSI INQUIRY peripheral device type to RmsDevice */
WASM_EXPORT uint32_t hsmrms_media_from_inquiry(uint32_t inquiry_device_type) {
    switch (inquiry_device_type & 0x1Fu) {
        case DIRECT_ACCESS_DEVICE:           return RmsDeviceFixedDisk;
        case SEQUENTIAL_ACCESS_DEVICE:       return RmsDeviceTape;
        case WRITE_ONCE_READ_MULTIPLE_DEV:   return RmsDeviceWORM;
        case READ_ONLY_DIRECT_ACCESS_DEVICE: return RmsDeviceCDROM;
        case OPTICAL_DEVICE:                 return RmsDeviceOptical;
        case MEDIUM_CHANGER:                 return RmsDeviceChanger;
        default:                             return RmsDeviceUnknown;
    }
}

WASM_EXPORT uint32_t hsmrms_default_param(uint32_t param_id) {
    switch (param_id) {
        case HSMRMS_PARAM_BLOCK_SIZE:     return RMS_DEFAULT_BLOCK_SIZE;
        case HSMRMS_PARAM_BUFFER_SIZE:    return RMS_DEFAULT_BUFFER_SIZE;
        case HSMRMS_PARAM_FORMAT_WAIT:    return RMS_DEFAULT_FORMAT_WAIT_TIME;
        case HSMRMS_PARAM_NOTIFY_WAIT:    return RMS_DEFAULT_NOTIFICATION_WAIT_TIME;
        case HSMRMS_PARAM_ALLOCATE_WAIT:  return RMS_DEFAULT_ALLOCATE_WAIT_TIME;
        case HSMRMS_PARAM_MOUNT_WAIT:     return RMS_DEFAULT_MOUNT_WAIT_TIME;
        case HSMRMS_PARAM_REQUEST_WAIT:   return RMS_DEFAULT_REQUEST_WAIT_TIME;
        case HSMRMS_PARAM_DISMOUNT_WAIT:  return RMS_DEFAULT_DISMOUNT_WAIT_TIME;
        case HSMRMS_PARAM_AFTER_DISMOUNT: return RMS_DEFAULT_AFTER_DISMOUNT_WAIT_TIME;
        case HSMRMS_PARAM_SHORT_WAIT:     return RMS_DEFAULT_SHORT_WAIT_TIME;
        case HSMRMS_PARAM_COPY_TOLERANCE: return RMS_DEFAULT_MEDIA_COPY_TOLERANCE;
        default:                          return 0u;
    }
}

/* Media set helpers (CRmsMediaSet) */
WASM_EXPORT uint32_t hsmrms_mediaset_create(
    uint32_t set_type,
    uint32_t media_supported,
    uint32_t max_cartridges,
    uint32_t copy_supported
) {
    uint32_t i;
    if (set_type < RmsMediaSetUnknown || set_type >= RmsMediaSetLAST) {
        return HSMRMS_INVALID_INDEX;
    }
    if ((media_supported & ~RmsMediaAllMask) != 0u || max_cartridges == 0u) {
        return HSMRMS_INVALID_INDEX;
    }
    for (i = 0u; i < HSMRMS_MAX_MEDIASETS; i++) {
        if (!g_mediasets[i].in_use) {
            g_mediasets[i].in_use = 1u;
            g_mediasets[i].set_type = set_type;
            g_mediasets[i].media_supported = media_supported;
            g_mediasets[i].max_cartridges = max_cartridges;
            g_mediasets[i].occupancy = 0u;
            g_mediasets[i].copy_supported = copy_supported ? 1u : 0u;
            g_mediaset_count++;
            return i;
        }
    }
    return HSMRMS_INVALID_INDEX;
}

WASM_EXPORT uint32_t hsmrms_mediaset_get_occupancy(uint32_t set_idx) {
    if (set_idx >= HSMRMS_MAX_MEDIASETS || !g_mediasets[set_idx].in_use) {
        return HSMRMS_INVALID_INDEX;
    }
    return g_mediasets[set_idx].occupancy;
}

WASM_EXPORT uint32_t hsmrms_mediaset_can_allocate(uint32_t set_idx, uint32_t media_type) {
    if (set_idx >= HSMRMS_MAX_MEDIASETS || !g_mediasets[set_idx].in_use) {
        return 0u;
    }
    if (g_mediasets[set_idx].occupancy >= g_mediasets[set_idx].max_cartridges) {
        return 0u;
    }
    if ((g_mediasets[set_idx].media_supported & media_type) == 0u) {
        return 0u;
    }
    return 1u;
}

/* Cartridge state machine (CRmsCartridge) */
WASM_EXPORT uint32_t hsmrms_cart_create(
    uint32_t set_idx,
    uint32_t media_type,
    uint32_t status,
    uint32_t managed_by,
    uint32_t home_element,
    uint32_t block_size
) {
    uint32_t i;
    uint32_t bs = block_size ? block_size : RMS_DEFAULT_BLOCK_SIZE;

    if (set_idx >= HSMRMS_MAX_MEDIASETS || !g_mediasets[set_idx].in_use) {
        return HSMRMS_INVALID_INDEX;
    }
    if (!hsmrms_mediaset_can_allocate(set_idx, media_type)) {
        return HSMRMS_INVALID_INDEX;
    }
    if (status > RmsStatusCleaning) {
        return HSMRMS_INVALID_INDEX;
    }
    if (managed_by < RmsMediaManagerUnknown || managed_by >= RmsMediaManagerLAST) {
        return HSMRMS_INVALID_INDEX;
    }
    if (home_element > RmsElementIEPort) {
        return HSMRMS_INVALID_INDEX;
    }
    /* rms.h: BlockSize must be mod 512 */
    if ((bs & 511u) != 0u) {
        return HSMRMS_INVALID_INDEX;
    }

    for (i = 0u; i < HSMRMS_MAX_CARTRIDGES; i++) {
        if (!g_carts[i].in_use) {
            g_carts[i].in_use = 1u;
            g_carts[i].mediaset_idx = set_idx;
            g_carts[i].media_type = media_type;
            g_carts[i].status = status;
            g_carts[i].object_state = RmsStateEnabled;
            g_carts[i].managed_by = managed_by;
            g_carts[i].block_size = bs;
            g_carts[i].home_element = home_element;
            g_carts[i].cur_element = home_element;
            g_carts[i].is_mounted = 0u;
            g_carts[i].is_serialized = 0u;
            g_carts[i].refcount = 0u;
            g_carts[i].owner_thread = 0u;
            g_carts[i].mount_count = 0u;
            g_carts[i].dismount_count = 0u;
            g_mediasets[set_idx].occupancy++;
            g_cart_count++;
            return i;
        }
    }
    return HSMRMS_INVALID_INDEX;
}

WASM_EXPORT uint32_t hsmrms_cart_set_status(uint32_t cart_idx, uint32_t new_status) {
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return RMS_E_CARTRIDGE_NOT_FOUND;
    }
    if (new_status > RmsStatusCleaning) {
        return RMS_E_INVALIDARG;
    }
    g_carts[cart_idx].status = new_status;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_cart_set_enabled(uint32_t cart_idx, uint32_t enabled) {
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return RMS_E_CARTRIDGE_NOT_FOUND;
    }
    g_carts[cart_idx].object_state = enabled ? RmsStateEnabled : RmsStateDisabled;
    return RMS_S_OK;
}

/* Follows CRmsCartridge::Mount rules in base/fs/hsm/rms/server/rmscartg.cpp */
WASM_EXPORT uint32_t hsmrms_cart_mount(uint32_t cart_idx, uint32_t dw_options, uint32_t thread_id) {
    uint32_t ready_hr = hsmrms_server_is_ready();
    hsmrms_cart_t *c;
    uint32_t serialize;

    if (ready_hr != RMS_S_OK) {
        g_mounts_failed++;
        return ready_hr;
    }
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        g_mounts_failed++;
        return RMS_E_CARTRIDGE_NOT_FOUND;
    }

    c = &g_carts[cart_idx];
    if (c->object_state == RmsStateDisabled) {
        g_mounts_failed++;
        return RMS_E_CARTRIDGE_DISABLED;
    }
    if (c->cur_element == RmsElementOffSite) {
        g_mounts_failed++;
        return RMS_E_MEDIA_OFFLINE;
    }
    if (c->media_type == RmsMediaWORM) {
        g_mounts_failed++;
        return RMS_E_NOTIMPL;
    }

    serialize = (dw_options & RMS_SERIALIZE_MOUNT) ? 1u : 0u;

    if (c->is_mounted) {
        if (!hsmrms_media_allows_concurrent(c->media_type)) {
            /* Tape media does not allow concurrent native mounts */
            if (c->managed_by != RmsMediaManagerNTMS) {
                g_mounts_busy++;
                g_mounts_failed++;
                return RMS_E_CARTRIDGE_BUSY;
            }
            if (dw_options & RMS_MOUNT_NO_BLOCK) {
                g_mounts_busy++;
                g_mounts_failed++;
                return RMS_E_CARTRIDGE_BUSY;
            }
        } else if (c->is_serialized && serialize) {
            if (c->managed_by != RmsMediaManagerNTMS || (dw_options & RMS_MOUNT_NO_BLOCK)) {
                g_mounts_busy++;
                g_mounts_failed++;
                return RMS_E_CARTRIDGE_BUSY;
            }
        }
        c->refcount++;
        c->mount_count++;
        g_mounts_ok++;
        return RMS_S_OK;
    }

    c->is_mounted = 1u;
    c->is_serialized = serialize;
    c->cur_element = RmsElementDrive;
    c->refcount = 1u;
    c->owner_thread = thread_id;
    c->mount_count++;
    g_mounts_ok++;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_cart_dismount(uint32_t cart_idx, uint32_t dw_options) {
    hsmrms_cart_t *c;
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return RMS_E_CARTRIDGE_NOT_FOUND;
    }
    c = &g_carts[cart_idx];
    if (!c->is_mounted) {
        return RMS_E_CARTRIDGE_NOT_MOUNTED;
    }

    if ((dw_options & RMS_DISMOUNT_DEFERRED_ONLY) && !(dw_options & RMS_DISMOUNT_IMMEDIATE)) {
        if (c->refcount > 1u) {
            c->refcount--;
        }
        g_dismounts_defer++;
        return RMS_S_OK;
    }

    if (dw_options & RMS_DISMOUNT_IMMEDIATE) {
        c->refcount = 0u;
    } else if (c->refcount > 0u) {
        c->refcount--;
    }

    if (c->refcount == 0u) {
        c->is_mounted = 0u;
        c->is_serialized = 0u;
        c->owner_thread = 0u;
        c->cur_element = c->home_element;
    }
    c->dismount_count++;
    g_dismounts_ok++;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_cart_home(uint32_t cart_idx) {
    hsmrms_cart_t *c;
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return RMS_E_CARTRIDGE_NOT_FOUND;
    }
    c = &g_carts[cart_idx];
    if (c->is_mounted) {
        return RMS_E_CARTRIDGE_BUSY;
    }
    c->cur_element = c->home_element;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_cart_get_state(uint32_t cart_idx, uint32_t field) {
    hsmrms_cart_t *c;
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return HSMRMS_INVALID_INDEX;
    }
    c = &g_carts[cart_idx];
    switch (field) {
        case HSMRMS_CF_STATUS:         return c->status;
        case HSMRMS_CF_MEDIA_TYPE:     return c->media_type;
        case HSMRMS_CF_MANAGED_BY:     return c->managed_by;
        case HSMRMS_CF_IS_MOUNTED:     return c->is_mounted;
        case HSMRMS_CF_IS_SERIALIZED:  return c->is_serialized;
        case HSMRMS_CF_REFCOUNT:       return c->refcount;
        case HSMRMS_CF_MOUNT_COUNT:    return c->mount_count;
        case HSMRMS_CF_DISMOUNT_COUNT: return c->dismount_count;
        case HSMRMS_CF_HOME_ELEMENT:   return c->home_element;
        case HSMRMS_CF_CUR_ELEMENT:    return c->cur_element;
        case HSMRMS_CF_MEDIASET_IDX:   return c->mediaset_idx;
        case HSMRMS_CF_BLOCK_SIZE:     return c->block_size;
        case HSMRMS_CF_OWNER_THREAD:   return c->owner_thread;
        case HSMRMS_CF_OBJECT_STATE:   return c->object_state;
        default:                       return HSMRMS_INVALID_INDEX;
    }
}

/* Request tracking (CRmsRequest) */
WASM_EXPORT uint32_t hsmrms_req_submit(
    uint32_t cart_idx,
    uint32_t op_code,
    uint32_t options,
    uint32_t start_tick
) {
    uint32_t i;
    if (cart_idx >= HSMRMS_MAX_CARTRIDGES || !g_carts[cart_idx].in_use) {
        return HSMRMS_INVALID_INDEX;
    }
    if (op_code == HSMRMS_OP_NONE || op_code > HSMRMS_OP_DEALLOCATE) {
        return HSMRMS_INVALID_INDEX;
    }
    for (i = 0u; i < HSMRMS_MAX_REQUESTS; i++) {
        if (!g_reqs[i].in_use || g_reqs[i].is_done) {
            g_reqs[i].in_use = 1u;
            g_reqs[i].request_no = g_next_request_no++;
            g_reqs[i].cart_idx = cart_idx;
            g_reqs[i].op_code = op_code;
            g_reqs[i].options = options;
            g_reqs[i].is_done = 0u;
            g_reqs[i].percent_complete = 0u;
            g_reqs[i].start_tick = start_tick;
            g_reqs[i].stop_tick = 0u;
            g_reqs[i].result_hr = RMS_S_OK;
            g_req_submitted++;
            return i;
        }
    }
    return HSMRMS_INVALID_INDEX;
}

WASM_EXPORT uint32_t hsmrms_req_update_progress(uint32_t req_idx, uint32_t percent) {
    if (req_idx >= HSMRMS_MAX_REQUESTS || !g_reqs[req_idx].in_use) {
        return RMS_E_NOT_FOUND;
    }
    if (percent > 100u) {
        return RMS_E_INVALIDARG;
    }
    g_reqs[req_idx].percent_complete = percent;
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_req_complete(uint32_t req_idx, uint32_t result_hr, uint32_t stop_tick) {
    if (req_idx >= HSMRMS_MAX_REQUESTS || !g_reqs[req_idx].in_use) {
        return RMS_E_NOT_FOUND;
    }
    if (!g_reqs[req_idx].is_done) {
        g_reqs[req_idx].is_done = 1u;
        g_reqs[req_idx].percent_complete = 100u;
        g_reqs[req_idx].stop_tick = stop_tick;
        g_reqs[req_idx].result_hr = result_hr;
        g_req_done++;
        if (result_hr != RMS_S_OK && result_hr != RMS_S_FALSE) {
            g_req_failed++;
        }
    }
    return RMS_S_OK;
}

WASM_EXPORT uint32_t hsmrms_req_get_field(uint32_t req_idx, uint32_t field) {
    hsmrms_req_t *r;
    if (req_idx >= HSMRMS_MAX_REQUESTS || !g_reqs[req_idx].in_use) {
        return HSMRMS_INVALID_INDEX;
    }
    r = &g_reqs[req_idx];
    switch (field) {
        case HSMRMS_RF_REQUEST_NO: return r->request_no;
        case HSMRMS_RF_CART_IDX:   return r->cart_idx;
        case HSMRMS_RF_OP_CODE:    return r->op_code;
        case HSMRMS_RF_OPTIONS:    return r->options;
        case HSMRMS_RF_IS_DONE:    return r->is_done;
        case HSMRMS_RF_PERCENT:    return r->percent_complete;
        case HSMRMS_RF_START_TICK: return r->start_tick;
        case HSMRMS_RF_STOP_TICK:  return r->stop_tick;
        case HSMRMS_RF_RESULT_HR:  return r->result_hr;
        default:                   return HSMRMS_INVALID_INDEX;
    }
}

WASM_EXPORT uint32_t hsmrms_req_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < HSMRMS_MAX_REQUESTS; i++) {
        if (g_reqs[i].in_use && !g_reqs[i].is_done) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t hsmrms_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case HSMRMS_STAT_MOUNTS_OK:       return g_mounts_ok;
        case HSMRMS_STAT_MOUNTS_FAILED:   return g_mounts_failed;
        case HSMRMS_STAT_MOUNTS_BUSY:     return g_mounts_busy;
        case HSMRMS_STAT_DISMOUNTS_OK:    return g_dismounts_ok;
        case HSMRMS_STAT_DISMOUNTS_DEFER: return g_dismounts_defer;
        case HSMRMS_STAT_REQ_SUBMITTED:   return g_req_submitted;
        case HSMRMS_STAT_REQ_DONE:        return g_req_done;
        case HSMRMS_STAT_REQ_FAILED:      return g_req_failed;
        case HSMRMS_STAT_MEDIASET_COUNT:  return g_mediaset_count;
        case HSMRMS_STAT_CARTRIDGE_COUNT: return g_cart_count;
        case HSMRMS_STAT_ACTIVE_REQUESTS: return hsmrms_req_active_count();
        default:                          return 0u;
    }
}
