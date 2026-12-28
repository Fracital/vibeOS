/*
 * NT 5.1 (Windows XP) Mailslot Filesystem driver (base/fs/mailslot)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/mailslot/msconst.h:  MSFS_NTC_VCB, MSFS_NTC_ROOT_DCB,
 *                                  MSFS_NTC_FCB, MSFS_NTC_CCB,
 *                                  MSFS_NTC_ROOT_DCB_CCB, DEFAULT_READ_TIMEOUT
 *   - base/fs/mailslot/msstruc.h:  VCB, FCB, CCB, DATA_QUEUE, DATA_ENTRY,
 *                                  QUEUE_STATE, NODE_STATE, FROM
 *   - base/fs/mailslot/prefxsup.c: MsFindPrefix, MsFindRelativePrefix
 *                                  (case-insensitive \mailslot-name lookup)
 *   - base/fs/mailslot/createms.c: MsCommonCreateMailslot, MsCreateMailslot,
 *                                  MsIsNameValid
 *   - base/fs/mailslot/create.c:   MsCommonCreate, MsCreateClientEnd,
 *                                  MsOpenMailslotFileSystem,
 *                                  MsOpenMailslotRootDirectory
 *   - base/fs/mailslot/datasup.c:  MsInitializeDataQueue,
 *                                  MsUninitializeDataQueue,
 *                                  MsAddDataQueueEntry,
 *                                  MsRemoveDataQueueEntry
 *   - base/fs/mailslot/read.c:     MsCommonRead
 *   - base/fs/mailslot/readsup.c:  MsReadDataQueue (FIFO read and Peek)
 *   - base/fs/mailslot/write.c:    MsCommonWrite (max message size check)
 *   - base/fs/mailslot/writesup.c: MsWriteDataQueue
 *   - base/fs/mailslot/fileinfo.c: MsQueryMailslotInfo, MsSetMailslotInfo,
 *                                  MsQueryStandardInfo, MsQueryNameInfo
 *   - base/fs/mailslot/fscontrl.c: MsCommonFsControl, MsPeek (FSCTL_MAILSLOT_PEEK)
 *   - base/fs/mailslot/cleanup.c:  MsCommonCleanup, MsCleanupFcb, MsCleanupCcb
 *   - base/fs/mailslot/close.c:    MsCommonClose, MsCloseFcb, MsCloseCcb
 *   - public/sdk/inc/ntstatus.h:   NTSTATUS codes
 *   - public/sdk/inc/ntioapi.h:    Create dispositions, FILE_MAILSLOT_* flags
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t ACCESS_MASK;
typedef uint32_t NTSTATUS;
typedef int64_t  LONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_SUCCESS(Status) (((int32_t)(Status)) >= 0)

/* ---- Node type codes (base/fs/mailslot/msconst.h) ---- */

#define NTC_UNDEFINED           ((USHORT)0x0000U)
#define MSFS_NTC_VCB            ((USHORT)0x0601U)
#define MSFS_NTC_ROOT_DCB       ((USHORT)0x0602U)
#define MSFS_NTC_FCB            ((USHORT)0x0604U)
#define MSFS_NTC_CCB            ((USHORT)0x0606U)
#define MSFS_NTC_ROOT_DCB_CCB   ((USHORT)0x0608U)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                  ((NTSTATUS)0x00000000U)
#define STATUS_PENDING                  ((NTSTATUS)0x00000103U)
#define STATUS_MORE_PROCESSING_REQUIRED ((NTSTATUS)0xC0000016U)
#define STATUS_BUFFER_OVERFLOW          ((NTSTATUS)0x80000005U)
#define STATUS_INVALID_HANDLE           ((NTSTATUS)0xC0000008U)
#define STATUS_INVALID_PARAMETER        ((NTSTATUS)0xC000000DU)
#define STATUS_ACCESS_DENIED            ((NTSTATUS)0xC0000022U)
#define STATUS_BUFFER_TOO_SMALL         ((NTSTATUS)0xC0000023U)
#define STATUS_OBJECT_NAME_INVALID      ((NTSTATUS)0xC0000033U)
#define STATUS_OBJECT_NAME_NOT_FOUND    ((NTSTATUS)0xC0000034U)
#define STATUS_OBJECT_NAME_COLLISION    ((NTSTATUS)0xC0000035U)
#define STATUS_SHARING_VIOLATION        ((NTSTATUS)0xC0000043U)
#define STATUS_INSUFFICIENT_RESOURCES   ((NTSTATUS)0xC000009AU)
#define STATUS_IO_TIMEOUT               ((NTSTATUS)0xC00000B5U)
#define STATUS_FILE_FORCED_CLOSED       ((NTSTATUS)0xC00000B6U)

/* ---- Create dispositions and share/access masks ---- */

#define FILE_SUPERSEDE          ((ULONG)0x00000000U)
#define FILE_OPEN               ((ULONG)0x00000001U)
#define FILE_CREATE             ((ULONG)0x00000002U)
#define FILE_OPEN_IF            ((ULONG)0x00000003U)

#define FILE_OPENED             ((ULONG)0x00000001U)
#define FILE_CREATED            ((ULONG)0x00000002U)

#define FILE_SHARE_READ         ((ULONG)0x00000001U)
#define FILE_SHARE_WRITE        ((ULONG)0x00000002U)
#define FILE_SHARE_DELETE       ((ULONG)0x00000004U)

#define FILE_READ_DATA          ((ULONG)0x00000001U)
#define FILE_WRITE_DATA         ((ULONG)0x00000002U)
#define FILE_APPEND_DATA        ((ULONG)0x00000004U)
#define GENERIC_READ            ((ULONG)0x80000000U)
#define GENERIC_WRITE           ((ULONG)0x40000000U)
#define GENERIC_ALL             ((ULONG)0x10000000U)

#define MAILSLOT_NO_MESSAGE     ((ULONG)0xFFFFFFFFU)
#define MAILSLOT_WAIT_FOREVER   ((LONGLONG)(-1))

#define FSCTL_MAILSLOT_PEEK     ((ULONG)0x000C0003U)

/* ---- Queue state, node state, and allocation source (msstruc.h) ---- */

#define MS_QUEUE_READ_ENTRIES   ((BYTE)0)
#define MS_QUEUE_WRITE_ENTRIES  ((BYTE)1)
#define MS_QUEUE_EMPTY          ((BYTE)2)

#define MS_NODE_ACTIVE          ((BYTE)0)
#define MS_NODE_CLOSING         ((BYTE)1)

#define MS_FROM_MAILSLOT_QUOTA  ((BYTE)0)
#define MS_FROM_USER_QUOTA      ((BYTE)1)
#define MS_FROM_IN_IRP          ((BYTE)2)

/* ---- Static pool capacities ---- */

#define MSFS_MAX_SLOTS          32
#define MSFS_MAX_CLIENTS        64
#define MSFS_MAX_NAME           128
#define MSFS_MAX_MESSAGES       128
#define MSFS_ARENA_SIZE         65536
#define MSFS_SCRATCH_SIZE       4096
#define MSFS_DEFAULT_QUOTA      4096

/* Handle encoding keeps node kind in the high 16 bits and pool index + 1 low. */
#define MS_HANDLE_NONE          ((ULONG)0x00000000U)
#define MS_HANDLE_FCB_TAG       ((ULONG)0x00010000U)
#define MS_HANDLE_CCB_TAG       ((ULONG)0x00020000U)
#define MS_HANDLE_VCB_TAG       ((ULONG)0x00030000U)
#define MS_HANDLE_ROOT_TAG      ((ULONG)0x00040000U)
#define MS_HANDLE_TAG_MASK      ((ULONG)0xFFFF0000U)
#define MS_HANDLE_IDX_MASK      ((ULONG)0x0000FFFFU)

/* ---- Internal structures (modeled on base/fs/mailslot/msstruc.h) ---- */

typedef struct _MS_SHARE_ACCESS {
    ULONG open_count;
    ULONG readers;
    ULONG writers;
    ULONG deleters;
    ULONG shared_read;
    ULONG shared_write;
    ULONG shared_delete;
} MS_SHARE_ACCESS;

typedef struct _MS_DATA_ENTRY {
    BYTE     in_use;
    BYTE     from;
    USHORT   reserved;
    LONG     prev_idx;
    LONG     next_idx;
    ULONG    data_offset;
    ULONG    data_size;
} MS_DATA_ENTRY;

typedef struct _MS_DATA_QUEUE {
    BYTE  queue_state;
    BYTE  pad[3];
    ULONG bytes_in_queue;
    ULONG entries_in_queue;
    ULONG quota;
    ULONG quota_used;
    ULONG maximum_message_size;
    LONG  head_idx;
    LONG  tail_idx;
} MS_DATA_QUEUE;

typedef struct _MS_FCB {
    BYTE            in_use;
    BYTE            node_state;
    BYTE            name_removed;
    BYTE            pad;
    USHORT          node_type;
    USHORT          full_name_len;
    ULONG           ref_count;
    ULONG           creation_time;
    ULONG           last_mod_time;
    ULONG           last_access_time;
    ULONG           last_change_time;
    LONGLONG        read_timeout;
    MS_SHARE_ACCESS share_access;
    MS_DATA_QUEUE   data_queue;
    BYTE            full_name[MSFS_MAX_NAME];
} MS_FCB;

typedef struct _MS_CCB {
    BYTE     in_use;
    BYTE     node_state;
    BYTE     pad[2];
    USHORT   node_type;
    USHORT   reserved;
    LONG     fcb_idx;
    ULONG    ref_count;
    ULONG    desired_access;
    ULONG    share_access;
} MS_CCB;

typedef struct _MS_VCB {
    BYTE            initialized;
    BYTE            pad[3];
    USHORT          node_type;
    USHORT          reserved;
    ULONG           active_fcbs;
    ULONG           active_ccbs;
    ULONG           tick_counter;
    MS_SHARE_ACCESS share_access;
} MS_VCB;

/* Simple arena block table for variable-size datagram payloads with coalescing. */
#define MS_MAX_ARENA_BLOCKS 256

typedef struct _MS_ARENA_BLOCK {
    BYTE  in_use;
    BYTE  allocated;
    BYTE  pad[2];
    ULONG offset;
    ULONG size;
} MS_ARENA_BLOCK;

/* ---- Static global pools ---- */

static MS_VCB          g_vcb;
static MS_FCB          g_fcbs[MSFS_MAX_SLOTS];
static MS_CCB          g_ccbs[MSFS_MAX_CLIENTS];
static MS_DATA_ENTRY   g_entries[MSFS_MAX_MESSAGES];
static MS_ARENA_BLOCK  g_blocks[MS_MAX_ARENA_BLOCKS];
static BYTE            g_arena[MSFS_ARENA_SIZE];
static BYTE            g_scratch[MSFS_SCRATCH_SIZE];

/* ---- Freestanding helpers (no libc imports) ---- */

static void ms_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void ms_copy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static BYTE ms_to_upper(BYTE ch) {
    if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
        return (BYTE)(ch - ((BYTE)'a' - (BYTE)'A'));
    }
    return ch;
}

static ULONG ms_next_time(void) {
    g_vcb.tick_counter += 1U;
    return g_vcb.tick_counter;
}

static void ms_ensure_init(void) {
    if (!g_vcb.initialized) {
        ms_zero(&g_vcb, (ULONG)sizeof(g_vcb));
        ms_zero(g_fcbs, (ULONG)sizeof(g_fcbs));
        ms_zero(g_ccbs, (ULONG)sizeof(g_ccbs));
        ms_zero(g_entries, (ULONG)sizeof(g_entries));
        ms_zero(g_blocks, (ULONG)sizeof(g_blocks));
        g_vcb.node_type = MSFS_NTC_VCB;
        g_vcb.initialized = TRUE;
        g_blocks[0].in_use = TRUE;
        g_blocks[0].allocated = FALSE;
        g_blocks[0].offset = 0;
        g_blocks[0].size = MSFS_ARENA_SIZE;
    }
}

/* ---- Arena allocator with first-fit and neighbor coalescing ---- */

static LONG ms_arena_find_free_slot(void) {
    LONG i;
    for (i = 0; i < MS_MAX_ARENA_BLOCKS; i++) {
        if (!g_blocks[i].in_use) {
            return i;
        }
    }
    return -1;
}

static BOOLEAN ms_arena_alloc(ULONG size, ULONG *out_offset) {
    LONG i;
    if (size == 0) {
        *out_offset = 0;
        return TRUE;
    }
    for (i = 0; i < MS_MAX_ARENA_BLOCKS; i++) {
        if (g_blocks[i].in_use && !g_blocks[i].allocated && g_blocks[i].size >= size) {
            ULONG off = g_blocks[i].offset;
            ULONG rem = g_blocks[i].size - size;
            if (rem > 0) {
                LONG split = ms_arena_find_free_slot();
                if (split >= 0) {
                    g_blocks[split].in_use = TRUE;
                    g_blocks[split].allocated = FALSE;
                    g_blocks[split].offset = off + size;
                    g_blocks[split].size = rem;
                    g_blocks[i].size = size;
                } else {
                    /* No free descriptor left; hand out full block rather than lose bytes. */
                    *out_offset = off;
                    g_blocks[i].allocated = TRUE;
                    return TRUE;
                }
            }
            g_blocks[i].allocated = TRUE;
            *out_offset = off;
            return TRUE;
        }
    }
    return FALSE;
}

static void ms_arena_coalesce(void) {
    BOOLEAN merged = TRUE;
    while (merged) {
        LONG i, j;
        merged = FALSE;
        for (i = 0; i < MS_MAX_ARENA_BLOCKS; i++) {
            if (!g_blocks[i].in_use || g_blocks[i].allocated) {
                continue;
            }
            for (j = 0; j < MS_MAX_ARENA_BLOCKS; j++) {
                if (i == j || !g_blocks[j].in_use || g_blocks[j].allocated) {
                    continue;
                }
                if (g_blocks[i].offset + g_blocks[i].size == g_blocks[j].offset) {
                    g_blocks[i].size += g_blocks[j].size;
                    g_blocks[j].in_use = FALSE;
                    g_blocks[j].allocated = FALSE;
                    g_blocks[j].offset = 0;
                    g_blocks[j].size = 0;
                    merged = TRUE;
                    break;
                }
            }
            if (merged) {
                break;
            }
        }
    }
}

static void ms_arena_free(ULONG offset, ULONG size) {
    LONG i;
    if (size == 0) {
        return;
    }
    for (i = 0; i < MS_MAX_ARENA_BLOCKS; i++) {
        if (g_blocks[i].in_use && g_blocks[i].allocated && g_blocks[i].offset == offset) {
            g_blocks[i].allocated = FALSE;
            ms_arena_coalesce();
            return;
        }
    }
}

/* ---- Share access helpers (IoCheckShareAccess / IoSetShareAccess / IoRemoveShareAccess) ---- */

static void ms_expand_access(ULONG desired, BOOLEAN *want_r, BOOLEAN *want_w, BOOLEAN *want_d) {
    *want_r = (desired & (FILE_READ_DATA | GENERIC_READ | GENERIC_ALL)) != 0;
    *want_w = (desired & (FILE_WRITE_DATA | FILE_APPEND_DATA | GENERIC_WRITE | GENERIC_ALL)) != 0;
    *want_d = (desired & (0x00010000U | GENERIC_ALL)) != 0; /* DELETE = 0x10000 */
}

static void ms_set_share_access(ULONG desired, ULONG share, MS_SHARE_ACCESS *sa) {
    BOOLEAN r, w, d;
    ms_expand_access(desired, &r, &w, &d);
    sa->open_count = 1;
    sa->readers = r ? 1U : 0U;
    sa->writers = w ? 1U : 0U;
    sa->deleters = d ? 1U : 0U;
    sa->shared_read = (share & FILE_SHARE_READ) ? 1U : 0U;
    sa->shared_write = (share & FILE_SHARE_WRITE) ? 1U : 0U;
    sa->shared_delete = (share & FILE_SHARE_DELETE) ? 1U : 0U;
}

static NTSTATUS ms_check_share_access(ULONG desired, ULONG share, MS_SHARE_ACCESS *sa, BOOLEAN update) {
    BOOLEAN r, w, d;
    ULONG o_r, o_w, o_d;
    ms_expand_access(desired, &r, &w, &d);

    if (sa->open_count > 0) {
        ULONG n = sa->open_count;
        if ((r && sa->shared_read < n) ||
            (w && sa->shared_write < n) ||
            (d && sa->shared_delete < n)) {
            return STATUS_SHARING_VIOLATION;
        }
        o_r = (share & FILE_SHARE_READ) ? 1U : 0U;
        o_w = (share & FILE_SHARE_WRITE) ? 1U : 0U;
        o_d = (share & FILE_SHARE_DELETE) ? 1U : 0U;
        if ((sa->readers > 0 && !o_r) ||
            (sa->writers > 0 && !o_w) ||
            (sa->deleters > 0 && !o_d)) {
            return STATUS_SHARING_VIOLATION;
        }
    }

    if (update) {
        sa->open_count += 1U;
        if (r) sa->readers += 1U;
        if (w) sa->writers += 1U;
        if (d) sa->deleters += 1U;
        if (share & FILE_SHARE_READ) sa->shared_read += 1U;
        if (share & FILE_SHARE_WRITE) sa->shared_write += 1U;
        if (share & FILE_SHARE_DELETE) sa->shared_delete += 1U;
    }
    return STATUS_SUCCESS;
}

static void ms_remove_share_access(ULONG desired, ULONG share, MS_SHARE_ACCESS *sa) {
    BOOLEAN r, w, d;
    if (sa->open_count == 0) {
        return;
    }
    ms_expand_access(desired, &r, &w, &d);
    sa->open_count -= 1U;
    if (r && sa->readers > 0) sa->readers -= 1U;
    if (w && sa->writers > 0) sa->writers -= 1U;
    if (d && sa->deleters > 0) sa->deleters -= 1U;
    if ((share & FILE_SHARE_READ) && sa->shared_read > 0) sa->shared_read -= 1U;
    if ((share & FILE_SHARE_WRITE) && sa->shared_write > 0) sa->shared_write -= 1U;
    if ((share & FILE_SHARE_DELETE) && sa->shared_delete > 0) sa->shared_delete -= 1U;
}

/* ---- Name validation & prefix lookup (createms.c, prefxsup.c) ---- */

WASM_EXPORT
BYTE ms_is_char_legal_ntfs(BYTE ch) {
    if (ch < 0x20U) {
        return FALSE;
    }
    switch (ch) {
    case (BYTE)'"':
    case (BYTE)'*':
    case (BYTE)'/':
    case (BYTE)':':
    case (BYTE)'<':
    case (BYTE)'>':
    case (BYTE)'?':
    case (BYTE)'\\':
    case (BYTE)'|':
        return FALSE;
    default:
        return TRUE;
    }
}

/*
 * Port of createms.c:MsIsNameValid.
 * Rejects empty names, illegal NTFS characters, wildcards, and trailing '\'.
 */
WASM_EXPORT
BYTE ms_is_name_valid(const BYTE *name, ULONG len) {
    ULONG i;
    BYTE ch = (BYTE)'\\';

    if (name == NULL || len == 0 || len >= MSFS_MAX_NAME) {
        return FALSE;
    }

    for (i = 0; i < len; i++) {
        ch = name[i];
        if (ch != (BYTE)'\\' && !ms_is_char_legal_ntfs(ch)) {
            return FALSE;
        }
    }

    return (ch != (BYTE)'\\') ? TRUE : FALSE;
}

static BOOLEAN ms_names_equal_ci(const BYTE *a, ULONG a_len, const BYTE *b, ULONG b_len) {
    ULONG i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0; i < a_len; i++) {
        if (ms_to_upper(a[i]) != ms_to_upper(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

/*
 * Port of prefxsup.c:MsFindPrefix.
 * Matches a full name of form "\mailslot-name" case-insensitively against
 * active FCBs whose name has not been removed by cleanup.
 * Returns the FCB index or -1 if only the root DCB matched.
 * If out_remaining_len is non-NULL, stores the unmatched suffix length.
 */
static LONG ms_find_prefix_internal(const BYTE *name, ULONG len, ULONG *out_remaining_len) {
    LONG i;
    LONG best = -1;
    ULONG best_len = 0;

    for (i = 0; i < MSFS_MAX_SLOTS; i++) {
        MS_FCB *fcb = &g_fcbs[i];
        ULONG flen;
        if (!fcb->in_use || fcb->name_removed) {
            continue;
        }
        flen = (ULONG)fcb->full_name_len;
        if (len < flen || flen <= best_len) {
            continue;
        }
        if (!ms_names_equal_ci(fcb->full_name, flen, name, flen)) {
            continue;
        }
        if (len == flen || name[flen] == (BYTE)'\\') {
            best = i;
            best_len = flen;
        }
    }

    if (out_remaining_len != NULL) {
        if (best >= 0) {
            ULONG rem = len - best_len;
            if (rem > 0 && name[best_len] == (BYTE)'\\') {
                rem -= 1U;
            }
            *out_remaining_len = rem;
        } else {
            ULONG rem = len;
            if (rem > 0 && name[0] == (BYTE)'\\') {
                rem -= 1U;
            }
            *out_remaining_len = rem;
        }
    }

    return best;
}

WASM_EXPORT
LONG ms_find_prefix(const BYTE *name, ULONG len) {
    ms_ensure_init();
    if (name == NULL || len <= 1 || name[0] != (BYTE)'\\') {
        return -1;
    }
    return ms_find_prefix_internal(name, len, NULL);
}

/* ---- Data queue support (datasup.c) ---- */

static void ms_init_data_queue(MS_DATA_QUEUE *dq, ULONG quota, ULONG max_msg_size) {
    dq->queue_state = MS_QUEUE_EMPTY;
    dq->bytes_in_queue = 0;
    dq->entries_in_queue = 0;
    dq->quota = quota;
    dq->quota_used = 0;
    dq->maximum_message_size = max_msg_size;
    dq->head_idx = -1;
    dq->tail_idx = -1;
}

static LONG ms_alloc_entry(void) {
    LONG i;
    for (i = 0; i < MSFS_MAX_MESSAGES; i++) {
        if (!g_entries[i].in_use) {
            g_entries[i].in_use = TRUE;
            g_entries[i].from = MS_FROM_MAILSLOT_QUOTA;
            g_entries[i].prev_idx = -1;
            g_entries[i].next_idx = -1;
            g_entries[i].data_offset = 0;
            g_entries[i].data_size = 0;
            return i;
        }
    }
    return -1;
}

static void ms_remove_head_entry(MS_DATA_QUEUE *dq) {
    LONG idx = dq->head_idx;
    MS_DATA_ENTRY *e;
    if (idx < 0) {
        return;
    }
    e = &g_entries[idx];
    dq->head_idx = e->next_idx;
    if (dq->head_idx >= 0) {
        g_entries[dq->head_idx].prev_idx = -1;
    } else {
        dq->tail_idx = -1;
    }
    if (e->data_size > 0) {
        ms_arena_free(e->data_offset, e->data_size);
    }
    if (dq->bytes_in_queue >= e->data_size) {
        dq->bytes_in_queue -= e->data_size;
    } else {
        dq->bytes_in_queue = 0;
    }
    if (dq->entries_in_queue > 0) {
        dq->entries_in_queue -= 1U;
    }
    if (dq->quota_used >= e->data_size) {
        dq->quota_used -= e->data_size;
    } else {
        dq->quota_used = 0;
    }
    if (dq->entries_in_queue == 0) {
        dq->queue_state = MS_QUEUE_EMPTY;
    }
    ms_zero(e, (ULONG)sizeof(*e));
}

static void ms_purge_data_queue(MS_DATA_QUEUE *dq) {
    while (dq->head_idx >= 0) {
        ms_remove_head_entry(dq);
    }
    dq->bytes_in_queue = 0;
    dq->entries_in_queue = 0;
    dq->quota_used = 0;
    dq->queue_state = MS_QUEUE_EMPTY;
}

/* ---- Handle decoding ---- */

static USHORT ms_decode_handle(ULONG handle, LONG *out_idx) {
    ULONG tag = handle & MS_HANDLE_TAG_MASK;
    ULONG raw = handle & MS_HANDLE_IDX_MASK;
    if (raw == 0) {
        return NTC_UNDEFINED;
    }
    if (tag == MS_HANDLE_FCB_TAG) {
        LONG idx = (LONG)(raw - 1U);
        if (idx >= 0 && idx < MSFS_MAX_SLOTS && g_fcbs[idx].in_use) {
            *out_idx = idx;
            return MSFS_NTC_FCB;
        }
    } else if (tag == MS_HANDLE_CCB_TAG) {
        LONG idx = (LONG)(raw - 1U);
        if (idx >= 0 && idx < MSFS_MAX_CLIENTS && g_ccbs[idx].in_use) {
            *out_idx = idx;
            return MSFS_NTC_CCB;
        }
    } else if (tag == MS_HANDLE_VCB_TAG && raw == 1U) {
        *out_idx = 0;
        return MSFS_NTC_VCB;
    } else if (tag == MS_HANDLE_ROOT_TAG && raw == 1U) {
        *out_idx = 0;
        return MSFS_NTC_ROOT_DCB;
    }
    return NTC_UNDEFINED;
}

/* ---- Public lifecycle / utility exports ---- */

WASM_EXPORT
void ms_init(void) {
    g_vcb.initialized = FALSE;
    ms_ensure_init();
}

WASM_EXPORT
void ms_reset(void) {
    ms_init();
}

WASM_EXPORT
BYTE *ms_scratch_buf(void) {
    return g_scratch;
}

WASM_EXPORT
ULONG ms_scratch_size(void) {
    return (ULONG)MSFS_SCRATCH_SIZE;
}

WASM_EXPORT
USHORT ms_get_handle_type(ULONG handle) {
    LONG idx = -1;
    ms_ensure_init();
    return ms_decode_handle(handle, &idx);
}

WASM_EXPORT
BYTE ms_get_node_state(ULONG handle) {
    LONG idx = -1;
    USHORT type;
    ms_ensure_init();
    type = ms_decode_handle(handle, &idx);
    if (type == MSFS_NTC_FCB) {
        return g_fcbs[idx].node_state;
    }
    if (type == MSFS_NTC_CCB) {
        return g_ccbs[idx].node_state;
    }
    return MS_NODE_CLOSING;
}

WASM_EXPORT
ULONG ms_get_slot_count(void) {
    ms_ensure_init();
    return g_vcb.active_fcbs;
}

WASM_EXPORT
ULONG ms_get_client_count(void) {
    ms_ensure_init();
    return g_vcb.active_ccbs;
}

/* ---- Mailslot creation (createms.c:MsCommonCreateMailslot / MsCreateMailslot) ---- */

WASM_EXPORT
NTSTATUS ms_create_mailslot_ex(
    const BYTE *name,
    ULONG name_len,
    ULONG desired_access,
    ULONG share_access,
    ULONG create_disposition,
    ULONG mailslot_quota,
    ULONG max_message_size,
    BYTE timeout_specified,
    LONGLONG read_timeout,
    ULONG *out_handle
) {
    LONG existing;
    ULONG remaining_len = 0;
    LONG slot_idx = -1;
    LONG i;
    ULONG now;
    MS_FCB *fcb;

    ms_ensure_init();
    if (out_handle != NULL) {
        *out_handle = MS_HANDLE_NONE;
    }

    if (name == NULL || name_len <= 1 || name_len >= MSFS_MAX_NAME || name[0] != (BYTE)'\\') {
        return STATUS_OBJECT_NAME_INVALID;
    }

    existing = ms_find_prefix_internal(name, name_len, &remaining_len);
    if (remaining_len == 0) {
        if (existing >= 0) {
            return STATUS_OBJECT_NAME_COLLISION;
        }
        return STATUS_OBJECT_NAME_INVALID;
    }

    if (existing >= 0) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    if (!ms_is_name_valid(name + 1, name_len - 1)) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    if (create_disposition == FILE_OPEN) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    for (i = 0; i < MSFS_MAX_SLOTS; i++) {
        if (!g_fcbs[i].in_use) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    fcb = &g_fcbs[slot_idx];
    ms_zero(fcb, (ULONG)sizeof(*fcb));
    fcb->in_use = TRUE;
    fcb->node_state = MS_NODE_ACTIVE;
    fcb->name_removed = FALSE;
    fcb->node_type = MSFS_NTC_FCB;
    fcb->full_name_len = (USHORT)name_len;
    fcb->ref_count = 1;
    ms_copy(fcb->full_name, name, name_len);

    fcb->read_timeout = timeout_specified ? read_timeout : MAILSLOT_WAIT_FOREVER;
    ms_init_data_queue(&fcb->data_queue, mailslot_quota, max_message_size);
    ms_set_share_access(desired_access, share_access, &fcb->share_access);

    now = ms_next_time();
    fcb->creation_time = now;
    fcb->last_mod_time = now;
    fcb->last_access_time = now;
    fcb->last_change_time = now;

    g_vcb.active_fcbs += 1U;
    if (out_handle != NULL) {
        *out_handle = MS_HANDLE_FCB_TAG | (ULONG)(slot_idx + 1);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ms_create_mailslot(
    const BYTE *name,
    ULONG name_len,
    ULONG desired_access,
    ULONG share_access,
    ULONG create_disposition,
    ULONG mailslot_quota,
    ULONG max_message_size,
    LONGLONG read_timeout,
    ULONG *out_handle
) {
    return ms_create_mailslot_ex(
        name,
        name_len,
        desired_access,
        share_access,
        create_disposition,
        mailslot_quota,
        max_message_size,
        TRUE,
        read_timeout,
        out_handle
    );
}

/* ---- Client open (create.c:MsCommonCreate / MsCreateClientEnd) ---- */

WASM_EXPORT
NTSTATUS ms_open_client(
    const BYTE *name,
    ULONG name_len,
    ULONG desired_access,
    ULONG share_access,
    ULONG *out_handle
) {
    LONG fcb_idx;
    ULONG remaining_len = 0;
    LONG ccb_idx = -1;
    LONG i;
    NTSTATUS status;
    MS_FCB *fcb;
    MS_CCB *ccb;

    ms_ensure_init();
    if (out_handle != NULL) {
        *out_handle = MS_HANDLE_NONE;
    }

    if (name == NULL) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    /* Opening MSFS VCB directly (empty name). */
    if (name_len == 0) {
        if (out_handle != NULL) {
            *out_handle = MS_HANDLE_VCB_TAG | 1U;
        }
        return STATUS_SUCCESS;
    }

    /* Opening root directory ("\"). */
    if (name_len == 1 && name[0] == (BYTE)'\\') {
        if (out_handle != NULL) {
            *out_handle = MS_HANDLE_ROOT_TAG | 1U;
        }
        return STATUS_SUCCESS;
    }

    if (name_len >= MSFS_MAX_NAME || name[0] != (BYTE)'\\') {
        return STATUS_OBJECT_NAME_INVALID;
    }

    fcb_idx = ms_find_prefix_internal(name, name_len, &remaining_len);
    if (remaining_len != 0) {
        if (fcb_idx >= 0) {
            return STATUS_OBJECT_NAME_INVALID;
        }
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    if (fcb_idx < 0) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    fcb = &g_fcbs[fcb_idx];
    if (fcb->node_state != MS_NODE_ACTIVE) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    status = ms_check_share_access(desired_access, share_access, &fcb->share_access, TRUE);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    for (i = 0; i < MSFS_MAX_CLIENTS; i++) {
        if (!g_ccbs[i].in_use) {
            ccb_idx = i;
            break;
        }
    }
    if (ccb_idx < 0) {
        ms_remove_share_access(desired_access, share_access, &fcb->share_access);
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    ccb = &g_ccbs[ccb_idx];
    ms_zero(ccb, (ULONG)sizeof(*ccb));
    ccb->in_use = TRUE;
    ccb->node_state = MS_NODE_ACTIVE;
    ccb->node_type = MSFS_NTC_CCB;
    ccb->fcb_idx = fcb_idx;
    ccb->ref_count = 1;
    ccb->desired_access = desired_access;
    ccb->share_access = share_access;

    fcb->ref_count += 1U;
    g_vcb.active_ccbs += 1U;

    if (out_handle != NULL) {
        *out_handle = MS_HANDLE_CCB_TAG | (ULONG)(ccb_idx + 1);
    }
    return STATUS_SUCCESS;
}

/* ---- Write datagram (write.c:MsCommonWrite / datasup.c:MsAddDataQueueEntry) ---- */

WASM_EXPORT
NTSTATUS ms_write(ULONG handle, const BYTE *data, ULONG len, ULONG *out_written) {
    LONG ccb_idx = -1;
    USHORT type;
    MS_CCB *ccb;
    MS_FCB *fcb;
    MS_DATA_QUEUE *dq;
    LONG entry_idx;
    MS_DATA_ENTRY *entry;
    ULONG data_off = 0;

    ms_ensure_init();
    if (out_written != NULL) {
        *out_written = 0;
    }

    type = ms_decode_handle(handle, &ccb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_CCB) {
        return STATUS_INVALID_PARAMETER;
    }

    ccb = &g_ccbs[ccb_idx];
    if (ccb->node_state != MS_NODE_ACTIVE || ccb->fcb_idx < 0 || ccb->fcb_idx >= MSFS_MAX_SLOTS) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    fcb = &g_fcbs[ccb->fcb_idx];
    if (!fcb->in_use || fcb->node_state != MS_NODE_ACTIVE) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    dq = &fcb->data_queue;
    if (dq->maximum_message_size != 0 && len > dq->maximum_message_size) {
        return STATUS_INVALID_PARAMETER;
    }

    if (len > 0 && data == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    /*
     * Enforce explicit mailslot quota directly in wasm32 because there is no
     * process paged-pool quota fallback (PsChargeProcessPagedPoolQuota).
     * A quota of 0 means unlimited within the static arena.
     */
    if (dq->quota != 0) {
        if (len > dq->quota || (dq->quota - dq->quota_used) < len) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }
    }

    entry_idx = ms_alloc_entry();
    if (entry_idx < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    if (!ms_arena_alloc(len, &data_off)) {
        ms_zero(&g_entries[entry_idx], (ULONG)sizeof(MS_DATA_ENTRY));
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    if (len > 0) {
        ms_copy(&g_arena[data_off], data, len);
    }

    entry = &g_entries[entry_idx];
    entry->from = (dq->quota != 0) ? MS_FROM_MAILSLOT_QUOTA : MS_FROM_USER_QUOTA;
    entry->data_offset = data_off;
    entry->data_size = len;
    entry->prev_idx = dq->tail_idx;
    entry->next_idx = -1;

    if (dq->tail_idx >= 0) {
        g_entries[dq->tail_idx].next_idx = entry_idx;
    } else {
        dq->head_idx = entry_idx;
    }
    dq->tail_idx = entry_idx;
    dq->queue_state = MS_QUEUE_WRITE_ENTRIES;
    dq->bytes_in_queue += len;
    dq->entries_in_queue += 1U;
    dq->quota_used += len;
    fcb->last_mod_time = ms_next_time();

    if (out_written != NULL) {
        *out_written = len;
    }
    return STATUS_SUCCESS;
}

/* ---- Read / Peek datagram (read.c / readsup.c / fscontrl.c) ---- */

static NTSTATUS ms_read_or_peek(
    ULONG handle,
    BOOLEAN is_peek,
    BYTE *buf,
    ULONG buf_len,
    ULONG *out_read,
    ULONG *out_avail,
    ULONG *out_num_msgs,
    ULONG *out_next_len
) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;
    MS_DATA_QUEUE *dq;
    MS_DATA_ENTRY *entry;
    ULONG msg_len;
    ULONG amount;
    NTSTATUS status;

    ms_ensure_init();
    if (out_read != NULL) {
        *out_read = 0;
    }
    if (out_avail != NULL) {
        *out_avail = 0;
    }
    if (out_num_msgs != NULL) {
        *out_num_msgs = 0;
    }
    if (out_next_len != NULL) {
        *out_next_len = 0;
    }

    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    if (fcb->node_state != MS_NODE_ACTIVE) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    dq = &fcb->data_queue;
    if (dq->queue_state != MS_QUEUE_WRITE_ENTRIES || dq->head_idx < 0) {
        if (is_peek) {
            return STATUS_SUCCESS;
        }
        if (fcb->read_timeout == 0) {
            return STATUS_IO_TIMEOUT;
        }
        return STATUS_PENDING;
    }

    entry = &g_entries[dq->head_idx];
    msg_len = entry->data_size;

    if (out_avail != NULL) {
        *out_avail = dq->bytes_in_queue;
    }
    if (out_num_msgs != NULL) {
        *out_num_msgs = dq->entries_in_queue;
    }
    if (out_next_len != NULL) {
        *out_next_len = msg_len;
    }

    if (buf_len < msg_len) {
        if (!is_peek) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        status = STATUS_BUFFER_OVERFLOW;
        amount = buf_len;
    } else {
        status = STATUS_SUCCESS;
        amount = msg_len;
    }

    if (amount > 0) {
        if (buf == NULL) {
            return STATUS_INVALID_PARAMETER;
        }
        ms_copy(buf, &g_arena[entry->data_offset], amount);
    }

    if (out_read != NULL) {
        *out_read = amount;
    }

    if (!is_peek && msg_len <= buf_len) {
        ms_remove_head_entry(dq);
        fcb->last_access_time = ms_next_time();
    }

    return status;
}

WASM_EXPORT
NTSTATUS ms_read(ULONG handle, BYTE *buf, ULONG buf_len, ULONG *out_read) {
    return ms_read_or_peek(handle, FALSE, buf, buf_len, out_read, NULL, NULL, NULL);
}

WASM_EXPORT
NTSTATUS ms_peek(
    ULONG handle,
    BYTE *buf,
    ULONG buf_len,
    ULONG *out_read,
    ULONG *out_avail,
    ULONG *out_num_msgs,
    ULONG *out_next_len
) {
    return ms_read_or_peek(handle, TRUE, buf, buf_len, out_read, out_avail, out_num_msgs, out_next_len);
}

/* ---- Query / Set mailslot info (fileinfo.c) ---- */

WASM_EXPORT
NTSTATUS ms_get_mailslot_info(
    ULONG handle,
    ULONG *out_max_msg_size,
    ULONG *out_next_size,
    ULONG *out_msg_count,
    LONGLONG *out_read_timeout
) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;
    MS_DATA_QUEUE *dq;

    ms_ensure_init();
    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    if (fcb->node_state != MS_NODE_ACTIVE) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    dq = &fcb->data_queue;
    if (out_max_msg_size != NULL) {
        *out_max_msg_size = dq->maximum_message_size;
    }
    if (out_msg_count != NULL) {
        *out_msg_count = dq->entries_in_queue;
    }
    if (out_read_timeout != NULL) {
        *out_read_timeout = fcb->read_timeout;
    }
    if (out_next_size != NULL) {
        if (dq->entries_in_queue == 0 || dq->head_idx < 0) {
            *out_next_size = MAILSLOT_NO_MESSAGE;
        } else {
            *out_next_size = g_entries[dq->head_idx].data_size;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ms_get_mailslot_quota(
    ULONG handle,
    ULONG *out_quota,
    ULONG *out_quota_used,
    ULONG *out_bytes_in_queue
) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;
    MS_DATA_QUEUE *dq;

    ms_ensure_init();
    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    dq = &fcb->data_queue;
    if (out_quota != NULL) {
        *out_quota = dq->quota;
    }
    if (out_quota_used != NULL) {
        *out_quota_used = dq->quota_used;
    }
    if (out_bytes_in_queue != NULL) {
        *out_bytes_in_queue = dq->bytes_in_queue;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ms_set_mailslot_info(ULONG handle, LONGLONG read_timeout) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;

    ms_ensure_init();
    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    if (fcb->node_state != MS_NODE_ACTIVE) {
        return STATUS_FILE_FORCED_CLOSED;
    }

    fcb->read_timeout = read_timeout;
    fcb->last_change_time = ms_next_time();
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ms_query_name(ULONG handle, BYTE *buf, ULONG buf_len, ULONG *out_len) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;
    ULONG n;
    NTSTATUS status;

    ms_ensure_init();
    if (out_len != NULL) {
        *out_len = 0;
    }
    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    n = (ULONG)fcb->full_name_len;
    if (buf_len >= n) {
        status = STATUS_SUCCESS;
    } else {
        n = buf_len;
        status = STATUS_BUFFER_OVERFLOW;
    }
    if (n > 0 && buf != NULL) {
        ms_copy(buf, fcb->full_name, n);
    }
    if (out_len != NULL) {
        *out_len = n;
    }
    return status;
}

WASM_EXPORT
NTSTATUS ms_query_standard_info(
    ULONG handle,
    ULONG *out_alloc_size,
    ULONG *out_eof,
    ULONG *out_links,
    BYTE *out_delete_pending
) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;

    ms_ensure_init();
    type = ms_decode_handle(handle, &fcb_idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_FILE_FORCED_CLOSED;
    }
    if (type != MSFS_NTC_FCB) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb = &g_fcbs[fcb_idx];
    if (out_alloc_size != NULL) {
        *out_alloc_size = fcb->data_queue.quota;
    }
    if (out_eof != NULL) {
        *out_eof = fcb->data_queue.bytes_in_queue;
    }
    if (out_links != NULL) {
        *out_links = 1U;
    }
    if (out_delete_pending != NULL) {
        *out_delete_pending = TRUE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
BYTE ms_get_head_entry_from(ULONG handle) {
    LONG fcb_idx = -1;
    USHORT type;
    MS_FCB *fcb;
    ms_ensure_init();
    type = ms_decode_handle(handle, &fcb_idx);
    if (type != MSFS_NTC_FCB) {
        return MS_FROM_MAILSLOT_QUOTA;
    }
    fcb = &g_fcbs[fcb_idx];
    if (fcb->data_queue.head_idx < 0) {
        return MS_FROM_MAILSLOT_QUOTA;
    }
    return g_entries[fcb->data_queue.head_idx].from;
}

/* ---- Cleanup and Close lifecycle (cleanup.c / close.c) ---- */

WASM_EXPORT
NTSTATUS ms_cleanup(ULONG handle) {
    LONG idx = -1;
    USHORT type;
    LONG i;

    ms_ensure_init();
    type = ms_decode_handle(handle, &idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_INVALID_HANDLE;
    }

    if (type == MSFS_NTC_FCB) {
        MS_FCB *fcb = &g_fcbs[idx];
        fcb->name_removed = TRUE;
        fcb->node_state = MS_NODE_CLOSING;
        ms_purge_data_queue(&fcb->data_queue);
        for (i = 0; i < MSFS_MAX_CLIENTS; i++) {
            if (g_ccbs[i].in_use && g_ccbs[i].fcb_idx == idx) {
                g_ccbs[i].node_state = MS_NODE_CLOSING;
            }
        }
        return STATUS_SUCCESS;
    }

    if (type == MSFS_NTC_CCB) {
        MS_CCB *ccb = &g_ccbs[idx];
        if (ccb->node_state == MS_NODE_ACTIVE && ccb->fcb_idx >= 0 && ccb->fcb_idx < MSFS_MAX_SLOTS) {
            ms_remove_share_access(ccb->desired_access, ccb->share_access, &g_fcbs[ccb->fcb_idx].share_access);
        }
        ccb->node_state = MS_NODE_CLOSING;
        return STATUS_SUCCESS;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ms_close(ULONG handle) {
    LONG idx = -1;
    USHORT type;

    ms_ensure_init();
    type = ms_decode_handle(handle, &idx);
    if (type == NTC_UNDEFINED) {
        return STATUS_INVALID_HANDLE;
    }

    if (type == MSFS_NTC_FCB) {
        MS_FCB *fcb = &g_fcbs[idx];
        if (fcb->node_state == MS_NODE_ACTIVE) {
            ms_cleanup(handle);
        }
        if (fcb->ref_count > 0) {
            fcb->ref_count -= 1U;
        }
        if (fcb->ref_count == 0) {
            ms_zero(fcb, (ULONG)sizeof(*fcb));
            if (g_vcb.active_fcbs > 0) {
                g_vcb.active_fcbs -= 1U;
            }
        }
        return STATUS_SUCCESS;
    }

    if (type == MSFS_NTC_CCB) {
        MS_CCB *ccb = &g_ccbs[idx];
        LONG fcb_idx = ccb->fcb_idx;
        if (ccb->node_state == MS_NODE_ACTIVE) {
            ms_cleanup(handle);
        }
        ms_zero(ccb, (ULONG)sizeof(*ccb));
        if (g_vcb.active_ccbs > 0) {
            g_vcb.active_ccbs -= 1U;
        }
        if (fcb_idx >= 0 && fcb_idx < MSFS_MAX_SLOTS && g_fcbs[fcb_idx].in_use) {
            MS_FCB *fcb = &g_fcbs[fcb_idx];
            if (fcb->ref_count > 0) {
                fcb->ref_count -= 1U;
            }
            if (fcb->ref_count == 0) {
                ms_zero(fcb, (ULONG)sizeof(*fcb));
                if (g_vcb.active_fcbs > 0) {
                    g_vcb.active_fcbs -= 1U;
                }
            }
        }
        return STATUS_SUCCESS;
    }

    return STATUS_SUCCESS;
}
