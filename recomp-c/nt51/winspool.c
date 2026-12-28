/*
 * NT 5.1 (Windows XP) winspool.drv / localspl.dll core
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - printscan/print/spooler/localspl/openprn.c:
 *       CreatePrinterHandle, SplClosePrinter handle lifecycle & validation
 *   - printscan/print/spooler/localspl/job.c:
 *       MapJobStatus, FindJob, SetJobPosition, PauseJob, ResumeJob,
 *       RestartJob, DeleteJob, LocalSetJob, LocalGetJob, LocalEnumJobs
 *   - printscan/print/spooler/localspl/spooler.c:
 *       LocalStartDocPrinter, LocalStartPagePrinter, LocalWritePrinter,
 *       LocalEndPagePrinter, LocalEndDocPrinter, LocalAbortPrinter
 *   - printscan/print/spooler/localspl/getprn.c:
 *       LocalEnumPrinters flag filtering
 *   - printscan/print/spooler/spoolss/client/devmode.c:
 *       bSetDevModePerUser, bGetDevModePerUser, bCompatibleDevMode,
 *       FormatPrinterForRegistryKey
 *   - printscan/print/spooler/spoolss/client/defprn.c:
 *       IsPrinterDefaultW, GetDefaultPrinterW, SetDefaultPrinterW
 *   - public/sdk/inc/winspool.h:
 *       PRINTER_CONTROL_*, PRINTER_STATUS_*, PRINTER_ATTRIBUTE_*,
 *       JOB_CONTROL_*, JOB_STATUS_*, PRINTER_ENUM_*,
 *       NO_PRIORITY, MIN_PRIORITY, MAX_PRIORITY, DEF_PRIORITY,
 *       SERVER_ACCESS_*, PRINTER_ACCESS_*
 *   - public/sdk/inc/wingdi.h:
 *       DEVMODEA, DEVMODEW, CCHDEVICENAME, CCHFORMNAME, DM_SPECVERSION,
 *       DM_*, DMORIENT_*, DMPAPER_*, DMDUP_*, DMCOLOR_*, DMCOLLATE_*
 *   - public/sdk/inc/winerror.h:
 *       ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_INVALID_LEVEL,
 *       ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PRIORITY,
 *       ERROR_INVALID_PRINTER_NAME, ERROR_PRINTER_ALREADY_EXISTS,
 *       ERROR_INVALID_DATATYPE, ERROR_SPL_NO_STARTDOC, ERROR_FILE_NOT_FOUND,
 *       ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_PRINTER_STATE,
 *       ERROR_PRINT_CANCELLED
 *
 * Zero imports, static pools, no libc, no stubs, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef int16_t  SHORT;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t BOOL;

#define TRUE  ((BOOL)1)
#define FALSE ((BOOL)0)

/* ---- Win32 error codes (public/sdk/inc/winerror.h) ---- */

#define ERROR_SUCCESS                0U
#define ERROR_FILE_NOT_FOUND         2U
#define ERROR_INVALID_HANDLE         6U
#define ERROR_NOT_ENOUGH_MEMORY      8U
#define ERROR_PRINT_CANCELLED        63U
#define ERROR_INVALID_PARAMETER      87U
#define ERROR_INSUFFICIENT_BUFFER    122U
#define ERROR_INVALID_LEVEL          124U
#define ERROR_INVALID_PRIORITY       1800U
#define ERROR_INVALID_PRINTER_NAME   1801U
#define ERROR_PRINTER_ALREADY_EXISTS 1802U
#define ERROR_INVALID_DATATYPE       1804U
#define ERROR_INVALID_PRINTER_STATE  1906U
#define ERROR_SPL_NO_STARTDOC        3003U
#define ERROR_SPL_NO_ADDJOB          3004U
#define ERROR_INVALID_PRINTER_COMMAND 1803U

/* ---- Spooler constants (public/sdk/inc/winspool.h) ---- */

#define PRINTER_CONTROL_PAUSE            1U
#define PRINTER_CONTROL_RESUME           2U
#define PRINTER_CONTROL_PURGE            3U
#define PRINTER_CONTROL_SET_STATUS       4U

#define PRINTER_STATUS_PAUSED            0x00000001U
#define PRINTER_STATUS_ERROR             0x00000002U
#define PRINTER_STATUS_PENDING_DELETION  0x00000004U
#define PRINTER_STATUS_PAPER_JAM         0x00000008U
#define PRINTER_STATUS_PAPER_OUT         0x00000010U
#define PRINTER_STATUS_MANUAL_FEED       0x00000020U
#define PRINTER_STATUS_PAPER_PROBLEM     0x00000040U
#define PRINTER_STATUS_OFFLINE           0x00000080U
#define PRINTER_STATUS_IO_ACTIVE         0x00000100U
#define PRINTER_STATUS_BUSY              0x00000200U
#define PRINTER_STATUS_PRINTING          0x00000400U
#define PRINTER_STATUS_OUTPUT_BIN_FULL   0x00000800U
#define PRINTER_STATUS_NOT_AVAILABLE     0x00001000U
#define PRINTER_STATUS_WAITING           0x00002000U
#define PRINTER_STATUS_PROCESSING        0x00004000U
#define PRINTER_STATUS_INITIALIZING      0x00008000U
#define PRINTER_STATUS_WARMING_UP        0x00010000U
#define PRINTER_STATUS_TONER_LOW         0x00020000U
#define PRINTER_STATUS_NO_TONER          0x00040000U
#define PRINTER_STATUS_PAGE_PUNT         0x00080000U
#define PRINTER_STATUS_USER_INTERVENTION 0x00100000U
#define PRINTER_STATUS_OUT_OF_MEMORY     0x00200000U
#define PRINTER_STATUS_DOOR_OPEN         0x00400000U
#define PRINTER_STATUS_SERVER_UNKNOWN    0x00800000U
#define PRINTER_STATUS_POWER_SAVE        0x01000000U

#define PRINTER_ATTRIBUTE_QUEUED            0x00000001U
#define PRINTER_ATTRIBUTE_DIRECT            0x00000002U
#define PRINTER_ATTRIBUTE_DEFAULT           0x00000004U
#define PRINTER_ATTRIBUTE_SHARED            0x00000008U
#define PRINTER_ATTRIBUTE_NETWORK           0x00000010U
#define PRINTER_ATTRIBUTE_HIDDEN            0x00000020U
#define PRINTER_ATTRIBUTE_LOCAL             0x00000040U
#define PRINTER_ATTRIBUTE_ENABLE_DEVQ       0x00000080U
#define PRINTER_ATTRIBUTE_KEEPPRINTEDJOBS   0x00000100U
#define PRINTER_ATTRIBUTE_DO_COMPLETE_FIRST 0x00000200U
#define PRINTER_ATTRIBUTE_WORK_OFFLINE      0x00000400U
#define PRINTER_ATTRIBUTE_ENABLE_BIDI       0x00000800U
#define PRINTER_ATTRIBUTE_RAW_ONLY          0x00001000U
#define PRINTER_ATTRIBUTE_PUBLISHED         0x00002000U
#define PRINTER_ATTRIBUTE_FAX               0x00004000U

#define NO_PRIORITY   0U
#define MIN_PRIORITY  1U
#define DEF_PRIORITY  1U
#define MAX_PRIORITY  99U

#define JOB_CONTROL_PAUSE              1U
#define JOB_CONTROL_RESUME             2U
#define JOB_CONTROL_CANCEL             3U
#define JOB_CONTROL_RESTART            4U
#define JOB_CONTROL_DELETE             5U
#define JOB_CONTROL_SENT_TO_PRINTER    6U
#define JOB_CONTROL_LAST_PAGE_EJECTED  7U

#define JOB_STATUS_PAUSED               0x00000001U
#define JOB_STATUS_ERROR                0x00000002U
#define JOB_STATUS_DELETING             0x00000004U
#define JOB_STATUS_SPOOLING             0x00000008U
#define JOB_STATUS_PRINTING             0x00000010U
#define JOB_STATUS_OFFLINE              0x00000020U
#define JOB_STATUS_PAPEROUT             0x00000040U
#define JOB_STATUS_PRINTED              0x00000080U
#define JOB_STATUS_DELETED              0x00000100U
#define JOB_STATUS_BLOCKED_DEVQ         0x00000200U
#define JOB_STATUS_USER_INTERVENTION    0x00000400U
#define JOB_STATUS_RESTART              0x00000800U
#define JOB_STATUS_COMPLETE             0x00001000U

#define PRINTER_ENUM_DEFAULT     0x00000001U
#define PRINTER_ENUM_LOCAL       0x00000002U
#define PRINTER_ENUM_CONNECTIONS 0x00000004U
#define PRINTER_ENUM_NAME        0x00000008U
#define PRINTER_ENUM_REMOTE      0x00000010U
#define PRINTER_ENUM_SHARED      0x00000020U
#define PRINTER_ENUM_NETWORK     0x00000040U

#define SERVER_ACCESS_ADMINISTER    0x00000001U
#define SERVER_ACCESS_ENUMERATE     0x00000002U
#define PRINTER_ACCESS_ADMINISTER   0x00000004U
#define PRINTER_ACCESS_USE          0x00000008U

#define MAP_READABLE 0U
#define MAP_SETTABLE 1U

/* ---- DEVMODE constants (public/sdk/inc/wingdi.h) ---- */

#define CCHDEVICENAME 32U
#define CCHFORMNAME   32U

#define DM_SPECVERSION_320 0x0320U
#define DM_SPECVERSION_400 0x0400U
#define DM_SPECVERSION_401 0x0401U

#define DM_ORIENTATION          0x00000001U
#define DM_PAPERSIZE            0x00000002U
#define DM_PAPERLENGTH          0x00000004U
#define DM_PAPERWIDTH           0x00000008U
#define DM_SCALE                0x00000010U
#define DM_POSITION             0x00000020U
#define DM_NUP                  0x00000040U
#define DM_DISPLAYORIENTATION   0x00000080U
#define DM_COPIES               0x00000100U
#define DM_DEFAULTSOURCE        0x00000200U
#define DM_PRINTQUALITY         0x00000400U
#define DM_COLOR                0x00000800U
#define DM_DUPLEX               0x00001000U
#define DM_YRESOLUTION          0x00002000U
#define DM_TTOPTION             0x00004000U
#define DM_COLLATE              0x00008000U
#define DM_FORMNAME             0x00010000U
#define DM_LOGPIXELS            0x00020000U
#define DM_BITSPERPEL           0x00040000U
#define DM_PELSWIDTH            0x00080000U
#define DM_PELSHEIGHT           0x00100000U
#define DM_DISPLAYFLAGS         0x00200000U
#define DM_DISPLAYFREQUENCY     0x00400000U
#define DM_ICMMETHOD            0x00800000U
#define DM_ICMINTENT            0x01000000U
#define DM_MEDIATYPE            0x02000000U
#define DM_DITHERTYPE           0x04000000U
#define DM_PANNINGWIDTH         0x08000000U
#define DM_PANNINGHEIGHT        0x10000000U
#define DM_DISPLAYFIXEDOUTPUT   0x20000000U

#define DMORIENT_PORTRAIT   1
#define DMORIENT_LANDSCAPE  2

#define DMPAPER_LETTER      1
#define DMPAPER_LAST_STD    118
#define DMPAPER_USER        256

#define DMCOLOR_MONOCHROME  1
#define DMCOLOR_COLOR       2

#define DMDUP_SIMPLEX       1
#define DMDUP_VERTICAL      2
#define DMDUP_HORIZONTAL    3

#define DMCOLLATE_FALSE     0
#define DMCOLLATE_TRUE      1

#define DM_DEVMODEA_SIZE_320  124U
#define DM_DEVMODEA_SIZE_400  148U
#define DM_DEVMODEA_SIZE_401  156U

#define DM_DEVMODEW_SIZE_320  188U
#define DM_DEVMODEW_SIZE_400  212U
#define DM_DEVMODEW_SIZE_401  220U

typedef struct _WS_POINTL {
    LONG x;
    LONG y;
} WS_POINTL;

typedef struct _WS_DEVMODEA {
    BYTE  dmDeviceName[CCHDEVICENAME];
    WORD  dmSpecVersion;
    WORD  dmDriverVersion;
    WORD  dmSize;
    WORD  dmDriverExtra;
    DWORD dmFields;
    union {
        struct {
            SHORT dmOrientation;
            SHORT dmPaperSize;
            SHORT dmPaperLength;
            SHORT dmPaperWidth;
            SHORT dmScale;
            SHORT dmCopies;
            SHORT dmDefaultSource;
            SHORT dmPrintQuality;
        } prn;
        struct {
            WS_POINTL dmPosition;
            DWORD     dmDisplayOrientation;
            DWORD     dmDisplayFixedOutput;
        } disp;
    } u1;
    SHORT dmColor;
    SHORT dmDuplex;
    SHORT dmYResolution;
    SHORT dmTTOption;
    SHORT dmCollate;
    BYTE  dmFormName[CCHFORMNAME];
    WORD  dmLogPixels;
    DWORD dmBitsPerPel;
    DWORD dmPelsWidth;
    DWORD dmPelsHeight;
    union {
        DWORD dmDisplayFlags;
        DWORD dmNup;
    } u2;
    DWORD dmDisplayFrequency;
    DWORD dmICMMethod;
    DWORD dmICMIntent;
    DWORD dmMediaType;
    DWORD dmDitherType;
    DWORD dmReserved1;
    DWORD dmReserved2;
    DWORD dmPanningWidth;
    DWORD dmPanningHeight;
} WS_DEVMODEA;

typedef struct _WS_DEVMODEW {
    WCHAR dmDeviceName[CCHDEVICENAME];
    WORD  dmSpecVersion;
    WORD  dmDriverVersion;
    WORD  dmSize;
    WORD  dmDriverExtra;
    DWORD dmFields;
    union {
        struct {
            SHORT dmOrientation;
            SHORT dmPaperSize;
            SHORT dmPaperLength;
            SHORT dmPaperWidth;
            SHORT dmScale;
            SHORT dmCopies;
            SHORT dmDefaultSource;
            SHORT dmPrintQuality;
        } prn;
        struct {
            WS_POINTL dmPosition;
            DWORD     dmDisplayOrientation;
            DWORD     dmDisplayFixedOutput;
        } disp;
    } u1;
    SHORT dmColor;
    SHORT dmDuplex;
    SHORT dmYResolution;
    SHORT dmTTOption;
    SHORT dmCollate;
    WCHAR dmFormName[CCHFORMNAME];
    WORD  dmLogPixels;
    DWORD dmBitsPerPel;
    DWORD dmPelsWidth;
    DWORD dmPelsHeight;
    union {
        DWORD dmDisplayFlags;
        DWORD dmNup;
    } u2;
    DWORD dmDisplayFrequency;
    DWORD dmICMMethod;
    DWORD dmICMIntent;
    DWORD dmMediaType;
    DWORD dmDitherType;
    DWORD dmReserved1;
    DWORD dmReserved2;
    DWORD dmPanningWidth;
    DWORD dmPanningHeight;
} WS_DEVMODEW;

_Static_assert(sizeof(WS_DEVMODEA) == DM_DEVMODEA_SIZE_401, "DEVMODEA size mismatch");
_Static_assert(sizeof(WS_DEVMODEW) == DM_DEVMODEW_SIZE_401, "DEVMODEW size mismatch");

/* ---- Handle document states (spooler.c) ---- */

#define DOC_STATE_IDLE     0U
#define DOC_STATE_IN_DOC   1U
#define DOC_STATE_IN_PAGE  2U

/* ---- Static pool capacities ---- */

#define WS_MAX_PRINTERS      16U
#define WS_MAX_HANDLES       32U
#define WS_MAX_JOBS          64U
#define WS_MAX_NAME          64U
#define WS_MAX_DRIVER        64U
#define WS_MAX_PORT          32U
#define WS_MAX_COMMENT       64U
#define WS_MAX_DOCNAME       64U
#define WS_MAX_DATATYPE      24U
#define WS_MAX_PERUSER_DM    512U
#define WS_SPOOL_BUF_SIZE    65536U
#define WS_SCRATCH_SIZE      16384U

#define WS_PRINTER_SIG       0x50524E31U
#define WS_HANDLE_SIG        0x534A3031U /* SJ_SIGNATURE style */

/* ---- Internal structs ---- */

typedef struct _WS_PRINTER {
    DWORD in_use;
    DWORD signature;
    DWORD id; /* 1-based */
    DWORD attributes;
    DWORD status;
    DWORD priority;
    BYTE  name[WS_MAX_NAME];
    BYTE  driver[WS_MAX_DRIVER];
    BYTE  port[WS_MAX_PORT];
    BYTE  comment[WS_MAX_COMMENT];
    DWORD per_user_dm_size;
    BYTE  per_user_dm[WS_MAX_PERUSER_DM];
} WS_PRINTER;

typedef struct _WS_HANDLE {
    DWORD in_use;
    DWORD signature;
    DWORD printer_idx; /* 0-based into g_printers */
    DWORD desired_access;
    DWORD doc_state;
    DWORD active_job_id;
    DWORD pages_started;
    DWORD pages_ended;
    DWORD bytes_written;
} WS_HANDLE;

typedef struct _WS_JOB {
    DWORD in_use;
    DWORD job_id;
    DWORD printer_idx; /* 0-based */
    DWORD status;
    DWORD priority;
    DWORD position;    /* 1-based per printer */
    DWORD total_pages;
    DWORD pages_printed;
    DWORD size;
    DWORD submitted_tick;
    BYTE  doc_name[WS_MAX_DOCNAME];
    BYTE  datatype[WS_MAX_DATATYPE];
} WS_JOB;

/* ---- Global static state ---- */

static WS_PRINTER g_printers[WS_MAX_PRINTERS];
static WS_HANDLE  g_handles[WS_MAX_HANDLES];
static WS_JOB     g_jobs[WS_MAX_JOBS];
static BYTE       g_spool_buf[WS_SPOOL_BUF_SIZE];
static BYTE       g_scratch[WS_SCRATCH_SIZE];

static DWORD g_last_error = ERROR_SUCCESS;
static DWORD g_default_printer_idx = WS_MAX_PRINTERS; /* sentinel: none */
static DWORD g_next_job_id = 1U;
static DWORD g_next_printer_id = 1U;
static DWORD g_tick = 1U;
static DWORD g_spool_written = 0U;
static DWORD g_initialized = 0U;

/* ---- Minimal freestanding memory/string helpers ---- */

static void ws_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void ws_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static BYTE ws_tolower_ascii(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32U);
    }
    return c;
}

static size_t ws_strlen_a(const BYTE *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static size_t ws_strlen_w(const WCHAR *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static size_t ws_strlcpy_a(BYTE *dst, const BYTE *src, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = 0;
        return 0;
    }
    while (i + 1 < cap && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
    while (src[i] != 0) {
        i++;
    }
    return i;
}

static int ws_stricmp_a(const BYTE *a, const BYTE *b) {
    size_t i = 0;
    if (!a && !b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    for (;;) {
        BYTE ca = ws_tolower_ascii(a[i]);
        BYTE cb = ws_tolower_ascii(b[i]);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
        if (ca == 0) {
            return 0;
        }
        i++;
    }
}

static size_t ws_w_to_a(BYTE *dst, const WCHAR *src, size_t dst_cap) {
    size_t i = 0;
    if (!dst || dst_cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = 0;
        return 0;
    }
    while (i + 1 < dst_cap && src[i] != 0) {
        WCHAR ch = src[i];
        dst[i] = (ch < 128U) ? (BYTE)ch : (BYTE)'?';
        i++;
    }
    dst[i] = 0;
    while (src[i] != 0) {
        i++;
    }
    return i;
}

static size_t ws_a_to_w(WCHAR *dst, const BYTE *src, size_t dst_cch) {
    size_t i = 0;
    if (!dst || dst_cch == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = 0;
        return 0;
    }
    while (i + 1 < dst_cch && src[i] != 0) {
        dst[i] = (WCHAR)src[i];
        i++;
    }
    dst[i] = 0;
    while (src[i] != 0) {
        i++;
    }
    return i;
}

static BOOL ws_has_nul_a(const BYTE *s, size_t max_len) {
    size_t i;
    for (i = 0; i < max_len; i++) {
        if (s[i] == 0) {
            return TRUE;
        }
    }
    return FALSE;
}

static BOOL ws_has_nul_w(const WCHAR *s, size_t max_len) {
    size_t i;
    for (i = 0; i < max_len; i++) {
        if (s[i] == 0) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Internal lookup and queue helpers ---- */

static DWORD ws_find_printer_by_name(const BYTE *name) {
    DWORD i;
    if (!name || name[0] == 0) {
        return WS_MAX_PRINTERS;
    }
    for (i = 0; i < WS_MAX_PRINTERS; i++) {
        if (g_printers[i].in_use && ws_stricmp_a(g_printers[i].name, name) == 0) {
            return i;
        }
    }
    return WS_MAX_PRINTERS;
}

static WS_HANDLE *ws_validate_handle(DWORD handle) {
    DWORD idx;
    if (handle == 0 || handle > WS_MAX_HANDLES) {
        g_last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    idx = handle - 1U;
    if (!g_handles[idx].in_use || g_handles[idx].signature != WS_HANDLE_SIG) {
        g_last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    if (g_handles[idx].printer_idx >= WS_MAX_PRINTERS ||
        !g_printers[g_handles[idx].printer_idx].in_use) {
        g_last_error = ERROR_INVALID_HANDLE;
        return NULL;
    }
    return &g_handles[idx];
}

static WS_JOB *ws_find_job(DWORD printer_idx, DWORD job_id) {
    DWORD i;
    if (job_id == 0) {
        return NULL;
    }
    for (i = 0; i < WS_MAX_JOBS; i++) {
        if (g_jobs[i].in_use &&
            g_jobs[i].printer_idx == printer_idx &&
            g_jobs[i].job_id == job_id) {
            return &g_jobs[i];
        }
    }
    return NULL;
}

static DWORD ws_count_printer_jobs(DWORD printer_idx) {
    DWORD i, count = 0;
    for (i = 0; i < WS_MAX_JOBS; i++) {
        if (g_jobs[i].in_use && g_jobs[i].printer_idx == printer_idx) {
            count++;
        }
    }
    return count;
}

static void ws_compact_job_positions(DWORD printer_idx) {
    DWORD count = ws_count_printer_jobs(printer_idx);
    DWORD pos;
    DWORD i;
    /* Normalize positions 1..count preserving relative position order */
    for (pos = 1; pos <= count; pos++) {
        DWORD best_idx = WS_MAX_JOBS;
        DWORD best_pos = 0xFFFFFFFFU;
        DWORD best_id = 0xFFFFFFFFU;
        for (i = 0; i < WS_MAX_JOBS; i++) {
            if (!g_jobs[i].in_use || g_jobs[i].printer_idx != printer_idx) {
                continue;
            }
            if (g_jobs[i].position < pos) {
                continue;
            }
            if (g_jobs[i].position < best_pos ||
                (g_jobs[i].position == best_pos && g_jobs[i].job_id < best_id)) {
                best_pos = g_jobs[i].position;
                best_id = g_jobs[i].job_id;
                best_idx = i;
            }
        }
        if (best_idx < WS_MAX_JOBS) {
            g_jobs[best_idx].position = pos;
        }
    }
}

static void ws_delete_job_slot(WS_JOB *job) {
    DWORD printer_idx = job->printer_idx;
    ws_memzero(job, sizeof(*job));
    ws_compact_job_positions(printer_idx);
}

/* Readable / settable job status mapping tables (localspl/job.c style) */
static const DWORD g_readable_job_status_map[] = {
    JOB_STATUS_PAUSED,            JOB_STATUS_PAUSED,
    JOB_STATUS_ERROR,             JOB_STATUS_ERROR,
    JOB_STATUS_DELETING,          JOB_STATUS_DELETING,
    JOB_STATUS_SPOOLING,          JOB_STATUS_SPOOLING,
    JOB_STATUS_PRINTING,          JOB_STATUS_PRINTING,
    JOB_STATUS_OFFLINE,           JOB_STATUS_OFFLINE,
    JOB_STATUS_PAPEROUT,          JOB_STATUS_PAPEROUT,
    JOB_STATUS_PRINTED,           JOB_STATUS_PRINTED,
    JOB_STATUS_DELETED,           JOB_STATUS_DELETED,
    JOB_STATUS_BLOCKED_DEVQ,      JOB_STATUS_BLOCKED_DEVQ,
    JOB_STATUS_USER_INTERVENTION, JOB_STATUS_USER_INTERVENTION,
    JOB_STATUS_RESTART,           JOB_STATUS_RESTART,
    JOB_STATUS_COMPLETE,          JOB_STATUS_COMPLETE,
    0U, 0U
};

static const DWORD g_settable_job_status_map[] = {
    JOB_STATUS_PAUSED,            JOB_STATUS_PAUSED,
    JOB_STATUS_ERROR,             JOB_STATUS_ERROR,
    JOB_STATUS_OFFLINE,           JOB_STATUS_OFFLINE,
    JOB_STATUS_PAPEROUT,          JOB_STATUS_PAPEROUT,
    JOB_STATUS_PRINTED,           JOB_STATUS_PRINTED,
    JOB_STATUS_DELETED,           JOB_STATUS_DELETED,
    JOB_STATUS_BLOCKED_DEVQ,      JOB_STATUS_BLOCKED_DEVQ,
    JOB_STATUS_USER_INTERVENTION, JOB_STATUS_USER_INTERVENTION,
    JOB_STATUS_COMPLETE,          JOB_STATUS_COMPLETE,
    0U, 0U
};

static const char *const g_valid_datatypes[] = {
    "RAW",
    "RAW [FF appended]",
    "RAW [FF auto]",
    "TEXT",
    "EMF",
    "NT EMF 1.003",
    "NT EMF 1.006",
    "NT EMF 1.008",
    "XPS_PASS",
    NULL
};

/* ---- Public exports: lifecycle & scratch buffers ---- */

WASM_EXPORT void winspool_reset(void) {
    ws_memzero(g_printers, sizeof(g_printers));
    ws_memzero(g_handles, sizeof(g_handles));
    ws_memzero(g_jobs, sizeof(g_jobs));
    ws_memzero(g_spool_buf, sizeof(g_spool_buf));
    ws_memzero(g_scratch, sizeof(g_scratch));
    g_last_error = ERROR_SUCCESS;
    g_default_printer_idx = WS_MAX_PRINTERS;
    g_next_job_id = 1U;
    g_next_printer_id = 1U;
    g_tick = 1U;
    g_spool_written = 0U;
    g_initialized = 1U;
}

static void ws_ensure_init(void) {
    if (!g_initialized) {
        winspool_reset();
    }
}

WASM_EXPORT DWORD winspool_get_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD winspool_get_scratch_size(void) {
    return WS_SCRATCH_SIZE;
}

WASM_EXPORT DWORD winspool_get_spool_buf_ptr(void) {
    return (DWORD)(uintptr_t)g_spool_buf;
}

WASM_EXPORT DWORD winspool_get_spool_buf_size(void) {
    return WS_SPOOL_BUF_SIZE;
}

WASM_EXPORT DWORD winspool_get_spool_written(void) {
    return g_spool_written;
}

WASM_EXPORT DWORD winspool_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void winspool_set_last_error(DWORD err) {
    g_last_error = err;
}

/* ---- Public exports: validation helpers ---- */

WASM_EXPORT BOOL winspool_validate_priority(DWORD priority) {
    return (priority >= MIN_PRIORITY && priority <= MAX_PRIORITY) ? TRUE : FALSE;
}

WASM_EXPORT BOOL winspool_validate_datatype_a(const BYTE *datatype) {
    DWORD i;
    if (!datatype || datatype[0] == 0) {
        return FALSE;
    }
    for (i = 0; g_valid_datatypes[i] != NULL; i++) {
        if (ws_stricmp_a(datatype, (const BYTE *)g_valid_datatypes[i]) == 0) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT DWORD winspool_map_job_status(DWORD map_type, DWORD source_status) {
    const DWORD *p = (map_type == MAP_READABLE)
                         ? g_readable_job_status_map
                         : g_settable_job_status_map;
    DWORD target = 0;
    while (p[0] != 0) {
        if ((source_status & p[0]) != 0) {
            target |= p[1];
        }
        p += 2;
    }
    return target;
}

/* ---- Public exports: printer registry ---- */

WASM_EXPORT DWORD winspool_add_printer(const BYTE *name,
                                       const BYTE *driver,
                                       const BYTE *port,
                                       const BYTE *comment,
                                       DWORD attributes,
                                       DWORD priority) {
    DWORD i;
    DWORD free_slot = WS_MAX_PRINTERS;
    ws_ensure_init();

    if (!name || name[0] == 0 || ws_strlen_a(name) >= WS_MAX_NAME) {
        g_last_error = ERROR_INVALID_PRINTER_NAME;
        return 0;
    }
    if (priority == NO_PRIORITY) {
        priority = DEF_PRIORITY;
    } else if (!winspool_validate_priority(priority)) {
        g_last_error = ERROR_INVALID_PRIORITY;
        return 0;
    }
    if (ws_find_printer_by_name(name) < WS_MAX_PRINTERS) {
        g_last_error = ERROR_PRINTER_ALREADY_EXISTS;
        return 0;
    }
    for (i = 0; i < WS_MAX_PRINTERS; i++) {
        if (!g_printers[i].in_use) {
            free_slot = i;
            break;
        }
    }
    if (free_slot >= WS_MAX_PRINTERS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0;
    }

    ws_memzero(&g_printers[free_slot], sizeof(WS_PRINTER));
    g_printers[free_slot].in_use = 1U;
    g_printers[free_slot].signature = WS_PRINTER_SIG;
    g_printers[free_slot].id = g_next_printer_id++;
    g_printers[free_slot].attributes = attributes ? attributes : PRINTER_ATTRIBUTE_LOCAL;
    g_printers[free_slot].status = 0U;
    g_printers[free_slot].priority = priority;
    ws_strlcpy_a(g_printers[free_slot].name, name, WS_MAX_NAME);
    ws_strlcpy_a(g_printers[free_slot].driver,
                 driver ? driver : (const BYTE *)"Generic / Text Only",
                 WS_MAX_DRIVER);
    ws_strlcpy_a(g_printers[free_slot].port,
                 port ? port : (const BYTE *)"LPT1:",
                 WS_MAX_PORT);
    if (comment) {
        ws_strlcpy_a(g_printers[free_slot].comment, comment, WS_MAX_COMMENT);
    }

    /* If marked default or if this is the first printer with no default yet */
    if ((attributes & PRINTER_ATTRIBUTE_DEFAULT) != 0 ||
        g_default_printer_idx >= WS_MAX_PRINTERS) {
        if (g_default_printer_idx < WS_MAX_PRINTERS &&
            g_printers[g_default_printer_idx].in_use) {
            g_printers[g_default_printer_idx].attributes &= ~PRINTER_ATTRIBUTE_DEFAULT;
        }
        g_default_printer_idx = free_slot;
        g_printers[free_slot].attributes |= PRINTER_ATTRIBUTE_DEFAULT;
    }

    g_last_error = ERROR_SUCCESS;
    return g_printers[free_slot].id;
}

WASM_EXPORT DWORD winspool_seed_defaults(void) {
    DWORD c = 0;
    ws_ensure_init();
    if (winspool_add_printer((const BYTE *)"Microsoft Print to PDF",
                             (const BYTE *)"Microsoft Print To PDF",
                             (const BYTE *)"PORTPROMPT:",
                             (const BYTE *)"Default local PDF printer",
                             PRINTER_ATTRIBUTE_LOCAL | PRINTER_ATTRIBUTE_DEFAULT,
                             DEF_PRIORITY) != 0) {
        c++;
    }
    if (winspool_add_printer((const BYTE *)"Generic / Text Only",
                             (const BYTE *)"Generic / Text Only",
                             (const BYTE *)"LPT1:",
                             (const BYTE *)"Local text printer",
                             PRINTER_ATTRIBUTE_LOCAL | PRINTER_ATTRIBUTE_SHARED,
                             DEF_PRIORITY) != 0) {
        c++;
    }
    return c;
}

WASM_EXPORT DWORD winspool_get_printer_count(void) {
    DWORD i, count = 0;
    ws_ensure_init();
    for (i = 0; i < WS_MAX_PRINTERS; i++) {
        if (g_printers[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD winspool_enum_printers(DWORD flags, DWORD *out_ids, DWORD max_ids) {
    DWORD i, written = 0;
    ws_ensure_init();
    for (i = 0; i < WS_MAX_PRINTERS; i++) {
        DWORD attr;
        BOOL match = FALSE;
        if (!g_printers[i].in_use) {
            continue;
        }
        attr = g_printers[i].attributes;
        if (flags == 0) {
            match = TRUE;
        } else {
            if ((flags & PRINTER_ENUM_DEFAULT) != 0 &&
                (i == g_default_printer_idx || (attr & PRINTER_ATTRIBUTE_DEFAULT) != 0)) {
                match = TRUE;
            }
            if ((flags & PRINTER_ENUM_LOCAL) != 0 &&
                (attr & PRINTER_ATTRIBUTE_LOCAL) != 0) {
                match = TRUE;
            }
            if ((flags & PRINTER_ENUM_SHARED) != 0 &&
                (attr & PRINTER_ATTRIBUTE_SHARED) != 0) {
                match = TRUE;
            }
            if ((flags & (PRINTER_ENUM_NETWORK | PRINTER_ENUM_CONNECTIONS | PRINTER_ENUM_REMOTE)) != 0 &&
                (attr & PRINTER_ATTRIBUTE_NETWORK) != 0) {
                match = TRUE;
            }
        }
        if (match) {
            if (out_ids && written < max_ids) {
                out_ids[written] = g_printers[i].id;
            }
            written++;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return written;
}

WASM_EXPORT BOOL winspool_get_printer_info(DWORD printer_id,
                                           BYTE *out_name, DWORD name_cap,
                                           BYTE *out_driver, DWORD driver_cap,
                                           BYTE *out_port, DWORD port_cap,
                                           DWORD *out_meta4) {
    DWORD i;
    ws_ensure_init();
    for (i = 0; i < WS_MAX_PRINTERS; i++) {
        if (g_printers[i].in_use && g_printers[i].id == printer_id) {
            if (out_name && name_cap > 0) {
                ws_strlcpy_a(out_name, g_printers[i].name, name_cap);
            }
            if (out_driver && driver_cap > 0) {
                ws_strlcpy_a(out_driver, g_printers[i].driver, driver_cap);
            }
            if (out_port && port_cap > 0) {
                ws_strlcpy_a(out_port, g_printers[i].port, port_cap);
            }
            if (out_meta4) {
                out_meta4[0] = g_printers[i].attributes;
                out_meta4[1] = g_printers[i].status;
                out_meta4[2] = g_printers[i].priority;
                out_meta4[3] = ws_count_printer_jobs(i);
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_INVALID_PRINTER_NAME;
    return FALSE;
}

/* ---- Public exports: default printer (spoolss/client/defprn.c) ---- */

WASM_EXPORT BOOL winspool_get_default_printer_a(BYTE *buffer, DWORD *pcch_buffer) {
    DWORD need;
    const BYTE *name;
    ws_ensure_init();
    if (!pcch_buffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (g_default_printer_idx >= WS_MAX_PRINTERS ||
        !g_printers[g_default_printer_idx].in_use) {
        g_last_error = ERROR_FILE_NOT_FOUND;
        return FALSE;
    }
    name = g_printers[g_default_printer_idx].name;
    need = (DWORD)ws_strlen_a(name) + 1U;
    if (!buffer || *pcch_buffer < need) {
        *pcch_buffer = need;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    ws_strlcpy_a(buffer, name, *pcch_buffer);
    *pcch_buffer = need;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_get_default_printer_w(WCHAR *buffer, DWORD *pcch_buffer) {
    DWORD need;
    const BYTE *name;
    ws_ensure_init();
    if (!pcch_buffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (g_default_printer_idx >= WS_MAX_PRINTERS ||
        !g_printers[g_default_printer_idx].in_use) {
        g_last_error = ERROR_FILE_NOT_FOUND;
        return FALSE;
    }
    name = g_printers[g_default_printer_idx].name;
    need = (DWORD)ws_strlen_a(name) + 1U;
    if (!buffer || *pcch_buffer < need) {
        *pcch_buffer = need;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    ws_a_to_w(buffer, name, *pcch_buffer);
    *pcch_buffer = need;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_default_printer_a(const BYTE *name) {
    DWORD idx;
    ws_ensure_init();
    if (!name || name[0] == 0) {
        if (g_default_printer_idx < WS_MAX_PRINTERS &&
            g_printers[g_default_printer_idx].in_use) {
            g_printers[g_default_printer_idx].attributes &= ~PRINTER_ATTRIBUTE_DEFAULT;
        }
        g_default_printer_idx = WS_MAX_PRINTERS;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    idx = ws_find_printer_by_name(name);
    if (idx >= WS_MAX_PRINTERS) {
        g_last_error = ERROR_INVALID_PRINTER_NAME;
        return FALSE;
    }
    if (g_default_printer_idx < WS_MAX_PRINTERS &&
        g_printers[g_default_printer_idx].in_use) {
        g_printers[g_default_printer_idx].attributes &= ~PRINTER_ATTRIBUTE_DEFAULT;
    }
    g_default_printer_idx = idx;
    g_printers[idx].attributes |= PRINTER_ATTRIBUTE_DEFAULT;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_default_printer_w(const WCHAR *name_w) {
    BYTE tmp[WS_MAX_NAME];
    if (!name_w) {
        return winspool_set_default_printer_a(NULL);
    }
    if (ws_strlen_w(name_w) >= WS_MAX_NAME) {
        g_last_error = ERROR_INVALID_PRINTER_NAME;
        return FALSE;
    }
    ws_w_to_a(tmp, name_w, WS_MAX_NAME);
    return winspool_set_default_printer_a(tmp);
}

WASM_EXPORT BOOL winspool_is_printer_default_a(const BYTE *name) {
    ws_ensure_init();
    if (g_default_printer_idx >= WS_MAX_PRINTERS ||
        !g_printers[g_default_printer_idx].in_use) {
        g_last_error = ERROR_FILE_NOT_FOUND;
        return FALSE;
    }
    if (!name || name[0] == 0) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = ERROR_SUCCESS;
    return (ws_stricmp_a(g_printers[g_default_printer_idx].name, name) == 0)
               ? TRUE
               : FALSE;
}

/* ---- Public exports: open/close/control printer (openprn.c) ---- */

WASM_EXPORT DWORD winspool_open_printer_a(const BYTE *name, DWORD desired_access) {
    DWORD p_idx;
    DWORD i;
    ws_ensure_init();

    if (!name || name[0] == 0) {
        /* NULL opens the default printer if present */
        p_idx = g_default_printer_idx;
    } else {
        p_idx = ws_find_printer_by_name(name);
    }
    if (p_idx >= WS_MAX_PRINTERS || !g_printers[p_idx].in_use) {
        g_last_error = ERROR_INVALID_PRINTER_NAME;
        return 0;
    }
    for (i = 0; i < WS_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            ws_memzero(&g_handles[i], sizeof(WS_HANDLE));
            g_handles[i].in_use = 1U;
            g_handles[i].signature = WS_HANDLE_SIG;
            g_handles[i].printer_idx = p_idx;
            g_handles[i].desired_access = desired_access ? desired_access : PRINTER_ACCESS_USE;
            g_handles[i].doc_state = DOC_STATE_IDLE;
            g_last_error = ERROR_SUCCESS;
            return i + 1U;
        }
    }
    g_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0;
}

WASM_EXPORT DWORD winspool_open_printer_w(const WCHAR *name_w, DWORD desired_access) {
    BYTE tmp[WS_MAX_NAME];
    if (!name_w) {
        return winspool_open_printer_a(NULL, desired_access);
    }
    if (ws_strlen_w(name_w) >= WS_MAX_NAME) {
        g_last_error = ERROR_INVALID_PRINTER_NAME;
        return 0;
    }
    ws_w_to_a(tmp, name_w, WS_MAX_NAME);
    return winspool_open_printer_a(tmp, desired_access);
}

WASM_EXPORT BOOL winspool_abort_printer(DWORD handle);

WASM_EXPORT BOOL winspool_close_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    if (!h) {
        return FALSE;
    }
    if (h->doc_state != DOC_STATE_IDLE) {
        winspool_abort_printer(handle);
    }
    ws_memzero(h, sizeof(*h));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_printer_control(DWORD handle, DWORD command) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_PRINTER *p;
    DWORD i;
    if (!h) {
        return FALSE;
    }
    p = &g_printers[h->printer_idx];
    switch (command) {
    case PRINTER_CONTROL_PAUSE:
        p->status |= PRINTER_STATUS_PAUSED;
        break;
    case PRINTER_CONTROL_RESUME:
        p->status &= ~PRINTER_STATUS_PAUSED;
        break;
    case PRINTER_CONTROL_PURGE:
        for (i = 0; i < WS_MAX_JOBS; i++) {
            if (g_jobs[i].in_use && g_jobs[i].printer_idx == h->printer_idx) {
                ws_memzero(&g_jobs[i], sizeof(WS_JOB));
            }
        }
        p->status &= ~PRINTER_STATUS_PRINTING;
        break;
    default:
        g_last_error = ERROR_INVALID_PRINTER_COMMAND;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD winspool_get_printer_status(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    if (!h) {
        return 0xFFFFFFFFU;
    }
    g_last_error = ERROR_SUCCESS;
    return g_printers[h->printer_idx].status;
}

WASM_EXPORT BOOL winspool_delete_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    DWORD p_idx;
    if (!h) {
        return FALSE;
    }
    p_idx = h->printer_idx;
    if (ws_count_printer_jobs(p_idx) > 0) {
        g_printers[p_idx].status |= PRINTER_STATUS_PENDING_DELETION;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (g_default_printer_idx == p_idx) {
        g_default_printer_idx = WS_MAX_PRINTERS;
    }
    ws_memzero(&g_printers[p_idx], sizeof(WS_PRINTER));
    ws_memzero(h, sizeof(WS_HANDLE));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Public exports: document / page state machine (spooler.c) ---- */

WASM_EXPORT DWORD winspool_get_handle_state(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    if (!h) {
        return 0xFFFFFFFFU;
    }
    g_last_error = ERROR_SUCCESS;
    return h->doc_state;
}

WASM_EXPORT DWORD winspool_get_handle_job(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    if (!h) {
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    return h->active_job_id;
}

WASM_EXPORT DWORD winspool_start_doc_printer_a(DWORD handle,
                                               const BYTE *doc_name,
                                               const BYTE *datatype) {
    WS_HANDLE *h = ws_validate_handle(handle);
    const BYTE *dt;
    DWORD i;
    DWORD slot = WS_MAX_JOBS;
    WS_JOB *job;
    if (!h) {
        return 0;
    }
    if (h->doc_state != DOC_STATE_IDLE) {
        g_last_error = ERROR_INVALID_PRINTER_STATE;
        return 0;
    }
    if ((g_printers[h->printer_idx].status & PRINTER_STATUS_PENDING_DELETION) != 0) {
        g_last_error = ERROR_INVALID_PRINTER_STATE;
        return 0;
    }
    dt = (datatype && datatype[0] != 0) ? datatype : (const BYTE *)"RAW";
    if (!winspool_validate_datatype_a(dt)) {
        g_last_error = ERROR_INVALID_DATATYPE;
        return 0;
    }
    for (i = 0; i < WS_MAX_JOBS; i++) {
        if (!g_jobs[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot >= WS_MAX_JOBS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0;
    }

    job = &g_jobs[slot];
    ws_memzero(job, sizeof(*job));
    job->in_use = 1U;
    job->job_id = g_next_job_id++;
    job->printer_idx = h->printer_idx;
    job->status = JOB_STATUS_SPOOLING;
    if ((g_printers[h->printer_idx].status & PRINTER_STATUS_PAUSED) != 0) {
        job->status |= JOB_STATUS_PAUSED;
    }
    job->priority = g_printers[h->printer_idx].priority;
    job->position = ws_count_printer_jobs(h->printer_idx); /* already includes this job */
    job->submitted_tick = g_tick++;
    ws_strlcpy_a(job->doc_name,
                 (doc_name && doc_name[0] != 0) ? doc_name : (const BYTE *)"Local Downlevel Document",
                 WS_MAX_DOCNAME);
    ws_strlcpy_a(job->datatype, dt, WS_MAX_DATATYPE);

    h->doc_state = DOC_STATE_IN_DOC;
    h->active_job_id = job->job_id;
    h->pages_started = 0U;
    h->pages_ended = 0U;
    h->bytes_written = 0U;

    g_last_error = ERROR_SUCCESS;
    return job->job_id;
}

WASM_EXPORT BOOL winspool_start_page_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    if (h->doc_state != DOC_STATE_IN_DOC) {
        g_last_error = (h->doc_state == DOC_STATE_IDLE)
                           ? ERROR_SPL_NO_STARTDOC
                           : ERROR_INVALID_PRINTER_STATE;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, h->active_job_id);
    if (!job || (job->status & (JOB_STATUS_DELETING | JOB_STATUS_DELETED)) != 0) {
        g_last_error = ERROR_PRINT_CANCELLED;
        return FALSE;
    }
    h->doc_state = DOC_STATE_IN_PAGE;
    h->pages_started++;
    job->total_pages = h->pages_started;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_write_printer(DWORD handle,
                                        const BYTE *buf,
                                        DWORD cb_buf,
                                        DWORD *pcb_written) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    DWORD i;
    if (!h) {
        return FALSE;
    }
    if (h->doc_state == DOC_STATE_IDLE) {
        g_last_error = ERROR_SPL_NO_STARTDOC;
        return FALSE;
    }
    if (!buf && cb_buf > 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, h->active_job_id);
    if (!job || (job->status & (JOB_STATUS_DELETING | JOB_STATUS_DELETED)) != 0) {
        g_last_error = ERROR_PRINT_CANCELLED;
        return FALSE;
    }
    for (i = 0; i < cb_buf; i++) {
        g_spool_buf[(g_spool_written + i) % WS_SPOOL_BUF_SIZE] = buf[i];
    }
    g_spool_written += cb_buf;
    h->bytes_written += cb_buf;
    job->size += cb_buf;
    if (pcb_written) {
        *pcb_written = cb_buf;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_end_page_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    if (h->doc_state != DOC_STATE_IN_PAGE) {
        g_last_error = (h->doc_state == DOC_STATE_IDLE)
                           ? ERROR_SPL_NO_STARTDOC
                           : ERROR_INVALID_PRINTER_STATE;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, h->active_job_id);
    if (!job || (job->status & (JOB_STATUS_DELETING | JOB_STATUS_DELETED)) != 0) {
        g_last_error = ERROR_PRINT_CANCELLED;
        return FALSE;
    }
    h->doc_state = DOC_STATE_IN_DOC;
    h->pages_ended++;
    job->pages_printed = h->pages_ended;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_end_doc_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    if (h->doc_state == DOC_STATE_IDLE) {
        g_last_error = ERROR_SPL_NO_STARTDOC;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, h->active_job_id);
    if (h->doc_state == DOC_STATE_IN_PAGE) {
        h->pages_ended++;
        if (job) {
            job->pages_printed = h->pages_ended;
        }
    }
    if (job) {
        if ((job->status & (JOB_STATUS_DELETING | JOB_STATUS_DELETED)) != 0) {
            ws_delete_job_slot(job);
        } else {
            job->status &= ~JOB_STATUS_SPOOLING;
            if ((job->status & JOB_STATUS_PAUSED) == 0 &&
                (g_printers[h->printer_idx].status & PRINTER_STATUS_PAUSED) == 0) {
                job->status |= JOB_STATUS_COMPLETE;
            }
        }
    }
    h->doc_state = DOC_STATE_IDLE;
    h->active_job_id = 0U;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_abort_printer(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    if (h->doc_state == DOC_STATE_IDLE) {
        g_last_error = ERROR_SPL_NO_STARTDOC;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, h->active_job_id);
    if (job) {
        job->status |= (JOB_STATUS_DELETING | JOB_STATUS_DELETED);
        ws_delete_job_slot(job);
    }
    h->doc_state = DOC_STATE_IDLE;
    h->active_job_id = 0U;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Public exports: job queue (localspl/job.c) ---- */

WASM_EXPORT DWORD winspool_get_job_count(DWORD handle) {
    WS_HANDLE *h = ws_validate_handle(handle);
    if (!h) {
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    return ws_count_printer_jobs(h->printer_idx);
}

WASM_EXPORT DWORD winspool_enum_jobs(DWORD handle,
                                     DWORD first_job,
                                     DWORD no_jobs,
                                     DWORD *out_ids,
                                     DWORD max_ids) {
    WS_HANDLE *h = ws_validate_handle(handle);
    DWORD total;
    DWORD pos;
    DWORD end_pos;
    DWORD written = 0;
    DWORD i;
    if (!h) {
        return 0;
    }
    total = ws_count_printer_jobs(h->printer_idx);
    if (first_job >= total || no_jobs == 0) {
        g_last_error = ERROR_SUCCESS;
        return 0;
    }
    end_pos = first_job + no_jobs;
    if (end_pos > total || end_pos < first_job) {
        end_pos = total;
    }
    for (pos = first_job + 1U; pos <= end_pos; pos++) {
        for (i = 0; i < WS_MAX_JOBS; i++) {
            if (g_jobs[i].in_use &&
                g_jobs[i].printer_idx == h->printer_idx &&
                g_jobs[i].position == pos) {
                if (out_ids && written < max_ids) {
                    out_ids[written] = g_jobs[i].job_id;
                }
                written++;
                break;
            }
        }
    }
    g_last_error = ERROR_SUCCESS;
    return written;
}

WASM_EXPORT BOOL winspool_get_job(DWORD handle,
                                  DWORD job_id,
                                  DWORD *out_meta8,
                                  BYTE *out_doc_name, DWORD doc_cap,
                                  BYTE *out_datatype, DWORD dt_cap) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, job_id);
    if (!job) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (out_meta8) {
        out_meta8[0] = job->job_id;
        out_meta8[1] = g_printers[job->printer_idx].id;
        out_meta8[2] = winspool_map_job_status(MAP_READABLE, job->status);
        out_meta8[3] = job->priority;
        out_meta8[4] = job->position;
        out_meta8[5] = job->total_pages;
        out_meta8[6] = job->pages_printed;
        out_meta8[7] = job->size;
    }
    if (out_doc_name && doc_cap > 0) {
        ws_strlcpy_a(out_doc_name, job->doc_name, doc_cap);
    }
    if (out_datatype && dt_cap > 0) {
        ws_strlcpy_a(out_datatype, job->datatype, dt_cap);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_job_command(DWORD handle, DWORD job_id, DWORD command) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, job_id);
    if (!job) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    switch (command) {
    case JOB_CONTROL_PAUSE:
        job->status |= JOB_STATUS_PAUSED;
        break;
    case JOB_CONTROL_RESUME:
        job->status &= ~JOB_STATUS_PAUSED;
        break;
    case JOB_CONTROL_RESTART:
        job->status &= ~(JOB_STATUS_PAUSED | JOB_STATUS_COMPLETE | JOB_STATUS_PRINTED);
        job->status |= JOB_STATUS_RESTART;
        job->pages_printed = 0U;
        break;
    case JOB_CONTROL_CANCEL:
        job->status |= JOB_STATUS_DELETING;
        if ((job->status & JOB_STATUS_SPOOLING) == 0 &&
            (job->status & JOB_STATUS_PRINTING) == 0) {
            ws_delete_job_slot(job);
        }
        break;
    case JOB_CONTROL_DELETE:
        ws_delete_job_slot(job);
        break;
    case JOB_CONTROL_SENT_TO_PRINTER:
        job->status &= ~JOB_STATUS_SPOOLING;
        job->status |= JOB_STATUS_PRINTING;
        break;
    case JOB_CONTROL_LAST_PAGE_EJECTED:
        job->status &= ~JOB_STATUS_PRINTING;
        job->status |= JOB_STATUS_PRINTED;
        break;
    default:
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_job_priority(DWORD handle, DWORD job_id, DWORD priority) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    if (!h) {
        return FALSE;
    }
    if (!winspool_validate_priority(priority)) {
        g_last_error = ERROR_INVALID_PRIORITY;
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, job_id);
    if (!job) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    job->priority = priority;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_set_job_position(DWORD handle, DWORD job_id, DWORD new_pos) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_JOB *job;
    DWORD total;
    DWORD old_pos;
    DWORD i;
    if (!h) {
        return FALSE;
    }
    job = ws_find_job(h->printer_idx, job_id);
    if (!job) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    total = ws_count_printer_jobs(h->printer_idx);
    if (new_pos < 1U) {
        new_pos = 1U;
    }
    if (new_pos > total) {
        new_pos = total;
    }
    old_pos = job->position;
    if (new_pos != old_pos) {
        for (i = 0; i < WS_MAX_JOBS; i++) {
            if (!g_jobs[i].in_use ||
                g_jobs[i].printer_idx != h->printer_idx ||
                g_jobs[i].job_id == job_id) {
                continue;
            }
            if (new_pos < old_pos) {
                if (g_jobs[i].position >= new_pos && g_jobs[i].position < old_pos) {
                    g_jobs[i].position++;
                }
            } else {
                if (g_jobs[i].position > old_pos && g_jobs[i].position <= new_pos) {
                    g_jobs[i].position--;
                }
            }
        }
        job->position = new_pos;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Public exports: DEVMODEA/W validation & per-user pool (devmode.c) ---- */

WASM_EXPORT DWORD winspool_devmode_size_a(void) {
    return (DWORD)sizeof(WS_DEVMODEA);
}

WASM_EXPORT DWORD winspool_devmode_size_w(void) {
    return (DWORD)sizeof(WS_DEVMODEW);
}

WASM_EXPORT BOOL winspool_init_devmode_a(BYTE *dm_bytes,
                                         DWORD buf_bytes,
                                         const BYTE *device_name) {
    WS_DEVMODEA *dm;
    if (!dm_bytes || buf_bytes < DM_DEVMODEA_SIZE_401) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    dm = (WS_DEVMODEA *)dm_bytes;
    ws_memzero(dm, sizeof(*dm));
    if (device_name) {
        ws_strlcpy_a(dm->dmDeviceName, device_name, CCHDEVICENAME);
    }
    dm->dmSpecVersion = (WORD)DM_SPECVERSION_401;
    dm->dmDriverVersion = 0x0501U;
    dm->dmSize = (WORD)DM_DEVMODEA_SIZE_401;
    dm->dmDriverExtra = 0;
    dm->dmFields = DM_ORIENTATION | DM_PAPERSIZE | DM_COPIES |
                   DM_PRINTQUALITY | DM_YRESOLUTION | DM_COLOR |
                   DM_DUPLEX | DM_COLLATE;
    dm->u1.prn.dmOrientation = DMORIENT_PORTRAIT;
    dm->u1.prn.dmPaperSize = DMPAPER_LETTER;
    dm->u1.prn.dmScale = 100;
    dm->u1.prn.dmCopies = 1;
    dm->u1.prn.dmPrintQuality = 600;
    dm->dmYResolution = 600;
    dm->dmColor = DMCOLOR_COLOR;
    dm->dmDuplex = DMDUP_SIMPLEX;
    dm->dmCollate = DMCOLLATE_FALSE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_init_devmode_w(BYTE *dm_bytes,
                                         DWORD buf_bytes,
                                         const WCHAR *device_name_w) {
    WS_DEVMODEW *dm;
    if (!dm_bytes || buf_bytes < DM_DEVMODEW_SIZE_401) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    dm = (WS_DEVMODEW *)dm_bytes;
    ws_memzero(dm, sizeof(*dm));
    if (device_name_w) {
        DWORD i = 0;
        while (i + 1U < CCHDEVICENAME && device_name_w[i] != 0) {
            dm->dmDeviceName[i] = device_name_w[i];
            i++;
        }
        dm->dmDeviceName[i] = 0;
    }
    dm->dmSpecVersion = (WORD)DM_SPECVERSION_401;
    dm->dmDriverVersion = 0x0501U;
    dm->dmSize = (WORD)DM_DEVMODEW_SIZE_401;
    dm->dmDriverExtra = 0;
    dm->dmFields = DM_ORIENTATION | DM_PAPERSIZE | DM_COPIES |
                   DM_PRINTQUALITY | DM_YRESOLUTION | DM_COLOR |
                   DM_DUPLEX | DM_COLLATE;
    dm->u1.prn.dmOrientation = DMORIENT_PORTRAIT;
    dm->u1.prn.dmPaperSize = DMPAPER_LETTER;
    dm->u1.prn.dmScale = 100;
    dm->u1.prn.dmCopies = 1;
    dm->u1.prn.dmPrintQuality = 600;
    dm->dmYResolution = 600;
    dm->dmColor = DMCOLOR_COLOR;
    dm->dmDuplex = DMDUP_SIMPLEX;
    dm->dmCollate = DMCOLLATE_FALSE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL ws_validate_dm_fields(DWORD fields,
                                  SHORT orientation,
                                  SHORT paper_size,
                                  SHORT paper_len,
                                  SHORT paper_wid,
                                  SHORT scale,
                                  SHORT copies,
                                  SHORT color,
                                  SHORT duplex,
                                  SHORT yres,
                                  SHORT collate,
                                  DWORD nup) {
    if ((fields & DM_ORIENTATION) != 0) {
        if (orientation != DMORIENT_PORTRAIT && orientation != DMORIENT_LANDSCAPE) {
            return FALSE;
        }
    }
    if ((fields & DM_PAPERSIZE) != 0) {
        if (!((paper_size >= DMPAPER_LETTER && paper_size <= DMPAPER_LAST_STD) ||
              paper_size == DMPAPER_USER)) {
            return FALSE;
        }
    }
    if ((fields & DM_PAPERLENGTH) != 0 && paper_len <= 0) {
        return FALSE;
    }
    if ((fields & DM_PAPERWIDTH) != 0 && paper_wid <= 0) {
        return FALSE;
    }
    if ((fields & DM_SCALE) != 0 && (scale < 1 || scale > 1000)) {
        return FALSE;
    }
    if ((fields & DM_COPIES) != 0 && (copies < 1 || copies > 9999)) {
        return FALSE;
    }
    if ((fields & DM_COLOR) != 0 &&
        color != DMCOLOR_MONOCHROME && color != DMCOLOR_COLOR) {
        return FALSE;
    }
    if ((fields & DM_DUPLEX) != 0 &&
        (duplex < DMDUP_SIMPLEX || duplex > DMDUP_HORIZONTAL)) {
        return FALSE;
    }
    if ((fields & DM_YRESOLUTION) != 0 && yres <= 0) {
        return FALSE;
    }
    if ((fields & DM_COLLATE) != 0 &&
        collate != DMCOLLATE_FALSE && collate != DMCOLLATE_TRUE) {
        return FALSE;
    }
    if ((fields & DM_NUP) != 0 && (nup != 1U && nup != 2U)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL winspool_validate_devmode_a(const BYTE *dm_bytes, DWORD buf_bytes) {
    const WS_DEVMODEA *dm;
    DWORD total;
    if (!dm_bytes || buf_bytes < DM_DEVMODEA_SIZE_320) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    dm = (const WS_DEVMODEA *)dm_bytes;
    if (dm->dmSpecVersion != DM_SPECVERSION_320 &&
        dm->dmSpecVersion != DM_SPECVERSION_400 &&
        dm->dmSpecVersion != DM_SPECVERSION_401) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dm->dmSize < DM_DEVMODEA_SIZE_320) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    total = (DWORD)dm->dmSize + (DWORD)dm->dmDriverExtra;
    if (total < dm->dmSize || total > buf_bytes) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!ws_has_nul_a(dm->dmDeviceName, CCHDEVICENAME)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dm->dmFields & DM_FORMNAME) != 0 &&
        !ws_has_nul_a(dm->dmFormName, CCHFORMNAME)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!ws_validate_dm_fields(dm->dmFields,
                               dm->u1.prn.dmOrientation,
                               dm->u1.prn.dmPaperSize,
                               dm->u1.prn.dmPaperLength,
                               dm->u1.prn.dmPaperWidth,
                               dm->u1.prn.dmScale,
                               dm->u1.prn.dmCopies,
                               dm->dmColor,
                               dm->dmDuplex,
                               dm->dmYResolution,
                               dm->dmCollate,
                               dm->u2.dmNup)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_validate_devmode_w(const BYTE *dm_bytes, DWORD buf_bytes) {
    const WS_DEVMODEW *dm;
    DWORD total;
    if (!dm_bytes || buf_bytes < DM_DEVMODEW_SIZE_320) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    dm = (const WS_DEVMODEW *)dm_bytes;
    if (dm->dmSpecVersion != DM_SPECVERSION_320 &&
        dm->dmSpecVersion != DM_SPECVERSION_400 &&
        dm->dmSpecVersion != DM_SPECVERSION_401) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dm->dmSize < DM_DEVMODEW_SIZE_320) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    total = (DWORD)dm->dmSize + (DWORD)dm->dmDriverExtra;
    if (total < dm->dmSize || total > buf_bytes) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!ws_has_nul_w(dm->dmDeviceName, CCHDEVICENAME)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dm->dmFields & DM_FORMNAME) != 0 &&
        !ws_has_nul_w(dm->dmFormName, CCHFORMNAME)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!ws_validate_dm_fields(dm->dmFields,
                               dm->u1.prn.dmOrientation,
                               dm->u1.prn.dmPaperSize,
                               dm->u1.prn.dmPaperLength,
                               dm->u1.prn.dmPaperWidth,
                               dm->u1.prn.dmScale,
                               dm->u1.prn.dmCopies,
                               dm->dmColor,
                               dm->dmDuplex,
                               dm->dmYResolution,
                               dm->dmCollate,
                               dm->u2.dmNup)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_compatible_devmode_a(const BYTE *base_bytes, const BYTE *new_bytes) {
    const WS_DEVMODEA *b = (const WS_DEVMODEA *)base_bytes;
    const WS_DEVMODEA *n = (const WS_DEVMODEA *)new_bytes;
    if (!b || !n) {
        return FALSE;
    }
    return (b->dmSize == n->dmSize &&
            b->dmDriverExtra == n->dmDriverExtra &&
            b->dmSpecVersion == n->dmSpecVersion &&
            b->dmDriverVersion == n->dmDriverVersion)
               ? TRUE
               : FALSE;
}

WASM_EXPORT BOOL winspool_compatible_devmode_w(const BYTE *base_bytes, const BYTE *new_bytes) {
    const WS_DEVMODEW *b = (const WS_DEVMODEW *)base_bytes;
    const WS_DEVMODEW *n = (const WS_DEVMODEW *)new_bytes;
    if (!b || !n) {
        return FALSE;
    }
    return (b->dmSize == n->dmSize &&
            b->dmDriverExtra == n->dmDriverExtra &&
            b->dmSpecVersion == n->dmSpecVersion &&
            b->dmDriverVersion == n->dmDriverVersion)
               ? TRUE
               : FALSE;
}

WASM_EXPORT BOOL winspool_set_devmode_per_user_a(DWORD handle,
                                                 const BYTE *dm_bytes,
                                                 DWORD buf_bytes) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_PRINTER *p;
    const WS_DEVMODEA *dm;
    DWORD total;
    if (!h) {
        return FALSE;
    }
    p = &g_printers[h->printer_idx];
    if (!dm_bytes) {
        p->per_user_dm_size = 0;
        ws_memzero(p->per_user_dm, sizeof(p->per_user_dm));
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (!winspool_validate_devmode_a(dm_bytes, buf_bytes)) {
        return FALSE;
    }
    dm = (const WS_DEVMODEA *)dm_bytes;
    total = (DWORD)dm->dmSize + (DWORD)dm->dmDriverExtra;
    if (total > WS_MAX_PERUSER_DM) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    ws_memcpy(p->per_user_dm, dm_bytes, total);
    p->per_user_dm_size = total;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL winspool_get_devmode_per_user_a(DWORD handle,
                                                 BYTE *out_bytes,
                                                 DWORD out_cap,
                                                 DWORD *out_needed) {
    WS_HANDLE *h = ws_validate_handle(handle);
    WS_PRINTER *p;
    if (!h) {
        return FALSE;
    }
    p = &g_printers[h->printer_idx];
    if (out_needed) {
        *out_needed = p->per_user_dm_size;
    }
    if (p->per_user_dm_size == 0) {
        g_last_error = ERROR_FILE_NOT_FOUND;
        return FALSE;
    }
    if (!out_bytes || out_cap < p->per_user_dm_size) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    ws_memcpy(out_bytes, p->per_user_dm, p->per_user_dm_size);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD winspool_format_printer_reg_key_a(const BYTE *src,
                                                    BYTE *dst,
                                                    DWORD dst_cap) {
    DWORD i = 0;
    if (!src || !dst || dst_cap == 0) {
        return 0;
    }
    while (i + 1U < dst_cap && src[i] != 0) {
        dst[i] = (src[i] == (BYTE)'\\') ? (BYTE)',' : src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

WASM_EXPORT DWORD winspool_format_printer_reg_key_w(const WCHAR *src,
                                                    WCHAR *dst,
                                                    DWORD dst_cch) {
    DWORD i = 0;
    if (!src || !dst || dst_cch == 0) {
        return 0;
    }
    while (i + 1U < dst_cch && src[i] != 0) {
        dst[i] = (src[i] == (WCHAR)'\\') ? (WCHAR)',' : src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}
