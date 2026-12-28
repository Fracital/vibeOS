/*
 * NT 5.1 (Windows XP) KD64 Kernel Debugger Packet Protocol
 * (base/ntos/kd64, base/boot/kdcom, public/halkit/inc/ntdbg.h)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/halkit/inc/ntdbg.h:
 *       KD_PACKET, PACKET_MAX_SIZE, INITIAL_PACKET_ID, SYNC_PACKET_ID,
 *       BREAKIN_PACKET, BREAKIN_PACKET_BYTE, PACKET_LEADER, PACKET_LEADER_BYTE,
 *       CONTROL_PACKET_LEADER, CONTROL_PACKET_LEADER_BYTE,
 *       PACKET_TRAILING_BYTE, PACKET_TYPE_*,
 *       DbgKd*StateChange, DbgKd*Manipulate, DbgKd*Io,
 *       DbgKdPrintTraceApi, DbgKdRequestHardwareBp, DbgKdReleaseHardwareBp,
 *       DbgKdCreateFileApi..DbgKdCloseFileApi,
 *       DBGKD_DEBUG_IO, DBGKD_MANIPULATE_STATE64, DBGKD_READ_MEMORY64,
 *       DBGKD_WRITE_MEMORY64, DBGKD_WRITE_BREAKPOINT64,
 *       DBGKD_RESTORE_BREAKPOINT, DBGKD_CONTINUE, DBGKD_READ_WRITE_IO64,
 *       DBGKD_QUERY_MEMORY
 *   - base/ntos/inc/kddll.h:
 *       KD_CONTEXT, KDP_PACKET_RECEIVED, KDP_PACKET_TIMEOUT, KDP_PACKET_RESEND
 *   - base/boot/kdcom/kdcom.c:
 *       KdDebuggerInitialize0 initial IDs:
 *         NextPacketIdToSend = INITIAL_PACKET_ID | SYNC_PACKET_ID (0x80800800)
 *         PacketIdExpected   = INITIAL_PACKET_ID                  (0x80800000)
 *   - base/boot/kdcom/kdcomio.c:
 *       KdpComputeChecksum, KdCompReceivePacketLeader, KdpSendControlPacket,
 *       KdReceivePacket, KdSendPacket state machine
 *   - base/ntos/kd64/kddbgio.c:
 *       KdpPrintString, KdpPromptString DBGKD_DEBUG_IO framing & truncation
 *   - base/ntos/kd64/kdp.h:
 *       MAXIMUM_RETRIES, DBGKD_MAX_SPECIAL_CALLS, KD_MAX_REMOTE_FILES
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint64_t ULONG64;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- KD protocol constants (public/halkit/inc/ntdbg.h) ---- */

#define PACKET_MAX_SIZE                 4000u
#define INITIAL_PACKET_ID               0x80800000u
#define SYNC_PACKET_ID                  0x00000800u
#define KD64_INITIAL_SEND_PACKET_ID     (INITIAL_PACKET_ID | SYNC_PACKET_ID)

#define BREAKIN_PACKET                  0x62626262u
#define BREAKIN_PACKET_BYTE             ((BYTE)0x62u)

#define PACKET_LEADER                   0x30303030u
#define PACKET_LEADER_BYTE              ((BYTE)0x30u)

#define CONTROL_PACKET_LEADER           0x69696969u
#define CONTROL_PACKET_LEADER_BYTE      ((BYTE)0x69u)

#define PACKET_TRAILING_BYTE            ((BYTE)0xAAu)

/* Packet types */
#define PACKET_TYPE_UNUSED              0u
#define PACKET_TYPE_KD_STATE_CHANGE32   1u
#define PACKET_TYPE_KD_STATE_MANIPULATE 2u
#define PACKET_TYPE_KD_DEBUG_IO         3u
#define PACKET_TYPE_KD_ACKNOWLEDGE      4u
#define PACKET_TYPE_KD_RESEND           5u
#define PACKET_TYPE_KD_RESET            6u
#define PACKET_TYPE_KD_STATE_CHANGE64   7u
#define PACKET_TYPE_KD_POLL_BREAKIN     8u
#define PACKET_TYPE_KD_TRACE_IO         9u
#define PACKET_TYPE_KD_CONTROL_REQUEST  10u
#define PACKET_TYPE_KD_FILE_IO          11u
#define PACKET_TYPE_MAX                 12u

/* Receive status codes (base/ntos/inc/kddll.h) */
#define KDP_PACKET_RECEIVED             0u
#define KDP_PACKET_TIMEOUT              1u
#define KDP_PACKET_RESEND               2u

/* Validation error codes returned by kd64_validate_packet */
#define KD64_VALID_OK                   0
#define KD64_ERR_SHORT                  (-1)
#define KD64_ERR_LEADER                 (-2)
#define KD64_ERR_TYPE                   (-3)
#define KD64_ERR_SIZE                   (-4)
#define KD64_ERR_TRAILING               (-5)
#define KD64_ERR_CHECKSUM               (-6)
#define KD64_ERR_ID_INVALID             (-7)
#define KD64_ERR_ID_MISMATCH            (-8)
#define KD64_ERR_TYPE_MISMATCH          (-9)

/* State change API numbers */
#define DbgKdMinimumStateChange         0x00003030u
#define DbgKdExceptionStateChange       0x00003030u
#define DbgKdLoadSymbolsStateChange     0x00003031u
#define DbgKdCommandStringStateChange   0x00003032u
#define DbgKdMaximumStateChange         0x00003033u

/* State manipulation API numbers */
#define DbgKdMinimumManipulate              0x00003130u
#define DbgKdReadVirtualMemoryApi           0x00003130u
#define DbgKdWriteVirtualMemoryApi          0x00003131u
#define DbgKdGetContextApi                  0x00003132u
#define DbgKdSetContextApi                  0x00003133u
#define DbgKdWriteBreakPointApi             0x00003134u
#define DbgKdRestoreBreakPointApi           0x00003135u
#define DbgKdContinueApi                    0x00003136u
#define DbgKdReadControlSpaceApi            0x00003137u
#define DbgKdWriteControlSpaceApi           0x00003138u
#define DbgKdReadIoSpaceApi                 0x00003139u
#define DbgKdWriteIoSpaceApi                0x0000313Au
#define DbgKdRebootApi                      0x0000313Bu
#define DbgKdContinueApi2                   0x0000313Cu
#define DbgKdReadPhysicalMemoryApi          0x0000313Du
#define DbgKdWritePhysicalMemoryApi         0x0000313Eu
#define DbgKdSetSpecialCallApi              0x00003140u
#define DbgKdClearSpecialCallsApi           0x00003141u
#define DbgKdSetInternalBreakPointApi       0x00003142u
#define DbgKdGetInternalBreakPointApi       0x00003143u
#define DbgKdReadIoSpaceExtendedApi         0x00003144u
#define DbgKdWriteIoSpaceExtendedApi        0x00003145u
#define DbgKdGetVersionApi                  0x00003146u
#define DbgKdWriteBreakPointExApi           0x00003147u
#define DbgKdRestoreBreakPointExApi         0x00003148u
#define DbgKdCauseBugCheckApi               0x00003149u
#define DbgKdSwitchProcessor                0x00003150u
#define DbgKdPageInApi                      0x00003151u
#define DbgKdReadMachineSpecificRegister    0x00003152u
#define DbgKdWriteMachineSpecificRegister   0x00003153u
#define OldVlm1                             0x00003154u
#define OldVlm2                             0x00003155u
#define DbgKdSearchMemoryApi                0x00003156u
#define DbgKdGetBusDataApi                  0x00003157u
#define DbgKdSetBusDataApi                  0x00003158u
#define DbgKdCheckLowMemoryApi              0x00003159u
#define DbgKdClearAllInternalBreakpointsApi 0x0000315Au
#define DbgKdFillMemoryApi                  0x0000315Bu
#define DbgKdQueryMemoryApi                 0x0000315Cu
#define DbgKdMaximumManipulate              0x0000315Du

/* Debug I/O API numbers */
#define DbgKdPrintStringApi             0x00003230u
#define DbgKdGetStringApi               0x00003231u

/* Trace I/O API numbers */
#define DbgKdPrintTraceApi              0x00003330u

/* Control request API numbers */
#define DbgKdRequestHardwareBp          0x00004300u
#define DbgKdReleaseHardwareBp          0x00004301u

/* File I/O API numbers */
#define DbgKdCreateFileApi              0x00003430u
#define DbgKdReadFileApi                0x00003431u
#define DbgKdWriteFileApi               0x00003432u
#define DbgKdCloseFileApi               0x00003433u

/* Exact wire sizes */
#define KD64_HEADER_SIZE                16u
#define KD64_DEBUG_IO_SIZE              16u
#define KD64_MANIPULATE64_HDR_SIZE      16u
#define KD64_MANIPULATE64_UNION_SIZE    40u
#define KD64_MANIPULATE64_SIZE          (KD64_MANIPULATE64_HDR_SIZE + KD64_MANIPULATE64_UNION_SIZE)

/* Default retry count from kdcomio.c */
#define KD64_INITIAL_RETRY_COUNT        5u
#define KD64_MAXIMUM_RETRIES            20u

/* Ring buffer sizes (must be powers of 2) */
#define KD64_RING_SIZE                  16384u
#define KD64_RING_MASK                  (KD64_RING_SIZE - 1u)

/* Static scratch buffers */
#define KD64_TX_BUF_SIZE                8192u
#define KD64_RX_BUF_SIZE                8192u
#define KD64_MSG_BUF_SIZE               PACKET_MAX_SIZE
#define KD64_SCRATCH_BUF_SIZE           512u

/* ---- Static state and pools ---- */

typedef struct _KD64_RING {
    BYTE  buf[KD64_RING_SIZE];
    ULONG head;
    ULONG tail;
} KD64_RING;

typedef struct _KD64_STATE {
    ULONG   next_packet_id_to_send;
    ULONG   packet_id_expected;
    ULONG   retry_count;
    ULONG   default_retries;
    BOOLEAN control_c_pending;
    BOOLEAN debugger_not_present;
    ULONG   tx_packets;
    ULONG   rx_packets;
    ULONG   tx_acks;
    ULONG   rx_acks;
    ULONG   resends;
    ULONG   resets;
    ULONG   checksum_errors;
} KD64_STATE;

static KD64_STATE g_kd_state;
static KD64_RING  g_rx_ring;
static KD64_RING  g_tx_ring;
static BYTE       g_tx_buf[KD64_TX_BUF_SIZE];
static BYTE       g_rx_buf[KD64_RX_BUF_SIZE];
static BYTE       g_msg_buf[KD64_MSG_BUF_SIZE];
static BYTE       g_scratch_buf[KD64_SCRATCH_BUF_SIZE];

/* ---- Freestanding byte/endian helpers ---- */

static void kd_zero(BYTE *dst, ULONG len) {
    ULONG i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void kd_copy(BYTE *dst, const BYTE *src, ULONG len) {
    ULONG i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static USHORT kd_read_u16_le(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static ULONG kd_read_u32_le(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static void kd_write_u16_le(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void kd_write_u32_le(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- Internal ring buffer primitives ---- */

static ULONG ring_available(const KD64_RING *r) {
    return (r->head - r->tail) & KD64_RING_MASK;
}

static ULONG ring_free(const KD64_RING *r) {
    return (KD64_RING_SIZE - 1u) - ring_available(r);
}

static ULONG ring_write(KD64_RING *r, const BYTE *data, ULONG len) {
    ULONG avail = ring_free(r);
    ULONG n = (len < avail) ? len : avail;
    ULONG i;
    for (i = 0u; i < n; i++) {
        r->buf[r->head] = data[i];
        r->head = (r->head + 1u) & KD64_RING_MASK;
    }
    return n;
}

static ULONG ring_read(KD64_RING *r, BYTE *out, ULONG len) {
    ULONG avail = ring_available(r);
    ULONG n = (len < avail) ? len : avail;
    ULONG i;
    for (i = 0u; i < n; i++) {
        if (out != NULL) {
            out[i] = r->buf[r->tail];
        }
        r->tail = (r->tail + 1u) & KD64_RING_MASK;
    }
    return n;
}

static int ring_get_byte(KD64_RING *r, BYTE *out) {
    if (r->head == r->tail) {
        return 0;
    }
    *out = r->buf[r->tail];
    r->tail = (r->tail + 1u) & KD64_RING_MASK;
    return 1;
}

static int ring_put_byte(KD64_RING *r, BYTE b) {
    ULONG next = (r->head + 1u) & KD64_RING_MASK;
    if (next == r->tail) {
        return 0;
    }
    r->buf[r->head] = b;
    r->head = next;
    return 1;
}

/* ---- Static buffer accessors ---- */

WASM_EXPORT BYTE *kd64_get_tx_buf(void) { return g_tx_buf; }
WASM_EXPORT ULONG kd64_get_tx_buf_size(void) { return KD64_TX_BUF_SIZE; }
WASM_EXPORT BYTE *kd64_get_rx_buf(void) { return g_rx_buf; }
WASM_EXPORT ULONG kd64_get_rx_buf_size(void) { return KD64_RX_BUF_SIZE; }
WASM_EXPORT BYTE *kd64_get_msg_buf(void) { return g_msg_buf; }
WASM_EXPORT ULONG kd64_get_msg_buf_size(void) { return KD64_MSG_BUF_SIZE; }
WASM_EXPORT BYTE *kd64_get_scratch_buf(void) { return g_scratch_buf; }
WASM_EXPORT ULONG kd64_get_scratch_buf_size(void) { return KD64_SCRATCH_BUF_SIZE; }

/* ---- Protocol constant getters ---- */

WASM_EXPORT ULONG kd64_const_packet_leader(void) { return PACKET_LEADER; }
WASM_EXPORT ULONG kd64_const_control_packet_leader(void) { return CONTROL_PACKET_LEADER; }
WASM_EXPORT ULONG kd64_const_breakin_packet(void) { return BREAKIN_PACKET; }
WASM_EXPORT BYTE  kd64_const_trailing_byte(void) { return PACKET_TRAILING_BYTE; }
WASM_EXPORT ULONG kd64_const_packet_max_size(void) { return PACKET_MAX_SIZE; }
WASM_EXPORT ULONG kd64_const_initial_packet_id(void) { return INITIAL_PACKET_ID; }
WASM_EXPORT ULONG kd64_const_sync_packet_id(void) { return SYNC_PACKET_ID; }
WASM_EXPORT ULONG kd64_const_initial_send_packet_id(void) { return KD64_INITIAL_SEND_PACKET_ID; }
WASM_EXPORT ULONG kd64_const_header_size(void) { return KD64_HEADER_SIZE; }
WASM_EXPORT ULONG kd64_const_debug_io_size(void) { return KD64_DEBUG_IO_SIZE; }
WASM_EXPORT ULONG kd64_const_manipulate64_size(void) { return KD64_MANIPULATE64_SIZE; }

/* ---- API number classifiers ---- */

WASM_EXPORT BOOLEAN kd64_is_valid_packet_type(ULONG packet_type) {
    return (packet_type >= PACKET_TYPE_KD_STATE_CHANGE32 &&
            packet_type < PACKET_TYPE_MAX) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_control_packet_type(ULONG packet_type) {
    return (packet_type == PACKET_TYPE_KD_ACKNOWLEDGE ||
            packet_type == PACKET_TYPE_KD_RESEND ||
            packet_type == PACKET_TYPE_KD_RESET) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_state_change_api(ULONG api_number) {
    return (api_number >= DbgKdMinimumStateChange &&
            api_number < DbgKdMaximumStateChange) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_manipulate_api(ULONG api_number) {
    if (api_number < DbgKdMinimumManipulate || api_number >= DbgKdMaximumManipulate) {
        return FALSE;
    }
    /* 0x313F (DbgKdQuerySpecialCallsApi) is commented out in NT 5.1 ntdbg.h. */
    if (api_number == 0x0000313Fu) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_debug_io_api(ULONG api_number) {
    return (api_number == DbgKdPrintStringApi ||
            api_number == DbgKdGetStringApi) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_trace_io_api(ULONG api_number) {
    return (api_number == DbgKdPrintTraceApi) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_control_request_api(ULONG api_number) {
    return (api_number == DbgKdRequestHardwareBp ||
            api_number == DbgKdReleaseHardwareBp) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN kd64_is_valid_file_io_api(ULONG api_number) {
    return (api_number >= DbgKdCreateFileApi &&
            api_number <= DbgKdCloseFileApi) ? TRUE : FALSE;
}

/* ---- Exact KdpComputeChecksum (base/boot/kdcom/kdcomio.c) ---- */

WASM_EXPORT ULONG KdpComputeChecksum(const BYTE *buf, ULONG len) {
    ULONG checksum = 0u;
    ULONG i;
    if (buf == NULL) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        checksum += (ULONG)buf[i];
    }
    return checksum;
}

WASM_EXPORT ULONG kd64_compute_checksum_2(
    const BYTE *hdr,
    ULONG hdr_len,
    const BYTE *data,
    ULONG data_len
) {
    return KdpComputeChecksum(hdr, hdr_len) + KdpComputeChecksum(data, data_len);
}

/* ---- State lifecycle & getters ---- */

WASM_EXPORT void kd64_reset(void) {
    g_kd_state.next_packet_id_to_send = KD64_INITIAL_SEND_PACKET_ID;
    g_kd_state.packet_id_expected = INITIAL_PACKET_ID;
    g_kd_state.retry_count = KD64_INITIAL_RETRY_COUNT;
    g_kd_state.default_retries = KD64_MAXIMUM_RETRIES;
    g_kd_state.control_c_pending = FALSE;
    g_kd_state.debugger_not_present = FALSE;
    g_kd_state.tx_packets = 0u;
    g_kd_state.rx_packets = 0u;
    g_kd_state.tx_acks = 0u;
    g_kd_state.rx_acks = 0u;
    g_kd_state.resends = 0u;
    g_kd_state.resets = 0u;
    g_kd_state.checksum_errors = 0u;
    g_rx_ring.head = 0u;
    g_rx_ring.tail = 0u;
    g_tx_ring.head = 0u;
    g_tx_ring.tail = 0u;
}

WASM_EXPORT ULONG kd64_get_next_packet_id_to_send(void) { return g_kd_state.next_packet_id_to_send; }
WASM_EXPORT ULONG kd64_get_packet_id_expected(void) { return g_kd_state.packet_id_expected; }
WASM_EXPORT void  kd64_set_next_packet_id_to_send(ULONG id) { g_kd_state.next_packet_id_to_send = id; }
WASM_EXPORT void  kd64_set_packet_id_expected(ULONG id) { g_kd_state.packet_id_expected = id; }
WASM_EXPORT ULONG kd64_get_retry_count(void) { return g_kd_state.retry_count; }
WASM_EXPORT ULONG kd64_get_default_retries(void) { return g_kd_state.default_retries; }
WASM_EXPORT void  kd64_set_default_retries(ULONG n) { g_kd_state.default_retries = n; }
WASM_EXPORT BYTE  kd64_get_control_c_pending(void) { return g_kd_state.control_c_pending; }
WASM_EXPORT void  kd64_set_control_c_pending(BYTE v) { g_kd_state.control_c_pending = v ? TRUE : FALSE; }
WASM_EXPORT BYTE  kd64_get_debugger_not_present(void) { return g_kd_state.debugger_not_present; }

WASM_EXPORT ULONG kd64_get_stats_tx_packets(void) { return g_kd_state.tx_packets; }
WASM_EXPORT ULONG kd64_get_stats_rx_packets(void) { return g_kd_state.rx_packets; }
WASM_EXPORT ULONG kd64_get_stats_tx_acks(void) { return g_kd_state.tx_acks; }
WASM_EXPORT ULONG kd64_get_stats_rx_acks(void) { return g_kd_state.rx_acks; }
WASM_EXPORT ULONG kd64_get_stats_resends(void) { return g_kd_state.resends; }
WASM_EXPORT ULONG kd64_get_stats_resets(void) { return g_kd_state.resets; }
WASM_EXPORT ULONG kd64_get_stats_checksum_errors(void) { return g_kd_state.checksum_errors; }

/* ---- Exported RX / TX ring buffer API ---- */

WASM_EXPORT void  kd64_rx_ring_reset(void) { g_rx_ring.head = 0u; g_rx_ring.tail = 0u; }
WASM_EXPORT ULONG kd64_rx_ring_write(const BYTE *data, ULONG len) {
    if (data == NULL || len == 0u) { return 0u; }
    return ring_write(&g_rx_ring, data, len);
}
WASM_EXPORT ULONG kd64_rx_ring_read(BYTE *out, ULONG len) {
    if (len == 0u) { return 0u; }
    return ring_read(&g_rx_ring, out, len);
}
WASM_EXPORT ULONG kd64_rx_ring_available(void) { return ring_available(&g_rx_ring); }
WASM_EXPORT ULONG kd64_rx_ring_free(void) { return ring_free(&g_rx_ring); }
WASM_EXPORT int   kd64_rx_ring_peek(ULONG offset) {
    if (offset >= ring_available(&g_rx_ring)) { return -1; }
    return (int)g_rx_ring.buf[(g_rx_ring.tail + offset) & KD64_RING_MASK];
}

WASM_EXPORT void  kd64_tx_ring_reset(void) { g_tx_ring.head = 0u; g_tx_ring.tail = 0u; }
WASM_EXPORT ULONG kd64_tx_ring_write(const BYTE *data, ULONG len) {
    if (data == NULL || len == 0u) { return 0u; }
    return ring_write(&g_tx_ring, data, len);
}
WASM_EXPORT ULONG kd64_tx_ring_read(BYTE *out, ULONG len) {
    if (len == 0u) { return 0u; }
    return ring_read(&g_tx_ring, out, len);
}
WASM_EXPORT ULONG kd64_tx_ring_available(void) { return ring_available(&g_tx_ring); }
WASM_EXPORT ULONG kd64_tx_ring_free(void) { return ring_free(&g_tx_ring); }

/* ---- KD_PACKET pack / parse / validate ---- */

WASM_EXPORT ULONG kd64_pack_header(
    BYTE *out,
    ULONG leader,
    USHORT packet_type,
    USHORT byte_count,
    ULONG packet_id,
    ULONG checksum
) {
    if (out == NULL) {
        return 0u;
    }
    kd_write_u32_le(out + 0u, leader);
    kd_write_u16_le(out + 4u, packet_type);
    kd_write_u16_le(out + 6u, byte_count);
    kd_write_u32_le(out + 8u, packet_id);
    kd_write_u32_le(out + 12u, checksum);
    return KD64_HEADER_SIZE;
}

WASM_EXPORT ULONG kd64_pack_control_packet(
    BYTE *out,
    ULONG out_cap,
    USHORT packet_type,
    ULONG packet_id
) {
    if (out == NULL || out_cap < KD64_HEADER_SIZE) {
        return 0u;
    }
    if (!kd64_is_control_packet_type((ULONG)packet_type)) {
        return 0u;
    }
    return kd64_pack_header(out, CONTROL_PACKET_LEADER, packet_type, 0u, packet_id, 0u);
}

WASM_EXPORT ULONG kd64_pack_data_packet(
    BYTE *out,
    ULONG out_cap,
    USHORT packet_type,
    ULONG packet_id,
    const BYTE *header_payload,
    ULONG header_len,
    const BYTE *data_payload,
    ULONG data_len
) {
    ULONG total_payload;
    ULONG wire_len;
    ULONG checksum;

    if (out == NULL) {
        return 0u;
    }
    if (header_len > PACKET_MAX_SIZE || data_len > PACKET_MAX_SIZE - header_len) {
        return 0u;
    }
    if (header_len > 0u && header_payload == NULL) {
        return 0u;
    }
    if (data_len > 0u && data_payload == NULL) {
        return 0u;
    }
    total_payload = header_len + data_len;
    wire_len = KD64_HEADER_SIZE + total_payload + 1u;
    if (out_cap < wire_len) {
        return 0u;
    }
    checksum = kd64_compute_checksum_2(header_payload, header_len, data_payload, data_len);
    kd64_pack_header(out, PACKET_LEADER, packet_type, (USHORT)total_payload, packet_id, checksum);
    if (header_len > 0u) {
        kd_copy(out + KD64_HEADER_SIZE, header_payload, header_len);
    }
    if (data_len > 0u) {
        kd_copy(out + KD64_HEADER_SIZE + header_len, data_payload, data_len);
    }
    out[KD64_HEADER_SIZE + total_payload] = PACKET_TRAILING_BYTE;
    return wire_len;
}

WASM_EXPORT int kd64_parse_header(
    const BYTE *in,
    ULONG in_len,
    ULONG *out_leader,
    USHORT *out_type,
    USHORT *out_byte_count,
    ULONG *out_packet_id,
    ULONG *out_checksum
) {
    ULONG leader;
    USHORT ptype;
    USHORT bcount;
    ULONG pid;
    ULONG csum;

    if (in == NULL || in_len < KD64_HEADER_SIZE) {
        return 0;
    }
    leader = kd_read_u32_le(in + 0u);
    ptype = kd_read_u16_le(in + 4u);
    bcount = kd_read_u16_le(in + 6u);
    pid = kd_read_u32_le(in + 8u);
    csum = kd_read_u32_le(in + 12u);

    if (out_leader != NULL)     { *out_leader = leader; }
    if (out_type != NULL)       { *out_type = ptype; }
    if (out_byte_count != NULL) { *out_byte_count = bcount; }
    if (out_packet_id != NULL)  { *out_packet_id = pid; }
    if (out_checksum != NULL)   { *out_checksum = csum; }
    return 1;
}

WASM_EXPORT int kd64_validate_packet(
    const BYTE *frame,
    ULONG frame_len,
    USHORT expected_type,
    ULONG expected_id,
    BYTE check_id,
    ULONG *out_type,
    ULONG *out_id,
    ULONG *out_payload_len
) {
    ULONG leader;
    USHORT ptype;
    USHORT bcount;
    ULONG pid;
    ULONG csum;
    ULONG computed;

    if (frame == NULL || frame_len < KD64_HEADER_SIZE) {
        return KD64_ERR_SHORT;
    }
    leader = kd_read_u32_le(frame + 0u);
    ptype = kd_read_u16_le(frame + 4u);
    bcount = kd_read_u16_le(frame + 6u);
    pid = kd_read_u32_le(frame + 8u);
    csum = kd_read_u32_le(frame + 12u);

    if (out_type != NULL)        { *out_type = (ULONG)ptype; }
    if (out_id != NULL)          { *out_id = pid; }
    if (out_payload_len != NULL) { *out_payload_len = (ULONG)bcount; }

    if (leader == CONTROL_PACKET_LEADER) {
        if (!kd64_is_control_packet_type((ULONG)ptype)) {
            return KD64_ERR_TYPE;
        }
        if (bcount != 0u) {
            return KD64_ERR_SIZE;
        }
        if (expected_type != 0u && ptype != expected_type) {
            return KD64_ERR_TYPE_MISMATCH;
        }
        if (check_id && ptype == PACKET_TYPE_KD_ACKNOWLEDGE &&
            pid != (expected_id & ~SYNC_PACKET_ID)) {
            return KD64_ERR_ID_MISMATCH;
        }
        return KD64_VALID_OK;
    }

    if (leader != PACKET_LEADER) {
        return KD64_ERR_LEADER;
    }
    if (!kd64_is_valid_packet_type((ULONG)ptype)) {
        return KD64_ERR_TYPE;
    }
    if ((ULONG)bcount > PACKET_MAX_SIZE) {
        return KD64_ERR_SIZE;
    }
    if (frame_len < KD64_HEADER_SIZE + (ULONG)bcount + 1u) {
        return KD64_ERR_SHORT;
    }
    if (frame[KD64_HEADER_SIZE + (ULONG)bcount] != PACKET_TRAILING_BYTE) {
        return KD64_ERR_TRAILING;
    }
    computed = KdpComputeChecksum(frame + KD64_HEADER_SIZE, (ULONG)bcount);
    if (computed != csum) {
        return KD64_ERR_CHECKSUM;
    }
    if (expected_type != 0u && ptype != expected_type) {
        return KD64_ERR_TYPE_MISMATCH;
    }
    if (check_id) {
        ULONG base_id = pid & ~SYNC_PACKET_ID;
        if (base_id != INITIAL_PACKET_ID && base_id != (INITIAL_PACKET_ID ^ 1u)) {
            return KD64_ERR_ID_INVALID;
        }
        if (base_id != (expected_id & ~SYNC_PACKET_ID)) {
            return KD64_ERR_ID_MISMATCH;
        }
    }
    return KD64_VALID_OK;
}

/* ---- Protocol state machine over RX/TX rings (kdcomio.c) ---- */

WASM_EXPORT ULONG kd64_send_control_packet(USHORT packet_type, ULONG packet_id) {
    BYTE hdr[KD64_HEADER_SIZE];
    if (kd64_pack_control_packet(hdr, KD64_HEADER_SIZE, packet_type, packet_id) == 0u) {
        return 0u;
    }
    if (ring_free(&g_tx_ring) < KD64_HEADER_SIZE) {
        return 0u;
    }
    ring_write(&g_tx_ring, hdr, KD64_HEADER_SIZE);
    if (packet_type == PACKET_TYPE_KD_ACKNOWLEDGE) {
        g_kd_state.tx_acks++;
    } else if (packet_type == PACKET_TYPE_KD_RESEND) {
        g_kd_state.resends++;
    } else if (packet_type == PACKET_TYPE_KD_RESET) {
        g_kd_state.resets++;
    }
    return KD64_HEADER_SIZE;
}

WASM_EXPORT ULONG kd64_send_packet(
    USHORT packet_type,
    const BYTE *msg_hdr,
    ULONG hdr_len,
    const BYTE *msg_data,
    ULONG data_len
) {
    ULONG total_payload;
    ULONG wire_len;
    ULONG checksum;
    BYTE hdr[KD64_HEADER_SIZE];

    if (hdr_len > PACKET_MAX_SIZE || data_len > PACKET_MAX_SIZE - hdr_len) {
        return 0u;
    }
    if (hdr_len > 0u && msg_hdr == NULL) {
        return 0u;
    }
    if (data_len > 0u && msg_data == NULL) {
        return 0u;
    }
    total_payload = hdr_len + data_len;
    wire_len = KD64_HEADER_SIZE + total_payload + 1u;
    if (ring_free(&g_tx_ring) < wire_len) {
        return 0u;
    }
    checksum = kd64_compute_checksum_2(msg_hdr, hdr_len, msg_data, data_len);
    kd64_pack_header(hdr, PACKET_LEADER, packet_type, (USHORT)total_payload,
                     g_kd_state.next_packet_id_to_send, checksum);
    ring_write(&g_tx_ring, hdr, KD64_HEADER_SIZE);
    if (hdr_len > 0u) {
        ring_write(&g_tx_ring, msg_hdr, hdr_len);
    }
    if (data_len > 0u) {
        ring_write(&g_tx_ring, msg_data, data_len);
    }
    ring_put_byte(&g_tx_ring, PACKET_TRAILING_BYTE);
    g_kd_state.tx_packets++;
    return wire_len;
}

WASM_EXPORT ULONG kd64_on_ack_received(ULONG ack_packet_id) {
    if (ack_packet_id != (g_kd_state.next_packet_id_to_send & ~SYNC_PACKET_ID)) {
        return KDP_PACKET_TIMEOUT;
    }
    g_kd_state.next_packet_id_to_send &= ~SYNC_PACKET_ID;
    g_kd_state.next_packet_id_to_send ^= 1u;
    g_kd_state.retry_count = g_kd_state.default_retries;
    g_kd_state.rx_acks++;
    return KDP_PACKET_RECEIVED;
}

/*
 * Mirrors KdCompReceivePacketLeader in base/boot/kdcom/kdcomio.c.
 * Scans bytes from g_rx_ring until 4 identical leader bytes are seen,
 * a break-in sequence terminates on empty ring, or the ring empties.
 */
WASM_EXPORT ULONG kd64_receive_leader(ULONG *out_leader) {
    BYTE input = 0u;
    BYTE previous_byte = 0u;
    ULONG index = 0u;
    BOOLEAN breakin_detected = FALSE;

    while (index < 4u) {
        if (!ring_get_byte(&g_rx_ring, &input)) {
            if (breakin_detected) {
                g_kd_state.control_c_pending = TRUE;
                return KDP_PACKET_RESEND;
            }
            return KDP_PACKET_TIMEOUT;
        }
        if (input == PACKET_LEADER_BYTE || input == CONTROL_PACKET_LEADER_BYTE) {
            if (index == 0u) {
                previous_byte = input;
                index = 1u;
            } else if (input == previous_byte) {
                index++;
            } else {
                previous_byte = input;
                index = 1u;
            }
        } else {
            if (input == BREAKIN_PACKET_BYTE) {
                breakin_detected = TRUE;
            } else {
                breakin_detected = FALSE;
            }
            index = 0u;
        }
    }

    if (breakin_detected) {
        g_kd_state.control_c_pending = TRUE;
    }
    if (out_leader != NULL) {
        *out_leader = (input == PACKET_LEADER_BYTE) ? PACKET_LEADER : CONTROL_PACKET_LEADER;
    }
    g_kd_state.debugger_not_present = FALSE;
    return KDP_PACKET_RECEIVED;
}

/*
 * Mirrors KdReceivePacket in base/boot/kdcom/kdcomio.c over g_rx_ring/g_tx_ring.
 * Handles POLL_BREAKIN, ACK, RESEND, RESET, unexpected/duplicate packet IDs,
 * trailing byte check, checksum verification, and packet ID alternation.
 */
WASM_EXPORT ULONG kd64_receive_packet(
    USHORT expected_type,
    BYTE *msg_hdr_out,
    ULONG msg_hdr_len,
    BYTE *msg_data_out,
    ULONG msg_data_cap,
    ULONG *out_data_len
) {
    BYTE hdr_tail[KD64_HEADER_SIZE - 4u];
    BYTE trailing = 0u;
    ULONG leader = 0u;
    USHORT ptype = 0u;
    USHORT bcount = 0u;
    ULONG pid = 0u;
    ULONG csum = 0u;
    ULONG data_len = 0u;
    ULONG computed = 0u;
    ULONG rc;

    if (expected_type == PACKET_TYPE_KD_POLL_BREAKIN) {
        BYTE b = 0u;
        if (ring_get_byte(&g_rx_ring, &b) && b == BREAKIN_PACKET_BYTE) {
            return KDP_PACKET_RECEIVED;
        }
        return KDP_PACKET_TIMEOUT;
    }

    for (;;) {
        rc = kd64_receive_leader(&leader);
        if (rc != KDP_PACKET_TIMEOUT) {
            g_kd_state.retry_count = g_kd_state.default_retries;
        }
        if (rc != KDP_PACKET_RECEIVED) {
            return rc;
        }

        if (ring_available(&g_rx_ring) < (KD64_HEADER_SIZE - 4u)) {
            return KDP_PACKET_TIMEOUT;
        }
        ring_read(&g_rx_ring, hdr_tail, KD64_HEADER_SIZE - 4u);
        ptype = kd_read_u16_le(hdr_tail + 0u);
        bcount = kd_read_u16_le(hdr_tail + 2u);
        pid = kd_read_u32_le(hdr_tail + 4u);
        csum = kd_read_u32_le(hdr_tail + 8u);

        if (leader == CONTROL_PACKET_LEADER) {
            if (ptype == PACKET_TYPE_KD_ACKNOWLEDGE) {
                if (pid != (g_kd_state.next_packet_id_to_send & ~SYNC_PACKET_ID)) {
                    continue;
                }
                if (expected_type == PACKET_TYPE_KD_ACKNOWLEDGE) {
                    g_kd_state.next_packet_id_to_send &= ~SYNC_PACKET_ID;
                    g_kd_state.next_packet_id_to_send ^= 1u;
                    g_kd_state.rx_acks++;
                    return KDP_PACKET_RECEIVED;
                }
                continue;
            }
            if (ptype == PACKET_TYPE_KD_RESET) {
                g_kd_state.next_packet_id_to_send = INITIAL_PACKET_ID;
                g_kd_state.packet_id_expected = INITIAL_PACKET_ID;
                kd64_send_control_packet(PACKET_TYPE_KD_RESET, 0u);
                return KDP_PACKET_RESEND;
            }
            if (ptype == PACKET_TYPE_KD_RESEND) {
                g_kd_state.resends++;
                return KDP_PACKET_RESEND;
            }
            continue;
        }

        if (expected_type == PACKET_TYPE_KD_ACKNOWLEDGE) {
            if (pid == g_kd_state.packet_id_expected) {
                kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
                g_kd_state.next_packet_id_to_send &= ~SYNC_PACKET_ID;
                g_kd_state.next_packet_id_to_send ^= 1u;
                return KDP_PACKET_RECEIVED;
            }
            kd64_send_control_packet(PACKET_TYPE_KD_ACKNOWLEDGE, pid);
            continue;
        }

        if ((ULONG)bcount > PACKET_MAX_SIZE || (ULONG)bcount < msg_hdr_len) {
            kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
            continue;
        }

        data_len = (ULONG)bcount - msg_hdr_len;
        if (ring_available(&g_rx_ring) < (ULONG)bcount + 1u) {
            return KDP_PACKET_TIMEOUT;
        }

        if (msg_hdr_len > 0u) {
            BYTE *hdr_dst = (msg_hdr_out != NULL) ? msg_hdr_out : g_scratch_buf;
            if (msg_hdr_out == NULL && msg_hdr_len > KD64_SCRATCH_BUF_SIZE) {
                kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
                continue;
            }
            ring_read(&g_rx_ring, hdr_dst, msg_hdr_len);
            computed = KdpComputeChecksum(hdr_dst, msg_hdr_len);
        } else {
            computed = 0u;
        }

        if (data_len > 0u) {
            if (data_len > msg_data_cap && msg_data_out != NULL) {
                /* Drain remaining payload + trailing byte so ring stays aligned. */
                ring_read(&g_rx_ring, NULL, data_len + 1u);
                kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
                continue;
            }
            BYTE *data_dst = (msg_data_out != NULL) ? msg_data_out : g_msg_buf;
            if (msg_data_out == NULL && data_len > KD64_MSG_BUF_SIZE) {
                ring_read(&g_rx_ring, NULL, data_len + 1u);
                kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
                continue;
            }
            ring_read(&g_rx_ring, data_dst, data_len);
            computed += KdpComputeChecksum(data_dst, data_len);
        }

        if (!ring_get_byte(&g_rx_ring, &trailing) || trailing != PACKET_TRAILING_BYTE) {
            kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
            continue;
        }

        if (expected_type != ptype) {
            kd64_send_control_packet(PACKET_TYPE_KD_ACKNOWLEDGE, pid);
            continue;
        }

        if (pid == INITIAL_PACKET_ID || pid == (INITIAL_PACKET_ID ^ 1u)) {
            if (pid != g_kd_state.packet_id_expected) {
                kd64_send_control_packet(PACKET_TYPE_KD_ACKNOWLEDGE, pid);
                continue;
            }
        } else {
            kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
            continue;
        }

        if (computed != csum) {
            g_kd_state.checksum_errors++;
            kd64_send_control_packet(PACKET_TYPE_KD_RESEND, 0u);
            continue;
        }

        if (out_data_len != NULL) {
            *out_data_len = data_len;
        }
        kd64_send_control_packet(PACKET_TYPE_KD_ACKNOWLEDGE, pid);
        g_kd_state.packet_id_expected ^= 1u;
        g_kd_state.rx_packets++;
        return KDP_PACKET_RECEIVED;
    }
}

/* ---- DBGKD_DEBUG_IO pack/unpack & KdpPrintString/KdpPromptString ---- */

WASM_EXPORT ULONG kd64_pack_debug_io(
    BYTE *out,
    ULONG out_cap,
    ULONG api_number,
    USHORT proc_level,
    USHORT processor,
    ULONG field0,
    ULONG field1
) {
    if (out == NULL || out_cap < KD64_DEBUG_IO_SIZE) {
        return 0u;
    }
    kd_write_u32_le(out + 0u, api_number);
    kd_write_u16_le(out + 4u, proc_level);
    kd_write_u16_le(out + 6u, processor);
    kd_write_u32_le(out + 8u, field0);
    kd_write_u32_le(out + 12u, field1);
    return KD64_DEBUG_IO_SIZE;
}

WASM_EXPORT int kd64_unpack_debug_io(
    const BYTE *in,
    ULONG in_len,
    ULONG *out_api,
    USHORT *out_proc_level,
    USHORT *out_processor,
    ULONG *out_field0,
    ULONG *out_field1
) {
    if (in == NULL || in_len < KD64_DEBUG_IO_SIZE) {
        return 0;
    }
    if (out_api != NULL)        { *out_api = kd_read_u32_le(in + 0u); }
    if (out_proc_level != NULL) { *out_proc_level = kd_read_u16_le(in + 4u); }
    if (out_processor != NULL)  { *out_processor = kd_read_u16_le(in + 6u); }
    if (out_field0 != NULL)     { *out_field0 = kd_read_u32_le(in + 8u); }
    if (out_field1 != NULL)     { *out_field1 = kd_read_u32_le(in + 12u); }
    return 1;
}

WASM_EXPORT ULONG kd64_send_print_string(
    USHORT proc_level,
    USHORT processor,
    const BYTE *str,
    ULONG len
) {
    BYTE debug_io[KD64_DEBUG_IO_SIZE];
    ULONG max_str = PACKET_MAX_SIZE - KD64_DEBUG_IO_SIZE;
    if (len > max_str) {
        len = max_str;
    }
    if (len > 0u && str == NULL) {
        return 0u;
    }
    kd64_pack_debug_io(debug_io, KD64_DEBUG_IO_SIZE, DbgKdPrintStringApi,
                       proc_level, processor, len, 0u);
    return kd64_send_packet(PACKET_TYPE_KD_DEBUG_IO, debug_io, KD64_DEBUG_IO_SIZE, str, len);
}

WASM_EXPORT ULONG kd64_send_prompt_string(
    USHORT proc_level,
    USHORT processor,
    const BYTE *prompt,
    ULONG prompt_len,
    ULONG max_reply_len
) {
    BYTE debug_io[KD64_DEBUG_IO_SIZE];
    ULONG max_str = PACKET_MAX_SIZE - KD64_DEBUG_IO_SIZE;
    if (prompt_len > max_str) {
        prompt_len = max_str;
    }
    if (prompt_len > 0u && prompt == NULL) {
        return 0u;
    }
    kd64_pack_debug_io(debug_io, KD64_DEBUG_IO_SIZE, DbgKdGetStringApi,
                       proc_level, processor, prompt_len, max_reply_len);
    return kd64_send_packet(PACKET_TYPE_KD_DEBUG_IO, debug_io, KD64_DEBUG_IO_SIZE, prompt, prompt_len);
}

/* ---- DBGKD_MANIPULATE_STATE64 pack/unpack helpers ---- */

WASM_EXPORT ULONG kd64_pack_manipulate_common(
    BYTE *out,
    ULONG out_cap,
    ULONG api_number,
    USHORT proc_level,
    USHORT processor,
    LONG return_status
) {
    if (out == NULL || out_cap < KD64_MANIPULATE64_SIZE) {
        return 0u;
    }
    kd_zero(out, KD64_MANIPULATE64_SIZE);
    kd_write_u32_le(out + 0u, api_number);
    kd_write_u16_le(out + 4u, proc_level);
    kd_write_u16_le(out + 6u, processor);
    kd_write_u32_le(out + 8u, (ULONG)return_status);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT int kd64_unpack_manipulate_common(
    const BYTE *in,
    ULONG in_len,
    ULONG *out_api,
    USHORT *out_proc_level,
    USHORT *out_processor,
    LONG *out_status
) {
    if (in == NULL || in_len < KD64_MANIPULATE64_HDR_SIZE) {
        return 0;
    }
    if (out_api != NULL)        { *out_api = kd_read_u32_le(in + 0u); }
    if (out_proc_level != NULL) { *out_proc_level = kd_read_u16_le(in + 4u); }
    if (out_processor != NULL)  { *out_processor = kd_read_u16_le(in + 6u); }
    if (out_status != NULL)     { *out_status = (LONG)kd_read_u32_le(in + 8u); }
    return 1;
}

WASM_EXPORT ULONG kd64_pack_manipulate_read_mem64(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG addr_lo,
    ULONG addr_hi,
    ULONG transfer_count,
    ULONG actual_bytes_read
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdReadVirtualMemoryApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, addr_lo);
    kd_write_u32_le(out + 20u, addr_hi);
    kd_write_u32_le(out + 24u, transfer_count);
    kd_write_u32_le(out + 28u, actual_bytes_read);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT int kd64_unpack_manipulate_read_mem64(
    const BYTE *in,
    ULONG in_len,
    ULONG *out_addr_lo,
    ULONG *out_addr_hi,
    ULONG *out_transfer_count,
    ULONG *out_actual_bytes_read
) {
    if (in == NULL || in_len < KD64_MANIPULATE64_SIZE) {
        return 0;
    }
    if (out_addr_lo != NULL)           { *out_addr_lo = kd_read_u32_le(in + 16u); }
    if (out_addr_hi != NULL)           { *out_addr_hi = kd_read_u32_le(in + 20u); }
    if (out_transfer_count != NULL)    { *out_transfer_count = kd_read_u32_le(in + 24u); }
    if (out_actual_bytes_read != NULL) { *out_actual_bytes_read = kd_read_u32_le(in + 28u); }
    return 1;
}

WASM_EXPORT ULONG kd64_pack_manipulate_write_mem64(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG addr_lo,
    ULONG addr_hi,
    ULONG transfer_count,
    ULONG actual_bytes_written
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdWriteVirtualMemoryApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, addr_lo);
    kd_write_u32_le(out + 20u, addr_hi);
    kd_write_u32_le(out + 24u, transfer_count);
    kd_write_u32_le(out + 28u, actual_bytes_written);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT ULONG kd64_pack_manipulate_continue(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    LONG continue_status
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdContinueApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, (ULONG)continue_status);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT ULONG kd64_pack_manipulate_write_bp64(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG addr_lo,
    ULONG addr_hi,
    ULONG bp_handle
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdWriteBreakPointApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, addr_lo);
    kd_write_u32_le(out + 20u, addr_hi);
    kd_write_u32_le(out + 24u, bp_handle);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT ULONG kd64_pack_manipulate_restore_bp(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG bp_handle
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdRestoreBreakPointApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, bp_handle);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT ULONG kd64_pack_manipulate_rw_io64(
    BYTE *out,
    ULONG out_cap,
    ULONG api_number,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG addr_lo,
    ULONG addr_hi,
    ULONG data_size,
    ULONG data_value
) {
    if (kd64_pack_manipulate_common(out, out_cap, api_number,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, addr_lo);
    kd_write_u32_le(out + 20u, addr_hi);
    kd_write_u32_le(out + 24u, data_size);
    kd_write_u32_le(out + 28u, data_value);
    return KD64_MANIPULATE64_SIZE;
}

WASM_EXPORT ULONG kd64_pack_manipulate_query_mem(
    BYTE *out,
    ULONG out_cap,
    USHORT proc_level,
    USHORT processor,
    LONG status,
    ULONG addr_lo,
    ULONG addr_hi,
    ULONG addr_space,
    ULONG flags
) {
    if (kd64_pack_manipulate_common(out, out_cap, DbgKdQueryMemoryApi,
                                    proc_level, processor, status) == 0u) {
        return 0u;
    }
    kd_write_u32_le(out + 16u, addr_lo);
    kd_write_u32_le(out + 20u, addr_hi);
    kd_write_u32_le(out + 24u, 0u);
    kd_write_u32_le(out + 28u, 0u);
    kd_write_u32_le(out + 32u, addr_space);
    kd_write_u32_le(out + 36u, flags);
    return KD64_MANIPULATE64_SIZE;
}
