/*
 * nt51-irsir.c - Windows XP SP1 IrDA Serial Infrared Driver (irsir.sys)
 * Freestanding C->WASM port of SIR framing, byte-stuffing, CRC-16/CCITT FCS,
 * baud-rate selection, and dongle capability/command helpers.
 *
 * Source references (NT 5.1 XPSP1, net/irda/irsir/):
 *   dongle.h   - IR_TRANSCEIVER_TYPE, NDIS_IRDA_SPEED_*, DONGLE_CAPABILITIES
 *   settings.h - SLOW_IR_* framing constants, GOOD_FCS, MAX_* sizes, turnaround
 *   settings.c - supportedBaudRateTable[NUM_BAUDRATES]
 *   fcs.c      - fcsTable[256], ComputeFCS
 *   convert.c  - EscapeSlowIrData, NdisToIrPacket
 *   irsir.h    - RCV_PROCESS_STATE receive FSM enum
 *   actisys.h  - ACT200L / ACT220L / ACT220LPlus prototypes
 *   actisys.c  - ACT200L_IRDA_SPEEDS, ACT220L_IRDA_SPEEDS,
 *                ACT220LPLUS_IRDA_SPEEDS, Act200L command byte sequences
 *   esi.h      - ESI_QueryCaps / ESI_SetSpeed prototypes
 *   esi.c      - ESI_9680_IRDA_SPEEDS
 *   girbil.c   - GIRBIL_IRDA_SPEEDS
 *   parallax.c - PARALLAX_IRDA_SPEEDS
 *   tekram.c   - TEKRAM_IRDA_SPEEDS
 *   temic.c    - TEMIC_IRDA_SPEEDS
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals, no 64-bit ops.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 irsir constants (settings.h, dongle.h)                      */
/* ------------------------------------------------------------------ */

#define IRSIR_MAJOR_VERSION 5u
#define IRSIR_MINOR_VERSION 0u

/* IR_TRANSCEIVER_TYPE (dongle.h) */
#define IRSIR_DONGLE_STANDARD_UART    0u
#define IRSIR_DONGLE_ACTISYS_200L     1u
#define IRSIR_DONGLE_ACTISYS_220L     2u
#define IRSIR_DONGLE_ACTISYS_220LPLUS 3u
#define IRSIR_DONGLE_AMP_PHASIR       4u
#define IRSIR_DONGLE_ESI_9680         5u
#define IRSIR_DONGLE_PARALLAX         6u
#define IRSIR_DONGLE_TEKRAM_IRMATE210 7u
#define IRSIR_DONGLE_TEMIC_TOIM3232   8u
#define IRSIR_DONGLE_GIRBIL           9u
#define IRSIR_NUM_TRANSCEIVER_TYPES   10u

/* NDIS_IRDA_SPEED_* bitmasks (dongle.h) */
#define NDIS_IRDA_SPEED_2400    (1u << 0)
#define NDIS_IRDA_SPEED_9600    (1u << 1)
#define NDIS_IRDA_SPEED_19200   (1u << 2)
#define NDIS_IRDA_SPEED_38400   (1u << 3)
#define NDIS_IRDA_SPEED_57600   (1u << 4)
#define NDIS_IRDA_SPEED_115200  (1u << 5)
#define NDIS_IRDA_SPEED_576K    (1u << 6)
#define NDIS_IRDA_SPEED_1152K   (1u << 7)
#define NDIS_IRDA_SPEED_4M      (1u << 8)

/* settings.h speed masks */
#define ALL_SLOW_IRDA_SPEEDS ( \
    NDIS_IRDA_SPEED_2400   | \
    NDIS_IRDA_SPEED_9600   | \
    NDIS_IRDA_SPEED_19200  | \
    NDIS_IRDA_SPEED_38400  | \
    NDIS_IRDA_SPEED_57600  | \
    NDIS_IRDA_SPEED_115200 )

/* actisys.c speed masks */
#define ACT200L_IRDA_SPEEDS     ALL_SLOW_IRDA_SPEEDS
#define ACT220L_IRDA_SPEEDS     (NDIS_IRDA_SPEED_9600  | NDIS_IRDA_SPEED_19200 | \
                                 NDIS_IRDA_SPEED_57600 | NDIS_IRDA_SPEED_115200)
#define ACT220LPLUS_IRDA_SPEEDS (ACT220L_IRDA_SPEEDS | NDIS_IRDA_SPEED_38400)

/* esi.c speed mask */
#define ESI_9680_IRDA_SPEEDS    (NDIS_IRDA_SPEED_9600  | NDIS_IRDA_SPEED_19200 | \
                                 NDIS_IRDA_SPEED_115200)

/* BAUDRATE_* indices (settings.h) */
#define BAUDRATE_2400    0u
#define BAUDRATE_9600    1u
#define BAUDRATE_19200   2u
#define BAUDRATE_38400   3u
#define BAUDRATE_57600   4u
#define BAUDRATE_115200  5u
#define BAUDRATE_576000  6u
#define BAUDRATE_1152000 7u
#define BAUDRATE_4000000 8u
#define NUM_BAUDRATES    9u

#define MAX_SPEED_SUPPORTED     115200u
#define DEFAULT_BAUD_RATE       9600u
#define MAX_NUM_EXTRA_BOFS      48u
#define DEFAULT_NUM_EXTRA_BOFS  MAX_NUM_EXTRA_BOFS
#define BITS_PER_CHAR           10u
#define USEC_PER_SEC            1000000u
#define MAX_TURNAROUND_USEC     10000u
#define DEFAULT_TURNAROUND_USEC 5000u
#define MAX_TURNAROUND_BOFS     ((MAX_SPEED_SUPPORTED / BITS_PER_CHAR) * \
                                 MAX_TURNAROUND_USEC / USEC_PER_SEC)

/* IrLAP SIR frame constants (settings.h) */
#define SLOW_IR_BOF_SIZE     1u
#define SLOW_IR_EOF_SIZE     1u
#define SLOW_IR_FCS_SIZE     2u
#define SLOW_IR_ADDR_SIZE    1u
#define SLOW_IR_CONTROL_SIZE 1u
#define SLOW_IR_BOF          0xC0u
#define SLOW_IR_EXTRA_BOF    0xC0u
#define SLOW_IR_EOF          0xC1u
#define SLOW_IR_ESC          0x7Du
#define SLOW_IR_ESC_COMP     0x20u
#define MEDIUM_IR_BOF        0x7Eu
#define MEDIUM_IR_EOF        0x7Eu

/* GOOD_FCS = (USHORT)~0xf0b8 = 0x0f47 (settings.h) */
#define GOOD_FCS 0x0F47u

/* Packet size limits (settings.h) */
#define MAX_I_DATA_SIZE    2048u
#define MAX_NDIS_DATA_SIZE (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE + MAX_I_DATA_SIZE)
#define MAX_RCV_DATA_SIZE  (MAX_NDIS_DATA_SIZE + SLOW_IR_FCS_SIZE)
#define RCV_BUFFER_SIZE    (MAX_RCV_DATA_SIZE + 4u)

#define MAX_POSSIBLE_IR_PACKET_SIZE_FOR_DATA(dataLen) \
    (((dataLen) * 2u) + \
     ((MAX_NUM_EXTRA_BOFS + 1u) * SLOW_IR_BOF_SIZE) + \
     MAX_TURNAROUND_BOFS + \
     SLOW_IR_ADDR_SIZE + \
     SLOW_IR_CONTROL_SIZE + \
     SLOW_IR_FCS_SIZE + \
     SLOW_IR_EOF_SIZE)

#define MAX_IRDA_DATA_SIZE MAX_POSSIBLE_IR_PACKET_SIZE_FOR_DATA(MAX_I_DATA_SIZE)

/* RCV_PROCESS_STATE (irsir.h) */
#define RCV_STATE_READY  0u
#define RCV_STATE_BOF    1u
#define RCV_STATE_EOF    2u
#define RCV_STATE_IN_ESC 3u
#define RCV_STATE_RX     4u

/* NDIS status codes used by dongle QueryCaps/SetSpeed */
#define IRSIR_STATUS_SUCCESS 0x00000000u
#define IRSIR_STATUS_FAILURE 0xC0000001u

/* Static buffer capacities (kept off the 64 KiB wasm stack) */
#define IRSIR_INPUT_BUF_CAP  2056u
#define IRSIR_FRAME_BUF_CAP  4352u
#define IRSIR_DECODE_BUF_CAP 2056u

/* ------------------------------------------------------------------ */
/* Static tables from fcs.c, settings.c, actisys.c                    */
/* ------------------------------------------------------------------ */

/* Exact CRC-16/CCITT (IrLAP) lookup table from net/irda/irsir/fcs.c */
static const uint16_t g_fcs_table[256] = {
    0x0000u, 0x1189u, 0x2312u, 0x329bu, 0x4624u, 0x57adu, 0x6536u, 0x74bfu,
    0x8c48u, 0x9dc1u, 0xaf5au, 0xbed3u, 0xca6cu, 0xdbe5u, 0xe97eu, 0xf8f7u,
    0x1081u, 0x0108u, 0x3393u, 0x221au, 0x56a5u, 0x472cu, 0x75b7u, 0x643eu,
    0x9cc9u, 0x8d40u, 0xbfdbu, 0xae52u, 0xdaedu, 0xcb64u, 0xf9ffu, 0xe876u,
    0x2102u, 0x308bu, 0x0210u, 0x1399u, 0x6726u, 0x76afu, 0x4434u, 0x55bdu,
    0xad4au, 0xbcc3u, 0x8e58u, 0x9fd1u, 0xeb6eu, 0xfae7u, 0xc87cu, 0xd9f5u,
    0x3183u, 0x200au, 0x1291u, 0x0318u, 0x77a7u, 0x662eu, 0x54b5u, 0x453cu,
    0xbdcbu, 0xac42u, 0x9ed9u, 0x8f50u, 0xfbefu, 0xea66u, 0xd8fdu, 0xc974u,
    0x4204u, 0x538du, 0x6116u, 0x709fu, 0x0420u, 0x15a9u, 0x2732u, 0x36bbu,
    0xce4cu, 0xdfc5u, 0xed5eu, 0xfcd7u, 0x8868u, 0x99e1u, 0xab7au, 0xbaf3u,
    0x5285u, 0x430cu, 0x7197u, 0x601eu, 0x14a1u, 0x0528u, 0x37b3u, 0x263au,
    0xdecdu, 0xcf44u, 0xfddfu, 0xec56u, 0x98e9u, 0x8960u, 0xbbfbu, 0xaa72u,
    0x6306u, 0x728fu, 0x4014u, 0x519du, 0x2522u, 0x34abu, 0x0630u, 0x17b9u,
    0xef4eu, 0xfec7u, 0xcc5cu, 0xddd5u, 0xa96au, 0xb8e3u, 0x8a78u, 0x9bf1u,
    0x7387u, 0x620eu, 0x5095u, 0x411cu, 0x35a3u, 0x242au, 0x16b1u, 0x0738u,
    0xffcfu, 0xee46u, 0xdcddu, 0xcd54u, 0xb9ebu, 0xa862u, 0x9af9u, 0x8b70u,
    0x8408u, 0x9581u, 0xa71au, 0xb693u, 0xc22cu, 0xd3a5u, 0xe13eu, 0xf0b7u,
    0x0840u, 0x19c9u, 0x2b52u, 0x3adbu, 0x4e64u, 0x5fedu, 0x6d76u, 0x7cffu,
    0x9489u, 0x8500u, 0xb79bu, 0xa612u, 0xd2adu, 0xc324u, 0xf1bfu, 0xe036u,
    0x18c1u, 0x0948u, 0x3bd3u, 0x2a5au, 0x5ee5u, 0x4f6cu, 0x7df7u, 0x6c7eu,
    0xa50au, 0xb483u, 0x8618u, 0x9791u, 0xe32eu, 0xf2a7u, 0xc03cu, 0xd1b5u,
    0x2942u, 0x38cbu, 0x0a50u, 0x1bd9u, 0x6f66u, 0x7eefu, 0x4c74u, 0x5dfdu,
    0xb58bu, 0xa402u, 0x9699u, 0x8710u, 0xf3afu, 0xe226u, 0xd0bdu, 0xc134u,
    0x39c3u, 0x284au, 0x1ad1u, 0x0b58u, 0x7fe7u, 0x6e6eu, 0x5cf5u, 0x4d7cu,
    0xc60cu, 0xd785u, 0xe51eu, 0xf497u, 0x8028u, 0x91a1u, 0xa33au, 0xb2b3u,
    0x4a44u, 0x5bcdu, 0x6956u, 0x78dfu, 0x0c60u, 0x1de9u, 0x2f72u, 0x3efbu,
    0xd68du, 0xc704u, 0xf59fu, 0xe416u, 0x90a9u, 0x8120u, 0xb3bbu, 0xa232u,
    0x5ac5u, 0x4b4cu, 0x79d7u, 0x685eu, 0x1ce1u, 0x0d68u, 0x3ff3u, 0x2e7au,
    0xe70eu, 0xf687u, 0xc41cu, 0xd595u, 0xa12au, 0xb0a3u, 0x8238u, 0x93b1u,
    0x6b46u, 0x7acfu, 0x4854u, 0x59ddu, 0x2d62u, 0x3cebu, 0x0e70u, 0x1ff9u,
    0xf78fu, 0xe606u, 0xd49du, 0xc514u, 0xb1abu, 0xa022u, 0x92b9u, 0x8330u,
    0x7bc7u, 0x6a4eu, 0x58d5u, 0x495cu, 0x3de3u, 0x2c6au, 0x1ef1u, 0x0f78u
};

/* supportedBaudRateTable from net/irda/irsir/settings.c */
static const uint32_t g_baud_bps[NUM_BAUDRATES] = {
    2400u,
    9600u,
    19200u,
    38400u,
    57600u,
    115200u,
    576000u,
    1152000u,
    4000000u
};

static const uint32_t g_baud_ndis_code[NUM_BAUDRATES] = {
    NDIS_IRDA_SPEED_2400,
    NDIS_IRDA_SPEED_9600,
    NDIS_IRDA_SPEED_19200,
    NDIS_IRDA_SPEED_38400,
    NDIS_IRDA_SPEED_57600,
    NDIS_IRDA_SPEED_115200,
    NDIS_IRDA_SPEED_576K,
    NDIS_IRDA_SPEED_1152K,
    NDIS_IRDA_SPEED_4M
};

/* ACTiSYS ACT-IR200L command sequences from net/irda/irsir/actisys.c */
static const uint8_t g_act200l_reset[1]        = { 0xF0u };
static const uint8_t g_act200l_irda_mode[8]    = { 0x0Bu, 0x53u, 0x47u, 0x63u, 0x74u, 0xD1u, 0x56u, 0xD0u };
static const uint8_t g_act200l_spd_2400[3]     = { 0x8Fu, 0x95u, 0x11u };
static const uint8_t g_act200l_spd_9600[3]     = { 0x87u, 0x91u, 0x11u };
static const uint8_t g_act200l_spd_19200[3]    = { 0x8Bu, 0x90u, 0x11u };
static const uint8_t g_act200l_spd_38400[3]    = { 0x85u, 0x90u, 0x11u };
static const uint8_t g_act200l_spd_57600[3]    = { 0x83u, 0x90u, 0x11u };
static const uint8_t g_act200l_spd_115200[3]   = { 0x81u, 0x90u, 0x11u };

/* Static working buffers and stats */
static uint8_t g_input_buf[IRSIR_INPUT_BUF_CAP];
static uint8_t g_frame_buf[IRSIR_FRAME_BUF_CAP];
static uint8_t g_decode_buf[IRSIR_DECODE_BUF_CAP];

static uint32_t g_stat_encoded_packets = 0u;
static uint32_t g_stat_decoded_packets = 0u;
static uint32_t g_stat_fcs_errors      = 0u;
static uint32_t g_stat_framing_errors  = 0u;
static uint32_t g_stat_escape_bytes    = 0u;
static uint32_t g_stat_bytes_in        = 0u;
static uint32_t g_stat_bytes_out       = 0u;
static uint32_t g_last_rcv_state       = RCV_STATE_READY;
static uint32_t g_last_fcs             = 0u;

/* ------------------------------------------------------------------ */
/* Internal helpers                                                   */
/* ------------------------------------------------------------------ */

static uint32_t escape_slow_ir_byte(uint8_t *dest, uint8_t src)
{
    /* Mirrors EscapeSlowIrData() in net/irda/irsir/convert.c */
    if (src == SLOW_IR_BOF || src == SLOW_IR_EOF || src == SLOW_IR_ESC) {
        dest[0] = (uint8_t)SLOW_IR_ESC;
        dest[1] = (uint8_t)(src ^ SLOW_IR_ESC_COMP);
        g_stat_escape_bytes++;
        return 2u;
    }
    dest[0] = src;
    return 1u;
}

static uint16_t compute_fcs_internal(const uint8_t *data, uint32_t len)
{
    /* Mirrors ComputeFCS() in net/irda/irsir/fcs.c */
    uint16_t fcs = 0xFFFFu;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        fcs = (uint16_t)((fcs >> 8) ^ g_fcs_table[(fcs ^ data[i]) & 0xFFu]);
    }
    return (uint16_t)(~fcs);
}

static uint32_t dongle_speed_mask(uint32_t dongle_type)
{
    switch (dongle_type) {
        case IRSIR_DONGLE_STANDARD_UART:
            return ALL_SLOW_IRDA_SPEEDS;
        case IRSIR_DONGLE_ACTISYS_200L:
            return ACT200L_IRDA_SPEEDS;
        case IRSIR_DONGLE_ACTISYS_220L:
            return ACT220L_IRDA_SPEEDS;
        case IRSIR_DONGLE_ACTISYS_220LPLUS:
            return ACT220LPLUS_IRDA_SPEEDS;
        case IRSIR_DONGLE_AMP_PHASIR:
            return ALL_SLOW_IRDA_SPEEDS;
        case IRSIR_DONGLE_ESI_9680:
            return ESI_9680_IRDA_SPEEDS;
        case IRSIR_DONGLE_PARALLAX:
            return ALL_SLOW_IRDA_SPEEDS;
        case IRSIR_DONGLE_TEKRAM_IRMATE210:
            return ALL_SLOW_IRDA_SPEEDS;
        case IRSIR_DONGLE_TEMIC_TOIM3232:
            return ALL_SLOW_IRDA_SPEEDS;
        case IRSIR_DONGLE_GIRBIL:
            return ALL_SLOW_IRDA_SPEEDS;
        default:
            return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Exported buffer accessors & version                                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irsir_version(void)
{
    return (IRSIR_MAJOR_VERSION << 16) | IRSIR_MINOR_VERSION;
}

WASM_EXPORT uint32_t irsir_input_buf_ptr(void)
{
    return (uint32_t)(uintptr_t)g_input_buf;
}

WASM_EXPORT uint32_t irsir_input_buf_cap(void)
{
    return IRSIR_INPUT_BUF_CAP;
}

WASM_EXPORT uint32_t irsir_frame_buf_ptr(void)
{
    return (uint32_t)(uintptr_t)g_frame_buf;
}

WASM_EXPORT uint32_t irsir_frame_buf_cap(void)
{
    return IRSIR_FRAME_BUF_CAP;
}

WASM_EXPORT uint32_t irsir_decode_buf_ptr(void)
{
    return (uint32_t)(uintptr_t)g_decode_buf;
}

WASM_EXPORT uint32_t irsir_decode_buf_cap(void)
{
    return IRSIR_DECODE_BUF_CAP;
}

WASM_EXPORT void irsir_stats_reset(void)
{
    g_stat_encoded_packets = 0u;
    g_stat_decoded_packets = 0u;
    g_stat_fcs_errors      = 0u;
    g_stat_framing_errors  = 0u;
    g_stat_escape_bytes    = 0u;
    g_stat_bytes_in        = 0u;
    g_stat_bytes_out       = 0u;
    g_last_rcv_state       = RCV_STATE_READY;
    g_last_fcs             = 0u;
}

WASM_EXPORT uint32_t irsir_get_stat(uint32_t stat_id)
{
    switch (stat_id) {
        case 0u: return g_stat_encoded_packets;
        case 1u: return g_stat_decoded_packets;
        case 2u: return g_stat_fcs_errors;
        case 3u: return g_stat_framing_errors;
        case 4u: return g_stat_escape_bytes;
        case 5u: return g_stat_bytes_in;
        case 6u: return g_stat_bytes_out;
        case 7u: return g_last_rcv_state;
        case 8u: return g_last_fcs;
        default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* FCS computation & verification (fcs.c, settings.h)                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irsir_compute_fcs(uint32_t ptr, uint32_t len)
{
    const uint8_t *data = (const uint8_t *)(uintptr_t)ptr;
    if (data == (const uint8_t *)0) {
        return 0xFFFFu;
    }
    return (uint32_t)compute_fcs_internal(data, len);
}

WASM_EXPORT uint32_t irsir_fcs_table_entry(uint32_t idx)
{
    return (uint32_t)g_fcs_table[idx & 0xFFu];
}

WASM_EXPORT uint32_t irsir_good_fcs_const(void)
{
    return GOOD_FCS;
}

/* Verify payload + 2-byte little-endian FCS trailer against GOOD_FCS. */
WASM_EXPORT uint32_t irsir_verify_fcs(uint32_t ptr, uint32_t len)
{
    const uint8_t *data = (const uint8_t *)(uintptr_t)ptr;
    uint16_t raw = 0xFFFFu;
    uint32_t i;

    if (data == (const uint8_t *)0 || len < SLOW_IR_FCS_SIZE) {
        return 0u;
    }

    /* Check uncomplemented residual == 0xF0B8, equivalent to ~raw == GOOD_FCS. */
    for (i = 0u; i < len; i++) {
        raw = (uint16_t)((raw >> 8) ^ g_fcs_table[(raw ^ data[i]) & 0xFFu]);
    }
    g_last_fcs = (uint32_t)(uint16_t)(~raw);
    return (g_last_fcs == GOOD_FCS) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* SIR BOF/EOF/CE byte-stuffing encode & decode (convert.c, irsir.h)  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irsir_max_frame_size(uint32_t data_len)
{
    return MAX_POSSIBLE_IR_PACKET_SIZE_FOR_DATA(data_len);
}

/*
 * Encode an NDIS IrDA packet [A, C, I...] into a Slow-IR framed buffer.
 * Mirrors NdisToIrPacket() in net/irda/irsir/convert.c:
 *   (extra_bofs + turnaround_bofs + 1) * 0xC0 + escaped(data + FCS_lo + FCS_hi) + 0xC1
 * Returns encoded frame length, or 0 on invalid input or buffer overflow.
 */
WASM_EXPORT uint32_t irsir_encode_frame(
    uint32_t src_ptr,
    uint32_t src_len,
    uint32_t dst_ptr,
    uint32_t dst_cap,
    uint32_t extra_bofs,
    uint32_t current_speed,
    uint32_t min_turnaround_usec,
    uint32_t require_turnaround
)
{
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t bofs;
    uint32_t turnaround_bofs = 0u;
    uint32_t total = 0u;
    uint32_t i;
    uint16_t fcs = 0xFFFFu;
    uint32_t needed;

    if (src == (const uint8_t *)0 || dst == (uint8_t *)0) {
        g_stat_framing_errors++;
        return 0u;
    }

    if (src_len < (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE) || src_len > MAX_NDIS_DATA_SIZE) {
        g_stat_framing_errors++;
        return 0u;
    }

    bofs = extra_bofs;
    if (bofs > MAX_NUM_EXTRA_BOFS) {
        bofs = MAX_NUM_EXTRA_BOFS;
    }

    if (require_turnaround != 0u && min_turnaround_usec > 0u) {
        uint32_t spd = current_speed;
        uint32_t usec = min_turnaround_usec;
        if (spd > MAX_SPEED_SUPPORTED) {
            spd = MAX_SPEED_SUPPORTED;
        }
        if (usec > MAX_TURNAROUND_USEC) {
            usec = MAX_TURNAROUND_USEC;
        }
        /* Overflow-safe for spd <= 115200 and usec <= 10000 (convert.c comment) */
        turnaround_bofs = (spd * usec) / (BITS_PER_CHAR * USEC_PER_SEC);
        bofs += turnaround_bofs;
    }

    /* Worst-case space check before writing */
    needed = (bofs + 1u) * SLOW_IR_BOF_SIZE +
             (src_len + SLOW_IR_FCS_SIZE) * 2u +
             SLOW_IR_EOF_SIZE;
    if (needed > dst_cap) {
        g_stat_framing_errors++;
        return 0u;
    }

    /* Prepend extra BOFs + 1 real BOF (0xC0) */
    for (i = 0u; i < bofs + 1u; i++) {
        dst[total++] = (uint8_t)SLOW_IR_BOF;
    }

    /* Single-pass FCS + byte-stuffing (convert.c) */
    for (i = 0u; i < src_len; i++) {
        uint8_t b = src[i];
        fcs = (uint16_t)((fcs >> 8) ^ g_fcs_table[(fcs ^ b) & 0xFFu]);
        total += escape_slow_ir_byte(&dst[total], b);
    }

    fcs = (uint16_t)(~fcs);
    g_last_fcs = (uint32_t)fcs;

    total += escape_slow_ir_byte(&dst[total], (uint8_t)(fcs & 0xFFu));
    total += escape_slow_ir_byte(&dst[total], (uint8_t)((fcs >> 8) & 0xFFu));

    /* Trailing EOF (0xC1) */
    dst[total++] = (uint8_t)SLOW_IR_EOF;

    g_stat_encoded_packets++;
    g_stat_bytes_in += src_len;
    g_stat_bytes_out += total;
    return total;
}

/*
 * Decode a Slow-IR framed buffer back into an NDIS IrDA packet [A, C, I...]
 * using the RCV_PROCESS_STATE FSM from net/irda/irsir/irsir.h.
 * Strips BOF/EOF, unescapes 0x7D ^ 0x20, verifies CRC-16/CCITT FCS against
 * GOOD_FCS, and strips the 2-byte FCS trailer.
 * Returns decoded payload length, or 0 on framing/FCS error.
 */
WASM_EXPORT uint32_t irsir_decode_frame(
    uint32_t src_ptr,
    uint32_t src_len,
    uint32_t dst_ptr,
    uint32_t dst_cap
)
{
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t state = RCV_STATE_READY;
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t payload_len;
    uint16_t raw_fcs = 0xFFFFu;
    uint16_t check_fcs;

    if (src == (const uint8_t *)0 || dst == (uint8_t *)0 || src_len == 0u) {
        g_last_rcv_state = RCV_STATE_READY;
        g_stat_framing_errors++;
        return 0u;
    }

    for (i = 0u; i < src_len; i++) {
        uint8_t b = src[i];

        if (state == RCV_STATE_READY) {
            if (b == SLOW_IR_BOF) {
                state = RCV_STATE_BOF;
                pos = 0u;
            }
        } else if (state == RCV_STATE_BOF) {
            if (b == SLOW_IR_BOF) {
                /* Extra BOF byte, stay in RCV_STATE_BOF */
            } else if (b == SLOW_IR_EOF) {
                state = RCV_STATE_READY;
                pos = 0u;
            } else if (b == SLOW_IR_ESC) {
                state = RCV_STATE_IN_ESC;
            } else {
                if (pos >= dst_cap) {
                    g_last_rcv_state = RCV_STATE_READY;
                    g_stat_framing_errors++;
                    return 0u;
                }
                dst[pos++] = b;
                state = RCV_STATE_RX;
            }
        } else if (state == RCV_STATE_RX) {
            if (b == SLOW_IR_EOF) {
                state = RCV_STATE_EOF;
                break;
            } else if (b == SLOW_IR_BOF) {
                /* Re-sync on unexpected BOF */
                state = RCV_STATE_BOF;
                pos = 0u;
            } else if (b == SLOW_IR_ESC) {
                state = RCV_STATE_IN_ESC;
            } else {
                if (pos >= dst_cap) {
                    g_last_rcv_state = RCV_STATE_READY;
                    g_stat_framing_errors++;
                    return 0u;
                }
                dst[pos++] = b;
            }
        } else if (state == RCV_STATE_IN_ESC) {
            if (b == SLOW_IR_BOF) {
                state = RCV_STATE_BOF;
                pos = 0u;
            } else if (b == SLOW_IR_EOF) {
                g_last_rcv_state = RCV_STATE_READY;
                g_stat_framing_errors++;
                return 0u;
            } else {
                if (pos >= dst_cap) {
                    g_last_rcv_state = RCV_STATE_READY;
                    g_stat_framing_errors++;
                    return 0u;
                }
                dst[pos++] = (uint8_t)(b ^ SLOW_IR_ESC_COMP);
                state = RCV_STATE_RX;
            }
        }
    }

    g_last_rcv_state = state;
    if (state != RCV_STATE_EOF || pos < (SLOW_IR_ADDR_SIZE + SLOW_IR_CONTROL_SIZE + SLOW_IR_FCS_SIZE)) {
        g_stat_framing_errors++;
        return 0u;
    }

    for (i = 0u; i < pos; i++) {
        raw_fcs = (uint16_t)((raw_fcs >> 8) ^ g_fcs_table[(raw_fcs ^ dst[i]) & 0xFFu]);
    }
    check_fcs = (uint16_t)(~raw_fcs);
    g_last_fcs = (uint32_t)check_fcs;

    if (check_fcs != GOOD_FCS) {
        g_stat_fcs_errors++;
        return 0u;
    }

    payload_len = pos - SLOW_IR_FCS_SIZE;
    g_stat_decoded_packets++;
    return payload_len;
}

/* ------------------------------------------------------------------ */
/* Baud-rate capability bitmask & selection (settings.c, dongle.h)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irsir_baud_count(void)
{
    return NUM_BAUDRATES;
}

WASM_EXPORT uint32_t irsir_baud_bps(uint32_t index)
{
    if (index >= NUM_BAUDRATES) {
        return 0u;
    }
    return g_baud_bps[index];
}

WASM_EXPORT uint32_t irsir_baud_mask(uint32_t index)
{
    if (index >= NUM_BAUDRATES) {
        return 0u;
    }
    return g_baud_ndis_code[index];
}

WASM_EXPORT uint32_t irsir_bps_to_mask(uint32_t bps)
{
    uint32_t i;
    for (i = 0u; i < NUM_BAUDRATES; i++) {
        if (g_baud_bps[i] == bps) {
            return g_baud_ndis_code[i];
        }
    }
    return 0u;
}

/*
 * Return the highest baud rate (bps) present in both supported_mask and
 * requested_mask, or 0 if there is no intersection.
 */
WASM_EXPORT uint32_t irsir_select_best_baud(uint32_t supported_mask, uint32_t requested_mask)
{
    uint32_t common = supported_mask & requested_mask;
    uint32_t i;
    if (common == 0u) {
        return 0u;
    }
    for (i = NUM_BAUDRATES; i > 0u; i--) {
        uint32_t idx = i - 1u;
        if ((common & g_baud_ndis_code[idx]) != 0u) {
            return g_baud_bps[idx];
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Dongle capabilities, classifiers & ACT200L commands                */
/* (dongle.h, actisys.c, esi.c, girbil.c, parallax.c, tekram.c,       */
/*  temic.c, settings.h)                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irsir_dongle_count(void)
{
    return IRSIR_NUM_TRANSCEIVER_TYPES;
}

WASM_EXPORT uint32_t irsir_dongle_is_valid(uint32_t dongle_type)
{
    return (dongle_type < IRSIR_NUM_TRANSCEIVER_TYPES) ? 1u : 0u;
}

WASM_EXPORT uint32_t irsir_dongle_is_actisys(uint32_t dongle_type)
{
    return (dongle_type == IRSIR_DONGLE_ACTISYS_200L ||
            dongle_type == IRSIR_DONGLE_ACTISYS_220L ||
            dongle_type == IRSIR_DONGLE_ACTISYS_220LPLUS) ? 1u : 0u;
}

WASM_EXPORT uint32_t irsir_dongle_is_esi(uint32_t dongle_type)
{
    return (dongle_type == IRSIR_DONGLE_ESI_9680) ? 1u : 0u;
}

WASM_EXPORT uint32_t irsir_dongle_speed_mask(uint32_t dongle_type)
{
    return dongle_speed_mask(dongle_type);
}

WASM_EXPORT uint32_t irsir_dongle_turnaround_usec(uint32_t dongle_type)
{
    switch (dongle_type) {
        case IRSIR_DONGLE_STANDARD_UART:
            return 0u;     /* StdUart_QueryCaps in settings.h */
        case IRSIR_DONGLE_TEMIC_TOIM3232:
            return 1000u;  /* TEMIC_QueryCaps in temic.c */
        case IRSIR_DONGLE_ACTISYS_200L:
        case IRSIR_DONGLE_ACTISYS_220L:
        case IRSIR_DONGLE_ACTISYS_220LPLUS:
        case IRSIR_DONGLE_AMP_PHASIR:
        case IRSIR_DONGLE_ESI_9680:
        case IRSIR_DONGLE_PARALLAX:
        case IRSIR_DONGLE_TEKRAM_IRMATE210:
        case IRSIR_DONGLE_GIRBIL:
            return 100u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t irsir_dongle_extra_bofs(uint32_t dongle_type)
{
    (void)dongle_type;
    return 0u;
}

WASM_EXPORT uint32_t irsir_dongle_supports_speed(uint32_t dongle_type, uint32_t bps)
{
    uint32_t mask = dongle_speed_mask(dongle_type);
    uint32_t req = irsir_bps_to_mask(bps);
    if (mask == 0u || req == 0u) {
        return 0u;
    }
    return ((mask & req) != 0u) ? 1u : 0u;
}

/*
 * Write the ACTiSYS ACT-IR200L command sequence (from actisys.c) into dst.
 * cmd_kind: 0=Reset, 1=SetIrDAMode, 2=Speed(bps).
 * Returns byte count written, or 0 for unknown command/speed or small buffer.
 */
WASM_EXPORT uint32_t irsir_act200l_command(
    uint32_t cmd_kind,
    uint32_t bps,
    uint32_t dst_ptr,
    uint32_t dst_cap
)
{
    const uint8_t *src = (const uint8_t *)0;
    uint32_t len = 0u;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t i;

    if (dst == (uint8_t *)0) {
        return 0u;
    }

    if (cmd_kind == 0u) {
        src = g_act200l_reset;
        len = 1u;
    } else if (cmd_kind == 1u) {
        src = g_act200l_irda_mode;
        len = 8u;
    } else if (cmd_kind == 2u) {
        switch (bps) {
            case 2400u:   src = g_act200l_spd_2400;   len = 3u; break;
            case 9600u:   src = g_act200l_spd_9600;   len = 3u; break;
            case 19200u:  src = g_act200l_spd_19200;  len = 3u; break;
            case 38400u:  src = g_act200l_spd_38400;  len = 3u; break;
            case 57600u:  src = g_act200l_spd_57600;  len = 3u; break;
            case 115200u: src = g_act200l_spd_115200; len = 3u; break;
            default: return 0u;
        }
    } else {
        return 0u;
    }

    if (len > dst_cap) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
    return len;
}
