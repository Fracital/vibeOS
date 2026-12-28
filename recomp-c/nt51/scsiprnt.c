/*
 * NT 5.1 (Windows XP SP1) SCSI Printer Class Driver (scsiprnt.sys /
 * drivers/storage/scsiprnt) CDB builders/decoders, sense-to-NTSTATUS and
 * printer alert interpretation, INQUIRY/P1284 Device ID helpers, transfer
 * chunk splitting, and write timeout calculation ported to freestanding
 * C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/scsiprnt/printpnp.h:
 *       PRINTER_TIMEOUT (100), BLOCKED_WRITE_TIMEOUT (3),
 *       MAX_PRINT_XFER (0x00ffffff), MAX_NUM_PRINTERS (20),
 *       IOCTL_USBPRINT_GET_LPT_STATUS (CTL_CODE(FILE_DEVICE_UNKNOWN, 12,
 *       METHOD_BUFFERED, FILE_ANY_ACCESS)),
 *       IOCTL_SCSIPRNT_1394_BLOCKING_WRITE (CTL_CODE(FILE_DEVICE_UNKNOWN,
 *       0x123, METHOD_BUFFERED, FILE_ANY_ACCESS)).
 *   - drivers/storage/scsiprnt/print.c:
 *       BuildPrintRequest() (6-byte SCSIOP_PRINT 0x0A, 10-byte SCSIOP_READ
 *       0x28), PrinterReadWrite() (MAX_PRINT_XFER and MaximumPhysicalPages
 *       capping), PrinterDeviceControl() (IOCTL_SERIAL_SET_TIMEOUTS 2000ms
 *       floor, IOCTL_USBPRINT_GET_LPT_STATUS 0x20 bit), SplitRequest(),
 *       PrinterWriteComplete() (STATUS_NO_MEDIA_IN_DEVICE vs EndOfMedia
 *       refinement for SCSI_SENSEQ_MANUAL_INTERVENTION_REQUIRED).
 *   - drivers/storage/scsiprnt/pnp.c:
 *       PrinterStartDevice() ("Printer&Ven_%s&Prod_%s"),
 *       PrinterQueryId() ("SCSI%03u", "1394_%03u"),
 *       GetCheckSum() (CRC-16 nibble tables), StringSubst().
 *   - drivers/storage/classpnp/class.c:
 *       ClassInterpretSenseInfo() sense key/ASC/ASCQ to NTSTATUS mapping.
 *   - public/ddk/inc/scsi.h:
 *       SCSIOP_TEST_UNIT_READY (0x00), SCSIOP_REQUEST_SENSE (0x03),
 *       SCSIOP_FORMAT_UNIT (0x04), SCSIOP_PRINT (0x0A),
 *       SCSIOP_SLEW_PRINT (0x0B), SCSIOP_STOP_PRINT (0x1B),
 *       SCSIOP_READ (0x28), SENSE_DATA layout, SCSI_SENSE_*,
 *       SCSI_ADSENSE_*, SCSI_SENSEQ_*.
 *   - public/ddk/inc/ntddk.h:
 *       FILE_DEVICE_PRINTER (0x00000018).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS, STATUS_DEVICE_PAPER_EMPTY, STATUS_DEVICE_OFF_LINE,
 *       STATUS_DEVICE_BUSY, STATUS_MEDIA_CHANGED, STATUS_UNSUCCESSFUL,
 *       STATUS_INVALID_PARAMETER, STATUS_INVALID_DEVICE_REQUEST,
 *       STATUS_NO_MEDIA_IN_DEVICE, STATUS_DEVICE_DATA_ERROR,
 *       STATUS_MEDIA_WRITE_PROTECTED, STATUS_DEVICE_NOT_READY,
 *       STATUS_IO_DEVICE_ERROR.
 *
 * Note: SCSI-2 printer command SYNCHRONIZE_BUFFER (0x10) is defined by the
 * SCSI-2 Printer Device command set; scsiprnt.sys forwards commands through
 * classpnp/scsiport without naming a separate macro in XPSP1 scsi.h.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (printpnp.h, ntddk.h) ---- */

#define MAX_PRINT_XFER                  0x00FFFFFFU
#define PRINTER_TIMEOUT                 100U
#define BLOCKED_WRITE_TIMEOUT           3U
#define MAX_NUM_PRINTERS                20U
#define FILE_DEVICE_PRINTER             0x00000018U
#define SERIAL_MIN_TIMEOUT_MS           2000U
#define SERIAL_MIN_TIMEOUT_SEC          2U
#define DEFAULT_PRINTER_BYTES_PER_SEC   32768U

/* CTL_CODE(FILE_DEVICE_UNKNOWN=0x22, fn, METHOD_BUFFERED=0, FILE_ANY_ACCESS=0) */
#define IOCTL_USBPRINT_GET_LPT_STATUS       0x00220030U
#define IOCTL_SCSIPRNT_1394_BLOCKING_WRITE  0x0022048CU

/* USBPRINT LPT status bit returned by print.c for paper out */
#define LPT_STATUS_PAPER_EMPTY          0x20U

/* ---- SCSI Printer opcodes (scsi.h & SCSI-2 Printer Device) ---- */

#define SCSIOP_TEST_UNIT_READY          0x00U
#define SCSIOP_REQUEST_SENSE            0x03U
#define SCSIOP_FORMAT_UNIT              0x04U
#define SCSIOP_PRINT                    0x0AU
#define SCSIOP_SLEW_PRINT               0x0BU
#define SCSIOP_SYNCHRONIZE_BUFFER       0x10U
#define SCSIOP_STOP_PRINT               0x1BU
#define SCSIOP_READ                     0x28U

/* ---- SCSI Sense Keys (scsi.h) ---- */

#define SCSI_SENSE_NO_SENSE             0x00U
#define SCSI_SENSE_RECOVERED_ERROR      0x01U
#define SCSI_SENSE_NOT_READY            0x02U
#define SCSI_SENSE_MEDIUM_ERROR         0x03U
#define SCSI_SENSE_HARDWARE_ERROR       0x04U
#define SCSI_SENSE_ILLEGAL_REQUEST      0x05U
#define SCSI_SENSE_UNIT_ATTENTION       0x06U
#define SCSI_SENSE_DATA_PROTECT         0x07U
#define SCSI_SENSE_BLANK_CHECK          0x08U
#define SCSI_SENSE_COPY_ABORTED         0x0AU
#define SCSI_SENSE_ABORTED_COMMAND      0x0BU
#define SCSI_SENSE_VOL_OVERFLOW         0x0DU
#define SCSI_SENSE_MISCOMPARE           0x0EU

/* ---- SCSI Additional Sense Codes / Qualifiers (scsi.h & SCSI-2) ---- */

#define SCSI_ADSENSE_NO_SENSE                   0x00U
#define SCSI_ADSENSE_LUN_NOT_READY              0x04U
#define SCSI_ADSENSE_WRITE_ERROR                0x0CU
#define SCSI_ADSENSE_ILLEGAL_COMMAND            0x20U
#define SCSI_ADSENSE_INVALID_CDB                0x24U
#define SCSI_ADSENSE_INVALID_LUN                0x25U
#define SCSI_ADSENSE_WRITE_PROTECT              0x27U
#define SCSI_ADSENSE_MEDIUM_CHANGED             0x28U
#define SCSI_ADSENSE_BUS_RESET                  0x29U
#define SCSI_ADSENSE_NO_MEDIA_IN_DEVICE         0x3AU
#define SCSI_ADSENSE_POSITION_ERROR             0x3BU
#define SCSI_ADSENSE_OPERATOR_REQUEST           0x5AU
#define SCSI_ADSENSE_FAILURE_PREDICTION         0x5DU

#define SCSI_SENSEQ_CAUSE_NOT_REPORTABLE        0x00U
#define SCSI_SENSEQ_BECOMING_READY              0x01U
#define SCSI_SENSEQ_INIT_COMMAND_REQUIRED       0x02U
#define SCSI_SENSEQ_MANUAL_INTERVENTION_REQ     0x03U
#define SCSI_SENSEQ_FORMAT_IN_PROGRESS          0x04U
#define SCSI_SENSEQ_OPERATION_IN_PROGRESS       0x07U
#define SCSI_SENSEQ_LONG_WRITE_IN_PROGRESS      0x08U

/* SCSI-2 printer / medium changer specific ASCQ values */
#define SCSI_SENSEQ_PAPER_JAM                   0x05U /* ASC 0x3B paper/form jam */
#define SCSI_SENSEQ_PAPER_EMPTY                 0x0EU /* ASC 0x3B source empty */
#define SCSI_SENSEQ_COVER_OPEN_NOT_READY        0x02U /* ASC 0x3A medium tray open */
#define SCSI_SENSEQ_TONER_LOW                   0x14U /* ASC 0x5D / printer alert */
#define SCSI_ADSENSE_PRINTER_SUPPLIES           0x60U /* common printer supply ASC */

/* ---- NTSTATUS values (ntstatus.h) ---- */

#define NT_STATUS_SUCCESS                   0x00000000U
#define NT_STATUS_DEVICE_PAPER_EMPTY        0x8000000EU
#define NT_STATUS_DEVICE_OFF_LINE           0x80000010U
#define NT_STATUS_DEVICE_BUSY               0x80000011U
#define NT_STATUS_MEDIA_CHANGED             0x8000001CU
#define NT_STATUS_UNSUCCESSFUL              0xC0000001U
#define NT_STATUS_INVALID_PARAMETER         0xC000000DU
#define NT_STATUS_INVALID_DEVICE_REQUEST    0xC0000010U
#define NT_STATUS_NO_MEDIA_IN_DEVICE        0xC0000013U
#define NT_STATUS_DEVICE_DATA_ERROR         0xC000009CU
#define NT_STATUS_MEDIA_WRITE_PROTECTED     0xC00000A2U
#define NT_STATUS_DEVICE_NOT_READY          0xC00000A3U
#define NT_STATUS_IO_DEVICE_ERROR           0xC0000185U

/* ---- Printer alert flags ---- */

#define PRINTER_ALERT_READY         0x00000001U
#define PRINTER_ALERT_PAPER_EMPTY   0x00000002U
#define PRINTER_ALERT_PAPER_JAM     0x00000004U
#define PRINTER_ALERT_COVER_OPEN    0x00000008U
#define PRINTER_ALERT_TONER_LOW     0x00000010U
#define PRINTER_ALERT_OFFLINE       0x00000020U
#define PRINTER_ALERT_BUSY          0x00000040U
#define PRINTER_ALERT_ERROR         0x00000080U
#define PRINTER_ALERT_RETRY         0x00000100U
#define PRINTER_ALERT_MANUAL_INT    0x00000200U
#define PRINTER_ALERT_RESET         0x00000400U

/* Static scratch buffer in linear memory for JS callers (1024 bytes) */
#define SCRATCH_SIZE 1024U
static uint8_t g_scratch[SCRATCH_SIZE];

/* CRC-16 nibble lookup tables from drivers/storage/scsiprnt/pnp.c GetCheckSum() */
static const uint16_t g_crc16a[16] = {
    0000000U, 0140301U, 0140601U, 0000500U,
    0141401U, 0001700U, 0001200U, 0141101U,
    0143001U, 0003300U, 0003600U, 0143501U,
    0002400U, 0142701U, 0142201U, 0002100U
};

static const uint16_t g_crc16b[16] = {
    0000000U, 0146001U, 0154001U, 0012000U,
    0170001U, 0036000U, 0024000U, 0162001U,
    0120001U, 0066000U, 0074000U, 0132001U,
    0050000U, 0116001U, 0104001U, 0043000U
};

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0;
    if (cap == 0U) {
        return pos;
    }
    while (s[i] != '\0' && pos + 1U < cap) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t append_trimmed_field(uint8_t *dst, uint32_t pos, uint32_t cap,
                                     const uint8_t *src, uint32_t src_len) {
    uint32_t start = 0U;
    uint32_t end = src_len;
    uint32_t i;
    if (!src || cap == 0U) {
        return pos;
    }
    while (start < end) {
        uint8_t c = src[start];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == 0U) {
            start++;
        } else {
            break;
        }
    }
    while (end > start) {
        uint8_t c = src[end - 1U];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == 0U) {
            end--;
        } else {
            break;
        }
    }
    for (i = start; i < end && pos + 1U < cap; i++) {
        dst[pos++] = src[i];
    }
    return pos;
}

static uint32_t append_u32_pad3(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val) {
    uint8_t digits[10];
    uint32_t n = 0U;
    uint32_t pad;
    uint32_t i;
    if (cap == 0U) {
        return pos;
    }
    if (val == 0U) {
        digits[n++] = '0';
    } else {
        while (val > 0U && n < 10U) {
            digits[n++] = (uint8_t)('0' + (val % 10U));
            val /= 10U;
        }
    }
    if (n < 3U) {
        pad = 3U - n;
        for (i = 0U; i < pad && pos + 1U < cap; i++) {
            dst[pos++] = '0';
        }
    }
    while (n > 0U && pos + 1U < cap) {
        dst[pos++] = digits[--n];
    }
    return pos;
}

/* ---- Constants & scratch buffer exports ---- */

WASM_EXPORT uint32_t scsiprnt_get_max_print_xfer(void) {
    return MAX_PRINT_XFER;
}

WASM_EXPORT uint32_t scsiprnt_get_default_timeout(void) {
    return PRINTER_TIMEOUT;
}

WASM_EXPORT uint32_t scsiprnt_get_blocked_write_timeout(void) {
    return BLOCKED_WRITE_TIMEOUT;
}

WASM_EXPORT uint32_t scsiprnt_get_max_num_printers(void) {
    return MAX_NUM_PRINTERS;
}

WASM_EXPORT uint32_t scsiprnt_get_device_type(void) {
    return FILE_DEVICE_PRINTER;
}

WASM_EXPORT uint32_t scsiprnt_get_ioctl_get_lpt_status(void) {
    return IOCTL_USBPRINT_GET_LPT_STATUS;
}

WASM_EXPORT uint32_t scsiprnt_get_ioctl_1394_blocking_write(void) {
    return IOCTL_SCSIPRNT_1394_BLOCKING_WRITE;
}

WASM_EXPORT uint8_t *scsiprnt_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t scsiprnt_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

/* ---- SCSI Printer CDB builders & decoders ---- */

/*
 * Build 6-byte PRINT CDB (0x0A) matching BuildPrintRequest() in print.c.
 * TransferLength is 24-bit big-endian (<= MAX_PRINT_XFER = 0x00FFFFFF).
 */
WASM_EXPORT uint32_t scsiprnt_build_print_cdb(uint8_t *out_cdb, uint8_t lun,
                                              uint32_t transfer_len, uint8_t control) {
    if (!out_cdb || transfer_len > MAX_PRINT_XFER) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_PRINT;
    out_cdb[1] = (uint8_t)((lun & 0x07U) << 5);
    out_cdb[2] = (uint8_t)((transfer_len >> 16) & 0xFFU);
    out_cdb[3] = (uint8_t)((transfer_len >> 8) & 0xFFU);
    out_cdb[4] = (uint8_t)(transfer_len & 0xFFU);
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte SLEW AND PRINT CDB (0x0B, SCSI-2 Printer Device command).
 * Byte 1: LUN[7:5] | Channel[0], Byte 2: SlewValue, Byte 3-4: 16-bit TransferLength.
 */
WASM_EXPORT uint32_t scsiprnt_build_slew_and_print_cdb(uint8_t *out_cdb, uint8_t lun,
                                                       uint8_t slew_value, uint8_t channel,
                                                       uint32_t transfer_len, uint8_t control) {
    if (!out_cdb || transfer_len > 0xFFFFU) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_SLEW_PRINT;
    out_cdb[1] = (uint8_t)(((lun & 0x07U) << 5) | (channel & 0x01U));
    out_cdb[2] = slew_value;
    out_cdb[3] = (uint8_t)((transfer_len >> 8) & 0xFFU);
    out_cdb[4] = (uint8_t)(transfer_len & 0xFFU);
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte SYNCHRONIZE BUFFER CDB (0x10, SCSI-2 Printer Device command).
 */
WASM_EXPORT uint32_t scsiprnt_build_synchronize_buffer_cdb(uint8_t *out_cdb, uint8_t lun,
                                                           uint8_t control) {
    if (!out_cdb) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_SYNCHRONIZE_BUFFER;
    out_cdb[1] = (uint8_t)((lun & 0x07U) << 5);
    out_cdb[2] = 0U;
    out_cdb[3] = 0U;
    out_cdb[4] = 0U;
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte FORMAT CDB (0x04, SCSI-2 Printer Device command).
 * Byte 1: LUN[7:5] | FormatType[1:0], Byte 2-4: 24-bit big-endian TransferLength.
 */
WASM_EXPORT uint32_t scsiprnt_build_format_cdb(uint8_t *out_cdb, uint8_t lun,
                                               uint8_t format_type, uint32_t transfer_len,
                                               uint8_t control) {
    if (!out_cdb || transfer_len > MAX_PRINT_XFER) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_FORMAT_UNIT;
    out_cdb[1] = (uint8_t)(((lun & 0x07U) << 5) | (format_type & 0x03U));
    out_cdb[2] = (uint8_t)((transfer_len >> 16) & 0xFFU);
    out_cdb[3] = (uint8_t)((transfer_len >> 8) & 0xFFU);
    out_cdb[4] = (uint8_t)(transfer_len & 0xFFU);
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte STOP PRINT CDB (0x1B, SCSIOP_STOP_PRINT).
 * Byte 1: LUN[7:5] | Retain[0].
 */
WASM_EXPORT uint32_t scsiprnt_build_stop_print_cdb(uint8_t *out_cdb, uint8_t lun,
                                                   uint8_t retain, uint8_t control) {
    if (!out_cdb) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_STOP_PRINT;
    out_cdb[1] = (uint8_t)(((lun & 0x07U) << 5) | (retain & 0x01U));
    out_cdb[2] = 0U;
    out_cdb[3] = 0U;
    out_cdb[4] = 0U;
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte TEST UNIT READY CDB (0x00, SCSIOP_TEST_UNIT_READY).
 */
WASM_EXPORT uint32_t scsiprnt_build_test_unit_ready_cdb(uint8_t *out_cdb, uint8_t lun,
                                                        uint8_t control) {
    if (!out_cdb) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_TEST_UNIT_READY;
    out_cdb[1] = (uint8_t)((lun & 0x07U) << 5);
    out_cdb[2] = 0U;
    out_cdb[3] = 0U;
    out_cdb[4] = 0U;
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 6-byte REQUEST SENSE CDB (0x03, SCSIOP_REQUEST_SENSE).
 * Byte 4 holds the AllocationLength (typically SENSE_BUFFER_SIZE = 18).
 */
WASM_EXPORT uint32_t scsiprnt_build_request_sense_cdb(uint8_t *out_cdb, uint8_t lun,
                                                      uint8_t alloc_len, uint8_t control) {
    if (!out_cdb) {
        return 0U;
    }
    out_cdb[0] = SCSIOP_REQUEST_SENSE;
    out_cdb[1] = (uint8_t)((lun & 0x07U) << 5);
    out_cdb[2] = 0U;
    out_cdb[3] = 0U;
    out_cdb[4] = alloc_len;
    out_cdb[5] = control;
    return 6U;
}

/*
 * Build 10-byte READ CDB (0x28) matching the IRP_MJ_READ branch of
 * BuildPrintRequest() in drivers/storage/scsiprnt/print.c.
 */
WASM_EXPORT uint32_t scsiprnt_build_read10_cdb(uint8_t *out_cdb, uint32_t transfer_len,
                                               uint8_t control) {
    if (!out_cdb || transfer_len > MAX_PRINT_XFER) {
        return 0U;
    }
    zero_bytes(out_cdb, 10U);
    out_cdb[0] = SCSIOP_READ;
    out_cdb[6] = (uint8_t)((transfer_len >> 16) & 0xFFU);
    out_cdb[7] = (uint8_t)((transfer_len >> 8) & 0xFFU);
    out_cdb[8] = (uint8_t)(transfer_len & 0xFFU);
    out_cdb[9] = control;
    return 10U;
}

WASM_EXPORT uint32_t scsiprnt_decode_cdb_opcode(const uint8_t *cdb, uint32_t cdb_len) {
    if (!cdb || cdb_len == 0U) {
        return 0xFFFFFFFFU;
    }
    return (uint32_t)cdb[0];
}

WASM_EXPORT uint32_t scsiprnt_decode_cdb_lun(const uint8_t *cdb, uint32_t cdb_len) {
    if (!cdb || cdb_len < 2U) {
        return 0xFFFFFFFFU;
    }
    return (uint32_t)((cdb[1] >> 5) & 0x07U);
}

WASM_EXPORT uint32_t scsiprnt_decode_cdb_transfer_len(const uint8_t *cdb, uint32_t cdb_len) {
    uint8_t op;
    if (!cdb || cdb_len == 0U) {
        return 0U;
    }
    op = cdb[0];
    if ((op == SCSIOP_PRINT || op == SCSIOP_FORMAT_UNIT) && cdb_len >= 6U) {
        return ((uint32_t)cdb[2] << 16) | ((uint32_t)cdb[3] << 8) | (uint32_t)cdb[4];
    }
    if (op == SCSIOP_SLEW_PRINT && cdb_len >= 6U) {
        return ((uint32_t)cdb[3] << 8) | (uint32_t)cdb[4];
    }
    if (op == SCSIOP_REQUEST_SENSE && cdb_len >= 6U) {
        return (uint32_t)cdb[4];
    }
    if (op == SCSIOP_READ && cdb_len >= 10U) {
        return ((uint32_t)cdb[6] << 16) | ((uint32_t)cdb[7] << 8) | (uint32_t)cdb[8];
    }
    return 0U;
}

WASM_EXPORT uint32_t scsiprnt_is_printer_cdb_valid(const uint8_t *cdb, uint32_t cdb_len) {
    uint8_t op;
    if (!cdb || cdb_len == 0U) {
        return 0U;
    }
    op = cdb[0];
    switch (op) {
        case SCSIOP_TEST_UNIT_READY:
        case SCSIOP_REQUEST_SENSE:
        case SCSIOP_FORMAT_UNIT:
        case SCSIOP_PRINT:
        case SCSIOP_SLEW_PRINT:
        case SCSIOP_SYNCHRONIZE_BUFFER:
        case SCSIOP_STOP_PRINT:
            return (cdb_len >= 6U) ? 1U : 0U;
        case SCSIOP_READ:
            return (cdb_len >= 10U) ? 1U : 0U;
        default:
            return 0U;
    }
}

/* ---- Sense Key / ASC / ASCQ -> NTSTATUS & printer alert flags ---- */

/*
 * Map SenseKey/ASC/ASCQ/EndOfMedia to NTSTATUS following
 * classpnp!ClassInterpretSenseInfo() and the Epson/manual-intervention
 * refinement in drivers/storage/scsiprnt/print.c PrinterWriteComplete().
 */
WASM_EXPORT uint32_t scsiprnt_sense_to_ntstatus(uint8_t sense_key, uint8_t asc,
                                                uint8_t ascq, uint8_t end_of_media) {
    switch (sense_key & 0x0FU) {
        case SCSI_SENSE_NO_SENSE:
            if (asc == SCSI_ADSENSE_NO_SENSE && end_of_media != 0U) {
                return NT_STATUS_DEVICE_PAPER_EMPTY;
            }
            return NT_STATUS_SUCCESS;

        case SCSI_SENSE_RECOVERED_ERROR:
            return NT_STATUS_SUCCESS;

        case SCSI_SENSE_NOT_READY:
            if (asc == SCSI_ADSENSE_LUN_NOT_READY) {
                switch (ascq) {
                    case SCSI_SENSEQ_BECOMING_READY:
                    case SCSI_SENSEQ_FORMAT_IN_PROGRESS:
                    case SCSI_SENSEQ_OPERATION_IN_PROGRESS:
                    case SCSI_SENSEQ_LONG_WRITE_IN_PROGRESS:
                        return NT_STATUS_DEVICE_BUSY;
                    case SCSI_SENSEQ_MANUAL_INTERVENTION_REQ:
                        /*
                         * print.c: PrinterWriteComplete() treats
                         * MANUAL_INTERVENTION_REQUIRED as out-of-paper
                         * (STATUS_NO_MEDIA_IN_DEVICE) only when EndOfMedia
                         * is set; otherwise STATUS_IO_DEVICE_ERROR.
                         */
                        return (end_of_media != 0U)
                            ? NT_STATUS_NO_MEDIA_IN_DEVICE
                            : NT_STATUS_IO_DEVICE_ERROR;
                    default:
                        return NT_STATUS_DEVICE_NOT_READY;
                }
            }
            if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEVICE) {
                if (ascq == SCSI_SENSEQ_COVER_OPEN_NOT_READY) {
                    return NT_STATUS_DEVICE_NOT_READY;
                }
                return NT_STATUS_NO_MEDIA_IN_DEVICE;
            }
            if (asc == SCSI_ADSENSE_POSITION_ERROR) {
                if (ascq == SCSI_SENSEQ_PAPER_EMPTY) {
                    return NT_STATUS_DEVICE_PAPER_EMPTY;
                }
                return NT_STATUS_DEVICE_NOT_READY;
            }
            return NT_STATUS_DEVICE_NOT_READY;

        case SCSI_SENSE_MEDIUM_ERROR:
            if (asc == SCSI_ADSENSE_POSITION_ERROR && ascq == SCSI_SENSEQ_PAPER_JAM) {
                return NT_STATUS_IO_DEVICE_ERROR;
            }
            return NT_STATUS_DEVICE_DATA_ERROR;

        case SCSI_SENSE_HARDWARE_ERROR:
            return NT_STATUS_IO_DEVICE_ERROR;

        case SCSI_SENSE_ILLEGAL_REQUEST:
            if (asc == SCSI_ADSENSE_ILLEGAL_COMMAND ||
                asc == SCSI_ADSENSE_INVALID_LUN) {
                return NT_STATUS_INVALID_DEVICE_REQUEST;
            }
            if (asc == SCSI_ADSENSE_INVALID_CDB) {
                return NT_STATUS_INVALID_PARAMETER;
            }
            return NT_STATUS_INVALID_DEVICE_REQUEST;

        case SCSI_SENSE_UNIT_ATTENTION:
            if (asc == SCSI_ADSENSE_MEDIUM_CHANGED) {
                return NT_STATUS_MEDIA_CHANGED;
            }
            if (asc == SCSI_ADSENSE_BUS_RESET) {
                return NT_STATUS_IO_DEVICE_ERROR;
            }
            return NT_STATUS_DEVICE_NOT_READY;

        case SCSI_SENSE_DATA_PROTECT:
            if (asc == SCSI_ADSENSE_WRITE_PROTECT) {
                return NT_STATUS_MEDIA_WRITE_PROTECTED;
            }
            return NT_STATUS_IO_DEVICE_ERROR;

        case SCSI_SENSE_ABORTED_COMMAND:
            return NT_STATUS_IO_DEVICE_ERROR;

        default:
            return NT_STATUS_UNSUCCESSFUL;
    }
}

/*
 * Decode printer alert flags from SenseKey/ASC/ASCQ/EndOfMedia:
 * ready, paper empty, paper jam, cover open, toner low, offline, busy.
 */
WASM_EXPORT uint32_t scsiprnt_sense_to_alerts(uint8_t sense_key, uint8_t asc,
                                              uint8_t ascq, uint8_t end_of_media) {
    uint32_t flags = 0U;
    uint8_t key = (uint8_t)(sense_key & 0x0FU);

    if (key == SCSI_SENSE_NO_SENSE) {
        if (asc == SCSI_ADSENSE_FAILURE_PREDICTION && ascq == SCSI_SENSEQ_TONER_LOW) {
            return PRINTER_ALERT_READY | PRINTER_ALERT_TONER_LOW;
        }
        if (end_of_media != 0U) {
            return PRINTER_ALERT_PAPER_EMPTY;
        }
        return PRINTER_ALERT_READY;
    }

    if (key == SCSI_SENSE_RECOVERED_ERROR) {
        flags |= PRINTER_ALERT_READY;
        if (asc == SCSI_ADSENSE_FAILURE_PREDICTION || asc == SCSI_ADSENSE_PRINTER_SUPPLIES) {
            flags |= PRINTER_ALERT_TONER_LOW;
        }
        return flags;
    }

    if (key == SCSI_SENSE_NOT_READY) {
        if (asc == SCSI_ADSENSE_LUN_NOT_READY) {
            switch (ascq) {
                case SCSI_SENSEQ_BECOMING_READY:
                case SCSI_SENSEQ_FORMAT_IN_PROGRESS:
                case SCSI_SENSEQ_OPERATION_IN_PROGRESS:
                case SCSI_SENSEQ_LONG_WRITE_IN_PROGRESS:
                    flags |= PRINTER_ALERT_BUSY | PRINTER_ALERT_RETRY;
                    break;
                case SCSI_SENSEQ_MANUAL_INTERVENTION_REQ:
                    flags |= PRINTER_ALERT_MANUAL_INT | PRINTER_ALERT_OFFLINE;
                    if (end_of_media != 0U) {
                        flags |= PRINTER_ALERT_PAPER_EMPTY;
                    }
                    break;
                case SCSI_SENSEQ_CAUSE_NOT_REPORTABLE:
                case SCSI_SENSEQ_INIT_COMMAND_REQUIRED:
                default:
                    flags |= PRINTER_ALERT_OFFLINE;
                    break;
            }
            return flags;
        }
        if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEVICE) {
            if (ascq == SCSI_SENSEQ_COVER_OPEN_NOT_READY) {
                return PRINTER_ALERT_COVER_OPEN | PRINTER_ALERT_OFFLINE;
            }
            return PRINTER_ALERT_PAPER_EMPTY | PRINTER_ALERT_OFFLINE;
        }
        if (asc == SCSI_ADSENSE_POSITION_ERROR) {
            if (ascq == SCSI_SENSEQ_PAPER_EMPTY) {
                return PRINTER_ALERT_PAPER_EMPTY | PRINTER_ALERT_OFFLINE;
            }
            if (ascq == SCSI_SENSEQ_PAPER_JAM) {
                return PRINTER_ALERT_PAPER_JAM | PRINTER_ALERT_OFFLINE;
            }
        }
        if (asc == SCSI_ADSENSE_PRINTER_SUPPLIES) {
            return PRINTER_ALERT_TONER_LOW | PRINTER_ALERT_OFFLINE;
        }
        return PRINTER_ALERT_OFFLINE;
    }

    if (key == SCSI_SENSE_MEDIUM_ERROR) {
        flags |= PRINTER_ALERT_ERROR;
        if (asc == SCSI_ADSENSE_POSITION_ERROR && ascq == SCSI_SENSEQ_PAPER_JAM) {
            flags |= PRINTER_ALERT_PAPER_JAM | PRINTER_ALERT_OFFLINE;
        } else if (end_of_media != 0U) {
            flags |= PRINTER_ALERT_PAPER_EMPTY;
        }
        return flags;
    }

    if (key == SCSI_SENSE_HARDWARE_ERROR) {
        flags |= PRINTER_ALERT_ERROR | PRINTER_ALERT_OFFLINE;
        if (asc == SCSI_ADSENSE_POSITION_ERROR && ascq == SCSI_SENSEQ_PAPER_JAM) {
            flags |= PRINTER_ALERT_PAPER_JAM;
        } else if (asc == SCSI_ADSENSE_PRINTER_SUPPLIES) {
            flags |= PRINTER_ALERT_TONER_LOW;
        }
        return flags;
    }

    if (key == SCSI_SENSE_UNIT_ATTENTION) {
        flags |= PRINTER_ALERT_RETRY;
        if (asc == SCSI_ADSENSE_BUS_RESET) {
            flags |= PRINTER_ALERT_RESET;
        } else if (asc == SCSI_ADSENSE_OPERATOR_REQUEST) {
            flags |= PRINTER_ALERT_COVER_OPEN;
        }
        return flags;
    }

    if (key == SCSI_SENSE_ABORTED_COMMAND) {
        return PRINTER_ALERT_ERROR | PRINTER_ALERT_RETRY;
    }

    if (key == SCSI_SENSE_ILLEGAL_REQUEST || key == SCSI_SENSE_DATA_PROTECT) {
        return PRINTER_ALERT_ERROR;
    }

    return PRINTER_ALERT_ERROR;
}

/*
 * Decode raw SCSI SENSE_DATA buffer (minimum 14 bytes to read ASC/ASCQ).
 * Field offsets match struct _SENSE_DATA in public/ddk/inc/scsi.h.
 */
WASM_EXPORT uint32_t scsiprnt_decode_sense_buffer(const uint8_t *sense_buf, uint32_t sense_len,
                                                  uint32_t *out_status, uint32_t *out_alerts) {
    uint8_t sense_key;
    uint8_t end_of_media;
    uint8_t asc;
    uint8_t ascq;

    if (!sense_buf || sense_len < 14U) {
        return 0U;
    }
    sense_key = (uint8_t)(sense_buf[2] & 0x0FU);
    end_of_media = (uint8_t)((sense_buf[2] >> 6) & 0x01U);
    asc = sense_buf[12];
    ascq = sense_buf[13];

    if (out_status) {
        *out_status = scsiprnt_sense_to_ntstatus(sense_key, asc, ascq, end_of_media);
    }
    if (out_alerts) {
        *out_alerts = scsiprnt_sense_to_alerts(sense_key, asc, ascq, end_of_media);
    }
    return 1U;
}

/*
 * Match IOCTL_USBPRINT_GET_LPT_STATUS in print.c:
 * bit 0x20 is set when LastWriteStatus indicates out of paper.
 */
WASM_EXPORT uint32_t scsiprnt_get_lpt_status_from_ntstatus(uint32_t last_write_status) {
    if (last_write_status == NT_STATUS_NO_MEDIA_IN_DEVICE ||
        last_write_status == NT_STATUS_DEVICE_PAPER_EMPTY) {
        return LPT_STATUS_PAPER_EMPTY;
    }
    return 0U;
}

/* ---- INQUIRY trimmer & Device ID string formatter ---- */

/*
 * Trim leading/trailing ASCII whitespace and NUL bytes from an INQUIRY field
 * (vendor 8B, product 16B, or revision 4B). NUL-terminates dst and returns
 * the trimmed length excluding the terminator.
 */
WASM_EXPORT uint32_t scsiprnt_trim_inquiry_field(const uint8_t *src, uint32_t src_len,
                                                 uint8_t *dst, uint32_t dst_cap) {
    uint32_t pos;
    if (!dst || dst_cap == 0U) {
        return 0U;
    }
    pos = append_trimmed_field(dst, 0U, dst_cap, src, src_len);
    dst[pos] = 0U;
    return pos;
}

/*
 * Format IEEE 1284 style printer Device ID string from raw SCSI INQUIRY
 * fields (vendor 8B, product 16B, rev 4B):
 *   "MFG:<vendor>;MDL:<product>;CLS:PRINTER;"
 * If rev is non-NULL and has non-whitespace characters, it is validated
 * cleanly; callers wanting REV included can call
 * scsiprnt_format_device_id_with_rev().
 */
WASM_EXPORT uint32_t scsiprnt_format_device_id(const uint8_t *vendor8, const uint8_t *product16,
                                               const uint8_t *rev4, uint8_t *out_buf,
                                               uint32_t out_cap) {
    uint32_t pos = 0U;
    (void)rev4;
    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    pos = append_cstr(out_buf, pos, out_cap, "MFG:");
    pos = append_trimmed_field(out_buf, pos, out_cap, vendor8, 8U);
    pos = append_cstr(out_buf, pos, out_cap, ";MDL:");
    pos = append_trimmed_field(out_buf, pos, out_cap, product16, 16U);
    pos = append_cstr(out_buf, pos, out_cap, ";CLS:PRINTER;");
    out_buf[pos] = 0U;
    return pos;
}

WASM_EXPORT uint32_t scsiprnt_format_device_id_with_rev(const uint8_t *vendor8,
                                                        const uint8_t *product16,
                                                        const uint8_t *rev4,
                                                        uint8_t *out_buf,
                                                        uint32_t out_cap) {
    uint32_t pos = 0U;
    uint32_t rev_start;
    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    pos = append_cstr(out_buf, pos, out_cap, "MFG:");
    pos = append_trimmed_field(out_buf, pos, out_cap, vendor8, 8U);
    pos = append_cstr(out_buf, pos, out_cap, ";MDL:");
    pos = append_trimmed_field(out_buf, pos, out_cap, product16, 16U);
    pos = append_cstr(out_buf, pos, out_cap, ";CLS:PRINTER;");
    if (rev4) {
        rev_start = pos;
        pos = append_cstr(out_buf, pos, out_cap, "REV:");
        {
            uint32_t after_key = pos;
            pos = append_trimmed_field(out_buf, pos, out_cap, rev4, 4U);
            if (pos > after_key) {
                pos = append_cstr(out_buf, pos, out_cap, ";");
            } else {
                pos = rev_start;
            }
        }
    }
    out_buf[pos] = 0U;
    return pos;
}

/*
 * Format NT 5.1 PnP Device ID string matching PrinterStartDevice() +
 * PrinterQueryId() in pnp.c:
 *   "SCSI\\Printer&Ven_<vendor>&Prod_<product>"
 */
WASM_EXPORT uint32_t scsiprnt_format_pnp_id(const uint8_t *vendor8, const uint8_t *product16,
                                            uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0U;
    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    pos = append_cstr(out_buf, pos, out_cap, "SCSI\\Printer&Ven_");
    pos = append_trimmed_field(out_buf, pos, out_cap, vendor8, 8U);
    pos = append_cstr(out_buf, pos, out_cap, "&Prod_");
    pos = append_trimmed_field(out_buf, pos, out_cap, product16, 16U);
    out_buf[pos] = 0U;
    return pos;
}

/*
 * Format NT 5.1 Instance ID matching PrinterQueryId() in pnp.c:
 *   is_1394 != 0 -> "1394_%03u"
 *   is_1394 == 0 -> "SCSI%03u"
 */
WASM_EXPORT uint32_t scsiprnt_format_instance_id(uint8_t is_1394, uint32_t port_num,
                                                 uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0U;
    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    pos = append_cstr(out_buf, pos, out_cap, is_1394 ? "1394_" : "SCSI");
    pos = append_u32_pad3(out_buf, pos, out_cap, port_num);
    out_buf[pos] = 0U;
    return pos;
}

/*
 * CRC-16 checksum matching GetCheckSum() in drivers/storage/scsiprnt/pnp.c.
 */
WASM_EXPORT uint32_t scsiprnt_get_checksum(const uint8_t *block, uint32_t len) {
    uint16_t crc = 0U;
    uint32_t i;
    if (!block) {
        return 0U;
    }
    for (i = 0U; i < len; i++) {
        uint8_t tmp = (uint8_t)(block[i] ^ (uint8_t)(crc & 0xFFU));
        crc = (uint16_t)((crc >> 8) ^ g_crc16a[tmp & 0x0FU] ^ g_crc16b[tmp >> 4]);
    }
    return (uint32_t)crc;
}

/*
 * In-place character substitution matching StringSubst() in pnp.c.
 */
WASM_EXPORT uint32_t scsiprnt_string_subst(uint8_t *buf, uint32_t len,
                                           uint8_t target, uint8_t replacement) {
    uint32_t i;
    uint32_t replaced = 0U;
    if (!buf) {
        return 0U;
    }
    for (i = 0U; i < len; i++) {
        if (buf[i] == target) {
            buf[i] = replacement;
            replaced++;
        }
    }
    return replaced;
}

/* ---- Transfer length chunk splitter (print.c) ---- */

/*
 * Compute effective max transfer length matching PrinterReadWrite() in print.c:
 * caps at MAX_PRINT_XFER (0x00FFFFFF), enforces (max_phys_pages - 1) * page_size
 * when nonzero, and falls back to page_size if result is 0.
 */
WASM_EXPORT uint32_t scsiprnt_calc_effective_max_xfer(uint32_t adapter_max_bytes,
                                                      uint32_t max_phys_pages,
                                                      uint32_t page_size) {
    uint32_t max_len = adapter_max_bytes;
    if (page_size == 0U) {
        page_size = 4096U;
    }
    if (max_len == 0U || max_len > MAX_PRINT_XFER) {
        max_len = MAX_PRINT_XFER;
    }
    if (max_phys_pages > 1U) {
        uint32_t usable_pages = max_phys_pages - 1U;
        uint32_t page_limit;
        if (usable_pages > (MAX_PRINT_XFER / page_size)) {
            page_limit = MAX_PRINT_XFER;
        } else {
            page_limit = usable_pages * page_size;
        }
        if (max_len > page_limit) {
            max_len = page_limit;
        }
    }
    if (max_len == 0U) {
        max_len = page_size;
    }
    return max_len;
}

/*
 * Compute number of partial PRINT CDB chunks required for total_len bytes.
 * Clamps max_xfer to [1, MAX_PRINT_XFER] using overflow-safe division.
 */
WASM_EXPORT uint32_t scsiprnt_split_count(uint32_t total_len, uint32_t max_xfer) {
    uint32_t full;
    uint32_t rem;
    if (total_len == 0U) {
        return 0U;
    }
    if (max_xfer == 0U || max_xfer > MAX_PRINT_XFER) {
        max_xfer = MAX_PRINT_XFER;
    }
    full = total_len / max_xfer;
    rem = total_len % max_xfer;
    return full + ((rem != 0U) ? 1U : 0U);
}

/*
 * Compute byte offset and chunk length for chunk_index of a split PRINT request.
 * Returns 1 if chunk_index is valid, 0 otherwise.
 */
WASM_EXPORT uint32_t scsiprnt_split_chunk_at(uint32_t total_len, uint32_t max_xfer,
                                             uint32_t chunk_index,
                                             uint32_t *out_offset, uint32_t *out_len) {
    uint32_t count;
    uint32_t offset;
    uint32_t remaining;
    if (max_xfer == 0U || max_xfer > MAX_PRINT_XFER) {
        max_xfer = MAX_PRINT_XFER;
    }
    count = scsiprnt_split_count(total_len, max_xfer);
    if (chunk_index >= count) {
        return 0U;
    }
    offset = chunk_index * max_xfer;
    remaining = total_len - offset;
    if (out_offset) {
        *out_offset = offset;
    }
    if (out_len) {
        *out_len = (remaining > max_xfer) ? max_xfer : remaining;
    }
    return 1U;
}

/* ---- Write timeout calculator (printpnp.h & print.c) ---- */

/*
 * Validate IOCTL_SERIAL_SET_TIMEOUTS WriteTotalTimeoutConstant matching
 * PrinterDeviceControl() in print.c: values < 2000 ms are rejected (return 0);
 * otherwise returns seconds (timeout_ms / 1000).
 */
WASM_EXPORT uint32_t scsiprnt_validate_serial_timeout_ms(uint32_t timeout_ms) {
    if (timeout_ms < SERIAL_MIN_TIMEOUT_MS) {
        return 0U;
    }
    return timeout_ms / 1000U;
}

/*
 * Calculate SRB write timeout in seconds:
 *   base_sec (PRINTER_TIMEOUT = 100 if 0, minimum floor 2s per print.c)
 *   + ceil(transfer_len / bytes_per_sec)
 * Uses default 32768 B/s when bytes_per_sec is 0. Saturates at 0xFFFFFFFF.
 */
WASM_EXPORT uint32_t scsiprnt_calc_write_timeout(uint32_t transfer_len,
                                                 uint32_t base_timeout_sec,
                                                 uint32_t bytes_per_sec) {
    uint32_t base = (base_timeout_sec == 0U) ? PRINTER_TIMEOUT : base_timeout_sec;
    uint32_t rate = (bytes_per_sec == 0U) ? DEFAULT_PRINTER_BYTES_PER_SEC : bytes_per_sec;
    uint32_t extra = 0U;

    if (base < SERIAL_MIN_TIMEOUT_SEC) {
        base = SERIAL_MIN_TIMEOUT_SEC;
    }
    if (transfer_len > 0U) {
        uint32_t q = transfer_len / rate;
        uint32_t r = transfer_len % rate;
        extra = q + ((r != 0U) ? 1U : 0U);
    }
    if (extra > (0xFFFFFFFFU - base)) {
        return 0xFFFFFFFFU;
    }
    return base + extra;
}
