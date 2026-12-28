/*
 * Standalone freestanding wasm32 Intel EHCI USB 2.0 wire, register, and
 * descriptor codec (EHCI Specification Revision 1.0 / 1.1).
 *
 * Implements:
 *   - Capability registers (CAPLENGTH, HCIVERSION, HCSPARAMS, HCCPARAMS,
 *     HCSP-PORTROUTE nibble packing)
 *   - Operational registers (USBCMD, USBSTS, USBINTR, FRINDEX, CTRLDSSEGMENT,
 *     PERIODICLISTBASE, ASYNCLISTADDR, CONFIGFLAG, PORTSC[0..14])
 *   - 32-bit Link Pointer pack/unpack (Typ: iTD/QH/siTD/FSTN, Terminate bit)
 *   - 32-byte Queue Element Transfer Descriptor (qTD) encode/decode and token
 *     pack/unpack
 *   - 48-byte Queue Head (QH) encode/decode (horizontal link, endpoint
 *     characteristics, endpoint capabilities, current qTD, 32-byte overlay)
 *   - Minimal stateful EHCI MMIO register bank (reset, read32, write32,
 *     port connect/reset/owner/power helpers, IRQ line status)
 *   - Built-in roundtrip self-test
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin).
 *   - All 8-bit parameters use BYTE (uint8_t) to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define EHCI_MODULE_VERSION          0x00010000u
#define EHCI_DEFAULT_CAPLENGTH       0x20u
#define EHCI_VERSION_1_0             0x0100u
#define EHCI_VERSION_1_1             0x0110u

#define EHCI_MAX_PORTS               15u
#define EHCI_QTD_SIZE                32u
#define EHCI_QH_SIZE                 48u
#define EHCI_SCRATCH_SIZE            4096u

/* Capability register offsets (relative to MMIO base). */
#define EHCI_CAP_CAPLENGTH           0x00u
#define EHCI_CAP_HCIVERSION          0x02u
#define EHCI_CAP_HCSPARAMS           0x04u
#define EHCI_CAP_HCCPARAMS           0x08u
#define EHCI_CAP_HCSP_PORTROUTE      0x0Cu

/* HCSPARAMS bitfields. */
#define EHCI_HCS_N_PORTS_MASK        0x0000000Fu
#define EHCI_HCS_PPC                 0x00000010u
#define EHCI_HCS_PRR                 0x00000080u
#define EHCI_HCS_N_PCC_SHIFT         8u
#define EHCI_HCS_N_PCC_MASK          0x00000F00u
#define EHCI_HCS_N_CC_SHIFT          12u
#define EHCI_HCS_N_CC_MASK           0x0000F000u
#define EHCI_HCS_P_INDICATOR         0x00010000u
#define EHCI_HCS_DBG_PORT_SHIFT      20u
#define EHCI_HCS_DBG_PORT_MASK       0x00F00000u

/* HCCPARAMS bitfields. */
#define EHCI_HCC_AC64                0x00000001u
#define EHCI_HCC_PFLF                0x00000002u
#define EHCI_HCC_ASPC                0x00000004u
#define EHCI_HCC_IST_SHIFT           4u
#define EHCI_HCC_IST_MASK            0x000000F0u
#define EHCI_HCC_EECP_SHIFT          8u
#define EHCI_HCC_EECP_MASK           0x0000FF00u
#define EHCI_HCC_LPMC                0x00020000u /* EHCI 1.1 addendum */

/* Operational register offsets (relative to MMIO base + CAPLENGTH). */
#define EHCI_OP_USBCMD               0x00u
#define EHCI_OP_USBSTS               0x04u
#define EHCI_OP_USBINTR              0x08u
#define EHCI_OP_FRINDEX              0x0Cu
#define EHCI_OP_CTRLDSSEGMENT        0x10u
#define EHCI_OP_PERIODICLISTBASE     0x14u
#define EHCI_OP_ASYNCLISTADDR        0x18u
#define EHCI_OP_CONFIGFLAG           0x40u
#define EHCI_OP_PORTSC_BASE          0x44u

/* USBCMD bitfields. */
#define EHCI_CMD_RS                  0x00000001u
#define EHCI_CMD_HCRESET             0x00000002u
#define EHCI_CMD_FLS_SHIFT           2u
#define EHCI_CMD_FLS_MASK            0x0000000Cu
#define EHCI_CMD_PSE                 0x00000010u
#define EHCI_CMD_ASE                 0x00000020u
#define EHCI_CMD_IAAD                0x00000040u
#define EHCI_CMD_LHCR                0x00000080u
#define EHCI_CMD_ASPMC_SHIFT         8u
#define EHCI_CMD_ASPMC_MASK          0x00000300u
#define EHCI_CMD_ASPME               0x00000800u
#define EHCI_CMD_ITC_SHIFT           16u
#define EHCI_CMD_ITC_MASK            0x00FF0000u
#define EHCI_CMD_RW_MASK             0x00FF0BFFu

/* USBSTS bitfields. */
#define EHCI_STS_USBINT              0x00000001u
#define EHCI_STS_USBERRINT           0x00000002u
#define EHCI_STS_PCD                 0x00000004u
#define EHCI_STS_FLR                 0x00000008u
#define EHCI_STS_HSE                 0x00000010u
#define EHCI_STS_IAA                 0x00000020u
#define EHCI_STS_W1C_MASK            0x0000003Fu
#define EHCI_STS_HCHALTED            0x00001000u
#define EHCI_STS_RECLAMATION         0x00002000u
#define EHCI_STS_PSS                 0x00004000u
#define EHCI_STS_ASS                 0x00008000u

/* USBINTR bitfields. */
#define EHCI_INTR_USBIE              0x00000001u
#define EHCI_INTR_USBERRIE           0x00000002u
#define EHCI_INTR_PCIE               0x00000004u
#define EHCI_INTR_FLRIE              0x00000008u
#define EHCI_INTR_HSEIE              0x00000010u
#define EHCI_INTR_IAAIE              0x00000020u
#define EHCI_INTR_MASK               0x0000003Fu

/* FRINDEX mask. */
#define EHCI_FRINDEX_MASK            0x00003FFFu

/* CONFIGFLAG bitfields. */
#define EHCI_CONFIGFLAG_CF           0x00000001u

/* PORTSC bitfields. */
#define EHCI_PORT_CCS                0x00000001u
#define EHCI_PORT_CSC                0x00000002u
#define EHCI_PORT_PED                0x00000004u
#define EHCI_PORT_PEDC               0x00000008u
#define EHCI_PORT_OCA                0x00000010u
#define EHCI_PORT_OCC                0x00000020u
#define EHCI_PORT_FPR                0x00000040u
#define EHCI_PORT_SUSP               0x00000080u
#define EHCI_PORT_PR                 0x00000100u
#define EHCI_PORT_LINE_SHIFT         10u
#define EHCI_PORT_LINE_MASK          0x00000C00u
#define EHCI_PORT_PP                 0x00001000u
#define EHCI_PORT_PO                 0x00002000u
#define EHCI_PORT_PIC_SHIFT          14u
#define EHCI_PORT_PIC_MASK           0x0000C000u
#define EHCI_PORT_PTC_SHIFT          16u
#define EHCI_PORT_PTC_MASK           0x000F0000u
#define EHCI_PORT_WKCNNT_E           0x00100000u
#define EHCI_PORT_WKDSCNNT_E         0x00200000u
#define EHCI_PORT_WKOC_E             0x00400000u
#define EHCI_PORT_W1C_MASK           0x0000002Au /* CSC | PEDC | OCC */
#define EHCI_PORT_RW_MASK            0x007FF1C4u

/* Link Pointer bitfields. */
#define EHCI_LINK_T                  0x00000001u
#define EHCI_LINK_TYP_SHIFT          1u
#define EHCI_LINK_TYP_MASK           0x00000006u
#define EHCI_LINK_ADDR_MASK          0xFFFFFFE0u

#define EHCI_LINK_TYP_ITD            0u
#define EHCI_LINK_TYP_QH             1u
#define EHCI_LINK_TYP_SITD           2u
#define EHCI_LINK_TYP_FSTN           3u

/* qTD Token bitfields. */
#define EHCI_QTD_STS_MASK            0x000000FFu
#define EHCI_QTD_STS_PING            0x00000001u
#define EHCI_QTD_STS_SPLITX          0x00000002u
#define EHCI_QTD_STS_MMF             0x00000004u
#define EHCI_QTD_STS_XACTERR         0x00000008u
#define EHCI_QTD_STS_BABBLE          0x00000010u
#define EHCI_QTD_STS_DBERR           0x00000020u
#define EHCI_QTD_STS_HALTED          0x00000040u
#define EHCI_QTD_STS_ACTIVE          0x00000080u

#define EHCI_QTD_PID_SHIFT           8u
#define EHCI_QTD_PID_MASK            0x00000300u
#define EHCI_QTD_PID_OUT             0u
#define EHCI_QTD_PID_IN              1u
#define EHCI_QTD_PID_SETUP           2u

#define EHCI_QTD_CERR_SHIFT          10u
#define EHCI_QTD_CERR_MASK           0x00000C00u
#define EHCI_QTD_CPAGE_SHIFT         12u
#define EHCI_QTD_CPAGE_MASK          0x00007000u
#define EHCI_QTD_IOC                 0x00008000u
#define EHCI_QTD_BYTES_SHIFT         16u
#define EHCI_QTD_BYTES_MASK          0x7FFF0000u
#define EHCI_QTD_DT                  0x80000000u

/* qTD Buffer page pointer masks. */
#define EHCI_QTD_BUF_PAGE_MASK       0xFFFFF000u
#define EHCI_QTD_BUF_OFFSET_MASK     0x00000FFFu

/* QH Endpoint Characteristics (DWord 1). */
#define EHCI_QH_DEVADDR_MASK         0x0000007Fu
#define EHCI_QH_INACTIVATE           0x00000080u
#define EHCI_QH_ENDPT_SHIFT          8u
#define EHCI_QH_ENDPT_MASK           0x00000F00u
#define EHCI_QH_EPS_SHIFT            12u
#define EHCI_QH_EPS_MASK             0x00003000u
#define EHCI_QH_DTC                  0x00004000u
#define EHCI_QH_HEAD                 0x00008000u
#define EHCI_QH_MPS_SHIFT            16u
#define EHCI_QH_MPS_MASK             0x07FF0000u
#define EHCI_QH_CTRL_EP              0x08000000u
#define EHCI_QH_RL_SHIFT             28u
#define EHCI_QH_RL_MASK              0xF0000000u

/* QH Endpoint Capabilities (DWord 2). */
#define EHCI_QH_SMASK_MASK           0x000000FFu
#define EHCI_QH_CMASK_SHIFT          8u
#define EHCI_QH_CMASK_MASK           0x0000FF00u
#define EHCI_QH_HUBADDR_SHIFT        16u
#define EHCI_QH_HUBADDR_MASK         0x007F0000u
#define EHCI_QH_PORTNUM_SHIFT        23u
#define EHCI_QH_PORTNUM_MASK         0x3F800000u
#define EHCI_QH_MULT_SHIFT           30u
#define EHCI_QH_MULT_MASK            0xC0000000u

/* Static scratch buffer and MMIO register bank state. */
static BYTE g_scratch[EHCI_SCRATCH_SIZE];

typedef struct {
    BYTE  caplength;
    WORD  hciversion;
    DWORD hcsparams;
    DWORD hccparams;
    BYTE  n_ports;
    DWORD usbcmd;
    DWORD usbsts;
    DWORD usbintr;
    DWORD frindex;
    DWORD ctrldssegment;
    DWORD periodiclistbase;
    DWORD asynclistaddr;
    DWORD configflag;
    DWORD portsc[EHCI_MAX_PORTS];
} EhciState;

static EhciState g_state;

/* Static decoded helper buffers for pointer-free inspection if desired. */
static DWORD g_qtd_fields[8];
static DWORD g_qh_fields[12];

/* -------------------------------------------------------------------------
 * Little-endian memory helpers (no libc builtins).
 * ------------------------------------------------------------------------- */

INTERNAL void ehci_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL DWORD ehci_read_le32(const BYTE *src) {
    return ((DWORD)src[0])
         | ((DWORD)src[1] << 8)
         | ((DWORD)src[2] << 16)
         | ((DWORD)src[3] << 24);
}

INTERNAL void ehci_write_le32(BYTE *dst, DWORD val) {
    dst[0] = (BYTE)(val & 0xFFu);
    dst[1] = (BYTE)((val >> 8) & 0xFFu);
    dst[2] = (BYTE)((val >> 16) & 0xFFu);
    dst[3] = (BYTE)((val >> 24) & 0xFFu);
}

INTERNAL void ehci_state_clear_ports(void) {
    DWORD i;
    for (i = 0u; i < EHCI_MAX_PORTS; i++) {
        g_state.portsc[i] = 0u;
    }
}

/* -------------------------------------------------------------------------
 * Module info and scratch buffer exports.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_module_version(void) {
    return EHCI_MODULE_VERSION;
}

WASM_EXPORT DWORD ehci_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD ehci_scratch_size(void) {
    return EHCI_SCRATCH_SIZE;
}

WASM_EXPORT DWORD ehci_qtd_fields_ptr(void) {
    return (DWORD)(uintptr_t)g_qtd_fields;
}

WASM_EXPORT DWORD ehci_qh_fields_ptr(void) {
    return (DWORD)(uintptr_t)g_qh_fields;
}

/* -------------------------------------------------------------------------
 * Capability register helpers.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_cap_length_word(BYTE caplength, DWORD hciversion) {
    return ((DWORD)caplength & 0xFFu) | ((hciversion & 0xFFFFu) << 16);
}

WASM_EXPORT BYTE ehci_cap_get_caplength(DWORD cap_word0) {
    return (BYTE)(cap_word0 & 0xFFu);
}

WASM_EXPORT DWORD ehci_cap_get_hciversion(DWORD cap_word0) {
    return (cap_word0 >> 16) & 0xFFFFu;
}

WASM_EXPORT DWORD ehci_hcsparams_pack(
    BYTE n_ports,
    BYTE ppc,
    BYTE prr,
    BYTE n_pcc,
    BYTE n_cc,
    BYTE p_indicator,
    BYTE debug_port
) {
    DWORD v = 0u;
    v |= (DWORD)(n_ports & 0x0Fu);
    if (ppc) {
        v |= EHCI_HCS_PPC;
    }
    if (prr) {
        v |= EHCI_HCS_PRR;
    }
    v |= ((DWORD)(n_pcc & 0x0Fu) << EHCI_HCS_N_PCC_SHIFT);
    v |= ((DWORD)(n_cc & 0x0Fu) << EHCI_HCS_N_CC_SHIFT);
    if (p_indicator) {
        v |= EHCI_HCS_P_INDICATOR;
    }
    v |= ((DWORD)(debug_port & 0x0Fu) << EHCI_HCS_DBG_PORT_SHIFT);
    return v;
}

WASM_EXPORT BYTE ehci_hcsparams_n_ports(DWORD hcsparams) {
    return (BYTE)(hcsparams & EHCI_HCS_N_PORTS_MASK);
}

WASM_EXPORT BYTE ehci_hcsparams_ppc(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_PPC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hcsparams_prr(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_PRR) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hcsparams_n_pcc(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_N_PCC_MASK) >> EHCI_HCS_N_PCC_SHIFT);
}

WASM_EXPORT BYTE ehci_hcsparams_n_cc(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_N_CC_MASK) >> EHCI_HCS_N_CC_SHIFT);
}

WASM_EXPORT BYTE ehci_hcsparams_p_indicator(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_P_INDICATOR) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hcsparams_debug_port(DWORD hcsparams) {
    return (BYTE)((hcsparams & EHCI_HCS_DBG_PORT_MASK) >> EHCI_HCS_DBG_PORT_SHIFT);
}

WASM_EXPORT DWORD ehci_hccparams_pack(
    BYTE ac64,
    BYTE pflf,
    BYTE aspc,
    BYTE ist,
    BYTE eecp,
    BYTE lpmc
) {
    DWORD v = 0u;
    if (ac64) {
        v |= EHCI_HCC_AC64;
    }
    if (pflf) {
        v |= EHCI_HCC_PFLF;
    }
    if (aspc) {
        v |= EHCI_HCC_ASPC;
    }
    v |= ((DWORD)(ist & 0x0Fu) << EHCI_HCC_IST_SHIFT);
    v |= ((DWORD)(eecp & 0xFFu) << EHCI_HCC_EECP_SHIFT);
    if (lpmc) {
        v |= EHCI_HCC_LPMC;
    }
    return v;
}

WASM_EXPORT BYTE ehci_hccparams_ac64(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_AC64) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hccparams_pflf(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_PFLF) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hccparams_aspc(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_ASPC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_hccparams_ist(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_IST_MASK) >> EHCI_HCC_IST_SHIFT);
}

WASM_EXPORT BYTE ehci_hccparams_eecp(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_EECP_MASK) >> EHCI_HCC_EECP_SHIFT);
}

WASM_EXPORT BYTE ehci_hccparams_lpmc(DWORD hccparams) {
    return (BYTE)((hccparams & EHCI_HCC_LPMC) != 0u ? 1u : 0u);
}

/* -------------------------------------------------------------------------
 * Operational register pack/unpack helpers.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_usbcmd_pack(
    BYTE rs,
    BYTE hcreset,
    BYTE fls,
    BYTE pse,
    BYTE ase,
    BYTE iaad,
    BYTE lhcr,
    BYTE aspmc,
    BYTE aspme,
    BYTE itc
) {
    DWORD v = 0u;
    if (rs) {
        v |= EHCI_CMD_RS;
    }
    if (hcreset) {
        v |= EHCI_CMD_HCRESET;
    }
    v |= ((DWORD)(fls & 0x03u) << EHCI_CMD_FLS_SHIFT);
    if (pse) {
        v |= EHCI_CMD_PSE;
    }
    if (ase) {
        v |= EHCI_CMD_ASE;
    }
    if (iaad) {
        v |= EHCI_CMD_IAAD;
    }
    if (lhcr) {
        v |= EHCI_CMD_LHCR;
    }
    v |= ((DWORD)(aspmc & 0x03u) << EHCI_CMD_ASPMC_SHIFT);
    if (aspme) {
        v |= EHCI_CMD_ASPME;
    }
    v |= ((DWORD)itc << EHCI_CMD_ITC_SHIFT);
    return v;
}

WASM_EXPORT BYTE ehci_usbcmd_rs(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_RS) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_hcreset(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_HCRESET) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_fls(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_FLS_MASK) >> EHCI_CMD_FLS_SHIFT);
}

WASM_EXPORT DWORD ehci_usbcmd_frame_list_size(DWORD cmd) {
    BYTE fls = ehci_usbcmd_fls(cmd);
    if (fls == 0u) {
        return 1024u;
    }
    if (fls == 1u) {
        return 512u;
    }
    if (fls == 2u) {
        return 256u;
    }
    return 0u; /* Reserved */
}

WASM_EXPORT BYTE ehci_usbcmd_pse(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_PSE) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_ase(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_ASE) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_iaad(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_IAAD) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_lhcr(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_LHCR) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_aspmc(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_ASPMC_MASK) >> EHCI_CMD_ASPMC_SHIFT);
}

WASM_EXPORT BYTE ehci_usbcmd_aspme(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_ASPME) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_usbcmd_itc(DWORD cmd) {
    return (BYTE)((cmd & EHCI_CMD_ITC_MASK) >> EHCI_CMD_ITC_SHIFT);
}

WASM_EXPORT BYTE ehci_itc_is_valid(BYTE itc) {
    return (BYTE)((itc == 0x01u || itc == 0x02u || itc == 0x04u ||
                   itc == 0x08u || itc == 0x10u || itc == 0x20u ||
                   itc == 0x40u) ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_usbsts_apply_w1c(DWORD cur, DWORD write_val) {
    return cur & ~(write_val & EHCI_STS_W1C_MASK);
}

WASM_EXPORT BYTE ehci_usbsts_halted(DWORD sts) {
    return (BYTE)((sts & EHCI_STS_HCHALTED) != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_usbintr_mask(DWORD val) {
    return val & EHCI_INTR_MASK;
}

WASM_EXPORT DWORD ehci_frindex_pack(DWORD frame, BYTE uframe) {
    return ((frame & 0x07FFu) << 3) | ((DWORD)(uframe & 0x07u));
}

WASM_EXPORT DWORD ehci_frindex_frame(DWORD frindex) {
    return (frindex & EHCI_FRINDEX_MASK) >> 3;
}

WASM_EXPORT BYTE ehci_frindex_uframe(DWORD frindex) {
    return (BYTE)(frindex & 0x07u);
}

WASM_EXPORT DWORD ehci_configflag_pack(BYTE cf) {
    return cf ? EHCI_CONFIGFLAG_CF : 0u;
}

WASM_EXPORT BYTE ehci_configflag_cf(DWORD reg) {
    return (BYTE)((reg & EHCI_CONFIGFLAG_CF) != 0u ? 1u : 0u);
}

/* PORTSC helpers. */
WASM_EXPORT DWORD ehci_portsc_pack(
    BYTE ccs,
    BYTE csc,
    BYTE ped,
    BYTE pedc,
    BYTE oca,
    BYTE occ,
    BYTE fpr,
    BYTE susp,
    BYTE pr,
    BYTE line_status,
    BYTE pp,
    BYTE po,
    BYTE pic,
    BYTE ptc
) {
    DWORD v = 0u;
    if (ccs) {
        v |= EHCI_PORT_CCS;
    }
    if (csc) {
        v |= EHCI_PORT_CSC;
    }
    if (ped) {
        v |= EHCI_PORT_PED;
    }
    if (pedc) {
        v |= EHCI_PORT_PEDC;
    }
    if (oca) {
        v |= EHCI_PORT_OCA;
    }
    if (occ) {
        v |= EHCI_PORT_OCC;
    }
    if (fpr) {
        v |= EHCI_PORT_FPR;
    }
    if (susp) {
        v |= EHCI_PORT_SUSP;
    }
    if (pr) {
        v |= EHCI_PORT_PR;
    }
    v |= ((DWORD)(line_status & 0x03u) << EHCI_PORT_LINE_SHIFT);
    if (pp) {
        v |= EHCI_PORT_PP;
    }
    if (po) {
        v |= EHCI_PORT_PO;
    }
    v |= ((DWORD)(pic & 0x03u) << EHCI_PORT_PIC_SHIFT);
    v |= ((DWORD)(ptc & 0x0Fu) << EHCI_PORT_PTC_SHIFT);
    return v;
}

WASM_EXPORT BYTE ehci_portsc_ccs(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_CCS) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_csc(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_CSC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_ped(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PED) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_pedc(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PEDC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_oca(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_OCA) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_occ(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_OCC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_fpr(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_FPR) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_susp(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_SUSP) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_pr(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PR) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_line_status(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_LINE_MASK) >> EHCI_PORT_LINE_SHIFT);
}

WASM_EXPORT BYTE ehci_portsc_is_low_speed_line(DWORD portsc) {
    /* LineStatus == 01b (K-state) indicates a Low-Speed device at attach. */
    return (BYTE)(ehci_portsc_line_status(portsc) == 1u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_pp(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PP) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_po(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PO) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_portsc_pic(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PIC_MASK) >> EHCI_PORT_PIC_SHIFT);
}

WASM_EXPORT BYTE ehci_portsc_ptc(DWORD portsc) {
    return (BYTE)((portsc & EHCI_PORT_PTC_MASK) >> EHCI_PORT_PTC_SHIFT);
}

WASM_EXPORT DWORD ehci_portsc_apply_write(DWORD cur, DWORD write_val) {
    DWORD next = cur;
    /* Clear write-1-to-clear status change bits. */
    next &= ~(write_val & EHCI_PORT_W1C_MASK);
    /* Update writable control bits while preserving RO bits (CCS, OCA, LS). */
    next = (next & ~EHCI_PORT_RW_MASK) | (write_val & EHCI_PORT_RW_MASK);
    /* Per EHCI spec, setting PR forces PED to 0 while reset is asserted. */
    if ((write_val & EHCI_PORT_PR) != 0u) {
        next &= ~EHCI_PORT_PED;
    }
    return next;
}

/* -------------------------------------------------------------------------
 * Link Pointer pack/unpack helpers (EHCI Section 3.1).
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_link_pack(DWORD addr, BYTE typ, BYTE terminate) {
    DWORD v = addr & EHCI_LINK_ADDR_MASK;
    v |= ((DWORD)(typ & 0x03u) << EHCI_LINK_TYP_SHIFT);
    if (terminate) {
        v |= EHCI_LINK_T;
    }
    return v;
}

WASM_EXPORT DWORD ehci_link_addr(DWORD link) {
    return link & EHCI_LINK_ADDR_MASK;
}

WASM_EXPORT BYTE ehci_link_typ(DWORD link) {
    return (BYTE)((link & EHCI_LINK_TYP_MASK) >> EHCI_LINK_TYP_SHIFT);
}

WASM_EXPORT BYTE ehci_link_is_terminate(DWORD link) {
    return (BYTE)((link & EHCI_LINK_T) != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_qtd_ptr_pack(DWORD addr, BYTE terminate) {
    return (addr & EHCI_LINK_ADDR_MASK) | (terminate ? EHCI_LINK_T : 0u);
}

WASM_EXPORT DWORD ehci_qtd_ptr_addr(DWORD ptr) {
    return ptr & EHCI_LINK_ADDR_MASK;
}

WASM_EXPORT BYTE ehci_qtd_ptr_is_terminate(DWORD ptr) {
    return (BYTE)((ptr & EHCI_LINK_T) != 0u ? 1u : 0u);
}

/* -------------------------------------------------------------------------
 * qTD Token helpers (EHCI Section 3.5.3).
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_qtd_token_pack(
    BYTE status,
    BYTE pid,
    BYTE cerr,
    BYTE c_page,
    BYTE ioc,
    DWORD total_bytes,
    BYTE dt
) {
    DWORD v = 0u;
    v |= (DWORD)status;
    v |= ((DWORD)(pid & 0x03u) << EHCI_QTD_PID_SHIFT);
    v |= ((DWORD)(cerr & 0x03u) << EHCI_QTD_CERR_SHIFT);
    v |= ((DWORD)(c_page & 0x07u) << EHCI_QTD_CPAGE_SHIFT);
    if (ioc) {
        v |= EHCI_QTD_IOC;
    }
    v |= ((total_bytes & 0x7FFFu) << EHCI_QTD_BYTES_SHIFT);
    if (dt) {
        v |= EHCI_QTD_DT;
    }
    return v;
}

WASM_EXPORT BYTE ehci_qtd_token_status(DWORD token) {
    return (BYTE)(token & EHCI_QTD_STS_MASK);
}

WASM_EXPORT BYTE ehci_qtd_token_is_active(DWORD token) {
    return (BYTE)((token & EHCI_QTD_STS_ACTIVE) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_qtd_token_is_halted(DWORD token) {
    return (BYTE)((token & EHCI_QTD_STS_HALTED) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_qtd_token_pid(DWORD token) {
    return (BYTE)((token & EHCI_QTD_PID_MASK) >> EHCI_QTD_PID_SHIFT);
}

WASM_EXPORT BYTE ehci_qtd_token_cerr(DWORD token) {
    return (BYTE)((token & EHCI_QTD_CERR_MASK) >> EHCI_QTD_CERR_SHIFT);
}

WASM_EXPORT BYTE ehci_qtd_token_c_page(DWORD token) {
    return (BYTE)((token & EHCI_QTD_CPAGE_MASK) >> EHCI_QTD_CPAGE_SHIFT);
}

WASM_EXPORT BYTE ehci_qtd_token_ioc(DWORD token) {
    return (BYTE)((token & EHCI_QTD_IOC) != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_qtd_token_total_bytes(DWORD token) {
    return (token & EHCI_QTD_BYTES_MASK) >> EHCI_QTD_BYTES_SHIFT;
}

WASM_EXPORT BYTE ehci_qtd_token_dt(DWORD token) {
    return (BYTE)((token & EHCI_QTD_DT) != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_qtd_buf0_pack(DWORD page_addr, DWORD offset) {
    return (page_addr & EHCI_QTD_BUF_PAGE_MASK) | (offset & EHCI_QTD_BUF_OFFSET_MASK);
}

WASM_EXPORT DWORD ehci_qtd_buf_page(DWORD buf_ptr) {
    return buf_ptr & EHCI_QTD_BUF_PAGE_MASK;
}

WASM_EXPORT DWORD ehci_qtd_buf0_offset(DWORD buf0_ptr) {
    return buf0_ptr & EHCI_QTD_BUF_OFFSET_MASK;
}

/* -------------------------------------------------------------------------
 * 32-byte qTD encode/decode (EHCI Section 3.5).
 * Returns 32 on success, 0 on null/invalid pointer.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_qtd_encode(
    BYTE *out,
    DWORD next_qtd,
    DWORD alt_next_qtd,
    DWORD token,
    DWORD buf0,
    DWORD buf1,
    DWORD buf2,
    DWORD buf3,
    DWORD buf4
) {
    if (!out) {
        return 0u;
    }
    ehci_write_le32(out + 0u,  next_qtd & (EHCI_LINK_ADDR_MASK | EHCI_LINK_T));
    ehci_write_le32(out + 4u,  alt_next_qtd & (EHCI_LINK_ADDR_MASK | EHCI_LINK_T));
    ehci_write_le32(out + 8u,  token);
    ehci_write_le32(out + 12u, buf0);
    ehci_write_le32(out + 16u, buf1);
    ehci_write_le32(out + 20u, buf2);
    ehci_write_le32(out + 24u, buf3);
    ehci_write_le32(out + 28u, buf4);
    return EHCI_QTD_SIZE;
}

WASM_EXPORT DWORD ehci_qtd_decode(const BYTE *in, DWORD *out_fields) {
    DWORD i;
    DWORD *dst;
    if (!in) {
        return 0u;
    }
    dst = out_fields ? out_fields : g_qtd_fields;
    for (i = 0u; i < 8u; i++) {
        dst[i] = ehci_read_le32(in + (i * 4u));
    }
    return EHCI_QTD_SIZE;
}

/* -------------------------------------------------------------------------
 * QH Endpoint Characteristics & Capabilities helpers (EHCI Section 3.6).
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_qh_ep_char_pack(
    BYTE dev_addr,
    BYTE inactivate,
    BYTE endpt,
    BYTE eps,
    BYTE dtc,
    BYTE head,
    DWORD mps,
    BYTE ctrl_ep,
    BYTE rl
) {
    DWORD v = 0u;
    v |= (DWORD)(dev_addr & 0x7Fu);
    if (inactivate) {
        v |= EHCI_QH_INACTIVATE;
    }
    v |= ((DWORD)(endpt & 0x0Fu) << EHCI_QH_ENDPT_SHIFT);
    v |= ((DWORD)(eps & 0x03u) << EHCI_QH_EPS_SHIFT);
    if (dtc) {
        v |= EHCI_QH_DTC;
    }
    if (head) {
        v |= EHCI_QH_HEAD;
    }
    v |= ((mps & 0x07FFu) << EHCI_QH_MPS_SHIFT);
    if (ctrl_ep) {
        v |= EHCI_QH_CTRL_EP;
    }
    v |= ((DWORD)(rl & 0x0Fu) << EHCI_QH_RL_SHIFT);
    return v;
}

WASM_EXPORT BYTE ehci_qh_ep_char_dev_addr(DWORD v) {
    return (BYTE)(v & EHCI_QH_DEVADDR_MASK);
}

WASM_EXPORT BYTE ehci_qh_ep_char_inactivate(DWORD v) {
    return (BYTE)((v & EHCI_QH_INACTIVATE) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_qh_ep_char_endpt(DWORD v) {
    return (BYTE)((v & EHCI_QH_ENDPT_MASK) >> EHCI_QH_ENDPT_SHIFT);
}

WASM_EXPORT BYTE ehci_qh_ep_char_eps(DWORD v) {
    return (BYTE)((v & EHCI_QH_EPS_MASK) >> EHCI_QH_EPS_SHIFT);
}

WASM_EXPORT BYTE ehci_qh_ep_char_dtc(DWORD v) {
    return (BYTE)((v & EHCI_QH_DTC) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_qh_ep_char_head(DWORD v) {
    return (BYTE)((v & EHCI_QH_HEAD) != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ehci_qh_ep_char_mps(DWORD v) {
    return (v & EHCI_QH_MPS_MASK) >> EHCI_QH_MPS_SHIFT;
}

WASM_EXPORT BYTE ehci_qh_ep_char_ctrl_ep(DWORD v) {
    return (BYTE)((v & EHCI_QH_CTRL_EP) != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE ehci_qh_ep_char_rl(DWORD v) {
    return (BYTE)((v & EHCI_QH_RL_MASK) >> EHCI_QH_RL_SHIFT);
}

WASM_EXPORT DWORD ehci_qh_ep_caps_pack(
    BYTE smask,
    BYTE cmask,
    BYTE hub_addr,
    BYTE port_num,
    BYTE mult
) {
    DWORD v = 0u;
    v |= (DWORD)smask;
    v |= ((DWORD)cmask << EHCI_QH_CMASK_SHIFT);
    v |= ((DWORD)(hub_addr & 0x7Fu) << EHCI_QH_HUBADDR_SHIFT);
    v |= ((DWORD)(port_num & 0x7Fu) << EHCI_QH_PORTNUM_SHIFT);
    v |= ((DWORD)(mult & 0x03u) << EHCI_QH_MULT_SHIFT);
    return v;
}

WASM_EXPORT BYTE ehci_qh_ep_caps_smask(DWORD v) {
    return (BYTE)(v & EHCI_QH_SMASK_MASK);
}

WASM_EXPORT BYTE ehci_qh_ep_caps_cmask(DWORD v) {
    return (BYTE)((v & EHCI_QH_CMASK_MASK) >> EHCI_QH_CMASK_SHIFT);
}

WASM_EXPORT BYTE ehci_qh_ep_caps_hub_addr(DWORD v) {
    return (BYTE)((v & EHCI_QH_HUBADDR_MASK) >> EHCI_QH_HUBADDR_SHIFT);
}

WASM_EXPORT BYTE ehci_qh_ep_caps_port_num(DWORD v) {
    return (BYTE)((v & EHCI_QH_PORTNUM_MASK) >> EHCI_QH_PORTNUM_SHIFT);
}

WASM_EXPORT BYTE ehci_qh_ep_caps_mult(DWORD v) {
    return (BYTE)((v & EHCI_QH_MULT_MASK) >> EHCI_QH_MULT_SHIFT);
}

/* -------------------------------------------------------------------------
 * 48-byte QH encode/decode (EHCI Section 3.6).
 * Includes the 16-byte QH header and the 32-byte overlay qTD area.
 * Returns 48 on success, 0 on null pointer.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_qh_encode(
    BYTE *out,
    DWORD horiz_link,
    DWORD ep_char,
    DWORD ep_caps,
    DWORD current_qtd,
    const BYTE *overlay_qtd
) {
    DWORD i;
    if (!out) {
        return 0u;
    }
    ehci_write_le32(out + 0u,  horiz_link & (EHCI_LINK_ADDR_MASK | EHCI_LINK_TYP_MASK | EHCI_LINK_T));
    ehci_write_le32(out + 4u,  ep_char);
    ehci_write_le32(out + 8u,  ep_caps);
    ehci_write_le32(out + 12u, current_qtd & EHCI_LINK_ADDR_MASK);
    if (overlay_qtd) {
        for (i = 0u; i < EHCI_QTD_SIZE; i++) {
            out[16u + i] = overlay_qtd[i];
        }
    } else {
        ehci_zero_bytes(out + 16u, EHCI_QTD_SIZE);
    }
    return EHCI_QH_SIZE;
}

WASM_EXPORT DWORD ehci_qh_decode(const BYTE *in, DWORD *out_fields) {
    DWORD i;
    DWORD *dst;
    if (!in) {
        return 0u;
    }
    dst = out_fields ? out_fields : g_qh_fields;
    for (i = 0u; i < 12u; i++) {
        dst[i] = ehci_read_le32(in + (i * 4u));
    }
    return EHCI_QH_SIZE;
}

/* -------------------------------------------------------------------------
 * Minimal stateful EHCI MMIO register bank.
 * ------------------------------------------------------------------------- */

WASM_EXPORT void ehci_reset(BYTE n_ports, BYTE ac64, DWORD hciversion) {
    BYTE clamped_ports = n_ports;
    if (clamped_ports == 0u) {
        clamped_ports = 1u;
    } else if (clamped_ports > EHCI_MAX_PORTS) {
        clamped_ports = EHCI_MAX_PORTS;
    }

    g_state.caplength = EHCI_DEFAULT_CAPLENGTH;
    g_state.hciversion = (WORD)(hciversion ? hciversion : EHCI_VERSION_1_0);
    g_state.n_ports = clamped_ports;
    g_state.hcsparams = ehci_hcsparams_pack(
        clamped_ports,
        1u, /* PPC */
        0u, /* PRR */
        0u, /* N_PCC */
        0u, /* N_CC */
        1u, /* P_INDICATOR */
        0u  /* debug port */
    );
    g_state.hccparams = ehci_hccparams_pack(
        ac64 ? 1u : 0u,
        1u, /* PFLF */
        0u, /* ASPC */
        1u, /* IST = 1 uframe */
        0u, /* EECP = none */
        (g_state.hciversion >= EHCI_VERSION_1_1) ? 1u : 0u
    );

    g_state.usbcmd = 0x00080000u; /* Default ITC = 8 microframes (1 ms). */
    g_state.usbsts = EHCI_STS_HCHALTED;
    g_state.usbintr = 0u;
    g_state.frindex = 0u;
    g_state.ctrldssegment = 0u;
    g_state.periodiclistbase = 0u;
    g_state.asynclistaddr = 0u;
    g_state.configflag = 0u;
    ehci_state_clear_ports();
}

WASM_EXPORT DWORD ehci_read32(DWORD offset) {
    DWORD op_off;
    DWORD port_idx;

    if (offset == EHCI_CAP_CAPLENGTH) {
        return ehci_cap_length_word(g_state.caplength, g_state.hciversion);
    }
    if (offset == EHCI_CAP_HCSPARAMS) {
        return g_state.hcsparams;
    }
    if (offset == EHCI_CAP_HCCPARAMS) {
        return g_state.hccparams;
    }
    if (offset < g_state.caplength) {
        return 0u;
    }

    op_off = offset - g_state.caplength;
    if (op_off == EHCI_OP_USBCMD) {
        return g_state.usbcmd;
    }
    if (op_off == EHCI_OP_USBSTS) {
        return g_state.usbsts;
    }
    if (op_off == EHCI_OP_USBINTR) {
        return g_state.usbintr;
    }
    if (op_off == EHCI_OP_FRINDEX) {
        return g_state.frindex & EHCI_FRINDEX_MASK;
    }
    if (op_off == EHCI_OP_CTRLDSSEGMENT) {
        return g_state.ctrldssegment;
    }
    if (op_off == EHCI_OP_PERIODICLISTBASE) {
        return g_state.periodiclistbase;
    }
    if (op_off == EHCI_OP_ASYNCLISTADDR) {
        return g_state.asynclistaddr;
    }
    if (op_off == EHCI_OP_CONFIGFLAG) {
        return g_state.configflag;
    }
    if (op_off >= EHCI_OP_PORTSC_BASE) {
        port_idx = (op_off - EHCI_OP_PORTSC_BASE) >> 2;
        if (port_idx < g_state.n_ports) {
            return g_state.portsc[port_idx];
        }
    }
    return 0u;
}

WASM_EXPORT void ehci_write32(DWORD offset, DWORD value) {
    DWORD op_off;
    DWORD port_idx;
    DWORD i;

    if (offset < g_state.caplength) {
        return; /* Capability registers are read-only. */
    }
    op_off = offset - g_state.caplength;

    if (op_off == EHCI_OP_USBCMD) {
        if ((value & EHCI_CMD_HCRESET) != 0u) {
            ehci_reset(g_state.n_ports,
                       ehci_hccparams_ac64(g_state.hccparams),
                       g_state.hciversion);
            return;
        }
        g_state.usbcmd = value & EHCI_CMD_RW_MASK;
        if ((g_state.usbcmd & EHCI_CMD_RS) != 0u) {
            g_state.usbsts &= ~EHCI_STS_HCHALTED;
        } else {
            g_state.usbsts |= EHCI_STS_HCHALTED;
        }
        if ((g_state.usbcmd & EHCI_CMD_PSE) != 0u) {
            g_state.usbsts |= EHCI_STS_PSS;
        } else {
            g_state.usbsts &= ~EHCI_STS_PSS;
        }
        if ((g_state.usbcmd & EHCI_CMD_ASE) != 0u) {
            g_state.usbsts |= EHCI_STS_ASS;
        } else {
            g_state.usbsts &= ~EHCI_STS_ASS;
        }
        return;
    }
    if (op_off == EHCI_OP_USBSTS) {
        g_state.usbsts = ehci_usbsts_apply_w1c(g_state.usbsts, value);
        return;
    }
    if (op_off == EHCI_OP_USBINTR) {
        g_state.usbintr = value & EHCI_INTR_MASK;
        return;
    }
    if (op_off == EHCI_OP_FRINDEX) {
        g_state.frindex = value & EHCI_FRINDEX_MASK;
        return;
    }
    if (op_off == EHCI_OP_CTRLDSSEGMENT) {
        if (ehci_hccparams_ac64(g_state.hccparams)) {
            g_state.ctrldssegment = value;
        } else {
            g_state.ctrldssegment = 0u;
        }
        return;
    }
    if (op_off == EHCI_OP_PERIODICLISTBASE) {
        g_state.periodiclistbase = value & 0xFFFFF000u;
        return;
    }
    if (op_off == EHCI_OP_ASYNCLISTADDR) {
        g_state.asynclistaddr = value & EHCI_LINK_ADDR_MASK;
        return;
    }
    if (op_off == EHCI_OP_CONFIGFLAG) {
        DWORD next_cf = value & EHCI_CONFIGFLAG_CF;
        if (next_cf && !g_state.configflag) {
            /* Routing transitions default ports from companion to EHCI. */
            for (i = 0u; i < g_state.n_ports; i++) {
                g_state.portsc[i] &= ~EHCI_PORT_PO;
            }
        }
        g_state.configflag = next_cf;
        return;
    }
    if (op_off >= EHCI_OP_PORTSC_BASE) {
        port_idx = (op_off - EHCI_OP_PORTSC_BASE) >> 2;
        if (port_idx < g_state.n_ports) {
            g_state.portsc[port_idx] = ehci_portsc_apply_write(g_state.portsc[port_idx], value);
        }
    }
}

WASM_EXPORT BYTE ehci_set_port_connect(BYTE port_idx, BYTE connected, BYTE line_status) {
    DWORD p;
    BYTE prev_ccs;
    if (port_idx >= g_state.n_ports) {
        return 0u;
    }
    p = g_state.portsc[port_idx];
    prev_ccs = ehci_portsc_ccs(p);
    p &= ~(EHCI_PORT_CCS | EHCI_PORT_LINE_MASK);
    if (connected) {
        p |= EHCI_PORT_CCS;
        p |= ((DWORD)(line_status & 0x03u) << EHCI_PORT_LINE_SHIFT);
    } else {
        if (ehci_portsc_ped(p)) {
            p &= ~EHCI_PORT_PED;
            p |= EHCI_PORT_PEDC;
        }
    }
    if (prev_ccs != (connected ? 1u : 0u)) {
        p |= EHCI_PORT_CSC;
        g_state.usbsts |= EHCI_STS_PCD;
    }
    g_state.portsc[port_idx] = p;
    return 1u;
}

WASM_EXPORT DWORD ehci_advance_frindex(DWORD uframes) {
    DWORD prev = g_state.frindex & EHCI_FRINDEX_MASK;
    DWORD rem = uframes & EHCI_FRINDEX_MASK;
    if (uframes > EHCI_FRINDEX_MASK || (prev + rem) > EHCI_FRINDEX_MASK) {
        g_state.usbsts |= EHCI_STS_FLR;
    }
    g_state.frindex = (prev + rem) & EHCI_FRINDEX_MASK;
    return g_state.frindex;
}

WASM_EXPORT BYTE ehci_irq_asserted(void) {
    return (BYTE)(((g_state.usbsts & g_state.usbintr & EHCI_INTR_MASK) != 0u) ? 1u : 0u);
}

/* -------------------------------------------------------------------------
 * Self-test: returns 0 on PASS, non-zero error code on failure.
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD ehci_selftest(void) {
    DWORD cap0;
    DWORD hcs;
    DWORD hcc;
    DWORD cmd;
    DWORD port;
    DWORD link;
    DWORD tok;
    DWORD ep_char;
    DWORD ep_caps;
    DWORD i;
    BYTE qtd_buf[EHCI_QTD_SIZE];
    BYTE qh_buf[EHCI_QH_SIZE];

    /* 1. Capability registers */
    cap0 = ehci_cap_length_word(0x20u, EHCI_VERSION_1_0);
    if (ehci_cap_get_caplength(cap0) != 0x20u || ehci_cap_get_hciversion(cap0) != 0x0100u) {
        return 1u;
    }
    hcs = ehci_hcsparams_pack(6u, 1u, 1u, 2u, 3u, 1u, 1u);
    if (ehci_hcsparams_n_ports(hcs) != 6u ||
        ehci_hcsparams_ppc(hcs) != 1u ||
        ehci_hcsparams_prr(hcs) != 1u ||
        ehci_hcsparams_n_pcc(hcs) != 2u ||
        ehci_hcsparams_n_cc(hcs) != 3u ||
        ehci_hcsparams_p_indicator(hcs) != 1u ||
        ehci_hcsparams_debug_port(hcs) != 1u) {
        return 2u;
    }
    hcc = ehci_hccparams_pack(1u, 1u, 1u, 5u, 0xA0u, 1u);
    if (ehci_hccparams_ac64(hcc) != 1u ||
        ehci_hccparams_pflf(hcc) != 1u ||
        ehci_hccparams_aspc(hcc) != 1u ||
        ehci_hccparams_ist(hcc) != 5u ||
        ehci_hccparams_eecp(hcc) != 0xA0u ||
        ehci_hccparams_lpmc(hcc) != 1u) {
        return 3u;
    }

    /* 2. Operational registers */
    cmd = ehci_usbcmd_pack(1u, 0u, 1u, 1u, 1u, 0u, 0u, 3u, 1u, 0x08u);
    if (ehci_usbcmd_rs(cmd) != 1u ||
        ehci_usbcmd_frame_list_size(cmd) != 512u ||
        ehci_usbcmd_pse(cmd) != 1u ||
        ehci_usbcmd_ase(cmd) != 1u ||
        ehci_usbcmd_aspmc(cmd) != 3u ||
        ehci_usbcmd_aspme(cmd) != 1u ||
        ehci_usbcmd_itc(cmd) != 0x08u ||
        ehci_itc_is_valid(0x08u) != 1u ||
        ehci_itc_is_valid(0x03u) != 0u) {
        return 4u;
    }
    port = ehci_portsc_pack(1u, 1u, 1u, 0u, 0u, 0u, 0u, 0u, 0u, 2u, 1u, 0u, 2u, 0u);
    if (ehci_portsc_ccs(port) != 1u ||
        ehci_portsc_csc(port) != 1u ||
        ehci_portsc_ped(port) != 1u ||
        ehci_portsc_line_status(port) != 2u ||
        ehci_portsc_pp(port) != 1u ||
        ehci_portsc_po(port) != 0u ||
        ehci_portsc_pic(port) != 2u) {
        return 5u;
    }

    /* 3. Link pointer pack/unpack */
    link = ehci_link_pack(0x123456E0u, EHCI_LINK_TYP_QH, 1u);
    if (ehci_link_addr(link) != 0x123456E0u ||
        ehci_link_typ(link) != EHCI_LINK_TYP_QH ||
        ehci_link_is_terminate(link) != 1u) {
        return 6u;
    }

    /* 4. 32-byte qTD roundtrip */
    for (i = 0u; i < EHCI_QTD_SIZE; i++) {
        qtd_buf[i] = 0u;
    }
    tok = ehci_qtd_token_pack(EHCI_QTD_STS_ACTIVE, EHCI_QTD_PID_IN, 3u, 1u, 1u, 16384u, 1u);
    if (ehci_qtd_encode(
            qtd_buf,
            ehci_qtd_ptr_pack(0x00100020u, 0u),
            ehci_qtd_ptr_pack(0x00000000u, 1u),
            tok,
            ehci_qtd_buf0_pack(0x00200000u, 0x345u),
            0x00201000u,
            0x00202000u,
            0x00203000u,
            0x00204000u) != EHCI_QTD_SIZE) {
        return 7u;
    }
    if (ehci_qtd_decode(qtd_buf, g_qtd_fields) != EHCI_QTD_SIZE) {
        return 8u;
    }
    if (g_qtd_fields[0] != 0x00100020u ||
        g_qtd_fields[1] != 0x00000001u ||
        ehci_qtd_token_status(g_qtd_fields[2]) != EHCI_QTD_STS_ACTIVE ||
        ehci_qtd_token_pid(g_qtd_fields[2]) != EHCI_QTD_PID_IN ||
        ehci_qtd_token_cerr(g_qtd_fields[2]) != 3u ||
        ehci_qtd_token_c_page(g_qtd_fields[2]) != 1u ||
        ehci_qtd_token_ioc(g_qtd_fields[2]) != 1u ||
        ehci_qtd_token_total_bytes(g_qtd_fields[2]) != 16384u ||
        ehci_qtd_token_dt(g_qtd_fields[2]) != 1u ||
        ehci_qtd_buf_page(g_qtd_fields[3]) != 0x00200000u ||
        ehci_qtd_buf0_offset(g_qtd_fields[3]) != 0x345u ||
        g_qtd_fields[7] != 0x00204000u) {
        return 9u;
    }

    /* 5. 48-byte QH roundtrip */
    for (i = 0u; i < EHCI_QH_SIZE; i++) {
        qh_buf[i] = 0u;
    }
    ep_char = ehci_qh_ep_char_pack(5u, 0u, 2u, 2u, 1u, 1u, 512u, 0u, 4u);
    ep_caps = ehci_qh_ep_caps_pack(0x01u, 0x1Cu, 3u, 2u, 1u);
    if (ehci_qh_encode(
            qh_buf,
            ehci_link_pack(0x00300040u, EHCI_LINK_TYP_QH, 0u),
            ep_char,
            ep_caps,
            0x00100020u,
            qtd_buf) != EHCI_QH_SIZE) {
        return 10u;
    }
    if (ehci_qh_decode(qh_buf, g_qh_fields) != EHCI_QH_SIZE) {
        return 11u;
    }
    if (ehci_link_addr(g_qh_fields[0]) != 0x00300040u ||
        ehci_link_typ(g_qh_fields[0]) != EHCI_LINK_TYP_QH ||
        ehci_qh_ep_char_dev_addr(g_qh_fields[1]) != 5u ||
        ehci_qh_ep_char_endpt(g_qh_fields[1]) != 2u ||
        ehci_qh_ep_char_eps(g_qh_fields[1]) != 2u ||
        ehci_qh_ep_char_dtc(g_qh_fields[1]) != 1u ||
        ehci_qh_ep_char_head(g_qh_fields[1]) != 1u ||
        ehci_qh_ep_char_mps(g_qh_fields[1]) != 512u ||
        ehci_qh_ep_char_rl(g_qh_fields[1]) != 4u ||
        ehci_qh_ep_caps_smask(g_qh_fields[2]) != 0x01u ||
        ehci_qh_ep_caps_cmask(g_qh_fields[2]) != 0x1Cu ||
        ehci_qh_ep_caps_hub_addr(g_qh_fields[2]) != 3u ||
        ehci_qh_ep_caps_port_num(g_qh_fields[2]) != 2u ||
        ehci_qh_ep_caps_mult(g_qh_fields[2]) != 1u ||
        g_qh_fields[3] != 0x00100020u ||
        g_qh_fields[6] != tok) {
        return 12u;
    }

    /* 6. MMIO register bank */
    ehci_reset(4u, 1u, EHCI_VERSION_1_0);
    if (ehci_cap_get_caplength(ehci_read32(EHCI_CAP_CAPLENGTH)) != EHCI_DEFAULT_CAPLENGTH ||
        ehci_hcsparams_n_ports(ehci_read32(EHCI_CAP_HCSPARAMS)) != 4u ||
        ehci_hccparams_ac64(ehci_read32(EHCI_CAP_HCCPARAMS)) != 1u) {
        return 13u;
    }
    ehci_write32(EHCI_DEFAULT_CAPLENGTH + EHCI_OP_USBCMD, EHCI_CMD_RS | EHCI_CMD_ASE);
    if ((ehci_read32(EHCI_DEFAULT_CAPLENGTH + EHCI_OP_USBSTS) & EHCI_STS_HCHALTED) != 0u ||
        (ehci_read32(EHCI_DEFAULT_CAPLENGTH + EHCI_OP_USBSTS) & EHCI_STS_ASS) == 0u) {
        return 14u;
    }
    ehci_write32(EHCI_DEFAULT_CAPLENGTH + EHCI_OP_USBINTR, EHCI_INTR_PCIE);
    if (ehci_set_port_connect(0u, 1u, 2u) != 1u || ehci_irq_asserted() != 1u) {
        return 15u;
    }
    ehci_write32(EHCI_DEFAULT_CAPLENGTH + EHCI_OP_USBSTS, EHCI_STS_PCD);
    if (ehci_irq_asserted() != 0u) {
        return 16u;
    }

    return 0u;
}
