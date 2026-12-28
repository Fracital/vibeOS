/*
 * NT 5.1 (Windows XP SP1) CD Changer Driver (changer.sys /
 * drivers/storage/changer) element address/status helpers, MOVE_MEDIUM /
 * EXCHANGE_MEDIUM / INITIALIZE_ELEMENT_STATUS / READ_ELEMENT_STATUS CDB
 * builders and decoders, element status descriptor codec, in-memory
 * slot/drive/transport tracker, sense-to-NTSTATUS mapping, and
 * IOCTL_CHANGER_* classifier ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/changer/cdchgr.h:
 *       CDCHGR_TIMEOUT (30), MAX_INQUIRY_DATA (252),
 *       SLOT_STATE_NOT_INITIALIZED (0x80000000),
 *       ATAPI_25 (1), TORISAN (2), ALPS_25 (3), NEC_SCSI (4), PNR_SCSI (5).
 *   - drivers/storage/changer/cdchgr.c:
 *       DriverEntry, ChangerStartDevice inquiry / mechanism status handling.
 *   - drivers/storage/changer/ioctl.c:
 *       ChgrIoctl(), ChgrGetParameters(), ChgrMoveMedium(),
 *       InvalidElement(), MapSenseInfo().
 *   - public/ddk/inc/ntddchgr.h and public/sdk/inc/winioctl.h:
 *       IOCTL_CHANGER_BASE (FILE_DEVICE_CHANGER = 0x30),
 *       IOCTL_CHANGER_* control codes (functions 0x0000..0x000B),
 *       ELEMENT_TYPE enum (AllElements..ChangerMaxElement),
 *       ELEMENT_STATUS_* flag bits.
 *   - public/ddk/inc/scsi.h:
 *       SCSIOP_INIT_ELEMENT_STATUS (0x07), SCSIOP_MOVE_MEDIUM (0xA5),
 *       SCSIOP_EXCHANGE_MEDIUM (0xA6), SCSIOP_READ_ELEMENT_STATUS (0xB8),
 *       SCSI_SENSE_*, SCSI_ADSENSE_*, SCSI_SENSEQ_*, and CDB layouts.
 *   - drivers/storage/mcd/class/mcdw2k.h:
 *       ELEMENT_STATUS_HEADER (8 bytes), ELEMENT_STATUS_PAGE (8 bytes),
 *       ELEMENT_DESCRIPTOR (12 bytes base wire layout).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SOURCE_ELEMENT_EMPTY (0xC0000283),
 *       STATUS_DESTINATION_ELEMENT_FULL (0xC0000284),
 *       STATUS_ILLEGAL_ELEMENT_ADDRESS (0xC0000285), and sense NTSTATUS codes.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported parameters use uint8_t/uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (cdchgr.h) ---- */

#define CDCHGR_TIMEOUT               30U
#define MAX_INQUIRY_DATA             252U
#define SLOT_STATE_NOT_INITIALIZED   0x80000000U

#define CHGR_DEVTYPE_ATAPI_25        0x0001U
#define CHGR_DEVTYPE_TORISAN         0x0002U
#define CHGR_DEVTYPE_ALPS_25         0x0003U
#define CHGR_DEVTYPE_NEC_SCSI        0x0004U
#define CHGR_DEVTYPE_PNR_SCSI        0x0005U

/* ---- ELEMENT_TYPE enum (ntddchgr.h / winioctl.h) ---- */

#define ELEM_ALL_ELEMENTS            0U
#define ELEM_CHANGER_TRANSPORT       1U
#define ELEM_CHANGER_SLOT            2U
#define ELEM_CHANGER_IEPORT          3U
#define ELEM_CHANGER_DRIVE           4U
#define ELEM_CHANGER_DOOR            5U
#define ELEM_CHANGER_KEYPAD          6U
#define ELEM_CHANGER_MAX             7U

/* ---- SCSI opcodes (scsi.h) ---- */

#define SCSIOP_INIT_ELEMENT_STATUS   0x07U
#define SCSIOP_MOVE_MEDIUM           0xA5U
#define SCSIOP_EXCHANGE_MEDIUM       0xA6U
#define SCSIOP_READ_ELEMENT_STATUS   0xB8U

/* ---- CDB sizes ---- */

#define CDB6_LEN                     6U
#define CDB12_LEN                    12U
#define ELEM_STATUS_HEADER_LEN       8U
#define ELEM_STATUS_PAGE_LEN         8U
#define ELEM_DESCRIPTOR_LEN          12U

/* ---- ELEMENT_STATUS_* flags (ntddchgr.h) ---- */

#define ELEMENT_STATUS_FULL          0x00000001U
#define ELEMENT_STATUS_IMPEXP        0x00000002U
#define ELEMENT_STATUS_EXCEPT        0x00000004U
#define ELEMENT_STATUS_ACCESS        0x00000008U
#define ELEMENT_STATUS_EXENAB        0x00000010U
#define ELEMENT_STATUS_INENAB        0x00000020U
#define ELEMENT_STATUS_PRODUCT_DATA  0x00000040U
#define ELEMENT_STATUS_LUN_VALID     0x00001000U
#define ELEMENT_STATUS_ID_VALID      0x00002000U
#define ELEMENT_STATUS_NOT_BUS       0x00008000U
#define ELEMENT_STATUS_INVERT        0x00400000U
#define ELEMENT_STATUS_SVALID        0x00800000U
#define ELEMENT_STATUS_PVOLTAG       0x10000000U
#define ELEMENT_STATUS_AVOLTAG       0x20000000U

/* ---- IOCTL_CHANGER_* definitions (ntddchgr.h / devioctl.h) ---- */

#define FILE_DEVICE_CHANGER          0x00000030U
#define IOCTL_CHANGER_BASE           FILE_DEVICE_CHANGER
#define METHOD_BUFFERED              0U
#define FILE_READ_ACCESS             1U
#define FILE_WRITE_ACCESS            2U

#define CHGR_CTL_CODE(func, method, access) \
    (((IOCTL_CHANGER_BASE) << 16) | ((access) << 14) | ((func) << 2) | (method))

#define IOCTL_CHANGER_GET_PARAMETERS \
    CHGR_CTL_CODE(0x0000U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_GET_STATUS \
    CHGR_CTL_CODE(0x0001U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_GET_PRODUCT_DATA \
    CHGR_CTL_CODE(0x0002U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_SET_ACCESS \
    CHGR_CTL_CODE(0x0004U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_CHANGER_GET_ELEMENT_STATUS \
    CHGR_CTL_CODE(0x0005U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_CHANGER_INITIALIZE_ELEMENT_STATUS \
    CHGR_CTL_CODE(0x0006U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_SET_POSITION \
    CHGR_CTL_CODE(0x0007U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_EXCHANGE_MEDIUM \
    CHGR_CTL_CODE(0x0008U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_MOVE_MEDIUM \
    CHGR_CTL_CODE(0x0009U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_REINITIALIZE_TRANSPORT \
    CHGR_CTL_CODE(0x000AU, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_CHANGER_QUERY_VOLUME_TAGS \
    CHGR_CTL_CODE(0x000BU, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)

/* ---- NTSTATUS codes (ntstatus.h) ---- */

#define STATUS_SUCCESS                   0x00000000U
#define STATUS_VERIFY_REQUIRED           0x80000016U
#define STATUS_MEDIA_CHANGED             0x8000001CU
#define STATUS_INVALID_PARAMETER         0xC000000DU
#define STATUS_NO_SUCH_DEVICE            0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST    0xC0000010U
#define STATUS_NO_MEDIA_IN_DEVICE        0xC0000013U
#define STATUS_NONEXISTENT_SECTOR        0xC0000015U
#define STATUS_DEVICE_DATA_ERROR         0xC000009CU
#define STATUS_MEDIA_WRITE_PROTECTED     0xC00000A2U
#define STATUS_DEVICE_NOT_READY          0xC00000A3U
#define STATUS_INVALID_BLOCK_LENGTH      0xC0000173U
#define STATUS_IO_DEVICE_ERROR           0xC0000185U
#define STATUS_SOURCE_ELEMENT_EMPTY      0xC0000283U
#define STATUS_DESTINATION_ELEMENT_FULL  0xC0000284U
#define STATUS_ILLEGAL_ELEMENT_ADDRESS   0xC0000285U

/* ---- SCSI Sense codes (scsi.h) ---- */

#define SCSI_SENSE_NO_SENSE              0x00U
#define SCSI_SENSE_RECOVERED_ERROR       0x01U
#define SCSI_SENSE_NOT_READY             0x02U
#define SCSI_SENSE_MEDIUM_ERROR          0x03U
#define SCSI_SENSE_HARDWARE_ERROR        0x04U
#define SCSI_SENSE_ILLEGAL_REQUEST       0x05U
#define SCSI_SENSE_UNIT_ATTENTION        0x06U
#define SCSI_SENSE_DATA_PROTECT          0x07U
#define SCSI_SENSE_ABORTED_COMMAND       0x0BU

#define SCSI_ADSENSE_LUN_NOT_READY       0x04U
#define SCSI_ADSENSE_ILLEGAL_BLOCK       0x21U
#define SCSI_ADSENSE_INVALID_LUN         0x25U
#define SCSI_ADSENSE_NO_MEDIA_IN_DEVICE  0x3AU
#define SCSI_SENSEQ_MANUAL_INTERVENTION  0x03U

/* ---- In-memory tracker limits ---- */

#define MAX_TRACKER_SLOTS                32U
#define MAX_TRACKER_DRIVES               4U
#define MAX_TRACKER_TRANSPORTS           1U
#define MAX_TRACKER_IEPORTS              4U

#define SCRATCH_BUF_SIZE                 512U

/* ---- Static helpers (no libc memcpy/memset) ---- */

static void chgr_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be24(const uint8_t *p) {
    return ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | (uint32_t)p[2];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFU);
    p[1] = (uint8_t)(v & 0xFFU);
}

static void write_be24(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 16) & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)(v & 0xFFU);
}

/* ---- Module state ---- */

static uint8_t g_scratch[SCRATCH_BUF_SIZE];

typedef struct {
    uint32_t first_transport;
    uint32_t count_transport;
    uint32_t first_slot;
    uint32_t count_slot;
    uint32_t first_ieport;
    uint32_t count_ieport;
    uint32_t first_drive;
    uint32_t count_drive;
} ChangerAddrMap;

/*
 * Default address layout mirrors ChgrGetParameters() in
 * drivers/storage/changer/ioctl.c: transport=0 (1), slot=1..N (default 32),
 * ieport=0 (0), drive=0 (1). Callers can override via
 * changer_configure_address_map().
 */
static ChangerAddrMap g_addr_map = {
    0U, 1U,     /* transport */
    1U, 32U,    /* slot */
    0U, 0U,     /* ieport */
    0U, 1U      /* drive */
};

typedef struct {
    uint32_t flags;
    uint32_t media_id;
    uint32_t src_type;
    uint32_t src_idx;
    uint8_t  asc;
    uint8_t  ascq;
    uint8_t  pad0;
    uint8_t  pad1;
} ChangerElemState;

static ChangerElemState g_transports[MAX_TRACKER_TRANSPORTS];
static ChangerElemState g_slots[MAX_TRACKER_SLOTS];
static ChangerElemState g_drives[MAX_TRACKER_DRIVES];
static uint32_t g_tracker_slots = 0U;
static uint32_t g_tracker_drives = 0U;
static uint32_t g_tracker_initialized = 0U;

static void clear_elem_state(ChangerElemState *e) {
    e->flags = ELEMENT_STATUS_ACCESS;
    e->media_id = 0U;
    e->src_type = ELEM_ALL_ELEMENTS;
    e->src_idx = 0U;
    e->asc = 0U;
    e->ascq = 0U;
    e->pad0 = 0U;
    e->pad1 = 0U;
}

static ChangerElemState *get_elem_state(uint32_t elem_type, uint32_t idx) {
    if (!g_tracker_initialized) {
        return (ChangerElemState *)0;
    }
    if (elem_type == ELEM_CHANGER_SLOT) {
        if (idx >= g_tracker_slots) {
            return (ChangerElemState *)0;
        }
        return &g_slots[idx];
    }
    if (elem_type == ELEM_CHANGER_DRIVE) {
        if (idx >= g_tracker_drives) {
            return (ChangerElemState *)0;
        }
        return &g_drives[idx];
    }
    if (elem_type == ELEM_CHANGER_TRANSPORT) {
        if (idx >= MAX_TRACKER_TRANSPORTS) {
            return (ChangerElemState *)0;
        }
        return &g_transports[idx];
    }
    return (ChangerElemState *)0;
}

/* ---- Scratch buffer access ---- */

WASM_EXPORT uint32_t changer_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t changer_get_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* ---- ELEMENT_TYPE classifier & address translation ---- */

WASM_EXPORT uint32_t changer_element_type_valid(uint32_t elem_type) {
    return (elem_type < ELEM_CHANGER_MAX) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_element_type_is_scsi(uint32_t elem_type) {
    /*
     * ntddchgr.h / winioctl.h: AllElements(0), ChangerTransport(1),
     * ChangerSlot(2), ChangerIEPort(3), ChangerDrive(4) are SCSI-defined.
     * ChangerDoor(5) and ChangerKeypad(6) are NT front-panel extensions.
     */
    return (elem_type <= ELEM_CHANGER_DRIVE) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_element_type_is_movable(uint32_t elem_type) {
    return (elem_type >= ELEM_CHANGER_TRANSPORT && elem_type <= ELEM_CHANGER_DRIVE) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_configure_address_map(
    uint32_t first_transport,
    uint32_t count_transport,
    uint32_t first_slot,
    uint32_t count_slot,
    uint32_t first_ieport,
    uint32_t count_ieport,
    uint32_t first_drive,
    uint32_t count_drive
) {
    g_addr_map.first_transport = first_transport & 0xFFFFU;
    g_addr_map.count_transport = count_transport & 0xFFFFU;
    g_addr_map.first_slot = first_slot & 0xFFFFU;
    g_addr_map.count_slot = count_slot & 0xFFFFU;
    g_addr_map.first_ieport = first_ieport & 0xFFFFU;
    g_addr_map.count_ieport = count_ieport & 0xFFFFU;
    g_addr_map.first_drive = first_drive & 0xFFFFU;
    g_addr_map.count_drive = count_drive & 0xFFFFU;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_element_to_device_addr(uint32_t elem_type, uint32_t zero_based_addr) {
    if (elem_type == ELEM_CHANGER_TRANSPORT) {
        if (zero_based_addr >= g_addr_map.count_transport) {
            return 0xFFFFFFFFU;
        }
        return (g_addr_map.first_transport + zero_based_addr) & 0xFFFFU;
    }
    if (elem_type == ELEM_CHANGER_SLOT) {
        if (zero_based_addr >= g_addr_map.count_slot) {
            return 0xFFFFFFFFU;
        }
        return (g_addr_map.first_slot + zero_based_addr) & 0xFFFFU;
    }
    if (elem_type == ELEM_CHANGER_IEPORT) {
        if (zero_based_addr >= g_addr_map.count_ieport) {
            return 0xFFFFFFFFU;
        }
        return (g_addr_map.first_ieport + zero_based_addr) & 0xFFFFU;
    }
    if (elem_type == ELEM_CHANGER_DRIVE) {
        if (zero_based_addr >= g_addr_map.count_drive) {
            return 0xFFFFFFFFU;
        }
        return (g_addr_map.first_drive + zero_based_addr) & 0xFFFFU;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t changer_element_from_device_addr(uint32_t elem_type, uint32_t device_addr) {
    if (elem_type == ELEM_CHANGER_TRANSPORT) {
        if (device_addr < g_addr_map.first_transport) {
            return 0xFFFFFFFFU;
        }
        if ((device_addr - g_addr_map.first_transport) >= g_addr_map.count_transport) {
            return 0xFFFFFFFFU;
        }
        return device_addr - g_addr_map.first_transport;
    }
    if (elem_type == ELEM_CHANGER_SLOT) {
        if (device_addr < g_addr_map.first_slot) {
            return 0xFFFFFFFFU;
        }
        if ((device_addr - g_addr_map.first_slot) >= g_addr_map.count_slot) {
            return 0xFFFFFFFFU;
        }
        return device_addr - g_addr_map.first_slot;
    }
    if (elem_type == ELEM_CHANGER_IEPORT) {
        if (device_addr < g_addr_map.first_ieport) {
            return 0xFFFFFFFFU;
        }
        if ((device_addr - g_addr_map.first_ieport) >= g_addr_map.count_ieport) {
            return 0xFFFFFFFFU;
        }
        return device_addr - g_addr_map.first_ieport;
    }
    if (elem_type == ELEM_CHANGER_DRIVE) {
        if (device_addr < g_addr_map.first_drive) {
            return 0xFFFFFFFFU;
        }
        if ((device_addr - g_addr_map.first_drive) >= g_addr_map.count_drive) {
            return 0xFFFFFFFFU;
        }
        return device_addr - g_addr_map.first_drive;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t changer_address_to_type(uint32_t device_addr) {
    if (g_addr_map.count_transport > 0U &&
        device_addr >= g_addr_map.first_transport &&
        device_addr < (g_addr_map.first_transport + g_addr_map.count_transport)) {
        return ELEM_CHANGER_TRANSPORT;
    }
    if (g_addr_map.count_slot > 0U &&
        device_addr >= g_addr_map.first_slot &&
        device_addr < (g_addr_map.first_slot + g_addr_map.count_slot)) {
        return ELEM_CHANGER_SLOT;
    }
    if (g_addr_map.count_ieport > 0U &&
        device_addr >= g_addr_map.first_ieport &&
        device_addr < (g_addr_map.first_ieport + g_addr_map.count_ieport)) {
        return ELEM_CHANGER_IEPORT;
    }
    if (g_addr_map.count_drive > 0U &&
        device_addr >= g_addr_map.first_drive &&
        device_addr < (g_addr_map.first_drive + g_addr_map.count_drive)) {
        return ELEM_CHANGER_DRIVE;
    }
    return ELEM_CHANGER_MAX;
}

/*
 * Mirrors InvalidElement() in drivers/storage/changer/ioctl.c.
 * Returns 1 if element type/address is invalid for the given slot count
 * (single transport 0 and single drive 0, matching cdchgr.sys).
 */
WASM_EXPORT uint32_t changer_invalid_element(
    uint32_t num_slots,
    uint32_t elem_type,
    uint32_t zero_based_addr
) {
    if (elem_type == ELEM_CHANGER_SLOT) {
        return (zero_based_addr >= num_slots) ? 1U : 0U;
    }
    if (elem_type == ELEM_CHANGER_DRIVE) {
        return (zero_based_addr != 0U) ? 1U : 0U;
    }
    if (elem_type == ELEM_CHANGER_TRANSPORT) {
        return (zero_based_addr != 0U) ? 1U : 0U;
    }
    return 1U;
}

/* ---- SCSI CDB builders and decoders (scsi.h) ---- */

/*
 * 12-byte MOVE_MEDIUM (0xA5) CDB builder (scsi.h struct _MOVE_MEDIUM).
 * Byte 0: OperationCode (0xA5)
 * Byte 1: [7:5] LogicalUnitNumber, [4:0] Reserved
 * Bytes 2-3: TransportElementAddress (BE16)
 * Bytes 4-5: SourceElementAddress (BE16)
 * Bytes 6-7: DestinationElementAddress (BE16)
 * Bytes 8-9: Reserved
 * Byte 10: [0] Flip, [7:1] Reserved
 * Byte 11: Control
 */
WASM_EXPORT uint32_t changer_build_move_medium_cdb(
    uint8_t *out,
    uint32_t transport_addr,
    uint32_t src_addr,
    uint32_t dst_addr,
    uint8_t flip,
    uint8_t lun,
    uint8_t control
) {
    if (!out) {
        return 0U;
    }
    chgr_zero(out, CDB12_LEN);
    out[0] = (uint8_t)SCSIOP_MOVE_MEDIUM;
    out[1] = (uint8_t)((lun & 0x07U) << 5);
    write_be16(&out[2], transport_addr);
    write_be16(&out[4], src_addr);
    write_be16(&out[6], dst_addr);
    out[10] = (uint8_t)(flip & 0x01U);
    out[11] = control;
    return CDB12_LEN;
}

WASM_EXPORT uint32_t changer_decode_move_medium_cdb(
    const uint8_t *cdb,
    uint32_t *out_transport,
    uint32_t *out_src,
    uint32_t *out_dst,
    uint32_t *out_flip,
    uint32_t *out_lun
) {
    if (!cdb || cdb[0] != (uint8_t)SCSIOP_MOVE_MEDIUM) {
        return 0U;
    }
    if (out_transport) {
        *out_transport = read_be16(&cdb[2]);
    }
    if (out_src) {
        *out_src = read_be16(&cdb[4]);
    }
    if (out_dst) {
        *out_dst = read_be16(&cdb[6]);
    }
    if (out_flip) {
        *out_flip = (uint32_t)(cdb[10] & 0x01U);
    }
    if (out_lun) {
        *out_lun = (uint32_t)((cdb[1] >> 5) & 0x07U);
    }
    return 1U;
}

/*
 * 12-byte EXCHANGE_MEDIUM (0xA6) CDB builder (scsi.h struct _EXCHANGE_MEDIUM).
 * Byte 0: OperationCode (0xA6)
 * Byte 1: [7:5] LogicalUnitNumber, [4:0] Reserved
 * Bytes 2-3: TransportElementAddress (BE16)
 * Bytes 4-5: SourceElementAddress (BE16)
 * Bytes 6-7: Destination1ElementAddress (BE16)
 * Bytes 8-9: Destination2ElementAddress (BE16)
 * Byte 10: [0] Flip1, [1] Flip2, [7:2] Reserved
 * Byte 11: Control
 */
WASM_EXPORT uint32_t changer_build_exchange_medium_cdb(
    uint8_t *out,
    uint32_t transport_addr,
    uint32_t src_addr,
    uint32_t dst1_addr,
    uint32_t dst2_addr,
    uint8_t flip1,
    uint8_t flip2,
    uint8_t lun,
    uint8_t control
) {
    if (!out) {
        return 0U;
    }
    chgr_zero(out, CDB12_LEN);
    out[0] = (uint8_t)SCSIOP_EXCHANGE_MEDIUM;
    out[1] = (uint8_t)((lun & 0x07U) << 5);
    write_be16(&out[2], transport_addr);
    write_be16(&out[4], src_addr);
    write_be16(&out[6], dst1_addr);
    write_be16(&out[8], dst2_addr);
    out[10] = (uint8_t)((flip1 & 0x01U) | ((flip2 & 0x01U) << 1));
    out[11] = control;
    return CDB12_LEN;
}

WASM_EXPORT uint32_t changer_decode_exchange_medium_cdb(
    const uint8_t *cdb,
    uint32_t *out_transport,
    uint32_t *out_src,
    uint32_t *out_dst1,
    uint32_t *out_dst2,
    uint32_t *out_flip_mask,
    uint32_t *out_lun
) {
    if (!cdb || cdb[0] != (uint8_t)SCSIOP_EXCHANGE_MEDIUM) {
        return 0U;
    }
    if (out_transport) {
        *out_transport = read_be16(&cdb[2]);
    }
    if (out_src) {
        *out_src = read_be16(&cdb[4]);
    }
    if (out_dst1) {
        *out_dst1 = read_be16(&cdb[6]);
    }
    if (out_dst2) {
        *out_dst2 = read_be16(&cdb[8]);
    }
    if (out_flip_mask) {
        *out_flip_mask = (uint32_t)(cdb[10] & 0x03U);
    }
    if (out_lun) {
        *out_lun = (uint32_t)((cdb[1] >> 5) & 0x07U);
    }
    return 1U;
}

/*
 * INITIALIZE_ELEMENT_STATUS (0x07) CDB builder
 * (scsi.h struct _INIT_ELEMENT_STATUS, 6 bytes).
 * Byte 0: OperationCode (0x07)
 * Byte 1: [7:5] LogicalUnitNumber, [4:0] Reserved
 * Bytes 2-4: Reserved
 * Byte 5: [0] NoBarCode, [7:1] Reserved
 */
WASM_EXPORT uint32_t changer_build_init_elem_status_cdb(
    uint8_t *out,
    uint8_t lun,
    uint8_t no_barcode
) {
    if (!out) {
        return 0U;
    }
    chgr_zero(out, CDB6_LEN);
    out[0] = (uint8_t)SCSIOP_INIT_ELEMENT_STATUS;
    out[1] = (uint8_t)((lun & 0x07U) << 5);
    out[5] = (uint8_t)(no_barcode & 0x01U);
    return CDB6_LEN;
}

WASM_EXPORT uint32_t changer_decode_init_elem_status_cdb(
    const uint8_t *cdb,
    uint32_t *out_lun,
    uint32_t *out_no_barcode
) {
    if (!cdb || cdb[0] != (uint8_t)SCSIOP_INIT_ELEMENT_STATUS) {
        return 0U;
    }
    if (out_lun) {
        *out_lun = (uint32_t)((cdb[1] >> 5) & 0x07U);
    }
    if (out_no_barcode) {
        *out_no_barcode = (uint32_t)(cdb[5] & 0x01U);
    }
    return 1U;
}

/*
 * 12-byte READ_ELEMENT_STATUS (0xB8) CDB builder
 * (scsi.h struct _READ_ELEMENT_STATUS).
 * Byte 0: OperationCode (0xB8)
 * Byte 1: [7:5] LogicalUnitNumber, [4] VolTag, [3:0] ElementType
 * Bytes 2-3: StartingElementAddress (BE16)
 * Bytes 4-5: NumberOfElements (BE16)
 * Byte 6: Reserved
 * Bytes 7-9: AllocationLength (BE24)
 * Byte 10: Reserved
 * Byte 11: Control
 */
WASM_EXPORT uint32_t changer_build_read_elem_status_cdb(
    uint8_t *out,
    uint8_t elem_type,
    uint8_t vol_tag,
    uint8_t lun,
    uint32_t start_addr,
    uint32_t count,
    uint32_t alloc_len,
    uint8_t control
) {
    if (!out) {
        return 0U;
    }
    chgr_zero(out, CDB12_LEN);
    out[0] = (uint8_t)SCSIOP_READ_ELEMENT_STATUS;
    out[1] = (uint8_t)((elem_type & 0x0FU) | ((vol_tag & 0x01U) << 4) | ((lun & 0x07U) << 5));
    write_be16(&out[2], start_addr);
    write_be16(&out[4], count);
    write_be24(&out[7], alloc_len);
    out[11] = control;
    return CDB12_LEN;
}

WASM_EXPORT uint32_t changer_decode_read_elem_status_cdb(
    const uint8_t *cdb,
    uint32_t *out_elem_type,
    uint32_t *out_vol_tag,
    uint32_t *out_start_addr,
    uint32_t *out_count,
    uint32_t *out_alloc_len
) {
    if (!cdb || cdb[0] != (uint8_t)SCSIOP_READ_ELEMENT_STATUS) {
        return 0U;
    }
    if (out_elem_type) {
        *out_elem_type = (uint32_t)(cdb[1] & 0x0FU);
    }
    if (out_vol_tag) {
        *out_vol_tag = (uint32_t)((cdb[1] >> 4) & 0x01U);
    }
    if (out_start_addr) {
        *out_start_addr = read_be16(&cdb[2]);
    }
    if (out_count) {
        *out_count = read_be16(&cdb[4]);
    }
    if (out_alloc_len) {
        *out_alloc_len = read_be24(&cdb[7]);
    }
    return 1U;
}

/* ---- Element Status header, page, and descriptor codec (mcdw2k.h) ---- */

WASM_EXPORT uint32_t changer_decode_status_header(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_first_addr,
    uint32_t *out_num_elems,
    uint32_t *out_report_bytes
) {
    if (!buf || len < ELEM_STATUS_HEADER_LEN) {
        return 0U;
    }
    if (out_first_addr) {
        *out_first_addr = read_be16(&buf[0]);
    }
    if (out_num_elems) {
        *out_num_elems = read_be16(&buf[2]);
    }
    if (out_report_bytes) {
        *out_report_bytes = read_be24(&buf[5]);
    }
    return 1U;
}

WASM_EXPORT uint32_t changer_decode_status_page(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_elem_type,
    uint32_t *out_vol_flags,
    uint32_t *out_desc_len,
    uint32_t *out_page_bytes
) {
    if (!buf || len < ELEM_STATUS_PAGE_LEN) {
        return 0U;
    }
    if (out_elem_type) {
        *out_elem_type = (uint32_t)(buf[0] & 0x0FU);
    }
    if (out_vol_flags) {
        /* Bit 7 = PVolTag, Bit 6 = AVolTag (mcdw2k.h ELEMENT_STATUS_PAGE). */
        uint32_t vf = 0U;
        if (buf[1] & 0x80U) {
            vf |= ELEMENT_STATUS_PVOLTAG;
        }
        if (buf[1] & 0x40U) {
            vf |= ELEMENT_STATUS_AVOLTAG;
        }
        *out_vol_flags = vf;
    }
    if (out_desc_len) {
        *out_desc_len = read_be16(&buf[2]);
    }
    if (out_page_bytes) {
        *out_page_bytes = read_be24(&buf[5]);
    }
    return 1U;
}

/*
 * Decode 12-byte SCSI ELEMENT_DESCRIPTOR into NT ELEMENT_STATUS_* flags:
 * Byte 0-1: ElementAddress (BE16)
 * Byte 2: [0] Full, [1] ImpExp, [2] Except, [3] Access, [4] ExEnab, [5] InEnab
 * Byte 3: Reserved
 * Byte 4: AdditionalSenseCode (ASC)
 * Byte 5: AdditionalSenseCodeQualifier (ASCQ)
 * Byte 6: [2:0] Lun, [4] LunValid, [5] IdValid, [7] NotThisBus
 * Byte 7: BusAddress (TargetId)
 * Byte 8: Reserved
 * Byte 9: [6] Invert, [7] SValid
 * Byte 10-11: SourceStorageElementAddress (BE16)
 *
 * out_asc_ascq packs (asc << 8) | ascq.
 */
WASM_EXPORT uint32_t changer_decode_element_descriptor(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_elem_addr,
    uint32_t *out_flags,
    uint32_t *out_asc_ascq,
    uint32_t *out_src_addr
) {
    uint32_t flags = 0U;
    uint8_t b2;
    uint8_t b6;
    uint8_t b9;

    if (!buf || len < ELEM_DESCRIPTOR_LEN) {
        return 0U;
    }

    b2 = buf[2];
    if (b2 & 0x01U) flags |= ELEMENT_STATUS_FULL;
    if (b2 & 0x02U) flags |= ELEMENT_STATUS_IMPEXP;
    if (b2 & 0x04U) flags |= ELEMENT_STATUS_EXCEPT;
    if (b2 & 0x08U) flags |= ELEMENT_STATUS_ACCESS;
    if (b2 & 0x10U) flags |= ELEMENT_STATUS_EXENAB;
    if (b2 & 0x20U) flags |= ELEMENT_STATUS_INENAB;

    b6 = buf[6];
    if (b6 & 0x10U) flags |= ELEMENT_STATUS_LUN_VALID;
    if (b6 & 0x20U) flags |= ELEMENT_STATUS_ID_VALID;
    if (b6 & 0x80U) flags |= ELEMENT_STATUS_NOT_BUS;

    b9 = buf[9];
    if (b9 & 0x80U) flags |= ELEMENT_STATUS_SVALID;
    if (b9 & 0x40U) flags |= ELEMENT_STATUS_INVERT;

    if (out_elem_addr) {
        *out_elem_addr = read_be16(&buf[0]);
    }
    if (out_flags) {
        *out_flags = flags;
    }
    if (out_asc_ascq) {
        *out_asc_ascq = ((uint32_t)buf[4] << 8) | (uint32_t)buf[5];
    }
    if (out_src_addr) {
        *out_src_addr = (flags & ELEMENT_STATUS_SVALID) ? read_be16(&buf[10]) : 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t changer_encode_element_descriptor(
    uint8_t *out,
    uint32_t elem_addr,
    uint32_t flags,
    uint8_t asc,
    uint8_t ascq,
    uint32_t src_addr
) {
    uint8_t b2 = 0U;
    uint8_t b6 = 0U;
    uint8_t b9 = 0U;

    if (!out) {
        return 0U;
    }
    chgr_zero(out, ELEM_DESCRIPTOR_LEN);

    write_be16(&out[0], elem_addr);

    if (flags & ELEMENT_STATUS_FULL)   b2 |= 0x01U;
    if (flags & ELEMENT_STATUS_IMPEXP) b2 |= 0x02U;
    if (flags & ELEMENT_STATUS_EXCEPT) b2 |= 0x04U;
    if (flags & ELEMENT_STATUS_ACCESS) b2 |= 0x08U;
    if (flags & ELEMENT_STATUS_EXENAB) b2 |= 0x10U;
    if (flags & ELEMENT_STATUS_INENAB) b2 |= 0x20U;
    out[2] = b2;

    out[4] = asc;
    out[5] = ascq;

    if (flags & ELEMENT_STATUS_LUN_VALID) b6 |= 0x10U;
    if (flags & ELEMENT_STATUS_ID_VALID)  b6 |= 0x20U;
    if (flags & ELEMENT_STATUS_NOT_BUS)   b6 |= 0x80U;
    out[6] = b6;

    if (flags & ELEMENT_STATUS_INVERT) b9 |= 0x40U;
    if (flags & ELEMENT_STATUS_SVALID) b9 |= 0x80U;
    out[9] = b9;

    if (flags & ELEMENT_STATUS_SVALID) {
        write_be16(&out[10], src_addr);
    }
    return ELEM_DESCRIPTOR_LEN;
}

WASM_EXPORT uint32_t changer_flags_is_full(uint32_t flags) {
    return (flags & ELEMENT_STATUS_FULL) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_flags_is_svalid(uint32_t flags) {
    return (flags & ELEMENT_STATUS_SVALID) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_flags_is_invert(uint32_t flags) {
    return (flags & ELEMENT_STATUS_INVERT) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_flags_has_except(uint32_t flags) {
    return (flags & ELEMENT_STATUS_EXCEPT) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_flags_is_access(uint32_t flags) {
    return (flags & ELEMENT_STATUS_ACCESS) ? 1U : 0U;
}

/* ---- In-memory changer slot/drive/transport tracker ---- */

WASM_EXPORT uint32_t changer_tracker_init(
    uint32_t num_slots,
    uint32_t num_drives,
    uint32_t initial_full_mask
) {
    uint32_t i;

    if (num_slots == 0U || num_slots > MAX_TRACKER_SLOTS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (num_drives == 0U || num_drives > MAX_TRACKER_DRIVES) {
        return STATUS_INVALID_PARAMETER;
    }

    g_tracker_slots = num_slots;
    g_tracker_drives = num_drives;
    g_tracker_initialized = 1U;

    for (i = 0U; i < MAX_TRACKER_TRANSPORTS; i++) {
        clear_elem_state(&g_transports[i]);
    }
    for (i = 0U; i < MAX_TRACKER_DRIVES; i++) {
        clear_elem_state(&g_drives[i]);
    }
    for (i = 0U; i < MAX_TRACKER_SLOTS; i++) {
        clear_elem_state(&g_slots[i]);
        if (i < num_slots && ((initial_full_mask >> i) & 1U) != 0U) {
            g_slots[i].flags |= ELEMENT_STATUS_FULL;
            g_slots[i].media_id = i + 1U;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_is_full(uint32_t elem_type, uint32_t idx) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e) {
        return 0U;
    }
    return (e->flags & ELEMENT_STATUS_FULL) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_tracker_get_flags(uint32_t elem_type, uint32_t idx) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e) {
        return 0U;
    }
    return e->flags;
}

WASM_EXPORT uint32_t changer_tracker_get_media_id(uint32_t elem_type, uint32_t idx) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e || !(e->flags & ELEMENT_STATUS_FULL)) {
        return 0U;
    }
    return e->media_id;
}

WASM_EXPORT uint32_t changer_tracker_get_source(uint32_t elem_type, uint32_t idx) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e || !(e->flags & ELEMENT_STATUS_SVALID)) {
        return 0xFFFFFFFFU;
    }
    return ((e->src_type & 0xFFFFU) << 16) | (e->src_idx & 0xFFFFU);
}

WASM_EXPORT uint32_t changer_tracker_set_media(uint32_t elem_type, uint32_t idx, uint32_t media_id) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e) {
        return STATUS_ILLEGAL_ELEMENT_ADDRESS;
    }
    if (media_id == 0U) {
        e->flags &= ~(ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_INVERT);
        e->media_id = 0U;
        e->src_type = ELEM_ALL_ELEMENTS;
        e->src_idx = 0U;
    } else {
        e->flags |= ELEMENT_STATUS_FULL;
        e->media_id = media_id;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_set_exception(
    uint32_t elem_type,
    uint32_t idx,
    uint8_t asc,
    uint8_t ascq
) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e) {
        return STATUS_ILLEGAL_ELEMENT_ADDRESS;
    }
    e->flags |= ELEMENT_STATUS_EXCEPT;
    e->asc = asc;
    e->ascq = ascq;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_clear_exception(uint32_t elem_type, uint32_t idx) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    if (!e) {
        return STATUS_ILLEGAL_ELEMENT_ADDRESS;
    }
    e->flags &= ~ELEMENT_STATUS_EXCEPT;
    e->asc = 0U;
    e->ascq = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_move(
    uint32_t src_type,
    uint32_t src_idx,
    uint32_t dst_type,
    uint32_t dst_idx,
    uint8_t invert
) {
    ChangerElemState *src = get_elem_state(src_type, src_idx);
    ChangerElemState *dst = get_elem_state(dst_type, dst_idx);
    uint32_t saved_media;
    uint32_t saved_invert;

    if (!src || !dst) {
        return STATUS_ILLEGAL_ELEMENT_ADDRESS;
    }
    if (src == dst) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!(src->flags & ELEMENT_STATUS_FULL)) {
        return STATUS_SOURCE_ELEMENT_EMPTY;
    }
    if (dst->flags & ELEMENT_STATUS_FULL) {
        return STATUS_DESTINATION_ELEMENT_FULL;
    }

    saved_media = src->media_id;
    saved_invert = (src->flags & ELEMENT_STATUS_INVERT) ? 1U : 0U;
    if (invert & 1U) {
        saved_invert ^= 1U;
    }

    /* Update destination with source tracking (SValid + Invert). */
    dst->flags = (dst->flags & ~(ELEMENT_STATUS_INVERT)) |
                 ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_ACCESS;
    if (saved_invert) {
        dst->flags |= ELEMENT_STATUS_INVERT;
    }
    dst->media_id = saved_media;
    dst->src_type = src_type;
    dst->src_idx = src_idx;

    /* Clear source element. */
    src->flags &= ~(ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_INVERT);
    src->media_id = 0U;
    src->src_type = ELEM_ALL_ELEMENTS;
    src->src_idx = 0U;

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_exchange(
    uint32_t src_type,
    uint32_t src_idx,
    uint32_t dst1_type,
    uint32_t dst1_idx,
    uint32_t dst2_type,
    uint32_t dst2_idx,
    uint8_t flip1,
    uint8_t flip2
) {
    ChangerElemState *src = get_elem_state(src_type, src_idx);
    ChangerElemState *dst1 = get_elem_state(dst1_type, dst1_idx);
    ChangerElemState *dst2 = get_elem_state(dst2_type, dst2_idx);
    uint32_t m1;
    uint32_t m2;
    uint32_t inv1;
    uint32_t inv2;

    if (!src || !dst1 || !dst2) {
        return STATUS_ILLEGAL_ELEMENT_ADDRESS;
    }
    if (src == dst1 || dst1 == dst2) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!(src->flags & ELEMENT_STATUS_FULL) || !(dst1->flags & ELEMENT_STATUS_FULL)) {
        return STATUS_SOURCE_ELEMENT_EMPTY;
    }
    /* When dst2 != src, dst2 must be empty for a three-way exchange. */
    if (dst2 != src && (dst2->flags & ELEMENT_STATUS_FULL)) {
        return STATUS_DESTINATION_ELEMENT_FULL;
    }

    m1 = src->media_id;
    inv1 = ((src->flags & ELEMENT_STATUS_INVERT) ? 1U : 0U) ^ (flip1 & 1U);
    m2 = dst1->media_id;
    inv2 = ((dst1->flags & ELEMENT_STATUS_INVERT) ? 1U : 0U) ^ (flip2 & 1U);

    /* Clear src first in case dst2 == src. */
    src->flags &= ~(ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_INVERT);
    src->media_id = 0U;
    src->src_type = ELEM_ALL_ELEMENTS;
    src->src_idx = 0U;

    /* Move original src media into dst1. */
    dst1->flags = (dst1->flags & ~ELEMENT_STATUS_INVERT) |
                  ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_ACCESS;
    if (inv1) {
        dst1->flags |= ELEMENT_STATUS_INVERT;
    }
    dst1->media_id = m1;
    dst1->src_type = src_type;
    dst1->src_idx = src_idx;

    /* Move original dst1 media into dst2. */
    dst2->flags = (dst2->flags & ~ELEMENT_STATUS_INVERT) |
                  ELEMENT_STATUS_FULL | ELEMENT_STATUS_SVALID | ELEMENT_STATUS_ACCESS;
    if (inv2) {
        dst2->flags |= ELEMENT_STATUS_INVERT;
    }
    dst2->media_id = m2;
    dst2->src_type = dst1_type;
    dst2->src_idx = dst1_idx;

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t changer_tracker_export_descriptor(
    uint32_t elem_type,
    uint32_t idx,
    uint8_t *out
) {
    ChangerElemState *e = get_elem_state(elem_type, idx);
    uint32_t dev_addr;
    uint32_t src_addr = 0U;

    if (!e || !out) {
        return 0U;
    }
    dev_addr = changer_element_to_device_addr(elem_type, idx);
    if (dev_addr == 0xFFFFFFFFU) {
        dev_addr = idx;
    }
    if (e->flags & ELEMENT_STATUS_SVALID) {
        src_addr = changer_element_to_device_addr(e->src_type, e->src_idx);
        if (src_addr == 0xFFFFFFFFU) {
            src_addr = e->src_idx;
        }
    }
    return changer_encode_element_descriptor(out, dev_addr, e->flags, e->asc, e->ascq, src_addr);
}

/* ---- IOCTL_CHANGER_* classifier (ioctl.c ChgrIoctl) ---- */

WASM_EXPORT uint32_t changer_is_changer_ioctl(uint32_t code) {
    /* Exact match for ChgrIoctl() in drivers/storage/changer/ioctl.c. */
    return ((code >> 16) == IOCTL_CHANGER_BASE) ? 1U : 0U;
}

WASM_EXPORT uint32_t changer_ioctl_function(uint32_t code) {
    return (code >> 2) & 0x0FFFU;
}

WASM_EXPORT uint32_t changer_ioctl_method(uint32_t code) {
    return code & 0x03U;
}

WASM_EXPORT uint32_t changer_ioctl_access(uint32_t code) {
    return (code >> 14) & 0x03U;
}

WASM_EXPORT uint32_t changer_ioctl_classify(uint32_t code) {
    if (code == IOCTL_CHANGER_GET_PARAMETERS)            return 0x0000U;
    if (code == IOCTL_CHANGER_GET_STATUS)                return 0x0001U;
    if (code == IOCTL_CHANGER_GET_PRODUCT_DATA)          return 0x0002U;
    if (code == IOCTL_CHANGER_SET_ACCESS)                return 0x0004U;
    if (code == IOCTL_CHANGER_GET_ELEMENT_STATUS)        return 0x0005U;
    if (code == IOCTL_CHANGER_INITIALIZE_ELEMENT_STATUS) return 0x0006U;
    if (code == IOCTL_CHANGER_SET_POSITION)              return 0x0007U;
    if (code == IOCTL_CHANGER_EXCHANGE_MEDIUM)           return 0x0008U;
    if (code == IOCTL_CHANGER_MOVE_MEDIUM)               return 0x0009U;
    if (code == IOCTL_CHANGER_REINITIALIZE_TRANSPORT)    return 0x000AU;
    if (code == IOCTL_CHANGER_QUERY_VOLUME_TAGS)         return 0x000BU;
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t changer_ioctl_supported_cdchgr(uint32_t code) {
    /*
     * Matches drivers/storage/changer/ioctl.c:
     * GET_PARAMETERS, GET_STATUS, GET_PRODUCT_DATA, SET_ACCESS, MOVE_MEDIUM
     * are implemented; the remaining IOCTLs return STATUS_INVALID_DEVICE_REQUEST.
     */
    if (code == IOCTL_CHANGER_GET_PARAMETERS ||
        code == IOCTL_CHANGER_GET_STATUS ||
        code == IOCTL_CHANGER_GET_PRODUCT_DATA ||
        code == IOCTL_CHANGER_SET_ACCESS ||
        code == IOCTL_CHANGER_MOVE_MEDIUM) {
        return 1U;
    }
    return 0U;
}

/* ---- SCSI Sense to NTSTATUS mapper (ioctl.c MapSenseInfo) ---- */

WASM_EXPORT uint32_t changer_map_sense_status(
    uint8_t sense_key,
    uint8_t asc,
    uint8_t ascq,
    uint8_t incorrect_len
) {
    switch (sense_key) {
        case SCSI_SENSE_NO_SENSE:
            return incorrect_len ? STATUS_INVALID_BLOCK_LENGTH : STATUS_IO_DEVICE_ERROR;

        case SCSI_SENSE_RECOVERED_ERROR:
            return STATUS_SUCCESS;

        case SCSI_SENSE_NOT_READY:
            if (asc == SCSI_ADSENSE_LUN_NOT_READY &&
                ascq == SCSI_SENSEQ_MANUAL_INTERVENTION) {
                return STATUS_NO_MEDIA_IN_DEVICE;
            }
            if (asc == SCSI_ADSENSE_NO_MEDIA_IN_DEVICE) {
                return STATUS_NO_MEDIA_IN_DEVICE;
            }
            return STATUS_DEVICE_NOT_READY;

        case SCSI_SENSE_MEDIUM_ERROR:
            return STATUS_DEVICE_DATA_ERROR;

        case SCSI_SENSE_ILLEGAL_REQUEST:
            if (asc == SCSI_ADSENSE_ILLEGAL_BLOCK) {
                return STATUS_NONEXISTENT_SECTOR;
            }
            if (asc == SCSI_ADSENSE_INVALID_LUN) {
                return STATUS_NO_SUCH_DEVICE;
            }
            return STATUS_INVALID_DEVICE_REQUEST;

        case SCSI_SENSE_UNIT_ATTENTION:
            return STATUS_VERIFY_REQUIRED;

        case SCSI_SENSE_DATA_PROTECT:
            return STATUS_MEDIA_WRITE_PROTECTED;

        case SCSI_SENSE_HARDWARE_ERROR:
        case SCSI_SENSE_ABORTED_COMMAND:
        default:
            return STATUS_IO_DEVICE_ERROR;
    }
}
