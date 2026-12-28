/*
 * Windows XP SP1 Redirected Drive Buffering SubSystem (rdbss.sys)
 * core state, prefix/name cache, UNC parser, byte-range lock manager,
 * and buffering flags decoder ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/rdr2/inc/nodetype.h:  RDBSS_NTC_* node type codes, NodeTypeIsFcb
 *   - base/fs/rdr2/inc/mrx.h:       RX_BLOCK_CONDITION (Condition_*), StableCondition
 *   - base/fs/rdr2/inc/fcb.h:       FCB_STATE_* buffering flags & mask
 *   - base/fs/rdr2/inc/namcache.h:  RX_NC_CHECK_STATUS, NAME_CACHE concepts
 *   - base/fs/rdr2/rxce/fcbstruc.c: SRV_CALL/NET_ROOT/V_NET_ROOT/FCB/SRV_OPEN/FOBX
 *                                   lifecycle and condition transitions
 *   - base/fs/rdr2/rxce/prefix.c:   RxTableComputeHashValue case-insensitive hash
 *   - base/fs/rdr2/rxce/namcache.c: name cache activate/check/expire flow
 *   - base/fs/rdr2/rdbss/create.c:  RxCanonicalizeNameAndObtainNetRoot UNC split
 *   - base/fs/rdr2/rdbss/lockctrl.c: byte-range lock overlap/conflict semantics
 *   - public/sdk/inc/ntstatus.h:    NTSTATUS codes
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use uint8_t (unsigned).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_BUFFER_TOO_SMALL       0xC0000023U
#define STATUS_OBJECT_NAME_NOT_FOUND  0xC0000034U
#define STATUS_OBJECT_PATH_INVALID    0xC0000039U
#define STATUS_LOCK_NOT_GRANTED       0xC0000055U
#define STATUS_RANGE_NOT_LOCKED       0xC000007EU
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU

/* ---- RDBSS Node Type Codes (base/fs/rdr2/inc/nodetype.h) ---- */

#define RDBSS_STORAGE_NTC_BASE             0xEC00U
#define RDBSS_NTC_STORAGE_TYPE_UNKNOWN     0xEC00U
#define RDBSS_NTC_STORAGE_TYPE_DIRECTORY   0xEC02U
#define RDBSS_NTC_STORAGE_TYPE_FILE        0xEC03U
#define RDBSS_NTC_FCB                      RDBSS_NTC_STORAGE_TYPE_FILE

#define RDBSS_NTC_VCB                      0xEB01U
#define RDBSS_NTC_FOBX                     0xEB07U
#define RDBSS_NTC_SRVCALL                  0xEB10U
#define RDBSS_NTC_NETROOT                  0xEB11U
#define RDBSS_NTC_V_NETROOT                0xEB12U
#define RDBSS_NTC_SRVOPEN                  0xEB1CU
#define RDBSS_NTC_INTERNAL_SRVOPEN         0xEB1DU
#define RDBSS_NTC_VOLUME_FCB               0xEB1FU
#define RDBSS_NTC_DEVICE_FCB               0xEB9AU

/* ---- RX_BLOCK_CONDITION (base/fs/rdr2/inc/mrx.h) ---- */

#define Condition_Uninitialized  0U
#define Condition_InTransition   1U
#define Condition_Closing        2U
#define Condition_Good           3U
#define Condition_Bad            4U
#define Condition_Closed         5U

/* ---- Buffering state flags (base/fs/rdr2/inc/fcb.h:812-848) ---- */
/* Note: NT5.1 spells these CACHEING in fcb.h. */

#define FCB_STATE_WRITECACHEING_ENABLED    0x08000000U
#define FCB_STATE_WRITEBUFFERING_ENABLED   0x04000000U
#define FCB_STATE_READCACHEING_ENABLED     0x02000000U
#define FCB_STATE_READBUFFERING_ENABLED    0x01000000U
#define FCB_STATE_OPENSHARING_ENABLED      0x00800000U
#define FCB_STATE_COLLAPSING_ENABLED       0x00400000U
#define FCB_STATE_LOCK_BUFFERING_ENABLED   0x00200000U
#define FCB_STATE_FILESIZECACHEING_ENABLED 0x00100000U
#define FCB_STATE_FILETIMECACHEING_ENABLED 0x00080000U

#define FCB_STATE_BUFFERING_STATE_MASK ( \
    FCB_STATE_WRITECACHEING_ENABLED    | \
    FCB_STATE_WRITEBUFFERING_ENABLED   | \
    FCB_STATE_READCACHEING_ENABLED     | \
    FCB_STATE_READBUFFERING_ENABLED    | \
    FCB_STATE_OPENSHARING_ENABLED      | \
    FCB_STATE_COLLAPSING_ENABLED       | \
    FCB_STATE_LOCK_BUFFERING_ENABLED   | \
    FCB_STATE_FILESIZECACHEING_ENABLED | \
    FCB_STATE_FILETIMECACHEING_ENABLED )

/* Compact bit positions returned by rdbss_buf_decode() */
#define BUF_BIT_READBUFFERING    (1U << 0)
#define BUF_BIT_WRITEBUFFERING   (1U << 1)
#define BUF_BIT_READCACHING      (1U << 2)
#define BUF_BIT_WRITECACHING     (1U << 3)
#define BUF_BIT_LOCK_BUFFERING   (1U << 4)
#define BUF_BIT_OPENSHARING      (1U << 5)
#define BUF_BIT_COLLAPSING       (1U << 6)
#define BUF_BIT_FILESIZECACHING  (1U << 7)
#define BUF_BIT_FILETIMECACHING  (1U << 8)

/* ---- Name Cache constants (base/fs/rdr2/inc/namcache.h) ---- */

#define RX_NC_SUCCESS      0U
#define RX_NC_TIME_EXPIRED 1U
#define RX_NC_MRXCTX_FAIL  2U
#define RX_NC_NOT_FOUND    3U

#define NC_MAX_ENTRIES     64U
#define NC_MAX_NAME_LEN    256U

/* ---- Static buffer limits (keep all large data off wasm32 stack) ---- */

#define INPUT_BUF_SIZE     1024U
#define REDIR_BUF_SIZE     128U
#define SERVER_BUF_SIZE    256U
#define SHARE_BUF_SIZE     256U
#define PATH_BUF_SIZE      512U

#define NODE_POOL_SIZE     64U
#define LOCK_POOL_SIZE     64U

#define INVALID_HANDLE     0xFFFFFFFFU

/* ---- Static byte helpers (avoid memcpy/memset compiler intrinsics) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_upcase(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint8_t ci_equal_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (ascii_upcase(a[i]) != ascii_upcase(b[i])) {
            return 0U;
        }
    }
    return 1U;
}

static uint8_t ci_has_prefix(const uint8_t *name, uint32_t name_len,
                             const uint8_t *prefix, uint32_t prefix_len) {
    if (prefix_len > name_len) {
        return 0U;
    }
    return ci_equal_bytes(name, prefix, prefix_len);
}

/* ---- Shared static I/O buffers ---- */

static uint8_t g_input_buf[INPUT_BUF_SIZE];
static uint8_t g_redir_buf[REDIR_BUF_SIZE];
static uint8_t g_server_buf[SERVER_BUF_SIZE];
static uint8_t g_share_buf[SHARE_BUF_SIZE];
static uint8_t g_path_buf[PATH_BUF_SIZE];

static uint32_t g_redir_len  = 0U;
static uint32_t g_server_len = 0U;
static uint32_t g_share_len  = 0U;
static uint32_t g_path_len   = 0U;
static uint32_t g_has_redir  = 0U;

WASM_EXPORT uint8_t *rdbss_get_input_buf(void)  { return g_input_buf; }
WASM_EXPORT uint8_t *rdbss_get_redir_buf(void)  { return g_redir_buf; }
WASM_EXPORT uint8_t *rdbss_get_server_buf(void) { return g_server_buf; }
WASM_EXPORT uint8_t *rdbss_get_share_buf(void)  { return g_share_buf; }
WASM_EXPORT uint8_t *rdbss_get_path_buf(void)   { return g_path_buf; }

/* ---- 1. Node Type Codes & Condition State Machine ---- */

typedef struct {
    uint32_t ntc;
    uint32_t condition;
    uint32_t ref_count;
    uint32_t fcb_state;
    uint8_t  in_use;
} RDBSS_NODE;

static RDBSS_NODE g_nodes[NODE_POOL_SIZE];

WASM_EXPORT uint32_t rdbss_ntc_code(uint32_t id) {
    switch (id) {
    case 0U: return RDBSS_NTC_STORAGE_TYPE_UNKNOWN;
    case 1U: return RDBSS_NTC_STORAGE_TYPE_DIRECTORY;
    case 2U: return RDBSS_NTC_STORAGE_TYPE_FILE;
    case 3U: return RDBSS_NTC_VCB;
    case 4U: return RDBSS_NTC_SRVCALL;
    case 5U: return RDBSS_NTC_NETROOT;
    case 6U: return RDBSS_NTC_V_NETROOT;
    case 7U: return RDBSS_NTC_FCB;
    case 8U: return RDBSS_NTC_SRVOPEN;
    case 9U: return RDBSS_NTC_FOBX;
    default: return 0U;
    }
}

/* Matches NodeTypeIsFcb macro in base/fs/rdr2/inc/nodetype.h:145 */
WASM_EXPORT uint32_t rdbss_ntc_is_fcb(uint32_t ntc) {
    if (((ntc & 0xFF00U) == RDBSS_STORAGE_NTC_BASE) ||
        ((ntc & 0xFFF0U) == 0xEB90U)) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t rdbss_ntc_is_valid(uint32_t ntc) {
    switch (ntc) {
    case RDBSS_NTC_STORAGE_TYPE_UNKNOWN:
    case RDBSS_NTC_STORAGE_TYPE_DIRECTORY:
    case RDBSS_NTC_STORAGE_TYPE_FILE:
    case RDBSS_NTC_VCB:
    case RDBSS_NTC_FOBX:
    case RDBSS_NTC_SRVCALL:
    case RDBSS_NTC_NETROOT:
    case RDBSS_NTC_V_NETROOT:
    case RDBSS_NTC_SRVOPEN:
    case RDBSS_NTC_INTERNAL_SRVOPEN:
    case RDBSS_NTC_VOLUME_FCB:
    case RDBSS_NTC_DEVICE_FCB:
        return 1U;
    default:
        return 0U;
    }
}

/* Matches StableCondition(X) in base/fs/rdr2/inc/mrx.h:186 */
WASM_EXPORT uint32_t rdbss_condition_is_stable(uint32_t cond) {
    return (cond >= Condition_Good && cond <= Condition_Closed) ? 1U : 0U;
}

WASM_EXPORT uint32_t rdbss_condition_can_transition(uint32_t from, uint32_t to) {
    if (from > Condition_Closed || to > Condition_Closed) {
        return 0U;
    }
    if (from == to) {
        return 1U;
    }
    switch (from) {
    case Condition_Uninitialized:
        return (to == Condition_InTransition || to == Condition_Bad || to == Condition_Closed) ? 1U : 0U;
    case Condition_InTransition:
        return (to == Condition_Good || to == Condition_Bad || to == Condition_Closing || to == Condition_Closed) ? 1U : 0U;
    case Condition_Closing:
        return (to == Condition_Closed || to == Condition_Bad) ? 1U : 0U;
    case Condition_Good:
        return (to == Condition_InTransition || to == Condition_Closing || to == Condition_Bad || to == Condition_Closed) ? 1U : 0U;
    case Condition_Bad:
        return (to == Condition_Closed || to == Condition_InTransition) ? 1U : 0U;
    case Condition_Closed:
        return 0U;
    default:
        return 0U;
    }
}

WASM_EXPORT void rdbss_node_reset_all(void) {
    uint32_t i;
    for (i = 0; i < NODE_POOL_SIZE; i++) {
        g_nodes[i].ntc = 0U;
        g_nodes[i].condition = Condition_Uninitialized;
        g_nodes[i].ref_count = 0U;
        g_nodes[i].fcb_state = 0U;
        g_nodes[i].in_use = 0U;
    }
}

WASM_EXPORT uint32_t rdbss_node_init(uint32_t ntc) {
    uint32_t i;
    if (!rdbss_ntc_is_valid(ntc)) {
        return INVALID_HANDLE;
    }
    for (i = 0; i < NODE_POOL_SIZE; i++) {
        if (!g_nodes[i].in_use) {
            g_nodes[i].ntc = ntc;
            g_nodes[i].condition = Condition_Uninitialized;
            g_nodes[i].ref_count = 1U;
            g_nodes[i].fcb_state = 0U;
            g_nodes[i].in_use = 1U;
            return i;
        }
    }
    return INVALID_HANDLE;
}

WASM_EXPORT uint32_t rdbss_node_transition(uint32_t handle, uint32_t new_cond) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    if (!rdbss_condition_can_transition(g_nodes[handle].condition, new_cond)) {
        return 0U;
    }
    g_nodes[handle].condition = new_cond;
    return 1U;
}

WASM_EXPORT uint32_t rdbss_node_get_state(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return INVALID_HANDLE;
    }
    return g_nodes[handle].condition;
}

WASM_EXPORT uint32_t rdbss_node_get_ntc(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    return g_nodes[handle].ntc;
}

WASM_EXPORT uint32_t rdbss_node_ref(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    if (g_nodes[handle].ref_count < 0xFFFFFFFFU) {
        g_nodes[handle].ref_count++;
    }
    return g_nodes[handle].ref_count;
}

WASM_EXPORT uint32_t rdbss_node_deref(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    if (g_nodes[handle].ref_count > 0U) {
        g_nodes[handle].ref_count--;
    }
    if (g_nodes[handle].ref_count == 0U) {
        g_nodes[handle].condition = Condition_Closed;
        g_nodes[handle].in_use = 0U;
        return 0U;
    }
    return g_nodes[handle].ref_count;
}

WASM_EXPORT uint32_t rdbss_node_get_refcount(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    return g_nodes[handle].ref_count;
}

WASM_EXPORT uint32_t rdbss_node_set_buffering(uint32_t handle, uint32_t flags) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    g_nodes[handle].fcb_state =
        (g_nodes[handle].fcb_state & ~FCB_STATE_BUFFERING_STATE_MASK) |
        (flags & FCB_STATE_BUFFERING_STATE_MASK);
    return 1U;
}

WASM_EXPORT uint32_t rdbss_node_get_buffering(uint32_t handle) {
    if (handle >= NODE_POOL_SIZE || !g_nodes[handle].in_use) {
        return 0U;
    }
    return g_nodes[handle].fcb_state & FCB_STATE_BUFFERING_STATE_MASK;
}

/* ---- 2. SRV_CALL / NET_ROOT / V_NET_ROOT UNC Path Parser ---- */
/*
 * Supports:
 *   \\server\share
 *   \\server\share\remaining\path
 *   \;Redirector\server\share
 *   \;Redirector\server\share\remaining\path
 *   \;Redirector:session\server\share\remaining\path
 *
 * Splits components into g_redir_buf, g_server_buf, g_share_buf, g_path_buf.
 * Reference: base/fs/rdr2/rdbss/create.c (RxCanonicalizeNameAndObtainNetRoot).
 */

static uint32_t find_sep(const uint8_t *buf, uint32_t start, uint32_t len) {
    uint32_t i;
    for (i = start; i < len; i++) {
        if (buf[i] == (uint8_t)'\\') {
            return i;
        }
    }
    return len;
}

WASM_EXPORT uint32_t rdbss_parse_unc(uint32_t len) {
    uint32_t pos = 0U;
    uint32_t end;
    uint32_t comp_len;

    g_redir_len  = 0U;
    g_server_len = 0U;
    g_share_len  = 0U;
    g_path_len   = 0U;
    g_has_redir  = 0U;
    zero_bytes(g_redir_buf, REDIR_BUF_SIZE);
    zero_bytes(g_server_buf, SERVER_BUF_SIZE);
    zero_bytes(g_share_buf, SHARE_BUF_SIZE);
    zero_bytes(g_path_buf, PATH_BUF_SIZE);

    if (len > INPUT_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (len < 4U) {
        return STATUS_OBJECT_PATH_INVALID;
    }

    if (g_input_buf[0] == (uint8_t)'\\' && g_input_buf[1] == (uint8_t)';') {
        /* \;Redirector\server\share[\path] */
        pos = 2U;
        end = find_sep(g_input_buf, pos, len);
        comp_len = end - pos;
        if (comp_len == 0U || end >= len) {
            return STATUS_OBJECT_PATH_INVALID;
        }
        if (comp_len >= REDIR_BUF_SIZE) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        copy_bytes(g_redir_buf, g_input_buf + pos, comp_len);
        g_redir_len = comp_len;
        g_has_redir = 1U;
        pos = end + 1U;
    } else if (g_input_buf[0] == (uint8_t)'\\' && g_input_buf[1] == (uint8_t)'\\') {
        /* \\server\share[\path] */
        pos = 2U;
    } else {
        return STATUS_OBJECT_PATH_INVALID;
    }

    /* Parse server (SRV_CALL) */
    if (pos >= len) {
        return STATUS_OBJECT_PATH_INVALID;
    }
    end = find_sep(g_input_buf, pos, len);
    comp_len = end - pos;
    if (comp_len == 0U || end >= len) {
        return STATUS_OBJECT_PATH_INVALID;
    }
    if (comp_len >= SERVER_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    copy_bytes(g_server_buf, g_input_buf + pos, comp_len);
    g_server_len = comp_len;
    pos = end + 1U;

    /* Parse share (NET_ROOT) */
    if (pos >= len) {
        return STATUS_OBJECT_PATH_INVALID;
    }
    end = find_sep(g_input_buf, pos, len);
    comp_len = end - pos;
    if (comp_len == 0U) {
        return STATUS_OBJECT_PATH_INVALID;
    }
    if (comp_len >= SHARE_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    copy_bytes(g_share_buf, g_input_buf + pos, comp_len);
    g_share_len = comp_len;
    pos = end;

    /* Optional remaining path (includes leading '\') */
    if (pos < len) {
        comp_len = len - pos;
        if (comp_len >= PATH_BUF_SIZE) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        copy_bytes(g_path_buf, g_input_buf + pos, comp_len);
        g_path_len = comp_len;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rdbss_unc_has_redir(void)  { return g_has_redir; }
WASM_EXPORT uint32_t rdbss_unc_redir_len(void)  { return g_redir_len; }
WASM_EXPORT uint32_t rdbss_unc_server_len(void) { return g_server_len; }
WASM_EXPORT uint32_t rdbss_unc_share_len(void)  { return g_share_len; }
WASM_EXPORT uint32_t rdbss_unc_path_len(void)   { return g_path_len; }

/* ---- 3. FCB Name Cache (case-insensitive ASCII hash + TTL) ---- */
/*
 * Hash algorithm matches RxTableComputeHashValue in
 * base/fs/rdr2/rxce/prefix.c:89-143:
 * probes indices {1, len-1, len-2, len-3, len-4, len>>2, (2*len)>>2, (3*len)>>2}
 * and accumulates HashValue = (HashValue << 3) + Upcase(Buffer[j]).
 */

typedef struct {
    uint32_t hash;
    uint32_t expire_tick;
    uint32_t mrx_context;
    uint32_t prior_status;
    uint32_t name_len;
    uint8_t  is_positive;
    uint8_t  active;
    uint8_t  name[NC_MAX_NAME_LEN];
} NC_ENTRY;

static NC_ENTRY g_nc[NC_MAX_ENTRIES];
static uint32_t g_nc_last_positive = 0U;
static uint32_t g_nc_last_status   = 0U;

static uint32_t compute_rx_hash(const uint8_t *buf, uint32_t len) {
    uint32_t hash = 0U;
    int32_t slen = (int32_t)len;
    int32_t probe[8];
    uint32_t i;

    probe[0] = 1;
    probe[1] = slen - 1;
    probe[2] = slen - 2;
    probe[3] = slen - 3;
    probe[4] = slen - 4;
    probe[5] = slen >> 2;
    probe[6] = (slen * 2) >> 2;
    probe[7] = (slen * 3) >> 2;

    for (i = 0; i < 8U; i++) {
        int32_t j = probe[i];
        if (j < 0 || j >= slen) {
            continue;
        }
        hash = (hash << 3) + (uint32_t)ascii_upcase(buf[j]);
    }
    return hash;
}

WASM_EXPORT uint32_t rdbss_name_hash(uint32_t len) {
    if (len > INPUT_BUF_SIZE) {
        return 0U;
    }
    return compute_rx_hash(g_input_buf, len);
}

WASM_EXPORT void rdbss_nc_clear(void) {
    uint32_t i;
    for (i = 0; i < NC_MAX_ENTRIES; i++) {
        g_nc[i].active = 0U;
        g_nc[i].name_len = 0U;
    }
    g_nc_last_positive = 0U;
    g_nc_last_status = 0U;
}

WASM_EXPORT uint32_t rdbss_nc_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0; i < NC_MAX_ENTRIES; i++) {
        if (g_nc[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t rdbss_nc_add(uint32_t name_len, uint8_t is_positive,
                                  uint32_t prior_status, uint32_t now_tick,
                                  uint32_t ttl_ticks, uint32_t mrx_context) {
    uint32_t i;
    uint32_t hash;
    uint32_t target = INVALID_HANDLE;

    if (name_len == 0U || name_len >= NC_MAX_NAME_LEN || name_len > INPUT_BUF_SIZE) {
        return 0U;
    }

    hash = compute_rx_hash(g_input_buf, name_len);

    /* Update existing entry if present (case-insensitive). */
    for (i = 0; i < NC_MAX_ENTRIES; i++) {
        if (g_nc[i].active &&
            g_nc[i].hash == hash &&
            g_nc[i].name_len == name_len &&
            ci_equal_bytes(g_nc[i].name, g_input_buf, name_len)) {
            target = i;
            break;
        }
    }

    /* Otherwise take first free slot, or evict slot 0 if full. */
    if (target == INVALID_HANDLE) {
        for (i = 0; i < NC_MAX_ENTRIES; i++) {
            if (!g_nc[i].active) {
                target = i;
                break;
            }
        }
    }
    if (target == INVALID_HANDLE) {
        target = hash % NC_MAX_ENTRIES;
    }

    g_nc[target].hash = hash;
    g_nc[target].expire_tick = now_tick + ttl_ticks;
    g_nc[target].mrx_context = mrx_context;
    g_nc[target].prior_status = is_positive ? STATUS_SUCCESS :
                                (prior_status ? prior_status : STATUS_OBJECT_NAME_NOT_FOUND);
    g_nc[target].name_len = name_len;
    g_nc[target].is_positive = is_positive ? 1U : 0U;
    g_nc[target].active = 1U;
    copy_bytes(g_nc[target].name, g_input_buf, name_len);
    return 1U;
}

WASM_EXPORT uint32_t rdbss_nc_lookup(uint32_t name_len, uint32_t now_tick,
                                     uint32_t mrx_context) {
    uint32_t i;
    uint32_t hash;

    g_nc_last_positive = 0U;
    g_nc_last_status = 0U;

    if (name_len == 0U || name_len >= NC_MAX_NAME_LEN || name_len > INPUT_BUF_SIZE) {
        return RX_NC_NOT_FOUND;
    }

    hash = compute_rx_hash(g_input_buf, name_len);

    for (i = 0; i < NC_MAX_ENTRIES; i++) {
        if (g_nc[i].active &&
            g_nc[i].hash == hash &&
            g_nc[i].name_len == name_len &&
            ci_equal_bytes(g_nc[i].name, g_input_buf, name_len)) {
            if ((int32_t)(now_tick - g_nc[i].expire_tick) >= 0) {
                g_nc[i].active = 0U;
                return RX_NC_TIME_EXPIRED;
            }
            if (g_nc[i].mrx_context != mrx_context) {
                return RX_NC_MRXCTX_FAIL;
            }
            g_nc_last_positive = g_nc[i].is_positive;
            g_nc_last_status = g_nc[i].prior_status;
            return RX_NC_SUCCESS;
        }
    }
    return RX_NC_NOT_FOUND;
}

WASM_EXPORT uint32_t rdbss_nc_last_positive(void) { return g_nc_last_positive; }
WASM_EXPORT uint32_t rdbss_nc_last_status(void)   { return g_nc_last_status; }

WASM_EXPORT uint32_t rdbss_nc_invalidate_prefix(uint32_t prefix_len) {
    uint32_t i;
    uint32_t removed = 0U;

    if (prefix_len > INPUT_BUF_SIZE) {
        return 0U;
    }
    for (i = 0; i < NC_MAX_ENTRIES; i++) {
        if (g_nc[i].active &&
            ci_has_prefix(g_nc[i].name, g_nc[i].name_len, g_input_buf, prefix_len)) {
            g_nc[i].active = 0U;
            removed++;
        }
    }
    return removed;
}

/* ---- 4. Byte-Range File Lock Buffer (64-bit lo/hi, no __multi3) ---- */
/*
 * Pure 32-bit carry arithmetic for 64-bit offsets/lengths to avoid
 * soft-64 helper imports in freestanding wasm32.
 * Reference: base/fs/rdr2/rdbss/lockctrl.c.
 */

typedef struct {
    uint32_t start_lo;
    uint32_t start_hi;
    uint32_t len_lo;
    uint32_t len_hi;
    uint32_t owner_key;
    uint8_t  exclusive;
    uint8_t  active;
} RDBSS_LOCK;

static RDBSS_LOCK g_locks[LOCK_POOL_SIZE];

static int32_t u64_cmp(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi < b_hi) return -1;
    if (a_hi > b_hi) return 1;
    if (a_lo < b_lo) return -1;
    if (a_lo > b_lo) return 1;
    return 0;
}

/* Computes end = start + len; returns 1 if overflow past 2^64-1 (clamps to max). */
static uint8_t u64_add_clamped(uint32_t a_lo, uint32_t a_hi,
                               uint32_t b_lo, uint32_t b_hi,
                               uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1U : 0U;
    uint32_t hi = a_hi + b_hi + carry;
    if (hi < a_hi || (carry && hi == a_hi)) {
        *out_lo = 0xFFFFFFFFU;
        *out_hi = 0xFFFFFFFFU;
        return 1U;
    }
    *out_lo = lo;
    *out_hi = hi;
    return 0U;
}

static uint8_t ranges_overlap(uint32_t a_lo, uint32_t a_hi, uint32_t al_lo, uint32_t al_hi,
                              uint32_t b_lo, uint32_t b_hi, uint32_t bl_lo, uint32_t bl_hi) {
    uint32_t ae_lo, ae_hi, be_lo, be_hi;
    uint8_t a_ov, b_ov;

    if ((al_lo == 0U && al_hi == 0U) || (bl_lo == 0U && bl_hi == 0U)) {
        return 0U;
    }

    a_ov = u64_add_clamped(a_lo, a_hi, al_lo, al_hi, &ae_lo, &ae_hi);
    b_ov = u64_add_clamped(b_lo, b_hi, bl_lo, bl_hi, &be_lo, &be_hi);

    /* Non-overlap when a_end <= b_start (only if a didn't wrap past max) */
    if (!a_ov && u64_cmp(ae_lo, ae_hi, b_lo, b_hi) <= 0) {
        return 0U;
    }
    /* Non-overlap when b_end <= a_start (only if b didn't wrap past max) */
    if (!b_ov && u64_cmp(be_lo, be_hi, a_lo, a_hi) <= 0) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT void rdbss_lock_clear(void) {
    uint32_t i;
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        g_locks[i].active = 0U;
    }
}

WASM_EXPORT uint32_t rdbss_lock_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (g_locks[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t rdbss_lock_check_conflict(uint32_t start_lo, uint32_t start_hi,
                                               uint32_t len_lo, uint32_t len_hi,
                                               uint32_t owner_key, uint8_t exclusive) {
    uint32_t i;
    uint8_t is_excl = exclusive ? 1U : 0U;

    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (!g_locks[i].active) {
            continue;
        }
        if (!ranges_overlap(start_lo, start_hi, len_lo, len_hi,
                            g_locks[i].start_lo, g_locks[i].start_hi,
                            g_locks[i].len_lo, g_locks[i].len_hi)) {
            continue;
        }
        /* Two shared locks never conflict. */
        if (!is_excl && !g_locks[i].exclusive) {
            continue;
        }
        /* Any exclusive lock conflicts with another owner; in NT FsRtl,
           two exclusive locks even on the same owner conflict. */
        if (g_locks[i].exclusive && is_excl) {
            return 1U;
        }
        if (g_locks[i].owner_key != owner_key) {
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t rdbss_lock_add(uint32_t start_lo, uint32_t start_hi,
                                    uint32_t len_lo, uint32_t len_hi,
                                    uint32_t owner_key, uint8_t exclusive) {
    uint32_t i;
    if (len_lo == 0U && len_hi == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (rdbss_lock_check_conflict(start_lo, start_hi, len_lo, len_hi, owner_key, exclusive)) {
        return STATUS_LOCK_NOT_GRANTED;
    }
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (!g_locks[i].active) {
            g_locks[i].start_lo = start_lo;
            g_locks[i].start_hi = start_hi;
            g_locks[i].len_lo = len_lo;
            g_locks[i].len_hi = len_hi;
            g_locks[i].owner_key = owner_key;
            g_locks[i].exclusive = exclusive ? 1U : 0U;
            g_locks[i].active = 1U;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT uint32_t rdbss_lock_unlock_single(uint32_t start_lo, uint32_t start_hi,
                                              uint32_t len_lo, uint32_t len_hi,
                                              uint32_t owner_key) {
    uint32_t i;
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (g_locks[i].active &&
            g_locks[i].start_lo == start_lo &&
            g_locks[i].start_hi == start_hi &&
            g_locks[i].len_lo == len_lo &&
            g_locks[i].len_hi == len_hi &&
            g_locks[i].owner_key == owner_key) {
            g_locks[i].active = 0U;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_RANGE_NOT_LOCKED;
}

WASM_EXPORT uint32_t rdbss_lock_unlock_by_key(uint32_t owner_key) {
    uint32_t i;
    uint32_t removed = 0U;
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (g_locks[i].active && g_locks[i].owner_key == owner_key) {
            g_locks[i].active = 0U;
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT uint32_t rdbss_lock_check_access(uint32_t start_lo, uint32_t start_hi,
                                             uint32_t len_lo, uint32_t len_hi,
                                             uint32_t owner_key, uint8_t is_write) {
    uint32_t i;
    if (len_lo == 0U && len_hi == 0U) {
        return 1U;
    }
    for (i = 0; i < LOCK_POOL_SIZE; i++) {
        if (!g_locks[i].active) {
            continue;
        }
        if (g_locks[i].owner_key == owner_key) {
            continue;
        }
        if (!ranges_overlap(start_lo, start_hi, len_lo, len_hi,
                            g_locks[i].start_lo, g_locks[i].start_hi,
                            g_locks[i].len_lo, g_locks[i].len_hi)) {
            continue;
        }
        if (is_write) {
            /* Any other owner's shared or exclusive lock blocks writes. */
            return 0U;
        }
        if (g_locks[i].exclusive) {
            /* Other owner's exclusive lock blocks reads. */
            return 0U;
        }
    }
    return 1U;
}

/* ---- 5. Buffering State Flags Decoder (base/fs/rdr2/inc/fcb.h) ---- */

WASM_EXPORT uint32_t rdbss_buf_mask(void) {
    return FCB_STATE_BUFFERING_STATE_MASK;
}

WASM_EXPORT uint32_t rdbss_buf_flag_value(uint32_t flag_id) {
    switch (flag_id) {
    case 0U: return FCB_STATE_READBUFFERING_ENABLED;
    case 1U: return FCB_STATE_WRITEBUFFERING_ENABLED;
    case 2U: return FCB_STATE_READCACHEING_ENABLED;
    case 3U: return FCB_STATE_WRITECACHEING_ENABLED;
    case 4U: return FCB_STATE_LOCK_BUFFERING_ENABLED;
    case 5U: return FCB_STATE_OPENSHARING_ENABLED;
    case 6U: return FCB_STATE_COLLAPSING_ENABLED;
    case 7U: return FCB_STATE_FILESIZECACHEING_ENABLED;
    case 8U: return FCB_STATE_FILETIMECACHEING_ENABLED;
    default: return 0U;
    }
}

WASM_EXPORT uint32_t rdbss_buf_decode(uint32_t fcb_state) {
    uint32_t out = 0U;
    if (fcb_state & FCB_STATE_READBUFFERING_ENABLED)    out |= BUF_BIT_READBUFFERING;
    if (fcb_state & FCB_STATE_WRITEBUFFERING_ENABLED)   out |= BUF_BIT_WRITEBUFFERING;
    if (fcb_state & FCB_STATE_READCACHEING_ENABLED)     out |= BUF_BIT_READCACHING;
    if (fcb_state & FCB_STATE_WRITECACHEING_ENABLED)    out |= BUF_BIT_WRITECACHING;
    if (fcb_state & FCB_STATE_LOCK_BUFFERING_ENABLED)   out |= BUF_BIT_LOCK_BUFFERING;
    if (fcb_state & FCB_STATE_OPENSHARING_ENABLED)      out |= BUF_BIT_OPENSHARING;
    if (fcb_state & FCB_STATE_COLLAPSING_ENABLED)       out |= BUF_BIT_COLLAPSING;
    if (fcb_state & FCB_STATE_FILESIZECACHEING_ENABLED) out |= BUF_BIT_FILESIZECACHING;
    if (fcb_state & FCB_STATE_FILETIMECACHEING_ENABLED) out |= BUF_BIT_FILETIMECACHING;
    return out;
}

WASM_EXPORT uint32_t rdbss_buf_encode(uint32_t compact_bits) {
    uint32_t out = 0U;
    if (compact_bits & BUF_BIT_READBUFFERING)   out |= FCB_STATE_READBUFFERING_ENABLED;
    if (compact_bits & BUF_BIT_WRITEBUFFERING)  out |= FCB_STATE_WRITEBUFFERING_ENABLED;
    if (compact_bits & BUF_BIT_READCACHING)     out |= FCB_STATE_READCACHEING_ENABLED;
    if (compact_bits & BUF_BIT_WRITECACHING)    out |= FCB_STATE_WRITECACHEING_ENABLED;
    if (compact_bits & BUF_BIT_LOCK_BUFFERING)  out |= FCB_STATE_LOCK_BUFFERING_ENABLED;
    if (compact_bits & BUF_BIT_OPENSHARING)     out |= FCB_STATE_OPENSHARING_ENABLED;
    if (compact_bits & BUF_BIT_COLLAPSING)      out |= FCB_STATE_COLLAPSING_ENABLED;
    if (compact_bits & BUF_BIT_FILESIZECACHING) out |= FCB_STATE_FILESIZECACHEING_ENABLED;
    if (compact_bits & BUF_BIT_FILETIMECACHING) out |= FCB_STATE_FILETIMECACHEING_ENABLED;
    return out;
}

WASM_EXPORT uint32_t rdbss_buf_read_buffering(uint32_t fcb_state) {
    return (fcb_state & FCB_STATE_READBUFFERING_ENABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t rdbss_buf_write_buffering(uint32_t fcb_state) {
    return (fcb_state & FCB_STATE_WRITEBUFFERING_ENABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t rdbss_buf_read_caching(uint32_t fcb_state) {
    return (fcb_state & FCB_STATE_READCACHEING_ENABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t rdbss_buf_write_caching(uint32_t fcb_state) {
    return (fcb_state & FCB_STATE_WRITECACHEING_ENABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t rdbss_buf_lock_buffering(uint32_t fcb_state) {
    return (fcb_state & FCB_STATE_LOCK_BUFFERING_ENABLED) ? 1U : 0U;
}
