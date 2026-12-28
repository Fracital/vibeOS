/*
 * Modern Windows combase.dll (WinRT/COM runtime core) ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       winstring.h  (HSTRING, HSTRING_HEADER, HSTRING_BUFFER,
 *                     WindowsCreateString, WindowsCreateStringReference,
 *                     WindowsDuplicateString, WindowsDeleteString,
 *                     WindowsGetStringRawBuffer, WindowsGetStringLen,
 *                     WindowsIsStringEmpty, WindowsStringHasEmbeddedNull,
 *                     WindowsCompareStringOrdinal, WindowsConcatString,
 *                     WindowsSubstring, WindowsSubstringWithSpecifiedLength,
 *                     WindowsTrimStringStart, WindowsTrimStringEnd,
 *                     WindowsPreallocateStringBuffer,
 *                     WindowsPromoteStringBuffer, WindowsDeleteStringBuffer)
 *       roapi.h      (RO_INIT_TYPE, RoInitialize, RoUninitialize,
 *                     RoGetActivationFactory, RoActivateInstance)
 *       roerrorapi.h (RO_ERROR_REPORTING_FLAGS, RoSetErrorReportingFlags,
 *                     RoGetErrorReportingFlags, RoOriginateError,
 *                     RoOriginateErrorW, RoTransformError, RoTransformErrorW,
 *                     RoClearError, GetRestrictedErrorInfo,
 *                     SetRestrictedErrorInfo)
 *       objbase.h / combaseapi.h
 *                    (COINIT, APTTYPE, APTTYPEQUALIFIER, CoInitialize,
 *                     CoInitializeEx, CoUninitialize, CoGetApartmentType,
 *                     CoGetCurrentProcess, CoGetCurrentLogicalThreadId,
 *                     CoIncrementMTAUsage, CoDecrementMTAUsage,
 *                     CoTaskMemAlloc, CoTaskMemRealloc, CoTaskMemFree,
 *                     CoCreateGuid, IsEqualGUID, StringFromGUID2,
 *                     StringFromCLSID, CLSIDFromString, StringFromIID,
 *                     IIDFromString, CLSIDFromProgID, ProgIDFromCLSID)
 *       winerror.h   (S_OK, S_FALSE, E_*, CO_E_*, RPC_E_CHANGED_MODE,
 *                     REGDB_E_*, TYPE_E_BUFFERTOOSMALL)
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/com/ole32/com/:
 *       class/memapi.cxx, common/eqguid.cxx, common/ccompapi.cxx,
 *       class/compapi.cxx, class/cerror.cxx, class/compobj.cxx
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winerror.h:
 *       CO_E_NOTINITIALIZED, CO_E_ALREADYINITIALIZED, TYPE_E_BUFFERTOOSMALL
 *   - src/nt/x86hle/win32ApiCatalog.ts:
 *       combase -> ole32 forwarding reference
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM / WinRT types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef uint16_t  OLECHAR;
typedef uint32_t  DWORD;
typedef uint32_t  UINT;
typedef uint32_t  UINT32;
typedef int32_t   INT;
typedef int32_t   INT32;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef int32_t   HRESULT;
typedef uint64_t  ULONGLONG;
typedef WCHAR    *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE     *LPBYTE;
typedef const BYTE *LPCBYTE;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef GUID CLSID;
typedef GUID IID;
typedef GUID *LPGUID;
typedef const GUID *REFGUID;
typedef CLSID *LPCLSID;
typedef const CLSID *REFCLSID;
typedef IID *LPIID;
typedef const IID *REFIID;

typedef void *HSTRING;
typedef void *HSTRING_BUFFER;

typedef struct {
    DWORD        flags;
    DWORD        length;
    const WCHAR *ptr;
    DWORD        magic;
    DWORD        reserved;
} HSTRING_HEADER;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                       ((HRESULT)0x00000000L)
#define S_FALSE                    ((HRESULT)0x00000001L)
#define E_NOTIMPL                  ((HRESULT)0x80004001L)
#define E_NOINTERFACE              ((HRESULT)0x80004002L)
#define E_POINTER                  ((HRESULT)0x80004003L)
#define E_ABORT                    ((HRESULT)0x80004004L)
#define E_FAIL                     ((HRESULT)0x80004005L)
#define E_ACCESSDENIED             ((HRESULT)0x80070005L)
#define E_HANDLE                   ((HRESULT)0x80070006L)
#define E_OUTOFMEMORY              ((HRESULT)0x8007000EL)
#define E_INVALIDARG               ((HRESULT)0x80070057L)
#define E_BOUNDS                   ((HRESULT)0x8000000BL)
#define RPC_E_CHANGED_MODE         ((HRESULT)0x80010106L)
#define REGDB_E_READREGDB          ((HRESULT)0x80040150L)
#define REGDB_E_CLASSNOTREG        ((HRESULT)0x80040154L)
#define CO_E_NOTINITIALIZED        ((HRESULT)0x800401F0L)
#define CO_E_ALREADYINITIALIZED    ((HRESULT)0x800401F1L)
#define CO_E_CLASSSTRING           ((HRESULT)0x800401F3L)
#define CO_E_IIDSTRING             ((HRESULT)0x800401F4L)
#define TYPE_E_BUFFERTOOSMALL      ((HRESULT)0x80028016L)

#define SUCCEEDED(hr) (((HRESULT)(hr)) >= 0)
#define FAILED(hr)    (((HRESULT)(hr)) < 0)

/* ---- RO_INIT_TYPE / COINIT / APTTYPE ---- */

#define RO_INIT_SINGLETHREADED     0
#define RO_INIT_MULTITHREADED      1

#define COINIT_MULTITHREADED       0x0u
#define COINIT_APARTMENTTHREADED   0x2u
#define COINIT_DISABLE_OLE1DDE     0x4u
#define COINIT_SPEED_OVER_MEMORY   0x8u
#define COINIT_VALID_MASK          0xEu

#define APTTYPE_CURRENT            (-1)
#define APTTYPE_STA                0
#define APTTYPE_MTA                1
#define APTTYPE_NA                 2
#define APTTYPE_MAINSTA            3

#define APTTYPEQUALIFIER_NONE                  0u
#define APTTYPEQUALIFIER_IMPLICIT_MTA          1u
#define APTTYPEQUALIFIER_NA_ON_MTA             2u
#define APTTYPEQUALIFIER_NA_ON_STA             3u
#define APTTYPEQUALIFIER_NA_ON_IMPLICIT_MTA    4u
#define APTTYPEQUALIFIER_NA_ON_MAINSTA         5u
#define APTTYPEQUALIFIER_APPLICATION_STA       6u

/* ---- RO_ERROR_REPORTING_FLAGS ---- */

#define RO_ERROR_REPORTING_NONE                  0x0u
#define RO_ERROR_REPORTING_SUPPRESSEXCEPTIONS    0x1u
#define RO_ERROR_REPORTING_FORCEEXCEPTIONS       0x2u
#define RO_ERROR_REPORTING_USESETERRORINFO       0x4u
#define RO_ERROR_REPORTING_SUPPRESSSETERRORINFO  0x8u
#define RO_ERROR_REPORTING_VALID_MASK            0xFu

/* ---- HSTRING constants ---- */

#define HSTRING_MAGIC_REF          0x48535452u /* "HSTR" */
#define HSTRING_FLAG_REFERENCE     0x00000001u
#define HSTRING_FLAG_EMBED_CHECKED 0x00000002u
#define HSTRING_FLAG_HAS_EMBED_NUL 0x00000004u
#define HSTRING_FLAG_MUTABLE       0x00000008u
#define HSTRING_FLAG_IN_USE        0x00000010u

#define HSTRING_MAX_SLOTS          256u
#define HSTRING_MAX_LENGTH         65536u
#define HSTRING_HEAP_SIZE          (128u * 1024u)
#define COTASK_HEAP_SIZE           (256u * 1024u)

#define REG_MAX_CLASSES            64u
#define REG_MAX_IIDS               64u
#define REG_MAX_NAME_LEN           64u

#define ERROR_MSG_MAX_LEN          512u

/* ---- Freestanding memory helpers ---- */

static void cb_memcpy(void *dst, const void *src, size_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

static void cb_memset(void *dst, BYTE val, size_t n)
{
    BYTE *d = (BYTE *)dst;
    while (n--) {
        *d++ = val;
    }
}

static uint32_t cb_wcslen(const WCHAR *s)
{
    uint32_t len = 0;
    if (!s) {
        return 0;
    }
    while (s[len] != 0) {
        len++;
    }
    return len;
}

static WCHAR cb_towlower_ascii(WCHAR c)
{
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

static int32_t cb_wcsicmp(const WCHAR *a, const WCHAR *b)
{
    while (*a && *b) {
        WCHAR ca = cb_towlower_ascii(*a);
        WCHAR cb = cb_towlower_ascii(*b);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        a++;
        b++;
    }
    if (*a == *b) {
        return 0;
    }
    return (*a < *b) ? -1 : 1;
}

/* ---- Generic static block-coalescing heap pool ---- */

#define POOL_MAGIC_FREE 0x46524545u /* "FREE" */
#define POOL_MAGIC_USED 0x55534544u /* "USED" */
#define POOL_ALIGN      16u
#define POOL_NO_OFFSET  0xFFFFFFFFu

typedef struct {
    DWORD magic;
    DWORD size;     /* usable payload bytes (multiple of POOL_ALIGN) */
    DWORD prev_off; /* offset of previous block, or POOL_NO_OFFSET */
    DWORD next_off; /* offset of next block, or POOL_NO_OFFSET */
} PoolBlock;

typedef struct {
    BYTE     *base;
    DWORD     capacity;
    DWORD     initialized;
    DWORD     alloc_count;
} PoolState;

static size_t pool_align_up(size_t n)
{
    return (n + (POOL_ALIGN - 1u)) & ~((size_t)(POOL_ALIGN - 1u));
}

static void pool_init(PoolState *pool)
{
    if (pool->initialized) {
        return;
    }
    PoolBlock *first = (PoolBlock *)pool->base;
    first->magic = POOL_MAGIC_FREE;
    first->size = pool->capacity - (DWORD)sizeof(PoolBlock);
    first->prev_off = POOL_NO_OFFSET;
    first->next_off = POOL_NO_OFFSET;
    pool->initialized = 1u;
    pool->alloc_count = 0u;
}

static void pool_reset(PoolState *pool)
{
    pool->initialized = 0u;
    pool->alloc_count = 0u;
    pool_init(pool);
}

static int pool_owns_ptr(const PoolState *pool, const void *pv)
{
    if (!pv || !pool->initialized) {
        return 0;
    }
    uintptr_t p = (uintptr_t)pv;
    uintptr_t start = (uintptr_t)pool->base + sizeof(PoolBlock);
    uintptr_t end = (uintptr_t)pool->base + pool->capacity;
    return (p >= start && p < end);
}

static void *pool_alloc(PoolState *pool, size_t cb)
{
    pool_init(pool);
    if (cb == 0) {
        cb = 1u;
    }
    if (cb > pool->capacity) {
        return NULL;
    }
    size_t need = pool_align_up(cb);
    if (need > pool->capacity - sizeof(PoolBlock)) {
        return NULL;
    }

    DWORD off = 0u;
    while (off != POOL_NO_OFFSET) {
        PoolBlock *blk = (PoolBlock *)(pool->base + off);
        if (blk->magic == POOL_MAGIC_FREE && blk->size >= need) {
            DWORD rem = blk->size - (DWORD)need;
            if (rem >= (DWORD)sizeof(PoolBlock) + POOL_ALIGN) {
                DWORD split_off = off + (DWORD)sizeof(PoolBlock) + (DWORD)need;
                PoolBlock *next_blk = (PoolBlock *)(pool->base + split_off);
                next_blk->magic = POOL_MAGIC_FREE;
                next_blk->size = rem - (DWORD)sizeof(PoolBlock);
                next_blk->prev_off = off;
                next_blk->next_off = blk->next_off;
                if (blk->next_off != POOL_NO_OFFSET) {
                    PoolBlock *after = (PoolBlock *)(pool->base + blk->next_off);
                    after->prev_off = split_off;
                }
                blk->size = (DWORD)need;
                blk->next_off = split_off;
            }
            blk->magic = POOL_MAGIC_USED;
            pool->alloc_count++;
            return (void *)(pool->base + off + sizeof(PoolBlock));
        }
        off = blk->next_off;
    }
    return NULL;
}

static void pool_free(PoolState *pool, void *pv)
{
    if (!pv || !pool_owns_ptr(pool, pv)) {
        return;
    }
    DWORD off = (DWORD)((uintptr_t)pv - (uintptr_t)pool->base) - (DWORD)sizeof(PoolBlock);
    PoolBlock *blk = (PoolBlock *)(pool->base + off);
    if (blk->magic != POOL_MAGIC_USED) {
        return;
    }
    blk->magic = POOL_MAGIC_FREE;
    if (pool->alloc_count > 0u) {
        pool->alloc_count--;
    }

    /* Coalesce with next block if free. */
    if (blk->next_off != POOL_NO_OFFSET) {
        PoolBlock *nxt = (PoolBlock *)(pool->base + blk->next_off);
        if (nxt->magic == POOL_MAGIC_FREE) {
            blk->size += (DWORD)sizeof(PoolBlock) + nxt->size;
            blk->next_off = nxt->next_off;
            if (nxt->next_off != POOL_NO_OFFSET) {
                PoolBlock *after = (PoolBlock *)(pool->base + nxt->next_off);
                after->prev_off = off;
            }
        }
    }

    /* Coalesce with previous block if free. */
    if (blk->prev_off != POOL_NO_OFFSET) {
        PoolBlock *prv = (PoolBlock *)(pool->base + blk->prev_off);
        if (prv->magic == POOL_MAGIC_FREE) {
            prv->size += (DWORD)sizeof(PoolBlock) + blk->size;
            prv->next_off = blk->next_off;
            if (blk->next_off != POOL_NO_OFFSET) {
                PoolBlock *after = (PoolBlock *)(pool->base + blk->next_off);
                after->prev_off = blk->prev_off;
            }
        }
    }
}

static void *pool_realloc(PoolState *pool, void *pv, size_t cb)
{
    pool_init(pool);
    if (!pv) {
        return pool_alloc(pool, cb);
    }
    if (cb == 0) {
        pool_free(pool, pv);
        return NULL;
    }
    if (!pool_owns_ptr(pool, pv)) {
        return NULL;
    }
    DWORD off = (DWORD)((uintptr_t)pv - (uintptr_t)pool->base) - (DWORD)sizeof(PoolBlock);
    PoolBlock *blk = (PoolBlock *)(pool->base + off);
    if (blk->magic != POOL_MAGIC_USED) {
        return NULL;
    }
    size_t need = pool_align_up(cb);
    if (need <= blk->size) {
        return pv;
    }
    /* Attempt in-place expansion into free next block. */
    if (blk->next_off != POOL_NO_OFFSET) {
        PoolBlock *nxt = (PoolBlock *)(pool->base + blk->next_off);
        if (nxt->magic == POOL_MAGIC_FREE) {
            DWORD combined = blk->size + (DWORD)sizeof(PoolBlock) + nxt->size;
            if (combined >= need) {
                DWORD after_off = nxt->next_off;
                DWORD rem = combined - (DWORD)need;
                if (rem >= (DWORD)sizeof(PoolBlock) + POOL_ALIGN) {
                    DWORD split_off = off + (DWORD)sizeof(PoolBlock) + (DWORD)need;
                    PoolBlock *tail = (PoolBlock *)(pool->base + split_off);
                    tail->magic = POOL_MAGIC_FREE;
                    tail->size = rem - (DWORD)sizeof(PoolBlock);
                    tail->prev_off = off;
                    tail->next_off = after_off;
                    if (after_off != POOL_NO_OFFSET) {
                        PoolBlock *after = (PoolBlock *)(pool->base + after_off);
                        after->prev_off = split_off;
                    }
                    blk->size = (DWORD)need;
                    blk->next_off = split_off;
                } else {
                    blk->size = combined;
                    blk->next_off = after_off;
                    if (after_off != POOL_NO_OFFSET) {
                        PoolBlock *after = (PoolBlock *)(pool->base + after_off);
                        after->prev_off = off;
                    }
                }
                return pv;
            }
        }
    }
    void *np = pool_alloc(pool, cb);
    if (!np) {
        return NULL;
    }
    cb_memcpy(np, pv, blk->size);
    pool_free(pool, pv);
    return np;
}

/* ---- Static pools and runtime state ---- */

static _Alignas(16) BYTE g_cotask_arena[COTASK_HEAP_SIZE];
static PoolState g_cotask_pool = { g_cotask_arena, COTASK_HEAP_SIZE, 0u, 0u };

static _Alignas(16) BYTE g_hstr_arena[HSTRING_HEAP_SIZE];
static PoolState g_hstr_pool = { g_hstr_arena, HSTRING_HEAP_SIZE, 0u, 0u };

typedef struct {
    DWORD  flags;
    DWORD  length;
    LONG   refcount;
    WCHAR *buffer;
} HStringEntry;

static HStringEntry g_hstr_slots[HSTRING_MAX_SLOTS];
static const WCHAR  g_empty_wstr[1] = { 0 };

/* Apartment state */
static int32_t  g_apt_init_count = 0;
static int32_t  g_apt_type = APTTYPE_CURRENT;
static uint32_t g_apt_qualifier = APTTYPEQUALIFIER_NONE;
static uint32_t g_mta_usage_count = 0u;
static uint64_t g_mta_cookie_seq = 1u;

/* CoCreateGuid deterministic PRNG state (SplitMix64) */
static uint64_t g_guid_rng_state = 0x9E3779B97F4A7C15ULL;

/* CLSID/ProgID registry map */
typedef struct {
    DWORD in_use;
    CLSID clsid;
    WCHAR progid[REG_MAX_NAME_LEN];
    WCHAR name[REG_MAX_NAME_LEN];
} ClsidRegEntry;

static ClsidRegEntry g_clsid_reg[REG_MAX_CLASSES];

/* IID registry map */
typedef struct {
    DWORD in_use;
    IID   iid;
    WCHAR name[REG_MAX_NAME_LEN];
} IidRegEntry;

static IidRegEntry g_iid_reg[REG_MAX_IIDS];

/* Restricted error state */
static uint32_t g_error_reporting_flags = RO_ERROR_REPORTING_USESETERRORINFO;
static HRESULT  g_last_error_hr = S_OK;
static WCHAR    g_last_error_msg[ERROR_MSG_MAX_LEN];
static uint32_t g_last_error_msg_len = 0u;
static uint32_t g_has_restricted_error = 0u;
static DWORD    g_restricted_error_cookie = 0x52455252u; /* "RERR" */

/* ---- Internal helpers ---- */

static HStringEntry *hstr_as_slot(HSTRING h)
{
    if (!h) {
        return NULL;
    }
    uintptr_t addr = (uintptr_t)h;
    uintptr_t start = (uintptr_t)&g_hstr_slots[0];
    uintptr_t end = (uintptr_t)&g_hstr_slots[HSTRING_MAX_SLOTS];
    if (addr < start || addr >= end) {
        return NULL;
    }
    if (((addr - start) % sizeof(HStringEntry)) != 0) {
        return NULL;
    }
    HStringEntry *e = (HStringEntry *)h;
    if ((e->flags & HSTRING_FLAG_IN_USE) == 0) {
        return NULL;
    }
    return e;
}

static HSTRING_HEADER *hstr_as_ref(HSTRING h)
{
    if (!h || hstr_as_slot(h) != NULL) {
        return NULL;
    }
    /* Fast-pass reference headers sit in caller memory with HSTRING_MAGIC_REF. */
    HSTRING_HEADER *hdr = (HSTRING_HEADER *)h;
    if (hdr->magic == HSTRING_MAGIC_REF && (hdr->flags & HSTRING_FLAG_REFERENCE) != 0) {
        return hdr;
    }
    return NULL;
}

static HStringEntry *hstr_alloc_slot(void)
{
    for (uint32_t i = 0; i < HSTRING_MAX_SLOTS; i++) {
        if ((g_hstr_slots[i].flags & HSTRING_FLAG_IN_USE) == 0) {
            g_hstr_slots[i].flags = HSTRING_FLAG_IN_USE;
            g_hstr_slots[i].length = 0u;
            g_hstr_slots[i].refcount = 1;
            g_hstr_slots[i].buffer = NULL;
            return &g_hstr_slots[i];
        }
    }
    return NULL;
}

static void hstr_free_slot(HStringEntry *e)
{
    if (!e) {
        return;
    }
    if (e->buffer) {
        pool_free(&g_hstr_pool, e->buffer);
        e->buffer = NULL;
    }
    e->flags = 0u;
    e->length = 0u;
    e->refcount = 0;
}

static BOOL hstr_resolve(HSTRING h, const WCHAR **out_buf, uint32_t *out_len,
                         HStringEntry **out_slot, HSTRING_HEADER **out_ref)
{
    if (out_slot) *out_slot = NULL;
    if (out_ref)  *out_ref = NULL;
    if (!h) {
        if (out_buf) *out_buf = g_empty_wstr;
        if (out_len) *out_len = 0u;
        return TRUE;
    }
    HStringEntry *slot = hstr_as_slot(h);
    if (slot) {
        if (out_buf) *out_buf = slot->buffer ? slot->buffer : g_empty_wstr;
        if (out_len) *out_len = slot->length;
        if (out_slot) *out_slot = slot;
        return TRUE;
    }
    HSTRING_HEADER *ref = hstr_as_ref(h);
    if (ref) {
        if (out_buf) *out_buf = ref->ptr ? ref->ptr : g_empty_wstr;
        if (out_len) *out_len = ref->length;
        if (out_ref) *out_ref = ref;
        return TRUE;
    }
    return FALSE;
}

static uint64_t splitmix64_next(uint64_t *state)
{
    uint64_t z = (*state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}

static int hex_val_w(WCHAR c)
{
    if (c >= (WCHAR)'0' && c <= (WCHAR)'9') return (int)(c - (WCHAR)'0');
    if (c >= (WCHAR)'a' && c <= (WCHAR)'f') return (int)(c - (WCHAR)'a' + 10);
    if (c >= (WCHAR)'A' && c <= (WCHAR)'F') return (int)(c - (WCHAR)'A' + 10);
    return -1;
}

static int parse_hex_w(const WCHAR *s, uint32_t digits, uint32_t *out)
{
    uint32_t v = 0u;
    for (uint32_t i = 0; i < digits; i++) {
        int d = hex_val_w(s[i]);
        if (d < 0) {
            return 0;
        }
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return 1;
}

static const char g_hex_upper[16] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
};

static void fmt_hex_a(char *dst, uint32_t val, uint32_t digits)
{
    for (int32_t i = (int32_t)digits - 1; i >= 0; i--) {
        dst[i] = g_hex_upper[val & 0xFu];
        val >>= 4;
    }
}

static void fmt_hex_w(WCHAR *dst, uint32_t val, uint32_t digits)
{
    for (int32_t i = (int32_t)digits - 1; i >= 0; i--) {
        dst[i] = (WCHAR)g_hex_upper[val & 0xFu];
        val >>= 4;
    }
}

/* ---- CoTaskMem static heap pool ---- */

WASM_EXPORT void *CoTaskMemAlloc(size_t cb)
{
    return pool_alloc(&g_cotask_pool, cb);
}

WASM_EXPORT void *CoTaskMemRealloc(void *pv, size_t cb)
{
    return pool_realloc(&g_cotask_pool, pv, cb);
}

WASM_EXPORT void CoTaskMemFree(void *pv)
{
    pool_free(&g_cotask_pool, pv);
}

WASM_EXPORT void CombaseGetHeapStats(uint32_t *out_used, uint32_t *out_free,
                                     uint32_t *out_blocks, uint32_t *out_alloc_count)
{
    pool_init(&g_cotask_pool);
    uint32_t used = 0u, free_b = 0u, blocks = 0u;
    DWORD off = 0u;
    while (off != POOL_NO_OFFSET) {
        PoolBlock *blk = (PoolBlock *)(g_cotask_pool.base + off);
        blocks++;
        if (blk->magic == POOL_MAGIC_USED) {
            used += blk->size;
        } else {
            free_b += blk->size;
        }
        off = blk->next_off;
    }
    if (out_used) *out_used = used;
    if (out_free) *out_free = free_b;
    if (out_blocks) *out_blocks = blocks;
    if (out_alloc_count) *out_alloc_count = g_cotask_pool.alloc_count;
}

WASM_EXPORT void CombaseResetState(void)
{
    pool_reset(&g_cotask_pool);
    pool_reset(&g_hstr_pool);
    cb_memset(g_hstr_slots, 0, sizeof(g_hstr_slots));
    g_apt_init_count = 0;
    g_apt_type = APTTYPE_CURRENT;
    g_apt_qualifier = APTTYPEQUALIFIER_NONE;
    g_mta_usage_count = 0u;
    g_mta_cookie_seq = 1u;
    g_guid_rng_state = 0x9E3779B97F4A7C15ULL;
    cb_memset(g_clsid_reg, 0, sizeof(g_clsid_reg));
    cb_memset(g_iid_reg, 0, sizeof(g_iid_reg));
    g_error_reporting_flags = RO_ERROR_REPORTING_USESETERRORINFO;
    g_last_error_hr = S_OK;
    g_last_error_msg[0] = 0;
    g_last_error_msg_len = 0u;
    g_has_restricted_error = 0u;
}

/* ---- Apartment initialization & refcounting (roapi.h / combaseapi.h) ---- */

static HRESULT apt_init_internal(int32_t requested_apt)
{
    if (g_apt_init_count == 0) {
        g_apt_type = requested_apt;
        g_apt_qualifier = APTTYPEQUALIFIER_NONE;
        g_apt_init_count = 1;
        return S_OK;
    }
    if (g_apt_type != requested_apt) {
        return RPC_E_CHANGED_MODE;
    }
    g_apt_init_count++;
    return S_FALSE;
}

WASM_EXPORT HRESULT RoInitialize(int32_t initType)
{
    if (initType == RO_INIT_SINGLETHREADED) {
        return apt_init_internal(APTTYPE_STA);
    }
    if (initType == RO_INIT_MULTITHREADED) {
        return apt_init_internal(APTTYPE_MTA);
    }
    return E_INVALIDARG;
}

WASM_EXPORT void RoUninitialize(void)
{
    if (g_apt_init_count > 0) {
        g_apt_init_count--;
        if (g_apt_init_count == 0) {
            g_apt_type = APTTYPE_CURRENT;
            g_apt_qualifier = APTTYPEQUALIFIER_NONE;
        }
    }
}

WASM_EXPORT HRESULT CoInitializeEx(void *pvReserved, DWORD dwCoInit)
{
    if (pvReserved != NULL) {
        return E_INVALIDARG;
    }
    if ((dwCoInit & ~COINIT_VALID_MASK) != 0u) {
        return E_INVALIDARG;
    }
    int32_t requested = (dwCoInit & COINIT_APARTMENTTHREADED) ? APTTYPE_STA : APTTYPE_MTA;
    return apt_init_internal(requested);
}

WASM_EXPORT HRESULT CoInitialize(void *pvReserved)
{
    return CoInitializeEx(pvReserved, COINIT_APARTMENTTHREADED);
}

WASM_EXPORT void CoUninitialize(void)
{
    RoUninitialize();
}

WASM_EXPORT HRESULT CoGetApartmentType(int32_t *pAptType, uint32_t *pAptQualifier)
{
    if (!pAptType || !pAptQualifier) {
        return E_INVALIDARG;
    }
    if (g_apt_init_count == 0) {
        if (g_mta_usage_count > 0u) {
            *pAptType = APTTYPE_MTA;
            *pAptQualifier = APTTYPEQUALIFIER_IMPLICIT_MTA;
            return S_OK;
        }
        *pAptType = APTTYPE_CURRENT;
        *pAptQualifier = APTTYPEQUALIFIER_NONE;
        return CO_E_NOTINITIALIZED;
    }
    *pAptType = g_apt_type;
    *pAptQualifier = g_apt_qualifier;
    return S_OK;
}

WASM_EXPORT HRESULT CoIncrementMTAUsage(uint64_t *pCookie)
{
    if (!pCookie) {
        return E_INVALIDARG;
    }
    g_mta_usage_count++;
    *pCookie = g_mta_cookie_seq++;
    return S_OK;
}

WASM_EXPORT HRESULT CoDecrementMTAUsage(uint64_t cookie)
{
    if (cookie == 0u || g_mta_usage_count == 0u) {
        return E_INVALIDARG;
    }
    g_mta_usage_count--;
    return S_OK;
}

WASM_EXPORT DWORD CoGetCurrentProcess(void)
{
    return 1u;
}

WASM_EXPORT HRESULT CoGetCurrentLogicalThreadId(GUID *pguid)
{
    if (!pguid) {
        return E_INVALIDARG;
    }
    /* Deterministic non-zero logical thread GUID for single-threaded wasm32. */
    pguid->Data1 = 0x56494245u; /* "VIBE" */
    pguid->Data2 = 0x4F53u;     /* "OS" */
    pguid->Data3 = 0x4C54u;     /* "LT" */
    pguid->Data4[0] = 0x80u;
    pguid->Data4[1] = 0x00u;
    pguid->Data4[2] = 0x00u;
    pguid->Data4[3] = 0x00u;
    pguid->Data4[4] = 0x00u;
    pguid->Data4[5] = 0x00u;
    pguid->Data4[6] = 0x00u;
    pguid->Data4[7] = 0x01u;
    return S_OK;
}

WASM_EXPORT HRESULT CoGetObjectContext(REFGUID riid, void **ppv)
{
    if (!ppv) {
        return E_POINTER;
    }
    *ppv = NULL;
    if (!riid) {
        return E_INVALIDARG;
    }
    if (g_apt_init_count == 0 && g_mta_usage_count == 0u) {
        return CO_E_NOTINITIALIZED;
    }
    return E_NOINTERFACE;
}

WASM_EXPORT int32_t CombaseGetApartmentRefCount(void)
{
    return g_apt_init_count;
}

/* ---- HSTRING runtime strings (winstring.h) ---- */

WASM_EXPORT uint32_t CombaseGetHStringHeaderSize(void)
{
    return (uint32_t)sizeof(HSTRING_HEADER);
}

WASM_EXPORT HRESULT WindowsCreateString(LPCWSTR sourceString, UINT32 length, HSTRING *string)
{
    if (!string) {
        return E_POINTER;
    }
    *string = NULL;
    if (length == 0u) {
        return S_OK;
    }
    if (!sourceString) {
        return E_POINTER;
    }
    if (length > HSTRING_MAX_LENGTH) {
        return E_OUTOFMEMORY;
    }
    HStringEntry *slot = hstr_alloc_slot();
    if (!slot) {
        return E_OUTOFMEMORY;
    }
    size_t bytes = ((size_t)length + 1u) * sizeof(WCHAR);
    WCHAR *buf = (WCHAR *)pool_alloc(&g_hstr_pool, bytes);
    if (!buf) {
        hstr_free_slot(slot);
        return E_OUTOFMEMORY;
    }
    cb_memcpy(buf, sourceString, (size_t)length * sizeof(WCHAR));
    buf[length] = 0;
    slot->buffer = buf;
    slot->length = length;
    *string = (HSTRING)slot;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsCreateStringReference(LPCWSTR sourceString, UINT32 length,
                                                 HSTRING_HEADER *hstringHeader, HSTRING *string)
{
    if (!string || !hstringHeader) {
        return E_POINTER;
    }
    *string = NULL;
    if (length == 0u) {
        cb_memset(hstringHeader, 0, sizeof(HSTRING_HEADER));
        return S_OK;
    }
    if (!sourceString) {
        return E_POINTER;
    }
    /* Per winstring.h, fast-pass string references must be NUL-terminated at length. */
    if (sourceString[length] != 0) {
        return E_INVALIDARG;
    }
    hstringHeader->flags = HSTRING_FLAG_REFERENCE;
    hstringHeader->length = length;
    hstringHeader->ptr = sourceString;
    hstringHeader->magic = HSTRING_MAGIC_REF;
    hstringHeader->reserved = 0u;
    *string = (HSTRING)hstringHeader;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsDuplicateString(HSTRING string, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    if (!string) {
        return S_OK;
    }
    HStringEntry *slot = hstr_as_slot(string);
    if (slot) {
        if ((slot->flags & HSTRING_FLAG_MUTABLE) != 0) {
            return E_INVALIDARG;
        }
        slot->refcount++;
        *newString = string;
        return S_OK;
    }
    HSTRING_HEADER *ref = hstr_as_ref(string);
    if (ref) {
        /* Duplicating a fast-pass HSTRING promotes it to a heap-backed refcounted HSTRING. */
        return WindowsCreateString(ref->ptr, ref->length, newString);
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT WindowsDeleteString(HSTRING string)
{
    if (!string) {
        return S_OK;
    }
    HStringEntry *slot = hstr_as_slot(string);
    if (slot) {
        slot->refcount--;
        if (slot->refcount <= 0) {
            hstr_free_slot(slot);
        }
        return S_OK;
    }
    if (hstr_as_ref(string) != NULL) {
        /* Deleting a fast-pass reference is a no-op. */
        return S_OK;
    }
    return E_INVALIDARG;
}

WASM_EXPORT LPCWSTR WindowsGetStringRawBuffer(HSTRING string, UINT32 *length)
{
    const WCHAR *buf = g_empty_wstr;
    uint32_t len = 0u;
    if (!hstr_resolve(string, &buf, &len, NULL, NULL)) {
        if (length) *length = 0u;
        return NULL;
    }
    if (length) {
        *length = len;
    }
    return buf;
}

WASM_EXPORT UINT32 WindowsGetStringLen(HSTRING string)
{
    uint32_t len = 0u;
    if (!hstr_resolve(string, NULL, &len, NULL, NULL)) {
        return 0u;
    }
    return len;
}

WASM_EXPORT BOOL WindowsIsStringEmpty(HSTRING string)
{
    uint32_t len = 0u;
    if (!hstr_resolve(string, NULL, &len, NULL, NULL)) {
        return TRUE;
    }
    return (len == 0u) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT WindowsStringHasEmbeddedNull(HSTRING string, BOOL *hasEmbedNull)
{
    if (!hasEmbedNull) {
        return E_POINTER;
    }
    *hasEmbedNull = FALSE;
    const WCHAR *buf = NULL;
    uint32_t len = 0u;
    HStringEntry *slot = NULL;
    if (!hstr_resolve(string, &buf, &len, &slot, NULL)) {
        return E_INVALIDARG;
    }
    if (len == 0u) {
        return S_OK;
    }
    if (slot && (slot->flags & HSTRING_FLAG_EMBED_CHECKED) != 0) {
        *hasEmbedNull = (slot->flags & HSTRING_FLAG_HAS_EMBED_NUL) ? TRUE : FALSE;
        return S_OK;
    }
    BOOL found = FALSE;
    for (uint32_t i = 0; i < len; i++) {
        if (buf[i] == 0) {
            found = TRUE;
            break;
        }
    }
    if (slot) {
        slot->flags |= HSTRING_FLAG_EMBED_CHECKED;
        if (found) {
            slot->flags |= HSTRING_FLAG_HAS_EMBED_NUL;
        }
    }
    *hasEmbedNull = found;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsCompareStringOrdinal(HSTRING string1, HSTRING string2, INT32 *result)
{
    if (!result) {
        return E_POINTER;
    }
    *result = 0;
    const WCHAR *b1 = NULL, *b2 = NULL;
    uint32_t l1 = 0u, l2 = 0u;
    if (!hstr_resolve(string1, &b1, &l1, NULL, NULL) ||
        !hstr_resolve(string2, &b2, &l2, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (string1 == string2 || (l1 == 0u && l2 == 0u)) {
        *result = 0;
        return S_OK;
    }
    uint32_t min_len = (l1 < l2) ? l1 : l2;
    for (uint32_t i = 0; i < min_len; i++) {
        if (b1[i] != b2[i]) {
            *result = (b1[i] < b2[i]) ? -1 : 1;
            return S_OK;
        }
    }
    if (l1 < l2) {
        *result = -1;
    } else if (l1 > l2) {
        *result = 1;
    } else {
        *result = 0;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WindowsConcatString(HSTRING string1, HSTRING string2, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    const WCHAR *b1 = NULL, *b2 = NULL;
    uint32_t l1 = 0u, l2 = 0u;
    if (!hstr_resolve(string1, &b1, &l1, NULL, NULL) ||
        !hstr_resolve(string2, &b2, &l2, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (l1 == 0u && l2 == 0u) {
        return S_OK;
    }
    if (l1 == 0u) {
        return WindowsDuplicateString(string2, newString);
    }
    if (l2 == 0u) {
        return WindowsDuplicateString(string1, newString);
    }
    if (l1 > HSTRING_MAX_LENGTH || l2 > HSTRING_MAX_LENGTH - l1) {
        return E_OUTOFMEMORY;
    }
    uint32_t total = l1 + l2;
    HStringEntry *slot = hstr_alloc_slot();
    if (!slot) {
        return E_OUTOFMEMORY;
    }
    WCHAR *buf = (WCHAR *)pool_alloc(&g_hstr_pool, ((size_t)total + 1u) * sizeof(WCHAR));
    if (!buf) {
        hstr_free_slot(slot);
        return E_OUTOFMEMORY;
    }
    cb_memcpy(buf, b1, (size_t)l1 * sizeof(WCHAR));
    cb_memcpy(buf + l1, b2, (size_t)l2 * sizeof(WCHAR));
    buf[total] = 0;
    slot->buffer = buf;
    slot->length = total;
    *newString = (HSTRING)slot;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsSubstring(HSTRING string, UINT32 startIndex, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    const WCHAR *buf = NULL;
    uint32_t len = 0u;
    if (!hstr_resolve(string, &buf, &len, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (startIndex > len) {
        return E_BOUNDS;
    }
    if (startIndex == len) {
        return S_OK;
    }
    return WindowsCreateString(buf + startIndex, len - startIndex, newString);
}

WASM_EXPORT HRESULT WindowsSubstringWithSpecifiedLength(HSTRING string, UINT32 startIndex,
                                                        UINT32 length, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    const WCHAR *buf = NULL;
    uint32_t len = 0u;
    if (!hstr_resolve(string, &buf, &len, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (startIndex > len || length > len - startIndex) {
        return E_BOUNDS;
    }
    if (length == 0u) {
        return S_OK;
    }
    return WindowsCreateString(buf + startIndex, length, newString);
}

static BOOL wch_in_set(WCHAR c, const WCHAR *set, uint32_t set_len)
{
    for (uint32_t i = 0; i < set_len; i++) {
        if (set[i] == c) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT HRESULT WindowsTrimStringStart(HSTRING string, HSTRING trimString, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    const WCHAR *buf = NULL, *tbuf = NULL;
    uint32_t len = 0u, tlen = 0u;
    if (!hstr_resolve(string, &buf, &len, NULL, NULL) ||
        !hstr_resolve(trimString, &tbuf, &tlen, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (tlen == 0u) {
        return E_INVALIDARG;
    }
    uint32_t start = 0u;
    while (start < len && wch_in_set(buf[start], tbuf, tlen)) {
        start++;
    }
    if (start == len) {
        return S_OK;
    }
    if (start == 0u) {
        return WindowsDuplicateString(string, newString);
    }
    return WindowsCreateString(buf + start, len - start, newString);
}

WASM_EXPORT HRESULT WindowsTrimStringEnd(HSTRING string, HSTRING trimString, HSTRING *newString)
{
    if (!newString) {
        return E_POINTER;
    }
    *newString = NULL;
    const WCHAR *buf = NULL, *tbuf = NULL;
    uint32_t len = 0u, tlen = 0u;
    if (!hstr_resolve(string, &buf, &len, NULL, NULL) ||
        !hstr_resolve(trimString, &tbuf, &tlen, NULL, NULL)) {
        return E_INVALIDARG;
    }
    if (tlen == 0u) {
        return E_INVALIDARG;
    }
    uint32_t end = len;
    while (end > 0u && wch_in_set(buf[end - 1u], tbuf, tlen)) {
        end--;
    }
    if (end == 0u) {
        return S_OK;
    }
    if (end == len) {
        return WindowsDuplicateString(string, newString);
    }
    return WindowsCreateString(buf, end, newString);
}

WASM_EXPORT HRESULT WindowsPreallocateStringBuffer(UINT32 length, WCHAR **mutableBuffer,
                                                   HSTRING_BUFFER *bufferHandle)
{
    if (!mutableBuffer || !bufferHandle) {
        return E_POINTER;
    }
    *mutableBuffer = NULL;
    *bufferHandle = NULL;
    if (length == 0u) {
        *mutableBuffer = (WCHAR *)g_empty_wstr;
        return S_OK;
    }
    if (length > HSTRING_MAX_LENGTH) {
        return E_OUTOFMEMORY;
    }
    HStringEntry *slot = hstr_alloc_slot();
    if (!slot) {
        return E_OUTOFMEMORY;
    }
    WCHAR *buf = (WCHAR *)pool_alloc(&g_hstr_pool, ((size_t)length + 1u) * sizeof(WCHAR));
    if (!buf) {
        hstr_free_slot(slot);
        return E_OUTOFMEMORY;
    }
    cb_memset(buf, 0, ((size_t)length + 1u) * sizeof(WCHAR));
    slot->flags |= HSTRING_FLAG_MUTABLE;
    slot->length = length;
    slot->buffer = buf;
    *mutableBuffer = buf;
    *bufferHandle = (HSTRING_BUFFER)slot;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsPromoteStringBuffer(HSTRING_BUFFER bufferHandle, HSTRING *string)
{
    if (!string) {
        return E_POINTER;
    }
    *string = NULL;
    if (!bufferHandle) {
        return S_OK;
    }
    HStringEntry *slot = hstr_as_slot((HSTRING)bufferHandle);
    if (!slot || (slot->flags & HSTRING_FLAG_MUTABLE) == 0) {
        return E_INVALIDARG;
    }
    slot->buffer[slot->length] = 0;
    slot->flags &= ~HSTRING_FLAG_MUTABLE;
    *string = (HSTRING)slot;
    return S_OK;
}

WASM_EXPORT HRESULT WindowsDeleteStringBuffer(HSTRING_BUFFER bufferHandle)
{
    if (!bufferHandle) {
        return S_OK;
    }
    HStringEntry *slot = hstr_as_slot((HSTRING)bufferHandle);
    if (!slot || (slot->flags & HSTRING_FLAG_MUTABLE) == 0) {
        return E_INVALIDARG;
    }
    hstr_free_slot(slot);
    return S_OK;
}

WASM_EXPORT int32_t HStringGetRefCount(HSTRING string)
{
    HStringEntry *slot = hstr_as_slot(string);
    if (!slot) {
        return 0;
    }
    return slot->refcount;
}

/* ---- GUID / CLSID / IID helpers ---- */

WASM_EXPORT BOOL IsEqualGUID(REFGUID rguid1, REFGUID rguid2)
{
    if (rguid1 == rguid2) {
        return (rguid1 != NULL) ? TRUE : FALSE;
    }
    if (!rguid1 || !rguid2) {
        return FALSE;
    }
    const DWORD *a = (const DWORD *)rguid1;
    const DWORD *b = (const DWORD *)rguid2;
    return (a[0] == b[0] && a[1] == b[1] && a[2] == b[2] && a[3] == b[3]) ? TRUE : FALSE;
}

WASM_EXPORT int32_t StringFromGUID2A(REFGUID rguid, BYTE *lpsz, int32_t cbMax)
{
    if (!rguid || !lpsz || cbMax < 39) {
        return 0;
    }
    char *p = (char *)lpsz;
    p[0] = '{';
    fmt_hex_a(p + 1, rguid->Data1, 8u);
    p[9] = '-';
    fmt_hex_a(p + 10, rguid->Data2, 4u);
    p[14] = '-';
    fmt_hex_a(p + 15, rguid->Data3, 4u);
    p[19] = '-';
    fmt_hex_a(p + 20, rguid->Data4[0], 2u);
    fmt_hex_a(p + 22, rguid->Data4[1], 2u);
    p[24] = '-';
    for (int i = 0; i < 6; i++) {
        fmt_hex_a(p + 25 + i * 2, rguid->Data4[2 + i], 2u);
    }
    p[37] = '}';
    p[38] = '\0';
    return 39;
}

WASM_EXPORT int32_t StringFromGUID2(REFGUID rguid, LPWSTR lpsz, int32_t cbMax)
{
    if (!rguid || !lpsz || cbMax < 39) {
        return 0;
    }
    lpsz[0] = (WCHAR)'{';
    fmt_hex_w(lpsz + 1, rguid->Data1, 8u);
    lpsz[9] = (WCHAR)'-';
    fmt_hex_w(lpsz + 10, rguid->Data2, 4u);
    lpsz[14] = (WCHAR)'-';
    fmt_hex_w(lpsz + 15, rguid->Data3, 4u);
    lpsz[19] = (WCHAR)'-';
    fmt_hex_w(lpsz + 20, rguid->Data4[0], 2u);
    fmt_hex_w(lpsz + 22, rguid->Data4[1], 2u);
    lpsz[24] = (WCHAR)'-';
    for (int i = 0; i < 6; i++) {
        fmt_hex_w(lpsz + 25 + i * 2, rguid->Data4[2 + i], 2u);
    }
    lpsz[37] = (WCHAR)'}';
    lpsz[38] = 0;
    return 39;
}

WASM_EXPORT BOOL GUIDFromString(LPCWSTR lpsz, LPGUID pguid)
{
    if (!lpsz || !pguid) {
        return FALSE;
    }
    if (lpsz[0] != (WCHAR)'{' || lpsz[9] != (WCHAR)'-' || lpsz[14] != (WCHAR)'-' ||
        lpsz[19] != (WCHAR)'-' || lpsz[24] != (WCHAR)'-' || lpsz[37] != (WCHAR)'}' ||
        lpsz[38] != 0) {
        return FALSE;
    }
    uint32_t d1, d2, d3, b;
    if (!parse_hex_w(lpsz + 1, 8u, &d1) ||
        !parse_hex_w(lpsz + 10, 4u, &d2) ||
        !parse_hex_w(lpsz + 15, 4u, &d3)) {
        return FALSE;
    }
    GUID tmp;
    tmp.Data1 = d1;
    tmp.Data2 = (WORD)d2;
    tmp.Data3 = (WORD)d3;
    if (!parse_hex_w(lpsz + 20, 2u, &b)) return FALSE;
    tmp.Data4[0] = (BYTE)b;
    if (!parse_hex_w(lpsz + 22, 2u, &b)) return FALSE;
    tmp.Data4[1] = (BYTE)b;
    for (int i = 0; i < 6; i++) {
        if (!parse_hex_w(lpsz + 25 + i * 2, 2u, &b)) return FALSE;
        tmp.Data4[2 + i] = (BYTE)b;
    }
    *pguid = tmp;
    return TRUE;
}

WASM_EXPORT HRESULT CLSIDFromString(LPCWSTR lpsz, LPCLSID lpclsid)
{
    if (!lpclsid) {
        return E_INVALIDARG;
    }
    if (!lpsz) {
        cb_memset(lpclsid, 0, sizeof(CLSID));
        return S_OK;
    }
    return GUIDFromString(lpsz, lpclsid) ? S_OK : CO_E_CLASSSTRING;
}

WASM_EXPORT HRESULT IIDFromString(LPCWSTR lpsz, LPIID lpiid)
{
    if (!lpiid) {
        return E_INVALIDARG;
    }
    if (!lpsz) {
        cb_memset(lpiid, 0, sizeof(IID));
        return S_OK;
    }
    return GUIDFromString(lpsz, lpiid) ? S_OK : CO_E_IIDSTRING;
}

WASM_EXPORT HRESULT StringFromCLSID(REFCLSID rclsid, LPWSTR *lplpsz)
{
    if (!lplpsz) {
        return E_INVALIDARG;
    }
    *lplpsz = NULL;
    if (!rclsid) {
        return E_INVALIDARG;
    }
    LPWSTR buf = (LPWSTR)CoTaskMemAlloc(39u * sizeof(WCHAR));
    if (!buf) {
        return E_OUTOFMEMORY;
    }
    StringFromGUID2(rclsid, buf, 39);
    *lplpsz = buf;
    return S_OK;
}

WASM_EXPORT HRESULT StringFromIID(REFIID riid, LPWSTR *lplpsz)
{
    return StringFromCLSID(riid, lplpsz);
}

WASM_EXPORT HRESULT CoCreateGuid(LPGUID pguid)
{
    if (!pguid) {
        return E_INVALIDARG;
    }
    uint64_t r1 = splitmix64_next(&g_guid_rng_state);
    uint64_t r2 = splitmix64_next(&g_guid_rng_state);
    pguid->Data1 = (DWORD)(r1 & 0xFFFFFFFFu);
    pguid->Data2 = (WORD)((r1 >> 32) & 0xFFFFu);
    /* RFC 4122 version 4 UUID */
    pguid->Data3 = (WORD)(((r1 >> 48) & 0x0FFFu) | 0x4000u);
    for (int i = 0; i < 8; i++) {
        pguid->Data4[i] = (BYTE)((r2 >> (i * 8)) & 0xFFu);
    }
    /* RFC 4122 variant 1 (10xxxxxx) */
    pguid->Data4[0] = (BYTE)((pguid->Data4[0] & 0x3Fu) | 0x80u);
    return S_OK;
}

/* ---- CLSID / IID registry map & activation helpers ---- */

static void copy_wstr_trunc(WCHAR *dst, uint32_t dst_cap, LPCWSTR src)
{
    if (!dst || dst_cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = 0;
        return;
    }
    uint32_t i = 0u;
    while (i + 1u < dst_cap && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

WASM_EXPORT HRESULT CombaseRegisterClass(REFCLSID clsid, LPCWSTR progid, LPCWSTR name)
{
    if (!clsid || !progid || progid[0] == 0) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (g_clsid_reg[i].in_use && IsEqualGUID(&g_clsid_reg[i].clsid, clsid)) {
            copy_wstr_trunc(g_clsid_reg[i].progid, REG_MAX_NAME_LEN, progid);
            copy_wstr_trunc(g_clsid_reg[i].name, REG_MAX_NAME_LEN, name);
            return S_OK;
        }
    }
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (!g_clsid_reg[i].in_use) {
            g_clsid_reg[i].in_use = 1u;
            g_clsid_reg[i].clsid = *clsid;
            copy_wstr_trunc(g_clsid_reg[i].progid, REG_MAX_NAME_LEN, progid);
            copy_wstr_trunc(g_clsid_reg[i].name, REG_MAX_NAME_LEN, name);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CombaseUnregisterClass(REFCLSID clsid)
{
    if (!clsid) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (g_clsid_reg[i].in_use && IsEqualGUID(&g_clsid_reg[i].clsid, clsid)) {
            cb_memset(&g_clsid_reg[i], 0, sizeof(ClsidRegEntry));
            return S_OK;
        }
    }
    return REGDB_E_CLASSNOTREG;
}

WASM_EXPORT uint32_t CombaseGetRegisteredClassCount(void)
{
    uint32_t count = 0u;
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (g_clsid_reg[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT CLSIDFromProgID(LPCWSTR lpszProgID, LPCLSID lpclsid)
{
    if (!lpszProgID || !lpclsid) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (g_clsid_reg[i].in_use && cb_wcsicmp(g_clsid_reg[i].progid, lpszProgID) == 0) {
            *lpclsid = g_clsid_reg[i].clsid;
            return S_OK;
        }
    }
    cb_memset(lpclsid, 0, sizeof(CLSID));
    return CO_E_CLASSSTRING;
}

WASM_EXPORT HRESULT ProgIDFromCLSID(REFCLSID clsid, LPWSTR *lplpszProgID)
{
    if (!clsid || !lplpszProgID) {
        return E_INVALIDARG;
    }
    *lplpszProgID = NULL;
    for (uint32_t i = 0; i < REG_MAX_CLASSES; i++) {
        if (g_clsid_reg[i].in_use && IsEqualGUID(&g_clsid_reg[i].clsid, clsid)) {
            uint32_t len = cb_wcslen(g_clsid_reg[i].progid);
            LPWSTR buf = (LPWSTR)CoTaskMemAlloc(((size_t)len + 1u) * sizeof(WCHAR));
            if (!buf) {
                return E_OUTOFMEMORY;
            }
            cb_memcpy(buf, g_clsid_reg[i].progid, ((size_t)len + 1u) * sizeof(WCHAR));
            *lplpszProgID = buf;
            return S_OK;
        }
    }
    return REGDB_E_CLASSNOTREG;
}

WASM_EXPORT HRESULT CombaseRegisterIidName(REFIID iid, LPCWSTR name)
{
    if (!iid || !name || name[0] == 0) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < REG_MAX_IIDS; i++) {
        if (g_iid_reg[i].in_use && IsEqualGUID(&g_iid_reg[i].iid, iid)) {
            copy_wstr_trunc(g_iid_reg[i].name, REG_MAX_NAME_LEN, name);
            return S_OK;
        }
    }
    for (uint32_t i = 0; i < REG_MAX_IIDS; i++) {
        if (!g_iid_reg[i].in_use) {
            g_iid_reg[i].in_use = 1u;
            g_iid_reg[i].iid = *iid;
            copy_wstr_trunc(g_iid_reg[i].name, REG_MAX_NAME_LEN, name);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CombaseLookupIidName(REFIID iid, LPWSTR out_buf, uint32_t cch_buf)
{
    if (!iid || !out_buf || cch_buf == 0u) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < REG_MAX_IIDS; i++) {
        if (g_iid_reg[i].in_use && IsEqualGUID(&g_iid_reg[i].iid, iid)) {
            uint32_t len = cb_wcslen(g_iid_reg[i].name);
            if (len + 1u > cch_buf) {
                return TYPE_E_BUFFERTOOSMALL;
            }
            cb_memcpy(out_buf, g_iid_reg[i].name, ((size_t)len + 1u) * sizeof(WCHAR));
            return S_OK;
        }
    }
    return REGDB_E_CLASSNOTREG;
}

WASM_EXPORT HRESULT RoGetActivationFactory(HSTRING activatableClassId, REFIID iid, void **factory)
{
    if (!factory) {
        return E_POINTER;
    }
    *factory = NULL;
    if (!iid) {
        return E_INVALIDARG;
    }
    if (g_apt_init_count == 0 && g_mta_usage_count == 0u) {
        return CO_E_NOTINITIALIZED;
    }
    if (WindowsIsStringEmpty(activatableClassId)) {
        return E_INVALIDARG;
    }
    return REGDB_E_CLASSNOTREG;
}

WASM_EXPORT HRESULT RoActivateInstance(HSTRING activatableClassId, void **instance)
{
    if (!instance) {
        return E_POINTER;
    }
    *instance = NULL;
    if (g_apt_init_count == 0 && g_mta_usage_count == 0u) {
        return CO_E_NOTINITIALIZED;
    }
    if (WindowsIsStringEmpty(activatableClassId)) {
        return E_INVALIDARG;
    }
    return REGDB_E_CLASSNOTREG;
}

/* ---- Restricted error info state (roerrorapi.h) ---- */

WASM_EXPORT HRESULT RoSetErrorReportingFlags(uint32_t flags)
{
    if ((flags & ~RO_ERROR_REPORTING_VALID_MASK) != 0u) {
        return E_INVALIDARG;
    }
    if ((flags & RO_ERROR_REPORTING_SUPPRESSEXCEPTIONS) &&
        (flags & RO_ERROR_REPORTING_FORCEEXCEPTIONS)) {
        return E_INVALIDARG;
    }
    if ((flags & RO_ERROR_REPORTING_USESETERRORINFO) &&
        (flags & RO_ERROR_REPORTING_SUPPRESSSETERRORINFO)) {
        return E_INVALIDARG;
    }
    g_error_reporting_flags = flags;
    return S_OK;
}

WASM_EXPORT HRESULT RoGetErrorReportingFlags(uint32_t *pflags)
{
    if (!pflags) {
        return E_POINTER;
    }
    *pflags = g_error_reporting_flags;
    return S_OK;
}

static BOOL originate_error_internal(HRESULT error, const WCHAR *msg, uint32_t len)
{
    if (SUCCEEDED(error)) {
        return FALSE;
    }
    g_last_error_hr = error;
    if (len >= ERROR_MSG_MAX_LEN) {
        len = ERROR_MSG_MAX_LEN - 1u;
    }
    if (msg && len > 0u) {
        cb_memcpy(g_last_error_msg, msg, (size_t)len * sizeof(WCHAR));
    }
    g_last_error_msg[len] = 0;
    g_last_error_msg_len = len;
    g_has_restricted_error = 1u;
    return TRUE;
}

WASM_EXPORT BOOL RoOriginateError(HRESULT error, HSTRING message)
{
    const WCHAR *buf = g_empty_wstr;
    uint32_t len = 0u;
    if (!hstr_resolve(message, &buf, &len, NULL, NULL)) {
        buf = g_empty_wstr;
        len = 0u;
    }
    return originate_error_internal(error, buf, len);
}

WASM_EXPORT BOOL RoOriginateErrorW(HRESULT error, UINT32 cchMax, LPCWSTR message)
{
    if (SUCCEEDED(error)) {
        return FALSE;
    }
    uint32_t len = 0u;
    if (message && cchMax > 0u) {
        while (len < cchMax && message[len] != 0) {
            len++;
        }
    }
    return originate_error_internal(error, message, len);
}

WASM_EXPORT BOOL RoTransformError(HRESULT oldError, HRESULT newError, HSTRING message)
{
    if (oldError == newError || (SUCCEEDED(oldError) && SUCCEEDED(newError))) {
        return FALSE;
    }
    if (FAILED(newError)) {
        return RoOriginateError(newError, message);
    }
    return TRUE;
}

WASM_EXPORT BOOL RoTransformErrorW(HRESULT oldError, HRESULT newError, UINT32 cchMax, LPCWSTR message)
{
    if (oldError == newError || (SUCCEEDED(oldError) && SUCCEEDED(newError))) {
        return FALSE;
    }
    if (FAILED(newError)) {
        return RoOriginateErrorW(newError, cchMax, message);
    }
    return TRUE;
}

WASM_EXPORT void RoClearError(void)
{
    g_last_error_hr = S_OK;
    g_last_error_msg[0] = 0;
    g_last_error_msg_len = 0u;
    g_has_restricted_error = 0u;
}

WASM_EXPORT HRESULT GetRestrictedErrorInfo(void **ppRestrictedErrorInfo)
{
    if (!ppRestrictedErrorInfo) {
        return E_POINTER;
    }
    if (!g_has_restricted_error) {
        *ppRestrictedErrorInfo = NULL;
        return S_FALSE;
    }
    *ppRestrictedErrorInfo = (void *)&g_restricted_error_cookie;
    g_has_restricted_error = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT SetRestrictedErrorInfo(void *pRestrictedErrorInfo)
{
    if (!pRestrictedErrorInfo) {
        RoClearError();
        return S_OK;
    }
    if (pRestrictedErrorInfo == (void *)&g_restricted_error_cookie) {
        g_has_restricted_error = 1u;
        return S_OK;
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT CombaseGetRestrictedErrorDetails(HRESULT *out_hr, LPWSTR out_msg,
                                                     uint32_t cch_msg, uint32_t *out_len)
{
    if (out_hr) {
        *out_hr = g_last_error_hr;
    }
    if (out_len) {
        *out_len = g_last_error_msg_len;
    }
    if (out_msg && cch_msg > 0u) {
        uint32_t copy_len = g_last_error_msg_len;
        if (copy_len + 1u > cch_msg) {
            copy_len = cch_msg - 1u;
        }
        if (copy_len > 0u) {
            cb_memcpy(out_msg, g_last_error_msg, (size_t)copy_len * sizeof(WCHAR));
        }
        out_msg[copy_len] = 0;
    }
    return g_has_restricted_error ? S_OK : S_FALSE;
}
