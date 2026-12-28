/*
 * Modern Windows (Win8.1 / Win10 / Win11) shcore.dll core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       ShellScalingApi.h (PROCESS_DPI_AWARENESS, MONITOR_DPI_TYPE,
 *                          DEVICE_SCALE_FACTOR, SetProcessDpiAwareness,
 *                          GetProcessDpiAwareness, GetDpiForMonitor,
 *                          GetScaleFactorForMonitor, GetScaleFactorForDevice,
 *                          RegisterScaleChangeEvent, UnregisterScaleChangeEvent,
 *                          RevokeScaleChangeNotifications)
 *       winuser.h         (DPI_AWARENESS_CONTEXT validation and conversion,
 *                          MulDiv scaling helpers)
 *       objidlbase.h      (IStream, ISequentialStream, STREAM_SEEK, STATSTG,
 *                          STGTY_STREAM, STGM_*, STATFLAG_*)
 *       shlwapi.h         (SHCreateMemStream, SHUnicodeToAnsi, SHAnsiToUnicode,
 *                          SHUnicodeToAnsiCP, SHAnsiToUnicodeCP, SHStrDupA,
 *                          SHStrDupW, path helpers)
 *       winerror.h        (S_OK, S_FALSE, E_*, STG_E_*)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/win11_compat/shell_storage.rs
 *         (ProcessDpiAwareness, MonitorDpiType, DeviceScaleFactor,
 *          MonitorDpiInfo, MemStream, SetProcessDpiAwareness lock semantics,
 *          GetDpiForMonitor, GetScaleFactorForMonitor, SHCreateMemStream)
 *       rust/crates/vibe-win/src/shell32_hot/known_folders_notify.rs
 *         (ShCoreState::GetDpiForMonitor effective/angular/raw semantics)
 *       src/nt/x86hle/explorerDlls.ts & src/nt/x86hle/win3d.ts
 *         (shcore.dll DPI and string conversion dispatch)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UINT32;
typedef int32_t  INT;
typedef int32_t  INT32;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  HRESULT;
typedef uint32_t HANDLE;
typedef uint32_t HMONITOR;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef const GUID *REFIID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / STG_E codes (winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_NOTIMPL                    ((HRESULT)0x80004001)
#define E_NOINTERFACE                ((HRESULT)0x80004002)
#define E_POINTER                    ((HRESULT)0x80004003)
#define E_FAIL                       ((HRESULT)0x80004005)
#define E_ACCESSDENIED               ((HRESULT)0x80070005)
#define E_HANDLE                     ((HRESULT)0x80070006)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000E)
#define E_INVALIDARG                 ((HRESULT)0x80070057)

#define STG_E_INVALIDFUNCTION        ((HRESULT)0x80030001)
#define STG_E_ACCESSDENIED           ((HRESULT)0x80030005)
#define STG_E_INSUFFICIENTMEMORY     ((HRESULT)0x80030008)
#define STG_E_INVALIDPOINTER         ((HRESULT)0x80030009)
#define STG_E_SEEKERROR              ((HRESULT)0x80030019)
#define STG_E_MEDIUMFULL             ((HRESULT)0x80030070)
#define STG_E_INVALIDFLAG            ((HRESULT)0x800300FF)

/* ---- ShellScalingApi.h enums and constants ---- */

#define PROCESS_DPI_UNAWARE              0u
#define PROCESS_SYSTEM_DPI_AWARE         1u
#define PROCESS_PER_MONITOR_DPI_AWARE    2u

#define MDT_EFFECTIVE_DPI                0u
#define MDT_ANGULAR_DPI                  1u
#define MDT_RAW_DPI                      2u
#define MDT_DEFAULT                      MDT_EFFECTIVE_DPI

#define DEVICE_PRIMARY                   0u
#define DEVICE_IMMERSIVE                 1u

#define DEVICE_SCALE_FACTOR_INVALID      0u
#define SCALE_100_PERCENT                100u
#define SCALE_120_PERCENT                120u
#define SCALE_125_PERCENT                125u
#define SCALE_140_PERCENT                140u
#define SCALE_150_PERCENT                150u
#define SCALE_160_PERCENT                160u
#define SCALE_175_PERCENT                175u
#define SCALE_180_PERCENT                180u
#define SCALE_200_PERCENT                200u
#define SCALE_225_PERCENT                225u
#define SCALE_250_PERCENT                250u
#define SCALE_300_PERCENT                300u
#define SCALE_350_PERCENT                350u
#define SCALE_400_PERCENT                400u
#define SCALE_450_PERCENT                450u
#define SCALE_500_PERCENT                500u

/* DPI_AWARENESS_CONTEXT pseudo-handle values */
#define DPI_AWARENESS_CONTEXT_UNAWARE              ((int32_t)-1)
#define DPI_AWARENESS_CONTEXT_SYSTEM_AWARE         ((int32_t)-2)
#define DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE    ((int32_t)-3)
#define DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 ((int32_t)-4)
#define DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED    ((int32_t)-5)

#define DPI_AWARENESS_INVALID            ((int32_t)-1)
#define DPI_AWARENESS_UNAWARE            0
#define DPI_AWARENESS_SYSTEM_AWARE       1
#define DPI_AWARENESS_PER_MONITOR_AWARE  2

#define DEFAULT_DPI                      96u
#define PRIMARY_MONITOR_HANDLE           0x00010001u

/* ---- COM IStream / STATSTG constants (objidlbase.h) ---- */

#define STREAM_SEEK_SET                  0u
#define STREAM_SEEK_CUR                  1u
#define STREAM_SEEK_END                  2u

#define STGTY_STREAM                     2u

#define STGM_READ                        0x00000000u
#define STGM_WRITE                       0x00000001u
#define STGM_READWRITE                   0x00000002u

#define STATFLAG_DEFAULT                 0u
#define STATFLAG_NONAME                  1u

#define CP_ACP                           0u
#define CP_UTF8                          65001u
#define CP_WIN1252                       1252u

/* ---- Static pool capacities ---- */

#define SHCORE_MAX_MONITORS              16u
#define SHCORE_MAX_SCALE_EVENTS          32u
#define SHCORE_MAX_STREAMS               16u
#define SHCORE_STREAM_CAPACITY           65536u
#define SHCORE_MAX_RAS_STREAMS           16u
#define SHCORE_HEAP_BYTES                65536u
#define SHCORE_HEAP_MAX_ALLOCS           128u

/* ---- Well-known COM IIDs ---- */

static const GUID kIID_IUnknown = {
    0x00000000u, 0x0000u, 0x0000u,
    {0xC0u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x46u}
};

static const GUID kIID_ISequentialStream = {
    0x0C733A30u, 0x2A1Cu, 0x11CEu,
    {0xADu, 0xE5u, 0x00u, 0xAAu, 0x00u, 0x44u, 0x77u, 0x3Du}
};

static const GUID kIID_IStream = {
    0x0000000Cu, 0x0000u, 0x0000u,
    {0xC0u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x46u}
};

static const DWORD kScaleFactors[] = {
    SCALE_100_PERCENT, SCALE_120_PERCENT, SCALE_125_PERCENT, SCALE_140_PERCENT,
    SCALE_150_PERCENT, SCALE_160_PERCENT, SCALE_175_PERCENT, SCALE_180_PERCENT,
    SCALE_200_PERCENT, SCALE_225_PERCENT, SCALE_250_PERCENT, SCALE_300_PERCENT,
    SCALE_350_PERCENT, SCALE_400_PERCENT, SCALE_450_PERCENT, SCALE_500_PERCENT
};

#define NUM_SCALE_FACTORS (sizeof(kScaleFactors) / sizeof(kScaleFactors[0]))

/* ---- Freestanding memory helpers ---- */

static void *sc_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

static void *sc_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
    return dst;
}

static int sc_guid_equal(const GUID *a, const GUID *b) {
    size_t i;
    if (a == NULL || b == NULL) return 0;
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return 0;
    }
    for (i = 0; i < 8; i++) {
        if (a->Data4[i] != b->Data4[i]) return 0;
    }
    return 1;
}

static size_t sc_strlen_a(LPCSTR s) {
    size_t n = 0;
    if (s == NULL) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static size_t sc_strlen_w(LPCWSTR s) {
    size_t n = 0;
    if (s == NULL) return 0;
    while (s[n] != 0) n++;
    return n;
}

/* ---- Static scratch heap (for SHStrDup* and JS interop) ---- */

typedef struct {
    DWORD offset;
    DWORD size;
    DWORD in_use;
} HeapBlock;

static BYTE      g_heap[SHCORE_HEAP_BYTES];
static HeapBlock g_heap_blocks[SHCORE_HEAP_MAX_ALLOCS];
static DWORD     g_heap_top;

static DWORD align8(DWORD v) {
    return (v + 7u) & ~7u;
}

WASM_EXPORT void *shcore_alloc(DWORD size) {
    DWORD aligned;
    DWORD i;
    DWORD free_idx = SHCORE_HEAP_MAX_ALLOCS;
    if (size == 0) size = 1;
    aligned = align8(size);

    /* First try reusing a freed block that fits. */
    for (i = 0; i < SHCORE_HEAP_MAX_ALLOCS; i++) {
        if (g_heap_blocks[i].in_use == 0 && g_heap_blocks[i].size >= aligned) {
            g_heap_blocks[i].in_use = 1;
            return &g_heap[g_heap_blocks[i].offset];
        }
        if (free_idx == SHCORE_HEAP_MAX_ALLOCS &&
            g_heap_blocks[i].in_use == 0 && g_heap_blocks[i].size == 0) {
            free_idx = i;
        }
    }

    if (free_idx == SHCORE_HEAP_MAX_ALLOCS) {
        return NULL;
    }
    if (g_heap_top > SHCORE_HEAP_BYTES || aligned > SHCORE_HEAP_BYTES - g_heap_top) {
        return NULL;
    }
    g_heap_blocks[free_idx].offset = g_heap_top;
    g_heap_blocks[free_idx].size = aligned;
    g_heap_blocks[free_idx].in_use = 1;
    g_heap_top += aligned;
    return &g_heap[g_heap_blocks[free_idx].offset];
}

WASM_EXPORT void shcore_free(void *ptr) {
    BYTE *p;
    DWORD offset;
    DWORD i;
    if (ptr == NULL) return;
    p = (BYTE *)ptr;
    if (p < g_heap || p >= g_heap + SHCORE_HEAP_BYTES) return;
    offset = (DWORD)(p - g_heap);
    for (i = 0; i < SHCORE_HEAP_MAX_ALLOCS; i++) {
        if (g_heap_blocks[i].in_use && g_heap_blocks[i].offset == offset) {
            g_heap_blocks[i].in_use = 0;
            return;
        }
    }
}

/* ---- DPI & monitor state ---- */

typedef struct {
    DWORD in_use;
    DWORD is_primary;
    HMONITOR hmonitor;
    DWORD eff_dpi_x;
    DWORD eff_dpi_y;
    DWORD ang_dpi_x;
    DWORD ang_dpi_y;
    DWORD raw_dpi_x;
    DWORD raw_dpi_y;
    DWORD scale_factor;
} MonitorEntry;

typedef struct {
    DWORD in_use;
    DWORD cookie;
    HANDLE event_handle;
} ScaleEventEntry;

static MonitorEntry    g_monitors[SHCORE_MAX_MONITORS];
static ScaleEventEntry g_scale_events[SHCORE_MAX_SCALE_EVENTS];
static DWORD           g_process_awareness;
static int32_t         g_process_dpi_context;
static DWORD           g_awareness_locked;
static DWORD           g_next_scale_cookie;
static DWORD           g_next_taskpool_ctx;
static DWORD           g_initialized;

WASM_EXPORT DWORD shcore_scale_factor_from_dpi(DWORD dpi) {
    DWORD pct;
    DWORD best = SCALE_100_PERCENT;
    DWORD best_diff = 0xFFFFFFFFu;
    size_t i;
    if (dpi == 0) return SCALE_100_PERCENT;
    if (dpi > 0xFFFFFFFFu / 100u - 48u) {
        return SCALE_500_PERCENT;
    }
    pct = (dpi * 100u + 48u) / 96u;
    for (i = 0; i < NUM_SCALE_FACTORS; i++) {
        DWORD cand = kScaleFactors[i];
        DWORD diff = cand >= pct ? (cand - pct) : (pct - cand);
        if (diff < best_diff) {
            best_diff = diff;
            best = cand;
        }
    }
    return best;
}

static void sc_ensure_init(void) {
    if (g_initialized) return;
    g_initialized = 1;
    g_process_awareness = PROCESS_DPI_UNAWARE;
    g_process_dpi_context = DPI_AWARENESS_CONTEXT_UNAWARE;
    g_awareness_locked = 0;
    g_next_scale_cookie = 1;
    g_next_taskpool_ctx = 1;

    g_monitors[0].in_use = 1;
    g_monitors[0].is_primary = 1;
    g_monitors[0].hmonitor = PRIMARY_MONITOR_HANDLE;
    g_monitors[0].eff_dpi_x = DEFAULT_DPI;
    g_monitors[0].eff_dpi_y = DEFAULT_DPI;
    g_monitors[0].ang_dpi_x = DEFAULT_DPI;
    g_monitors[0].ang_dpi_y = DEFAULT_DPI;
    g_monitors[0].raw_dpi_x = DEFAULT_DPI;
    g_monitors[0].raw_dpi_y = DEFAULT_DPI;
    g_monitors[0].scale_factor = SCALE_100_PERCENT;
}

static MonitorEntry *sc_find_monitor(HMONITOR hmonitor) {
    DWORD i;
    for (i = 0; i < SHCORE_MAX_MONITORS; i++) {
        if (g_monitors[i].in_use && g_monitors[i].hmonitor == hmonitor) {
            return &g_monitors[i];
        }
    }
    return NULL;
}

static MonitorEntry *sc_find_primary(void) {
    DWORD i;
    for (i = 0; i < SHCORE_MAX_MONITORS; i++) {
        if (g_monitors[i].in_use && g_monitors[i].is_primary) {
            return &g_monitors[i];
        }
    }
    return g_monitors[0].in_use ? &g_monitors[0] : NULL;
}

WASM_EXPORT HRESULT shcore_set_monitor_dpi(
    HMONITOR hmonitor,
    DWORD eff_x,
    DWORD eff_y,
    DWORD ang_x,
    DWORD ang_y,
    DWORD raw_x,
    DWORD raw_y,
    DWORD is_primary
) {
    MonitorEntry *entry;
    DWORD i;
    sc_ensure_init();
    if (hmonitor == 0 || eff_x == 0 || eff_y == 0) {
        return E_INVALIDARG;
    }
    entry = sc_find_monitor(hmonitor);
    if (entry == NULL) {
        for (i = 0; i < SHCORE_MAX_MONITORS; i++) {
            if (!g_monitors[i].in_use) {
                entry = &g_monitors[i];
                break;
            }
        }
    }
    if (entry == NULL) {
        return E_OUTOFMEMORY;
    }
    if (is_primary) {
        for (i = 0; i < SHCORE_MAX_MONITORS; i++) {
            g_monitors[i].is_primary = 0;
        }
    }
    entry->in_use = 1;
    entry->is_primary = is_primary ? 1u : 0u;
    entry->hmonitor = hmonitor;
    entry->eff_dpi_x = eff_x;
    entry->eff_dpi_y = eff_y;
    entry->ang_dpi_x = ang_x ? ang_x : eff_x;
    entry->ang_dpi_y = ang_y ? ang_y : eff_y;
    entry->raw_dpi_x = raw_x ? raw_x : eff_x;
    entry->raw_dpi_y = raw_y ? raw_y : eff_y;
    entry->scale_factor = shcore_scale_factor_from_dpi(eff_x);
    return S_OK;
}

/* ---- ShellScalingApi.h exports ---- */

WASM_EXPORT HRESULT SetProcessDpiAwareness(DWORD value) {
    sc_ensure_init();
    if (value > PROCESS_PER_MONITOR_DPI_AWARE) {
        return E_INVALIDARG;
    }
    if (g_awareness_locked) {
        return E_ACCESSDENIED;
    }
    g_process_awareness = value;
    if (value == PROCESS_DPI_UNAWARE) {
        g_process_dpi_context = DPI_AWARENESS_CONTEXT_UNAWARE;
    } else if (value == PROCESS_SYSTEM_DPI_AWARE) {
        g_process_dpi_context = DPI_AWARENESS_CONTEXT_SYSTEM_AWARE;
    } else {
        g_process_dpi_context = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE;
    }
    g_awareness_locked = 1;
    return S_OK;
}

WASM_EXPORT HRESULT GetProcessDpiAwareness(HANDLE hprocess, DWORD *value) {
    sc_ensure_init();
    (void)hprocess;
    if (value == NULL) {
        return E_INVALIDARG;
    }
    *value = g_process_awareness;
    return S_OK;
}

WASM_EXPORT BOOL IsValidDpiAwarenessContext(int32_t ctx) {
    return (ctx <= DPI_AWARENESS_CONTEXT_UNAWARE &&
            ctx >= DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED)
               ? TRUE
               : FALSE;
}

WASM_EXPORT int32_t GetAwarenessFromDpiAwarenessContext(int32_t ctx) {
    switch (ctx) {
        case DPI_AWARENESS_CONTEXT_UNAWARE:
        case DPI_AWARENESS_CONTEXT_UNAWARE_GDISCALED:
            return DPI_AWARENESS_UNAWARE;
        case DPI_AWARENESS_CONTEXT_SYSTEM_AWARE:
            return DPI_AWARENESS_SYSTEM_AWARE;
        case DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE:
        case DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2:
            return DPI_AWARENESS_PER_MONITOR_AWARE;
        default:
            return DPI_AWARENESS_INVALID;
    }
}

WASM_EXPORT BOOL AreDpiAwarenessContextsEqual(int32_t ctxA, int32_t ctxB) {
    if (!IsValidDpiAwarenessContext(ctxA) || !IsValidDpiAwarenessContext(ctxB)) {
        return FALSE;
    }
    return ctxA == ctxB ? TRUE : FALSE;
}

WASM_EXPORT HRESULT SetProcessDpiAwarenessContext(int32_t ctx) {
    int32_t awareness;
    sc_ensure_init();
    awareness = GetAwarenessFromDpiAwarenessContext(ctx);
    if (awareness == DPI_AWARENESS_INVALID) {
        return E_INVALIDARG;
    }
    if (g_awareness_locked) {
        return E_ACCESSDENIED;
    }
    g_process_awareness = (DWORD)awareness;
    g_process_dpi_context = ctx;
    g_awareness_locked = 1;
    return S_OK;
}

WASM_EXPORT int32_t GetProcessDpiAwarenessContext(void) {
    sc_ensure_init();
    return g_process_dpi_context;
}

WASM_EXPORT HRESULT GetDpiForMonitor(
    HMONITOR hmonitor,
    DWORD dpiType,
    UINT *dpiX,
    UINT *dpiY
) {
    MonitorEntry *mon;
    MonitorEntry *primary;
    sc_ensure_init();
    if (dpiX == NULL || dpiY == NULL) {
        return E_INVALIDARG;
    }
    if (dpiType > MDT_RAW_DPI) {
        return E_INVALIDARG;
    }
    mon = sc_find_monitor(hmonitor);
    if (mon == NULL) {
        return E_INVALIDARG;
    }
    switch (dpiType) {
        case MDT_EFFECTIVE_DPI:
            if (g_process_awareness == PROCESS_DPI_UNAWARE) {
                *dpiX = DEFAULT_DPI;
                *dpiY = DEFAULT_DPI;
            } else if (g_process_awareness == PROCESS_SYSTEM_DPI_AWARE) {
                primary = sc_find_primary();
                if (primary == NULL) primary = mon;
                *dpiX = primary->eff_dpi_x;
                *dpiY = primary->eff_dpi_y;
            } else {
                *dpiX = mon->eff_dpi_x;
                *dpiY = mon->eff_dpi_y;
            }
            return S_OK;
        case MDT_ANGULAR_DPI:
            *dpiX = mon->ang_dpi_x;
            *dpiY = mon->ang_dpi_y;
            return S_OK;
        case MDT_RAW_DPI:
            *dpiX = mon->raw_dpi_x;
            *dpiY = mon->raw_dpi_y;
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT GetScaleFactorForMonitor(HMONITOR hmonitor, DWORD *pScale) {
    MonitorEntry *mon;
    sc_ensure_init();
    if (pScale == NULL) {
        return E_INVALIDARG;
    }
    mon = sc_find_monitor(hmonitor);
    if (mon == NULL) {
        return E_INVALIDARG;
    }
    *pScale = mon->scale_factor;
    return S_OK;
}

WASM_EXPORT DWORD GetScaleFactorForDevice(DWORD deviceType) {
    MonitorEntry *primary;
    sc_ensure_init();
    if (deviceType == DEVICE_PRIMARY) {
        primary = sc_find_primary();
        return primary != NULL ? primary->scale_factor : SCALE_100_PERCENT;
    }
    if (deviceType == DEVICE_IMMERSIVE) {
        return SCALE_100_PERCENT;
    }
    return DEVICE_SCALE_FACTOR_INVALID;
}

WASM_EXPORT HRESULT RegisterScaleChangeEvent(HANDLE hEvent, DWORD *pdwCookie) {
    DWORD i;
    sc_ensure_init();
    if (hEvent == 0 || pdwCookie == NULL) {
        return E_INVALIDARG;
    }
    for (i = 0; i < SHCORE_MAX_SCALE_EVENTS; i++) {
        if (!g_scale_events[i].in_use) {
            DWORD cookie = g_next_scale_cookie++;
            if (g_next_scale_cookie == 0) g_next_scale_cookie = 1;
            g_scale_events[i].in_use = 1;
            g_scale_events[i].cookie = cookie;
            g_scale_events[i].event_handle = hEvent;
            *pdwCookie = cookie;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT UnregisterScaleChangeEvent(DWORD dwCookie) {
    DWORD i;
    sc_ensure_init();
    if (dwCookie == 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < SHCORE_MAX_SCALE_EVENTS; i++) {
        if (g_scale_events[i].in_use && g_scale_events[i].cookie == dwCookie) {
            g_scale_events[i].in_use = 0;
            g_scale_events[i].cookie = 0;
            g_scale_events[i].event_handle = 0;
            return S_OK;
        }
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT RevokeScaleChangeNotifications(DWORD displayDevice, DWORD dwCookie) {
    if (displayDevice > DEVICE_IMMERSIVE) {
        return E_INVALIDARG;
    }
    return UnregisterScaleChangeEvent(dwCookie);
}

/* ---- MulDiv & DPI scaling helpers ---- */

WASM_EXPORT int32_t MulDiv(int32_t nNumber, int32_t nNumerator, int32_t nDenominator) {
    int64_t prod;
    int64_t denom;
    int64_t rounded;
    int32_t neg = 0;
    if (nDenominator == 0) {
        return -1;
    }
    prod = (int64_t)nNumber * (int64_t)nNumerator;
    denom = (int64_t)nDenominator;
    if (prod < 0) {
        neg = !neg;
        prod = -prod;
    }
    if (denom < 0) {
        neg = !neg;
        denom = -denom;
    }
    rounded = (prod + (denom / 2)) / denom;
    if (neg) {
        rounded = -rounded;
    }
    if (rounded > 2147483647LL || rounded < -2147483648LL) {
        return -1;
    }
    return (int32_t)rounded;
}

WASM_EXPORT int32_t shcore_scale_dpi_value(int32_t value, DWORD fromDpi, DWORD toDpi) {
    if (fromDpi == 0 || toDpi == 0) {
        return -1;
    }
    return MulDiv(value, (int32_t)toDpi, (int32_t)fromDpi);
}

WASM_EXPORT int32_t shcore_scale_from_96(int32_t value, DWORD targetDpi) {
    return shcore_scale_dpi_value(value, DEFAULT_DPI, targetDpi);
}

/* ---- SHCreateMemStream / IStream static memory stream pool ---- */

typedef struct {
    DWORD     pwcsName;      /* LPCOLESTR (0 for unnamed memory stream) */
    DWORD     type;          /* STGTY_STREAM */
    ULONGLONG cbSize;
    ULONGLONG mtime;
    ULONGLONG ctime;
    ULONGLONG atime;
    DWORD     grfMode;
    DWORD     grfLocksSupported;
    GUID      clsid;
    DWORD     grfStateBits;
    DWORD     reserved;
} STATSTG_WASM;

typedef struct {
    DWORD in_use;
    ULONG ref_count;
    DWORD size;
    DWORD pos;
    DWORD capacity;
    DWORD grf_mode;
    BYTE  data[SHCORE_STREAM_CAPACITY];
} MemStreamSlot;

static MemStreamSlot g_streams[SHCORE_MAX_STREAMS];

static MemStreamSlot *sc_validate_stream(void *pstm) {
    MemStreamSlot *slot = (MemStreamSlot *)pstm;
    DWORD i;
    if (slot == NULL) return NULL;
    for (i = 0; i < SHCORE_MAX_STREAMS; i++) {
        if (slot == &g_streams[i] && g_streams[i].in_use) {
            return slot;
        }
    }
    return NULL;
}

static MemStreamSlot *sc_alloc_stream(void) {
    DWORD i;
    for (i = 0; i < SHCORE_MAX_STREAMS; i++) {
        if (!g_streams[i].in_use) {
            MemStreamSlot *s = &g_streams[i];
            s->in_use = 1;
            s->ref_count = 1;
            s->size = 0;
            s->pos = 0;
            s->capacity = SHCORE_STREAM_CAPACITY;
            s->grf_mode = STGM_READWRITE;
            return s;
        }
    }
    return NULL;
}

WASM_EXPORT void *SHCreateMemStream(const BYTE *pInit, UINT cbInit) {
    MemStreamSlot *s;
    sc_ensure_init();
    s = sc_alloc_stream();
    if (s == NULL) {
        return NULL;
    }
    if (pInit != NULL && cbInit > 0) {
        if (cbInit > s->capacity) {
            s->in_use = 0;
            s->ref_count = 0;
            return NULL;
        }
        sc_memcpy(s->data, pInit, cbInit);
        s->size = cbInit;
    }
    return s;
}

WASM_EXPORT HRESULT SHCreateStreamOnBuffer(
    const BYTE *pBuf,
    UINT cbBuf,
    DWORD grfMode,
    void **ppstm
) {
    MemStreamSlot *s;
    sc_ensure_init();
    if (ppstm == NULL) {
        return E_POINTER;
    }
    *ppstm = NULL;
    if (pBuf == NULL && cbBuf > 0) {
        return E_INVALIDARG;
    }
    if (cbBuf > SHCORE_STREAM_CAPACITY) {
        return E_OUTOFMEMORY;
    }
    s = sc_alloc_stream();
    if (s == NULL) {
        return E_OUTOFMEMORY;
    }
    s->grf_mode = grfMode & 0x00000003u;
    if (pBuf != NULL && cbBuf > 0) {
        sc_memcpy(s->data, pBuf, cbBuf);
        s->size = cbBuf;
    }
    *ppstm = s;
    return S_OK;
}

WASM_EXPORT ULONG IStream_AddRef(void *pstm) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    if (s == NULL) return 0;
    s->ref_count++;
    return s->ref_count;
}

WASM_EXPORT ULONG IStream_Release(void *pstm) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    if (s == NULL) return 0;
    if (s->ref_count > 0) {
        s->ref_count--;
    }
    if (s->ref_count == 0) {
        s->in_use = 0;
        s->size = 0;
        s->pos = 0;
        return 0;
    }
    return s->ref_count;
}

WASM_EXPORT HRESULT IStream_QueryInterface(void *pstm, REFIID riid, void **ppvObject) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    if (ppvObject == NULL) {
        return E_POINTER;
    }
    *ppvObject = NULL;
    if (s == NULL || riid == NULL) {
        return E_INVALIDARG;
    }
    if (sc_guid_equal(riid, &kIID_IUnknown) ||
        sc_guid_equal(riid, &kIID_ISequentialStream) ||
        sc_guid_equal(riid, &kIID_IStream)) {
        *ppvObject = s;
        s->ref_count++;
        return S_OK;
    }
    return E_NOINTERFACE;
}

WASM_EXPORT HRESULT IStream_Read(void *pstm, void *pv, ULONG cb, ULONG *pcbRead) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    ULONG avail;
    ULONG to_read;
    if (pcbRead != NULL) *pcbRead = 0;
    if (s == NULL) return E_INVALIDARG;
    if (pv == NULL && cb > 0) return STG_E_INVALIDPOINTER;
    if (s->pos >= s->size) {
        return cb == 0 ? S_OK : S_FALSE;
    }
    avail = s->size - s->pos;
    to_read = cb < avail ? cb : avail;
    if (to_read > 0) {
        sc_memcpy(pv, &s->data[s->pos], to_read);
        s->pos += to_read;
    }
    if (pcbRead != NULL) *pcbRead = to_read;
    return to_read == cb ? S_OK : S_FALSE;
}

WASM_EXPORT HRESULT IStream_Write(void *pstm, const void *pv, ULONG cb, ULONG *pcbWritten) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    ULONG space;
    ULONG to_write;
    if (pcbWritten != NULL) *pcbWritten = 0;
    if (s == NULL) return E_INVALIDARG;
    if (pv == NULL && cb > 0) return STG_E_INVALIDPOINTER;
    if ((s->grf_mode & 0x00000003u) == STGM_READ &&
        s->grf_mode != STGM_READWRITE) {
        return STG_E_ACCESSDENIED;
    }
    if (s->pos >= s->capacity) {
        return cb == 0 ? S_OK : STG_E_MEDIUMFULL;
    }
    space = s->capacity - s->pos;
    to_write = cb < space ? cb : space;
    if (to_write > 0) {
        sc_memcpy(&s->data[s->pos], pv, to_write);
        s->pos += to_write;
        if (s->pos > s->size) {
            s->size = s->pos;
        }
    }
    if (pcbWritten != NULL) *pcbWritten = to_write;
    return to_write == cb ? S_OK : STG_E_MEDIUMFULL;
}

WASM_EXPORT HRESULT IStream_Seek(
    void *pstm,
    LONGLONG dlibMove,
    DWORD dwOrigin,
    ULONGLONG *plibNewPosition
) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    int64_t base;
    int64_t target;
    if (s == NULL) return E_INVALIDARG;
    switch (dwOrigin) {
        case STREAM_SEEK_SET:
            base = 0;
            break;
        case STREAM_SEEK_CUR:
            base = (int64_t)s->pos;
            break;
        case STREAM_SEEK_END:
            base = (int64_t)s->size;
            break;
        default:
            return STG_E_INVALIDFUNCTION;
    }
    target = base + dlibMove;
    if (target < 0 || target > (int64_t)s->capacity) {
        return STG_E_SEEKERROR;
    }
    s->pos = (DWORD)target;
    if (plibNewPosition != NULL) {
        *plibNewPosition = (ULONGLONG)s->pos;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IStream_SetSize(void *pstm, ULONGLONG libNewSize) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    DWORD new_size;
    if (s == NULL) return E_INVALIDARG;
    if ((s->grf_mode & 0x00000003u) == STGM_READ &&
        s->grf_mode != STGM_READWRITE) {
        return STG_E_ACCESSDENIED;
    }
    if (libNewSize > (ULONGLONG)s->capacity) {
        return STG_E_MEDIUMFULL;
    }
    new_size = (DWORD)libNewSize;
    if (new_size > s->size) {
        sc_memset(&s->data[s->size], 0, new_size - s->size);
    }
    s->size = new_size;
    return S_OK;
}

WASM_EXPORT HRESULT IStream_CopyTo(
    void *pstm,
    void *pstmDest,
    ULONGLONG cb,
    ULONGLONG *pcbRead,
    ULONGLONG *pcbWritten
) {
    MemStreamSlot *src = sc_validate_stream(pstm);
    MemStreamSlot *dst = sc_validate_stream(pstmDest);
    BYTE chunk[512];
    ULONGLONG total_read = 0;
    ULONGLONG total_written = 0;
    HRESULT hr = S_OK;

    if (pcbRead != NULL) *pcbRead = 0;
    if (pcbWritten != NULL) *pcbWritten = 0;
    if (src == NULL || dst == NULL) return E_INVALIDARG;

    while (total_read < cb) {
        ULONGLONG rem = cb - total_read;
        ULONG want = rem > sizeof(chunk) ? (ULONG)sizeof(chunk) : (ULONG)rem;
        ULONG got = 0;
        ULONG put = 0;
        HRESULT rhr = IStream_Read(src, chunk, want, &got);
        total_read += got;
        if (got > 0) {
            HRESULT whr = IStream_Write(dst, chunk, got, &put);
            total_written += put;
            if (whr != S_OK) {
                hr = whr;
                break;
            }
        }
        if (rhr != S_OK || got == 0) {
            break;
        }
    }
    if (pcbRead != NULL) *pcbRead = total_read;
    if (pcbWritten != NULL) *pcbWritten = total_written;
    return hr;
}

WASM_EXPORT HRESULT IStream_Commit(void *pstm, DWORD grfCommitFlags) {
    (void)grfCommitFlags;
    if (sc_validate_stream(pstm) == NULL) return E_INVALIDARG;
    return S_OK;
}

WASM_EXPORT HRESULT IStream_Revert(void *pstm) {
    if (sc_validate_stream(pstm) == NULL) return E_INVALIDARG;
    return S_OK;
}

WASM_EXPORT HRESULT IStream_LockRegion(
    void *pstm,
    ULONGLONG libOffset,
    ULONGLONG cb,
    DWORD dwLockType
) {
    (void)libOffset;
    (void)cb;
    (void)dwLockType;
    if (sc_validate_stream(pstm) == NULL) return E_INVALIDARG;
    return STG_E_INVALIDFUNCTION;
}

WASM_EXPORT HRESULT IStream_UnlockRegion(
    void *pstm,
    ULONGLONG libOffset,
    ULONGLONG cb,
    DWORD dwLockType
) {
    (void)libOffset;
    (void)cb;
    (void)dwLockType;
    if (sc_validate_stream(pstm) == NULL) return E_INVALIDARG;
    return STG_E_INVALIDFUNCTION;
}

WASM_EXPORT HRESULT IStream_Stat(void *pstm, STATSTG_WASM *pstatstg, DWORD grfStatFlag) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    if (s == NULL) return E_INVALIDARG;
    if (pstatstg == NULL) return STG_E_INVALIDPOINTER;
    if (grfStatFlag != STATFLAG_DEFAULT && grfStatFlag != STATFLAG_NONAME) {
        return STG_E_INVALIDFLAG;
    }
    sc_memset(pstatstg, 0, sizeof(*pstatstg));
    pstatstg->type = STGTY_STREAM;
    pstatstg->cbSize = (ULONGLONG)s->size;
    pstatstg->grfMode = s->grf_mode;
    return S_OK;
}

WASM_EXPORT HRESULT IStream_Clone(void *pstm, void **ppstm) {
    MemStreamSlot *src = sc_validate_stream(pstm);
    MemStreamSlot *dst;
    if (ppstm == NULL) return E_POINTER;
    *ppstm = NULL;
    if (src == NULL) return E_INVALIDARG;
    dst = sc_alloc_stream();
    if (dst == NULL) return E_OUTOFMEMORY;
    dst->size = src->size;
    dst->pos = src->pos;
    dst->grf_mode = src->grf_mode;
    if (src->size > 0) {
        sc_memcpy(dst->data, src->data, src->size);
    }
    *ppstm = dst;
    return S_OK;
}

/* ---- IRandomAccessStream wrapper pool ---- */

typedef struct {
    DWORD in_use;
    ULONG ref_count;
    MemStreamSlot *stream;
    DWORD pos;
    DWORD can_read;
    DWORD can_write;
} RandomAccessStreamSlot;

static RandomAccessStreamSlot g_ras_streams[SHCORE_MAX_RAS_STREAMS];

static RandomAccessStreamSlot *sc_validate_ras(void *hras) {
    RandomAccessStreamSlot *r = (RandomAccessStreamSlot *)hras;
    DWORD i;
    if (r == NULL) return NULL;
    for (i = 0; i < SHCORE_MAX_RAS_STREAMS; i++) {
        if (r == &g_ras_streams[i] && g_ras_streams[i].in_use) {
            return r;
        }
    }
    return NULL;
}

WASM_EXPORT HRESULT CreateRandomAccessStreamOnStream(void *pstm, void **ppRas) {
    MemStreamSlot *s = sc_validate_stream(pstm);
    DWORD i;
    if (ppRas == NULL) return E_POINTER;
    *ppRas = NULL;
    if (s == NULL) return E_INVALIDARG;
    for (i = 0; i < SHCORE_MAX_RAS_STREAMS; i++) {
        if (!g_ras_streams[i].in_use) {
            RandomAccessStreamSlot *r = &g_ras_streams[i];
            r->in_use = 1;
            r->ref_count = 1;
            r->stream = s;
            r->pos = s->pos;
            r->can_read = 1;
            r->can_write = (s->grf_mode == STGM_READWRITE ||
                            (s->grf_mode & 0x00000003u) == STGM_WRITE)
                               ? 1u
                               : 0u;
            s->ref_count++;
            *ppRas = r;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT ULONG RandomAccessStream_Release(void *hras) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    if (r == NULL) return 0;
    if (r->ref_count > 0) r->ref_count--;
    if (r->ref_count == 0) {
        if (r->stream != NULL) {
            IStream_Release(r->stream);
            r->stream = NULL;
        }
        r->in_use = 0;
        r->pos = 0;
        return 0;
    }
    return r->ref_count;
}

WASM_EXPORT HRESULT RandomAccessStream_GetSize(void *hras, ULONGLONG *pSize) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    if (r == NULL || pSize == NULL || r->stream == NULL) return E_INVALIDARG;
    *pSize = (ULONGLONG)r->stream->size;
    return S_OK;
}

WASM_EXPORT HRESULT RandomAccessStream_GetPosition(void *hras, ULONGLONG *pPos) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    if (r == NULL || pPos == NULL) return E_INVALIDARG;
    *pPos = (ULONGLONG)r->pos;
    return S_OK;
}

WASM_EXPORT HRESULT RandomAccessStream_Seek(void *hras, ULONGLONG position) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    if (r == NULL || r->stream == NULL) return E_INVALIDARG;
    if (position > (ULONGLONG)r->stream->capacity) return E_INVALIDARG;
    r->pos = (DWORD)position;
    return S_OK;
}

WASM_EXPORT HRESULT RandomAccessStream_Read(void *hras, void *pv, ULONG cb, ULONG *pcbRead) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    DWORD saved_pos;
    HRESULT hr;
    if (pcbRead != NULL) *pcbRead = 0;
    if (r == NULL || r->stream == NULL) return E_INVALIDARG;
    saved_pos = r->stream->pos;
    r->stream->pos = r->pos;
    hr = IStream_Read(r->stream, pv, cb, pcbRead);
    r->pos = r->stream->pos;
    r->stream->pos = saved_pos;
    return hr;
}

WASM_EXPORT HRESULT RandomAccessStream_Write(void *hras, const void *pv, ULONG cb, ULONG *pcbWritten) {
    RandomAccessStreamSlot *r = sc_validate_ras(hras);
    DWORD saved_pos;
    HRESULT hr;
    if (pcbWritten != NULL) *pcbWritten = 0;
    if (r == NULL || r->stream == NULL) return E_INVALIDARG;
    if (!r->can_write) return E_ACCESSDENIED;
    saved_pos = r->stream->pos;
    r->stream->pos = r->pos;
    hr = IStream_Write(r->stream, pv, cb, pcbWritten);
    r->pos = r->stream->pos;
    r->stream->pos = saved_pos;
    return hr;
}

WASM_EXPORT HRESULT RandomAccessStream_CloneStream(void *hras, void **ppOut) {
    RandomAccessStreamSlot *src = sc_validate_ras(hras);
    HRESULT hr;
    RandomAccessStreamSlot *dst;
    if (ppOut == NULL) return E_POINTER;
    *ppOut = NULL;
    if (src == NULL || src->stream == NULL) return E_INVALIDARG;
    hr = CreateRandomAccessStreamOnStream(src->stream, ppOut);
    if (hr != S_OK) return hr;
    dst = (RandomAccessStreamSlot *)(*ppOut);
    dst->pos = src->pos;
    return S_OK;
}

/* ---- String conversion & duplication helpers ---- */

WASM_EXPORT int32_t SHUnicodeToAnsiCP(DWORD codePage, LPCWSTR pwszSrc, LPSTR pszDst, int32_t cchBuf) {
    int32_t out = 0;
    size_t i = 0;
    if (pwszSrc == NULL || pszDst == NULL || cchBuf <= 0) {
        return 0;
    }
    if (codePage == CP_UTF8) {
        while (pwszSrc[i] != 0) {
            uint32_t ch = pwszSrc[i++];
            if (ch >= 0xD800u && ch <= 0xDBFFu && pwszSrc[i] >= 0xDC00u && pwszSrc[i] <= 0xDFFFu) {
                uint32_t lo = pwszSrc[i++];
                ch = 0x10000u + (((ch - 0xD800u) << 10) | (lo - 0xDC00u));
            }
            if (ch < 0x80u) {
                if (out + 1 >= cchBuf) break;
                pszDst[out++] = (char)ch;
            } else if (ch < 0x800u) {
                if (out + 2 >= cchBuf) break;
                pszDst[out++] = (char)(0xC0u | (ch >> 6));
                pszDst[out++] = (char)(0x80u | (ch & 0x3Fu));
            } else if (ch < 0x10000u) {
                if (out + 3 >= cchBuf) break;
                pszDst[out++] = (char)(0xE0u | (ch >> 12));
                pszDst[out++] = (char)(0x80u | ((ch >> 6) & 0x3Fu));
                pszDst[out++] = (char)(0x80u | (ch & 0x3Fu));
            } else {
                if (out + 4 >= cchBuf) break;
                pszDst[out++] = (char)(0xF0u | (ch >> 18));
                pszDst[out++] = (char)(0x80u | ((ch >> 12) & 0x3Fu));
                pszDst[out++] = (char)(0x80u | ((ch >> 6) & 0x3Fu));
                pszDst[out++] = (char)(0x80u | (ch & 0x3Fu));
            }
        }
    } else {
        while (pwszSrc[i] != 0 && out + 1 < cchBuf) {
            WCHAR ch = pwszSrc[i++];
            if (ch <= 0x7Fu || (codePage == CP_WIN1252 && ch <= 0xFFu)) {
                pszDst[out++] = (char)(BYTE)ch;
            } else {
                pszDst[out++] = '?';
            }
        }
    }
    pszDst[out] = '\0';
    return out + 1;
}

WASM_EXPORT int32_t SHAnsiToUnicodeCP(DWORD codePage, LPCSTR pszSrc, LPWSTR pwszDst, int32_t cchBuf) {
    int32_t out = 0;
    size_t i = 0;
    if (pszSrc == NULL || pwszDst == NULL || cchBuf <= 0) {
        return 0;
    }
    if (codePage == CP_UTF8) {
        while (pszSrc[i] != '\0' && out + 1 < cchBuf) {
            BYTE b0 = (BYTE)pszSrc[i++];
            if (b0 < 0x80u) {
                pwszDst[out++] = (WCHAR)b0;
            } else if ((b0 & 0xE0u) == 0xC0u && (BYTE)pszSrc[i] != 0) {
                BYTE b1 = (BYTE)pszSrc[i++];
                pwszDst[out++] = (WCHAR)(((b0 & 0x1Fu) << 6) | (b1 & 0x3Fu));
            } else if ((b0 & 0xF0u) == 0xE0u && (BYTE)pszSrc[i] != 0 && (BYTE)pszSrc[i + 1] != 0) {
                BYTE b1 = (BYTE)pszSrc[i++];
                BYTE b2 = (BYTE)pszSrc[i++];
                pwszDst[out++] = (WCHAR)(((b0 & 0x0Fu) << 12) | ((b1 & 0x3Fu) << 6) | (b2 & 0x3Fu));
            } else if ((b0 & 0xF8u) == 0xF0u &&
                       (BYTE)pszSrc[i] != 0 &&
                       (BYTE)pszSrc[i + 1] != 0 &&
                       (BYTE)pszSrc[i + 2] != 0 &&
                       out + 2 < cchBuf) {
                BYTE b1 = (BYTE)pszSrc[i++];
                BYTE b2 = (BYTE)pszSrc[i++];
                BYTE b3 = (BYTE)pszSrc[i++];
                uint32_t cp = (((uint32_t)(b0 & 0x07u) << 18) |
                               ((uint32_t)(b1 & 0x3Fu) << 12) |
                               ((uint32_t)(b2 & 0x3Fu) << 6) |
                               (uint32_t)(b3 & 0x3Fu)) - 0x10000u;
                pwszDst[out++] = (WCHAR)(0xD800u + (cp >> 10));
                pwszDst[out++] = (WCHAR)(0xDC00u + (cp & 0x3FFu));
            } else {
                pwszDst[out++] = (WCHAR)'?';
            }
        }
    } else {
        while (pszSrc[i] != '\0' && out + 1 < cchBuf) {
            BYTE ch = (BYTE)pszSrc[i++];
            pwszDst[out++] = (WCHAR)ch;
        }
    }
    pwszDst[out] = 0;
    return out + 1;
}

WASM_EXPORT int32_t SHUnicodeToAnsi(LPCWSTR pwszSrc, LPSTR pszDst, int32_t cchBuf) {
    return SHUnicodeToAnsiCP(CP_ACP, pwszSrc, pszDst, cchBuf);
}

WASM_EXPORT int32_t SHAnsiToUnicode(LPCSTR pszSrc, LPWSTR pwszDst, int32_t cchBuf) {
    return SHAnsiToUnicodeCP(CP_ACP, pszSrc, pwszDst, cchBuf);
}

WASM_EXPORT HRESULT SHStrDupW(LPCWSTR psz, LPWSTR *ppwsz) {
    size_t len;
    LPWSTR copy;
    if (ppwsz == NULL) return E_POINTER;
    *ppwsz = NULL;
    if (psz == NULL) return E_INVALIDARG;
    len = sc_strlen_w(psz);
    copy = (LPWSTR)shcore_alloc((DWORD)((len + 1) * sizeof(WCHAR)));
    if (copy == NULL) return E_OUTOFMEMORY;
    sc_memcpy(copy, psz, (len + 1) * sizeof(WCHAR));
    *ppwsz = copy;
    return S_OK;
}

WASM_EXPORT HRESULT SHStrDupA(LPCSTR psz, LPWSTR *ppwsz) {
    size_t len;
    LPWSTR copy;
    size_t i;
    if (ppwsz == NULL) return E_POINTER;
    *ppwsz = NULL;
    if (psz == NULL) return E_INVALIDARG;
    len = sc_strlen_a(psz);
    copy = (LPWSTR)shcore_alloc((DWORD)((len + 1) * sizeof(WCHAR)));
    if (copy == NULL) return E_OUTOFMEMORY;
    for (i = 0; i < len; i++) {
        copy[i] = (WCHAR)(BYTE)psz[i];
    }
    copy[len] = 0;
    *ppwsz = copy;
    return S_OK;
}

WASM_EXPORT void SHStrFree(LPWSTR pwsz) {
    shcore_free(pwsz);
}

/* ---- Compact UTF-16 path helpers ---- */

static int sc_is_sep(WCHAR c) {
    return c == (WCHAR)'\\' || c == (WCHAR)'/';
}

WASM_EXPORT BOOL SHPathIsRelativeW(LPCWSTR pszPath) {
    if (pszPath == NULL || pszPath[0] == 0) return TRUE;
    if (sc_is_sep(pszPath[0])) return FALSE;
    if (pszPath[1] == (WCHAR)':') {
        WCHAR d = pszPath[0];
        if ((d >= (WCHAR)'A' && d <= (WCHAR)'Z') ||
            (d >= (WCHAR)'a' && d <= (WCHAR)'z')) {
            return sc_is_sep(pszPath[2]) ? FALSE : TRUE;
        }
    }
    return TRUE;
}

WASM_EXPORT LPCWSTR SHPathFindFileNameW(LPCWSTR pszPath) {
    LPCWSTR last = pszPath;
    LPCWSTR p = pszPath;
    if (pszPath == NULL) return NULL;
    while (*p != 0) {
        if (sc_is_sep(*p) && p[1] != 0 && !sc_is_sep(p[1])) {
            last = p + 1;
        }
        p++;
    }
    return last;
}

WASM_EXPORT LPCWSTR SHPathFindExtensionW(LPCWSTR pszPath) {
    LPCWSTR dot = NULL;
    LPCWSTR p = pszPath;
    if (pszPath == NULL) return NULL;
    while (*p != 0) {
        if (*p == (WCHAR)'.') {
            dot = p;
        } else if (sc_is_sep(*p)) {
            dot = NULL;
        }
        p++;
    }
    return dot != NULL ? dot : p;
}

WASM_EXPORT BOOL SHPathRemoveFileSpecW(LPWSTR pszPath) {
    LPWSTR last_sep = NULL;
    LPWSTR p = pszPath;
    if (pszPath == NULL || pszPath[0] == 0) return FALSE;
    while (*p != 0) {
        if (sc_is_sep(*p)) {
            last_sep = p;
        }
        p++;
    }
    if (last_sep == NULL) {
        return FALSE;
    }
    if (last_sep == pszPath) {
        if (pszPath[1] == 0) return FALSE;
        pszPath[1] = 0;
        return TRUE;
    }
    if (last_sep == pszPath + 2 && pszPath[1] == (WCHAR)':') {
        if (last_sep[1] == 0) return FALSE;
        last_sep[1] = 0;
        return TRUE;
    }
    *last_sep = 0;
    return TRUE;
}

/* ---- Task pool & diagnostics ---- */

WASM_EXPORT DWORD SHTaskPoolGetUniqueContext(void) {
    sc_ensure_init();
    DWORD ctx = g_next_taskpool_ctx++;
    if (g_next_taskpool_ctx == 0) g_next_taskpool_ctx = 1;
    return ctx;
}

WASM_EXPORT void SHCore_GetStreamPoolStats(DWORD *pInUse, DWORD *pCapacity) {
    DWORD used = 0;
    DWORD i;
    for (i = 0; i < SHCORE_MAX_STREAMS; i++) {
        if (g_streams[i].in_use) used++;
    }
    if (pInUse != NULL) *pInUse = used;
    if (pCapacity != NULL) *pCapacity = SHCORE_MAX_STREAMS;
}

WASM_EXPORT void shcore_reset_state(void) {
    sc_memset(g_monitors, 0, sizeof(g_monitors));
    sc_memset(g_scale_events, 0, sizeof(g_scale_events));
    sc_memset(g_streams, 0, sizeof(g_streams));
    sc_memset(g_ras_streams, 0, sizeof(g_ras_streams));
    sc_memset(g_heap_blocks, 0, sizeof(g_heap_blocks));
    g_heap_top = 0;
    g_initialized = 0;
    sc_ensure_init();
}
