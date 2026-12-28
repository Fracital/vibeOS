/*
 * NT 5.1 (Windows XP) Named Pipe Filesystem driver (base/fs/npfs)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/npfs/nodetype.h:  NPFS_NTC_VCB, NPFS_NTC_ROOT_DCB, NPFS_NTC_FCB,
 *                               NPFS_NTC_CCB, NPFS_NTC_NONPAGED_CCB
 *   - base/fs/npfs/npstruc.h:   VCB, FCB, CCB, DATA_QUEUE, DATA_ENTRY,
 *                               QUEUE_STATE, DATA_ENTRY_TYPE, low-bit
 *                               server/client end encoding
 *   - base/fs/npfs/prefxsup.c:  NpFindPrefix, NpFindRelativePrefix
 *                               (case-insensitive \pipe-name lookup)
 *   - base/fs/npfs/createnp.c:  NpCreateNewNamedPipe, NpCreateExistingNamedPipe
 *   - base/fs/npfs/create.c:    NpCreateClientEnd (direction/access checks,
 *                               ServerOpenCount, listening CCB selection)
 *   - base/fs/npfs/statesup.c:  NpInitializePipeState, NpUninitializePipeState,
 *                               NpSetListeningPipeState, NpSetConnectedPipeState,
 *                               NpSetClosingPipeState, NpSetDisconnectedPipeState
 *   - base/fs/npfs/read.c:      NpCommonRead
 *   - base/fs/npfs/readsup.c:   NpReadDataQueue (byte-stream and message-mode,
 *                               NextByteOffset, Peek, STATUS_BUFFER_OVERFLOW)
 *   - base/fs/npfs/write.c:     NpCommonWrite (quota checks, complete vs queue)
 *   - base/fs/npfs/writesup.c:  NpWriteDataQueue (zero-byte message support)
 *   - base/fs/npfs/fsctrl.c:    NpDisconnect, NpListen, NpPeek, NpTransceive,
 *                               NpWaitForNamedPipe
 *   - public/sdk/inc/ntstatus.h: NTSTATUS codes
 *   - public/sdk/inc/ntioapi.h:  FILE_PIPE_* constants, create dispositions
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

/* ---- Node type codes (base/fs/npfs/nodetype.h) ---- */

#define NTC_UNDEFINED        ((BYTE)0x00)
#define NPFS_NTC_VCB         ((BYTE)0x01)
#define NPFS_NTC_ROOT_DCB    ((BYTE)0x02)
#define NPFS_NTC_FCB         ((BYTE)0x04)
#define NPFS_NTC_CCB         ((BYTE)0x06)
#define NPFS_NTC_NONPAGED_CCB ((BYTE)0x07)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000U)
#define STATUS_PENDING                ((NTSTATUS)0x00000103U)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005U)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008U)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000DU)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022U)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023U)
#define STATUS_OBJECT_NAME_INVALID    ((NTSTATUS)0xC0000033U)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034U)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009AU)
#define STATUS_INSTANCE_NOT_AVAILABLE ((NTSTATUS)0xC00000ABU)
#define STATUS_PIPE_NOT_AVAILABLE     ((NTSTATUS)0xC00000ACU)
#define STATUS_INVALID_PIPE_STATE     ((NTSTATUS)0xC00000ADU)
#define STATUS_PIPE_BUSY              ((NTSTATUS)0xC00000AEU)
#define STATUS_ILLEGAL_FUNCTION       ((NTSTATUS)0xC00000AFU)
#define STATUS_PIPE_DISCONNECTED      ((NTSTATUS)0xC00000B0U)
#define STATUS_PIPE_CLOSING           ((NTSTATUS)0xC00000B1U)
#define STATUS_PIPE_CONNECTED         ((NTSTATUS)0xC00000B2U)
#define STATUS_PIPE_LISTENING         ((NTSTATUS)0xC00000B3U)
#define STATUS_IO_TIMEOUT             ((NTSTATUS)0xC00000B5U)
#define STATUS_PIPE_EMPTY             ((NTSTATUS)0xC00000D9U)
#define STATUS_PIPE_BROKEN            ((NTSTATUS)0xC000014BU)

/* ---- FILE_PIPE_* constants (public/sdk/inc/ntioapi.h) ---- */

#define FILE_PIPE_BYTE_STREAM_TYPE    ((ULONG)0x00000000U)
#define FILE_PIPE_MESSAGE_TYPE        ((ULONG)0x00000001U)

#define FILE_PIPE_QUEUE_OPERATION     ((ULONG)0x00000000U)
#define FILE_PIPE_COMPLETE_OPERATION  ((ULONG)0x00000001U)

#define FILE_PIPE_BYTE_STREAM_MODE    ((ULONG)0x00000000U)
#define FILE_PIPE_MESSAGE_MODE        ((ULONG)0x00000001U)

#define FILE_PIPE_INBOUND             ((ULONG)0x00000000U)
#define FILE_PIPE_OUTBOUND            ((ULONG)0x00000001U)
#define FILE_PIPE_FULL_DUPLEX         ((ULONG)0x00000002U)

#define FILE_PIPE_DISCONNECTED_STATE  ((ULONG)0x00000001U)
#define FILE_PIPE_LISTENING_STATE     ((ULONG)0x00000002U)
#define FILE_PIPE_CONNECTED_STATE     ((ULONG)0x00000003U)
#define FILE_PIPE_CLOSING_STATE       ((ULONG)0x00000004U)

#define FILE_PIPE_CLIENT_END          ((ULONG)0x00000000U)
#define FILE_PIPE_SERVER_END          ((ULONG)0x00000001U)

#define FILE_PIPE_UNLIMITED_INSTANCES ((ULONG)0xFFFFFFFFU)

/* ---- Create dispositions and share/access masks ---- */

#define FILE_SUPERSEDE                ((ULONG)0x00000000U)
#define FILE_OPEN                     ((ULONG)0x00000001U)
#define FILE_CREATE                   ((ULONG)0x00000002U)
#define FILE_OPEN_IF                  ((ULONG)0x00000003U)

#define FILE_SHARE_READ               ((USHORT)0x00000001U)
#define FILE_SHARE_WRITE              ((USHORT)0x00000002U)

#define FILE_READ_DATA                ((ACCESS_MASK)0x00000001U)
#define FILE_WRITE_DATA               ((ACCESS_MASK)0x00000002U)
#define FILE_CREATE_PIPE_INSTANCE     ((ACCESS_MASK)0x00000004U)

#define FILE_CREATED                  ((ULONG)0x00000002U)
#define FILE_OPENED                   ((ULONG)0x00000001U)

/* ---- Queue state and entry types (base/fs/npfs/npstruc.h) ---- */

#define QUEUE_STATE_READ_ENTRIES      ((BYTE)0)
#define QUEUE_STATE_WRITE_ENTRIES     ((BYTE)1)
#define QUEUE_STATE_EMPTY             ((BYTE)2)

#define DATA_ENTRY_BUFFERED           ((BYTE)0)
#define DATA_ENTRY_UNBUFFERED         ((BYTE)1)
#define DATA_ENTRY_FLUSH              ((BYTE)2)
#define DATA_ENTRY_CLOSE              ((BYTE)3)

/* ---- Static pool limits ---- */

#define NPFS_MAX_FCBS                 32U
#define NPFS_MAX_CCBS                 64U
#define NPFS_MAX_NAME_LEN             128U
#define NPFS_QUEUE_CAP                4096U
#define NPFS_MAX_ENTRIES              32U
#define NPFS_MAX_WAITERS              32U
#define NPFS_IO_BUFFER_SIZE           16384U

#define NPFS_INVALID_HANDLE           ((ULONG)0x00000000U)

/* ---- Data structures ---- */

typedef struct _NPFS_DATA_ENTRY {
    BYTE  InUse;
    BYTE  DataEntryType;
    ULONG Offset;      /* start offset within ring buffer */
    ULONG DataSize;    /* payload bytes (may be 0 for message-mode) */
    ULONG QuotaCharged;
} NPFS_DATA_ENTRY;

typedef struct _NPFS_DATA_QUEUE {
    BYTE  QueueState;
    ULONG BytesInQueue;
    ULONG EntriesInQueue;
    ULONG Quota;
    ULONG QuotaUsed;
    ULONG NextByteOffset; /* progress into head entry */

    /* Ring storage for buffered message/stream payloads */
    ULONG RingHead;
    ULONG RingTail;
    ULONG RingUsed;
    BYTE  Ring[NPFS_QUEUE_CAP];

    /* FIFO array of entry descriptors */
    ULONG EntryHead;
    ULONG EntryTail;
    ULONG EntryCount;
    NPFS_DATA_ENTRY Entries[NPFS_MAX_ENTRIES];
} NPFS_DATA_QUEUE;

typedef struct _NPFS_FCB {
    BYTE  NodeTypeCode;
    BYTE  InUse;
    ULONG OpenCount;
    ULONG ServerOpenCount;
    ULONG MaximumInstances;
    ULONG NamedPipeConfiguration;
    ULONG NamedPipeType;
    LONGLONG DefaultTimeOut;
    ULONG NameLen;
    BYTE  FullFileName[NPFS_MAX_NAME_LEN]; /* normalized lowercase "\name" */
} NPFS_FCB;

typedef struct _NPFS_CCB {
    BYTE  NodeTypeCode;
    BYTE  InUse;
    BYTE  NamedPipeState;
    BYTE  ReadMode[2];        /* indexed by FILE_PIPE_CLIENT_END/SERVER_END */
    BYTE  CompletionMode[2];  /* indexed by FILE_PIPE_CLIENT_END/SERVER_END */
    BYTE  EndOpen[2];         /* 1 if file object handle is currently open */
    USHORT Generation;
    ULONG FcbIndex;
    NPFS_DATA_QUEUE DataQueue[2]; /* [0]=INBOUND (C->S), [1]=OUTBOUND (S->C) */
} NPFS_CCB;

typedef struct _NPFS_WAITER {
    BYTE  InUse;
    BYTE  Satisfied;
    NTSTATUS Status;
    ULONG NameLen;
    BYTE  FullFileName[NPFS_MAX_NAME_LEN];
} NPFS_WAITER;

typedef struct _NPFS_PEEK_RESULT {
    ULONG NamedPipeState;
    ULONG ReadDataAvailable;
    ULONG NumberOfMessages;
    ULONG MessageLength;
    ULONG BytesCopied;
} NPFS_PEEK_RESULT;

/* ---- Global static state (single VCB) ---- */

static BYTE         g_VcbInitialized = 0;
static USHORT       g_NextGen = 1;
static ULONG        g_VcbOpenCount = 0;
static NPFS_FCB     g_Fcbs[NPFS_MAX_FCBS];
static NPFS_CCB     g_Ccbs[NPFS_MAX_CCBS];
static NPFS_WAITER  g_Waiters[NPFS_MAX_WAITERS];
static BYTE         g_IoBuffer[NPFS_IO_BUFFER_SIZE];
static NPFS_PEEK_RESULT g_LastPeek;
static ULONG        g_LastInformation = 0;
static ULONG        g_LastWriteRemaining = 0;
static ULONG        g_LastWaiterIndex = 0xFFFFFFFFU;

/* ---- Freestanding memory helpers ---- */

static void np_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void np_copy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static BYTE np_to_lower(BYTE ch) {
    if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') {
        return (BYTE)(ch + 32U);
    }
    return ch;
}

static BOOLEAN np_bytes_eq(const BYTE *a, ULONG alen, const BYTE *b, ULONG blen) {
    ULONG i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0; i < alen; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/*
 * Normalize a pipe name into lowercase "\pipe-name" form.
 * Accepts "\name", "\\.\pipe\name", "//./pipe/name", or relative "name".
 * Rejects empty names, embedded backslashes after the pipe root, or names
 * exceeding NPFS_MAX_NAME_LEN - 1.
 */
static NTSTATUS np_normalize_name(
    const BYTE *src,
    ULONG src_len,
    BYTE *out,
    ULONG *out_len
) {
    ULONG start = 0;
    ULONG i;
    ULONG len = 0;

    if (src == NULL || out == NULL || out_len == NULL || src_len == 0) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    /* Convert forward slashes only when checking well-known \\.\pipe\ prefix */
    if (src_len >= 9U &&
        (src[0] == (BYTE)'\\' || src[0] == (BYTE)'/') &&
        (src[1] == (BYTE)'\\' || src[1] == (BYTE)'/') &&
        src[2] == (BYTE)'.' &&
        (src[3] == (BYTE)'\\' || src[3] == (BYTE)'/') &&
        np_to_lower(src[4]) == (BYTE)'p' &&
        np_to_lower(src[5]) == (BYTE)'i' &&
        np_to_lower(src[6]) == (BYTE)'p' &&
        np_to_lower(src[7]) == (BYTE)'e' &&
        (src[8] == (BYTE)'\\' || src[8] == (BYTE)'/')) {
        start = 9U;
    } else if (src[0] == (BYTE)'\\' || src[0] == (BYTE)'/') {
        start = 1U;
    }

    if (start >= src_len) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    out[len++] = (BYTE)'\\';
    for (i = start; i < src_len; i++) {
        BYTE ch = src[i];
        if (ch == 0) {
            break;
        }
        if (ch == (BYTE)'\\' || ch == (BYTE)'/') {
            return STATUS_OBJECT_NAME_INVALID;
        }
        if (len >= NPFS_MAX_NAME_LEN) {
            return STATUS_OBJECT_NAME_INVALID;
        }
        out[len++] = np_to_lower(ch);
    }

    if (len <= 1U) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    *out_len = len;
    return STATUS_SUCCESS;
}

/* ---- Handle encoding (mirrors NT5.1 FsContext low-bit end flag) ---- */

static ULONG np_encode_handle(ULONG ccb_idx, USHORT gen, ULONG end) {
    /*
     * Bit 0: NamedPipeEnd (1=server, 0=client)
     * Bits 1..15: CCB slot index + 1 (non-zero so handle is never 0)
     * Bits 16..31: generation counter
     */
    return ((ULONG)gen << 16) | (((ccb_idx + 1U) & 0x7FFFU) << 1) | (end & 1U);
}

static BYTE np_decode_handle(ULONG handle, ULONG *ccb_idx_out, ULONG *end_out) {
    USHORT gen;
    ULONG slot_plus_1;
    ULONG idx;
    ULONG end;
    NPFS_CCB *ccb;

    if (handle == NPFS_INVALID_HANDLE) {
        return NTC_UNDEFINED;
    }

    end = handle & 1U;
    slot_plus_1 = (handle >> 1) & 0x7FFFU;
    gen = (USHORT)((handle >> 16) & 0xFFFFU);

    if (slot_plus_1 == 0 || slot_plus_1 > NPFS_MAX_CCBS) {
        return NTC_UNDEFINED;
    }

    idx = slot_plus_1 - 1U;
    ccb = &g_Ccbs[idx];
    if (!ccb->InUse || ccb->NodeTypeCode != NPFS_NTC_CCB) {
        return NTC_UNDEFINED;
    }
    if (ccb->Generation != gen) {
        return NTC_UNDEFINED;
    }
    if (!ccb->EndOpen[end]) {
        return NTC_UNDEFINED;
    }

    if (ccb_idx_out != NULL) {
        *ccb_idx_out = idx;
    }
    if (end_out != NULL) {
        *end_out = end;
    }
    return NPFS_NTC_CCB;
}

/* ---- Data queue helpers (datasup.c / readsup.c / writesup.c) ---- */

static void np_init_data_queue(NPFS_DATA_QUEUE *q, ULONG quota) {
    np_zero(q, sizeof(*q));
    q->QueueState = QUEUE_STATE_EMPTY;
    if (quota > NPFS_QUEUE_CAP) {
        quota = NPFS_QUEUE_CAP;
    }
    q->Quota = quota;
}

static BOOLEAN np_is_queue_empty(const NPFS_DATA_QUEUE *q) {
    return (q->EntryCount == 0) ? TRUE : FALSE;
}

static BOOLEAN np_is_queue_writers(const NPFS_DATA_QUEUE *q) {
    return (q->QueueState == QUEUE_STATE_WRITE_ENTRIES && q->EntryCount > 0) ? TRUE : FALSE;
}

static void np_reset_data_queue(NPFS_DATA_QUEUE *q) {
    q->QueueState = QUEUE_STATE_EMPTY;
    q->BytesInQueue = 0;
    q->EntriesInQueue = 0;
    q->QuotaUsed = 0;
    q->NextByteOffset = 0;
    q->RingHead = 0;
    q->RingTail = 0;
    q->RingUsed = 0;
    q->EntryHead = 0;
    q->EntryTail = 0;
    q->EntryCount = 0;
}

static void np_ring_write(NPFS_DATA_QUEUE *q, const BYTE *src, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        q->Ring[q->RingTail] = src[i];
        q->RingTail = (q->RingTail + 1U) % NPFS_QUEUE_CAP;
    }
    q->RingUsed += len;
}

static void np_ring_read_at(const NPFS_DATA_QUEUE *q, ULONG offset, BYTE *dst, ULONG len) {
    ULONG pos = (q->RingHead + offset) % NPFS_QUEUE_CAP;
    ULONG i;
    for (i = 0; i < len; i++) {
        dst[i] = q->Ring[pos];
        pos = (pos + 1U) % NPFS_QUEUE_CAP;
    }
}

static void np_ring_consume(NPFS_DATA_QUEUE *q, ULONG len) {
    q->RingHead = (q->RingHead + len) % NPFS_QUEUE_CAP;
    q->RingUsed -= len;
}

static NTSTATUS np_enqueue_write_entry(
    NPFS_DATA_QUEUE *q,
    const BYTE *src,
    ULONG len
) {
    NPFS_DATA_ENTRY *ent;

    if (q->EntryCount >= NPFS_MAX_ENTRIES) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    if (len > (NPFS_QUEUE_CAP - q->RingUsed)) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    ent = &q->Entries[q->EntryTail];
    ent->InUse = 1;
    ent->DataEntryType = DATA_ENTRY_BUFFERED;
    ent->Offset = q->RingTail;
    ent->DataSize = len;
    ent->QuotaCharged = len;

    if (len > 0 && src != NULL) {
        np_ring_write(q, src, len);
    }

    q->EntryTail = (q->EntryTail + 1U) % NPFS_MAX_ENTRIES;
    q->EntryCount += 1U;
    q->EntriesInQueue += 1U;
    q->BytesInQueue += len;
    q->QuotaUsed += len;
    q->QueueState = QUEUE_STATE_WRITE_ENTRIES;
    return STATUS_SUCCESS;
}

static void np_pop_head_entry(NPFS_DATA_QUEUE *q) {
    NPFS_DATA_ENTRY *ent;
    if (q->EntryCount == 0) {
        return;
    }
    ent = &q->Entries[q->EntryHead];
    q->BytesInQueue -= ent->DataSize;
    q->EntriesInQueue -= 1U;
    if (ent->QuotaCharged > 0) {
        q->QuotaUsed -= ent->QuotaCharged;
        ent->QuotaCharged = 0;
    }
    ent->InUse = 0;
    q->EntryHead = (q->EntryHead + 1U) % NPFS_MAX_ENTRIES;
    q->EntryCount -= 1U;
    q->NextByteOffset = 0;
    if (q->EntryCount == 0) {
        q->QueueState = QUEUE_STATE_EMPTY;
        q->BytesInQueue = 0;
        q->EntriesInQueue = 0;
        q->QuotaUsed = 0;
        q->RingHead = 0;
        q->RingTail = 0;
        q->RingUsed = 0;
    }
}

/*
 * Port of NpReadDataQueue (base/fs/npfs/readsup.c).
 */
static NTSTATUS np_read_data_queue(
    NPFS_DATA_QUEUE *q,
    BOOLEAN peek_op,
    BYTE *read_buf,
    ULONG read_len,
    ULONG read_mode,
    ULONG *bytes_read_out
) {
    ULONG read_remaining = read_len;
    ULONG amount_read = 0;
    NTSTATUS status = STATUS_SUCCESS;
    ULONG cur_idx;
    ULONG visited = 0;
    ULONG ring_offset = 0;

    cur_idx = q->EntryHead;

    while (visited < q->EntryCount && read_remaining > 0) {
        NPFS_DATA_ENTRY *ent = &q->Entries[cur_idx];
        ULONG write_len = ent->DataSize;
        ULONG entry_off = (visited == 0) ? q->NextByteOffset : 0;
        ULONG write_remaining = write_len - entry_off;
        ULONG amount_to_copy = (write_remaining < read_remaining) ? write_remaining : read_remaining;

        if (amount_to_copy > 0 && read_buf != NULL) {
            if (peek_op) {
                np_ring_read_at(q, ring_offset + entry_off, read_buf + amount_read, amount_to_copy);
            } else {
                np_ring_read_at(q, entry_off, read_buf + amount_read, amount_to_copy);
            }
        }

        read_remaining -= amount_to_copy;
        write_remaining -= amount_to_copy;
        amount_read += amount_to_copy;

        if (!peek_op) {
            ent->QuotaCharged -= amount_to_copy;
            q->QuotaUsed -= amount_to_copy;
            q->NextByteOffset += amount_to_copy;
        }

        if (write_remaining > 0) {
            if (read_mode == FILE_PIPE_MESSAGE_MODE) {
                status = STATUS_BUFFER_OVERFLOW;
                break;
            }
            /* In byte-stream mode, read buffer is full */
            break;
        } else {
            if (!peek_op) {
                /* Consume entire entry payload from ring */
                np_ring_consume(q, write_len);
                np_pop_head_entry(q);
                /* After pop, head moved; visited stays 0 relative to new head */
                cur_idx = q->EntryHead;
            } else {
                ring_offset += write_len;
                cur_idx = (cur_idx + 1U) % NPFS_MAX_ENTRIES;
                visited += 1U;
            }

            if (read_mode == FILE_PIPE_MESSAGE_MODE) {
                status = STATUS_SUCCESS;
                break;
            }
        }
    }

    if (bytes_read_out != NULL) {
        *bytes_read_out = amount_read;
    }
    return status;
}

/* ---- Wait queue helpers (waitsup.c) ---- */

static void np_cancel_waiters_for_name(const BYTE *name, ULONG name_len, NTSTATUS status) {
    ULONG i;
    for (i = 0; i < NPFS_MAX_WAITERS; i++) {
        if (g_Waiters[i].InUse && !g_Waiters[i].Satisfied &&
            np_bytes_eq(g_Waiters[i].FullFileName, g_Waiters[i].NameLen, name, name_len)) {
            g_Waiters[i].Satisfied = 1;
            g_Waiters[i].Status = status;
        }
    }
}

/* ---- FCB / CCB helpers (strucsup.c / prefxsup.c) ---- */

static LONG np_find_fcb_by_name(const BYTE *norm_name, ULONG norm_len) {
    ULONG i;
    for (i = 0; i < NPFS_MAX_FCBS; i++) {
        if (g_Fcbs[i].InUse &&
            np_bytes_eq(g_Fcbs[i].FullFileName, g_Fcbs[i].NameLen, norm_name, norm_len)) {
            return (LONG)i;
        }
    }
    return -1;
}

static LONG np_alloc_fcb(void) {
    ULONG i;
    for (i = 0; i < NPFS_MAX_FCBS; i++) {
        if (!g_Fcbs[i].InUse) {
            np_zero(&g_Fcbs[i], sizeof(g_Fcbs[i]));
            g_Fcbs[i].NodeTypeCode = NPFS_NTC_FCB;
            g_Fcbs[i].InUse = 1;
            return (LONG)i;
        }
    }
    return -1;
}

static void np_delete_fcb(ULONG fcb_idx) {
    if (fcb_idx < NPFS_MAX_FCBS && g_Fcbs[fcb_idx].InUse) {
        np_zero(&g_Fcbs[fcb_idx], sizeof(g_Fcbs[fcb_idx]));
    }
}

static LONG np_alloc_ccb(void) {
    ULONG i;
    for (i = 0; i < NPFS_MAX_CCBS; i++) {
        if (!g_Ccbs[i].InUse) {
            np_zero(&g_Ccbs[i], sizeof(g_Ccbs[i]));
            g_Ccbs[i].NodeTypeCode = NPFS_NTC_CCB;
            g_Ccbs[i].InUse = 1;
            g_Ccbs[i].Generation = g_NextGen++;
            if (g_NextGen == 0) {
                g_NextGen = 1;
            }
            return (LONG)i;
        }
    }
    return -1;
}

static void np_delete_ccb(ULONG ccb_idx) {
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;
    ULONG fcb_idx;

    if (ccb_idx >= NPFS_MAX_CCBS || !g_Ccbs[ccb_idx].InUse) {
        return;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb_idx = ccb->FcbIndex;
    np_zero(ccb, sizeof(*ccb));

    if (fcb_idx < NPFS_MAX_FCBS && g_Fcbs[fcb_idx].InUse) {
        fcb = &g_Fcbs[fcb_idx];
        if (fcb->OpenCount > 0) {
            fcb->OpenCount -= 1U;
        }
        if (fcb->OpenCount == 0) {
            np_delete_fcb(fcb_idx);
        }
    }
}

static LONG np_find_listening_ccb(ULONG fcb_idx) {
    ULONG i;
    for (i = 0; i < NPFS_MAX_CCBS; i++) {
        if (g_Ccbs[i].InUse &&
            g_Ccbs[i].FcbIndex == fcb_idx &&
            g_Ccbs[i].NamedPipeState == FILE_PIPE_LISTENING_STATE) {
            return (LONG)i;
        }
    }
    return -1;
}

static USHORT np_config_to_share(ULONG config) {
    if (config == FILE_PIPE_OUTBOUND) {
        return FILE_SHARE_READ;
    }
    if (config == FILE_PIPE_INBOUND) {
        return FILE_SHARE_WRITE;
    }
    return (USHORT)(FILE_SHARE_READ | FILE_SHARE_WRITE);
}

/* ---- Exported API ---- */

WASM_EXPORT
void NpfsInit(void) {
    np_zero(g_Fcbs, sizeof(g_Fcbs));
    np_zero(g_Ccbs, sizeof(g_Ccbs));
    np_zero(g_Waiters, sizeof(g_Waiters));
    np_zero(&g_LastPeek, sizeof(g_LastPeek));
    g_VcbOpenCount = 0;
    g_NextGen = 1;
    g_LastInformation = 0;
    g_LastWriteRemaining = 0;
    g_LastWaiterIndex = 0xFFFFFFFFU;
    g_VcbInitialized = 1;
}

WASM_EXPORT
BYTE *NpfsGetIoBufferPtr(void) {
    return g_IoBuffer;
}

WASM_EXPORT
ULONG NpfsGetIoBufferSize(void) {
    return NPFS_IO_BUFFER_SIZE;
}

WASM_EXPORT
ULONG NpfsGetLastInformation(void) {
    return g_LastInformation;
}

WASM_EXPORT
ULONG NpfsGetLastWriteRemaining(void) {
    return g_LastWriteRemaining;
}

WASM_EXPORT
ULONG NpfsGetLastWaiterIndex(void) {
    return g_LastWaiterIndex;
}

WASM_EXPORT
ULONG NpfsNormalizeName(
    const BYTE *src,
    ULONG src_len,
    BYTE *dst,
    ULONG dst_cap
) {
    BYTE norm[NPFS_MAX_NAME_LEN];
    ULONG norm_len = 0;
    NTSTATUS status;

    status = np_normalize_name(src, src_len, norm, &norm_len);
    if (!NT_SUCCESS(status)) {
        g_LastInformation = 0;
        return status;
    }
    if (dst == NULL || dst_cap < norm_len) {
        g_LastInformation = norm_len;
        return STATUS_BUFFER_TOO_SMALL;
    }
    np_copy(dst, norm, norm_len);
    g_LastInformation = norm_len;
    return STATUS_SUCCESS;
}

/*
 * Port of NpCommonCreateNamedPipe / NpCreateNewNamedPipe / NpCreateExistingNamedPipe.
 * Returns NTSTATUS; writes encoded server handle to *handle_out.
 */
WASM_EXPORT
NTSTATUS NpfsCreateNamedPipe(
    const BYTE *name,
    ULONG name_len,
    ULONG create_disposition,
    USHORT share_access,
    ULONG pipe_type,
    ULONG read_mode,
    ULONG completion_mode,
    ULONG max_instances,
    ULONG inbound_quota,
    ULONG outbound_quota,
    LONGLONG default_timeout,
    BYTE timeout_specified,
    ULONG *handle_out
) {
    BYTE norm[NPFS_MAX_NAME_LEN];
    ULONG norm_len = 0;
    NTSTATUS status;
    LONG fcb_idx;
    LONG ccb_idx;
    NPFS_FCB *fcb;
    NPFS_CCB *ccb;
    ULONG pipe_config;

    if (!g_VcbInitialized) {
        NpfsInit();
    }
    if (handle_out == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *handle_out = NPFS_INVALID_HANDLE;
    g_LastInformation = 0;

    status = np_normalize_name(name, name_len, norm, &norm_len);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    if (pipe_type != FILE_PIPE_BYTE_STREAM_TYPE && pipe_type != FILE_PIPE_MESSAGE_TYPE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (read_mode != FILE_PIPE_BYTE_STREAM_MODE && read_mode != FILE_PIPE_MESSAGE_MODE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (completion_mode != FILE_PIPE_QUEUE_OPERATION && completion_mode != FILE_PIPE_COMPLETE_OPERATION) {
        return STATUS_INVALID_PARAMETER;
    }

    fcb_idx = np_find_fcb_by_name(norm, norm_len);

    if (fcb_idx < 0) {
        /* NpCreateNewNamedPipe */
        if (!timeout_specified || max_instances == 0) {
            return STATUS_INVALID_PARAMETER;
        }
        if (default_timeout >= 0) {
            return STATUS_INVALID_PARAMETER;
        }
        if (create_disposition == FILE_OPEN) {
            return STATUS_OBJECT_NAME_NOT_FOUND;
        }

        if (share_access == (FILE_SHARE_READ | FILE_SHARE_WRITE)) {
            pipe_config = FILE_PIPE_FULL_DUPLEX;
        } else if (share_access == FILE_SHARE_READ) {
            pipe_config = FILE_PIPE_OUTBOUND;
        } else if (share_access == FILE_SHARE_WRITE) {
            pipe_config = FILE_PIPE_INBOUND;
        } else {
            return STATUS_INVALID_PARAMETER;
        }

        if (pipe_type == FILE_PIPE_BYTE_STREAM_TYPE && read_mode == FILE_PIPE_MESSAGE_MODE) {
            return STATUS_INVALID_PARAMETER;
        }

        fcb_idx = np_alloc_fcb();
        if (fcb_idx < 0) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        ccb_idx = np_alloc_ccb();
        if (ccb_idx < 0) {
            np_delete_fcb((ULONG)fcb_idx);
            return STATUS_INSUFFICIENT_RESOURCES;
        }

        fcb = &g_Fcbs[fcb_idx];
        fcb->MaximumInstances = max_instances;
        fcb->NamedPipeConfiguration = pipe_config;
        fcb->NamedPipeType = pipe_type;
        fcb->DefaultTimeOut = default_timeout;
        fcb->NameLen = norm_len;
        np_copy(fcb->FullFileName, norm, norm_len);
        fcb->OpenCount = 1;
        fcb->ServerOpenCount = 1;
    } else {
        /* NpCreateExistingNamedPipe */
        fcb = &g_Fcbs[fcb_idx];
        if (fcb->OpenCount >= fcb->MaximumInstances) {
            return STATUS_INSTANCE_NOT_AVAILABLE;
        }
        if (create_disposition == FILE_CREATE) {
            return STATUS_ACCESS_DENIED;
        }
        if (np_config_to_share(fcb->NamedPipeConfiguration) != share_access) {
            return STATUS_ACCESS_DENIED;
        }
        if (fcb->NamedPipeType == FILE_PIPE_BYTE_STREAM_TYPE && read_mode == FILE_PIPE_MESSAGE_MODE) {
            return STATUS_INVALID_PARAMETER;
        }

        ccb_idx = np_alloc_ccb();
        if (ccb_idx < 0) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }

        fcb->OpenCount += 1U;
        fcb->ServerOpenCount += 1U;
    }

    ccb = &g_Ccbs[ccb_idx];
    ccb->FcbIndex = (ULONG)fcb_idx;
    ccb->NamedPipeState = FILE_PIPE_LISTENING_STATE;
    ccb->ReadMode[FILE_PIPE_SERVER_END] = (BYTE)read_mode;
    ccb->CompletionMode[FILE_PIPE_SERVER_END] = (BYTE)completion_mode;
    ccb->ReadMode[FILE_PIPE_CLIENT_END] = (BYTE)FILE_PIPE_BYTE_STREAM_MODE;
    ccb->CompletionMode[FILE_PIPE_CLIENT_END] = (BYTE)FILE_PIPE_QUEUE_OPERATION;
    ccb->EndOpen[FILE_PIPE_SERVER_END] = 1;
    ccb->EndOpen[FILE_PIPE_CLIENT_END] = 0;

    np_init_data_queue(&ccb->DataQueue[FILE_PIPE_INBOUND], inbound_quota);
    np_init_data_queue(&ccb->DataQueue[FILE_PIPE_OUTBOUND], outbound_quota);

    np_cancel_waiters_for_name(norm, norm_len, STATUS_SUCCESS);

    g_VcbOpenCount += 1U;
    *handle_out = np_encode_handle((ULONG)ccb_idx, ccb->Generation, FILE_PIPE_SERVER_END);
    g_LastInformation = FILE_CREATED;
    return STATUS_SUCCESS;
}

/*
 * Port of NpCommonCreate / NpCreateClientEnd (base/fs/npfs/create.c).
 */
WASM_EXPORT
NTSTATUS NpfsOpenClientEnd(
    const BYTE *name,
    ULONG name_len,
    ACCESS_MASK desired_access,
    ULONG *handle_out
) {
    BYTE norm[NPFS_MAX_NAME_LEN];
    ULONG norm_len = 0;
    NTSTATUS status;
    LONG fcb_idx;
    LONG ccb_idx;
    NPFS_FCB *fcb;
    NPFS_CCB *ccb;

    if (!g_VcbInitialized) {
        NpfsInit();
    }
    if (handle_out == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *handle_out = NPFS_INVALID_HANDLE;
    g_LastInformation = 0;

    status = np_normalize_name(name, name_len, norm, &norm_len);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    fcb_idx = np_find_fcb_by_name(norm, norm_len);
    if (fcb_idx < 0) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    fcb = &g_Fcbs[fcb_idx];
    if (fcb->ServerOpenCount == 0) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    /* Mask out FILE_CREATE_PIPE_INSTANCE as in create.c */
    desired_access &= ~FILE_CREATE_PIPE_INSTANCE;

    if (((desired_access & FILE_READ_DATA) != 0 && fcb->NamedPipeConfiguration == FILE_PIPE_INBOUND) ||
        ((desired_access & FILE_WRITE_DATA) != 0 && fcb->NamedPipeConfiguration == FILE_PIPE_OUTBOUND)) {
        return STATUS_ACCESS_DENIED;
    }

    ccb_idx = np_find_listening_ccb((ULONG)fcb_idx);
    if (ccb_idx < 0) {
        return STATUS_PIPE_NOT_AVAILABLE;
    }

    ccb = &g_Ccbs[ccb_idx];
    ccb->NamedPipeState = FILE_PIPE_CONNECTED_STATE;
    ccb->ReadMode[FILE_PIPE_CLIENT_END] = (BYTE)FILE_PIPE_BYTE_STREAM_MODE;
    ccb->CompletionMode[FILE_PIPE_CLIENT_END] = (BYTE)FILE_PIPE_QUEUE_OPERATION;
    ccb->EndOpen[FILE_PIPE_CLIENT_END] = 1;

    g_VcbOpenCount += 1U;
    *handle_out = np_encode_handle((ULONG)ccb_idx, ccb->Generation, FILE_PIPE_CLIENT_END);
    g_LastInformation = FILE_OPENED;
    return STATUS_SUCCESS;
}

/*
 * Port of NpListen / NpSetListeningPipeState.
 */
WASM_EXPORT
NTSTATUS NpfsListen(ULONG handle) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_ILLEGAL_FUNCTION;
    }
    if (end != FILE_PIPE_SERVER_END) {
        return STATUS_ILLEGAL_FUNCTION;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    switch (ccb->NamedPipeState) {
    case FILE_PIPE_DISCONNECTED_STATE:
        ccb->NamedPipeState = FILE_PIPE_LISTENING_STATE;
        np_cancel_waiters_for_name(fcb->FullFileName, fcb->NameLen, STATUS_SUCCESS);
        return (ccb->CompletionMode[FILE_PIPE_SERVER_END] == FILE_PIPE_COMPLETE_OPERATION)
            ? STATUS_PIPE_LISTENING
            : STATUS_SUCCESS;

    case FILE_PIPE_LISTENING_STATE:
        return STATUS_PIPE_LISTENING;

    case FILE_PIPE_CONNECTED_STATE:
        return STATUS_PIPE_CONNECTED;

    case FILE_PIPE_CLOSING_STATE:
        return STATUS_PIPE_CLOSING;

    default:
        return STATUS_INVALID_PIPE_STATE;
    }
}

/*
 * Port of NpDisconnect / NpSetDisconnectedPipeState.
 */
WASM_EXPORT
NTSTATUS NpfsDisconnect(ULONG handle) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }
    if (end != FILE_PIPE_SERVER_END) {
        return STATUS_ILLEGAL_FUNCTION;
    }

    ccb = &g_Ccbs[ccb_idx];

    switch (ccb->NamedPipeState) {
    case FILE_PIPE_DISCONNECTED_STATE:
        return STATUS_PIPE_DISCONNECTED;

    case FILE_PIPE_LISTENING_STATE:
        ccb->NamedPipeState = FILE_PIPE_DISCONNECTED_STATE;
        return STATUS_SUCCESS;

    case FILE_PIPE_CONNECTED_STATE:
    case FILE_PIPE_CLOSING_STATE:
        np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_INBOUND]);
        np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_OUTBOUND]);
        if (ccb->EndOpen[FILE_PIPE_CLIENT_END]) {
            ccb->EndOpen[FILE_PIPE_CLIENT_END] = 0;
            if (g_VcbOpenCount > 0) {
                g_VcbOpenCount -= 1U;
            }
        }
        ccb->NamedPipeState = FILE_PIPE_DISCONNECTED_STATE;
        return STATUS_SUCCESS;

    default:
        return STATUS_INVALID_PIPE_STATE;
    }
}

/*
 * Port of NpSetClosingPipeState (cleanup/close for either end).
 */
WASM_EXPORT
NTSTATUS NpfsClose(ULONG handle) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_INVALID_HANDLE;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    ccb->EndOpen[end] = 0;
    if (g_VcbOpenCount > 0) {
        g_VcbOpenCount -= 1U;
    }

    if (end == FILE_PIPE_SERVER_END && fcb->ServerOpenCount > 0) {
        fcb->ServerOpenCount -= 1U;
    }

    switch (ccb->NamedPipeState) {
    case FILE_PIPE_DISCONNECTED_STATE:
    case FILE_PIPE_LISTENING_STATE:
        np_delete_ccb(ccb_idx);
        return STATUS_SUCCESS;

    case FILE_PIPE_CONNECTED_STATE:
        if (end == FILE_PIPE_SERVER_END) {
            /* Drain server read queue (INBOUND) */
            np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_INBOUND]);
        } else {
            /* Drain client read queue (OUTBOUND) */
            np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_OUTBOUND]);
        }
        ccb->NamedPipeState = FILE_PIPE_CLOSING_STATE;
        return STATUS_SUCCESS;

    case FILE_PIPE_CLOSING_STATE:
        np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_INBOUND]);
        np_reset_data_queue(&ccb->DataQueue[FILE_PIPE_OUTBOUND]);
        np_delete_ccb(ccb_idx);
        return STATUS_SUCCESS;

    default:
        return STATUS_INVALID_PIPE_STATE;
    }
}

/*
 * Set ReadMode / CompletionMode for an open pipe end.
 */
WASM_EXPORT
NTSTATUS NpfsSetPipeMode(ULONG handle, ULONG read_mode, ULONG completion_mode) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }
    if (read_mode != FILE_PIPE_BYTE_STREAM_MODE && read_mode != FILE_PIPE_MESSAGE_MODE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (completion_mode != FILE_PIPE_QUEUE_OPERATION && completion_mode != FILE_PIPE_COMPLETE_OPERATION) {
        return STATUS_INVALID_PARAMETER;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    if (fcb->NamedPipeType == FILE_PIPE_BYTE_STREAM_TYPE && read_mode == FILE_PIPE_MESSAGE_MODE) {
        return STATUS_INVALID_PARAMETER;
    }

    ccb->ReadMode[end] = (BYTE)read_mode;
    ccb->CompletionMode[end] = (BYTE)completion_mode;
    return STATUS_SUCCESS;
}

/*
 * Port of NpCommonWrite / NpWriteDataQueue (base/fs/npfs/write.c, writesup.c).
 */
WASM_EXPORT
NTSTATUS NpfsWrite(
    ULONG handle,
    const BYTE *buf,
    ULONG len,
    ULONG *bytes_written_out
) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;
    NPFS_DATA_QUEUE *wq;
    ULONG avail;
    ULONG to_write;
    NTSTATUS status;

    g_LastInformation = 0;
    g_LastWriteRemaining = len;
    if (bytes_written_out != NULL) {
        *bytes_written_out = 0;
    }

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    if (ccb->NamedPipeState == FILE_PIPE_DISCONNECTED_STATE) {
        return STATUS_PIPE_DISCONNECTED;
    }
    if (ccb->NamedPipeState == FILE_PIPE_LISTENING_STATE) {
        return STATUS_PIPE_LISTENING;
    }
    if (ccb->NamedPipeState == FILE_PIPE_CLOSING_STATE) {
        return STATUS_PIPE_CLOSING;
    }

    if ((end == FILE_PIPE_SERVER_END && fcb->NamedPipeConfiguration == FILE_PIPE_INBOUND) ||
        (end == FILE_PIPE_CLIENT_END && fcb->NamedPipeConfiguration == FILE_PIPE_OUTBOUND)) {
        return STATUS_INVALID_PARAMETER;
    }

    wq = (end == FILE_PIPE_SERVER_END)
        ? &ccb->DataQueue[FILE_PIPE_OUTBOUND]
        : &ccb->DataQueue[FILE_PIPE_INBOUND];

    /* Byte-stream zero-byte write succeeds immediately */
    if (len == 0 && fcb->NamedPipeType == FILE_PIPE_BYTE_STREAM_TYPE) {
        g_LastWriteRemaining = 0;
        return STATUS_SUCCESS;
    }

    avail = (wq->Quota >= wq->QuotaUsed) ? (wq->Quota - wq->QuotaUsed) : 0;

    if (avail < len) {
        if (fcb->NamedPipeType == FILE_PIPE_MESSAGE_TYPE &&
            ccb->CompletionMode[end] == FILE_PIPE_COMPLETE_OPERATION) {
            /* NT5.1 write.c: complete message write with 0 bytes written */
            g_LastInformation = 0;
            g_LastWriteRemaining = len;
            return STATUS_SUCCESS;
        }
        if (fcb->NamedPipeType == FILE_PIPE_BYTE_STREAM_TYPE &&
            ccb->CompletionMode[end] == FILE_PIPE_COMPLETE_OPERATION) {
            to_write = avail;
            if (to_write == 0) {
                g_LastInformation = 0;
                g_LastWriteRemaining = len;
                return STATUS_SUCCESS;
            }
            status = np_enqueue_write_entry(wq, buf, to_write);
            if (!NT_SUCCESS(status)) {
                return status;
            }
            g_LastInformation = to_write;
            g_LastWriteRemaining = len - to_write;
            if (bytes_written_out != NULL) {
                *bytes_written_out = to_write;
            }
            return STATUS_SUCCESS;
        }
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    status = np_enqueue_write_entry(wq, buf, len);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    g_LastInformation = len;
    g_LastWriteRemaining = 0;
    if (bytes_written_out != NULL) {
        *bytes_written_out = len;
    }
    return STATUS_SUCCESS;
}

/*
 * Port of NpCommonRead / NpReadDataQueue (base/fs/npfs/read.c, readsup.c).
 */
WASM_EXPORT
NTSTATUS NpfsRead(
    ULONG handle,
    BYTE *buf,
    ULONG len,
    ULONG *bytes_read_out
) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;
    NPFS_DATA_QUEUE *rq;
    ULONG bytes_read = 0;
    NTSTATUS status;

    g_LastInformation = 0;
    if (bytes_read_out != NULL) {
        *bytes_read_out = 0;
    }

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    if (ccb->NamedPipeState == FILE_PIPE_DISCONNECTED_STATE) {
        return STATUS_PIPE_DISCONNECTED;
    }
    if (ccb->NamedPipeState == FILE_PIPE_LISTENING_STATE) {
        return STATUS_PIPE_LISTENING;
    }

    if ((end == FILE_PIPE_SERVER_END && fcb->NamedPipeConfiguration == FILE_PIPE_OUTBOUND) ||
        (end == FILE_PIPE_CLIENT_END && fcb->NamedPipeConfiguration == FILE_PIPE_INBOUND)) {
        return STATUS_INVALID_PARAMETER;
    }

    rq = (end == FILE_PIPE_SERVER_END)
        ? &ccb->DataQueue[FILE_PIPE_INBOUND]
        : &ccb->DataQueue[FILE_PIPE_OUTBOUND];

    if (!np_is_queue_writers(rq)) {
        if (ccb->NamedPipeState == FILE_PIPE_CLOSING_STATE) {
            return STATUS_PIPE_BROKEN;
        }
        return STATUS_PIPE_EMPTY;
    }

    status = np_read_data_queue(rq, FALSE, buf, len, ccb->ReadMode[end], &bytes_read);
    g_LastInformation = bytes_read;
    if (bytes_read_out != NULL) {
        *bytes_read_out = bytes_read;
    }
    return status;
}

/*
 * Port of NpPeek (base/fs/npfs/fsctrl.c).
 */
WASM_EXPORT
NTSTATUS NpfsPeekNamedPipe(
    ULONG handle,
    BYTE *buf,
    ULONG buf_len,
    ULONG *bytes_read_out,
    ULONG *bytes_avail_out,
    ULONG *bytes_left_this_msg_out
) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;
    NPFS_DATA_QUEUE *rq;
    ULONG read_mode;
    ULONG avail = 0;
    ULONG num_msgs = 0;
    ULONG msg_len = 0;
    ULONG copied = 0;
    NTSTATUS status = STATUS_SUCCESS;

    np_zero(&g_LastPeek, sizeof(g_LastPeek));
    g_LastInformation = 0;
    if (bytes_read_out != NULL) *bytes_read_out = 0;
    if (bytes_avail_out != NULL) *bytes_avail_out = 0;
    if (bytes_left_this_msg_out != NULL) *bytes_left_this_msg_out = 0;

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    if (ccb->NamedPipeState != FILE_PIPE_CONNECTED_STATE &&
        ccb->NamedPipeState != FILE_PIPE_CLOSING_STATE) {
        return STATUS_INVALID_PIPE_STATE;
    }

    rq = (end == FILE_PIPE_SERVER_END)
        ? &ccb->DataQueue[FILE_PIPE_INBOUND]
        : &ccb->DataQueue[FILE_PIPE_OUTBOUND];

    read_mode = (fcb->NamedPipeType == FILE_PIPE_MESSAGE_TYPE)
        ? FILE_PIPE_MESSAGE_MODE
        : FILE_PIPE_BYTE_STREAM_MODE;

    if (ccb->NamedPipeState == FILE_PIPE_CLOSING_STATE && !np_is_queue_writers(rq)) {
        return STATUS_PIPE_BROKEN;
    }

    g_LastPeek.NamedPipeState = ccb->NamedPipeState;

    if (np_is_queue_writers(rq)) {
        NPFS_DATA_ENTRY *head = &rq->Entries[rq->EntryHead];
        avail = rq->BytesInQueue - rq->NextByteOffset;
        g_LastPeek.ReadDataAvailable = avail;

        if (read_mode == FILE_PIPE_MESSAGE_MODE) {
            num_msgs = rq->EntriesInQueue;
            msg_len = head->DataSize - rq->NextByteOffset;
            g_LastPeek.NumberOfMessages = num_msgs;
            g_LastPeek.MessageLength = msg_len;
        }

        if (buf_len > 0 && buf != NULL) {
            status = np_read_data_queue(rq, TRUE, buf, buf_len, read_mode, &copied);
            g_LastPeek.BytesCopied = copied;
        } else if (avail > 0) {
            status = STATUS_BUFFER_OVERFLOW;
        }
    }

    g_LastInformation = copied;
    if (bytes_read_out != NULL) *bytes_read_out = copied;
    if (bytes_avail_out != NULL) *bytes_avail_out = avail;
    if (bytes_left_this_msg_out != NULL) {
        if (read_mode == FILE_PIPE_MESSAGE_MODE) {
            *bytes_left_this_msg_out = (msg_len >= copied) ? (msg_len - copied) : 0;
        } else {
            *bytes_left_this_msg_out = 0;
        }
    }
    return status;
}

WASM_EXPORT
ULONG NpfsGetLastPeekState(void) {
    return g_LastPeek.NamedPipeState;
}

WASM_EXPORT
ULONG NpfsGetLastPeekAvailable(void) {
    return g_LastPeek.ReadDataAvailable;
}

WASM_EXPORT
ULONG NpfsGetLastPeekMessages(void) {
    return g_LastPeek.NumberOfMessages;
}

WASM_EXPORT
ULONG NpfsGetLastPeekMessageLength(void) {
    return g_LastPeek.MessageLength;
}

/*
 * Port of NpTransceive (base/fs/npfs/fsctrl.c).
 * Requires connected, full-duplex, message read mode, empty read queue.
 */
WASM_EXPORT
NTSTATUS NpfsTransactNamedPipe(
    ULONG handle,
    const BYTE *in_buf,
    ULONG in_len,
    BYTE *out_buf,
    ULONG out_len,
    ULONG *bytes_read_out
) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_CCB *ccb;
    NPFS_FCB *fcb;
    NPFS_DATA_QUEUE *rq;
    NPFS_DATA_QUEUE *wq;
    ULONG bytes_read = 0;
    NTSTATUS status;

    g_LastInformation = 0;
    if (bytes_read_out != NULL) {
        *bytes_read_out = 0;
    }

    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return STATUS_PIPE_DISCONNECTED;
    }

    ccb = &g_Ccbs[ccb_idx];
    fcb = &g_Fcbs[ccb->FcbIndex];

    if (ccb->NamedPipeState != FILE_PIPE_CONNECTED_STATE) {
        return STATUS_INVALID_PIPE_STATE;
    }

    if (fcb->NamedPipeConfiguration != FILE_PIPE_FULL_DUPLEX ||
        ccb->ReadMode[end] != FILE_PIPE_MESSAGE_MODE) {
        return STATUS_INVALID_PIPE_STATE;
    }

    if (end == FILE_PIPE_SERVER_END) {
        rq = &ccb->DataQueue[FILE_PIPE_INBOUND];
        wq = &ccb->DataQueue[FILE_PIPE_OUTBOUND];
    } else {
        rq = &ccb->DataQueue[FILE_PIPE_OUTBOUND];
        wq = &ccb->DataQueue[FILE_PIPE_INBOUND];
    }

    if (!np_is_queue_empty(rq)) {
        return STATUS_PIPE_BUSY;
    }

    status = np_enqueue_write_entry(wq, in_buf, in_len);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    if (!np_is_queue_writers(rq)) {
        /* Peer has not replied yet in single-threaded execution */
        return STATUS_PIPE_EMPTY;
    }

    status = np_read_data_queue(rq, FALSE, out_buf, out_len, FILE_PIPE_MESSAGE_MODE, &bytes_read);
    g_LastInformation = bytes_read;
    if (bytes_read_out != NULL) {
        *bytes_read_out = bytes_read;
    }
    return status;
}

/*
 * Port of NpWaitForNamedPipe (base/fs/npfs/fsctrl.c).
 */
WASM_EXPORT
NTSTATUS NpfsWaitNamedPipe(const BYTE *name, ULONG name_len, LONGLONG timeout) {
    BYTE norm[NPFS_MAX_NAME_LEN];
    ULONG norm_len = 0;
    NTSTATUS status;
    LONG fcb_idx;
    ULONG i;

    (void)timeout;
    g_LastWaiterIndex = 0xFFFFFFFFU;

    if (!g_VcbInitialized) {
        NpfsInit();
    }

    status = np_normalize_name(name, name_len, norm, &norm_len);
    if (!NT_SUCCESS(status)) {
        return status;
    }

    fcb_idx = np_find_fcb_by_name(norm, norm_len);
    if (fcb_idx < 0 || g_Fcbs[fcb_idx].ServerOpenCount == 0) {
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }

    if (np_find_listening_ccb((ULONG)fcb_idx) >= 0) {
        return STATUS_SUCCESS;
    }

    /* Enqueue waiter so subsequent NpfsListen/NpfsCreateNamedPipe satisfies it */
    for (i = 0; i < NPFS_MAX_WAITERS; i++) {
        if (!g_Waiters[i].InUse) {
            g_Waiters[i].InUse = 1;
            g_Waiters[i].Satisfied = 0;
            g_Waiters[i].Status = STATUS_PENDING;
            g_Waiters[i].NameLen = norm_len;
            np_copy(g_Waiters[i].FullFileName, norm, norm_len);
            g_LastWaiterIndex = i;
            return STATUS_IO_TIMEOUT;
        }
    }

    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT
NTSTATUS NpfsPollWaiter(ULONG waiter_idx) {
    NTSTATUS st;
    if (waiter_idx >= NPFS_MAX_WAITERS || !g_Waiters[waiter_idx].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    st = g_Waiters[waiter_idx].Status;
    if (g_Waiters[waiter_idx].Satisfied) {
        np_zero(&g_Waiters[waiter_idx], sizeof(g_Waiters[waiter_idx]));
    }
    return st;
}

/* ---- Query / introspection helpers ---- */

WASM_EXPORT
ULONG NpfsGetPipeState(ULONG handle) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return 0;
    }
    return (ULONG)g_Ccbs[ccb_idx].NamedPipeState;
}

WASM_EXPORT
ULONG NpfsGetQuotaUsed(ULONG handle, BYTE direction) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return 0;
    }
    if (direction > 1U) {
        return 0;
    }
    return g_Ccbs[ccb_idx].DataQueue[direction].QuotaUsed;
}

WASM_EXPORT
ULONG NpfsGetQuota(ULONG handle, BYTE direction) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return 0;
    }
    if (direction > 1U) {
        return 0;
    }
    return g_Ccbs[ccb_idx].DataQueue[direction].Quota;
}

WASM_EXPORT
ULONG NpfsGetBytesAvailable(ULONG handle) {
    ULONG ccb_idx = 0;
    ULONG end = 0;
    NPFS_DATA_QUEUE *rq;
    if (np_decode_handle(handle, &ccb_idx, &end) != NPFS_NTC_CCB) {
        return 0;
    }
    rq = (end == FILE_PIPE_SERVER_END)
        ? &g_Ccbs[ccb_idx].DataQueue[FILE_PIPE_INBOUND]
        : &g_Ccbs[ccb_idx].DataQueue[FILE_PIPE_OUTBOUND];
    if (!np_is_queue_writers(rq)) {
        return 0;
    }
    return rq->BytesInQueue - rq->NextByteOffset;
}

WASM_EXPORT
ULONG NpfsGetOpenCount(void) {
    return g_VcbOpenCount;
}

WASM_EXPORT
ULONG NpfsGetInstanceCount(const BYTE *name, ULONG name_len) {
    BYTE norm[NPFS_MAX_NAME_LEN];
    ULONG norm_len = 0;
    LONG fcb_idx;
    if (!NT_SUCCESS(np_normalize_name(name, name_len, norm, &norm_len))) {
        return 0;
    }
    fcb_idx = np_find_fcb_by_name(norm, norm_len);
    if (fcb_idx < 0) {
        return 0;
    }
    return g_Fcbs[fcb_idx].OpenCount;
}
