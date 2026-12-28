/*
 * Standalone freestanding wasm32 I2C / SMBus 3.2 protocol, PEC CRC-8,
 * Intel ICH/PCH SMBus host controller, and DDR4/DDR5 SPD codec.
 *
 * Specifications:
 *   - NXP UM10204 I2C-bus specification and user manual (7-bit / 10-bit
 *     addressing, R/W bit, reserved address table).
 *   - System Management Bus (SMBus) Specification Version 3.2 (PEC CRC-8
 *     poly 0x07 init 0x00, Quick / Send / Receive / Byte / Word / Process
 *     Call / Block Read & Write transactions up to 32 bytes).
 *   - Intel ICH/PCH SMBus Host Controller registers (HST_STS, HST_CNT,
 *     HST_CMD, XMIT_SLVA, HST_D0, HST_D1, HOST_BLOCK_DB, PEC).
 *   - JEDEC JESD21-C (DDR4) and JESD400-5 (DDR5) SPD base CRC-16/XMODEM
 *     (poly 0x1021, init 0x0000) and basic density/geometry header fields.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - Exported 8-bit parameters use uint8_t/uint32_t (no signext i8 issues).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define I2C_SMBUS_MODULE_VERSION        0x00030200u /* SMBus 3.2 */
#define I2C_SMBUS_SCRATCH_SIZE          1024u
#define I2C_SMBUS_OUT_SIZE              1024u

static uint8_t g_scratch[I2C_SMBUS_SCRATCH_SIZE];
static uint8_t g_out[I2C_SMBUS_OUT_SIZE];

/* ---- Status / error codes ---- */

#define I2C_OK                          0
#define I2C_ERR_NULL                    (-1)
#define I2C_ERR_SIZE                    (-2)
#define I2C_ERR_ADDR                    (-3)
#define I2C_ERR_PARAM                   (-4)
#define I2C_ERR_PEC                     (-5)
#define I2C_ERR_FORMAT                  (-6)
#define I2C_ERR_COUNT                   (-7)

/* ---- I2C reserved address classification (UM10204 Table 3) ---- */

#define I2C_ADDR_KIND_NORMAL            0u
#define I2C_ADDR_KIND_GENERAL_CALL      1u  /* 0x00 (W) / START byte (R) */
#define I2C_ADDR_KIND_CBUS              2u  /* 0x01 */
#define I2C_ADDR_KIND_DIFF_BUS          3u  /* 0x02 */
#define I2C_ADDR_KIND_RESERVED_FUTURE   4u  /* 0x03, 0x7D..0x7F */
#define I2C_ADDR_KIND_HS_MODE           5u  /* 0x04..0x07 */
#define I2C_ADDR_KIND_10BIT_PREFIX      6u  /* 0x78..0x7B */
#define I2C_ADDR_KIND_DEVICE_ID         7u  /* 0x7C */

/* SMBus 3.2 special fixed 7-bit addresses */
#define SMBUS_ADDR_HOST                 0x08u
#define SMBUS_ADDR_ALERT_RESPONSE       0x0Cu
#define SMBUS_ADDR_DEV_DEFAULT_ARP      0x61u

/* ---- SMBus transaction types ---- */

#define SMBUS_TX_QUICK                  0u
#define SMBUS_TX_SEND_BYTE              1u
#define SMBUS_TX_RECV_BYTE              2u
#define SMBUS_TX_WRITE_BYTE             3u
#define SMBUS_TX_READ_BYTE              4u
#define SMBUS_TX_WRITE_WORD             5u
#define SMBUS_TX_READ_WORD              6u
#define SMBUS_TX_PROCESS_CALL           7u
#define SMBUS_TX_BLOCK_WRITE            8u
#define SMBUS_TX_BLOCK_READ             9u

#define SMBUS_BLOCK_MAX                 32u

/* ---- Intel ICH/PCH SMBus host register offsets ---- */

#define ICH_SMB_REG_HST_STS             0x00u
#define ICH_SMB_REG_HST_CNT             0x02u
#define ICH_SMB_REG_HST_CMD             0x03u
#define ICH_SMB_REG_XMIT_SLVA           0x04u
#define ICH_SMB_REG_HST_D0              0x05u
#define ICH_SMB_REG_HST_D1              0x06u
#define ICH_SMB_REG_HOST_BLOCK_DB       0x07u
#define ICH_SMB_REG_PEC                 0x08u
#define ICH_SMB_REG_RCV_SLVA            0x09u
#define ICH_SMB_REG_SLV_DATA            0x0Au
#define ICH_SMB_REG_AUX_STS             0x0Cu
#define ICH_SMB_REG_AUX_CTL             0x0Du

/* HST_STS bits (R/WC for bits 7:1, RO for bit 0) */
#define ICH_HST_STS_HOST_BUSY           (1u << 0)
#define ICH_HST_STS_INTR                (1u << 1)
#define ICH_HST_STS_DEV_ERR             (1u << 2)
#define ICH_HST_STS_BUS_ERR             (1u << 3)
#define ICH_HST_STS_FAILED              (1u << 4)
#define ICH_HST_STS_SMBALERT            (1u << 5)
#define ICH_HST_STS_INUSE               (1u << 6)
#define ICH_HST_STS_BYTE_DONE           (1u << 7)
#define ICH_HST_STS_ERR_MASK            (ICH_HST_STS_DEV_ERR | ICH_HST_STS_BUS_ERR | ICH_HST_STS_FAILED)
#define ICH_HST_STS_WC_MASK             0xFEu

/* HST_CNT bits */
#define ICH_HST_CNT_INTREN              (1u << 0)
#define ICH_HST_CNT_KILL                (1u << 1)
#define ICH_HST_CNT_SMB_CMD_SHIFT       2u
#define ICH_HST_CNT_SMB_CMD_MASK        (0x07u << 2)
#define ICH_HST_CNT_LAST_BYTE           (1u << 5)
#define ICH_HST_CNT_START               (1u << 6)
#define ICH_HST_CNT_PEC_EN              (1u << 7)

/* ICH HST_CNT SMB_CMD encodings */
#define ICH_SMB_CMD_QUICK               0u
#define ICH_SMB_CMD_BYTE                1u
#define ICH_SMB_CMD_BYTE_DATA           2u
#define ICH_SMB_CMD_WORD_DATA           3u
#define ICH_SMB_CMD_PROC_CALL           4u
#define ICH_SMB_CMD_BLOCK               5u
#define ICH_SMB_CMD_I2C_READ            6u
#define ICH_SMB_CMD_BLOCK_PROC          7u

/* ---- JEDEC SPD DRAM types ---- */

#define SPD_DRAM_TYPE_DDR4              0x0Cu
#define SPD_DRAM_TYPE_DDR5              0x12u
#define SPD_BASE_CRC_DATA_LEN           126u
#define SPD_DDR5_CRC_DATA_LEN           510u

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

INTERNAL void zero_bytes(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

/* ---- Module metadata & static buffer exports ---- */

WASM_EXPORT uint32_t i2c_smbus_version(void) {
    return I2C_SMBUS_MODULE_VERSION;
}

WASM_EXPORT uint8_t *i2c_smbus_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t i2c_smbus_scratch_size(void) {
    return I2C_SMBUS_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *i2c_smbus_out_ptr(void) {
    return g_out;
}

WASM_EXPORT uint32_t i2c_smbus_out_size(void) {
    return I2C_SMBUS_OUT_SIZE;
}

WASM_EXPORT void i2c_smbus_clear_buffers(void) {
    zero_bytes(g_scratch, I2C_SMBUS_SCRATCH_SIZE);
    zero_bytes(g_out, I2C_SMBUS_OUT_SIZE);
}

/* =========================================================================
 * 1. I2C 7-bit and 10-bit addressing (UM10204)
 * ========================================================================= */

WASM_EXPORT uint32_t i2c_encode_addr7(uint32_t addr7, uint32_t rw) {
    if (addr7 > 0x7Fu) {
        return 0xFFFFFFFFu;
    }
    return ((addr7 & 0x7Fu) << 1) | (rw & 1u);
}

WASM_EXPORT uint32_t i2c_decode_addr7(uint8_t sla_byte) {
    return (uint32_t)(sla_byte >> 1);
}

WASM_EXPORT uint32_t i2c_decode_rw(uint8_t sla_byte) {
    return (uint32_t)(sla_byte & 1u);
}

/*
 * Encodes a 10-bit address into two bytes packed little-endian:
 *   bits 7:0  = byte0 = 11110 XX R/W  (0xF0 | ((addr10 >> 7) & 0x06) | rw)
 *   bits 15:8 = byte1 = addr10[7:0]
 * Returns 0xFFFFFFFF if addr10 > 0x3FF.
 */
WASM_EXPORT uint32_t i2c_encode_addr10(uint32_t addr10, uint32_t rw) {
    uint32_t byte0;
    uint32_t byte1;
    if (addr10 > 0x3FFu) {
        return 0xFFFFFFFFu;
    }
    byte0 = 0xF0u | ((addr10 >> 7) & 0x06u) | (rw & 1u);
    byte1 = addr10 & 0xFFu;
    return byte0 | (byte1 << 8);
}

WASM_EXPORT int32_t i2c_encode_addr10_buf(uint32_t addr10, uint32_t rw, uint8_t *out) {
    uint32_t packed;
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    packed = i2c_encode_addr10(addr10, rw);
    if (packed == 0xFFFFFFFFu) {
        return I2C_ERR_ADDR;
    }
    out[0] = (uint8_t)(packed & 0xFFu);
    out[1] = (uint8_t)((packed >> 8) & 0xFFu);
    return 2;
}

/*
 * Decodes a 10-bit I2C address frame header (byte0, byte1).
 * Returns packed value:
 *   bits 9:0  = 10-bit address
 *   bit  16   = R/W bit
 * Returns 0xFFFFFFFF if byte0 does not carry the 11110 prefix.
 */
WASM_EXPORT uint32_t i2c_decode_addr10(uint8_t byte0, uint8_t byte1) {
    uint32_t addr10;
    uint32_t rw;
    if ((byte0 & 0xF8u) != 0xF0u) {
        return 0xFFFFFFFFu;
    }
    addr10 = (((uint32_t)byte0 & 0x06u) << 7) | (uint32_t)byte1;
    rw = (uint32_t)(byte0 & 1u);
    return addr10 | (rw << 16);
}

WASM_EXPORT uint32_t i2c_addr7_reserved_kind(uint8_t addr7) {
    uint8_t a = (uint8_t)(addr7 & 0x7Fu);
    if (a == 0x00u) {
        return I2C_ADDR_KIND_GENERAL_CALL;
    }
    if (a == 0x01u) {
        return I2C_ADDR_KIND_CBUS;
    }
    if (a == 0x02u) {
        return I2C_ADDR_KIND_DIFF_BUS;
    }
    if (a == 0x03u) {
        return I2C_ADDR_KIND_RESERVED_FUTURE;
    }
    if (a >= 0x04u && a <= 0x07u) {
        return I2C_ADDR_KIND_HS_MODE;
    }
    if (a >= 0x78u && a <= 0x7Bu) {
        return I2C_ADDR_KIND_10BIT_PREFIX;
    }
    if (a == 0x7Cu) {
        return I2C_ADDR_KIND_DEVICE_ID;
    }
    if (a >= 0x7Du) {
        return I2C_ADDR_KIND_RESERVED_FUTURE;
    }
    return I2C_ADDR_KIND_NORMAL;
}

WASM_EXPORT uint32_t i2c_addr7_is_reserved(uint8_t addr7) {
    return i2c_addr7_reserved_kind(addr7) != I2C_ADDR_KIND_NORMAL ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_general_call(uint8_t sla_byte) {
    return sla_byte == 0x00u ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_start_byte(uint8_t sla_byte) {
    return sla_byte == 0x01u ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_cbus(uint8_t addr7) {
    return (addr7 & 0x7Fu) == 0x01u ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_hs_mode(uint8_t addr7) {
    return (addr7 & 0x7Cu) == 0x04u ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_10bit_prefix(uint8_t sla_byte) {
    return (sla_byte & 0xF8u) == 0xF0u ? 1u : 0u;
}

WASM_EXPORT uint32_t i2c_is_device_id(uint8_t addr7) {
    return (addr7 & 0x7Fu) == 0x7Cu ? 1u : 0u;
}

WASM_EXPORT uint32_t smbus_addr_is_special(uint8_t addr7) {
    uint8_t a = (uint8_t)(addr7 & 0x7Fu);
    if (a == SMBUS_ADDR_HOST || a == SMBUS_ADDR_ALERT_RESPONSE ||
        a == SMBUS_ADDR_DEV_DEFAULT_ARP) {
        return 1u;
    }
    return 0u;
}

/* =========================================================================
 * 2. SMBus PEC CRC-8 (poly 0x07, init 0x00, MSB-first)
 * ========================================================================= */

WASM_EXPORT uint32_t smbus_pec_update(uint8_t crc, uint8_t data) {
    uint32_t c = (uint32_t)(crc ^ data);
    uint32_t bit;
    for (bit = 0u; bit < 8u; bit++) {
        if ((c & 0x80u) != 0u) {
            c = ((c << 1) ^ 0x07u) & 0xFFu;
        } else {
            c = (c << 1) & 0xFFu;
        }
    }
    return c;
}

WASM_EXPORT uint32_t smbus_pec_crc8(const uint8_t *buf, uint32_t len) {
    uint32_t crc = 0u;
    uint32_t i;
    if (buf == NULL) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        crc = smbus_pec_update((uint8_t)crc, buf[i]);
    }
    return crc;
}

/*
 * Verifies a buffer that ends with a PEC byte.
 * Returns 1 if valid, 0 if invalid or len < 1 or buf == NULL.
 */
WASM_EXPORT uint32_t smbus_pec_verify(const uint8_t *buf, uint32_t len_with_pec) {
    uint32_t calc;
    if (buf == NULL || len_with_pec == 0u) {
        return 0u;
    }
    calc = smbus_pec_crc8(buf, len_with_pec - 1u);
    return (calc == (uint32_t)buf[len_with_pec - 1u]) ? 1u : 0u;
}

WASM_EXPORT int32_t smbus_pec_append(uint8_t *buf, uint32_t data_len, uint32_t cap) {
    if (buf == NULL) {
        return I2C_ERR_NULL;
    }
    if (data_len + 1u > cap || data_len >= 0xFFFFFFFEu) {
        return I2C_ERR_SIZE;
    }
    buf[data_len] = (uint8_t)smbus_pec_crc8(buf, data_len);
    return (int32_t)(data_len + 1u);
}

/* =========================================================================
 * 3. SMBus transaction frame builders & validators
 * ========================================================================= */

INTERNAL int32_t finish_frame(uint8_t *out, uint32_t len, uint32_t cap, uint32_t use_pec) {
    if (use_pec != 0u) {
        if (len + 1u > cap) {
            return I2C_ERR_SIZE;
        }
        out[len] = (uint8_t)smbus_pec_crc8(out, len);
        len++;
    }
    return (int32_t)len;
}

WASM_EXPORT int32_t smbus_build_quick(uint8_t addr7, uint32_t rw, uint32_t use_pec,
                                      uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 1u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, rw);
    return finish_frame(out, 1u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_send_byte(uint8_t addr7, uint8_t data, uint32_t use_pec,
                                          uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 2u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = data;
    return finish_frame(out, 2u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_recv_byte(uint8_t addr7, uint8_t data, uint32_t use_pec,
                                          uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 2u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 1u);
    out[1] = data;
    return finish_frame(out, 2u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_write_byte(uint8_t addr7, uint8_t cmd, uint8_t data,
                                           uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 3u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = data;
    return finish_frame(out, 3u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_read_byte(uint8_t addr7, uint8_t cmd, uint8_t data,
                                          uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 4u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)i2c_encode_addr7(addr7, 1u);
    out[3] = data;
    return finish_frame(out, 4u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_write_word(uint8_t addr7, uint8_t cmd, uint32_t word,
                                           uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 4u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)(word & 0xFFu);
    out[3] = (uint8_t)((word >> 8) & 0xFFu);
    return finish_frame(out, 4u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_read_word(uint8_t addr7, uint8_t cmd, uint32_t word,
                                          uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 5u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)i2c_encode_addr7(addr7, 1u);
    out[3] = (uint8_t)(word & 0xFFu);
    out[4] = (uint8_t)((word >> 8) & 0xFFu);
    return finish_frame(out, 5u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_process_call(uint8_t addr7, uint8_t cmd,
                                             uint32_t write_word, uint32_t read_word,
                                             uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (cap < 7u) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)(write_word & 0xFFu);
    out[3] = (uint8_t)((write_word >> 8) & 0xFFu);
    out[4] = (uint8_t)i2c_encode_addr7(addr7, 1u);
    out[5] = (uint8_t)(read_word & 0xFFu);
    out[6] = (uint8_t)((read_word >> 8) & 0xFFu);
    return finish_frame(out, 7u, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_block_write(uint8_t addr7, uint8_t cmd,
                                            const uint8_t *data, uint32_t count,
                                            uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL || (count > 0u && data == NULL)) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (count > SMBUS_BLOCK_MAX) {
        return I2C_ERR_COUNT;
    }
    if (cap < 3u + count) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)count;
    if (count > 0u) {
        copy_bytes(out + 3u, data, count);
    }
    return finish_frame(out, 3u + count, cap, use_pec);
}

WASM_EXPORT int32_t smbus_build_block_read(uint8_t addr7, uint8_t cmd,
                                           const uint8_t *data, uint32_t count,
                                           uint32_t use_pec, uint8_t *out, uint32_t cap) {
    if (out == NULL || (count > 0u && data == NULL)) {
        return I2C_ERR_NULL;
    }
    if (addr7 > 0x7Fu) {
        return I2C_ERR_ADDR;
    }
    if (count > SMBUS_BLOCK_MAX) {
        return I2C_ERR_COUNT;
    }
    if (cap < 4u + count) {
        return I2C_ERR_SIZE;
    }
    out[0] = (uint8_t)i2c_encode_addr7(addr7, 0u);
    out[1] = cmd;
    out[2] = (uint8_t)i2c_encode_addr7(addr7, 1u);
    out[3] = (uint8_t)count;
    if (count > 0u) {
        copy_bytes(out + 4u, data, count);
    }
    return finish_frame(out, 4u + count, cap, use_pec);
}

WASM_EXPORT int32_t smbus_validate_frame(uint32_t tx_type, const uint8_t *frame,
                                         uint32_t len, uint32_t has_pec) {
    uint32_t body_len;
    uint32_t count;

    if (frame == NULL) {
        return I2C_ERR_NULL;
    }
    if (has_pec != 0u) {
        if (len < 2u) {
            return I2C_ERR_SIZE;
        }
        if (smbus_pec_verify(frame, len) == 0u) {
            return I2C_ERR_PEC;
        }
        body_len = len - 1u;
    } else {
        body_len = len;
    }

    switch (tx_type) {
    case SMBUS_TX_QUICK:
        return (body_len == 1u) ? I2C_OK : I2C_ERR_SIZE;

    case SMBUS_TX_SEND_BYTE:
        if (body_len != 2u) {
            return I2C_ERR_SIZE;
        }
        return (frame[0] & 1u) == 0u ? I2C_OK : I2C_ERR_FORMAT;

    case SMBUS_TX_RECV_BYTE:
        if (body_len != 2u) {
            return I2C_ERR_SIZE;
        }
        return (frame[0] & 1u) == 1u ? I2C_OK : I2C_ERR_FORMAT;

    case SMBUS_TX_WRITE_BYTE:
        if (body_len != 3u) {
            return I2C_ERR_SIZE;
        }
        return (frame[0] & 1u) == 0u ? I2C_OK : I2C_ERR_FORMAT;

    case SMBUS_TX_READ_BYTE:
        if (body_len != 4u) {
            return I2C_ERR_SIZE;
        }
        if ((frame[0] & 1u) != 0u || (frame[2] & 1u) != 1u ||
            (frame[0] >> 1) != (frame[2] >> 1)) {
            return I2C_ERR_FORMAT;
        }
        return I2C_OK;

    case SMBUS_TX_WRITE_WORD:
        if (body_len != 4u) {
            return I2C_ERR_SIZE;
        }
        return (frame[0] & 1u) == 0u ? I2C_OK : I2C_ERR_FORMAT;

    case SMBUS_TX_READ_WORD:
        if (body_len != 5u) {
            return I2C_ERR_SIZE;
        }
        if ((frame[0] & 1u) != 0u || (frame[2] & 1u) != 1u ||
            (frame[0] >> 1) != (frame[2] >> 1)) {
            return I2C_ERR_FORMAT;
        }
        return I2C_OK;

    case SMBUS_TX_PROCESS_CALL:
        if (body_len != 7u) {
            return I2C_ERR_SIZE;
        }
        if ((frame[0] & 1u) != 0u || (frame[4] & 1u) != 1u ||
            (frame[0] >> 1) != (frame[4] >> 1)) {
            return I2C_ERR_FORMAT;
        }
        return I2C_OK;

    case SMBUS_TX_BLOCK_WRITE:
        if (body_len < 3u) {
            return I2C_ERR_SIZE;
        }
        if ((frame[0] & 1u) != 0u) {
            return I2C_ERR_FORMAT;
        }
        count = (uint32_t)frame[2];
        if (count > SMBUS_BLOCK_MAX) {
            return I2C_ERR_COUNT;
        }
        return (body_len == 3u + count) ? I2C_OK : I2C_ERR_SIZE;

    case SMBUS_TX_BLOCK_READ:
        if (body_len < 4u) {
            return I2C_ERR_SIZE;
        }
        if ((frame[0] & 1u) != 0u || (frame[2] & 1u) != 1u ||
            (frame[0] >> 1) != (frame[2] >> 1)) {
            return I2C_ERR_FORMAT;
        }
        count = (uint32_t)frame[3];
        if (count > SMBUS_BLOCK_MAX) {
            return I2C_ERR_COUNT;
        }
        return (body_len == 4u + count) ? I2C_OK : I2C_ERR_SIZE;

    default:
        return I2C_ERR_PARAM;
    }
}

/* =========================================================================
 * 4. Intel ICH/PCH SMBus host controller register helpers
 * ========================================================================= */

WASM_EXPORT uint32_t ich_smb_sts_is_busy(uint8_t sts) {
    return (sts & ICH_HST_STS_HOST_BUSY) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_is_intr(uint8_t sts) {
    return (sts & ICH_HST_STS_INTR) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_is_dev_err(uint8_t sts) {
    return (sts & ICH_HST_STS_DEV_ERR) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_is_bus_err(uint8_t sts) {
    return (sts & ICH_HST_STS_BUS_ERR) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_is_failed(uint8_t sts) {
    return (sts & ICH_HST_STS_FAILED) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_is_smbalert(uint8_t sts) {
    return (sts & ICH_HST_STS_SMBALERT) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_has_error(uint8_t sts) {
    return (sts & ICH_HST_STS_ERR_MASK) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_sts_apply_w1c(uint8_t current_sts, uint8_t write_val) {
    uint32_t clear = (uint32_t)(write_val & ICH_HST_STS_WC_MASK);
    return (uint32_t)current_sts & (~clear) & 0xFFu;
}

WASM_EXPORT uint32_t ich_smb_cnt_encode(uint32_t smb_cmd, uint32_t start,
                                        uint32_t pec_en, uint32_t kill,
                                        uint32_t intren, uint32_t last_byte) {
    uint32_t val = 0u;
    if (intren != 0u) {
        val |= ICH_HST_CNT_INTREN;
    }
    if (kill != 0u) {
        val |= ICH_HST_CNT_KILL;
    }
    val |= ((smb_cmd & 0x07u) << ICH_HST_CNT_SMB_CMD_SHIFT);
    if (last_byte != 0u) {
        val |= ICH_HST_CNT_LAST_BYTE;
    }
    if (start != 0u) {
        val |= ICH_HST_CNT_START;
    }
    if (pec_en != 0u) {
        val |= ICH_HST_CNT_PEC_EN;
    }
    return val;
}

WASM_EXPORT uint32_t ich_smb_cnt_get_cmd(uint8_t cnt) {
    return ((uint32_t)cnt & ICH_HST_CNT_SMB_CMD_MASK) >> ICH_HST_CNT_SMB_CMD_SHIFT;
}

WASM_EXPORT uint32_t ich_smb_cnt_is_start(uint8_t cnt) {
    return (cnt & ICH_HST_CNT_START) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_cnt_is_pec_en(uint8_t cnt) {
    return (cnt & ICH_HST_CNT_PEC_EN) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_cnt_is_kill(uint8_t cnt) {
    return (cnt & ICH_HST_CNT_KILL) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t ich_smb_xmit_slva_encode(uint32_t addr7, uint32_t is_read) {
    return i2c_encode_addr7(addr7, is_read);
}

WASM_EXPORT uint32_t ich_smb_xmit_slva_addr(uint8_t reg) {
    return (uint32_t)(reg >> 1);
}

WASM_EXPORT uint32_t ich_smb_xmit_slva_is_read(uint8_t reg) {
    return (uint32_t)(reg & 1u);
}

WASM_EXPORT uint32_t ich_smb_hst_cmd_pack(uint8_t cmd) {
    return (uint32_t)cmd;
}

WASM_EXPORT uint32_t ich_smb_reg_offset(uint32_t reg_id) {
    switch (reg_id) {
    case 0u: return ICH_SMB_REG_HST_STS;
    case 1u: return ICH_SMB_REG_HST_CNT;
    case 2u: return ICH_SMB_REG_HST_CMD;
    case 3u: return ICH_SMB_REG_XMIT_SLVA;
    case 4u: return ICH_SMB_REG_HST_D0;
    case 5u: return ICH_SMB_REG_HST_D1;
    case 6u: return ICH_SMB_REG_HOST_BLOCK_DB;
    case 7u: return ICH_SMB_REG_PEC;
    case 8u: return ICH_SMB_REG_RCV_SLVA;
    case 9u: return ICH_SMB_REG_SLV_DATA;
    case 10u: return ICH_SMB_REG_AUX_STS;
    case 11u: return ICH_SMB_REG_AUX_CTL;
    default: return 0xFFFFFFFFu;
    }
}

/* =========================================================================
 * 5. DDR4 / DDR5 SPD CRC-16/XMODEM checksum & basic geometry decoder
 * ========================================================================= */

WASM_EXPORT uint32_t spd_crc16_xmodem(const uint8_t *buf, uint32_t len) {
    uint32_t crc = 0u;
    uint32_t i;
    uint32_t bit;
    if (buf == NULL) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        crc ^= ((uint32_t)buf[i] << 8);
        for (bit = 0u; bit < 8u; bit++) {
            if ((crc & 0x8000u) != 0u) {
                crc = ((crc << 1) ^ 0x1021u) & 0xFFFFu;
            } else {
                crc = (crc << 1) & 0xFFFFu;
            }
        }
    }
    return crc;
}

/*
 * Verifies the 126-byte SPD base CRC-16/XMODEM against little-endian bytes
 * 126..127 (DDR4 JESD21-C base block).
 * Returns 1 if valid, 0 if mismatch or len < 128 or spd == NULL.
 */
WASM_EXPORT uint32_t spd_crc16_verify_base126(const uint8_t *spd, uint32_t len) {
    uint32_t calc;
    uint32_t stored;
    if (spd == NULL || len < 128u) {
        return 0u;
    }
    calc = spd_crc16_xmodem(spd, SPD_BASE_CRC_DATA_LEN);
    stored = (uint32_t)spd[126] | ((uint32_t)spd[127] << 8);
    return (calc == stored) ? 1u : 0u;
}

WASM_EXPORT int32_t spd_crc16_write_base126(uint8_t *spd, uint32_t len) {
    uint32_t crc;
    if (spd == NULL) {
        return I2C_ERR_NULL;
    }
    if (len < 128u) {
        return I2C_ERR_SIZE;
    }
    crc = spd_crc16_xmodem(spd, SPD_BASE_CRC_DATA_LEN);
    spd[126] = (uint8_t)(crc & 0xFFu);
    spd[127] = (uint8_t)((crc >> 8) & 0xFFu);
    return (int32_t)crc;
}

/*
 * Verifies the 510-byte DDR5 SPD CRC-16/XMODEM against little-endian bytes
 * 510..511 (JESD400-5).
 */
WASM_EXPORT uint32_t spd_crc16_verify_ddr5_510(const uint8_t *spd, uint32_t len) {
    uint32_t calc;
    uint32_t stored;
    if (spd == NULL || len < 512u) {
        return 0u;
    }
    calc = spd_crc16_xmodem(spd, SPD_DDR5_CRC_DATA_LEN);
    stored = (uint32_t)spd[510] | ((uint32_t)spd[511] << 8);
    return (calc == stored) ? 1u : 0u;
}

WASM_EXPORT uint32_t spd_get_dram_type(const uint8_t *spd, uint32_t len) {
    if (spd == NULL || len < 3u) {
        return 0u;
    }
    return (uint32_t)spd[2];
}

WASM_EXPORT uint32_t spd_get_module_type(const uint8_t *spd, uint32_t len) {
    if (spd == NULL || len < 4u) {
        return 0u;
    }
    return (uint32_t)(spd[3] & 0x0Fu);
}

INTERNAL uint32_t ddr4_die_density_mbit(uint8_t code) {
    switch (code & 0x0Fu) {
    case 0u: return 256u;
    case 1u: return 512u;
    case 2u: return 1024u;
    case 3u: return 2048u;
    case 4u: return 4096u;
    case 5u: return 8192u;
    case 6u: return 16384u;
    case 7u: return 32768u;
    case 8u: return 12288u;
    case 9u: return 24576u;
    default: return 0u;
    }
}

INTERNAL uint32_t ddr5_die_density_mbit(uint8_t code) {
    switch (code & 0x1Fu) {
    case 1u: return 4096u;
    case 2u: return 8192u;
    case 3u: return 12288u;
    case 4u: return 16384u;
    case 5u: return 24576u;
    case 6u: return 32768u;
    case 7u: return 49152u;
    case 8u: return 65536u;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t spd_decode_die_density_mbit(const uint8_t *spd, uint32_t len) {
    uint32_t dtype;
    if (spd == NULL || len < 5u) {
        return 0u;
    }
    dtype = (uint32_t)spd[2];
    if (dtype == SPD_DRAM_TYPE_DDR4) {
        return ddr4_die_density_mbit(spd[4]);
    }
    if (dtype == SPD_DRAM_TYPE_DDR5) {
        return ddr5_die_density_mbit(spd[4]);
    }
    return 0u;
}

/*
 * Decodes basic SPD header geometry into out_info[0..11]:
 *   [0]  dram_type (0x0C = DDR4, 0x12 = DDR5)
 *   [1]  module_type (low nibble of byte 3)
 *   [2]  die_density_mbit
 *   [3]  bank_groups
 *   [4]  banks_per_bg
 *   [5]  row_bits
 *   [6]  col_bits
 *   [7]  device_width_bits
 *   [8]  ranks_per_channel
 *   [9]  primary_bus_width_bits
 *   [10] crc_valid (1 if CRC matches, 0 otherwise)
 *   [11] total_capacity_mib (32-bit safe)
 *
 * Returns I2C_OK on success or negative error code.
 */
WASM_EXPORT int32_t spd_decode_geometry(const uint8_t *spd, uint32_t len, uint32_t *out_info) {
    uint32_t i;
    uint32_t dtype;
    uint32_t die_mbit = 0u;
    uint32_t bank_groups = 0u;
    uint32_t banks_per_bg = 0u;
    uint32_t row_bits = 0u;
    uint32_t col_bits = 0u;
    uint32_t dev_width = 0u;
    uint32_t ranks = 0u;
    uint32_t bus_width = 0u;
    uint32_t channels = 1u;
    uint32_t crc_ok = 0u;
    uint32_t cap_mib = 0u;

    if (spd == NULL || out_info == NULL) {
        return I2C_ERR_NULL;
    }
    if (len < 16u) {
        return I2C_ERR_SIZE;
    }
    for (i = 0u; i < 12u; i++) {
        out_info[i] = 0u;
    }

    dtype = (uint32_t)spd[2];
    out_info[0] = dtype;
    out_info[1] = (uint32_t)(spd[3] & 0x0Fu);

    if (dtype == SPD_DRAM_TYPE_DDR4) {
        die_mbit = ddr4_die_density_mbit(spd[4]);
        banks_per_bg = 4u << ((spd[4] >> 4) & 0x03u);
        bank_groups = 1u << ((spd[4] >> 6) & 0x03u);
        col_bits = 9u + ((uint32_t)spd[5] & 0x07u);
        row_bits = 12u + (((uint32_t)spd[5] >> 3) & 0x07u);
        dev_width = 4u << ((uint32_t)spd[12] & 0x07u);
        ranks = (((uint32_t)spd[12] >> 3) & 0x07u) + 1u;
        bus_width = 8u << ((uint32_t)spd[13] & 0x07u);
        crc_ok = spd_crc16_verify_base126(spd, len);
    } else if (dtype == SPD_DRAM_TYPE_DDR5) {
        die_mbit = ddr5_die_density_mbit(spd[4]);
        row_bits = 16u + ((uint32_t)spd[5] & 0x1Fu);
        col_bits = 10u + (((uint32_t)spd[5] >> 5) & 0x07u);
        dev_width = 4u << (((uint32_t)spd[6] >> 5) & 0x07u);
        banks_per_bg = 1u << ((uint32_t)spd[7] & 0x07u);
        bank_groups = 1u << (((uint32_t)spd[7] >> 5) & 0x07u);
        if (len >= 236u) {
            ranks = (((uint32_t)spd[234] >> 3) & 0x07u) + 1u;
            bus_width = 8u << ((uint32_t)spd[235] & 0x07u);
            channels = 1u << (((uint32_t)spd[235] >> 3) & 0x03u);
        }
        if (len >= 512u) {
            crc_ok = spd_crc16_verify_ddr5_510(spd, len);
        } else {
            crc_ok = spd_crc16_verify_base126(spd, len);
        }
    } else {
        return I2C_ERR_FORMAT;
    }

    if (dev_width > 0u && bus_width >= dev_width && die_mbit >= 8u) {
        uint32_t per_dev_mib = die_mbit >> 3;
        uint32_t devices_per_rank = bus_width / dev_width;
        cap_mib = per_dev_mib * devices_per_rank * ranks * channels;
    }

    out_info[2] = die_mbit;
    out_info[3] = bank_groups;
    out_info[4] = banks_per_bg;
    out_info[5] = row_bits;
    out_info[6] = col_bits;
    out_info[7] = dev_width;
    out_info[8] = ranks;
    out_info[9] = bus_width;
    out_info[10] = crc_ok;
    out_info[11] = cap_mib;
    return I2C_OK;
}
