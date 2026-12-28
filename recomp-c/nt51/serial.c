/*
 * Windows XP SP1 Serial Port Driver (serial.sys) core helpers ported to
 * freestanding C for WebAssembly (wasm32-unknown-unknown).
 *
 * Source references (NT 5.1 XPSP1):
 *   drivers/serial/serial/serial.h    - UART register bitmasks (LCR, LSR, MCR, MSR, FCR)
 *   drivers/serial/serial/initunlo.c  - SerialGetDivisorFromBaud
 *   drivers/serial/serial/ioctl.c     - IOCTL_SERIAL_* dispatch, LCR/handflow/commprop
 *   drivers/serial/serial/modmflow.c  - SerialSetHandFlow, XON/XOFF watermark rules
 *   drivers/serial/serial/isr.c       - RX/TX ISR ring buffer and error counters
 *   drivers/serial/serial/read.c      - Default XoffLimit (size>>3) / XonLimit (size>>1)
 *   public/ddk/inc/ntddser.h          - IOCTL_SERIAL_*, SERIAL_LINE_CONTROL,
 *                                       SERIAL_HANDFLOW, SERIAL_COMMPROP, SERIAL_BAUD_*
 *   public/ddk/inc/devioctl.h         - FILE_DEVICE_SERIAL_PORT (0x1B)
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* NTSTATUS values used by serial.sys */
#define STATUS_SUCCESS           0x00000000u
#define STATUS_INVALID_PARAMETER 0xC000000Du
#define STATUS_BUFFER_TOO_SMALL  0xC0000023u

/* Default PC 16550 UART clock rate (initunlo.c:2451) */
#define SERIAL_DEFAULT_CLOCK_RATE 1843200u

/* Line Control Register (LCR) masks (drivers/serial/serial/serial.h:240-270) */
#define SERIAL_5_DATA        0x00u
#define SERIAL_6_DATA        0x01u
#define SERIAL_7_DATA        0x02u
#define SERIAL_8_DATA        0x03u
#define SERIAL_DATA_MASK     0x03u

#define SERIAL_1_STOP        0x00u
#define SERIAL_1_5_STOP      0x04u
#define SERIAL_2_STOP        0x04u
#define SERIAL_STOP_MASK     0x04u

#define SERIAL_NONE_PARITY   0x00u
#define SERIAL_ODD_PARITY    0x08u
#define SERIAL_EVEN_PARITY   0x18u
#define SERIAL_MARK_PARITY   0x28u
#define SERIAL_SPACE_PARITY  0x38u
#define SERIAL_PARITY_MASK   0x38u

#define SERIAL_LCR_BREAK     0x40u
#define SERIAL_LCR_DLAB      0x80u

/* Line Status Register (LSR) masks (drivers/serial/serial/serial.h:316-369) */
#define SERIAL_LSR_DR        0x01u
#define SERIAL_LSR_OE        0x02u
#define SERIAL_LSR_PE        0x04u
#define SERIAL_LSR_FE        0x08u
#define SERIAL_LSR_BI        0x10u
#define SERIAL_LSR_THRE      0x20u
#define SERIAL_LSR_TEMT      0x40u
#define SERIAL_LSR_FIFOERR   0x80u

/* Modem Status Register (MSR) bits (standard 16550 layout) */
#define SERIAL_MSR_DCTS      0x01u
#define SERIAL_MSR_DDSR      0x02u
#define SERIAL_MSR_TERI      0x04u
#define SERIAL_MSR_DDCD      0x08u
#define SERIAL_MSR_CTS       0x10u
#define SERIAL_MSR_DSR       0x20u
#define SERIAL_MSR_RI        0x40u
#define SERIAL_MSR_DCD       0x80u

/* ntddser.h stop bit and parity API enum values (lines 234-243) */
#define STOP_BIT_1           0u
#define STOP_BITS_1_5        1u
#define STOP_BITS_2          2u

#define NO_PARITY            0u
#define ODD_PARITY           1u
#define EVEN_PARITY          2u
#define MARK_PARITY          3u
#define SPACE_PARITY         4u

/* SERIAL_HANDFLOW flags (ntddser.h:296-315) */
#define SERIAL_DTR_MASK           0x03u
#define SERIAL_DTR_CONTROL        0x01u
#define SERIAL_DTR_HANDSHAKE      0x02u
#define SERIAL_CTS_HANDSHAKE      0x08u
#define SERIAL_DSR_HANDSHAKE      0x10u
#define SERIAL_DCD_HANDSHAKE      0x20u
#define SERIAL_OUT_HANDSHAKEMASK  0x38u
#define SERIAL_DSR_SENSITIVITY    0x40u
#define SERIAL_ERROR_ABORT        0x80000000u
#define SERIAL_CONTROL_INVALID    0x7FFFFF84u

#define SERIAL_AUTO_TRANSMIT      0x01u
#define SERIAL_AUTO_RECEIVE       0x02u
#define SERIAL_ERROR_CHAR         0x04u
#define SERIAL_NULL_STRIPPING     0x08u
#define SERIAL_BREAK_CHAR         0x10u
#define SERIAL_RTS_MASK           0xC0u
#define SERIAL_RTS_CONTROL        0x40u
#define SERIAL_RTS_HANDSHAKE      0x80u
#define SERIAL_TRANSMIT_TOGGLE    0xC0u
#define SERIAL_XOFF_CONTINUE      0x80000000u
#define SERIAL_FLOW_INVALID       0x7FFFFF20u

/* Holding reasons (ntddser.h:320-326) */
#define SERIAL_TX_WAITING_FOR_CTS    0x00000001u
#define SERIAL_TX_WAITING_FOR_DSR    0x00000002u
#define SERIAL_TX_WAITING_FOR_DCD    0x00000004u
#define SERIAL_TX_WAITING_FOR_XON    0x00000008u
#define SERIAL_TX_WAITING_XOFF_SENT  0x00000010u
#define SERIAL_TX_WAITING_ON_BREAK   0x00000020u
#define SERIAL_RX_WAITING_FOR_DSR    0x00000040u

/* Flow-control action flags returned by nt51_serial_handflow_eval_rx */
#define SERIAL_FC_SEND_XOFF          0x01u
#define SERIAL_FC_SEND_XON           0x02u
#define SERIAL_FC_LOWER_RTS          0x04u
#define SERIAL_FC_RAISE_RTS          0x08u
#define SERIAL_FC_LOWER_DTR          0x10u
#define SERIAL_FC_RAISE_DTR          0x20u

/* SERIAL_PURGE_* flags (ntddser.h:225-228) */
#define SERIAL_PURGE_TXABORT         0x00000001u
#define SERIAL_PURGE_RXABORT         0x00000002u
#define SERIAL_PURGE_TXCLEAR         0x00000004u
#define SERIAL_PURGE_RXCLEAR         0x00000008u

/* SERIAL_COMMPROP constants (ntddser.h:449-563, ioctl.c:2228-2269) */
#define SERIAL_SP_SERIALCOMM         0x00000001u
#define SERIAL_SP_RS232              0x00000001u

#define SERIAL_PCF_DTRDSR            0x0001u
#define SERIAL_PCF_RTSCTS            0x0002u
#define SERIAL_PCF_CD                0x0004u
#define SERIAL_PCF_PARITY_CHECK      0x0008u
#define SERIAL_PCF_XONXOFF           0x0010u
#define SERIAL_PCF_SETXCHAR          0x0020u
#define SERIAL_PCF_TOTALTIMEOUTS     0x0040u
#define SERIAL_PCF_INTTIMEOUTS       0x0080u

#define SERIAL_SP_PARITY             0x0001u
#define SERIAL_SP_BAUD               0x0002u
#define SERIAL_SP_DATABITS           0x0004u
#define SERIAL_SP_STOPBITS           0x0008u
#define SERIAL_SP_HANDSHAKING        0x0010u
#define SERIAL_SP_PARITY_CHECK       0x0020u
#define SERIAL_SP_CARRIER_DETECT     0x0040u

#define SERIAL_BAUD_075              0x00000001u
#define SERIAL_BAUD_110              0x00000002u
#define SERIAL_BAUD_134_5            0x00000004u
#define SERIAL_BAUD_150              0x00000008u
#define SERIAL_BAUD_300              0x00000010u
#define SERIAL_BAUD_600              0x00000020u
#define SERIAL_BAUD_1200             0x00000040u
#define SERIAL_BAUD_1800             0x00000080u
#define SERIAL_BAUD_2400             0x00000100u
#define SERIAL_BAUD_4800             0x00000200u
#define SERIAL_BAUD_7200             0x00000400u
#define SERIAL_BAUD_9600             0x00000800u
#define SERIAL_BAUD_14400            0x00001000u
#define SERIAL_BAUD_19200            0x00002000u
#define SERIAL_BAUD_38400            0x00004000u
#define SERIAL_BAUD_56K              0x00008000u
#define SERIAL_BAUD_128K             0x00010000u
#define SERIAL_BAUD_115200           0x00020000u
#define SERIAL_BAUD_57600            0x00040000u
#define SERIAL_BAUD_USER             0x10000000u

#define SERIAL_DATABITS_5            0x0001u
#define SERIAL_DATABITS_6            0x0002u
#define SERIAL_DATABITS_7            0x0004u
#define SERIAL_DATABITS_8            0x0008u

#define SERIAL_STOPBITS_10           0x0001u
#define SERIAL_STOPBITS_15           0x0002u
#define SERIAL_STOPBITS_20           0x0004u
#define SERIAL_PARITY_NONE           0x0100u
#define SERIAL_PARITY_ODD            0x0200u
#define SERIAL_PARITY_EVEN           0x0400u
#define SERIAL_PARITY_MARK           0x0800u
#define SERIAL_PARITY_SPACE          0x1000u

/* CTL_CODE macro matching public/ddk/inc/devioctl.h */
#define FILE_DEVICE_SERIAL_PORT      0x0000001Bu
#define FILE_DEVICE_SERENUM          0x00000037u
#define METHOD_BUFFERED              0u
#define FILE_ANY_ACCESS              0u
#define CTL_CODE(dev, func, method, access) \
    (((dev) << 16) | ((access) << 14) | ((func) << 2) | (method))

/* IOCTL_SERIAL_* classifier category IDs */
#define SERIAL_IOCTL_CLASS_UNKNOWN       0u
#define SERIAL_IOCTL_CLASS_BAUD          1u
#define SERIAL_IOCTL_CLASS_LINE_CONTROL  2u
#define SERIAL_IOCTL_CLASS_HANDFLOW      3u
#define SERIAL_IOCTL_CLASS_CHARS         4u
#define SERIAL_IOCTL_CLASS_TIMEOUTS      5u
#define SERIAL_IOCTL_CLASS_MODEM_CTRL    6u
#define SERIAL_IOCTL_CLASS_MODEM_STATUS  7u
#define SERIAL_IOCTL_CLASS_QUEUE_PURGE   8u
#define SERIAL_IOCTL_CLASS_COMM_STATUS   9u
#define SERIAL_IOCTL_CLASS_PROPERTIES    10u
#define SERIAL_IOCTL_CLASS_STATS         11u
#define SERIAL_IOCTL_CLASS_BREAK_IMM     12u
#define SERIAL_IOCTL_CLASS_WAIT_MASK     13u
#define SERIAL_IOCTL_CLASS_COMMCONFIG    14u
#define SERIAL_IOCTL_CLASS_FIFO_CONTROL  15u
#define SERIAL_IOCTL_CLASS_XOFF_COUNTER  16u
#define SERIAL_IOCTL_CLASS_LSRMST        17u
#define SERIAL_IOCTL_CLASS_SERENUM       18u

/* Static RX/TX ring buffers (power-of-two capacity, kept off the 64 KiB wasm32 stack) */
#define SERIAL_RING_SIZE             4096u
#define SERIAL_RING_MASK             (SERIAL_RING_SIZE - 1u)
#define SERIAL_RX_80FULL_THRESHOLD   ((SERIAL_RING_SIZE * 4u) / 5u)

/* RX push return bitmask */
#define SERIAL_RX_PUSH_OK            0x01u
#define SERIAL_RX_PUSH_BUF_OVERRUN   0x02u
#define SERIAL_RX_PUSH_XOFF_ASSERTED 0x04u
#define SERIAL_RX_PUSH_80FULL        0x08u

static uint8_t  g_rx_buf[SERIAL_RING_SIZE];
static uint32_t g_rx_head = 0u;
static uint32_t g_rx_tail = 0u;
static uint32_t g_rx_count = 0u;

static uint8_t  g_tx_buf[SERIAL_RING_SIZE];
static uint32_t g_tx_head = 0u;
static uint32_t g_tx_tail = 0u;
static uint32_t g_tx_count = 0u;

static uint32_t g_xon_limit = SERIAL_RING_SIZE >> 1;  /* read.c:1926 */
static uint32_t g_xoff_limit = SERIAL_RING_SIZE >> 3; /* read.c:1925 */
static uint32_t g_rx_xoff_asserted = 0u;

/* Error and perf counters matching SERIALPERF_STATS (ntddser.h:126-133) */
static uint32_t g_err_buf_overrun = 0u;
static uint32_t g_err_parity = 0u;
static uint32_t g_err_framing = 0u;
static uint32_t g_err_break = 0u;
static uint32_t g_err_serial_overrun = 0u;
static uint32_t g_stat_rx_total = 0u;
static uint32_t g_stat_tx_total = 0u;

/*
 * --------------------------------------------------------------------------
 * 1. Baud rate <-> 16550 divisor calculation
 *    Matches SerialGetDivisorFromBaud in drivers/serial/serial/initunlo.c:2379
 * --------------------------------------------------------------------------
 */

WASM_EXPORT
uint32_t nt51_serial_get_divisor_from_baud(uint32_t clock_rate, uint32_t desired_baud) {
    uint32_t denominator;
    uint32_t divisor;
    uint32_t remainder;
    uint32_t max_remain;

    if (clock_rate == 0u || desired_baud == 0u || desired_baud > 0x7FFFFFFFu) {
        return 0u;
    }

    denominator = desired_baud * 16u;
    /* Guard against 32-bit wrap matching initunlo.c:2438 */
    if ((denominator / 16u) != desired_baud || denominator > clock_rate) {
        return 0u;
    }

    /* 1 percent allowed error thresholds from initunlo.c:2419-2422 */
    if (clock_rate == 1843200u) {
        max_remain = 18432u;
    } else if (clock_rate == 3072000u) {
        max_remain = 30720u;
    } else if (clock_rate == 4233600u) {
        max_remain = 42336u;
    } else {
        max_remain = 80000u;
    }

    divisor = clock_rate / denominator;
    remainder = clock_rate % denominator;

    /* Round up when remainder*2 > clock_rate, except for 110 baud (initunlo.c:2468) */
    if ((remainder <= (0xFFFFFFFFu / 2u)) && ((remainder * 2u) > clock_rate) && (desired_baud != 110u)) {
        divisor++;
    }

    /* Enforce remainder check only for baud >= 9600 (initunlo.c:2479) */
    if (desired_baud >= 9600u) {
        if ((remainder >= max_remain) && ((remainder + max_remain) < clock_rate)) {
            divisor = 0u;
        }
    }

    /* Platform special cases from initunlo.c:2508-2540 */
    if (clock_rate == 1843200u) {
        if (desired_baud == 56000u) {
            divisor = 2u;
        }
    } else if (clock_rate == 3072000u) {
        if (desired_baud == 14400u) {
            divisor = 13u;
        }
    } else if (clock_rate == 4233600u) {
        if (desired_baud == 9600u) {
            divisor = 28u;
        } else if (desired_baud == 14400u) {
            divisor = 18u;
        } else if (desired_baud == 19200u) {
            divisor = 14u;
        } else if (desired_baud == 38400u) {
            divisor = 7u;
        } else if (desired_baud == 56000u) {
            divisor = 5u;
        }
    } else if (clock_rate == 8000000u) {
        if (desired_baud == 14400u) {
            divisor = 35u;
        } else if (desired_baud == 56000u) {
            divisor = 9u;
        }
    }

    if (divisor == 0u || divisor > 0xFFFFu) {
        return 0u;
    }
    return divisor;
}

WASM_EXPORT
uint32_t nt51_serial_get_divisor_1843200(uint32_t desired_baud) {
    return nt51_serial_get_divisor_from_baud(SERIAL_DEFAULT_CLOCK_RATE, desired_baud);
}

WASM_EXPORT
uint32_t nt51_serial_baud_from_divisor(uint32_t clock_rate, uint32_t divisor) {
    uint32_t denom;
    if (clock_rate == 0u || divisor == 0u) {
        return 0u;
    }
    denom = divisor * 16u;
    if ((denom / 16u) != divisor) {
        return 0u;
    }
    return clock_rate / denom;
}

/*
 * Returns absolute baud-rate error in hundredths of a percent (basis points:
 * 100 means 1.00% error), computed purely in 32-bit arithmetic.
 */
WASM_EXPORT
uint32_t nt51_serial_baud_error_bp(uint32_t clock_rate, uint32_t desired_baud, uint32_t divisor) {
    uint32_t actual;
    uint32_t diff;
    uint32_t q;
    uint32_t r;

    if (clock_rate == 0u || desired_baud == 0u || divisor == 0u) {
        return 0xFFFFFFFFu;
    }

    actual = nt51_serial_baud_from_divisor(clock_rate, divisor);
    if (actual == 0u) {
        return 0xFFFFFFFFu;
    }

    diff = (actual >= desired_baud) ? (actual - desired_baud) : (desired_baud - actual);
    /* Compute (diff * 10000) / desired_baud without 32-bit overflow */
    q = diff / desired_baud;
    r = diff % desired_baud;
    if (q > (0xFFFFFFFFu / 10000u)) {
        return 0xFFFFFFFFu;
    }
    if (r <= (0xFFFFFFFFu / 10000u)) {
        return (q * 10000u) + ((r * 10000u) / desired_baud);
    }
    /* Fallback scaling by 100 to avoid overflow on very large values */
    return (q * 10000u) + (((r / 100u) * 10000u) / (desired_baud / 100u));
}

WASM_EXPORT
uint32_t nt51_serial_baud_rate_flag(uint32_t baud) {
    switch (baud) {
        case 75u:     return SERIAL_BAUD_075;
        case 110u:    return SERIAL_BAUD_110;
        case 134u:
        case 135u:    return SERIAL_BAUD_134_5;
        case 150u:    return SERIAL_BAUD_150;
        case 300u:    return SERIAL_BAUD_300;
        case 600u:    return SERIAL_BAUD_600;
        case 1200u:   return SERIAL_BAUD_1200;
        case 1800u:   return SERIAL_BAUD_1800;
        case 2400u:   return SERIAL_BAUD_2400;
        case 4800u:   return SERIAL_BAUD_4800;
        case 7200u:   return SERIAL_BAUD_7200;
        case 9600u:   return SERIAL_BAUD_9600;
        case 14400u:  return SERIAL_BAUD_14400;
        case 19200u:  return SERIAL_BAUD_19200;
        case 38400u:  return SERIAL_BAUD_38400;
        case 56000u:  return SERIAL_BAUD_56K;
        case 57600u:  return SERIAL_BAUD_57600;
        case 115200u: return SERIAL_BAUD_115200;
        case 128000u: return SERIAL_BAUD_128K;
        default:      return 0u;
    }
}

WASM_EXPORT
uint32_t nt51_serial_supported_bauds_mask(uint32_t clock_rate) {
    static const uint32_t k_bauds[18] = {
        75u, 110u, 150u, 300u, 600u, 1200u, 1800u, 2400u, 4800u,
        7200u, 9600u, 14400u, 19200u, 38400u, 56000u, 57600u, 115200u, 128000u
    };
    uint32_t mask = SERIAL_BAUD_USER;
    uint32_t i;

    for (i = 0u; i < 18u; i++) {
        if (nt51_serial_get_divisor_from_baud(clock_rate, k_bauds[i]) != 0u) {
            mask |= nt51_serial_baud_rate_flag(k_bauds[i]);
        }
    }
    return mask;
}

/*
 * --------------------------------------------------------------------------
 * 2. SERIAL_LINE_CONTROL <-> LCR register byte codec and validator
 *    Matches IOCTL_SERIAL_SET_LINE_CONTROL in drivers/serial/serial/ioctl.c:879
 * --------------------------------------------------------------------------
 */

WASM_EXPORT
uint32_t nt51_serial_lcr_encode(
    uint8_t word_length,
    uint8_t stop_bits,
    uint8_t parity,
    uint8_t break_on
) {
    uint8_t ldata;
    uint8_t lstop;
    uint8_t lparity;

    switch (word_length) {
        case 5u: ldata = SERIAL_5_DATA; break;
        case 6u: ldata = SERIAL_6_DATA; break;
        case 7u: ldata = SERIAL_7_DATA; break;
        case 8u: ldata = SERIAL_8_DATA; break;
        default: return 0xFFFFFFFFu;
    }

    switch (parity) {
        case NO_PARITY:    lparity = SERIAL_NONE_PARITY;  break;
        case ODD_PARITY:   lparity = SERIAL_ODD_PARITY;   break;
        case EVEN_PARITY:  lparity = SERIAL_EVEN_PARITY;  break;
        case MARK_PARITY:  lparity = SERIAL_MARK_PARITY;  break;
        case SPACE_PARITY: lparity = SERIAL_SPACE_PARITY; break;
        default: return 0xFFFFFFFFu;
    }

    switch (stop_bits) {
        case STOP_BIT_1:
            lstop = SERIAL_1_STOP;
            break;
        case STOP_BITS_1_5:
            /* 1.5 stop bits valid only with 5 data bits (ioctl.c:1001) */
            if (ldata != SERIAL_5_DATA) {
                return 0xFFFFFFFFu;
            }
            lstop = SERIAL_1_5_STOP;
            break;
        case STOP_BITS_2:
            /* 2 stop bits not valid with 5 data bits (ioctl.c:1013) */
            if (ldata == SERIAL_5_DATA) {
                return 0xFFFFFFFFu;
            }
            lstop = SERIAL_2_STOP;
            break;
        default:
            return 0xFFFFFFFFu;
    }

    return (uint32_t)(ldata | lparity | lstop | (break_on ? SERIAL_LCR_BREAK : 0u));
}

WASM_EXPORT
uint32_t nt51_serial_lcr_validate(uint8_t word_length, uint8_t stop_bits, uint8_t parity) {
    return (nt51_serial_lcr_encode(word_length, stop_bits, parity, 0u) != 0xFFFFFFFFu) ? 1u : 0u;
}

WASM_EXPORT
uint32_t nt51_serial_lcr_word_length(uint8_t lcr) {
    return (uint32_t)(5u + (lcr & SERIAL_DATA_MASK));
}

WASM_EXPORT
uint32_t nt51_serial_lcr_stop_bits(uint8_t lcr) {
    if ((lcr & SERIAL_STOP_MASK) == 0u) {
        return STOP_BIT_1;
    }
    return ((lcr & SERIAL_DATA_MASK) == SERIAL_5_DATA) ? STOP_BITS_1_5 : STOP_BITS_2;
}

WASM_EXPORT
uint32_t nt51_serial_lcr_parity(uint8_t lcr) {
    switch (lcr & SERIAL_PARITY_MASK) {
        case SERIAL_NONE_PARITY:  return NO_PARITY;
        case SERIAL_ODD_PARITY:   return ODD_PARITY;
        case SERIAL_EVEN_PARITY:  return EVEN_PARITY;
        case SERIAL_MARK_PARITY:  return MARK_PARITY;
        case SERIAL_SPACE_PARITY: return SPACE_PARITY;
        default: return 0xFFu;
    }
}

WASM_EXPORT
uint32_t nt51_serial_lcr_valid_data_mask(uint8_t lcr) {
    switch (lcr & SERIAL_DATA_MASK) {
        case SERIAL_5_DATA: return 0x1Fu;
        case SERIAL_6_DATA: return 0x3Fu;
        case SERIAL_7_DATA: return 0x7Fu;
        default:            return 0xFFu;
    }
}

/* Total frame bits multiplied by 2 so 1.5 stop bits is represented exactly as 3. */
WASM_EXPORT
uint32_t nt51_serial_lcr_frame_bits_x2(uint8_t lcr) {
    uint32_t bits_x2 = 2u; /* 1 start bit */
    uint32_t data_bits = nt51_serial_lcr_word_length(lcr);
    uint32_t stop_bits = nt51_serial_lcr_stop_bits(lcr);

    bits_x2 += data_bits * 2u;
    if ((lcr & SERIAL_PARITY_MASK) != SERIAL_NONE_PARITY) {
        bits_x2 += 2u;
    }
    if (stop_bits == STOP_BIT_1) {
        bits_x2 += 2u;
    } else if (stop_bits == STOP_BITS_1_5) {
        bits_x2 += 3u;
    } else {
        bits_x2 += 4u;
    }
    return bits_x2;
}

/*
 * --------------------------------------------------------------------------
 * 3. SERIAL_HANDFLOW validator and flow-control helpers
 *    Matches IOCTL_SERIAL_SET_HANDFLOW in ioctl.c:1794 and modmflow.c:270-580
 * --------------------------------------------------------------------------
 */

WASM_EXPORT
uint32_t nt51_serial_handflow_validate(
    uint32_t control_handshake,
    uint32_t flow_replace,
    uint32_t xon_limit,
    uint32_t xoff_limit,
    uint32_t buffer_size,
    uint8_t escape_char
) {
    if ((control_handshake & SERIAL_CONTROL_INVALID) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((flow_replace & SERIAL_FLOW_INVALID) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Both DTR_CONTROL and DTR_HANDSHAKE together is invalid (ioctl.c:1834) */
    if ((control_handshake & SERIAL_DTR_MASK) == SERIAL_DTR_MASK) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Reject negative (high bit set) or > buffer_size limits (ioctl.c:1847-1859) */
    if ((xon_limit & 0x80000000u) != 0u || xon_limit > buffer_size) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((xoff_limit & 0x80000000u) != 0u || xoff_limit > buffer_size) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Cannot combine SERIAL_ERROR_CHAR with active escape insertion (ioctl.c:1877) */
    if (escape_char != 0u && (flow_replace & SERIAL_ERROR_CHAR) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t nt51_serial_handflow_eval_rx(
    uint32_t control_handshake,
    uint32_t flow_replace,
    uint32_t rx_count,
    uint32_t buffer_size,
    uint32_t xon_limit,
    uint32_t xoff_limit,
    uint8_t currently_holding_rx
) {
    uint32_t actions = 0u;
    uint32_t high_water;

    if (xoff_limit >= buffer_size) {
        high_water = 0u;
    } else {
        high_water = buffer_size - xoff_limit;
    }

    if (!currently_holding_rx && (rx_count >= high_water)) {
        if ((flow_replace & SERIAL_AUTO_RECEIVE) != 0u) {
            actions |= SERIAL_FC_SEND_XOFF;
        }
        if ((flow_replace & SERIAL_RTS_MASK) == SERIAL_RTS_HANDSHAKE) {
            actions |= SERIAL_FC_LOWER_RTS;
        }
        if ((control_handshake & SERIAL_DTR_MASK) == SERIAL_DTR_HANDSHAKE) {
            actions |= SERIAL_FC_LOWER_DTR;
        }
    } else if (currently_holding_rx && (rx_count <= xon_limit)) {
        if ((flow_replace & SERIAL_AUTO_RECEIVE) != 0u) {
            actions |= SERIAL_FC_SEND_XON;
        }
        if ((flow_replace & SERIAL_RTS_MASK) == SERIAL_RTS_HANDSHAKE) {
            actions |= SERIAL_FC_RAISE_RTS;
        }
        if ((control_handshake & SERIAL_DTR_MASK) == SERIAL_DTR_HANDSHAKE) {
            actions |= SERIAL_FC_RAISE_DTR;
        }
    }
    return actions;
}

WASM_EXPORT
uint32_t nt51_serial_handflow_hold_reasons(
    uint32_t control_handshake,
    uint32_t flow_replace,
    uint8_t msr,
    uint8_t xoff_received,
    uint8_t xoff_sent,
    uint8_t break_active
) {
    uint32_t hold = 0u;

    if ((control_handshake & SERIAL_CTS_HANDSHAKE) != 0u && (msr & SERIAL_MSR_CTS) == 0u) {
        hold |= SERIAL_TX_WAITING_FOR_CTS;
    }
    if ((control_handshake & SERIAL_DSR_HANDSHAKE) != 0u && (msr & SERIAL_MSR_DSR) == 0u) {
        hold |= SERIAL_TX_WAITING_FOR_DSR;
    }
    if ((control_handshake & SERIAL_DCD_HANDSHAKE) != 0u && (msr & SERIAL_MSR_DCD) == 0u) {
        hold |= SERIAL_TX_WAITING_FOR_DCD;
    }
    if ((control_handshake & SERIAL_DSR_SENSITIVITY) != 0u && (msr & SERIAL_MSR_DSR) == 0u) {
        hold |= SERIAL_RX_WAITING_FOR_DSR;
    }
    if ((flow_replace & SERIAL_AUTO_TRANSMIT) != 0u && xoff_received != 0u) {
        hold |= SERIAL_TX_WAITING_FOR_XON;
    }
    if (xoff_sent != 0u && (flow_replace & SERIAL_XOFF_CONTINUE) == 0u) {
        hold |= SERIAL_TX_WAITING_XOFF_SENT;
    }
    if (break_active != 0u) {
        hold |= SERIAL_TX_WAITING_ON_BREAK;
    }
    return hold;
}

/*
 * --------------------------------------------------------------------------
 * 4. RX/TX circular ring buffers and error counters
 * --------------------------------------------------------------------------
 */

WASM_EXPORT
uint32_t nt51_serial_ring_capacity(void) {
    return SERIAL_RING_SIZE;
}

WASM_EXPORT
void nt51_serial_clear_stats(void) {
    g_err_buf_overrun = 0u;
    g_err_parity = 0u;
    g_err_framing = 0u;
    g_err_break = 0u;
    g_err_serial_overrun = 0u;
    g_stat_rx_total = 0u;
    g_stat_tx_total = 0u;
}

WASM_EXPORT
uint32_t nt51_serial_set_watermarks(uint32_t xon_limit, uint32_t xoff_limit) {
    if (xon_limit > SERIAL_RING_SIZE || xoff_limit > SERIAL_RING_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    g_xon_limit = xon_limit;
    g_xoff_limit = xoff_limit;
    return STATUS_SUCCESS;
}

WASM_EXPORT
void nt51_serial_ring_reset(uint32_t xon_limit, uint32_t xoff_limit) {
    uint32_t i;
    for (i = 0u; i < SERIAL_RING_SIZE; i++) {
        g_rx_buf[i] = 0u;
        g_tx_buf[i] = 0u;
    }
    g_rx_head = 0u;
    g_rx_tail = 0u;
    g_rx_count = 0u;
    g_tx_head = 0u;
    g_tx_tail = 0u;
    g_tx_count = 0u;
    g_rx_xoff_asserted = 0u;
    g_xon_limit = (xon_limit != 0u && xon_limit <= SERIAL_RING_SIZE)
        ? xon_limit
        : (SERIAL_RING_SIZE >> 1);
    g_xoff_limit = (xoff_limit != 0u && xoff_limit <= SERIAL_RING_SIZE)
        ? xoff_limit
        : (SERIAL_RING_SIZE >> 3);
    nt51_serial_clear_stats();
}

WASM_EXPORT
uint32_t nt51_serial_rx_push(uint8_t byte, uint8_t lsr_errors) {
    uint32_t flags = 0u;
    uint32_t high_water;

    if ((lsr_errors & SERIAL_LSR_OE) != 0u) {
        g_err_serial_overrun++;
    }
    if ((lsr_errors & SERIAL_LSR_PE) != 0u) {
        g_err_parity++;
    }
    if ((lsr_errors & SERIAL_LSR_FE) != 0u) {
        g_err_framing++;
    }
    if ((lsr_errors & SERIAL_LSR_BI) != 0u) {
        g_err_break++;
    }

    if (g_rx_count >= SERIAL_RING_SIZE) {
        g_err_buf_overrun++;
        flags |= SERIAL_RX_PUSH_BUF_OVERRUN;
    } else {
        g_rx_buf[g_rx_tail] = byte;
        g_rx_tail = (g_rx_tail + 1u) & SERIAL_RING_MASK;
        g_rx_count++;
        g_stat_rx_total++;
        flags |= SERIAL_RX_PUSH_OK;
    }

    high_water = (g_xoff_limit >= SERIAL_RING_SIZE) ? 0u : (SERIAL_RING_SIZE - g_xoff_limit);
    if (g_rx_count >= high_water) {
        g_rx_xoff_asserted = 1u;
    }
    if (g_rx_xoff_asserted != 0u) {
        flags |= SERIAL_RX_PUSH_XOFF_ASSERTED;
    }
    if (g_rx_count >= SERIAL_RX_80FULL_THRESHOLD) {
        flags |= SERIAL_RX_PUSH_80FULL;
    }
    return flags;
}

WASM_EXPORT
uint32_t nt51_serial_rx_pop(void) {
    uint8_t byte;
    if (g_rx_count == 0u) {
        return 0xFFFFFFFFu;
    }
    byte = g_rx_buf[g_rx_head];
    g_rx_head = (g_rx_head + 1u) & SERIAL_RING_MASK;
    g_rx_count--;
    if (g_rx_xoff_asserted != 0u && g_rx_count <= g_xon_limit) {
        g_rx_xoff_asserted = 0u;
    }
    return (uint32_t)byte;
}

WASM_EXPORT
uint32_t nt51_serial_rx_peek(uint32_t offset) {
    if (offset >= g_rx_count) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_rx_buf[(g_rx_head + offset) & SERIAL_RING_MASK];
}

WASM_EXPORT
uint32_t nt51_serial_rx_count(void) {
    return g_rx_count;
}

WASM_EXPORT
uint32_t nt51_serial_rx_free(void) {
    return SERIAL_RING_SIZE - g_rx_count;
}

WASM_EXPORT
uint32_t nt51_serial_rx_xon_xoff_state(void) {
    return g_rx_xoff_asserted;
}

WASM_EXPORT
uint32_t nt51_serial_tx_push(uint8_t byte) {
    if (g_tx_count >= SERIAL_RING_SIZE) {
        return 0u;
    }
    g_tx_buf[g_tx_tail] = byte;
    g_tx_tail = (g_tx_tail + 1u) & SERIAL_RING_MASK;
    g_tx_count++;
    return 1u;
}

WASM_EXPORT
uint32_t nt51_serial_tx_pop(void) {
    uint8_t byte;
    if (g_tx_count == 0u) {
        return 0xFFFFFFFFu;
    }
    byte = g_tx_buf[g_tx_head];
    g_tx_head = (g_tx_head + 1u) & SERIAL_RING_MASK;
    g_tx_count--;
    g_stat_tx_total++;
    return (uint32_t)byte;
}

WASM_EXPORT
uint32_t nt51_serial_tx_peek(uint32_t offset) {
    if (offset >= g_tx_count) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_tx_buf[(g_tx_head + offset) & SERIAL_RING_MASK];
}

WASM_EXPORT
uint32_t nt51_serial_tx_count(void) {
    return g_tx_count;
}

WASM_EXPORT
uint32_t nt51_serial_tx_free(void) {
    return SERIAL_RING_SIZE - g_tx_count;
}

WASM_EXPORT
uint32_t nt51_serial_purge(uint32_t purge_mask) {
    if ((purge_mask & ~(SERIAL_PURGE_TXABORT | SERIAL_PURGE_RXABORT |
                        SERIAL_PURGE_TXCLEAR | SERIAL_PURGE_RXCLEAR)) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((purge_mask & (SERIAL_PURGE_RXCLEAR | SERIAL_PURGE_RXABORT)) != 0u) {
        g_rx_head = 0u;
        g_rx_tail = 0u;
        g_rx_count = 0u;
        g_rx_xoff_asserted = 0u;
    }
    if ((purge_mask & (SERIAL_PURGE_TXCLEAR | SERIAL_PURGE_TXABORT)) != 0u) {
        g_tx_head = 0u;
        g_tx_tail = 0u;
        g_tx_count = 0u;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t nt51_serial_get_error_counter(uint32_t which) {
    switch (which) {
        case 0u: return g_err_buf_overrun;
        case 1u: return g_err_parity;
        case 2u: return g_err_framing;
        case 3u: return g_err_break;
        case 4u: return g_err_serial_overrun;
        case 5u: return g_stat_rx_total;
        case 6u: return g_stat_tx_total;
        default: return 0u;
    }
}

/*
 * --------------------------------------------------------------------------
 * 5. SERIAL_COMMPROP and IOCTL_SERIAL_* classifier
 *    Matches SerialGetProperties (ioctl.c:2196) and ntddser.h:66-125
 * --------------------------------------------------------------------------
 */

WASM_EXPORT
uint32_t nt51_serial_commprop_field(uint32_t field_id, uint32_t clock_rate, uint32_t rx_queue_size) {
    switch (field_id) {
        case 0u: /* PacketLength (sizeof(SERIAL_COMMPROP) on x86) */
            return 64u;
        case 1u: /* PacketVersion */
            return 2u;
        case 2u: /* ServiceMask */
            return SERIAL_SP_SERIALCOMM;
        case 3u: /* MaxTxQueue */
            return 0u;
        case 4u: /* MaxRxQueue */
            return 0u;
        case 5u: /* MaxBaud */
            return SERIAL_BAUD_USER;
        case 6u: /* ProvSubType */
            return SERIAL_SP_RS232;
        case 7u: /* ProvCapabilities (ioctl.c:2238-2245) */
            return SERIAL_PCF_DTRDSR |
                   SERIAL_PCF_RTSCTS |
                   SERIAL_PCF_CD |
                   SERIAL_PCF_PARITY_CHECK |
                   SERIAL_PCF_XONXOFF |
                   SERIAL_PCF_SETXCHAR |
                   SERIAL_PCF_TOTALTIMEOUTS |
                   SERIAL_PCF_INTTIMEOUTS;
        case 8u: /* SettableParams (ioctl.c:2246-2252) */
            return SERIAL_SP_PARITY |
                   SERIAL_SP_BAUD |
                   SERIAL_SP_DATABITS |
                   SERIAL_SP_STOPBITS |
                   SERIAL_SP_HANDSHAKING |
                   SERIAL_SP_PARITY_CHECK |
                   SERIAL_SP_CARRIER_DETECT;
        case 9u: /* SettableBaud */
            return nt51_serial_supported_bauds_mask(
                clock_rate != 0u ? clock_rate : SERIAL_DEFAULT_CLOCK_RATE);
        case 10u: /* SettableData */
            return SERIAL_DATABITS_5 |
                   SERIAL_DATABITS_6 |
                   SERIAL_DATABITS_7 |
                   SERIAL_DATABITS_8;
        case 11u: /* SettableStopParity */
            return SERIAL_STOPBITS_10 |
                   SERIAL_STOPBITS_15 |
                   SERIAL_STOPBITS_20 |
                   SERIAL_PARITY_NONE |
                   SERIAL_PARITY_ODD |
                   SERIAL_PARITY_EVEN |
                   SERIAL_PARITY_MARK |
                   SERIAL_PARITY_SPACE;
        case 12u: /* CurrentTxQueue */
            return 0u;
        case 13u: /* CurrentRxQueue */
            return (rx_queue_size != 0u) ? rx_queue_size : SERIAL_RING_SIZE;
        default:
            return 0u;
    }
}

WASM_EXPORT
uint32_t nt51_serial_ioctl_function(uint32_t ioctl_code) {
    uint32_t dev = (ioctl_code >> 16) & 0xFFFFu;
    if (dev != FILE_DEVICE_SERIAL_PORT) {
        return 0xFFFFFFFFu;
    }
    if ((ioctl_code & 0x3u) != METHOD_BUFFERED || ((ioctl_code >> 14) & 0x3u) != FILE_ANY_ACCESS) {
        return 0xFFFFFFFFu;
    }
    return (ioctl_code >> 2) & 0x0FFFu;
}

WASM_EXPORT
uint32_t nt51_serial_ioctl_classify(uint32_t ioctl_code) {
    uint32_t dev = (ioctl_code >> 16) & 0xFFFFu;
    uint32_t func;

    if ((ioctl_code & 0x3u) != METHOD_BUFFERED || ((ioctl_code >> 14) & 0x3u) != FILE_ANY_ACCESS) {
        return SERIAL_IOCTL_CLASS_UNKNOWN;
    }

    if (dev == FILE_DEVICE_SERENUM) {
        func = (ioctl_code >> 2) & 0x0FFFu;
        if (func >= 128u && func <= 131u) {
            return SERIAL_IOCTL_CLASS_SERENUM;
        }
        return SERIAL_IOCTL_CLASS_UNKNOWN;
    }

    if (dev != FILE_DEVICE_SERIAL_PORT) {
        return SERIAL_IOCTL_CLASS_UNKNOWN;
    }

    func = (ioctl_code >> 2) & 0x0FFFu;
    switch (func) {
        case 1u:  /* IOCTL_SERIAL_SET_BAUD_RATE */
        case 20u: /* IOCTL_SERIAL_GET_BAUD_RATE */
            return SERIAL_IOCTL_CLASS_BAUD;
        case 3u:  /* IOCTL_SERIAL_SET_LINE_CONTROL */
        case 21u: /* IOCTL_SERIAL_GET_LINE_CONTROL */
            return SERIAL_IOCTL_CLASS_LINE_CONTROL;
        case 24u: /* IOCTL_SERIAL_GET_HANDFLOW */
        case 25u: /* IOCTL_SERIAL_SET_HANDFLOW */
        case 14u: /* IOCTL_SERIAL_SET_XOFF */
        case 15u: /* IOCTL_SERIAL_SET_XON */
            return SERIAL_IOCTL_CLASS_HANDFLOW;
        case 22u: /* IOCTL_SERIAL_GET_CHARS */
        case 23u: /* IOCTL_SERIAL_SET_CHARS */
            return SERIAL_IOCTL_CLASS_CHARS;
        case 7u:  /* IOCTL_SERIAL_SET_TIMEOUTS */
        case 8u:  /* IOCTL_SERIAL_GET_TIMEOUTS */
            return SERIAL_IOCTL_CLASS_TIMEOUTS;
        case 9u:  /* IOCTL_SERIAL_SET_DTR */
        case 10u: /* IOCTL_SERIAL_CLR_DTR */
        case 12u: /* IOCTL_SERIAL_SET_RTS */
        case 13u: /* IOCTL_SERIAL_CLR_RTS */
        case 30u: /* IOCTL_SERIAL_GET_DTRRTS */
        case 37u: /* IOCTL_SERIAL_GET_MODEM_CONTROL */
        case 38u: /* IOCTL_SERIAL_SET_MODEM_CONTROL */
            return SERIAL_IOCTL_CLASS_MODEM_CTRL;
        case 26u: /* IOCTL_SERIAL_GET_MODEMSTATUS */
            return SERIAL_IOCTL_CLASS_MODEM_STATUS;
        case 2u:  /* IOCTL_SERIAL_SET_QUEUE_SIZE */
        case 11u: /* IOCTL_SERIAL_RESET_DEVICE */
        case 19u: /* IOCTL_SERIAL_PURGE */
            return SERIAL_IOCTL_CLASS_QUEUE_PURGE;
        case 27u: /* IOCTL_SERIAL_GET_COMMSTATUS */
            return SERIAL_IOCTL_CLASS_COMM_STATUS;
        case 29u: /* IOCTL_SERIAL_GET_PROPERTIES */
            return SERIAL_IOCTL_CLASS_PROPERTIES;
        case 35u: /* IOCTL_SERIAL_GET_STATS */
        case 36u: /* IOCTL_SERIAL_CLEAR_STATS */
            return SERIAL_IOCTL_CLASS_STATS;
        case 4u:  /* IOCTL_SERIAL_SET_BREAK_ON */
        case 5u:  /* IOCTL_SERIAL_SET_BREAK_OFF */
        case 6u:  /* IOCTL_SERIAL_IMMEDIATE_CHAR */
            return SERIAL_IOCTL_CLASS_BREAK_IMM;
        case 16u: /* IOCTL_SERIAL_GET_WAIT_MASK */
        case 17u: /* IOCTL_SERIAL_SET_WAIT_MASK */
        case 18u: /* IOCTL_SERIAL_WAIT_ON_MASK */
            return SERIAL_IOCTL_CLASS_WAIT_MASK;
        case 32u: /* IOCTL_SERIAL_CONFIG_SIZE */
        case 33u: /* IOCTL_SERIAL_GET_COMMCONFIG */
        case 34u: /* IOCTL_SERIAL_SET_COMMCONFIG */
            return SERIAL_IOCTL_CLASS_COMMCONFIG;
        case 39u: /* IOCTL_SERIAL_SET_FIFO_CONTROL */
            return SERIAL_IOCTL_CLASS_FIFO_CONTROL;
        case 28u: /* IOCTL_SERIAL_XOFF_COUNTER */
            return SERIAL_IOCTL_CLASS_XOFF_COUNTER;
        case 31u: /* IOCTL_SERIAL_LSRMST_INSERT */
            return SERIAL_IOCTL_CLASS_LSRMST;
        default:
            return SERIAL_IOCTL_CLASS_UNKNOWN;
    }
}

WASM_EXPORT
uint32_t nt51_serial_ioctl_is_valid(uint32_t ioctl_code) {
    return (nt51_serial_ioctl_classify(ioctl_code) != SERIAL_IOCTL_CLASS_UNKNOWN) ? 1u : 0u;
}
