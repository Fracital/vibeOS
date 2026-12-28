/*
 * Standalone freestanding wasm32 AMD-Vi (I/O MMU) Specification 3.x codec.
 *
 * Implements pure C structures and helpers with zero libc/runtime imports:
 *   - 32-byte Device Table Entry (DTE) encode/decode:
 *       V, TV, Mode (0..6 paging levels), Page Table Root Pointer,
 *       DomainID, IR, IW, SD, SI, I (IOTLB), Lint0Pass/Lint1Pass,
 *       SysMgt, IV, IntTabLen, IntTable Root Ptr, InitPass, EInitPass,
 *       NMIPass, plus HAD, PPR, SE, SA, IoCtl, Cache, EX, IG, IntCtl.
 *   - 16-byte IOMMU Command Buffer entry encode/decode:
 *       COMPLETION_WAIT, INVALIDATE_DEVTAB_ENTRY, INVALIDATE_IOMMU_PAGES,
 *       INVALIDATE_IOTLB_PAGES, INVALIDATE_INTERRUPT_TABLE, plus ring
 *       head/tail index helpers.
 *   - 16-byte IOMMU Event Log entry encode/decode:
 *       ILLEGAL_DEV_TABLE_ENTRY, IO_PAGE_FAULT, DEV_TAB_HARDWARE_ERROR,
 *       PAGE_TAB_HARDWARE_ERROR, ILLEGAL_COMMAND_ERROR,
 *       COMMAND_HARDWARE_ERROR, IOTLB_INV_TIMEOUT, INVALID_DEVICE_REQUEST,
 *       INVALID_PPR_REQUEST, EVENT_LOG_OVERFLOW, plus DeviceID, DomainID,
 *       Address lo/hi, and flags (RW/I/PR/GN/NX/US/PE/RZ/TR).
 *   - 48-byte ACPI IVRS table header and IVHD entry header (0x10/0x11/0x40)
 *     encode/decode with modulo-256 checksum compute/verify/write.
 *   - MMIO register offset and Control/Status bitfield helpers:
 *       Control: IommuEn, HtTunEn, EventLogEn, EventIntEn, ComWaitIntEn,
 *                InvTimeOut, CmdBufEn, IntRemapEn, PassPW, Coherent, PPREn.
 *       Status:  EventOverflow, EventLogInt, ComWaitInt, EventLogRun,
 *                CmdBufRun, PPROverflow, PPRInt, PPRLogRun.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Volatile byte loops instead of memcpy/memset (-fno-builtin).
 *   - Exported 8-bit parameters use uint8_t to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define AMDVI_MODULE_VERSION 0x00030007u /* AMD-Vi Spec 3.07 */

/* ---- Status / error codes ---- */

#define AMDVI_OK                 0
#define AMDVI_ERR_NULL           (-1)
#define AMDVI_ERR_SIZE           (-2)
#define AMDVI_ERR_RANGE          (-3)
#define AMDVI_ERR_SIGNATURE      (-4)
#define AMDVI_ERR_CHECKSUM       (-5)
#define AMDVI_ERR_TYPE           (-6)
#define AMDVI_ERR_OPCODE         (-7)
#define AMDVI_ERR_ALIGN          (-8)

/* ---- Structure sizes ---- */

#define AMDVI_DTE_SIZE           32u
#define AMDVI_CMD_SIZE           16u
#define AMDVI_EVT_SIZE           16u
#define AMDVI_IVRS_HDR_SIZE      48u
#define AMDVI_IVHD_10_HDR_SIZE   24u
#define AMDVI_IVHD_11_HDR_SIZE   40u
#define AMDVI_IVHD_40_HDR_SIZE   40u

/* ---- DTE constants (AMD-Vi Spec 3.x Table 7) ---- */

#define AMDVI_DTE_MODE_MAX       6u
#define AMDVI_DTE_INTTABLEN_MAX  10u  /* 2^10 = 1024 entries */

/* DTE DWORD 0 (bits 31:0) */
#define AMDVI_DTE0_V             (1u << 0)
#define AMDVI_DTE0_TV            (1u << 1)
#define AMDVI_DTE0_HAD_SHIFT     7u
#define AMDVI_DTE0_HAD_MASK      (3u << AMDVI_DTE0_HAD_SHIFT)
#define AMDVI_DTE0_MODE_SHIFT    9u
#define AMDVI_DTE0_MODE_MASK     (7u << AMDVI_DTE0_MODE_SHIFT)
#define AMDVI_DTE0_PTR_MASK      0xFFFFF000u /* bits 31:12 */

/* DTE DWORD 1 (bits 63:32) */
#define AMDVI_DTE1_PTR_HI_MASK   0x000FFFFFu /* bits 51:32 */
#define AMDVI_DTE1_PPR           (1u << 20)  /* bit 52 */
#define AMDVI_DTE1_GPRP          (1u << 21)  /* bit 53 */
#define AMDVI_DTE1_GIOV          (1u << 22)  /* bit 54 */
#define AMDVI_DTE1_GV            (1u << 23)  /* bit 55 */
#define AMDVI_DTE1_GLX_SHIFT     24u         /* bits 57:56 */
#define AMDVI_DTE1_GLX_MASK      (3u << 24)
#define AMDVI_DTE1_SATS          (1u << 26)  /* bit 58 */
#define AMDVI_DTE1_SE_HI         (1u << 27)  /* bit 59 */
#define AMDVI_DTE1_SA_HI         (1u << 28)  /* bit 60 */
#define AMDVI_DTE1_IR            (1u << 29)  /* bit 61 */
#define AMDVI_DTE1_IW            (1u << 30)  /* bit 62 */

/* DTE DWORD 2 (bits 95:64) */
#define AMDVI_DTE2_DOMAINID_MASK 0x0000FFFFu /* bits 79:64 */

/* DTE DWORD 3 (bits 127:96) */
#define AMDVI_DTE3_I             (1u << 0)   /* bit 96: IOTLB enable */
#define AMDVI_DTE3_SE            (1u << 1)   /* bit 97: Suppress IO_PAGE_FAULT */
#define AMDVI_DTE3_SA            (1u << 2)   /* bit 98: Snoop Attribute */
#define AMDVI_DTE3_IOCTL_SHIFT   3u          /* bits 100:99 */
#define AMDVI_DTE3_IOCTL_MASK    (3u << 3)
#define AMDVI_DTE3_CACHE         (1u << 5)   /* bit 101: Cache hint */
#define AMDVI_DTE3_SD            (1u << 6)   /* bit 102: Snoop Disable */
#define AMDVI_DTE3_EX            (1u << 7)   /* bit 103: Exclude */
#define AMDVI_DTE3_SYSMGT_SHIFT  8u          /* bits 105:104 */
#define AMDVI_DTE3_SYSMGT_MASK   (3u << 8)
#define AMDVI_DTE3_SI            (1u << 10)  /* bit 106: Snoop/Interrupt attr */

/* DTE DWORD 4 (bits 159:128) */
#define AMDVI_DTE4_IV            (1u << 0)   /* bit 128: Interrupt map valid */
#define AMDVI_DTE4_INTTABLEN_SH  1u          /* bits 132:129 */
#define AMDVI_DTE4_INTTABLEN_MSK (0xFu << 1)
#define AMDVI_DTE4_IG            (1u << 5)   /* bit 133: Ignore unmapped */
#define AMDVI_DTE4_INTPTR_LO_MSK 0xFFFFFFC0u /* bits 159:134 (addr bits 31:6) */

/* DTE DWORD 5 (bits 191:160) */
#define AMDVI_DTE5_INTPTR_HI_MSK 0x000FFFFFu /* bits 179:160 (addr bits 51:32) */
#define AMDVI_DTE5_INITPASS      (1u << 24)  /* bit 184 */
#define AMDVI_DTE5_EINITPASS     (1u << 25)  /* bit 185 */
#define AMDVI_DTE5_NMIPASS       (1u << 26)  /* bit 186 */
#define AMDVI_DTE5_INTCTL_SHIFT  28u         /* bits 189:188 */
#define AMDVI_DTE5_INTCTL_MASK   (3u << 28)
#define AMDVI_DTE5_LINT0PASS     (1u << 30)  /* bit 190 */
#define AMDVI_DTE5_LINT1PASS     (1u << 31)  /* bit 191 */

/* ---- Command Buffer opcodes (DWORD 1 bits 31:28) ---- */

#define AMDVI_CMD_COMPLETION_WAIT        0x01u
#define AMDVI_CMD_INVALIDATE_DEVTAB      0x02u
#define AMDVI_CMD_INVALIDATE_IOMMU_PAGES 0x03u
#define AMDVI_CMD_INVALIDATE_IOTLB_PAGES 0x04u
#define AMDVI_CMD_INVALIDATE_INT_TABLE   0x05u

#define AMDVI_CMD_OPCODE_SHIFT           28u
#define AMDVI_CMD_CW_S                   (1u << 0)
#define AMDVI_CMD_CW_I                   (1u << 1)
#define AMDVI_CMD_CW_F                   (1u << 2)
#define AMDVI_CMD_INV_S                  (1u << 0)
#define AMDVI_CMD_INV_PDE                (1u << 1)
#define AMDVI_CMD_INV_GN                 (1u << 2)

/* ---- Event Log codes (DWORD 1 bits 31:28) ---- */

#define AMDVI_EVT_ILLEGAL_DEV_TABLE_ENTRY 0x01u
#define AMDVI_EVT_IO_PAGE_FAULT           0x02u
#define AMDVI_EVT_DEV_TAB_HW_ERROR        0x03u
#define AMDVI_EVT_PAGE_TAB_HW_ERROR       0x04u
#define AMDVI_EVT_ILLEGAL_COMMAND_ERROR   0x05u
#define AMDVI_EVT_COMMAND_HW_ERROR        0x06u
#define AMDVI_EVT_IOTLB_INV_TIMEOUT       0x07u
#define AMDVI_EVT_INVALID_DEVICE_REQUEST  0x08u
#define AMDVI_EVT_INVALID_PPR_REQUEST     0x09u
#define AMDVI_EVT_EVENT_LOG_OVERFLOW      0x0Au

/* Event Log flag bits (normalized from DWORD 1 bits 27:16) */
#define AMDVI_EVT_FLAG_GN   (1u << 0) /* bit 16 */
#define AMDVI_EVT_FLAG_NX   (1u << 1) /* bit 17 */
#define AMDVI_EVT_FLAG_US   (1u << 2) /* bit 18 */
#define AMDVI_EVT_FLAG_I    (1u << 3) /* bit 19 */
#define AMDVI_EVT_FLAG_PR   (1u << 4) /* bit 20 */
#define AMDVI_EVT_FLAG_RW   (1u << 5) /* bit 21 */
#define AMDVI_EVT_FLAG_PE   (1u << 6) /* bit 22 */
#define AMDVI_EVT_FLAG_RZ   (1u << 7) /* bit 23 */
#define AMDVI_EVT_FLAG_TR   (1u << 8) /* bit 24 */

/* ---- ACPI IVRS / IVHD constants ---- */

#define AMDVI_IVHD_TYPE_10  0x10u
#define AMDVI_IVHD_TYPE_11  0x11u
#define AMDVI_IVHD_TYPE_40  0x40u

/* IVRS IVinfo bits */
#define AMDVI_IVINFO_EFRSUP      (1u << 0)
#define AMDVI_IVINFO_DMAREMAP    (1u << 1)
#define AMDVI_IVINFO_GVASIZE_SH  5u
#define AMDVI_IVINFO_GVASIZE_MSK (7u << 5)
#define AMDVI_IVINFO_PASIZE_SH   8u
#define AMDVI_IVINFO_PASIZE_MSK  (0x7Fu << 8)
#define AMDVI_IVINFO_HTATSRESV   (1u << 22)

/* IVHD header flags */
#define AMDVI_IVHD_FLAG_HTTUNEN    (1u << 0)
#define AMDVI_IVHD_FLAG_PASSPW     (1u << 1)
#define AMDVI_IVHD_FLAG_RESPASSPW  (1u << 2)
#define AMDVI_IVHD_FLAG_ISOC       (1u << 3)
#define AMDVI_IVHD_FLAG_IOTLBSUP   (1u << 4)
#define AMDVI_IVHD_FLAG_COHERENT   (1u << 5)
#define AMDVI_IVHD_FLAG_PREFSUP    (1u << 6)
#define AMDVI_IVHD_FLAG_PPRSUP     (1u << 7)

/* ---- MMIO Register offsets ---- */

#define AMDVI_MMIO_DEVTAB_BASE  0x0000u
#define AMDVI_MMIO_CMDBUF_BASE  0x0008u
#define AMDVI_MMIO_EVTLOG_BASE  0x0010u
#define AMDVI_MMIO_CONTROL      0x0018u
#define AMDVI_MMIO_EXCL_BASE    0x0020u
#define AMDVI_MMIO_EXCL_LIMIT   0x0028u
#define AMDVI_MMIO_EXT_FEATURES 0x0030u
#define AMDVI_MMIO_CMDBUF_HEAD  0x2000u
#define AMDVI_MMIO_CMDBUF_TAIL  0x2008u
#define AMDVI_MMIO_EVTLOG_HEAD  0x2010u
#define AMDVI_MMIO_EVTLOG_TAIL  0x2018u
#define AMDVI_MMIO_STATUS       0x2020u

/* Control Register bits (offset 0x0018, low 32 bits) */
#define AMDVI_CTRL_IOMMU_EN      (1u << 0)
#define AMDVI_CTRL_HTTUN_EN      (1u << 1)
#define AMDVI_CTRL_EVENTLOG_EN   (1u << 2)
#define AMDVI_CTRL_EVENTINT_EN   (1u << 3)
#define AMDVI_CTRL_COMWAITINT_EN (1u << 4)
#define AMDVI_CTRL_INVTIMEOUT_SH 5u
#define AMDVI_CTRL_INVTIMEOUT_MK (7u << 5)
#define AMDVI_CTRL_PASSPW        (1u << 8)
#define AMDVI_CTRL_RESPASSPW     (1u << 9)
#define AMDVI_CTRL_COHERENT      (1u << 10)
#define AMDVI_CTRL_ISOC          (1u << 11)
#define AMDVI_CTRL_CMDBUF_EN     (1u << 12)
#define AMDVI_CTRL_PPR_EN        (1u << 13)
#define AMDVI_CTRL_PPRINT_EN     (1u << 14)
#define AMDVI_CTRL_PPRLOG_EN     (1u << 15)
#define AMDVI_CTRL_GAPIC_EN      (1u << 17)
#define AMDVI_CTRL_INTREMAP_EN   (1u << 18)

/* Status Register bits (offset 0x2020, low 32 bits) */
#define AMDVI_STS_EVENT_OVERFLOW (1u << 0)
#define AMDVI_STS_EVENTLOG_INT   (1u << 1)
#define AMDVI_STS_COMWAIT_INT    (1u << 2)
#define AMDVI_STS_EVENTLOG_RUN   (1u << 3)
#define AMDVI_STS_CMDBUF_RUN     (1u << 4)
#define AMDVI_STS_PPR_OVERFLOW   (1u << 5)
#define AMDVI_STS_PPR_INT        (1u << 6)
#define AMDVI_STS_PPRLOG_RUN     (1u << 7)
#define AMDVI_STS_GAPIC_OVF      (1u << 8)
#define AMDVI_STS_GAPIC_INT      (1u << 9)
#define AMDVI_STS_GAPIC_RUN      (1u << 10)

/* ---- Internal static byte helpers (no libc memcpy/memset) ---- */

INTERNAL void zero_bytes(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = dst;
    const volatile uint8_t *s = src;
    uint32_t i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

INTERNAL void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- Static scratch buffer for JS <-> WASM interop ---- */

#define AMDVI_SCRATCH_CAP 4096u
static uint8_t g_scratch[AMDVI_SCRATCH_CAP];

/* Decoded state buffers (accessed via exported getters) */
static uint32_t g_dte_fields[24];
static uint32_t g_cmd_fields[8];
static uint32_t g_evt_fields[8];
static uint32_t g_ivrs_fields[16];
static uint32_t g_ivhd_fields[16];

/* ---- Core info / scratch exports ---- */

WASM_EXPORT uint32_t amdvi_version(void) {
    return AMDVI_MODULE_VERSION;
}

WASM_EXPORT uint32_t amdvi_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t amdvi_get_scratch_cap(void) {
    return AMDVI_SCRATCH_CAP;
}

WASM_EXPORT uint32_t amdvi_get_dte_fields_ptr(void) {
    return (uint32_t)(uintptr_t)g_dte_fields;
}

WASM_EXPORT uint32_t amdvi_get_cmd_fields_ptr(void) {
    return (uint32_t)(uintptr_t)g_cmd_fields;
}

WASM_EXPORT uint32_t amdvi_get_evt_fields_ptr(void) {
    return (uint32_t)(uintptr_t)g_evt_fields;
}

WASM_EXPORT uint32_t amdvi_get_ivrs_fields_ptr(void) {
    return (uint32_t)(uintptr_t)g_ivrs_fields;
}

WASM_EXPORT uint32_t amdvi_get_ivhd_fields_ptr(void) {
    return (uint32_t)(uintptr_t)g_ivhd_fields;
}

/* ============================================================================
 * 1. 32-byte Device Table Entry (DTE) encode / decode
 *
 * g_dte_fields layout (24 x uint32_t):
 *   [0]  v                (0/1)
 *   [1]  tv               (0/1)
 *   [2]  mode             (0..6)
 *   [3]  pt_root_lo       (bits 31:12 aligned)
 *   [4]  pt_root_hi       (bits 51:32 in low 20 bits)
 *   [5]  domain_id        (0..65535)
 *   [6]  ir               (0/1)
 *   [7]  iw               (0/1)
 *   [8]  sd               (0/1, snoop disable)
 *   [9]  si               (0/1, snoop/int attr)
 *   [10] iotlb_i          (0/1, IOTLB enable)
 *   [11] sys_mgt          (0..3)
 *   [12] iv               (0/1, interrupt map valid)
 *   [13] int_tab_len      (0..10)
 *   [14] int_root_lo      (bits 31:6 aligned)
 *   [15] int_root_hi      (bits 51:32 in low 20 bits)
 *   [16] init_pass        (0/1)
 *   [17] einit_pass       (0/1)
 *   [18] nmi_pass         (0/1)
 *   [19] lint0_pass       (0/1)
 *   [20] lint1_pass       (0/1)
 *   [21] int_ctl          (0..3)
 *   [22] ig               (0/1, ignore unmapped)
 *   [23] had              (0..3, host access dirty)
 * ============================================================================ */

WASM_EXPORT int32_t amdvi_dte_clear(uint8_t *out) {
    if (!out) {
        return AMDVI_ERR_NULL;
    }
    zero_bytes(out, AMDVI_DTE_SIZE);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_dte_encode(
    uint8_t *out,
    uint8_t  v,
    uint8_t  tv,
    uint8_t  mode,
    uint32_t pt_root_lo,
    uint32_t pt_root_hi,
    uint32_t domain_id,
    uint8_t  ir,
    uint8_t  iw,
    uint8_t  sd,
    uint8_t  si,
    uint8_t  iotlb_i,
    uint8_t  sys_mgt
) {
    uint32_t d0 = 0u;
    uint32_t d1 = 0u;
    uint32_t d2 = 0u;
    uint32_t d3 = 0u;

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (mode > AMDVI_DTE_MODE_MAX) {
        return AMDVI_ERR_RANGE;
    }
    if ((pt_root_lo & 0xFFFu) != 0u) {
        return AMDVI_ERR_ALIGN;
    }
    if (domain_id > 0xFFFFu || sys_mgt > 3u) {
        return AMDVI_ERR_RANGE;
    }

    zero_bytes(out, AMDVI_DTE_SIZE);

    if (v)  { d0 |= AMDVI_DTE0_V; }
    if (tv) { d0 |= AMDVI_DTE0_TV; }
    d0 |= ((uint32_t)mode << AMDVI_DTE0_MODE_SHIFT) & AMDVI_DTE0_MODE_MASK;
    d0 |= (pt_root_lo & AMDVI_DTE0_PTR_MASK);

    d1 |= (pt_root_hi & AMDVI_DTE1_PTR_HI_MASK);
    if (ir) { d1 |= AMDVI_DTE1_IR; }
    if (iw) { d1 |= AMDVI_DTE1_IW; }

    d2 |= (domain_id & AMDVI_DTE2_DOMAINID_MASK);

    if (iotlb_i) { d3 |= AMDVI_DTE3_I; }
    if (sd)      { d3 |= AMDVI_DTE3_SD; }
    if (si)      { d3 |= AMDVI_DTE3_SI; }
    d3 |= ((uint32_t)sys_mgt << AMDVI_DTE3_SYSMGT_SHIFT) & AMDVI_DTE3_SYSMGT_MASK;

    write_u32_le(out + 0, d0);
    write_u32_le(out + 4, d1);
    write_u32_le(out + 8, d2);
    write_u32_le(out + 12, d3);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_dte_set_irq_remap(
    uint8_t *dte,
    uint8_t  iv,
    uint8_t  int_tab_len,
    uint32_t int_root_lo,
    uint32_t int_root_hi,
    uint8_t  init_pass,
    uint8_t  einit_pass,
    uint8_t  nmi_pass,
    uint8_t  lint0_pass,
    uint8_t  lint1_pass,
    uint8_t  int_ctl,
    uint8_t  ig
) {
    uint32_t d4 = 0u;
    uint32_t d5 = 0u;

    if (!dte) {
        return AMDVI_ERR_NULL;
    }
    if (int_tab_len > AMDVI_DTE_INTTABLEN_MAX || int_ctl > 3u) {
        return AMDVI_ERR_RANGE;
    }
    if ((int_root_lo & 0x3Fu) != 0u) {
        return AMDVI_ERR_ALIGN;
    }

    if (iv) { d4 |= AMDVI_DTE4_IV; }
    d4 |= ((uint32_t)int_tab_len << AMDVI_DTE4_INTTABLEN_SH) & AMDVI_DTE4_INTTABLEN_MSK;
    if (ig) { d4 |= AMDVI_DTE4_IG; }
    d4 |= (int_root_lo & AMDVI_DTE4_INTPTR_LO_MSK);

    d5 |= (int_root_hi & AMDVI_DTE5_INTPTR_HI_MSK);
    if (init_pass)  { d5 |= AMDVI_DTE5_INITPASS; }
    if (einit_pass) { d5 |= AMDVI_DTE5_EINITPASS; }
    if (nmi_pass)   { d5 |= AMDVI_DTE5_NMIPASS; }
    d5 |= ((uint32_t)int_ctl << AMDVI_DTE5_INTCTL_SHIFT) & AMDVI_DTE5_INTCTL_MASK;
    if (lint0_pass) { d5 |= AMDVI_DTE5_LINT0PASS; }
    if (lint1_pass) { d5 |= AMDVI_DTE5_LINT1PASS; }

    write_u32_le(dte + 16, d4);
    write_u32_le(dte + 20, d5);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_dte_set_extra_flags(
    uint8_t *dte,
    uint8_t  had,
    uint8_t  ppr,
    uint8_t  se,
    uint8_t  sa,
    uint8_t  ioctl,
    uint8_t  cache,
    uint8_t  ex
) {
    uint32_t d0, d1, d3;

    if (!dte) {
        return AMDVI_ERR_NULL;
    }
    if (had > 3u || ioctl > 3u) {
        return AMDVI_ERR_RANGE;
    }

    d0 = read_u32_le(dte + 0);
    d1 = read_u32_le(dte + 4);
    d3 = read_u32_le(dte + 12);

    d0 = (d0 & ~AMDVI_DTE0_HAD_MASK) | (((uint32_t)had << AMDVI_DTE0_HAD_SHIFT) & AMDVI_DTE0_HAD_MASK);

    if (ppr) { d1 |= AMDVI_DTE1_PPR; } else { d1 &= ~AMDVI_DTE1_PPR; }

    if (se)    { d3 |= AMDVI_DTE3_SE; }    else { d3 &= ~AMDVI_DTE3_SE; }
    if (sa)    { d3 |= AMDVI_DTE3_SA; }    else { d3 &= ~AMDVI_DTE3_SA; }
    d3 = (d3 & ~AMDVI_DTE3_IOCTL_MASK) | (((uint32_t)ioctl << AMDVI_DTE3_IOCTL_SHIFT) & AMDVI_DTE3_IOCTL_MASK);
    if (cache) { d3 |= AMDVI_DTE3_CACHE; } else { d3 &= ~AMDVI_DTE3_CACHE; }
    if (ex)    { d3 |= AMDVI_DTE3_EX; }    else { d3 &= ~AMDVI_DTE3_EX; }

    write_u32_le(dte + 0, d0);
    write_u32_le(dte + 4, d1);
    write_u32_le(dte + 12, d3);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_dte_decode(const uint8_t *in, uint32_t in_len) {
    uint32_t d0, d1, d2, d3, d4, d5;

    if (!in) {
        return AMDVI_ERR_NULL;
    }
    if (in_len < AMDVI_DTE_SIZE) {
        return AMDVI_ERR_SIZE;
    }

    d0 = read_u32_le(in + 0);
    d1 = read_u32_le(in + 4);
    d2 = read_u32_le(in + 8);
    d3 = read_u32_le(in + 12);
    d4 = read_u32_le(in + 16);
    d5 = read_u32_le(in + 20);

    g_dte_fields[0]  = (d0 & AMDVI_DTE0_V) ? 1u : 0u;
    g_dte_fields[1]  = (d0 & AMDVI_DTE0_TV) ? 1u : 0u;
    g_dte_fields[2]  = (d0 & AMDVI_DTE0_MODE_MASK) >> AMDVI_DTE0_MODE_SHIFT;
    g_dte_fields[3]  = d0 & AMDVI_DTE0_PTR_MASK;
    g_dte_fields[4]  = d1 & AMDVI_DTE1_PTR_HI_MASK;
    g_dte_fields[5]  = d2 & AMDVI_DTE2_DOMAINID_MASK;
    g_dte_fields[6]  = (d1 & AMDVI_DTE1_IR) ? 1u : 0u;
    g_dte_fields[7]  = (d1 & AMDVI_DTE1_IW) ? 1u : 0u;
    g_dte_fields[8]  = (d3 & AMDVI_DTE3_SD) ? 1u : 0u;
    g_dte_fields[9]  = (d3 & AMDVI_DTE3_SI) ? 1u : 0u;
    g_dte_fields[10] = (d3 & AMDVI_DTE3_I) ? 1u : 0u;
    g_dte_fields[11] = (d3 & AMDVI_DTE3_SYSMGT_MASK) >> AMDVI_DTE3_SYSMGT_SHIFT;
    g_dte_fields[12] = (d4 & AMDVI_DTE4_IV) ? 1u : 0u;
    g_dte_fields[13] = (d4 & AMDVI_DTE4_INTTABLEN_MSK) >> AMDVI_DTE4_INTTABLEN_SH;
    g_dte_fields[14] = d4 & AMDVI_DTE4_INTPTR_LO_MSK;
    g_dte_fields[15] = d5 & AMDVI_DTE5_INTPTR_HI_MSK;
    g_dte_fields[16] = (d5 & AMDVI_DTE5_INITPASS) ? 1u : 0u;
    g_dte_fields[17] = (d5 & AMDVI_DTE5_EINITPASS) ? 1u : 0u;
    g_dte_fields[18] = (d5 & AMDVI_DTE5_NMIPASS) ? 1u : 0u;
    g_dte_fields[19] = (d5 & AMDVI_DTE5_LINT0PASS) ? 1u : 0u;
    g_dte_fields[20] = (d5 & AMDVI_DTE5_LINT1PASS) ? 1u : 0u;
    g_dte_fields[21] = (d5 & AMDVI_DTE5_INTCTL_MASK) >> AMDVI_DTE5_INTCTL_SHIFT;
    g_dte_fields[22] = (d4 & AMDVI_DTE4_IG) ? 1u : 0u;
    g_dte_fields[23] = (d0 & AMDVI_DTE0_HAD_MASK) >> AMDVI_DTE0_HAD_SHIFT;
    return AMDVI_OK;
}

WASM_EXPORT uint32_t amdvi_dte_get_field(uint32_t index) {
    if (index >= 24u) {
        return 0u;
    }
    return g_dte_fields[index];
}

/* ============================================================================
 * 2. 16-byte IOMMU Command Buffer entries encode / decode
 *
 * g_cmd_fields layout (8 x uint32_t):
 *   [0] opcode
 *   [1] device_id / flags (command-specific)
 *   [2] domain_id / queue_id (command-specific)
 *   [3] addr_lo
 *   [4] addr_hi
 *   [5] data_lo (COMPLETION_WAIT store data low) / max_pend
 *   [6] data_hi (COMPLETION_WAIT store data high)
 *   [7] inv_flags (S | PDE<<1 | GN<<2)
 * ============================================================================ */

WASM_EXPORT int32_t amdvi_cmd_encode_completion_wait(
    uint8_t *out,
    uint8_t  store,
    uint8_t  irq,
    uint8_t  flush,
    uint32_t store_addr_lo,
    uint32_t store_addr_hi,
    uint32_t data_lo,
    uint32_t data_hi
) {
    uint32_t d0 = 0u;
    uint32_t d1 = AMDVI_CMD_COMPLETION_WAIT << AMDVI_CMD_OPCODE_SHIFT;

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if ((store_addr_lo & 0x7u) != 0u) {
        return AMDVI_ERR_ALIGN;
    }

    if (store) { d0 |= AMDVI_CMD_CW_S; }
    if (irq)   { d0 |= AMDVI_CMD_CW_I; }
    if (flush) { d0 |= AMDVI_CMD_CW_F; }
    d0 |= (store_addr_lo & 0xFFFFFFF8u);
    d1 |= (store_addr_hi & 0x000FFFFFu);

    write_u32_le(out + 0, d0);
    write_u32_le(out + 4, d1);
    write_u32_le(out + 8, data_lo);
    write_u32_le(out + 12, data_hi);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_cmd_encode_inv_devtab(uint8_t *out, uint32_t device_id) {
    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (device_id > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }
    write_u32_le(out + 0, device_id & 0xFFFFu);
    write_u32_le(out + 4, AMDVI_CMD_INVALIDATE_DEVTAB << AMDVI_CMD_OPCODE_SHIFT);
    write_u32_le(out + 8, 0u);
    write_u32_le(out + 12, 0u);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_cmd_encode_inv_iommu_pages(
    uint8_t *out,
    uint32_t domain_id,
    uint32_t addr_lo,
    uint32_t addr_hi,
    uint8_t  s_flag,
    uint8_t  pde_flag,
    uint8_t  gn_flag
) {
    uint32_t d1 = (AMDVI_CMD_INVALIDATE_IOMMU_PAGES << AMDVI_CMD_OPCODE_SHIFT);
    uint32_t d2 = (addr_lo & 0xFFFFF000u);

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (domain_id > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }
    if ((addr_lo & 0xFFFu) != 0u) {
        return AMDVI_ERR_ALIGN;
    }

    d1 |= (domain_id & 0xFFFFu);
    if (s_flag)   { d2 |= AMDVI_CMD_INV_S; }
    if (pde_flag) { d2 |= AMDVI_CMD_INV_PDE; }
    if (gn_flag)  { d2 |= AMDVI_CMD_INV_GN; }

    write_u32_le(out + 0, 0u);
    write_u32_le(out + 4, d1);
    write_u32_le(out + 8, d2);
    write_u32_le(out + 12, addr_hi);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_cmd_encode_inv_iotlb_pages(
    uint8_t *out,
    uint32_t device_id,
    uint32_t queue_id,
    uint8_t  max_pend,
    uint32_t addr_lo,
    uint32_t addr_hi,
    uint8_t  s_flag,
    uint8_t  gn_flag
) {
    uint32_t d0 = 0u;
    uint32_t d1 = (AMDVI_CMD_INVALIDATE_IOTLB_PAGES << AMDVI_CMD_OPCODE_SHIFT);
    uint32_t d2 = (addr_lo & 0xFFFFF000u);

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (device_id > 0xFFFFu || queue_id > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }
    if ((addr_lo & 0xFFFu) != 0u) {
        return AMDVI_ERR_ALIGN;
    }

    d0 = (device_id & 0xFFFFu) | ((uint32_t)max_pend << 16);
    d1 |= (queue_id & 0xFFFFu);
    if (s_flag)  { d2 |= AMDVI_CMD_INV_S; }
    if (gn_flag) { d2 |= AMDVI_CMD_INV_GN; }

    write_u32_le(out + 0, d0);
    write_u32_le(out + 4, d1);
    write_u32_le(out + 8, d2);
    write_u32_le(out + 12, addr_hi);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_cmd_encode_inv_int_table(uint8_t *out, uint32_t device_id) {
    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (device_id > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }
    write_u32_le(out + 0, device_id & 0xFFFFu);
    write_u32_le(out + 4, AMDVI_CMD_INVALIDATE_INT_TABLE << AMDVI_CMD_OPCODE_SHIFT);
    write_u32_le(out + 8, 0u);
    write_u32_le(out + 12, 0u);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_cmd_decode(const uint8_t *in, uint32_t in_len) {
    uint32_t d0, d1, d2, d3, op, i;

    if (!in) {
        return AMDVI_ERR_NULL;
    }
    if (in_len < AMDVI_CMD_SIZE) {
        return AMDVI_ERR_SIZE;
    }

    for (i = 0; i < 8u; i++) {
        g_cmd_fields[i] = 0u;
    }

    d0 = read_u32_le(in + 0);
    d1 = read_u32_le(in + 4);
    d2 = read_u32_le(in + 8);
    d3 = read_u32_le(in + 12);
    op = (d1 >> AMDVI_CMD_OPCODE_SHIFT) & 0xFu;

    g_cmd_fields[0] = op;

    switch (op) {
    case AMDVI_CMD_COMPLETION_WAIT:
        g_cmd_fields[1] = d0 & 0x7u;
        g_cmd_fields[3] = d0 & 0xFFFFFFF8u;
        g_cmd_fields[4] = d1 & 0x000FFFFFu;
        g_cmd_fields[5] = d2;
        g_cmd_fields[6] = d3;
        return AMDVI_OK;
    case AMDVI_CMD_INVALIDATE_DEVTAB:
    case AMDVI_CMD_INVALIDATE_INT_TABLE:
        g_cmd_fields[1] = d0 & 0xFFFFu;
        return AMDVI_OK;
    case AMDVI_CMD_INVALIDATE_IOMMU_PAGES:
        g_cmd_fields[2] = d1 & 0xFFFFu;
        g_cmd_fields[3] = d2 & 0xFFFFF000u;
        g_cmd_fields[4] = d3;
        g_cmd_fields[7] = d2 & 0x7u;
        return AMDVI_OK;
    case AMDVI_CMD_INVALIDATE_IOTLB_PAGES:
        g_cmd_fields[1] = d0 & 0xFFFFu;
        g_cmd_fields[2] = d1 & 0xFFFFu;
        g_cmd_fields[3] = d2 & 0xFFFFF000u;
        g_cmd_fields[4] = d3;
        g_cmd_fields[5] = (d0 >> 16) & 0xFFu;
        g_cmd_fields[7] = d2 & 0x5u;
        return AMDVI_OK;
    default:
        return AMDVI_ERR_OPCODE;
    }
}

WASM_EXPORT uint32_t amdvi_cmd_get_field(uint32_t index) {
    if (index >= 8u) {
        return 0u;
    }
    return g_cmd_fields[index];
}

/* Ring offset advance helper (16-byte entry stride, power-of-two ring bytes) */
WASM_EXPORT uint32_t amdvi_ring_next_offset(uint32_t offset, uint32_t ring_bytes) {
    if (ring_bytes < AMDVI_CMD_SIZE || (ring_bytes & (AMDVI_CMD_SIZE - 1u)) != 0u) {
        return 0u;
    }
    return (offset + AMDVI_CMD_SIZE) % ring_bytes;
}

WASM_EXPORT uint32_t amdvi_ring_count(uint32_t head, uint32_t tail, uint32_t ring_bytes) {
    uint32_t diff;
    if (ring_bytes < AMDVI_CMD_SIZE || (ring_bytes & (AMDVI_CMD_SIZE - 1u)) != 0u) {
        return 0u;
    }
    if (tail >= head) {
        diff = tail - head;
    } else {
        diff = (ring_bytes - head) + tail;
    }
    return diff >> 4;
}

/* ============================================================================
 * 3. 16-byte IOMMU Event Log entries encode / decode
 *
 * g_evt_fields layout (8 x uint32_t):
 *   [0] event_code
 *   [1] device_id
 *   [2] domain_id
 *   [3] flags (normalized: bit0=GN, bit1=NX, bit2=US, bit3=I, bit4=PR,
 *              bit5=RW, bit6=PE, bit7=RZ, bit8=TR)
 *   [4] addr_lo
 *   [5] addr_hi
 *   [6] raw_dw1
 *   [7] raw_dw0
 * ============================================================================ */

WASM_EXPORT int32_t amdvi_evt_encode(
    uint8_t *out,
    uint8_t  event_code,
    uint32_t device_id,
    uint32_t domain_id,
    uint32_t flags,
    uint32_t addr_lo,
    uint32_t addr_hi
) {
    uint32_t d1;

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (event_code == 0u || event_code > 0x0Fu) {
        return AMDVI_ERR_RANGE;
    }
    if (device_id > 0xFFFFu || domain_id > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }

    d1 = (domain_id & 0xFFFFu)
       | ((flags & 0x0FFFu) << 16)
       | (((uint32_t)event_code & 0xFu) << 28);

    write_u32_le(out + 0, device_id & 0xFFFFu);
    write_u32_le(out + 4, d1);
    write_u32_le(out + 8, addr_lo);
    write_u32_le(out + 12, addr_hi);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_evt_decode(const uint8_t *in, uint32_t in_len) {
    uint32_t d0, d1, d2, d3;

    if (!in) {
        return AMDVI_ERR_NULL;
    }
    if (in_len < AMDVI_EVT_SIZE) {
        return AMDVI_ERR_SIZE;
    }

    d0 = read_u32_le(in + 0);
    d1 = read_u32_le(in + 4);
    d2 = read_u32_le(in + 8);
    d3 = read_u32_le(in + 12);

    g_evt_fields[0] = (d1 >> 28) & 0xFu;
    g_evt_fields[1] = d0 & 0xFFFFu;
    g_evt_fields[2] = d1 & 0xFFFFu;
    g_evt_fields[3] = (d1 >> 16) & 0x0FFFu;
    g_evt_fields[4] = d2;
    g_evt_fields[5] = d3;
    g_evt_fields[6] = d1;
    g_evt_fields[7] = d0;
    return AMDVI_OK;
}

WASM_EXPORT uint32_t amdvi_evt_get_field(uint32_t index) {
    if (index >= 8u) {
        return 0u;
    }
    return g_evt_fields[index];
}

WASM_EXPORT uint32_t amdvi_evt_is_known_code(uint32_t code) {
    return (code >= AMDVI_EVT_ILLEGAL_DEV_TABLE_ENTRY &&
            code <= AMDVI_EVT_EVENT_LOG_OVERFLOW) ? 1u : 0u;
}

/* ============================================================================
 * 4. ACPI IVRS (48-byte header) and IVHD (0x10 / 0x11 / 0x40) encode / decode
 *
 * g_ivrs_fields layout:
 *   [0] length
 *   [1] revision
 *   [2] checksum
 *   [3] oem_revision
 *   [4] creator_id
 *   [5] creator_revision
 *   [6] iv_info
 *   [7] efr_sup         (iv_info bit 0)
 *   [8] dma_remap_sup   (iv_info bit 1)
 *   [9] gva_size        (iv_info bits 7:5)
 *   [10] pa_size        (iv_info bits 14:8)
 *   [11] ht_ats_resv    (iv_info bit 22)
 *   [12] reserved_lo    (bytes 40..43)
 *   [13] reserved_hi    (bytes 44..47)
 *   [14] checksum_valid (1 if mod-256 sum of table bytes == 0, else 0)
 *   [15] reserved
 *
 * g_ivhd_fields layout:
 *   [0] type            (0x10, 0x11, 0x40)
 *   [1] flags
 *   [2] length
 *   [3] device_id
 *   [4] cap_offset
 *   [5] iommu_base_lo
 *   [6] iommu_base_hi
 *   [7] pci_segment
 *   [8] iommu_info
 *   [9] iommu_feat_info
 *   [10] efr_lo         (0x11/0x40 only, else 0)
 *   [11] efr_hi         (0x11/0x40 only, else 0)
 * ============================================================================ */

WASM_EXPORT uint8_t amdvi_acpi_checksum_compute(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!buf) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        sum += (uint32_t)buf[i];
    }
    return (uint8_t)(0u - (sum & 0xFFu));
}

WASM_EXPORT uint32_t amdvi_acpi_checksum_verify(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!buf || len == 0u) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        sum += (uint32_t)buf[i];
    }
    return ((sum & 0xFFu) == 0u) ? 1u : 0u;
}

WASM_EXPORT int32_t amdvi_ivrs_encode_header(
    uint8_t *out,
    uint32_t total_len,
    uint8_t  revision,
    uint32_t oem_revision,
    uint32_t creator_id,
    uint32_t creator_revision,
    uint32_t iv_info,
    uint32_t efr_lo,
    uint32_t efr_hi
) {
    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (total_len < AMDVI_IVRS_HDR_SIZE) {
        return AMDVI_ERR_SIZE;
    }

    zero_bytes(out, AMDVI_IVRS_HDR_SIZE);

    out[0] = (uint8_t)'I';
    out[1] = (uint8_t)'V';
    out[2] = (uint8_t)'R';
    out[3] = (uint8_t)'S';
    write_u32_le(out + 4, total_len);
    out[8] = revision;
    out[9] = 0u; /* checksum filled after caller appends entries or via finalize */

    /* Default OEMID ("AMD   ") and OEMTableID ("AMDVI   ") */
    out[10] = (uint8_t)'A'; out[11] = (uint8_t)'M'; out[12] = (uint8_t)'D';
    out[13] = (uint8_t)' '; out[14] = (uint8_t)' '; out[15] = (uint8_t)' ';
    out[16] = (uint8_t)'A'; out[17] = (uint8_t)'M'; out[18] = (uint8_t)'D';
    out[19] = (uint8_t)'V'; out[20] = (uint8_t)'I';
    out[21] = (uint8_t)' '; out[22] = (uint8_t)' '; out[23] = (uint8_t)' ';

    write_u32_le(out + 24, oem_revision);
    write_u32_le(out + 28, creator_id);
    write_u32_le(out + 32, creator_revision);
    write_u32_le(out + 36, iv_info);
    write_u32_le(out + 40, efr_lo);
    write_u32_le(out + 44, efr_hi);

    out[9] = amdvi_acpi_checksum_compute(out, total_len);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_ivrs_finalize_checksum(uint8_t *table, uint32_t total_len) {
    if (!table) {
        return AMDVI_ERR_NULL;
    }
    if (total_len < AMDVI_IVRS_HDR_SIZE) {
        return AMDVI_ERR_SIZE;
    }
    table[9] = 0u;
    write_u32_le(table + 4, total_len);
    table[9] = amdvi_acpi_checksum_compute(table, total_len);
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_ivrs_decode_header(const uint8_t *in, uint32_t in_len) {
    uint32_t table_len, iv_info, i;

    if (!in) {
        return AMDVI_ERR_NULL;
    }
    if (in_len < AMDVI_IVRS_HDR_SIZE) {
        return AMDVI_ERR_SIZE;
    }
    if (in[0] != (uint8_t)'I' || in[1] != (uint8_t)'V' ||
        in[2] != (uint8_t)'R' || in[3] != (uint8_t)'S') {
        return AMDVI_ERR_SIGNATURE;
    }

    for (i = 0; i < 16u; i++) {
        g_ivrs_fields[i] = 0u;
    }

    table_len = read_u32_le(in + 4);
    iv_info = read_u32_le(in + 36);

    g_ivrs_fields[0]  = table_len;
    g_ivrs_fields[1]  = (uint32_t)in[8];
    g_ivrs_fields[2]  = (uint32_t)in[9];
    g_ivrs_fields[3]  = read_u32_le(in + 24);
    g_ivrs_fields[4]  = read_u32_le(in + 28);
    g_ivrs_fields[5]  = read_u32_le(in + 32);
    g_ivrs_fields[6]  = iv_info;
    g_ivrs_fields[7]  = (iv_info & AMDVI_IVINFO_EFRSUP) ? 1u : 0u;
    g_ivrs_fields[8]  = (iv_info & AMDVI_IVINFO_DMAREMAP) ? 1u : 0u;
    g_ivrs_fields[9]  = (iv_info & AMDVI_IVINFO_GVASIZE_MSK) >> AMDVI_IVINFO_GVASIZE_SH;
    g_ivrs_fields[10] = (iv_info & AMDVI_IVINFO_PASIZE_MSK) >> AMDVI_IVINFO_PASIZE_SH;
    g_ivrs_fields[11] = (iv_info & AMDVI_IVINFO_HTATSRESV) ? 1u : 0u;
    g_ivrs_fields[12] = read_u32_le(in + 40);
    g_ivrs_fields[13] = read_u32_le(in + 44);
    if (table_len >= AMDVI_IVRS_HDR_SIZE && table_len <= in_len) {
        g_ivrs_fields[14] = amdvi_acpi_checksum_verify(in, table_len);
    } else {
        g_ivrs_fields[14] = 0u;
    }
    return AMDVI_OK;
}

WASM_EXPORT uint32_t amdvi_ivrs_get_field(uint32_t index) {
    if (index >= 16u) {
        return 0u;
    }
    return g_ivrs_fields[index];
}

WASM_EXPORT int32_t amdvi_ivhd_encode_header(
    uint8_t *out,
    uint8_t  type,
    uint8_t  flags,
    uint32_t length,
    uint32_t device_id,
    uint32_t cap_offset,
    uint32_t iommu_base_lo,
    uint32_t iommu_base_hi,
    uint32_t pci_segment,
    uint32_t iommu_info,
    uint32_t iommu_feat_info,
    uint32_t efr_lo,
    uint32_t efr_hi
) {
    uint32_t min_len;

    if (!out) {
        return AMDVI_ERR_NULL;
    }
    if (type == AMDVI_IVHD_TYPE_10) {
        min_len = AMDVI_IVHD_10_HDR_SIZE;
    } else if (type == AMDVI_IVHD_TYPE_11 || type == AMDVI_IVHD_TYPE_40) {
        min_len = AMDVI_IVHD_11_HDR_SIZE;
    } else {
        return AMDVI_ERR_TYPE;
    }
    if (length < min_len || length > 0xFFFFu) {
        return AMDVI_ERR_SIZE;
    }
    if (device_id > 0xFFFFu || cap_offset > 0xFFFFu ||
        pci_segment > 0xFFFFu || iommu_info > 0xFFFFu) {
        return AMDVI_ERR_RANGE;
    }

    zero_bytes(out, min_len);

    out[0] = type;
    out[1] = flags;
    write_u16_le(out + 2, (uint16_t)length);
    write_u16_le(out + 4, (uint16_t)device_id);
    write_u16_le(out + 6, (uint16_t)cap_offset);
    write_u32_le(out + 8, iommu_base_lo);
    write_u32_le(out + 12, iommu_base_hi);
    write_u16_le(out + 16, (uint16_t)pci_segment);
    write_u16_le(out + 18, (uint16_t)iommu_info);
    write_u32_le(out + 20, iommu_feat_info);

    if (min_len == AMDVI_IVHD_11_HDR_SIZE) {
        write_u32_le(out + 24, efr_lo);
        write_u32_le(out + 28, efr_hi);
        /* bytes 32..39 remain zero (reserved) */
    }
    return AMDVI_OK;
}

WASM_EXPORT int32_t amdvi_ivhd_decode_header(const uint8_t *in, uint32_t in_len) {
    uint8_t type;
    uint32_t i, min_len;

    if (!in) {
        return AMDVI_ERR_NULL;
    }
    if (in_len < AMDVI_IVHD_10_HDR_SIZE) {
        return AMDVI_ERR_SIZE;
    }

    type = in[0];
    if (type == AMDVI_IVHD_TYPE_10) {
        min_len = AMDVI_IVHD_10_HDR_SIZE;
    } else if (type == AMDVI_IVHD_TYPE_11 || type == AMDVI_IVHD_TYPE_40) {
        min_len = AMDVI_IVHD_11_HDR_SIZE;
    } else {
        return AMDVI_ERR_TYPE;
    }
    if (in_len < min_len) {
        return AMDVI_ERR_SIZE;
    }

    for (i = 0; i < 16u; i++) {
        g_ivhd_fields[i] = 0u;
    }

    g_ivhd_fields[0] = (uint32_t)type;
    g_ivhd_fields[1] = (uint32_t)in[1];
    g_ivhd_fields[2] = (uint32_t)read_u16_le(in + 2);
    g_ivhd_fields[3] = (uint32_t)read_u16_le(in + 4);
    g_ivhd_fields[4] = (uint32_t)read_u16_le(in + 6);
    g_ivhd_fields[5] = read_u32_le(in + 8);
    g_ivhd_fields[6] = read_u32_le(in + 12);
    g_ivhd_fields[7] = (uint32_t)read_u16_le(in + 16);
    g_ivhd_fields[8] = (uint32_t)read_u16_le(in + 18);
    g_ivhd_fields[9] = read_u32_le(in + 20);
    if (min_len == AMDVI_IVHD_11_HDR_SIZE) {
        g_ivhd_fields[10] = read_u32_le(in + 24);
        g_ivhd_fields[11] = read_u32_le(in + 28);
    }
    return AMDVI_OK;
}

WASM_EXPORT uint32_t amdvi_ivhd_get_field(uint32_t index) {
    if (index >= 16u) {
        return 0u;
    }
    return g_ivhd_fields[index];
}

/* ============================================================================
 * 5. MMIO Control / Status Register bitfield helpers
 * ============================================================================ */

WASM_EXPORT uint32_t amdvi_mmio_offset(uint32_t reg_id) {
    switch (reg_id) {
    case 0u:  return AMDVI_MMIO_DEVTAB_BASE;
    case 1u:  return AMDVI_MMIO_CMDBUF_BASE;
    case 2u:  return AMDVI_MMIO_EVTLOG_BASE;
    case 3u:  return AMDVI_MMIO_CONTROL;
    case 4u:  return AMDVI_MMIO_EXCL_BASE;
    case 5u:  return AMDVI_MMIO_EXCL_LIMIT;
    case 6u:  return AMDVI_MMIO_EXT_FEATURES;
    case 7u:  return AMDVI_MMIO_CMDBUF_HEAD;
    case 8u:  return AMDVI_MMIO_CMDBUF_TAIL;
    case 9u:  return AMDVI_MMIO_EVTLOG_HEAD;
    case 10u: return AMDVI_MMIO_EVTLOG_TAIL;
    case 11u: return AMDVI_MMIO_STATUS;
    default:  return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t amdvi_ctrl_encode(
    uint8_t iommu_en,
    uint8_t ht_tun_en,
    uint8_t event_log_en,
    uint8_t event_int_en,
    uint8_t com_wait_int_en,
    uint8_t inv_timeout,
    uint8_t cmd_buf_en,
    uint8_t int_remap_en
) {
    uint32_t v = 0u;
    if (iommu_en)        { v |= AMDVI_CTRL_IOMMU_EN; }
    if (ht_tun_en)       { v |= AMDVI_CTRL_HTTUN_EN; }
    if (event_log_en)    { v |= AMDVI_CTRL_EVENTLOG_EN; }
    if (event_int_en)    { v |= AMDVI_CTRL_EVENTINT_EN; }
    if (com_wait_int_en) { v |= AMDVI_CTRL_COMWAITINT_EN; }
    v |= (((uint32_t)inv_timeout & 7u) << AMDVI_CTRL_INVTIMEOUT_SH);
    if (cmd_buf_en)      { v |= AMDVI_CTRL_CMDBUF_EN; }
    if (int_remap_en)    { v |= AMDVI_CTRL_INTREMAP_EN; }
    return v;
}

WASM_EXPORT uint32_t amdvi_ctrl_get_bit(uint32_t ctrl, uint32_t field_id) {
    switch (field_id) {
    case 0u:  return (ctrl & AMDVI_CTRL_IOMMU_EN) ? 1u : 0u;
    case 1u:  return (ctrl & AMDVI_CTRL_HTTUN_EN) ? 1u : 0u;
    case 2u:  return (ctrl & AMDVI_CTRL_EVENTLOG_EN) ? 1u : 0u;
    case 3u:  return (ctrl & AMDVI_CTRL_EVENTINT_EN) ? 1u : 0u;
    case 4u:  return (ctrl & AMDVI_CTRL_COMWAITINT_EN) ? 1u : 0u;
    case 5u:  return (ctrl & AMDVI_CTRL_INVTIMEOUT_MK) >> AMDVI_CTRL_INVTIMEOUT_SH;
    case 6u:  return (ctrl & AMDVI_CTRL_CMDBUF_EN) ? 1u : 0u;
    case 7u:  return (ctrl & AMDVI_CTRL_INTREMAP_EN) ? 1u : 0u;
    case 8u:  return (ctrl & AMDVI_CTRL_PASSPW) ? 1u : 0u;
    case 9u:  return (ctrl & AMDVI_CTRL_COHERENT) ? 1u : 0u;
    case 10u: return (ctrl & AMDVI_CTRL_PPR_EN) ? 1u : 0u;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t amdvi_status_encode(
    uint8_t event_overflow,
    uint8_t event_log_int,
    uint8_t com_wait_int,
    uint8_t event_log_run,
    uint8_t cmd_buf_run
) {
    uint32_t v = 0u;
    if (event_overflow) { v |= AMDVI_STS_EVENT_OVERFLOW; }
    if (event_log_int)  { v |= AMDVI_STS_EVENTLOG_INT; }
    if (com_wait_int)   { v |= AMDVI_STS_COMWAIT_INT; }
    if (event_log_run)  { v |= AMDVI_STS_EVENTLOG_RUN; }
    if (cmd_buf_run)    { v |= AMDVI_STS_CMDBUF_RUN; }
    return v;
}

WASM_EXPORT uint32_t amdvi_status_get_bit(uint32_t status, uint32_t field_id) {
    switch (field_id) {
    case 0u: return (status & AMDVI_STS_EVENT_OVERFLOW) ? 1u : 0u;
    case 1u: return (status & AMDVI_STS_EVENTLOG_INT) ? 1u : 0u;
    case 2u: return (status & AMDVI_STS_COMWAIT_INT) ? 1u : 0u;
    case 3u: return (status & AMDVI_STS_EVENTLOG_RUN) ? 1u : 0u;
    case 4u: return (status & AMDVI_STS_CMDBUF_RUN) ? 1u : 0u;
    case 5u: return (status & AMDVI_STS_PPR_OVERFLOW) ? 1u : 0u;
    case 6u: return (status & AMDVI_STS_PPR_INT) ? 1u : 0u;
    case 7u: return (status & AMDVI_STS_PPRLOG_RUN) ? 1u : 0u;
    default: return 0u;
    }
}

/* Optional buffer copy helper for convenience in wasm tests */
WASM_EXPORT void amdvi_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    if (!dst || !src) {
        return;
    }
    copy_bytes(dst, src, len);
}
