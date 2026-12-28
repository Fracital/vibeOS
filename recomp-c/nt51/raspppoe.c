/*
 * nt51-raspppoe.c - Windows XP SP1 PPPoE Miniport Driver (raspppoe.sys)
 * Freestanding C->WASM port of RFC 2516 Discovery/Session header codec,
 * TLV tag walker/builder, Ethernet EtherType/MTU helpers, and client FSM.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ndis/raspppoe/):
 *   packet.h   - PPPOE_HEADER, PACKET_CODES, PACKET_TAGS, header offsets,
 *                PACKET_ETHERTYPE_DISCOVERY (0x8863), PACKET_ETHERTYPE_PAYLOAD (0x8864),
 *                PACKET_VERSION (1), PACKET_TYPE (1), PACKET_NULL_SESSION (0x0000),
 *                PACKET_PADI_MAX_LENGTH (1478), PACKET_GEN_MAX_LENGTH (1494),
 *                PACKET_PPP_PAYLOAD_MAX_LENGTH (1480), PPPOE_AC_COOKIE_TAG_LENGTH (6)
 *   packet.c   - PacketFastIsPPPoE, PacketIsPPPoE, PacketInsertTag, RetrieveTag,
 *                RetrieveErrorTags, PacketInitializePADIToSend/PADRToSend/PADTToSend
 *   miniport.h - CALLSTATES (CL_stateIdle..CL_stateDisconnected), CALL, ADAPTER
 *   fsm.h      - FsmMakeCall, FsmRun, FsmSendPADITimeout, FsmSendPADRTimeout
 *   fsm.c      - Client discovery state transitions, error tag handling, retry timer
 *
 * Note on NT 5.1 header differences vs RFC 2516:
 *   - packet.h defines tagGenericError as 0x0204 (typo); RFC 2516 defines 0x0203.
 *     This port emits 0x0203 and recognizes both 0x0203 and 0x0204 as error tags.
 *   - packet.h defines PACKET_PPP_PAYLOAD_MAX_LENGTH as 1480; RFC 2516 max PPP
 *     payload over standard 1500-byte Ethernet is 1492 (1500 - 6 - 2).
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 / RFC 2516 PPPoE constants (packet.h)                       */
/* ------------------------------------------------------------------ */

#define ETHERNET_HEADER_LENGTH         14u
#define PPPOE_HEADER_LENGTH            6u
#define PPPOE_PACKET_HEADER_LENGTH     20u   /* 14 Ethernet + 6 PPPoE */
#define PPPOE_TAG_HEADER_LENGTH        4u
#define PPPOE_PACKET_BUFFER_SIZE       1514u
#define PPPOE_ETHER_MTU                1500u
#define PPPOE_OVERHEAD_BYTES           8u    /* 6 PPPoE + 2 PPP protocol ID */
#define PPPOE_VLAN_TAG_BYTES           4u

#define PPPOE_MAX_PPP_PAYLOAD          1492u /* RFC 2516 max PPP payload */
#define PPPOE_NT51_PPP_PAYLOAD_MAX     1480u /* packet.h PACKET_PPP_PAYLOAD_MAX_LENGTH */
#define PPPOE_PADI_MAX_LENGTH          1478u /* packet.h PACKET_PADI_MAX_LENGTH */
#define PPPOE_GEN_MAX_LENGTH           1494u /* packet.h PACKET_GEN_MAX_LENGTH */
#define PPPOE_AC_COOKIE_TAG_LENGTH     6u    /* packet.h PPPOE_AC_COOKIE_TAG_LENGTH */

#define PPPOE_ETHERTYPE_DISCOVERY      0x8863u /* packet.h PACKET_ETHERTYPE_DISCOVERY */
#define PPPOE_ETHERTYPE_SESSION        0x8864u /* packet.h PACKET_ETHERTYPE_PAYLOAD */
#define PPPOE_ETHER_TYPE_OFFSET        12u

#define PPPOE_VERSION                  0x1u  /* packet.h PACKET_VERSION */
#define PPPOE_TYPE                     0x1u  /* packet.h PACKET_TYPE */
#define PPPOE_VERSION_MASK             0xF0u
#define PPPOE_TYPE_MASK                0x0Fu
#define PPPOE_NULL_SESSION             0x0000u

/* PACKET_CODES (packet.h) */
#define PPPOE_CODE_SESSION             0x00u /* PACKET_CODE_PAYLOAD */
#define PPPOE_CODE_PADO                0x07u /* PACKET_CODE_PADO */
#define PPPOE_CODE_PADI                0x09u /* PACKET_CODE_PADI */
#define PPPOE_CODE_PADR                0x19u /* PACKET_CODE_PADR */
#define PPPOE_CODE_PADS                0x65u /* PACKET_CODE_PADS */
#define PPPOE_CODE_PADT                0xA7u /* PACKET_CODE_PADT */

/* PACKET_TAGS (packet.h + RFC 2516) */
#define PPPOE_TAG_END_OF_LIST          0x0000u
#define PPPOE_TAG_SERVICE_NAME         0x0101u
#define PPPOE_TAG_AC_NAME              0x0102u
#define PPPOE_TAG_HOST_UNIQ            0x0103u
#define PPPOE_TAG_AC_COOKIE            0x0104u
#define PPPOE_TAG_VENDOR_SPECIFIC      0x0105u
#define PPPOE_TAG_RELAY_SESSION_ID     0x0110u
#define PPPOE_TAG_SERVICE_NAME_ERROR   0x0201u
#define PPPOE_TAG_AC_SYSTEM_ERROR      0x0202u
#define PPPOE_TAG_GENERIC_ERROR        0x0203u /* RFC 2516 */
#define PPPOE_TAG_GENERIC_ERROR_NT51   0x0204u /* XP SP1 packet.h tagGenericError */

/* Status / error codes */
#define PPPOE_OK                       0u
#define PPPOE_ERR_NULL                 1u
#define PPPOE_ERR_SHORT                2u
#define PPPOE_ERR_VERSION              3u
#define PPPOE_ERR_TYPE                 4u
#define PPPOE_ERR_CODE                 5u
#define PPPOE_ERR_LENGTH               6u
#define PPPOE_ERR_SESSION_ID           7u
#define PPPOE_ERR_ETHERTYPE            8u
#define PPPOE_ERR_OVERFLOW             9u
#define PPPOE_ERR_TAG_TRUNC            10u
#define PPPOE_ERR_NOT_FOUND            11u
#define PPPOE_ERR_BAD_STATE            12u
#define PPPOE_ERR_TIMEOUT              13u
#define PPPOE_ERR_INVALID_VALUE        0xFFFFFFFFu

/* Client Discovery FSM states (maps to miniport.h CALLSTATES) */
#define PPPOE_FSM_CLOSED               0u /* CL_stateIdle */
#define PPPOE_FSM_PADI_SENT            1u /* CL_stateWaitPado */
#define PPPOE_FSM_PADR_SENT            2u /* CL_stateWaitPads */
#define PPPOE_FSM_SESSION_ESTABLISHED  3u /* CL_stateSessionUp */
#define PPPOE_FSM_TERMINATED           4u /* CL_stateDisconnected */

/* Client Discovery FSM events */
#define PPPOE_EVT_OPEN                 1u /* FsmMakeCall */
#define PPPOE_EVT_RECV_PADO            2u
#define PPPOE_EVT_RECV_PADS            3u
#define PPPOE_EVT_RECV_PADT            4u
#define PPPOE_EVT_RECV_ERROR           5u
#define PPPOE_EVT_TIMEOUT              6u /* FsmSendPADITimeout / FsmSendPADRTimeout */
#define PPPOE_EVT_CLOSE                7u
#define PPPOE_EVT_RESET                8u

/* Client Discovery FSM actions */
#define PPPOE_ACT_NONE                 0u
#define PPPOE_ACT_SEND_PADI            1u
#define PPPOE_ACT_SEND_PADR            2u
#define PPPOE_ACT_SEND_PADT            3u
#define PPPOE_ACT_SESSION_UP           4u
#define PPPOE_ACT_DROP                 5u
#define PPPOE_ACT_IGNORE               6u

#define PPPOE_DEFAULT_TIMEOUT_MS       2000u
#define PPPOE_MAX_TIMEOUT_MS           32000u
#define PPPOE_DEFAULT_MAX_RETRIES      5u
#define PPPOE_MAX_BACKOFF_SHIFT        4u
#define PPPOE_MAX_AC_COOKIE_SAVE       64u

/* Static scratch buffers to stay well under the 64 KiB wasm32 stack limit. */
#define PPPOE_BUF_SIZE                 2048u
#define PPPOE_AUX_SIZE                 512u
#define PPPOE_RESULT_SIZE              128u

static uint8_t g_pppoe_buf[PPPOE_BUF_SIZE];
static uint8_t g_pppoe_aux[PPPOE_AUX_SIZE];
static uint8_t g_pppoe_result[PPPOE_RESULT_SIZE];

/* ------------------------------------------------------------------ */
/* Zero-libc byte helpers                                             */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (dst == src || len == 0u) {
        return;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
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

static void write_u32_le(uint8_t *p, uint32_t idx, uint32_t v) {
    uint32_t off = idx * 4u;
    p[off + 0u] = (uint8_t)(v & 0xFFu);
    p[off + 1u] = (uint8_t)((v >> 8) & 0xFFu);
    p[off + 2u] = (uint8_t)((v >> 16) & 0xFFu);
    p[off + 3u] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer accessors for host callers                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppoe_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_pppoe_buf;
}

WASM_EXPORT uint32_t pppoe_get_buf_size(void) {
    return PPPOE_BUF_SIZE;
}

WASM_EXPORT uint32_t pppoe_get_aux_ptr(void) {
    return (uint32_t)(uintptr_t)g_pppoe_aux;
}

WASM_EXPORT uint32_t pppoe_get_aux_size(void) {
    return PPPOE_AUX_SIZE;
}

WASM_EXPORT uint32_t pppoe_get_result_ptr(void) {
    return (uint32_t)(uintptr_t)g_pppoe_result;
}

WASM_EXPORT uint32_t pppoe_get_result_size(void) {
    return PPPOE_RESULT_SIZE;
}

/* ------------------------------------------------------------------ */
/* EtherType validator and MTU clamping (packet.c / miniport.h)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppoe_ethertype_validate(uint32_t ethertype) {
    uint32_t et = ethertype & 0xFFFFu;
    if (et == PPPOE_ETHERTYPE_DISCOVERY) {
        return 1u;
    }
    if (et == PPPOE_ETHERTYPE_SESSION) {
        return 2u;
    }
    return 0u;
}

/* Mirrors PacketFastIsPPPoE() in packet.c. */
WASM_EXPORT uint32_t pppoe_fast_is_pppoe(uint32_t hdr_ptr, uint32_t hdr_len) {
    const uint8_t *hdr = (const uint8_t *)(uintptr_t)hdr_ptr;
    uint16_t ethertype;
    if (hdr == 0 || hdr_len < ETHERNET_HEADER_LENGTH) {
        return 0u;
    }
    ethertype = read_be16(hdr + PPPOE_ETHER_TYPE_OFFSET);
    return pppoe_ethertype_validate((uint32_t)ethertype);
}

WASM_EXPORT uint32_t pppoe_max_ppp_payload(void) {
    return PPPOE_MAX_PPP_PAYLOAD;
}

WASM_EXPORT uint32_t pppoe_nt51_max_payload(void) {
    return PPPOE_NT51_PPP_PAYLOAD_MAX;
}

/*
 * Clamps the usable PPP payload MTU for a given underlying Ethernet payload MTU.
 * Subtracts 8 bytes (6-byte PPPoE header + 2-byte PPP protocol ID), and an
 * extra 4 bytes when has_vlan is non-zero (802.1Q tag inside standard frame).
 * Always clamped to RFC 2516 max PPP payload of 1492 bytes.
 */
WASM_EXPORT uint32_t pppoe_clamp_mtu(uint32_t link_mtu, uint32_t has_vlan) {
    uint32_t overhead = PPPOE_OVERHEAD_BYTES;
    uint32_t usable;
    if (has_vlan != 0u) {
        overhead += PPPOE_VLAN_TAG_BYTES;
    }
    if (link_mtu <= overhead) {
        return 0u;
    }
    usable = link_mtu - overhead;
    if (usable > PPPOE_MAX_PPP_PAYLOAD) {
        usable = PPPOE_MAX_PPP_PAYLOAD;
    }
    return usable;
}

/* ------------------------------------------------------------------ */
/* Code helpers and 6-byte PPPoE header codec (packet.h / packet.c)   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppoe_code_is_discovery(uint32_t code) {
    switch (code & 0xFFu) {
        case PPPOE_CODE_PADI:
        case PPPOE_CODE_PADO:
        case PPPOE_CODE_PADR:
        case PPPOE_CODE_PADS:
        case PPPOE_CODE_PADT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t pppoe_code_is_valid(uint32_t code) {
    if ((code & 0xFFu) == PPPOE_CODE_SESSION) {
        return 1u;
    }
    return pppoe_code_is_discovery(code);
}

/*
 * Encodes the 6-byte PPPoE header:
 *   byte 0: (ver << 4) | type
 *   byte 1: code
 *   bytes 2..3: Session ID (big-endian)
 *   bytes 4..5: Payload length (big-endian)
 * Returns 6 on success, 0 on error.
 */
WASM_EXPORT uint32_t pppoe_hdr_encode(
    uint32_t buf_ptr,
    uint32_t cap,
    uint32_t ver,
    uint32_t type,
    uint32_t code,
    uint32_t session_id,
    uint32_t payload_len
) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    if (buf == 0 || cap < PPPOE_HEADER_LENGTH) {
        return 0u;
    }
    if (ver > 0x0Fu || type > 0x0Fu || payload_len > 0xFFFFu) {
        return 0u;
    }
    buf[0] = (uint8_t)(((ver << 4) & PPPOE_VERSION_MASK) | (type & PPPOE_TYPE_MASK));
    buf[1] = (uint8_t)(code & 0xFFu);
    write_be16(buf + 2u, (uint16_t)(session_id & 0xFFFFu));
    write_be16(buf + 4u, (uint16_t)(payload_len & 0xFFFFu));
    return PPPOE_HEADER_LENGTH;
}

/*
 * Decodes the 6-byte PPPoE header into out_ptr (5 uint32_t little-endian words):
 *   [0] version
 *   [1] type
 *   [2] code
 *   [3] session_id
 *   [4] payload_len
 */
WASM_EXPORT uint32_t pppoe_hdr_decode(uint32_t buf_ptr, uint32_t len, uint32_t out_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t ver;
    uint32_t type;
    uint32_t code;
    uint32_t session_id;
    uint32_t payload_len;

    if (buf == 0) {
        return PPPOE_ERR_NULL;
    }
    if (len < PPPOE_HEADER_LENGTH) {
        return PPPOE_ERR_SHORT;
    }

    ver = (uint32_t)((buf[0] & PPPOE_VERSION_MASK) >> 4);
    type = (uint32_t)(buf[0] & PPPOE_TYPE_MASK);
    code = (uint32_t)buf[1];
    session_id = (uint32_t)read_be16(buf + 2u);
    payload_len = (uint32_t)read_be16(buf + 4u);

    if (out != 0) {
        write_u32_le(out, 0u, ver);
        write_u32_le(out, 1u, type);
        write_u32_le(out, 2u, code);
        write_u32_le(out, 3u, session_id);
        write_u32_le(out, 4u, payload_len);
    }

    return PPPOE_OK;
}

/*
 * Validates a 6-byte PPPoE header and optional surrounding EtherType.
 * Pass ethertype=0 to skip EtherType-to-Code cross-checking.
 */
WASM_EXPORT uint32_t pppoe_hdr_validate(uint32_t buf_ptr, uint32_t len, uint32_t ethertype) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t ver;
    uint32_t type;
    uint32_t code;
    uint32_t session_id;
    uint32_t payload_len;
    uint32_t et = ethertype & 0xFFFFu;

    if (buf == 0) {
        return PPPOE_ERR_NULL;
    }
    if (len < PPPOE_HEADER_LENGTH) {
        return PPPOE_ERR_SHORT;
    }

    ver = (uint32_t)((buf[0] & PPPOE_VERSION_MASK) >> 4);
    type = (uint32_t)(buf[0] & PPPOE_TYPE_MASK);
    code = (uint32_t)buf[1];
    session_id = (uint32_t)read_be16(buf + 2u);
    payload_len = (uint32_t)read_be16(buf + 4u);

    if (ver != PPPOE_VERSION) {
        return PPPOE_ERR_VERSION;
    }
    if (type != PPPOE_TYPE) {
        return PPPOE_ERR_TYPE;
    }
    if (!pppoe_code_is_valid(code)) {
        return PPPOE_ERR_CODE;
    }

    if (et != 0u) {
        if (et == PPPOE_ETHERTYPE_DISCOVERY) {
            if (!pppoe_code_is_discovery(code)) {
                return PPPOE_ERR_CODE;
            }
        } else if (et == PPPOE_ETHERTYPE_SESSION) {
            if (code != PPPOE_CODE_SESSION) {
                return PPPOE_ERR_CODE;
            }
        } else {
            return PPPOE_ERR_ETHERTYPE;
        }
    }

    /* RFC 2516 session ID rules */
    if (code == PPPOE_CODE_PADI || code == PPPOE_CODE_PADO || code == PPPOE_CODE_PADR) {
        if (session_id != PPPOE_NULL_SESSION) {
            return PPPOE_ERR_SESSION_ID;
        }
    } else if (code == PPPOE_CODE_PADT || code == PPPOE_CODE_SESSION) {
        if (session_id == PPPOE_NULL_SESSION) {
            return PPPOE_ERR_SESSION_ID;
        }
    }

    /* Match PacketIsPPPoE() upper bound (PACKET_GEN_MAX_LENGTH = 1494) */
    if (payload_len > PPPOE_GEN_MAX_LENGTH) {
        return PPPOE_ERR_LENGTH;
    }
    if (PPPOE_HEADER_LENGTH + payload_len > len) {
        return PPPOE_ERR_LENGTH;
    }

    return PPPOE_OK;
}

/* Encodes full 20-byte Ethernet + PPPoE header. Returns 20 on success, 0 on error. */
WASM_EXPORT uint32_t pppoe_eth_frame_encode(
    uint32_t buf_ptr,
    uint32_t cap,
    uint32_t dst_mac_ptr,
    uint32_t src_mac_ptr,
    uint32_t ethertype,
    uint32_t code,
    uint32_t session_id,
    uint32_t payload_len
) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    const uint8_t *dst = (const uint8_t *)(uintptr_t)dst_mac_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_mac_ptr;
    uint32_t i;

    if (buf == 0 || cap < PPPOE_PACKET_HEADER_LENGTH) {
        return 0u;
    }
    if (pppoe_ethertype_validate(ethertype) == 0u) {
        return 0u;
    }
    if (dst != 0) {
        copy_bytes(buf, dst, 6u);
    } else {
        /* Default to Ethernet broadcast FF:FF:FF:FF:FF:FF for Discovery */
        for (i = 0u; i < 6u; i++) {
            buf[i] = 0xFFu;
        }
    }
    if (src != 0) {
        copy_bytes(buf + 6u, src, 6u);
    } else {
        zero_bytes(buf + 6u, 6u);
    }
    write_be16(buf + PPPOE_ETHER_TYPE_OFFSET, (uint16_t)(ethertype & 0xFFFFu));
    if (pppoe_hdr_encode(
            (uint32_t)(uintptr_t)(buf + ETHERNET_HEADER_LENGTH),
            cap - ETHERNET_HEADER_LENGTH,
            PPPOE_VERSION,
            PPPOE_TYPE,
            code,
            session_id,
            payload_len
        ) == 0u) {
        return 0u;
    }
    return PPPOE_PACKET_HEADER_LENGTH;
}

/* ------------------------------------------------------------------ */
/* TLV Tag Walker & Builder (packet.c: PacketInsertTag / RetrieveTag) */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pppoe_tlv_is_known(uint32_t tag_type) {
    switch (tag_type & 0xFFFFu) {
        case PPPOE_TAG_END_OF_LIST:
        case PPPOE_TAG_SERVICE_NAME:
        case PPPOE_TAG_AC_NAME:
        case PPPOE_TAG_HOST_UNIQ:
        case PPPOE_TAG_AC_COOKIE:
        case PPPOE_TAG_VENDOR_SPECIFIC:
        case PPPOE_TAG_RELAY_SESSION_ID:
        case PPPOE_TAG_SERVICE_NAME_ERROR:
        case PPPOE_TAG_AC_SYSTEM_ERROR:
        case PPPOE_TAG_GENERIC_ERROR:
        case PPPOE_TAG_GENERIC_ERROR_NT51:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t pppoe_tlv_is_error(uint32_t tag_type) {
    switch (tag_type & 0xFFFFu) {
        case PPPOE_TAG_SERVICE_NAME_ERROR:
        case PPPOE_TAG_AC_SYSTEM_ERROR:
        case PPPOE_TAG_GENERIC_ERROR:
        case PPPOE_TAG_GENERIC_ERROR_NT51:
            return 1u;
        default:
            return 0u;
    }
}

/*
 * Appends a TLV tag at buf[cur_len].
 * Returns new payload length (cur_len + 4 + val_len), or PPPOE_ERR_INVALID_VALUE on overflow.
 */
WASM_EXPORT uint32_t pppoe_tlv_append(
    uint32_t buf_ptr,
    uint32_t cur_len,
    uint32_t max_len,
    uint32_t tag_type,
    uint32_t val_ptr,
    uint32_t val_len
) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    const uint8_t *val = (const uint8_t *)(uintptr_t)val_ptr;
    uint32_t needed;

    if (buf == 0 || val_len > 0xFFFFu) {
        return PPPOE_ERR_INVALID_VALUE;
    }
    if (val_len > 0u && val == 0) {
        return PPPOE_ERR_INVALID_VALUE;
    }
    if (cur_len > max_len || max_len - cur_len < PPPOE_TAG_HEADER_LENGTH) {
        return PPPOE_ERR_INVALID_VALUE;
    }
    needed = PPPOE_TAG_HEADER_LENGTH + val_len;
    if (max_len - cur_len < needed) {
        return PPPOE_ERR_INVALID_VALUE;
    }

    write_be16(buf + cur_len, (uint16_t)(tag_type & 0xFFFFu));
    write_be16(buf + cur_len + 2u, (uint16_t)(val_len & 0xFFFFu));
    if (val_len > 0u) {
        copy_bytes(buf + cur_len + PPPOE_TAG_HEADER_LENGTH, val, val_len);
    }
    return cur_len + needed;
}

/*
 * Walks the TLV tag at payload[cursor].
 * out_ptr receives 4 uint32_t little-endian words:
 *   [0] tag_type
 *   [1] tag_len
 *   [2] value_offset (offset from payload_ptr)
 *   [3] next_cursor
 * Returns:
 *   PPPOE_OK (0)            - valid tag yielded
 *   PPPOE_ERR_NOT_FOUND (11)- reached END_OF_LIST or exact end of payload
 *   PPPOE_ERR_TAG_TRUNC (10)- truncated tag header or value
 *   PPPOE_ERR_NULL (1)      - payload_ptr is null (when payload_len > 0)
 */
WASM_EXPORT uint32_t pppoe_tlv_walk_next(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t cursor,
    uint32_t out_ptr
) {
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t tag_type;
    uint32_t tag_len;
    uint32_t val_off;
    uint32_t next;

    if (payload == 0 && payload_len > 0u) {
        return PPPOE_ERR_NULL;
    }
    if (cursor == payload_len) {
        return PPPOE_ERR_NOT_FOUND;
    }
    if (cursor > payload_len || payload_len - cursor < PPPOE_TAG_HEADER_LENGTH) {
        return PPPOE_ERR_TAG_TRUNC;
    }

    tag_type = (uint32_t)read_be16(payload + cursor);
    tag_len = (uint32_t)read_be16(payload + cursor + 2u);
    val_off = cursor + PPPOE_TAG_HEADER_LENGTH;

    if (tag_len > payload_len - val_off) {
        return PPPOE_ERR_TAG_TRUNC;
    }
    next = val_off + tag_len;

    if (out != 0) {
        write_u32_le(out, 0u, tag_type);
        write_u32_le(out, 1u, tag_len);
        write_u32_le(out, 2u, val_off);
        write_u32_le(out, 3u, next);
    }

    if (tag_type == PPPOE_TAG_END_OF_LIST) {
        return PPPOE_ERR_NOT_FOUND;
    }
    return PPPOE_OK;
}

WASM_EXPORT uint32_t pppoe_tlv_walk_first(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t out_ptr
) {
    return pppoe_tlv_walk_next(payload_ptr, payload_len, 0u, out_ptr);
}

/*
 * Finds the first tag matching target_tag starting at start_offset.
 * Mirrors RetrieveTag() in packet.c.
 * out_ptr receives 3 uint32_t little-endian words:
 *   [0] tag_len
 *   [1] value_offset
 *   [2] next_cursor
 */
WASM_EXPORT uint32_t pppoe_tlv_find(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t target_tag,
    uint32_t start_offset,
    uint32_t out_ptr
) {
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t cursor = start_offset;
    uint32_t target = target_tag & 0xFFFFu;

    if (payload == 0 && payload_len > 0u) {
        return PPPOE_ERR_NULL;
    }

    while (cursor < payload_len) {
        uint32_t tag_type;
        uint32_t tag_len;
        uint32_t val_off;
        uint32_t next;

        if (payload_len - cursor < PPPOE_TAG_HEADER_LENGTH) {
            return PPPOE_ERR_TAG_TRUNC;
        }
        tag_type = (uint32_t)read_be16(payload + cursor);
        tag_len = (uint32_t)read_be16(payload + cursor + 2u);
        val_off = cursor + PPPOE_TAG_HEADER_LENGTH;
        if (tag_len > payload_len - val_off) {
            return PPPOE_ERR_TAG_TRUNC;
        }
        next = val_off + tag_len;

        if (tag_type == PPPOE_TAG_END_OF_LIST) {
            return PPPOE_ERR_NOT_FOUND;
        }
        if (tag_type == target) {
            if (out != 0) {
                write_u32_le(out, 0u, tag_len);
                write_u32_le(out, 1u, val_off);
                write_u32_le(out, 2u, next);
            }
            return PPPOE_OK;
        }
        cursor = next;
    }

    return PPPOE_ERR_NOT_FOUND;
}

/*
 * Scans payload for any PPPoE error tag. Mirrors RetrieveErrorTags() in packet.c.
 * Returns the matched error tag type (0x0201/0x0202/0x0203/0x0204), or 0 if none.
 * If out_ptr is non-zero, writes [tag_type, tag_len, value_offset].
 */
WASM_EXPORT uint32_t pppoe_tlv_has_error(
    uint32_t payload_ptr,
    uint32_t payload_len,
    uint32_t out_ptr
) {
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t cursor = 0u;

    if (payload == 0 || payload_len == 0u) {
        return 0u;
    }

    while (cursor < payload_len) {
        uint32_t tag_type;
        uint32_t tag_len;
        uint32_t val_off;

        if (payload_len - cursor < PPPOE_TAG_HEADER_LENGTH) {
            return 0u;
        }
        tag_type = (uint32_t)read_be16(payload + cursor);
        tag_len = (uint32_t)read_be16(payload + cursor + 2u);
        val_off = cursor + PPPOE_TAG_HEADER_LENGTH;
        if (tag_len > payload_len - val_off) {
            return 0u;
        }
        if (tag_type == PPPOE_TAG_END_OF_LIST) {
            return 0u;
        }
        if (pppoe_tlv_is_error(tag_type)) {
            if (out != 0) {
                write_u32_le(out, 0u, tag_type);
                write_u32_le(out, 1u, tag_len);
                write_u32_le(out, 2u, val_off);
            }
            return tag_type;
        }
        cursor = val_off + tag_len;
    }
    return 0u;
}

WASM_EXPORT uint32_t pppoe_tlv_count(uint32_t payload_ptr, uint32_t payload_len) {
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    uint32_t cursor = 0u;
    uint32_t count = 0u;

    if (payload == 0 && payload_len > 0u) {
        return PPPOE_ERR_INVALID_VALUE;
    }

    while (cursor < payload_len) {
        uint32_t tag_type;
        uint32_t tag_len;
        uint32_t val_off;

        if (payload_len - cursor < PPPOE_TAG_HEADER_LENGTH) {
            return PPPOE_ERR_INVALID_VALUE;
        }
        tag_type = (uint32_t)read_be16(payload + cursor);
        tag_len = (uint32_t)read_be16(payload + cursor + 2u);
        val_off = cursor + PPPOE_TAG_HEADER_LENGTH;
        if (tag_len > payload_len - val_off) {
            return PPPOE_ERR_INVALID_VALUE;
        }
        if (tag_type == PPPOE_TAG_END_OF_LIST) {
            return count;
        }
        count++;
        cursor = val_off + tag_len;
    }
    return count;
}

WASM_EXPORT uint32_t pppoe_tlv_validate(uint32_t payload_ptr, uint32_t payload_len) {
    if (pppoe_tlv_count(payload_ptr, payload_len) == PPPOE_ERR_INVALID_VALUE) {
        return PPPOE_ERR_TAG_TRUNC;
    }
    return PPPOE_OK;
}

/* ------------------------------------------------------------------ */
/* High-level Discovery packet builders (packet.c)                    */
/* ------------------------------------------------------------------ */

/* Builds 6-byte PPPoE PADI header + SERVICE_NAME + HOST_UNIQ. Returns total bytes or 0. */
WASM_EXPORT uint32_t pppoe_build_padi(
    uint32_t buf_ptr,
    uint32_t cap,
    uint32_t service_ptr,
    uint32_t service_len,
    uint32_t host_uniq
) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    uint32_t max_payload;
    uint32_t plen = 0u;
    uint8_t uniq_be[4];

    if (buf == 0 || cap < PPPOE_HEADER_LENGTH + PPPOE_TAG_HEADER_LENGTH) {
        return 0u;
    }
    max_payload = cap - PPPOE_HEADER_LENGTH;
    if (max_payload > PPPOE_PADI_MAX_LENGTH) {
        max_payload = PPPOE_PADI_MAX_LENGTH;
    }

    plen = pppoe_tlv_append(
        (uint32_t)(uintptr_t)(buf + PPPOE_HEADER_LENGTH),
        plen,
        max_payload,
        PPPOE_TAG_SERVICE_NAME,
        service_ptr,
        service_len
    );
    if (plen == PPPOE_ERR_INVALID_VALUE) {
        return 0u;
    }

    write_be32(uniq_be, host_uniq);
    plen = pppoe_tlv_append(
        (uint32_t)(uintptr_t)(buf + PPPOE_HEADER_LENGTH),
        plen,
        max_payload,
        PPPOE_TAG_HOST_UNIQ,
        (uint32_t)(uintptr_t)uniq_be,
        4u
    );
    if (plen == PPPOE_ERR_INVALID_VALUE) {
        return 0u;
    }

    if (pppoe_hdr_encode(buf_ptr, cap, PPPOE_VERSION, PPPOE_TYPE, PPPOE_CODE_PADI, 0u, plen) == 0u) {
        return 0u;
    }
    return PPPOE_HEADER_LENGTH + plen;
}

/* Builds 6-byte PPPoE PADR header + SERVICE_NAME + HOST_UNIQ + optional AC_COOKIE. */
WASM_EXPORT uint32_t pppoe_build_padr(
    uint32_t buf_ptr,
    uint32_t cap,
    uint32_t service_ptr,
    uint32_t service_len,
    uint32_t host_uniq,
    uint32_t cookie_ptr,
    uint32_t cookie_len
) {
    uint8_t *buf = (uint8_t *)(uintptr_t)buf_ptr;
    uint32_t max_payload;
    uint32_t plen = 0u;
    uint8_t uniq_be[4];

    if (buf == 0 || cap < PPPOE_HEADER_LENGTH + PPPOE_TAG_HEADER_LENGTH) {
        return 0u;
    }
    max_payload = cap - PPPOE_HEADER_LENGTH;
    if (max_payload > PPPOE_GEN_MAX_LENGTH) {
        max_payload = PPPOE_GEN_MAX_LENGTH;
    }

    plen = pppoe_tlv_append(
        (uint32_t)(uintptr_t)(buf + PPPOE_HEADER_LENGTH),
        plen,
        max_payload,
        PPPOE_TAG_SERVICE_NAME,
        service_ptr,
        service_len
    );
    if (plen == PPPOE_ERR_INVALID_VALUE) {
        return 0u;
    }

    write_be32(uniq_be, host_uniq);
    plen = pppoe_tlv_append(
        (uint32_t)(uintptr_t)(buf + PPPOE_HEADER_LENGTH),
        plen,
        max_payload,
        PPPOE_TAG_HOST_UNIQ,
        (uint32_t)(uintptr_t)uniq_be,
        4u
    );
    if (plen == PPPOE_ERR_INVALID_VALUE) {
        return 0u;
    }

    if (cookie_len > 0u) {
        plen = pppoe_tlv_append(
            (uint32_t)(uintptr_t)(buf + PPPOE_HEADER_LENGTH),
            plen,
            max_payload,
            PPPOE_TAG_AC_COOKIE,
            cookie_ptr,
            cookie_len
        );
        if (plen == PPPOE_ERR_INVALID_VALUE) {
            return 0u;
        }
    }

    if (pppoe_hdr_encode(buf_ptr, cap, PPPOE_VERSION, PPPOE_TYPE, PPPOE_CODE_PADR, 0u, plen) == 0u) {
        return 0u;
    }
    return PPPOE_HEADER_LENGTH + plen;
}

/* Builds 6-byte PPPoE PADT header (zero payload). Returns 6 or 0. */
WASM_EXPORT uint32_t pppoe_build_padt(uint32_t buf_ptr, uint32_t cap, uint32_t session_id) {
    if ((session_id & 0xFFFFu) == PPPOE_NULL_SESSION) {
        return 0u;
    }
    return pppoe_hdr_encode(
        buf_ptr,
        cap,
        PPPOE_VERSION,
        PPPOE_TYPE,
        PPPOE_CODE_PADT,
        session_id,
        0u
    );
}

/* ------------------------------------------------------------------ */
/* Client Discovery FSM (fsm.c / miniport.h CALL)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t state;
    uint32_t session_id;
    uint32_t retry_count;
    uint32_t max_retries;
    uint32_t base_timeout_ms;
    uint32_t current_timeout_ms;
    uint32_t elapsed_ms;
    uint32_t host_uniq;
    uint32_t last_action;
    uint32_t last_error;
    uint32_t ac_cookie_len;
    uint8_t ac_cookie[PPPOE_MAX_AC_COOKIE_SAVE];
    uint8_t peer_mac[6];
} PPPOE_CLIENT_FSM;

static PPPOE_CLIENT_FSM g_fsm;

WASM_EXPORT uint32_t pppoe_fsm_backoff_ms(uint32_t base_ms, uint32_t retry) {
    uint32_t shift = retry;
    uint32_t t;
    if (base_ms == 0u) {
        base_ms = PPPOE_DEFAULT_TIMEOUT_MS;
    }
    if (shift > PPPOE_MAX_BACKOFF_SHIFT) {
        shift = PPPOE_MAX_BACKOFF_SHIFT;
    }
    if (base_ms > (PPPOE_MAX_TIMEOUT_MS >> shift)) {
        return PPPOE_MAX_TIMEOUT_MS;
    }
    t = base_ms << shift;
    if (t > PPPOE_MAX_TIMEOUT_MS) {
        t = PPPOE_MAX_TIMEOUT_MS;
    }
    return t;
}

WASM_EXPORT void pppoe_fsm_init(uint32_t base_timeout_ms, uint32_t max_retries, uint32_t host_uniq) {
    zero_bytes((uint8_t *)&g_fsm, (uint32_t)sizeof(g_fsm));
    g_fsm.state = PPPOE_FSM_CLOSED;
    g_fsm.base_timeout_ms = (base_timeout_ms == 0u) ? PPPOE_DEFAULT_TIMEOUT_MS : base_timeout_ms;
    g_fsm.max_retries = (max_retries == 0u) ? PPPOE_DEFAULT_MAX_RETRIES : max_retries;
    g_fsm.current_timeout_ms = g_fsm.base_timeout_ms;
    g_fsm.host_uniq = host_uniq;
    g_fsm.last_action = PPPOE_ACT_NONE;
    g_fsm.last_error = PPPOE_OK;
}

/*
 * Advances the PPPoE Client Discovery FSM on an event.
 * Matches NT 5.1 fsm.c behavior:
 *   - Error tag during PADI_SENT is ignored so other ACs can still answer.
 *   - Error tag during PADR_SENT terminates the call.
 *   - Timeouts retry with exponential backoff up to max_retries, then terminate.
 * Returns the new FSM state.
 */
WASM_EXPORT uint32_t pppoe_fsm_step(uint32_t event, uint32_t session_id, uint32_t err_code) {
    if (event == PPPOE_EVT_RESET) {
        g_fsm.state = PPPOE_FSM_CLOSED;
        g_fsm.session_id = 0u;
        g_fsm.retry_count = 0u;
        g_fsm.elapsed_ms = 0u;
        g_fsm.current_timeout_ms = g_fsm.base_timeout_ms;
        g_fsm.last_action = PPPOE_ACT_NONE;
        g_fsm.last_error = PPPOE_OK;
        g_fsm.ac_cookie_len = 0u;
        zero_bytes(g_fsm.peer_mac, 6u);
        return g_fsm.state;
    }

    switch (g_fsm.state) {
        case PPPOE_FSM_CLOSED:
            if (event == PPPOE_EVT_OPEN) {
                g_fsm.state = PPPOE_FSM_PADI_SENT;
                g_fsm.session_id = 0u;
                g_fsm.retry_count = 0u;
                g_fsm.elapsed_ms = 0u;
                g_fsm.current_timeout_ms = pppoe_fsm_backoff_ms(g_fsm.base_timeout_ms, 0u);
                g_fsm.last_action = PPPOE_ACT_SEND_PADI;
                g_fsm.last_error = PPPOE_OK;
            } else {
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            }
            break;

        case PPPOE_FSM_PADI_SENT:
            if (event == PPPOE_EVT_RECV_PADO) {
                g_fsm.state = PPPOE_FSM_PADR_SENT;
                g_fsm.retry_count = 0u;
                g_fsm.elapsed_ms = 0u;
                g_fsm.current_timeout_ms = pppoe_fsm_backoff_ms(g_fsm.base_timeout_ms, 0u);
                g_fsm.last_action = PPPOE_ACT_SEND_PADR;
                g_fsm.last_error = PPPOE_OK;
            } else if (event == PPPOE_EVT_RECV_ERROR) {
                /* fsm.c:475: do not drop call on error tag in PADO */
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = err_code;
            } else if (event == PPPOE_EVT_TIMEOUT) {
                if (g_fsm.retry_count < g_fsm.max_retries) {
                    g_fsm.retry_count++;
                    g_fsm.elapsed_ms = 0u;
                    g_fsm.current_timeout_ms = pppoe_fsm_backoff_ms(g_fsm.base_timeout_ms, g_fsm.retry_count);
                    g_fsm.last_action = PPPOE_ACT_SEND_PADI;
                    g_fsm.last_error = PPPOE_OK;
                } else {
                    g_fsm.state = PPPOE_FSM_TERMINATED;
                    g_fsm.last_action = PPPOE_ACT_DROP;
                    g_fsm.last_error = PPPOE_ERR_TIMEOUT;
                }
            } else if (event == PPPOE_EVT_CLOSE) {
                g_fsm.state = PPPOE_FSM_TERMINATED;
                g_fsm.last_action = PPPOE_ACT_DROP;
                g_fsm.last_error = PPPOE_OK;
            } else {
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            }
            break;

        case PPPOE_FSM_PADR_SENT:
            if (event == PPPOE_EVT_RECV_PADS) {
                uint32_t sid = session_id & 0xFFFFu;
                if (sid == PPPOE_NULL_SESSION) {
                    g_fsm.last_action = PPPOE_ACT_IGNORE;
                    g_fsm.last_error = PPPOE_ERR_SESSION_ID;
                } else {
                    g_fsm.state = PPPOE_FSM_SESSION_ESTABLISHED;
                    g_fsm.session_id = sid;
                    g_fsm.retry_count = 0u;
                    g_fsm.elapsed_ms = 0u;
                    g_fsm.last_action = PPPOE_ACT_SESSION_UP;
                    g_fsm.last_error = PPPOE_OK;
                }
            } else if (event == PPPOE_EVT_RECV_ERROR) {
                g_fsm.state = PPPOE_FSM_TERMINATED;
                g_fsm.last_action = PPPOE_ACT_DROP;
                g_fsm.last_error = err_code;
            } else if (event == PPPOE_EVT_TIMEOUT) {
                if (g_fsm.retry_count < g_fsm.max_retries) {
                    g_fsm.retry_count++;
                    g_fsm.elapsed_ms = 0u;
                    g_fsm.current_timeout_ms = pppoe_fsm_backoff_ms(g_fsm.base_timeout_ms, g_fsm.retry_count);
                    g_fsm.last_action = PPPOE_ACT_SEND_PADR;
                    g_fsm.last_error = PPPOE_OK;
                } else {
                    g_fsm.state = PPPOE_FSM_TERMINATED;
                    g_fsm.last_action = PPPOE_ACT_DROP;
                    g_fsm.last_error = PPPOE_ERR_TIMEOUT;
                }
            } else if (event == PPPOE_EVT_CLOSE) {
                g_fsm.state = PPPOE_FSM_TERMINATED;
                g_fsm.last_action = PPPOE_ACT_DROP;
                g_fsm.last_error = PPPOE_OK;
            } else {
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            }
            break;

        case PPPOE_FSM_SESSION_ESTABLISHED:
            if (event == PPPOE_EVT_RECV_PADT) {
                uint32_t sid = session_id & 0xFFFFu;
                if (sid == 0u || sid == g_fsm.session_id) {
                    g_fsm.state = PPPOE_FSM_TERMINATED;
                    g_fsm.session_id = 0u;
                    g_fsm.last_action = PPPOE_ACT_DROP;
                    g_fsm.last_error = PPPOE_OK;
                } else {
                    g_fsm.last_action = PPPOE_ACT_IGNORE;
                    g_fsm.last_error = PPPOE_ERR_SESSION_ID;
                }
            } else if (event == PPPOE_EVT_CLOSE) {
                g_fsm.state = PPPOE_FSM_TERMINATED;
                g_fsm.session_id = 0u;
                g_fsm.last_action = PPPOE_ACT_SEND_PADT;
                g_fsm.last_error = PPPOE_OK;
            } else {
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            }
            break;

        case PPPOE_FSM_TERMINATED:
            if (event == PPPOE_EVT_OPEN) {
                g_fsm.state = PPPOE_FSM_PADI_SENT;
                g_fsm.session_id = 0u;
                g_fsm.retry_count = 0u;
                g_fsm.elapsed_ms = 0u;
                g_fsm.current_timeout_ms = pppoe_fsm_backoff_ms(g_fsm.base_timeout_ms, 0u);
                g_fsm.last_action = PPPOE_ACT_SEND_PADI;
                g_fsm.last_error = PPPOE_OK;
            } else {
                g_fsm.last_action = PPPOE_ACT_IGNORE;
                g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            }
            break;

        default:
            g_fsm.state = PPPOE_FSM_CLOSED;
            g_fsm.last_action = PPPOE_ACT_NONE;
            g_fsm.last_error = PPPOE_ERR_BAD_STATE;
            break;
    }

    return g_fsm.state;
}

/*
 * Advances the FSM wait timer by delta_ms.
 * If the active discovery timeout expires, dispatches PPPOE_EVT_TIMEOUT
 * and returns the resulting action (SEND_PADI, SEND_PADR, or DROP).
 * Otherwise returns PPPOE_ACT_NONE.
 */
WASM_EXPORT uint32_t pppoe_fsm_tick(uint32_t delta_ms) {
    if (g_fsm.state != PPPOE_FSM_PADI_SENT && g_fsm.state != PPPOE_FSM_PADR_SENT) {
        return PPPOE_ACT_NONE;
    }
    if (g_fsm.current_timeout_ms - g_fsm.elapsed_ms <= delta_ms) {
        (void)pppoe_fsm_step(PPPOE_EVT_TIMEOUT, 0u, 0u);
        return g_fsm.last_action;
    }
    g_fsm.elapsed_ms += delta_ms;
    return PPPOE_ACT_NONE;
}

WASM_EXPORT uint32_t pppoe_fsm_get_state(void) { return g_fsm.state; }
WASM_EXPORT uint32_t pppoe_fsm_get_session_id(void) { return g_fsm.session_id; }
WASM_EXPORT uint32_t pppoe_fsm_get_retries(void) { return g_fsm.retry_count; }
WASM_EXPORT uint32_t pppoe_fsm_get_timeout_ms(void) { return g_fsm.current_timeout_ms; }
WASM_EXPORT uint32_t pppoe_fsm_get_last_action(void) { return g_fsm.last_action; }
WASM_EXPORT uint32_t pppoe_fsm_get_last_error(void) { return g_fsm.last_error; }
WASM_EXPORT uint32_t pppoe_fsm_get_host_uniq(void) { return g_fsm.host_uniq; }

WASM_EXPORT uint32_t pppoe_fsm_set_ac_cookie(uint32_t ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)ptr;
    if (len > PPPOE_MAX_AC_COOKIE_SAVE) {
        return 0u;
    }
    if (len > 0u && src == 0) {
        return 0u;
    }
    if (len > 0u) {
        copy_bytes(g_fsm.ac_cookie, src, len);
    }
    g_fsm.ac_cookie_len = len;
    return len;
}

WASM_EXPORT uint32_t pppoe_fsm_get_ac_cookie(uint32_t out_ptr, uint32_t cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (dst != 0 && cap >= g_fsm.ac_cookie_len && g_fsm.ac_cookie_len > 0u) {
        copy_bytes(dst, g_fsm.ac_cookie, g_fsm.ac_cookie_len);
    }
    return g_fsm.ac_cookie_len;
}

WASM_EXPORT void pppoe_fsm_set_peer_mac(uint32_t mac_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)mac_ptr;
    if (src != 0) {
        copy_bytes(g_fsm.peer_mac, src, 6u);
    }
}

WASM_EXPORT void pppoe_fsm_get_peer_mac(uint32_t out_ptr) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (dst != 0) {
        copy_bytes(dst, g_fsm.peer_mac, 6u);
    }
}
