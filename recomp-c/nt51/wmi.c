/*
 * NT 5.1 (Windows XP) WMI / ETW Core (base/ntos/wmi)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/wmistr.h:
 *       WNODE_HEADER, WNODE_ALL_DATA, WNODE_SINGLE_INSTANCE,
 *       WNODE_SINGLE_ITEM, WNODE_TOO_SMALL, OFFSETINSTANCEDATAANDLENGTH,
 *       WNODE_FLAG_*, WMIREG_FLAG_*
 *   - public/sdk/inc/evntrace.h:
 *       EVENT_TRACE_HEADER, EVENT_TRACE_TYPE_*, EVENT_TRACE_FLAG_*,
 *       EVENT_TRACE_FILE_MODE_*, EVENT_TRACE_REAL_TIME_MODE,
 *       EVENT_TRACE_BUFFERING_MODE, EVENT_TRACE_CONTROL_*,
 *       EVENT_TRACE_USE_GLOBAL_SEQUENCE, EVENT_TRACE_USE_LOCAL_SEQUENCE
 *   - base/ntos/wmi/wmikmp.h:
 *       OffsetToPtr, WmipBuildWnodeTooSmall, DEFAULTMAXKMWNODEEVENTSIZE,
 *       REGENTRY_FLAG_*, GUID entry and provider registration concepts
 *   - base/ntos/wmi/tracep.h:
 *       MAX_WMI_BUFFER_SIZE, KERNEL_LOGGER, BUFFER_STATE_*,
 *       WMI_TRACE_EVENT alignment (8 bytes), WMI_LOGGER_CONTEXT fields
 *   - base/ntos/wmi/enabdisa.c:
 *       Enable/disable reference counting, trace control GUID
 *       enable/disable level/flags updates
 *   - base/ntos/wmi/api.c:
 *       Instance ID allocation, GUID registration/lookup/unregistration,
 *       provider registration lifecycle
 *   - base/ntos/wmi/traceapi.c:
 *       WmiStartTrace, WmiStopTrace, WmiQueryTrace, WmiFlushTrace,
 *       WmiUpdateTrace control path semantics
 *   - base/ntos/wmi/tracelog.c:
 *       Circular trace buffer reservation/commit/read, global and local
 *       sequence numbering, lost-event tracking, buffer flush/reset
 *   - public/sdk/inc/ntstatus.h:
 *       NTSTATUS codes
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
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint64_t ULONG64;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_NO_MORE_ENTRIES        ((NTSTATUS)0x8000001A)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034)
#define STATUS_OBJECT_NAME_COLLISION  ((NTSTATUS)0xC0000035)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_WMI_GUID_NOT_FOUND     ((NTSTATUS)0xC0000295)
#define STATUS_WMI_INSTANCE_NOT_FOUND ((NTSTATUS)0xC0000296)
#define STATUS_WMI_ALREADY_ENABLED    ((NTSTATUS)0xC0000297)
#define STATUS_WMI_ALREADY_DISABLED   ((NTSTATUS)0xC0000298)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005)

/* ---- WNODE_HEADER flags (public/sdk/inc/wmistr.h) ---- */

#define WNODE_FLAG_ALL_DATA             0x00000001u
#define WNODE_FLAG_SINGLE_INSTANCE      0x00000002u
#define WNODE_FLAG_SINGLE_ITEM          0x00000004u
#define WNODE_FLAG_EVENT_ITEM           0x00000008u
#define WNODE_FLAG_FIXED_INSTANCE_SIZE  0x00000010u
#define WNODE_FLAG_TOO_SMALL            0x00000020u
#define WNODE_FLAG_INSTANCES_SAME       0x00000040u
#define WNODE_FLAG_STATIC_INSTANCE_NAMES 0x00000080u
#define WNODE_FLAG_INTERNAL             0x00000100u
#define WNODE_FLAG_USE_TIMESTAMP        0x00000200u
#define WNODE_FLAG_PERSIST_EVENT        0x00000400u
#define WNODE_FLAG_EVENT_REFERENCE      0x00002000u
#define WNODE_FLAG_ANSI_INSTANCENAMES   0x00004000u
#define WNODE_FLAG_METHOD_ITEM          0x00008000u
#define WNODE_FLAG_PDO_INSTANCE_NAMES   0x00010000u
#define WNODE_FLAG_TRACED_GUID          0x00020000u
#define WNODE_FLAG_LOG_WNODE            0x00040000u
#define WNODE_FLAG_USE_GUID_PTR         0x00080000u
#define WNODE_FLAG_USE_MOF_PTR          0x00100000u
#define WNODE_FLAG_NO_HEADER            0x00200000u
#define WNODE_FLAG_SEVERITY_MASK        0xFF000000u

/* ---- WMIREG flags (public/sdk/inc/wmistr.h) ---- */

#define WMIREG_FLAG_EXPENSIVE           0x00000001u
#define WMIREG_FLAG_INSTANCE_LIST       0x00000004u
#define WMIREG_FLAG_INSTANCE_BASENAME   0x00000008u
#define WMIREG_FLAG_INSTANCE_PDO        0x00000020u
#define WMIREG_FLAG_TRACE_CONTROL_GUID  0x00001000u
#define WMIREG_FLAG_REMOVE_GUID         0x00010000u
#define WMIREG_FLAG_TRACED_GUID         0x00080000u

/* ---- ETW constants (public/sdk/inc/evntrace.h, tracep.h) ---- */

#define EVENT_TRACE_FILE_MODE_SEQUENTIAL   0x00000001u
#define EVENT_TRACE_FILE_MODE_CIRCULAR     0x00000002u
#define EVENT_TRACE_REAL_TIME_MODE         0x00000100u
#define EVENT_TRACE_BUFFERING_MODE         0x00000400u
#define EVENT_TRACE_USE_GLOBAL_SEQUENCE    0x00004000u
#define EVENT_TRACE_USE_LOCAL_SEQUENCE     0x00008000u

#define EVENT_TRACE_CONTROL_QUERY          0u
#define EVENT_TRACE_CONTROL_STOP           1u
#define EVENT_TRACE_CONTROL_UPDATE         2u
#define EVENT_TRACE_CONTROL_FLUSH          3u

#define EVENT_TRACE_FLAG_PROCESS           0x00000001u
#define EVENT_TRACE_FLAG_THREAD            0x00000002u
#define EVENT_TRACE_FLAG_IMAGE_LOAD        0x00000004u
#define EVENT_TRACE_FLAG_DISK_IO           0x00000100u
#define EVENT_TRACE_FLAG_DISK_FILE_IO      0x00000200u
#define EVENT_TRACE_FLAG_MEMORY_PAGE_FAULTS 0x00001000u
#define EVENT_TRACE_FLAG_MEMORY_HARD_FAULTS 0x00002000u
#define EVENT_TRACE_FLAG_NETWORK_TCPIP     0x00010000u
#define EVENT_TRACE_FLAG_REGISTRY          0x00020000u
#define EVENT_TRACE_FLAG_DBGPRINT          0x00040000u

#define WMI_BUFFER_STATE_UNUSED            0u
#define WMI_BUFFER_STATE_DIRTY             1u
#define WMI_BUFFER_STATE_FULL              2u
#define WMI_BUFFER_STATE_FLUSH             4u

#define WMI_DEFAULTMAXKMWNODEEVENTSIZE     0x80000u
#define WMI_TRACE_ALIGNMENT                8u
#define WMI_INVALID_INDEX                  0xFFFFFFFFu

/* ---- Exact wire sizes (32-bit NT 5.1 layout) ---- */

#define WMI_GUID_SIZE                      16u
#define WMI_WNODE_HEADER_SIZE              48u
#define WMI_WNODE_TOO_SMALL_SIZE           52u
#define WMI_WNODE_ALL_DATA_FIXED_BASE      64u
#define WMI_WNODE_ALL_DATA_BASE            60u
#define WMI_OFFSET_INSTANCE_ENTRY_SIZE     8u
#define WMI_WNODE_SINGLE_INSTANCE_BASE     64u
#define WMI_WNODE_SINGLE_ITEM_BASE         68u
#define WMI_EVENT_TRACE_HEADER_SIZE        48u

/* ---- Static pool capacities ---- */

#define WMI_MAX_PROVIDERS                  32u
#define WMI_MAX_GUID_ENTRIES               128u
#define WMI_MAX_LOGGERS                    16u
#define WMI_MAX_NAME_LEN                   64u
#define WMI_LOGGER_RING_SIZE               4096u
#define WMI_MAX_EVENT_PAYLOAD              512u
#define WMI_SCRATCH_SIZE                   8192u

/* ---- Wire structs matching NT 5.1 wmistr.h (32-bit) ---- */

typedef struct {
    ULONG Data1;
    USHORT Data2;
    USHORT Data3;
    BYTE Data4[8];
} WMI_GUID;

typedef struct {
    ULONG BufferSize;          /* offset 0  */
    ULONG ProviderId;          /* offset 4  */
    ULONG64 HistoricalContext; /* offset 8  (Version/Linkage alias) */
    ULONG64 TimeStamp;         /* offset 16 (CountLost/KernelHandle alias) */
    BYTE Guid[16];             /* offset 24 */
    ULONG ClientContext;       /* offset 40 */
    ULONG Flags;               /* offset 44 */
} WMI_WNODE_HEADER;            /* total  48 bytes */

/* ---- Internal static pool structs ---- */

typedef struct {
    BYTE InUse;
    BYTE Flags;
    USHORT Reserved;
    ULONG ProviderId;
    ULONG RefCount;
    ULONG GuidCount;
    ULONG MaxInstanceNames;
} WMI_PROVIDER_ENTRY;

typedef struct {
    BYTE InUse;
    BYTE IsTraced;
    BYTE IsControlGuid;
    BYTE EnableLevel;
    ULONG RegFlags;
    ULONG ProviderId;
    ULONG InstanceCount;
    ULONG NextInstanceId;
    ULONG EventRefCount;
    ULONG CollectionRefCount;
    ULONG EnableFlags;
    ULONG LoggerId;
    BYTE Guid[16];
} WMI_GUID_ENTRY;

typedef struct {
    ULONG Sequence;
    ULONG PayloadSize;
    ULONG ProcessId;
    ULONG ThreadId;
    ULONG64 TimeStamp;
    BYTE EventType;
    BYTE Level;
    USHORT Version;
    BYTE Guid[16];
} WMI_RING_RECORD_HEADER; /* 40 bytes */

typedef struct {
    BYTE InUse;
    BYTE Active;
    BYTE BufferState;
    BYTE Reserved;
    ULONG LoggerId;
    ULONG LoggerMode;
    ULONG EnableFlags;
    ULONG BufferSize;
    ULONG EventsLogged;
    ULONG EventsLost;
    ULONG BuffersWritten;
    ULONG LocalSequence;
    ULONG ReadPos;
    ULONG WritePos;
    ULONG UsedBytes;
    ULONG FlushCount;
    ULONG64 StartTime;
    ULONG64 LastTimestamp;
    BYTE InstanceGuid[16];
    BYTE Name[WMI_MAX_NAME_LEN];
    ULONG NameLen;
    BYTE Ring[WMI_LOGGER_RING_SIZE];
} WMI_LOGGER_SLOT;

/* ---- Global static state ---- */

static WMI_PROVIDER_ENTRY g_Providers[WMI_MAX_PROVIDERS];
static WMI_GUID_ENTRY g_Guids[WMI_MAX_GUID_ENTRIES];
static WMI_LOGGER_SLOT g_Loggers[WMI_MAX_LOGGERS];
static ULONG g_NextProviderId = 1u;
static ULONG g_GlobalSequence = 0u;
static ULONG64 g_ClockTicks = 1u;
static BYTE g_Initialized = 0u;
static BYTE g_Scratch[WMI_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

static void wmi_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void wmi_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static int wmi_guid_equal(const BYTE *a, const BYTE *b) {
    size_t i;
    for (i = 0u; i < WMI_GUID_SIZE; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static ULONG wmi_align_up(ULONG value, ULONG align) {
    ULONG mask = align - 1u;
    return (value + mask) & ~mask;
}

static ULONG wmi_read_u32(const BYTE *buf, ULONG off) {
    return ((ULONG)buf[off]) |
           ((ULONG)buf[off + 1u] << 8) |
           ((ULONG)buf[off + 2u] << 16) |
           ((ULONG)buf[off + 3u] << 24);
}

static USHORT wmi_read_u16(const BYTE *buf, ULONG off) {
    return (USHORT)(((ULONG)buf[off]) | ((ULONG)buf[off + 1u] << 8));
}

static void wmi_write_u16(BYTE *buf, ULONG off, USHORT val) {
    buf[off] = (BYTE)(val & 0xFFu);
    buf[off + 1u] = (BYTE)((val >> 8) & 0xFFu);
}

static void wmi_write_u32(BYTE *buf, ULONG off, ULONG val) {
    buf[off] = (BYTE)(val & 0xFFu);
    buf[off + 1u] = (BYTE)((val >> 8) & 0xFFu);
    buf[off + 2u] = (BYTE)((val >> 16) & 0xFFu);
    buf[off + 3u] = (BYTE)((val >> 24) & 0xFFu);
}

static void wmi_write_u64(BYTE *buf, ULONG off, ULONG64 val) {
    wmi_write_u32(buf, off, (ULONG)(val & 0xFFFFFFFFu));
    wmi_write_u32(buf, off + 4u, (ULONG)(val >> 32));
}

static ULONG64 wmi_next_timestamp(void) {
    ULONG64 t = g_ClockTicks;
    g_ClockTicks += 10000u; /* 1 ms in 100 ns NT units */
    return t;
}

static int wmi_find_provider(ULONG provider_id) {
    ULONG i;
    for (i = 0u; i < WMI_MAX_PROVIDERS; i++) {
        if (g_Providers[i].InUse && g_Providers[i].ProviderId == provider_id) {
            return (int)i;
        }
    }
    return -1;
}

static int wmi_find_guid(const BYTE *guid) {
    ULONG i;
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (g_Guids[i].InUse && wmi_guid_equal(g_Guids[i].Guid, guid)) {
            return (int)i;
        }
    }
    return -1;
}

static int wmi_find_guid_by_provider(const BYTE *guid, ULONG provider_id) {
    ULONG i;
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (g_Guids[i].InUse &&
            g_Guids[i].ProviderId == provider_id &&
            wmi_guid_equal(g_Guids[i].Guid, guid)) {
            return (int)i;
        }
    }
    return -1;
}

/* Ring buffer raw read/write helpers (wrapping over WMI_LOGGER_RING_SIZE). */

static void wmi_ring_write_bytes(WMI_LOGGER_SLOT *l, const BYTE *src, ULONG len) {
    ULONG i;
    ULONG wp = l->WritePos;
    for (i = 0u; i < len; i++) {
        l->Ring[wp] = src[i];
        wp++;
        if (wp >= WMI_LOGGER_RING_SIZE) {
            wp = 0u;
        }
    }
    l->WritePos = wp;
    l->UsedBytes += len;
}

static void wmi_ring_read_bytes(WMI_LOGGER_SLOT *l, BYTE *dst, ULONG len) {
    ULONG i;
    ULONG rp = l->ReadPos;
    for (i = 0u; i < len; i++) {
        dst[i] = l->Ring[rp];
        rp++;
        if (rp >= WMI_LOGGER_RING_SIZE) {
            rp = 0u;
        }
    }
    l->ReadPos = rp;
    l->UsedBytes -= len;
}

static void wmi_ring_peek_bytes(const WMI_LOGGER_SLOT *l, BYTE *dst, ULONG len) {
    ULONG i;
    ULONG rp = l->ReadPos;
    for (i = 0u; i < len; i++) {
        dst[i] = l->Ring[rp];
        rp++;
        if (rp >= WMI_LOGGER_RING_SIZE) {
            rp = 0u;
        }
    }
}

static void wmi_ring_skip_bytes(WMI_LOGGER_SLOT *l, ULONG len) {
    ULONG rp = l->ReadPos + len;
    while (rp >= WMI_LOGGER_RING_SIZE) {
        rp -= WMI_LOGGER_RING_SIZE;
    }
    l->ReadPos = rp;
    l->UsedBytes -= len;
}

/* Drop oldest record(s) from the ring when in circular mode. */
static int wmi_ring_drop_oldest(WMI_LOGGER_SLOT *l) {
    BYTE hdr[sizeof(WMI_RING_RECORD_HEADER)];
    ULONG payload_size;
    ULONG total_size;

    if (l->UsedBytes < (ULONG)sizeof(WMI_RING_RECORD_HEADER)) {
        l->ReadPos = 0u;
        l->WritePos = 0u;
        l->UsedBytes = 0u;
        return 0;
    }
    wmi_ring_peek_bytes(l, hdr, (ULONG)sizeof(WMI_RING_RECORD_HEADER));
    payload_size = wmi_read_u32(hdr, 4u);
    total_size = (ULONG)sizeof(WMI_RING_RECORD_HEADER) + payload_size;
    if (total_size > l->UsedBytes) {
        l->ReadPos = 0u;
        l->WritePos = 0u;
        l->UsedBytes = 0u;
        return 0;
    }
    wmi_ring_skip_bytes(l, total_size);
    l->EventsLost++;
    return 1;
}

static void wmi_ensure_init(void) {
    ULONG i;
    if (g_Initialized) {
        return;
    }
    wmi_memzero(g_Providers, sizeof(g_Providers));
    wmi_memzero(g_Guids, sizeof(g_Guids));
    wmi_memzero(g_Loggers, sizeof(g_Loggers));
    wmi_memzero(g_Scratch, sizeof(g_Scratch));
    for (i = 0u; i < WMI_MAX_LOGGERS; i++) {
        g_Loggers[i].LoggerId = i;
        g_Loggers[i].BufferSize = WMI_LOGGER_RING_SIZE;
        g_Loggers[i].BufferState = WMI_BUFFER_STATE_UNUSED;
    }
    g_NextProviderId = 1u;
    g_GlobalSequence = 0u;
    g_ClockTicks = 1u;
    g_Initialized = 1u;
}

/* ============================================================================
 * Exported initialization & scratch buffer access
 * ============================================================================ */

WASM_EXPORT void wmi_init(void) {
    g_Initialized = 0u;
    wmi_ensure_init();
}

WASM_EXPORT ULONG wmi_get_scratch_ptr(void) {
    wmi_ensure_init();
    return (ULONG)(uintptr_t)g_Scratch;
}

WASM_EXPORT ULONG wmi_get_scratch_size(void) {
    return WMI_SCRATCH_SIZE;
}

WASM_EXPORT ULONG wmi_get_wnode_header_size(void) {
    return WMI_WNODE_HEADER_SIZE;
}

/* ============================================================================
 * WNODE_HEADER / WNODE_ALL_DATA / WNODE_SINGLE_INSTANCE packing & validation
 * ============================================================================ */

WASM_EXPORT NTSTATUS wmi_wnode_header_validate(const BYTE *buf, ULONG buf_len) {
    ULONG declared_size;
    ULONG flags;
    ULONG type_mask;

    if (buf == NULL || buf_len < WMI_WNODE_HEADER_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    declared_size = wmi_read_u32(buf, 0u);
    if (declared_size < WMI_WNODE_HEADER_SIZE || declared_size > buf_len) {
        return STATUS_INVALID_PARAMETER;
    }
    if (declared_size > WMI_DEFAULTMAXKMWNODEEVENTSIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    flags = wmi_read_u32(buf, 44u);
    type_mask = flags & (WNODE_FLAG_ALL_DATA |
                         WNODE_FLAG_SINGLE_INSTANCE |
                         WNODE_FLAG_SINGLE_ITEM |
                         WNODE_FLAG_EVENT_ITEM |
                         WNODE_FLAG_TOO_SMALL |
                         WNODE_FLAG_METHOD_ITEM |
                         WNODE_FLAG_EVENT_REFERENCE);
    if (type_mask == 0u && (flags & WNODE_FLAG_TRACED_GUID) == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_wnode_header_pack(
    BYTE *buf,
    ULONG buf_len,
    ULONG total_size,
    ULONG provider_id,
    ULONG64 historical_context,
    ULONG64 timestamp,
    const BYTE *guid,
    ULONG client_context,
    ULONG flags
) {
    if (buf == NULL || guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (buf_len < WMI_WNODE_HEADER_SIZE || total_size < WMI_WNODE_HEADER_SIZE || total_size > buf_len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    wmi_memzero(buf, WMI_WNODE_HEADER_SIZE);
    wmi_write_u32(buf, 0u, total_size);
    wmi_write_u32(buf, 4u, provider_id);
    wmi_write_u64(buf, 8u, historical_context);
    wmi_write_u64(buf, 16u, timestamp);
    wmi_memcpy(buf + 24u, guid, WMI_GUID_SIZE);
    wmi_write_u32(buf, 40u, client_context);
    wmi_write_u32(buf, 44u, flags);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_wnode_header_unpack(
    const BYTE *buf,
    ULONG buf_len,
    ULONG *out_fields /* [0]=BufferSize, [1]=ProviderId, [2]=HistLo, [3]=HistHi, [4]=TsLo, [5]=TsHi, [6]=ClientCtx, [7]=Flags */
) {
    NTSTATUS status;
    if (out_fields == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    status = wmi_wnode_header_validate(buf, buf_len);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    out_fields[0] = wmi_read_u32(buf, 0u);
    out_fields[1] = wmi_read_u32(buf, 4u);
    out_fields[2] = wmi_read_u32(buf, 8u);
    out_fields[3] = wmi_read_u32(buf, 12u);
    out_fields[4] = wmi_read_u32(buf, 16u);
    out_fields[5] = wmi_read_u32(buf, 20u);
    out_fields[6] = wmi_read_u32(buf, 40u);
    out_fields[7] = wmi_read_u32(buf, 44u);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_wnode_too_small_build(
    BYTE *buf,
    ULONG buf_len,
    ULONG size_needed,
    const BYTE *guid
) {
    if (buf == NULL || buf_len < WMI_WNODE_TOO_SMALL_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    wmi_memzero(buf, WMI_WNODE_TOO_SMALL_SIZE);
    wmi_write_u32(buf, 0u, WMI_WNODE_TOO_SMALL_SIZE);
    if (guid != NULL) {
        wmi_memcpy(buf + 24u, guid, WMI_GUID_SIZE);
    }
    wmi_write_u32(buf, 44u, WNODE_FLAG_TOO_SMALL);
    wmi_write_u32(buf, 48u, size_needed);
    return STATUS_SUCCESS;
}

/*
 * Pack WNODE_ALL_DATA with fixed instance size (WNODE_FLAG_FIXED_INSTANCE_SIZE).
 * Instance data blocks begin at an 8-byte aligned offset.
 */
WASM_EXPORT NTSTATUS wmi_wnode_all_data_fixed_pack(
    BYTE *buf,
    ULONG buf_len,
    ULONG provider_id,
    const BYTE *guid,
    ULONG instance_count,
    ULONG fixed_instance_size,
    const BYTE *data,
    ULONG data_len,
    ULONG extra_flags
) {
    ULONG data_offset;
    ULONG payload_len;
    ULONG total_size;
    ULONG flags;
    NTSTATUS status;

    if (buf == NULL || guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (instance_count > 0u && fixed_instance_size > 0u && data == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (instance_count > 0u && fixed_instance_size > (WMI_DEFAULTMAXKMWNODEEVENTSIZE / instance_count)) {
        return STATUS_INVALID_PARAMETER;
    }
    payload_len = instance_count * fixed_instance_size;
    if (data_len < payload_len) {
        return STATUS_INVALID_PARAMETER;
    }
    data_offset = wmi_align_up(WMI_WNODE_ALL_DATA_FIXED_BASE, WMI_TRACE_ALIGNMENT);
    total_size = data_offset + payload_len;
    if (buf_len < total_size) {
        if (buf_len >= WMI_WNODE_TOO_SMALL_SIZE) {
            (void)wmi_wnode_too_small_build(buf, buf_len, total_size, guid);
        }
        return STATUS_BUFFER_TOO_SMALL;
    }
    flags = extra_flags | WNODE_FLAG_ALL_DATA | WNODE_FLAG_FIXED_INSTANCE_SIZE;
    status = wmi_wnode_header_pack(
        buf, buf_len, total_size, provider_id,
        0u, wmi_next_timestamp(), guid, 0u, flags);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    wmi_write_u32(buf, 48u, data_offset);        /* DataBlockOffset */
    wmi_write_u32(buf, 52u, instance_count);     /* InstanceCount */
    wmi_write_u32(buf, 56u, 0u);                 /* OffsetInstanceNameOffsets */
    wmi_write_u32(buf, 60u, fixed_instance_size);/* FixedInstanceSize */
    if (data_offset > 64u) {
        wmi_memzero(buf + 64u, data_offset - 64u);
    }
    if (payload_len > 0u) {
        wmi_memcpy(buf + data_offset, data, payload_len);
    }
    return STATUS_SUCCESS;
}

/*
 * Pack WNODE_ALL_DATA with variable-length instances using
 * OFFSETINSTANCEDATAANDLENGTH array right after offset 60.
 */
WASM_EXPORT NTSTATUS wmi_wnode_all_data_var_pack(
    BYTE *buf,
    ULONG buf_len,
    ULONG provider_id,
    const BYTE *guid,
    ULONG instance_count,
    const ULONG *lengths,
    const BYTE *concat_data,
    ULONG concat_len,
    ULONG extra_flags
) {
    ULONG table_end;
    ULONG cur_off;
    ULONG i;
    ULONG sum_len = 0u;
    ULONG flags;
    NTSTATUS status;

    if (buf == NULL || guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (instance_count > 0u && lengths == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (instance_count > (WMI_DEFAULTMAXKMWNODEEVENTSIZE / WMI_OFFSET_INSTANCE_ENTRY_SIZE)) {
        return STATUS_INVALID_PARAMETER;
    }
    table_end = WMI_WNODE_ALL_DATA_BASE + instance_count * WMI_OFFSET_INSTANCE_ENTRY_SIZE;
    cur_off = wmi_align_up(table_end, WMI_TRACE_ALIGNMENT);
    for (i = 0u; i < instance_count; i++) {
        if (lengths[i] > WMI_DEFAULTMAXKMWNODEEVENTSIZE - sum_len) {
            return STATUS_INVALID_PARAMETER;
        }
        sum_len += lengths[i];
        cur_off = wmi_align_up(cur_off, WMI_TRACE_ALIGNMENT);
        if (lengths[i] > WMI_DEFAULTMAXKMWNODEEVENTSIZE - cur_off) {
            return STATUS_INVALID_PARAMETER;
        }
        cur_off += lengths[i];
    }
    if (concat_len < sum_len) {
        return STATUS_INVALID_PARAMETER;
    }
    if (buf_len < cur_off) {
        if (buf_len >= WMI_WNODE_TOO_SMALL_SIZE) {
            (void)wmi_wnode_too_small_build(buf, buf_len, cur_off, guid);
        }
        return STATUS_BUFFER_TOO_SMALL;
    }
    flags = (extra_flags & ~WNODE_FLAG_FIXED_INSTANCE_SIZE) | WNODE_FLAG_ALL_DATA;
    status = wmi_wnode_header_pack(
        buf, buf_len, cur_off, provider_id,
        0u, wmi_next_timestamp(), guid, 0u, flags);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    wmi_write_u32(buf, 48u, wmi_align_up(table_end, WMI_TRACE_ALIGNMENT));
    wmi_write_u32(buf, 52u, instance_count);
    wmi_write_u32(buf, 56u, 0u);
    {
        ULONG dst_off = wmi_align_up(table_end, WMI_TRACE_ALIGNMENT);
        ULONG src_off = 0u;
        for (i = 0u; i < instance_count; i++) {
            ULONG len = lengths[i];
            ULONG entry_off = WMI_WNODE_ALL_DATA_BASE + i * WMI_OFFSET_INSTANCE_ENTRY_SIZE;
            dst_off = wmi_align_up(dst_off, WMI_TRACE_ALIGNMENT);
            wmi_write_u32(buf, entry_off, dst_off);
            wmi_write_u32(buf, entry_off + 4u, len);
            if (len > 0u) {
                wmi_memcpy(buf + dst_off, concat_data + src_off, len);
            }
            dst_off += len;
            src_off += len;
        }
    }
    return STATUS_SUCCESS;
}

/*
 * Pack WNODE_SINGLE_INSTANCE with static instance index.
 */
WASM_EXPORT NTSTATUS wmi_wnode_single_instance_pack(
    BYTE *buf,
    ULONG buf_len,
    ULONG provider_id,
    const BYTE *guid,
    ULONG instance_index,
    const BYTE *data,
    ULONG data_len,
    ULONG extra_flags
) {
    ULONG data_offset = wmi_align_up(WMI_WNODE_SINGLE_INSTANCE_BASE, WMI_TRACE_ALIGNMENT);
    ULONG total_size;
    ULONG flags;
    NTSTATUS status;

    if (buf == NULL || guid == NULL || (data_len > 0u && data == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (data_len > WMI_DEFAULTMAXKMWNODEEVENTSIZE - data_offset) {
        return STATUS_INVALID_PARAMETER;
    }
    total_size = data_offset + data_len;
    if (buf_len < total_size) {
        if (buf_len >= WMI_WNODE_TOO_SMALL_SIZE) {
            (void)wmi_wnode_too_small_build(buf, buf_len, total_size, guid);
        }
        return STATUS_BUFFER_TOO_SMALL;
    }
    flags = extra_flags | WNODE_FLAG_SINGLE_INSTANCE | WNODE_FLAG_STATIC_INSTANCE_NAMES;
    status = wmi_wnode_header_pack(
        buf, buf_len, total_size, provider_id,
        0u, wmi_next_timestamp(), guid, 0u, flags);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    wmi_write_u32(buf, 48u, 0u);             /* OffsetInstanceName */
    wmi_write_u32(buf, 52u, instance_index); /* InstanceIndex */
    wmi_write_u32(buf, 56u, data_offset);    /* DataBlockOffset */
    wmi_write_u32(buf, 60u, data_len);       /* SizeDataBlock */
    if (data_len > 0u) {
        wmi_memcpy(buf + data_offset, data, data_len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_wnode_single_instance_unpack(
    const BYTE *buf,
    ULONG buf_len,
    ULONG *out_meta /* [0]=ProviderId, [1]=InstanceIndex, [2]=DataBlockOffset, [3]=SizeDataBlock, [4]=Flags */
) {
    NTSTATUS status;
    ULONG flags;
    ULONG data_off;
    ULONG data_len;
    ULONG total_size;

    if (out_meta == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    status = wmi_wnode_header_validate(buf, buf_len);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    flags = wmi_read_u32(buf, 44u);
    if ((flags & WNODE_FLAG_SINGLE_INSTANCE) == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    total_size = wmi_read_u32(buf, 0u);
    if (total_size < WMI_WNODE_SINGLE_INSTANCE_BASE) {
        return STATUS_INVALID_PARAMETER;
    }
    data_off = wmi_read_u32(buf, 56u);
    data_len = wmi_read_u32(buf, 60u);
    if (data_off < WMI_WNODE_SINGLE_INSTANCE_BASE ||
        data_off > total_size ||
        data_len > total_size - data_off) {
        return STATUS_INVALID_PARAMETER;
    }
    out_meta[0] = wmi_read_u32(buf, 4u);
    out_meta[1] = wmi_read_u32(buf, 52u);
    out_meta[2] = data_off;
    out_meta[3] = data_len;
    out_meta[4] = flags;
    return STATUS_SUCCESS;
}

/* ============================================================================
 * Provider and GUID registration table (api.c / enabdisa.c)
 * ============================================================================ */

WASM_EXPORT NTSTATUS wmi_provider_register(BYTE flags, ULONG *out_provider_id) {
    ULONG i;
    wmi_ensure_init();
    if (out_provider_id == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < WMI_MAX_PROVIDERS; i++) {
        if (!g_Providers[i].InUse) {
            ULONG pid = g_NextProviderId++;
            wmi_memzero(&g_Providers[i], sizeof(g_Providers[i]));
            g_Providers[i].InUse = 1u;
            g_Providers[i].Flags = flags;
            g_Providers[i].ProviderId = pid;
            g_Providers[i].RefCount = 1u;
            *out_provider_id = pid;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS wmi_provider_unregister(ULONG provider_id) {
    int p_idx;
    ULONG i;
    wmi_ensure_init();
    p_idx = wmi_find_provider(provider_id);
    if (p_idx < 0) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (g_Guids[i].InUse && g_Guids[i].ProviderId == provider_id) {
            wmi_memzero(&g_Guids[i], sizeof(g_Guids[i]));
        }
    }
    wmi_memzero(&g_Providers[p_idx], sizeof(g_Providers[p_idx]));
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG wmi_provider_count(void) {
    ULONG i;
    ULONG count = 0u;
    wmi_ensure_init();
    for (i = 0u; i < WMI_MAX_PROVIDERS; i++) {
        if (g_Providers[i].InUse) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT NTSTATUS wmi_guid_register(
    ULONG provider_id,
    const BYTE *guid,
    ULONG reg_flags,
    ULONG instance_count
) {
    int p_idx;
    ULONG i;
    wmi_ensure_init();
    if (guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    p_idx = wmi_find_provider(provider_id);
    if (p_idx < 0) {
        return STATUS_INVALID_HANDLE;
    }
    if (wmi_find_guid_by_provider(guid, provider_id) >= 0) {
        return STATUS_OBJECT_NAME_COLLISION;
    }
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (!g_Guids[i].InUse) {
            wmi_memzero(&g_Guids[i], sizeof(g_Guids[i]));
            g_Guids[i].InUse = 1u;
            g_Guids[i].IsTraced = (reg_flags & WMIREG_FLAG_TRACED_GUID) ? 1u : 0u;
            g_Guids[i].IsControlGuid = (reg_flags & WMIREG_FLAG_TRACE_CONTROL_GUID) ? 1u : 0u;
            g_Guids[i].RegFlags = reg_flags;
            g_Guids[i].ProviderId = provider_id;
            g_Guids[i].InstanceCount = instance_count;
            g_Guids[i].NextInstanceId = instance_count;
            g_Guids[i].LoggerId = WMI_INVALID_INDEX;
            wmi_memcpy(g_Guids[i].Guid, guid, WMI_GUID_SIZE);
            g_Providers[p_idx].GuidCount++;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS wmi_guid_unregister(ULONG provider_id, const BYTE *guid) {
    int g_idx;
    int p_idx;
    wmi_ensure_init();
    if (guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    g_idx = wmi_find_guid_by_provider(guid, provider_id);
    if (g_idx < 0) {
        return STATUS_WMI_GUID_NOT_FOUND;
    }
    p_idx = wmi_find_provider(provider_id);
    if (p_idx >= 0 && g_Providers[p_idx].GuidCount > 0u) {
        g_Providers[p_idx].GuidCount--;
    }
    wmi_memzero(&g_Guids[g_idx], sizeof(g_Guids[g_idx]));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_guid_allocate_instance_ids(
    const BYTE *guid,
    ULONG count,
    ULONG *out_first_id
) {
    int g_idx;
    wmi_ensure_init();
    if (guid == NULL || out_first_id == NULL || count == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    g_idx = wmi_find_guid(guid);
    if (g_idx < 0) {
        return STATUS_WMI_GUID_NOT_FOUND;
    }
    *out_first_id = g_Guids[g_idx].NextInstanceId;
    g_Guids[g_idx].NextInstanceId += count;
    return STATUS_SUCCESS;
}

/*
 * Enable events or data collection on a registered GUID.
 * Refcount increments on every enable call; level/flags update for trace GUIDs.
 */
WASM_EXPORT NTSTATUS wmi_guid_enable(
    const BYTE *guid,
    BYTE is_collection,
    ULONG logger_id,
    ULONG enable_flags,
    BYTE enable_level
) {
    int g_idx;
    wmi_ensure_init();
    if (guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    g_idx = wmi_find_guid(guid);
    if (g_idx < 0) {
        return STATUS_WMI_GUID_NOT_FOUND;
    }
    if (is_collection) {
        g_Guids[g_idx].CollectionRefCount++;
    } else {
        g_Guids[g_idx].EventRefCount++;
        if (logger_id < WMI_MAX_LOGGERS) {
            g_Guids[g_idx].LoggerId = logger_id;
        }
        g_Guids[g_idx].EnableFlags = enable_flags;
        g_Guids[g_idx].EnableLevel = enable_level;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_guid_disable(const BYTE *guid, BYTE is_collection) {
    int g_idx;
    wmi_ensure_init();
    if (guid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    g_idx = wmi_find_guid(guid);
    if (g_idx < 0) {
        return STATUS_WMI_GUID_NOT_FOUND;
    }
    if (is_collection) {
        if (g_Guids[g_idx].CollectionRefCount == 0u) {
            return STATUS_WMI_ALREADY_DISABLED;
        }
        g_Guids[g_idx].CollectionRefCount--;
    } else {
        if (g_Guids[g_idx].EventRefCount == 0u) {
            return STATUS_WMI_ALREADY_DISABLED;
        }
        g_Guids[g_idx].EventRefCount--;
        if (g_Guids[g_idx].EventRefCount == 0u) {
            g_Guids[g_idx].EnableFlags = 0u;
            g_Guids[g_idx].EnableLevel = 0u;
            g_Guids[g_idx].LoggerId = WMI_INVALID_INDEX;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_guid_query_state(
    const BYTE *guid,
    ULONG *out_state /* [0]=ProviderId, [1]=RegFlags, [2]=EventRef, [3]=CollRef, [4]=EnableFlags, [5]=EnableLevel, [6]=LoggerId */
) {
    int g_idx;
    wmi_ensure_init();
    if (guid == NULL || out_state == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    g_idx = wmi_find_guid(guid);
    if (g_idx < 0) {
        return STATUS_WMI_GUID_NOT_FOUND;
    }
    out_state[0] = g_Guids[g_idx].ProviderId;
    out_state[1] = g_Guids[g_idx].RegFlags;
    out_state[2] = g_Guids[g_idx].EventRefCount;
    out_state[3] = g_Guids[g_idx].CollectionRefCount;
    out_state[4] = g_Guids[g_idx].EnableFlags;
    out_state[5] = (ULONG)g_Guids[g_idx].EnableLevel;
    out_state[6] = g_Guids[g_idx].LoggerId;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG wmi_guid_count(void) {
    ULONG i;
    ULONG count = 0u;
    wmi_ensure_init();
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (g_Guids[i].InUse) {
            count++;
        }
    }
    return count;
}

/* ============================================================================
 * ETW Trace Session Pool and Circular Event Ring Buffer (traceapi.c / tracelog.c)
 * ============================================================================ */

WASM_EXPORT NTSTATUS wmi_trace_start(
    const BYTE *name,
    ULONG name_len,
    const BYTE *instance_guid,
    ULONG logger_mode,
    ULONG enable_flags,
    ULONG *out_logger_id
) {
    ULONG i;
    ULONG copy_len;
    WMI_LOGGER_SLOT *l;

    wmi_ensure_init();
    if (out_logger_id == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (name != NULL && name_len > 0u) {
        for (i = 0u; i < WMI_MAX_LOGGERS; i++) {
            if (g_Loggers[i].InUse && g_Loggers[i].NameLen == name_len) {
                ULONG k;
                int same = 1;
                for (k = 0u; k < name_len; k++) {
                    if (g_Loggers[i].Name[k] != name[k]) {
                        same = 0;
                        break;
                    }
                }
                if (same) {
                    return STATUS_OBJECT_NAME_COLLISION;
                }
            }
        }
    }
    for (i = 0u; i < WMI_MAX_LOGGERS; i++) {
        if (!g_Loggers[i].InUse) {
            l = &g_Loggers[i];
            wmi_memzero(l, sizeof(*l));
            l->InUse = 1u;
            l->Active = 1u;
            l->BufferState = WMI_BUFFER_STATE_UNUSED;
            l->LoggerId = i;
            l->LoggerMode = logger_mode;
            l->EnableFlags = enable_flags;
            l->BufferSize = WMI_LOGGER_RING_SIZE;
            l->StartTime = wmi_next_timestamp();
            l->LastTimestamp = l->StartTime;
            if (instance_guid != NULL) {
                wmi_memcpy(l->InstanceGuid, instance_guid, WMI_GUID_SIZE);
            }
            if (name != NULL && name_len > 0u) {
                copy_len = (name_len < WMI_MAX_NAME_LEN) ? name_len : WMI_MAX_NAME_LEN;
                wmi_memcpy(l->Name, name, copy_len);
                l->NameLen = copy_len;
            }
            *out_logger_id = i;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS wmi_trace_stop(ULONG logger_id) {
    WMI_LOGGER_SLOT *l;
    ULONG i;
    wmi_ensure_init();
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    l = &g_Loggers[logger_id];
    l->Active = 0u;
    l->BufferState = WMI_BUFFER_STATE_FLUSH;
    /* Disable any GUIDs bound to this logger. */
    for (i = 0u; i < WMI_MAX_GUID_ENTRIES; i++) {
        if (g_Guids[i].InUse && g_Guids[i].LoggerId == logger_id) {
            g_Guids[i].LoggerId = WMI_INVALID_INDEX;
            g_Guids[i].EventRefCount = 0u;
            g_Guids[i].EnableFlags = 0u;
            g_Guids[i].EnableLevel = 0u;
        }
    }
    l->InUse = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_trace_flush(ULONG logger_id) {
    WMI_LOGGER_SLOT *l;
    wmi_ensure_init();
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    l = &g_Loggers[logger_id];
    l->FlushCount++;
    if (l->UsedBytes > 0u) {
        l->BuffersWritten++;
        l->BufferState = WMI_BUFFER_STATE_FLUSH;
    } else {
        l->BufferState = WMI_BUFFER_STATE_UNUSED;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_trace_update(ULONG logger_id, ULONG logger_mode, ULONG enable_flags) {
    WMI_LOGGER_SLOT *l;
    wmi_ensure_init();
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    l = &g_Loggers[logger_id];
    l->LoggerMode = logger_mode;
    l->EnableFlags = enable_flags;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS wmi_trace_query(
    ULONG logger_id,
    ULONG *out_info /* [0]=Active, [1]=Mode, [2]=EnableFlags, [3]=EventsLogged, [4]=EventsLost, [5]=UsedBytes, [6]=BuffersWritten, [7]=FlushCount */
) {
    WMI_LOGGER_SLOT *l;
    wmi_ensure_init();
    if (out_info == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    l = &g_Loggers[logger_id];
    out_info[0] = (ULONG)l->Active;
    out_info[1] = l->LoggerMode;
    out_info[2] = l->EnableFlags;
    out_info[3] = l->EventsLogged;
    out_info[4] = l->EventsLost;
    out_info[5] = l->UsedBytes;
    out_info[6] = l->BuffersWritten;
    out_info[7] = l->FlushCount;
    return STATUS_SUCCESS;
}

/*
 * Write an ETW event record into the session's circular ring buffer.
 * When EVENT_TRACE_FILE_MODE_CIRCULAR is set, oldest records are dropped
 * to make room (incrementing EventsLost). Otherwise STATUS_BUFFER_OVERFLOW
 * is returned and EventsLost is incremented.
 */
WASM_EXPORT NTSTATUS wmi_trace_write_event(
    ULONG logger_id,
    const BYTE *guid,
    BYTE event_type,
    BYTE level,
    USHORT version,
    ULONG pid,
    ULONG tid,
    const BYTE *payload,
    ULONG payload_len,
    ULONG *out_sequence
) {
    WMI_LOGGER_SLOT *l;
    ULONG record_size;
    ULONG seq;
    ULONG64 ts;
    BYTE hdr[sizeof(WMI_RING_RECORD_HEADER)];

    wmi_ensure_init();
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse || !g_Loggers[logger_id].Active) {
        return STATUS_INVALID_HANDLE;
    }
    if (guid == NULL || (payload_len > 0u && payload == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (payload_len > WMI_MAX_EVENT_PAYLOAD) {
        return STATUS_INVALID_PARAMETER;
    }
    l = &g_Loggers[logger_id];
    record_size = (ULONG)sizeof(WMI_RING_RECORD_HEADER) + payload_len;
    if (record_size > WMI_LOGGER_RING_SIZE) {
        l->EventsLost++;
        return STATUS_BUFFER_OVERFLOW;
    }
    if (WMI_LOGGER_RING_SIZE - l->UsedBytes < record_size) {
        if ((l->LoggerMode & EVENT_TRACE_FILE_MODE_CIRCULAR) != 0u) {
            while (WMI_LOGGER_RING_SIZE - l->UsedBytes < record_size) {
                if (!wmi_ring_drop_oldest(l)) {
                    break;
                }
            }
        } else {
            l->EventsLost++;
            l->BufferState = WMI_BUFFER_STATE_FULL;
            return STATUS_BUFFER_OVERFLOW;
        }
    }
    if ((l->LoggerMode & EVENT_TRACE_USE_GLOBAL_SEQUENCE) != 0u) {
        seq = ++g_GlobalSequence;
    } else {
        seq = ++l->LocalSequence;
    }
    ts = wmi_next_timestamp();
    l->LastTimestamp = ts;

    wmi_write_u32(hdr, 0u, seq);
    wmi_write_u32(hdr, 4u, payload_len);
    wmi_write_u32(hdr, 8u, pid);
    wmi_write_u32(hdr, 12u, tid);
    wmi_write_u64(hdr, 16u, ts);
    hdr[24] = event_type;
    hdr[25] = level;
    wmi_write_u16(hdr, 26u, version);
    wmi_memcpy(hdr + 28u, guid, WMI_GUID_SIZE);

    wmi_ring_write_bytes(l, hdr, (ULONG)sizeof(WMI_RING_RECORD_HEADER));
    if (payload_len > 0u) {
        wmi_ring_write_bytes(l, payload, payload_len);
    }
    l->EventsLogged++;
    l->BufferState = WMI_BUFFER_STATE_DIRTY;
    if (out_sequence != NULL) {
        *out_sequence = seq;
    }
    return STATUS_SUCCESS;
}

/*
 * Read the oldest event record from the session ring buffer.
 * out_meta layout (ULONG[6]):
 *   [0] Sequence
 *   [1] PayloadSize
 *   [2] ProcessId
 *   [3] ThreadId
 *   [4] EventType | (Level << 8) | (Version << 16)
 *   [5] Reserved (0)
 * out_guid (16 bytes) receives the event GUID (may be NULL).
 */
WASM_EXPORT NTSTATUS wmi_trace_read_event(
    ULONG logger_id,
    ULONG *out_meta,
    BYTE *out_guid,
    BYTE *out_payload,
    ULONG max_payload_len
) {
    WMI_LOGGER_SLOT *l;
    BYTE hdr[sizeof(WMI_RING_RECORD_HEADER)];
    ULONG seq;
    ULONG payload_len;
    ULONG pid;
    ULONG tid;
    BYTE event_type;
    BYTE level;
    USHORT version;

    wmi_ensure_init();
    if (logger_id >= WMI_MAX_LOGGERS || !g_Loggers[logger_id].InUse) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_meta == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    l = &g_Loggers[logger_id];
    if (l->UsedBytes < (ULONG)sizeof(WMI_RING_RECORD_HEADER)) {
        return STATUS_NO_MORE_ENTRIES;
    }
    wmi_ring_peek_bytes(l, hdr, (ULONG)sizeof(WMI_RING_RECORD_HEADER));
    seq = wmi_read_u32(hdr, 0u);
    payload_len = wmi_read_u32(hdr, 4u);
    pid = wmi_read_u32(hdr, 8u);
    tid = wmi_read_u32(hdr, 12u);
    event_type = hdr[24];
    level = hdr[25];
    version = wmi_read_u16(hdr, 26u);

    if (payload_len > max_payload_len) {
        out_meta[1] = payload_len;
        return STATUS_BUFFER_TOO_SMALL;
    }
    wmi_ring_skip_bytes(l, (ULONG)sizeof(WMI_RING_RECORD_HEADER));
    if (payload_len > 0u) {
        wmi_ring_read_bytes(l, out_payload, payload_len);
    }
    if (out_guid != NULL) {
        wmi_memcpy(out_guid, hdr + 28u, WMI_GUID_SIZE);
    }
    out_meta[0] = seq;
    out_meta[1] = payload_len;
    out_meta[2] = pid;
    out_meta[3] = tid;
    out_meta[4] = ((ULONG)event_type) | ((ULONG)level << 8) | ((ULONG)version << 16);
    out_meta[5] = 0u;
    if (l->UsedBytes == 0u) {
        l->BufferState = WMI_BUFFER_STATE_UNUSED;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG wmi_trace_get_global_sequence(void) {
    wmi_ensure_init();
    return g_GlobalSequence;
}

WASM_EXPORT ULONG wmi_trace_active_count(void) {
    ULONG i;
    ULONG count = 0u;
    wmi_ensure_init();
    for (i = 0u; i < WMI_MAX_LOGGERS; i++) {
        if (g_Loggers[i].InUse && g_Loggers[i].Active) {
            count++;
        }
    }
    return count;
}
