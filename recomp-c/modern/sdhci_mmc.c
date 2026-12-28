/*
 * Standalone freestanding wasm32 SDHCI 4.2 & SD/MMC codec.
 *
 * Specifications:
 *   - SD Host Controller Simplified Specification Version 4.20:
 *       0x0C Transfer Mode Register (16-bit)
 *       0x0E Command Register (16-bit)
 *       0x24 Present State Register (32-bit)
 *       0x28 Host Control 1 Register (8-bit)
 *       0x2C Clock Control Register (16-bit)
 *       Section 1.13.3 ADMA2 Descriptor (64-bit & 96-bit)
 *   - SD Physical Layer Simplified Specification Version 6.00:
 *       48-bit command frame & CRC-7 (polynomial x^7 + x^3 + 1, 0x09)
 *       R1 card status, R2 CID & CSD v1/v2/v3, R3 OCR, R7 echo-back
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define SDHCI_MODULE_VERSION        0x00040200u /* SDHCI 4.2.0 */
#define SDHCI_SCRATCH_SIZE          4096u
#define SDHCI_OUT_SIZE              4096u

static BYTE g_sdhci_scratch[SDHCI_SCRATCH_SIZE];
static BYTE g_sdhci_out[SDHCI_OUT_SIZE];

/* ---- Status codes ---- */

#define SDHCI_OK                    0
#define SDHCI_ERR_NULL              (-1)
#define SDHCI_ERR_SIZE              (-2)
#define SDHCI_ERR_BAD_PARAM         (-3)
#define SDHCI_ERR_CRC               (-4)
#define SDHCI_ERR_FRAMING           (-5)
#define SDHCI_ERR_CSD_VER           (-6)
#define SDHCI_ERR_ALIGN             (-7)
#define SDHCI_ERR_ECHO              (-8)

/* ---- Constants: SD command frame ---- */

#define SD_CMD_FRAME_SIZE           6u
#define SD_CMD_BODY_SIZE            5u
#define SD_CRC7_POLY                0x09u

/* ---- Constants: SD R1 card status bits ---- */

#define SD_R1_AKE_SEQ_ERROR         (1u << 3)
#define SD_R1_APP_CMD               (1u << 5)
#define SD_R1_FX_EVENT              (1u << 6)
#define SD_R1_READY_FOR_DATA        (1u << 8)
#define SD_R1_STATE_SHIFT           9u
#define SD_R1_STATE_MASK            (0x0Fu << 9)
#define SD_R1_ERASE_RESET           (1u << 13)
#define SD_R1_CARD_ECC_DISABLED     (1u << 14)
#define SD_R1_WP_ERASE_SKIP         (1u << 15)
#define SD_R1_CSD_OVERWRITE         (1u << 16)
#define SD_R1_ERROR                 (1u << 19)
#define SD_R1_CC_ERROR              (1u << 20)
#define SD_R1_CARD_ECC_FAILED       (1u << 21)
#define SD_R1_ILLEGAL_COMMAND       (1u << 22)
#define SD_R1_COM_CRC_ERROR         (1u << 23)
#define SD_R1_LOCK_UNLOCK_FAILED    (1u << 24)
#define SD_R1_CARD_IS_LOCKED        (1u << 25)
#define SD_R1_WP_VIOLATION          (1u << 26)
#define SD_R1_ERASE_PARAM           (1u << 27)
#define SD_R1_ERASE_SEQ_ERROR       (1u << 28)
#define SD_R1_BLOCK_LEN_ERROR       (1u << 29)
#define SD_R1_ADDRESS_ERROR         (1u << 30)
#define SD_R1_OUT_OF_RANGE          (1u << 31)

#define SD_R1_ERROR_MASK            (SD_R1_OUT_OF_RANGE | SD_R1_ADDRESS_ERROR | \
                                     SD_R1_BLOCK_LEN_ERROR | SD_R1_ERASE_SEQ_ERROR | \
                                     SD_R1_ERASE_PARAM | SD_R1_WP_VIOLATION | \
                                     SD_R1_LOCK_UNLOCK_FAILED | SD_R1_COM_CRC_ERROR | \
                                     SD_R1_ILLEGAL_COMMAND | SD_R1_CARD_ECC_FAILED | \
                                     SD_R1_CC_ERROR | SD_R1_ERROR | \
                                     SD_R1_CSD_OVERWRITE | SD_R1_WP_ERASE_SKIP | \
                                     SD_R1_AKE_SEQ_ERROR)

/* ---- Constants: SD R3 OCR bits ---- */

#define SD_OCR_V27_28               (1u << 15)
#define SD_OCR_V28_29               (1u << 16)
#define SD_OCR_V29_30               (1u << 17)
#define SD_OCR_V30_31               (1u << 18)
#define SD_OCR_V31_32               (1u << 19)
#define SD_OCR_V32_33               (1u << 20)
#define SD_OCR_V33_34               (1u << 21)
#define SD_OCR_V34_35               (1u << 22)
#define SD_OCR_V35_36               (1u << 23)
#define SD_OCR_VOLTAGE_MASK         0x00FF8000u
#define SD_OCR_S18A                 (1u << 24)
#define SD_OCR_CO2T                 (1u << 27)
#define SD_OCR_UHS2                 (1u << 29)
#define SD_OCR_CCS                  (1u << 30)
#define SD_OCR_BUSY_READY           (1u << 31)

/* ---- Constants: SDHCI register offsets ---- */

#define SDHCI_REG_TRANSFER_MODE     0x0Cu
#define SDHCI_REG_COMMAND           0x0Eu
#define SDHCI_REG_PRESENT_STATE     0x24u
#define SDHCI_REG_HOST_CONTROL_1    0x28u
#define SDHCI_REG_CLOCK_CONTROL     0x2Cu

/* ---- Constants: Transfer Mode (0x0C) ---- */

#define SDHCI_TRNS_DMA              (1u << 0)
#define SDHCI_TRNS_BLK_CNT_EN       (1u << 1)
#define SDHCI_TRNS_AUTO_CMD_SHIFT   2u
#define SDHCI_TRNS_AUTO_CMD_MASK    (3u << 2)
#define SDHCI_TRNS_READ             (1u << 4)
#define SDHCI_TRNS_MULTI            (1u << 5)
#define SDHCI_TRNS_RESP_R5          (1u << 6)
#define SDHCI_TRNS_RESP_ERR_CHK     (1u << 7)
#define SDHCI_TRNS_RESP_INT_DIS     (1u << 8)

/* ---- Constants: Command Register (0x0E) ---- */

#define SDHCI_CMD_RESP_MASK         0x03u
#define SDHCI_CMD_SUB_CMD           (1u << 2)
#define SDHCI_CMD_CRC               (1u << 3)
#define SDHCI_CMD_INDEX             (1u << 4)
#define SDHCI_CMD_DATA              (1u << 5)
#define SDHCI_CMD_TYPE_SHIFT        6u
#define SDHCI_CMD_TYPE_MASK         (3u << 6)
#define SDHCI_CMD_IDX_SHIFT         8u
#define SDHCI_CMD_IDX_MASK          (0x3Fu << 8)

/* ---- Constants: Present State (0x24) ---- */

#define SDHCI_STATE_CMD_INHIBIT     (1u << 0)
#define SDHCI_STATE_DAT_INHIBIT     (1u << 1)
#define SDHCI_STATE_DAT_ACTIVE      (1u << 2)
#define SDHCI_STATE_RETUNE_REQ      (1u << 3)
#define SDHCI_STATE_WR_ACTIVE       (1u << 8)
#define SDHCI_STATE_RD_ACTIVE       (1u << 9)
#define SDHCI_STATE_BUF_WR_EN       (1u << 10)
#define SDHCI_STATE_BUF_RD_EN       (1u << 11)
#define SDHCI_STATE_CARD_INSERTED   (1u << 16)
#define SDHCI_STATE_CARD_STABLE     (1u << 17)
#define SDHCI_STATE_CD_PIN_LEVEL    (1u << 18)
#define SDHCI_STATE_WP_NOT_PROT     (1u << 19)
#define SDHCI_STATE_DAT_SIG_SHIFT   20u
#define SDHCI_STATE_DAT_SIG_MASK    (0x0Fu << 20)
#define SDHCI_STATE_CMD_SIG         (1u << 24)

/* ---- Constants: Host Control 1 (0x28) ---- */

#define SDHCI_HC1_LED               (1u << 0)
#define SDHCI_HC1_4BIT              (1u << 1)
#define SDHCI_HC1_HISPD             (1u << 2)
#define SDHCI_HC1_DMA_SHIFT         3u
#define SDHCI_HC1_DMA_MASK          (3u << 3)
#define SDHCI_HC1_8BIT              (1u << 5)
#define SDHCI_HC1_CD_TEST_LVL       (1u << 6)
#define SDHCI_HC1_CD_TEST_SEL       (1u << 7)

/* ---- Constants: Clock Control (0x2C) ---- */

#define SDHCI_CLK_INT_EN            (1u << 0)
#define SDHCI_CLK_INT_STABLE        (1u << 1)
#define SDHCI_CLK_SD_EN             (1u << 2)
#define SDHCI_CLK_PROG_SEL          (1u << 5)
#define SDHCI_CLK_DIV_HI_SHIFT      6u
#define SDHCI_CLK_DIV_LO_SHIFT      8u
#define SDHCI_CLK_MAX_DIV10         1023u

/* ---- Constants: ADMA2 Descriptor ---- */

#define SDHCI_ADMA2_DESC64_SIZE     8u
#define SDHCI_ADMA2_DESC96_SIZE     12u

#define SDHCI_ADMA2_ATTR_VALID      (1u << 0)
#define SDHCI_ADMA2_ATTR_END        (1u << 1)
#define SDHCI_ADMA2_ATTR_INT        (1u << 2)
#define SDHCI_ADMA2_ATTR_ACT_SHIFT  4u
#define SDHCI_ADMA2_ATTR_ACT_MASK   (3u << 4)
#define SDHCI_ADMA2_ACT_NOP         0u
#define SDHCI_ADMA2_ACT_TRAN        2u
#define SDHCI_ADMA2_ACT_LINK        3u
#define SDHCI_ADMA2_MAX_LEN_16      65536u
#define SDHCI_ADMA2_MAX_LEN_26      0x04000000u /* 64 MiB */

/* ---- Internal freestanding helpers ---- */

INTERNAL void zero_mem(BYTE *dst, DWORD len) {
    volatile BYTE *p = dst;
    for (DWORD i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((DWORD)p[0] | ((DWORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/*
 * Extract up to 32 bits from a 128-bit big-endian SD register (CID/CSD),
 * where bit 127 is buf[0] MSB and bit 0 is buf[15] LSB.
 */
INTERNAL DWORD extract_bits128(const BYTE *buf, DWORD msb, DWORD lsb) {
    DWORD val = 0u;
    DWORD bit;
    if (msb > 127u || lsb > msb || (msb - lsb + 1u) > 32u) {
        return 0u;
    }
    for (bit = msb;; bit--) {
        DWORD byte_idx = 15u - (bit >> 3);
        DWORD bit_idx = bit & 7u;
        val = (val << 1) | (((DWORD)buf[byte_idx] >> bit_idx) & 1u);
        if (bit == lsb) {
            break;
        }
    }
    return val;
}

/* ---- Exported module / buffer accessors ---- */

WASM_EXPORT DWORD sdhci_version(void) {
    return SDHCI_MODULE_VERSION;
}

WASM_EXPORT BYTE *sdhci_scratch_ptr(void) {
    return g_sdhci_scratch;
}

WASM_EXPORT DWORD sdhci_scratch_size(void) {
    return SDHCI_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *sdhci_out_ptr(void) {
    return g_sdhci_out;
}

WASM_EXPORT DWORD sdhci_out_size(void) {
    return SDHCI_OUT_SIZE;
}

/* ---- CRC-7 (polynomial 0x09: x^7 + x^3 + 1) ---- */

WASM_EXPORT BYTE sd_crc7(const BYTE *data, DWORD len) {
    BYTE crc = 0u;
    if (data == NULL) {
        return 0u;
    }
    for (DWORD i = 0; i < len; i++) {
        BYTE b = data[i];
        for (DWORD bit = 0; bit < 8u; bit++) {
            BYTE in = (BYTE)((b >> (7u - bit)) & 1u);
            BYTE fb = (BYTE)(((crc >> 6) & 1u) ^ in);
            crc = (BYTE)((crc << 1) & 0x7Fu);
            if (fb) {
                crc ^= SD_CRC7_POLY;
            }
        }
    }
    return (BYTE)(crc & 0x7Fu);
}

/* ---- SD 48-bit command frame encode / decode / verify ---- */

/*
 * Encode a 48-bit SD command frame into out[0..5].
 * tx = 1 for host-to-card command, 0 for card-to-host response.
 */
WASM_EXPORT INT32 sd_cmd_encode(BYTE cmd_idx, DWORD arg, BYTE tx, BYTE *out) {
    if (out == NULL) {
        return SDHCI_ERR_NULL;
    }
    if (cmd_idx > 63u) {
        return SDHCI_ERR_BAD_PARAM;
    }
    out[0] = (BYTE)(((tx ? 1u : 0u) << 6) | (cmd_idx & 0x3Fu));
    write_be32(out + 1, arg);
    out[5] = (BYTE)((sd_crc7(out, SD_CMD_BODY_SIZE) << 1) | 1u);
    return SDHCI_OK;
}

/*
 * Decode and verify a 48-bit SD command/response frame from frame[0..5].
 * Writes out_fields (3 x DWORD LE = 12 bytes):
 *   [0] cmd_idx (bits 5:0) | (tx << 8) | (start << 9) | (end << 10)
 *   [1] arg (32-bit)
 *   [2] received_crc7 | (computed_crc7 << 8)
 */
WASM_EXPORT INT32 sd_cmd_decode(const BYTE *frame, BYTE *out_fields) {
    BYTE start_bit, tx_bit, end_bit, cmd_idx;
    BYTE recv_crc, calc_crc;
    DWORD arg;

    if (frame == NULL || out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    start_bit = (BYTE)((frame[0] >> 7) & 1u);
    tx_bit = (BYTE)((frame[0] >> 6) & 1u);
    cmd_idx = (BYTE)(frame[0] & 0x3Fu);
    arg = read_be32(frame + 1);
    recv_crc = (BYTE)((frame[5] >> 1) & 0x7Fu);
    end_bit = (BYTE)(frame[5] & 1u);
    calc_crc = sd_crc7(frame, SD_CMD_BODY_SIZE);

    write_le32(out_fields + 0,
               (DWORD)cmd_idx |
               ((DWORD)tx_bit << 8) |
               ((DWORD)start_bit << 9) |
               ((DWORD)end_bit << 10));
    write_le32(out_fields + 4, arg);
    write_le32(out_fields + 8, (DWORD)recv_crc | ((DWORD)calc_crc << 8));

    if (start_bit != 0u || end_bit != 1u) {
        return SDHCI_ERR_FRAMING;
    }
    if (recv_crc != calc_crc) {
        return SDHCI_ERR_CRC;
    }
    return SDHCI_OK;
}

WASM_EXPORT INT32 sd_cmd_verify(const BYTE *frame) {
    BYTE start_bit, end_bit, recv_crc, calc_crc;
    if (frame == NULL) {
        return SDHCI_ERR_NULL;
    }
    start_bit = (BYTE)((frame[0] >> 7) & 1u);
    end_bit = (BYTE)(frame[5] & 1u);
    if (start_bit != 0u || end_bit != 1u) {
        return SDHCI_ERR_FRAMING;
    }
    recv_crc = (BYTE)((frame[5] >> 1) & 0x7Fu);
    calc_crc = sd_crc7(frame, SD_CMD_BODY_SIZE);
    if (recv_crc != calc_crc) {
        return SDHCI_ERR_CRC;
    }
    return SDHCI_OK;
}

/* ---- SD R1 Card Status helpers ---- */

/*
 * Decode 32-bit R1 card status into out_fields (4 x DWORD LE = 16 bytes):
 *   [0] raw status
 *   [1] error_mask (nonzero if any error bit is set)
 *   [2] current_state (0..15)
 *   [3] flags: bit 0=ready_for_data, bit 1=app_cmd, bit 2=locked,
 *              bit 3=fx_event, bit 4=erase_reset, bit 5=ecc_disabled
 */
WASM_EXPORT INT32 sd_r1_decode(DWORD status, BYTE *out_fields) {
    DWORD err_mask, state, flags = 0u;
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    err_mask = status & SD_R1_ERROR_MASK;
    state = (status & SD_R1_STATE_MASK) >> SD_R1_STATE_SHIFT;
    if (status & SD_R1_READY_FOR_DATA)    flags |= (1u << 0);
    if (status & SD_R1_APP_CMD)           flags |= (1u << 1);
    if (status & SD_R1_CARD_IS_LOCKED)    flags |= (1u << 2);
    if (status & SD_R1_FX_EVENT)          flags |= (1u << 3);
    if (status & SD_R1_ERASE_RESET)       flags |= (1u << 4);
    if (status & SD_R1_CARD_ECC_DISABLED) flags |= (1u << 5);

    write_le32(out_fields + 0, status);
    write_le32(out_fields + 4, err_mask);
    write_le32(out_fields + 8, state);
    write_le32(out_fields + 12, flags);
    return SDHCI_OK;
}

WASM_EXPORT DWORD sd_r1_state(DWORD status) {
    return (status & SD_R1_STATE_MASK) >> SD_R1_STATE_SHIFT;
}

WASM_EXPORT DWORD sd_r1_has_error(DWORD status) {
    return (status & SD_R1_ERROR_MASK) != 0u ? 1u : 0u;
}

/* ---- SD R2 128-bit CID decoder ---- */

/*
 * Decode 16-byte big-endian SD CID register (bits [127:0]).
 * Writes 24 bytes to out_fields:
 *   [0]      MID (8-bit manufacturer ID)
 *   [1..2]   OID (2 ASCII chars)
 *   [3..7]   PNM (5 ASCII chars)
 *   [8]      PRV (major << 4 | minor)
 *   [9]      CRC7 (bits [7:1])
 *   [10..11] MDT year (16-bit LE, 2000 + offset)
 *   [12]     MDT month (1..12)
 *   [13..15] reserved (0)
 *   [16..19] PSN (32-bit LE serial number)
 *   [20..23] raw MDT field [19:8] (32-bit LE)
 */
WASM_EXPORT INT32 sd_cid_decode(const BYTE *cid16, BYTE *out_fields) {
    DWORD mid, oid, prv, psn, mdt, crc;
    DWORD year_off, month;
    if (cid16 == NULL || out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    zero_mem(out_fields, 24u);

    mid = extract_bits128(cid16, 127u, 120u);
    oid = extract_bits128(cid16, 119u, 104u);
    prv = extract_bits128(cid16, 63u, 56u);
    psn = extract_bits128(cid16, 55u, 24u);
    mdt = extract_bits128(cid16, 19u, 8u);
    crc = extract_bits128(cid16, 7u, 1u);

    year_off = (mdt >> 4) & 0xFFu;
    month = mdt & 0x0Fu;

    out_fields[0] = (BYTE)mid;
    out_fields[1] = (BYTE)((oid >> 8) & 0xFFu);
    out_fields[2] = (BYTE)(oid & 0xFFu);
    out_fields[3] = cid16[3];
    out_fields[4] = cid16[4];
    out_fields[5] = cid16[5];
    out_fields[6] = cid16[6];
    out_fields[7] = cid16[7];
    out_fields[8] = (BYTE)prv;
    out_fields[9] = (BYTE)crc;
    write_le16(out_fields + 10, (WORD)(2000u + year_off));
    out_fields[12] = (BYTE)month;
    write_le32(out_fields + 16, psn);
    write_le32(out_fields + 20, mdt);
    return SDHCI_OK;
}

/* ---- SD R2 128-bit CSD v1/v2/v3 decoder & capacity calc ---- */

/*
 * Decode 16-byte big-endian SD CSD register (bits [127:0]).
 * Writes 36 bytes (9 x DWORD LE) to out_fields:
 *   [0] csd_structure (0=v1.0, 1=v2.0, 2=v3.0)
 *   [1] read_bl_len (bytes, e.g. 512, 1024, 2048)
 *   [2] c_size (raw field)
 *   [3] c_size_mult (raw field for v1, 0 for v2/v3)
 *   [4] blocks_lo (capacity in 512-byte blocks, low 32 bits)
 *   [5] blocks_hi (capacity in 512-byte blocks, high 32 bits)
 *   [6] bytes_lo (capacity in bytes, low 32 bits)
 *   [7] bytes_hi (capacity in bytes, high 32 bits)
 *   [8] misc: bits [11:0]=ccc, [19:12]=tran_speed, [23:20]=write_bl_len_log2,
 *             bit 24=perm_wp, bit 25=tmp_wp, bits [27:26]=file_format
 */
WASM_EXPORT INT32 sd_csd_decode(const BYTE *csd16, BYTE *out_fields) {
    DWORD ver, read_bl_len_log2, read_bl_len;
    DWORD write_bl_len_log2, ccc, tran_speed;
    DWORD perm_wp, tmp_wp, file_fmt;
    DWORD c_size = 0u, c_size_mult = 0u;
    DWORD blocks_lo = 0u, blocks_hi = 0u;
    DWORD bytes_lo = 0u, bytes_hi = 0u;

    if (csd16 == NULL || out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }

    ver = extract_bits128(csd16, 127u, 126u);
    tran_speed = extract_bits128(csd16, 103u, 96u);
    ccc = extract_bits128(csd16, 95u, 84u);
    read_bl_len_log2 = extract_bits128(csd16, 83u, 80u);
    write_bl_len_log2 = extract_bits128(csd16, 25u, 22u);
    perm_wp = extract_bits128(csd16, 13u, 13u);
    tmp_wp = extract_bits128(csd16, 12u, 12u);
    file_fmt = extract_bits128(csd16, 11u, 10u);

    if (read_bl_len_log2 > 15u) {
        return SDHCI_ERR_BAD_PARAM;
    }
    read_bl_len = 1u << read_bl_len_log2;

    if (ver == 0u) {
        /* CSD v1.0 (SDSC): capacity = (C_SIZE + 1) * 2^(C_SIZE_MULT + 2 + READ_BL_LEN) */
        DWORD shift;
        DWORD units;
        c_size = extract_bits128(csd16, 73u, 62u);
        c_size_mult = extract_bits128(csd16, 49u, 47u);
        units = c_size + 1u;
        shift = c_size_mult + 2u + read_bl_len_log2;
        if (shift < 32u) {
            bytes_lo = units << shift;
            bytes_hi = (shift == 0u) ? 0u : (units >> (32u - shift));
        } else {
            bytes_lo = 0u;
            bytes_hi = units << (shift - 32u);
        }
        blocks_lo = (bytes_lo >> 9) | (bytes_hi << 23);
        blocks_hi = bytes_hi >> 9;
    } else if (ver == 1u) {
        /* CSD v2.0 (SDHC/SDXC): capacity = (C_SIZE + 1) * 512 KiB = (C_SIZE + 1) * 1024 blocks */
        DWORD units;
        c_size = extract_bits128(csd16, 69u, 48u);
        units = c_size + 1u;
        blocks_lo = units << 10;
        blocks_hi = units >> 22;
        /* bytes = blocks * 512 = units * 2^19 */
        bytes_lo = units << 19;
        bytes_hi = units >> 13;
    } else if (ver == 2u) {
        /* CSD v3.0 (SDUC): C_SIZE is 28 bits [75:48], same 512 KiB unit */
        DWORD units;
        c_size = extract_bits128(csd16, 75u, 48u);
        units = c_size + 1u;
        blocks_lo = units << 10;
        blocks_hi = units >> 22;
        bytes_lo = units << 19;
        bytes_hi = units >> 13;
    } else {
        return SDHCI_ERR_CSD_VER;
    }

    write_le32(out_fields + 0, ver);
    write_le32(out_fields + 4, read_bl_len);
    write_le32(out_fields + 8, c_size);
    write_le32(out_fields + 12, c_size_mult);
    write_le32(out_fields + 16, blocks_lo);
    write_le32(out_fields + 20, blocks_hi);
    write_le32(out_fields + 24, bytes_lo);
    write_le32(out_fields + 28, bytes_hi);
    write_le32(out_fields + 32,
               (ccc & 0xFFFu) |
               ((tran_speed & 0xFFu) << 12) |
               ((write_bl_len_log2 & 0x0Fu) << 20) |
               ((perm_wp & 1u) << 24) |
               ((tmp_wp & 1u) << 25) |
               ((file_fmt & 3u) << 26));
    return SDHCI_OK;
}

/* ---- SD R3 OCR decoder ---- */

/*
 * Decode 32-bit R3 OCR register into out_fields (3 x DWORD LE = 12 bytes):
 *   [0] raw OCR
 *   [1] voltage_window_mask (bits [23:15])
 *   [2] flags: bit 0=busy_ready (bit 31), bit 1=ccs (bit 30),
 *              bit 2=uhs2 (bit 29), bit 3=co2t (bit 27),
 *              bit 4=s18a (bit 24)
 */
WASM_EXPORT INT32 sd_ocr_decode(DWORD ocr, BYTE *out_fields) {
    DWORD flags = 0u;
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    if (ocr & SD_OCR_BUSY_READY) flags |= (1u << 0);
    if (ocr & SD_OCR_CCS)        flags |= (1u << 1);
    if (ocr & SD_OCR_UHS2)       flags |= (1u << 2);
    if (ocr & SD_OCR_CO2T)       flags |= (1u << 3);
    if (ocr & SD_OCR_S18A)       flags |= (1u << 4);

    write_le32(out_fields + 0, ocr);
    write_le32(out_fields + 4, ocr & SD_OCR_VOLTAGE_MASK);
    write_le32(out_fields + 8, flags);
    return SDHCI_OK;
}

/* ---- SD R7 (CMD8 SEND_IF_COND) helpers ---- */

WASM_EXPORT DWORD sd_r7_encode_arg(BYTE vhs, BYTE check_pattern) {
    return (((DWORD)(vhs & 0x0Fu)) << 8) | (DWORD)check_pattern;
}

/*
 * Decode 32-bit R7 echo-back into out_fields (2 x DWORD LE = 8 bytes):
 *   [0] vhs (voltage accepted, bits [11:8])
 *   [1] check_pattern (bits [7:0])
 */
WASM_EXPORT INT32 sd_r7_decode(DWORD r7, BYTE *out_fields) {
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    write_le32(out_fields + 0, (r7 >> 8) & 0x0Fu);
    write_le32(out_fields + 4, r7 & 0xFFu);
    return SDHCI_OK;
}

WASM_EXPORT INT32 sd_r7_verify_echo(DWORD sent_arg, DWORD r7_resp) {
    if ((r7_resp & 0x0FFFu) != (sent_arg & 0x0FFFu)) {
        return SDHCI_ERR_ECHO;
    }
    return SDHCI_OK;
}

/* ---- SDHCI Transfer Mode Register (0x0C, 16-bit) ---- */

WASM_EXPORT WORD sdhci_trns_mode_encode(
    BYTE dma_en,
    BYTE blk_cnt_en,
    BYTE auto_cmd,
    BYTE dir_read,
    BYTE multi_blk)
{
    WORD reg = 0u;
    if (dma_en)     reg |= (WORD)SDHCI_TRNS_DMA;
    if (blk_cnt_en) reg |= (WORD)SDHCI_TRNS_BLK_CNT_EN;
    reg |= (WORD)(((DWORD)(auto_cmd & 3u)) << SDHCI_TRNS_AUTO_CMD_SHIFT);
    if (dir_read)   reg |= (WORD)SDHCI_TRNS_READ;
    if (multi_blk)  reg |= (WORD)SDHCI_TRNS_MULTI;
    return reg;
}

/*
 * Decode 16-bit Transfer Mode register into out_fields (6 x DWORD LE = 24 bytes):
 *   [0] dma_en, [1] blk_cnt_en, [2] auto_cmd, [3] dir_read, [4] multi_blk,
 *   [5] extra (bit 0=resp_r5, bit 1=resp_err_chk, bit 2=resp_int_dis)
 */
WASM_EXPORT INT32 sdhci_trns_mode_decode(WORD reg, BYTE *out_fields) {
    DWORD extra = 0u;
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    if (reg & SDHCI_TRNS_RESP_R5)      extra |= 1u;
    if (reg & SDHCI_TRNS_RESP_ERR_CHK) extra |= 2u;
    if (reg & SDHCI_TRNS_RESP_INT_DIS) extra |= 4u;

    write_le32(out_fields + 0,  (reg & SDHCI_TRNS_DMA) ? 1u : 0u);
    write_le32(out_fields + 4,  (reg & SDHCI_TRNS_BLK_CNT_EN) ? 1u : 0u);
    write_le32(out_fields + 8,  ((DWORD)reg & SDHCI_TRNS_AUTO_CMD_MASK) >> SDHCI_TRNS_AUTO_CMD_SHIFT);
    write_le32(out_fields + 12, (reg & SDHCI_TRNS_READ) ? 1u : 0u);
    write_le32(out_fields + 16, (reg & SDHCI_TRNS_MULTI) ? 1u : 0u);
    write_le32(out_fields + 20, extra);
    return SDHCI_OK;
}

/* ---- SDHCI Command Register (0x0E, 16-bit) ---- */

WASM_EXPORT WORD sdhci_cmd_reg_encode(
    BYTE cmd_idx,
    BYTE cmd_type,
    BYTE data_present,
    BYTE idx_check,
    BYTE crc_check,
    BYTE resp_type)
{
    WORD reg = 0u;
    reg |= (WORD)(resp_type & SDHCI_CMD_RESP_MASK);
    if (crc_check)    reg |= (WORD)SDHCI_CMD_CRC;
    if (idx_check)    reg |= (WORD)SDHCI_CMD_INDEX;
    if (data_present) reg |= (WORD)SDHCI_CMD_DATA;
    reg |= (WORD)(((DWORD)(cmd_type & 3u)) << SDHCI_CMD_TYPE_SHIFT);
    reg |= (WORD)(((DWORD)(cmd_idx & 0x3Fu)) << SDHCI_CMD_IDX_SHIFT);
    return reg;
}

/*
 * Decode 16-bit Command register into out_fields (6 x DWORD LE = 24 bytes):
 *   [0] cmd_idx, [1] cmd_type, [2] data_present, [3] idx_check,
 *   [4] crc_check, [5] resp_type
 */
WASM_EXPORT INT32 sdhci_cmd_reg_decode(WORD reg, BYTE *out_fields) {
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    write_le32(out_fields + 0,  ((DWORD)reg & SDHCI_CMD_IDX_MASK) >> SDHCI_CMD_IDX_SHIFT);
    write_le32(out_fields + 4,  ((DWORD)reg & SDHCI_CMD_TYPE_MASK) >> SDHCI_CMD_TYPE_SHIFT);
    write_le32(out_fields + 8,  (reg & SDHCI_CMD_DATA) ? 1u : 0u);
    write_le32(out_fields + 12, (reg & SDHCI_CMD_INDEX) ? 1u : 0u);
    write_le32(out_fields + 16, (reg & SDHCI_CMD_CRC) ? 1u : 0u);
    write_le32(out_fields + 20, (DWORD)reg & SDHCI_CMD_RESP_MASK);
    return SDHCI_OK;
}

/* ---- SDHCI Present State Register (0x24, 32-bit) ---- */

/*
 * Decode 32-bit Present State register into out_fields (8 x DWORD LE = 32 bytes):
 *   [0] cmd_inhibit, [1] dat_inhibit, [2] dat_active, [3] card_inserted,
 *   [4] card_stable, [5] write_protected (1 if WP active, i.e. pin level == 0),
 *   [6] dat_line_levels (4 bits), [7] cmd_line_level (1 bit)
 */
WASM_EXPORT INT32 sdhci_present_state_decode(DWORD state, BYTE *out_fields) {
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    write_le32(out_fields + 0,  (state & SDHCI_STATE_CMD_INHIBIT) ? 1u : 0u);
    write_le32(out_fields + 4,  (state & SDHCI_STATE_DAT_INHIBIT) ? 1u : 0u);
    write_le32(out_fields + 8,  (state & SDHCI_STATE_DAT_ACTIVE) ? 1u : 0u);
    write_le32(out_fields + 12, (state & SDHCI_STATE_CARD_INSERTED) ? 1u : 0u);
    write_le32(out_fields + 16, (state & SDHCI_STATE_CARD_STABLE) ? 1u : 0u);
    write_le32(out_fields + 20, (state & SDHCI_STATE_WP_NOT_PROT) ? 0u : 1u);
    write_le32(out_fields + 24, (state & SDHCI_STATE_DAT_SIG_MASK) >> SDHCI_STATE_DAT_SIG_SHIFT);
    write_le32(out_fields + 28, (state & SDHCI_STATE_CMD_SIG) ? 1u : 0u);
    return SDHCI_OK;
}

WASM_EXPORT DWORD sdhci_can_issue_cmd(DWORD state, BYTE needs_dat) {
    if (state & SDHCI_STATE_CMD_INHIBIT) {
        return 0u;
    }
    if (needs_dat && (state & SDHCI_STATE_DAT_INHIBIT)) {
        return 0u;
    }
    return 1u;
}

/* ---- SDHCI Host Control 1 Register (0x28, 8-bit) ---- */

/*
 * bus_width: 1, 4, or 8 (other values return 0 with default 1-bit width).
 * dma_sel: 0=SDMA, 2=32-bit ADMA2, 3=64-bit ADMA2.
 */
WASM_EXPORT BYTE sdhci_hc1_encode(BYTE bus_width, BYTE high_speed, BYTE dma_sel, BYTE led_on) {
    BYTE reg = 0u;
    if (led_on) reg |= (BYTE)SDHCI_HC1_LED;
    if (bus_width == 8u) {
        reg |= (BYTE)SDHCI_HC1_8BIT;
    } else if (bus_width == 4u) {
        reg |= (BYTE)SDHCI_HC1_4BIT;
    }
    if (high_speed) reg |= (BYTE)SDHCI_HC1_HISPD;
    reg |= (BYTE)(((DWORD)(dma_sel & 3u)) << SDHCI_HC1_DMA_SHIFT);
    return reg;
}

/*
 * Decode 8-bit Host Control 1 register into out_fields (4 x DWORD LE = 16 bytes):
 *   [0] bus_width (1, 4, or 8), [1] high_speed, [2] dma_sel, [3] led_on
 */
WASM_EXPORT INT32 sdhci_hc1_decode(BYTE reg, BYTE *out_fields) {
    DWORD width = 1u;
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    if (reg & SDHCI_HC1_8BIT) {
        width = 8u;
    } else if (reg & SDHCI_HC1_4BIT) {
        width = 4u;
    }
    write_le32(out_fields + 0,  width);
    write_le32(out_fields + 4,  (reg & SDHCI_HC1_HISPD) ? 1u : 0u);
    write_le32(out_fields + 8,  ((DWORD)reg & SDHCI_HC1_DMA_MASK) >> SDHCI_HC1_DMA_SHIFT);
    write_le32(out_fields + 12, (reg & SDHCI_HC1_LED) ? 1u : 0u);
    return SDHCI_OK;
}

/* ---- SDHCI Clock Control Register (0x2C, 16-bit) ---- */

/*
 * Calculate 10-bit divided clock divider for SDHCI 3.0/4.2.
 * Returns div in [0..1023] such that actual_clk <= target_hz.
 *   div == 0 => actual_clk = base_hz
 *   div >  0 => actual_clk = base_hz / (2 * div)
 */
WASM_EXPORT DWORD sdhci_clk_calc_div10(DWORD base_hz, DWORD target_hz) {
    DWORD div;
    if (base_hz == 0u || target_hz == 0u) {
        return SDHCI_CLK_MAX_DIV10;
    }
    if (base_hz <= target_hz) {
        return 0u;
    }
    /* ceil(base_hz / (2 * target_hz)) */
    div = (base_hz + (2u * target_hz) - 1u) / (2u * target_hz);
    if (div == 0u) {
        div = 1u;
    }
    if (div > SDHCI_CLK_MAX_DIV10) {
        div = SDHCI_CLK_MAX_DIV10;
    }
    return div;
}

WASM_EXPORT DWORD sdhci_clk_actual_hz(DWORD base_hz, DWORD div10) {
    if (div10 == 0u) {
        return base_hz;
    }
    return base_hz / (2u * div10);
}

WASM_EXPORT WORD sdhci_clk_ctrl_encode(DWORD div10, BYTE int_en, BYTE sd_en, BYTE prog_sel) {
    WORD reg = 0u;
    DWORD d = div10 & SDHCI_CLK_MAX_DIV10;
    if (int_en)   reg |= (WORD)SDHCI_CLK_INT_EN;
    if (sd_en)    reg |= (WORD)SDHCI_CLK_SD_EN;
    if (prog_sel) reg |= (WORD)SDHCI_CLK_PROG_SEL;
    reg |= (WORD)(((d >> 8) & 3u) << SDHCI_CLK_DIV_HI_SHIFT);
    reg |= (WORD)((d & 0xFFu) << SDHCI_CLK_DIV_LO_SHIFT);
    return reg;
}

/*
 * Decode 16-bit Clock Control register into out_fields (5 x DWORD LE = 20 bytes):
 *   [0] div10, [1] int_en, [2] int_stable, [3] sd_en, [4] prog_sel
 */
WASM_EXPORT INT32 sdhci_clk_ctrl_decode(WORD reg, BYTE *out_fields) {
    DWORD div10;
    if (out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    div10 = ((((DWORD)reg >> SDHCI_CLK_DIV_LO_SHIFT) & 0xFFu) |
             ((((DWORD)reg >> SDHCI_CLK_DIV_HI_SHIFT) & 3u) << 8));
    write_le32(out_fields + 0,  div10);
    write_le32(out_fields + 4,  (reg & SDHCI_CLK_INT_EN) ? 1u : 0u);
    write_le32(out_fields + 8,  (reg & SDHCI_CLK_INT_STABLE) ? 1u : 0u);
    write_le32(out_fields + 12, (reg & SDHCI_CLK_SD_EN) ? 1u : 0u);
    write_le32(out_fields + 16, (reg & SDHCI_CLK_PROG_SEL) ? 1u : 0u);
    return SDHCI_OK;
}

/* ---- ADMA2 64-bit & 96-bit descriptor encode / decode ---- */

INTERNAL WORD adma2_build_attr(BYTE valid, BYTE end, BYTE intr, BYTE act, DWORD len_hi10) {
    WORD attr = 0u;
    if (valid) attr |= (WORD)SDHCI_ADMA2_ATTR_VALID;
    if (end)   attr |= (WORD)SDHCI_ADMA2_ATTR_END;
    if (intr)  attr |= (WORD)SDHCI_ADMA2_ATTR_INT;
    attr |= (WORD)(((DWORD)(act & 3u)) << SDHCI_ADMA2_ATTR_ACT_SHIFT);
    attr |= (WORD)((len_hi10 & 0x03FFu) << 6);
    return attr;
}

/*
 * Encode 64-bit (8-byte) ADMA2 descriptor into out[0..7].
 * len26_mode: 0 = 16-bit length (0 encodes 65536), 1 = 26-bit length (SDHCI 4.2).
 */
WASM_EXPORT INT32 sdhci_adma2_encode64(
    BYTE valid,
    BYTE end,
    BYTE intr,
    BYTE act,
    DWORD length,
    DWORD addr_lo,
    BYTE len26_mode,
    BYTE *out)
{
    WORD attr, len_lo;
    DWORD len_hi = 0u;

    if (out == NULL) {
        return SDHCI_ERR_NULL;
    }
    if (act > 3u || act == 1u) {
        return SDHCI_ERR_BAD_PARAM;
    }
    if (len26_mode) {
        if (length > SDHCI_ADMA2_MAX_LEN_26) {
            return SDHCI_ERR_BAD_PARAM;
        }
        if (length == SDHCI_ADMA2_MAX_LEN_26) {
            len_lo = 0u;
            len_hi = 0u;
        } else {
            len_lo = (WORD)(length & 0xFFFFu);
            len_hi = (length >> 16) & 0x03FFu;
        }
    } else {
        if (length > SDHCI_ADMA2_MAX_LEN_16) {
            return SDHCI_ERR_BAD_PARAM;
        }
        len_lo = (length == SDHCI_ADMA2_MAX_LEN_16) ? 0u : (WORD)(length & 0xFFFFu);
    }

    attr = adma2_build_attr(valid, end, intr, act, len_hi);
    write_le16(out + 0, attr);
    write_le16(out + 2, len_lo);
    write_le32(out + 4, addr_lo);
    return SDHCI_OK;
}

/*
 * Decode 64-bit (8-byte) ADMA2 descriptor from desc[0..7].
 * Writes out_fields (6 x DWORD LE = 24 bytes):
 *   [0] valid, [1] end, [2] int, [3] act, [4] length (decoded bytes), [5] addr_lo
 */
WASM_EXPORT INT32 sdhci_adma2_decode64(const BYTE *desc, BYTE len26_mode, BYTE *out_fields) {
    WORD attr, len_lo;
    DWORD length, addr_lo;

    if (desc == NULL || out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    attr = read_le16(desc + 0);
    len_lo = read_le16(desc + 2);
    addr_lo = read_le32(desc + 4);

    if (len26_mode) {
        DWORD len_hi = ((DWORD)attr >> 6) & 0x03FFu;
        length = (len_hi << 16) | (DWORD)len_lo;
        if (length == 0u && (attr & SDHCI_ADMA2_ATTR_VALID) &&
            (((DWORD)attr & SDHCI_ADMA2_ATTR_ACT_MASK) >> SDHCI_ADMA2_ATTR_ACT_SHIFT) == SDHCI_ADMA2_ACT_TRAN) {
            length = SDHCI_ADMA2_MAX_LEN_26;
        }
    } else {
        length = (DWORD)len_lo;
        if (length == 0u && (attr & SDHCI_ADMA2_ATTR_VALID) &&
            (((DWORD)attr & SDHCI_ADMA2_ATTR_ACT_MASK) >> SDHCI_ADMA2_ATTR_ACT_SHIFT) == SDHCI_ADMA2_ACT_TRAN) {
            length = SDHCI_ADMA2_MAX_LEN_16;
        }
    }

    write_le32(out_fields + 0,  (attr & SDHCI_ADMA2_ATTR_VALID) ? 1u : 0u);
    write_le32(out_fields + 4,  (attr & SDHCI_ADMA2_ATTR_END) ? 1u : 0u);
    write_le32(out_fields + 8,  (attr & SDHCI_ADMA2_ATTR_INT) ? 1u : 0u);
    write_le32(out_fields + 12, ((DWORD)attr & SDHCI_ADMA2_ATTR_ACT_MASK) >> SDHCI_ADMA2_ATTR_ACT_SHIFT);
    write_le32(out_fields + 16, length);
    write_le32(out_fields + 20, addr_lo);
    return SDHCI_OK;
}

/*
 * Encode 96-bit (12-byte) ADMA2 descriptor into out[0..11].
 */
WASM_EXPORT INT32 sdhci_adma2_encode96(
    BYTE valid,
    BYTE end,
    BYTE intr,
    BYTE act,
    DWORD length,
    DWORD addr_lo,
    DWORD addr_hi,
    BYTE len26_mode,
    BYTE *out)
{
    INT32 rc;
    if (out == NULL) {
        return SDHCI_ERR_NULL;
    }
    rc = sdhci_adma2_encode64(valid, end, intr, act, length, addr_lo, len26_mode, out);
    if (rc != SDHCI_OK) {
        return rc;
    }
    write_le32(out + 8, addr_hi);
    return SDHCI_OK;
}

/*
 * Decode 96-bit (12-byte) ADMA2 descriptor from desc[0..11].
 * Writes out_fields (7 x DWORD LE = 28 bytes):
 *   [0] valid, [1] end, [2] int, [3] act, [4] length, [5] addr_lo, [6] addr_hi
 */
WASM_EXPORT INT32 sdhci_adma2_decode96(const BYTE *desc, BYTE len26_mode, BYTE *out_fields) {
    INT32 rc;
    if (desc == NULL || out_fields == NULL) {
        return SDHCI_ERR_NULL;
    }
    rc = sdhci_adma2_decode64(desc, len26_mode, out_fields);
    if (rc != SDHCI_OK) {
        return rc;
    }
    write_le32(out_fields + 24, read_le32(desc + 8));
    return SDHCI_OK;
}
