/*
 * nt51-nwlnknb.c - Windows XP SP1 NWLink NetBIOS Driver (nwlnknb.sys)
 * Freestanding C->WASM port of NBIPX connectionless & session framing,
 * NetBIOS 16-byte name normalization, NetBIOS Name Cache, session FSM,
 * and NCB command / return-code classifiers.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/nwlink/inc/isnnb.h   - NB_SOCKET (0x5504), NB_NETBIOS_NAME_SIZE (16),
 *                              NB_NAME_FRAME, NB_SESSION, NB_SESSION_INIT,
 *                              NB_CMD_*, NB_NAME_*, NB_CONTROL_*, LONG_TIMER_DELTA
 *   net/nwlink/nb/nbitypes.h - CONNECTION_STATE_*, NETBIOS_CACHE,
 *                              NB_NETBIOS_CACHE_TABLE_LARGE/SMALL
 *   net/nwlink/nb/frame.c    - NbiSendNameFrame (packet_type 0x14/0x04,
 *                              DataStreamType2 quirk for NB_CMD_NAME_IN_USE),
 *                              NbiSendSessionInitialize
 *   net/nwlink/nb/cache.c    - InsertInNetbiosCacheTable hash,
 *                              FlushOldFromNetbiosCacheTable age check
 *   net/nwlink/nb/timer.c    - 600000 / LONG_TIMER_DELTA default cache age limit
 *   net/nwlink/nb/session.c  - NB_CMD_SESSION_DATA / END / END_ACK framing
 *   public/sdk/inc/nb30.h    - NCB command codes & NRC_* return codes
 *
 * ABI rules:
 *   - All exported integer parameters use uint32_t to avoid wasm32 signext i8.
 *   - Static global storage avoids 64 KiB wasm32 stack limit.
 *   - Byte loops replace struct assignment/zeroing to avoid memcpy/memset imports.
 *   - No 64-bit multiplies (avoids __multi3).
 *   - Plain ASCII only.
 */

typedef unsigned char  uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int   uint32_t;
typedef int            int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 isnnb.h constants                                           */
/* ------------------------------------------------------------------ */

#define NB_SOCKET                  0x5504u
#define NB_NETBIOS_NAME_SIZE       16u
#define NB_IPX_HEADER_SIZE         30u
#define NB_IPX_NET_ID_SIZE         4u
#define NB_IPX_NODE_SIZE           6u
#define NB_MAX_ROUTING_NETS        8u
#define NB_ROUTING_INFO_SIZE       32u   /* 8 * 4-byte traversed network IDs */
#define NB_NAME_FRAME_SIZE         50u   /* 32B RoutingInfo + 1 + 1 + 16B Name */
#define NB_CL_HEADER_SIZE          (NB_IPX_HEADER_SIZE + NB_NAME_FRAME_SIZE) /* 80 */
#define NB_SESSION_HDR_SIZE        18u   /* NB_SESSION */
#define NB_FULL_SESSION_HDR_SIZE   (NB_IPX_HEADER_SIZE + NB_SESSION_HDR_SIZE) /* 48 */
#define NB_MAX_PACKET_TYPE_CL      0x14u /* IPX Type 20: NetBIOS propagation */
#define NB_PACKET_TYPE_DIRECT      0x04u /* IPX Type 4: Packet Exchange */
#define NB_IPX_NO_CHECKSUM         0xFFFFu

/* DataStreamType (isnnb.h) */
#define NB_CMD_FIND_NAME           0x01u
#define NB_CMD_NAME_RECOGNIZED     0x02u
#define NB_CMD_ADD_NAME            0x03u
#define NB_CMD_NAME_IN_USE         0x04u
#define NB_CMD_DELETE_NAME         0x05u
#define NB_CMD_SESSION_DATA        0x06u
#define NB_CMD_SESSION_END         0x07u
#define NB_CMD_SESSION_END_ACK     0x08u
#define NB_CMD_STATUS_QUERY        0x09u
#define NB_CMD_STATUS_RESPONSE     0x0Au
#define NB_CMD_DATAGRAM            0x0Bu
#define NB_CMD_BROADCAST_DATAGRAM  0x0Cu

/* NameTypeFlag (isnnb.h) */
#define NB_NAME_UNIQUE             0x00u
#define NB_NAME_GROUP              0x80u
#define NB_NAME_USED               0x40u
#define NB_NAME_REGISTERED         0x04u
#define NB_NAME_DUPLICATED         0x02u
#define NB_NAME_DEREGISTERED       0x01u

/* ConnectionControlFlag (isnnb.h) */
#define NB_CONTROL_SYSTEM          0x80u
#define NB_CONTROL_SEND_ACK        0x40u
#define NB_CONTROL_ATTENTION       0x20u
#define NB_CONTROL_EOM             0x10u
#define NB_CONTROL_RESEND          0x08u
#define NB_CONTROL_NEW_NB          0x01u

/* ------------------------------------------------------------------ */
/* Cache constants (nbitypes.h, cache.c, timer.c)                     */
/* ------------------------------------------------------------------ */

#define NB_CACHE_MAX_ENTRIES       32u
#define LONG_TIMER_DELTA           2000u
#define NB_CACHE_DEFAULT_TTL       (600000u / LONG_TIMER_DELTA) /* 300 ticks */

/* ------------------------------------------------------------------ */
/* Session FSM states                                                 */
/* ------------------------------------------------------------------ */

#define NB_SESS_IDLE               0u
#define NB_SESS_CONNECTING         1u
#define NB_SESS_CONNECTED          2u
#define NB_SESS_DISCONNECTING      3u
#define NB_SESS_ABORTED            4u
#define NB_MAX_SESSIONS            16u

/* NT 5.1 nbitypes.h CONNECTION_STATE_* values */
#define CONNECTION_STATE_INACTIVE   1u
#define CONNECTION_STATE_CONNECTING 2u
#define CONNECTION_STATE_LISTENING  3u
#define CONNECTION_STATE_ACTIVE     4u
#define CONNECTION_STATE_DISCONNECT 5u
#define CONNECTION_STATE_CLOSING    6u

/* Session FSM events */
#define NB_EV_CALL                 1u
#define NB_EV_LISTEN               2u
#define NB_EV_ACCEPT               3u
#define NB_EV_TIMEOUT              4u
#define NB_EV_HANGUP               5u
#define NB_EV_REMOTE_END           6u
#define NB_EV_END_ACK              7u
#define NB_EV_ABORT                8u
#define NB_EV_RESET                9u

/* ------------------------------------------------------------------ */
/* NCB command codes (public/sdk/inc/nb30.h)                          */
/* ------------------------------------------------------------------ */

#define NCBCALL                    0x10u
#define NCBLISTEN                  0x11u
#define NCBHANGUP                  0x12u
#define NCBSEND                    0x14u
#define NCBRECV                    0x15u
#define NCBRECVANY                 0x16u
#define NCBCHAINSEND               0x17u
#define NCBDGSEND                  0x20u
#define NCBDGRECV                  0x21u
#define NCBDGSENDBC                0x22u
#define NCBDGRECVBC                0x23u
#define NCBADDNAME                 0x30u
#define NCBDELNAME                 0x31u
#define NCBRESET                   0x32u
#define NCBASTAT                   0x33u
#define NCBSSTAT                   0x34u
#define NCBCANCEL                  0x35u
#define NCBADDGRNAME               0x36u
#define NCBENUM                    0x37u
#define NCBUNLINK                  0x70u
#define NCBSENDNA                  0x71u
#define NCBCHAINSENDNA             0x72u
#define NCBLANSTALERT              0x73u
#define NCBACTION                  0x77u
#define NCBFINDNAME                0x78u
#define NCBTRACE                   0x79u
#define NCB_ASYNCH                 0x80u

/* NCB command category flags */
#define NB_CAT_INVALID             0x00u
#define NB_CAT_SESSION             0x01u
#define NB_CAT_DATAGRAM            0x02u
#define NB_CAT_NAME                0x04u
#define NB_CAT_ADAPTER             0x08u
#define NB_CAT_ASYNC               0x80u

/* ------------------------------------------------------------------ */
/* NCB return codes (public/sdk/inc/nb30.h)                           */
/* ------------------------------------------------------------------ */

#define NRC_GOODRET                0x00u
#define NRC_BUFLEN                 0x01u
#define NRC_ILLCMD                 0x03u
#define NRC_CMDTMO                 0x05u
#define NRC_INCOMP                 0x06u
#define NRC_BADDR                  0x07u
#define NRC_SNUMOUT                0x08u
#define NRC_NORES                  0x09u
#define NRC_SCLOSED                0x0Au
#define NRC_CMDCAN                 0x0Bu
#define NRC_DUPNAME                0x0Du
#define NRC_NAMTFUL                0x0Eu
#define NRC_ACTSES                 0x0Fu
#define NRC_LOCTFUL                0x11u
#define NRC_REMTFUL                0x12u
#define NRC_ILLNN                  0x13u
#define NRC_NOCALL                 0x14u
#define NRC_NOWILD                 0x15u
#define NRC_INUSE                  0x16u
#define NRC_NAMERR                 0x17u
#define NRC_SABORT                 0x18u
#define NRC_NAMCONF                0x19u
#define NRC_IFBUSY                 0x21u
#define NRC_TOOMANY                0x22u
#define NRC_BRIDGE                 0x23u
#define NRC_CANOCCR                0x24u
#define NRC_CANCEL                 0x26u
#define NRC_DUPENV                 0x30u
#define NRC_ENVNOTDEF              0x34u
#define NRC_OSRESNOTAV             0x35u
#define NRC_MAXAPPS                0x36u
#define NRC_NOSAPS                 0x37u
#define NRC_NORESOURCES            0x38u
#define NRC_INVADDRESS             0x39u
#define NRC_INVDDID                0x3Bu
#define NRC_LOCKFAIL               0x3Cu
#define NRC_OPENERR                0x3Fu
#define NRC_SYSTEM                 0x40u
#define NRC_PENDING                0xFFu

/* Return-code classification buckets */
#define NB_RC_OK                   0u
#define NB_RC_PENDING              1u
#define NB_RC_RESOURCE             2u
#define NB_RC_TIMEOUT              3u
#define NB_RC_SESSION_CLOSED       4u
#define NB_RC_NAME_ERROR           5u
#define NB_RC_ARG_ERROR            6u
#define NB_RC_ABORT                7u
#define NB_RC_OTHER                8u

/* Name classification bitmask */
#define NB_NAME_CLS_UNIQUE         0x01u
#define NB_NAME_CLS_GROUP          0x02u
#define NB_NAME_CLS_WILDCARD       0x04u
#define NB_NAME_CLS_BROADCAST      0x08u
#define NB_NAME_CLS_EMPTY          0x10u

/* Error codes */
#define NB_ERR_NULL                (-1)
#define NB_ERR_LEN                 (-2)
#define NB_ERR_ARG                 (-3)
#define NB_ERR_FULL                (-4)
#define NB_ERR_STATE               (-5)
#define NB_ERR_NOT_FOUND           (-6)

/* Work buffer size for JS callers */
#define NB_WORK_BUF_SIZE           512u

/* ------------------------------------------------------------------ */
/* Static storage                                                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t  name[NB_NETBIOS_NAME_SIZE];
    uint8_t  net[NB_IPX_NET_ID_SIZE];
    uint8_t  node[NB_IPX_NODE_SIZE];
    uint8_t  valid;
    uint8_t  is_unique;
    uint32_t timestamp;
    uint32_t ttl;
} nb_cache_entry_t;

typedef struct {
    uint8_t  valid;
    uint8_t  state;
    uint16_t local_conn_id;
    uint16_t remote_conn_id;
    uint16_t send_seq;
    uint16_t recv_seq;
    uint8_t  remote_name[NB_NETBIOS_NAME_SIZE];
    uint32_t last_error;
} nb_session_t;

static nb_cache_entry_t g_cache[NB_CACHE_MAX_ENTRIES];
static uint32_t         g_default_ttl = NB_CACHE_DEFAULT_TTL;
static nb_session_t     g_sessions[NB_MAX_SESSIONS];
static uint8_t          g_work_buf[NB_WORK_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Internal helpers (no libc imports)                                 */
/* ------------------------------------------------------------------ */

static void nb_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void nb_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t nb_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static void nb_put_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t nb_get_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void nb_put_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t nb_get_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void nb_put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t nb_get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static uint8_t nb_toupper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static int32_t nb_cache_find_slot(const uint8_t *name) {
    uint32_t i;
    for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].valid && nb_eq(g_cache[i].name, name, NB_NETBIOS_NAME_SIZE)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static uint32_t nb_cache_is_expired(const nb_cache_entry_t *e, uint32_t now_ts) {
    if (e->ttl == 0u) {
        return 0u; /* non-expiring entry */
    }
    /* Unsigned subtraction handles wraparound, matching cache.c */
    return ((now_ts - e->timestamp) >= e->ttl) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Utility & work buffer exports                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_get_work_buf(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT uint32_t nb_get_work_buf_size(void) {
    return NB_WORK_BUF_SIZE;
}

WASM_EXPORT uint32_t nb_get_socket(void) {
    return NB_SOCKET;
}

WASM_EXPORT void nb_reset_all(void) {
    uint32_t i;
    for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
        nb_zero(g_cache[i].name, NB_NETBIOS_NAME_SIZE);
        nb_zero(g_cache[i].net, NB_IPX_NET_ID_SIZE);
        nb_zero(g_cache[i].node, NB_IPX_NODE_SIZE);
        g_cache[i].valid = 0u;
        g_cache[i].is_unique = 0u;
        g_cache[i].timestamp = 0u;
        g_cache[i].ttl = 0u;
    }
    g_default_ttl = NB_CACHE_DEFAULT_TTL;
    for (i = 0u; i < NB_MAX_SESSIONS; i++) {
        g_sessions[i].valid = 0u;
        g_sessions[i].state = NB_SESS_IDLE;
        g_sessions[i].local_conn_id = 0u;
        g_sessions[i].remote_conn_id = 0u;
        g_sessions[i].send_seq = 0u;
        g_sessions[i].recv_seq = 0u;
        nb_zero(g_sessions[i].remote_name, NB_NETBIOS_NAME_SIZE);
        g_sessions[i].last_error = NRC_GOODRET;
    }
    nb_zero(g_work_buf, NB_WORK_BUF_SIZE);
}

/* ------------------------------------------------------------------ */
/* NBIPX Connectionless Header encode/decode (isnnb.h / frame.c)      */
/* Layout (80 bytes):                                                 */
/*   [0..1]   Checksum (0xFFFF)                                       */
/*   [2..3]   PacketLength (BE, 80 + payload_len)                     */
/*   [4]      TransportControl (hop_count)                            */
/*   [5]      PacketType (default 0x14 propagated, 0x04 direct)       */
/*   [6..17]  Destination IPX address (net 4B, node 6B, socket 2B)    */
/*   [18..29] Source IPX address (net 4B, node 6B, socket 2B)         */
/*   [30..61] RoutingInfo[32] (up to 8x 4-byte traversed net IDs)     */
/*            [30] ConnectionControlFlag, [31] DataStreamType         */
/*   [62]     NameTypeFlag                                            */
/*   [63]     DataStreamType2 (frame.c: NB_CMD_NAME_IN_USE->ADD_NAME) */
/*   [64..79] NetBIOS Name[16]                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t nb_encode_cl_header(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t packet_type,
    uint32_t hop_count,
    uint32_t data_stream_type,
    uint32_t name_type_flag,
    uint32_t name_ptr,
    uint32_t net_ids_ptr,
    uint32_t net_id_count,
    uint32_t payload_len
) {
    uint8_t *buf;
    const uint8_t *name;
    const uint8_t *nets;
    uint32_t total_len;
    uint32_t ds2;
    uint32_t i;

    if (buf_ptr == 0u || name_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_CL_HEADER_SIZE) {
        return NB_ERR_LEN;
    }
    if (net_id_count > NB_MAX_ROUTING_NETS) {
        return NB_ERR_ARG;
    }
    if (net_id_count > 0u && net_ids_ptr == 0u) {
        return NB_ERR_NULL;
    }

    buf = (uint8_t *)(uintptr_t)buf_ptr;
    name = (const uint8_t *)(uintptr_t)name_ptr;
    nb_zero(buf, NB_CL_HEADER_SIZE);

    total_len = NB_CL_HEADER_SIZE + (payload_len & 0xFFFFu);
    nb_put_be16(&buf[0], NB_IPX_NO_CHECKSUM);
    nb_put_be16(&buf[2], total_len);
    buf[4] = (uint8_t)(hop_count & 0xFFu);
    buf[5] = (uint8_t)(packet_type & 0xFFu);

    /* Default destination/source sockets to NB_SOCKET (0x5504) */
    nb_put_be16(&buf[16], NB_SOCKET);
    nb_put_be16(&buf[28], NB_SOCKET);

    /* Copy up to 8 traversed 4-byte network IDs into RoutingInfo[32] */
    if (net_id_count > 0u) {
        nets = (const uint8_t *)(uintptr_t)net_ids_ptr;
        for (i = 0u; i < net_id_count * NB_IPX_NET_ID_SIZE; i++) {
            buf[30u + i] = nets[i];
        }
    } else {
        /* Pure name frame control header when no routing net IDs present */
        buf[30] = 0x00u;
        buf[31] = (uint8_t)(data_stream_type & 0xFFu);
    }

    /* frame.c: DataStreamType2 matches DataStreamType except NAME_IN_USE -> ADD_NAME */
    ds2 = ((data_stream_type & 0xFFu) != NB_CMD_NAME_IN_USE)
        ? (data_stream_type & 0xFFu)
        : NB_CMD_ADD_NAME;

    buf[62] = (uint8_t)(name_type_flag & 0xFFu);
    buf[63] = (uint8_t)ds2;
    nb_copy(&buf[64], name, NB_NETBIOS_NAME_SIZE);

    return (int32_t)NB_CL_HEADER_SIZE;
}

/*
 * out_meta_ptr (uint32_t[6]):
 *   [0] packet_type
 *   [1] hop_count
 *   [2] packet_length
 *   [3] name_type_flag
 *   [4] data_stream_type2
 *   [5] net_id_count (non-zero 4B entries in RoutingInfo[32])
 * out_name_ptr: optional 16-byte buffer
 * out_net_ids_ptr: optional 32-byte buffer
 */
WASM_EXPORT int32_t nb_decode_cl_header(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t out_meta_ptr,
    uint32_t out_name_ptr,
    uint32_t out_net_ids_ptr
) {
    const uint8_t *buf;
    uint32_t *meta;
    uint32_t count = 0u;
    uint32_t i;

    if (buf_ptr == 0u || out_meta_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_CL_HEADER_SIZE) {
        return NB_ERR_LEN;
    }

    buf = (const uint8_t *)(uintptr_t)buf_ptr;
    meta = (uint32_t *)(uintptr_t)out_meta_ptr;

    for (i = 0u; i < NB_MAX_ROUTING_NETS; i++) {
        uint32_t net_id = nb_get_be32(&buf[30u + i * NB_IPX_NET_ID_SIZE]);
        if (net_id != 0u) {
            count++;
        } else {
            break;
        }
    }

    meta[0] = (uint32_t)buf[5];         /* packet_type */
    meta[1] = (uint32_t)buf[4];         /* hop_count */
    meta[2] = nb_get_be16(&buf[2]);     /* packet_length */
    meta[3] = (uint32_t)buf[62];        /* name_type_flag */
    meta[4] = (uint32_t)buf[63];        /* data_stream_type2 */
    meta[5] = count;

    if (out_name_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_name_ptr, &buf[64], NB_NETBIOS_NAME_SIZE);
    }
    if (out_net_ids_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_net_ids_ptr, &buf[30], NB_ROUTING_INFO_SIZE);
    }

    return (int32_t)count;
}

WASM_EXPORT int32_t nb_cl_append_net_id(uint32_t buf_ptr, uint32_t buf_len, uint32_t net_id_be) {
    uint8_t *buf;
    uint32_t i;

    if (buf_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_CL_HEADER_SIZE) {
        return NB_ERR_LEN;
    }
    if (net_id_be == 0u) {
        return NB_ERR_ARG;
    }

    buf = (uint8_t *)(uintptr_t)buf_ptr;
    for (i = 0u; i < NB_MAX_ROUTING_NETS; i++) {
        uint32_t cur = nb_get_be32(&buf[30u + i * NB_IPX_NET_ID_SIZE]);
        if (cur == 0u) {
            nb_put_be32(&buf[30u + i * NB_IPX_NET_ID_SIZE], net_id_be);
            buf[4] = (uint8_t)((buf[4] + 1u) & 0xFFu);
            return (int32_t)(i + 1u);
        }
        if (cur == net_id_be) {
            return NB_ERR_ARG; /* loop detected: already traversed */
        }
    }
    return NB_ERR_FULL;
}

WASM_EXPORT int32_t nb_cl_has_net_id(uint32_t buf_ptr, uint32_t buf_len, uint32_t net_id_be) {
    const uint8_t *buf;
    uint32_t i;

    if (buf_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_CL_HEADER_SIZE) {
        return NB_ERR_LEN;
    }
    buf = (const uint8_t *)(uintptr_t)buf_ptr;
    for (i = 0u; i < NB_MAX_ROUTING_NETS; i++) {
        if (nb_get_be32(&buf[30u + i * NB_IPX_NET_ID_SIZE]) == net_id_be) {
            return 1;
        }
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* NBIPX Session Header encode/decode (isnnb.h / frame.c / session.c) */
/* Layout (48 bytes):                                                 */
/*   [0..29]  IPX header (30 bytes)                                   */
/*   [30]     ConnectionControlFlag                                   */
/*   [31]     DataStreamType                                          */
/*   [32..33] SourceConnectionId (LE)                                 */
/*   [34..35] DestConnectionId (LE)                                   */
/*   [36..37] SendSequence (LE)                                       */
/*   [38..39] TotalDataLength (LE)                                    */
/*   [40..41] Offset (LE)                                             */
/*   [42..43] DataLength (LE)                                         */
/*   [44..45] ReceiveSequence (LE)                                    */
/*   [46..47] ReceiveSequenceMax / BytesReceived (LE)                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t nb_encode_session_header(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t packet_type,
    uint32_t hop_count,
    uint32_t ctrl_flags,
    uint32_t data_stream_type,
    uint32_t src_conn_id,
    uint32_t dst_conn_id,
    uint32_t send_seq,
    uint32_t total_len,
    uint32_t offset,
    uint32_t data_len,
    uint32_t recv_seq,
    uint32_t recv_seq_max
) {
    uint8_t *buf;
    uint32_t ipx_len;

    if (buf_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_FULL_SESSION_HDR_SIZE) {
        return NB_ERR_LEN;
    }

    buf = (uint8_t *)(uintptr_t)buf_ptr;
    nb_zero(buf, NB_FULL_SESSION_HDR_SIZE);

    ipx_len = NB_FULL_SESSION_HDR_SIZE + (data_len & 0xFFFFu);
    nb_put_be16(&buf[0], NB_IPX_NO_CHECKSUM);
    nb_put_be16(&buf[2], ipx_len);
    buf[4] = (uint8_t)(hop_count & 0xFFu);
    buf[5] = (uint8_t)(packet_type & 0xFFu);
    nb_put_be16(&buf[16], NB_SOCKET);
    nb_put_be16(&buf[28], NB_SOCKET);

    buf[30] = (uint8_t)(ctrl_flags & 0xFFu);
    buf[31] = (uint8_t)(data_stream_type & 0xFFu);
    nb_put_le16(&buf[32], src_conn_id);
    nb_put_le16(&buf[34], dst_conn_id);
    nb_put_le16(&buf[36], send_seq);
    nb_put_le16(&buf[38], total_len);
    nb_put_le16(&buf[40], offset);
    nb_put_le16(&buf[42], data_len);
    nb_put_le16(&buf[44], recv_seq);
    nb_put_le16(&buf[46], recv_seq_max);

    return (int32_t)NB_FULL_SESSION_HDR_SIZE;
}

/*
 * out_fields_ptr (uint32_t[12]):
 *   [0] packet_type      [1] hop_count        [2] ctrl_flags
 *   [3] data_stream_type [4] src_conn_id      [5] dst_conn_id
 *   [6] send_seq         [7] total_len        [8] offset
 *   [9] data_len         [10] recv_seq        [11] recv_seq_max
 */
WASM_EXPORT int32_t nb_decode_session_header(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t out_fields_ptr
) {
    const uint8_t *buf;
    uint32_t *out;

    if (buf_ptr == 0u || out_fields_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (buf_len < NB_FULL_SESSION_HDR_SIZE) {
        return NB_ERR_LEN;
    }

    buf = (const uint8_t *)(uintptr_t)buf_ptr;
    out = (uint32_t *)(uintptr_t)out_fields_ptr;

    out[0]  = (uint32_t)buf[5];
    out[1]  = (uint32_t)buf[4];
    out[2]  = (uint32_t)buf[30];
    out[3]  = (uint32_t)buf[31];
    out[4]  = nb_get_le16(&buf[32]);
    out[5]  = nb_get_le16(&buf[34]);
    out[6]  = nb_get_le16(&buf[36]);
    out[7]  = nb_get_le16(&buf[38]);
    out[8]  = nb_get_le16(&buf[40]);
    out[9]  = nb_get_le16(&buf[42]);
    out[10] = nb_get_le16(&buf[44]);
    out[11] = nb_get_le16(&buf[46]);

    return 1;
}

/* ------------------------------------------------------------------ */
/* NetBIOS 16-byte name normalization & classification                */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t nb_name_normalize(
    uint32_t in_ptr,
    uint32_t in_len,
    uint32_t suffix,
    uint32_t out_ptr
) {
    const uint8_t *in;
    uint8_t *out;
    uint32_t copy_len;
    uint32_t i;

    if (out_ptr == 0u) {
        return NB_ERR_NULL;
    }
    if (in_len > 0u && in_ptr == 0u) {
        return NB_ERR_NULL;
    }

    in = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;

    copy_len = in_len;
    if (copy_len > 15u) {
        copy_len = 15u;
    }

    for (i = 0u; i < copy_len; i++) {
        out[i] = nb_toupper(in[i]);
    }
    for (i = copy_len; i < 15u; i++) {
        out[i] = (uint8_t)' ';
    }
    out[15] = (uint8_t)(suffix & 0xFFu);
    return (int32_t)NB_NETBIOS_NAME_SIZE;
}

WASM_EXPORT uint32_t nb_name_equal(uint32_t a_ptr, uint32_t b_ptr) {
    if (a_ptr == 0u || b_ptr == 0u) {
        return 0u;
    }
    return nb_eq(
        (const uint8_t *)(uintptr_t)a_ptr,
        (const uint8_t *)(uintptr_t)b_ptr,
        NB_NETBIOS_NAME_SIZE
    );
}

WASM_EXPORT uint32_t nb_name_is_group(uint32_t name_type_flag) {
    return ((name_type_flag & NB_NAME_GROUP) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t nb_name_classify(uint32_t name_ptr, uint32_t name_type_flag) {
    const uint8_t *name;
    uint32_t cls = 0u;
    uint32_t all_space = 1u;
    uint32_t i;

    if ((name_type_flag & NB_NAME_GROUP) != 0u) {
        cls |= NB_NAME_CLS_GROUP;
    } else {
        cls |= NB_NAME_CLS_UNIQUE;
    }

    if (name_ptr == 0u) {
        return cls | NB_NAME_CLS_EMPTY;
    }

    name = (const uint8_t *)(uintptr_t)name_ptr;
    if (name[0] == (uint8_t)'*') {
        cls |= NB_NAME_CLS_WILDCARD;
        /* NetbiosBroadcastName starts with '*' followed by zeroes or spaces */
        if (name[1] == 0u || name[1] == (uint8_t)' ') {
            uint32_t bcast = 1u;
            for (i = 1u; i < 15u; i++) {
                if (name[i] != 0u && name[i] != (uint8_t)' ') {
                    bcast = 0u;
                    break;
                }
            }
            if (bcast) {
                cls |= NB_NAME_CLS_BROADCAST;
            }
        }
    }

    for (i = 0u; i < 15u; i++) {
        if (name[i] != (uint8_t)' ' && name[i] != 0u) {
            all_space = 0u;
            break;
        }
    }
    if (all_space) {
        cls |= NB_NAME_CLS_EMPTY;
    }

    return cls;
}

/* cache.c: HashIndex = (((name[0] & 0x0f) << 4) + (name[1] & 0x0f)) % max_hash_index */
WASM_EXPORT uint32_t nb_name_hash(uint32_t name_ptr, uint32_t max_hash_index) {
    const uint8_t *name;
    uint32_t h;
    if (name_ptr == 0u || max_hash_index == 0u) {
        return 0u;
    }
    name = (const uint8_t *)(uintptr_t)name_ptr;
    h = (((uint32_t)name[0] & 0x0Fu) << 4) + ((uint32_t)name[1] & 0x0Fu);
    return h % max_hash_index;
}

/* ------------------------------------------------------------------ */
/* NetBIOS Name Cache (32 static entries)                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_cache_init(uint32_t default_ttl) {
    uint32_t i;
    for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
        g_cache[i].valid = 0u;
        g_cache[i].is_unique = 0u;
        g_cache[i].timestamp = 0u;
        g_cache[i].ttl = 0u;
        nb_zero(g_cache[i].name, NB_NETBIOS_NAME_SIZE);
        nb_zero(g_cache[i].net, NB_IPX_NET_ID_SIZE);
        nb_zero(g_cache[i].node, NB_IPX_NODE_SIZE);
    }
    g_default_ttl = (default_ttl == 0u) ? NB_CACHE_DEFAULT_TTL : default_ttl;
    return NB_CACHE_MAX_ENTRIES;
}

WASM_EXPORT int32_t nb_cache_add(
    uint32_t name_ptr,
    uint32_t net_ptr,
    uint32_t node_ptr,
    uint32_t is_unique,
    uint32_t now_ts,
    uint32_t ttl
) {
    const uint8_t *name;
    int32_t idx;
    uint32_t i;
    uint32_t oldest_idx = 0u;
    uint32_t max_age = 0u;

    if (name_ptr == 0u || net_ptr == 0u || node_ptr == 0u) {
        return NB_ERR_NULL;
    }

    name = (const uint8_t *)(uintptr_t)name_ptr;
    idx = nb_cache_find_slot(name);
    if (idx >= 0) {
        /* Update existing entry in place */
        i = (uint32_t)idx;
    } else {
        /* Find free slot */
        idx = -1;
        for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
            if (!g_cache[i].valid) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx >= 0) {
            i = (uint32_t)idx;
        } else {
            /* Evict oldest entry, matching cache.c InsertInNetbiosCacheTable */
            for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
                uint32_t age = now_ts - g_cache[i].timestamp;
                if (i == 0u || age > max_age) {
                    max_age = age;
                    oldest_idx = i;
                }
            }
            i = oldest_idx;
        }
    }

    nb_copy(g_cache[i].name, name, NB_NETBIOS_NAME_SIZE);
    nb_copy(g_cache[i].net, (const uint8_t *)(uintptr_t)net_ptr, NB_IPX_NET_ID_SIZE);
    nb_copy(g_cache[i].node, (const uint8_t *)(uintptr_t)node_ptr, NB_IPX_NODE_SIZE);
    g_cache[i].valid = 1u;
    g_cache[i].is_unique = is_unique ? 1u : 0u;
    g_cache[i].timestamp = now_ts;
    g_cache[i].ttl = (ttl == 0u) ? g_default_ttl : ttl;

    return (int32_t)i;
}

WASM_EXPORT int32_t nb_cache_lookup(
    uint32_t name_ptr,
    uint32_t now_ts,
    uint32_t out_net_ptr,
    uint32_t out_node_ptr
) {
    int32_t idx;
    uint32_t i;

    if (name_ptr == 0u) {
        return NB_ERR_NULL;
    }

    idx = nb_cache_find_slot((const uint8_t *)(uintptr_t)name_ptr);
    if (idx < 0) {
        return NB_ERR_NOT_FOUND;
    }

    i = (uint32_t)idx;
    if (nb_cache_is_expired(&g_cache[i], now_ts)) {
        g_cache[i].valid = 0u;
        return NB_ERR_NOT_FOUND;
    }

    if (out_net_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_net_ptr, g_cache[i].net, NB_IPX_NET_ID_SIZE);
    }
    if (out_node_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_node_ptr, g_cache[i].node, NB_IPX_NODE_SIZE);
    }
    return idx;
}

WASM_EXPORT int32_t nb_cache_update(
    uint32_t name_ptr,
    uint32_t net_ptr,
    uint32_t node_ptr,
    uint32_t is_unique,
    uint32_t now_ts,
    uint32_t ttl
) {
    int32_t idx;
    uint32_t i;

    if (name_ptr == 0u || net_ptr == 0u || node_ptr == 0u) {
        return NB_ERR_NULL;
    }

    idx = nb_cache_find_slot((const uint8_t *)(uintptr_t)name_ptr);
    if (idx < 0) {
        return NB_ERR_NOT_FOUND;
    }

    i = (uint32_t)idx;
    nb_copy(g_cache[i].net, (const uint8_t *)(uintptr_t)net_ptr, NB_IPX_NET_ID_SIZE);
    nb_copy(g_cache[i].node, (const uint8_t *)(uintptr_t)node_ptr, NB_IPX_NODE_SIZE);
    g_cache[i].is_unique = is_unique ? 1u : 0u;
    g_cache[i].timestamp = now_ts;
    g_cache[i].ttl = (ttl == 0u) ? g_default_ttl : ttl;
    return idx;
}

WASM_EXPORT uint32_t nb_cache_delete(uint32_t name_ptr) {
    int32_t idx;
    if (name_ptr == 0u) {
        return 0u;
    }
    idx = nb_cache_find_slot((const uint8_t *)(uintptr_t)name_ptr);
    if (idx < 0) {
        return 0u;
    }
    g_cache[(uint32_t)idx].valid = 0u;
    return 1u;
}

WASM_EXPORT uint32_t nb_cache_expire(uint32_t now_ts) {
    uint32_t removed = 0u;
    uint32_t i;
    for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].valid && nb_cache_is_expired(&g_cache[i], now_ts)) {
            g_cache[i].valid = 0u;
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT uint32_t nb_cache_count(void) {
    uint32_t count = 0u;
    uint32_t i;
    for (i = 0u; i < NB_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].valid) {
            count++;
        }
    }
    return count;
}

/* out_meta_ptr (uint32_t[3]): [0] is_unique, [1] timestamp, [2] ttl */
WASM_EXPORT uint32_t nb_cache_get_entry(
    uint32_t idx,
    uint32_t out_name_ptr,
    uint32_t out_net_ptr,
    uint32_t out_node_ptr,
    uint32_t out_meta_ptr
) {
    if (idx >= NB_CACHE_MAX_ENTRIES || !g_cache[idx].valid) {
        return 0u;
    }
    if (out_name_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_name_ptr, g_cache[idx].name, NB_NETBIOS_NAME_SIZE);
    }
    if (out_net_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_net_ptr, g_cache[idx].net, NB_IPX_NET_ID_SIZE);
    }
    if (out_node_ptr != 0u) {
        nb_copy((uint8_t *)(uintptr_t)out_node_ptr, g_cache[idx].node, NB_IPX_NODE_SIZE);
    }
    if (out_meta_ptr != 0u) {
        uint32_t *m = (uint32_t *)(uintptr_t)out_meta_ptr;
        m[0] = (uint32_t)g_cache[idx].is_unique;
        m[1] = g_cache[idx].timestamp;
        m[2] = g_cache[idx].ttl;
    }
    return 1u;
}

/* ------------------------------------------------------------------ */
/* NetBIOS Session State Machine (16 static slots)                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_session_to_nt_state(uint32_t state) {
    switch (state) {
    case NB_SESS_IDLE:          return CONNECTION_STATE_INACTIVE;
    case NB_SESS_CONNECTING:    return CONNECTION_STATE_CONNECTING;
    case NB_SESS_CONNECTED:     return CONNECTION_STATE_ACTIVE;
    case NB_SESS_DISCONNECTING: return CONNECTION_STATE_DISCONNECT;
    case NB_SESS_ABORTED:       return CONNECTION_STATE_CLOSING;
    default:                    return 0u;
    }
}

WASM_EXPORT int32_t nb_session_alloc(uint32_t local_conn_id, uint32_t remote_name_ptr) {
    uint32_t i;
    for (i = 0u; i < NB_MAX_SESSIONS; i++) {
        if (!g_sessions[i].valid) {
            g_sessions[i].valid = 1u;
            g_sessions[i].state = NB_SESS_IDLE;
            g_sessions[i].local_conn_id = (uint16_t)(local_conn_id & 0xFFFFu);
            g_sessions[i].remote_conn_id = 0xFFFFu;
            g_sessions[i].send_seq = 0u;
            g_sessions[i].recv_seq = 0u;
            g_sessions[i].last_error = NRC_GOODRET;
            if (remote_name_ptr != 0u) {
                nb_copy(g_sessions[i].remote_name, (const uint8_t *)(uintptr_t)remote_name_ptr, NB_NETBIOS_NAME_SIZE);
            } else {
                nb_zero(g_sessions[i].remote_name, NB_NETBIOS_NAME_SIZE);
            }
            return (int32_t)i;
        }
    }
    return NB_ERR_FULL;
}

WASM_EXPORT int32_t nb_session_get_state(uint32_t sid) {
    if (sid >= NB_MAX_SESSIONS || !g_sessions[sid].valid) {
        return NB_ERR_NOT_FOUND;
    }
    return (int32_t)g_sessions[sid].state;
}

WASM_EXPORT int32_t nb_session_transition(uint32_t sid, uint32_t event) {
    nb_session_t *s;
    if (sid >= NB_MAX_SESSIONS || !g_sessions[sid].valid) {
        return NB_ERR_NOT_FOUND;
    }
    s = &g_sessions[sid];

    if (event == NB_EV_RESET) {
        s->state = NB_SESS_IDLE;
        s->send_seq = 0u;
        s->recv_seq = 0u;
        s->last_error = NRC_GOODRET;
        return (int32_t)s->state;
    }

    if (event == NB_EV_ABORT) {
        if (s->state != NB_SESS_IDLE) {
            s->state = NB_SESS_ABORTED;
            s->last_error = NRC_SABORT;
            return (int32_t)s->state;
        }
        return NB_ERR_STATE;
    }

    switch (s->state) {
    case NB_SESS_IDLE:
        if (event == NB_EV_CALL || event == NB_EV_LISTEN) {
            s->state = NB_SESS_CONNECTING;
            s->last_error = NRC_PENDING;
            return (int32_t)s->state;
        }
        break;

    case NB_SESS_CONNECTING:
        if (event == NB_EV_ACCEPT) {
            s->state = NB_SESS_CONNECTED;
            s->last_error = NRC_GOODRET;
            return (int32_t)s->state;
        }
        if (event == NB_EV_TIMEOUT) {
            s->state = NB_SESS_ABORTED;
            s->last_error = NRC_CMDTMO;
            return (int32_t)s->state;
        }
        if (event == NB_EV_HANGUP || event == NB_EV_REMOTE_END) {
            s->state = NB_SESS_DISCONNECTING;
            s->last_error = NRC_SCLOSED;
            return (int32_t)s->state;
        }
        break;

    case NB_SESS_CONNECTED:
        if (event == NB_EV_HANGUP || event == NB_EV_REMOTE_END) {
            s->state = NB_SESS_DISCONNECTING;
            s->last_error = NRC_SCLOSED;
            return (int32_t)s->state;
        }
        if (event == NB_EV_TIMEOUT) {
            s->state = NB_SESS_ABORTED;
            s->last_error = NRC_CMDTMO;
            return (int32_t)s->state;
        }
        break;

    case NB_SESS_DISCONNECTING:
        if (event == NB_EV_END_ACK) {
            s->state = NB_SESS_IDLE;
            s->last_error = NRC_GOODRET;
            return (int32_t)s->state;
        }
        if (event == NB_EV_TIMEOUT) {
            s->state = NB_SESS_ABORTED;
            s->last_error = NRC_CMDTMO;
            return (int32_t)s->state;
        }
        break;

    case NB_SESS_ABORTED:
        break;

    default:
        break;
    }

    return NB_ERR_STATE;
}

WASM_EXPORT int32_t nb_session_step_seq(uint32_t sid, uint32_t remote_conn_id) {
    nb_session_t *s;
    if (sid >= NB_MAX_SESSIONS || !g_sessions[sid].valid) {
        return NB_ERR_NOT_FOUND;
    }
    s = &g_sessions[sid];
    if (s->state != NB_SESS_CONNECTED) {
        return NB_ERR_STATE;
    }
    if (remote_conn_id != 0u) {
        s->remote_conn_id = (uint16_t)(remote_conn_id & 0xFFFFu);
    }
    s->send_seq = (uint16_t)((s->send_seq + 1u) & 0xFFFFu);
    return (int32_t)s->send_seq;
}

WASM_EXPORT uint32_t nb_session_get_last_error(uint32_t sid) {
    if (sid >= NB_MAX_SESSIONS || !g_sessions[sid].valid) {
        return NRC_SNUMOUT;
    }
    return g_sessions[sid].last_error;
}

WASM_EXPORT uint32_t nb_session_free(uint32_t sid) {
    if (sid >= NB_MAX_SESSIONS || !g_sessions[sid].valid) {
        return 0u;
    }
    g_sessions[sid].valid = 0u;
    g_sessions[sid].state = NB_SESS_IDLE;
    return 1u;
}

/* ------------------------------------------------------------------ */
/* NCB command & return-code classifiers (nb30.h)                     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_ncb_cmd_is_async(uint32_t cmd) {
    return ((cmd & NCB_ASYNCH) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t nb_ncb_classify_cmd(uint32_t cmd) {
    uint32_t base = cmd & 0x7Fu;
    uint32_t flags = (cmd & NCB_ASYNCH) ? NB_CAT_ASYNC : 0u;

    switch (base) {
    case NCBCALL:
    case NCBLISTEN:
    case NCBHANGUP:
    case NCBSEND:
    case NCBRECV:
    case NCBRECVANY:
    case NCBCHAINSEND:
    case NCBSENDNA:
    case NCBCHAINSENDNA:
        return flags | NB_CAT_SESSION;

    case NCBDGSEND:
    case NCBDGRECV:
    case NCBDGSENDBC:
    case NCBDGRECVBC:
        return flags | NB_CAT_DATAGRAM;

    case NCBADDNAME:
    case NCBDELNAME:
    case NCBADDGRNAME:
    case NCBFINDNAME:
        return flags | NB_CAT_NAME;

    case NCBRESET:
    case NCBASTAT:
    case NCBSSTAT:
    case NCBCANCEL:
    case NCBENUM:
    case NCBUNLINK:
    case NCBLANSTALERT:
    case NCBACTION:
    case NCBTRACE:
        return flags | NB_CAT_ADAPTER;

    default:
        return NB_CAT_INVALID;
    }
}

WASM_EXPORT uint32_t nb_ncb_cmd_requires_session(uint32_t cmd) {
    uint32_t base = cmd & 0x7Fu;
    switch (base) {
    case NCBHANGUP:
    case NCBSEND:
    case NCBRECV:
    case NCBCHAINSEND:
    case NCBSENDNA:
    case NCBCHAINSENDNA:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t nb_ncb_classify_retcode(uint32_t nrc) {
    uint32_t code = nrc & 0xFFu;
    switch (code) {
    case NRC_GOODRET:
        return NB_RC_OK;

    case NRC_PENDING:
        return NB_RC_PENDING;

    case NRC_NORES:
    case NRC_NAMTFUL:
    case NRC_LOCTFUL:
    case NRC_REMTFUL:
    case NRC_IFBUSY:
    case NRC_TOOMANY:
    case NRC_OSRESNOTAV:
    case NRC_MAXAPPS:
    case NRC_NOSAPS:
    case NRC_NORESOURCES:
        return NB_RC_RESOURCE;

    case NRC_CMDTMO:
        return NB_RC_TIMEOUT;

    case NRC_SCLOSED:
    case NRC_NOCALL:
        return NB_RC_SESSION_CLOSED;

    case NRC_DUPNAME:
    case NRC_NOWILD:
    case NRC_INUSE:
    case NRC_NAMERR:
    case NRC_NAMCONF:
    case NRC_ILLNN:
    case NRC_DUPENV:
        return NB_RC_NAME_ERROR;

    case NRC_BUFLEN:
    case NRC_ILLCMD:
    case NRC_BADDR:
    case NRC_SNUMOUT:
    case NRC_BRIDGE:
    case NRC_INVADDRESS:
    case NRC_INVDDID:
        return NB_RC_ARG_ERROR;

    case NRC_SABORT:
    case NRC_CMDCAN:
        return NB_RC_ABORT;

    default:
        return NB_RC_OTHER;
    }
}

WASM_EXPORT uint32_t nb_ncb_retcode_is_retryable(uint32_t nrc) {
    uint32_t code = nrc & 0xFFu;
    switch (code) {
    case NRC_CMDTMO:
    case NRC_IFBUSY:
    case NRC_TOOMANY:
    case NRC_NORES:
    case NRC_NORESOURCES:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t nb_ncb_retcode_is_name_error(uint32_t nrc) {
    uint32_t code = nrc & 0xFFu;
    switch (code) {
    case NRC_DUPNAME:
    case NRC_NAMTFUL:
    case NRC_NOWILD:
    case NRC_INUSE:
    case NRC_NAMERR:
    case NRC_NAMCONF:
    case NRC_ILLNN:
    case NRC_DUPENV:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t nb_ncb_map_session_error(uint32_t event, uint32_t state) {
    if (event == NB_EV_TIMEOUT) {
        return NRC_CMDTMO;
    }
    if (event == NB_EV_ABORT) {
        return NRC_SABORT;
    }
    if (state == NB_SESS_IDLE && event == NB_EV_HANGUP) {
        return NRC_NOCALL;
    }
    if (state == NB_SESS_DISCONNECTING || state == NB_SESS_ABORTED) {
        return NRC_SCLOSED;
    }
    return NRC_GOODRET;
}
