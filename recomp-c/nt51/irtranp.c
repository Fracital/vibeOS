/*
 * irtranp.c - Windows XP SP1 IrDA IrTran-P (bFTP / SCEP) Protocol Subsystem
 * Freestanding C->WASM port of core constants, PDU framing, byte swapping,
 * bFTP attribute parsing/building, UPF header inspection, filename/datetime
 * validation, and connection state machine.
 *
 * Source references (NT 5.1 XPSP1, net/irda/irtranp/):
 *   bftp.h      - bFTP attribute IDs/types, operations, UPF header/entry layouts
 *   bftp.cpp    - Attribute table, RIMG/RINF/RCMD response payloads, error map
 *   scep.h      - SCEP framing, PDU/Msg/Inf types, DFlag/CFlag, state machine
 *   byteswap.cpp- Big-endian wire byte-swap routines
 *   conn.h      - MAX_MAP_ENTRIES and CCONNECTION / CCONNECTION_MAP tracking
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8).
 *   - Large buffers and tables are static (64 KiB wasm stack).
 *   - Static byte loops instead of memcpy/memset; no 64-bit arithmetic.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* Status codes                                                       */
/* ------------------------------------------------------------------ */

#define IRTRANP_OK                 0u
#define IRTRANP_ERR_INVALID        1u
#define IRTRANP_ERR_TRUNCATED      2u
#define IRTRANP_ERR_OVERFLOW       3u
#define IRTRANP_ERR_STATE          4u
#define IRTRANP_ERR_NOT_FOUND      5u
#define IRTRANP_ERR_BAD_MARKER     6u
#define IRTRANP_ERR_BAD_VERSION    7u
#define IRTRANP_ERR_BAD_NAME       8u
#define IRTRANP_ERR_FULL           9u

/* ------------------------------------------------------------------ */
/* bftp.h constants                                                   */
/* ------------------------------------------------------------------ */

#define BFTP_NAME_SIZE             4u
#define BFTP_ATTR_HEADER_SIZE      10u /* Name[4] + Length[4] + Type[1] + Flag[1] */

#define ATTR_TYPE_BINARY           0x00u
#define ATTR_TYPE_CHAR             0x01u
#define ATTR_TYPE_TIME             0x06u

#define ATTR_FLAG_DEFAULT          0x00u

#define FIL0                       0u
#define LFL0                       1u
#define TIM0                       2u
#define TYP0                       3u
#define TMB0                       4u
#define BDY0                       5u
#define CMD0                       6u
#define WHT0                       7u
#define ERR0                       8u
#define RPL0                       9u

#define RIMG                       100u
#define RINF                       101u
#define RCMD                       102u

#define CMD0_ATTR_VALUE            0x40001000u
#define INVALID_ATTR               0xFFFFFFFFu

#define BFTP_QUERY                 0x00000001u
#define BFTP_QUERY_RIMG            0x00000011u
#define BFTP_QUERY_RINF            0x00000021u
#define BFTP_QUERY_RCMD            0x00000031u
#define BFTP_PUT                   0x00000100u
#define BFTP_ERROR                 0x00000200u
#define BFTP_UNKNOWN               0xFFFFFFFFu
#define BFTP_QUERY_MASK            0x00000001u

#define WHT0_ATTRIB_SIZE           4u
#define BFTP_DATE_TIME_SIZE        14u

#define UPF_HEADER_SIZE            240u
#define UPF_ENTRY_SIZE             36u
#define UPF_TOTAL_HEADER_SIZE      384u

#define UPF_GMT_OFFSET             0u
#define UPF_YEAR                   1u
#define UPF_MONTH                  3u
#define UPF_DAY                    4u
#define UPF_HOUR                   5u
#define UPF_MINUTE                 6u
#define UPF_SECOND                 7u

#define UPF_CCODE_ASCII            0x00u
#define UPF_CCODE_ISO_8859_1       0x01u
#define UPF_CCODE_SHIFT_JIS        0x02u
#define UPF_CCODE_NONE             0xFFu

#define ROTATE_0                   0x00u
#define ROTATE_90                  0x01u
#define ROTATE_180                 0x02u
#define ROTATE_270                 0x03u

/* bftp.cpp response attribute value sizes */
#define BFTP_RIMG_ATTR_VALUE_SIZE  14u
#define BFTP_RINF_ATTR_VALUE_SIZE  3u
#define BFTP_RCMD_ATTR_VALUE_SIZE  5u

/* Normalized error categories for MapBftpErrorCode (bftp.cpp) */
#define MAP_ERR_NONE               0u
#define MAP_ERR_INVALID_PROTOCOL   1u
#define MAP_ERR_DISK_FULL          2u
#define MAP_ERR_SCEP_ABORT         3u

/* ------------------------------------------------------------------ */
/* scep.h constants                                                   */
/* ------------------------------------------------------------------ */

#define PROTOCOL_VERSION           0x01u
#define NEGOTIATION_VERSION        0x11u
#define INF_VERSION                0x10u
#define USE_LENGTH2                0xFFu

#define PDU_SIZE_1                 512u
#define PDU_SIZE_2                 1024u
#define PDU_SIZE_3                 2048u
#define PDU_SIZE_4                 4096u
#define MAX_PDU_SIZE               PDU_SIZE_4
#define DEFAULT_PDU_SIZE           MAX_PDU_SIZE

#define MIN_PDU_SIZE_CONNECT       28u
#define MAX_PDU_SIZE_CONNECT       256u
#define MIN_PDU_SIZE_CONNECT_RESP  24u
#define MAX_PDU_SIZE_CONNECT_RESP  255u
#define MIN_PDU_SIZE_DATA          8u
#define MIN_PDU_SIZE_DISCONNECT    6u

#define SCEP_HEADER_SIZE           2u
#define SCEP_REQ_HEADER_SHORT_SIZE 34u
#define COMMAND_HEADER_SIZE        28u
#define COMMAND_HEADER_MARKER      0x58u

#define FILE_NAME_SIZE             12u
#define MACHINE_ID_SIZE            8u
#define DEFAULT_PID                8u

#define MSG_TYPE_CONNECT_REQ       0x10u
#define MSG_TYPE_CONNECT_RESP      0x11u
#define MSG_TYPE_DATA              0x20u
#define MSG_TYPE_DISCONNECT        0x30u

#define INF_TYPE_VERSION           0x00u
#define INF_TYPE_NEGOTIATION       0x01u
#define INF_TYPE_USER_DATA         0x03u
#define INF_TYPE_EXTEND            0x10u
#define INF_TYPE_REASON            0x20u

#define PDU_TYPE_REQUEST           0x00u
#define PDU_TYPE_REPLY_ACK         0x40u
#define PDU_TYPE_REPLY_NACK        0x80u
#define PDU_TYPE_ABORT             0xC0u
#define PDU_TYPE_MASK              0xC0u
#define PDU_TYPE_RESERVED          0x3Fu

#define CFLAG_ISSUE_ONLY           0x00u
#define CFLAG_ISSUE_OR_EXECUTE     0x04u

#define DFLAG_SINGLE_PDU           0xC1u
#define DFLAG_FIRST_FRAGMENT       0x41u
#define DFLAG_FRAGMENT             0x01u
#define DFLAG_LAST_FRAGMENT        0x81u
#define DFLAG_INTERRUPT            0xC2u
#define DFLAG_CONNECT_REJECT       0xC3u

#define REASON_CODE_UNSPECIFIED         0x0000u
#define REASON_CODE_USER_DISCONNECT     0x0001u
#define REASON_CODE_PROVIDER_DISCONNECT 0x0002u

#define STATE_CLOSED               0u
#define STATE_CONNECTING           1u
#define STATE_CONNECTED            2u

#define ERROR_PUT_UNDEFINED_ERROR  0x0000u
#define ERROR_PUT_ILLEGAL_DATA     0x0001u
#define ERROR_PUT_UNSUPPORTED_PID  0x0002u
#define ERROR_PUT_ILLEGAL_ATTR     0x0010u
#define ERROR_PUT_UNSUPPORTED_CMD  0x0011u
#define ERROR_PUT_FILE_SYSTEM_FULL 0x0020u
#define ERROR_PUT_NO_FILE_OR_DIR   0x0021u
#define ERROR_PUT_LOW_BATTERY      0x0030u
#define ERROR_PUT_ABORT_EXECUTION  0x0031u
#define ERROR_PUT_NO_ERROR         0xFFFFu

/* State machine events */
#define EVT_SEND_CONNECT_REQ       1u
#define EVT_RECV_CONNECT_REQ       2u
#define EVT_RECV_CONNECT_ACK       3u
#define EVT_RECV_CONNECT_NACK      4u
#define EVT_SEND_CONNECT_ACK       5u
#define EVT_DISCONNECT             6u
#define EVT_ABORT                  7u

/* ------------------------------------------------------------------ */
/* conn.h constants                                                   */
/* ------------------------------------------------------------------ */

#define MAX_MAP_ENTRIES            16u

/* ------------------------------------------------------------------ */
/* Static buffers and protocol state                                  */
/* ------------------------------------------------------------------ */

#define IRTRANP_IO_BUF_SIZE        MAX_PDU_SIZE
#define IRTRANP_META_BUF_SIZE      256u

static uint8_t g_io_buf[IRTRANP_IO_BUF_SIZE];
static uint8_t g_meta_buf[IRTRANP_META_BUF_SIZE];

typedef struct {
    uint32_t in_use;
    uint32_t socket_id;
    uint32_t state;
    uint32_t send_pdu_size;
    uint32_t recv_pdu_size;
    uint32_t dest_pid;
    uint32_t src_pid;
    uint32_t pending_reads;
    uint32_t pending_writes;
    uint32_t bytes_written;
    uint32_t save_as_upf;
} irtranp_conn_t;

static irtranp_conn_t g_conns[MAX_MAP_ENTRIES];

typedef struct {
    uint32_t pdus_built;
    uint32_t pdus_parsed;
    uint32_t attrs_parsed;
    uint32_t upf_parsed;
    uint32_t state_transitions;
    uint32_t errors;
    uint32_t bytes_in;
    uint32_t bytes_out;
} irtranp_stats_t;

static irtranp_stats_t g_stats;

/* bftp.cpp attribute name table */
static const uint8_t g_bftp_attr_names[10][4] = {
    { 'F', 'I', 'L', '0' },
    { 'L', 'F', 'L', '0' },
    { 'T', 'I', 'M', '0' },
    { 'T', 'Y', 'P', '0' },
    { 'T', 'M', 'B', '0' },
    { 'B', 'D', 'Y', '0' },
    { 'C', 'M', 'D', '0' },
    { 'W', 'H', 'T', '0' },
    { 'E', 'R', 'R', '0' },
    { 'R', 'P', 'L', '0' }
};

static const uint8_t g_bftp_attr_types[10] = {
    ATTR_TYPE_CHAR,
    ATTR_TYPE_CHAR,
    ATTR_TYPE_TIME,
    ATTR_TYPE_BINARY,
    ATTR_TYPE_BINARY,
    ATTR_TYPE_BINARY,
    ATTR_TYPE_BINARY,
    ATTR_TYPE_CHAR,
    ATTR_TYPE_BINARY,
    ATTR_TYPE_CHAR
};

/* bftp.cpp RIMG/RINF/RCMD response payloads */
static const uint8_t g_rimg_resp[BFTP_RIMG_ATTR_VALUE_SIZE] = {
    0x00u, 0xFFu, 0xFFu,
    0x02u, 0x01u, 0xFFu, 0xFFu, 0xFFu, 0xFFu,
    0x05u, 0xFFu, 0xFFu, 0xFFu, 0xFFu
};

static const uint8_t g_rinf_resp[BFTP_RINF_ATTR_VALUE_SIZE] = {
    0x10u, 0xFFu, 0xFFu
};

static const uint8_t g_rcmd_resp[BFTP_RCMD_ATTR_VALUE_SIZE] = {
    0x20u, 0x00u, 0xFFu, 0x00u, 0x01u
};

/* scep.h negotiation attribute strings */
static const uint8_t g_connect_id[] = "id:Microsoft IrTran-P v1.0\r\n";
static const uint8_t g_upf_sig_sss[8] = { 'S', 'S', 'S', ' ', 'V', '1', '0', '0' };
static const uint8_t g_upf_sig_upf[8] = { 'U', 'P', 'F', ' ', 'V', '1', '0', '0' };

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc imports)                        */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t match_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void write_meta_u32(uint32_t slot, uint32_t v) {
    uint32_t off = slot * 4u;
    if (off + 4u <= IRTRANP_META_BUF_SIZE) {
        g_meta_buf[off + 0u] = (uint8_t)(v & 0xFFu);
        g_meta_buf[off + 1u] = (uint8_t)((v >> 8) & 0xFFu);
        g_meta_buf[off + 2u] = (uint8_t)((v >> 16) & 0xFFu);
        g_meta_buf[off + 3u] = (uint8_t)((v >> 24) & 0xFFu);
    }
}

static uint32_t is_digit(uint32_t c) {
    return (c >= (uint32_t)'0' && c <= (uint32_t)'9');
}

static uint32_t parse_dec(const uint8_t *p, uint32_t len) {
    uint32_t i;
    uint32_t v = 0u;
    for (i = 0u; i < len; i++) {
        if (!is_digit(p[i])) {
            return 0xFFFFFFFFu;
        }
        v = v * 10u + (uint32_t)(p[i] - (uint8_t)'0');
    }
    return v;
}

static uint32_t is_forbidden_nt_char(uint32_t c) {
    if (c < 0x20u || c == 0x7Fu) {
        return 1u;
    }
    if (c == (uint32_t)'/' || c == (uint32_t)'\\' ||
        c == (uint32_t)':' || c == (uint32_t)'*' ||
        c == (uint32_t)'?' || c == (uint32_t)'"' ||
        c == (uint32_t)'<' || c == (uint32_t)'>' ||
        c == (uint32_t)'|') {
        return 1u;
    }
    return 0u;
}

static uint32_t build_command_header(uint8_t *dst,
                                     uint32_t pdu_type,
                                     uint32_t payload_len,
                                     uint32_t dest_pid,
                                     uint32_t src_pid,
                                     uint32_t cmd_id) {
    zero_bytes(dst, COMMAND_HEADER_SIZE);
    dst[0] = (uint8_t)COMMAND_HEADER_MARKER;
    dst[1] = (uint8_t)(pdu_type & 0xFFu);
    write_be32(dst + 2u, 22u + payload_len);
    /* DestMachineId[8] and SrcMachineId[8] stay zero unless caller populates */
    write_be16(dst + 22u, dest_pid);
    write_be16(dst + 24u, src_pid);
    write_be16(dst + 26u, cmd_id);
    return COMMAND_HEADER_SIZE;
}

/* ------------------------------------------------------------------ */
/* Buffer, reset, and stats exports                                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irtranp_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t irtranp_get_buffer_cap(void) {
    return IRTRANP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t irtranp_get_meta_ptr(void) {
    return (uint32_t)(uintptr_t)g_meta_buf;
}

WASM_EXPORT uint32_t irtranp_get_meta_cap(void) {
    return IRTRANP_META_BUF_SIZE;
}

WASM_EXPORT void irtranp_reset(void) {
    uint32_t i;
    zero_bytes(g_io_buf, IRTRANP_IO_BUF_SIZE);
    zero_bytes(g_meta_buf, IRTRANP_META_BUF_SIZE);
    for (i = 0u; i < MAX_MAP_ENTRIES; i++) {
        g_conns[i].in_use = 0u;
        g_conns[i].socket_id = 0u;
        g_conns[i].state = STATE_CLOSED;
        g_conns[i].send_pdu_size = DEFAULT_PDU_SIZE;
        g_conns[i].recv_pdu_size = DEFAULT_PDU_SIZE;
        g_conns[i].dest_pid = DEFAULT_PID;
        g_conns[i].src_pid = DEFAULT_PID;
        g_conns[i].pending_reads = 0u;
        g_conns[i].pending_writes = 0u;
        g_conns[i].bytes_written = 0u;
        g_conns[i].save_as_upf = 0u;
    }
    g_stats.pdus_built = 0u;
    g_stats.pdus_parsed = 0u;
    g_stats.attrs_parsed = 0u;
    g_stats.upf_parsed = 0u;
    g_stats.state_transitions = 0u;
    g_stats.errors = 0u;
    g_stats.bytes_in = 0u;
    g_stats.bytes_out = 0u;
}

WASM_EXPORT uint32_t irtranp_get_stat(uint32_t which) {
    switch (which) {
    case 0u: return g_stats.pdus_built;
    case 1u: return g_stats.pdus_parsed;
    case 2u: return g_stats.attrs_parsed;
    case 3u: return g_stats.upf_parsed;
    case 4u: return g_stats.state_transitions;
    case 5u: return g_stats.errors;
    case 6u: return g_stats.bytes_in;
    case 7u: return g_stats.bytes_out;
    default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Byte-swap and PDU size negotiation helpers (byteswap.cpp / scep.h) */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irtranp_bswap16(uint32_t val) {
    return ((val & 0x00FFu) << 8) | ((val & 0xFF00u) >> 8);
}

WASM_EXPORT uint32_t irtranp_bswap32(uint32_t val) {
    return ((val & 0xFF000000u) >> 24) |
           ((val & 0x00FF0000u) >> 8) |
           ((val & 0x0000FF00u) << 8) |
           ((val & 0x000000FFu) << 24);
}

WASM_EXPORT uint32_t irtranp_pdu_size_from_fr(uint32_t fr) {
    switch (fr) {
    case 1u: return PDU_SIZE_1;
    case 2u: return PDU_SIZE_2;
    case 3u: return PDU_SIZE_3;
    case 4u: return PDU_SIZE_4;
    default: return PDU_SIZE_1;
    }
}

WASM_EXPORT uint32_t irtranp_fr_from_pdu_size(uint32_t size) {
    if (size >= PDU_SIZE_4) {
        return 4u;
    }
    if (size >= PDU_SIZE_3) {
        return 3u;
    }
    if (size >= PDU_SIZE_2) {
        return 2u;
    }
    return 1u;
}

/* ------------------------------------------------------------------ */
/* SCEP classifiers and PDU check/parse/build (scep.h)                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irtranp_scep_classify_msg(uint32_t msg_type) {
    switch (msg_type & 0xFFu) {
    case MSG_TYPE_CONNECT_REQ:  return 1u;
    case MSG_TYPE_CONNECT_RESP: return 2u;
    case MSG_TYPE_DATA:         return 3u;
    case MSG_TYPE_DISCONNECT:   return 4u;
    default:                    return 0u;
    }
}

WASM_EXPORT uint32_t irtranp_scep_classify_pdu_type(uint32_t pdu_type) {
    uint32_t masked = pdu_type & PDU_TYPE_MASK;
    switch (masked) {
    case PDU_TYPE_REQUEST:    return 1u;
    case PDU_TYPE_REPLY_ACK:  return 2u;
    case PDU_TYPE_REPLY_NACK: return 3u;
    case PDU_TYPE_ABORT:      return 4u;
    default:                  return 0u;
    }
}

WASM_EXPORT uint32_t irtranp_scep_is_fragmented_dflag(uint32_t dflag) {
    uint32_t f = dflag & 0xFFu;
    if (f == DFLAG_FIRST_FRAGMENT ||
        f == DFLAG_FRAGMENT ||
        f == DFLAG_LAST_FRAGMENT) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t irtranp_scep_validate_dflag(uint32_t dflag) {
    uint32_t f = dflag & 0xFFu;
    if (f == DFLAG_SINGLE_PDU ||
        f == DFLAG_FIRST_FRAGMENT ||
        f == DFLAG_FRAGMENT ||
        f == DFLAG_LAST_FRAGMENT ||
        f == DFLAG_INTERRUPT ||
        f == DFLAG_CONNECT_REJECT) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns:
 *   0           if more bytes are needed
 *   > 0         total expected PDU size in bytes
 *   0xFFFFFFFF  if framing is invalid
 */
WASM_EXPORT uint32_t irtranp_scep_check_pdu_len(uint32_t buf_len) {
    uint32_t msg_type;
    uint32_t len1;
    uint32_t total;

    if (buf_len > IRTRANP_IO_BUF_SIZE) {
        return 0xFFFFFFFFu;
    }
    if (buf_len < SCEP_HEADER_SIZE) {
        return 0u;
    }
    if (g_io_buf[0] != 0u) {
        return 0xFFFFFFFFu;
    }

    msg_type = g_io_buf[1];
    if (msg_type == MSG_TYPE_CONNECT_REQ) {
        if (buf_len < 6u) {
            return 0u;
        }
        len1 = g_io_buf[5];
        total = 6u + len1 + 4u; /* SCEP_HEADER + VERSION + NEGOTIATION + EXTEND */
        if (total < MIN_PDU_SIZE_CONNECT || total > MAX_PDU_SIZE_CONNECT) {
            return 0xFFFFFFFFu;
        }
        return (buf_len >= total) ? total : 0u;
    }
    if (msg_type == MSG_TYPE_CONNECT_RESP) {
        if (buf_len < 6u) {
            return 0u;
        }
        len1 = g_io_buf[5];
        total = 6u + len1; /* SCEP_HEADER + VERSION + NEGOTIATION */
        if (total < MIN_PDU_SIZE_CONNECT_RESP || total > MAX_PDU_SIZE_CONNECT_RESP) {
            return 0xFFFFFFFFu;
        }
        return (buf_len >= total) ? total : 0u;
    }
    if (msg_type == MSG_TYPE_DISCONNECT) {
        if (buf_len < MIN_PDU_SIZE_DISCONNECT) {
            return 0u;
        }
        len1 = g_io_buf[3];
        total = 4u + len1;
        if (total < MIN_PDU_SIZE_DISCONNECT || total > IRTRANP_IO_BUF_SIZE) {
            return 0xFFFFFFFFu;
        }
        return (buf_len >= total) ? total : 0u;
    }
    if (msg_type == MSG_TYPE_DATA) {
        if (buf_len < 4u) {
            return 0u;
        }
        len1 = g_io_buf[3];
        if (len1 == USE_LENGTH2) {
            if (buf_len < 6u) {
                return 0u;
            }
            total = 6u + read_be16(g_io_buf + 4u);
        } else {
            total = 4u + len1;
        }
        if (total < MIN_PDU_SIZE_DATA || total > MAX_PDU_SIZE) {
            return 0xFFFFFFFFu;
        }
        return (buf_len >= total) ? total : 0u;
    }
    return 0xFFFFFFFFu;
}

/*
 * Parse SCEP PDU in g_io_buf[0..buf_len) and write summary u32 slots to g_meta_buf:
 *   slot 0: msg_type
 *   slot 1: inf_type
 *   slot 2: inf_version / version
 *   slot 3: dflag (or cflag for connect)
 *   slot 4: pdu_type (or reason_code for disconnect)
 *   slot 5: is_fragmented (0/1)
 *   slot 6: seq_no
 *   slot 7: rest_no
 *   slot 8: dest_pid
 *   slot 9: src_pid
 *   slot 10: cmd_id
 *   slot 11: user_data_off
 *   slot 12: user_data_len
 */
WASM_EXPORT uint32_t irtranp_scep_parse_header(uint32_t buf_len) {
    uint32_t msg_type;
    uint32_t expected;
    uint32_t off;
    uint32_t len_field;
    uint32_t dflag;
    uint32_t len3;
    uint32_t seq_no = 0u;
    uint32_t rest_no = 0u;
    uint32_t is_frag = 0u;
    uint32_t pdu_type = 0u;
    uint32_t dest_pid = 0u;
    uint32_t src_pid = 0u;
    uint32_t cmd_id = 0u;

    zero_bytes(g_meta_buf, 64u);
    if (buf_len > IRTRANP_IO_BUF_SIZE) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }
    expected = irtranp_scep_check_pdu_len(buf_len);
    if (expected == 0u) {
        g_stats.errors++;
        return IRTRANP_ERR_TRUNCATED;
    }
    if (expected == 0xFFFFFFFFu) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }

    msg_type = g_io_buf[1];
    write_meta_u32(0u, msg_type);

    if (msg_type == MSG_TYPE_CONNECT_REQ || msg_type == MSG_TYPE_CONNECT_RESP) {
        if (g_io_buf[2] != INF_TYPE_VERSION) {
            g_stats.errors++;
            return IRTRANP_ERR_INVALID;
        }
        if (g_io_buf[3] != PROTOCOL_VERSION) {
            g_stats.errors++;
            return IRTRANP_ERR_BAD_VERSION;
        }
        if (g_io_buf[4] != INF_TYPE_NEGOTIATION) {
            g_stats.errors++;
            return IRTRANP_ERR_INVALID;
        }
        write_meta_u32(1u, g_io_buf[4]);
        write_meta_u32(2u, g_io_buf[6]); /* InfVersion */
        write_meta_u32(3u, g_io_buf[7]); /* CFlag */
        write_meta_u32(11u, 24u);        /* Negotiation text offset */
        if (msg_type == MSG_TYPE_CONNECT_REQ) {
            write_meta_u32(12u, (expected > 28u) ? (expected - 28u) : 0u);
        } else {
            write_meta_u32(12u, (expected > 24u) ? (expected - 24u) : 0u);
        }
        g_stats.pdus_parsed++;
        g_stats.bytes_in += expected;
        return IRTRANP_OK;
    }

    if (msg_type == MSG_TYPE_DISCONNECT) {
        if (g_io_buf[2] != INF_TYPE_REASON) {
            g_stats.errors++;
            return IRTRANP_ERR_INVALID;
        }
        write_meta_u32(1u, INF_TYPE_REASON);
        write_meta_u32(4u, read_be16(g_io_buf + 4u));
        g_stats.pdus_parsed++;
        g_stats.bytes_in += expected;
        return IRTRANP_OK;
    }

    /* MSG_TYPE_DATA */
    if (g_io_buf[2] != INF_TYPE_USER_DATA) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }
    if (g_io_buf[3] == USE_LENGTH2) {
        len_field = read_be16(g_io_buf + 4u);
        off = 6u;
    } else {
        len_field = g_io_buf[3];
        off = 4u;
    }
    if (off + 4u > expected || len_field < 4u) {
        g_stats.errors++;
        return IRTRANP_ERR_TRUNCATED;
    }
    if (g_io_buf[off] != INF_VERSION) {
        g_stats.errors++;
        return IRTRANP_ERR_BAD_VERSION;
    }
    dflag = g_io_buf[off + 1u];
    if (!irtranp_scep_validate_dflag(dflag)) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }
    len3 = read_be16(g_io_buf + off + 2u);
    off += 4u;

    if (irtranp_scep_is_fragmented_dflag(dflag)) {
        is_frag = 1u;
        if (off + 8u > expected) {
            g_stats.errors++;
            return IRTRANP_ERR_TRUNCATED;
        }
        seq_no = read_be32(g_io_buf + off);
        rest_no = read_be32(g_io_buf + off + 4u);
        off += 8u;
    }

    if (len3 >= COMMAND_HEADER_SIZE &&
        (!is_frag || dflag == DFLAG_FIRST_FRAGMENT)) {
        if (off + COMMAND_HEADER_SIZE > expected) {
            g_stats.errors++;
            return IRTRANP_ERR_TRUNCATED;
        }
        if (g_io_buf[off] != COMMAND_HEADER_MARKER) {
            g_stats.errors++;
            return IRTRANP_ERR_BAD_MARKER;
        }
        pdu_type = g_io_buf[off + 1u];
        dest_pid = read_be16(g_io_buf + off + 22u);
        src_pid = read_be16(g_io_buf + off + 24u);
        cmd_id = read_be16(g_io_buf + off + 26u);
        off += COMMAND_HEADER_SIZE;
    }

    write_meta_u32(1u, INF_TYPE_USER_DATA);
    write_meta_u32(2u, INF_VERSION);
    write_meta_u32(3u, dflag);
    write_meta_u32(4u, pdu_type);
    write_meta_u32(5u, is_frag);
    write_meta_u32(6u, seq_no);
    write_meta_u32(7u, rest_no);
    write_meta_u32(8u, dest_pid);
    write_meta_u32(9u, src_pid);
    write_meta_u32(10u, cmd_id);
    write_meta_u32(11u, off);
    write_meta_u32(12u, (expected >= off) ? (expected - off) : 0u);

    g_stats.pdus_parsed++;
    g_stats.bytes_in += expected;
    return IRTRANP_OK;
}

static uint32_t build_connect_pdu(uint32_t msg_type,
                                  uint32_t fr_level,
                                  uint32_t cflag,
                                  uint32_t include_extend) {
    uint32_t neg_text_len;
    uint32_t off;
    uint32_t fr = fr_level;

    if (fr < 1u || fr > 4u) {
        fr = 4u;
    }
    zero_bytes(g_io_buf, 64u);
    g_io_buf[0] = 0u;
    g_io_buf[1] = (uint8_t)msg_type;
    g_io_buf[2] = INF_TYPE_VERSION;
    g_io_buf[3] = PROTOCOL_VERSION;
    g_io_buf[4] = INF_TYPE_NEGOTIATION;

    /* Negotiation payload starts at offset 6: InfVersion + CFlag + 2*MachineId(8) */
    g_io_buf[6] = NEGOTIATION_VERSION;
    g_io_buf[7] = (uint8_t)(cflag & 0xFFu);
    off = 24u;

    /* "fr:<digit>\r\n" */
    g_io_buf[off++] = (uint8_t)'f';
    g_io_buf[off++] = (uint8_t)'r';
    g_io_buf[off++] = (uint8_t)':';
    g_io_buf[off++] = (uint8_t)((uint32_t)'0' + fr);
    g_io_buf[off++] = 0x0Du;
    g_io_buf[off++] = 0x0Au;

    neg_text_len = (uint32_t)(sizeof(g_connect_id) - 1u);
    copy_bytes(g_io_buf + off, g_connect_id, neg_text_len);
    off += neg_text_len;

    g_io_buf[5] = (uint8_t)(off - 6u);

    if (include_extend) {
        g_io_buf[off++] = INF_TYPE_EXTEND;
        g_io_buf[off++] = 2u;
        g_io_buf[off++] = 0u;
        g_io_buf[off++] = 0u;
    }

    g_stats.pdus_built++;
    g_stats.bytes_out += off;
    return off;
}

WASM_EXPORT uint32_t irtranp_scep_build_connect_req(uint32_t fr_level,
                                                    uint32_t cflag) {
    return build_connect_pdu(MSG_TYPE_CONNECT_REQ, fr_level, cflag, 1u);
}

WASM_EXPORT uint32_t irtranp_scep_build_connect_resp(uint32_t fr_level,
                                                     uint32_t cflag) {
    return build_connect_pdu(MSG_TYPE_CONNECT_RESP, fr_level, cflag, 0u);
}

WASM_EXPORT uint32_t irtranp_scep_build_disconnect(uint32_t reason_code) {
    g_io_buf[0] = 0u;
    g_io_buf[1] = MSG_TYPE_DISCONNECT;
    g_io_buf[2] = INF_TYPE_REASON;
    g_io_buf[3] = 2u;
    write_be16(g_io_buf + 4u, reason_code);
    g_stats.pdus_built++;
    g_stats.bytes_out += 6u;
    return 6u;
}

WASM_EXPORT uint32_t irtranp_scep_build_abort(uint32_t dest_pid,
                                              uint32_t src_pid,
                                              uint32_t cmd_id) {
    g_io_buf[0] = 0u;
    g_io_buf[1] = MSG_TYPE_DATA;
    g_io_buf[2] = INF_TYPE_USER_DATA;
    g_io_buf[3] = 32u; /* InfVersion+DFlag+Length3(4) + COMMAND_HEADER(28) */
    g_io_buf[4] = INF_VERSION;
    g_io_buf[5] = DFLAG_SINGLE_PDU;
    write_be16(g_io_buf + 6u, COMMAND_HEADER_SIZE);
    build_command_header(g_io_buf + 8u, PDU_TYPE_ABORT, 0u, dest_pid, src_pid, cmd_id);
    g_stats.pdus_built++;
    g_stats.bytes_out += 36u;
    return 36u;
}

WASM_EXPORT uint32_t irtranp_scep_build_stop(void) {
    g_io_buf[0] = 0u;
    g_io_buf[1] = MSG_TYPE_DATA;
    g_io_buf[2] = INF_TYPE_USER_DATA;
    g_io_buf[3] = 4u;
    g_io_buf[4] = INF_VERSION;
    g_io_buf[5] = DFLAG_INTERRUPT;
    write_be16(g_io_buf + 6u, 0u);
    g_stats.pdus_built++;
    g_stats.bytes_out += 8u;
    return 8u;
}

WASM_EXPORT uint32_t irtranp_scep_build_put_resp(uint32_t ack_or_nack,
                                                 uint32_t error_code,
                                                 uint32_t dest_pid,
                                                 uint32_t src_pid,
                                                 uint32_t cmd_id) {
    uint32_t pdu_type = ack_or_nack ? PDU_TYPE_REPLY_ACK : PDU_TYPE_REPLY_NACK;
    uint32_t off = 36u;

    /* Put response carries a single ERR0 binary 2-byte attribute (12 bytes). */
    g_io_buf[0] = 0u;
    g_io_buf[1] = MSG_TYPE_DATA;
    g_io_buf[2] = INF_TYPE_USER_DATA;
    g_io_buf[3] = (uint8_t)(4u + COMMAND_HEADER_SIZE + 12u);
    g_io_buf[4] = INF_VERSION;
    g_io_buf[5] = DFLAG_SINGLE_PDU;
    write_be16(g_io_buf + 6u, COMMAND_HEADER_SIZE + 12u);
    build_command_header(g_io_buf + 8u, pdu_type, 12u, dest_pid, src_pid, cmd_id);

    /* ERR0 attribute */
    copy_bytes(g_io_buf + off, g_bftp_attr_names[ERR0], BFTP_NAME_SIZE);
    write_be32(g_io_buf + off + 4u, 4u); /* Type(1)+Flag(1)+Value(2) */
    g_io_buf[off + 8u] = ATTR_TYPE_BINARY;
    g_io_buf[off + 9u] = ATTR_FLAG_DEFAULT;
    write_be16(g_io_buf + off + 10u, error_code);
    off += 12u;

    g_stats.pdus_built++;
    g_stats.bytes_out += off;
    return off;
}

/* ------------------------------------------------------------------ */
/* bFTP parser, builder, and validators (bftp.h / bftp.cpp)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irtranp_bftp_lookup_attr(uint32_t name_off) {
    uint32_t i;
    if (name_off + BFTP_NAME_SIZE > IRTRANP_IO_BUF_SIZE) {
        return INVALID_ATTR;
    }
    for (i = 0u; i < 10u; i++) {
        if (match_bytes(g_io_buf + name_off, g_bftp_attr_names[i], BFTP_NAME_SIZE)) {
            return i;
        }
    }
    return INVALID_ATTR;
}

WASM_EXPORT uint32_t irtranp_bftp_attr_type(uint32_t attr_id) {
    if (attr_id < 10u) {
        return g_bftp_attr_types[attr_id];
    }
    return 0xFFu;
}

WASM_EXPORT uint32_t irtranp_bftp_lookup_wht0(uint32_t val_off) {
    const uint8_t rimg[4] = { 'R', 'I', 'M', 'G' };
    const uint8_t rinf[4] = { 'R', 'I', 'N', 'F' };
    const uint8_t rcmd[4] = { 'R', 'C', 'M', 'D' };

    if (val_off + WHT0_ATTRIB_SIZE > IRTRANP_IO_BUF_SIZE) {
        return INVALID_ATTR;
    }
    if (match_bytes(g_io_buf + val_off, rimg, 4u)) {
        return RIMG;
    }
    if (match_bytes(g_io_buf + val_off, rinf, 4u)) {
        return RINF;
    }
    if (match_bytes(g_io_buf + val_off, rcmd, 4u)) {
        return RCMD;
    }
    return INVALID_ATTR;
}

WASM_EXPORT uint32_t irtranp_bftp_is_query(uint32_t bftp_op) {
    return ((bftp_op & BFTP_QUERY_MASK) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t irtranp_bftp_map_error(uint32_t put_error) {
    switch (put_error) {
    case ERROR_PUT_NO_ERROR:
        return MAP_ERR_NONE;
    case ERROR_PUT_FILE_SYSTEM_FULL:
        return MAP_ERR_DISK_FULL;
    case ERROR_PUT_ABORT_EXECUTION:
        return MAP_ERR_SCEP_ABORT;
    case ERROR_PUT_UNDEFINED_ERROR:
    case ERROR_PUT_ILLEGAL_DATA:
    case ERROR_PUT_UNSUPPORTED_PID:
    case ERROR_PUT_ILLEGAL_ATTR:
    case ERROR_PUT_UNSUPPORTED_CMD:
    case ERROR_PUT_NO_FILE_OR_DIR:
    case ERROR_PUT_LOW_BATTERY:
        return MAP_ERR_INVALID_PROTOCOL;
    default:
        return MAP_ERR_NONE;
    }
}

/*
 * Parse one BFTP_ATTRIBUTE at g_io_buf[buf_off..buf_off+buf_len).
 * Writes u32 slots to g_meta_buf:
 *   slot 0: attr_id (FIL0..RPL0 or INVALID_ATTR)
 *   slot 1: type
 *   slot 2: flag
 *   slot 3: val_off
 *   slot 4: val_len
 *   slot 5: next_off
 */
WASM_EXPORT uint32_t irtranp_bftp_parse_attr(uint32_t buf_off, uint32_t buf_len) {
    uint32_t attr_id;
    uint32_t raw_len;
    uint32_t val_len;
    uint32_t next_off;

    if (buf_off > IRTRANP_IO_BUF_SIZE ||
        buf_len > IRTRANP_IO_BUF_SIZE - buf_off) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }
    if (buf_len < BFTP_ATTR_HEADER_SIZE) {
        g_stats.errors++;
        return IRTRANP_ERR_TRUNCATED;
    }
    attr_id = irtranp_bftp_lookup_attr(buf_off);
    raw_len = read_be32(g_io_buf + buf_off + 4u);
    if (raw_len < 2u) {
        g_stats.errors++;
        return IRTRANP_ERR_INVALID;
    }
    val_len = raw_len - 2u; /* BftpValueLength(length) */
    if (BFTP_ATTR_HEADER_SIZE + val_len > buf_len) {
        g_stats.errors++;
        return IRTRANP_ERR_TRUNCATED;
    }
    next_off = buf_off + BFTP_ATTR_HEADER_SIZE + val_len;

    write_meta_u32(0u, attr_id);
    write_meta_u32(1u, g_io_buf[buf_off + 8u]);
    write_meta_u32(2u, g_io_buf[buf_off + 9u]);
    write_meta_u32(3u, buf_off + BFTP_ATTR_HEADER_SIZE);
    write_meta_u32(4u, val_len);
    write_meta_u32(5u, next_off);

    g_stats.attrs_parsed++;
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_bftp_build_attr(uint32_t dst_off,
                                             uint32_t attr_id,
                                             uint32_t flag,
                                             uint32_t val_off,
                                             uint32_t val_len) {
    uint32_t total = BFTP_ATTR_HEADER_SIZE + val_len;
    uint32_t i;

    if (attr_id >= 10u) {
        return 0u;
    }
    if (dst_off > IRTRANP_IO_BUF_SIZE ||
        total > IRTRANP_IO_BUF_SIZE - dst_off) {
        return 0u;
    }
    if (val_off > IRTRANP_IO_BUF_SIZE ||
        val_len > IRTRANP_IO_BUF_SIZE - val_off) {
        return 0u;
    }
    if (val_len > 0u && dst_off + BFTP_ATTR_HEADER_SIZE != val_off) {
        if (dst_off + BFTP_ATTR_HEADER_SIZE < val_off) {
            for (i = 0u; i < val_len; i++) {
                g_io_buf[dst_off + BFTP_ATTR_HEADER_SIZE + i] = g_io_buf[val_off + i];
            }
        } else {
            for (i = val_len; i > 0u; i--) {
                g_io_buf[dst_off + BFTP_ATTR_HEADER_SIZE + i - 1u] = g_io_buf[val_off + i - 1u];
            }
        }
    }
    copy_bytes(g_io_buf + dst_off, g_bftp_attr_names[attr_id], BFTP_NAME_SIZE);
    write_be32(g_io_buf + dst_off + 4u, val_len + 2u);
    g_io_buf[dst_off + 8u] = g_bftp_attr_types[attr_id];
    g_io_buf[dst_off + 9u] = (uint8_t)(flag & 0xFFu);
    return total;
}

/*
 * Builds the exact bftp.cpp RIMG / RINF / RCMD response attribute into g_io_buf[0..).
 * Returns byte length written, or 0 on unknown wht0_type.
 */
WASM_EXPORT uint32_t irtranp_bftp_build_wht0_resp(uint32_t wht0_type) {
    const uint8_t *payload;
    uint32_t payload_len;

    if (wht0_type == RIMG) {
        payload = g_rimg_resp;
        payload_len = BFTP_RIMG_ATTR_VALUE_SIZE;
    } else if (wht0_type == RINF) {
        payload = g_rinf_resp;
        payload_len = BFTP_RINF_ATTR_VALUE_SIZE;
    } else if (wht0_type == RCMD) {
        payload = g_rcmd_resp;
        payload_len = BFTP_RCMD_ATTR_VALUE_SIZE;
    } else {
        return 0u;
    }

    copy_bytes(g_io_buf, g_bftp_attr_names[RPL0], BFTP_NAME_SIZE);
    write_be32(g_io_buf + 4u, payload_len + 2u);
    g_io_buf[8] = ATTR_TYPE_BINARY;
    g_io_buf[9] = ATTR_FLAG_DEFAULT;
    copy_bytes(g_io_buf + 10u, payload, payload_len);
    g_stats.bytes_out += 10u + payload_len;
    return 10u + payload_len;
}

WASM_EXPORT uint32_t irtranp_bftp_validate_filename(uint32_t off, uint32_t len) {
    uint32_t i;
    uint32_t dot_count = 0u;
    uint32_t base_len = 0u;
    uint32_t ext_len = 0u;

    if (len == 0u || len > 64u) {
        return IRTRANP_ERR_BAD_NAME;
    }
    if (off > IRTRANP_IO_BUF_SIZE || len > IRTRANP_IO_BUF_SIZE - off) {
        return IRTRANP_ERR_INVALID;
    }
    if (g_io_buf[off] == (uint8_t)'.' || g_io_buf[off] == (uint8_t)' ') {
        return IRTRANP_ERR_BAD_NAME;
    }
    for (i = 0u; i < len; i++) {
        uint32_t c = g_io_buf[off + i];
        if (is_forbidden_nt_char(c)) {
            return IRTRANP_ERR_BAD_NAME;
        }
        if (c == (uint32_t)'.') {
            dot_count++;
            if (dot_count > 1u) {
                return IRTRANP_ERR_BAD_NAME;
            }
        } else if (dot_count == 0u) {
            base_len++;
        } else {
            ext_len++;
        }
    }
    if (base_len == 0u) {
        return IRTRANP_ERR_BAD_NAME;
    }
    if (dot_count == 1u && ext_len == 0u) {
        return IRTRANP_ERR_BAD_NAME;
    }
    if (len <= FILE_NAME_SIZE && base_len <= 8u && ext_len <= 3u) {
        return IRTRANP_OK;
    }
    /* Longer valid non-traversal filenames are also accepted for LFL0 */
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_bftp_validate_datetime(uint32_t off, uint32_t len) {
    uint32_t year, month, day, hour, minute, second;

    if (len != BFTP_DATE_TIME_SIZE) {
        return IRTRANP_ERR_INVALID;
    }
    if (off > IRTRANP_IO_BUF_SIZE || len > IRTRANP_IO_BUF_SIZE - off) {
        return IRTRANP_ERR_INVALID;
    }
    year = parse_dec(g_io_buf + off + 0u, 4u);
    month = parse_dec(g_io_buf + off + 4u, 2u);
    day = parse_dec(g_io_buf + off + 6u, 2u);
    hour = parse_dec(g_io_buf + off + 8u, 2u);
    minute = parse_dec(g_io_buf + off + 10u, 2u);
    second = parse_dec(g_io_buf + off + 12u, 2u);

    if (year == 0xFFFFFFFFu || year < 1980u || year > 2099u) {
        return IRTRANP_ERR_INVALID;
    }
    if (month < 1u || month > 12u || day < 1u || day > 31u) {
        return IRTRANP_ERR_INVALID;
    }
    if (hour > 23u || minute > 59u || second > 59u) {
        return IRTRANP_ERR_INVALID;
    }
    return IRTRANP_OK;
}

/*
 * Parse UPF_HEADER and first UPF_ENTRY in g_io_buf[0..buf_len).
 * Writes u32 slots to g_meta_buf:
 *   slot 0: file_id
 *   slot 1: file_version
 *   slot 2: num_entries
 *   slot 3: num_tables
 *   slot 4: charset_code
 *   slot 5: entry0_start_addr
 *   slot 6: entry0_data_size
 *   slot 7: entry0_data_type_id
 */
WASM_EXPORT uint32_t irtranp_bftp_parse_upf_header(uint32_t buf_len) {
    uint32_t num_entries;
    uint32_t start_addr = 0u;
    uint32_t data_size = 0u;
    uint32_t data_type = 0u;

    if (buf_len > IRTRANP_IO_BUF_SIZE || buf_len < UPF_HEADER_SIZE) {
        g_stats.errors++;
        return IRTRANP_ERR_TRUNCATED;
    }
    if (!match_bytes(g_io_buf, g_upf_sig_sss, 8u) ||
        !match_bytes(g_io_buf + 8u, g_upf_sig_upf, 8u)) {
        g_stats.errors++;
        return IRTRANP_ERR_BAD_MARKER;
    }
    num_entries = g_io_buf[60];
    if (num_entries > 0u && buf_len >= UPF_HEADER_SIZE + UPF_ENTRY_SIZE) {
        start_addr = read_be32(g_io_buf + UPF_HEADER_SIZE + 0u);
        data_size = read_be32(g_io_buf + UPF_HEADER_SIZE + 4u);
        data_type = g_io_buf[UPF_HEADER_SIZE + 8u];
    }

    write_meta_u32(0u, read_be16(g_io_buf + 16u));
    write_meta_u32(1u, read_be16(g_io_buf + 18u));
    write_meta_u32(2u, num_entries);
    write_meta_u32(3u, g_io_buf[61]);
    write_meta_u32(4u, g_io_buf[63]);
    write_meta_u32(5u, start_addr);
    write_meta_u32(6u, data_size);
    write_meta_u32(7u, data_type);

    g_stats.upf_parsed++;
    return IRTRANP_OK;
}

/* ------------------------------------------------------------------ */
/* Connection table and SCEP state machine (conn.h / scep.h)          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t irtranp_conn_open(uint32_t socket_id, uint32_t save_as_upf) {
    uint32_t i;
    for (i = 0u; i < MAX_MAP_ENTRIES; i++) {
        if (!g_conns[i].in_use) {
            g_conns[i].in_use = 1u;
            g_conns[i].socket_id = socket_id;
            g_conns[i].state = STATE_CLOSED;
            g_conns[i].send_pdu_size = DEFAULT_PDU_SIZE;
            g_conns[i].recv_pdu_size = DEFAULT_PDU_SIZE;
            g_conns[i].dest_pid = DEFAULT_PID;
            g_conns[i].src_pid = DEFAULT_PID;
            g_conns[i].pending_reads = 0u;
            g_conns[i].pending_writes = 0u;
            g_conns[i].bytes_written = 0u;
            g_conns[i].save_as_upf = save_as_upf ? 1u : 0u;
            return i + 1u; /* 1-based handle */
        }
    }
    g_stats.errors++;
    return 0u;
}

WASM_EXPORT uint32_t irtranp_conn_close(uint32_t handle) {
    if (handle == 0u || handle > MAX_MAP_ENTRIES) {
        return IRTRANP_ERR_INVALID;
    }
    if (!g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    g_conns[handle - 1u].in_use = 0u;
    g_conns[handle - 1u].state = STATE_CLOSED;
    g_conns[handle - 1u].pending_reads = 0u;
    g_conns[handle - 1u].pending_writes = 0u;
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_find_by_socket(uint32_t socket_id) {
    uint32_t i;
    for (i = 0u; i < MAX_MAP_ENTRIES; i++) {
        if (g_conns[i].in_use && g_conns[i].socket_id == socket_id) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t irtranp_conn_get_state(uint32_t handle) {
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return 0xFFFFFFFFu;
    }
    return g_conns[handle - 1u].state;
}

WASM_EXPORT uint32_t irtranp_conn_transition(uint32_t handle, uint32_t event) {
    irtranp_conn_t *c;
    uint32_t next;

    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        g_stats.errors++;
        return IRTRANP_ERR_NOT_FOUND;
    }
    c = &g_conns[handle - 1u];
    next = c->state;

    switch (c->state) {
    case STATE_CLOSED:
        if (event == EVT_SEND_CONNECT_REQ || event == EVT_RECV_CONNECT_REQ) {
            next = STATE_CONNECTING;
        } else if (event == EVT_DISCONNECT) {
            next = STATE_CLOSED;
        } else {
            g_stats.errors++;
            return IRTRANP_ERR_STATE;
        }
        break;
    case STATE_CONNECTING:
        if (event == EVT_RECV_CONNECT_ACK || event == EVT_SEND_CONNECT_ACK) {
            next = STATE_CONNECTED;
        } else if (event == EVT_RECV_CONNECT_NACK ||
                   event == EVT_DISCONNECT ||
                   event == EVT_ABORT) {
            next = STATE_CLOSED;
        } else {
            g_stats.errors++;
            return IRTRANP_ERR_STATE;
        }
        break;
    case STATE_CONNECTED:
        if (event == EVT_DISCONNECT || event == EVT_ABORT) {
            next = STATE_CLOSED;
        } else {
            g_stats.errors++;
            return IRTRANP_ERR_STATE;
        }
        break;
    default:
        g_stats.errors++;
        return IRTRANP_ERR_STATE;
    }

    c->state = next;
    g_stats.state_transitions++;
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_set_pids(uint32_t handle,
                                           uint32_t dest_pid,
                                           uint32_t src_pid) {
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    g_conns[handle - 1u].dest_pid = dest_pid & 0xFFFFu;
    g_conns[handle - 1u].src_pid = src_pid & 0xFFFFu;
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_set_pdu_sizes(uint32_t handle,
                                                uint32_t send_size,
                                                uint32_t recv_size) {
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    if (send_size < PDU_SIZE_1 || send_size > MAX_PDU_SIZE ||
        recv_size < PDU_SIZE_1 || recv_size > MAX_PDU_SIZE) {
        return IRTRANP_ERR_INVALID;
    }
    g_conns[handle - 1u].send_pdu_size = send_size;
    g_conns[handle - 1u].recv_pdu_size = recv_size;
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_io_begin(uint32_t handle, uint32_t is_write) {
    irtranp_conn_t *c;
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    c = &g_conns[handle - 1u];
    if (is_write) {
        c->pending_writes++;
    } else {
        c->pending_reads++;
    }
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_io_end(uint32_t handle,
                                         uint32_t is_write,
                                         uint32_t bytes) {
    irtranp_conn_t *c;
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    c = &g_conns[handle - 1u];
    if (is_write) {
        if (c->pending_writes > 0u) {
            c->pending_writes--;
        }
        c->bytes_written += bytes;
    } else {
        if (c->pending_reads > 0u) {
            c->pending_reads--;
        }
    }
    return IRTRANP_OK;
}

WASM_EXPORT uint32_t irtranp_conn_get_info(uint32_t handle) {
    irtranp_conn_t *c;
    if (handle == 0u || handle > MAX_MAP_ENTRIES || !g_conns[handle - 1u].in_use) {
        return IRTRANP_ERR_NOT_FOUND;
    }
    c = &g_conns[handle - 1u];
    write_meta_u32(0u, c->state);
    write_meta_u32(1u, c->socket_id);
    write_meta_u32(2u, c->send_pdu_size);
    write_meta_u32(3u, c->recv_pdu_size);
    write_meta_u32(4u, c->dest_pid);
    write_meta_u32(5u, c->src_pid);
    write_meta_u32(6u, c->pending_reads);
    write_meta_u32(7u, c->pending_writes);
    write_meta_u32(8u, c->bytes_written);
    write_meta_u32(9u, c->save_as_upf);
    return IRTRANP_OK;
}
