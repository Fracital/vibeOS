/*
 * nt51-rasatcp.c - Windows XP SP1 PPP AppleTalk Control Protocol (ATCP)
 * Freestanding C->WASM port of the NT 5.1 rasatcp component.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ras/ppp/rasatcp/):
 *   rasatcp.h  - ATCP_SIGNATURE, ATCP_OPT_* (1..8), ATCP_OPT_MAX_VAL,
 *                ATCP_NOT_REQUESTED/REQ/REJ/NAK/ACK, ATCP_OPT_ROUTING_NONE,
 *                ATCP_SERVER_CLASS, ATCP_SERVER_IMPLEMENTATION_ID,
 *                DDPPROTO_RTMPRESPONSEORDATA, ATCP_CONFIG_REQ_DONE, ATCPCONN
 *   rasatcp.c  - atcpParseRequest, atcpPrepareResponse, atcpAllocConnection,
 *                AtcpServerAddress, AtcpDefaultRouter, AtcpNumConnections,
 *                AtcpServerName, AtcpZoneName
 *   exports.c  - AtcpGetInfo (PPP_ATCP_PROTOCOL 0x8029, Recognize=7),
 *                AtcpInit, AtcpBegin, AtcpThisLayerUp,
 *                AtcpMakeConfigRequest, AtcpMakeConfigResult,
 *                AtcpConfigAckReceived, AtcpConfigNakReceived,
 *                AtcpConfigRejReceived, AtcpGetNegotiatedInfo,
 *                AtcpReset, AtcpEnd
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
/* NT 5.1 rasatcp.h and PPP CP constants                              */
/* ------------------------------------------------------------------ */

#define PPP_ATCP_PROTOCOL                   0x8029u
#define ATCP_RECOGNIZE                      7u
#define ATCP_SIGNATURE                      0x08121994u

#define ATCP_OPT_APPLETALK_ADDRESS          1u
#define ATCP_OPT_ROUTING_PROTOCOL           2u
#define ATCP_OPT_SUPPRESS_BROADCAST         3u
#define ATCP_OPT_AT_COMPRESSION_PROTOCOL    4u
#define ATCP_OPT_RESERVED                   5u
#define ATCP_OPT_SERVER_INFORMATION         6u
#define ATCP_OPT_ZONE_INFORMATION           7u
#define ATCP_OPT_DEFAULT_ROUTER_ADDRESS     8u
#define ATCP_OPT_MAX_VAL                    9u

#define ATCP_NOT_REQUESTED                  0u
#define ATCP_REQ                            1u
#define ATCP_REJ                            2u
#define ATCP_NAK                            3u
#define ATCP_ACK                            4u

#define ATCP_OPT_ROUTING_NONE               0u
#define ATCP_SERVER_CLASS                   0x0001u
#define ATCP_SERVER_IMPLEMENTATION_ID       0x05000000u
#define DDPPROTO_RTMPRESPONSEORDATA         1u

#define ATCP_CONFIG_REQ_DONE                0x1u

/* Standard PPP_CONFIG header codes (RFC 1661 / NT pppcp.h) */
#define CONFIG_REQ                          1u
#define CONFIG_ACK                          2u
#define CONFIG_NAK                          3u
#define CONFIG_REJ                          4u
#define PPP_CONFIG_HDR_LEN                  4u

/* Win32 / RAS error codes referenced by rasatcp.c */
#define NO_ERROR                            0u
#define ERROR_INVALID_HANDLE                6u
#define ERROR_OUT_OF_RESOURCES              14u
#define ERROR_BUFFER_TOO_SMALL              122u
#define ERROR_PPP_INVALID_PACKET            660u

/* Pascal string limits for AppleTalk server and zone names */
#define NAMESTR_LEN                         33u
#define ZONESTR_LEN                         33u
#define ATCP_NET_ADDR_WIRE_LEN              4u

/* Static pool and buffer bounds (keep well under 64 KiB wasm stack) */
#define ATCP_MAX_CONNS                      16u
#define ATCP_BUF_SIZE                       1500u

/* Field selectors for atcp_get_conn_state */
#define ATCP_FIELD_ACTIVE                   0u
#define ATCP_FIELD_FLAGS                    1u
#define ATCP_FIELD_CLIENT_NET               2u
#define ATCP_FIELD_CLIENT_NODE              3u
#define ATCP_FIELD_SUPPRESS_RTMP            4u
#define ATCP_FIELD_SUPPRESS_ALL_BCAST       5u
#define ATCP_FIELD_LINE_UP_DONE             6u
#define ATCP_FIELD_LAST_CODE                7u
#define ATCP_FIELD_PORT_ID                  8u
#define ATCP_FIELD_BUNDLE_ID                9u

/* Stat selectors for atcp_get_stat */
#define ATCP_STAT_OPENS                     0u
#define ATCP_STAT_CLOSES                    1u
#define ATCP_STAT_CFG_REQ_BUILT             2u
#define ATCP_STAT_CFG_RES_BUILT             3u
#define ATCP_STAT_ACK_SENT                  4u
#define ATCP_STAT_NAK_SENT                  5u
#define ATCP_STAT_REJ_SENT                  6u
#define ATCP_STAT_ACK_RECV                  7u
#define ATCP_STAT_NAK_RECV                  8u
#define ATCP_STAT_REJ_RECV                  9u
#define ATCP_STAT_INVALID_PKTS              10u
#define ATCP_STAT_BUF_ERRORS                11u
#define ATCP_STAT_COMP_REJ                  12u
#define ATCP_STAT_ROUTING_NAK               13u
#define ATCP_STAT_BCAST_SUPPRESS_REQ        14u
#define ATCP_STAT_COUNT                     15u

/* ------------------------------------------------------------------ */
/* Data structures matching NT 5.1 rasatcp.h                          */
/* ------------------------------------------------------------------ */

typedef struct {
    uint16_t net;
    uint16_t node;
} ATCP_NET_ADDR;

typedef struct {
    uint32_t active;
    uint32_t signature;
    uint32_t port_id;
    uint32_t bundle_id;
    uint32_t flags;
    ATCP_NET_ADDR client_addr;
    uint8_t suppress_rtmp;
    uint8_t suppress_all_bcast;
    uint8_t line_up_done;
    uint8_t last_code;
    uint8_t parse_result[ATCP_OPT_MAX_VAL + 1u];
} ATCP_CONN;

/* ------------------------------------------------------------------ */
/* Static globals (mirroring rasatcp.c globals)                       */
/* ------------------------------------------------------------------ */

static uint32_t g_initialized = 0u;
static uint32_t g_last_error = NO_ERROR;
static uint32_t g_num_connections = 0u;
static ATCP_NET_ADDR g_server_addr;
static ATCP_NET_ADDR g_default_router;
static uint8_t g_server_name[NAMESTR_LEN];
static uint8_t g_zone_name[ZONESTR_LEN];
static ATCP_CONN g_conns[ATCP_MAX_CONNS];
static uint32_t g_stats[ATCP_STAT_COUNT];

static uint8_t g_rx_buf[ATCP_BUF_SIZE];
static uint8_t g_tx_buf[ATCP_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding byte and wire-format helpers (no libc imports)        */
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

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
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

static void reset_conn_slot(ATCP_CONN *c) {
    uint32_t i;
    c->active = 0u;
    c->signature = 0u;
    c->port_id = 0u;
    c->bundle_id = 0u;
    c->flags = 0u;
    c->client_addr.net = 0u;
    c->client_addr.node = 0u;
    c->suppress_rtmp = 0u;
    c->suppress_all_bcast = 0u;
    c->line_up_done = 0u;
    c->last_code = 0u;
    for (i = 0u; i <= ATCP_OPT_MAX_VAL; i++) {
        c->parse_result[i] = ATCP_NOT_REQUESTED;
    }
}

static ATCP_CONN *get_conn(uint32_t handle) {
    uint32_t idx;
    if (handle == 0u || handle > ATCP_MAX_CONNS) {
        return 0;
    }
    idx = handle - 1u;
    if (!g_conns[idx].active || g_conns[idx].signature != ATCP_SIGNATURE) {
        return 0;
    }
    return &g_conns[idx];
}

/* ------------------------------------------------------------------ */
/* Core NT 5.1 ATCP parse and prepare routines (rasatcp.c)            */
/* ------------------------------------------------------------------ */

static uint32_t atcp_parse_request_internal(
    ATCP_CONN *conn,
    const uint8_t *rx,
    uint32_t rx_len,
    uint8_t *tx,
    uint32_t cb_send_data,
    uint32_t reject_naks,
    uint32_t *out_rejecting,
    uint32_t *out_tx_len
) {
    uint32_t pkt_len;
    uint32_t unparsed;
    uint32_t rx_off;
    uint32_t rej_off;
    uint32_t bytes_left;
    uint32_t i;

    *out_rejecting = 0u;
    *out_tx_len = 0u;

    if (rx_len < PPP_CONFIG_HDR_LEN) {
        g_stats[ATCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    pkt_len = (uint32_t)read_be16(&rx[2]);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > rx_len) {
        g_stats[ATCP_STAT_INVALID_PKTS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    for (i = 0u; i <= ATCP_OPT_MAX_VAL; i++) {
        conn->parse_result[i] = ATCP_NOT_REQUESTED;
    }

    rx_off = PPP_CONFIG_HDR_LEN;
    rej_off = PPP_CONFIG_HDR_LEN;
    bytes_left = cb_send_data;
    unparsed = pkt_len - PPP_CONFIG_HDR_LEN;

    while (unparsed > 0u) {
        uint8_t opt_type;
        uint32_t req_len;
        uint32_t opt_data_len;
        const uint8_t *opt_data;

        if (unparsed < 2u) {
            g_stats[ATCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        opt_type = rx[rx_off];
        req_len = (uint32_t)rx[rx_off + 1u];

        if (req_len < 2u || unparsed < req_len) {
            g_stats[ATCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (opt_type >= ATCP_OPT_MAX_VAL) {
            g_stats[ATCP_STAT_INVALID_PKTS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        /* Assume ACK until a rule below overrides with NAK or REJ. */
        conn->parse_result[opt_type] = ATCP_ACK;
        opt_data = &rx[rx_off + 2u];
        opt_data_len = req_len - 2u;

        switch (opt_type) {
            case ATCP_OPT_APPLETALK_ADDRESS: {
                uint16_t req_net;
                uint16_t req_node;

                if (req_len != 6u) {
                    g_stats[ATCP_STAT_INVALID_PKTS]++;
                    return ERROR_PPP_INVALID_PACKET;
                }

                req_net = read_be16(&opt_data[1]);
                req_node = (uint16_t)opt_data[3];

                if (req_net == 0u ||
                    req_node == 0u ||
                    req_net != conn->client_addr.net ||
                    req_node != conn->client_addr.node) {
                    conn->parse_result[opt_type] = reject_naks ? ATCP_REJ : ATCP_NAK;
                }
                break;
            }

            case ATCP_OPT_ROUTING_PROTOCOL: {
                if (req_len < 4u) {
                    g_stats[ATCP_STAT_INVALID_PKTS]++;
                    return ERROR_PPP_INVALID_PACKET;
                }

                /* rasatcp.c only supports ATCP_OPT_ROUTING_NONE (0). */
                if (read_le16(&opt_data[0]) != ATCP_OPT_ROUTING_NONE) {
                    conn->parse_result[opt_type] = reject_naks ? ATCP_REJ : ATCP_NAK;
                    g_stats[ATCP_STAT_ROUTING_NAK]++;
                }
                break;
            }

            case ATCP_OPT_SUPPRESS_BROADCAST: {
                g_stats[ATCP_STAT_BCAST_SUPPRESS_REQ]++;
                if (opt_data_len > 0u) {
                    if (opt_data[0] == DDPPROTO_RTMPRESPONSEORDATA) {
                        conn->suppress_rtmp = 1u;
                    } else {
                        conn->parse_result[opt_type] = reject_naks ? ATCP_REJ : ATCP_NAK;
                    }
                } else {
                    conn->suppress_all_bcast = 1u;
                }
                break;
            }

            case ATCP_OPT_AT_COMPRESSION_PROTOCOL: {
                /* No AppleTalk compression scheme is defined: always REJ. */
                conn->parse_result[opt_type] = ATCP_REJ;
                g_stats[ATCP_STAT_COMP_REJ]++;
                break;
            }

            case ATCP_OPT_RESERVED:
            case ATCP_OPT_SERVER_INFORMATION:
            case ATCP_OPT_ZONE_INFORMATION:
            case ATCP_OPT_DEFAULT_ROUTER_ADDRESS:
                /* Informational options acknowledged and filled in prepareResponse. */
                break;

            default:
                g_stats[ATCP_STAT_INVALID_PKTS]++;
                return ERROR_PPP_INVALID_PACKET;
        }

        if (conn->parse_result[opt_type] == ATCP_REJ) {
            if (bytes_left < req_len) {
                g_stats[ATCP_STAT_BUF_ERRORS]++;
                return ERROR_BUFFER_TOO_SMALL;
            }
            copy_bytes(&tx[rej_off], &rx[rx_off], req_len);
            rej_off += req_len;
            bytes_left -= req_len;
            *out_rejecting = 1u;
        }

        rx_off += req_len;
        unparsed -= req_len;
    }

    if (*out_rejecting) {
        tx[0] = CONFIG_REJ;
        tx[1] = rx[1];
        write_be16(&tx[2], (uint16_t)rej_off);
        conn->last_code = CONFIG_REJ;
        g_stats[ATCP_STAT_REJ_SENT]++;
        *out_tx_len = rej_off;
    }

    return NO_ERROR;
}

static uint32_t atcp_prepare_response_internal(
    ATCP_CONN *conn,
    uint8_t pkt_id,
    uint8_t *tx,
    uint32_t cb_send_data,
    uint32_t *out_tx_len
) {
    uint32_t opt_type;
    uint32_t tx_off;
    uint32_t bytes_left;
    uint32_t naking_something = 0u;
    uint32_t requesting_something = 0u;

    *out_tx_len = 0u;
    tx_off = PPP_CONFIG_HDR_LEN;
    bytes_left = cb_send_data;

    for (opt_type = 1u; opt_type < ATCP_OPT_MAX_VAL; opt_type++) {
        if (conn->parse_result[opt_type] == ATCP_NAK) {
            naking_something = 1u;
        }
    }

    for (opt_type = 1u; opt_type < ATCP_OPT_MAX_VAL; opt_type++) {
        uint8_t state = conn->parse_result[opt_type];
        uint32_t opt_data_len = 0u;
        uint32_t include_opt = 1u;
        uint8_t *opt_data;

        if (state == ATCP_NOT_REQUESTED) {
            continue;
        }

        if (naking_something && state != ATCP_NAK) {
            continue;
        }

        if (bytes_left < 2u) {
            g_stats[ATCP_STAT_BUF_ERRORS]++;
            return ERROR_BUFFER_TOO_SMALL;
        }

        opt_data = &tx[tx_off + 2u];

        switch (opt_type) {
            case ATCP_OPT_APPLETALK_ADDRESS: {
                opt_data_len = ATCP_NET_ADDR_WIRE_LEN;
                if (bytes_left - 2u < opt_data_len) {
                    g_stats[ATCP_STAT_BUF_ERRORS]++;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                opt_data[0] = 0u;
                if (state == ATCP_REQ) {
                    write_be16(&opt_data[1], g_server_addr.net);
                    opt_data[3] = (uint8_t)g_server_addr.node;
                    requesting_something = 1u;
                } else {
                    write_be16(&opt_data[1], conn->client_addr.net);
                    opt_data[3] = (uint8_t)conn->client_addr.node;
                }
                break;
            }

            case ATCP_OPT_ROUTING_PROTOCOL: {
                opt_data_len = 2u;
                if (bytes_left - 2u < opt_data_len) {
                    g_stats[ATCP_STAT_BUF_ERRORS]++;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                write_be16(&opt_data[0], ATCP_OPT_ROUTING_NONE);
                break;
            }

            case ATCP_OPT_SUPPRESS_BROADCAST: {
                if (!naking_something && conn->suppress_rtmp) {
                    opt_data_len = 1u;
                    if (bytes_left - 2u < opt_data_len) {
                        g_stats[ATCP_STAT_BUF_ERRORS]++;
                        return ERROR_BUFFER_TOO_SMALL;
                    }
                    opt_data[0] = DDPPROTO_RTMPRESPONSEORDATA;
                }
                break;
            }

            case ATCP_OPT_SERVER_INFORMATION: {
                uint32_t name_len = (uint32_t)g_server_name[0];
                if (name_len >= NAMESTR_LEN) {
                    name_len = NAMESTR_LEN - 1u;
                }
                opt_data_len = 2u + 4u + name_len;
                if (bytes_left - 2u < opt_data_len) {
                    g_stats[ATCP_STAT_BUF_ERRORS]++;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                write_be16(&opt_data[0], ATCP_SERVER_CLASS);
                write_be32(&opt_data[2], ATCP_SERVER_IMPLEMENTATION_ID);
                if (name_len > 0u) {
                    copy_bytes(&opt_data[6], &g_server_name[1], name_len);
                }
                if (state == ATCP_REQ) {
                    requesting_something = 1u;
                }
                break;
            }

            case ATCP_OPT_ZONE_INFORMATION: {
                uint32_t zone_len = (uint32_t)g_zone_name[0];
                if (zone_len == 0u) {
                    include_opt = 0u;
                    break;
                }
                if (zone_len >= ZONESTR_LEN) {
                    zone_len = ZONESTR_LEN - 1u;
                }
                opt_data_len = zone_len;
                if (bytes_left - 2u < opt_data_len) {
                    g_stats[ATCP_STAT_BUF_ERRORS]++;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                copy_bytes(&opt_data[0], &g_zone_name[1], zone_len);
                if (state == ATCP_REQ) {
                    requesting_something = 1u;
                }
                break;
            }

            case ATCP_OPT_DEFAULT_ROUTER_ADDRESS: {
                if (g_default_router.net == 0u) {
                    include_opt = 0u;
                    break;
                }
                opt_data_len = ATCP_NET_ADDR_WIRE_LEN;
                if (bytes_left - 2u < opt_data_len) {
                    g_stats[ATCP_STAT_BUF_ERRORS]++;
                    return ERROR_BUFFER_TOO_SMALL;
                }
                opt_data[0] = 0u;
                write_be16(&opt_data[1], g_default_router.net);
                opt_data[3] = (uint8_t)g_default_router.node;
                if (state == ATCP_REQ) {
                    requesting_something = 1u;
                }
                break;
            }

            default:
                include_opt = 0u;
                break;
        }

        if (include_opt) {
            uint32_t total_opt_len = opt_data_len + 2u;
            tx[tx_off] = (uint8_t)opt_type;
            tx[tx_off + 1u] = (uint8_t)total_opt_len;
            tx_off += total_opt_len;
            bytes_left -= total_opt_len;
        }
    }

    if (naking_something) {
        tx[0] = CONFIG_NAK;
        g_stats[ATCP_STAT_NAK_SENT]++;
    } else if (requesting_something) {
        tx[0] = CONFIG_REQ;
    } else {
        tx[0] = CONFIG_ACK;
        g_stats[ATCP_STAT_ACK_SENT]++;
    }

    tx[1] = pkt_id;
    write_be16(&tx[2], (uint16_t)tx_off);
    conn->last_code = tx[0];
    *out_tx_len = tx_off;
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* WASM exports                                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t atcp_get_rx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_rx_buf[0];
}

WASM_EXPORT uint32_t atcp_get_tx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_tx_buf[0];
}

WASM_EXPORT uint32_t atcp_get_buf_size(void) {
    return ATCP_BUF_SIZE;
}

WASM_EXPORT uint32_t atcp_get_protocol_id(void) {
    return PPP_ATCP_PROTOCOL;
}

WASM_EXPORT uint32_t atcp_get_recognize(void) {
    return ATCP_RECOGNIZE;
}

WASM_EXPORT uint32_t atcp_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t atcp_get_num_connections(void) {
    return g_num_connections;
}

WASM_EXPORT uint32_t atcp_get_stat(uint32_t stat_id) {
    if (stat_id >= ATCP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT uint32_t atcp_init(uint32_t f_initialize) {
    uint32_t i;

    g_last_error = NO_ERROR;

    if (f_initialize) {
        g_server_addr.net = 0u;
        g_server_addr.node = 0u;
        g_default_router.net = 0u;
        g_default_router.node = 0u;
        zero_bytes(g_server_name, NAMESTR_LEN);
        zero_bytes(g_zone_name, ZONESTR_LEN);
        zero_bytes(g_rx_buf, ATCP_BUF_SIZE);
        zero_bytes(g_tx_buf, ATCP_BUF_SIZE);
        g_num_connections = 0u;
        for (i = 0u; i < ATCP_MAX_CONNS; i++) {
            reset_conn_slot(&g_conns[i]);
        }
        for (i = 0u; i < ATCP_STAT_COUNT; i++) {
            g_stats[i] = 0u;
        }
        g_initialized = 1u;
    } else {
        g_initialized = 0u;
    }

    return NO_ERROR;
}

WASM_EXPORT void atcp_set_server_addr(uint32_t net, uint32_t node) {
    g_server_addr.net = (uint16_t)(net & 0xFFFFu);
    g_server_addr.node = (uint16_t)(node & 0xFFu);
}

WASM_EXPORT void atcp_set_default_router(uint32_t net, uint32_t node) {
    g_default_router.net = (uint16_t)(net & 0xFFFFu);
    g_default_router.node = (uint16_t)(node & 0xFFu);
}

WASM_EXPORT uint32_t atcp_set_server_name(uint32_t len) {
    if (len >= NAMESTR_LEN) {
        g_last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    g_server_name[0] = (uint8_t)len;
    if (len > 0u) {
        copy_bytes(&g_server_name[1], g_rx_buf, len);
    }
    g_last_error = NO_ERROR;
    return len;
}

WASM_EXPORT uint32_t atcp_set_zone_name(uint32_t len) {
    if (len >= ZONESTR_LEN) {
        g_last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }
    g_zone_name[0] = (uint8_t)len;
    if (len > 0u) {
        copy_bytes(&g_zone_name[1], g_rx_buf, len);
    }
    g_last_error = NO_ERROR;
    return len;
}

WASM_EXPORT uint32_t atcp_begin(
    uint32_t port_id,
    uint32_t bundle_id,
    uint32_t client_net,
    uint32_t client_node
) {
    uint32_t i;

    if (!g_initialized) {
        atcp_init(1u);
    }

    for (i = 0u; i < ATCP_MAX_CONNS; i++) {
        if (!g_conns[i].active) {
            ATCP_CONN *c = &g_conns[i];
            reset_conn_slot(c);
            c->active = 1u;
            c->signature = ATCP_SIGNATURE;
            c->port_id = port_id;
            c->bundle_id = bundle_id;
            c->client_addr.net = (uint16_t)(client_net & 0xFFFFu);
            c->client_addr.node = (uint16_t)(client_node & 0xFFu);
            g_num_connections++;
            g_stats[ATCP_STAT_OPENS]++;
            g_last_error = NO_ERROR;
            return i + 1u;
        }
    }

    g_last_error = ERROR_OUT_OF_RESOURCES;
    return 0u;
}

WASM_EXPORT uint32_t atcp_end(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    reset_conn_slot(c);
    if (g_num_connections > 0u) {
        g_num_connections--;
    }
    g_stats[ATCP_STAT_CLOSES]++;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_reset(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    uint32_t i;
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    c->flags = 0u;
    c->suppress_rtmp = 0u;
    c->suppress_all_bcast = 0u;
    c->line_up_done = 0u;
    c->last_code = 0u;
    for (i = 0u; i <= ATCP_OPT_MAX_VAL; i++) {
        c->parse_result[i] = ATCP_NOT_REQUESTED;
    }
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_this_layer_up(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    c->line_up_done = 1u;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_make_config_request(
    uint32_t handle,
    uint32_t pkt_id,
    uint32_t max_len
) {
    ATCP_CONN *c = get_conn(handle);
    uint32_t i;
    uint32_t tx_len = 0u;
    uint32_t err;

    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }

    if (max_len == 0u || max_len > ATCP_BUF_SIZE) {
        max_len = ATCP_BUF_SIZE;
    }
    if (max_len < PPP_CONFIG_HDR_LEN) {
        g_stats[ATCP_STAT_BUF_ERRORS]++;
        g_last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }

    if (c->flags & ATCP_CONFIG_REQ_DONE) {
        g_tx_buf[0] = CONFIG_REQ;
        g_tx_buf[1] = (uint8_t)(pkt_id & 0xFFu);
        write_be16(&g_tx_buf[2], PPP_CONFIG_HDR_LEN);
        c->last_code = CONFIG_REQ;
        g_stats[ATCP_STAT_CFG_REQ_BUILT]++;
        g_last_error = NO_ERROR;
        return PPP_CONFIG_HDR_LEN;
    }

    for (i = 1u; i < ATCP_OPT_MAX_VAL; i++) {
        c->parse_result[i] = ATCP_NOT_REQUESTED;
    }

    /* exports.c!AtcpMakeConfigRequest requested options */
    c->parse_result[ATCP_OPT_APPLETALK_ADDRESS] = ATCP_REQ;
    c->parse_result[ATCP_OPT_SERVER_INFORMATION] = ATCP_REQ;
    c->parse_result[ATCP_OPT_ZONE_INFORMATION] = ATCP_REQ;
    c->parse_result[ATCP_OPT_DEFAULT_ROUTER_ADDRESS] = ATCP_REQ;

    err = atcp_prepare_response_internal(
        c,
        (uint8_t)(pkt_id & 0xFFu),
        g_tx_buf,
        max_len - PPP_CONFIG_HDR_LEN,
        &tx_len
    );
    g_last_error = err;
    if (err != NO_ERROR) {
        return 0u;
    }

    g_stats[ATCP_STAT_CFG_REQ_BUILT]++;
    return tx_len;
}

WASM_EXPORT uint32_t atcp_make_config_result(
    uint32_t handle,
    uint32_t rx_len,
    uint32_t max_tx_len,
    uint32_t reject_naks
) {
    ATCP_CONN *c = get_conn(handle);
    uint32_t rejecting = 0u;
    uint32_t tx_len = 0u;
    uint32_t err;

    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }

    if (rx_len > ATCP_BUF_SIZE) {
        g_stats[ATCP_STAT_INVALID_PKTS]++;
        g_last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    if (max_tx_len == 0u || max_tx_len > ATCP_BUF_SIZE) {
        max_tx_len = ATCP_BUF_SIZE;
    }
    if (max_tx_len < PPP_CONFIG_HDR_LEN) {
        g_stats[ATCP_STAT_BUF_ERRORS]++;
        g_last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }

    err = atcp_parse_request_internal(
        c,
        g_rx_buf,
        rx_len,
        g_tx_buf,
        max_tx_len - PPP_CONFIG_HDR_LEN,
        reject_naks ? 1u : 0u,
        &rejecting,
        &tx_len
    );
    if (err != NO_ERROR) {
        g_last_error = err;
        return 0u;
    }

    g_stats[ATCP_STAT_CFG_RES_BUILT]++;
    if (rejecting) {
        g_last_error = NO_ERROR;
        return tx_len;
    }

    err = atcp_prepare_response_internal(
        c,
        g_rx_buf[1],
        g_tx_buf,
        max_tx_len - PPP_CONFIG_HDR_LEN,
        &tx_len
    );
    g_last_error = err;
    if (err != NO_ERROR) {
        return 0u;
    }

    return tx_len;
}

WASM_EXPORT uint32_t atcp_config_ack_received(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    c->flags |= ATCP_CONFIG_REQ_DONE;
    g_stats[ATCP_STAT_ACK_RECV]++;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_config_nak_received(uint32_t handle, uint32_t rx_len) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > ATCP_BUF_SIZE) {
        g_stats[ATCP_STAT_INVALID_PKTS]++;
        g_last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }
    g_stats[ATCP_STAT_NAK_RECV]++;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_config_rej_received(uint32_t handle, uint32_t rx_len) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > ATCP_BUF_SIZE) {
        g_stats[ATCP_STAT_INVALID_PKTS]++;
        g_last_error = ERROR_PPP_INVALID_PACKET;
        return ERROR_PPP_INVALID_PACKET;
    }
    g_stats[ATCP_STAT_REJ_RECV]++;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t atcp_get_parse_result(uint32_t handle, uint32_t opt_type) {
    ATCP_CONN *c = get_conn(handle);
    if (!c || opt_type >= ATCP_OPT_MAX_VAL) {
        return ATCP_NOT_REQUESTED;
    }
    return (uint32_t)c->parse_result[opt_type];
}

WASM_EXPORT uint32_t atcp_get_conn_state(uint32_t handle, uint32_t field) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        return 0u;
    }
    switch (field) {
        case ATCP_FIELD_ACTIVE: return c->active;
        case ATCP_FIELD_FLAGS: return c->flags;
        case ATCP_FIELD_CLIENT_NET: return (uint32_t)c->client_addr.net;
        case ATCP_FIELD_CLIENT_NODE: return (uint32_t)c->client_addr.node;
        case ATCP_FIELD_SUPPRESS_RTMP: return (uint32_t)c->suppress_rtmp;
        case ATCP_FIELD_SUPPRESS_ALL_BCAST: return (uint32_t)c->suppress_all_bcast;
        case ATCP_FIELD_LINE_UP_DONE: return (uint32_t)c->line_up_done;
        case ATCP_FIELD_LAST_CODE: return (uint32_t)c->last_code;
        case ATCP_FIELD_PORT_ID: return c->port_id;
        case ATCP_FIELD_BUNDLE_ID: return c->bundle_id;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t atcp_get_negotiated_local(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        return 0u;
    }
    return (((uint32_t)g_server_addr.net) << 16) | (uint32_t)g_server_addr.node;
}

WASM_EXPORT uint32_t atcp_get_negotiated_remote(uint32_t handle) {
    ATCP_CONN *c = get_conn(handle);
    if (!c) {
        return 0u;
    }
    return (((uint32_t)c->client_addr.net) << 16) | (uint32_t)c->client_addr.node;
}

WASM_EXPORT uint32_t atcp_build_option(
    uint32_t opt_type,
    uint32_t val1,
    uint32_t val2,
    uint32_t out_offset
) {
    uint32_t len = 0u;
    uint8_t *dst;

    if (out_offset >= ATCP_BUF_SIZE) {
        g_last_error = ERROR_BUFFER_TOO_SMALL;
        return 0u;
    }

    dst = &g_tx_buf[out_offset];

    switch (opt_type) {
        case ATCP_OPT_APPLETALK_ADDRESS:
        case ATCP_OPT_DEFAULT_ROUTER_ADDRESS:
            len = 6u;
            if (out_offset + len > ATCP_BUF_SIZE) {
                g_last_error = ERROR_BUFFER_TOO_SMALL;
                return 0u;
            }
            dst[0] = (uint8_t)opt_type;
            dst[1] = 6u;
            dst[2] = 0u;
            write_be16(&dst[3], (uint16_t)(val1 & 0xFFFFu));
            dst[5] = (uint8_t)(val2 & 0xFFu);
            break;

        case ATCP_OPT_ROUTING_PROTOCOL:
            len = 4u;
            if (out_offset + len > ATCP_BUF_SIZE) {
                g_last_error = ERROR_BUFFER_TOO_SMALL;
                return 0u;
            }
            dst[0] = ATCP_OPT_ROUTING_PROTOCOL;
            dst[1] = 4u;
            write_be16(&dst[2], (uint16_t)(val1 & 0xFFFFu));
            break;

        case ATCP_OPT_SUPPRESS_BROADCAST:
            if (val1 == 0u) {
                len = 2u;
                if (out_offset + len > ATCP_BUF_SIZE) {
                    g_last_error = ERROR_BUFFER_TOO_SMALL;
                    return 0u;
                }
                dst[0] = ATCP_OPT_SUPPRESS_BROADCAST;
                dst[1] = 2u;
            } else {
                len = 3u;
                if (out_offset + len > ATCP_BUF_SIZE) {
                    g_last_error = ERROR_BUFFER_TOO_SMALL;
                    return 0u;
                }
                dst[0] = ATCP_OPT_SUPPRESS_BROADCAST;
                dst[1] = 3u;
                dst[2] = (uint8_t)(val2 & 0xFFu);
            }
            break;

        case ATCP_OPT_SERVER_INFORMATION: {
            uint32_t name_len = (uint32_t)g_server_name[0];
            if (name_len >= NAMESTR_LEN) {
                name_len = NAMESTR_LEN - 1u;
            }
            len = 2u + 2u + 4u + name_len;
            if (out_offset + len > ATCP_BUF_SIZE) {
                g_last_error = ERROR_BUFFER_TOO_SMALL;
                return 0u;
            }
            dst[0] = ATCP_OPT_SERVER_INFORMATION;
            dst[1] = (uint8_t)len;
            write_be16(&dst[2], ATCP_SERVER_CLASS);
            write_be32(&dst[4], ATCP_SERVER_IMPLEMENTATION_ID);
            if (name_len > 0u) {
                copy_bytes(&dst[8], &g_server_name[1], name_len);
            }
            break;
        }

        case ATCP_OPT_ZONE_INFORMATION: {
            uint32_t zone_len = (uint32_t)g_zone_name[0];
            if (zone_len >= ZONESTR_LEN) {
                zone_len = ZONESTR_LEN - 1u;
            }
            len = 2u + zone_len;
            if (out_offset + len > ATCP_BUF_SIZE) {
                g_last_error = ERROR_BUFFER_TOO_SMALL;
                return 0u;
            }
            dst[0] = ATCP_OPT_ZONE_INFORMATION;
            dst[1] = (uint8_t)len;
            if (zone_len > 0u) {
                copy_bytes(&dst[2], &g_zone_name[1], zone_len);
            }
            break;
        }

        default:
            g_last_error = ERROR_PPP_INVALID_PACKET;
            return 0u;
    }

    g_last_error = NO_ERROR;
    return len;
}

WASM_EXPORT uint32_t atcp_parse_option(uint32_t in_offset, uint32_t avail_len) {
    uint32_t opt_type;
    uint32_t opt_len;
    const uint8_t *src;

    if (in_offset >= ATCP_BUF_SIZE || avail_len < 2u || in_offset + avail_len > ATCP_BUF_SIZE) {
        g_last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    src = &g_rx_buf[in_offset];
    opt_type = (uint32_t)src[0];
    opt_len = (uint32_t)src[1];

    if (opt_len < 2u || opt_len > avail_len || opt_type >= ATCP_OPT_MAX_VAL) {
        g_last_error = ERROR_PPP_INVALID_PACKET;
        return 0u;
    }

    /* Write normalized header summary to g_tx_buf[0..8]. */
    zero_bytes(g_tx_buf, 8u);
    g_tx_buf[0] = (uint8_t)opt_type;
    g_tx_buf[1] = (uint8_t)opt_len;

    if ((opt_type == ATCP_OPT_APPLETALK_ADDRESS || opt_type == ATCP_OPT_DEFAULT_ROUTER_ADDRESS) &&
        opt_len == 6u) {
        g_tx_buf[2] = src[3];
        g_tx_buf[3] = src[4];
        g_tx_buf[4] = src[5];
    } else if (opt_type == ATCP_OPT_ROUTING_PROTOCOL && opt_len >= 4u) {
        g_tx_buf[2] = src[2];
        g_tx_buf[3] = src[3];
    } else if (opt_type == ATCP_OPT_SUPPRESS_BROADCAST && opt_len >= 3u) {
        g_tx_buf[2] = src[2];
    }

    g_last_error = NO_ERROR;
    return opt_len;
}
