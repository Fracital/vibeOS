/*
 * SPI NOR Flash JEDEC command framing, Status Register 1/2/3 bitfields,
 * RDID (0x9F) decoder, and SFDP (JESD216) Header / Parameter Header /
 * Basic Flash Parameter Table (BFPT) DWORD 1/2/8/9 codec.
 *
 * Specifications:
 *   - JEDEC JESD216 / JESD216A / JESD216B (Serial Flash Discoverable Parameters):
 *       Section 6.1: SFDP Header (8 bytes: "SFDP", minor, major, NPH, protocol)
 *       Section 6.2: Parameter Header (8 bytes: ID LSB, minor, major, len DWORDs,
 *                    24-bit PTP, ID MSB)
 *       Section 6.4: Basic Flash Parameter Table (BFPT) DWORDs 1, 2, 8, 9
 *   - JEDEC JEP106 (Standard Manufacturer's Identification Code, 0x7F bank byte)
 *   - Standard SPI NOR Flash opcode set (READ, FAST_READ, PP, SE, BE64, WREN,
 *     WRDI, RDSR, WRSR, RDID, RDSFDP, EN4B, EX4B, 3-byte and 4-byte addressing)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No 64-bit multiply/shift patterns that emit __multi3.
 *   - Use uint8_t / uint32_t / int32_t for exported ABI parameters (no signext i8).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module ABI & static scratch buffer ---- */

#define SPI_ABI_VERSION           0x00010000u
#define SPI_SCRATCH_SIZE          4096u

static uint8_t g_spi_scratch[SPI_SCRATCH_SIZE];

/* ---- Return / error codes ---- */

#define SPI_OK                     0
#define SPI_ERR_INVALID           -1
#define SPI_ERR_BUFFER_SMALL      -2
#define SPI_ERR_BAD_SIG           -3
#define SPI_ERR_BAD_ADDR_MODE     -4
#define SPI_ERR_NOT_FOUND         -5
#define SPI_ERR_OVERFLOW          -6
#define SPI_ERR_BAD_ARG           -7

/* ---- Standard SPI NOR Flash opcodes ---- */

#define SPI_CMD_WRSR              0x01u
#define SPI_CMD_PP                0x02u
#define SPI_CMD_READ              0x03u
#define SPI_CMD_WRDI              0x04u
#define SPI_CMD_RDSR              0x05u
#define SPI_CMD_WREN              0x06u
#define SPI_CMD_FAST_READ         0x0Bu
#define SPI_CMD_FAST_READ_4B      0x0Cu
#define SPI_CMD_WRSR3             0x11u
#define SPI_CMD_PP_4B             0x12u
#define SPI_CMD_READ_4B           0x13u
#define SPI_CMD_RDSR3             0x15u
#define SPI_CMD_SE                0x20u
#define SPI_CMD_SE_4B             0x21u
#define SPI_CMD_WRSR2             0x31u
#define SPI_CMD_RDSR2             0x35u
#define SPI_CMD_BE32              0x52u
#define SPI_CMD_RDSFDP            0x5Au
#define SPI_CMD_RSTEN             0x66u
#define SPI_CMD_RST               0x99u
#define SPI_CMD_RDID              0x9Fu
#define SPI_CMD_RES               0xABu
#define SPI_CMD_EN4B              0xB7u
#define SPI_CMD_DP                0xB9u
#define SPI_CMD_CE                0xC7u
#define SPI_CMD_BE64              0xD8u
#define SPI_CMD_BE64_4B           0xDCu
#define SPI_CMD_EX4B              0xE9u

/* ---- Address mode constants ---- */

#define SPI_ADDR_BYTES_NONE       0u
#define SPI_ADDR_BYTES_3          3u
#define SPI_ADDR_BYTES_4          4u

/* ---- Status Register 1 (SR1) bit masks ---- */

#define SPI_SR1_WIP               0x01u  /* Write In Progress / BUSY */
#define SPI_SR1_BUSY              0x01u
#define SPI_SR1_WEL               0x02u  /* Write Enable Latch */
#define SPI_SR1_BP0               0x04u  /* Block Protect bit 0 */
#define SPI_SR1_BP1               0x08u  /* Block Protect bit 1 */
#define SPI_SR1_BP2               0x10u  /* Block Protect bit 2 */
#define SPI_SR1_BP_MASK           0x1Cu  /* Bits 4:2 */
#define SPI_SR1_BP_SHIFT          2u
#define SPI_SR1_TB                0x20u  /* Top/Bottom protect */
#define SPI_SR1_SEC               0x40u  /* Sector/Block protect */
#define SPI_SR1_SRP0              0x80u  /* Status Register Protect 0 */

/* ---- Status Register 2 (SR2) bit masks ---- */

#define SPI_SR2_SRP1              0x01u  /* Status Register Protect 1 */
#define SPI_SR2_QE                0x02u  /* Quad Enable */
#define SPI_SR2_LB_MASK           0x38u  /* Security Register Lock bits 5:3 */
#define SPI_SR2_LB_SHIFT          3u
#define SPI_SR2_CMP               0x40u  /* Complement Protect */
#define SPI_SR2_SUS               0x80u  /* Erase/Program Suspend */

/* ---- Status Register 3 (SR3) bit masks ---- */

#define SPI_SR3_BUSY              0x01u
#define SPI_SR3_WPS               0x04u  /* Write Protect Selection */
#define SPI_SR3_DRV_MASK          0x60u  /* Output Driver Strength bits 6:5 */
#define SPI_SR3_DRV_SHIFT         5u
#define SPI_SR3_HOLD_RST          0x80u  /* /HOLD or /RESET function */

/* ---- JEDEC JEP106 continuation code ---- */

#define SPI_JEDEC_CONT_BYTE       0x7Fu

/* ---- SFDP (JESD216) constants ---- */

#define SPI_SFDP_SIG_0            0x53u  /* 'S' */
#define SPI_SFDP_SIG_1            0x46u  /* 'F' */
#define SPI_SFDP_SIG_2            0x44u  /* 'D' */
#define SPI_SFDP_SIG_3            0x50u  /* 'P' */
#define SPI_SFDP_SIG_LE           0x50444653u
#define SPI_SFDP_HDR_SIZE         8u
#define SPI_SFDP_PARAM_HDR_SIZE   8u
#define SPI_SFDP_ACCESS_DEFAULT   0xFFu
#define SPI_SFDP_ID_MSB_JEDEC     0xFFu
#define SPI_SFDP_ID_LSB_BFPT      0x00u

/* ---- BFPT DWORD 1 field masks and shifts ---- */

#define SPI_BFPT_DW1_ERASE_SZ_MASK   0x00000003u
#define SPI_BFPT_DW1_ERASE_SZ_4K     0x00000001u
#define SPI_BFPT_DW1_WRITE_GRAN      (1u << 2)
#define SPI_BFPT_DW1_VOL_SR_BP       (1u << 3)
#define SPI_BFPT_DW1_WE_SEL_06       (1u << 4)
#define SPI_BFPT_DW1_4K_OP_SHIFT     8u
#define SPI_BFPT_DW1_4K_OP_MASK      0x0000FF00u
#define SPI_BFPT_DW1_FAST_112        (1u << 16)
#define SPI_BFPT_DW1_ADDR_SHIFT      17u
#define SPI_BFPT_DW1_ADDR_MASK       0x00060000u
#define SPI_BFPT_DW1_DTR             (1u << 19)
#define SPI_BFPT_DW1_FAST_122        (1u << 20)
#define SPI_BFPT_DW1_FAST_144        (1u << 21)
#define SPI_BFPT_DW1_FAST_114        (1u << 22)

#define SPI_BFPT_ADDR_3B_ONLY        0u
#define SPI_BFPT_ADDR_3B_OR_4B       1u
#define SPI_BFPT_ADDR_4B_ONLY        2u
#define SPI_BFPT_ADDR_RESERVED       3u

#define SPI_BFPT_DW1_BYTE_OFF        0u
#define SPI_BFPT_DW2_BYTE_OFF        4u
#define SPI_BFPT_DW8_BYTE_OFF        28u
#define SPI_BFPT_DW9_BYTE_OFF        32u
#define SPI_BFPT_MIN_BYTES           36u

/* ---- Spec structures ---- */

typedef struct {
    uint8_t opcode;
    uint8_t addr_bytes;
    uint8_t dummy_bytes;
    uint8_t reserved;
    uint32_t addr;
} spi_cmd_frame_t;

typedef struct {
    uint8_t wip;
    uint8_t wel;
    uint8_t bp;
    uint8_t tb;
    uint8_t sec;
    uint8_t srp0;
    uint8_t srp1;
    uint8_t qe;
    uint8_t cmp;
    uint8_t sus;
    uint8_t wps;
    uint8_t drv;
    uint8_t hold_rst;
    uint8_t pad[3];
} spi_status_regs_t;

typedef struct {
    uint8_t bank_cont_count;
    uint8_t mfr_id;
    uint8_t mem_type;
    uint8_t capacity_exp;
    uint32_t size_bytes;
    uint32_t size_kib;
} spi_rdid_info_t;

typedef struct {
    uint32_t signature;
    uint8_t minor_rev;
    uint8_t major_rev;
    uint8_t nph;
    uint8_t access_protocol;
} spi_sfdp_hdr_t;

typedef struct {
    uint8_t id_lsb;
    uint8_t minor_rev;
    uint8_t major_rev;
    uint8_t length_dwords;
    uint32_t ptp;
    uint8_t id_msb;
    uint8_t pad[3];
} spi_sfdp_param_hdr_t;

typedef struct {
    uint8_t erase_4k_support;
    uint8_t write_granularity_64;
    uint8_t vol_sr_bp;
    uint8_t we_select_06;
    uint8_t erase_4k_opcode;
    uint8_t addr_mode;
    uint8_t dtr_support;
    uint8_t fast_read_112;
    uint8_t fast_read_122;
    uint8_t fast_read_114;
    uint8_t fast_read_144;
    uint8_t pad;
} spi_bfpt_dw1_info_t;

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

INTERNAL uint32_t spi_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void spi_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint32_t spi_read_le24(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16);
}

INTERNAL void spi_write_le24(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
}

INTERNAL void spi_zero_bytes(uint8_t *dst, uint32_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0u;
    }
}

INTERNAL uint32_t spi_log2_pow2(uint32_t v) {
    uint32_t exp = 0u;
    if (v == 0u || (v & (v - 1u)) != 0u) {
        return 0xFFFFFFFFu;
    }
    while ((v >> 1) != 0u) {
        v >>= 1;
        exp++;
    }
    return exp;
}

INTERNAL int32_t spi_write_addr_be(uint8_t *out, uint32_t out_cap, uint32_t offset,
                                   uint32_t addr, uint8_t addr_bytes) {
    if (addr_bytes == SPI_ADDR_BYTES_NONE) {
        return (int32_t)offset;
    }
    if (addr_bytes == SPI_ADDR_BYTES_3) {
        if (offset + 3u > out_cap) {
            return SPI_ERR_BUFFER_SMALL;
        }
        out[offset + 0u] = (uint8_t)((addr >> 16) & 0xFFu);
        out[offset + 1u] = (uint8_t)((addr >> 8) & 0xFFu);
        out[offset + 2u] = (uint8_t)(addr & 0xFFu);
        return (int32_t)(offset + 3u);
    }
    if (addr_bytes == SPI_ADDR_BYTES_4) {
        if (offset + 4u > out_cap) {
            return SPI_ERR_BUFFER_SMALL;
        }
        out[offset + 0u] = (uint8_t)((addr >> 24) & 0xFFu);
        out[offset + 1u] = (uint8_t)((addr >> 16) & 0xFFu);
        out[offset + 2u] = (uint8_t)((addr >> 8) & 0xFFu);
        out[offset + 3u] = (uint8_t)(addr & 0xFFu);
        return (int32_t)(offset + 4u);
    }
    return SPI_ERR_BAD_ADDR_MODE;
}

/* ---- Module info & scratch access ---- */

WASM_EXPORT uint32_t spi_abi_version(void) {
    return SPI_ABI_VERSION;
}

WASM_EXPORT uint8_t *spi_get_scratch_ptr(void) {
    return g_spi_scratch;
}

WASM_EXPORT uint32_t spi_get_scratch_size(void) {
    return SPI_SCRATCH_SIZE;
}

/* ---- Standard SPI NOR command frame builders ---- */

WASM_EXPORT int32_t spi_build_cmd_no_addr(uint8_t opcode, uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < 1u) {
        return SPI_ERR_BUFFER_SMALL;
    }
    out[0] = opcode;
    return 1;
}

WASM_EXPORT int32_t spi_build_cmd_addr(uint8_t opcode, uint32_t addr, uint8_t addr_bytes,
                                       uint8_t dummy_bytes, uint8_t *out, uint32_t out_cap) {
    int32_t pos;
    uint32_t i;
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (addr_bytes != SPI_ADDR_BYTES_NONE &&
        addr_bytes != SPI_ADDR_BYTES_3 &&
        addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    if (out_cap < 1u) {
        return SPI_ERR_BUFFER_SMALL;
    }
    out[0] = opcode;
    pos = spi_write_addr_be(out, out_cap, 1u, addr, addr_bytes);
    if (pos < 0) {
        return pos;
    }
    if ((uint32_t)pos + (uint32_t)dummy_bytes > out_cap) {
        return SPI_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < (uint32_t)dummy_bytes; i++) {
        out[(uint32_t)pos + i] = 0x00u;
    }
    return pos + (int32_t)dummy_bytes;
}

WASM_EXPORT int32_t spi_build_read(uint32_t addr, uint8_t addr_bytes,
                                   uint8_t *out, uint32_t out_cap) {
    uint8_t op;
    if (addr_bytes == SPI_ADDR_BYTES_3) {
        op = SPI_CMD_READ;
    } else if (addr_bytes == SPI_ADDR_BYTES_4) {
        op = SPI_CMD_READ;
    } else {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(op, addr, addr_bytes, 0u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_read_ext(uint32_t addr, uint8_t addr_bytes, uint8_t use_4b_op,
                                       uint8_t *out, uint32_t out_cap) {
    uint8_t op;
    if (addr_bytes == SPI_ADDR_BYTES_3) {
        op = SPI_CMD_READ;
    } else if (addr_bytes == SPI_ADDR_BYTES_4) {
        op = (use_4b_op != 0u) ? SPI_CMD_READ_4B : SPI_CMD_READ;
    } else {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(op, addr, addr_bytes, 0u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_fast_read(uint32_t addr, uint8_t addr_bytes,
                                        uint8_t *out, uint32_t out_cap) {
    if (addr_bytes != SPI_ADDR_BYTES_3 && addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(SPI_CMD_FAST_READ, addr, addr_bytes, 1u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_pp(uint32_t addr, uint8_t addr_bytes,
                                 uint8_t *out, uint32_t out_cap) {
    if (addr_bytes != SPI_ADDR_BYTES_3 && addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(SPI_CMD_PP, addr, addr_bytes, 0u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_se(uint32_t addr, uint8_t addr_bytes,
                                 uint8_t *out, uint32_t out_cap) {
    if (addr_bytes != SPI_ADDR_BYTES_3 && addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(SPI_CMD_SE, addr, addr_bytes, 0u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_be64(uint32_t addr, uint8_t addr_bytes,
                                   uint8_t *out, uint32_t out_cap) {
    if (addr_bytes != SPI_ADDR_BYTES_3 && addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    return spi_build_cmd_addr(SPI_CMD_BE64, addr, addr_bytes, 0u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_rdsfdp(uint32_t addr, uint8_t *out, uint32_t out_cap) {
    /* JESD216 specifies RDSFDP (0x5A) always uses a 24-bit (3-byte) address + 1 dummy byte. */
    return spi_build_cmd_addr(SPI_CMD_RDSFDP, addr & 0x00FFFFFFu,
                              SPI_ADDR_BYTES_3, 1u, out, out_cap);
}

WASM_EXPORT int32_t spi_build_wren(uint8_t *out, uint32_t out_cap) {
    return spi_build_cmd_no_addr(SPI_CMD_WREN, out, out_cap);
}

WASM_EXPORT int32_t spi_build_wrdi(uint8_t *out, uint32_t out_cap) {
    return spi_build_cmd_no_addr(SPI_CMD_WRDI, out, out_cap);
}

WASM_EXPORT int32_t spi_build_rdsr(uint8_t reg_idx, uint8_t *out, uint32_t out_cap) {
    uint8_t op;
    if (reg_idx == 1u) {
        op = SPI_CMD_RDSR;
    } else if (reg_idx == 2u) {
        op = SPI_CMD_RDSR2;
    } else if (reg_idx == 3u) {
        op = SPI_CMD_RDSR3;
    } else {
        return SPI_ERR_BAD_ARG;
    }
    return spi_build_cmd_no_addr(op, out, out_cap);
}

WASM_EXPORT int32_t spi_build_wrsr(uint8_t sr1_val, uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < 2u) {
        return SPI_ERR_BUFFER_SMALL;
    }
    out[0] = SPI_CMD_WRSR;
    out[1] = sr1_val;
    return 2;
}

WASM_EXPORT int32_t spi_build_wrsr_16(uint8_t sr1_val, uint8_t sr2_val,
                                      uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < 3u) {
        return SPI_ERR_BUFFER_SMALL;
    }
    out[0] = SPI_CMD_WRSR;
    out[1] = sr1_val;
    out[2] = sr2_val;
    return 3;
}

WASM_EXPORT int32_t spi_build_rdid(uint8_t *out, uint32_t out_cap) {
    return spi_build_cmd_no_addr(SPI_CMD_RDID, out, out_cap);
}

WASM_EXPORT int32_t spi_build_en4b(uint8_t *out, uint32_t out_cap) {
    return spi_build_cmd_no_addr(SPI_CMD_EN4B, out, out_cap);
}

WASM_EXPORT int32_t spi_build_ex4b(uint8_t *out, uint32_t out_cap) {
    return spi_build_cmd_no_addr(SPI_CMD_EX4B, out, out_cap);
}

WASM_EXPORT int32_t spi_parse_cmd_addr(const uint8_t *in, uint32_t in_len,
                                       uint8_t addr_bytes, uint8_t dummy_bytes,
                                       uint8_t *out_opcode, uint32_t *out_addr) {
    uint32_t need;
    uint32_t addr = 0u;
    if (in == NULL || out_opcode == NULL || out_addr == NULL) {
        return SPI_ERR_INVALID;
    }
    if (addr_bytes != SPI_ADDR_BYTES_NONE &&
        addr_bytes != SPI_ADDR_BYTES_3 &&
        addr_bytes != SPI_ADDR_BYTES_4) {
        return SPI_ERR_BAD_ADDR_MODE;
    }
    need = 1u + (uint32_t)addr_bytes + (uint32_t)dummy_bytes;
    if (in_len < need) {
        return SPI_ERR_BUFFER_SMALL;
    }
    *out_opcode = in[0];
    if (addr_bytes == SPI_ADDR_BYTES_3) {
        addr = ((uint32_t)in[1] << 16) |
               ((uint32_t)in[2] << 8) |
               ((uint32_t)in[3]);
    } else if (addr_bytes == SPI_ADDR_BYTES_4) {
        addr = ((uint32_t)in[1] << 24) |
               ((uint32_t)in[2] << 16) |
               ((uint32_t)in[3] << 8) |
               ((uint32_t)in[4]);
    }
    *out_addr = addr;
    return SPI_OK;
}

/* ---- Status Register 1/2/3 bitfield helpers ---- */

WASM_EXPORT uint32_t spi_sr1_is_wip(uint8_t sr1) {
    return (sr1 & SPI_SR1_WIP) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr1_is_busy(uint8_t sr1) {
    return (sr1 & SPI_SR1_BUSY) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr1_is_wel(uint8_t sr1) {
    return (sr1 & SPI_SR1_WEL) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr1_get_bp(uint8_t sr1) {
    return (uint32_t)((sr1 & SPI_SR1_BP_MASK) >> SPI_SR1_BP_SHIFT);
}

WASM_EXPORT uint32_t spi_sr1_get_tb(uint8_t sr1) {
    return (sr1 & SPI_SR1_TB) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr1_get_sec(uint8_t sr1) {
    return (sr1 & SPI_SR1_SEC) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr1_get_srp0(uint8_t sr1) {
    return (sr1 & SPI_SR1_SRP0) ? 1u : 0u;
}

WASM_EXPORT uint8_t spi_sr1_pack(uint8_t wip, uint8_t wel, uint8_t bp,
                                 uint8_t tb, uint8_t sec, uint8_t srp0) {
    uint8_t v = 0u;
    if (wip != 0u)  { v |= SPI_SR1_WIP; }
    if (wel != 0u)  { v |= SPI_SR1_WEL; }
    v |= (uint8_t)(((bp & 0x07u) << SPI_SR1_BP_SHIFT) & SPI_SR1_BP_MASK);
    if (tb != 0u)   { v |= SPI_SR1_TB; }
    if (sec != 0u)  { v |= SPI_SR1_SEC; }
    if (srp0 != 0u) { v |= SPI_SR1_SRP0; }
    return v;
}

WASM_EXPORT uint8_t spi_sr1_set_wip(uint8_t sr1, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr1 | SPI_SR1_WIP) : (uint8_t)(sr1 & ~SPI_SR1_WIP);
}

WASM_EXPORT uint8_t spi_sr1_set_wel(uint8_t sr1, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr1 | SPI_SR1_WEL) : (uint8_t)(sr1 & ~SPI_SR1_WEL);
}

WASM_EXPORT uint8_t spi_sr1_set_bp(uint8_t sr1, uint8_t bp) {
    return (uint8_t)((sr1 & ~SPI_SR1_BP_MASK) | ((bp & 0x07u) << SPI_SR1_BP_SHIFT));
}

WASM_EXPORT uint8_t spi_sr1_set_tb(uint8_t sr1, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr1 | SPI_SR1_TB) : (uint8_t)(sr1 & ~SPI_SR1_TB);
}

WASM_EXPORT uint8_t spi_sr1_set_sec(uint8_t sr1, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr1 | SPI_SR1_SEC) : (uint8_t)(sr1 & ~SPI_SR1_SEC);
}

WASM_EXPORT uint8_t spi_sr1_set_srp0(uint8_t sr1, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr1 | SPI_SR1_SRP0) : (uint8_t)(sr1 & ~SPI_SR1_SRP0);
}

WASM_EXPORT uint32_t spi_sr2_get_srp1(uint8_t sr2) {
    return (sr2 & SPI_SR2_SRP1) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr2_get_qe(uint8_t sr2) {
    return (sr2 & SPI_SR2_QE) ? 1u : 0u;
}

WASM_EXPORT uint8_t spi_sr2_set_qe(uint8_t sr2, uint8_t val) {
    return (val != 0u) ? (uint8_t)(sr2 | SPI_SR2_QE) : (uint8_t)(sr2 & ~SPI_SR2_QE);
}

WASM_EXPORT uint32_t spi_sr2_get_lb(uint8_t sr2) {
    return (uint32_t)((sr2 & SPI_SR2_LB_MASK) >> SPI_SR2_LB_SHIFT);
}

WASM_EXPORT uint32_t spi_sr2_get_cmp(uint8_t sr2) {
    return (sr2 & SPI_SR2_CMP) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr2_get_sus(uint8_t sr2) {
    return (sr2 & SPI_SR2_SUS) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr3_is_busy(uint8_t sr3) {
    return (sr3 & SPI_SR3_BUSY) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr3_get_wps(uint8_t sr3) {
    return (sr3 & SPI_SR3_WPS) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_sr3_get_drv(uint8_t sr3) {
    return (uint32_t)((sr3 & SPI_SR3_DRV_MASK) >> SPI_SR3_DRV_SHIFT);
}

WASM_EXPORT uint32_t spi_sr3_get_hold_rst(uint8_t sr3) {
    return (sr3 & SPI_SR3_HOLD_RST) ? 1u : 0u;
}

WASM_EXPORT int32_t spi_sr_decode(uint8_t sr1, uint8_t sr2, uint8_t sr3,
                                  uint8_t *out, uint32_t out_cap) {
    /* Serializes decoded SR1/SR2/SR3 fields into 13 bytes. */
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < 13u) {
        return SPI_ERR_BUFFER_SMALL;
    }
    out[0]  = (uint8_t)spi_sr1_is_wip(sr1);
    out[1]  = (uint8_t)spi_sr1_is_wel(sr1);
    out[2]  = (uint8_t)spi_sr1_get_bp(sr1);
    out[3]  = (uint8_t)spi_sr1_get_tb(sr1);
    out[4]  = (uint8_t)spi_sr1_get_sec(sr1);
    out[5]  = (uint8_t)spi_sr1_get_srp0(sr1);
    out[6]  = (uint8_t)spi_sr2_get_srp1(sr2);
    out[7]  = (uint8_t)spi_sr2_get_qe(sr2);
    out[8]  = (uint8_t)spi_sr2_get_lb(sr2);
    out[9]  = (uint8_t)spi_sr2_get_cmp(sr2);
    out[10] = (uint8_t)spi_sr2_get_sus(sr2);
    out[11] = (uint8_t)spi_sr3_get_wps(sr3);
    out[12] = (uint8_t)spi_sr3_get_drv(sr3);
    return 13;
}

/* ---- JEDEC ID (RDID 0x9F) decode ---- */

WASM_EXPORT uint32_t spi_rdid_capacity_bytes(uint8_t capacity_exp) {
    if (capacity_exp == 0u || capacity_exp >= 32u) {
        return 0u;
    }
    return 1u << capacity_exp;
}

WASM_EXPORT uint32_t spi_rdid_capacity_kib(uint8_t capacity_exp) {
    if (capacity_exp < 10u || capacity_exp >= 42u) {
        return 0u;
    }
    return 1u << (capacity_exp - 10u);
}

WASM_EXPORT int32_t spi_rdid_decode(const uint8_t *in, uint32_t in_len,
                                    uint32_t *out_bank, uint8_t *out_mfr_id,
                                    uint8_t *out_mem_type, uint8_t *out_cap_exp,
                                    uint32_t *out_size_bytes) {
    uint32_t idx = 0u;
    uint32_t cont = 0u;
    if (in == NULL || out_bank == NULL || out_mfr_id == NULL ||
        out_mem_type == NULL || out_cap_exp == NULL || out_size_bytes == NULL) {
        return SPI_ERR_INVALID;
    }
    while (idx < in_len && in[idx] == SPI_JEDEC_CONT_BYTE) {
        cont++;
        idx++;
        if (cont > 15u) {
            return SPI_ERR_OVERFLOW;
        }
    }
    if (idx + 3u > in_len) {
        return SPI_ERR_BUFFER_SMALL;
    }
    *out_bank = cont + 1u; /* JEDEC JEP106 bank index is 1-based. */
    *out_mfr_id = in[idx];
    *out_mem_type = in[idx + 1u];
    *out_cap_exp = in[idx + 2u];
    *out_size_bytes = spi_rdid_capacity_bytes(in[idx + 2u]);
    return (int32_t)(idx + 3u);
}

/* ---- SFDP Header (8B) & Parameter Header (8B) encode/decode ---- */

WASM_EXPORT int32_t spi_sfdp_hdr_encode(uint8_t minor_rev, uint8_t major_rev,
                                        uint8_t nph, uint8_t access_protocol,
                                        uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < SPI_SFDP_HDR_SIZE) {
        return SPI_ERR_BUFFER_SMALL;
    }
    spi_write_le32(out, SPI_SFDP_SIG_LE);
    out[4] = minor_rev;
    out[5] = major_rev;
    out[6] = nph;
    out[7] = access_protocol;
    return (int32_t)SPI_SFDP_HDR_SIZE;
}

WASM_EXPORT int32_t spi_sfdp_hdr_decode(const uint8_t *in, uint32_t in_len,
                                        uint8_t *out_minor, uint8_t *out_major,
                                        uint8_t *out_nph, uint8_t *out_access_protocol) {
    uint32_t sig;
    if (in == NULL || out_minor == NULL || out_major == NULL ||
        out_nph == NULL || out_access_protocol == NULL) {
        return SPI_ERR_INVALID;
    }
    if (in_len < SPI_SFDP_HDR_SIZE) {
        return SPI_ERR_BUFFER_SMALL;
    }
    sig = spi_read_le32(in);
    if (sig != SPI_SFDP_SIG_LE) {
        return SPI_ERR_BAD_SIG;
    }
    *out_minor = in[4];
    *out_major = in[5];
    *out_nph = in[6];
    *out_access_protocol = in[7];
    return SPI_OK;
}

WASM_EXPORT uint32_t spi_sfdp_validate_hdr(const uint8_t *in, uint32_t in_len) {
    if (in == NULL || in_len < SPI_SFDP_HDR_SIZE) {
        return 0u;
    }
    return (spi_read_le32(in) == SPI_SFDP_SIG_LE) ? 1u : 0u;
}

WASM_EXPORT int32_t spi_sfdp_param_hdr_encode(uint8_t id_lsb, uint8_t minor_rev,
                                              uint8_t major_rev, uint8_t length_dwords,
                                              uint32_t ptp, uint8_t id_msb,
                                              uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < SPI_SFDP_PARAM_HDR_SIZE) {
        return SPI_ERR_BUFFER_SMALL;
    }
    if (ptp > 0x00FFFFFFu) {
        return SPI_ERR_OVERFLOW;
    }
    out[0] = id_lsb;
    out[1] = minor_rev;
    out[2] = major_rev;
    out[3] = length_dwords;
    spi_write_le24(&out[4], ptp);
    out[7] = id_msb;
    return (int32_t)SPI_SFDP_PARAM_HDR_SIZE;
}

WASM_EXPORT int32_t spi_sfdp_param_hdr_decode(const uint8_t *in, uint32_t in_len,
                                              uint8_t *out_id_lsb, uint8_t *out_minor,
                                              uint8_t *out_major, uint8_t *out_len_dwords,
                                              uint32_t *out_ptp, uint8_t *out_id_msb) {
    if (in == NULL || out_id_lsb == NULL || out_minor == NULL || out_major == NULL ||
        out_len_dwords == NULL || out_ptp == NULL || out_id_msb == NULL) {
        return SPI_ERR_INVALID;
    }
    if (in_len < SPI_SFDP_PARAM_HDR_SIZE) {
        return SPI_ERR_BUFFER_SMALL;
    }
    *out_id_lsb = in[0];
    *out_minor = in[1];
    *out_major = in[2];
    *out_len_dwords = in[3];
    *out_ptp = spi_read_le24(&in[4]);
    *out_id_msb = in[7];
    return SPI_OK;
}

WASM_EXPORT int32_t spi_sfdp_find_bfpt(const uint8_t *sfdp_buf, uint32_t buf_len,
                                       uint32_t *out_ptp, uint32_t *out_len_dwords) {
    uint8_t nph;
    uint32_t count;
    uint32_t i;
    if (sfdp_buf == NULL || out_ptp == NULL || out_len_dwords == NULL) {
        return SPI_ERR_INVALID;
    }
    if (buf_len < SPI_SFDP_HDR_SIZE) {
        return SPI_ERR_BUFFER_SMALL;
    }
    if (spi_read_le32(sfdp_buf) != SPI_SFDP_SIG_LE) {
        return SPI_ERR_BAD_SIG;
    }
    nph = sfdp_buf[6];
    count = (uint32_t)nph + 1u;
    for (i = 0u; i < count; i++) {
        uint32_t off = SPI_SFDP_HDR_SIZE + i * SPI_SFDP_PARAM_HDR_SIZE;
        if (off + SPI_SFDP_PARAM_HDR_SIZE > buf_len) {
            return SPI_ERR_BUFFER_SMALL;
        }
        if (sfdp_buf[off] == SPI_SFDP_ID_LSB_BFPT &&
            sfdp_buf[off + 7u] == SPI_SFDP_ID_MSB_JEDEC) {
            *out_ptp = spi_read_le24(&sfdp_buf[off + 4u]);
            *out_len_dwords = (uint32_t)sfdp_buf[off + 3u];
            return (int32_t)i;
        }
    }
    return SPI_ERR_NOT_FOUND;
}

/* ---- BFPT DWORD 1 helpers ---- */

WASM_EXPORT uint32_t spi_bfpt_dw1_get_erase_4k_support(uint32_t dw1) {
    return ((dw1 & SPI_BFPT_DW1_ERASE_SZ_MASK) == SPI_BFPT_DW1_ERASE_SZ_4K) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_write_granularity(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_WRITE_GRAN) ? 64u : 1u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_vol_sr_bp(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_VOL_SR_BP) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_we_select(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_WE_SEL_06) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_4k_erase_opcode(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_4K_OP_MASK) >> SPI_BFPT_DW1_4K_OP_SHIFT;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_addr_bytes_mode(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_ADDR_MASK) >> SPI_BFPT_DW1_ADDR_SHIFT;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_3b_addr(uint32_t dw1) {
    uint32_t m = spi_bfpt_dw1_get_addr_bytes_mode(dw1);
    return (m == SPI_BFPT_ADDR_3B_ONLY || m == SPI_BFPT_ADDR_3B_OR_4B) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_4b_addr(uint32_t dw1) {
    uint32_t m = spi_bfpt_dw1_get_addr_bytes_mode(dw1);
    return (m == SPI_BFPT_ADDR_3B_OR_4B || m == SPI_BFPT_ADDR_4B_ONLY) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_get_dtr(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_DTR) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_112(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_FAST_112) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_122(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_FAST_122) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_114(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_FAST_114) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_supports_144(uint32_t dw1) {
    return (dw1 & SPI_BFPT_DW1_FAST_144) ? 1u : 0u;
}

WASM_EXPORT uint32_t spi_bfpt_dw1_encode(uint8_t erase_4k_ok, uint8_t write_gran_64,
                                         uint8_t erase_4k_op, uint8_t addr_mode,
                                         uint8_t dtr_ok, uint8_t fast_112,
                                         uint8_t fast_122, uint8_t fast_114,
                                         uint8_t fast_144) {
    uint32_t dw1 = 0u;
    dw1 |= (erase_4k_ok != 0u) ? SPI_BFPT_DW1_ERASE_SZ_4K : 0x03u;
    if (write_gran_64 != 0u) { dw1 |= SPI_BFPT_DW1_WRITE_GRAN; }
    dw1 |= ((uint32_t)erase_4k_op << SPI_BFPT_DW1_4K_OP_SHIFT) & SPI_BFPT_DW1_4K_OP_MASK;
    dw1 |= ((uint32_t)(addr_mode & 0x03u) << SPI_BFPT_DW1_ADDR_SHIFT) & SPI_BFPT_DW1_ADDR_MASK;
    if (dtr_ok != 0u)   { dw1 |= SPI_BFPT_DW1_DTR; }
    if (fast_112 != 0u) { dw1 |= SPI_BFPT_DW1_FAST_112; }
    if (fast_122 != 0u) { dw1 |= SPI_BFPT_DW1_FAST_122; }
    if (fast_114 != 0u) { dw1 |= SPI_BFPT_DW1_FAST_114; }
    if (fast_144 != 0u) { dw1 |= SPI_BFPT_DW1_FAST_144; }
    return dw1;
}

/* ---- BFPT DWORD 2 (density) helpers ---- */

WASM_EXPORT uint32_t spi_bfpt_dw2_density_bytes(uint32_t dw2) {
    if ((dw2 & 0x80000000u) == 0u) {
        /* Standard encoding: density_bits = dw2 + 1; bytes = (dw2 >> 3) + ((dw2 & 7) == 7 ? 1 : 0). */
        uint32_t q = dw2 >> 3;
        uint32_t r = dw2 & 7u;
        return (r == 7u) ? (q + 1u) : q;
    }
    /* Exponential encoding: density_bits = 2^N, N = dw2 & 0x7FFFFFFF. */
    {
        uint32_t n = dw2 & 0x7FFFFFFFu;
        if (n < 3u || n >= 35u) {
            return 0u; /* Exceeds 32-bit byte count or < 1 byte. */
        }
        return 1u << (n - 3u);
    }
}

WASM_EXPORT uint32_t spi_bfpt_dw2_density_kib(uint32_t dw2) {
    if ((dw2 & 0x80000000u) == 0u) {
        uint32_t q = dw2 >> 13;
        uint32_t r = dw2 & 0x1FFFu;
        return (r == 0x1FFFu) ? (q + 1u) : q;
    }
    {
        uint32_t n = dw2 & 0x7FFFFFFFu;
        if (n < 13u || n >= 45u) {
            return 0u;
        }
        return 1u << (n - 13u);
    }
}

WASM_EXPORT uint32_t spi_bfpt_dw2_encode_bytes(uint32_t size_bytes) {
    /* For sizes up to 256 MiB (0x10000000), use standard (bits - 1) encoding. */
    if (size_bytes == 0u) {
        return 0u;
    }
    if (size_bytes <= 0x10000000u) {
        return (size_bytes << 3) - 1u;
    }
    /* Otherwise, if power-of-two, use JESD216 exponential encoding. */
    {
        uint32_t exp_bytes = spi_log2_pow2(size_bytes);
        if (exp_bytes != 0xFFFFFFFFu) {
            return 0x80000000u | (exp_bytes + 3u);
        }
    }
    return 0u;
}

/* ---- BFPT DWORD 8/9 (erase types 1..4) helpers ---- */

WASM_EXPORT uint32_t spi_bfpt_erase_size_from_dw(uint32_t dw, uint8_t slot) {
    uint32_t shift;
    uint32_t exp;
    if (slot == 0u) {
        shift = 0u;
    } else if (slot == 1u) {
        shift = 16u;
    } else {
        return 0u;
    }
    exp = (dw >> shift) & 0xFFu;
    if (exp == 0u || exp >= 32u) {
        return 0u;
    }
    return 1u << exp;
}

WASM_EXPORT uint32_t spi_bfpt_erase_opcode_from_dw(uint32_t dw, uint8_t slot) {
    uint32_t shift;
    if (slot == 0u) {
        shift = 8u;
    } else if (slot == 1u) {
        shift = 24u;
    } else {
        return 0u;
    }
    return (dw >> shift) & 0xFFu;
}

WASM_EXPORT uint32_t spi_bfpt_encode_erase_dw(uint32_t size0_bytes, uint8_t op0,
                                              uint32_t size1_bytes, uint8_t op1) {
    uint32_t exp0 = 0u;
    uint32_t exp1 = 0u;
    if (size0_bytes != 0u) {
        uint32_t e = spi_log2_pow2(size0_bytes);
        if (e != 0xFFFFFFFFu && e < 32u) {
            exp0 = e;
        }
    }
    if (size1_bytes != 0u) {
        uint32_t e = spi_log2_pow2(size1_bytes);
        if (e != 0xFFFFFFFFu && e < 32u) {
            exp1 = e;
        }
    }
    return (exp0 & 0xFFu) |
           (((uint32_t)op0 & 0xFFu) << 8) |
           ((exp1 & 0xFFu) << 16) |
           (((uint32_t)op1 & 0xFFu) << 24);
}

WASM_EXPORT int32_t spi_bfpt_get_erase_type(const uint8_t *bfpt, uint32_t bfpt_len,
                                            uint8_t type_idx,
                                            uint32_t *out_size_bytes, uint8_t *out_opcode) {
    uint32_t dw;
    uint8_t slot;
    if (bfpt == NULL || out_size_bytes == NULL || out_opcode == NULL) {
        return SPI_ERR_INVALID;
    }
    if (bfpt_len < SPI_BFPT_MIN_BYTES) {
        return SPI_ERR_BUFFER_SMALL;
    }
    if (type_idx == 1u) {
        dw = spi_read_le32(&bfpt[SPI_BFPT_DW8_BYTE_OFF]);
        slot = 0u;
    } else if (type_idx == 2u) {
        dw = spi_read_le32(&bfpt[SPI_BFPT_DW8_BYTE_OFF]);
        slot = 1u;
    } else if (type_idx == 3u) {
        dw = spi_read_le32(&bfpt[SPI_BFPT_DW9_BYTE_OFF]);
        slot = 0u;
    } else if (type_idx == 4u) {
        dw = spi_read_le32(&bfpt[SPI_BFPT_DW9_BYTE_OFF]);
        slot = 1u;
    } else {
        return SPI_ERR_BAD_ARG;
    }
    *out_size_bytes = spi_bfpt_erase_size_from_dw(dw, slot);
    *out_opcode = (uint8_t)spi_bfpt_erase_opcode_from_dw(dw, slot);
    return SPI_OK;
}

WASM_EXPORT int32_t spi_bfpt_write_min_table(uint32_t dw1, uint32_t dw2,
                                             uint32_t dw8, uint32_t dw9,
                                             uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return SPI_ERR_INVALID;
    }
    if (out_cap < SPI_BFPT_MIN_BYTES) {
        return SPI_ERR_BUFFER_SMALL;
    }
    spi_zero_bytes(out, SPI_BFPT_MIN_BYTES);
    spi_write_le32(&out[SPI_BFPT_DW1_BYTE_OFF], dw1);
    spi_write_le32(&out[SPI_BFPT_DW2_BYTE_OFF], dw2);
    spi_write_le32(&out[SPI_BFPT_DW8_BYTE_OFF], dw8);
    spi_write_le32(&out[SPI_BFPT_DW9_BYTE_OFF], dw9);
    return (int32_t)SPI_BFPT_MIN_BYTES;
}

WASM_EXPORT int32_t spi_bfpt_read_dw(const uint8_t *bfpt, uint32_t bfpt_len,
                                     uint32_t dw_index_1based, uint32_t *out_dw) {
    uint32_t off;
    if (bfpt == NULL || out_dw == NULL) {
        return SPI_ERR_INVALID;
    }
    if (dw_index_1based == 0u) {
        return SPI_ERR_BAD_ARG;
    }
    off = (dw_index_1based - 1u) * 4u;
    if (off + 4u > bfpt_len) {
        return SPI_ERR_BUFFER_SMALL;
    }
    *out_dw = spi_read_le32(&bfpt[off]);
    return SPI_OK;
}
