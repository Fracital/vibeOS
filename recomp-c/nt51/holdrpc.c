/*
 * NT 5.1 Cluster HoldRPC Utility (holdrpc.c / cluspw.exe)
 * Standalone freestanding C -> WASM port.
 *
 * Grounded in:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/holdrpc/holdrpc.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/holdrpc/sources
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/holdrpc/hold.cmd
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/holdrpc/rel.cmd
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/idl/api_rpc.idl
 *
 * holdrpc.c tests the hold intracluster RPC feature:
 *   1. argv[1] is sleep time in seconds parsed via _wtoi.
 *   2. argv[2..N] are cluster node names (up to 10: RPC_BINDING_HANDLE rpcHandle[10]).
 *   3. NULL or empty node name binds over ncalrpc to endpoint "clusapi".
 *   4. Non-empty node name binds over ncadg_ip_udp and calls RpcEpResolveBinding
 *      against clusapi_v2_0_c_ifspec.
 *   5. All bindings apply RpcBindingSetAuthInfoW with
 *      RPC_C_AUTHN_LEVEL_CONNECT, RPC_C_AUTHN_WINNT, and RPC_C_AUTHZ_NAME.
 *   6. ApiHoldRpcCalls is issued to each node, logging status per node.
 *   7. Sleep(sleepTime * 1000) holds the calls open.
 *   8. ApiReleaseRpcCalls is issued to each node, logging status per node.
 *   9. RpcBindingFree releases each handle.
 *
 * Note: Because real Win32 RPC/LPC transports (rpcrt4.lib, clusapi service) are
 * absent in freestanding WASM, this module faithfully implements the CLI parsing,
 * binding-string composition, auth metadata setup, hold/sleep/release/free state
 * machine, fault-status reporting, and formatted log output with static buffers.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Real constants from holdrpc.c and api_rpc.idl */
#define HOLDRPC_MAX_NODES               10u   /* RPC_BINDING_HANDLE rpcHandle[10] */
#define HOLDRPC_MAX_NODE_NAME_LEN       63u
#define HOLDRPC_MAX_BINDING_LEN         127u
#define HOLDRPC_IO_BUF_SIZE             256u
#define HOLDRPC_LOG_BUF_SIZE            2048u
#define HOLDRPC_MAX_SLEEP_SECONDS       4294967u /* max s where s * 1000 fits in uint32_t */

/* Cluster API RPC interface UUID (holdrpc.c:81,101; api_rpc.idl:23) */
static const char HOLDRPC_CLUSAPI_UUID[] = "b97db8b2-4c63-11cf-bff6-08002be23f2f";
static const char HOLDRPC_PROTSEQ_STR_LRPC[] = "ncalrpc";
static const char HOLDRPC_ENDPOINT_LRPC[] = "clusapi";
static const char HOLDRPC_PROTSEQ_STR_UDP[] = "ncadg_ip_udp";

/* Standard Windows RPC status codes */
#define RPC_S_OK                        0u
#define ERROR_INVALID_PARAMETER         87u
#define RPC_S_INVALID_STRING_BINDING    1700u
#define RPC_S_INVALID_BINDING           1702u
#define RPC_S_OUT_OF_RESOURCES          1721u
#define RPC_S_SERVER_UNAVAILABLE        1722u
#define RPC_S_CALL_FAILED               1726u

/* Standard Windows RPC auth constants (holdrpc.c:127-130) */
#define RPC_C_AUTHN_LEVEL_CONNECT       2u
#define RPC_C_AUTHN_WINNT               10u
#define RPC_C_AUTHZ_NAME                1u

/* Protocol sequence tags */
#define HOLDRPC_PROTSEQ_NONE            0u
#define HOLDRPC_PROTSEQ_LRPC            1u
#define HOLDRPC_PROTSEQ_UDP             2u

/* Per-node lifecycle states */
#define HOLDRPC_NODE_INIT               0u
#define HOLDRPC_NODE_BOUND              1u
#define HOLDRPC_NODE_HELD               2u
#define HOLDRPC_NODE_RELEASED           3u
#define HOLDRPC_NODE_FREED              4u

/* Overall session phases mirroring wmain() flow in holdrpc.c */
#define HOLDRPC_PHASE_INIT              0u
#define HOLDRPC_PHASE_BOUND             1u
#define HOLDRPC_PHASE_HELD              2u
#define HOLDRPC_PHASE_SLEEPING          3u
#define HOLDRPC_PHASE_RELEASED          4u
#define HOLDRPC_PHASE_DONE              5u
#define HOLDRPC_PHASE_ERROR             6u

struct holdrpc_node {
    uint8_t valid;
    uint8_t protseq_type;
    uint8_t ep_resolved;
    uint8_t state;
    uint32_t handle;
    uint32_t authn_level;
    uint32_t authn_svc;
    uint32_t authz_svc;
    uint32_t hold_status;
    uint32_t release_status;
    uint32_t injected_hold_status;
    uint32_t injected_release_status;
    uint32_t name_len;
    uint8_t name[HOLDRPC_MAX_NODE_NAME_LEN + 1u];
    uint32_t binding_len;
    uint8_t binding[HOLDRPC_MAX_BINDING_LEN + 1u];
};

static struct holdrpc_node g_nodes[HOLDRPC_MAX_NODES];
static uint32_t g_num_nodes;
static uint32_t g_sleep_seconds;
static uint32_t g_sleep_ms;
static uint32_t g_elapsed_ms;
static uint32_t g_phase;
static uint32_t g_last_status;
static uint32_t g_next_handle;
static uint8_t g_io_buf[HOLDRPC_IO_BUF_SIZE];
static uint8_t g_log_buf[HOLDRPC_LOG_BUF_SIZE];
static uint32_t g_log_len;

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        ++n;
    }
    return n;
}

static void log_char(uint8_t c) {
    if (g_log_len + 1u < HOLDRPC_LOG_BUF_SIZE) {
        g_log_buf[g_log_len] = c;
        ++g_log_len;
        g_log_buf[g_log_len] = 0u;
    }
}

static void log_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        log_char((uint8_t)s[i]);
        ++i;
    }
}

static void log_bytes(const uint8_t *p, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        log_char(p[i]);
    }
}

static void log_u32(uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        log_char((uint8_t)'0');
        return;
    }
    while (v > 0u) {
        uint32_t d = v % 10u;
        tmp[n] = (uint8_t)('0' + d);
        ++n;
        v = v / 10u;
    }
    while (n > 0u) {
        --n;
        log_char(tmp[n]);
    }
}

static void append_cstr_to(uint8_t *dst, uint32_t max_len, uint32_t *pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && *pos < max_len) {
        dst[*pos] = (uint8_t)s[i];
        ++(*pos);
        ++i;
    }
    if (*pos <= max_len) {
        dst[*pos] = 0u;
    }
}

static void append_bytes_to(uint8_t *dst, uint32_t max_len, uint32_t *pos, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len && *pos < max_len; ++i) {
        dst[*pos] = src[i];
        ++(*pos);
    }
    if (*pos <= max_len) {
        dst[*pos] = 0u;
    }
}

/* Matches _wtoi behavior for unsigned decimal seconds in holdrpc.c:64 */
static uint32_t parse_u32_ascii(const uint8_t *p, uint32_t len) {
    uint32_t i = 0u;
    uint32_t acc = 0u;
    while (i < len && (p[i] == ' ' || p[i] == '\t')) {
        ++i;
    }
    if (i < len && p[i] == '+') {
        ++i;
    }
    while (i < len && p[i] >= '0' && p[i] <= '9') {
        uint32_t digit = (uint32_t)(p[i] - '0');
        if (acc > (0xFFFFFFFFu - digit) / 10u) {
            return HOLDRPC_MAX_SLEEP_SECONDS;
        }
        acc = acc * 10u + digit;
        ++i;
    }
    return acc;
}

static void log_error_exit(uint32_t status) {
    g_last_status = status;
    g_phase = HOLDRPC_PHASE_ERROR;
    log_cstr("died: status = ");
    log_u32(status);
    log_char((uint8_t)'\n');
}

static void reset_state_keep_io(void) {
    uint32_t i;
    for (i = 0u; i < HOLDRPC_MAX_NODES; ++i) {
        byte_zero((uint8_t *)&g_nodes[i], (uint32_t)sizeof(struct holdrpc_node));
    }
    byte_zero(g_log_buf, HOLDRPC_LOG_BUF_SIZE);
    g_num_nodes = 0u;
    g_sleep_seconds = 0u;
    g_sleep_ms = 0u;
    g_elapsed_ms = 0u;
    g_phase = HOLDRPC_PHASE_INIT;
    g_last_status = RPC_S_OK;
    g_next_handle = 0x1001u;
    g_log_len = 0u;
}

WASM_EXPORT void holdrpc_reset(void) {
    reset_state_keep_io();
    byte_zero(g_io_buf, HOLDRPC_IO_BUF_SIZE);
}

WASM_EXPORT uint32_t holdrpc_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t holdrpc_get_io_buf_size(void) {
    return HOLDRPC_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t holdrpc_get_log_ptr(void) {
    return (uint32_t)(uintptr_t)g_log_buf;
}

WASM_EXPORT uint32_t holdrpc_get_log_len(void) {
    return g_log_len;
}

WASM_EXPORT uint32_t holdrpc_get_max_nodes(void) {
    return HOLDRPC_MAX_NODES;
}

WASM_EXPORT uint32_t holdrpc_parse_sleep_seconds(uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t secs;
    if (ptr == 0u || len == 0u) {
        g_sleep_seconds = 0u;
        g_sleep_ms = 0u;
        return 0u;
    }
    secs = parse_u32_ascii(p, len);
    g_sleep_seconds = secs;
    if (secs > HOLDRPC_MAX_SLEEP_SECONDS) {
        g_sleep_ms = 0xFFFFFFFFu;
    } else {
        g_sleep_ms = secs * 1000u;
    }
    return secs;
}

/*
 * Mirrors the per-node binding loop in holdrpc.c:69-136:
 *   - NULL or empty node name: ncalrpc + endpoint "clusapi"
 *   - non-empty node name: ncadg_ip_udp + RpcEpResolveBinding(clusapi_v2_0_c_ifspec)
 *   - RpcBindingSetAuthInfoW(CONNECT, WINNT, AUTHZ_NAME)
 */
WASM_EXPORT uint32_t holdrpc_compose_binding(uint32_t node_idx, uint32_t node_name_ptr, uint32_t node_name_len) {
    struct holdrpc_node *node;
    const uint8_t *name_ptr = (const uint8_t *)(uintptr_t)node_name_ptr;
    uint32_t pos = 0u;
    uint32_t is_local = 0u;
    uint32_t i;

    if (node_idx >= HOLDRPC_MAX_NODES) {
        log_error_exit(RPC_S_OUT_OF_RESOURCES);
        return RPC_S_OUT_OF_RESOURCES;
    }

    if (node_name_ptr == 0u || node_name_len == 0u || name_ptr[0] == 0u) {
        is_local = 1u;
    }

    node = &g_nodes[node_idx];
    byte_zero((uint8_t *)node, (uint32_t)sizeof(struct holdrpc_node));

    log_cstr("Contacting node ");
    if (is_local == 0u) {
        if (node_name_len > HOLDRPC_MAX_NODE_NAME_LEN) {
            log_error_exit(RPC_S_INVALID_STRING_BINDING);
            return RPC_S_INVALID_STRING_BINDING;
        }
        /* Reject embedded whitespace or '@' which break RPC string bindings */
        for (i = 0u; i < node_name_len; ++i) {
            uint8_t ch = name_ptr[i];
            if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' || ch == '@') {
                log_error_exit(RPC_S_INVALID_STRING_BINDING);
                return RPC_S_INVALID_STRING_BINDING;
            }
            node->name[i] = ch;
        }
        node->name[node_name_len] = 0u;
        node->name_len = node_name_len;
        log_bytes(node->name, node->name_len);
    }
    log_char((uint8_t)'\n');

    /* RpcStringBindingComposeW */
    append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, HOLDRPC_CLUSAPI_UUID);
    append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, "@");
    if (is_local != 0u) {
        node->protseq_type = HOLDRPC_PROTSEQ_LRPC;
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, HOLDRPC_PROTSEQ_STR_LRPC);
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, ":[");
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, HOLDRPC_ENDPOINT_LRPC);
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, "]");
        node->ep_resolved = 1u;
    } else {
        node->protseq_type = HOLDRPC_PROTSEQ_UDP;
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, HOLDRPC_PROTSEQ_STR_UDP);
        append_cstr_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, ":");
        append_bytes_to(node->binding, HOLDRPC_MAX_BINDING_LEN, &pos, node->name, node->name_len);
        /* RpcEpResolveBinding(rpcHandle[numNodes], clusapi_v2_0_c_ifspec) */
        node->ep_resolved = 1u;
    }
    node->binding_len = pos;

    /* RpcBindingFromStringBindingW */
    if (g_next_handle == 0u) {
        g_next_handle = 0x1001u;
    }
    node->handle = g_next_handle;
    ++g_next_handle;

    /* RpcBindingSetAuthInfoW(handle, NULL, CONNECT, WINNT, NULL, AUTHZ_NAME) */
    node->authn_level = RPC_C_AUTHN_LEVEL_CONNECT;
    node->authn_svc = RPC_C_AUTHN_WINNT;
    node->authz_svc = RPC_C_AUTHZ_NAME;

    node->valid = 1u;
    node->state = HOLDRPC_NODE_BOUND;
    node->hold_status = RPC_S_OK;
    node->release_status = RPC_S_OK;
    if (node_idx + 1u > g_num_nodes) {
        g_num_nodes = node_idx + 1u;
    }
    g_phase = HOLDRPC_PHASE_BOUND;
    g_last_status = RPC_S_OK;
    return RPC_S_OK;
}

WASM_EXPORT uint32_t holdrpc_inject_node_fault(uint32_t node_idx, uint32_t hold_status, uint32_t release_status) {
    if (node_idx >= HOLDRPC_MAX_NODES || g_nodes[node_idx].valid == 0u) {
        return RPC_S_INVALID_BINDING;
    }
    g_nodes[node_idx].injected_hold_status = hold_status;
    g_nodes[node_idx].injected_release_status = release_status;
    return RPC_S_OK;
}

/*
 * Mirrors holdrpc.c:142-145:
 *   for (i = 0; i < numNodes; ++i) {
 *       status = ApiHoldRpcCalls(rpcHandle[i]);
 *       printf("Hold status for node %u = %u\n", i, status);
 *   }
 */
WASM_EXPORT uint32_t holdrpc_hold_all(void) {
    uint32_t i;
    uint32_t first_err = RPC_S_OK;
    for (i = 0u; i < g_num_nodes; ++i) {
        struct holdrpc_node *node = &g_nodes[i];
        uint32_t status = RPC_S_INVALID_BINDING;
        if (node->valid != 0u && node->handle != 0u && node->ep_resolved != 0u) {
            status = node->injected_hold_status;
            if (status == RPC_S_OK) {
                node->state = HOLDRPC_NODE_HELD;
            }
        }
        node->hold_status = status;
        if (first_err == RPC_S_OK && status != RPC_S_OK) {
            first_err = status;
        }
        log_cstr("Hold status for node ");
        log_u32(i);
        log_cstr(" = ");
        log_u32(status);
        log_char((uint8_t)'\n');
    }
    g_phase = HOLDRPC_PHASE_HELD;
    g_last_status = first_err;
    return first_err;
}

/*
 * Deterministic model of Sleep(sleepTime * 1000) in holdrpc.c:147.
 * Returns 1 when elapsed_ms >= sleep_ms, 0 if still holding.
 */
WASM_EXPORT uint32_t holdrpc_advance_sleep_ms(uint32_t delta_ms) {
    if (g_phase == HOLDRPC_PHASE_HELD || g_phase == HOLDRPC_PHASE_SLEEPING) {
        g_phase = HOLDRPC_PHASE_SLEEPING;
        if (g_elapsed_ms > 0xFFFFFFFFu - delta_ms) {
            g_elapsed_ms = 0xFFFFFFFFu;
        } else {
            g_elapsed_ms += delta_ms;
        }
        if (g_elapsed_ms >= g_sleep_ms) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Mirrors holdrpc.c:152-155:
 *   for (i = 0; i < numNodes; ++i) {
 *       status = ApiReleaseRpcCalls(rpcHandle[i]);
 *       printf("Release status for node %u = %u\n", i, status);
 *   }
 */
WASM_EXPORT uint32_t holdrpc_release_all(void) {
    uint32_t i;
    uint32_t first_err = RPC_S_OK;
    for (i = 0u; i < g_num_nodes; ++i) {
        struct holdrpc_node *node = &g_nodes[i];
        uint32_t status = RPC_S_INVALID_BINDING;
        if (node->valid != 0u && node->handle != 0u) {
            status = node->injected_release_status;
            if (status == RPC_S_OK) {
                node->state = HOLDRPC_NODE_RELEASED;
            }
        }
        node->release_status = status;
        if (first_err == RPC_S_OK && status != RPC_S_OK) {
            first_err = status;
        }
        log_cstr("Release status for node ");
        log_u32(i);
        log_cstr(" = ");
        log_u32(status);
        log_char((uint8_t)'\n');
    }
    g_phase = HOLDRPC_PHASE_RELEASED;
    g_last_status = first_err;
    return first_err;
}

/* Mirrors RpcBindingFree loop in holdrpc.c:157-159 */
WASM_EXPORT uint32_t holdrpc_free_all(void) {
    uint32_t i;
    for (i = 0u; i < g_num_nodes; ++i) {
        struct holdrpc_node *node = &g_nodes[i];
        if (node->valid != 0u) {
            node->handle = 0u;
            node->state = HOLDRPC_NODE_FREED;
            node->valid = 0u;
        }
    }
    g_phase = HOLDRPC_PHASE_DONE;
    return RPC_S_OK;
}

/*
 * Full wmain-equivalent run using a NUL-separated argument buffer:
 *   token 0: sleepTime in seconds (argv[1])
 *   token 1..K: cluster node names (argv[2..N]); an empty token selects ncalrpc.
 */
WASM_EXPORT uint32_t holdrpc_run_session_argbuf(uint32_t argv_buf_ptr, uint32_t argv_buf_len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)argv_buf_ptr;
    uint32_t pos = 0u;
    uint32_t start;
    uint32_t tok_len;
    uint32_t node_idx = 0u;
    uint32_t status;

    /* Keep g_io_buf intact because callers commonly stage argv in g_io_buf. */
    reset_state_keep_io();
    if (argv_buf_ptr == 0u || argv_buf_len == 0u) {
        log_error_exit(ERROR_INVALID_PARAMETER);
        return ERROR_INVALID_PARAMETER;
    }

    /* Token 0: sleepTime (argv[1]) */
    start = pos;
    while (pos < argv_buf_len && buf[pos] != 0u) {
        ++pos;
    }
    tok_len = pos - start;
    holdrpc_parse_sleep_seconds((uint32_t)(uintptr_t)(buf + start), tok_len);
    if (pos < argv_buf_len && buf[pos] == 0u) {
        ++pos;
    }

    /* Tokens 1..N: node names (argv[2..N]) */
    while (pos < argv_buf_len) {
        start = pos;
        while (pos < argv_buf_len && buf[pos] != 0u) {
            ++pos;
        }
        tok_len = pos - start;
        status = holdrpc_compose_binding(node_idx, (uint32_t)(uintptr_t)(buf + start), tok_len);
        if (status != RPC_S_OK) {
            return status;
        }
        ++node_idx;
        if (pos < argv_buf_len && buf[pos] == 0u) {
            ++pos;
        }
    }

    (void)holdrpc_hold_all();
    (void)holdrpc_advance_sleep_ms(g_sleep_ms);
    (void)holdrpc_release_all();
    (void)holdrpc_free_all();
    return 0u;
}

WASM_EXPORT uint32_t holdrpc_get_num_nodes(void) {
    return g_num_nodes;
}

WASM_EXPORT uint32_t holdrpc_get_sleep_seconds(void) {
    return g_sleep_seconds;
}

WASM_EXPORT uint32_t holdrpc_get_sleep_ms(void) {
    return g_sleep_ms;
}

WASM_EXPORT uint32_t holdrpc_get_elapsed_ms(void) {
    return g_elapsed_ms;
}

WASM_EXPORT uint32_t holdrpc_get_phase(void) {
    return g_phase;
}

WASM_EXPORT uint32_t holdrpc_get_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t holdrpc_get_node_binding_ptr(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)g_nodes[node_idx].binding;
}

WASM_EXPORT uint32_t holdrpc_get_node_binding_len(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return g_nodes[node_idx].binding_len;
}

WASM_EXPORT uint32_t holdrpc_get_node_protseq(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return HOLDRPC_PROTSEQ_NONE;
    }
    return (uint32_t)g_nodes[node_idx].protseq_type;
}

WASM_EXPORT uint32_t holdrpc_get_node_handle(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return g_nodes[node_idx].handle;
}

WASM_EXPORT uint32_t holdrpc_get_node_ep_resolved(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return (uint32_t)g_nodes[node_idx].ep_resolved;
}

WASM_EXPORT uint32_t holdrpc_get_node_authn_level(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return g_nodes[node_idx].authn_level;
}

WASM_EXPORT uint32_t holdrpc_get_node_authn_svc(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return g_nodes[node_idx].authn_svc;
}

WASM_EXPORT uint32_t holdrpc_get_node_authz_svc(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return g_nodes[node_idx].authz_svc;
}

WASM_EXPORT uint32_t holdrpc_get_node_state(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return 0u;
    }
    return (uint32_t)g_nodes[node_idx].state;
}

WASM_EXPORT uint32_t holdrpc_get_node_hold_status(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return RPC_S_INVALID_BINDING;
    }
    return g_nodes[node_idx].hold_status;
}

WASM_EXPORT uint32_t holdrpc_get_node_release_status(uint32_t node_idx) {
    if (node_idx >= HOLDRPC_MAX_NODES) {
        return RPC_S_INVALID_BINDING;
    }
    return g_nodes[node_idx].release_status;
}

WASM_EXPORT uint32_t holdrpc_get_clusapi_uuid_ptr(void) {
    return (uint32_t)(uintptr_t)HOLDRPC_CLUSAPI_UUID;
}

WASM_EXPORT uint32_t holdrpc_get_clusapi_uuid_len(void) {
    return cstr_len(HOLDRPC_CLUSAPI_UUID);
}
