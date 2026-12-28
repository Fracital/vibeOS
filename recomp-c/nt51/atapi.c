/*
 * NT 5.1 (Windows XP SP1) ATAPI/IDE Miniport Driver (atapi.sys /
 * drivers/storage/ide/atapi) core IDENTIFY parser, ATA CHS/LBA28/LBA48
 * task-file command builder, IDE status/error to SRB_STATUS mapping,
 * ATAPI 12-byte PACKET CDB builder, and CHS <-> LBA translation helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/ide/inc/ide.h:
 *       IDENTIFY_DATA layout (words 0, 1, 3, 6, 10-19 SerialNumber,
 *       23-26 FirmwareRevision, 27-46 ModelNumber, 47 MaximumBlockTransfer,
 *       49 Capabilities, 53 TranslationFieldsValid, 54-58 current CHS,
 *       59 CurrentMultiSectorSetting, 60-61 UserAddressableSectors,
 *       62-64 SWDMA/MWDMA/AdvancedPIOModes, 80-81 revisions,
 *       83 CommandSetSupport, 86 CommandSetActive, 88 UltraDMA,
 *       100-103 Max48BitLBA[2]).
 *   - drivers/storage/ide/inc/idep.h:
 *       IDE_STATUS_ERROR (0x01), IDE_STATUS_INDEX (0x02),
 *       IDE_STATUS_CORRECTED_ERROR (0x04), IDE_STATUS_DRQ (0x08),
 *       IDE_STATUS_DSC (0x10), IDE_STATUS_DRDY (0x40),
 *       IDE_STATUS_IDLE (0x50), IDE_STATUS_BUSY (0x80).
 *   - drivers/storage/ide/atapi/atapi.h:
 *       IDE_COMMAND_* (READ 0x20, READ_EXT 0x24, READ_DMA_EXT 0x25,
 *       WRITE 0x30, WRITE_EXT 0x34, WRITE_DMA_EXT 0x35,
 *       ATAPI_PACKET 0xA0, ATAPI_IDENTIFY 0xA1, READ_DMA 0xC8,
 *       WRITE_DMA 0xCA, FLUSH_CACHE 0xE7, FLUSH_CACHE_EXT 0xEA,
 *       IDENTIFY 0xEC, SET_FEATURE 0xEF),
 *       IDE_DRIVE_SELECT_1 (0xA0), IDE_DRIVE_SELECT_2 (0x10),
 *       IDE_ERROR_* (BAD_BLOCK 0x80, DATA_ERROR 0x40, MEDIA_CHANGE 0x20,
 *       ID_NOT_FOUND 0x10, MEDIA_CHANGE_REQ 0x08, COMMAND_ABORTED 0x04,
 *       END_OF_MEDIA 0x02, ILLEGAL_LENGTH 0x01),
 *       IDE_IDDATA_DEVICE_TYPE_MASK, IDE_IDDATA_REMOVABLE,
 *       IDE_IDDATA_DRQ_TYPE_MASK, DFLAGS_*.
 *   - drivers/storage/ide/atapi/atapi.c:
 *       MapError() mapping of ATAPI sense key (errorByte >> 4) and ATA
 *       error register bits to SRB_STATUS_* and SCSI sense key/ASC/ASCQ.
 *   - public/ddk/inc/srb.h and public/ddk/inc/minitape.h:
 *       SRB_STATUS_* codes and SCSIOP_* opcodes (TEST_UNIT_READY 0x00,
 *       REQUEST_SENSE 0x03, INQUIRY 0x12, READ_CAPACITY 0x25, READ 0x28).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (atapi.h, idep.h, srb.h, minitape.h) ---- */

/* Device flags from atapi.h */
#define DFLAGS_DEVICE_PRESENT       (1U << 0)
#define DFLAGS_ATAPI_DEVICE         (1U << 1)
#define DFLAGS_REMOVABLE_DRIVE      (1U << 4)
#define DFLAGS_USE_DMA              (1U << 9)
#define DFLAGS_LBA                  (1U << 10)
#define DFLAGS_USE_UDMA             (1U << 16)
#define DFLAGS_IDENTIFY_VALID       (1U << 17)
#define DFLAGS_48BIT_LBA            (1U << 21)

/* IDE status register bits (idep.h, plus standard ATA DF bit 0x20) */
#define IDE_STATUS_ERROR            0x01U
#define IDE_STATUS_INDEX            0x02U
#define IDE_STATUS_CORRECTED_ERROR  0x04U
#define IDE_STATUS_DRQ              0x08U
#define IDE_STATUS_DSC              0x10U
#define IDE_STATUS_DEVICE_FAULT     0x20U
#define IDE_STATUS_DRDY             0x40U
#define IDE_STATUS_IDLE             0x50U
#define IDE_STATUS_BUSY             0x80U

/* Normalized classifier summary flags returned by atapi_classify_status */
#define ST_FLAG_IS_IDLE             (1U << 8)
#define ST_FLAG_READY_FOR_CMD       (1U << 9)
#define ST_FLAG_READY_FOR_DATA      (1U << 10)
#define ST_FLAG_HAS_FAULT           (1U << 11)

/* IDE error register bits (atapi.h) */
#define IDE_ERROR_ILLEGAL_LENGTH    0x01U  /* AMNF */
#define IDE_ERROR_END_OF_MEDIA      0x02U  /* TK0NF */
#define IDE_ERROR_COMMAND_ABORTED   0x04U  /* ABRT */
#define IDE_ERROR_MEDIA_CHANGE_REQ  0x08U  /* MCR */
#define IDE_ERROR_ID_NOT_FOUND      0x10U  /* IDNF */
#define IDE_ERROR_MEDIA_CHANGE      0x20U  /* MC */
#define IDE_ERROR_DATA_ERROR        0x40U  /* UNC */
#define IDE_ERROR_BAD_BLOCK         0x80U  /* BBK / ICRC */
#define IDE_ERROR_CRC_ERROR         IDE_ERROR_BAD_BLOCK

/* IDE drive select / head register constants (atapi.h) */
#define IDE_DRIVE_SELECT_1          0xA0U
#define IDE_DRIVE_SELECT_2          0x10U
#define IDE_DRIVE_SELECT_LBA        0x40U

/* IDE commands (atapi.h) */
#define IDE_COMMAND_NOP             0x00U
#define IDE_COMMAND_ATAPI_RESET     0x08U
#define IDE_COMMAND_READ            0x20U
#define IDE_COMMAND_READ_EXT        0x24U
#define IDE_COMMAND_READ_DMA_EXT    0x25U
#define IDE_COMMAND_WRITE           0x30U
#define IDE_COMMAND_WRITE_EXT       0x34U
#define IDE_COMMAND_WRITE_DMA_EXT   0x35U
#define IDE_COMMAND_ATAPI_PACKET    0xA0U
#define IDE_COMMAND_ATAPI_IDENTIFY  0xA1U
#define IDE_COMMAND_READ_DMA        0xC8U
#define IDE_COMMAND_WRITE_DMA       0xCAU
#define IDE_COMMAND_FLUSH_CACHE     0xE7U
#define IDE_COMMAND_FLUSH_CACHE_EXT 0xEAU
#define IDE_COMMAND_IDENTIFY        0xECU
#define IDE_COMMAND_SET_FEATURE     0xEFU

/* IDENTIFY_DATA GeneralConfiguration bits (atapi.h) */
#define IDE_IDDATA_DEVICE_TYPE_MASK 0xC000U
#define IDE_IDDATA_ATAPI_DEVICE     0x8000U
#define IDE_IDDATA_ATAPI_TYPE_MASK  0x1F00U
#define IDE_IDDATA_REMOVABLE        0x0080U
#define IDE_IDDATA_DRQ_TYPE_MASK    0x0060U

/* IDENTIFY_DATA Capabilities (word 49) and CommandSetSupport (word 83) */
#define IDE_IDDATA_CAP_DMA          0x0100U
#define IDE_IDDATA_CAP_LBA          0x0200U
#define IDE_IDDATA_CAP_IORDY_DIS    0x0400U
#define IDE_IDDATA_CAP_IORDY        0x0800U
#define IDE_IDDATA_CMDSET_LBA48     0x0400U

/* SRB status codes (public/ddk/inc/srb.h and minitape.h) */
#define SRB_STATUS_PENDING          0x00U
#define SRB_STATUS_SUCCESS          0x01U
#define SRB_STATUS_ABORTED          0x02U
#define SRB_STATUS_ERROR            0x04U
#define SRB_STATUS_BUSY             0x05U
#define SRB_STATUS_INVALID_REQUEST  0x06U
#define SRB_STATUS_PARITY_ERROR     0x0FU
#define SRB_STATUS_AUTOSENSE_VALID  0x80U

/* SCSI status and sense constants used in atapi.c!MapError */
#define SCSISTAT_GOOD               0x00U
#define SCSISTAT_CHECK_CONDITION    0x02U

#define SCSI_SENSE_NO_SENSE         0x00U
#define SCSI_SENSE_RECOVERED_ERROR  0x01U
#define SCSI_SENSE_NOT_READY        0x02U
#define SCSI_SENSE_MEDIUM_ERROR     0x03U
#define SCSI_SENSE_HARDWARE_ERROR   0x04U
#define SCSI_SENSE_ILLEGAL_REQUEST  0x05U
#define SCSI_SENSE_UNIT_ATTENTION   0x06U
#define SCSI_SENSE_DATA_PROTECT     0x07U
#define SCSI_SENSE_BLANK_CHECK      0x08U
#define SCSI_SENSE_ABORTED_COMMAND  0x0BU

#define SCSI_ADSENSE_NO_MEDIA       0x3AU
#define SCSI_ADSENSE_ILLEGAL_BLOCK  0x21U
#define SCSI_ADSENSE_MEDIUM_CHANGED 0x28U
#define SCSI_ADSENSE_OPERATOR_REQ   0x5AU
#define SCSI_SENSEQ_MEDIUM_REMOVAL  0x01U

/* SCSIOP opcodes for ATAPI PACKET CDBs (public/ddk/inc/minitape.h) */
#define SCSIOP_TEST_UNIT_READY      0x00U
#define SCSIOP_REQUEST_SENSE        0x03U
#define SCSIOP_INQUIRY              0x12U
#define SCSIOP_READ_CAPACITY        0x25U
#define SCSIOP_READ                 0x28U

#define LBA28_MAX_SECTORS           0x10000000U
#define LBA28_MAX_ADDR              0x0FFFFFFFU
#define LBA48_HIGH_MASK             0x0000FFFFU

/* ---- Static helpers (no libc, no memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint16_t read_le16(const uint8_t *buf, uint32_t word_idx) {
    uint32_t off = word_idx * 2U;
    return (uint16_t)((uint16_t)buf[off] | ((uint16_t)buf[off + 1U] << 8));
}

static uint32_t read_le32_words(const uint8_t *buf, uint32_t word_idx) {
    uint32_t lo = (uint32_t)read_le16(buf, word_idx);
    uint32_t hi = (uint32_t)read_le16(buf, word_idx + 1U);
    return lo | (hi << 16);
}

/*
 * ATA IDENTIFY strings store two ASCII characters per 16-bit word in
 * big-endian byte order (high byte first on wire, swapped on x86/LE).
 */
static uint32_t swap_ata_string(const uint8_t *src, uint32_t byte_len, uint8_t *dst) {
    uint32_t i;
    uint32_t end = byte_len;

    for (i = 0; i + 1U < byte_len; i += 2U) {
        dst[i]      = src[i + 1U];
        dst[i + 1U] = src[i];
    }
    while (end > 0U && (dst[end - 1U] == 0x20U || dst[end - 1U] == 0x00U)) {
        end--;
    }
    dst[end] = 0U;
    return end;
}

static int32_t highest_bit(uint32_t mask) {
    int32_t bit = -1;
    uint32_t i;
    for (i = 0; i < 16U; i++) {
        if ((mask & (1U << i)) != 0U) {
            bit = (int32_t)i;
        }
    }
    return bit;
}

/* ---- 1. 512-byte ATA IDENTIFY DEVICE parser (ide.h, atapi.h) ---- */

static uint8_t g_identify_raw[512];

typedef struct {
    uint16_t general_config;
    uint8_t  is_atapi;
    uint8_t  atapi_device_type;
    uint8_t  removable;
    uint8_t  drq_type;

    uint16_t num_cylinders;
    uint16_t num_heads;
    uint16_t sectors_per_track;
    uint16_t translation_fields_valid;
    uint16_t cur_cylinders;
    uint16_t cur_heads;
    uint16_t cur_sectors_per_track;
    uint32_t cur_sector_capacity;

    uint8_t  max_block_transfer;
    uint16_t cur_multi_sector;
    uint16_t capabilities;
    uint8_t  cap_dma;
    uint8_t  cap_lba;
    uint8_t  cap_iordy_disable;
    uint8_t  cap_iordy;

    uint32_t lba28_sectors;
    uint8_t  lba48_supported;
    uint8_t  lba48_active;
    uint32_t lba48_lo;
    uint32_t lba48_hi;

    uint8_t  swdma_support;
    uint8_t  swdma_active;
    uint8_t  mwdma_support;
    uint8_t  mwdma_active;
    uint8_t  advanced_pio_modes;
    uint8_t  udma_support;
    uint8_t  udma_active;
    uint16_t major_revision;
    uint16_t minor_revision;

    uint32_t device_flags;

    uint8_t  serial[21];
    uint32_t serial_len;
    uint8_t  firmware[9];
    uint32_t firmware_len;
    uint8_t  model[41];
    uint32_t model_len;

    uint8_t  valid;
} parsed_identify_t;

static parsed_identify_t g_id;

WASM_EXPORT uint8_t *atapi_get_identify_buf(void) {
    return g_identify_raw;
}

WASM_EXPORT uint32_t atapi_identify_parse(const uint8_t *raw512) {
    uint16_t w0;
    uint16_t w49;
    uint16_t w53;
    uint16_t w62;
    uint16_t w63;
    uint16_t w64;
    uint16_t w83;
    uint16_t w86;
    uint16_t w88;
    uint32_t flags = DFLAGS_DEVICE_PRESENT | DFLAGS_IDENTIFY_VALID;

    if (raw512 == 0) {
        g_id.valid = 0U;
        return 0U;
    }

    zero_bytes((uint8_t *)&g_id, (uint32_t)sizeof(g_id));

    w0 = read_le16(raw512, 0U);
    g_id.general_config = w0;
    g_id.is_atapi = ((w0 & IDE_IDDATA_DEVICE_TYPE_MASK) == IDE_IDDATA_ATAPI_DEVICE) ? 1U : 0U;
    g_id.atapi_device_type = (uint8_t)((w0 & IDE_IDDATA_ATAPI_TYPE_MASK) >> 8);
    g_id.removable = ((w0 & IDE_IDDATA_REMOVABLE) != 0U) ? 1U : 0U;
    g_id.drq_type = (uint8_t)((w0 & IDE_IDDATA_DRQ_TYPE_MASK) >> 5);

    g_id.num_cylinders = read_le16(raw512, 1U);
    g_id.num_heads = read_le16(raw512, 3U);
    g_id.sectors_per_track = read_le16(raw512, 6U);

    g_id.serial_len = swap_ata_string(raw512 + 20U, 20U, g_id.serial);
    g_id.firmware_len = swap_ata_string(raw512 + 46U, 8U, g_id.firmware);
    g_id.model_len = swap_ata_string(raw512 + 54U, 40U, g_id.model);

    g_id.max_block_transfer = raw512[94U]; /* word 47 low byte */
    w49 = read_le16(raw512, 49U);
    g_id.capabilities = w49;
    g_id.cap_dma = ((w49 & IDE_IDDATA_CAP_DMA) != 0U) ? 1U : 0U;
    g_id.cap_lba = ((w49 & IDE_IDDATA_CAP_LBA) != 0U) ? 1U : 0U;
    g_id.cap_iordy_disable = ((w49 & IDE_IDDATA_CAP_IORDY_DIS) != 0U) ? 1U : 0U;
    g_id.cap_iordy = ((w49 & IDE_IDDATA_CAP_IORDY) != 0U) ? 1U : 0U;

    w53 = read_le16(raw512, 53U);
    g_id.translation_fields_valid = (uint16_t)(w53 & 0x0007U);
    g_id.cur_cylinders = read_le16(raw512, 54U);
    g_id.cur_heads = read_le16(raw512, 55U);
    g_id.cur_sectors_per_track = read_le16(raw512, 56U);
    g_id.cur_sector_capacity = read_le32_words(raw512, 57U);
    g_id.cur_multi_sector = read_le16(raw512, 59U);

    g_id.lba28_sectors = read_le32_words(raw512, 60U);

    w62 = read_le16(raw512, 62U);
    g_id.swdma_support = (uint8_t)(w62 & 0x00FFU);
    g_id.swdma_active = (uint8_t)((w62 >> 8) & 0x00FFU);

    w63 = read_le16(raw512, 63U);
    g_id.mwdma_support = (uint8_t)(w63 & 0x00FFU);
    g_id.mwdma_active = (uint8_t)((w63 >> 8) & 0x00FFU);

    w64 = read_le16(raw512, 64U);
    g_id.advanced_pio_modes = (uint8_t)(w64 & 0x00FFU);

    g_id.major_revision = read_le16(raw512, 80U);
    g_id.minor_revision = read_le16(raw512, 81U);

    w83 = read_le16(raw512, 83U);
    w86 = read_le16(raw512, 86U);
    g_id.lba48_supported = ((w83 & IDE_IDDATA_CMDSET_LBA48) != 0U) ? 1U : 0U;
    g_id.lba48_active = ((w86 & IDE_IDDATA_CMDSET_LBA48) != 0U) ? 1U : 0U;

    w88 = read_le16(raw512, 88U);
    if ((w53 & 0x0004U) != 0U) {
        g_id.udma_support = (uint8_t)(w88 & 0x00FFU);
        g_id.udma_active = (uint8_t)((w88 >> 8) & 0x00FFU);
    } else {
        g_id.udma_support = 0U;
        g_id.udma_active = 0U;
    }

    if (g_id.lba48_supported != 0U) {
        g_id.lba48_lo = read_le32_words(raw512, 100U);
        g_id.lba48_hi = read_le32_words(raw512, 102U) & LBA48_HIGH_MASK;
    } else {
        g_id.lba48_lo = 0U;
        g_id.lba48_hi = 0U;
    }

    if (g_id.is_atapi != 0U) {
        flags |= DFLAGS_ATAPI_DEVICE;
    }
    if (g_id.removable != 0U) {
        flags |= DFLAGS_REMOVABLE_DRIVE;
    }
    if (g_id.cap_lba != 0U) {
        flags |= DFLAGS_LBA;
    }
    if (g_id.cap_dma != 0U && (g_id.mwdma_support != 0U || g_id.udma_support != 0U)) {
        flags |= DFLAGS_USE_DMA;
    }
    if (g_id.udma_support != 0U) {
        flags |= DFLAGS_USE_UDMA;
    }
    if (g_id.lba48_supported != 0U) {
        flags |= DFLAGS_48BIT_LBA;
    }
    g_id.device_flags = flags;
    g_id.valid = 1U;
    return 1U;
}

WASM_EXPORT uint32_t atapi_id_is_atapi(void) { return g_id.is_atapi; }
WASM_EXPORT uint32_t atapi_id_device_type(void) { return g_id.atapi_device_type; }
WASM_EXPORT uint32_t atapi_id_removable(void) { return g_id.removable; }
WASM_EXPORT uint32_t atapi_id_general_config(void) { return g_id.general_config; }
WASM_EXPORT uint32_t atapi_id_cylinders(void) { return g_id.num_cylinders; }
WASM_EXPORT uint32_t atapi_id_heads(void) { return g_id.num_heads; }
WASM_EXPORT uint32_t atapi_id_sectors_per_track(void) { return g_id.sectors_per_track; }
WASM_EXPORT uint32_t atapi_id_lba28_sectors(void) { return g_id.lba28_sectors; }
WASM_EXPORT uint32_t atapi_id_lba48_supported(void) { return g_id.lba48_supported; }
WASM_EXPORT uint32_t atapi_id_lba48_lo(void) { return g_id.lba48_lo; }
WASM_EXPORT uint32_t atapi_id_lba48_hi(void) { return g_id.lba48_hi; }
WASM_EXPORT uint32_t atapi_id_capabilities(void) { return g_id.capabilities; }
WASM_EXPORT uint32_t atapi_id_cap_lba(void) { return g_id.cap_lba; }
WASM_EXPORT uint32_t atapi_id_cap_dma(void) { return g_id.cap_dma; }
WASM_EXPORT uint32_t atapi_id_cap_iordy(void) { return g_id.cap_iordy; }
WASM_EXPORT uint32_t atapi_id_pio_modes(void) { return g_id.advanced_pio_modes; }
WASM_EXPORT uint32_t atapi_id_mwdma_support(void) { return g_id.mwdma_support; }
WASM_EXPORT uint32_t atapi_id_mwdma_active(void) { return g_id.mwdma_active; }
WASM_EXPORT uint32_t atapi_id_udma_support(void) { return g_id.udma_support; }
WASM_EXPORT uint32_t atapi_id_udma_active(void) { return g_id.udma_active; }
WASM_EXPORT uint32_t atapi_id_major_revision(void) { return g_id.major_revision; }
WASM_EXPORT uint32_t atapi_id_device_flags(void) { return g_id.device_flags; }

/* Highest supported PIO mode: ATA-2/3+ reports bits 0=PIO3, 1=PIO4 in word 64. */
WASM_EXPORT int32_t atapi_id_highest_pio(void) {
    if ((g_id.advanced_pio_modes & 0x02U) != 0U) {
        return 4;
    }
    if ((g_id.advanced_pio_modes & 0x01U) != 0U) {
        return 3;
    }
    return 0;
}

WASM_EXPORT int32_t atapi_id_highest_mwdma(void) {
    return highest_bit(g_id.mwdma_support);
}

WASM_EXPORT int32_t atapi_id_highest_udma(void) {
    return highest_bit(g_id.udma_support);
}

WASM_EXPORT uint32_t atapi_id_model_len(void) { return g_id.model_len; }
WASM_EXPORT uint32_t atapi_id_serial_len(void) { return g_id.serial_len; }
WASM_EXPORT uint32_t atapi_id_firmware_len(void) { return g_id.firmware_len; }

WASM_EXPORT const uint8_t *atapi_id_model_ptr(void) { return g_id.model; }
WASM_EXPORT const uint8_t *atapi_id_serial_ptr(void) { return g_id.serial; }
WASM_EXPORT const uint8_t *atapi_id_firmware_ptr(void) { return g_id.firmware; }

/* ---- 2. ATA register / command task-file builder (atapi.h) ---- */

/*
 * Task-file byte layout in g_taskfile[13]:
 *   [0]  features_prev (LBA48 HOB)
 *   [1]  features
 *   [2]  sector_count_prev (LBA48 HOB)
 *   [3]  sector_count
 *   [4]  lba_low_prev (LBA48 bits 31:24)
 *   [5]  lba_low      (LBA bits 7:0 or sector number)
 *   [6]  lba_mid_prev (LBA48 bits 39:32)
 *   [7]  lba_mid      (LBA bits 15:8 or cylinder low)
 *   [8]  lba_high_prev (LBA48 bits 47:40)
 *   [9]  lba_high     (LBA bits 23:16 or cylinder high)
 *   [10] device_head
 *   [11] command
 *   [12] is_lba48 (0 or 1)
 */
static uint8_t g_taskfile[13];

WASM_EXPORT const uint8_t *atapi_get_taskfile_ptr(void) {
    return g_taskfile;
}

WASM_EXPORT uint32_t atapi_get_taskfile_byte(uint32_t idx) {
    if (idx >= 13U) {
        return 0U;
    }
    return g_taskfile[idx];
}

WASM_EXPORT uint32_t atapi_build_ata_rw_lba28(
    uint8_t  is_write,
    uint8_t  use_dma,
    uint8_t  drive,
    uint32_t lba,
    uint32_t sector_count
) {
    uint8_t cmd;
    uint8_t count_reg;

    if (drive > 1U || lba > LBA28_MAX_ADDR || sector_count == 0U || sector_count > 256U) {
        zero_bytes(g_taskfile, 13U);
        return 0U;
    }

    zero_bytes(g_taskfile, 13U);
    count_reg = (sector_count == 256U) ? 0U : (uint8_t)sector_count;

    if (use_dma != 0U) {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE_DMA : IDE_COMMAND_READ_DMA;
    } else {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE : IDE_COMMAND_READ;
    }

    g_taskfile[3]  = count_reg;
    g_taskfile[5]  = (uint8_t)(lba & 0xFFU);
    g_taskfile[7]  = (uint8_t)((lba >> 8) & 0xFFU);
    g_taskfile[9]  = (uint8_t)((lba >> 16) & 0xFFU);
    g_taskfile[10] = (uint8_t)(IDE_DRIVE_SELECT_1 | IDE_DRIVE_SELECT_LBA |
                               ((drive != 0U) ? IDE_DRIVE_SELECT_2 : 0U) |
                               ((lba >> 24) & 0x0FU));
    g_taskfile[11] = cmd;
    g_taskfile[12] = 0U;
    return cmd;
}

WASM_EXPORT uint32_t atapi_build_ata_rw_lba48(
    uint8_t  is_write,
    uint8_t  use_dma,
    uint8_t  drive,
    uint32_t lba_lo,
    uint32_t lba_hi,
    uint32_t sector_count
) {
    uint8_t cmd;
    uint32_t count16;

    if (drive > 1U || lba_hi > LBA48_HIGH_MASK || sector_count == 0U || sector_count > 65536U) {
        zero_bytes(g_taskfile, 13U);
        return 0U;
    }

    zero_bytes(g_taskfile, 13U);
    count16 = (sector_count == 65536U) ? 0U : sector_count;

    if (use_dma != 0U) {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE_DMA_EXT : IDE_COMMAND_READ_DMA_EXT;
    } else {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE_EXT : IDE_COMMAND_READ_EXT;
    }

    g_taskfile[2]  = (uint8_t)((count16 >> 8) & 0xFFU);
    g_taskfile[3]  = (uint8_t)(count16 & 0xFFU);
    g_taskfile[4]  = (uint8_t)((lba_lo >> 24) & 0xFFU);
    g_taskfile[5]  = (uint8_t)(lba_lo & 0xFFU);
    g_taskfile[6]  = (uint8_t)(lba_hi & 0xFFU);
    g_taskfile[7]  = (uint8_t)((lba_lo >> 8) & 0xFFU);
    g_taskfile[8]  = (uint8_t)((lba_hi >> 8) & 0xFFU);
    g_taskfile[9]  = (uint8_t)((lba_lo >> 16) & 0xFFU);
    /* In LBA48, bits 3:0 of Device/Head are obsolete/reserved (0), LBA bit 6 set. */
    g_taskfile[10] = (uint8_t)(IDE_DRIVE_SELECT_1 | IDE_DRIVE_SELECT_LBA |
                               ((drive != 0U) ? IDE_DRIVE_SELECT_2 : 0U));
    g_taskfile[11] = cmd;
    g_taskfile[12] = 1U;
    return cmd;
}

WASM_EXPORT uint32_t atapi_build_ata_rw_chs(
    uint8_t  is_write,
    uint8_t  use_dma,
    uint8_t  drive,
    uint32_t cyl,
    uint32_t head,
    uint32_t sec,
    uint32_t sector_count
) {
    uint8_t cmd;

    if (drive > 1U || cyl > 0xFFFFU || head > 0x0FU || sec == 0U || sec > 0xFFU ||
        sector_count == 0U || sector_count > 256U) {
        zero_bytes(g_taskfile, 13U);
        return 0U;
    }

    zero_bytes(g_taskfile, 13U);
    if (use_dma != 0U) {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE_DMA : IDE_COMMAND_READ_DMA;
    } else {
        cmd = (is_write != 0U) ? IDE_COMMAND_WRITE : IDE_COMMAND_READ;
    }

    g_taskfile[3]  = (sector_count == 256U) ? 0U : (uint8_t)sector_count;
    g_taskfile[5]  = (uint8_t)(sec & 0xFFU);
    g_taskfile[7]  = (uint8_t)(cyl & 0xFFU);
    g_taskfile[9]  = (uint8_t)((cyl >> 8) & 0xFFU);
    g_taskfile[10] = (uint8_t)(IDE_DRIVE_SELECT_1 |
                               ((drive != 0U) ? IDE_DRIVE_SELECT_2 : 0U) |
                               (head & 0x0FU));
    g_taskfile[11] = cmd;
    g_taskfile[12] = 0U;
    return cmd;
}

WASM_EXPORT uint32_t atapi_build_ata_simple_cmd(
    uint8_t drive,
    uint8_t command,
    uint8_t features,
    uint8_t count
) {
    if (drive > 1U) {
        zero_bytes(g_taskfile, 13U);
        return 0U;
    }
    zero_bytes(g_taskfile, 13U);
    g_taskfile[1]  = features;
    g_taskfile[3]  = count;
    g_taskfile[10] = (uint8_t)(IDE_DRIVE_SELECT_1 | ((drive != 0U) ? IDE_DRIVE_SELECT_2 : 0U));
    g_taskfile[11] = command;
    return command;
}

/* ---- 3. IDE Status / Error classifiers -> SRB_STATUS_* (atapi.c!MapError) ---- */

static uint8_t g_last_scsi_status;
static uint8_t g_last_sense_key;
static uint8_t g_last_sense_asc;
static uint8_t g_last_sense_ascq;

WASM_EXPORT uint32_t atapi_get_last_scsi_status(void) { return g_last_scsi_status; }
WASM_EXPORT uint32_t atapi_get_sense_key(void) { return g_last_sense_key; }
WASM_EXPORT uint32_t atapi_get_sense_asc(void) { return g_last_sense_asc; }
WASM_EXPORT uint32_t atapi_get_sense_ascq(void) { return g_last_sense_ascq; }

WASM_EXPORT uint32_t atapi_classify_status(uint8_t status) {
    uint32_t out = (uint32_t)status;
    if ((status & (IDE_STATUS_BUSY | IDE_STATUS_DRQ)) == 0U &&
        (status & IDE_STATUS_DRDY) != 0U) {
        out |= ST_FLAG_READY_FOR_CMD;
        if ((status & IDE_STATUS_DSC) != 0U) {
            out |= ST_FLAG_IS_IDLE;
        }
    }
    if ((status & IDE_STATUS_BUSY) == 0U && (status & IDE_STATUS_DRQ) != 0U) {
        out |= ST_FLAG_READY_FOR_DATA;
    }
    if ((status & (IDE_STATUS_ERROR | IDE_STATUS_DEVICE_FAULT)) != 0U) {
        out |= ST_FLAG_HAS_FAULT;
    }
    return out;
}

WASM_EXPORT uint32_t atapi_map_error_to_srb(
    uint8_t error_byte,
    uint8_t is_atapi,
    uint8_t use_udma_dma,
    uint8_t removable,
    uint8_t has_sense_buf
) {
    uint8_t srb_status = SRB_STATUS_ERROR;
    uint8_t scsi_status = SCSISTAT_CHECK_CONDITION;
    uint8_t sense_key = SCSI_SENSE_NO_SENSE;
    uint8_t asc = 0U;
    uint8_t ascq = 0U;
    uint8_t sense_valid = 0U;

    if (is_atapi != 0U) {
        /* atapi.c!MapError: ATAPI stores SCSI sense key in upper nibble. */
        uint8_t key = (uint8_t)(error_byte >> 4);
        sense_key = key;
        if (key == SCSI_SENSE_RECOVERED_ERROR) {
            scsi_status = SCSISTAT_GOOD;
            srb_status = SRB_STATUS_SUCCESS;
        } else {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
        }
    } else {
        /* atapi.c!MapError: ATA error bit priority order. */
        scsi_status = SCSISTAT_GOOD;
        if ((error_byte & IDE_ERROR_MEDIA_CHANGE_REQ) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = SCSI_SENSE_UNIT_ATTENTION;
            asc = SCSI_ADSENSE_OPERATOR_REQ;
            ascq = SCSI_SENSEQ_MEDIUM_REMOVAL;
            sense_valid = 1U;
        } else if ((error_byte & IDE_ERROR_COMMAND_ABORTED) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            if ((error_byte & IDE_ERROR_CRC_ERROR) != 0U && use_udma_dma != 0U) {
                srb_status = SRB_STATUS_PARITY_ERROR;
                sense_key = SCSI_SENSE_HARDWARE_ERROR;
                asc = 0x08U;
                ascq = 0x03U;
                sense_valid = 1U;
            } else {
                srb_status = SRB_STATUS_ABORTED;
                sense_key = SCSI_SENSE_ABORTED_COMMAND;
                sense_valid = 1U;
            }
        } else if ((error_byte & IDE_ERROR_END_OF_MEDIA) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = SCSI_SENSE_NOT_READY;
            asc = SCSI_ADSENSE_NO_MEDIA;
            sense_valid = 1U;
        } else if ((error_byte & IDE_ERROR_ILLEGAL_LENGTH) != 0U) {
            srb_status = SRB_STATUS_INVALID_REQUEST;
        } else if ((error_byte & IDE_ERROR_BAD_BLOCK) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = SCSI_SENSE_HARDWARE_ERROR;
            sense_valid = 1U;
        } else if ((error_byte & IDE_ERROR_ID_NOT_FOUND) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = SCSI_SENSE_ILLEGAL_REQUEST;
            asc = SCSI_ADSENSE_ILLEGAL_BLOCK;
            sense_valid = 1U;
        } else if ((error_byte & IDE_ERROR_MEDIA_CHANGE) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = SCSI_SENSE_UNIT_ATTENTION;
            asc = SCSI_ADSENSE_MEDIUM_CHANGED;
            sense_valid = 1U;
        } else if ((error_byte & IDE_ERROR_DATA_ERROR) != 0U) {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
            sense_key = (removable != 0U) ? SCSI_SENSE_DATA_PROTECT : SCSI_SENSE_MEDIUM_ERROR;
            sense_valid = 1U;
        } else {
            scsi_status = SCSISTAT_CHECK_CONDITION;
            srb_status = SRB_STATUS_ERROR;
        }

        if (sense_valid != 0U && has_sense_buf != 0U) {
            srb_status |= SRB_STATUS_AUTOSENSE_VALID;
        }
    }

    g_last_scsi_status = scsi_status;
    g_last_sense_key = sense_key;
    g_last_sense_asc = asc;
    g_last_sense_ascq = ascq;
    return srb_status;
}

WASM_EXPORT uint32_t atapi_status_to_srb(
    uint8_t status,
    uint8_t error_byte,
    uint8_t is_atapi,
    uint8_t use_udma_dma
) {
    if ((status & IDE_STATUS_BUSY) != 0U) {
        g_last_scsi_status = SCSISTAT_GOOD;
        return SRB_STATUS_BUSY;
    }
    if ((status & (IDE_STATUS_DEVICE_FAULT | IDE_STATUS_ERROR)) != 0U) {
        return atapi_map_error_to_srb(error_byte, is_atapi, use_udma_dma, 0U, 1U);
    }
    g_last_scsi_status = SCSISTAT_GOOD;
    g_last_sense_key = SCSI_SENSE_NO_SENSE;
    g_last_sense_asc = 0U;
    g_last_sense_ascq = 0U;
    return SRB_STATUS_SUCCESS;
}

/* ---- 4. ATAPI 12-byte PACKET CDB builder (minitape.h / atapi.h) ---- */

static uint8_t g_cdb[12];

WASM_EXPORT const uint8_t *atapi_get_cdb_ptr(void) {
    return g_cdb;
}

WASM_EXPORT uint32_t atapi_get_cdb_byte(uint32_t idx) {
    if (idx >= 12U) {
        return 0U;
    }
    return g_cdb[idx];
}

WASM_EXPORT uint32_t atapi_build_cdb_test_unit_ready(void) {
    zero_bytes(g_cdb, 12U);
    g_cdb[0] = SCSIOP_TEST_UNIT_READY;
    return 12U;
}

WASM_EXPORT uint32_t atapi_build_cdb_request_sense(uint8_t alloc_len) {
    zero_bytes(g_cdb, 12U);
    g_cdb[0] = SCSIOP_REQUEST_SENSE;
    g_cdb[4] = alloc_len;
    return 12U;
}

WASM_EXPORT uint32_t atapi_build_cdb_inquiry(uint8_t alloc_len, uint8_t evpd, uint8_t page_code) {
    zero_bytes(g_cdb, 12U);
    g_cdb[0] = SCSIOP_INQUIRY;
    if (evpd != 0U) {
        g_cdb[1] = 0x01U;
        g_cdb[2] = page_code;
    }
    g_cdb[4] = alloc_len;
    return 12U;
}

WASM_EXPORT uint32_t atapi_build_cdb_read_capacity(void) {
    zero_bytes(g_cdb, 12U);
    g_cdb[0] = SCSIOP_READ_CAPACITY;
    return 12U;
}

WASM_EXPORT uint32_t atapi_build_cdb_read_10(uint32_t lba, uint32_t blocks) {
    if (blocks > 0xFFFFU) {
        zero_bytes(g_cdb, 12U);
        return 0U;
    }
    zero_bytes(g_cdb, 12U);
    g_cdb[0] = SCSIOP_READ;
    g_cdb[2] = (uint8_t)((lba >> 24) & 0xFFU);
    g_cdb[3] = (uint8_t)((lba >> 16) & 0xFFU);
    g_cdb[4] = (uint8_t)((lba >> 8) & 0xFFU);
    g_cdb[5] = (uint8_t)(lba & 0xFFU);
    g_cdb[7] = (uint8_t)((blocks >> 8) & 0xFFU);
    g_cdb[8] = (uint8_t)(blocks & 0xFFU);
    return 12U;
}

/* ---- 5. CHS <-> LBA translation and bounds validation ---- */

static uint32_t g_chs_c;
static uint32_t g_chs_h;
static uint32_t g_chs_s;

WASM_EXPORT uint32_t atapi_chs_result_c(void) { return g_chs_c; }
WASM_EXPORT uint32_t atapi_chs_result_h(void) { return g_chs_h; }
WASM_EXPORT uint32_t atapi_chs_result_s(void) { return g_chs_s; }

WASM_EXPORT uint32_t atapi_chs_valid(
    uint32_t cyl,
    uint32_t head,
    uint32_t sec,
    uint32_t max_cyls,
    uint32_t max_heads,
    uint32_t max_spt
) {
    if (max_cyls == 0U || max_heads == 0U || max_spt == 0U) {
        return 0U;
    }
    if (cyl >= max_cyls || head >= max_heads || sec == 0U || sec > max_spt) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t atapi_chs_to_lba(
    uint32_t cyl,
    uint32_t head,
    uint32_t sec,
    uint32_t heads,
    uint32_t spt
) {
    uint32_t ch;
    uint32_t chs;

    if (heads == 0U || spt == 0U || head >= heads || sec == 0U || sec > spt) {
        return 0xFFFFFFFFU;
    }
    if (cyl > (0xFFFFFFFFU - head) / heads) {
        return 0xFFFFFFFFU;
    }
    ch = cyl * heads + head;
    if (ch > (0xFFFFFFFFU - (sec - 1U)) / spt) {
        return 0xFFFFFFFFU;
    }
    chs = ch * spt + (sec - 1U);
    return chs;
}

WASM_EXPORT uint32_t atapi_lba_to_chs(
    uint32_t lba,
    uint32_t heads,
    uint32_t spt,
    uint32_t max_cyls
) {
    uint32_t temp;
    uint32_t cyl;
    uint32_t head;
    uint32_t sec;

    if (heads == 0U || spt == 0U || max_cyls == 0U) {
        g_chs_c = 0U;
        g_chs_h = 0U;
        g_chs_s = 0U;
        return 0U;
    }

    temp = lba / spt;
    sec = (lba % spt) + 1U;
    head = temp % heads;
    cyl = temp / heads;
    if (cyl >= max_cyls) {
        return 0U;
    }

    g_chs_c = cyl;
    g_chs_h = head;
    g_chs_s = sec;
    return 1U;
}

WASM_EXPORT uint32_t atapi_lba28_in_bounds(
    uint32_t lba,
    uint32_t count,
    uint32_t total_sectors
) {
    if (count == 0U || count > 256U || lba >= LBA28_MAX_SECTORS) {
        return 0U;
    }
    if (total_sectors > LBA28_MAX_SECTORS) {
        total_sectors = LBA28_MAX_SECTORS;
    }
    if (lba >= total_sectors) {
        return 0U;
    }
    return (count <= (total_sectors - lba)) ? 1U : 0U;
}

WASM_EXPORT uint32_t atapi_lba48_in_bounds(
    uint32_t lba_lo,
    uint32_t lba_hi,
    uint32_t count,
    uint32_t total_lo,
    uint32_t total_hi
) {
    uint32_t rem_lo;
    uint32_t rem_hi;
    uint32_t borrow;

    if (count == 0U || count > 65536U || lba_hi > LBA48_HIGH_MASK) {
        return 0U;
    }
    if (total_hi > LBA48_HIGH_MASK) {
        total_hi = LBA48_HIGH_MASK;
        total_lo = 0xFFFFFFFFU;
    }
    if (lba_hi > total_hi || (lba_hi == total_hi && lba_lo >= total_lo)) {
        return 0U;
    }

    borrow = (total_lo < lba_lo) ? 1U : 0U;
    rem_lo = total_lo - lba_lo;
    rem_hi = total_hi - lba_hi - borrow;
    if (rem_hi > 0U) {
        return 1U;
    }
    return (count <= rem_lo) ? 1U : 0U;
}
