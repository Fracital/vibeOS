/*
 * NT 5.1 (Windows XP SP1) Disk Class Driver (disk.sys / drivers/storage/disk)
 * core CDB builders/decoders, Mode Page 0x08/0x03/0x04 encoders/decoders,
 * geometry/CHS/capacity math, byte-offset alignment validation, HWID/friendly
 * name formatting, partition table cache state, and IOCTL_DISK_* classifier
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/disk/disk.h:
 *       DISK_DATA, DISK_GEOMETRY_SOURCE, DISK_TAG_* pool tags.
 *   - drivers/storage/disk/disk.c:
 *       DiskReadWriteVerification() (64-bit ending offset, residualBytes
 *       sector alignment, ReadyStatus and FDO passthrough behavior),
 *       DiskGetCacheInformation() / DiskSetCacheInformation() (Mode Page 0x08
 *       caching flags and prefetch fields), DiskIoctlVerify() (CDB10 big-endian
 *       packing and timeout scaling), DiskDeviceControl() IOCTL dispatch.
 *   - drivers/storage/disk/geometry.c:
 *       DiskUpdateGeometry(), DiskGetPortGeometry(), DiskReadDriveCapacity().
 *   - drivers/storage/disk/part.c:
 *       DiskDisableGpt, DiskReadPartitionTableEx(), DiskWritePartitionTableEx(),
 *       DiskInvalidatePartitionTable().
 *   - drivers/storage/disk/pnp.c:
 *       DiskGenerateDeviceName() (FDO_NAME_FORMAT "\Device\Harddisk%d\DR%d").
 *   - drivers/storage/disk/enum.c:
 *       DiskConvertExtendedToLayout(), DiskConvertLayoutToExtended().
 *   - public/ddk/inc/scsi.h:
 *       SCSIOP_READ_CAPACITY (0x25), SCSIOP_READ (0x28), SCSIOP_WRITE (0x2A),
 *       SCSIOP_VERIFY (0x2F), SCSIOP_SYNCHRONIZE_CACHE (0x35),
 *       MODE_PAGE_FORMAT_DEVICE (0x03), MODE_PAGE_RIGID_GEOMETRY (0x04),
 *       MODE_PAGE_CACHING (0x08), MODE_CACHING_PAGE, MODE_FORMAT_PAGE,
 *       MODE_RIGID_GEOMETRY_PAGE.
 *   - public/ddk/inc/ntdddisk.h:
 *       FILE_DEVICE_DISK (0x07), IOCTL_DISK_* CTL_CODE definitions,
 *       PARTITION_STYLE_MBR (0), PARTITION_STYLE_GPT (1),
 *       PARTITION_STYLE_RAW (2).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS, STATUS_INVALID_PARAMETER, STATUS_NOT_SUPPORTED.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 SCSI opcodes (public/ddk/inc/scsi.h + SPC-3/SBC-2 16-byte) ---- */

#define SCSIOP_READ_CAPACITY        0x25U
#define SCSIOP_READ                 0x28U
#define SCSIOP_WRITE                0x2AU
#define SCSIOP_VERIFY               0x2FU
#define SCSIOP_SYNCHRONIZE_CACHE    0x35U
#define SCSIOP_READ16               0x88U
#define SCSIOP_WRITE16              0x8AU
#define SCSIOP_SERVICE_ACTION_IN16  0x9EU
#define SERVICE_ACTION_READ_CAP16   0x10U

/* ---- Mode page codes (public/ddk/inc/scsi.h) ---- */

#define MODE_PAGE_FORMAT_DEVICE     0x03U
#define MODE_PAGE_RIGID_GEOMETRY    0x04U
#define MODE_PAGE_CACHING           0x08U
#define MODE_PAGE_FAULT_REPORTING   0x1CU

#define MODE_PAGE_FORMAT_LEN        22U  /* total 24 bytes incl. header */
#define MODE_PAGE_RIGID_GEOM_LEN    22U  /* total 24 bytes incl. header */
#define MODE_PAGE_CACHING_LEN       18U  /* total 20 bytes incl. header */

/* ---- Partition styles (public/ddk/inc/ntdddisk.h) ---- */

#define PARTITION_STYLE_MBR         0U
#define PARTITION_STYLE_GPT         1U
#define PARTITION_STYLE_RAW         2U

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              0x00000000U
#define STATUS_INVALID_PARAMETER    0xC000000DU
#define STATUS_NOT_SUPPORTED        0xC00000BBU

/* ---- IOCTL_DISK_* constants (public/ddk/inc/ntdddisk.h) ---- */

#define FILE_DEVICE_DISK            0x00000007U
#define METHOD_BUFFERED             0U
#define METHOD_NEITHER              3U
#define FILE_ANY_ACCESS             0U
#define FILE_READ_ACCESS            1U
#define FILE_WRITE_ACCESS           2U

#define DISK_CTL_CODE(func, method, access) \
    (((FILE_DEVICE_DISK) << 16) | ((access) << 14) | ((func) << 2) | (method))

#define IOCTL_DISK_GET_DRIVE_GEOMETRY       DISK_CTL_CODE(0x0000U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_GET_PARTITION_INFO       DISK_CTL_CODE(0x0001U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_SET_PARTITION_INFO       DISK_CTL_CODE(0x0002U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_GET_DRIVE_LAYOUT         DISK_CTL_CODE(0x0003U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_SET_DRIVE_LAYOUT         DISK_CTL_CODE(0x0004U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_VERIFY                   DISK_CTL_CODE(0x0005U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_REASSIGN_BLOCKS          DISK_CTL_CODE(0x0007U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_IS_WRITABLE              DISK_CTL_CODE(0x0009U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_GET_PARTITION_INFO_EX    DISK_CTL_CODE(0x0012U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_SET_PARTITION_INFO_EX    DISK_CTL_CODE(0x0013U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_GET_DRIVE_LAYOUT_EX      DISK_CTL_CODE(0x0014U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_SET_DRIVE_LAYOUT_EX      DISK_CTL_CODE(0x0015U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_CREATE_DISK              DISK_CTL_CODE(0x0016U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_GET_LENGTH_INFO          DISK_CTL_CODE(0x0017U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_GET_DRIVE_GEOMETRY_EX    DISK_CTL_CODE(0x0028U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_UPDATE_DRIVE_SIZE        DISK_CTL_CODE(0x0032U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_GET_CACHE_INFORMATION    DISK_CTL_CODE(0x0035U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_SET_CACHE_INFORMATION    DISK_CTL_CODE(0x0036U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_GET_WRITE_CACHE_STATE    DISK_CTL_CODE(0x0037U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_DELETE_DRIVE_LAYOUT      DISK_CTL_CODE(0x0040U, METHOD_BUFFERED, FILE_READ_ACCESS | FILE_WRITE_ACCESS)
#define IOCTL_DISK_UPDATE_PROPERTIES        DISK_CTL_CODE(0x0050U, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_DISK_CHECK_VERIFY             DISK_CTL_CODE(0x0200U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_MEDIA_REMOVAL            DISK_CTL_CODE(0x0201U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_EJECT_MEDIA              DISK_CTL_CODE(0x0202U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_LOAD_MEDIA               DISK_CTL_CODE(0x0203U, METHOD_BUFFERED, FILE_READ_ACCESS)
#define IOCTL_DISK_GET_MEDIA_TYPES          DISK_CTL_CODE(0x0300U, METHOD_BUFFERED, FILE_ANY_ACCESS)

/* IOCTL classifier IDs returned by disk_classify_ioctl() */
#define DISK_IOCTL_CLASS_UNKNOWN            0U
#define DISK_IOCTL_CLASS_GET_GEOMETRY       1U
#define DISK_IOCTL_CLASS_GET_GEOMETRY_EX    2U
#define DISK_IOCTL_CLASS_GET_LENGTH_INFO    3U
#define DISK_IOCTL_CLASS_GET_PART_INFO      4U
#define DISK_IOCTL_CLASS_GET_PART_INFO_EX   5U
#define DISK_IOCTL_CLASS_GET_DRIVE_LAYOUT   6U
#define DISK_IOCTL_CLASS_GET_DRIVE_LAYOUT_EX 7U
#define DISK_IOCTL_CLASS_IS_WRITABLE        8U
#define DISK_IOCTL_CLASS_CHECK_VERIFY       9U
#define DISK_IOCTL_CLASS_GET_CACHE_INFO     10U
#define DISK_IOCTL_CLASS_SET_CACHE_INFO     11U
#define DISK_IOCTL_CLASS_GET_WC_STATE       12U
#define DISK_IOCTL_CLASS_VERIFY             13U
#define DISK_IOCTL_CLASS_REASSIGN_BLOCKS    14U
#define DISK_IOCTL_CLASS_SET_PART_INFO      15U
#define DISK_IOCTL_CLASS_SET_DRIVE_LAYOUT   16U
#define DISK_IOCTL_CLASS_CREATE_DISK        17U
#define DISK_IOCTL_CLASS_DELETE_LAYOUT      18U
#define DISK_IOCTL_CLASS_UPDATE_SIZE        19U
#define DISK_IOCTL_CLASS_UPDATE_PROPS       20U
#define DISK_IOCTL_CLASS_MEDIA_REMOVAL      21U
#define DISK_IOCTL_CLASS_EJECT_MEDIA        22U
#define DISK_IOCTL_CLASS_LOAD_MEDIA         23U
#define DISK_IOCTL_CLASS_GET_MEDIA_TYPES    24U

/* ---- Static buffers (64 KiB wasm32 stack limit, zero imports) ---- */

#define CDB_BUF_SIZE        16U
#define MODE_BUF_SIZE       64U
#define STR_BUF_SIZE        128U
#define OUT_SLOT_COUNT      12U

static uint8_t g_cdb[CDB_BUF_SIZE];
static uint8_t g_mode[MODE_BUF_SIZE];
static uint8_t g_str[STR_BUF_SIZE];
static uint32_t g_out_u32[OUT_SLOT_COUNT];

/* Partition table cache state (drivers/storage/disk/part.c) */
static uint8_t g_pt_cache_valid;
static uint32_t g_pt_cache_style;

/* ---- Static freestanding byte helpers (no libc memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; ++i) {
        dst[i] = 0U;
    }
}

static void zero_out_slots(void) {
    uint32_t i;
    for (i = 0U; i < OUT_SLOT_COUNT; ++i) {
        g_out_u32[i] = 0U;
    }
}

static void put_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFU);
    p[1] = (uint8_t)(v & 0xFFU);
}

static void put_be24(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 16) & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)(v & 0xFFU);
}

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFU);
    p[1] = (uint8_t)((v >> 16) & 0xFFU);
    p[2] = (uint8_t)((v >> 8) & 0xFFU);
    p[3] = (uint8_t)(v & 0xFFU);
}

static uint32_t get_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t get_be24(const uint8_t *p) {
    return ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | (uint32_t)p[2];
}

static uint32_t get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static uint32_t is_trim_char(uint8_t c) {
    return (c <= 0x20U || c == 0x7FU) ? 1U : 0U;
}

static uint32_t append_u32_dec(uint8_t *dst, uint32_t pos, uint32_t max_len, uint32_t val) {
    uint8_t tmp[10];
    uint32_t n = 0U;
    if (val == 0U) {
        if (pos < max_len) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }
    while (val != 0U && n < 10U) {
        tmp[n++] = (uint8_t)('0' + (val % 10U));
        val /= 10U;
    }
    while (n > 0U && pos < max_len) {
        dst[pos++] = tmp[--n];
    }
    return pos;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t max_len, const char *s) {
    uint32_t i = 0U;
    while (s[i] != '\0' && pos < max_len) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

/* Overflow-safe 64-bit unsigned multiply using 32-bit partial products.
 * Avoids __multi3 emission on wasm32. Computes (a_lo + a_hi * 2^32) * b.
 * Returns 1 if overflow occurred beyond 64 bits, 0 otherwise. */
static uint32_t mul_u64_u32(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b,
    uint32_t *out_lo,
    uint32_t *out_hi
) {
    uint32_t a0 = a_lo & 0xFFFFU;
    uint32_t a1 = a_lo >> 16;
    uint32_t b0 = b & 0xFFFFU;
    uint32_t b1 = b >> 16;

    uint32_t p00 = a0 * b0;
    uint32_t p01 = a0 * b1;
    uint32_t p10 = a1 * b0;
    uint32_t p11 = a1 * b1;

    uint32_t mid = (p00 >> 16) + (p01 & 0xFFFFU) + (p10 & 0xFFFFU);
    uint32_t lo = (p00 & 0xFFFFU) | ((mid & 0xFFFFU) << 16);
    uint32_t carry = (mid >> 16) + (p01 >> 16) + (p10 >> 16);
    uint32_t lo_mul_hi = p11 + carry;
    uint32_t overflow = 0U;

    /* High word contribution: a_hi * b must fit in 32 bits */
    uint32_t h0 = a_hi & 0xFFFFU;
    uint32_t h1 = a_hi >> 16;
    uint32_t hp00 = h0 * b0;
    uint32_t hp01 = h0 * b1;
    uint32_t hp10 = h1 * b0;
    uint32_t hp11 = h1 * b1;

    uint32_t hmid = (hp00 >> 16) + (hp01 & 0xFFFFU) + (hp10 & 0xFFFFU);
    uint32_t h_lo = (hp00 & 0xFFFFU) | ((hmid & 0xFFFFU) << 16);
    uint32_t h_hi = hp11 + (hmid >> 16) + (hp01 >> 16) + (hp10 >> 16);

    if (h_hi != 0U) {
        overflow = 1U;
    }

    uint32_t hi = lo_mul_hi + h_lo;
    if (hi < lo_mul_hi) {
        overflow = 1U;
    }

    *out_lo = lo;
    *out_hi = hi;
    return overflow;
}

/* ---- Buffer accessors ---- */

WASM_EXPORT uint32_t disk_get_cdb_ptr(void) {
    return (uint32_t)(uintptr_t)g_cdb;
}

WASM_EXPORT uint32_t disk_get_mode_ptr(void) {
    return (uint32_t)(uintptr_t)g_mode;
}

WASM_EXPORT uint32_t disk_get_str_ptr(void) {
    return (uint32_t)(uintptr_t)g_str;
}

WASM_EXPORT uint32_t disk_get_out_u32(uint32_t index) {
    if (index >= OUT_SLOT_COUNT) {
        return 0U;
    }
    return g_out_u32[index];
}

WASM_EXPORT uint8_t disk_get_cdb_byte(uint32_t index) {
    if (index >= CDB_BUF_SIZE) {
        return 0U;
    }
    return g_cdb[index];
}

WASM_EXPORT void disk_set_cdb_byte(uint32_t index, uint8_t value) {
    if (index < CDB_BUF_SIZE) {
        g_cdb[index] = value;
    }
}

WASM_EXPORT uint8_t disk_get_mode_byte(uint32_t index) {
    if (index >= MODE_BUF_SIZE) {
        return 0U;
    }
    return g_mode[index];
}

WASM_EXPORT void disk_set_mode_byte(uint32_t index, uint8_t value) {
    if (index < MODE_BUF_SIZE) {
        g_mode[index] = value;
    }
}

WASM_EXPORT uint8_t disk_get_str_byte(uint32_t index) {
    if (index >= STR_BUF_SIZE) {
        return 0U;
    }
    return g_str[index];
}

WASM_EXPORT void disk_set_str_byte(uint32_t index, uint8_t value) {
    if (index < STR_BUF_SIZE) {
        g_str[index] = value;
    }
}

/* ---- CDB builders & decoders (disk.c DiskIoctlVerify, scsi.h CDB10/16) ---- */

WASM_EXPORT uint32_t disk_build_read10(uint32_t lba, uint32_t blocks, uint8_t flags) {
    if (blocks > 0xFFFFU) {
        return 0U;
    }
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_READ;
    g_cdb[1] = flags;
    put_be32(&g_cdb[2], lba);
    put_be16(&g_cdb[7], blocks);
    return 10U;
}

WASM_EXPORT uint32_t disk_build_write10(uint32_t lba, uint32_t blocks, uint8_t flags) {
    if (blocks > 0xFFFFU) {
        return 0U;
    }
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_WRITE;
    g_cdb[1] = flags;
    put_be32(&g_cdb[2], lba);
    put_be16(&g_cdb[7], blocks);
    return 10U;
}

WASM_EXPORT uint32_t disk_build_verify10(uint32_t lba, uint32_t blocks, uint8_t bytchk) {
    if (blocks > 0xFFFFU) {
        return 0U;
    }
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_VERIFY;
    g_cdb[1] = (uint8_t)(bytchk & 0x02U);
    put_be32(&g_cdb[2], lba);
    put_be16(&g_cdb[7], blocks);
    return 10U;
}

WASM_EXPORT uint32_t disk_build_sync_cache(uint32_t lba, uint32_t blocks, uint8_t immed) {
    if (blocks > 0xFFFFU) {
        return 0U;
    }
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_SYNCHRONIZE_CACHE;
    g_cdb[1] = (uint8_t)(immed ? 0x02U : 0x00U);
    put_be32(&g_cdb[2], lba);
    put_be16(&g_cdb[7], blocks);
    return 10U;
}

WASM_EXPORT uint32_t disk_build_read_capacity10(uint32_t lba, uint8_t pmi) {
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_READ_CAPACITY;
    put_be32(&g_cdb[2], lba);
    g_cdb[8] = (uint8_t)(pmi ? 0x01U : 0x00U);
    return 10U;
}

WASM_EXPORT uint32_t disk_build_read16(uint32_t lba_lo, uint32_t lba_hi, uint32_t blocks, uint8_t flags) {
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_READ16;
    g_cdb[1] = flags;
    put_be32(&g_cdb[2], lba_hi);
    put_be32(&g_cdb[6], lba_lo);
    put_be32(&g_cdb[10], blocks);
    return 16U;
}

WASM_EXPORT uint32_t disk_build_write16(uint32_t lba_lo, uint32_t lba_hi, uint32_t blocks, uint8_t flags) {
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_WRITE16;
    g_cdb[1] = flags;
    put_be32(&g_cdb[2], lba_hi);
    put_be32(&g_cdb[6], lba_lo);
    put_be32(&g_cdb[10], blocks);
    return 16U;
}

WASM_EXPORT uint32_t disk_build_read_capacity16(uint32_t alloc_len, uint8_t pmi) {
    zero_bytes(g_cdb, CDB_BUF_SIZE);
    g_cdb[0] = SCSIOP_SERVICE_ACTION_IN16;
    g_cdb[1] = SERVICE_ACTION_READ_CAP16;
    put_be32(&g_cdb[10], alloc_len);
    g_cdb[14] = (uint8_t)(pmi ? 0x01U : 0x00U);
    return 16U;
}

WASM_EXPORT uint32_t disk_decode_cdb_opcode(void) {
    return (uint32_t)g_cdb[0];
}

/* Decodes g_cdb into g_out_u32:
 *   [0] opcode
 *   [1] lba_lo
 *   [2] lba_hi
 *   [3] blocks (or alloc_len for READ_CAPACITY_16)
 *   [4] flags (or service action for 0x9E)
 *   [5] cdb_len (10 or 16)
 * Returns cdb_len on recognized opcode, 0 otherwise. */
WASM_EXPORT uint32_t disk_decode_cdb(void) {
    uint8_t op = g_cdb[0];
    zero_out_slots();
    g_out_u32[0] = (uint32_t)op;

    switch (op) {
    case SCSIOP_READ:
    case SCSIOP_WRITE:
    case SCSIOP_VERIFY:
    case SCSIOP_SYNCHRONIZE_CACHE:
        g_out_u32[1] = get_be32(&g_cdb[2]);
        g_out_u32[2] = 0U;
        g_out_u32[3] = get_be16(&g_cdb[7]);
        g_out_u32[4] = (uint32_t)g_cdb[1];
        g_out_u32[5] = 10U;
        return 10U;

    case SCSIOP_READ_CAPACITY:
        g_out_u32[1] = get_be32(&g_cdb[2]);
        g_out_u32[2] = 0U;
        g_out_u32[3] = 0U;
        g_out_u32[4] = (uint32_t)(g_cdb[8] & 0x01U);
        g_out_u32[5] = 10U;
        return 10U;

    case SCSIOP_READ16:
    case SCSIOP_WRITE16:
        g_out_u32[1] = get_be32(&g_cdb[6]);
        g_out_u32[2] = get_be32(&g_cdb[2]);
        g_out_u32[3] = get_be32(&g_cdb[10]);
        g_out_u32[4] = (uint32_t)g_cdb[1];
        g_out_u32[5] = 16U;
        return 16U;

    case SCSIOP_SERVICE_ACTION_IN16:
        g_out_u32[1] = get_be32(&g_cdb[6]);
        g_out_u32[2] = get_be32(&g_cdb[2]);
        g_out_u32[3] = get_be32(&g_cdb[10]);
        g_out_u32[4] = (uint32_t)(g_cdb[1] & 0x1FU);
        g_out_u32[5] = 16U;
        return 16U;

    default:
        return 0U;
    }
}

/* Timeout scaling from drivers/storage/disk/disk.c:3801 (DiskIoctlVerify). */
WASM_EXPORT uint32_t disk_verify_timeout(uint32_t num_sectors, uint32_t base_timeout) {
    uint32_t units = (num_sectors + 0x7FU) >> 7;
    if (units == 0U) {
        units = 1U;
    }
    return units * base_timeout;
}

/* ---- Geometry, CHS, overflow-safe capacity, alignment validators ---- */

/* Computes total disk capacity in bytes from (last_lba + 1) * block_size.
 * Writes g_out_u32[0]=cap_lo, [1]=cap_hi, [2]=overflow_flag.
 * Returns 1 if valid and no 64-bit overflow, 0 otherwise. */
WASM_EXPORT uint32_t disk_calc_capacity_lo_hi(
    uint32_t last_lba_lo,
    uint32_t last_lba_hi,
    uint32_t block_size
) {
    uint32_t total_lo = last_lba_lo + 1U;
    uint32_t total_hi = last_lba_hi + ((total_lo == 0U) ? 1U : 0U);
    uint32_t cap_lo = 0U;
    uint32_t cap_hi = 0U;
    uint32_t overflow = 0U;

    zero_out_slots();
    if (block_size == 0U) {
        g_out_u32[2] = 1U;
        return 0U;
    }
    /* (0xFFFFFFFF, 0xFFFFFFFF) + 1 wraps 64-bit LBA count to 0. */
    if (total_lo == 0U && total_hi == 0U) {
        g_out_u32[2] = 1U;
        return 0U;
    }

    overflow = mul_u64_u32(total_lo, total_hi, block_size, &cap_lo, &cap_hi);
    g_out_u32[0] = cap_lo;
    g_out_u32[1] = cap_hi;
    g_out_u32[2] = overflow;
    return (overflow == 0U) ? 1U : 0U;
}

/* Decodes 8-byte big-endian READ_CAPACITY(10) response placed in g_mode[0..7].
 * Writes g_out_u32: [0]=last_lba, [1]=block_size, [2]=cap_lo, [3]=cap_hi, [4]=overflow. */
WASM_EXPORT uint32_t disk_decode_read_capacity10(void) {
    uint32_t last_lba = get_be32(&g_mode[0]);
    uint32_t block_size = get_be32(&g_mode[4]);
    uint32_t cap_lo = 0U;
    uint32_t cap_hi = 0U;
    uint32_t ok;

    ok = disk_calc_capacity_lo_hi(last_lba, 0U, block_size);
    cap_lo = g_out_u32[0];
    cap_hi = g_out_u32[1];
    g_out_u32[0] = last_lba;
    g_out_u32[1] = block_size;
    g_out_u32[2] = cap_lo;
    g_out_u32[3] = cap_hi;
    g_out_u32[4] = (ok == 0U) ? 1U : 0U;
    return ok;
}

/* Decodes 12-byte big-endian READ_CAPACITY(16) response prefix in g_mode[0..11].
 * Writes g_out_u32: [0]=last_lba_lo, [1]=last_lba_hi, [2]=block_size,
 *                   [3]=cap_lo, [4]=cap_hi, [5]=overflow. */
WASM_EXPORT uint32_t disk_decode_read_capacity16(void) {
    uint32_t last_lba_hi = get_be32(&g_mode[0]);
    uint32_t last_lba_lo = get_be32(&g_mode[4]);
    uint32_t block_size = get_be32(&g_mode[8]);
    uint32_t cap_lo = 0U;
    uint32_t cap_hi = 0U;
    uint32_t ok;

    ok = disk_calc_capacity_lo_hi(last_lba_lo, last_lba_hi, block_size);
    cap_lo = g_out_u32[0];
    cap_hi = g_out_u32[1];
    g_out_u32[0] = last_lba_lo;
    g_out_u32[1] = last_lba_hi;
    g_out_u32[2] = block_size;
    g_out_u32[3] = cap_lo;
    g_out_u32[4] = cap_hi;
    g_out_u32[5] = (ok == 0U) ? 1U : 0U;
    return ok;
}

WASM_EXPORT uint32_t disk_is_power_of_two(uint32_t v) {
    return (v != 0U && (v & (v - 1U)) == 0U) ? 1U : 0U;
}

/* Computes CHS cylinder count for total_sectors using heads and sectors_per_track.
 * Defaults to 255 heads and 63 sectors/track if 0 is passed.
 * Writes g_out_u32: [0]=cylinders, [1]=heads, [2]=spt, [3]=remainder_sectors. */
WASM_EXPORT uint32_t disk_calc_chs(uint32_t total_sectors, uint32_t heads, uint32_t sectors_per_track) {
    uint32_t h = (heads != 0U) ? heads : 255U;
    uint32_t s = (sectors_per_track != 0U) ? sectors_per_track : 63U;
    uint32_t per_cyl = h * s;
    uint32_t cyls = 0U;
    uint32_t rem = 0U;

    zero_out_slots();
    if (per_cyl == 0U || h > 255U || s > 63U) {
        return 0U;
    }
    cyls = total_sectors / per_cyl;
    rem = total_sectors % per_cyl;
    g_out_u32[0] = cyls;
    g_out_u32[1] = h;
    g_out_u32[2] = s;
    g_out_u32[3] = rem;
    return cyls;
}

WASM_EXPORT uint32_t disk_lba_to_chs(uint32_t lba, uint32_t heads, uint32_t sectors_per_track) {
    uint32_t h = (heads != 0U) ? heads : 255U;
    uint32_t s = (sectors_per_track != 0U) ? sectors_per_track : 63U;
    uint32_t per_cyl = h * s;
    uint32_t rem;

    zero_out_slots();
    if (per_cyl == 0U) {
        return 0U;
    }
    g_out_u32[0] = lba / per_cyl;
    rem = lba % per_cyl;
    g_out_u32[1] = rem / s;
    g_out_u32[2] = (rem % s) + 1U;
    return 1U;
}

WASM_EXPORT uint32_t disk_chs_to_lba(
    uint32_t cyl,
    uint32_t head,
    uint32_t sector_1based,
    uint32_t heads,
    uint32_t sectors_per_track
) {
    if (heads == 0U || sectors_per_track == 0U) {
        return 0xFFFFFFFFU;
    }
    if (head >= heads || sector_1based == 0U || sector_1based > sectors_per_track) {
        return 0xFFFFFFFFU;
    }
    return ((cyl * heads) + head) * sectors_per_track + (sector_1based - 1U);
}

/* Matches DiskReadWriteVerification() in drivers/storage/disk/disk.c:637-747.
 * Checks 64-bit ending offset against partition length and sector alignment
 * of transfer length (residualBytes = length & (BytesPerSector - 1)). */
WASM_EXPORT uint32_t disk_validate_rw(
    uint32_t offset_lo,
    uint32_t offset_hi,
    uint32_t length,
    uint32_t part_len_lo,
    uint32_t part_len_hi,
    uint32_t bytes_per_sector,
    uint8_t is_fdo,
    uint32_t ready_status
) {
    uint32_t end_lo;
    uint32_t end_hi;
    uint32_t overflow = 0U;
    uint32_t out_of_range = 0U;
    uint32_t residual;

    if (disk_is_power_of_two(bytes_per_sector) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    end_lo = offset_lo + length;
    end_hi = offset_hi + ((end_lo < offset_lo) ? 1U : 0U);
    if (end_hi < offset_hi) {
        overflow = 1U;
    }

    if (overflow != 0U || end_hi > part_len_hi || (end_hi == part_len_hi && end_lo > part_len_lo)) {
        out_of_range = 1U;
    }

    residual = length & (bytes_per_sector - 1U);

    if (out_of_range != 0U || residual != 0U) {
        if ((ready_status & 0x80000000U) != 0U) {
            return ready_status;
        }
        if (is_fdo != 0U && residual == 0U && overflow == 0U) {
            return STATUS_SUCCESS;
        }
        return STATUS_INVALID_PARAMETER;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t disk_is_aligned(uint32_t offset_lo, uint32_t length, uint32_t bytes_per_sector) {
    uint32_t mask;
    if (disk_is_power_of_two(bytes_per_sector) == 0U) {
        return 0U;
    }
    mask = bytes_per_sector - 1U;
    return (((offset_lo & mask) == 0U) && ((length & mask) == 0U)) ? 1U : 0U;
}

/* ---- Mode Page 0x08 (Caching), 0x03 (Format Device), 0x04 (Rigid Geometry) ---- */

/* Encodes SCSI MODE_CACHING_PAGE (0x08, public/ddk/inc/scsi.h:2231) into g_mode[0..19]. */
WASM_EXPORT uint32_t disk_encode_mode_caching(
    uint8_t savable,
    uint8_t wce,
    uint8_t rcd,
    uint8_t mf,
    uint32_t write_ret_prio,
    uint32_t read_ret_prio,
    uint32_t disable_prefetch,
    uint32_t min_prefetch,
    uint32_t max_prefetch,
    uint32_t max_prefetch_ceil
) {
    zero_bytes(g_mode, MODE_BUF_SIZE);
    g_mode[0] = (uint8_t)((MODE_PAGE_CACHING & 0x3FU) | (savable ? 0x80U : 0x00U));
    g_mode[1] = MODE_PAGE_CACHING_LEN;
    g_mode[2] = (uint8_t)((rcd ? 0x01U : 0x00U) | (mf ? 0x02U : 0x00U) | (wce ? 0x04U : 0x00U));
    g_mode[3] = (uint8_t)(((read_ret_prio & 0x0FU) << 4) | (write_ret_prio & 0x0FU));
    put_be16(&g_mode[4], disable_prefetch);
    put_be16(&g_mode[6], min_prefetch);
    put_be16(&g_mode[8], max_prefetch);
    put_be16(&g_mode[10], max_prefetch_ceil);
    return 20U;
}

/* Decodes MODE_CACHING_PAGE (0x08) from g_mode into g_out_u32:
 *   [0] PageSavable, [1] WCE, [2] RCD, [3] MultiplicationFactor,
 *   [4] WriteRetensionPriority, [5] ReadRetensionPriority,
 *   [6] DisablePrefetchTransfer, [7] MinimumPrefetch,
 *   [8] MaximumPrefetch, [9] MaximumPrefetchCeiling. */
WASM_EXPORT uint32_t disk_decode_mode_caching(void) {
    zero_out_slots();
    if ((g_mode[0] & 0x3FU) != MODE_PAGE_CACHING || g_mode[1] < MODE_PAGE_CACHING_LEN) {
        return 0U;
    }
    g_out_u32[0] = (uint32_t)((g_mode[0] >> 7) & 0x01U);
    g_out_u32[1] = (uint32_t)((g_mode[2] >> 2) & 0x01U);
    g_out_u32[2] = (uint32_t)(g_mode[2] & 0x01U);
    g_out_u32[3] = (uint32_t)((g_mode[2] >> 1) & 0x01U);
    g_out_u32[4] = (uint32_t)(g_mode[3] & 0x0FU);
    g_out_u32[5] = (uint32_t)((g_mode[3] >> 4) & 0x0FU);
    g_out_u32[6] = get_be16(&g_mode[4]);
    g_out_u32[7] = get_be16(&g_mode[6]);
    g_out_u32[8] = get_be16(&g_mode[8]);
    g_out_u32[9] = get_be16(&g_mode[10]);
    return 1U;
}

/* Updates Mode Page 0x08 in place per DiskSetCacheInformation() (disk.c:4544):
 * clears PageSavable, sets ReadDisableCache = !read_enabled, WriteCacheEnable = write_enabled. */
WASM_EXPORT uint32_t disk_cache_set_enabled(uint8_t write_enabled, uint8_t read_enabled) {
    if ((g_mode[0] & 0x3FU) != MODE_PAGE_CACHING || g_mode[1] < MODE_PAGE_CACHING_LEN) {
        return STATUS_NOT_SUPPORTED;
    }
    g_mode[0] = (uint8_t)(g_mode[0] & 0x7FU);
    g_mode[2] = (uint8_t)((g_mode[2] & 0xFAU) |
                          (write_enabled ? 0x04U : 0x00U) |
                          (read_enabled ? 0x00U : 0x01U));
    return STATUS_SUCCESS;
}

/* Encodes SCSI MODE_FORMAT_PAGE (0x03, public/ddk/inc/scsi.h:2331) into g_mode[0..23]. */
WASM_EXPORT uint32_t disk_encode_mode_format(
    uint8_t savable,
    uint32_t tracks_per_zone,
    uint32_t sectors_per_track,
    uint32_t bytes_per_sector,
    uint32_t interleave,
    uint8_t format_flags
) {
    zero_bytes(g_mode, MODE_BUF_SIZE);
    g_mode[0] = (uint8_t)((MODE_PAGE_FORMAT_DEVICE & 0x3FU) | (savable ? 0x80U : 0x00U));
    g_mode[1] = MODE_PAGE_FORMAT_LEN;
    put_be16(&g_mode[2], tracks_per_zone);
    put_be16(&g_mode[10], sectors_per_track);
    put_be16(&g_mode[12], bytes_per_sector);
    put_be16(&g_mode[14], interleave);
    g_mode[20] = format_flags;
    return 24U;
}

/* Decodes MODE_FORMAT_PAGE (0x03) from g_mode into g_out_u32:
 *   [0] PageSavable, [1] TracksPerZone, [2] SectorsPerTrack,
 *   [3] BytesPerPhysicalSector, [4] Interleave, [5] format_flags. */
WASM_EXPORT uint32_t disk_decode_mode_format(void) {
    zero_out_slots();
    if ((g_mode[0] & 0x3FU) != MODE_PAGE_FORMAT_DEVICE || g_mode[1] < MODE_PAGE_FORMAT_LEN) {
        return 0U;
    }
    g_out_u32[0] = (uint32_t)((g_mode[0] >> 7) & 0x01U);
    g_out_u32[1] = get_be16(&g_mode[2]);
    g_out_u32[2] = get_be16(&g_mode[10]);
    g_out_u32[3] = get_be16(&g_mode[12]);
    g_out_u32[4] = get_be16(&g_mode[14]);
    g_out_u32[5] = (uint32_t)g_mode[20];
    return 1U;
}

/* Encodes SCSI MODE_RIGID_GEOMETRY_PAGE (0x04, public/ddk/inc/scsi.h:2357) into g_mode[0..23]. */
WASM_EXPORT uint32_t disk_encode_mode_rigid_geometry(
    uint8_t savable,
    uint32_t cylinders,
    uint8_t heads,
    uint32_t write_precomp,
    uint32_t landing_zone,
    uint32_t rotation_rate
) {
    zero_bytes(g_mode, MODE_BUF_SIZE);
    g_mode[0] = (uint8_t)((MODE_PAGE_RIGID_GEOMETRY & 0x3FU) | (savable ? 0x80U : 0x00U));
    g_mode[1] = MODE_PAGE_RIGID_GEOM_LEN;
    put_be24(&g_mode[2], cylinders);
    g_mode[5] = heads;
    put_be24(&g_mode[6], write_precomp);
    put_be24(&g_mode[14], landing_zone);
    put_be16(&g_mode[20], rotation_rate);
    return 24U;
}

/* Decodes MODE_RIGID_GEOMETRY_PAGE (0x04) from g_mode into g_out_u32:
 *   [0] PageSavable, [1] NumberOfCylinders, [2] NumberOfHeads,
 *   [3] StartWritePrecom, [4] LandZoneCylinder, [5] RotationRate. */
WASM_EXPORT uint32_t disk_decode_mode_rigid_geometry(void) {
    zero_out_slots();
    if ((g_mode[0] & 0x3FU) != MODE_PAGE_RIGID_GEOMETRY || g_mode[1] < MODE_PAGE_RIGID_GEOM_LEN) {
        return 0U;
    }
    g_out_u32[0] = (uint32_t)((g_mode[0] >> 7) & 0x01U);
    g_out_u32[1] = get_be24(&g_mode[2]);
    g_out_u32[2] = (uint32_t)g_mode[5];
    g_out_u32[3] = get_be24(&g_mode[6]);
    g_out_u32[4] = get_be24(&g_mode[14]);
    g_out_u32[5] = get_be16(&g_mode[20]);
    return 1U;
}

/* ---- HWID, Friendly Name, and Device Name formatting helpers ---- */

/* Trims leading and trailing spaces/control chars in g_str[0..max_len-1] in place. */
WASM_EXPORT uint32_t disk_trim_inquiry_string(uint32_t max_len) {
    uint32_t len = (max_len > STR_BUF_SIZE - 1U) ? (STR_BUF_SIZE - 1U) : max_len;
    uint32_t start = 0U;
    uint32_t end = len;
    uint32_t i;
    uint32_t out_len;

    while (start < end && is_trim_char(g_str[start]) != 0U) {
        ++start;
    }
    while (end > start && is_trim_char(g_str[end - 1U]) != 0U) {
        --end;
    }
    out_len = end - start;
    if (start > 0U) {
        for (i = 0U; i < out_len; ++i) {
            g_str[i] = g_str[start + i];
        }
    }
    g_str[out_len] = 0U;
    return out_len;
}

/* Formats Friendly Name into g_str[64..127] from vendor at g_str[0..vendor_len]
 * and product at g_str[32..32+product_len], collapsing outer whitespace. */
WASM_EXPORT uint32_t disk_format_friendly_name(uint32_t vendor_len, uint32_t product_len) {
    uint32_t v_len = (vendor_len > 32U) ? 32U : vendor_len;
    uint32_t p_len = (product_len > 32U) ? 32U : product_len;
    uint32_t vs = 0U, ve = v_len;
    uint32_t ps = 0U, pe = p_len;
    uint32_t pos = 64U;
    uint32_t i;

    while (vs < ve && is_trim_char(g_str[vs]) != 0U) {
        ++vs;
    }
    while (ve > vs && is_trim_char(g_str[ve - 1U]) != 0U) {
        --ve;
    }
    while (ps < pe && is_trim_char(g_str[32U + ps]) != 0U) {
        ++ps;
    }
    while (pe > ps && is_trim_char(g_str[32U + pe - 1U]) != 0U) {
        --pe;
    }

    for (i = vs; i < ve && pos < STR_BUF_SIZE - 1U; ++i) {
        g_str[pos++] = g_str[i];
    }
    if (ve > vs && pe > ps && pos < STR_BUF_SIZE - 1U) {
        g_str[pos++] = (uint8_t)' ';
    }
    for (i = ps; i < pe && pos < STR_BUF_SIZE - 1U; ++i) {
        g_str[pos++] = g_str[32U + i];
    }
    g_str[pos] = 0U;
    return pos - 64U;
}

/* Formats FDO device name per DiskGenerateDeviceName() (drivers/storage/disk/pnp.c:816):
 *   \Device\Harddisk%u\DR%u
 * Written to g_str[0..]. */
WASM_EXPORT uint32_t disk_format_fdo_name(uint32_t device_num, uint32_t seq_num) {
    uint32_t pos = 0U;
    pos = append_cstr(g_str, pos, STR_BUF_SIZE - 1U, "\\Device\\Harddisk");
    pos = append_u32_dec(g_str, pos, STR_BUF_SIZE - 1U, device_num);
    pos = append_cstr(g_str, pos, STR_BUF_SIZE - 1U, "\\DR");
    pos = append_u32_dec(g_str, pos, STR_BUF_SIZE - 1U, seq_num);
    g_str[pos] = 0U;
    return pos;
}

static uint32_t append_hwid_field(
    uint32_t pos,
    uint32_t src_off,
    uint32_t src_len,
    uint32_t target_len
) {
    uint32_t i;
    for (i = 0U; i < target_len && pos < STR_BUF_SIZE - 1U; ++i) {
        uint8_t c = (i < src_len) ? g_str[src_off + i] : (uint8_t)' ';
        g_str[pos++] = (c <= 0x20U || c == 0x7FU) ? (uint8_t)'_' : c;
    }
    return pos;
}

/* Formats NT 5.1 disk Hardware ID into g_str[64..127]:
 *   bus_prefix_code: 0 -> "SCSI\\Disk", 1 -> "IDE\\Disk", 2 -> "GenDisk".
 * For SCSI/IDE, reads vendor at g_str[0..vendor_len], product at g_str[16..16+product_len],
 * revision at g_str[48..48+rev_len] and pads/replaces spaces with '_' (8/16/4 chars). */
WASM_EXPORT uint32_t disk_format_hwid(
    uint32_t bus_prefix_code,
    uint32_t vendor_len,
    uint32_t product_len,
    uint32_t rev_len
) {
    uint32_t pos = 64U;
    if (bus_prefix_code == 2U) {
        pos = append_cstr(g_str, pos, STR_BUF_SIZE - 1U, "GenDisk");
        g_str[pos] = 0U;
        return pos - 64U;
    }
    pos = append_cstr(g_str, pos, STR_BUF_SIZE - 1U,
                      (bus_prefix_code == 1U) ? "IDE\\Disk" : "SCSI\\Disk");
    pos = append_hwid_field(pos, 0U, (vendor_len > 8U) ? 8U : vendor_len, 8U);
    pos = append_hwid_field(pos, 16U, (product_len > 16U) ? 16U : product_len, 16U);
    pos = append_hwid_field(pos, 48U, (rev_len > 4U) ? 4U : rev_len, 4U);
    g_str[pos] = 0U;
    return pos - 64U;
}

/* ---- Partition table cache helpers (drivers/storage/disk/part.c) ---- */

WASM_EXPORT uint32_t disk_pt_cache_state(void) {
    return (uint32_t)g_pt_cache_valid;
}

WASM_EXPORT uint32_t disk_pt_cache_set_valid(
    uint8_t valid,
    uint32_t partition_style,
    uint8_t disable_gpt
) {
    if (disable_gpt != 0U && partition_style == PARTITION_STYLE_GPT) {
        g_pt_cache_valid = 0U;
        return STATUS_NOT_SUPPORTED;
    }
    g_pt_cache_valid = valid ? 1U : 0U;
    g_pt_cache_style = partition_style;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t disk_pt_cache_invalidate(void) {
    uint32_t prev = (uint32_t)g_pt_cache_valid;
    g_pt_cache_valid = 0U;
    return prev;
}

/* ---- IOCTL_DISK_* classifier (public/ddk/inc/ntdddisk.h) ---- */

WASM_EXPORT uint32_t disk_classify_ioctl(uint32_t code) {
    switch (code) {
    case IOCTL_DISK_GET_DRIVE_GEOMETRY:     return DISK_IOCTL_CLASS_GET_GEOMETRY;
    case IOCTL_DISK_GET_DRIVE_GEOMETRY_EX:  return DISK_IOCTL_CLASS_GET_GEOMETRY_EX;
    case IOCTL_DISK_GET_LENGTH_INFO:        return DISK_IOCTL_CLASS_GET_LENGTH_INFO;
    case IOCTL_DISK_GET_PARTITION_INFO:     return DISK_IOCTL_CLASS_GET_PART_INFO;
    case IOCTL_DISK_GET_PARTITION_INFO_EX:  return DISK_IOCTL_CLASS_GET_PART_INFO_EX;
    case IOCTL_DISK_GET_DRIVE_LAYOUT:       return DISK_IOCTL_CLASS_GET_DRIVE_LAYOUT;
    case IOCTL_DISK_GET_DRIVE_LAYOUT_EX:    return DISK_IOCTL_CLASS_GET_DRIVE_LAYOUT_EX;
    case IOCTL_DISK_IS_WRITABLE:            return DISK_IOCTL_CLASS_IS_WRITABLE;
    case IOCTL_DISK_CHECK_VERIFY:           return DISK_IOCTL_CLASS_CHECK_VERIFY;
    case IOCTL_DISK_GET_CACHE_INFORMATION:  return DISK_IOCTL_CLASS_GET_CACHE_INFO;
    case IOCTL_DISK_SET_CACHE_INFORMATION:  return DISK_IOCTL_CLASS_SET_CACHE_INFO;
    case IOCTL_DISK_GET_WRITE_CACHE_STATE:  return DISK_IOCTL_CLASS_GET_WC_STATE;
    case IOCTL_DISK_VERIFY:                 return DISK_IOCTL_CLASS_VERIFY;
    case IOCTL_DISK_REASSIGN_BLOCKS:        return DISK_IOCTL_CLASS_REASSIGN_BLOCKS;
    case IOCTL_DISK_SET_PARTITION_INFO:     return DISK_IOCTL_CLASS_SET_PART_INFO;
    case IOCTL_DISK_SET_DRIVE_LAYOUT:       return DISK_IOCTL_CLASS_SET_DRIVE_LAYOUT;
    case IOCTL_DISK_CREATE_DISK:            return DISK_IOCTL_CLASS_CREATE_DISK;
    case IOCTL_DISK_DELETE_DRIVE_LAYOUT:    return DISK_IOCTL_CLASS_DELETE_LAYOUT;
    case IOCTL_DISK_UPDATE_DRIVE_SIZE:      return DISK_IOCTL_CLASS_UPDATE_SIZE;
    case IOCTL_DISK_UPDATE_PROPERTIES:      return DISK_IOCTL_CLASS_UPDATE_PROPS;
    case IOCTL_DISK_MEDIA_REMOVAL:          return DISK_IOCTL_CLASS_MEDIA_REMOVAL;
    case IOCTL_DISK_EJECT_MEDIA:            return DISK_IOCTL_CLASS_EJECT_MEDIA;
    case IOCTL_DISK_LOAD_MEDIA:             return DISK_IOCTL_CLASS_LOAD_MEDIA;
    case IOCTL_DISK_GET_MEDIA_TYPES:        return DISK_IOCTL_CLASS_GET_MEDIA_TYPES;
    default:                                return DISK_IOCTL_CLASS_UNKNOWN;
    }
}

/* Extracts NT CTL_CODE fields into g_out_u32:
 *   [0] device_type, [1] function, [2] method, [3] access.
 * Returns 1 if device_type == FILE_DEVICE_DISK (0x07), 0 otherwise. */
WASM_EXPORT uint32_t disk_ioctl_code_info(uint32_t code) {
    uint32_t dev_type = (code >> 16) & 0xFFFFU;
    zero_out_slots();
    g_out_u32[0] = dev_type;
    g_out_u32[1] = (code >> 2) & 0x0FFFU;
    g_out_u32[2] = code & 0x03U;
    g_out_u32[3] = (code >> 14) & 0x03U;
    return (dev_type == FILE_DEVICE_DISK) ? 1U : 0U;
}

WASM_EXPORT uint32_t disk_ioctl_requires_write(uint32_t code) {
    uint32_t access = (code >> 14) & 0x03U;
    return ((access & FILE_WRITE_ACCESS) != 0U) ? 1U : 0U;
}
