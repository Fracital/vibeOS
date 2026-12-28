/*
 * NT 5.1 (Windows XP) comctl32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/comctl32/v5/mem.c:
 *       Alloc, ReAlloc, Free, GetSize
 *   - shell/comctl32/v5/da.c:
 *       DSA_Create, DSA_Destroy, DSA_EnumCallback, DSA_DestroyCallback,
 *       DSA_GetItem, DSA_GetItemPtr, DSA_SetItem, DSA_InsertItem,
 *       DSA_DeleteItem, DSA_DeleteAllItems,
 *       DPA_Create, DPA_CreateEx, DPA_Destroy, DPA_Clone, DPA_GetPtr,
 *       DPA_GetPtrIndex, DPA_Grow, DPA_SetPtr, DPA_InsertPtr,
 *       DPA_DeletePtr, DPA_DeleteAllPtrs, DPA_EnumCallback,
 *       DPA_DestroyCallback, DPA_Merge, DPA_Sort (DPA_MergeSort),
 *       DPA_Search, Str_GetPtrA, Str_SetPtrA, Str_GetPtrW, Str_SetPtrW
 *   - shell/comctl32/v5/strings.c:
 *       ChrCmpA, ChrCmpW, ChrCmpIA, ChrCmpIW, StrChrA, StrChrW,
 *       StrChrIA, StrChrIW, StrRChrA, StrRChrW, StrRChrIA, StrRChrIW,
 *       StrCSpnA, StrCSpnW, StrCSpnIA, StrCSpnIW, StrCmpNA, StrCmpNW,
 *       StrCmpNIA, StrCmpNIW, IntlStrEqWorkerA, IntlStrEqWorkerW,
 *       StrStrA, StrStrW, StrStrIA, StrStrIW, StrRStrIA, StrRStrIW
 *   - shell/comctl32/v5/cutils.c:
 *       StrToIntA, StrToIntW, DllGetVersion (via ccver.h)
 *   - shell/comctl32/v5/commctrl.c:
 *       InitMUILanguage, GetMUILanguage, InitCommonControls,
 *       InitCommonControlsEx
 *
 * Export names verified against shell/comctl32/v5/comctl32.src.
 * Version constants verified against shell/comctl32/v5/ccver.h and
 * public/sdk/inc/ntverp.h (5.82.2600.1106).
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef char      CHAR;
typedef uint16_t  WORD;
typedef uint16_t  WCHAR;
typedef uint16_t  LANGID;
typedef uint32_t  DWORD;
typedef uint32_t  UINT;
typedef uint32_t  ULONG;
typedef int32_t   LONG;
typedef int32_t   HRESULT;
typedef uintptr_t DWORD_PTR;
typedef intptr_t  INT_PTR;
typedef intptr_t  LPARAM;
typedef void *    HANDLE;
typedef void *    LPVOID;
typedef char *    LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *   LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define NO_ERROR                0
#define S_OK                    ((HRESULT)0x00000000)
#define E_INVALIDARG            ((HRESULT)0x80070057)

#define LOBYTE(w)               ((BYTE)((DWORD_PTR)(w) & 0xffu))
#define HIBYTE(w)               ((BYTE)((((DWORD_PTR)(w)) >> 8) & 0xffu))
#define MAKELANGID(p, s)        ((LANGID)((((WORD)(s)) << 10) | (WORD)(p)))
#define LANG_NEUTRAL            0x00u
#define SUBLANG_NEUTRAL         0x00u

/* ---- DPA / DSA flags (commctrl.h) ---- */

#define DPAS_SORTED             0x0001u
#define DPAS_INSERTBEFORE       0x0002u
#define DPAS_INSERTAFTER        0x0004u

#define DPAM_SORTED             0x0001u
#define DPAM_NORMAL             0x0001u
#define DPAM_UNION              0x0002u
#define DPAM_INTERSECT          0x0004u

#define DPAMM_MERGE             1u
#define DPAMM_DELETE            2u
#define DPAMM_INSERT            3u

/* ---- Version info (ccver.h, ntverp.h, shlwapi.h) ---- */

#define VER_PRODUCTBUILD        2600u
#define VER_PRODUCTBUILD_QFE    1106u
#define DLLVER_PLATFORM_NT      0x00000002u
#define DLLVER_MAJOR_CC         5u
#define DLLVER_MINOR_CC         82u

typedef struct {
    DWORD cbSize;
    DWORD dwMajorVersion;
    DWORD dwMinorVersion;
    DWORD dwBuildNumber;
    DWORD dwPlatformID;
} DLLVERSIONINFO;

typedef struct {
    DLLVERSIONINFO info1;
    DWORD dwFlags;
    uint64_t ullVersion;
} DLLVERSIONINFO2;

typedef struct {
    DWORD dwSize;
    DWORD dwICC;
} INITCOMMONCONTROLSEX;

/* ---- Callback typedefs ---- */

typedef int (*PFNDSAENUMCALLBACK)(void *p, void *pData);
typedef int (*PFNDPAENUMCALLBACK)(void *p, void *pData);
typedef int (*PFNDPACOMPARE)(void *p1, void *p2, LPARAM lParam);
typedef void *(*PFNDPAMERGE)(UINT uMsg, void *pvDest, void *pvSrc, LPARAM lParam);

/* ---- Freestanding memory helpers ---- */

static void cc_zero(void *dst, uint32_t n)
{
    BYTE *d = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static void cc_memmove(void *dst, const void *src, uint32_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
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

static int cc_strlenA(LPCSTR s)
{
    int len = 0;
    if (!s) {
        return 0;
    }
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

static int cc_strlenW(LPCWSTR s)
{
    int len = 0;
    if (!s) {
        return 0;
    }
    while (s[len] != 0) {
        len++;
    }
    return len;
}

static char cc_ascii_lowerA(char ch)
{
    return (ch >= 'A' && ch <= 'Z') ? (char)(ch - 'A' + 'a') : ch;
}

static WCHAR cc_ascii_lowerW(WCHAR ch)
{
    return (ch >= 'A' && ch <= 'Z') ? (WCHAR)(ch - 'A' + 'a') : ch;
}

static int cc_cmp_byteA(char c1, char c2)
{
    unsigned char u1 = (unsigned char)c1;
    unsigned char u2 = (unsigned char)c2;
    if (u1 < u2) return -1;
    if (u1 > u2) return 1;
    return 0;
}

static int cc_cmp_charW(WCHAR c1, WCHAR c2)
{
    if (c1 < c2) return -1;
    if (c1 > c2) return 1;
    return 0;
}

/* ============================================================================
 * 1. Memory management (shell/comctl32/v5/mem.c)
 *    Standalone linear-memory block allocator replacing LocalAlloc/LocalFree.
 * ============================================================================ */

#define CC_HEAP_SIZE (256u * 1024u)
#define CC_ALIGN     8u
#define CC_MAGIC     0xC032BEEFu

typedef struct CCBlockHeader {
    uint32_t magic;
    uint32_t size;   /* usable payload size in bytes, aligned to CC_ALIGN */
    uint32_t used;   /* 1 = allocated, 0 = free */
    uint32_t pad;
} CCBlockHeader;

static uint8_t  g_heap[CC_HEAP_SIZE];
static uint32_t g_heap_inited = 0;

static uint32_t cc_align_up(uint32_t n)
{
    if (n == 0) {
        n = CC_ALIGN;
    }
    return (n + (CC_ALIGN - 1u)) & ~(CC_ALIGN - 1u);
}

static void cc_heap_init(void)
{
    if (!g_heap_inited) {
        CCBlockHeader *hdr = (CCBlockHeader *)g_heap;
        hdr->magic = CC_MAGIC;
        hdr->size = CC_HEAP_SIZE - (uint32_t)sizeof(CCBlockHeader);
        hdr->used = 0;
        hdr->pad = 0;
        g_heap_inited = 1;
    }
}

static void cc_heap_coalesce(void)
{
    uint32_t off = 0;
    while (off + (uint32_t)sizeof(CCBlockHeader) <= CC_HEAP_SIZE) {
        CCBlockHeader *hdr = (CCBlockHeader *)(g_heap + off);
        uint32_t next_off;
        if (hdr->magic != CC_MAGIC) {
            break;
        }
        next_off = off + (uint32_t)sizeof(CCBlockHeader) + hdr->size;
        if (!hdr->used && next_off + (uint32_t)sizeof(CCBlockHeader) <= CC_HEAP_SIZE) {
            CCBlockHeader *next = (CCBlockHeader *)(g_heap + next_off);
            if (next->magic == CC_MAGIC && !next->used) {
                hdr->size += (uint32_t)sizeof(CCBlockHeader) + next->size;
                next->magic = 0;
                continue;
            }
        }
        if (next_off <= off) {
            break;
        }
        off = next_off;
    }
}

WASM_EXPORT void *Alloc(long cb)
{
    uint32_t need;
    uint32_t off = 0;

    if (cb < 0) {
        return NULL;
    }
    cc_heap_init();
    need = cc_align_up((uint32_t)cb);

    while (off + (uint32_t)sizeof(CCBlockHeader) <= CC_HEAP_SIZE) {
        CCBlockHeader *hdr = (CCBlockHeader *)(g_heap + off);
        if (hdr->magic != CC_MAGIC) {
            break;
        }
        if (!hdr->used && hdr->size >= need) {
            uint32_t remain = hdr->size - need;
            if (remain >= (uint32_t)sizeof(CCBlockHeader) + CC_ALIGN) {
                CCBlockHeader *split = (CCBlockHeader *)(
                    g_heap + off + (uint32_t)sizeof(CCBlockHeader) + need);
                split->magic = CC_MAGIC;
                split->size = remain - (uint32_t)sizeof(CCBlockHeader);
                split->used = 0;
                split->pad = 0;
                hdr->size = need;
            }
            hdr->used = 1;
            {
                void *payload = (void *)(g_heap + off + (uint32_t)sizeof(CCBlockHeader));
                cc_zero(payload, hdr->size);
                return payload;
            }
        }
        off += (uint32_t)sizeof(CCBlockHeader) + hdr->size;
    }
    return NULL;
}

WASM_EXPORT DWORD_PTR GetSize(void *pb)
{
    CCBlockHeader *hdr;
    uintptr_t base = (uintptr_t)g_heap;
    uintptr_t ptr = (uintptr_t)pb;

    if (!pb || !g_heap_inited) {
        return 0;
    }
    if (ptr < base + sizeof(CCBlockHeader) || ptr >= base + CC_HEAP_SIZE) {
        return 0;
    }
    hdr = (CCBlockHeader *)(ptr - sizeof(CCBlockHeader));
    if (hdr->magic != CC_MAGIC || !hdr->used) {
        return 0;
    }
    return (DWORD_PTR)hdr->size;
}

WASM_EXPORT BOOL Free(void *pb)
{
    CCBlockHeader *hdr;
    uintptr_t base = (uintptr_t)g_heap;
    uintptr_t ptr = (uintptr_t)pb;

    if (!pb || !g_heap_inited) {
        return FALSE;
    }
    if (ptr < base + sizeof(CCBlockHeader) || ptr >= base + CC_HEAP_SIZE) {
        return FALSE;
    }
    hdr = (CCBlockHeader *)(ptr - sizeof(CCBlockHeader));
    if (hdr->magic != CC_MAGIC || !hdr->used) {
        return FALSE;
    }
    hdr->used = 0;
    cc_heap_coalesce();
    return TRUE;
}

WASM_EXPORT void *ReAlloc(void *pb, long cb)
{
    uint32_t old_size;
    uint32_t new_size;
    void *nb;

    if (pb == NULL) {
        return Alloc(cb);
    }
    if (cb < 0) {
        return NULL;
    }
    old_size = (uint32_t)GetSize(pb);
    if (old_size == 0) {
        return NULL;
    }
    new_size = cc_align_up((uint32_t)cb);
    if (new_size <= old_size) {
        if (new_size < old_size) {
            cc_zero((BYTE *)pb + new_size, old_size - new_size);
        }
        return pb;
    }
    nb = Alloc(cb);
    if (!nb) {
        return NULL;
    }
    cc_memmove(nb, pb, old_size);
    Free(pb);
    return nb;
}

/* ============================================================================
 * 2. Dynamic Structure Array (shell/comctl32/v5/da.c)
 * ============================================================================ */

typedef struct _DSA {
    int   cItem;      /* # of elements in dsa */
    void *aItem;      /* memory for elements */
    int   cItemAlloc; /* # items which fit in aItem */
    int   cbItem;     /* size of each item */
    int   cItemGrow;  /* # items to grow cItemAlloc by */
} DSA, *HDSA;

#define DSA_PITEM(pdsa, index) \
    ((void *)(((BYTE *)(pdsa)->aItem) + ((index) * (pdsa)->cbItem)))

WASM_EXPORT HDSA DSA_Create(int cbItem, int cItemGrow)
{
    HDSA pdsa;

    if (cbItem <= 0) {
        return NULL;
    }
    pdsa = (HDSA)Alloc((long)sizeof(DSA));
    if (pdsa) {
        pdsa->cbItem = cbItem;
        pdsa->cItemGrow = (cItemGrow <= 0 ? 1 : cItemGrow);
    }
    return pdsa;
}

WASM_EXPORT BOOL DSA_Destroy(HDSA pdsa)
{
    if (pdsa == NULL) {
        return TRUE;
    }
    if (pdsa->aItem && !Free(pdsa->aItem)) {
        return FALSE;
    }
    return Free(pdsa);
}

WASM_EXPORT void *DSA_GetItemPtr(HDSA pdsa, int index)
{
    if (!pdsa || index < 0 || index >= pdsa->cItem) {
        return NULL;
    }
    return DSA_PITEM(pdsa, index);
}

WASM_EXPORT void DSA_EnumCallback(HDSA pdsa, PFNDSAENUMCALLBACK pfnCB, LPVOID pData)
{
    int i;
    if (!pdsa || !pfnCB) {
        return;
    }
    for (i = 0; i < pdsa->cItem; i++) {
        if (!pfnCB(DSA_GetItemPtr(pdsa, i), pData)) {
            break;
        }
    }
}

WASM_EXPORT void DSA_DestroyCallback(HDSA pdsa, PFNDSAENUMCALLBACK pfnCB, LPVOID pData)
{
    DSA_EnumCallback(pdsa, pfnCB, pData);
    DSA_Destroy(pdsa);
}

WASM_EXPORT BOOL DSA_GetItem(HDSA pdsa, int index, void *pitem)
{
    if (!pdsa || !pitem || index < 0 || index >= pdsa->cItem) {
        return FALSE;
    }
    cc_memmove(pitem, DSA_PITEM(pdsa, index), (uint32_t)pdsa->cbItem);
    return TRUE;
}

WASM_EXPORT BOOL DSA_SetItem(HDSA pdsa, int index, void *pitem)
{
    if (!pdsa || !pitem || index < 0) {
        return FALSE;
    }
    if (index >= pdsa->cItem) {
        if (index + 1 > pdsa->cItemAlloc) {
            int cItemAlloc = (((index + 1) + pdsa->cItemGrow - 1) / pdsa->cItemGrow) * pdsa->cItemGrow;
            void *aItemNew = ReAlloc(pdsa->aItem, (long)(cItemAlloc * pdsa->cbItem));
            if (!aItemNew) {
                return FALSE;
            }
            pdsa->aItem = aItemNew;
            pdsa->cItemAlloc = cItemAlloc;
        }
        pdsa->cItem = index + 1;
    }
    cc_memmove(DSA_PITEM(pdsa, index), pitem, (uint32_t)pdsa->cbItem);
    return TRUE;
}

WASM_EXPORT int DSA_InsertItem(HDSA pdsa, int index, void *pitem)
{
    if (!pdsa || !pitem || index < 0) {
        return -1;
    }
    if (index > pdsa->cItem) {
        index = pdsa->cItem;
    }
    if (pdsa->cItem + 1 > pdsa->cItemAlloc) {
        void *aItemNew = ReAlloc(pdsa->aItem,
                (long)((pdsa->cItemAlloc + pdsa->cItemGrow) * pdsa->cbItem));
        if (!aItemNew) {
            return -1;
        }
        pdsa->aItem = aItemNew;
        pdsa->cItemAlloc += pdsa->cItemGrow;
    }
    if (index < pdsa->cItem) {
        cc_memmove(DSA_PITEM(pdsa, index + 1), DSA_PITEM(pdsa, index),
                (uint32_t)((pdsa->cItem - index) * pdsa->cbItem));
    }
    pdsa->cItem++;
    cc_memmove(DSA_PITEM(pdsa, index), pitem, (uint32_t)pdsa->cbItem);
    return index;
}

WASM_EXPORT BOOL DSA_DeleteItem(HDSA pdsa, int index)
{
    if (!pdsa || index < 0 || index >= pdsa->cItem) {
        return FALSE;
    }
    if (index < pdsa->cItem - 1) {
        cc_memmove(DSA_PITEM(pdsa, index), DSA_PITEM(pdsa, index + 1),
                (uint32_t)((pdsa->cItem - (index + 1)) * pdsa->cbItem));
    }
    pdsa->cItem--;

    if (pdsa->cItemAlloc - pdsa->cItem > pdsa->cItemGrow) {
        void *aItemNew = ReAlloc(pdsa->aItem,
                (long)((pdsa->cItemAlloc - pdsa->cItemGrow) * pdsa->cbItem));
        if (aItemNew) {
            pdsa->aItem = aItemNew;
        }
        pdsa->cItemAlloc -= pdsa->cItemGrow;
    }
    return TRUE;
}

WASM_EXPORT BOOL DSA_DeleteAllItems(HDSA pdsa)
{
    if (!pdsa) {
        return FALSE;
    }
    if (pdsa->aItem && !Free(pdsa->aItem)) {
        return FALSE;
    }
    pdsa->aItem = NULL;
    pdsa->cItem = 0;
    pdsa->cItemAlloc = 0;
    return TRUE;
}

/* ============================================================================
 * 3. Dynamic Pointer Array (shell/comctl32/v5/da.c)
 * ============================================================================ */

typedef struct _DPA {
    int    cp;
    void **pp;
    HANDLE hheap;
    int    cpAlloc;
    int    cpGrow;
} DPA, *HDPA;

#define DPA_FastGetPtr(pdpa, i) ((pdpa)->pp[(i)])
#define DPA_GetPtrCount(pdpa)   ((pdpa)->cp)

WASM_EXPORT HDPA DPA_CreateEx(int cpGrow, HANDLE hheap)
{
    HDPA pdpa = (HDPA)Alloc((long)sizeof(DPA));
    if (pdpa) {
        pdpa->cpGrow = (cpGrow < 8 ? 8 : cpGrow);
        pdpa->hheap = hheap;
    }
    return pdpa;
}

WASM_EXPORT HDPA DPA_Create(int cpGrow)
{
    return DPA_CreateEx(cpGrow, NULL);
}

WASM_EXPORT BOOL DPA_Destroy(HDPA pdpa)
{
    if (pdpa == NULL) {
        return TRUE;
    }
    if (pdpa->pp && !Free(pdpa->pp)) {
        return FALSE;
    }
    return Free(pdpa);
}

WASM_EXPORT BOOL DPA_Grow(HDPA pdpa, int cpAlloc)
{
    if (!pdpa) {
        return FALSE;
    }
    if (cpAlloc > pdpa->cpAlloc) {
        void **ppNew;
        cpAlloc = ((cpAlloc + pdpa->cpGrow - 1) / pdpa->cpGrow) * pdpa->cpGrow;

        if (pdpa->pp) {
            ppNew = (void **)ReAlloc(pdpa->pp, (long)(cpAlloc * (int)sizeof(void *)));
        } else {
            ppNew = (void **)Alloc((long)(cpAlloc * (int)sizeof(void *)));
        }
        if (!ppNew) {
            return FALSE;
        }
        pdpa->pp = ppNew;
        pdpa->cpAlloc = cpAlloc;

        /* Double growth step up to a cap of 512, matching NT 5.1 da.c */
        if (pdpa->cpGrow < 256) {
            pdpa->cpGrow = pdpa->cpGrow << 1;
        }
    }
    return TRUE;
}

WASM_EXPORT HDPA DPA_Clone(HDPA pdpa, HDPA pdpaNew)
{
    BOOL fAlloc = FALSE;
    if (!pdpa) {
        return NULL;
    }
    if (!pdpaNew) {
        pdpaNew = DPA_CreateEx(pdpa->cpGrow, pdpa->hheap);
        if (!pdpaNew) {
            return NULL;
        }
        fAlloc = TRUE;
    }
    if (!DPA_Grow(pdpaNew, pdpa->cpAlloc)) {
        if (fAlloc) {
            DPA_Destroy(pdpaNew);
        }
        return NULL;
    }
    pdpaNew->cp = pdpa->cp;
    cc_memmove(pdpaNew->pp, pdpa->pp, (uint32_t)(pdpa->cp * (int)sizeof(void *)));
    return pdpaNew;
}

WASM_EXPORT void *DPA_GetPtr(HDPA pdpa, INT_PTR index)
{
    if (!pdpa || index < 0 || index >= pdpa->cp) {
        return NULL;
    }
    return pdpa->pp[index];
}

WASM_EXPORT int DPA_GetPtrIndex(HDPA pdpa, void *p)
{
    if (pdpa && pdpa->pp) {
        void **pp = pdpa->pp;
        void **ppMax = pp + pdpa->cp;
        for (; pp < ppMax; pp++) {
            if (*pp == p) {
                return (int)(pp - pdpa->pp);
            }
        }
    }
    return -1;
}

WASM_EXPORT BOOL DPA_SetPtr(HDPA pdpa, int index, void *p)
{
    if (!pdpa || index < 0) {
        return FALSE;
    }
    if (index >= pdpa->cp) {
        if (!DPA_Grow(pdpa, index + 1)) {
            return FALSE;
        }
        cc_zero(pdpa->pp + pdpa->cp, (uint32_t)((int)sizeof(void *) * (index - pdpa->cp)));
        pdpa->cp = index + 1;
    }
    pdpa->pp[index] = p;
    return TRUE;
}

WASM_EXPORT int DPA_InsertPtr(HDPA pdpa, int index, void *p)
{
    if (!pdpa || index < 0) {
        return -1;
    }
    if (index > pdpa->cp) {
        index = pdpa->cp;
    }
    if (pdpa->cp + 1 > pdpa->cpAlloc) {
        if (!DPA_Grow(pdpa, pdpa->cp + 1)) {
            return -1;
        }
    }
    if (index < pdpa->cp) {
        cc_memmove(&pdpa->pp[index + 1], &pdpa->pp[index],
                (uint32_t)((pdpa->cp - index) * (int)sizeof(void *)));
    }
    pdpa->pp[index] = p;
    pdpa->cp++;
    return index;
}

WASM_EXPORT void *DPA_DeletePtr(HDPA pdpa, int index)
{
    void *p;
    if (!pdpa || index < 0 || index >= pdpa->cp) {
        return NULL;
    }
    p = pdpa->pp[index];
    if (index < pdpa->cp - 1) {
        cc_memmove(&pdpa->pp[index], &pdpa->pp[index + 1],
                (uint32_t)((pdpa->cp - (index + 1)) * (int)sizeof(void *)));
    }
    pdpa->cp--;

    if (pdpa->cpAlloc - pdpa->cp > pdpa->cpGrow) {
        void **ppNew = (void **)ReAlloc(pdpa->pp,
                (long)((pdpa->cpAlloc - pdpa->cpGrow) * (int)sizeof(void *)));
        if (ppNew) {
            pdpa->pp = ppNew;
        }
        pdpa->cpAlloc -= pdpa->cpGrow;
    }
    return p;
}

WASM_EXPORT BOOL DPA_DeleteAllPtrs(HDPA pdpa)
{
    if (!pdpa) {
        return FALSE;
    }
    if (pdpa->pp && !Free(pdpa->pp)) {
        return FALSE;
    }
    pdpa->pp = NULL;
    pdpa->cp = 0;
    pdpa->cpAlloc = 0;
    return TRUE;
}

WASM_EXPORT void DPA_EnumCallback(HDPA pdpa, PFNDPAENUMCALLBACK pfnCB, LPVOID pData)
{
    int i;
    if (!pdpa || !pfnCB) {
        return;
    }
    for (i = 0; i < pdpa->cp; i++) {
        if (!pfnCB(DPA_FastGetPtr(pdpa, i), pData)) {
            break;
        }
    }
}

WASM_EXPORT void DPA_DestroyCallback(HDPA pdpa, PFNDPAENUMCALLBACK pfnCB, LPVOID pData)
{
    DPA_EnumCallback(pdpa, pfnCB, pData);
    DPA_Destroy(pdpa);
}

/* ---- DPA_MergeSort (da.c MERGESORT path) ---- */

typedef struct {
    void **pp;
    PFNDPACOMPARE pfnCmp;
    LPARAM lParam;
    int cp;
    void **ppT;
} SORTPARAMS;

#define SortCompare(psp, pp1, i1, pp2, i2) \
    ((psp)->pfnCmp((pp1)[(i1)], (pp2)[(i2)], (psp)->lParam))

static void DPA_MergeThem(SORTPARAMS *psp, int iFirst, int cItems)
{
    int cHalf = cItems / 2;
    int iIn1, iIn2, iOut;
    void **ppvSrc = &psp->pp[iFirst];

    cc_memmove(psp->ppT, ppvSrc, (uint32_t)(cHalf * (int)sizeof(void *)));

    for (iIn1 = 0, iIn2 = cHalf, iOut = 0; ; ) {
        if (SortCompare(psp, psp->ppT, iIn1, ppvSrc, iIn2) <= 0) {
            ppvSrc[iOut++] = psp->ppT[iIn1++];
            if (iIn1 == cHalf) {
                break;
            }
        } else {
            ppvSrc[iOut++] = ppvSrc[iIn2++];
            if (iIn2 == cItems) {
                cc_memmove(&ppvSrc[iOut], &psp->ppT[iIn1],
                        (uint32_t)((cItems - iOut) * (int)sizeof(void *)));
                break;
            }
        }
    }
}

static void DPA_MergeSort2(SORTPARAMS *psp, int iFirst, int cItems)
{
    int cHalf;
    switch (cItems) {
        case 1:
            return;
        case 2:
            if (SortCompare(psp, psp->pp, iFirst, psp->pp, iFirst + 1) > 0) {
                psp->ppT[0] = psp->pp[iFirst];
                psp->pp[iFirst] = psp->pp[iFirst + 1];
                psp->pp[iFirst + 1] = psp->ppT[0];
            }
            break;
        default:
            cHalf = cItems / 2;
            DPA_MergeSort2(psp, iFirst, cHalf);
            DPA_MergeSort2(psp, iFirst + cHalf, cItems - cHalf);
            DPA_MergeThem(psp, iFirst, cItems);
            break;
    }
}

static BOOL DPA_MergeSort(SORTPARAMS *psp)
{
    if (psp->cp <= 1) {
        return TRUE;
    }
    psp->ppT = (void **)Alloc((long)((psp->cp / 2) * (int)sizeof(void *)));
    if (!psp->ppT) {
        return FALSE;
    }
    DPA_MergeSort2(psp, 0, psp->cp);
    Free(psp->ppT);
    return TRUE;
}

WASM_EXPORT BOOL DPA_Sort(HDPA pdpa, PFNDPACOMPARE pfnCmp, LPARAM lParam)
{
    SORTPARAMS sp;
    if (!pdpa || !pfnCmp) {
        return FALSE;
    }
    sp.cp = pdpa->cp;
    sp.pp = pdpa->pp;
    sp.pfnCmp = pfnCmp;
    sp.lParam = lParam;
    sp.ppT = NULL;
    return DPA_MergeSort(&sp);
}

WASM_EXPORT BOOL DPA_Merge(
    HDPA pdpaDest,
    HDPA pdpaSrc,
    DWORD dwFlags,
    PFNDPACOMPARE pfnCompare,
    PFNDPAMERGE pfnMerge,
    LPARAM lParam)
{
    BOOL bRet = FALSE;

    if (pdpaSrc && pdpaDest && pfnCompare && pfnMerge) {
        int iSrc;
        int iDest;
        int nCmp;
        void **ppvSrc;
        void **ppvDest;

        bRet = TRUE;

        if (!(dwFlags & DPAM_SORTED)) {
            DPA_Sort(pdpaSrc, pfnCompare, lParam);
            DPA_Sort(pdpaDest, pfnCompare, lParam);
        }

        iSrc = pdpaSrc->cp - 1;
        iDest = pdpaDest->cp - 1;
        ppvSrc = (iSrc >= 0) ? &DPA_FastGetPtr(pdpaSrc, iSrc) : NULL;
        ppvDest = (iDest >= 0) ? &DPA_FastGetPtr(pdpaDest, iDest) : NULL;

        while (0 <= iSrc && 0 <= iDest) {
            LPVOID pv;
            nCmp = pfnCompare(*ppvDest, *ppvSrc, lParam);

            if (0 == nCmp) {
                pv = pfnMerge(DPAMM_MERGE, *ppvDest, *ppvSrc, lParam);
                if (NULL == pv) {
                    bRet = FALSE;
                    break;
                }
                *ppvDest = pv;
                iSrc--;
                ppvSrc--;
                iDest--;
                ppvDest--;
            } else if (0 < nCmp) {
                if (dwFlags & DPAM_INTERSECT) {
                    pfnMerge(DPAMM_DELETE, DPA_DeletePtr(pdpaDest, iDest), NULL, lParam);
                }
                iDest--;
                ppvDest--;
            } else {
                if (dwFlags & DPAM_UNION) {
                    pv = pfnMerge(DPAMM_INSERT, *ppvSrc, NULL, lParam);
                    if (NULL == pv) {
                        bRet = FALSE;
                        break;
                    }
                    DPA_InsertPtr(pdpaDest, iDest + 1, pv);
                    ppvDest = &DPA_FastGetPtr(pdpaDest, iDest);
                }
                iSrc--;
                ppvSrc--;
            }
        }
        if (bRet && (dwFlags & DPAM_UNION) && 0 <= iSrc) {
            for (; 0 <= iSrc; iSrc--, ppvSrc--) {
                LPVOID pv = pfnMerge(DPAMM_INSERT, *ppvSrc, NULL, lParam);
                if (NULL == pv) {
                    bRet = FALSE;
                    break;
                }
                DPA_InsertPtr(pdpaDest, 0, pv);
            }
        }
    }
    return bRet;
}

WASM_EXPORT int DPA_Search(
    HDPA pdpa,
    void *pFind,
    int iStart,
    PFNDPACOMPARE pfnCompare,
    LPARAM lParam,
    UINT options)
{
    int cp;
    if (!pdpa || !pfnCompare || iStart < 0) {
        return -1;
    }
    cp = DPA_GetPtrCount(pdpa);

    if (!(options & DPAS_SORTED)) {
        int i;
        for (i = iStart; i < cp; i++) {
            if (0 == pfnCompare(pFind, DPA_FastGetPtr(pdpa, i), lParam)) {
                return i;
            }
        }
        return -1;
    } else {
        int iRet = -1;
        BOOL bFound = FALSE;
        int nCmp = 0;
        int iLow = 0;
        int iMid = 0;
        int iHigh = cp - 1;

        while (iLow <= iHigh) {
            iMid = (iLow + iHigh) / 2;
            nCmp = pfnCompare(pFind, DPA_FastGetPtr(pdpa, iMid), lParam);

            if (0 > nCmp) {
                iHigh = iMid - 1;
            } else if (0 < nCmp) {
                iLow = iMid + 1;
            } else {
                bFound = TRUE;
                while (0 < iMid) {
                    if (0 != pfnCompare(pFind, DPA_FastGetPtr(pdpa, iMid - 1), lParam)) {
                        break;
                    }
                    iMid--;
                }
                break;
            }
        }

        if (bFound) {
            iRet = iMid;
        }
        if (!bFound && (options & (DPAS_INSERTAFTER | DPAS_INSERTBEFORE))) {
            if (0 < nCmp) {
                iRet = iLow;
            } else {
                iRet = iMid;
            }
        }
        return iRet;
    }
}

/* ============================================================================
 * 4. String pointer management (shell/comctl32/v5/da.c)
 * ============================================================================ */

WASM_EXPORT int Str_GetPtrA(LPCSTR pszCurrent, LPSTR pszBuf, int cchBuf)
{
    int cchToCopy;
    if (!pszCurrent) {
        if (pszBuf && cchBuf > 0) {
            *pszBuf = '\0';
        }
        return 0;
    }
    cchToCopy = cc_strlenA(pszCurrent);
    if (!pszBuf || cchBuf <= 0) {
        return cchToCopy + 1;
    }
    if (cchToCopy >= cchBuf) {
        cchToCopy = cchBuf - 1;
    }
    cc_memmove(pszBuf, pszCurrent, (uint32_t)cchToCopy);
    pszBuf[cchToCopy] = '\0';
    return cchToCopy + 1;
}

WASM_EXPORT BOOL Str_SetPtrA(LPSTR *ppszCurrent, LPCSTR pszNew)
{
    LPSTR pszOld;
    LPSTR pszNewCopy = NULL;

    if (!ppszCurrent) {
        return FALSE;
    }
    if (pszNew) {
        int cchLength = cc_strlenA(pszNew);
        pszNewCopy = (LPSTR)Alloc((long)(cchLength + 1));
        if (!pszNewCopy) {
            return FALSE;
        }
        cc_memmove(pszNewCopy, pszNew, (uint32_t)cchLength);
        pszNewCopy[cchLength] = '\0';
    }
    pszOld = *ppszCurrent;
    *ppszCurrent = pszNewCopy;
    if (pszOld) {
        Free(pszOld);
    }
    return TRUE;
}

WASM_EXPORT int Str_GetPtrW(LPCWSTR pszCurrent, LPWSTR pszBuf, int cchBuf)
{
    int cchToCopy;
    if (!pszCurrent) {
        if (pszBuf && cchBuf > 0) {
            *pszBuf = 0;
        }
        return 0;
    }
    cchToCopy = cc_strlenW(pszCurrent);
    if (!pszBuf || cchBuf <= 0) {
        return cchToCopy + 1;
    }
    if (cchToCopy >= cchBuf) {
        cchToCopy = cchBuf - 1;
    }
    cc_memmove(pszBuf, pszCurrent, (uint32_t)(cchToCopy * (int)sizeof(WCHAR)));
    pszBuf[cchToCopy] = 0;
    return cchToCopy + 1;
}

WASM_EXPORT BOOL Str_SetPtrW(LPWSTR *ppszCurrent, LPCWSTR pszNew)
{
    LPWSTR pszOld;
    LPWSTR pszNewCopy = NULL;

    if (!ppszCurrent) {
        return FALSE;
    }
    if (pszNew) {
        int cchLength = cc_strlenW(pszNew);
        pszNewCopy = (LPWSTR)Alloc((long)((cchLength + 1) * (int)sizeof(WCHAR)));
        if (!pszNewCopy) {
            return FALSE;
        }
        cc_memmove(pszNewCopy, pszNew, (uint32_t)(cchLength * (int)sizeof(WCHAR)));
        pszNewCopy[cchLength] = 0;
    }
    pszOld = *ppszCurrent;
    *ppszCurrent = pszNewCopy;
    if (pszOld) {
        Free(pszOld);
    }
    return TRUE;
}

/* ============================================================================
 * 5. String routines (shell/comctl32/v5/strings.c, cutils.c)
 * ============================================================================ */

WASM_EXPORT BOOL ChrCmpA(WORD w1, WORD wMatch)
{
    return (LOBYTE(w1) == LOBYTE(wMatch)) ? FALSE : TRUE;
}

WASM_EXPORT BOOL ChrCmpW(WCHAR w1, WCHAR wMatch)
{
    return (w1 == wMatch) ? FALSE : TRUE;
}

WASM_EXPORT BOOL ChrCmpIA(WORD w1, WORD wMatch)
{
    char c1 = cc_ascii_lowerA((char)LOBYTE(w1));
    char c2 = cc_ascii_lowerA((char)LOBYTE(wMatch));
    return (c1 == c2) ? FALSE : TRUE;
}

WASM_EXPORT BOOL ChrCmpIW(WCHAR w1, WCHAR wMatch)
{
    WCHAR c1 = cc_ascii_lowerW(w1);
    WCHAR c2 = cc_ascii_lowerW(wMatch);
    return (c1 == c2) ? FALSE : TRUE;
}

WASM_EXPORT LPSTR StrChrA(LPCSTR lpStart, WORD wMatch)
{
    BYTE chMatch = LOBYTE(wMatch);
    if (!lpStart) {
        return NULL;
    }
    for (; *lpStart; lpStart++) {
        if ((BYTE)*lpStart == chMatch) {
            return (LPSTR)lpStart;
        }
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrW(LPCWSTR lpStart, WCHAR wMatch)
{
    if (!lpStart) {
        return NULL;
    }
    for (; *lpStart; lpStart++) {
        if (*lpStart == wMatch) {
            return (LPWSTR)lpStart;
        }
    }
    return NULL;
}

WASM_EXPORT LPSTR StrChrIA(LPCSTR lpStart, WORD wMatch)
{
    char chMatch = cc_ascii_lowerA((char)LOBYTE(wMatch));
    if (!lpStart) {
        return NULL;
    }
    for (; *lpStart; lpStart++) {
        if (cc_ascii_lowerA(*lpStart) == chMatch) {
            return (LPSTR)lpStart;
        }
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrIW(LPCWSTR lpStart, WCHAR wMatch)
{
    WCHAR chMatch = cc_ascii_lowerW(wMatch);
    if (!lpStart) {
        return NULL;
    }
    for (; *lpStart; lpStart++) {
        if (cc_ascii_lowerW(*lpStart) == chMatch) {
            return (LPWSTR)lpStart;
        }
    }
    return NULL;
}

WASM_EXPORT LPSTR StrRChrA(LPCSTR lpStart, LPCSTR lpEnd, WORD wMatch)
{
    LPCSTR lpFound = NULL;
    BYTE chMatch = LOBYTE(wMatch);
    if (!lpStart) {
        return NULL;
    }
    if (!lpEnd) {
        lpEnd = lpStart + cc_strlenA(lpStart);
    }
    for (; lpStart < lpEnd; lpStart++) {
        if ((BYTE)*lpStart == chMatch) {
            lpFound = lpStart;
        }
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRChrW(LPCWSTR lpStart, LPCWSTR lpEnd, WCHAR wMatch)
{
    LPCWSTR lpFound = NULL;
    if (!lpStart) {
        return NULL;
    }
    if (!lpEnd) {
        lpEnd = lpStart + cc_strlenW(lpStart);
    }
    for (; lpStart < lpEnd; lpStart++) {
        if (*lpStart == wMatch) {
            lpFound = lpStart;
        }
    }
    return (LPWSTR)lpFound;
}

WASM_EXPORT LPSTR StrRChrIA(LPCSTR lpStart, LPCSTR lpEnd, WORD wMatch)
{
    LPCSTR lpFound = NULL;
    char chMatch = cc_ascii_lowerA((char)LOBYTE(wMatch));
    if (!lpStart) {
        return NULL;
    }
    if (!lpEnd) {
        lpEnd = lpStart + cc_strlenA(lpStart);
    }
    for (; lpStart < lpEnd; lpStart++) {
        if (cc_ascii_lowerA(*lpStart) == chMatch) {
            lpFound = lpStart;
        }
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRChrIW(LPCWSTR lpStart, LPCWSTR lpEnd, WCHAR wMatch)
{
    LPCWSTR lpFound = NULL;
    WCHAR chMatch = cc_ascii_lowerW(wMatch);
    if (!lpStart) {
        return NULL;
    }
    if (!lpEnd) {
        lpEnd = lpStart + cc_strlenW(lpStart);
    }
    for (; lpStart < lpEnd; lpStart++) {
        if (cc_ascii_lowerW(*lpStart) == chMatch) {
            lpFound = lpStart;
        }
    }
    return (LPWSTR)lpFound;
}

WASM_EXPORT int StrCSpnA(LPCSTR lpStr, LPCSTR lpSet)
{
    LPCSTR lp = lpStr;
    if (!lpStr || !lpSet) {
        return 0;
    }
    while (*lp) {
        if (StrChrA(lpSet, (WORD)(BYTE)*lp)) {
            return (int)(lp - lpStr);
        }
        lp++;
    }
    return (int)(lp - lpStr);
}

WASM_EXPORT int StrCSpnW(LPCWSTR lpStr, LPCWSTR lpSet)
{
    LPCWSTR lp = lpStr;
    if (!lpStr || !lpSet) {
        return 0;
    }
    while (*lp) {
        if (StrChrW(lpSet, *lp)) {
            return (int)(lp - lpStr);
        }
        lp++;
    }
    return (int)(lp - lpStr);
}

WASM_EXPORT int StrCSpnIA(LPCSTR lpStr, LPCSTR lpSet)
{
    LPCSTR lp = lpStr;
    if (!lpStr || !lpSet) {
        return 0;
    }
    while (*lp) {
        if (StrChrIA(lpSet, (WORD)(BYTE)*lp)) {
            return (int)(lp - lpStr);
        }
        lp++;
    }
    return (int)(lp - lpStr);
}

WASM_EXPORT int StrCSpnIW(LPCWSTR lpStr, LPCWSTR lpSet)
{
    LPCWSTR lp = lpStr;
    if (!lpStr || !lpSet) {
        return 0;
    }
    while (*lp) {
        if (StrChrIW(lpSet, *lp)) {
            return (int)(lp - lpStr);
        }
        lp++;
    }
    return (int)(lp - lpStr);
}

WASM_EXPORT int StrCmpNA(LPCSTR lpStr1, LPCSTR lpStr2, int nChar)
{
    int i;
    if (!lpStr1 || !lpStr2 || nChar <= 0) {
        return 0;
    }
    for (i = 0; i < nChar && (lpStr1[i] || lpStr2[i]); i++) {
        int cmp = cc_cmp_byteA(lpStr1[i], lpStr2[i]);
        if (cmp != 0) {
            return cmp;
        }
    }
    return 0;
}

WASM_EXPORT int StrCmpNW(LPCWSTR lpStr1, LPCWSTR lpStr2, int nChar)
{
    int i;
    if (!lpStr1 || !lpStr2 || nChar <= 0) {
        return 0;
    }
    for (i = 0; i < nChar && (lpStr1[i] || lpStr2[i]); i++) {
        int cmp = cc_cmp_charW(lpStr1[i], lpStr2[i]);
        if (cmp != 0) {
            return cmp;
        }
    }
    return 0;
}

WASM_EXPORT int StrCmpNIA(LPCSTR lpStr1, LPCSTR lpStr2, int nChar)
{
    int i;
    if (!lpStr1 || !lpStr2 || nChar <= 0) {
        return 0;
    }
    for (i = 0; i < nChar && (lpStr1[i] || lpStr2[i]); i++) {
        int cmp = cc_cmp_byteA(cc_ascii_lowerA(lpStr1[i]), cc_ascii_lowerA(lpStr2[i]));
        if (cmp != 0) {
            return cmp;
        }
    }
    return 0;
}

WASM_EXPORT int StrCmpNIW(LPCWSTR lpStr1, LPCWSTR lpStr2, int nChar)
{
    int i;
    if (!lpStr1 || !lpStr2 || nChar <= 0) {
        return 0;
    }
    for (i = 0; i < nChar && (lpStr1[i] || lpStr2[i]); i++) {
        int cmp = cc_cmp_charW(cc_ascii_lowerW(lpStr1[i]), cc_ascii_lowerW(lpStr2[i]));
        if (cmp != 0) {
            return cmp;
        }
    }
    return 0;
}

WASM_EXPORT BOOL IntlStrEqWorkerA(BOOL fCaseSens, LPCSTR lpString1, LPCSTR lpString2, int nChar)
{
    int len;
    if (!lpString1 || !lpString2) {
        return (lpString1 == lpString2);
    }
    if (nChar < 0) {
        int l1 = cc_strlenA(lpString1);
        int l2 = cc_strlenA(lpString2);
        if (l1 != l2) {
            return FALSE;
        }
        len = l1;
    } else {
        len = nChar;
    }
    if (fCaseSens) {
        return StrCmpNA(lpString1, lpString2, len) == 0;
    }
    return StrCmpNIA(lpString1, lpString2, len) == 0;
}

WASM_EXPORT BOOL IntlStrEqWorkerW(BOOL fCaseSens, LPCWSTR lpString1, LPCWSTR lpString2, int nChar)
{
    int len;
    if (!lpString1 || !lpString2) {
        return (lpString1 == lpString2);
    }
    if (nChar < 0) {
        int l1 = cc_strlenW(lpString1);
        int l2 = cc_strlenW(lpString2);
        if (l1 != l2) {
            return FALSE;
        }
        len = l1;
    } else {
        len = nChar;
    }
    if (fCaseSens) {
        return StrCmpNW(lpString1, lpString2, len) == 0;
    }
    return StrCmpNIW(lpString1, lpString2, len) == 0;
}

WASM_EXPORT LPSTR StrStrA(LPCSTR lpFirst, LPCSTR lpSrch)
{
    int uLen;
    if (!lpFirst || !lpSrch) {
        return NULL;
    }
    uLen = cc_strlenA(lpSrch);
    if (uLen == 0) {
        return (LPSTR)lpFirst;
    }
    for (; (lpFirst = StrChrA(lpFirst, (WORD)(BYTE)lpSrch[0])) != NULL; lpFirst++) {
        if (StrCmpNA(lpFirst, lpSrch, uLen) == 0) {
            return (LPSTR)lpFirst;
        }
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrW(LPCWSTR lpFirst, LPCWSTR lpSrch)
{
    int uLen;
    if (!lpFirst || !lpSrch) {
        return NULL;
    }
    uLen = cc_strlenW(lpSrch);
    if (uLen == 0) {
        return (LPWSTR)lpFirst;
    }
    for (; (lpFirst = StrChrW(lpFirst, lpSrch[0])) != NULL; lpFirst++) {
        if (StrCmpNW(lpFirst, lpSrch, uLen) == 0) {
            return (LPWSTR)lpFirst;
        }
    }
    return NULL;
}

WASM_EXPORT LPSTR StrStrIA(LPCSTR lpFirst, LPCSTR lpSrch)
{
    int uLen;
    if (!lpFirst || !lpSrch) {
        return NULL;
    }
    uLen = cc_strlenA(lpSrch);
    if (uLen == 0) {
        return (LPSTR)lpFirst;
    }
    for (; (lpFirst = StrChrIA(lpFirst, (WORD)(BYTE)lpSrch[0])) != NULL; lpFirst++) {
        if (StrCmpNIA(lpFirst, lpSrch, uLen) == 0) {
            return (LPSTR)lpFirst;
        }
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrIW(LPCWSTR lpFirst, LPCWSTR lpSrch)
{
    int uLen;
    if (!lpFirst || !lpSrch) {
        return NULL;
    }
    uLen = cc_strlenW(lpSrch);
    if (uLen == 0) {
        return (LPWSTR)lpFirst;
    }
    for (; (lpFirst = StrChrIW(lpFirst, lpSrch[0])) != NULL; lpFirst++) {
        if (StrCmpNIW(lpFirst, lpSrch, uLen) == 0) {
            return (LPWSTR)lpFirst;
        }
    }
    return NULL;
}

WASM_EXPORT LPSTR StrRStrIA(LPCSTR lpSource, LPCSTR lpLast, LPCSTR lpSrch)
{
    LPCSTR lpFound = NULL;
    int uLen;

    if (!lpSource || !lpSrch || *lpSrch == '\0') {
        return NULL;
    }
    if (!lpLast) {
        lpLast = lpSource + cc_strlenA(lpSource);
    }
    if (lpSource >= lpLast) {
        return NULL;
    }
    uLen = cc_strlenA(lpSrch);
    for (; lpSource + uLen <= lpLast; lpSource++) {
        if (StrCmpNIA(lpSource, lpSrch, uLen) == 0) {
            lpFound = lpSource;
        }
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRStrIW(LPCWSTR lpSource, LPCWSTR lpLast, LPCWSTR lpSrch)
{
    LPCWSTR lpFound = NULL;
    int uLen;

    if (!lpSource || !lpSrch || *lpSrch == 0) {
        return NULL;
    }
    if (!lpLast) {
        lpLast = lpSource + cc_strlenW(lpSource);
    }
    if (lpSource >= lpLast) {
        return NULL;
    }
    uLen = cc_strlenW(lpSrch);
    for (; lpSource + uLen <= lpLast; lpSource++) {
        if (StrCmpNIW(lpSource, lpSrch, uLen) == 0) {
            lpFound = lpSource;
        }
    }
    return (LPWSTR)lpFound;
}

/* Matches shell/comctl32/v5/cutils.c StrToInt */
WASM_EXPORT int StrToIntA(LPCSTR lpSrc)
{
    int n = 0;
    BOOL bNeg = FALSE;

    if (!lpSrc) {
        return 0;
    }
    if (*lpSrc == '-') {
        bNeg = TRUE;
        lpSrc++;
    }
    while (*lpSrc >= '0' && *lpSrc <= '9') {
        n *= 10;
        n += *lpSrc - '0';
        lpSrc++;
    }
    return bNeg ? -n : n;
}

WASM_EXPORT int StrToIntW(LPCWSTR lpSrc)
{
    int n = 0;
    BOOL bNeg = FALSE;

    if (!lpSrc) {
        return 0;
    }
    if (*lpSrc == '-') {
        bNeg = TRUE;
        lpSrc++;
    }
    while (*lpSrc >= '0' && *lpSrc <= '9') {
        n *= 10;
        n += *lpSrc - '0';
        lpSrc++;
    }
    return bNeg ? -n : n;
}

/* ============================================================================
 * 6. MUI language and initialization (shell/comctl32/v5/commctrl.c, cutils.c)
 * ============================================================================ */

static LANGID g_PUILangId = MAKELANGID(LANG_NEUTRAL, SUBLANG_NEUTRAL);
static DWORD  g_dwInitClasses = 0;

WASM_EXPORT void InitMUILanguage(LANGID wLang)
{
    g_PUILangId = wLang;
}

WASM_EXPORT LANGID GetMUILanguage(void)
{
    return g_PUILangId;
}

WASM_EXPORT void InitCommonControls(void)
{
    g_dwInitClasses |= 0x000000FFu;
}

WASM_EXPORT BOOL InitCommonControlsEx(const INITCOMMONCONTROLSEX *lpInitCtrls)
{
    if (!lpInitCtrls || lpInitCtrls->dwSize != (DWORD)sizeof(INITCOMMONCONTROLSEX)) {
        return FALSE;
    }
    g_dwInitClasses |= lpInitCtrls->dwICC;
    return TRUE;
}

/* Matches shell/comctl32/v5/cutils.c + ccver.h (5.82.2600.1106) */
WASM_EXPORT HRESULT DllGetVersion(DLLVERSIONINFO *pdvi)
{
    if (!pdvi) {
        return E_INVALIDARG;
    }
    if (pdvi->cbSize != (DWORD)sizeof(DLLVERSIONINFO) &&
        pdvi->cbSize != (DWORD)sizeof(DLLVERSIONINFO2)) {
        return E_INVALIDARG;
    }
    pdvi->dwMajorVersion = DLLVER_MAJOR_CC;
    pdvi->dwMinorVersion = DLLVER_MINOR_CC;
    pdvi->dwBuildNumber  = VER_PRODUCTBUILD;
    pdvi->dwPlatformID   = DLLVER_PLATFORM_NT;
    if (pdvi->cbSize == (DWORD)sizeof(DLLVERSIONINFO2)) {
        DLLVERSIONINFO2 *pdvi2 = (DLLVERSIONINFO2 *)pdvi;
        pdvi2->dwFlags = 0;
        pdvi2->ullVersion = ((uint64_t)DLLVER_MAJOR_CC << 48) |
                            ((uint64_t)DLLVER_MINOR_CC << 32) |
                            ((uint64_t)VER_PRODUCTBUILD << 16) |
                            (uint64_t)VER_PRODUCTBUILD_QFE;
    }
    return NO_ERROR;
}
