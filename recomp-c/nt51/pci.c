/*
 * NT 5.1 (Windows XP SP1) PCI Bus Driver (pci.sys / base/busdrv/pci)
 * core config space, BAR sizing, bridge window, capability list,
 * arbiter range, and hardware ID helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/pci.h:
 *       PCI_MAX_DEVICES (32), PCI_MAX_FUNCTION (8), PCI_MAX_BRIDGE_NUMBER (0xFF),
 *       PCI_MULTIFUNCTION (0x80), PCI_DEVICE_TYPE (0), PCI_BRIDGE_TYPE (1),
 *       PCI_CARDBUS_BRIDGE_TYPE (2), PCI_COMMON_HDR_LENGTH (0x40),
 *       PCI_STATUS_CAPABILITIES_LIST (0x0010), PCI_ADDRESS_IO_SPACE (0x01),
 *       PCI_ADDRESS_MEMORY_TYPE_MASK (0x06), PCI_ADDRESS_MEMORY_PREFETCHABLE (0x08),
 *       PCI_ADDRESS_IO_ADDRESS_MASK (0xFFFFFFFC),
 *       PCI_ADDRESS_MEMORY_ADDRESS_MASK (0xFFFFFFF0),
 *       PCI_TYPE_32BIT (0x00), PCI_TYPE_20BIT (0x02), PCI_TYPE_64BIT (0x04),
 *       PCI_CAPABILITY_ID_POWER_MANAGEMENT (0x01), PCI_CAPABILITY_ID_AGP (0x02),
 *       PCI_CAPABILITY_ID_MSI (0x05)
 *   - base/busdrv/pci/pcip.h:
 *       PCI_MAX_CONFIG_TYPE (PCI_CARDBUS_BRIDGE_TYPE),
 *       PciGetConfigurationType
 *   - base/busdrv/pci/config.c:
 *       PciReadWriteConfigSpace, PCI_SLOT_NUMBER layout
 *   - base/busdrv/pci/utils.c:
 *       PciGetLengthFromBar
 *   - base/busdrv/pci/ppbridge.c:
 *       PciBridgeIoBase, PciBridgeIoLimit, PciBridgeMemoryBase,
 *       PciBridgeMemoryLimit, PciBridgePrefetchMemoryBase,
 *       PciBridgePrefetchMemoryLimit
 *   - base/busdrv/pci/enum.c:
 *       Capabilities pointer validation (DWORD-aligned, >= 0x40)
 *   - base/busdrv/pci/ar_busno.c & base/busdrv/pci/ar_memio.c:
 *       Bus number, I/O, and memory arbiter range conflict checks
 *   - base/busdrv/pci/id.c:
 *       PciQueryId hardware ID and compatible ID formatting
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 PCI constants (base/ntos/inc/pci.h, pcip.h) ---- */

#define PCI_MAX_DEVICES               32U
#define PCI_MAX_FUNCTION              8U
#define PCI_MAX_BRIDGE_NUMBER         0xFFU

#define PCI_COMMON_HDR_LENGTH         0x40U
#define PCI_CONFIG_SPACE_SIZE         0x100U

#define PCI_MULTIFUNCTION             0x80U
#define PCI_DEVICE_TYPE               0x00U
#define PCI_BRIDGE_TYPE               0x01U
#define PCI_CARDBUS_BRIDGE_TYPE       0x02U
#define PCI_MAX_CONFIG_TYPE           PCI_CARDBUS_BRIDGE_TYPE

#define PCI_TYPE0_ADDRESSES           6U
#define PCI_TYPE1_ADDRESSES           2U
#define PCI_TYPE2_ADDRESSES           5U

#define PCI_STATUS_CAPABILITIES_LIST  0x0010U

#define PCI_ADDRESS_IO_SPACE            0x00000001U
#define PCI_ADDRESS_MEMORY_TYPE_MASK    0x00000006U
#define PCI_ADDRESS_MEMORY_PREFETCHABLE 0x00000008U
#define PCI_ADDRESS_IO_ADDRESS_MASK     0xFFFFFFFCU
#define PCI_ADDRESS_MEMORY_ADDRESS_MASK 0xFFFFFFF0U

#define PCI_TYPE_32BIT                0x00U
#define PCI_TYPE_20BIT                0x02U
#define PCI_TYPE_64BIT                0x04U

#define PCI_CAP_ID_PM                 0x01U
#define PCI_CAP_ID_AGP                0x02U
#define PCI_CAP_ID_VPD                0x03U
#define PCI_CAP_ID_SLOTID             0x04U
#define PCI_CAP_ID_MSI                0x05U
#define PCI_CAP_ID_CPCI_HOTSWAP       0x06U
#define PCI_CAP_ID_PCIX               0x07U
#define PCI_CAP_ID_VENDOR             0x09U
#define PCI_CAP_ID_PCIE               0x10U
#define PCI_CAP_ID_MSIX               0x11U

/* Max DWORD-aligned capability headers in standard 256-byte config space: (256 - 64) / 4 */
#define PCI_MAX_CAPABILITIES          48U

/* PCI header byte offsets */
#define PCI_OFF_VENDOR_ID             0x00U
#define PCI_OFF_STATUS                0x06U
#define PCI_OFF_HEADER_TYPE           0x0EU
#define PCI_OFF_TYPE0_CAP_PTR         0x34U
#define PCI_OFF_TYPE1_IO_BASE         0x1CU
#define PCI_OFF_TYPE1_IO_LIMIT        0x1DU
#define PCI_OFF_TYPE1_MEM_BASE        0x20U
#define PCI_OFF_TYPE1_MEM_LIMIT       0x22U
#define PCI_OFF_TYPE1_PREF_BASE       0x24U
#define PCI_OFF_TYPE1_PREF_LIMIT      0x26U
#define PCI_OFF_TYPE1_PREF_BASE_HI    0x28U
#define PCI_OFF_TYPE1_PREF_LIMIT_HI   0x2CU
#define PCI_OFF_TYPE1_IO_BASE_HI      0x30U
#define PCI_OFF_TYPE1_IO_LIMIT_HI     0x32U
#define PCI_OFF_TYPE1_CAP_PTR         0x34U
#define PCI_OFF_TYPE2_CAP_PTR         0x14U

/* Arbiter instance IDs matching ar_busno.c and ar_memio.c */
#define PCI_ARB_BUS_NUMBER            0U
#define PCI_ARB_IO                    1U
#define PCI_ARB_MEMORY                2U
#define PCI_ARB_TYPE_COUNT            3U
#define PCI_ARB_MAX_RANGES            64U

/* Arbiter return codes */
#define PCI_ARB_OK                    0U
#define PCI_ARB_CONFLICT              1U
#define PCI_ARB_INVALID               2U
#define PCI_ARB_FULL                  3U

/* ---- Static buffers (no heap, avoid large stack frames) ---- */

#define PCI_SCRATCH_SIZE 4096U
static uint8_t g_scratch[PCI_SCRATCH_SIZE];

static const char g_hex_upper[] = "0123456789ABCDEF";

static const char g_cap_name_pm[]      = "PM";
static const char g_cap_name_agp[]     = "AGP";
static const char g_cap_name_vpd[]     = "VPD";
static const char g_cap_name_slotid[]  = "SlotID";
static const char g_cap_name_msi[]     = "MSI";
static const char g_cap_name_cpci[]    = "CompactPCI";
static const char g_cap_name_pcix[]    = "PCIX";
static const char g_cap_name_vendor[]  = "Vendor";
static const char g_cap_name_pcie[]    = "PCIe";
static const char g_cap_name_msix[]    = "MSI-X";
static const char g_cap_name_unknown[] = "Unknown";

typedef struct PciArbRange {
    uint32_t start_lo;
    uint32_t start_hi;
    uint32_t end_lo;    /* inclusive end address */
    uint32_t end_hi;    /* inclusive end address */
    uint32_t owner_id;
    uint8_t  flags;
    uint8_t  used;
    uint8_t  pad[2];
} PciArbRange;

static PciArbRange g_arb_ranges[PCI_ARB_TYPE_COUNT][PCI_ARB_MAX_RANGES];

/* ---- Internal helpers (no libc, no __multi3) ---- */

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static int u64_lt(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi < b_hi;
    }
    return a_lo < b_lo;
}

static int u64_le(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi < b_hi;
    }
    return a_lo <= b_lo;
}

static int u64_gt(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi > b_hi;
    }
    return a_lo > b_lo;
}

static void u64_add(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi,
                    uint32_t *out_lo, uint32_t *out_hi, uint32_t *overflow) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1U : 0U;
    uint32_t hi = a_hi + b_hi + carry;
    uint32_t ov = 0U;
    if (hi < a_hi || (carry != 0U && hi == a_hi)) {
        ov = 1U;
    }
    *out_lo = lo;
    *out_hi = hi;
    if (overflow != 0) {
        *overflow = ov;
    }
}

static void u64_sub1(uint32_t a_lo, uint32_t a_hi, uint32_t *out_lo, uint32_t *out_hi) {
    if (a_lo == 0U) {
        *out_lo = 0xFFFFFFFFU;
        *out_hi = a_hi - 1U;
    } else {
        *out_lo = a_lo - 1U;
        *out_hi = a_hi;
    }
}

static int u64_calc_end(uint32_t start_lo, uint32_t start_hi,
                        uint32_t len_lo, uint32_t len_hi,
                        uint32_t *end_lo, uint32_t *end_hi) {
    uint32_t len_m1_lo;
    uint32_t len_m1_hi;
    uint32_t ov = 0U;

    if (len_lo == 0U && len_hi == 0U) {
        return 0;
    }
    u64_sub1(len_lo, len_hi, &len_m1_lo, &len_m1_hi);
    u64_add(start_lo, start_hi, len_m1_lo, len_m1_hi, end_lo, end_hi, &ov);
    return (ov == 0U) ? 1 : 0;
}

static int ranges_overlap(uint32_t a_start_lo, uint32_t a_start_hi,
                          uint32_t a_end_lo, uint32_t a_end_hi,
                          uint32_t b_start_lo, uint32_t b_start_hi,
                          uint32_t b_end_lo, uint32_t b_end_hi) {
    if (u64_lt(a_end_lo, a_end_hi, b_start_lo, b_start_hi)) {
        return 0;
    }
    if (u64_gt(a_start_lo, a_start_hi, b_end_lo, b_end_hi)) {
        return 0;
    }
    return 1;
}

static uint32_t is_power_of_two(uint32_t v) {
    return (v != 0U) && ((v & (v - 1U)) == 0U);
}

static void zero_range_entry(PciArbRange *r) {
    r->start_lo = 0U;
    r->start_hi = 0U;
    r->end_lo = 0U;
    r->end_hi = 0U;
    r->owner_id = 0U;
    r->flags = 0U;
    r->used = 0U;
    r->pad[0] = 0U;
    r->pad[1] = 0U;
}

static void copy_cstr(uint8_t *dst, uint32_t *pos, uint32_t cap, const char *s) {
    uint32_t i = 0U;
    while (s[i] != '\0' && *pos < cap) {
        dst[*pos] = (uint8_t)s[i];
        (*pos)++;
        i++;
    }
}

static void append_hex_n(uint8_t *dst, uint32_t *pos, uint32_t cap,
                         uint32_t val, uint32_t digits) {
    uint32_t i;
    for (i = 0U; i < digits; i++) {
        uint32_t shift = (digits - 1U - i) * 4U;
        uint32_t nib = (val >> shift) & 0xFU;
        if (*pos < cap) {
            dst[*pos] = (uint8_t)g_hex_upper[nib];
            (*pos)++;
        }
    }
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT uint32_t pci_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t pci_scratch_size(void) {
    return PCI_SCRATCH_SIZE;
}

/* ---- PCI_SLOT_NUMBER & Config Space Header Type (pci.h, pcip.h, config.c) ---- */

WASM_EXPORT uint32_t pci_slot_encode(uint32_t dev, uint32_t func) {
    if (dev >= PCI_MAX_DEVICES || func >= PCI_MAX_FUNCTION) {
        return 0xFFFFFFFFU;
    }
    return (dev & 0x1FU) | ((func & 0x07U) << 5);
}

WASM_EXPORT uint32_t pci_slot_device(uint32_t slot) {
    return slot & 0x1FU;
}

WASM_EXPORT uint32_t pci_slot_function(uint32_t slot) {
    return (slot >> 5) & 0x07U;
}

WASM_EXPORT uint32_t pci_slot_is_valid(uint32_t slot) {
    return ((slot & ~0xFFU) == 0U) ? 1U : 0U;
}

/*
 * Type 1 configuration address register (PCI_TYPE1_ADDR_PORT 0xCF8)
 * matching PCI_TYPE1_CFG_BITS in base/ntos/inc/pci.h.
 */
WASM_EXPORT uint32_t pci_cfg_type1_addr(uint32_t bus, uint32_t dev,
                                        uint32_t func, uint32_t offset) {
    if (bus > PCI_MAX_BRIDGE_NUMBER || dev >= PCI_MAX_DEVICES ||
        func >= PCI_MAX_FUNCTION || offset >= PCI_CONFIG_SPACE_SIZE) {
        return 0U;
    }
    return 0x80000000U
         | ((bus & 0xFFU) << 16)
         | ((dev & 0x1FU) << 11)
         | ((func & 0x07U) << 8)
         | (offset & 0xFCU);
}

WASM_EXPORT uint32_t pci_header_type(uint8_t raw_header_type) {
    return (uint32_t)(raw_header_type & (uint8_t)(~PCI_MULTIFUNCTION));
}

WASM_EXPORT uint32_t pci_header_is_multifunction(uint8_t raw_header_type) {
    return ((raw_header_type & PCI_MULTIFUNCTION) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t pci_header_is_valid(uint8_t raw_header_type) {
    return (pci_header_type(raw_header_type) <= PCI_MAX_CONFIG_TYPE) ? 1U : 0U;
}

WASM_EXPORT uint32_t pci_header_bar_count(uint8_t raw_header_type) {
    uint32_t t = pci_header_type(raw_header_type);
    if (t == PCI_DEVICE_TYPE) {
        return PCI_TYPE0_ADDRESSES;
    }
    if (t == PCI_BRIDGE_TYPE) {
        return PCI_TYPE1_ADDRESSES;
    }
    return 0U;
}

WASM_EXPORT uint32_t pci_validate_config_header(const uint8_t *cfg, uint32_t len) {
    uint32_t vendor_id;
    uint8_t raw_ht;

    if (cfg == 0 || len < PCI_COMMON_HDR_LENGTH) {
        return 0U;
    }
    vendor_id = read_u16_le(cfg + PCI_OFF_VENDOR_ID);
    if (vendor_id == 0xFFFFU || vendor_id == 0x0000U) {
        return 0U;
    }
    raw_ht = cfg[PCI_OFF_HEADER_TYPE];
    return pci_header_is_valid(raw_ht);
}

/* ---- BAR probe / size mask decoder (base/busdrv/pci/utils.c PciGetLengthFromBar) ---- */

WASM_EXPORT uint32_t pci_bar_is_io(uint32_t bar_val) {
    return bar_val & PCI_ADDRESS_IO_SPACE;
}

WASM_EXPORT uint32_t pci_bar_mem_type(uint32_t bar_val) {
    if (bar_val & PCI_ADDRESS_IO_SPACE) {
        return 0U;
    }
    return (bar_val & PCI_ADDRESS_MEMORY_TYPE_MASK) >> 1;
}

WASM_EXPORT uint32_t pci_bar_is_prefetchable(uint32_t bar_val) {
    if (bar_val & PCI_ADDRESS_IO_SPACE) {
        return 0U;
    }
    return ((bar_val & PCI_ADDRESS_MEMORY_PREFETCHABLE) != 0U) ? 1U : 0U;
}

/*
 * Exact port of PciGetLengthFromBar() from base/busdrv/pci/utils.c.
 * Given the value read back after writing 0xFFFFFFFF to a BAR, returns
 * the power-of-two size in bytes (0 if unimplemented or >= 4GB for 64-bit).
 */
WASM_EXPORT uint32_t pci_bar_length(uint32_t bar_mask) {
    uint32_t masked;
    uint32_t length;

    if (bar_mask & PCI_ADDRESS_IO_SPACE) {
        masked = bar_mask & PCI_ADDRESS_IO_ADDRESS_MASK;
    } else {
        masked = bar_mask & PCI_ADDRESS_MEMORY_ADDRESS_MASK;
    }

    if (masked == 0U) {
        return 0U;
    }

    length = (0xFFFFFFFFU - masked) + 1U;
    if (((length - 1U) & length) != 0U) {
        /*
         * Device cannot reside at top of 32-bit address space (e.g. below 1MB).
         * Scan from minimum 4-byte alignment matching NT 5.1 PciGetLengthFromBar.
         */
        length = 4U;
        while ((length != 0U) && ((length | masked) != masked)) {
            length <<= 1;
        }
    }
    return length;
}

static void bar_size64(uint32_t mask_lo, uint32_t mask_hi,
                       uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t m_lo = mask_lo & PCI_ADDRESS_MEMORY_ADDRESS_MASK;
    uint32_t m_hi = mask_hi;
    uint32_t inv_lo;
    uint32_t inv_hi;
    uint32_t sz_lo;
    uint32_t sz_hi;

    if (m_lo == 0U && m_hi == 0U) {
        *out_lo = 0U;
        *out_hi = 0U;
        return;
    }

    if (m_lo != 0U) {
        /* Lowest set bit in m_lo gives size directly as a power of two. */
        *out_lo = m_lo & (~m_lo + 1U);
        *out_hi = 0U;
        return;
    }

    /* Size >= 4GB: lowest set bit in m_hi gives the upper 32-bit size. */
    inv_lo = 0U;
    inv_hi = m_hi & (~m_hi + 1U);
    sz_lo = inv_lo;
    sz_hi = inv_hi;
    *out_lo = sz_lo;
    *out_hi = sz_hi;
}

WASM_EXPORT uint32_t pci_bar_size64_low(uint32_t mask_lo, uint32_t mask_hi) {
    uint32_t lo = 0U;
    uint32_t hi = 0U;
    bar_size64(mask_lo, mask_hi, &lo, &hi);
    return lo;
}

WASM_EXPORT uint32_t pci_bar_size64_high(uint32_t mask_lo, uint32_t mask_hi) {
    uint32_t lo = 0U;
    uint32_t hi = 0U;
    bar_size64(mask_lo, mask_hi, &lo, &hi);
    return hi;
}

/*
 * Writes 6 uint32_t words to out:
 *   out[0] = is_io (0=memory, 1=io)
 *   out[1] = mem_type (0=32-bit, 1=20-bit, 2=64-bit, 3=reserved)
 *   out[2] = prefetchable (0 or 1)
 *   out[3] = size_lo
 *   out[4] = size_hi
 *   out[5] = is_64bit (0 or 1)
 * Returns 1 if implemented (size != 0), 0 otherwise.
 */
WASM_EXPORT uint32_t pci_bar_decode_into(uint32_t bar_mask_lo, uint32_t bar_mask_hi,
                                         uint32_t *out) {
    uint32_t is_io;
    uint32_t mem_type;
    uint32_t is_64bit;
    uint32_t pref;
    uint32_t sz_lo = 0U;
    uint32_t sz_hi = 0U;

    if (out == 0) {
        return 0U;
    }

    is_io = pci_bar_is_io(bar_mask_lo);
    mem_type = pci_bar_mem_type(bar_mask_lo);
    pref = pci_bar_is_prefetchable(bar_mask_lo);
    is_64bit = (!is_io && ((bar_mask_lo & PCI_ADDRESS_MEMORY_TYPE_MASK) == PCI_TYPE_64BIT)) ? 1U : 0U;

    if (is_64bit) {
        bar_size64(bar_mask_lo, bar_mask_hi, &sz_lo, &sz_hi);
    } else {
        sz_lo = pci_bar_length(bar_mask_lo);
        sz_hi = 0U;
    }

    out[0] = is_io;
    out[1] = mem_type;
    out[2] = pref;
    out[3] = sz_lo;
    out[4] = sz_hi;
    out[5] = is_64bit;

    return (sz_lo != 0U || sz_hi != 0U) ? 1U : 0U;
}

/* ---- Type 1 Bridge window decoders (base/busdrv/pci/ppbridge.c) ---- */

WASM_EXPORT uint32_t pci_bridge_io_is_32bit(uint8_t io_base, uint8_t io_limit) {
    return (((io_base & 0x0FU) == 0x01U) && ((io_limit & 0x0FU) == 0x01U)) ? 1U : 0U;
}

/* Matches PciBridgeIoBase in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_io_base(uint8_t io_base, uint32_t io_base_upper16) {
    uint32_t base = ((uint32_t)(io_base & 0xF0U)) << 8;
    if ((io_base & 0x0FU) == 0x01U) {
        base |= (io_base_upper16 & 0xFFFFU) << 16;
    }
    return base;
}

/* Matches PciBridgeIoLimit in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_io_limit(uint8_t io_limit, uint32_t io_limit_upper16) {
    uint32_t limit = ((uint32_t)(io_limit & 0xF0U)) << 8;
    if ((io_limit & 0x0FU) == 0x01U) {
        limit |= (io_limit_upper16 & 0xFFFFU) << 16;
    }
    return limit | 0x0FFFU;
}

/* Matches PciBridgeMemoryBase in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_mem_base(uint32_t mem_base16) {
    return (mem_base16 & 0xFFF0U) << 16;
}

/* Matches PciBridgeMemoryLimit in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_mem_limit(uint32_t mem_limit16) {
    return ((mem_limit16 & 0xFFF0U) << 16) | 0x000FFFFFU;
}

/* Matches PciBridgePrefetchMemoryBase in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_pref_base_lo(uint32_t pref_base16) {
    return (pref_base16 & 0xFFF0U) << 16;
}

WASM_EXPORT uint32_t pci_bridge_pref_base_hi(uint32_t pref_base16, uint32_t pref_base_upper32) {
    return ((pref_base16 & 0x000FU) == 0x0001U) ? pref_base_upper32 : 0U;
}

/* Matches PciBridgePrefetchMemoryLimit in ppbridge.c */
WASM_EXPORT uint32_t pci_bridge_pref_limit_lo(uint32_t pref_limit16) {
    return ((pref_limit16 & 0xFFF0U) << 16) | 0x000FFFFFU;
}

WASM_EXPORT uint32_t pci_bridge_pref_limit_hi(uint32_t pref_limit16, uint32_t pref_limit_upper32) {
    return ((pref_limit16 & 0x000FU) == 0x0001U) ? pref_limit_upper32 : 0U;
}

WASM_EXPORT uint32_t pci_bridge_window_enabled(uint32_t base_lo, uint32_t base_hi,
                                               uint32_t limit_lo, uint32_t limit_hi) {
    return u64_le(base_lo, base_hi, limit_lo, limit_hi) ? 1U : 0U;
}

WASM_EXPORT uint32_t pci_bridge_contains(uint32_t win_base_lo, uint32_t win_base_hi,
                                         uint32_t win_limit_lo, uint32_t win_limit_hi,
                                         uint32_t addr_lo, uint32_t addr_hi,
                                         uint32_t len) {
    uint32_t end_lo = 0U;
    uint32_t end_hi = 0U;

    if (!pci_bridge_window_enabled(win_base_lo, win_base_hi, win_limit_lo, win_limit_hi)) {
        return 0U;
    }
    if (!u64_calc_end(addr_lo, addr_hi, len, 0U, &end_lo, &end_hi)) {
        return 0U;
    }
    if (!u64_le(win_base_lo, win_base_hi, addr_lo, addr_hi)) {
        return 0U;
    }
    if (!u64_le(end_lo, end_hi, win_limit_lo, win_limit_hi)) {
        return 0U;
    }
    return 1U;
}

/*
 * Decodes all three Type 1 bridge windows into out[0..11]:
 *   [0] io_base, [1] io_limit, [2] io_enabled
 *   [3] mem_base, [4] mem_limit, [5] mem_enabled
 *   [6] pref_base_lo, [7] pref_base_hi, [8] pref_limit_lo, [9] pref_limit_hi
 *   [10] pref_enabled, [11] pref_is_64bit
 */
WASM_EXPORT uint32_t pci_bridge_decode_windows(const uint8_t *cfg, uint32_t len, uint32_t *out) {
    uint8_t io_b;
    uint8_t io_l;
    uint32_t io_b_hi;
    uint32_t io_l_hi;
    uint32_t mem_b;
    uint32_t mem_l;
    uint32_t pref_b;
    uint32_t pref_l;
    uint32_t pref_b_u32;
    uint32_t pref_l_u32;
    uint32_t iob;
    uint32_t iol;
    uint32_t mb;
    uint32_t ml;
    uint32_t pbl;
    uint32_t pbh;
    uint32_t pll;
    uint32_t plh;

    if (cfg == 0 || out == 0 || len < PCI_COMMON_HDR_LENGTH) {
        return 0U;
    }
    if (pci_header_type(cfg[PCI_OFF_HEADER_TYPE]) != PCI_BRIDGE_TYPE) {
        return 0U;
    }

    io_b = cfg[PCI_OFF_TYPE1_IO_BASE];
    io_l = cfg[PCI_OFF_TYPE1_IO_LIMIT];
    io_b_hi = read_u16_le(cfg + PCI_OFF_TYPE1_IO_BASE_HI);
    io_l_hi = read_u16_le(cfg + PCI_OFF_TYPE1_IO_LIMIT_HI);
    iob = pci_bridge_io_base(io_b, io_b_hi);
    iol = pci_bridge_io_limit(io_l, io_l_hi);

    mem_b = read_u16_le(cfg + PCI_OFF_TYPE1_MEM_BASE);
    mem_l = read_u16_le(cfg + PCI_OFF_TYPE1_MEM_LIMIT);
    mb = pci_bridge_mem_base(mem_b);
    ml = pci_bridge_mem_limit(mem_l);

    pref_b = read_u16_le(cfg + PCI_OFF_TYPE1_PREF_BASE);
    pref_l = read_u16_le(cfg + PCI_OFF_TYPE1_PREF_LIMIT);
    pref_b_u32 = read_u32_le(cfg + PCI_OFF_TYPE1_PREF_BASE_HI);
    pref_l_u32 = read_u32_le(cfg + PCI_OFF_TYPE1_PREF_LIMIT_HI);
    pbl = pci_bridge_pref_base_lo(pref_b);
    pbh = pci_bridge_pref_base_hi(pref_b, pref_b_u32);
    pll = pci_bridge_pref_limit_lo(pref_l);
    plh = pci_bridge_pref_limit_hi(pref_l, pref_l_u32);

    out[0]  = iob;
    out[1]  = iol;
    out[2]  = pci_bridge_window_enabled(iob, 0U, iol, 0U);
    out[3]  = mb;
    out[4]  = ml;
    out[5]  = pci_bridge_window_enabled(mb, 0U, ml, 0U);
    out[6]  = pbl;
    out[7]  = pbh;
    out[8]  = pll;
    out[9]  = plh;
    out[10] = pci_bridge_window_enabled(pbl, pbh, pll, plh);
    out[11] = (((pref_b & 0x000FU) == 0x0001U) && ((pref_l & 0x000FU) == 0x0001U)) ? 1U : 0U;

    return 1U;
}

/* ---- PCI Capability list walker (enum.c, base/ntos/inc/pci.h) ---- */

WASM_EXPORT uint32_t pci_cap_id_name_ptr(uint8_t cap_id) {
    const char *s = g_cap_name_unknown;
    switch (cap_id) {
    case PCI_CAP_ID_PM:           s = g_cap_name_pm; break;
    case PCI_CAP_ID_AGP:          s = g_cap_name_agp; break;
    case PCI_CAP_ID_VPD:          s = g_cap_name_vpd; break;
    case PCI_CAP_ID_SLOTID:       s = g_cap_name_slotid; break;
    case PCI_CAP_ID_MSI:          s = g_cap_name_msi; break;
    case PCI_CAP_ID_CPCI_HOTSWAP: s = g_cap_name_cpci; break;
    case PCI_CAP_ID_PCIX:         s = g_cap_name_pcix; break;
    case PCI_CAP_ID_VENDOR:       s = g_cap_name_vendor; break;
    case PCI_CAP_ID_PCIE:         s = g_cap_name_pcie; break;
    case PCI_CAP_ID_MSIX:         s = g_cap_name_msix; break;
    default:                      s = g_cap_name_unknown; break;
    }
    return (uint32_t)(uintptr_t)s;
}

static uint32_t get_cap_head_offset(const uint8_t *cfg, uint32_t len) {
    uint32_t status;
    uint32_t htype;
    uint8_t ptr;

    if (cfg == 0 || len < PCI_COMMON_HDR_LENGTH) {
        return 0U;
    }
    status = read_u16_le(cfg + PCI_OFF_STATUS);
    if ((status & PCI_STATUS_CAPABILITIES_LIST) == 0U) {
        return 0U;
    }
    htype = pci_header_type(cfg[PCI_OFF_HEADER_TYPE]);
    if (htype == PCI_DEVICE_TYPE) {
        ptr = cfg[PCI_OFF_TYPE0_CAP_PTR];
    } else if (htype == PCI_BRIDGE_TYPE) {
        ptr = cfg[PCI_OFF_TYPE1_CAP_PTR];
    } else if (htype == PCI_CARDBUS_BRIDGE_TYPE) {
        ptr = cfg[PCI_OFF_TYPE2_CAP_PTR];
    } else {
        return 0U;
    }
    /* NT 5.1 enum.c requires DWORD alignment and offset >= PCI_COMMON_HDR_LENGTH. */
    ptr = (uint8_t)(ptr & 0xFCU);
    if (ptr < PCI_COMMON_HDR_LENGTH || (uint32_t)ptr + 1U >= len) {
        return 0U;
    }
    return (uint32_t)ptr;
}

WASM_EXPORT uint32_t pci_cap_walk(const uint8_t *cfg, uint32_t len,
                                  uint8_t *out_ids, uint8_t *out_offsets,
                                  uint32_t max_out) {
    uint32_t visited[8]; /* 256-bit bitmap covering 0x00..0xFF */
    uint32_t ptr;
    uint32_t count = 0U;
    uint32_t i;

    for (i = 0U; i < 8U; i++) {
        visited[i] = 0U;
    }

    ptr = get_cap_head_offset(cfg, len);
    while (ptr != 0U && count < PCI_MAX_CAPABILITIES) {
        uint32_t word_idx;
        uint32_t bit_mask;
        uint8_t cap_id;
        uint8_t next_ptr;

        if (ptr < PCI_COMMON_HDR_LENGTH || ptr + 1U >= len || (ptr & 0x03U) != 0U) {
            break;
        }
        word_idx = (ptr >> 5) & 7U;
        bit_mask = 1U << (ptr & 31U);
        if ((visited[word_idx] & bit_mask) != 0U) {
            break;
        }
        visited[word_idx] |= bit_mask;

        cap_id = cfg[ptr];
        next_ptr = (uint8_t)(cfg[ptr + 1U] & 0xFCU);

        if (count < max_out) {
            if (out_ids != 0) {
                out_ids[count] = cap_id;
            }
            if (out_offsets != 0) {
                out_offsets[count] = (uint8_t)ptr;
            }
        }
        count++;
        ptr = (uint32_t)next_ptr;
    }

    return count;
}

WASM_EXPORT uint32_t pci_cap_find(const uint8_t *cfg, uint32_t len, uint8_t target_id) {
    uint32_t visited[8];
    uint32_t ptr;
    uint32_t steps = 0U;
    uint32_t i;

    for (i = 0U; i < 8U; i++) {
        visited[i] = 0U;
    }

    ptr = get_cap_head_offset(cfg, len);
    while (ptr != 0U && steps < PCI_MAX_CAPABILITIES) {
        uint32_t word_idx;
        uint32_t bit_mask;

        if (ptr < PCI_COMMON_HDR_LENGTH || ptr + 1U >= len || (ptr & 0x03U) != 0U) {
            break;
        }
        word_idx = (ptr >> 5) & 7U;
        bit_mask = 1U << (ptr & 31U);
        if ((visited[word_idx] & bit_mask) != 0U) {
            break;
        }
        visited[word_idx] |= bit_mask;

        if (cfg[ptr] == target_id) {
            return ptr;
        }
        ptr = (uint32_t)(cfg[ptr + 1U] & 0xFCU);
        steps++;
    }

    return 0U;
}

/* ---- Bus / Memory / I/O range arbiter (ar_busno.c, ar_memio.c) ---- */

WASM_EXPORT uint32_t pci_arb_reset(uint32_t arb_type) {
    uint32_t i;
    if (arb_type >= PCI_ARB_TYPE_COUNT) {
        return 0U;
    }
    for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
        zero_range_entry(&g_arb_ranges[arb_type][i]);
    }
    return 1U;
}

WASM_EXPORT uint32_t pci_arb_count(uint32_t arb_type) {
    uint32_t i;
    uint32_t count = 0U;
    if (arb_type >= PCI_ARB_TYPE_COUNT) {
        return 0U;
    }
    for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
        if (g_arb_ranges[arb_type][i].used != 0U) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t pci_arb_check_conflict(uint32_t arb_type,
                                            uint32_t start_lo, uint32_t start_hi,
                                            uint32_t len_lo, uint32_t len_hi) {
    uint32_t end_lo = 0U;
    uint32_t end_hi = 0U;
    uint32_t i;

    if (arb_type >= PCI_ARB_TYPE_COUNT) {
        return 1U;
    }
    if (!u64_calc_end(start_lo, start_hi, len_lo, len_hi, &end_lo, &end_hi)) {
        return 1U;
    }
    for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
        const PciArbRange *r = &g_arb_ranges[arb_type][i];
        if (r->used != 0U) {
            if (ranges_overlap(start_lo, start_hi, end_lo, end_hi,
                               r->start_lo, r->start_hi, r->end_lo, r->end_hi)) {
                return 1U;
            }
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t pci_arb_add_range(uint32_t arb_type,
                                       uint32_t start_lo, uint32_t start_hi,
                                       uint32_t len_lo, uint32_t len_hi,
                                       uint32_t owner_id, uint8_t flags) {
    uint32_t end_lo = 0U;
    uint32_t end_hi = 0U;
    uint32_t i;
    uint32_t free_idx = PCI_ARB_MAX_RANGES;

    if (arb_type >= PCI_ARB_TYPE_COUNT) {
        return PCI_ARB_INVALID;
    }
    if (!u64_calc_end(start_lo, start_hi, len_lo, len_hi, &end_lo, &end_hi)) {
        return PCI_ARB_INVALID;
    }
    if (arb_type == PCI_ARB_BUS_NUMBER && (start_hi != 0U || end_hi != 0U || end_lo > PCI_MAX_BRIDGE_NUMBER)) {
        return PCI_ARB_INVALID;
    }

    for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
        const PciArbRange *r = &g_arb_ranges[arb_type][i];
        if (r->used != 0U) {
            if (ranges_overlap(start_lo, start_hi, end_lo, end_hi,
                               r->start_lo, r->start_hi, r->end_lo, r->end_hi)) {
                return PCI_ARB_CONFLICT;
            }
        } else if (free_idx == PCI_ARB_MAX_RANGES) {
            free_idx = i;
        }
    }

    if (free_idx == PCI_ARB_MAX_RANGES) {
        return PCI_ARB_FULL;
    }

    g_arb_ranges[arb_type][free_idx].start_lo = start_lo;
    g_arb_ranges[arb_type][free_idx].start_hi = start_hi;
    g_arb_ranges[arb_type][free_idx].end_lo = end_lo;
    g_arb_ranges[arb_type][free_idx].end_hi = end_hi;
    g_arb_ranges[arb_type][free_idx].owner_id = owner_id;
    g_arb_ranges[arb_type][free_idx].flags = flags;
    g_arb_ranges[arb_type][free_idx].used = 1U;
    return PCI_ARB_OK;
}

WASM_EXPORT uint32_t pci_arb_remove_owner(uint32_t arb_type, uint32_t owner_id) {
    uint32_t i;
    uint32_t removed = 0U;

    if (arb_type >= PCI_ARB_TYPE_COUNT) {
        return 0U;
    }
    for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
        if (g_arb_ranges[arb_type][i].used != 0U &&
            g_arb_ranges[arb_type][i].owner_id == owner_id) {
            zero_range_entry(&g_arb_ranges[arb_type][i]);
            removed++;
        }
    }
    return removed;
}

static int align_up_u64(uint32_t val_lo, uint32_t val_hi, uint32_t align,
                        uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t mask = align - 1U;
    uint32_t rem = val_lo & mask;
    uint32_t add;
    uint32_t ov = 0U;

    if (rem == 0U) {
        *out_lo = val_lo;
        *out_hi = val_hi;
        return 1;
    }
    add = align - rem;
    u64_add(val_lo, val_hi, add, 0U, out_lo, out_hi, &ov);
    return (ov == 0U) ? 1 : 0;
}

/*
 * First-fit aligned allocator across [min, max] for bus/IO/memory spaces.
 * Writes allocated start [lo, hi] into out_start[0..1].
 */
WASM_EXPORT uint32_t pci_arb_allocate(uint32_t arb_type,
                                      uint32_t min_lo, uint32_t min_hi,
                                      uint32_t max_lo, uint32_t max_hi,
                                      uint32_t len_lo, uint32_t align_lo,
                                      uint32_t owner_id, uint32_t *out_start) {
    uint32_t cur_lo;
    uint32_t cur_hi;
    uint32_t align = (align_lo == 0U) ? 1U : align_lo;
    uint32_t iter;

    if (arb_type >= PCI_ARB_TYPE_COUNT || out_start == 0 ||
        len_lo == 0U || !is_power_of_two(align)) {
        return PCI_ARB_INVALID;
    }
    if (u64_gt(min_lo, min_hi, max_lo, max_hi)) {
        return PCI_ARB_INVALID;
    }
    if (!align_up_u64(min_lo, min_hi, align, &cur_lo, &cur_hi)) {
        return PCI_ARB_CONFLICT;
    }

    for (iter = 0U; iter <= PCI_ARB_MAX_RANGES; iter++) {
        uint32_t end_lo = 0U;
        uint32_t end_hi = 0U;
        uint32_t i;
        int hit_conflict = 0;
        uint32_t jump_lo = 0U;
        uint32_t jump_hi = 0U;

        if (!u64_calc_end(cur_lo, cur_hi, len_lo, 0U, &end_lo, &end_hi)) {
            return PCI_ARB_CONFLICT;
        }
        if (u64_gt(end_lo, end_hi, max_lo, max_hi)) {
            return PCI_ARB_CONFLICT;
        }

        for (i = 0U; i < PCI_ARB_MAX_RANGES; i++) {
            const PciArbRange *r = &g_arb_ranges[arb_type][i];
            if (r->used != 0U &&
                ranges_overlap(cur_lo, cur_hi, end_lo, end_hi,
                               r->start_lo, r->start_hi, r->end_lo, r->end_hi)) {
                uint32_t ov = 0U;
                uint32_t cand_lo = 0U;
                uint32_t cand_hi = 0U;
                u64_add(r->end_lo, r->end_hi, 1U, 0U, &cand_lo, &cand_hi, &ov);
                if (ov != 0U) {
                    return PCI_ARB_CONFLICT;
                }
                if (!hit_conflict || u64_gt(cand_lo, cand_hi, jump_lo, jump_hi)) {
                    jump_lo = cand_lo;
                    jump_hi = cand_hi;
                }
                hit_conflict = 1;
            }
        }

        if (!hit_conflict) {
            uint32_t rc = pci_arb_add_range(arb_type, cur_lo, cur_hi, len_lo, 0U, owner_id, 0U);
            if (rc == PCI_ARB_OK) {
                out_start[0] = cur_lo;
                out_start[1] = cur_hi;
            }
            return rc;
        }

        if (!align_up_u64(jump_lo, jump_hi, align, &cur_lo, &cur_hi)) {
            return PCI_ARB_CONFLICT;
        }
    }

    return PCI_ARB_CONFLICT;
}

/* ---- Hardware ID formatter (base/busdrv/pci/id.c PciQueryId) ---- */

/*
 * Formats PCI\VEN_XXXX&DEV_XXXX&SUBSYS_XXXXXXXX&REV_XX (48 chars + NUL = 49 bytes).
 * Subsystem dword follows NT 5.1 id.c: (SubsystemId << 16) | SubsystemVendorId.
 * Returns string length excluding NUL, or 0 if out_buf is null or out_cap < 49.
 */
WASM_EXPORT uint32_t pci_format_hwid(uint32_t vendor_id, uint32_t device_id,
                                     uint32_t subsys_vendor_id, uint32_t subsys_id,
                                     uint8_t rev_id, uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0U;
    uint32_t subsystem;

    if (out_buf == 0 || out_cap < 49U) {
        return 0U;
    }

    subsystem = ((subsys_id & 0xFFFFU) << 16) | (subsys_vendor_id & 0xFFFFU);

    copy_cstr(out_buf, &pos, out_cap, "PCI\\VEN_");
    append_hex_n(out_buf, &pos, out_cap, vendor_id & 0xFFFFU, 4U);
    copy_cstr(out_buf, &pos, out_cap, "&DEV_");
    append_hex_n(out_buf, &pos, out_cap, device_id & 0xFFFFU, 4U);
    copy_cstr(out_buf, &pos, out_cap, "&SUBSYS_");
    append_hex_n(out_buf, &pos, out_cap, subsystem, 8U);
    copy_cstr(out_buf, &pos, out_cap, "&REV_");
    append_hex_n(out_buf, &pos, out_cap, (uint32_t)rev_id, 2U);
    out_buf[pos] = 0U;

    return pos;
}

/*
 * Formats PCI\VEN_XXXX&CC_CCSSPP (22 chars + NUL = 23 bytes).
 */
WASM_EXPORT uint32_t pci_format_compat_cc(uint32_t vendor_id, uint8_t base_class,
                                          uint8_t sub_class, uint8_t prog_if,
                                          uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0U;

    if (out_buf == 0 || out_cap < 23U) {
        return 0U;
    }

    copy_cstr(out_buf, &pos, out_cap, "PCI\\VEN_");
    append_hex_n(out_buf, &pos, out_cap, vendor_id & 0xFFFFU, 4U);
    copy_cstr(out_buf, &pos, out_cap, "&CC_");
    append_hex_n(out_buf, &pos, out_cap, (uint32_t)base_class, 2U);
    append_hex_n(out_buf, &pos, out_cap, (uint32_t)sub_class, 2U);
    append_hex_n(out_buf, &pos, out_cap, (uint32_t)prog_if, 2U);
    out_buf[pos] = 0U;

    return pos;
}

/*
 * Formats single-level PCI Instance ID ("%02X", PCI_DEVFUNC) matching id.c.
 */
WASM_EXPORT uint32_t pci_format_instance_id(uint32_t dev, uint32_t func,
                                            uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0U;
    uint32_t slot = pci_slot_encode(dev, func);

    if (out_buf == 0 || out_cap < 3U || slot == 0xFFFFFFFFU) {
        return 0U;
    }

    append_hex_n(out_buf, &pos, out_cap, slot, 2U);
    out_buf[pos] = 0U;

    return pos;
}
