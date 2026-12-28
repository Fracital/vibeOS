/*
 * Standalone C->WASM port of NT 5.1 Cluster Service GUM and MM core logic.
 *
 * Sources referenced under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/:
 *   inc/clusdef.h      - ClusterMinNodeId, ClusterDefaultMaxNodes
 *   service/inc/gum.h  - GUM_UPDATE_TYPE, FM_GUM_MESSAGE_TYPES, GUM_VOTE_VALID,
 *                        GUM_MAX_DISPATCH_ARGS, GUM_UPDATE_JOINSEQUENCE
 *   service/gum/gump.h - GUM_INFO, GUM_WAIT_SYNC, GUM_WAIT_ASYNC
 *   service/gum/guminit.c  - GumInitialize initial state
 *   service/gum/locker.c   - GumpDoLockingUpdate, GumpTryLockingUpdate,
 *                            GumpDoUnlockingUpdate
 *   service/gum/gumevent.c - GumpGetNodeGenNum, GumpDispatchStart,
 *                            GumpDispatchEnd, GumpDispatchAbort,
 *                            GumpEventHandler
 *   service/gum/receive.c  - dispatch table validation and GumpSequence bump
 *   service/inc/bitset.h   - BITSET_SKEW and Bitset* operations
 *   service/inc/mmapi.h    - MM_OK..MM_NOTMEMBER, NODE_UP/NODE_DOWN, timing defaults
 *   service/mm/jrgp.h      - RGP_EVT_* event codes, Min_Stage1_ticks formula
 *   service/mm/wrgp.h      - RGP_VERSION, RGP_INITSEQNUM, RGP_COLDLOADED..RGP_STABILIZED
 *   service/mm/srgpif.c    - rgp_is_perturbed predicate
 *   public/sdk/inc/winerror.h - ERROR_CLUSTER_* status codes
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* inc/clusdef.h */
#define CLUSTER_MIN_NODE_ID         1u
#define CLUSTER_DEFAULT_MAX_NODES   16u
#define CLUSTER_NODE_ARRAY_LEN      (CLUSTER_MIN_NODE_ID + CLUSTER_DEFAULT_MAX_NODES)

/* public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_IO_PENDING                997u
#define ERROR_CLUSTER_INVALID_NODE      5039u
#define ERROR_CLUSTER_JOIN_IN_PROGRESS  5041u
#define ERROR_CLUSTER_NODE_NOT_FOUND    5042u
#define ERROR_CLUSTER_NODE_DOWN         5050u
#define ERROR_CLUSTER_GUM_NOT_LOCKER    5085u

/* service/inc/gum.h */
#define PRE_GUM_DISPATCH            1u
#define POST_GUM_DISPATCH           2u
#define GUM_UPDATE_JOINSEQUENCE     2u
#define GUM_MAX_DISPATCH_ARGS       5u
#define GUM_VOTE_VALID              0x00000001u
#define GUM_NO_LOCKER               0xFFFFFFFFu

enum {
    GumUpdateFailoverManager = 0u,
    GumUpdateRegistry        = 1u,
    GumUpdateMembership      = 2u,
    GumUpdateTesting         = 3u,
    GumUpdateMaximum         = 4u
};

/* FM_GUM_MESSAGE_TYPES from service/inc/gum.h */
#define FM_UPDATE_CHANGE_RESOURCE_NAME          0u
#define FM_UPDATE_USE_RANDOMIZED_NODE_LIST      18u
#define FM_UPDATE_MAX_AUTO                      0x10000u
#define FM_UPDATE_FAILURE_COUNT                 0x10001u
#define FM_UPDATE_CHANGE_GROUP                  0x1000Au
#define FM_UPDATE_MAXIMUM                       0x1000Bu

/* service/gum/gump.h */
#define GUM_WAIT_SYNC               0u
#define GUM_WAIT_ASYNC              1u
#define GUM_MAX_DISPATCH_SLOTS      32u
#define GUM_LOCK_QUEUE_CAP          16u

/* service/inc/mmapi.h */
#define MM_OK                       0u
#define MM_TIMEOUT                  1u
#define MM_TRANSIENT                2u
#define MM_FAULT                    3u
#define MM_ALREADY                  4u
#define MM_NOTMEMBER                5u

#define NODE_UP                     1u
#define NODE_DOWN                   2u

#define MM_DEFAULT_CLOCK_PERIOD     300u
#define MM_DEFAULT_SEND_HB_RATE     4u
#define MM_DEFAULT_RCV_HB_RATE      2u

/* service/mm/wrgp.h */
#define RGP_VERSION                 1u
#define RGP_INITSEQNUM              0u

#define RGP_COLDLOADED              0u
#define RGP_ACTIVATED               1u
#define RGP_CLOSING                 2u
#define RGP_PRUNING                 3u
#define RGP_PHASE1_CLEANUP          4u
#define RGP_PHASE2_CLEANUP          5u
#define RGP_STABILIZED              6u

/* service/mm/jrgp.h */
#define RGP_EVT_POWERFAIL           1u
#define RGP_EVT_NODE_UNREACHABLE    2u
#define RGP_EVT_PHASE1_CLEANUP_DONE 3u
#define RGP_EVT_PHASE2_CLEANUP_DONE 4u
#define RGP_EVT_LATEPOLLPACKET      5u
#define RGP_EVT_CLOCK_TICK          6u
#define RGP_EVT_RECEIVED_PACKET     7u
#define RGP_EVT_BANISH_NODE         8u
#define RGP_EVT_IGNORE_MASK         9u

/* service/inc/bitset.h with BITSET_SKEW = ClusterMinNodeId */
#define BITSET_SKEW                 CLUSTER_MIN_NODE_ID
#define BITSET_FROM_UNIT(unit)      (1u << ((unit) - BITSET_SKEW))
#define BITSET_IS_MEMBER(unit, set) (((set) & BITSET_FROM_UNIT(unit)) != 0u)

#define BITSET_OP_UNION             0u
#define BITSET_OP_INTERSECTION      1u
#define BITSET_OP_DIFFERENCE        2u
#define BITSET_OP_EQUALS            3u
#define BITSET_OP_IS_SUBSET         4u
#define BITSET_OP_FROM_UNIT         5u
#define BITSET_OP_POPCOUNT          6u

/* Static GUM state (mirrors gum/guminit.c and gum/gumevent.c) */
typedef struct {
    uint32_t joined;
    uint32_t active_mask;
    uint32_t dispatch_count;
    uint8_t  dispatch_arg_count[GUM_MAX_DISPATCH_SLOTS];
} GumInfoState;

typedef struct {
    uint32_t wait_type;
    uint32_t node_id;
} GumWaiterEntry;

typedef struct {
    uint32_t flags;
    uint32_t node_id;
    uint8_t  vote_value;
    uint8_t  reserved[3];
} GumVoteEntry;

static uint32_t g_gum_local_node;
static uint32_t g_gum_max_nodes;
static uint32_t g_gum_sequence;
static uint32_t g_gum_locker_node;
static uint32_t g_gum_locking_node;
static uint32_t g_gum_last_update_type;
static uint32_t g_gum_last_context;
static uint32_t g_gum_last_buf_len;
static uint32_t g_gum_last_buf_valid;
static uint32_t g_gum_replay;
static uint32_t g_gum_update_pending;

static GumInfoState g_gum_table[GumUpdateMaximum];
static uint32_t g_gum_node_gen[CLUSTER_NODE_ARRAY_LEN];
static GumWaiterEntry g_gum_wait_queue[GUM_LOCK_QUEUE_CAP];
static uint32_t g_gum_wait_head;
static uint32_t g_gum_wait_tail;
static uint32_t g_gum_wait_count;
static GumVoteEntry g_gum_votes[CLUSTER_NODE_ARRAY_LEN];

/* Static MM / Regroup state (mirrors mm/mmapi.c, mm/wrgp.h, mm/jrgp.h) */
static uint32_t g_mm_initialized;
static uint32_t g_mm_local_node;
static uint32_t g_mm_max_nodes;
static uint32_t g_mm_active_mask;
static uint32_t g_mm_joining_node;
static uint32_t g_mm_clock_period;
static uint32_t g_mm_send_hb_rate;
static uint32_t g_mm_rcv_hb_rate;
static uint32_t g_mm_min_stage1_ticks;
static uint32_t g_mm_rgp_version;
static uint32_t g_mm_rgp_stage;
static uint32_t g_mm_rgp_seqno;
static uint32_t g_mm_rgp_last_event;
static uint32_t g_mm_rgp_causing_node;
static uint32_t g_mm_quorum_owner;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t popcount32(uint32_t v) {
    uint32_t c = 0u;
    while (v != 0u) {
        c += (v & 1u);
        v >>= 1u;
    }
    return c;
}

static uint32_t is_valid_node(uint32_t node_id, uint32_t max_nodes) {
    if (node_id < CLUSTER_MIN_NODE_ID) {
        return 0u;
    }
    if (node_id >= (CLUSTER_MIN_NODE_ID + max_nodes)) {
        return 0u;
    }
    return 1u;
}

static uint32_t lowest_active_node(uint32_t mask, uint32_t max_nodes) {
    uint32_t n;
    for (n = CLUSTER_MIN_NODE_ID; n < (CLUSTER_MIN_NODE_ID + max_nodes); ++n) {
        if (BITSET_IS_MEMBER(n, mask)) {
            return n;
        }
    }
    return GUM_NO_LOCKER;
}

/* ------------------------------------------------------------------ */
/* GUM exports                                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t gum_init(uint32_t local_node_id, uint32_t max_nodes) {
    uint32_t i;
    uint32_t limit = max_nodes;

    if (limit == 0u || limit > CLUSTER_DEFAULT_MAX_NODES) {
        limit = CLUSTER_DEFAULT_MAX_NODES;
    }
    if (!is_valid_node(local_node_id, limit)) {
        return ERROR_CLUSTER_INVALID_NODE;
    }

    zero_bytes((uint8_t *)g_gum_table, (uint32_t)sizeof(g_gum_table));
    zero_bytes((uint8_t *)g_gum_node_gen, (uint32_t)sizeof(g_gum_node_gen));
    zero_bytes((uint8_t *)g_gum_wait_queue, (uint32_t)sizeof(g_gum_wait_queue));
    zero_bytes((uint8_t *)g_gum_votes, (uint32_t)sizeof(g_gum_votes));

    g_gum_local_node = local_node_id;
    g_gum_max_nodes = limit;
    g_gum_sequence = 0u;
    g_gum_locker_node = local_node_id;
    g_gum_locking_node = GUM_NO_LOCKER;
    g_gum_last_update_type = GumUpdateMaximum;
    g_gum_last_context = 0u;
    g_gum_last_buf_len = 0u;
    g_gum_last_buf_valid = 0u;
    g_gum_replay = 0u;
    g_gum_update_pending = 0u;
    g_gum_wait_head = 0u;
    g_gum_wait_tail = 0u;
    g_gum_wait_count = 0u;

    for (i = 0u; i < GumUpdateMaximum; ++i) {
        g_gum_table[i].joined = 0u;
        g_gum_table[i].active_mask = BITSET_FROM_UNIT(local_node_id);
        g_gum_table[i].dispatch_count = 0u;
    }

    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gum_get_current_sequence(void) {
    return g_gum_sequence;
}

WASM_EXPORT void gum_set_current_sequence(uint32_t seq) {
    g_gum_sequence = seq;
}

WASM_EXPORT uint32_t gum_get_locker_node(void) {
    return g_gum_locker_node;
}

WASM_EXPORT uint32_t gum_set_locker_node(uint32_t node_id) {
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return ERROR_CLUSTER_INVALID_NODE;
    }
    g_gum_locker_node = node_id;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gum_get_locking_node(void) {
    return g_gum_locking_node;
}

WASM_EXPORT uint32_t gum_get_wait_count(void) {
    return g_gum_wait_count;
}

WASM_EXPORT uint32_t gum_get_replay_flag(void) {
    return g_gum_replay;
}

WASM_EXPORT uint32_t gum_get_join_sequence(void) {
    return GUM_UPDATE_JOINSEQUENCE;
}

/* gum/locker.c: GumpDoLockingUpdate */
WASM_EXPORT uint32_t gum_do_locking_update(uint32_t update_type, uint32_t node_id) {
    if (update_type >= GumUpdateMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return ERROR_CLUSTER_INVALID_NODE;
    }
    if (g_gum_locker_node != g_gum_local_node) {
        return ERROR_CLUSTER_GUM_NOT_LOCKER;
    }
    if (g_gum_locking_node == GUM_NO_LOCKER) {
        g_gum_locking_node = node_id;
        return ERROR_SUCCESS;
    }
    if (g_gum_wait_count >= GUM_LOCK_QUEUE_CAP) {
        return ERROR_INVALID_PARAMETER;
    }
    g_gum_wait_queue[g_gum_wait_tail].wait_type = GUM_WAIT_SYNC;
    g_gum_wait_queue[g_gum_wait_tail].node_id = node_id;
    g_gum_wait_tail = (g_gum_wait_tail + 1u) % GUM_LOCK_QUEUE_CAP;
    g_gum_wait_count += 1u;
    return ERROR_IO_PENDING;
}

/* gum/locker.c: GumpTryLockingUpdate */
WASM_EXPORT uint32_t gum_try_locking_update(uint32_t update_type, uint32_t node_id, uint32_t seq) {
    if (update_type >= GumUpdateMaximum) {
        return 0u;
    }
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return 0u;
    }
    if (g_gum_locker_node != g_gum_local_node) {
        return 0u;
    }
    if (g_gum_sequence != seq) {
        return 0u;
    }
    if (g_gum_locking_node != GUM_NO_LOCKER) {
        return 0u;
    }
    g_gum_locking_node = node_id;
    return 1u;
}

/* gum/receive.c: GumpDispatchUpdate sequence advance and last update capture */
WASM_EXPORT uint32_t gum_commit_update(uint32_t update_type, uint32_t context, uint32_t buf_len) {
    if (update_type >= GumUpdateMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    g_gum_last_update_type = update_type;
    g_gum_last_context = context;
    g_gum_last_buf_len = buf_len;
    g_gum_last_buf_valid = 1u;
    g_gum_sequence += 1u;
    return ERROR_SUCCESS;
}

/* gum/locker.c: GumpDoUnlockingUpdate */
WASM_EXPORT uint32_t gum_do_unlocking_update(uint32_t update_type, uint32_t seq) {
    if (update_type > GumUpdateMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    if (seq + 1u != g_gum_sequence) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_gum_wait_count > 0u) {
        g_gum_locking_node = g_gum_wait_queue[g_gum_wait_head].node_id;
        g_gum_wait_head = (g_gum_wait_head + 1u) % GUM_LOCK_QUEUE_CAP;
        g_gum_wait_count -= 1u;
        return ERROR_SUCCESS;
    }
    g_gum_locking_node = GUM_NO_LOCKER;
    return ERROR_SUCCESS;
}

/* gum/gumevent.c: GumpGetNodeGenNum */
WASM_EXPORT uint32_t gum_get_node_gen_num(uint32_t update_type, uint32_t node_id) {
    uint32_t gen;
    if (update_type >= GumUpdateMaximum || !is_valid_node(node_id, g_gum_max_nodes)) {
        return 0u;
    }
    gen = g_gum_node_gen[node_id];
    if (!BITSET_IS_MEMBER(node_id, g_gum_table[update_type].active_mask)) {
        gen -= 1u;
    }
    return gen;
}

/* gum/gumevent.c: GumpDispatchStart */
WASM_EXPORT uint32_t gum_dispatch_start(uint32_t node_id, uint32_t gennum) {
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return 0u;
    }
    if (gennum != g_gum_node_gen[node_id]) {
        return 0u;
    }
    g_gum_update_pending = 1u;
    return 1u;
}

/* gum/gumevent.c: GumpDispatchAbort */
WASM_EXPORT void gum_dispatch_abort(void) {
    g_gum_update_pending = 0u;
}

/* gum/gumevent.c: GumpDispatchEnd (returns 1 if replay required) */
WASM_EXPORT uint32_t gum_dispatch_end(uint32_t node_id, uint32_t gennum) {
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return 0u;
    }
    g_gum_update_pending = 0u;
    if (gennum != g_gum_node_gen[node_id] && g_gum_replay != 0u) {
        g_gum_replay = 0u;
        return 1u;
    }
    return 0u;
}

/* gum/gumevent.c: node down handling across GumTable */
WASM_EXPORT uint32_t gum_node_down_event(uint32_t downed_mask) {
    uint32_t i;
    uint32_t n;
    uint32_t remaining;

    if (BITSET_IS_MEMBER(g_gum_local_node, downed_mask)) {
        return ERROR_INVALID_PARAMETER;
    }

    for (n = CLUSTER_MIN_NODE_ID; n < (CLUSTER_MIN_NODE_ID + g_gum_max_nodes); ++n) {
        if (BITSET_IS_MEMBER(n, downed_mask)) {
            g_gum_node_gen[n] += 1u;
        }
    }

    for (i = 0u; i < GumUpdateMaximum; ++i) {
        g_gum_table[i].active_mask &= ~downed_mask;
    }

    remaining = g_gum_table[GumUpdateMembership].active_mask;
    if (BITSET_IS_MEMBER(g_gum_locker_node, downed_mask)) {
        g_gum_locker_node = lowest_active_node(remaining, g_gum_max_nodes);
        if (g_gum_last_buf_valid != 0u) {
            g_gum_replay = 1u;
        }
    }
    if (g_gum_locking_node != GUM_NO_LOCKER && BITSET_IS_MEMBER(g_gum_locking_node, downed_mask)) {
        g_gum_locking_node = g_gum_local_node;
        if (g_gum_last_buf_valid != 0u) {
            g_gum_replay = 1u;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gum_set_joined(uint32_t update_type, uint32_t joined) {
    if (update_type >= GumUpdateMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    g_gum_table[update_type].joined = (joined != 0u) ? 1u : 0u;
    return ERROR_SUCCESS;
}

/* gum/receive.c: dispatch table registration and validation */
WASM_EXPORT uint32_t gum_register_dispatch(uint32_t update_type, uint32_t dispatch_index, uint32_t arg_count) {
    if (update_type >= GumUpdateMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    if (dispatch_index >= GUM_MAX_DISPATCH_SLOTS) {
        return ERROR_INVALID_PARAMETER;
    }
    if (arg_count == 0u || arg_count > GUM_MAX_DISPATCH_ARGS) {
        return ERROR_INVALID_PARAMETER;
    }
    g_gum_table[update_type].dispatch_arg_count[dispatch_index] = (uint8_t)arg_count;
    if (dispatch_index + 1u > g_gum_table[update_type].dispatch_count) {
        g_gum_table[update_type].dispatch_count = dispatch_index + 1u;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gum_validate_dispatch_entry(uint32_t update_type, uint32_t context, uint32_t arg_count) {
    if (update_type >= GumUpdateMaximum) {
        return 0u;
    }
    if (update_type == GumUpdateFailoverManager) {
        if (context >= FM_UPDATE_MAXIMUM) {
            return 0u;
        }
        if (context == FM_UPDATE_MAX_AUTO) {
            return 0u;
        }
        if (context > FM_UPDATE_USE_RANDOMIZED_NODE_LIST && context < FM_UPDATE_MAX_AUTO) {
            return 0u;
        }
    }
    if (arg_count == 0u || arg_count > GUM_MAX_DISPATCH_ARGS) {
        return 0u;
    }
    if (context < GUM_MAX_DISPATCH_SLOTS && g_gum_table[update_type].dispatch_arg_count[context] != 0u) {
        return (g_gum_table[update_type].dispatch_arg_count[context] == (uint8_t)arg_count) ? 1u : 0u;
    }
    return 1u;
}

/* service/inc/gum.h + service/gum/vote.c */
WASM_EXPORT void gum_vote_reset(void) {
    zero_bytes((uint8_t *)g_gum_votes, (uint32_t)sizeof(g_gum_votes));
}

WASM_EXPORT uint32_t gum_vote_cast(uint32_t node_id, uint32_t vote_value, uint32_t flags) {
    if (!is_valid_node(node_id, g_gum_max_nodes)) {
        return ERROR_CLUSTER_INVALID_NODE;
    }
    g_gum_votes[node_id].flags = flags;
    g_gum_votes[node_id].node_id = node_id;
    g_gum_votes[node_id].vote_value = (uint8_t)(vote_value & 0xFFu);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gum_vote_tally(uint32_t min_yes_votes) {
    uint32_t n;
    uint32_t yes_count = 0u;
    uint32_t valid_count = 0u;

    for (n = CLUSTER_MIN_NODE_ID; n < (CLUSTER_MIN_NODE_ID + g_gum_max_nodes); ++n) {
        if ((g_gum_votes[n].flags & GUM_VOTE_VALID) != 0u) {
            valid_count += 1u;
            if (g_gum_votes[n].vote_value != 0u) {
                yes_count += 1u;
            }
        }
    }
    if (valid_count == 0u || yes_count < min_yes_votes) {
        return 0u;
    }
    return yes_count;
}

/* ------------------------------------------------------------------ */
/* MM / Regroup / Quorum exports                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t mm_init(uint32_t local_node_id, uint32_t max_nodes) {
    uint32_t limit = max_nodes;

    if (limit == 0u || limit > CLUSTER_DEFAULT_MAX_NODES) {
        limit = CLUSTER_DEFAULT_MAX_NODES;
    }
    if (!is_valid_node(local_node_id, limit)) {
        return MM_FAULT;
    }

    g_mm_initialized = 1u;
    g_mm_local_node = local_node_id;
    g_mm_max_nodes = limit;
    g_mm_active_mask = 0u;
    g_mm_joining_node = 0u;
    g_mm_clock_period = MM_DEFAULT_CLOCK_PERIOD;
    g_mm_send_hb_rate = MM_DEFAULT_SEND_HB_RATE;
    g_mm_rcv_hb_rate = MM_DEFAULT_RCV_HB_RATE;
    g_mm_min_stage1_ticks = MM_DEFAULT_SEND_HB_RATE * MM_DEFAULT_RCV_HB_RATE;
    g_mm_rgp_version = RGP_VERSION;
    g_mm_rgp_stage = RGP_COLDLOADED;
    g_mm_rgp_seqno = RGP_INITSEQNUM;
    g_mm_rgp_last_event = 0u;
    g_mm_rgp_causing_node = 0u;
    g_mm_quorum_owner = local_node_id;

    return MM_OK;
}

/* inc/mmapi.h: MMJoin */
WASM_EXPORT uint32_t mm_join(
    uint32_t joining_node,
    uint32_t clock_period,
    uint32_t send_hb_rate,
    uint32_t rcv_hb_rate
) {
    uint32_t i;

    if (g_mm_initialized == 0u || !is_valid_node(joining_node, g_mm_max_nodes)) {
        return MM_FAULT;
    }
    if (BITSET_IS_MEMBER(joining_node, g_mm_active_mask)) {
        return MM_ALREADY;
    }

    /* First member sets cluster timing parameters (0 keeps defaults). */
    if (g_mm_active_mask == 0u) {
        if (joining_node != g_mm_local_node) {
            return MM_FAULT;
        }
        g_mm_clock_period = (clock_period != 0u) ? clock_period : MM_DEFAULT_CLOCK_PERIOD;
        g_mm_send_hb_rate = (send_hb_rate != 0u) ? send_hb_rate : MM_DEFAULT_SEND_HB_RATE;
        g_mm_rcv_hb_rate = (rcv_hb_rate != 0u) ? rcv_hb_rate : MM_DEFAULT_RCV_HB_RATE;
        g_mm_min_stage1_ticks = g_mm_send_hb_rate * g_mm_rcv_hb_rate;
        g_mm_quorum_owner = joining_node;
    }

    g_mm_joining_node = joining_node;
    g_mm_active_mask |= BITSET_FROM_UNIT(joining_node);
    g_mm_rgp_seqno += 1u;
    g_mm_rgp_stage = RGP_STABILIZED;
    g_mm_joining_node = 0u;

    /* Sync GUM active membership mask if GUM has been initialized. */
    if (g_gum_max_nodes != 0u) {
        for (i = 0u; i < GumUpdateMaximum; ++i) {
            g_gum_table[i].active_mask |= BITSET_FROM_UNIT(joining_node);
        }
    }

    return MM_OK;
}

/* inc/mmapi.h: MMLeave */
WASM_EXPORT uint32_t mm_leave(uint32_t node_id) {
    uint32_t bit;
    if (g_mm_initialized == 0u || !is_valid_node(node_id, g_mm_max_nodes)) {
        return MM_FAULT;
    }
    if (g_mm_active_mask == 0u || !BITSET_IS_MEMBER(node_id, g_mm_active_mask)) {
        return MM_NOTMEMBER;
    }

    bit = BITSET_FROM_UNIT(node_id);
    g_mm_active_mask &= ~bit;
    g_mm_rgp_seqno += 1u;

    if (g_mm_active_mask == 0u) {
        g_mm_rgp_stage = RGP_COLDLOADED;
        g_mm_quorum_owner = 0u;
    } else {
        g_mm_rgp_stage = RGP_STABILIZED;
        if (g_mm_quorum_owner == node_id) {
            g_mm_quorum_owner = lowest_active_node(g_mm_active_mask, g_mm_max_nodes);
        }
    }

    if (g_gum_max_nodes != 0u && node_id != g_gum_local_node) {
        (void)gum_node_down_event(bit);
    }

    return MM_OK;
}

WASM_EXPORT uint32_t mm_get_cluster_mask(void) {
    return g_mm_active_mask;
}

WASM_EXPORT uint32_t mm_get_active_count(void) {
    return popcount32(g_mm_active_mask);
}

WASM_EXPORT uint32_t mm_is_node_up(uint32_t node_id) {
    if (!is_valid_node(node_id, g_mm_max_nodes)) {
        return NODE_DOWN;
    }
    return BITSET_IS_MEMBER(node_id, g_mm_active_mask) ? NODE_UP : NODE_DOWN;
}

WASM_EXPORT uint32_t mm_get_rgp_stage(void) {
    return g_mm_rgp_stage;
}

WASM_EXPORT uint32_t mm_get_rgp_seqno(void) {
    return g_mm_rgp_seqno;
}

WASM_EXPORT uint32_t mm_get_quorum_owner(void) {
    return g_mm_quorum_owner;
}

/* mm/srgpif.c: RGP_IS_PERTURBED */
WASM_EXPORT uint32_t mm_is_perturbed(void) {
    return (g_mm_rgp_stage != RGP_STABILIZED && g_mm_rgp_stage != RGP_COLDLOADED) ? 1u : 0u;
}

/* mm/jrgp.h: RGP timing fields (Min_Stage1_ticks = iamalive_ticks * check_ticks) */
WASM_EXPORT uint32_t mm_get_timing_param(uint32_t which) {
    switch (which) {
        case 0u: return g_mm_clock_period;
        case 1u: return g_mm_send_hb_rate;
        case 2u: return g_mm_rcv_hb_rate;
        case 3u: return g_mm_min_stage1_ticks;
        case 4u: return g_mm_rgp_version;
        default: return 0u;
    }
}

/* mm/jrgp.h + mm/wrgp.h: regroup state machine start and step */
WASM_EXPORT uint32_t mm_regroup_start(uint32_t event_code, uint32_t causing_node) {
    if (g_mm_initialized == 0u) {
        return MM_FAULT;
    }
    if (event_code < RGP_EVT_POWERFAIL || event_code > RGP_EVT_IGNORE_MASK) {
        return MM_FAULT;
    }
    if (g_mm_active_mask == 0u) {
        return MM_NOTMEMBER;
    }
    g_mm_rgp_seqno += 1u;
    g_mm_rgp_last_event = event_code;
    g_mm_rgp_causing_node = causing_node;
    g_mm_rgp_stage = RGP_ACTIVATED;
    return g_mm_rgp_stage;
}

WASM_EXPORT uint32_t mm_regroup_step(uint32_t event_code) {
    if (g_mm_initialized == 0u) {
        return MM_FAULT;
    }
    g_mm_rgp_last_event = event_code;

    switch (g_mm_rgp_stage) {
        case RGP_COLDLOADED:
            return RGP_COLDLOADED;
        case RGP_ACTIVATED:
            g_mm_rgp_stage = RGP_CLOSING;
            break;
        case RGP_CLOSING:
            g_mm_rgp_stage = RGP_PRUNING;
            break;
        case RGP_PRUNING:
            g_mm_rgp_stage = RGP_PHASE1_CLEANUP;
            break;
        case RGP_PHASE1_CLEANUP:
            if (event_code == RGP_EVT_PHASE1_CLEANUP_DONE || event_code == RGP_EVT_CLOCK_TICK) {
                g_mm_rgp_stage = RGP_PHASE2_CLEANUP;
            }
            break;
        case RGP_PHASE2_CLEANUP:
            if (event_code == RGP_EVT_PHASE2_CLEANUP_DONE || event_code == RGP_EVT_CLOCK_TICK) {
                g_mm_rgp_stage = RGP_STABILIZED;
            }
            break;
        case RGP_STABILIZED:
            break;
        default:
            g_mm_rgp_stage = RGP_COLDLOADED;
            break;
    }
    return g_mm_rgp_stage;
}

/* Quorum majority calculation: strict majority > N/2 */
WASM_EXPORT uint32_t mm_compute_quorum_majority(uint32_t total_nodes) {
    if (total_nodes == 0u) {
        return 0u;
    }
    return (total_nodes / 2u) + 1u;
}

/*
 * Check quorum satisfaction.
 * Per inc/mmapi.h MMQuorumSelect, a 2-node cluster partitioned to 1 node
 * survives only if the surviving node holds the quorum resource.
 */
WASM_EXPORT uint32_t mm_has_quorum(uint32_t total_nodes, uint32_t online_mask, uint32_t quorum_owner_node) {
    uint32_t online_count;
    uint32_t needed;

    if (total_nodes == 0u || online_mask == 0u) {
        return 0u;
    }
    online_count = popcount32(online_mask);
    needed = (total_nodes / 2u) + 1u;

    if (online_count >= needed) {
        return 1u;
    }
    if (total_nodes == 2u && online_count == 1u &&
        quorum_owner_node >= CLUSTER_MIN_NODE_ID &&
        quorum_owner_node <= CLUSTER_DEFAULT_MAX_NODES &&
        BITSET_IS_MEMBER(quorum_owner_node, online_mask)) {
        return 1u;
    }
    return 0u;
}

/* service/inc/bitset.h operations exposed for verification */
WASM_EXPORT uint32_t mm_bitset_op(uint32_t op, uint32_t a, uint32_t b) {
    switch (op) {
        case BITSET_OP_UNION:        return (a | b);
        case BITSET_OP_INTERSECTION: return (a & b);
        case BITSET_OP_DIFFERENCE:   return (a & ~b);
        case BITSET_OP_EQUALS:       return (a == b) ? 1u : 0u;
        case BITSET_OP_IS_SUBSET:    return ((a & ~b) == 0u) ? 1u : 0u;
        case BITSET_OP_FROM_UNIT:
            if (a < BITSET_SKEW || a >= BITSET_SKEW + 32u) {
                return 0u;
            }
            return BITSET_FROM_UNIT(a);
        case BITSET_OP_POPCOUNT:     return popcount32(a);
        default:                     return 0u;
    }
}
