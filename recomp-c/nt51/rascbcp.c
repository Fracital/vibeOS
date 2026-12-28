/*
 * NT 5.1 (Windows XP SP1) PPP Callback Control Protocol (CBCP)
 * Freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   net/rras/ras/ppp/rascbcp/rascbcp.h   CBCP_CODE_*, CBCP_TYPE_*, CBCP_STATE,
 *                                        CBCP_PSTN_NUMBER, CBCP_WORKBUFFER
 *   net/rras/ras/ppp/rascbcp/rascbcp.c   CbCPGetInfo, CbCPBegin, CbCPEnd,
 *                                        CbCPMakeMessage, CbCPCMakeMessage,
 *                                        CbCPSMakeMessage, MakeRequest,
 *                                        GetCallbackPrivilegeFromRequest,
 *                                        MakeResponse, ValidateResponse
 *   net/rras/ras/inc/pppcp.h             PPP_CBCP_PROTOCOL, PPP_CONFIG,
 *                                        PPP_CONFIG_HDR_LEN, PPP_OPTION,
 *                                        PPP_OPTION_HDR_LEN, PPPAP_ACTION (APA_*)
 *   net/rras/inc/rasman.h                MAX_PHONENUMBER_SIZE,
 *                                        MAX_CALLBACKNUMBER_SIZE
 *   public/sdk/inc/mprapi.h              RASPRIV_NoCallback,
 *                                        RASPRIV_AdminSetCallback,
 *                                        RASPRIV_CallerSetCallback
 *   public/sdk/inc/raserror.h            RASBASE, ERROR_BUFFER_TOO_SMALL,
 *                                        ERROR_PPP_INVALID_PACKET
 *   public/sdk/inc/winerror.h            ERROR_INVALID_PARAMETER
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t exported params (avoid signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static buffers only (avoid overflowing 64 KiB wasm32 stack)
 *   - no 64-bit multiplies (avoid __multi3)
 *   - zero imports
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants                                                          */
/* ------------------------------------------------------------------------- */

/* net/rras/ras/inc/pppcp.h */
#define PPP_CBCP_PROTOCOL           0xC029u
#define PPP_CONFIG_HDR_LEN          4u
#define PPP_OPTION_HDR_LEN          2u

/* net/rras/ras/ppp/rascbcp/rascbcp.h: CBCP packet codes */
#define CBCP_CODE_Request           1u
#define CBCP_CODE_Response          2u
#define CBCP_CODE_Ack               3u
#define MAX_CBCP_CODE               3u

/* net/rras/ras/ppp/rascbcp/rascbcp.h: Callback option types */
#define CBCP_TYPE_NO_CALLBACK       1u
#define CBCP_TYPE_CALLER_SET        2u
#define CBCP_TYPE_CALLEE_SET        3u
#define CBCP_TYPE_NUMBER_LIST       4u

#define CBCP_PSTN_NUMBER            1u

/* net/rras/ras/ppp/rascbcp/rascbcp.h: CBCP_STATE */
#define CBCP_STATE_INITIAL              0u
#define CBCP_STATE_WAIT_FOR_REQUEST     1u
#define CBCP_STATE_WAIT_FOR_ACK         2u
#define CBCP_STATE_WAIT_FOR_RESPONSE    3u
#define CBCP_STATE_GET_CALLBACK_NUMBER  4u
#define CBCP_STATE_DONE                 5u

/* net/rras/ras/inc/pppcp.h: PPPAP_ACTION */
#define APA_NoAction                0u
#define APA_Done                    1u
#define APA_SendAndDone             2u
#define APA_Send                    3u
#define APA_SendWithTimeout         4u
#define APA_SendWithTimeout2        5u
#define APA_Authenticate            6u

/* public/sdk/inc/mprapi.h: RAS callback privileges */
#define RASPRIV_NoCallback          0x01u
#define RASPRIV_AdminSetCallback    0x02u
#define RASPRIV_CallerSetCallback   0x04u
#define RASPRIV_ALL_CALLBACK        (RASPRIV_NoCallback | RASPRIV_AdminSetCallback | RASPRIV_CallerSetCallback)

/* net/rras/inc/rasman.h */
#define MAX_CALLBACKNUMBER_SIZE     128u

/* public/sdk/inc/winerror.h and raserror.h */
#define NO_ERROR                    0u
#define ERROR_INVALID_PARAMETER     87u
#define RASBASE                     600u
#define ERROR_BUFFER_TOO_SMALL      (RASBASE + 3u)    /* 603 */
#define ERROR_PPP_INVALID_PACKET    (RASBASE + 122u)  /* 722 */

/* Delay field is a single octet on the wire in CBCP options */
#define CBCP_MIN_DELAY_SECS         0u
#define CBCP_MAX_DELAY_SECS         255u

/* Static pool limits */
#define CBCP_BUF_SIZE               512u
#define CBCP_MAX_SESSIONS           8u
#define CBCP_ACTION_ERROR           0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Static storage                                                            */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t in_use;
    uint32_t f_server;
    uint32_t state;
    uint32_t priv_flags;
    uint32_t callback_delay;
    uint32_t request_len;
    uint32_t response_len;
    uint32_t last_action;
    uint32_t last_expected_id;
    uint32_t last_need_number;
    uint32_t last_error;
    uint32_t last_tx_len;
    uint8_t  request_buf[CBCP_BUF_SIZE];
    uint8_t  response_buf[CBCP_BUF_SIZE];
    uint8_t  callback_number[MAX_CALLBACKNUMBER_SIZE + 1u];
} cbcp_session_t;

typedef struct {
    uint32_t requests_sent;
    uint32_t requests_recv;
    uint32_t responses_sent;
    uint32_t responses_recv;
    uint32_t acks_sent;
    uint32_t acks_recv;
    uint32_t invalid_packets;
    uint32_t timeouts;
    uint32_t sessions_completed;
    uint32_t active_sessions;
    uint32_t buffer_too_small_errors;
    uint32_t sessions_created;
} cbcp_stats_t;

static uint8_t g_rx_buf[CBCP_BUF_SIZE];
static uint8_t g_tx_buf[CBCP_BUF_SIZE];
static uint8_t g_number_buf[MAX_CALLBACKNUMBER_SIZE + 1u];
static uint32_t g_last_tx_len;

static uint32_t g_parsed_type;
static uint32_t g_parsed_delay;
static uint32_t g_parsed_priv;
static uint32_t g_parsed_addr_type;
static uint32_t g_parsed_number_len;
static uint32_t g_parsed_option_count;

static cbcp_session_t g_sessions[CBCP_MAX_SESSIONS];
static cbcp_stats_t g_stats;

/* ------------------------------------------------------------------------- */
/* Internal helpers (no libc builtins)                                       */
/* ------------------------------------------------------------------------- */

static void cbcp_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void cbcp_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t cbcp_bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t cbcp_bounded_strlen(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t cbcp_wire_to_host16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void cbcp_host_to_wire16(uint32_t val, uint8_t *p) {
    p[0] = (uint8_t)((val >> 8) & 0xFFu);
    p[1] = (uint8_t)(val & 0xFFu);
}

static void cbcp_clear_session(cbcp_session_t *s) {
    s->in_use = 0u;
    s->f_server = 0u;
    s->state = CBCP_STATE_INITIAL;
    s->priv_flags = 0u;
    s->callback_delay = 0u;
    s->request_len = 0u;
    s->response_len = 0u;
    s->last_action = APA_NoAction;
    s->last_expected_id = 0u;
    s->last_need_number = 0u;
    s->last_error = NO_ERROR;
    s->last_tx_len = 0u;
    cbcp_zero_bytes(s->request_buf, CBCP_BUF_SIZE);
    cbcp_zero_bytes(s->response_buf, CBCP_BUF_SIZE);
    cbcp_zero_bytes(s->callback_number, MAX_CALLBACKNUMBER_SIZE + 1u);
}

static cbcp_session_t *cbcp_get_session(uint32_t handle) {
    if (handle == 0u || handle > CBCP_MAX_SESSIONS) {
        return 0;
    }
    if (!g_sessions[handle - 1u].in_use) {
        return 0;
    }
    return &g_sessions[handle - 1u];
}

static uint32_t cbcp_build_request_into(
    uint32_t priv_flags,
    uint32_t id,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    uint32_t off = PPP_CONFIG_HDR_LEN;

    *out_len = 0u;
    if (dst_cap < PPP_CONFIG_HDR_LEN) {
        g_stats.buffer_too_small_errors++;
        return ERROR_BUFFER_TOO_SMALL;
    }
    if ((priv_flags & RASPRIV_ALL_CALLBACK) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    dst[0] = (uint8_t)CBCP_CODE_Request;
    dst[1] = (uint8_t)(id & 0xFFu);

    /* rascbcp.c MakeRequest: NoCallback is included for NoCallback or CallerSet */
    if ((priv_flags & RASPRIV_NoCallback) || (priv_flags & RASPRIV_CallerSetCallback)) {
        if (dst_cap < off + PPP_OPTION_HDR_LEN) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[off] = (uint8_t)CBCP_TYPE_NO_CALLBACK;
        dst[off + 1u] = (uint8_t)PPP_OPTION_HDR_LEN;
        off += PPP_OPTION_HDR_LEN;
    }

    if (priv_flags & RASPRIV_CallerSetCallback) {
        /* Option len = PPP_OPTION_HDR_LEN + 3 (delay, addr_type, terminating NUL) */
        if (dst_cap < off + PPP_OPTION_HDR_LEN + 3u) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[off] = (uint8_t)CBCP_TYPE_CALLER_SET;
        dst[off + 1u] = (uint8_t)(PPP_OPTION_HDR_LEN + 3u);
        dst[off + 2u] = 0u;
        dst[off + 3u] = (uint8_t)CBCP_PSTN_NUMBER;
        dst[off + 4u] = 0u;
        off += PPP_OPTION_HDR_LEN + 3u;
    }

    if (priv_flags & RASPRIV_AdminSetCallback) {
        if (dst_cap < off + PPP_OPTION_HDR_LEN + 1u) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[off] = (uint8_t)CBCP_TYPE_CALLEE_SET;
        dst[off + 1u] = (uint8_t)(PPP_OPTION_HDR_LEN + 1u);
        dst[off + 2u] = 0u;
        off += PPP_OPTION_HDR_LEN + 1u;
    }

    cbcp_host_to_wire16(off, dst + 2u);
    *out_len = off;
    return NO_ERROR;
}

static uint32_t cbcp_parse_request_priv(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t *out_priv,
    uint32_t *out_mask,
    uint32_t *out_opt_count
) {
    uint32_t wire_len;
    uint32_t rem;
    uint32_t off;
    uint32_t priv = 0u;
    uint32_t mask = 0u;
    uint32_t count = 0u;

    *out_priv = 0u;
    *out_mask = 0u;
    *out_opt_count = 0u;

    if (pkt_len < PPP_CONFIG_HDR_LEN) {
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = cbcp_wire_to_host16(pkt + 2u);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > pkt_len) {
        return ERROR_PPP_INVALID_PACKET;
    }
    if (pkt[0] != CBCP_CODE_Request) {
        return ERROR_PPP_INVALID_PACKET;
    }

    rem = wire_len - PPP_CONFIG_HDR_LEN;
    off = PPP_CONFIG_HDR_LEN;
    while (rem > 0u) {
        uint8_t opt_type;
        uint32_t opt_len;
        if (rem < PPP_OPTION_HDR_LEN) {
            return ERROR_PPP_INVALID_PACKET;
        }
        opt_type = pkt[off];
        opt_len = (uint32_t)pkt[off + 1u];
        /* Guard against 0-length infinite loop and truncated options */
        if (opt_len < PPP_OPTION_HDR_LEN || opt_len > rem) {
            return ERROR_PPP_INVALID_PACKET;
        }

        switch (opt_type) {
        case CBCP_TYPE_NO_CALLBACK:
            priv |= RASPRIV_NoCallback;
            mask |= (1u << CBCP_TYPE_NO_CALLBACK);
            break;
        case CBCP_TYPE_CALLEE_SET:
            priv |= RASPRIV_AdminSetCallback;
            mask |= (1u << CBCP_TYPE_CALLEE_SET);
            break;
        case CBCP_TYPE_CALLER_SET:
            priv |= RASPRIV_CallerSetCallback;
            mask |= (1u << CBCP_TYPE_CALLER_SET);
            break;
        case CBCP_TYPE_NUMBER_LIST:
            mask |= (1u << CBCP_TYPE_NUMBER_LIST);
            break;
        default:
            break;
        }

        count++;
        off += opt_len;
        rem -= opt_len;
    }

    *out_mask = mask;
    *out_opt_count = count;

    /* rascbcp.c GetCallbackPrivilegeFromRequest precedence */
    if (priv & RASPRIV_CallerSetCallback) {
        *out_priv = RASPRIV_CallerSetCallback;
    } else if (priv & RASPRIV_AdminSetCallback) {
        *out_priv = RASPRIV_AdminSetCallback;
    } else if (priv & RASPRIV_NoCallback) {
        *out_priv = RASPRIV_NoCallback;
    } else {
        return ERROR_PPP_INVALID_PACKET;
    }

    return NO_ERROR;
}

static uint32_t cbcp_build_response_into(
    uint32_t priv_flag,
    const uint8_t *number,
    uint32_t delay_secs,
    uint32_t id,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    uint32_t opt_len;
    uint32_t total_len;
    uint32_t num_len = 0u;

    *out_len = 0u;
    if (dst_cap < PPP_CONFIG_HDR_LEN) {
        g_stats.buffer_too_small_errors++;
        return ERROR_BUFFER_TOO_SMALL;
    }
    if (delay_secs > CBCP_MAX_DELAY_SECS) {
        delay_secs = CBCP_MAX_DELAY_SECS;
    }

    dst[0] = (uint8_t)CBCP_CODE_Response;
    dst[1] = (uint8_t)(id & 0xFFu);

    if (priv_flag & RASPRIV_NoCallback) {
        opt_len = PPP_OPTION_HDR_LEN;
        total_len = PPP_CONFIG_HDR_LEN + opt_len;
        if (dst_cap < total_len) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[PPP_CONFIG_HDR_LEN] = (uint8_t)CBCP_TYPE_NO_CALLBACK;
        dst[PPP_CONFIG_HDR_LEN + 1u] = (uint8_t)opt_len;
    } else if (priv_flag & RASPRIV_CallerSetCallback) {
        if (number != 0) {
            num_len = cbcp_bounded_strlen(number, MAX_CALLBACKNUMBER_SIZE);
        }
        opt_len = PPP_OPTION_HDR_LEN + 3u + num_len;
        total_len = PPP_CONFIG_HDR_LEN + opt_len;
        if (opt_len > 255u || dst_cap < total_len) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[PPP_CONFIG_HDR_LEN] = (uint8_t)CBCP_TYPE_CALLER_SET;
        dst[PPP_CONFIG_HDR_LEN + 1u] = (uint8_t)opt_len;
        dst[PPP_CONFIG_HDR_LEN + 2u] = (uint8_t)delay_secs;
        dst[PPP_CONFIG_HDR_LEN + 3u] = (uint8_t)CBCP_PSTN_NUMBER;
        if (num_len > 0u) {
            cbcp_copy_bytes(dst + PPP_CONFIG_HDR_LEN + 4u, number, num_len);
        }
        dst[PPP_CONFIG_HDR_LEN + 4u + num_len] = 0u;
    } else if (priv_flag & RASPRIV_AdminSetCallback) {
        opt_len = PPP_OPTION_HDR_LEN + 1u;
        total_len = PPP_CONFIG_HDR_LEN + opt_len;
        if (dst_cap < total_len) {
            g_stats.buffer_too_small_errors++;
            return ERROR_BUFFER_TOO_SMALL;
        }
        dst[PPP_CONFIG_HDR_LEN] = (uint8_t)CBCP_TYPE_CALLEE_SET;
        dst[PPP_CONFIG_HDR_LEN + 1u] = (uint8_t)opt_len;
        dst[PPP_CONFIG_HDR_LEN + 2u] = (uint8_t)delay_secs;
    } else {
        return ERROR_INVALID_PARAMETER;
    }

    cbcp_host_to_wire16(total_len, dst + 2u);
    *out_len = total_len;
    return NO_ERROR;
}

static uint32_t cbcp_validate_response_buf(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t allowed_priv,
    uint32_t *out_priv,
    uint32_t *out_type,
    uint32_t *out_delay,
    uint32_t *out_addr_type,
    uint8_t *out_number,
    uint32_t *out_number_len
) {
    uint32_t wire_len;
    uint32_t opt_type;
    uint32_t opt_len;

    *out_priv = 0u;
    *out_type = 0u;
    *out_delay = 0u;
    *out_addr_type = 0u;
    *out_number_len = 0u;
    if (out_number != 0) {
        out_number[0] = 0u;
    }

    if (pkt_len < PPP_CONFIG_HDR_LEN + PPP_OPTION_HDR_LEN) {
        return ERROR_PPP_INVALID_PACKET;
    }
    if (pkt[0] != CBCP_CODE_Response) {
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = cbcp_wire_to_host16(pkt + 2u);
    if (wire_len > pkt_len) {
        return ERROR_PPP_INVALID_PACKET;
    }
    opt_type = (uint32_t)pkt[PPP_CONFIG_HDR_LEN];
    opt_len = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 1u];
    if (opt_len < PPP_OPTION_HDR_LEN || wire_len != opt_len + PPP_CONFIG_HDR_LEN) {
        return ERROR_PPP_INVALID_PACKET;
    }

    *out_type = opt_type;

    switch (opt_type) {
    case CBCP_TYPE_NO_CALLBACK:
        if (!((allowed_priv & RASPRIV_NoCallback) ||
              (allowed_priv & RASPRIV_CallerSetCallback))) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (opt_len != PPP_OPTION_HDR_LEN) {
            return ERROR_PPP_INVALID_PACKET;
        }
        *out_priv = RASPRIV_NoCallback;
        break;

    case CBCP_TYPE_CALLEE_SET:
        if (!(allowed_priv & RASPRIV_AdminSetCallback)) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (opt_len < PPP_OPTION_HDR_LEN + 1u) {
            return ERROR_PPP_INVALID_PACKET;
        }
        *out_priv = RASPRIV_AdminSetCallback;
        *out_delay = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 2u];
        break;

    case CBCP_TYPE_CALLER_SET:
        if (!(allowed_priv & RASPRIV_CallerSetCallback)) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (opt_len < PPP_OPTION_HDR_LEN + 3u) {
            return ERROR_PPP_INVALID_PACKET;
        }
        {
            uint32_t max_addr_bytes = opt_len - (PPP_OPTION_HDR_LEN + 2u);
            uint32_t num_len = cbcp_bounded_strlen(pkt + PPP_CONFIG_HDR_LEN + 4u, max_addr_bytes);
            if (num_len > MAX_CALLBACKNUMBER_SIZE) {
                return ERROR_PPP_INVALID_PACKET;
            }
            *out_priv = RASPRIV_CallerSetCallback;
            *out_delay = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 2u];
            *out_addr_type = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 3u];
            *out_number_len = num_len;
            if (out_number != 0) {
                if (num_len > 0u) {
                    cbcp_copy_bytes(out_number, pkt + PPP_CONFIG_HDR_LEN + 4u, num_len);
                }
                out_number[num_len] = 0u;
            }
        }
        break;

    case CBCP_TYPE_NUMBER_LIST:
        if (opt_len < PPP_OPTION_HDR_LEN + 3u) {
            return ERROR_PPP_INVALID_PACKET;
        }
        {
            uint32_t max_addr_bytes = opt_len - (PPP_OPTION_HDR_LEN + 2u);
            uint32_t num_len = cbcp_bounded_strlen(pkt + PPP_CONFIG_HDR_LEN + 4u, max_addr_bytes);
            if (num_len > MAX_CALLBACKNUMBER_SIZE) {
                return ERROR_PPP_INVALID_PACKET;
            }
            *out_delay = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 2u];
            *out_addr_type = (uint32_t)pkt[PPP_CONFIG_HDR_LEN + 3u];
            *out_number_len = num_len;
            if (out_number != 0) {
                if (num_len > 0u) {
                    cbcp_copy_bytes(out_number, pkt + PPP_CONFIG_HDR_LEN + 4u, num_len);
                }
                out_number[num_len] = 0u;
            }
        }
        break;

    default:
        return ERROR_PPP_INVALID_PACKET;
    }

    return NO_ERROR;
}

/* ------------------------------------------------------------------------- */
/* Exported lifecycle and buffer accessors                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void cbcp_reset(void) {
    uint32_t i;
    cbcp_zero_bytes(g_rx_buf, CBCP_BUF_SIZE);
    cbcp_zero_bytes(g_tx_buf, CBCP_BUF_SIZE);
    cbcp_zero_bytes(g_number_buf, MAX_CALLBACKNUMBER_SIZE + 1u);
    g_last_tx_len = 0u;
    g_parsed_type = 0u;
    g_parsed_delay = 0u;
    g_parsed_priv = 0u;
    g_parsed_addr_type = 0u;
    g_parsed_number_len = 0u;
    g_parsed_option_count = 0u;
    for (i = 0u; i < CBCP_MAX_SESSIONS; i++) {
        cbcp_clear_session(&g_sessions[i]);
    }
    g_stats.requests_sent = 0u;
    g_stats.requests_recv = 0u;
    g_stats.responses_sent = 0u;
    g_stats.responses_recv = 0u;
    g_stats.acks_sent = 0u;
    g_stats.acks_recv = 0u;
    g_stats.invalid_packets = 0u;
    g_stats.timeouts = 0u;
    g_stats.sessions_completed = 0u;
    g_stats.active_sessions = 0u;
    g_stats.buffer_too_small_errors = 0u;
    g_stats.sessions_created = 0u;
}

WASM_EXPORT uint32_t cbcp_get_protocol_id(void) {
    return PPP_CBCP_PROTOCOL;
}

WASM_EXPORT uint32_t cbcp_get_recognize_count(void) {
    return MAX_CBCP_CODE + 1u;
}

WASM_EXPORT uint32_t cbcp_get_rx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_rx_buf;
}

WASM_EXPORT uint32_t cbcp_get_tx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_tx_buf;
}

WASM_EXPORT uint32_t cbcp_get_buf_size(void) {
    return CBCP_BUF_SIZE;
}

WASM_EXPORT uint32_t cbcp_get_number_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_number_buf;
}

WASM_EXPORT uint32_t cbcp_get_number_buf_size(void) {
    return MAX_CALLBACKNUMBER_SIZE + 1u;
}

WASM_EXPORT uint32_t cbcp_get_last_tx_len(void) {
    return g_last_tx_len;
}

/* ------------------------------------------------------------------------- */
/* Exported validation helpers                                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cbcp_is_valid_code(uint32_t code) {
    return (code >= CBCP_CODE_Request && code <= MAX_CBCP_CODE) ? 1u : 0u;
}

WASM_EXPORT uint32_t cbcp_is_valid_type(uint32_t opt_type) {
    return (opt_type >= CBCP_TYPE_NO_CALLBACK && opt_type <= CBCP_TYPE_NUMBER_LIST) ? 1u : 0u;
}

WASM_EXPORT uint32_t cbcp_clamp_delay(uint32_t delay_secs) {
    return (delay_secs > CBCP_MAX_DELAY_SECS) ? CBCP_MAX_DELAY_SECS : delay_secs;
}

WASM_EXPORT uint32_t cbcp_delay_is_valid(uint32_t delay_secs) {
    return (delay_secs <= CBCP_MAX_DELAY_SECS) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* Exported packet build and parse helpers                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cbcp_make_request(uint32_t priv_flags, uint32_t id, uint32_t tx_buf_cap) {
    uint32_t cap = (tx_buf_cap > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : tx_buf_cap;
    uint32_t out_len = 0u;
    uint32_t err = cbcp_build_request_into(priv_flags, id, g_tx_buf, cap, &out_len);
    g_last_tx_len = out_len;
    if (err == NO_ERROR) {
        g_stats.requests_sent++;
    }
    return err;
}

WASM_EXPORT uint32_t cbcp_make_response(
    uint32_t priv_flag,
    uint32_t delay_secs,
    uint32_t id,
    uint32_t tx_buf_cap
) {
    uint32_t cap = (tx_buf_cap > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : tx_buf_cap;
    uint32_t out_len = 0u;
    uint32_t err = cbcp_build_response_into(
        priv_flag,
        g_number_buf,
        delay_secs,
        id,
        g_tx_buf,
        cap,
        &out_len
    );
    g_last_tx_len = out_len;
    if (err == NO_ERROR) {
        g_stats.responses_sent++;
    }
    return err;
}

WASM_EXPORT uint32_t cbcp_make_number_list_response(
    uint32_t delay_secs,
    uint32_t addr_type,
    uint32_t id,
    uint32_t tx_buf_cap
) {
    uint32_t cap = (tx_buf_cap > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : tx_buf_cap;
    uint32_t num_len = cbcp_bounded_strlen(g_number_buf, MAX_CALLBACKNUMBER_SIZE);
    uint32_t opt_len = PPP_OPTION_HDR_LEN + 3u + num_len;
    uint32_t total_len = PPP_CONFIG_HDR_LEN + opt_len;

    g_last_tx_len = 0u;
    if (opt_len > 255u || cap < total_len) {
        g_stats.buffer_too_small_errors++;
        return ERROR_BUFFER_TOO_SMALL;
    }

    g_tx_buf[0] = (uint8_t)CBCP_CODE_Response;
    g_tx_buf[1] = (uint8_t)(id & 0xFFu);
    cbcp_host_to_wire16(total_len, g_tx_buf + 2u);
    g_tx_buf[PPP_CONFIG_HDR_LEN] = (uint8_t)CBCP_TYPE_NUMBER_LIST;
    g_tx_buf[PPP_CONFIG_HDR_LEN + 1u] = (uint8_t)opt_len;
    g_tx_buf[PPP_CONFIG_HDR_LEN + 2u] = (uint8_t)cbcp_clamp_delay(delay_secs);
    g_tx_buf[PPP_CONFIG_HDR_LEN + 3u] = (uint8_t)(addr_type & 0xFFu);
    if (num_len > 0u) {
        cbcp_copy_bytes(g_tx_buf + PPP_CONFIG_HDR_LEN + 4u, g_number_buf, num_len);
    }
    g_tx_buf[PPP_CONFIG_HDR_LEN + 4u + num_len] = 0u;

    g_last_tx_len = total_len;
    g_stats.responses_sent++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t cbcp_make_ack_from_rx(uint32_t rx_len, uint32_t tx_buf_cap) {
    uint32_t cap = (tx_buf_cap > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : tx_buf_cap;
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    uint32_t wire_len;

    g_last_tx_len = 0u;
    if (len < PPP_CONFIG_HDR_LEN) {
        g_stats.invalid_packets++;
        return ERROR_PPP_INVALID_PACKET;
    }
    wire_len = cbcp_wire_to_host16(g_rx_buf + 2u);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > len || g_rx_buf[0] != CBCP_CODE_Response) {
        g_stats.invalid_packets++;
        return ERROR_PPP_INVALID_PACKET;
    }
    if (cap < wire_len) {
        g_stats.buffer_too_small_errors++;
        return ERROR_BUFFER_TOO_SMALL;
    }
    cbcp_copy_bytes(g_tx_buf, g_rx_buf, wire_len);
    g_tx_buf[0] = (uint8_t)CBCP_CODE_Ack;
    g_last_tx_len = wire_len;
    g_stats.acks_sent++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t cbcp_parse_header(uint32_t rx_len) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    uint32_t wire_len;
    if (len < PPP_CONFIG_HDR_LEN) {
        return 0u;
    }
    wire_len = cbcp_wire_to_host16(g_rx_buf + 2u);
    if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > len) {
        return 0u;
    }
    if (!cbcp_is_valid_code((uint32_t)g_rx_buf[0])) {
        return 0u;
    }
    return (uint32_t)g_rx_buf[0];
}

WASM_EXPORT uint32_t cbcp_get_header_id(uint32_t rx_len) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    if (len < PPP_CONFIG_HDR_LEN) {
        return 0u;
    }
    return (uint32_t)g_rx_buf[1];
}

WASM_EXPORT uint32_t cbcp_get_header_length(uint32_t rx_len) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    if (len < PPP_CONFIG_HDR_LEN) {
        return 0u;
    }
    return cbcp_wire_to_host16(g_rx_buf + 2u);
}

WASM_EXPORT uint32_t cbcp_get_privilege_from_request(uint32_t rx_len) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    uint32_t priv = 0u;
    uint32_t mask = 0u;
    uint32_t count = 0u;
    if (cbcp_parse_request_priv(g_rx_buf, len, &priv, &mask, &count) != NO_ERROR) {
        g_stats.invalid_packets++;
        return 0u;
    }
    g_parsed_priv = priv;
    g_parsed_option_count = count;
    return priv;
}

WASM_EXPORT uint32_t cbcp_get_request_option_mask(uint32_t rx_len) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    uint32_t priv = 0u;
    uint32_t mask = 0u;
    uint32_t count = 0u;
    if (cbcp_parse_request_priv(g_rx_buf, len, &priv, &mask, &count) != NO_ERROR) {
        return 0u;
    }
    g_parsed_priv = priv;
    g_parsed_option_count = count;
    return mask;
}

WASM_EXPORT uint32_t cbcp_validate_response(uint32_t rx_len, uint32_t allowed_priv_mask) {
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    uint32_t err = cbcp_validate_response_buf(
        g_rx_buf,
        len,
        allowed_priv_mask,
        &g_parsed_priv,
        &g_parsed_type,
        &g_parsed_delay,
        &g_parsed_addr_type,
        g_number_buf,
        &g_parsed_number_len
    );
    if (err != NO_ERROR) {
        g_stats.invalid_packets++;
    }
    return err;
}

WASM_EXPORT uint32_t cbcp_get_parsed_type(void) {
    return g_parsed_type;
}

WASM_EXPORT uint32_t cbcp_get_parsed_delay(void) {
    return g_parsed_delay;
}

WASM_EXPORT uint32_t cbcp_get_parsed_priv(void) {
    return g_parsed_priv;
}

WASM_EXPORT uint32_t cbcp_get_parsed_addr_type(void) {
    return g_parsed_addr_type;
}

WASM_EXPORT uint32_t cbcp_get_parsed_number_len(void) {
    return g_parsed_number_len;
}

WASM_EXPORT uint32_t cbcp_get_parsed_option_count(void) {
    return g_parsed_option_count;
}

/* ------------------------------------------------------------------------- */
/* Exported client/server state machine (CbCPBegin/End/MakeMessage)          */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cbcp_session_begin(
    uint32_t is_server,
    uint32_t priv_mask,
    uint32_t delay_secs
) {
    uint32_t i;
    for (i = 0u; i < CBCP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            cbcp_session_t *s = &g_sessions[i];
            cbcp_clear_session(s);
            s->in_use = 1u;
            s->f_server = is_server ? 1u : 0u;
            s->state = CBCP_STATE_INITIAL;
            if (s->f_server) {
                s->priv_flags = priv_mask & RASPRIV_ALL_CALLBACK;
                cbcp_copy_bytes(s->callback_number, g_number_buf, MAX_CALLBACKNUMBER_SIZE + 1u);
                s->callback_number[MAX_CALLBACKNUMBER_SIZE] = 0u;
            } else {
                s->callback_delay = cbcp_clamp_delay(delay_secs);
            }
            g_stats.active_sessions++;
            g_stats.sessions_created++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t cbcp_session_end(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    if (s == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    cbcp_clear_session(s);
    if (g_stats.active_sessions > 0u) {
        g_stats.active_sessions--;
    }
    return NO_ERROR;
}

WASM_EXPORT uint32_t cbcp_session_set_number(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    if (s == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    cbcp_copy_bytes(s->callback_number, g_number_buf, MAX_CALLBACKNUMBER_SIZE + 1u);
    s->callback_number[MAX_CALLBACKNUMBER_SIZE] = 0u;
    return NO_ERROR;
}

static uint32_t cbcp_client_step(cbcp_session_t *s, uint32_t rx_len, uint32_t has_rx) {
    uint32_t err;
    uint32_t out_len = 0u;

    s->last_error = NO_ERROR;
    s->last_need_number = 0u;
    s->last_tx_len = 0u;

    switch (s->state) {
    case CBCP_STATE_INITIAL:
        s->state = CBCP_STATE_WAIT_FOR_REQUEST;
        s->last_action = APA_NoAction;
        return APA_NoAction;

    case CBCP_STATE_WAIT_FOR_REQUEST: {
        uint32_t wire_len;
        uint32_t priv = 0u;
        uint32_t mask = 0u;
        uint32_t count = 0u;

        if (!has_rx || rx_len < PPP_CONFIG_HDR_LEN) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        wire_len = cbcp_wire_to_host16(g_rx_buf + 2u);
        if (wire_len < PPP_CONFIG_HDR_LEN || wire_len > rx_len || g_rx_buf[0] != CBCP_CODE_Request) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        g_stats.requests_recv++;

        cbcp_copy_bytes(s->request_buf, g_rx_buf, wire_len);
        s->request_len = wire_len;

        err = cbcp_parse_request_priv(s->request_buf, s->request_len, &priv, &mask, &count);
        if (err != NO_ERROR) {
            s->last_error = err;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        s->priv_flags = priv;
        g_parsed_priv = priv;
        g_parsed_option_count = count;

        if (s->priv_flags == RASPRIV_CallerSetCallback) {
            s->last_need_number = 1u;
            s->last_action = APA_NoAction;
            s->state = CBCP_STATE_GET_CALLBACK_NUMBER;
            return APA_NoAction;
        }

        err = cbcp_build_response_into(
            s->priv_flags,
            0,
            s->callback_delay,
            (uint32_t)s->request_buf[1],
            g_tx_buf,
            CBCP_BUF_SIZE,
            &out_len
        );
        if (err != NO_ERROR) {
            s->last_error = err;
            return CBCP_ACTION_ERROR;
        }

        cbcp_copy_bytes(s->response_buf, g_tx_buf, out_len);
        s->response_len = out_len;
        s->last_tx_len = out_len;
        g_last_tx_len = out_len;
        g_stats.responses_sent++;
        s->last_expected_id = (uint32_t)s->request_buf[1];
        s->last_action = APA_SendWithTimeout;
        s->state = CBCP_STATE_WAIT_FOR_ACK;
        return APA_SendWithTimeout;
    }

    case CBCP_STATE_GET_CALLBACK_NUMBER:
        if (!has_rx) {
            if (g_number_buf[0] == 0u) {
                s->priv_flags = RASPRIV_NoCallback;
                s->callback_number[0] = 0u;
            } else {
                cbcp_copy_bytes(s->callback_number, g_number_buf, MAX_CALLBACKNUMBER_SIZE + 1u);
                s->callback_number[MAX_CALLBACKNUMBER_SIZE] = 0u;
            }
            err = cbcp_build_response_into(
                s->priv_flags,
                s->callback_number,
                s->callback_delay,
                (uint32_t)s->request_buf[1],
                g_tx_buf,
                CBCP_BUF_SIZE,
                &out_len
            );
            if (err != NO_ERROR) {
                s->last_error = err;
                return CBCP_ACTION_ERROR;
            }
            cbcp_copy_bytes(s->response_buf, g_tx_buf, out_len);
            s->response_len = out_len;
            s->last_tx_len = out_len;
            g_last_tx_len = out_len;
            g_stats.responses_sent++;
            s->last_expected_id = (uint32_t)s->response_buf[1];
            s->last_action = APA_SendWithTimeout;
            s->state = CBCP_STATE_WAIT_FOR_ACK;
            return APA_SendWithTimeout;
        }

        if (rx_len < PPP_CONFIG_HDR_LEN || g_rx_buf[0] != CBCP_CODE_Request) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        g_stats.requests_recv++;
        if (cbcp_wire_to_host16(g_rx_buf + 2u) != s->request_len ||
            !cbcp_bytes_equal(
                s->request_buf + PPP_CONFIG_HDR_LEN,
                g_rx_buf + PPP_CONFIG_HDR_LEN,
                s->request_len - PPP_CONFIG_HDR_LEN)) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        s->request_buf[1] = g_rx_buf[1];
        s->last_action = APA_NoAction;
        return APA_NoAction;

    case CBCP_STATE_WAIT_FOR_ACK:
        if (!has_rx) {
            /* Timeout: resend saved response */
            g_stats.timeouts++;
            cbcp_copy_bytes(g_tx_buf, s->response_buf, s->response_len);
            s->last_tx_len = s->response_len;
            g_last_tx_len = s->response_len;
            g_stats.responses_sent++;
            s->last_action = APA_SendWithTimeout;
            return APA_SendWithTimeout;
        }

        if (rx_len < PPP_CONFIG_HDR_LEN) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }

        if (g_rx_buf[0] == CBCP_CODE_Request) {
            g_stats.requests_recv++;
            if (cbcp_wire_to_host16(g_rx_buf + 2u) != s->request_len ||
                !cbcp_bytes_equal(
                    s->request_buf + PPP_CONFIG_HDR_LEN,
                    g_rx_buf + PPP_CONFIG_HDR_LEN,
                    s->request_len - PPP_CONFIG_HDR_LEN)) {
                s->last_error = ERROR_PPP_INVALID_PACKET;
                g_stats.invalid_packets++;
                return CBCP_ACTION_ERROR;
            }
            s->request_buf[1] = g_rx_buf[1];
            s->response_buf[1] = g_rx_buf[1];
            s->last_expected_id = (uint32_t)g_rx_buf[1];
            cbcp_copy_bytes(g_tx_buf, s->response_buf, s->response_len);
            s->last_tx_len = s->response_len;
            g_last_tx_len = s->response_len;
            g_stats.responses_sent++;
            s->last_action = APA_SendWithTimeout;
            return APA_SendWithTimeout;
        }

        if (g_rx_buf[0] == CBCP_CODE_Ack) {
            g_stats.acks_recv++;
            if (cbcp_wire_to_host16(g_rx_buf + 2u) != s->response_len ||
                !cbcp_bytes_equal(
                    s->response_buf + PPP_CONFIG_HDR_LEN,
                    g_rx_buf + PPP_CONFIG_HDR_LEN,
                    s->response_len - PPP_CONFIG_HDR_LEN)) {
                /* Invalid Ack: resend response */
                g_stats.invalid_packets++;
                cbcp_copy_bytes(g_tx_buf, s->response_buf, s->response_len);
                s->last_tx_len = s->response_len;
                g_last_tx_len = s->response_len;
                g_stats.responses_sent++;
                s->last_action = APA_SendWithTimeout;
                return APA_SendWithTimeout;
            }
            s->state = CBCP_STATE_DONE;
            s->last_action = APA_Done;
            g_stats.sessions_completed++;
            return APA_Done;
        }

        s->last_error = ERROR_PPP_INVALID_PACKET;
        g_stats.invalid_packets++;
        return CBCP_ACTION_ERROR;

    default:
        s->last_action = APA_NoAction;
        return APA_NoAction;
    }
}

static uint32_t cbcp_server_step(cbcp_session_t *s, uint32_t rx_len, uint32_t has_rx) {
    uint32_t err;
    uint32_t out_len = 0u;

    s->last_error = NO_ERROR;
    s->last_need_number = 0u;
    s->last_tx_len = 0u;

    switch (s->state) {
    case CBCP_STATE_INITIAL:
        err = cbcp_build_request_into(s->priv_flags, 1u, g_tx_buf, CBCP_BUF_SIZE, &out_len);
        if (err != NO_ERROR) {
            s->last_error = err;
            return CBCP_ACTION_ERROR;
        }
        cbcp_copy_bytes(s->request_buf, g_tx_buf, out_len);
        s->request_len = out_len;
        s->last_tx_len = out_len;
        g_last_tx_len = out_len;
        g_stats.requests_sent++;
        s->last_expected_id = 1u;
        s->last_action = APA_SendWithTimeout2;
        s->state = CBCP_STATE_WAIT_FOR_RESPONSE;
        return APA_SendWithTimeout2;

    case CBCP_STATE_WAIT_FOR_RESPONSE:
        if (!has_rx) {
            /* Timeout: increment request Id and resend */
            g_stats.timeouts++;
            s->request_buf[1] = (uint8_t)(s->request_buf[1] + 1u);
            cbcp_copy_bytes(g_tx_buf, s->request_buf, s->request_len);
            s->last_tx_len = s->request_len;
            g_last_tx_len = s->request_len;
            g_stats.requests_sent++;
            s->last_expected_id = (uint32_t)s->request_buf[1];
            s->last_action = APA_SendWithTimeout2;
            return APA_SendWithTimeout2;
        }
        /* fall through */

    case CBCP_STATE_DONE:
        if (!has_rx) {
            s->last_action = APA_NoAction;
            return APA_NoAction;
        }
        if (rx_len < PPP_CONFIG_HDR_LEN || g_rx_buf[0] != CBCP_CODE_Response) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }
        g_stats.responses_recv++;

        if (g_rx_buf[1] != s->request_buf[1]) {
            s->last_error = ERROR_PPP_INVALID_PACKET;
            g_stats.invalid_packets++;
            return CBCP_ACTION_ERROR;
        }

        {
            uint32_t wire_len;
            uint32_t parsed_priv = 0u;
            uint32_t parsed_type = 0u;
            uint32_t parsed_delay = 0u;
            uint32_t parsed_addr_type = 0u;
            uint32_t parsed_num_len = 0u;

            err = cbcp_validate_response_buf(
                g_rx_buf,
                rx_len,
                s->priv_flags,
                &parsed_priv,
                &parsed_type,
                &parsed_delay,
                &parsed_addr_type,
                g_number_buf,
                &parsed_num_len
            );
            if (err == ERROR_PPP_INVALID_PACKET) {
                /* Invalid response: increment request Id and resend */
                g_stats.invalid_packets++;
                s->request_buf[1] = (uint8_t)(s->request_buf[1] + 1u);
                cbcp_copy_bytes(g_tx_buf, s->request_buf, s->request_len);
                s->last_tx_len = s->request_len;
                g_last_tx_len = s->request_len;
                g_stats.requests_sent++;
                s->last_expected_id = (uint32_t)s->request_buf[1];
                s->last_action = APA_SendWithTimeout2;
                s->state = CBCP_STATE_WAIT_FOR_RESPONSE;
                return APA_SendWithTimeout2;
            }
            if (err != NO_ERROR) {
                s->last_error = err;
                return CBCP_ACTION_ERROR;
            }

            g_parsed_priv = parsed_priv;
            g_parsed_type = parsed_type;
            g_parsed_delay = parsed_delay;
            g_parsed_addr_type = parsed_addr_type;
            g_parsed_number_len = parsed_num_len;

            s->priv_flags = parsed_priv;
            if (parsed_type == CBCP_TYPE_CALLEE_SET || parsed_type == CBCP_TYPE_CALLER_SET) {
                s->callback_delay = parsed_delay;
            }
            if (parsed_type == CBCP_TYPE_CALLER_SET) {
                cbcp_copy_bytes(s->callback_number, g_number_buf, parsed_num_len);
                s->callback_number[parsed_num_len] = 0u;
            }

            wire_len = cbcp_wire_to_host16(g_rx_buf + 2u);
            cbcp_copy_bytes(g_tx_buf, g_rx_buf, wire_len);
            g_tx_buf[0] = (uint8_t)CBCP_CODE_Ack;
            g_tx_buf[1] = g_rx_buf[1];
            s->last_tx_len = wire_len;
            g_last_tx_len = wire_len;
            g_stats.acks_sent++;
            s->state = CBCP_STATE_DONE;
            s->last_action = APA_SendAndDone;
            g_stats.sessions_completed++;
            return APA_SendAndDone;
        }

    default:
        s->last_action = APA_NoAction;
        return APA_NoAction;
    }
}

WASM_EXPORT uint32_t cbcp_session_step(uint32_t handle, uint32_t rx_len, uint32_t has_rx) {
    cbcp_session_t *s = cbcp_get_session(handle);
    uint32_t len = (rx_len > CBCP_BUF_SIZE) ? CBCP_BUF_SIZE : rx_len;
    if (s == 0) {
        return CBCP_ACTION_ERROR;
    }
    return s->f_server ? cbcp_server_step(s, len, has_rx) : cbcp_client_step(s, len, has_rx);
}

WASM_EXPORT uint32_t cbcp_session_get_state(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->state;
}

WASM_EXPORT uint32_t cbcp_session_get_action(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? CBCP_ACTION_ERROR : s->last_action;
}

WASM_EXPORT uint32_t cbcp_session_get_expected_id(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->last_expected_id;
}

WASM_EXPORT uint32_t cbcp_session_get_priv(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->priv_flags;
}

WASM_EXPORT uint32_t cbcp_session_get_delay(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->callback_delay;
}

WASM_EXPORT uint32_t cbcp_session_get_need_number(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->last_need_number;
}

WASM_EXPORT uint32_t cbcp_session_get_error(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? ERROR_INVALID_PARAMETER : s->last_error;
}

WASM_EXPORT uint32_t cbcp_session_get_tx_len(uint32_t handle) {
    cbcp_session_t *s = cbcp_get_session(handle);
    return (s == 0) ? 0u : s->last_tx_len;
}

/* ------------------------------------------------------------------------- */
/* Exported statistics                                                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cbcp_stats_get(uint32_t stat_id) {
    switch (stat_id) {
    case 0u:  return g_stats.requests_sent;
    case 1u:  return g_stats.requests_recv;
    case 2u:  return g_stats.responses_sent;
    case 3u:  return g_stats.responses_recv;
    case 4u:  return g_stats.acks_sent;
    case 5u:  return g_stats.acks_recv;
    case 6u:  return g_stats.invalid_packets;
    case 7u:  return g_stats.timeouts;
    case 8u:  return g_stats.sessions_completed;
    case 9u:  return g_stats.active_sessions;
    case 10u: return g_stats.buffer_too_small_errors;
    case 11u: return g_stats.sessions_created;
    default:  return 0u;
    }
}

WASM_EXPORT void cbcp_stats_reset(void) {
    g_stats.requests_sent = 0u;
    g_stats.requests_recv = 0u;
    g_stats.responses_sent = 0u;
    g_stats.responses_recv = 0u;
    g_stats.acks_sent = 0u;
    g_stats.acks_recv = 0u;
    g_stats.invalid_packets = 0u;
    g_stats.timeouts = 0u;
    g_stats.sessions_completed = 0u;
    g_stats.buffer_too_small_errors = 0u;
    g_stats.sessions_created = 0u;
}
