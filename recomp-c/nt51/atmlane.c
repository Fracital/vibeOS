/*
 * NT 5.1 (Windows XP SP1) ATM LAN Emulation Driver (atmlane.sys /
 * net/atm/lane/sys) core LE_ARP / LE_CONTROL frame codec, 2-byte LANE
 * data header validator, 20-byte ATM NSAP & MAC<->ATM cache table,
 * ELAN LEC state machine, and LANE TLV configuration walker ported to
 * freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/atm/lane/sys/:
 *   - lane10.h:
 *       LANE_HEADERSIZE (2), LANE_MIN_ETHPACKET (62), LANE_MIN_TRPACKET (16),
 *       LANE_ETH_HEADERSIZE (16), LANE_TR_HEADERSIZE (46),
 *       LANE_LANTYPE_* (UNSPEC 0, ETH 1, TR 2),
 *       LANE_MAXFRAMESIZE_CODE_* (UNSPEC 0, 1516 1, 4544 2, 9234 3, 18190 4),
 *       LANE_ELANNAME_SIZE_MAX (32), LANE_CONTROL_FRAME (108 bytes),
 *       LANE_READY_FRAME (6 bytes), LANE_TLV (4B type, 1B len, value[]),
 *       LANE_CONTROL_MARKER (0x00FF LE / 0xFF00 BE), LANE_PROTOCOL (0x01),
 *       LANE_VERSION (0x01), LANE_* opcodes, LANE_STATUS_* codes,
 *       LANE_CFG_* TLV types (0x00A03E01..0x00A03E0F BE),
 *       LANE_C7..C28 min/def/max constants, LANE_CONTROL_FLAGS_*.
 *   - atmlane.h:
 *       ELAN_STATE_* (0..11), ELAN_EVENT_* (1..13), ELAN_LECS_* flags,
 *       MAC_ENTRY_* flags, ATM_ADDRESS_LENGTH (20).
 *   - elanpkt.c:
 *       AtmLaneConfigureResponseHandler (TLV walk & min/max/default clamping),
 *       AtmLaneControlPacketHandler (marker/protocol/version/opcode check),
 *       AtmLaneDataPacketHandler (short control frame filtering in data VCs).
 *   - elanproc.c:
 *       AtmLaneEventHandler (ELAN LEC state machine transitions).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Basic freestanding memory helpers (no libc memcpy/memset) --- */

static void lane_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void lane_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static int32_t lane_cmp(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return (int32_t)a[i] - (int32_t)b[i];
        }
    }
    return 0;
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* --- Constants from NT 5.1 net/atm/lane/sys/lane10.h --- */

#define LANE_HEADERSIZE                2u
#define LANE_MIN_ETHPACKET             62u
#define LANE_MIN_TRPACKET              16u
#define LANE_ETH_HEADERSIZE            16u
#define LANE_TR_HEADERSIZE             46u
#define LANE_MAX_HEADERSIZE            46u

#define LANE_LANTYPE_UNSPEC            0x00u
#define LANE_LANTYPE_ETH               0x01u
#define LANE_LANTYPE_TR                0x02u

#define LANE_MAXFRAMESIZE_CODE_UNSPEC  0x00u
#define LANE_MAXFRAMESIZE_CODE_1516    0x01u
#define LANE_MAXFRAMESIZE_CODE_4544    0x02u
#define LANE_MAXFRAMESIZE_CODE_9234    0x03u
#define LANE_MAXFRAMESIZE_CODE_18190   0x04u

#define LANE_ELANNAME_SIZE_MAX         32u
#define LANE_ATM_ADDR_LEN              20u
#define LANE_MAC_ADDR_LEN              6u
#define LANE_CTRL_HDR_SIZE             16u
#define LANE_CTRL_FRAME_SIZE           108u
#define LANE_READY_FRAME_SIZE          6u

/* Wire big-endian values (preswapped from LE constants in lane10.h) */
#define LANE_CONTROL_MARKER_BE         0xFF00u
#define LANE_PROTOCOL                  0x01u
#define LANE_VERSION                   0x01u

/* LANE MAC address types (BE wire values) */
#define LANE_MACADDRTYPE_NOTPRESENT_BE 0x0000u
#define LANE_MACADDRTYPE_MACADDR_BE    0x0001u
#define LANE_MACADDRTYPE_ROUTEDESCR_BE 0x0002u

/* LANE opcodes (BE wire values matching lane10.h LE constants) */
#define LANE_CONFIGURE_REQUEST_BE      0x0001u
#define LANE_CONFIGURE_RESPONSE_BE     0x0101u
#define LANE_JOIN_REQUEST_BE           0x0002u
#define LANE_JOIN_RESPONSE_BE          0x0102u
#define LANE_READY_QUERY_BE            0x0003u
#define LANE_READY_IND_BE              0x0103u
#define LANE_REGISTER_REQUEST_BE       0x0004u
#define LANE_REGISTER_RESPONSE_BE      0x0104u
#define LANE_UNREGISTER_REQUEST_BE     0x0005u
#define LANE_UNREGISTER_RESPONSE_BE    0x0105u
#define LANE_ARP_REQUEST_BE            0x0006u
#define LANE_ARP_RESPONSE_BE           0x0106u
#define LANE_FLUSH_REQUEST_BE          0x0007u
#define LANE_FLUSH_RESPONSE_BE         0x0107u
#define LANE_NARP_REQUEST_BE           0x0008u
#define LANE_TOPOLOGY_REQUEST_BE       0x0009u

/* LANE status codes (BE wire values matching lane10.h) */
#define LANE_STATUS_SUCCESS_BE         0x0000u
#define LANE_STATUS_VERSNOSUPP_BE      0x0001u
#define LANE_STATUS_REQPARMINVAL_BE    0x0002u
#define LANE_STATUS_DUPLANDEST_BE      0x0004u
#define LANE_STATUS_DUPATMADDR_BE      0x0005u
#define LANE_STATUS_INSUFFRES_BE       0x0006u
#define LANE_STATUS_NOACCESS_BE        0x0007u
#define LANE_STATUS_REQIDINVAL_BE      0x0008u
#define LANE_STATUS_LANDESTINVAL_BE    0x0009u
#define LANE_STATUS_ATMADDRINVAL_BE    0x000Au
#define LANE_STATUS_NOCONF_BE          0x0014u
#define LANE_STATUS_CONFERROR_BE       0x0015u
#define LANE_STATUS_INSUFFINFO_BE      0x0016u

/* LANE control frame offsets */
#define OFF_MARKER                     0u
#define OFF_PROTOCOL                   2u
#define OFF_VERSION                    3u
#define OFF_OPCODE                     4u
#define OFF_STATUS                     6u
#define OFF_TID                        8u
#define OFF_LECID                      12u
#define OFF_FLAGS                      14u
#define OFF_SRC_MAC_TYPE               16u
#define OFF_SRC_MAC                    18u
#define OFF_TGT_MAC_TYPE               24u
#define OFF_TGT_MAC                    26u
#define OFF_SRC_ATM                    32u
#define OFF_LAN_TYPE                   52u
#define OFF_MAX_FRAME_SIZE             53u
#define OFF_NUM_TLVS                   54u
#define OFF_ELAN_NAME_SIZE             55u
#define OFF_TGT_ATM                    56u
#define OFF_ELAN_NAME                  76u

/* LANE TLV type codes (BE wire values from lane10.h 0xXX3EA000 LE) */
#define LANE_CFG_CONTROL_TIMEOUT_BE    0x00A03E01u
#define LANE_CFG_UNK_FRAME_COUNT_BE    0x00A03E02u
#define LANE_CFG_UNK_FRAME_TIME_BE     0x00A03E03u
#define LANE_CFG_VCC_TIMEOUT_BE        0x00A03E04u
#define LANE_CFG_MAX_RETRY_COUNT_BE    0x00A03E05u
#define LANE_CFG_AGING_TIME_BE         0x00A03E06u
#define LANE_CFG_FWD_DELAY_TIME_BE     0x00A03E07u
#define LANE_CFG_ARP_RESP_TIME_BE      0x00A03E08u
#define LANE_CFG_FLUSH_TIMEOUT_BE      0x00A03E09u
#define LANE_CFG_PATH_SWITCH_DELAY_BE  0x00A03E0Au
#define LANE_CFG_LOCAL_SEGMENT_ID_BE   0x00A03E0Bu
#define LANE_CFG_MCAST_VCC_TYPE_BE     0x00A03E0Cu
#define LANE_CFG_MCAST_VCC_AVG_BE      0x00A03E0Du
#define LANE_CFG_MCAST_VCC_PEAK_BE     0x00A03E0Eu
#define LANE_CFG_CONN_COMPL_TIMER_BE   0x00A03E0Fu

/* ELAN run-time parameter min/def/max (lane10.h C7..C28) */
#define LANE_C7_MIN                    10u
#define LANE_C7_DEF                    10u
#define LANE_C7_MAX                    300u
#define LANE_C10_MIN                   1u
#define LANE_C10_DEF                   1u
#define LANE_C10_MAX                   100u
#define LANE_C11_MIN                   1u
#define LANE_C11_DEF                   1u
#define LANE_C11_MAX                   60u
#define LANE_C12_MIN                   1u
#define LANE_C12_DEF                   1200u
#define LANE_C13_MIN                   0u
#define LANE_C13_DEF                   1u
#define LANE_C13_MAX                   2u
#define LANE_C17_MIN                   10u
#define LANE_C17_DEF                   300u
#define LANE_C17_MAX                   300u
#define LANE_C18_MIN                   4u
#define LANE_C18_DEF                   15u
#define LANE_C18_MAX                   30u
#define LANE_C20_MIN                   1u
#define LANE_C20_DEF                   1u
#define LANE_C20_MAX                   30u
#define LANE_C21_MIN                   1u
#define LANE_C21_DEF                   4u
#define LANE_C21_MAX                   4u
#define LANE_C22_MIN                   1u
#define LANE_C22_DEF                   6u
#define LANE_C22_MAX                   8u
#define LANE_C28_MIN                   1u
#define LANE_C28_DEF                   4u
#define LANE_C28_MAX                   10u

/* ELAN states (atmlane.h) */
#define ELAN_STATE_ALLOCATED           0u
#define ELAN_STATE_INIT                1u
#define ELAN_STATE_LECS_CONNECT_ILMI   2u
#define ELAN_STATE_LECS_CONNECT_WKA    3u
#define ELAN_STATE_LECS_CONNECT_PVC    4u
#define ELAN_STATE_LECS_CONNECT_CFG    5u
#define ELAN_STATE_CONFIGURE           6u
#define ELAN_STATE_LES_CONNECT         7u
#define ELAN_STATE_JOIN                8u
#define ELAN_STATE_BUS_CONNECT         9u
#define ELAN_STATE_OPERATIONAL         10u
#define ELAN_STATE_SHUTDOWN            11u

/* ELAN events (atmlane.h) */
#define ELAN_EVENT_START               1u
#define ELAN_EVENT_NEW_ATM_ADDRESS     2u
#define ELAN_EVENT_GOT_ILMI_LECS_ADDR  3u
#define ELAN_EVENT_SVR_CALL_COMPLETE   4u
#define ELAN_EVENT_CONFIGURE_RESPONSE  5u
#define ELAN_EVENT_SAPS_REGISTERED     6u
#define ELAN_EVENT_JOIN_RESPONSE       7u
#define ELAN_EVENT_ARP_RESPONSE        8u
#define ELAN_EVENT_BUS_CALL_CLOSED     9u
#define ELAN_EVENT_LES_CALL_CLOSED     10u
#define ELAN_EVENT_LECS_CALL_CLOSED    11u
#define ELAN_EVENT_RESTART             12u
#define ELAN_EVENT_STOP                13u

/* ELAN LECS flags (atmlane.h) */
#define ELAN_LECS_MASK                 0x0000000Fu
#define ELAN_LECS_ILMI                 0x00000001u
#define ELAN_LECS_WKA                  0x00000002u
#define ELAN_LECS_PVC                  0x00000004u
#define ELAN_LECS_CFG                  0x00000008u
#define ELAN_MINIPORT_OPERATIONAL      0x00000020u

/* MAC cache entry flags (atmlane.h) */
#define MAC_ENTRY_ACTIVE               0x00000010u
#define MAC_ENTRY_BROADCAST            0x00010000u

/* Validation error codes */
#define LANE_ERR_OK                    0u
#define LANE_ERR_TOO_SHORT             1u
#define LANE_ERR_TOO_LONG              2u
#define LANE_ERR_BAD_MARKER            3u
#define LANE_ERR_BAD_PROTOCOL          4u
#define LANE_ERR_BAD_VERSION           5u
#define LANE_ERR_BAD_OPCODE            6u
#define LANE_ERR_BAD_LANTYPE           7u
#define LANE_ERR_BAD_PARAM             8u

/* Parameter IDs for elan_fsm_get_param */
#define PARAM_C7_CONTROL_TIMEOUT       7u
#define PARAM_C10_UNK_FRAME_COUNT      10u
#define PARAM_C11_UNK_FRAME_TIME       11u
#define PARAM_C12_VCC_TIMEOUT          12u
#define PARAM_C13_MAX_RETRY_COUNT      13u
#define PARAM_C17_AGING_TIME           17u
#define PARAM_C18_FWD_DELAY_TIME       18u
#define PARAM_C20_ARP_RESP_TIME        20u
#define PARAM_C21_FLUSH_TIMEOUT        21u
#define PARAM_C22_PATH_SWITCH_DELAY    22u
#define PARAM_C23_LOCAL_SEGMENT_ID     23u
#define PARAM_C24_MCAST_VCC_TYPE       24u
#define PARAM_C25_MCAST_VCC_AVG        25u
#define PARAM_C26_MCAST_VCC_PEAK       26u
#define PARAM_C28_CONN_COMPL_TIMER     28u

/* --- Static state (keeps wasm32 stack tiny) --- */

#define ATMLANE_BUF_SIZE               4096u
#define ATMLANE_CACHE_MAX              32u

static uint8_t g_buf[ATMLANE_BUF_SIZE];

typedef struct {
    uint8_t valid;
    uint8_t mac[LANE_MAC_ADDR_LEN];
    uint8_t atm[LANE_ATM_ADDR_LEN];
    uint32_t flags;
    uint32_t age;
} lane_cache_entry_t;

static lane_cache_entry_t g_cache[ATMLANE_CACHE_MAX];

typedef struct {
    uint32_t state;
    uint32_t flags;
    uint32_t use_lecs;
    uint32_t discover_lecs;
    uint32_t lecid;
    uint32_t tid;
    uint32_t c7_control_timeout;
    uint32_t c10_unk_frame_count;
    uint32_t c11_unk_frame_time;
    uint32_t c12_vcc_timeout;
    uint32_t c13_max_retry_count;
    uint32_t c17_aging_time;
    uint32_t c18_fwd_delay_time;
    uint32_t c20_arp_resp_time;
    uint32_t c21_flush_timeout;
    uint32_t c22_path_switch_delay;
    uint32_t c23_local_segment_id;
    uint32_t c24_mcast_vcc_type;
    uint32_t c25_mcast_vcc_avg;
    uint32_t c26_mcast_vcc_peak;
    uint32_t c28_conn_compl_timer;
} elan_fsm_t;

static elan_fsm_t g_elan;

typedef struct {
    const uint8_t *buf;
    uint32_t len;
    uint32_t pos;
    uint32_t remaining;
} tlv_walker_t;

static tlv_walker_t g_tlv;

/* --- Exported scratch buffer helpers --- */

WASM_EXPORT uint8_t *atmlane_get_buf(void) {
    return g_buf;
}

WASM_EXPORT uint32_t atmlane_get_buf_size(void) {
    return ATMLANE_BUF_SIZE;
}

/* --- 2-byte LANE Data Header & payload framing validator --- */

WASM_EXPORT uint32_t lane_data_hdr_encode(uint32_t lecid, uint8_t *out) {
    if (!out) {
        return 0;
    }
    write_be16(out, lecid & 0xFFFFu);
    return LANE_HEADERSIZE;
}

WASM_EXPORT uint32_t lane_data_hdr_decode(const uint8_t *in) {
    if (!in) {
        return 0;
    }
    return (uint32_t)read_be16(in);
}

WASM_EXPORT uint32_t lane_max_frame_size_bytes(uint32_t code) {
    switch (code) {
        case LANE_MAXFRAMESIZE_CODE_18190:
            return 18190u;
        case LANE_MAXFRAMESIZE_CODE_9234:
            return 9234u;
        case LANE_MAXFRAMESIZE_CODE_4544:
            return 4544u;
        case LANE_MAXFRAMESIZE_CODE_1516:
        case LANE_MAXFRAMESIZE_CODE_UNSPEC:
        default:
            return 1516u;
    }
}

WASM_EXPORT uint32_t lane_is_broadcast_mac(const uint8_t *mac) {
    uint32_t i;
    if (!mac) {
        return 0;
    }
    for (i = 0; i < LANE_MAC_ADDR_LEN; i++) {
        if (mac[i] != 0xFFu) {
            return 0;
        }
    }
    return 1;
}

WASM_EXPORT uint32_t lane_is_multicast_mac(const uint8_t *mac) {
    if (!mac) {
        return 0;
    }
    return (mac[0] & 0x01u) ? 1u : 0u;
}

/* Check if frame on a data VC is actually a control frame (elanpkt.c:3477) */
WASM_EXPORT uint32_t lane_is_data_ctrl_frame(const uint8_t *frame, uint32_t len) {
    uint16_t marker;
    uint16_t opcode;
    if (!frame || len < LANE_READY_FRAME_SIZE) {
        return 0;
    }
    marker = read_be16(frame + OFF_MARKER);
    if (marker != LANE_CONTROL_MARKER_BE ||
        frame[OFF_PROTOCOL] != LANE_PROTOCOL ||
        frame[OFF_VERSION] != LANE_VERSION) {
        return 0;
    }
    opcode = read_be16(frame + OFF_OPCODE);
    if (opcode == LANE_FLUSH_REQUEST_BE ||
        opcode == LANE_READY_QUERY_BE ||
        opcode == LANE_READY_IND_BE) {
        return (uint32_t)opcode;
    }
    return 0;
}

WASM_EXPORT uint32_t lane_data_validate_frame(const uint8_t *frame, uint32_t len,
                                  uint32_t lan_type, uint32_t max_frame_size_code) {
    uint32_t min_len;
    uint32_t max_len;
    if (!frame) {
        return LANE_ERR_BAD_PARAM;
    }
    if (lan_type == LANE_LANTYPE_ETH || lan_type == LANE_LANTYPE_UNSPEC) {
        min_len = LANE_MIN_ETHPACKET;
    } else if (lan_type == LANE_LANTYPE_TR) {
        min_len = LANE_MIN_TRPACKET;
    } else {
        return LANE_ERR_BAD_LANTYPE;
    }
    if (len < min_len) {
        return LANE_ERR_TOO_SHORT;
    }
    max_len = lane_max_frame_size_bytes(max_frame_size_code);
    if (len > max_len) {
        return LANE_ERR_TOO_LONG;
    }
    return LANE_ERR_OK;
}

/* --- LANE Control Frame header encode/decode (lane10.h, elanpkt.c) --- */

WASM_EXPORT uint32_t lane_ctrl_is_valid_opcode(uint32_t opcode) {
    switch (opcode) {
        case LANE_CONFIGURE_REQUEST_BE:
        case LANE_CONFIGURE_RESPONSE_BE:
        case LANE_JOIN_REQUEST_BE:
        case LANE_JOIN_RESPONSE_BE:
        case LANE_READY_QUERY_BE:
        case LANE_READY_IND_BE:
        case LANE_REGISTER_REQUEST_BE:
        case LANE_REGISTER_RESPONSE_BE:
        case LANE_UNREGISTER_REQUEST_BE:
        case LANE_UNREGISTER_RESPONSE_BE:
        case LANE_ARP_REQUEST_BE:
        case LANE_ARP_RESPONSE_BE:
        case LANE_FLUSH_REQUEST_BE:
        case LANE_FLUSH_RESPONSE_BE:
        case LANE_NARP_REQUEST_BE:
        case LANE_TOPOLOGY_REQUEST_BE:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t lane_status_is_success(uint32_t status) {
    return (status == LANE_STATUS_SUCCESS_BE) ? 1u : 0u;
}

WASM_EXPORT uint32_t lane_ctrl_encode_hdr(uint8_t *out, uint32_t opcode, uint32_t status,
                              uint32_t tid, uint32_t lecid, uint32_t flags) {
    if (!out) {
        return LANE_ERR_BAD_PARAM;
    }
    lane_zero(out, LANE_CTRL_FRAME_SIZE);
    write_be16(out + OFF_MARKER, LANE_CONTROL_MARKER_BE);
    out[OFF_PROTOCOL] = LANE_PROTOCOL;
    out[OFF_VERSION] = LANE_VERSION;
    write_be16(out + OFF_OPCODE, opcode);
    write_be16(out + OFF_STATUS, status);
    write_be32(out + OFF_TID, tid);
    write_be16(out + OFF_LECID, lecid);
    write_be16(out + OFF_FLAGS, flags);
    return LANE_CTRL_FRAME_SIZE;
}

WASM_EXPORT uint32_t lane_ctrl_encode_ready(uint8_t *out, uint32_t opcode) {
    if (!out) {
        return 0;
    }
    if (opcode != LANE_READY_QUERY_BE && opcode != LANE_READY_IND_BE) {
        return 0;
    }
    write_be16(out + OFF_MARKER, LANE_CONTROL_MARKER_BE);
    out[OFF_PROTOCOL] = LANE_PROTOCOL;
    out[OFF_VERSION] = LANE_VERSION;
    write_be16(out + OFF_OPCODE, opcode);
    return LANE_READY_FRAME_SIZE;
}

WASM_EXPORT uint32_t lane_ctrl_validate(const uint8_t *in, uint32_t len) {
    uint16_t marker;
    uint16_t opcode;
    if (!in) {
        return LANE_ERR_BAD_PARAM;
    }
    if (len < LANE_READY_FRAME_SIZE) {
        return LANE_ERR_TOO_SHORT;
    }
    marker = read_be16(in + OFF_MARKER);
    if (marker != LANE_CONTROL_MARKER_BE) {
        return LANE_ERR_BAD_MARKER;
    }
    if (in[OFF_PROTOCOL] != LANE_PROTOCOL) {
        return LANE_ERR_BAD_PROTOCOL;
    }
    if (in[OFF_VERSION] != LANE_VERSION) {
        return LANE_ERR_BAD_VERSION;
    }
    opcode = read_be16(in + OFF_OPCODE);
    if (!lane_ctrl_is_valid_opcode((uint32_t)opcode)) {
        return LANE_ERR_BAD_OPCODE;
    }
    if (opcode == LANE_READY_QUERY_BE || opcode == LANE_READY_IND_BE) {
        return LANE_ERR_OK;
    }
    if (len < LANE_CTRL_FRAME_SIZE) {
        return LANE_ERR_TOO_SHORT;
    }
    return LANE_ERR_OK;
}

WASM_EXPORT uint32_t lane_ctrl_decode_hdr(const uint8_t *in, uint32_t len, uint32_t *out_fields) {
    uint32_t err;
    uint16_t opcode;
    if (!in || !out_fields) {
        return LANE_ERR_BAD_PARAM;
    }
    err = lane_ctrl_validate(in, len);
    if (err != LANE_ERR_OK) {
        return err;
    }
    opcode = read_be16(in + OFF_OPCODE);
    out_fields[0] = (uint32_t)opcode;
    if (len >= LANE_CTRL_HDR_SIZE) {
        out_fields[1] = (uint32_t)read_be16(in + OFF_STATUS);
        out_fields[2] = read_be32(in + OFF_TID);
        out_fields[3] = (uint32_t)read_be16(in + OFF_LECID);
        out_fields[4] = (uint32_t)read_be16(in + OFF_FLAGS);
    } else {
        out_fields[1] = 0;
        out_fields[2] = 0;
        out_fields[3] = 0;
        out_fields[4] = 0;
    }
    return LANE_ERR_OK;
}

WASM_EXPORT void lane_ctrl_set_mac(uint8_t *frame, uint32_t is_target,
                       uint32_t addr_type, const uint8_t *mac) {
    uint32_t type_off;
    uint32_t mac_off;
    if (!frame) {
        return;
    }
    type_off = is_target ? OFF_TGT_MAC_TYPE : OFF_SRC_MAC_TYPE;
    mac_off = is_target ? OFF_TGT_MAC : OFF_SRC_MAC;
    write_be16(frame + type_off, addr_type);
    if (mac) {
        lane_copy(frame + mac_off, mac, LANE_MAC_ADDR_LEN);
    } else {
        lane_zero(frame + mac_off, LANE_MAC_ADDR_LEN);
    }
}

WASM_EXPORT uint32_t lane_ctrl_get_mac(const uint8_t *frame, uint32_t is_target, uint8_t *mac_out) {
    uint32_t type_off;
    uint32_t mac_off;
    if (!frame) {
        return LANE_MACADDRTYPE_NOTPRESENT_BE;
    }
    type_off = is_target ? OFF_TGT_MAC_TYPE : OFF_SRC_MAC_TYPE;
    mac_off = is_target ? OFF_TGT_MAC : OFF_SRC_MAC;
    if (mac_out) {
        lane_copy(mac_out, frame + mac_off, LANE_MAC_ADDR_LEN);
    }
    return (uint32_t)read_be16(frame + type_off);
}

WASM_EXPORT void lane_ctrl_set_atm(uint8_t *frame, uint32_t is_target, const uint8_t *atm20) {
    uint32_t off;
    if (!frame) {
        return;
    }
    off = is_target ? OFF_TGT_ATM : OFF_SRC_ATM;
    if (atm20) {
        lane_copy(frame + off, atm20, LANE_ATM_ADDR_LEN);
    } else {
        lane_zero(frame + off, LANE_ATM_ADDR_LEN);
    }
}

WASM_EXPORT void lane_ctrl_get_atm(const uint8_t *frame, uint32_t is_target, uint8_t *atm20_out) {
    uint32_t off;
    if (!frame || !atm20_out) {
        return;
    }
    off = is_target ? OFF_TGT_ATM : OFF_SRC_ATM;
    lane_copy(atm20_out, frame + off, LANE_ATM_ADDR_LEN);
}

WASM_EXPORT void lane_ctrl_set_meta(uint8_t *frame, uint32_t lan_type,
                        uint32_t max_frame_size_code, uint32_t num_tlvs,
                        const uint8_t *elan_name, uint32_t elan_name_len) {
    uint32_t n;
    if (!frame) {
        return;
    }
    frame[OFF_LAN_TYPE] = (uint8_t)(lan_type & 0xFFu);
    frame[OFF_MAX_FRAME_SIZE] = (uint8_t)(max_frame_size_code & 0xFFu);
    frame[OFF_NUM_TLVS] = (uint8_t)(num_tlvs & 0xFFu);
    lane_zero(frame + OFF_ELAN_NAME, LANE_ELANNAME_SIZE_MAX);
    n = elan_name_len;
    if (n > LANE_ELANNAME_SIZE_MAX) {
        n = LANE_ELANNAME_SIZE_MAX;
    }
    frame[OFF_ELAN_NAME_SIZE] = (uint8_t)n;
    if (elan_name && n > 0) {
        lane_copy(frame + OFF_ELAN_NAME, elan_name, n);
    }
}

WASM_EXPORT void lane_ctrl_get_meta(const uint8_t *frame, uint32_t *out_meta) {
    if (!frame || !out_meta) {
        return;
    }
    out_meta[0] = (uint32_t)frame[OFF_LAN_TYPE];
    out_meta[1] = (uint32_t)frame[OFF_MAX_FRAME_SIZE];
    out_meta[2] = (uint32_t)frame[OFF_NUM_TLVS];
    out_meta[3] = (uint32_t)frame[OFF_ELAN_NAME_SIZE];
}

/* --- 20-byte ATM NSAP Address helpers --- */

WASM_EXPORT int32_t lane_atm_compare(const uint8_t *a, const uint8_t *b) {
    if (!a || !b) {
        return (a == b) ? 0 : (a ? 1 : -1);
    }
    return lane_cmp(a, b, LANE_ATM_ADDR_LEN);
}

WASM_EXPORT uint32_t lane_atm_is_zero(const uint8_t *a) {
    uint32_t i;
    if (!a) {
        return 1u;
    }
    for (i = 0; i < LANE_ATM_ADDR_LEN; i++) {
        if (a[i] != 0) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t lane_atm_encode_nsap(uint8_t *out20, uint32_t afi,
                              const uint8_t *esi6, uint32_t sel) {
    if (!out20) {
        return 0;
    }
    lane_zero(out20, LANE_ATM_ADDR_LEN);
    out20[0] = (uint8_t)(afi & 0xFFu);
    if (esi6) {
        lane_copy(out20 + 13u, esi6, LANE_MAC_ADDR_LEN);
    }
    out20[19] = (uint8_t)(sel & 0xFFu);
    return LANE_ATM_ADDR_LEN;
}

WASM_EXPORT void lane_atm_decode_nsap(const uint8_t *in20, uint8_t *esi6_out,
                          uint32_t *out_afi_sel) {
    if (!in20) {
        return;
    }
    if (out_afi_sel) {
        out_afi_sel[0] = (uint32_t)in20[0];
        out_afi_sel[1] = (uint32_t)in20[19];
    }
    if (esi6_out) {
        lane_copy(esi6_out, in20 + 13u, LANE_MAC_ADDR_LEN);
    }
}

/* --- MAC <-> ATM LE_ARP Cache Table (up to 32 entries) --- */

WASM_EXPORT void lane_cache_clear(void) {
    uint32_t i;
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        g_cache[i].valid = 0;
        lane_zero(g_cache[i].mac, LANE_MAC_ADDR_LEN);
        lane_zero(g_cache[i].atm, LANE_ATM_ADDR_LEN);
        g_cache[i].flags = 0;
        g_cache[i].age = 0;
    }
}

WASM_EXPORT uint32_t lane_cache_count(void) {
    uint32_t i;
    uint32_t count = 0;
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (g_cache[i].valid) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t lane_cache_add(const uint8_t *mac6, const uint8_t *atm20,
                        uint32_t flags, uint32_t age_ticks) {
    uint32_t i;
    uint32_t free_idx = 0xFFFFFFFFu;
    if (!mac6 || !atm20) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (g_cache[i].valid) {
            if (lane_cmp(g_cache[i].mac, mac6, LANE_MAC_ADDR_LEN) == 0) {
                lane_copy(g_cache[i].atm, atm20, LANE_ATM_ADDR_LEN);
                g_cache[i].flags = flags;
                g_cache[i].age = age_ticks;
                return i;
            }
        } else if (free_idx == 0xFFFFFFFFu) {
            free_idx = i;
        }
    }
    if (free_idx == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    g_cache[free_idx].valid = 1;
    lane_copy(g_cache[free_idx].mac, mac6, LANE_MAC_ADDR_LEN);
    lane_copy(g_cache[free_idx].atm, atm20, LANE_ATM_ADDR_LEN);
    g_cache[free_idx].flags = flags;
    g_cache[free_idx].age = age_ticks;
    return free_idx;
}

WASM_EXPORT uint32_t lane_cache_lookup_mac(const uint8_t *mac6, uint8_t *atm20_out) {
    uint32_t i;
    if (!mac6) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (g_cache[i].valid &&
            lane_cmp(g_cache[i].mac, mac6, LANE_MAC_ADDR_LEN) == 0) {
            if (atm20_out) {
                lane_copy(atm20_out, g_cache[i].atm, LANE_ATM_ADDR_LEN);
            }
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t lane_cache_lookup_atm(const uint8_t *atm20, uint8_t *mac6_out) {
    uint32_t i;
    if (!atm20) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (g_cache[i].valid &&
            lane_cmp(g_cache[i].atm, atm20, LANE_ATM_ADDR_LEN) == 0) {
            if (mac6_out) {
                lane_copy(mac6_out, g_cache[i].mac, LANE_MAC_ADDR_LEN);
            }
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t lane_cache_get_flags(uint32_t idx) {
    if (idx >= ATMLANE_CACHE_MAX || !g_cache[idx].valid) {
        return 0;
    }
    return g_cache[idx].flags;
}

WASM_EXPORT uint32_t lane_cache_get_age(uint32_t idx) {
    if (idx >= ATMLANE_CACHE_MAX || !g_cache[idx].valid) {
        return 0;
    }
    return g_cache[idx].age;
}

WASM_EXPORT uint32_t lane_cache_age(uint32_t delta_ticks, uint32_t max_age) {
    uint32_t i;
    uint32_t expired = 0;
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (!g_cache[i].valid) {
            continue;
        }
        /* Broadcast BUS entries do not age out */
        if (g_cache[i].flags & MAC_ENTRY_BROADCAST) {
            continue;
        }
        g_cache[i].age += delta_ticks;
        if (max_age > 0 && g_cache[i].age >= max_age) {
            g_cache[i].valid = 0;
            g_cache[i].flags = 0;
            g_cache[i].age = 0;
            lane_zero(g_cache[i].mac, LANE_MAC_ADDR_LEN);
            lane_zero(g_cache[i].atm, LANE_ATM_ADDR_LEN);
            expired++;
        }
    }
    return expired;
}

WASM_EXPORT uint32_t lane_cache_delete_mac(const uint8_t *mac6) {
    uint32_t i;
    if (!mac6) {
        return 0;
    }
    for (i = 0; i < ATMLANE_CACHE_MAX; i++) {
        if (g_cache[i].valid &&
            lane_cmp(g_cache[i].mac, mac6, LANE_MAC_ADDR_LEN) == 0) {
            g_cache[i].valid = 0;
            g_cache[i].flags = 0;
            g_cache[i].age = 0;
            lane_zero(g_cache[i].mac, LANE_MAC_ADDR_LEN);
            lane_zero(g_cache[i].atm, LANE_ATM_ADDR_LEN);
            return 1u;
        }
    }
    return 0;
}

/* --- ELAN LEC State Machine (atmlane.h & elanproc.c AtmLaneEventHandler) --- */

WASM_EXPORT void elan_fsm_init(uint32_t use_lecs, uint32_t discover_lecs) {
    g_elan.state = ELAN_STATE_INIT;
    g_elan.flags = 0;
    g_elan.use_lecs = use_lecs ? 1u : 0u;
    g_elan.discover_lecs = discover_lecs ? 1u : 0u;
    g_elan.lecid = 0;
    g_elan.tid = 0;
    g_elan.c7_control_timeout = LANE_C7_DEF;
    g_elan.c10_unk_frame_count = LANE_C10_DEF;
    g_elan.c11_unk_frame_time = LANE_C11_DEF;
    g_elan.c12_vcc_timeout = LANE_C12_DEF;
    g_elan.c13_max_retry_count = LANE_C13_DEF;
    g_elan.c17_aging_time = LANE_C17_DEF;
    g_elan.c18_fwd_delay_time = LANE_C18_DEF;
    g_elan.c20_arp_resp_time = LANE_C20_DEF;
    g_elan.c21_flush_timeout = LANE_C21_DEF;
    g_elan.c22_path_switch_delay = LANE_C22_DEF;
    g_elan.c23_local_segment_id = 0;
    g_elan.c24_mcast_vcc_type = 0;
    g_elan.c25_mcast_vcc_avg = 0;
    g_elan.c26_mcast_vcc_peak = 0;
    g_elan.c28_conn_compl_timer = LANE_C28_DEF;
}

WASM_EXPORT uint32_t elan_fsm_get_state(void) {
    return g_elan.state;
}

WASM_EXPORT uint32_t elan_fsm_get_flags(void) {
    return g_elan.flags;
}

WASM_EXPORT uint32_t elan_fsm_get_lecid(void) {
    return g_elan.lecid;
}

WASM_EXPORT void elan_fsm_set_lecid(uint32_t lecid) {
    g_elan.lecid = lecid & 0xFFFFu;
}

WASM_EXPORT uint32_t elan_next_tid(void) {
    g_elan.tid++;
    if (g_elan.tid == 0) {
        g_elan.tid = 1u;
    }
    return g_elan.tid;
}

WASM_EXPORT uint32_t elan_fsm_get_param(uint32_t param_id) {
    switch (param_id) {
        case PARAM_C7_CONTROL_TIMEOUT:    return g_elan.c7_control_timeout;
        case PARAM_C10_UNK_FRAME_COUNT:   return g_elan.c10_unk_frame_count;
        case PARAM_C11_UNK_FRAME_TIME:    return g_elan.c11_unk_frame_time;
        case PARAM_C12_VCC_TIMEOUT:       return g_elan.c12_vcc_timeout;
        case PARAM_C13_MAX_RETRY_COUNT:   return g_elan.c13_max_retry_count;
        case PARAM_C17_AGING_TIME:        return g_elan.c17_aging_time;
        case PARAM_C18_FWD_DELAY_TIME:    return g_elan.c18_fwd_delay_time;
        case PARAM_C20_ARP_RESP_TIME:     return g_elan.c20_arp_resp_time;
        case PARAM_C21_FLUSH_TIMEOUT:     return g_elan.c21_flush_timeout;
        case PARAM_C22_PATH_SWITCH_DELAY: return g_elan.c22_path_switch_delay;
        case PARAM_C23_LOCAL_SEGMENT_ID:  return g_elan.c23_local_segment_id;
        case PARAM_C24_MCAST_VCC_TYPE:    return g_elan.c24_mcast_vcc_type;
        case PARAM_C25_MCAST_VCC_AVG:     return g_elan.c25_mcast_vcc_avg;
        case PARAM_C26_MCAST_VCC_PEAK:    return g_elan.c26_mcast_vcc_peak;
        case PARAM_C28_CONN_COMPL_TIMER:  return g_elan.c28_conn_compl_timer;
        default:                          return 0;
    }
}

WASM_EXPORT uint32_t elan_fsm_step(uint32_t event, uint32_t status_ok) {
    if (event == ELAN_EVENT_STOP) {
        g_elan.state = ELAN_STATE_SHUTDOWN;
        g_elan.flags &= ~ELAN_MINIPORT_OPERATIONAL;
        return g_elan.state;
    }
    if (event == ELAN_EVENT_RESTART) {
        g_elan.state = ELAN_STATE_INIT;
        g_elan.flags &= ~(ELAN_MINIPORT_OPERATIONAL | ELAN_LECS_MASK);
        g_elan.lecid = 0;
        return g_elan.state;
    }

    switch (g_elan.state) {
        case ELAN_STATE_INIT:
            if (event == ELAN_EVENT_NEW_ATM_ADDRESS && status_ok) {
                if (g_elan.use_lecs) {
                    if (g_elan.discover_lecs) {
                        g_elan.flags = (g_elan.flags & ~ELAN_LECS_MASK) | ELAN_LECS_ILMI;
                        g_elan.state = ELAN_STATE_LECS_CONNECT_ILMI;
                    } else {
                        g_elan.flags = (g_elan.flags & ~ELAN_LECS_MASK) | ELAN_LECS_CFG;
                        g_elan.state = ELAN_STATE_LECS_CONNECT_CFG;
                    }
                } else {
                    g_elan.state = ELAN_STATE_LES_CONNECT;
                }
            }
            break;

        case ELAN_STATE_LECS_CONNECT_ILMI:
            if (event == ELAN_EVENT_GOT_ILMI_LECS_ADDR && !status_ok) {
                g_elan.flags = (g_elan.flags & ~ELAN_LECS_MASK) | ELAN_LECS_WKA;
                g_elan.state = ELAN_STATE_LECS_CONNECT_WKA;
            } else if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_CONFIGURE;
                } else {
                    g_elan.flags = (g_elan.flags & ~ELAN_LECS_MASK) | ELAN_LECS_WKA;
                    g_elan.state = ELAN_STATE_LECS_CONNECT_WKA;
                }
            }
            break;

        case ELAN_STATE_LECS_CONNECT_WKA:
            if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_CONFIGURE;
                } else {
                    g_elan.flags = (g_elan.flags & ~ELAN_LECS_MASK) | ELAN_LECS_PVC;
                    g_elan.state = ELAN_STATE_LECS_CONNECT_PVC;
                }
            }
            break;

        case ELAN_STATE_LECS_CONNECT_PVC:
            if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_CONFIGURE;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            }
            break;

        case ELAN_STATE_LECS_CONNECT_CFG:
            if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_CONFIGURE;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            }
            break;

        case ELAN_STATE_CONFIGURE:
            if (event == ELAN_EVENT_CONFIGURE_RESPONSE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_LES_CONNECT;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            } else if (event == ELAN_EVENT_LECS_CALL_CLOSED) {
                g_elan.state = ELAN_STATE_INIT;
            }
            break;

        case ELAN_STATE_LES_CONNECT:
            if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_JOIN;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            } else if (event == ELAN_EVENT_SAPS_REGISTERED && !status_ok) {
                g_elan.state = ELAN_STATE_INIT;
            }
            break;

        case ELAN_STATE_JOIN:
            if (event == ELAN_EVENT_JOIN_RESPONSE) {
                if (status_ok) {
                    g_elan.state = ELAN_STATE_BUS_CONNECT;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            } else if (event == ELAN_EVENT_LES_CALL_CLOSED) {
                g_elan.state = ELAN_STATE_INIT;
            }
            break;

        case ELAN_STATE_BUS_CONNECT:
            if (event == ELAN_EVENT_SVR_CALL_COMPLETE) {
                if (status_ok) {
                    g_elan.flags |= ELAN_MINIPORT_OPERATIONAL;
                    g_elan.state = ELAN_STATE_OPERATIONAL;
                } else {
                    g_elan.state = ELAN_STATE_INIT;
                }
            } else if (event == ELAN_EVENT_ARP_RESPONSE && !status_ok) {
                g_elan.state = ELAN_STATE_INIT;
            } else if (event == ELAN_EVENT_LES_CALL_CLOSED) {
                g_elan.state = ELAN_STATE_INIT;
            }
            break;

        case ELAN_STATE_OPERATIONAL:
            if (event == ELAN_EVENT_LES_CALL_CLOSED ||
                event == ELAN_EVENT_BUS_CALL_CLOSED) {
                g_elan.flags &= ~ELAN_MINIPORT_OPERATIONAL;
                g_elan.state = ELAN_STATE_INIT;
            }
            break;

        case ELAN_STATE_SHUTDOWN:
        case ELAN_STATE_ALLOCATED:
        default:
            break;
    }

    return g_elan.state;
}

/* --- LANE TLV Parameter Walker (lane10.h & elanpkt.c:1413) --- */

WASM_EXPORT void lane_tlv_walk_init(const uint8_t *buf, uint32_t len, uint32_t num_tlvs) {
    g_tlv.buf = buf;
    g_tlv.len = len;
    g_tlv.pos = 0;
    g_tlv.remaining = num_tlvs;
}

/*
 * Returns:
 *   1          if a TLV was read into out_type, out_len, out_val_offset
 *   0          if no more TLVs remain
 *   0xFFFFFFFF if buffer is truncated or malformed
 */
WASM_EXPORT uint32_t lane_tlv_walk_next(uint32_t *out_type, uint32_t *out_len,
                            uint32_t *out_val_offset) {
    uint32_t type;
    uint32_t vlen;
    if (g_tlv.remaining == 0) {
        return 0;
    }
    if (!g_tlv.buf || g_tlv.pos + 5u > g_tlv.len) {
        return 0xFFFFFFFFu;
    }
    type = read_be32(g_tlv.buf + g_tlv.pos);
    vlen = (uint32_t)g_tlv.buf[g_tlv.pos + 4u];
    if (g_tlv.pos + 5u + vlen > g_tlv.len) {
        return 0xFFFFFFFFu;
    }
    if (out_type) {
        *out_type = type;
    }
    if (out_len) {
        *out_len = vlen;
    }
    if (out_val_offset) {
        *out_val_offset = g_tlv.pos + 5u;
    }
    g_tlv.pos += 5u + vlen;
    g_tlv.remaining--;
    return 1u;
}

WASM_EXPORT uint32_t lane_tlv_encode(uint8_t *out, uint32_t cap, uint32_t type,
                         const uint8_t *val, uint32_t val_len) {
    if (!out || val_len > 255u || 5u + val_len > cap) {
        return 0;
    }
    write_be32(out, type);
    out[4] = (uint8_t)val_len;
    if (val && val_len > 0) {
        lane_copy(out + 5u, val, val_len);
    }
    return 5u + val_len;
}

/*
 * Walk TLVs from a Configure Response and apply LANE_CFG_* parameters
 * using NT 5.1 clamping rules from elanpkt.c:1429-1556.
 * Returns number of recognized TLVs applied.
 */
WASM_EXPORT uint32_t lane_tlv_apply_config(const uint8_t *buf, uint32_t len, uint32_t num_tlvs) {
    uint32_t type;
    uint32_t vlen;
    uint32_t voff;
    uint32_t applied = 0;
    uint32_t rc;
    uint32_t v;

    lane_tlv_walk_init(buf, len, num_tlvs);
    while ((rc = lane_tlv_walk_next(&type, &vlen, &voff)) == 1u) {
        switch (type) {
            case LANE_CFG_CONTROL_TIMEOUT_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C7_MIN || v > LANE_C7_MAX) {
                        v = LANE_C7_DEF;
                    }
                    g_elan.c7_control_timeout = v;
                    applied++;
                }
                break;
            case LANE_CFG_UNK_FRAME_COUNT_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C10_MIN || v > LANE_C10_MAX) {
                        v = LANE_C10_DEF;
                    }
                    g_elan.c10_unk_frame_count = v;
                    applied++;
                }
                break;
            case LANE_CFG_UNK_FRAME_TIME_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C11_MIN || v > LANE_C11_MAX) {
                        v = LANE_C11_DEF;
                    }
                    g_elan.c11_unk_frame_time = v;
                    applied++;
                }
                break;
            case LANE_CFG_VCC_TIMEOUT_BE:
                if (vlen >= 4u) {
                    v = read_be32(buf + voff);
                    if (v < LANE_C12_MIN) {
                        v = LANE_C12_DEF;
                    }
                    g_elan.c12_vcc_timeout = v;
                    applied++;
                }
                break;
            case LANE_CFG_MAX_RETRY_COUNT_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v > LANE_C13_MAX) {
                        v = LANE_C13_DEF;
                    }
                    g_elan.c13_max_retry_count = v;
                    applied++;
                }
                break;
            case LANE_CFG_AGING_TIME_BE:
                if (vlen >= 4u) {
                    v = read_be32(buf + voff);
                    if (v < LANE_C17_MIN || v > LANE_C17_MAX) {
                        v = LANE_C17_DEF;
                    }
                    g_elan.c17_aging_time = v;
                    applied++;
                }
                break;
            case LANE_CFG_FWD_DELAY_TIME_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C18_MIN || v > LANE_C18_MAX) {
                        v = LANE_C18_DEF;
                    }
                    g_elan.c18_fwd_delay_time = v;
                    applied++;
                }
                break;
            case LANE_CFG_ARP_RESP_TIME_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C20_MIN || v > LANE_C20_MAX) {
                        v = LANE_C20_DEF;
                    }
                    g_elan.c20_arp_resp_time = v;
                    applied++;
                }
                break;
            case LANE_CFG_FLUSH_TIMEOUT_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C21_MIN || v > LANE_C21_MAX) {
                        v = LANE_C21_DEF;
                    }
                    g_elan.c21_flush_timeout = v;
                    applied++;
                }
                break;
            case LANE_CFG_PATH_SWITCH_DELAY_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C22_MIN || v > LANE_C22_MAX) {
                        v = LANE_C22_DEF;
                    }
                    g_elan.c22_path_switch_delay = v;
                    applied++;
                }
                break;
            case LANE_CFG_LOCAL_SEGMENT_ID_BE:
                if (vlen >= 2u) {
                    g_elan.c23_local_segment_id = (uint32_t)read_be16(buf + voff);
                    applied++;
                }
                break;
            case LANE_CFG_MCAST_VCC_TYPE_BE:
                if (vlen >= 2u) {
                    g_elan.c24_mcast_vcc_type = (uint32_t)read_be16(buf + voff);
                    applied++;
                }
                break;
            case LANE_CFG_MCAST_VCC_AVG_BE:
                if (vlen >= 4u) {
                    g_elan.c25_mcast_vcc_avg = read_be32(buf + voff);
                    applied++;
                }
                break;
            case LANE_CFG_MCAST_VCC_PEAK_BE:
                if (vlen >= 4u) {
                    g_elan.c26_mcast_vcc_peak = read_be32(buf + voff);
                    applied++;
                }
                break;
            case LANE_CFG_CONN_COMPL_TIMER_BE:
                if (vlen >= 2u) {
                    v = (uint32_t)read_be16(buf + voff);
                    if (v < LANE_C28_MIN || v > LANE_C28_MAX) {
                        v = LANE_C28_DEF;
                    }
                    g_elan.c28_conn_compl_timer = v;
                    applied++;
                }
                break;
            default:
                break;
        }
    }
    return applied;
}
