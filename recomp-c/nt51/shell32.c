/*
 * NT 5.1 (Windows XP) shell32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/shell32/idlist.cpp:
 *       SHIsValidPidl, ILGetNext, ILGetSizeAndDepth, ILGetSize,
 *       ILCreate, ILResize, ILAppendID, ILFindLastID, ILRemoveLastID,
 *       ILClone, ILCloneCB, ILCloneUpTo, ILCloneFirst, ILIsEqual,
 *       ILIsParent, ILFindChild, ILCombine, ILFree, ILGlobalClone,
 *       ILGlobalFree
 *   - shell/shell32/argvw.c:
 *       Parse_Cmdline, CommandLineToArgvW
 *   - shell/shell32/lstrfns.c:
 *       StrEndNW, StrEndNA, Shell32_StrCpyNW, Shell32_StrCpyNA,
 *       StrNCmpW, StrNCmpA, StrNCmpIW, StrNCmpIA, StrNCpyW, StrNCpyA,
 *       StrRStrW, StrRStrA
 *   - shell/shell32/path.c:
 *       PathGetExtension, PathTruncateKeepExtension, PathCleanupSpec,
 *       PathCleanupSpecEx, PathIsWild, OnExtList, PathIsBinaryExe,
 *       PathIsExe, PathIsLnk, PathIsInvalid, PathFindExtension,
 *       PathRemoveExtension, PathFindFileName, PathStripPath,
 *       PathAddBackslash, PathRemoveBackslash, PathRemoveBlanks,
 *       PathQuoteSpaces, PathUnquoteSpaces, PathIsRoot, PathIsUNC,
 *       PathIsRelative, PathGetDriveNumber
 *   - shell/shell32/hash.c:
 *       _CalculateHashKey, CreateHashItemTable, DestroyHashItemTable,
 *       LookupItemInHashTable, FindHashItem, AddHashItem, DeleteHashItem,
 *       PurgeHashItem, SetHashItemData, GetHashItemData,
 *       GetHashItemDataPtr, EnumHashItems
 *   - shell/shell32/rdrag.c:
 *       DragQueryPoint, DragQueryFileAorW, DragQueryFileA, DragQueryFileW,
 *       DragFinish
 *   - shell/shell32/ynlist.c:
 *       CreateYesNoList, DestroyYesNoList, IsPathOfItem, IsInDirList,
 *       IsInYesList, IsInNoList, AddToDirList, AddToYesList, AddToNoList,
 *       SetYesToAll
 *
 * Export names verified against shell/shell32/shell32.src.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / Shell base types ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef char      CHAR;
typedef uint16_t  WORD;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef int32_t   INT;
typedef uint32_t  UINT;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef uint32_t  DWORD;
typedef uintptr_t DWORD_PTR;
typedef uintptr_t UINT_PTR;

typedef CHAR *        LPSTR;
typedef const CHAR *  LPCSTR;
typedef WCHAR *       LPWSTR;
typedef const WCHAR * LPCWSTR;
typedef LPWSTR        LPTSTR;
typedef LPCWSTR       LPCTSTR;
typedef void *        HANDLE;
typedef void *        HDROP;
typedef void *        HGLOBAL;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define MAX_PATH 260u

/* Error codes */
#define ERROR_SUCCESS           0u
#define ERROR_NOT_ENOUGH_MEMORY 8u
#define ERROR_INVALID_PARAMETER 87u

/* PathCleanupSpec return flags (shlobj.h) */
#define PCS_REPLACEDCHAR  0x00000001
#define PCS_REMOVEDCHAR   0x00000002
#define PCS_TRUNCATED     0x00000004
#define PCS_PATHTOOLONG   0x00000008
#define PCS_FATAL         0x80000000

/* PathGetCharType flags (shlobj.h) */
#define GCT_INVALID       0x0000u
#define GCT_LFNCHAR       0x0001u
#define GCT_SHORTCHAR     0x0002u
#define GCT_WILD          0x0004u
#define GCT_SEPARATOR     0x0008u

/* Shell item ID list structures (shtypes.h) */
typedef struct {
    USHORT cb;
    BYTE   abID[1];
} SHITEMID;
typedef SHITEMID *       LPSHITEMID;
typedef const SHITEMID * LPCSHITEMID;

typedef struct {
    SHITEMID mkid;
} ITEMIDLIST;
typedef ITEMIDLIST *       LPITEMIDLIST;
typedef const ITEMIDLIST * LPCITEMIDLIST;

#define _ILSkip(pidl, cb) ((LPITEMIDLIST)(((BYTE *)(pidl)) + (cb)))
#define _ILNext(pidl)     _ILSkip((pidl), (pidl)->mkid.cb)
#define ILIsEmpty(pidl)   ((pidl) == NULL || (pidl)->mkid.cb == 0)

/* Drag-and-drop structures (shlobj.h) */
typedef struct {
    LONG x;
    LONG y;
} POINT;

typedef struct {
    WORD  pFiles;
    WORD  x;
    WORD  y;
    WORD  fNC;
} DROPFILES16;

typedef struct {
    DWORD pFiles;
    POINT pt;
    BOOL  fNC;
    BOOL  fWide;
} DROPFILES;

/* Yes/No directory list structures (ynlist.h) */
typedef struct {
    LPWSTR pszzList;
    UINT   cbAlloc;
    UINT   cchUsed;
    BOOL   fEverythingInList;
} DIRLIST, *PDIRLIST;

typedef struct {
    DIRLIST dlYes;
    DIRLIST dlNo;
} YNLIST, *PYNLIST;

/* Hash table opaque handle (shlsemip.h / hash.c) */
typedef struct _HashTable *PHASHTABLE;
typedef PHASHTABLE *HHASHTABLE;
typedef void (*HASHITEMCALLBACK)(HHASHTABLE hht, LPCWSTR sz, UINT usage, DWORD_PTR param);

/* ============================================================================
 * 0. Freestanding helpers and standalone heap arena (zero WASM imports)
 * ============================================================================ */

static DWORD g_s32_last_error = ERROR_SUCCESS;

WASM_EXPORT DWORD s32_get_last_error(void)
{
    return g_s32_last_error;
}

static void s32_set_last_error(DWORD err)
{
    g_s32_last_error = err;
}

void *memcpy(void *dst, const void *src, size_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

void *memmove(void *dst, const void *src, size_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    if (d == s || n == 0) {
        return dst;
    }
    if (d < s) {
        while (n--) {
            *d++ = *s++;
        }
    } else {
        d += n;
        s += n;
        while (n--) {
            *--d = *--s;
        }
    }
    return dst;
}

void *memset(void *dst, int val, size_t n)
{
    BYTE *d = (BYTE *)dst;
    while (n--) {
        *d++ = (BYTE)val;
    }
    return dst;
}

static void s32_memcpy(void *dst, const void *src, size_t n)
{
    (void)memcpy(dst, src, n);
}

static void s32_memmove(void *dst, const void *src, size_t n)
{
    (void)memmove(dst, src, n);
}

static void s32_memset(void *dst, int val, size_t n)
{
    (void)memset(dst, val, n);
}

static int s32_memcmp(const void *a, const void *b, size_t n)
{
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    while (n--) {
        if (*pa != *pb) {
            return (int)*pa - (int)*pb;
        }
        pa++;
        pb++;
    }
    return 0;
}

/* Simple 8-byte aligned first-fit free-list allocator over a static arena. */
#define S32_ARENA_SIZE (256u * 1024u)

typedef struct s32_blk {
    size_t          size; /* usable payload size, 8-byte aligned */
    struct s32_blk *next; /* free list link when free == 1 */
    uint32_t        free;
    uint32_t        pad;
} s32_blk_t;

static BYTE __attribute__((aligned(8))) g_s32_arena[S32_ARENA_SIZE];
static s32_blk_t *g_s32_head = NULL;
static s32_blk_t *g_s32_free_list = NULL;

static void s32_heap_init(void)
{
    if (g_s32_head == NULL) {
        s32_blk_t *blk = (s32_blk_t *)g_s32_arena;
        blk->size = S32_ARENA_SIZE - sizeof(s32_blk_t);
        blk->next = NULL;
        blk->free = 1u;
        blk->pad = 0u;
        g_s32_head = blk;
        g_s32_free_list = blk;
    }
}

static size_t s32_align8(size_t n)
{
    return (n + 7u) & ~(size_t)7u;
}

static int s32_ptr_in_arena(const void *ptr)
{
    uintptr_t p = (uintptr_t)ptr;
    uintptr_t base = (uintptr_t)g_s32_arena;
    return (p >= base + sizeof(s32_blk_t)) && (p < base + S32_ARENA_SIZE);
}

static void *s32_alloc_zero(size_t bytes)
{
    s32_blk_t *prev = NULL;
    s32_blk_t *cur;
    size_t need = s32_align8(bytes == 0 ? 8u : bytes);

    s32_heap_init();

    for (cur = g_s32_free_list; cur != NULL; prev = cur, cur = cur->next) {
        if (cur->free && cur->size >= need) {
            if (cur->size >= need + sizeof(s32_blk_t) + 8u) {
                s32_blk_t *rem = (s32_blk_t *)((BYTE *)(cur + 1) + need);
                rem->size = cur->size - need - sizeof(s32_blk_t);
                rem->free = 1u;
                rem->pad = 0u;
                rem->next = cur->next;
                cur->size = need;
                cur->next = rem;
            }
            if (prev != NULL) {
                prev->next = cur->next;
            } else {
                g_s32_free_list = cur->next;
            }
            cur->free = 0u;
            cur->next = NULL;
            s32_memset(cur + 1, 0, cur->size);
            return (void *)(cur + 1);
        }
    }

    return NULL;
}

static size_t s32_block_size(const void *ptr)
{
    if (!ptr || !s32_ptr_in_arena(ptr)) {
        return 0u;
    }
    return (((const s32_blk_t *)ptr) - 1)->size;
}

static void s32_free(void *ptr)
{
    s32_blk_t *blk;
    s32_blk_t *cur;
    s32_blk_t *prev = NULL;

    if (!ptr || !s32_ptr_in_arena(ptr)) {
        return;
    }

    blk = ((s32_blk_t *)ptr) - 1;
    if (blk->free) {
        return;
    }
    blk->free = 1u;

    /* Insert sorted by address to coalesce adjacent blocks. */
    cur = g_s32_free_list;
    while (cur != NULL && cur < blk) {
        prev = cur;
        cur = cur->next;
    }
    blk->next = cur;
    if (prev != NULL) {
        prev->next = blk;
    } else {
        g_s32_free_list = blk;
    }

    if (blk->next != NULL &&
        (BYTE *)(blk + 1) + blk->size == (BYTE *)blk->next) {
        blk->size += sizeof(s32_blk_t) + blk->next->size;
        blk->next = blk->next->next;
    }
    if (prev != NULL &&
        (BYTE *)(prev + 1) + prev->size == (BYTE *)blk) {
        prev->size += sizeof(s32_blk_t) + blk->size;
        prev->next = blk->next;
    }
}

static void *s32_realloc(void *ptr, size_t new_size)
{
    size_t old_size;
    void *next;

    if (!ptr) {
        return s32_alloc_zero(new_size);
    }
    old_size = s32_block_size(ptr);
    if (old_size >= new_size) {
        return ptr;
    }
    next = s32_alloc_zero(new_size);
    if (!next) {
        return NULL;
    }
    s32_memcpy(next, ptr, old_size);
    s32_free(ptr);
    return next;
}

WASM_EXPORT void s32_heap_reset(void)
{
    g_s32_head = NULL;
    g_s32_free_list = NULL;
    s32_heap_init();
}

WASM_EXPORT UINT s32_heap_bytes_used(void)
{
    size_t free_bytes = 0;
    s32_blk_t *cur;
    s32_heap_init();
    for (cur = g_s32_free_list; cur != NULL; cur = cur->next) {
        free_bytes += cur->size;
    }
    return (UINT)(S32_ARENA_SIZE - sizeof(s32_blk_t) - free_bytes);
}

/* ---- Local string helpers (matching kernel32 / user32 semantics) ---- */

static int s32_strlenA(LPCSTR s)
{
    int n = 0;
    if (!s) {
        return 0;
    }
    while (*s++) {
        n++;
    }
    return n;
}

static int s32_strlenW(LPCWSTR s)
{
    int n = 0;
    if (!s) {
        return 0;
    }
    while (*s++) {
        n++;
    }
    return n;
}

static void s32_strcpyA(LPSTR dst, LPCSTR src)
{
    while ((*dst++ = *src++) != '\0') {
    }
}

static void s32_strcpyW(LPWSTR dst, LPCWSTR src)
{
    while ((*dst++ = *src++) != 0) {
    }
}

static CHAR s32_lowerA(CHAR c)
{
    if (c >= 'A' && c <= 'Z') {
        return (CHAR)(c + ('a' - 'A'));
    }
    return c;
}

static WCHAR s32_lowerW(WCHAR c)
{
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

static WCHAR s32_upperW(WCHAR c)
{
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - ('a' - 'A'));
    }
    return c;
}

static int s32_strcmpW(LPCWSTR a, LPCWSTR b)
{
    while (*a && *a == *b) {
        a++;
        b++;
    }
    return (int)*a - (int)*b;
}

static int s32_strcmpiW(LPCWSTR a, LPCWSTR b)
{
    while (*a && s32_lowerW(*a) == s32_lowerW(*b)) {
        a++;
        b++;
    }
    return (int)s32_lowerW(*a) - (int)s32_lowerW(*b);
}

static void s32_strncpyW(LPWSTR dst, LPCWSTR src, UINT cch)
{
    UINT i = 0;
    if (cch == 0) {
        return;
    }
    while (i + 1u < cch && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

/* ============================================================================
 * 1. Item ID List (PIDL) routines (shell/shell32/idlist.cpp)
 * ============================================================================ */

WASM_EXPORT UINT ILGetSizeAndDepth(LPCITEMIDLIST pidl, DWORD *pdwDepth)
{
    DWORD dwDepth = 0;
    UINT cbTotal = 0;
    if (pidl) {
        cbTotal += sizeof(pidl->mkid.cb); /* Null terminator */
        while (pidl->mkid.cb) {
            cbTotal += pidl->mkid.cb;
            pidl = _ILNext(pidl);
            dwDepth++;
        }
    }

    if (pdwDepth) {
        *pdwDepth = dwDepth;
    }

    return cbTotal;
}

WASM_EXPORT UINT ILGetSize(LPCITEMIDLIST pidl)
{
    return ILGetSizeAndDepth(pidl, NULL);
}

WASM_EXPORT BOOL SHIsValidPidl(LPCITEMIDLIST pidl)
{
    LPCITEMIDLIST pidlIterate = pidl;
    UINT steps = 0;

    if (!pidl) {
        return FALSE;
    }
    while (pidlIterate->mkid.cb) {
        if (pidlIterate->mkid.cb < sizeof(USHORT)) {
            return FALSE;
        }
        if (++steps > 4096u) {
            return FALSE;
        }
        pidlIterate = _ILNext(pidlIterate);
    }
    return TRUE;
}

WASM_EXPORT LPITEMIDLIST ILGetNext(LPCITEMIDLIST pidl)
{
    LPITEMIDLIST pidlRet = NULL;
    if (pidl && pidl->mkid.cb) {
        pidlRet = _ILNext(pidl);
    }
    return pidlRet;
}

#define CBIDL_MIN  256u
#define CBIDL_INCL 256u

WASM_EXPORT LPITEMIDLIST ILCreate(void)
{
    return (LPITEMIDLIST)s32_alloc_zero(CBIDL_MIN);
}

WASM_EXPORT LPITEMIDLIST ILResize(LPITEMIDLIST pidl, UINT cbRequired, UINT cbExtra)
{
    if (pidl == NULL) {
        pidl = (LPITEMIDLIST)s32_alloc_zero(cbRequired + cbExtra);
    } else if (!cbExtra || s32_block_size(pidl) < cbRequired) {
        pidl = (LPITEMIDLIST)s32_realloc(pidl, cbRequired + cbExtra);
    }
    return pidl;
}

WASM_EXPORT LPITEMIDLIST ILAppendID(LPITEMIDLIST pidl, LPCSHITEMID pmkid, BOOL fAppend)
{
    UINT cbUsed;
    UINT cbRequired;

    if (!pmkid) {
        return pidl;
    }

    if (!pidl) {
        pidl = ILCreate();
        if (!pidl) {
            return NULL;
        }
    }

    cbUsed = ILGetSize(pidl);
    cbRequired = cbUsed + pmkid->cb;

    pidl = ILResize(pidl, cbRequired, CBIDL_INCL);
    if (!pidl) {
        return NULL;
    }

    if (fAppend) {
        s32_memmove(_ILSkip(pidl, cbUsed - sizeof(pidl->mkid.cb)), pmkid, pmkid->cb);
    } else {
        s32_memmove(_ILSkip(pidl, pmkid->cb), pidl, cbUsed);
        s32_memmove(pidl, pmkid, pmkid->cb);
    }

    _ILSkip(pidl, cbRequired - sizeof(pidl->mkid.cb))->mkid.cb = 0;
    return pidl;
}

WASM_EXPORT LPITEMIDLIST ILFindLastID(LPCITEMIDLIST pidl)
{
    LPCITEMIDLIST pidlLast = pidl;
    LPCITEMIDLIST pidlNext = pidl;

    if (pidl == NULL) {
        return NULL;
    }

    while (pidlNext->mkid.cb) {
        pidlLast = pidlNext;
        pidlNext = _ILNext(pidlLast);
    }

    return (LPITEMIDLIST)pidlLast;
}

WASM_EXPORT BOOL ILRemoveLastID(LPITEMIDLIST pidl)
{
    BOOL fRemoved = FALSE;

    if (pidl == NULL) {
        return FALSE;
    }

    if (pidl->mkid.cb) {
        LPITEMIDLIST pidlLast = ILFindLastID(pidl);
        pidlLast->mkid.cb = 0;
        fRemoved = TRUE;
    }

    return fRemoved;
}

WASM_EXPORT LPITEMIDLIST ILClone(LPCITEMIDLIST pidl)
{
    if (pidl) {
        UINT cb = ILGetSize(pidl);
        LPITEMIDLIST pidlRet = (LPITEMIDLIST)s32_alloc_zero(cb);
        if (pidlRet) {
            s32_memcpy(pidlRet, pidl, cb);
        }
        return pidlRet;
    }
    return NULL;
}

WASM_EXPORT LPITEMIDLIST ILCloneCB(LPCITEMIDLIST pidl, UINT cbPidl)
{
    UINT cb;
    LPITEMIDLIST pidlRet;

    if (!pidl) {
        return NULL;
    }
    cb = cbPidl + sizeof(pidl->mkid.cb);
    pidlRet = (LPITEMIDLIST)s32_alloc_zero(cb);
    if (pidlRet) {
        s32_memcpy(pidlRet, pidl, cbPidl);
        *(WORD *)((BYTE *)pidlRet + cbPidl) = 0;
    }
    return pidlRet;
}

WASM_EXPORT LPITEMIDLIST ILCloneUpTo(LPCITEMIDLIST pidl, LPCITEMIDLIST pidlUpTo)
{
    if (!pidl || !pidlUpTo || (const BYTE *)pidlUpTo < (const BYTE *)pidl) {
        return NULL;
    }
    return ILCloneCB(pidl, (UINT)((const BYTE *)pidlUpTo - (const BYTE *)pidl));
}

WASM_EXPORT LPITEMIDLIST ILCloneFirst(LPCITEMIDLIST pidl)
{
    if (!pidl) {
        return NULL;
    }
    return ILCloneCB(pidl, pidl->mkid.cb);
}

WASM_EXPORT BOOL ILIsEqual(LPCITEMIDLIST pidl1, LPCITEMIDLIST pidl2)
{
    DWORD dw1;
    DWORD dw2;
    UINT cb1;
    UINT cb2;

    if (pidl1 == pidl2) {
        return TRUE;
    }
    if (!pidl1 || !pidl2) {
        return FALSE;
    }

    cb1 = ILGetSizeAndDepth(pidl1, &dw1);
    cb2 = ILGetSizeAndDepth(pidl2, &dw2);
    if (dw1 == dw2 && cb1 == cb2 && s32_memcmp(pidl1, pidl2, cb1) == 0) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL ILIsParent(LPCITEMIDLIST pidlParent, LPCITEMIDLIST pidlBelow, BOOL fImmediate)
{
    LPCITEMIDLIST pidlParentT;
    LPCITEMIDLIST pidlBelowT;
    UINT cbPrefix;

    if (!pidlParent || !pidlBelow) {
        return FALSE;
    }

    for (pidlParentT = pidlParent, pidlBelowT = pidlBelow;
         !ILIsEmpty(pidlParentT);
         pidlParentT = _ILNext(pidlParentT), pidlBelowT = _ILNext(pidlBelowT)) {
        if (ILIsEmpty(pidlBelowT)) {
            return FALSE;
        }
    }

    if (fImmediate) {
        if (ILIsEmpty(pidlBelowT) || !ILIsEmpty(_ILNext(pidlBelowT))) {
            return FALSE;
        }
    }

    cbPrefix = (UINT)((UINT_PTR)pidlBelowT - (UINT_PTR)pidlBelow);
    {
        LPITEMIDLIST pidlPrefix = ILCloneCB(pidlBelow, cbPrefix);
        BOOL fRet = FALSE;
        if (pidlPrefix) {
            fRet = ILIsEqual(pidlParent, pidlPrefix);
            s32_free(pidlPrefix);
        }
        return fRet;
    }
}

WASM_EXPORT LPITEMIDLIST ILFindChild(LPCITEMIDLIST pidlParent, LPCITEMIDLIST pidlChild)
{
    if (ILIsParent(pidlParent, pidlChild, FALSE)) {
        while (!ILIsEmpty(pidlParent)) {
            pidlChild = _ILNext(pidlChild);
            pidlParent = _ILNext(pidlParent);
        }
        return (LPITEMIDLIST)pidlChild;
    }
    return NULL;
}

WASM_EXPORT LPITEMIDLIST ILCombine(LPCITEMIDLIST pidl1, LPCITEMIDLIST pidl2)
{
    UINT cb1;
    UINT cb2;
    LPITEMIDLIST pidlNew;

    if (!pidl1) {
        if (!pidl2) {
            return NULL;
        }
        return ILClone(pidl2);
    } else if (!pidl2) {
        return ILClone(pidl1);
    }

    cb1 = ILGetSize(pidl1) - sizeof(pidl1->mkid.cb);
    cb2 = ILGetSize(pidl2);

    pidlNew = (LPITEMIDLIST)s32_alloc_zero(cb1 + cb2);
    if (pidlNew) {
        s32_memcpy(pidlNew, pidl1, cb1);
        s32_memcpy((BYTE *)pidlNew + cb1, pidl2, cb2);
    }

    return pidlNew;
}

WASM_EXPORT void ILFree(LPITEMIDLIST pidl)
{
    if (pidl) {
        s32_free(pidl);
    }
}

WASM_EXPORT LPITEMIDLIST ILGlobalClone(LPCITEMIDLIST pidl)
{
    return ILClone(pidl);
}

WASM_EXPORT void ILGlobalFree(LPITEMIDLIST pidl)
{
    ILFree(pidl);
}

/* ============================================================================
 * 2. Command line parsing (shell/shell32/argvw.c)
 * ============================================================================ */

WASM_EXPORT void Parse_Cmdline(
    LPWSTR cmdstart,
    LPWSTR *argv,
    LPWSTR lpstr,
    INT *numargs,
    INT *numbytes)
{
    LPWSTR p;
    WCHAR c;
    INT inquote;
    INT copychar;
    WORD numslash;

    *numbytes = 0;
    *numargs = 1;

    p = cmdstart;
    if (argv) {
        *argv++ = lpstr;
    }

    if (*p == (WCHAR)'\"') {
        while ((*(++p) != (WCHAR)'\"') && (*p != 0)) {
            *numbytes += (INT)sizeof(WCHAR);
            if (lpstr) {
                *lpstr++ = *p;
            }
        }
        *numbytes += (INT)sizeof(WCHAR);
        if (lpstr) {
            *lpstr++ = 0;
        }
        if (*p == (WCHAR)'\"') {
            p++;
        }
    } else {
        do {
            *numbytes += (INT)sizeof(WCHAR);
            if (lpstr) {
                *lpstr++ = *p;
            }
            c = *p++;
        } while (c > (WCHAR)' ');

        if (c == 0) {
            p--;
        } else {
            if (lpstr) {
                *(lpstr - 1) = 0;
            }
        }
    }

    inquote = 0;

    for (;;) {
        if (*p) {
            while (*p == (WCHAR)' ' || *p == (WCHAR)'\t') {
                ++p;
            }
        }

        if (*p == 0) {
            break;
        }

        if (argv) {
            *argv++ = lpstr;
        }
        ++*numargs;

        for (;;) {
            copychar = 1;
            numslash = 0;
            while (*p == (WCHAR)'\\') {
                ++p;
                ++numslash;
            }
            if (*p == (WCHAR)'\"') {
                if ((numslash % 2u) == 0u) {
                    if (inquote) {
                        if (p[1] == (WCHAR)'\"') {
                            p++;
                        } else {
                            copychar = 0;
                        }
                    } else {
                        copychar = 0;
                    }
                    inquote = !inquote;
                }
                numslash /= 2u;
            }

            while (numslash--) {
                if (lpstr) {
                    *lpstr++ = (WCHAR)'\\';
                }
                *numbytes += (INT)sizeof(WCHAR);
            }

            if (*p == 0 || (!inquote && (*p == (WCHAR)' ' || *p == (WCHAR)'\t'))) {
                break;
            }

            if (copychar) {
                if (lpstr) {
                    *lpstr++ = *p;
                }
                *numbytes += (INT)sizeof(WCHAR);
            }
            ++p;
        }

        if (lpstr) {
            *lpstr++ = 0;
        }
        *numbytes += (INT)sizeof(WCHAR);
    }
}

WASM_EXPORT LPWSTR *CommandLineToArgvW(LPCWSTR lpCmdLine, INT *pNumArgs)
{
    static const WCHAR empty_prog[] = { 0 };
    LPWSTR *argv_U;
    LPWSTR cmdstart;
    INT numbytes;

    if (pNumArgs == NULL) {
        s32_set_last_error(ERROR_INVALID_PARAMETER);
        return NULL;
    }

    cmdstart = (!lpCmdLine || *lpCmdLine == 0)
        ? (LPWSTR)empty_prog
        : (LPWSTR)lpCmdLine;

    Parse_Cmdline(cmdstart, NULL, NULL, pNumArgs, &numbytes);

    argv_U = (LPWSTR *)s32_alloc_zero(
        (size_t)(*pNumArgs + 1) * sizeof(LPWSTR) + (size_t)numbytes);
    if (!argv_U) {
        s32_set_last_error(ERROR_NOT_ENOUGH_MEMORY);
        return NULL;
    }

    Parse_Cmdline(
        cmdstart,
        argv_U,
        (LPWSTR)((BYTE *)argv_U + (size_t)(*pNumArgs + 1) * sizeof(LPWSTR)),
        pNumArgs,
        &numbytes);

    return argv_U;
}

/* ============================================================================
 * 3. Shell string routines (shell/shell32/lstrfns.c)
 * ============================================================================ */

WASM_EXPORT LPWSTR StrEndNW(LPCWSTR lpStart, INT nBufSize)
{
    LPCWSTR lpEnd = lpStart + nBufSize;
    while (*lpStart && lpStart < lpEnd) {
        lpStart++;
    }
    return (LPWSTR)lpStart;
}

WASM_EXPORT LPSTR StrEndNA(LPCSTR lpStart, INT nBufSize)
{
    LPCSTR lpEnd = lpStart + nBufSize;
    while (*lpStart && lpStart < lpEnd) {
        lpStart++;
    }
    return (LPSTR)lpStart;
}

WASM_EXPORT INT Shell32_StrCpyNW(LPWSTR lpDest, LPWSTR lpSource, INT nBufSize)
{
    LPWSTR lpEnd;
    WCHAR cHold;

    if (nBufSize < 0) {
        return nBufSize;
    }

    lpEnd = StrEndNW(lpSource, nBufSize);
    cHold = *lpEnd;
    *lpEnd = 0;
    s32_strcpyW(lpDest, lpSource);
    *lpEnd = cHold;

    return (INT)(lpEnd - lpSource);
}

WASM_EXPORT INT Shell32_StrCpyNA(LPSTR lpDest, LPSTR lpSource, INT nBufSize)
{
    LPSTR lpEnd;
    CHAR cHold;

    if (nBufSize < 0) {
        return nBufSize;
    }

    lpEnd = StrEndNA(lpSource, nBufSize);
    cHold = *lpEnd;
    *lpEnd = '\0';
    s32_strcpyA(lpDest, lpSource);
    *lpEnd = cHold;

    return (INT)(lpEnd - lpSource);
}

WASM_EXPORT INT StrNCmpW(LPWSTR lpStr1, LPWSTR lpStr2, INT nChar)
{
    INT i;
    for (i = 0; i < nChar; i++) {
        if (!lpStr1[i] || !lpStr2[i]) {
            return (INT)lpStr1[i] - (INT)lpStr2[i];
        }
        if (lpStr1[i] != lpStr2[i]) {
            return (INT)lpStr1[i] - (INT)lpStr2[i];
        }
    }
    return 0;
}

WASM_EXPORT INT StrNCmpA(LPSTR lpStr1, LPSTR lpStr2, INT nChar)
{
    INT i;
    for (i = 0; i < nChar; i++) {
        if (!lpStr1[i] || !lpStr2[i]) {
            return (INT)(BYTE)lpStr1[i] - (INT)(BYTE)lpStr2[i];
        }
        if (lpStr1[i] != lpStr2[i]) {
            return (INT)(BYTE)lpStr1[i] - (INT)(BYTE)lpStr2[i];
        }
    }
    return 0;
}

WASM_EXPORT INT StrNCmpIW(LPWSTR lpStr1, LPWSTR lpStr2, INT nChar)
{
    INT i;
    for (i = 0; i < nChar; i++) {
        WCHAR c1 = s32_lowerW(lpStr1[i]);
        WCHAR c2 = s32_lowerW(lpStr2[i]);
        if (!c1 || !c2 || c1 != c2) {
            return (INT)c1 - (INT)c2;
        }
    }
    return 0;
}

WASM_EXPORT INT StrNCmpIA(LPSTR lpStr1, LPSTR lpStr2, INT nChar)
{
    INT i;
    for (i = 0; i < nChar; i++) {
        CHAR c1 = s32_lowerA(lpStr1[i]);
        CHAR c2 = s32_lowerA(lpStr2[i]);
        if (!c1 || !c2 || c1 != c2) {
            return (INT)(BYTE)c1 - (INT)(BYTE)c2;
        }
    }
    return 0;
}

WASM_EXPORT INT StrNCpyW(LPWSTR lpDest, LPWSTR lpSource, INT nChar)
{
    INT i;
    if (nChar < 0) {
        return nChar;
    }
    for (i = 0; i < nChar; i++) {
        if (!lpSource[i]) {
            break;
        }
        lpDest[i] = lpSource[i];
    }
    lpDest[i] = 0;
    return i;
}

WASM_EXPORT INT StrNCpyA(LPSTR lpDest, LPSTR lpSource, INT nChar)
{
    INT i;
    if (nChar < 0) {
        return nChar;
    }
    for (i = 0; i < nChar; i++) {
        if (!lpSource[i]) {
            break;
        }
        lpDest[i] = lpSource[i];
    }
    lpDest[i] = '\0';
    return i;
}

WASM_EXPORT LPWSTR StrRStrW(LPWSTR lpSource, LPWSTR lpLast, LPWSTR lpSrch)
{
    INT iLen = s32_strlenW(lpSrch);

    if (!lpLast) {
        lpLast = lpSource + s32_strlenW(lpSource);
    }

    for (;;) {
        if (lpLast == lpSource) {
            return NULL;
        }
        --lpLast;
        if (!StrNCmpW(lpLast, lpSrch, iLen)) {
            return lpLast;
        }
    }
}

WASM_EXPORT LPSTR StrRStrA(LPSTR lpSource, LPSTR lpLast, LPSTR lpSrch)
{
    INT iLen = s32_strlenA(lpSrch);

    if (!lpLast) {
        lpLast = lpSource + s32_strlenA(lpSource);
    }

    for (;;) {
        if (lpLast == lpSource) {
            return NULL;
        }
        --lpLast;
        if (!StrNCmpA(lpLast, lpSrch, iLen)) {
            return lpLast;
        }
    }
}

/* ============================================================================
 * 4. Path routines (shell/shell32/path.c + shell32.src ordinals)
 * ============================================================================ */

static BOOL s32_is_alphaW(WCHAR c)
{
    return (c >= (WCHAR)'A' && c <= (WCHAR)'Z') ||
           (c >= (WCHAR)'a' && c <= (WCHAR)'z');
}

static BOOL s32_is_digitW(WCHAR c)
{
    return (c >= (WCHAR)'0' && c <= (WCHAR)'9');
}

static UINT s32_path_get_char_typeW(WCHAR ch)
{
    if (ch < 0x20u) {
        return GCT_INVALID;
    }
    switch (ch) {
        case '\\':
        case '/':
        case ':':
            return GCT_SEPARATOR;
        case '*':
        case '?':
            return GCT_WILD;
        case '"':
        case '<':
        case '>':
        case '|':
            return GCT_INVALID;
        case ' ':
            return GCT_LFNCHAR;
        case ';':
        case ',':
        case '=':
        case '+':
        case '[':
        case ']':
            return GCT_LFNCHAR;
        default:
            return GCT_LFNCHAR | GCT_SHORTCHAR;
    }
}

WASM_EXPORT INT PathGetDriveNumber(LPCWSTR pszPath)
{
    if (!pszPath) {
        return -1;
    }
    if (s32_is_alphaW(pszPath[0]) && pszPath[1] == (WCHAR)':') {
        return (INT)(s32_lowerW(pszPath[0]) - (WCHAR)'a');
    }
    return -1;
}

WASM_EXPORT BOOL PathIsRoot(LPCWSTR pszPath)
{
    if (!pszPath || !*pszPath) {
        return FALSE;
    }
    if (pszPath[0] == (WCHAR)'\\' && pszPath[1] == 0) {
        return TRUE;
    }
    if (s32_is_alphaW(pszPath[0]) && pszPath[1] == (WCHAR)':' &&
        pszPath[2] == (WCHAR)'\\' && pszPath[3] == 0) {
        return TRUE;
    }
    if (pszPath[0] == (WCHAR)'\\' && pszPath[1] == (WCHAR)'\\') {
        LPCWSTR p = pszPath + 2;
        int slashes = 0;
        if (*p == 0 || *p == (WCHAR)'\\') {
            return FALSE;
        }
        while (*p) {
            if (*p == (WCHAR)'\\') {
                slashes++;
                if (slashes > 1 || p[1] == 0 || p[1] == (WCHAR)'\\') {
                    return FALSE;
                }
            }
            p++;
        }
        return slashes <= 1 ? TRUE : FALSE;
    }
    return FALSE;
}

WASM_EXPORT BOOL PathIsUNC(LPCWSTR pszPath)
{
    if (!pszPath) {
        return FALSE;
    }
    return (pszPath[0] == (WCHAR)'\\' && pszPath[1] == (WCHAR)'\\') ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsRelative(LPCWSTR pszPath)
{
    if (!pszPath || !*pszPath) {
        return TRUE;
    }
    if (pszPath[0] == (WCHAR)'\\') {
        return FALSE;
    }
    if (PathGetDriveNumber(pszPath) != -1 && pszPath[2] == (WCHAR)'\\') {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT LPWSTR PathFindExtension(LPCWSTR pszPath)
{
    LPCWSTR pszDot = NULL;
    if (!pszPath) {
        return NULL;
    }
    while (*pszPath) {
        switch (*pszPath) {
            case '.':
                pszDot = pszPath;
                break;
            case '\\':
            case ' ':
                pszDot = NULL;
                break;
            default:
                break;
        }
        pszPath++;
    }
    return pszDot ? (LPWSTR)pszDot : (LPWSTR)pszPath;
}

WASM_EXPORT void PathRemoveExtension(LPWSTR pszPath)
{
    LPWSTR pszExt = PathFindExtension(pszPath);
    if (pszExt && *pszExt) {
        *pszExt = 0;
    }
}

WASM_EXPORT LPWSTR PathFindFileName(LPCWSTR pszPath)
{
    LPCWSTR pT;
    if (!pszPath) {
        return NULL;
    }
    for (pT = pszPath; *pszPath; pszPath++) {
        if ((*pszPath == (WCHAR)'\\' || *pszPath == (WCHAR)':' || *pszPath == (WCHAR)'/') &&
            pszPath[1] && pszPath[1] != (WCHAR)'\\' && pszPath[1] != (WCHAR)'/') {
            pT = pszPath + 1;
        }
    }
    return (LPWSTR)pT;
}

WASM_EXPORT void PathStripPath(LPWSTR pszPath)
{
    LPWSTR pszName;
    if (!pszPath) {
        return;
    }
    pszName = PathFindFileName(pszPath);
    if (pszName != pszPath) {
        s32_memmove(pszPath, pszName, (size_t)(s32_strlenW(pszName) + 1) * sizeof(WCHAR));
    }
}

WASM_EXPORT LPWSTR PathAddBackslash(LPWSTR pszPath)
{
    INT len;
    if (!pszPath) {
        return NULL;
    }
    len = s32_strlenW(pszPath);
    if (len == 0) {
        return pszPath;
    }
    if (pszPath[len - 1] != (WCHAR)'\\') {
        if ((UINT)len + 1u >= MAX_PATH) {
            return NULL;
        }
        pszPath[len] = (WCHAR)'\\';
        pszPath[len + 1] = 0;
        return pszPath + len + 1;
    }
    return pszPath + len;
}

WASM_EXPORT LPWSTR PathRemoveBackslash(LPWSTR pszPath)
{
    INT len;
    LPWSTR pEnd;
    if (!pszPath) {
        return NULL;
    }
    len = s32_strlenW(pszPath);
    pEnd = pszPath + len;
    if (len > 0 && pszPath[len - 1] == (WCHAR)'\\' && !PathIsRoot(pszPath)) {
        pEnd--;
        *pEnd = 0;
    }
    return pEnd;
}

WASM_EXPORT void PathRemoveBlanks(LPWSTR pszString)
{
    LPWSTR pStart;
    LPWSTR pEnd;

    if (!pszString) {
        return;
    }

    pStart = pszString;
    while (*pStart == (WCHAR)' ' || *pStart == (WCHAR)'\t') {
        pStart++;
    }
    if (pStart != pszString) {
        s32_memmove(pszString, pStart, (size_t)(s32_strlenW(pStart) + 1) * sizeof(WCHAR));
    }

    pEnd = pszString + s32_strlenW(pszString);
    while (pEnd > pszString && (pEnd[-1] == (WCHAR)' ' || pEnd[-1] == (WCHAR)'\t')) {
        pEnd--;
    }
    *pEnd = 0;
}

WASM_EXPORT void PathQuoteSpaces(LPWSTR pszPath)
{
    INT len;
    BOOL has_space = FALSE;
    INT i;

    if (!pszPath) {
        return;
    }
    len = s32_strlenW(pszPath);
    if (len == 0 || (pszPath[0] == (WCHAR)'\"' && pszPath[len - 1] == (WCHAR)'\"')) {
        return;
    }
    for (i = 0; i < len; i++) {
        if (pszPath[i] == (WCHAR)' ') {
            has_space = TRUE;
            break;
        }
    }
    if (!has_space || (UINT)len + 2u >= MAX_PATH) {
        return;
    }
    s32_memmove(pszPath + 1, pszPath, (size_t)len * sizeof(WCHAR));
    pszPath[0] = (WCHAR)'\"';
    pszPath[len + 1] = (WCHAR)'\"';
    pszPath[len + 2] = 0;
}

WASM_EXPORT void PathUnquoteSpaces(LPWSTR pszPath)
{
    INT len;
    if (!pszPath) {
        return;
    }
    len = s32_strlenW(pszPath);
    if (len >= 2 && pszPath[0] == (WCHAR)'\"' && pszPath[len - 1] == (WCHAR)'\"') {
        pszPath[len - 1] = 0;
        s32_memmove(pszPath, pszPath + 1, (size_t)(len - 1) * sizeof(WCHAR));
    }
}

WASM_EXPORT LPWSTR PathGetExtension(LPCWSTR pszPath, LPWSTR pszExtension, INT cchExt)
{
    LPWSTR pszExt = PathFindExtension(pszPath);
    (void)pszExtension;
    (void)cchExt;

    if (pszExt && *pszExt) {
        pszExt += 1;
    }
    return pszExt;
}

WASM_EXPORT BOOL PathTruncateKeepExtension(LPCWSTR pszDir, LPWSTR pszSpec, INT iTruncLimit)
{
    LPWSTR pszExt = PathFindExtension(pszSpec);

    if (pszExt) {
        INT cchExt = s32_strlenW(pszExt);
        INT cchSpec = (INT)(pszExt - pszSpec) + cchExt;
        INT cchKeep = (INT)MAX_PATH - s32_strlenW(pszDir) - 5;

        if ((cchSpec > cchKeep) && (cchKeep >= iTruncLimit) && (cchKeep > cchExt)) {
            s32_memmove(pszSpec + cchKeep - cchExt, pszExt, (size_t)(cchExt + 1) * sizeof(WCHAR));
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT INT PathCleanupSpec(LPCWSTR pszDir, LPWSTR pszSpec)
{
    LPWSTR pszNext;
    LPWSTR pszCur;
    /* LFN drives by default; pass NULL pszDir to test short 8.3 mode. */
    UINT uMatch = pszDir ? GCT_LFNCHAR : GCT_SHORTCHAR;
    INT iRet = 0;
    LPWSTR pszPrevDot = NULL;

    for (pszCur = pszNext = pszSpec; *pszNext; ) {
        if (s32_path_get_char_typeW(*pszNext) & uMatch) {
            *pszCur = *pszNext;
            if (uMatch == GCT_SHORTCHAR && *pszCur == (WCHAR)'.') {
                if (pszPrevDot) {
                    *pszPrevDot = (WCHAR)'-';
                    iRet |= PCS_REPLACEDCHAR;
                }
                pszPrevDot = pszCur;
            }
            pszNext++;
            pszCur++;
        } else {
            switch (*pszNext) {
                case '/':
                case ' ':
                    *pszCur = (WCHAR)'-';
                    pszCur++;
                    iRet |= PCS_REPLACEDCHAR;
                    break;
                default:
                    iRet |= PCS_REMOVEDCHAR;
                    break;
            }
            pszNext++;
        }
    }
    *pszCur = 0;

    if (uMatch == GCT_SHORTCHAR) {
        INT i = 8;
        for (pszCur = pszNext = pszSpec; *pszNext; pszNext++) {
            if (*pszNext == (WCHAR)'.') {
                i = 4;
            }
            if (i > 0) {
                *pszCur++ = s32_upperW(*pszNext);
                i--;
            } else {
                iRet |= PCS_TRUNCATED;
            }
        }
        *pszCur = 0;
    } else {
        if (pszDir && (UINT)(s32_strlenW(pszDir) + s32_strlenW(pszSpec)) > MAX_PATH - 1u) {
            iRet |= PCS_PATHTOOLONG | PCS_FATAL;
        }
    }
    return iRet;
}

WASM_EXPORT INT PathCleanupSpecEx(LPCWSTR pszDir, LPWSTR pszSpec)
{
    INT iRet = PathCleanupSpec(pszDir, pszSpec);
    if (iRet & (PCS_PATHTOOLONG | PCS_FATAL)) {
        if (PathTruncateKeepExtension(pszDir, pszSpec, 30)) {
            iRet |= PCS_TRUNCATED;
            iRet &= ~(PCS_PATHTOOLONG | PCS_FATAL);
        }
    }
    return iRet;
}

WASM_EXPORT BOOL PathIsWild(LPCWSTR pszPath)
{
    if (!pszPath) {
        return FALSE;
    }
    while (*pszPath) {
        if (*pszPath == (WCHAR)'?' || *pszPath == (WCHAR)'*') {
            return TRUE;
        }
        pszPath++;
    }
    return FALSE;
}

WASM_EXPORT BOOL OnExtList(LPCWSTR pszExtList, LPCWSTR pszExt)
{
    for (; *pszExtList; pszExtList += s32_strlenW(pszExtList) + 1) {
        if (!s32_strcmpiW(pszExt, pszExtList)) {
            return TRUE;
        }
    }
    return FALSE;
}

/* Matches shell/shell32/path.c line 851: BINARY_EXE_OFFSET = 20 */
#define BINARY_EXE_OFFSET 20
static const WCHAR c_achExes[] = {
    '.','c','m','d',0,
    '.','b','a','t',0,
    '.','p','i','f',0,
    '.','s','c','f',0,
    '.','e','x','e',0,
    '.','c','o','m',0,
    '.','s','c','r',0,
    0
};

WASM_EXPORT BOOL PathIsBinaryExe(LPCWSTR szFile)
{
    return OnExtList(c_achExes + BINARY_EXE_OFFSET, PathFindExtension(szFile));
}

WASM_EXPORT BOOL PathIsExe(LPCWSTR szFile)
{
    return OnExtList(c_achExes, PathFindExtension(szFile));
}

WASM_EXPORT BOOL PathIsLnk(LPCWSTR szFile)
{
    static const WCHAR szLnk[] = { '.','l','n','k',0 };
    if (szFile) {
        LPCWSTR lpszExt = PathFindExtension(szFile);
        return s32_strcmpiW(szLnk, lpszExt) == 0;
    }
    return FALSE;
}

WASM_EXPORT BOOL PathIsInvalid(LPCWSTR pszName)
{
    static const WCHAR p_nul[] = { 'N','U','L',0 };
    static const WCHAR p_prn[] = { 'P','R','N',0 };
    static const WCHAR p_con[] = { 'C','O','N',0 };
    static const WCHAR p_aux[] = { 'A','U','X',0 };
    static const WCHAR p_lpt[] = { 'L','P','T',0 };
    static const WCHAR p_com[] = { 'C','O','M',0 };
    static const WCHAR *const rgszPorts3[] = { p_nul, p_prn, p_con, p_aux };
    static const WCHAR *const rgszPorts4[] = { p_lpt, p_com };

    WCHAR sz[7];
    DWORD cch;
    INT iMax;
    const WCHAR *const *rgszPorts;

    if (!pszName) {
        return FALSE;
    }

    s32_strncpyW(sz, pszName, 7u);
    PathRemoveExtension(sz);
    cch = (DWORD)s32_strlenW(sz);

    iMax = 4;
    rgszPorts = rgszPorts3;
    if (cch == 4u && s32_is_digitW(sz[3])) {
        iMax = 2;
        rgszPorts = rgszPorts4;
        sz[3] = 0;
        cch = 3u;
    }

    if (cch == 3u) {
        INT i;
        for (i = 0; i < iMax; i++) {
            if (!s32_strcmpiW(rgszPorts[i], sz)) {
                return TRUE;
            }
        }
    }
    return FALSE;
}

/* ============================================================================
 * 5. Hash item table (shell/shell32/hash.c)
 * ============================================================================ */

#define DEF_HASH_BUCKET_COUNT 71u

typedef struct _HashItem *PHASHITEM;

typedef struct _HashItem {
    PHASHITEM phiNext;
    WORD      wCount;
    WORD      cchLen;
    WCHAR     szName[1];
} HASHITEM;

struct _HashTable {
    UINT      uBuckets;
    UINT      uItems;
    UINT      cbExtra;
    LPCWSTR   pszHTCache;
    PHASHITEM ahiBuckets[1];
};

#define HIFROMSZ(sz) \
    ((PHASHITEM)((BYTE *)(sz) - offsetof(HASHITEM, szName)))
#define HIDATAPTR(pht, sz) \
    ((void *)(((BYTE *)HIFROMSZ(sz)) - ((pht) ? (pht)->cbExtra : 0u)))
#define HIDATAARRAY(pht, sz) \
    ((DWORD_PTR *)HIDATAPTR((pht), (sz)))

#define LOOKUPHASHITEM 0
#define ADDHASHITEM    1
#define DELETEHASHITEM 2
#define PURGEHASHITEM  3

static const WCHAR c_szHTNil[] = { 0 };
static HHASHTABLE g_hHashTable = NULL;

/* Paul Larson / J. Zobel hash function (shell/shell32/hash.c line 136). */
WASM_EXPORT ULONG _CalculateHashKey(LPCWSTR pszName, WORD *pcch)
{
    UINT HashKey = 314159269u;
    const WCHAR *pC = pszName;

    for (; *pC; pC++) {
        HashKey ^= (HashKey << 11) + (HashKey << 5) + (HashKey >> 2) + (UINT)*pC;
    }

    if (pcch) {
        *pcch = (WORD)(pC - pszName);
    }

    return (ULONG)(HashKey & 0x7FFFFFFFu);
}

static PHASHITEM _AllocHashItem(PHASHTABLE pht, DWORD cchName)
{
    BYTE *mem = (BYTE *)s32_alloc_zero(
        sizeof(HASHITEM) + ((size_t)cchName * sizeof(WCHAR)) + pht->cbExtra);
    if (mem) {
        mem += pht->cbExtra;
    }
    return (PHASHITEM)mem;
}

static void _FreeHashItem(PHASHTABLE pht, PHASHITEM phi)
{
    s32_free((BYTE *)phi - pht->cbExtra);
}

static PHASHTABLE _CreateHashTable(UINT uBuckets, UINT cbExtra)
{
    PHASHTABLE pht;
    if (uBuckets == 0u) {
        uBuckets = DEF_HASH_BUCKET_COUNT;
    }
    pht = (PHASHTABLE)s32_alloc_zero(
        sizeof(struct _HashTable) + ((size_t)uBuckets * sizeof(PHASHITEM)));
    if (pht) {
        pht->uBuckets = uBuckets;
        pht->cbExtra = (cbExtra + (UINT)sizeof(DWORD_PTR) - 1u) &
                       ~((UINT)sizeof(DWORD_PTR) - 1u);
        pht->pszHTCache = c_szHTNil;
    }
    return pht;
}

static void _GrowTable(HHASHTABLE hht)
{
    PHASHTABLE pht = *hht;
    PHASHTABLE phtNew = _CreateHashTable((pht->uBuckets * 2u) - 1u, pht->cbExtra);

    if (phtNew) {
        UINT i;
        for (i = 0; i < pht->uBuckets; i++) {
            PHASHITEM phi;
            PHASHITEM phiNext;
            for (phi = pht->ahiBuckets[i]; phi; phi = phiNext) {
                ULONG uBucket = _CalculateHashKey(phi->szName, NULL) % phtNew->uBuckets;
                phiNext = phi->phiNext;
                phi->phiNext = phtNew->ahiBuckets[uBucket];
                phtNew->ahiBuckets[uBucket] = phi;
                phtNew->uItems++;
            }
        }
        s32_free(pht);
        *hht = phtNew;
    }
}

WASM_EXPORT HHASHTABLE CreateHashItemTable(UINT uBuckets, UINT cbExtra)
{
    HHASHTABLE hht = NULL;
    PHASHTABLE pht = _CreateHashTable(uBuckets, cbExtra);

    if (pht) {
        hht = (HHASHTABLE)s32_alloc_zero(sizeof(PHASHTABLE));
        if (hht) {
            *hht = pht;
        } else {
            s32_free(pht);
        }
    }
    return hht;
}

static HHASHTABLE s32_get_global_hash_table(void)
{
    if (!g_hHashTable) {
        g_hHashTable = CreateHashItemTable(0u, 0u);
    }
    return g_hHashTable;
}

static LPCWSTR LookupItemInHashTable(HHASHTABLE hht, LPCWSTR pszName, INT iOp)
{
    UINT uBucket;
    WORD cchName;
    PHASHITEM phi;
    PHASHITEM phiPrev;
    PHASHTABLE pht;

    pht = hht ? *hht : NULL;
    if (pht == NULL) {
        hht = s32_get_global_hash_table();
        if (hht) {
            pht = *hht;
        }
        if (pht == NULL) {
            return NULL;
        }
    }

    if (*pszName == *pht->pszHTCache && iOp == LOOKUPHASHITEM) {
        if (pht->pszHTCache != c_szHTNil && s32_strcmpW(pszName, pht->pszHTCache) == 0) {
            return pht->pszHTCache;
        }
    }

    uBucket = _CalculateHashKey(pszName, &cchName) % pht->uBuckets;

    phiPrev = NULL;
    phi = pht->ahiBuckets[uBucket];

    while (phi) {
        if (phi->cchLen == cchName && s32_strcmpW(pszName, phi->szName) == 0) {
            break;
        }
        phiPrev = phi;
        phi = phi->phiNext;
    }

    switch (iOp) {
        case ADDHASHITEM:
            if (phi) {
                phi->wCount++;
            } else {
                phi = _AllocHashItem(pht, cchName);
                if (phi != NULL) {
                    phi->wCount = 1u;
                    phi->cchLen = cchName;
                    s32_strcpyW(phi->szName, pszName);
                    phi->phiNext = pht->ahiBuckets[uBucket];
                    pht->ahiBuckets[uBucket] = phi;
                    pht->uItems++;
                    if (pht->uItems > pht->uBuckets) {
                        _GrowTable(hht);
                        pht = *hht;
                    }
                }
            }
            break;

        case PURGEHASHITEM:
        case DELETEHASHITEM:
            if (phi && ((iOp == PURGEHASHITEM) || (--phi->wCount == 0u))) {
                if (phiPrev != NULL) {
                    phiPrev->phiNext = phi->phiNext;
                } else {
                    pht->ahiBuckets[uBucket] = phi->phiNext;
                }
                _FreeHashItem(pht, phi);
                phi = NULL;
                pht->uItems--;
            }
            break;

        default:
            break;
    }

    pht->pszHTCache = phi ? phi->szName : c_szHTNil;
    return phi ? phi->szName : NULL;
}

WASM_EXPORT LPCWSTR FindHashItem(HHASHTABLE hht, LPCWSTR lpszStr)
{
    return LookupItemInHashTable(hht, lpszStr, LOOKUPHASHITEM);
}

WASM_EXPORT LPCWSTR AddHashItem(HHASHTABLE hht, LPCWSTR lpszStr)
{
    return LookupItemInHashTable(hht, lpszStr, ADDHASHITEM);
}

WASM_EXPORT LPCWSTR DeleteHashItem(HHASHTABLE hht, LPCWSTR lpszStr)
{
    return LookupItemInHashTable(hht, lpszStr, DELETEHASHITEM);
}

WASM_EXPORT LPCWSTR PurgeHashItem(HHASHTABLE hht, LPCWSTR lpszStr)
{
    return LookupItemInHashTable(hht, lpszStr, PURGEHASHITEM);
}

WASM_EXPORT void SetHashItemData(HHASHTABLE hht, LPCWSTR sz, INT n, DWORD_PTR dwData)
{
    PHASHTABLE pht = hht ? *hht : NULL;
    if ((pht != NULL) && sz && (n >= 0) &&
        (n < (INT)(pht->cbExtra / sizeof(DWORD_PTR)))) {
        HIDATAARRAY(pht, sz)[n] = dwData;
    }
}

WASM_EXPORT DWORD_PTR GetHashItemData(HHASHTABLE hht, LPCWSTR sz, INT n)
{
    PHASHTABLE pht = hht ? *hht : NULL;
    if ((pht != NULL) && sz && (n >= 0) &&
        (n < (INT)(pht->cbExtra / sizeof(DWORD_PTR)))) {
        return HIDATAARRAY(pht, sz)[n];
    }
    return 0u;
}

WASM_EXPORT void *GetHashItemDataPtr(HHASHTABLE hht, LPCWSTR sz)
{
    PHASHTABLE pht = hht ? *hht : NULL;
    return (pht && sz) ? HIDATAPTR(pht, sz) : NULL;
}

WASM_EXPORT void EnumHashItems(HHASHTABLE hht, HASHITEMCALLBACK callback, DWORD_PTR dwParam)
{
    PHASHTABLE pht = hht ? *hht : NULL;
    if (!pht && g_hHashTable) {
        pht = *g_hHashTable;
    }
    if (pht && callback) {
        UINT i;
        for (i = 0; i < pht->uBuckets; i++) {
            PHASHITEM phi = pht->ahiBuckets[i];
            while (phi) {
                PHASHITEM phiNext = phi->phiNext;
                callback(hht, phi->szName, phi->wCount, dwParam);
                phi = phiNext;
            }
        }
    }
}

static void _DestroyHashItemCb(HHASHTABLE hht, LPCWSTR sz, UINT usage, DWORD_PTR param)
{
    (void)usage;
    (void)param;
    if (hht && *hht) {
        _FreeHashItem(*hht, HIFROMSZ(sz));
    }
}

WASM_EXPORT void DestroyHashItemTable(HHASHTABLE hht)
{
    PHASHTABLE pht = hht ? *hht : NULL;
    if (pht == NULL) {
        if (g_hHashTable) {
            pht = *g_hHashTable;
            hht = g_hHashTable;
            g_hHashTable = NULL;
        }
    }
    if (pht) {
        EnumHashItems(hht, _DestroyHashItemCb, 0u);
        s32_free(pht);
    }
    if (hht) {
        s32_free(hht);
    }
}

/* ============================================================================
 * 6. Drag-and-drop HDROP query routines (shell/shell32/rdrag.c)
 * ============================================================================ */

WASM_EXPORT BOOL DragQueryPoint(HDROP hDrop, POINT *ppt)
{
    DROPFILES *lpdfs = (DROPFILES *)hDrop;
    if (!lpdfs || !ppt) {
        return FALSE;
    }
    if ((lpdfs->pFiles & 0xFFFFu) == sizeof(DROPFILES16)) {
        DROPFILES16 *pdf16 = (DROPFILES16 *)lpdfs;
        ppt->x = (LONG)pdf16->x;
        ppt->y = (LONG)pdf16->y;
        return !pdf16->fNC;
    }
    ppt->x = lpdfs->pt.x;
    ppt->y = lpdfs->pt.y;
    return !lpdfs->fNC;
}

WASM_EXPORT UINT DragQueryFileAorW(
    HDROP hDrop,
    UINT iFile,
    void *lpFile,
    UINT cb,
    BOOL fNeedAnsi,
    BOOL fShorten)
{
    DROPFILES *lpdfs = (DROPFILES *)hDrop;
    UINT i;
    (void)fShorten;

    if (!lpdfs) {
        return 0u;
    }

    if ((lpdfs->pFiles & 0xFFFFu) == sizeof(DROPFILES) && lpdfs->fWide) {
        LPCWSTR lpList = (LPCWSTR)((const BYTE *)lpdfs + lpdfs->pFiles);
        UINT len;

        for (i = 0u; (iFile == (UINT)-1 || i != iFile) && *lpList; i++) {
            while (*lpList++) {
            }
        }
        if (iFile == (UINT)-1) {
            return i;
        }
        len = (UINT)s32_strlenW(lpList);
        if (!len || !cb || !lpFile) {
            return len;
        }
        if (fNeedAnsi) {
            LPSTR dst = (LPSTR)lpFile;
            UINT copy = (len < cb - 1u) ? len : (cb - 1u);
            for (i = 0u; i < copy; i++) {
                dst[i] = (CHAR)(lpList[i] < 0x80u ? lpList[i] : '?');
            }
            dst[copy] = '\0';
            return copy;
        } else {
            LPWSTR dst = (LPWSTR)lpFile;
            UINT copy = (len < cb - 1u) ? len : (cb - 1u);
            for (i = 0u; i < copy; i++) {
                dst[i] = lpList[i];
            }
            dst[copy] = 0;
            return copy;
        }
    } else {
        DWORD offset = ((lpdfs->pFiles & 0xFFFFu) == sizeof(DROPFILES16))
            ? (DWORD)sizeof(DROPFILES16)
            : lpdfs->pFiles;
        LPCSTR lpList = (LPCSTR)((const BYTE *)lpdfs + offset);
        UINT len;

        for (i = 0u; (iFile == (UINT)-1 || i != iFile) && *lpList; i++) {
            while (*lpList++) {
            }
        }
        if (iFile == (UINT)-1) {
            return i;
        }
        len = (UINT)s32_strlenA(lpList);
        if (!len || !cb || !lpFile) {
            return len;
        }
        if (fNeedAnsi) {
            LPSTR dst = (LPSTR)lpFile;
            UINT copy = (len < cb - 1u) ? len : (cb - 1u);
            for (i = 0u; i < copy; i++) {
                dst[i] = lpList[i];
            }
            dst[copy] = '\0';
            return copy;
        } else {
            LPWSTR dst = (LPWSTR)lpFile;
            UINT copy = (len < cb - 1u) ? len : (cb - 1u);
            for (i = 0u; i < copy; i++) {
                dst[i] = (WCHAR)(BYTE)lpList[i];
            }
            dst[copy] = 0;
            return copy;
        }
    }
}

WASM_EXPORT UINT DragQueryFileA(HDROP hDrop, UINT iFile, LPSTR lpszFile, UINT cch)
{
    return DragQueryFileAorW(hDrop, iFile, lpszFile, cch, TRUE, FALSE);
}

WASM_EXPORT UINT DragQueryFileW(HDROP hDrop, UINT iFile, LPWSTR lpszFile, UINT cch)
{
    return DragQueryFileAorW(hDrop, iFile, lpszFile, cch, FALSE, FALSE);
}

WASM_EXPORT void DragFinish(HDROP hDrop)
{
    if (hDrop && s32_ptr_in_arena(hDrop)) {
        s32_free(hDrop);
    }
}

/* ============================================================================
 * 7. Yes/No directory list (shell/shell32/ynlist.c)
 * ============================================================================ */

#define YNLIST_ALLOC (2u * MAX_PATH * sizeof(WCHAR))

WASM_EXPORT void CreateYesNoList(PYNLIST pynl)
{
    if (pynl) {
        s32_memset(pynl, 0, sizeof(*pynl));
    }
}

WASM_EXPORT void DestroyYesNoList(PYNLIST pynl)
{
    if (!pynl) {
        return;
    }
    if (pynl->dlYes.pszzList) {
        s32_free(pynl->dlYes.pszzList);
    }
    if (pynl->dlNo.pszzList) {
        s32_free(pynl->dlNo.pszzList);
    }
    s32_memset(pynl, 0, sizeof(*pynl));
}

WASM_EXPORT BOOL IsPathOfItem(LPCWSTR pszPath, LPCWSTR pszItem)
{
    while (*pszPath) {
        if (*pszPath != *pszItem) {
            return FALSE;
        }
        pszPath++;
        pszItem++;
    }
    return (*pszItem == (WCHAR)'\\') || (*pszItem == 0);
}

WASM_EXPORT BOOL IsInDirList(PDIRLIST pdl, LPCWSTR pszItem)
{
    LPWSTR pszzList;

    if (pdl->fEverythingInList) {
        return TRUE;
    }
    if (pdl->pszzList == NULL) {
        return FALSE;
    }

    pszzList = pdl->pszzList;
    while (*pszzList) {
        if (IsPathOfItem(pszzList, pszItem)) {
            return TRUE;
        }
        pszzList += s32_strlenW(pszzList) + 1;
    }
    return FALSE;
}

WASM_EXPORT BOOL IsInYesList(PYNLIST pynl, LPCWSTR pszItem)
{
    return IsInDirList(&pynl->dlYes, pszItem);
}

WASM_EXPORT BOOL IsInNoList(PYNLIST pynl, LPCWSTR pszItem)
{
    return IsInDirList(&pynl->dlNo, pszItem);
}

WASM_EXPORT void AddToDirList(PDIRLIST pdl, LPCWSTR pszItem)
{
    UINT cchItem;

    if (IsInDirList(pdl, pszItem)) {
        return;
    }

    if (pdl->pszzList == NULL) {
        pdl->pszzList = (LPWSTR)s32_alloc_zero(YNLIST_ALLOC);
        if (pdl->pszzList == NULL) {
            return;
        }
        pdl->cbAlloc = YNLIST_ALLOC;
        pdl->cchUsed = 1u;
    }

    cchItem = (UINT)s32_strlenW(pszItem) + 1u;
    if (cchItem * sizeof(WCHAR) >= YNLIST_ALLOC) {
        return;
    }

    if (cchItem * sizeof(WCHAR) > pdl->cbAlloc - (pdl->cchUsed * sizeof(WCHAR))) {
        LPWSTR pszzNew = (LPWSTR)s32_realloc(pdl->pszzList, pdl->cbAlloc + YNLIST_ALLOC);
        if (pszzNew == NULL) {
            return;
        }
        pdl->pszzList = pszzNew;
        pdl->cbAlloc += YNLIST_ALLOC;
    }

    s32_strcpyW(&pdl->pszzList[pdl->cchUsed - 1u], pszItem);
    pdl->cchUsed += cchItem;
    pdl->pszzList[pdl->cchUsed - 1u] = 0;
}

WASM_EXPORT void AddToYesList(PYNLIST pynl, LPCWSTR pszItem)
{
    AddToDirList(&pynl->dlYes, pszItem);
}

WASM_EXPORT void AddToNoList(PYNLIST pynl, LPCWSTR pszItem)
{
    AddToDirList(&pynl->dlNo, pszItem);
}

WASM_EXPORT void SetYesToAll(PYNLIST pynl)
{
    if (pynl) {
        pynl->dlYes.fEverythingInList = TRUE;
    }
}
