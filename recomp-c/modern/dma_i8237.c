/*
 * Standalone freestanding wasm32 Intel 8237A dual-ISA DMA controller.
 *
 * Implements the IBM PC/AT cascaded dual 8237A pair:
 *   - Slave controller (DMA1, channels 0..3, 8-bit): I/O ports 0x00..0x0F
 *   - Master controller (DMA2, channels 4..7, 16-bit): I/O ports 0xC0..0xDF
 *     (even ports only; register index = (port - 0xC0) >> 1; ch 4 is cascade)
 *   - High-byte page registers: I/O ports 0x81..0x8F
 *     (0x87->ch0, 0x83->ch1, 0x81->ch2, 0x82->ch3,
 *      0x8F->ch4, 0x8B->ch5, 0x89->ch6, 0x8A->ch7)
 *
 * Features:
 *   - Base and current 16-bit address and count registers per channel
 *   - Byte-pointer flip-flop toggling on addr/count reads and writes,
 *     explicit reset via 0x0C (DMA1) and 0xD8 (DMA2)
 *   - Master clear via 0x0D (DMA1) and 0xDA (DMA2)
 *   - Single and all-channel mask registers (0x0A/0x0E/0x0F, 0xD4/0xDC/0xDE)
 *   - Single software request register (0x09, 0xD2)
 *   - Mode register (0x0B, 0xD6): verify/write/read, auto-init, address
 *     decrement, demand/single/block/cascade modes
 *   - Status register (0x08, 0xD0): TC bits 0..3 cleared on read, request 4..7
 *   - Command (0x08, 0xD0) and temporary (0x0D, 0xDA) registers
 *   - 24-bit physical address calculation including 16-bit ch 4..7 word scaling
 *   - Transfer step helper with Terminal Count (TC) and auto-init reload
 *   - Binary state export/import for deterministic snapshot round-trips
 *
 * Repository origins:
 *   - src/dos/dma.ts (DualDmaController, DmaController8237)
 *   - rust/crates/vibe-dev/src/dma.rs (DualDma, Dma8237)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin).
 *   - All 8-bit parameters use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define DMA_I8237_VERSION        0x00010000u

/* Transfer types (mode register bits 3..2). */
#define DMA_TRANSFER_VERIFY      0u
#define DMA_TRANSFER_WRITE       1u /* Device to memory (RAM write) */
#define DMA_TRANSFER_READ        2u /* Memory to device (RAM read) */
#define DMA_TRANSFER_INVALID     3u

/* Transfer modes (mode register bits 7..6). */
#define DMA_MODE_DEMAND          0u
#define DMA_MODE_SINGLE          1u
#define DMA_MODE_BLOCK           2u
#define DMA_MODE_CASCADE         3u

/* Return flags for dma_step(). */
#define DMA_STEP_TRANSFERRED     (1u << 0)
#define DMA_STEP_TC              (1u << 1)
#define DMA_STEP_AUTO_RELOADED   (1u << 2)
#define DMA_STEP_SKIP_MASKED     (1u << 3)
#define DMA_STEP_SKIP_CASCADE    (1u << 4)

/* Snapshot wire format: 'D','M','A','1' + 120 bytes payload = 124 bytes. */
#define DMA_STATE_SIZE           124u
#define DMA_STATE_MAGIC0         0x44u /* 'D' */
#define DMA_STATE_MAGIC1         0x4Du /* 'M' */
#define DMA_STATE_MAGIC2         0x41u /* 'A' */
#define DMA_STATE_MAGIC3         0x31u /* '1' */

/* Static scratch buffer for host/guest bulk transfers if needed. */
#define DMA_SCRATCH_CAP          4096u
static BYTE g_scratch[DMA_SCRATCH_CAP];

typedef struct {
    BYTE channel;
    BYTE is16;
    BYTE page;
    BYTE masked;
    BYTE request;
    BYTE transfer_type;
    BYTE auto_init;
    BYTE decrement;
    BYTE mode;
    BYTE tc_reached;
    WORD base_addr;
    WORD current_addr;
    WORD base_count;
    WORD current_count;
} DmaChannel;

typedef struct {
    DmaChannel ch[4];
    BYTE flip_flop;
    BYTE command;
    BYTE status;
    BYTE temp;
} Dma8237;

/* g_ctrl[0] = DMA1 (slave, ch 0..3, 8-bit, ports 0x00..0x0F).
 * g_ctrl[1] = DMA2 (master, ch 4..7, 16-bit, ports 0xC0..0xDF). */
static Dma8237 g_ctrl[2];
static BYTE g_page_latch[16];
static BYTE g_initialized;
static DWORD g_last_step_flags;
static DWORD g_last_tc_hits;

INTERNAL void ch_reset_defaults(DmaChannel *c, BYTE channel) {
    c->channel = channel;
    c->is16 = (BYTE)(channel >= 4u ? 1u : 0u);
    c->page = 0u;
    c->masked = 1u;
    c->request = 0u;
    c->transfer_type = DMA_TRANSFER_VERIFY;
    c->auto_init = 0u;
    c->decrement = 0u;
    c->mode = (BYTE)(channel == 4u ? DMA_MODE_CASCADE : DMA_MODE_SINGLE);
    c->tc_reached = 0u;
    c->base_addr = 0u;
    c->current_addr = 0u;
    c->base_count = 0u;
    c->current_count = 0u;
}

INTERNAL void ctrl_master_clear(Dma8237 *d) {
    DWORD i;
    d->flip_flop = 0u;
    d->command = 0u;
    d->status = 0u;
    d->temp = 0u;
    for (i = 0u; i < 4u; i++) {
        d->ch[i].masked = 1u;
        d->ch[i].request = 0u;
        d->ch[i].tc_reached = 0u;
    }
}

INTERNAL void ctrl_reset(Dma8237 *d, BYTE base_ch) {
    DWORD i;
    ctrl_master_clear(d);
    for (i = 0u; i < 4u; i++) {
        ch_reset_defaults(&d->ch[i], (BYTE)(base_ch + i));
    }
}

INTERNAL void ensure_init(void) {
    DWORD i;
    if (g_initialized != 0u) {
        return;
    }
    ctrl_reset(&g_ctrl[0], 0u);
    ctrl_reset(&g_ctrl[1], 4u);
    for (i = 0u; i < 16u; i++) {
        g_page_latch[i] = 0u;
    }
    g_last_step_flags = 0u;
    g_last_tc_hits = 0u;
    g_initialized = 1u;
}

INTERNAL DmaChannel *get_ch(BYTE ch) {
    BYTE idx = (BYTE)(ch & 0x07u);
    return (idx < 4u) ? &g_ctrl[0].ch[idx] : &g_ctrl[1].ch[idx - 4u];
}

INTERNAL int page_port_to_ch(DWORD port) {
    switch (port & 0xFFu) {
        case 0x87u: return 0;
        case 0x83u: return 1;
        case 0x81u: return 2;
        case 0x82u: return 3;
        case 0x8Fu: return 4;
        case 0x8Bu: return 5;
        case 0x89u: return 6;
        case 0x8Au: return 7;
        default:    return -1;
    }
}

INTERNAL DWORD ch_phys_addr(const DmaChannel *c) {
    if (c->is16 != 0u) {
        return (((DWORD)c->page & 0xFEu) << 16) | (((DWORD)c->current_addr & 0xFFFFu) << 1);
    }
    return (((DWORD)c->page & 0xFFu) << 16) | ((DWORD)c->current_addr & 0xFFFFu);
}

INTERNAL DWORD ch_base_phys_addr(const DmaChannel *c) {
    if (c->is16 != 0u) {
        return (((DWORD)c->page & 0xFEu) << 16) | (((DWORD)c->base_addr & 0xFFFFu) << 1);
    }
    return (((DWORD)c->page & 0xFFu) << 16) | ((DWORD)c->base_addr & 0xFFFFu);
}

/* Advance one transfer unit. Returns 1 if Terminal Count (TC) was reached. */
INTERNAL BYTE ch_advance(DmaChannel *c) {
    if (c->decrement != 0u) {
        c->current_addr = (WORD)(c->current_addr - 1u);
    } else {
        c->current_addr = (WORD)(c->current_addr + 1u);
    }
    if (c->current_count == 0u) {
        c->tc_reached = 1u;
        if (c->auto_init != 0u) {
            c->current_addr = c->base_addr;
            c->current_count = c->base_count;
        } else {
            c->current_count = 0xFFFFu;
        }
        return 1u;
    }
    c->current_count = (WORD)(c->current_count - 1u);
    return 0u;
}

INTERNAL BYTE ctrl_read_reg(Dma8237 *d, BYTE reg) {
    BYTE r = (BYTE)(reg & 0x0Fu);
    if (r < 8u) {
        const DmaChannel *c = &d->ch[r >> 1];
        WORD val = ((r & 1u) != 0u) ? c->current_count : c->current_addr;
        BYTE out = (d->flip_flop != 0u) ? (BYTE)((val >> 8) & 0xFFu) : (BYTE)(val & 0xFFu);
        d->flip_flop ^= 1u;
        return out;
    }
    switch (r) {
        case 0x08u: {
            /* Status register: bits 0..3 TC (cleared on read), bits 4..7 request. */
            BYTE st = 0u;
            DWORD i;
            for (i = 0u; i < 4u; i++) {
                if (d->ch[i].tc_reached != 0u) {
                    st = (BYTE)(st | (1u << i));
                    d->ch[i].tc_reached = 0u;
                }
                if (d->ch[i].request != 0u) {
                    st = (BYTE)(st | (1u << (i + 4u)));
                }
            }
            d->status = (BYTE)(st & 0xF0u);
            return st;
        }
        case 0x0Du:
            return d->temp;
        case 0x0Fu: {
            BYTE mask = 0u;
            DWORD i;
            for (i = 0u; i < 4u; i++) {
                if (d->ch[i].masked != 0u) {
                    mask = (BYTE)(mask | (1u << i));
                }
            }
            return mask;
        }
        default:
            return 0xFFu;
    }
}

INTERNAL void ctrl_write_reg(Dma8237 *d, BYTE reg, BYTE value) {
    BYTE r = (BYTE)(reg & 0x0Fu);
    DWORD i;
    if (r < 8u) {
        DmaChannel *c = &d->ch[r >> 1];
        BYTE is_count = (BYTE)(r & 1u);
        if (d->flip_flop == 0u) {
            if (is_count != 0u) {
                c->base_count = (WORD)((c->base_count & 0xFF00u) | value);
                c->current_count = (WORD)((c->current_count & 0xFF00u) | value);
            } else {
                c->base_addr = (WORD)((c->base_addr & 0xFF00u) | value);
                c->current_addr = (WORD)((c->current_addr & 0xFF00u) | value);
            }
        } else {
            WORD hi = (WORD)((WORD)value << 8);
            if (is_count != 0u) {
                c->base_count = (WORD)((c->base_count & 0x00FFu) | hi);
                c->current_count = (WORD)((c->current_count & 0x00FFu) | hi);
                c->tc_reached = 0u;
            } else {
                c->base_addr = (WORD)((c->base_addr & 0x00FFu) | hi);
                c->current_addr = (WORD)((c->current_addr & 0x00FFu) | hi);
            }
        }
        d->flip_flop ^= 1u;
        return;
    }
    switch (r) {
        case 0x08u:
            d->command = value;
            break;
        case 0x09u:
            d->ch[value & 0x03u].request = (BYTE)((value & 0x04u) != 0u ? 1u : 0u);
            break;
        case 0x0Au:
            d->ch[value & 0x03u].masked = (BYTE)((value & 0x04u) != 0u ? 1u : 0u);
            break;
        case 0x0Bu: {
            DmaChannel *c = &d->ch[value & 0x03u];
            c->transfer_type = (BYTE)((value >> 2) & 0x03u);
            c->auto_init = (BYTE)((value & 0x10u) != 0u ? 1u : 0u);
            c->decrement = (BYTE)((value & 0x20u) != 0u ? 1u : 0u);
            c->mode = (BYTE)((value >> 6) & 0x03u);
            break;
        }
        case 0x0Cu:
            d->flip_flop = 0u;
            break;
        case 0x0Du:
            ctrl_master_clear(d);
            break;
        case 0x0Eu:
            for (i = 0u; i < 4u; i++) {
                d->ch[i].masked = 0u;
            }
            break;
        case 0x0Fu:
            for (i = 0u; i < 4u; i++) {
                d->ch[i].masked = (BYTE)(((value >> i) & 1u) != 0u ? 1u : 0u);
            }
            break;
        default:
            break;
    }
}

INTERNAL void wr_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL WORD rd_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD dma_version(void) {
    return DMA_I8237_VERSION;
}

WASM_EXPORT DWORD dma_state_size(void) {
    return DMA_STATE_SIZE;
}

WASM_EXPORT BYTE *dma_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD dma_scratch_cap(void) {
    return DMA_SCRATCH_CAP;
}

WASM_EXPORT void dma_reset(void) {
    DWORD i;
    ctrl_reset(&g_ctrl[0], 0u);
    ctrl_reset(&g_ctrl[1], 4u);
    for (i = 0u; i < 16u; i++) {
        g_page_latch[i] = 0u;
    }
    g_last_step_flags = 0u;
    g_last_tc_hits = 0u;
    g_initialized = 1u;
}

WASM_EXPORT void dma_master_clear(BYTE ctrl) {
    ensure_init();
    ctrl_master_clear(&g_ctrl[ctrl & 1u]);
}

WASM_EXPORT void dma_clear_flipflop(BYTE ctrl) {
    ensure_init();
    g_ctrl[ctrl & 1u].flip_flop = 0u;
}

WASM_EXPORT BYTE dma_owns_port(DWORD port) {
    if (port <= 0x0Fu) return 1u;
    if (port >= 0x81u && port <= 0x8Fu) return 1u;
    if (port >= 0xC0u && port <= 0xDFu) return 1u;
    return 0u;
}

WASM_EXPORT BYTE dma_read_page(DWORD port) {
    int ch;
    ensure_init();
    ch = page_port_to_ch(port);
    if (ch >= 0) {
        return get_ch((BYTE)ch)->page;
    }
    return g_page_latch[port & 0x0Fu];
}

WASM_EXPORT void dma_write_page(DWORD port, BYTE value) {
    int ch;
    ensure_init();
    g_page_latch[port & 0x0Fu] = value;
    ch = page_port_to_ch(port);
    if (ch >= 0) {
        get_ch((BYTE)ch)->page = value;
    }
}

WASM_EXPORT BYTE dma_in8(DWORD port) {
    ensure_init();
    if (port <= 0x0Fu) {
        return ctrl_read_reg(&g_ctrl[0], (BYTE)(port & 0x0Fu));
    }
    if (port >= 0x81u && port <= 0x8Fu) {
        return dma_read_page(port);
    }
    if (port >= 0xC0u && port <= 0xDFu) {
        if ((port & 1u) != 0u) {
            return 0xFFu;
        }
        return ctrl_read_reg(&g_ctrl[1], (BYTE)((port - 0xC0u) >> 1));
    }
    return 0xFFu;
}

WASM_EXPORT void dma_out8(DWORD port, BYTE value) {
    ensure_init();
    if (port <= 0x0Fu) {
        ctrl_write_reg(&g_ctrl[0], (BYTE)(port & 0x0Fu), value);
        return;
    }
    if (port >= 0x81u && port <= 0x8Fu) {
        dma_write_page(port, value);
        return;
    }
    if (port >= 0xC0u && port <= 0xDFu) {
        if ((port & 1u) != 0u) {
            return;
        }
        ctrl_write_reg(&g_ctrl[1], (BYTE)((port - 0xC0u) >> 1), value);
    }
}

/* Controller-level getters. */

WASM_EXPORT BYTE dma_get_flipflop(BYTE ctrl) {
    ensure_init();
    return g_ctrl[ctrl & 1u].flip_flop;
}

WASM_EXPORT BYTE dma_get_command(BYTE ctrl) {
    ensure_init();
    return g_ctrl[ctrl & 1u].command;
}

WASM_EXPORT BYTE dma_get_temp(BYTE ctrl) {
    ensure_init();
    return g_ctrl[ctrl & 1u].temp;
}

WASM_EXPORT BYTE dma_peek_status(BYTE ctrl) {
    const Dma8237 *d;
    BYTE st = 0u;
    DWORD i;
    ensure_init();
    d = &g_ctrl[ctrl & 1u];
    for (i = 0u; i < 4u; i++) {
        if (d->ch[i].tc_reached != 0u) {
            st = (BYTE)(st | (1u << i));
        }
        if (d->ch[i].request != 0u) {
            st = (BYTE)(st | (1u << (i + 4u)));
        }
    }
    return st;
}

WASM_EXPORT BYTE dma_get_mask_reg(BYTE ctrl) {
    const Dma8237 *d;
    BYTE mask = 0u;
    DWORD i;
    ensure_init();
    d = &g_ctrl[ctrl & 1u];
    for (i = 0u; i < 4u; i++) {
        if (d->ch[i].masked != 0u) {
            mask = (BYTE)(mask | (1u << i));
        }
    }
    return mask;
}

/* Channel-level getters. */

WASM_EXPORT BYTE dma_is_16bit(BYTE ch) {
    ensure_init();
    return get_ch(ch)->is16;
}

WASM_EXPORT WORD dma_get_base_addr(BYTE ch) {
    ensure_init();
    return get_ch(ch)->base_addr;
}

WASM_EXPORT WORD dma_get_current_addr(BYTE ch) {
    ensure_init();
    return get_ch(ch)->current_addr;
}

WASM_EXPORT WORD dma_get_base_count(BYTE ch) {
    ensure_init();
    return get_ch(ch)->base_count;
}

WASM_EXPORT WORD dma_get_current_count(BYTE ch) {
    ensure_init();
    return get_ch(ch)->current_count;
}

WASM_EXPORT BYTE dma_get_page(BYTE ch) {
    ensure_init();
    return get_ch(ch)->page;
}

WASM_EXPORT BYTE dma_is_masked(BYTE ch) {
    ensure_init();
    return get_ch(ch)->masked;
}

WASM_EXPORT BYTE dma_is_requested(BYTE ch) {
    ensure_init();
    return get_ch(ch)->request;
}

WASM_EXPORT BYTE dma_get_transfer_type(BYTE ch) {
    ensure_init();
    return get_ch(ch)->transfer_type;
}

WASM_EXPORT BYTE dma_is_auto_init(BYTE ch) {
    ensure_init();
    return get_ch(ch)->auto_init;
}

WASM_EXPORT BYTE dma_is_decrement(BYTE ch) {
    ensure_init();
    return get_ch(ch)->decrement;
}

WASM_EXPORT BYTE dma_get_mode(BYTE ch) {
    ensure_init();
    return get_ch(ch)->mode;
}

WASM_EXPORT BYTE dma_get_mode_byte(BYTE ch) {
    const DmaChannel *c;
    ensure_init();
    c = get_ch(ch);
    return (BYTE)((c->channel & 0x03u)
        | ((c->transfer_type & 0x03u) << 2)
        | ((c->auto_init & 0x01u) << 4)
        | ((c->decrement & 0x01u) << 5)
        | ((c->mode & 0x03u) << 6));
}

WASM_EXPORT BYTE dma_is_tc(BYTE ch) {
    ensure_init();
    return get_ch(ch)->tc_reached;
}

WASM_EXPORT void dma_set_request(BYTE ch, BYTE active) {
    ensure_init();
    get_ch(ch)->request = (BYTE)(active != 0u ? 1u : 0u);
}

WASM_EXPORT DWORD dma_get_phys_addr(BYTE ch) {
    ensure_init();
    return ch_phys_addr(get_ch(ch));
}

WASM_EXPORT DWORD dma_get_base_phys_addr(BYTE ch) {
    ensure_init();
    return ch_base_phys_addr(get_ch(ch));
}

WASM_EXPORT DWORD dma_get_remaining_bytes(BYTE ch) {
    const DmaChannel *c;
    DWORD units;
    ensure_init();
    c = get_ch(ch);
    units = (DWORD)c->current_count + 1u;
    return (c->is16 != 0u) ? (units << 1) : units;
}

WASM_EXPORT DWORD dma_get_base_bytes(BYTE ch) {
    const DmaChannel *c;
    DWORD units;
    ensure_init();
    c = get_ch(ch);
    units = (DWORD)c->base_count + 1u;
    return (c->is16 != 0u) ? (units << 1) : units;
}

WASM_EXPORT DWORD dma_get_last_step_flags(void) {
    return g_last_step_flags;
}

WASM_EXPORT DWORD dma_get_last_tc_hits(void) {
    return g_last_tc_hits;
}

/* Single transfer-unit step helper (1 byte for ch 0..3, 2 bytes for ch 5..7).
 * Returns DMA_STEP_* bitmask. */
WASM_EXPORT DWORD dma_step(BYTE ch) {
    DmaChannel *c;
    DWORD flags = 0u;
    ensure_init();
    c = get_ch(ch);
    if (c->masked != 0u) {
        g_last_step_flags = DMA_STEP_SKIP_MASKED;
        g_last_tc_hits = 0u;
        return DMA_STEP_SKIP_MASKED;
    }
    if (c->mode == DMA_MODE_CASCADE) {
        g_last_step_flags = DMA_STEP_SKIP_CASCADE;
        g_last_tc_hits = 0u;
        return DMA_STEP_SKIP_CASCADE;
    }
    flags |= DMA_STEP_TRANSFERRED;
    if (ch_advance(c) != 0u) {
        flags |= DMA_STEP_TC;
        if (c->auto_init != 0u) {
            flags |= DMA_STEP_AUTO_RELOADED;
        }
        g_last_tc_hits = 1u;
    } else {
        g_last_tc_hits = 0u;
    }
    g_last_step_flags = flags;
    return flags;
}

/* Step up to `units` transfer units; stops on non-auto-init TC.
 * Returns number of units actually stepped. */
WASM_EXPORT DWORD dma_step_n(BYTE ch, DWORD units) {
    DmaChannel *c;
    DWORD done = 0u;
    DWORD tc_hits = 0u;
    DWORD flags = 0u;
    ensure_init();
    c = get_ch(ch);
    if (c->masked != 0u) {
        g_last_step_flags = DMA_STEP_SKIP_MASKED;
        g_last_tc_hits = 0u;
        return 0u;
    }
    if (c->mode == DMA_MODE_CASCADE) {
        g_last_step_flags = DMA_STEP_SKIP_CASCADE;
        g_last_tc_hits = 0u;
        return 0u;
    }
    while (done < units) {
        done++;
        flags |= DMA_STEP_TRANSFERRED;
        if (ch_advance(c) != 0u) {
            tc_hits++;
            flags |= DMA_STEP_TC;
            if (c->auto_init != 0u) {
                flags |= DMA_STEP_AUTO_RELOADED;
            } else {
                break;
            }
        }
    }
    g_last_step_flags = flags;
    g_last_tc_hits = tc_hits;
    return done;
}

/* Memory-to-device DMA transfer (e.g. Sound Blaster playback).
 * Copies up to `count` bytes from `ram` (mapped at `ram_base`, length `ram_len`)
 * into `out`. Stops on non-auto-init TC or if masked/cascade.
 * Returns number of bytes copied. */
WASM_EXPORT DWORD dma_read_channel_bytes(
    BYTE ch,
    const BYTE *ram,
    DWORD ram_len,
    DWORD ram_base,
    BYTE *out,
    DWORD count
) {
    DmaChannel *c;
    DWORD written = 0u;
    DWORD tc_hits = 0u;
    DWORD flags = 0u;
    ensure_init();
    if (!ram || !out || count == 0u || ram_len == 0u) {
        g_last_step_flags = 0u;
        g_last_tc_hits = 0u;
        return 0u;
    }
    c = get_ch(ch);
    if (c->masked != 0u) {
        g_last_step_flags = DMA_STEP_SKIP_MASKED;
        g_last_tc_hits = 0u;
        return 0u;
    }
    if (c->mode == DMA_MODE_CASCADE) {
        g_last_step_flags = DMA_STEP_SKIP_CASCADE;
        g_last_tc_hits = 0u;
        return 0u;
    }
    while (written < count) {
        DWORD phys = ch_phys_addr(c);
        DWORD off = phys - ram_base;
        BYTE lo = (phys >= ram_base && off < ram_len) ? ram[off] : 0xFFu;
        out[written++] = lo;
        if (c->is16 != 0u && written < count) {
            DWORD phys_hi = phys + 1u;
            DWORD off_hi = phys_hi - ram_base;
            BYTE hi = (phys_hi >= ram_base && off_hi < ram_len) ? ram[off_hi] : 0xFFu;
            out[written++] = hi;
        }
        flags |= DMA_STEP_TRANSFERRED;
        if (ch_advance(c) != 0u) {
            tc_hits++;
            flags |= DMA_STEP_TC;
            if (c->auto_init != 0u) {
                flags |= DMA_STEP_AUTO_RELOADED;
            } else {
                break;
            }
        }
    }
    g_last_step_flags = flags;
    g_last_tc_hits = tc_hits;
    return written;
}

/* Device-to-memory DMA transfer (e.g. FDC sector read or SB16 record).
 * Copies up to `count` bytes from `data` into `ram` (mapped at `ram_base`,
 * length `ram_len`). Stops on non-auto-init TC or if masked/cascade.
 * Returns number of bytes consumed from `data`. */
WASM_EXPORT DWORD dma_write_channel_bytes(
    BYTE ch,
    BYTE *ram,
    DWORD ram_len,
    DWORD ram_base,
    const BYTE *data,
    DWORD count
) {
    DmaChannel *c;
    DWORD transferred = 0u;
    DWORD tc_hits = 0u;
    DWORD flags = 0u;
    ensure_init();
    if (!ram || !data || count == 0u || ram_len == 0u) {
        g_last_step_flags = 0u;
        g_last_tc_hits = 0u;
        return 0u;
    }
    c = get_ch(ch);
    if (c->masked != 0u) {
        g_last_step_flags = DMA_STEP_SKIP_MASKED;
        g_last_tc_hits = 0u;
        return 0u;
    }
    if (c->mode == DMA_MODE_CASCADE) {
        g_last_step_flags = DMA_STEP_SKIP_CASCADE;
        g_last_tc_hits = 0u;
        return 0u;
    }
    while (transferred < count) {
        DWORD phys = ch_phys_addr(c);
        DWORD off = phys - ram_base;
        BYTE lo = data[transferred++];
        if (phys >= ram_base && off < ram_len) {
            ram[off] = lo;
        }
        if (c->is16 != 0u) {
            DWORD phys_hi = phys + 1u;
            DWORD off_hi = phys_hi - ram_base;
            BYTE hi = (transferred < count) ? data[transferred++] : 0u;
            if (phys_hi >= ram_base && off_hi < ram_len) {
                ram[off_hi] = hi;
            }
        }
        flags |= DMA_STEP_TRANSFERRED;
        if (ch_advance(c) != 0u) {
            tc_hits++;
            flags |= DMA_STEP_TC;
            if (c->auto_init != 0u) {
                flags |= DMA_STEP_AUTO_RELOADED;
            } else {
                break;
            }
        }
    }
    g_last_step_flags = flags;
    g_last_tc_hits = tc_hits;
    return transferred;
}

/* Snapshot export: writes 124 bytes to `out`. Returns bytes written or 0. */
WASM_EXPORT DWORD dma_export_state(BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    DWORD ci;
    DWORD i;
    ensure_init();
    if (!out || cap < DMA_STATE_SIZE) {
        return 0u;
    }
    out[pos++] = DMA_STATE_MAGIC0;
    out[pos++] = DMA_STATE_MAGIC1;
    out[pos++] = DMA_STATE_MAGIC2;
    out[pos++] = DMA_STATE_MAGIC3;
    for (ci = 0u; ci < 2u; ci++) {
        const Dma8237 *d = &g_ctrl[ci];
        out[pos++] = d->flip_flop;
        out[pos++] = d->command;
        out[pos++] = d->status;
        out[pos++] = d->temp;
        for (i = 0u; i < 4u; i++) {
            const DmaChannel *c = &d->ch[i];
            BYTE flags = (BYTE)((c->masked & 1u)
                | ((c->request & 1u) << 1)
                | ((c->auto_init & 1u) << 2)
                | ((c->decrement & 1u) << 3)
                | ((c->tc_reached & 1u) << 4));
            BYTE mode_tt = (BYTE)((c->transfer_type & 0x03u)
                | ((c->mode & 0x03u) << 2));
            out[pos++] = c->page;
            out[pos++] = flags;
            out[pos++] = mode_tt;
            out[pos++] = c->is16;
            wr_u16_le(&out[pos], c->base_addr);
            pos += 2u;
            wr_u16_le(&out[pos], c->current_addr);
            pos += 2u;
            wr_u16_le(&out[pos], c->base_count);
            pos += 2u;
            wr_u16_le(&out[pos], c->current_count);
            pos += 2u;
        }
    }
    for (i = 0u; i < 16u; i++) {
        out[pos++] = g_page_latch[i];
    }
    return pos;
}

/* Snapshot import: reads 124 bytes from `in`. Returns 1 on success, 0 on error. */
WASM_EXPORT BYTE dma_import_state(const BYTE *in, DWORD len) {
    DWORD pos = 0u;
    DWORD ci;
    DWORD i;
    if (!in || len < DMA_STATE_SIZE) {
        return 0u;
    }
    if (in[0] != DMA_STATE_MAGIC0 || in[1] != DMA_STATE_MAGIC1
        || in[2] != DMA_STATE_MAGIC2 || in[3] != DMA_STATE_MAGIC3) {
        return 0u;
    }
    pos = 4u;
    for (ci = 0u; ci < 2u; ci++) {
        Dma8237 *d = &g_ctrl[ci];
        d->flip_flop = (BYTE)(in[pos++] & 1u);
        d->command = in[pos++];
        d->status = in[pos++];
        d->temp = in[pos++];
        for (i = 0u; i < 4u; i++) {
            DmaChannel *c = &d->ch[i];
            BYTE page = in[pos++];
            BYTE flags = in[pos++];
            BYTE mode_tt = in[pos++];
            (void)in[pos++]; /* is16 is fixed by channel index */
            c->channel = (BYTE)(ci * 4u + i);
            c->is16 = (BYTE)(c->channel >= 4u ? 1u : 0u);
            c->page = page;
            c->masked = (BYTE)(flags & 1u);
            c->request = (BYTE)((flags >> 1) & 1u);
            c->auto_init = (BYTE)((flags >> 2) & 1u);
            c->decrement = (BYTE)((flags >> 3) & 1u);
            c->tc_reached = (BYTE)((flags >> 4) & 1u);
            c->transfer_type = (BYTE)(mode_tt & 0x03u);
            c->mode = (BYTE)((mode_tt >> 2) & 0x03u);
            c->base_addr = rd_u16_le(&in[pos]);
            pos += 2u;
            c->current_addr = rd_u16_le(&in[pos]);
            pos += 2u;
            c->base_count = rd_u16_le(&in[pos]);
            pos += 2u;
            c->current_count = rd_u16_le(&in[pos]);
            pos += 2u;
        }
    }
    for (i = 0u; i < 16u; i++) {
        g_page_latch[i] = in[pos++];
    }
    g_initialized = 1u;
    return 1u;
}
