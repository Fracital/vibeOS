/*
 * Modern Windows propsys.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Property System SDK contracts:
 *       propsys.h      (PROPERTYKEY, PSStringFromPropertyKey,
 *                       PSPropertyKeyFromString, PSGetPropertyKeyFromName,
 *                       PSGetNameFromPropertyKey, PSCreateMemoryPropertyStore,
 *                       IPropertyStore GetCount/GetAt/GetValue/SetValue/Commit)
 *       propvarutil.h  (InitPropVariantFrom*, PropVariantTo*,
 *                       PropVariantCompare, PropVariantCompareEx,
 *                       PropVariantChangeType, PropVariantGetElementCount,
 *                       PVCHF_*, PVCF_*)
 *       propidlbase.h  (PROPVARIANT, PropVariantInit, PropVariantClear,
 *                       PropVariantCopy, FreePropVariantArray)
 *       wtypes.h       (VT_EMPTY, VT_NULL, VT_I2, VT_I4, VT_R8, VT_BOOL,
 *                       VT_UI2, VT_UI4, VT_I8, VT_UI8, VT_LPWSTR,
 *                       VT_FILETIME, VT_CLSID, VARIANT_TRUE, VARIANT_FALSE)
 *       winerror.h     (S_OK, S_FALSE, E_*, STG_E_ACCESSDENIED,
 *                       DISP_E_TYPEMISMATCH, DISP_E_OVERFLOW,
 *                       TYPE_E_ELEMENTNOTFOUND, TYPE_E_TYPEMISMATCH,
 *                       STRSAFE_E_INSUFFICIENT_BUFFER,
 *                       HRESULT_FROM_WIN32(ERROR_ARITHMETIC_OVERFLOW))
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/boot_runtimes/cfgmgr_propsys_urlmon.rs
 *         (PropertyKey, PropValue, PropertyStore pending/committed/read_only
 *          semantics, canonical System.* PKEY definitions)
 *       src/nt/x86hle/coveragePropsys.ts & src/nt/x86hle/coveragePropsys.test.mjs
 *         (PROPVARIANT 16-byte ILP32 layout, PVCHF_ and PVCF_ flags,
 *          PropVariantChangeType/CompareEx result codes)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM / Property System types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint16_t  USHORT;
typedef int16_t   SHORT;
typedef uint16_t  WCHAR;
typedef uint16_t  VARTYPE;
typedef int16_t   VARIANT_BOOL;
typedef uint32_t  DWORD;
typedef uint32_t  UINT;
typedef uint32_t  UINT32;
typedef int32_t   INT;
typedef int32_t   INT32;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef int32_t   HRESULT;
typedef int64_t   LONGLONG;
typedef uint64_t  ULONGLONG;
typedef double    DOUBLE;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef GUID CLSID;
typedef GUID IID;

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

typedef struct {
    GUID  fmtid;
    DWORD pid;
} PROPERTYKEY;

typedef struct {
    VARTYPE vt;
    WORD    wReserved1;
    WORD    wReserved2;
    WORD    wReserved3;
    union {
        SHORT        iVal;
        LONG         lVal;
        LONGLONG     hVal;
        USHORT       uiVal;
        ULONG        ulVal;
        ULONGLONG    uhVal;
        DOUBLE       dblVal;
        VARIANT_BOOL boolVal;
        LPWSTR       pwszVal;
        FILETIME     filetime;
        CLSID       *puuid;
        uint64_t     raw64;
    } data;
} PROPVARIANT;

_Static_assert(sizeof(GUID) == 16, "GUID must be 16 bytes");
_Static_assert(sizeof(FILETIME) == 8, "FILETIME must be 8 bytes");
_Static_assert(sizeof(PROPERTYKEY) == 20, "PROPERTYKEY must be 20 bytes");
_Static_assert(sizeof(PROPVARIANT) == 16, "PROPVARIANT must be 16 bytes on ILP32");

#define TRUE          1
#define FALSE         0
#define VARIANT_TRUE  ((VARIANT_BOOL)-1)
#define VARIANT_FALSE ((VARIANT_BOOL)0)

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                           ((HRESULT)0x00000000L)
#define S_FALSE                        ((HRESULT)0x00000001L)
#define E_NOTIMPL                      ((HRESULT)0x80004001L)
#define E_NOINTERFACE                  ((HRESULT)0x80004002L)
#define E_POINTER                      ((HRESULT)0x80004003L)
#define E_FAIL                         ((HRESULT)0x80004005L)
#define E_ACCESSDENIED                 ((HRESULT)0x80070005L)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000EL)
#define E_INVALIDARG                   ((HRESULT)0x80070057L)
#define STG_E_ACCESSDENIED             ((HRESULT)0x80030005L)
#define DISP_E_TYPEMISMATCH            ((HRESULT)0x80020005L)
#define DISP_E_OVERFLOW                ((HRESULT)0x8002000AL)
#define TYPE_E_ELEMENTNOTFOUND         ((HRESULT)0x8002802BL)
#define TYPE_E_TYPEMISMATCH            ((HRESULT)0x80028CA0L)
#define STRSAFE_E_INSUFFICIENT_BUFFER  ((HRESULT)0x8007007AL)
#define HR_ARITHMETIC_OVERFLOW         ((HRESULT)0x80070216L)

/* ---- VARTYPE constants (wtypes.h / propidlbase.h) ---- */

#define VT_EMPTY    0u
#define VT_NULL     1u
#define VT_I2       2u
#define VT_I4       3u
#define VT_R8       5u
#define VT_BOOL     11u
#define VT_UI2      18u
#define VT_UI4      19u
#define VT_I8       20u
#define VT_UI8      21u
#define VT_LPWSTR   31u
#define VT_FILETIME 64u
#define VT_CLSID    72u

/* ---- Flags (propvarutil.h) ---- */

#define PVCHF_DEFAULT                  0x0000u
#define PVCHF_ALPHABOOL                0x0002u
#define PVCHF_NOHEXSTRING              0x0010u

#define PVCF_DEFAULT                   0x00000000u
#define PVCF_TREATEMPTYASGREATERTHAN   0x00000001u
#define PVCF_USESTRCMP                 0x00000002u
#define PVCF_USESTRCMPC                0x00000004u
#define PVCF_USESTRCMPI                0x00000008u
#define PVCF_USESTRCMPIC               0x00000010u

/* PSTF_* flags for PropVariantToFileTime */
#define PSTF_UTC                       0x00000000u
#define PSTF_LOCAL                     0x00000001u

/* Filetime epoch offset: 1601-01-01 to 1970-01-01 in 100ns ticks */
#define FT_UNIX_EPOCH                  116444736000000000ULL
#define FT_TICKS_PER_SECOND            10000000ULL
#define FT_TICKS_PER_DAY               864000000000ULL

#define PS_INT16_MIN   (-32768)
#define PS_INT16_MAX   32767
#define PS_UINT16_MAX  65535u
#define PS_INT32_MIN   (-2147483647L - 1L)
#define PS_INT32_MAX   2147483647L
#define PS_UINT32_MAX  4294967295UL
#define PS_INT64_MIN   (-9223372036854775807LL - 1LL)
#define PS_INT64_MAX   9223372036854775807LL
#define PS_UINT64_MAX  18446744073709551615ULL

/* ---- Freestanding memory routines (avoid implicit libc imports) ---- */

void *memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

void *memset(void *dst, int val, size_t n) {
    BYTE *d = (BYTE *)dst;
    BYTE b = (BYTE)val;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = b;
    }
    return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    if (d == s || n == 0) {
        return dst;
    }
    if (d < s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
    return dst;
}

static void ps_zero(void *dst, size_t n) {
    BYTE *d = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static void ps_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static BOOL ps_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Static coalescing pool allocator (for LPWSTR and CLSID payloads) ---- */

#define PS_HEAP_SIZE (262144u) /* 256 KiB */
#define PS_HEAP_MAGIC 0x50534842u /* "PSHB" */

typedef struct {
    uint32_t magic;
    uint32_t size;   /* payload bytes, 8-byte aligned */
    uint32_t used;   /* 1 = allocated, 0 = free */
    uint32_t pad;
} PsHeapBlock;

static _Alignas(8) BYTE g_ps_heap[PS_HEAP_SIZE];
static BOOL g_ps_heap_init = FALSE;
static uint32_t g_ps_heap_used_bytes = 0;

static void ps_heap_ensure_init(void) {
    if (!g_ps_heap_init) {
        PsHeapBlock *first = (PsHeapBlock *)g_ps_heap;
        first->magic = PS_HEAP_MAGIC;
        first->size = PS_HEAP_SIZE - (uint32_t)sizeof(PsHeapBlock);
        first->used = 0;
        first->pad = 0;
        g_ps_heap_used_bytes = 0;
        g_ps_heap_init = TRUE;
    }
}

WASM_EXPORT void *PSAlloc(uint32_t bytes) {
    uint32_t aligned;
    uint32_t off = 0;
    ps_heap_ensure_init();
    if (bytes == 0) {
        bytes = 8;
    }
    aligned = (bytes + 7u) & ~7u;
    while (off + (uint32_t)sizeof(PsHeapBlock) <= PS_HEAP_SIZE) {
        PsHeapBlock *blk = (PsHeapBlock *)(g_ps_heap + off);
        if (blk->magic != PS_HEAP_MAGIC) {
            return NULL;
        }
        if (!blk->used && blk->size >= aligned) {
            uint32_t rem = blk->size - aligned;
            if (rem >= (uint32_t)sizeof(PsHeapBlock) + 8u) {
                PsHeapBlock *next = (PsHeapBlock *)(g_ps_heap + off + (uint32_t)sizeof(PsHeapBlock) + aligned);
                next->magic = PS_HEAP_MAGIC;
                next->size = rem - (uint32_t)sizeof(PsHeapBlock);
                next->used = 0;
                next->pad = 0;
                blk->size = aligned;
            }
            blk->used = 1;
            g_ps_heap_used_bytes += blk->size;
            return (void *)(g_ps_heap + off + (uint32_t)sizeof(PsHeapBlock));
        }
        off += (uint32_t)sizeof(PsHeapBlock) + blk->size;
    }
    return NULL;
}

WASM_EXPORT void PSFree(void *ptr) {
    uint32_t base_off;
    uint32_t off = 0;
    PsHeapBlock *target;
    if (ptr == NULL) {
        return;
    }
    ps_heap_ensure_init();
    if ((BYTE *)ptr < g_ps_heap + sizeof(PsHeapBlock) ||
        (BYTE *)ptr >= g_ps_heap + PS_HEAP_SIZE) {
        return;
    }
    base_off = (uint32_t)((BYTE *)ptr - g_ps_heap) - (uint32_t)sizeof(PsHeapBlock);
    target = (PsHeapBlock *)(g_ps_heap + base_off);
    if (target->magic != PS_HEAP_MAGIC || !target->used) {
        return;
    }
    target->used = 0;
    if (g_ps_heap_used_bytes >= target->size) {
        g_ps_heap_used_bytes -= target->size;
    } else {
        g_ps_heap_used_bytes = 0;
    }
    /* Coalesce adjacent free blocks. */
    while (off + (uint32_t)sizeof(PsHeapBlock) <= PS_HEAP_SIZE) {
        PsHeapBlock *blk = (PsHeapBlock *)(g_ps_heap + off);
        uint32_t next_off;
        if (blk->magic != PS_HEAP_MAGIC) {
            break;
        }
        next_off = off + (uint32_t)sizeof(PsHeapBlock) + blk->size;
        if (!blk->used && next_off + (uint32_t)sizeof(PsHeapBlock) <= PS_HEAP_SIZE) {
            PsHeapBlock *next = (PsHeapBlock *)(g_ps_heap + next_off);
            if (next->magic == PS_HEAP_MAGIC && !next->used) {
                blk->size += (uint32_t)sizeof(PsHeapBlock) + next->size;
                next->magic = 0;
                continue;
            }
        }
        off = next_off;
    }
}

WASM_EXPORT uint32_t PSPoolBytesUsed(void) {
    ps_heap_ensure_init();
    return g_ps_heap_used_bytes;
}

/* ---- UTF-16 / ASCII string helpers ---- */

static UINT ps_wlen(LPCWSTR s) {
    UINT n = 0;
    if (s == NULL) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static UINT ps_alen(const char *s) {
    UINT n = 0;
    if (s == NULL) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static WCHAR ps_wtolower(WCHAR c) {
    if (c >= 'A' && c <= 'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

static BOOL ps_is_space(WCHAR c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static BOOL ps_is_digit(WCHAR c) {
    return c >= '0' && c <= '9';
}

static int ps_hex_val(WCHAR c) {
    if (c >= '0' && c <= '9') {
        return (int)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (int)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (int)(c - 'A' + 10);
    }
    return -1;
}

static WCHAR ps_hex_upper(uint32_t v) {
    v &= 0xFu;
    return (WCHAR)(v < 10u ? ('0' + v) : ('A' + (v - 10u)));
}

static LPWSTR ps_wstrdup(LPCWSTR s) {
    UINT len = (s != NULL) ? ps_wlen(s) : 0u;
    LPWSTR out = (LPWSTR)PSAlloc((len + 1u) * 2u);
    UINT i;
    if (out == NULL) {
        return NULL;
    }
    for (i = 0; i < len; i++) {
        out[i] = s[i];
    }
    out[len] = 0;
    return out;
}

static LPWSTR ps_wstrdup_ascii(const char *s) {
    UINT len = (s != NULL) ? ps_alen(s) : 0u;
    LPWSTR out = (LPWSTR)PSAlloc((len + 1u) * 2u);
    UINT i;
    if (out == NULL) {
        return NULL;
    }
    for (i = 0; i < len; i++) {
        out[i] = (WCHAR)(BYTE)s[i];
    }
    out[len] = 0;
    return out;
}

static INT ps_wstrcmp(LPCWSTR a, LPCWSTR b, BOOL ignore_case) {
    UINT i = 0;
    if (a == NULL) {
        a = (LPCWSTR)L"";
    }
    if (b == NULL) {
        b = (LPCWSTR)L"";
    }
    for (;;) {
        WCHAR ca = a[i];
        WCHAR cb = b[i];
        if (ignore_case) {
            ca = ps_wtolower(ca);
            cb = ps_wtolower(cb);
        }
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0) {
            return 0;
        }
        i++;
    }
}

static BOOL ps_weq_ascii_ci(LPCWSTR w, const char *a) {
    UINT i = 0;
    if (w == NULL || a == NULL) {
        return FALSE;
    }
    for (;;) {
        WCHAR cw = ps_wtolower(w[i]);
        WCHAR ca = ps_wtolower((WCHAR)(BYTE)a[i]);
        if (cw != ca) {
            return FALSE;
        }
        if (cw == 0) {
            return TRUE;
        }
        i++;
    }
}

static HRESULT ps_copy_wstr_buf(LPCWSTR src, LPWSTR dst, UINT cch) {
    UINT len;
    UINT copy_len;
    UINT i;
    if (dst == NULL || cch == 0) {
        return E_INVALIDARG;
    }
    len = (src != NULL) ? ps_wlen(src) : 0u;
    if (len + 1u <= cch) {
        copy_len = len;
    } else {
        copy_len = cch - 1u;
    }
    for (i = 0; i < copy_len; i++) {
        dst[i] = src[i];
    }
    dst[copy_len] = 0;
    return (len + 1u > cch) ? STRSAFE_E_INSUFFICIENT_BUFFER : S_OK;
}

/* ---- GUID formatting and parsing ---- */

static void ps_write_hex(WCHAR *out, uint32_t val, UINT digits) {
    UINT i;
    for (i = 0; i < digits; i++) {
        out[digits - 1u - i] = ps_hex_upper(val >> (i * 4u));
    }
}

/* Formats GUID as "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}" (38 chars + NUL). */
static void ps_guid_to_wstr(const GUID *g, WCHAR out[39]) {
    ps_write_hex(&out[1], g->Data1, 8);
    ps_write_hex(&out[10], g->Data2, 4);
    ps_write_hex(&out[15], g->Data3, 4);
    ps_write_hex(&out[20], g->Data4[0], 2);
    ps_write_hex(&out[22], g->Data4[1], 2);
    ps_write_hex(&out[25], g->Data4[2], 2);
    ps_write_hex(&out[27], g->Data4[3], 2);
    ps_write_hex(&out[29], g->Data4[4], 2);
    ps_write_hex(&out[31], g->Data4[5], 2);
    ps_write_hex(&out[33], g->Data4[6], 2);
    ps_write_hex(&out[35], g->Data4[7], 2);
    out[0] = '{';
    out[9] = '-';
    out[14] = '-';
    out[19] = '-';
    out[24] = '-';
    out[37] = '}';
    out[38] = 0;
}

static BOOL ps_parse_hex_u32(LPCWSTR s, UINT digits, uint32_t *out) {
    uint32_t v = 0;
    UINT i;
    for (i = 0; i < digits; i++) {
        int d = ps_hex_val(s[i]);
        if (d < 0) {
            return FALSE;
        }
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return TRUE;
}

/* Parses "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}" starting at s. */
static BOOL ps_parse_guid_prefix(LPCWSTR s, GUID *g, UINT *consumed) {
    uint32_t d1, d2, d3, b;
    UINT i;
    if (s == NULL || g == NULL) {
        return FALSE;
    }
    if (s[0] != '{' || s[9] != '-' || s[14] != '-' || s[19] != '-' || s[24] != '-' || s[37] != '}') {
        return FALSE;
    }
    if (!ps_parse_hex_u32(&s[1], 8, &d1) ||
        !ps_parse_hex_u32(&s[10], 4, &d2) ||
        !ps_parse_hex_u32(&s[15], 4, &d3)) {
        return FALSE;
    }
    g->Data1 = d1;
    g->Data2 = (WORD)d2;
    g->Data3 = (WORD)d3;
    if (!ps_parse_hex_u32(&s[20], 2, &b)) {
        return FALSE;
    }
    g->Data4[0] = (BYTE)b;
    if (!ps_parse_hex_u32(&s[22], 2, &b)) {
        return FALSE;
    }
    g->Data4[1] = (BYTE)b;
    for (i = 0; i < 6; i++) {
        if (!ps_parse_hex_u32(&s[25 + i * 2], 2, &b)) {
            return FALSE;
        }
        g->Data4[2 + i] = (BYTE)b;
    }
    if (consumed != NULL) {
        *consumed = 38;
    }
    return TRUE;
}

static INT ps_guid_cmp(const GUID *a, const GUID *b) {
    if (a->Data1 != b->Data1) {
        return (a->Data1 < b->Data1) ? -1 : 1;
    }
    if (a->Data2 != b->Data2) {
        return (a->Data2 < b->Data2) ? -1 : 1;
    }
    if (a->Data3 != b->Data3) {
        return (a->Data3 < b->Data3) ? -1 : 1;
    }
    for (UINT i = 0; i < 8; i++) {
        if (a->Data4[i] != b->Data4[i]) {
            return (a->Data4[i] < b->Data4[i]) ? -1 : 1;
        }
    }
    return 0;
}

/* ---- Canonical property table (cfgmgr_propsys_urlmon.rs) ---- */

typedef struct {
    const char *name;
    PROPERTYKEY key;
} PsCanonicalProp;

#define FMTID_STORAGE_INIT        { 0xb725f130u, 0x47efu, 0x101au, { 0xa5, 0xf1, 0x02, 0x60, 0x8c, 0x9e, 0xeb, 0xac } }
#define FMTID_SHELL_DETAILS_INIT  { 0x28636aa6u, 0x953du, 0x11d2u, { 0xb5, 0xd6, 0x00, 0xc0, 0x4f, 0xd9, 0x18, 0xd0 } }
#define FMTID_APP_USER_MODEL_INIT { 0x9f4c2855u, 0x9f79u, 0x4b39u, { 0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3 } }
#define FMTID_SUMMARY_INFO_INIT   { 0xf29f85e0u, 0x4ff9u, 0x1068u, { 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9 } }
#define FMTID_ITEM_PATH_INIT      { 0xe3e0584cu, 0xb788u, 0x4a5au, { 0xbb, 0x20, 0x7f, 0x5a, 0x44, 0xc9, 0xac, 0xdd } }
#define FMTID_KIND_INIT           { 0x1e3ee840u, 0xbc2bu, 0x476cu, { 0x82, 0x37, 0x2a, 0xcd, 0x1a, 0x83, 0x9b, 0x22 } }

static const PsCanonicalProp g_canonical_props[] = {
    { "System.ItemTypeText",                             { FMTID_STORAGE_INIT,        4u } },
    { "System.ItemNameDisplay",                          { FMTID_STORAGE_INIT,       10u } },
    { "System.Size",                                     { FMTID_STORAGE_INIT,       12u } },
    { "System.DateModified",                             { FMTID_STORAGE_INIT,       14u } },
    { "System.DateCreated",                              { FMTID_STORAGE_INIT,       15u } },
    { "System.ItemType",                                 { FMTID_SHELL_DETAILS_INIT, 11u } },
    { "System.ItemPathDisplay",                          { FMTID_ITEM_PATH_INIT,      7u } },
    { "System.AppUserModel.RelaunchCommand",             { FMTID_APP_USER_MODEL_INIT, 2u } },
    { "System.AppUserModel.RelaunchDisplayNameResource", { FMTID_APP_USER_MODEL_INIT, 4u } },
    { "System.AppUserModel.ID",                          { FMTID_APP_USER_MODEL_INIT, 5u } },
    { "System.Title",                                    { FMTID_SUMMARY_INFO_INIT,   2u } },
    { "System.Author",                                   { FMTID_SUMMARY_INFO_INIT,   4u } },
    { "System.Kind",                                     { FMTID_KIND_INIT,           3u } },
};

#define PS_CANONICAL_COUNT (sizeof(g_canonical_props) / sizeof(g_canonical_props[0]))

/* ---- PROPERTYKEY exports ---- */

WASM_EXPORT BOOL IsEqualPropertyKey(const PROPERTYKEY *a, const PROPERTYKEY *b) {
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    return (a->pid == b->pid && ps_memeq(&a->fmtid, &b->fmtid, sizeof(GUID))) ? TRUE : FALSE;
}

static INT ps_pkey_cmp(const PROPERTYKEY *a, const PROPERTYKEY *b) {
    INT g = ps_guid_cmp(&a->fmtid, &b->fmtid);
    if (g != 0) {
        return g;
    }
    if (a->pid != b->pid) {
        return (a->pid < b->pid) ? -1 : 1;
    }
    return 0;
}

static UINT ps_u64_to_wstr(ULONGLONG v, WCHAR *buf) {
    WCHAR tmp[24];
    UINT n = 0;
    UINT i;
    if (v == 0) {
        buf[0] = '0';
        buf[1] = 0;
        return 1;
    }
    while (v > 0) {
        tmp[n++] = (WCHAR)('0' + (v % 10ULL));
        v /= 10ULL;
    }
    for (i = 0; i < n; i++) {
        buf[i] = tmp[n - 1u - i];
    }
    buf[n] = 0;
    return n;
}

static UINT ps_i64_to_wstr(LONGLONG v, WCHAR *buf) {
    if (v < 0) {
        ULONGLONG mag = (ULONGLONG)(-(v + 1LL)) + 1ULL;
        buf[0] = '-';
        return 1u + ps_u64_to_wstr(mag, buf + 1);
    }
    return ps_u64_to_wstr((ULONGLONG)v, buf);
}

WASM_EXPORT HRESULT PSStringFromPropertyKey(const PROPERTYKEY *pkey, LPWSTR psz, UINT cch) {
    WCHAR tmp[64];
    WCHAR pid_buf[16];
    UINT i;
    UINT pid_len;
    if (pkey == NULL || psz == NULL || cch == 0) {
        return E_INVALIDARG;
    }
    ps_guid_to_wstr(&pkey->fmtid, tmp);
    tmp[38] = ' ';
    pid_len = ps_u64_to_wstr((ULONGLONG)pkey->pid, pid_buf);
    for (i = 0; i < pid_len; i++) {
        tmp[39u + i] = pid_buf[i];
    }
    tmp[39u + pid_len] = 0;
    return ps_copy_wstr_buf(tmp, psz, cch);
}

WASM_EXPORT HRESULT PSPropertyKeyFromString(LPCWSTR pszString, PROPERTYKEY *pkey) {
    UINT i = 0;
    UINT consumed = 0;
    GUID g;
    ULONGLONG pid = 0;
    BOOL saw_digit = FALSE;
    if (pszString == NULL || pkey == NULL) {
        return E_INVALIDARG;
    }
    ps_zero(pkey, sizeof(*pkey));
    while (ps_is_space(pszString[i])) {
        i++;
    }
    if (!ps_parse_guid_prefix(&pszString[i], &g, &consumed)) {
        return E_INVALIDARG;
    }
    i += consumed;
    while (ps_is_space(pszString[i])) {
        i++;
    }
    /* Accept optional comma or plain whitespace separator per SDK docs. */
    if (pszString[i] == ',') {
        i++;
        while (ps_is_space(pszString[i])) {
            i++;
        }
    }
    while (ps_is_digit(pszString[i])) {
        ULONGLONG d = (ULONGLONG)(pszString[i] - '0');
        if (pid > (PS_UINT32_MAX - d) / 10ULL) {
            return E_INVALIDARG;
        }
        pid = pid * 10ULL + d;
        saw_digit = TRUE;
        i++;
    }
    if (!saw_digit) {
        return E_INVALIDARG;
    }
    while (ps_is_space(pszString[i])) {
        i++;
    }
    if (pszString[i] != 0) {
        return E_INVALIDARG;
    }
    pkey->fmtid = g;
    pkey->pid = (DWORD)pid;
    return S_OK;
}

WASM_EXPORT HRESULT PSGetPropertyKeyFromName(LPCWSTR pszName, PROPERTYKEY *ppropkey) {
    UINT i;
    UINT start = 0;
    UINT end;
    WCHAR trimmed[128];
    if (pszName == NULL || ppropkey == NULL) {
        return E_INVALIDARG;
    }
    while (ps_is_space(pszName[start])) {
        start++;
    }
    end = start + ps_wlen(&pszName[start]);
    while (end > start && ps_is_space(pszName[end - 1u])) {
        end--;
    }
    if (end == start || (end - start) >= 128u) {
        return TYPE_E_ELEMENTNOTFOUND;
    }
    for (i = 0; i < end - start; i++) {
        trimmed[i] = pszName[start + i];
    }
    trimmed[end - start] = 0;
    for (i = 0; i < PS_CANONICAL_COUNT; i++) {
        if (ps_weq_ascii_ci(trimmed, g_canonical_props[i].name)) {
            *ppropkey = g_canonical_props[i].key;
            return S_OK;
        }
    }
    return TYPE_E_ELEMENTNOTFOUND;
}

WASM_EXPORT HRESULT PSGetNameFromPropertyKey(const PROPERTYKEY *propkey, LPWSTR *ppszCanonicalName) {
    UINT i;
    if (propkey == NULL || ppszCanonicalName == NULL) {
        return E_INVALIDARG;
    }
    *ppszCanonicalName = NULL;
    for (i = 0; i < PS_CANONICAL_COUNT; i++) {
        if (IsEqualPropertyKey(propkey, &g_canonical_props[i].key)) {
            LPWSTR s = ps_wstrdup_ascii(g_canonical_props[i].name);
            if (s == NULL) {
                return E_OUTOFMEMORY;
            }
            *ppszCanonicalName = s;
            return S_OK;
        }
    }
    return TYPE_E_ELEMENTNOTFOUND;
}

/* ---- FILETIME / ISO-8601 UTC formatting and parsing ---- */

static ULONGLONG ps_ft_to_u64(const FILETIME *ft) {
    return ((ULONGLONG)ft->dwHighDateTime << 32) | (ULONGLONG)ft->dwLowDateTime;
}

static void ps_u64_to_ft(ULONGLONG v, FILETIME *ft) {
    ft->dwLowDateTime = (DWORD)(v & 0xFFFFFFFFULL);
    ft->dwHighDateTime = (DWORD)(v >> 32);
}

/* Civil date from Unix days (Howard Hinnant algorithm). */
static void ps_civil_from_days(int64_t z, int *y, UINT *m, UINT *d) {
    int64_t era;
    uint64_t doe, yoe, doy, mp;
    z += 719468;
    era = (z >= 0 ? z : z - 146096) / 146097;
    doe = (uint64_t)(z - era * 146097);
    yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    *y = (int)((int64_t)yoe + era * 400);
    doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    mp = (5 * doy + 2) / 153;
    *d = (UINT)(doy - (153 * mp + 2) / 5 + 1);
    *m = (UINT)(mp + (mp < 10 ? 3 : -9));
    if (*m <= 2) {
        *y += 1;
    }
}

static void ps_write_dec_pad(WCHAR *out, UINT v, UINT digits) {
    UINT i;
    for (i = 0; i < digits; i++) {
        out[digits - 1u - i] = (WCHAR)('0' + (v % 10u));
        v /= 10u;
    }
}

static void ps_ft_to_iso_wstr(ULONGLONG ft_ticks, WCHAR out[32]) {
    int64_t unix_days;
    uint64_t rem_ticks;
    uint64_t secs_in_day;
    int year;
    UINT month, day, hour, min, sec;
    if (ft_ticks >= FT_UNIX_EPOCH) {
        ULONGLONG since_unix = ft_ticks - FT_UNIX_EPOCH;
        unix_days = (int64_t)(since_unix / FT_TICKS_PER_DAY);
        rem_ticks = since_unix % FT_TICKS_PER_DAY;
    } else {
        ULONGLONG before_unix = FT_UNIX_EPOCH - ft_ticks;
        unix_days = -((int64_t)((before_unix + FT_TICKS_PER_DAY - 1ULL) / FT_TICKS_PER_DAY));
        rem_ticks = (FT_TICKS_PER_DAY - (before_unix % FT_TICKS_PER_DAY)) % FT_TICKS_PER_DAY;
    }
    secs_in_day = rem_ticks / FT_TICKS_PER_SECOND;
    hour = (UINT)(secs_in_day / 3600ULL);
    min = (UINT)((secs_in_day % 3600ULL) / 60ULL);
    sec = (UINT)(secs_in_day % 60ULL);
    ps_civil_from_days(unix_days, &year, &month, &day);
    if (year < 0) {
        year = 0;
    }
    ps_write_dec_pad(&out[0], (UINT)year, 4);
    out[4] = '-';
    ps_write_dec_pad(&out[5], month, 2);
    out[7] = '-';
    ps_write_dec_pad(&out[8], day, 2);
    out[10] = 'T';
    ps_write_dec_pad(&out[11], hour, 2);
    out[13] = ':';
    ps_write_dec_pad(&out[14], min, 2);
    out[16] = ':';
    ps_write_dec_pad(&out[17], sec, 2);
    out[19] = 'Z';
    out[20] = 0;
}

/* ---- DOUBLE formatting and parsing (freestanding) ---- */

static UINT ps_double_to_wstr(DOUBLE v, WCHAR out[64]) {
    UINT pos = 0;
    uint64_t bits;
    uint64_t exp_bits;
    uint64_t frac_bits;
    DOUBLE abs_v;
    ULONGLONG int_part;
    DOUBLE frac;
    WCHAR int_buf[24];
    UINT int_len;
    WCHAR frac_buf[12];
    UINT frac_len = 0;
    UINT i;

    ps_copy(&bits, &v, sizeof(bits));
    exp_bits = (bits >> 52) & 0x7FFULL;
    frac_bits = bits & 0x000FFFFFFFFFFFFFULL;
    if (exp_bits == 0x7FFULL) {
        if (frac_bits != 0) {
            out[0] = 'N'; out[1] = 'a'; out[2] = 'N'; out[3] = 0;
            return 3;
        }
        if ((bits >> 63) != 0) {
            out[pos++] = '-';
        }
        out[pos++] = 'I'; out[pos++] = 'n'; out[pos++] = 'f'; out[pos] = 0;
        return pos;
    }
    if (v == 0.0) {
        out[0] = '0'; out[1] = 0;
        return 1;
    }
    if (v < 0.0) {
        out[pos++] = '-';
        abs_v = -v;
    } else {
        abs_v = v;
    }
    if (abs_v >= 18446744073709551615.0) {
        out[pos++] = '1'; out[pos++] = 'e'; out[pos++] = '+';
        out[pos++] = '2'; out[pos++] = '0'; out[pos] = 0;
        return pos;
    }
    int_part = (ULONGLONG)abs_v;
    frac = abs_v - (DOUBLE)int_part;
    int_len = ps_u64_to_wstr(int_part, int_buf);
    for (i = 0; i < int_len; i++) {
        out[pos++] = int_buf[i];
    }
    if (frac > 1e-12) {
        UINT digits = 6;
        ULONGLONG scale = 1000000ULL;
        ULONGLONG fval = (ULONGLONG)(frac * (DOUBLE)scale + 0.5);
        if (fval >= scale) {
            /* Rounding carried into integer part; rebuild. */
            pos = (v < 0.0) ? 1u : 0u;
            int_len = ps_u64_to_wstr(int_part + 1ULL, int_buf);
            for (i = 0; i < int_len; i++) {
                out[pos++] = int_buf[i];
            }
            out[pos] = 0;
            return pos;
        }
        for (i = 0; i < digits; i++) {
            frac_buf[digits - 1u - i] = (WCHAR)('0' + (fval % 10ULL));
            fval /= 10ULL;
        }
        frac_len = digits;
        while (frac_len > 0 && frac_buf[frac_len - 1u] == '0') {
            frac_len--;
        }
        if (frac_len > 0) {
            out[pos++] = '.';
            for (i = 0; i < frac_len; i++) {
                out[pos++] = frac_buf[i];
            }
        }
    }
    out[pos] = 0;
    return pos;
}

static HRESULT ps_parse_double(LPCWSTR s, DOUBLE *out) {
    UINT i = 0;
    BOOL neg = FALSE;
    BOOL saw_digit = FALSE;
    DOUBLE val = 0.0;
    DOUBLE place = 0.1;
    if (s == NULL || out == NULL) {
        return E_INVALIDARG;
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] == '-') {
        neg = TRUE;
        i++;
    } else if (s[i] == '+') {
        i++;
    }
    while (ps_is_digit(s[i])) {
        val = val * 10.0 + (DOUBLE)(s[i] - '0');
        saw_digit = TRUE;
        i++;
    }
    if (s[i] == '.') {
        i++;
        while (ps_is_digit(s[i])) {
            val += (DOUBLE)(s[i] - '0') * place;
            place *= 0.1;
            saw_digit = TRUE;
            i++;
        }
    }
    if (!saw_digit) {
        return DISP_E_TYPEMISMATCH;
    }
    if (s[i] == 'e' || s[i] == 'E') {
        BOOL eneg = FALSE;
        INT exp = 0;
        BOOL esaw = FALSE;
        DOUBLE mult;
        i++;
        if (s[i] == '-') {
            eneg = TRUE;
            i++;
        } else if (s[i] == '+') {
            i++;
        }
        while (ps_is_digit(s[i])) {
            exp = exp * 10 + (INT)(s[i] - '0');
            if (exp > 308) {
                exp = 308;
            }
            esaw = TRUE;
            i++;
        }
        if (!esaw) {
            return DISP_E_TYPEMISMATCH;
        }
        mult = eneg ? 0.1 : 10.0;
        while (exp > 0) {
            val *= mult;
            exp--;
        }
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] != 0) {
        return DISP_E_TYPEMISMATCH;
    }
    *out = neg ? -val : val;
    return S_OK;
}

static HRESULT ps_parse_u64(LPCWSTR s, BOOL allow_hex, ULONGLONG *out) {
    UINT i = 0;
    BOOL saw = FALSE;
    ULONGLONG v = 0;
    if (s == NULL || out == NULL) {
        return E_INVALIDARG;
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] == '+') {
        i++;
    } else if (s[i] == '-') {
        return HR_ARITHMETIC_OVERFLOW;
    }
    if (allow_hex && s[i] == '0' && (s[i + 1] == 'x' || s[i + 1] == 'X')) {
        i += 2;
        while (ps_hex_val(s[i]) >= 0) {
            ULONGLONG d = (ULONGLONG)ps_hex_val(s[i]);
            if (v > (PS_UINT64_MAX >> 4)) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            v = (v << 4) | d;
            saw = TRUE;
            i++;
        }
    } else {
        while (ps_is_digit(s[i])) {
            ULONGLONG d = (ULONGLONG)(s[i] - '0');
            if (v > (PS_UINT64_MAX - d) / 10ULL) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            v = v * 10ULL + d;
            saw = TRUE;
            i++;
        }
    }
    if (!saw) {
        return DISP_E_TYPEMISMATCH;
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] != 0) {
        return DISP_E_TYPEMISMATCH;
    }
    *out = v;
    return S_OK;
}

static HRESULT ps_parse_i64(LPCWSTR s, BOOL allow_hex, LONGLONG *out) {
    UINT i = 0;
    BOOL neg = FALSE;
    BOOL saw = FALSE;
    ULONGLONG v = 0;
    ULONGLONG limit;
    if (s == NULL || out == NULL) {
        return E_INVALIDARG;
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] == '-') {
        neg = TRUE;
        i++;
    } else if (s[i] == '+') {
        i++;
    }
    limit = neg ? ((ULONGLONG)PS_INT64_MAX + 1ULL) : (ULONGLONG)PS_INT64_MAX;
    if (allow_hex && s[i] == '0' && (s[i + 1] == 'x' || s[i + 1] == 'X')) {
        i += 2;
        while (ps_hex_val(s[i]) >= 0) {
            ULONGLONG d = (ULONGLONG)ps_hex_val(s[i]);
            if (v > (limit >> 4)) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            v = (v << 4) | d;
            saw = TRUE;
            i++;
        }
    } else {
        while (ps_is_digit(s[i])) {
            ULONGLONG d = (ULONGLONG)(s[i] - '0');
            if (v > (limit - d) / 10ULL) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            v = v * 10ULL + d;
            saw = TRUE;
            i++;
        }
    }
    if (!saw) {
        return DISP_E_TYPEMISMATCH;
    }
    while (ps_is_space(s[i])) {
        i++;
    }
    if (s[i] != 0) {
        return DISP_E_TYPEMISMATCH;
    }
    if (neg) {
        if (v == (ULONGLONG)PS_INT64_MAX + 1ULL) {
            *out = PS_INT64_MIN;
        } else {
            *out = -(LONGLONG)v;
        }
    } else {
        *out = (LONGLONG)v;
    }
    return S_OK;
}

static HRESULT ps_parse_bool(LPCWSTR s, BOOL *out) {
    UINT start = 0;
    UINT end;
    UINT i;
    WCHAR trimmed[32];
    if (s == NULL || out == NULL) {
        return E_INVALIDARG;
    }
    while (ps_is_space(s[start])) {
        start++;
    }
    end = start + ps_wlen(&s[start]);
    while (end > start && ps_is_space(s[end - 1u])) {
        end--;
    }
    if (end == start || (end - start) >= 32u) {
        return DISP_E_TYPEMISMATCH;
    }
    for (i = 0; i < end - start; i++) {
        trimmed[i] = s[start + i];
    }
    trimmed[end - start] = 0;
    if (ps_weq_ascii_ci(trimmed, "true") || ps_weq_ascii_ci(trimmed, "1") ||
        ps_weq_ascii_ci(trimmed, "-1") || ps_weq_ascii_ci(trimmed, "yes")) {
        *out = TRUE;
        return S_OK;
    }
    if (ps_weq_ascii_ci(trimmed, "false") || ps_weq_ascii_ci(trimmed, "0") ||
        ps_weq_ascii_ci(trimmed, "no")) {
        *out = FALSE;
        return S_OK;
    }
    return DISP_E_TYPEMISMATCH;
}

/* ---- PROPVARIANT Init / Clear / Copy ---- */

WASM_EXPORT void PropVariantInit(PROPVARIANT *pvar) {
    if (pvar != NULL) {
        ps_zero(pvar, sizeof(*pvar));
    }
}

WASM_EXPORT HRESULT PropVariantClear(PROPVARIANT *pvar) {
    if (pvar == NULL) {
        return S_OK;
    }
    if (pvar->vt == VT_LPWSTR && pvar->data.pwszVal != NULL) {
        PSFree(pvar->data.pwszVal);
    } else if (pvar->vt == VT_CLSID && pvar->data.puuid != NULL) {
        PSFree(pvar->data.puuid);
    }
    ps_zero(pvar, sizeof(*pvar));
    return S_OK;
}

WASM_EXPORT HRESULT FreePropVariantArray(ULONG cVariants, PROPVARIANT *rgvars) {
    ULONG i;
    if (cVariants > 0 && rgvars == NULL) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cVariants; i++) {
        PropVariantClear(&rgvars[i]);
    }
    return S_OK;
}

WASM_EXPORT HRESULT PropVariantCopy(PROPVARIANT *pvarDest, const PROPVARIANT *pvarSrc) {
    if (pvarDest == NULL || pvarSrc == NULL) {
        return E_INVALIDARG;
    }
    if (pvarDest == pvarSrc) {
        return S_OK;
    }
    ps_zero(pvarDest, sizeof(*pvarDest));
    pvarDest->vt = pvarSrc->vt;
    switch (pvarSrc->vt) {
        case VT_EMPTY:
        case VT_NULL:
            return S_OK;
        case VT_I2:
        case VT_I4:
        case VT_UI2:
        case VT_UI4:
        case VT_I8:
        case VT_UI8:
        case VT_R8:
        case VT_BOOL:
        case VT_FILETIME:
            pvarDest->data.raw64 = pvarSrc->data.raw64;
            return S_OK;
        case VT_LPWSTR:
            if (pvarSrc->data.pwszVal != NULL) {
                LPWSTR copy = ps_wstrdup(pvarSrc->data.pwszVal);
                if (copy == NULL) {
                    pvarDest->vt = VT_EMPTY;
                    return E_OUTOFMEMORY;
                }
                pvarDest->data.pwszVal = copy;
            }
            return S_OK;
        case VT_CLSID:
            if (pvarSrc->data.puuid != NULL) {
                CLSID *copy = (CLSID *)PSAlloc((uint32_t)sizeof(CLSID));
                if (copy == NULL) {
                    pvarDest->vt = VT_EMPTY;
                    return E_OUTOFMEMORY;
                }
                ps_copy(copy, pvarSrc->data.puuid, sizeof(CLSID));
                pvarDest->data.puuid = copy;
            }
            return S_OK;
        default:
            pvarDest->vt = VT_EMPTY;
            return E_NOTIMPL;
    }
}

WASM_EXPORT HRESULT InitPropVariantFromBoolean(BOOL fVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_BOOL;
    ppropvar->data.boolVal = fVal ? VARIANT_TRUE : VARIANT_FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromInt16(SHORT nVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_I2;
    ppropvar->data.iVal = nVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromInt32(LONG lVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_I4;
    ppropvar->data.lVal = lVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromInt64(LONGLONG llVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_I8;
    ppropvar->data.hVal = llVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromUInt16(USHORT uiVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_UI2;
    ppropvar->data.uiVal = uiVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromUInt32(ULONG ulVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_UI4;
    ppropvar->data.ulVal = ulVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromUInt64(ULONGLONG ullVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_UI8;
    ppropvar->data.uhVal = ullVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromDouble(DOUBLE dblVal, PROPVARIANT *ppropvar) {
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_R8;
    ppropvar->data.dblVal = dblVal;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromString(LPCWSTR psz, PROPVARIANT *ppropvar) {
    LPWSTR copy;
    if (ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    copy = ps_wstrdup(psz != NULL ? psz : (LPCWSTR)L"");
    if (copy == NULL) {
        return E_OUTOFMEMORY;
    }
    ppropvar->vt = VT_LPWSTR;
    ppropvar->data.pwszVal = copy;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromFileTime(const FILETIME *pftIn, PROPVARIANT *ppropvar) {
    if (pftIn == NULL || ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    ppropvar->vt = VT_FILETIME;
    ppropvar->data.filetime = *pftIn;
    return S_OK;
}

WASM_EXPORT HRESULT InitPropVariantFromCLSID(const GUID *guid, PROPVARIANT *ppropvar) {
    CLSID *copy;
    if (guid == NULL || ppropvar == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(ppropvar);
    copy = (CLSID *)PSAlloc((uint32_t)sizeof(CLSID));
    if (copy == NULL) {
        return E_OUTOFMEMORY;
    }
    ps_copy(copy, guid, sizeof(CLSID));
    ppropvar->vt = VT_CLSID;
    ppropvar->data.puuid = copy;
    return S_OK;
}

/* ---- Internal numeric/string extraction helpers ---- */

static BOOL ps_is_empty(const PROPVARIANT *pv) {
    return pv == NULL || pv->vt == VT_EMPTY || pv->vt == VT_NULL;
}

static BOOL ps_is_numeric(VARTYPE vt) {
    switch (vt) {
        case VT_I2:
        case VT_I4:
        case VT_I8:
        case VT_UI2:
        case VT_UI4:
        case VT_UI8:
        case VT_R8:
        case VT_BOOL:
            return TRUE;
        default:
            return FALSE;
    }
}

static DOUBLE ps_to_double_lossy(const PROPVARIANT *pv) {
    switch (pv->vt) {
        case VT_I2:   return (DOUBLE)pv->data.iVal;
        case VT_I4:   return (DOUBLE)pv->data.lVal;
        case VT_I8:   return (DOUBLE)pv->data.hVal;
        case VT_UI2:  return (DOUBLE)pv->data.uiVal;
        case VT_UI4:  return (DOUBLE)pv->data.ulVal;
        case VT_UI8:  return (DOUBLE)pv->data.uhVal;
        case VT_R8:   return pv->data.dblVal;
        case VT_BOOL: return (pv->data.boolVal != 0) ? -1.0 : 0.0;
        default:      return 0.0;
    }
}

/* Exact formatting of a PROPVARIANT into a caller-provided stack buffer. */
static HRESULT ps_format_pv(const PROPVARIANT *pv, DWORD flags, WCHAR out[96]) {
    if (pv == NULL) {
        out[0] = 0;
        return S_OK;
    }
    switch (pv->vt) {
        case VT_EMPTY:
        case VT_NULL:
            out[0] = 0;
            return S_OK;
        case VT_I2:
            ps_i64_to_wstr((LONGLONG)pv->data.iVal, out);
            return S_OK;
        case VT_I4:
            ps_i64_to_wstr((LONGLONG)pv->data.lVal, out);
            return S_OK;
        case VT_I8:
            ps_i64_to_wstr(pv->data.hVal, out);
            return S_OK;
        case VT_UI2:
            ps_u64_to_wstr((ULONGLONG)pv->data.uiVal, out);
            return S_OK;
        case VT_UI4:
            ps_u64_to_wstr((ULONGLONG)pv->data.ulVal, out);
            return S_OK;
        case VT_UI8:
            ps_u64_to_wstr(pv->data.uhVal, out);
            return S_OK;
        case VT_R8:
            ps_double_to_wstr(pv->data.dblVal, out);
            return S_OK;
        case VT_BOOL:
            if (flags & PVCHF_ALPHABOOL) {
                const char *txt = (pv->data.boolVal != 0) ? "true" : "false";
                UINT i = 0;
                while (txt[i] != 0) {
                    out[i] = (WCHAR)(BYTE)txt[i];
                    i++;
                }
                out[i] = 0;
            } else {
                ps_i64_to_wstr((pv->data.boolVal != 0) ? -1LL : 0LL, out);
            }
            return S_OK;
        case VT_FILETIME:
            ps_ft_to_iso_wstr(ps_ft_to_u64(&pv->data.filetime), out);
            return S_OK;
        case VT_CLSID:
            if (pv->data.puuid == NULL) {
                out[0] = 0;
                return S_OK;
            }
            ps_guid_to_wstr(pv->data.puuid, out);
            return S_OK;
        default:
            return TYPE_E_TYPEMISMATCH;
    }
}

/* ---- PROPVARIANT Compare / ChangeType / To* extractors ---- */

WASM_EXPORT INT PropVariantCompareEx(
    const PROPVARIANT *propvar1,
    const PROPVARIANT *propvar2,
    INT unit,
    DWORD flags)
{
    BOOL e1 = ps_is_empty(propvar1);
    BOOL e2 = ps_is_empty(propvar2);
    BOOL empty_gt = (flags & PVCF_TREATEMPTYASGREATERTHAN) != 0;
    (void)unit;

    if (e1 && e2) {
        return 0;
    }
    if (e1) {
        return empty_gt ? 1 : -1;
    }
    if (e2) {
        return empty_gt ? -1 : 1;
    }

    if (propvar1->vt == VT_LPWSTR && propvar2->vt == VT_LPWSTR) {
        BOOL ci = TRUE;
        if ((flags & PVCF_USESTRCMP) || (flags & PVCF_USESTRCMPC)) {
            ci = FALSE;
        } else if ((flags & PVCF_USESTRCMPI) || (flags & PVCF_USESTRCMPIC)) {
            ci = TRUE;
        }
        return ps_wstrcmp(propvar1->data.pwszVal, propvar2->data.pwszVal, ci);
    }

    if (propvar1->vt == VT_FILETIME && propvar2->vt == VT_FILETIME) {
        ULONGLONG f1 = ps_ft_to_u64(&propvar1->data.filetime);
        ULONGLONG f2 = ps_ft_to_u64(&propvar2->data.filetime);
        if (f1 == f2) {
            return 0;
        }
        return (f1 < f2) ? -1 : 1;
    }

    if (propvar1->vt == VT_CLSID && propvar2->vt == VT_CLSID) {
        if (propvar1->data.puuid == NULL && propvar2->data.puuid == NULL) {
            return 0;
        }
        if (propvar1->data.puuid == NULL) {
            return -1;
        }
        if (propvar2->data.puuid == NULL) {
            return 1;
        }
        return ps_guid_cmp(propvar1->data.puuid, propvar2->data.puuid);
    }

    if (propvar1->vt == VT_BOOL && propvar2->vt == VT_BOOL) {
        BOOL b1 = (propvar1->data.boolVal != 0);
        BOOL b2 = (propvar2->data.boolVal != 0);
        if (b1 == b2) {
            return 0;
        }
        return b1 ? 1 : -1;
    }

    if (propvar1->vt == VT_UI8 && propvar2->vt == VT_UI8) {
        if (propvar1->data.uhVal == propvar2->data.uhVal) {
            return 0;
        }
        return (propvar1->data.uhVal < propvar2->data.uhVal) ? -1 : 1;
    }

    if (propvar1->vt == VT_I8 && propvar2->vt == VT_I8) {
        if (propvar1->data.hVal == propvar2->data.hVal) {
            return 0;
        }
        return (propvar1->data.hVal < propvar2->data.hVal) ? -1 : 1;
    }

    if (ps_is_numeric(propvar1->vt) && ps_is_numeric(propvar2->vt)) {
        DOUBLE d1 = ps_to_double_lossy(propvar1);
        DOUBLE d2 = ps_to_double_lossy(propvar2);
        if (d1 < d2) {
            return -1;
        }
        if (d1 > d2) {
            return 1;
        }
        return 0;
    }

    /* Fall back to comparing vt values deterministically. */
    if (propvar1->vt != propvar2->vt) {
        return (propvar1->vt < propvar2->vt) ? -1 : 1;
    }
    return 0;
}

WASM_EXPORT INT PropVariantCompare(const PROPVARIANT *propvar1, const PROPVARIANT *propvar2) {
    return PropVariantCompareEx(propvar1, propvar2, 0, PVCF_DEFAULT);
}

WASM_EXPORT HRESULT PropVariantToInt64(const PROPVARIANT *propvarIn, LONGLONG *pllRet) {
    if (propvarIn == NULL || pllRet == NULL) {
        return E_INVALIDARG;
    }
    *pllRet = 0;
    switch (propvarIn->vt) {
        case VT_EMPTY:
        case VT_NULL:
            return S_OK;
        case VT_I2:
            *pllRet = (LONGLONG)propvarIn->data.iVal;
            return S_OK;
        case VT_I4:
            *pllRet = (LONGLONG)propvarIn->data.lVal;
            return S_OK;
        case VT_I8:
            *pllRet = propvarIn->data.hVal;
            return S_OK;
        case VT_UI2:
            *pllRet = (LONGLONG)propvarIn->data.uiVal;
            return S_OK;
        case VT_UI4:
            *pllRet = (LONGLONG)propvarIn->data.ulVal;
            return S_OK;
        case VT_UI8:
            if (propvarIn->data.uhVal > (ULONGLONG)PS_INT64_MAX) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pllRet = (LONGLONG)propvarIn->data.uhVal;
            return S_OK;
        case VT_R8: {
            DOUBLE d = propvarIn->data.dblVal;
            if (d < -9223372036854775808.0 || d >= 9223372036854775808.0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pllRet = (LONGLONG)d;
            return S_OK;
        }
        case VT_BOOL:
            *pllRet = (propvarIn->data.boolVal != 0) ? -1LL : 0LL;
            return S_OK;
        case VT_LPWSTR:
            return ps_parse_i64(propvarIn->data.pwszVal != NULL ? propvarIn->data.pwszVal : (LPCWSTR)L"", TRUE, pllRet);
        case VT_FILETIME:
        case VT_CLSID:
        default:
            return TYPE_E_TYPEMISMATCH;
    }
}

WASM_EXPORT HRESULT PropVariantToUInt64(const PROPVARIANT *propvarIn, ULONGLONG *pullRet) {
    if (propvarIn == NULL || pullRet == NULL) {
        return E_INVALIDARG;
    }
    *pullRet = 0;
    switch (propvarIn->vt) {
        case VT_EMPTY:
        case VT_NULL:
            return S_OK;
        case VT_I2:
            if (propvarIn->data.iVal < 0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pullRet = (ULONGLONG)propvarIn->data.iVal;
            return S_OK;
        case VT_I4:
            if (propvarIn->data.lVal < 0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pullRet = (ULONGLONG)propvarIn->data.lVal;
            return S_OK;
        case VT_I8:
            if (propvarIn->data.hVal < 0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pullRet = (ULONGLONG)propvarIn->data.hVal;
            return S_OK;
        case VT_UI2:
            *pullRet = (ULONGLONG)propvarIn->data.uiVal;
            return S_OK;
        case VT_UI4:
            *pullRet = (ULONGLONG)propvarIn->data.ulVal;
            return S_OK;
        case VT_UI8:
            *pullRet = propvarIn->data.uhVal;
            return S_OK;
        case VT_R8: {
            DOUBLE d = propvarIn->data.dblVal;
            if (d < 0.0 || d >= 18446744073709551616.0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pullRet = (ULONGLONG)d;
            return S_OK;
        }
        case VT_BOOL:
            if (propvarIn->data.boolVal != 0) {
                return HR_ARITHMETIC_OVERFLOW;
            }
            *pullRet = 0;
            return S_OK;
        case VT_LPWSTR:
            return ps_parse_u64(propvarIn->data.pwszVal != NULL ? propvarIn->data.pwszVal : (LPCWSTR)L"", TRUE, pullRet);
        case VT_FILETIME:
        case VT_CLSID:
        default:
            return TYPE_E_TYPEMISMATCH;
    }
}

WASM_EXPORT HRESULT PropVariantToInt16(const PROPVARIANT *propvarIn, SHORT *piRet) {
    LONGLONG v = 0;
    HRESULT hr;
    if (propvarIn == NULL || piRet == NULL) {
        return E_INVALIDARG;
    }
    *piRet = 0;
    hr = PropVariantToInt64(propvarIn, &v);
    if (hr != S_OK) {
        return hr;
    }
    if (v < PS_INT16_MIN || v > PS_INT16_MAX) {
        return HR_ARITHMETIC_OVERFLOW;
    }
    *piRet = (SHORT)v;
    return S_OK;
}

WASM_EXPORT HRESULT PropVariantToInt32(const PROPVARIANT *propvarIn, LONG *plRet) {
    LONGLONG v = 0;
    HRESULT hr;
    if (propvarIn == NULL || plRet == NULL) {
        return E_INVALIDARG;
    }
    *plRet = 0;
    hr = PropVariantToInt64(propvarIn, &v);
    if (hr != S_OK) {
        return hr;
    }
    if (v < PS_INT32_MIN || v > PS_INT32_MAX) {
        return HR_ARITHMETIC_OVERFLOW;
    }
    *plRet = (LONG)v;
    return S_OK;
}

WASM_EXPORT LONG PropVariantToInt32WithDefault(const PROPVARIANT *propvarIn, LONG lDefault) {
    LONG v = 0;
    if (propvarIn == NULL || ps_is_empty(propvarIn)) {
        return lDefault;
    }
    return (PropVariantToInt32(propvarIn, &v) == S_OK) ? v : lDefault;
}

WASM_EXPORT HRESULT PropVariantToUInt16(const PROPVARIANT *propvarIn, USHORT *puiRet) {
    ULONGLONG v = 0;
    HRESULT hr;
    if (propvarIn == NULL || puiRet == NULL) {
        return E_INVALIDARG;
    }
    *puiRet = 0;
    hr = PropVariantToUInt64(propvarIn, &v);
    if (hr != S_OK) {
        return hr;
    }
    if (v > PS_UINT16_MAX) {
        return HR_ARITHMETIC_OVERFLOW;
    }
    *puiRet = (USHORT)v;
    return S_OK;
}

WASM_EXPORT HRESULT PropVariantToUInt32(const PROPVARIANT *propvarIn, ULONG *pulRet) {
    ULONGLONG v = 0;
    HRESULT hr;
    if (propvarIn == NULL || pulRet == NULL) {
        return E_INVALIDARG;
    }
    *pulRet = 0;
    hr = PropVariantToUInt64(propvarIn, &v);
    if (hr != S_OK) {
        return hr;
    }
    if (v > PS_UINT32_MAX) {
        return HR_ARITHMETIC_OVERFLOW;
    }
    *pulRet = (ULONG)v;
    return S_OK;
}

WASM_EXPORT ULONG PropVariantToUInt32WithDefault(const PROPVARIANT *propvarIn, ULONG ulDefault) {
    ULONG v = 0;
    if (propvarIn == NULL || ps_is_empty(propvarIn)) {
        return ulDefault;
    }
    return (PropVariantToUInt32(propvarIn, &v) == S_OK) ? v : ulDefault;
}

WASM_EXPORT HRESULT PropVariantToDouble(const PROPVARIANT *propvarIn, DOUBLE *pdblRet) {
    if (propvarIn == NULL || pdblRet == NULL) {
        return E_INVALIDARG;
    }
    *pdblRet = 0.0;
    switch (propvarIn->vt) {
        case VT_EMPTY:
        case VT_NULL:
            return S_OK;
        case VT_I2:
        case VT_I4:
        case VT_I8:
        case VT_UI2:
        case VT_UI4:
        case VT_UI8:
        case VT_R8:
        case VT_BOOL:
            *pdblRet = ps_to_double_lossy(propvarIn);
            return S_OK;
        case VT_LPWSTR:
            return ps_parse_double(propvarIn->data.pwszVal != NULL ? propvarIn->data.pwszVal : (LPCWSTR)L"", pdblRet);
        default:
            return TYPE_E_TYPEMISMATCH;
    }
}

WASM_EXPORT HRESULT PropVariantToBoolean(const PROPVARIANT *propvarIn, BOOL *pfRet) {
    if (propvarIn == NULL || pfRet == NULL) {
        return E_INVALIDARG;
    }
    *pfRet = FALSE;
    switch (propvarIn->vt) {
        case VT_EMPTY:
        case VT_NULL:
            return S_OK;
        case VT_BOOL:
            *pfRet = (propvarIn->data.boolVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_I2:
            *pfRet = (propvarIn->data.iVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_I4:
            *pfRet = (propvarIn->data.lVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_I8:
            *pfRet = (propvarIn->data.hVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_UI2:
            *pfRet = (propvarIn->data.uiVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_UI4:
            *pfRet = (propvarIn->data.ulVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_UI8:
            *pfRet = (propvarIn->data.uhVal != 0) ? TRUE : FALSE;
            return S_OK;
        case VT_R8:
            *pfRet = (propvarIn->data.dblVal != 0.0) ? TRUE : FALSE;
            return S_OK;
        case VT_LPWSTR:
            return ps_parse_bool(propvarIn->data.pwszVal != NULL ? propvarIn->data.pwszVal : (LPCWSTR)L"", pfRet);
        default:
            return DISP_E_TYPEMISMATCH;
    }
}

WASM_EXPORT BOOL PropVariantToBooleanWithDefault(const PROPVARIANT *propvarIn, BOOL fDefault) {
    BOOL v = FALSE;
    if (propvarIn == NULL || ps_is_empty(propvarIn)) {
        return fDefault;
    }
    return (PropVariantToBoolean(propvarIn, &v) == S_OK) ? v : fDefault;
}

WASM_EXPORT HRESULT PropVariantToFileTime(const PROPVARIANT *propvarIn, DWORD pstfOut, FILETIME *pftOut) {
    (void)pstfOut;
    if (propvarIn == NULL || pftOut == NULL) {
        return E_INVALIDARG;
    }
    ps_zero(pftOut, sizeof(*pftOut));
    if (propvarIn->vt == VT_FILETIME) {
        *pftOut = propvarIn->data.filetime;
        return S_OK;
    }
    if (propvarIn->vt == VT_UI8) {
        ps_u64_to_ft(propvarIn->data.uhVal, pftOut);
        return S_OK;
    }
    return TYPE_E_TYPEMISMATCH;
}

WASM_EXPORT HRESULT PropVariantToGUID(const PROPVARIANT *propvar, GUID *pguid) {
    if (propvar == NULL || pguid == NULL) {
        return E_INVALIDARG;
    }
    ps_zero(pguid, sizeof(*pguid));
    if (propvar->vt == VT_CLSID && propvar->data.puuid != NULL) {
        ps_copy(pguid, propvar->data.puuid, sizeof(GUID));
        return S_OK;
    }
    if (propvar->vt == VT_LPWSTR && propvar->data.pwszVal != NULL) {
        UINT consumed = 0;
        if (ps_parse_guid_prefix(propvar->data.pwszVal, pguid, &consumed) &&
            propvar->data.pwszVal[consumed] == 0) {
            return S_OK;
        }
        return E_INVALIDARG;
    }
    return TYPE_E_TYPEMISMATCH;
}

WASM_EXPORT HRESULT PropVariantToString(const PROPVARIANT *propvar, LPWSTR psz, UINT cch) {
    WCHAR buf[96];
    HRESULT hr;
    if (propvar == NULL || psz == NULL || cch == 0) {
        return E_INVALIDARG;
    }
    if (propvar->vt == VT_LPWSTR) {
        return ps_copy_wstr_buf(propvar->data.pwszVal != NULL ? propvar->data.pwszVal : (LPCWSTR)L"", psz, cch);
    }
    hr = ps_format_pv(propvar, PVCHF_DEFAULT, buf);
    if (hr != S_OK) {
        psz[0] = 0;
        return hr;
    }
    return ps_copy_wstr_buf(buf, psz, cch);
}

WASM_EXPORT HRESULT PropVariantToStringAlloc(const PROPVARIANT *propvar, LPWSTR *ppszOut) {
    WCHAR buf[96];
    LPWSTR copy;
    HRESULT hr;
    if (propvar == NULL || ppszOut == NULL) {
        return E_INVALIDARG;
    }
    *ppszOut = NULL;
    if (propvar->vt == VT_LPWSTR) {
        copy = ps_wstrdup(propvar->data.pwszVal != NULL ? propvar->data.pwszVal : (LPCWSTR)L"");
    } else {
        hr = ps_format_pv(propvar, PVCHF_DEFAULT, buf);
        if (hr != S_OK) {
            return hr;
        }
        copy = ps_wstrdup(buf);
    }
    if (copy == NULL) {
        return E_OUTOFMEMORY;
    }
    *ppszOut = copy;
    return S_OK;
}

WASM_EXPORT LPCWSTR PropVariantToStringWithDefault(const PROPVARIANT *propvarIn, LPCWSTR pszDefault) {
    if (propvarIn == NULL || propvarIn->vt != VT_LPWSTR || propvarIn->data.pwszVal == NULL) {
        return pszDefault;
    }
    return propvarIn->data.pwszVal;
}

WASM_EXPORT ULONG PropVariantGetElementCount(const PROPVARIANT *propvar) {
    if (propvar == NULL || propvar->vt == VT_EMPTY || propvar->vt == VT_NULL) {
        return 0;
    }
    return 1;
}

WASM_EXPORT HRESULT PropVariantChangeType(
    PROPVARIANT *ppropvarDest,
    const PROPVARIANT *propvarSrc,
    WORD flags,
    VARTYPE vt)
{
    PROPVARIANT tmp;
    HRESULT hr = S_OK;
    BOOL allow_hex = (flags & PVCHF_NOHEXSTRING) == 0;

    if (ppropvarDest == NULL || propvarSrc == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(&tmp);

    if (propvarSrc->vt == vt) {
        hr = PropVariantCopy(&tmp, propvarSrc);
        if (hr != S_OK) {
            return hr;
        }
        if (ppropvarDest == propvarSrc) {
            PropVariantClear(&tmp);
            return S_OK;
        }
        PropVariantClear(ppropvarDest);
        *ppropvarDest = tmp;
        return S_OK;
    }

    switch (vt) {
        case VT_EMPTY:
            tmp.vt = VT_EMPTY;
            break;
        case VT_NULL:
            tmp.vt = VT_NULL;
            break;
        case VT_I2: {
            LONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_i64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToInt64(propvarSrc, &v);
            }
            if (hr == S_OK && (v < PS_INT16_MIN || v > PS_INT16_MAX)) {
                hr = HR_ARITHMETIC_OVERFLOW;
            }
            if (hr == S_OK) {
                tmp.vt = VT_I2;
                tmp.data.iVal = (SHORT)v;
            }
            break;
        }
        case VT_I4: {
            LONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_i64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToInt64(propvarSrc, &v);
            }
            if (hr == S_OK && (v < PS_INT32_MIN || v > PS_INT32_MAX)) {
                hr = HR_ARITHMETIC_OVERFLOW;
            }
            if (hr == S_OK) {
                tmp.vt = VT_I4;
                tmp.data.lVal = (LONG)v;
            }
            break;
        }
        case VT_I8: {
            LONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_i64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToInt64(propvarSrc, &v);
            }
            if (hr == S_OK) {
                tmp.vt = VT_I8;
                tmp.data.hVal = v;
            }
            break;
        }
        case VT_UI2: {
            ULONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_u64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToUInt64(propvarSrc, &v);
            }
            if (hr == S_OK && v > PS_UINT16_MAX) {
                hr = HR_ARITHMETIC_OVERFLOW;
            }
            if (hr == S_OK) {
                tmp.vt = VT_UI2;
                tmp.data.uiVal = (USHORT)v;
            }
            break;
        }
        case VT_UI4: {
            ULONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_u64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToUInt64(propvarSrc, &v);
            }
            if (hr == S_OK && v > PS_UINT32_MAX) {
                hr = HR_ARITHMETIC_OVERFLOW;
            }
            if (hr == S_OK) {
                tmp.vt = VT_UI4;
                tmp.data.ulVal = (ULONG)v;
            }
            break;
        }
        case VT_UI8: {
            ULONGLONG v = 0;
            if (propvarSrc->vt == VT_LPWSTR) {
                hr = ps_parse_u64(propvarSrc->data.pwszVal != NULL ? propvarSrc->data.pwszVal : (LPCWSTR)L"", allow_hex, &v);
            } else {
                hr = PropVariantToUInt64(propvarSrc, &v);
            }
            if (hr == S_OK) {
                tmp.vt = VT_UI8;
                tmp.data.uhVal = v;
            }
            break;
        }
        case VT_R8: {
            DOUBLE d = 0.0;
            hr = PropVariantToDouble(propvarSrc, &d);
            if (hr == S_OK) {
                tmp.vt = VT_R8;
                tmp.data.dblVal = d;
            }
            break;
        }
        case VT_BOOL: {
            BOOL b = FALSE;
            hr = PropVariantToBoolean(propvarSrc, &b);
            if (hr == S_OK) {
                tmp.vt = VT_BOOL;
                tmp.data.boolVal = b ? VARIANT_TRUE : VARIANT_FALSE;
            }
            break;
        }
        case VT_LPWSTR: {
            WCHAR buf[96];
            LPWSTR copy;
            hr = ps_format_pv(propvarSrc, (DWORD)flags, buf);
            if (hr == S_OK) {
                copy = ps_wstrdup(buf);
                if (copy == NULL) {
                    hr = E_OUTOFMEMORY;
                } else {
                    tmp.vt = VT_LPWSTR;
                    tmp.data.pwszVal = copy;
                }
            }
            break;
        }
        case VT_FILETIME: {
            FILETIME ft;
            hr = PropVariantToFileTime(propvarSrc, PSTF_UTC, &ft);
            if (hr == S_OK) {
                tmp.vt = VT_FILETIME;
                tmp.data.filetime = ft;
            }
            break;
        }
        case VT_CLSID: {
            GUID g;
            CLSID *copy;
            hr = PropVariantToGUID(propvarSrc, &g);
            if (hr == S_OK) {
                copy = (CLSID *)PSAlloc((uint32_t)sizeof(CLSID));
                if (copy == NULL) {
                    hr = E_OUTOFMEMORY;
                } else {
                    ps_copy(copy, &g, sizeof(CLSID));
                    tmp.vt = VT_CLSID;
                    tmp.data.puuid = copy;
                }
            }
            break;
        }
        default:
            hr = TYPE_E_TYPEMISMATCH;
            break;
    }

    if (hr != S_OK) {
        PropVariantClear(&tmp);
        return hr;
    }
    PropVariantClear(ppropvarDest);
    *ppropvarDest = tmp;
    return S_OK;
}

/* ---- In-memory IPropertyStore static pool ---- */

#define PS_MAX_STORES          16u
#define PS_MAX_PROPS_PER_STORE 64u
#define PS_STORE_HANDLE_BASE   0x50000001u

typedef struct {
    BOOL        valid;
    PROPERTYKEY key;
    PROPVARIANT value;
} PsStoreEntry;

typedef struct {
    BOOL        valid;
    BOOL        deleted;
    PROPERTYKEY key;
    PROPVARIANT value;
} PsPendingEntry;

typedef struct {
    BOOL           in_use;
    ULONG          ref_count;
    BOOL           read_only;
    uint32_t       commit_count;
    PsStoreEntry   committed[PS_MAX_PROPS_PER_STORE];
    PsPendingEntry pending[PS_MAX_PROPS_PER_STORE];
} PsMemoryStore;

static PsMemoryStore g_stores[PS_MAX_STORES];

static PsMemoryStore *ps_get_store(uint32_t hStore) {
    uint32_t idx;
    if (hStore < PS_STORE_HANDLE_BASE) {
        return NULL;
    }
    idx = hStore - PS_STORE_HANDLE_BASE;
    if (idx >= PS_MAX_STORES || !g_stores[idx].in_use) {
        return NULL;
    }
    return &g_stores[idx];
}

static void ps_clear_store_entries(PsMemoryStore *st) {
    UINT i;
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (st->committed[i].valid) {
            PropVariantClear(&st->committed[i].value);
            st->committed[i].valid = FALSE;
        }
        if (st->pending[i].valid) {
            PropVariantClear(&st->pending[i].value);
            st->pending[i].valid = FALSE;
            st->pending[i].deleted = FALSE;
        }
    }
}

WASM_EXPORT void PSResetState(void) {
    UINT i;
    for (i = 0; i < PS_MAX_STORES; i++) {
        ps_clear_store_entries(&g_stores[i]);
        ps_zero(&g_stores[i], sizeof(g_stores[i]));
    }
    ps_zero(g_ps_heap, sizeof(g_ps_heap));
    g_ps_heap_init = FALSE;
    g_ps_heap_used_bytes = 0;
    ps_heap_ensure_init();
}

static INT ps_find_committed(const PsMemoryStore *st, const PROPERTYKEY *key) {
    UINT i;
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (st->committed[i].valid && IsEqualPropertyKey(&st->committed[i].key, key)) {
            return (INT)i;
        }
    }
    return -1;
}

static INT ps_find_pending(const PsMemoryStore *st, const PROPERTYKEY *key) {
    UINT i;
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (st->pending[i].valid && IsEqualPropertyKey(&st->pending[i].key, key)) {
            return (INT)i;
        }
    }
    return -1;
}

/* Collects sorted effective keys (committed merged with pending). */
static UINT ps_collect_effective_keys(const PsMemoryStore *st, PROPERTYKEY out[PS_MAX_PROPS_PER_STORE]) {
    UINT count = 0;
    UINT i, j;

    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (!st->committed[i].valid) {
            continue;
        }
        INT p_idx = ps_find_pending(st, &st->committed[i].key);
        if (p_idx >= 0 && st->pending[p_idx].deleted) {
            continue;
        }
        out[count++] = st->committed[i].key;
    }
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (!st->pending[i].valid || st->pending[i].deleted) {
            continue;
        }
        if (ps_find_committed(st, &st->pending[i].key) < 0 && count < PS_MAX_PROPS_PER_STORE) {
            out[count++] = st->pending[i].key;
        }
    }
    /* Insertion sort by (fmtid, pid) for deterministic GetAt order. */
    for (i = 1; i < count; i++) {
        PROPERTYKEY k = out[i];
        j = i;
        while (j > 0 && ps_pkey_cmp(&out[j - 1u], &k) > 0) {
            out[j] = out[j - 1u];
            j--;
        }
        out[j] = k;
    }
    return count;
}

WASM_EXPORT HRESULT PSCreateMemoryPropertyStore(const GUID *riid, uint32_t *ppv) {
    UINT i;
    (void)riid;
    if (ppv == NULL) {
        return E_INVALIDARG;
    }
    *ppv = 0;
    for (i = 0; i < PS_MAX_STORES; i++) {
        if (!g_stores[i].in_use) {
            ps_zero(&g_stores[i], sizeof(g_stores[i]));
            g_stores[i].in_use = TRUE;
            g_stores[i].ref_count = 1;
            g_stores[i].read_only = FALSE;
            g_stores[i].commit_count = 0;
            *ppv = PS_STORE_HANDLE_BASE + i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT ULONG IPropertyStore_AddRef(uint32_t hStore) {
    PsMemoryStore *st = ps_get_store(hStore);
    if (st == NULL) {
        return 0;
    }
    return ++st->ref_count;
}

WASM_EXPORT ULONG IPropertyStore_Release(uint32_t hStore) {
    PsMemoryStore *st = ps_get_store(hStore);
    if (st == NULL) {
        return 0;
    }
    if (st->ref_count > 1) {
        return --st->ref_count;
    }
    ps_clear_store_entries(st);
    st->in_use = FALSE;
    st->ref_count = 0;
    return 0;
}

WASM_EXPORT HRESULT IPropertyStore_SetReadOnly(uint32_t hStore, BOOL readOnly) {
    PsMemoryStore *st = ps_get_store(hStore);
    if (st == NULL) {
        return E_INVALIDARG;
    }
    st->read_only = readOnly ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT BOOL IPropertyStore_IsDirty(uint32_t hStore) {
    PsMemoryStore *st = ps_get_store(hStore);
    UINT i;
    if (st == NULL) {
        return FALSE;
    }
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        if (st->pending[i].valid) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT uint32_t IPropertyStore_GetCommitCount(uint32_t hStore) {
    PsMemoryStore *st = ps_get_store(hStore);
    return (st != NULL) ? st->commit_count : 0u;
}

WASM_EXPORT HRESULT IPropertyStore_GetCount(uint32_t hStore, DWORD *cProps) {
    PsMemoryStore *st = ps_get_store(hStore);
    PROPERTYKEY keys[PS_MAX_PROPS_PER_STORE];
    if (st == NULL || cProps == NULL) {
        return E_INVALIDARG;
    }
    *cProps = ps_collect_effective_keys(st, keys);
    return S_OK;
}

WASM_EXPORT HRESULT IPropertyStore_GetAt(uint32_t hStore, DWORD iProp, PROPERTYKEY *pkey) {
    PsMemoryStore *st = ps_get_store(hStore);
    PROPERTYKEY keys[PS_MAX_PROPS_PER_STORE];
    UINT count;
    if (st == NULL || pkey == NULL) {
        return E_INVALIDARG;
    }
    count = ps_collect_effective_keys(st, keys);
    if (iProp >= count) {
        return E_INVALIDARG;
    }
    *pkey = keys[iProp];
    return S_OK;
}

WASM_EXPORT HRESULT IPropertyStore_GetValue(uint32_t hStore, const PROPERTYKEY *key, PROPVARIANT *pv) {
    PsMemoryStore *st = ps_get_store(hStore);
    INT idx;
    if (st == NULL || key == NULL || pv == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(pv);
    idx = ps_find_pending(st, key);
    if (idx >= 0) {
        if (st->pending[idx].deleted) {
            return S_OK;
        }
        return PropVariantCopy(pv, &st->pending[idx].value);
    }
    idx = ps_find_committed(st, key);
    if (idx >= 0) {
        return PropVariantCopy(pv, &st->committed[idx].value);
    }
    return S_OK;
}

WASM_EXPORT HRESULT IPropertyStore_GetCommittedValue(uint32_t hStore, const PROPERTYKEY *key, PROPVARIANT *pv) {
    PsMemoryStore *st = ps_get_store(hStore);
    INT idx;
    if (st == NULL || key == NULL || pv == NULL) {
        return E_INVALIDARG;
    }
    PropVariantInit(pv);
    idx = ps_find_committed(st, key);
    if (idx >= 0) {
        return PropVariantCopy(pv, &st->committed[idx].value);
    }
    return S_OK;
}

WASM_EXPORT HRESULT IPropertyStore_SetValue(uint32_t hStore, const PROPERTYKEY *key, const PROPVARIANT *propvar) {
    PsMemoryStore *st = ps_get_store(hStore);
    INT idx;
    UINT i;
    PROPVARIANT copy;
    HRESULT hr;
    if (st == NULL || key == NULL || propvar == NULL) {
        return E_INVALIDARG;
    }
    if (st->read_only) {
        return STG_E_ACCESSDENIED;
    }
    PropVariantInit(&copy);
    if (!ps_is_empty(propvar)) {
        hr = PropVariantCopy(&copy, propvar);
        if (hr != S_OK) {
            return hr;
        }
    }
    idx = ps_find_pending(st, key);
    if (idx < 0) {
        for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
            if (!st->pending[i].valid) {
                idx = (INT)i;
                break;
            }
        }
        if (idx < 0) {
            PropVariantClear(&copy);
            return E_OUTOFMEMORY;
        }
        st->pending[idx].valid = TRUE;
        st->pending[idx].key = *key;
    } else {
        PropVariantClear(&st->pending[idx].value);
    }
    if (ps_is_empty(propvar)) {
        st->pending[idx].deleted = TRUE;
        PropVariantInit(&st->pending[idx].value);
    } else {
        st->pending[idx].deleted = FALSE;
        st->pending[idx].value = copy;
    }
    return S_OK;
}

WASM_EXPORT HRESULT IPropertyStore_Commit(uint32_t hStore) {
    PsMemoryStore *st = ps_get_store(hStore);
    UINT i, j;
    if (st == NULL) {
        return E_INVALIDARG;
    }
    if (st->read_only) {
        return STG_E_ACCESSDENIED;
    }
    for (i = 0; i < PS_MAX_PROPS_PER_STORE; i++) {
        INT c_idx;
        if (!st->pending[i].valid) {
            continue;
        }
        c_idx = ps_find_committed(st, &st->pending[i].key);
        if (st->pending[i].deleted) {
            if (c_idx >= 0) {
                PropVariantClear(&st->committed[c_idx].value);
                st->committed[c_idx].valid = FALSE;
            }
        } else {
            if (c_idx < 0) {
                for (j = 0; j < PS_MAX_PROPS_PER_STORE; j++) {
                    if (!st->committed[j].valid) {
                        c_idx = (INT)j;
                        break;
                    }
                }
                if (c_idx < 0) {
                    return E_OUTOFMEMORY;
                }
                st->committed[c_idx].valid = TRUE;
                st->committed[c_idx].key = st->pending[i].key;
            } else {
                PropVariantClear(&st->committed[c_idx].value);
            }
            st->committed[c_idx].value = st->pending[i].value;
            PropVariantInit(&st->pending[i].value);
        }
        st->pending[i].valid = FALSE;
        st->pending[i].deleted = FALSE;
    }
    st->commit_count++;
    return S_OK;
}
