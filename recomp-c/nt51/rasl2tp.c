/*
 * rasl2tp.c - Windows XP SP1 L2TP Miniport Driver (rasl2tp.sys)
 * Freestanding C->WASM port of core RFC 2661 L2TP header codec,
 * AVP builder/walker, control connection and session (call) FSMs,
 * wrap-safe 16-bit Ns/Nr sequence window check, and ZLB ACK helper.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ndis/rasl2tp/):
 *   l2tp.h     - L2TP_CALL_PARAMETERS, L2TPCPF_ExclusiveTunnel
 *   l2tprfc.h  - L2TP_UdpPort (1701), L2TP_ProtocolVersion (0x0100),
 *                L2TP_MaxFrameSize (1500), L2TP_MaxHeaderSize (14),
 *                L2TP_DefaultReceiveWindow (4), L2TP_AvpHeaderSize (6),
 *                CMT_*, ATTR_*, GERR_*, TRESULT_*, CRESULT_*,
 *                HBM_*, VER_L2tp, ABM_*, BBM_*, FBM_*,
 *                L2TPCCSTATE, L2TPCALLSTATE
 *   fsm.c      - FsmReceive, FsmOpenIdleTunnel, FsmOpenCall,
 *                FsmCloseTunnel, FsmCloseCall,
 *                FsmTunnelIdle, FsmTunnelWaitCtlReply,
 *                FsmTunnelWaitCtlConnect, FsmTunnelEstablished,
 *                FsmInCall*, FsmOutCall*
 *   send.c     - BuildL2tpHeader, SendZlb, BuildAvpUs, BuildAvpUl
 *   receive.c  - CompareSequence, ControlAcknowledged
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset, large buffers are static, no __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 l2tprfc.h constants                                         */
/* ------------------------------------------------------------------ */

#define L2TP_UdpPort                 1701u
#define L2TP_IpProtocol              254u
#define L2TP_HelloMs                 60000u
#define L2TP_MaxFrameSize            1500u
#define L2TP_MaxHeaderSize           14u
#define L2TP_MaxPayloadHeader        22u
#define L2TP_DefaultReceiveWindow    4u
#define L2TP_ProtocolVersion         0x0100u
#define L2TP_DefaultSendTimeoutMs    1000u
#define L2TP_DefaultMaxSendTimeoutMs 10000u
#define L2TP_DefaultMaxRetransmits   5u
#define L2TP_AvpHeaderSize           6u

/* Control Message Types (l2tprfc.h) */
#define CMT_SCCRQ    1u
#define CMT_SCCRP    2u
#define CMT_SCCCN    3u
#define CMT_StopCCN  4u
#define CMT_StopCCRP 5u
#define CMT_Hello    6u
#define CMT_OCRQ     7u
#define CMT_OCRP     8u
#define CMT_OCCN     9u
#define CMT_ICRQ     10u
#define CMT_ICRP     11u
#define CMT_ICCN     12u
#define CMT_CCRQ     13u
#define CMT_CDN      14u
#define CMT_WEN      15u
#define CMT_SLI      16u

/* Attribute codes (l2tprfc.h) */
#define ATTR_MsgType            0u
#define ATTR_Result             1u
#define ATTR_ProtocolVersion    2u
#define ATTR_FramingCaps        3u
#define ATTR_BearerCaps         4u
#define ATTR_TieBreaker         5u
#define ATTR_FirmwareRevision   6u
#define ATTR_HostName           7u
#define ATTR_VendorName         8u
#define ATTR_AssignedTunnelId   9u
#define ATTR_RWindowSize        10u
#define ATTR_Challenge          11u
#define ATTR_Q931Cause          12u
#define ATTR_ChallengeResponse  13u
#define ATTR_AssignedCallId     14u
#define ATTR_CallSerialNumber   15u

/* General error codes (l2tprfc.h) */
#define GERR_None                0u
#define GERR_NoControlConnection 1u
#define GERR_BadLength           2u
#define GERR_BadValue            3u
#define GERR_NoResources         4u
#define GERR_BadCallId           5u

/* L2TP header bitmasks (l2tprfc.h / RFC 2661 Section 3.1)
 * Note: NT 5.1 l2tprfc.h names the sequence bit HBM_F and offset bit HBM_S.
 * RFC 2661 names them S (0x0800) and O (0x0200). Both map to identical bits.
 */
#define HBM_T        0x8000u  /* Control packet */
#define HBM_L        0x4000u  /* Length field present */
#define HBM_R        0x2000u  /* Reset Sr (NT 5.1 draft-12) */
#define HBM_F        0x0800u  /* Ns/Nr present (RFC 2661 S bit) */
#define HBM_S        0x0200u  /* Offset Size present (RFC 2661 O bit) */
#define HBM_P        0x0100u  /* Priority bit */
#define HBM_Reserved 0x14FCu  /* Reserved bits in RFC 2661 (excluding R) */
#define HBM_Bits     0xFFFCu
#define HBM_Ver      0x0003u
#define HBM_Control  0xC800u  /* T | L | S (HBM_F) */

#define VER_L2f      0x0000u
#define VER_L2tp     0x0002u

/* AVP header bitmasks (l2tprfc.h / RFC 2661 Section 4.1) */
#define ABM_M             0x8000u
#define ABM_H             0x4000u
#define ABM_Reserved      0x3C00u
#define ABM_OverallLength 0x03FFu

/* L2TPCCSTATE (l2tprfc.h) */
#define CCS_Idle           0u
#define CCS_WaitCtlReply   1u
#define CCS_WaitCtlConnect 2u
#define CCS_Established    3u

/* L2TPCALLSTATE (l2tprfc.h) */
#define CS_Idle           0u
#define CS_WaitTunnel     1u
#define CS_WaitReply      2u
#define CS_WaitConnect    3u
#define CS_WaitDisconnect 4u
#define CS_WaitCsAnswer   5u
#define CS_Established    6u

/* Error codes returned by exported helpers */
#define L2TP_ERR_NULL         (-1)
#define L2TP_ERR_BUFFER       (-2)
#define L2TP_ERR_VERSION      (-3)
#define L2TP_ERR_FLAGS        (-4)
#define L2TP_ERR_LENGTH       (-5)
#define L2TP_ERR_OFFSET       (-6)
#define L2TP_ERR_AVP_RESERVED (-7)
#define L2TP_ERR_AVP_LENGTH   (-8)
#define L2TP_ERR_FSM_STATE    (-9)
#define L2TP_ERR_SEQ_WINDOW   (-10)

#define L2TP_WORK_BUF_SIZE    1536u

/* ------------------------------------------------------------------ */
/* Static state (no large wasm32 stack frames)                        */
/* ------------------------------------------------------------------ */

static uint8_t g_work_buf[L2TP_WORK_BUF_SIZE];

typedef struct {
    uint16_t flags;
    uint16_t version;
    uint16_t length;
    uint16_t tunnel_id;
    uint16_t session_id;
    uint16_t ns;
    uint16_t nr;
    uint16_t offset_size;
    uint16_t hdr_len;
    uint8_t  is_control;
    uint8_t  has_length;
    uint8_t  has_seq;
    uint8_t  has_offset;
} l2tp_decoded_hdr_t;

static l2tp_decoded_hdr_t g_hdr;

typedef struct {
    uint8_t *buf;
    uint32_t cap;
    uint32_t pos;
} l2tp_avp_builder_t;

static l2tp_avp_builder_t g_builder;

typedef struct {
    const uint8_t *buf;
    uint32_t len;
    uint32_t pos;
    uint8_t  mandatory;
    uint8_t  hidden;
    uint16_t total_len;
    uint16_t vendor_id;
    uint16_t attr_type;
    uint32_t val_off;
    uint32_t val_len;
} l2tp_avp_walker_t;

static l2tp_avp_walker_t g_walker;

typedef struct {
    uint32_t state;
    uint16_t assigned_tunnel_id;
    uint16_t peer_tunnel_id;
    uint16_t recv_window;
    uint16_t ns;
    uint16_t nr;
    uint16_t peer_nr;
    uint16_t pad;
} l2tp_tunnel_fsm_t;

static l2tp_tunnel_fsm_t g_tunnel;

typedef struct {
    uint32_t state;
    uint16_t assigned_session_id;
    uint16_t peer_session_id;
    uint8_t  is_incoming;
    uint8_t  pad[3];
} l2tp_call_fsm_t;

static l2tp_call_fsm_t g_call;

/* ------------------------------------------------------------------ */
/* Freestanding byte and big-endian helpers (no libc imports)         */
/* ------------------------------------------------------------------ */

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Shared work buffer & protocol constants                            */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t l2tp_get_work_buf(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT uint32_t l2tp_get_work_buf_size(void) {
    return L2TP_WORK_BUF_SIZE;
}

WASM_EXPORT uint32_t l2tp_get_udp_port(void) {
    return L2TP_UdpPort;
}

WASM_EXPORT uint32_t l2tp_get_protocol_version(void) {
    return L2TP_ProtocolVersion;
}

WASM_EXPORT uint32_t l2tp_get_default_receive_window(void) {
    return L2TP_DefaultReceiveWindow;
}

WASM_EXPORT uint32_t l2tp_get_avp_header_size(void) {
    return L2TP_AvpHeaderSize;
}

WASM_EXPORT uint32_t l2tp_get_max_header_size(void) {
    return L2TP_MaxHeaderSize;
}

WASM_EXPORT uint32_t l2tp_get_max_frame_size(void) {
    return L2TP_MaxFrameSize;
}

/* ------------------------------------------------------------------ */
/* RFC 2661 L2TP header codec (send.c!BuildL2tpHeader, l2tprfc.h)     */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t l2tp_header_encode(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t flags,
    uint32_t total_len,
    uint32_t tunnel_id,
    uint32_t session_id,
    uint32_t ns,
    uint32_t nr,
    uint32_t offset_size)
{
    uint8_t *buf;
    uint16_t bits;
    uint32_t hdr_len;
    uint32_t pos;

    if (buf_ptr == 0u) {
        return L2TP_ERR_NULL;
    }

    bits = (uint16_t)(flags & 0xFFFFu);
    if ((bits & HBM_Ver) != VER_L2tp) {
        return L2TP_ERR_VERSION;
    }

    /* RFC 2661 Section 3.1: Control messages MUST have T=1, L=1, S=1, O=0, P=0. */
    if ((bits & HBM_T) != 0u) {
        if ((bits & (HBM_L | HBM_F)) != (HBM_L | HBM_F)) {
            return L2TP_ERR_FLAGS;
        }
        if ((bits & (HBM_S | HBM_P)) != 0u) {
            return L2TP_ERR_FLAGS;
        }
    }

    hdr_len = 6u; /* Flags(2) + TunnelID(2) + SessionID(2) */
    if ((bits & HBM_L) != 0u) {
        hdr_len += 2u;
    }
    if ((bits & HBM_F) != 0u) {
        hdr_len += 4u;
    }
    if ((bits & HBM_S) != 0u) {
        hdr_len += 2u;
    }

    if (buf_cap < hdr_len) {
        return L2TP_ERR_BUFFER;
    }

    buf = (uint8_t *)(uintptr_t)buf_ptr;
    write_be16(buf, bits);
    pos = 2u;

    if ((bits & HBM_L) != 0u) {
        uint16_t enc_len = (total_len == 0u) ? (uint16_t)hdr_len : (uint16_t)total_len;
        if (enc_len < hdr_len) {
            return L2TP_ERR_LENGTH;
        }
        write_be16(buf + pos, enc_len);
        pos += 2u;
    }

    write_be16(buf + pos, (uint16_t)(tunnel_id & 0xFFFFu));
    pos += 2u;
    write_be16(buf + pos, (uint16_t)(session_id & 0xFFFFu));
    pos += 2u;

    if ((bits & HBM_F) != 0u) {
        write_be16(buf + pos, (uint16_t)(ns & 0xFFFFu));
        pos += 2u;
        write_be16(buf + pos, (uint16_t)(nr & 0xFFFFu));
        pos += 2u;
    }

    if ((bits & HBM_S) != 0u) {
        write_be16(buf + pos, (uint16_t)(offset_size & 0xFFFFu));
        pos += 2u;
    }

    return (int32_t)pos;
}

WASM_EXPORT int32_t l2tp_header_decode(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *buf;
    uint16_t bits;
    uint16_t ver;
    uint32_t pos;
    uint32_t hdr_len;
    uint32_t eff_len;
    uint16_t length_field;
    uint16_t tunnel_id;
    uint16_t session_id;
    uint16_t ns;
    uint16_t nr;
    uint16_t offset_size;
    uint8_t is_ctrl;
    uint8_t has_len;
    uint8_t has_seq;
    uint8_t has_off;

    byte_zero((uint8_t *)&g_hdr, (uint32_t)sizeof(g_hdr));

    if (buf_ptr == 0u) {
        return L2TP_ERR_NULL;
    }
    if (buf_len < 6u) {
        return L2TP_ERR_LENGTH;
    }

    buf = (const uint8_t *)(uintptr_t)buf_ptr;
    bits = read_be16(buf);
    ver = (uint16_t)(bits & HBM_Ver);
    if (ver != VER_L2tp) {
        return L2TP_ERR_VERSION;
    }

    is_ctrl = (uint8_t)(((bits & HBM_T) != 0u) ? 1u : 0u);
    has_len = (uint8_t)(((bits & HBM_L) != 0u) ? 1u : 0u);
    has_seq = (uint8_t)(((bits & HBM_F) != 0u) ? 1u : 0u);
    has_off = (uint8_t)(((bits & HBM_S) != 0u) ? 1u : 0u);

    if (is_ctrl != 0u) {
        if (has_len == 0u || has_seq == 0u) {
            return L2TP_ERR_FLAGS;
        }
        if (has_off != 0u || (bits & HBM_P) != 0u) {
            return L2TP_ERR_FLAGS;
        }
    }

    hdr_len = 6u;
    if (has_len != 0u) {
        hdr_len += 2u;
    }
    if (has_seq != 0u) {
        hdr_len += 4u;
    }
    if (has_off != 0u) {
        hdr_len += 2u;
    }

    if (buf_len < hdr_len) {
        return L2TP_ERR_LENGTH;
    }

    pos = 2u;
    length_field = 0u;
    eff_len = buf_len;
    if (has_len != 0u) {
        length_field = read_be16(buf + pos);
        pos += 2u;
        if (length_field < hdr_len || (uint32_t)length_field > buf_len) {
            return L2TP_ERR_LENGTH;
        }
        eff_len = (uint32_t)length_field;
    }

    tunnel_id = read_be16(buf + pos);
    pos += 2u;
    session_id = read_be16(buf + pos);
    pos += 2u;

    ns = 0u;
    nr = 0u;
    if (has_seq != 0u) {
        ns = read_be16(buf + pos);
        pos += 2u;
        nr = read_be16(buf + pos);
        pos += 2u;
    }

    offset_size = 0u;
    if (has_off != 0u) {
        offset_size = read_be16(buf + pos);
        pos += 2u;
        if (pos + (uint32_t)offset_size > eff_len) {
            return L2TP_ERR_OFFSET;
        }
    }

    g_hdr.flags = bits;
    g_hdr.version = ver;
    g_hdr.length = has_len ? length_field : (uint16_t)buf_len;
    g_hdr.tunnel_id = tunnel_id;
    g_hdr.session_id = session_id;
    g_hdr.ns = ns;
    g_hdr.nr = nr;
    g_hdr.offset_size = offset_size;
    g_hdr.hdr_len = (uint16_t)pos;
    g_hdr.is_control = is_ctrl;
    g_hdr.has_length = has_len;
    g_hdr.has_seq = has_seq;
    g_hdr.has_offset = has_off;

    return (int32_t)pos;
}

WASM_EXPORT int32_t l2tp_header_validate(uint32_t buf_ptr, uint32_t buf_len) {
    int32_t rc = l2tp_header_decode(buf_ptr, buf_len);
    return (rc >= 0) ? 1 : rc;
}

WASM_EXPORT uint32_t l2tp_hdr_get_flags(void)       { return g_hdr.flags; }
WASM_EXPORT uint32_t l2tp_hdr_get_version(void)     { return g_hdr.version; }
WASM_EXPORT uint32_t l2tp_hdr_get_length(void)      { return g_hdr.length; }
WASM_EXPORT uint32_t l2tp_hdr_get_tunnel_id(void)   { return g_hdr.tunnel_id; }
WASM_EXPORT uint32_t l2tp_hdr_get_session_id(void)  { return g_hdr.session_id; }
WASM_EXPORT uint32_t l2tp_hdr_get_ns(void)          { return g_hdr.ns; }
WASM_EXPORT uint32_t l2tp_hdr_get_nr(void)          { return g_hdr.nr; }
WASM_EXPORT uint32_t l2tp_hdr_get_offset_size(void) { return g_hdr.offset_size; }
WASM_EXPORT uint32_t l2tp_hdr_get_hdr_len(void)     { return g_hdr.hdr_len; }
WASM_EXPORT uint32_t l2tp_hdr_get_is_control(void)  { return g_hdr.is_control; }

/* ------------------------------------------------------------------ */
/* L2TP AVP builder and walker (l2tprfc.h ABM_*, send.c!BuildAvp*)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t l2tp_avp_builder_init(uint32_t buf_ptr, uint32_t buf_cap) {
    if (buf_ptr == 0u) {
        return L2TP_ERR_NULL;
    }
    g_builder.buf = (uint8_t *)(uintptr_t)buf_ptr;
    g_builder.cap = buf_cap;
    g_builder.pos = 0u;
    return 1;
}

WASM_EXPORT uint32_t l2tp_avp_builder_pos(void) {
    return g_builder.pos;
}

WASM_EXPORT int32_t l2tp_avp_append(
    uint32_t mandatory,
    uint32_t hidden,
    uint32_t vendor_id,
    uint32_t attr_type,
    uint32_t val_ptr,
    uint32_t val_len)
{
    uint32_t total_len;
    uint16_t hdr_bits;
    uint8_t *dst;

    if (g_builder.buf == (uint8_t *)0) {
        return L2TP_ERR_NULL;
    }
    if (val_len > 0u && val_ptr == 0u) {
        return L2TP_ERR_NULL;
    }

    total_len = L2TP_AvpHeaderSize + val_len;
    if (total_len > ABM_OverallLength) {
        return L2TP_ERR_AVP_LENGTH;
    }
    if (g_builder.pos + total_len > g_builder.cap) {
        return L2TP_ERR_BUFFER;
    }

    hdr_bits = (uint16_t)(total_len & ABM_OverallLength);
    if (mandatory != 0u) {
        hdr_bits |= ABM_M;
    }
    if (hidden != 0u) {
        hdr_bits |= ABM_H;
    }

    dst = g_builder.buf + g_builder.pos;
    write_be16(dst, hdr_bits);
    write_be16(dst + 2u, (uint16_t)(vendor_id & 0xFFFFu));
    write_be16(dst + 4u, (uint16_t)(attr_type & 0xFFFFu));
    if (val_len > 0u) {
        byte_copy(dst + L2TP_AvpHeaderSize, (const uint8_t *)(uintptr_t)val_ptr, val_len);
    }

    g_builder.pos += total_len;
    return (int32_t)g_builder.pos;
}

WASM_EXPORT int32_t l2tp_avp_append_u16(
    uint32_t mandatory,
    uint32_t hidden,
    uint32_t vendor_id,
    uint32_t attr_type,
    uint32_t value)
{
    uint8_t tmp[2];
    write_be16(tmp, (uint16_t)(value & 0xFFFFu));
    return l2tp_avp_append(mandatory, hidden, vendor_id, attr_type, (uint32_t)(uintptr_t)tmp, 2u);
}

WASM_EXPORT int32_t l2tp_avp_append_u32(
    uint32_t mandatory,
    uint32_t hidden,
    uint32_t vendor_id,
    uint32_t attr_type,
    uint32_t value)
{
    uint8_t tmp[4];
    write_be32(tmp, value);
    return l2tp_avp_append(mandatory, hidden, vendor_id, attr_type, (uint32_t)(uintptr_t)tmp, 4u);
}

WASM_EXPORT int32_t l2tp_avp_append_msg_type(uint32_t msg_type) {
    return l2tp_avp_append_u16(1u, 0u, 0u, ATTR_MsgType, msg_type);
}

WASM_EXPORT int32_t l2tp_avp_append_result_code(
    uint32_t result_code,
    uint32_t error_code,
    uint32_t msg_ptr,
    uint32_t msg_len)
{
    uint32_t val_len;
    uint32_t total_len;
    uint16_t hdr_bits;
    uint8_t *dst;

    if (g_builder.buf == (uint8_t *)0) {
        return L2TP_ERR_NULL;
    }
    if (msg_len > 0u && msg_ptr == 0u) {
        return L2TP_ERR_NULL;
    }

    val_len = (error_code != 0u || msg_len > 0u) ? (4u + msg_len) : 2u;
    total_len = L2TP_AvpHeaderSize + val_len;
    if (total_len > ABM_OverallLength) {
        return L2TP_ERR_AVP_LENGTH;
    }
    if (g_builder.pos + total_len > g_builder.cap) {
        return L2TP_ERR_BUFFER;
    }

    hdr_bits = (uint16_t)(ABM_M | (total_len & ABM_OverallLength));
    dst = g_builder.buf + g_builder.pos;
    write_be16(dst, hdr_bits);
    write_be16(dst + 2u, 0u);
    write_be16(dst + 4u, (uint16_t)ATTR_Result);
    write_be16(dst + 6u, (uint16_t)(result_code & 0xFFFFu));
    if (val_len >= 4u) {
        write_be16(dst + 8u, (uint16_t)(error_code & 0xFFFFu));
    }
    if (msg_len > 0u) {
        byte_copy(dst + 10u, (const uint8_t *)(uintptr_t)msg_ptr, msg_len);
    }

    g_builder.pos += total_len;
    return (int32_t)g_builder.pos;
}

WASM_EXPORT int32_t l2tp_avp_append_protocol_version(uint32_t ver) {
    return l2tp_avp_append_u16(1u, 0u, 0u, ATTR_ProtocolVersion, ver);
}

WASM_EXPORT int32_t l2tp_avp_append_framing_caps(uint32_t caps) {
    return l2tp_avp_append_u32(1u, 0u, 0u, ATTR_FramingCaps, caps);
}

WASM_EXPORT int32_t l2tp_avp_append_assigned_tunnel_id(uint32_t tunnel_id) {
    return l2tp_avp_append_u16(1u, 0u, 0u, ATTR_AssignedTunnelId, tunnel_id);
}

WASM_EXPORT int32_t l2tp_avp_append_receive_window_size(uint32_t rwin) {
    return l2tp_avp_append_u16(1u, 0u, 0u, ATTR_RWindowSize, rwin);
}

WASM_EXPORT int32_t l2tp_avp_append_assigned_session_id(uint32_t session_id) {
    return l2tp_avp_append_u16(1u, 0u, 0u, ATTR_AssignedCallId, session_id);
}

WASM_EXPORT int32_t l2tp_avp_walk_init(uint32_t buf_ptr, uint32_t buf_len) {
    byte_zero((uint8_t *)&g_walker, (uint32_t)sizeof(g_walker));
    if (buf_ptr == 0u && buf_len > 0u) {
        return L2TP_ERR_NULL;
    }
    g_walker.buf = (const uint8_t *)(uintptr_t)buf_ptr;
    g_walker.len = buf_len;
    g_walker.pos = 0u;
    return 1;
}

WASM_EXPORT int32_t l2tp_avp_walk_next(void) {
    const uint8_t *p;
    uint16_t hdr_bits;
    uint32_t total_len;
    uint32_t remaining;

    if (g_walker.pos >= g_walker.len) {
        return 0;
    }
    remaining = g_walker.len - g_walker.pos;
    if (remaining < L2TP_AvpHeaderSize) {
        return L2TP_ERR_AVP_LENGTH;
    }

    p = g_walker.buf + g_walker.pos;
    hdr_bits = read_be16(p);
    if ((hdr_bits & ABM_Reserved) != 0u) {
        return L2TP_ERR_AVP_RESERVED;
    }
    total_len = (uint32_t)(hdr_bits & ABM_OverallLength);
    if (total_len < L2TP_AvpHeaderSize || total_len > remaining) {
        return L2TP_ERR_AVP_LENGTH;
    }

    g_walker.mandatory = (uint8_t)(((hdr_bits & ABM_M) != 0u) ? 1u : 0u);
    g_walker.hidden = (uint8_t)(((hdr_bits & ABM_H) != 0u) ? 1u : 0u);
    g_walker.total_len = (uint16_t)total_len;
    g_walker.vendor_id = read_be16(p + 2u);
    g_walker.attr_type = read_be16(p + 4u);
    g_walker.val_off = g_walker.pos + L2TP_AvpHeaderSize;
    g_walker.val_len = total_len - L2TP_AvpHeaderSize;

    g_walker.pos += total_len;
    return 1;
}

WASM_EXPORT uint32_t l2tp_avp_cur_mandatory(void) { return g_walker.mandatory; }
WASM_EXPORT uint32_t l2tp_avp_cur_hidden(void)    { return g_walker.hidden; }
WASM_EXPORT uint32_t l2tp_avp_cur_vendor_id(void) { return g_walker.vendor_id; }
WASM_EXPORT uint32_t l2tp_avp_cur_attr_type(void) { return g_walker.attr_type; }
WASM_EXPORT uint32_t l2tp_avp_cur_total_len(void) { return g_walker.total_len; }
WASM_EXPORT uint32_t l2tp_avp_cur_val_len(void)   { return g_walker.val_len; }

WASM_EXPORT uint32_t l2tp_avp_cur_val_ptr(void) {
    if (g_walker.buf == (const uint8_t *)0) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)(g_walker.buf + g_walker.val_off);
}

WASM_EXPORT uint32_t l2tp_avp_cur_u16(void) {
    if (g_walker.buf == (const uint8_t *)0 || g_walker.val_len < 2u) {
        return 0u;
    }
    return read_be16(g_walker.buf + g_walker.val_off);
}

WASM_EXPORT uint32_t l2tp_avp_cur_u32(void) {
    if (g_walker.buf == (const uint8_t *)0 || g_walker.val_len < 4u) {
        return 0u;
    }
    return read_be32(g_walker.buf + g_walker.val_off);
}

/* ------------------------------------------------------------------ */
/* Wrap-safe 16-bit Ns/Nr sequence window (receive.c!CompareSequence) */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t l2tp_compare_seq(uint32_t seq1, uint32_t seq2) {
    uint16_t us1 = (uint16_t)(seq1 & 0xFFFFu);
    uint16_t us2 = (uint16_t)(seq2 & 0xFFFFu);
    uint16_t diff = (uint16_t)(us1 - us2);

    if (diff == 0u) {
        return 0;
    }
    if (diff < 0x4000u) {
        return (int32_t)diff;
    }
    return -((int32_t)(uint16_t)(0u - diff));
}

WASM_EXPORT uint32_t l2tp_seq_in_window(uint32_t seq, uint32_t expected_nr, uint32_t window_size) {
    int32_t diff = l2tp_compare_seq(seq, expected_nr);
    if (diff >= 0 && (uint32_t)diff < window_size) {
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Control Connection FSM (fsm.c!FsmTunnel*, FsmOpenIdleTunnel, etc.) */
/* ------------------------------------------------------------------ */

WASM_EXPORT void l2tp_tunnel_reset(uint32_t tunnel_id, uint32_t recv_window) {
    byte_zero((uint8_t *)&g_tunnel, (uint32_t)sizeof(g_tunnel));
    g_tunnel.state = CCS_Idle;
    g_tunnel.assigned_tunnel_id = (uint16_t)(tunnel_id & 0xFFFFu);
    g_tunnel.recv_window = (recv_window == 0u)
        ? (uint16_t)L2TP_DefaultReceiveWindow
        : (uint16_t)(recv_window & 0xFFFFu);
}

WASM_EXPORT uint32_t l2tp_tunnel_get_state(void) { return g_tunnel.state; }
WASM_EXPORT uint32_t l2tp_tunnel_get_ns(void)    { return g_tunnel.ns; }
WASM_EXPORT uint32_t l2tp_tunnel_get_nr(void)    { return g_tunnel.nr; }
WASM_EXPORT uint32_t l2tp_tunnel_get_peer_nr(void) { return g_tunnel.peer_nr; }
WASM_EXPORT uint32_t l2tp_tunnel_get_rwin(void)  { return g_tunnel.recv_window; }

WASM_EXPORT uint32_t l2tp_tunnel_next_ns(void) {
    uint16_t cur = g_tunnel.ns;
    g_tunnel.ns = (uint16_t)(cur + 1u);
    return cur;
}

WASM_EXPORT int32_t l2tp_tunnel_accept_rx_seq(uint32_t ns, uint32_t nr) {
    int32_t diff;

    if (l2tp_compare_seq(nr, g_tunnel.peer_nr) > 0 &&
        l2tp_compare_seq(nr, g_tunnel.ns) <= 0) {
        g_tunnel.peer_nr = (uint16_t)(nr & 0xFFFFu);
    }

    diff = l2tp_compare_seq(ns, g_tunnel.nr);
    if (diff == 0) {
        g_tunnel.nr = (uint16_t)(g_tunnel.nr + 1u);
        return 1; /* In-order, accepted */
    }
    if (diff < 0) {
        return 0; /* Duplicate / old */
    }
    if ((uint32_t)diff < (uint32_t)g_tunnel.recv_window) {
        return 2; /* Out-of-order, within receive window */
    }
    return L2TP_ERR_SEQ_WINDOW;
}

WASM_EXPORT int32_t l2tp_tunnel_open(void) {
    if (g_tunnel.state != CCS_Idle) {
        return L2TP_ERR_FSM_STATE;
    }
    g_tunnel.state = CCS_WaitCtlReply;
    return (int32_t)CMT_SCCRQ;
}

WASM_EXPORT int32_t l2tp_tunnel_close(void) {
    if (g_tunnel.state == CCS_Idle || g_tunnel.state == CCS_WaitCtlReply) {
        g_tunnel.state = CCS_Idle;
        return 0;
    }
    g_tunnel.state = CCS_Idle;
    return (int32_t)CMT_StopCCN;
}

WASM_EXPORT int32_t l2tp_tunnel_rx(uint32_t msg_type) {
    switch (g_tunnel.state) {
        case CCS_Idle:
            if (msg_type == CMT_SCCRQ) {
                g_tunnel.state = CCS_WaitCtlConnect;
                return (int32_t)CMT_SCCRP;
            }
            return L2TP_ERR_FSM_STATE;

        case CCS_WaitCtlReply:
            if (msg_type == CMT_SCCRP) {
                g_tunnel.state = CCS_Established;
                return (int32_t)CMT_SCCCN;
            }
            if (msg_type == CMT_StopCCN) {
                g_tunnel.state = CCS_Idle;
                return 0;
            }
            return L2TP_ERR_FSM_STATE;

        case CCS_WaitCtlConnect:
            if (msg_type == CMT_SCCCN) {
                g_tunnel.state = CCS_Established;
                return 0;
            }
            if (msg_type == CMT_StopCCN) {
                g_tunnel.state = CCS_Idle;
                return 0;
            }
            return L2TP_ERR_FSM_STATE;

        case CCS_Established:
            if (msg_type == CMT_StopCCN) {
                g_tunnel.state = CCS_Idle;
                return 0;
            }
            if (msg_type == CMT_Hello) {
                return 0; /* Acked with ZLB */
            }
            return L2TP_ERR_FSM_STATE;

        default:
            return L2TP_ERR_FSM_STATE;
    }
}

/* ------------------------------------------------------------------ */
/* Session / Call FSM (fsm.c!FsmInCall*, FsmOutCall*, FsmOpenCall)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT void l2tp_call_reset(uint32_t session_id, uint32_t is_incoming) {
    byte_zero((uint8_t *)&g_call, (uint32_t)sizeof(g_call));
    g_call.state = CS_Idle;
    g_call.assigned_session_id = (uint16_t)(session_id & 0xFFFFu);
    g_call.is_incoming = (uint8_t)((is_incoming != 0u) ? 1u : 0u);
}

WASM_EXPORT uint32_t l2tp_call_get_state(void)       { return g_call.state; }
WASM_EXPORT uint32_t l2tp_call_get_is_incoming(void) { return g_call.is_incoming; }

WASM_EXPORT int32_t l2tp_call_open(void) {
    if (g_call.state != CS_Idle && g_call.state != CS_WaitTunnel) {
        return L2TP_ERR_FSM_STATE;
    }
    g_call.state = CS_WaitReply;
    return (g_call.is_incoming != 0u) ? (int32_t)CMT_ICRQ : (int32_t)CMT_OCRQ;
}

WASM_EXPORT int32_t l2tp_call_close(void) {
    if (g_call.state == CS_Idle || g_call.state == CS_WaitTunnel) {
        g_call.state = CS_Idle;
        return 0;
    }
    g_call.state = CS_Idle;
    return (int32_t)CMT_CDN;
}

WASM_EXPORT int32_t l2tp_call_rx(uint32_t msg_type) {
    if (g_call.is_incoming != 0u) {
        switch (g_call.state) {
            case CS_Idle:
                if (msg_type == CMT_ICRQ) {
                    g_call.state = CS_WaitConnect;
                    return (int32_t)CMT_ICRP;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_WaitReply:
                if (msg_type == CMT_ICRP) {
                    g_call.state = CS_Established;
                    return (int32_t)CMT_ICCN;
                }
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_WaitConnect:
                if (msg_type == CMT_ICCN) {
                    g_call.state = CS_Established;
                    return 0;
                }
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_Established:
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            default:
                return L2TP_ERR_FSM_STATE;
        }
    } else {
        switch (g_call.state) {
            case CS_Idle:
                if (msg_type == CMT_OCRQ) {
                    g_call.state = CS_WaitConnect;
                    return (int32_t)CMT_OCRP;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_WaitReply:
                if (msg_type == CMT_OCRP) {
                    g_call.state = CS_WaitConnect;
                    return 0;
                }
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_WaitConnect:
                if (msg_type == CMT_OCCN) {
                    g_call.state = CS_Established;
                    return 0;
                }
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            case CS_Established:
                if (msg_type == CMT_CDN) {
                    g_call.state = CS_Idle;
                    return 0;
                }
                return L2TP_ERR_FSM_STATE;

            default:
                return L2TP_ERR_FSM_STATE;
        }
    }
}

/* ------------------------------------------------------------------ */
/* ZLB (Zero-Length Body) ACK helper (send.c!SendZlb)                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t l2tp_build_zlb_ack(
    uint32_t buf_ptr,
    uint32_t buf_cap,
    uint32_t tunnel_id,
    uint32_t session_id,
    uint32_t ns,
    uint32_t nr)
{
    uint32_t flags = HBM_T | HBM_L | HBM_F | VER_L2tp;
    return l2tp_header_encode(
        buf_ptr,
        buf_cap,
        flags,
        12u,
        tunnel_id,
        session_id,
        ns,
        nr,
        0u);
}
