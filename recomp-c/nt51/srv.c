/*
 * NT 5.1 (Windows XP SP1) SMB1 Server Driver (srv.sys / base/fs/srv)
 * session/tree/file/oplock state machine and share access helpers
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/srv/srvblock.h: BlockStateDead (0x00), BlockStateInitializing (0x01),
 *                             BlockStateActive (0x02), BlockStateClosing (0x03),
 *                             BlockStateMax (0x04), BlockTypeSession (0x0A),
 *                             BlockTypeShare (0x0B), BlockTypeTreeConnect (0x0D),
 *                             BlockTypeRfcb (0x06), BlockTypeConnection (0x02),
 *                             BlockTypeWaitForOplockBreak (0x0E)
 *   - base/fs/srv/srvtypes.h: OPLOCK_TYPE (OplockTypeNone, OplockTypeBatch,
 *                             OplockTypeExclusive, OplockTypeShareRead,
 *                             OplockTypeServerBatch), OPLOCK_STATE
 *                             (OplockStateNone, OplockStateOwnExclusive,
 *                             OplockStateOwnBatch, OplockStateOwnLevelII,
 *                             OplockStateOwnServerBatch), WAIT_STATE,
 *                             DISCONNECT_REASON
 *   - base/fs/srv/blksess.c:  SrvAllocateSession (ReferenceCount = 2),
 *                             SrvCheckAndReferenceSession, SrvCloseSession
 *   - base/fs/srv/blktree.c:  SrvAllocateTreeConnect (ReferenceCount = 2),
 *                             SrvCheckAndReferenceTreeConnect,
 *                             SrvCloseTreeConnect (closes RFCBs on tree)
 *   - base/fs/srv/blkfile.c:  RFCB allocation, oplock request validation
 *   - base/fs/srv/oplock.c:   Oplock state transitions and break handling
 *   - base/fs/srv/scavengr.c: SrvAutodisconnectTimeout (0 disables autodisconnect),
 *                             SrvMaxUsers enforcement
 *   - base/fs/srv/svcshare.c: STYPE_* stripping and validation
 *   - public/sdk/inc/lmshare.h: STYPE_DISKTREE (0), STYPE_PRINTQ (1),
 *                             STYPE_DEVICE (2), STYPE_IPC (3),
 *                             STYPE_TEMPORARY (0x40000000),
 *                             STYPE_SPECIAL (0x80000000)
 *   - public/sdk/inc/lmaccess.h: ACCESS_READ (0x01), ACCESS_WRITE (0x02),
 *                             ACCESS_CREATE (0x04), ACCESS_EXEC (0x08),
 *                             ACCESS_DELETE (0x10), ACCESS_ATRIB (0x20),
 *                             ACCESS_PERM (0x40), ACCESS_ALL (0x7F)
 *   - public/sdk/inc/winnt.h: FILE_READ_DATA (0x0001), FILE_WRITE_DATA (0x0002),
 *                             FILE_APPEND_DATA (0x0004), FILE_EXECUTE (0x0020),
 *                             DELETE (0x00010000), FILE_SHARE_READ (0x0001),
 *                             FILE_SHARE_WRITE (0x0002), FILE_SHARE_DELETE (0x0004)
 *
 * ABI rules:
 *   - Zero imports, static tables, no heap, no memcpy/memset/__multi3.
 *   - All exported parameters use uint8_t or uint32_t to avoid wasm32 signext.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_INVALID_HANDLE         0xC0000008U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_ACCESS_DENIED          0xC0000022U
#define STATUS_SHARING_VIOLATION      0xC0000043U
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU
#define STATUS_TOO_MANY_SESSIONS      0xC00000CEU
#define STATUS_OPLOCK_NOT_GRANTED     0xC00000E2U

/* ---- Server block states (base/fs/srv/srvblock.h) ---- */

#define BLOCK_STATE_DEAD              0x00U
#define BLOCK_STATE_INITIALIZING      0x01U
#define BLOCK_STATE_ACTIVE            0x02U
#define BLOCK_STATE_CLOSING           0x03U
#define BLOCK_STATE_MAX               0x04U

/* ---- Server block types (base/fs/srv/srvblock.h) ---- */

#define BLOCK_TYPE_CONNECTION         0x02U
#define BLOCK_TYPE_RFCB               0x06U
#define BLOCK_TYPE_SESSION            0x0AU
#define BLOCK_TYPE_SHARE              0x0BU
#define BLOCK_TYPE_TREE_CONNECT       0x0DU
#define BLOCK_TYPE_WAIT_OPLOCK_BREAK  0x0EU

/* ---- Share access and desired access masks (public/sdk/inc/winnt.h) ---- */

#define FILE_READ_DATA                0x00000001U
#define FILE_WRITE_DATA               0x00000002U
#define FILE_APPEND_DATA              0x00000004U
#define FILE_EXECUTE                  0x00000020U
#define FILE_DELETE_CHILD             0x00000040U
#define FILE_DELETE                   0x00010000U

#define FILE_SHARE_READ               0x00000001U
#define FILE_SHARE_WRITE              0x00000002U
#define FILE_SHARE_DELETE             0x00000004U

#define ACCESS_CHECK_READ_MASK        (FILE_READ_DATA | FILE_EXECUTE)
#define ACCESS_CHECK_WRITE_MASK       (FILE_WRITE_DATA | FILE_APPEND_DATA)
#define ACCESS_CHECK_DELETE_MASK      (FILE_DELETE)

/* ---- Oplock levels/states (base/fs/srv/srvtypes.h, oplock.c) ---- */

#define OPLOCK_TYPE_NONE              0x00U
#define OPLOCK_TYPE_EXCLUSIVE         0x01U
#define OPLOCK_TYPE_BATCH             0x02U
#define OPLOCK_TYPE_FILTER            0x03U
#define OPLOCK_TYPE_LEVEL_II          0x04U
#define OPLOCK_TYPE_MAX               0x05U

/* Oplock break trigger operations */
#define OPLOCK_OP_READ                0x00U
#define OPLOCK_OP_WRITE               0x01U
#define OPLOCK_OP_OPEN_READ           0x02U
#define OPLOCK_OP_OPEN_WRITE          0x03U
#define OPLOCK_OP_DELETE              0x04U
#define OPLOCK_OP_SET_INFO            0x05U
#define OPLOCK_OP_CLOSE               0x06U

/* Oplock break actions */
#define OPLOCK_BREAK_NONE             0x00U
#define OPLOCK_BREAK_TO_LEVEL_II      0x01U
#define OPLOCK_BREAK_TO_NONE          0x02U
#define OPLOCK_BREAK_DEFER_ACK        0x03U

/* ---- SMB share types (public/sdk/inc/lmshare.h) ---- */

#define STYPE_DISKTREE                0x00000000U
#define STYPE_PRINTQ                  0x00000001U
#define STYPE_DEVICE                  0x00000002U
#define STYPE_IPC                     0x00000003U
#define STYPE_BASE_MASK               0x00000003U
#define STYPE_TEMPORARY               0x40000000U
#define STYPE_SPECIAL                 0x80000000U

/* ---- LANMAN share permission bits (public/sdk/inc/lmaccess.h) ---- */

#define SHARE_ACCESS_READ             0x00000001U
#define SHARE_ACCESS_WRITE            0x00000002U
#define SHARE_ACCESS_CREATE           0x00000004U
#define SHARE_ACCESS_EXEC             0x00000008U
#define SHARE_ACCESS_DELETE           0x00000010U
#define SHARE_ACCESS_ATRIB            0x00000020U
#define SHARE_ACCESS_PERM             0x00000040U
#define SHARE_ACCESS_ALL              0x0000007FU

#define SHARE_PERM_LEVEL_NONE         0x00U
#define SHARE_PERM_LEVEL_READ         0x01U
#define SHARE_PERM_LEVEL_CHANGE       0x02U
#define SHARE_PERM_LEVEL_FULL         0x03U

#define SHARE_PERM_MASK_READ          (SHARE_ACCESS_READ | SHARE_ACCESS_EXEC)
#define SHARE_PERM_MASK_CHANGE        (SHARE_ACCESS_READ | SHARE_ACCESS_WRITE | \
                                       SHARE_ACCESS_CREATE | SHARE_ACCESS_EXEC | \
                                       SHARE_ACCESS_DELETE | SHARE_ACCESS_ATRIB)
#define SHARE_PERM_MASK_FULL          SHARE_ACCESS_ALL

/* ---- Session flags ---- */

#define SESS_FLAG_GUEST               0x00000001U
#define SESS_FLAG_ADMIN               0x00000002U
#define SESS_FLAG_LOGON_PENDING       0x00000004U

/* ---- Table capacities (static, zero-heap) ---- */

#define SRV_MAX_SESSIONS              64U
#define SRV_MAX_TREES                 64U
#define SRV_MAX_FILES                 128U

#define SRV_DEFAULT_MAX_USERS         10U
#define SRV_DEFAULT_AUTODISCONNECT_S  900U /* 15 minutes; 0 disables (scavengr.c:2641) */

typedef struct {
    uint32_t state;
    uint32_t ref_count;
    uint32_t user_id;
    uint32_t flags;
    uint32_t start_time;
    uint32_t last_use_time;
    uint32_t open_tree_count;
    uint32_t open_file_count;
    uint8_t  logon_in_progress;
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  pad2;
} SRV_SESSION;

typedef struct {
    uint32_t state;
    uint32_t ref_count;
    uint32_t owner_uid;
    uint32_t share_type;
    uint32_t permissions;
    uint32_t start_time;
    uint32_t open_file_count;
} SRV_TREE;

typedef struct {
    uint32_t state;
    uint32_t ref_count;
    uint32_t owner_tid;
    uint32_t owner_uid;
    uint32_t file_key;
    uint32_t desired_access;
    uint32_t share_access;
    uint32_t oplock_state;
    uint32_t open_time;
} SRV_FILE;

static SRV_SESSION g_sessions[SRV_MAX_SESSIONS];
static SRV_TREE    g_trees[SRV_MAX_TREES];
static SRV_FILE    g_files[SRV_MAX_FILES];

static uint32_t g_max_users = SRV_DEFAULT_MAX_USERS;
static uint32_t g_autodisconnect_sec = SRV_DEFAULT_AUTODISCONNECT_S;
static uint32_t g_last_status = STATUS_SUCCESS;

/* Avoid clang lowering loops to memset/memcpy imports. */
static void zero_bytes(volatile uint8_t *dst, uint32_t len) {
    uint32_t i = 0;
    while (i < len) {
        dst[i] = 0;
        i++;
    }
}

static uint32_t uid_to_idx(uint32_t uid) {
    if (uid == 0U || uid > SRV_MAX_SESSIONS) {
        return SRV_MAX_SESSIONS;
    }
    return uid - 1U;
}

static uint32_t tid_to_idx(uint32_t tid) {
    if (tid == 0U || tid > SRV_MAX_TREES) {
        return SRV_MAX_TREES;
    }
    return tid - 1U;
}

static uint32_t fid_to_idx(uint32_t fid) {
    if (fid == 0U || fid > SRV_MAX_FILES) {
        return SRV_MAX_FILES;
    }
    return fid - 1U;
}

/* ---- Reset and status ---- */

WASM_EXPORT
void srv_reset(void) {
    zero_bytes((volatile uint8_t *)g_sessions, (uint32_t)sizeof(g_sessions));
    zero_bytes((volatile uint8_t *)g_trees, (uint32_t)sizeof(g_trees));
    zero_bytes((volatile uint8_t *)g_files, (uint32_t)sizeof(g_files));
    g_max_users = SRV_DEFAULT_MAX_USERS;
    g_autodisconnect_sec = SRV_DEFAULT_AUTODISCONNECT_S;
    g_last_status = STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t srv_last_status(void) {
    return g_last_status;
}

/* ---- Block state machine validator (base/fs/srv/srvblock.h) ---- */

WASM_EXPORT
uint32_t srv_block_state_transition_valid(uint32_t from_state, uint32_t to_state) {
    if (from_state >= BLOCK_STATE_MAX || to_state >= BLOCK_STATE_MAX) {
        return 0U;
    }
    if (from_state == BLOCK_STATE_DEAD) {
        return (to_state == BLOCK_STATE_INITIALIZING || to_state == BLOCK_STATE_ACTIVE) ? 1U : 0U;
    }
    if (from_state == BLOCK_STATE_INITIALIZING) {
        return (to_state == BLOCK_STATE_ACTIVE ||
                to_state == BLOCK_STATE_CLOSING ||
                to_state == BLOCK_STATE_DEAD) ? 1U : 0U;
    }
    if (from_state == BLOCK_STATE_ACTIVE) {
        return (to_state == BLOCK_STATE_CLOSING) ? 1U : 0U;
    }
    if (from_state == BLOCK_STATE_CLOSING) {
        return (to_state == BLOCK_STATE_DEAD) ? 1U : 0U;
    }
    return 0U;
}

/* ---- Share type & permission mask helpers (lmshare.h, lmaccess.h, svcshare.c) ---- */

WASM_EXPORT
uint32_t srv_share_type_base(uint32_t share_type) {
    return share_type & STYPE_BASE_MASK;
}

WASM_EXPORT
uint32_t srv_share_type_is_valid(uint32_t share_type) {
    uint32_t stripped = share_type & ~(STYPE_TEMPORARY | STYPE_SPECIAL);
    return (stripped == STYPE_DISKTREE ||
            stripped == STYPE_PRINTQ ||
            stripped == STYPE_DEVICE ||
            stripped == STYPE_IPC) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_share_type_is_special(uint32_t share_type) {
    return ((share_type & STYPE_SPECIAL) != 0U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_share_type_is_temporary(uint32_t share_type) {
    return ((share_type & STYPE_TEMPORARY) != 0U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_share_perm_mask_for_level(uint32_t level) {
    if (level == SHARE_PERM_LEVEL_READ) {
        return SHARE_PERM_MASK_READ;
    }
    if (level == SHARE_PERM_LEVEL_CHANGE) {
        return SHARE_PERM_MASK_CHANGE;
    }
    if (level == SHARE_PERM_LEVEL_FULL) {
        return SHARE_PERM_MASK_FULL;
    }
    return 0U;
}

/* Checks whether a share permission mask (lmaccess.h ACCESS_*) permits desired file access (winnt.h). */
WASM_EXPORT
uint32_t srv_share_check_access(uint32_t share_perms, uint32_t desired_access) {
    if ((desired_access & FILE_READ_DATA) != 0U &&
        (share_perms & SHARE_ACCESS_READ) == 0U) {
        return 0U;
    }
    if ((desired_access & FILE_EXECUTE) != 0U &&
        (share_perms & (SHARE_ACCESS_EXEC | SHARE_ACCESS_READ)) == 0U) {
        return 0U;
    }
    if ((desired_access & (FILE_WRITE_DATA | FILE_APPEND_DATA)) != 0U &&
        (share_perms & SHARE_ACCESS_WRITE) == 0U) {
        return 0U;
    }
    if ((desired_access & (FILE_DELETE | FILE_DELETE_CHILD)) != 0U &&
        (share_perms & SHARE_ACCESS_DELETE) == 0U) {
        return 0U;
    }
    return 1U;
}

/* ---- Share access conflict checker (NT IoCheckShareAccess rules) ---- */

WASM_EXPORT
uint32_t srv_check_share_access(
    uint32_t existing_access,
    uint32_t existing_share,
    uint32_t desired_access,
    uint32_t desired_share
) {
    uint32_t ex_read   = (existing_access & ACCESS_CHECK_READ_MASK) != 0U;
    uint32_t ex_write  = (existing_access & ACCESS_CHECK_WRITE_MASK) != 0U;
    uint32_t ex_delete = (existing_access & ACCESS_CHECK_DELETE_MASK) != 0U;

    uint32_t rq_read   = (desired_access & ACCESS_CHECK_READ_MASK) != 0U;
    uint32_t rq_write  = (desired_access & ACCESS_CHECK_WRITE_MASK) != 0U;
    uint32_t rq_delete = (desired_access & ACCESS_CHECK_DELETE_MASK) != 0U;

    /* Metadata-only opens (no read/write/delete data access) bypass share violations. */
    if (!rq_read && !rq_write && !rq_delete) {
        return 1U;
    }
    if (!ex_read && !ex_write && !ex_delete) {
        return 1U;
    }

    /* New open must respect existing open's share flags. */
    if (rq_read && (existing_share & FILE_SHARE_READ) == 0U) {
        return 0U;
    }
    if (rq_write && (existing_share & FILE_SHARE_WRITE) == 0U) {
        return 0U;
    }
    if (rq_delete && (existing_share & FILE_SHARE_DELETE) == 0U) {
        return 0U;
    }

    /* Existing open must be permitted by new open's share flags. */
    if (ex_read && (desired_share & FILE_SHARE_READ) == 0U) {
        return 0U;
    }
    if (ex_write && (desired_share & FILE_SHARE_WRITE) == 0U) {
        return 0U;
    }
    if (ex_delete && (desired_share & FILE_SHARE_DELETE) == 0U) {
        return 0U;
    }

    return 1U;
}

/* Returns 1 if no conflict with active open files on file_key, 0 on conflict. */
WASM_EXPORT
uint32_t srv_file_check_share_conflict(
    uint32_t file_key,
    uint32_t desired_access,
    uint32_t desired_share
) {
    uint32_t i;
    for (i = 0U; i < SRV_MAX_FILES; i++) {
        if (g_files[i].state == BLOCK_STATE_ACTIVE && g_files[i].file_key == file_key) {
            if (!srv_check_share_access(
                    g_files[i].desired_access,
                    g_files[i].share_access,
                    desired_access,
                    desired_share)) {
                return 0U;
            }
        }
    }
    return 1U;
}

/* ---- Oplock state machine & break conflict matrix (srvtypes.h, oplock.c) ---- */

WASM_EXPORT
uint32_t srv_oplock_is_exclusive(uint32_t state) {
    return (state == OPLOCK_TYPE_EXCLUSIVE ||
            state == OPLOCK_TYPE_BATCH ||
            state == OPLOCK_TYPE_FILTER) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_oplock_transition_valid(uint32_t from_state, uint32_t to_state) {
    if (from_state >= OPLOCK_TYPE_MAX || to_state >= OPLOCK_TYPE_MAX) {
        return 0U;
    }
    if (from_state == to_state) {
        return 1U;
    }
    if (from_state == OPLOCK_TYPE_NONE) {
        return 1U; /* Can acquire any valid oplock level from None. */
    }
    if (to_state == OPLOCK_TYPE_NONE) {
        return 1U; /* Any oplock can break all the way down to None. */
    }
    /* Exclusive, Batch, and Filter can downgrade to Level II. */
    if ((from_state == OPLOCK_TYPE_EXCLUSIVE ||
         from_state == OPLOCK_TYPE_BATCH ||
         from_state == OPLOCK_TYPE_FILTER) &&
        to_state == OPLOCK_TYPE_LEVEL_II) {
        return 1U;
    }
    return 0U;
}

/* Returns granted oplock type (OPLOCK_TYPE_NONE if request cannot be granted). */
WASM_EXPORT
uint32_t srv_oplock_can_grant(uint32_t existing_state, uint32_t existing_open_count, uint32_t req_type) {
    if (req_type == OPLOCK_TYPE_NONE || req_type >= OPLOCK_TYPE_MAX) {
        return OPLOCK_TYPE_NONE;
    }
    if (req_type == OPLOCK_TYPE_LEVEL_II) {
        if (existing_state == OPLOCK_TYPE_NONE || existing_state == OPLOCK_TYPE_LEVEL_II) {
            return OPLOCK_TYPE_LEVEL_II;
        }
        return OPLOCK_TYPE_NONE;
    }
    /* Exclusive, Batch, and Filter require sole open and no existing oplock. */
    if (existing_open_count == 0U && existing_state == OPLOCK_TYPE_NONE) {
        return req_type;
    }
    return OPLOCK_TYPE_NONE;
}

WASM_EXPORT
uint32_t srv_oplock_break_action(uint32_t current_state, uint32_t op_type, uint32_t is_same_owner) {
    if (current_state == OPLOCK_TYPE_NONE || current_state >= OPLOCK_TYPE_MAX) {
        return OPLOCK_BREAK_NONE;
    }
    if (op_type == OPLOCK_OP_CLOSE) {
        return OPLOCK_BREAK_NONE;
    }
    if (is_same_owner != 0U) {
        return OPLOCK_BREAK_NONE;
    }

    if (current_state == OPLOCK_TYPE_LEVEL_II) {
        if (op_type == OPLOCK_OP_WRITE ||
            op_type == OPLOCK_OP_OPEN_WRITE ||
            op_type == OPLOCK_OP_DELETE ||
            op_type == OPLOCK_OP_SET_INFO) {
            return OPLOCK_BREAK_TO_NONE;
        }
        return OPLOCK_BREAK_NONE;
    }

    /* Exclusive, Batch, and Filter share the same base break triggers. */
    if (op_type == OPLOCK_OP_WRITE ||
        op_type == OPLOCK_OP_OPEN_WRITE ||
        op_type == OPLOCK_OP_DELETE ||
        op_type == OPLOCK_OP_SET_INFO) {
        return (op_type == OPLOCK_OP_DELETE) ? OPLOCK_BREAK_DEFER_ACK : OPLOCK_BREAK_TO_NONE;
    }
    if (op_type == OPLOCK_OP_READ || op_type == OPLOCK_OP_OPEN_READ) {
        return OPLOCK_BREAK_TO_LEVEL_II;
    }
    return OPLOCK_BREAK_NONE;
}

WASM_EXPORT
uint32_t srv_oplock_next_state(uint32_t current_state, uint32_t break_action, uint32_t client_ack_level) {
    if (current_state == OPLOCK_TYPE_NONE || current_state >= OPLOCK_TYPE_MAX) {
        return OPLOCK_TYPE_NONE;
    }
    if (break_action == OPLOCK_BREAK_NONE) {
        return current_state;
    }
    if (break_action == OPLOCK_BREAK_TO_NONE || break_action == OPLOCK_BREAK_DEFER_ACK) {
        return OPLOCK_TYPE_NONE;
    }
    if (break_action == OPLOCK_BREAK_TO_LEVEL_II) {
        /* Client may accept Level II or voluntarily drop to None. */
        if (client_ack_level == OPLOCK_TYPE_LEVEL_II) {
            return OPLOCK_TYPE_LEVEL_II;
        }
        return OPLOCK_TYPE_NONE;
    }
    return OPLOCK_TYPE_NONE;
}

/* ---- Server config & timeout helpers (scavengr.c, srvconfg.h) ---- */

WASM_EXPORT
void srv_config_set_max_users(uint32_t max_users) {
    g_max_users = max_users;
}

WASM_EXPORT
uint32_t srv_config_get_max_users(void) {
    return g_max_users;
}

WASM_EXPORT
void srv_config_set_autodisconnect_sec(uint32_t timeout_sec) {
    g_autodisconnect_sec = timeout_sec;
}

WASM_EXPORT
uint32_t srv_config_get_autodisconnect_sec(void) {
    return g_autodisconnect_sec;
}

WASM_EXPORT
uint32_t srv_can_accept_user(uint32_t active_users) {
    if (g_max_users == 0U) {
        return 1U;
    }
    return (active_users < g_max_users) ? 1U : 0U;
}

/* ---- Session (UID) table (base/fs/srv/blksess.c) ---- */

static void close_file_internal(uint32_t idx);

static void close_files_on_tree_internal(uint32_t tid) {
    uint32_t i;
    for (i = 0U; i < SRV_MAX_FILES; i++) {
        if (g_files[i].state == BLOCK_STATE_ACTIVE && g_files[i].owner_tid == tid) {
            close_file_internal(i);
        }
    }
}

static void close_tree_internal(uint32_t idx) {
    SRV_TREE *tree = &g_trees[idx];
    uint32_t tid = idx + 1U;
    uint32_t uid_idx;

    if (tree->state != BLOCK_STATE_ACTIVE) {
        return;
    }
    tree->state = BLOCK_STATE_CLOSING;
    close_files_on_tree_internal(tid);

    uid_idx = uid_to_idx(tree->owner_uid);
    if (uid_idx < SRV_MAX_SESSIONS && g_sessions[uid_idx].open_tree_count > 0U) {
        g_sessions[uid_idx].open_tree_count--;
    }

    if (tree->ref_count > 0U) {
        tree->ref_count--;
    }
    if (tree->ref_count == 0U) {
        zero_bytes((volatile uint8_t *)tree, (uint32_t)sizeof(SRV_TREE));
    }
}

static void close_file_internal(uint32_t idx) {
    SRV_FILE *file = &g_files[idx];
    uint32_t tid_idx;
    uint32_t uid_idx;

    if (file->state != BLOCK_STATE_ACTIVE) {
        return;
    }
    file->state = BLOCK_STATE_CLOSING;

    tid_idx = tid_to_idx(file->owner_tid);
    if (tid_idx < SRV_MAX_TREES && g_trees[tid_idx].open_file_count > 0U) {
        g_trees[tid_idx].open_file_count--;
    }
    uid_idx = uid_to_idx(file->owner_uid);
    if (uid_idx < SRV_MAX_SESSIONS && g_sessions[uid_idx].open_file_count > 0U) {
        g_sessions[uid_idx].open_file_count--;
    }

    if (file->ref_count > 0U) {
        file->ref_count--;
    }
    if (file->ref_count == 0U) {
        zero_bytes((volatile uint8_t *)file, (uint32_t)sizeof(SRV_FILE));
    }
}

WASM_EXPORT
uint32_t srv_session_active_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < SRV_MAX_SESSIONS; i++) {
        if (g_sessions[i].state == BLOCK_STATE_ACTIVE) {
            count++;
        }
    }
    return count;
}

/* SrvAllocateSession: allocates slot with ref_count = 2 (Active + caller). */
WASM_EXPORT
uint32_t srv_session_alloc(uint32_t user_id, uint32_t flags, uint32_t now_sec) {
    uint32_t active = srv_session_active_count();
    uint32_t i;

    if (!srv_can_accept_user(active)) {
        g_last_status = STATUS_TOO_MANY_SESSIONS;
        return 0U;
    }

    for (i = 0U; i < SRV_MAX_SESSIONS; i++) {
        if (g_sessions[i].state == BLOCK_STATE_DEAD) {
            SRV_SESSION *s = &g_sessions[i];
            zero_bytes((volatile uint8_t *)s, (uint32_t)sizeof(SRV_SESSION));
            s->state = ((flags & SESS_FLAG_LOGON_PENDING) != 0U)
                ? BLOCK_STATE_INITIALIZING
                : BLOCK_STATE_ACTIVE;
            s->ref_count = 2U; /* Active/Init status + caller reference */
            s->user_id = user_id;
            s->flags = flags;
            s->start_time = now_sec;
            s->last_use_time = now_sec;
            s->logon_in_progress = ((flags & SESS_FLAG_LOGON_PENDING) != 0U) ? 1U : 0U;
            g_last_status = STATUS_SUCCESS;
            return i + 1U;
        }
    }

    g_last_status = STATUS_INSUFFICIENT_RESOURCES;
    return 0U;
}

WASM_EXPORT
uint32_t srv_session_lookup(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        return 0U;
    }
    return (g_sessions[idx].state == BLOCK_STATE_ACTIVE &&
            g_sessions[idx].logon_in_progress == 0U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_session_state(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        return BLOCK_STATE_DEAD;
    }
    return g_sessions[idx].state;
}

WASM_EXPORT
uint32_t srv_session_refcount(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        return 0U;
    }
    return g_sessions[idx].ref_count;
}

/* SrvCheckAndReferenceSession */
WASM_EXPORT
uint32_t srv_session_reference(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        return 0U;
    }
    if (g_sessions[idx].state == BLOCK_STATE_ACTIVE &&
        g_sessions[idx].logon_in_progress == 0U) {
        g_sessions[idx].ref_count++;
        return g_sessions[idx].ref_count;
    }
    return 0U;
}

WASM_EXPORT
uint32_t srv_session_dereference(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        return 0U;
    }
    if (g_sessions[idx].ref_count == 0U) {
        return 0U;
    }
    g_sessions[idx].ref_count--;
    if (g_sessions[idx].ref_count == 0U) {
        zero_bytes((volatile uint8_t *)&g_sessions[idx], (uint32_t)sizeof(SRV_SESSION));
        return 0U;
    }
    return g_sessions[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_session_set_active(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    if (!srv_block_state_transition_valid(g_sessions[idx].state, BLOCK_STATE_ACTIVE)) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return 0U;
    }
    g_sessions[idx].state = BLOCK_STATE_ACTIVE;
    g_sessions[idx].logon_in_progress = 0U;
    g_last_status = STATUS_SUCCESS;
    return 1U;
}

WASM_EXPORT
uint32_t srv_session_touch(uint32_t uid, uint32_t now_sec) {
    uint32_t idx = uid_to_idx(uid);
    if (idx >= SRV_MAX_SESSIONS || g_sessions[idx].state != BLOCK_STATE_ACTIVE) {
        return 0U;
    }
    g_sessions[idx].last_use_time = now_sec;
    return 1U;
}

WASM_EXPORT
uint32_t srv_session_is_idle(uint32_t uid, uint32_t now_sec) {
    uint32_t idx = uid_to_idx(uid);
    SRV_SESSION *s;
    if (g_autodisconnect_sec == 0U) {
        return 0U;
    }
    if (idx >= SRV_MAX_SESSIONS) {
        return 0U;
    }
    s = &g_sessions[idx];
    if (s->state != BLOCK_STATE_ACTIVE || s->open_file_count > 0U) {
        return 0U;
    }
    if (now_sec < s->last_use_time) {
        return 0U;
    }
    return ((now_sec - s->last_use_time) >= g_autodisconnect_sec) ? 1U : 0U;
}

/* SrvCloseSession: Active -> Closing, closes child trees/files, drops Active ref. */
WASM_EXPORT
uint32_t srv_session_close(uint32_t uid) {
    uint32_t idx = uid_to_idx(uid);
    uint32_t i;
    SRV_SESSION *s;

    if (idx >= SRV_MAX_SESSIONS) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    s = &g_sessions[idx];
    if (s->state != BLOCK_STATE_ACTIVE && s->state != BLOCK_STATE_INITIALIZING) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }

    s->state = BLOCK_STATE_CLOSING;
    for (i = 0U; i < SRV_MAX_TREES; i++) {
        if (g_trees[i].state == BLOCK_STATE_ACTIVE && g_trees[i].owner_uid == uid) {
            close_tree_internal(i);
        }
    }

    if (s->ref_count > 0U) {
        s->ref_count--;
    }
    if (s->ref_count == 0U) {
        zero_bytes((volatile uint8_t *)s, (uint32_t)sizeof(SRV_SESSION));
    }
    g_last_status = STATUS_SUCCESS;
    return 1U;
}

WASM_EXPORT
uint32_t srv_scavenge_idle_sessions(uint32_t now_sec) {
    uint32_t i;
    uint32_t closed = 0U;
    for (i = 0U; i < SRV_MAX_SESSIONS; i++) {
        uint32_t uid = i + 1U;
        if (srv_session_is_idle(uid, now_sec)) {
            if (srv_session_close(uid)) {
                closed++;
            }
        }
    }
    return closed;
}

/* ---- TreeConnect (TID) table (base/fs/srv/blktree.c) ---- */

WASM_EXPORT
uint32_t srv_tree_active_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < SRV_MAX_TREES; i++) {
        if (g_trees[i].state == BLOCK_STATE_ACTIVE) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t srv_tree_alloc(uint32_t uid, uint32_t share_type, uint32_t perms, uint32_t now_sec) {
    uint32_t uid_idx = uid_to_idx(uid);
    uint32_t i;

    if (uid_idx >= SRV_MAX_SESSIONS ||
        g_sessions[uid_idx].state != BLOCK_STATE_ACTIVE ||
        g_sessions[uid_idx].logon_in_progress != 0U) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    if (!srv_share_type_is_valid(share_type)) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return 0U;
    }

    for (i = 0U; i < SRV_MAX_TREES; i++) {
        if (g_trees[i].state == BLOCK_STATE_DEAD) {
            SRV_TREE *t = &g_trees[i];
            zero_bytes((volatile uint8_t *)t, (uint32_t)sizeof(SRV_TREE));
            t->state = BLOCK_STATE_ACTIVE;
            t->ref_count = 2U; /* Active status + caller reference */
            t->owner_uid = uid;
            t->share_type = share_type;
            t->permissions = perms;
            t->start_time = now_sec;
            g_sessions[uid_idx].open_tree_count++;
            g_sessions[uid_idx].last_use_time = now_sec;
            g_last_status = STATUS_SUCCESS;
            return i + 1U;
        }
    }

    g_last_status = STATUS_INSUFFICIENT_RESOURCES;
    return 0U;
}

WASM_EXPORT
uint32_t srv_tree_lookup(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES) {
        return 0U;
    }
    return (g_trees[idx].state == BLOCK_STATE_ACTIVE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_tree_state(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES) {
        return BLOCK_STATE_DEAD;
    }
    return g_trees[idx].state;
}

WASM_EXPORT
uint32_t srv_tree_refcount(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES) {
        return 0U;
    }
    return g_trees[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_tree_reference(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].state != BLOCK_STATE_ACTIVE) {
        return 0U;
    }
    g_trees[idx].ref_count++;
    return g_trees[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_tree_dereference(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].ref_count == 0U) {
        return 0U;
    }
    g_trees[idx].ref_count--;
    if (g_trees[idx].ref_count == 0U) {
        zero_bytes((volatile uint8_t *)&g_trees[idx], (uint32_t)sizeof(SRV_TREE));
        return 0U;
    }
    return g_trees[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_tree_owner_uid(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_trees[idx].owner_uid;
}

WASM_EXPORT
uint32_t srv_tree_share_type(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_trees[idx].share_type;
}

WASM_EXPORT
uint32_t srv_tree_permissions(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_trees[idx].permissions;
}

WASM_EXPORT
uint32_t srv_tree_close(uint32_t tid) {
    uint32_t idx = tid_to_idx(tid);
    if (idx >= SRV_MAX_TREES || g_trees[idx].state != BLOCK_STATE_ACTIVE) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    close_tree_internal(idx);
    g_last_status = STATUS_SUCCESS;
    return 1U;
}

/* ---- OpenFile / RFCB (FID) table (base/fs/srv/blkfile.c) ---- */

WASM_EXPORT
uint32_t srv_file_active_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < SRV_MAX_FILES; i++) {
        if (g_files[i].state == BLOCK_STATE_ACTIVE) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t srv_file_alloc(
    uint32_t tid,
    uint32_t file_key,
    uint32_t desired_access,
    uint32_t share_access,
    uint32_t req_oplock,
    uint32_t now_sec
) {
    uint32_t tid_idx = tid_to_idx(tid);
    uint32_t uid;
    uint32_t uid_idx;
    uint32_t existing_oplock = OPLOCK_TYPE_NONE;
    uint32_t existing_opens = 0U;
    uint32_t i;

    if (tid_idx >= SRV_MAX_TREES || g_trees[tid_idx].state != BLOCK_STATE_ACTIVE) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    uid = g_trees[tid_idx].owner_uid;
    uid_idx = uid_to_idx(uid);
    if (uid_idx >= SRV_MAX_SESSIONS || g_sessions[uid_idx].state != BLOCK_STATE_ACTIVE) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }

    if (!srv_share_check_access(g_trees[tid_idx].permissions, desired_access)) {
        g_last_status = STATUS_ACCESS_DENIED;
        return 0U;
    }

    for (i = 0U; i < SRV_MAX_FILES; i++) {
        if (g_files[i].state == BLOCK_STATE_ACTIVE && g_files[i].file_key == file_key) {
            if (!srv_check_share_access(
                    g_files[i].desired_access,
                    g_files[i].share_access,
                    desired_access,
                    share_access)) {
                g_last_status = STATUS_SHARING_VIOLATION;
                return 0U;
            }
            existing_opens++;
            if (g_files[i].oplock_state != OPLOCK_TYPE_NONE) {
                existing_oplock = g_files[i].oplock_state;
            }
        }
    }

    for (i = 0U; i < SRV_MAX_FILES; i++) {
        if (g_files[i].state == BLOCK_STATE_DEAD) {
            SRV_FILE *f = &g_files[i];
            zero_bytes((volatile uint8_t *)f, (uint32_t)sizeof(SRV_FILE));
            f->state = BLOCK_STATE_ACTIVE;
            f->ref_count = 2U; /* Active status + caller reference */
            f->owner_tid = tid;
            f->owner_uid = uid;
            f->file_key = file_key;
            f->desired_access = desired_access;
            f->share_access = share_access;
            f->oplock_state = srv_oplock_can_grant(existing_oplock, existing_opens, req_oplock);
            f->open_time = now_sec;
            g_trees[tid_idx].open_file_count++;
            g_sessions[uid_idx].open_file_count++;
            g_sessions[uid_idx].last_use_time = now_sec;
            g_last_status = STATUS_SUCCESS;
            return i + 1U;
        }
    }

    g_last_status = STATUS_INSUFFICIENT_RESOURCES;
    return 0U;
}

WASM_EXPORT
uint32_t srv_file_lookup(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES) {
        return 0U;
    }
    return (g_files[idx].state == BLOCK_STATE_ACTIVE) ? 1U : 0U;
}

WASM_EXPORT
uint32_t srv_file_state(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES) {
        return BLOCK_STATE_DEAD;
    }
    return g_files[idx].state;
}

WASM_EXPORT
uint32_t srv_file_refcount(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES) {
        return 0U;
    }
    return g_files[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_file_reference(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state != BLOCK_STATE_ACTIVE) {
        return 0U;
    }
    g_files[idx].ref_count++;
    return g_files[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_file_dereference(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].ref_count == 0U) {
        return 0U;
    }
    g_files[idx].ref_count--;
    if (g_files[idx].ref_count == 0U) {
        zero_bytes((volatile uint8_t *)&g_files[idx], (uint32_t)sizeof(SRV_FILE));
        return 0U;
    }
    return g_files[idx].ref_count;
}

WASM_EXPORT
uint32_t srv_file_owner_tid(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_files[idx].owner_tid;
}

WASM_EXPORT
uint32_t srv_file_owner_uid(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_files[idx].owner_uid;
}

WASM_EXPORT
uint32_t srv_file_key(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state == BLOCK_STATE_DEAD) {
        return 0U;
    }
    return g_files[idx].file_key;
}

WASM_EXPORT
uint32_t srv_file_oplock_state(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state != BLOCK_STATE_ACTIVE) {
        return OPLOCK_TYPE_NONE;
    }
    return g_files[idx].oplock_state;
}

WASM_EXPORT
uint32_t srv_file_set_oplock(uint32_t fid, uint32_t new_oplock) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state != BLOCK_STATE_ACTIVE) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    if (!srv_oplock_transition_valid(g_files[idx].oplock_state, new_oplock)) {
        g_last_status = STATUS_OPLOCK_NOT_GRANTED;
        return 0U;
    }
    g_files[idx].oplock_state = new_oplock;
    g_last_status = STATUS_SUCCESS;
    return 1U;
}

WASM_EXPORT
uint32_t srv_file_close(uint32_t fid) {
    uint32_t idx = fid_to_idx(fid);
    if (idx >= SRV_MAX_FILES || g_files[idx].state != BLOCK_STATE_ACTIVE) {
        g_last_status = STATUS_INVALID_HANDLE;
        return 0U;
    }
    close_file_internal(idx);
    g_last_status = STATUS_SUCCESS;
    return 1U;
}
