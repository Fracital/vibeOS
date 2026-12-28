/*
 * NT 5.1 Cluster Service Group Services (GS) standalone port (C -> WASM).
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/gs.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/gsp.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/msg.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/type.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/cm.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/gs.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/msg.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/quorm.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/recovery.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/receive.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/gs/send.c
 *
 * Freestanding static-buffer implementation: no heap, no libc, no struct
 * copy emitting memcpy/memset, no 64-bit arithmetic emitting __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from gs.h */
#define GS_MAX_GROUPS           64u
#define GS_MAX_GROUP_SZ         8u
#define GS_MAX_NAME_SZ          28u

/* gs_eventid_t from gs.h */
#define GS_EVENT_DATA           0u
#define GS_EVENT_SINGLE_DATA    1u
#define GS_EVENT_MEMBER_JOIN    2u
#define GS_EVENT_MEMBER_UP      3u
#define GS_EVENT_MEMBER_DOWN    4u
#define GS_EVENT_MEMBER_EVICTED 5u
#define GS_EVENT_ABORT          6u
#define GS_EVENT_INVALID        7u

/* Constants from gsp.h */
#define GS_DEFAULT_WINDOW_SZ    8u
#define GS_DEFAULT_MAX_MSG_SZ   65536u  /* msg.c: GS_MAX_MSG_SZ = (64 * 1024) */
#define GS_GROUP_TABLE_SIZE     16u     /* gsp.h: GsGroupTableSize */

#define GS_FLAGS_CLOSE          0x01u
#define GS_FLAGS_CONTINUED      0x02u
#define GS_FLAGS_DELIVERED      0x04u
#define GS_FLAGS_QUEUED         0x08u
#define GS_FLAGS_LAST           0x10u
#define GS_FLAGS_REPLAY         0x20u
#define GS_FLAGS_REPLY          0x40u
#define GS_FLAGS_PTP            0x80u
#define GS_FLAGS_MASK           0x07u

#define GS_GROUP_STATE_FREE     0x00u
#define GS_GROUP_STATE_NEW      0x01u
#define GS_GROUP_STATE_FORM     0x02u
#define GS_GROUP_STATE_JOIN     0x04u
#define GS_GROUP_STATE_EVICT    0x08u

#define GS_GROUP_FLAGS_RECOVERY  0x10u
#define GS_GROUP_FLAGS_NEWMASTER 0x20u

#define GS_CONTEXT_INVALID_ID   0xFFFFu /* gsp.h: ((gs_cookie_t) -1) */

/* Message types from msg.h */
#define GS_MSG_TYPE_SEQALLOC      0u
#define GS_MSG_TYPE_SEQREPLY      1u
#define GS_MSG_TYPE_MCAST         2u
#define GS_MSG_TYPE_REPLY         3u
#define GS_MSG_TYPE_UCAST         4u
#define GS_MSG_TYPE_ACK           5u
#define GS_MSG_TYPE_INFO          6u
#define GS_MSG_TYPE_MM            7u
#define GS_MSG_TYPE_JOIN_REQUEST  8u
#define GS_MSG_TYPE_JOIN          9u
#define GS_MSG_TYPE_UP            10u
#define GS_MSG_TYPE_EVICT_REQUEST 11u
#define GS_MSG_TYPE_EVICT         12u
#define GS_MSG_TYPE_RECOVERY      13u
#define GS_MSG_TYPE_SYNC          14u
#define GS_MSG_TYPE_ABORT         244u
#define GS_MSG_TYPE_SKIP          255u

/* Message states from msg.h */
#define GS_MSG_STATE_FREE       0u
#define GS_MSG_STATE_NEW        1u
#define GS_MSG_STATE_READY      2u
#define GS_MSG_STATE_DELIVERED  3u
#define GS_MSG_STATE_DONE       4u

#define MSG_TYPE_HDR            1u
#define MSG_TYPE_DATA           2u

/* Connection manager constants from cm.c */
#define GS_MAX_NODEID           16u
#define GS_MIN_NODEID           1u
#define GS_REGROUP_PHASES       3u

#define CM_STATE_JOIN           0u
#define CM_STATE_NORMAL         1u
#define CM_STATE_UP             2u
#define CM_STATE_DOWN           3u

/* Transport defaults from msg.c */
#define GS_DEFAULT_PORT         6009u
#define GS_MSG_POOL_SZ          32u

/* Static sizing bounds for freestanding buffers */
#define GS_MAX_RECV_QUEUE       32u
#define GS_MAX_RBLKS            32u
#define GS_TAG_SIZE             64u
#define GS_HDR_CORE_SIZE        36u
#define GS_HDR_WIRE_SIZE        100u    /* 36-byte core header + 64-byte h_tag */

/* Query selectors for gs_get_constants */
#define GS_CONST_MAX_GROUPS      0u
#define GS_CONST_MAX_GROUP_SZ    1u
#define GS_CONST_MAX_NAME_SZ     2u
#define GS_CONST_GROUP_TABLE_SZ  3u
#define GS_CONST_DEFAULT_WSZ     4u
#define GS_CONST_DEFAULT_MAX_MSG 5u
#define GS_CONST_MAX_NODEID      6u
#define GS_CONST_DEFAULT_PORT    7u
#define GS_CONST_MSG_POOL_SZ     8u
#define GS_CONST_CTX_INVALID_ID  9u
#define GS_CONST_HDR_WIRE_SIZE   10u

/* Query selectors for gs_group_query */
#define GS_Q_STATE              0u
#define GS_Q_CURVIEW            1u
#define GS_Q_STARTVIEW          2u
#define GS_Q_SIZE               3u
#define GS_Q_MASTER_ID          4u
#define GS_Q_MSET               5u
#define GS_Q_GLOBAL_SEQ         6u
#define GS_Q_RECV_MSEQ          7u
#define GS_Q_RECV_BNUM          8u
#define GS_Q_SEND_MSEQ          9u
#define GS_Q_SEND_LSEQ          10u
#define GS_Q_RECV_QCOUNT        11u
#define GS_Q_RECV_DELIVERED     12u
#define GS_Q_RECV_DROPPED       13u
#define GS_Q_RS_ACTIVE          14u
#define GS_Q_RS_EPOCH           15u
#define GS_Q_RS_DSET            16u
#define GS_Q_RS_MSET            17u
#define GS_Q_RS_SZ              18u

/* gs_member_t equivalent from gsp.h */
typedef struct {
    uint16_t m_id;
    uint16_t m_wsz;
    uint16_t m_msz;
    uint16_t m_active;
    uint32_t m_expected_seq;
} gs_member_entry_t;

/* gs_context_t equivalent from gsp.h */
typedef struct {
    uint16_t ctx_id;
    uint16_t ctx_flags;
    uint32_t ctx_mseq;
    uint32_t ctx_bnum;
    uint32_t ctx_mask;
    uint32_t ctx_active;
    uint32_t ctx_last_status;
} gs_ctx_entry_t;

/* Receive queue entry representing gs_msg_t in g_recv (receive.c) */
typedef struct {
    uint8_t  used;
    uint8_t  type;
    uint16_t flags;
    uint16_t viewnum;
    uint16_t sid;
    uint32_t mseq;
    uint32_t bnum;
} gs_q_entry_t;

/* gs_rblk_t equivalent from gsp.h / recovery.c */
typedef struct {
    uint32_t mseq;
    uint32_t have;
} gs_rblk_entry_t;

/* gs_recovery_state_t equivalent from gsp.h / recovery.c */
typedef struct {
    uint8_t  active;
    uint8_t  pad;
    uint16_t rs_epoch;
    uint32_t rs_dset;
    uint32_t rs_mset;
    uint32_t rs_sz;
    uint32_t skip_sz;
    gs_rblk_entry_t rs_list[GS_MAX_RBLKS];
    uint32_t skip_list[GS_MAX_RBLKS];
} gs_recovery_entry_t;

/* gs_group_t equivalent from gsp.h */
typedef struct {
    uint32_t g_id;
    uint16_t g_nid;
    uint16_t g_mid;
    uint8_t  g_state;
    uint8_t  g_pending;
    uint16_t g_curview;
    uint16_t g_startview;
    uint16_t g_sz;
    uint32_t g_mset;
    uint32_t g_global_seq;

    /* gs_send_state_t */
    uint16_t s_wsz;
    uint16_t s_open_cnt;
    uint32_t s_lseq;
    uint32_t s_mseq;
    uint32_t s_bnum;
    gs_ctx_entry_t s_ctx[GS_DEFAULT_WINDOW_SZ];

    /* gs_recv_state_t */
    uint32_t r_mseq;
    uint32_t r_bnum;
    uint32_t r_qcount;
    uint32_t r_delivered;
    uint32_t r_dropped;
    gs_q_entry_t r_queue[GS_MAX_RECV_QUEUE];

    /* members */
    gs_member_entry_t g_members[GS_MAX_GROUP_SZ];

    /* recovery state */
    gs_recovery_entry_t g_rs;
} gs_group_entry_t;

/* Static module state (cm.c, quorm.c, gs.c, msg.c) */
static uint16_t g_local_nid;
static uint16_t g_quorm_owner_id;
static uint8_t  g_quorm_held;
static uint8_t  g_regroup_state;
static uint32_t g_node_mask;
static uint32_t g_join_node_mask;
static uint32_t g_sync_valid;
static uint32_t g_sync_mask[GS_REGROUP_PHASES];
static uint32_t g_cluster_node_mask[GS_MAX_NODEID + 1u];

static gs_group_entry_t g_groups[GS_GROUP_TABLE_SIZE];
static uint8_t g_msg_buf[GS_HDR_WIRE_SIZE];
static uint32_t g_msg_len_packed;

/* receive.c: GsTypeToEventId lookup table */
static const uint8_t gs_type_to_event_tbl[15] = {
    GS_EVENT_INVALID,       /* 0: SEQALLOC */
    GS_EVENT_INVALID,       /* 1: SEQREPLY */
    GS_EVENT_DATA,          /* 2: MCAST */
    GS_EVENT_INVALID,       /* 3: REPLY */
    GS_EVENT_SINGLE_DATA,   /* 4: UCAST */
    GS_EVENT_INVALID,       /* 5: ACK */
    GS_EVENT_INVALID,       /* 6: INFO */
    GS_EVENT_INVALID,       /* 7: MM */
    GS_EVENT_INVALID,       /* 8: JOIN_REQUEST */
    GS_EVENT_MEMBER_JOIN,   /* 9: JOIN */
    GS_EVENT_MEMBER_UP,     /* 10: UP */
    GS_EVENT_INVALID,       /* 11: EVICT_REQUEST */
    GS_EVENT_MEMBER_EVICTED,/* 12: EVICT */
    GS_EVENT_INVALID,       /* 13: RECOVERY */
    GS_EVENT_MEMBER_DOWN    /* 14: SYNC */
};

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t read_u16_le(const uint8_t *p) {
    return ((uint32_t)p[0]) | (((uint32_t)p[1]) << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           (((uint32_t)p[1]) << 8) |
           (((uint32_t)p[2]) << 16) |
           (((uint32_t)p[3]) << 24);
}

static uint32_t popcount32(uint32_t v) {
    uint32_t c = 0u;
    while (v != 0u) {
        if ((v & 1u) != 0u) {
            c++;
        }
        v >>= 1;
    }
    return c;
}

static gs_group_entry_t *lookup_group(uint32_t gid) {
    gs_group_entry_t *gd;
    if (gid >= GS_GROUP_TABLE_SIZE) {
        return 0;
    }
    gd = &g_groups[gid];
    if (gd->g_state == GS_GROUP_STATE_FREE || gd->g_state == GS_GROUP_STATE_NEW) {
        return 0;
    }
    return gd;
}

/* gsp.h: GspValidateView(gd, vn) */
static uint32_t validate_view_internal(const gs_group_entry_t *gd, uint32_t vn) {
    return (vn >= gd->g_startview && vn <= gd->g_curview) ? 1u : 0u;
}

static uint32_t valid_msg_type(uint32_t t) {
    if (t <= GS_MSG_TYPE_SYNC) {
        return 1u;
    }
    if (t == GS_MSG_TYPE_ABORT || t == GS_MSG_TYPE_SKIP) {
        return 1u;
    }
    return 0u;
}

/* cm.c: cm_full_connectivity() */
WASM_EXPORT uint32_t gs_cm_full_connectivity(void) {
    uint32_t i, j;
    for (i = GS_MIN_NODEID; i < GS_MAX_NODEID; i++) {
        if ((g_join_node_mask & (1u << i)) == 0u) {
            continue;
        }
        for (j = i + 1u; j <= GS_MAX_NODEID; j++) {
            if ((g_join_node_mask & (1u << j)) == 0u) {
                continue;
            }
            if ((g_cluster_node_mask[i] ^ g_cluster_node_mask[j]) != 0u) {
                return 0u;
            }
        }
    }
    return 1u;
}

/* quorm.c: QuormInit / QuormAcquire / QuormRelease */
static void quorm_init(void) {
    g_quorm_held = 0u;
    g_quorm_owner_id = 0u;
}

WASM_EXPORT uint32_t gs_quorm_acquire(uint32_t owner_nid) {
    if (owner_nid < GS_MIN_NODEID || owner_nid > GS_MAX_NODEID) {
        return 0u;
    }
    if (g_quorm_held != 0u) {
        return (g_quorm_owner_id == (uint16_t)owner_nid) ? 1u : 0u;
    }
    g_quorm_held = 1u;
    g_quorm_owner_id = (uint16_t)owner_nid;
    return 1u;
}

WASM_EXPORT void gs_quorm_release(void) {
    g_quorm_held = 0u;
    g_quorm_owner_id = 0u;
}

WASM_EXPORT uint32_t gs_quorm_owner(void) {
    return (uint32_t)g_quorm_owner_id;
}

/* gs.c: GsInit + cm.c: cm_init / cm_start */
WASM_EXPORT void gs_init(uint32_t local_nid) {
    uint32_t i, j;

    if (local_nid < GS_MIN_NODEID || local_nid > GS_MAX_NODEID) {
        local_nid = GS_MIN_NODEID;
    }
    g_local_nid = (uint16_t)local_nid;
    g_regroup_state = (uint8_t)CM_STATE_JOIN;
    g_node_mask = 1u << local_nid;
    g_join_node_mask = 1u << local_nid;
    g_sync_valid = 0u;
    for (i = 0u; i < GS_REGROUP_PHASES; i++) {
        g_sync_mask[i] = 0u;
    }
    for (i = 0u; i <= GS_MAX_NODEID; i++) {
        g_cluster_node_mask[i] = 1u << local_nid;
    }

    quorm_init();

    for (i = 0u; i < GS_GROUP_TABLE_SIZE; i++) {
        gs_group_entry_t *gd = &g_groups[i];
        zero_bytes((uint8_t *)gd, (uint32_t)sizeof(*gd));
        gd->g_id = i;
        gd->g_nid = g_local_nid;
        gd->g_state = GS_GROUP_STATE_FREE;
        for (j = 0u; j < GS_DEFAULT_WINDOW_SZ; j++) {
            gd->s_ctx[j].ctx_id = (uint16_t)GS_CONTEXT_INVALID_ID;
        }
    }

    zero_bytes(g_msg_buf, GS_HDR_WIRE_SIZE);
    g_msg_len_packed = 0u;
}

WASM_EXPORT uint32_t gs_get_constants(uint32_t which) {
    switch (which) {
    case GS_CONST_MAX_GROUPS:      return GS_MAX_GROUPS;
    case GS_CONST_MAX_GROUP_SZ:    return GS_MAX_GROUP_SZ;
    case GS_CONST_MAX_NAME_SZ:     return GS_MAX_NAME_SZ;
    case GS_CONST_GROUP_TABLE_SZ:  return GS_GROUP_TABLE_SIZE;
    case GS_CONST_DEFAULT_WSZ:     return GS_DEFAULT_WINDOW_SZ;
    case GS_CONST_DEFAULT_MAX_MSG: return GS_DEFAULT_MAX_MSG_SZ;
    case GS_CONST_MAX_NODEID:      return GS_MAX_NODEID;
    case GS_CONST_DEFAULT_PORT:    return GS_DEFAULT_PORT;
    case GS_CONST_MSG_POOL_SZ:     return GS_MSG_POOL_SZ;
    case GS_CONST_CTX_INVALID_ID:  return GS_CONTEXT_INVALID_ID;
    case GS_CONST_HDR_WIRE_SIZE:   return GS_HDR_WIRE_SIZE;
    default:                       return 0u;
    }
}

/* cm.c: gs_nodeup_handler */
WASM_EXPORT uint32_t gs_cm_node_up(uint32_t nodeid) {
    uint32_t bit;
    if (nodeid < GS_MIN_NODEID || nodeid > GS_MAX_NODEID) {
        return 0u;
    }
    bit = 1u << nodeid;
    if ((g_join_node_mask & bit) != 0u) {
        return 0u;
    }
    g_join_node_mask |= bit;
    return 1u;
}

/* recovery.c: GspRsAddSequence */
WASM_EXPORT uint32_t gs_recovery_add_seq(uint32_t gid, uint32_t mseq, uint32_t delta) {
    gs_group_entry_t *gd = lookup_group(gid);
    gs_recovery_entry_t *rs;
    uint32_t i, pos;

    if (!gd || gd->g_rs.active == 0u) {
        return 0u;
    }
    rs = &gd->g_rs;

    for (i = 0u; i < rs->rs_sz; i++) {
        if (rs->rs_list[i].mseq == mseq) {
            rs->rs_list[i].have += delta;
            return 1u;
        }
    }

    if (rs->rs_sz >= GS_MAX_RBLKS) {
        return 0u;
    }

    /* Keep list sorted ascending by mseq (recovery.c: GspRsAddSequence) */
    pos = rs->rs_sz;
    while (pos > 0u && rs->rs_list[pos - 1u].mseq > mseq) {
        rs->rs_list[pos].mseq = rs->rs_list[pos - 1u].mseq;
        rs->rs_list[pos].have = rs->rs_list[pos - 1u].have;
        pos--;
    }
    rs->rs_list[pos].mseq = mseq;
    rs->rs_list[pos].have = delta;
    rs->rs_sz++;
    return 1u;
}

/* recovery.c: GspPhase1NodeDown */
WASM_EXPORT uint32_t gs_recovery_phase1_node_down(uint32_t down_mask) {
    uint32_t i, j, affected = 0u;

    for (i = 0u; i < GS_GROUP_TABLE_SIZE; i++) {
        gs_group_entry_t *gd = &g_groups[i];
        if (gd->g_state == GS_GROUP_STATE_FREE) {
            continue;
        }
        if ((gd->g_mset & down_mask) != 0u) {
            uint32_t eff_dset = down_mask;
            gd->g_mset &= ~down_mask;
            gd->g_curview++;
            gd->g_state |= GS_GROUP_FLAGS_RECOVERY;
            gd->g_sz = (uint16_t)popcount32(gd->g_mset);

            if ((down_mask & (1u << gd->g_mid)) != 0u) {
                /* Elect lowest surviving member id as new master */
                uint16_t new_mid = 0u;
                for (j = GS_MIN_NODEID; j <= GS_MAX_NODEID; j++) {
                    if ((gd->g_mset & (1u << j)) != 0u) {
                        new_mid = (uint16_t)j;
                        break;
                    }
                }
                gd->g_mid = new_mid;
                gd->g_state |= GS_GROUP_FLAGS_NEWMASTER;
            }

            if (gd->g_rs.active != 0u) {
                eff_dset |= gd->g_rs.rs_dset;
            }
            gd->g_rs.active = 1u;
            gd->g_rs.rs_sz = 0u;
            gd->g_rs.skip_sz = 0u;
            gd->g_rs.rs_epoch = gd->g_curview;
            gd->g_rs.rs_dset = eff_dset;
            if (gd->g_mid != gd->g_nid && gd->g_mid != 0u) {
                gd->g_rs.rs_mset = (1u << gd->g_nid) | (1u << gd->g_mid);
            } else {
                gd->g_rs.rs_mset = gd->g_mset;
            }
            affected++;
        } else if (gd->g_mset == 0u && (down_mask & (1u << gd->g_mid)) != 0u) {
            gd->g_state = GS_GROUP_STATE_FREE;
            affected++;
        }
    }
    return affected;
}

/* Forward declaration for internal order insert */
static uint32_t order_insert_internal(
    gs_group_entry_t *gd,
    uint32_t msg_type,
    uint32_t mseq,
    uint32_t bnum,
    uint32_t flags,
    uint32_t sid
);

/* recovery.c: GspComputeState + GspSyncState */
WASM_EXPORT uint32_t gs_recovery_compute_state(uint32_t gid) {
    gs_group_entry_t *gd = lookup_group(gid);
    gs_recovery_entry_t *rs;
    uint32_t i, last_mseq = 0u, has_last = 0u;

    if (!gd || gd->g_rs.active == 0u) {
        return 0u;
    }
    rs = &gd->g_rs;
    rs->skip_sz = 0u;

    for (i = 0u; i < rs->rs_sz; i++) {
        if (rs->rs_list[i].have == 0u) {
            if (rs->skip_sz < GS_MAX_RBLKS) {
                rs->skip_list[rs->skip_sz] = rs->rs_list[i].mseq;
                rs->skip_sz++;
            }
        }
        last_mseq = rs->rs_list[i].mseq;
        has_last = 1u;
    }

    gd->g_global_seq = (has_last != 0u) ? (last_mseq + 1u) : gd->r_mseq;

    /* Insert GS_MSG_TYPE_SKIP entries for missing sequences (GspSyncState) */
    for (i = 0u; i < rs->skip_sz; i++) {
        order_insert_internal(
            gd,
            GS_MSG_TYPE_SKIP,
            rs->skip_list[i],
            0u,
            GS_FLAGS_LAST,
            gd->g_nid
        );
    }

    /* Advance startview, exit recovery, clear newmaster flag */
    gd->g_startview = gd->g_curview;
    gd->g_state &= (uint8_t)(~(GS_GROUP_FLAGS_RECOVERY | GS_GROUP_FLAGS_NEWMASTER));
    rs->active = 0u;
    rs->rs_mset = 0u;

    /* Advance global sequence for the SYNC barrier message */
    gd->g_global_seq++;
    return rs->skip_sz + 1u;
}

WASM_EXPORT uint32_t gs_recovery_get_skip_count(uint32_t gid) {
    gs_group_entry_t *gd = lookup_group(gid);
    if (!gd) {
        return 0u;
    }
    return gd->g_rs.skip_sz;
}

WASM_EXPORT uint32_t gs_recovery_get_skip_seq(uint32_t gid, uint32_t idx) {
    gs_group_entry_t *gd = lookup_group(gid);
    if (!gd || idx >= gd->g_rs.skip_sz) {
        return 0u;
    }
    return gd->g_rs.skip_list[idx];
}

/* recovery.c: GspPhase2NodeDown */
WASM_EXPORT uint32_t gs_recovery_phase2_node_down(uint32_t down_mask) {
    uint32_t i, j, processed = 0u;

    for (i = 0u; i < GS_GROUP_TABLE_SIZE; i++) {
        gs_group_entry_t *gd = &g_groups[i];
        if ((gd->g_state & GS_GROUP_FLAGS_RECOVERY) == 0u) {
            continue;
        }
        /* Mark queued messages from dead members as replied/replayed */
        for (j = 0u; j < gd->r_qcount; j++) {
            gs_q_entry_t *q = &gd->r_queue[j];
            if (q->used != 0u && (down_mask & (1u << q->sid)) != 0u) {
                q->flags |= (uint16_t)GS_FLAGS_REPLY;
                if (q->type != GS_MSG_TYPE_UCAST) {
                    q->flags |= (uint16_t)GS_FLAGS_REPLAY;
                }
            }
        }
        /* Build sequence list from receive queue */
        for (j = 0u; j < gd->r_qcount; j++) {
            gs_q_entry_t *q = &gd->r_queue[j];
            if (q->used != 0u && q->type != GS_MSG_TYPE_UCAST) {
                gs_recovery_add_seq(i, q->mseq, 1u);
            }
        }
        /* Master adds current expected receive sequence */
        if (gd->g_mid == gd->g_nid) {
            gs_recovery_add_seq(i, gd->r_mseq, 0u);
        }
        /* Clear dead nodes from pending send context reply masks */
        for (j = 0u; j < gd->s_wsz && j < GS_DEFAULT_WINDOW_SZ; j++) {
            gs_ctx_entry_t *ctx = &gd->s_ctx[j];
            if (ctx->ctx_id != (uint16_t)GS_CONTEXT_INVALID_ID && ctx->ctx_active != 0u) {
                ctx->ctx_mask &= ~down_mask;
                if (ctx->ctx_mask == 0u) {
                    gd->s_lseq = ctx->ctx_mseq;
                    ctx->ctx_active = 0u;
                }
            }
        }
        /* Clear local node bit from recovery mask */
        gd->g_rs.rs_mset &= ~(1u << gd->g_nid);
        if (gd->g_rs.rs_mset == 0u) {
            gs_recovery_compute_state(i);
        }
        processed++;
    }
    return processed;
}

/* cm.c: gs_nodedown_handler */
WASM_EXPORT uint32_t gs_cm_node_down(uint32_t nodeid) {
    uint32_t i, bit, down_mask;

    if (nodeid < GS_MIN_NODEID || nodeid > GS_MAX_NODEID) {
        return 0u;
    }
    bit = 1u << nodeid;
    if ((g_join_node_mask & bit) == 0u) {
        return 0u;
    }
    if (g_regroup_state == CM_STATE_JOIN) {
        return 0u;
    }

    g_regroup_state = (uint8_t)CM_STATE_DOWN;
    for (i = 0u; i <= GS_MAX_NODEID; i++) {
        g_cluster_node_mask[i] = 1u << g_local_nid;
    }
    g_join_node_mask &= ~bit;
    down_mask = g_node_mask ^ g_join_node_mask;

    if ((g_join_node_mask & (1u << g_quorm_owner_id)) == 0u) {
        g_quorm_owner_id = 0u;
        g_quorm_held = 0u;
    }
    if (g_quorm_owner_id != g_local_nid) {
        gs_quorm_acquire(g_local_nid);
    }

    gs_recovery_phase1_node_down(down_mask);

    if (g_join_node_mask == (1u << g_local_nid)) {
        g_node_mask = g_join_node_mask;
        gs_recovery_phase2_node_down(down_mask);
        g_regroup_state = (uint8_t)CM_STATE_UP;
    }
    return down_mask;
}

/* cm.c: GspMmMsgHandler */
WASM_EXPORT uint32_t gs_cm_mm_msg(uint32_t sid, uint32_t bnum, uint32_t quorm_flag) {
    uint32_t down_mask;

    if (sid < GS_MIN_NODEID || sid > GS_MAX_NODEID) {
        return 0u;
    }
    g_cluster_node_mask[sid] |= bnum;
    g_cluster_node_mask[g_local_nid] |= (1u << sid);

    if (quorm_flag != 0u && quorm_flag <= GS_MAX_NODEID) {
        g_quorm_owner_id = (uint16_t)quorm_flag;
    }

    if (gs_cm_full_connectivity() != 0u) {
        down_mask = g_node_mask ^ g_join_node_mask;
        g_node_mask = g_join_node_mask;
        if (g_regroup_state == CM_STATE_DOWN && down_mask != 0u) {
            gs_recovery_phase2_node_down(down_mask);
        }
        g_regroup_state = (uint8_t)CM_STATE_UP;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t gs_cm_get_state(uint32_t which) {
    switch (which) {
    case 0u: return (uint32_t)g_regroup_state;
    case 1u: return g_node_mask;
    case 2u: return g_join_node_mask;
    case 3u: return (uint32_t)g_quorm_owner_id;
    case 4u: return (uint32_t)g_local_nid;
    case 5u: return (uint32_t)g_quorm_held;
    default: return 0u;
    }
}

/* gs.c: GspAllocateGroup + GspInitGroup */
WASM_EXPORT uint32_t gs_group_create(uint32_t gid, uint32_t master_mid, uint32_t wsz) {
    gs_group_entry_t *gd;
    uint32_t i;

    if (gid >= GS_GROUP_TABLE_SIZE) {
        return 0u;
    }
    if (master_mid < GS_MIN_NODEID || master_mid > GS_MAX_NODEID) {
        return 0u;
    }
    if (wsz == 0u || wsz > GS_DEFAULT_WINDOW_SZ) {
        wsz = GS_DEFAULT_WINDOW_SZ;
    }

    gd = &g_groups[gid];
    zero_bytes((uint8_t *)gd, (uint32_t)sizeof(*gd));
    gd->g_id = gid;
    gd->g_nid = g_local_nid;
    gd->g_mid = (uint16_t)master_mid;
    gd->g_state = GS_GROUP_STATE_FORM;
    gd->g_curview = 1u;
    gd->g_startview = 1u;
    gd->s_wsz = (uint16_t)wsz;
    for (i = 0u; i < GS_DEFAULT_WINDOW_SZ; i++) {
        gd->s_ctx[i].ctx_id = (uint16_t)GS_CONTEXT_INVALID_ID;
    }

    /* Master joins initial member set */
    gd->g_mset = 1u << master_mid;
    gd->g_sz = 1u;
    gd->g_members[0].m_id = (uint16_t)master_mid;
    gd->g_members[0].m_wsz = (uint16_t)wsz;
    gd->g_members[0].m_msz = (uint16_t)(GS_DEFAULT_MAX_MSG_SZ - 1u);
    gd->g_members[0].m_active = 1u;
    return 1u;
}

WASM_EXPORT uint32_t gs_group_close(uint32_t gid) {
    gs_group_entry_t *gd;
    if (gid >= GS_GROUP_TABLE_SIZE) {
        return 0u;
    }
    gd = &g_groups[gid];
    if (gd->g_state == GS_GROUP_STATE_FREE) {
        return 0u;
    }
    gd->g_mset = 0u;
    gd->g_sz = 0u;
    gd->g_state = GS_GROUP_STATE_FREE;
    gd->g_rs.active = 0u;
    return 1u;
}

/* gs.c: GspAddMember */
WASM_EXPORT uint32_t gs_group_add_member(uint32_t gid, uint32_t mid, uint32_t wsz) {
    gs_group_entry_t *gd = lookup_group(gid);
    uint32_t bit;

    if (!gd) {
        return 0u;
    }
    if (mid < GS_MIN_NODEID || mid > GS_MAX_NODEID) {
        return 0u;
    }
    bit = 1u << mid;
    if ((gd->g_mset & bit) != 0u) {
        return 0u;
    }
    if (gd->g_sz >= GS_MAX_GROUP_SZ) {
        return 0u;
    }
    if (wsz == 0u || wsz > GS_DEFAULT_WINDOW_SZ) {
        wsz = GS_DEFAULT_WINDOW_SZ;
    }

    gd->g_members[gd->g_sz].m_id = (uint16_t)mid;
    gd->g_members[gd->g_sz].m_expected_seq = 0u;
    gd->g_members[gd->g_sz].m_wsz = (uint16_t)wsz;
    gd->g_members[gd->g_sz].m_msz = (uint16_t)(GS_DEFAULT_MAX_MSG_SZ - 1u);
    gd->g_members[gd->g_sz].m_active = 1u;
    gd->g_mset |= bit;
    gd->g_sz++;
    gd->g_curview++;
    gd->g_startview = gd->g_curview;
    return 1u;
}

WASM_EXPORT uint32_t gs_group_validate_view(uint32_t gid, uint32_t viewnum) {
    gs_group_entry_t *gd = lookup_group(gid);
    if (!gd) {
        return 0u;
    }
    return validate_view_internal(gd, viewnum);
}

WASM_EXPORT uint32_t gs_group_query(uint32_t gid, uint32_t field) {
    gs_group_entry_t *gd;
    if (gid >= GS_GROUP_TABLE_SIZE) {
        return 0u;
    }
    gd = &g_groups[gid];
    switch (field) {
    case GS_Q_STATE:          return (uint32_t)gd->g_state;
    case GS_Q_CURVIEW:        return (uint32_t)gd->g_curview;
    case GS_Q_STARTVIEW:      return (uint32_t)gd->g_startview;
    case GS_Q_SIZE:           return (uint32_t)gd->g_sz;
    case GS_Q_MASTER_ID:      return (uint32_t)gd->g_mid;
    case GS_Q_MSET:           return gd->g_mset;
    case GS_Q_GLOBAL_SEQ:     return gd->g_global_seq;
    case GS_Q_RECV_MSEQ:      return gd->r_mseq;
    case GS_Q_RECV_BNUM:      return gd->r_bnum;
    case GS_Q_SEND_MSEQ:      return gd->s_mseq;
    case GS_Q_SEND_LSEQ:      return gd->s_lseq;
    case GS_Q_RECV_QCOUNT:    return gd->r_qcount;
    case GS_Q_RECV_DELIVERED: return gd->r_delivered;
    case GS_Q_RECV_DROPPED:   return gd->r_dropped;
    case GS_Q_RS_ACTIVE:      return (uint32_t)gd->g_rs.active;
    case GS_Q_RS_EPOCH:       return (uint32_t)gd->g_rs.rs_epoch;
    case GS_Q_RS_DSET:        return gd->g_rs.rs_dset;
    case GS_Q_RS_MSET:        return gd->g_rs.rs_mset;
    case GS_Q_RS_SZ:          return gd->g_rs.rs_sz;
    default:                  return 0u;
    }
}

/* send.c: GspAllocateSequence */
WASM_EXPORT uint32_t gs_send_alloc_seq(uint32_t gid) {
    gs_group_entry_t *gd = lookup_group(gid);
    uint32_t seq;
    if (!gd) {
        return 0xFFFFFFFFu;
    }
    seq = gd->g_global_seq;
    gd->g_global_seq++;
    gd->s_mseq = seq + 1u;
    gd->s_bnum = 0u;
    return seq;
}

/* send.c: GspOpenContext */
WASM_EXPORT uint32_t gs_send_open_ctx(uint32_t gid, uint32_t flags) {
    gs_group_entry_t *gd = lookup_group(gid);
    uint32_t i;
    if (!gd) {
        return GS_CONTEXT_INVALID_ID;
    }
    for (i = 0u; i < gd->s_wsz && i < GS_DEFAULT_WINDOW_SZ; i++) {
        gs_ctx_entry_t *ctx = &gd->s_ctx[i];
        if (ctx->ctx_id == (uint16_t)GS_CONTEXT_INVALID_ID) {
            ctx->ctx_id = (uint16_t)i;
            ctx->ctx_flags = (uint16_t)(flags & 0xFFFFu);
            ctx->ctx_mseq = gd->s_mseq;
            ctx->ctx_bnum = 0u;
            ctx->ctx_mask = gd->g_mset;
            ctx->ctx_active = 1u;
            ctx->ctx_last_status = 0u;
            gd->s_open_cnt++;
            return i;
        }
    }
    return GS_CONTEXT_INVALID_ID;
}

/* send.c: GspProcessReply + GspCloseContext */
WASM_EXPORT uint32_t gs_send_process_reply(uint32_t gid, uint32_t cid, uint32_t sid) {
    gs_group_entry_t *gd = lookup_group(gid);
    gs_ctx_entry_t *ctx;
    if (!gd || cid >= GS_DEFAULT_WINDOW_SZ) {
        return 0u;
    }
    if (sid < GS_MIN_NODEID || sid > GS_MAX_NODEID) {
        return 0u;
    }
    ctx = &gd->s_ctx[cid];
    if (ctx->ctx_id == (uint16_t)GS_CONTEXT_INVALID_ID || ctx->ctx_active == 0u) {
        return 0u;
    }
    ctx->ctx_mask &= ~(1u << sid);
    if (ctx->ctx_mask == 0u) {
        gd->s_lseq = ctx->ctx_mseq;
        ctx->ctx_active = 0u;
        ctx->ctx_id = (uint16_t)GS_CONTEXT_INVALID_ID;
        if (gd->s_open_cnt > 0u) {
            gd->s_open_cnt--;
        }
        return 2u; /* Completed and closed */
    }
    return 1u; /* Still waiting for other replies */
}

/* receive.c: GspOrderInsert */
static uint32_t order_insert_internal(
    gs_group_entry_t *gd,
    uint32_t msg_type,
    uint32_t mseq,
    uint32_t bnum,
    uint32_t flags,
    uint32_t sid
) {
    uint32_t i, pos;

    /* Drop already-processed sequences */
    if (mseq < gd->r_mseq || (mseq == gd->r_mseq && bnum < gd->r_bnum)) {
        gd->r_dropped++;
        return 0u;
    }

    if (gd->r_qcount >= GS_MAX_RECV_QUEUE) {
        gd->r_dropped++;
        return 0u;
    }

    /* Find sorted insertion position by (mseq, bnum) */
    pos = gd->r_qcount;
    for (i = 0u; i < gd->r_qcount; i++) {
        gs_q_entry_t *q = &gd->r_queue[i];
        if (q->mseq > mseq || (q->mseq == mseq && q->bnum > bnum)) {
            pos = i;
            break;
        }
        if (q->mseq == mseq && q->bnum == bnum) {
            /* Duplicate message */
            gd->r_dropped++;
            return 0u;
        }
    }

    /* Shift tail right */
    for (i = gd->r_qcount; i > pos; i--) {
        gd->r_queue[i].used = gd->r_queue[i - 1u].used;
        gd->r_queue[i].type = gd->r_queue[i - 1u].type;
        gd->r_queue[i].flags = gd->r_queue[i - 1u].flags;
        gd->r_queue[i].viewnum = gd->r_queue[i - 1u].viewnum;
        gd->r_queue[i].sid = gd->r_queue[i - 1u].sid;
        gd->r_queue[i].mseq = gd->r_queue[i - 1u].mseq;
        gd->r_queue[i].bnum = gd->r_queue[i - 1u].bnum;
    }

    gd->r_queue[pos].used = 1u;
    gd->r_queue[pos].type = (uint8_t)(msg_type & 0xFFu);
    gd->r_queue[pos].flags = (uint16_t)(flags | GS_FLAGS_QUEUED);
    gd->r_queue[pos].viewnum = gd->g_curview;
    gd->r_queue[pos].sid = (uint16_t)(sid & 0xFFFFu);
    gd->r_queue[pos].mseq = mseq;
    gd->r_queue[pos].bnum = bnum;
    gd->r_qcount++;
    return 1u;
}

WASM_EXPORT uint32_t gs_recv_enqueue(
    uint32_t gid,
    uint32_t msg_type,
    uint32_t viewnum,
    uint32_t mseq,
    uint32_t bnum,
    uint32_t flags,
    uint32_t sid
) {
    gs_group_entry_t *gd = lookup_group(gid);
    if (!gd) {
        return 0u;
    }
    if (validate_view_internal(gd, viewnum) == 0u) {
        gd->r_dropped++;
        return 0u;
    }
    return order_insert_internal(gd, msg_type, mseq, bnum, flags, sid);
}

/* receive.c: GspDispatch */
WASM_EXPORT uint32_t gs_recv_dispatch(uint32_t gid) {
    gs_group_entry_t *gd = lookup_group(gid);
    uint32_t delivered = 0u, i;

    if (!gd) {
        return 0u;
    }

    while (gd->r_qcount > 0u) {
        gs_q_entry_t *msg = &gd->r_queue[0];
        uint32_t hit = 0u;
        uint32_t flags;

        if (msg->type != GS_MSG_TYPE_UCAST) {
            if (gd->r_mseq == msg->mseq && gd->r_bnum == msg->bnum) {
                hit = 1u;
            }
        } else {
            if (gd->r_mseq >= msg->mseq) {
                hit = 1u;
            }
        }

        if (hit == 0u) {
            break;
        }

        flags = (uint32_t)msg->flags & ~GS_FLAGS_REPLY;
        if (msg->type != GS_MSG_TYPE_SKIP) {
            gd->r_delivered++;
            delivered++;
        }

        /* Advance (r_mseq, r_bnum) per receive.c: GspDispatch */
        if ((flags & GS_FLAGS_CONTINUED) == 0u) {
            if ((flags & GS_FLAGS_LAST) != 0u) {
                gd->r_bnum = 0u;
                gd->r_mseq++;
            } else if ((flags & GS_FLAGS_PTP) == 0u) {
                gd->r_bnum += (1u << 16);
            }
        } else if ((flags & GS_FLAGS_PTP) == 0u) {
            gd->r_bnum++;
        }

        /* Pop head from static queue */
        gd->r_qcount--;
        for (i = 0u; i < gd->r_qcount; i++) {
            gd->r_queue[i].used = gd->r_queue[i + 1u].used;
            gd->r_queue[i].type = gd->r_queue[i + 1u].type;
            gd->r_queue[i].flags = gd->r_queue[i + 1u].flags;
            gd->r_queue[i].viewnum = gd->r_queue[i + 1u].viewnum;
            gd->r_queue[i].sid = gd->r_queue[i + 1u].sid;
            gd->r_queue[i].mseq = gd->r_queue[i + 1u].mseq;
            gd->r_queue[i].bnum = gd->r_queue[i + 1u].bnum;
        }
        gd->r_queue[gd->r_qcount].used = 0u;
    }

    return delivered;
}

/* receive.c: GsMsgTypeToEventId */
WASM_EXPORT uint32_t gs_msg_type_to_event(uint32_t msg_type) {
    if (msg_type == GS_MSG_TYPE_ABORT) {
        return GS_EVENT_ABORT;
    }
    if (msg_type <= GS_MSG_TYPE_SYNC) {
        return (uint32_t)gs_type_to_event_tbl[msg_type];
    }
    return GS_EVENT_INVALID;
}

/* msg.h: gs_msg_hdr_t framing into static wire buffer (36-byte core + 64-byte tag) */
WASM_EXPORT uint32_t gs_msg_hdr_pack(
    uint32_t len,
    uint32_t type,
    uint32_t flags,
    uint32_t viewnum,
    uint32_t mseq,
    uint32_t bnum,
    uint32_t sid,
    uint32_t mid,
    uint32_t gid,
    uint32_t cid
) {
    zero_bytes(g_msg_buf, GS_HDR_WIRE_SIZE);
    write_u16_le(&g_msg_buf[0], len);
    write_u16_le(&g_msg_buf[2], type);
    write_u16_le(&g_msg_buf[4], flags);
    write_u16_le(&g_msg_buf[6], viewnum);
    write_u16_le(&g_msg_buf[8], 0u);     /* h_rlen */
    write_u16_le(&g_msg_buf[10], cid);   /* h_cid */
    write_u32_le(&g_msg_buf[12], gid);   /* h_gid */
    write_u32_le(&g_msg_buf[16], mseq);  /* h_mseq */
    write_u32_le(&g_msg_buf[20], bnum);  /* h_bnum */
    write_u32_le(&g_msg_buf[24], 0u);    /* h_lseq */
    write_u16_le(&g_msg_buf[28], mid);   /* h_mid */
    write_u16_le(&g_msg_buf[30], sid);   /* h_sid */
    g_msg_len_packed = GS_HDR_WIRE_SIZE;
    return GS_HDR_WIRE_SIZE;
}

WASM_EXPORT uint32_t gs_msg_hdr_validate(void) {
    uint32_t len, type, sid, mid, gid;
    if (g_msg_len_packed != GS_HDR_WIRE_SIZE) {
        return 0u;
    }
    len  = read_u16_le(&g_msg_buf[0]);
    type = read_u16_le(&g_msg_buf[2]);
    gid  = read_u32_le(&g_msg_buf[12]);
    mid  = read_u16_le(&g_msg_buf[28]);
    sid  = read_u16_le(&g_msg_buf[30]);

    if (len >= GS_DEFAULT_MAX_MSG_SZ) {
        return 0u;
    }
    if (valid_msg_type(type) == 0u) {
        return 0u;
    }
    if (gid >= GS_GROUP_TABLE_SIZE) {
        return 0u;
    }
    if (sid > GS_MAX_NODEID || mid > GS_MAX_NODEID) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t gs_msg_hdr_get_field(uint32_t field) {
    switch (field) {
    case 0u: return read_u16_le(&g_msg_buf[0]);   /* h_len */
    case 1u: return read_u16_le(&g_msg_buf[2]);   /* h_type */
    case 2u: return read_u16_le(&g_msg_buf[4]);   /* h_flags */
    case 3u: return read_u16_le(&g_msg_buf[6]);   /* h_viewnum */
    case 4u: return read_u16_le(&g_msg_buf[10]);  /* h_cid */
    case 5u: return read_u32_le(&g_msg_buf[12]);  /* h_gid */
    case 6u: return read_u32_le(&g_msg_buf[16]);  /* h_mseq */
    case 7u: return read_u32_le(&g_msg_buf[20]);  /* h_bnum */
    case 8u: return read_u16_le(&g_msg_buf[28]);  /* h_mid */
    case 9u: return read_u16_le(&g_msg_buf[30]);  /* h_sid */
    default: return 0u;
    }
}
