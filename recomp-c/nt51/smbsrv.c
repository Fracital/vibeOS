/*
 * Standalone freestanding C -> WASM port of NT 5.1 SMB Server (srv.sys)
 * block, session, connection, tree-connect, and file control block helpers.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   base/fs/srv/srvblock.h   (BlockType*, BlockState*, pool/header rules)
 *   base/fs/srv/srvtypes.h   (BLOCK_HEADER, SET_BLOCK_TYPE_STATE_SIZE,
 *                             OPLOCK_STATE, DISCONNECT_REASON)
 *   base/fs/srv/blkconn.c    (SrvAllocateConnection, SrvCloseConnection,
 *                             SrvDereferenceConnection)
 *   base/fs/srv/blksess.c    (SrvAllocateSession, SrvCheckAndReferenceSession,
 *                             SrvCloseSession, SrvDereferenceSession)
 *   base/fs/srv/blktree.c    (SrvAllocateTreeConnect, SrvCloseTreeConnect,
 *                             SrvDereferenceTreeConnect)
 *   base/fs/srv/blkfile.c    (SrvAllocateRfcb, SrvCheckAndReferenceRfcb,
 *                             SrvCloseRfcb, SrvDereferenceRfcb)
 *   base/fs/srv/access.c     (LOGON_INFO session flags)
 *   base/fs/srv/open.c       (MapShareAccess / share access validation)
 *
 * Freestanding WASM ABI rules:
 *   - uint32_t exported parameters and returns (no signext i8)
 *   - static state tables (small wasm stack usage, well under 64 KiB)
 *   - explicit loops for zeroing (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define SRV_EXPORT __attribute__((used, visibility("default")))
#else
#define SRV_EXPORT
#endif

/* --- NTSTATUS codes --- */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_INVALID_HANDLE           0xC0000008u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_SHARING_VIOLATION        0xC0000043u
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009Au
#define STATUS_INVALID_DEVICE_STATE     0xC0000184u

/* --- Block types (base/fs/srv/srvblock.h) --- */
#define BlockTypeGarbage                0x00u
#define BlockTypeBuffer                 0x01u
#define BlockTypeConnection             0x02u
#define BlockTypeEndpoint               0x03u
#define BlockTypeLfcb                   0x04u
#define BlockTypeMfcb                   0x05u
#define BlockTypeRfcb                   0x06u
#define BlockTypeSearch                 0x07u
#define BlockTypeSearchCore             0x08u
#define BlockTypeByteRangeLock          0x09u
#define BlockTypeSession                0x0Au
#define BlockTypeShare                  0x0Bu
#define BlockTypeTransaction            0x0Cu
#define BlockTypeTreeConnect            0x0Du
#define BlockTypeWaitForOplockBreak     0x0Eu
#define BlockTypeCommDevice             0x0Fu
#define BlockTypeWorkContextInitial     0x10u
#define BlockTypeWorkContextNormal      0x11u
#define BlockTypeWorkContextRaw         0x12u
#define BlockTypeWorkContextSpecial     0x13u
#define BlockTypeCachedDirectory        0x14u
/* Blocks from 0x15 onward do not carry a BLOCK_HEADER (srvblock.h). */
#define BlockTypeFirstNoHeader          0x15u
#define BlockTypeDataBuffer             0x15u
#define BlockTypeTable                  0x16u
#define BlockTypeNonpagedHeader         0x17u
#define BlockTypePagedConnection        0x18u
#define BlockTypePagedRfcb              0x19u
#define BlockTypeNonpagedMfcb           0x1Au
#define BlockTypeTimer                  0x1Bu
#define BlockTypeAdminCheck             0x1Cu
#define BlockTypeWorkQueue              0x1Du
#define BlockTypeDfs                    0x1Eu
#define BlockTypeLargeReadX             0x1Fu
#define BlockTypeAdapterStatus          0x20u
#define BlockTypeShareRemark            0x21u
#define BlockTypeShareSecurityDescriptor 0x22u
#define BlockTypeVolumeInformation      0x23u
#define BlockTypeFSName                 0x24u
#define BlockTypeNameInfo               0x25u
#define BlockTypeDirectoryInfo          0x26u
#define BlockTypeDirCache               0x27u
#define BlockTypeMisc                   0x28u
#define BlockTypeSnapShot               0x29u
#define BlockTypePersistentState        0x2Au
#define BlockTypePersistentBitMap       0x2Bu
#define BlockTypePersistShareState      0x2Cu
#define BlockTypeMax                    0x2Du

/* --- Block states (base/fs/srv/srvblock.h) --- */
#define BlockStateDead                  0x00u
#define BlockStateInitializing          0x01u
#define BlockStateActive                0x02u
#define BlockStateClosing               0x03u
#define BlockStateMax                   0x04u

/* --- OPLOCK_STATE (base/fs/srv/srvtypes.h) --- */
#define OplockStateNone                 0x00u
#define OplockStateOwnExclusive         0x01u
#define OplockStateOwnBatch             0x02u
#define OplockStateOwnLevelII           0x03u
#define OplockStateOwnServerBatch       0x04u
#define OplockStateMax                  0x05u

/* --- DISCONNECT_REASON (base/fs/srv/srvtypes.h, blkconn.c) --- */
#define DisconnectIdleConnection            0x00u
#define DisconnectEndpointClosing           0x01u
#define DisconnectNewSessionSetupOnConn     0x02u
#define DisconnectTransportIssuedDisconnect 0x03u
#define DisconnectSessionDeleted            0x04u
#define DisconnectBadSMBPacket              0x05u
#define DisconnectSuspectedDOSConnection    0x06u
#define DisconnectAcceptFailedOrCancelled   0x07u
#define DisconnectStaleIPXConnection        0x08u
#define DisconnectReasons                   0x09u

/* --- Session flags derived from LOGON_INFO (base/fs/srv/access.c) --- */
#define SRV_SESS_FLAG_GUEST_LOGON       0x0001u
#define SRV_SESS_FLAG_ENCRYPTED_LOGON   0x0002u
#define SRV_SESS_FLAG_NT_SMBS           0x0004u
#define SRV_SESS_FLAG_NULL_SESSION      0x0008u
#define SRV_SESS_FLAG_IS_ADMIN          0x0010u
#define SRV_SESS_FLAG_VALID_MASK        0x001Fu

/* --- NT access and share access bits (open.c / wdm.h) --- */
#define SRV_FILE_READ_DATA              0x00000001u
#define SRV_FILE_WRITE_DATA             0x00000002u
#define SRV_FILE_APPEND_DATA            0x00000004u
#define SRV_GENERIC_READ                0x80000000u
#define SRV_GENERIC_WRITE               0x40000000u
#define SRV_DELETE                      0x00010000u

#define SRV_FILE_SHARE_READ             0x00000001u
#define SRV_FILE_SHARE_WRITE            0x00000002u
#define SRV_FILE_SHARE_DELETE           0x00000004u
#define SRV_FILE_SHARE_VALID_FLAGS      0x00000007u

/* --- Stats indices for smbsrv_get_stat --- */
#define SRV_STAT_CONN_ALLOCS            0u
#define SRV_STAT_CONN_CLOSES            1u
#define SRV_STAT_CONN_ACTIVE            2u
#define SRV_STAT_SESS_ALLOCS            3u
#define SRV_STAT_SESS_CLOSES            4u
#define SRV_STAT_SESS_ACTIVE            5u
#define SRV_STAT_TREE_ALLOCS            6u
#define SRV_STAT_TREE_CLOSES            7u
#define SRV_STAT_TREE_ACTIVE            8u
#define SRV_STAT_FILE_ALLOCS            9u
#define SRV_STAT_FILE_CLOSES            10u
#define SRV_STAT_FILE_ACTIVE            11u
#define SRV_STAT_SHARING_VIOLATIONS     12u
#define SRV_STAT_REF_FAILURES           13u
#define SRV_STAT_COUNT                  14u

/* --- Pool capacities (static, no heap allocation) --- */
#define SRV_MAX_CONNECTIONS             16u
#define SRV_MAX_SESSIONS                32u
#define SRV_MAX_TREES                   32u
#define SRV_MAX_RFCBS                   64u

#define SRV_INVALID_ID                  0xFFFFFFFFu

/* Matches BLOCK_HEADER layout in base/fs/srv/srvtypes.h */
typedef struct {
    uint32_t type_state_size;
    uint32_t ref_count;
} srv_block_header_t;

typedef struct {
    srv_block_header_t hdr;
    uint32_t used;
    uint32_t disconnect_reason;
    uint32_t smb_dialect;
    uint32_t session_count;
    uint32_t tree_count;
    uint32_t file_count;
} srv_conn_t;

typedef struct {
    srv_block_header_t hdr;
    uint32_t used;
    uint32_t conn_idx;
    uint32_t uid;
    uint32_t logon_in_progress;
    uint32_t flags;
} srv_session_t;

typedef struct {
    srv_block_header_t hdr;
    uint32_t used;
    uint32_t conn_idx;
    uint32_t tid;
    uint32_t share_id;
} srv_tree_t;

typedef struct {
    srv_block_header_t hdr;
    uint32_t used;
    uint32_t conn_idx;
    uint32_t sess_idx;
    uint32_t tree_idx;
    uint32_t fid;
    uint32_t file_key;
    uint32_t desired_access;
    uint32_t share_access;
    uint32_t oplock_state;
} srv_rfcb_t;

static srv_conn_t g_conns[SRV_MAX_CONNECTIONS];
static srv_session_t g_sessions[SRV_MAX_SESSIONS];
static srv_tree_t g_trees[SRV_MAX_TREES];
static srv_rfcb_t g_rfcbs[SRV_MAX_RFCBS];
static uint32_t g_stats[SRV_STAT_COUNT];
static uint32_t g_next_uid = 1u;
static uint32_t g_next_tid = 1u;
static uint32_t g_next_fid = 1u;

/* --- Internal header helpers (srvtypes.h macros) --- */
static uint32_t pack_header(uint32_t type, uint32_t state, uint32_t size) {
    return ((size & 0xFFFFu) << 16) | ((state & 0xFFu) << 8) | (type & 0xFFu);
}

static uint32_t hdr_get_type(uint32_t type_state_size) {
    return type_state_size & 0xFFu;
}

static uint32_t hdr_get_state(uint32_t type_state_size) {
    return (type_state_size >> 8) & 0xFFu;
}

static void hdr_set_state(srv_block_header_t *hdr, uint32_t state) {
    hdr->type_state_size = (hdr->type_state_size & 0xFFFF00FFu) | ((state & 0xFFu) << 8);
}

static uint32_t normalize_access_bits(uint32_t desired_access) {
    uint32_t bits = 0u;
    if ((desired_access & (SRV_FILE_READ_DATA | SRV_GENERIC_READ)) != 0u) {
        bits |= SRV_FILE_SHARE_READ;
    }
    if ((desired_access & (SRV_FILE_WRITE_DATA | SRV_FILE_APPEND_DATA | SRV_GENERIC_WRITE)) != 0u) {
        bits |= SRV_FILE_SHARE_WRITE;
    }
    if ((desired_access & SRV_DELETE) != 0u) {
        bits |= SRV_FILE_SHARE_DELETE;
    }
    return bits;
}

static void zero_conn(srv_conn_t *c) {
    c->hdr.type_state_size = 0u;
    c->hdr.ref_count = 0u;
    c->used = 0u;
    c->disconnect_reason = 0u;
    c->smb_dialect = 0u;
    c->session_count = 0u;
    c->tree_count = 0u;
    c->file_count = 0u;
}

static void zero_session(srv_session_t *s) {
    s->hdr.type_state_size = 0u;
    s->hdr.ref_count = 0u;
    s->used = 0u;
    s->conn_idx = SRV_INVALID_ID;
    s->uid = 0u;
    s->logon_in_progress = 0u;
    s->flags = 0u;
}

static void zero_tree(srv_tree_t *t) {
    t->hdr.type_state_size = 0u;
    t->hdr.ref_count = 0u;
    t->used = 0u;
    t->conn_idx = SRV_INVALID_ID;
    t->tid = 0u;
    t->share_id = 0u;
}

static void zero_rfcb(srv_rfcb_t *r) {
    r->hdr.type_state_size = 0u;
    r->hdr.ref_count = 0u;
    r->used = 0u;
    r->conn_idx = SRV_INVALID_ID;
    r->sess_idx = SRV_INVALID_ID;
    r->tree_idx = SRV_INVALID_ID;
    r->fid = 0u;
    r->file_key = 0u;
    r->desired_access = 0u;
    r->share_access = 0u;
    r->oplock_state = OplockStateNone;
}

static void close_rfcb_internal(uint32_t idx);
static void deref_rfcb_internal(uint32_t idx);
static void close_session_internal(uint32_t idx);
static void deref_session_internal(uint32_t idx);
static void close_tree_internal(uint32_t idx);
static void deref_tree_internal(uint32_t idx);

/* --- Block header/state validators --- */

SRV_EXPORT uint32_t smbsrv_is_valid_block_type(uint32_t block_type) {
    return (block_type > BlockTypeGarbage && block_type < BlockTypeMax) ? 1u : 0u;
}

SRV_EXPORT uint32_t smbsrv_block_has_header(uint32_t block_type) {
    return (block_type > BlockTypeGarbage && block_type < BlockTypeFirstNoHeader) ? 1u : 0u;
}

SRV_EXPORT uint32_t smbsrv_is_valid_block_state(uint32_t block_state) {
    return (block_state < BlockStateMax) ? 1u : 0u;
}

SRV_EXPORT uint32_t smbsrv_is_valid_disconnect_reason(uint32_t reason) {
    return (reason < DisconnectReasons) ? 1u : 0u;
}

SRV_EXPORT uint32_t smbsrv_pack_block_header(uint32_t block_type, uint32_t block_state, uint32_t block_size) {
    return pack_header(block_type, block_state, block_size);
}

SRV_EXPORT uint32_t smbsrv_unpack_block_type(uint32_t type_state_size) {
    return hdr_get_type(type_state_size);
}

SRV_EXPORT uint32_t smbsrv_unpack_block_state(uint32_t type_state_size) {
    return hdr_get_state(type_state_size);
}

SRV_EXPORT uint32_t smbsrv_unpack_block_size(uint32_t type_state_size) {
    return (type_state_size >> 16) & 0xFFFFu;
}

/* --- Share access conflict check (base/fs/srv/open.c, IoCheckShareAccess rules) --- */

SRV_EXPORT uint32_t smbsrv_check_share_access_pair(
    uint32_t existing_desired,
    uint32_t existing_share,
    uint32_t new_desired,
    uint32_t new_share
) {
    uint32_t existing_bits = normalize_access_bits(existing_desired);
    uint32_t new_bits = normalize_access_bits(new_desired);
    uint32_t ex_share = existing_share & SRV_FILE_SHARE_VALID_FLAGS;
    uint32_t nw_share = new_share & SRV_FILE_SHARE_VALID_FLAGS;

    if ((new_bits & ~ex_share) != 0u) {
        return STATUS_SHARING_VIOLATION;
    }
    if ((existing_bits & ~nw_share) != 0u) {
        return STATUS_SHARING_VIOLATION;
    }
    return STATUS_SUCCESS;
}

/* --- Reset all static pools and statistics --- */

SRV_EXPORT void smbsrv_reset(void) {
    uint32_t i;
    for (i = 0u; i < SRV_MAX_CONNECTIONS; i++) {
        zero_conn(&g_conns[i]);
    }
    for (i = 0u; i < SRV_MAX_SESSIONS; i++) {
        zero_session(&g_sessions[i]);
    }
    for (i = 0u; i < SRV_MAX_TREES; i++) {
        zero_tree(&g_trees[i]);
    }
    for (i = 0u; i < SRV_MAX_RFCBS; i++) {
        zero_rfcb(&g_rfcbs[i]);
    }
    for (i = 0u; i < SRV_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    g_next_uid = 1u;
    g_next_tid = 1u;
    g_next_fid = 1u;
}

/* --- Connection block lifecycle (base/fs/srv/blkconn.c) --- */

SRV_EXPORT uint32_t smbsrv_conn_alloc(void) {
    uint32_t i;
    for (i = 0u; i < SRV_MAX_CONNECTIONS; i++) {
        if (!g_conns[i].used) {
            zero_conn(&g_conns[i]);
            g_conns[i].used = 1u;
            /* SrvAllocateConnection initializes state to BlockStateInitializing, refcount 2. */
            g_conns[i].hdr.type_state_size = pack_header(BlockTypeConnection, BlockStateInitializing, sizeof(srv_conn_t));
            g_conns[i].hdr.ref_count = 2u;
            g_conns[i].smb_dialect = 0xFFFFFFFFu; /* SmbDialectIllegal */
            g_stats[SRV_STAT_CONN_ALLOCS]++;
            g_stats[SRV_STAT_CONN_ACTIVE]++;
            return i;
        }
    }
    return SRV_INVALID_ID;
}

SRV_EXPORT uint32_t smbsrv_conn_activate(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (hdr_get_state(g_conns[conn_idx].hdr.type_state_size) != BlockStateInitializing) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    hdr_set_state(&g_conns[conn_idx].hdr, BlockStateActive);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_conn_check_and_ref(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    if (hdr_get_state(g_conns[conn_idx].hdr.type_state_size) != BlockStateActive) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    g_conns[conn_idx].hdr.ref_count++;
    return 1u;
}

static void deref_conn_internal(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return;
    }
    if (g_conns[conn_idx].hdr.ref_count > 0u) {
        g_conns[conn_idx].hdr.ref_count--;
    }
    if (g_conns[conn_idx].hdr.ref_count == 0u) {
        hdr_set_state(&g_conns[conn_idx].hdr, BlockStateDead);
        g_conns[conn_idx].used = 0u;
        if (g_stats[SRV_STAT_CONN_ACTIVE] > 0u) {
            g_stats[SRV_STAT_CONN_ACTIVE]--;
        }
    }
}

SRV_EXPORT uint32_t smbsrv_conn_deref(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    deref_conn_internal(conn_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_conn_close(uint32_t conn_idx, uint32_t disconnect_reason) {
    uint32_t i;
    uint32_t state;
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (disconnect_reason >= DisconnectReasons) {
        return STATUS_INVALID_PARAMETER;
    }
    state = hdr_get_state(g_conns[conn_idx].hdr.type_state_size);
    if (state == BlockStateClosing || state == BlockStateDead) {
        return STATUS_SUCCESS;
    }
    g_conns[conn_idx].disconnect_reason = disconnect_reason;
    hdr_set_state(&g_conns[conn_idx].hdr, BlockStateClosing);
    g_stats[SRV_STAT_CONN_CLOSES]++;

    /* Cascade close to RFCBs, sessions, and tree connects owned by this connection. */
    for (i = 0u; i < SRV_MAX_RFCBS; i++) {
        if (g_rfcbs[i].used && g_rfcbs[i].conn_idx == conn_idx) {
            close_rfcb_internal(i);
        }
    }
    for (i = 0u; i < SRV_MAX_SESSIONS; i++) {
        if (g_sessions[i].used && g_sessions[i].conn_idx == conn_idx) {
            close_session_internal(i);
        }
    }
    for (i = 0u; i < SRV_MAX_TREES; i++) {
        if (g_trees[i].used && g_trees[i].conn_idx == conn_idx) {
            close_tree_internal(i);
        }
    }

    /* Release the active-status reference. */
    deref_conn_internal(conn_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_conn_set_dialect(uint32_t conn_idx, uint32_t dialect) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    g_conns[conn_idx].smb_dialect = dialect;
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_conn_get_dialect(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return 0xFFFFFFFFu;
    }
    return g_conns[conn_idx].smb_dialect;
}

SRV_EXPORT uint32_t smbsrv_conn_get_state(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return BlockStateDead;
    }
    return hdr_get_state(g_conns[conn_idx].hdr.type_state_size);
}

SRV_EXPORT uint32_t smbsrv_conn_get_refcount(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return 0u;
    }
    return g_conns[conn_idx].hdr.ref_count;
}

SRV_EXPORT uint32_t smbsrv_conn_get_disconnect_reason(uint32_t conn_idx) {
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return DisconnectReasons;
    }
    return g_conns[conn_idx].disconnect_reason;
}

/* --- Session block lifecycle (base/fs/srv/blksess.c, access.c) --- */

SRV_EXPORT uint32_t smbsrv_sess_alloc(uint32_t conn_idx) {
    uint32_t i;
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return SRV_INVALID_ID;
    }
    if (hdr_get_state(g_conns[conn_idx].hdr.type_state_size) != BlockStateActive) {
        return SRV_INVALID_ID;
    }
    for (i = 0u; i < SRV_MAX_SESSIONS; i++) {
        if (!g_sessions[i].used) {
            zero_session(&g_sessions[i]);
            g_sessions[i].used = 1u;
            g_sessions[i].conn_idx = conn_idx;
            g_sessions[i].uid = g_next_uid++;
            /* SrvAllocateSession initializes state to BlockStateActive, refcount 2. */
            g_sessions[i].hdr.type_state_size = pack_header(BlockTypeSession, BlockStateActive, sizeof(srv_session_t));
            g_sessions[i].hdr.ref_count = 2u;
            g_conns[conn_idx].session_count++;
            g_stats[SRV_STAT_SESS_ALLOCS]++;
            g_stats[SRV_STAT_SESS_ACTIVE]++;
            return i;
        }
    }
    return SRV_INVALID_ID;
}

SRV_EXPORT uint32_t smbsrv_sess_set_logon_in_progress(uint32_t sess_idx, uint32_t in_progress) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    g_sessions[sess_idx].logon_in_progress = in_progress ? 1u : 0u;
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_sess_set_flags(uint32_t sess_idx, uint32_t flags) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    g_sessions[sess_idx].flags = flags & SRV_SESS_FLAG_VALID_MASK;
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_sess_get_flags(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return 0u;
    }
    return g_sessions[sess_idx].flags;
}

SRV_EXPORT uint32_t smbsrv_sess_check_and_ref(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    /* Matches SrvCheckAndReferenceSession in blksess.c */
    if (g_sessions[sess_idx].logon_in_progress != 0u) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    if (hdr_get_state(g_sessions[sess_idx].hdr.type_state_size) != BlockStateActive) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    g_sessions[sess_idx].hdr.ref_count++;
    return 1u;
}

static void deref_session_internal(uint32_t sess_idx) {
    uint32_t conn_idx;
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return;
    }
    if (g_sessions[sess_idx].hdr.ref_count > 0u) {
        g_sessions[sess_idx].hdr.ref_count--;
    }
    if (g_sessions[sess_idx].hdr.ref_count == 0u) {
        conn_idx = g_sessions[sess_idx].conn_idx;
        hdr_set_state(&g_sessions[sess_idx].hdr, BlockStateDead);
        g_sessions[sess_idx].used = 0u;
        if (conn_idx < SRV_MAX_CONNECTIONS && g_conns[conn_idx].session_count > 0u) {
            g_conns[conn_idx].session_count--;
        }
        if (g_stats[SRV_STAT_SESS_ACTIVE] > 0u) {
            g_stats[SRV_STAT_SESS_ACTIVE]--;
        }
    }
}

static void close_session_internal(uint32_t sess_idx) {
    uint32_t i;
    uint32_t state;
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return;
    }
    state = hdr_get_state(g_sessions[sess_idx].hdr.type_state_size);
    if (state == BlockStateClosing || state == BlockStateDead) {
        return;
    }
    hdr_set_state(&g_sessions[sess_idx].hdr, BlockStateClosing);
    g_stats[SRV_STAT_SESS_CLOSES]++;

    for (i = 0u; i < SRV_MAX_RFCBS; i++) {
        if (g_rfcbs[i].used && g_rfcbs[i].sess_idx == sess_idx) {
            close_rfcb_internal(i);
        }
    }

    deref_session_internal(sess_idx);
}

SRV_EXPORT uint32_t smbsrv_sess_deref(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    deref_session_internal(sess_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_sess_close(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    close_session_internal(sess_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_sess_get_state(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return BlockStateDead;
    }
    return hdr_get_state(g_sessions[sess_idx].hdr.type_state_size);
}

SRV_EXPORT uint32_t smbsrv_sess_get_refcount(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return 0u;
    }
    return g_sessions[sess_idx].hdr.ref_count;
}

SRV_EXPORT uint32_t smbsrv_sess_get_conn(uint32_t sess_idx) {
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used) {
        return SRV_INVALID_ID;
    }
    return g_sessions[sess_idx].conn_idx;
}

/* --- Tree connect block lifecycle (base/fs/srv/blktree.c) --- */

SRV_EXPORT uint32_t smbsrv_tree_alloc(uint32_t conn_idx, uint32_t share_id) {
    uint32_t i;
    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used) {
        return SRV_INVALID_ID;
    }
    if (hdr_get_state(g_conns[conn_idx].hdr.type_state_size) != BlockStateActive) {
        return SRV_INVALID_ID;
    }
    for (i = 0u; i < SRV_MAX_TREES; i++) {
        if (!g_trees[i].used) {
            zero_tree(&g_trees[i]);
            g_trees[i].used = 1u;
            g_trees[i].conn_idx = conn_idx;
            g_trees[i].tid = g_next_tid++;
            g_trees[i].share_id = share_id;
            g_trees[i].hdr.type_state_size = pack_header(BlockTypeTreeConnect, BlockStateActive, sizeof(srv_tree_t));
            g_trees[i].hdr.ref_count = 2u;
            g_conns[conn_idx].tree_count++;
            g_stats[SRV_STAT_TREE_ALLOCS]++;
            g_stats[SRV_STAT_TREE_ACTIVE]++;
            return i;
        }
    }
    return SRV_INVALID_ID;
}

SRV_EXPORT uint32_t smbsrv_tree_check_and_ref(uint32_t tree_idx) {
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    if (hdr_get_state(g_trees[tree_idx].hdr.type_state_size) != BlockStateActive) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    g_trees[tree_idx].hdr.ref_count++;
    return 1u;
}

static void deref_tree_internal(uint32_t tree_idx) {
    uint32_t conn_idx;
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return;
    }
    if (g_trees[tree_idx].hdr.ref_count > 0u) {
        g_trees[tree_idx].hdr.ref_count--;
    }
    if (g_trees[tree_idx].hdr.ref_count == 0u) {
        conn_idx = g_trees[tree_idx].conn_idx;
        hdr_set_state(&g_trees[tree_idx].hdr, BlockStateDead);
        g_trees[tree_idx].used = 0u;
        if (conn_idx < SRV_MAX_CONNECTIONS && g_conns[conn_idx].tree_count > 0u) {
            g_conns[conn_idx].tree_count--;
        }
        if (g_stats[SRV_STAT_TREE_ACTIVE] > 0u) {
            g_stats[SRV_STAT_TREE_ACTIVE]--;
        }
    }
}

static void close_tree_internal(uint32_t tree_idx) {
    uint32_t i;
    uint32_t state;
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return;
    }
    state = hdr_get_state(g_trees[tree_idx].hdr.type_state_size);
    if (state == BlockStateClosing || state == BlockStateDead) {
        return;
    }
    hdr_set_state(&g_trees[tree_idx].hdr, BlockStateClosing);
    g_stats[SRV_STAT_TREE_CLOSES]++;

    for (i = 0u; i < SRV_MAX_RFCBS; i++) {
        if (g_rfcbs[i].used && g_rfcbs[i].tree_idx == tree_idx) {
            close_rfcb_internal(i);
        }
    }

    deref_tree_internal(tree_idx);
}

SRV_EXPORT uint32_t smbsrv_tree_deref(uint32_t tree_idx) {
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    deref_tree_internal(tree_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_tree_close(uint32_t tree_idx) {
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    close_tree_internal(tree_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_tree_get_state(uint32_t tree_idx) {
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return BlockStateDead;
    }
    return hdr_get_state(g_trees[tree_idx].hdr.type_state_size);
}

SRV_EXPORT uint32_t smbsrv_tree_get_refcount(uint32_t tree_idx) {
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used) {
        return 0u;
    }
    return g_trees[tree_idx].hdr.ref_count;
}

/* --- Remote File Control Block (RFCB) lifecycle (base/fs/srv/blkfile.c) --- */

SRV_EXPORT uint32_t smbsrv_file_open(
    uint32_t conn_idx,
    uint32_t sess_idx,
    uint32_t tree_idx,
    uint32_t file_key,
    uint32_t desired_access,
    uint32_t share_access
) {
    uint32_t i;
    uint32_t free_idx = SRV_INVALID_ID;
    uint32_t st;

    if (conn_idx >= SRV_MAX_CONNECTIONS || !g_conns[conn_idx].used ||
        hdr_get_state(g_conns[conn_idx].hdr.type_state_size) != BlockStateActive) {
        return SRV_INVALID_ID;
    }
    if (sess_idx >= SRV_MAX_SESSIONS || !g_sessions[sess_idx].used ||
        g_sessions[sess_idx].conn_idx != conn_idx ||
        hdr_get_state(g_sessions[sess_idx].hdr.type_state_size) != BlockStateActive) {
        return SRV_INVALID_ID;
    }
    if (tree_idx >= SRV_MAX_TREES || !g_trees[tree_idx].used ||
        g_trees[tree_idx].conn_idx != conn_idx ||
        hdr_get_state(g_trees[tree_idx].hdr.type_state_size) != BlockStateActive) {
        return SRV_INVALID_ID;
    }

    for (i = 0u; i < SRV_MAX_RFCBS; i++) {
        if (g_rfcbs[i].used &&
            hdr_get_state(g_rfcbs[i].hdr.type_state_size) == BlockStateActive &&
            g_rfcbs[i].file_key == file_key) {
            st = smbsrv_check_share_access_pair(
                g_rfcbs[i].desired_access,
                g_rfcbs[i].share_access,
                desired_access,
                share_access
            );
            if (st != STATUS_SUCCESS) {
                g_stats[SRV_STAT_SHARING_VIOLATIONS]++;
                return SRV_INVALID_ID;
            }
        } else if (!g_rfcbs[i].used && free_idx == SRV_INVALID_ID) {
            free_idx = i;
        }
    }

    if (free_idx == SRV_INVALID_ID) {
        return SRV_INVALID_ID;
    }

    zero_rfcb(&g_rfcbs[free_idx]);
    g_rfcbs[free_idx].used = 1u;
    g_rfcbs[free_idx].conn_idx = conn_idx;
    g_rfcbs[free_idx].sess_idx = sess_idx;
    g_rfcbs[free_idx].tree_idx = tree_idx;
    g_rfcbs[free_idx].fid = g_next_fid++;
    g_rfcbs[free_idx].file_key = file_key;
    g_rfcbs[free_idx].desired_access = desired_access;
    g_rfcbs[free_idx].share_access = share_access & SRV_FILE_SHARE_VALID_FLAGS;
    g_rfcbs[free_idx].oplock_state = OplockStateNone;
    g_rfcbs[free_idx].hdr.type_state_size = pack_header(BlockTypeRfcb, BlockStateActive, sizeof(srv_rfcb_t));
    g_rfcbs[free_idx].hdr.ref_count = 2u;
    g_conns[conn_idx].file_count++;
    g_stats[SRV_STAT_FILE_ALLOCS]++;
    g_stats[SRV_STAT_FILE_ACTIVE]++;
    return free_idx;
}

SRV_EXPORT uint32_t smbsrv_file_check_and_ref(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    if (hdr_get_state(g_rfcbs[file_idx].hdr.type_state_size) != BlockStateActive) {
        g_stats[SRV_STAT_REF_FAILURES]++;
        return 0u;
    }
    g_rfcbs[file_idx].hdr.ref_count++;
    return 1u;
}

static void deref_rfcb_internal(uint32_t file_idx) {
    uint32_t conn_idx;
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return;
    }
    if (g_rfcbs[file_idx].hdr.ref_count > 0u) {
        g_rfcbs[file_idx].hdr.ref_count--;
    }
    if (g_rfcbs[file_idx].hdr.ref_count == 0u) {
        conn_idx = g_rfcbs[file_idx].conn_idx;
        hdr_set_state(&g_rfcbs[file_idx].hdr, BlockStateDead);
        g_rfcbs[file_idx].used = 0u;
        if (conn_idx < SRV_MAX_CONNECTIONS && g_conns[conn_idx].file_count > 0u) {
            g_conns[conn_idx].file_count--;
        }
        if (g_stats[SRV_STAT_FILE_ACTIVE] > 0u) {
            g_stats[SRV_STAT_FILE_ACTIVE]--;
        }
    }
}

static void close_rfcb_internal(uint32_t file_idx) {
    uint32_t state;
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return;
    }
    state = hdr_get_state(g_rfcbs[file_idx].hdr.type_state_size);
    if (state == BlockStateClosing || state == BlockStateDead) {
        return;
    }
    hdr_set_state(&g_rfcbs[file_idx].hdr, BlockStateClosing);
    g_stats[SRV_STAT_FILE_CLOSES]++;
    deref_rfcb_internal(file_idx);
}

SRV_EXPORT uint32_t smbsrv_file_deref(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    deref_rfcb_internal(file_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_file_close(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    close_rfcb_internal(file_idx);
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_file_get_state(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return BlockStateDead;
    }
    return hdr_get_state(g_rfcbs[file_idx].hdr.type_state_size);
}

SRV_EXPORT uint32_t smbsrv_file_get_refcount(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return 0u;
    }
    return g_rfcbs[file_idx].hdr.ref_count;
}

SRV_EXPORT uint32_t smbsrv_file_set_oplock(uint32_t file_idx, uint32_t oplock_state) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (oplock_state >= OplockStateMax) {
        return STATUS_INVALID_PARAMETER;
    }
    g_rfcbs[file_idx].oplock_state = oplock_state;
    return STATUS_SUCCESS;
}

SRV_EXPORT uint32_t smbsrv_file_get_oplock(uint32_t file_idx) {
    if (file_idx >= SRV_MAX_RFCBS || !g_rfcbs[file_idx].used) {
        return OplockStateNone;
    }
    return g_rfcbs[file_idx].oplock_state;
}

/* --- Statistics --- */

SRV_EXPORT uint32_t smbsrv_get_stat(uint32_t stat_id) {
    if (stat_id >= SRV_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}
