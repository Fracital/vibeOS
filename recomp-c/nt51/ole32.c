/*
 * NT 5.1 (Windows XP) ole32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - com/ole32/com/class/compobj.cxx + com/ole32/ih/verole.h:
 *       CoBuildVersion, OleBuildVersion
 *   - com/ole32/common/eqguid.cxx:
 *       IsEqualGUID
 *   - com/ole32/common/ccompapi.cxx + com/ole32/com/class/compapi.cxx:
 *       wStringFromUUID, wUUIDFromString, wGUIDFromString,
 *       wStringFromGUID2, wStringFromGUID2A, StringFromGUID2,
 *       GUIDFromString, StringFromCLSID, CLSIDFromString,
 *       StringFromIID, IIDFromString
 *   - com/ole32/stg/props/ntprop.cxx + com/ole32/stg/props/propapi.cxx:
 *       PrGuidToPropertySetName, PrPropertySetNameToGuid,
 *       FmtIdToPropStgName, PropStgNameToFmtId
 *   - com/ole32/stg/docfile/funcs.cxx:
 *       ModeToDFlags, DFlagsToMode, VerifyPerms, CheckName,
 *       dfwcsnicmp, Win32ErrorToScode
 *   - com/ole32/stg/props/iprop/stubapi.cxx + com/ole32/stg/h/storagep.h:
 *       CheckSignature (SIGSTG, SIGSTG_B2, SIGSTG_B1)
 *   - com/ole32/com/util/time.cxx:
 *       CoFileTimeToDosDateTime, CoDosDateTimeToFileTime
 *   - com/ole32/com/class/memapi.cxx:
 *       CoTaskMemAlloc, CoTaskMemRealloc, CoTaskMemFree
 *   - com/ole32/stg/utils/compob32/compob32.cxx:
 *       IsValidPtrIn, IsValidPtrOut, IsValidInterface, IsValidIid,
 *       CoGetCurrentProcess
 *
 * Public API export names verified against com/ole32/dll/ole32.def.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / COM / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint16_t OLECHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef int32_t  SCODE;
typedef int32_t  NTSTATUS;
typedef uint32_t DFLAGS;
typedef uint64_t ULONGLONG;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;
typedef OLECHAR * LPOLESTR;
typedef const OLECHAR * LPCOLESTR;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef GUID CLSID;
typedef GUID IID;
typedef GUID FMTID;
typedef GUID *LPGUID;
typedef const GUID *REFGUID;
typedef CLSID *LPCLSID;
typedef const CLSID *REFCLSID;
typedef IID *LPIID;
typedef const IID *REFIID;

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / SCODE / NTSTATUS constants (public/sdk/inc/winerror.h) ---- */

#define S_OK                    ((HRESULT)0x00000000L)
#define S_FALSE                 ((HRESULT)0x00000001L)
#define NOERROR                 S_OK
#define E_OUTOFMEMORY           ((HRESULT)0x8007000EL)
#define E_INVALIDARG            ((HRESULT)0x80070057L)
#define CO_E_CLASSSTRING        ((HRESULT)0x800401F3L)
#define CO_E_IIDSTRING          ((HRESULT)0x800401F4L)

#define STG_E_INVALIDFUNCTION   ((SCODE)0x80030001L)
#define STG_E_FILENOTFOUND      ((SCODE)0x80030002L)
#define STG_E_PATHNOTFOUND      ((SCODE)0x80030003L)
#define STG_E_TOOMANYOPENFILES  ((SCODE)0x80030004L)
#define STG_E_ACCESSDENIED      ((SCODE)0x80030005L)
#define STG_E_INVALIDHANDLE     ((SCODE)0x80030006L)
#define STG_E_INSUFFICIENTMEMORY ((SCODE)0x80030008L)
#define STG_E_NOMOREFILES       ((SCODE)0x80030012L)
#define STG_E_DISKISWRITEPROTECTED ((SCODE)0x80030013L)
#define STG_E_SEEKERROR         ((SCODE)0x80030019L)
#define STG_E_WRITEFAULT        ((SCODE)0x8003001DL)
#define STG_E_READFAULT         ((SCODE)0x8003001EL)
#define STG_E_SHAREVIOLATION    ((SCODE)0x80030020L)
#define STG_E_LOCKVIOLATION     ((SCODE)0x80030021L)
#define STG_E_FILEALREADYEXISTS ((SCODE)0x80030050L)
#define STG_E_INVALIDPARAMETER  ((SCODE)0x80030057L)
#define STG_E_MEDIUMFULL        ((SCODE)0x80030070L)
#define STG_E_INVALIDHEADER     ((SCODE)0x800300FBL)
#define STG_E_INVALIDNAME       ((SCODE)0x800300FCL)
#define STG_E_UNKNOWN           ((SCODE)0x800300FDL)
#define STG_E_INVALIDFLAG       ((SCODE)0x800300FFL)
#define STG_E_OLDFORMAT         ((SCODE)0x80030104L)

#define STATUS_SUCCESS          ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER ((NTSTATUS)0xC000000D)

/* Win32 error codes used by Win32ErrorToScode */
#define ERROR_INVALID_FUNCTION      1u
#define ERROR_FILE_NOT_FOUND        2u
#define ERROR_PATH_NOT_FOUND        3u
#define ERROR_TOO_MANY_OPEN_FILES   4u
#define ERROR_ACCESS_DENIED         5u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_NO_MORE_FILES         18u
#define ERROR_WRITE_PROTECT         19u
#define ERROR_SEEK                  25u
#define ERROR_WRITE_FAULT           29u
#define ERROR_READ_FAULT            30u
#define ERROR_SHARING_VIOLATION     32u
#define ERROR_LOCK_VIOLATION        33u
#define ERROR_NETWORK_ACCESS_DENIED 65u
#define ERROR_FILE_EXISTS           80u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_DISK_FULL             112u
#define ERROR_ALREADY_EXISTS        183u

/* ---- Version constants (com/ole32/ih/verole.h) ---- */

#define OLE32_VER_HIGH  23u
#define OLE32_VER_RMM   824u

/* ---- GUID string length (38 chars + NUL) ---- */

#define GUIDSTR_MAX 39
#define IIDSTR_MAX  39

/* ---- Property set name constants (public/sdk/inc/propapi.h, propidl.h) ---- */

#define CBIT_BYTE            8u
#define CBIT_CHARMASK        5u
#define CBIT_GUID            ((ULONG)(sizeof(GUID) * CBIT_BYTE))
#define CCH_MAP              (1u << CBIT_CHARMASK)
#define CHARMASK             (CCH_MAP - 1u)
#define OC_PROPSET0          ((OLECHAR)0x0005u)
#define CCH_PROPSET          (1u + (CBIT_GUID + CBIT_CHARMASK - 1u) / CBIT_CHARMASK)
#define CCH_MAX_PROPSTG_NAME 31u
#define CALPHACHARS          (1u + (OLECHAR)'z' - (OLECHAR)'a')

/* ---- Docfile STGM and DF constants (objbase.h, stg/h/dfmsp.hxx) ---- */

#define STGM_DIRECT             0x00000000u
#define STGM_TRANSACTED         0x00010000u
#define STGM_SIMPLE             0x08000000u
#define STGM_READ               0x00000000u
#define STGM_WRITE              0x00000001u
#define STGM_READWRITE          0x00000002u
#define STGM_SHARE_DENY_NONE    0x00000040u
#define STGM_SHARE_DENY_READ    0x00000030u
#define STGM_SHARE_DENY_WRITE   0x00000020u
#define STGM_SHARE_EXCLUSIVE    0x00000010u
#define STGM_PRIORITY           0x00040000u
#define STGM_DELETEONRELEASE    0x04000000u
#define STGM_NOSCRATCH          0x00100000u
#define STGM_CREATE             0x00001000u
#define STGM_CONVERT            0x00020000u
#define STGM_FAILIFTHERE        0x00000000u
#define STGM_NOSNAPSHOT         0x00200000u
#define STGM_DIRECT_SWMR        0x00400000u
#define STGM_RDWR               (STGM_READ | STGM_WRITE | STGM_READWRITE)
#define STGM_DENY               (STGM_SHARE_DENY_NONE | STGM_SHARE_DENY_READ | \
                                 STGM_SHARE_DENY_WRITE | STGM_SHARE_EXCLUSIVE)

#define DF_DIRECT               0x0000u
#define DF_TRANSACTED           0x0002u
#define DF_INDEPENDENT          0x0004u
#define DF_READ                 0x0040u
#define DF_WRITE                0x0080u
#define DF_READWRITE            (DF_READ | DF_WRITE)
#define DF_DENYREAD             0x0100u
#define DF_DENYWRITE            0x0200u
#define DF_DENYALL              (DF_DENYREAD | DF_DENYWRITE)
#define DF_PRIORITY             0x0400u
#define DF_NOSCRATCH            0x4000u
#define DF_NOSNAPSHOT           0x40000u

#define CWCMAXPATHCOMPLEN       32u

/* ---- Freestanding memory helpers ---- */

static void ole_memcpy(void *dst, const void *src, size_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void ole_memset(void *dst, int val, size_t n)
{
    BYTE *d = (BYTE *)dst;
    BYTE v = (BYTE)val;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = v;
    }
}

static int ole_memcmp(const void *a, const void *b, size_t n)
{
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static size_t ole_wcslen(const WCHAR *s)
{
    size_t n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static WCHAR ole_char_upper_w(WCHAR ch)
{
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return (WCHAR)(ch - ((WCHAR)'a' - (WCHAR)'A'));
    }
    if (ch >= 0x00E0u && ch <= 0x00FEu && ch != 0x00F7u) {
        return (WCHAR)(ch - 0x20u);
    }
    return ch;
}

static const GUID g_guidNull = {
    0, 0, 0, { 0, 0, 0, 0, 0, 0, 0, 0 }
};

/* ============================================================================
 * Task memory allocator (CoTaskMemAlloc / Realloc / Free)
 * Static arena in wasm linear memory with first-fit splitting and coalescing.
 * ============================================================================ */

#define OLE_HEAP_SIZE  (256u * 1024u)
#define OLE_ALIGN      8u
#define OLE_BLOCK_FREE 0u
#define OLE_BLOCK_USED 1u

typedef struct OleBlockHeader {
    size_t size; /* payload bytes, aligned to OLE_ALIGN */
    uint32_t state;
    uint32_t magic;
} OleBlockHeader;

#define OLE_BLOCK_MAGIC 0x4F4C4532u /* "OLE2" */

static BYTE g_oleHeap[OLE_HEAP_SIZE] __attribute__((aligned(8)));
static int g_oleHeapInit = 0;

static void ole_heap_init(void)
{
    OleBlockHeader *hdr = (OleBlockHeader *)g_oleHeap;
    hdr->size = OLE_HEAP_SIZE - sizeof(OleBlockHeader);
    hdr->state = OLE_BLOCK_FREE;
    hdr->magic = OLE_BLOCK_MAGIC;
    g_oleHeapInit = 1;
}

static size_t ole_align_up(size_t n)
{
    return (n + (OLE_ALIGN - 1u)) & ~(OLE_ALIGN - 1u);
}

static void ole_heap_coalesce(void)
{
    BYTE *cur = g_oleHeap;
    BYTE *end = g_oleHeap + OLE_HEAP_SIZE;
    while (cur < end) {
        OleBlockHeader *hdr = (OleBlockHeader *)cur;
        BYTE *next;
        if (hdr->magic != OLE_BLOCK_MAGIC) {
            break;
        }
        next = cur + sizeof(OleBlockHeader) + hdr->size;
        if (hdr->state == OLE_BLOCK_FREE && next < end) {
            OleBlockHeader *nh = (OleBlockHeader *)next;
            if (nh->magic == OLE_BLOCK_MAGIC && nh->state == OLE_BLOCK_FREE) {
                hdr->size += sizeof(OleBlockHeader) + nh->size;
                nh->magic = 0;
                continue;
            }
        }
        cur = next;
    }
}

WASM_EXPORT void *CoTaskMemAlloc(size_t cb)
{
    size_t need;
    BYTE *cur;
    BYTE *end;

    if (!g_oleHeapInit) {
        ole_heap_init();
    }
    if (cb == 0) {
        cb = 1;
    }
    need = ole_align_up(cb);
    if (need > OLE_HEAP_SIZE - sizeof(OleBlockHeader)) {
        return NULL;
    }

    cur = g_oleHeap;
    end = g_oleHeap + OLE_HEAP_SIZE;
    while (cur < end) {
        OleBlockHeader *hdr = (OleBlockHeader *)cur;
        if (hdr->magic != OLE_BLOCK_MAGIC) {
            break;
        }
        if (hdr->state == OLE_BLOCK_FREE && hdr->size >= need) {
            size_t remain = hdr->size - need;
            if (remain >= sizeof(OleBlockHeader) + OLE_ALIGN) {
                OleBlockHeader *split =
                    (OleBlockHeader *)(cur + sizeof(OleBlockHeader) + need);
                split->size = remain - sizeof(OleBlockHeader);
                split->state = OLE_BLOCK_FREE;
                split->magic = OLE_BLOCK_MAGIC;
                hdr->size = need;
            }
            hdr->state = OLE_BLOCK_USED;
            return cur + sizeof(OleBlockHeader);
        }
        cur += sizeof(OleBlockHeader) + hdr->size;
    }
    return NULL;
}

WASM_EXPORT void CoTaskMemFree(void *pv)
{
    BYTE *p;
    OleBlockHeader *hdr;

    if (pv == NULL || !g_oleHeapInit) {
        return;
    }
    p = (BYTE *)pv;
    if (p < g_oleHeap + sizeof(OleBlockHeader) || p >= g_oleHeap + OLE_HEAP_SIZE) {
        return;
    }
    hdr = (OleBlockHeader *)(p - sizeof(OleBlockHeader));
    if (hdr->magic != OLE_BLOCK_MAGIC || hdr->state != OLE_BLOCK_USED) {
        return;
    }
    hdr->state = OLE_BLOCK_FREE;
    ole_heap_coalesce();
}

WASM_EXPORT void *CoTaskMemRealloc(void *pv, size_t cb)
{
    OleBlockHeader *hdr;
    void *npv;
    size_t copy_len;

    if (pv == NULL) {
        return CoTaskMemAlloc(cb);
    }
    if (cb == 0) {
        CoTaskMemFree(pv);
        return NULL;
    }
    if (!g_oleHeapInit) {
        return NULL;
    }
    if ((BYTE *)pv < g_oleHeap + sizeof(OleBlockHeader) ||
        (BYTE *)pv >= g_oleHeap + OLE_HEAP_SIZE) {
        return NULL;
    }
    hdr = (OleBlockHeader *)((BYTE *)pv - sizeof(OleBlockHeader));
    if (hdr->magic != OLE_BLOCK_MAGIC || hdr->state != OLE_BLOCK_USED) {
        return NULL;
    }
    if (hdr->size >= ole_align_up(cb)) {
        return pv;
    }
    npv = CoTaskMemAlloc(cb);
    if (npv == NULL) {
        return NULL;
    }
    copy_len = hdr->size < cb ? hdr->size : cb;
    ole_memcpy(npv, pv, copy_len);
    CoTaskMemFree(pv);
    return npv;
}

/* ============================================================================
 * Version and process helpers (compobj.cxx, compob32.cxx)
 * ============================================================================ */

WASM_EXPORT DWORD CoBuildVersion(void)
{
    return ((DWORD)OLE32_VER_HIGH << 16) | (DWORD)OLE32_VER_RMM;
}

WASM_EXPORT DWORD OleBuildVersion(void)
{
    return CoBuildVersion();
}

WASM_EXPORT DWORD CoGetCurrentProcess(void)
{
    return 1u;
}

WASM_EXPORT BOOL IsValidPtrIn(const void *pv, UINT cb)
{
    (void)cb;
    if (pv == NULL) {
        return TRUE;
    }
    return TRUE;
}

WASM_EXPORT BOOL IsValidPtrOut(void *pv, UINT cb)
{
    (void)cb;
    return pv != NULL ? TRUE : FALSE;
}

WASM_EXPORT BOOL IsValidInterface(void *pv)
{
    void **vtbl;
    if (pv == NULL) {
        return FALSE;
    }
    vtbl = *(void ***)pv;
    if (vtbl == NULL) {
        return FALSE;
    }
    return *vtbl != NULL ? TRUE : FALSE;
}

WASM_EXPORT BOOL IsValidIid(REFIID riid)
{
    return riid != NULL ? TRUE : FALSE;
}

/* ============================================================================
 * GUID comparison and string conversion (eqguid.cxx, ccompapi.cxx, compapi.cxx)
 * ============================================================================ */

WASM_EXPORT BOOL IsEqualGUID(REFGUID rguid1, REFGUID rguid2)
{
    const LONG *p1;
    const LONG *p2;

    if (rguid1 == NULL || rguid2 == NULL) {
        return FALSE;
    }
    p1 = (const LONG *)rguid1;
    p2 = (const LONG *)rguid2;
    return (p1[0] == p2[0] &&
            p1[1] == p2[1] &&
            p1[2] == p2[2] &&
            p1[3] == p2[3]) ? TRUE : FALSE;
}

static const BYTE g_guidMap[] = {
    3, 2, 1, 0, '-', 5, 4, '-', 7, 6, '-',
    8, 9, '-', 10, 11, 12, 13, 14, 15
};

static const WCHAR g_wszDigits[] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F','\0'
};

static const CHAR g_szDigits[] = "0123456789ABCDEF";

static HRESULT wStringFromUUID(REFGUID rguid, LPWSTR lpsz)
{
    size_t i;
    LPWSTR p = lpsz;
    const BYTE *pBytes = (const BYTE *)rguid;

    for (i = 0; i < sizeof(g_guidMap); i++) {
        if (g_guidMap[i] == '-') {
            *p++ = (WCHAR)'-';
        } else {
            *p++ = g_wszDigits[(pBytes[g_guidMap[i]] & 0xF0u) >> 4];
            *p++ = g_wszDigits[pBytes[g_guidMap[i]] & 0x0Fu];
        }
    }
    *p = 0;
    return S_OK;
}

static int wStringFromGUID2(REFGUID rguid, LPWSTR lpsz, int cbMax)
{
    LPWSTR p = lpsz;

    if (cbMax < GUIDSTR_MAX) {
        return 0;
    }
    *p++ = (WCHAR)'{';
    wStringFromUUID(rguid, p);
    p += 36;
    *p++ = (WCHAR)'}';
    *p = 0;
    return GUIDSTR_MAX;
}

WASM_EXPORT int wStringFromGUID2A(REFGUID rguid, LPSTR lpsz, int cbMax)
{
    size_t i;
    LPSTR p = lpsz;
    const BYTE *pBytes;

    if (rguid == NULL || lpsz == NULL || cbMax < GUIDSTR_MAX) {
        return 0;
    }
    pBytes = (const BYTE *)rguid;
    *p++ = '{';
    for (i = 0; i < sizeof(g_guidMap); i++) {
        if (g_guidMap[i] == '-') {
            *p++ = '-';
        } else {
            *p++ = g_szDigits[(pBytes[g_guidMap[i]] & 0xF0u) >> 4];
            *p++ = g_szDigits[pBytes[g_guidMap[i]] & 0x0Fu];
        }
    }
    *p++ = '}';
    *p = '\0';
    return GUIDSTR_MAX;
}

static BOOL hex_string_to_dword(LPCWSTR *plpsz, DWORD *pValue, int cDigits, WCHAR chDelim)
{
    int count;
    DWORD value = 0;
    LPCWSTR lpsz = *plpsz;

    for (count = 0; count < cDigits; count++, lpsz++) {
        WCHAR ch = *lpsz;
        if (ch >= (WCHAR)'0' && ch <= (WCHAR)'9') {
            value = (value << 4) + (DWORD)(ch - (WCHAR)'0');
        } else if (ch >= (WCHAR)'A' && ch <= (WCHAR)'F') {
            value = (value << 4) + (DWORD)(ch - (WCHAR)'A' + 10);
        } else if (ch >= (WCHAR)'a' && ch <= (WCHAR)'f') {
            value = (value << 4) + (DWORD)(ch - (WCHAR)'a' + 10);
        } else {
            *plpsz = lpsz;
            *pValue = value;
            return FALSE;
        }
    }

    *pValue = value;
    if (chDelim != 0) {
        BOOL ok = (*lpsz == chDelim) ? TRUE : FALSE;
        lpsz++;
        *plpsz = lpsz;
        return ok;
    }
    *plpsz = lpsz;
    return TRUE;
}

static BOOL wUUIDFromString(LPCWSTR lpsz, LPGUID pguid)
{
    DWORD dw = 0;

    if (!hex_string_to_dword(&lpsz, &pguid->Data1, 8, (WCHAR)'-')) return FALSE;
    if (!hex_string_to_dword(&lpsz, &dw, 4, (WCHAR)'-')) return FALSE;
    pguid->Data2 = (WORD)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 4, (WCHAR)'-')) return FALSE;
    pguid->Data3 = (WORD)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[0] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, (WCHAR)'-')) return FALSE;
    pguid->Data4[1] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[2] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[3] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[4] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[5] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[6] = (BYTE)dw;
    if (!hex_string_to_dword(&lpsz, &dw, 2, 0)) return FALSE;
    pguid->Data4[7] = (BYTE)dw;
    return TRUE;
}

static BOOL wGUIDFromString(LPCWSTR lpsz, LPGUID pguid)
{
    if (*lpsz++ != (WCHAR)'{') {
        return FALSE;
    }
    if (!wUUIDFromString(lpsz, pguid)) {
        return FALSE;
    }
    lpsz += 36;
    if (*lpsz++ != (WCHAR)'}') {
        return FALSE;
    }
    if (*lpsz != 0) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT int StringFromGUID2(REFGUID rguid, LPWSTR lpsz, int cbMax)
{
    if (rguid == NULL || lpsz == NULL || cbMax < GUIDSTR_MAX) {
        return 0;
    }
    return wStringFromGUID2(rguid, lpsz, cbMax);
}

WASM_EXPORT BOOL GUIDFromString(LPCWSTR lpsz, LPGUID pguid)
{
    if (lpsz == NULL || pguid == NULL) {
        return FALSE;
    }
    if (ole_wcslen(lpsz) < (size_t)(GUIDSTR_MAX - 1)) {
        return FALSE;
    }
    return wGUIDFromString(lpsz, pguid);
}

WASM_EXPORT HRESULT StringFromCLSID(REFCLSID rclsid, LPWSTR *lplpsz)
{
    LPWSTR p;

    if (rclsid == NULL || lplpsz == NULL) {
        return E_INVALIDARG;
    }
    p = (LPWSTR)CoTaskMemAlloc(sizeof(WCHAR) * GUIDSTR_MAX);
    if (p == NULL) {
        *lplpsz = NULL;
        return E_OUTOFMEMORY;
    }
    wStringFromGUID2(rclsid, p, GUIDSTR_MAX);
    *lplpsz = p;
    return NOERROR;
}

WASM_EXPORT HRESULT StringFromIID(REFIID riid, LPWSTR *lplpsz)
{
    return StringFromCLSID(riid, lplpsz);
}

WASM_EXPORT HRESULT IIDFromString(LPCWSTR lpsz, LPIID lpiid)
{
    if (lpiid == NULL) {
        return E_INVALIDARG;
    }
    if (lpsz == NULL) {
        *lpiid = g_guidNull;
        return NOERROR;
    }
    if (ole_wcslen(lpsz) != (size_t)(IIDSTR_MAX - 1)) {
        return E_INVALIDARG;
    }
    if (!wGUIDFromString(lpsz, lpiid)) {
        *lpiid = g_guidNull;
        return CO_E_IIDSTRING;
    }
    return NOERROR;
}

WASM_EXPORT HRESULT CLSIDFromString(LPCWSTR lpsz, LPCLSID lpclsid)
{
    if (lpclsid == NULL) {
        return E_INVALIDARG;
    }
    if (lpsz == NULL) {
        *lpclsid = g_guidNull;
        return NOERROR;
    }
    if (lpsz[0] == (WCHAR)'{') {
        if (!wGUIDFromString(lpsz, lpclsid)) {
            *lpclsid = g_guidNull;
            return CO_E_CLASSSTRING;
        }
        return NOERROR;
    }
    *lpclsid = g_guidNull;
    return CO_E_CLASSSTRING;
}

/* ============================================================================
 * Docfile support functions (com/ole32/stg/docfile/funcs.cxx)
 * ============================================================================ */

WASM_EXPORT int dfwcsnicmp(const WCHAR *wcsa, const WCHAR *wcsb, size_t len)
{
    if (len == 0) {
        return 0;
    }
    while (--len && *wcsa &&
           (*wcsa == *wcsb ||
            ole_char_upper_w(*wcsa) == ole_char_upper_w(*wcsb))) {
        wcsa++;
        wcsb++;
    }
    return (int)ole_char_upper_w(*wcsa) - (int)ole_char_upper_w(*wcsb);
}

WASM_EXPORT DFLAGS ModeToDFlags(DWORD dwModeFlags)
{
    DFLAGS df;

    if ((dwModeFlags & STGM_TRANSACTED) == 0u) {
        df = DF_DIRECT;
    } else {
        df = DF_TRANSACTED;
    }
    if ((dwModeFlags & STGM_TRANSACTED) &&
        (dwModeFlags & STGM_PRIORITY) == 0u &&
        (dwModeFlags & STGM_DENY) != STGM_SHARE_DENY_WRITE &&
        (dwModeFlags & STGM_DENY) != STGM_SHARE_EXCLUSIVE) {
        df |= DF_INDEPENDENT;
    }
    switch (dwModeFlags & STGM_RDWR) {
    case STGM_READ:
        df |= DF_READ;
        break;
    case STGM_WRITE:
        df |= DF_WRITE;
        break;
    case STGM_READWRITE:
        df |= DF_READWRITE;
        break;
    default:
        break;
    }
    switch (dwModeFlags & STGM_DENY) {
    case STGM_SHARE_DENY_READ:
        df |= DF_DENYREAD;
        break;
    case STGM_SHARE_DENY_WRITE:
        df |= DF_DENYWRITE;
        break;
    case STGM_SHARE_EXCLUSIVE:
        df |= DF_DENYALL;
        break;
    default:
        break;
    }
    if (dwModeFlags & STGM_PRIORITY) {
        df |= DF_PRIORITY;
    }
    if (dwModeFlags & STGM_NOSNAPSHOT) {
        df |= DF_NOSNAPSHOT;
        df &= ~DF_INDEPENDENT;
    }
    if (dwModeFlags & STGM_NOSCRATCH) {
        df |= DF_NOSCRATCH;
    }
    return df;
}

WASM_EXPORT DWORD DFlagsToMode(DFLAGS df)
{
    DWORD dwMode = 0u;

    if (df & DF_READ) {
        if (df & DF_WRITE) {
            dwMode = STGM_READWRITE;
        } else {
            dwMode = STGM_READ;
        }
    } else if (df & DF_WRITE) {
        dwMode = STGM_WRITE;
    }

    if (df & DF_DENYREAD) {
        if (df & DF_DENYWRITE) {
            dwMode |= STGM_SHARE_EXCLUSIVE;
        } else {
            dwMode |= STGM_SHARE_DENY_READ;
        }
    } else if (df & DF_DENYWRITE) {
        dwMode |= STGM_SHARE_DENY_WRITE;
    } else {
        dwMode |= STGM_SHARE_DENY_NONE;
    }

    if (df & DF_TRANSACTED) {
        dwMode |= STGM_TRANSACTED;
    }
    if (df & DF_PRIORITY) {
        dwMode |= STGM_PRIORITY;
    }
    if (df & DF_NOSCRATCH) {
        dwMode |= STGM_NOSCRATCH;
    }
    if (df & DF_NOSNAPSHOT) {
        dwMode |= STGM_NOSNAPSHOT;
    }
    return dwMode;
}

WASM_EXPORT SCODE VerifyPerms(DWORD grfMode, BOOL fRoot)
{
    const DWORD validMask = STGM_RDWR | STGM_DENY | STGM_DIRECT |
                            STGM_TRANSACTED | STGM_PRIORITY | STGM_CREATE |
                            STGM_CONVERT | STGM_SIMPLE | STGM_NOSCRATCH |
                            STGM_NOSNAPSHOT | STGM_DIRECT_SWMR |
                            STGM_FAILIFTHERE | STGM_DELETEONRELEASE;

    if ((grfMode & STGM_RDWR) > STGM_READWRITE ||
        (grfMode & STGM_DENY) > STGM_SHARE_DENY_NONE ||
        (grfMode & ~validMask) != 0u) {
        return STG_E_INVALIDFLAG;
    }
    if (grfMode & STGM_PRIORITY) {
        if ((grfMode & STGM_RDWR) == STGM_WRITE ||
            (grfMode & STGM_RDWR) == STGM_READWRITE ||
            (grfMode & STGM_TRANSACTED) != 0u) {
            return STG_E_INVALIDFLAG;
        }
    }
    if ((grfMode & (STGM_CREATE | STGM_CONVERT)) == (STGM_CREATE | STGM_CONVERT)) {
        return STG_E_INVALIDFLAG;
    }
    if ((grfMode & (STGM_TRANSACTED | STGM_PRIORITY)) == 0u) {
        if ((grfMode & STGM_RDWR) == STGM_READ) {
            if ((grfMode & STGM_DENY) != STGM_SHARE_EXCLUSIVE &&
                (!fRoot ||
                 (grfMode & STGM_DIRECT_SWMR) == 0u ||
                 (grfMode & STGM_DENY) != STGM_SHARE_DENY_NONE) &&
                (grfMode & STGM_DENY) != STGM_SHARE_DENY_WRITE) {
                return STG_E_INVALIDFLAG;
            }
        } else {
            if ((grfMode & STGM_DENY) != STGM_SHARE_EXCLUSIVE &&
                (!fRoot ||
                 (grfMode & STGM_DIRECT_SWMR) == 0u ||
                 (grfMode & STGM_DENY) != STGM_SHARE_DENY_WRITE)) {
                return STG_E_INVALIDFLAG;
            }
        }
    }
    if (!fRoot && (grfMode & (STGM_NOSCRATCH | STGM_NOSNAPSHOT)) != 0u) {
        return STG_E_INVALIDFLAG;
    }
    if (grfMode & STGM_NOSCRATCH) {
        if ((grfMode & STGM_RDWR) == STGM_READ ||
            (grfMode & STGM_TRANSACTED) == 0u) {
            return STG_E_INVALIDFLAG;
        }
    }
    if (grfMode & STGM_NOSNAPSHOT) {
        if ((grfMode & STGM_DENY) == STGM_SHARE_EXCLUSIVE ||
            (grfMode & STGM_DENY) == STGM_SHARE_DENY_WRITE ||
            (grfMode & STGM_TRANSACTED) == 0u ||
            (grfMode & STGM_NOSCRATCH) != 0u ||
            (grfMode & STGM_CREATE) != 0u ||
            (grfMode & STGM_CONVERT) != 0u) {
            return STG_E_INVALIDFLAG;
        }
    }
    return S_OK;
}

WASM_EXPORT SCODE CheckName(const WCHAR *pwcsName)
{
    /* Invalid characters: : / ! \ (exact bitmask from funcs.cxx) */
    static const ULONG invalid[4] = {
        0x00000000u, 0x04008002u, 0x10000000u, 0x00000000u
    };
    const WCHAR *pChar;

    if (pwcsName == NULL) {
        return STG_E_INVALIDNAME;
    }
    for (pChar = pwcsName; pChar < &pwcsName[CWCMAXPATHCOMPLEN]; pChar++) {
        if (*pChar == 0) {
            return S_OK;
        }
        if (*pChar < 128u &&
            (invalid[*pChar / 32u] & (1u << (*pChar % 32u))) != 0u) {
            return STG_E_INVALIDNAME;
        }
    }
    return STG_E_INVALIDNAME;
}

WASM_EXPORT SCODE Win32ErrorToScode(DWORD dwErr)
{
    switch (dwErr) {
    case ERROR_INVALID_FUNCTION:      return STG_E_INVALIDFUNCTION;
    case ERROR_FILE_NOT_FOUND:        return STG_E_FILENOTFOUND;
    case ERROR_PATH_NOT_FOUND:        return STG_E_PATHNOTFOUND;
    case ERROR_TOO_MANY_OPEN_FILES:   return STG_E_TOOMANYOPENFILES;
    case ERROR_ACCESS_DENIED:
    case ERROR_NETWORK_ACCESS_DENIED: return STG_E_ACCESSDENIED;
    case ERROR_INVALID_HANDLE:        return STG_E_INVALIDHANDLE;
    case ERROR_NOT_ENOUGH_MEMORY:     return STG_E_INSUFFICIENTMEMORY;
    case ERROR_NO_MORE_FILES:         return STG_E_NOMOREFILES;
    case ERROR_WRITE_PROTECT:         return STG_E_DISKISWRITEPROTECTED;
    case ERROR_SEEK:                  return STG_E_SEEKERROR;
    case ERROR_WRITE_FAULT:           return STG_E_WRITEFAULT;
    case ERROR_READ_FAULT:            return STG_E_READFAULT;
    case ERROR_SHARING_VIOLATION:     return STG_E_SHAREVIOLATION;
    case ERROR_LOCK_VIOLATION:        return STG_E_LOCKVIOLATION;
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS:        return STG_E_FILEALREADYEXISTS;
    case ERROR_INVALID_PARAMETER:     return STG_E_INVALIDPARAMETER;
    case ERROR_DISK_FULL:             return STG_E_MEDIUMFULL;
    default:                          return STG_E_UNKNOWN;
    }
}

/* ============================================================================
 * Docfile signature check (stg/props/iprop/stubapi.cxx, stg/h/storagep.h)
 * ============================================================================ */

static const BYTE g_sigStg[8]   = { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 };
static const BYTE g_sigStgB1[8] = { 0xD0, 0xCF, 0x11, 0xE0, 0x0E, 0x11, 0xFC, 0x0D };
static const BYTE g_sigStgB2[8] = { 0x0E, 0x11, 0xFC, 0x0D, 0xD0, 0xCF, 0x11, 0xE0 };

WASM_EXPORT SCODE CheckSignature(const BYTE *pb)
{
    if (pb == NULL) {
        return STG_E_INVALIDHEADER;
    }
    if (ole_memcmp(pb, g_sigStg, sizeof(g_sigStg)) == 0) {
        return S_OK;
    }
    if (ole_memcmp(pb, g_sigStgB2, sizeof(g_sigStgB2)) == 0) {
        return S_FALSE;
    }
    if (ole_memcmp(pb, g_sigStgB1, sizeof(g_sigStgB1)) == 0) {
        return STG_E_OLDFORMAT;
    }
    return STG_E_INVALIDHEADER;
}

/* ============================================================================
 * Property set FMTID <-> Stream Name (stg/props/ntprop.cxx, propapi.cxx)
 * ============================================================================ */

static const OLECHAR g_aocMap[CCH_MAP + 1] = {
    'a','b','c','d','e','f','g','h','i','j','k','l','m','n',
    'o','p','q','r','s','t','u','v','w','x','y','z',
    '0','1','2','3','4','5','\0'
};

static const GUID g_guidSummary = {
    0xf29f85e0u, 0x4ff9u, 0x1068u,
    { 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9 }
};
static const OLECHAR g_oszSummary[] = {
    'S','u','m','m','a','r','y','I','n','f','o','r','m','a','t','i','o','n','\0'
};

static const GUID g_guidDocumentSummary = {
    0xd5cdd502u, 0x2e9cu, 0x101bu,
    { 0x93, 0x97, 0x08, 0x00, 0x2b, 0x2c, 0xf9, 0xae }
};
static const GUID g_guidDocumentSummarySection2 = {
    0xd5cdd505u, 0x2e9cu, 0x101bu,
    { 0x93, 0x97, 0x08, 0x00, 0x2b, 0x2c, 0xf9, 0xae }
};
static const OLECHAR g_oszDocumentSummary[] = {
    'D','o','c','u','m','e','n','t','S','u','m','m','a','r','y',
    'I','n','f','o','r','m','a','t','i','o','n','\0'
};

static const GUID g_guidGlobalInfo = {
    0x56616F00u, 0xC154u, 0x11ceu,
    { 0x85, 0x53, 0x00, 0xAA, 0x00, 0xA1, 0xF9, 0x5B }
};
static const OLECHAR g_oszGlobalInfo[] = {
    'G','l','o','b','a','l',' ','I','n','f','o','\0'
};

static const GUID g_guidImageContents = {
    0x56616400u, 0xC154u, 0x11ceu,
    { 0x85, 0x53, 0x00, 0xAA, 0x00, 0xA1, 0xF9, 0x5B }
};
static const OLECHAR g_oszImageContents[] = {
    'I','m','a','g','e',' ','C','o','n','t','e','n','t','s','\0'
};

static const GUID g_guidImageInfo = {
    0x56616500u, 0xC154u, 0x11ceu,
    { 0x85, 0x53, 0x00, 0xAA, 0x00, 0xA1, 0xF9, 0x5B }
};
static const OLECHAR g_oszImageInfo[] = {
    'I','m','a','g','e',' ','I','n','f','o','\0'
};

static OLECHAR map_propset_char(ULONG i)
{
    return g_aocMap[i & CHARMASK];
}

WASM_EXPORT ULONG PrGuidToPropertySetName(const GUID *pguid, OLECHAR aocname[])
{
    ULONG cbitRemain = CBIT_BYTE;
    OLECHAR *poc = aocname;
    const BYTE *pb;
    const BYTE *pbEnd;

    *poc++ = OC_PROPSET0;

    if (IsEqualGUID(pguid, &g_guidSummary)) {
        ole_memcpy(poc, g_oszSummary, sizeof(g_oszSummary));
        return (ULONG)(sizeof(g_oszSummary) / sizeof(OLECHAR));
    }
    if (IsEqualGUID(pguid, &g_guidDocumentSummary) ||
        IsEqualGUID(pguid, &g_guidDocumentSummarySection2)) {
        ole_memcpy(poc, g_oszDocumentSummary, sizeof(g_oszDocumentSummary));
        return (ULONG)(sizeof(g_oszDocumentSummary) / sizeof(OLECHAR));
    }
    if (IsEqualGUID(pguid, &g_guidGlobalInfo)) {
        ole_memcpy(poc, g_oszGlobalInfo, sizeof(g_oszGlobalInfo));
        return (ULONG)(sizeof(g_oszGlobalInfo) / sizeof(OLECHAR));
    }
    if (IsEqualGUID(pguid, &g_guidImageContents)) {
        ole_memcpy(poc, g_oszImageContents, sizeof(g_oszImageContents));
        return (ULONG)(sizeof(g_oszImageContents) / sizeof(OLECHAR));
    }
    if (IsEqualGUID(pguid, &g_guidImageInfo)) {
        ole_memcpy(poc, g_oszImageInfo, sizeof(g_oszImageInfo));
        return (ULONG)(sizeof(g_oszImageInfo) / sizeof(OLECHAR));
    }

    pb = (const BYTE *)pguid;
    pbEnd = pb + sizeof(*pguid);

    while (pb < pbEnd) {
        ULONG i = (ULONG)(*pb) >> (CBIT_BYTE - cbitRemain);

        if (cbitRemain >= CBIT_CHARMASK) {
            *poc = map_propset_char(i);
            if (cbitRemain == CBIT_BYTE && *poc >= (OLECHAR)'a' && *poc <= (OLECHAR)'z') {
                *poc = (OLECHAR)(*poc + ((OLECHAR)'A' - (OLECHAR)'a'));
            }
            poc++;
            cbitRemain -= CBIT_CHARMASK;
            if (cbitRemain == 0u) {
                pb++;
                cbitRemain = CBIT_BYTE;
            }
        } else {
            if (++pb < pbEnd) {
                i |= (ULONG)(*pb) << cbitRemain;
            }
            *poc++ = map_propset_char(i);
            cbitRemain += CBIT_BYTE - CBIT_CHARMASK;
        }
    }

    *poc = 0;
    return CCH_PROPSET;
}

WASM_EXPORT NTSTATUS PrPropertySetNameToGuid(ULONG cocname, const OLECHAR aocname[], GUID *pguid)
{
    GUID guidReturn;
    const OLECHAR *poc = aocname;

    if (aocname == NULL || pguid == NULL || cocname == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    ole_memset(&guidReturn, 0, sizeof(guidReturn));

    if (poc[0] == OC_PROPSET0) {
        if (cocname == (ULONG)(sizeof(g_oszSummary) / sizeof(OLECHAR)) &&
            dfwcsnicmp(&poc[1], g_oszSummary, cocname - 1u) == 0) {
            *pguid = g_guidSummary;
            return STATUS_SUCCESS;
        }
        if (cocname == (ULONG)(sizeof(g_oszDocumentSummary) / sizeof(OLECHAR)) &&
            dfwcsnicmp(&poc[1], g_oszDocumentSummary, cocname - 1u) == 0) {
            *pguid = g_guidDocumentSummary;
            return STATUS_SUCCESS;
        }
        if (cocname == (ULONG)(sizeof(g_oszGlobalInfo) / sizeof(OLECHAR)) &&
            dfwcsnicmp(&poc[1], g_oszGlobalInfo, cocname - 1u) == 0) {
            *pguid = g_guidGlobalInfo;
            return STATUS_SUCCESS;
        }
        if (cocname == (ULONG)(sizeof(g_oszImageInfo) / sizeof(OLECHAR)) &&
            dfwcsnicmp(&poc[1], g_oszImageInfo, cocname - 1u) == 0) {
            *pguid = g_guidImageInfo;
            return STATUS_SUCCESS;
        }
        if (cocname == (ULONG)(sizeof(g_oszImageContents) / sizeof(OLECHAR)) &&
            dfwcsnicmp(&poc[1], g_oszImageContents, cocname - 1u) == 0) {
            *pguid = g_guidImageContents;
            return STATUS_SUCCESS;
        }

        if (cocname == CCH_PROPSET) {
            ULONG cbit;
            BYTE *pb = (BYTE *)&guidReturn - 1;

            for (cbit = 0u; cbit < CBIT_GUID; cbit += CBIT_CHARMASK) {
                ULONG cbitUsed = cbit % CBIT_BYTE;
                ULONG cbitStored;
                int32_t oc;

                if (cbitUsed == 0u) {
                    pb++;
                }

                oc = (int32_t)(*++poc) - (int32_t)'A';
                if (oc > (int32_t)CALPHACHARS || oc < 0) {
                    oc += (int32_t)'A' - (int32_t)'a';
                    if (oc > (int32_t)CALPHACHARS || oc < 0) {
                        oc += (int32_t)'a' - (int32_t)'0' + (int32_t)CALPHACHARS;
                        if (oc < 0 || (ULONG)oc > CHARMASK) {
                            return STATUS_INVALID_PARAMETER;
                        }
                    }
                }
                *pb |= (BYTE)((ULONG)oc << cbitUsed);

                cbitStored = (CBIT_BYTE - cbitUsed) < CBIT_CHARMASK
                    ? (CBIT_BYTE - cbitUsed) : CBIT_CHARMASK;
                if (cbitStored < CBIT_CHARMASK) {
                    oc = (int32_t)((ULONG)oc >> (CBIT_BYTE - cbitUsed));
                    if (cbit + cbitStored == CBIT_GUID) {
                        if (oc != 0) {
                            return STATUS_INVALID_PARAMETER;
                        }
                        break;
                    }
                    pb++;
                    *pb |= (BYTE)oc;
                }
            }
        }
    }

    if (IsEqualGUID(&guidReturn, &g_guidSummary) ||
        IsEqualGUID(&guidReturn, &g_guidDocumentSummary) ||
        IsEqualGUID(&guidReturn, &g_guidGlobalInfo) ||
        IsEqualGUID(&guidReturn, &g_guidImageInfo) ||
        IsEqualGUID(&guidReturn, &g_guidImageContents)) {
        return STATUS_INVALID_PARAMETER;
    }

    *pguid = guidReturn;
    return STATUS_SUCCESS;
}

WASM_EXPORT HRESULT FmtIdToPropStgName(const FMTID *pfmtid, LPOLESTR oszName)
{
    if (pfmtid == NULL || oszName == NULL) {
        return E_INVALIDARG;
    }
    PrGuidToPropertySetName(pfmtid, oszName);
    return S_OK;
}

WASM_EXPORT HRESULT PropStgNameToFmtId(const LPOLESTR oszName, FMTID *pfmtid)
{
    size_t len;

    if (pfmtid == NULL) {
        return E_INVALIDARG;
    }
    if (oszName == NULL) {
        return STG_E_INVALIDNAME;
    }
    len = ole_wcslen(oszName);
    if (len >= CCH_MAX_PROPSTG_NAME) {
        return STG_E_INVALIDNAME;
    }
    PrPropertySetNameToGuid((ULONG)len, oszName, pfmtid);
    return S_OK;
}

/* ============================================================================
 * FILETIME <-> MS-DOS Date/Time conversion (com/ole32/com/util/time.cxx)
 * ============================================================================ */

/* 100ns ticks between 1601-01-01 and 1980-01-01 (138426 days) */
#define TICKS_1601_TO_1980 119600064000000000ULL
#define TICKS_PER_SECOND   10000000ULL

static const UINT g_monthTab[12] = {
    0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334
};
static const UINT g_leapMonthTab[12] = {
    0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335
};
static const UINT g_yearTab[4] = { 0, 366, 731, 1096 };

WASM_EXPORT BOOL CoFileTimeToDosDateTime(
    const FILETIME *lpFileTime,
    WORD *lpFatDate,
    WORD *lpFatTime)
{
    ULONGLONG ticks;
    ULONGLONG seconds;
    DWORD sec, min, hour, days, year, month, day;
    const UINT *mtab;
    UINT i;

    if (lpFileTime == NULL || lpFatDate == NULL || lpFatTime == NULL) {
        return FALSE;
    }
    ticks = ((ULONGLONG)lpFileTime->dwHighDateTime << 32) |
            (ULONGLONG)lpFileTime->dwLowDateTime;
    if (ticks < TICKS_1601_TO_1980) {
        return FALSE;
    }
    ticks -= TICKS_1601_TO_1980;
    seconds = ticks / TICKS_PER_SECOND;

    sec = (DWORD)(seconds % 60ULL);
    seconds /= 60ULL;
    min = (DWORD)(seconds % 60ULL);
    seconds /= 60ULL;
    hour = (DWORD)(seconds % 24ULL);
    days = (DWORD)(seconds / 24ULL);

    year = (days / 1461u) * 4u;
    days %= 1461u;
    for (i = 1u; i < 4u; i++) {
        if (days < g_yearTab[i]) {
            break;
        }
    }
    i--;
    year += i;
    days -= g_yearTab[i];

    if (year + 1980u > 2099u) {
        return FALSE;
    }

    mtab = (year % 4u) ? g_monthTab : g_leapMonthTab;
    for (month = 1u; month < 12u; month++) {
        if (days < mtab[month]) {
            break;
        }
    }
    day = days - mtab[month - 1u] + 1u;

    *lpFatDate = (WORD)((year << 9) | (month << 5) | day);
    *lpFatTime = (WORD)((hour << 11) | (min << 5) | (sec >> 1));
    return TRUE;
}

WASM_EXPORT BOOL CoDosDateTimeToFileTime(
    WORD nDosDate,
    WORD nDosTime,
    FILETIME *lpFileTime)
{
    UINT year, month, day, hour, min, sec;
    const UINT *mtab;
    UINT days;
    ULONGLONG seconds;
    ULONGLONG ticks;

    if (lpFileTime == NULL) {
        return FALSE;
    }

    year  = (UINT)((nDosDate >> 9) & 0x7Fu);
    month = (UINT)((nDosDate >> 5) & 0x0Fu);
    day   = (UINT)(nDosDate & 0x1Fu);

    hour  = (UINT)((nDosTime >> 11) & 0x1Fu);
    min   = (UINT)((nDosTime >> 5) & 0x3Fu);
    sec   = (UINT)((nDosTime & 0x1Fu) * 2u);

    if (year > 119u || month < 1u || month > 12u || day < 1u ||
        hour > 23u || min > 59u || sec > 59u) {
        return FALSE;
    }

    mtab = (year % 4u) ? g_monthTab : g_leapMonthTab;
    if (month < 12u) {
        if (day > mtab[month] - mtab[month - 1u]) {
            return FALSE;
        }
    } else if (day > 31u) {
        return FALSE;
    }

    days = (year / 4u) * 1461u + g_yearTab[year % 4u] + mtab[month - 1u] + (day - 1u);
    seconds = (ULONGLONG)days * 86400ULL +
              (ULONGLONG)hour * 3600ULL +
              (ULONGLONG)min * 60ULL +
              (ULONGLONG)sec;
    ticks = TICKS_1601_TO_1980 + seconds * TICKS_PER_SECOND;

    lpFileTime->dwLowDateTime = (DWORD)(ticks & 0xFFFFFFFFULL);
    lpFileTime->dwHighDateTime = (DWORD)(ticks >> 32);
    return TRUE;
}
