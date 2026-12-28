/*
 * NT 5.1 (Windows XP SP1) Floppy Disk Controller Driver (fdc.sys /
 * drivers/storage/fdc/fdc and drivers/storage/fdc/flpydisk) core media
 * geometry table, CHS <-> LBA translation, track-boundary transfer split,
 * NEC uPD765 ST0/ST1/ST2/ST3 decoders, NTSTATUS error mapping, DOR/CCR
 * encode/decode, and 9-byte READ/WRITE DATA command frame builder ported
 * to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/fdc/fdc/fdc_data.h:
 *       DRVCTL_* (RESET 0x00, ENABLE_CONTROLLER 0x04,
 *       ENABLE_DMA_AND_INTERRUPTS 0x08, DRIVE_MASK 0x03, MOTOR_MASK 0xF0),
 *       DATART_* (0500 0x00, 0300 0x01, 0250 0x02, 1000 0x03, RESERVED 0xFC),
 *       STREG0_* (DRIVE_MASK 0x03, HEAD 0x04, DRIVE_NOT_READY 0x08,
 *       DRIVE_FAULT 0x10, SEEK_COMPLETE 0x20, END_NORMAL 0x00,
 *       END_ERROR 0x40, END_INVALID_COMMAND 0x80, END_DRIVE_NOT_READY 0xC0,
 *       END_MASK 0xC0),
 *       STREG1_* (ID_NOT_FOUND 0x01, WRITE_PROTECTED 0x02,
 *       SECTOR_NOT_FOUND 0x04, DATA_OVERRUN 0x10, CRC_ERROR 0x20,
 *       END_OF_DISKETTE 0x80),
 *       STREG2_* (DATA_NOT_FOUND 0x01, BAD_CYLINDER 0x02, SCAN_FAIL 0x04,
 *       SCAN_EQUAL 0x08, WRONG_CYLINDER 0x10, CRC_ERROR 0x20,
 *       DELETED_DATA 0x40),
 *       STREG3_* (HEAD 0x04, TWO_SIDED 0x08, TRACK_0 0x10, DRIVE_READY 0x20,
 *       WRITE_PROTECTED 0x40, DRIVE_FAULT 0x80),
 *       MAX_SECTORS_PER_TRACK 36.
 *   - drivers/storage/fdc/fdc/fdc.c:
 *       CommandTable[] opcodes, parameter counts, and result counts.
 *   - drivers/storage/fdc/inc/ntddfdc.h:
 *       COMMND_OPTION_MULTI_TRACK (0x80), COMMND_OPTION_MFM (0x40),
 *       COMMND_OPTION_SKIP (0x20), FDC_SELECT_*, FDC_MOTOR_*.
 *   - drivers/storage/fdc/flpydisk/flo_data.h:
 *       _DriveMediaConstants[] geometry, data rate, gap lengths,
 *       SECTORLENGTHCODE_TO_BYTESHIFT (7).
 *   - drivers/storage/fdc/flpydisk/floppy.c:
 *       FlInterpretError() (lines 2330-2435) and READ/WRITE DATA 9-byte
 *       FIFO frame layout (lines 5040-5058).
 *   - public/ddk/inc/ntdddisk.h:
 *       MEDIA_TYPE enum values (F5_1Pt2_512=1 .. F5_160_512=10).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS (0x00000000), STATUS_NONEXISTENT_SECTOR (0xC0000015),
 *       STATUS_DATA_OVERRUN (0xC000003C), STATUS_CRC_ERROR (0xC000003F),
 *       STATUS_DEVICE_DATA_ERROR (0xC000009C),
 *       STATUS_MEDIA_WRITE_PROTECTED (0xC00000A2),
 *       STATUS_FLOPPY_ID_MARK_NOT_FOUND (0xC0000165),
 *       STATUS_FLOPPY_WRONG_CYLINDER (0xC0000166),
 *       STATUS_FLOPPY_UNKNOWN_ERROR (0xC0000167).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 MEDIA_TYPE values (public/ddk/inc/ntdddisk.h) ---- */

#define MEDIA_TYPE_UNKNOWN        0U
#define MEDIA_TYPE_F5_1PT2_512    1U   /* 5.25", 1.2 MB,  512 bytes/sector */
#define MEDIA_TYPE_F3_1PT44_512   2U   /* 3.5",  1.44 MB, 512 bytes/sector */
#define MEDIA_TYPE_F3_2PT88_512   3U   /* 3.5",  2.88 MB, 512 bytes/sector */
#define MEDIA_TYPE_F3_720_512     5U   /* 3.5",  720 KB,  512 bytes/sector */
#define MEDIA_TYPE_F5_360_512     6U   /* 5.25", 360 KB,  512 bytes/sector */
#define MEDIA_TYPE_F5_320_512     7U   /* 5.25", 320 KB,  512 bytes/sector */
#define MEDIA_TYPE_F5_180_512     9U   /* 5.25", 180 KB,  512 bytes/sector */
#define MEDIA_TYPE_F5_160_512     10U  /* 5.25", 160 KB,  512 bytes/sector */

#define SECTORLENGTHCODE_TO_BYTESHIFT 7U

/* ---- NT 5.1 DOR (DRIVE_CONTROL) bits (fdc_data.h) ---- */

#define DRVCTL_RESET                     0x00U
#define DRVCTL_ENABLE_CONTROLLER         0x04U
#define DRVCTL_ENABLE_DMA_AND_INTERRUPTS 0x08U
#define DRVCTL_DRIVE_MASK                0x03U
#define DRVCTL_MOTOR_MASK                0xF0U

/* ---- NT 5.1 CCR (DATA_RATE) bits (fdc_data.h) ---- */

#define DATART_0500                      0x00U
#define DATART_0300                      0x01U
#define DATART_0250                      0x02U
#define DATART_1000                      0x03U
#define DATART_MASK                      0x03U

/* ---- NT 5.1 Status Register 0 bits (fdc_data.h) ---- */

#define STREG0_DRIVE_MASK                0x03U
#define STREG0_HEAD                      0x04U
#define STREG0_DRIVE_NOT_READY           0x08U
#define STREG0_DRIVE_FAULT               0x10U
#define STREG0_SEEK_COMPLETE             0x20U
#define STREG0_END_NORMAL                0x00U
#define STREG0_END_ERROR                 0x40U
#define STREG0_END_INVALID_COMMAND       0x80U
#define STREG0_END_DRIVE_NOT_READY       0xC0U
#define STREG0_END_MASK                  0xC0U

/* Normalized ST0 summary flags returned by fdc_decode_st0 */
#define ST0_FLAG_NORMAL                  (1U << 8)
#define ST0_FLAG_ABNORMAL                (1U << 9)
#define ST0_FLAG_INVALID_CMD             (1U << 10)
#define ST0_FLAG_READY_CHANGE            (1U << 11)

/* ---- NT 5.1 Status Register 1 bits (fdc_data.h) ---- */

#define STREG1_ID_NOT_FOUND              0x01U
#define STREG1_WRITE_PROTECTED           0x02U
#define STREG1_SECTOR_NOT_FOUND          0x04U
#define STREG1_RESERVED1                 0x08U
#define STREG1_DATA_OVERRUN              0x10U
#define STREG1_CRC_ERROR                 0x20U
#define STREG1_RESERVED2                 0x40U
#define STREG1_END_OF_DISKETTE           0x80U
#define STREG1_ERROR_MASK                0xB7U

/* ---- NT 5.1 Status Register 2 bits (fdc_data.h) ---- */

#define STREG2_DATA_NOT_FOUND            0x01U
#define STREG2_BAD_CYLINDER              0x02U
#define STREG2_SCAN_FAIL                 0x04U
#define STREG2_SCAN_EQUAL                0x08U
#define STREG2_WRONG_CYLINDER            0x10U
#define STREG2_CRC_ERROR                 0x20U
#define STREG2_DELETED_DATA              0x40U
#define STREG2_RESERVED                  0x80U
#define STREG2_ERROR_MASK                0x77U

/* ---- NT 5.1 Status Register 3 bits (fdc_data.h) ---- */

#define STREG3_DRIVE_MASK                0x03U
#define STREG3_HEAD                      0x04U
#define STREG3_TWO_SIDED                 0x08U
#define STREG3_TRACK_0                   0x10U
#define STREG3_DRIVE_READY               0x20U
#define STREG3_WRITE_PROTECTED           0x40U
#define STREG3_DRIVE_FAULT               0x80U

/* Normalized error summary flag for ST1/ST2 decoders */
#define ST_FLAG_HAS_ERROR                (1U << 8)

/* ---- NT 5.1 Command opcodes and option bits (fdc.c, ntddfdc.h) ---- */

#define FDC_OPCODE_READ_DATA             0x06U
#define FDC_OPCODE_WRITE_DATA            0x05U
#define COMMND_OPTION_MULTI_TRACK        0x80U
#define COMMND_OPTION_MFM                0x40U
#define COMMND_OPTION_SKIP               0x20U

/* ---- NT 5.1 NTSTATUS values (public/sdk/inc/ntstatus.h) ---- */

#define NT_STATUS_SUCCESS                      0x00000000U
#define NT_STATUS_NONEXISTENT_SECTOR           0xC0000015U
#define NT_STATUS_DATA_OVERRUN                 0xC000003CU
#define NT_STATUS_CRC_ERROR                    0xC000003FU
#define NT_STATUS_DEVICE_DATA_ERROR            0xC000009CU
#define NT_STATUS_MEDIA_WRITE_PROTECTED        0xC00000A2U
#define NT_STATUS_FLOPPY_ID_MARK_NOT_FOUND     0xC0000165U
#define NT_STATUS_FLOPPY_WRONG_CYLINDER        0xC0000166U
#define NT_STATUS_FLOPPY_UNKNOWN_ERROR         0xC0000167U

/* ---- Geometry field indices for fdc_geometry_field ---- */

#define FDC_FIELD_MEDIA_TYPE        0U
#define FDC_FIELD_CYLINDERS         1U
#define FDC_FIELD_HEADS             2U
#define FDC_FIELD_SECTORS_PER_TRACK 3U
#define FDC_FIELD_BYTES_PER_SECTOR  4U
#define FDC_FIELD_SECTOR_LEN_CODE   5U
#define FDC_FIELD_DATA_RATE_CODE    6U
#define FDC_FIELD_DATA_RATE_KBPS    7U
#define FDC_FIELD_RW_GAP_LENGTH     8U
#define FDC_FIELD_FMT_GAP_LENGTH    9U
#define FDC_FIELD_DATA_LENGTH       10U
#define FDC_FIELD_MEDIA_BYTE        11U
#define FDC_FIELD_STEP_RATE         12U
#define FDC_FIELD_HEAD_LOAD_TIME    13U
#define FDC_FIELD_MOTOR_OFF_TIME    14U
#define FDC_FIELD_FMT_FILL_CHAR     15U
#define FDC_FIELD_SKEW_DELTA        16U

/* ---- Media geometry table (flo_data.h _DriveMediaConstants[]) ---- */

typedef struct FdcGeometry {
    uint8_t  media_type;
    uint8_t  cylinders;        /* MaximumTrack + 1 */
    uint8_t  heads;
    uint8_t  sectors_per_track;
    uint16_t bytes_per_sector;
    uint8_t  sector_len_code;
    uint8_t  data_rate_code;   /* DATART_* register value */
    uint8_t  rw_gap_length;
    uint8_t  fmt_gap_length;
    uint8_t  data_length;
    uint8_t  media_byte;
    uint8_t  step_rate_hut;
    uint8_t  head_load_time;
    uint8_t  motor_off_time;
    uint8_t  fmt_fill_char;
    uint8_t  skew_delta;
    uint8_t  reserved;
} FdcGeometry;

/*
 * Standard PC floppy media constants matching _DriveMediaConstants[] in
 * drivers/storage/fdc/flpydisk/flo_data.h (native drive entries: 1.44M drive
 * for F3_1Pt44_512, 2.88M drive for F3_2Pt88_512, 1.2M drive for F5_1Pt2_512,
 * 720K drive for F3_720_512, 360K drive for F5_360/320/180/160_512).
 */
static const FdcGeometry g_media_table[] = {
    /* media_type,              cyl, hds, spt,  bps, slc, rate,        rwgap, fgap, dlen, mbyte, srt,  hlt,  mot,  fill, skew, rsv */
    { MEDIA_TYPE_F5_1PT2_512,   80U,  2U, 15U, 512U,  2U, DATART_0500, 0x1BU, 0x54U, 0xFFU, 0xF9U, 0xDFU, 0x02U, 0x25U, 0xF6U, 0U, 0U },
    { MEDIA_TYPE_F3_1PT44_512,  80U,  2U, 18U, 512U,  2U, DATART_0500, 0x1BU, 0x65U, 0xFFU, 0xF0U, 0xAFU, 0x02U, 0x25U, 0xF6U, 3U, 0U },
    { MEDIA_TYPE_F3_2PT88_512,  80U,  2U, 36U, 512U,  2U, DATART_1000, 0x38U, 0x53U, 0xFFU, 0xF0U, 0xA1U, 0x02U, 0x25U, 0xF6U, 6U, 0U },
    { MEDIA_TYPE_F3_720_512,    80U,  2U,  9U, 512U,  2U, DATART_0250, 0x2AU, 0x50U, 0xFFU, 0xF9U, 0xDFU, 0x02U, 0x25U, 0xF6U, 2U, 0U },
    { MEDIA_TYPE_F5_360_512,    40U,  2U,  9U, 512U,  2U, DATART_0250, 0x2AU, 0x50U, 0xFFU, 0xFDU, 0xDFU, 0x02U, 0x25U, 0xF6U, 0U, 0U },
    { MEDIA_TYPE_F5_160_512,    40U,  1U,  8U, 512U,  2U, DATART_0250, 0x2AU, 0x50U, 0xFFU, 0xFEU, 0xDFU, 0x02U, 0x25U, 0xF6U, 0U, 0U },
    { MEDIA_TYPE_F5_180_512,    40U,  1U,  9U, 512U,  2U, DATART_0250, 0x2AU, 0x50U, 0xFFU, 0xFCU, 0xDFU, 0x02U, 0x25U, 0xF6U, 0U, 0U },
    { MEDIA_TYPE_F5_320_512,    40U,  2U,  8U, 512U,  2U, DATART_0250, 0x2AU, 0x50U, 0xFFU, 0xFFU, 0xDFU, 0x02U, 0x25U, 0xF6U, 0U, 0U },
};

#define MEDIA_TABLE_COUNT (sizeof(g_media_table) / sizeof(g_media_table[0]))

/* Static 9-byte FIFO command frame buffer for host inspection without malloc */
static uint8_t g_cmd_buf[16];

/* Static 16-byte result buffer for split/CHS outputs */
static uint8_t g_result_buf[16];

/* ---- Internal helpers ---- */

static const FdcGeometry *find_geometry(uint32_t media_type) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)MEDIA_TABLE_COUNT; i++) {
        if ((uint32_t)g_media_table[i].media_type == media_type) {
            return &g_media_table[i];
        }
    }
    return 0;
}

static void write_le32(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFU);
    dst[1] = (uint8_t)((val >> 8) & 0xFFU);
    dst[2] = (uint8_t)((val >> 16) & 0xFFU);
    dst[3] = (uint8_t)((val >> 24) & 0xFFU);
}

static uint32_t data_rate_to_kbps(uint8_t code) {
    switch (code & DATART_MASK) {
    case DATART_0500: return 500U;
    case DATART_0300: return 300U;
    case DATART_0250: return 250U;
    case DATART_1000: return 1000U;
    default:          return 0U;
    }
}

/* ---- Exported geometry helpers ---- */

WASM_EXPORT uint32_t fdc_geometry_count(void) {
    return (uint32_t)MEDIA_TABLE_COUNT;
}

WASM_EXPORT uint32_t fdc_geometry_lookup(uint32_t media_type) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)MEDIA_TABLE_COUNT; i++) {
        if ((uint32_t)g_media_table[i].media_type == media_type) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t fdc_geometry_field(uint32_t media_type, uint32_t field) {
    const FdcGeometry *g = find_geometry(media_type);
    if (!g) {
        return 0xFFFFFFFFU;
    }
    switch (field) {
    case FDC_FIELD_MEDIA_TYPE:        return (uint32_t)g->media_type;
    case FDC_FIELD_CYLINDERS:         return (uint32_t)g->cylinders;
    case FDC_FIELD_HEADS:             return (uint32_t)g->heads;
    case FDC_FIELD_SECTORS_PER_TRACK: return (uint32_t)g->sectors_per_track;
    case FDC_FIELD_BYTES_PER_SECTOR:  return (uint32_t)g->bytes_per_sector;
    case FDC_FIELD_SECTOR_LEN_CODE:   return (uint32_t)g->sector_len_code;
    case FDC_FIELD_DATA_RATE_CODE:    return (uint32_t)g->data_rate_code;
    case FDC_FIELD_DATA_RATE_KBPS:    return data_rate_to_kbps(g->data_rate_code);
    case FDC_FIELD_RW_GAP_LENGTH:     return (uint32_t)g->rw_gap_length;
    case FDC_FIELD_FMT_GAP_LENGTH:    return (uint32_t)g->fmt_gap_length;
    case FDC_FIELD_DATA_LENGTH:       return (uint32_t)g->data_length;
    case FDC_FIELD_MEDIA_BYTE:        return (uint32_t)g->media_byte;
    case FDC_FIELD_STEP_RATE:         return (uint32_t)g->step_rate_hut;
    case FDC_FIELD_HEAD_LOAD_TIME:    return (uint32_t)g->head_load_time;
    case FDC_FIELD_MOTOR_OFF_TIME:    return (uint32_t)g->motor_off_time;
    case FDC_FIELD_FMT_FILL_CHAR:     return (uint32_t)g->fmt_fill_char;
    case FDC_FIELD_SKEW_DELTA:        return (uint32_t)g->skew_delta;
    default:                          return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t fdc_geometry_total_sectors(uint32_t media_type) {
    const FdcGeometry *g = find_geometry(media_type);
    if (!g) {
        return 0U;
    }
    return (uint32_t)g->cylinders * (uint32_t)g->heads * (uint32_t)g->sectors_per_track;
}

WASM_EXPORT uint32_t fdc_geometry_total_bytes(uint32_t media_type) {
    const FdcGeometry *g = find_geometry(media_type);
    if (!g) {
        return 0U;
    }
    return (uint32_t)g->cylinders * (uint32_t)g->heads *
           (uint32_t)g->sectors_per_track * (uint32_t)g->bytes_per_sector;
}

WASM_EXPORT uint32_t fdc_sector_len_code(uint32_t bytes_per_sector) {
    switch (bytes_per_sector) {
    case 128U:  return 0U;
    case 256U:  return 1U;
    case 512U:  return 2U;
    case 1024U: return 3U;
    default:    return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t fdc_bytes_per_sector_from_code(uint8_t code) {
    if (code > 3U) {
        return 0U;
    }
    return 1U << ((uint32_t)code + SECTORLENGTHCODE_TO_BYTESHIFT);
}

/* ---- Exported CHS <-> LBA and track-boundary transfer split ---- */

/*
 * Returns packed (cylinder << 16) | (head << 8) | sector_0based,
 * or 0xFFFFFFFF if media_type is unknown or lba is out of bounds.
 */
WASM_EXPORT uint32_t fdc_lba_to_chs(uint32_t media_type, uint32_t lba) {
    const FdcGeometry *g = find_geometry(media_type);
    uint32_t total;
    uint32_t spt;
    uint32_t heads;
    uint32_t track;
    uint32_t cyl;
    uint32_t head;
    uint32_t sec;

    if (!g) {
        return 0xFFFFFFFFU;
    }
    spt = (uint32_t)g->sectors_per_track;
    heads = (uint32_t)g->heads;
    total = (uint32_t)g->cylinders * heads * spt;
    if (lba >= total) {
        return 0xFFFFFFFFU;
    }

    sec = lba % spt;
    track = lba / spt;
    head = track % heads;
    cyl = track / heads;
    return (cyl << 16) | (head << 8) | sec;
}

/*
 * Same as fdc_lba_to_chs but sector field is 1-based for uPD765 commands.
 */
WASM_EXPORT uint32_t fdc_lba_to_chs_1based(uint32_t media_type, uint32_t lba) {
    uint32_t packed = fdc_lba_to_chs(media_type, lba);
    if (packed == 0xFFFFFFFFU) {
        return packed;
    }
    return packed + 1U;
}

/*
 * Converts 0-based (cyl, head, sector) to LBA, or 0xFFFFFFFF if out of range.
 */
WASM_EXPORT uint32_t fdc_chs_to_lba(uint32_t media_type, uint32_t cyl,
                                    uint32_t head, uint32_t sector_0based) {
    const FdcGeometry *g = find_geometry(media_type);
    if (!g) {
        return 0xFFFFFFFFU;
    }
    if (cyl >= (uint32_t)g->cylinders ||
        head >= (uint32_t)g->heads ||
        sector_0based >= (uint32_t)g->sectors_per_track) {
        return 0xFFFFFFFFU;
    }
    return ((cyl * (uint32_t)g->heads) + head) * (uint32_t)g->sectors_per_track + sector_0based;
}

/*
 * Returns the number of sectors remaining from lba through the end of its
 * current track (head). Returns 0 if media_type is unknown or lba is invalid.
 */
WASM_EXPORT uint32_t fdc_track_remaining_sectors(uint32_t media_type, uint32_t lba) {
    const FdcGeometry *g = find_geometry(media_type);
    uint32_t spt;
    uint32_t total;
    uint32_t sec;

    if (!g) {
        return 0U;
    }
    spt = (uint32_t)g->sectors_per_track;
    total = (uint32_t)g->cylinders * (uint32_t)g->heads * spt;
    if (lba >= total) {
        return 0U;
    }
    sec = lba % spt;
    return spt - sec;
}

/*
 * Clamps requested_sectors so a single FDC transfer does not cross a track
 * boundary (matches FlReadWrite in floppy.c). Returns 0 on invalid input.
 */
WASM_EXPORT uint32_t fdc_split_transfer(uint32_t media_type, uint32_t lba,
                                        uint32_t requested_sectors) {
    uint32_t remaining;
    if (requested_sectors == 0U) {
        return 0U;
    }
    remaining = fdc_track_remaining_sectors(media_type, lba);
    if (remaining == 0U) {
        return 0U;
    }
    return (requested_sectors < remaining) ? requested_sectors : remaining;
}

/*
 * Computes track-clamped transfer parameters and writes 16 bytes (four LE u32)
 * into g_result_buf: [cyl, head, sector_1based, count_this_track].
 * Returns count_this_track (0 on invalid input).
 */
WASM_EXPORT uint32_t fdc_split_transfer_calc(uint32_t media_type, uint32_t lba,
                                             uint32_t requested_sectors) {
    uint32_t count = fdc_split_transfer(media_type, lba, requested_sectors);
    uint32_t chs;
    uint32_t i;

    if (count == 0U) {
        for (i = 0U; i < 16U; i++) {
            g_result_buf[i] = 0U;
        }
        return 0U;
    }
    chs = fdc_lba_to_chs(media_type, lba);
    write_le32(&g_result_buf[0],  (chs >> 16) & 0xFFU);
    write_le32(&g_result_buf[4],  (chs >> 8) & 0xFFU);
    write_le32(&g_result_buf[8],  (chs & 0xFFU) + 1U);
    write_le32(&g_result_buf[12], count);
    return count;
}

WASM_EXPORT uint32_t fdc_get_result_u32(uint32_t index) {
    uint32_t off;
    if (index >= 4U) {
        return 0U;
    }
    off = index * 4U;
    return ((uint32_t)g_result_buf[off]) |
           ((uint32_t)g_result_buf[off + 1U] << 8) |
           ((uint32_t)g_result_buf[off + 2U] << 16) |
           ((uint32_t)g_result_buf[off + 3U] << 24);
}

/* ---- Exported ST0/ST1/ST2/ST3 decoders and NTSTATUS error mapping ---- */

WASM_EXPORT uint32_t fdc_decode_st0(uint8_t st0) {
    uint32_t out = (uint32_t)st0;
    uint32_t ic = (uint32_t)(st0 & STREG0_END_MASK);
    if (ic == STREG0_END_NORMAL) {
        out |= ST0_FLAG_NORMAL;
    } else if (ic == STREG0_END_ERROR) {
        out |= ST0_FLAG_ABNORMAL;
    } else if (ic == STREG0_END_INVALID_COMMAND) {
        out |= ST0_FLAG_INVALID_CMD;
    } else {
        out |= ST0_FLAG_READY_CHANGE;
    }
    return out;
}

WASM_EXPORT uint32_t fdc_decode_st1(uint8_t st1) {
    uint32_t out = (uint32_t)st1;
    if ((st1 & STREG1_ERROR_MASK) != 0U) {
        out |= ST_FLAG_HAS_ERROR;
    }
    return out;
}

WASM_EXPORT uint32_t fdc_decode_st2(uint8_t st2) {
    uint32_t out = (uint32_t)st2;
    if ((st2 & STREG2_ERROR_MASK) != 0U) {
        out |= ST_FLAG_HAS_ERROR;
    }
    return out;
}

WASM_EXPORT uint32_t fdc_decode_st3(uint8_t st3) {
    return (uint32_t)st3;
}

/*
 * Direct port of FlInterpretError() from
 * drivers/storage/fdc/flpydisk/floppy.c lines 2330-2435.
 */
WASM_EXPORT uint32_t fdc_interpret_error(uint8_t st1, uint8_t st2) {
    if ((st1 & STREG1_CRC_ERROR) || (st2 & STREG2_CRC_ERROR)) {
        return NT_STATUS_CRC_ERROR;
    }
    if (st1 & STREG1_DATA_OVERRUN) {
        return NT_STATUS_DATA_OVERRUN;
    }
    if ((st1 & STREG1_SECTOR_NOT_FOUND) || (st1 & STREG1_END_OF_DISKETTE)) {
        return NT_STATUS_NONEXISTENT_SECTOR;
    }
    if ((st2 & STREG2_DATA_NOT_FOUND) ||
        (st2 & STREG2_BAD_CYLINDER) ||
        (st2 & STREG2_DELETED_DATA)) {
        return NT_STATUS_DEVICE_DATA_ERROR;
    }
    if (st1 & STREG1_WRITE_PROTECTED) {
        return NT_STATUS_MEDIA_WRITE_PROTECTED;
    }
    if (st1 & STREG1_ID_NOT_FOUND) {
        return NT_STATUS_FLOPPY_ID_MARK_NOT_FOUND;
    }
    if (st2 & STREG2_WRONG_CYLINDER) {
        return NT_STATUS_FLOPPY_WRONG_CYLINDER;
    }
    return NT_STATUS_FLOPPY_UNKNOWN_ERROR;
}

/*
 * Full ST0/ST1/ST2 -> NTSTATUS check: returns STATUS_SUCCESS when ST0 reports
 * normal termination and no ST1/ST2 error flags are set; otherwise delegates
 * to fdc_interpret_error().
 */
WASM_EXPORT uint32_t fdc_status_to_ntstatus(uint8_t st0, uint8_t st1, uint8_t st2) {
    if (((st0 & STREG0_END_MASK) == STREG0_END_NORMAL) &&
        ((st1 & STREG1_ERROR_MASK) == 0U) &&
        ((st2 & STREG2_ERROR_MASK) == 0U)) {
        return NT_STATUS_SUCCESS;
    }
    return fdc_interpret_error(st1, st2);
}

/* ---- Exported DOR and CCR register encode/decode ---- */

/*
 * Encodes Digital Output Register (DRIVE_CONTROL, port 0x3F2):
 *   bits 0..1: drive select (0..3)
 *   bit 2:     DRVCTL_ENABLE_CONTROLLER (not reset)
 *   bit 3:     DRVCTL_ENABLE_DMA_AND_INTERRUPTS
 *   bits 4..7: motor enable mask (bit 4 = drive 0 .. bit 7 = drive 3)
 */
WASM_EXPORT uint32_t fdc_dor_encode(uint8_t drive_select, uint8_t not_reset,
                                    uint8_t dma_irq_enable, uint8_t motor_mask) {
    uint32_t dor = (uint32_t)(drive_select & DRVCTL_DRIVE_MASK);
    if (not_reset) {
        dor |= DRVCTL_ENABLE_CONTROLLER;
    }
    if (dma_irq_enable) {
        dor |= DRVCTL_ENABLE_DMA_AND_INTERRUPTS;
    }
    dor |= (((uint32_t)motor_mask << 4) & DRVCTL_MOTOR_MASK);
    return dor;
}

WASM_EXPORT uint32_t fdc_dor_decode_drive(uint8_t dor) {
    return (uint32_t)(dor & DRVCTL_DRIVE_MASK);
}

WASM_EXPORT uint32_t fdc_dor_decode_not_reset(uint8_t dor) {
    return (dor & DRVCTL_ENABLE_CONTROLLER) ? 1U : 0U;
}

WASM_EXPORT uint32_t fdc_dor_decode_dma_irq(uint8_t dor) {
    return (dor & DRVCTL_ENABLE_DMA_AND_INTERRUPTS) ? 1U : 0U;
}

WASM_EXPORT uint32_t fdc_dor_decode_motors(uint8_t dor) {
    return (uint32_t)((dor & DRVCTL_MOTOR_MASK) >> 4);
}

/*
 * Encodes Configuration Control Register (DATA_RATE, port 0x3F7):
 *   500 kbps -> 0x00 (DATART_0500)
 *   300 kbps -> 0x01 (DATART_0300)
 *   250 kbps -> 0x02 (DATART_0250)
 *  1000 kbps -> 0x03 (DATART_1000)
 * Returns 0xFFFFFFFF for unsupported data rates.
 */
WASM_EXPORT uint32_t fdc_ccr_encode(uint32_t kbps) {
    switch (kbps) {
    case 500U:  return DATART_0500;
    case 300U:  return DATART_0300;
    case 250U:  return DATART_0250;
    case 1000U: return DATART_1000;
    default:    return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t fdc_ccr_decode(uint8_t ccr) {
    return data_rate_to_kbps(ccr);
}

/* ---- Exported 9-byte READ/WRITE DATA command frame builder ---- */

/*
 * Builds a 9-byte NEC uPD765 READ DATA or WRITE DATA command frame matching
 * FlReadWriteTrack() in drivers/storage/fdc/flpydisk/floppy.c (lines 5040-5058)
 * inside g_cmd_buf. Returns 9 on success, 0 on invalid arguments.
 */
WASM_EXPORT uint32_t fdc_build_rw_command(uint8_t is_write, uint8_t mfm,
                                          uint8_t multi_track, uint8_t skip,
                                          uint8_t drive, uint8_t cyl,
                                          uint8_t head, uint8_t sector_1based,
                                          uint8_t sector_len_code,
                                          uint8_t eot_sector,
                                          uint8_t gap_len, uint8_t data_len) {
    uint8_t cmd;
    uint32_t i;

    for (i = 0U; i < 9U; i++) {
        g_cmd_buf[i] = 0U;
    }
    if (drive > 3U || head > 1U) {
        return 0U;
    }

    cmd = is_write ? FDC_OPCODE_WRITE_DATA : FDC_OPCODE_READ_DATA;
    if (mfm) {
        cmd |= COMMND_OPTION_MFM;
    }
    if (multi_track) {
        cmd |= COMMND_OPTION_MULTI_TRACK;
    }
    if (!is_write && skip) {
        cmd |= COMMND_OPTION_SKIP;
    }

    g_cmd_buf[0] = cmd;
    g_cmd_buf[1] = (uint8_t)(((head & 1U) << 2) | (drive & 3U));
    g_cmd_buf[2] = cyl;
    g_cmd_buf[3] = (uint8_t)(head & 1U);
    g_cmd_buf[4] = sector_1based;
    g_cmd_buf[5] = sector_len_code;
    g_cmd_buf[6] = eot_sector;
    g_cmd_buf[7] = gap_len;
    g_cmd_buf[8] = data_len;
    return 9U;
}

/*
 * High-level helper: looks up media geometry, clamps num_sectors to the
 * current track boundary, and populates g_cmd_buf with the 9-byte MFM
 * READ/WRITE DATA command frame. Returns clamped sector count (0 on error).
 */
WASM_EXPORT uint32_t fdc_build_rw_for_media(uint8_t is_write, uint8_t drive,
                                            uint32_t media_type, uint32_t lba,
                                            uint32_t num_sectors) {
    const FdcGeometry *g = find_geometry(media_type);
    uint32_t count;
    uint32_t chs;
    uint8_t cyl;
    uint8_t head;
    uint8_t sec0;
    uint8_t eot;

    if (!g || drive > 3U) {
        return 0U;
    }
    count = fdc_split_transfer(media_type, lba, num_sectors);
    if (count == 0U) {
        return 0U;
    }
    chs = fdc_lba_to_chs(media_type, lba);
    cyl  = (uint8_t)((chs >> 16) & 0xFFU);
    head = (uint8_t)((chs >> 8) & 0xFFU);
    sec0 = (uint8_t)(chs & 0xFFU);
    eot  = (uint8_t)(sec0 + count);

    if (fdc_build_rw_command(is_write, 1U, 0U, 0U, drive, cyl, head,
                             (uint8_t)(sec0 + 1U), g->sector_len_code,
                             eot, g->rw_gap_length, g->data_length) != 9U) {
        return 0U;
    }
    return count;
}

WASM_EXPORT uint8_t fdc_get_cmd_byte(uint32_t index) {
    if (index >= 9U) {
        return 0U;
    }
    return g_cmd_buf[index];
}

WASM_EXPORT const uint8_t *fdc_get_cmd_buf_ptr(void) {
    return g_cmd_buf;
}
