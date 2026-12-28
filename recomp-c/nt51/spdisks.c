/*
 * NT 5.1 (Windows XP SP1) SoftPC Disk BIOS core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/disks/diskbios.c:
 *       INT 13h fixed disk status codes:
 *         STATUS_CLEAR (0x00), STATUS_BAD_COMMAND (0x01),
 *         STATUS_RECORD_NOT_FOUND (0x04), STATUS_INIT_FAIL (0x07),
 *         STATUS_DMA_BOUNDRY (0x09), STATUS_NO_ERROR (0xE0),
 *         STATUS_ERROR (0x01).
 *       INT 13h fixed disk jump table disk_func[]:
 *         0x00 disk_reset, 0x01 return_status, 0x02 disk_read,
 *         0x03 disk_write, 0x04 disk_verify, 0x05 format,
 *         0x08 get_drive_params, 0x09 init_drive, 0x0A read long,
 *         0x0B write long, 0x0C disk_seek, 0x0D alt disk_reset,
 *         0x10 test_ready, 0x11 recalibrate, 0x14 diagnostics,
 *         0x15 read_dasd.
 *       CX/DH CHS register unpacking in disk_io():
 *         com.head = getDH() & 0xF (extended helper uses 8-bit 0..255),
 *         com.cylinder_low = getCH(),
 *         com.cylinder_high = (getCL() & 0xC0) >> 6,
 *         com.start_sector = getCL() & 0x3F.
 *       getdpb(): reads IVT41 (0x104) / IVT46 (0x118) FDPT offsets:
 *         cyls at +0 (u16), heads at +2 (u8), sectors at +14 (u8).
 *       checkdatalimit(): 64 KiB DMA boundary check (STATUS_DMA_BOUNDRY).
 *       dosearchid(): CHS bounds validation and byte-offset calculation.
 *   - base/mvdm/softpc.new/base/inc/floppy.h:
 *       Floppy BIOS status codes:
 *         FS_OK (0x00), FS_BAD_COMMAND (0x01), FS_BAD_ADDRESS_MARK (0x02),
 *         FS_WRITE_PROTECTED (0x03), FS_SECTOR_NOT_FOUND (0x04),
 *         FS_MEDIA_CHANGE (0x06), FS_DMA_ERROR (0x08),
 *         FS_DMA_BOUNDARY (0x09), FS_MEDIA_NOT_FOUND (0x0C),
 *         FS_CRC_ERROR (0x10), FS_FDC_ERROR (0x20),
 *         FS_SEEK_ERROR (0x40), FS_TIME_OUT (0x80).
 *       Diskette Parameter Table (DPT) offsets:
 *         DT_SPECIFY1 (0) .. DT_MOTOR_START (10), DT_SIZE_OLD (11),
 *         DT_MAXIMUM_TRACK (11), DT_DATA_TRANS_RATE (12), DT_SIZE_NEW (13).
 *       Floppy AH function range: FL_DISK_RESET (0x00) .. FL_SET_MEDIA (0x18),
 *         FL_JUMP_TABLE_SIZE (0x19).
 *   - base/mvdm/softpc.new/base/inc/disk_geo.h:
 *       HD_BYTES_PER_SECTOR (512), HD_HEADS_PER_DRIVE (4),
 *       HD_SECTORS_PER_TRACK (17).
 *   - base/mvdm/softpc.new/base/disks/fdisk.c:
 *       Task file error/status constants (WDERRNOID 0x10, WDERRABORT 0x04).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- INT 13h status codes (floppy.h, diskbios.c) ---- */
#define SPDISKS_STATUS_OK               0x00u
#define SPDISKS_STATUS_BAD_COMMAND      0x01u
#define SPDISKS_STATUS_BAD_ADDR_MARK    0x02u
#define SPDISKS_STATUS_WRITE_PROTECTED  0x03u
#define SPDISKS_STATUS_SECTOR_NOT_FOUND 0x04u
#define SPDISKS_STATUS_MEDIA_CHANGE     0x06u
#define SPDISKS_STATUS_INIT_FAIL        0x07u
#define SPDISKS_STATUS_DMA_OVERRUN      0x08u
#define SPDISKS_STATUS_DMA_BOUNDARY     0x09u
#define SPDISKS_STATUS_MEDIA_NOT_FOUND  0x0Cu
#define SPDISKS_STATUS_CRC_ERROR        0x10u
#define SPDISKS_STATUS_CONTROLLER_FAIL  0x20u
#define SPDISKS_STATUS_SEEK_ERROR       0x40u
#define SPDISKS_STATUS_TIMEOUT          0x80u
#define SPDISKS_STATUS_UNDEFINED        0xBBu

/* Status class IDs returned by spdisks_classify_status() */
#define SPDISKS_CLASS_OK                0u
#define SPDISKS_CLASS_BAD_COMMAND       1u
#define SPDISKS_CLASS_BAD_ADDR_MARK     2u
#define SPDISKS_CLASS_WRITE_PROTECT     3u
#define SPDISKS_CLASS_SECTOR_NOT_FOUND  4u
#define SPDISKS_CLASS_INIT_FAIL         5u
#define SPDISKS_CLASS_MEDIA_CHANGE      6u
#define SPDISKS_CLASS_DMA_OVERRUN       7u
#define SPDISKS_CLASS_DMA_BOUNDARY      8u
#define SPDISKS_CLASS_MEDIA_TYPE        9u
#define SPDISKS_CLASS_CRC               10u
#define SPDISKS_CLASS_CONTROLLER        11u
#define SPDISKS_CLASS_SEEK              12u
#define SPDISKS_CLASS_TIMEOUT           13u
#define SPDISKS_CLASS_UNDEFINED         14u
#define SPDISKS_CLASS_UNKNOWN           0xFFu

/* AH function class IDs returned by spdisks_classify_ah() */
#define SPDISKS_AH_INVALID              0u
#define SPDISKS_AH_CONTROL              1u  /* reset, init, recalibrate */
#define SPDISKS_AH_STATUS               2u  /* last status, ready, diag */
#define SPDISKS_AH_READ                 3u  /* read sectors / read long */
#define SPDISKS_AH_WRITE                4u  /* write sectors / write long */
#define SPDISKS_AH_VERIFY               5u  /* verify sectors */
#define SPDISKS_AH_FORMAT               6u  /* format track */
#define SPDISKS_AH_PARAMS               7u  /* params, dasd, change, media */
#define SPDISKS_AH_SEEK                 8u  /* seek */
#define SPDISKS_AH_EXTENDED             9u  /* EDD AH=41h..48h */

/* Structure sizes */
#define SPDISKS_FDPT_SIZE               16u
#define SPDISKS_DPT_SIZE                11u /* DT_SIZE_OLD in floppy.h */
#define SPDISKS_DAP_SIZE                16u
#define SPDISKS_DAP_MAX_SECTORS         127u
#define SPDISKS_BUF_SIZE                256u
#define SPDISKS_MAX_CYL_10BIT           1023u
#define SPDISKS_MAX_SECTOR_6BIT         63u
#define SPDISKS_MAX_HEAD_8BIT           255u

/* Static scratch buffer for FDPT / DPT / DAP encode & decode */
static uint8_t g_spdisks_buf[SPDISKS_BUF_SIZE];

static void buf_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t range_ok(uint32_t off, uint32_t len) {
    if (off > SPDISKS_BUF_SIZE || len > (SPDISKS_BUF_SIZE - off)) {
        return 0u;
    }
    return 1u;
}

/* ---- Buffer access ---- */

WASM_EXPORT uint32_t spdisks_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_spdisks_buf[0];
}

WASM_EXPORT uint32_t spdisks_buf_size(void) {
    return SPDISKS_BUF_SIZE;
}

WASM_EXPORT void spdisks_buf_clear(void) {
    buf_zero(g_spdisks_buf, SPDISKS_BUF_SIZE);
}

/* ---- INT 13h status & AH function classifiers ---- */

WASM_EXPORT uint32_t spdisks_classify_status(uint8_t status) {
    switch (status) {
        case SPDISKS_STATUS_OK:               return SPDISKS_CLASS_OK;
        case SPDISKS_STATUS_BAD_COMMAND:      return SPDISKS_CLASS_BAD_COMMAND;
        case SPDISKS_STATUS_BAD_ADDR_MARK:    return SPDISKS_CLASS_BAD_ADDR_MARK;
        case SPDISKS_STATUS_WRITE_PROTECTED:  return SPDISKS_CLASS_WRITE_PROTECT;
        case SPDISKS_STATUS_SECTOR_NOT_FOUND: return SPDISKS_CLASS_SECTOR_NOT_FOUND;
        case SPDISKS_STATUS_MEDIA_CHANGE:     return SPDISKS_CLASS_MEDIA_CHANGE;
        case SPDISKS_STATUS_INIT_FAIL:        return SPDISKS_CLASS_INIT_FAIL;
        case SPDISKS_STATUS_DMA_OVERRUN:      return SPDISKS_CLASS_DMA_OVERRUN;
        case SPDISKS_STATUS_DMA_BOUNDARY:     return SPDISKS_CLASS_DMA_BOUNDARY;
        case SPDISKS_STATUS_MEDIA_NOT_FOUND:  return SPDISKS_CLASS_MEDIA_TYPE;
        case SPDISKS_STATUS_CRC_ERROR:        return SPDISKS_CLASS_CRC;
        case SPDISKS_STATUS_CONTROLLER_FAIL:  return SPDISKS_CLASS_CONTROLLER;
        case SPDISKS_STATUS_SEEK_ERROR:       return SPDISKS_CLASS_SEEK;
        case SPDISKS_STATUS_TIMEOUT:          return SPDISKS_CLASS_TIMEOUT;
        case SPDISKS_STATUS_UNDEFINED:        return SPDISKS_CLASS_UNDEFINED;
        default:                              return SPDISKS_CLASS_UNKNOWN;
    }
}

WASM_EXPORT uint32_t spdisks_status_is_error(uint8_t status) {
    return (status != SPDISKS_STATUS_OK) ? 1u : 0u;
}

WASM_EXPORT uint32_t spdisks_status_is_retryable(uint8_t status) {
    switch (status) {
        case SPDISKS_STATUS_SECTOR_NOT_FOUND:
        case SPDISKS_STATUS_MEDIA_CHANGE:
        case SPDISKS_STATUS_DMA_OVERRUN:
        case SPDISKS_STATUS_CRC_ERROR:
        case SPDISKS_STATUS_SEEK_ERROR:
        case SPDISKS_STATUS_TIMEOUT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t spdisks_classify_ah(uint8_t ah, uint8_t is_fixed_disk) {
    if (is_fixed_disk) {
        switch (ah) {
            case 0x00u: /* disk_reset */
            case 0x09u: /* init_drive */
            case 0x0Du: /* alternate disk_reset */
            case 0x11u: /* recalibrate */
                return SPDISKS_AH_CONTROL;
            case 0x01u: /* return_status */
            case 0x10u: /* test_ready */
            case 0x14u: /* diagnostics */
                return SPDISKS_AH_STATUS;
            case 0x02u: /* disk_read */
            case 0x0Au: /* read long */
                return SPDISKS_AH_READ;
            case 0x03u: /* disk_write */
            case 0x0Bu: /* write long */
                return SPDISKS_AH_WRITE;
            case 0x04u: /* disk_verify */
                return SPDISKS_AH_VERIFY;
            case 0x05u: /* format */
                return SPDISKS_AH_FORMAT;
            case 0x08u: /* get_drive_params */
            case 0x15u: /* read_dasd */
                return SPDISKS_AH_PARAMS;
            case 0x0Cu: /* disk_seek */
                return SPDISKS_AH_SEEK;
            case 0x41u: /* EDD installation check */
            case 0x42u: /* EDD extended read */
            case 0x43u: /* EDD extended write */
            case 0x44u: /* EDD verify */
            case 0x45u: /* EDD lock/unlock */
            case 0x46u: /* EDD eject */
            case 0x47u: /* EDD extended seek */
            case 0x48u: /* EDD get drive params */
                return SPDISKS_AH_EXTENDED;
            default:
                return SPDISKS_AH_INVALID;
        }
    }

    /* Floppy diskette (floppy.h FL_JUMP_TABLE_SIZE = 0x19) */
    switch (ah) {
        case 0x00u: /* FL_DISK_RESET */
            return SPDISKS_AH_CONTROL;
        case 0x01u: /* FL_DISK_STATUS */
            return SPDISKS_AH_STATUS;
        case 0x02u: /* FL_DISK_READ */
            return SPDISKS_AH_READ;
        case 0x03u: /* FL_DISK_WRITE */
            return SPDISKS_AH_WRITE;
        case 0x04u: /* FL_DISK_VERF */
            return SPDISKS_AH_VERIFY;
        case 0x05u: /* FL_DISK_FORMAT */
            return SPDISKS_AH_FORMAT;
        case 0x08u: /* FL_DISK_PARMS */
        case 0x15u: /* FL_DISK_TYPE */
        case 0x16u: /* FL_DISK_CHANGE */
        case 0x17u: /* FL_FORMAT_SET */
        case 0x18u: /* FL_SET_MEDIA */
            return SPDISKS_AH_PARAMS;
        default:
            return SPDISKS_AH_INVALID;
    }
}

WASM_EXPORT uint32_t spdisks_ah_is_valid(uint8_t ah, uint8_t is_fixed_disk) {
    return (spdisks_classify_ah(ah, is_fixed_disk) != SPDISKS_AH_INVALID) ? 1u : 0u;
}

WASM_EXPORT uint32_t spdisks_ah_uses_dma(uint8_t ah) {
    switch (ah) {
        case 0x02u:
        case 0x03u:
        case 0x04u:
        case 0x05u:
        case 0x0Au:
        case 0x0Bu:
        case 0x42u:
        case 0x43u:
            return 1u;
        default:
            return 0u;
    }
}

/*
 * Check whether a real-mode transfer crosses a 64 KiB physical DMA boundary.
 * Matches diskbios.c checkdatalimit() returning STATUS_DMA_BOUNDRY (0x09).
 */
WASM_EXPORT uint32_t spdisks_check_dma_boundary(
    uint32_t seg,
    uint32_t off,
    uint32_t sectors,
    uint32_t sector_size
) {
    uint32_t linear_start;
    uint32_t bytes;
    uint32_t start_bank;
    uint32_t end_bank;

    if (sectors == 0u) {
        return SPDISKS_STATUS_OK;
    }
    if (sector_size == 0u) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    if (sectors > (0x10000u / sector_size)) {
        return SPDISKS_STATUS_DMA_BOUNDARY;
    }
    bytes = sectors * sector_size;
    if (bytes == 0u || bytes > 0x10000u) {
        return SPDISKS_STATUS_DMA_BOUNDARY;
    }
    linear_start = ((seg & 0xFFFFu) << 4) + (off & 0xFFFFu);
    start_bank = linear_start >> 16;
    end_bank = (linear_start + (bytes - 1u)) >> 16;
    if (start_bank != end_bank) {
        return SPDISKS_STATUS_DMA_BOUNDARY;
    }
    return SPDISKS_STATUS_OK;
}

/* ---- Packed INT 13h CX/DH CHS encoder/decoder & CHS <-> LBA ---- */

WASM_EXPORT uint32_t spdisks_chs_pack_cx(uint32_t cyl, uint32_t sector) {
    uint32_t ch;
    uint32_t cl;
    if (cyl > SPDISKS_MAX_CYL_10BIT || sector == 0u || sector > SPDISKS_MAX_SECTOR_6BIT) {
        return 0xFFFFFFFFu;
    }
    ch = cyl & 0xFFu;
    cl = ((cyl >> 8) << 6) | (sector & 0x3Fu);
    return (ch << 8) | cl;
}

WASM_EXPORT uint32_t spdisks_chs_decode_cyl(uint32_t cx) {
    uint32_t ch = (cx >> 8) & 0xFFu;
    uint32_t cl = cx & 0xFFu;
    return ch | ((cl & 0xC0u) << 2);
}

WASM_EXPORT uint32_t spdisks_chs_decode_sector(uint32_t cx) {
    return cx & 0x3Fu;
}

WASM_EXPORT uint32_t spdisks_chs_decode_head(uint32_t dh) {
    return dh & 0xFFu;
}

WASM_EXPORT uint32_t spdisks_chs_validate(
    uint32_t cyl,
    uint32_t head,
    uint32_t sector,
    uint32_t max_cyls,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    if (max_cyls == 0u || heads_per_cyl == 0u || secs_per_track == 0u) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    if (heads_per_cyl > 256u || secs_per_track > SPDISKS_MAX_SECTOR_6BIT) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    if (cyl >= max_cyls || cyl > SPDISKS_MAX_CYL_10BIT) {
        return SPDISKS_STATUS_SECTOR_NOT_FOUND;
    }
    if (head >= heads_per_cyl || head > SPDISKS_MAX_HEAD_8BIT) {
        return SPDISKS_STATUS_SECTOR_NOT_FOUND;
    }
    if (sector == 0u || sector > secs_per_track) {
        return SPDISKS_STATUS_SECTOR_NOT_FOUND;
    }
    return SPDISKS_STATUS_OK;
}

WASM_EXPORT uint32_t spdisks_chs_to_lba(
    uint32_t cyl,
    uint32_t head,
    uint32_t sector,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    uint32_t cyl_heads;
    uint32_t part;
    if (heads_per_cyl == 0u || heads_per_cyl > 256u) {
        return 0xFFFFFFFFu;
    }
    if (secs_per_track == 0u || secs_per_track > SPDISKS_MAX_SECTOR_6BIT) {
        return 0xFFFFFFFFu;
    }
    if (head >= heads_per_cyl || sector == 0u || sector > secs_per_track) {
        return 0xFFFFFFFFu;
    }
    if (cyl > (0xFFFFFFFFu / heads_per_cyl)) {
        return 0xFFFFFFFFu;
    }
    cyl_heads = cyl * heads_per_cyl;
    if (cyl_heads > (0xFFFFFFFFu - head)) {
        return 0xFFFFFFFFu;
    }
    part = cyl_heads + head;
    if (part > (0xFFFFFFFFu / secs_per_track)) {
        return 0xFFFFFFFFu;
    }
    part = part * secs_per_track;
    if (part > (0xFFFFFFFFu - (sector - 1u))) {
        return 0xFFFFFFFFu;
    }
    return part + (sector - 1u);
}

WASM_EXPORT uint32_t spdisks_lba_to_chs_cyl(
    uint32_t lba,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    uint32_t spc;
    if (heads_per_cyl == 0u || heads_per_cyl > 256u) {
        return 0xFFFFFFFFu;
    }
    if (secs_per_track == 0u || secs_per_track > SPDISKS_MAX_SECTOR_6BIT) {
        return 0xFFFFFFFFu;
    }
    spc = heads_per_cyl * secs_per_track;
    return lba / spc;
}

WASM_EXPORT uint32_t spdisks_lba_to_chs_head(
    uint32_t lba,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    uint32_t spc;
    uint32_t rem;
    if (heads_per_cyl == 0u || heads_per_cyl > 256u) {
        return 0xFFFFFFFFu;
    }
    if (secs_per_track == 0u || secs_per_track > SPDISKS_MAX_SECTOR_6BIT) {
        return 0xFFFFFFFFu;
    }
    spc = heads_per_cyl * secs_per_track;
    rem = lba % spc;
    return rem / secs_per_track;
}

WASM_EXPORT uint32_t spdisks_lba_to_chs_sector(
    uint32_t lba,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    if (heads_per_cyl == 0u || heads_per_cyl > 256u) {
        return 0xFFFFFFFFu;
    }
    if (secs_per_track == 0u || secs_per_track > SPDISKS_MAX_SECTOR_6BIT) {
        return 0xFFFFFFFFu;
    }
    return (lba % secs_per_track) + 1u;
}

WASM_EXPORT uint32_t spdisks_lba_to_chs_cx(
    uint32_t lba,
    uint32_t heads_per_cyl,
    uint32_t secs_per_track
) {
    uint32_t cyl = spdisks_lba_to_chs_cyl(lba, heads_per_cyl, secs_per_track);
    uint32_t sec = spdisks_lba_to_chs_sector(lba, heads_per_cyl, secs_per_track);
    if (cyl == 0xFFFFFFFFu || sec == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return spdisks_chs_pack_cx(cyl, sec);
}

WASM_EXPORT uint32_t spdisks_geom_calc_sectors(
    uint32_t cyls,
    uint32_t heads,
    uint32_t secs
) {
    uint32_t ch;
    if (cyls == 0u || heads == 0u || secs == 0u) {
        return 0xFFFFFFFFu;
    }
    if (cyls > (0xFFFFFFFFu / heads)) {
        return 0xFFFFFFFFu;
    }
    ch = cyls * heads;
    if (ch > (0xFFFFFFFFu / secs)) {
        return 0xFFFFFFFFu;
    }
    return ch * secs;
}

/* ---- 16-byte Fixed Disk Parameter Table (FDPT, IVT 41h / 46h) ---- */

WASM_EXPORT uint32_t spdisks_fdpt_encode(
    uint32_t cyls,
    uint32_t heads,
    uint32_t write_precomp,
    uint32_t control_byte,
    uint32_t landing_zone,
    uint32_t sectors,
    uint32_t out_off
) {
    uint8_t *p;
    if (!range_ok(out_off, SPDISKS_FDPT_SIZE)) {
        return 0u;
    }
    if (cyls > 0xFFFFu || heads > 0xFFu || sectors > 0xFFu) {
        return 0u;
    }
    p = &g_spdisks_buf[out_off];
    buf_zero(p, SPDISKS_FDPT_SIZE);
    write_u16_le(p + 0u, cyls);
    p[2] = (uint8_t)(heads & 0xFFu);
    write_u16_le(p + 5u, write_precomp & 0xFFFFu);
    p[8] = (uint8_t)(control_byte & 0xFFu);
    write_u16_le(p + 12u, landing_zone & 0xFFFFu);
    p[14] = (uint8_t)(sectors & 0xFFu);
    return SPDISKS_FDPT_SIZE;
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_cyls(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off]);
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_heads(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off + 2u];
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_write_precomp(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off + 5u]);
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_control(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off + 8u];
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_landing_zone(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off + 12u]);
}

WASM_EXPORT uint32_t spdisks_fdpt_decode_sectors(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off + 14u];
}

WASM_EXPORT uint32_t spdisks_fdpt_validate(uint32_t in_off) {
    uint32_t cyls;
    uint32_t heads;
    uint32_t sectors;
    if (!range_ok(in_off, SPDISKS_FDPT_SIZE)) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    cyls = read_u16_le(&g_spdisks_buf[in_off]);
    heads = (uint32_t)g_spdisks_buf[in_off + 2u];
    sectors = (uint32_t)g_spdisks_buf[in_off + 14u];
    if (cyls == 0u || heads == 0u || sectors == 0u || sectors > SPDISKS_MAX_SECTOR_6BIT) {
        return SPDISKS_STATUS_INIT_FAIL;
    }
    return SPDISKS_STATUS_OK;
}

/* ---- 11-byte Diskette Parameter Table (DPT, DT_SIZE_OLD in floppy.h) ---- */

WASM_EXPORT uint32_t spdisks_dpt_encode(
    uint32_t specify1,
    uint32_t specify2,
    uint32_t motor_wait,
    uint32_t n_format,
    uint32_t last_sector,
    uint32_t gap_length,
    uint32_t dtl,
    uint32_t format_gap_length,
    uint32_t format_fill_byte,
    uint32_t head_settle,
    uint32_t motor_start,
    uint32_t out_off
) {
    uint8_t *p;
    if (!range_ok(out_off, SPDISKS_DPT_SIZE)) {
        return 0u;
    }
    p = &g_spdisks_buf[out_off];
    p[0] = (uint8_t)(specify1 & 0xFFu);
    p[1] = (uint8_t)(specify2 & 0xFFu);
    p[2] = (uint8_t)(motor_wait & 0xFFu);
    p[3] = (uint8_t)(n_format & 0xFFu);
    p[4] = (uint8_t)(last_sector & 0xFFu);
    p[5] = (uint8_t)(gap_length & 0xFFu);
    p[6] = (uint8_t)(dtl & 0xFFu);
    p[7] = (uint8_t)(format_gap_length & 0xFFu);
    p[8] = (uint8_t)(format_fill_byte & 0xFFu);
    p[9] = (uint8_t)(head_settle & 0xFFu);
    p[10] = (uint8_t)(motor_start & 0xFFu);
    return SPDISKS_DPT_SIZE;
}

WASM_EXPORT uint32_t spdisks_dpt_get_field(uint32_t in_off, uint32_t field_idx) {
    if (!range_ok(in_off, SPDISKS_DPT_SIZE) || field_idx >= SPDISKS_DPT_SIZE) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off + field_idx];
}

WASM_EXPORT uint32_t spdisks_dpt_sector_size(uint32_t in_off) {
    uint32_t n_fmt;
    if (!range_ok(in_off, SPDISKS_DPT_SIZE)) {
        return 0u;
    }
    n_fmt = (uint32_t)g_spdisks_buf[in_off + 3u];
    if (n_fmt > 6u) {
        return 0u;
    }
    return 128u << n_fmt;
}

WASM_EXPORT uint32_t spdisks_dpt_validate(uint32_t in_off) {
    uint32_t n_fmt;
    uint32_t last_sec;
    if (!range_ok(in_off, SPDISKS_DPT_SIZE)) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    n_fmt = (uint32_t)g_spdisks_buf[in_off + 3u];
    last_sec = (uint32_t)g_spdisks_buf[in_off + 4u];
    if (n_fmt > 6u || last_sec == 0u || last_sec > SPDISKS_MAX_SECTOR_6BIT) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    return SPDISKS_STATUS_OK;
}

/* ---- INT 13h AH=42h/43h Extended Disk Address Packet (DAP 16B) ---- */

WASM_EXPORT uint32_t spdisks_dap_encode(
    uint32_t count,
    uint32_t buf_off,
    uint32_t buf_seg,
    uint32_t lba_lo,
    uint32_t lba_hi,
    uint32_t out_off
) {
    uint8_t *p;
    if (!range_ok(out_off, SPDISKS_DAP_SIZE)) {
        return 0u;
    }
    p = &g_spdisks_buf[out_off];
    buf_zero(p, SPDISKS_DAP_SIZE);
    p[0] = (uint8_t)SPDISKS_DAP_SIZE;
    p[1] = 0u;
    write_u16_le(p + 2u, count & 0xFFFFu);
    write_u16_le(p + 4u, buf_off & 0xFFFFu);
    write_u16_le(p + 6u, buf_seg & 0xFFFFu);
    write_u32_le(p + 8u, lba_lo);
    write_u32_le(p + 12u, lba_hi);
    return SPDISKS_DAP_SIZE;
}

WASM_EXPORT uint32_t spdisks_dap_validate(uint32_t in_off) {
    const uint8_t *p;
    uint32_t count;
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    p = &g_spdisks_buf[in_off];
    if (p[0] != SPDISKS_DAP_SIZE || p[1] != 0u) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    count = read_u16_le(p + 2u);
    if (count > SPDISKS_DAP_MAX_SECTORS) {
        return SPDISKS_STATUS_BAD_COMMAND;
    }
    return SPDISKS_STATUS_OK;
}

WASM_EXPORT uint32_t spdisks_dap_get_size(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off];
}

WASM_EXPORT uint32_t spdisks_dap_get_reserved(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_spdisks_buf[in_off + 1u];
}

WASM_EXPORT uint32_t spdisks_dap_get_count(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off + 2u]);
}

WASM_EXPORT uint32_t spdisks_dap_get_buf_off(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off + 4u]);
}

WASM_EXPORT uint32_t spdisks_dap_get_buf_seg(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u16_le(&g_spdisks_buf[in_off + 6u]);
}

WASM_EXPORT uint32_t spdisks_dap_get_lba_lo(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u32_le(&g_spdisks_buf[in_off + 8u]);
}

WASM_EXPORT uint32_t spdisks_dap_get_lba_hi(uint32_t in_off) {
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    return read_u32_le(&g_spdisks_buf[in_off + 12u]);
}

WASM_EXPORT uint32_t spdisks_dap_buf_linear_addr(uint32_t in_off) {
    uint32_t off;
    uint32_t seg;
    if (!range_ok(in_off, SPDISKS_DAP_SIZE)) {
        return 0xFFFFFFFFu;
    }
    off = read_u16_le(&g_spdisks_buf[in_off + 4u]);
    seg = read_u16_le(&g_spdisks_buf[in_off + 6u]);
    return ((seg << 4) + off) & 0xFFFFFu;
}
