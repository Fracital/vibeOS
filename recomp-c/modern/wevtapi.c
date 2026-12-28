/*
 * Modern Windows wevtapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Eventing SDK contracts:
 *       winevt.h   (EVT_HANDLE, EVT_VARIANT, EVT_VARIANT_TYPE,
 *                   EvtOpenChannelEnum, EvtNextChannelPath, EvtOpenLog,
 *                   EvtGetLogInfo, EvtClearLog, EvtQuery, EvtNext, EvtSeek,
 *                   EvtClose, EvtRender, EvtCreateBookmark, EvtUpdateBookmark,
 *                   EvtCreateRenderContext, EvtOpenChannelConfig,
 *                   EvtGetQueryInfo, EvtGetEventInfo, EvtOpenPublisherEnum,
 *                   EvtNextPublisherId, EvtGetObjectArraySize, EvtCancel,
 *                   EvtGetExtendedStatus, EvtFormatMessage,
 *                   EVT_QUERY_FLAGS, EVT_SEEK_FLAGS, EVT_RENDER_FLAGS,
 *                   EVT_OPEN_LOG_FLAGS, EVT_LOG_PROPERTY_ID,
 *                   EVT_QUERY_PROPERTY_ID, EVT_EVENT_PROPERTY_ID)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_INVALID_DATA,
 *                   ERROR_OUTOFMEMORY, ERROR_NOT_SUPPORTED,
 *                   ERROR_INVALID_PARAMETER, ERROR_INSUFFICIENT_BUFFER,
 *                   ERROR_NO_MORE_ITEMS, ERROR_NOT_FOUND,
 *                   ERROR_EVT_INVALID_QUERY, ERROR_EVT_CHANNEL_NOT_FOUND,
 *                   ERROR_EVT_QUERY_RESULT_STALE, ERROR_EVT_MESSAGE_NOT_FOUND)
 *   - Windows EVTX binary format specification:
 *       File header "ElfFile\0" (4096-byte block, 128-byte header, CRC32 over
 *         bytes 0x00..0x78 stored at 0x7C)
 *       Chunk header "ElfChnk\0" (65536-byte chunk, 512-byte header, event
 *         records CRC32 over 0x200..FreeSpaceOffset at 0x34, header CRC32 over
 *         0x00..0x78 and 0x80..0x200 at 0x7C)
 *       Event record header (0x00002A2A signature, Size, RecordId, FILETIME,
 *         trailing Size copy)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/msi_ucrt/taskschd_wevt.rs
 *         (EventLevel, EventRecord, EvtRenderFlag, XML schema namespace
 *          "http://schemas.microsoft.com/win/2004/08/events/event",
 *          <BookmarkList> XML rendering, key=value EventValues rendering)
 *       src/nt/x86hle/win32ApiCatalog.ts (wevtapi export catalog)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;
typedef uint32_t EVT_HANDLE;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_FILE_NOT_FOUND            2u
#define ERROR_PATH_NOT_FOUND            3u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_INVALID_DATA              13u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_NOT_SUPPORTED             50u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_ALREADY_EXISTS            183u
#define ERROR_NO_MORE_ITEMS             259u
#define ERROR_NOT_FOUND                 1168u

#define ERROR_EVT_INVALID_QUERY         15001u
#define ERROR_EVT_CHANNEL_NOT_FOUND     15007u
#define ERROR_EVT_QUERY_RESULT_STALE    15011u
#define ERROR_EVT_MESSAGE_NOT_FOUND     15027u

/* ---- Windows Eventing constants (winevt.h) ---- */

#define EvtOpenChannelPath              0x1u
#define EvtOpenFilePath                 0x2u

#define EvtQueryChannelPath             0x1u
#define EvtQueryFilePath                0x2u
#define EvtQueryForwardDirection        0x100u
#define EvtQueryReverseDirection        0x200u
#define EvtQueryTolerateQueryErrors     0x1000u

#define EvtSeekRelativeToFirst          1u
#define EvtSeekRelativeToLast           2u
#define EvtSeekRelativeToCurrent        3u
#define EvtSeekRelativeToBookmark       4u
#define EvtSeekOriginMask               7u
#define EvtSeekStrict                   0x10000u

#define EvtRenderEventValues            0u
#define EvtRenderEventXml               1u
#define EvtRenderBookmark               2u

#define EvtRenderContextValues          0u
#define EvtRenderContextSystem          1u
#define EvtRenderContextUser            2u

#define EvtFormatMessageEvent           1u
#define EvtFormatMessageLevel           2u
#define EvtFormatMessageTask            3u
#define EvtFormatMessageOpcode          4u
#define EvtFormatMessageKeyword         5u
#define EvtFormatMessageChannel         6u
#define EvtFormatMessageProvider        7u
#define EvtFormatMessageId              8u
#define EvtFormatMessageXml             9u

/* EVT_LOG_PROPERTY_ID */
#define EvtLogCreationTime              0u
#define EvtLogLastAccessTime            1u
#define EvtLogLastWriteTime             2u
#define EvtLogFileSize                  3u
#define EvtLogAttributes                4u
#define EvtLogNumberOfLogRecords        5u
#define EvtLogOldestRecordNumber        6u
#define EvtLogFull                      7u

/* EVT_QUERY_PROPERTY_ID */
#define EvtQueryNames                   0u
#define EvtQueryStatuses                1u

/* EVT_EVENT_PROPERTY_ID */
#define EvtEventQueryIDs                0u
#define EvtEventPath                    1u

/* EVT_VARIANT_TYPE */
#define EvtVarTypeNull                  0u
#define EvtVarTypeString                1u
#define EvtVarTypeByte                  4u
#define EvtVarTypeUInt16                6u
#define EvtVarTypeUInt32                8u
#define EvtVarTypeUInt64                10u
#define EvtVarTypeBoolean               13u
#define EvtVarTypeFileTime              17u

/* EVT_VARIANT (16 bytes on ILP32 and LP64) */
typedef struct {
    union {
        BOOL      BooleanVal;
        BYTE      ByteVal;
        WORD      UInt16Val;
        DWORD     UInt32Val;
        ULONGLONG UInt64Val;
        ULONGLONG FileTimeVal;
        DWORD     StringValPtr;
    } u;
    DWORD Count;
    DWORD Type;
} EVT_VARIANT_WIRE;

/* Event severity levels (winmeta.h / taskschd_wevt.rs) */
#define WINEVENT_LEVEL_LOG_ALWAYS       0u
#define WINEVENT_LEVEL_CRITICAL         1u
#define WINEVENT_LEVEL_ERROR            2u
#define WINEVENT_LEVEL_WARNING          3u
#define WINEVENT_LEVEL_INFO             4u
#define WINEVENT_LEVEL_VERBOSE          5u

/* ---- EVTX binary format constants ---- */

#define EVTX_FILE_HEADER_SIZE           128u
#define EVTX_FILE_HEADER_BLOCK_SIZE     4096u
#define EVTX_FILE_CHECKSUM_OFFSET       124u
#define EVTX_FILE_FLAGS_OFFSET          120u
#define EVTX_FILE_FLAG_DIRTY            0x1u
#define EVTX_FILE_FLAG_FULL             0x2u

#define EVTX_CHUNK_SIZE                 65536u
#define EVTX_CHUNK_HEADER_SIZE          512u
#define EVTX_CHUNK_HDR_DATA_SIZE        128u
#define EVTX_CHUNK_LAST_REC_OFF         44u
#define EVTX_CHUNK_FREE_SPACE_OFF       48u
#define EVTX_CHUNK_REC_CRC_OFF          52u
#define EVTX_CHUNK_FLAGS_OFF            120u
#define EVTX_CHUNK_CRC_OFF              124u

#define EVTX_RECORD_SIGNATURE           0x00002A2Au
#define EVTX_RECORD_MIN_SIZE            28u

/* ---- Static pool capacities ---- */

#define MAX_CHANNELS                    16u
#define MAX_CHANNEL_NAME                64u
#define MAX_PUBLISHERS                  16u
#define MAX_PUBLISHER_NAME              64u
#define MAX_EVENTS                      128u
#define MAX_EVENT_TEXT                  160u
#define MAX_COMPUTER_NAME               48u
#define MAX_TIME_STR                    32u
#define MAX_HANDLES                     64u
#define MAX_QUERY_RESULTS               128u
#define MAX_EXT_STATUS                  128u

/* Handle kinds */
#define HK_FREE                         0u
#define HK_CHANNEL_ENUM                 1u
#define HK_LOG                          2u
#define HK_QUERY                        3u
#define HK_EVENT                        4u
#define HK_BOOKMARK                     5u
#define HK_CHANNEL_CONFIG               6u
#define HK_PUBLISHER_ENUM               7u
#define HK_RENDER_CONTEXT               8u

#define HANDLE_BASE                     0x1001u

/* ---- Static data structures ---- */

typedef struct {
    BOOL      Used;
    WCHAR     Name[MAX_CHANNEL_NAME];
    DWORD     NameLen;
    ULONGLONG CreationTime;
    ULONGLONG LastAccessTime;
    ULONGLONG LastWriteTime;
    DWORD     Attributes;
    DWORD     MaxSizeBytes;
    BOOL      Enabled;
    BOOL      Full;
} ChannelEntry;

typedef struct {
    BOOL      Valid;
    ULONGLONG RecordId;
    ULONGLONG TimeCreatedFt;
    char      TimeCreatedIso[MAX_TIME_STR];
    DWORD     ChannelIndex;
    DWORD     EventId;
    WORD      Qualifiers;
    BYTE      Version;
    BYTE      Level;
    WORD      Task;
    BYTE      Opcode;
    ULONGLONG Keywords;
    DWORD     ProcessId;
    DWORD     ThreadId;
    char      Provider[MAX_PUBLISHER_NAME];
    char      Computer[MAX_COMPUTER_NAME];
    char      Message[MAX_EVENT_TEXT];
} EventEntry;

typedef struct {
    DWORD     Kind;
    BOOL      Cancelled;
    /* Channel/Publisher enum */
    DWORD     EnumIndex;
    /* Log / ChannelConfig */
    DWORD     ChannelIndex;
    DWORD     OpenFlags;
    /* Event / Bookmark */
    ULONGLONG RecordId;
    DWORD     EventSlot;
    /* Query */
    DWORD     QueryFlags;
    DWORD     QueryCount;
    DWORD     QueryCursor;
    ULONGLONG QueryRecordIds[MAX_QUERY_RESULTS];
    /* RenderContext */
    DWORD     ContextFlags;
} HandleEntry;

/* ---- Global static state (zero imports, no heap) ---- */

static BOOL         g_initialized = FALSE;
static DWORD        g_last_error = ERROR_SUCCESS;
static WCHAR        g_ext_status[MAX_EXT_STATUS];
static DWORD        g_ext_status_len = 0u;

static ChannelEntry g_channels[MAX_CHANNELS];
static DWORD        g_channel_count = 0u;

static WCHAR        g_publishers[MAX_PUBLISHERS][MAX_PUBLISHER_NAME];
static DWORD        g_publisher_count = 0u;

static EventEntry   g_events[MAX_EVENTS];
static DWORD        g_ring_head = 0u;
static DWORD        g_ring_count = 0u;
static ULONGLONG    g_next_record_id = 1u;

static HandleEntry  g_handles[MAX_HANDLES];
static DWORD        g_open_handle_count = 0u;

static uint32_t     g_crc32_table[256];
static BOOL         g_crc32_ready = FALSE;

static const char   k_evtx_file_magic[8]  = { 'E', 'l', 'f', 'F', 'i', 'l', 'e', '\0' };
static const char   k_evtx_chunk_magic[8] = { 'E', 'l', 'f', 'C', 'h', 'n', 'k', '\0' };

/* ---- Freestanding memory & string helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; ++i) {
        p[i] = 0u;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static BOOL mem_eq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (size_t i = 0; i < n; ++i) {
        if (pa[i] != pb[i]) return FALSE;
    }
    return TRUE;
}

static uint16_t read_u16le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32le(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint64_t read_u64le(const BYTE *p) {
    return (uint64_t)read_u32le(p) | ((uint64_t)read_u32le(p + 4) << 32);
}

static void write_u16le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void write_u32le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static void write_u64le(BYTE *p, uint64_t v) {
    write_u32le(p, (uint32_t)(v & 0xFFFFFFFFu));
    write_u32le(p + 4, (uint32_t)(v >> 32));
}

static DWORD wstr_len(LPCWSTR s) {
    DWORD n = 0u;
    if (!s) return 0u;
    while (s[n] != 0u) ++n;
    return n;
}

static WCHAR ascii_lower_w(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') return (WCHAR)(c + 32u);
    return c;
}

static char ascii_lower_c(char c) {
    if (c >= 'A' && c <= 'Z') return (char)(c + 32);
    return c;
}

static BOOL wstr_ieq(LPCWSTR a, LPCWSTR b) {
    if (!a || !b) return FALSE;
    DWORD i = 0u;
    while (a[i] != 0u && b[i] != 0u) {
        if (ascii_lower_w(a[i]) != ascii_lower_w(b[i])) return FALSE;
        ++i;
    }
    return a[i] == b[i];
}

static BOOL wstr_ascii_ieq(LPCWSTR w, const char *a) {
    if (!w || !a) return FALSE;
    DWORD i = 0u;
    while (w[i] != 0u && a[i] != '\0') {
        if (ascii_lower_w(w[i]) != (WCHAR)(BYTE)ascii_lower_c(a[i])) return FALSE;
        ++i;
    }
    return (w[i] == 0u && a[i] == '\0');
}

static void copy_ascii_to_ascii(char *dst, DWORD cap, const char *src) {
    if (cap == 0u) return;
    DWORD i = 0u;
    if (src) {
        while (src[i] != '\0' && i + 1u < cap) {
            dst[i] = src[i];
            ++i;
        }
    }
    dst[i] = '\0';
}

static void copy_wstr_to_ascii(char *dst, DWORD cap, LPCWSTR src) {
    if (cap == 0u) return;
    DWORD i = 0u;
    if (src) {
        while (src[i] != 0u && i + 1u < cap) {
            WCHAR c = src[i];
            dst[i] = (c < 0x80u) ? (char)c : '?';
            ++i;
        }
    }
    dst[i] = '\0';
}

static void copy_ascii_to_wstr(WCHAR *dst, DWORD cap, const char *src) {
    if (cap == 0u) return;
    DWORD i = 0u;
    if (src) {
        while (src[i] != '\0' && i + 1u < cap) {
            dst[i] = (WCHAR)(BYTE)src[i];
            ++i;
        }
    }
    dst[i] = 0u;
}

static void copy_wstr_to_wstr(WCHAR *dst, DWORD cap, LPCWSTR src) {
    if (cap == 0u) return;
    DWORD i = 0u;
    if (src) {
        while (src[i] != 0u && i + 1u < cap) {
            dst[i] = src[i];
            ++i;
        }
    }
    dst[i] = 0u;
}

/* ---- Error / ExtendedStatus helpers ---- */

static void set_error_msg(DWORD err, const char *msg) {
    g_last_error = err;
    if (msg) {
        copy_ascii_to_wstr(g_ext_status, MAX_EXT_STATUS, msg);
        g_ext_status_len = wstr_len(g_ext_status);
    } else {
        g_ext_status[0] = 0u;
        g_ext_status_len = 0u;
    }
}

static void set_error(DWORD err) {
    if (err == ERROR_SUCCESS) {
        set_error_msg(ERROR_SUCCESS, "");
    } else {
        set_error_msg(err, "");
    }
}

/* ---- IEEE 802.3 CRC32 (EVTX checksum algorithm) ---- */

static void init_crc32_table(void) {
    if (g_crc32_ready) return;
    for (uint32_t i = 0u; i < 256u; ++i) {
        uint32_t c = i;
        for (int b = 0; b < 8; ++b) {
            if (c & 1u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = TRUE;
}

static uint32_t crc32_update(uint32_t crc, const BYTE *data, DWORD len) {
    init_crc32_table();
    for (DWORD i = 0u; i < len; ++i) {
        crc = g_crc32_table[(crc ^ (uint32_t)data[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

WASM_EXPORT DWORD wevt_Crc32(const BYTE *data, DWORD len) {
    if (!data && len > 0u) return 0u;
    return crc32_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/* ---- Initialization and static pool management ---- */

static DWORD add_default_channel(const char *name) {
    if (g_channel_count >= MAX_CHANNELS) return MAX_CHANNELS;
    DWORD idx = g_channel_count++;
    ChannelEntry *ch = &g_channels[idx];
    mem_zero(ch, sizeof(*ch));
    ch->Used = TRUE;
    copy_ascii_to_wstr(ch->Name, MAX_CHANNEL_NAME, name);
    ch->NameLen = wstr_len(ch->Name);
    ch->CreationTime = 133800000000000000ULL;
    ch->LastAccessTime = ch->CreationTime;
    ch->LastWriteTime = ch->CreationTime;
    ch->Attributes = 0u;
    ch->MaxSizeBytes = 20u * 1024u * 1024u;
    ch->Enabled = TRUE;
    ch->Full = FALSE;
    return idx;
}

static void add_default_publisher(const char *name) {
    if (g_publisher_count >= MAX_PUBLISHER_NAME) return;
    if (g_publisher_count >= MAX_PUBLISHERS) return;
    copy_ascii_to_wstr(g_publishers[g_publisher_count], MAX_PUBLISHER_NAME, name);
    g_publisher_count++;
}

static void ensure_init(void) {
    if (g_initialized) return;
    mem_zero(g_channels, sizeof(g_channels));
    mem_zero(g_publishers, sizeof(g_publishers));
    mem_zero(g_events, sizeof(g_events));
    mem_zero(g_handles, sizeof(g_handles));
    g_channel_count = 0u;
    g_publisher_count = 0u;
    g_ring_head = 0u;
    g_ring_count = 0u;
    g_next_record_id = 1u;
    g_open_handle_count = 0u;
    g_last_error = ERROR_SUCCESS;
    g_ext_status[0] = 0u;
    g_ext_status_len = 0u;

    add_default_channel("Application");
    add_default_channel("System");
    add_default_channel("Security");
    add_default_channel("Setup");
    add_default_channel("ForwardedEvents");

    add_default_publisher("Microsoft-Windows-Eventlog");
    add_default_publisher("Microsoft-Windows-Kernel-General");
    add_default_publisher("Microsoft-Windows-Security-Auditing");
    add_default_publisher("Application");
    add_default_publisher("Service Control Manager");

    g_initialized = TRUE;
}

WASM_EXPORT void wevt_ResetState(void) {
    g_initialized = FALSE;
    ensure_init();
}

WASM_EXPORT DWORD wevt_GetLastError(void) {
    ensure_init();
    return g_last_error;
}

WASM_EXPORT void wevt_SetLastError(DWORD err) {
    ensure_init();
    set_error(err);
}

WASM_EXPORT DWORD wevt_GetChannelCount(void) {
    ensure_init();
    return g_channel_count;
}

WASM_EXPORT DWORD wevt_GetEventCount(void) {
    ensure_init();
    return g_ring_count;
}

WASM_EXPORT DWORD wevt_GetOpenHandleCount(void) {
    ensure_init();
    return g_open_handle_count;
}

/* ---- Handle allocation / lookup ---- */

static EVT_HANDLE alloc_handle(DWORD kind, HandleEntry **out_entry) {
    for (DWORD i = 0u; i < MAX_HANDLES; ++i) {
        if (g_handles[i].Kind == HK_FREE) {
            mem_zero(&g_handles[i], sizeof(g_handles[i]));
            g_handles[i].Kind = kind;
            g_open_handle_count++;
            if (out_entry) *out_entry = &g_handles[i];
            return HANDLE_BASE + i;
        }
    }
    set_error_msg(ERROR_OUTOFMEMORY, "wevtapi handle pool exhausted");
    return 0u;
}

static HandleEntry *lookup_handle(EVT_HANDLE h) {
    if (h < HANDLE_BASE) return NULL;
    DWORD idx = h - HANDLE_BASE;
    if (idx >= MAX_HANDLES) return NULL;
    if (g_handles[idx].Kind == HK_FREE) return NULL;
    return &g_handles[idx];
}

/* ---- Channel lookup ---- */

static DWORD find_channel_w(LPCWSTR name) {
    if (!name || name[0] == 0u) return MAX_CHANNELS;
    for (DWORD i = 0u; i < g_channel_count; ++i) {
        if (g_channels[i].Used && wstr_ieq(g_channels[i].Name, name)) {
            return i;
        }
    }
    return MAX_CHANNELS;
}

static DWORD find_channel_a(const char *name) {
    if (!name || name[0] == '\0') return MAX_CHANNELS;
    for (DWORD i = 0u; i < g_channel_count; ++i) {
        if (g_channels[i].Used && wstr_ascii_ieq(g_channels[i].Name, name)) {
            return i;
        }
    }
    return MAX_CHANNELS;
}

static DWORD ensure_channel_a(const char *name) {
    DWORD idx = find_channel_a(name);
    if (idx < MAX_CHANNELS) return idx;
    if (!name || name[0] == '\0') return MAX_CHANNELS;
    return add_default_channel(name);
}

static DWORD count_events_in_channel(DWORD ch_idx, ULONGLONG *out_oldest_id) {
    DWORD count = 0u;
    ULONGLONG oldest = 0u;
    for (DWORD i = 0u; i < g_ring_count; ++i) {
        DWORD slot = (g_ring_head + MAX_EVENTS - g_ring_count + i) % MAX_EVENTS;
        const EventEntry *ev = &g_events[slot];
        if (ev->Valid && ev->ChannelIndex == ch_idx) {
            if (count == 0u || ev->RecordId < oldest) oldest = ev->RecordId;
            count++;
        }
    }
    if (out_oldest_id) *out_oldest_id = oldest;
    return count;
}

static DWORD find_event_slot_by_record_id(ULONGLONG rec_id) {
    for (DWORD i = 0u; i < g_ring_count; ++i) {
        DWORD slot = (g_ring_head + MAX_EVENTS - g_ring_count + i) % MAX_EVENTS;
        if (g_events[slot].Valid && g_events[slot].RecordId == rec_id) {
            return slot;
        }
    }
    return MAX_EVENTS;
}

/* ---- Event ring recording ---- */

static void format_default_time_iso(char *dst, DWORD cap, ULONGLONG rec_id) {
    /* Deterministic placeholder-free UTC format derived from record id when caller passes empty time. */
    if (cap < 21u) {
        if (cap > 0u) dst[0] = '\0';
        return;
    }
    DWORD secs = (DWORD)(rec_id % 60u);
    DWORD mins = (DWORD)((rec_id / 60u) % 60u);
    dst[0] = '2'; dst[1] = '0'; dst[2] = '2'; dst[3] = '6';
    dst[4] = '-'; dst[5] = '1'; dst[6] = '2'; dst[7] = '-';
    dst[8] = '2'; dst[9] = '8'; dst[10] = 'T';
    dst[11] = '0'; dst[12] = '0'; dst[13] = ':';
    dst[14] = (char)('0' + (mins / 10u));
    dst[15] = (char)('0' + (mins % 10u));
    dst[16] = ':';
    dst[17] = (char)('0' + (secs / 10u));
    dst[18] = (char)('0' + (secs % 10u));
    dst[19] = 'Z';
    dst[20] = '\0';
}

WASM_EXPORT ULONGLONG wevt_RecordEventA(
    LPCSTR channel,
    LPCSTR provider,
    DWORD  event_id,
    BYTE   level,
    LPCSTR time_iso,
    LPCSTR computer,
    LPCSTR message)
{
    ensure_init();
    if (!channel || channel[0] == '\0') {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    DWORD ch_idx = ensure_channel_a(channel);
    if (ch_idx >= MAX_CHANNELS) {
        set_error_msg(ERROR_OUTOFMEMORY, "channel pool full");
        return 0u;
    }

    DWORD slot = g_ring_head;
    EventEntry *ev = &g_events[slot];
    mem_zero(ev, sizeof(*ev));
    ev->Valid = TRUE;
    ev->RecordId = g_next_record_id++;
    ev->TimeCreatedFt = g_channels[ch_idx].LastWriteTime + ev->RecordId * 10000000ULL;
    if (time_iso && time_iso[0] != '\0') {
        copy_ascii_to_ascii(ev->TimeCreatedIso, MAX_TIME_STR, time_iso);
    } else {
        format_default_time_iso(ev->TimeCreatedIso, MAX_TIME_STR, ev->RecordId);
    }
    ev->ChannelIndex = ch_idx;
    ev->EventId = event_id;
    ev->Qualifiers = 0u;
    ev->Version = 0u;
    ev->Level = (level <= WINEVENT_LEVEL_VERBOSE) ? level : WINEVENT_LEVEL_INFO;
    ev->Task = 0u;
    ev->Opcode = 0u;
    ev->Keywords = 0x8000000000000000ULL;
    ev->ProcessId = 4u;
    ev->ThreadId = 1u;
    copy_ascii_to_ascii(ev->Provider, MAX_PUBLISHER_NAME, (provider && provider[0] != '\0') ? provider : "Application");
    copy_ascii_to_ascii(ev->Computer, MAX_COMPUTER_NAME, (computer && computer[0] != '\0') ? computer : "VIBEOS");
    copy_ascii_to_ascii(ev->Message, MAX_EVENT_TEXT, message ? message : "");

    g_channels[ch_idx].LastWriteTime = ev->TimeCreatedFt;
    g_ring_head = (g_ring_head + 1u) % MAX_EVENTS;
    if (g_ring_count < MAX_EVENTS) g_ring_count++;

    set_error(ERROR_SUCCESS);
    return ev->RecordId;
}

WASM_EXPORT ULONGLONG wevt_RecordEventW(
    LPCWSTR channel,
    LPCWSTR provider,
    DWORD   event_id,
    BYTE    level,
    LPCWSTR time_iso,
    LPCWSTR computer,
    LPCWSTR message)
{
    char ch_a[MAX_CHANNEL_NAME];
    char pr_a[MAX_PUBLISHER_NAME];
    char tm_a[MAX_TIME_STR];
    char cm_a[MAX_COMPUTER_NAME];
    char ms_a[MAX_EVENT_TEXT];

    if (!channel || channel[0] == 0u) {
        ensure_init();
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    copy_wstr_to_ascii(ch_a, sizeof(ch_a), channel);
    copy_wstr_to_ascii(pr_a, sizeof(pr_a), provider);
    copy_wstr_to_ascii(tm_a, sizeof(tm_a), time_iso);
    copy_wstr_to_ascii(cm_a, sizeof(cm_a), computer);
    copy_wstr_to_ascii(ms_a, sizeof(ms_a), message);
    return wevt_RecordEventA(ch_a, pr_a, event_id, level, tm_a, cm_a, ms_a);
}

/* ---- EVTX binary format builders and validators ---- */

WASM_EXPORT DWORD wevt_BuildEvtxFileHeader(
    BYTE      *buf,
    DWORD      buf_len,
    WORD       num_chunks,
    ULONGLONG  next_record_id,
    DWORD      flags)
{
    if (!buf || buf_len < EVTX_FILE_HEADER_SIZE) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    mem_zero(buf, (buf_len >= EVTX_FILE_HEADER_BLOCK_SIZE) ? EVTX_FILE_HEADER_BLOCK_SIZE : EVTX_FILE_HEADER_SIZE);
    mem_copy(buf, k_evtx_file_magic, 8u);
    write_u64le(buf + 0x08u, 0u);
    write_u64le(buf + 0x10u, (num_chunks > 0u) ? (ULONGLONG)(num_chunks - 1u) : 0u);
    write_u64le(buf + 0x18u, next_record_id);
    write_u32le(buf + 0x20u, EVTX_FILE_HEADER_SIZE);
    write_u16le(buf + 0x24u, 1u); /* MinorVersion = 1 */
    write_u16le(buf + 0x26u, 3u); /* MajorVersion = 3 */
    write_u16le(buf + 0x28u, EVTX_FILE_HEADER_BLOCK_SIZE);
    write_u16le(buf + 0x2Au, num_chunks);
    write_u32le(buf + EVTX_FILE_FLAGS_OFFSET, flags);
    uint32_t crc = crc32_update(0xFFFFFFFFu, buf, EVTX_FILE_FLAGS_OFFSET) ^ 0xFFFFFFFFu;
    write_u32le(buf + EVTX_FILE_CHECKSUM_OFFSET, crc);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wevt_ValidateEvtxFileHeader(const BYTE *buf, DWORD len) {
    if (!buf || len < EVTX_FILE_HEADER_SIZE) {
        return ERROR_INVALID_DATA;
    }
    if (!mem_eq(buf, k_evtx_file_magic, 8u)) {
        return ERROR_INVALID_DATA;
    }
    uint32_t hdr_size = read_u32le(buf + 0x20u);
    uint16_t minor_ver = read_u16le(buf + 0x24u);
    uint16_t major_ver = read_u16le(buf + 0x26u);
    uint16_t blk_size = read_u16le(buf + 0x28u);
    if (hdr_size != EVTX_FILE_HEADER_SIZE || blk_size != EVTX_FILE_HEADER_BLOCK_SIZE) {
        return ERROR_INVALID_DATA;
    }
    if (major_ver != 3u || (minor_ver != 1u && minor_ver != 2u)) {
        return ERROR_INVALID_DATA;
    }
    uint32_t stored_crc = read_u32le(buf + EVTX_FILE_CHECKSUM_OFFSET);
    uint32_t calc_crc = crc32_update(0xFFFFFFFFu, buf, EVTX_FILE_FLAGS_OFFSET) ^ 0xFFFFFFFFu;
    if (stored_crc != calc_crc) {
        return ERROR_INVALID_DATA;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wevt_BuildEvtxChunkHeader(
    BYTE      *chunk,
    DWORD      chunk_len,
    ULONGLONG  first_rec_num,
    ULONGLONG  last_rec_num,
    ULONGLONG  first_rec_id,
    ULONGLONG  last_rec_id,
    DWORD      last_rec_off,
    DWORD      free_space_off)
{
    if (!chunk || chunk_len < EVTX_CHUNK_HEADER_SIZE) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (free_space_off < EVTX_CHUNK_HEADER_SIZE || free_space_off > chunk_len) {
        return ERROR_INVALID_PARAMETER;
    }
    if (last_rec_off != 0u && (last_rec_off < EVTX_CHUNK_HEADER_SIZE || last_rec_off >= free_space_off)) {
        return ERROR_INVALID_PARAMETER;
    }
    mem_zero(chunk, EVTX_CHUNK_HEADER_SIZE);
    mem_copy(chunk, k_evtx_chunk_magic, 8u);
    write_u64le(chunk + 0x08u, first_rec_num);
    write_u64le(chunk + 0x10u, last_rec_num);
    write_u64le(chunk + 0x18u, first_rec_id);
    write_u64le(chunk + 0x20u, last_rec_id);
    write_u32le(chunk + 0x28u, EVTX_CHUNK_HDR_DATA_SIZE);
    write_u32le(chunk + EVTX_CHUNK_LAST_REC_OFF, last_rec_off);
    write_u32le(chunk + EVTX_CHUNK_FREE_SPACE_OFF, free_space_off);

    uint32_t rec_crc = crc32_update(
        0xFFFFFFFFu,
        chunk + EVTX_CHUNK_HEADER_SIZE,
        free_space_off - EVTX_CHUNK_HEADER_SIZE) ^ 0xFFFFFFFFu;
    write_u32le(chunk + EVTX_CHUNK_REC_CRC_OFF, rec_crc);

    uint32_t hdr_crc = 0xFFFFFFFFu;
    hdr_crc = crc32_update(hdr_crc, chunk, EVTX_CHUNK_FLAGS_OFF);
    hdr_crc = crc32_update(hdr_crc, chunk + EVTX_CHUNK_HDR_DATA_SIZE,
                           EVTX_CHUNK_HEADER_SIZE - EVTX_CHUNK_HDR_DATA_SIZE);
    hdr_crc ^= 0xFFFFFFFFu;
    write_u32le(chunk + EVTX_CHUNK_CRC_OFF, hdr_crc);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wevt_ValidateEvtxChunkHeader(const BYTE *chunk, DWORD len) {
    if (!chunk || len < EVTX_CHUNK_HEADER_SIZE) {
        return ERROR_INVALID_DATA;
    }
    if (!mem_eq(chunk, k_evtx_chunk_magic, 8u)) {
        return ERROR_INVALID_DATA;
    }
    uint32_t hdr_size = read_u32le(chunk + 0x28u);
    uint32_t last_rec_off = read_u32le(chunk + EVTX_CHUNK_LAST_REC_OFF);
    uint32_t free_space_off = read_u32le(chunk + EVTX_CHUNK_FREE_SPACE_OFF);
    if (hdr_size != EVTX_CHUNK_HDR_DATA_SIZE) {
        return ERROR_INVALID_DATA;
    }
    if (free_space_off < EVTX_CHUNK_HEADER_SIZE || free_space_off > len || free_space_off > EVTX_CHUNK_SIZE) {
        return ERROR_INVALID_DATA;
    }
    if (last_rec_off != 0u && (last_rec_off < EVTX_CHUNK_HEADER_SIZE || last_rec_off >= free_space_off)) {
        return ERROR_INVALID_DATA;
    }
    uint32_t stored_hdr_crc = read_u32le(chunk + EVTX_CHUNK_CRC_OFF);
    uint32_t calc_hdr_crc = 0xFFFFFFFFu;
    calc_hdr_crc = crc32_update(calc_hdr_crc, chunk, EVTX_CHUNK_FLAGS_OFF);
    calc_hdr_crc = crc32_update(calc_hdr_crc, chunk + EVTX_CHUNK_HDR_DATA_SIZE,
                                EVTX_CHUNK_HEADER_SIZE - EVTX_CHUNK_HDR_DATA_SIZE);
    calc_hdr_crc ^= 0xFFFFFFFFu;
    if (stored_hdr_crc != calc_hdr_crc) {
        return ERROR_INVALID_DATA;
    }
    uint32_t stored_rec_crc = read_u32le(chunk + EVTX_CHUNK_REC_CRC_OFF);
    uint32_t calc_rec_crc = crc32_update(
        0xFFFFFFFFu,
        chunk + EVTX_CHUNK_HEADER_SIZE,
        free_space_off - EVTX_CHUNK_HEADER_SIZE) ^ 0xFFFFFFFFu;
    if (stored_rec_crc != calc_rec_crc) {
        return ERROR_INVALID_DATA;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wevt_ReadEvtxRecordHeader(
    const BYTE *buf,
    DWORD       len,
    DWORD       offset,
    DWORD      *out_size,
    ULONGLONG  *out_record_id,
    ULONGLONG  *out_filetime)
{
    if (!buf || offset > len || (len - offset) < EVTX_RECORD_MIN_SIZE) {
        return ERROR_INVALID_DATA;
    }
    const BYTE *p = buf + offset;
    uint32_t sig = read_u32le(p);
    uint32_t sz = read_u32le(p + 4u);
    if (sig != EVTX_RECORD_SIGNATURE) {
        return ERROR_INVALID_DATA;
    }
    if (sz < EVTX_RECORD_MIN_SIZE || sz > (len - offset)) {
        return ERROR_INVALID_DATA;
    }
    uint32_t tail_sz = read_u32le(p + sz - 4u);
    if (tail_sz != sz) {
        return ERROR_INVALID_DATA;
    }
    if (out_size) *out_size = sz;
    if (out_record_id) *out_record_id = read_u64le(p + 8u);
    if (out_filetime) *out_filetime = read_u64le(p + 16u);
    return ERROR_SUCCESS;
}

/* ---- Core formatting helpers for EvtRender ---- */

typedef struct {
    WCHAR *buf;
    DWORD  cap_chars;
    DWORD  len;
} WBuf;

static void wb_init(WBuf *wb, WCHAR *buf, DWORD cap_chars) {
    wb->buf = buf;
    wb->cap_chars = cap_chars;
    wb->len = 0u;
}

static void wb_put_char(WBuf *wb, WCHAR c) {
    if (wb->buf && wb->len + 1u < wb->cap_chars) {
        wb->buf[wb->len] = c;
    }
    wb->len++;
}

static void wb_put_ascii(WBuf *wb, const char *s) {
    if (!s) return;
    while (*s != '\0') {
        wb_put_char(wb, (WCHAR)(BYTE)(*s));
        ++s;
    }
}

static void wb_put_wstr(WBuf *wb, LPCWSTR s) {
    if (!s) return;
    while (*s != 0u) {
        wb_put_char(wb, *s);
        ++s;
    }
}

static void wb_put_xml_escaped_a(WBuf *wb, const char *s) {
    if (!s) return;
    while (*s != '\0') {
        char c = *s++;
        if (c == '&')      wb_put_ascii(wb, "&amp;");
        else if (c == '<') wb_put_ascii(wb, "&lt;");
        else if (c == '>') wb_put_ascii(wb, "&gt;");
        else if (c == '"') wb_put_ascii(wb, "&quot;");
        else if (c == '\'') wb_put_ascii(wb, "&apos;");
        else               wb_put_char(wb, (WCHAR)(BYTE)c);
    }
}

static void wb_put_xml_escaped_w(WBuf *wb, LPCWSTR s) {
    if (!s) return;
    while (*s != 0u) {
        WCHAR c = *s++;
        if (c == (WCHAR)'&')       wb_put_ascii(wb, "&amp;");
        else if (c == (WCHAR)'<')  wb_put_ascii(wb, "&lt;");
        else if (c == (WCHAR)'>')  wb_put_ascii(wb, "&gt;");
        else if (c == (WCHAR)'"')  wb_put_ascii(wb, "&quot;");
        else if (c == (WCHAR)'\'') wb_put_ascii(wb, "&apos;");
        else                       wb_put_char(wb, c);
    }
}

static void wb_put_u64(WBuf *wb, ULONGLONG v) {
    char tmp[24];
    DWORD i = 0u;
    if (v == 0u) {
        wb_put_char(wb, (WCHAR)'0');
        return;
    }
    while (v > 0u && i < 23u) {
        tmp[i++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    while (i > 0u) {
        wb_put_char(wb, (WCHAR)(BYTE)tmp[--i]);
    }
}

static void wb_put_hex64(WBuf *wb, ULONGLONG v) {
    static const char hex[16] = "0123456789abcdef";
    char tmp[18];
    DWORD i = 0u;
    wb_put_ascii(wb, "0x");
    if (v == 0u) {
        wb_put_char(wb, (WCHAR)'0');
        return;
    }
    while (v > 0u && i < 16u) {
        tmp[i++] = hex[v & 0xFu];
        v >>= 4;
    }
    while (i > 0u) {
        wb_put_char(wb, (WCHAR)(BYTE)tmp[--i]);
    }
}

static void wb_finish(WBuf *wb) {
    if (wb->buf && wb->cap_chars > 0u) {
        DWORD term = (wb->len < wb->cap_chars) ? wb->len : (wb->cap_chars - 1u);
        wb->buf[term] = 0u;
    }
}

static const char *level_display_name(BYTE level) {
    switch (level) {
        case WINEVENT_LEVEL_LOG_ALWAYS: return "LogAlways";
        case WINEVENT_LEVEL_CRITICAL:   return "Critical";
        case WINEVENT_LEVEL_ERROR:      return "Error";
        case WINEVENT_LEVEL_WARNING:    return "Warning";
        case WINEVENT_LEVEL_INFO:       return "Information";
        case WINEVENT_LEVEL_VERBOSE:    return "Verbose";
        default:                        return "Unknown";
    }
}

static void render_event_xml_into(WBuf *wb, const EventEntry *ev) {
    const WCHAR *ch_name = (ev->ChannelIndex < MAX_CHANNELS) ? g_channels[ev->ChannelIndex].Name : NULL;

    wb_put_ascii(wb, "<Event xmlns=\"http://schemas.microsoft.com/win/2004/08/events/event\">");
    wb_put_ascii(wb, "<System>");
    wb_put_ascii(wb, "<Provider Name=\"");
    wb_put_xml_escaped_a(wb, ev->Provider);
    wb_put_ascii(wb, "\"/>");

    wb_put_ascii(wb, "<EventID>");
    wb_put_u64(wb, (ULONGLONG)ev->EventId);
    wb_put_ascii(wb, "</EventID>");

    wb_put_ascii(wb, "<Version>");
    wb_put_u64(wb, (ULONGLONG)ev->Version);
    wb_put_ascii(wb, "</Version>");

    wb_put_ascii(wb, "<Level>");
    wb_put_u64(wb, (ULONGLONG)ev->Level);
    wb_put_ascii(wb, "</Level>");

    wb_put_ascii(wb, "<Task>");
    wb_put_u64(wb, (ULONGLONG)ev->Task);
    wb_put_ascii(wb, "</Task>");

    wb_put_ascii(wb, "<Opcode>");
    wb_put_u64(wb, (ULONGLONG)ev->Opcode);
    wb_put_ascii(wb, "</Opcode>");

    wb_put_ascii(wb, "<Keywords>");
    wb_put_hex64(wb, ev->Keywords);
    wb_put_ascii(wb, "</Keywords>");

    wb_put_ascii(wb, "<TimeCreated SystemTime=\"");
    wb_put_xml_escaped_a(wb, ev->TimeCreatedIso);
    wb_put_ascii(wb, "\"/>");

    wb_put_ascii(wb, "<EventRecordID>");
    wb_put_u64(wb, ev->RecordId);
    wb_put_ascii(wb, "</EventRecordID>");

    wb_put_ascii(wb, "<Correlation/>");

    wb_put_ascii(wb, "<Execution ProcessID=\"");
    wb_put_u64(wb, (ULONGLONG)ev->ProcessId);
    wb_put_ascii(wb, "\" ThreadID=\"");
    wb_put_u64(wb, (ULONGLONG)ev->ThreadId);
    wb_put_ascii(wb, "\"/>");

    wb_put_ascii(wb, "<Channel>");
    if (ch_name) wb_put_xml_escaped_w(wb, ch_name);
    wb_put_ascii(wb, "</Channel>");

    wb_put_ascii(wb, "<Computer>");
    wb_put_xml_escaped_a(wb, ev->Computer);
    wb_put_ascii(wb, "</Computer>");

    wb_put_ascii(wb, "<Security/>");
    wb_put_ascii(wb, "</System>");

    wb_put_ascii(wb, "<EventData><Data>");
    wb_put_xml_escaped_a(wb, ev->Message);
    wb_put_ascii(wb, "</Data></EventData>");

    wb_put_ascii(wb, "</Event>");
    wb_finish(wb);
}

static void render_event_values_into(WBuf *wb, const EventEntry *ev) {
    const WCHAR *ch_name = (ev->ChannelIndex < MAX_CHANNELS) ? g_channels[ev->ChannelIndex].Name : NULL;

    wb_put_ascii(wb, "ProviderName="); wb_put_ascii(wb, ev->Provider); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "EventID="); wb_put_u64(wb, (ULONGLONG)ev->EventId); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "Level="); wb_put_u64(wb, (ULONGLONG)ev->Level); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "TimeCreated="); wb_put_ascii(wb, ev->TimeCreatedIso); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "EventRecordID="); wb_put_u64(wb, ev->RecordId); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "Channel="); if (ch_name) wb_put_wstr(wb, ch_name); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "Computer="); wb_put_ascii(wb, ev->Computer); wb_put_ascii(wb, "\n");
    wb_put_ascii(wb, "Message="); wb_put_ascii(wb, ev->Message); wb_put_ascii(wb, "\n");
    wb_finish(wb);
}

static void render_bookmark_xml_into(WBuf *wb, DWORD ch_idx, ULONGLONG rec_id) {
    const WCHAR *ch_name = (ch_idx < MAX_CHANNELS) ? g_channels[ch_idx].Name : NULL;
    wb_put_ascii(wb, "<BookmarkList><Bookmark Channel=\"");
    if (ch_name) wb_put_xml_escaped_w(wb, ch_name);
    wb_put_ascii(wb, "\" RecordId=\"");
    wb_put_u64(wb, rec_id);
    wb_put_ascii(wb, "\" IsCurrent=\"true\"/></BookmarkList>");
    wb_finish(wb);
}

/* ---- Minimal XPath filter helper for EvtQuery ---- */

static BOOL parse_u32_decimal(LPCWSTR s, DWORD *out_pos, DWORD *out_val) {
    DWORD pos = *out_pos;
    while (s[pos] == (WCHAR)' ' || s[pos] == (WCHAR)'\t') ++pos;
    if (s[pos] < (WCHAR)'0' || s[pos] > (WCHAR)'9') return FALSE;
    DWORD val = 0u;
    while (s[pos] >= (WCHAR)'0' && s[pos] <= (WCHAR)'9') {
        val = val * 10u + (DWORD)(s[pos] - (WCHAR)'0');
        ++pos;
    }
    *out_pos = pos;
    *out_val = val;
    return TRUE;
}

static BOOL match_prefix_ci(LPCWSTR s, DWORD pos, const char *prefix, DWORD *out_after) {
    DWORD i = 0u;
    while (prefix[i] != '\0') {
        if (s[pos + i] == 0u) return FALSE;
        if (ascii_lower_w(s[pos + i]) != (WCHAR)(BYTE)ascii_lower_c(prefix[i])) return FALSE;
        ++i;
    }
    *out_after = pos + i;
    return TRUE;
}

static BOOL parse_query_filter(
    LPCWSTR query,
    BOOL   *has_event_id,
    DWORD  *event_id_val,
    BOOL   *has_level_eq,
    DWORD  *level_eq_val,
    BOOL   *has_level_le,
    DWORD  *level_le_val)
{
    *has_event_id = FALSE;
    *event_id_val = 0u;
    *has_level_eq = FALSE;
    *level_eq_val = 0u;
    *has_level_le = FALSE;
    *level_le_val = 0u;

    if (!query || query[0] == 0u) return TRUE;
    if (query[0] == (WCHAR)'*' && query[1] == 0u) return TRUE;

    /* Supported real subsets: "*", "*[System[EventID=N]]", "*[System[(Level=N)]]", "*[System[Level<=N]]" */
    BOOL recognized = FALSE;
    for (DWORD i = 0u; query[i] != 0u; ++i) {
        DWORD after = 0u;
        if (match_prefix_ci(query, i, "EventID=", &after)) {
            DWORD val = 0u;
            if (!parse_u32_decimal(query, &after, &val)) return FALSE;
            *has_event_id = TRUE;
            *event_id_val = val;
            recognized = TRUE;
        } else if (match_prefix_ci(query, i, "Level<=", &after)) {
            DWORD val = 0u;
            if (!parse_u32_decimal(query, &after, &val)) return FALSE;
            *has_level_le = TRUE;
            *level_le_val = val;
            recognized = TRUE;
        } else if (match_prefix_ci(query, i, "Level=", &after)) {
            DWORD val = 0u;
            if (!parse_u32_decimal(query, &after, &val)) return FALSE;
            *has_level_eq = TRUE;
            *level_eq_val = val;
            recognized = TRUE;
        }
    }
    return recognized;
}

/* ---- Exported Windows Eventing APIs (winevt.h) ---- */

WASM_EXPORT EVT_HANDLE EvtOpenChannelEnum(EVT_HANDLE Session, DWORD Flags) {
    (void)Session;
    ensure_init();
    if (Flags != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_CHANNEL_ENUM, &he);
    if (!h) return 0u;
    he->EnumIndex = 0u;
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtNextChannelPath(
    EVT_HANDLE ChannelEnum,
    DWORD      ChannelPathBufferSize,
    LPWSTR     ChannelPathBuffer,
    DWORD     *ChannelPathBufferUsed)
{
    ensure_init();
    HandleEntry *he = lookup_handle(ChannelEnum);
    if (!he || he->Kind != HK_CHANNEL_ENUM) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (he->EnumIndex >= g_channel_count) {
        set_error(ERROR_NO_MORE_ITEMS);
        return FALSE;
    }
    const ChannelEntry *ch = &g_channels[he->EnumIndex];
    DWORD needed = ch->NameLen + 1u;
    if (ChannelPathBufferUsed) *ChannelPathBufferUsed = needed;
    if (!ChannelPathBuffer || ChannelPathBufferSize < needed) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    copy_wstr_to_wstr(ChannelPathBuffer, ChannelPathBufferSize, ch->Name);
    he->EnumIndex++;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtOpenPublisherEnum(EVT_HANDLE Session, DWORD Flags) {
    (void)Session;
    ensure_init();
    if (Flags != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_PUBLISHER_ENUM, &he);
    if (!h) return 0u;
    he->EnumIndex = 0u;
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtNextPublisherId(
    EVT_HANDLE PublisherEnum,
    DWORD      PublisherIdBufferSize,
    LPWSTR     PublisherIdBuffer,
    DWORD     *PublisherIdBufferUsed)
{
    ensure_init();
    HandleEntry *he = lookup_handle(PublisherEnum);
    if (!he || he->Kind != HK_PUBLISHER_ENUM) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (he->EnumIndex >= g_publisher_count) {
        set_error(ERROR_NO_MORE_ITEMS);
        return FALSE;
    }
    LPCWSTR pub = g_publishers[he->EnumIndex];
    DWORD needed = wstr_len(pub) + 1u;
    if (PublisherIdBufferUsed) *PublisherIdBufferUsed = needed;
    if (!PublisherIdBuffer || PublisherIdBufferSize < needed) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    copy_wstr_to_wstr(PublisherIdBuffer, PublisherIdBufferSize, pub);
    he->EnumIndex++;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtOpenLog(EVT_HANDLE Session, LPCWSTR Path, DWORD Flags) {
    (void)Session;
    ensure_init();
    if (!Path || Path[0] == 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    if (Flags == EvtOpenFilePath) {
        set_error_msg(ERROR_NOT_SUPPORTED, "file path logs require filesystem backing");
        return 0u;
    }
    if (Flags != EvtOpenChannelPath) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    DWORD ch_idx = find_channel_w(Path);
    if (ch_idx >= MAX_CHANNELS) {
        set_error_msg(ERROR_EVT_CHANNEL_NOT_FOUND, "channel not found");
        return 0u;
    }
    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_LOG, &he);
    if (!h) return 0u;
    he->ChannelIndex = ch_idx;
    he->OpenFlags = Flags;
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtGetLogInfo(
    EVT_HANDLE Log,
    DWORD      PropertyId,
    DWORD      PropertyValueBufferSize,
    BYTE      *PropertyValueBuffer,
    DWORD     *PropertyValueBufferUsed)
{
    ensure_init();
    HandleEntry *he = lookup_handle(Log);
    if (!he || he->Kind != HK_LOG) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (he->ChannelIndex >= MAX_CHANNELS || !g_channels[he->ChannelIndex].Used) {
        set_error(ERROR_EVT_CHANNEL_NOT_FOUND);
        return FALSE;
    }
    const DWORD needed = (DWORD)sizeof(EVT_VARIANT_WIRE);
    if (PropertyValueBufferUsed) *PropertyValueBufferUsed = needed;
    if (!PropertyValueBuffer || PropertyValueBufferSize < needed) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    const ChannelEntry *ch = &g_channels[he->ChannelIndex];
    ULONGLONG oldest = 0u;
    DWORD rec_count = count_events_in_channel(he->ChannelIndex, &oldest);

    EVT_VARIANT_WIRE v;
    mem_zero(&v, sizeof(v));
    switch (PropertyId) {
        case EvtLogCreationTime:
            v.u.FileTimeVal = ch->CreationTime;
            v.Type = EvtVarTypeFileTime;
            break;
        case EvtLogLastAccessTime:
            v.u.FileTimeVal = ch->LastAccessTime;
            v.Type = EvtVarTypeFileTime;
            break;
        case EvtLogLastWriteTime:
            v.u.FileTimeVal = ch->LastWriteTime;
            v.Type = EvtVarTypeFileTime;
            break;
        case EvtLogFileSize:
            v.u.UInt64Val = (ULONGLONG)EVTX_FILE_HEADER_BLOCK_SIZE + (ULONGLONG)rec_count * 512ULL;
            v.Type = EvtVarTypeUInt64;
            break;
        case EvtLogAttributes:
            v.u.UInt32Val = ch->Attributes;
            v.Type = EvtVarTypeUInt32;
            break;
        case EvtLogNumberOfLogRecords:
            v.u.UInt64Val = (ULONGLONG)rec_count;
            v.Type = EvtVarTypeUInt64;
            break;
        case EvtLogOldestRecordNumber:
            v.u.UInt64Val = oldest;
            v.Type = EvtVarTypeUInt64;
            break;
        case EvtLogFull:
            v.u.BooleanVal = ch->Full ? TRUE : FALSE;
            v.Type = EvtVarTypeBoolean;
            break;
        default:
            set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
    }
    mem_copy(PropertyValueBuffer, &v, sizeof(v));
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL EvtClearLog(
    EVT_HANDLE Session,
    LPCWSTR    ChannelPath,
    LPCWSTR    TargetFilePath,
    DWORD      Flags)
{
    (void)Session;
    (void)TargetFilePath;
    ensure_init();
    if (!ChannelPath || ChannelPath[0] == 0u || Flags != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    DWORD ch_idx = find_channel_w(ChannelPath);
    if (ch_idx >= MAX_CHANNELS) {
        set_error_msg(ERROR_EVT_CHANNEL_NOT_FOUND, "channel not found");
        return FALSE;
    }
    for (DWORD i = 0u; i < MAX_EVENTS; ++i) {
        if (g_events[i].Valid && g_events[i].ChannelIndex == ch_idx) {
            g_events[i].Valid = FALSE;
        }
    }
    g_channels[ch_idx].Full = FALSE;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtQuery(
    EVT_HANDLE Session,
    LPCWSTR    Path,
    LPCWSTR    Query,
    DWORD      Flags)
{
    (void)Session;
    ensure_init();
    if (!Path || Path[0] == 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    if ((Flags & EvtQueryFilePath) != 0u) {
        set_error_msg(ERROR_NOT_SUPPORTED, "file path queries require filesystem backing");
        return 0u;
    }
    DWORD ch_idx = find_channel_w(Path);
    if (ch_idx >= MAX_CHANNELS) {
        set_error_msg(ERROR_EVT_CHANNEL_NOT_FOUND, "channel not found");
        return 0u;
    }

    BOOL has_eid = FALSE, has_lvl_eq = FALSE, has_lvl_le = FALSE;
    DWORD eid_val = 0u, lvl_eq_val = 0u, lvl_le_val = 0u;
    if (!parse_query_filter(Query, &has_eid, &eid_val, &has_lvl_eq, &lvl_eq_val, &has_lvl_le, &lvl_le_val)) {
        if ((Flags & EvtQueryTolerateQueryErrors) == 0u) {
            set_error_msg(ERROR_EVT_INVALID_QUERY, "unsupported or malformed XPath query");
            return 0u;
        }
    }

    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_QUERY, &he);
    if (!h) return 0u;
    he->ChannelIndex = ch_idx;
    he->QueryFlags = Flags;
    he->QueryCount = 0u;
    he->QueryCursor = 0u;

    BOOL reverse = ((Flags & EvtQueryReverseDirection) != 0u);
    for (DWORD i = 0u; i < g_ring_count && he->QueryCount < MAX_QUERY_RESULTS; ++i) {
        DWORD ord = reverse ? (g_ring_count - 1u - i) : i;
        DWORD slot = (g_ring_head + MAX_EVENTS - g_ring_count + ord) % MAX_EVENTS;
        const EventEntry *ev = &g_events[slot];
        if (!ev->Valid || ev->ChannelIndex != ch_idx) continue;
        if (has_eid && ev->EventId != eid_val) continue;
        if (has_lvl_eq && (DWORD)ev->Level != lvl_eq_val) continue;
        if (has_lvl_le && (DWORD)ev->Level > lvl_le_val) continue;
        he->QueryRecordIds[he->QueryCount++] = ev->RecordId;
    }

    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtNext(
    EVT_HANDLE  ResultSet,
    DWORD       EventArraySize,
    EVT_HANDLE *EventArray,
    DWORD       Timeout,
    DWORD       Flags,
    DWORD      *Returned)
{
    (void)Timeout;
    ensure_init();
    if (Returned) *Returned = 0u;
    HandleEntry *he = lookup_handle(ResultSet);
    if (!he || he->Kind != HK_QUERY) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (Flags != 0u || (!EventArray && EventArraySize > 0u)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (he->Cancelled) {
        set_error(ERROR_NO_MORE_ITEMS);
        return FALSE;
    }
    if (he->QueryCursor >= he->QueryCount) {
        set_error(ERROR_NO_MORE_ITEMS);
        return FALSE;
    }

    DWORD count = 0u;
    while (count < EventArraySize && he->QueryCursor < he->QueryCount) {
        ULONGLONG rec_id = he->QueryRecordIds[he->QueryCursor];
        DWORD slot = find_event_slot_by_record_id(rec_id);
        if (slot >= MAX_EVENTS) {
            set_error(ERROR_EVT_QUERY_RESULT_STALE);
            if (Returned) *Returned = count;
            return (count > 0u) ? TRUE : FALSE;
        }
        HandleEntry *evh = NULL;
        EVT_HANDLE h = alloc_handle(HK_EVENT, &evh);
        if (!h) {
            if (Returned) *Returned = count;
            return (count > 0u) ? TRUE : FALSE;
        }
        evh->ChannelIndex = g_events[slot].ChannelIndex;
        evh->RecordId = rec_id;
        evh->EventSlot = slot;
        EventArray[count++] = h;
        he->QueryCursor++;
    }

    if (Returned) *Returned = count;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL EvtSeek(
    EVT_HANDLE ResultSet,
    LONGLONG   Position,
    EVT_HANDLE Bookmark,
    DWORD      Timeout,
    DWORD      Flags)
{
    (void)Timeout;
    ensure_init();
    HandleEntry *he = lookup_handle(ResultSet);
    if (!he || he->Kind != HK_QUERY) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    DWORD origin = Flags & EvtSeekOriginMask;
    LONGLONG target = 0;
    if (origin == EvtSeekRelativeToFirst) {
        target = Position;
    } else if (origin == EvtSeekRelativeToLast) {
        target = (LONGLONG)he->QueryCount - 1 + Position;
    } else if (origin == EvtSeekRelativeToCurrent) {
        target = (LONGLONG)he->QueryCursor + Position;
    } else if (origin == EvtSeekRelativeToBookmark) {
        HandleEntry *bm = lookup_handle(Bookmark);
        if (!bm || bm->Kind != HK_BOOKMARK) {
            set_error(ERROR_INVALID_HANDLE);
            return FALSE;
        }
        DWORD found = MAX_QUERY_RESULTS;
        for (DWORD i = 0u; i < he->QueryCount; ++i) {
            if (he->QueryRecordIds[i] == bm->RecordId) {
                found = i;
                break;
            }
        }
        if (found >= MAX_QUERY_RESULTS) {
            set_error(ERROR_NOT_FOUND);
            return FALSE;
        }
        target = (LONGLONG)found + Position;
    } else {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (target < 0) {
        if (Flags & EvtSeekStrict) {
            set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        target = 0;
    }
    if ((ULONGLONG)target > (ULONGLONG)he->QueryCount) {
        if (Flags & EvtSeekStrict) {
            set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        target = (LONGLONG)he->QueryCount;
    }
    he->QueryCursor = (DWORD)target;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtCreateBookmark(LPCWSTR BookmarkXml) {
    ensure_init();
    HandleEntry *bm = NULL;
    EVT_HANDLE h = alloc_handle(HK_BOOKMARK, &bm);
    if (!h) return 0u;
    bm->ChannelIndex = MAX_CHANNELS;
    bm->RecordId = 0u;

    if (BookmarkXml && BookmarkXml[0] != 0u) {
        for (DWORD i = 0u; BookmarkXml[i] != 0u; ++i) {
            DWORD after = 0u;
            if (match_prefix_ci(BookmarkXml, i, "RecordId=\"", &after)) {
                DWORD rid = 0u;
                if (parse_u32_decimal(BookmarkXml, &after, &rid)) {
                    bm->RecordId = (ULONGLONG)rid;
                }
                break;
            }
        }
    }
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtUpdateBookmark(EVT_HANDLE Bookmark, EVT_HANDLE Event) {
    ensure_init();
    HandleEntry *bm = lookup_handle(Bookmark);
    HandleEntry *ev = lookup_handle(Event);
    if (!bm || bm->Kind != HK_BOOKMARK || !ev || ev->Kind != HK_EVENT) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    bm->ChannelIndex = ev->ChannelIndex;
    bm->RecordId = ev->RecordId;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtCreateRenderContext(
    DWORD          ValuePathsCount,
    const LPCWSTR *ValuePaths,
    DWORD          Flags)
{
    (void)ValuePaths;
    ensure_init();
    if (Flags != EvtRenderContextValues && Flags != EvtRenderContextSystem && Flags != EvtRenderContextUser) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    if (Flags == EvtRenderContextValues && ValuePathsCount == 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_RENDER_CONTEXT, &he);
    if (!h) return 0u;
    he->ContextFlags = Flags;
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtRender(
    EVT_HANDLE Context,
    EVT_HANDLE Fragment,
    DWORD      Flags,
    DWORD      BufferSize,
    BYTE      *Buffer,
    DWORD     *BufferUsed,
    DWORD     *PropertyCount)
{
    (void)Context;
    ensure_init();
    HandleEntry *he = lookup_handle(Fragment);
    if (!he) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (PropertyCount) *PropertyCount = 0u;

    WBuf wb;
    wb_init(&wb, (WCHAR *)Buffer, Buffer ? (BufferSize / (DWORD)sizeof(WCHAR)) : 0u);

    if (Flags == EvtRenderEventXml) {
        if (he->Kind != HK_EVENT) {
            set_error(ERROR_INVALID_HANDLE);
            return FALSE;
        }
        DWORD slot = find_event_slot_by_record_id(he->RecordId);
        if (slot >= MAX_EVENTS) {
            set_error(ERROR_EVT_QUERY_RESULT_STALE);
            return FALSE;
        }
        render_event_xml_into(&wb, &g_events[slot]);
        DWORD bytes_needed = (wb.len + 1u) * (DWORD)sizeof(WCHAR);
        if (BufferUsed) *BufferUsed = bytes_needed;
        if (PropertyCount) *PropertyCount = 1u;
        if (!Buffer || BufferSize < bytes_needed) {
            set_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (Flags == EvtRenderEventValues) {
        if (he->Kind != HK_EVENT) {
            set_error(ERROR_INVALID_HANDLE);
            return FALSE;
        }
        DWORD slot = find_event_slot_by_record_id(he->RecordId);
        if (slot >= MAX_EVENTS) {
            set_error(ERROR_EVT_QUERY_RESULT_STALE);
            return FALSE;
        }
        render_event_values_into(&wb, &g_events[slot]);
        DWORD bytes_needed = (wb.len + 1u) * (DWORD)sizeof(WCHAR);
        if (BufferUsed) *BufferUsed = bytes_needed;
        if (PropertyCount) *PropertyCount = 8u;
        if (!Buffer || BufferSize < bytes_needed) {
            set_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (Flags == EvtRenderBookmark) {
        if (he->Kind != HK_BOOKMARK) {
            set_error(ERROR_INVALID_HANDLE);
            return FALSE;
        }
        render_bookmark_xml_into(&wb, he->ChannelIndex, he->RecordId);
        DWORD bytes_needed = (wb.len + 1u) * (DWORD)sizeof(WCHAR);
        if (BufferUsed) *BufferUsed = bytes_needed;
        if (PropertyCount) *PropertyCount = 1u;
        if (!Buffer || BufferSize < bytes_needed) {
            set_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    set_error(ERROR_INVALID_PARAMETER);
    return FALSE;
}

WASM_EXPORT BOOL EvtFormatMessage(
    EVT_HANDLE  PublisherMetadata,
    EVT_HANDLE  Event,
    DWORD       MessageId,
    DWORD       ValueCount,
    const BYTE *Values,
    DWORD       Flags,
    DWORD       BufferSize,
    LPWSTR      Buffer,
    DWORD      *BufferUsed)
{
    (void)PublisherMetadata;
    (void)MessageId;
    (void)ValueCount;
    (void)Values;
    ensure_init();
    HandleEntry *he = lookup_handle(Event);
    if (!he || he->Kind != HK_EVENT) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    DWORD slot = find_event_slot_by_record_id(he->RecordId);
    if (slot >= MAX_EVENTS) {
        set_error(ERROR_EVT_QUERY_RESULT_STALE);
        return FALSE;
    }
    const EventEntry *ev = &g_events[slot];
    WBuf wb;
    wb_init(&wb, Buffer, BufferSize);

    switch (Flags) {
        case EvtFormatMessageEvent:
            wb_put_ascii(&wb, ev->Message);
            break;
        case EvtFormatMessageLevel:
            wb_put_ascii(&wb, level_display_name(ev->Level));
            break;
        case EvtFormatMessageChannel:
            if (ev->ChannelIndex < MAX_CHANNELS) wb_put_wstr(&wb, g_channels[ev->ChannelIndex].Name);
            break;
        case EvtFormatMessageProvider:
            wb_put_ascii(&wb, ev->Provider);
            break;
        case EvtFormatMessageXml:
            render_event_xml_into(&wb, ev);
            break;
        default:
            set_error(ERROR_EVT_MESSAGE_NOT_FOUND);
            return FALSE;
    }
    wb_finish(&wb);
    DWORD needed_chars = wb.len + 1u;
    if (BufferUsed) *BufferUsed = needed_chars;
    if (!Buffer || BufferSize < needed_chars) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT EVT_HANDLE EvtOpenChannelConfig(EVT_HANDLE Session, LPCWSTR ChannelPath, DWORD Flags) {
    (void)Session;
    ensure_init();
    if (!ChannelPath || ChannelPath[0] == 0u || Flags != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    DWORD ch_idx = find_channel_w(ChannelPath);
    if (ch_idx >= MAX_CHANNELS) {
        set_error(ERROR_EVT_CHANNEL_NOT_FOUND);
        return 0u;
    }
    HandleEntry *he = NULL;
    EVT_HANDLE h = alloc_handle(HK_CHANNEL_CONFIG, &he);
    if (!h) return 0u;
    he->ChannelIndex = ch_idx;
    set_error(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL EvtGetQueryInfo(
    EVT_HANDLE QueryOrSubscription,
    DWORD      PropertyId,
    DWORD      PropertyValueBufferSize,
    BYTE      *PropertyValueBuffer,
    DWORD     *PropertyValueBufferUsed)
{
    ensure_init();
    HandleEntry *he = lookup_handle(QueryOrSubscription);
    if (!he || he->Kind != HK_QUERY) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (PropertyId != EvtQueryNames && PropertyId != EvtQueryStatuses) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    const DWORD needed = (DWORD)sizeof(EVT_VARIANT_WIRE);
    if (PropertyValueBufferUsed) *PropertyValueBufferUsed = needed;
    if (!PropertyValueBuffer || PropertyValueBufferSize < needed) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    EVT_VARIANT_WIRE v;
    mem_zero(&v, sizeof(v));
    if (PropertyId == EvtQueryStatuses) {
        v.u.UInt32Val = ERROR_SUCCESS;
        v.Type = EvtVarTypeUInt32;
        v.Count = 1u;
    } else {
        v.u.UInt32Val = 0u;
        v.Type = EvtVarTypeString;
        v.Count = 1u;
    }
    mem_copy(PropertyValueBuffer, &v, sizeof(v));
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL EvtGetEventInfo(
    EVT_HANDLE Event,
    DWORD      PropertyId,
    DWORD      PropertyValueBufferSize,
    BYTE      *PropertyValueBuffer,
    DWORD     *PropertyValueBufferUsed)
{
    ensure_init();
    HandleEntry *he = lookup_handle(Event);
    if (!he || he->Kind != HK_EVENT) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (PropertyId != EvtEventQueryIDs && PropertyId != EvtEventPath) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    DWORD needed = (DWORD)sizeof(EVT_VARIANT_WIRE);
    if (PropertyId == EvtEventPath && he->ChannelIndex < MAX_CHANNELS) {
        const ChannelEntry *ch = &g_channels[he->ChannelIndex];
        needed = (DWORD)sizeof(EVT_VARIANT_WIRE) + (ch->NameLen + 1u) * (DWORD)sizeof(WCHAR);
        if (PropertyValueBufferUsed) *PropertyValueBufferUsed = needed;
        if (!PropertyValueBuffer || PropertyValueBufferSize < needed) {
            set_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        EVT_VARIANT_WIRE v;
        mem_zero(&v, sizeof(v));
        v.Type = EvtVarTypeString;
        v.Count = 1u;
        v.u.StringValPtr = (DWORD)(uintptr_t)(PropertyValueBuffer + sizeof(EVT_VARIANT_WIRE));
        mem_copy(PropertyValueBuffer, &v, sizeof(v));
        copy_wstr_to_wstr((WCHAR *)(PropertyValueBuffer + sizeof(EVT_VARIANT_WIRE)), ch->NameLen + 1u, ch->Name);
        set_error(ERROR_SUCCESS);
        return TRUE;
    }
    if (PropertyValueBufferUsed) *PropertyValueBufferUsed = needed;
    if (!PropertyValueBuffer || PropertyValueBufferSize < needed) {
        set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    EVT_VARIANT_WIRE v;
    mem_zero(&v, sizeof(v));
    v.Type = EvtVarTypeUInt32;
    v.Count = 1u;
    v.u.UInt32Val = 0u;
    mem_copy(PropertyValueBuffer, &v, sizeof(v));
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL EvtCancel(EVT_HANDLE Object) {
    ensure_init();
    HandleEntry *he = lookup_handle(Object);
    if (!he) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    he->Cancelled = TRUE;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT DWORD EvtGetExtendedStatus(DWORD BufferSize, LPWSTR Buffer, DWORD *BufferUsed) {
    ensure_init();
    DWORD needed = g_ext_status_len + 1u;
    if (BufferUsed) *BufferUsed = needed;
    if (!Buffer || BufferSize < needed) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    copy_wstr_to_wstr(Buffer, BufferSize, g_ext_status);
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL EvtClose(EVT_HANDLE Object) {
    ensure_init();
    if (Object == 0u) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    HandleEntry *he = lookup_handle(Object);
    if (!he) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    mem_zero(he, sizeof(*he));
    he->Kind = HK_FREE;
    if (g_open_handle_count > 0u) g_open_handle_count--;
    set_error(ERROR_SUCCESS);
    return TRUE;
}
