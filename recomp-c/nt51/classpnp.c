/*
 * NT 5.1 (Windows XP SP1) Storage Class PnP Driver (classpnp.sys /
 * drivers/storage/classpnp) core sense-key interpretation, transfer
 * splitting, media-change detection state machine, geometry/capacity
 * math, and retry policy helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/classpnp/class.c:
 *       ClassInterpretSenseInfo(), ServiceTransferRequest(), bad-sector
 *       extraction bounds check.
 *   - drivers/storage/classpnp/retry.c:
 *       InterpretTransferPacketError(), RetryTransferPacket(),
 *       StepLowMemRetry().
 *   - drivers/storage/classpnp/autorun.c:
 *       ClasspInternalSetMediaChangeState(), ClasspSetMediaChangeStateEx(),
 *       ClassSetMediaChangeState().
 *   - drivers/storage/classpnp/xferpkt.c:
 *       InitializeTransferPackets() HwMaxXferLen computation.
 *   - drivers/storage/classpnp/obsolete.c:
 *       ClassSplitRequest() HwMaxXferLen clamping.
 *   - drivers/storage/classpnp/classp.h:
 *       NOT_READY_RETRY_INTERVAL (10), MINIMUM_RETRY_UNITS (32),
 *       MIN/MAX macros, MediaChangeCountDown (max 255s).
 *   - public/ddk/inc/classpnp.h:
 *       MAXIMUM_RETRIES (4), MEDIA_CHANGE_DETECTION_STATE
 *       (MediaUnknown=0, MediaPresent=1, MediaNotPresent=2).
 *   - public/ddk/inc/scsi.h, srb.h, and public/sdk/inc/ntstatus.h:
 *       SCSI_SENSE_*, SCSI_ADSENSE_*, SCSI_SENSEQ_*, SRB_STATUS_*,
 *       STATUS_* constants.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants ---- */

#define PAGE_SIZE_BYTES                         4096U
#define PAGE_SHIFT_BITS                         12U
#define MAXIMUM_RETRIES                         4U
#define NOT_READY_RETRY_INTERVAL                10U
#define MINIMUM_RETRY_UNITS                     32U
#define DEFAULT_TIME_INCREMENT_100NS            156250U /* 15.625 ms */
#define MAX_RETRY_INTERVAL_SEC                  99U     /* retry.c ASSERT(< 100) */
#define MAX_MCN_COUNTDOWN_SEC                   255U    /* classp.h comment */
#define UNITS_100NS_PER_SEC                     10000000U

/* MEDIA_CHANGE_DETECTION_STATE (public/ddk/inc/classpnp.h) */
#define MEDIA_UNKNOWN                           0U
#define MEDIA_PRESENT                           1U
#define MEDIA_NOT_PRESENT                       2U

/* MCN notification codes returned by classpnp_mcn_set_state */
#define MCN_NOTIFY_NONE                         0U
#define MCN_NOTIFY_ARRIVAL                      1U
#define MCN_NOTIFY_REMOVAL                      2U

/* SCSIOP opcodes (retry.c) */
#define SCSIOP_MODE_SENSE                       0x1AU
#define SCSIOP_MEDIUM_REMOVAL                   0x1EU
#define SCSIOP_READ_CAPACITY                    0x25U
#define SCSIOP_READ                             0x28U
#define SCSIOP_WRITE                            0x2AU
#define SCSIOP_MODE_SENSE10                     0x5AU

/* SRB_STATUS_* (public/ddk/inc/srb.h) */
#define SRB_STATUS_ABORTED                      0x02U
#define SRB_STATUS_BUSY                         0x05U
#define SRB_STATUS_INVALID_PATH_ID              0x07U
#define SRB_STATUS_NO_DEVICE                    0x08U
#define SRB_STATUS_TIMEOUT                      0x09U
#define SRB_STATUS_SELECTION_TIMEOUT            0x0AU
#define SRB_STATUS_COMMAND_TIMEOUT              0x0BU
#define SRB_STATUS_NO_HBA                       0x11U
#define SRB_STATUS_DATA_OVERRUN                 0x12U
#define SRB_STATUS_INVALID_LUN                  0x20U
#define SRB_STATUS_INVALID_TARGET_ID            0x21U
#define SRB_STATUS_INTERNAL_ERROR               0x30U
#define SRB_STATUS_MASK                         0x3FU
#define SRB_STATUS_AUTOSENSE_VALID              0x80U

/* SCSI_SENSE_* (public/ddk/inc/scsi.h) */
#define SCSI_SENSE_NO_SENSE                     0x00U
#define SCSI_SENSE_RECOVERED_ERROR              0x01U
#define SCSI_SENSE_NOT_READY                    0x02U
#define SCSI_SENSE_MEDIUM_ERROR                 0x03U
#define SCSI_SENSE_HARDWARE_ERROR               0x04U
#define SCSI_SENSE_ILLEGAL_REQUEST              0x05U
#define SCSI_SENSE_UNIT_ATTENTION               0x06U
#define SCSI_SENSE_DATA_PROTECT                 0x07U
#define SCSI_SENSE_BLANK_CHECK                  0x08U
#define SCSI_SENSE_ABORTED_COMMAND              0x0BU

/* SCSI_ADSENSE_* (public/ddk/inc/scsi.h) */
#define SCSI_ADSENSE_LUN_NOT_READY              0x04U
#define SCSI_ADSENSE_TRACK_ERROR                0x14U
#define SCSI_ADSENSE_SEEK_ERROR                 0x15U
#define SCSI_ADSENSE_REC_DATA_NOECC             0x17U
#define SCSI_ADSENSE_REC_DATA_ECC               0x18U
#define SCSI_ADSENSE_ILLEGAL_COMMAND            0x20U
#define SCSI_ADSENSE_ILLEGAL_BLOCK              0x21U
#define SCSI_ADSENSE_INVALID_CDB                0x24U
#define SCSI_ADSENSE_INVALID_LUN                0x25U
#define SCSI_ADSENSE_MEDIUM_CHANGED             0x28U
#define SCSI_ADSENSE_BUS_RESET                  0x29U
#define SCSI_ADSENSE_INVALID_MEDIA              0x30U
#define SCSI_ADSENSE_NO_MEDIA_IN_DEVICE         0x3AU
#define SCSI_ADSENSE_OPERATOR_REQUEST           0x5AU
#define SCSI_ADSENSE_FAILURE_PREDICTION         0x5DU
#define SCSI_ADSENSE_COPY_PROTECTION_FAILURE    0x6FU

/* SCSI_SENSEQ_* (public/ddk/inc/scsi.h) */
#define SCSI_SENSEQ_CAUSE_NOT_REPORTABLE        0x00U
#define SCSI_SENSEQ_BECOMING_READY              0x01U
#define SCSI_SENSEQ_INIT_COMMAND_REQUIRED       0x02U
#define SCSI_SENSEQ_MANUAL_INTERVENTION         0x03U
#define SCSI_SENSEQ_FORMAT_IN_PROGRESS          0x04U
#define SCSI_SENSEQ_OPERATION_IN_PROGRESS       0x07U
#define SCSI_SENSEQ_LONG_WRITE_IN_PROGRESS      0x08U

#define SCSI_SENSEQ_UNKNOWN_FORMAT              0x01U
#define SCSI_SENSEQ_CLEANING_CARTRIDGE          0x03U

#define SCSI_SENSEQ_MEDIUM_REMOVAL              0x01U

#define SCSI_SENSEQ_AUTH_FAILURE                0x00U
#define SCSI_SENSEQ_KEY_NOT_PRESENT             0x01U
#define SCSI_SENSEQ_KEY_NOT_ESTABLISHED         0x02U
#define SCSI_SENSEQ_SCRAMBLED_SECTOR            0x03U
#define SCSI_SENSEQ_REGION_MISMATCH             0x04U
#define SCSI_SENSEQ_RESETS_EXHAUSTED            0x05U

/* NTSTATUS codes (public/sdk/inc/ntstatus.h) */
#define STATUS_SUCCESS                          0x00000000U
#define STATUS_DEVICE_BUSY                      0x80000011U
#define STATUS_VERIFY_REQUIRED                  0x80000016U
#define STATUS_NO_DATA_DETECTED                 0x80000022U
#define STATUS_CLEANER_CARTRIDGE_INSTALLED      0x80000027U
#define STATUS_NO_SUCH_DEVICE                   0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST           0xC0000010U
#define STATUS_NO_MEDIA_IN_DEVICE               0xC0000013U
#define STATUS_UNRECOGNIZED_MEDIA               0xC0000014U
#define STATUS_NONEXISTENT_SECTOR               0xC0000015U
#define STATUS_DATA_OVERRUN                     0xC000003CU
#define STATUS_INSUFFICIENT_RESOURCES           0xC000009AU
#define STATUS_DEVICE_DATA_ERROR                0xC000009CU
#define STATUS_MEDIA_WRITE_PROTECTED            0xC00000A2U
#define STATUS_DEVICE_NOT_READY                 0xC00000A3U
#define STATUS_IO_TIMEOUT                       0xC00000B5U
#define STATUS_INVALID_BLOCK_LENGTH             0xC0000173U
#define STATUS_IO_DEVICE_ERROR                  0xC0000185U
#define STATUS_COPY_PROTECTION_FAILURE          0xC0000305U
#define STATUS_CSS_AUTHENTICATION_FAILURE       0xC0000306U
#define STATUS_CSS_KEY_NOT_PRESENT              0xC0000307U
#define STATUS_CSS_KEY_NOT_ESTABLISHED          0xC0000308U
#define STATUS_CSS_SCRAMBLED_SECTOR             0xC0000309U
#define STATUS_CSS_REGION_MISMATCH              0xC000030AU
#define STATUS_CSS_RESETS_EXHAUSTED             0xC000030BU

/* Caller input flags for classpnp_interpret_sense */
#define CLASSPNP_FLAG_REMOVABLE                 (1U << 0)
#define CLASSPNP_FLAG_VPB_MOUNTED               (1U << 1)
#define CLASSPNP_FLAG_PAGING                    (1U << 2)
#define CLASSPNP_FLAG_CAUSE_NOT_REPORTABLE_HACK (1U << 3)
#define CLASSPNP_FLAG_OVERRIDE_VERIFY           (1U << 4)

/* Diagnostic output flags in g_last_log_flags */
#define CLASSPNP_OUT_LOG_ERROR                  (1U << 0)
#define CLASSPNP_OUT_INC_ERROR_COUNT            (1U << 1)
#define CLASSPNP_OUT_SET_VERIFY_VOLUME          (1U << 2)
#define CLASSPNP_OUT_MEDIA_STATE_CHANGED        (1U << 3)
#define CLASSPNP_OUT_FAILURE_PREDICTED          (1U << 4)
#define CLASSPNP_OUT_OVERFLOW                   (1U << 5)
#define CLASSPNP_OUT_SCALE_DOWN_PERF            (1U << 6)
#define CLASSPNP_OUT_SEND_EJECT_NOTIFY          (1U << 7)

#define U32_MIN(a, b) ((a) < (b) ? (a) : (b))
#define U32_MAX(a, b) ((a) > (b) ? (a) : (b))

/* ---- Static state (avoids wasm32 stack pressure and heap/imports) ---- */

static uint32_t g_last_status = STATUS_SUCCESS;
static uint32_t g_last_retry = 0U;
static uint32_t g_last_retry_interval_sec = 0U;
static uint32_t g_last_log_flags = 0U;
static uint32_t g_last_suggested_media_state = MEDIA_UNKNOWN;

static uint32_t g_last_low_u32 = 0U;
static uint32_t g_last_high_u32 = 0U;

static uint32_t g_last_chunk_len = 0U;
static uint32_t g_last_next_offset_lo = 0U;
static uint32_t g_last_next_offset_hi = 0U;
static uint32_t g_last_num_packets = 0U;

/* Media-change detection state machine (autorun.c / classp.h) */
static uint32_t g_mcn_state = MEDIA_UNKNOWN;
static uint32_t g_mcn_generation = 0U;
static uint32_t g_mcn_disable_count = 0U;
static uint32_t g_mcn_autorun_flags = 0U;
static uint32_t g_mcn_countdown_sec = 0U;
static uint32_t g_mcn_failure_predicted = 0U;

/* ---- Internal 32->64 math helpers (no __multi3) ---- */

static void mul_u32_to_u64(uint32_t a, uint32_t b, uint32_t *out_lo, uint32_t *out_hi)
{
    uint32_t a_lo = a & 0xFFFFU;
    uint32_t a_hi = a >> 16;
    uint32_t b_lo = b & 0xFFFFU;
    uint32_t b_hi = b >> 16;

    uint32_t p0 = a_lo * b_lo;
    uint32_t p1 = a_lo * b_hi;
    uint32_t p2 = a_hi * b_lo;
    uint32_t p3 = a_hi * b_hi;

    uint32_t mid = (p0 >> 16) + (p1 & 0xFFFFU) + (p2 & 0xFFFFU);
    uint32_t lo = (p0 & 0xFFFFU) | ((mid & 0xFFFFU) << 16);
    uint32_t hi = p3 + (p1 >> 16) + (p2 >> 16) + (mid >> 16);

    *out_lo = lo;
    *out_hi = hi;
}

static uint32_t mul_u64_u32(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b,
    uint32_t *out_lo,
    uint32_t *out_hi)
{
    uint32_t p_lo = 0U;
    uint32_t p_hi = 0U;
    uint32_t q_lo = 0U;
    uint32_t q_hi = 0U;
    uint32_t hi = 0U;

    mul_u32_to_u64(a_lo, b, &p_lo, &p_hi);
    mul_u32_to_u64(a_hi, b, &q_lo, &q_hi);

    hi = p_hi + q_lo;
    *out_lo = p_lo;
    *out_hi = hi;

    /* Overflow if high product exceeds 32 bits or p_hi + q_lo wraps. */
    if (q_hi != 0U || hi < p_hi) {
        return 1U;
    }
    return 0U;
}

/* ---- State and result accessors ---- */

WASM_EXPORT void classpnp_reset_state(void)
{
    g_last_status = STATUS_SUCCESS;
    g_last_retry = 0U;
    g_last_retry_interval_sec = 0U;
    g_last_log_flags = 0U;
    g_last_suggested_media_state = MEDIA_UNKNOWN;
    g_last_low_u32 = 0U;
    g_last_high_u32 = 0U;
    g_last_chunk_len = 0U;
    g_last_next_offset_lo = 0U;
    g_last_next_offset_hi = 0U;
    g_last_num_packets = 0U;
    g_mcn_state = MEDIA_UNKNOWN;
    g_mcn_generation = 0U;
    g_mcn_disable_count = 0U;
    g_mcn_autorun_flags = 0U;
    g_mcn_countdown_sec = 0U;
    g_mcn_failure_predicted = 0U;
}

WASM_EXPORT uint32_t classpnp_get_last_status(void)
{
    return g_last_status;
}

WASM_EXPORT uint32_t classpnp_get_last_retry(void)
{
    return g_last_retry;
}

WASM_EXPORT uint32_t classpnp_get_last_retry_interval_sec(void)
{
    return g_last_retry_interval_sec;
}

WASM_EXPORT uint32_t classpnp_get_last_log_flags(void)
{
    return g_last_log_flags;
}

WASM_EXPORT uint32_t classpnp_get_last_suggested_media_state(void)
{
    return g_last_suggested_media_state;
}

WASM_EXPORT uint32_t classpnp_get_last_low_u32(void)
{
    return g_last_low_u32;
}

WASM_EXPORT uint32_t classpnp_get_last_high_u32(void)
{
    return g_last_high_u32;
}

WASM_EXPORT uint32_t classpnp_get_last_chunk_len(void)
{
    return g_last_chunk_len;
}

WASM_EXPORT uint32_t classpnp_get_last_next_offset_lo(void)
{
    return g_last_next_offset_lo;
}

WASM_EXPORT uint32_t classpnp_get_last_next_offset_hi(void)
{
    return g_last_next_offset_hi;
}

WASM_EXPORT uint32_t classpnp_get_last_num_packets(void)
{
    return g_last_num_packets;
}

/* ---- ClassInterpretSenseInfo (class.c:2990-3740) ---- */

WASM_EXPORT uint32_t classpnp_interpret_sense(
    uint8_t srb_status,
    uint8_t sense_key,
    uint8_t asc,
    uint8_t ascq,
    uint8_t incorrect_length,
    uint32_t flags)
{
    uint32_t status = STATUS_IO_DEVICE_ERROR;
    uint32_t retry = 1U;
    uint32_t retry_interval = 0U;
    uint32_t out_flags = 0U;
    uint32_t suggested_media = MEDIA_UNKNOWN;
    uint32_t base_srb_status = (uint32_t)(srb_status & SRB_STATUS_MASK);

    if ((flags & CLASSPNP_FLAG_PAGING) != 0U) {
        out_flags |= CLASSPNP_OUT_LOG_ERROR;
    }

    /* class.c:3048: handle SRB_STATUS_INTERNAL_ERROR before AUTOSENSE_VALID. */
    if (base_srb_status == SRB_STATUS_INTERNAL_ERROR) {
        retry = 0U;
        status = STATUS_IO_DEVICE_ERROR;
    } else if ((srb_status & SRB_STATUS_AUTOSENSE_VALID) != 0U) {
        switch (sense_key & 0x0FU) {
        case SCSI_SENSE_NO_SENSE:
            if (incorrect_length != 0U) {
                status = STATUS_INVALID_BLOCK_LENGTH;
                retry = 0U;
            } else {
                status = STATUS_IO_DEVICE_ERROR;
                retry = 1U;
            }
            break;

        case SCSI_SENSE_RECOVERED_ERROR:
            status = STATUS_SUCCESS;
            retry = 0U;
            out_flags |= CLASSPNP_OUT_LOG_ERROR;
            if (asc == SCSI_ADSENSE_FAILURE_PREDICTION) {
                out_flags |= CLASSPNP_OUT_FAILURE_PREDICTED;
            }
            if (incorrect_length != 0U) {
                status = STATUS_INVALID_BLOCK_LENGTH;
            }
            break;

        case SCSI_SENSE_NOT_READY:
            status = STATUS_DEVICE_NOT_READY;
            if (asc == SCSI_ADSENSE_LUN_NOT_READY) {
                switch (ascq) {
                case SCSI_SENSEQ_OPERATION_IN_PROGRESS:
                case SCSI_SENSEQ_BECOMING_READY:
                    retry_interval = NOT_READY_RETRY_INTERVAL;
                    break;
                case SCSI_SENSEQ_LONG_WRITE_IN_PROGRESS:
                case SCSI_SENSEQ_FORMAT_IN_PROGRESS:
                    retry = 0U;
                    break;
                case SCSI_SENSEQ_MANUAL_INTERVENTION:
                    status = STATUS_NO_MEDIA_IN_DEVICE;
                    retry = 0U;
                    break;
                case SCSI_SENSEQ_CAUSE_NOT_REPORTABLE:
                    if ((flags & CLASSPNP_FLAG_CAUSE_NOT_REPORTABLE_HACK) == 0U) {
                        retry = 0U;
                    }
                    break;
                case SCSI_SENSEQ_INIT_COMMAND_REQUIRED:
                default:
                    break;
                }
            } else if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEVICE) {
                status = STATUS_NO_MEDIA_IN_DEVICE;
                retry = 0U;
                suggested_media = MEDIA_NOT_PRESENT;
                out_flags |= CLASSPNP_OUT_MEDIA_STATE_CHANGED;
            }
            break;

        case SCSI_SENSE_DATA_PROTECT:
            status = STATUS_MEDIA_WRITE_PROTECTED;
            retry = 0U;
            break;

        case SCSI_SENSE_MEDIUM_ERROR:
            status = STATUS_DEVICE_DATA_ERROR;
            retry = 0U;
            out_flags |= CLASSPNP_OUT_LOG_ERROR;
            if (asc == SCSI_ADSENSE_INVALID_MEDIA) {
                if (ascq == SCSI_SENSEQ_UNKNOWN_FORMAT) {
                    status = STATUS_UNRECOGNIZED_MEDIA;
                    if ((flags & CLASSPNP_FLAG_PAGING) == 0U) {
                        out_flags &= ~CLASSPNP_OUT_LOG_ERROR;
                    }
                } else if (ascq == SCSI_SENSEQ_CLEANING_CARTRIDGE) {
                    status = STATUS_CLEANER_CARTRIDGE_INSTALLED;
                    out_flags &= ~CLASSPNP_OUT_LOG_ERROR;
                }
            }
            break;

        case SCSI_SENSE_HARDWARE_ERROR:
            status = STATUS_IO_DEVICE_ERROR;
            retry = 1U;
            out_flags |= CLASSPNP_OUT_LOG_ERROR;
            break;

        case SCSI_SENSE_ILLEGAL_REQUEST:
            status = STATUS_INVALID_DEVICE_REQUEST;
            retry = 0U;
            switch (asc) {
            case SCSI_ADSENSE_ILLEGAL_COMMAND:
                break;
            case SCSI_ADSENSE_ILLEGAL_BLOCK:
                status = STATUS_NONEXISTENT_SECTOR;
                break;
            case SCSI_ADSENSE_INVALID_LUN:
                status = STATUS_NO_SUCH_DEVICE;
                break;
            case SCSI_ADSENSE_INVALID_CDB:
                /* class.c:3439: set retryInterval = 3 for ClassErrorHandler. */
                retry_interval = 3U;
                break;
            case SCSI_ADSENSE_COPY_PROTECTION_FAILURE:
                status = STATUS_COPY_PROTECTION_FAILURE;
                switch (ascq) {
                case SCSI_SENSEQ_AUTH_FAILURE:
                    status = STATUS_CSS_AUTHENTICATION_FAILURE;
                    break;
                case SCSI_SENSEQ_KEY_NOT_PRESENT:
                    status = STATUS_CSS_KEY_NOT_PRESENT;
                    break;
                case SCSI_SENSEQ_KEY_NOT_ESTABLISHED:
                    status = STATUS_CSS_KEY_NOT_ESTABLISHED;
                    break;
                case SCSI_SENSEQ_SCRAMBLED_SECTOR:
                    status = STATUS_CSS_SCRAMBLED_SECTOR;
                    break;
                case SCSI_SENSEQ_REGION_MISMATCH:
                    status = STATUS_CSS_REGION_MISMATCH;
                    break;
                case SCSI_SENSEQ_RESETS_EXHAUSTED:
                    status = STATUS_CSS_RESETS_EXHAUSTED;
                    break;
                default:
                    break;
                }
                break;
            default:
                break;
            }
            break;

        case SCSI_SENSE_UNIT_ATTENTION:
            out_flags |= CLASSPNP_OUT_MEDIA_STATE_CHANGED;
            if (asc == SCSI_ADSENSE_MEDIUM_CHANGED) {
                suggested_media = MEDIA_PRESENT;
            } else if (asc == SCSI_ADSENSE_OPERATOR_REQUEST &&
                       ascq == SCSI_SENSEQ_MEDIUM_REMOVAL) {
                out_flags |= CLASSPNP_OUT_SEND_EJECT_NOTIFY;
            }

            if ((flags & CLASSPNP_FLAG_REMOVABLE) != 0U) {
                if ((flags & CLASSPNP_FLAG_VPB_MOUNTED) != 0U) {
                    out_flags |= CLASSPNP_OUT_SET_VERIFY_VOLUME;
                    status = STATUS_VERIFY_REQUIRED;
                    retry = 0U;
                } else {
                    status = STATUS_IO_DEVICE_ERROR;
                }
            } else {
                status = STATUS_IO_DEVICE_ERROR;
            }
            break;

        case SCSI_SENSE_ABORTED_COMMAND:
            status = STATUS_IO_DEVICE_ERROR;
            retry = 1U;
            retry_interval = 1U;
            break;

        case SCSI_SENSE_BLANK_CHECK:
            status = STATUS_NO_DATA_DETECTED;
            retry = 0U;
            break;

        default:
            status = STATUS_IO_DEVICE_ERROR;
            retry = 1U;
            break;
        }
    } else {
        /* class.c:3697: autosense buffer not valid; map SRB_STATUS directly. */
        retry = 1U;
        switch (base_srb_status) {
        case SRB_STATUS_INVALID_LUN:
        case SRB_STATUS_INVALID_TARGET_ID:
        case SRB_STATUS_NO_DEVICE:
        case SRB_STATUS_NO_HBA:
        case SRB_STATUS_INVALID_PATH_ID:
            status = STATUS_NO_SUCH_DEVICE;
            retry = 0U;
            break;
        case SRB_STATUS_COMMAND_TIMEOUT:
        case SRB_STATUS_TIMEOUT:
            out_flags |= CLASSPNP_OUT_INC_ERROR_COUNT;
            status = STATUS_IO_TIMEOUT;
            break;
        case SRB_STATUS_ABORTED:
            out_flags |= CLASSPNP_OUT_INC_ERROR_COUNT;
            status = STATUS_IO_TIMEOUT;
            retry_interval = 1U;
            break;
        case SRB_STATUS_SELECTION_TIMEOUT:
            out_flags |= CLASSPNP_OUT_LOG_ERROR;
            status = STATUS_DEVICE_NOT_READY;
            retry = 0U;
            break;
        case SRB_STATUS_DATA_OVERRUN:
            status = STATUS_DATA_OVERRUN;
            retry = 0U;
            break;
        case SRB_STATUS_BUSY:
            status = STATUS_DEVICE_BUSY;
            retry_interval = 1U;
            break;
        default:
            status = STATUS_IO_DEVICE_ERROR;
            break;
        }
    }

    g_last_status = status;
    g_last_retry = retry;
    g_last_retry_interval_sec = retry_interval;
    g_last_log_flags = out_flags;
    g_last_suggested_media_state = suggested_media;

    return status;
}

/* ---- InterpretTransferPacketError (retry.c:37-170) ---- */

WASM_EXPORT uint32_t classpnp_interpret_xfer_error(
    uint8_t opcode,
    uint8_t srb_status,
    uint8_t sense_key,
    uint8_t asc,
    uint8_t ascq,
    uint32_t flags)
{
    uint32_t status = classpnp_interpret_sense(srb_status, sense_key, asc, ascq, 0U, flags);
    uint32_t retry = g_last_retry;
    uint32_t retry_interval = g_last_retry_interval_sec;
    uint32_t base_srb_status = (uint32_t)(srb_status & SRB_STATUS_MASK);

    if (opcode == SCSIOP_MEDIUM_REMOVAL ||
        opcode == SCSIOP_MODE_SENSE ||
        opcode == SCSIOP_MODE_SENSE10) {
        if (retry != 0U) {
            if (((status == STATUS_DEVICE_NOT_READY) &&
                 (asc == SCSI_ADSENSE_LUN_NOT_READY)) ||
                (base_srb_status == SRB_STATUS_SELECTION_TIMEOUT)) {
                retry_interval = U32_MAX(retry_interval, 2U);
            }
        }
        if (opcode == SCSIOP_MODE_SENSE || opcode == SCSIOP_MODE_SENSE10) {
            if (status == STATUS_VERIFY_REQUIRED) {
                retry = 1U;
            } else if (base_srb_status == SRB_STATUS_DATA_OVERRUN) {
                /* retry.c:106: ATAPI underrun reported as DATA_OVERRUN. */
                status = STATUS_SUCCESS;
                retry = 0U;
            }
        }
    } else if (opcode == SCSIOP_READ_CAPACITY) {
        if (status == STATUS_VERIFY_REQUIRED) {
            retry = 1U;
        }
    } else if (opcode == SCSIOP_READ || opcode == SCSIOP_WRITE) {
        if (status == STATUS_INSUFFICIENT_RESOURCES) {
            retry = 1U;
        } else if ((flags & CLASSPNP_FLAG_OVERRIDE_VERIFY) != 0U &&
                   status == STATUS_VERIFY_REQUIRED) {
            status = STATUS_IO_DEVICE_ERROR;
            retry = 1U;
        }
    }

    g_last_status = status;
    g_last_retry = retry;
    g_last_retry_interval_sec = retry_interval;
    return retry;
}

/* class.c:3666-3686: validate reported bad sector against request range. */
WASM_EXPORT uint32_t classpnp_extract_bad_sector(
    uint32_t sense_info_lba,
    uint32_t request_lba,
    uint32_t transfer_blocks)
{
    uint32_t delta = sense_info_lba - request_lba;
    if (sense_info_lba >= request_lba && delta < transfer_blocks) {
        return sense_info_lba;
    }
    return request_lba;
}

/* ---- Transfer splitting (xferpkt.c:74-75, class.c:2263-2315) ---- */

WASM_EXPORT uint32_t classpnp_compute_max_xfer_len(
    uint32_t max_transfer_length,
    uint32_t max_physical_pages)
{
    uint32_t hw_max_pages = (max_physical_pages != 0U) ? (max_physical_pages - 1U) : 0U;
    uint32_t page_limit;
    uint32_t max_xfer;

    /* Prevent 32-bit shift overflow if hw_max_pages >= 0x100000. */
    if (hw_max_pages >= (0xFFFFFFFFU >> PAGE_SHIFT_BITS)) {
        page_limit = 0xFFFFFFFFU;
    } else {
        page_limit = hw_max_pages << PAGE_SHIFT_BITS;
    }

    max_xfer = U32_MIN(max_transfer_length, page_limit);
    max_xfer = U32_MAX(max_xfer, PAGE_SIZE_BYTES);
    return max_xfer;
}

WASM_EXPORT uint32_t classpnp_compute_num_packets(
    uint32_t total_len,
    uint32_t hw_max_xfer_len,
    uint32_t sector_size)
{
    uint32_t effective_max = U32_MAX(hw_max_xfer_len, PAGE_SIZE_BYTES);
    uint32_t packets;

    if (total_len == 0U) {
        return 0U;
    }

    if (sector_size != 0U && effective_max >= sector_size) {
        effective_max -= (effective_max % sector_size);
        if (effective_max == 0U) {
            effective_max = sector_size;
        }
    }

    packets = total_len / effective_max;
    if ((total_len % effective_max) != 0U) {
        packets++;
    }
    return packets;
}

WASM_EXPORT uint32_t classpnp_split_request(
    uint32_t offset_lo,
    uint32_t offset_hi,
    uint32_t remaining_len,
    uint32_t max_transfer_length,
    uint32_t max_physical_pages,
    uint32_t sector_size)
{
    uint32_t effective_max = classpnp_compute_max_xfer_len(max_transfer_length, max_physical_pages);
    uint32_t chunk_len;
    uint32_t next_lo;
    uint32_t next_hi;

    if (sector_size != 0U && effective_max >= sector_size) {
        effective_max -= (effective_max % sector_size);
        if (effective_max == 0U) {
            effective_max = sector_size;
        }
    }

    if (remaining_len == 0U) {
        g_last_chunk_len = 0U;
        g_last_next_offset_lo = offset_lo;
        g_last_next_offset_hi = offset_hi;
        g_last_num_packets = 0U;
        return 0U;
    }

    chunk_len = U32_MIN(remaining_len, effective_max);
    next_lo = offset_lo + chunk_len;
    next_hi = offset_hi + ((next_lo < offset_lo) ? 1U : 0U);

    g_last_chunk_len = chunk_len;
    g_last_next_offset_lo = next_lo;
    g_last_next_offset_hi = next_hi;
    g_last_num_packets = classpnp_compute_num_packets(remaining_len, effective_max, sector_size);
    return chunk_len;
}

/* retry.c:320-325: StepLowMemRetry page-boundary split. */
WASM_EXPORT uint32_t classpnp_low_mem_split_chunk(uint32_t buf_addr, uint32_t remaining_len)
{
    uint32_t bytes_to_page_end;
    uint32_t chunk_len;

    if (remaining_len == 0U) {
        g_last_chunk_len = 0U;
        return 0U;
    }

    bytes_to_page_end = PAGE_SIZE_BYTES - (buf_addr & (PAGE_SIZE_BYTES - 1U));
    chunk_len = U32_MIN(remaining_len, bytes_to_page_end);
    g_last_chunk_len = chunk_len;
    return chunk_len;
}

/* ---- Media-change detection state machine (autorun.c:586-776) ---- */

WASM_EXPORT void classpnp_mcn_reset(void)
{
    g_mcn_state = MEDIA_UNKNOWN;
    g_mcn_generation = 0U;
    g_mcn_disable_count = 0U;
    g_mcn_autorun_flags = 0U;
    g_mcn_countdown_sec = 0U;
    g_mcn_failure_predicted = 0U;
}

WASM_EXPORT uint32_t classpnp_mcn_set_state(uint8_t new_state, uint8_t known_state_change)
{
    uint32_t old_state;

    if ((uint32_t)new_state > MEDIA_NOT_PRESENT) {
        return MCN_NOTIFY_NONE;
    }

    /* autorun.c:730: clear SMART status on media removal. */
    if ((uint32_t)new_state == MEDIA_NOT_PRESENT) {
        g_mcn_failure_predicted = 0U;
    }

    old_state = g_mcn_state;
    g_mcn_state = (uint32_t)new_state;

    /* autorun.c:611: do not notify on Unknown -> X unless known_state_change. */
    if (old_state == MEDIA_UNKNOWN && known_state_change == 0U) {
        return MCN_NOTIFY_NONE;
    }

    if (old_state == (uint32_t)new_state) {
        return MCN_NOTIFY_NONE;
    }

    g_mcn_generation++;

    /* autorun.c:632: track state while disabled, suppress notification. */
    if (g_mcn_disable_count != 0U) {
        return MCN_NOTIFY_NONE;
    }

    if ((uint32_t)new_state == MEDIA_PRESENT) {
        return MCN_NOTIFY_ARRIVAL;
    }
    if ((uint32_t)new_state == MEDIA_NOT_PRESENT) {
        return MCN_NOTIFY_REMOVAL;
    }
    return MCN_NOTIFY_NONE;
}

WASM_EXPORT uint32_t classpnp_mcn_disable(void)
{
    if (g_mcn_disable_count < 0xFFFFFFFFU) {
        g_mcn_disable_count++;
    }
    return g_mcn_disable_count;
}

WASM_EXPORT uint32_t classpnp_mcn_enable(void)
{
    if (g_mcn_disable_count > 0U) {
        g_mcn_disable_count--;
    }
    return g_mcn_disable_count;
}

WASM_EXPORT void classpnp_mcn_set_autorun_flags(uint32_t flags)
{
    g_mcn_autorun_flags = flags;
}

WASM_EXPORT uint32_t classpnp_mcn_get_autorun_flags(void)
{
    return g_mcn_autorun_flags;
}

WASM_EXPORT uint32_t classpnp_mcn_get_state(void)
{
    return g_mcn_state;
}

WASM_EXPORT uint32_t classpnp_mcn_get_generation(void)
{
    return g_mcn_generation;
}

WASM_EXPORT uint32_t classpnp_mcn_get_disable_count(void)
{
    return g_mcn_disable_count;
}

WASM_EXPORT void classpnp_mcn_set_countdown(uint32_t seconds)
{
    g_mcn_countdown_sec = U32_MIN(seconds, MAX_MCN_COUNTDOWN_SEC);
}

WASM_EXPORT uint32_t classpnp_mcn_tick_countdown(uint32_t elapsed_sec)
{
    if (g_mcn_disable_count != 0U) {
        return 0U;
    }
    if (elapsed_sec >= g_mcn_countdown_sec) {
        g_mcn_countdown_sec = 0U;
        return 1U;
    }
    g_mcn_countdown_sec -= elapsed_sec;
    return 0U;
}

/* ---- Geometry and capacity math (no __multi3) ---- */

WASM_EXPORT uint32_t classpnp_calc_capacity_bytes(
    uint32_t cylinders,
    uint32_t tracks_per_cyl,
    uint32_t sectors_per_track,
    uint32_t bytes_per_sector)
{
    uint32_t lo = 0U;
    uint32_t hi = 0U;
    uint32_t overflow = 0U;

    mul_u32_to_u64(cylinders, tracks_per_cyl, &lo, &hi);
    overflow |= mul_u64_u32(lo, hi, sectors_per_track, &lo, &hi);
    overflow |= mul_u64_u32(lo, hi, bytes_per_sector, &lo, &hi);

    g_last_low_u32 = lo;
    g_last_high_u32 = hi;
    g_last_log_flags = overflow ? CLASSPNP_OUT_OVERFLOW : 0U;
    return lo;
}

WASM_EXPORT uint32_t classpnp_calc_capacity_from_lba(uint32_t last_lba, uint32_t bytes_per_sector)
{
    uint32_t sectors_lo = last_lba + 1U;
    uint32_t sectors_hi = (last_lba == 0xFFFFFFFFU) ? 1U : 0U;
    uint32_t lo = 0U;
    uint32_t hi = 0U;
    uint32_t overflow;

    overflow = mul_u64_u32(sectors_lo, sectors_hi, bytes_per_sector, &lo, &hi);
    g_last_low_u32 = lo;
    g_last_high_u32 = hi;
    g_last_log_flags = overflow ? CLASSPNP_OUT_OVERFLOW : 0U;
    return lo;
}

WASM_EXPORT uint32_t classpnp_sector_shift_from_size(uint32_t bytes_per_sector)
{
    uint32_t shift = 0U;
    if (bytes_per_sector == 0U || (bytes_per_sector & (bytes_per_sector - 1U)) != 0U) {
        return 0xFFFFFFFFU;
    }
    while ((bytes_per_sector >> shift) > 1U) {
        shift++;
    }
    return shift;
}

WASM_EXPORT uint32_t classpnp_check_partition_bounds(
    uint32_t part_offset_lo,
    uint32_t part_offset_hi,
    uint32_t part_len_lo,
    uint32_t part_len_hi,
    uint32_t disk_size_lo,
    uint32_t disk_size_hi,
    uint32_t sector_size)
{
    uint32_t end_lo = part_offset_lo + part_len_lo;
    uint32_t carry = (end_lo < part_offset_lo) ? 1U : 0U;
    uint32_t end_hi = part_offset_hi + part_len_hi + carry;

    /* Reject 64-bit addition overflow. */
    if (end_hi < part_offset_hi || (carry != 0U && end_hi == part_offset_hi)) {
        return 0U;
    }

    if (sector_size != 0U && (sector_size & (sector_size - 1U)) == 0U) {
        uint32_t mask = sector_size - 1U;
        if ((part_offset_lo & mask) != 0U || (part_len_lo & mask) != 0U) {
            return 0U;
        }
    } else if (sector_size != 0U) {
        return 0U;
    }

    if (end_hi > disk_size_hi) {
        return 0U;
    }
    if (end_hi == disk_size_hi && end_lo > disk_size_lo) {
        return 0U;
    }
    return 1U;
}

/* ---- Retry packet backoff calculator (retry.c:190-275) ---- */

WASM_EXPORT uint32_t classpnp_retry_can_retry(uint32_t retries_remaining, uint32_t max_retries)
{
    uint32_t cap = (max_retries == 0U) ? MAXIMUM_RETRIES : max_retries;
    if (retries_remaining > 0U && retries_remaining <= cap) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t classpnp_retry_delay_100ns(
    uint32_t retry_interval_sec,
    uint32_t time_increment_100ns)
{
    uint32_t lo = 0U;
    uint32_t hi = 0U;

    if (retry_interval_sec == 0U) {
        uint32_t inc = (time_increment_100ns == 0U)
            ? DEFAULT_TIME_INCREMENT_100NS
            : time_increment_100ns;
        mul_u32_to_u64(MINIMUM_RETRY_UNITS, inc, &lo, &hi);
    } else {
        uint32_t clamped_sec = U32_MIN(retry_interval_sec, MAX_RETRY_INTERVAL_SEC);
        mul_u32_to_u64(clamped_sec, UNITS_100NS_PER_SEC, &lo, &hi);
    }

    g_last_low_u32 = lo;
    g_last_high_u32 = hi;
    return lo;
}

WASM_EXPORT uint32_t classpnp_retry_delay_ms(
    uint32_t retry_interval_sec,
    uint32_t attempt_index,
    uint32_t time_increment_100ns)
{
    if (retry_interval_sec == 0U) {
        uint32_t inc = (time_increment_100ns == 0U)
            ? DEFAULT_TIME_INCREMENT_100NS
            : time_increment_100ns;
        uint32_t lo = 0U;
        uint32_t hi = 0U;
        uint32_t ms;
        mul_u32_to_u64(MINIMUM_RETRY_UNITS, inc, &lo, &hi);
        ms = lo / 10000U;
        if (hi != 0U || ms == 0U) {
            return (hi != 0U) ? (MAX_RETRY_INTERVAL_SEC * 1000U) : 1U;
        }
        return ms;
    }

    {
        uint32_t clamped_sec = U32_MIN(retry_interval_sec, MAX_RETRY_INTERVAL_SEC);
        uint32_t scale = attempt_index + 1U;
        uint32_t max_ms = MAX_RETRY_INTERVAL_SEC * 1000U;
        uint32_t base_ms = clamped_sec * 1000U;
        if (scale == 0U || scale > (max_ms / base_ms)) {
            return max_ms;
        }
        return base_ms * scale;
    }
}

/* retry.c:186-275: advance one retry attempt and record scale-down flag. */
WASM_EXPORT uint32_t classpnp_retry_packet_step(
    uint32_t retries_remaining,
    uint32_t status,
    uint32_t retry_interval_sec)
{
    uint32_t clamped_interval = U32_MIN(retry_interval_sec, MAX_RETRY_INTERVAL_SEC);

    g_last_status = status;
    g_last_retry_interval_sec = clamped_interval;

    if (retries_remaining == 0U) {
        g_last_retry = 0U;
        g_last_log_flags = 0U;
        return 0U;
    }

    g_last_retry = 1U;
    g_last_log_flags = CLASSPNP_OUT_SCALE_DOWN_PERF;
    return retries_remaining - 1U;
}
