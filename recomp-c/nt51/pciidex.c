/*
 * NT 5.1 (Windows XP SP1) PCI IDE Controller Driver (pciidex.sys /
 * drivers/storage/ide/pciidex) Bus Master DMA PRD table, register codecs,
 * PCI ProgIF decoder, legacy/native channel I/O port lookup, cycle timing
 * table, and transfer mode negotiation helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/ide/pciidex/bm.h:
 *       BUSMASTER_DMA_SIMPLEX_BIT (1 << 7), BUSMASTER_DEVICE1_DMA_OK (1 << 6),
 *       BUSMASTER_DEVICE0_DMA_OK (1 << 5), BUSMASTER_INTERRUPT (1 << 2),
 *       BUSMASTER_ERROR (1 << 1), BUSMASTER_ACTIVE (1 << 0),
 *       BUSMASTER_ZERO_BITS ((1 << 3) | (1 << 4)),
 *       IDE_BUS_MASTER_REGISTERS, PHYSICAL_REGION_DESCRIPTOR.
 *   - drivers/storage/ide/pciidex/bm.c:
 *       BusMasterInitialize (channel +0/+8 offset, BUSMASTER_ZERO_BITS check),
 *       BmRebuildScatterGatherList (64 KiB boundary split, even alignment,
 *       65536 encoded as ByteCount 0, EndOfTable on final descriptor),
 *       BmArm (0x09 read / 0x01 write), BmDisarm, BmStatus (0xFF guard).
 *   - drivers/storage/ide/pciidex/ctlrfdo.h:
 *       IsNativeMode macro, PCIIDEX_DCF_NO_ATAPI_DMA.
 *   - drivers/storage/ide/pciidex/ctlrfdo.c:
 *       ControllerOpMode (PCI class 0x01 / subclass 0x01 IDE or 0x04 RAID),
 *       AnalyzeResourceList (cmd len 8, ctrl len 4, BM BAR len 16).
 *   - drivers/storage/ide/pciidex/chanpdo.c:
 *       ChannelQueryResources (Primary 0x1F0/0x3F6 IRQ 14, Secondary
 *       0x170/0x376 IRQ 15), PciIdeChannelTransferModeSelect.
 *   - drivers/storage/ide/pciidex/pciidex.h:
 *       PCIIDE_CHAN0_IS_NATIVE_MODE .. PCIIDE_CHAN1_DUAL_MODE_CAPABLE.
 *   - drivers/storage/ide/inc/ide.h:
 *       PCIIDE_CONFIG_HEADER ProgIF bitfields (Chan0OpMode, Chan0Programmable,
 *       Chan1OpMode, Chan1Programmable, MasterIde).
 *   - drivers/storage/ide/inc/idep.h:
 *       IDE_STANDARD_PRIMARY_ADDRESS (0x1F0),
 *       IDE_STANDARD_SECONDARY_ADDRESS (0x170),
 *       BMSTATUS_* codes and BMSTATUS_SUCCESS macro,
 *       PIO_MODE0_CYCLE_TIME .. UDMA_MODE5_CYCLE_TIME.
 *   - drivers/storage/ide/inc/ideuser.h:
 *       PIO_MODE0..4, SWDMA_MODE0..2, MWDMA_MODE0..2, UDMA_MODE0..5,
 *       PIO_SUPPORT, SWDMA_SUPPORT, MWDMA_SUPPORT, UDMA33_SUPPORT,
 *       UDMA66_SUPPORT, UDMA100_SUPPORT, UDMA_SUPPORT, DMA_SUPPORT,
 *       DMADETECTIONLEVEL (DdlPioOnly, DdlFirmwareOk, DdlAlways),
 *       MAX_XFER_MODE (17), GenTransferModeMask, GetHighestTransferMode,
 *       GetHighestDMATransferMode, GetHighestPIOTransferMode, SetDefaultTiming.
 *   - base/ntos/inc/pci.h:
 *       PCI_CLASS_MASS_STORAGE_CTLR (0x01), PCI_SUBCLASS_MSC_RAID_CTLR (0x04).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 PCI / IDE constants ---- */

#define PCI_CLASS_MASS_STORAGE_CTLR         0x01U
#define PCI_SUBCLASS_MSC_IDE_CTLR           0x01U
#define PCI_SUBCLASS_MSC_RAID_CTLR          0x04U

/* ProgIF bit definitions (ide.h _PCIIDE_CONFIG_HEADER) */
#define PCIIDE_PROGIF_CHAN0_NATIVE          (1U << 0)
#define PCIIDE_PROGIF_CHAN0_PROGRAMMABLE    (1U << 1)
#define PCIIDE_PROGIF_CHAN1_NATIVE          (1U << 2)
#define PCIIDE_PROGIF_CHAN1_PROGRAMMABLE    (1U << 3)
#define PCIIDE_PROGIF_MASTER_IDE            (1U << 7)
#define PCIIDE_PROGIF_BOTH_NATIVE           (1U << 8)

/* Bus Master IDE Command Register bits (bm.c BmArm / BmDisarm) */
#define BM_CMD_START                        0x01U
#define BM_CMD_READ                         0x08U

/* Bus Master IDE Status Register bits (bm.h) */
#define BUSMASTER_ACTIVE                    (1U << 0)
#define BUSMASTER_ERROR                     (1U << 1)
#define BUSMASTER_INTERRUPT                 (1U << 2)
#define BUSMASTER_ZERO_BITS                 ((1U << 3) | (1U << 4))
#define BUSMASTER_DEVICE0_DMA_OK            (1U << 5)
#define BUSMASTER_DEVICE1_DMA_OK            (1U << 6)
#define BUSMASTER_DMA_SIMPLEX_BIT           (1U << 7)

/* Normalized BMSTATUS values (idep.h) */
#define BMSTATUS_NO_ERROR                   0U
#define BMSTATUS_NOT_REACH_END_OF_TRANSFER  (1U << 0)
#define BMSTATUS_ERROR_TRANSFER             (1U << 1)
#define BMSTATUS_INTERRUPT                  (1U << 2)

/* PRD table constraints (bm.h / bm.c) */
#define PCIIDEX_PRD_SIZE_BYTES              8U
#define PCIIDEX_PRD_EOT_BIT                 (1U << 31)
#define PCIIDEX_PRD_BYTE_COUNT_MASK         0x0000FFFFU
#define PCIIDEX_PRD_RESERVED_MASK           0x7FFF0000U
#define PCIIDEX_PRD_MAX_CHUNK               0x10000U  /* 64 KiB */
#define PCIIDEX_MAX_PRD_ENTRIES             256U

/* Legacy IDE channel I/O ports & IRQs (idep.h, chanpdo.c) */
#define IDE_STANDARD_PRIMARY_ADDRESS        0x1F0U
#define IDE_STANDARD_PRIMARY_CTRL           0x3F6U
#define IDE_STANDARD_PRIMARY_IRQ            14U
#define IDE_STANDARD_SECONDARY_ADDRESS      0x170U
#define IDE_STANDARD_SECONDARY_CTRL         0x376U
#define IDE_STANDARD_SECONDARY_IRQ          15U

#define IDE_CMD_PORT_LENGTH                 8U
#define IDE_CTRL_PORT_LENGTH_LEGACY         1U
#define IDE_CTRL_PORT_LENGTH_NATIVE         4U
#define IDE_BM_BAR_LENGTH                   16U
#define IDE_BM_CHANNEL_STRIDE               8U

/* Transfer mode bitmasks (ideuser.h) */
#define PIO_MODE0                           (1U << 0)
#define PIO_MODE1                           (1U << 1)
#define PIO_MODE2                           (1U << 2)
#define PIO_MODE3                           (1U << 3)
#define PIO_MODE4                           (1U << 4)

#define SWDMA_MODE0                         (1U << 5)
#define SWDMA_MODE1                         (1U << 6)
#define SWDMA_MODE2                         (1U << 7)

#define MWDMA_MODE0                         (1U << 8)
#define MWDMA_MODE1                         (1U << 9)
#define MWDMA_MODE2                         (1U << 10)

#define UDMA_MODE0                          (1U << 11)
#define UDMA_MODE1                          (1U << 12)
#define UDMA_MODE2                          (1U << 13)
#define UDMA_MODE3                          (1U << 14)
#define UDMA_MODE4                          (1U << 15)
#define UDMA_MODE5                          (1U << 16)

#define PIO_SUPPORT     (PIO_MODE0 | PIO_MODE1 | PIO_MODE2 | PIO_MODE3 | PIO_MODE4)
#define SWDMA_SUPPORT   (SWDMA_MODE0 | SWDMA_MODE1 | SWDMA_MODE2)
#define MWDMA_SUPPORT   (MWDMA_MODE0 | MWDMA_MODE1 | MWDMA_MODE2)
#define UDMA33_SUPPORT  (UDMA_MODE0 | UDMA_MODE1 | UDMA_MODE2)
#define UDMA66_SUPPORT  (UDMA_MODE3 | UDMA_MODE4)
#define UDMA100_SUPPORT (UDMA_MODE5)
#define UNINITIALIZED_TRANSFER_MODE 0x7FFFFFFFU
#define UDMA_SUPPORT    (UNINITIALIZED_TRANSFER_MODE & (~(PIO_SUPPORT | SWDMA_SUPPORT | MWDMA_SUPPORT)))
#define DMA_SUPPORT     (SWDMA_SUPPORT | MWDMA_SUPPORT | UDMA_SUPPORT)
#define ALL_MODE_SUPPORT (PIO_SUPPORT | DMA_SUPPORT)

#define MAX_XFER_MODE                       17U
#define INVALID_MODE_INDEX                  0xFFFFFFFFU

/* DMADETECTIONLEVEL (ideuser.h) */
#define DDL_PIO_ONLY                        0U
#define DDL_FIRMWARE_OK                     1U
#define DDL_ALWAYS                          2U

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */

/* Stored as flat pairs of uint32_t: [addr, hi_dword] per entry (8 bytes). */
static uint32_t g_prd_table[PCIIDEX_MAX_PRD_ENTRIES * 2U];
static uint32_t g_prd_count = 0U;

/* Default cycle timing table in nanoseconds (idep.h / ideuser.h SetDefaultTiming) */
static const uint32_t g_default_cycle_times[MAX_XFER_MODE] = {
    600U, /* PIO_MODE0_CYCLE_TIME */
    383U, /* PIO_MODE1_CYCLE_TIME */
    240U, /* PIO_MODE2_CYCLE_TIME */
    180U, /* PIO_MODE3_CYCLE_TIME */
    120U, /* PIO_MODE4_CYCLE_TIME */
    960U, /* SWDMA_MODE0_CYCLE_TIME */
    480U, /* SWDMA_MODE1_CYCLE_TIME */
    240U, /* SWDMA_MODE2_CYCLE_TIME */
    480U, /* MWDMA_MODE0_CYCLE_TIME */
    150U, /* MWDMA_MODE1_CYCLE_TIME */
    120U, /* MWDMA_MODE2_CYCLE_TIME */
    120U, /* UDMA_MODE0_CYCLE_TIME */
    80U,  /* UDMA_MODE1_CYCLE_TIME */
    60U,  /* UDMA_MODE2_CYCLE_TIME */
    45U,  /* UDMA_MODE3_CYCLE_TIME */
    30U,  /* UDMA_MODE4_CYCLE_TIME */
    20U   /* UDMA_MODE5_CYCLE_TIME */
};

/* ---- Internal helpers (no libc memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFU);
    dst[1] = (uint8_t)((v >> 8) & 0xFFU);
    dst[2] = (uint8_t)((v >> 16) & 0xFFU);
    dst[3] = (uint8_t)((v >> 24) & 0xFFU);
}

/* ---- Module version ---- */

WASM_EXPORT uint32_t pciidex_version(void) {
    return 0x00050101U; /* NT 5.1 SP1 */
}

/* ---- 1. Physical Region Descriptor (PRD) codec & scatter-gather builder ---- */

WASM_EXPORT uint32_t pciidex_prd_encode_lo(uint32_t phys_addr) {
    /* Hardware requires word (2-byte) aligned physical base address (bm.c). */
    return phys_addr & ~1U;
}

WASM_EXPORT uint32_t pciidex_prd_encode_hi(uint32_t byte_count, uint32_t eot) {
    uint32_t encoded;
    if (byte_count == PCIIDEX_PRD_MAX_CHUNK || byte_count == 0U) {
        encoded = 0U; /* 0 encodes 65536 bytes (bm.c) */
    } else {
        /* Keep even byte count per BmRebuildScatterGatherList (bytesToMap & 0xfffe). */
        encoded = byte_count & 0xFFFEU;
    }
    if (eot != 0U) {
        encoded |= PCIIDEX_PRD_EOT_BIT;
    }
    return encoded;
}

WASM_EXPORT uint32_t pciidex_prd_encode(uint32_t phys_addr, uint32_t byte_count,
                                        uint32_t eot, uint8_t *out_8bytes) {
    uint32_t hi;
    if (!out_8bytes) {
        return 1U;
    }
    if ((phys_addr & 1U) != 0U) {
        return 1U;
    }
    if (byte_count == 0U || byte_count > PCIIDEX_PRD_MAX_CHUNK || (byte_count & 1U) != 0U) {
        return 1U;
    }
    /* Reject regions crossing a 64 KiB boundary. */
    if ((phys_addr & 0xFFFFU) + byte_count > PCIIDEX_PRD_MAX_CHUNK) {
        return 1U;
    }
    hi = pciidex_prd_encode_hi(byte_count, eot);
    write_u32_le(out_8bytes, phys_addr);
    write_u32_le(out_8bytes + 4U, hi);
    return 0U;
}

WASM_EXPORT uint32_t pciidex_prd_decode_addr(uint32_t lo) {
    return lo & ~1U;
}

WASM_EXPORT uint32_t pciidex_prd_decode_count(uint32_t hi) {
    uint32_t raw = hi & PCIIDEX_PRD_BYTE_COUNT_MASK;
    return (raw == 0U) ? PCIIDEX_PRD_MAX_CHUNK : raw;
}

WASM_EXPORT uint32_t pciidex_prd_decode_eot(uint32_t hi) {
    return (hi & PCIIDEX_PRD_EOT_BIT) ? 1U : 0U;
}

WASM_EXPORT uint32_t pciidex_prd_validate(uint32_t phys_addr, uint32_t hi) {
    uint32_t count;
    if ((phys_addr & 1U) != 0U) {
        return 0U;
    }
    if ((hi & PCIIDEX_PRD_RESERVED_MASK) != 0U) {
        return 0U;
    }
    count = pciidex_prd_decode_count(hi);
    if ((count & 1U) != 0U) {
        return 0U;
    }
    if ((phys_addr & 0xFFFFU) + count > PCIIDEX_PRD_MAX_CHUNK) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT void pciidex_prd_table_reset(void) {
    zero_bytes((uint8_t *)g_prd_table, PCIIDEX_MAX_PRD_ENTRIES * PCIIDEX_PRD_SIZE_BYTES);
    g_prd_count = 0U;
}

/*
 * Mirrors BmRebuildScatterGatherList (bm.c): splits an arbitrary even-aligned
 * physical region across 64 KiB (0x10000) boundaries and emits 8-byte PRDs.
 * Returns number of PRD entries added, or 0 on error (odd address, zero length,
 * or table full).
 */
WASM_EXPORT uint32_t pciidex_prd_table_add(uint32_t phys_addr, uint32_t length) {
    uint32_t remaining = length & 0xFFFFFFFEU;
    uint32_t added = 0U;

    if ((phys_addr & 1U) != 0U || remaining == 0U) {
        return 0U;
    }

    while (remaining != 0U) {
        uint32_t bytes_left_in_64k;
        uint32_t chunk;
        uint32_t idx;

        if (g_prd_count >= PCIIDEX_MAX_PRD_ENTRIES) {
            return 0U;
        }

        bytes_left_in_64k = PCIIDEX_PRD_MAX_CHUNK - (phys_addr & 0xFFFFU);
        if (bytes_left_in_64k < remaining) {
            chunk = bytes_left_in_64k;
        } else if (remaining <= PCIIDEX_PRD_MAX_CHUNK) {
            chunk = remaining & 0xFFFEU;
            if (chunk == 0U) {
                /* remaining == 0x10000 */
                chunk = PCIIDEX_PRD_MAX_CHUNK;
            }
        } else {
            chunk = PCIIDEX_PRD_MAX_CHUNK;
        }

        idx = g_prd_count * 2U;
        g_prd_table[idx] = phys_addr;
        g_prd_table[idx + 1U] = (chunk == PCIIDEX_PRD_MAX_CHUNK) ? 0U : (chunk & 0xFFFEU);

        phys_addr += chunk;
        remaining -= chunk;
        g_prd_count++;
        added++;
    }

    return added;
}

WASM_EXPORT uint32_t pciidex_prd_table_finalize(void) {
    uint32_t i;
    if (g_prd_count == 0U) {
        return 0U;
    }
    for (i = 0U; i < g_prd_count; i++) {
        g_prd_table[i * 2U + 1U] &= ~PCIIDEX_PRD_EOT_BIT;
    }
    g_prd_table[(g_prd_count - 1U) * 2U + 1U] |= PCIIDEX_PRD_EOT_BIT;
    return g_prd_count;
}

WASM_EXPORT uint32_t pciidex_prd_build_single(uint32_t phys_addr, uint32_t length) {
    pciidex_prd_table_reset();
    if (pciidex_prd_table_add(phys_addr, length) == 0U) {
        return 0U;
    }
    return pciidex_prd_table_finalize();
}

WASM_EXPORT uint32_t pciidex_prd_table_count(void) {
    return g_prd_count;
}

WASM_EXPORT uint32_t pciidex_prd_table_get_addr(uint32_t index) {
    if (index >= g_prd_count) {
        return 0U;
    }
    return g_prd_table[index * 2U];
}

WASM_EXPORT uint32_t pciidex_prd_table_get_hi(uint32_t index) {
    if (index >= g_prd_count) {
        return 0U;
    }
    return g_prd_table[index * 2U + 1U];
}

WASM_EXPORT uint32_t pciidex_prd_table_get_count(uint32_t index) {
    if (index >= g_prd_count) {
        return 0U;
    }
    return pciidex_prd_decode_count(g_prd_table[index * 2U + 1U]);
}

WASM_EXPORT uint32_t pciidex_prd_table_get_eot(uint32_t index) {
    if (index >= g_prd_count) {
        return 0U;
    }
    return pciidex_prd_decode_eot(g_prd_table[index * 2U + 1U]);
}

WASM_EXPORT uint32_t pciidex_prd_table_total_bytes(void) {
    uint32_t i;
    uint32_t total = 0U;
    for (i = 0U; i < g_prd_count; i++) {
        total += pciidex_prd_decode_count(g_prd_table[i * 2U + 1U]);
    }
    return total;
}

WASM_EXPORT uint8_t *pciidex_prd_table_ptr(void) {
    return (uint8_t *)g_prd_table;
}

/* ---- 2. Bus Master IDE Command (0x00) & Status (0x02) registers ---- */

WASM_EXPORT uint32_t pciidex_bm_cmd_encode(uint32_t start, uint32_t is_read) {
    uint32_t cmd = 0U;
    if (is_read != 0U) {
        cmd |= BM_CMD_READ;
    }
    if (start != 0U) {
        cmd |= BM_CMD_START;
    }
    return cmd;
}

WASM_EXPORT uint32_t pciidex_bm_cmd_is_start(uint8_t cmd) {
    return (cmd & BM_CMD_START) ? 1U : 0U;
}

WASM_EXPORT uint32_t pciidex_bm_cmd_is_read(uint8_t cmd) {
    return (cmd & BM_CMD_READ) ? 1U : 0U;
}

WASM_EXPORT uint32_t pciidex_bm_status_encode(uint32_t active, uint32_t error,
                                              uint32_t interrupt, uint32_t dma0_cap,
                                              uint32_t dma1_cap, uint32_t simplex) {
    uint32_t st = 0U;
    if (active != 0U)    { st |= BUSMASTER_ACTIVE; }
    if (error != 0U)     { st |= BUSMASTER_ERROR; }
    if (interrupt != 0U) { st |= BUSMASTER_INTERRUPT; }
    if (dma0_cap != 0U)  { st |= BUSMASTER_DEVICE0_DMA_OK; }
    if (dma1_cap != 0U)  { st |= BUSMASTER_DEVICE1_DMA_OK; }
    if (simplex != 0U)   { st |= BUSMASTER_DMA_SIMPLEX_BIT; }
    return st;
}

/* Mirrors BmStatus() in bm.c: 0xFF means decodes disabled / powered down -> 0. */
WASM_EXPORT uint32_t pciidex_bm_status_decode_bmstatus(uint8_t raw_status) {
    uint32_t bm_status = BMSTATUS_NO_ERROR;
    if (raw_status == 0xFFU) {
        return BMSTATUS_NO_ERROR;
    }
    if (raw_status & BUSMASTER_ACTIVE) {
        bm_status |= BMSTATUS_NOT_REACH_END_OF_TRANSFER;
    }
    if (raw_status & BUSMASTER_ERROR) {
        bm_status |= BMSTATUS_ERROR_TRANSFER;
    }
    if (raw_status & BUSMASTER_INTERRUPT) {
        bm_status |= BMSTATUS_INTERRUPT;
    }
    return bm_status;
}

/* Mirrors BusMasterInitialize() in bm.c: must-be-zero bits 3..4 check. */
WASM_EXPORT uint32_t pciidex_bm_status_is_valid(uint8_t raw_status) {
    if (raw_status == 0xFFU) {
        return 0U;
    }
    if ((raw_status & BUSMASTER_ZERO_BITS) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t pciidex_bm_status_is_success(uint32_t bm_status) {
    /* Mirrors BMSTATUS_SUCCESS(x) in idep.h */
    return ((bm_status & ~BMSTATUS_INTERRUPT) == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t pciidex_bm_status_w1c_mask(uint32_t clear_int, uint32_t clear_err) {
    uint32_t mask = 0U;
    if (clear_int != 0U) { mask |= BUSMASTER_INTERRUPT; }
    if (clear_err != 0U) { mask |= BUSMASTER_ERROR; }
    return mask;
}

WASM_EXPORT uint32_t pciidex_bm_channel_offset(uint32_t channel) {
    if (channel == 0U) {
        return 0U;
    }
    if (channel == 1U) {
        return IDE_BM_CHANNEL_STRIDE;
    }
    return 0xFFFFFFFFU;
}

/* ---- 3. PCI IDE ProgIF (class 0x01 / subclass 0x01) decoder ---- */

WASM_EXPORT uint32_t pciidex_progif_decode(uint8_t prog_if) {
    uint32_t out = (uint32_t)(prog_if & (PCIIDE_PROGIF_CHAN0_NATIVE |
                                         PCIIDE_PROGIF_CHAN0_PROGRAMMABLE |
                                         PCIIDE_PROGIF_CHAN1_NATIVE |
                                         PCIIDE_PROGIF_CHAN1_PROGRAMMABLE |
                                         PCIIDE_PROGIF_MASTER_IDE));
    /* IsNativeMode(d) in ctlrfdo.h requires both channels native. */
    if ((out & PCIIDE_PROGIF_CHAN0_NATIVE) && (out & PCIIDE_PROGIF_CHAN1_NATIVE)) {
        out |= PCIIDE_PROGIF_BOTH_NATIVE;
    }
    return out;
}

WASM_EXPORT uint32_t pciidex_progif_is_native(uint8_t prog_if, uint32_t channel) {
    if (channel == 0U) {
        return (prog_if & PCIIDE_PROGIF_CHAN0_NATIVE) ? 1U : 0U;
    }
    if (channel == 1U) {
        return (prog_if & PCIIDE_PROGIF_CHAN1_NATIVE) ? 1U : 0U;
    }
    return 0U;
}

WASM_EXPORT uint32_t pciidex_progif_is_programmable(uint8_t prog_if, uint32_t channel) {
    if (channel == 0U) {
        return (prog_if & PCIIDE_PROGIF_CHAN0_PROGRAMMABLE) ? 1U : 0U;
    }
    if (channel == 1U) {
        return (prog_if & PCIIDE_PROGIF_CHAN1_PROGRAMMABLE) ? 1U : 0U;
    }
    return 0U;
}

WASM_EXPORT uint32_t pciidex_progif_is_bm_capable(uint8_t prog_if) {
    return (prog_if & PCIIDE_PROGIF_MASTER_IDE) ? 1U : 0U;
}

WASM_EXPORT uint32_t pciidex_is_ide_controller(uint8_t base_class, uint8_t sub_class) {
    if (base_class != PCI_CLASS_MASS_STORAGE_CTLR) {
        return 0U;
    }
    if (sub_class == PCI_SUBCLASS_MSC_IDE_CTLR || sub_class == PCI_SUBCLASS_MSC_RAID_CTLR) {
        return 1U;
    }
    return 0U;
}

/*
 * Mirrors ControllerOpMode() in ctlrfdo.c:
 *   - RAID subclass (0x04) forces both channels native (Promise RAID quirk).
 *   - IDE subclass (0x01) enables native only if BOTH channels are native.
 * Returns 1 (native), 0 (legacy compatibility), or 0xFFFFFFFF (not IDE/RAID).
 */
WASM_EXPORT uint32_t pciidex_controller_op_mode(uint8_t base_class, uint8_t sub_class,
                                                uint8_t prog_if) {
    if (!pciidex_is_ide_controller(base_class, sub_class)) {
        return 0xFFFFFFFFU;
    }
    if (sub_class == PCI_SUBCLASS_MSC_RAID_CTLR) {
        return 1U;
    }
    if ((prog_if & PCIIDE_PROGIF_CHAN0_NATIVE) && (prog_if & PCIIDE_PROGIF_CHAN1_NATIVE)) {
        return 1U;
    }
    return 0U;
}

/* ---- 4. Legacy vs Native IDE channel base I/O port & IRQ lookup ---- */

WASM_EXPORT uint32_t pciidex_channel_cmd_base(uint32_t channel, uint32_t is_native,
                                              uint32_t bar_base) {
    if (is_native != 0U) {
        return bar_base & ~3U;
    }
    if (channel == 0U) {
        return IDE_STANDARD_PRIMARY_ADDRESS;
    }
    if (channel == 1U) {
        return IDE_STANDARD_SECONDARY_ADDRESS;
    }
    return 0U;
}

WASM_EXPORT uint32_t pciidex_channel_ctrl_base(uint32_t channel, uint32_t is_native,
                                               uint32_t bar_base) {
    if (is_native != 0U) {
        return bar_base & ~3U;
    }
    if (channel == 0U) {
        return IDE_STANDARD_PRIMARY_CTRL;
    }
    if (channel == 1U) {
        return IDE_STANDARD_SECONDARY_CTRL;
    }
    return 0U;
}

WASM_EXPORT uint32_t pciidex_channel_irq(uint32_t channel, uint32_t is_native,
                                         uint32_t pci_irq) {
    if (is_native != 0U) {
        return pci_irq;
    }
    if (channel == 0U) {
        return IDE_STANDARD_PRIMARY_IRQ;
    }
    if (channel == 1U) {
        return IDE_STANDARD_SECONDARY_IRQ;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t pciidex_channel_cmd_len(void) {
    return IDE_CMD_PORT_LENGTH;
}

WASM_EXPORT uint32_t pciidex_channel_ctrl_len(uint32_t is_native) {
    return (is_native != 0U) ? IDE_CTRL_PORT_LENGTH_NATIVE : IDE_CTRL_PORT_LENGTH_LEGACY;
}

WASM_EXPORT uint32_t pciidex_bm_bar_len(void) {
    return IDE_BM_BAR_LENGTH;
}

/* ---- 5. PIO / SWDMA / MWDMA / UDMA transfer mode timing & negotiation ---- */

WASM_EXPORT uint32_t pciidex_mode_get_highest(uint32_t mode_mask) {
    uint32_t temp = mode_mask & ALL_MODE_SUPPORT;
    uint32_t i = 0U;
    if (temp == 0U) {
        return INVALID_MODE_INDEX;
    }
    while (temp != 0U) {
        temp >>= 1;
        i++;
    }
    return i - 1U;
}

WASM_EXPORT uint32_t pciidex_mode_get_highest_pio(uint32_t mode_mask) {
    uint32_t temp = mode_mask & PIO_SUPPORT;
    uint32_t i = 0U;
    if (temp == 0U) {
        return INVALID_MODE_INDEX;
    }
    temp >>= 1;
    while (temp != 0U) {
        temp >>= 1;
        i++;
    }
    return i;
}

WASM_EXPORT uint32_t pciidex_mode_get_highest_dma(uint32_t mode_mask) {
    uint32_t temp = (mode_mask & DMA_SUPPORT) >> 5;
    uint32_t i = 5U;
    if (temp == 0U) {
        return INVALID_MODE_INDEX;
    }
    while (temp != 0U) {
        temp >>= 1;
        i++;
    }
    return i - 1U;
}

WASM_EXPORT uint32_t pciidex_mode_gen_mask(uint32_t max_mode_index) {
    if (max_mode_index >= MAX_XFER_MODE) {
        return ALL_MODE_SUPPORT;
    }
    return (0xFFFFFFFFU >> (31U - max_mode_index)) & ALL_MODE_SUPPORT;
}

WASM_EXPORT uint32_t pciidex_mode_cycle_time_ns(uint32_t mode_index) {
    if (mode_index >= MAX_XFER_MODE) {
        return 0xFFFFFFFFU; /* UNINITIALIZED_CYCLE_TIME */
    }
    return g_default_cycle_times[mode_index];
}

/*
 * Mirrors PciIdeChannelTransferModeSelect() in chanpdo.c (fallback path
 * without vendor miniport override): intersects host_mask and device_mask,
 * applies DMADETECTIONLEVEL, BUSMASTER_DEVICE{0,1}_DMA_OK, EnableUDMA66,
 * and DefaultPIO.
 */
WASM_EXPORT uint32_t pciidex_negotiate_mode_mask(uint32_t host_mask, uint32_t device_mask,
                                                 uint32_t dma_detection_level,
                                                 uint8_t bm_status,
                                                 uint32_t device_num,
                                                 uint32_t enable_udma66,
                                                 uint32_t default_pio) {
    uint32_t selected;
    uint32_t dma_ok_bit;
    uint32_t effective_bm_status;

    selected = device_mask & ALL_MODE_SUPPORT;

    if (dma_detection_level == DDL_PIO_ONLY || default_pio != 0U) {
        selected &= PIO_SUPPORT;
        return selected & host_mask;
    }

    if (dma_detection_level == DDL_ALWAYS) {
        effective_bm_status = BUSMASTER_DEVICE0_DMA_OK | BUSMASTER_DEVICE1_DMA_OK;
    } else if (dma_detection_level == DDL_FIRMWARE_OK) {
        effective_bm_status = (uint32_t)bm_status;
    } else {
        effective_bm_status = 0U;
    }

    dma_ok_bit = (device_num == 0U) ? BUSMASTER_DEVICE0_DMA_OK : BUSMASTER_DEVICE1_DMA_OK;
    if ((effective_bm_status & dma_ok_bit) == 0U) {
        selected &= PIO_SUPPORT;
    }

    if (enable_udma66 == 0U) {
        selected &= ~(UDMA66_SUPPORT | UDMA100_SUPPORT);
    }

    return selected & host_mask;
}

WASM_EXPORT uint32_t pciidex_select_best_mode_index(uint32_t host_mask, uint32_t device_mask,
                                                    uint32_t allow_dma, uint32_t enable_udma66) {
    uint32_t common = pciidex_negotiate_mode_mask(
        host_mask,
        device_mask,
        allow_dma ? DDL_ALWAYS : DDL_PIO_ONLY,
        allow_dma ? (uint8_t)(BUSMASTER_DEVICE0_DMA_OK | BUSMASTER_DEVICE1_DMA_OK) : 0U,
        0U,
        enable_udma66,
        0U
    );
    return pciidex_mode_get_highest(common);
}

WASM_EXPORT uint32_t pciidex_select_best_mode_bit(uint32_t host_mask, uint32_t device_mask,
                                                  uint32_t allow_dma, uint32_t enable_udma66) {
    uint32_t idx = pciidex_select_best_mode_index(host_mask, device_mask, allow_dma, enable_udma66);
    if (idx == INVALID_MODE_INDEX) {
        return 0U;
    }
    return 1U << idx;
}
