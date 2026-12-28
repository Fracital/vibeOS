/*
 * Standalone freestanding wasm32 NE2000 (DP8390D / RTL8029AS) Ethernet NIC.
 *
 * Ports the real DP8390 register pages 0/1/2 (plus RTL8029AS page 3 ID and
 * config registers), 16 KiB internal SRAM (0x4000..0x7FFF), 32-byte doubled
 * PROM (MAC bytes 0..11, 0x57 signature bytes 28..31), Remote DMA via I/O
 * ports 0x10..0x17, TX path with optional loopback, and circular RX ring with
 * 4-byte DP8390 packet headers and wraparound.
 *
 * Repository origins:
 *   - src/dos/ne2000.ts (Ne2000Nic)
 *   - rust/crates/vibe-dev/src/ne2000.rs (Ne2000)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit ABI parameters and returns use BYTE (uint8_t), never signed char.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

/* ---- Identity & memory layout ---- */

#define NE2K_VERSION         0x00010000u
#define NE2K_PCI_IO_BASE     0xC100u
#define NE2K_ISA_IO_BASE     0x0300u
#define NE2K_IO_SIZE         0x20u
#define NE2K_DEFAULT_IRQ     11u

#define NE2K_PROM_SIZE       32u
#define NE2K_SRAM_BASE       0x4000u
#define NE2K_SRAM_SIZE       0x4000u /* 16 KiB, pages 0x40..0x7F */
#define NE2K_SRAM_END        (NE2K_SRAM_BASE + NE2K_SRAM_SIZE)

#define NE2K_MIN_FRAME       60u
#define NE2K_MAX_FRAME       1522u /* 1514 + 4-byte 802.1Q + 4-byte FCS budget */
#define NE2K_RX_HDR_SIZE     4u

/* ---- DP8390 Command Register (CR, offset 0x00) bits ---- */

#define NE2K_CR_STP          0x01u
#define NE2K_CR_STA          0x02u
#define NE2K_CR_TXP          0x04u
#define NE2K_CR_RD_MASK      0x38u
#define NE2K_CR_RD_READ      0x08u
#define NE2K_CR_RD_WRITE     0x10u
#define NE2K_CR_RD_SEND      0x18u
#define NE2K_CR_RD_ABORT     0x20u
#define NE2K_CR_PS_SHIFT     6u
#define NE2K_CR_PS_MASK      0x03u

/* ---- DP8390 ISR / IMR bits ---- */

#define NE2K_ISR_PRX         0x01u
#define NE2K_ISR_PTX         0x02u
#define NE2K_ISR_RXE         0x04u
#define NE2K_ISR_TXE         0x08u
#define NE2K_ISR_OVW         0x10u
#define NE2K_ISR_CNT         0x20u
#define NE2K_ISR_RDC         0x40u
#define NE2K_ISR_RST         0x80u

/* ---- DP8390 TSR / RSR / RCR / TCR bits ---- */

#define NE2K_TSR_PTX         0x01u
#define NE2K_RSR_PRX         0x01u
#define NE2K_RSR_PHY         0x20u

#define NE2K_RCR_SEP         0x01u
#define NE2K_RCR_AR          0x02u
#define NE2K_RCR_AB          0x04u /* Accept Broadcast */
#define NE2K_RCR_AM          0x08u /* Accept Multicast */
#define NE2K_RCR_PRO         0x10u /* Promiscuous Physical */
#define NE2K_RCR_MON         0x20u /* Monitor Mode */

#define NE2K_TCR_LOOP_MASK   0x06u

/* ---- RTL8029AS ID bytes ---- */

#define NE2K_ID0             0x50u /* 'P' */
#define NE2K_ID1             0x43u /* 'C' */

/* ---- Error codes ---- */

#define NE2K_OK              0
#define NE2K_ERR_NULL        (-1)
#define NE2K_ERR_PARAM       (-2)
#define NE2K_ERR_STOPPED     (-3)
#define NE2K_ERR_RING        (-4)
#define NE2K_ERR_OVERSIZE    (-5)
#define NE2K_ERR_FULL        (-6)

/* ---- TX queue constants ---- */

#define NE2K_TX_QUEUE_CAP    8u
#define NE2K_TX_BUF_SIZE     NE2K_SRAM_SIZE

/* ---- Static state & buffers (no heap, no large stack locals) ---- */

typedef struct {
    BYTE mac[6];
    BYTE prom[NE2K_PROM_SIZE];
    BYTE sram[NE2K_SRAM_SIZE];
    BYTE irq;
    BYTE enable_isa;
    BYTE irq_asserted;
    BYTE missed_packets;

    WORD pci_base;
    WORD isa_base;

    /* DP8390 core registers */
    BYTE cr;
    BYTE pstart;
    BYTE pstop;
    BYTE bnry;
    BYTE tpsr;
    WORD tbcr;
    BYTE tsr;
    BYTE isr;
    BYTE imr;
    WORD rsar;
    WORD rbcr;
    BYTE rcr;
    BYTE tcr;
    BYTE dcr;
    BYTE rsr;
    BYTE curr;
    BYTE par[6];
    BYTE mar[8];

    /* RTL8029AS page 3 registers */
    BYTE reg9346_cr;
    BYTE config1;
    BYTE config2;
    BYTE config3;

    /* Host-observable counters */
    DWORD irq_raises;
    DWORD rx_irq_wakes;
    DWORD rx_ring_freed;
    DWORD rx_packets_ok;
    DWORD rx_packets_dropped;
    DWORD tx_packets_ok;
    DWORD tx_loopbacks;
    DWORD rdma_reads;
    DWORD rdma_writes;
    DWORD reset_count;
} Ne2kState;

static Ne2kState g_nic;
static BYTE g_initialized;

/* Scratch buffer for frame injection / readback from JS hosts. */
static BYTE g_io_buf[NE2K_MAX_FRAME];

/* Last transmitted frame buffer (up to full 16 KiB SRAM). */
static BYTE g_tx_last[NE2K_TX_BUF_SIZE];
static DWORD g_tx_last_len;

/* Compact TX frame queue for host draining (stores up to 1522-byte frames). */
static BYTE g_tx_queue[NE2K_TX_QUEUE_CAP][NE2K_MAX_FRAME];
static WORD g_tx_qlen[NE2K_TX_QUEUE_CAP];
static DWORD g_tx_qhead;
static DWORD g_tx_qtail;
static DWORD g_tx_qcount;

/* ---- Volatile byte helpers (prevent clang emitting memset/memcpy) ---- */

INTERNAL void vzero(BYTE *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void vcopy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Internal helpers ---- */

INTERNAL void build_prom(void) {
    vzero(g_nic.prom, NE2K_PROM_SIZE);
    for (DWORD i = 0; i < 6u; i++) {
        g_nic.prom[i * 2u] = g_nic.mac[i];
        g_nic.prom[i * 2u + 1u] = g_nic.mac[i];
    }
    /* Signature bytes 28..31 = 0x57 ('W') */
    g_nic.prom[28] = 0x57u;
    g_nic.prom[29] = 0x57u;
    g_nic.prom[30] = 0x57u;
    g_nic.prom[31] = 0x57u;
}

INTERNAL void reset_regs(void) {
    g_nic.cr = (BYTE)(NE2K_CR_STP | NE2K_CR_RD_ABORT);
    g_nic.pstart = 0x46u;
    g_nic.pstop = 0x80u;
    g_nic.bnry = 0x46u;
    g_nic.tpsr = 0x40u;
    g_nic.tbcr = 0u;
    g_nic.tsr = 0u;
    g_nic.isr = NE2K_ISR_RST;
    g_nic.imr = 0u;
    g_nic.rsar = 0u;
    g_nic.rbcr = 0u;
    g_nic.rcr = 0u;
    g_nic.tcr = 0u;
    g_nic.dcr = 0u;
    g_nic.rsr = 0u;
    g_nic.curr = 0x47u;
    vcopy(g_nic.par, g_nic.mac, 6u);
    vzero(g_nic.mar, 8u);
    g_nic.reg9346_cr = 0u;
    g_nic.config1 = 0u;
    g_nic.config2 = 0u;
    g_nic.config3 = 0u;
    g_nic.irq_asserted = 0u;
    g_nic.missed_packets = 0u;
}

INTERNAL void ensure_init(void) {
    if (g_initialized != 0u) {
        return;
    }
    vzero(g_nic.sram, NE2K_SRAM_SIZE);
    g_nic.mac[0] = 0x52u;
    g_nic.mac[1] = 0x54u;
    g_nic.mac[2] = 0x00u;
    g_nic.mac[3] = 0x12u;
    g_nic.mac[4] = 0x34u;
    g_nic.mac[5] = 0x56u;
    g_nic.irq = NE2K_DEFAULT_IRQ;
    g_nic.pci_base = NE2K_PCI_IO_BASE;
    g_nic.isa_base = NE2K_ISA_IO_BASE;
    g_nic.enable_isa = 1u;
    g_nic.irq_raises = 0u;
    g_nic.rx_irq_wakes = 0u;
    g_nic.rx_ring_freed = 0u;
    g_nic.rx_packets_ok = 0u;
    g_nic.rx_packets_dropped = 0u;
    g_nic.tx_packets_ok = 0u;
    g_nic.tx_loopbacks = 0u;
    g_nic.rdma_reads = 0u;
    g_nic.rdma_writes = 0u;
    g_nic.reset_count = 0u;
    g_tx_last_len = 0u;
    g_tx_qhead = 0u;
    g_tx_qtail = 0u;
    g_tx_qcount = 0u;
    build_prom();
    reset_regs();
    g_initialized = 1u;
}

INTERNAL void update_irq(void) {
    BYTE want = (BYTE)(((g_nic.isr & g_nic.imr & 0x7Fu) != 0u) ? 1u : 0u);
    if (want != 0u && g_nic.irq_asserted == 0u) {
        g_nic.irq_asserted = 1u;
        g_nic.irq_raises++;
    } else if (want == 0u) {
        g_nic.irq_asserted = 0u;
    }
}

INTERNAL BYTE port_offset(WORD port) {
    DWORD p = (DWORD)port;
    DWORD pci = (DWORD)g_nic.pci_base;
    DWORD isa = (DWORD)g_nic.isa_base;
    if (pci != 0u && p >= pci && p < pci + NE2K_IO_SIZE) {
        return (BYTE)(p - pci);
    }
    if (g_nic.enable_isa != 0u && p >= isa && p < isa + NE2K_IO_SIZE) {
        return (BYTE)(p - isa);
    }
    return (BYTE)(p & 0x1Fu);
}

INTERNAL BYTE read_nic_mem8(WORD addr) {
    DWORD a = (DWORD)addr;
    if (a < NE2K_PROM_SIZE) {
        return g_nic.prom[a];
    }
    if (a >= NE2K_SRAM_BASE && a < NE2K_SRAM_END) {
        return g_nic.sram[a - NE2K_SRAM_BASE];
    }
    return 0xFFu;
}

INTERNAL void write_nic_mem8(WORD addr, BYTE val) {
    DWORD a = (DWORD)addr;
    if (a >= NE2K_SRAM_BASE && a < NE2K_SRAM_END) {
        g_nic.sram[a - NE2K_SRAM_BASE] = val;
    }
}

/* Remote DMA started inside the RX ring wraps from PSTOP back to PSTART. */
INTERNAL WORD wrap_remote_addr(DWORD addr) {
    DWORD ps = ((DWORD)g_nic.pstart) << 8;
    DWORD pe = ((DWORD)g_nic.pstop) << 8;
    DWORD can_wrap = (g_nic.pstart >= 0x40u && g_nic.pstop <= 0x80u && g_nic.pstop > g_nic.pstart) ? 1u : 0u;
    DWORD next = addr & 0xFFFFu;
    DWORD rsar = (DWORD)g_nic.rsar;
    if (can_wrap != 0u && rsar >= ps && rsar < pe && next >= pe) {
        next = ps + (next - pe);
    }
    return (WORD)(next & 0xFFFFu);
}

INTERNAL void advance_remote_dma(WORD bytes) {
    g_nic.rsar = wrap_remote_addr((DWORD)g_nic.rsar + (DWORD)bytes);
    if (g_nic.rbcr > 0u) {
        if (g_nic.rbcr > bytes) {
            g_nic.rbcr = (WORD)(g_nic.rbcr - bytes);
        } else {
            g_nic.rbcr = 0u;
        }
        if (g_nic.rbcr == 0u) {
            g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_RDC);
            update_irq();
        }
    }
}

INTERNAL BYTE read_data8(void) {
    BYTE val = read_nic_mem8(g_nic.rsar);
    advance_remote_dma(1u);
    g_nic.rdma_reads++;
    return val;
}

INTERNAL WORD read_data16(void) {
    BYTE lo = read_nic_mem8(g_nic.rsar);
    BYTE hi = read_nic_mem8(wrap_remote_addr((DWORD)g_nic.rsar + 1u));
    advance_remote_dma(2u);
    g_nic.rdma_reads += 2u;
    return (WORD)((WORD)lo | ((WORD)hi << 8));
}

INTERNAL void write_data8(BYTE val) {
    write_nic_mem8(g_nic.rsar, val);
    advance_remote_dma(1u);
    g_nic.rdma_writes++;
}

INTERNAL void write_data16(WORD val) {
    write_nic_mem8(g_nic.rsar, (BYTE)(val & 0xFFu));
    write_nic_mem8(wrap_remote_addr((DWORD)g_nic.rsar + 1u), (BYTE)((val >> 8) & 0xFFu));
    advance_remote_dma(2u);
    g_nic.rdma_writes += 2u;
}

/* Ethernet CRC-32 (IEEE 802.3, MSB-first bit order via reflected poly 0xEDB88320)
 * for DP8390 6-bit multicast hash index (top 6 bits of the unreflected CRC). */
INTERNAL BYTE dp8390_mcast_hash(const BYTE *mac6) {
    DWORD crc = 0xFFFFFFFFu;
    for (DWORD i = 0; i < 6u; i++) {
        BYTE b = mac6[i];
        for (DWORD bit = 0; bit < 8u; bit++) {
            DWORD carry = (crc >> 31) ^ (DWORD)((b >> bit) & 1u);
            crc <<= 1;
            if (carry != 0u) {
                crc ^= 0x04C11DB7u;
            }
        }
    }
    return (BYTE)((crc >> 26) & 0x3Fu);
}

INTERNAL BYTE rx_filter_accept(const BYTE *frame, DWORD len) {
    if (len < 6u) {
        return 0u;
    }
    if ((g_nic.rcr & NE2K_RCR_MON) != 0u) {
        return 0u;
    }
    if ((g_nic.rcr & NE2K_RCR_PRO) != 0u) {
        return 1u;
    }
    /* Broadcast check: FF:FF:FF:FF:FF:FF */
    if (frame[0] == 0xFFu && frame[1] == 0xFFu && frame[2] == 0xFFu &&
        frame[3] == 0xFFu && frame[4] == 0xFFu && frame[5] == 0xFFu) {
        return (BYTE)(((g_nic.rcr & NE2K_RCR_AB) != 0u) ? 1u : 0u);
    }
    /* Multicast check: LSB of first byte is 1 */
    if ((frame[0] & 0x01u) != 0u) {
        if ((g_nic.rcr & NE2K_RCR_AM) == 0u) {
            return 0u;
        }
        BYTE h = dp8390_mcast_hash(frame);
        return (BYTE)(((g_nic.mar[h >> 3] >> (h & 7u)) & 1u) != 0u ? 1u : 0u);
    }
    /* Unicast match against PAR0..PAR5 */
    for (DWORD i = 0; i < 6u; i++) {
        if (frame[i] != g_nic.par[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL INT32 receive_frame_internal(const BYTE *frame, DWORD len, BYTE defer_irq) {
    if ((g_nic.cr & NE2K_CR_STP) != 0u) {
        return NE2K_ERR_STOPPED;
    }
    DWORD pstart = (DWORD)g_nic.pstart;
    DWORD pstop = (DWORD)g_nic.pstop;
    if (pstart < 0x40u || pstop > 0x80u || pstop <= pstart) {
        return NE2K_ERR_RING;
    }
    if (len > NE2K_MAX_FRAME) {
        g_nic.missed_packets = (BYTE)(g_nic.missed_packets + 1u);
        g_nic.rx_packets_dropped++;
        return NE2K_ERR_OVERSIZE;
    }

    DWORD padded = (len < NE2K_MIN_FRAME) ? NE2K_MIN_FRAME : len;
    DWORD total = padded + NE2K_RX_HDR_SIZE;
    DWORD pages = (total + 255u) >> 8;
    DWORD ring_pages = pstop - pstart;
    if (pages >= ring_pages) {
        return NE2K_ERR_RING;
    }

    DWORD cur = (DWORD)g_nic.curr;
    if (cur < pstart || cur >= pstop) {
        cur = pstart;
    }
    DWORD bnry = (DWORD)g_nic.bnry;
    INT32 avail = (cur < bnry)
        ? (INT32)(bnry - cur)
        : (INT32)(ring_pages - (cur - bnry));
    if (avail <= (INT32)pages) {
        g_nic.missed_packets = (BYTE)(g_nic.missed_packets + 1u);
        g_nic.rx_packets_dropped++;
        g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_OVW);
        if (defer_irq == 0u) {
            update_irq();
        }
        return NE2K_ERR_FULL;
    }

    DWORD next = cur + pages;
    if (next >= pstop) {
        next = pstart + (next - pstop);
    }

    /* 4-byte DP8390 receive header at start of current page */
    DWORD hdr = (cur << 8) - NE2K_SRAM_BASE;
    g_nic.sram[hdr + 0u] = NE2K_RSR_PRX;
    g_nic.sram[hdr + 1u] = (BYTE)(next & 0xFFu);
    g_nic.sram[hdr + 2u] = (BYTE)(total & 0xFFu);
    g_nic.sram[hdr + 3u] = (BYTE)((total >> 8) & 0xFFu);

    DWORD ring_start = (pstart << 8) - NE2K_SRAM_BASE;
    DWORD ring_end = (pstop << 8) - NE2K_SRAM_BASE;
    DWORD dst = hdr + NE2K_RX_HDR_SIZE;
    if (dst >= ring_end) {
        dst = ring_start;
    }

    DWORD first = ring_end - dst;
    if (first > len) {
        first = len;
    }
    if (first > 0u) {
        vcopy(&g_nic.sram[dst], frame, first);
        dst += first;
    }
    if (first < len) {
        DWORD rem = len - first;
        vcopy(&g_nic.sram[ring_start], &frame[first], rem);
        dst = ring_start + rem;
    }

    DWORD pad = padded - len;
    while (pad > 0u) {
        if (dst >= ring_end) {
            dst = ring_start;
        }
        DWORD chunk = ring_end - dst;
        if (chunk > pad) {
            chunk = pad;
        }
        vzero(&g_nic.sram[dst], chunk);
        dst += chunk;
        pad -= chunk;
    }

    g_nic.curr = (BYTE)(next & 0xFFu);
    g_nic.rsr = NE2K_RSR_PRX;
    g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_PRX);
    g_nic.rx_packets_ok++;

    if (defer_irq == 0u) {
        BYTE was = g_nic.irq_asserted;
        update_irq();
        if (was == 0u && g_nic.irq_asserted != 0u) {
            g_nic.rx_irq_wakes++;
        }
    }
    return NE2K_OK;
}

INTERNAL void tx_queue_push(const BYTE *frame, DWORD len) {
    if (len > NE2K_MAX_FRAME) {
        return;
    }
    if (g_tx_qcount >= NE2K_TX_QUEUE_CAP) {
        /* Drop oldest slot to keep newest frames observable. */
        g_tx_qhead = (g_tx_qhead + 1u) % NE2K_TX_QUEUE_CAP;
        g_tx_qcount--;
    }
    vcopy(g_tx_queue[g_tx_qtail], frame, len);
    g_tx_qlen[g_tx_qtail] = (WORD)len;
    g_tx_qtail = (g_tx_qtail + 1u) % NE2K_TX_QUEUE_CAP;
    g_tx_qcount++;
}

INTERNAL void transmit_packet(void) {
    DWORD len = (DWORD)g_nic.tbcr;
    DWORD start = (((DWORD)g_nic.tpsr) << 8) & 0xFFFFu;
    if (len > 0u && len <= NE2K_TX_BUF_SIZE && start >= NE2K_SRAM_BASE && start < NE2K_SRAM_END) {
        DWORD off = start - NE2K_SRAM_BASE;
        DWORD first = NE2K_SRAM_SIZE - off;
        if (first > len) {
            first = len;
        }
        vcopy(g_tx_last, &g_nic.sram[off], first);
        if (first < len) {
            DWORD rest = len - first;
            if (rest > NE2K_SRAM_SIZE) {
                rest = NE2K_SRAM_SIZE;
            }
            vcopy(&g_tx_last[first], g_nic.sram, rest);
        }
        g_tx_last_len = len;
        g_nic.tsr = NE2K_TSR_PTX;
        g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_PTX);
        g_nic.cr = (BYTE)(g_nic.cr & ~NE2K_CR_TXP);
        g_nic.tx_packets_ok++;
        if ((g_nic.tcr & NE2K_TCR_LOOP_MASK) != 0u) {
            g_nic.tx_loopbacks++;
            (void)receive_frame_internal(g_tx_last, len, 0u);
        } else {
            tx_queue_push(g_tx_last, len);
        }
        update_irq();
        return;
    }
    g_nic.tsr = NE2K_TSR_PTX;
    g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_PTX);
    g_nic.cr = (BYTE)(g_nic.cr & ~NE2K_CR_TXP);
    update_irq();
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD ne2k_version(void) {
    return NE2K_VERSION;
}

WASM_EXPORT void ne2k_reset(void) {
    ensure_init();
    reset_regs();
    g_nic.reset_count++;
}

WASM_EXPORT void ne2k_hard_reset(void) {
    g_initialized = 0u;
    ensure_init();
}

WASM_EXPORT INT32 ne2k_init(const BYTE *mac6, WORD pci_base, WORD isa_base, BYTE enable_isa, BYTE irq) {
    g_initialized = 0u;
    ensure_init();
    if (mac6 != NULL) {
        vcopy(g_nic.mac, mac6, 6u);
    }
    if (pci_base != 0u) {
        g_nic.pci_base = (WORD)(pci_base & 0xFFE0u);
    }
    if (isa_base != 0u) {
        g_nic.isa_base = (WORD)(isa_base & 0xFFE0u);
    }
    g_nic.enable_isa = (BYTE)((enable_isa != 0u) ? 1u : 0u);
    g_nic.irq = (BYTE)(irq & 0x0Fu);
    build_prom();
    reset_regs();
    return NE2K_OK;
}

WASM_EXPORT void ne2k_set_mac(BYTE b0, BYTE b1, BYTE b2, BYTE b3, BYTE b4, BYTE b5) {
    ensure_init();
    g_nic.mac[0] = b0;
    g_nic.mac[1] = b1;
    g_nic.mac[2] = b2;
    g_nic.mac[3] = b3;
    g_nic.mac[4] = b4;
    g_nic.mac[5] = b5;
    build_prom();
    vcopy(g_nic.par, g_nic.mac, 6u);
}

WASM_EXPORT BYTE ne2k_get_mac_byte(DWORD idx) {
    ensure_init();
    if (idx >= 6u) {
        return 0u;
    }
    return g_nic.mac[idx];
}

WASM_EXPORT void ne2k_relocate_pci_base(WORD new_base) {
    ensure_init();
    WORD aligned = (WORD)(new_base & 0xFFE0u);
    if (aligned < 0x100u || aligned == g_nic.pci_base) {
        return;
    }
    g_nic.pci_base = aligned;
}

/* ---- Direct static buffer pointers for JS hosts ---- */

WASM_EXPORT BYTE *ne2k_prom_ptr(void) {
    ensure_init();
    return g_nic.prom;
}

WASM_EXPORT BYTE *ne2k_sram_ptr(void) {
    ensure_init();
    return g_nic.sram;
}

WASM_EXPORT BYTE *ne2k_io_buf_ptr(void) {
    ensure_init();
    return g_io_buf;
}

WASM_EXPORT DWORD ne2k_io_buf_cap(void) {
    return NE2K_MAX_FRAME;
}

WASM_EXPORT BYTE *ne2k_tx_last_ptr(void) {
    ensure_init();
    return g_tx_last;
}

WASM_EXPORT DWORD ne2k_tx_last_len(void) {
    ensure_init();
    return g_tx_last_len;
}

/* ---- I/O port interface (8/16/32-bit) ---- */

WASM_EXPORT BYTE ne2k_in8(WORD port) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off == 0x00u) {
        return g_nic.cr;
    }
    if (off >= 0x10u && off <= 0x17u) {
        return read_data8();
    }
    if (off >= 0x18u) {
        /* Reset port read stops DP8390 and asserts ISR.RST. */
        g_nic.cr = (BYTE)(NE2K_CR_STP | NE2K_CR_RD_ABORT);
        g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_RST);
        g_nic.reset_count++;
        return 0x00u;
    }

    BYTE page = (BYTE)((g_nic.cr >> NE2K_CR_PS_SHIFT) & NE2K_CR_PS_MASK);
    if (page == 0u) {
        switch (off) {
            case 0x01u: case 0x08u: return (BYTE)(g_nic.rsar & 0xFFu);
            case 0x02u: case 0x09u: return (BYTE)((g_nic.rsar >> 8) & 0xFFu);
            case 0x03u: return g_nic.bnry;
            case 0x04u: return g_nic.tsr;
            case 0x07u: return g_nic.isr;
            case 0x0Au: return NE2K_ID0;
            case 0x0Bu: return NE2K_ID1;
            case 0x0Cu: return g_nic.rsr;
            case 0x05u: case 0x06u: case 0x0Du: case 0x0Eu: return 0x00u;
            case 0x0Fu: {
                BYTE n = g_nic.missed_packets;
                g_nic.missed_packets = 0u;
                return n;
            }
            default: return 0xFFu;
        }
    }
    if (page == 1u) {
        if (off >= 0x01u && off <= 0x06u) {
            return g_nic.par[off - 1u];
        }
        if (off == 0x07u) {
            return g_nic.curr;
        }
        if (off >= 0x08u && off <= 0x0Fu) {
            return g_nic.mar[off - 8u];
        }
        return 0xFFu;
    }
    if (page == 2u) {
        switch (off) {
            case 0x01u: return g_nic.pstart;
            case 0x02u: return g_nic.pstop;
            case 0x04u: return g_nic.tpsr;
            case 0x0Cu: return g_nic.rcr;
            case 0x0Du: return g_nic.tcr;
            case 0x0Eu: return g_nic.dcr;
            case 0x0Fu: return g_nic.imr;
            default: return 0x00u;
        }
    }
    /* Page 3 (RTL8029AS) */
    switch (off) {
        case 0x01u: return g_nic.reg9346_cr;
        case 0x04u: return g_nic.config1;
        case 0x05u: return g_nic.config2;
        case 0x06u: return g_nic.config3;
        case 0x0Eu: return NE2K_ID0;
        case 0x0Fu: return NE2K_ID1;
        default: return 0x00u;
    }
}

WASM_EXPORT void ne2k_out8(WORD port, BYTE val) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off == 0x00u) {
        BYTE prev = g_nic.cr;
        g_nic.cr = val;
        if ((val & NE2K_CR_STP) != 0u) {
            g_nic.cr = (BYTE)((g_nic.cr & ~NE2K_CR_STA) | NE2K_CR_STP);
            g_nic.isr = (BYTE)(g_nic.isr | NE2K_ISR_RST);
        } else if ((val & NE2K_CR_STA) != 0u) {
            g_nic.cr = (BYTE)((g_nic.cr & ~NE2K_CR_STP) | NE2K_CR_STA);
            g_nic.isr = (BYTE)(g_nic.isr & ~NE2K_ISR_RST);
        }
        if ((val & NE2K_CR_RD_MASK) == NE2K_CR_RD_ABORT) {
            g_nic.rbcr = 0u;
        } else if ((val & NE2K_CR_RD_MASK) == NE2K_CR_RD_SEND &&
                   (prev & NE2K_CR_RD_MASK) != NE2K_CR_RD_SEND) {
            WORD next_page = (WORD)(g_nic.bnry + 1u);
            if (next_page >= (WORD)g_nic.pstop) {
                next_page = (WORD)g_nic.pstart;
            }
            g_nic.rsar = (WORD)(next_page << 8);
        }
        if ((val & NE2K_CR_TXP) != 0u) {
            transmit_packet();
        }
        return;
    }
    if (off >= 0x10u && off <= 0x17u) {
        write_data8(val);
        return;
    }
    if (off >= 0x18u) {
        return;
    }

    BYTE page = (BYTE)((g_nic.cr >> NE2K_CR_PS_SHIFT) & NE2K_CR_PS_MASK);
    if (page == 0u) {
        switch (off) {
            case 0x01u: g_nic.pstart = val; break;
            case 0x02u: g_nic.pstop = val; break;
            case 0x03u:
                if (g_nic.bnry != val) {
                    g_nic.bnry = val;
                    g_nic.rx_ring_freed++;
                }
                break;
            case 0x04u: g_nic.tpsr = val; break;
            case 0x05u: g_nic.tbcr = (WORD)((g_nic.tbcr & 0xFF00u) | (WORD)val); break;
            case 0x06u: g_nic.tbcr = (WORD)((g_nic.tbcr & 0x00FFu) | ((WORD)val << 8)); break;
            case 0x07u:
                /* Only bits 0..6 are write-one-to-clear; bit 7 follows STA/STP. */
                g_nic.isr = (BYTE)(g_nic.isr & ~(val & 0x7Fu));
                update_irq();
                break;
            case 0x08u: g_nic.rsar = (WORD)((g_nic.rsar & 0xFF00u) | (WORD)val); break;
            case 0x09u: g_nic.rsar = (WORD)((g_nic.rsar & 0x00FFu) | ((WORD)val << 8)); break;
            case 0x0Au: g_nic.rbcr = (WORD)((g_nic.rbcr & 0xFF00u) | (WORD)val); break;
            case 0x0Bu: g_nic.rbcr = (WORD)((g_nic.rbcr & 0x00FFu) | ((WORD)val << 8)); break;
            case 0x0Cu: g_nic.rcr = val; break;
            case 0x0Du: g_nic.tcr = val; break;
            case 0x0Eu: g_nic.dcr = val; break;
            case 0x0Fu:
                g_nic.imr = val;
                update_irq();
                break;
            default: break;
        }
        return;
    }
    if (page == 1u) {
        if (off >= 0x01u && off <= 0x06u) {
            g_nic.par[off - 1u] = val;
        } else if (off == 0x07u) {
            g_nic.curr = val;
        } else if (off >= 0x08u && off <= 0x0Fu) {
            g_nic.mar[off - 8u] = val;
        }
        return;
    }
    if (page == 3u) {
        switch (off) {
            case 0x01u: g_nic.reg9346_cr = val; break;
            case 0x04u: g_nic.config1 = val; break;
            case 0x05u: g_nic.config2 = val; break;
            case 0x06u: g_nic.config3 = val; break;
            default: break;
        }
    }
}

WASM_EXPORT WORD ne2k_in16(WORD port) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off >= 0x10u && off <= 0x17u) {
        return read_data16();
    }
    WORD lo = (WORD)ne2k_in8(port);
    WORD hi = (WORD)ne2k_in8((WORD)(port + 1u));
    return (WORD)(lo | (hi << 8));
}

WASM_EXPORT void ne2k_out16(WORD port, WORD val) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off >= 0x10u && off <= 0x17u) {
        write_data16(val);
        return;
    }
    ne2k_out8(port, (BYTE)(val & 0xFFu));
    ne2k_out8((WORD)(port + 1u), (BYTE)((val >> 8) & 0xFFu));
}

WASM_EXPORT DWORD ne2k_in32(WORD port) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off >= 0x10u && off <= 0x17u) {
        DWORD lo = (DWORD)read_data16();
        DWORD hi = (DWORD)read_data16();
        return lo | (hi << 16);
    }
    DWORD lo = (DWORD)ne2k_in16(port);
    DWORD hi = (DWORD)ne2k_in16((WORD)(port + 2u));
    return lo | (hi << 16);
}

WASM_EXPORT void ne2k_out32(WORD port, DWORD val) {
    ensure_init();
    BYTE off = port_offset(port);
    if (off >= 0x10u && off <= 0x17u) {
        write_data16((WORD)(val & 0xFFFFu));
        write_data16((WORD)((val >> 16) & 0xFFFFu));
        return;
    }
    ne2k_out16(port, (WORD)(val & 0xFFFFu));
    ne2k_out16((WORD)(port + 2u), (WORD)((val >> 16) & 0xFFFFu));
}

/* ---- RX / TX host helpers ---- */

WASM_EXPORT INT32 ne2k_receive_frame(const BYTE *frame, DWORD len, BYTE defer_irq) {
    ensure_init();
    if (frame == NULL && len > 0u) {
        return NE2K_ERR_NULL;
    }
    return receive_frame_internal(frame, len, defer_irq);
}

WASM_EXPORT INT32 ne2k_receive_frame_filtered(const BYTE *frame, DWORD len, BYTE defer_irq) {
    ensure_init();
    if (frame == NULL) {
        return NE2K_ERR_NULL;
    }
    if (rx_filter_accept(frame, len) == 0u) {
        return NE2K_ERR_PARAM;
    }
    return receive_frame_internal(frame, len, defer_irq);
}

WASM_EXPORT void ne2k_flush_rx_irq(void) {
    ensure_init();
    BYTE was = g_nic.irq_asserted;
    update_irq();
    if (was == 0u && g_nic.irq_asserted != 0u) {
        g_nic.rx_irq_wakes++;
    }
}

WASM_EXPORT DWORD ne2k_tx_queue_count(void) {
    ensure_init();
    return g_tx_qcount;
}

WASM_EXPORT INT32 ne2k_tx_queue_pop(BYTE *out_buf, DWORD out_cap) {
    ensure_init();
    if (g_tx_qcount == 0u) {
        return 0;
    }
    if (out_buf == NULL) {
        return NE2K_ERR_NULL;
    }
    DWORD len = (DWORD)g_tx_qlen[g_tx_qhead];
    if (len > out_cap) {
        return NE2K_ERR_PARAM;
    }
    vcopy(out_buf, g_tx_queue[g_tx_qhead], len);
    g_tx_qhead = (g_tx_qhead + 1u) % NE2K_TX_QUEUE_CAP;
    g_tx_qcount--;
    return (INT32)len;
}

WASM_EXPORT void ne2k_tx_queue_clear(void) {
    ensure_init();
    g_tx_qhead = 0u;
    g_tx_qtail = 0u;
    g_tx_qcount = 0u;
}

/* ---- Direct register & multicast filter inspection ---- */

WASM_EXPORT BYTE ne2k_get_cr(void)     { ensure_init(); return g_nic.cr; }
WASM_EXPORT BYTE ne2k_get_pstart(void) { ensure_init(); return g_nic.pstart; }
WASM_EXPORT BYTE ne2k_get_pstop(void)  { ensure_init(); return g_nic.pstop; }
WASM_EXPORT BYTE ne2k_get_bnry(void)   { ensure_init(); return g_nic.bnry; }
WASM_EXPORT BYTE ne2k_get_curr(void)   { ensure_init(); return g_nic.curr; }
WASM_EXPORT BYTE ne2k_get_tpsr(void)   { ensure_init(); return g_nic.tpsr; }
WASM_EXPORT WORD ne2k_get_tbcr(void)   { ensure_init(); return g_nic.tbcr; }
WASM_EXPORT BYTE ne2k_get_tsr(void)    { ensure_init(); return g_nic.tsr; }
WASM_EXPORT BYTE ne2k_get_isr(void)    { ensure_init(); return g_nic.isr; }
WASM_EXPORT BYTE ne2k_get_imr(void)    { ensure_init(); return g_nic.imr; }
WASM_EXPORT WORD ne2k_get_rsar(void)   { ensure_init(); return g_nic.rsar; }
WASM_EXPORT WORD ne2k_get_rbcr(void)   { ensure_init(); return g_nic.rbcr; }
WASM_EXPORT BYTE ne2k_get_rcr(void)    { ensure_init(); return g_nic.rcr; }
WASM_EXPORT BYTE ne2k_get_tcr(void)    { ensure_init(); return g_nic.tcr; }
WASM_EXPORT BYTE ne2k_get_dcr(void)    { ensure_init(); return g_nic.dcr; }
WASM_EXPORT BYTE ne2k_get_rsr(void)    { ensure_init(); return g_nic.rsr; }
WASM_EXPORT BYTE ne2k_get_irq_asserted(void) { ensure_init(); return g_nic.irq_asserted; }
WASM_EXPORT BYTE ne2k_get_missed_packets(void) { ensure_init(); return g_nic.missed_packets; }
WASM_EXPORT WORD ne2k_get_pci_base(void) { ensure_init(); return g_nic.pci_base; }
WASM_EXPORT WORD ne2k_get_isa_base(void) { ensure_init(); return g_nic.isa_base; }

WASM_EXPORT BYTE ne2k_get_par(DWORD idx) {
    ensure_init();
    return (idx < 6u) ? g_nic.par[idx] : 0u;
}

WASM_EXPORT BYTE ne2k_get_mar(DWORD idx) {
    ensure_init();
    return (idx < 8u) ? g_nic.mar[idx] : 0u;
}

WASM_EXPORT BYTE ne2k_read_sram(WORD offset) {
    ensure_init();
    if (offset >= NE2K_SRAM_SIZE) {
        return 0xFFu;
    }
    return g_nic.sram[offset];
}

WASM_EXPORT void ne2k_write_sram(WORD offset, BYTE val) {
    ensure_init();
    if (offset < NE2K_SRAM_SIZE) {
        g_nic.sram[offset] = val;
    }
}

WASM_EXPORT BYTE ne2k_read_prom(DWORD offset) {
    ensure_init();
    if (offset >= NE2K_PROM_SIZE) {
        return 0xFFu;
    }
    return g_nic.prom[offset];
}

WASM_EXPORT BYTE ne2k_mcast_hash(BYTE b0, BYTE b1, BYTE b2, BYTE b3, BYTE b4, BYTE b5) {
    BYTE mac[6];
    mac[0] = b0;
    mac[1] = b1;
    mac[2] = b2;
    mac[3] = b3;
    mac[4] = b4;
    mac[5] = b5;
    return dp8390_mcast_hash(mac);
}

WASM_EXPORT BYTE ne2k_rx_filter_check(const BYTE *frame, DWORD len) {
    ensure_init();
    if (frame == NULL) {
        return 0u;
    }
    return rx_filter_accept(frame, len);
}

/* ---- Counters ---- */

WASM_EXPORT DWORD ne2k_stat_irq_raises(void)         { ensure_init(); return g_nic.irq_raises; }
WASM_EXPORT DWORD ne2k_stat_rx_irq_wakes(void)       { ensure_init(); return g_nic.rx_irq_wakes; }
WASM_EXPORT DWORD ne2k_stat_rx_ring_freed(void)      { ensure_init(); return g_nic.rx_ring_freed; }
WASM_EXPORT DWORD ne2k_stat_rx_packets_ok(void)      { ensure_init(); return g_nic.rx_packets_ok; }
WASM_EXPORT DWORD ne2k_stat_rx_packets_dropped(void) { ensure_init(); return g_nic.rx_packets_dropped; }
WASM_EXPORT DWORD ne2k_stat_tx_packets_ok(void)      { ensure_init(); return g_nic.tx_packets_ok; }
WASM_EXPORT DWORD ne2k_stat_tx_loopbacks(void)       { ensure_init(); return g_nic.tx_loopbacks; }
WASM_EXPORT DWORD ne2k_stat_rdma_reads(void)         { ensure_init(); return g_nic.rdma_reads; }
WASM_EXPORT DWORD ne2k_stat_rdma_writes(void)        { ensure_init(); return g_nic.rdma_writes; }
WASM_EXPORT DWORD ne2k_stat_reset_count(void)        { ensure_init(); return g_nic.reset_count; }
