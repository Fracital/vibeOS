/*
 * Modern Windows wer.dll (Windows Error Reporting) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Error Reporting SDK headers:
 *       werapi.h   (WER_REPORT_TYPE, WER_FILE_TYPE, WER_DUMP_TYPE,
 *                   WER_REPORT_UI, WER_CONSENT, WER_SUBMIT_RESULT,
 *                   WER_REPORT_STORE_TYPE, WER_REPORT_INFORMATION,
 *                   WER_SUBMIT_* flags, WER_FILE_* flags, WER_DUMP_* flags,
 *                   WER_P0..WER_P9,
 *                   WerReportCreate, WerReportCloseHandle,
 *                   WerReportSetParameter, WerReportAddFile, WerReportAddDump,
 *                   WerReportSetUIOption, WerReportSubmit,
 *                   WerAddExcludedApplication, WerRemoveExcludedApplication,
 *                   WerRegisterRuntimeExceptionModule,
 *                   WerUnregisterRuntimeExceptionModule,
 *                   WerStoreOpen, WerStoreClose, WerStoreGetReportCount,
 *                   WerStoreGetFirstReportKey, WerStoreGetNextReportKey,
 *                   WerpGetEventType, WerpGetReportType, WerpGetNumSigParams,
 *                   WerpGetNumFiles, WerpGetReportFlags, WerpGetReportConsent,
 *                   WerpGetReportFinalConsent, WerpGetBucketId,
 *                   WerpGetSigParamByIndex, WerpGetFilePathByIndex,
 *                   WerpGetUIParamByIndex, WerpIsDisabled)
 *       winerror.h (S_OK, E_HANDLE, E_INVALIDARG, E_OUTOFMEMORY, E_FAIL,
 *                   HRESULT_FROM_WIN32(ERROR_NOT_FOUND,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_ALREADY_EXISTS,
 *                   ERROR_NO_MORE_ITEMS))
 *   - FIPS 180-4 Secure Hash Standard: SHA-1 (160-bit digest) for bucket
 *     signature hashing over event type, report type, and WER_P0..WER_P9.
 *   - FNV-1a 64-bit hash (offset basis 0xcbf29ce484222325, prime
 *     0x00000100000001b3) for fast bucket fingerprinting.
 *   - Repo cross-check: no prior wer.dll implementation exists in
 *     src/nt/x86hle/ (only API catalog names in win32ApiCatalog.ts).
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * Honest offline behavior: WerReportSubmit never fabricates an uploaded
 * result; valid non-excluded, non-denied reports are bucket-hashed and
 * queued in the local offline store (WerReportQueued), or fail honestly
 * when WER_SUBMIT_NO_QUEUE is requested without a network backend.
 * Plain ASCII only. All 8-bit JS-callable parameters use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / WER types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t HRESULT;
typedef uint32_t HREPORT;
typedef uint32_t HREPORTSTORE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / Win32 error codes (winerror.h) ---- */

#define S_OK                           ((HRESULT)0x00000000u)
#define E_FAIL                         ((HRESULT)0x80004005u)
#define E_HANDLE                       ((HRESULT)0x80070006u)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                   ((HRESULT)0x80070057u)
#define WER_HR_INSUFFICIENT_BUFFER     ((HRESULT)0x8007007Au)
#define WER_HR_ALREADY_EXISTS          ((HRESULT)0x800700B7u)
#define WER_HR_NO_MORE_ITEMS           ((HRESULT)0x80070103u)
#define WER_HR_NOT_FOUND               ((HRESULT)0x80070490u)

#define ERROR_SUCCESS                  0u
#define ERROR_INVALID_HANDLE           6u
#define ERROR_OUTOFMEMORY              14u
#define ERROR_INVALID_PARAMETER        87u
#define ERROR_INSUFFICIENT_BUFFER      122u
#define ERROR_ALREADY_EXISTS           183u
#define ERROR_NO_MORE_ITEMS            259u
#define ERROR_NOT_FOUND                1168u

/* ---- WER enums and flags (werapi.h) ---- */

#define WER_MAX_PARAMETERS             10u

/* WER_REPORT_TYPE */
#define WerReportNonCritical           0u
#define WerReportCritical              1u
#define WerReportApplicationCrash      2u
#define WerReportApplicationHang       3u
#define WerReportKernel                4u
#define WerReportInvalid               5u

/* WER_FILE_TYPE */
#define WerFileTypeMicrodump           1u
#define WerFileTypeMinidump            2u
#define WerFileTypeHeapdump            3u
#define WerFileTypeUserDocument        4u
#define WerFileTypeOther               5u
#define WerFileTypeTriagedump          6u
#define WerFileTypeCustomDump          7u
#define WerFileTypeAuxiliaryDump       8u
#define WerFileTypeEtlTrace            9u
#define WerFileTypeMax                 10u

/* WER_FILE_FLAGS */
#define WER_FILE_DELETE_WHEN_DONE      0x00000001u
#define WER_FILE_ANONYMOUS_DATA        0x00000002u
#define WER_FILE_COMPRESSED            0x00000004u
#define WER_FILE_VALID_FLAGS           0x00000007u

/* WER_DUMP_TYPE */
#define WerDumpTypeNone                0u
#define WerDumpTypeMicroDump           1u
#define WerDumpTypeMiniDump            2u
#define WerDumpTypeHeapDump            3u
#define WerDumpTypeTriageDump          4u
#define WerDumpTypeMax                 5u

/* WER_DUMP_FLAGS */
#define WER_DUMP_NOHEAP_ONQUEUE        0x00000001u
#define WER_DUMP_AUXILIARY             0x00000002u
#define WER_DUMP_VALID_FLAGS           0x00000003u

/* WER_REPORT_UI */
#define WerUIAdditionalDataDlgHeader   1u
#define WerUIIconFilePath              2u
#define WerUIConsentDlgHeader          3u
#define WerUIConsentDlgBody            4u
#define WerUIOnlineSolutionCheckText   5u
#define WerUIOfflineSolutionCheckText  6u
#define WerUICloseText                 7u
#define WerUICloseDlgHeader            8u
#define WerUICloseDlgBody              9u
#define WerUICloseDlgButtonText        10u
#define WerUIMax                       11u

/* WER_CONSENT */
#define WerConsentNotAsked             1u
#define WerConsentApproved             2u
#define WerConsentDenied               3u
#define WerConsentAlwaysPrompt         4u
#define WerConsentMax                  5u

/* WER_SUBMIT_FLAGS */
#define WER_SUBMIT_HONOR_RECOVERY                0x00000001u
#define WER_SUBMIT_HONOR_RESTART                 0x00000002u
#define WER_SUBMIT_QUEUE                         0x00000004u
#define WER_SUBMIT_SHOW_DEBUG                    0x00000008u
#define WER_SUBMIT_ADD_REGISTERED_DATA           0x00000010u
#define WER_SUBMIT_OUTOFPROCESS                  0x00000020u
#define WER_SUBMIT_NO_CLOSE_UI                   0x00000040u
#define WER_SUBMIT_NO_QUEUE                      0x00000080u
#define WER_SUBMIT_NO_ARCHIVE                    0x00000100u
#define WER_SUBMIT_START_MINIMIZED               0x00000200u
#define WER_SUBMIT_OUTOFPROCESS_ASYNC            0x00000400u
#define WER_SUBMIT_BYPASS_DATA_THROTTLING        0x00000800u
#define WER_SUBMIT_ARCHIVE_PARAMETERS_ONLY       0x00001000u
#define WER_SUBMIT_REPORT_MACHINE_ID             0x00002000u
#define WER_SUBMIT_BYPASS_POWER_THROTTLING       0x00004000u
#define WER_SUBMIT_BYPASS_NETWORK_COST_THROTTLING 0x00008000u
#define WER_SUBMIT_DISCARD_IF_QUEUED             0x00010000u

/* WER_SUBMIT_RESULT */
#define WerReportQueued                1u
#define WerReportUploaded              2u
#define WerReportDebug                 3u
#define WerReportFailed                4u
#define WerDisabled                    5u
#define WerReportCancelled             6u
#define WerDisabledQueue               7u
#define WerReportAsync                 8u
#define WerCustomAction                9u
#define WerThrottled                   10u
#define WerReportUploadedCab           11u
#define WerStorageLocationNotFound     12u
#define WerSubmitResultMax             13u

/* WER_REPORT_STORE_TYPE */
#define E_STORE_USER_ARCHIVE           0u
#define E_STORE_USER_QUEUE             1u
#define E_STORE_MACHINE_ARCHIVE        2u
#define E_STORE_MACHINE_QUEUE          3u
#define E_STORE_INVALID                4u

/* ---- WER_REPORT_INFORMATION ABI layout (werapi.h, ILP32) ---- */

typedef struct {
    DWORD dwSize;
    DWORD hProcess;
    WCHAR wzConsentKey[64];
    WCHAR wzFriendlyEventName[128];
    WCHAR wzApplicationName[128];
    WCHAR wzApplicationPath[260];
    WCHAR wzDescription[512];
    DWORD hwndParent;
} WER_REPORT_INFORMATION;

/* ---- Static pool bounds ---- */

#define WER_MAX_REPORTS          16u
#define WER_MAX_FILES            8u
#define WER_MAX_DUMPS            4u
#define WER_MAX_EXCLUDED         32u
#define WER_MAX_RUNTIME_MODULES  8u
#define WER_MAX_STORES           8u

#define WER_EVENT_TYPE_CAP       64u
#define WER_APP_NAME_CAP         128u
#define WER_APP_PATH_CAP         260u
#define WER_PARAM_NAME_CAP       32u
#define WER_PARAM_VAL_CAP        128u
#define WER_FILE_PATH_CAP        260u
#define WER_UI_VAL_CAP           128u
#define WER_BUCKET_KEY_CAP       64u
#define WER_SCRATCH_SIZE         4096u

#define WER_REPORT_MAGIC_BASE    0x57450001u
#define WER_STORE_MAGIC_BASE     0x57530001u

/* ---- Internal records ---- */

typedef struct {
    BOOL  used;
    WCHAR name[WER_PARAM_NAME_CAP];
    WCHAR value[WER_PARAM_VAL_CAP];
} WER_PARAM_ENTRY;

typedef struct {
    BOOL  used;
    DWORD fileType;
    DWORD fileFlags;
    WCHAR path[WER_FILE_PATH_CAP];
} WER_FILE_ENTRY;

typedef struct {
    BOOL  used;
    DWORD hProcess;
    DWORD hThread;
    DWORD dumpType;
    DWORD flags;
} WER_DUMP_ENTRY;

typedef struct {
    BOOL     active;
    BOOL     submitted;
    BOOL     queued;
    DWORD    generation;
    DWORD    reportType;
    DWORD    submitFlags;
    DWORD    requestedConsent;
    DWORD    finalConsent;
    DWORD    submitResult;
    DWORD    fileCount;
    DWORD    dumpCount;
    DWORD    paramCount;
    uint64_t bucketHash64;
    BYTE     bucketSha1[20];
    WCHAR    eventType[WER_EVENT_TYPE_CAP];
    WCHAR    appName[WER_APP_NAME_CAP];
    WCHAR    appPath[WER_APP_PATH_CAP];
    WCHAR    bucketKey[WER_BUCKET_KEY_CAP];
    WER_PARAM_ENTRY params[WER_MAX_PARAMETERS];
    WER_FILE_ENTRY  files[WER_MAX_FILES];
    WER_DUMP_ENTRY  dumps[WER_MAX_DUMPS];
    WCHAR    uiOptions[WerUIMax][WER_UI_VAL_CAP];
    BOOL     uiSet[WerUIMax];
} WER_REPORT_SLOT;

typedef struct {
    BOOL  used;
    BOOL  allUsers;
    WCHAR exeName[WER_APP_PATH_CAP];
} WER_EXCLUDED_ENTRY;

typedef struct {
    BOOL     used;
    uint32_t context;
    WCHAR    dllPath[WER_APP_PATH_CAP];
} WER_RUNTIME_MODULE;

typedef struct {
    BOOL  active;
    DWORD generation;
    DWORD storeType;
    DWORD enumIndex;
} WER_STORE_SLOT;

/* ---- Module static state ---- */

static WER_REPORT_SLOT    g_reports[WER_MAX_REPORTS];
static WER_EXCLUDED_ENTRY g_excluded[WER_MAX_EXCLUDED];
static WER_RUNTIME_MODULE g_runtimeMods[WER_MAX_RUNTIME_MODULES];
static WER_STORE_SLOT     g_stores[WER_MAX_STORES];
static BYTE               g_scratch[WER_SCRATCH_SIZE];

static DWORD g_reportGen      = 0u;
static DWORD g_storeGen       = 0u;
static DWORD g_defaultConsent = WerConsentNotAsked;
static BOOL  g_disabled       = FALSE;
static DWORD g_lastError      = ERROR_SUCCESS;

/* ---- Freestanding memory and string helpers ---- */

INTERNAL void wer_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wer_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL WCHAR wer_towlower_ascii(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ((WCHAR)'a' - (WCHAR)'A'));
    }
    return c;
}

INTERNAL size_t wer_wcslen(const WCHAR *s, size_t maxLen) {
    size_t i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (i < maxLen && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL BOOL wer_wcscpy_s(WCHAR *dst, size_t cap, const WCHAR *src) {
    size_t i = 0u;
    if (dst == NULL || cap == 0u) {
        return FALSE;
    }
    if (src == NULL) {
        dst[0] = 0u;
        return TRUE;
    }
    while (i + 1u < cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return (src[i] == 0u);
}

INTERNAL BOOL wer_wcsicmp(const WCHAR *a, const WCHAR *b) {
    size_t i = 0u;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    for (;;) {
        WCHAR ca = wer_towlower_ascii(a[i]);
        WCHAR cb = wer_towlower_ascii(b[i]);
        if (ca != cb) {
            return FALSE;
        }
        if (ca == 0u) {
            return TRUE;
        }
        i++;
    }
}

INTERNAL const WCHAR *wer_basename(const WCHAR *path) {
    const WCHAR *base = path;
    size_t i = 0u;
    if (path == NULL) {
        return NULL;
    }
    while (path[i] != 0u && i < WER_APP_PATH_CAP) {
        if (path[i] == (WCHAR)'\\' || path[i] == (WCHAR)'/') {
            base = &path[i + 1u];
        }
        i++;
    }
    return base;
}

/* ---- FNV-1a 64-bit streaming hash ---- */

#define FNV1A_64_OFFSET 0xCBF29CE484222325ULL
#define FNV1A_64_PRIME  0x00000100000001B3ULL

INTERNAL uint64_t wer_fnv1a64_update(uint64_t h, const BYTE *data, size_t len) {
    size_t i;
    for (i = 0u; i < len; i++) {
        h ^= (uint64_t)data[i];
        h *= FNV1A_64_PRIME;
    }
    return h;
}

INTERNAL uint64_t wer_fnv1a64_u32(uint64_t h, uint32_t v) {
    BYTE b[4];
    b[0] = (BYTE)(v & 0xFFu);
    b[1] = (BYTE)((v >> 8) & 0xFFu);
    b[2] = (BYTE)((v >> 16) & 0xFFu);
    b[3] = (BYTE)((v >> 24) & 0xFFu);
    return wer_fnv1a64_update(h, b, 4u);
}

INTERNAL uint64_t wer_fnv1a64_wstr(uint64_t h, const WCHAR *s, size_t maxLen) {
    size_t len = wer_wcslen(s, maxLen);
    size_t i;
    for (i = 0u; i < len; i++) {
        WCHAR c = s[i];
        BYTE b[2];
        b[0] = (BYTE)(c & 0xFFu);
        b[1] = (BYTE)((c >> 8) & 0xFFu);
        h = wer_fnv1a64_update(h, b, 2u);
    }
    /* NUL separator to prevent field boundary ambiguity. */
    {
        BYTE sep = 0xFFu;
        h = wer_fnv1a64_update(h, &sep, 1u);
    }
    return h;
}

/* ---- FIPS 180-4 SHA-1 streaming implementation ---- */

typedef struct {
    uint32_t state[5];
    uint64_t bitCount;
    BYTE     block[64];
    size_t   blockLen;
} WER_SHA1_CTX;

INTERNAL uint32_t wer_rotl32(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL void wer_sha1_transform(WER_SHA1_CTX *ctx, const BYTE block[64]) {
    uint32_t w[80];
    uint32_t a, b, c, d, e;
    size_t t;

    for (t = 0u; t < 16u; t++) {
        size_t j = t * 4u;
        w[t] = ((uint32_t)block[j] << 24)
             | ((uint32_t)block[j + 1u] << 16)
             | ((uint32_t)block[j + 2u] << 8)
             | ((uint32_t)block[j + 3u]);
    }
    for (t = 16u; t < 80u; t++) {
        w[t] = wer_rotl32(w[t - 3u] ^ w[t - 8u] ^ w[t - 14u] ^ w[t - 16u], 1u);
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];

    for (t = 0u; t < 80u; t++) {
        uint32_t f, k, tmp;
        if (t < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (t < 40u) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (t < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        tmp = wer_rotl32(a, 5u) + f + e + k + w[t];
        e = d;
        d = c;
        c = wer_rotl32(b, 30u);
        b = a;
        a = tmp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

INTERNAL void wer_sha1_init(WER_SHA1_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bitCount = 0u;
    ctx->blockLen = 0u;
}

INTERNAL void wer_sha1_update(WER_SHA1_CTX *ctx, const BYTE *data, size_t len) {
    size_t i = 0u;
    ctx->bitCount += (uint64_t)len * 8ULL;
    while (i < len) {
        size_t take = 64u - ctx->blockLen;
        if (take > len - i) {
            take = len - i;
        }
        wer_copy(&ctx->block[ctx->blockLen], &data[i], take);
        ctx->blockLen += take;
        i += take;
        if (ctx->blockLen == 64u) {
            wer_sha1_transform(ctx, ctx->block);
            ctx->blockLen = 0u;
        }
    }
}

INTERNAL void wer_sha1_u32(WER_SHA1_CTX *ctx, uint32_t v) {
    BYTE b[4];
    b[0] = (BYTE)(v & 0xFFu);
    b[1] = (BYTE)((v >> 8) & 0xFFu);
    b[2] = (BYTE)((v >> 16) & 0xFFu);
    b[3] = (BYTE)((v >> 24) & 0xFFu);
    wer_sha1_update(ctx, b, 4u);
}

INTERNAL void wer_sha1_wstr(WER_SHA1_CTX *ctx, const WCHAR *s, size_t maxLen) {
    size_t len = wer_wcslen(s, maxLen);
    size_t i;
    for (i = 0u; i < len; i++) {
        WCHAR c = s[i];
        BYTE b[2];
        b[0] = (BYTE)(c & 0xFFu);
        b[1] = (BYTE)((c >> 8) & 0xFFu);
        wer_sha1_update(ctx, b, 2u);
    }
    {
        BYTE sep = 0xFFu;
        wer_sha1_update(ctx, &sep, 1u);
    }
}

INTERNAL void wer_sha1_final(WER_SHA1_CTX *ctx, BYTE out[20]) {
    BYTE pad[64];
    size_t i;
    uint64_t bits = ctx->bitCount;

    wer_zero(pad, sizeof(pad));
    ctx->block[ctx->blockLen++] = 0x80u;
    if (ctx->blockLen > 56u) {
        while (ctx->blockLen < 64u) {
            ctx->block[ctx->blockLen++] = 0u;
        }
        wer_sha1_transform(ctx, ctx->block);
        ctx->blockLen = 0u;
    }
    while (ctx->blockLen < 56u) {
        ctx->block[ctx->blockLen++] = 0u;
    }
    for (i = 0u; i < 8u; i++) {
        ctx->block[56u + i] = (BYTE)((bits >> (56u - (i * 8u))) & 0xFFu);
    }
    wer_sha1_transform(ctx, ctx->block);

    for (i = 0u; i < 5u; i++) {
        out[i * 4u]      = (BYTE)((ctx->state[i] >> 24) & 0xFFu);
        out[i * 4u + 1u] = (BYTE)((ctx->state[i] >> 16) & 0xFFu);
        out[i * 4u + 2u] = (BYTE)((ctx->state[i] >> 8) & 0xFFu);
        out[i * 4u + 3u] = (BYTE)(ctx->state[i] & 0xFFu);
    }
}

/* ---- Handle validation helpers ---- */

INTERNAL HREPORT wer_make_report_handle(DWORD slot, DWORD gen) {
    return WER_REPORT_MAGIC_BASE + ((gen & 0x0FFFu) << 8) + (slot & 0xFFu);
}

INTERNAL WER_REPORT_SLOT *wer_get_report(HREPORT h) {
    DWORD rel;
    DWORD slot;
    DWORD gen;
    if (h < WER_REPORT_MAGIC_BASE) {
        return NULL;
    }
    rel = h - WER_REPORT_MAGIC_BASE;
    slot = rel & 0xFFu;
    gen = (rel >> 8) & 0x0FFFu;
    if (slot >= WER_MAX_REPORTS) {
        return NULL;
    }
    if (!g_reports[slot].active || g_reports[slot].generation != gen) {
        return NULL;
    }
    return &g_reports[slot];
}

INTERNAL HREPORTSTORE wer_make_store_handle(DWORD slot, DWORD gen) {
    return WER_STORE_MAGIC_BASE + ((gen & 0x0FFFu) << 8) + (slot & 0xFFu);
}

INTERNAL WER_STORE_SLOT *wer_get_store(HREPORTSTORE h) {
    DWORD rel;
    DWORD slot;
    DWORD gen;
    if (h < WER_STORE_MAGIC_BASE) {
        return NULL;
    }
    rel = h - WER_STORE_MAGIC_BASE;
    slot = rel & 0xFFu;
    gen = (rel >> 8) & 0x0FFFu;
    if (slot >= WER_MAX_STORES) {
        return NULL;
    }
    if (!g_stores[slot].active || g_stores[slot].generation != gen) {
        return NULL;
    }
    return &g_stores[slot];
}

/* ---- Bucket signature computation ---- */

INTERNAL void wer_format_bucket_key_w(const WER_REPORT_SLOT *r, WCHAR out[WER_BUCKET_KEY_CAP]) {
    static const char HEX[] = "0123456789ABCDEF";
    size_t pos = 0u;
    size_t i;
    const char *prefix = "WER-";

    for (i = 0u; prefix[i] != '\0' && pos + 1u < WER_BUCKET_KEY_CAP; i++) {
        out[pos++] = (WCHAR)prefix[i];
    }
    /* First 16 hex chars: FNV-1a 64-bit hash */
    for (i = 0u; i < 16u && pos + 1u < WER_BUCKET_KEY_CAP; i++) {
        unsigned shift = (unsigned)((15u - i) * 4u);
        out[pos++] = (WCHAR)HEX[(r->bucketHash64 >> shift) & 0xFu];
    }
    if (pos + 1u < WER_BUCKET_KEY_CAP) {
        out[pos++] = (WCHAR)'-';
    }
    /* Next 16 hex chars: first 8 bytes of SHA-1 digest */
    for (i = 0u; i < 8u && pos + 2u < WER_BUCKET_KEY_CAP; i++) {
        BYTE b = r->bucketSha1[i];
        out[pos++] = (WCHAR)HEX[(b >> 4) & 0xFu];
        out[pos++] = (WCHAR)HEX[b & 0xFu];
    }
    out[pos] = 0u;
}

INTERNAL void wer_recompute_bucket(WER_REPORT_SLOT *r) {
    uint64_t fnv = FNV1A_64_OFFSET;
    WER_SHA1_CTX sha;
    DWORD i;

    wer_sha1_init(&sha);

    fnv = wer_fnv1a64_u32(fnv, r->reportType);
    wer_sha1_u32(&sha, r->reportType);

    fnv = wer_fnv1a64_wstr(fnv, r->eventType, WER_EVENT_TYPE_CAP);
    wer_sha1_wstr(&sha, r->eventType, WER_EVENT_TYPE_CAP);

    for (i = 0u; i < WER_MAX_PARAMETERS; i++) {
        fnv = wer_fnv1a64_u32(fnv, i);
        wer_sha1_u32(&sha, i);
        if (r->params[i].used) {
            fnv = wer_fnv1a64_wstr(fnv, r->params[i].name, WER_PARAM_NAME_CAP);
            fnv = wer_fnv1a64_wstr(fnv, r->params[i].value, WER_PARAM_VAL_CAP);
            wer_sha1_wstr(&sha, r->params[i].name, WER_PARAM_NAME_CAP);
            wer_sha1_wstr(&sha, r->params[i].value, WER_PARAM_VAL_CAP);
        } else {
            BYTE empty = 0u;
            fnv = wer_fnv1a64_update(fnv, &empty, 1u);
            wer_sha1_update(&sha, &empty, 1u);
        }
    }

    r->bucketHash64 = fnv;
    wer_sha1_final(&sha, r->bucketSha1);
    wer_format_bucket_key_w(r, r->bucketKey);
}

INTERNAL BOOL wer_is_name_excluded(const WCHAR *name) {
    DWORD i;
    const WCHAR *base;
    if (name == NULL || name[0] == 0u) {
        return FALSE;
    }
    base = wer_basename(name);
    for (i = 0u; i < WER_MAX_EXCLUDED; i++) {
        if (!g_excluded[i].used) {
            continue;
        }
        if (wer_wcsicmp(g_excluded[i].exeName, name)) {
            return TRUE;
        }
        if (base != NULL && wer_wcsicmp(g_excluded[i].exeName, base)) {
            return TRUE;
        }
        if (base != NULL && wer_wcsicmp(wer_basename(g_excluded[i].exeName), base)) {
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL wer_report_matches_store(const WER_REPORT_SLOT *r, DWORD storeType) {
    if (!r->active || !r->submitted) {
        return FALSE;
    }
    if (storeType == E_STORE_USER_QUEUE || storeType == E_STORE_MACHINE_QUEUE) {
        return r->queued;
    }
    if (storeType == E_STORE_USER_ARCHIVE || storeType == E_STORE_MACHINE_ARCHIVE) {
        return !r->queued && (r->submitFlags & WER_SUBMIT_NO_ARCHIVE) == 0u;
    }
    return FALSE;
}

/* ---- Exported state and diagnostic helpers ---- */

WASM_EXPORT void WerResetState(void) {
    wer_zero(g_reports, sizeof(g_reports));
    wer_zero(g_excluded, sizeof(g_excluded));
    wer_zero(g_runtimeMods, sizeof(g_runtimeMods));
    wer_zero(g_stores, sizeof(g_stores));
    wer_zero(g_scratch, sizeof(g_scratch));
    g_reportGen = 0u;
    g_storeGen = 0u;
    g_defaultConsent = WerConsentNotAsked;
    g_disabled = FALSE;
    g_lastError = ERROR_SUCCESS;
}

WASM_EXPORT BYTE *WerScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD WerScratchSize(void) {
    return WER_SCRATCH_SIZE;
}

WASM_EXPORT DWORD WerGetActiveReportCount(void) {
    DWORD i, count = 0u;
    for (i = 0u; i < WER_MAX_REPORTS; i++) {
        if (g_reports[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD WerGetQueuedCount(void) {
    DWORD i, count = 0u;
    for (i = 0u; i < WER_MAX_REPORTS; i++) {
        if (g_reports[i].active && g_reports[i].submitted && g_reports[i].queued) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD WerGetExcludedCount(void) {
    DWORD i, count = 0u;
    for (i = 0u; i < WER_MAX_EXCLUDED; i++) {
        if (g_excluded[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD WerGetRuntimeModuleCount(void) {
    DWORD i, count = 0u;
    for (i = 0u; i < WER_MAX_RUNTIME_MODULES; i++) {
        if (g_runtimeMods[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT void WerSetDisabled(BYTE disabled) {
    g_disabled = (disabled != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WerIsDisabled(void) {
    return g_disabled;
}

WASM_EXPORT HRESULT WerSetDefaultConsent(DWORD consent) {
    if (consent < WerConsentNotAsked || consent >= WerConsentMax) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    g_defaultConsent = consent;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT DWORD WerGetDefaultConsent(void) {
    return g_defaultConsent;
}

WASM_EXPORT DWORD WerGetLastError(void) {
    return g_lastError;
}

/* ---- Standalone hash exports (for verification and JS callers) ---- */

WASM_EXPORT HRESULT WerSha1Digest(const BYTE *pData, DWORD cbData, BYTE *pDigest20Out) {
    WER_SHA1_CTX ctx;
    if (pDigest20Out == NULL || (cbData > 0u && pData == NULL)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    wer_sha1_init(&ctx);
    if (cbData > 0u) {
        wer_sha1_update(&ctx, pData, (size_t)cbData);
    }
    wer_sha1_final(&ctx, pDigest20Out);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerFnv1a64(const BYTE *pData, DWORD cbData, uint64_t *pHashOut) {
    uint64_t h = FNV1A_64_OFFSET;
    if (pHashOut == NULL || (cbData > 0u && pData == NULL)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (cbData > 0u) {
        h = wer_fnv1a64_update(h, pData, (size_t)cbData);
    }
    *pHashOut = h;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

/* ---- WER report lifecycle (werapi.h) ---- */

WASM_EXPORT HRESULT WerReportCreate(
    const WCHAR *pwzEventType,
    DWORD repType,
    const WER_REPORT_INFORMATION *pReportInformation,
    HREPORT *phReportHandle)
{
    DWORD i;
    DWORD slot = WER_MAX_REPORTS;
    size_t evtLen;

    if (pwzEventType == NULL || phReportHandle == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (repType >= WerReportInvalid) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    evtLen = wer_wcslen(pwzEventType, WER_EVENT_TYPE_CAP);
    if (evtLen == 0u || evtLen >= WER_EVENT_TYPE_CAP) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (pReportInformation != NULL && pReportInformation->dwSize < sizeof(DWORD)) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    for (i = 0u; i < WER_MAX_REPORTS; i++) {
        if (!g_reports[i].active) {
            slot = i;
            break;
        }
    }
    if (slot == WER_MAX_REPORTS) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    g_reportGen = (g_reportGen + 1u) & 0x0FFFu;
    if (g_reportGen == 0u) {
        g_reportGen = 1u;
    }

    wer_zero(&g_reports[slot], sizeof(g_reports[slot]));
    g_reports[slot].active = TRUE;
    g_reports[slot].generation = g_reportGen;
    g_reports[slot].reportType = repType;
    g_reports[slot].requestedConsent = g_defaultConsent;
    g_reports[slot].finalConsent = WerConsentNotAsked;
    wer_wcscpy_s(g_reports[slot].eventType, WER_EVENT_TYPE_CAP, pwzEventType);

    if (pReportInformation != NULL && pReportInformation->dwSize >= sizeof(WER_REPORT_INFORMATION)) {
        wer_wcscpy_s(g_reports[slot].appName, WER_APP_NAME_CAP, pReportInformation->wzApplicationName);
        wer_wcscpy_s(g_reports[slot].appPath, WER_APP_PATH_CAP, pReportInformation->wzApplicationPath);
    }

    wer_recompute_bucket(&g_reports[slot]);

    *phReportHandle = wer_make_report_handle(slot, g_reportGen);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportCloseHandle(HREPORT hReportHandle) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    wer_zero(r, sizeof(*r));
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportSetParameter(
    HREPORT hReportHandle,
    DWORD dwparamID,
    const WCHAR *pwzName,
    const WCHAR *pwzValue)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    DWORD i, count = 0u;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (dwparamID >= WER_MAX_PARAMETERS || pwzValue == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    r->params[dwparamID].used = TRUE;
    if (pwzName != NULL) {
        wer_wcscpy_s(r->params[dwparamID].name, WER_PARAM_NAME_CAP, pwzName);
    } else {
        r->params[dwparamID].name[0] = (WCHAR)'P';
        r->params[dwparamID].name[1] = (WCHAR)('0' + dwparamID);
        r->params[dwparamID].name[2] = 0u;
    }
    wer_wcscpy_s(r->params[dwparamID].value, WER_PARAM_VAL_CAP, pwzValue);

    for (i = 0u; i < WER_MAX_PARAMETERS; i++) {
        if (r->params[i].used) {
            count++;
        }
    }
    r->paramCount = count;
    wer_recompute_bucket(r);

    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportAddFile(
    HREPORT hReportHandle,
    const WCHAR *pwzPath,
    DWORD repFileType,
    DWORD dwFileFlags)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t len;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pwzPath == NULL || repFileType == 0u || repFileType >= WerFileTypeMax) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if ((dwFileFlags & ~WER_FILE_VALID_FLAGS) != 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    len = wer_wcslen(pwzPath, WER_FILE_PATH_CAP);
    if (len == 0u || len >= WER_FILE_PATH_CAP) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (r->fileCount >= WER_MAX_FILES) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    r->files[r->fileCount].used = TRUE;
    r->files[r->fileCount].fileType = repFileType;
    r->files[r->fileCount].fileFlags = dwFileFlags;
    wer_wcscpy_s(r->files[r->fileCount].path, WER_FILE_PATH_CAP, pwzPath);
    r->fileCount++;

    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportAddDump(
    HREPORT hReportHandle,
    DWORD hProcess,
    DWORD hThread,
    DWORD dumpType,
    const void *pExceptionParam,
    const void *pDumpCustomOptions,
    DWORD dwFlags)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    (void)pExceptionParam;
    (void)pDumpCustomOptions;

    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (dumpType == WerDumpTypeNone || dumpType >= WerDumpTypeMax) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if ((dwFlags & ~WER_DUMP_VALID_FLAGS) != 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (r->dumpCount >= WER_MAX_DUMPS) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    r->dumps[r->dumpCount].used = TRUE;
    r->dumps[r->dumpCount].hProcess = hProcess;
    r->dumps[r->dumpCount].hThread = hThread;
    r->dumps[r->dumpCount].dumpType = dumpType;
    r->dumps[r->dumpCount].flags = dwFlags;
    r->dumpCount++;

    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportSetUIOption(
    HREPORT hReportHandle,
    DWORD repUITypeID,
    const WCHAR *pwzValue)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (repUITypeID == 0u || repUITypeID >= WerUIMax || pwzValue == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    wer_wcscpy_s(r->uiOptions[repUITypeID], WER_UI_VAL_CAP, pwzValue);
    r->uiSet[repUITypeID] = TRUE;

    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportSubmit(
    HREPORT hReportHandle,
    DWORD consent,
    DWORD dwFlags,
    DWORD *pSubmitResult)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    DWORD result;

    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pSubmitResult == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (consent < WerConsentNotAsked || consent >= WerConsentMax) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if ((dwFlags & WER_SUBMIT_QUEUE) != 0u && (dwFlags & WER_SUBMIT_NO_QUEUE) != 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    wer_recompute_bucket(r);

    r->requestedConsent = consent;
    r->finalConsent = consent;
    r->submitFlags = dwFlags;
    r->submitted = TRUE;

    if (g_disabled) {
        if ((dwFlags & WER_SUBMIT_NO_QUEUE) != 0u) {
            result = WerDisabled;
            r->queued = FALSE;
        } else {
            result = WerDisabledQueue;
            r->queued = TRUE;
        }
    } else if (wer_is_name_excluded(r->appName) || wer_is_name_excluded(r->appPath)) {
        result = WerDisabled;
        r->queued = FALSE;
    } else if (consent == WerConsentDenied) {
        result = WerReportCancelled;
        r->queued = FALSE;
    } else if ((dwFlags & WER_SUBMIT_NO_QUEUE) != 0u) {
        /* No network backend in standalone wasm32: cannot upload and cannot queue. */
        result = WerReportFailed;
        r->queued = FALSE;
    } else if ((dwFlags & WER_SUBMIT_DISCARD_IF_QUEUED) != 0u) {
        result = WerReportCancelled;
        r->queued = FALSE;
    } else {
        result = WerReportQueued;
        r->queued = TRUE;
    }

    r->submitResult = result;
    *pSubmitResult = result;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

/* ---- Bucket hash query exports ---- */

WASM_EXPORT HRESULT WerComputeBucketHash64(HREPORT hReportHandle, uint64_t *pHashOut) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pHashOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    wer_recompute_bucket(r);
    *pHashOut = r->bucketHash64;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerComputeBucketSha1(HREPORT hReportHandle, BYTE *pDigest20Out) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pDigest20Out == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    wer_recompute_bucket(r);
    wer_copy(pDigest20Out, r->bucketSha1, 20u);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerFormatBucketIdA(HREPORT hReportHandle, BYTE *pOutAscii, DWORD cchOut) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t i, len;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pOutAscii == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    wer_recompute_bucket(r);
    len = wer_wcslen(r->bucketKey, WER_BUCKET_KEY_CAP);
    if (cchOut < (DWORD)(len + 1u)) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    for (i = 0u; i < len; i++) {
        pOutAscii[i] = (BYTE)(r->bucketKey[i] & 0x7Fu);
    }
    pOutAscii[len] = 0u;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

/* ---- Report inspection helpers (Werp*) ---- */

WASM_EXPORT HRESULT WerpGetEventType(HREPORT hReportHandle, WCHAR *pwzOut, DWORD cchOut, DWORD *pcchRequired) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t len;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    len = wer_wcslen(r->eventType, WER_EVENT_TYPE_CAP);
    if (pcchRequired != NULL) {
        *pcchRequired = (DWORD)(len + 1u);
    }
    if (pwzOut == NULL || cchOut < (DWORD)(len + 1u)) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    wer_wcscpy_s(pwzOut, cchOut, r->eventType);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetReportType(HREPORT hReportHandle, DWORD *pRepType) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pRepType == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pRepType = r->reportType;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetNumSigParams(HREPORT hReportHandle, DWORD *pdwCount) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pdwCount == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pdwCount = r->paramCount;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetNumFiles(HREPORT hReportHandle, DWORD *pdwCount) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pdwCount == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pdwCount = r->fileCount;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportGetDumpCount(HREPORT hReportHandle, DWORD *pdwCount) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pdwCount == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pdwCount = r->dumpCount;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetReportFlags(HREPORT hReportHandle, DWORD *pdwFlags) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pdwFlags == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pdwFlags = r->submitFlags;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetReportConsent(HREPORT hReportHandle, DWORD *pConsent) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pConsent == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pConsent = r->requestedConsent;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetReportFinalConsent(HREPORT hReportHandle, DWORD *pConsent) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pConsent == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pConsent = r->finalConsent;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerReportGetSubmitResult(HREPORT hReportHandle, DWORD *pSubmitResult) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pSubmitResult == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pSubmitResult = r->submitResult;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetBucketId(HREPORT hReportHandle, WCHAR *pwzOut, DWORD cchOut, DWORD *pcchRequired) {
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t len;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    wer_recompute_bucket(r);
    len = wer_wcslen(r->bucketKey, WER_BUCKET_KEY_CAP);
    if (pcchRequired != NULL) {
        *pcchRequired = (DWORD)(len + 1u);
    }
    if (pwzOut == NULL || cchOut < (DWORD)(len + 1u)) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    wer_wcscpy_s(pwzOut, cchOut, r->bucketKey);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetSigParamByIndex(
    HREPORT hReportHandle,
    DWORD dwIndex,
    WCHAR *pwzNameOut,
    DWORD cchName,
    WCHAR *pwzValOut,
    DWORD cchVal)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t nameLen, valLen;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (dwIndex >= WER_MAX_PARAMETERS || !r->params[dwIndex].used) {
        g_lastError = ERROR_NOT_FOUND;
        return WER_HR_NOT_FOUND;
    }
    nameLen = wer_wcslen(r->params[dwIndex].name, WER_PARAM_NAME_CAP);
    valLen = wer_wcslen(r->params[dwIndex].value, WER_PARAM_VAL_CAP);
    if ((pwzNameOut != NULL && cchName < (DWORD)(nameLen + 1u))
     || (pwzValOut != NULL && cchVal < (DWORD)(valLen + 1u))) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    if (pwzNameOut != NULL) {
        wer_wcscpy_s(pwzNameOut, cchName, r->params[dwIndex].name);
    }
    if (pwzValOut != NULL) {
        wer_wcscpy_s(pwzValOut, cchVal, r->params[dwIndex].value);
    }
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetFilePathByIndex(
    HREPORT hReportHandle,
    DWORD dwIndex,
    WCHAR *pwzPathOut,
    DWORD cchPath,
    DWORD *pFileType,
    DWORD *pFileFlags)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t pathLen;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (dwIndex >= r->fileCount || !r->files[dwIndex].used) {
        g_lastError = ERROR_NOT_FOUND;
        return WER_HR_NOT_FOUND;
    }
    pathLen = wer_wcslen(r->files[dwIndex].path, WER_FILE_PATH_CAP);
    if (pwzPathOut != NULL && cchPath < (DWORD)(pathLen + 1u)) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    if (pwzPathOut != NULL) {
        wer_wcscpy_s(pwzPathOut, cchPath, r->files[dwIndex].path);
    }
    if (pFileType != NULL) {
        *pFileType = r->files[dwIndex].fileType;
    }
    if (pFileFlags != NULL) {
        *pFileFlags = r->files[dwIndex].fileFlags;
    }
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpGetUIParamByIndex(
    HREPORT hReportHandle,
    DWORD dwIndex,
    WCHAR *pwzOut,
    DWORD cchOut)
{
    WER_REPORT_SLOT *r = wer_get_report(hReportHandle);
    size_t len;
    if (r == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (dwIndex == 0u || dwIndex >= WerUIMax || !r->uiSet[dwIndex]) {
        g_lastError = ERROR_NOT_FOUND;
        return WER_HR_NOT_FOUND;
    }
    len = wer_wcslen(r->uiOptions[dwIndex], WER_UI_VAL_CAP);
    if (pwzOut == NULL || cchOut < (DWORD)(len + 1u)) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return WER_HR_INSUFFICIENT_BUFFER;
    }
    wer_wcscpy_s(pwzOut, cchOut, r->uiOptions[dwIndex]);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerpIsDisabled(BOOL *pbDisabled) {
    if (pbDisabled == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    *pbDisabled = g_disabled;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

/* ---- Exclusion list (case-insensitive UTF-16LE) ---- */

WASM_EXPORT HRESULT WerAddExcludedApplication(const WCHAR *pwzExeName, BOOL bAllUsers) {
    DWORD i;
    DWORD freeSlot = WER_MAX_EXCLUDED;
    size_t len;
    BOOL normAllUsers = (bAllUsers != 0) ? TRUE : FALSE;

    if (pwzExeName == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    len = wer_wcslen(pwzExeName, WER_APP_PATH_CAP);
    if (len == 0u || len >= WER_APP_PATH_CAP) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    for (i = 0u; i < WER_MAX_EXCLUDED; i++) {
        if (g_excluded[i].used) {
            if (g_excluded[i].allUsers == normAllUsers && wer_wcsicmp(g_excluded[i].exeName, pwzExeName)) {
                g_lastError = ERROR_ALREADY_EXISTS;
                return WER_HR_ALREADY_EXISTS;
            }
        } else if (freeSlot == WER_MAX_EXCLUDED) {
            freeSlot = i;
        }
    }
    if (freeSlot == WER_MAX_EXCLUDED) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    g_excluded[freeSlot].used = TRUE;
    g_excluded[freeSlot].allUsers = normAllUsers;
    wer_wcscpy_s(g_excluded[freeSlot].exeName, WER_APP_PATH_CAP, pwzExeName);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerRemoveExcludedApplication(const WCHAR *pwzExeName, BOOL bAllUsers) {
    DWORD i;
    BOOL normAllUsers = (bAllUsers != 0) ? TRUE : FALSE;

    if (pwzExeName == NULL || pwzExeName[0] == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    for (i = 0u; i < WER_MAX_EXCLUDED; i++) {
        if (g_excluded[i].used
         && g_excluded[i].allUsers == normAllUsers
         && wer_wcsicmp(g_excluded[i].exeName, pwzExeName)) {
            wer_zero(&g_excluded[i], sizeof(g_excluded[i]));
            g_lastError = ERROR_SUCCESS;
            return S_OK;
        }
    }
    g_lastError = ERROR_NOT_FOUND;
    return WER_HR_NOT_FOUND;
}

WASM_EXPORT BOOL WerIsApplicationExcluded(const WCHAR *pwzExeName, BOOL bAllUsers) {
    DWORD i;
    BOOL normAllUsers = (bAllUsers != 0) ? TRUE : FALSE;
    const WCHAR *base;

    if (pwzExeName == NULL || pwzExeName[0] == 0u) {
        return FALSE;
    }
    base = wer_basename(pwzExeName);
    for (i = 0u; i < WER_MAX_EXCLUDED; i++) {
        if (!g_excluded[i].used || g_excluded[i].allUsers != normAllUsers) {
            continue;
        }
        if (wer_wcsicmp(g_excluded[i].exeName, pwzExeName)) {
            return TRUE;
        }
        if (base != NULL && wer_wcsicmp(wer_basename(g_excluded[i].exeName), base)) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Runtime exception module registration ---- */

WASM_EXPORT HRESULT WerRegisterRuntimeExceptionModule(
    const WCHAR *pwszOutOfProcessCallbackDll,
    uint32_t pContext)
{
    DWORD i;
    DWORD freeSlot = WER_MAX_RUNTIME_MODULES;
    size_t len;

    if (pwszOutOfProcessCallbackDll == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    len = wer_wcslen(pwszOutOfProcessCallbackDll, WER_APP_PATH_CAP);
    if (len == 0u || len >= WER_APP_PATH_CAP) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }

    for (i = 0u; i < WER_MAX_RUNTIME_MODULES; i++) {
        if (g_runtimeMods[i].used) {
            if (g_runtimeMods[i].context == pContext
             && wer_wcsicmp(g_runtimeMods[i].dllPath, pwszOutOfProcessCallbackDll)) {
                g_lastError = ERROR_ALREADY_EXISTS;
                return WER_HR_ALREADY_EXISTS;
            }
        } else if (freeSlot == WER_MAX_RUNTIME_MODULES) {
            freeSlot = i;
        }
    }
    if (freeSlot == WER_MAX_RUNTIME_MODULES) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    g_runtimeMods[freeSlot].used = TRUE;
    g_runtimeMods[freeSlot].context = pContext;
    wer_wcscpy_s(g_runtimeMods[freeSlot].dllPath, WER_APP_PATH_CAP, pwszOutOfProcessCallbackDll);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerUnregisterRuntimeExceptionModule(
    const WCHAR *pwszOutOfProcessCallbackDll,
    uint32_t pContext)
{
    DWORD i;
    if (pwszOutOfProcessCallbackDll == NULL || pwszOutOfProcessCallbackDll[0] == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    for (i = 0u; i < WER_MAX_RUNTIME_MODULES; i++) {
        if (g_runtimeMods[i].used
         && g_runtimeMods[i].context == pContext
         && wer_wcsicmp(g_runtimeMods[i].dllPath, pwszOutOfProcessCallbackDll)) {
            wer_zero(&g_runtimeMods[i], sizeof(g_runtimeMods[i]));
            g_lastError = ERROR_SUCCESS;
            return S_OK;
        }
    }
    g_lastError = ERROR_NOT_FOUND;
    return WER_HR_NOT_FOUND;
}

WASM_EXPORT HRESULT WerQueryRuntimeExceptionModule(
    DWORD dwIndex,
    WCHAR *pwzDllOut,
    DWORD cchOut,
    uint32_t *pContextOut)
{
    DWORD i, seen = 0u;
    for (i = 0u; i < WER_MAX_RUNTIME_MODULES; i++) {
        if (!g_runtimeMods[i].used) {
            continue;
        }
        if (seen == dwIndex) {
            size_t len = wer_wcslen(g_runtimeMods[i].dllPath, WER_APP_PATH_CAP);
            if (pwzDllOut != NULL && cchOut < (DWORD)(len + 1u)) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return WER_HR_INSUFFICIENT_BUFFER;
            }
            if (pwzDllOut != NULL) {
                wer_wcscpy_s(pwzDllOut, cchOut, g_runtimeMods[i].dllPath);
            }
            if (pContextOut != NULL) {
                *pContextOut = g_runtimeMods[i].context;
            }
            g_lastError = ERROR_SUCCESS;
            return S_OK;
        }
        seen++;
    }
    g_lastError = ERROR_NOT_FOUND;
    return WER_HR_NOT_FOUND;
}

/* ---- Offline report store enumeration (werapi.h) ---- */

WASM_EXPORT HRESULT WerStoreOpen(DWORD repStoreType, HREPORTSTORE *phReportStore) {
    DWORD i;
    DWORD slot = WER_MAX_STORES;
    if (phReportStore == NULL || repStoreType >= E_STORE_INVALID) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    for (i = 0u; i < WER_MAX_STORES; i++) {
        if (!g_stores[i].active) {
            slot = i;
            break;
        }
    }
    if (slot == WER_MAX_STORES) {
        g_lastError = ERROR_OUTOFMEMORY;
        return E_OUTOFMEMORY;
    }

    g_storeGen = (g_storeGen + 1u) & 0x0FFFu;
    if (g_storeGen == 0u) {
        g_storeGen = 1u;
    }
    g_stores[slot].active = TRUE;
    g_stores[slot].generation = g_storeGen;
    g_stores[slot].storeType = repStoreType;
    g_stores[slot].enumIndex = 0u;

    *phReportStore = wer_make_store_handle(slot, g_storeGen);
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT void WerStoreClose(HREPORTSTORE hReportStore) {
    WER_STORE_SLOT *s = wer_get_store(hReportStore);
    if (s == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return;
    }
    wer_zero(s, sizeof(*s));
    g_lastError = ERROR_SUCCESS;
}

WASM_EXPORT HRESULT WerStoreGetReportCount(HREPORTSTORE hReportStore, DWORD *pdwReportCount) {
    WER_STORE_SLOT *s = wer_get_store(hReportStore);
    DWORD i, count = 0u;
    if (s == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pdwReportCount == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    for (i = 0u; i < WER_MAX_REPORTS; i++) {
        if (wer_report_matches_store(&g_reports[i], s->storeType)) {
            count++;
        }
    }
    *pdwReportCount = count;
    g_lastError = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT HRESULT WerStoreGetFirstReportKey(HREPORTSTORE hReportStore, WCHAR *pwzKeyOut, DWORD cchOut) {
    WER_STORE_SLOT *s = wer_get_store(hReportStore);
    if (s == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pwzKeyOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    s->enumIndex = 0u;
    while (s->enumIndex < WER_MAX_REPORTS) {
        DWORD idx = s->enumIndex++;
        if (wer_report_matches_store(&g_reports[idx], s->storeType)) {
            size_t len = wer_wcslen(g_reports[idx].bucketKey, WER_BUCKET_KEY_CAP);
            if (cchOut < (DWORD)(len + 1u)) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return WER_HR_INSUFFICIENT_BUFFER;
            }
            wer_wcscpy_s(pwzKeyOut, cchOut, g_reports[idx].bucketKey);
            g_lastError = ERROR_SUCCESS;
            return S_OK;
        }
    }
    g_lastError = ERROR_NO_MORE_ITEMS;
    return WER_HR_NO_MORE_ITEMS;
}

WASM_EXPORT HRESULT WerStoreGetNextReportKey(HREPORTSTORE hReportStore, WCHAR *pwzKeyOut, DWORD cchOut) {
    WER_STORE_SLOT *s = wer_get_store(hReportStore);
    if (s == NULL) {
        g_lastError = ERROR_INVALID_HANDLE;
        return E_HANDLE;
    }
    if (pwzKeyOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    while (s->enumIndex < WER_MAX_REPORTS) {
        DWORD idx = s->enumIndex++;
        if (wer_report_matches_store(&g_reports[idx], s->storeType)) {
            size_t len = wer_wcslen(g_reports[idx].bucketKey, WER_BUCKET_KEY_CAP);
            if (cchOut < (DWORD)(len + 1u)) {
                g_lastError = ERROR_INSUFFICIENT_BUFFER;
                return WER_HR_INSUFFICIENT_BUFFER;
            }
            wer_wcscpy_s(pwzKeyOut, cchOut, g_reports[idx].bucketKey);
            g_lastError = ERROR_SUCCESS;
            return S_OK;
        }
    }
    g_lastError = ERROR_NO_MORE_ITEMS;
    return WER_HR_NO_MORE_ITEMS;
}
