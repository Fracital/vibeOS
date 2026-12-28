/*
 * Modern Windows winsta.dll / wtsapi32.dll core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Remote Desktop Services SDK contracts:
 *       wtsapi32.h (WTS_CONNECTSTATE_CLASS, WTS_INFO_CLASS,
 *                   WTS_SESSION_INFOA/W, WTS_CLIENT_DISPLAY,
 *                   WTS_CLIENT_ADDRESS, WTS_PROCESS_INFOA/W,
 *                   WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
 *                   NOTIFY_FOR_THIS_SESSION, NOTIFY_FOR_ALL_SESSIONS,
 *                   WTSOpenServerA/W, WTSCloseServer,
 *                   WTSEnumerateSessionsA/W, WTSQuerySessionInformationA/W,
 *                   WTSDisconnectSession, WTSLogoffSession,
 *                   WTSFreeMemory, WTSFreeMemoryExA/W,
 *                   WTSRegisterSessionNotification/Ex,
 *                   WTSUnRegisterSessionNotification/Ex,
 *                   WTSEnumerateProcessesA/W, WTSTerminateProcess,
 *                   WTSQueryUserToken, WTSWaitSystemEvent)
 *       winbase.h  (ProcessIdToSessionId contract, mapped here as
 *                   WTSProcessIdToSessionId)
 *       winerror.h (ERROR_SUCCESS, ERROR_FILE_NOT_FOUND,
 *                   ERROR_INVALID_HANDLE, ERROR_NOT_ENOUGH_MEMORY,
 *                   ERROR_INVALID_PARAMETER, ERROR_INSUFFICIENT_BUFFER,
 *                   ERROR_NOT_SUPPORTED, ERROR_ACCESS_DENIED,
 *                   ERROR_NO_MORE_ITEMS, ERROR_CTX_WINSTATION_NOT_FOUND)
 *       winsta.dll internal contracts (WinStationOpenServerA/W,
 *                   WinStationCloseServer, WinStationEnumerateA/W,
 *                   WinStationFreeMemory, WinStationQueryInformationA/W,
 *                   WinStationSetInformationA/W, WinStationDisconnect,
 *                   WinStationReset, WinStationIsSessionRemoteable,
 *                   WinStationGetProcessSid,
 *                   WinStationRegisterConsoleNotification,
 *                   WinStationUnRegisterConsoleNotification)
 *   - Repo overlapping contracts:
 *       src/nt/x86hle/winlogon.ts
 *         (WTS_ACTIVE..WTS_INIT = 0..9,
 *          WTS_SESSION_LOGON/LOGOFF/LOCK/UNLOCK = 5..8,
 *          WinSta0 and desktop records)
 *       src/nt/x86hle/win32Hle.ts
 *         (WTSGetActiveConsoleSessionId = 1,
 *          WTSEnumerateSessionsA/W seeded with Session 0 "Services"
 *          WTSDisconnected and Session 1 "Console" WTSActive,
 *          WTSRegisterSessionNotification / UnRegister,
 *          WinStationOpenServer/CloseServer/QueryInformation/
 *          GetProcessSid/IsSessionRemoteable)
 *       src/nt/x86hle/liberntDlls.ts
 *         (WTSQuerySessionInformationA/W for SessionId=4, UserName=5,
 *          WinStationName=6, DomainName=7, ConnectState=8, ClientName=10;
 *          defaults "user", "Console", "LIBERNT", "VIBEOS"; WTSFreeMemory)
 *       src/nt/x86hle/explorerDlls.ts
 *         (WinStationRegisterConsoleNotification, WinStationSetInformationW,
 *          WinStationDisconnect, WinStationIsSessionRemoteable)
 *       rust/crates/vibe-win/src/compat_win32_dlls.rs
 *         (winstation_get_process_sid default "S-1-5-18")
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
typedef uint32_t ULONG;
typedef uint32_t ULONG_PTR;
typedef uint32_t HANDLE;
typedef uint32_t HWND;
typedef uint64_t UINT64;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS                  0u
#define ERROR_FILE_NOT_FOUND           2u
#define ERROR_ACCESS_DENIED            5u
#define ERROR_INVALID_HANDLE           6u
#define ERROR_NOT_ENOUGH_MEMORY        8u
#define ERROR_NOT_SUPPORTED            50u
#define ERROR_INVALID_PARAMETER        87u
#define ERROR_INSUFFICIENT_BUFFER      122u
#define ERROR_NO_MORE_ITEMS            259u
#define ERROR_CTX_WINSTATION_NOT_FOUND 7022u

/* ---- WTS constants (wtsapi32.h) ---- */

#define WTS_CURRENT_SERVER_HANDLE 0u
#define WTS_CURRENT_SESSION       0xFFFFFFFFu

#define NOTIFY_FOR_THIS_SESSION   0u
#define NOTIFY_FOR_ALL_SESSIONS   1u

#define WTS_PROTOCOL_TYPE_CONSOLE 0u
#define WTS_PROTOCOL_TYPE_ICA     1u
#define WTS_PROTOCOL_TYPE_RDP     2u

/* WTS_CONNECTSTATE_CLASS */
#define WTSActive       0u
#define WTSConnected    1u
#define WTSConnectQuery 2u
#define WTSShadow       3u
#define WTSDisconnected 4u
#define WTSIdle         5u
#define WTSListen       6u
#define WTSReset        7u
#define WTSDown         8u
#define WTSInit         9u
#define WTS_STATE_COUNT 10u

/* WTS_INFO_CLASS */
#define WTSInitialProgram     0u
#define WTSApplicationName    1u
#define WTSWorkingDirectory   2u
#define WTSOEMId              3u
#define WTSSessionId          4u
#define WTSUserName           5u
#define WTSWinStationName     6u
#define WTSDomainName         7u
#define WTSConnectState       8u
#define WTSClientBuildNumber  9u
#define WTSClientName         10u
#define WTSClientDirectory    11u
#define WTSClientProductId    12u
#define WTSClientHardwareId   13u
#define WTSClientAddress      14u
#define WTSClientDisplay      15u
#define WTSClientProtocolType 16u
#define WTSIdleTime           17u
#define WTSLogonTime          18u
#define WTSIncomingBytes      19u
#define WTSOutgoingBytes      20u
#define WTSIncomingFrames     21u
#define WTSOutgoingFrames     22u
#define WTSClientInfo         23u
#define WTSSessionInfo        24u
#define WTSSessionInfoEx      25u
#define WTSConfigInfo         26u
#define WTSValidationInfo     27u
#define WTSSessionAddressV4   28u
#define WTSIsRemoteSession    29u

/* WM_WTSSESSION_CHANGE notification codes */
#define WTS_CONSOLE_CONNECT        1u
#define WTS_CONSOLE_DISCONNECT     2u
#define WTS_REMOTE_CONNECT         3u
#define WTS_REMOTE_DISCONNECT      4u
#define WTS_SESSION_LOGON          5u
#define WTS_SESSION_LOGOFF         6u
#define WTS_SESSION_LOCK           7u
#define WTS_SESSION_UNLOCK         8u
#define WTS_SESSION_REMOTE_CONTROL 9u

/* WTS_EVENT_* flags for WTSWaitSystemEvent */
#define WTS_EVENT_NONE        0x00000000u
#define WTS_EVENT_CREATE      0x00000001u
#define WTS_EVENT_DELETE      0x00000002u
#define WTS_EVENT_RENAME      0x00000004u
#define WTS_EVENT_CONNECT     0x00000008u
#define WTS_EVENT_DISCONNECT  0x00000010u
#define WTS_EVENT_LOGON       0x00000020u
#define WTS_EVENT_LOGOFF      0x00000040u
#define WTS_EVENT_STATECHANGE 0x00000080u
#define WTS_EVENT_LICENSE     0x00000100u
#define WTS_EVENT_ALL         0x7FFFFFFFu

/* Window station access rights */
#define WINSTA_ALL_ACCESS 0x000F037Fu

/* WinStationInformationClass values */
#define WinStationCreateData        0u
#define WinStationConfiguration     1u
#define WinStationInformation       8u
#define WinStationClient            10u
#define WinStationRemoteAddress     29u

/* ---- Static pool capacities ---- */

#define WTS_MAX_SERVERS       16u
#define WTS_MAX_SESSIONS      32u
#define WTS_MAX_WINSTATIONS   16u
#define WTS_MAX_PROCESSES     64u
#define WTS_MAX_NOTIFY_REGS   64u
#define WTS_MAX_NOTIFY_EVENTS 64u
#define WTS_NAME_MAX          64u
#define WTS_SID_MAX           64u
#define WTS_PATH_MAX          128u
#define WTS_POOL_BYTES        32768u
#define WTS_POOL_BLOCKS       64u
#define WTS_SCRATCH_BYTES     8192u

/* ---- Public Win32 structures (wasm32 ILP32 layout) ---- */

typedef struct {
    DWORD SessionId;
    DWORD pWinStationName; /* LPSTR / LPWSTR */
    DWORD State;           /* WTS_CONNECTSTATE_CLASS */
} WTS_SESSION_INFO;

typedef struct {
    DWORD HorizontalResolution;
    DWORD VerticalResolution;
    DWORD ColorDepth;
} WTS_CLIENT_DISPLAY;

typedef struct {
    DWORD AddressFamily;
    BYTE  Address[20];
} WTS_CLIENT_ADDRESS;

typedef struct {
    DWORD SessionId;
    DWORD ProcessId;
    DWORD pProcessName; /* LPSTR / LPWSTR */
    DWORD pUserSid;     /* LPSTR (textual SID) or PSID */
} WTS_PROCESS_INFO;

typedef struct {
    DWORD LogonId;
    DWORD WinStationName; /* LPSTR / LPWSTR */
    DWORD State;
} WINSTATION_INFO_ITEM;

typedef struct {
    DWORD hwnd;
    DWORD eventCode;
    DWORD sessionId;
    DWORD flags;
} WTS_NOTIFY_EVENT;

/* ---- Internal static records ---- */

typedef struct {
    BOOL inUse;
    DWORD handle;
    char name[WTS_NAME_MAX];
} WtsServerRecord;

typedef struct {
    BOOL   inUse;
    DWORD  sessionId;
    DWORD  state;
    BOOL   locked;
    BOOL   isRemote;
    WORD   protocolType;
    WORD   clientProductId;
    DWORD  clientBuildNumber;
    DWORD  clientHardwareId;
    DWORD  horizRes;
    DWORD  vertRes;
    DWORD  colorDepth;
    DWORD  addressFamily;
    BYTE   clientAddress[20];
    UINT64 idleTime;
    UINT64 logonTime;
    DWORD  incomingBytes;
    DWORD  outgoingBytes;
    DWORD  incomingFrames;
    DWORD  outgoingFrames;
    char   winStationName[WTS_NAME_MAX];
    char   userName[WTS_NAME_MAX];
    char   domainName[WTS_NAME_MAX];
    char   clientName[WTS_NAME_MAX];
    char   initialProgram[WTS_PATH_MAX];
    char   workingDirectory[WTS_PATH_MAX];
    char   clientDirectory[WTS_PATH_MAX];
} WtsSessionRecord;

typedef struct {
    BOOL  inUse;
    DWORD handle;
    DWORD sessionId;
    DWORD access;
    BOOL  interactive;
    char  name[WTS_NAME_MAX];
} WtsWinStationRecord;

typedef struct {
    BOOL  inUse;
    DWORD processId;
    DWORD sessionId;
    char  name[WTS_NAME_MAX];
    char  sid[WTS_SID_MAX];
} WtsProcessRecord;

typedef struct {
    BOOL  inUse;
    DWORD hwnd;
    DWORD flags;
    DWORD serverHandle;
    BOOL  consoleOnly;
} WtsNotifyReg;

typedef struct {
    BOOL  inUse;
    DWORD offset;
    DWORD size;
} WtsAllocBlock;

/* ---- Global static state (zero imports) ---- */

static BOOL g_initialized = FALSE;
static DWORD g_lastError = ERROR_SUCCESS;
static DWORD g_activeConsoleSessionId = 1u;
static DWORD g_nextServerHandle = 0x1001u;
static DWORD g_nextWinStaHandle = 0x2001u;
static DWORD g_pendingEventMask = 0u;

static WtsServerRecord     g_servers[WTS_MAX_SERVERS];
static WtsSessionRecord    g_sessions[WTS_MAX_SESSIONS];
static WtsWinStationRecord g_winStations[WTS_MAX_WINSTATIONS];
static WtsProcessRecord    g_processes[WTS_MAX_PROCESSES];
static WtsNotifyReg        g_notifyRegs[WTS_MAX_NOTIFY_REGS];

static WTS_NOTIFY_EVENT g_eventQueue[WTS_MAX_NOTIFY_EVENTS];
static DWORD g_eventHead = 0u;
static DWORD g_eventTail = 0u;
static DWORD g_eventCount = 0u;

static BYTE          g_poolMem[WTS_POOL_BYTES];
static WtsAllocBlock g_poolBlocks[WTS_POOL_BLOCKS];
static BYTE          g_scratch[WTS_SCRATCH_BYTES];

/* ---- Freestanding memory and string helpers ---- */

static void wts_memset(void *dst, BYTE value, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = value;
    }
}

static void wts_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static size_t wts_strlen(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static void wts_copy_str(char *dst, const char *src, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) return;
    if (src) {
        while (i + 1 < cap && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static void wts_copy_wstr_to_ascii(char *dst, const WCHAR *src, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) return;
    if (src) {
        while (i + 1 < cap && src[i] != 0) {
            WCHAR ch = src[i];
            dst[i] = (ch < 128u) ? (char)ch : '?';
            i++;
        }
    }
    dst[i] = '\0';
}

static void wts_write_str_a(char *dst, const char *src, size_t charsWithNul) {
    size_t i = 0;
    if (!dst || charsWithNul == 0) return;
    if (src) {
        while (i + 1 < charsWithNul && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static void wts_write_str_w(WCHAR *dst, const char *src, size_t charsWithNul) {
    size_t i = 0;
    if (!dst || charsWithNul == 0) return;
    if (src) {
        while (i + 1 < charsWithNul && src[i] != '\0') {
            dst[i] = (WCHAR)(BYTE)src[i];
            i++;
        }
    }
    dst[i] = 0;
}

static char wts_tolower_ascii(char c) {
    if (c >= 'A' && c <= 'Z') return (char)(c + ('a' - 'A'));
    return c;
}

static BOOL wts_streq_icase(const char *a, const char *b) {
    size_t i = 0;
    if (!a || !b) return FALSE;
    while (a[i] != '\0' && b[i] != '\0') {
        if (wts_tolower_ascii(a[i]) != wts_tolower_ascii(b[i])) return FALSE;
        i++;
    }
    return a[i] == b[i];
}

static BOOL wts_is_local_server_name(const char *name) {
    if (!name || name[0] == '\0') return TRUE;
    if (wts_streq_icase(name, ".") ||
        wts_streq_icase(name, "localhost") ||
        wts_streq_icase(name, "VIBEOS")) {
        return TRUE;
    }
    return FALSE;
}

/* ---- Static memory pool (for WTSFreeMemory) ---- */

static DWORD wts_align8(DWORD n) {
    return (n + 7u) & ~7u;
}

static void *wts_pool_alloc(DWORD size) {
    DWORD needed = wts_align8(size == 0u ? 8u : size);
    DWORD slot = WTS_POOL_BLOCKS;
    DWORD i;
    DWORD offset = 0u;

    for (i = 0; i < WTS_POOL_BLOCKS; i++) {
        if (!g_poolBlocks[i].inUse) {
            slot = i;
            break;
        }
    }
    if (slot == WTS_POOL_BLOCKS) {
        g_lastError = ERROR_NOT_ENOUGH_MEMORY;
        return NULL;
    }

    /* First-fit scan over aligned gaps */
    while (offset + needed <= WTS_POOL_BYTES) {
        BOOL overlap = FALSE;
        DWORD nextOffset = offset;
        for (i = 0; i < WTS_POOL_BLOCKS; i++) {
            DWORD bStart, bEnd;
            if (!g_poolBlocks[i].inUse) continue;
            bStart = g_poolBlocks[i].offset;
            bEnd = bStart + g_poolBlocks[i].size;
            if (offset < bEnd && offset + needed > bStart) {
                overlap = TRUE;
                if (bEnd > nextOffset) nextOffset = bEnd;
            }
        }
        if (!overlap) {
            g_poolBlocks[slot].inUse = TRUE;
            g_poolBlocks[slot].offset = offset;
            g_poolBlocks[slot].size = needed;
            wts_memset(g_poolMem + offset, 0, needed);
            return g_poolMem + offset;
        }
        offset = wts_align8(nextOffset);
    }

    g_lastError = ERROR_NOT_ENOUGH_MEMORY;
    return NULL;
}

static BOOL wts_pool_free(void *ptr) {
    uintptr_t p;
    uintptr_t base;
    DWORD offset;
    DWORD i;
    if (!ptr) return TRUE;
    p = (uintptr_t)ptr;
    base = (uintptr_t)g_poolMem;
    if (p < base || p >= base + WTS_POOL_BYTES) {
        return FALSE;
    }
    offset = (DWORD)(p - base);
    for (i = 0; i < WTS_POOL_BLOCKS; i++) {
        if (g_poolBlocks[i].inUse && g_poolBlocks[i].offset == offset) {
            g_poolBlocks[i].inUse = FALSE;
            g_poolBlocks[i].offset = 0u;
            g_poolBlocks[i].size = 0u;
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Lookup and notification helpers ---- */

static BOOL wts_is_valid_server_handle(DWORD hServer) {
    DWORD i;
    if (hServer == WTS_CURRENT_SERVER_HANDLE) return TRUE;
    for (i = 0; i < WTS_MAX_SERVERS; i++) {
        if (g_servers[i].inUse && g_servers[i].handle == hServer) return TRUE;
    }
    return FALSE;
}

static WtsSessionRecord *wts_find_session(DWORD sessionId) {
    DWORD target = (sessionId == WTS_CURRENT_SESSION) ? g_activeConsoleSessionId : sessionId;
    DWORD i;
    for (i = 0; i < WTS_MAX_SESSIONS; i++) {
        if (g_sessions[i].inUse && g_sessions[i].sessionId == target) {
            return &g_sessions[i];
        }
    }
    return NULL;
}

static WtsProcessRecord *wts_find_process(DWORD pid) {
    DWORD i;
    for (i = 0; i < WTS_MAX_PROCESSES; i++) {
        if (g_processes[i].inUse && g_processes[i].processId == pid) {
            return &g_processes[i];
        }
    }
    return NULL;
}

static void wts_emit_event(DWORD eventCode, DWORD sessionId, DWORD maskFlag) {
    DWORD i;
    g_pendingEventMask |= maskFlag;
    for (i = 0; i < WTS_MAX_NOTIFY_REGS; i++) {
        WtsNotifyReg *reg = &g_notifyRegs[i];
        if (!reg->inUse) continue;
        if (reg->flags == NOTIFY_FOR_THIS_SESSION && sessionId != g_activeConsoleSessionId) {
            continue;
        }
        if (g_eventCount < WTS_MAX_NOTIFY_EVENTS) {
            WTS_NOTIFY_EVENT *ev = &g_eventQueue[g_eventTail];
            ev->hwnd = reg->hwnd;
            ev->eventCode = eventCode;
            ev->sessionId = sessionId;
            ev->flags = reg->flags;
            g_eventTail = (g_eventTail + 1u) % WTS_MAX_NOTIFY_EVENTS;
            g_eventCount++;
        }
    }
}

static void wts_seed_session(
    DWORD slot,
    DWORD sessionId,
    const char *winStationName,
    DWORD state,
    const char *userName,
    const char *domainName,
    const char *clientName,
    WORD protocolType,
    BOOL isRemote
) {
    WtsSessionRecord *s = &g_sessions[slot];
    wts_memset(s, 0, sizeof(*s));
    s->inUse = TRUE;
    s->sessionId = sessionId;
    s->state = state;
    s->locked = FALSE;
    s->isRemote = isRemote;
    s->protocolType = protocolType;
    s->clientProductId = 1u;
    s->clientBuildNumber = 26100u;
    s->clientHardwareId = 0u;
    s->horizRes = 1280u;
    s->vertRes = 720u;
    s->colorDepth = 32u;
    s->addressFamily = 2u; /* AF_INET */
    s->clientAddress[2] = 127u;
    s->clientAddress[3] = 0u;
    s->clientAddress[4] = 0u;
    s->clientAddress[5] = 1u;
    s->logonTime = 133700000000000000ULL;
    wts_copy_str(s->winStationName, winStationName, WTS_NAME_MAX);
    wts_copy_str(s->userName, userName, WTS_NAME_MAX);
    wts_copy_str(s->domainName, domainName, WTS_NAME_MAX);
    wts_copy_str(s->clientName, clientName, WTS_NAME_MAX);
    wts_copy_str(s->initialProgram, "", WTS_PATH_MAX);
    wts_copy_str(s->workingDirectory, "C:\\Users\\user", WTS_PATH_MAX);
    wts_copy_str(s->clientDirectory, "C:\\Windows\\System32", WTS_PATH_MAX);
}

static void wts_seed_winstation(
    DWORD slot,
    DWORD sessionId,
    const char *name,
    BOOL interactive
) {
    WtsWinStationRecord *w = &g_winStations[slot];
    wts_memset(w, 0, sizeof(*w));
    w->inUse = TRUE;
    w->handle = g_nextWinStaHandle++;
    w->sessionId = sessionId;
    w->access = WINSTA_ALL_ACCESS;
    w->interactive = interactive;
    wts_copy_str(w->name, name, WTS_NAME_MAX);
}

static void wts_seed_process(
    DWORD slot,
    DWORD pid,
    DWORD sessionId,
    const char *name,
    const char *sid
) {
    WtsProcessRecord *p = &g_processes[slot];
    wts_memset(p, 0, sizeof(*p));
    p->inUse = TRUE;
    p->processId = pid;
    p->sessionId = sessionId;
    wts_copy_str(p->name, name, WTS_NAME_MAX);
    wts_copy_str(p->sid, sid, WTS_SID_MAX);
}

static void wts_ensure_init(void) {
    if (g_initialized) return;
    g_initialized = TRUE;
    g_lastError = ERROR_SUCCESS;
    g_activeConsoleSessionId = 1u;
    g_nextServerHandle = 0x1001u;
    g_nextWinStaHandle = 0x2001u;
    g_pendingEventMask = 0u;
    g_eventHead = 0u;
    g_eventTail = 0u;
    g_eventCount = 0u;

    wts_memset(g_servers, 0, sizeof(g_servers));
    wts_memset(g_sessions, 0, sizeof(g_sessions));
    wts_memset(g_winStations, 0, sizeof(g_winStations));
    wts_memset(g_processes, 0, sizeof(g_processes));
    wts_memset(g_notifyRegs, 0, sizeof(g_notifyRegs));
    wts_memset(g_eventQueue, 0, sizeof(g_eventQueue));
    wts_memset(g_poolBlocks, 0, sizeof(g_poolBlocks));
    wts_memset(g_poolMem, 0, sizeof(g_poolMem));

    /* Session 0: Services (WTSDisconnected), Session 1: Console (WTSActive) */
    wts_seed_session(0u, 0u, "Services", WTSDisconnected, "SYSTEM", "NT AUTHORITY", "", WTS_PROTOCOL_TYPE_CONSOLE, FALSE);
    wts_seed_session(1u, 1u, "Console", WTSActive, "user", "LIBERNT", "VIBEOS", WTS_PROTOCOL_TYPE_CONSOLE, FALSE);

    /* Window stations */
    wts_seed_winstation(0u, 1u, "WinSta0", TRUE);
    wts_seed_winstation(1u, 0u, "Service-0x0-3e7$", FALSE);

    /* Seeded processes matching repo conventions */
    wts_seed_process(0u, 0u, 0u, "System Idle Process", "S-1-5-18");
    wts_seed_process(1u, 4u, 0u, "System", "S-1-5-18");
    wts_seed_process(2u, 1024u, 1u, "explorer.exe", "S-1-5-21-1000-1000-1000-1001");
}

static BOOL wts_is_valid_transition(DWORD oldState, DWORD newState) {
    if (newState >= WTS_STATE_COUNT) return FALSE;
    if (oldState == newState) return TRUE;
    switch (oldState) {
        case WTSInit:
            return newState == WTSListen || newState == WTSIdle ||
                   newState == WTSConnected || newState == WTSActive ||
                   newState == WTSDisconnected || newState == WTSDown;
        case WTSListen:
            return newState == WTSConnected || newState == WTSActive ||
                   newState == WTSIdle || newState == WTSReset ||
                   newState == WTSDown;
        case WTSIdle:
            return newState == WTSConnected || newState == WTSConnectQuery ||
                   newState == WTSActive || newState == WTSDisconnected ||
                   newState == WTSReset || newState == WTSDown;
        case WTSConnectQuery:
            return newState == WTSConnected || newState == WTSActive ||
                   newState == WTSDisconnected || newState == WTSReset;
        case WTSConnected:
            return newState == WTSActive || newState == WTSDisconnected ||
                   newState == WTSShadow || newState == WTSReset ||
                   newState == WTSIdle;
        case WTSActive:
            return newState == WTSDisconnected || newState == WTSShadow ||
                   newState == WTSReset || newState == WTSIdle ||
                   newState == WTSDown;
        case WTSShadow:
            return newState == WTSActive || newState == WTSDisconnected ||
                   newState == WTSReset;
        case WTSDisconnected:
            return newState == WTSConnected || newState == WTSActive ||
                   newState == WTSConnectQuery || newState == WTSReset ||
                   newState == WTSIdle || newState == WTSDown;
        case WTSReset:
            return newState == WTSInit || newState == WTSIdle ||
                   newState == WTSDisconnected || newState == WTSDown;
        case WTSDown:
            return newState == WTSInit || newState == WTSReset ||
                   newState == WTSIdle;
        default:
            return FALSE;
    }
}

/* ---- Module control and test/host helpers ---- */

WASM_EXPORT void WTS_ResetState(void) {
    g_initialized = FALSE;
    wts_ensure_init();
}

WASM_EXPORT DWORD WTS_GetLastError(void) {
    wts_ensure_init();
    return g_lastError;
}

WASM_EXPORT void WTS_SetLastError(DWORD err) {
    wts_ensure_init();
    g_lastError = err;
}

WASM_EXPORT DWORD WTS_GetScratchBase(void) {
    wts_ensure_init();
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD WTS_GetScratchSize(void) {
    return WTS_SCRATCH_BYTES;
}

WASM_EXPORT DWORD WTS_GetAllocatedBlockCount(void) {
    DWORD count = 0u;
    DWORD i;
    wts_ensure_init();
    for (i = 0; i < WTS_POOL_BLOCKS; i++) {
        if (g_poolBlocks[i].inUse) count++;
    }
    return count;
}

WASM_EXPORT DWORD WTS_GetNotificationEventCount(void) {
    wts_ensure_init();
    return g_eventCount;
}

WASM_EXPORT BOOL WTS_PopNotificationEvent(WTS_NOTIFY_EVENT *pOut) {
    wts_ensure_init();
    if (!pOut || g_eventCount == 0u) return FALSE;
    *pOut = g_eventQueue[g_eventHead];
    g_eventHead = (g_eventHead + 1u) % WTS_MAX_NOTIFY_EVENTS;
    g_eventCount--;
    return TRUE;
}

WASM_EXPORT BOOL WTS_CreateSessionA(
    DWORD sessionId,
    LPCSTR winStationName,
    DWORD initialState,
    BOOL isRemote,
    WORD protocolType
) {
    DWORD slot = WTS_MAX_SESSIONS;
    DWORD i;
    wts_ensure_init();
    if (initialState >= WTS_STATE_COUNT) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < WTS_MAX_SESSIONS; i++) {
        if (g_sessions[i].inUse && g_sessions[i].sessionId == sessionId) {
            g_lastError = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        if (!g_sessions[i].inUse && slot == WTS_MAX_SESSIONS) {
            slot = i;
        }
    }
    if (slot == WTS_MAX_SESSIONS) {
        g_lastError = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    wts_seed_session(
        slot,
        sessionId,
        winStationName ? winStationName : "RDP-Tcp",
        initialState,
        "",
        "LIBERNT",
        isRemote ? "REMOTE-CLIENT" : "VIBEOS",
        protocolType,
        isRemote
    );
    wts_emit_event(
        isRemote ? WTS_REMOTE_CONNECT : WTS_CONSOLE_CONNECT,
        sessionId,
        WTS_EVENT_CREATE | WTS_EVENT_STATECHANGE
    );
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetSessionState(DWORD sessionId, DWORD newState) {
    WtsSessionRecord *s;
    DWORD oldState;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    oldState = s->state;
    if (!wts_is_valid_transition(oldState, newState)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    s->state = newState;
    if (newState == WTSDisconnected && oldState != WTSDisconnected) {
        wts_emit_event(
            s->isRemote ? WTS_REMOTE_DISCONNECT : WTS_CONSOLE_DISCONNECT,
            s->sessionId,
            WTS_EVENT_DISCONNECT | WTS_EVENT_STATECHANGE
        );
    } else if (newState == WTSActive && oldState != WTSActive) {
        wts_emit_event(
            s->isRemote ? WTS_REMOTE_CONNECT : WTS_CONSOLE_CONNECT,
            s->sessionId,
            WTS_EVENT_CONNECT | WTS_EVENT_STATECHANGE
        );
    } else if (oldState != newState) {
        g_pendingEventMask |= WTS_EVENT_STATECHANGE;
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetSessionUserA(DWORD sessionId, LPCSTR userName, LPCSTR domainName) {
    WtsSessionRecord *s;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (userName) wts_copy_str(s->userName, userName, WTS_NAME_MAX);
    if (domainName) wts_copy_str(s->domainName, domainName, WTS_NAME_MAX);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetSessionClientA(DWORD sessionId, LPCSTR clientName, DWORD buildNumber) {
    WtsSessionRecord *s;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (clientName) wts_copy_str(s->clientName, clientName, WTS_NAME_MAX);
    if (buildNumber != 0u) s->clientBuildNumber = buildNumber;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetSessionDisplay(
    DWORD sessionId,
    DWORD horizRes,
    DWORD vertRes,
    DWORD colorDepth
) {
    WtsSessionRecord *s;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    s->horizRes = horizRes;
    s->vertRes = vertRes;
    s->colorDepth = colorDepth;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetSessionLocked(DWORD sessionId, BOOL locked) {
    WtsSessionRecord *s;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    s->locked = locked ? TRUE : FALSE;
    wts_emit_event(
        s->locked ? WTS_SESSION_LOCK : WTS_SESSION_UNLOCK,
        s->sessionId,
        WTS_EVENT_STATECHANGE
    );
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_SetActiveConsoleSessionId(DWORD sessionId) {
    WtsSessionRecord *s;
    wts_ensure_init();
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    g_activeConsoleSessionId = s->sessionId;
    wts_emit_event(WTS_CONSOLE_CONNECT, s->sessionId, WTS_EVENT_CONNECT | WTS_EVENT_STATECHANGE);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_RegisterProcess(
    DWORD processId,
    DWORD sessionId,
    LPCSTR name,
    LPCSTR sid
) {
    DWORD i;
    DWORD slot = WTS_MAX_PROCESSES;
    wts_ensure_init();
    for (i = 0; i < WTS_MAX_PROCESSES; i++) {
        if (g_processes[i].inUse && g_processes[i].processId == processId) {
            slot = i;
            break;
        }
        if (!g_processes[i].inUse && slot == WTS_MAX_PROCESSES) {
            slot = i;
        }
    }
    if (slot == WTS_MAX_PROCESSES) {
        g_lastError = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    wts_seed_process(
        slot,
        processId,
        sessionId,
        name ? name : "process.exe",
        sid ? sid : "S-1-5-18"
    );
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_RegisterWindowStationA(
    DWORD sessionId,
    LPCSTR name,
    BOOL interactive
) {
    DWORD i;
    DWORD slot = WTS_MAX_WINSTATIONS;
    wts_ensure_init();
    if (!name || name[0] == '\0') {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < WTS_MAX_WINSTATIONS; i++) {
        if (g_winStations[i].inUse &&
            g_winStations[i].sessionId == sessionId &&
            wts_streq_icase(g_winStations[i].name, name)) {
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        if (!g_winStations[i].inUse && slot == WTS_MAX_WINSTATIONS) {
            slot = i;
        }
    }
    if (slot == WTS_MAX_WINSTATIONS) {
        g_lastError = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    wts_seed_winstation(slot, sessionId, name, interactive);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Core wtsapi32.dll exports ---- */

WASM_EXPORT DWORD WTSGetActiveConsoleSessionId(void) {
    wts_ensure_init();
    g_lastError = ERROR_SUCCESS;
    return g_activeConsoleSessionId;
}

static HANDLE wts_open_server_internal(const char *serverName) {
    DWORD i;
    if (!wts_is_local_server_name(serverName)) {
        g_lastError = ERROR_FILE_NOT_FOUND;
        return 0u;
    }
    for (i = 0; i < WTS_MAX_SERVERS; i++) {
        if (!g_servers[i].inUse) {
            g_servers[i].inUse = TRUE;
            g_servers[i].handle = g_nextServerHandle++;
            wts_copy_str(
                g_servers[i].name,
                (serverName && serverName[0] != '\0') ? serverName : "VIBEOS",
                WTS_NAME_MAX
            );
            g_lastError = ERROR_SUCCESS;
            return g_servers[i].handle;
        }
    }
    g_lastError = ERROR_NOT_ENOUGH_MEMORY;
    return 0u;
}

WASM_EXPORT HANDLE WTSOpenServerA(LPCSTR pServerName) {
    wts_ensure_init();
    return wts_open_server_internal(pServerName);
}

WASM_EXPORT HANDLE WTSOpenServerW(LPCWSTR pServerName) {
    char nameBuf[WTS_NAME_MAX];
    wts_ensure_init();
    if (!pServerName) {
        return wts_open_server_internal(NULL);
    }
    wts_copy_wstr_to_ascii(nameBuf, pServerName, WTS_NAME_MAX);
    return wts_open_server_internal(nameBuf);
}

WASM_EXPORT void WTSCloseServer(HANDLE hServer) {
    DWORD i;
    wts_ensure_init();
    if (hServer == WTS_CURRENT_SERVER_HANDLE) {
        g_lastError = ERROR_SUCCESS;
        return;
    }
    for (i = 0; i < WTS_MAX_SERVERS; i++) {
        if (g_servers[i].inUse && g_servers[i].handle == hServer) {
            g_servers[i].inUse = FALSE;
            g_servers[i].handle = 0u;
            g_servers[i].name[0] = '\0';
            g_lastError = ERROR_SUCCESS;
            return;
        }
    }
    g_lastError = ERROR_INVALID_HANDLE;
}

static BOOL wts_enum_sessions_internal(
    HANDLE hServer,
    DWORD reserved,
    DWORD version,
    DWORD *ppSessionInfo,
    DWORD *pCount,
    BOOL isWide
) {
    DWORD count = 0u;
    DWORD stringBytes = 0u;
    DWORD charBytes = isWide ? 2u : 1u;
    DWORD structBytes;
    BYTE *block;
    WTS_SESSION_INFO *entries;
    DWORD strCursor;
    DWORD i;
    DWORD outIdx = 0u;

    if (!ppSessionInfo || !pCount || reserved != 0u || version != 1u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    for (i = 0; i < WTS_MAX_SESSIONS; i++) {
        if (g_sessions[i].inUse) {
            count++;
            stringBytes += (DWORD)(wts_strlen(g_sessions[i].winStationName) + 1u) * charBytes;
        }
    }

    structBytes = count * (DWORD)sizeof(WTS_SESSION_INFO);
    block = (BYTE *)wts_pool_alloc(structBytes + stringBytes);
    if (!block) {
        return FALSE;
    }

    entries = (WTS_SESSION_INFO *)block;
    strCursor = structBytes;

    for (i = 0; i < WTS_MAX_SESSIONS; i++) {
        size_t len;
        if (!g_sessions[i].inUse) continue;
        len = wts_strlen(g_sessions[i].winStationName) + 1u;
        if (isWide) {
            wts_write_str_w((WCHAR *)(block + strCursor), g_sessions[i].winStationName, len);
        } else {
            wts_write_str_a((char *)(block + strCursor), g_sessions[i].winStationName, len);
        }
        entries[outIdx].SessionId = g_sessions[i].sessionId;
        entries[outIdx].pWinStationName = (DWORD)(uintptr_t)(block + strCursor);
        entries[outIdx].State = g_sessions[i].state;
        strCursor += (DWORD)len * charBytes;
        outIdx++;
    }

    *ppSessionInfo = (DWORD)(uintptr_t)block;
    *pCount = count;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSEnumerateSessionsA(
    HANDLE hServer,
    DWORD Reserved,
    DWORD Version,
    DWORD *ppSessionInfo,
    DWORD *pCount
) {
    wts_ensure_init();
    return wts_enum_sessions_internal(hServer, Reserved, Version, ppSessionInfo, pCount, FALSE);
}

WASM_EXPORT BOOL WTSEnumerateSessionsW(
    HANDLE hServer,
    DWORD Reserved,
    DWORD Version,
    DWORD *ppSessionInfo,
    DWORD *pCount
) {
    wts_ensure_init();
    return wts_enum_sessions_internal(hServer, Reserved, Version, ppSessionInfo, pCount, TRUE);
}

static BOOL wts_alloc_string_result(
    const char *text,
    DWORD *ppBuffer,
    DWORD *pBytesReturned,
    BOOL isWide
) {
    size_t chars = wts_strlen(text) + 1u;
    DWORD bytes = (DWORD)(chars * (isWide ? 2u : 1u));
    BYTE *buf = (BYTE *)wts_pool_alloc(bytes);
    if (!buf) return FALSE;
    if (isWide) {
        wts_write_str_w((WCHAR *)buf, text, chars);
    } else {
        wts_write_str_a((char *)buf, text, chars);
    }
    *ppBuffer = (DWORD)(uintptr_t)buf;
    *pBytesReturned = bytes;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_alloc_dword_result(DWORD val, DWORD *ppBuffer, DWORD *pBytesReturned) {
    DWORD *buf = (DWORD *)wts_pool_alloc(4u);
    if (!buf) return FALSE;
    *buf = val;
    *ppBuffer = (DWORD)(uintptr_t)buf;
    *pBytesReturned = 4u;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_alloc_word_result(WORD val, DWORD *ppBuffer, DWORD *pBytesReturned) {
    WORD *buf = (WORD *)wts_pool_alloc(2u);
    if (!buf) return FALSE;
    *buf = val;
    *ppBuffer = (DWORD)(uintptr_t)buf;
    *pBytesReturned = 2u;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_query_session_info_internal(
    HANDLE hServer,
    DWORD sessionId,
    DWORD infoClass,
    DWORD *ppBuffer,
    DWORD *pBytesReturned,
    BOOL isWide
) {
    WtsSessionRecord *s;
    if (!ppBuffer || !pBytesReturned) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(sessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }

    switch (infoClass) {
        case WTSInitialProgram:
            return wts_alloc_string_result(s->initialProgram, ppBuffer, pBytesReturned, isWide);
        case WTSApplicationName:
            return wts_alloc_string_result("", ppBuffer, pBytesReturned, isWide);
        case WTSWorkingDirectory:
            return wts_alloc_string_result(s->workingDirectory, ppBuffer, pBytesReturned, isWide);
        case WTSOEMId:
            return wts_alloc_string_result("", ppBuffer, pBytesReturned, isWide);
        case WTSSessionId:
            return wts_alloc_dword_result(s->sessionId, ppBuffer, pBytesReturned);
        case WTSUserName:
            return wts_alloc_string_result(s->userName, ppBuffer, pBytesReturned, isWide);
        case WTSWinStationName:
            return wts_alloc_string_result(s->winStationName, ppBuffer, pBytesReturned, isWide);
        case WTSDomainName:
            return wts_alloc_string_result(s->domainName, ppBuffer, pBytesReturned, isWide);
        case WTSConnectState:
            return wts_alloc_dword_result(s->state, ppBuffer, pBytesReturned);
        case WTSClientBuildNumber:
            return wts_alloc_dword_result(s->clientBuildNumber, ppBuffer, pBytesReturned);
        case WTSClientName:
            return wts_alloc_string_result(s->clientName, ppBuffer, pBytesReturned, isWide);
        case WTSClientDirectory:
            return wts_alloc_string_result(s->clientDirectory, ppBuffer, pBytesReturned, isWide);
        case WTSClientProductId:
            return wts_alloc_word_result(s->clientProductId, ppBuffer, pBytesReturned);
        case WTSClientHardwareId:
            return wts_alloc_dword_result(s->clientHardwareId, ppBuffer, pBytesReturned);
        case WTSClientAddress: {
            WTS_CLIENT_ADDRESS *addr = (WTS_CLIENT_ADDRESS *)wts_pool_alloc(sizeof(WTS_CLIENT_ADDRESS));
            if (!addr) return FALSE;
            addr->AddressFamily = s->addressFamily;
            wts_memcpy(addr->Address, s->clientAddress, 20u);
            *ppBuffer = (DWORD)(uintptr_t)addr;
            *pBytesReturned = (DWORD)sizeof(WTS_CLIENT_ADDRESS);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WTSClientDisplay: {
            WTS_CLIENT_DISPLAY *disp = (WTS_CLIENT_DISPLAY *)wts_pool_alloc(sizeof(WTS_CLIENT_DISPLAY));
            if (!disp) return FALSE;
            disp->HorizontalResolution = s->horizRes;
            disp->VerticalResolution = s->vertRes;
            disp->ColorDepth = s->colorDepth;
            *ppBuffer = (DWORD)(uintptr_t)disp;
            *pBytesReturned = (DWORD)sizeof(WTS_CLIENT_DISPLAY);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WTSClientProtocolType:
            return wts_alloc_word_result(s->protocolType, ppBuffer, pBytesReturned);
        case WTSIdleTime: {
            UINT64 *val = (UINT64 *)wts_pool_alloc(8u);
            if (!val) return FALSE;
            *val = s->idleTime;
            *ppBuffer = (DWORD)(uintptr_t)val;
            *pBytesReturned = 8u;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WTSLogonTime: {
            UINT64 *val = (UINT64 *)wts_pool_alloc(8u);
            if (!val) return FALSE;
            *val = s->logonTime;
            *ppBuffer = (DWORD)(uintptr_t)val;
            *pBytesReturned = 8u;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WTSIncomingBytes:
            return wts_alloc_dword_result(s->incomingBytes, ppBuffer, pBytesReturned);
        case WTSOutgoingBytes:
            return wts_alloc_dword_result(s->outgoingBytes, ppBuffer, pBytesReturned);
        case WTSIncomingFrames:
            return wts_alloc_dword_result(s->incomingFrames, ppBuffer, pBytesReturned);
        case WTSOutgoingFrames:
            return wts_alloc_dword_result(s->outgoingFrames, ppBuffer, pBytesReturned);
        case WTSIsRemoteSession: {
            BYTE *flag = (BYTE *)wts_pool_alloc(1u);
            if (!flag) return FALSE;
            *flag = s->isRemote ? 1u : 0u;
            *ppBuffer = (DWORD)(uintptr_t)flag;
            *pBytesReturned = 1u;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        default:
            g_lastError = ERROR_NOT_SUPPORTED;
            return FALSE;
    }
}

WASM_EXPORT BOOL WTSQuerySessionInformationA(
    HANDLE hServer,
    DWORD SessionId,
    DWORD WTSInfoClass,
    DWORD *ppBuffer,
    DWORD *pBytesReturned
) {
    wts_ensure_init();
    return wts_query_session_info_internal(hServer, SessionId, WTSInfoClass, ppBuffer, pBytesReturned, FALSE);
}

WASM_EXPORT BOOL WTSQuerySessionInformationW(
    HANDLE hServer,
    DWORD SessionId,
    DWORD WTSInfoClass,
    DWORD *ppBuffer,
    DWORD *pBytesReturned
) {
    wts_ensure_init();
    return wts_query_session_info_internal(hServer, SessionId, WTSInfoClass, ppBuffer, pBytesReturned, TRUE);
}

WASM_EXPORT void WTSFreeMemory(void *pMemory) {
    wts_ensure_init();
    if (pMemory) {
        (void)wts_pool_free(pMemory);
    }
    g_lastError = ERROR_SUCCESS;
}

WASM_EXPORT BOOL WTSFreeMemoryExA(DWORD WTSTypeClass, void *pMemory, DWORD NumberOfEntries) {
    (void)WTSTypeClass;
    (void)NumberOfEntries;
    wts_ensure_init();
    if (!pMemory) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_pool_free(pMemory)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSFreeMemoryExW(DWORD WTSTypeClass, void *pMemory, DWORD NumberOfEntries) {
    return WTSFreeMemoryExA(WTSTypeClass, pMemory, NumberOfEntries);
}

WASM_EXPORT BOOL WTSDisconnectSession(HANDLE hServer, DWORD SessionId, BOOL bWait) {
    WtsSessionRecord *s;
    (void)bWait;
    wts_ensure_init();
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(SessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (s->state == WTSDisconnected) {
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    if (!wts_is_valid_transition(s->state, WTSDisconnected)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    s->state = WTSDisconnected;
    wts_emit_event(
        s->isRemote ? WTS_REMOTE_DISCONNECT : WTS_CONSOLE_DISCONNECT,
        s->sessionId,
        WTS_EVENT_DISCONNECT | WTS_EVENT_STATECHANGE
    );
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSLogoffSession(HANDLE hServer, DWORD SessionId, BOOL bWait) {
    WtsSessionRecord *s;
    DWORD i;
    (void)bWait;
    wts_ensure_init();
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(SessionId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (s->sessionId == 0u) {
        g_lastError = ERROR_ACCESS_DENIED;
        return FALSE;
    }
    wts_emit_event(WTS_SESSION_LOGOFF, s->sessionId, WTS_EVENT_LOGOFF | WTS_EVENT_STATECHANGE);
    s->state = WTSReset;
    s->locked = FALSE;
    s->userName[0] = '\0';
    s->domainName[0] = '\0';
    s->logonTime = 0ULL;
    for (i = 0; i < WTS_MAX_PROCESSES; i++) {
        if (g_processes[i].inUse && g_processes[i].sessionId == s->sessionId) {
            g_processes[i].inUse = FALSE;
        }
    }
    s->state = WTSIdle;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_register_notify_internal(
    HANDLE hServer,
    HWND hWnd,
    DWORD dwFlags,
    BOOL consoleOnly
) {
    DWORD i;
    DWORD slot = WTS_MAX_NOTIFY_REGS;
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (hWnd == 0u || (dwFlags != NOTIFY_FOR_THIS_SESSION && dwFlags != NOTIFY_FOR_ALL_SESSIONS)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < WTS_MAX_NOTIFY_REGS; i++) {
        if (g_notifyRegs[i].inUse && g_notifyRegs[i].hwnd == hWnd && g_notifyRegs[i].serverHandle == hServer) {
            g_notifyRegs[i].flags = dwFlags;
            g_notifyRegs[i].consoleOnly = consoleOnly;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        if (!g_notifyRegs[i].inUse && slot == WTS_MAX_NOTIFY_REGS) {
            slot = i;
        }
    }
    if (slot == WTS_MAX_NOTIFY_REGS) {
        g_lastError = ERROR_NOT_ENOUGH_MEMORY;
        return FALSE;
    }
    g_notifyRegs[slot].inUse = TRUE;
    g_notifyRegs[slot].hwnd = hWnd;
    g_notifyRegs[slot].flags = dwFlags;
    g_notifyRegs[slot].serverHandle = hServer;
    g_notifyRegs[slot].consoleOnly = consoleOnly;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_unregister_notify_internal(HANDLE hServer, HWND hWnd) {
    DWORD i;
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (hWnd == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < WTS_MAX_NOTIFY_REGS; i++) {
        if (g_notifyRegs[i].inUse && g_notifyRegs[i].hwnd == hWnd && g_notifyRegs[i].serverHandle == hServer) {
            g_notifyRegs[i].inUse = FALSE;
            g_notifyRegs[i].hwnd = 0u;
            g_notifyRegs[i].flags = 0u;
            g_notifyRegs[i].serverHandle = 0u;
            g_notifyRegs[i].consoleOnly = FALSE;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_INVALID_PARAMETER;
    return FALSE;
}

WASM_EXPORT BOOL WTSRegisterSessionNotification(HWND hWnd, DWORD dwFlags) {
    wts_ensure_init();
    return wts_register_notify_internal(WTS_CURRENT_SERVER_HANDLE, hWnd, dwFlags, FALSE);
}

WASM_EXPORT BOOL WTSRegisterSessionNotificationEx(HANDLE hServer, HWND hWnd, DWORD dwFlags) {
    wts_ensure_init();
    return wts_register_notify_internal(hServer, hWnd, dwFlags, FALSE);
}

WASM_EXPORT BOOL WTSUnRegisterSessionNotification(HWND hWnd) {
    wts_ensure_init();
    return wts_unregister_notify_internal(WTS_CURRENT_SERVER_HANDLE, hWnd);
}

WASM_EXPORT BOOL WTSUnRegisterSessionNotificationEx(HANDLE hServer, HWND hWnd) {
    wts_ensure_init();
    return wts_unregister_notify_internal(hServer, hWnd);
}

WASM_EXPORT BOOL WTSProcessIdToSessionId(DWORD dwProcessId, DWORD *pSessionId) {
    WtsProcessRecord *p;
    wts_ensure_init();
    if (!pSessionId) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    p = wts_find_process(dwProcessId);
    if (p) {
        *pSessionId = p->sessionId;
    } else {
        /* Default matches win32MenusControls.test.mjs: active console session */
        *pSessionId = g_activeConsoleSessionId;
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

static BOOL wts_enum_processes_internal(
    HANDLE hServer,
    DWORD reserved,
    DWORD version,
    DWORD *ppProcessInfo,
    DWORD *pCount,
    BOOL isWide
) {
    DWORD count = 0u;
    DWORD stringBytes = 0u;
    DWORD charBytes = isWide ? 2u : 1u;
    DWORD structBytes;
    BYTE *block;
    WTS_PROCESS_INFO *entries;
    DWORD strCursor;
    DWORD i;
    DWORD outIdx = 0u;

    if (!ppProcessInfo || !pCount || reserved != 0u || version != 1u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    for (i = 0; i < WTS_MAX_PROCESSES; i++) {
        if (g_processes[i].inUse) {
            count++;
            stringBytes += (DWORD)(wts_strlen(g_processes[i].name) + 1u) * charBytes;
            stringBytes += (DWORD)(wts_strlen(g_processes[i].sid) + 1u);
        }
    }

    structBytes = count * (DWORD)sizeof(WTS_PROCESS_INFO);
    block = (BYTE *)wts_pool_alloc(structBytes + stringBytes);
    if (!block) return FALSE;

    entries = (WTS_PROCESS_INFO *)block;
    strCursor = structBytes;

    for (i = 0; i < WTS_MAX_PROCESSES; i++) {
        size_t nameLen;
        size_t sidLen;
        DWORD namePtr;
        DWORD sidPtr;
        if (!g_processes[i].inUse) continue;
        nameLen = wts_strlen(g_processes[i].name) + 1u;
        namePtr = (DWORD)(uintptr_t)(block + strCursor);
        if (isWide) {
            wts_write_str_w((WCHAR *)(block + strCursor), g_processes[i].name, nameLen);
        } else {
            wts_write_str_a((char *)(block + strCursor), g_processes[i].name, nameLen);
        }
        strCursor += (DWORD)nameLen * charBytes;

        sidLen = wts_strlen(g_processes[i].sid) + 1u;
        sidPtr = (DWORD)(uintptr_t)(block + strCursor);
        wts_write_str_a((char *)(block + strCursor), g_processes[i].sid, sidLen);
        strCursor += (DWORD)sidLen;

        entries[outIdx].SessionId = g_processes[i].sessionId;
        entries[outIdx].ProcessId = g_processes[i].processId;
        entries[outIdx].pProcessName = namePtr;
        entries[outIdx].pUserSid = sidPtr;
        outIdx++;
    }

    *ppProcessInfo = (DWORD)(uintptr_t)block;
    *pCount = count;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSEnumerateProcessesA(
    HANDLE hServer,
    DWORD Reserved,
    DWORD Version,
    DWORD *ppProcessInfo,
    DWORD *pCount
) {
    wts_ensure_init();
    return wts_enum_processes_internal(hServer, Reserved, Version, ppProcessInfo, pCount, FALSE);
}

WASM_EXPORT BOOL WTSEnumerateProcessesW(
    HANDLE hServer,
    DWORD Reserved,
    DWORD Version,
    DWORD *ppProcessInfo,
    DWORD *pCount
) {
    wts_ensure_init();
    return wts_enum_processes_internal(hServer, Reserved, Version, ppProcessInfo, pCount, TRUE);
}

WASM_EXPORT BOOL WTSTerminateProcess(HANDLE hServer, DWORD ProcessId, DWORD ExitCode) {
    WtsProcessRecord *p;
    (void)ExitCode;
    wts_ensure_init();
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    p = wts_find_process(ProcessId);
    if (!p) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (p->processId == 0u || p->processId == 4u) {
        g_lastError = ERROR_ACCESS_DENIED;
        return FALSE;
    }
    p->inUse = FALSE;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSQueryUserToken(DWORD SessionId, HANDLE *phToken) {
    WtsSessionRecord *s;
    wts_ensure_init();
    if (!phToken) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    s = wts_find_session(SessionId);
    if (!s || s->userName[0] == '\0') {
        g_lastError = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    /* Deterministic synthetic token handle keyed by session id */
    *phToken = 0x5000u + (s->sessionId & 0x0FFFu);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTSWaitSystemEvent(HANDLE hServer, DWORD EventMask, DWORD *pEventFlags) {
    DWORD matched;
    wts_ensure_init();
    if (!pEventFlags) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    matched = g_pendingEventMask & EventMask;
    *pEventFlags = matched;
    g_pendingEventMask &= ~matched;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Core winsta.dll exports ---- */

WASM_EXPORT HANDLE WinStationOpenServerA(LPCSTR pServerName) {
    return WTSOpenServerA(pServerName);
}

WASM_EXPORT HANDLE WinStationOpenServerW(LPCWSTR pServerName) {
    return WTSOpenServerW(pServerName);
}

WASM_EXPORT BOOL WinStationCloseServer(HANDLE hServer) {
    DWORD i;
    wts_ensure_init();
    if (hServer == WTS_CURRENT_SERVER_HANDLE) {
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    for (i = 0; i < WTS_MAX_SERVERS; i++) {
        if (g_servers[i].inUse && g_servers[i].handle == hServer) {
            g_servers[i].inUse = FALSE;
            g_servers[i].handle = 0u;
            g_servers[i].name[0] = '\0';
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_INVALID_HANDLE;
    return FALSE;
}

WASM_EXPORT BOOL WinStationEnumerateA(
    HANDLE hServer,
    DWORD *ppLogonId,
    DWORD *pEntries
) {
    return WTSEnumerateSessionsA(hServer, 0u, 1u, ppLogonId, pEntries);
}

WASM_EXPORT BOOL WinStationEnumerateW(
    HANDLE hServer,
    DWORD *ppLogonId,
    DWORD *pEntries
) {
    return WTSEnumerateSessionsW(hServer, 0u, 1u, ppLogonId, pEntries);
}

WASM_EXPORT BOOL WinStationFreeMemory(void *pBuffer) {
    wts_ensure_init();
    if (!pBuffer) return TRUE;
    return wts_pool_free(pBuffer);
}

WASM_EXPORT BOOL WinStationQueryInformationA(
    HANDLE hServer,
    DWORD LogonId,
    DWORD InfoClass,
    void *pInfo,
    DWORD InfoLength,
    DWORD *pReturnLength
) {
    WtsSessionRecord *s;
    DWORD len = 0u;
    wts_ensure_init();
    if (!pReturnLength) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(LogonId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }

    switch (InfoClass) {
        case WinStationInformation: {
            /* Return WinStationName ASCII string in caller buffer */
            len = (DWORD)(wts_strlen(s->winStationName) + 1u);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            wts_write_str_a((char *)pInfo, s->winStationName, len);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WinStationClient: {
            len = (DWORD)(wts_strlen(s->clientName) + 1u);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            wts_write_str_a((char *)pInfo, s->clientName, len);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WinStationRemoteAddress: {
            len = (DWORD)sizeof(WTS_CLIENT_ADDRESS);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            ((WTS_CLIENT_ADDRESS *)pInfo)->AddressFamily = s->addressFamily;
            wts_memcpy(((WTS_CLIENT_ADDRESS *)pInfo)->Address, s->clientAddress, 20u);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        default:
            *pReturnLength = 0u;
            g_lastError = ERROR_NOT_SUPPORTED;
            return FALSE;
    }
}

WASM_EXPORT BOOL WinStationQueryInformationW(
    HANDLE hServer,
    DWORD LogonId,
    DWORD InfoClass,
    void *pInfo,
    DWORD InfoLength,
    DWORD *pReturnLength
) {
    WtsSessionRecord *s;
    DWORD len = 0u;
    wts_ensure_init();
    if (!pReturnLength) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(LogonId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }

    switch (InfoClass) {
        case WinStationInformation: {
            size_t chars = wts_strlen(s->winStationName) + 1u;
            len = (DWORD)(chars * 2u);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            wts_write_str_w((WCHAR *)pInfo, s->winStationName, chars);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WinStationClient: {
            size_t chars = wts_strlen(s->clientName) + 1u;
            len = (DWORD)(chars * 2u);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            wts_write_str_w((WCHAR *)pInfo, s->clientName, chars);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        case WinStationRemoteAddress: {
            len = (DWORD)sizeof(WTS_CLIENT_ADDRESS);
            *pReturnLength = len;
            if (!pInfo || InfoLength < len) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            ((WTS_CLIENT_ADDRESS *)pInfo)->AddressFamily = s->addressFamily;
            wts_memcpy(((WTS_CLIENT_ADDRESS *)pInfo)->Address, s->clientAddress, 20u);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
        default:
            *pReturnLength = 0u;
            g_lastError = ERROR_NOT_SUPPORTED;
            return FALSE;
    }
}

WASM_EXPORT BOOL WinStationSetInformationA(
    HANDLE hServer,
    DWORD LogonId,
    DWORD InfoClass,
    const void *pInfo,
    DWORD InfoLength
) {
    WtsSessionRecord *s;
    wts_ensure_init();
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!pInfo || InfoLength == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    s = wts_find_session(LogonId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (InfoClass == WinStationInformation) {
        wts_copy_str(s->winStationName, (const char *)pInfo, WTS_NAME_MAX);
        g_pendingEventMask |= WTS_EVENT_RENAME;
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    if (InfoClass == WinStationClient) {
        wts_copy_str(s->clientName, (const char *)pInfo, WTS_NAME_MAX);
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    g_lastError = ERROR_NOT_SUPPORTED;
    return FALSE;
}

WASM_EXPORT BOOL WinStationSetInformationW(
    HANDLE hServer,
    DWORD LogonId,
    DWORD InfoClass,
    const void *pInfo,
    DWORD InfoLength
) {
    WtsSessionRecord *s;
    char tmp[WTS_NAME_MAX];
    wts_ensure_init();
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (!pInfo || InfoLength < 2u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    s = wts_find_session(LogonId);
    if (!s) {
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    if (InfoClass == WinStationInformation) {
        wts_copy_wstr_to_ascii(tmp, (const WCHAR *)pInfo, WTS_NAME_MAX);
        wts_copy_str(s->winStationName, tmp, WTS_NAME_MAX);
        g_pendingEventMask |= WTS_EVENT_RENAME;
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    if (InfoClass == WinStationClient) {
        wts_copy_wstr_to_ascii(tmp, (const WCHAR *)pInfo, WTS_NAME_MAX);
        wts_copy_str(s->clientName, tmp, WTS_NAME_MAX);
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    g_lastError = ERROR_NOT_SUPPORTED;
    return FALSE;
}

WASM_EXPORT BOOL WinStationDisconnect(HANDLE hServer, DWORD LogonId, BOOL bWait) {
    return WTSDisconnectSession(hServer, LogonId, bWait);
}

WASM_EXPORT BOOL WinStationReset(HANDLE hServer, DWORD LogonId, BOOL bWait) {
    return WTSLogoffSession(hServer, LogonId, bWait);
}

WASM_EXPORT BOOL WinStationIsSessionRemoteable(
    HANDLE hServer,
    DWORD SessionId,
    BYTE *pIsRemoteable
) {
    WtsSessionRecord *s;
    wts_ensure_init();
    if (!pIsRemoteable) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    s = wts_find_session(SessionId);
    if (!s) {
        *pIsRemoteable = 0u;
        g_lastError = ERROR_CTX_WINSTATION_NOT_FOUND;
        return FALSE;
    }
    *pIsRemoteable = s->isRemote ? 1u : 0u;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinStationGetProcessSid(
    HANDLE hServer,
    DWORD ProcessId,
    DWORD StartTimeLow,
    DWORD StartTimeHigh,
    LPSTR pSidBuffer,
    DWORD *pSidSize
) {
    WtsProcessRecord *p;
    const char *sid;
    DWORD needed;
    (void)StartTimeLow;
    (void)StartTimeHigh;
    wts_ensure_init();
    if (!pSidSize) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!wts_is_valid_server_handle(hServer)) {
        *pSidSize = 0u;
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    p = wts_find_process(ProcessId);
    sid = p ? p->sid : "S-1-5-18";
    needed = (DWORD)(wts_strlen(sid) + 1u);
    if (!pSidBuffer || *pSidSize < needed) {
        *pSidSize = needed;
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    wts_write_str_a(pSidBuffer, sid, needed);
    *pSidSize = needed;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WinStationRegisterConsoleNotification(
    HANDLE hServer,
    HWND hWnd,
    DWORD dwFlags
) {
    wts_ensure_init();
    return wts_register_notify_internal(hServer, hWnd, dwFlags, TRUE);
}

WASM_EXPORT BOOL WinStationUnRegisterConsoleNotification(HANDLE hServer, HWND hWnd) {
    wts_ensure_init();
    return wts_unregister_notify_internal(hServer, hWnd);
}

/* ---- Window station enumeration helpers ---- */

static BOOL wts_enum_winstations_internal(
    DWORD *ppNames,
    DWORD *pCount,
    BOOL isWide
) {
    DWORD count = 0u;
    DWORD charBytes = isWide ? 2u : 1u;
    DWORD stringBytes = 0u;
    DWORD ptrBytes;
    BYTE *block;
    DWORD *ptrs;
    DWORD strCursor;
    DWORD i;
    DWORD outIdx = 0u;

    if (!ppNames || !pCount) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    for (i = 0; i < WTS_MAX_WINSTATIONS; i++) {
        if (g_winStations[i].inUse) {
            count++;
            stringBytes += (DWORD)(wts_strlen(g_winStations[i].name) + 1u) * charBytes;
        }
    }

    ptrBytes = count * 4u;
    block = (BYTE *)wts_pool_alloc(ptrBytes + stringBytes);
    if (!block) return FALSE;

    ptrs = (DWORD *)block;
    strCursor = ptrBytes;

    for (i = 0; i < WTS_MAX_WINSTATIONS; i++) {
        size_t len;
        if (!g_winStations[i].inUse) continue;
        len = wts_strlen(g_winStations[i].name) + 1u;
        ptrs[outIdx] = (DWORD)(uintptr_t)(block + strCursor);
        if (isWide) {
            wts_write_str_w((WCHAR *)(block + strCursor), g_winStations[i].name, len);
        } else {
            wts_write_str_a((char *)(block + strCursor), g_winStations[i].name, len);
        }
        strCursor += (DWORD)len * charBytes;
        outIdx++;
    }

    *ppNames = (DWORD)(uintptr_t)block;
    *pCount = count;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL WTS_EnumerateWindowStationsA(DWORD *ppNames, DWORD *pCount) {
    wts_ensure_init();
    return wts_enum_winstations_internal(ppNames, pCount, FALSE);
}

WASM_EXPORT BOOL WTS_EnumerateWindowStationsW(DWORD *ppNames, DWORD *pCount) {
    wts_ensure_init();
    return wts_enum_winstations_internal(ppNames, pCount, TRUE);
}
