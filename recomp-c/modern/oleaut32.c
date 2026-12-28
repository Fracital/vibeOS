/*
 * Modern Windows oleaut32.dll (OLE Automation: BSTR, SAFEARRAY, VARIANT,
 * VariantChangeType, VarAdd/Sub/Mul/Div/Cmp, DATE/DOS/SYSTEMTIME, Disp helpers)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows OLE Automation SDK contracts:
 *       oleauto.h  (SysAllocString, SysAllocStringLen, SysAllocStringByteLen,
 *                   SysFreeString, SysStringLen, SysStringByteLen,
 *                   SysReAllocString, SysReAllocStringLen,
 *                   SafeArrayAllocDescriptor, SafeArrayAllocDescriptorEx,
 *                   SafeArrayAllocData, SafeArrayCreate, SafeArrayCreateVector,
 *                   SafeArrayDestroyDescriptor, SafeArrayDestroyData,
 *                   SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElemsize,
 *                   SafeArrayGetVartype, SafeArrayGetLBound, SafeArrayGetUBound,
 *                   SafeArrayLock, SafeArrayUnlock, SafeArrayAccessData,
 *                   SafeArrayUnaccessData, SafeArrayGetElement,
 *                   SafeArrayPutElement, SafeArrayPtrOfIndex, SafeArrayCopy,
 *                   SafeArrayCopyData, SafeArrayRedim, SafeArrayGetIID,
 *                   SafeArraySetIID, VariantInit, VariantClear, VariantCopy,
 *                   VariantCopyInd, VariantChangeType, VariantChangeTypeEx,
 *                   VarAdd, VarSub, VarMul, VarDiv, VarIdiv, VarMod, VarPow,
 *                   VarAbs, VarNeg, VarNot, VarInt, VarFix, VarAnd, VarOr,
 *                   VarXor, VarCmp, VarBstrCmp, VarBstrCat,
 *                   VarI4FromR8, VarR8FromI4, VarI4FromStr, VarBstrFromI4,
 *                   VarBstrFromR8, VarBoolFromI4, VarI4FromBool, VarCyFromR8,
 *                   VarR8FromCy, VarI8FromR8, VarR8FromI8,
 *                   DosDateTimeToVariantTime, VariantTimeToDosDateTime,
 *                   SystemTimeToVariantTime, VariantTimeToSystemTime,
 *                   GetVarConversionLocaleSetting, SetVarConversionLocaleSetting,
 *                   GetErrorInfo, SetErrorInfo, DispGetParam, DispGetIDsOfNames)
 *       oaidl.h    (VARIANT, SAFEARRAY, SAFEARRAYBOUND, DISPPARAMS, DISPID,
 *                   EXCEPINFO, IDispatch layout contracts)
 *       wtypes.h   (VARENUM VT_*, VARIANT_BOOL, VARIANT_TRUE, VARIANT_FALSE,
 *                   BSTR, CY, DATE, DECIMAL, LCID, VARTYPE, OLECHAR)
 *       winerror.h (S_OK, S_FALSE, E_*, DISP_E_*, TYPE_E_*, VARCMP_*)
 *   - Overlapping repository contracts:
 *       src/nt/x86hle/win32ApiCatalog.ts (oleaut32 export catalog)
 *       rust/crates/vibe-win/src/ole32_hot/oleaut.rs (BSTR layout, VT_*,
 *                   VARIANT_TRUE/FALSE, SafeArray/VariantChangeType semantics)
 *       rust/crates/vibe-win/src/ole32_hot/com_runtime.rs (HRESULT constants)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / OLE Automation types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef int8_t    CHAR_S;
typedef uint16_t  WORD;
typedef uint16_t  USHORT;
typedef int16_t   SHORT;
typedef uint16_t  WCHAR;
typedef uint16_t  OLECHAR;
typedef uint16_t  VARTYPE;
typedef int16_t   VARIANT_BOOL;
typedef uint32_t  DWORD;
typedef uint32_t  UINT;
typedef uint32_t  UINT32;
typedef int32_t   INT;
typedef int32_t   INT32;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef int64_t   LONGLONG;
typedef uint64_t  ULONGLONG;
typedef int32_t   HRESULT;
typedef uint32_t  LCID;
typedef int32_t   DISPID;
typedef double    DATE;
typedef double    DOUBLE;
typedef OLECHAR  *BSTR;
typedef OLECHAR  *LPOLESTR;
typedef const OLECHAR *LPCOLESTR;
typedef WCHAR    *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE     *LPBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define VARIANT_TRUE  ((VARIANT_BOOL)-1)
#define VARIANT_FALSE ((VARIANT_BOOL)0)

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef GUID IID;
typedef const GUID *REFGUID;
typedef const IID *REFIID;

typedef union {
    struct {
        ULONG Lo;
        LONG  Hi;
    } s;
    LONGLONG int64;
} CY;

typedef struct {
    WORD wReserved;
    union {
        struct {
            BYTE scale;
            BYTE sign;
        } s;
        USHORT signscale;
    } u1;
    ULONG Hi32;
    union {
        struct {
            ULONG Lo32;
            ULONG Mid32;
        } s;
        ULONGLONG Lo64;
    } u2;
} DECIMAL;

typedef struct {
    WORD wYear;
    WORD wMonth;
    WORD wDayOfWeek;
    WORD wDay;
    WORD wHour;
    WORD wMinute;
    WORD wSecond;
    WORD wMilliseconds;
} SYSTEMTIME;

typedef struct {
    ULONG cElements;
    LONG  lLbound;
} SAFEARRAYBOUND;

typedef struct {
    USHORT         cDims;
    USHORT         fFeatures;
    ULONG          cbElements;
    ULONG          cLocks;
    void          *pvData;
    SAFEARRAYBOUND rgsabound[1];
} SAFEARRAY;

/* 16-byte Win32/ILP32 VARIANT layout */
typedef struct {
    VARTYPE vt;
    WORD    wReserved1;
    WORD    wReserved2;
    WORD    wReserved3;
    union {
        LONGLONG     llVal;
        LONG         lVal;
        BYTE         bVal;
        SHORT        iVal;
        float        fltVal;
        double       dblVal;
        VARIANT_BOOL boolVal;
        CY           cyVal;
        DATE         date;
        BSTR         bstrVal;
        void        *punkVal;
        void        *pdispVal;
        SAFEARRAY   *parray;
        CHAR_S       cVal;
        USHORT       uiVal;
        ULONG        ulVal;
        ULONGLONG    ullVal;
        INT          intVal;
        UINT         uintVal;
        void        *byref;
        HRESULT      scode;
    } u;
} VARIANT;

typedef VARIANT VARIANTARG;

typedef struct {
    VARIANTARG *rgvarg;
    DISPID     *rgdispidNamedArgs;
    UINT        cArgs;
    UINT        cNamedArgs;
} DISPPARAMS;

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                       ((HRESULT)0x00000000L)
#define S_FALSE                    ((HRESULT)0x00000001L)
#define E_NOTIMPL                  ((HRESULT)0x80004001L)
#define E_POINTER                  ((HRESULT)0x80004003L)
#define E_FAIL                     ((HRESULT)0x80004005L)
#define E_OUTOFMEMORY              ((HRESULT)0x8007000EL)
#define E_INVALIDARG               ((HRESULT)0x80070057L)
#define E_UNEXPECTED               ((HRESULT)0x8000FFFFL)

#define DISP_E_UNKNOWNINTERFACE    ((HRESULT)0x80020001L)
#define DISP_E_MEMBERNOTFOUND      ((HRESULT)0x80020003L)
#define DISP_E_PARAMNOTFOUND       ((HRESULT)0x80020004L)
#define DISP_E_TYPEMISMATCH        ((HRESULT)0x80020005L)
#define DISP_E_UNKNOWNNAME         ((HRESULT)0x80020006L)
#define DISP_E_BADVARTYPE          ((HRESULT)0x80020008L)
#define DISP_E_OVERFLOW            ((HRESULT)0x8002000AL)
#define DISP_E_BADINDEX            ((HRESULT)0x8002000BL)
#define DISP_E_ARRAYISLOCKED       ((HRESULT)0x8002000DL)
#define DISP_E_DIVBYZERO           ((HRESULT)0x80020012L)

#define DISPID_UNKNOWN             ((DISPID)-1)
#define DISPID_VALUE               ((DISPID)0)

/* ---- VARENUM constants (wtypes.h) ---- */

#define VT_EMPTY       0
#define VT_NULL        1
#define VT_I2          2
#define VT_I4          3
#define VT_R4          4
#define VT_R8          5
#define VT_CY          6
#define VT_DATE        7
#define VT_BSTR        8
#define VT_DISPATCH    9
#define VT_ERROR       10
#define VT_BOOL        11
#define VT_VARIANT     12
#define VT_UNKNOWN     13
#define VT_DECIMAL     14
#define VT_I1          16
#define VT_UI1         17
#define VT_UI2         18
#define VT_UI4         19
#define VT_I8          20
#define VT_UI8         21
#define VT_INT         22
#define VT_UINT        23
#define VT_VOID        24
#define VT_HRESULT     25
#define VT_TYPEMASK    0x0FFF
#define VT_VECTOR      0x1000
#define VT_ARRAY       0x2000
#define VT_BYREF       0x4000

/* ---- VariantChangeType / VarCmp flags ---- */

#define VARIANT_NOVALUEPROP        0x0001
#define VARIANT_ALPHABOOL          0x0002
#define VARIANT_NOUSEROVERRIDE     0x0004
#define VARIANT_LOCALBOOL          0x0010

#define NORM_IGNORECASE            0x0001

#define VARCMP_LT                  0
#define VARCMP_EQ                  1
#define VARCMP_GT                  2
#define VARCMP_NULL                3

/* ---- SAFEARRAY feature flags ---- */

#define FADF_AUTO       0x0001
#define FADF_STATIC     0x0002
#define FADF_EMBEDDED   0x0004
#define FADF_FIXEDSIZE  0x0010
#define FADF_RECORD     0x0020
#define FADF_HAVEIID    0x0040
#define FADF_HAVEVARTYPE 0x0080
#define FADF_BSTR       0x0100
#define FADF_UNKNOWN    0x0200
#define FADF_DISPATCH   0x0400
#define FADF_VARIANT    0x0800

/* ---- Limits & static pools ---- */

#define OA_HEAP_SIZE       (512U * 1024U)
#define OA_HEAP_MAX_BLOCKS 2048U
#define OA_SA_MAX_SLOTS    128U
#define OA_SA_MAX_DIMS     8U
#define OA_BSTR_MAX_LEN    65536U

typedef struct {
    uint32_t offset;
    uint32_t size;
    uint8_t  in_use;
} OaBlock;

static uint8_t  g_heap[OA_HEAP_SIZE];
static OaBlock  g_blocks[OA_HEAP_MAX_BLOCKS];
static uint32_t g_block_count = 0;
static uint32_t g_alloc_count = 0;

typedef struct {
    uint8_t        in_use;
    uint8_t        has_iid;
    uint8_t        has_vt;
    uint8_t        owns_data;
    VARTYPE        vt;
    IID            iid;
    SAFEARRAY      sa;
    SAFEARRAYBOUND extra_bounds[OA_SA_MAX_DIMS - 1];
} OaSafeArraySlot;

static OaSafeArraySlot g_sa_slots[OA_SA_MAX_SLOTS];

static LCID g_var_lcid = 0x0409U; /* en-US default */
static void *g_error_info = NULL;

/* ---- Freestanding memory helpers ---- */

static void oa_zero(void *dst, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static void oa_copy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    size_t i;
    if (d == s || n == 0) {
        return;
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
}

static size_t oa_wcslen(const OLECHAR *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static WCHAR oa_towlower(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + 32);
    }
    return c;
}

static int oa_wcsicmp_n(const OLECHAR *a, size_t la, const OLECHAR *b, size_t lb, int ignore_case) {
    size_t i;
    size_t n = (la < lb) ? la : lb;
    for (i = 0; i < n; i++) {
        WCHAR ca = ignore_case ? oa_towlower(a[i]) : a[i];
        WCHAR cb = ignore_case ? oa_towlower(b[i]) : b[i];
        if (ca < cb) {
            return -1;
        }
        if (ca > cb) {
            return 1;
        }
    }
    if (la < lb) {
        return -1;
    }
    if (la > lb) {
        return 1;
    }
    return 0;
}

/* ---- Simple coalescing static heap allocator ---- */

static uint32_t oa_align8(uint32_t n) {
    return (n + 7U) & ~7U;
}

static void *oa_heap_alloc(uint32_t cb) {
    uint32_t need;
    uint32_t i;
    uint32_t offset = 0;

    if (cb == 0) {
        cb = 1;
    }
    need = oa_align8(cb);
    if (need > OA_HEAP_SIZE) {
        return NULL;
    }

    /* Reuse first-fit free block */
    for (i = 0; i < g_block_count; i++) {
        if (!g_blocks[i].in_use && g_blocks[i].size >= need) {
            uint32_t rem = g_blocks[i].size - need;
            g_blocks[i].in_use = 1;
            if (rem >= 16U && g_block_count < OA_HEAP_MAX_BLOCKS) {
                uint32_t j;
                for (j = g_block_count; j > i + 1U; j--) {
                    g_blocks[j] = g_blocks[j - 1U];
                }
                g_block_count++;
                g_blocks[i + 1U].offset = g_blocks[i].offset + need;
                g_blocks[i + 1U].size = rem;
                g_blocks[i + 1U].in_use = 0;
                g_blocks[i].size = need;
            }
            oa_zero(&g_heap[g_blocks[i].offset], g_blocks[i].size);
            g_alloc_count++;
            return &g_heap[g_blocks[i].offset];
        }
    }

    /* Allocate at end */
    if (g_block_count >= OA_HEAP_MAX_BLOCKS) {
        return NULL;
    }
    if (g_block_count > 0) {
        offset = g_blocks[g_block_count - 1U].offset + g_blocks[g_block_count - 1U].size;
    }
    if (offset > OA_HEAP_SIZE || OA_HEAP_SIZE - offset < need) {
        return NULL;
    }

    g_blocks[g_block_count].offset = offset;
    g_blocks[g_block_count].size = need;
    g_blocks[g_block_count].in_use = 1;
    g_block_count++;
    oa_zero(&g_heap[offset], need);
    g_alloc_count++;
    return &g_heap[offset];
}

static void oa_heap_free(void *pv) {
    uint32_t off;
    uint32_t i;

    if (!pv) {
        return;
    }
    if ((uint8_t *)pv < g_heap || (uint8_t *)pv >= g_heap + OA_HEAP_SIZE) {
        return;
    }
    off = (uint32_t)((uint8_t *)pv - g_heap);
    for (i = 0; i < g_block_count; i++) {
        if (g_blocks[i].offset == off) {
            if (!g_blocks[i].in_use) {
                return;
            }
            g_blocks[i].in_use = 0;
            if (g_alloc_count > 0) {
                g_alloc_count--;
            }
            /* Coalesce with next */
            if (i + 1U < g_block_count && !g_blocks[i + 1U].in_use) {
                uint32_t j;
                g_blocks[i].size += g_blocks[i + 1U].size;
                for (j = i + 1U; j + 1U < g_block_count; j++) {
                    g_blocks[j] = g_blocks[j + 1U];
                }
                g_block_count--;
            }
            /* Coalesce with prev */
            if (i > 0 && !g_blocks[i - 1U].in_use) {
                uint32_t j;
                g_blocks[i - 1U].size += g_blocks[i].size;
                for (j = i; j + 1U < g_block_count; j++) {
                    g_blocks[j] = g_blocks[j + 1U];
                }
                g_block_count--;
            }
            /* Trim trailing free blocks */
            while (g_block_count > 0 && !g_blocks[g_block_count - 1U].in_use) {
                g_block_count--;
            }
            return;
        }
    }
}

WASM_EXPORT void *OleAutAlloc(uint32_t cb) {
    return oa_heap_alloc(cb);
}

WASM_EXPORT void OleAutFree(void *pv) {
    oa_heap_free(pv);
}

WASM_EXPORT void OleAutResetState(void) {
    g_block_count = 0;
    g_alloc_count = 0;
    oa_zero(g_sa_slots, sizeof(g_sa_slots));
    g_var_lcid = 0x0409U;
    g_error_info = NULL;
}

WASM_EXPORT void OleAutGetHeapStats(uint32_t *out_used, uint32_t *out_free, uint32_t *out_allocs) {
    uint32_t used = 0;
    uint32_t i;
    for (i = 0; i < g_block_count; i++) {
        if (g_blocks[i].in_use) {
            used += g_blocks[i].size;
        }
    }
    if (out_used) {
        *out_used = used;
    }
    if (out_free) {
        *out_free = OA_HEAP_SIZE - used;
    }
    if (out_allocs) {
        *out_allocs = g_alloc_count;
    }
}

WASM_EXPORT uint32_t OleAutGetVariantSize(void) {
    return (uint32_t)sizeof(VARIANT);
}

WASM_EXPORT uint32_t OleAutGetSafeArraySize(void) {
    return (uint32_t)sizeof(SAFEARRAY);
}

/* ---- BSTR APIs ---- */
/* Layout: [uint32_t byte_len][payload bytes...][uint16_t 0x0000] */

static uint32_t *bstr_hdr(BSTR bstr) {
    return (uint32_t *)((uint8_t *)bstr - 4);
}

WASM_EXPORT BSTR SysAllocStringByteLen(const char *psz, UINT len) {
    uint32_t total;
    uint8_t *raw;
    uint32_t *hdr;
    BSTR out;

    if (len > OA_BSTR_MAX_LEN * 2U) {
        return NULL;
    }
    total = 4U + len + 2U;
    raw = (uint8_t *)oa_heap_alloc(total);
    if (!raw) {
        return NULL;
    }
    hdr = (uint32_t *)raw;
    *hdr = (uint32_t)len;
    out = (BSTR)(raw + 4);
    if (psz && len > 0) {
        oa_copy(out, psz, len);
    }
    raw[4U + len] = 0;
    raw[4U + len + 1U] = 0;
    return out;
}

WASM_EXPORT BSTR SysAllocStringLen(const OLECHAR *strIn, UINT ui) {
    uint32_t byte_len;
    uint8_t *raw;
    BSTR out;

    if (ui > OA_BSTR_MAX_LEN) {
        return NULL;
    }
    byte_len = ui * 2U;
    raw = (uint8_t *)oa_heap_alloc(4U + byte_len + 2U);
    if (!raw) {
        return NULL;
    }
    *((uint32_t *)raw) = byte_len;
    out = (BSTR)(raw + 4);
    if (strIn && ui > 0) {
        oa_copy(out, strIn, byte_len);
    }
    out[ui] = 0;
    return out;
}

WASM_EXPORT BSTR SysAllocString(const OLECHAR *psz) {
    if (!psz) {
        return NULL;
    }
    return SysAllocStringLen(psz, (UINT)oa_wcslen(psz));
}

WASM_EXPORT void SysFreeString(BSTR bstrString) {
    if (!bstrString) {
        return;
    }
    oa_heap_free((uint8_t *)bstrString - 4);
}

WASM_EXPORT UINT SysStringByteLen(BSTR bstr) {
    if (!bstr) {
        return 0;
    }
    return (UINT)(*bstr_hdr(bstr));
}

WASM_EXPORT UINT SysStringLen(BSTR bstr) {
    if (!bstr) {
        return 0;
    }
    return (UINT)((*bstr_hdr(bstr)) / 2U);
}

WASM_EXPORT INT SysReAllocStringLen(BSTR *pbstr, const OLECHAR *psz, unsigned int len) {
    BSTR next;
    if (!pbstr) {
        return FALSE;
    }
    next = SysAllocStringLen(psz, (UINT)len);
    if (!next) {
        return FALSE;
    }
    SysFreeString(*pbstr);
    *pbstr = next;
    return TRUE;
}

WASM_EXPORT INT SysReAllocString(BSTR *pbstr, const OLECHAR *psz) {
    BSTR next;
    if (!pbstr) {
        return FALSE;
    }
    if (!psz) {
        SysFreeString(*pbstr);
        *pbstr = NULL;
        return TRUE;
    }
    next = SysAllocString(psz);
    if (!next) {
        return FALSE;
    }
    SysFreeString(*pbstr);
    *pbstr = next;
    return TRUE;
}

WASM_EXPORT HRESULT VarBstrCmp(BSTR bstrLeft, BSTR bstrRight, LCID lcid, ULONG dwFlags) {
    UINT l1, l2;
    int cmp;
    (void)lcid;
    l1 = bstrLeft ? SysStringLen(bstrLeft) : 0;
    l2 = bstrRight ? SysStringLen(bstrRight) : 0;
    if (l1 == 0 && l2 == 0) {
        return VARCMP_EQ;
    }
    if (l1 == 0) {
        return VARCMP_LT;
    }
    if (l2 == 0) {
        return VARCMP_GT;
    }
    cmp = oa_wcsicmp_n(bstrLeft, l1, bstrRight, l2, (dwFlags & NORM_IGNORECASE) ? 1 : 0);
    if (cmp < 0) {
        return VARCMP_LT;
    }
    if (cmp > 0) {
        return VARCMP_GT;
    }
    return VARCMP_EQ;
}

WASM_EXPORT HRESULT VarBstrCat(BSTR bstrLeft, BSTR bstrRight, BSTR *pbstrResult) {
    UINT l1, l2;
    BSTR out;
    if (!pbstrResult) {
        return E_INVALIDARG;
    }
    l1 = bstrLeft ? SysStringLen(bstrLeft) : 0;
    l2 = bstrRight ? SysStringLen(bstrRight) : 0;
    if (l1 + l2 > OA_BSTR_MAX_LEN) {
        return E_OUTOFMEMORY;
    }
    out = SysAllocStringLen(NULL, l1 + l2);
    if (!out) {
        return E_OUTOFMEMORY;
    }
    if (l1 > 0) {
        oa_copy(out, bstrLeft, l1 * 2U);
    }
    if (l2 > 0) {
        oa_copy(out + l1, bstrRight, l2 * 2U);
    }
    out[l1 + l2] = 0;
    *pbstrResult = out;
    return S_OK;
}

/* ---- Variant element size helper ---- */

static ULONG oa_vt_elem_size(VARTYPE vt) {
    switch (vt) {
        case VT_I1:
        case VT_UI1:
            return 1;
        case VT_I2:
        case VT_UI2:
        case VT_BOOL:
            return 2;
        case VT_I4:
        case VT_UI4:
        case VT_INT:
        case VT_UINT:
        case VT_R4:
        case VT_ERROR:
        case VT_HRESULT:
        case VT_BSTR:
        case VT_UNKNOWN:
        case VT_DISPATCH:
            return 4;
        case VT_R8:
        case VT_CY:
        case VT_DATE:
        case VT_I8:
        case VT_UI8:
            return 8;
        case VT_VARIANT:
        case VT_DECIMAL:
            return (ULONG)sizeof(VARIANT);
        default:
            return 0;
    }
}

/* ---- SAFEARRAY APIs ---- */

static OaSafeArraySlot *oa_sa_slot(SAFEARRAY *psa) {
    uint32_t i;
    if (!psa) {
        return NULL;
    }
    for (i = 0; i < OA_SA_MAX_SLOTS; i++) {
        if (g_sa_slots[i].in_use && &g_sa_slots[i].sa == psa) {
            return &g_sa_slots[i];
        }
    }
    return NULL;
}

static uint32_t oa_sa_total_bytes(const SAFEARRAY *psa, uint32_t *out_count) {
    uint64_t count = 1;
    uint64_t bytes;
    uint32_t i;
    if (!psa || psa->cDims == 0) {
        if (out_count) {
            *out_count = 0;
        }
        return 0;
    }
    for (i = 0; i < psa->cDims; i++) {
        count *= (uint64_t)psa->rgsabound[i].cElements;
        if (count > OA_HEAP_SIZE) {
            return 0xFFFFFFFFU;
        }
    }
    bytes = count * (uint64_t)psa->cbElements;
    if (bytes > OA_HEAP_SIZE) {
        return 0xFFFFFFFFU;
    }
    if (out_count) {
        *out_count = (uint32_t)count;
    }
    return (uint32_t)bytes;
}

WASM_EXPORT HRESULT SafeArrayAllocDescriptor(UINT cDims, SAFEARRAY **ppsaOut) {
    uint32_t i;
    if (!ppsaOut) {
        return E_INVALIDARG;
    }
    *ppsaOut = NULL;
    if (cDims == 0 || cDims > OA_SA_MAX_DIMS) {
        return E_INVALIDARG;
    }
    for (i = 0; i < OA_SA_MAX_SLOTS; i++) {
        if (!g_sa_slots[i].in_use) {
            oa_zero(&g_sa_slots[i], sizeof(g_sa_slots[i]));
            g_sa_slots[i].in_use = 1;
            g_sa_slots[i].sa.cDims = (USHORT)cDims;
            *ppsaOut = &g_sa_slots[i].sa;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT SafeArrayAllocDescriptorEx(VARTYPE vt, UINT cDims, SAFEARRAY **ppsaOut) {
    HRESULT hr;
    OaSafeArraySlot *slot;
    ULONG elem_sz = oa_vt_elem_size(vt);
    if (elem_sz == 0) {
        if (ppsaOut) {
            *ppsaOut = NULL;
        }
        return DISP_E_BADVARTYPE;
    }
    hr = SafeArrayAllocDescriptor(cDims, ppsaOut);
    if (hr != S_OK) {
        return hr;
    }
    slot = oa_sa_slot(*ppsaOut);
    slot->has_vt = 1;
    slot->vt = vt;
    slot->sa.cbElements = elem_sz;
    slot->sa.fFeatures = FADF_HAVEVARTYPE;
    if (vt == VT_BSTR) {
        slot->sa.fFeatures |= FADF_BSTR;
    } else if (vt == VT_VARIANT) {
        slot->sa.fFeatures |= FADF_VARIANT;
    } else if (vt == VT_UNKNOWN) {
        slot->sa.fFeatures |= FADF_UNKNOWN;
    } else if (vt == VT_DISPATCH) {
        slot->sa.fFeatures |= FADF_DISPATCH;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayAllocData(SAFEARRAY *psa) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    uint32_t count = 0;
    uint32_t bytes;
    void *data;

    if (!slot) {
        return E_INVALIDARG;
    }
    if (psa->cbElements == 0) {
        return E_INVALIDARG;
    }
    bytes = oa_sa_total_bytes(psa, &count);
    if (bytes == 0xFFFFFFFFU) {
        return E_OUTOFMEMORY;
    }
    if (bytes == 0) {
        psa->pvData = NULL;
        slot->owns_data = 0;
        return S_OK;
    }
    data = oa_heap_alloc(bytes);
    if (!data) {
        return E_OUTOFMEMORY;
    }
    psa->pvData = data;
    slot->owns_data = 1;
    return S_OK;
}

WASM_EXPORT SAFEARRAY *SafeArrayCreate(VARTYPE vt, UINT cDims, SAFEARRAYBOUND *rgsabound) {
    SAFEARRAY *psa = NULL;
    UINT i;
    if (!rgsabound) {
        return NULL;
    }
    if (SafeArrayAllocDescriptorEx(vt, cDims, &psa) != S_OK) {
        return NULL;
    }
    for (i = 0; i < cDims; i++) {
        psa->rgsabound[i] = rgsabound[i];
    }
    if (SafeArrayAllocData(psa) != S_OK) {
        oa_sa_slot(psa)->in_use = 0;
        return NULL;
    }
    return psa;
}

WASM_EXPORT SAFEARRAY *SafeArrayCreateVector(VARTYPE vt, LONG lLbound, ULONG cElements) {
    SAFEARRAYBOUND b;
    b.lLbound = lLbound;
    b.cElements = cElements;
    return SafeArrayCreate(vt, 1, &b);
}

WASM_EXPORT HRESULT SafeArrayDestroyData(SAFEARRAY *psa) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    uint32_t count = 0;
    uint32_t i;

    if (!slot) {
        return E_INVALIDARG;
    }
    if (psa->cLocks > 0) {
        return DISP_E_ARRAYISLOCKED;
    }
    if (psa->pvData && slot->owns_data) {
        if (oa_sa_total_bytes(psa, &count) != 0xFFFFFFFFU) {
            if (psa->fFeatures & FADF_BSTR) {
                BSTR *arr = (BSTR *)psa->pvData;
                for (i = 0; i < count; i++) {
                    if (arr[i]) {
                        SysFreeString(arr[i]);
                        arr[i] = NULL;
                    }
                }
            } else if (psa->fFeatures & FADF_VARIANT) {
                VARIANT *arr = (VARIANT *)psa->pvData;
                extern HRESULT VariantClear(VARIANT *pvarg);
                for (i = 0; i < count; i++) {
                    VariantClear(&arr[i]);
                }
            }
        }
        oa_heap_free(psa->pvData);
        psa->pvData = NULL;
        slot->owns_data = 0;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayDestroyDescriptor(SAFEARRAY *psa) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    if (!slot) {
        return E_INVALIDARG;
    }
    if (psa->cLocks > 0) {
        return DISP_E_ARRAYISLOCKED;
    }
    slot->in_use = 0;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayDestroy(SAFEARRAY *psa) {
    HRESULT hr;
    if (!psa) {
        return S_OK;
    }
    if (!oa_sa_slot(psa)) {
        return E_INVALIDARG;
    }
    if (psa->cLocks > 0) {
        return DISP_E_ARRAYISLOCKED;
    }
    hr = SafeArrayDestroyData(psa);
    if (hr != S_OK) {
        return hr;
    }
    return SafeArrayDestroyDescriptor(psa);
}

WASM_EXPORT UINT SafeArrayGetDim(SAFEARRAY *psa) {
    if (!psa) {
        return 0;
    }
    return (UINT)psa->cDims;
}

WASM_EXPORT UINT SafeArrayGetElemsize(SAFEARRAY *psa) {
    if (!psa) {
        return 0;
    }
    return (UINT)psa->cbElements;
}

WASM_EXPORT HRESULT SafeArrayGetVartype(SAFEARRAY *psa, VARTYPE *pvt) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    if (!slot || !pvt) {
        return E_INVALIDARG;
    }
    if (!slot->has_vt) {
        *pvt = VT_EMPTY;
        return E_INVALIDARG;
    }
    *pvt = slot->vt;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayGetLBound(SAFEARRAY *psa, UINT nDim, LONG *plLbound) {
    if (!psa || !plLbound || nDim == 0 || nDim > psa->cDims) {
        return E_INVALIDARG;
    }
    *plLbound = psa->rgsabound[psa->cDims - nDim].lLbound;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayGetUBound(SAFEARRAY *psa, UINT nDim, LONG *plUbound) {
    SAFEARRAYBOUND *b;
    if (!psa || !plUbound || nDim == 0 || nDim > psa->cDims) {
        return E_INVALIDARG;
    }
    b = &psa->rgsabound[psa->cDims - nDim];
    *plUbound = b->lLbound + (LONG)b->cElements - 1;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayLock(SAFEARRAY *psa) {
    if (!psa) {
        return E_INVALIDARG;
    }
    if (psa->cLocks == 0xFFFFFFFFU) {
        return E_UNEXPECTED;
    }
    psa->cLocks++;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayUnlock(SAFEARRAY *psa) {
    if (!psa) {
        return E_INVALIDARG;
    }
    if (psa->cLocks == 0) {
        return E_UNEXPECTED;
    }
    psa->cLocks--;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayAccessData(SAFEARRAY *psa, void **ppvData) {
    HRESULT hr;
    if (!psa || !ppvData) {
        return E_INVALIDARG;
    }
    hr = SafeArrayLock(psa);
    if (hr != S_OK) {
        return hr;
    }
    *ppvData = psa->pvData;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayUnaccessData(SAFEARRAY *psa) {
    return SafeArrayUnlock(psa);
}

WASM_EXPORT HRESULT SafeArrayPtrOfIndex(SAFEARRAY *psa, LONG *rgIndices, void **ppvData) {
    uint64_t linear = 0;
    uint64_t stride = 1;
    uint32_t i;

    if (!psa || !rgIndices || !ppvData) {
        return E_INVALIDARG;
    }
    if (!psa->pvData) {
        return DISP_E_BADINDEX;
    }
    for (i = 0; i < psa->cDims; i++) {
        LONG lb = psa->rgsabound[i].lLbound;
        ULONG ce = psa->rgsabound[i].cElements;
        int64_t rel = (int64_t)rgIndices[i] - (int64_t)lb;
        if (rel < 0 || (uint64_t)rel >= (uint64_t)ce) {
            return DISP_E_BADINDEX;
        }
        linear += (uint64_t)rel * stride;
        stride *= (uint64_t)ce;
    }
    *ppvData = (uint8_t *)psa->pvData + (linear * (uint64_t)psa->cbElements);
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayGetElement(SAFEARRAY *psa, LONG *rgIndices, void *pv) {
    void *elem = NULL;
    HRESULT hr;
    if (!psa || !rgIndices || !pv) {
        return E_INVALIDARG;
    }
    hr = SafeArrayPtrOfIndex(psa, rgIndices, &elem);
    if (hr != S_OK) {
        return hr;
    }
    if (psa->fFeatures & FADF_BSTR) {
        BSTR src = *((BSTR *)elem);
        *((BSTR *)pv) = src ? SysAllocStringLen(src, SysStringLen(src)) : NULL;
        if (src && !*((BSTR *)pv)) {
            return E_OUTOFMEMORY;
        }
    } else if (psa->fFeatures & FADF_VARIANT) {
        extern HRESULT VariantCopy(VARIANT *pvargDest, const VARIANT *pvargSrc);
        return VariantCopy((VARIANT *)pv, (const VARIANT *)elem);
    } else {
        oa_copy(pv, elem, psa->cbElements);
    }
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayPutElement(SAFEARRAY *psa, LONG *rgIndices, void *pv) {
    void *elem = NULL;
    HRESULT hr;
    if (!psa || !rgIndices || !pv) {
        return E_INVALIDARG;
    }
    hr = SafeArrayPtrOfIndex(psa, rgIndices, &elem);
    if (hr != S_OK) {
        return hr;
    }
    if (psa->fFeatures & FADF_BSTR) {
        BSTR old_b = *((BSTR *)elem);
        BSTR new_b = NULL;
        if (pv) {
            BSTR src = (BSTR)pv;
            new_b = SysAllocStringLen(src, SysStringLen(src));
            if (!new_b) {
                return E_OUTOFMEMORY;
            }
        }
        SysFreeString(old_b);
        *((BSTR *)elem) = new_b;
    } else if (psa->fFeatures & FADF_VARIANT) {
        extern HRESULT VariantCopy(VARIANT *pvargDest, const VARIANT *pvargSrc);
        return VariantCopy((VARIANT *)elem, (const VARIANT *)pv);
    } else {
        oa_copy(elem, pv, psa->cbElements);
    }
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayCopyData(SAFEARRAY *psaSource, SAFEARRAY *psaTarget) {
    uint32_t c_src = 0, c_dst = 0;
    uint32_t b_src, b_dst;
    uint32_t i;

    if (!psaSource || !psaTarget) {
        return E_INVALIDARG;
    }
    if (psaSource->cDims != psaTarget->cDims || psaSource->cbElements != psaTarget->cbElements) {
        return E_INVALIDARG;
    }
    for (i = 0; i < psaSource->cDims; i++) {
        if (psaSource->rgsabound[i].cElements != psaTarget->rgsabound[i].cElements) {
            return E_INVALIDARG;
        }
    }
    b_src = oa_sa_total_bytes(psaSource, &c_src);
    b_dst = oa_sa_total_bytes(psaTarget, &c_dst);
    if (b_src == 0xFFFFFFFFU || b_dst == 0xFFFFFFFFU || b_src != b_dst) {
        return E_INVALIDARG;
    }
    if (b_src == 0) {
        return S_OK;
    }
    if (psaSource->fFeatures & FADF_BSTR) {
        BSTR *s = (BSTR *)psaSource->pvData;
        BSTR *d = (BSTR *)psaTarget->pvData;
        for (i = 0; i < c_src; i++) {
            BSTR nb = s[i] ? SysAllocStringLen(s[i], SysStringLen(s[i])) : NULL;
            if (s[i] && !nb) {
                return E_OUTOFMEMORY;
            }
            SysFreeString(d[i]);
            d[i] = nb;
        }
    } else if (psaSource->fFeatures & FADF_VARIANT) {
        extern HRESULT VariantCopy(VARIANT *pvargDest, const VARIANT *pvargSrc);
        VARIANT *s = (VARIANT *)psaSource->pvData;
        VARIANT *d = (VARIANT *)psaTarget->pvData;
        for (i = 0; i < c_src; i++) {
            HRESULT hr = VariantCopy(&d[i], &s[i]);
            if (hr != S_OK) {
                return hr;
            }
        }
    } else {
        oa_copy(psaTarget->pvData, psaSource->pvData, b_src);
    }
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayCopy(SAFEARRAY *psa, SAFEARRAY **ppsaOut) {
    SAFEARRAY *dst = NULL;
    OaSafeArraySlot *src_slot;
    OaSafeArraySlot *dst_slot;
    HRESULT hr;
    UINT i;

    if (!ppsaOut) {
        return E_INVALIDARG;
    }
    *ppsaOut = NULL;
    if (!psa) {
        return S_OK;
    }
    src_slot = oa_sa_slot(psa);
    if (!src_slot) {
        return E_INVALIDARG;
    }
    hr = SafeArrayAllocDescriptor(psa->cDims, &dst);
    if (hr != S_OK) {
        return hr;
    }
    dst_slot = oa_sa_slot(dst);
    dst_slot->has_vt = src_slot->has_vt;
    dst_slot->vt = src_slot->vt;
    dst_slot->has_iid = src_slot->has_iid;
    dst_slot->iid = src_slot->iid;
    dst->fFeatures = psa->fFeatures;
    dst->cbElements = psa->cbElements;
    for (i = 0; i < psa->cDims; i++) {
        dst->rgsabound[i] = psa->rgsabound[i];
    }
    hr = SafeArrayAllocData(dst);
    if (hr != S_OK) {
        SafeArrayDestroyDescriptor(dst);
        return hr;
    }
    hr = SafeArrayCopyData(psa, dst);
    if (hr != S_OK) {
        SafeArrayDestroy(dst);
        return hr;
    }
    *ppsaOut = dst;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayRedim(SAFEARRAY *psa, SAFEARRAYBOUND *psaboundNew) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    uint32_t old_count = 0, new_count = 0;
    uint32_t old_bytes, new_bytes;
    void *new_data;
    SAFEARRAYBOUND old_bound;

    if (!slot || !psaboundNew) {
        return E_INVALIDARG;
    }
    if (psa->cLocks > 0) {
        return DISP_E_ARRAYISLOCKED;
    }
    old_bytes = oa_sa_total_bytes(psa, &old_count);
    old_bound = psa->rgsabound[psa->cDims - 1U];
    psa->rgsabound[psa->cDims - 1U] = *psaboundNew;
    new_bytes = oa_sa_total_bytes(psa, &new_count);
    if (new_bytes == 0xFFFFFFFFU) {
        psa->rgsabound[psa->cDims - 1U] = old_bound;
        return E_OUTOFMEMORY;
    }
    if (new_bytes == old_bytes) {
        return S_OK;
    }
    new_data = (new_bytes > 0) ? oa_heap_alloc(new_bytes) : NULL;
    if (new_bytes > 0 && !new_data) {
        psa->rgsabound[psa->cDims - 1U] = old_bound;
        return E_OUTOFMEMORY;
    }
    if (psa->pvData && new_data) {
        uint32_t copy_bytes = (old_bytes < new_bytes) ? old_bytes : new_bytes;
        oa_copy(new_data, psa->pvData, copy_bytes);
    }
    if (psa->pvData && slot->owns_data) {
        oa_heap_free(psa->pvData);
    }
    psa->pvData = new_data;
    slot->owns_data = (new_data != NULL) ? 1 : 0;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArraySetIID(SAFEARRAY *psa, REFGUID guid) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    if (!slot || !guid) {
        return E_INVALIDARG;
    }
    slot->iid = *guid;
    slot->has_iid = 1;
    psa->fFeatures |= FADF_HAVEIID;
    return S_OK;
}

WASM_EXPORT HRESULT SafeArrayGetIID(SAFEARRAY *psa, GUID *pguid) {
    OaSafeArraySlot *slot = oa_sa_slot(psa);
    if (!slot || !pguid) {
        return E_INVALIDARG;
    }
    if (!slot->has_iid) {
        oa_zero(pguid, sizeof(GUID));
        return E_INVALIDARG;
    }
    *pguid = slot->iid;
    return S_OK;
}

/* ---- Math / number formatting helpers (freestanding, no libm) ---- */

static double oa_fabs(double x) {
    return (x < 0.0) ? -x : x;
}

static int oa_isnan(double x) {
    return x != x;
}

static int oa_isinf(double x) {
    return (x > 1.7976931348623157e308) || (x < -1.7976931348623157e308);
}

static double oa_trunc(double x) {
    if (oa_isnan(x) || oa_isinf(x)) {
        return x;
    }
    if (x >= 9007199254740992.0 || x <= -9007199254740992.0) {
        return x;
    }
    return (double)(int64_t)x;
}

static double oa_floor(double x) {
    double t = oa_trunc(x);
    if (t > x) {
        return t - 1.0;
    }
    return t;
}

static double oa_pow_int(double base, int64_t exp) {
    double res = 1.0;
    double b = base;
    uint64_t e;
    if (exp == 0) {
        return 1.0;
    }
    if (exp < 0) {
        if (base == 0.0) {
            return 1.0 / 0.0;
        }
        b = 1.0 / base;
        e = (uint64_t)(-(exp + 1)) + 1ULL;
    } else {
        e = (uint64_t)exp;
    }
    while (e > 0) {
        if (e & 1ULL) {
            res *= b;
        }
        e >>= 1;
        if (e > 0) {
            b *= b;
        }
    }
    return res;
}

static int oa_is_integer_vt(VARTYPE vt) {
    switch (vt) {
        case VT_I1: case VT_I2: case VT_I4: case VT_I8:
        case VT_UI1: case VT_UI2: case VT_UI4: case VT_UI8:
        case VT_INT: case VT_UINT: case VT_BOOL:
            return 1;
        default:
            return 0;
    }
}

static int oa_parse_double(const OLECHAR *s, UINT len, double *out) {
    UINT i = 0;
    int neg = 0;
    int saw_digit = 0;
    double val = 0.0;
    double frac = 0.0;
    double scale = 1.0;
    int exp_sign = 1;
    int exp_val = 0;

    if (!s || !out) {
        return 0;
    }
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) {
        i++;
    }
    if (i < len && (s[i] == '+' || s[i] == '-')) {
        neg = (s[i] == '-');
        i++;
    }
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        val = val * 10.0 + (double)(s[i] - '0');
        saw_digit = 1;
        i++;
    }
    if (i < len && s[i] == '.') {
        i++;
        while (i < len && s[i] >= '0' && s[i] <= '9') {
            frac = frac * 10.0 + (double)(s[i] - '0');
            scale *= 10.0;
            saw_digit = 1;
            i++;
        }
    }
    if (!saw_digit) {
        return 0;
    }
    val += frac / scale;
    if (i < len && (s[i] == 'e' || s[i] == 'E')) {
        int exp_digits = 0;
        i++;
        if (i < len && (s[i] == '+' || s[i] == '-')) {
            exp_sign = (s[i] == '-') ? -1 : 1;
            i++;
        }
        while (i < len && s[i] >= '0' && s[i] <= '9') {
            if (exp_val < 400) {
                exp_val = exp_val * 10 + (int)(s[i] - '0');
            }
            exp_digits = 1;
            i++;
        }
        if (!exp_digits) {
            return 0;
        }
        val *= oa_pow_int(10.0, (int64_t)(exp_sign * exp_val));
    }
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) {
        i++;
    }
    if (i != len) {
        return 0;
    }
    *out = neg ? -val : val;
    return 1;
}

static int oa_parse_i64(const OLECHAR *s, UINT len, int64_t *out) {
    UINT i = 0;
    int neg = 0;
    int saw_digit = 0;
    uint64_t val = 0;
    uint64_t limit;

    if (!s || !out) {
        return 0;
    }
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) {
        i++;
    }
    if (i < len && (s[i] == '+' || s[i] == '-')) {
        neg = (s[i] == '-');
        i++;
    }
    limit = neg ? 0x8000000000000000ULL : 0x7FFFFFFFFFFFFFFFULL;
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        uint64_t d = (uint64_t)(s[i] - '0');
        if (val > (limit - d) / 10ULL) {
            return -1; /* overflow */
        }
        val = val * 10ULL + d;
        saw_digit = 1;
        i++;
    }
    while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) {
        i++;
    }
    if (!saw_digit || i != len) {
        return 0;
    }
    *out = neg ? (int64_t)(0ULL - val) : (int64_t)val;
    return 1;
}

static BSTR oa_bstr_from_ascii(const char *s) {
    OLECHAR buf[64];
    UINT n = 0;
    while (s[n] != '\0' && n < 63U) {
        buf[n] = (OLECHAR)(uint8_t)s[n];
        n++;
    }
    return SysAllocStringLen(buf, n);
}

static BSTR oa_bstr_from_u64(uint64_t v, int neg) {
    OLECHAR buf[32];
    OLECHAR rev[32];
    UINT n = 0;
    UINT i = 0;
    if (v == 0) {
        buf[0] = '0';
        return SysAllocStringLen(buf, 1);
    }
    while (v > 0 && n < 30U) {
        rev[n++] = (OLECHAR)('0' + (v % 10ULL));
        v /= 10ULL;
    }
    if (neg) {
        buf[i++] = '-';
    }
    while (n > 0) {
        buf[i++] = rev[--n];
    }
    return SysAllocStringLen(buf, i);
}

static BSTR oa_bstr_from_i64(int64_t v) {
    if (v < 0) {
        uint64_t mag = (uint64_t)(-(v + 1)) + 1ULL;
        return oa_bstr_from_u64(mag, 1);
    }
    return oa_bstr_from_u64((uint64_t)v, 0);
}

static BSTR oa_bstr_from_double(double v) {
    OLECHAR buf[64];
    UINT n = 0;
    int neg = 0;
    double abs_v;
    int64_t ipart;
    double fpart;

    if (oa_isnan(v)) {
        return oa_bstr_from_ascii("NaN");
    }
    if (oa_isinf(v)) {
        return oa_bstr_from_ascii(v < 0.0 ? "-Inf" : "Inf");
    }
    if (v < 0.0) {
        neg = 1;
        abs_v = -v;
    } else {
        abs_v = v;
    }
    if (abs_v <= 9007199254740991.0) {
        OLECHAR rev[32];
        UINT rn = 0;
        uint64_t u;
        ipart = (int64_t)abs_v;
        fpart = abs_v - (double)ipart;
        u = (uint64_t)ipart;
        if (neg && (u > 0 || fpart > 1e-12)) {
            buf[n++] = '-';
        }
        if (u == 0) {
            buf[n++] = '0';
        } else {
            while (u > 0 && rn < 30U) {
                rev[rn++] = (OLECHAR)('0' + (u % 10ULL));
                u /= 10ULL;
            }
            while (rn > 0) {
                buf[n++] = rev[--rn];
            }
        }
        if (fpart > 1e-12) {
            int digits = 0;
            UINT last_nz;
            buf[n++] = '.';
            while (digits < 12 && n < 62U) {
                int d;
                fpart *= 10.0;
                d = (int)fpart;
                if (d > 9) {
                    d = 9;
                }
                buf[n++] = (OLECHAR)('0' + d);
                fpart -= (double)d;
                digits++;
            }
            last_nz = n;
            while (last_nz > 0 && buf[last_nz - 1U] == '0') {
                last_nz--;
            }
            if (last_nz > 0 && buf[last_nz - 1U] == '.') {
                last_nz--;
            }
            n = last_nz;
        }
        return SysAllocStringLen(buf, n);
    }
    /* Fallback for very large doubles: integer-scaled scientific notation */
    {
        int exp = 0;
        double m = abs_v;
        int64_t mant;
        if (neg) {
            buf[n++] = '-';
        }
        while (m >= 10.0 && exp < 310) {
            m /= 10.0;
            exp++;
        }
        mant = (int64_t)(m * 1000000.0 + 0.5);
        if (mant >= 10000000) {
            mant /= 10;
            exp++;
        }
        buf[n++] = (OLECHAR)('0' + (int)(mant / 1000000));
        mant %= 1000000;
        if (mant > 0) {
            int div = 100000;
            UINT last_nz;
            buf[n++] = '.';
            while (div > 0 && n < 56U) {
                buf[n++] = (OLECHAR)('0' + (int)(mant / div));
                mant %= div;
                div /= 10;
            }
            last_nz = n;
            while (last_nz > 0 && buf[last_nz - 1U] == '0') {
                last_nz--;
            }
            n = last_nz;
        }
        buf[n++] = 'E';
        buf[n++] = '+';
        {
            OLECHAR erev[8];
            UINT en = 0;
            if (exp == 0) {
                buf[n++] = '0';
            } else {
                while (exp > 0) {
                    erev[en++] = (OLECHAR)('0' + (exp % 10));
                    exp /= 10;
                }
                while (en > 0) {
                    buf[n++] = erev[--en];
                }
            }
        }
        return SysAllocStringLen(buf, n);
    }
}

/* ---- Direct scalar conversion exports ---- */

WASM_EXPORT HRESULT VarI4FromR8(double dblIn, LONG *plOut) {
    if (!plOut) {
        return E_INVALIDARG;
    }
    if (oa_isnan(dblIn) || oa_isinf(dblIn) || dblIn < -2147483648.5 || dblIn >= 2147483647.5) {
        return DISP_E_OVERFLOW;
    }
    *plOut = (LONG)(dblIn >= 0.0 ? (dblIn + 0.5) : (dblIn - 0.5));
    return S_OK;
}

WASM_EXPORT HRESULT VarR8FromI4(LONG lIn, double *pdblOut) {
    if (!pdblOut) {
        return E_INVALIDARG;
    }
    *pdblOut = (double)lIn;
    return S_OK;
}

WASM_EXPORT HRESULT VarI8FromR8(double dblIn, LONGLONG *pi64Out) {
    if (!pi64Out) {
        return E_INVALIDARG;
    }
    if (oa_isnan(dblIn) || oa_isinf(dblIn) ||
        dblIn < -9223372036854775808.0 || dblIn >= 9223372036854775808.0) {
        return DISP_E_OVERFLOW;
    }
    *pi64Out = (LONGLONG)dblIn;
    return S_OK;
}

WASM_EXPORT HRESULT VarR8FromI8(LONGLONG i64In, double *pdblOut) {
    if (!pdblOut) {
        return E_INVALIDARG;
    }
    *pdblOut = (double)i64In;
    return S_OK;
}

WASM_EXPORT HRESULT VarCyFromR8(double dblIn, CY *pcyOut) {
    double scaled;
    if (!pcyOut) {
        return E_INVALIDARG;
    }
    scaled = dblIn * 10000.0;
    if (oa_isnan(scaled) || oa_isinf(scaled) ||
        scaled < -9223372036854775808.0 || scaled >= 9223372036854775808.0) {
        return DISP_E_OVERFLOW;
    }
    pcyOut->int64 = (LONGLONG)(scaled >= 0.0 ? (scaled + 0.5) : (scaled - 0.5));
    return S_OK;
}

WASM_EXPORT HRESULT VarR8FromCy(CY cyIn, double *pdblOut) {
    if (!pdblOut) {
        return E_INVALIDARG;
    }
    *pdblOut = (double)cyIn.int64 / 10000.0;
    return S_OK;
}

WASM_EXPORT HRESULT VarBoolFromI4(LONG lIn, VARIANT_BOOL *pboolOut) {
    if (!pboolOut) {
        return E_INVALIDARG;
    }
    *pboolOut = (lIn != 0) ? VARIANT_TRUE : VARIANT_FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT VarI4FromBool(VARIANT_BOOL boolIn, LONG *plOut) {
    if (!plOut) {
        return E_INVALIDARG;
    }
    *plOut = (LONG)boolIn;
    return S_OK;
}

WASM_EXPORT HRESULT VarI4FromStr(LPCOLESTR strIn, LCID lcid, ULONG dwFlags, LONG *plOut) {
    int64_t v = 0;
    int rc;
    (void)lcid;
    (void)dwFlags;
    if (!strIn || !plOut) {
        return E_INVALIDARG;
    }
    rc = oa_parse_i64(strIn, (UINT)oa_wcslen(strIn), &v);
    if (rc < 0) {
        return DISP_E_OVERFLOW;
    }
    if (rc == 0) {
        double d = 0.0;
        if (!oa_parse_double(strIn, (UINT)oa_wcslen(strIn), &d)) {
            return DISP_E_TYPEMISMATCH;
        }
        return VarI4FromR8(d, plOut);
    }
    if (v < -2147483648LL || v > 2147483647LL) {
        return DISP_E_OVERFLOW;
    }
    *plOut = (LONG)v;
    return S_OK;
}

WASM_EXPORT HRESULT VarBstrFromI4(LONG lVal, LCID lcid, ULONG dwFlags, BSTR *pbstrOut) {
    BSTR b;
    (void)lcid;
    (void)dwFlags;
    if (!pbstrOut) {
        return E_INVALIDARG;
    }
    b = oa_bstr_from_i64((int64_t)lVal);
    if (!b) {
        return E_OUTOFMEMORY;
    }
    *pbstrOut = b;
    return S_OK;
}

WASM_EXPORT HRESULT VarBstrFromR8(double dblIn, LCID lcid, ULONG dwFlags, BSTR *pbstrOut) {
    BSTR b;
    (void)lcid;
    (void)dwFlags;
    if (!pbstrOut) {
        return E_INVALIDARG;
    }
    b = oa_bstr_from_double(dblIn);
    if (!b) {
        return E_OUTOFMEMORY;
    }
    *pbstrOut = b;
    return S_OK;
}

/* ---- VARIANT core APIs ---- */

WASM_EXPORT void VariantInit(VARIANT *pvarg) {
    if (!pvarg) {
        return;
    }
    oa_zero(pvarg, sizeof(*pvarg));
    pvarg->vt = VT_EMPTY;
}

WASM_EXPORT HRESULT VariantClear(VARIANT *pvarg) {
    if (!pvarg) {
        return E_INVALIDARG;
    }
    if ((pvarg->vt & VT_BYREF) == 0) {
        if ((pvarg->vt & VT_ARRAY) != 0) {
            if (pvarg->u.parray) {
                HRESULT hr = SafeArrayDestroy(pvarg->u.parray);
                if (hr != S_OK) {
                    return hr;
                }
            }
        } else if (pvarg->vt == VT_BSTR) {
            if (pvarg->u.bstrVal) {
                SysFreeString(pvarg->u.bstrVal);
            }
        }
    }
    oa_zero(pvarg, sizeof(*pvarg));
    pvarg->vt = VT_EMPTY;
    return S_OK;
}

WASM_EXPORT HRESULT VariantCopy(VARIANT *pvargDest, const VARIANT *pvargSrc) {
    VARIANT tmp;
    HRESULT hr;

    if (!pvargDest || !pvargSrc) {
        return E_INVALIDARG;
    }
    if (pvargDest == pvargSrc) {
        return S_OK;
    }
    oa_zero(&tmp, sizeof(tmp));
    tmp = *pvargSrc;
    if ((pvargSrc->vt & VT_BYREF) == 0) {
        if ((pvargSrc->vt & VT_ARRAY) != 0) {
            if (pvargSrc->u.parray) {
                SAFEARRAY *sa_copy = NULL;
                hr = SafeArrayCopy(pvargSrc->u.parray, &sa_copy);
                if (hr != S_OK) {
                    return hr;
                }
                tmp.u.parray = sa_copy;
            }
        } else if (pvargSrc->vt == VT_BSTR) {
            if (pvargSrc->u.bstrVal) {
                BSTR b_copy = SysAllocStringLen(pvargSrc->u.bstrVal, SysStringLen(pvargSrc->u.bstrVal));
                if (!b_copy) {
                    return E_OUTOFMEMORY;
                }
                tmp.u.bstrVal = b_copy;
            }
        }
    }
    hr = VariantClear(pvargDest);
    if (hr != S_OK) {
        VariantClear(&tmp);
        return hr;
    }
    *pvargDest = tmp;
    return S_OK;
}

static HRESULT oa_deref_variant(const VARIANT *src, VARIANT *out) {
    int depth = 0;
    const VARIANT *cur = src;
    while (cur && (cur->vt & VT_BYREF) != 0 && (cur->vt & VT_TYPEMASK) == VT_VARIANT) {
        if (!cur->u.byref || ++depth > 8) {
            return E_INVALIDARG;
        }
        cur = (const VARIANT *)cur->u.byref;
    }
    oa_zero(out, sizeof(*out));
    if ((cur->vt & VT_BYREF) == 0) {
        *out = *cur;
        return S_OK;
    }
    if (!cur->u.byref) {
        return E_INVALIDARG;
    }
    out->vt = (VARTYPE)(cur->vt & ~VT_BYREF);
    if (out->vt & VT_ARRAY) {
        out->u.parray = *((SAFEARRAY **)cur->u.byref);
        return S_OK;
    }
    switch (out->vt) {
        case VT_I1: out->u.cVal = *((CHAR_S *)cur->u.byref); break;
        case VT_UI1: out->u.bVal = *((BYTE *)cur->u.byref); break;
        case VT_I2: out->u.iVal = *((SHORT *)cur->u.byref); break;
        case VT_UI2: out->u.uiVal = *((USHORT *)cur->u.byref); break;
        case VT_BOOL: out->u.boolVal = *((VARIANT_BOOL *)cur->u.byref); break;
        case VT_I4: case VT_INT: out->u.lVal = *((LONG *)cur->u.byref); break;
        case VT_UI4: case VT_UINT: out->u.ulVal = *((ULONG *)cur->u.byref); break;
        case VT_ERROR: out->u.scode = *((HRESULT *)cur->u.byref); break;
        case VT_R4: out->u.fltVal = *((float *)cur->u.byref); break;
        case VT_R8: out->u.dblVal = *((double *)cur->u.byref); break;
        case VT_DATE: out->u.date = *((DATE *)cur->u.byref); break;
        case VT_CY: out->u.cyVal = *((CY *)cur->u.byref); break;
        case VT_I8: out->u.llVal = *((LONGLONG *)cur->u.byref); break;
        case VT_UI8: out->u.ullVal = *((ULONGLONG *)cur->u.byref); break;
        case VT_BSTR: out->u.bstrVal = *((BSTR *)cur->u.byref); break;
        case VT_UNKNOWN: out->u.punkVal = *((void **)cur->u.byref); break;
        case VT_DISPATCH: out->u.pdispVal = *((void **)cur->u.byref); break;
        default: return DISP_E_BADVARTYPE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT VariantCopyInd(VARIANT *pvarDest, const VARIANT *pvargSrc) {
    VARIANT deref;
    HRESULT hr;
    if (!pvarDest || !pvargSrc) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvargSrc, &deref);
    if (hr != S_OK) {
        return hr;
    }
    return VariantCopy(pvarDest, &deref);
}

/* ---- VariantChangeType / VariantChangeTypeEx ---- */

static HRESULT oa_variant_to_double(const VARIANT *v, double *out) {
    switch (v->vt) {
        case VT_EMPTY: *out = 0.0; return S_OK;
        case VT_I1: *out = (double)v->u.cVal; return S_OK;
        case VT_UI1: *out = (double)v->u.bVal; return S_OK;
        case VT_I2: *out = (double)v->u.iVal; return S_OK;
        case VT_UI2: *out = (double)v->u.uiVal; return S_OK;
        case VT_I4: case VT_INT: *out = (double)v->u.lVal; return S_OK;
        case VT_UI4: case VT_UINT: *out = (double)v->u.ulVal; return S_OK;
        case VT_I8: *out = (double)v->u.llVal; return S_OK;
        case VT_UI8: *out = (double)v->u.ullVal; return S_OK;
        case VT_R4: *out = (double)v->u.fltVal; return S_OK;
        case VT_R8: *out = v->u.dblVal; return S_OK;
        case VT_DATE: *out = v->u.date; return S_OK;
        case VT_CY: *out = (double)v->u.cyVal.int64 / 10000.0; return S_OK;
        case VT_BOOL: *out = (v->u.boolVal != 0) ? -1.0 : 0.0; return S_OK;
        case VT_BSTR: {
            if (!v->u.bstrVal) {
                return DISP_E_TYPEMISMATCH;
            }
            if (!oa_parse_double(v->u.bstrVal, SysStringLen(v->u.bstrVal), out)) {
                return DISP_E_TYPEMISMATCH;
            }
            return S_OK;
        }
        case VT_NULL:
        default:
            return DISP_E_TYPEMISMATCH;
    }
}

static HRESULT oa_variant_to_i64(const VARIANT *v, int64_t *out) {
    switch (v->vt) {
        case VT_EMPTY: *out = 0; return S_OK;
        case VT_I1: *out = (int64_t)v->u.cVal; return S_OK;
        case VT_UI1: *out = (int64_t)v->u.bVal; return S_OK;
        case VT_I2: *out = (int64_t)v->u.iVal; return S_OK;
        case VT_UI2: *out = (int64_t)v->u.uiVal; return S_OK;
        case VT_I4: case VT_INT: *out = (int64_t)v->u.lVal; return S_OK;
        case VT_UI4: case VT_UINT: *out = (int64_t)v->u.ulVal; return S_OK;
        case VT_I8: *out = (int64_t)v->u.llVal; return S_OK;
        case VT_UI8:
            if (v->u.ullVal > 0x7FFFFFFFFFFFFFFFULL) {
                return DISP_E_OVERFLOW;
            }
            *out = (int64_t)v->u.ullVal;
            return S_OK;
        case VT_BOOL: *out = (v->u.boolVal != 0) ? -1 : 0; return S_OK;
        case VT_R4: return VarI8FromR8((double)v->u.fltVal, out);
        case VT_R8: case VT_DATE: return VarI8FromR8(v->u.dblVal, out);
        case VT_CY: *out = v->u.cyVal.int64 / 10000LL; return S_OK;
        case VT_BSTR: {
            int rc;
            if (!v->u.bstrVal) {
                return DISP_E_TYPEMISMATCH;
            }
            rc = oa_parse_i64(v->u.bstrVal, SysStringLen(v->u.bstrVal), out);
            if (rc < 0) {
                return DISP_E_OVERFLOW;
            }
            if (rc == 0) {
                double d = 0.0;
                if (!oa_parse_double(v->u.bstrVal, SysStringLen(v->u.bstrVal), &d)) {
                    return DISP_E_TYPEMISMATCH;
                }
                return VarI8FromR8(d, out);
            }
            return S_OK;
        }
        default:
            return DISP_E_TYPEMISMATCH;
    }
}

static HRESULT oa_variant_to_u64(const VARIANT *v, uint64_t *out) {
    switch (v->vt) {
        case VT_EMPTY: *out = 0; return S_OK;
        case VT_UI1: *out = (uint64_t)v->u.bVal; return S_OK;
        case VT_UI2: *out = (uint64_t)v->u.uiVal; return S_OK;
        case VT_UI4: case VT_UINT: *out = (uint64_t)v->u.ulVal; return S_OK;
        case VT_UI8: *out = (uint64_t)v->u.ullVal; return S_OK;
        case VT_I1: case VT_I2: case VT_I4: case VT_INT: case VT_I8: case VT_BOOL: {
            int64_t s = 0;
            HRESULT hr = oa_variant_to_i64(v, &s);
            if (hr != S_OK) {
                return hr;
            }
            if (s < 0) {
                return DISP_E_OVERFLOW;
            }
            *out = (uint64_t)s;
            return S_OK;
        }
        case VT_R4: case VT_R8: case VT_DATE: {
            double d = (v->vt == VT_R4) ? (double)v->u.fltVal : v->u.dblVal;
            if (oa_isnan(d) || oa_isinf(d) || d < 0.0 || d >= 18446744073709551616.0) {
                return DISP_E_OVERFLOW;
            }
            *out = (uint64_t)d;
            return S_OK;
        }
        case VT_CY:
            if (v->u.cyVal.int64 < 0) {
                return DISP_E_OVERFLOW;
            }
            *out = (uint64_t)(v->u.cyVal.int64 / 10000LL);
            return S_OK;
        case VT_BSTR: {
            int64_t s = 0;
            HRESULT hr = oa_variant_to_i64(v, &s);
            if (hr != S_OK) {
                return hr;
            }
            if (s < 0) {
                return DISP_E_OVERFLOW;
            }
            *out = (uint64_t)s;
            return S_OK;
        }
        default:
            return DISP_E_TYPEMISMATCH;
    }
}

WASM_EXPORT HRESULT VariantChangeTypeEx(VARIANT *pvargDest, const VARIANT *pvarSrc,
                                        LCID lcid, USHORT wFlags, VARTYPE vt) {
    VARIANT src;
    VARIANT dst;
    HRESULT hr;
    (void)lcid;

    if (!pvargDest || !pvarSrc) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarSrc, &src);
    if (hr != S_OK) {
        return hr;
    }
    if (src.vt == vt) {
        return VariantCopy(pvargDest, &src);
    }

    oa_zero(&dst, sizeof(dst));
    dst.vt = vt;

    switch (vt) {
        case VT_EMPTY:
            break;
        case VT_NULL:
            break;
        case VT_I1: {
            int64_t v = 0;
            hr = oa_variant_to_i64(&src, &v);
            if (hr != S_OK) return hr;
            if (v < -128 || v > 127) return DISP_E_OVERFLOW;
            dst.u.cVal = (CHAR_S)v;
            break;
        }
        case VT_UI1: {
            uint64_t v = 0;
            hr = oa_variant_to_u64(&src, &v);
            if (hr != S_OK) return hr;
            if (v > 255ULL) return DISP_E_OVERFLOW;
            dst.u.bVal = (BYTE)v;
            break;
        }
        case VT_I2: {
            int64_t v = 0;
            hr = oa_variant_to_i64(&src, &v);
            if (hr != S_OK) return hr;
            if (v < -32768 || v > 32767) return DISP_E_OVERFLOW;
            dst.u.iVal = (SHORT)v;
            break;
        }
        case VT_UI2: {
            uint64_t v = 0;
            hr = oa_variant_to_u64(&src, &v);
            if (hr != S_OK) return hr;
            if (v > 65535ULL) return DISP_E_OVERFLOW;
            dst.u.uiVal = (USHORT)v;
            break;
        }
        case VT_I4:
        case VT_INT: {
            int64_t v = 0;
            hr = oa_variant_to_i64(&src, &v);
            if (hr != S_OK) return hr;
            if (v < -2147483648LL || v > 2147483647LL) return DISP_E_OVERFLOW;
            dst.u.lVal = (LONG)v;
            break;
        }
        case VT_UI4:
        case VT_UINT: {
            uint64_t v = 0;
            hr = oa_variant_to_u64(&src, &v);
            if (hr != S_OK) return hr;
            if (v > 4294967295ULL) return DISP_E_OVERFLOW;
            dst.u.ulVal = (ULONG)v;
            break;
        }
        case VT_I8: {
            int64_t v = 0;
            hr = oa_variant_to_i64(&src, &v);
            if (hr != S_OK) return hr;
            dst.u.llVal = (LONGLONG)v;
            break;
        }
        case VT_UI8: {
            uint64_t v = 0;
            hr = oa_variant_to_u64(&src, &v);
            if (hr != S_OK) return hr;
            dst.u.ullVal = (ULONGLONG)v;
            break;
        }
        case VT_R4: {
            double d = 0.0;
            hr = oa_variant_to_double(&src, &d);
            if (hr != S_OK) return hr;
            dst.u.fltVal = (float)d;
            break;
        }
        case VT_R8: {
            double d = 0.0;
            hr = oa_variant_to_double(&src, &d);
            if (hr != S_OK) return hr;
            dst.u.dblVal = d;
            break;
        }
        case VT_DATE: {
            double d = 0.0;
            hr = oa_variant_to_double(&src, &d);
            if (hr != S_OK) return hr;
            dst.u.date = d;
            break;
        }
        case VT_CY: {
            double d = 0.0;
            hr = oa_variant_to_double(&src, &d);
            if (hr != S_OK) return hr;
            hr = VarCyFromR8(d, &dst.u.cyVal);
            if (hr != S_OK) return hr;
            break;
        }
        case VT_BOOL: {
            if (src.vt == VT_BSTR) {
                static const OLECHAR k_true[] = { 't','r','u','e',0 };
                static const OLECHAR k_false[] = { 'f','a','l','s','e',0 };
                UINT sl = src.u.bstrVal ? SysStringLen(src.u.bstrVal) : 0;
                double d = 0.0;
                if (src.u.bstrVal && oa_wcsicmp_n(src.u.bstrVal, sl, k_true, 4, 1) == 0) {
                    dst.u.boolVal = VARIANT_TRUE;
                } else if (src.u.bstrVal && oa_wcsicmp_n(src.u.bstrVal, sl, k_false, 5, 1) == 0) {
                    dst.u.boolVal = VARIANT_FALSE;
                } else if (src.u.bstrVal && oa_parse_double(src.u.bstrVal, sl, &d)) {
                    dst.u.boolVal = (d != 0.0) ? VARIANT_TRUE : VARIANT_FALSE;
                } else {
                    return DISP_E_TYPEMISMATCH;
                }
            } else {
                double d = 0.0;
                hr = oa_variant_to_double(&src, &d);
                if (hr != S_OK) return hr;
                dst.u.boolVal = (d != 0.0) ? VARIANT_TRUE : VARIANT_FALSE;
            }
            break;
        }
        case VT_BSTR: {
            BSTR b = NULL;
            switch (src.vt) {
                case VT_EMPTY: b = SysAllocStringLen(NULL, 0); break;
                case VT_I1: b = oa_bstr_from_i64((int64_t)src.u.cVal); break;
                case VT_UI1: b = oa_bstr_from_u64((uint64_t)src.u.bVal, 0); break;
                case VT_I2: b = oa_bstr_from_i64((int64_t)src.u.iVal); break;
                case VT_UI2: b = oa_bstr_from_u64((uint64_t)src.u.uiVal, 0); break;
                case VT_I4: case VT_INT: b = oa_bstr_from_i64((int64_t)src.u.lVal); break;
                case VT_UI4: case VT_UINT: b = oa_bstr_from_u64((uint64_t)src.u.ulVal, 0); break;
                case VT_I8: b = oa_bstr_from_i64((int64_t)src.u.llVal); break;
                case VT_UI8: b = oa_bstr_from_u64((uint64_t)src.u.ullVal, 0); break;
                case VT_R4: b = oa_bstr_from_double((double)src.u.fltVal); break;
                case VT_R8: case VT_DATE: b = oa_bstr_from_double(src.u.dblVal); break;
                case VT_CY: b = oa_bstr_from_double((double)src.u.cyVal.int64 / 10000.0); break;
                case VT_BOOL:
                    if (wFlags & VARIANT_ALPHABOOL) {
                        b = oa_bstr_from_ascii(src.u.boolVal ? "True" : "False");
                    } else {
                        b = oa_bstr_from_i64((int64_t)(src.u.boolVal ? -1 : 0));
                    }
                    break;
                default:
                    return DISP_E_TYPEMISMATCH;
            }
            if (!b) {
                return E_OUTOFMEMORY;
            }
            dst.u.bstrVal = b;
            break;
        }
        default:
            return DISP_E_BADVARTYPE;
    }

    hr = VariantClear(pvargDest);
    if (hr != S_OK) {
        VariantClear(&dst);
        return hr;
    }
    *pvargDest = dst;
    return S_OK;
}

WASM_EXPORT HRESULT VariantChangeType(VARIANT *pvargDest, const VARIANT *pvarSrc,
                                      USHORT wFlags, VARTYPE vt) {
    return VariantChangeTypeEx(pvargDest, pvarSrc, g_var_lcid, wFlags, vt);
}

/* ---- VARIANT arithmetic & comparison ---- */

WASM_EXPORT HRESULT VarAdd(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;

    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        hr = VariantClear(pvarResult);
        if (hr != S_OK) return hr;
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    oa_zero(&out, sizeof(out));
    if (l.vt == VT_BSTR && r.vt == VT_BSTR) {
        BSTR cat = NULL;
        hr = VarBstrCat(l.u.bstrVal, r.u.bstrVal, &cat);
        if (hr != S_OK) return hr;
        out.vt = VT_BSTR;
        out.u.bstrVal = cat;
    } else if (l.vt == VT_I8 || r.vt == VT_I8) {
        int64_t a = 0, b = 0;
        hr = oa_variant_to_i64(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_i64(&r, &b);
        if (hr != S_OK) return hr;
        if ((b > 0 && a > 0x7FFFFFFFFFFFFFFFLL - b) || (b < 0 && a < (-0x7FFFFFFFFFFFFFFFLL - 1LL) - b)) {
            out.vt = VT_R8;
            out.u.dblVal = (double)a + (double)b;
        } else {
            out.vt = VT_I8;
            out.u.llVal = a + b;
        }
    } else if (oa_is_integer_vt(l.vt) && oa_is_integer_vt(r.vt)) {
        int64_t a = 0, b = 0, sum;
        hr = oa_variant_to_i64(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_i64(&r, &b);
        if (hr != S_OK) return hr;
        sum = a + b;
        if (sum >= -2147483648LL && sum <= 2147483647LL) {
            out.vt = VT_I4;
            out.u.lVal = (LONG)sum;
        } else {
            out.vt = VT_R8;
            out.u.dblVal = (double)a + (double)b;
        }
    } else if (l.vt == VT_CY && r.vt == VT_CY) {
        out.vt = VT_CY;
        out.u.cyVal.int64 = l.u.cyVal.int64 + r.u.cyVal.int64;
    } else {
        double a = 0.0, b = 0.0;
        hr = oa_variant_to_double(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_double(&r, &b);
        if (hr != S_OK) return hr;
        out.vt = VT_R8;
        out.u.dblVal = a + b;
    }
    hr = VariantClear(pvarResult);
    if (hr != S_OK) {
        VariantClear(&out);
        return hr;
    }
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarSub(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;

    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        hr = VariantClear(pvarResult);
        if (hr != S_OK) return hr;
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    oa_zero(&out, sizeof(out));
    if (l.vt == VT_I8 || r.vt == VT_I8) {
        int64_t a = 0, b = 0;
        hr = oa_variant_to_i64(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_i64(&r, &b);
        if (hr != S_OK) return hr;
        out.vt = VT_I8;
        out.u.llVal = a - b;
    } else if (oa_is_integer_vt(l.vt) && oa_is_integer_vt(r.vt)) {
        int64_t a = 0, b = 0, diff;
        hr = oa_variant_to_i64(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_i64(&r, &b);
        if (hr != S_OK) return hr;
        diff = a - b;
        if (diff >= -2147483648LL && diff <= 2147483647LL) {
            out.vt = VT_I4;
            out.u.lVal = (LONG)diff;
        } else {
            out.vt = VT_R8;
            out.u.dblVal = (double)a - (double)b;
        }
    } else if (l.vt == VT_CY && r.vt == VT_CY) {
        out.vt = VT_CY;
        out.u.cyVal.int64 = l.u.cyVal.int64 - r.u.cyVal.int64;
    } else {
        double a = 0.0, b = 0.0;
        hr = oa_variant_to_double(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_double(&r, &b);
        if (hr != S_OK) return hr;
        out.vt = VT_R8;
        out.u.dblVal = a - b;
    }
    hr = VariantClear(pvarResult);
    if (hr != S_OK) return hr;
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarMul(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;

    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        hr = VariantClear(pvarResult);
        if (hr != S_OK) return hr;
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    oa_zero(&out, sizeof(out));
    if (oa_is_integer_vt(l.vt) && oa_is_integer_vt(r.vt) && l.vt != VT_I8 && r.vt != VT_I8) {
        int64_t a = 0, b = 0, prod;
        hr = oa_variant_to_i64(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_i64(&r, &b);
        if (hr != S_OK) return hr;
        prod = a * b;
        if (prod >= -2147483648LL && prod <= 2147483647LL) {
            out.vt = VT_I4;
            out.u.lVal = (LONG)prod;
        } else {
            out.vt = VT_R8;
            out.u.dblVal = (double)a * (double)b;
        }
    } else {
        double a = 0.0, b = 0.0;
        hr = oa_variant_to_double(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_double(&r, &b);
        if (hr != S_OK) return hr;
        out.vt = VT_R8;
        out.u.dblVal = a * b;
    }
    hr = VariantClear(pvarResult);
    if (hr != S_OK) return hr;
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarDiv(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    double a = 0.0, b = 0.0;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;

    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        hr = VariantClear(pvarResult);
        if (hr != S_OK) return hr;
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_double(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_double(&r, &b);
    if (hr != S_OK) return hr;
    if (b == 0.0) {
        return DISP_E_DIVBYZERO;
    }
    oa_zero(&out, sizeof(out));
    out.vt = VT_R8;
    out.u.dblVal = a / b;
    hr = VariantClear(pvarResult);
    if (hr != S_OK) return hr;
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarIdiv(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    int64_t a = 0, b = 0;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        VariantClear(pvarResult);
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_i64(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &b);
    if (hr != S_OK) return hr;
    if (b == 0) return DISP_E_DIVBYZERO;
    oa_zero(&out, sizeof(out));
    out.vt = VT_I4;
    out.u.lVal = (LONG)(a / b);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarMod(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    int64_t a = 0, b = 0;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        VariantClear(pvarResult);
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_i64(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &b);
    if (hr != S_OK) return hr;
    if (b == 0) return DISP_E_DIVBYZERO;
    oa_zero(&out, sizeof(out));
    out.vt = VT_I4;
    out.u.lVal = (LONG)(a % b);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarPow(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    double a = 0.0;
    int64_t e = 0;
    HRESULT hr;

    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        VariantClear(pvarResult);
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_double(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &e);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = VT_R8;
    out.u.dblVal = oa_pow_int(a, e);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarAbs(VARIANT *pvarIn, VARIANT *pvarResult) {
    VARIANT s, out;
    HRESULT hr;
    if (!pvarIn || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarIn, &s);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    if (s.vt == VT_NULL) {
        out.vt = VT_NULL;
    } else if (oa_is_integer_vt(s.vt)) {
        int64_t v = 0;
        hr = oa_variant_to_i64(&s, &v);
        if (hr != S_OK) return hr;
        if (v < 0) v = -v;
        out.vt = VT_I4;
        out.u.lVal = (LONG)v;
    } else {
        double d = 0.0;
        hr = oa_variant_to_double(&s, &d);
        if (hr != S_OK) return hr;
        out.vt = VT_R8;
        out.u.dblVal = oa_fabs(d);
    }
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarNeg(VARIANT *pvarIn, VARIANT *pvarResult) {
    VARIANT s, out;
    HRESULT hr;
    if (!pvarIn || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarIn, &s);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    if (s.vt == VT_NULL) {
        out.vt = VT_NULL;
    } else if (s.vt == VT_I8) {
        out.vt = VT_I8;
        out.u.llVal = -s.u.llVal;
    } else if (oa_is_integer_vt(s.vt)) {
        int64_t v = 0;
        hr = oa_variant_to_i64(&s, &v);
        if (hr != S_OK) return hr;
        out.vt = VT_I4;
        out.u.lVal = (LONG)(-v);
    } else {
        double d = 0.0;
        hr = oa_variant_to_double(&s, &d);
        if (hr != S_OK) return hr;
        out.vt = VT_R8;
        out.u.dblVal = -d;
    }
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarNot(VARIANT *pvarIn, VARIANT *pvarResult) {
    VARIANT s, out;
    HRESULT hr;
    if (!pvarIn || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarIn, &s);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    if (s.vt == VT_NULL) {
        out.vt = VT_NULL;
    } else if (s.vt == VT_BOOL) {
        out.vt = VT_BOOL;
        out.u.boolVal = s.u.boolVal ? VARIANT_FALSE : VARIANT_TRUE;
    } else {
        int64_t v = 0;
        hr = oa_variant_to_i64(&s, &v);
        if (hr != S_OK) return hr;
        out.vt = VT_I4;
        out.u.lVal = (LONG)(~v);
    }
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarAnd(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    int64_t a = 0, b = 0;
    HRESULT hr;
    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &b);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = (l.vt == VT_BOOL && r.vt == VT_BOOL) ? VT_BOOL : VT_I4;
    if (out.vt == VT_BOOL) {
        out.u.boolVal = (a && b) ? VARIANT_TRUE : VARIANT_FALSE;
    } else {
        out.u.lVal = (LONG)(a & b);
    }
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarOr(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    int64_t a = 0, b = 0;
    HRESULT hr;
    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &b);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = (l.vt == VT_BOOL && r.vt == VT_BOOL) ? VT_BOOL : VT_I4;
    if (out.vt == VT_BOOL) {
        out.u.boolVal = (a || b) ? VARIANT_TRUE : VARIANT_FALSE;
    } else {
        out.u.lVal = (LONG)(a | b);
    }
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarXor(VARIANT *pvarLeft, VARIANT *pvarRight, VARIANT *pvarResult) {
    VARIANT l, r, out;
    int64_t a = 0, b = 0;
    HRESULT hr;
    if (!pvarLeft || !pvarRight || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&l, &a);
    if (hr != S_OK) return hr;
    hr = oa_variant_to_i64(&r, &b);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = VT_I4;
    out.u.lVal = (LONG)(a ^ b);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarInt(VARIANT *pvarIn, VARIANT *pvarResult) {
    VARIANT s, out;
    double d = 0.0;
    HRESULT hr;
    if (!pvarIn || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarIn, &s);
    if (hr != S_OK) return hr;
    if (s.vt == VT_NULL) {
        VariantClear(pvarResult);
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_double(&s, &d);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = VT_R8;
    out.u.dblVal = oa_floor(d);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarFix(VARIANT *pvarIn, VARIANT *pvarResult) {
    VARIANT s, out;
    double d = 0.0;
    HRESULT hr;
    if (!pvarIn || !pvarResult) return E_INVALIDARG;
    hr = oa_deref_variant(pvarIn, &s);
    if (hr != S_OK) return hr;
    if (s.vt == VT_NULL) {
        VariantClear(pvarResult);
        pvarResult->vt = VT_NULL;
        return S_OK;
    }
    hr = oa_variant_to_double(&s, &d);
    if (hr != S_OK) return hr;
    oa_zero(&out, sizeof(out));
    out.vt = VT_R8;
    out.u.dblVal = oa_trunc(d);
    VariantClear(pvarResult);
    *pvarResult = out;
    return S_OK;
}

WASM_EXPORT HRESULT VarCmp(VARIANT *pvarLeft, VARIANT *pvarRight, LCID lcid, ULONG dwFlags) {
    VARIANT l, r;
    HRESULT hr;

    if (!pvarLeft || !pvarRight) {
        return E_INVALIDARG;
    }
    hr = oa_deref_variant(pvarLeft, &l);
    if (hr != S_OK) return hr;
    hr = oa_deref_variant(pvarRight, &r);
    if (hr != S_OK) return hr;

    if (l.vt == VT_NULL || r.vt == VT_NULL) {
        return VARCMP_NULL;
    }
    if (l.vt == VT_EMPTY && r.vt == VT_EMPTY) {
        return VARCMP_EQ;
    }
    if (l.vt == VT_BSTR && r.vt == VT_BSTR) {
        return VarBstrCmp(l.u.bstrVal, r.u.bstrVal, lcid, dwFlags);
    }
    if (l.vt == VT_I8 && r.vt == VT_I8) {
        if (l.u.llVal < r.u.llVal) return VARCMP_LT;
        if (l.u.llVal > r.u.llVal) return VARCMP_GT;
        return VARCMP_EQ;
    }
    if (l.vt == VT_UI8 && r.vt == VT_UI8) {
        if (l.u.ullVal < r.u.ullVal) return VARCMP_LT;
        if (l.u.ullVal > r.u.ullVal) return VARCMP_GT;
        return VARCMP_EQ;
    }
    if (oa_is_integer_vt(l.vt) && oa_is_integer_vt(r.vt)) {
        int64_t a = 0, b = 0;
        if (oa_variant_to_i64(&l, &a) == S_OK && oa_variant_to_i64(&r, &b) == S_OK) {
            if (a < b) return VARCMP_LT;
            if (a > b) return VARCMP_GT;
            return VARCMP_EQ;
        }
    }
    {
        double a = 0.0, b = 0.0;
        hr = oa_variant_to_double(&l, &a);
        if (hr != S_OK) return hr;
        hr = oa_variant_to_double(&r, &b);
        if (hr != S_OK) return hr;
        if (a < b) return VARCMP_LT;
        if (a > b) return VARCMP_GT;
        if (a == b) return VARCMP_EQ;
        return DISP_E_TYPEMISMATCH;
    }
}

/* ---- DATE / DOS / SYSTEMTIME conversion helpers ---- */
/* OLE Automation DATE epoch: 1899-12-30 00:00:00 == 0.0 */
/* Howard Hinnant civil-from-days / days-from-civil (Unix epoch 1970-01-01 = 25569.0) */

static int64_t oa_days_from_civil(int y, unsigned m, unsigned d) {
    int64_t era;
    unsigned yoe, doy, doe;
    y -= (m <= 2);
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = (unsigned)(y - era * 400);
    doy = (153U * (m + (m > 2 ? (unsigned)-3 : 9U)) + 2U) / 5U + d - 1U;
    doe = yoe * 365U + yoe / 4U - yoe / 100U + doy;
    return era * 146097LL + (int64_t)doe - 719468LL;
}

static void oa_civil_from_days(int64_t z, int *out_y, unsigned *out_m, unsigned *out_d, unsigned *out_dow) {
    int64_t era;
    unsigned doe, yoe, doy, mp;
    int y;
    unsigned m, d;
    int64_t dow_z = z;

    z += 719468LL;
    era = (z >= 0 ? z : z - 146096LL) / 146097LL;
    doe = (unsigned)(z - era * 146097LL);
    yoe = (doe - doe / 1460U + doe / 36524U - doe / 146096U) / 365U;
    y = (int)yoe + (int)(era * 400LL);
    doy = doe - (365U * yoe + yoe / 4U - yoe / 100U);
    mp = (5U * doy + 2U) / 153U;
    d = doy - (153U * mp + 2U) / 5U + 1U;
    m = mp + (mp < 10U ? 3U : (unsigned)-9);
    y += (m <= 2U);

    *out_y = y;
    *out_m = m;
    *out_d = d;
    if (out_dow) {
        int64_t w = (dow_z + 4LL) % 7LL;
        if (w < 0) w += 7LL;
        *out_dow = (unsigned)w; /* 0=Sunday */
    }
}

static int oa_is_leap(int y) {
    return (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0));
}

static unsigned oa_days_in_month(int y, unsigned m) {
    static const unsigned dm[12] = { 31,28,31,30,31,30,31,31,30,31,30,31 };
    if (m < 1 || m > 12) return 0;
    if (m == 2 && oa_is_leap(y)) return 29;
    return dm[m - 1];
}

WASM_EXPORT INT SystemTimeToVariantTime(SYSTEMTIME *lpSystemTime, DOUBLE *pvtime) {
    int64_t days_unix;
    double whole;
    double frac;
    int y;
    unsigned m, d;

    if (!lpSystemTime || !pvtime) {
        return FALSE;
    }
    y = (int)lpSystemTime->wYear;
    m = (unsigned)lpSystemTime->wMonth;
    d = (unsigned)lpSystemTime->wDay;
    if (y < 100 || y > 9999 || m < 1 || m > 12 || d < 1 || d > oa_days_in_month(y, m)) {
        return FALSE;
    }
    if (lpSystemTime->wHour > 23 || lpSystemTime->wMinute > 59 || lpSystemTime->wSecond > 59) {
        return FALSE;
    }
    days_unix = oa_days_from_civil(y, m, d);
    whole = (double)(days_unix + 25569LL);
    frac = ((double)lpSystemTime->wHour * 3600.0 +
            (double)lpSystemTime->wMinute * 60.0 +
            (double)lpSystemTime->wSecond) / 86400.0;
    if (whole >= 0.0) {
        *pvtime = whole + frac;
    } else {
        /* OLE DATE negative-day convention: fractional part is unsigned time of day */
        *pvtime = whole - frac;
    }
    return TRUE;
}

WASM_EXPORT INT VariantTimeToSystemTime(DOUBLE vtime, SYSTEMTIME *lpSystemTime) {
    double whole_d;
    double frac;
    int64_t days_ole;
    int64_t secs;
    int y;
    unsigned m, d, dow;

    if (!lpSystemTime || oa_isnan(vtime) || oa_isinf(vtime)) {
        return FALSE;
    }
    if (vtime < -657434.0 || vtime >= 2958466.0) {
        return FALSE;
    }
    whole_d = oa_trunc(vtime);
    frac = oa_fabs(vtime - whole_d);
    secs = (int64_t)(frac * 86400.0 + 0.5);
    days_ole = (int64_t)whole_d;
    if (secs >= 86400) {
        secs -= 86400;
        if (vtime >= 0.0) {
            days_ole += 1;
        } else {
            days_ole -= 1;
        }
    }
    oa_civil_from_days(days_ole - 25569LL, &y, &m, &d, &dow);
    oa_zero(lpSystemTime, sizeof(*lpSystemTime));
    lpSystemTime->wYear = (WORD)y;
    lpSystemTime->wMonth = (WORD)m;
    lpSystemTime->wDay = (WORD)d;
    lpSystemTime->wDayOfWeek = (WORD)dow;
    lpSystemTime->wHour = (WORD)(secs / 3600LL);
    lpSystemTime->wMinute = (WORD)((secs % 3600LL) / 60LL);
    lpSystemTime->wSecond = (WORD)(secs % 60LL);
    return TRUE;
}

WASM_EXPORT INT DosDateTimeToVariantTime(USHORT wDosDate, USHORT wDosTime, DOUBLE *pvtime) {
    SYSTEMTIME st;
    if (!pvtime) {
        return FALSE;
    }
    oa_zero(&st, sizeof(st));
    st.wYear = (WORD)(((wDosDate >> 9) & 0x7FU) + 1980U);
    st.wMonth = (WORD)((wDosDate >> 5) & 0x0FU);
    st.wDay = (WORD)(wDosDate & 0x1FU);
    st.wHour = (WORD)((wDosTime >> 11) & 0x1FU);
    st.wMinute = (WORD)((wDosTime >> 5) & 0x3FU);
    st.wSecond = (WORD)((wDosTime & 0x1FU) * 2U);
    return SystemTimeToVariantTime(&st, pvtime);
}

WASM_EXPORT INT VariantTimeToDosDateTime(DOUBLE vtime, USHORT *pwDosDate, USHORT *pwDosTime) {
    SYSTEMTIME st;
    if (!pwDosDate || !pwDosTime) {
        return FALSE;
    }
    if (!VariantTimeToSystemTime(vtime, &st)) {
        return FALSE;
    }
    if (st.wYear < 1980 || st.wYear > 2107) {
        return FALSE;
    }
    *pwDosDate = (USHORT)(((UINT)(st.wYear - 1980U) << 9) |
                          ((UINT)st.wMonth << 5) |
                          (UINT)st.wDay);
    *pwDosTime = (USHORT)(((UINT)st.wHour << 11) |
                          ((UINT)st.wMinute << 5) |
                          ((UINT)(st.wSecond / 2U)));
    return TRUE;
}

/* ---- Locale & ErrorInfo helpers ---- */

WASM_EXPORT HRESULT SetVarConversionLocaleSetting(ULONG lcid) {
    g_var_lcid = (LCID)lcid;
    return S_OK;
}

WASM_EXPORT HRESULT GetVarConversionLocaleSetting(ULONG *lcid) {
    if (!lcid) {
        return E_INVALIDARG;
    }
    *lcid = (ULONG)g_var_lcid;
    return S_OK;
}

WASM_EXPORT HRESULT SetErrorInfo(ULONG dwReserved, void *perrinfo) {
    (void)dwReserved;
    g_error_info = perrinfo;
    return S_OK;
}

WASM_EXPORT HRESULT GetErrorInfo(ULONG dwReserved, void **pperrinfo) {
    (void)dwReserved;
    if (!pperrinfo) {
        return E_INVALIDARG;
    }
    *pperrinfo = g_error_info;
    g_error_info = NULL;
    return (*pperrinfo != NULL) ? S_OK : S_FALSE;
}

/* ---- Dispatch / DISPID helpers ---- */

WASM_EXPORT HRESULT DispGetParam(DISPPARAMS *pdispparams, UINT position, VARTYPE vtTarg,
                                 VARIANT *pvarResult, UINT *puArgErr) {
    UINT idx;
    HRESULT hr;

    if (!pdispparams || !pvarResult) {
        return E_INVALIDARG;
    }
    if (position >= pdispparams->cArgs) {
        if (puArgErr) {
            *puArgErr = position;
        }
        return DISP_E_PARAMNOTFOUND;
    }
    /* DISPPARAMS stores positional arguments in reverse order */
    idx = pdispparams->cArgs - 1U - position;
    hr = VariantChangeTypeEx(pvarResult, &pdispparams->rgvarg[idx], g_var_lcid, 0, vtTarg);
    if (hr != S_OK && puArgErr) {
        *puArgErr = idx;
    }
    return hr;
}

WASM_EXPORT HRESULT DispFindNamedArg(DISPPARAMS *pdispparams, DISPID dispid, UINT *pIndex) {
    UINT i;
    if (!pdispparams || !pIndex) {
        return E_INVALIDARG;
    }
    if (!pdispparams->rgdispidNamedArgs) {
        return DISP_E_PARAMNOTFOUND;
    }
    for (i = 0; i < pdispparams->cNamedArgs; i++) {
        if (pdispparams->rgdispidNamedArgs[i] == dispid) {
            *pIndex = i;
            return S_OK;
        }
    }
    return DISP_E_PARAMNOTFOUND;
}

WASM_EXPORT HRESULT DispGetIDsOfNamesByTable(LPCOLESTR *rgszTable, const DISPID *rgDispIdTable,
                                             UINT cTable, LPCOLESTR *rgszNames, UINT cNames,
                                             LCID lcid, DISPID *rgDispId) {
    UINT i, j;
    HRESULT hr = S_OK;
    (void)lcid;

    if (!rgszTable || !rgDispIdTable || !rgszNames || !rgDispId) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cNames; i++) {
        rgDispId[i] = DISPID_UNKNOWN;
        if (!rgszNames[i]) {
            hr = DISP_E_UNKNOWNNAME;
            continue;
        }
        for (j = 0; j < cTable; j++) {
            UINT l1, l2;
            if (!rgszTable[j]) {
                continue;
            }
            l1 = (UINT)oa_wcslen(rgszNames[i]);
            l2 = (UINT)oa_wcslen(rgszTable[j]);
            if (oa_wcsicmp_n(rgszNames[i], l1, rgszTable[j], l2, 1) == 0) {
                rgDispId[i] = rgDispIdTable[j];
                break;
            }
        }
        if (rgDispId[i] == DISPID_UNKNOWN) {
            hr = DISP_E_UNKNOWNNAME;
        }
    }
    return hr;
}
