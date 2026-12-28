/*
 * NT 5.1 (Windows XP SP1) SoftPC Comms Subsystem core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/comms/com.c:
 *       ADAPTER_STATE (tx_buffer, rx_buffer, divisor_latch, int_enable_reg,
 *         int_id_reg, fifo_control_reg, line_control_reg, modem_control_reg,
 *         line_status_reg, modem_status_reg, scratch, loopback_state,
 *         rx_fifo[FIFO_BUFFER_SIZE], rx_fifo_write_counter,
 *         rx_fifo_read_counter, fifo_trigger_counter,
 *         fifo_timeout_interrupt_state, interrupt pending flags).
 *       level_to_counter[4] = { 1, 4, 8, 14 }.
 *       selectBits[4] = { 0x1f, 0x3f, 0x7f, 0xff }.
 *       generate_iir(): priority RLS_INT (3) > RDA_INT (2) > FIFO_INT (6) >
 *         THRE_INT (1) > MS_INT (0), else no_int_pending = 1.
 *       set_loopback(): MCR bit 4 wires TX->RX and MCR outputs (RTS/DTR/OUT1/
 *         OUT2) into MSR inputs (CTS/DSR/RI/DCD).
 *       recv_char_from_fifo(): dequeue data+error, propagate error bits to LSR.
 *       RS232_FIFO write: enable toggle clears FIFO; rx_reset clears RX FIFO;
 *         sets trigger level from level_to_counter and IIR fifo_enabled bits.
 *   - base/mvdm/softpc.new/base/inc/rs232.h:
 *       RLS_INT (3), RDA_INT (2), THRE_INT (1), MS_INT (0), FIFO_INT (6).
 *       COM1..COM4 indices (0..3), FIFORXDATA { data, error }.
 *       adapter_for_port(port) decode macro.
 *   - base/mvdm/softpc.new/base/comms/rs232_io.c:
 *       divisors[9] = { 1047, 768, 384, 192, 96, 48, 24, 12, 6 }.
 *   - base/mvdm/softpc.new/base/inc/ios.h:
 *       RS232_COM1_PORT_START (0x3F8), RS232_COM2_PORT_START (0x2F8),
 *       RS232_COM3_PORT_START (0x3E8), RS232_COM4_PORT_START (0x2E8).
 *       LPT ports: 0x378, 0x278, 0x3BC (note ios.h maps LPT1=0x3BC, LPT2=0x378,
 *       LPT3=0x278; standard PC BIOS order exposes LPT1=0x378, LPT2=0x278,
 *       LPT3=0x3BC, so lookup supports both).
 *   - base/mvdm/softpc.new/base/comms/printer.c:
 *       DATA_OFFSET (0), STATUS_OFFSET (1), CONTROL_OFFSET (2).
 *       PRINTER_BIT_MASK (0x03), STATUS_REG_MASK (0x07), CONTROL_REG_MASK (0xE0).
 *       Status bits: NOTBUSY (0x80), ACK (0x40), PEND (0x20), SELECT (0x10),
 *         ERROR (0x08).
 *       Control bits: IRQ (0x10), SELECT_IN (0x08), INIT_P (0x04),
 *         AUTO_FEED (0x02), STROBE (0x01).
 *       State machine: STATE_READY (0) -> STATE_OUT (1) -> STATE_OUTA (2) ->
 *         STATE_READY (0) with ACK pulse on status reads.
 *   - base/mvdm/softpc.new/base/comms/prt_scrn.c:
 *       Placeholder in XP SP1 (moved to pure x86 implementation in bios4.rom).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static state buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- UART / COM constants (rs232.h, com.c, ios.h) ---- */

#define SPCOMMS_NUM_COM_PORTS       4u
#define SPCOMMS_NUM_LPT_PORTS       3u
#define SPCOMMS_FIFO_SIZE           16u

/* Standard 8250/16550 register offsets */
#define UART_REG_RBR_THR_DLL        0u
#define UART_REG_IER_DLM            1u
#define UART_REG_IIR_FCR            2u
#define UART_REG_LCR                3u
#define UART_REG_MCR                4u
#define UART_REG_LSR                5u
#define UART_REG_MSR                6u
#define UART_REG_SCR                7u

/* Line Control Register (LCR) bits */
#define UART_LCR_DLAB               0x80u
#define UART_LCR_BREAK              0x40u
#define UART_LCR_WLS_MASK           0x03u

/* Modem Control Register (MCR) bits */
#define UART_MCR_DTR                0x01u
#define UART_MCR_RTS                0x02u
#define UART_MCR_OUT1               0x04u
#define UART_MCR_OUT2               0x08u
#define UART_MCR_LOOP               0x10u

/* Line Status Register (LSR) bits */
#define UART_LSR_DR                 0x01u
#define UART_LSR_OE                 0x02u
#define UART_LSR_PE                 0x04u
#define UART_LSR_FE                 0x08u
#define UART_LSR_BI                 0x10u
#define UART_LSR_THRE               0x20u
#define UART_LSR_TEMT               0x40u
#define UART_LSR_FIFO_ERR           0x80u
#define UART_LSR_ERR_MASK           (UART_LSR_OE | UART_LSR_PE | UART_LSR_FE | UART_LSR_BI)

/* Modem Status Register (MSR) bits */
#define UART_MSR_DCTS               0x01u
#define UART_MSR_DDSR               0x02u
#define UART_MSR_TERI               0x04u
#define UART_MSR_DDCD               0x08u
#define UART_MSR_CTS                0x10u
#define UART_MSR_DSR                0x20u
#define UART_MSR_RI                 0x40u
#define UART_MSR_DCD                0x80u

/* Interrupt Enable Register (IER) bits */
#define UART_IER_RDA                0x01u
#define UART_IER_THRE               0x02u
#define UART_IER_RLS                0x04u
#define UART_IER_MS                 0x08u

/* FIFO Control Register (FCR) bits */
#define UART_FCR_ENABLE             0x01u
#define UART_FCR_RX_RESET           0x02u
#define UART_FCR_TX_RESET           0x04u
#define UART_FCR_TRIGGER_SHIFT      6u
#define UART_FCR_TRIGGER_MASK       0x03u

/* IIR interrupt ID codes from rs232.h */
#define SPCOMMS_RLS_INT             3u /* receiver line status interrupt ID */
#define SPCOMMS_RDA_INT             2u /* data available interrupt ID */
#define SPCOMMS_FIFO_INT            6u /* fifo rda time out interrupt ID (CTI) */
#define SPCOMMS_THRE_INT            1u /* tx holding register empty interrupt ID */
#define SPCOMMS_MS_INT              0u /* modem status interrupt ID */

/* COM1..COM4 base ports (ios.h) and standard PC IRQs */
#define RS232_COM1_PORT_START       0x3F8u
#define RS232_COM2_PORT_START       0x2F8u
#define RS232_COM3_PORT_START       0x3E8u
#define RS232_COM4_PORT_START       0x2E8u

/* ---- LPT constants (printer.c, ios.h) ---- */

#define LPT_DATA_OFFSET             0u
#define LPT_STATUS_OFFSET           1u
#define LPT_CONTROL_OFFSET          2u
#define LPT_PRINTER_BIT_MASK        0x03u

#define LPT_STATUS_REG_MASK         0x07u
#define LPT_CONTROL_REG_MASK        0xE0u

/* Status bits (printer.c) */
#define LPT_STAT_NOTBUSY            0x80u
#define LPT_STAT_ACK                0x40u
#define LPT_STAT_PEND               0x20u
#define LPT_STAT_SELECT             0x10u
#define LPT_STAT_ERROR              0x08u

/* Control bits (printer.c) */
#define LPT_CTRL_IRQ                0x10u
#define LPT_CTRL_SELECT_IN          0x08u
#define LPT_CTRL_INIT_P             0x04u
#define LPT_CTRL_AUTO_FEED          0x02u
#define LPT_CTRL_STROBE             0x01u

/* Printer state machine (printer.c) */
#define LPT_STATE_READY             0u
#define LPT_STATE_OUT               1u
#define LPT_STATE_OUTA              2u

/* ---- Tables from NT 5.1 source ---- */

/* com.c: level_to_counter[4] */
static const uint8_t g_level_to_counter[4] = { 1u, 4u, 8u, 14u };

/* com.c: selectBits[4] */
static const uint8_t g_select_bits[4] = { 0x1Fu, 0x3Fu, 0x7Fu, 0xFFu };

/* rs232_io.c: divisors[9] */
static const uint16_t g_bios_divisors[9] = {
    1047u, 768u, 384u, 192u, 96u, 48u, 24u, 12u, 6u
};

/* Standard COM1..COM4 base ports and IRQs */
static const uint16_t g_com_base_ports[SPCOMMS_NUM_COM_PORTS] = {
    RS232_COM1_PORT_START,
    RS232_COM2_PORT_START,
    RS232_COM3_PORT_START,
    RS232_COM4_PORT_START
};
static const uint8_t g_com_irqs[SPCOMMS_NUM_COM_PORTS] = { 4u, 3u, 4u, 3u };

/* Standard PC LPT1..LPT3 base ports: 0x378, 0x278, 0x3BC */
static const uint16_t g_lpt_base_ports[SPCOMMS_NUM_LPT_PORTS] = {
    0x378u, 0x278u, 0x3BCu
};

/* ---- State structures (all static, zero-initialized via byte loops) ---- */

typedef struct {
    uint8_t data;
    uint8_t error;
} fifo_rx_entry_t;

typedef struct {
    uint8_t rbr;
    uint8_t thr;
    uint8_t dll;
    uint8_t dlm;
    uint8_t ier;
    uint8_t iir;
    uint8_t fcr;
    uint8_t lcr;
    uint8_t mcr;
    uint8_t lsr;
    uint8_t msr;
    uint8_t scr;

    uint8_t loopback_state;
    uint8_t ext_msr; /* external modem status lines when not in loopback */
    uint8_t fifo_trigger_counter;

    fifo_rx_entry_t rx_fifo[SPCOMMS_FIFO_SIZE];
    uint8_t rx_head;
    uint8_t rx_tail;
    uint8_t rx_count;

    uint8_t tx_fifo[SPCOMMS_FIFO_SIZE];
    uint8_t tx_head;
    uint8_t tx_tail;
    uint8_t tx_count;

    uint8_t rls_int_pending;
    uint8_t rda_int_pending;
    uint8_t cti_int_pending;
    uint8_t thre_int_pending;
    uint8_t ms_int_pending;
} uart_state_t;

typedef struct {
    uint8_t data;
    uint8_t status;
    uint8_t control;
    uint8_t state;
    uint8_t ack_pulse_count;
} lpt_state_t;

static uart_state_t g_com[SPCOMMS_NUM_COM_PORTS];
static lpt_state_t g_lpt[SPCOMMS_NUM_LPT_PORTS];

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

/* ---- Internal UART helpers ---- */

static void uart_clear_rx_fifo(uart_state_t *u) {
    uint32_t i;
    for (i = 0u; i < SPCOMMS_FIFO_SIZE; i++) {
        u->rx_fifo[i].data = 0u;
        u->rx_fifo[i].error = 0u;
    }
    u->rx_head = 0u;
    u->rx_tail = 0u;
    u->rx_count = 0u;
    u->lsr &= (uint8_t)(~(UART_LSR_DR | UART_LSR_FIFO_ERR));
    u->rda_int_pending = 0u;
    u->cti_int_pending = 0u;
}

static void uart_clear_tx_fifo(uart_state_t *u) {
    uint32_t i;
    for (i = 0u; i < SPCOMMS_FIFO_SIZE; i++) {
        u->tx_fifo[i] = 0u;
    }
    u->tx_head = 0u;
    u->tx_tail = 0u;
    u->tx_count = 0u;
    u->lsr |= (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
}

static uint32_t uart_rx_fifo_has_error(const uart_state_t *u) {
    uint32_t i;
    uint8_t idx = u->rx_head;
    for (i = 0u; i < u->rx_count; i++) {
        if ((u->rx_fifo[idx].error & UART_LSR_ERR_MASK) != 0u) {
            return 1u;
        }
        idx = (uint8_t)((idx + 1u) & (SPCOMMS_FIFO_SIZE - 1u));
    }
    return 0u;
}

static void uart_update_iir(uart_state_t *u) {
    uint8_t fifo_bits = (u->fcr & UART_FCR_ENABLE) ? 0xC0u : 0x00u;

    /* Priority matches com.c generate_iir(): RLS > RDA > CTI (FIFO_INT) > THRE > MS */
    if (u->rls_int_pending && (u->ier & UART_IER_RLS)) {
        u->iir = (uint8_t)(fifo_bits | (SPCOMMS_RLS_INT << 1));
    } else if (u->rda_int_pending && (u->ier & UART_IER_RDA)) {
        u->iir = (uint8_t)(fifo_bits | (SPCOMMS_RDA_INT << 1));
    } else if (u->cti_int_pending && (u->ier & UART_IER_RDA)) {
        u->iir = (uint8_t)(fifo_bits | (SPCOMMS_FIFO_INT << 1));
    } else if (u->thre_int_pending && (u->ier & UART_IER_THRE)) {
        u->iir = (uint8_t)(fifo_bits | (SPCOMMS_THRE_INT << 1));
    } else if (u->ms_int_pending && (u->ier & UART_IER_MS)) {
        u->iir = (uint8_t)(fifo_bits | (SPCOMMS_MS_INT << 1));
    } else {
        u->iir = (uint8_t)(fifo_bits | 0x01u); /* no_int_pending = 1 */
    }
}

static void uart_apply_modem_lines(uart_state_t *u, uint8_t new_lines) {
    uint8_t old_lines = (uint8_t)(u->msr & 0xF0u);
    uint8_t delta = 0u;
    if ((old_lines ^ new_lines) & UART_MSR_CTS) {
        delta |= UART_MSR_DCTS;
    }
    if ((old_lines ^ new_lines) & UART_MSR_DSR) {
        delta |= UART_MSR_DDSR;
    }
    if (((old_lines & UART_MSR_RI) != 0u) && ((new_lines & UART_MSR_RI) == 0u)) {
        delta |= UART_MSR_TERI;
    }
    if ((old_lines ^ new_lines) & UART_MSR_DCD) {
        delta |= UART_MSR_DDCD;
    }
    u->msr = (uint8_t)((u->msr & 0x0Fu) | delta | (new_lines & 0xF0u));
    if ((delta != 0u) && (u->ier & UART_IER_MS)) {
        u->ms_int_pending = 1u;
    }
}

static void uart_update_loopback_msr(uart_state_t *u) {
    /* Standard 16550 / com.c loopback wiring:
     *   MCR.RTS (bit 1) -> MSR.CTS (bit 4)
     *   MCR.DTR (bit 0) -> MSR.DSR (bit 5)
     *   MCR.OUT1 (bit 2) -> MSR.RI  (bit 6)
     *   MCR.OUT2 (bit 3) -> MSR.DCD (bit 7)
     */
    uint8_t lines = 0u;
    if (u->mcr & UART_MCR_RTS) {
        lines |= UART_MSR_CTS;
    }
    if (u->mcr & UART_MCR_DTR) {
        lines |= UART_MSR_DSR;
    }
    if (u->mcr & UART_MCR_OUT1) {
        lines |= UART_MSR_RI;
    }
    if (u->mcr & UART_MCR_OUT2) {
        lines |= UART_MSR_DCD;
    }
    uart_apply_modem_lines(u, lines);
}

static void uart_rx_push_internal(uart_state_t *u, uint8_t ch, uint8_t err_bits) {
    uint8_t masked = (uint8_t)(ch & g_select_bits[u->lcr & UART_LCR_WLS_MASK]);
    uint8_t err = (uint8_t)(err_bits & UART_LSR_ERR_MASK);

    if (u->fcr & UART_FCR_ENABLE) {
        if (u->rx_count >= SPCOMMS_FIFO_SIZE) {
            u->lsr |= UART_LSR_OE;
            if (u->ier & UART_IER_RLS) {
                u->rls_int_pending = 1u;
            }
        } else {
            u->rx_fifo[u->rx_tail].data = masked;
            u->rx_fifo[u->rx_tail].error = err;
            u->rx_tail = (uint8_t)((u->rx_tail + 1u) & (SPCOMMS_FIFO_SIZE - 1u));
            u->rx_count++;
            if (err != 0u) {
                u->lsr |= UART_LSR_FIFO_ERR;
            }
        }
        u->lsr |= UART_LSR_DR;
        if (u->rx_count >= u->fifo_trigger_counter) {
            if (u->ier & UART_IER_RDA) {
                u->rda_int_pending = 1u;
            }
        }
    } else {
        if (u->lsr & UART_LSR_DR) {
            u->lsr |= UART_LSR_OE;
            if (u->ier & UART_IER_RLS) {
                u->rls_int_pending = 1u;
            }
        }
        u->rbr = masked;
        u->lsr |= (uint8_t)(UART_LSR_DR | err);
        if ((err != 0u) && (u->ier & UART_IER_RLS)) {
            u->rls_int_pending = 1u;
        }
        if (u->ier & UART_IER_RDA) {
            u->rda_int_pending = 1u;
        }
    }
    uart_update_iir(u);
}

static uint8_t uart_rx_pop_internal(uart_state_t *u) {
    uint8_t ch;
    if (u->fcr & UART_FCR_ENABLE) {
        if (u->rx_count == 0u) {
            u->lsr &= (uint8_t)(~(UART_LSR_DR | UART_LSR_FIFO_ERR));
            u->rda_int_pending = 0u;
            u->cti_int_pending = 0u;
            uart_update_iir(u);
            return 0u;
        }
        ch = u->rx_fifo[u->rx_head].data;
        uint8_t err = u->rx_fifo[u->rx_head].error;
        u->rx_head = (uint8_t)((u->rx_head + 1u) & (SPCOMMS_FIFO_SIZE - 1u));
        u->rx_count--;
        u->rbr = ch;
        if (err != 0u) {
            u->lsr |= err;
            if (u->ier & UART_IER_RLS) {
                u->rls_int_pending = 1u;
            }
        }
        if (u->rx_count == 0u) {
            u->lsr &= (uint8_t)(~(UART_LSR_DR | UART_LSR_FIFO_ERR));
            u->rda_int_pending = 0u;
            u->cti_int_pending = 0u;
        } else {
            if (u->rx_count < u->fifo_trigger_counter) {
                u->rda_int_pending = 0u;
            }
            if (uart_rx_fifo_has_error(u) == 0u) {
                u->lsr &= (uint8_t)(~UART_LSR_FIFO_ERR);
            }
        }
        uart_update_iir(u);
        return ch;
    }

    ch = u->rbr;
    u->lsr &= (uint8_t)(~UART_LSR_DR);
    u->rda_int_pending = 0u;
    uart_update_iir(u);
    return ch;
}

static void uart_tx_push_internal(uart_state_t *u, uint8_t ch) {
    u->thr = ch;
    u->thre_int_pending = 0u;

    if (u->loopback_state) {
        uart_rx_push_internal(u, ch, 0u);
        u->lsr |= (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
        if (u->ier & UART_IER_THRE) {
            u->thre_int_pending = 1u;
        }
        uart_update_iir(u);
        return;
    }

    if (u->fcr & UART_FCR_ENABLE) {
        if (u->tx_count < SPCOMMS_FIFO_SIZE) {
            u->tx_fifo[u->tx_tail] = ch;
            u->tx_tail = (uint8_t)((u->tx_tail + 1u) & (SPCOMMS_FIFO_SIZE - 1u));
            u->tx_count++;
        }
        if (u->tx_count == 0u) {
            u->lsr |= (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
        } else {
            u->lsr &= (uint8_t)(~(UART_LSR_THRE | UART_LSR_TEMT));
        }
    } else {
        u->lsr |= (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
        if (u->ier & UART_IER_THRE) {
            u->thre_int_pending = 1u;
        }
    }
    uart_update_iir(u);
}

static void uart_reset_one(uint32_t idx) {
    uart_state_t *u = &g_com[idx];
    zero_bytes((uint8_t *)u, (uint32_t)sizeof(uart_state_t));
    u->iir = 0x01u;
    u->lsr = (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
    u->lcr = 0x03u; /* 8N1 default */
    u->fifo_trigger_counter = g_level_to_counter[0];
    u->dll = 0x0Cu; /* 9600 baud divisor default */
    u->dlm = 0x00u;
    u->ext_msr = (uint8_t)(UART_MSR_CTS | UART_MSR_DSR | UART_MSR_DCD);
    u->msr = u->ext_msr;
}

static void lpt_reset_one(uint32_t idx) {
    lpt_state_t *p = &g_lpt[idx];
    zero_bytes((uint8_t *)p, (uint32_t)sizeof(lpt_state_t));
    p->status = (uint8_t)(LPT_STAT_NOTBUSY | LPT_STAT_ACK | LPT_STAT_SELECT | LPT_STAT_ERROR);
    p->control = (uint8_t)(LPT_CTRL_SELECT_IN | LPT_CTRL_INIT_P);
    p->state = LPT_STATE_READY;
}

/* ---- Exported initialization ---- */

WASM_EXPORT void spcomms_init(void) {
    uint32_t i;
    for (i = 0u; i < SPCOMMS_NUM_COM_PORTS; i++) {
        uart_reset_one(i);
    }
    for (i = 0u; i < SPCOMMS_NUM_LPT_PORTS; i++) {
        lpt_reset_one(i);
    }
}

WASM_EXPORT void spcomms_uart_reset(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return;
    }
    uart_reset_one(com_idx);
}

/* ---- Exported COM/LPT address and IRQ lookup ---- */

WASM_EXPORT uint32_t spcomms_com_base_port(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com_base_ports[com_idx];
}

WASM_EXPORT uint32_t spcomms_com_irq(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com_irqs[com_idx];
}

/* Returns COM index (0..3) in low 8 bits and register offset (0..7) in bits 8..15,
 * or 0xFFFFFFFF if port does not match COM1..COM4. */
WASM_EXPORT uint32_t spcomms_decode_com_port(uint32_t port) {
    uint32_t i;
    for (i = 0u; i < SPCOMMS_NUM_COM_PORTS; i++) {
        uint32_t base = g_com_base_ports[i];
        if ((port >= base) && (port <= (base + 7u))) {
            uint32_t offset = port - base;
            return i | (offset << 8);
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t spcomms_bios_divisor(uint32_t baud_index) {
    if (baud_index >= 9u) {
        return 0u;
    }
    return g_bios_divisors[baud_index];
}

WASM_EXPORT uint32_t spcomms_fifo_trigger_value(uint32_t level_bits) {
    return g_level_to_counter[level_bits & 0x03u];
}

WASM_EXPORT uint32_t spcomms_lpt_base_port(uint32_t lpt_idx) {
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return 0u;
    }
    return g_lpt_base_ports[lpt_idx];
}

WASM_EXPORT uint32_t spcomms_decode_lpt_port(uint32_t port) {
    uint32_t i;
    for (i = 0u; i < SPCOMMS_NUM_LPT_PORTS; i++) {
        uint32_t base = g_lpt_base_ports[i];
        if ((port >= base) && (port <= (base + 2u))) {
            return i | ((port - base) << 8);
        }
    }
    return 0xFFFFFFFFu;
}

/* ---- Exported UART register access (with DLAB bank switching) ---- */

WASM_EXPORT uint32_t spcomms_uart_read(uint32_t com_idx, uint32_t offset) {
    uart_state_t *u;
    uint8_t val = 0u;
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    u = &g_com[com_idx];
    switch (offset & 7u) {
        case UART_REG_RBR_THR_DLL:
            if (u->lcr & UART_LCR_DLAB) {
                val = u->dll;
            } else {
                val = uart_rx_pop_internal(u);
            }
            break;
        case UART_REG_IER_DLM:
            if (u->lcr & UART_LCR_DLAB) {
                val = u->dlm;
            } else {
                val = u->ier;
            }
            break;
        case UART_REG_IIR_FCR:
            uart_update_iir(u);
            val = u->iir;
            /* Reading IIR clears THRE interrupt pending if THRE is the reported source */
            if (((val & 0x01u) == 0u) && (((val >> 1) & 0x07u) == SPCOMMS_THRE_INT)) {
                u->thre_int_pending = 0u;
                uart_update_iir(u);
            }
            break;
        case UART_REG_LCR:
            val = u->lcr;
            break;
        case UART_REG_MCR:
            val = u->mcr;
            break;
        case UART_REG_LSR:
            val = u->lsr;
            u->lsr &= (uint8_t)(~UART_LSR_ERR_MASK);
            u->rls_int_pending = 0u;
            uart_update_iir(u);
            break;
        case UART_REG_MSR:
            val = u->msr;
            u->msr &= 0xF0u;
            u->ms_int_pending = 0u;
            uart_update_iir(u);
            break;
        case UART_REG_SCR:
            val = u->scr;
            break;
        default:
            break;
    }
    return val;
}

WASM_EXPORT void spcomms_uart_write(uint32_t com_idx, uint32_t offset, uint8_t value) {
    uart_state_t *u;
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return;
    }
    u = &g_com[com_idx];
    switch (offset & 7u) {
        case UART_REG_RBR_THR_DLL:
            if (u->lcr & UART_LCR_DLAB) {
                u->dll = value;
            } else {
                uart_tx_push_internal(u, value);
            }
            break;
        case UART_REG_IER_DLM:
            if (u->lcr & UART_LCR_DLAB) {
                u->dlm = value;
            } else {
                u->ier = (uint8_t)(value & 0x0Fu);
                if ((u->ier & UART_IER_RLS) == 0u) {
                    u->rls_int_pending = 0u;
                }
                if ((u->ier & UART_IER_RDA) == 0u) {
                    u->rda_int_pending = 0u;
                    u->cti_int_pending = 0u;
                }
                if (u->ier & UART_IER_THRE) {
                    if (u->lsr & UART_LSR_THRE) {
                        u->thre_int_pending = 1u;
                    }
                } else {
                    u->thre_int_pending = 0u;
                }
                if ((u->ier & UART_IER_MS) == 0u) {
                    u->ms_int_pending = 0u;
                }
                uart_update_iir(u);
            }
            break;
        case UART_REG_IIR_FCR: {
            uint8_t old_en = (uint8_t)(u->fcr & UART_FCR_ENABLE);
            uint8_t new_en = (uint8_t)(value & UART_FCR_ENABLE);
            if (old_en != new_en) {
                /* com.c: fifo enable state change clears the fifo */
                uart_clear_rx_fifo(u);
                uart_clear_tx_fifo(u);
            }
            if (new_en != 0u) {
                uint8_t level = (uint8_t)((value >> UART_FCR_TRIGGER_SHIFT) & UART_FCR_TRIGGER_MASK);
                u->fifo_trigger_counter = g_level_to_counter[level];
                if (value & UART_FCR_RX_RESET) {
                    uart_clear_rx_fifo(u);
                }
                if (value & UART_FCR_TX_RESET) {
                    uart_clear_tx_fifo(u);
                }
            } else {
                u->fifo_trigger_counter = g_level_to_counter[0];
            }
            u->fcr = (uint8_t)(value & 0xC9u);
            uart_update_iir(u);
            break;
        }
        case UART_REG_LCR:
            u->lcr = value;
            break;
        case UART_REG_MCR:
            u->mcr = (uint8_t)(value & 0x1Fu);
            if (u->mcr & UART_MCR_LOOP) {
                u->loopback_state = 1u;
                uart_update_loopback_msr(u);
            } else {
                uint8_t was_loop = u->loopback_state;
                u->loopback_state = 0u;
                if (was_loop) {
                    uart_apply_modem_lines(u, u->ext_msr);
                }
            }
            uart_update_iir(u);
            break;
        case UART_REG_LSR:
            /* Factory/read-only on 8250/16550 */
            break;
        case UART_REG_MSR:
            /* Read-only */
            break;
        case UART_REG_SCR:
            u->scr = value;
            break;
        default:
            break;
    }
}

/* ---- Exported UART FIFO & interrupt helper functions ---- */

WASM_EXPORT void spcomms_uart_rx_push(uint32_t com_idx, uint8_t ch, uint8_t err_bits) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return;
    }
    uart_rx_push_internal(&g_com[com_idx], ch, err_bits);
}

WASM_EXPORT uint32_t spcomms_uart_rx_count(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com[com_idx].rx_count;
}

WASM_EXPORT uint32_t spcomms_uart_tx_count(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com[com_idx].tx_count;
}

WASM_EXPORT uint32_t spcomms_uart_tx_pop(uint32_t com_idx) {
    uart_state_t *u;
    uint8_t ch;
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    u = &g_com[com_idx];
    if (u->tx_count == 0u) {
        return 0u;
    }
    ch = u->tx_fifo[u->tx_head];
    u->tx_head = (uint8_t)((u->tx_head + 1u) & (SPCOMMS_FIFO_SIZE - 1u));
    u->tx_count--;
    if (u->tx_count == 0u) {
        u->lsr |= (uint8_t)(UART_LSR_THRE | UART_LSR_TEMT);
        if (u->ier & UART_IER_THRE) {
            u->thre_int_pending = 1u;
        }
    }
    uart_update_iir(u);
    return ch;
}

WASM_EXPORT void spcomms_uart_raise_cti(uint32_t com_idx) {
    uart_state_t *u;
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return;
    }
    u = &g_com[com_idx];
    if ((u->fcr & UART_FCR_ENABLE) && (u->rx_count > 0u) && (u->ier & UART_IER_RDA)) {
        u->cti_int_pending = 1u;
        uart_update_iir(u);
    }
}

WASM_EXPORT void spcomms_uart_set_modem_lines(uint32_t com_idx, uint8_t lines) {
    uart_state_t *u;
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return;
    }
    u = &g_com[com_idx];
    u->ext_msr = (uint8_t)(lines & 0xF0u);
    if (u->loopback_state == 0u) {
        uart_apply_modem_lines(u, u->ext_msr);
        uart_update_iir(u);
    }
}

WASM_EXPORT uint32_t spcomms_uart_get_divisor(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return (uint32_t)g_com[com_idx].dll | ((uint32_t)g_com[com_idx].dlm << 8);
}

WASM_EXPORT uint32_t spcomms_uart_get_iir(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 1u;
    }
    uart_update_iir(&g_com[com_idx]);
    return g_com[com_idx].iir;
}

WASM_EXPORT uint32_t spcomms_uart_irq_pending(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    uart_update_iir(&g_com[com_idx]);
    return ((g_com[com_idx].iir & 0x01u) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spcomms_uart_get_lsr(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com[com_idx].lsr;
}

WASM_EXPORT uint32_t spcomms_uart_get_msr(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com[com_idx].msr;
}

WASM_EXPORT uint32_t spcomms_uart_get_trigger(uint32_t com_idx) {
    if (com_idx >= SPCOMMS_NUM_COM_PORTS) {
        return 0u;
    }
    return g_com[com_idx].fifo_trigger_counter;
}

/* ---- Exported LPT parallel printer port (printer.c) ---- */

WASM_EXPORT void spcomms_lpt_reset(uint32_t lpt_idx) {
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return;
    }
    lpt_reset_one(lpt_idx);
}

WASM_EXPORT uint32_t spcomms_lpt_read(uint32_t lpt_idx, uint32_t offset) {
    lpt_state_t *p;
    uint8_t val = 0u;
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return 0u;
    }
    p = &g_lpt[lpt_idx];
    switch (offset & LPT_PRINTER_BIT_MASK) {
        case LPT_DATA_OFFSET:
            val = p->data;
            break;
        case LPT_STATUS_OFFSET:
            /* printer.c STATE_READY / STATE_OUT / STATE_OUTA ACK pulse model */
            val = (uint8_t)(p->status | LPT_STATUS_REG_MASK);
            if (p->state == LPT_STATE_OUT) {
                p->status &= (uint8_t)(~LPT_STAT_ACK);
                p->state = LPT_STATE_OUTA;
                p->ack_pulse_count++;
            } else if (p->state == LPT_STATE_OUTA) {
                p->status |= (uint8_t)(LPT_STAT_ACK | LPT_STAT_NOTBUSY);
                p->state = LPT_STATE_READY;
            }
            break;
        case LPT_CONTROL_OFFSET:
            /* printer.c inverts STROBE, AUTO_FEED, and SELECT_IN on readback */
            val = (uint8_t)(p->control | LPT_CONTROL_REG_MASK);
            val ^= (uint8_t)(LPT_CTRL_STROBE | LPT_CTRL_AUTO_FEED | LPT_CTRL_SELECT_IN);
            break;
        default:
            break;
    }
    return val;
}

WASM_EXPORT void spcomms_lpt_write(uint32_t lpt_idx, uint32_t offset, uint8_t value) {
    lpt_state_t *p;
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return;
    }
    p = &g_lpt[lpt_idx];
    switch (offset & LPT_PRINTER_BIT_MASK) {
        case LPT_DATA_OFFSET:
            p->data = value;
            break;
        case LPT_STATUS_OFFSET:
            /* Read-only status register */
            break;
        case LPT_CONTROL_OFFSET: {
            uint8_t old_ctrl = p->control;
            uint8_t new_ctrl = (uint8_t)(value & 0x1Fu);
            p->control = new_ctrl;
            /* Low-to-high STROBE transition initiates output and ACK pulse */
            if (((old_ctrl & LPT_CTRL_STROBE) == 0u) && ((new_ctrl & LPT_CTRL_STROBE) != 0u)) {
                p->status &= (uint8_t)(~LPT_STAT_NOTBUSY);
                p->state = LPT_STATE_OUT;
            }
            /* INIT_P pulled low resets printer ready state */
            if ((new_ctrl & LPT_CTRL_INIT_P) == 0u) {
                p->status |= (uint8_t)(LPT_STAT_NOTBUSY | LPT_STAT_ACK | LPT_STAT_ERROR);
                p->state = LPT_STATE_READY;
            }
            break;
        }
        default:
            break;
    }
}

WASM_EXPORT void spcomms_lpt_ack_pulse(uint32_t lpt_idx) {
    lpt_state_t *p;
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return;
    }
    p = &g_lpt[lpt_idx];
    if (p->state == LPT_STATE_READY) {
        p->status &= (uint8_t)(~(LPT_STAT_NOTBUSY | LPT_STAT_ACK));
        p->state = LPT_STATE_OUTA;
        p->ack_pulse_count++;
    } else if (p->state == LPT_STATE_OUT) {
        p->status &= (uint8_t)(~LPT_STAT_ACK);
        p->state = LPT_STATE_OUTA;
        p->ack_pulse_count++;
    } else {
        p->status |= (uint8_t)(LPT_STAT_ACK | LPT_STAT_NOTBUSY);
        p->state = LPT_STATE_READY;
    }
}

WASM_EXPORT uint32_t spcomms_lpt_get_state(uint32_t lpt_idx) {
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return 0u;
    }
    return g_lpt[lpt_idx].state;
}

WASM_EXPORT uint32_t spcomms_lpt_get_ack_count(uint32_t lpt_idx) {
    if (lpt_idx >= SPCOMMS_NUM_LPT_PORTS) {
        return 0u;
    }
    return g_lpt[lpt_idx].ack_pulse_count;
}
