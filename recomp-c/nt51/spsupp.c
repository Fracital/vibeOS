/*
 * nt51-spsupp.c - Freestanding C->WASM port of core Windows XP SP1 SoftPC
 * I/O Port Dispatch & Support helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/mvdm/softpc.new/base/support/ios.c
 *   base/mvdm/softpc.new/base/inc/ios.h
 *   base/mvdm/softpc.new/base/support/terminat.c
 *   base/mvdm/softpc.new/base/support/get_env.c
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/*
 * Constants from base/mvdm/softpc.new/base/inc/ios.h (NTVDM build).
 */
#define PC_IO_MEM_SIZE            0x10000u
#define PC_IO_MEM_MASK            (PC_IO_MEM_SIZE - 1u)

#define IO_READ                   1u
#define IO_WRITE                  2u
#define IO_READ_WRITE             (IO_READ | IO_WRITE)

#define IO_EMPTY_PORT_BYTE_VALUE  0xFFu
#define IO_EMPTY_PORT_WORD_VALUE  0xFFFFu

/* Adaptor IDs from base/mvdm/softpc.new/base/inc/ios.h */
#define EMPTY_ADAPTOR             0u
#define DMA_ADAPTOR               1u
#define ICA0_ADAPTOR              2u
#define TIMER_ADAPTOR             3u
#define PPI_ADAPTOR               4u
#define NMI_ADAPTOR               5u
#define COM2_ADAPTOR              6u
#define HDA_ADAPTOR               7u
#define MDA_ADAPTOR               8u
#define CGA_ADAPTOR               9u
#define FLA_ADAPTOR               10u
#define COM1_ADAPTOR              11u
#define DMA_PAGE_ADAPTOR          12u
#define MOUSE_ADAPTOR             13u
#define EGA_SEQ_ADAP_INDEX        15u
#define EGA_SEQ_ADAP_DATA         16u
#define EGA_GC_ADAP_INDEX         17u
#define EGA_GC_ADAP_DATA          18u
#define EGA_CRTC_ADAPTOR          19u
#define EGA_AC_ADAPTOR            20u
#define EGA_MISC_ADAPTOR          21u
#define EGA_FEAT_ADAPTOR          22u
#define EGA_IPSTAT0_ADAPTOR       23u
#define EGA_IPSTAT1_ADAPTOR       24u
#define ICA1_ADAPTOR              25u
#define AT_KEYB_ADAPTOR           26u
#define CMOS_ADAPTOR              27u
#define HERC_ADAPTOR              28u
#define COM3_ADAPTOR              29u
#define COM4_ADAPTOR              30u
#define LPT1_ADAPTER              31u
#define LPT2_ADAPTER              32u
#define LPT3_ADAPTER              33u
#define VGA_DAC_INDEX_PORT        34u
#define VGA_DAC_DATA_PORT         35u
#define SNDBLST_ADAPTER           36u
#define SPARE_ADAPTER1            37u
#define SPARE_ADAPTER2            38u
#define SPARE_ADAPTER3            39u
#define SPARE_ADAPTER4            40u
#define SPARE_ADAPTER5            41u
#define SPARE_ADAPTER6            42u
#define SPARE_ADAPTER7            43u
#define IO_MAX_NUMBER_ADAPTORS    44u

/*
 * Standard PC I/O port address ranges from ios.h.
 */
#define DMA_PORT_START            0x0000u
#define DMA_PORT_END              0x000Fu
#define DMA_PAGE_PORT_START       0x0080u
#define DMA_PAGE_PORT_END         0x008Fu
#define DMA1_PORT_START           0x00C0u
#define DMA1_PORT_END             0x00DFu

#define ICA0_PORT_0               0x0020u
#define ICA0_PORT_1               0x0021u
#define ICA1_PORT_0               0x00A0u
#define ICA1_PORT_1               0x00A1u

#define TIMER0_REG                0x0040u
#define TIMER_MODE_REG            0x0043u

#define KEYBA_IO_BUFFERS          0x0060u
#define KEYBA_STATUS_CMD          0x0064u

#define CMOS_PORT_BASE            0x0070u
#define CMOS_PORT_END_STD         0x0071u

#define IDE_PRI_START             0x01F0u
#define IDE_PRI_END               0x01F7u
#define IDE_SEC_START             0x0170u
#define IDE_SEC_END               0x0177u

#define LPT3_PORT_START           0x0278u
#define LPT3_PORT_END_STD         0x027Fu
#define COM4_PORT_START           0x02E8u
#define COM4_PORT_END             0x02EFu
#define COM2_PORT_START           0x02F8u
#define COM2_PORT_END             0x02FFu
#define LPT2_PORT_START           0x0378u
#define LPT2_PORT_END_STD         0x037Fu
#define VGA_PORT_START            0x03B0u
#define LPT1_PORT_START           0x03BCu
#define LPT1_PORT_END_STD         0x03BFu
#define VGA_PORT_END              0x03DFu
#define COM3_PORT_START           0x03E8u
#define COM3_PORT_END             0x03EFu
#define FDC_PORT_START            0x03F0u
#define FDC_PORT_END              0x03F7u
#define COM1_PORT_START           0x03F8u
#define COM1_PORT_END             0x03FFu

#define PCI_CONFIG_ADDRESS        0x0CF8u
#define PCI_CONFIG_END            0x0CFFu

/* Standard PC port class IDs returned by spsupp_classify_port */
#define SP_CLASS_UNKNOWN          0u
#define SP_CLASS_DMA              1u
#define SP_CLASS_PIC              2u
#define SP_CLASS_PIT              3u
#define SP_CLASS_PPI_KBD          4u
#define SP_CLASS_CMOS             5u
#define SP_CLASS_IDE              6u
#define SP_CLASS_COM              7u
#define SP_CLASS_LPT              8u
#define SP_CLASS_VGA              9u
#define SP_CLASS_FDC              10u
#define SP_CLASS_PCI              11u

/* Adaptor capability flags */
#define SP_CAP_INB                1u
#define SP_CAP_OUTB               2u
#define SP_CAP_INW                4u
#define SP_CAP_OUTW               8u
#define SP_CAP_IND                16u
#define SP_CAP_OUTD               32u

/* Status codes for range registration */
#define SP_OK                     0u
#define SP_ERR_CONFLICT           1u
#define SP_ERR_INVALID_RANGE      2u
#define SP_ERR_INVALID_ADAPTOR    3u
#define SP_ERR_INVALID_MODE       4u
#define SP_ERR_TABLE_FULL         5u

#define SP_MAX_RANGES             128u
#define SP_BITMAP_WORDS           (PC_IO_MEM_SIZE / 32u)

#define SP_NO_CONFLICT            0xFFFFFFFFu

/*
 * Static state buffers (kept static due to the 64 KiB wasm32 stack limit).
 * Mirrors Ios_in_adapter_table and Ios_out_adapter_table in ios.c.
 */
static uint8_t ios_in_adapter_table[PC_IO_MEM_SIZE];
static uint8_t ios_out_adapter_table[PC_IO_MEM_SIZE];

/*
 * Empty-port bitmaps mirroring ios_empty_in / ios_empty_out in ios.c.
 */
static uint32_t ios_empty_in_bitmap[SP_BITMAP_WORDS];
static uint32_t ios_empty_out_bitmap[SP_BITMAP_WORDS];

/*
 * Per-port and per-adaptor telemetry counters.
 */
static uint32_t port_hit_counts[PC_IO_MEM_SIZE];
static uint32_t adaptor_hit_counts[IO_MAX_NUMBER_ADAPTORS];
static uint32_t adaptor_caps[IO_MAX_NUMBER_ADAPTORS];
static uint32_t adaptor_port_latch[IO_MAX_NUMBER_ADAPTORS];

/* Range registry for conflict auditing and bulk teardown */
struct sp_io_range {
    uint16_t start;
    uint16_t end;
    uint8_t adaptor;
    uint8_t mode;
    uint8_t active;
    uint8_t pad;
};

static struct sp_io_range io_ranges[SP_MAX_RANGES];
static uint32_t io_range_count = 0u;

/* Aggregate telemetry */
static uint32_t tel_mapped_reads = 0u;
static uint32_t tel_mapped_writes = 0u;
static uint32_t tel_unmapped_reads = 0u;
static uint32_t tel_unmapped_writes = 0u;
static uint32_t tel_last_unmapped_port = 0u;
static uint32_t tel_last_mapped_port = 0u;
static uint32_t tel_last_out_val = 0u;

/*
 * Termination guard matching already_called_terminate in
 * base/mvdm/softpc.new/base/support/terminat.c.
 */
static uint32_t already_called_terminate = 0u;
static uint32_t ios_initialized = 0u;

/* Freestanding zero helpers to avoid emitting memset/memcpy imports. */
static void zero_u8(uint8_t *buf, uint32_t count)
{
    uint32_t i;
    for (i = 0u; i < count; i++) {
        buf[i] = 0u;
    }
}

static void zero_u32(uint32_t *buf, uint32_t count)
{
    uint32_t i;
    for (i = 0u; i < count; i++) {
        buf[i] = 0u;
    }
}

static void set_bitmap_bit(uint32_t *vec, uint32_t bit)
{
    uint32_t b = bit & PC_IO_MEM_MASK;
    vec[b >> 5] |= (1u << (b & 31u));
}

static uint32_t get_bitmap_bit(const uint32_t *vec, uint32_t bit)
{
    uint32_t b = bit & PC_IO_MEM_MASK;
    return (vec[b >> 5] >> (b & 31u)) & 1u;
}

static void clear_ranges(void)
{
    uint32_t i;
    for (i = 0u; i < SP_MAX_RANGES; i++) {
        io_ranges[i].start = 0u;
        io_ranges[i].end = 0u;
        io_ranges[i].adaptor = 0u;
        io_ranges[i].mode = 0u;
        io_ranges[i].active = 0u;
        io_ranges[i].pad = 0u;
    }
    io_range_count = 0u;
}

/*
 * Reset telemetry counters and empty-access bitmaps.
 */
WASM_EXPORT void spsupp_reset_telemetry(void)
{
    zero_u32(ios_empty_in_bitmap, SP_BITMAP_WORDS);
    zero_u32(ios_empty_out_bitmap, SP_BITMAP_WORDS);
    zero_u32(port_hit_counts, PC_IO_MEM_SIZE);
    zero_u32(adaptor_hit_counts, IO_MAX_NUMBER_ADAPTORS);
    tel_mapped_reads = 0u;
    tel_mapped_writes = 0u;
    tel_unmapped_reads = 0u;
    tel_unmapped_writes = 0u;
    tel_last_unmapped_port = 0u;
    tel_last_mapped_port = 0u;
    tel_last_out_val = 0u;
}

/*
 * io_init() equivalent from base/mvdm/softpc.new/base/support/ios.c.
 * Resets all 64 KiB in/out adapter entries to EMPTY_ADAPTOR.
 */
WASM_EXPORT void spsupp_init(void)
{
    zero_u8(ios_in_adapter_table, PC_IO_MEM_SIZE);
    zero_u8(ios_out_adapter_table, PC_IO_MEM_SIZE);
    zero_u32(adaptor_caps, IO_MAX_NUMBER_ADAPTORS);
    zero_u32(adaptor_port_latch, IO_MAX_NUMBER_ADAPTORS);
    clear_ranges();
    spsupp_reset_telemetry();
    already_called_terminate = 0u;
    ios_initialized = 1u;
}

WASM_EXPORT void spsupp_reset(void)
{
    spsupp_init();
}

/*
 * terminate() idempotent guard from base/mvdm/softpc.new/base/support/terminat.c.
 * Returns 1 on the first call, 0 if already terminated.
 */
WASM_EXPORT uint32_t spsupp_terminate(void)
{
    if (already_called_terminate != 0u) {
        return 0u;
    }
    already_called_terminate = 1u;
    ios_initialized = 0u;
    return 1u;
}

WASM_EXPORT uint32_t spsupp_is_terminated(void)
{
    return already_called_terminate;
}

WASM_EXPORT uint32_t spsupp_is_initialized(void)
{
    return ios_initialized;
}

/* Metadata getters for constants from ios.h */
WASM_EXPORT uint32_t spsupp_get_max_adaptors(void)
{
    return IO_MAX_NUMBER_ADAPTORS;
}

WASM_EXPORT uint32_t spsupp_get_io_mem_size(void)
{
    return PC_IO_MEM_SIZE;
}

WASM_EXPORT uint32_t spsupp_get_empty_byte(void)
{
    return IO_EMPTY_PORT_BYTE_VALUE;
}

WASM_EXPORT uint32_t spsupp_get_empty_word(void)
{
    return IO_EMPTY_PORT_WORD_VALUE;
}

/*
 * Adaptor capability metadata.
 */
WASM_EXPORT uint32_t spsupp_register_adaptor(uint32_t adaptor, uint32_t caps)
{
    if (adaptor == EMPTY_ADAPTOR || adaptor >= IO_MAX_NUMBER_ADAPTORS) {
        return 0u;
    }
    adaptor_caps[adaptor] = caps;
    return 1u;
}

WASM_EXPORT uint32_t spsupp_get_adaptor_caps(uint32_t adaptor)
{
    if (adaptor >= IO_MAX_NUMBER_ADAPTORS) {
        return 0u;
    }
    return adaptor_caps[adaptor];
}

/*
 * Check if registering [start, end] for adaptor/mode conflicts with any
 * existing non-empty adaptor. Returns the first conflicting port (0..0xFFFF),
 * or SP_NO_CONFLICT (0xFFFFFFFF) if the range is clear.
 */
WASM_EXPORT uint32_t spsupp_check_conflict(uint32_t start, uint32_t end,
                               uint32_t adaptor, uint32_t mode)
{
    uint32_t p;
    uint32_t m = mode & IO_READ_WRITE;
    if (start > end || end >= PC_IO_MEM_SIZE) {
        return start & PC_IO_MEM_MASK;
    }
    if (adaptor >= IO_MAX_NUMBER_ADAPTORS || m == 0u) {
        return start & PC_IO_MEM_MASK;
    }
    for (p = start; p <= end; p++) {
        if ((m & IO_READ) != 0u) {
            uint8_t cur = ios_in_adapter_table[p];
            if (cur != EMPTY_ADAPTOR && cur != (uint8_t)adaptor) {
                return p;
            }
        }
        if ((m & IO_WRITE) != 0u) {
            uint8_t cur = ios_out_adapter_table[p];
            if (cur != EMPTY_ADAPTOR && cur != (uint8_t)adaptor) {
                return p;
            }
        }
    }
    return SP_NO_CONFLICT;
}

static uint32_t alloc_range_slot(void)
{
    uint32_t i;
    for (i = 0u; i < SP_MAX_RANGES; i++) {
        if (io_ranges[i].active == 0u) {
            return i;
        }
    }
    return SP_MAX_RANGES;
}

/*
 * Atomic port-range registration with conflict/overlap detection.
 * Returns SP_OK (0) on success, or SP_ERR_* on failure.
 */
WASM_EXPORT uint32_t spsupp_connect_range(uint32_t start, uint32_t end,
                              uint32_t adaptor, uint32_t mode)
{
    uint32_t p;
    uint32_t slot;
    uint32_t m = mode & IO_READ_WRITE;

    if (start > end || end >= PC_IO_MEM_SIZE) {
        return SP_ERR_INVALID_RANGE;
    }
    if (adaptor == EMPTY_ADAPTOR || adaptor >= IO_MAX_NUMBER_ADAPTORS) {
        return SP_ERR_INVALID_ADAPTOR;
    }
    if (m == 0u) {
        return SP_ERR_INVALID_MODE;
    }
    if (spsupp_check_conflict(start, end, adaptor, m) != SP_NO_CONFLICT) {
        return SP_ERR_CONFLICT;
    }
    slot = alloc_range_slot();
    if (slot >= SP_MAX_RANGES) {
        return SP_ERR_TABLE_FULL;
    }

    for (p = start; p <= end; p++) {
        if ((m & IO_READ) != 0u) {
            ios_in_adapter_table[p] = (uint8_t)adaptor;
        }
        if ((m & IO_WRITE) != 0u) {
            ios_out_adapter_table[p] = (uint8_t)adaptor;
        }
    }

    io_ranges[slot].start = (uint16_t)start;
    io_ranges[slot].end = (uint16_t)end;
    io_ranges[slot].adaptor = (uint8_t)adaptor;
    io_ranges[slot].mode = (uint8_t)m;
    io_ranges[slot].active = 1u;
    io_ranges[slot].pad = 0u;
    io_range_count++;
    return SP_OK;
}

WASM_EXPORT uint32_t spsupp_connect_inb_range(uint32_t start, uint32_t end, uint32_t adaptor)
{
    uint32_t rc = spsupp_connect_range(start, end, adaptor, IO_READ);
    if (rc == SP_OK) {
        adaptor_caps[adaptor] |= SP_CAP_INB;
    }
    return rc;
}

WASM_EXPORT uint32_t spsupp_connect_outb_range(uint32_t start, uint32_t end, uint32_t adaptor)
{
    uint32_t rc = spsupp_connect_range(start, end, adaptor, IO_WRITE);
    if (rc == SP_OK) {
        adaptor_caps[adaptor] |= SP_CAP_OUTB;
    }
    return rc;
}

WASM_EXPORT uint32_t spsupp_connect_inw_range(uint32_t start, uint32_t end, uint32_t adaptor)
{
    uint32_t rc = spsupp_connect_range(start, end, adaptor, IO_READ);
    if (rc == SP_OK) {
        adaptor_caps[adaptor] |= SP_CAP_INW;
    }
    return rc;
}

WASM_EXPORT uint32_t spsupp_connect_outw_range(uint32_t start, uint32_t end, uint32_t adaptor)
{
    uint32_t rc = spsupp_connect_range(start, end, adaptor, IO_WRITE);
    if (rc == SP_OK) {
        adaptor_caps[adaptor] |= SP_CAP_OUTW;
    }
    return rc;
}

/*
 * Single-port io_connect_port() equivalent from ios.c (NTVDM build).
 * Returns 1 on success, 0 on invalid adaptor or mode.
 */
WASM_EXPORT uint32_t spsupp_connect_port(uint32_t port, uint32_t adaptor, uint32_t mode)
{
    uint32_t p = port & PC_IO_MEM_MASK;
    uint32_t m = mode & IO_READ_WRITE;
    if (adaptor >= IO_MAX_NUMBER_ADAPTORS || m == 0u) {
        return 0u;
    }
    if ((m & IO_READ) != 0u) {
        ios_in_adapter_table[p] = (uint8_t)adaptor;
    }
    if ((m & IO_WRITE) != 0u) {
        ios_out_adapter_table[p] = (uint8_t)adaptor;
    }
    return 1u;
}

/*
 * io_disconnect_port() equivalent from ios.c (NTVDM build).
 * Only resets the port if the specified adaptor matches either direction.
 */
WASM_EXPORT void spsupp_disconnect_port(uint32_t port, uint32_t adaptor)
{
    uint32_t p = port & PC_IO_MEM_MASK;
    uint8_t a = (uint8_t)adaptor;
    if (a != ios_in_adapter_table[p] && a != ios_out_adapter_table[p]) {
        return;
    }
    ios_in_adapter_table[p] = EMPTY_ADAPTOR;
    ios_out_adapter_table[p] = EMPTY_ADAPTOR;
}

/*
 * Disconnect all ports in [start, end] owned by adaptor.
 * Returns the count of ports disconnected.
 */
WASM_EXPORT uint32_t spsupp_disconnect_range(uint32_t start, uint32_t end, uint32_t adaptor)
{
    uint32_t p;
    uint32_t removed = 0u;
    uint32_t i;
    uint8_t a = (uint8_t)adaptor;

    if (start > end || end >= PC_IO_MEM_SIZE || adaptor >= IO_MAX_NUMBER_ADAPTORS) {
        return 0u;
    }

    for (p = start; p <= end; p++) {
        uint32_t touched = 0u;
        if (ios_in_adapter_table[p] == a) {
            ios_in_adapter_table[p] = EMPTY_ADAPTOR;
            touched = 1u;
        }
        if (ios_out_adapter_table[p] == a) {
            ios_out_adapter_table[p] = EMPTY_ADAPTOR;
            touched = 1u;
        }
        if (touched != 0u) {
            removed++;
        }
    }

    for (i = 0u; i < SP_MAX_RANGES; i++) {
        if (io_ranges[i].active != 0u &&
            io_ranges[i].adaptor == a &&
            (uint32_t)io_ranges[i].start >= start &&
            (uint32_t)io_ranges[i].end <= end) {
            io_ranges[i].active = 0u;
            if (io_range_count > 0u) {
                io_range_count--;
            }
        }
    }
    return removed;
}

/*
 * Disconnect all ports owned by adaptor across the entire 64 KiB I/O space.
 */
WASM_EXPORT uint32_t spsupp_disconnect_adaptor(uint32_t adaptor)
{
    return spsupp_disconnect_range(0u, PC_IO_MEM_MASK, adaptor);
}

/*
 * getIOInAdapter / getIOOutAdapter lookups from ios.c.
 */
WASM_EXPORT uint32_t spsupp_lookup_in(uint32_t port)
{
    return (uint32_t)ios_in_adapter_table[port & PC_IO_MEM_MASK];
}

WASM_EXPORT uint32_t spsupp_lookup_out(uint32_t port)
{
    return (uint32_t)ios_out_adapter_table[port & PC_IO_MEM_MASK];
}

WASM_EXPORT uint32_t spsupp_get_range_count(void)
{
    return io_range_count;
}

WASM_EXPORT uint32_t spsupp_get_adaptor_port_count(uint32_t adaptor, uint32_t mode)
{
    uint32_t p;
    uint32_t count = 0u;
    uint32_t m = mode & IO_READ_WRITE;
    uint8_t a = (uint8_t)adaptor;
    if (adaptor >= IO_MAX_NUMBER_ADAPTORS || m == 0u) {
        return 0u;
    }
    for (p = 0u; p < PC_IO_MEM_SIZE; p++) {
        uint32_t match = 0u;
        if ((m & IO_READ) != 0u && ios_in_adapter_table[p] == a) {
            match = 1u;
        }
        if ((m & IO_WRITE) != 0u && ios_out_adapter_table[p] == a) {
            match = 1u;
        }
        if (match != 0u) {
            count++;
        }
    }
    return count;
}

/*
 * Standard PC I/O port map classifier.
 * LPT1 (0x3BC..0x3BF) is checked before VGA (0x3B0..0x3DF) so parallel port
 * probes at 0x3BC classify as SP_CLASS_LPT.
 */
WASM_EXPORT uint32_t spsupp_classify_port(uint32_t port)
{
    uint32_t p = port & PC_IO_MEM_MASK;

    if (p <= DMA_PORT_END) {
        return SP_CLASS_DMA;
    }
    if (p == ICA0_PORT_0 || p == ICA0_PORT_1 || p == ICA1_PORT_0 || p == ICA1_PORT_1) {
        return SP_CLASS_PIC;
    }
    if (p >= TIMER0_REG && p <= TIMER_MODE_REG) {
        return SP_CLASS_PIT;
    }
    if (p >= KEYBA_IO_BUFFERS && p <= KEYBA_STATUS_CMD) {
        return SP_CLASS_PPI_KBD;
    }
    if (p >= CMOS_PORT_BASE && p <= CMOS_PORT_END_STD) {
        return SP_CLASS_CMOS;
    }
    if (p >= DMA_PAGE_PORT_START && p <= DMA_PAGE_PORT_END) {
        return SP_CLASS_DMA;
    }
    if (p >= DMA1_PORT_START && p <= DMA1_PORT_END) {
        return SP_CLASS_DMA;
    }
    if ((p >= IDE_PRI_START && p <= IDE_PRI_END) ||
        (p >= IDE_SEC_START && p <= IDE_SEC_END)) {
        return SP_CLASS_IDE;
    }
    if ((p >= LPT3_PORT_START && p <= LPT3_PORT_END_STD) ||
        (p >= LPT2_PORT_START && p <= LPT2_PORT_END_STD) ||
        (p >= LPT1_PORT_START && p <= LPT1_PORT_END_STD)) {
        return SP_CLASS_LPT;
    }
    if ((p >= COM1_PORT_START && p <= COM1_PORT_END) ||
        (p >= COM2_PORT_START && p <= COM2_PORT_END) ||
        (p >= COM3_PORT_START && p <= COM3_PORT_END) ||
        (p >= COM4_PORT_START && p <= COM4_PORT_END)) {
        return SP_CLASS_COM;
    }
    if (p >= VGA_PORT_START && p <= VGA_PORT_END) {
        return SP_CLASS_VGA;
    }
    if (p >= FDC_PORT_START && p <= FDC_PORT_END) {
        return SP_CLASS_FDC;
    }
    if (p >= PCI_CONFIG_ADDRESS && p <= PCI_CONFIG_END) {
        return SP_CLASS_PCI;
    }
    return SP_CLASS_UNKNOWN;
}

/*
 * Map a standard PC I/O port to its NT 5.1 ios.h adaptor ID.
 */
WASM_EXPORT uint32_t spsupp_classify_default_adaptor(uint32_t port)
{
    uint32_t p = port & PC_IO_MEM_MASK;

    if (p <= DMA_PORT_END || (p >= DMA1_PORT_START && p <= DMA1_PORT_END)) {
        return DMA_ADAPTOR;
    }
    if (p >= DMA_PAGE_PORT_START && p <= DMA_PAGE_PORT_END) {
        return DMA_PAGE_ADAPTOR;
    }
    if (p == ICA0_PORT_0 || p == ICA0_PORT_1) {
        return ICA0_ADAPTOR;
    }
    if (p == ICA1_PORT_0 || p == ICA1_PORT_1) {
        return ICA1_ADAPTOR;
    }
    if (p >= TIMER0_REG && p <= TIMER_MODE_REG) {
        return TIMER_ADAPTOR;
    }
    if (p == KEYBA_IO_BUFFERS || p == KEYBA_STATUS_CMD) {
        return AT_KEYB_ADAPTOR;
    }
    if (p >= 0x0061u && p <= 0x0063u) {
        return PPI_ADAPTOR;
    }
    if (p >= CMOS_PORT_BASE && p <= CMOS_PORT_END_STD) {
        return CMOS_ADAPTOR;
    }
    if ((p >= IDE_PRI_START && p <= IDE_PRI_END) ||
        (p >= IDE_SEC_START && p <= IDE_SEC_END)) {
        return HDA_ADAPTOR;
    }
    if (p >= LPT1_PORT_START && p <= LPT1_PORT_END_STD) {
        return LPT1_ADAPTER;
    }
    if (p >= LPT2_PORT_START && p <= LPT2_PORT_END_STD) {
        return LPT2_ADAPTER;
    }
    if (p >= LPT3_PORT_START && p <= LPT3_PORT_END_STD) {
        return LPT3_ADAPTER;
    }
    if (p >= COM1_PORT_START && p <= COM1_PORT_END) {
        return COM1_ADAPTOR;
    }
    if (p >= COM2_PORT_START && p <= COM2_PORT_END) {
        return COM2_ADAPTOR;
    }
    if (p >= COM3_PORT_START && p <= COM3_PORT_END) {
        return COM3_ADAPTOR;
    }
    if (p >= COM4_PORT_START && p <= COM4_PORT_END) {
        return COM4_ADAPTOR;
    }
    if (p >= VGA_PORT_START && p <= 0x03BBu) {
        return MDA_ADAPTOR;
    }
    if (p >= 0x03C0u && p <= VGA_PORT_END) {
        return CGA_ADAPTOR;
    }
    if (p >= FDC_PORT_START && p <= FDC_PORT_END) {
        return FLA_ADAPTOR;
    }
    return EMPTY_ADAPTOR;
}

/*
 * Register the standard PC I/O map using real NT 5.1 adaptor IDs.
 * Returns the number of ranges successfully registered.
 */
WASM_EXPORT uint32_t spsupp_register_standard_pc_map(void)
{
    uint32_t ok = 0u;
    if (spsupp_connect_range(DMA_PORT_START, DMA_PORT_END, DMA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(DMA_PAGE_PORT_START, DMA_PAGE_PORT_END, DMA_PAGE_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(DMA1_PORT_START, DMA1_PORT_END, DMA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(ICA0_PORT_0, ICA0_PORT_1, ICA0_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(ICA1_PORT_0, ICA1_PORT_1, ICA1_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(TIMER0_REG, TIMER_MODE_REG, TIMER_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(KEYBA_IO_BUFFERS, KEYBA_IO_BUFFERS, AT_KEYB_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(0x0061u, 0x0063u, PPI_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(KEYBA_STATUS_CMD, KEYBA_STATUS_CMD, AT_KEYB_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(CMOS_PORT_BASE, CMOS_PORT_END_STD, CMOS_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(IDE_PRI_START, IDE_PRI_END, HDA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(IDE_SEC_START, IDE_SEC_END, HDA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(LPT1_PORT_START, LPT1_PORT_END_STD, LPT1_ADAPTER, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(LPT2_PORT_START, LPT2_PORT_END_STD, LPT2_ADAPTER, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(LPT3_PORT_START, LPT3_PORT_END_STD, LPT3_ADAPTER, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(COM1_PORT_START, COM1_PORT_END, COM1_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(COM2_PORT_START, COM2_PORT_END, COM2_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(COM3_PORT_START, COM3_PORT_END, COM3_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(COM4_PORT_START, COM4_PORT_END, COM4_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(VGA_PORT_START, 0x03BBu, MDA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(0x03C0u, VGA_PORT_END, CGA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    if (spsupp_connect_range(FDC_PORT_START, FDC_PORT_END, FLA_ADAPTOR, IO_READ_WRITE) == SP_OK) ok++;
    return ok;
}

/*
 * Dispatch & telemetry tracker mirroring io_empty_inb/outb and inb/outb/inw/outw
 * from base/mvdm/softpc.new/base/support/ios.c.
 */
WASM_EXPORT uint32_t spsupp_io_inb(uint32_t port)
{
    uint32_t p = port & PC_IO_MEM_MASK;
    uint8_t adaptor = ios_in_adapter_table[p];

    port_hit_counts[p]++;
    if (adaptor == EMPTY_ADAPTOR) {
        tel_unmapped_reads++;
        tel_last_unmapped_port = p;
        set_bitmap_bit(ios_empty_in_bitmap, p);
        return IO_EMPTY_PORT_BYTE_VALUE;
    }

    tel_mapped_reads++;
    tel_last_mapped_port = p;
    adaptor_hit_counts[adaptor]++;
    return adaptor_port_latch[adaptor] & 0xFFu;
}

WASM_EXPORT uint32_t spsupp_io_inw(uint32_t port)
{
    uint32_t lo_port = port & PC_IO_MEM_MASK;
    uint32_t hi_port = (port + 1u) & PC_IO_MEM_MASK;
    uint8_t lo_a = ios_in_adapter_table[lo_port];
    uint8_t hi_a = ios_in_adapter_table[hi_port];

    if (lo_a == EMPTY_ADAPTOR && hi_a == EMPTY_ADAPTOR) {
        port_hit_counts[lo_port]++;
        tel_unmapped_reads++;
        tel_last_unmapped_port = lo_port;
        set_bitmap_bit(ios_empty_in_bitmap, lo_port);
        return IO_EMPTY_PORT_WORD_VALUE;
    }

    /* Fall back to generic_inw two-byte behavior from ios.c */
    {
        uint32_t lo = spsupp_io_inb(lo_port);
        uint32_t hi = spsupp_io_inb(hi_port);
        return (lo & 0xFFu) | ((hi & 0xFFu) << 8);
    }
}

WASM_EXPORT void spsupp_io_outb(uint32_t port, uint32_t value)
{
    uint32_t p = port & PC_IO_MEM_MASK;
    uint8_t adaptor = ios_out_adapter_table[p];

    port_hit_counts[p]++;
    if (adaptor == EMPTY_ADAPTOR) {
        tel_unmapped_writes++;
        tel_last_unmapped_port = p;
        set_bitmap_bit(ios_empty_out_bitmap, p);
        return;
    }

    tel_mapped_writes++;
    tel_last_mapped_port = p;
    tel_last_out_val = value & 0xFFu;
    adaptor_hit_counts[adaptor]++;
    adaptor_port_latch[adaptor] = value & 0xFFu;
}

WASM_EXPORT void spsupp_io_outw(uint32_t port, uint32_t value)
{
    uint32_t lo_port = port & PC_IO_MEM_MASK;
    uint32_t hi_port = (port + 1u) & PC_IO_MEM_MASK;
    uint8_t lo_a = ios_out_adapter_table[lo_port];
    uint8_t hi_a = ios_out_adapter_table[hi_port];

    if (lo_a == EMPTY_ADAPTOR && hi_a == EMPTY_ADAPTOR) {
        port_hit_counts[lo_port]++;
        tel_unmapped_writes++;
        tel_last_unmapped_port = lo_port;
        set_bitmap_bit(ios_empty_out_bitmap, lo_port);
        return;
    }

    /* Fall back to generic_outw two-byte behavior from ios.c */
    spsupp_io_outb(lo_port, value & 0xFFu);
    spsupp_io_outb(hi_port, (value >> 8) & 0xFFu);
    tel_last_out_val = value & 0xFFFFu;
}

/* Telemetry getters */
WASM_EXPORT uint32_t spsupp_get_mapped_reads(void)
{
    return tel_mapped_reads;
}

WASM_EXPORT uint32_t spsupp_get_mapped_writes(void)
{
    return tel_mapped_writes;
}

WASM_EXPORT uint32_t spsupp_get_unmapped_reads(void)
{
    return tel_unmapped_reads;
}

WASM_EXPORT uint32_t spsupp_get_unmapped_writes(void)
{
    return tel_unmapped_writes;
}

WASM_EXPORT uint32_t spsupp_get_total_hits(void)
{
    return tel_mapped_reads + tel_mapped_writes;
}

WASM_EXPORT uint32_t spsupp_get_total_unmapped(void)
{
    return tel_unmapped_reads + tel_unmapped_writes;
}

WASM_EXPORT uint32_t spsupp_get_last_unmapped_port(void)
{
    return tel_last_unmapped_port;
}

WASM_EXPORT uint32_t spsupp_get_last_mapped_port(void)
{
    return tel_last_mapped_port;
}

WASM_EXPORT uint32_t spsupp_get_last_out_val(void)
{
    return tel_last_out_val;
}

WASM_EXPORT uint32_t spsupp_get_port_hit_count(uint32_t port)
{
    return port_hit_counts[port & PC_IO_MEM_MASK];
}

WASM_EXPORT uint32_t spsupp_get_adaptor_hit_count(uint32_t adaptor)
{
    if (adaptor >= IO_MAX_NUMBER_ADAPTORS) {
        return 0u;
    }
    return adaptor_hit_counts[adaptor];
}

WASM_EXPORT uint32_t spsupp_get_empty_in_seen(uint32_t port)
{
    return get_bitmap_bit(ios_empty_in_bitmap, port);
}

WASM_EXPORT uint32_t spsupp_get_empty_out_seen(uint32_t port)
{
    return get_bitmap_bit(ios_empty_out_bitmap, port);
}
