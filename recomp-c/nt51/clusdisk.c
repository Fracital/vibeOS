/*
 * NT 5.1 Cluster Disk Reservation Driver (clusdisk.sys) standalone C port.
 *
 * Derived from NT 5.1 XPSP1 sources under:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clusdisk/
 *     clusdskp.h - CLUS_DEVICE_EXTENSION, DEVICE_LIST_ENTRY, SCSI_BUS_ENTRY,
 *                  ClusterBusType, MAX_BUSSES, MAX_BUFFER_SIZE, MAX_RETRIES,
 *                  UNINITIALIZED_DISK_NUMBER, DO_DISMOUNT, RELEASE_REMOVE_LOCK
 *     clusdisk.c - ClusDiskDeviceControl, ClusDiskRootDeviceControl,
 *                  IOCTL_DISK_CLUSTER_SET_STATE / ALIVE_CHECK / RESET_BUS /
 *                  START_RESERVE / STOP_RESERVE / ATTACH / DETACH,
 *                  DiskStateToString
 *     ezwrite.c  - ArbitrationInitialize, ArbitrationTick, ValidSectorSize,
 *                  VerifyArbitrationArgumentsIfAny,
 *                  ProcessArbitrationArgumentsIfAny, ProcessArbitrationEscape
 *     config.c   - GetDriveLetterFromMountMgr (validates C:..Z: mount letters)
 *     object.c   - GetDriveLetterFromObjectDir (A:..Z: DosDevices scan)
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/internal/base/inc/clusdisk.h
 *     DiskState enum and IOCTL_DISK_CLUSTER_* control codes
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/inc/diskarbp.h
 *     START_RESERVE_DATA, ARBITRATION_ID, RESERVE_TIMER,
 *     ARBITRATION_ESCAPE_SUBCODES
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/ddk/inc/ntddstor.h
 *     IOCTL_STORAGE_RESERVE, IOCTL_STORAGE_RELEASE,
 *     IOCTL_STORAGE_BREAK_RESERVATION
 *
 * Freestanding: no heap, no libc, no 64-bit multiplies, static byte loops.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define EXPORT __attribute__((visibility("default")))

/* NTSTATUS codes used by clusdisk.c and ezwrite.c */
#define STATUS_SUCCESS                0x00000000U
#define STATUS_PENDING                0x00000103U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_NO_SUCH_FILE           0xC000000FU
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010U
#define STATUS_BUFFER_TOO_SMALL       0xC0000023U
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU
#define STATUS_CANCELLED              0xC0000120U
#define STATUS_IO_DEVICE_ERROR        0xC0000185U
#define STATUS_NOT_FOUND              0xC0000225U
#define STATUS_DUPLICATE_OBJECTID     0xC000022AU

/* CTL_CODE macro from public/ddk/inc/devioctl.h */
#define FILE_DEVICE_CONTROLLER   0x00000004U
#define FILE_DEVICE_MASS_STORAGE 0x0000002DU
#define IOCTL_SCSI_BASE          FILE_DEVICE_CONTROLLER
#define IOCTL_STORAGE_BASE       FILE_DEVICE_MASS_STORAGE
#define METHOD_BUFFERED          0U
#define FILE_ANY_ACCESS          0U
#define FILE_READ_ACCESS         1U
#define FILE_WRITE_ACCESS        2U

#define CTL_CODE(dev_type, func, method, access) \
    (((dev_type) << 16) | ((access) << 14) | ((func) << 2) | (method))

/* IOCTL_DISK_CLUSTER_* codes from public/internal/base/inc/clusdisk.h */
#define IOCTL_DISK_CLUSTER_SET_STATE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x500U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_RESET_BUS \
    CTL_CODE(IOCTL_SCSI_BASE, 0x501U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_READ_CAPACITY \
    CTL_CODE(IOCTL_SCSI_BASE, 0x502U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_CLUSTER_RESERVE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x503U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_RELEASE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x504U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_ATTACH \
    CTL_CODE(IOCTL_SCSI_BASE, 0x505U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_DETACH \
    CTL_CODE(IOCTL_SCSI_BASE, 0x506U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_GET_DRIVE_LAYOUT \
    CTL_CODE(IOCTL_SCSI_BASE, 0x507U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_CLUSTER_START_RESERVE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x508U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_STOP_RESERVE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x509U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_ALIVE_CHECK \
    CTL_CODE(IOCTL_SCSI_BASE, 0x510U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_CLUSTER_ROOT \
    CTL_CODE(IOCTL_SCSI_BASE, 0x511U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_CLUSTER_ACTIVE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x512U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_TEST \
    CTL_CODE(IOCTL_SCSI_BASE, 0x513U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_NOT_CLUSTER_CAPABLE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x514U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_GET_DRIVE_LETTER \
    CTL_CODE(IOCTL_SCSI_BASE, 0x515U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_ARBITRATION_ESCAPE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x516U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_NT4_CAPABLE \
    CTL_CODE(IOCTL_SCSI_BASE, 0x517U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_CHANGE_NOTIFY \
    CTL_CODE(IOCTL_SCSI_BASE, 0x518U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_HOLD_IO \
    CTL_CODE(IOCTL_SCSI_BASE, 0x519U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_RESUME_IO \
    CTL_CODE(IOCTL_SCSI_BASE, 0x520U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_WAIT_FOR_CLEANUP \
    CTL_CODE(IOCTL_SCSI_BASE, 0x521U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_VOLUME_TEST \
    CTL_CODE(IOCTL_SCSI_BASE, 0x522U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CLUSTER_ATTACH_LIST \
    CTL_CODE(IOCTL_SCSI_BASE, 0x523U, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_DISK_CLUSTER_DETACH_LIST \
    CTL_CODE(IOCTL_SCSI_BASE, 0x524U, METHOD_BUFFERED, FILE_WRITE_ACCESS)

/* Storage IOCTLs from public/ddk/inc/ntddstor.h */
#define IOCTL_STORAGE_RESERVE \
    CTL_CODE(IOCTL_STORAGE_BASE, 0x0204U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_STORAGE_RELEASE \
    CTL_CODE(IOCTL_STORAGE_BASE, 0x0205U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_STORAGE_BREAK_RESERVATION \
    CTL_CODE(IOCTL_STORAGE_BASE, 0x0405U, METHOD_BUFFERED, FILE_READ_ACCESS)

/* DiskState enum from public/internal/base/inc/clusdisk.h */
#define DISK_OFFLINE         0U
#define DISK_ONLINE          1U
#define DISK_FAILED          2U
#define DISK_STALLED         3U
#define DISK_OFFLINE_PENDING 4U
#define DISK_STATE_MAXIMUM   4U

/* ClusterBusType enum from clusdskp.h */
#define BUS_ROOT    0U
#define BUS_SCSI    1U
#define BUS_UNKNOWN 2U

/* Constants from clusdskp.h */
#define UNINITIALIZED_DISK_NUMBER 0xFFFFFFFFU
#define MAX_BUSSES                20U
#define MAX_BUFFER_SIZE           256U
#define MAX_RETRIES               2U
#define DO_DISMOUNT               0x00000001U
#define RELEASE_REMOVE_LOCK       0x00000002U

/* Constants from base/cluster/inc/diskarbp.h and ezwrite.c */
#define RESERVE_TIMER              3U
#define ARBITRATION_BUFFER_SIZE    4096U /* PAGE_SIZE */
#define NODE_SIGNATURE_MAX         32U   /* MAX_COMPUTERNAME_LENGTH + 1 */
#define START_RESERVE_DATA_SIZE    52U   /* 4*4 + 2 + 32 padded to 4 */
#define ARBITRATION_ID_SIZE        48U   /* 8 + 8 + 32 */
#define START_RESERVE_DATA_V1_SIG  START_RESERVE_DATA_SIZE

/* ARBITRATION_ESCAPE_SUBCODES from base/cluster/inc/diskarbp.h */
#define AE_TEST       0U
#define AE_READ       1U
#define AE_WRITE      2U
#define AE_POKE       3U
#define AE_RESET      4U
#define AE_RESERVE    5U
#define AE_RELEASE    6U
#define AE_SECTORSIZE 7U

/* Static table capacities */
#define MAX_CLUSTER_DISKS 32U

/* Volume state flags (mirroring CLUS_DEVICE_EXTENSION booleans & flags) */
#define VOL_FLAG_ATTACHED        0x01U
#define VOL_FLAG_DETACHED        0x02U
#define VOL_FLAG_OFFLINE_PENDING 0x04U
#define VOL_FLAG_PERFORM_RESERVE 0x08U
#define VOL_FLAG_HOLD_IO         0x10U
#define VOL_FLAG_LETTERS_ASSIGN  0x20U
#define VOL_FLAG_DISMOUNTED      0x40U
#define VOL_FLAG_RESERVED        0x80U

/* Static per-disk entry mirroring CLUS_DEVICE_EXTENSION fields */
typedef struct {
    uint32_t signature;
    uint32_t disk_number;
    uint32_t disk_state;
    uint32_t reserve_timer;
    uint32_t reserve_failure;
    uint32_t bus_type;
    uint32_t scsi_port;
    uint32_t scsi_path;
    uint32_t sector_size;
    uint32_t arbitration_sector;
    uint32_t flags;
    uint32_t seq_lo;
    uint32_t seq_hi;
    uint32_t reserve_count;
    uint32_t break_count;
    uint8_t  drive_letter;
    uint8_t  in_use;
    uint8_t  reserved[2];
    uint8_t  node_sig[NODE_SIGNATURE_MAX];
    uint8_t  node_sig_len;
    uint8_t  pad[3];
} clusdisk_entry_t;

/* Static driver state */
static clusdisk_entry_t g_disks[MAX_CLUSTER_DISKS];
static uint32_t g_arb_initialized = 0U;
static uint32_t g_arb_seq_lo = 2U; /* ezwrite.c: usermode arbitration uses 0 and 1 */
static uint32_t g_arb_seq_hi = 0U;
static uint8_t  g_arb_node_sig[NODE_SIGNATURE_MAX];
static uint8_t  g_arb_node_sig_len = 0U;
static uint32_t g_root_ready = 1U;
static uint32_t g_bus_count = 0U;
static uint8_t  g_bus_ports[MAX_BUSSES];
static uint8_t  g_bus_paths[MAX_BUSSES];
static uint8_t  g_io_buf[MAX_BUFFER_SIZE];

/* Static byte helpers to avoid freestanding memset/memcpy emission */
static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static int find_disk_index(uint32_t signature) {
    uint32_t i;
    if (signature == 0U) {
        return -1;
    }
    for (i = 0U; i < MAX_CLUSTER_DISKS; i++) {
        if (g_disks[i].in_use && g_disks[i].signature == signature) {
            return (int)i;
        }
    }
    return -1;
}

static int alloc_disk_index(uint32_t signature) {
    uint32_t i;
    int existing = find_disk_index(signature);
    if (existing >= 0) {
        return existing;
    }
    for (i = 0U; i < MAX_CLUSTER_DISKS; i++) {
        if (!g_disks[i].in_use) {
            return (int)i;
        }
    }
    return -1;
}

/* ezwrite.c: ArbitrationInitialize / ArbitrationDone / ArbitrationTick */
EXPORT uint32_t clusdisk_init(void) {
    uint32_t i;
    for (i = 0U; i < MAX_CLUSTER_DISKS; i++) {
        byte_zero((uint8_t *)&g_disks[i], (uint32_t)sizeof(clusdisk_entry_t));
    }
    byte_zero(g_arb_node_sig, NODE_SIGNATURE_MAX);
    byte_zero(g_bus_ports, MAX_BUSSES);
    byte_zero(g_bus_paths, MAX_BUSSES);
    byte_zero(g_io_buf, MAX_BUFFER_SIZE);
    g_arb_node_sig_len = 0U;
    g_arb_seq_lo = 2U;
    g_arb_seq_hi = 0U;
    g_arb_initialized = 1U;
    g_root_ready = 1U;
    g_bus_count = 0U;
    return STATUS_SUCCESS;
}

EXPORT uint32_t clusdisk_arb_tick(void) {
    if (!g_arb_initialized) {
        return 0U;
    }
    g_arb_seq_lo++;
    if (g_arb_seq_lo == 0U) {
        g_arb_seq_hi++;
    }
    return g_arb_seq_lo;
}

EXPORT uint32_t clusdisk_arb_seq_lo(void) {
    return g_arb_seq_lo;
}

EXPORT uint32_t clusdisk_arb_seq_hi(void) {
    return g_arb_seq_hi;
}

/* ezwrite.c: ValidSectorSize */
EXPORT uint32_t clusdisk_valid_sector_size(uint32_t sector_size) {
    if (sector_size > ARBITRATION_BUFFER_SIZE) {
        return 0U;
    }
    if (sector_size < ARBITRATION_ID_SIZE) {
        return 0U;
    }
    if ((sector_size & (sector_size - 1U)) != 0U) {
        return 0U;
    }
    return 1U;
}

/* ezwrite.c: VerifyArbitrationArgumentsIfAny */
EXPORT uint32_t clusdisk_verify_arb_args(
    uint32_t input_size,
    uint32_t version,
    uint32_t node_sig_size,
    uint32_t sector_size
) {
    /* Old style StartReserve passes only ULONG signature */
    if (input_size == 4U) {
        return STATUS_SUCCESS;
    }
    if (input_size < START_RESERVE_DATA_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (version != START_RESERVE_DATA_V1_SIG) {
        return STATUS_INVALID_PARAMETER;
    }
    if (node_sig_size > NODE_SIGNATURE_MAX) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!clusdisk_valid_sector_size(sector_size)) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

/* Validate IOCTL_DISK_CLUSTER_* and IOCTL_STORAGE_* control codes */
EXPORT uint32_t clusdisk_validate_ioctl(uint32_t ioctl_code, uint32_t is_root) {
    if (is_root) {
        switch (ioctl_code) {
        case IOCTL_DISK_CLUSTER_ATTACH:
        case IOCTL_DISK_CLUSTER_DETACH:
        case IOCTL_DISK_CLUSTER_ATTACH_LIST:
        case IOCTL_DISK_CLUSTER_DETACH_LIST:
        case IOCTL_DISK_CLUSTER_START_RESERVE:
        case IOCTL_DISK_CLUSTER_STOP_RESERVE:
        case IOCTL_DISK_CLUSTER_HOLD_IO:
        case IOCTL_DISK_CLUSTER_RESUME_IO:
        case IOCTL_DISK_CLUSTER_ARBITRATION_ESCAPE:
        case IOCTL_DISK_CLUSTER_ALIVE_CHECK:
        case IOCTL_DISK_CLUSTER_ACTIVE:
        case IOCTL_DISK_CLUSTER_NOT_CLUSTER_CAPABLE:
            return STATUS_SUCCESS;
        default:
            return STATUS_INVALID_DEVICE_REQUEST;
        }
    }

    switch (ioctl_code) {
    case IOCTL_DISK_CLUSTER_SET_STATE:
    case IOCTL_DISK_CLUSTER_ALIVE_CHECK:
    case IOCTL_DISK_CLUSTER_RESET_BUS:
    case IOCTL_DISK_CLUSTER_RESERVE:
    case IOCTL_DISK_CLUSTER_RELEASE:
    case IOCTL_DISK_CLUSTER_GET_DRIVE_LAYOUT:
    case IOCTL_DISK_CLUSTER_ROOT:
    case IOCTL_DISK_CLUSTER_NOT_CLUSTER_CAPABLE:
    case IOCTL_DISK_CLUSTER_NT4_CAPABLE:
    case IOCTL_DISK_CLUSTER_WAIT_FOR_CLEANUP:
    case IOCTL_DISK_CLUSTER_TEST:
    case IOCTL_DISK_CLUSTER_VOLUME_TEST:
    case IOCTL_DISK_CLUSTER_READ_CAPACITY:
    case IOCTL_DISK_CLUSTER_GET_DRIVE_LETTER:
    case IOCTL_DISK_CLUSTER_CHANGE_NOTIFY:
    case IOCTL_STORAGE_RESERVE:
    case IOCTL_STORAGE_RELEASE:
    case IOCTL_STORAGE_BREAK_RESERVATION:
        return STATUS_SUCCESS;
    default:
        return STATUS_INVALID_DEVICE_REQUEST;
    }
}

/* Return real NT 5.1 CTL_CODE value by index for inspection/tests */
EXPORT uint32_t clusdisk_get_ioctl_code(uint32_t index) {
    static const uint32_t codes[] = {
        IOCTL_DISK_CLUSTER_SET_STATE,
        IOCTL_DISK_CLUSTER_RESET_BUS,
        IOCTL_DISK_CLUSTER_READ_CAPACITY,
        IOCTL_DISK_CLUSTER_RESERVE,
        IOCTL_DISK_CLUSTER_RELEASE,
        IOCTL_DISK_CLUSTER_ATTACH,
        IOCTL_DISK_CLUSTER_DETACH,
        IOCTL_DISK_CLUSTER_GET_DRIVE_LAYOUT,
        IOCTL_DISK_CLUSTER_START_RESERVE,
        IOCTL_DISK_CLUSTER_STOP_RESERVE,
        IOCTL_DISK_CLUSTER_ALIVE_CHECK,
        IOCTL_DISK_CLUSTER_ROOT,
        IOCTL_DISK_CLUSTER_ACTIVE,
        IOCTL_DISK_CLUSTER_TEST,
        IOCTL_DISK_CLUSTER_NOT_CLUSTER_CAPABLE,
        IOCTL_DISK_CLUSTER_GET_DRIVE_LETTER,
        IOCTL_DISK_CLUSTER_ARBITRATION_ESCAPE,
        IOCTL_DISK_CLUSTER_NT4_CAPABLE,
        IOCTL_DISK_CLUSTER_CHANGE_NOTIFY,
        IOCTL_DISK_CLUSTER_HOLD_IO,
        IOCTL_DISK_CLUSTER_RESUME_IO,
        IOCTL_DISK_CLUSTER_WAIT_FOR_CLEANUP,
        IOCTL_DISK_CLUSTER_VOLUME_TEST,
        IOCTL_DISK_CLUSTER_ATTACH_LIST,
        IOCTL_DISK_CLUSTER_DETACH_LIST,
        IOCTL_STORAGE_RESERVE,
        IOCTL_STORAGE_RELEASE,
        IOCTL_STORAGE_BREAK_RESERVATION
    };
    uint32_t count = (uint32_t)(sizeof(codes) / sizeof(codes[0]));
    if (index >= count) {
        return 0U;
    }
    return codes[index];
}

/* Attach disk signature to static reservation table (IOCTL_DISK_CLUSTER_ATTACH) */
EXPORT uint32_t clusdisk_attach(
    uint32_t signature,
    uint32_t disk_number,
    uint32_t scsi_port,
    uint32_t scsi_path,
    uint32_t bus_type
) {
    int idx;
    uint32_t i;
    if (signature == 0U || bus_type > BUS_UNKNOWN) {
        return STATUS_INVALID_PARAMETER;
    }
    idx = alloc_disk_index(signature);
    if (idx < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    if (!g_disks[idx].in_use) {
        byte_zero((uint8_t *)&g_disks[idx], (uint32_t)sizeof(clusdisk_entry_t));
        g_disks[idx].in_use = 1U;
        g_disks[idx].signature = signature;
        g_disks[idx].disk_state = DISK_OFFLINE;
        g_disks[idx].sector_size = 0U;
        g_disks[idx].reserve_timer = 0U;
        g_disks[idx].reserve_failure = STATUS_SUCCESS;
    }
    g_disks[idx].disk_number = disk_number;
    g_disks[idx].scsi_port = scsi_port;
    g_disks[idx].scsi_path = scsi_path;
    g_disks[idx].bus_type = bus_type;
    g_disks[idx].flags |= VOL_FLAG_ATTACHED;
    g_disks[idx].flags &= ~VOL_FLAG_DETACHED;

    /* Track unique SCSI buses up to MAX_BUSSES (clusdskp.h) */
    if (bus_type == BUS_SCSI) {
        uint32_t found = 0U;
        for (i = 0U; i < g_bus_count; i++) {
            if (g_bus_ports[i] == (uint8_t)scsi_port &&
                g_bus_paths[i] == (uint8_t)scsi_path) {
                found = 1U;
                break;
            }
        }
        if (!found && g_bus_count < MAX_BUSSES) {
            g_bus_ports[g_bus_count] = (uint8_t)scsi_port;
            g_bus_paths[g_bus_count] = (uint8_t)scsi_path;
            g_bus_count++;
        }
    }
    return STATUS_SUCCESS;
}

/* Detach disk signature (IOCTL_DISK_CLUSTER_DETACH) */
EXPORT uint32_t clusdisk_detach(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    g_disks[idx].disk_state = DISK_OFFLINE;
    g_disks[idx].reserve_timer = 0U;
    g_disks[idx].flags &= ~(VOL_FLAG_ATTACHED | VOL_FLAG_PERFORM_RESERVE |
                            VOL_FLAG_RESERVED | VOL_FLAG_OFFLINE_PENDING);
    g_disks[idx].flags |= VOL_FLAG_DETACHED;
    g_disks[idx].in_use = 0U;
    return STATUS_SUCCESS;
}

/* Signature lookup helpers */
EXPORT uint32_t clusdisk_lookup_index(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return UNINITIALIZED_DISK_NUMBER;
    }
    return (uint32_t)idx;
}

EXPORT uint32_t clusdisk_count_attached(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < MAX_CLUSTER_DISKS; i++) {
        if (g_disks[i].in_use && (g_disks[i].flags & VOL_FLAG_ATTACHED)) {
            count++;
        }
    }
    return count;
}

EXPORT uint32_t clusdisk_bus_count(void) {
    return g_bus_count;
}

/* config.c / clusdskp.h: Format disk signature key as "\\XXXXXXXX" into g_io_buf */
EXPORT uint32_t clusdisk_format_sig_key(uint32_t signature) {
    static const uint8_t hex[] = "0123456789ABCDEF";
    uint32_t i;
    g_io_buf[0] = (uint8_t)'\\';
    for (i = 0U; i < 8U; i++) {
        uint32_t shift = (7U - i) * 4U;
        g_io_buf[1U + i] = hex[(signature >> shift) & 0x0FU];
    }
    g_io_buf[9] = 0U;
    return 9U;
}

/* Read a byte from the static g_io_buf (e.g. formatted key) */
EXPORT uint32_t clusdisk_get_io_byte(uint32_t offset) {
    if (offset >= MAX_BUFFER_SIZE) {
        return 0U;
    }
    return (uint32_t)g_io_buf[offset];
}

/* Write a byte into static node signature buffer (used by start_reserve) */
EXPORT uint32_t clusdisk_set_node_sig_byte(uint32_t offset, uint32_t value) {
    if (offset >= NODE_SIGNATURE_MAX) {
        return STATUS_INVALID_PARAMETER;
    }
    g_arb_node_sig[offset] = (uint8_t)(value & 0xFFU);
    if ((uint8_t)(offset + 1U) > g_arb_node_sig_len) {
        g_arb_node_sig_len = (uint8_t)(offset + 1U);
    }
    return STATUS_SUCCESS;
}

/* config.c: GetDriveLetterFromMountMgr accepts 'C'..'Z' */
EXPORT uint32_t clusdisk_assign_drive_letter(uint32_t signature, uint32_t letter) {
    int idx = find_disk_index(signature);
    uint8_t ch = (uint8_t)(letter & 0xFFU);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        ch = (uint8_t)(ch - 32U);
    }
    if (ch < (uint8_t)'C' || ch > (uint8_t)'Z') {
        return STATUS_INVALID_PARAMETER;
    }
    g_disks[idx].drive_letter = ch;
    g_disks[idx].flags |= VOL_FLAG_LETTERS_ASSIGN;
    return STATUS_SUCCESS;
}

EXPORT uint32_t clusdisk_get_drive_letter(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return 0U;
    }
    return (uint32_t)g_disks[idx].drive_letter;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_START_RESERVE + ezwrite.c args */
EXPORT uint32_t clusdisk_start_reserve(
    uint32_t signature,
    uint32_t input_size,
    uint32_t version,
    uint32_t arb_sector,
    uint32_t sector_size,
    uint32_t node_sig_size
) {
    int idx;
    uint32_t status;
    if (!g_root_ready) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    status = clusdisk_verify_arb_args(input_size, version, node_sig_size, sector_size);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (g_disks[idx].flags & VOL_FLAG_PERFORM_RESERVE) {
        return STATUS_DUPLICATE_OBJECTID;
    }

    if (input_size == 4U) {
        g_disks[idx].sector_size = 0U;
    } else {
        g_disks[idx].sector_size = sector_size;
        g_disks[idx].arbitration_sector = arb_sector;
        if (node_sig_size > 0U) {
            byte_copy(g_disks[idx].node_sig, g_arb_node_sig, node_sig_size);
            g_disks[idx].node_sig_len = (uint8_t)node_sig_size;
        }
    }
    g_disks[idx].reserve_timer = RESERVE_TIMER;
    g_disks[idx].reserve_failure = STATUS_SUCCESS;
    g_disks[idx].flags |= VOL_FLAG_PERFORM_RESERVE | VOL_FLAG_RESERVED;
    g_disks[idx].seq_lo = g_arb_seq_lo;
    g_disks[idx].seq_hi = g_arb_seq_hi;
    g_disks[idx].reserve_count++;
    return STATUS_SUCCESS;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_STOP_RESERVE */
EXPORT uint32_t clusdisk_stop_reserve(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (!g_root_ready) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    g_disks[idx].reserve_timer = 0U;
    g_disks[idx].flags &= ~(VOL_FLAG_PERFORM_RESERVE | VOL_FLAG_RESERVED);
    return STATUS_SUCCESS;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_RESERVE / RELEASE / RESET_BUS */
EXPORT uint32_t clusdisk_reserve(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    g_disks[idx].reserve_timer = RESERVE_TIMER;
    g_disks[idx].reserve_failure = STATUS_SUCCESS;
    g_disks[idx].flags |= VOL_FLAG_RESERVED;
    g_disks[idx].reserve_count++;
    clusdisk_arb_tick();
    g_disks[idx].seq_lo = g_arb_seq_lo;
    g_disks[idx].seq_hi = g_arb_seq_hi;
    return STATUS_SUCCESS;
}

EXPORT uint32_t clusdisk_release(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    g_disks[idx].flags &= ~VOL_FLAG_RESERVED;
    return STATUS_SUCCESS;
}

EXPORT uint32_t clusdisk_break_reservation(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    g_disks[idx].flags &= ~(VOL_FLAG_RESERVED | VOL_FLAG_PERFORM_RESERVE);
    g_disks[idx].reserve_timer = 0U;
    g_disks[idx].reserve_failure = STATUS_CANCELLED;
    g_disks[idx].break_count++;
    if (g_disks[idx].disk_state == DISK_ONLINE) {
        g_disks[idx].disk_state = DISK_FAILED;
    }
    return STATUS_SUCCESS;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_SET_STATE */
EXPORT uint32_t clusdisk_set_state(uint32_t signature, uint32_t new_state) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (new_state > DISK_STATE_MAXIMUM) {
        return STATUS_INVALID_PARAMETER;
    }
    if (new_state == DISK_OFFLINE_PENDING) {
        g_disks[idx].flags |= VOL_FLAG_OFFLINE_PENDING;
        return STATUS_SUCCESS;
    }
    if (new_state == DISK_ONLINE) {
        g_disks[idx].flags &= ~VOL_FLAG_OFFLINE_PENDING;
        if (g_disks[idx].disk_state == DISK_OFFLINE) {
            /* Mark volumes dismounted before online transition */
            g_disks[idx].flags |= VOL_FLAG_DISMOUNTED;
        }
        g_disks[idx].disk_state = DISK_ONLINE;
    } else if (new_state == DISK_OFFLINE) {
        g_disks[idx].flags &= ~VOL_FLAG_OFFLINE_PENDING;
        g_disks[idx].disk_state = DISK_OFFLINE;
    } else {
        g_disks[idx].disk_state = new_state;
    }
    return STATUS_SUCCESS;
}

EXPORT uint32_t clusdisk_get_state(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return UNINITIALIZED_DISK_NUMBER;
    }
    return g_disks[idx].disk_state;
}

EXPORT uint32_t clusdisk_get_flags(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return 0U;
    }
    return g_disks[idx].flags;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_ALIVE_CHECK */
EXPORT uint32_t clusdisk_alive_check(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (!g_root_ready) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (g_disks[idx].disk_state == DISK_ONLINE &&
        g_disks[idx].reserve_timer == 0U &&
        g_disks[idx].reserve_failure != STATUS_SUCCESS) {
        return g_disks[idx].reserve_failure;
    }
    if (g_disks[idx].disk_state != DISK_ONLINE ||
        g_disks[idx].reserve_timer == 0U) {
        return STATUS_CANCELLED;
    }
    return STATUS_PENDING;
}

/* Decrement reservation timer tick; if reserves active, refresh else expire */
EXPORT uint32_t clusdisk_timer_tick(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (g_disks[idx].flags & VOL_FLAG_PERFORM_RESERVE) {
        clusdisk_arb_tick();
        g_disks[idx].seq_lo = g_arb_seq_lo;
        g_disks[idx].seq_hi = g_arb_seq_hi;
        g_disks[idx].reserve_timer = RESERVE_TIMER;
        g_disks[idx].reserve_count++;
        return STATUS_SUCCESS;
    }
    if (g_disks[idx].reserve_timer > 0U) {
        g_disks[idx].reserve_timer--;
    }
    return STATUS_SUCCESS;
}

/* clusdisk.c: IOCTL_DISK_CLUSTER_HOLD_IO / RESUME_IO */
EXPORT uint32_t clusdisk_hold_io(uint32_t signature, uint32_t hold) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    if (hold) {
        g_disks[idx].flags |= VOL_FLAG_HOLD_IO;
    } else {
        g_disks[idx].flags &= ~VOL_FLAG_HOLD_IO;
    }
    return STATUS_SUCCESS;
}

/* ezwrite.c: ProcessArbitrationEscape subcode dispatch */
EXPORT uint32_t clusdisk_arb_escape(
    uint32_t signature,
    uint32_t subcode,
    uint32_t sector_size,
    uint32_t out_size
) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return STATUS_NO_SUCH_FILE;
    }
    switch (subcode) {
    case AE_TEST:
    case AE_POKE:
        return STATUS_SUCCESS;
    case AE_READ:
    case AE_WRITE:
        if (!clusdisk_valid_sector_size(sector_size)) {
            return STATUS_INVALID_PARAMETER;
        }
        return STATUS_SUCCESS;
    case AE_RESET:
        return clusdisk_break_reservation(signature);
    case AE_RESERVE:
        return clusdisk_reserve(signature);
    case AE_RELEASE:
        return clusdisk_release(signature);
    case AE_SECTORSIZE:
        if (out_size < 4U) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        return (g_disks[idx].sector_size != 0U) ? g_disks[idx].sector_size : 512U;
    default:
        return STATUS_INVALID_PARAMETER;
    }
}

EXPORT uint32_t clusdisk_get_reserve_count(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return 0U;
    }
    return g_disks[idx].reserve_count;
}

EXPORT uint32_t clusdisk_get_break_count(uint32_t signature) {
    int idx = find_disk_index(signature);
    if (idx < 0) {
        return 0U;
    }
    return g_disks[idx].break_count;
}

/* clusdisk.c: DiskStateToString ASCII tag code (matches enum order 0..4) */
EXPORT uint32_t clusdisk_state_tag(uint32_t state) {
    switch (state) {
    case DISK_OFFLINE:         return 0x4F46464CU; /* 'OFFL' */
    case DISK_ONLINE:          return 0x4F4E4C4EU; /* 'ONLN' */
    case DISK_FAILED:          return 0x4641494CU; /* 'FAIL' */
    case DISK_STALLED:         return 0x5354414CU; /* 'STAL' */
    case DISK_OFFLINE_PENDING: return 0x4F504E44U; /* 'OPND' */
    default:                   return 0x554E4B4EU; /* 'UNKN' */
    }
}
