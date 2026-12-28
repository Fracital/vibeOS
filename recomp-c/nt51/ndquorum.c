/*
 * NT 5.1 Cluster Majority Node Set Quorum DLL (ndquorum)
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/ndquorum/:
 *   - crs.h / crs.c: Consistency Replica Set (CRS) log framing, epoch/seq, quorum, recovery
 *   - fs.h / fsapi.h / fsp.h / fs.c: filesystem flags, handle/volume state, arbitration
 *   - fsutil.c: object ID and attribute helpers
 *   - replay.c: FsReplayXid, FsQueryXid, FsCrsCallback
 *   - undo.c: FsUndoXid
 *   - majoritynodeset.c: MajorityNodeSet resource lifecycle state machine
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NTSTATUS constants used by ndquorum ---- */
#define NDQ_ERROR_SUCCESS            0U
#define NDQ_ERROR_INVALID_PARAMETER  87U
#define NDQ_ERROR_BAD_LENGTH         24U
#define NDQ_ERROR_BAD_FORMAT         11U
#define NDQ_ERROR_WRITE_PROTECT      19U
#define NDQ_ERROR_HANDLE_EOF         38U
#define NDQ_ERROR_NOT_FOUND          1168U
#define NDQ_ERROR_BUSY               170U
#define NDQ_ERROR_INTERNAL_ERROR     1359U
#define NDQ_ERROR_LOCK_VIOLATION     33U

#define NDQ_STATUS_SUCCESS                0x00000000U
#define NDQ_STATUS_OBJECT_PATH_NOT_FOUND  0xC000003AU
#define NDQ_STATUS_CANCELLED              0xC0000120U
#define NDQ_STATUS_TRANSACTION_ABORTED    0xC000020AU
#define NDQ_STATUS_NOT_FOUND              0xC0000225U
#define NDQ_STATUS_NO_MORE_FILES          0x80000006U

/* ---- crs.h constants ---- */
#define CRS_VERSION            1U
/* crs.h: #define CRS_TAG ((CRS_VERSION << 24) | ('crs')) */
#define CRS_TAG                ((CRS_VERSION << 24) | 0x00637273U)
#define CRS_RECORD_SZ          64U
#define CRS_SECTOR_SZ          512U
#define CRS_RECORDS_PER_SECTOR (CRS_SECTOR_SZ / CRS_RECORD_SZ)
#define CRS_SECTOR_MASK        (CRS_RECORDS_PER_SECTOR - 1U)
#define CRS_MAX_GROUP_SZ       16U

#define CRS_PREPARE  0x01U
#define CRS_COMMIT   0x02U
#define CRS_ABORT    0x04U
#define CRS_EPOCH    0x08U
#define CRS_DUBIOUS  0x10U

#define CRS_STATE_INIT      0U
#define CRS_STATE_RECOVERY  1U
#define CRS_STATE_READ      2U
#define CRS_STATE_WRITE     3U

#define CRS_ACTION_REPLAY   0U
#define CRS_ACTION_UNDO     1U
#define CRS_ACTION_COPY     2U
#define CRS_ACTION_QUERY    3U
#define CRS_ACTION_DONE     4U
#define CRS_ACTION_COUNT    5U

/* ---- fsapi.h constants ---- */
#define FS_MAX_NODES        17U
#define FS_CRS_NUM_SECTORS  16U

/* ---- fs.h constants ---- */
#define DISP_CREATE_NEW         0x10000000U
#define DISP_CREATE_ALWAYS      0x20000000U
#define DISP_OPEN_EXISTING      0x30000000U
#define DISP_OPEN_ALWAYS        0x40000000U
#define DISP_TRUNCATE_EXISTING  0x50000000U
#define DISP_DIRECTORY          0x60000000U
#define FS_DISP_MASK            0x70000000U

#define ACCESS_READ             0x00010000U
#define ACCESS_WRITE            0x00020000U
#define FS_ACCESS_MASK          0x00030000U

#define CACHE_WRITE_THROUGH     0x01000000U
#define CACHE_NO_BUFFERING      0x02000000U
#define FS_CACHE_MASK           0x03000000U

#define SHARE_READ              0x00100000U
#define SHARE_WRITE             0x00200000U
#define FS_SHARE_MASK           0x00300000U

#define ATTR_READONLY           0x00000001U
#define ATTR_HIDDEN             0x00000002U
#define ATTR_SYSTEM             0x00000004U
#define ATTR_DIRECTORY          0x00000010U
#define ATTR_ARCHIVE            0x00000020U
#define ATTR_COMPRESSED         0x00000800U
#define ATTR_OFFLINE            0x00001000U
#define ATTR_SYMLINK            0x00002000U

/* NT FILE_* constants mapped in fs.c */
#define NT_FILE_CREATE                   2U
#define NT_FILE_OPEN                     1U
#define NT_FILE_OPEN_IF                  3U
#define NT_FILE_OVERWRITE                4U
#define NT_FILE_DIRECTORY_FILE           0x00000001U
#define NT_FILE_WRITE_THROUGH            0x00000002U
#define NT_FILE_NO_INTERMEDIATE_BUFFER   0x00000008U
#define NT_FILE_SYNCHRONOUS_IO_ALERT     0x00000010U

#define NT_FILE_SHARE_READ               0x00000001U
#define NT_FILE_SHARE_WRITE              0x00000002U

#define NT_FILE_READ_ATTRIBUTES          0x00000080U
#define NT_FILE_WRITE_ATTRIBUTES         0x00000100U
#define NT_FILE_READ_EA                  0x00000008U
#define NT_FILE_WRITE_EA                 0x00000010U
#define NT_FILE_GENERIC_READ             0x00120089U
#define NT_FILE_GENERIC_WRITE            0x00120116U

#define NT_FILE_ATTRIBUTE_READONLY       0x00000001U
#define NT_FILE_ATTRIBUTE_HIDDEN         0x00000002U
#define NT_FILE_ATTRIBUTE_SYSTEM         0x00000004U
#define NT_FILE_ATTRIBUTE_DIRECTORY      0x00000010U
#define NT_FILE_ATTRIBUTE_ARCHIVE        0x00000020U
#define NT_FILE_ATTRIBUTE_COMPRESSED     0x00000800U
#define NT_FILE_ATTRIBUTE_OFFLINE        0x00001000U

/* ---- fsp.h constants ---- */
#define FS_CREATE   0U
#define FS_SETATTR  1U
#define FS_WRITE    2U
#define FS_MKDIR    3U
#define FS_REMOVE   4U
#define FS_RENAME   5U

#define FS_LOCK_WAIT    0x1U
#define FS_LOCK_SHARED  0x2U

#define ARB_STATE_IDLE    0U
#define ARB_STATE_BUSY    1U
#define ARB_STATE_CANCEL  2U

/* ---- majoritynodeset.c constants ---- */
#define MNS_PARAM_DEFAULT_ALLOW_REMOTE  0U
#define MNS_ONLINE_PERIOD               4000U
#define MNS_RESERVE_PERIOD              4000U

/* CLUSTER_RESOURCE_STATE from clusapi.h */
#define CLUSTER_RESOURCE_ONLINE           2U
#define CLUSTER_RESOURCE_OFFLINE          3U
#define CLUSTER_RESOURCE_FAILED           4U
#define CLUSTER_RESOURCE_ONLINE_PENDING   129U
#define CLUSTER_RESOURCE_OFFLINE_PENDING  130U

/* ---- Static capacities (no heap) ---- */
#define NDQ_RING_RECORDS  16U
#define NDQ_MAX_OBJS      16U
#define NDQ_MAX_LOCKS     16U

/* ---- Structures mirroring crs.h, fsp.h, majoritynodeset.c ---- */
typedef struct {
    uint32_t epoch_lo;
    uint32_t epoch_hi;
    uint32_t seq_lo;
    uint32_t seq_hi;
    uint32_t state;
    uint32_t tag;
} NdqCrsHdr;

/* Payload mirrors fs_log_rec_t fields used by replay.c and undo.c */
typedef struct {
    NdqCrsHdr hdr;
    uint32_t id0;
    uint32_t id1;
    uint32_t fs_id0;
    uint32_t fs_id1;
    uint32_t command;
    uint32_t flags;
    uint32_t attrib;
    uint32_t offset;
    uint32_t length;
    uint32_t reserved;
} NdqCrsRecord;

typedef struct {
    uint8_t active;
    uint8_t lid;
    uint8_t leader_id;
    uint8_t state;
    uint8_t pending;
    uint8_t pad0;
    uint16_t max_records;
    uint32_t epoch_lo;
    uint32_t epoch_hi;
    uint32_t seq_lo;
    uint32_t seq_hi;
    uint32_t last_record;
    uint32_t flush_count;
    NdqCrsRecord buf[NDQ_RING_RECORDS];
} NdqCrsInfo;

typedef struct {
    uint8_t used;
    uint8_t is_dir;
    uint16_t reserved;
    uint32_t obj_id;
    uint32_t attrib;
    uint32_t length;
} NdqObjEntry;

typedef struct {
    uint8_t used;
    uint8_t shared;
    uint16_t pad;
    uint32_t key;
    uint32_t offset;
    uint32_t length;
} NdqLockEntry;

typedef struct {
    uint32_t read_set;
    uint32_t write_set;
    uint32_t alive_set;
    uint32_t disk_list_sz;
    uint32_t lock_updates;
    uint32_t arb_state;
    uint32_t arb_set;
    uint32_t arb_count;
    uint32_t arb_lost_event;
} NdqVolInfo;

typedef struct {
    uint32_t state;
    uint32_t allow_remote_access;
    uint32_t opened;
    uint32_t online_count;
    uint32_t offline_count;
    uint32_t terminate_count;
    uint32_t arb_time;
} NdqMnsResource;

/* ---- Static module state ---- */
static uint32_t g_forced_quorum_size = 0xFFFFU;
static uint32_t g_last_error = NDQ_ERROR_SUCCESS;
static uint32_t g_write_set = 0U;
static uint32_t g_read_set = 0U;
static uint32_t g_evict_set = 0U;
static uint32_t g_master_id = 0U;
static uint32_t g_action_counts[CRS_ACTION_COUNT];

static NdqCrsInfo g_replicas[FS_MAX_NODES];
static NdqObjEntry g_obj_tables[FS_MAX_NODES][NDQ_MAX_OBJS];
static NdqLockEntry g_locks[NDQ_MAX_LOCKS];
static NdqVolInfo g_vol;
static NdqMnsResource g_mns;

/* ---- Freestanding byte/record helpers (no memcpy/memset builtins) ---- */
static void ndq_zero_bytes(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0U; i < n; i++) {
        p[i] = 0U;
    }
}

static void ndq_copy_record(NdqCrsRecord *dst, const NdqCrsRecord *src) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0U; i < sizeof(NdqCrsRecord); i++) {
        d[i] = s[i];
    }
}

static int32_t ndq_cmp_es(uint32_t e1_hi, uint32_t e1_lo, uint32_t s1_hi, uint32_t s1_lo,
                          uint32_t e2_hi, uint32_t e2_lo, uint32_t s2_hi, uint32_t s2_lo) {
    if (e1_hi != e2_hi) {
        return (e1_hi > e2_hi) ? 1 : -1;
    }
    if (e1_lo != e2_lo) {
        return (e1_lo > e2_lo) ? 1 : -1;
    }
    if (s1_hi != s2_hi) {
        return (s1_hi > s2_hi) ? 1 : -1;
    }
    if (s1_lo != s2_lo) {
        return (s1_lo > s2_lo) ? 1 : -1;
    }
    return 0;
}

static uint32_t ndq_rec_equal(const NdqCrsRecord *r1, const NdqCrsRecord *r2) {
    return (r1->hdr.seq_hi == r2->hdr.seq_hi &&
            r1->hdr.seq_lo == r2->hdr.seq_lo &&
            r1->hdr.epoch_hi == r2->hdr.epoch_hi &&
            r1->hdr.epoch_lo == r2->hdr.epoch_lo &&
            r1->hdr.state == r2->hdr.state) ? 1U : 0U;
}

static void ndq_inc_u64(uint32_t *hi, uint32_t *lo) {
    uint32_t next = *lo + 1U;
    if (next == 0U) {
        (*hi)++;
    }
    *lo = next;
}

/* ---- Object store helpers for replay.c / undo.c ---- */
static NdqObjEntry *ndq_find_obj(uint32_t nid, uint32_t obj_id) {
    uint32_t i;
    if (nid >= FS_MAX_NODES) {
        return (NdqObjEntry *)0;
    }
    for (i = 0U; i < NDQ_MAX_OBJS; i++) {
        if (g_obj_tables[nid][i].used && g_obj_tables[nid][i].obj_id == obj_id) {
            return &g_obj_tables[nid][i];
        }
    }
    return (NdqObjEntry *)0;
}

static NdqObjEntry *ndq_alloc_obj(uint32_t nid, uint32_t obj_id) {
    uint32_t i;
    NdqObjEntry *existing = ndq_find_obj(nid, obj_id);
    if (existing != (NdqObjEntry *)0) {
        return existing;
    }
    if (nid >= FS_MAX_NODES) {
        return (NdqObjEntry *)0;
    }
    for (i = 0U; i < NDQ_MAX_OBJS; i++) {
        if (!g_obj_tables[nid][i].used) {
            g_obj_tables[nid][i].used = 1U;
            g_obj_tables[nid][i].obj_id = obj_id;
            g_obj_tables[nid][i].is_dir = 0U;
            g_obj_tables[nid][i].attrib = 0U;
            g_obj_tables[nid][i].length = 0U;
            return &g_obj_tables[nid][i];
        }
    }
    return (NdqObjEntry *)0;
}

static uint32_t ndq_copy_obj_table(uint32_t dst_nid, uint32_t src_nid) {
    uint32_t i;
    if (dst_nid >= FS_MAX_NODES || src_nid >= FS_MAX_NODES) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
    for (i = 0U; i < NDQ_MAX_OBJS; i++) {
        g_obj_tables[dst_nid][i].used = g_obj_tables[src_nid][i].used;
        g_obj_tables[dst_nid][i].is_dir = g_obj_tables[src_nid][i].is_dir;
        g_obj_tables[dst_nid][i].reserved = g_obj_tables[src_nid][i].reserved;
        g_obj_tables[dst_nid][i].obj_id = g_obj_tables[src_nid][i].obj_id;
        g_obj_tables[dst_nid][i].attrib = g_obj_tables[src_nid][i].attrib;
        g_obj_tables[dst_nid][i].length = g_obj_tables[src_nid][i].length;
    }
    return NDQ_STATUS_SUCCESS;
}

/* ---- replay.c: FsQueryXid ---- */
static uint32_t ndq_query_xid_internal(uint32_t nid, const NdqCrsRecord *p) {
    NdqObjEntry *obj;
    g_action_counts[CRS_ACTION_QUERY]++;
    if (nid >= FS_MAX_NODES || !g_replicas[nid].active) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
    switch (p->command) {
    case FS_CREATE:
    case FS_MKDIR:
        obj = ndq_find_obj(nid, p->id0);
        if (obj == (NdqObjEntry *)0) {
            return NDQ_STATUS_CANCELLED;
        }
        return NDQ_STATUS_SUCCESS;
    case FS_REMOVE:
        obj = ndq_find_obj(nid, p->fs_id0);
        if (obj == (NdqObjEntry *)0) {
            return NDQ_STATUS_SUCCESS;
        }
        return NDQ_STATUS_CANCELLED;
    default:
        /* replay.c: cannot determine outcome for other commands */
        return NDQ_STATUS_NOT_FOUND;
    }
}

/* ---- replay.c: FsReplayXid ---- */
static uint32_t ndq_replay_xid_internal(uint32_t nid, uint32_t mid, const NdqCrsRecord *p) {
    NdqObjEntry *src;
    NdqObjEntry *dst;
    uint32_t end_len;
    g_action_counts[CRS_ACTION_REPLAY]++;
    if (nid >= FS_MAX_NODES || mid >= FS_MAX_NODES) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
    if (!g_replicas[nid].active || !g_replicas[mid].active) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }

    switch (p->command) {
    case FS_CREATE:
        src = ndq_find_obj(mid, p->id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst = ndq_alloc_obj(nid, p->id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_TRANSACTION_ABORTED;
        }
        dst->is_dir = 0U;
        dst->attrib = p->attrib;
        dst->length = src->length;
        return NDQ_STATUS_SUCCESS;
    case FS_MKDIR:
        src = ndq_find_obj(mid, p->id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst = ndq_alloc_obj(nid, p->id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_TRANSACTION_ABORTED;
        }
        dst->is_dir = 1U;
        dst->attrib = p->attrib | ATTR_DIRECTORY;
        dst->length = 0U;
        return NDQ_STATUS_SUCCESS;
    case FS_SETATTR:
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst->attrib = p->attrib;
        return NDQ_STATUS_SUCCESS;
    case FS_WRITE:
        src = ndq_find_obj(mid, p->fs_id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_TRANSACTION_ABORTED;
        }
        end_len = p->offset + p->length;
        if (end_len > dst->length) {
            dst->length = end_len;
        }
        if (src->length > dst->length) {
            dst->length = src->length;
        }
        return NDQ_STATUS_SUCCESS;
    case FS_REMOVE:
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst->used = 0U;
        dst->obj_id = 0U;
        dst->length = 0U;
        return NDQ_STATUS_SUCCESS;
    case FS_RENAME:
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_OBJECT_PATH_NOT_FOUND;
        }
        dst->attrib = p->attrib;
        return NDQ_STATUS_SUCCESS;
    default:
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
}

/* ---- undo.c: FsUndoXid ---- */
static uint32_t ndq_undo_xid_internal(uint32_t nid, uint32_t mid, const NdqCrsRecord *p) {
    NdqObjEntry *src;
    NdqObjEntry *dst;
    g_action_counts[CRS_ACTION_UNDO]++;
    if (nid >= FS_MAX_NODES || mid >= FS_MAX_NODES) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
    if (!g_replicas[nid].active || !g_replicas[mid].active) {
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }

    switch (p->command) {
    case FS_CREATE:
    case FS_MKDIR:
        dst = ndq_find_obj(nid, p->id0);
        if (dst != (NdqObjEntry *)0) {
            dst->used = 0U;
            dst->obj_id = 0U;
            dst->length = 0U;
        }
        return NDQ_STATUS_SUCCESS;
    case FS_SETATTR:
        src = ndq_find_obj(mid, p->fs_id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_SUCCESS;
        }
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst != (NdqObjEntry *)0) {
            dst->attrib = src->attrib;
        }
        return NDQ_STATUS_SUCCESS;
    case FS_WRITE:
        src = ndq_find_obj(mid, p->fs_id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_SUCCESS;
        }
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_TRANSACTION_ABORTED;
        }
        dst->length = src->length;
        return NDQ_STATUS_SUCCESS;
    case FS_REMOVE:
        src = ndq_find_obj(mid, p->fs_id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_SUCCESS;
        }
        dst = ndq_alloc_obj(nid, p->fs_id0);
        if (dst == (NdqObjEntry *)0) {
            return NDQ_STATUS_TRANSACTION_ABORTED;
        }
        dst->is_dir = src->is_dir;
        dst->attrib = src->attrib;
        dst->length = src->length;
        return NDQ_STATUS_SUCCESS;
    case FS_RENAME:
        src = ndq_find_obj(mid, p->fs_id0);
        if (src == (NdqObjEntry *)0) {
            return NDQ_STATUS_SUCCESS;
        }
        dst = ndq_find_obj(nid, p->fs_id0);
        if (dst != (NdqObjEntry *)0) {
            dst->attrib = src->attrib;
        }
        return NDQ_STATUS_SUCCESS;
    default:
        return NDQ_STATUS_TRANSACTION_ABORTED;
    }
}

/* ---- crs.c internal helpers ---- */
static uint32_t crsp_append_record(NdqCrsInfo *p, NdqCrsRecord *rr) {
    uint32_t next;
    rr->hdr.tag = CRS_TAG;
    if ((p->last_record & CRS_SECTOR_MASK) == CRS_SECTOR_MASK) {
        p->flush_count++;
    }
    next = p->last_record + 1U;
    if (next == p->max_records) {
        next = 0U;
    }
    p->last_record = next;
    ndq_copy_record(&p->buf[next], rr);
    p->flush_count++;
    p->pending = 0U;
    return NDQ_ERROR_SUCCESS;
}

static uint32_t crsp_next_log_record(NdqCrsInfo *info, const NdqCrsRecord *seq,
                                     NdqCrsRecord *out, uint32_t this_flag) {
    NdqCrsRecord *last;
    uint32_t i;
    int32_t found = -1;

    if (info == (NdqCrsInfo *)0 || out == (NdqCrsRecord *)0 || !info->active) {
        return NDQ_ERROR_INVALID_PARAMETER;
    }
    last = &info->buf[info->last_record];
    if (seq == (const NdqCrsRecord *)0) {
        ndq_copy_record(out, last);
        if (out->hdr.epoch_hi == 0U && out->hdr.epoch_lo == 0U) {
            return NDQ_ERROR_HANDLE_EOF;
        }
        return NDQ_ERROR_SUCCESS;
    }

    if (seq->hdr.epoch_hi == last->hdr.epoch_hi &&
        seq->hdr.epoch_lo == last->hdr.epoch_lo &&
        seq->hdr.seq_hi == last->hdr.seq_hi &&
        seq->hdr.seq_lo == last->hdr.seq_lo) {
        if (this_flag) {
            ndq_copy_record(out, last);
            if (out->hdr.epoch_hi == 0U && out->hdr.epoch_lo == 0U) {
                return NDQ_ERROR_HANDLE_EOF;
            }
            return NDQ_ERROR_SUCCESS;
        }
        return NDQ_ERROR_HANDLE_EOF;
    }

    for (i = 0U; i < info->max_records; i++) {
        if (seq->hdr.epoch_hi == info->buf[i].hdr.epoch_hi &&
            seq->hdr.epoch_lo == info->buf[i].hdr.epoch_lo &&
            seq->hdr.seq_hi == info->buf[i].hdr.seq_hi &&
            seq->hdr.seq_lo == info->buf[i].hdr.seq_lo) {
            found = (int32_t)i;
            break;
        }
    }
    if (found < 0) {
        return NDQ_ERROR_NOT_FOUND;
    }
    i = (uint32_t)found;
    if (!this_flag) {
        i++;
        if (i >= info->max_records) {
            i = 0U;
        }
    }
    ndq_copy_record(out, &info->buf[i]);
    if (out->hdr.epoch_hi == 0U && out->hdr.epoch_lo == 0U) {
        return NDQ_ERROR_HANDLE_EOF;
    }
    return NDQ_ERROR_SUCCESS;
}

static uint32_t crsp_replay(uint32_t nid, uint32_t mid) {
    NdqCrsInfo *info = &g_replicas[nid];
    NdqCrsInfo *minfo = &g_replicas[mid];
    NdqCrsRecord lrec;
    NdqCrsRecord mlrec;
    uint32_t has_p = 0U;
    uint32_t err = NDQ_STATUS_SUCCESS;
    uint32_t guard;

    for (guard = 0U; guard < info->max_records; guard++) {
        has_p = 0U;
        err = crsp_next_log_record(info, (const NdqCrsRecord *)0, &lrec, 0U);
        if (err != NDQ_ERROR_SUCCESS) {
            break;
        }
        err = crsp_next_log_record(minfo, &lrec, &mlrec, 1U);
        if (err == NDQ_ERROR_SUCCESS && mlrec.hdr.state == lrec.hdr.state) {
            has_p = 1U;
            break;
        }
        if (!(lrec.hdr.state & CRS_EPOCH)) {
            if (err == NDQ_ERROR_SUCCESS) {
                err = ndq_undo_xid_internal(nid, mid, &lrec);
            }
        } else {
            err = NDQ_STATUS_SUCCESS;
        }
        if (err == NDQ_STATUS_SUCCESS) {
            info->buf[info->last_record].hdr.state = 0U;
            info->buf[info->last_record].hdr.epoch_lo = 0U;
            info->buf[info->last_record].hdr.epoch_hi = 0U;
            info->buf[info->last_record].hdr.seq_lo = 0U;
            info->buf[info->last_record].hdr.seq_hi = 0U;
            if (info->last_record == 0U) {
                info->last_record = info->max_records;
            }
            info->last_record--;
            info->seq_lo = info->buf[info->last_record].hdr.seq_lo;
            info->seq_hi = info->buf[info->last_record].hdr.seq_hi;
            info->epoch_lo = info->buf[info->last_record].hdr.epoch_lo;
            info->epoch_hi = info->buf[info->last_record].hdr.epoch_hi;
            has_p = 1U;
        } else {
            has_p = 0U;
            break;
        }
        if (info->state != CRS_STATE_RECOVERY) {
            break;
        }
    }

    if (has_p) {
        NdqCrsRecord cursor;
        ndq_copy_record(&cursor, &mlrec);
        for (guard = 0U; guard < minfo->max_records && info->state == CRS_STATE_RECOVERY; guard++) {
            err = crsp_next_log_record(minfo, &cursor, &mlrec, 0U);
            if (err == NDQ_ERROR_HANDLE_EOF) {
                info->seq_lo = info->buf[info->last_record].hdr.seq_lo;
                info->seq_hi = info->buf[info->last_record].hdr.seq_hi;
                info->epoch_lo = info->buf[info->last_record].hdr.epoch_lo;
                info->epoch_hi = info->buf[info->last_record].hdr.epoch_hi;
                g_action_counts[CRS_ACTION_DONE]++;
                return NDQ_STATUS_SUCCESS;
            }
            if (err != NDQ_ERROR_SUCCESS) {
                break;
            }
            ndq_copy_record(&cursor, &mlrec);
            if ((mlrec.hdr.state & CRS_EPOCH) || (mlrec.hdr.state & CRS_ABORT)) {
                err = crsp_append_record(info, &mlrec);
                if (err != NDQ_ERROR_SUCCESS) {
                    break;
                }
                info->seq_lo = mlrec.hdr.seq_lo;
                info->seq_hi = mlrec.hdr.seq_hi;
                info->epoch_lo = mlrec.hdr.epoch_lo;
                info->epoch_hi = mlrec.hdr.epoch_hi;
            } else if (mlrec.hdr.state & CRS_COMMIT) {
                err = ndq_replay_xid_internal(nid, mid, &mlrec);
                if (err == NDQ_STATUS_TRANSACTION_ABORTED) {
                    break;
                }
                err = crsp_append_record(info, &mlrec);
                if (err != NDQ_ERROR_SUCCESS) {
                    break;
                }
                info->seq_lo = mlrec.hdr.seq_lo;
                info->seq_hi = mlrec.hdr.seq_hi;
                info->epoch_lo = mlrec.hdr.epoch_lo;
                info->epoch_hi = mlrec.hdr.epoch_hi;
            } else {
                break;
            }
        }
    }

    /* Full copy fallback (CRS_ACTION_COPY in crs.c) */
    g_action_counts[CRS_ACTION_COPY]++;
    err = ndq_copy_obj_table(nid, mid);
    if (err == NDQ_STATUS_SUCCESS) {
        uint32_t i;
        for (i = 0U; i < minfo->max_records; i++) {
            ndq_copy_record(&info->buf[i], &minfo->buf[i]);
        }
        info->max_records = minfo->max_records;
        info->last_record = minfo->last_record;
        info->seq_lo = info->buf[info->last_record].hdr.seq_lo;
        info->seq_hi = info->buf[info->last_record].hdr.seq_hi;
        info->epoch_lo = info->buf[info->last_record].hdr.epoch_lo;
        info->epoch_hi = info->buf[info->last_record].hdr.epoch_hi;
        info->flush_count++;
        g_action_counts[CRS_ACTION_DONE]++;
    }
    return err;
}

/* ---- Exported constants / diagnostics ---- */
WASM_EXPORT uint32_t ndq_get_version(void) { return CRS_VERSION; }
WASM_EXPORT uint32_t ndq_get_crs_tag(void) { return CRS_TAG; }
WASM_EXPORT uint32_t ndq_get_record_size(void) { return CRS_RECORD_SZ; }
WASM_EXPORT uint32_t ndq_get_sector_size(void) { return CRS_SECTOR_SZ; }
WASM_EXPORT uint32_t ndq_get_max_nodes(void) { return FS_MAX_NODES; }
WASM_EXPORT uint32_t ndq_get_last_error(void) { return g_last_error; }

/* ---- Exported CRS quorum & control ---- */
WASM_EXPORT void crs_set_forced_quorum_size(uint32_t size) {
    g_forced_quorum_size = size;
}

WASM_EXPORT uint32_t crs_get_forced_quorum_size(void) {
    return g_forced_quorum_size;
}

/* crs.h: #define CRS_QUORUM(sz, total) ((sz == total) || (sz > total/2) || ((DWORD)sz > CrsForcedQuorumSize)? 1: 0) */
WASM_EXPORT uint32_t crs_has_quorum(uint32_t sz, uint32_t total) {
    if (total == 0U) {
        return 0U;
    }
    return (sz == total || sz > (total / 2U) || sz > g_forced_quorum_size) ? 1U : 0U;
}

WASM_EXPORT uint32_t crs_popcount(uint32_t mask) {
    uint32_t count = 0U;
    while (mask != 0U) {
        count += (mask & 1U);
        mask >>= 1U;
    }
    return count;
}

WASM_EXPORT uint32_t crs_init_replica(uint32_t nid, uint32_t max_records) {
    uint32_t i;
    NdqCrsInfo *p;
    if (nid >= FS_MAX_NODES || max_records == 0U || max_records > NDQ_RING_RECORDS) {
        g_last_error = NDQ_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    p = &g_replicas[nid];
    ndq_zero_bytes(p, sizeof(NdqCrsInfo));
    ndq_zero_bytes(g_obj_tables[nid], sizeof(g_obj_tables[nid]));
    p->active = 1U;
    p->lid = (uint8_t)nid;
    p->leader_id = 0U;
    p->state = CRS_STATE_INIT;
    p->max_records = (uint16_t)max_records;
    p->last_record = 0U;
    p->epoch_lo = 0U;
    p->epoch_hi = 0U;
    p->seq_lo = 0U;
    p->seq_hi = 0U;
    for (i = 0U; i < max_records; i++) {
        p->buf[i].hdr.tag = CRS_TAG;
        p->buf[i].hdr.state = CRS_COMMIT | CRS_PREPARE | CRS_EPOCH;
    }
    g_last_error = NDQ_ERROR_SUCCESS;
    return NDQ_ERROR_SUCCESS;
}

/* crs.c: CrspFindLast */
WASM_EXPORT uint32_t crs_find_last(uint32_t nid) {
    NdqCrsInfo *p;
    uint32_t i;
    int32_t last_idx = -1;
    if (nid >= FS_MAX_NODES || !g_replicas[nid].active) {
        g_last_error = NDQ_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    p = &g_replicas[nid];
    for (i = 0U; i < p->max_records; i++) {
        NdqCrsRecord *rec = &p->buf[i];
        if (rec->hdr.tag != CRS_TAG) {
            g_last_error = NDQ_ERROR_BAD_FORMAT;
            return g_last_error;
        }
        if (last_idx < 0 ||
            ndq_cmp_es(rec->hdr.epoch_hi, rec->hdr.epoch_lo, rec->hdr.seq_hi, rec->hdr.seq_lo,
                       p->buf[last_idx].hdr.epoch_hi, p->buf[last_idx].hdr.epoch_lo,
                       p->buf[last_idx].hdr.seq_hi, p->buf[last_idx].hdr.seq_lo) > 0) {
            last_idx = (int32_t)i;
        }
    }
    if (last_idx < 0) {
        g_last_error = NDQ_ERROR_BAD_LENGTH;
        return g_last_error;
    }
    for (i = 0U; i < p->max_records; i++) {
        if (!(p->buf[i].hdr.state & (CRS_COMMIT | CRS_ABORT))) {
            if ((int32_t)i != last_idx) {
                g_last_error = NDQ_ERROR_INTERNAL_ERROR;
                return g_last_error;
            }
        }
    }
    p->last_record = (uint32_t)last_idx;
    p->epoch_hi = p->buf[last_idx].hdr.epoch_hi;
    p->epoch_lo = p->buf[last_idx].hdr.epoch_lo;
    p->seq_hi = p->buf[last_idx].hdr.seq_hi;
    p->seq_lo = p->buf[last_idx].hdr.seq_lo;
    g_last_error = NDQ_ERROR_SUCCESS;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t crs_prepare_record(uint32_t nid, uint32_t cmd, uint32_t offset,
                                        uint32_t length, uint32_t flags, uint32_t attrib,
                                        uint32_t id0, uint32_t fs_id0) {
    NdqCrsInfo *info;
    NdqCrsRecord rec;
    uint32_t err;
    if (nid >= FS_MAX_NODES || !g_replicas[nid].active) {
        g_last_error = NDQ_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    info = &g_replicas[nid];
    if (info->state != CRS_STATE_WRITE) {
        g_last_error = NDQ_ERROR_WRITE_PROTECT;
        return g_last_error;
    }
    ndq_zero_bytes(&rec, sizeof(NdqCrsRecord));
    rec.hdr.epoch_hi = info->epoch_hi;
    rec.hdr.epoch_lo = info->epoch_lo;
    rec.hdr.seq_hi = info->seq_hi;
    rec.hdr.seq_lo = info->seq_lo;
    ndq_inc_u64(&rec.hdr.seq_hi, &rec.hdr.seq_lo);
    rec.hdr.state = CRS_PREPARE;
    rec.hdr.tag = CRS_TAG;
    rec.command = cmd;
    rec.offset = offset;
    rec.length = length;
    rec.flags = flags;
    rec.attrib = attrib;
    rec.id0 = id0;
    rec.fs_id0 = fs_id0;
    err = crsp_append_record(info, &rec);
    g_last_error = err;
    return err;
}

WASM_EXPORT uint32_t crs_commit_or_abort(uint32_t nid, uint32_t commit) {
    NdqCrsInfo *info;
    NdqCrsRecord *p;
    uint32_t expected_hi;
    uint32_t expected_lo;
    if (nid >= FS_MAX_NODES || !g_replicas[nid].active) {
        g_last_error = NDQ_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    info = &g_replicas[nid];
    p = &info->buf[info->last_record];
    expected_hi = info->seq_hi;
    expected_lo = info->seq_lo;
    ndq_inc_u64(&expected_hi, &expected_lo);
    if (p->hdr.seq_hi != expected_hi || p->hdr.seq_lo != expected_lo) {
        g_last_error = NDQ_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    if (p->hdr.state & (CRS_COMMIT | CRS_ABORT)) {
        g_last_error = NDQ_ERROR_INTERNAL_ERROR;
        return g_last_error;
    }
    if (commit) {
        p->hdr.state |= CRS_COMMIT;
        info->seq_hi = expected_hi;
        info->seq_lo = expected_lo;
        if (p->command == FS_CREATE || p->command == FS_MKDIR) {
            NdqObjEntry *obj = ndq_alloc_obj(nid, p->id0);
            if (obj != (NdqObjEntry *)0) {
                obj->is_dir = (p->command == FS_MKDIR) ? 1U : 0U;
                obj->attrib = p->attrib;
                obj->length = (p->command == FS_MKDIR) ? 0U : p->length;
            }
        } else if (p->command == FS_SETATTR) {
            NdqObjEntry *obj = ndq_find_obj(nid, p->fs_id0);
            if (obj != (NdqObjEntry *)0) {
                obj->attrib = p->attrib;
            }
        } else if (p->command == FS_WRITE) {
            NdqObjEntry *obj = ndq_find_obj(nid, p->fs_id0);
            if (obj != (NdqObjEntry *)0) {
                uint32_t end_len = p->offset + p->length;
                if (end_len > obj->length) {
                    obj->length = end_len;
                }
            }
        } else if (p->command == FS_REMOVE) {
            NdqObjEntry *obj = ndq_find_obj(nid, p->fs_id0);
            if (obj != (NdqObjEntry *)0) {
                obj->used = 0U;
                obj->obj_id = 0U;
                obj->length = 0U;
            }
        } else if (p->command == FS_RENAME) {
            NdqObjEntry *obj = ndq_find_obj(nid, p->fs_id0);
            if (obj != (NdqObjEntry *)0) {
                obj->attrib = p->attrib;
            }
        }
    } else {
        p->hdr.state |= CRS_ABORT;
        if (info->last_record == 0U) {
            info->last_record = info->max_records;
        }
        info->last_record--;
    }
    info->pending = 1U;
    g_last_error = NDQ_ERROR_SUCCESS;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t crs_can_write(uint32_t nid) {
    if (nid >= FS_MAX_NODES || !g_replicas[nid].active) {
        return 0U;
    }
    return (g_replicas[nid].state == CRS_STATE_WRITE) ? 1U : 0U;
}

WASM_EXPORT uint32_t crs_start(uint32_t alive_set, uint32_t cluster_sz) {
    uint32_t i;
    uint32_t mask;
    uint32_t mid = 0U;
    uint32_t active_set = 0U;
    uint32_t active_sz = 0U;
    uint32_t fail_set = 0U;
    uint32_t status;
    NdqCrsRecord *mlrec = (NdqCrsRecord *)0;

    g_write_set = 0U;
    g_read_set = 0U;
    g_evict_set = 0U;
    g_master_id = 0U;

    if (cluster_sz == 0U || alive_set == 0U) {
        g_last_error = NDQ_ERROR_WRITE_PROTECT;
        return g_last_error;
    }

    /* Select master replica with highest <epoch, seq>, preferring CRS_COMMIT on tie */
    for (i = 0U, mask = alive_set; mask != 0U && i < FS_MAX_NODES; i++, mask >>= 1U) {
        NdqCrsRecord *q;
        if (!(mask & 1U) || !g_replicas[i].active) {
            continue;
        }
        q = &g_replicas[i].buf[g_replicas[i].last_record];
        if (mlrec == (NdqCrsRecord *)0) {
            mid = i;
            mlrec = q;
        } else {
            int32_t cmp = ndq_cmp_es(q->hdr.epoch_hi, q->hdr.epoch_lo, q->hdr.seq_hi, q->hdr.seq_lo,
                                     mlrec->hdr.epoch_hi, mlrec->hdr.epoch_lo, mlrec->hdr.seq_hi, mlrec->hdr.seq_lo);
            if (cmp > 0 || (cmp == 0 && q->hdr.state != mlrec->hdr.state && (q->hdr.state & CRS_COMMIT))) {
                mid = i;
                mlrec = q;
            }
        }
    }

    if (mlrec == (NdqCrsRecord *)0) {
        g_last_error = NDQ_ERROR_WRITE_PROTECT;
        return g_last_error;
    }

    g_replicas[mid].leader_id = (uint8_t)mid;
    /* Resolve in-doubt last record on master via CRS_ACTION_QUERY */
    if (!(mlrec->hdr.state & (CRS_COMMIT | CRS_ABORT))) {
        uint32_t qstatus = ndq_query_xid_internal(mid, mlrec);
        if (qstatus == NDQ_STATUS_SUCCESS) {
            mlrec->hdr.state |= CRS_COMMIT;
        } else if (qstatus == NDQ_STATUS_CANCELLED) {
            mlrec->hdr.state |= CRS_ABORT;
        } else if (qstatus == NDQ_STATUS_NOT_FOUND) {
            mlrec->hdr.state |= (CRS_COMMIT | CRS_DUBIOUS);
        } else {
            g_last_error = NDQ_ERROR_WRITE_PROTECT;
            return g_last_error;
        }
    }

    /* Synchronize and recover replicas */
    for (i = 0U, mask = alive_set; mask != 0U && i < FS_MAX_NODES; i++, mask >>= 1U) {
        NdqCrsInfo *p;
        NdqCrsRecord *q;
        if (!(mask & 1U) || !g_replicas[i].active) {
            continue;
        }
        p = &g_replicas[i];
        p->leader_id = (uint8_t)mid;
        q = &p->buf[p->last_record];
        if (ndq_rec_equal(mlrec, q)) {
            p->state = CRS_STATE_READ;
            active_set |= (1U << i);
            active_sz++;
        } else {
            p->state = CRS_STATE_RECOVERY;
            status = crsp_replay(i, mid);
            if (status != NDQ_STATUS_SUCCESS) {
                fail_set |= (1U << i);
            } else {
                p->state = CRS_STATE_READ;
                active_set |= (1U << i);
                active_sz++;
            }
        }
    }

    g_read_set = active_set;
    if (!crs_has_quorum(active_sz, cluster_sz)) {
        g_evict_set = fail_set;
        g_master_id = 0U;
        g_last_error = NDQ_ERROR_WRITE_PROTECT;
        return g_last_error;
    }

    {
        uint32_t pass_cnt = 0U;
        uint32_t pass_set = 0U;
        for (i = 0U, mask = active_set; mask != 0U && i < FS_MAX_NODES; i++, mask >>= 1U) {
            NdqCrsInfo *p;
            NdqCrsRecord rec;
            if (!(mask & 1U) || !g_replicas[i].active) {
                continue;
            }
            p = &g_replicas[i];
            p->state = CRS_STATE_WRITE;
            ndq_inc_u64(&p->epoch_hi, &p->epoch_lo);
            if (p->epoch_hi == 0U && p->epoch_lo == 0U) {
                p->epoch_lo = 1U;
            }
            p->seq_hi = 0U;
            p->seq_lo = 0U;
            ndq_zero_bytes(&rec, sizeof(NdqCrsRecord));
            rec.hdr.epoch_hi = p->epoch_hi;
            rec.hdr.epoch_lo = p->epoch_lo;
            rec.hdr.seq_hi = p->seq_hi;
            rec.hdr.seq_lo = p->seq_lo;
            rec.hdr.state = CRS_PREPARE | CRS_COMMIT | CRS_EPOCH;
            if (crsp_append_record(p, &rec) == NDQ_ERROR_SUCCESS) {
                pass_cnt++;
                pass_set |= (1U << i);
            } else {
                fail_set |= (1U << i);
            }
        }
        if (!crs_has_quorum(pass_cnt, cluster_sz)) {
            g_write_set = 0U;
            g_evict_set = fail_set;
            g_master_id = 0U;
            g_last_error = NDQ_ERROR_WRITE_PROTECT;
            return g_last_error;
        }
        g_write_set = pass_set;
        g_master_id = mid;
        g_evict_set = fail_set;
        for (i = 0U, mask = alive_set; mask != 0U && i < FS_MAX_NODES; i++, mask >>= 1U) {
            if ((mask & 1U) && g_replicas[i].active) {
                g_replicas[i].leader_id = (uint8_t)mid;
            }
        }
    }

    g_last_error = NDQ_ERROR_SUCCESS;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t crs_get_write_set(void) { return g_write_set; }
WASM_EXPORT uint32_t crs_get_read_set(void) { return g_read_set; }
WASM_EXPORT uint32_t crs_get_evict_set(void) { return g_evict_set; }
WASM_EXPORT uint32_t crs_get_master_id(void) { return g_master_id; }

WASM_EXPORT uint32_t crs_get_action_count(uint32_t action) {
    if (action >= CRS_ACTION_COUNT) {
        return 0U;
    }
    return g_action_counts[action];
}

WASM_EXPORT uint32_t crs_get_replica_epoch(uint32_t nid) {
    return (nid < FS_MAX_NODES) ? g_replicas[nid].epoch_lo : 0U;
}

WASM_EXPORT uint32_t crs_get_replica_seq(uint32_t nid) {
    return (nid < FS_MAX_NODES) ? g_replicas[nid].seq_lo : 0U;
}

WASM_EXPORT uint32_t crs_get_replica_state(uint32_t nid) {
    return (nid < FS_MAX_NODES) ? g_replicas[nid].state : 0U;
}

WASM_EXPORT uint32_t crs_get_replica_leader(uint32_t nid) {
    return (nid < FS_MAX_NODES) ? g_replicas[nid].leader_id : 0U;
}

WASM_EXPORT uint32_t crs_get_last_record_idx(uint32_t nid) {
    return (nid < FS_MAX_NODES) ? g_replicas[nid].last_record : 0U;
}

WASM_EXPORT uint32_t crs_get_record_state(uint32_t nid, uint32_t idx) {
    if (nid >= FS_MAX_NODES || idx >= g_replicas[nid].max_records) {
        return 0U;
    }
    return g_replicas[nid].buf[idx].hdr.state;
}

WASM_EXPORT uint32_t crs_get_record_tag(uint32_t nid, uint32_t idx) {
    if (nid >= FS_MAX_NODES || idx >= g_replicas[nid].max_records) {
        return 0U;
    }
    return g_replicas[nid].buf[idx].hdr.tag;
}

/* ---- fs.c: parameter decoding and attribute translation ---- */
WASM_EXPORT uint32_t fs_decode_disp(uint32_t flags) {
    switch (flags & FS_DISP_MASK) {
    case DISP_DIRECTORY:
    case DISP_CREATE_NEW:        return NT_FILE_CREATE;
    case DISP_CREATE_ALWAYS:     return NT_FILE_OPEN_IF;
    case DISP_OPEN_EXISTING:     return NT_FILE_OPEN;
    case DISP_OPEN_ALWAYS:       return NT_FILE_OPEN_IF;
    case DISP_TRUNCATE_EXISTING: return NT_FILE_OVERWRITE;
    default: return 0U;
    }
}

WASM_EXPORT uint32_t fs_decode_access(uint32_t flags) {
    uint32_t access = ((flags & FS_DISP_MASK) == DISP_DIRECTORY)
        ? (NT_FILE_GENERIC_READ | NT_FILE_GENERIC_WRITE)
        : (NT_FILE_READ_ATTRIBUTES | NT_FILE_WRITE_ATTRIBUTES);
    if (flags & ACCESS_READ) {
        access |= NT_FILE_GENERIC_READ;
    }
    if (flags & ACCESS_WRITE) {
        access |= NT_FILE_GENERIC_WRITE;
    }
    access |= (NT_FILE_READ_EA | NT_FILE_WRITE_EA);
    return access;
}

WASM_EXPORT uint32_t fs_decode_share(uint32_t flags) {
    uint32_t share = NT_FILE_SHARE_READ;
    if (flags & SHARE_READ) {
        share |= NT_FILE_SHARE_READ;
    }
    if (flags & SHARE_WRITE) {
        share |= NT_FILE_SHARE_WRITE;
    }
    return share;
}

WASM_EXPORT uint32_t fs_decode_flags(uint32_t flags) {
    uint32_t x = 0U;
    if ((flags & FS_DISP_MASK) == DISP_DIRECTORY) {
        x = NT_FILE_DIRECTORY_FILE | NT_FILE_SYNCHRONOUS_IO_ALERT;
    }
    if ((flags & FS_CACHE_MASK) == CACHE_WRITE_THROUGH) {
        x |= NT_FILE_WRITE_THROUGH;
    }
    if ((flags & FS_CACHE_MASK) == CACHE_NO_BUFFERING) {
        x |= NT_FILE_NO_INTERMEDIATE_BUFFER;
    }
    return x;
}

WASM_EXPORT uint32_t fs_attr_to_win32(uint32_t attr) {
    uint32_t a = 0U;
    if (attr & ATTR_READONLY)   a |= NT_FILE_ATTRIBUTE_READONLY;
    if (attr & ATTR_HIDDEN)     a |= NT_FILE_ATTRIBUTE_HIDDEN;
    if (attr & ATTR_SYSTEM)     a |= NT_FILE_ATTRIBUTE_SYSTEM;
    if (attr & ATTR_ARCHIVE)    a |= NT_FILE_ATTRIBUTE_ARCHIVE;
    if (attr & ATTR_DIRECTORY)  a |= NT_FILE_ATTRIBUTE_DIRECTORY;
    if (attr & ATTR_COMPRESSED) a |= NT_FILE_ATTRIBUTE_COMPRESSED;
    if (attr & ATTR_OFFLINE)    a |= NT_FILE_ATTRIBUTE_OFFLINE;
    return a;
}

WASM_EXPORT uint32_t fs_win32_to_attr(uint32_t a) {
    uint32_t attr = 0U;
    if (a & NT_FILE_ATTRIBUTE_READONLY)   attr |= ATTR_READONLY;
    if (a & NT_FILE_ATTRIBUTE_HIDDEN)     attr |= ATTR_HIDDEN;
    if (a & NT_FILE_ATTRIBUTE_SYSTEM)     attr |= ATTR_SYSTEM;
    if (a & NT_FILE_ATTRIBUTE_ARCHIVE)    attr |= ATTR_ARCHIVE;
    if (a & NT_FILE_ATTRIBUTE_DIRECTORY)  attr |= ATTR_DIRECTORY;
    if (a & NT_FILE_ATTRIBUTE_COMPRESSED) attr |= ATTR_COMPRESSED;
    if (a & NT_FILE_ATTRIBUTE_OFFLINE)    attr |= ATTR_OFFLINE;
    return attr;
}

/* fsp.h: #define FS_BUILD_LOCK_KEY(uid,nid,fid) ((uid << 16) | fid) */
WASM_EXPORT uint32_t fs_build_lock_key(uint32_t uid, uint32_t fid) {
    return ((uid << 16U) | (fid & 0xFFFFU));
}

/* ---- fsp.h / fs.c: volume arbitration and byte-range locks ---- */
WASM_EXPORT void fsp_vol_init(uint32_t cluster_sz) {
    ndq_zero_bytes(&g_vol, sizeof(NdqVolInfo));
    ndq_zero_bytes(g_locks, sizeof(g_locks));
    g_vol.disk_list_sz = cluster_sz;
    g_vol.arb_state = ARB_STATE_IDLE;
}

WASM_EXPORT uint32_t fsp_arb_start(uint32_t mask) {
    if (g_vol.arb_state == ARB_STATE_BUSY) {
        return NDQ_ERROR_BUSY;
    }
    g_vol.arb_state = ARB_STATE_BUSY;
    g_vol.arb_set = mask;
    g_vol.arb_count = crs_popcount(mask);
    g_vol.arb_lost_event = 0U;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fsp_arb_cancel(void) {
    if (g_vol.arb_state == ARB_STATE_BUSY) {
        g_vol.arb_state = ARB_STATE_CANCEL;
    }
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fsp_arb_finish(void) {
    if (g_vol.arb_state == ARB_STATE_CANCEL) {
        g_vol.arb_state = ARB_STATE_IDLE;
        g_vol.arb_set = 0U;
        g_vol.arb_count = 0U;
        return NDQ_STATUS_CANCELLED;
    }
    if (g_vol.arb_state != ARB_STATE_BUSY) {
        return NDQ_ERROR_INVALID_PARAMETER;
    }
    g_vol.alive_set = g_vol.arb_set;
    if (crs_start(g_vol.alive_set, g_vol.disk_list_sz) == NDQ_ERROR_SUCCESS) {
        g_vol.read_set = g_read_set;
        g_vol.write_set = g_write_set;
        g_vol.arb_state = ARB_STATE_IDLE;
        return NDQ_ERROR_SUCCESS;
    }
    g_vol.read_set = g_read_set;
    g_vol.write_set = 0U;
    g_vol.arb_lost_event = 1U;
    g_vol.arb_state = ARB_STATE_IDLE;
    return NDQ_ERROR_WRITE_PROTECT;
}

WASM_EXPORT uint32_t fsp_arb_get_state(void) { return g_vol.arb_state; }
WASM_EXPORT uint32_t fsp_arb_get_set(void) { return g_vol.arb_set; }
WASM_EXPORT uint32_t fsp_get_alive_set(void) { return g_vol.alive_set; }
WASM_EXPORT uint32_t fsp_get_lost_event(void) { return g_vol.arb_lost_event; }

WASM_EXPORT uint32_t fsp_is_quorum(void) {
    return crs_has_quorum(crs_popcount(g_vol.write_set), g_vol.disk_list_sz);
}

WASM_EXPORT uint32_t fsp_evict(uint32_t mask, uint32_t is_alive) {
    uint32_t err;
    if (!is_alive) {
        return NDQ_ERROR_SUCCESS;
    }
    g_vol.alive_set &= ~mask;
    err = crs_start(g_vol.alive_set, g_vol.disk_list_sz);
    g_vol.read_set = g_read_set;
    g_vol.write_set = g_write_set;
    if (err == NDQ_ERROR_WRITE_PROTECT) {
        g_vol.arb_lost_event = 1U;
    }
    return err;
}

WASM_EXPORT uint32_t fsp_join(uint32_t mask) {
    uint32_t err;
    g_vol.alive_set |= mask;
    err = crs_start(g_vol.alive_set, g_vol.disk_list_sz);
    g_vol.read_set = g_read_set;
    g_vol.write_set = g_write_set;
    if (g_evict_set != 0U) {
        return fsp_evict(g_evict_set, 1U);
    }
    return err;
}

WASM_EXPORT uint32_t fs_lock_range(uint32_t key, uint32_t offset, uint32_t length, uint32_t flags) {
    uint32_t i;
    uint32_t end = offset + length;
    uint32_t shared = (flags & FS_LOCK_SHARED) ? 1U : 0U;
    int32_t free_idx = -1;
    for (i = 0U; i < NDQ_MAX_LOCKS; i++) {
        if (g_locks[i].used) {
            uint32_t l_end = g_locks[i].offset + g_locks[i].length;
            uint32_t overlaps = (offset < l_end && g_locks[i].offset < end) ? 1U : 0U;
            if (overlaps && (!shared || !g_locks[i].shared)) {
                return NDQ_ERROR_LOCK_VIOLATION;
            }
        } else if (free_idx < 0) {
            free_idx = (int32_t)i;
        }
    }
    if (free_idx < 0) {
        return NDQ_STATUS_NO_MORE_FILES;
    }
    g_locks[free_idx].used = 1U;
    g_locks[free_idx].shared = (uint8_t)shared;
    g_locks[free_idx].key = key;
    g_locks[free_idx].offset = offset;
    g_locks[free_idx].length = length;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fs_unlock_range(uint32_t key, uint32_t offset, uint32_t length) {
    uint32_t i;
    for (i = 0U; i < NDQ_MAX_LOCKS; i++) {
        if (g_locks[i].used && g_locks[i].key == key &&
            g_locks[i].offset == offset && g_locks[i].length == length) {
            g_locks[i].used = 0U;
            return NDQ_ERROR_SUCCESS;
        }
    }
    return NDQ_ERROR_NOT_FOUND;
}

/* ---- Direct replay/undo/query test exports ---- */
WASM_EXPORT uint32_t ndq_replica_has_obj(uint32_t nid, uint32_t obj_id) {
    return (ndq_find_obj(nid, obj_id) != (NdqObjEntry *)0) ? 1U : 0U;
}

WASM_EXPORT uint32_t ndq_replica_obj_len(uint32_t nid, uint32_t obj_id) {
    NdqObjEntry *obj = ndq_find_obj(nid, obj_id);
    return (obj != (NdqObjEntry *)0) ? obj->length : 0U;
}

WASM_EXPORT uint32_t ndq_replay_op(uint32_t nid, uint32_t mid, uint32_t cmd,
                                   uint32_t obj_id, uint32_t offset, uint32_t length, uint32_t attrib) {
    NdqCrsRecord rec;
    ndq_zero_bytes(&rec, sizeof(NdqCrsRecord));
    rec.command = cmd;
    rec.id0 = obj_id;
    rec.fs_id0 = obj_id;
    rec.offset = offset;
    rec.length = length;
    rec.attrib = attrib;
    return ndq_replay_xid_internal(nid, mid, &rec);
}

WASM_EXPORT uint32_t ndq_undo_op(uint32_t nid, uint32_t mid, uint32_t cmd,
                                 uint32_t obj_id, uint32_t attrib) {
    NdqCrsRecord rec;
    ndq_zero_bytes(&rec, sizeof(NdqCrsRecord));
    rec.command = cmd;
    rec.id0 = obj_id;
    rec.fs_id0 = obj_id;
    rec.attrib = attrib;
    return ndq_undo_xid_internal(nid, mid, &rec);
}

/* ---- majoritynodeset.c resource lifecycle ---- */
WASM_EXPORT uint32_t mns_open(uint32_t cluster_sz) {
    ndq_zero_bytes(&g_mns, sizeof(NdqMnsResource));
    g_mns.opened = 1U;
    g_mns.state = CLUSTER_RESOURCE_OFFLINE;
    g_mns.allow_remote_access = MNS_PARAM_DEFAULT_ALLOW_REMOTE;
    g_mns.arb_time = MNS_ONLINE_PERIOD;
    fsp_vol_init(cluster_sz);
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t mns_online(uint32_t alive_mask) {
    uint32_t err;
    if (!g_mns.opened) {
        return NDQ_ERROR_INVALID_PARAMETER;
    }
    g_mns.state = CLUSTER_RESOURCE_ONLINE_PENDING;
    fsp_arb_start(alive_mask);
    err = fsp_arb_finish();
    if (err == NDQ_ERROR_SUCCESS) {
        g_mns.state = CLUSTER_RESOURCE_ONLINE;
        g_mns.online_count++;
    } else {
        g_mns.state = CLUSTER_RESOURCE_FAILED;
    }
    return err;
}

WASM_EXPORT uint32_t mns_offline(void) {
    if (!g_mns.opened) {
        return NDQ_ERROR_INVALID_PARAMETER;
    }
    g_mns.state = CLUSTER_RESOURCE_OFFLINE_PENDING;
    g_vol.write_set = 0U;
    g_vol.read_set = 0U;
    g_mns.state = CLUSTER_RESOURCE_OFFLINE;
    g_mns.offline_count++;
    return NDQ_ERROR_SUCCESS;
}

WASM_EXPORT void mns_terminate(void) {
    if (!g_mns.opened) {
        return;
    }
    g_vol.write_set = 0U;
    g_vol.read_set = 0U;
    g_vol.alive_set = 0U;
    g_mns.state = CLUSTER_RESOURCE_OFFLINE;
    g_mns.terminate_count++;
}

WASM_EXPORT void mns_close(void) {
    mns_terminate();
    g_mns.opened = 0U;
}

WASM_EXPORT uint32_t mns_looks_alive(void) {
    return (g_mns.opened && g_mns.state == CLUSTER_RESOURCE_ONLINE) ? 1U : 0U;
}

WASM_EXPORT uint32_t mns_is_alive(void) {
    return (mns_looks_alive() && fsp_is_quorum()) ? 1U : 0U;
}

WASM_EXPORT uint32_t mns_get_state(void) { return g_mns.state; }
WASM_EXPORT void mns_set_allow_remote(uint32_t val) { g_mns.allow_remote_access = val; }
WASM_EXPORT uint32_t mns_get_allow_remote(void) { return g_mns.allow_remote_access; }
WASM_EXPORT uint32_t mns_get_online_period(void) { return MNS_ONLINE_PERIOD; }
WASM_EXPORT uint32_t mns_get_reserve_period(void) { return MNS_RESERVE_PERIOD; }
