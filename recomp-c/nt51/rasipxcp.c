/*
 * rasipxcp.c - Windows XP SP1 PPP IPX Control Protocol (IPXCP)
 * Freestanding C->WASM port of real NT 5.1 IPXCP option encoding/decoding,
 * option handlers, negotiation state machine (Config-Req, Config-Ack,
 * Config-Nak, Config-Rej), session table, node uniqueness table, delayed
 * config queue, and statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ppp/rasipxcp/ipxcp.h
 *     - OPTIONH_TYPE (0), OPTIONH_LENGTH (1), OPTIONH_DATA (2)
 *     - IPX_NETWORK_NUMBER (1), IPX_NODE_NUMBER (2),
 *       IPX_COMPRESSION_PROTOCOL (3), IPX_ROUTING_PROTOCOL (4),
 *       IPX_ROUTER_NAME (5), IPX_CONFIGURATION_COMPLETE (6)
 *     - RIP_SAP_ROUTING (2), TELEBIT_COMPRESSED_IPX (0x0002)
 *     - MAX_DESIRED_PARAMETERS (3)
 *     - MAX_NET_NUMBER_NAKS_SENT (5), MAX_NET_NUMBER_NAKS_RECEIVED (5)
 *     - IPX_NETWORK_NUMBER_INDEX (0), IPX_NODE_NUMBER_INDEX (1),
 *       IPX_COMPRESSION_PROTOCOL_INDEX (2)
 *     - ROUTE_STATE (NO_ROUTE, ROUTE_ALLOCATED, ROUTE_ACTIVATED)
 *     - IPXWAN_STATE (IPXWAN_NOT_STARTED, IPXWAN_ACTIVE, IPXWAN_DONE)
 *     - OPT_ACTION (SNDREQ_OPTION, RCVNAK_OPTION, RCVACK_OPTION,
 *       RCVREQ_OPTION, SNDNAK_OPTION)
 *     - IPXCP_CONTEXT, IPXCP_GLOBAL_CONFIG_PARAMS
 *   net/rras/ras/ppp/rasipxcp/ipxcp.c
 *     - DesiredParameter[], DesiredParameterLength[]
 *     - ERROR_INVALID_OPTION (1), ERROR_INVALID_OPTLEN (2)
 *     - FLAG_UPDATE_WANNET (1), FLAG_UPDATE_ROUTER (2)
 *     - IpxCpBegin, IpxCpEnd, IpxCpReset, IpxCpThisLayerUp, IpxCpThisLayerDown
 *     - IpxCpMakeConfigRequest, IpxCpMakeConfigResult
 *     - IpxCpConfigNakReceived, IpxCpConfigAckReceived, IpxCpConfigRejReceived
 *     - ValidOption, DesiredOption, DesiredConfigReqLength
 *   net/rras/ras/ppp/rasipxcp/options.c
 *     - NetworkNumberHandler, NodeNumberHandler, RoutingProtocolHandler
 *     - CompressionProtocolHandler, ConfigurationCompleteHandler
 *     - CopyOption, SetOptionTypeAndLength, SetNetworkNak, SetNodeNak
 *   net/rras/ras/ppp/rasipxcp/configq.h
 *     - CQC_THIS_MACHINE_ONLY (0x1) .. CQC_DEBUG_LOG (0xE)
 *   net/rras/ras/ppp/rasipxcp/ipxcpcom.h
 *     - INVALID_NETWORK_INDEX (0xFFFFFFFF)
 *   net/rras/ras/inc/pppcp.h
 *     - PPP_IPXCP_PROTOCOL (0x802B)
 *     - CONFIG_REQ (1), CONFIG_ACK (2), CONFIG_NAK (3), CONFIG_REJ (4)
 *     - TERM_REQ (5), TERM_ACK (6), CODE_REJ (7), PPP_CONFIG_HDR_LEN (4)
 *   public/sdk/inc/ipxrtdef.h
 *     - IF_TYPE_OTHER (1) .. IF_TYPE_STANDALONE_WORKSTATION_DIALOUT (8)
 *   public/sdk/inc/raserror.h
 *     - RASBASE (600), PENDING (600), ERROR_PPP_INVALID_PACKET (722),
 *       ERROR_IPXCP_NO_DIALOUT_CONFIGURED (724),
 *       ERROR_IPXCP_NO_DIALIN_CONFIGURED (725),
 *       ERROR_IPXCP_DIALOUT_ALREADY_ACTIVE (726),
 *       ERROR_PPP_NOT_CONVERGING (732),
 *       ERROR_IPXCP_NET_NUMBER_CONFLICT (744)
 *   public/sdk/inc/winerror.h
 *     - ERROR_NOT_ENOUGH_MEMORY (8), ERROR_INVALID_PARAMETER (87),
 *       ERROR_INSUFFICIENT_BUFFER (122), ERROR_CAN_NOT_COMPLETE (1003),
 *       ERROR_NO_NETWORK (1222)
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8 issues from JS).
 *   - Large buffers and session tables are static (64 KiB wasm stack).
 *   - No libc imports: custom byte loops, no struct copy/zero idioms that
 *     emit memcpy/memset, and no 64-bit multiplies that emit __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants from pppcp.h, ipxcp.h, ipxrtdef.h, raserror.h     */
/* ------------------------------------------------------------------ */

/* net/rras/ras/inc/pppcp.h */
#define PPP_IPXCP_PROTOCOL                 0x802Bu
#define CONFIG_REQ                         1u
#define CONFIG_ACK                         2u
#define CONFIG_NAK                         3u
#define CONFIG_REJ                         4u
#define TERM_REQ                           5u
#define TERM_ACK                           6u
#define CODE_REJ                           7u
#define PPP_CONFIG_HDR_LEN                 4u

/* net/rras/ras/ppp/rasipxcp/ipxcp.h */
#define OPTIONH_TYPE                       0u
#define OPTIONH_LENGTH                     1u
#define OPTIONH_DATA                       2u

#define IPX_NETWORK_NUMBER                 1u
#define IPX_NODE_NUMBER                    2u
#define IPX_COMPRESSION_PROTOCOL           3u
#define IPX_ROUTING_PROTOCOL               4u
#define IPX_ROUTER_NAME                    5u
#define IPX_CONFIGURATION_COMPLETE         6u

#define IPX_NETWORK_NUMBER_LEN             6u
#define IPX_NODE_NUMBER_LEN                8u
#define IPX_COMPRESSION_PROTOCOL_LEN       4u
#define IPX_ROUTING_PROTOCOL_MIN_LEN       4u
#define IPX_ROUTER_NAME_MIN_LEN            3u
#define IPX_CONFIGURATION_COMPLETE_LEN     2u

#define RIP_SAP_ROUTING                    2u
#define TELEBIT_COMPRESSED_IPX             0x0002u

#define MAX_DESIRED_PARAMETERS             3u
#define IPX_NETWORK_NUMBER_INDEX           0u
#define IPX_NODE_NUMBER_INDEX              1u
#define IPX_COMPRESSION_PROTOCOL_INDEX     2u

#define MAX_NET_NUMBER_NAKS_SENT           5u
#define MAX_NET_NUMBER_NAKS_RECEIVED       5u

/* ROUTE_STATE */
#define NO_ROUTE                           0u
#define ROUTE_ALLOCATED                    1u
#define ROUTE_ACTIVATED                    2u

/* IPXWAN_STATE */
#define IPXWAN_NOT_STARTED                 0u
#define IPXWAN_ACTIVE                      1u
#define IPXWAN_DONE                        2u

/* OPT_ACTION */
#define SNDREQ_OPTION                      0u
#define RCVNAK_OPTION                      1u
#define RCVACK_OPTION                      2u
#define RCVREQ_OPTION                      3u
#define SNDNAK_OPTION                      4u

/* net/rras/ras/ppp/rasipxcp/ipxcp.c */
#define ERROR_INVALID_OPTION               1u
#define ERROR_INVALID_OPTLEN               2u
#define FLAG_UPDATE_WANNET                 0x1u
#define FLAG_UPDATE_ROUTER                 0x2u
#define MAX_OPTION_LENGTH                  512u

/* net/rras/ras/ppp/rasipxcp/ipxcpcom.h */
#define INVALID_NETWORK_INDEX              0xFFFFFFFFu

/* net/rras/ras/ppp/rasipxcp/configq.h */
#define CQC_THIS_MACHINE_ONLY              0x1u
#define CQC_ENABLE_GLOBAL_WAN_NET          0x2u
#define CQC_GLOBAL_WAN_NET                 0x3u
#define CQC_SINGLE_CLIENT_DIALOUT          0x4u
#define CQC_FIRST_WAN_NET                  0x5u
#define CQC_WAN_NET_POOL_SIZE              0x6u
#define CQC_WAN_NET_POOL_STR               0x7u
#define CQC_ENABLE_UNNUMBERED_WAN_LINKS    0x8u
#define CQC_ENABLE_AUTO_WAN_NET_ALLOCATION 0x9u
#define CQC_ENABLE_COMPRESSION_PROTOCOL    0xAu
#define CQC_ENABLE_IPXWAN_FOR_WORKST_OUT   0xBu
#define CQC_ACCEPT_REMOTE_NODE_NUMBER      0xCu
#define CQC_FIRST_WAN_NODE                 0xDu
#define CQC_DEBUG_LOG                      0xEu

/* public/sdk/inc/ipxrtdef.h */
#define IF_TYPE_OTHER                          1u
#define IF_TYPE_LAN                            2u
#define IF_TYPE_WAN_ROUTER                     3u
#define IF_TYPE_WAN_WORKSTATION                4u
#define IF_TYPE_INTERNAL                       5u
#define IF_TYPE_PERSONAL_WAN_ROUTER            6u
#define IF_TYPE_ROUTER_WORKSTATION_DIALOUT     7u
#define IF_TYPE_STANDALONE_WORKSTATION_DIALOUT 8u

/* public/sdk/inc/raserror.h & winerror.h */
#define RASBASE                            600u
#define ERROR_NO_ERROR                     0u
#define ERROR_NOT_ENOUGH_MEMORY            8u
#define ERROR_INVALID_PARAMETER            87u
#define ERROR_INSUFFICIENT_BUFFER          122u
#define PENDING                            (RASBASE + 0u)
#define ERROR_PPP_INVALID_PACKET           (RASBASE + 122u)
#define ERROR_IPXCP_NO_DIALOUT_CONFIGURED  (RASBASE + 124u)
#define ERROR_IPXCP_NO_DIALIN_CONFIGURED   (RASBASE + 125u)
#define ERROR_IPXCP_DIALOUT_ALREADY_ACTIVE (RASBASE + 126u)
#define ERROR_PPP_NOT_CONVERGING           (RASBASE + 132u)
#define ERROR_IPXCP_NET_NUMBER_CONFLICT    (RASBASE + 144u)
#define ERROR_CAN_NOT_COMPLETE             1003u
#define ERROR_NO_NETWORK                   1222u

/* Port limits */
#define IPXCP_MAX_SESSIONS                 16u
#define IPXCP_BUF_SIZE                     512u
#define IPXCP_MAX_CONFIG_QUEUE             16u
#define IPXCP_MAX_ROUTES                   32u
#define IPXCP_MAX_ROUTER_NAME              48u

/* Query flag bits for rasipxcp_get_flags */
#define IPXCP_FLAG_CONNECTION_CLIENT       (1u << 0)
#define IPXCP_FLAG_IPXWAN_REQUIRED         (1u << 1)
#define IPXCP_FLAG_RECV_COMPRESSION        (1u << 2)
#define IPXCP_FLAG_SEND_COMPRESSION        (1u << 3)
#define IPXCP_FLAG_NEG_NETWORK             (1u << 4)
#define IPXCP_FLAG_NEG_NODE                (1u << 5)
#define IPXCP_FLAG_NEG_COMPRESSION         (1u << 6)
#define IPXCP_FLAG_ERROR_LOGGED            (1u << 7)

/* ------------------------------------------------------------------ */
/* Freestanding byte/endian helpers (no libc imports)                 */
/* ------------------------------------------------------------------ */

static void ipx_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void ipx_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ipx_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

/* Big-endian network byte order helpers matching GETLONG2ULONG/PUTULONG2LONG */
static uint32_t get_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void put_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint16_t get_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void put_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Data structures                                                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t interface_index;
    uint32_t interface_type;
    uint32_t connection_id;
    uint32_t h_port;
    uint32_t route_state;
    uint32_t ipxwan_state;
    uint32_t ipxwan_config_result;
    uint32_t ipxwan_config_required;
    uint32_t allocated_net_index;
    uint32_t ipx_connection_handle;
    uint32_t connection_client;
    uint32_t error_logged;
    uint16_t compression_protocol;
    uint16_t net_nak_sent;
    uint16_t net_nak_rcvd;
    uint16_t recv_compression;
    uint16_t send_compression;
    uint16_t desired_negotiable[MAX_DESIRED_PARAMETERS];
    uint8_t  network[4];
    uint8_t  local_node[6];
    uint8_t  remote_node[6];
    uint8_t  router_name[IPXCP_MAX_ROUTER_NAME];
    uint32_t router_name_len;
    uint32_t in_node_ht;
} IPXCP_SESSION;

typedef struct {
    uint32_t router_started;
    uint32_t this_machine_only;
    uint32_t enable_global_wan_net;
    uint32_t single_client_dialout;
    uint32_t first_wan_net;
    uint32_t wan_net_pool_size;
    uint32_t enable_unnumbered_wan_links;
    uint32_t enable_auto_wan_net_allocation;
    uint32_t enable_compression_protocol;
    uint32_t enable_ipxwan_for_workstation_dialout;
    uint32_t accept_remote_node_number;
    uint32_t assign_specific_node;
    uint8_t  specific_node[6];
} IPXCP_GLOBAL_CFG;

typedef struct {
    uint32_t code;
    uint32_t value;
    uint8_t  node[6];
} IPXCP_CFGQ_ITEM;

typedef struct {
    uint32_t sessions_begun;
    uint32_t sessions_ended;
    uint32_t layer_up_count;
    uint32_t layer_down_count;
    uint32_t reqs_built;
    uint32_t reqs_processed;
    uint32_t acks_sent;
    uint32_t naks_sent;
    uint32_t rejs_sent;
    uint32_t acks_rcvd;
    uint32_t naks_rcvd;
    uint32_t rejs_rcvd;
    uint32_t not_converging_count;
    uint32_t invalid_packet_count;
    uint32_t net_conflict_count;
    uint32_t node_conflict_count;
} IPXCP_STATS;

/* ------------------------------------------------------------------ */
/* Static state (off the 64 KiB wasm stack)                           */
/* ------------------------------------------------------------------ */

static const uint8_t g_nullnet[4]  = { 0, 0, 0, 0 };
static const uint8_t g_nullnode[6] = { 0, 0, 0, 0, 0, 0 };

/* DesiredParameter[] and DesiredParameterLength[] from ipxcp.c */
static const uint8_t g_desired_param[MAX_DESIRED_PARAMETERS] = {
    IPX_NETWORK_NUMBER,
    IPX_NODE_NUMBER,
    IPX_COMPRESSION_PROTOCOL
};

static const uint16_t g_desired_param_len[MAX_DESIRED_PARAMETERS] = {
    IPX_NETWORK_NUMBER_LEN,
    IPX_NODE_NUMBER_LEN,
    IPX_COMPRESSION_PROTOCOL_LEN
};

static IPXCP_GLOBAL_CFG g_cfg;
static IPXCP_SESSION    g_sessions[IPXCP_MAX_SESSIONS];
static IPXCP_CFGQ_ITEM  g_cfgq[IPXCP_MAX_CONFIG_QUEUE];
static uint32_t         g_cfgq_count = 0;
static uint32_t         g_route_nets[IPXCP_MAX_ROUTES];
static uint32_t         g_route_count = 0;
static IPXCP_STATS      g_stats;

static uint32_t g_initialized = 0;
static uint32_t g_client_count = 0;
static uint32_t g_workstation_dialout_active = 0;
static uint32_t g_last_node_assigned = 1;
static uint32_t g_next_wan_net_offset = 0;
static uint32_t g_pending_update_flags = 0;

/* Exported scratch buffers for JS <-> WASM packet exchange */
static uint8_t g_req_buf[IPXCP_BUF_SIZE];
static uint8_t g_res_buf[IPXCP_BUF_SIZE];
static uint8_t g_opt_buf[MAX_OPTION_LENGTH];

/* ------------------------------------------------------------------ */
/* Option validation and lookup (ipxcp.c)                             */
/* ------------------------------------------------------------------ */

static uint32_t valid_option(uint32_t option, uint32_t optlen) {
    /* Bug #74555 fix from ipxcp.c: reject zero-length options immediately */
    if (optlen == 0u) {
        return ERROR_INVALID_OPTLEN;
    }

    switch (option) {
        case IPX_NETWORK_NUMBER:
            return (optlen == IPX_NETWORK_NUMBER_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;

        case IPX_NODE_NUMBER:
            return (optlen == IPX_NODE_NUMBER_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;

        case IPX_ROUTING_PROTOCOL:
            return (optlen >= IPX_ROUTING_PROTOCOL_MIN_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;

        case IPX_ROUTER_NAME:
            return (optlen >= IPX_ROUTER_NAME_MIN_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;

        case IPX_CONFIGURATION_COMPLETE:
            return (optlen == IPX_CONFIGURATION_COMPLETE_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;

        case IPX_COMPRESSION_PROTOCOL:
            if (g_cfg.enable_compression_protocol) {
                return (optlen >= IPX_COMPRESSION_PROTOCOL_LEN) ? ERROR_NO_ERROR : ERROR_INVALID_OPTLEN;
            }
            return ERROR_INVALID_OPTION;

        default:
            return ERROR_INVALID_OPTION;
    }
}

static uint32_t desired_option(uint32_t option, uint32_t *index_out) {
    uint32_t i;
    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        if (option == (uint32_t)g_desired_param[i]) {
            if (index_out != (uint32_t *)0) {
                *index_out = i;
            }
            return 1u;
        }
    }
    return 0u;
}

static uint32_t desired_config_req_length(void) {
    uint32_t i;
    uint32_t len = 0;
    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        len += (uint32_t)g_desired_param_len[i];
    }
    return len;
}

static void set_opt_hdr(uint8_t *dst, uint32_t opttype, uint32_t optlen) {
    dst[OPTIONH_TYPE] = (uint8_t)opttype;
    dst[OPTIONH_LENGTH] = (uint8_t)optlen;
}

static void copy_option(uint8_t *dst, const uint8_t *src) {
    uint32_t optlen = (uint32_t)src[OPTIONH_LENGTH];
    ipx_copy(dst, src, optlen);
}

/* ------------------------------------------------------------------ */
/* Route and node uniqueness helpers (ipxcp.c / options.c)            */
/* ------------------------------------------------------------------ */

static uint32_t is_route(uint32_t net) {
    uint32_t i;
    if (net == 0u) {
        return 0u;
    }
    for (i = 0; i < g_route_count; i++) {
        if (g_route_nets[i] == net) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t get_unique_higher_net(uint32_t oldnet, uint32_t *newnet_out) {
    uint32_t candidate = oldnet;
    uint32_t attempts;
    if (candidate == 0u) {
        candidate = g_cfg.first_wan_net;
        if (candidate == 0u) {
            candidate = 1u;
        }
    } else {
        candidate++;
    }
    for (attempts = 0; attempts < 64u; attempts++) {
        if (candidate == 0u || candidate == 0xFFFFFFFFu) {
            return ERROR_CAN_NOT_COMPLETE;
        }
        if (!is_route(candidate)) {
            *newnet_out = candidate;
            return ERROR_NO_ERROR;
        }
        candidate++;
    }
    return ERROR_CAN_NOT_COMPLETE;
}

static uint32_t node_is_unique(const uint8_t *node, uint32_t exclude_slot) {
    uint32_t i;
    for (i = 0; i < IPXCP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use || !g_sessions[i].in_node_ht) {
            continue;
        }
        if (i == exclude_slot) {
            continue;
        }
        if (ipx_eq(g_sessions[i].remote_node, node, 6u)) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t alloc_wan_net(uint8_t *net_out, uint32_t *index_out) {
    uint32_t pool = g_cfg.wan_net_pool_size;
    uint32_t i;
    if (pool == 0u) {
        pool = 256u;
    }
    if (g_cfg.enable_global_wan_net) {
        put_be32(net_out, g_cfg.first_wan_net);
        *index_out = 0u;
        return ERROR_NO_ERROR;
    }
    for (i = 0; i < pool; i++) {
        uint32_t idx = (g_next_wan_net_offset + i) % pool;
        uint32_t candidate = g_cfg.first_wan_net + idx;
        if (candidate != 0u && !is_route(candidate)) {
            put_be32(net_out, candidate);
            *index_out = idx;
            g_next_wan_net_offset = (idx + 1u) % pool;
            return ERROR_NO_ERROR;
        }
    }
    return ERROR_CAN_NOT_COMPLETE;
}

/* ------------------------------------------------------------------ */
/* Option handlers ported from options.c                              */
/* ------------------------------------------------------------------ */

static void set_network_nak(uint8_t *resptr, IPXCP_SESSION *ctx) {
    set_opt_hdr(resptr, IPX_NETWORK_NUMBER, IPX_NETWORK_NUMBER_LEN);
    ipx_copy(resptr + OPTIONH_DATA, ctx->network, 4u);
    ctx->net_nak_sent++;
}

static void set_node_nak(uint8_t *resptr, IPXCP_SESSION *ctx) {
    set_opt_hdr(resptr, IPX_NODE_NUMBER, IPX_NODE_NUMBER_LEN);
    ipx_copy(resptr + OPTIONH_DATA, ctx->remote_node, 6u);
}

static uint32_t network_number_handler(
    uint8_t *optptr,
    IPXCP_SESSION *ctx,
    uint8_t *resptr,
    uint32_t action
) {
    uint32_t recvdnet;
    uint32_t localnet;
    uint32_t newnet;

    switch (action) {
        case SNDREQ_OPTION:
            set_opt_hdr(optptr, IPX_NETWORK_NUMBER, IPX_NETWORK_NUMBER_LEN);
            ipx_copy(optptr + OPTIONH_DATA, ctx->network, 4u);
            return 1u;

        case RCVNAK_OPTION:
            ctx->net_nak_rcvd++;
            recvdnet = get_be32(optptr + OPTIONH_DATA);
            localnet = get_be32(ctx->network);
            if (recvdnet > localnet) {
                if (is_route(recvdnet)) {
                    g_stats.net_conflict_count++;
                    if (get_unique_higher_net(recvdnet, &newnet) == ERROR_NO_ERROR) {
                        put_be32(ctx->network, newnet);
                    }
                } else {
                    if ((ctx->interface_type == IF_TYPE_WAN_WORKSTATION) &&
                        g_cfg.enable_global_wan_net) {
                        /* Cannot change global WAN net */
                        return 1u;
                    }
                    ipx_copy(ctx->network, optptr + OPTIONH_DATA, 4u);
                }
            }
            return 1u;

        case RCVACK_OPTION:
            return ipx_eq(ctx->network, optptr + OPTIONH_DATA, 4u);

        case RCVREQ_OPTION:
            if (ctx->route_state == ROUTE_ACTIVATED) {
                if (!ipx_eq(ctx->network, optptr + OPTIONH_DATA, 4u)) {
                    set_network_nak(resptr, ctx);
                    return 0u;
                }
                return 1u;
            }
            recvdnet = get_be32(optptr + OPTIONH_DATA);
            localnet = get_be32(ctx->network);

            if ((recvdnet == 0u) &&
                ((ctx->interface_type == IF_TYPE_STANDALONE_WORKSTATION_DIALOUT) ||
                 (ctx->interface_type == IF_TYPE_ROUTER_WORKSTATION_DIALOUT))) {
                if (get_unique_higher_net(0u, &newnet) == ERROR_NO_ERROR) {
                    put_be32(ctx->network, newnet);
                }
                set_network_nak(resptr, ctx);
                return 0u;
            }
            if (recvdnet > localnet) {
                if (is_route(recvdnet)) {
                    g_stats.net_conflict_count++;
                    if (get_unique_higher_net(recvdnet, &newnet) == ERROR_NO_ERROR) {
                        put_be32(ctx->network, newnet);
                    }
                    set_network_nak(resptr, ctx);
                    return 0u;
                }
                if ((ctx->interface_type == IF_TYPE_WAN_WORKSTATION) &&
                    g_cfg.enable_global_wan_net) {
                    g_stats.net_conflict_count++;
                    set_network_nak(resptr, ctx);
                    return 0u;
                }
                ipx_copy(ctx->network, optptr + OPTIONH_DATA, 4u);
                return 1u;
            }
            if (recvdnet < localnet) {
                set_network_nak(resptr, ctx);
                return 0u;
            }
            return 1u;

        case SNDNAK_OPTION:
            set_network_nak(resptr, ctx);
            return 0u;

        default:
            return 0u;
    }
}

static uint32_t node_number_handler(
    uint8_t *optptr,
    IPXCP_SESSION *ctx,
    uint32_t slot,
    uint8_t *resptr,
    uint32_t action
) {
    switch (action) {
        case SNDREQ_OPTION:
            set_opt_hdr(optptr, IPX_NODE_NUMBER, IPX_NODE_NUMBER_LEN);
            ipx_copy(optptr + OPTIONH_DATA, ctx->local_node, 6u);
            return 1u;

        case RCVNAK_OPTION:
            /* Server ignores client suggestion for server local node */
            if (!ctx->connection_client) {
                return 1u;
            }
            ipx_copy(ctx->local_node, optptr + OPTIONH_DATA, 6u);
            return 1u;

        case RCVACK_OPTION:
            return ipx_eq(ctx->local_node, optptr + OPTIONH_DATA, 6u);

        case RCVREQ_OPTION:
            if (ctx->route_state == ROUTE_ACTIVATED) {
                if (!ipx_eq(ctx->remote_node, optptr + OPTIONH_DATA, 6u)) {
                    set_node_nak(resptr, ctx);
                    return 0u;
                }
                return 1u;
            }
            if (ipx_eq(optptr + OPTIONH_DATA, g_nullnode, 6u)) {
                set_node_nak(resptr, ctx);
                return 0u;
            }
            if ((g_cfg.accept_remote_node_number == 0u) &&
                (ctx->interface_type == IF_TYPE_WAN_WORKSTATION) &&
                !ipx_eq(ctx->remote_node, optptr + OPTIONH_DATA, 6u)) {
                set_node_nak(resptr, ctx);
                return 0u;
            }
            if ((!ctx->connection_client) &&
                (ctx->interface_type == IF_TYPE_WAN_WORKSTATION) &&
                !ipx_eq(ctx->remote_node, optptr + OPTIONH_DATA, 6u) &&
                g_cfg.enable_global_wan_net) {
                if (node_is_unique(optptr + OPTIONH_DATA, slot)) {
                    ipx_copy(ctx->remote_node, optptr + OPTIONH_DATA, 6u);
                    ctx->in_node_ht = 1u;
                    return 1u;
                }
                g_stats.node_conflict_count++;
                set_node_nak(resptr, ctx);
                return 0u;
            }
            ipx_copy(ctx->remote_node, optptr + OPTIONH_DATA, 6u);
            return 1u;

        case SNDNAK_OPTION:
            set_node_nak(resptr, ctx);
            return 0u;

        default:
            return 0u;
    }
}

static uint32_t compression_protocol_handler(
    uint8_t *optptr,
    IPXCP_SESSION *ctx,
    uint8_t *resptr,
    uint32_t action
) {
    uint16_t proto;

    switch (action) {
        case SNDREQ_OPTION:
            set_opt_hdr(optptr, IPX_COMPRESSION_PROTOCOL, IPX_COMPRESSION_PROTOCOL_LEN);
            put_be16(optptr + OPTIONH_DATA, (uint16_t)TELEBIT_COMPRESSED_IPX);
            return 1u;

        case RCVNAK_OPTION:
            /* Remote supports a different compression protocol; ignore */
            return 1u;

        case RCVACK_OPTION:
            proto = get_be16(optptr + OPTIONH_DATA);
            if (proto != (uint16_t)TELEBIT_COMPRESSED_IPX) {
                return 0u;
            }
            ctx->recv_compression = 1u;
            return 1u;

        case RCVREQ_OPTION:
            proto = get_be16(optptr + OPTIONH_DATA);
            if (proto != (uint16_t)TELEBIT_COMPRESSED_IPX) {
                if (resptr != (uint8_t *)0) {
                    set_opt_hdr(resptr, IPX_COMPRESSION_PROTOCOL, IPX_COMPRESSION_PROTOCOL_LEN);
                    put_be16(resptr + OPTIONH_DATA, (uint16_t)TELEBIT_COMPRESSED_IPX);
                }
                return 0u;
            }
            ctx->send_compression = 1u;
            return 1u;

        default:
            return 0u;
    }
}

static uint32_t routing_protocol_handler(
    uint8_t *optptr,
    uint8_t *resptr,
    uint32_t action
) {
    uint16_t proto;

    switch (action) {
        case SNDREQ_OPTION:
            set_opt_hdr(optptr, IPX_ROUTING_PROTOCOL, IPX_ROUTING_PROTOCOL_MIN_LEN);
            put_be16(optptr + OPTIONH_DATA, (uint16_t)RIP_SAP_ROUTING);
            return 1u;

        case RCVNAK_OPTION:
            return 1u;

        case RCVACK_OPTION:
            proto = get_be16(optptr + OPTIONH_DATA);
            return (proto == (uint16_t)RIP_SAP_ROUTING) ? 1u : 0u;

        case RCVREQ_OPTION:
            proto = get_be16(optptr + OPTIONH_DATA);
            if (proto != (uint16_t)RIP_SAP_ROUTING) {
                if (resptr != (uint8_t *)0) {
                    set_opt_hdr(resptr, IPX_ROUTING_PROTOCOL, IPX_ROUTING_PROTOCOL_MIN_LEN);
                    put_be16(resptr + OPTIONH_DATA, (uint16_t)RIP_SAP_ROUTING);
                }
                return 0u;
            }
            return 1u;

        case SNDNAK_OPTION:
            set_opt_hdr(resptr, IPX_ROUTING_PROTOCOL, IPX_ROUTING_PROTOCOL_MIN_LEN);
            put_be16(resptr + OPTIONH_DATA, (uint16_t)RIP_SAP_ROUTING);
            return 0u;

        default:
            return 0u;
    }
}

static uint32_t config_complete_handler(
    uint8_t *optptr,
    uint8_t *resptr,
    uint32_t action
) {
    switch (action) {
        case SNDREQ_OPTION:
            set_opt_hdr(optptr, IPX_CONFIGURATION_COMPLETE, IPX_CONFIGURATION_COMPLETE_LEN);
            return 1u;

        case RCVNAK_OPTION:
        case RCVREQ_OPTION:
        case RCVACK_OPTION:
            return 1u;

        case SNDNAK_OPTION:
            set_opt_hdr(resptr, IPX_CONFIGURATION_COMPLETE, IPX_CONFIGURATION_COMPLETE_LEN);
            return 0u;

        default:
            return 0u;
    }
}

static uint32_t dispatch_option(
    uint32_t option,
    uint8_t *optptr,
    IPXCP_SESSION *ctx,
    uint32_t slot,
    uint8_t *resptr,
    uint32_t action
) {
    switch (option) {
        case IPX_NETWORK_NUMBER:
            return network_number_handler(optptr, ctx, resptr, action);
        case IPX_NODE_NUMBER:
            return node_number_handler(optptr, ctx, slot, resptr, action);
        case IPX_COMPRESSION_PROTOCOL:
            return compression_protocol_handler(optptr, ctx, resptr, action);
        case IPX_ROUTING_PROTOCOL:
            return routing_protocol_handler(optptr, resptr, action);
        case IPX_CONFIGURATION_COMPLETE:
            return config_complete_handler(optptr, resptr, action);
        default:
            return 1u;
    }
}

/* ------------------------------------------------------------------ */
/* Config queue flush (ipxcp.c IpxcpUpdateQueuedGlobalConfig)         */
/* ------------------------------------------------------------------ */

static void flush_config_queue(void) {
    uint32_t i;
    uint32_t flags = 0;

    for (i = 0; i < g_cfgq_count; i++) {
        IPXCP_CFGQ_ITEM *item = &g_cfgq[i];
        switch (item->code) {
            case CQC_ENABLE_GLOBAL_WAN_NET:
                g_cfg.enable_global_wan_net = item->value ? 1u : 0u;
                flags |= FLAG_UPDATE_ROUTER | FLAG_UPDATE_WANNET;
                break;
            case CQC_FIRST_WAN_NET:
                g_cfg.first_wan_net = item->value;
                flags |= FLAG_UPDATE_WANNET;
                break;
            case CQC_ENABLE_AUTO_WAN_NET_ALLOCATION:
                g_cfg.enable_auto_wan_net_allocation = item->value ? 1u : 0u;
                flags |= FLAG_UPDATE_WANNET;
                break;
            case CQC_ACCEPT_REMOTE_NODE_NUMBER:
                g_cfg.accept_remote_node_number = item->value ? 1u : 0u;
                break;
            case CQC_FIRST_WAN_NODE:
                ipx_copy(g_cfg.specific_node, item->node, 6u);
                g_last_node_assigned = get_be32(&g_cfg.specific_node[2]);
                break;
            case CQC_ENABLE_COMPRESSION_PROTOCOL:
                g_cfg.enable_compression_protocol = item->value ? 1u : 0u;
                break;
            case CQC_SINGLE_CLIENT_DIALOUT:
                g_cfg.single_client_dialout = item->value ? 1u : 0u;
                break;
            case CQC_WAN_NET_POOL_SIZE:
                g_cfg.wan_net_pool_size = item->value;
                flags |= FLAG_UPDATE_WANNET;
                break;
            default:
                break;
        }
    }

    if (flags & FLAG_UPDATE_WANNET) {
        g_next_wan_net_offset = 0;
    }
    g_pending_update_flags |= flags;
    g_cfgq_count = 0;
}

static uint32_t get_session(uint32_t slot, IPXCP_SESSION **out) {
    if (slot >= IPXCP_MAX_SESSIONS || !g_sessions[slot].in_use) {
        return 0u;
    }
    *out = &g_sessions[slot];
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipxcp_init(void) {
    uint32_t i;

    ipx_zero((uint8_t *)&g_cfg, (uint32_t)sizeof(g_cfg));
    ipx_zero((uint8_t *)g_sessions, (uint32_t)sizeof(g_sessions));
    ipx_zero((uint8_t *)g_cfgq, (uint32_t)sizeof(g_cfgq));
    ipx_zero((uint8_t *)g_route_nets, (uint32_t)sizeof(g_route_nets));
    ipx_zero((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    ipx_zero(g_req_buf, IPXCP_BUF_SIZE);
    ipx_zero(g_res_buf, IPXCP_BUF_SIZE);
    ipx_zero(g_opt_buf, MAX_OPTION_LENGTH);

    /* Default NT 5.1 global config values */
    g_cfg.router_started = 1u;
    g_cfg.enable_global_wan_net = 0u;
    g_cfg.single_client_dialout = 1u;
    g_cfg.first_wan_net = 0x00010001u;
    g_cfg.wan_net_pool_size = 256u;
    g_cfg.enable_unnumbered_wan_links = 0u;
    g_cfg.enable_auto_wan_net_allocation = 1u;
    g_cfg.enable_compression_protocol = 1u;
    g_cfg.enable_ipxwan_for_workstation_dialout = 0u;
    g_cfg.accept_remote_node_number = 1u;
    g_cfg.assign_specific_node = 0u;
    for (i = 0; i < 6u; i++) {
        g_cfg.specific_node[i] = 0u;
    }

    g_cfgq_count = 0;
    g_route_count = 0;
    g_client_count = 0;
    g_workstation_dialout_active = 0;
    g_last_node_assigned = 1u;
    g_next_wan_net_offset = 0;
    g_pending_update_flags = 0;
    g_initialized = 1u;

    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_get_protocol_id(void) {
    return PPP_IPXCP_PROTOCOL;
}

WASM_EXPORT uint32_t rasipxcp_get_req_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_req_buf;
}

WASM_EXPORT uint32_t rasipxcp_get_res_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_res_buf;
}

WASM_EXPORT uint32_t rasipxcp_get_buf_size(void) {
    return IPXCP_BUF_SIZE;
}

WASM_EXPORT uint32_t rasipxcp_get_max_sessions(void) {
    return IPXCP_MAX_SESSIONS;
}

WASM_EXPORT uint32_t rasipxcp_valid_option(uint32_t option, uint32_t optlen) {
    if (!g_initialized) {
        rasipxcp_init();
    }
    return valid_option(option, optlen);
}

WASM_EXPORT uint32_t rasipxcp_desired_option(uint32_t option) {
    return desired_option(option, (uint32_t *)0);
}

WASM_EXPORT uint32_t rasipxcp_desired_req_length(void) {
    return desired_config_req_length();
}

WASM_EXPORT uint32_t rasipxcp_set_global_param(uint32_t code, uint32_t value) {
    if (!g_initialized) {
        rasipxcp_init();
    }
    switch (code) {
        case CQC_THIS_MACHINE_ONLY:
            g_cfg.this_machine_only = value ? 1u : 0u;
            return ERROR_NO_ERROR;
        case CQC_ENABLE_GLOBAL_WAN_NET:
            if (g_client_count == 0u) {
                g_cfg.enable_global_wan_net = value ? 1u : 0u;
                g_pending_update_flags |= FLAG_UPDATE_ROUTER | FLAG_UPDATE_WANNET;
                return ERROR_NO_ERROR;
            }
            break;
        case CQC_SINGLE_CLIENT_DIALOUT:
            g_cfg.single_client_dialout = value ? 1u : 0u;
            return ERROR_NO_ERROR;
        case CQC_FIRST_WAN_NET:
            if (g_client_count == 0u) {
                g_cfg.first_wan_net = value;
                g_next_wan_net_offset = 0;
                g_pending_update_flags |= FLAG_UPDATE_WANNET;
                return ERROR_NO_ERROR;
            }
            break;
        case CQC_WAN_NET_POOL_SIZE:
            g_cfg.wan_net_pool_size = value;
            g_next_wan_net_offset = 0;
            return ERROR_NO_ERROR;
        case CQC_ENABLE_UNNUMBERED_WAN_LINKS:
            g_cfg.enable_unnumbered_wan_links = value ? 1u : 0u;
            return ERROR_NO_ERROR;
        case CQC_ENABLE_AUTO_WAN_NET_ALLOCATION:
            if (g_client_count == 0u) {
                g_cfg.enable_auto_wan_net_allocation = value ? 1u : 0u;
                g_pending_update_flags |= FLAG_UPDATE_WANNET;
                return ERROR_NO_ERROR;
            }
            break;
        case CQC_ENABLE_COMPRESSION_PROTOCOL:
            g_cfg.enable_compression_protocol = value ? 1u : 0u;
            return ERROR_NO_ERROR;
        case CQC_ENABLE_IPXWAN_FOR_WORKST_OUT:
            g_cfg.enable_ipxwan_for_workstation_dialout = value ? 1u : 0u;
            return ERROR_NO_ERROR;
        case CQC_ACCEPT_REMOTE_NODE_NUMBER:
            if (g_client_count == 0u) {
                g_cfg.accept_remote_node_number = value ? 1u : 0u;
                return ERROR_NO_ERROR;
            }
            break;
        default:
            return ERROR_INVALID_PARAMETER;
    }

    /* Delay update while clients are connected (configq.h behavior) */
    if (g_cfgq_count >= IPXCP_MAX_CONFIG_QUEUE) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_cfgq[g_cfgq_count].code = code;
    g_cfgq[g_cfgq_count].value = value;
    ipx_zero(g_cfgq[g_cfgq_count].node, 6u);
    g_cfgq_count++;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_set_router_started(uint32_t started) {
    if (!g_initialized) {
        rasipxcp_init();
    }
    g_cfg.router_started = started ? 1u : 0u;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_add_route(uint32_t network) {
    uint32_t i;
    if (!g_initialized) {
        rasipxcp_init();
    }
    if (network == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < g_route_count; i++) {
        if (g_route_nets[i] == network) {
            return ERROR_NO_ERROR;
        }
    }
    if (g_route_count >= IPXCP_MAX_ROUTES) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_route_nets[g_route_count++] = network;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_clear_routes(void) {
    g_route_count = 0;
    ipx_zero((uint8_t *)g_route_nets, (uint32_t)sizeof(g_route_nets));
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_get_cfg_queue_count(void) {
    return g_cfgq_count;
}

WASM_EXPORT uint32_t rasipxcp_get_pending_update_flags(void) {
    return g_pending_update_flags;
}

/* ------------------------------------------------------------------ */
/* Session lifecycle (IpxCpBegin/End/ThisLayerUp/ThisLayerDown/Reset) */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipxcp_begin(
    uint32_t slot,
    uint32_t interface_index,
    uint32_t interface_type,
    uint32_t is_server,
    uint32_t ipxwan_required,
    uint32_t client_node_seed
) {
    IPXCP_SESSION *ctx;
    uint32_t i;
    uint32_t err;

    if (!g_initialized) {
        rasipxcp_init();
    }
    if (slot >= IPXCP_MAX_SESSIONS) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_sessions[slot].in_use) {
        return ERROR_INVALID_PARAMETER;
    }
    if (interface_type == IF_TYPE_OTHER || interface_type > IF_TYPE_STANDALONE_WORKSTATION_DIALOUT) {
        return ERROR_CAN_NOT_COMPLETE;
    }
    if ((interface_type == IF_TYPE_ROUTER_WORKSTATION_DIALOUT) ||
        (interface_type == IF_TYPE_STANDALONE_WORKSTATION_DIALOUT)) {
        if (g_cfg.single_client_dialout && g_workstation_dialout_active) {
            return ERROR_IPXCP_DIALOUT_ALREADY_ACTIVE;
        }
    }
    if (is_server && !g_cfg.router_started) {
        return ERROR_CAN_NOT_COMPLETE;
    }

    ctx = &g_sessions[slot];
    ipx_zero((uint8_t *)ctx, (uint32_t)sizeof(*ctx));
    ctx->in_use = 1u;
    ctx->interface_index = interface_index;
    ctx->interface_type = interface_type;
    ctx->connection_id = slot + 1u;
    ctx->h_port = slot + 100u;
    ctx->route_state = ROUTE_ALLOCATED;
    ctx->ipxwan_state = IPXWAN_NOT_STARTED;
    ctx->ipxwan_config_required = ipxwan_required ? 1u : 0u;
    ctx->allocated_net_index = INVALID_NETWORK_INDEX;
    ctx->ipx_connection_handle = 0xFFFFFFFFu;
    ctx->compression_protocol = (uint16_t)TELEBIT_COMPRESSED_IPX;

    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        ctx->desired_negotiable[i] = 1u;
    }
    if (!g_cfg.enable_compression_protocol) {
        ctx->desired_negotiable[IPX_COMPRESSION_PROTOCOL_INDEX] = 0u;
    }

    if (is_server) {
        /* DIALIN setup from IpxCpBegin */
        if (!ctx->ipxwan_config_required) {
            err = alloc_wan_net(ctx->network, &ctx->allocated_net_index);
            if (err != ERROR_NO_ERROR) {
                ipx_zero((uint8_t *)ctx, (uint32_t)sizeof(*ctx));
                return err;
            }
            ctx->local_node[5] = 1u;

            if (g_cfg.assign_specific_node) {
                ipx_copy(ctx->remote_node, g_cfg.specific_node, 6u);
            } else {
                g_last_node_assigned++;
                ctx->remote_node[0] = 0x02u;
                ctx->remote_node[1] = 0xEEu;
                put_be32(&ctx->remote_node[2], g_last_node_assigned);
            }

            if ((ctx->interface_type == IF_TYPE_WAN_WORKSTATION) &&
                g_cfg.enable_global_wan_net) {
                uint32_t guard;
                for (guard = 0; guard < IPXCP_MAX_SESSIONS + 4u; guard++) {
                    if (node_is_unique(ctx->remote_node, slot)) {
                        break;
                    }
                    g_last_node_assigned++;
                    put_be32(&ctx->remote_node[2], g_last_node_assigned);
                }
                ctx->in_node_ht = 1u;
            }
        } else if (ctx->interface_type == IF_TYPE_WAN_WORKSTATION) {
            g_last_node_assigned++;
            ctx->remote_node[0] = 0x02u;
            ctx->remote_node[1] = 0xEEu;
            put_be32(&ctx->remote_node[2], g_last_node_assigned);
            if (g_cfg.enable_global_wan_net) {
                ctx->in_node_ht = 1u;
            }
        }
        ctx->connection_client = 0u;
    } else {
        /* DIALOUT setup from IpxCpBegin */
        if (!ctx->ipxwan_config_required) {
            ipx_copy(ctx->network, g_nullnet, 4u);
            ctx->remote_node[5] = 1u;
            ctx->local_node[0] = 0x02u;
            ctx->local_node[1] = 0xEEu;
            put_be32(&ctx->local_node[2], client_node_seed ? client_node_seed : (slot + 1u));
        }
        ctx->connection_client = 1u;
        if ((ctx->interface_type == IF_TYPE_ROUTER_WORKSTATION_DIALOUT) ||
            (ctx->interface_type == IF_TYPE_STANDALONE_WORKSTATION_DIALOUT)) {
            g_workstation_dialout_active++;
        }
    }

    g_stats.sessions_begun++;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_end(uint32_t slot) {
    IPXCP_SESSION *ctx;
    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ctx->connection_client) {
        if (((ctx->interface_type == IF_TYPE_ROUTER_WORKSTATION_DIALOUT) ||
             (ctx->interface_type == IF_TYPE_STANDALONE_WORKSTATION_DIALOUT)) &&
            g_workstation_dialout_active > 0u) {
            g_workstation_dialout_active--;
        }
    }
    ipx_zero((uint8_t *)ctx, (uint32_t)sizeof(*ctx));
    g_stats.sessions_ended++;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_this_layer_up(uint32_t slot) {
    IPXCP_SESSION *ctx;
    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_client_count++;
    g_stats.layer_up_count++;

    if (ctx->ipxwan_config_required) {
        switch (ctx->ipxwan_state) {
            case IPXWAN_NOT_STARTED:
                ctx->route_state = ROUTE_ACTIVATED;
                ctx->ipxwan_state = IPXWAN_ACTIVE;
                return PENDING;
            case IPXWAN_ACTIVE:
                return PENDING;
            default:
                return ctx->ipxwan_config_result;
        }
    }

    if (ctx->route_state != ROUTE_ALLOCATED) {
        return ERROR_NO_ERROR;
    }
    ctx->route_state = ROUTE_ACTIVATED;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_this_layer_down(uint32_t slot) {
    IPXCP_SESSION *ctx;
    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_client_count > 0u) {
        g_client_count--;
    }
    g_stats.layer_down_count++;
    ctx->route_state = ROUTE_ALLOCATED;
    if (g_client_count == 0u && g_cfgq_count > 0u) {
        flush_config_queue();
    }
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_reset(uint32_t slot) {
    IPXCP_SESSION *ctx;
    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* Option builders & parsers (network, node, routing, comp, name)     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipxcp_build_network_option(uint32_t ptr, uint32_t network) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    set_opt_hdr(dst, IPX_NETWORK_NUMBER, IPX_NETWORK_NUMBER_LEN);
    put_be32(dst + OPTIONH_DATA, network);
    return IPX_NETWORK_NUMBER_LEN;
}

WASM_EXPORT uint32_t rasipxcp_build_node_option(uint32_t ptr, uint32_t hi16, uint32_t lo32) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    set_opt_hdr(dst, IPX_NODE_NUMBER, IPX_NODE_NUMBER_LEN);
    put_be16(dst + OPTIONH_DATA, (uint16_t)(hi16 & 0xFFFFu));
    put_be32(dst + OPTIONH_DATA + 2u, lo32);
    return IPX_NODE_NUMBER_LEN;
}

WASM_EXPORT uint32_t rasipxcp_build_compression_option(uint32_t ptr, uint32_t proto) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    set_opt_hdr(dst, IPX_COMPRESSION_PROTOCOL, IPX_COMPRESSION_PROTOCOL_LEN);
    put_be16(dst + OPTIONH_DATA, (uint16_t)(proto & 0xFFFFu));
    return IPX_COMPRESSION_PROTOCOL_LEN;
}

WASM_EXPORT uint32_t rasipxcp_build_routing_option(uint32_t ptr, uint32_t proto) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    set_opt_hdr(dst, IPX_ROUTING_PROTOCOL, IPX_ROUTING_PROTOCOL_MIN_LEN);
    put_be16(dst + OPTIONH_DATA, (uint16_t)(proto & 0xFFFFu));
    return IPX_ROUTING_PROTOCOL_MIN_LEN;
}

WASM_EXPORT uint32_t rasipxcp_build_router_name_option(uint32_t ptr, uint32_t name_ptr, uint32_t name_len) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    const uint8_t *src = (const uint8_t *)(unsigned long)name_ptr;
    uint32_t n = name_len;
    if (n == 0u) {
        return 0u;
    }
    if (n > IPXCP_MAX_ROUTER_NAME) {
        n = IPXCP_MAX_ROUTER_NAME;
    }
    set_opt_hdr(dst, IPX_ROUTER_NAME, n + 2u);
    ipx_copy(dst + OPTIONH_DATA, src, n);
    return n + 2u;
}

WASM_EXPORT uint32_t rasipxcp_build_config_complete_option(uint32_t ptr) {
    uint8_t *dst = (uint8_t *)(unsigned long)ptr;
    set_opt_hdr(dst, IPX_CONFIGURATION_COMPLETE, IPX_CONFIGURATION_COMPLETE_LEN);
    return IPX_CONFIGURATION_COMPLETE_LEN;
}

WASM_EXPORT uint32_t rasipxcp_parse_network_option(uint32_t ptr) {
    const uint8_t *src = (const uint8_t *)(unsigned long)ptr;
    if (src[OPTIONH_TYPE] != IPX_NETWORK_NUMBER || src[OPTIONH_LENGTH] != IPX_NETWORK_NUMBER_LEN) {
        return 0xFFFFFFFFu;
    }
    return get_be32(src + OPTIONH_DATA);
}

WASM_EXPORT uint32_t rasipxcp_parse_node_hi16(uint32_t ptr) {
    const uint8_t *src = (const uint8_t *)(unsigned long)ptr;
    if (src[OPTIONH_TYPE] != IPX_NODE_NUMBER || src[OPTIONH_LENGTH] != IPX_NODE_NUMBER_LEN) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)get_be16(src + OPTIONH_DATA);
}

WASM_EXPORT uint32_t rasipxcp_parse_node_lo32(uint32_t ptr) {
    const uint8_t *src = (const uint8_t *)(unsigned long)ptr;
    if (src[OPTIONH_TYPE] != IPX_NODE_NUMBER || src[OPTIONH_LENGTH] != IPX_NODE_NUMBER_LEN) {
        return 0xFFFFFFFFu;
    }
    return get_be32(src + OPTIONH_DATA + 2u);
}

WASM_EXPORT uint32_t rasipxcp_parse_u16_option(uint32_t ptr, uint32_t expected_type) {
    const uint8_t *src = (const uint8_t *)(unsigned long)ptr;
    if ((uint32_t)src[OPTIONH_TYPE] != expected_type || src[OPTIONH_LENGTH] < 4u) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)get_be16(src + OPTIONH_DATA);
}

/* ------------------------------------------------------------------ */
/* Core IPXCP state machine (ipxcp.c)                                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipxcp_make_config_request(
    uint32_t slot,
    uint32_t req_id,
    uint32_t buf_ptr,
    uint32_t buf_len
) {
    IPXCP_SESSION *ctx;
    uint8_t *req = (uint8_t *)(unsigned long)buf_ptr;
    uint32_t cnfglen = PPP_CONFIG_HDR_LEN;
    uint32_t i;

    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ctx->route_state == NO_ROUTE) {
        return ERROR_NO_NETWORK;
    }
    if (buf_len < desired_config_req_length() + PPP_CONFIG_HDR_LEN) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    req[0] = (uint8_t)CONFIG_REQ;
    req[1] = (uint8_t)(req_id & 0xFFu);

    if (ctx->ipxwan_config_required) {
        put_be16(req + 2u, (uint16_t)cnfglen);
        g_stats.reqs_built++;
        return ERROR_NO_ERROR;
    }

    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        uint32_t opt;
        uint32_t optlen;
        if (!ctx->desired_negotiable[i]) {
            continue;
        }
        opt = (uint32_t)g_desired_param[i];
        dispatch_option(opt, req + cnfglen, ctx, slot, (uint8_t *)0, SNDREQ_OPTION);
        optlen = (uint32_t)req[cnfglen + OPTIONH_LENGTH];
        cnfglen += optlen;
    }

    put_be16(req + 2u, (uint16_t)cnfglen);
    g_stats.reqs_built++;
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_make_config_result(
    uint32_t slot,
    uint32_t rcv_ptr,
    uint32_t res_ptr,
    uint32_t res_cap,
    uint32_t reject_naks
) {
    IPXCP_SESSION *ctx;
    uint8_t *rcv = (uint8_t *)(unsigned long)rcv_ptr;
    uint8_t *res = (uint8_t *)(unsigned long)res_ptr;
    uint32_t cnfglen;
    uint32_t rcvlen;
    uint32_t reslen;
    uint32_t i;
    uint32_t desired_req[MAX_DESIRED_PARAMETERS];
    uint32_t all_desired;

    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ctx->route_state == NO_ROUTE) {
        return ERROR_NO_NETWORK;
    }

    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        desired_req[i] = ctx->desired_negotiable[i] ? 0u : 1u;
    }

    cnfglen = (uint32_t)get_be16(rcv + 2u);
    if (cnfglen < PPP_CONFIG_HDR_LEN || res_cap < cnfglen) {
        g_stats.invalid_packet_count++;
        return ERROR_PPP_INVALID_PACKET;
    }

    g_stats.reqs_processed++;
    res[0] = (uint8_t)CONFIG_ACK;
    res[1] = rcv[1];

    if (ctx->ipxwan_config_required) {
        if (cnfglen > PPP_CONFIG_HDR_LEN) {
            res[0] = (uint8_t)CONFIG_REJ;
            reslen = PPP_CONFIG_HDR_LEN;
            for (rcvlen = PPP_CONFIG_HDR_LEN; rcvlen < cnfglen; ) {
                uint32_t optlen = (uint32_t)rcv[rcvlen + OPTIONH_LENGTH];
                if (optlen == 0u || rcvlen + optlen > cnfglen) {
                    g_stats.not_converging_count++;
                    return ERROR_PPP_NOT_CONVERGING;
                }
                copy_option(res + reslen, rcv + rcvlen);
                reslen += optlen;
                rcvlen += optlen;
            }
            put_be16(res + 2u, (uint16_t)reslen);
            g_stats.rejs_sent++;
        } else {
            put_be16(res + 2u, (uint16_t)PPP_CONFIG_HDR_LEN);
            g_stats.acks_sent++;
        }
        return ERROR_NO_ERROR;
    }

    for (rcvlen = PPP_CONFIG_HDR_LEN, reslen = PPP_CONFIG_HDR_LEN; rcvlen < cnfglen; ) {
        uint32_t opt;
        uint32_t optlen;
        uint32_t rc;
        uint32_t idx;

        if (rcvlen + 2u > cnfglen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        opt = (uint32_t)rcv[rcvlen + OPTIONH_TYPE];
        optlen = (uint32_t)rcv[rcvlen + OPTIONH_LENGTH];
        if (optlen == 0u || rcvlen + optlen > cnfglen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }

        switch ((uint32_t)res[0]) {
            case CONFIG_ACK:
                rc = valid_option(opt, optlen);
                if (rc != ERROR_NO_ERROR) {
                    if (rc == ERROR_INVALID_OPTLEN) {
                        g_stats.not_converging_count++;
                        return ERROR_PPP_NOT_CONVERGING;
                    }
                    res[0] = (uint8_t)CONFIG_REJ;
                    reslen = PPP_CONFIG_HDR_LEN;
                    copy_option(res + reslen, rcv + rcvlen);
                    reslen += optlen;
                    break;
                }
                if (desired_option(opt, &idx)) {
                    desired_req[idx] = 1u;
                    if (!dispatch_option(opt, rcv + rcvlen, ctx, slot, g_opt_buf, RCVREQ_OPTION)) {
                        if (ctx->route_state == ROUTE_ACTIVATED) {
                            g_stats.not_converging_count++;
                            return ERROR_PPP_NOT_CONVERGING;
                        }
                        if ((opt == IPX_NETWORK_NUMBER) &&
                            (ctx->net_nak_sent >= MAX_NET_NUMBER_NAKS_SENT)) {
                            g_stats.not_converging_count++;
                            return ERROR_PPP_NOT_CONVERGING;
                        }
                        if (reject_naks) {
                            res[0] = (uint8_t)CONFIG_REJ;
                            reslen = PPP_CONFIG_HDR_LEN;
                            copy_option(res + reslen, rcv + rcvlen);
                            reslen += optlen;
                            break;
                        }
                        res[0] = (uint8_t)CONFIG_NAK;
                        reslen = PPP_CONFIG_HDR_LEN;
                        copy_option(res + reslen, g_opt_buf);
                        reslen += (uint32_t)g_opt_buf[OPTIONH_LENGTH];
                        break;
                    }
                } else if (opt == IPX_ROUTER_NAME) {
                    uint32_t nlen = optlen - 2u;
                    if (nlen > IPXCP_MAX_ROUTER_NAME) {
                        nlen = IPXCP_MAX_ROUTER_NAME;
                    }
                    ipx_copy(ctx->router_name, rcv + rcvlen + OPTIONH_DATA, nlen);
                    ctx->router_name_len = nlen;
                }
                copy_option(res + reslen, rcv + rcvlen);
                reslen += optlen;
                break;

            case CONFIG_NAK:
                rc = valid_option(opt, optlen);
                if (rc != ERROR_NO_ERROR) {
                    if (rc == ERROR_INVALID_OPTLEN) {
                        g_stats.not_converging_count++;
                        return ERROR_PPP_NOT_CONVERGING;
                    }
                    res[0] = (uint8_t)CONFIG_REJ;
                    reslen = PPP_CONFIG_HDR_LEN;
                    copy_option(res + reslen, rcv + rcvlen);
                    reslen += optlen;
                    break;
                }
                if (desired_option(opt, &idx)) {
                    desired_req[idx] = 1u;
                    if (!dispatch_option(opt, rcv + rcvlen, ctx, slot, res + reslen, RCVREQ_OPTION)) {
                        reslen += (uint32_t)res[reslen + OPTIONH_LENGTH];
                        if ((opt == IPX_NETWORK_NUMBER) &&
                            (ctx->net_nak_sent >= MAX_NET_NUMBER_NAKS_SENT)) {
                            g_stats.not_converging_count++;
                            return ERROR_PPP_NOT_CONVERGING;
                        }
                    }
                }
                break;

            case CONFIG_REJ:
                rc = valid_option(opt, optlen);
                if (rc != ERROR_NO_ERROR) {
                    if (rc == ERROR_INVALID_OPTLEN) {
                        g_stats.not_converging_count++;
                        return ERROR_PPP_NOT_CONVERGING;
                    }
                    copy_option(res + reslen, rcv + rcvlen);
                    reslen += optlen;
                }
                if (desired_option(opt, &idx)) {
                    desired_req[idx] = 1u;
                }
                break;

            default:
                break;
        }
        rcvlen += optlen;
    }

    all_desired = 1u;
    for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
        if (!desired_req[i]) {
            all_desired = 0u;
        }
    }

    if (!all_desired) {
        if (res_cap < desired_config_req_length() + PPP_CONFIG_HDR_LEN) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        if (res[0] == (uint8_t)CONFIG_ACK && !desired_req[IPX_NODE_NUMBER_INDEX]) {
            /* ipxcp.c: only missing node number forces ACK -> NAK */
            res[0] = (uint8_t)CONFIG_NAK;
            reslen = PPP_CONFIG_HDR_LEN;
        }
        if (res[0] == (uint8_t)CONFIG_NAK) {
            for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
                uint32_t opt = (uint32_t)g_desired_param[i];
                if (desired_req[i]) {
                    continue;
                }
                if (opt == IPX_NETWORK_NUMBER || opt == IPX_COMPRESSION_PROTOCOL) {
                    continue;
                }
                dispatch_option(opt, (uint8_t *)0, ctx, slot, res + reslen, SNDNAK_OPTION);
                reslen += (uint32_t)res[reslen + OPTIONH_LENGTH];
            }
        }
    }

    put_be16(res + 2u, (uint16_t)reslen);
    if (res[0] == (uint8_t)CONFIG_ACK) {
        g_stats.acks_sent++;
    } else if (res[0] == (uint8_t)CONFIG_NAK) {
        g_stats.naks_sent++;
    } else if (res[0] == (uint8_t)CONFIG_REJ) {
        g_stats.rejs_sent++;
    }
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_config_nak_received(uint32_t slot, uint32_t rcv_ptr) {
    IPXCP_SESSION *ctx;
    uint8_t *rcv = (uint8_t *)(unsigned long)rcv_ptr;
    uint32_t naklen;
    uint32_t rcvlen;

    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_stats.naks_rcvd++;
    if (ctx->ipxwan_config_required) {
        return ERROR_NO_ERROR;
    }
    naklen = (uint32_t)get_be16(rcv + 2u);
    if (naklen < PPP_CONFIG_HDR_LEN) {
        g_stats.invalid_packet_count++;
        return ERROR_PPP_INVALID_PACKET;
    }
    for (rcvlen = PPP_CONFIG_HDR_LEN; rcvlen < naklen; ) {
        uint32_t opt;
        uint32_t optlen;
        uint32_t rc;
        if (rcvlen + 2u > naklen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        opt = (uint32_t)rcv[rcvlen + OPTIONH_TYPE];
        optlen = (uint32_t)rcv[rcvlen + OPTIONH_LENGTH];
        if (optlen == 0u || rcvlen + optlen > naklen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        rc = valid_option(opt, optlen);
        if (rc == ERROR_INVALID_OPTLEN) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        if (rc == ERROR_NO_ERROR) {
            dispatch_option(opt, rcv + rcvlen, ctx, slot, (uint8_t *)0, RCVNAK_OPTION);
            if ((opt == IPX_NETWORK_NUMBER) &&
                (ctx->net_nak_rcvd >= MAX_NET_NUMBER_NAKS_RECEIVED)) {
                g_stats.not_converging_count++;
                return ERROR_PPP_NOT_CONVERGING;
            }
        }
        rcvlen += optlen;
    }
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_config_ack_received(uint32_t slot, uint32_t rcv_ptr) {
    IPXCP_SESSION *ctx;
    uint8_t *rcv = (uint8_t *)(unsigned long)rcv_ptr;
    uint32_t acklen;
    uint32_t rcvlen;

    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_stats.acks_rcvd++;
    acklen = (uint32_t)get_be16(rcv + 2u);
    if (acklen < PPP_CONFIG_HDR_LEN) {
        g_stats.invalid_packet_count++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if (ctx->ipxwan_config_required) {
        if (acklen != PPP_CONFIG_HDR_LEN) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        return ERROR_NO_ERROR;
    }
    for (rcvlen = PPP_CONFIG_HDR_LEN; rcvlen < acklen; ) {
        uint32_t opt;
        uint32_t optlen;
        if (rcvlen + 2u > acklen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        opt = (uint32_t)rcv[rcvlen + OPTIONH_TYPE];
        optlen = (uint32_t)rcv[rcvlen + OPTIONH_LENGTH];
        if (optlen == 0u || rcvlen + optlen > acklen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        if (!desired_option(opt, (uint32_t *)0)) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        if (!dispatch_option(opt, rcv + rcvlen, ctx, slot, (uint8_t *)0, RCVACK_OPTION)) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        rcvlen += optlen;
    }
    return ERROR_NO_ERROR;
}

WASM_EXPORT uint32_t rasipxcp_config_rej_received(uint32_t slot, uint32_t rcv_ptr) {
    IPXCP_SESSION *ctx;
    uint8_t *rcv = (uint8_t *)(unsigned long)rcv_ptr;
    uint32_t rejlen;
    uint32_t rcvlen;
    uint32_t i;

    if (!get_session(slot, &ctx)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_stats.rejs_rcvd++;

    /* ipxcp.c: router nodes do not accept any option rejection */
    if (g_cfg.router_started) {
        g_stats.not_converging_count++;
        return ERROR_PPP_NOT_CONVERGING;
    }
    if (ctx->ipxwan_config_required) {
        g_stats.not_converging_count++;
        return ERROR_PPP_NOT_CONVERGING;
    }
    rejlen = (uint32_t)get_be16(rcv + 2u);
    if (rejlen < PPP_CONFIG_HDR_LEN) {
        g_stats.invalid_packet_count++;
        return ERROR_PPP_INVALID_PACKET;
    }
    for (rcvlen = PPP_CONFIG_HDR_LEN; rcvlen < rejlen; ) {
        uint32_t opt;
        uint32_t optlen;
        if (rcvlen + 2u > rejlen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        opt = (uint32_t)rcv[rcvlen + OPTIONH_TYPE];
        optlen = (uint32_t)rcv[rcvlen + OPTIONH_LENGTH];
        if (optlen == 0u || rcvlen + optlen > rejlen) {
            g_stats.not_converging_count++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        for (i = 0; i < MAX_DESIRED_PARAMETERS; i++) {
            if (opt == (uint32_t)g_desired_param[i]) {
                ctx->desired_negotiable[i] = 0u;
                if (opt == IPX_NODE_NUMBER) {
                    ipx_copy(ctx->remote_node, g_nullnode, 6u);
                }
            }
        }
        rcvlen += optlen;
    }
    return ERROR_NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* Session & stats getters                                            */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipxcp_get_route_state(uint32_t slot) {
    IPXCP_SESSION *ctx;
    return get_session(slot, &ctx) ? ctx->route_state : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t rasipxcp_get_network(uint32_t slot) {
    IPXCP_SESSION *ctx;
    return get_session(slot, &ctx) ? get_be32(ctx->network) : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t rasipxcp_get_local_node_lo32(uint32_t slot) {
    IPXCP_SESSION *ctx;
    return get_session(slot, &ctx) ? get_be32(&ctx->local_node[2]) : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t rasipxcp_get_remote_node_lo32(uint32_t slot) {
    IPXCP_SESSION *ctx;
    return get_session(slot, &ctx) ? get_be32(&ctx->remote_node[2]) : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t rasipxcp_get_flags(uint32_t slot) {
    IPXCP_SESSION *ctx;
    uint32_t f = 0;
    if (!get_session(slot, &ctx)) {
        return 0u;
    }
    if (ctx->connection_client) {
        f |= IPXCP_FLAG_CONNECTION_CLIENT;
    }
    if (ctx->ipxwan_config_required) {
        f |= IPXCP_FLAG_IPXWAN_REQUIRED;
    }
    if (ctx->recv_compression) {
        f |= IPXCP_FLAG_RECV_COMPRESSION;
    }
    if (ctx->send_compression) {
        f |= IPXCP_FLAG_SEND_COMPRESSION;
    }
    if (ctx->desired_negotiable[IPX_NETWORK_NUMBER_INDEX]) {
        f |= IPXCP_FLAG_NEG_NETWORK;
    }
    if (ctx->desired_negotiable[IPX_NODE_NUMBER_INDEX]) {
        f |= IPXCP_FLAG_NEG_NODE;
    }
    if (ctx->desired_negotiable[IPX_COMPRESSION_PROTOCOL_INDEX]) {
        f |= IPXCP_FLAG_NEG_COMPRESSION;
    }
    if (ctx->error_logged) {
        f |= IPXCP_FLAG_ERROR_LOGGED;
    }
    return f;
}

WASM_EXPORT uint32_t rasipxcp_get_router_name_len(uint32_t slot) {
    IPXCP_SESSION *ctx;
    return get_session(slot, &ctx) ? ctx->router_name_len : 0u;
}

WASM_EXPORT uint32_t rasipxcp_get_stat(uint32_t index) {
    switch (index) {
        case 0u:  return g_stats.sessions_begun;
        case 1u:  return g_stats.sessions_ended;
        case 2u:  return g_stats.layer_up_count;
        case 3u:  return g_stats.layer_down_count;
        case 4u:  return g_stats.reqs_built;
        case 5u:  return g_stats.reqs_processed;
        case 6u:  return g_stats.acks_sent;
        case 7u:  return g_stats.naks_sent;
        case 8u:  return g_stats.rejs_sent;
        case 9u:  return g_stats.acks_rcvd;
        case 10u: return g_stats.naks_rcvd;
        case 11u: return g_stats.rejs_rcvd;
        case 12u: return g_stats.not_converging_count;
        case 13u: return g_stats.invalid_packet_count;
        case 14u: return g_stats.net_conflict_count;
        case 15u: return g_stats.node_conflict_count;
        default:  return 0u;
    }
}
