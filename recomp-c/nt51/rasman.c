/*
 * nt51-rasman.c - Windows XP SP1 RAS Connection Manager (rasman.dll)
 * Freestanding C->WASM port of core port/connection state machine,
 * usage/device classifiers, multi-link bundle slot table with PPP
 * framing statistics, and RASMAN error code classification helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/inc/rasman.h                 - RASMAN_STATUS, RASMAN_STATE,
 *                                           RASMAN_CONNECTION_STATE,
 *                                           RASMAN_USAGE (CALL_*),
 *                                           RAS_PROTOCOLTYPE, MAX_STATISTICS,
 *                                           stat indices (BYTES_XMITED..
 *                                           BYTES_RCVED_COMPRESSED)
 *   net/rras/ras/rasman/common/inc/defs.h - PACKET_SIZE, INVALID_INDEX,
 *                                           INVALID_ENDPOINT
 *   net/rras/ras/rasman/common/inc/structs.h - Bundle, PortControlBlock
 *   net/rras/ras/rasman/rasman/common.c   - ValidateHandleForRasman,
 *                                           CompleteAsyncRequest request types
 *   net/rras/ras/rasman/rasman/dlparams.h - RASMXS_DYNAMIC_LINK
 *   public/sdk/inc/ras.h                  - RASDT_* device strings, RASET_*
 *   public/sdk/inc/raserror.h             - SUCCESS, RASBASE (600), PENDING,
 *                                           ERROR_PORT_NOT_OPEN..
 *                                           ERROR_NO_RESPONSES
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 rasman.h constants                                          */
/* ------------------------------------------------------------------ */

/* enum RASMAN_STATUS */
#define RASMAN_STATUS_OPEN         0u
#define RASMAN_STATUS_CLOSED       1u
#define RASMAN_STATUS_UNAVAILABLE  2u
#define RASMAN_STATUS_REMOVED      3u

/* enum RASMAN_STATE */
#define RASMAN_STATE_CONNECTING       0u
#define RASMAN_STATE_LISTENING        1u
#define RASMAN_STATE_CONNECTED        2u
#define RASMAN_STATE_DISCONNECTING    3u
#define RASMAN_STATE_DISCONNECTED     4u
#define RASMAN_STATE_LISTENCOMPLETED  5u

/* enum RASMAN_CONNECTION_STATE */
#define RCS_NOT_CONNECTED  0u
#define RCS_CONNECTING     1u
#define RCS_CONNECTED      2u

/* Logical port/connection FSM states exposed by this module */
#define RASMAN_FSM_CLOSED         0u
#define RASMAN_FSM_OPEN           1u
#define RASMAN_FSM_LISTENING      2u
#define RASMAN_FSM_CONNECTING     3u
#define RASMAN_FSM_CONNECTED      4u
#define RASMAN_FSM_DISCONNECTING  5u
#define RASMAN_FSM_ERROR          6u
#define RASMAN_FSM_STATE_COUNT    7u
#define RASMAN_FSM_INVALID        0xFFFFFFFFu

/* FSM transition events */
#define RASMAN_EV_OPEN          1u
#define RASMAN_EV_CLOSE         2u
#define RASMAN_EV_LISTEN        3u
#define RASMAN_EV_CONNECT       4u
#define RASMAN_EV_CONNECTED     5u
#define RASMAN_EV_DISCONNECT    6u
#define RASMAN_EV_DISCONNECTED  7u
#define RASMAN_EV_ERROR         8u
#define RASMAN_EV_RESET         9u

/* RASMAN_USAGE bitmask (net/rras/inc/rasman.h) */
#define CALL_NONE              0x00u
#define CALL_IN                0x01u
#define CALL_OUT               0x02u
#define CALL_IN_OUT            0x03u
#define CALL_ROUTER            0x04u
#define CALL_LOGON             0x08u
#define CALL_OUT_ONLY          0x10u
#define CALL_IN_ONLY           0x20u
#define CALL_OUTBOUND_ROUTER   0x40u
#define CALL_DEVICE_NOT_FOUND  0x10000000u

#define CALL_KNOWN_MASK (CALL_IN | CALL_OUT | CALL_ROUTER | CALL_LOGON | \
                         CALL_OUT_ONLY | CALL_IN_ONLY | CALL_OUTBOUND_ROUTER)

/* RAS_PROTOCOLTYPE (net/rras/inc/rasman.h) */
#define RAS_PROTO_IP         0x0800u
#define RAS_PROTO_ARP        0x0806u
#define RAS_PROTO_XNS        0x0600u
#define RAS_PROTO_ASYBEUI    0x80D5u
#define RAS_PROTO_APPLETALK  0x80F3u
#define RAS_PROTO_IPX        0x8137u
#define RAS_PROTO_RASAUTH    0x8FFFu

/* Stat indices (net/rras/inc/rasman.h, MAX_STATISTICS = 14) */
#define RASMAN_STAT_BYTES_XMITED               0u
#define RASMAN_STAT_BYTES_RCVED                1u
#define RASMAN_STAT_FRAMES_XMITED              2u
#define RASMAN_STAT_FRAMES_RCVED               3u
#define RASMAN_STAT_CRC_ERR                    4u
#define RASMAN_STAT_TIMEOUT_ERR                5u
#define RASMAN_STAT_ALIGNMENT_ERR              6u
#define RASMAN_STAT_HARDWARE_OVERRUN_ERR       7u
#define RASMAN_STAT_FRAMING_ERR                8u
#define RASMAN_STAT_BUFFER_OVERRUN_ERR         9u
#define RASMAN_STAT_BYTES_XMITED_UNCOMPRESSED  10u
#define RASMAN_STAT_BYTES_RCVED_UNCOMPRESSED   11u
#define RASMAN_STAT_BYTES_XMITED_COMPRESSED    12u
#define RASMAN_STAT_BYTES_RCVED_COMPRESSED     13u
#define RASMAN_MAX_STATISTICS                  14u

/* Device types (public/sdk/inc/ras.h RASDT_*) */
#define RASMAN_DEV_UNKNOWN   0u
#define RASMAN_DEV_MODEM     1u
#define RASMAN_DEV_ISDN      2u
#define RASMAN_DEV_PPTP      3u
#define RASMAN_DEV_L2TP      4u
#define RASMAN_DEV_PPPOE     5u
#define RASMAN_DEV_VPN       6u
#define RASMAN_DEV_SERIAL    7u
#define RASMAN_DEV_X25       8u
#define RASMAN_DEV_IRDA      9u
#define RASMAN_DEV_PARALLEL  10u
#define RASMAN_DEV_ATM       11u

/* Entry types (public/sdk/inc/ras.h RASET_*) */
#define RASET_PHONE      1u
#define RASET_VPN        2u
#define RASET_DIRECT     3u
#define RASET_INTERNET   4u
#define RASET_BROADBAND  5u

/* Error codes (public/sdk/inc/raserror.h) */
#define RAS_SUCCESS                         0u
#define RASBASE                             600u
#define RAS_PENDING                         (RASBASE + 0u)
#define RAS_ERROR_INVALID_PORT_HANDLE       (RASBASE + 1u)
#define RAS_ERROR_PORT_ALREADY_OPEN         (RASBASE + 2u)
#define RAS_ERROR_BUFFER_TOO_SMALL          (RASBASE + 3u)
#define RAS_ERROR_WRONG_INFO_SPECIFIED      (RASBASE + 4u)
#define RAS_ERROR_CANNOT_SET_PORT_INFO      (RASBASE + 5u)
#define RAS_ERROR_PORT_NOT_CONNECTED        (RASBASE + 6u)
#define RAS_ERROR_EVENT_INVALID             (RASBASE + 7u)
#define RAS_ERROR_DEVICE_DOES_NOT_EXIST     (RASBASE + 8u)
#define RAS_ERROR_DEVICETYPE_DOES_NOT_EXIST (RASBASE + 9u)
#define RAS_ERROR_BUFFER_INVALID            (RASBASE + 10u)
#define RAS_ERROR_ROUTE_NOT_AVAILABLE       (RASBASE + 11u)
#define RAS_ERROR_ROUTE_NOT_ALLOCATED       (RASBASE + 12u)
#define RAS_ERROR_INVALID_COMPRESSION       (RASBASE + 13u)
#define RAS_ERROR_OUT_OF_BUFFERS            (RASBASE + 14u)
#define RAS_ERROR_PORT_NOT_FOUND            (RASBASE + 15u)
#define RAS_ERROR_ASYNC_REQUEST_PENDING     (RASBASE + 16u)
#define RAS_ERROR_ALREADY_DISCONNECTING     (RASBASE + 17u)
#define RAS_ERROR_PORT_NOT_OPEN             (RASBASE + 18u)
#define RAS_ERROR_PORT_DISCONNECTED         (RASBASE + 19u)
#define RAS_ERROR_NO_ENDPOINTS              (RASBASE + 20u)
#define RAS_ERROR_CANNOT_OPEN_PHONEBOOK     (RASBASE + 21u)
#define RAS_ERROR_CORRUPT_PHONEBOOK         (RASBASE + 25u)
#define RAS_ERROR_DISCONNECTION             (RASBASE + 28u)
#define RAS_ERROR_REMOTE_DISCONNECTION      (RASBASE + 29u)
#define RAS_ERROR_HARDWARE_FAILURE          (RASBASE + 30u)
#define RAS_ERROR_USER_DISCONNECTION        (RASBASE + 31u)
#define RAS_ERROR_INVALID_SIZE              (RASBASE + 32u)
#define RAS_ERROR_PORT_NOT_AVAILABLE        (RASBASE + 33u)
#define RAS_ERROR_REQUEST_TIMEOUT           (RASBASE + 38u)
#define RAS_ERROR_CANNOT_GET_LANA           (RASBASE + 39u)
#define RAS_ERROR_NETBIOS_ERROR             (RASBASE + 40u)
#define RAS_ERROR_SERVER_OUT_OF_RESOURCES   (RASBASE + 41u)
#define RAS_ERROR_AUTH_INTERNAL             (RASBASE + 45u)
#define RAS_ERROR_NO_DIALIN_PERMISSION      (RASBASE + 49u)
#define RAS_ERROR_SERVER_NOT_RESPONDING     (RASBASE + 50u)
#define RAS_ERROR_FROM_DEVICE               (RASBASE + 51u)
#define RAS_ERROR_NO_RESPONSES              (RASBASE + 60u)
#define RAS_ERROR_LINE_BUSY                 (RASBASE + 76u)
#define RAS_ERROR_NO_ANSWER                 (RASBASE + 78u)
#define RAS_ERROR_NO_CARRIER                (RASBASE + 79u)
#define RAS_ERROR_NO_DIALTONE               (RASBASE + 80u)
#define RAS_ERROR_AUTHENTICATION_FAILURE    (RASBASE + 91u)

/* Error categories returned by rasman_error_category */
#define ERRCAT_SUCCESS      0u
#define ERRCAT_PENDING      1u
#define ERRCAT_PORT         2u
#define ERRCAT_PARAM        3u
#define ERRCAT_RESOURCE     4u
#define ERRCAT_PHONEBOOK    5u
#define ERRCAT_DISCONNECT   6u
#define ERRCAT_DEVICE       7u
#define ERRCAT_MODEM_LINE   8u
#define ERRCAT_AUTH         9u
#define ERRCAT_UNKNOWN_RAS  10u
#define ERRCAT_NOT_RAS      0xFFFFFFFFu

/* Table sizes (net/rras/ras/rasman/common/inc/defs.h: PACKET_SIZE = 1500) */
#define RASMAN_MAX_PORTS       16u
#define RASMAN_MAX_BUNDLES     8u
#define RASMAN_INVALID_BUNDLE  0xFFFFFFFFu
#define RASMAN_PACKET_SIZE     1500u
#define RASMAN_SCRATCH_SIZE    1024u

/* ------------------------------------------------------------------ */
/* Static state (no heap, minimal stack usage)                        */
/* ------------------------------------------------------------------ */

struct rasman_port_slot {
    uint32_t status;      /* RASMAN_STATUS_* */
    uint32_t fsm_state;   /* RASMAN_FSM_* */
    uint32_t usage;       /* CALL_* bitmask */
    uint32_t dev_type;    /* RASMAN_DEV_* */
    uint32_t bundle_id;   /* 0..RASMAN_MAX_BUNDLES-1 or RASMAN_INVALID_BUNDLE */
    uint32_t open_count;  /* PCB_OpenInstances analogue */
    uint32_t last_error;  /* RAS error code */
    uint32_t stats[RASMAN_MAX_STATISTICS];
};

struct rasman_bundle_slot {
    uint32_t active;
    uint32_t port_count;  /* Bundle.B_Count analogue */
};

static struct rasman_port_slot g_ports[RASMAN_MAX_PORTS];
static struct rasman_bundle_slot g_bundles[RASMAN_MAX_BUNDLES];
static uint8_t g_scratch[RASMAN_SCRATCH_SIZE];
static uint32_t g_initialized = 0u;

/* Static byte loop avoids clang emitting a memset import. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t streq_ci(const uint8_t *a, uint32_t a_len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= a_len) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == a_len) ? 1u : 0u;
}

static void ensure_init(void) {
    uint32_t i;
    if (g_initialized != 0u) {
        return;
    }
    zero_bytes((uint8_t *)g_ports, (uint32_t)sizeof(g_ports));
    zero_bytes((uint8_t *)g_bundles, (uint32_t)sizeof(g_bundles));
    zero_bytes(g_scratch, RASMAN_SCRATCH_SIZE);
    for (i = 0u; i < RASMAN_MAX_PORTS; i++) {
        g_ports[i].status = RASMAN_STATUS_CLOSED;
        g_ports[i].fsm_state = RASMAN_FSM_CLOSED;
        g_ports[i].bundle_id = RASMAN_INVALID_BUNDLE;
    }
    g_initialized = 1u;
}

/* ------------------------------------------------------------------ */
/* Scratch buffer exports                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasman_get_scratch_ptr(void) {
    ensure_init();
    return (uint32_t)(unsigned long)g_scratch;
}

WASM_EXPORT
uint32_t rasman_get_scratch_size(void) {
    return RASMAN_SCRATCH_SIZE;
}

WASM_EXPORT
uint32_t rasman_get_max_ports(void) {
    return RASMAN_MAX_PORTS;
}

WASM_EXPORT
uint32_t rasman_get_max_bundles(void) {
    return RASMAN_MAX_BUNDLES;
}

WASM_EXPORT
uint32_t rasman_get_packet_size(void) {
    return RASMAN_PACKET_SIZE;
}

WASM_EXPORT
void rasman_reset_all(void) {
    g_initialized = 0u;
    ensure_init();
}

/* ------------------------------------------------------------------ */
/* RAS Port and Connection state machine                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasman_fsm_transition(uint32_t cur_state, uint32_t event) {
    if (cur_state >= RASMAN_FSM_STATE_COUNT) {
        return RASMAN_FSM_INVALID;
    }

    switch (cur_state) {
    case RASMAN_FSM_CLOSED:
        if (event == RASMAN_EV_OPEN)  return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_ERROR) return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_OPEN:
        if (event == RASMAN_EV_CLOSE)   return RASMAN_FSM_CLOSED;
        if (event == RASMAN_EV_LISTEN)  return RASMAN_FSM_LISTENING;
        if (event == RASMAN_EV_CONNECT) return RASMAN_FSM_CONNECTING;
        if (event == RASMAN_EV_ERROR)   return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_LISTENING:
        if (event == RASMAN_EV_CONNECTED)    return RASMAN_FSM_CONNECTED;
        if (event == RASMAN_EV_DISCONNECT)   return RASMAN_FSM_DISCONNECTING;
        if (event == RASMAN_EV_DISCONNECTED) return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_ERROR)        return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_CONNECTING:
        if (event == RASMAN_EV_CONNECTED)    return RASMAN_FSM_CONNECTED;
        if (event == RASMAN_EV_DISCONNECT)   return RASMAN_FSM_DISCONNECTING;
        if (event == RASMAN_EV_DISCONNECTED) return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_ERROR)        return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_CONNECTED:
        if (event == RASMAN_EV_DISCONNECT)   return RASMAN_FSM_DISCONNECTING;
        if (event == RASMAN_EV_DISCONNECTED) return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_ERROR)        return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_DISCONNECTING:
        if (event == RASMAN_EV_DISCONNECTED) return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_CLOSE)        return RASMAN_FSM_CLOSED;
        if (event == RASMAN_EV_ERROR)        return RASMAN_FSM_ERROR;
        return RASMAN_FSM_INVALID;

    case RASMAN_FSM_ERROR:
        if (event == RASMAN_EV_RESET) return RASMAN_FSM_OPEN;
        if (event == RASMAN_EV_CLOSE) return RASMAN_FSM_CLOSED;
        return RASMAN_FSM_INVALID;

    default:
        return RASMAN_FSM_INVALID;
    }
}

WASM_EXPORT
uint32_t rasman_fsm_is_valid_transition(uint32_t cur_state, uint32_t event) {
    return (rasman_fsm_transition(cur_state, event) != RASMAN_FSM_INVALID) ? 1u : 0u;
}

/* Map logical FSM state to NT 5.1 RASMAN_STATE (rasman.h). */
WASM_EXPORT
uint32_t rasman_fsm_to_nt_state(uint32_t fsm_state) {
    switch (fsm_state) {
    case RASMAN_FSM_LISTENING:     return RASMAN_STATE_LISTENING;
    case RASMAN_FSM_CONNECTING:    return RASMAN_STATE_CONNECTING;
    case RASMAN_FSM_CONNECTED:     return RASMAN_STATE_CONNECTED;
    case RASMAN_FSM_DISCONNECTING: return RASMAN_STATE_DISCONNECTING;
    case RASMAN_FSM_CLOSED:
    case RASMAN_FSM_OPEN:
    case RASMAN_FSM_ERROR:
    default:                       return RASMAN_STATE_DISCONNECTED;
    }
}

/* Map logical FSM state to NT 5.1 RASMAN_CONNECTION_STATE (rasman.h). */
WASM_EXPORT
uint32_t rasman_fsm_to_conn_state(uint32_t fsm_state) {
    switch (fsm_state) {
    case RASMAN_FSM_LISTENING:
    case RASMAN_FSM_CONNECTING: return RCS_CONNECTING;
    case RASMAN_FSM_CONNECTED:  return RCS_CONNECTED;
    default:                    return RCS_NOT_CONNECTED;
    }
}

/* ------------------------------------------------------------------ */
/* Usage bitmask validator and device type classifier                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasman_is_usage_valid(uint32_t usage) {
    if (usage == CALL_NONE) {
        return 0u;
    }
    if ((usage & CALL_DEVICE_NOT_FOUND) != 0u) {
        return 0u;
    }
    if ((usage & ~CALL_KNOWN_MASK) != 0u) {
        return 0u;
    }
    /* Conflicting exclusive direction flags. */
    if ((usage & CALL_OUT_ONLY) != 0u && (usage & CALL_IN_ONLY) != 0u) {
        return 0u;
    }
    if ((usage & CALL_OUT_ONLY) != 0u && (usage & CALL_IN) != 0u) {
        return 0u;
    }
    if ((usage & CALL_IN_ONLY) != 0u && (usage & CALL_OUT) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT
uint32_t rasman_usage_compatible(uint32_t configured, uint32_t requested) {
    if (rasman_is_usage_valid(configured) == 0u ||
        rasman_is_usage_valid(requested) == 0u) {
        return 0u;
    }
    if ((configured & CALL_OUT_ONLY) != 0u && (requested & CALL_IN) != 0u) {
        return 0u;
    }
    if ((configured & CALL_IN_ONLY) != 0u && (requested & CALL_OUT) != 0u) {
        return 0u;
    }
    if ((requested & CALL_IN) != 0u && (configured & (CALL_IN | CALL_IN_ONLY)) == 0u) {
        return 0u;
    }
    if ((requested & CALL_OUT) != 0u && (configured & (CALL_OUT | CALL_OUT_ONLY)) == 0u) {
        return 0u;
    }
    if ((requested & CALL_ROUTER) != 0u && (configured & CALL_ROUTER) == 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT
uint32_t rasman_classify_device_type(uint32_t ptr, uint32_t len) {
    const uint8_t *s;
    if (ptr == 0u || len == 0u || len > 32u) {
        return RASMAN_DEV_UNKNOWN;
    }
    s = (const uint8_t *)(unsigned long)ptr;
    if (streq_ci(s, len, "modem"))    return RASMAN_DEV_MODEM;
    if (streq_ci(s, len, "isdn"))     return RASMAN_DEV_ISDN;
    if (streq_ci(s, len, "pptp"))     return RASMAN_DEV_PPTP;
    if (streq_ci(s, len, "l2tp"))     return RASMAN_DEV_L2TP;
    if (streq_ci(s, len, "pppoe"))    return RASMAN_DEV_PPPOE;
    if (streq_ci(s, len, "vpn"))      return RASMAN_DEV_VPN;
    if (streq_ci(s, len, "serial"))   return RASMAN_DEV_SERIAL;
    if (streq_ci(s, len, "x25"))      return RASMAN_DEV_X25;
    if (streq_ci(s, len, "irda"))     return RASMAN_DEV_IRDA;
    if (streq_ci(s, len, "parallel")) return RASMAN_DEV_PARALLEL;
    if (streq_ci(s, len, "atm"))      return RASMAN_DEV_ATM;
    return RASMAN_DEV_UNKNOWN;
}

WASM_EXPORT
uint32_t rasman_classify_device_entry_type(uint32_t dev_type) {
    switch (dev_type) {
    case RASMAN_DEV_MODEM:
    case RASMAN_DEV_ISDN:
    case RASMAN_DEV_X25:
    case RASMAN_DEV_ATM:
        return RASET_PHONE;
    case RASMAN_DEV_PPTP:
    case RASMAN_DEV_L2TP:
    case RASMAN_DEV_VPN:
        return RASET_VPN;
    case RASMAN_DEV_PPPOE:
        return RASET_BROADBAND;
    case RASMAN_DEV_SERIAL:
    case RASMAN_DEV_IRDA:
    case RASMAN_DEV_PARALLEL:
        return RASET_DIRECT;
    default:
        return 0u;
    }
}

WASM_EXPORT
uint32_t rasman_is_tunnel_device(uint32_t dev_type) {
    return (dev_type == RASMAN_DEV_PPTP ||
            dev_type == RASMAN_DEV_L2TP ||
            dev_type == RASMAN_DEV_VPN) ? 1u : 0u;
}

WASM_EXPORT
uint32_t rasman_is_valid_protocol(uint32_t proto) {
    switch (proto) {
    case RAS_PROTO_IP:
    case RAS_PROTO_ARP:
    case RAS_PROTO_XNS:
    case RAS_PROTO_ASYBEUI:
    case RAS_PROTO_APPLETALK:
    case RAS_PROTO_IPX:
    case RAS_PROTO_RASAUTH:
        return 1u;
    default:
        return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Multi-link 16-port slot table and bundle management                */
/* ------------------------------------------------------------------ */

static void bundle_detach_internal(struct rasman_port_slot *p) {
    uint32_t bid = p->bundle_id;
    if (bid < RASMAN_MAX_BUNDLES) {
        if (g_bundles[bid].port_count > 0u) {
            g_bundles[bid].port_count--;
        }
        if (g_bundles[bid].port_count == 0u) {
            g_bundles[bid].active = 0u;
        }
    }
    p->bundle_id = RASMAN_INVALID_BUNDLE;
}

WASM_EXPORT
uint32_t rasman_port_open(uint32_t slot, uint32_t usage, uint32_t dev_type) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    if (rasman_is_usage_valid(usage) == 0u) {
        return RAS_ERROR_WRONG_INFO_SPECIFIED;
    }
    if (dev_type == RASMAN_DEV_UNKNOWN || dev_type > RASMAN_DEV_ATM) {
        return RAS_ERROR_DEVICETYPE_DOES_NOT_EXIST;
    }
    p = &g_ports[slot];
    if (p->status == RASMAN_STATUS_OPEN) {
        return RAS_ERROR_PORT_ALREADY_OPEN;
    }
    zero_bytes((uint8_t *)p->stats, (uint32_t)sizeof(p->stats));
    p->status = RASMAN_STATUS_OPEN;
    p->fsm_state = RASMAN_FSM_OPEN;
    p->usage = usage;
    p->dev_type = dev_type;
    p->bundle_id = RASMAN_INVALID_BUNDLE;
    p->open_count++;
    p->last_error = RAS_SUCCESS;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_port_close(uint32_t slot) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    p = &g_ports[slot];
    if (p->status != RASMAN_STATUS_OPEN) {
        return RAS_ERROR_PORT_NOT_OPEN;
    }
    bundle_detach_internal(p);
    p->status = RASMAN_STATUS_CLOSED;
    p->fsm_state = RASMAN_FSM_CLOSED;
    p->usage = CALL_NONE;
    p->last_error = RAS_SUCCESS;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_port_transition(uint32_t slot, uint32_t event) {
    struct rasman_port_slot *p;
    uint32_t next;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    p = &g_ports[slot];
    if (p->status != RASMAN_STATUS_OPEN && event != RASMAN_EV_OPEN) {
        return RAS_ERROR_PORT_NOT_OPEN;
    }
    next = rasman_fsm_transition(p->fsm_state, event);
    if (next == RASMAN_FSM_INVALID) {
        if (event == RASMAN_EV_OPEN && p->status == RASMAN_STATUS_OPEN) {
            return RAS_ERROR_PORT_ALREADY_OPEN;
        }
        if (event == RASMAN_EV_DISCONNECT && p->fsm_state == RASMAN_FSM_DISCONNECTING) {
            return RAS_ERROR_ALREADY_DISCONNECTING;
        }
        if (event == RASMAN_EV_DISCONNECT && p->fsm_state == RASMAN_FSM_OPEN) {
            return RAS_ERROR_PORT_NOT_CONNECTED;
        }
        return RAS_ERROR_EVENT_INVALID;
    }
    p->fsm_state = next;
    if (next == RASMAN_FSM_CLOSED) {
        bundle_detach_internal(p);
        p->status = RASMAN_STATUS_CLOSED;
    } else {
        p->status = RASMAN_STATUS_OPEN;
    }
    p->last_error = (next == RASMAN_FSM_ERROR) ? RAS_ERROR_HARDWARE_FAILURE : RAS_SUCCESS;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_port_get_status(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RASMAN_STATUS_UNAVAILABLE;
    }
    return g_ports[slot].status;
}

WASM_EXPORT
uint32_t rasman_port_get_state(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RASMAN_FSM_INVALID;
    }
    return g_ports[slot].fsm_state;
}

WASM_EXPORT
uint32_t rasman_port_get_usage(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return CALL_NONE;
    }
    return g_ports[slot].usage;
}

WASM_EXPORT
uint32_t rasman_port_get_device_type(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RASMAN_DEV_UNKNOWN;
    }
    return g_ports[slot].dev_type;
}

WASM_EXPORT
uint32_t rasman_port_get_bundle(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RASMAN_INVALID_BUNDLE;
    }
    return g_ports[slot].bundle_id;
}

WASM_EXPORT
uint32_t rasman_bundle_bind(uint32_t slot, uint32_t bundle_id) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    if (bundle_id >= RASMAN_MAX_BUNDLES) {
        return RAS_ERROR_WRONG_INFO_SPECIFIED;
    }
    p = &g_ports[slot];
    if (p->status != RASMAN_STATUS_OPEN) {
        return RAS_ERROR_PORT_NOT_OPEN;
    }
    if (p->bundle_id == bundle_id) {
        return RAS_SUCCESS;
    }
    bundle_detach_internal(p);
    p->bundle_id = bundle_id;
    g_bundles[bundle_id].active = 1u;
    g_bundles[bundle_id].port_count++;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_bundle_unbind(uint32_t slot) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    p = &g_ports[slot];
    bundle_detach_internal(p);
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_bundle_get_port_count(uint32_t bundle_id) {
    ensure_init();
    if (bundle_id >= RASMAN_MAX_BUNDLES) {
        return 0u;
    }
    return g_bundles[bundle_id].port_count;
}

/* ------------------------------------------------------------------ */
/* PPP framing and bundle statistics                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasman_port_add_stats(
    uint32_t slot,
    uint32_t bytes_tx,
    uint32_t bytes_rx,
    uint32_t frames_tx,
    uint32_t frames_rx,
    uint32_t errors
) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    p = &g_ports[slot];
    if (p->status != RASMAN_STATUS_OPEN) {
        return RAS_ERROR_PORT_NOT_OPEN;
    }
    p->stats[RASMAN_STAT_BYTES_XMITED] += bytes_tx;
    p->stats[RASMAN_STAT_BYTES_RCVED] += bytes_rx;
    p->stats[RASMAN_STAT_FRAMES_XMITED] += frames_tx;
    p->stats[RASMAN_STAT_FRAMES_RCVED] += frames_rx;
    p->stats[RASMAN_STAT_FRAMING_ERR] += errors;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_port_add_stat(uint32_t slot, uint32_t stat_idx, uint32_t delta) {
    struct rasman_port_slot *p;
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    if (stat_idx >= RASMAN_MAX_STATISTICS) {
        return RAS_ERROR_WRONG_INFO_SPECIFIED;
    }
    p = &g_ports[slot];
    if (p->status != RASMAN_STATUS_OPEN) {
        return RAS_ERROR_PORT_NOT_OPEN;
    }
    p->stats[stat_idx] += delta;
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_port_get_stat(uint32_t slot, uint32_t stat_idx) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS || stat_idx >= RASMAN_MAX_STATISTICS) {
        return 0u;
    }
    return g_ports[slot].stats[stat_idx];
}

WASM_EXPORT
uint32_t rasman_port_clear_stats(uint32_t slot) {
    ensure_init();
    if (slot >= RASMAN_MAX_PORTS) {
        return RAS_ERROR_INVALID_PORT_HANDLE;
    }
    zero_bytes((uint8_t *)g_ports[slot].stats, (uint32_t)sizeof(g_ports[slot].stats));
    return RAS_SUCCESS;
}

WASM_EXPORT
uint32_t rasman_bundle_get_stat(uint32_t bundle_id, uint32_t stat_idx) {
    uint32_t i;
    uint32_t total = 0u;
    ensure_init();
    if (bundle_id >= RASMAN_MAX_BUNDLES || stat_idx >= RASMAN_MAX_STATISTICS) {
        return 0u;
    }
    for (i = 0u; i < RASMAN_MAX_PORTS; i++) {
        if (g_ports[i].status == RASMAN_STATUS_OPEN &&
            g_ports[i].bundle_id == bundle_id) {
            total += g_ports[i].stats[stat_idx];
        }
    }
    return total;
}

/*
 * Writes 6 uint32_t words (24 bytes) to out_ptr:
 *   [0] port_count
 *   [1] bytes_tx   (BYTES_XMITED)
 *   [2] bytes_rx   (BYTES_RCVED)
 *   [3] frames_tx  (FRAMES_XMITED)
 *   [4] frames_rx  (FRAMES_RCVED)
 *   [5] total_errs (CRC + TIMEOUT + ALIGNMENT + HW_OVERRUN + FRAMING + BUF_OVERRUN)
 */
WASM_EXPORT
uint32_t rasman_bundle_get_summary(uint32_t bundle_id, uint32_t out_ptr) {
    uint32_t *out;
    uint32_t i;
    uint32_t count = 0u;
    uint32_t btx = 0u;
    uint32_t brx = 0u;
    uint32_t ftx = 0u;
    uint32_t frx = 0u;
    uint32_t errs = 0u;

    ensure_init();
    if (bundle_id >= RASMAN_MAX_BUNDLES) {
        return RAS_ERROR_WRONG_INFO_SPECIFIED;
    }
    if (out_ptr == 0u) {
        return RAS_ERROR_BUFFER_INVALID;
    }
    for (i = 0u; i < RASMAN_MAX_PORTS; i++) {
        if (g_ports[i].status == RASMAN_STATUS_OPEN &&
            g_ports[i].bundle_id == bundle_id) {
            count++;
            btx += g_ports[i].stats[RASMAN_STAT_BYTES_XMITED];
            brx += g_ports[i].stats[RASMAN_STAT_BYTES_RCVED];
            ftx += g_ports[i].stats[RASMAN_STAT_FRAMES_XMITED];
            frx += g_ports[i].stats[RASMAN_STAT_FRAMES_RCVED];
            errs += g_ports[i].stats[RASMAN_STAT_CRC_ERR];
            errs += g_ports[i].stats[RASMAN_STAT_TIMEOUT_ERR];
            errs += g_ports[i].stats[RASMAN_STAT_ALIGNMENT_ERR];
            errs += g_ports[i].stats[RASMAN_STAT_HARDWARE_OVERRUN_ERR];
            errs += g_ports[i].stats[RASMAN_STAT_FRAMING_ERR];
            errs += g_ports[i].stats[RASMAN_STAT_BUFFER_OVERRUN_ERR];
        }
    }
    out = (uint32_t *)(unsigned long)out_ptr;
    out[0] = count;
    out[1] = btx;
    out[2] = brx;
    out[3] = ftx;
    out[4] = frx;
    out[5] = errs;
    return RAS_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* RASMAN error code classifier (public/sdk/inc/raserror.h)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasman_is_ras_error(uint32_t err) {
    if (err == RAS_SUCCESS) {
        return 1u;
    }
    return (err >= RASBASE && err <= 799u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t rasman_error_category(uint32_t err) {
    if (err == RAS_SUCCESS) {
        return ERRCAT_SUCCESS;
    }
    if (err < RASBASE || err > 799u) {
        return ERRCAT_NOT_RAS;
    }
    switch (err) {
    case RAS_PENDING:
    case RAS_ERROR_ASYNC_REQUEST_PENDING:
        return ERRCAT_PENDING;

    case RAS_ERROR_INVALID_PORT_HANDLE:
    case RAS_ERROR_PORT_ALREADY_OPEN:
    case RAS_ERROR_PORT_NOT_CONNECTED:
    case RAS_ERROR_PORT_NOT_FOUND:
    case RAS_ERROR_ALREADY_DISCONNECTING:
    case RAS_ERROR_PORT_NOT_OPEN:
    case RAS_ERROR_PORT_DISCONNECTED:
    case RAS_ERROR_NO_ENDPOINTS:
    case RAS_ERROR_PORT_NOT_AVAILABLE:
        return ERRCAT_PORT;

    case RAS_ERROR_BUFFER_TOO_SMALL:
    case RAS_ERROR_WRONG_INFO_SPECIFIED:
    case RAS_ERROR_CANNOT_SET_PORT_INFO:
    case RAS_ERROR_EVENT_INVALID:
    case RAS_ERROR_DEVICE_DOES_NOT_EXIST:
    case RAS_ERROR_DEVICETYPE_DOES_NOT_EXIST:
    case RAS_ERROR_BUFFER_INVALID:
    case RAS_ERROR_INVALID_COMPRESSION:
    case RAS_ERROR_INVALID_SIZE:
        return ERRCAT_PARAM;

    case RAS_ERROR_ROUTE_NOT_AVAILABLE:
    case RAS_ERROR_ROUTE_NOT_ALLOCATED:
    case RAS_ERROR_OUT_OF_BUFFERS:
    case RAS_ERROR_CANNOT_GET_LANA:
    case RAS_ERROR_NETBIOS_ERROR:
    case RAS_ERROR_SERVER_OUT_OF_RESOURCES:
        return ERRCAT_RESOURCE;

    case RAS_ERROR_DISCONNECTION:
    case RAS_ERROR_REMOTE_DISCONNECTION:
    case RAS_ERROR_HARDWARE_FAILURE:
    case RAS_ERROR_USER_DISCONNECTION:
        return ERRCAT_DISCONNECT;

    case RAS_ERROR_AUTH_INTERNAL:
    case RAS_ERROR_NO_DIALIN_PERMISSION:
    case RAS_ERROR_AUTHENTICATION_FAILURE:
        return ERRCAT_AUTH;

    case RAS_ERROR_LINE_BUSY:
    case RAS_ERROR_NO_ANSWER:
    case RAS_ERROR_NO_CARRIER:
    case RAS_ERROR_NO_DIALTONE:
        return ERRCAT_MODEM_LINE;

    default:
        if (err >= RAS_ERROR_CANNOT_OPEN_PHONEBOOK &&
            err <= RAS_ERROR_CORRUPT_PHONEBOOK) {
            return ERRCAT_PHONEBOOK;
        }
        if (err >= RAS_ERROR_FROM_DEVICE && err <= RAS_ERROR_NO_RESPONSES) {
            return ERRCAT_DEVICE;
        }
        return ERRCAT_UNKNOWN_RAS;
    }
}

WASM_EXPORT
uint32_t rasman_is_retryable_error(uint32_t err) {
    switch (err) {
    case RAS_PENDING:
    case RAS_ERROR_OUT_OF_BUFFERS:
    case RAS_ERROR_ASYNC_REQUEST_PENDING:
    case RAS_ERROR_REQUEST_TIMEOUT:
    case RAS_ERROR_SERVER_NOT_RESPONDING:
    case RAS_ERROR_LINE_BUSY:
    case RAS_ERROR_NO_ANSWER:
    case RAS_ERROR_NO_CARRIER:
    case RAS_ERROR_NO_DIALTONE:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT
uint32_t rasman_is_fatal_port_error(uint32_t err) {
    switch (err) {
    case RAS_ERROR_INVALID_PORT_HANDLE:
    case RAS_ERROR_DEVICE_DOES_NOT_EXIST:
    case RAS_ERROR_PORT_NOT_FOUND:
    case RAS_ERROR_PORT_NOT_OPEN:
    case RAS_ERROR_PORT_DISCONNECTED:
    case RAS_ERROR_HARDWARE_FAILURE:
        return 1u;
    default:
        return 0u;
    }
}
