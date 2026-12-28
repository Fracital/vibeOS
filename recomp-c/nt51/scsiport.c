/*
 * NT 5.1 (Windows XP SP1) SCSI Port Driver (scsiport.sys)
 * core SRB validation, queue tag allocator, sense-data parser, status mapping,
 * and SCSI_ADDRESS / INQUIRY helpers ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/ddk/inc/srb.h:
 *       SRB_FUNCTION_* (0x00..0x20), SRB_STATUS_* (0x00..0x30),
 *       SRB_STATUS_QUEUE_FROZEN (0x40), SRB_STATUS_AUTOSENSE_VALID (0x80),
 *       SRB_STATUS(Status) mask macro, SRB_FLAGS_*
 *   - public/ddk/inc/scsi.h:
 *       SENSE_DATA (18-byte fixed format, ErrorCode 0x70/0x71),
 *       SCSI_SENSE_* (0x00..0x0F), SCSI_ILLEGAL_LENGTH/EOM/FILE_MARK,
 *       SCSI_ADSENSE_*, INQUIRYDATA, INQUIRYDATABUFFERSIZE (36),
 *       DIRECT_ACCESS_DEVICE..COMMUNICATION_DEVICE, DEVICE_QUALIFIER_*
 *   - public/ddk/inc/ntddscsi.h:
 *       SCSI_ADDRESS (PortNumber, PathId, TargetId, Lun)
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS, STATUS_PENDING, STATUS_DEVICE_BUSY,
 *       STATUS_NO_SUCH_DEVICE, STATUS_INVALID_DEVICE_REQUEST,
 *       STATUS_NO_MEDIA_IN_DEVICE, STATUS_UNRECOGNIZED_MEDIA,
 *       STATUS_NONEXISTENT_SECTOR, STATUS_DATA_OVERRUN, STATUS_CRC_ERROR,
 *       STATUS_DEVICE_DATA_ERROR, STATUS_DEVICE_NOT_CONNECTED,
 *       STATUS_DEVICE_POWER_FAILURE, STATUS_MEDIA_WRITE_PROTECTED,
 *       STATUS_DEVICE_NOT_READY, STATUS_IO_TIMEOUT, STATUS_NOT_SUPPORTED,
 *       STATUS_DEVICE_DOES_NOT_EXIST, STATUS_IO_DEVICE_ERROR,
 *       STATUS_REQUEST_ABORTED, STATUS_MEDIA_CHANGED, STATUS_UNSUCCESSFUL
 *   - drivers/storage/scsiport/internal.c:
 *       SRB dispatch categories (lines 356..596) and queue routing
 *   - drivers/storage/scsiport/utils.c:
 *       SpAllocateTagBitMap, SpAllocateQueueTag, SpReleaseQueueTag
 *       (lines 1737..1868; tag 0 reserved, default MaxQueueTag = 254)
 *   - drivers/storage/scsiport/dispatch.c:
 *       ScsiPortInitializeDispatchTables, ScsiPortGlobalDispatch
 *   - drivers/storage/classpnp/class.c:
 *       ClassInterpretSenseInfo (lines 2990..3680)
 *
 * Zero imports, static buffers only, no stubs, plain ASCII only.
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_PENDING                0x00000103U
#define STATUS_DEVICE_BUSY            0x80000011U
#define STATUS_MEDIA_CHANGED          0x8000001CU
#define STATUS_UNSUCCESSFUL           0xC0000001U
#define STATUS_NO_SUCH_DEVICE         0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010U
#define STATUS_NO_MEDIA_IN_DEVICE     0xC0000013U
#define STATUS_UNRECOGNIZED_MEDIA     0xC0000014U
#define STATUS_NONEXISTENT_SECTOR     0xC0000015U
#define STATUS_DATA_OVERRUN           0xC000003CU
#define STATUS_CRC_ERROR              0xC000003FU
#define STATUS_DEVICE_DATA_ERROR      0xC000009CU
#define STATUS_DEVICE_NOT_CONNECTED   0xC000009DU
#define STATUS_DEVICE_POWER_FAILURE   0xC000009EU
#define STATUS_MEDIA_WRITE_PROTECTED  0xC00000A2U
#define STATUS_DEVICE_NOT_READY       0xC00000A3U
#define STATUS_IO_TIMEOUT             0xC00000B5U
#define STATUS_NOT_SUPPORTED          0xC00000BBU
#define STATUS_DEVICE_DOES_NOT_EXIST  0xC00000C0U
#define STATUS_IO_DEVICE_ERROR        0xC0000185U
#define STATUS_REQUEST_ABORTED        0xC0000240U

/* ---- SRB function codes (public/ddk/inc/srb.h:517-537) ---- */

#define SRB_FUNCTION_EXECUTE_SCSI       0x00U
#define SRB_FUNCTION_CLAIM_DEVICE       0x01U
#define SRB_FUNCTION_IO_CONTROL         0x02U
#define SRB_FUNCTION_RECEIVE_EVENT      0x03U
#define SRB_FUNCTION_RELEASE_QUEUE      0x04U
#define SRB_FUNCTION_ATTACH_DEVICE      0x05U
#define SRB_FUNCTION_RELEASE_DEVICE     0x06U
#define SRB_FUNCTION_SHUTDOWN           0x07U
#define SRB_FUNCTION_FLUSH              0x08U
#define SRB_FUNCTION_ABORT_COMMAND      0x10U
#define SRB_FUNCTION_RELEASE_RECOVERY   0x11U
#define SRB_FUNCTION_RESET_BUS          0x12U
#define SRB_FUNCTION_RESET_DEVICE       0x13U
#define SRB_FUNCTION_TERMINATE_IO       0x14U
#define SRB_FUNCTION_FLUSH_QUEUE        0x15U
#define SRB_FUNCTION_REMOVE_DEVICE      0x16U
#define SRB_FUNCTION_WMI                0x17U
#define SRB_FUNCTION_LOCK_QUEUE         0x18U
#define SRB_FUNCTION_UNLOCK_QUEUE       0x19U
#define SRB_FUNCTION_RESET_LOGICAL_UNIT 0x20U

/* ---- SRB status codes & masks (public/ddk/inc/srb.h:542-591) ---- */

#define SRB_STATUS_PENDING                0x00U
#define SRB_STATUS_SUCCESS                0x01U
#define SRB_STATUS_ABORTED                0x02U
#define SRB_STATUS_ABORT_FAILED           0x03U
#define SRB_STATUS_ERROR                  0x04U
#define SRB_STATUS_BUSY                   0x05U
#define SRB_STATUS_INVALID_REQUEST        0x06U
#define SRB_STATUS_INVALID_PATH_ID        0x07U
#define SRB_STATUS_NO_DEVICE              0x08U
#define SRB_STATUS_TIMEOUT                0x09U
#define SRB_STATUS_SELECTION_TIMEOUT      0x0AU
#define SRB_STATUS_COMMAND_TIMEOUT        0x0BU
#define SRB_STATUS_MESSAGE_REJECTED       0x0DU
#define SRB_STATUS_BUS_RESET              0x0EU
#define SRB_STATUS_PARITY_ERROR           0x0FU
#define SRB_STATUS_REQUEST_SENSE_FAILED   0x10U
#define SRB_STATUS_NO_HBA                 0x11U
#define SRB_STATUS_DATA_OVERRUN           0x12U
#define SRB_STATUS_UNEXPECTED_BUS_FREE    0x13U
#define SRB_STATUS_PHASE_SEQUENCE_FAILURE 0x14U
#define SRB_STATUS_BAD_SRB_BLOCK_LENGTH   0x15U
#define SRB_STATUS_REQUEST_FLUSHED        0x16U
#define SRB_STATUS_INVALID_LUN            0x20U
#define SRB_STATUS_INVALID_TARGET_ID      0x21U
#define SRB_STATUS_BAD_FUNCTION           0x22U
#define SRB_STATUS_ERROR_RECOVERY         0x23U
#define SRB_STATUS_NOT_POWERED            0x24U
#define SRB_STATUS_INTERNAL_ERROR         0x30U

#define SRB_STATUS_QUEUE_FROZEN           0x40U
#define SRB_STATUS_AUTOSENSE_VALID        0x80U
#define SRB_STATUS_MASK                   (SRB_STATUS_AUTOSENSE_VALID | SRB_STATUS_QUEUE_FROZEN)

/* ---- SRB flags (public/ddk/inc/srb.h:596-625) ---- */

#define SRB_FLAGS_QUEUE_ACTION_ENABLE    0x00000002U
#define SRB_FLAGS_DISABLE_DISCONNECT     0x00000004U
#define SRB_FLAGS_DISABLE_SYNCH_TRANSFER 0x00000008U
#define SRB_FLAGS_BYPASS_FROZEN_QUEUE    0x00000010U
#define SRB_FLAGS_DISABLE_AUTOSENSE      0x00000020U
#define SRB_FLAGS_DATA_IN                0x00000040U
#define SRB_FLAGS_DATA_OUT               0x00000080U
#define SRB_FLAGS_NO_DATA_TRANSFER       0x00000000U
#define SRB_FLAGS_UNSPECIFIED_DIRECTION  (SRB_FLAGS_DATA_IN | SRB_FLAGS_DATA_OUT)
#define SRB_FLAGS_NO_QUEUE_FREEZE        0x00000100U
#define SRB_FLAGS_ADAPTER_CACHE_ENABLE   0x00000200U
#define SRB_FLAGS_BYPASS_LOCKED_QUEUE    0x00080000U

/* ---- Sense Data constants (public/ddk/inc/scsi.h:1920-2005) ---- */

#define SENSE_BUFFER_SIZE        18U
#define MAX_SENSE_BUFFER_SIZE    255U
#define SENSE_ERROR_CURRENT      0x70U
#define SENSE_ERROR_DEFERRED     0x71U

#define SCSI_SENSE_NO_SENSE        0x00U
#define SCSI_SENSE_RECOVERED_ERROR 0x01U
#define SCSI_SENSE_NOT_READY       0x02U
#define SCSI_SENSE_MEDIUM_ERROR    0x03U
#define SCSI_SENSE_HARDWARE_ERROR  0x04U
#define SCSI_SENSE_ILLEGAL_REQUEST 0x05U
#define SCSI_SENSE_UNIT_ATTENTION  0x06U
#define SCSI_SENSE_DATA_PROTECT    0x07U
#define SCSI_SENSE_BLANK_CHECK     0x08U
#define SCSI_SENSE_UNIQUE          0x09U
#define SCSI_SENSE_COPY_ABORTED    0x0AU
#define SCSI_SENSE_ABORTED_COMMAND 0x0BU
#define SCSI_SENSE_EQUAL           0x0CU
#define SCSI_SENSE_VOL_OVERFLOW    0x0DU
#define SCSI_SENSE_MISCOMPARE      0x0EU
#define SCSI_SENSE_RESERVED        0x0FU

#define SCSI_ILLEGAL_LENGTH 0x20U
#define SCSI_EOM            0x40U
#define SCSI_FILE_MARK      0x80U

#define SCSI_ADSENSE_NO_SENSE         0x00U
#define SCSI_ADSENSE_NO_SEEK_COMPLETE 0x02U
#define SCSI_ADSENSE_LUN_NOT_READY    0x04U
#define SCSI_ADSENSE_ILLEGAL_COMMAND  0x20U
#define SCSI_ADSENSE_ILLEGAL_BLOCK    0x21U
#define SCSI_ADSENSE_INVALID_CDB      0x24U
#define SCSI_ADSENSE_INVALID_LUN      0x25U
#define SCSI_ADSENSE_WRITE_PROTECT    0x27U
#define SCSI_ADSENSE_MEDIUM_CHANGED   0x28U
#define SCSI_ADSENSE_BUS_RESET        0x29U
#define SCSI_ADSENSE_INVALID_MEDIA    0x30U
#define SCSI_ADSENSE_NO_MEDIA_IN_DEV  0x3AU

/* ---- INQUIRY device types (public/ddk/inc/scsi.h:1720-1736) ---- */

#define DIRECT_ACCESS_DEVICE            0x00U
#define SEQUENTIAL_ACCESS_DEVICE        0x01U
#define PRINTER_DEVICE                  0x02U
#define PROCESSOR_DEVICE                0x03U
#define WRITE_ONCE_READ_MULTIPLE_DEVICE 0x04U
#define READ_ONLY_DIRECT_ACCESS_DEVICE  0x05U
#define SCANNER_DEVICE                  0x06U
#define OPTICAL_DEVICE                  0x07U
#define MEDIUM_CHANGER                  0x08U
#define COMMUNICATION_DEVICE            0x09U
#define LOGICAL_UNIT_NOT_PRESENT_DEVICE 0x7FU

#define DEVICE_QUALIFIER_ACTIVE        0x00U
#define DEVICE_QUALIFIER_NOT_ACTIVE    0x01U
#define DEVICE_QUALIFIER_NOT_SUPPORTED 0x03U

/* ---- Static state (avoids wasm32 64 KiB stack limit and imports) ---- */

/* Fixed-format sense buffer scratch area (up to MAX_SENSE_BUFFER_SIZE bytes). */
static uint8_t g_sense_buf[MAX_SENSE_BUFFER_SIZE];

/*
 * 256-bit TCQ queue tag bitmap matching SpAllocateTagBitMap in
 * drivers/storage/scsiport/utils.c:1737-1868.
 * Bit 0 is reserved (tag 0 is invalid in NT 5.1 scsiport).
 * Default max_tag is 254 (matching utils.c:1759).
 */
static uint32_t g_tag_bitmap[8];
static uint32_t g_tag_hint = 1U;
static uint32_t g_tag_max = 254U;
static uint32_t g_tag_initialized = 0U;

static void tag_ensure_init(void) {
    if (!g_tag_initialized) {
        uint32_t i;
        for (i = 0; i < 8U; i++) {
            g_tag_bitmap[i] = 0U;
        }
        /* Reserve queue tag 0 (utils.c:1798). */
        g_tag_bitmap[0] = 1U;
        g_tag_hint = 1U;
        g_tag_max = 254U;
        g_tag_initialized = 1U;
    }
}

/* =========================================================================
 * 1. SRB function code & flag classifiers
 * ========================================================================= */

WASM_EXPORT
uint32_t scsiport_srb_is_valid_function(uint32_t func) {
    switch (func & 0xFFU) {
        case SRB_FUNCTION_EXECUTE_SCSI:
        case SRB_FUNCTION_CLAIM_DEVICE:
        case SRB_FUNCTION_IO_CONTROL:
        case SRB_FUNCTION_RECEIVE_EVENT:
        case SRB_FUNCTION_RELEASE_QUEUE:
        case SRB_FUNCTION_ATTACH_DEVICE:
        case SRB_FUNCTION_RELEASE_DEVICE:
        case SRB_FUNCTION_SHUTDOWN:
        case SRB_FUNCTION_FLUSH:
        case SRB_FUNCTION_ABORT_COMMAND:
        case SRB_FUNCTION_RELEASE_RECOVERY:
        case SRB_FUNCTION_RESET_BUS:
        case SRB_FUNCTION_RESET_DEVICE:
        case SRB_FUNCTION_TERMINATE_IO:
        case SRB_FUNCTION_FLUSH_QUEUE:
        case SRB_FUNCTION_REMOVE_DEVICE:
        case SRB_FUNCTION_WMI:
        case SRB_FUNCTION_LOCK_QUEUE:
        case SRB_FUNCTION_UNLOCK_QUEUE:
        case SRB_FUNCTION_RESET_LOGICAL_UNIT:
            return 1U;
        default:
            return 0U;
    }
}

WASM_EXPORT
uint32_t scsiport_srb_is_execute(uint32_t func) {
    return ((func & 0xFFU) == SRB_FUNCTION_EXECUTE_SCSI) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_ioctl(uint32_t func) {
    return ((func & 0xFFU) == SRB_FUNCTION_IO_CONTROL) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_queue_control(uint32_t func) {
    uint32_t f = func & 0xFFU;
    if (f == SRB_FUNCTION_RELEASE_QUEUE ||
        f == SRB_FUNCTION_FLUSH_QUEUE ||
        f == SRB_FUNCTION_LOCK_QUEUE ||
        f == SRB_FUNCTION_UNLOCK_QUEUE) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_reset(uint32_t func) {
    uint32_t f = func & 0xFFU;
    if (f == SRB_FUNCTION_RESET_BUS ||
        f == SRB_FUNCTION_RESET_DEVICE ||
        f == SRB_FUNCTION_RESET_LOGICAL_UNIT) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_abort(uint32_t func) {
    uint32_t f = func & 0xFFU;
    return (f == SRB_FUNCTION_ABORT_COMMAND || f == SRB_FUNCTION_TERMINATE_IO) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_power_or_cache(uint32_t func) {
    uint32_t f = func & 0xFFU;
    return (f == SRB_FUNCTION_FLUSH || f == SRB_FUNCTION_SHUTDOWN) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_is_device_lifecycle(uint32_t func) {
    uint32_t f = func & 0xFFU;
    if (f == SRB_FUNCTION_CLAIM_DEVICE ||
        f == SRB_FUNCTION_ATTACH_DEVICE ||
        f == SRB_FUNCTION_RELEASE_DEVICE ||
        f == SRB_FUNCTION_REMOVE_DEVICE) {
        return 1U;
    }
    return 0U;
}

/* Matches drivers/storage/scsiport/internal.c:406-410 queue dispatch set. */
WASM_EXPORT
uint32_t scsiport_srb_requires_lun_queue(uint32_t func) {
    uint32_t f = func & 0xFFU;
    if (f == SRB_FUNCTION_LOCK_QUEUE ||
        f == SRB_FUNCTION_UNLOCK_QUEUE ||
        f == SRB_FUNCTION_IO_CONTROL ||
        f == SRB_FUNCTION_EXECUTE_SCSI ||
        f == SRB_FUNCTION_WMI) {
        return 1U;
    }
    return 0U;
}

/*
 * Returns normalized data direction:
 *   0 = SRB_FLAGS_NO_DATA_TRANSFER
 *   1 = SRB_FLAGS_DATA_IN
 *   2 = SRB_FLAGS_DATA_OUT
 *   3 = SRB_FLAGS_UNSPECIFIED_DIRECTION (both DATA_IN and DATA_OUT set)
 */
WASM_EXPORT
uint32_t scsiport_srb_data_direction(uint32_t srb_flags) {
    uint32_t dir = srb_flags & SRB_FLAGS_UNSPECIFIED_DIRECTION;
    if (dir == SRB_FLAGS_DATA_IN) {
        return 1U;
    }
    if (dir == SRB_FLAGS_DATA_OUT) {
        return 2U;
    }
    if (dir == SRB_FLAGS_UNSPECIFIED_DIRECTION) {
        return 3U;
    }
    return 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_flags_has_queue_action(uint32_t srb_flags) {
    return (srb_flags & SRB_FLAGS_QUEUE_ACTION_ENABLE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_flags_disable_sync(uint32_t srb_flags) {
    return (srb_flags & SRB_FLAGS_DISABLE_SYNCH_TRANSFER) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_flags_bypass_frozen(uint32_t srb_flags) {
    return (srb_flags & SRB_FLAGS_BYPASS_FROZEN_QUEUE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_flags_bypass_locked(uint32_t srb_flags) {
    return (srb_flags & SRB_FLAGS_BYPASS_LOCKED_QUEUE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_flags_no_queue_freeze(uint32_t srb_flags) {
    return (srb_flags & SRB_FLAGS_NO_QUEUE_FREEZE) ? 1U : 0U;
}

/* Returns a compact classifier mask combining key SRB flag bits. */
WASM_EXPORT
uint32_t scsiport_srb_flags_classify(uint32_t srb_flags) {
    uint32_t mask = 0U;
    if (srb_flags & SRB_FLAGS_DATA_IN) {
        mask |= 0x01U;
    }
    if (srb_flags & SRB_FLAGS_DATA_OUT) {
        mask |= 0x02U;
    }
    if (srb_flags & SRB_FLAGS_QUEUE_ACTION_ENABLE) {
        mask |= 0x04U;
    }
    if (srb_flags & SRB_FLAGS_DISABLE_SYNCH_TRANSFER) {
        mask |= 0x08U;
    }
    if (srb_flags & SRB_FLAGS_BYPASS_FROZEN_QUEUE) {
        mask |= 0x10U;
    }
    if (srb_flags & SRB_FLAGS_BYPASS_LOCKED_QUEUE) {
        mask |= 0x20U;
    }
    if (srb_flags & SRB_FLAGS_NO_QUEUE_FREEZE) {
        mask |= 0x40U;
    }
    if (srb_flags & SRB_FLAGS_DISABLE_DISCONNECT) {
        mask |= 0x80U;
    }
    if (srb_flags & SRB_FLAGS_DISABLE_AUTOSENSE) {
        mask |= 0x100U;
    }
    if (srb_flags & SRB_FLAGS_ADAPTER_CACHE_ENABLE) {
        mask |= 0x200U;
    }
    return mask;
}

/* =========================================================================
 * 2. SRB_STATUS_* <-> NTSTATUS mapping helpers
 * ========================================================================= */

WASM_EXPORT
uint32_t scsiport_srb_status_strip(uint32_t srb_status) {
    return (srb_status & 0xFFU) & ~SRB_STATUS_MASK;
}

WASM_EXPORT
uint32_t scsiport_srb_status_is_frozen(uint32_t srb_status) {
    return (srb_status & SRB_STATUS_QUEUE_FROZEN) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_status_has_autosense(uint32_t srb_status) {
    return (srb_status & SRB_STATUS_AUTOSENSE_VALID) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_srb_status_is_success(uint32_t srb_status) {
    return (scsiport_srb_status_strip(srb_status) == SRB_STATUS_SUCCESS) ? 1U : 0U;
}

/*
 * Maps SRB_STATUS_* (after stripping QUEUE_FROZEN / AUTOSENSE_VALID) to
 * NTSTATUS following NT 5.1 scsiport/internal.c and classpnp semantics.
 */
WASM_EXPORT
uint32_t scsiport_srb_status_to_ntstatus(uint32_t srb_status) {
    switch (scsiport_srb_status_strip(srb_status)) {
        case SRB_STATUS_PENDING:
            return STATUS_PENDING;
        case SRB_STATUS_SUCCESS:
            return STATUS_SUCCESS;
        case SRB_STATUS_ABORTED:
            return STATUS_REQUEST_ABORTED;
        case SRB_STATUS_ABORT_FAILED:
            return STATUS_UNSUCCESSFUL;
        case SRB_STATUS_ERROR:
            return STATUS_IO_DEVICE_ERROR;
        case SRB_STATUS_BUSY:
            return STATUS_DEVICE_BUSY;
        case SRB_STATUS_INVALID_REQUEST:
        case SRB_STATUS_BAD_FUNCTION:
        case SRB_STATUS_BAD_SRB_BLOCK_LENGTH:
            return STATUS_INVALID_DEVICE_REQUEST;
        case SRB_STATUS_INVALID_PATH_ID:
        case SRB_STATUS_INVALID_TARGET_ID:
        case SRB_STATUS_INVALID_LUN:
        case SRB_STATUS_NO_DEVICE:
            return STATUS_NO_SUCH_DEVICE;
        case SRB_STATUS_NO_HBA:
            return STATUS_DEVICE_DOES_NOT_EXIST;
        case SRB_STATUS_SELECTION_TIMEOUT:
            return STATUS_DEVICE_NOT_CONNECTED;
        case SRB_STATUS_TIMEOUT:
        case SRB_STATUS_COMMAND_TIMEOUT:
            return STATUS_IO_TIMEOUT;
        case SRB_STATUS_DATA_OVERRUN:
            return STATUS_DATA_OVERRUN;
        case SRB_STATUS_PARITY_ERROR:
            return STATUS_CRC_ERROR;
        case SRB_STATUS_BUS_RESET:
        case SRB_STATUS_UNEXPECTED_BUS_FREE:
        case SRB_STATUS_PHASE_SEQUENCE_FAILURE:
        case SRB_STATUS_MESSAGE_REJECTED:
        case SRB_STATUS_REQUEST_SENSE_FAILED:
        case SRB_STATUS_REQUEST_FLUSHED:
        case SRB_STATUS_ERROR_RECOVERY:
        case SRB_STATUS_INTERNAL_ERROR:
            return STATUS_IO_DEVICE_ERROR;
        case SRB_STATUS_NOT_POWERED:
            return STATUS_DEVICE_POWER_FAILURE;
        default:
            return STATUS_IO_DEVICE_ERROR;
    }
}

/* Reverse mapping from common NTSTATUS values back to SRB_STATUS_*. */
WASM_EXPORT
uint32_t scsiport_ntstatus_to_srb_status(uint32_t ntstatus) {
    switch (ntstatus) {
        case STATUS_SUCCESS:
            return SRB_STATUS_SUCCESS;
        case STATUS_PENDING:
            return SRB_STATUS_PENDING;
        case STATUS_DEVICE_BUSY:
            return SRB_STATUS_BUSY;
        case STATUS_DEVICE_NOT_CONNECTED:
            return SRB_STATUS_SELECTION_TIMEOUT;
        case STATUS_NO_SUCH_DEVICE:
        case STATUS_DEVICE_DOES_NOT_EXIST:
            return SRB_STATUS_NO_DEVICE;
        case STATUS_DATA_OVERRUN:
            return SRB_STATUS_DATA_OVERRUN;
        case STATUS_IO_TIMEOUT:
            return SRB_STATUS_TIMEOUT;
        case STATUS_REQUEST_ABORTED:
            return SRB_STATUS_ABORTED;
        case STATUS_INVALID_DEVICE_REQUEST:
        case STATUS_NOT_SUPPORTED:
            return SRB_STATUS_INVALID_REQUEST;
        case STATUS_CRC_ERROR:
            return SRB_STATUS_PARITY_ERROR;
        case STATUS_DEVICE_POWER_FAILURE:
            return SRB_STATUS_NOT_POWERED;
        default:
            return SRB_STATUS_ERROR;
    }
}

WASM_EXPORT
uint32_t scsiport_srb_status_is_retryable(uint32_t srb_status) {
    switch (scsiport_srb_status_strip(srb_status)) {
        case SRB_STATUS_BUSY:
        case SRB_STATUS_TIMEOUT:
        case SRB_STATUS_COMMAND_TIMEOUT:
        case SRB_STATUS_BUS_RESET:
        case SRB_STATUS_UNEXPECTED_BUS_FREE:
        case SRB_STATUS_PARITY_ERROR:
        case SRB_STATUS_PHASE_SEQUENCE_FAILURE:
        case SRB_STATUS_REQUEST_FLUSHED:
        case SRB_STATUS_ERROR_RECOVERY:
        case SRB_STATUS_ABORTED:
            return 1U;
        default:
            return 0U;
    }
}

/* =========================================================================
 * 3. SCSI Sense Data (fixed format 0x70 / 0x71, 18 bytes) decoder
 * ========================================================================= */

WASM_EXPORT
uint8_t *scsiport_get_sense_buffer(void) {
    return g_sense_buf;
}

WASM_EXPORT
void scsiport_sense_clear(void) {
    uint32_t i;
    for (i = 0; i < MAX_SENSE_BUFFER_SIZE; i++) {
        g_sense_buf[i] = 0U;
    }
}

WASM_EXPORT
void scsiport_sense_set_byte(uint32_t index, uint32_t value) {
    if (index < MAX_SENSE_BUFFER_SIZE) {
        g_sense_buf[index] = (uint8_t)(value & 0xFFU);
    }
}

WASM_EXPORT
uint32_t scsiport_sense_get_byte(uint32_t index) {
    if (index < MAX_SENSE_BUFFER_SIZE) {
        return (uint32_t)g_sense_buf[index];
    }
    return 0U;
}

WASM_EXPORT
uint32_t scsiport_sense_error_code(void) {
    return (uint32_t)(g_sense_buf[0] & 0x7FU);
}

WASM_EXPORT
uint32_t scsiport_sense_is_fixed(void) {
    uint32_t ec = scsiport_sense_error_code();
    return (ec == SENSE_ERROR_CURRENT || ec == SENSE_ERROR_DEFERRED) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_sense_is_deferred(void) {
    return (scsiport_sense_error_code() == SENSE_ERROR_DEFERRED) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_sense_is_valid(void) {
    return (uint32_t)((g_sense_buf[0] >> 7) & 0x01U);
}

WASM_EXPORT
uint32_t scsiport_sense_key(void) {
    return (uint32_t)(g_sense_buf[2] & 0x0FU);
}

WASM_EXPORT
uint32_t scsiport_sense_flags(void) {
    return (uint32_t)(g_sense_buf[2] & (SCSI_ILLEGAL_LENGTH | SCSI_EOM | SCSI_FILE_MARK));
}

WASM_EXPORT
uint32_t scsiport_sense_is_ili(void) {
    return (g_sense_buf[2] & SCSI_ILLEGAL_LENGTH) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_sense_is_eom(void) {
    return (g_sense_buf[2] & SCSI_EOM) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_sense_is_filemark(void) {
    return (g_sense_buf[2] & SCSI_FILE_MARK) ? 1U : 0U;
}

/* Bytes 3..6 big-endian 32-bit Information field (SENSE_DATA.Information). */
WASM_EXPORT
uint32_t scsiport_sense_information(void) {
    return ((uint32_t)g_sense_buf[3] << 24) |
           ((uint32_t)g_sense_buf[4] << 16) |
           ((uint32_t)g_sense_buf[5] << 8) |
           ((uint32_t)g_sense_buf[6]);
}

WASM_EXPORT
uint32_t scsiport_sense_additional_len(void) {
    return (uint32_t)g_sense_buf[7];
}

WASM_EXPORT
uint32_t scsiport_sense_asc(void) {
    return (uint32_t)g_sense_buf[12];
}

WASM_EXPORT
uint32_t scsiport_sense_ascq(void) {
    return (uint32_t)g_sense_buf[13];
}

WASM_EXPORT
uint32_t scsiport_sense_fru(void) {
    return (uint32_t)g_sense_buf[14];
}

/*
 * Packed summary for a fixed-format sense buffer:
 *   bits  0..3  : SenseKey (0x0..0xF)
 *   bits  4..7  : flags (Valid=bit4, ILI=bit5, EOM=bit6, FileMark=bit7)
 *   bits  8..15 : ASC
 *   bits 16..23 : ASCQ
 *   bits 24..30 : ErrorCode (0x70 / 0x71)
 *   bit  31     : 1 if valid fixed format and length >= 14
 */
WASM_EXPORT
uint32_t scsiport_sense_decode_summary(uint32_t length) {
    uint32_t ec;
    uint32_t flags = 0U;
    if (length < 14U) {
        return 0U;
    }
    ec = (uint32_t)(g_sense_buf[0] & 0x7FU);
    if (ec != SENSE_ERROR_CURRENT && ec != SENSE_ERROR_DEFERRED) {
        return 0U;
    }
    if (g_sense_buf[0] & 0x80U) {
        flags |= 0x10U;
    }
    if (g_sense_buf[2] & SCSI_ILLEGAL_LENGTH) {
        flags |= 0x20U;
    }
    if (g_sense_buf[2] & SCSI_EOM) {
        flags |= 0x40U;
    }
    if (g_sense_buf[2] & SCSI_FILE_MARK) {
        flags |= 0x80U;
    }
    return 0x80000000U |
           (ec << 24) |
           ((uint32_t)g_sense_buf[13] << 16) |
           ((uint32_t)g_sense_buf[12] << 8) |
           flags |
           (uint32_t)(g_sense_buf[2] & 0x0FU);
}

/*
 * Maps (SenseKey, ASC, ASCQ) to NTSTATUS following ClassInterpretSenseInfo in
 * drivers/storage/classpnp/class.c.
 */
WASM_EXPORT
uint32_t scsiport_sense_to_ntstatus(uint32_t sense_key, uint32_t asc, uint32_t ascq) {
    (void)ascq;
    switch (sense_key & 0x0FU) {
        case SCSI_SENSE_RECOVERED_ERROR:
            return STATUS_SUCCESS;
        case SCSI_SENSE_NOT_READY:
            if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEV) {
                return STATUS_NO_MEDIA_IN_DEVICE;
            }
            return STATUS_DEVICE_NOT_READY;
        case SCSI_SENSE_MEDIUM_ERROR:
            if (asc == SCSI_ADSENSE_INVALID_MEDIA) {
                return STATUS_UNRECOGNIZED_MEDIA;
            }
            return STATUS_DEVICE_DATA_ERROR;
        case SCSI_SENSE_HARDWARE_ERROR:
        case SCSI_SENSE_ABORTED_COMMAND:
        case SCSI_SENSE_NO_SENSE:
            return STATUS_IO_DEVICE_ERROR;
        case SCSI_SENSE_ILLEGAL_REQUEST:
            if (asc == SCSI_ADSENSE_ILLEGAL_BLOCK) {
                return STATUS_NONEXISTENT_SECTOR;
            }
            if (asc == SCSI_ADSENSE_INVALID_LUN) {
                return STATUS_NO_SUCH_DEVICE;
            }
            return STATUS_INVALID_DEVICE_REQUEST;
        case SCSI_SENSE_UNIT_ATTENTION:
            if (asc == SCSI_ADSENSE_MEDIUM_CHANGED) {
                return STATUS_MEDIA_CHANGED;
            }
            if (asc == SCSI_ADSENSE_BUS_RESET) {
                return STATUS_IO_DEVICE_ERROR;
            }
            return STATUS_DEVICE_NOT_READY;
        case SCSI_SENSE_DATA_PROTECT:
            if (asc == SCSI_ADSENSE_WRITE_PROTECT) {
                return STATUS_MEDIA_WRITE_PROTECTED;
            }
            return STATUS_MEDIA_WRITE_PROTECTED;
        default:
            return STATUS_IO_DEVICE_ERROR;
    }
}

/*
 * Retryability classifier matching ClassInterpretSenseInfo in
 * drivers/storage/classpnp/class.c.
 */
WASM_EXPORT
uint32_t scsiport_sense_is_retryable(uint32_t sense_key, uint32_t asc, uint32_t ascq) {
    (void)ascq;
    switch (sense_key & 0x0FU) {
        case SCSI_SENSE_NO_SENSE:
            return 1U;
        case SCSI_SENSE_RECOVERED_ERROR:
            return 0U;
        case SCSI_SENSE_NOT_READY:
            if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEV) {
                return 0U;
            }
            return 1U;
        case SCSI_SENSE_MEDIUM_ERROR:
            return 0U;
        case SCSI_SENSE_HARDWARE_ERROR:
            return 1U;
        case SCSI_SENSE_ILLEGAL_REQUEST:
            return 0U;
        case SCSI_SENSE_UNIT_ATTENTION:
            return 1U;
        case SCSI_SENSE_DATA_PROTECT:
            return 0U;
        case SCSI_SENSE_BLANK_CHECK:
            return 0U;
        case SCSI_SENSE_ABORTED_COMMAND:
            return 1U;
        default:
            return 0U;
    }
}

WASM_EXPORT
uint32_t scsiport_sense_buf_to_ntstatus(uint32_t length) {
    if (length < 14U || !scsiport_sense_is_fixed()) {
        return STATUS_IO_DEVICE_ERROR;
    }
    return scsiport_sense_to_ntstatus(
        scsiport_sense_key(),
        scsiport_sense_asc(),
        scsiport_sense_ascq());
}

WASM_EXPORT
uint32_t scsiport_sense_buf_is_retryable(uint32_t length) {
    if (length < 14U || !scsiport_sense_is_fixed()) {
        return 0U;
    }
    return scsiport_sense_is_retryable(
        scsiport_sense_key(),
        scsiport_sense_asc(),
        scsiport_sense_ascq());
}

/* =========================================================================
 * 4. SCSI TCQ 256-bit queue tag bitmap allocator
 * ========================================================================= */

WASM_EXPORT
void scsiport_tag_reset(void) {
    g_tag_initialized = 0U;
    tag_ensure_init();
}

WASM_EXPORT
uint32_t scsiport_tag_set_max(uint32_t max_tag) {
    tag_ensure_init();
    if (max_tag == 0U) {
        g_tag_max = 1U;
    } else if (max_tag > 255U) {
        g_tag_max = 255U;
    } else {
        g_tag_max = max_tag;
    }
    if (g_tag_hint == 0U || g_tag_hint > g_tag_max) {
        g_tag_hint = 1U;
    }
    return g_tag_max;
}

WASM_EXPORT
uint32_t scsiport_tag_get_hint(void) {
    tag_ensure_init();
    return g_tag_hint;
}

/*
 * Allocates the next free queue tag in [1, g_tag_max] starting at g_tag_hint.
 * Returns 0xFFFFFFFF if no tag is available (matching SpAllocateQueueTag -1).
 */
WASM_EXPORT
uint32_t scsiport_tag_alloc(void) {
    uint32_t i;
    uint32_t tag;
    tag_ensure_init();
    for (i = 0U; i < g_tag_max; i++) {
        tag = g_tag_hint + i;
        if (tag > g_tag_max) {
            tag -= g_tag_max;
        }
        if ((g_tag_bitmap[tag >> 5] & (1U << (tag & 31U))) == 0U) {
            g_tag_bitmap[tag >> 5] |= (1U << (tag & 31U));
            g_tag_hint = (tag >= g_tag_max) ? 1U : (tag + 1U);
            return tag;
        }
    }
    return 0xFFFFFFFFU;
}

/* Frees a previously allocated tag; tag 0 stays permanently reserved. */
WASM_EXPORT
uint32_t scsiport_tag_free(uint32_t tag) {
    tag_ensure_init();
    if (tag == 0U || tag > 255U) {
        return 0U;
    }
    g_tag_bitmap[tag >> 5] &= ~(1U << (tag & 31U));
    return 1U;
}

WASM_EXPORT
uint32_t scsiport_tag_is_allocated(uint32_t tag) {
    tag_ensure_init();
    if (tag > 255U) {
        return 0U;
    }
    return (g_tag_bitmap[tag >> 5] & (1U << (tag & 31U))) ? 1U : 0U;
}

/* Counts active caller-allocated tags (bits 1..255; excludes reserved bit 0). */
WASM_EXPORT
uint32_t scsiport_tag_count_active(void) {
    uint32_t word_idx;
    uint32_t count = 0U;
    tag_ensure_init();
    for (word_idx = 0U; word_idx < 8U; word_idx++) {
        uint32_t v = g_tag_bitmap[word_idx];
        if (word_idx == 0U) {
            v &= ~1U; /* exclude reserved tag 0 */
        }
        while (v != 0U) {
            v &= (v - 1U);
            count++;
        }
    }
    return count;
}

/* =========================================================================
 * 5. SCSI_ADDRESS packing & INQUIRY device type classifier
 * ========================================================================= */

WASM_EXPORT
uint32_t scsiport_pack_address(uint32_t port, uint32_t path_id, uint32_t target_id, uint32_t lun) {
    return (port & 0xFFU) |
           ((path_id & 0xFFU) << 8) |
           ((target_id & 0xFFU) << 16) |
           ((lun & 0xFFU) << 24);
}

WASM_EXPORT
uint32_t scsiport_unpack_port(uint32_t packed) {
    return packed & 0xFFU;
}

WASM_EXPORT
uint32_t scsiport_unpack_path_id(uint32_t packed) {
    return (packed >> 8) & 0xFFU;
}

WASM_EXPORT
uint32_t scsiport_unpack_target_id(uint32_t packed) {
    return (packed >> 16) & 0xFFU;
}

WASM_EXPORT
uint32_t scsiport_unpack_lun(uint32_t packed) {
    return (packed >> 24) & 0xFFU;
}

WASM_EXPORT
uint32_t scsiport_address_is_valid(uint32_t path_id, uint32_t target_id, uint32_t lun,
                                   uint32_t max_buses, uint32_t max_targets, uint32_t max_luns) {
    if (path_id >= max_buses) {
        return 0U;
    }
    if (target_id >= max_targets) {
        return 0U;
    }
    if (lun >= max_luns) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_device_type(uint32_t byte0) {
    return byte0 & 0x1FU;
}

WASM_EXPORT
uint32_t scsiport_inquiry_qualifier(uint32_t byte0) {
    return (byte0 >> 5) & 0x07U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_present(uint32_t byte0) {
    if ((byte0 & 0xFFU) == LOGICAL_UNIT_NOT_PRESENT_DEVICE) {
        return 0U;
    }
    return (scsiport_inquiry_qualifier(byte0) == DEVICE_QUALIFIER_ACTIVE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_disk(uint32_t device_type) {
    uint32_t dt = device_type & 0x1FU;
    return (dt == DIRECT_ACCESS_DEVICE || dt == OPTICAL_DEVICE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_cdrom(uint32_t device_type) {
    return ((device_type & 0x1FU) == READ_ONLY_DIRECT_ACCESS_DEVICE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_tape(uint32_t device_type) {
    return ((device_type & 0x1FU) == SEQUENTIAL_ACCESS_DEVICE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_changer(uint32_t device_type) {
    return ((device_type & 0x1FU) == MEDIUM_CHANGER) ? 1U : 0U;
}

WASM_EXPORT
uint32_t scsiport_inquiry_is_removable(uint32_t byte1) {
    return ((byte1 >> 7) & 0x01U);
}

WASM_EXPORT
uint32_t scsiport_inquiry_supports_tcq(uint32_t byte7) {
    return ((byte7 >> 1) & 0x01U);
}

/*
 * Classifies INQUIRY DeviceType (0x00..0x09 or 0x7F):
 *   0 = unknown / unsupported
 *   1 = disk (direct access / optical / WORM)
 *   2 = cdrom (read-only direct access)
 *   3 = tape (sequential access)
 *   4 = changer (medium changer)
 *   5 = printer / processor / scanner / communication
 *   6 = not present (0x7F)
 */
WASM_EXPORT
uint32_t scsiport_inquiry_device_class(uint32_t device_type) {
    uint32_t raw = device_type & 0xFFU;
    if (raw == LOGICAL_UNIT_NOT_PRESENT_DEVICE) {
        return 6U;
    }
    switch (raw & 0x1FU) {
        case DIRECT_ACCESS_DEVICE:
        case WRITE_ONCE_READ_MULTIPLE_DEVICE:
        case OPTICAL_DEVICE:
            return 1U;
        case READ_ONLY_DIRECT_ACCESS_DEVICE:
            return 2U;
        case SEQUENTIAL_ACCESS_DEVICE:
            return 3U;
        case MEDIUM_CHANGER:
            return 4U;
        case PRINTER_DEVICE:
        case PROCESSOR_DEVICE:
        case SCANNER_DEVICE:
        case COMMUNICATION_DEVICE:
            return 5U;
        default:
            return 0U;
    }
}
