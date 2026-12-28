/*
 * NT 5.1 (Windows XP SP1) IrDA SIR Serial Infrared Driver (irsir.sys)
 * core IrLAP framing, CRC-16/CCITT FCS, receive state machine, and
 * baud-rate negotiation ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/irda/irsir/fcs.c:
 *       fcsTable[256] (reflected CCITT poly 0x8408), ComputeFCS().
 *   - net/irda/irsir/settings.h:
 *       SLOW_IR_BOF (0xC0), SLOW_IR_EXTRA_BOF (0xC0), SLOW_IR_EOF (0xC1),
 *       SLOW_IR_ESC (0x7D), SLOW_IR_ESC_COMP (0x20),
 *       GOOD_FCS ((USHORT)~0xf0b8 = 0x0F47),
 *       ALL_SLOW_IRDA_SPEEDS (0x3F), MAX_SPEED_SUPPORTED (115200),
 *       MAX_NUM_EXTRA_BOFS (48), BITS_PER_CHAR (10),
 *       usec_PER_SEC (1000000), MAX_TURNAROUND_usec (10000),
 *       DEFAULT_TURNAROUND_usec (5000),
 *       SLOW_IR_ADDR_SIZE (1), SLOW_IR_CONTROL_SIZE (1), SLOW_IR_FCS_SIZE (2),
 *       MAX_I_DATA_SIZE (2048), MAX_NDIS_DATA_SIZE (2050),
 *       MAX_RCV_DATA_SIZE (2052), RCV_BUFFER_SIZE (2056).
 *   - net/irda/irsir/settings.c:
 *       supportedBaudRateTable[NUM_BAUDRATES] (2400..4000000 bps).
 *   - net/irda/irsir/dongle.h:
 *       NDIS_IRDA_SPEED_2400..NDIS_IRDA_SPEED_4M bitmasks,
 *       IR_TRANSCEIVER_TYPE enum.
 *   - net/irda/irsir/convert.c:
 *       EscapeSlowIrData(), NdisToIrPacket().
 *   - net/irda/irsir/irsir.h:
 *       RCV_PROCESS_STATE (RCV_STATE_READY..RCV_STATE_RX).
 *   - net/irda/irsir/receive.c:
 *       ProcessData(), DeliverBuffer().
 *
 * Note: drivers/net/irda/irsir/ contains INF/build manifests only; the C
 * implementation lives in net/irda/irsir/.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported parameters use uint8_t/uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 IrDA SIR constants (net/irda/irsir/settings.h) ---- */

#define SLOW_IR_BOF              0xC0U
#define SLOW_IR_EXTRA_BOF        0xC0U /* NT 5.1: avoid 0xFF for HP printer compat */
#define SLOW_IR_EXTRA_BOF_ALT    0xFFU
#define SLOW_IR_EOF              0xC1U
#define SLOW_IR_ESC              0x7DU
#define SLOW_IR_ESC_COMP         0x20U

#define MEDIUM_IR_BOF            0x7EU
#define MEDIUM_IR_EOF            0x7EU

#define SLOW_IR_ADDR_SIZE        1U
#define SLOW_IR_CONTROL_SIZE     1U
#define SLOW_IR_FCS_SIZE         2U
#define SLOW_IR_MIN_FRAME_SIZE   (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE)
#define SLOW_IR_MIN_RX_SIZE      (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE + SLOW_IR_FCS_SIZE)

#define FCS_INIT                 0xFFFFU
#define FCS_GOOD_RAW_RESIDUAL    0xF0B8U
#define GOOD_FCS                 0x0F47U /* (uint16_t)~0xF0B8 */

#define MAX_I_DATA_SIZE          2048U
#define MAX_NDIS_DATA_SIZE       (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE + MAX_I_DATA_SIZE)
#define MAX_RCV_DATA_SIZE        (MAX_NDIS_DATA_SIZE + SLOW_IR_FCS_SIZE)
#define RCV_BUFFER_SIZE          (MAX_RCV_DATA_SIZE + 4U)

#define MAX_NUM_EXTRA_BOFS       48U
#define DEFAULT_NUM_EXTRA_BOFS   MAX_NUM_EXTRA_BOFS
#define MAX_SPEED_SUPPORTED      115200U
#define BITS_PER_CHAR            10U
#define USEC_PER_SEC             1000000U
#define MAX_TURNAROUND_USEC      10000U
#define DEFAULT_TURNAROUND_USEC  5000U
#define MAX_TURNAROUND_BOFS      ((MAX_SPEED_SUPPORTED / BITS_PER_CHAR) * MAX_TURNAROUND_USEC / USEC_PER_SEC)

#define MAX_ENCODED_FRAME_CAP    (MAX_NDIS_DATA_SIZE * 2U + (MAX_NUM_EXTRA_BOFS + 1U) + MAX_TURNAROUND_BOFS + 4U + 1U)
#define RAW_RX_SCRATCH_CAP       4096U

/* ---- Speed bitmasks (net/irda/irsir/dongle.h) ---- */

#define NDIS_IRDA_SPEED_2400     (1U << 0)
#define NDIS_IRDA_SPEED_9600     (1U << 1)
#define NDIS_IRDA_SPEED_19200    (1U << 2)
#define NDIS_IRDA_SPEED_38400    (1U << 3)
#define NDIS_IRDA_SPEED_57600    (1U << 4)
#define NDIS_IRDA_SPEED_115200   (1U << 5)
#define NDIS_IRDA_SPEED_576K     (1U << 6)
#define NDIS_IRDA_SPEED_1152K    (1U << 7)
#define NDIS_IRDA_SPEED_4M       (1U << 8)

#define ALL_SLOW_IRDA_SPEEDS ( \
    NDIS_IRDA_SPEED_2400   | \
    NDIS_IRDA_SPEED_9600   | \
    NDIS_IRDA_SPEED_19200  | \
    NDIS_IRDA_SPEED_38400  | \
    NDIS_IRDA_SPEED_57600  | \
    NDIS_IRDA_SPEED_115200 )

#define NUM_BAUDRATES 9U

/* ---- RX FSM states (net/irda/irsir/irsir.h) ---- */

#define RCV_STATE_READY   0U
#define RCV_STATE_BOF     1U
#define RCV_STATE_EOF     2U
#define RCV_STATE_IN_ESC  3U
#define RCV_STATE_RX      4U

/* ---- Return codes for irda_rx_feed_byte() ---- */

#define RX_EV_NONE        0U
#define RX_EV_FRAME_OK    1U
#define RX_EV_FRAME_DROP  2U
#define RX_EV_ABORT       3U
#define RX_EV_OVERFLOW    4U

/* ---- Static helpers (no libc memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

/* ---- Exact fcsTable from net/irda/irsir/fcs.c (reflected poly 0x8408) ---- */

static const uint16_t g_fcs_table[256] = {
    0x0000U, 0x1189U, 0x2312U, 0x329bU, 0x4624U, 0x57adU, 0x6536U, 0x74bfU,
    0x8c48U, 0x9dc1U, 0xaf5aU, 0xbed3U, 0xca6cU, 0xdbe5U, 0xe97eU, 0xf8f7U,
    0x1081U, 0x0108U, 0x3393U, 0x221aU, 0x56a5U, 0x472cU, 0x75b7U, 0x643eU,
    0x9cc9U, 0x8d40U, 0xbfdbU, 0xae52U, 0xdaedU, 0xcb64U, 0xf9ffU, 0xe876U,
    0x2102U, 0x308bU, 0x0210U, 0x1399U, 0x6726U, 0x76afU, 0x4434U, 0x55bdU,
    0xad4aU, 0xbcc3U, 0x8e58U, 0x9fd1U, 0xeb6eU, 0xfae7U, 0xc87cU, 0xd9f5U,
    0x3183U, 0x200aU, 0x1291U, 0x0318U, 0x77a7U, 0x662eU, 0x54b5U, 0x453cU,
    0xbdcbU, 0xac42U, 0x9ed9U, 0x8f50U, 0xfbefU, 0xea66U, 0xd8fdU, 0xc974U,
    0x4204U, 0x538dU, 0x6116U, 0x709fU, 0x0420U, 0x15a9U, 0x2732U, 0x36bbU,
    0xce4cU, 0xdfc5U, 0xed5eU, 0xfcd7U, 0x8868U, 0x99e1U, 0xab7aU, 0xbaf3U,
    0x5285U, 0x430cU, 0x7197U, 0x601eU, 0x14a1U, 0x0528U, 0x37b3U, 0x263aU,
    0xdecdU, 0xcf44U, 0xfddfU, 0xec56U, 0x98e9U, 0x8960U, 0xbbfbU, 0xaa72U,
    0x6306U, 0x728fU, 0x4014U, 0x519dU, 0x2522U, 0x34abU, 0x0630U, 0x17b9U,
    0xef4eU, 0xfec7U, 0xcc5cU, 0xddd5U, 0xa96aU, 0xb8e3U, 0x8a78U, 0x9bf1U,
    0x7387U, 0x620eU, 0x5095U, 0x411cU, 0x35a3U, 0x242aU, 0x16b1U, 0x0738U,
    0xffcfU, 0xee46U, 0xdcddU, 0xcd54U, 0xb9ebU, 0xa862U, 0x9af9U, 0x8b70U,
    0x8408U, 0x9581U, 0xa71aU, 0xb693U, 0xc22cU, 0xd3a5U, 0xe13eU, 0xf0b7U,
    0x0840U, 0x19c9U, 0x2b52U, 0x3adbU, 0x4e64U, 0x5fedU, 0x6d76U, 0x7cffU,
    0x9489U, 0x8500U, 0xb79bU, 0xa612U, 0xd2adU, 0xc324U, 0xf1bfU, 0xe036U,
    0x18c1U, 0x0948U, 0x3bd3U, 0x2a5aU, 0x5ee5U, 0x4f6cU, 0x7df7U, 0x6c7eU,
    0xa50aU, 0xb483U, 0x8618U, 0x9791U, 0xe32eU, 0xf2a7U, 0xc03cU, 0xd1b5U,
    0x2942U, 0x38cbU, 0x0a50U, 0x1bd9U, 0x6f66U, 0x7eefU, 0x4c74U, 0x5dfdU,
    0xb58bU, 0xa402U, 0x9699U, 0x8710U, 0xf3afU, 0xe226U, 0xd0bdU, 0xc134U,
    0x39c3U, 0x284aU, 0x1ad1U, 0x0b58U, 0x7fe7U, 0x6e6eU, 0x5cf5U, 0x4d7cU,
    0xc60cU, 0xd785U, 0xe51eU, 0xf497U, 0x8028U, 0x91a1U, 0xa33aU, 0xb2b3U,
    0x4a44U, 0x5bcdU, 0x6956U, 0x78dfU, 0x0c60U, 0x1de9U, 0x2f72U, 0x3efbU,
    0xd68dU, 0xc704U, 0xf59fU, 0xe416U, 0x90a9U, 0x8120U, 0xb3bbU, 0xa232U,
    0x5ac5U, 0x4b4cU, 0x79d7U, 0x685eU, 0x1ce1U, 0x0d68U, 0x3ff3U, 0x2e7aU,
    0xe70eU, 0xf687U, 0xc41cU, 0xd595U, 0xa12aU, 0xb0a3U, 0x8238U, 0x93b1U,
    0x6b46U, 0x7acfU, 0x4854U, 0x59ddU, 0x2d62U, 0x3cebU, 0x0e70U, 0x1ff9U,
    0xf78fU, 0xe606U, 0xd49dU, 0xc514U, 0xb1abU, 0xa022U, 0x92b9U, 0x8330U,
    0x7bc7U, 0x6a4eU, 0x58d5U, 0x495cU, 0x3de3U, 0x2c6aU, 0x1ef1U, 0x0f78U
};

/* ---- Baud rate table from net/irda/irsir/settings.c ---- */

typedef struct {
    uint32_t bits_per_sec;
    uint32_t ndis_code;
} baud_rate_entry_t;

static const baud_rate_entry_t g_baud_table[NUM_BAUDRATES] = {
    {    2400U, NDIS_IRDA_SPEED_2400   },
    {    9600U, NDIS_IRDA_SPEED_9600   },
    {   19200U, NDIS_IRDA_SPEED_19200  },
    {   38400U, NDIS_IRDA_SPEED_38400  },
    {   57600U, NDIS_IRDA_SPEED_57600  },
    {  115200U, NDIS_IRDA_SPEED_115200 },
    {  576000U, NDIS_IRDA_SPEED_576K   },
    { 1152000U, NDIS_IRDA_SPEED_1152K  },
    { 4000000U, NDIS_IRDA_SPEED_4M     }
};

/* ---- Static buffers (avoid 64 KiB wasm32 stack limit) ---- */

static uint8_t g_tx_payload[MAX_NDIS_DATA_SIZE];
static uint8_t g_tx_frame[MAX_ENCODED_FRAME_CAP];
static uint8_t g_rx_raw[RAW_RX_SCRATCH_CAP];
static uint8_t g_rx_buf[RCV_BUFFER_SIZE];
static uint8_t g_rx_last_frame[RCV_BUFFER_SIZE];

/* ---- Static RX state machine state ---- */

static uint32_t g_rx_state = RCV_STATE_READY;
static uint32_t g_rx_pos = 0U;
static uint32_t g_rx_last_len = 0U;

static uint32_t g_stat_good = 0U;
static uint32_t g_stat_bad_fcs = 0U;
static uint32_t g_stat_short = 0U;
static uint32_t g_stat_aborts = 0U;
static uint32_t g_stat_overflows = 0U;

/* ---- Buffer accessors for host/JS ---- */

WASM_EXPORT uint32_t irda_tx_payload_ptr(void) { return (uint32_t)(uintptr_t)g_tx_payload; }
WASM_EXPORT uint32_t irda_tx_payload_cap(void) { return MAX_NDIS_DATA_SIZE; }
WASM_EXPORT uint32_t irda_tx_frame_ptr(void)   { return (uint32_t)(uintptr_t)g_tx_frame; }
WASM_EXPORT uint32_t irda_tx_frame_cap(void)   { return MAX_ENCODED_FRAME_CAP; }
WASM_EXPORT uint32_t irda_rx_raw_ptr(void)     { return (uint32_t)(uintptr_t)g_rx_raw; }
WASM_EXPORT uint32_t irda_rx_raw_cap(void)     { return RAW_RX_SCRATCH_CAP; }
WASM_EXPORT uint32_t irda_rx_buf_ptr(void)     { return (uint32_t)(uintptr_t)g_rx_buf; }
WASM_EXPORT uint32_t irda_rx_buf_cap(void)     { return RCV_BUFFER_SIZE; }
WASM_EXPORT uint32_t irda_rx_last_frame_ptr(void) { return (uint32_t)(uintptr_t)g_rx_last_frame; }
WASM_EXPORT uint32_t irda_rx_last_frame_len(void) { return g_rx_last_len; }

WASM_EXPORT void irda_clear_buffers(void) {
    zero_bytes(g_tx_payload, MAX_NDIS_DATA_SIZE);
    zero_bytes(g_tx_frame, MAX_ENCODED_FRAME_CAP);
    zero_bytes(g_rx_raw, RAW_RX_SCRATCH_CAP);
    zero_bytes(g_rx_buf, RCV_BUFFER_SIZE);
    zero_bytes(g_rx_last_frame, RCV_BUFFER_SIZE);
    g_rx_last_len = 0U;
}

/* ---- CRC-16/CCITT FCS helpers (net/irda/irsir/fcs.c) ---- */

WASM_EXPORT uint32_t irda_fcs_table_entry(uint32_t index) {
    return (index < 256U) ? (uint32_t)g_fcs_table[index] : 0U;
}

WASM_EXPORT uint32_t irda_fcs_good_value(void) {
    return GOOD_FCS;
}

WASM_EXPORT uint32_t irda_fcs_raw_residual(void) {
    return FCS_GOOD_RAW_RESIDUAL;
}

WASM_EXPORT uint32_t irda_fcs_update(uint32_t fcs, uint8_t byte) {
    uint16_t cur = (uint16_t)(fcs & 0xFFFFU);
    cur = (uint16_t)((cur >> 8) ^ g_fcs_table[(cur ^ (uint16_t)byte) & 0xFFU]);
    return (uint32_t)cur;
}

WASM_EXPORT uint32_t irda_fcs_compute_raw(uint32_t data_ptr, uint32_t len) {
    const uint8_t *data = (const uint8_t *)(uintptr_t)data_ptr;
    uint16_t fcs = (uint16_t)FCS_INIT;
    uint32_t i;

    if (data == 0 && len > 0U) {
        return 0U;
    }
    for (i = 0; i < len; i++) {
        fcs = (uint16_t)((fcs >> 8) ^ g_fcs_table[(fcs ^ (uint16_t)data[i]) & 0xFFU]);
    }
    return (uint32_t)fcs;
}

WASM_EXPORT uint32_t irda_fcs_compute(uint32_t data_ptr, uint32_t len) {
    uint16_t raw = (uint16_t)irda_fcs_compute_raw(data_ptr, len);
    return (uint32_t)((uint16_t)(~raw));
}

WASM_EXPORT uint32_t irda_fcs_verify(uint32_t data_ptr, uint32_t len) {
    if (len < SLOW_IR_FCS_SIZE) {
        return 0U;
    }
    return (irda_fcs_compute(data_ptr, len) == GOOD_FCS) ? 1U : 0U;
}

/* ---- SIR frame encoder (net/irda/irsir/convert.c) ---- */

static uint32_t escape_slow_ir_byte(uint8_t *dst, uint8_t src) {
    if (src == SLOW_IR_BOF || src == SLOW_IR_EOF || src == SLOW_IR_ESC) {
        dst[0] = (uint8_t)SLOW_IR_ESC;
        dst[1] = (uint8_t)(src ^ SLOW_IR_ESC_COMP);
        return 2U;
    }
    dst[0] = src;
    return 1U;
}

WASM_EXPORT uint32_t irda_escape_byte(uint8_t src, uint32_t out_ptr) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (dst == 0) {
        return 0U;
    }
    return escape_slow_ir_byte(dst, src);
}

WASM_EXPORT uint32_t irda_calc_turnaround_bofs(uint32_t baud_bps, uint32_t turnaround_usec) {
    uint32_t chars_per_sec;
    uint32_t prod;

    if (baud_bps == 0U || turnaround_usec == 0U) {
        return 0U;
    }
    if (baud_bps > MAX_SPEED_SUPPORTED) {
        baud_bps = MAX_SPEED_SUPPORTED;
    }
    if (turnaround_usec > MAX_TURNAROUND_USEC) {
        turnaround_usec = MAX_TURNAROUND_USEC;
    }

    /* (baud_bps * turnaround_usec) / (10 * 1000000), overflow-safe for 32-bit */
    chars_per_sec = baud_bps / BITS_PER_CHAR;
    prod = chars_per_sec * turnaround_usec;
    return prod / USEC_PER_SEC;
}

WASM_EXPORT uint32_t irda_max_encoded_size(uint32_t payload_len) {
    uint32_t i_len = (payload_len > SLOW_IR_MIN_FRAME_SIZE)
        ? (payload_len - SLOW_IR_MIN_FRAME_SIZE)
        : 0U;
    return i_len * 2U +
           (MAX_NUM_EXTRA_BOFS + 1U) +
           MAX_TURNAROUND_BOFS +
           SLOW_IR_ADDR_SIZE * 2U +
           SLOW_IR_CONTROL_SIZE * 2U +
           SLOW_IR_FCS_SIZE * 2U +
           1U;
}

WASM_EXPORT uint32_t irda_encode_frame(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t extra_bofs,
    uint8_t xbof_byte,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint16_t fcs = (uint16_t)FCS_INIT;
    uint32_t pos = 0U;
    uint32_t i;
    uint8_t fill_bof;

    if (payload == 0 || out == 0) {
        return 0U;
    }
    if (payload_len < SLOW_IR_MIN_FRAME_SIZE || payload_len > MAX_NDIS_DATA_SIZE) {
        return 0U;
    }
    if (extra_bofs > MAX_NUM_EXTRA_BOFS) {
        extra_bofs = MAX_NUM_EXTRA_BOFS;
    }

    /*
     * Support caller choosing 0xFF (IrLAP XBOF) or 0xC0 (NT 5.1 default).
     * Passing 0 selects SLOW_IR_EXTRA_BOF (0xC0).
     */
    if (xbof_byte == SLOW_IR_EXTRA_BOF_ALT) {
        fill_bof = (uint8_t)SLOW_IR_EXTRA_BOF_ALT;
    } else {
        fill_bof = (uint8_t)SLOW_IR_EXTRA_BOF;
    }

    if (extra_bofs + 1U > out_cap) {
        return 0U;
    }

    for (i = 0; i < extra_bofs; i++) {
        out[pos++] = fill_bof;
    }
    out[pos++] = (uint8_t)SLOW_IR_BOF;

    for (i = 0; i < payload_len; i++) {
        uint8_t ch = payload[i];
        fcs = (uint16_t)((fcs >> 8) ^ g_fcs_table[(fcs ^ (uint16_t)ch) & 0xFFU]);
        if (pos + 2U > out_cap) {
            return 0U;
        }
        pos += escape_slow_ir_byte(&out[pos], ch);
    }

    fcs = (uint16_t)(~fcs);

    if (pos + 5U > out_cap) {
        return 0U;
    }
    pos += escape_slow_ir_byte(&out[pos], (uint8_t)(fcs & 0xFFU));
    pos += escape_slow_ir_byte(&out[pos], (uint8_t)((fcs >> 8) & 0xFFU));
    out[pos++] = (uint8_t)SLOW_IR_EOF;

    return pos;
}

WASM_EXPORT uint32_t irda_encode_frame_turnaround(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t extra_bofs,
    uint32_t baud_bps,
    uint32_t turnaround_usec,
    uint8_t xbof_byte,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    uint32_t total_bofs;
    if (extra_bofs > MAX_NUM_EXTRA_BOFS) {
        extra_bofs = MAX_NUM_EXTRA_BOFS;
    }
    total_bofs = extra_bofs + irda_calc_turnaround_bofs(baud_bps, turnaround_usec);
    if (total_bofs > MAX_NUM_EXTRA_BOFS) {
        total_bofs = MAX_NUM_EXTRA_BOFS;
    }
    return irda_encode_frame(payload_ptr, payload_len, total_bofs, xbof_byte, out_ptr, out_cap);
}

/* ---- SIR RX state machine (net/irda/irsir/receive.c) ---- */

WASM_EXPORT void irda_rx_reset(void) {
    g_rx_state = RCV_STATE_READY;
    g_rx_pos = 0U;
    g_rx_last_len = 0U;
    g_stat_good = 0U;
    g_stat_bad_fcs = 0U;
    g_stat_short = 0U;
    g_stat_aborts = 0U;
    g_stat_overflows = 0U;
    zero_bytes(g_rx_buf, RCV_BUFFER_SIZE);
    zero_bytes(g_rx_last_frame, RCV_BUFFER_SIZE);
}

WASM_EXPORT uint32_t irda_rx_get_state(void)        { return g_rx_state; }
WASM_EXPORT uint32_t irda_rx_get_buf_pos(void)      { return g_rx_pos; }
WASM_EXPORT uint32_t irda_rx_stat_good(void)        { return g_stat_good; }
WASM_EXPORT uint32_t irda_rx_stat_bad_fcs(void)     { return g_stat_bad_fcs; }
WASM_EXPORT uint32_t irda_rx_stat_short(void)       { return g_stat_short; }
WASM_EXPORT uint32_t irda_rx_stat_aborts(void)      { return g_stat_aborts; }
WASM_EXPORT uint32_t irda_rx_stat_overflows(void)   { return g_stat_overflows; }
WASM_EXPORT uint32_t irda_rx_stat_dropped(void)     { return g_stat_bad_fcs + g_stat_short; }

static uint32_t rx_finalize_frame(void) {
    uint32_t len = g_rx_pos;
    uint16_t fcs;

    g_rx_state = RCV_STATE_READY;
    g_rx_pos = 0U;

    if (len < SLOW_IR_MIN_RX_SIZE) {
        g_stat_short++;
        return RX_EV_FRAME_DROP;
    }

    fcs = (uint16_t)irda_fcs_compute((uint32_t)(uintptr_t)g_rx_buf, len);
    if (fcs != GOOD_FCS) {
        g_stat_bad_fcs++;
        return RX_EV_FRAME_DROP;
    }

    copy_bytes(g_rx_last_frame, g_rx_buf, len);
    g_rx_last_len = len;
    g_stat_good++;
    return RX_EV_FRAME_OK;
}

WASM_EXPORT uint32_t irda_rx_feed_byte(uint8_t ch) {
    switch (g_rx_state) {
        case RCV_STATE_READY:
            if (ch == SLOW_IR_BOF) {
                g_rx_state = RCV_STATE_BOF;
                g_rx_pos = 0U;
            }
            return RX_EV_NONE;

        case RCV_STATE_BOF:
            if (ch == SLOW_IR_EOF) {
                g_rx_state = RCV_STATE_READY;
                g_rx_pos = 0U;
                return RX_EV_NONE;
            }
            if (ch == SLOW_IR_ESC) {
                g_rx_state = RCV_STATE_IN_ESC;
                g_rx_pos = 0U;
                return RX_EV_NONE;
            }
            if (ch == SLOW_IR_BOF) {
                return RX_EV_NONE;
            }
            g_rx_buf[0] = ch;
            g_rx_pos = 1U;
            g_rx_state = RCV_STATE_RX;
            return RX_EV_NONE;

        case RCV_STATE_IN_ESC:
            if (ch == SLOW_IR_ESC || ch == SLOW_IR_EOF) {
                g_rx_state = RCV_STATE_READY;
                g_rx_pos = 0U;
                g_stat_aborts++;
                return RX_EV_ABORT;
            }
            if (ch == SLOW_IR_BOF) {
                g_rx_state = RCV_STATE_BOF;
                g_rx_pos = 0U;
                g_stat_aborts++;
                return RX_EV_ABORT;
            }
            if (g_rx_pos >= MAX_RCV_DATA_SIZE) {
                g_rx_state = RCV_STATE_READY;
                g_rx_pos = 0U;
                g_stat_overflows++;
                return RX_EV_OVERFLOW;
            }
            g_rx_buf[g_rx_pos++] = (uint8_t)(ch ^ SLOW_IR_ESC_COMP);
            g_rx_state = RCV_STATE_RX;
            return RX_EV_NONE;

        case RCV_STATE_RX:
            if (ch == SLOW_IR_BOF) {
                g_rx_state = RCV_STATE_BOF;
                g_rx_pos = 0U;
                g_stat_aborts++;
                return RX_EV_ABORT;
            }
            if (ch == SLOW_IR_ESC) {
                g_rx_state = RCV_STATE_IN_ESC;
                return RX_EV_NONE;
            }
            if (ch == SLOW_IR_EOF) {
                return rx_finalize_frame();
            }
            if (g_rx_pos >= MAX_RCV_DATA_SIZE) {
                g_rx_state = RCV_STATE_READY;
                g_rx_pos = 0U;
                g_stat_overflows++;
                return RX_EV_OVERFLOW;
            }
            g_rx_buf[g_rx_pos++] = ch;
            return RX_EV_NONE;

        default:
            g_rx_state = RCV_STATE_READY;
            g_rx_pos = 0U;
            return RX_EV_ABORT;
    }
}

WASM_EXPORT uint32_t irda_rx_process_buffer(uint32_t raw_ptr, uint32_t raw_len) {
    const uint8_t *raw = (const uint8_t *)(uintptr_t)raw_ptr;
    uint32_t good_count = 0U;
    uint32_t i;

    if (raw == 0 && raw_len > 0U) {
        return 0U;
    }
    for (i = 0; i < raw_len; i++) {
        if (irda_rx_feed_byte(raw[i]) == RX_EV_FRAME_OK) {
            good_count++;
        }
    }
    return good_count;
}

/* ---- Baud rate table and negotiator (settings.c / dongle.h) ---- */

WASM_EXPORT uint32_t irda_baud_count(void) {
    return NUM_BAUDRATES;
}

WASM_EXPORT uint32_t irda_all_slow_speeds_mask(void) {
    return ALL_SLOW_IRDA_SPEEDS;
}

WASM_EXPORT uint32_t irda_baud_bps(uint32_t index) {
    return (index < NUM_BAUDRATES) ? g_baud_table[index].bits_per_sec : 0U;
}

WASM_EXPORT uint32_t irda_baud_mask(uint32_t index) {
    return (index < NUM_BAUDRATES) ? g_baud_table[index].ndis_code : 0U;
}

WASM_EXPORT uint32_t irda_baud_to_mask(uint32_t bps) {
    uint32_t i;
    for (i = 0; i < NUM_BAUDRATES; i++) {
        if (g_baud_table[i].bits_per_sec == bps) {
            return g_baud_table[i].ndis_code;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t irda_mask_to_max_bps(uint32_t mask) {
    uint32_t i = NUM_BAUDRATES;
    while (i > 0U) {
        i--;
        if ((mask & g_baud_table[i].ndis_code) != 0U) {
            return g_baud_table[i].bits_per_sec;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t irda_negotiate_baud(uint32_t local_mask, uint32_t peer_mask) {
    return irda_mask_to_max_bps(local_mask & peer_mask);
}

WASM_EXPORT uint32_t irda_negotiate_sir_baud(uint32_t local_mask, uint32_t peer_mask) {
    return irda_mask_to_max_bps(local_mask & peer_mask & ALL_SLOW_IRDA_SPEEDS);
}

WASM_EXPORT uint32_t irda_min_xbofs_for_baud(uint32_t baud_bps, uint32_t turnaround_usec) {
    uint32_t bofs = irda_calc_turnaround_bofs(baud_bps, turnaround_usec);
    return (bofs > MAX_NUM_EXTRA_BOFS) ? MAX_NUM_EXTRA_BOFS : bofs;
}
