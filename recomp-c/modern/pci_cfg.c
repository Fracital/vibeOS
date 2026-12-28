/*
 * Standalone freestanding wasm32 PCI Local Bus 3.0 / PCIe 256-byte Type 0 and
 * Type 1 configuration space encoder/decoder, 32/64-bit BAR sizing mask handler,
 * class/subclass/progIF classifier, and cycle-safe capability list walker.
 *
 * Implements:
 *   1. 0xCF8 CONFIG_ADDRESS pack/unpack (enable bit 31, bus, device, function,
 *      DWORD-aligned register offset, BDF packing helpers).
 *   2. Type 0 / Type 1 256-byte configuration space read/write (byte, word,
 *      dword) with RO, RW, and W1C masks, BAR sizing probe on 0xFFFFFFFF
 *      writes, Expansion ROM sizing probe, and Type 1 bridge window decoders.
 *   3. 32-bit / 64-bit MMIO and I/O BAR decoder with sizing mask conversion.
 *   4. PCI base class, subclass, and programming interface name classifier.
 *   5. Cycle-safe capability pointer walker using a 64-bit DWORD-slot bitmap,
 *      with decoders for PM (0x01), MSI (0x05), Vendor-Specific (0x09),
 *      PCIe (0x10), and MSI-X (0x11).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (unsigned BYTE for 8-bit JS wasm ABI safety) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module version and sizing constants ---- */

#define PCI_CFG_MODULE_VERSION      0x00010000u
#define PCI_CFG_SPACE_SIZE          256u
#define PCI_CFG_HEADER_SIZE         64u
#define PCI_CFG_SCRATCH_SIZE        4096u
#define PCI_CFG_MAX_CAPS            48u

/* ---- Error codes ---- */

#define PCI_OK                       0
#define PCI_ERR_NULL                (-1)
#define PCI_ERR_BOUNDS              (-2)
#define PCI_ERR_ALIGN               (-3)
#define PCI_ERR_INDEX               (-4)
#define PCI_ERR_HEADER_TYPE         (-5)
#define PCI_ERR_UPPER_HALF          (-6)
#define PCI_ERR_BAD_CAP             (-7)
#define PCI_ERR_CYCLE               (-8)
#define PCI_ERR_SIZE                (-9)

/* ---- 0xCF8 CONFIG_ADDRESS bit layout ---- */

#define PCI_CF8_ENABLE              0x80000000u
#define PCI_CF8_RESERVED_MASK       0x7F000003u
#define PCI_CF8_BUS_SHIFT           16u
#define PCI_CF8_DEV_SHIFT           11u
#define PCI_CF8_FUNC_SHIFT          8u
#define PCI_CF8_REG_MASK            0xFCu

/* ---- Standard header register offsets ---- */

#define PCI_REG_VENDOR_ID           0x00u
#define PCI_REG_DEVICE_ID           0x02u
#define PCI_REG_COMMAND             0x04u
#define PCI_REG_STATUS              0x06u
#define PCI_REG_REVISION_ID         0x08u
#define PCI_REG_PROG_IF             0x09u
#define PCI_REG_SUBCLASS            0x0Au
#define PCI_REG_BASE_CLASS          0x0Bu
#define PCI_REG_CACHE_LINE_SIZE     0x0Cu
#define PCI_REG_LATENCY_TIMER       0x0Du
#define PCI_REG_HEADER_TYPE         0x0Eu
#define PCI_REG_BIST                0x0Fu
#define PCI_REG_BAR0                0x10u
#define PCI_REG_CAP_PTR             0x34u
#define PCI_REG_INT_LINE            0x3Cu
#define PCI_REG_INT_PIN             0x3Du

/* Type 0 specific offsets */
#define PCI_REG_T0_CARDBUS_CIS      0x28u
#define PCI_REG_T0_SUBSYS_VENDOR    0x2Cu
#define PCI_REG_T0_SUBSYS_ID        0x2Eu
#define PCI_REG_T0_ROM_BASE         0x30u
#define PCI_REG_T0_MIN_GNT          0x3Eu
#define PCI_REG_T0_MAX_LAT          0x3Fu

/* Type 1 specific offsets */
#define PCI_REG_T1_PRIMARY_BUS      0x18u
#define PCI_REG_T1_SECONDARY_BUS    0x19u
#define PCI_REG_T1_SUBORDINATE_BUS  0x1Au
#define PCI_REG_T1_SEC_LATENCY      0x1Bu
#define PCI_REG_T1_IO_BASE          0x1Cu
#define PCI_REG_T1_IO_LIMIT         0x1Du
#define PCI_REG_T1_SEC_STATUS       0x1Eu
#define PCI_REG_T1_MEM_BASE         0x20u
#define PCI_REG_T1_MEM_LIMIT        0x22u
#define PCI_REG_T1_PREF_MEM_BASE    0x24u
#define PCI_REG_T1_PREF_MEM_LIMIT   0x26u
#define PCI_REG_T1_PREF_BASE_HI     0x28u
#define PCI_REG_T1_PREF_LIMIT_HI    0x2Cu
#define PCI_REG_T1_IO_BASE_HI       0x30u
#define PCI_REG_T1_IO_LIMIT_HI      0x32u
#define PCI_REG_T1_ROM_BASE         0x38u
#define PCI_REG_T1_BRIDGE_CTRL      0x3Eu

/* Header types */
#define PCI_HEADER_TYPE_MASK        0x7Fu
#define PCI_HEADER_MULTIFUNC        0x80u
#define PCI_HEADER_TYPE_NORMAL      0x00u
#define PCI_HEADER_TYPE_BRIDGE      0x01u
#define PCI_HEADER_TYPE_CARDBUS     0x02u

/* Status bits */
#define PCI_STATUS_CAP_LIST         0x0010u
#define PCI_STATUS_W1C_MASK         0xF900u

/* Command writable bits (PCI 3.0) */
#define PCI_CMD_WRITABLE_MASK       0x05FFu

/* Bridge control writable bits */
#define PCI_BCTRL_WRITABLE_MASK     0x0FFFu

/* BAR constants */
#define PCI_BAR_SPACE_IO            0x00000001u
#define PCI_BAR_MEM_TYPE_MASK       0x00000006u
#define PCI_BAR_MEM_TYPE_32         0x00000000u
#define PCI_BAR_MEM_TYPE_1M         0x00000002u
#define PCI_BAR_MEM_TYPE_64         0x00000004u
#define PCI_BAR_MEM_PREFETCH        0x00000008u
#define PCI_BAR_IO_ADDR_MASK        0xFFFFFFFCu
#define PCI_BAR_MEM_ADDR_MASK       0xFFFFFFF0u
#define PCI_ROM_ENABLE              0x00000001u
#define PCI_ROM_ADDR_MASK           0xFFFFF800u

/* Decoded BAR kinds */
#define PCI_BAR_KIND_NONE           0u
#define PCI_BAR_KIND_IO             1u
#define PCI_BAR_KIND_MMIO32         2u
#define PCI_BAR_KIND_MMIO64         3u
#define PCI_BAR_KIND_MMIO_1M        4u

/* Capability IDs */
#define PCI_CAP_ID_PM               0x01u
#define PCI_CAP_ID_AGP              0x02u
#define PCI_CAP_ID_VPD              0x03u
#define PCI_CAP_ID_SLOTID           0x04u
#define PCI_CAP_ID_MSI              0x05u
#define PCI_CAP_ID_CHSWP            0x06u
#define PCI_CAP_ID_PCIX             0x07u
#define PCI_CAP_ID_HT               0x08u
#define PCI_CAP_ID_VNDR             0x09u
#define PCI_CAP_ID_DBG              0x0Au
#define PCI_CAP_ID_CCRC             0x0Bu
#define PCI_CAP_ID_SHPC             0x0Cu
#define PCI_CAP_ID_SSVID            0x0Du
#define PCI_CAP_ID_AGP3             0x0Eu
#define PCI_CAP_ID_SECDEV           0x0Fu
#define PCI_CAP_ID_EXP              0x10u
#define PCI_CAP_ID_MSIX             0x11u
#define PCI_CAP_ID_SATA             0x12u
#define PCI_CAP_ID_AF               0x13u
#define PCI_CAP_ID_EA               0x14u
#define PCI_CAP_ID_FPB              0x15u

/* ---- Internal static state (no large stack allocations) ---- */

static BYTE  g_scratch[PCI_CFG_SCRATCH_SIZE];
static BYTE  g_dev_cfg[PCI_CFG_SPACE_SIZE];
static BYTE  g_dev_wmask[PCI_CFG_SPACE_SIZE];
static BYTE  g_dev_w1c[PCI_CFG_SPACE_SIZE];
static DWORD g_dev_bar_addr_mask[6];
static DWORD g_dev_bar_fixed_bits[6];
static BYTE  g_dev_bar_enabled[6];
static BYTE  g_dev_bar_is_upper64[6];
static DWORD g_dev_rom_addr_mask;
static BYTE  g_dev_rom_enabled;
static BYTE  g_dev_bus;
static BYTE  g_dev_slot;
static BYTE  g_dev_func;

/* ---- Freestanding memory and LE helpers (no libc imports) ---- */

INTERNAL void pci_memzero(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL WORD pci_read_u16_le(const BYTE *buf, DWORD off) {
    return (WORD)((WORD)buf[off] | ((WORD)buf[off + 1u] << 8));
}

INTERNAL DWORD pci_read_u32_le(const BYTE *buf, DWORD off) {
    return ((DWORD)buf[off]) |
           ((DWORD)buf[off + 1u] << 8) |
           ((DWORD)buf[off + 2u] << 16) |
           ((DWORD)buf[off + 3u] << 24);
}

INTERNAL void pci_write_u16_le(BYTE *buf, DWORD off, WORD val) {
    buf[off]      = (BYTE)(val & 0xFFu);
    buf[off + 1u] = (BYTE)((val >> 8) & 0xFFu);
}

INTERNAL void pci_write_u32_le(BYTE *buf, DWORD off, DWORD val) {
    buf[off]      = (BYTE)(val & 0xFFu);
    buf[off + 1u] = (BYTE)((val >> 8) & 0xFFu);
    buf[off + 2u] = (BYTE)((val >> 16) & 0xFFu);
    buf[off + 3u] = (BYTE)((val >> 24) & 0xFFu);
}

INTERNAL DWORD pci_is_pow2_u32(DWORD v) {
    return (v != 0u && (v & (v - 1u)) == 0u) ? 1u : 0u;
}

INTERNAL DWORD pci_is_pow2_u64(QWORD v) {
    return (v != 0ULL && (v & (v - 1ULL)) == 0ULL) ? 1u : 0u;
}

INTERNAL DWORD pci_append_str(BYTE *dst, DWORD cap, DWORD pos, const char *s) {
    if (s == NULL) {
        return pos;
    }
    while (*s != '\0') {
        if (pos + 1u < cap) {
            dst[pos] = (BYTE)(*s);
        }
        pos++;
        s++;
    }
    return pos;
}

INTERNAL DWORD pci_rom_offset_for_cfg(const BYTE *cfg) {
    BYTE ht = (BYTE)(cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK);
    if (ht == PCI_HEADER_TYPE_NORMAL) {
        return PCI_REG_T0_ROM_BASE;
    }
    if (ht == PCI_HEADER_TYPE_BRIDGE) {
        return PCI_REG_T1_ROM_BASE;
    }
    return 0u;
}

/* ---- Module metadata and buffer accessors ---- */

WASM_EXPORT DWORD pci_cfg_version(void) {
    return PCI_CFG_MODULE_VERSION;
}

WASM_EXPORT BYTE *pci_cfg_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD pci_cfg_scratch_size(void) {
    return PCI_CFG_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *pci_cfg_device_buf_ptr(void) {
    return g_dev_cfg;
}

WASM_EXPORT BYTE *pci_cfg_device_wmask_ptr(void) {
    return g_dev_wmask;
}

WASM_EXPORT BYTE *pci_cfg_device_w1c_ptr(void) {
    return g_dev_w1c;
}

/* ---- 0xCF8 CONFIG_ADDRESS pack/unpack ---- */

WASM_EXPORT DWORD pci_cf8_pack(BYTE bus, BYTE dev, BYTE func, BYTE reg, DWORD enable) {
    DWORD addr = 0u;
    if (enable != 0u) {
        addr |= PCI_CF8_ENABLE;
    }
    addr |= ((DWORD)bus << PCI_CF8_BUS_SHIFT);
    addr |= ((DWORD)(dev & 0x1Fu) << PCI_CF8_DEV_SHIFT);
    addr |= ((DWORD)(func & 0x07u) << PCI_CF8_FUNC_SHIFT);
    addr |= (DWORD)(reg & PCI_CF8_REG_MASK);
    return addr;
}

WASM_EXPORT DWORD pci_cf8_unpack_enable(DWORD cf8) {
    return (cf8 & PCI_CF8_ENABLE) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD pci_cf8_unpack_bus(DWORD cf8) {
    return (cf8 >> PCI_CF8_BUS_SHIFT) & 0xFFu;
}

WASM_EXPORT DWORD pci_cf8_unpack_dev(DWORD cf8) {
    return (cf8 >> PCI_CF8_DEV_SHIFT) & 0x1Fu;
}

WASM_EXPORT DWORD pci_cf8_unpack_func(DWORD cf8) {
    return (cf8 >> PCI_CF8_FUNC_SHIFT) & 0x07u;
}

WASM_EXPORT DWORD pci_cf8_unpack_reg(DWORD cf8) {
    return cf8 & PCI_CF8_REG_MASK;
}

WASM_EXPORT WORD pci_bdf_pack(BYTE bus, BYTE dev, BYTE func) {
    return (WORD)(((WORD)bus << 8) | ((WORD)(dev & 0x1Fu) << 3) | (WORD)(func & 0x07u));
}

WASM_EXPORT DWORD pci_bdf_bus(WORD bdf) {
    return ((DWORD)bdf >> 8) & 0xFFu;
}

WASM_EXPORT DWORD pci_bdf_dev(WORD bdf) {
    return ((DWORD)bdf >> 3) & 0x1Fu;
}

WASM_EXPORT DWORD pci_bdf_func(WORD bdf) {
    return (DWORD)bdf & 0x07u;
}

WASM_EXPORT DWORD pci_cf8_unpack_bdf(DWORD cf8) {
    return (DWORD)pci_bdf_pack(
        (BYTE)pci_cf8_unpack_bus(cf8),
        (BYTE)pci_cf8_unpack_dev(cf8),
        (BYTE)pci_cf8_unpack_func(cf8)
    );
}

WASM_EXPORT DWORD pci_cf8_is_valid(DWORD cf8) {
    if ((cf8 & PCI_CF8_ENABLE) == 0u) {
        return 0u;
    }
    if ((cf8 & PCI_CF8_RESERVED_MASK) != 0u) {
        return 0u;
    }
    return 1u;
}

/* Writes [enable, bus, dev, func, reg_aligned] into out5. */
WASM_EXPORT INT32 pci_cf8_unpack_all(DWORD cf8, DWORD *out5) {
    if (out5 == NULL) {
        return PCI_ERR_NULL;
    }
    out5[0] = pci_cf8_unpack_enable(cf8);
    out5[1] = pci_cf8_unpack_bus(cf8);
    out5[2] = pci_cf8_unpack_dev(cf8);
    out5[3] = pci_cf8_unpack_func(cf8);
    out5[4] = pci_cf8_unpack_reg(cf8);
    return PCI_OK;
}

/* ---- Config space initialization ---- */

INTERNAL void pci_apply_default_masks(BYTE *wmask, BYTE *w1c, BYTE header_type) {
    BYTE ht = (BYTE)(header_type & PCI_HEADER_TYPE_MASK);
    pci_memzero(wmask, PCI_CFG_SPACE_SIZE);
    pci_memzero(w1c, PCI_CFG_SPACE_SIZE);

    /* Common header writable masks */
    pci_write_u16_le(wmask, PCI_REG_COMMAND, PCI_CMD_WRITABLE_MASK);
    pci_write_u16_le(w1c, PCI_REG_STATUS, PCI_STATUS_W1C_MASK);
    wmask[PCI_REG_CACHE_LINE_SIZE] = 0xFFu;
    wmask[PCI_REG_LATENCY_TIMER]   = 0xFFu;
    wmask[PCI_REG_BIST]            = 0x40u; /* Start BIST bit */
    wmask[PCI_REG_INT_LINE]        = 0xFFu;

    if (ht == PCI_HEADER_TYPE_NORMAL) {
        /* BAR0..BAR5 default writable until configured with sizing mask */
        DWORD i;
        for (i = 0u; i < 6u; ++i) {
            pci_write_u32_le(wmask, PCI_REG_BAR0 + i * 4u, 0x00000000u);
        }
        pci_write_u32_le(wmask, PCI_REG_T0_ROM_BASE, 0x00000000u);
    } else if (ht == PCI_HEADER_TYPE_BRIDGE) {
        pci_write_u32_le(wmask, PCI_REG_BAR0, 0x00000000u);
        pci_write_u32_le(wmask, PCI_REG_BAR0 + 4u, 0x00000000u);
        wmask[PCI_REG_T1_PRIMARY_BUS]     = 0xFFu;
        wmask[PCI_REG_T1_SECONDARY_BUS]   = 0xFFu;
        wmask[PCI_REG_T1_SUBORDINATE_BUS] = 0xFFu;
        wmask[PCI_REG_T1_SEC_LATENCY]     = 0xFFu;
        wmask[PCI_REG_T1_IO_BASE]         = 0xF0u;
        wmask[PCI_REG_T1_IO_LIMIT]        = 0xF0u;
        pci_write_u16_le(w1c, PCI_REG_T1_SEC_STATUS, PCI_STATUS_W1C_MASK);
        pci_write_u16_le(wmask, PCI_REG_T1_MEM_BASE, 0xFFF0u);
        pci_write_u16_le(wmask, PCI_REG_T1_MEM_LIMIT, 0xFFF0u);
        pci_write_u16_le(wmask, PCI_REG_T1_PREF_MEM_BASE, 0xFFF0u);
        pci_write_u16_le(wmask, PCI_REG_T1_PREF_MEM_LIMIT, 0xFFF0u);
        pci_write_u32_le(wmask, PCI_REG_T1_PREF_BASE_HI, 0xFFFFFFFFu);
        pci_write_u32_le(wmask, PCI_REG_T1_PREF_LIMIT_HI, 0xFFFFFFFFu);
        pci_write_u16_le(wmask, PCI_REG_T1_IO_BASE_HI, 0xFFFFu);
        pci_write_u16_le(wmask, PCI_REG_T1_IO_LIMIT_HI, 0xFFFFu);
        pci_write_u32_le(wmask, PCI_REG_T1_ROM_BASE, 0x00000000u);
        pci_write_u16_le(wmask, PCI_REG_T1_BRIDGE_CTRL, PCI_BCTRL_WRITABLE_MASK);
    }
}

WASM_EXPORT INT32 pci_cfg_init(
    BYTE *cfg,
    BYTE *wmask,
    BYTE *w1c,
    WORD vendor,
    WORD device,
    BYTE base_class,
    BYTE sub_class,
    BYTE prog_if,
    BYTE rev,
    BYTE header_type
) {
    BYTE ht = (BYTE)(header_type & PCI_HEADER_TYPE_MASK);
    if (cfg == NULL || wmask == NULL || w1c == NULL) {
        return PCI_ERR_NULL;
    }
    if (ht != PCI_HEADER_TYPE_NORMAL && ht != PCI_HEADER_TYPE_BRIDGE) {
        return PCI_ERR_HEADER_TYPE;
    }

    pci_memzero(cfg, PCI_CFG_SPACE_SIZE);
    pci_apply_default_masks(wmask, w1c, header_type);

    pci_write_u16_le(cfg, PCI_REG_VENDOR_ID, vendor);
    pci_write_u16_le(cfg, PCI_REG_DEVICE_ID, device);
    cfg[PCI_REG_REVISION_ID] = rev;
    cfg[PCI_REG_PROG_IF]     = prog_if;
    cfg[PCI_REG_SUBCLASS]    = sub_class;
    cfg[PCI_REG_BASE_CLASS]  = base_class;
    cfg[PCI_REG_HEADER_TYPE] = header_type;

    return PCI_OK;
}

WASM_EXPORT void pci_cfg_device_reset(void) {
    pci_memzero(g_dev_cfg, PCI_CFG_SPACE_SIZE);
    pci_memzero(g_dev_wmask, PCI_CFG_SPACE_SIZE);
    pci_memzero(g_dev_w1c, PCI_CFG_SPACE_SIZE);
    pci_memzero(g_dev_bar_addr_mask, sizeof(g_dev_bar_addr_mask));
    pci_memzero(g_dev_bar_fixed_bits, sizeof(g_dev_bar_fixed_bits));
    pci_memzero(g_dev_bar_enabled, sizeof(g_dev_bar_enabled));
    pci_memzero(g_dev_bar_is_upper64, sizeof(g_dev_bar_is_upper64));
    g_dev_rom_addr_mask = 0u;
    g_dev_rom_enabled   = 0u;
    g_dev_bus           = 0u;
    g_dev_slot          = 0u;
    g_dev_func          = 0u;
}

WASM_EXPORT INT32 pci_cfg_dev_init(
    WORD vendor,
    WORD device,
    BYTE base_class,
    BYTE sub_class,
    BYTE prog_if,
    BYTE rev,
    BYTE header_type
) {
    pci_cfg_device_reset();
    return pci_cfg_init(
        g_dev_cfg,
        g_dev_wmask,
        g_dev_w1c,
        vendor,
        device,
        base_class,
        sub_class,
        prog_if,
        rev,
        header_type
    );
}

WASM_EXPORT void pci_cfg_dev_set_bdf(BYTE bus, BYTE dev, BYTE func) {
    g_dev_bus  = bus;
    g_dev_slot = (BYTE)(dev & 0x1Fu);
    g_dev_func = (BYTE)(func & 0x07u);
}

WASM_EXPORT DWORD pci_cfg_dev_get_bdf(void) {
    return (DWORD)pci_bdf_pack(g_dev_bus, g_dev_slot, g_dev_func);
}

WASM_EXPORT INT32 pci_cfg_dev_set_ro_byte(BYTE offset, BYTE val) {
    g_dev_cfg[offset] = val;
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_dev_set_ro_word(BYTE offset, WORD val) {
    if (offset > (PCI_CFG_SPACE_SIZE - 2u)) {
        return PCI_ERR_BOUNDS;
    }
    pci_write_u16_le(g_dev_cfg, offset, val);
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_dev_set_ro_dword(BYTE offset, DWORD val) {
    if (offset > (PCI_CFG_SPACE_SIZE - 4u)) {
        return PCI_ERR_BOUNDS;
    }
    pci_write_u32_le(g_dev_cfg, offset, val);
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_dev_set_wmask_dword(BYTE offset, DWORD mask) {
    if (offset > (PCI_CFG_SPACE_SIZE - 4u)) {
        return PCI_ERR_BOUNDS;
    }
    pci_write_u32_le(g_dev_wmask, offset, mask);
    return PCI_OK;
}

WASM_EXPORT DWORD pci_cfg_header_type(const BYTE *cfg) {
    if (cfg == NULL) {
        return 0xFFu;
    }
    return (DWORD)(cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK);
}

WASM_EXPORT DWORD pci_cfg_is_multifunc(const BYTE *cfg) {
    if (cfg == NULL) {
        return 0u;
    }
    return (cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_MULTIFUNC) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD pci_bar_count(const BYTE *cfg) {
    BYTE ht;
    if (cfg == NULL) {
        return 0u;
    }
    ht = (BYTE)(cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK);
    if (ht == PCI_HEADER_TYPE_NORMAL) {
        return 6u;
    }
    if (ht == PCI_HEADER_TYPE_BRIDGE) {
        return 2u;
    }
    return 0u;
}

/* ---- Stateless config space read/write with RO and W1C masks ---- */

WASM_EXPORT DWORD pci_cfg_read8(const BYTE *cfg, BYTE offset) {
    if (cfg == NULL) {
        return 0xFFu;
    }
    return (DWORD)cfg[offset];
}

WASM_EXPORT DWORD pci_cfg_read16(const BYTE *cfg, BYTE offset) {
    if (cfg == NULL || offset > (PCI_CFG_SPACE_SIZE - 2u)) {
        return 0xFFFFu;
    }
    return (DWORD)pci_read_u16_le(cfg, offset);
}

WASM_EXPORT DWORD pci_cfg_read32(const BYTE *cfg, BYTE offset) {
    if (cfg == NULL || offset > (PCI_CFG_SPACE_SIZE - 4u)) {
        return 0xFFFFFFFFu;
    }
    return pci_read_u32_le(cfg, offset);
}

WASM_EXPORT INT32 pci_cfg_write8(
    BYTE *cfg,
    const BYTE *wmask,
    const BYTE *w1c,
    BYTE offset,
    BYTE val
) {
    BYTE cur;
    BYTE wm;
    BYTE wc;
    if (cfg == NULL || wmask == NULL || w1c == NULL) {
        return PCI_ERR_NULL;
    }
    cur = cfg[offset];
    wm  = wmask[offset];
    wc  = w1c[offset];
    cur = (BYTE)((cur & (BYTE)(~wm)) | (val & wm));
    cur = (BYTE)(cur & (BYTE)(~(val & wc)));
    cfg[offset] = cur;
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_write16(
    BYTE *cfg,
    const BYTE *wmask,
    const BYTE *w1c,
    BYTE offset,
    WORD val
) {
    if (cfg == NULL || wmask == NULL || w1c == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset > (PCI_CFG_SPACE_SIZE - 2u)) {
        return PCI_ERR_BOUNDS;
    }
    (void)pci_cfg_write8(cfg, wmask, w1c, offset, (BYTE)(val & 0xFFu));
    (void)pci_cfg_write8(cfg, wmask, w1c, (BYTE)(offset + 1u), (BYTE)((val >> 8) & 0xFFu));
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_write32(
    BYTE *cfg,
    const BYTE *wmask,
    const BYTE *w1c,
    BYTE offset,
    DWORD val
) {
    DWORD i;
    if (cfg == NULL || wmask == NULL || w1c == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset > (PCI_CFG_SPACE_SIZE - 4u)) {
        return PCI_ERR_BOUNDS;
    }
    for (i = 0u; i < 4u; ++i) {
        (void)pci_cfg_write8(
            cfg,
            wmask,
            w1c,
            (BYTE)(offset + i),
            (BYTE)((val >> (i * 8u)) & 0xFFu)
        );
    }
    return PCI_OK;
}

/* ---- Stateful BAR sizing mask configuration and config device R/W ---- */

WASM_EXPORT DWORD pci_bar_size_mask_from_size32(DWORD size, DWORD is_io, DWORD is_prefetch) {
    DWORD mask;
    if (pci_is_pow2_u32(size) == 0u) {
        return 0u;
    }
    if (is_io != 0u) {
        if (size < 4u || size > 0x10000u) {
            return 0u;
        }
        mask = (0u - size) & PCI_BAR_IO_ADDR_MASK;
        return mask | PCI_BAR_SPACE_IO;
    }
    if (size < 16u) {
        return 0u;
    }
    mask = (0u - size) & PCI_BAR_MEM_ADDR_MASK;
    if (is_prefetch != 0u) {
        mask |= PCI_BAR_MEM_PREFETCH;
    }
    return mask;
}

WASM_EXPORT INT32 pci_bar_size_mask_from_size64(
    DWORD size_lo,
    DWORD size_hi,
    DWORD is_prefetch,
    DWORD *out_mask_lo,
    DWORD *out_mask_hi
) {
    QWORD size;
    QWORD mask;
    if (out_mask_lo == NULL || out_mask_hi == NULL) {
        return PCI_ERR_NULL;
    }
    size = ((QWORD)size_hi << 32) | (QWORD)size_lo;
    if (pci_is_pow2_u64(size) == 0u || size < 16ULL) {
        return PCI_ERR_SIZE;
    }
    mask = 0ULL - size;
    *out_mask_lo = (DWORD)(mask & 0xFFFFFFF0ULL) | PCI_BAR_MEM_TYPE_64 |
                   (is_prefetch != 0u ? PCI_BAR_MEM_PREFETCH : 0u);
    *out_mask_hi = (DWORD)(mask >> 32);
    return PCI_OK;
}

WASM_EXPORT DWORD pci_bar_size_from_mask32(DWORD mask, DWORD is_io) {
    DWORD addr_mask = is_io != 0u ? (mask & PCI_BAR_IO_ADDR_MASK) : (mask & PCI_BAR_MEM_ADDR_MASK);
    if (addr_mask == 0u) {
        return 0u;
    }
    return (0u - addr_mask);
}

WASM_EXPORT INT32 pci_bar_size_from_mask64(
    DWORD mask_lo,
    DWORD mask_hi,
    DWORD *out_size_lo,
    DWORD *out_size_hi
) {
    QWORD addr_mask;
    QWORD size;
    if (out_size_lo == NULL || out_size_hi == NULL) {
        return PCI_ERR_NULL;
    }
    addr_mask = ((QWORD)mask_hi << 32) | (QWORD)(mask_lo & PCI_BAR_MEM_ADDR_MASK);
    if (addr_mask == 0ULL) {
        *out_size_lo = 0u;
        *out_size_hi = 0u;
        return PCI_ERR_SIZE;
    }
    size = 0ULL - addr_mask;
    *out_size_lo = (DWORD)(size & 0xFFFFFFFFULL);
    *out_size_hi = (DWORD)(size >> 32);
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_dev_set_bar(
    DWORD index,
    DWORD size_lo,
    DWORD size_hi,
    DWORD is_io,
    DWORD is_64bit,
    DWORD is_prefetch
) {
    DWORD max_bars = pci_bar_count(g_dev_cfg);
    DWORD off;
    if (max_bars == 0u) {
        return PCI_ERR_HEADER_TYPE;
    }
    if (index >= max_bars) {
        return PCI_ERR_INDEX;
    }
    if (g_dev_bar_is_upper64[index] != 0u) {
        return PCI_ERR_UPPER_HALF;
    }

    off = PCI_REG_BAR0 + index * 4u;

    if (is_io != 0u) {
        DWORD mask;
        if (is_64bit != 0u || size_hi != 0u) {
            return PCI_ERR_SIZE;
        }
        mask = pci_bar_size_mask_from_size32(size_lo, 1u, 0u);
        if (mask == 0u) {
            return PCI_ERR_SIZE;
        }
        g_dev_bar_enabled[index]    = 1u;
        g_dev_bar_is_upper64[index] = 0u;
        g_dev_bar_addr_mask[index]  = mask & PCI_BAR_IO_ADDR_MASK;
        g_dev_bar_fixed_bits[index] = PCI_BAR_SPACE_IO;
        pci_write_u32_le(g_dev_cfg, off, g_dev_bar_fixed_bits[index]);
        pci_write_u32_le(g_dev_wmask, off, g_dev_bar_addr_mask[index]);
        return PCI_OK;
    }

    if (is_64bit != 0u) {
        DWORD mask_lo = 0u;
        DWORD mask_hi = 0u;
        INT32 rc;
        if (index + 1u >= max_bars) {
            return PCI_ERR_INDEX;
        }
        rc = pci_bar_size_mask_from_size64(size_lo, size_hi, is_prefetch, &mask_lo, &mask_hi);
        if (rc != PCI_OK) {
            return rc;
        }
        g_dev_bar_enabled[index]         = 1u;
        g_dev_bar_is_upper64[index]      = 0u;
        g_dev_bar_addr_mask[index]       = mask_lo & PCI_BAR_MEM_ADDR_MASK;
        g_dev_bar_fixed_bits[index]      = PCI_BAR_MEM_TYPE_64 | (is_prefetch != 0u ? PCI_BAR_MEM_PREFETCH : 0u);
        g_dev_bar_enabled[index + 1u]    = 1u;
        g_dev_bar_is_upper64[index + 1u] = 1u;
        g_dev_bar_addr_mask[index + 1u]  = mask_hi;
        g_dev_bar_fixed_bits[index + 1u] = 0u;

        pci_write_u32_le(g_dev_cfg, off, g_dev_bar_fixed_bits[index]);
        pci_write_u32_le(g_dev_wmask, off, g_dev_bar_addr_mask[index]);
        pci_write_u32_le(g_dev_cfg, off + 4u, 0u);
        pci_write_u32_le(g_dev_wmask, off + 4u, mask_hi);
        return PCI_OK;
    }

    {
        DWORD mask;
        if (size_hi != 0u) {
            return PCI_ERR_SIZE;
        }
        mask = pci_bar_size_mask_from_size32(size_lo, 0u, is_prefetch);
        if (mask == 0u) {
            return PCI_ERR_SIZE;
        }
        g_dev_bar_enabled[index]    = 1u;
        g_dev_bar_is_upper64[index] = 0u;
        g_dev_bar_addr_mask[index]  = mask & PCI_BAR_MEM_ADDR_MASK;
        g_dev_bar_fixed_bits[index] = PCI_BAR_MEM_TYPE_32 | (is_prefetch != 0u ? PCI_BAR_MEM_PREFETCH : 0u);
        pci_write_u32_le(g_dev_cfg, off, g_dev_bar_fixed_bits[index]);
        pci_write_u32_le(g_dev_wmask, off, g_dev_bar_addr_mask[index]);
    }
    return PCI_OK;
}

WASM_EXPORT INT32 pci_cfg_dev_set_rom(DWORD size_bytes) {
    DWORD rom_off = pci_rom_offset_for_cfg(g_dev_cfg);
    if (rom_off == 0u) {
        return PCI_ERR_HEADER_TYPE;
    }
    if (pci_is_pow2_u32(size_bytes) == 0u || size_bytes < 2048u) {
        return PCI_ERR_SIZE;
    }
    g_dev_rom_enabled   = 1u;
    g_dev_rom_addr_mask = (0u - size_bytes) & PCI_ROM_ADDR_MASK;
    pci_write_u32_le(g_dev_cfg, rom_off, 0u);
    pci_write_u32_le(g_dev_wmask, rom_off, g_dev_rom_addr_mask | PCI_ROM_ENABLE);
    return PCI_OK;
}

WASM_EXPORT DWORD pci_cfg_dev_read8(BYTE offset) {
    return pci_cfg_read8(g_dev_cfg, offset);
}

WASM_EXPORT DWORD pci_cfg_dev_read16(BYTE offset) {
    return pci_cfg_read16(g_dev_cfg, offset);
}

WASM_EXPORT DWORD pci_cfg_dev_read32(BYTE offset) {
    return pci_cfg_read32(g_dev_cfg, offset);
}

WASM_EXPORT INT32 pci_cfg_dev_write8(BYTE offset, BYTE val) {
    return pci_cfg_write8(g_dev_cfg, g_dev_wmask, g_dev_w1c, offset, val);
}

WASM_EXPORT INT32 pci_cfg_dev_write16(BYTE offset, WORD val) {
    return pci_cfg_write16(g_dev_cfg, g_dev_wmask, g_dev_w1c, offset, val);
}

WASM_EXPORT INT32 pci_cfg_dev_write32(BYTE offset, DWORD val) {
    DWORD max_bars = pci_bar_count(g_dev_cfg);
    DWORD rom_off  = pci_rom_offset_for_cfg(g_dev_cfg);

    if (offset > (PCI_CFG_SPACE_SIZE - 4u)) {
        return PCI_ERR_BOUNDS;
    }

    /* Handle BAR writes with exact sizing mask and preserved type/flag bits */
    if ((offset & 0x03u) == 0u && offset >= PCI_REG_BAR0 && offset < PCI_REG_BAR0 + max_bars * 4u) {
        DWORD idx = (offset - PCI_REG_BAR0) >> 2;
        if (g_dev_bar_enabled[idx] != 0u) {
            DWORD next = (val & g_dev_bar_addr_mask[idx]) | g_dev_bar_fixed_bits[idx];
            pci_write_u32_le(g_dev_cfg, offset, next);
            return PCI_OK;
        }
        return PCI_OK;
    }

    /* Handle Expansion ROM writes with sizing mask and enable bit */
    if (rom_off != 0u && offset == rom_off && g_dev_rom_enabled != 0u) {
        DWORD next = (val & g_dev_rom_addr_mask) | (val & PCI_ROM_ENABLE);
        pci_write_u32_le(g_dev_cfg, offset, next);
        return PCI_OK;
    }

    return pci_cfg_write32(g_dev_cfg, g_dev_wmask, g_dev_w1c, offset, val);
}

WASM_EXPORT DWORD pci_cfg_dev_cf8_read(DWORD cf8, DWORD size) {
    DWORD reg;
    if (pci_cf8_is_valid(cf8) == 0u) {
        return 0xFFFFFFFFu;
    }
    if (pci_cf8_unpack_bus(cf8) != g_dev_bus ||
        pci_cf8_unpack_dev(cf8) != g_dev_slot ||
        pci_cf8_unpack_func(cf8) != g_dev_func) {
        return 0xFFFFFFFFu;
    }
    reg = pci_cf8_unpack_reg(cf8);
    if (size == 1u) {
        return pci_cfg_dev_read8((BYTE)reg);
    }
    if (size == 2u) {
        return pci_cfg_dev_read16((BYTE)reg);
    }
    return pci_cfg_dev_read32((BYTE)reg);
}

WASM_EXPORT INT32 pci_cfg_dev_cf8_write(DWORD cf8, DWORD val, DWORD size) {
    DWORD reg;
    if (pci_cf8_is_valid(cf8) == 0u) {
        return PCI_ERR_ALIGN;
    }
    if (pci_cf8_unpack_bus(cf8) != g_dev_bus ||
        pci_cf8_unpack_dev(cf8) != g_dev_slot ||
        pci_cf8_unpack_func(cf8) != g_dev_func) {
        return PCI_OK;
    }
    reg = pci_cf8_unpack_reg(cf8);
    if (size == 1u) {
        return pci_cfg_dev_write8((BYTE)reg, (BYTE)(val & 0xFFu));
    }
    if (size == 2u) {
        return pci_cfg_dev_write16((BYTE)reg, (WORD)(val & 0xFFFFu));
    }
    return pci_cfg_dev_write32((BYTE)reg, val);
}

/* ---- 32-bit / 64-bit MMIO and I/O BAR decoder ---- */

/*
 * Writes 7 DWORDs into out7:
 *   [0] kind (0=none, 1=io, 2=mmio32, 3=mmio64, 4=mmio_1m)
 *   [1] base_lo
 *   [2] base_hi
 *   [3] raw_flags (lower 2 bits for I/O, lower 4 bits for MMIO)
 *   [4] slots_consumed (1 or 2)
 *   [5] is_64bit (0 or 1)
 *   [6] is_prefetch (0 or 1)
 */
WASM_EXPORT INT32 pci_bar_decode_raw(DWORD bar_lo, DWORD bar_hi, DWORD *out7) {
    if (out7 == NULL) {
        return PCI_ERR_NULL;
    }
    if (bar_lo == 0u && bar_hi == 0u) {
        out7[0] = PCI_BAR_KIND_NONE;
        out7[1] = 0u;
        out7[2] = 0u;
        out7[3] = 0u;
        out7[4] = 1u;
        out7[5] = 0u;
        out7[6] = 0u;
        return PCI_OK;
    }
    if ((bar_lo & PCI_BAR_SPACE_IO) != 0u) {
        out7[0] = PCI_BAR_KIND_IO;
        out7[1] = bar_lo & PCI_BAR_IO_ADDR_MASK;
        out7[2] = 0u;
        out7[3] = bar_lo & 0x03u;
        out7[4] = 1u;
        out7[5] = 0u;
        out7[6] = 0u;
        return PCI_OK;
    }
    {
        DWORD type     = bar_lo & PCI_BAR_MEM_TYPE_MASK;
        DWORD prefetch = (bar_lo & PCI_BAR_MEM_PREFETCH) != 0u ? 1u : 0u;
        if (type == PCI_BAR_MEM_TYPE_64) {
            out7[0] = PCI_BAR_KIND_MMIO64;
            out7[1] = bar_lo & PCI_BAR_MEM_ADDR_MASK;
            out7[2] = bar_hi;
            out7[3] = bar_lo & 0x0Fu;
            out7[4] = 2u;
            out7[5] = 1u;
            out7[6] = prefetch;
            return PCI_OK;
        }
        if (type == PCI_BAR_MEM_TYPE_1M) {
            out7[0] = PCI_BAR_KIND_MMIO_1M;
            out7[1] = bar_lo & PCI_BAR_MEM_ADDR_MASK;
            out7[2] = 0u;
            out7[3] = bar_lo & 0x0Fu;
            out7[4] = 1u;
            out7[5] = 0u;
            out7[6] = prefetch;
            return PCI_OK;
        }
        out7[0] = PCI_BAR_KIND_MMIO32;
        out7[1] = bar_lo & PCI_BAR_MEM_ADDR_MASK;
        out7[2] = 0u;
        out7[3] = bar_lo & 0x0Fu;
        out7[4] = 1u;
        out7[5] = 0u;
        out7[6] = prefetch;
        return PCI_OK;
    }
}

WASM_EXPORT INT32 pci_bar_decode(const BYTE *cfg, DWORD bar_index, DWORD *out7) {
    DWORD max_bars;
    DWORD i = 0u;
    DWORD bar_lo;
    DWORD bar_hi = 0u;

    if (cfg == NULL || out7 == NULL) {
        return PCI_ERR_NULL;
    }
    max_bars = pci_bar_count(cfg);
    if (max_bars == 0u) {
        return PCI_ERR_HEADER_TYPE;
    }
    if (bar_index >= max_bars) {
        return PCI_ERR_INDEX;
    }

    /* Walk prior BARs to detect whether bar_index is the upper half of a 64-bit BAR */
    while (i < bar_index) {
        DWORD v = pci_read_u32_le(cfg, PCI_REG_BAR0 + i * 4u);
        if ((v & PCI_BAR_SPACE_IO) == 0u && (v & PCI_BAR_MEM_TYPE_MASK) == PCI_BAR_MEM_TYPE_64) {
            if (i + 1u == bar_index) {
                return PCI_ERR_UPPER_HALF;
            }
            i += 2u;
        } else {
            i += 1u;
        }
    }

    bar_lo = pci_read_u32_le(cfg, PCI_REG_BAR0 + bar_index * 4u);
    if ((bar_lo & PCI_BAR_SPACE_IO) == 0u && (bar_lo & PCI_BAR_MEM_TYPE_MASK) == PCI_BAR_MEM_TYPE_64) {
        if (bar_index + 1u >= max_bars) {
            return PCI_ERR_INDEX;
        }
        bar_hi = pci_read_u32_le(cfg, PCI_REG_BAR0 + (bar_index + 1u) * 4u);
    }
    return pci_bar_decode_raw(bar_lo, bar_hi, out7);
}

/* Writes [enabled, base_lo, flags] into out3 */
WASM_EXPORT INT32 pci_bar_decode_rom(DWORD rom_raw, DWORD *out3) {
    if (out3 == NULL) {
        return PCI_ERR_NULL;
    }
    out3[0] = (rom_raw & PCI_ROM_ENABLE) != 0u ? 1u : 0u;
    out3[1] = rom_raw & PCI_ROM_ADDR_MASK;
    out3[2] = rom_raw & ~PCI_ROM_ADDR_MASK;
    return PCI_OK;
}

/* Type 1 bridge window decoders */
WASM_EXPORT INT32 pci_bridge_decode_io_window(
    const BYTE *cfg,
    DWORD *out_base,
    DWORD *out_limit,
    DWORD *out_is_32bit
) {
    BYTE io_base;
    BYTE io_limit;
    DWORD base;
    DWORD limit;
    DWORD is32;

    if (cfg == NULL || out_base == NULL || out_limit == NULL || out_is_32bit == NULL) {
        return PCI_ERR_NULL;
    }
    if ((cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK) != PCI_HEADER_TYPE_BRIDGE) {
        return PCI_ERR_HEADER_TYPE;
    }
    io_base  = cfg[PCI_REG_T1_IO_BASE];
    io_limit = cfg[PCI_REG_T1_IO_LIMIT];
    is32     = ((io_base & 0x0Fu) == 0x01u) ? 1u : 0u;
    base     = (DWORD)(io_base & 0xF0u) << 8;
    limit    = ((DWORD)(io_limit & 0xF0u) << 8) | 0x0FFFu;
    if (is32 != 0u) {
        base  |= (DWORD)pci_read_u16_le(cfg, PCI_REG_T1_IO_BASE_HI) << 16;
        limit |= (DWORD)pci_read_u16_le(cfg, PCI_REG_T1_IO_LIMIT_HI) << 16;
    }
    *out_base     = base;
    *out_limit    = limit;
    *out_is_32bit = is32;
    return PCI_OK;
}

WASM_EXPORT INT32 pci_bridge_decode_mem_window(
    const BYTE *cfg,
    DWORD *out_base,
    DWORD *out_limit
) {
    WORD mb;
    WORD ml;
    if (cfg == NULL || out_base == NULL || out_limit == NULL) {
        return PCI_ERR_NULL;
    }
    if ((cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK) != PCI_HEADER_TYPE_BRIDGE) {
        return PCI_ERR_HEADER_TYPE;
    }
    mb = pci_read_u16_le(cfg, PCI_REG_T1_MEM_BASE);
    ml = pci_read_u16_le(cfg, PCI_REG_T1_MEM_LIMIT);
    *out_base  = ((DWORD)(mb & 0xFFF0u)) << 16;
    *out_limit = (((DWORD)(ml & 0xFFF0u)) << 16) | 0x000FFFFFu;
    return PCI_OK;
}

WASM_EXPORT INT32 pci_bridge_decode_pref_window(
    const BYTE *cfg,
    DWORD *out_base_lo,
    DWORD *out_base_hi,
    DWORD *out_limit_lo,
    DWORD *out_limit_hi,
    DWORD *out_is_64bit
) {
    WORD pb;
    WORD pl;
    DWORD is64;
    if (cfg == NULL || out_base_lo == NULL || out_base_hi == NULL ||
        out_limit_lo == NULL || out_limit_hi == NULL || out_is_64bit == NULL) {
        return PCI_ERR_NULL;
    }
    if ((cfg[PCI_REG_HEADER_TYPE] & PCI_HEADER_TYPE_MASK) != PCI_HEADER_TYPE_BRIDGE) {
        return PCI_ERR_HEADER_TYPE;
    }
    pb = pci_read_u16_le(cfg, PCI_REG_T1_PREF_MEM_BASE);
    pl = pci_read_u16_le(cfg, PCI_REG_T1_PREF_MEM_LIMIT);
    is64 = ((pb & 0x000Fu) == 0x0001u) ? 1u : 0u;
    *out_base_lo  = ((DWORD)(pb & 0xFFF0u)) << 16;
    *out_limit_lo = (((DWORD)(pl & 0xFFF0u)) << 16) | 0x000FFFFFu;
    if (is64 != 0u) {
        *out_base_hi  = pci_read_u32_le(cfg, PCI_REG_T1_PREF_BASE_HI);
        *out_limit_hi = pci_read_u32_le(cfg, PCI_REG_T1_PREF_LIMIT_HI);
    } else {
        *out_base_hi  = 0u;
        *out_limit_hi = 0u;
    }
    *out_is_64bit = is64;
    return PCI_OK;
}

/* ---- Class / subclass / progIF name classifier ---- */

WASM_EXPORT DWORD pci_class_code_pack(BYTE base_class, BYTE sub_class, BYTE prog_if) {
    return ((DWORD)base_class << 16) | ((DWORD)sub_class << 8) | (DWORD)prog_if;
}

WASM_EXPORT const char *pci_class_name(BYTE base_class) {
    switch (base_class) {
        case 0x00u: return "Unclassified";
        case 0x01u: return "Mass Storage Controller";
        case 0x02u: return "Network Controller";
        case 0x03u: return "Display Controller";
        case 0x04u: return "Multimedia Controller";
        case 0x05u: return "Memory Controller";
        case 0x06u: return "Bridge Device";
        case 0x07u: return "Simple Communication Controller";
        case 0x08u: return "Base System Peripheral";
        case 0x09u: return "Input Device Controller";
        case 0x0Au: return "Docking Station";
        case 0x0Bu: return "Processor";
        case 0x0Cu: return "Serial Bus Controller";
        case 0x0Du: return "Wireless Controller";
        case 0x0Eu: return "Intelligent I/O Controller";
        case 0x0Fu: return "Satellite Communication Controller";
        case 0x10u: return "Encryption Controller";
        case 0x11u: return "Signal Processing Controller";
        case 0x12u: return "Processing Accelerator";
        case 0x13u: return "Non-Essential Instrumentation";
        case 0x40u: return "Co-Processor";
        case 0xFFu: return "Unassigned Class";
        default:    return "Unknown Class";
    }
}

WASM_EXPORT const char *pci_subclass_name(BYTE base_class, BYTE sub_class) {
    switch (base_class) {
        case 0x00u:
            switch (sub_class) {
                case 0x00u: return "Non-VGA Compatible";
                case 0x01u: return "VGA Compatible";
                default:    return "Unknown Unclassified";
            }
        case 0x01u:
            switch (sub_class) {
                case 0x00u: return "SCSI Bus Controller";
                case 0x01u: return "IDE Controller";
                case 0x02u: return "Floppy Disk Controller";
                case 0x03u: return "IPI Bus Controller";
                case 0x04u: return "RAID Controller";
                case 0x05u: return "ATA Controller";
                case 0x06u: return "SATA Controller";
                case 0x07u: return "Serial Attached SCSI";
                case 0x08u: return "Non-Volatile Memory Controller";
                case 0x80u: return "Other Mass Storage";
                default:    return "Unknown Mass Storage";
            }
        case 0x02u:
            switch (sub_class) {
                case 0x00u: return "Ethernet Controller";
                case 0x01u: return "Token Ring Controller";
                case 0x02u: return "FDDI Controller";
                case 0x03u: return "ATM Controller";
                case 0x04u: return "ISDN Controller";
                case 0x05u: return "WorldFip Controller";
                case 0x06u: return "PICMG 2.14 Multi Computing";
                case 0x07u: return "InfiniBand Controller";
                case 0x08u: return "Fabric Controller";
                case 0x80u: return "Other Network Controller";
                default:    return "Unknown Network Controller";
            }
        case 0x03u:
            switch (sub_class) {
                case 0x00u: return "VGA Compatible Controller";
                case 0x01u: return "XGA Controller";
                case 0x02u: return "3D Controller";
                case 0x80u: return "Other Display Controller";
                default:    return "Unknown Display Controller";
            }
        case 0x04u:
            switch (sub_class) {
                case 0x00u: return "Multimedia Video Controller";
                case 0x01u: return "Multimedia Audio Controller";
                case 0x02u: return "Computer Telephony Device";
                case 0x03u: return "HD Audio Device";
                case 0x80u: return "Other Multimedia Device";
                default:    return "Unknown Multimedia Device";
            }
        case 0x05u:
            switch (sub_class) {
                case 0x00u: return "RAM Controller";
                case 0x01u: return "Flash Controller";
                case 0x80u: return "Other Memory Controller";
                default:    return "Unknown Memory Controller";
            }
        case 0x06u:
            switch (sub_class) {
                case 0x00u: return "Host Bridge";
                case 0x01u: return "ISA Bridge";
                case 0x02u: return "EISA Bridge";
                case 0x03u: return "MCA Bridge";
                case 0x04u: return "PCI-to-PCI Bridge";
                case 0x05u: return "PCMCIA Bridge";
                case 0x06u: return "NuBus Bridge";
                case 0x07u: return "CardBus Bridge";
                case 0x08u: return "RACEway Bridge";
                case 0x09u: return "Semi-Transparent PCI-to-PCI Bridge";
                case 0x0Au: return "InfiniBand-to-PCI Host Bridge";
                case 0x80u: return "Other Bridge Device";
                default:    return "Unknown Bridge Device";
            }
        case 0x07u:
            switch (sub_class) {
                case 0x00u: return "Serial Controller";
                case 0x01u: return "Parallel Controller";
                case 0x02u: return "Multiport Serial Controller";
                case 0x03u: return "Modem";
                case 0x04u: return "IEEE 488.1/2 (GPIB) Controller";
                case 0x05u: return "Smart Card Controller";
                case 0x80u: return "Other Communication Device";
                default:    return "Unknown Communication Device";
            }
        case 0x08u:
            switch (sub_class) {
                case 0x00u: return "PIC";
                case 0x01u: return "DMA Controller";
                case 0x02u: return "Timer";
                case 0x03u: return "RTC Controller";
                case 0x04u: return "PCI Hot-Plug Controller";
                case 0x05u: return "SD Host Controller";
                case 0x06u: return "IOMMU";
                case 0x80u: return "Other System Peripheral";
                default:    return "Unknown System Peripheral";
            }
        case 0x09u:
            switch (sub_class) {
                case 0x00u: return "Keyboard Controller";
                case 0x01u: return "Digitizer Pen";
                case 0x02u: return "Mouse Controller";
                case 0x03u: return "Scanner Controller";
                case 0x04u: return "Gameport Controller";
                case 0x80u: return "Other Input Device";
                default:    return "Unknown Input Device";
            }
        case 0x0Cu:
            switch (sub_class) {
                case 0x00u: return "FireWire (IEEE 1394)";
                case 0x01u: return "ACCESS.bus";
                case 0x02u: return "SSA";
                case 0x03u: return "USB Controller";
                case 0x04u: return "Fibre Channel";
                case 0x05u: return "SMBus Controller";
                case 0x06u: return "InfiniBand";
                case 0x07u: return "IPMI Interface";
                case 0x08u: return "SERCOS Interface";
                case 0x09u: return "CANbus";
                case 0x80u: return "Other Serial Bus Controller";
                default:    return "Unknown Serial Bus Controller";
            }
        case 0x0Du:
            switch (sub_class) {
                case 0x00u: return "iRDA Compatible Controller";
                case 0x01u: return "Consumer IR Controller";
                case 0x10u: return "RF Controller";
                case 0x11u: return "Bluetooth Controller";
                case 0x12u: return "Broadband Controller";
                case 0x20u: return "Ethernet 802.11a";
                case 0x21u: return "Ethernet 802.11b";
                case 0x80u: return "Other Wireless Controller";
                default:    return "Unknown Wireless Controller";
            }
        default:
            return pci_class_name(base_class);
    }
}

WASM_EXPORT const char *pci_progif_name(BYTE base_class, BYTE sub_class, BYTE prog_if) {
    if (base_class == 0x01u && sub_class == 0x01u) {
        if ((prog_if & 0x80u) != 0u) {
            return "Bus Master IDE";
        }
        return "IDE";
    }
    if (base_class == 0x01u && sub_class == 0x06u) {
        switch (prog_if) {
            case 0x00u: return "Vendor Specific";
            case 0x01u: return "AHCI 1.0";
            case 0x02u: return "Serial Storage Bus";
            default:    return "SATA";
        }
    }
    if (base_class == 0x01u && sub_class == 0x08u) {
        switch (prog_if) {
            case 0x01u: return "NVMHCI";
            case 0x02u: return "NVM Express";
            default:    return "NVMe";
        }
    }
    if (base_class == 0x03u && sub_class == 0x00u) {
        switch (prog_if) {
            case 0x00u: return "VGA";
            case 0x01u: return "8514-Compatible";
            default:    return "Display";
        }
    }
    if (base_class == 0x06u && sub_class == 0x04u) {
        switch (prog_if) {
            case 0x00u: return "Normal Decode";
            case 0x01u: return "Subtractive Decode";
            default:    return "PCI-to-PCI";
        }
    }
    if (base_class == 0x07u && sub_class == 0x00u) {
        switch (prog_if) {
            case 0x00u: return "8250";
            case 0x01u: return "16450";
            case 0x02u: return "16550";
            case 0x03u: return "16650";
            case 0x04u: return "16750";
            case 0x05u: return "16850";
            case 0x06u: return "16950";
            default:    return "Serial";
        }
    }
    if (base_class == 0x08u && sub_class == 0x00u) {
        switch (prog_if) {
            case 0x00u: return "8259";
            case 0x01u: return "ISA PIC";
            case 0x02u: return "EISA PIC";
            case 0x10u: return "I/O APIC";
            case 0x20u: return "I/O(x) APIC";
            default:    return "PIC";
        }
    }
    if (base_class == 0x0Cu && sub_class == 0x00u) {
        switch (prog_if) {
            case 0x00u: return "Generic 1394";
            case 0x10u: return "OHCI 1394";
            default:    return "FireWire";
        }
    }
    if (base_class == 0x0Cu && sub_class == 0x03u) {
        switch (prog_if) {
            case 0x00u: return "UHCI";
            case 0x10u: return "OHCI";
            case 0x20u: return "EHCI";
            case 0x30u: return "xHCI";
            case 0x80u: return "Unspecified USB";
            case 0xFEu: return "USB Device";
            default:    return "USB";
        }
    }
    return "Standard";
}

WASM_EXPORT DWORD pci_class_describe(
    BYTE base_class,
    BYTE sub_class,
    BYTE prog_if,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    if (out == NULL || out_cap == 0u) {
        return 0u;
    }
    pos = pci_append_str(out, out_cap, pos, pci_class_name(base_class));
    pos = pci_append_str(out, out_cap, pos, " / ");
    pos = pci_append_str(out, out_cap, pos, pci_subclass_name(base_class, sub_class));
    pos = pci_append_str(out, out_cap, pos, " (");
    pos = pci_append_str(out, out_cap, pos, pci_progif_name(base_class, sub_class, prog_if));
    pos = pci_append_str(out, out_cap, pos, ")");
    if (pos < out_cap) {
        out[pos] = 0u;
    } else {
        out[out_cap - 1u] = 0u;
    }
    return (pos < out_cap) ? pos : (out_cap - 1u);
}

/* ---- Cycle-safe capability pointer walker ---- */

WASM_EXPORT const char *pci_cap_id_name(BYTE cap_id) {
    switch (cap_id) {
        case PCI_CAP_ID_PM:     return "Power Management";
        case PCI_CAP_ID_AGP:    return "AGP";
        case PCI_CAP_ID_VPD:    return "Vital Product Data";
        case PCI_CAP_ID_SLOTID: return "Slot Identification";
        case PCI_CAP_ID_MSI:    return "MSI";
        case PCI_CAP_ID_CHSWP:  return "CompactPCI HotSwap";
        case PCI_CAP_ID_PCIX:   return "PCI-X";
        case PCI_CAP_ID_HT:     return "HyperTransport";
        case PCI_CAP_ID_VNDR:   return "Vendor-Specific";
        case PCI_CAP_ID_DBG:    return "Debug Port";
        case PCI_CAP_ID_CCRC:   return "CompactPCI Central Resource";
        case PCI_CAP_ID_SHPC:   return "PCI Hot-Plug";
        case PCI_CAP_ID_SSVID:  return "Bridge Subsystem Vendor ID";
        case PCI_CAP_ID_AGP3:   return "AGP 8x";
        case PCI_CAP_ID_SECDEV: return "Secure Device";
        case PCI_CAP_ID_EXP:    return "PCI Express";
        case PCI_CAP_ID_MSIX:   return "MSI-X";
        case PCI_CAP_ID_SATA:   return "SATA Data/Index";
        case PCI_CAP_ID_AF:     return "Advanced Features";
        case PCI_CAP_ID_EA:     return "Enhanced Allocation";
        case PCI_CAP_ID_FPB:    return "Flattening Portal Bridge";
        default:                return "Unknown Capability";
    }
}

WASM_EXPORT DWORD pci_cap_has_list(const BYTE *cfg) {
    WORD status;
    if (cfg == NULL) {
        return 0u;
    }
    status = pci_read_u16_le(cfg, PCI_REG_STATUS);
    return (status & PCI_STATUS_CAP_LIST) != 0u ? 1u : 0u;
}

/*
 * Walks the 256-byte PCI capability list with cycle detection via a 64-bit
 * bitmap covering all 64 DWORD-aligned offsets (0x00..0xFC).
 *
 * Each output DWORD packs:
 *   bits [7:0]   = cap_offset
 *   bits [15:8]  = cap_id
 *   bits [23:16] = next_ptr (raw masked to 0xFC)
 *   bits [31:24] = 0
 *
 * Returns number of capabilities stored (up to max_entries), or negative on
 * null cfg. Sets *out_cycle to 1 if a cycle was detected.
 */
WASM_EXPORT INT32 pci_cap_walk(
    const BYTE *cfg,
    DWORD *out_entries,
    DWORD max_entries,
    DWORD *out_cycle
) {
    QWORD visited = 0ULL;
    DWORD ptr;
    DWORD count = 0u;
    DWORD steps = 0u;

    if (out_cycle != NULL) {
        *out_cycle = 0u;
    }
    if (cfg == NULL) {
        return PCI_ERR_NULL;
    }
    if (pci_cap_has_list(cfg) == 0u) {
        return 0;
    }

    ptr = (DWORD)(cfg[PCI_REG_CAP_PTR] & 0xFCu);
    while (ptr != 0u && steps < PCI_CFG_MAX_CAPS) {
        QWORD bit;
        BYTE cap_id;
        DWORD next_ptr;

        if (ptr < PCI_CFG_HEADER_SIZE || ptr > 0xFCu) {
            break;
        }
        bit = 1ULL << (ptr >> 2);
        if ((visited & bit) != 0ULL) {
            if (out_cycle != NULL) {
                *out_cycle = 1u;
            }
            break;
        }
        visited |= bit;

        cap_id   = cfg[ptr];
        next_ptr = (DWORD)(cfg[ptr + 1u] & 0xFCu);

        if (out_entries != NULL && count < max_entries) {
            out_entries[count] = (ptr & 0xFFu) |
                                 ((DWORD)cap_id << 8) |
                                 ((next_ptr & 0xFFu) << 16);
        }
        count++;
        steps++;
        ptr = next_ptr;
    }
    return (INT32)count;
}

WASM_EXPORT DWORD pci_cap_find_nth(const BYTE *cfg, BYTE target_id, DWORD index) {
    QWORD visited = 0ULL;
    DWORD ptr;
    DWORD seen = 0u;
    DWORD steps = 0u;

    if (cfg == NULL || pci_cap_has_list(cfg) == 0u) {
        return 0u;
    }

    ptr = (DWORD)(cfg[PCI_REG_CAP_PTR] & 0xFCu);
    while (ptr != 0u && steps < PCI_CFG_MAX_CAPS) {
        QWORD bit;
        if (ptr < PCI_CFG_HEADER_SIZE || ptr > 0xFCu) {
            break;
        }
        bit = 1ULL << (ptr >> 2);
        if ((visited & bit) != 0ULL) {
            break;
        }
        visited |= bit;

        if (cfg[ptr] == target_id) {
            if (seen == index) {
                return ptr;
            }
            seen++;
        }
        ptr = (DWORD)(cfg[ptr + 1u] & 0xFCu);
        steps++;
    }
    return 0u;
}

WASM_EXPORT DWORD pci_cap_find(const BYTE *cfg, BYTE target_id) {
    return pci_cap_find_nth(cfg, target_id, 0u);
}

/* ---- Specific capability decoders ---- */

/*
 * Power Management (0x01): writes 7 DWORDs into out7:
 *   [0] version (bits [2:0] of PMC)
 *   [1] pme_support (bits [15:11] of PMC)
 *   [2] d1_support (bit 9 of PMC)
 *   [3] d2_support (bit 10 of PMC)
 *   [4] power_state (bits [1:0] of PMCSR: 0=D0, 1=D1, 2=D2, 3=D3hot)
 *   [5] pme_enable (bit 8 of PMCSR)
 *   [6] pme_status (bit 15 of PMCSR)
 */
WASM_EXPORT INT32 pci_cap_decode_pm(const BYTE *cfg, BYTE offset, DWORD *out7) {
    WORD pmc;
    WORD pmcsr;
    if (cfg == NULL || out7 == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset < PCI_CFG_HEADER_SIZE || (offset & 0x03u) != 0u || offset > (PCI_CFG_SPACE_SIZE - 8u)) {
        return PCI_ERR_BOUNDS;
    }
    if (cfg[offset] != PCI_CAP_ID_PM) {
        return PCI_ERR_BAD_CAP;
    }
    pmc   = pci_read_u16_le(cfg, (DWORD)offset + 2u);
    pmcsr = pci_read_u16_le(cfg, (DWORD)offset + 4u);
    out7[0] = (DWORD)(pmc & 0x0007u);
    out7[1] = (DWORD)((pmc >> 11) & 0x1Fu);
    out7[2] = (pmc & 0x0200u) != 0u ? 1u : 0u;
    out7[3] = (pmc & 0x0400u) != 0u ? 1u : 0u;
    out7[4] = (DWORD)(pmcsr & 0x0003u);
    out7[5] = (pmcsr & 0x0100u) != 0u ? 1u : 0u;
    out7[6] = (pmcsr & 0x8000u) != 0u ? 1u : 0u;
    return PCI_OK;
}

/*
 * MSI (0x05): writes 9 DWORDs into out9:
 *   [0] enabled (bit 0)
 *   [1] mmc (multi-message capable, 1 << bits [3:1])
 *   [2] mme (multi-message enable, 1 << bits [6:4])
 *   [3] is_64bit (bit 7)
 *   [4] has_mask (per-vector masking capable, bit 8)
 *   [5] msg_addr_lo
 *   [6] msg_addr_hi (0 if 32-bit)
 *   [7] msg_data
 *   [8] cap_len_bytes (10, 14, 20, or 24)
 */
WASM_EXPORT INT32 pci_cap_decode_msi(const BYTE *cfg, BYTE offset, DWORD *out9) {
    WORD ctrl;
    DWORD is64;
    DWORD has_mask;
    DWORD addr_lo;
    DWORD addr_hi = 0u;
    DWORD data_off;
    DWORD cap_len;

    if (cfg == NULL || out9 == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset < PCI_CFG_HEADER_SIZE || (offset & 0x03u) != 0u || offset > (PCI_CFG_SPACE_SIZE - 10u)) {
        return PCI_ERR_BOUNDS;
    }
    if (cfg[offset] != PCI_CAP_ID_MSI) {
        return PCI_ERR_BAD_CAP;
    }
    ctrl     = pci_read_u16_le(cfg, (DWORD)offset + 2u);
    is64     = (ctrl & 0x0080u) != 0u ? 1u : 0u;
    has_mask = (ctrl & 0x0100u) != 0u ? 1u : 0u;

    cap_len = is64 != 0u ? (has_mask != 0u ? 24u : 14u) : (has_mask != 0u ? 20u : 10u);
    if ((DWORD)offset + cap_len > PCI_CFG_SPACE_SIZE) {
        return PCI_ERR_BOUNDS;
    }

    addr_lo = pci_read_u32_le(cfg, (DWORD)offset + 4u);
    if (is64 != 0u) {
        addr_hi  = pci_read_u32_le(cfg, (DWORD)offset + 8u);
        data_off = (DWORD)offset + 12u;
    } else {
        data_off = (DWORD)offset + 8u;
    }

    out9[0] = (ctrl & 0x0001u) != 0u ? 1u : 0u;
    out9[1] = 1u << ((ctrl >> 1) & 0x07u);
    out9[2] = 1u << ((ctrl >> 4) & 0x07u);
    out9[3] = is64;
    out9[4] = has_mask;
    out9[5] = addr_lo;
    out9[6] = addr_hi;
    out9[7] = (DWORD)pci_read_u16_le(cfg, data_off);
    out9[8] = cap_len;
    return PCI_OK;
}

/*
 * Vendor-Specific (0x09): writes 2 DWORDs into out2:
 *   [0] cap_len (byte at offset + 2)
 *   [1] payload_offset (offset + 3)
 */
WASM_EXPORT INT32 pci_cap_decode_vendor(const BYTE *cfg, BYTE offset, DWORD *out2) {
    DWORD len;
    if (cfg == NULL || out2 == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset < PCI_CFG_HEADER_SIZE || (offset & 0x03u) != 0u || offset > (PCI_CFG_SPACE_SIZE - 3u)) {
        return PCI_ERR_BOUNDS;
    }
    if (cfg[offset] != PCI_CAP_ID_VNDR) {
        return PCI_ERR_BAD_CAP;
    }
    len = (DWORD)cfg[offset + 2u];
    if (len < 3u || (DWORD)offset + len > PCI_CFG_SPACE_SIZE) {
        return PCI_ERR_BOUNDS;
    }
    out2[0] = len;
    out2[1] = (DWORD)offset + 3u;
    return PCI_OK;
}

/*
 * PCI Express (0x10): writes 10 DWORDs into out10:
 *   [0] pcie_version (bits [3:0] of PCIe Caps)
 *   [1] device_port_type (bits [7:4] of PCIe Caps)
 *   [2] slot_implemented (bit 8 of PCIe Caps)
 *   [3] max_payload_supported (bytes: 128 << bits [2:0] of DevCap)
 *   [4] max_payload_configured (bytes: 128 << bits [7:5] of DevCtl)
 *   [5] max_read_req_size (bytes: 128 << bits [14:12] of DevCtl)
 *   [6] link_max_speed (bits [3:0] of LinkCap)
 *   [7] link_max_width (bits [9:4] of LinkCap)
 *   [8] link_cur_speed (bits [3:0] of LinkSta)
 *   [9] link_cur_width (bits [9:4] of LinkSta)
 */
WASM_EXPORT INT32 pci_cap_decode_pcie(const BYTE *cfg, BYTE offset, DWORD *out10) {
    WORD pcie_caps;
    DWORD dev_cap;
    WORD dev_ctl;
    DWORD link_cap = 0u;
    WORD link_sta = 0u;

    if (cfg == NULL || out10 == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset < PCI_CFG_HEADER_SIZE || (offset & 0x03u) != 0u || offset > (PCI_CFG_SPACE_SIZE - 12u)) {
        return PCI_ERR_BOUNDS;
    }
    if (cfg[offset] != PCI_CAP_ID_EXP) {
        return PCI_ERR_BAD_CAP;
    }
    pcie_caps = pci_read_u16_le(cfg, (DWORD)offset + 2u);
    dev_cap   = pci_read_u32_le(cfg, (DWORD)offset + 4u);
    dev_ctl   = pci_read_u16_le(cfg, (DWORD)offset + 8u);

    if ((DWORD)offset + 20u <= PCI_CFG_SPACE_SIZE) {
        link_cap = pci_read_u32_le(cfg, (DWORD)offset + 12u);
        link_sta = pci_read_u16_le(cfg, (DWORD)offset + 18u);
    }

    out10[0] = (DWORD)(pcie_caps & 0x000Fu);
    out10[1] = (DWORD)((pcie_caps >> 4) & 0x000Fu);
    out10[2] = (pcie_caps & 0x0100u) != 0u ? 1u : 0u;
    out10[3] = 128u << (dev_cap & 0x07u);
    out10[4] = 128u << ((dev_ctl >> 5) & 0x07u);
    out10[5] = 128u << ((dev_ctl >> 12) & 0x07u);
    out10[6] = link_cap & 0x0Fu;
    out10[7] = (link_cap >> 4) & 0x3Fu;
    out10[8] = (DWORD)(link_sta & 0x000Fu);
    out10[9] = (DWORD)((link_sta >> 4) & 0x003Fu);
    return PCI_OK;
}

/*
 * MSI-X (0x11): writes 7 DWORDs into out7:
 *   [0] table_size ((msg_ctrl & 0x07FF) + 1)
 *   [1] function_mask (bit 14 of msg_ctrl)
 *   [2] enabled (bit 15 of msg_ctrl)
 *   [3] table_bir (bits [2:0] of table DWORD)
 *   [4] table_offset (table DWORD & ~0x7)
 *   [5] pba_bir (bits [2:0] of PBA DWORD)
 *   [6] pba_offset (PBA DWORD & ~0x7)
 */
WASM_EXPORT INT32 pci_cap_decode_msix(const BYTE *cfg, BYTE offset, DWORD *out7) {
    WORD ctrl;
    DWORD tbl;
    DWORD pba;

    if (cfg == NULL || out7 == NULL) {
        return PCI_ERR_NULL;
    }
    if (offset < PCI_CFG_HEADER_SIZE || (offset & 0x03u) != 0u || offset > (PCI_CFG_SPACE_SIZE - 12u)) {
        return PCI_ERR_BOUNDS;
    }
    if (cfg[offset] != PCI_CAP_ID_MSIX) {
        return PCI_ERR_BAD_CAP;
    }
    ctrl = pci_read_u16_le(cfg, (DWORD)offset + 2u);
    tbl  = pci_read_u32_le(cfg, (DWORD)offset + 4u);
    pba  = pci_read_u32_le(cfg, (DWORD)offset + 8u);

    out7[0] = (DWORD)(ctrl & 0x07FFu) + 1u;
    out7[1] = (ctrl & 0x4000u) != 0u ? 1u : 0u;
    out7[2] = (ctrl & 0x8000u) != 0u ? 1u : 0u;
    out7[3] = tbl & 0x07u;
    out7[4] = tbl & 0xFFFFFFF8u;
    out7[5] = pba & 0x07u;
    out7[6] = pba & 0xFFFFFFF8u;
    return PCI_OK;
}
