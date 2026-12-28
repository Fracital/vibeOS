/*
 * Modern Windows webservices.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Web Services API (WWSAPI) SDK contracts:
 *       webservices.h (WS_XML_STRING, WS_STRING, WS_DATETIME, WS_TIMESPAN,
 *                      WS_ERROR, WS_HEAP, WS_ENVELOPE_VERSION,
 *                      WS_ERROR_PROPERTY_ID, WS_E_* error codes,
 *                      WsCreateError, WsFreeError, WsResetError,
 *                      WsAddErrorString, WsGetErrorString,
 *                      WsGetErrorProperty, WsSetErrorProperty, WsCopyError,
 *                      WsCreateHeap, WsFreeHeap, WsResetHeap, WsAlloc,
 *                      WsXmlStringEquals, WsFileTimeToDateTime,
 *                      WsDateTimeToFileTime)
 *       winerror.h    (S_OK, S_FALSE, E_POINTER, E_INVALIDARG,
 *                      E_OUTOFMEMORY, E_FAIL, E_NOTIMPL)
 *       winbase.h     (FILETIME)
 *   - W3C SOAP Version 1.2 Part 1: Messaging Framework (Second Edition)
 *     and SOAP 1.1 Envelope/Header/Body/Fault namespace conventions:
 *       SOAP 1.1: http://schemas.xmlsoap.org/soap/envelope/
 *       SOAP 1.2: http://www.w3.org/2003/05/soap-envelope
 *   - RFC 4648: The Base16 and Base64 Data Encodings
 *   - RFC 8259: The JavaScript Object Notation (JSON) Data Interchange Format
 *   - W3C XML Schema 1.0 Part 2 (dateTime and duration lexical forms)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef int32_t  HRESULT;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Standard HRESULTs (winerror.h) ---- */

#define S_OK           ((HRESULT)0x00000000u)
#define S_FALSE        ((HRESULT)0x00000001u)
#define E_NOTIMPL      ((HRESULT)0x80004001u)
#define E_POINTER      ((HRESULT)0x80004003u)
#define E_FAIL         ((HRESULT)0x80004005u)
#define E_OUTOFMEMORY  ((HRESULT)0x8007000Eu)
#define E_INVALIDARG   ((HRESULT)0x80070057u)

/* ---- WWSAPI HRESULT error codes (webservices.h) ---- */

#define WS_E_INVALID_FORMAT          ((HRESULT)0x803D0000u)
#define WS_E_QUOTA_EXCEEDED          ((HRESULT)0x803D0001u)
#define WS_E_ENDPOINT_FAILURE        ((HRESULT)0x803D0002u)
#define WS_E_ENDPOINT_FAULT_RECEIVED ((HRESULT)0x803D0004u)
#define WS_E_INVALID_OPERATION       ((HRESULT)0x803D000Au)
#define WS_E_NUMERIC_OVERFLOW        ((HRESULT)0x803D000Fu)
#define WS_E_INVALID_ENDPOINT_URL    ((HRESULT)0x803D0011u)
#define WS_E_OTHER                   ((HRESULT)0x803D0014u)

/* ---- WWSAPI core structs and constants (webservices.h) ---- */

typedef struct WS_FILETIME {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} WS_FILETIME;

typedef struct WS_XML_STRING {
    ULONG       length;
    const BYTE *bytes;
    const void *dictionary;
    ULONG       id;
} WS_XML_STRING;

typedef struct WS_STRING {
    ULONG  length;
    WCHAR *chars;
} WS_STRING;

typedef struct WS_DATETIME {
    ULONGLONG ticks;
    ULONG     format;
} WS_DATETIME;

typedef struct WS_TIMESPAN {
    LONGLONG ticks;
} WS_TIMESPAN;

typedef struct WS_ERROR_PROPERTY {
    ULONG       id;
    const void *value;
    ULONG       valueSize;
} WS_ERROR_PROPERTY;

typedef struct WS_ERROR_SLOT WS_ERROR;
typedef struct WS_HEAP_SLOT  WS_HEAP;

/* WS_DATETIME_FORMAT */
#define WS_DATETIME_FORMAT_UTC   0u
#define WS_DATETIME_FORMAT_LOCAL 1u
#define WS_DATETIME_FORMAT_NONE  2u

/* WS_ENVELOPE_VERSION */
#define WS_ENVELOPE_VERSION_SOAP_1_1 1u
#define WS_ENVELOPE_VERSION_SOAP_1_2 2u
#define WS_ENVELOPE_VERSION_NONE     3u

/* WS_ERROR_PROPERTY_ID */
#define WS_ERROR_PROPERTY_STRING_COUNT        0u
#define WS_ERROR_PROPERTY_ORIGINAL_ERROR_CODE 1u
#define WS_ERROR_PROPERTY_LANGID              2u

/* WS_JSON_TOKEN_TYPE */
#define WS_JSON_TOK_NONE         0u
#define WS_JSON_TOK_OBJECT_START 1u
#define WS_JSON_TOK_OBJECT_END   2u
#define WS_JSON_TOK_ARRAY_START  3u
#define WS_JSON_TOK_ARRAY_END    4u
#define WS_JSON_TOK_COLON        5u
#define WS_JSON_TOK_COMMA        6u
#define WS_JSON_TOK_STRING       7u
#define WS_JSON_TOK_NUMBER       8u
#define WS_JSON_TOK_TRUE         9u
#define WS_JSON_TOK_FALSE        10u
#define WS_JSON_TOK_NULL         11u
#define WS_JSON_TOK_EOF          12u

typedef struct WS_JSON_TOKEN {
    ULONG type;
    ULONG offset;
    ULONG length;
} WS_JSON_TOKEN;

/* ---- Static pool capacities ---- */

#define WS_ERROR_POOL_CAP      16u
#define WS_ERROR_MAX_STRINGS   8u
#define WS_ERROR_MAX_WCHARS    512u

#define WS_HEAP_POOL_CAP       8u
#define WS_HEAP_BYTES_CAP      8192u

#define WS_INTERN_POOL_CAP     64u
#define WS_INTERN_BYTES_CAP    4096u

#define WS_JSON_DEFAULT_DEPTH  64u
#define WS_JSON_HARD_MAX_DEPTH 256u

/* ---- Time constants ---- */

#define WS_TICKS_PER_SEC       10000000ULL
#define WS_TICKS_PER_MIN       600000000ULL
#define WS_TICKS_PER_HOUR      36000000000ULL
#define WS_TICKS_PER_DAY       864000000000ULL

/* Days from 0001-01-01 to 1601-01-01 = 4 * 146097 = 584388 */
#define WS_DT_FILETIME_DAYS    584388ULL
#define WS_DT_FILETIME_OFFSET  (WS_DT_FILETIME_DAYS * WS_TICKS_PER_DAY)
/* 9999-12-31T23:59:59.9999999Z in 100ns ticks since 0001-01-01 */
#define WS_DT_MAX_TICKS        3155378975999999999ULL
/* Days from 0001-01-01 to 1970-01-01 = 719162 */
#define WS_DT_UNIX_EPOCH_DAYS  719162LL

/* ---- Freestanding memory helpers ---- */

INTERNAL void ws_zero(void *dst, size_t n) {
    BYTE *d = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0u;
    }
}

INTERNAL void ws_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int ws_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) return 0;
    }
    return 1;
}

INTERNAL ULONG ws_cstrlen(const char *s) {
    ULONG n = 0;
    while (s[n] != '\0') n++;
    return n;
}

INTERNAL BYTE ws_ascii_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + ('a' - 'A'));
    return c;
}

INTERNAL int ws_is_hex(BYTE c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

INTERNAL int ws_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    return -1;
}

INTERNAL int ws_is_digit(BYTE c) {
    return c >= '0' && c <= '9';
}

INTERNAL int ws_is_xml_ws(BYTE c) {
    return c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du;
}

INTERNAL void ws_set_err_ascii(WS_ERROR *error, const char *msg);

/* ---- Static pools ---- */

struct WS_ERROR_SLOT {
    BOOL    inUse;
    ULONG   stringCount;
    HRESULT originalErrorCode;
    WORD    langId;
    ULONG   stringLens[WS_ERROR_MAX_STRINGS];
    WCHAR   strings[WS_ERROR_MAX_STRINGS][WS_ERROR_MAX_WCHARS];
};

struct WS_HEAP_SLOT {
    BOOL  inUse;
    ULONG maxSize;
    ULONG used;
    ULONG _alignPad;
    BYTE  data[WS_HEAP_BYTES_CAP];
};

typedef struct WS_INTERN_ENTRY {
    WS_XML_STRING xml;
    BOOL          inUse;
} WS_INTERN_ENTRY;

static struct WS_ERROR_SLOT g_errorPool[WS_ERROR_POOL_CAP];
static _Alignas(8) struct WS_HEAP_SLOT g_heapPool[WS_HEAP_POOL_CAP];
static WS_INTERN_ENTRY      g_internEntries[WS_INTERN_POOL_CAP];
static BYTE                 g_internBytes[WS_INTERN_BYTES_CAP];
static ULONG                g_internUsed = 0;
static ULONG                g_internCount = 0;

/* ---- Module info and pool reset ---- */

WASM_EXPORT ULONG WsGetVersion(void) {
    return 0x00010000u;
}

WASM_EXPORT void WsResetAllPools(void) {
    ws_zero(g_errorPool, sizeof(g_errorPool));
    ws_zero(g_heapPool, sizeof(g_heapPool));
    ws_zero(g_internEntries, sizeof(g_internEntries));
    ws_zero(g_internBytes, sizeof(g_internBytes));
    g_internUsed = 0;
    g_internCount = 0;
}

/* ---- WS_ERROR implementation ---- */

INTERNAL int ws_valid_error(const WS_ERROR *error) {
    size_t idx;
    if (!error) return 0;
    idx = (size_t)(error - g_errorPool);
    if (idx >= WS_ERROR_POOL_CAP) return 0;
    return g_errorPool[idx].inUse ? 1 : 0;
}

INTERNAL void ws_set_err_ascii(WS_ERROR *error, const char *msg) {
    ULONG idx;
    ULONG i;
    ULONG len;
    if (!ws_valid_error(error) || !msg) return;
    if (error->stringCount >= WS_ERROR_MAX_STRINGS) return;
    idx = error->stringCount;
    len = ws_cstrlen(msg);
    if (len > WS_ERROR_MAX_WCHARS - 1u) len = WS_ERROR_MAX_WCHARS - 1u;
    for (i = 0; i < len; i++) {
        error->strings[idx][i] = (WCHAR)(BYTE)msg[i];
    }
    error->strings[idx][len] = 0u;
    error->stringLens[idx] = len;
    error->stringCount++;
}

WASM_EXPORT HRESULT WsCreateError(
    const WS_ERROR_PROPERTY *properties,
    ULONG propertyCount,
    WS_ERROR **error)
{
    ULONG i;
    WS_ERROR *slot = NULL;
    if (!error) return E_POINTER;
    *error = NULL;
    if (propertyCount > 0u && !properties) return E_INVALIDARG;

    for (i = 0; i < WS_ERROR_POOL_CAP; i++) {
        if (!g_errorPool[i].inUse) {
            slot = &g_errorPool[i];
            break;
        }
    }
    if (!slot) return E_OUTOFMEMORY;

    ws_zero(slot, sizeof(*slot));
    slot->inUse = TRUE;
    slot->langId = 0x0409u; /* en-US */

    for (i = 0; i < propertyCount; i++) {
        const WS_ERROR_PROPERTY *p = &properties[i];
        if (!p->value) {
            ws_zero(slot, sizeof(*slot));
            return E_INVALIDARG;
        }
        if (p->id == WS_ERROR_PROPERTY_ORIGINAL_ERROR_CODE &&
            p->valueSize == sizeof(HRESULT)) {
            ws_copy(&slot->originalErrorCode, p->value, sizeof(HRESULT));
        } else if (p->id == WS_ERROR_PROPERTY_LANGID &&
                   p->valueSize == sizeof(WORD)) {
            ws_copy(&slot->langId, p->value, sizeof(WORD));
        } else {
            ws_zero(slot, sizeof(*slot));
            return E_INVALIDARG;
        }
    }

    *error = slot;
    return S_OK;
}

WASM_EXPORT HRESULT WsFreeError(WS_ERROR *error) {
    if (!ws_valid_error(error)) return E_INVALIDARG;
    ws_zero(error, sizeof(*error));
    return S_OK;
}

WASM_EXPORT HRESULT WsResetError(WS_ERROR *error) {
    if (!ws_valid_error(error)) return E_INVALIDARG;
    error->stringCount = 0u;
    error->originalErrorCode = S_OK;
    ws_zero(error->stringLens, sizeof(error->stringLens));
    return S_OK;
}

WASM_EXPORT HRESULT WsAddErrorString(
    WS_ERROR *error,
    const WS_STRING *string)
{
    ULONG idx;
    ULONG len;
    if (!ws_valid_error(error) || !string) return E_INVALIDARG;
    if (string->length > 0u && !string->chars) return E_INVALIDARG;
    if (error->stringCount >= WS_ERROR_MAX_STRINGS) return WS_E_QUOTA_EXCEEDED;

    idx = error->stringCount;
    len = string->length;
    if (len > WS_ERROR_MAX_WCHARS - 1u) return WS_E_QUOTA_EXCEEDED;

    if (len > 0u) {
        ws_copy(error->strings[idx], string->chars, (size_t)len * sizeof(WCHAR));
    }
    error->strings[idx][len] = 0u;
    error->stringLens[idx] = len;
    error->stringCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WsAddErrorStringUtf8(
    WS_ERROR *error,
    const BYTE *utf8,
    ULONG length)
{
    ULONG idx;
    ULONG i = 0;
    ULONG out = 0;
    if (!ws_valid_error(error)) return E_INVALIDARG;
    if (length > 0u && !utf8) return E_INVALIDARG;
    if (error->stringCount >= WS_ERROR_MAX_STRINGS) return WS_E_QUOTA_EXCEEDED;

    idx = error->stringCount;
    while (i < length) {
        BYTE b = utf8[i];
        uint32_t cp = 0;
        if (b < 0x80u) {
            cp = b;
            i += 1u;
        } else if ((b & 0xE0u) == 0xC0u && i + 1u < length) {
            cp = ((uint32_t)(b & 0x1Fu) << 6) |
                 (uint32_t)(utf8[i + 1u] & 0x3Fu);
            i += 2u;
        } else if ((b & 0xF0u) == 0xE0u && i + 2u < length) {
            cp = ((uint32_t)(b & 0x0Fu) << 12) |
                 ((uint32_t)(utf8[i + 1u] & 0x3Fu) << 6) |
                 (uint32_t)(utf8[i + 2u] & 0x3Fu);
            i += 3u;
        } else if ((b & 0xF8u) == 0xF0u && i + 3u < length) {
            cp = ((uint32_t)(b & 0x07u) << 18) |
                 ((uint32_t)(utf8[i + 1u] & 0x3Fu) << 12) |
                 ((uint32_t)(utf8[i + 2u] & 0x3Fu) << 6) |
                 (uint32_t)(utf8[i + 3u] & 0x3Fu);
            i += 4u;
        } else {
            return WS_E_INVALID_FORMAT;
        }

        if (cp <= 0xFFFFu) {
            if (out >= WS_ERROR_MAX_WCHARS - 1u) return WS_E_QUOTA_EXCEEDED;
            error->strings[idx][out++] = (WCHAR)cp;
        } else {
            uint32_t u = cp - 0x10000u;
            if (out + 1u >= WS_ERROR_MAX_WCHARS - 1u) return WS_E_QUOTA_EXCEEDED;
            error->strings[idx][out++] = (WCHAR)(0xD800u + (u >> 10));
            error->strings[idx][out++] = (WCHAR)(0xDC00u + (u & 0x3FFu));
        }
    }
    error->strings[idx][out] = 0u;
    error->stringLens[idx] = out;
    error->stringCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WsGetErrorString(
    WS_ERROR *error,
    ULONG index,
    WS_STRING *string)
{
    if (!ws_valid_error(error) || !string) return E_INVALIDARG;
    if (index >= error->stringCount) return E_INVALIDARG;
    string->length = error->stringLens[index];
    string->chars = error->strings[index];
    return S_OK;
}

WASM_EXPORT HRESULT WsGetErrorStringCount(
    WS_ERROR *error,
    ULONG *count)
{
    if (!ws_valid_error(error) || !count) return E_INVALIDARG;
    *count = error->stringCount;
    return S_OK;
}

WASM_EXPORT HRESULT WsGetErrorProperty(
    WS_ERROR *error,
    ULONG id,
    void *buffer,
    ULONG bufferSize)
{
    if (!ws_valid_error(error) || !buffer) return E_INVALIDARG;
    switch (id) {
        case WS_ERROR_PROPERTY_STRING_COUNT:
            if (bufferSize != sizeof(ULONG)) return E_INVALIDARG;
            ws_copy(buffer, &error->stringCount, sizeof(ULONG));
            return S_OK;
        case WS_ERROR_PROPERTY_ORIGINAL_ERROR_CODE:
            if (bufferSize != sizeof(HRESULT)) return E_INVALIDARG;
            ws_copy(buffer, &error->originalErrorCode, sizeof(HRESULT));
            return S_OK;
        case WS_ERROR_PROPERTY_LANGID:
            if (bufferSize != sizeof(WORD)) return E_INVALIDARG;
            ws_copy(buffer, &error->langId, sizeof(WORD));
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT WsSetErrorProperty(
    WS_ERROR *error,
    ULONG id,
    const void *buffer,
    ULONG bufferSize)
{
    if (!ws_valid_error(error) || !buffer) return E_INVALIDARG;
    switch (id) {
        case WS_ERROR_PROPERTY_ORIGINAL_ERROR_CODE:
            if (bufferSize != sizeof(HRESULT)) return E_INVALIDARG;
            ws_copy(&error->originalErrorCode, buffer, sizeof(HRESULT));
            return S_OK;
        case WS_ERROR_PROPERTY_LANGID:
            if (bufferSize != sizeof(WORD)) return E_INVALIDARG;
            ws_copy(&error->langId, buffer, sizeof(WORD));
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT WsCopyError(
    WS_ERROR *source,
    WS_ERROR *target)
{
    ULONG i;
    if (!ws_valid_error(source) || !ws_valid_error(target)) return E_INVALIDARG;
    if (source == target) return S_OK;
    target->stringCount = source->stringCount;
    target->originalErrorCode = source->originalErrorCode;
    target->langId = source->langId;
    for (i = 0; i < source->stringCount; i++) {
        target->stringLens[i] = source->stringLens[i];
        ws_copy(target->strings[i], source->strings[i],
                (size_t)(source->stringLens[i] + 1u) * sizeof(WCHAR));
    }
    return S_OK;
}

/* ---- WS_HEAP implementation ---- */

INTERNAL int ws_valid_heap(const WS_HEAP *heap) {
    size_t idx;
    if (!heap) return 0;
    idx = (size_t)(heap - g_heapPool);
    if (idx >= WS_HEAP_POOL_CAP) return 0;
    return g_heapPool[idx].inUse ? 1 : 0;
}

WASM_EXPORT HRESULT WsCreateHeap(
    ULONG maxSize,
    ULONG trimSize,
    WS_HEAP **heap,
    WS_ERROR *error)
{
    ULONG i;
    WS_HEAP *slot = NULL;
    (void)trimSize;
    if (!heap) {
        ws_set_err_ascii(error, "WsCreateHeap: null output pointer");
        return E_POINTER;
    }
    *heap = NULL;
    if (maxSize == 0u || maxSize > WS_HEAP_BYTES_CAP) {
        ws_set_err_ascii(error, "WsCreateHeap: invalid maxSize");
        return E_INVALIDARG;
    }
    for (i = 0; i < WS_HEAP_POOL_CAP; i++) {
        if (!g_heapPool[i].inUse) {
            slot = &g_heapPool[i];
            break;
        }
    }
    if (!slot) {
        ws_set_err_ascii(error, "WsCreateHeap: heap pool exhausted");
        return E_OUTOFMEMORY;
    }
    ws_zero(slot, sizeof(*slot));
    slot->inUse = TRUE;
    slot->maxSize = maxSize;
    slot->used = 0u;
    *heap = slot;
    return S_OK;
}

WASM_EXPORT HRESULT WsFreeHeap(WS_HEAP *heap) {
    if (!ws_valid_heap(heap)) return E_INVALIDARG;
    ws_zero(heap, sizeof(*heap));
    return S_OK;
}

WASM_EXPORT HRESULT WsResetHeap(WS_HEAP *heap, WS_ERROR *error) {
    if (!ws_valid_heap(heap)) {
        ws_set_err_ascii(error, "WsResetHeap: invalid heap");
        return E_INVALIDARG;
    }
    heap->used = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT WsAlloc(
    WS_HEAP *heap,
    ULONG size,
    void **ptr,
    WS_ERROR *error)
{
    ULONG aligned;
    if (!ws_valid_heap(heap) || !ptr) {
        ws_set_err_ascii(error, "WsAlloc: invalid argument");
        return E_INVALIDARG;
    }
    *ptr = NULL;
    aligned = (heap->used + 7u) & ~7u;
    if (size > heap->maxSize || aligned > heap->maxSize - size) {
        ws_set_err_ascii(error, "WsAlloc: heap quota exceeded");
        return WS_E_QUOTA_EXCEEDED;
    }
    *ptr = &heap->data[aligned];
    ws_zero(*ptr, (size_t)size);
    heap->used = aligned + size;
    return S_OK;
}

/* ---- WS_XML_STRING helpers and intern pool ---- */

WASM_EXPORT HRESULT WsXmlStringEquals(
    const WS_XML_STRING *string1,
    const WS_XML_STRING *string2,
    BOOL *match,
    WS_ERROR *error)
{
    if (!match) {
        ws_set_err_ascii(error, "WsXmlStringEquals: null match");
        return E_POINTER;
    }
    *match = FALSE;
    if (!string1 || !string2) {
        ws_set_err_ascii(error, "WsXmlStringEquals: null string");
        return E_INVALIDARG;
    }
    if (string1->length > 0u && !string1->bytes) return E_INVALIDARG;
    if (string2->length > 0u && !string2->bytes) return E_INVALIDARG;

    if (string1->length != string2->length) {
        *match = FALSE;
        return S_OK;
    }
    if (string1->length == 0u) {
        *match = TRUE;
        return S_OK;
    }
    if (string1->bytes == string2->bytes) {
        *match = TRUE;
        return S_OK;
    }
    if (string1->dictionary && string1->dictionary == string2->dictionary) {
        *match = (string1->id == string2->id) ? TRUE : FALSE;
        return S_OK;
    }
    *match = ws_memeq(string1->bytes, string2->bytes, (size_t)string1->length)
        ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT INT WsXmlStringCompare(
    const WS_XML_STRING *string1,
    const WS_XML_STRING *string2)
{
    ULONG n;
    ULONG i;
    if (!string1 && !string2) return 0;
    if (!string1) return -1;
    if (!string2) return 1;
    n = (string1->length < string2->length) ? string1->length : string2->length;
    for (i = 0; i < n; i++) {
        if (string1->bytes[i] != string2->bytes[i]) {
            return (string1->bytes[i] < string2->bytes[i]) ? -1 : 1;
        }
    }
    if (string1->length < string2->length) return -1;
    if (string1->length > string2->length) return 1;
    return 0;
}

WASM_EXPORT ULONG WsXmlStringHash(const WS_XML_STRING *string) {
    ULONG h = 2166136261u;
    ULONG i;
    if (!string || !string->bytes) return h;
    for (i = 0; i < string->length; i++) {
        h ^= (ULONG)string->bytes[i];
        h *= 16777619u;
    }
    return h;
}

WASM_EXPORT HRESULT WsXmlStringIntern(
    const BYTE *bytes,
    ULONG length,
    const WS_XML_STRING **outString,
    WS_ERROR *error)
{
    ULONG i;
    WS_INTERN_ENTRY *entry;
    if (!outString) {
        ws_set_err_ascii(error, "WsXmlStringIntern: null output");
        return E_POINTER;
    }
    *outString = NULL;
    if (length > 0u && !bytes) return E_INVALIDARG;

    for (i = 0; i < g_internCount; i++) {
        if (g_internEntries[i].inUse &&
            g_internEntries[i].xml.length == length &&
            (length == 0u || ws_memeq(g_internEntries[i].xml.bytes, bytes, (size_t)length))) {
            *outString = &g_internEntries[i].xml;
            return S_OK;
        }
    }

    if (g_internCount >= WS_INTERN_POOL_CAP ||
        length > WS_INTERN_BYTES_CAP - g_internUsed) {
        ws_set_err_ascii(error, "WsXmlStringIntern: intern pool full");
        return WS_E_QUOTA_EXCEEDED;
    }

    entry = &g_internEntries[g_internCount];
    entry->inUse = TRUE;
    entry->xml.length = length;
    entry->xml.bytes = &g_internBytes[g_internUsed];
    entry->xml.dictionary = g_internEntries;
    entry->xml.id = g_internCount;
    if (length > 0u) {
        ws_copy(&g_internBytes[g_internUsed], bytes, (size_t)length);
        g_internUsed += length;
    }
    g_internCount++;
    *outString = &entry->xml;
    return S_OK;
}

/* ---- RFC 4648 Base64 and Hex helpers ---- */

static const BYTE g_b64_enc[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

INTERNAL int ws_b64_val(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    if (c >= 'a' && c <= 'z') return (int)(c - 'a' + 26);
    if (c >= '0' && c <= '9') return (int)(c - '0' + 52);
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

WASM_EXPORT HRESULT WsBase64Encode(
    const BYTE *in,
    ULONG inLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    ULONG need;
    ULONG i = 0;
    ULONG o = 0;
    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (inLen > 0u && !in) return E_INVALIDARG;

    if (inLen > 0xBFFFFFFFu) return WS_E_NUMERIC_OVERFLOW;
    need = ((inLen + 2u) / 3u) * 4u;
    *outLen = need;
    if (!out) return (need == 0u) ? S_OK : E_INVALIDARG;
    if (outCap < need) {
        ws_set_err_ascii(error, "WsBase64Encode: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }

    while (i + 3u <= inLen) {
        uint32_t v = ((uint32_t)in[i] << 16) |
                     ((uint32_t)in[i + 1u] << 8) |
                     (uint32_t)in[i + 2u];
        out[o++] = g_b64_enc[(v >> 18) & 0x3Fu];
        out[o++] = g_b64_enc[(v >> 12) & 0x3Fu];
        out[o++] = g_b64_enc[(v >> 6) & 0x3Fu];
        out[o++] = g_b64_enc[v & 0x3Fu];
        i += 3u;
    }
    if (i < inLen) {
        uint32_t v = (uint32_t)in[i] << 16;
        if (i + 1u < inLen) v |= (uint32_t)in[i + 1u] << 8;
        out[o++] = g_b64_enc[(v >> 18) & 0x3Fu];
        out[o++] = g_b64_enc[(v >> 12) & 0x3Fu];
        out[o++] = (i + 1u < inLen) ? g_b64_enc[(v >> 6) & 0x3Fu] : (BYTE)'=';
        out[o++] = (BYTE)'=';
    }
    return S_OK;
}

WASM_EXPORT HRESULT WsBase64Decode(
    const BYTE *in,
    ULONG inLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    ULONG i = 0;
    ULONG o = 0;
    int q[4];
    ULONG qlen = 0;
    BOOL sawPad = FALSE;
    ULONG padCount = 0;

    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (inLen > 0u && !in) return E_INVALIDARG;

    for (i = 0; i < inLen; i++) {
        BYTE c = in[i];
        if (ws_is_xml_ws(c)) continue;
        if (c == '=') {
            if (qlen < 2u) {
                ws_set_err_ascii(error, "WsBase64Decode: invalid padding");
                return WS_E_INVALID_FORMAT;
            }
            sawPad = TRUE;
            q[qlen++] = -2;
            padCount++;
        } else {
            int v;
            if (sawPad) {
                ws_set_err_ascii(error, "WsBase64Decode: data after padding");
                return WS_E_INVALID_FORMAT;
            }
            v = ws_b64_val(c);
            if (v < 0) {
                ws_set_err_ascii(error, "WsBase64Decode: invalid character");
                return WS_E_INVALID_FORMAT;
            }
            q[qlen++] = v;
        }

        if (qlen == 4u) {
            uint32_t triple;
            if (q[2] == -2 && q[3] != -2) {
                ws_set_err_ascii(error, "WsBase64Decode: malformed padding");
                return WS_E_INVALID_FORMAT;
            }
            if (q[2] == -2 && q[3] == -2) {
                if (o >= outCap) {
                    ws_set_err_ascii(error, "WsBase64Decode: buffer too small");
                    return WS_E_QUOTA_EXCEEDED;
                }
                if ((q[1] & 0x0F) != 0) {
                    ws_set_err_ascii(error, "WsBase64Decode: non-zero pad bits");
                    return WS_E_INVALID_FORMAT;
                }
                triple = ((uint32_t)q[0] << 6) | (uint32_t)q[1];
                if (out) out[o] = (BYTE)((triple >> 4) & 0xFFu);
                o += 1u;
            } else if (q[3] == -2) {
                if (o + 1u >= outCap) {
                    ws_set_err_ascii(error, "WsBase64Decode: buffer too small");
                    return WS_E_QUOTA_EXCEEDED;
                }
                if ((q[2] & 0x03) != 0) {
                    ws_set_err_ascii(error, "WsBase64Decode: non-zero pad bits");
                    return WS_E_INVALID_FORMAT;
                }
                triple = ((uint32_t)q[0] << 12) | ((uint32_t)q[1] << 6) |
                         (uint32_t)q[2];
                if (out) {
                    out[o] = (BYTE)((triple >> 10) & 0xFFu);
                    out[o + 1u] = (BYTE)((triple >> 2) & 0xFFu);
                }
                o += 2u;
            } else {
                if (o + 2u >= outCap) {
                    ws_set_err_ascii(error, "WsBase64Decode: buffer too small");
                    return WS_E_QUOTA_EXCEEDED;
                }
                triple = ((uint32_t)q[0] << 18) | ((uint32_t)q[1] << 12) |
                         ((uint32_t)q[2] << 6) | (uint32_t)q[3];
                if (out) {
                    out[o] = (BYTE)((triple >> 16) & 0xFFu);
                    out[o + 1u] = (BYTE)((triple >> 8) & 0xFFu);
                    out[o + 2u] = (BYTE)(triple & 0xFFu);
                }
                o += 3u;
            }
            qlen = 0u;
            padCount = 0u;
        }
    }
    (void)padCount;
    if (qlen != 0u) {
        ws_set_err_ascii(error, "WsBase64Decode: truncated input");
        return WS_E_INVALID_FORMAT;
    }
    *outLen = o;
    return S_OK;
}

WASM_EXPORT HRESULT WsHexEncode(
    const BYTE *in,
    ULONG inLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    BOOL uppercase,
    WS_ERROR *error)
{
    static const BYTE hexUpper[17] = "0123456789ABCDEF";
    static const BYTE hexLower[17] = "0123456789abcdef";
    const BYTE *lut = uppercase ? hexUpper : hexLower;
    ULONG need;
    ULONG i;
    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (inLen > 0u && !in) return E_INVALIDARG;
    if (inLen > 0x7FFFFFFFu) return WS_E_NUMERIC_OVERFLOW;
    need = inLen * 2u;
    *outLen = need;
    if (need == 0u) return S_OK;
    if (!out || outCap < need) {
        ws_set_err_ascii(error, "WsHexEncode: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    for (i = 0; i < inLen; i++) {
        out[i * 2u] = lut[(in[i] >> 4) & 0x0Fu];
        out[i * 2u + 1u] = lut[in[i] & 0x0Fu];
    }
    return S_OK;
}

WASM_EXPORT HRESULT WsHexDecode(
    const BYTE *in,
    ULONG inLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    ULONG i;
    ULONG need;
    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (inLen > 0u && !in) return E_INVALIDARG;
    if ((inLen & 1u) != 0u) {
        ws_set_err_ascii(error, "WsHexDecode: odd input length");
        return WS_E_INVALID_FORMAT;
    }
    need = inLen / 2u;
    *outLen = need;
    if (need == 0u) return S_OK;
    if (!out || outCap < need) {
        ws_set_err_ascii(error, "WsHexDecode: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    for (i = 0; i < need; i++) {
        int hi = ws_hex_val(in[i * 2u]);
        int lo = ws_hex_val(in[i * 2u + 1u]);
        if (hi < 0 || lo < 0) {
            ws_set_err_ascii(error, "WsHexDecode: invalid hex character");
            return WS_E_INVALID_FORMAT;
        }
        out[i] = (BYTE)((hi << 4) | lo);
    }
    return S_OK;
}

/* ---- Calendar and WS_DATETIME / FILETIME / ISO-8601 helpers ---- */

INTERNAL int ws_is_leap_year(int y) {
    return (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
}

INTERNAL int ws_days_in_month(int y, int m) {
    static const uint8_t mdays[12] = {
        31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
    };
    if (m < 1 || m > 12) return 0;
    if (m == 2 && ws_is_leap_year(y)) return 29;
    return (int)mdays[m - 1];
}

/* Howard Hinnant civil-from-days / days-from-civil (1970-01-01 = 0) */
INTERNAL LONGLONG ws_days_from_civil(int y, int m, int d) {
    int yadj = y - (m <= 2 ? 1 : 0);
    int era = (yadj >= 0 ? yadj : yadj - 399) / 400;
    int yoe = yadj - era * 400;
    int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return (LONGLONG)era * 146097LL + (LONGLONG)doe - 719468LL;
}

INTERNAL void ws_civil_from_days(
    LONGLONG z,
    int *outY,
    int *outM,
    int *outD)
{
    LONGLONG zz = z + 719468LL;
    LONGLONG era = (zz >= 0 ? zz : zz - 146096LL) / 146097LL;
    LONGLONG doe = zz - era * 146097LL;
    LONGLONG yoe = (doe - doe / 1460LL + doe / 36524LL - doe / 146096LL) / 365LL;
    LONGLONG y = yoe + era * 400LL;
    LONGLONG doy = doe - (365LL * yoe + yoe / 4LL - yoe / 100LL);
    LONGLONG mp = (5LL * doy + 2LL) / 153LL;
    LONGLONG d = doy - (153LL * mp + 2LL) / 5LL + 1LL;
    LONGLONG m = mp + (mp < 10LL ? 3LL : -9LL);
    *outY = (int)(y + (m <= 2LL ? 1LL : 0LL));
    *outM = (int)m;
    *outD = (int)d;
}

INTERNAL void ws_write_dec_fixed(BYTE *dst, uint32_t v, ULONG digits) {
    ULONG i;
    for (i = digits; i > 0u; i--) {
        dst[i - 1u] = (BYTE)('0' + (v % 10u));
        v /= 10u;
    }
}

INTERNAL int ws_parse_dec_fixed(
    const BYTE *src,
    ULONG pos,
    ULONG len,
    ULONG digits,
    ULONG *outVal)
{
    ULONG i;
    ULONG v = 0;
    if (pos + digits > len) return 0;
    for (i = 0; i < digits; i++) {
        BYTE c = src[pos + i];
        if (!ws_is_digit(c)) return 0;
        v = v * 10u + (ULONG)(c - '0');
    }
    *outVal = v;
    return 1;
}

WASM_EXPORT HRESULT WsFileTimeToDateTime(
    const WS_FILETIME *fileTime,
    WS_DATETIME *dateTime,
    WS_ERROR *error)
{
    ULONGLONG ftTicks;
    if (!fileTime || !dateTime) {
        ws_set_err_ascii(error, "WsFileTimeToDateTime: null pointer");
        return E_POINTER;
    }
    ftTicks = ((ULONGLONG)fileTime->dwHighDateTime << 32) |
              (ULONGLONG)fileTime->dwLowDateTime;
    if (ftTicks > WS_DT_MAX_TICKS - WS_DT_FILETIME_OFFSET) {
        ws_set_err_ascii(error, "WsFileTimeToDateTime: overflow");
        return WS_E_NUMERIC_OVERFLOW;
    }
    dateTime->ticks = ftTicks + WS_DT_FILETIME_OFFSET;
    dateTime->format = WS_DATETIME_FORMAT_UTC;
    return S_OK;
}

WASM_EXPORT HRESULT WsDateTimeToFileTime(
    const WS_DATETIME *dateTime,
    WS_FILETIME *fileTime,
    WS_ERROR *error)
{
    ULONGLONG ftTicks;
    if (!dateTime || !fileTime) {
        ws_set_err_ascii(error, "WsDateTimeToFileTime: null pointer");
        return E_POINTER;
    }
    if (dateTime->ticks < WS_DT_FILETIME_OFFSET ||
        dateTime->ticks > WS_DT_MAX_TICKS) {
        ws_set_err_ascii(error, "WsDateTimeToFileTime: out of FILETIME range");
        return WS_E_INVALID_FORMAT;
    }
    ftTicks = dateTime->ticks - WS_DT_FILETIME_OFFSET;
    fileTime->dwLowDateTime = (DWORD)(ftTicks & 0xFFFFFFFFULL);
    fileTime->dwHighDateTime = (DWORD)(ftTicks >> 32);
    return S_OK;
}

WASM_EXPORT HRESULT WsFormatDateTimeIso8601(
    const WS_DATETIME *dateTime,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    ULONGLONG ticks;
    ULONGLONG daysSince0001;
    ULONGLONG rem;
    ULONG hour, minute, second, frac;
    int y, m, d;
    BYTE buf[32];
    ULONG n = 0;

    if (!dateTime || !outLen) return E_POINTER;
    *outLen = 0u;
    ticks = dateTime->ticks;
    if (ticks > WS_DT_MAX_TICKS) {
        ws_set_err_ascii(error, "WsFormatDateTimeIso8601: ticks out of range");
        return WS_E_INVALID_FORMAT;
    }
    daysSince0001 = ticks / WS_TICKS_PER_DAY;
    rem = ticks % WS_TICKS_PER_DAY;
    ws_civil_from_days((LONGLONG)daysSince0001 - WS_DT_UNIX_EPOCH_DAYS, &y, &m, &d);

    hour = (ULONG)(rem / WS_TICKS_PER_HOUR);
    rem %= WS_TICKS_PER_HOUR;
    minute = (ULONG)(rem / WS_TICKS_PER_MIN);
    rem %= WS_TICKS_PER_MIN;
    second = (ULONG)(rem / WS_TICKS_PER_SEC);
    frac = (ULONG)(rem % WS_TICKS_PER_SEC);

    ws_write_dec_fixed(&buf[n], (uint32_t)y, 4u); n += 4u;
    buf[n++] = '-';
    ws_write_dec_fixed(&buf[n], (uint32_t)m, 2u); n += 2u;
    buf[n++] = '-';
    ws_write_dec_fixed(&buf[n], (uint32_t)d, 2u); n += 2u;
    buf[n++] = 'T';
    ws_write_dec_fixed(&buf[n], (uint32_t)hour, 2u); n += 2u;
    buf[n++] = ':';
    ws_write_dec_fixed(&buf[n], (uint32_t)minute, 2u); n += 2u;
    buf[n++] = ':';
    ws_write_dec_fixed(&buf[n], (uint32_t)second, 2u); n += 2u;

    if (frac != 0u) {
        ULONG fdigits = 7u;
        BYTE fbuf[7];
        ws_write_dec_fixed(fbuf, frac, 7u);
        while (fdigits > 0u && fbuf[fdigits - 1u] == '0') fdigits--;
        buf[n++] = '.';
        ws_copy(&buf[n], fbuf, (size_t)fdigits);
        n += fdigits;
    }
    if (dateTime->format == WS_DATETIME_FORMAT_UTC) {
        buf[n++] = 'Z';
    }

    *outLen = n;
    if (!out || outCap < n) {
        ws_set_err_ascii(error, "WsFormatDateTimeIso8601: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    ws_copy(out, buf, (size_t)n);
    return S_OK;
}

WASM_EXPORT HRESULT WsParseDateTimeIso8601(
    const BYTE *in,
    ULONG inLen,
    WS_DATETIME *dateTime,
    WS_ERROR *error)
{
    ULONG y = 0, m = 0, d = 0;
    ULONG hh = 0, mm = 0, ss = 0;
    ULONG frac = 0;
    ULONG pos = 0;
    ULONG format = WS_DATETIME_FORMAT_NONE;
    LONGLONG daysSince0001;
    LONGLONG totalTicks;
    LONGLONG tzOffsetTicks = 0;

    if (!in || !dateTime) return E_POINTER;
    if (inLen < 19u) {
        ws_set_err_ascii(error, "WsParseDateTimeIso8601: too short");
        return WS_E_INVALID_FORMAT;
    }
    if (!ws_parse_dec_fixed(in, 0u, inLen, 4u, &y) || in[4] != '-' ||
        !ws_parse_dec_fixed(in, 5u, inLen, 2u, &m) || in[7] != '-' ||
        !ws_parse_dec_fixed(in, 8u, inLen, 2u, &d) || in[10] != 'T' ||
        !ws_parse_dec_fixed(in, 11u, inLen, 2u, &hh) || in[13] != ':' ||
        !ws_parse_dec_fixed(in, 14u, inLen, 2u, &mm) || in[16] != ':' ||
        !ws_parse_dec_fixed(in, 17u, inLen, 2u, &ss)) {
        ws_set_err_ascii(error, "WsParseDateTimeIso8601: bad syntax");
        return WS_E_INVALID_FORMAT;
    }
    if (y < 1u || y > 9999u || m < 1u || m > 12u ||
        d < 1u || d > (ULONG)ws_days_in_month((int)y, (int)m) ||
        hh > 23u || mm > 59u || ss > 59u) {
        ws_set_err_ascii(error, "WsParseDateTimeIso8601: invalid date/time field");
        return WS_E_INVALID_FORMAT;
    }
    pos = 19u;

    if (pos < inLen && in[pos] == '.') {
        ULONG fcount = 0;
        ULONG mult = 1000000u;
        pos++;
        while (pos < inLen && ws_is_digit(in[pos])) {
            if (fcount < 7u) {
                frac += (ULONG)(in[pos] - '0') * mult;
                mult /= 10u;
            }
            fcount++;
            pos++;
        }
        if (fcount == 0u) {
            ws_set_err_ascii(error, "WsParseDateTimeIso8601: empty fraction");
            return WS_E_INVALID_FORMAT;
        }
    }

    if (pos < inLen) {
        if (in[pos] == 'Z') {
            format = WS_DATETIME_FORMAT_UTC;
            pos++;
        } else if (in[pos] == '+' || in[pos] == '-') {
            int sign = (in[pos] == '+') ? 1 : -1;
            ULONG tzh = 0, tzm = 0;
            pos++;
            if (!ws_parse_dec_fixed(in, pos, inLen, 2u, &tzh) ||
                pos + 2u >= inLen || in[pos + 2u] != ':' ||
                !ws_parse_dec_fixed(in, pos + 3u, inLen, 2u, &tzm) ||
                tzh > 14u || tzm > 59u || (tzh == 14u && tzm > 0u)) {
                ws_set_err_ascii(error, "WsParseDateTimeIso8601: bad timezone");
                return WS_E_INVALID_FORMAT;
            }
            tzOffsetTicks = (LONGLONG)sign *
                ((LONGLONG)tzh * (LONGLONG)WS_TICKS_PER_HOUR +
                 (LONGLONG)tzm * (LONGLONG)WS_TICKS_PER_MIN);
            format = WS_DATETIME_FORMAT_UTC;
            pos += 5u;
        } else {
            ws_set_err_ascii(error, "WsParseDateTimeIso8601: trailing chars");
            return WS_E_INVALID_FORMAT;
        }
    }
    if (pos != inLen) {
        ws_set_err_ascii(error, "WsParseDateTimeIso8601: trailing chars");
        return WS_E_INVALID_FORMAT;
    }

    daysSince0001 = ws_days_from_civil((int)y, (int)m, (int)d) + WS_DT_UNIX_EPOCH_DAYS;
    totalTicks = daysSince0001 * (LONGLONG)WS_TICKS_PER_DAY +
                 (LONGLONG)hh * (LONGLONG)WS_TICKS_PER_HOUR +
                 (LONGLONG)mm * (LONGLONG)WS_TICKS_PER_MIN +
                 (LONGLONG)ss * (LONGLONG)WS_TICKS_PER_SEC +
                 (LONGLONG)frac - tzOffsetTicks;
    if (totalTicks < 0 || (ULONGLONG)totalTicks > WS_DT_MAX_TICKS) {
        ws_set_err_ascii(error, "WsParseDateTimeIso8601: out of range");
        return WS_E_NUMERIC_OVERFLOW;
    }
    dateTime->ticks = (ULONGLONG)totalTicks;
    dateTime->format = format;
    return S_OK;
}

INTERNAL ULONG ws_write_u64(BYTE *dst, ULONGLONG v) {
    BYTE tmp[24];
    ULONG n = 0;
    ULONG i;
    if (v == 0ULL) {
        dst[0] = '0';
        return 1u;
    }
    while (v > 0ULL) {
        tmp[n++] = (BYTE)('0' + (v % 10ULL));
        v /= 10ULL;
    }
    for (i = 0; i < n; i++) {
        dst[i] = tmp[n - 1u - i];
    }
    return n;
}

WASM_EXPORT HRESULT WsFormatDurationIso8601(
    LONGLONG ticks,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    ULONGLONG mag;
    ULONGLONG days, hours, mins, secs, frac;
    BYTE buf[64];
    ULONG n = 0;

    if (!outLen) return E_POINTER;
    *outLen = 0u;

    if (ticks < 0) {
        buf[n++] = '-';
        mag = (ULONGLONG)(-(ticks + 1LL)) + 1ULL;
    } else {
        mag = (ULONGLONG)ticks;
    }

    buf[n++] = 'P';
    if (mag == 0ULL) {
        buf[n++] = 'T';
        buf[n++] = '0';
        buf[n++] = 'S';
    } else {
        days = mag / WS_TICKS_PER_DAY;
        mag %= WS_TICKS_PER_DAY;
        hours = mag / WS_TICKS_PER_HOUR;
        mag %= WS_TICKS_PER_HOUR;
        mins = mag / WS_TICKS_PER_MIN;
        mag %= WS_TICKS_PER_MIN;
        secs = mag / WS_TICKS_PER_SEC;
        frac = mag % WS_TICKS_PER_SEC;

        if (days > 0ULL) {
            n += ws_write_u64(&buf[n], days);
            buf[n++] = 'D';
        }
        if (hours > 0ULL || mins > 0ULL || secs > 0ULL || frac > 0ULL) {
            buf[n++] = 'T';
            if (hours > 0ULL) {
                n += ws_write_u64(&buf[n], hours);
                buf[n++] = 'H';
            }
            if (mins > 0ULL) {
                n += ws_write_u64(&buf[n], mins);
                buf[n++] = 'M';
            }
            if (secs > 0ULL || frac > 0ULL) {
                n += ws_write_u64(&buf[n], secs);
                if (frac > 0ULL) {
                    BYTE fbuf[7];
                    ULONG fdigits = 7u;
                    ws_write_dec_fixed(fbuf, (uint32_t)frac, 7u);
                    while (fdigits > 0u && fbuf[fdigits - 1u] == '0') fdigits--;
                    buf[n++] = '.';
                    ws_copy(&buf[n], fbuf, (size_t)fdigits);
                    n += fdigits;
                }
                buf[n++] = 'S';
            }
        }
    }

    *outLen = n;
    if (!out || outCap < n) {
        ws_set_err_ascii(error, "WsFormatDurationIso8601: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    ws_copy(out, buf, (size_t)n);
    return S_OK;
}

WASM_EXPORT HRESULT WsParseDurationIso8601(
    const BYTE *in,
    ULONG inLen,
    LONGLONG *outTicks,
    WS_ERROR *error)
{
    ULONG pos = 0;
    BOOL neg = FALSE;
    BOOL inTime = FALSE;
    BOOL sawAny = FALSE;
    BOOL sawD = FALSE, sawH = FALSE, sawM = FALSE, sawS = FALSE;
    ULONGLONG total = 0;

    if (!in || !outTicks) return E_POINTER;
    *outTicks = 0;
    if (inLen < 3u) {
        ws_set_err_ascii(error, "WsParseDurationIso8601: too short");
        return WS_E_INVALID_FORMAT;
    }
    if (in[pos] == '-') {
        neg = TRUE;
        pos++;
    }
    if (pos >= inLen || in[pos] != 'P') {
        ws_set_err_ascii(error, "WsParseDurationIso8601: expected 'P'");
        return WS_E_INVALID_FORMAT;
    }
    pos++;

    while (pos < inLen) {
        ULONGLONG val = 0;
        ULONG frac = 0;
        BOOL hasFrac = FALSE;
        ULONG digits = 0;
        BYTE unit;

        if (in[pos] == 'T') {
            if (inTime) return WS_E_INVALID_FORMAT;
            inTime = TRUE;
            pos++;
            if (pos >= inLen) return WS_E_INVALID_FORMAT;
            continue;
        }
        while (pos < inLen && ws_is_digit(in[pos])) {
            ULONG d = (ULONG)(in[pos] - '0');
            if (val > 0x7FFFFFFFFFFFFFFULL / 10ULL) {
                return WS_E_NUMERIC_OVERFLOW;
            }
            val = val * 10ULL + d;
            digits++;
            pos++;
        }
        if (digits == 0u) return WS_E_INVALID_FORMAT;

        if (pos < inLen && in[pos] == '.') {
            ULONG mult = 1000000u;
            ULONG fdigits = 0;
            hasFrac = TRUE;
            pos++;
            while (pos < inLen && ws_is_digit(in[pos])) {
                if (fdigits < 7u) {
                    frac += (ULONG)(in[pos] - '0') * mult;
                    mult /= 10u;
                }
                fdigits++;
                pos++;
            }
            if (fdigits == 0u) return WS_E_INVALID_FORMAT;
        }
        if (pos >= inLen) return WS_E_INVALID_FORMAT;
        unit = in[pos++];

        if (!inTime) {
            if (unit != 'D' || hasFrac || sawD) {
                ws_set_err_ascii(error, "WsParseDurationIso8601: unsupported date unit");
                return WS_E_INVALID_FORMAT;
            }
            if (val > 0x7FFFFFFFFFFFFFFFULL / WS_TICKS_PER_DAY) {
                return WS_E_NUMERIC_OVERFLOW;
            }
            total += val * WS_TICKS_PER_DAY;
            sawD = TRUE;
            sawAny = TRUE;
        } else {
            if (unit == 'H') {
                if (hasFrac || sawH || sawM || sawS) return WS_E_INVALID_FORMAT;
                if (val > (0x7FFFFFFFFFFFFFFFULL - total) / WS_TICKS_PER_HOUR) {
                    return WS_E_NUMERIC_OVERFLOW;
                }
                total += val * WS_TICKS_PER_HOUR;
                sawH = TRUE;
            } else if (unit == 'M') {
                if (hasFrac || sawM || sawS) return WS_E_INVALID_FORMAT;
                if (val > (0x7FFFFFFFFFFFFFFFULL - total) / WS_TICKS_PER_MIN) {
                    return WS_E_NUMERIC_OVERFLOW;
                }
                total += val * WS_TICKS_PER_MIN;
                sawM = TRUE;
            } else if (unit == 'S') {
                if (sawS) return WS_E_INVALID_FORMAT;
                if (val > (0x7FFFFFFFFFFFFFFFULL - total) / WS_TICKS_PER_SEC) {
                    return WS_E_NUMERIC_OVERFLOW;
                }
                total += val * WS_TICKS_PER_SEC;
                if (frac > 0u) {
                    if ((ULONGLONG)frac > 0x7FFFFFFFFFFFFFFFULL - total) {
                        return WS_E_NUMERIC_OVERFLOW;
                    }
                    total += (ULONGLONG)frac;
                }
                sawS = TRUE;
            } else {
                return WS_E_INVALID_FORMAT;
            }
            sawAny = TRUE;
        }
    }

    if (!sawAny) return WS_E_INVALID_FORMAT;
    *outTicks = neg ? -(LONGLONG)total : (LONGLONG)total;
    return S_OK;
}

/* ---- SOAP 1.1 / 1.2 framing and fault detection ---- */

static const char g_soap11_ns[] = "http://schemas.xmlsoap.org/soap/envelope/";
static const char g_soap12_ns[] = "http://www.w3.org/2003/05/soap-envelope";

typedef struct WS_BUF {
    BYTE  *ptr;
    ULONG  cap;
    ULONG  len;
    BOOL   overflow;
} WS_BUF;

INTERNAL void ws_buf_put(WS_BUF *b, BYTE c) {
    if (b->ptr && b->len < b->cap) {
        b->ptr[b->len] = c;
    } else {
        b->overflow = TRUE;
    }
    b->len++;
}

INTERNAL void ws_buf_write(WS_BUF *b, const void *src, ULONG n) {
    const BYTE *s = (const BYTE *)src;
    if (b->ptr && b->len <= b->cap && n <= b->cap - b->len) {
        ws_copy(&b->ptr[b->len], s, (size_t)n);
    } else {
        b->overflow = TRUE;
    }
    b->len += n;
}

INTERNAL void ws_buf_cstr(WS_BUF *b, const char *s) {
    ws_buf_write(b, s, ws_cstrlen(s));
}

INTERNAL void ws_buf_xml_escape(WS_BUF *b, const BYTE *src, ULONG n) {
    ULONG i;
    for (i = 0; i < n; i++) {
        BYTE c = src[i];
        switch (c) {
            case '&':  ws_buf_cstr(b, "&amp;");  break;
            case '<':  ws_buf_cstr(b, "&lt;");   break;
            case '>':  ws_buf_cstr(b, "&gt;");   break;
            case '"':  ws_buf_cstr(b, "&quot;"); break;
            case '\'': ws_buf_cstr(b, "&apos;"); break;
            default:   ws_buf_put(b, c);         break;
        }
    }
}

WASM_EXPORT HRESULT WsSoapBuildEnvelope(
    ULONG version,
    const BYTE *headerXml,
    ULONG headerLen,
    const BYTE *bodyXml,
    ULONG bodyLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    const char *ns;
    WS_BUF b;
    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (version == WS_ENVELOPE_VERSION_SOAP_1_1) {
        ns = g_soap11_ns;
    } else if (version == WS_ENVELOPE_VERSION_SOAP_1_2) {
        ns = g_soap12_ns;
    } else {
        ws_set_err_ascii(error, "WsSoapBuildEnvelope: invalid version");
        return E_INVALIDARG;
    }
    if (headerLen > 0u && !headerXml) return E_INVALIDARG;
    if (bodyLen > 0u && !bodyXml) return E_INVALIDARG;

    b.ptr = out;
    b.cap = outCap;
    b.len = 0u;
    b.overflow = FALSE;

    ws_buf_cstr(&b, "<s:Envelope xmlns:s=\"");
    ws_buf_cstr(&b, ns);
    ws_buf_cstr(&b, "\">");
    if (headerLen > 0u) {
        ws_buf_cstr(&b, "<s:Header>");
        ws_buf_write(&b, headerXml, headerLen);
        ws_buf_cstr(&b, "</s:Header>");
    }
    ws_buf_cstr(&b, "<s:Body>");
    if (bodyLen > 0u) {
        ws_buf_write(&b, bodyXml, bodyLen);
    }
    ws_buf_cstr(&b, "</s:Body></s:Envelope>");

    *outLen = b.len;
    if (b.overflow || !out) {
        ws_set_err_ascii(error, "WsSoapBuildEnvelope: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WsSoapBuildFault(
    ULONG version,
    const BYTE *code,
    ULONG codeLen,
    const BYTE *reason,
    ULONG reasonLen,
    const BYTE *detailXml,
    ULONG detailLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    WS_BUF b;
    const char *ns;
    if (!outLen) return E_POINTER;
    *outLen = 0u;
    if (!code || !reason) return E_INVALIDARG;
    if (detailLen > 0u && !detailXml) return E_INVALIDARG;

    if (version == WS_ENVELOPE_VERSION_SOAP_1_1) {
        ns = g_soap11_ns;
    } else if (version == WS_ENVELOPE_VERSION_SOAP_1_2) {
        ns = g_soap12_ns;
    } else {
        ws_set_err_ascii(error, "WsSoapBuildFault: invalid version");
        return E_INVALIDARG;
    }

    b.ptr = out;
    b.cap = outCap;
    b.len = 0u;
    b.overflow = FALSE;

    ws_buf_cstr(&b, "<s:Envelope xmlns:s=\"");
    ws_buf_cstr(&b, ns);
    ws_buf_cstr(&b, "\"><s:Body><s:Fault>");
    if (version == WS_ENVELOPE_VERSION_SOAP_1_1) {
        ws_buf_cstr(&b, "<faultcode>");
        ws_buf_xml_escape(&b, code, codeLen);
        ws_buf_cstr(&b, "</faultcode><faultstring>");
        ws_buf_xml_escape(&b, reason, reasonLen);
        ws_buf_cstr(&b, "</faultstring>");
        if (detailLen > 0u) {
            ws_buf_cstr(&b, "<detail>");
            ws_buf_write(&b, detailXml, detailLen);
            ws_buf_cstr(&b, "</detail>");
        }
    } else {
        ws_buf_cstr(&b, "<s:Code><s:Value>");
        ws_buf_xml_escape(&b, code, codeLen);
        ws_buf_cstr(&b, "</s:Value></s:Code><s:Reason><s:Text xml:lang=\"en\">");
        ws_buf_xml_escape(&b, reason, reasonLen);
        ws_buf_cstr(&b, "</s:Text></s:Reason>");
        if (detailLen > 0u) {
            ws_buf_cstr(&b, "<s:Detail>");
            ws_buf_write(&b, detailXml, detailLen);
            ws_buf_cstr(&b, "</s:Detail>");
        }
    }
    ws_buf_cstr(&b, "</s:Fault></s:Body></s:Envelope>");

    *outLen = b.len;
    if (b.overflow || !out) {
        ws_set_err_ascii(error, "WsSoapBuildFault: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    return S_OK;
}

/* Minimal XML tag scanner for SOAP Envelope/Header/Body/Fault inspection */

typedef struct WS_XML_TAG {
    BOOL        isClosing;
    BOOL        isSelfClosing;
    const BYTE *prefix;
    ULONG       prefixLen;
    const BYTE *local;
    ULONG       localLen;
    ULONG       tagStart;
    ULONG       tagEnd; /* index right after '>' */
} WS_XML_TAG;

INTERNAL int ws_xml_name_char(BYTE c) {
    return (c >= 'A' && c <= 'Z') ||
           (c >= 'a' && c <= 'z') ||
           (c >= '0' && c <= '9') ||
           c == '_' || c == '-' || c == '.';
}

INTERNAL int ws_slice_eq_cstr(const BYTE *s, ULONG n, const char *lit) {
    ULONG ln = ws_cstrlen(lit);
    if (n != ln) return 0;
    return ws_memeq(s, lit, (size_t)n);
}

INTERNAL int ws_slice_eq(
    const BYTE *a, ULONG alen,
    const BYTE *b, ULONG blen)
{
    if (alen != blen) return 0;
    if (alen == 0u) return 1;
    return ws_memeq(a, b, (size_t)alen);
}

INTERNAL int ws_xml_next_tag(
    const BYTE *xml,
    ULONG xmlLen,
    ULONG *pos,
    WS_XML_TAG *tag)
{
    ULONG p = *pos;
    while (p < xmlLen) {
        if (xml[p] != '<') {
            p++;
            continue;
        }
        if (p + 1u >= xmlLen) return 0;
        /* Skip XML declaration / PI */
        if (xml[p + 1u] == '?') {
            p += 2u;
            while (p + 1u < xmlLen && !(xml[p] == '?' && xml[p + 1u] == '>')) p++;
            if (p + 1u >= xmlLen) return 0;
            p += 2u;
            continue;
        }
        /* Skip comment */
        if (p + 3u < xmlLen &&
            xml[p + 1u] == '!' && xml[p + 2u] == '-' && xml[p + 3u] == '-') {
            p += 4u;
            while (p + 2u < xmlLen &&
                   !(xml[p] == '-' && xml[p + 1u] == '-' && xml[p + 2u] == '>')) {
                p++;
            }
            if (p + 2u >= xmlLen) return 0;
            p += 3u;
            continue;
        }
        /* Skip CDATA */
        if (p + 8u < xmlLen && ws_memeq(&xml[p], "<![CDATA[", 9u)) {
            p += 9u;
            while (p + 2u < xmlLen &&
                   !(xml[p] == ']' && xml[p + 1u] == ']' && xml[p + 2u] == '>')) {
                p++;
            }
            if (p + 2u >= xmlLen) return 0;
            p += 3u;
            continue;
        }

        ws_zero(tag, sizeof(*tag));
        tag->tagStart = p;
        p++;
        if (xml[p] == '/') {
            tag->isClosing = TRUE;
            p++;
        }
        /* Read QName */
        {
            ULONG nameStart = p;
            ULONG colon = xmlLen;
            while (p < xmlLen && (ws_xml_name_char(xml[p]) || xml[p] == ':')) {
                if (xml[p] == ':' && colon == xmlLen) colon = p;
                p++;
            }
            if (p == nameStart) return 0;
            if (colon < xmlLen) {
                tag->prefix = &xml[nameStart];
                tag->prefixLen = colon - nameStart;
                tag->local = &xml[colon + 1u];
                tag->localLen = p - (colon + 1u);
            } else {
                tag->prefix = NULL;
                tag->prefixLen = 0u;
                tag->local = &xml[nameStart];
                tag->localLen = p - nameStart;
            }
        }
        /* Scan to '>' respecting quoted attributes */
        while (p < xmlLen) {
            BYTE c = xml[p];
            if (c == '"' || c == '\'') {
                BYTE q = c;
                p++;
                while (p < xmlLen && xml[p] != q) p++;
                if (p >= xmlLen) return 0;
                p++;
            } else if (c == '/' && p + 1u < xmlLen && xml[p + 1u] == '>') {
                tag->isSelfClosing = TRUE;
                tag->tagEnd = p + 2u;
                *pos = p + 2u;
                return 1;
            } else if (c == '>') {
                tag->tagEnd = p + 1u;
                *pos = p + 1u;
                return 1;
            } else {
                p++;
            }
        }
        return 0;
    }
    return 0;
}

/* Locate xmlns or xmlns:<prefix> matching SOAP 1.1 or 1.2 URI inside opening Envelope tag */
INTERNAL ULONG ws_soap_detect_ns(
    const BYTE *xml,
    const WS_XML_TAG *envTag,
    const BYTE **outPrefix,
    ULONG *outPrefixLen)
{
    ULONG p = envTag->tagStart;
    ULONG end = envTag->tagEnd;
    *outPrefix = NULL;
    *outPrefixLen = 0u;

    /* Skip '<' and QName */
    p++;
    while (p < end && (ws_xml_name_char(xml[p]) || xml[p] == ':')) p++;

    while (p < end) {
        ULONG nameStart, nameLen;
        ULONG valStart, valLen;
        BYTE q;
        while (p < end && ws_is_xml_ws(xml[p])) p++;
        if (p >= end || xml[p] == '>' || xml[p] == '/') break;
        nameStart = p;
        while (p < end && xml[p] != '=' && !ws_is_xml_ws(xml[p]) && xml[p] != '>') p++;
        nameLen = p - nameStart;
        while (p < end && ws_is_xml_ws(xml[p])) p++;
        if (p >= end || xml[p] != '=') return 0u;
        p++;
        while (p < end && ws_is_xml_ws(xml[p])) p++;
        if (p >= end || (xml[p] != '"' && xml[p] != '\'')) return 0u;
        q = xml[p++];
        valStart = p;
        while (p < end && xml[p] != q) p++;
        if (p >= end) return 0u;
        valLen = p - valStart;
        p++;

        if (nameLen >= 5u && ws_memeq(&xml[nameStart], "xmlns", 5u) &&
            (nameLen == 5u || xml[nameStart + 5u] == ':')) {
            ULONG ver = 0u;
            if (ws_slice_eq_cstr(&xml[valStart], valLen, g_soap11_ns)) {
                ver = WS_ENVELOPE_VERSION_SOAP_1_1;
            } else if (ws_slice_eq_cstr(&xml[valStart], valLen, g_soap12_ns)) {
                ver = WS_ENVELOPE_VERSION_SOAP_1_2;
            }
            if (ver != 0u) {
                const BYTE *pfx = (nameLen == 5u) ? NULL : &xml[nameStart + 6u];
                ULONG pfxLen = (nameLen == 5u) ? 0u : (nameLen - 6u);
                if (ws_slice_eq(pfx, pfxLen, envTag->prefix, envTag->prefixLen)) {
                    *outPrefix = pfx;
                    *outPrefixLen = pfxLen;
                    return ver;
                }
            }
        }
    }
    return 0u;
}

typedef struct WS_SOAP_INFO {
    ULONG version;
    const BYTE *prefix;
    ULONG prefixLen;
    BOOL hasHeader;
    ULONG headerStart;
    ULONG headerEnd;
    BOOL hasBody;
    ULONG bodyStart;
    ULONG bodyEnd;
    BOOL isFault;
} WS_SOAP_INFO;

INTERNAL HRESULT ws_soap_parse(
    const BYTE *xml,
    ULONG xmlLen,
    WS_SOAP_INFO *info,
    WS_ERROR *error)
{
    ULONG pos = 0;
    WS_XML_TAG tag;
    ULONG depth = 0;
    BOOL inHeader = FALSE;
    BOOL inBody = FALSE;

    ws_zero(info, sizeof(*info));
    if (!xml || xmlLen == 0u) return WS_E_INVALID_FORMAT;

    /* First tag must be Envelope */
    if (!ws_xml_next_tag(xml, xmlLen, &pos, &tag) || tag.isClosing ||
        !ws_slice_eq_cstr(tag.local, tag.localLen, "Envelope")) {
        ws_set_err_ascii(error, "SOAP: expected Envelope root element");
        return WS_E_INVALID_FORMAT;
    }
    info->version = ws_soap_detect_ns(xml, &tag, &info->prefix, &info->prefixLen);
    if (info->version == 0u) {
        ws_set_err_ascii(error, "SOAP: unknown envelope namespace");
        return WS_E_INVALID_FORMAT;
    }
    if (tag.isSelfClosing) return S_OK;
    depth = 1u;

    while (ws_xml_next_tag(xml, xmlLen, &pos, &tag)) {
        BOOL sameNs = ws_slice_eq(tag.prefix, tag.prefixLen,
                                  info->prefix, info->prefixLen);
        if (tag.isClosing) {
            if (depth == 0u) return WS_E_INVALID_FORMAT;
            if (depth == 2u && sameNs && inHeader &&
                ws_slice_eq_cstr(tag.local, tag.localLen, "Header")) {
                info->headerEnd = tag.tagStart;
                inHeader = FALSE;
            } else if (depth == 2u && sameNs && inBody &&
                       ws_slice_eq_cstr(tag.local, tag.localLen, "Body")) {
                info->bodyEnd = tag.tagStart;
                inBody = FALSE;
            }
            depth--;
            if (depth == 0u) break;
        } else {
            if (depth == 1u && sameNs) {
                if (ws_slice_eq_cstr(tag.local, tag.localLen, "Header")) {
                    info->hasHeader = TRUE;
                    info->headerStart = tag.tagEnd;
                    if (tag.isSelfClosing) {
                        info->headerEnd = tag.tagEnd;
                    } else {
                        inHeader = TRUE;
                    }
                } else if (ws_slice_eq_cstr(tag.local, tag.localLen, "Body")) {
                    info->hasBody = TRUE;
                    info->bodyStart = tag.tagEnd;
                    if (tag.isSelfClosing) {
                        info->bodyEnd = tag.tagEnd;
                    } else {
                        inBody = TRUE;
                    }
                }
            } else if (depth == 2u && inBody && sameNs &&
                       ws_slice_eq_cstr(tag.local, tag.localLen, "Fault")) {
                info->isFault = TRUE;
            }
            if (!tag.isSelfClosing) depth++;
        }
    }

    if (depth != 0u) {
        ws_set_err_ascii(error, "SOAP: unclosed XML element");
        return WS_E_INVALID_FORMAT;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WsSoapInspectEnvelope(
    const BYTE *xml,
    ULONG xmlLen,
    ULONG *outVersion,
    BOOL *outHasHeader,
    BOOL *outHasBody,
    BOOL *outIsFault,
    WS_ERROR *error)
{
    WS_SOAP_INFO info;
    HRESULT hr = ws_soap_parse(xml, xmlLen, &info, error);
    if (hr != S_OK) return hr;
    if (outVersion)   *outVersion = info.version;
    if (outHasHeader) *outHasHeader = info.hasHeader;
    if (outHasBody)   *outHasBody = info.hasBody;
    if (outIsFault)   *outIsFault = info.isFault;
    return S_OK;
}

WASM_EXPORT HRESULT WsSoapGetHeaderRange(
    const BYTE *xml,
    ULONG xmlLen,
    ULONG *outStart,
    ULONG *outLen,
    WS_ERROR *error)
{
    WS_SOAP_INFO info;
    HRESULT hr;
    if (!outStart || !outLen) return E_POINTER;
    *outStart = 0u;
    *outLen = 0u;
    hr = ws_soap_parse(xml, xmlLen, &info, error);
    if (hr != S_OK) return hr;
    if (!info.hasHeader) return S_FALSE;
    *outStart = info.headerStart;
    *outLen = info.headerEnd - info.headerStart;
    return S_OK;
}

WASM_EXPORT HRESULT WsSoapGetBodyRange(
    const BYTE *xml,
    ULONG xmlLen,
    ULONG *outStart,
    ULONG *outLen,
    WS_ERROR *error)
{
    WS_SOAP_INFO info;
    HRESULT hr;
    if (!outStart || !outLen) return E_POINTER;
    *outStart = 0u;
    *outLen = 0u;
    hr = ws_soap_parse(xml, xmlLen, &info, error);
    if (hr != S_OK) return hr;
    if (!info.hasBody) return S_FALSE;
    *outStart = info.bodyStart;
    *outLen = info.bodyEnd - info.bodyStart;
    return S_OK;
}

INTERNAL void ws_xml_unescape_into(
    const BYTE *src,
    ULONG srcLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen)
{
    WS_BUF b;
    ULONG i = 0;
    b.ptr = out;
    b.cap = outCap;
    b.len = 0u;
    b.overflow = FALSE;
    while (i < srcLen) {
        if (src[i] == '&') {
            if (i + 4u <= srcLen && ws_memeq(&src[i], "&lt;", 4u)) {
                ws_buf_put(&b, '<'); i += 4u;
            } else if (i + 4u <= srcLen && ws_memeq(&src[i], "&gt;", 4u)) {
                ws_buf_put(&b, '>'); i += 4u;
            } else if (i + 5u <= srcLen && ws_memeq(&src[i], "&amp;", 5u)) {
                ws_buf_put(&b, '&'); i += 5u;
            } else if (i + 6u <= srcLen && ws_memeq(&src[i], "&quot;", 6u)) {
                ws_buf_put(&b, '"'); i += 6u;
            } else if (i + 6u <= srcLen && ws_memeq(&src[i], "&apos;", 6u)) {
                ws_buf_put(&b, '\''); i += 6u;
            } else {
                ws_buf_put(&b, src[i++]);
            }
        } else {
            ws_buf_put(&b, src[i++]);
        }
    }
    *outLen = b.len;
}

INTERNAL int ws_find_leaf_text(
    const BYTE *xml,
    ULONG start,
    ULONG end,
    const char *localName,
    const BYTE **outText,
    ULONG *outLen)
{
    ULONG pos = start;
    WS_XML_TAG tag;
    while (pos < end && ws_xml_next_tag(xml, end, &pos, &tag)) {
        if (!tag.isClosing && !tag.isSelfClosing &&
            ws_slice_eq_cstr(tag.local, tag.localLen, localName)) {
            ULONG textStart = tag.tagEnd;
            WS_XML_TAG closeTag;
            if (ws_xml_next_tag(xml, end, &pos, &closeTag) &&
                closeTag.isClosing &&
                ws_slice_eq_cstr(closeTag.local, closeTag.localLen, localName)) {
                *outText = &xml[textStart];
                *outLen = closeTag.tagStart - textStart;
                return 1;
            }
        }
    }
    return 0;
}

WASM_EXPORT HRESULT WsSoapExtractFault(
    const BYTE *xml,
    ULONG xmlLen,
    BYTE *codeOut,
    ULONG codeCap,
    ULONG *codeLen,
    BYTE *reasonOut,
    ULONG reasonCap,
    ULONG *reasonLen,
    WS_ERROR *error)
{
    WS_SOAP_INFO info;
    HRESULT hr;
    const BYTE *txt = NULL;
    ULONG tlen = 0;

    if (!codeLen || !reasonLen) return E_POINTER;
    *codeLen = 0u;
    *reasonLen = 0u;

    hr = ws_soap_parse(xml, xmlLen, &info, error);
    if (hr != S_OK) return hr;
    if (!info.isFault) return S_FALSE;

    if (info.version == WS_ENVELOPE_VERSION_SOAP_1_1) {
        if (ws_find_leaf_text(xml, info.bodyStart, info.bodyEnd,
                              "faultcode", &txt, &tlen)) {
            ws_xml_unescape_into(txt, tlen, codeOut, codeCap, codeLen);
        }
        if (ws_find_leaf_text(xml, info.bodyStart, info.bodyEnd,
                              "faultstring", &txt, &tlen)) {
            ws_xml_unescape_into(txt, tlen, reasonOut, reasonCap, reasonLen);
        }
    } else {
        if (ws_find_leaf_text(xml, info.bodyStart, info.bodyEnd,
                              "Value", &txt, &tlen)) {
            ws_xml_unescape_into(txt, tlen, codeOut, codeCap, codeLen);
        }
        if (ws_find_leaf_text(xml, info.bodyStart, info.bodyEnd,
                              "Text", &txt, &tlen)) {
            ws_xml_unescape_into(txt, tlen, reasonOut, reasonCap, reasonLen);
        }
    }
    return S_OK;
}

/* ---- Strict RFC 8259 JSON tokenizer and validator ---- */

INTERNAL int ws_is_json_ws(BYTE c) {
    return c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du;
}

/* Decode one UTF-8 codepoint at src[*pos], enforcing RFC 3629 strictness */
INTERNAL int ws_utf8_next(
    const BYTE *src,
    ULONG len,
    ULONG *pos,
    uint32_t *outCp)
{
    ULONG p = *pos;
    BYTE b0;
    if (p >= len) return 0;
    b0 = src[p];
    if (b0 < 0x80u) {
        *outCp = b0;
        *pos = p + 1u;
        return 1;
    }
    if ((b0 & 0xE0u) == 0xC0u) {
        BYTE b1;
        uint32_t cp;
        if (p + 1u >= len) return 0;
        b1 = src[p + 1u];
        if ((b1 & 0xC0u) != 0x80u) return 0;
        cp = ((uint32_t)(b0 & 0x1Fu) << 6) | (uint32_t)(b1 & 0x3Fu);
        if (cp < 0x80u) return 0;
        *outCp = cp;
        *pos = p + 2u;
        return 1;
    }
    if ((b0 & 0xF0u) == 0xE0u) {
        BYTE b1, b2;
        uint32_t cp;
        if (p + 2u >= len) return 0;
        b1 = src[p + 1u];
        b2 = src[p + 2u];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) return 0;
        cp = ((uint32_t)(b0 & 0x0Fu) << 12) |
             ((uint32_t)(b1 & 0x3Fu) << 6) |
             (uint32_t)(b2 & 0x3Fu);
        if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) return 0;
        *outCp = cp;
        *pos = p + 3u;
        return 1;
    }
    if ((b0 & 0xF8u) == 0xF0u) {
        BYTE b1, b2, b3;
        uint32_t cp;
        if (p + 3u >= len) return 0;
        b1 = src[p + 1u];
        b2 = src[p + 2u];
        b3 = src[p + 3u];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u ||
            (b3 & 0xC0u) != 0x80u) return 0;
        cp = ((uint32_t)(b0 & 0x07u) << 18) |
             ((uint32_t)(b1 & 0x3Fu) << 12) |
             ((uint32_t)(b2 & 0x3Fu) << 6) |
             (uint32_t)(b3 & 0x3Fu);
        if (cp < 0x10000u || cp > 0x10FFFFu) return 0;
        *outCp = cp;
        *pos = p + 4u;
        return 1;
    }
    return 0;
}

INTERNAL int ws_utf8_put(WS_BUF *b, uint32_t cp) {
    if (cp <= 0x7Fu) {
        ws_buf_put(b, (BYTE)cp);
        return 1;
    }
    if (cp <= 0x7FFu) {
        ws_buf_put(b, (BYTE)(0xC0u | (cp >> 6)));
        ws_buf_put(b, (BYTE)(0x80u | (cp & 0x3Fu)));
        return 1;
    }
    if (cp <= 0xFFFFu) {
        if (cp >= 0xD800u && cp <= 0xDFFFu) return 0;
        ws_buf_put(b, (BYTE)(0xE0u | (cp >> 12)));
        ws_buf_put(b, (BYTE)(0x80u | ((cp >> 6) & 0x3Fu)));
        ws_buf_put(b, (BYTE)(0x80u | (cp & 0x3Fu)));
        return 1;
    }
    if (cp <= 0x10FFFFu) {
        ws_buf_put(b, (BYTE)(0xF0u | (cp >> 18)));
        ws_buf_put(b, (BYTE)(0x80u | ((cp >> 12) & 0x3Fu)));
        ws_buf_put(b, (BYTE)(0x80u | ((cp >> 6) & 0x3Fu)));
        ws_buf_put(b, (BYTE)(0x80u | (cp & 0x3Fu)));
        return 1;
    }
    return 0;
}

INTERNAL int ws_parse_hex4(const BYTE *src, ULONG pos, ULONG len, uint32_t *out) {
    int h0, h1, h2, h3;
    if (pos + 4u > len) return 0;
    h0 = ws_hex_val(src[pos]);
    h1 = ws_hex_val(src[pos + 1u]);
    h2 = ws_hex_val(src[pos + 2u]);
    h3 = ws_hex_val(src[pos + 3u]);
    if (h0 < 0 || h1 < 0 || h2 < 0 || h3 < 0) return 0;
    *out = ((uint32_t)h0 << 12) | ((uint32_t)h1 << 8) |
           ((uint32_t)h2 << 4) | (uint32_t)h3;
    return 1;
}

typedef struct WS_JSON_CTX {
    const BYTE    *src;
    ULONG          len;
    ULONG          pos;
    ULONG          maxDepth;
    WS_JSON_TOKEN *tokens;
    ULONG          maxTokens;
    ULONG          tokenCount;
    BOOL           tokenOverflow;
    ULONG          errorOffset;
} WS_JSON_CTX;

INTERNAL void ws_json_emit(
    WS_JSON_CTX *ctx,
    ULONG type,
    ULONG offset,
    ULONG length)
{
    if (ctx->tokens) {
        if (ctx->tokenCount < ctx->maxTokens) {
            ctx->tokens[ctx->tokenCount].type = type;
            ctx->tokens[ctx->tokenCount].offset = offset;
            ctx->tokens[ctx->tokenCount].length = length;
        } else {
            ctx->tokenOverflow = TRUE;
        }
    }
    ctx->tokenCount++;
}

INTERNAL void ws_json_skip_ws(WS_JSON_CTX *ctx) {
    while (ctx->pos < ctx->len && ws_is_json_ws(ctx->src[ctx->pos])) {
        ctx->pos++;
    }
}

INTERNAL int ws_json_parse_string(WS_JSON_CTX *ctx) {
    ULONG start = ctx->pos;
    if (ctx->pos >= ctx->len || ctx->src[ctx->pos] != '"') {
        ctx->errorOffset = ctx->pos;
        return 0;
    }
    ctx->pos++;
    while (ctx->pos < ctx->len) {
        BYTE c = ctx->src[ctx->pos];
        if (c == '"') {
            ctx->pos++;
            ws_json_emit(ctx, WS_JSON_TOK_STRING, start, ctx->pos - start);
            return 1;
        }
        if (c < 0x20u) {
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        if (c == '\\') {
            BYTE esc;
            ctx->pos++;
            if (ctx->pos >= ctx->len) {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            esc = ctx->src[ctx->pos++];
            if (esc == '"' || esc == '\\' || esc == '/' || esc == 'b' ||
                esc == 'f' || esc == 'n' || esc == 'r' || esc == 't') {
                continue;
            }
            if (esc == 'u') {
                uint32_t u1 = 0, u2 = 0;
                if (!ws_parse_hex4(ctx->src, ctx->pos, ctx->len, &u1)) {
                    ctx->errorOffset = ctx->pos;
                    return 0;
                }
                ctx->pos += 4u;
                if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
                    /* Unpaired low surrogate */
                    ctx->errorOffset = ctx->pos - 4u;
                    return 0;
                }
                if (u1 >= 0xD800u && u1 <= 0xDBFFu) {
                    if (ctx->pos + 6u > ctx->len ||
                        ctx->src[ctx->pos] != '\\' ||
                        ctx->src[ctx->pos + 1u] != 'u' ||
                        !ws_parse_hex4(ctx->src, ctx->pos + 2u, ctx->len, &u2) ||
                        u2 < 0xDC00u || u2 > 0xDFFFu) {
                        ctx->errorOffset = ctx->pos;
                        return 0;
                    }
                    ctx->pos += 6u;
                }
                continue;
            }
            ctx->errorOffset = ctx->pos - 1u;
            return 0;
        }
        if (c < 0x80u) {
            ctx->pos++;
        } else {
            uint32_t cp = 0;
            ULONG save = ctx->pos;
            if (!ws_utf8_next(ctx->src, ctx->len, &ctx->pos, &cp)) {
                ctx->errorOffset = save;
                return 0;
            }
        }
    }
    ctx->errorOffset = start;
    return 0;
}

INTERNAL int ws_json_parse_number(WS_JSON_CTX *ctx) {
    ULONG start = ctx->pos;
    if (ctx->pos < ctx->len && ctx->src[ctx->pos] == '-') ctx->pos++;
    if (ctx->pos >= ctx->len) {
        ctx->errorOffset = ctx->pos;
        return 0;
    }
    if (ctx->src[ctx->pos] == '0') {
        ctx->pos++;
        if (ctx->pos < ctx->len && ws_is_digit(ctx->src[ctx->pos])) {
            ctx->errorOffset = ctx->pos;
            return 0;
        }
    } else if (ctx->src[ctx->pos] >= '1' && ctx->src[ctx->pos] <= '9') {
        ctx->pos++;
        while (ctx->pos < ctx->len && ws_is_digit(ctx->src[ctx->pos])) ctx->pos++;
    } else {
        ctx->errorOffset = ctx->pos;
        return 0;
    }
    if (ctx->pos < ctx->len && ctx->src[ctx->pos] == '.') {
        ctx->pos++;
        if (ctx->pos >= ctx->len || !ws_is_digit(ctx->src[ctx->pos])) {
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        while (ctx->pos < ctx->len && ws_is_digit(ctx->src[ctx->pos])) ctx->pos++;
    }
    if (ctx->pos < ctx->len &&
        (ctx->src[ctx->pos] == 'e' || ctx->src[ctx->pos] == 'E')) {
        ctx->pos++;
        if (ctx->pos < ctx->len &&
            (ctx->src[ctx->pos] == '+' || ctx->src[ctx->pos] == '-')) {
            ctx->pos++;
        }
        if (ctx->pos >= ctx->len || !ws_is_digit(ctx->src[ctx->pos])) {
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        while (ctx->pos < ctx->len && ws_is_digit(ctx->src[ctx->pos])) ctx->pos++;
    }
    ws_json_emit(ctx, WS_JSON_TOK_NUMBER, start, ctx->pos - start);
    return 1;
}

/* Iterative RFC 8259 parser with explicit container stack (no C recursion blowup) */
INTERNAL int ws_json_run(WS_JSON_CTX *ctx) {
    /* 0 = array, 1 = object */
    BYTE stack[WS_JSON_HARD_MAX_DEPTH];
    /*
     * States:
     *   0 = expecting a value
     *   1 = expecting ',' or '}' after object member value
     *   2 = expecting ',' or ']' after array element
     *   3 = expecting object key string (or '}' if empty)
     *   4 = expecting object key string (after ',', '}' forbidden)
     *   5 = expecting EOF
     */
    ULONG depth = 0;
    int state = 0;

    for (;;) {
        ws_json_skip_ws(ctx);
        if (state == 5) {
            if (ctx->pos != ctx->len) {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            return 1;
        }
        if (state == 1) {
            if (ctx->pos >= ctx->len) {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            if (ctx->src[ctx->pos] == ',') {
                ws_json_emit(ctx, WS_JSON_TOK_COMMA, ctx->pos, 1u);
                ctx->pos++;
                state = 4;
                continue;
            }
            if (ctx->src[ctx->pos] == '}') {
                ws_json_emit(ctx, WS_JSON_TOK_OBJECT_END, ctx->pos, 1u);
                ctx->pos++;
                depth--;
                state = (depth == 0u) ? 5 : (stack[depth - 1u] ? 1 : 2);
                continue;
            }
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        if (state == 2) {
            if (ctx->pos >= ctx->len) {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            if (ctx->src[ctx->pos] == ',') {
                ws_json_emit(ctx, WS_JSON_TOK_COMMA, ctx->pos, 1u);
                ctx->pos++;
                state = 0;
                continue;
            }
            if (ctx->src[ctx->pos] == ']') {
                ws_json_emit(ctx, WS_JSON_TOK_ARRAY_END, ctx->pos, 1u);
                ctx->pos++;
                depth--;
                state = (depth == 0u) ? 5 : (stack[depth - 1u] ? 1 : 2);
                continue;
            }
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        if (state == 3 || state == 4) {
            if (ctx->pos >= ctx->len) {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            if (state == 3 && ctx->src[ctx->pos] == '}') {
                ws_json_emit(ctx, WS_JSON_TOK_OBJECT_END, ctx->pos, 1u);
                ctx->pos++;
                depth--;
                state = (depth == 0u) ? 5 : (stack[depth - 1u] ? 1 : 2);
                continue;
            }
            if (!ws_json_parse_string(ctx)) return 0;
            ws_json_skip_ws(ctx);
            if (ctx->pos >= ctx->len || ctx->src[ctx->pos] != ':') {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            ws_json_emit(ctx, WS_JSON_TOK_COLON, ctx->pos, 1u);
            ctx->pos++;
            state = 0;
            continue;
        }

        /* state == 0: expecting a value (or ']' if just entered an empty array) */
        if (ctx->pos >= ctx->len) {
            ctx->errorOffset = ctx->pos;
            return 0;
        }
        {
            BYTE c = ctx->src[ctx->pos];
            if (c == ']' && depth > 0u && stack[depth - 1u] == 0u &&
                ctx->tokenCount > 0u) {
                /* Allow empty array only right after '[' (never trailing comma) */
                ULONG prevPos = ctx->pos - 1u;
                while (prevPos > 0u && ws_is_json_ws(ctx->src[prevPos])) prevPos--;
                if (ctx->src[prevPos] == '[') {
                    ws_json_emit(ctx, WS_JSON_TOK_ARRAY_END, ctx->pos, 1u);
                    ctx->pos++;
                    depth--;
                    state = (depth == 0u) ? 5 : (stack[depth - 1u] ? 1 : 2);
                    continue;
                }
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            if (c == '{') {
                if (depth >= ctx->maxDepth) {
                    ctx->errorOffset = ctx->pos;
                    return 0;
                }
                ws_json_emit(ctx, WS_JSON_TOK_OBJECT_START, ctx->pos, 1u);
                ctx->pos++;
                stack[depth++] = 1u;
                state = 3;
                continue;
            }
            if (c == '[') {
                if (depth >= ctx->maxDepth) {
                    ctx->errorOffset = ctx->pos;
                    return 0;
                }
                ws_json_emit(ctx, WS_JSON_TOK_ARRAY_START, ctx->pos, 1u);
                ctx->pos++;
                stack[depth++] = 0u;
                state = 0;
                continue;
            }
            if (c == '"') {
                if (!ws_json_parse_string(ctx)) return 0;
            } else if (c == '-' || ws_is_digit(c)) {
                if (!ws_json_parse_number(ctx)) return 0;
            } else if (c == 't' && ctx->pos + 4u <= ctx->len &&
                       ws_memeq(&ctx->src[ctx->pos], "true", 4u)) {
                ws_json_emit(ctx, WS_JSON_TOK_TRUE, ctx->pos, 4u);
                ctx->pos += 4u;
            } else if (c == 'f' && ctx->pos + 5u <= ctx->len &&
                       ws_memeq(&ctx->src[ctx->pos], "false", 5u)) {
                ws_json_emit(ctx, WS_JSON_TOK_FALSE, ctx->pos, 5u);
                ctx->pos += 5u;
            } else if (c == 'n' && ctx->pos + 4u <= ctx->len &&
                       ws_memeq(&ctx->src[ctx->pos], "null", 4u)) {
                ws_json_emit(ctx, WS_JSON_TOK_NULL, ctx->pos, 4u);
                ctx->pos += 4u;
            } else {
                ctx->errorOffset = ctx->pos;
                return 0;
            }
            state = (depth == 0u) ? 5 : (stack[depth - 1u] ? 1 : 2);
        }
    }
}

WASM_EXPORT HRESULT WsJsonValidate(
    const BYTE *json,
    ULONG jsonLen,
    ULONG maxDepth,
    ULONG *outTokenCount,
    ULONG *outErrorOffset,
    WS_ERROR *error)
{
    WS_JSON_CTX ctx;
    if (!json) return E_POINTER;
    ws_zero(&ctx, sizeof(ctx));
    ctx.src = json;
    ctx.len = jsonLen;
    ctx.maxDepth = (maxDepth == 0u) ? WS_JSON_DEFAULT_DEPTH : maxDepth;
    if (ctx.maxDepth > WS_JSON_HARD_MAX_DEPTH) {
        ctx.maxDepth = WS_JSON_HARD_MAX_DEPTH;
    }

    if (!ws_json_run(&ctx)) {
        if (outTokenCount) *outTokenCount = ctx.tokenCount;
        if (outErrorOffset) *outErrorOffset = ctx.errorOffset;
        ws_set_err_ascii(error, "WsJsonValidate: invalid JSON");
        return WS_E_INVALID_FORMAT;
    }
    if (outTokenCount) *outTokenCount = ctx.tokenCount;
    if (outErrorOffset) *outErrorOffset = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT WsJsonTokenize(
    const BYTE *json,
    ULONG jsonLen,
    ULONG maxDepth,
    WS_JSON_TOKEN *tokens,
    ULONG maxTokens,
    ULONG *outCount,
    ULONG *outErrorOffset,
    WS_ERROR *error)
{
    WS_JSON_CTX ctx;
    if (!json || !outCount) return E_POINTER;
    *outCount = 0u;
    ws_zero(&ctx, sizeof(ctx));
    ctx.src = json;
    ctx.len = jsonLen;
    ctx.maxDepth = (maxDepth == 0u) ? WS_JSON_DEFAULT_DEPTH : maxDepth;
    if (ctx.maxDepth > WS_JSON_HARD_MAX_DEPTH) {
        ctx.maxDepth = WS_JSON_HARD_MAX_DEPTH;
    }
    ctx.tokens = tokens;
    ctx.maxTokens = maxTokens;

    if (!ws_json_run(&ctx)) {
        if (outErrorOffset) *outErrorOffset = ctx.errorOffset;
        ws_set_err_ascii(error, "WsJsonTokenize: invalid JSON");
        return WS_E_INVALID_FORMAT;
    }
    *outCount = ctx.tokenCount;
    if (outErrorOffset) *outErrorOffset = 0u;
    if (ctx.tokenOverflow) {
        ws_set_err_ascii(error, "WsJsonTokenize: token buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WsJsonUnescapeString(
    const BYTE *src,
    ULONG srcLen,
    BYTE *out,
    ULONG outCap,
    ULONG *outLen,
    WS_ERROR *error)
{
    WS_BUF b;
    ULONG i = 0;
    ULONG end = srcLen;

    if (!src || !outLen) return E_POINTER;
    *outLen = 0u;

    /* Strip surrounding quotes if present */
    if (srcLen >= 2u && src[0] == '"' && src[srcLen - 1u] == '"') {
        i = 1u;
        end = srcLen - 1u;
    }

    b.ptr = out;
    b.cap = outCap;
    b.len = 0u;
    b.overflow = FALSE;

    while (i < end) {
        BYTE c = src[i];
        if (c < 0x20u) {
            ws_set_err_ascii(error, "WsJsonUnescapeString: unescaped control char");
            return WS_E_INVALID_FORMAT;
        }
        if (c == '\\') {
            BYTE esc;
            i++;
            if (i >= end) return WS_E_INVALID_FORMAT;
            esc = src[i++];
            switch (esc) {
                case '"':  ws_buf_put(&b, '"');  break;
                case '\\': ws_buf_put(&b, '\\'); break;
                case '/':  ws_buf_put(&b, '/');  break;
                case 'b':  ws_buf_put(&b, '\b'); break;
                case 'f':  ws_buf_put(&b, '\f'); break;
                case 'n':  ws_buf_put(&b, '\n'); break;
                case 'r':  ws_buf_put(&b, '\r'); break;
                case 't':  ws_buf_put(&b, '\t'); break;
                case 'u': {
                    uint32_t u1 = 0, u2 = 0, cp;
                    if (!ws_parse_hex4(src, i, end, &u1)) {
                        return WS_E_INVALID_FORMAT;
                    }
                    i += 4u;
                    if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
                        return WS_E_INVALID_FORMAT;
                    }
                    if (u1 >= 0xD800u && u1 <= 0xDBFFu) {
                        if (i + 6u > end || src[i] != '\\' || src[i + 1u] != 'u' ||
                            !ws_parse_hex4(src, i + 2u, end, &u2) ||
                            u2 < 0xDC00u || u2 > 0xDFFFu) {
                            return WS_E_INVALID_FORMAT;
                        }
                        i += 6u;
                        cp = 0x10000u + (((u1 - 0xD800u) << 10) | (u2 - 0xDC00u));
                    } else {
                        cp = u1;
                    }
                    if (!ws_utf8_put(&b, cp)) return WS_E_INVALID_FORMAT;
                    break;
                }
                default:
                    return WS_E_INVALID_FORMAT;
            }
        } else if (c < 0x80u) {
            ws_buf_put(&b, c);
            i++;
        } else {
            uint32_t cp = 0;
            if (!ws_utf8_next(src, end, &i, &cp)) return WS_E_INVALID_FORMAT;
            if (!ws_utf8_put(&b, cp)) return WS_E_INVALID_FORMAT;
        }
    }

    *outLen = b.len;
    if (b.overflow || (b.len > 0u && !out)) {
        ws_set_err_ascii(error, "WsJsonUnescapeString: buffer too small");
        return WS_E_QUOTA_EXCEEDED;
    }
    return S_OK;
}
