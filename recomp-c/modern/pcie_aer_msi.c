/*
 * Standalone freestanding wasm32 PCI Express MSI, MSI-X, x86 LAPIC MSI,
 * Extended Capability header, and AER (Advanced Error Reporting) codec.
 *
 * References:
 *   - PCI Local Bus Specification 3.0 (MSI Capability, ID 0x05)
 *   - PCI Express Base Specification (MSI-X ID 0x11, Extended Capabilities,
 *     AER Extended Capability ID 0x0001)
 *   - Intel SDM Vol. 3A (x86 Local APIC MSI Address/Data format)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin).
 *   - Exported scalar parameters use BYTE (uint8_t) or DWORD (uint32_t)
 *     to avoid signext i8 or narrow-integer ABI surprises.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define PCIE_AER_MSI_VERSION         0x00010000u
#define PCIE_SCRATCH_SIZE            4096u

/* Standard PCI Capability IDs. */
#define PCI_CAP_ID_MSI               0x05u
#define PCI_CAP_ID_MSIX              0x11u

/* PCIe Extended Capability IDs. */
#define PCIE_EXT_CAP_ID_AER          0x0001u
#define PCIE_EXT_CAP_BASE_OFFSET     0x0100u
#define PCIE_EXT_CAP_MAX_OFFSET      0x0FFCu

/* MSI Message Control register bits. */
#define MSI_CTRL_ENABLE              0x0001u
#define MSI_CTRL_MMC_SHIFT           1u
#define MSI_CTRL_MMC_MASK            0x000Eu
#define MSI_CTRL_MME_SHIFT           4u
#define MSI_CTRL_MME_MASK            0x0070u
#define MSI_CTRL_64BIT               0x0080u
#define MSI_CTRL_PVM                 0x0100u
#define MSI_CTRL_EXT_DATA_CAP        0x0200u
#define MSI_CTRL_EXT_DATA_EN         0x0400u

/* MSI Capability sizes (bytes). */
#define MSI_SIZE_32                  10u
#define MSI_SIZE_32_PVM              20u
#define MSI_SIZE_64                  14u
#define MSI_SIZE_64_PVM              24u

/* MSI-X Message Control register bits. */
#define MSIX_CTRL_TABLE_SIZE_MASK    0x07FFu
#define MSIX_CTRL_FUNC_MASK          0x4000u
#define MSIX_CTRL_ENABLE             0x8000u

#define MSIX_CAP_SIZE                12u
#define MSIX_ENTRY_SIZE              16u
#define MSIX_BIR_MASK                0x00000007u
#define MSIX_OFFSET_MASK             0xFFFFFFF8u
#define MSIX_VEC_CTRL_MASK           0x00000001u
#define MSIX_MAX_TABLE_SIZE          2048u

/* x86 LAPIC MSI Address / Data format. */
#define LAPIC_MSI_ADDR_BASE          0xFEE00000u
#define LAPIC_MSI_ADDR_BASE_MASK     0xFFF00000u
#define LAPIC_MSI_ADDR_DEST_SHIFT    12u
#define LAPIC_MSI_ADDR_DEST_MASK     0x000FF000u
#define LAPIC_MSI_ADDR_RH            0x00000008u
#define LAPIC_MSI_ADDR_DM            0x00000004u

#define LAPIC_MSI_DATA_VEC_MASK      0x000000FFu
#define LAPIC_MSI_DATA_DMODE_SHIFT   8u
#define LAPIC_MSI_DATA_DMODE_MASK    0x00000700u
#define LAPIC_MSI_DATA_LEVEL         0x00004000u
#define LAPIC_MSI_DATA_TRIGGER       0x00008000u

/* Delivery modes. */
#define LAPIC_DMODE_FIXED            0u
#define LAPIC_DMODE_LOWEST_PRI       1u
#define LAPIC_DMODE_SMI              2u
#define LAPIC_DMODE_NMI              4u
#define LAPIC_DMODE_INIT             5u
#define LAPIC_DMODE_EXTINT           7u

/* AER Extended Capability offsets (relative to ext cap base). */
#define AER_OFF_HDR                  0x00u
#define AER_OFF_UNCORR_STATUS        0x04u
#define AER_OFF_UNCORR_MASK          0x08u
#define AER_OFF_UNCORR_SEVERITY      0x0Cu
#define AER_OFF_CORR_STATUS          0x10u
#define AER_OFF_CORR_MASK            0x14u
#define AER_OFF_ADV_CAP_CTRL         0x18u
#define AER_OFF_HEADER_LOG           0x1Cu
#define AER_OFF_ROOT_ERR_CMD         0x2Cu
#define AER_OFF_ROOT_ERR_STATUS      0x30u
#define AER_OFF_ERR_SRC_ID           0x34u
#define AER_SIZE_ENDPOINT            0x2Cu
#define AER_SIZE_ROOT_PORT           0x38u

/* AER Advanced Error Capabilities and Control bits. */
#define AER_CAP_FIRST_ERR_MASK       0x0000001Fu
#define AER_CAP_ECRC_GEN_CAP         0x00000020u
#define AER_CAP_ECRC_GEN_EN          0x00000040u
#define AER_CAP_ECRC_CHK_CAP         0x00000080u
#define AER_CAP_ECRC_CHK_EN          0x00000100u
#define AER_CAP_MULTI_HDR_CAP        0x00000200u
#define AER_CAP_MULTI_HDR_EN         0x00000400u
#define AER_CAP_TLP_PREFIX_LOG       0x00000800u
#define AER_CAP_CTO_HDR_LOG_CAP      0x00001000u

/* AER Root Error Command bits. */
#define AER_ROOT_CMD_COR_EN          0x00000001u
#define AER_ROOT_CMD_NONFATAL_EN     0x00000002u
#define AER_ROOT_CMD_FATAL_EN        0x00000004u

/* AER Root Error Status bits. */
#define AER_ROOT_STS_COR_RCV         0x00000001u
#define AER_ROOT_STS_MULTI_COR_RCV   0x00000002u
#define AER_ROOT_STS_FNF_RCV         0x00000004u
#define AER_ROOT_STS_MULTI_FNF_RCV   0x00000008u
#define AER_ROOT_STS_FIRST_FATAL     0x00000010u
#define AER_ROOT_STS_NONFATAL_RCV    0x00000020u
#define AER_ROOT_STS_FATAL_RCV       0x00000040u
#define AER_ROOT_STS_MSG_NUM_SHIFT   27u
#define AER_ROOT_STS_MSG_NUM_MASK    0xF8000000u

/* AER Uncorrectable Error status bits (subset for spec reference). */
#define AER_UNC_DLP                  (1u << 4)
#define AER_UNC_SDES                 (1u << 5)
#define AER_UNC_POISON_TLP           (1u << 12)
#define AER_UNC_FCP                  (1u << 13)
#define AER_UNC_COMP_TIME            (1u << 14)
#define AER_UNC_COMP_ABORT           (1u << 15)
#define AER_UNC_UNX_COMP             (1u << 16)
#define AER_UNC_RX_OVER              (1u << 17)
#define AER_UNC_MALF_TLP             (1u << 18)
#define AER_UNC_ECRC                 (1u << 19)
#define AER_UNC_UNSUP                (1u << 20)

/* AER Correctable Error status bits. */
#define AER_COR_RCVR                 (1u << 0)
#define AER_COR_BAD_TLP              (1u << 6)
#define AER_COR_BAD_DLLP             (1u << 7)
#define AER_COR_REP_ROLL             (1u << 8)
#define AER_COR_REP_TIMER            (1u << 12)
#define AER_COR_ADV_NFATAL           (1u << 13)
#define AER_COR_INTERNAL             (1u << 14)
#define AER_COR_HDR_LOG_OVR          (1u << 15)

/* Return codes. */
#define PCIE_OK                      0u
#define PCIE_ERR_NULL                1u
#define PCIE_ERR_SMALL               2u
#define PCIE_ERR_BAD_ID              3u
#define PCIE_ERR_BAD_PARAM           4u
#define PCIE_ERR_NOT_FOUND           5u

/* Static scratch buffer (never allocated on wasm32 stack). */
static BYTE g_pcie_scratch[PCIE_SCRATCH_SIZE];
static BYTE g_test_buf[128];
static BYTE g_test_cfg[512];

/* ------------------------------------------------------------------------- */
/* Internal byte-level little-endian helpers (no libc imports).              */
/* ------------------------------------------------------------------------- */

INTERNAL void zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL WORD rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wr_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ------------------------------------------------------------------------- */
/* Decoded C structures (exposed via accessor helpers and byte codecs).      */
/* ------------------------------------------------------------------------- */

typedef struct {
    DWORD next_ptr;
    DWORD msg_ctrl;
    DWORD addr_lo;
    DWORD addr_hi;
    DWORD msg_data;
    DWORD mask_bits;
    DWORD pending_bits;
} PcieMsiCap;

typedef struct {
    DWORD next_ptr;
    DWORD msg_ctrl;
    DWORD table_bir_off;
    DWORD pba_bir_off;
} PcieMsixCap;

typedef struct {
    DWORD addr_lo;
    DWORD addr_hi;
    DWORD msg_data;
    DWORD vector_ctrl;
} PcieMsixEntry;

typedef struct {
    DWORD ext_hdr;
    DWORD uncorr_status;
    DWORD uncorr_mask;
    DWORD uncorr_severity;
    DWORD corr_status;
    DWORD corr_mask;
    DWORD adv_cap_ctrl;
    DWORD header_log[4];
    DWORD root_err_cmd;
    DWORD root_err_status;
    DWORD err_src_id;
    DWORD has_root_regs;
} PcieAerCap;

/* Static decoded state slots for zero-stack WASM inspection. */
static PcieMsiCap    g_msi_cap;
static PcieMsixCap   g_msix_cap;
static PcieMsixEntry g_msix_entry;
static PcieAerCap    g_aer_cap;

/* ------------------------------------------------------------------------- */
/* Module metadata and scratch buffer.                                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD pcie_aer_msi_version(void) {
    return PCIE_AER_MSI_VERSION;
}

WASM_EXPORT BYTE *pcie_aer_msi_scratch_ptr(void) {
    return g_pcie_scratch;
}

WASM_EXPORT DWORD pcie_aer_msi_scratch_size(void) {
    return PCIE_SCRATCH_SIZE;
}

/* ------------------------------------------------------------------------- */
/* MSI Capability (ID 0x05)                                                  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD msi_ctrl_pack(
    DWORD enable,
    DWORD mmc,
    DWORD mme,
    DWORD is_64bit,
    DWORD is_pvm
) {
    DWORD ctrl = 0u;
    if (enable != 0u) {
        ctrl |= MSI_CTRL_ENABLE;
    }
    ctrl |= (mmc & 0x7u) << MSI_CTRL_MMC_SHIFT;
    ctrl |= (mme & 0x7u) << MSI_CTRL_MME_SHIFT;
    if (is_64bit != 0u) {
        ctrl |= MSI_CTRL_64BIT;
    }
    if (is_pvm != 0u) {
        ctrl |= MSI_CTRL_PVM;
    }
    return ctrl;
}

WASM_EXPORT DWORD msi_ctrl_enable(DWORD ctrl) {
    return (ctrl & MSI_CTRL_ENABLE) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_ctrl_mmc(DWORD ctrl) {
    return (ctrl & MSI_CTRL_MMC_MASK) >> MSI_CTRL_MMC_SHIFT;
}

WASM_EXPORT DWORD msi_ctrl_mme(DWORD ctrl) {
    return (ctrl & MSI_CTRL_MME_MASK) >> MSI_CTRL_MME_SHIFT;
}

WASM_EXPORT DWORD msi_ctrl_is_64bit(DWORD ctrl) {
    return (ctrl & MSI_CTRL_64BIT) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_ctrl_is_pvm(DWORD ctrl) {
    return (ctrl & MSI_CTRL_PVM) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_ctrl_ext_data_cap(DWORD ctrl) {
    return (ctrl & MSI_CTRL_EXT_DATA_CAP) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_ctrl_ext_data_en(DWORD ctrl) {
    return (ctrl & MSI_CTRL_EXT_DATA_EN) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_vec_count(DWORD code) {
    if (code > 5u) {
        return 0u;
    }
    return 1u << code;
}

WASM_EXPORT DWORD msi_cap_size(DWORD ctrl) {
    DWORD is_64 = (ctrl & MSI_CTRL_64BIT) ? 1u : 0u;
    DWORD is_pvm = (ctrl & MSI_CTRL_PVM) ? 1u : 0u;
    if (is_64 != 0u) {
        return (is_pvm != 0u) ? MSI_SIZE_64_PVM : MSI_SIZE_64;
    }
    return (is_pvm != 0u) ? MSI_SIZE_32_PVM : MSI_SIZE_32;
}

WASM_EXPORT DWORD msi_is_vec_masked(DWORD mask_bits, DWORD vector_idx) {
    if (vector_idx >= 32u) {
        return 0u;
    }
    return (mask_bits & (1u << vector_idx)) ? 1u : 0u;
}

WASM_EXPORT DWORD msi_set_vec_mask(DWORD mask_bits, DWORD vector_idx, DWORD masked) {
    DWORD bit;
    if (vector_idx >= 32u) {
        return mask_bits;
    }
    bit = 1u << vector_idx;
    if (masked != 0u) {
        return mask_bits | bit;
    }
    return mask_bits & ~bit;
}

WASM_EXPORT DWORD msi_is_vec_pending(DWORD pending_bits, DWORD vector_idx) {
    if (vector_idx >= 32u) {
        return 0u;
    }
    return (pending_bits & (1u << vector_idx)) ? 1u : 0u;
}

/*
 * Encode MSI capability into out_buf. Returns encoded byte length on success,
 * or 0 on error (null pointer or insufficient capacity).
 */
WASM_EXPORT DWORD msi_encode(
    BYTE *out_buf,
    DWORD out_cap,
    DWORD next_ptr,
    DWORD msg_ctrl,
    DWORD addr_lo,
    DWORD addr_hi,
    DWORD msg_data,
    DWORD mask_bits,
    DWORD pending_bits
) {
    DWORD size;
    DWORD is_64;
    DWORD is_pvm;
    DWORD ext_data_en;

    if (out_buf == NULL) {
        return 0u;
    }
    size = msi_cap_size(msg_ctrl);
    if (out_cap < size) {
        return 0u;
    }

    zero_bytes(out_buf, size);
    is_64 = (msg_ctrl & MSI_CTRL_64BIT) ? 1u : 0u;
    is_pvm = (msg_ctrl & MSI_CTRL_PVM) ? 1u : 0u;
    ext_data_en = (msg_ctrl & MSI_CTRL_EXT_DATA_EN) ? 1u : 0u;

    out_buf[0] = (BYTE)PCI_CAP_ID_MSI;
    out_buf[1] = (BYTE)(next_ptr & 0xFFu);
    wr_le16(out_buf + 2, (WORD)(msg_ctrl & 0xFFFFu));
    wr_le32(out_buf + 4, addr_lo);

    if (is_64 != 0u) {
        wr_le32(out_buf + 8, addr_hi);
        if (ext_data_en != 0u) {
            wr_le32(out_buf + 12, msg_data);
        } else {
            wr_le16(out_buf + 12, (WORD)(msg_data & 0xFFFFu));
        }
        if (is_pvm != 0u) {
            wr_le32(out_buf + 16, mask_bits);
            wr_le32(out_buf + 20, pending_bits);
        }
    } else {
        if (ext_data_en != 0u) {
            wr_le32(out_buf + 8, msg_data);
        } else {
            wr_le16(out_buf + 8, (WORD)(msg_data & 0xFFFFu));
        }
        if (is_pvm != 0u) {
            wr_le32(out_buf + 12, mask_bits);
            wr_le32(out_buf + 16, pending_bits);
        }
    }

    return size;
}

/*
 * Decode MSI capability from buf[0..len-1] into internal g_msi_cap slot.
 * Returns PCIE_OK on success, non-zero error code otherwise.
 */
WASM_EXPORT DWORD msi_decode(const BYTE *buf, DWORD len) {
    DWORD ctrl;
    DWORD need;
    DWORD is_64;
    DWORD is_pvm;
    DWORD ext_data_en;

    if (buf == NULL) {
        return PCIE_ERR_NULL;
    }
    if (len < 4u) {
        return PCIE_ERR_SMALL;
    }
    if (buf[0] != (BYTE)PCI_CAP_ID_MSI) {
        return PCIE_ERR_BAD_ID;
    }

    ctrl = (DWORD)rd_le16(buf + 2);
    need = msi_cap_size(ctrl);
    if (len < need) {
        return PCIE_ERR_SMALL;
    }

    is_64 = (ctrl & MSI_CTRL_64BIT) ? 1u : 0u;
    is_pvm = (ctrl & MSI_CTRL_PVM) ? 1u : 0u;
    ext_data_en = (ctrl & MSI_CTRL_EXT_DATA_EN) ? 1u : 0u;

    g_msi_cap.next_ptr = (DWORD)buf[1];
    g_msi_cap.msg_ctrl = ctrl;
    g_msi_cap.addr_lo = rd_le32(buf + 4);
    g_msi_cap.addr_hi = 0u;
    g_msi_cap.msg_data = 0u;
    g_msi_cap.mask_bits = 0u;
    g_msi_cap.pending_bits = 0u;

    if (is_64 != 0u) {
        g_msi_cap.addr_hi = rd_le32(buf + 8);
        if (ext_data_en != 0u) {
            g_msi_cap.msg_data = rd_le32(buf + 12);
        } else {
            g_msi_cap.msg_data = (DWORD)rd_le16(buf + 12);
        }
        if (is_pvm != 0u) {
            g_msi_cap.mask_bits = rd_le32(buf + 16);
            g_msi_cap.pending_bits = rd_le32(buf + 20);
        }
    } else {
        if (ext_data_en != 0u) {
            g_msi_cap.msg_data = rd_le32(buf + 8);
        } else {
            g_msi_cap.msg_data = (DWORD)rd_le16(buf + 8);
        }
        if (is_pvm != 0u) {
            g_msi_cap.mask_bits = rd_le32(buf + 12);
            g_msi_cap.pending_bits = rd_le32(buf + 16);
        }
    }

    return PCIE_OK;
}

WASM_EXPORT DWORD msi_decoded_next(void) { return g_msi_cap.next_ptr; }
WASM_EXPORT DWORD msi_decoded_ctrl(void) { return g_msi_cap.msg_ctrl; }
WASM_EXPORT DWORD msi_decoded_addr_lo(void) { return g_msi_cap.addr_lo; }
WASM_EXPORT DWORD msi_decoded_addr_hi(void) { return g_msi_cap.addr_hi; }
WASM_EXPORT DWORD msi_decoded_data(void) { return g_msi_cap.msg_data; }
WASM_EXPORT DWORD msi_decoded_mask(void) { return g_msi_cap.mask_bits; }
WASM_EXPORT DWORD msi_decoded_pending(void) { return g_msi_cap.pending_bits; }

/* ------------------------------------------------------------------------- */
/* MSI-X Capability (ID 0x11) and 16-byte Table Entries                      */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD msix_ctrl_pack(DWORD table_entries, DWORD func_mask, DWORD enable) {
    DWORD ctrl;
    DWORD n_minus_1;

    if (table_entries == 0u) {
        n_minus_1 = 0u;
    } else if (table_entries > MSIX_MAX_TABLE_SIZE) {
        n_minus_1 = MSIX_MAX_TABLE_SIZE - 1u;
    } else {
        n_minus_1 = table_entries - 1u;
    }

    ctrl = n_minus_1 & MSIX_CTRL_TABLE_SIZE_MASK;
    if (func_mask != 0u) {
        ctrl |= MSIX_CTRL_FUNC_MASK;
    }
    if (enable != 0u) {
        ctrl |= MSIX_CTRL_ENABLE;
    }
    return ctrl;
}

WASM_EXPORT DWORD msix_ctrl_table_size(DWORD ctrl) {
    return (ctrl & MSIX_CTRL_TABLE_SIZE_MASK) + 1u;
}

WASM_EXPORT DWORD msix_ctrl_func_mask(DWORD ctrl) {
    return (ctrl & MSIX_CTRL_FUNC_MASK) ? 1u : 0u;
}

WASM_EXPORT DWORD msix_ctrl_enable(DWORD ctrl) {
    return (ctrl & MSIX_CTRL_ENABLE) ? 1u : 0u;
}

WASM_EXPORT DWORD msix_bir_offset_pack(DWORD bir, DWORD offset) {
    return (offset & MSIX_OFFSET_MASK) | (bir & MSIX_BIR_MASK);
}

WASM_EXPORT DWORD msix_bir_offset_bir(DWORD val) {
    return val & MSIX_BIR_MASK;
}

WASM_EXPORT DWORD msix_bir_offset_off(DWORD val) {
    return val & MSIX_OFFSET_MASK;
}

WASM_EXPORT DWORD msix_pba_bytes(DWORD table_entries) {
    DWORD qwords;
    if (table_entries == 0u) {
        return 0u;
    }
    qwords = (table_entries + 63u) >> 6;
    return qwords << 3;
}

WASM_EXPORT DWORD msix_pba_get_pending(const BYTE *pba, DWORD pba_len, DWORD vector_idx) {
    DWORD byte_idx = vector_idx >> 3;
    DWORD bit_idx = vector_idx & 7u;
    if (pba == NULL || byte_idx >= pba_len) {
        return 0u;
    }
    return (pba[byte_idx] & (1u << bit_idx)) ? 1u : 0u;
}

WASM_EXPORT DWORD msix_pba_set_pending(BYTE *pba, DWORD pba_len, DWORD vector_idx, DWORD pending) {
    DWORD byte_idx = vector_idx >> 3;
    DWORD bit_idx = vector_idx & 7u;
    BYTE mask;
    if (pba == NULL || byte_idx >= pba_len) {
        return PCIE_ERR_BAD_PARAM;
    }
    mask = (BYTE)(1u << bit_idx);
    if (pending != 0u) {
        pba[byte_idx] = (BYTE)(pba[byte_idx] | mask);
    } else {
        pba[byte_idx] = (BYTE)(pba[byte_idx] & (BYTE)(~mask));
    }
    return PCIE_OK;
}

WASM_EXPORT DWORD msix_encode(
    BYTE *out_buf,
    DWORD out_cap,
    DWORD next_ptr,
    DWORD msg_ctrl,
    DWORD table_bir_off,
    DWORD pba_bir_off
) {
    if (out_buf == NULL || out_cap < MSIX_CAP_SIZE) {
        return 0u;
    }
    out_buf[0] = (BYTE)PCI_CAP_ID_MSIX;
    out_buf[1] = (BYTE)(next_ptr & 0xFFu);
    wr_le16(out_buf + 2, (WORD)(msg_ctrl & 0xFFFFu));
    wr_le32(out_buf + 4, table_bir_off);
    wr_le32(out_buf + 8, pba_bir_off);
    return MSIX_CAP_SIZE;
}

WASM_EXPORT DWORD msix_decode(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return PCIE_ERR_NULL;
    }
    if (len < MSIX_CAP_SIZE) {
        return PCIE_ERR_SMALL;
    }
    if (buf[0] != (BYTE)PCI_CAP_ID_MSIX) {
        return PCIE_ERR_BAD_ID;
    }

    g_msix_cap.next_ptr = (DWORD)buf[1];
    g_msix_cap.msg_ctrl = (DWORD)rd_le16(buf + 2);
    g_msix_cap.table_bir_off = rd_le32(buf + 4);
    g_msix_cap.pba_bir_off = rd_le32(buf + 8);
    return PCIE_OK;
}

WASM_EXPORT DWORD msix_decoded_next(void) { return g_msix_cap.next_ptr; }
WASM_EXPORT DWORD msix_decoded_ctrl(void) { return g_msix_cap.msg_ctrl; }
WASM_EXPORT DWORD msix_decoded_table_bir_off(void) { return g_msix_cap.table_bir_off; }
WASM_EXPORT DWORD msix_decoded_pba_bir_off(void) { return g_msix_cap.pba_bir_off; }

WASM_EXPORT DWORD msix_entry_encode(
    BYTE *out_buf,
    DWORD out_cap,
    DWORD addr_lo,
    DWORD addr_hi,
    DWORD msg_data,
    DWORD vector_ctrl
) {
    if (out_buf == NULL || out_cap < MSIX_ENTRY_SIZE) {
        return 0u;
    }
    wr_le32(out_buf + 0, addr_lo);
    wr_le32(out_buf + 4, addr_hi);
    wr_le32(out_buf + 8, msg_data);
    wr_le32(out_buf + 12, vector_ctrl);
    return MSIX_ENTRY_SIZE;
}

WASM_EXPORT DWORD msix_entry_decode(const BYTE *buf, DWORD len) {
    if (buf == NULL) {
        return PCIE_ERR_NULL;
    }
    if (len < MSIX_ENTRY_SIZE) {
        return PCIE_ERR_SMALL;
    }
    g_msix_entry.addr_lo = rd_le32(buf + 0);
    g_msix_entry.addr_hi = rd_le32(buf + 4);
    g_msix_entry.msg_data = rd_le32(buf + 8);
    g_msix_entry.vector_ctrl = rd_le32(buf + 12);
    return PCIE_OK;
}

WASM_EXPORT DWORD msix_entry_decoded_addr_lo(void) { return g_msix_entry.addr_lo; }
WASM_EXPORT DWORD msix_entry_decoded_addr_hi(void) { return g_msix_entry.addr_hi; }
WASM_EXPORT DWORD msix_entry_decoded_data(void) { return g_msix_entry.msg_data; }
WASM_EXPORT DWORD msix_entry_decoded_ctrl(void) { return g_msix_entry.vector_ctrl; }

WASM_EXPORT DWORD msix_entry_is_masked(DWORD vector_ctrl) {
    return (vector_ctrl & MSIX_VEC_CTRL_MASK) ? 1u : 0u;
}

WASM_EXPORT DWORD msix_entry_set_mask(DWORD vector_ctrl, DWORD masked) {
    if (masked != 0u) {
        return vector_ctrl | MSIX_VEC_CTRL_MASK;
    }
    return vector_ctrl & ~MSIX_VEC_CTRL_MASK;
}

/* ------------------------------------------------------------------------- */
/* x86 Local APIC MSI Address and Data Helpers                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD lapic_msi_addr_pack(DWORD dest_id, DWORD rh, DWORD dm) {
    DWORD addr = LAPIC_MSI_ADDR_BASE;
    addr |= (dest_id & 0xFFu) << LAPIC_MSI_ADDR_DEST_SHIFT;
    if (rh != 0u) {
        addr |= LAPIC_MSI_ADDR_RH;
    }
    if (dm != 0u) {
        addr |= LAPIC_MSI_ADDR_DM;
    }
    return addr;
}

WASM_EXPORT DWORD lapic_msi_addr_valid(DWORD addr) {
    return ((addr & LAPIC_MSI_ADDR_BASE_MASK) == LAPIC_MSI_ADDR_BASE) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_msi_addr_dest_id(DWORD addr) {
    return (addr & LAPIC_MSI_ADDR_DEST_MASK) >> LAPIC_MSI_ADDR_DEST_SHIFT;
}

WASM_EXPORT DWORD lapic_msi_addr_rh(DWORD addr) {
    return (addr & LAPIC_MSI_ADDR_RH) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_msi_addr_dm(DWORD addr) {
    return (addr & LAPIC_MSI_ADDR_DM) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_msi_data_pack(
    DWORD vector,
    DWORD delivery_mode,
    DWORD level,
    DWORD trigger_mode
) {
    DWORD data = vector & LAPIC_MSI_DATA_VEC_MASK;
    data |= (delivery_mode & 0x7u) << LAPIC_MSI_DATA_DMODE_SHIFT;
    if (level != 0u) {
        data |= LAPIC_MSI_DATA_LEVEL;
    }
    if (trigger_mode != 0u) {
        data |= LAPIC_MSI_DATA_TRIGGER;
    }
    return data;
}

WASM_EXPORT DWORD lapic_msi_data_vector(DWORD data) {
    return data & LAPIC_MSI_DATA_VEC_MASK;
}

WASM_EXPORT DWORD lapic_msi_data_delivery_mode(DWORD data) {
    return (data & LAPIC_MSI_DATA_DMODE_MASK) >> LAPIC_MSI_DATA_DMODE_SHIFT;
}

WASM_EXPORT DWORD lapic_msi_data_level(DWORD data) {
    return (data & LAPIC_MSI_DATA_LEVEL) ? 1u : 0u;
}

WASM_EXPORT DWORD lapic_msi_data_trigger(DWORD data) {
    return (data & LAPIC_MSI_DATA_TRIGGER) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* PCI Standard and PCIe Extended Capability Headers & Walkers               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD pcie_ext_cap_hdr_pack(DWORD cap_id, DWORD version, DWORD next_offset) {
    DWORD hdr = cap_id & 0xFFFFu;
    hdr |= (version & 0xFu) << 16;
    hdr |= (next_offset & 0xFFCu) << 20;
    return hdr;
}

WASM_EXPORT DWORD pcie_ext_cap_hdr_id(DWORD hdr) {
    return hdr & 0xFFFFu;
}

WASM_EXPORT DWORD pcie_ext_cap_hdr_version(DWORD hdr) {
    return (hdr >> 16) & 0xFu;
}

WASM_EXPORT DWORD pcie_ext_cap_hdr_next(DWORD hdr) {
    return (hdr >> 20) & 0xFFCu;
}

WASM_EXPORT DWORD pcie_ext_cap_hdr_encode(
    BYTE *out_buf,
    DWORD out_cap,
    DWORD cap_id,
    DWORD version,
    DWORD next_offset
) {
    if (out_buf == NULL || out_cap < 4u) {
        return 0u;
    }
    wr_le32(out_buf, pcie_ext_cap_hdr_pack(cap_id, version, next_offset));
    return 4u;
}

WASM_EXPORT DWORD pcie_ext_cap_hdr_decode(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < 4u) {
        return 0u;
    }
    return rd_le32(buf);
}

/*
 * Walk standard PCI capability list starting from cfg[0x34].
 * Returns offset of matching cap_id, or 0 if not found.
 */
WASM_EXPORT DWORD pci_cap_find(const BYTE *cfg, DWORD cfg_len, DWORD target_id) {
    DWORD off;
    DWORD steps = 0u;

    if (cfg == NULL || cfg_len < 0x40u) {
        return 0u;
    }
    /* Check Status register bit 4 (Capabilities List). */
    if ((rd_le16(cfg + 0x06u) & 0x0010u) == 0u) {
        return 0u;
    }

    off = (DWORD)(cfg[0x34u] & 0xFCu);
    while (off >= 0x40u && (off + 2u) <= cfg_len && steps < 48u) {
        if ((DWORD)cfg[off] == (target_id & 0xFFu)) {
            return off;
        }
        off = (DWORD)(cfg[off + 1u] & 0xFCu);
        steps++;
    }
    return 0u;
}

/*
 * Walk PCIe Extended Capability list starting at config offset 0x100.
 * Returns offset of matching 16-bit cap_id, or 0 if not found.
 */
WASM_EXPORT DWORD pcie_ext_cap_find(const BYTE *cfg, DWORD cfg_len, DWORD target_id) {
    DWORD off = PCIE_EXT_CAP_BASE_OFFSET;
    DWORD steps = 0u;

    if (cfg == NULL || cfg_len < (PCIE_EXT_CAP_BASE_OFFSET + 4u)) {
        return 0u;
    }

    while (off >= PCIE_EXT_CAP_BASE_OFFSET && (off + 4u) <= cfg_len && steps < 96u) {
        DWORD hdr = rd_le32(cfg + off);
        DWORD id = pcie_ext_cap_hdr_id(hdr);
        DWORD next;

        if (hdr == 0u || hdr == 0xFFFFFFFFu) {
            return 0u;
        }
        if (id == (target_id & 0xFFFFu)) {
            return off;
        }
        next = pcie_ext_cap_hdr_next(hdr);
        if (next == 0u || next == off || next > PCIE_EXT_CAP_MAX_OFFSET) {
            return 0u;
        }
        off = next;
        steps++;
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* AER Extended Capability (ID 0x0001)                                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD aer_adv_cap_pack(
    DWORD first_err_ptr,
    DWORD ecrc_gen_cap,
    DWORD ecrc_gen_en,
    DWORD ecrc_chk_cap,
    DWORD ecrc_chk_en,
    DWORD tlp_prefix_log
) {
    DWORD v = first_err_ptr & AER_CAP_FIRST_ERR_MASK;
    if (ecrc_gen_cap != 0u)   v |= AER_CAP_ECRC_GEN_CAP;
    if (ecrc_gen_en != 0u)    v |= AER_CAP_ECRC_GEN_EN;
    if (ecrc_chk_cap != 0u)   v |= AER_CAP_ECRC_CHK_CAP;
    if (ecrc_chk_en != 0u)    v |= AER_CAP_ECRC_CHK_EN;
    if (tlp_prefix_log != 0u) v |= AER_CAP_TLP_PREFIX_LOG;
    return v;
}

WASM_EXPORT DWORD aer_adv_cap_first_err(DWORD reg) {
    return reg & AER_CAP_FIRST_ERR_MASK;
}

WASM_EXPORT DWORD aer_adv_cap_ecrc_gen_cap(DWORD reg) {
    return (reg & AER_CAP_ECRC_GEN_CAP) ? 1u : 0u;
}

WASM_EXPORT DWORD aer_adv_cap_ecrc_gen_en(DWORD reg) {
    return (reg & AER_CAP_ECRC_GEN_EN) ? 1u : 0u;
}

WASM_EXPORT DWORD aer_adv_cap_ecrc_chk_cap(DWORD reg) {
    return (reg & AER_CAP_ECRC_CHK_CAP) ? 1u : 0u;
}

WASM_EXPORT DWORD aer_adv_cap_ecrc_chk_en(DWORD reg) {
    return (reg & AER_CAP_ECRC_CHK_EN) ? 1u : 0u;
}

WASM_EXPORT DWORD aer_adv_cap_tlp_prefix_log(DWORD reg) {
    return (reg & AER_CAP_TLP_PREFIX_LOG) ? 1u : 0u;
}

WASM_EXPORT DWORD aer_root_err_cmd_pack(DWORD cor_en, DWORD nonfatal_en, DWORD fatal_en) {
    DWORD v = 0u;
    if (cor_en != 0u)      v |= AER_ROOT_CMD_COR_EN;
    if (nonfatal_en != 0u) v |= AER_ROOT_CMD_NONFATAL_EN;
    if (fatal_en != 0u)    v |= AER_ROOT_CMD_FATAL_EN;
    return v;
}

WASM_EXPORT DWORD aer_root_err_status_pack(
    DWORD cor_rcv,
    DWORD multi_cor_rcv,
    DWORD fnf_rcv,
    DWORD multi_fnf_rcv,
    DWORD first_fatal,
    DWORD nonfatal_rcv,
    DWORD fatal_rcv,
    DWORD msg_num
) {
    DWORD v = 0u;
    if (cor_rcv != 0u)       v |= AER_ROOT_STS_COR_RCV;
    if (multi_cor_rcv != 0u) v |= AER_ROOT_STS_MULTI_COR_RCV;
    if (fnf_rcv != 0u)       v |= AER_ROOT_STS_FNF_RCV;
    if (multi_fnf_rcv != 0u) v |= AER_ROOT_STS_MULTI_FNF_RCV;
    if (first_fatal != 0u)   v |= AER_ROOT_STS_FIRST_FATAL;
    if (nonfatal_rcv != 0u)  v |= AER_ROOT_STS_NONFATAL_RCV;
    if (fatal_rcv != 0u)     v |= AER_ROOT_STS_FATAL_RCV;
    v |= (msg_num & 0x1Fu) << AER_ROOT_STS_MSG_NUM_SHIFT;
    return v;
}

WASM_EXPORT DWORD aer_root_err_status_msg_num(DWORD reg) {
    return (reg & AER_ROOT_STS_MSG_NUM_MASK) >> AER_ROOT_STS_MSG_NUM_SHIFT;
}

WASM_EXPORT DWORD aer_err_src_id_pack(DWORD cor_src_id, DWORD fnf_src_id) {
    return (cor_src_id & 0xFFFFu) | ((fnf_src_id & 0xFFFFu) << 16);
}

WASM_EXPORT DWORD aer_err_src_id_cor(DWORD reg) {
    return reg & 0xFFFFu;
}

WASM_EXPORT DWORD aer_err_src_id_fnf(DWORD reg) {
    return (reg >> 16) & 0xFFFFu;
}

/*
 * Return lowest set uncorrectable error bit index (0..31), or 0xFFFFFFFF if none.
 */
WASM_EXPORT DWORD aer_first_error_from_status(DWORD uncorr_status, DWORD uncorr_mask) {
    DWORD active = uncorr_status & ~uncorr_mask;
    DWORD i;
    if (active == 0u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < 32u; i++) {
        if ((active & (1u << i)) != 0u) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/*
 * Return severity summary for unmasked uncorrectable errors:
 *   0 = none, 1 = non-fatal only, 2 = fatal present.
 */
WASM_EXPORT DWORD aer_classify_uncorr(
    DWORD uncorr_status,
    DWORD uncorr_mask,
    DWORD uncorr_severity
) {
    DWORD active = uncorr_status & ~uncorr_mask;
    if (active == 0u) {
        return 0u;
    }
    if ((active & uncorr_severity) != 0u) {
        return 2u;
    }
    return 1u;
}

/*
 * Encode AER extended capability (endpoint 44 bytes or root port 56 bytes).
 * Returns encoded size on success, 0 on error.
 */
WASM_EXPORT DWORD aer_encode(
    BYTE *out_buf,
    DWORD out_cap,
    DWORD version,
    DWORD next_offset,
    DWORD uncorr_status,
    DWORD uncorr_mask,
    DWORD uncorr_severity,
    DWORD corr_status,
    DWORD corr_mask,
    DWORD adv_cap_ctrl,
    DWORD hdr_log0,
    DWORD hdr_log1,
    DWORD hdr_log2,
    DWORD hdr_log3,
    DWORD include_root,
    DWORD root_err_cmd,
    DWORD root_err_status,
    DWORD err_src_id
) {
    DWORD size = (include_root != 0u) ? AER_SIZE_ROOT_PORT : AER_SIZE_ENDPOINT;
    DWORD ext_hdr;

    if (out_buf == NULL || out_cap < size) {
        return 0u;
    }

    zero_bytes(out_buf, size);
    ext_hdr = pcie_ext_cap_hdr_pack(PCIE_EXT_CAP_ID_AER, version, next_offset);

    wr_le32(out_buf + AER_OFF_HDR,             ext_hdr);
    wr_le32(out_buf + AER_OFF_UNCORR_STATUS,   uncorr_status);
    wr_le32(out_buf + AER_OFF_UNCORR_MASK,     uncorr_mask);
    wr_le32(out_buf + AER_OFF_UNCORR_SEVERITY, uncorr_severity);
    wr_le32(out_buf + AER_OFF_CORR_STATUS,     corr_status);
    wr_le32(out_buf + AER_OFF_CORR_MASK,       corr_mask);
    wr_le32(out_buf + AER_OFF_ADV_CAP_CTRL,    adv_cap_ctrl);
    wr_le32(out_buf + AER_OFF_HEADER_LOG + 0u,  hdr_log0);
    wr_le32(out_buf + AER_OFF_HEADER_LOG + 4u,  hdr_log1);
    wr_le32(out_buf + AER_OFF_HEADER_LOG + 8u,  hdr_log2);
    wr_le32(out_buf + AER_OFF_HEADER_LOG + 12u, hdr_log3);

    if (include_root != 0u) {
        wr_le32(out_buf + AER_OFF_ROOT_ERR_CMD,    root_err_cmd);
        wr_le32(out_buf + AER_OFF_ROOT_ERR_STATUS, root_err_status);
        wr_le32(out_buf + AER_OFF_ERR_SRC_ID,      err_src_id);
    }

    return size;
}

/*
 * Decode AER extended capability into internal g_aer_cap slot.
 * Accepts endpoint (44 bytes) or root port (56+ bytes).
 */
WASM_EXPORT DWORD aer_decode(const BYTE *buf, DWORD len) {
    DWORD hdr;

    if (buf == NULL) {
        return PCIE_ERR_NULL;
    }
    if (len < AER_SIZE_ENDPOINT) {
        return PCIE_ERR_SMALL;
    }

    hdr = rd_le32(buf + AER_OFF_HDR);
    if (pcie_ext_cap_hdr_id(hdr) != PCIE_EXT_CAP_ID_AER) {
        return PCIE_ERR_BAD_ID;
    }

    g_aer_cap.ext_hdr         = hdr;
    g_aer_cap.uncorr_status   = rd_le32(buf + AER_OFF_UNCORR_STATUS);
    g_aer_cap.uncorr_mask     = rd_le32(buf + AER_OFF_UNCORR_MASK);
    g_aer_cap.uncorr_severity = rd_le32(buf + AER_OFF_UNCORR_SEVERITY);
    g_aer_cap.corr_status     = rd_le32(buf + AER_OFF_CORR_STATUS);
    g_aer_cap.corr_mask       = rd_le32(buf + AER_OFF_CORR_MASK);
    g_aer_cap.adv_cap_ctrl    = rd_le32(buf + AER_OFF_ADV_CAP_CTRL);
    g_aer_cap.header_log[0]   = rd_le32(buf + AER_OFF_HEADER_LOG + 0u);
    g_aer_cap.header_log[1]   = rd_le32(buf + AER_OFF_HEADER_LOG + 4u);
    g_aer_cap.header_log[2]   = rd_le32(buf + AER_OFF_HEADER_LOG + 8u);
    g_aer_cap.header_log[3]   = rd_le32(buf + AER_OFF_HEADER_LOG + 12u);

    if (len >= AER_SIZE_ROOT_PORT) {
        g_aer_cap.has_root_regs   = 1u;
        g_aer_cap.root_err_cmd    = rd_le32(buf + AER_OFF_ROOT_ERR_CMD);
        g_aer_cap.root_err_status = rd_le32(buf + AER_OFF_ROOT_ERR_STATUS);
        g_aer_cap.err_src_id      = rd_le32(buf + AER_OFF_ERR_SRC_ID);
    } else {
        g_aer_cap.has_root_regs   = 0u;
        g_aer_cap.root_err_cmd    = 0u;
        g_aer_cap.root_err_status = 0u;
        g_aer_cap.err_src_id      = 0u;
    }

    return PCIE_OK;
}

WASM_EXPORT DWORD aer_decoded_hdr(void) { return g_aer_cap.ext_hdr; }
WASM_EXPORT DWORD aer_decoded_uncorr_status(void) { return g_aer_cap.uncorr_status; }
WASM_EXPORT DWORD aer_decoded_uncorr_mask(void) { return g_aer_cap.uncorr_mask; }
WASM_EXPORT DWORD aer_decoded_uncorr_severity(void) { return g_aer_cap.uncorr_severity; }
WASM_EXPORT DWORD aer_decoded_corr_status(void) { return g_aer_cap.corr_status; }
WASM_EXPORT DWORD aer_decoded_corr_mask(void) { return g_aer_cap.corr_mask; }
WASM_EXPORT DWORD aer_decoded_adv_cap_ctrl(void) { return g_aer_cap.adv_cap_ctrl; }
WASM_EXPORT DWORD aer_decoded_hdr_log(DWORD idx) {
    if (idx >= 4u) return 0u;
    return g_aer_cap.header_log[idx];
}
WASM_EXPORT DWORD aer_decoded_has_root(void) { return g_aer_cap.has_root_regs; }
WASM_EXPORT DWORD aer_decoded_root_err_cmd(void) { return g_aer_cap.root_err_cmd; }
WASM_EXPORT DWORD aer_decoded_root_err_status(void) { return g_aer_cap.root_err_status; }
WASM_EXPORT DWORD aer_decoded_err_src_id(void) { return g_aer_cap.err_src_id; }

/* ------------------------------------------------------------------------- */
/* Built-in roundtrip self-test                                              */
/* ------------------------------------------------------------------------- */

WASM_EXPORT DWORD pcie_aer_msi_self_test(void) {
    DWORD ctrl;
    DWORD n;
    DWORD addr;
    DWORD data;
    DWORD hdr;
    DWORD off;
    BYTE pba[8];

    /* 1. MSI 32-bit no PVM */
    ctrl = msi_ctrl_pack(1u, 2u, 1u, 0u, 0u);
    if (msi_cap_size(ctrl) != MSI_SIZE_32) return 10u;
    n = msi_encode(g_test_buf, sizeof(g_test_buf), 0x70u, ctrl, 0xFEE01000u, 0u, 0x41u, 0u, 0u);
    if (n != MSI_SIZE_32) return 11u;
    if (msi_decode(g_test_buf, n) != PCIE_OK) return 12u;
    if (msi_decoded_next() != 0x70u) return 13u;
    if (msi_decoded_addr_lo() != 0xFEE01000u) return 14u;
    if (msi_decoded_data() != 0x41u) return 15u;

    /* 2. MSI 64-bit with PVM */
    ctrl = msi_ctrl_pack(1u, 5u, 4u, 1u, 1u);
    if (msi_cap_size(ctrl) != MSI_SIZE_64_PVM) return 20u;
    n = msi_encode(g_test_buf, sizeof(g_test_buf), 0xB0u, ctrl,
                   0xFEE02008u, 0x00000001u, 0x0052u, 0x00000005u, 0x00000002u);
    if (n != MSI_SIZE_64_PVM) return 21u;
    if (msi_decode(g_test_buf, n) != PCIE_OK) return 22u;
    if (msi_decoded_addr_hi() != 0x00000001u) return 23u;
    if (msi_decoded_mask() != 0x00000005u) return 24u;
    if (msi_decoded_pending() != 0x00000002u) return 25u;
    if (msi_is_vec_masked(msi_decoded_mask(), 2u) != 1u) return 26u;
    if (msi_is_vec_pending(msi_decoded_pending(), 1u) != 1u) return 27u;

    /* 3. MSI-X cap + entry + PBA */
    ctrl = msix_ctrl_pack(16u, 0u, 1u);
    if (msix_ctrl_table_size(ctrl) != 16u) return 30u;
    n = msix_encode(g_test_buf, sizeof(g_test_buf), 0xC0u, ctrl,
                    msix_bir_offset_pack(2u, 0x2000u),
                    msix_bir_offset_pack(4u, 0x1008u));
    if (n != MSIX_CAP_SIZE) return 31u;
    if (msix_decode(g_test_buf, n) != PCIE_OK) return 32u;
    if (msix_bir_offset_bir(msix_decoded_table_bir_off()) != 2u) return 33u;
    if (msix_bir_offset_off(msix_decoded_table_bir_off()) != 0x2000u) return 34u;
    if (msix_bir_offset_bir(msix_decoded_pba_bir_off()) != 4u) return 35u;
    if (msix_bir_offset_off(msix_decoded_pba_bir_off()) != 0x1008u) return 36u;

    n = msix_entry_encode(g_test_buf, sizeof(g_test_buf), 0xFEE0300Cu, 0u, 0x4060u, 1u);
    if (n != MSIX_ENTRY_SIZE) return 37u;
    if (msix_entry_decode(g_test_buf, n) != PCIE_OK) return 38u;
    if (msix_entry_is_masked(msix_entry_decoded_ctrl()) != 1u) return 39u;

    zero_bytes(pba, sizeof(pba));
    if (msix_pba_set_pending(pba, sizeof(pba), 13u, 1u) != PCIE_OK) return 40u;
    if (msix_pba_get_pending(pba, sizeof(pba), 13u) != 1u) return 41u;
    if (msix_pba_bytes(65u) != 16u) return 42u;

    /* 4. x86 LAPIC MSI addr/data */
    addr = lapic_msi_addr_pack(0x12u, 1u, 1u);
    if (lapic_msi_addr_valid(addr) != 1u) return 50u;
    if (lapic_msi_addr_dest_id(addr) != 0x12u) return 51u;
    if (lapic_msi_addr_rh(addr) != 1u) return 52u;
    if (lapic_msi_addr_dm(addr) != 1u) return 53u;
    data = lapic_msi_data_pack(0x45u, LAPIC_DMODE_LOWEST_PRI, 1u, 1u);
    if (lapic_msi_data_vector(data) != 0x45u) return 54u;
    if (lapic_msi_data_delivery_mode(data) != LAPIC_DMODE_LOWEST_PRI) return 55u;
    if (lapic_msi_data_level(data) != 1u) return 56u;
    if (lapic_msi_data_trigger(data) != 1u) return 57u;

    /* 5. Extended cap header + walk */
    hdr = pcie_ext_cap_hdr_pack(PCIE_EXT_CAP_ID_AER, 2u, 0x148u);
    if (pcie_ext_cap_hdr_id(hdr) != PCIE_EXT_CAP_ID_AER) return 60u;
    if (pcie_ext_cap_hdr_version(hdr) != 2u) return 61u;
    if (pcie_ext_cap_hdr_next(hdr) != 0x148u) return 62u;

    zero_bytes(g_test_cfg, sizeof(g_test_cfg));
    wr_le32(g_test_cfg + 0x100u, pcie_ext_cap_hdr_pack(0x0002u, 1u, 0x140u));
    n = aer_encode(g_test_cfg + 0x140u, sizeof(g_test_cfg) - 0x140u,
                   2u, 0u,
                   AER_UNC_COMP_TIME | AER_UNC_ECRC,
                   AER_UNC_ECRC,
                   AER_UNC_MALF_TLP,
                   AER_COR_BAD_TLP,
                   0u,
                   aer_adv_cap_pack(14u, 1u, 1u, 1u, 0u, 1u),
                   0x11111111u, 0x22222222u, 0x33333333u, 0x44444444u,
                   1u,
                   aer_root_err_cmd_pack(1u, 1u, 1u),
                   aer_root_err_status_pack(1u, 0u, 1u, 0u, 0u, 1u, 0u, 3u),
                   aer_err_src_id_pack(0x0100u, 0x0208u));
    if (n != AER_SIZE_ROOT_PORT) return 63u;
    off = pcie_ext_cap_find(g_test_cfg, sizeof(g_test_cfg), PCIE_EXT_CAP_ID_AER);
    if (off != 0x140u) return 64u;
    if (aer_decode(g_test_cfg + off, n) != PCIE_OK) return 65u;
    if (aer_adv_cap_first_err(aer_decoded_adv_cap_ctrl()) != 14u) return 66u;
    if (aer_adv_cap_ecrc_gen_en(aer_decoded_adv_cap_ctrl()) != 1u) return 67u;
    if (aer_root_err_status_msg_num(aer_decoded_root_err_status()) != 3u) return 68u;
    if (aer_err_src_id_cor(aer_decoded_err_src_id()) != 0x0100u) return 69u;
    if (aer_err_src_id_fnf(aer_decoded_err_src_id()) != 0x0208u) return 70u;
    if (aer_first_error_from_status(aer_decoded_uncorr_status(), aer_decoded_uncorr_mask()) != 14u) return 71u;
    if (aer_classify_uncorr(aer_decoded_uncorr_status(), aer_decoded_uncorr_mask(), aer_decoded_uncorr_severity()) != 1u) return 72u;

    return 0u;
}
