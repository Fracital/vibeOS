/*
 * Standalone freestanding wasm32 NS16550A PC COM UART register and FIFO engine.
 *
 * Specifications and origins:
 *   - National Semiconductor / Texas Instruments PC16550D (NS16550A) Datasheet:
 *       Table 2: Summary of Registers (offsets 0..7, DLAB switching)
 *       RBR (0, DLAB=0, R)  Receiver Buffer Register
 *       THR (0, DLAB=0, W)  Transmitter Holding Register
 *       DLL (0, DLAB=1, RW) Divisor Latch LSB
 *       IER (1, DLAB=0, RW) Interrupt Enable Register
 *       DLM (1, DLAB=1, RW) Divisor Latch MSB
 *       IIR (2, R)          Interrupt Identification Register
 *       FCR (2, W)          FIFO Control Register
 *       LCR (3, RW)         Line Control Register
 *       MCR (4, RW)         Modem Control Register
 *       LSR (5, R)          Line Status Register
 *       MSR (6, R)          Modem Status Register
 *       SCR (7, RW)         Scratch Register
 *   - IBM PC/AT COM1..COM4 standard 1.8432 MHz crystal (115200 Hz max baud).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

/* ---- Module constants ---- */

#define UART_MODULE_VERSION     0x00016550u
#define UART_MAX_INSTANCES      4u
#define UART_FIFO_DEPTH         16u
#define UART_BASE_BAUD          115200u
#define UART_CRYSTAL_HZ         1843200u

/* Standard PC COM I/O base ports */
#define UART_COM1_PORT          0x3F8u
#define UART_COM2_PORT          0x2F8u
#define UART_COM3_PORT          0x3E8u
#define UART_COM4_PORT          0x2E8u

/* Register offsets (0..7) */
#define UART_REG_RBR            0u
#define UART_REG_THR            0u
#define UART_REG_DLL            0u
#define UART_REG_IER            1u
#define UART_REG_DLM            1u
#define UART_REG_IIR            2u
#define UART_REG_FCR            2u
#define UART_REG_LCR            3u
#define UART_REG_MCR            4u
#define UART_REG_LSR            5u
#define UART_REG_MSR            6u
#define UART_REG_SCR            7u

/* IER bits */
#define UART_IER_RDI            0x01u   /* Received Data Available */
#define UART_IER_THRI           0x02u   /* Transmitter Holding Register Empty */
#define UART_IER_RLSI           0x04u   /* Receiver Line Status */
#define UART_IER_MSI            0x08u   /* Modem Status */
#define UART_IER_MASK           0x0Fu

/* IIR values and bits */
#define UART_IIR_NO_INT         0x01u   /* 1 = no interrupt pending */
#define UART_IIR_ID_MASK        0x0Eu
#define UART_IIR_MS             0x00u   /* Priority 4: Modem Status */
#define UART_IIR_THRE           0x02u   /* Priority 3: THR Empty */
#define UART_IIR_RDA            0x04u   /* Priority 2: Received Data Available */
#define UART_IIR_RLS            0x06u   /* Priority 1: Receiver Line Status */
#define UART_IIR_CTI            0x0Cu   /* Priority 2b: Character Timeout Indication */
#define UART_IIR_FIFO_EN        0xC0u   /* Bits 7:6 set when FCR bit 0 = 1 */

/* FCR bits */
#define UART_FCR_ENABLE         0x01u
#define UART_FCR_CLEAR_RX       0x02u
#define UART_FCR_CLEAR_TX       0x04u
#define UART_FCR_DMA_SELECT     0x08u
#define UART_FCR_TRIGGER_MASK   0xC0u
#define UART_FCR_TRIGGER_1      0x00u
#define UART_FCR_TRIGGER_4      0x40u
#define UART_FCR_TRIGGER_8      0x80u
#define UART_FCR_TRIGGER_14     0xC0u

/* LCR bits */
#define UART_LCR_WLEN_MASK      0x03u
#define UART_LCR_STOP           0x04u   /* 0 = 1 stop bit, 1 = 1.5 (5-bit) or 2 stop bits */
#define UART_LCR_PARITY_EN      0x08u
#define UART_LCR_EVEN_PARITY    0x10u
#define UART_LCR_STICK_PARITY   0x20u
#define UART_LCR_BREAK          0x40u
#define UART_LCR_DLAB           0x80u

/* MCR bits */
#define UART_MCR_DTR            0x01u
#define UART_MCR_RTS            0x02u
#define UART_MCR_OUT1           0x04u
#define UART_MCR_OUT2           0x08u   /* Gates IRQ output to PC PIC */
#define UART_MCR_LOOP           0x10u
#define UART_MCR_MASK           0x1Fu

/* LSR bits */
#define UART_LSR_DR             0x01u   /* Data Ready */
#define UART_LSR_OE             0x02u   /* Overrun Error */
#define UART_LSR_PE             0x04u   /* Parity Error */
#define UART_LSR_FE             0x08u   /* Framing Error */
#define UART_LSR_BI             0x10u   /* Break Interrupt */
#define UART_LSR_THRE           0x20u   /* Transmitter Holding Register Empty */
#define UART_LSR_TEMT           0x40u   /* Transmitter Empty */
#define UART_LSR_FIFOERR        0x80u   /* Error in RX FIFO (PE/FE/BI) */

/* Per-byte RX FIFO error flags (aligned with LSR PE/FE/BI bits) */
#define UART_RXERR_PE           UART_LSR_PE
#define UART_RXERR_FE           UART_LSR_FE
#define UART_RXERR_BI           UART_LSR_BI
#define UART_RXERR_MASK         (UART_LSR_PE | UART_LSR_FE | UART_LSR_BI)

/* MSR bits */
#define UART_MSR_DCTS           0x01u
#define UART_MSR_DDSR           0x02u
#define UART_MSR_TERI           0x04u
#define UART_MSR_DDCD           0x08u
#define UART_MSR_DELTA_MASK     0x0Fu
#define UART_MSR_CTS            0x10u
#define UART_MSR_DSR            0x20u
#define UART_MSR_RI             0x40u
#define UART_MSR_DCD            0x80u
#define UART_MSR_STATE_MASK     0xF0u

/* Status / error return codes */
#define UART_OK                 0
#define UART_ERR_INSTANCE       (-1)
#define UART_ERR_EMPTY          (-2)
#define UART_ERR_FULL           (-3)
#define UART_ERR_BAD_PARAM      (-4)

/* ---- Static state ---- */

typedef struct {
    BYTE  rx_data[UART_FIFO_DEPTH];
    BYTE  rx_err[UART_FIFO_DEPTH];
    BYTE  rx_head;
    BYTE  rx_tail;
    BYTE  rx_count;

    BYTE  tx_data[UART_FIFO_DEPTH];
    BYTE  tx_head;
    BYTE  tx_tail;
    BYTE  tx_count;

    BYTE  rbr_hold;
    BYTE  rbr_err_hold;
    BYTE  dll;
    BYTE  dlm;
    BYTE  ier;
    BYTE  fcr;
    BYTE  lcr;
    BYTE  mcr;
    BYTE  lsr;
    BYTE  msr;
    BYTE  scr;

    /* External modem status pins (bits 4..7 matching MSR layout) */
    BYTE  ext_modem;
    /* Effective last sampled modem state (used to compute MSR deltas) */
    BYTE  prev_modem;

    /* Internal interrupt latches */
    BYTE  thre_ip;
    BYTE  cti_ip;
    BYTE  rls_ip;
    BYTE  ms_ip;
    BYTE  last_iir;
    BYTE  pad;

    /* Counters for diagnostics */
    DWORD rx_total;
    DWORD tx_total;
    DWORD overrun_count;
} Uart16550State;

static Uart16550State g_uart[UART_MAX_INSTANCES];

/* ---- Internal helpers ---- */

INTERNAL void uart_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL BYTE uart_valid_inst(DWORD inst) {
    return (inst < UART_MAX_INSTANCES) ? 1u : 0u;
}

INTERNAL BYTE uart_fifo_enabled(const Uart16550State *u) {
    return (u->fcr & UART_FCR_ENABLE) ? 1u : 0u;
}

INTERNAL BYTE uart_rx_trigger_level(const Uart16550State *u) {
    if (!uart_fifo_enabled(u)) {
        return 1u;
    }
    switch (u->fcr & UART_FCR_TRIGGER_MASK) {
        case UART_FCR_TRIGGER_1:  return 1u;
        case UART_FCR_TRIGGER_4:  return 4u;
        case UART_FCR_TRIGGER_8:  return 8u;
        case UART_FCR_TRIGGER_14: return 14u;
        default:                  return 1u;
    }
}

INTERNAL BYTE uart_word_mask(const Uart16550State *u) {
    switch (u->lcr & UART_LCR_WLEN_MASK) {
        case 0u: return 0x1Fu;  /* 5 bits */
        case 1u: return 0x3Fu;  /* 6 bits */
        case 2u: return 0x7Fu;  /* 7 bits */
        default: return 0xFFu;  /* 8 bits */
    }
}

INTERNAL BYTE uart_effective_modem(const Uart16550State *u) {
    BYTE m;
    if (u->mcr & UART_MCR_LOOP) {
        /*
         * NS16550A loopback modem routing:
         *   MCR.RTS (bit 1) -> MSR.CTS (bit 4)
         *   MCR.DTR (bit 0) -> MSR.DSR (bit 5)
         *   MCR.OUT1(bit 2) -> MSR.RI  (bit 6)
         *   MCR.OUT2(bit 3) -> MSR.DCD (bit 7)
         */
        m = 0u;
        if (u->mcr & UART_MCR_RTS)  { m |= UART_MSR_CTS; }
        if (u->mcr & UART_MCR_DTR)  { m |= UART_MSR_DSR; }
        if (u->mcr & UART_MCR_OUT1) { m |= UART_MSR_RI;  }
        if (u->mcr & UART_MCR_OUT2) { m |= UART_MSR_DCD; }
        return m;
    }
    return (BYTE)(u->ext_modem & UART_MSR_STATE_MASK);
}

INTERNAL void uart_update_modem_status(Uart16550State *u) {
    BYTE cur = uart_effective_modem(u);
    BYTE prev = u->prev_modem;
    BYTE diff = (BYTE)(cur ^ prev);
    BYTE deltas = 0u;

    if (diff & UART_MSR_CTS) { deltas |= UART_MSR_DCTS; }
    if (diff & UART_MSR_DSR) { deltas |= UART_MSR_DDSR; }
    /* TERI latches only on trailing edge of RI (1 -> 0). */
    if ((prev & UART_MSR_RI) && !(cur & UART_MSR_RI)) {
        deltas |= UART_MSR_TERI;
    }
    if (diff & UART_MSR_DCD) { deltas |= UART_MSR_DDCD; }

    if (deltas != 0u) {
        u->msr = (BYTE)((u->msr & UART_MSR_DELTA_MASK) | deltas | cur);
        u->ms_ip = 1u;
    } else {
        u->msr = (BYTE)((u->msr & UART_MSR_DELTA_MASK) | cur);
    }
    u->prev_modem = cur;
}

INTERNAL void uart_clear_rx_fifo(Uart16550State *u) {
    u->rx_head = 0u;
    u->rx_tail = 0u;
    u->rx_count = 0u;
    u->cti_ip = 0u;
    u->rls_ip = 0u;
    u->lsr &= (BYTE)~(UART_LSR_DR | UART_LSR_OE | UART_LSR_PE |
                      UART_LSR_FE | UART_LSR_BI | UART_LSR_FIFOERR);
}

INTERNAL void uart_clear_tx_fifo(Uart16550State *u) {
    u->tx_head = 0u;
    u->tx_tail = 0u;
    u->tx_count = 0u;
    u->lsr |= (BYTE)(UART_LSR_THRE | UART_LSR_TEMT);
    u->thre_ip = 1u;
}

INTERNAL void uart_refresh_rx_lsr(Uart16550State *u) {
    BYTE i;
    BYTE idx;
    BYTE any_fifo_err = 0u;

    if (u->rx_count > 0u) {
        u->lsr |= UART_LSR_DR;
    } else {
        u->lsr &= (BYTE)~UART_LSR_DR;
        u->cti_ip = 0u;
    }

    if (uart_fifo_enabled(u)) {
        /* Update PE/FE/BI from head of FIFO and FIFOERR if any byte has error. */
        u->lsr &= (BYTE)~(UART_LSR_PE | UART_LSR_FE | UART_LSR_BI | UART_LSR_FIFOERR);
        if (u->rx_count > 0u) {
            BYTE head_err = (BYTE)(u->rx_err[u->rx_head] & UART_RXERR_MASK);
            u->lsr |= head_err;
            for (i = 0u; i < u->rx_count; i++) {
                idx = (BYTE)((u->rx_head + i) & (UART_FIFO_DEPTH - 1u));
                if (u->rx_err[idx] & UART_RXERR_MASK) {
                    any_fifo_err = 1u;
                    break;
                }
            }
            if (any_fifo_err) {
                u->lsr |= UART_LSR_FIFOERR;
            }
        }
    } else {
        u->lsr &= (BYTE)~UART_LSR_FIFOERR;
    }
}

INTERNAL BYTE uart_compute_iir(const Uart16550State *u) {
    BYTE fifo_bits = uart_fifo_enabled(u) ? UART_IIR_FIFO_EN : 0u;
    BYTE id = UART_IIR_NO_INT;

    /*
     * NS16550A interrupt priority:
     *   1. Receiver Line Status (OE, PE, FE, BI)   -> 0x06
     *   2. Received Data Available (count >= trig) -> 0x04
     *   2b. Character Timeout Indication (FIFO)    -> 0x0C
     *   3. Transmitter Holding Register Empty      -> 0x02
     *   4. Modem Status (DCTS, DDSR, TERI, DDCD)   -> 0x00
     */
    if ((u->ier & UART_IER_RLSI) &&
        (u->rls_ip || (u->lsr & (UART_LSR_OE | UART_LSR_PE | UART_LSR_FE | UART_LSR_BI)))) {
        id = UART_IIR_RLS;
    } else if ((u->ier & UART_IER_RDI) &&
               (u->rx_count >= uart_rx_trigger_level(u))) {
        id = UART_IIR_RDA;
    } else if ((u->ier & UART_IER_RDI) && uart_fifo_enabled(u) &&
               u->cti_ip && (u->rx_count > 0u)) {
        id = UART_IIR_CTI;
    } else if ((u->ier & UART_IER_THRI) && u->thre_ip &&
               (u->lsr & UART_LSR_THRE)) {
        id = UART_IIR_THRE;
    } else if ((u->ier & UART_IER_MSI) &&
               (u->ms_ip || (u->msr & UART_MSR_DELTA_MASK))) {
        id = UART_IIR_MS;
    }

    return (BYTE)(fifo_bits | id);
}

INTERNAL void uart_push_rx_internal(Uart16550State *u, BYTE val, BYTE err_flags) {
    BYTE clean_val = (BYTE)(val & uart_word_mask(u));
    BYTE clean_err = (BYTE)(err_flags & UART_RXERR_MASK);

    if (uart_fifo_enabled(u)) {
        if (u->rx_count >= UART_FIFO_DEPTH) {
            /* RX FIFO full: discard incoming byte and raise OE. */
            u->lsr |= UART_LSR_OE;
            u->rls_ip = 1u;
            u->overrun_count++;
            return;
        }
        u->rx_data[u->rx_tail] = clean_val;
        u->rx_err[u->rx_tail] = clean_err;
        u->rx_tail = (BYTE)((u->rx_tail + 1u) & (UART_FIFO_DEPTH - 1u));
        u->rx_count++;
        if (clean_err != 0u) {
            u->rls_ip = 1u;
        }
        u->rx_total++;
        uart_refresh_rx_lsr(u);
    } else {
        /* 16450 non-FIFO mode: 1-byte holding buffer. */
        if (u->rx_count >= 1u) {
            u->lsr |= UART_LSR_OE;
            u->rls_ip = 1u;
            u->overrun_count++;
        }
        u->rbr_hold = clean_val;
        u->rbr_err_hold = clean_err;
        u->rx_count = 1u;
        u->rx_data[0] = clean_val;
        u->rx_err[0] = clean_err;
        u->rx_head = 0u;
        u->rx_tail = 1u;
        u->lsr &= (BYTE)~(UART_LSR_PE | UART_LSR_FE | UART_LSR_BI | UART_LSR_FIFOERR);
        u->lsr |= (BYTE)(UART_LSR_DR | clean_err);
        if (clean_err != 0u) {
            u->rls_ip = 1u;
        }
        u->rx_total++;
    }
}

INTERNAL void uart_push_tx_internal(Uart16550State *u, BYTE val) {
    BYTE clean_val = (BYTE)(val & uart_word_mask(u));

    if (u->mcr & UART_MCR_LOOP) {
        /*
         * In loopback mode, THR writes route directly to the RX path.
         * THRE and TEMT remain asserted in polled loopback operation.
         */
        u->tx_total++;
        uart_push_rx_internal(u, clean_val, 0u);
        u->lsr |= (BYTE)(UART_LSR_THRE | UART_LSR_TEMT);
        u->thre_ip = 1u;
        return;
    }

    if (uart_fifo_enabled(u)) {
        if (u->tx_count < UART_FIFO_DEPTH) {
            u->tx_data[u->tx_tail] = clean_val;
            u->tx_tail = (BYTE)((u->tx_tail + 1u) & (UART_FIFO_DEPTH - 1u));
            u->tx_count++;
            u->tx_total++;
        }
        /* THRE stays cleared while TX FIFO is non-empty. */
        u->lsr &= (BYTE)~(UART_LSR_THRE | UART_LSR_TEMT);
        u->thre_ip = 0u;
    } else {
        /* Non-FIFO mode: 1-byte THR. */
        u->tx_data[0] = clean_val;
        u->tx_head = 0u;
        u->tx_tail = 1u;
        u->tx_count = 1u;
        u->tx_total++;
        u->lsr &= (BYTE)~(UART_LSR_THRE | UART_LSR_TEMT);
        u->thre_ip = 0u;
    }
}

INTERNAL BYTE uart_read_rbr_internal(Uart16550State *u) {
    BYTE val = 0u;

    if (uart_fifo_enabled(u)) {
        if (u->rx_count > 0u) {
            val = u->rx_data[u->rx_head];
            u->rx_head = (BYTE)((u->rx_head + 1u) & (UART_FIFO_DEPTH - 1u));
            u->rx_count--;
            u->cti_ip = 0u;
        }
        uart_refresh_rx_lsr(u);
    } else {
        if (u->rx_count > 0u) {
            val = u->rbr_hold;
            u->rx_count = 0u;
            u->rx_head = 0u;
            u->rx_tail = 0u;
        } else {
            val = u->rbr_hold;
        }
        u->lsr &= (BYTE)~UART_LSR_DR;
    }
    return val;
}

INTERNAL void uart_reset_internal(Uart16550State *u) {
    uart_zero_bytes((BYTE *)u, (DWORD)sizeof(*u));
    /* Standard NS16550A reset defaults. */
    u->dll = 0x01u; /* Divisor = 1 (115200 baud) */
    u->dlm = 0x00u;
    u->ier = 0x00u;
    u->fcr = 0x00u;
    u->lcr = 0x00u;
    u->mcr = 0x00u;
    u->lsr = (BYTE)(UART_LSR_THRE | UART_LSR_TEMT);
    u->msr = 0x00u;
    u->scr = 0x00u;
    u->ext_modem = 0x00u;
    u->prev_modem = 0x00u;
    u->thre_ip = 1u;
    u->cti_ip = 0u;
    u->rls_ip = 0u;
    u->ms_ip = 0u;
    u->last_iir = UART_IIR_NO_INT;
}

INTERNAL DWORD uart_calc_baud_from_divisor(DWORD base_baud, DWORD divisor) {
    if (divisor == 0u) {
        return 0u;
    }
    return base_baud / divisor;
}

/* ---- Exported API (multi-instance) ---- */

WASM_EXPORT DWORD uart_get_version(void) {
    return UART_MODULE_VERSION;
}

WASM_EXPORT INT32 uart_init(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return UART_ERR_INSTANCE;
    }
    uart_reset_internal(&g_uart[inst]);
    return UART_OK;
}

WASM_EXPORT INT32 uart_reset(DWORD inst) {
    return uart_init(inst);
}

WASM_EXPORT BYTE uart_reg_read(DWORD inst, BYTE reg) {
    Uart16550State *u;
    BYTE dlab;
    BYTE off;
    BYTE val;

    if (!uart_valid_inst(inst)) {
        return 0xFFu;
    }
    u = &g_uart[inst];
    off = (BYTE)(reg & 0x07u);
    dlab = (BYTE)((u->lcr & UART_LCR_DLAB) ? 1u : 0u);

    switch (off) {
        case UART_REG_RBR:
            if (dlab) {
                return u->dll;
            }
            return uart_read_rbr_internal(u);

        case UART_REG_IER:
            if (dlab) {
                return u->dlm;
            }
            return u->ier;

        case UART_REG_IIR:
            val = uart_compute_iir(u);
            u->last_iir = val;
            /*
             * Reading IIR acknowledges and clears the THRE interrupt
             * if THRE was the source reported.
             */
            if ((val & UART_IIR_ID_MASK) == UART_IIR_THRE && !(val & UART_IIR_NO_INT)) {
                u->thre_ip = 0u;
            }
            return val;

        case UART_REG_LCR:
            return u->lcr;

        case UART_REG_MCR:
            return u->mcr;

        case UART_REG_LSR:
            val = u->lsr;
            /* Reading LSR clears OE, PE, FE, BI and RLS interrupt latch. */
            u->lsr &= (BYTE)~(UART_LSR_OE | UART_LSR_PE | UART_LSR_FE | UART_LSR_BI);
            u->rls_ip = 0u;
            return val;

        case UART_REG_MSR:
            uart_update_modem_status(u);
            val = u->msr;
            /* Reading MSR clears delta bits (0..3) and MS interrupt latch. */
            u->msr &= UART_MSR_STATE_MASK;
            u->ms_ip = 0u;
            return val;

        case UART_REG_SCR:
            return u->scr;

        default:
            return 0xFFu;
    }
}

WASM_EXPORT void uart_reg_write(DWORD inst, BYTE reg, BYTE value) {
    Uart16550State *u;
    BYTE dlab;
    BYTE off;
    BYTE old_fifo_en;
    BYTE new_fifo_en;

    if (!uart_valid_inst(inst)) {
        return;
    }
    u = &g_uart[inst];
    off = (BYTE)(reg & 0x07u);
    dlab = (BYTE)((u->lcr & UART_LCR_DLAB) ? 1u : 0u);

    switch (off) {
        case UART_REG_THR:
            if (dlab) {
                u->dll = value;
            } else {
                uart_push_tx_internal(u, value);
            }
            break;

        case UART_REG_IER:
            if (dlab) {
                u->dlm = value;
            } else {
                BYTE prev_ier = u->ier;
                u->ier = (BYTE)(value & UART_IER_MASK);
                /*
                 * Enabling THRI while THR is empty re-arms THRE interrupt
                 * pending (NS16550A edge/level quirk relied on by DOS/NT).
                 */
                if ((!(prev_ier & UART_IER_THRI)) && (u->ier & UART_IER_THRI) &&
                    (u->lsr & UART_LSR_THRE)) {
                    u->thre_ip = 1u;
                }
            }
            break;

        case UART_REG_FCR:
            old_fifo_en = uart_fifo_enabled(u);
            new_fifo_en = (value & UART_FCR_ENABLE) ? 1u : 0u;
            if (!new_fifo_en) {
                /* Disabling FIFO clears both FIFOs and resets trigger bits. */
                u->fcr = 0u;
                uart_clear_rx_fifo(u);
                uart_clear_tx_fifo(u);
            } else {
                u->fcr = (BYTE)(value & (UART_FCR_ENABLE | UART_FCR_DMA_SELECT |
                                         UART_FCR_TRIGGER_MASK));
                /* Toggling from disabled to enabled clears both FIFOs. */
                if (!old_fifo_en) {
                    uart_clear_rx_fifo(u);
                    uart_clear_tx_fifo(u);
                } else {
                    if (value & UART_FCR_CLEAR_RX) {
                        uart_clear_rx_fifo(u);
                    }
                    if (value & UART_FCR_CLEAR_TX) {
                        uart_clear_tx_fifo(u);
                    }
                }
            }
            break;

        case UART_REG_LCR:
            u->lcr = value;
            break;

        case UART_REG_MCR:
            u->mcr = (BYTE)(value & UART_MCR_MASK);
            uart_update_modem_status(u);
            break;

        case UART_REG_LSR:
            /* LSR is read-only on NS16550A. */
            break;

        case UART_REG_MSR:
            /* MSR is read-only on NS16550A. */
            break;

        case UART_REG_SCR:
            u->scr = value;
            break;

        default:
            break;
    }
}

/* ---- Host-side FIFO & line controls ---- */

WASM_EXPORT INT32 uart_rx_push(DWORD inst, BYTE value, BYTE err_flags) {
    Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return UART_ERR_INSTANCE;
    }
    u = &g_uart[inst];
    if (uart_fifo_enabled(u) && u->rx_count >= UART_FIFO_DEPTH) {
        uart_push_rx_internal(u, value, err_flags);
        return UART_ERR_FULL;
    }
    uart_push_rx_internal(u, value, err_flags);
    return UART_OK;
}

WASM_EXPORT INT32 uart_rx_push_buf(DWORD inst, const BYTE *src, DWORD len) {
    Uart16550State *u;
    DWORD i;
    DWORD pushed = 0u;
    if (!uart_valid_inst(inst) || src == (const BYTE *)0) {
        return UART_ERR_BAD_PARAM;
    }
    u = &g_uart[inst];
    for (i = 0u; i < len; i++) {
        if (uart_fifo_enabled(u) && u->rx_count >= UART_FIFO_DEPTH) {
            break;
        }
        uart_push_rx_internal(u, src[i], 0u);
        pushed++;
    }
    return (INT32)pushed;
}

WASM_EXPORT INT32 uart_tx_pop(DWORD inst) {
    Uart16550State *u;
    BYTE val;
    if (!uart_valid_inst(inst)) {
        return UART_ERR_INSTANCE;
    }
    u = &g_uart[inst];
    if (u->tx_count == 0u) {
        return UART_ERR_EMPTY;
    }
    if (uart_fifo_enabled(u)) {
        val = u->tx_data[u->tx_head];
        u->tx_head = (BYTE)((u->tx_head + 1u) & (UART_FIFO_DEPTH - 1u));
        u->tx_count--;
    } else {
        val = u->tx_data[0];
        u->tx_head = 0u;
        u->tx_tail = 0u;
        u->tx_count = 0u;
    }
    if (u->tx_count == 0u) {
        u->lsr |= (BYTE)(UART_LSR_THRE | UART_LSR_TEMT);
        u->thre_ip = 1u;
    }
    return (INT32)val;
}

WASM_EXPORT INT32 uart_tx_pop_buf(DWORD inst, BYTE *dst, DWORD max_len) {
    Uart16550State *u;
    DWORD count = 0u;
    INT32 ch;
    if (!uart_valid_inst(inst) || dst == (BYTE *)0) {
        return UART_ERR_BAD_PARAM;
    }
    u = &g_uart[inst];
    while (count < max_len && u->tx_count > 0u) {
        ch = uart_tx_pop(inst);
        if (ch < 0) {
            break;
        }
        dst[count++] = (BYTE)ch;
    }
    return (INT32)count;
}

WASM_EXPORT void uart_set_modem_inputs(DWORD inst, BYTE cts, BYTE dsr, BYTE ri, BYTE dcd) {
    Uart16550State *u;
    BYTE ext = 0u;
    if (!uart_valid_inst(inst)) {
        return;
    }
    u = &g_uart[inst];
    if (cts) { ext |= UART_MSR_CTS; }
    if (dsr) { ext |= UART_MSR_DSR; }
    if (ri)  { ext |= UART_MSR_RI;  }
    if (dcd) { ext |= UART_MSR_DCD; }
    u->ext_modem = ext;
    uart_update_modem_status(u);
}

WASM_EXPORT void uart_trigger_cti(DWORD inst) {
    Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return;
    }
    u = &g_uart[inst];
    if (uart_fifo_enabled(u) && u->rx_count > 0u) {
        u->cti_ip = 1u;
    }
}

/* ---- IRQ & status queries ---- */

WASM_EXPORT BYTE uart_get_iir_peek(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return UART_IIR_NO_INT;
    }
    return uart_compute_iir(&g_uart[inst]);
}

WASM_EXPORT BYTE uart_irq_pending(DWORD inst) {
    Uart16550State *u;
    BYTE iir;
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    u = &g_uart[inst];
    iir = uart_compute_iir(u);
    return (iir & UART_IIR_NO_INT) ? 0u : 1u;
}

WASM_EXPORT BYTE uart_irq_line(DWORD inst) {
    Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    u = &g_uart[inst];
    /* On PC hardware, MCR.OUT2 gates the UART IRQ line to the 8259 PIC. */
    if (!(u->mcr & UART_MCR_OUT2)) {
        return 0u;
    }
    return uart_irq_pending(inst);
}

WASM_EXPORT BYTE uart_rx_count(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return g_uart[inst].rx_count;
}

WASM_EXPORT BYTE uart_tx_count(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return g_uart[inst].tx_count;
}

WASM_EXPORT BYTE uart_get_rx_trigger(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return uart_rx_trigger_level(&g_uart[inst]);
}

WASM_EXPORT BYTE uart_is_fifo_enabled(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return uart_fifo_enabled(&g_uart[inst]);
}

WASM_EXPORT BYTE uart_is_loopback(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return (g_uart[inst].mcr & UART_MCR_LOOP) ? 1u : 0u;
}

WASM_EXPORT DWORD uart_get_rx_total(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return g_uart[inst].rx_total;
}

WASM_EXPORT DWORD uart_get_tx_total(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return g_uart[inst].tx_total;
}

WASM_EXPORT DWORD uart_get_overrun_count(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return g_uart[inst].overrun_count;
}

/* ---- Baud rate & line format helpers ---- */

WASM_EXPORT WORD uart_get_divisor(DWORD inst) {
    const Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    u = &g_uart[inst];
    return (WORD)(((WORD)u->dlm << 8) | (WORD)u->dll);
}

WASM_EXPORT void uart_set_divisor(DWORD inst, WORD divisor) {
    Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return;
    }
    u = &g_uart[inst];
    u->dll = (BYTE)(divisor & 0xFFu);
    u->dlm = (BYTE)((divisor >> 8) & 0xFFu);
}

WASM_EXPORT DWORD uart_calc_baud(WORD divisor) {
    return uart_calc_baud_from_divisor(UART_BASE_BAUD, (DWORD)divisor);
}

WASM_EXPORT WORD uart_calc_divisor(DWORD baud) {
    DWORD div;
    if (baud == 0u) {
        return 0u;
    }
    div = (UART_BASE_BAUD + (baud / 2u)) / baud;
    if (div == 0u) {
        return 1u;
    }
    if (div > 0xFFFFu) {
        return 0xFFFFu;
    }
    return (WORD)div;
}

WASM_EXPORT DWORD uart_get_baud(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return uart_calc_baud(uart_get_divisor(inst));
}

WASM_EXPORT BYTE uart_get_data_bits(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return (BYTE)(5u + (g_uart[inst].lcr & UART_LCR_WLEN_MASK));
}

/*
 * Returns stop bits encoded in half-bits:
 *   2 = 1 stop bit
 *   3 = 1.5 stop bits (5 data bits with LCR.STOP=1)
 *   4 = 2 stop bits (6/7/8 data bits with LCR.STOP=1)
 */
WASM_EXPORT BYTE uart_get_stop_half_bits(DWORD inst) {
    const Uart16550State *u;
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    u = &g_uart[inst];
    if (!(u->lcr & UART_LCR_STOP)) {
        return 2u;
    }
    return ((u->lcr & UART_LCR_WLEN_MASK) == 0u) ? 3u : 4u;
}

/*
 * Returns parity mode:
 *   0 = None
 *   1 = Odd
 *   2 = Even
 *   3 = Mark (stick 1)
 *   4 = Space (stick 0)
 */
WASM_EXPORT BYTE uart_get_parity_mode(DWORD inst) {
    BYTE lcr;
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    lcr = g_uart[inst].lcr;
    if (!(lcr & UART_LCR_PARITY_EN)) {
        return 0u;
    }
    if (lcr & UART_LCR_STICK_PARITY) {
        return (lcr & UART_LCR_EVEN_PARITY) ? 4u : 3u;
    }
    return (lcr & UART_LCR_EVEN_PARITY) ? 2u : 1u;
}

WASM_EXPORT BYTE uart_is_break(DWORD inst) {
    if (!uart_valid_inst(inst)) {
        return 0u;
    }
    return (g_uart[inst].lcr & UART_LCR_BREAK) ? 1u : 0u;
}

WASM_EXPORT DWORD uart_get_com_base_port(DWORD inst) {
    switch (inst) {
        case 0u: return UART_COM1_PORT;
        case 1u: return UART_COM2_PORT;
        case 2u: return UART_COM3_PORT;
        case 3u: return UART_COM4_PORT;
        default: return 0u;
    }
}
