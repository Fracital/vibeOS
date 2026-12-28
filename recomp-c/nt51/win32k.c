/*
 * NT 5.1 (Windows XP) win32k.sys core kernel-mode GDI/USER routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/internal/windows/inc/ntgdistr.h:
 *       OBJTYPE constants (DEF_TYPE..MAX_TYPE), GDI handle bitfield layout
 *       (INDEX_BITS=16, TYPE_BITS=5, ALTTYPE_BITS=2, STOCK_BITS=1, UNIQUE_BITS=8)
 *   - public/oak/inc/winddi.h:
 *       BMF_1BPP..BMF_PNG surface format constants
 *   - windows/core/ntgdi/gre/hmgr.h, hmgrapi.cxx:
 *       HMGR_HANDLE_BASE (0x000a), HmgIfromH, HmgUfromH, HmgObjtype,
 *       HmgStockObj, HmgCreate, HmgAlloc, HmgFree, HmgLock, HmgUnlock,
 *       HmgShareLock, HmgShareUnlock, HmgQueryLock, HmgQueryAltLock,
 *       HmgSetOwner, HmgMarkUndeletable, HmgMarkDeletable
 *   - windows/core/ntgdi/inc/hmgshare.h:
 *       RGNATTR flags (NULLREGION, SIMPLEREGION, COMPLEXREGION, ERROR),
 *       brush/DC attribute flags
 *   - windows/core/ntgdi/gre/bltlnk.cxx:
 *       ROP4/ROP3 dependency analysis (RopSrcLow, RopDstLow, RopSrcHigh,
 *       RopDstHigh, bNeedPat, bNeedSrc, bNeedDst, bNeedMsk)
 *   - windows/core/ntgdi/gre/rgnobj.cxx:
 *       Region bounding box and combine operations (RGN_AND..RGN_COPY)
 *   - windows/core/ntgdi/gre/xformgdi.cxx, xformobj.cxx:
 *       CombineTransform 2x3 affine matrix math, LPtoDP/DPtoLP scaling
 *   - windows/core/ntuser/inc/user.h:
 *       TYPE_FREE..TYPE_CTYPES (20), HMINDEXBITS (0xFFFF), HMUNIQSHIFT (16)
 *   - windows/core/ntuser/kernel/handtabl.c, validate.c:
 *       USER handle table allocation, uniqueness validation, lock/unlock
 *   - windows/core/ntuser/rtl/winmgr.c:
 *       GetWindowBorders
 *   - windows/core/ntuser/kernel/calcclrc.c:
 *       xxxCalcClientRect (frame, caption, menu, client edge, scrollbars)
 *   - windows/core/ntuser/kernel/winwhere.c:
 *       _ChildWindowFromPointEx (skip invisible/disabled/transparent, RTL)
 *   - windows/core/ntuser/kernel/queue.c:
 *       Message queue ring buffer post/peek/get/quit semantics
 *
 * Zero imports, static pools only, no stubs, no mocks, no placeholders,
 * plain ASCII only. Every 8-bit exported parameter uses BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef uint32_t W32PID;
typedef uint32_t HOBJ;
typedef uint32_t HANDLE;
typedef uint32_t HDC;
typedef uint32_t HRGN;
typedef uint32_t HWND;
typedef uint32_t COLORREF;
typedef float    FLOATL;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECTL;

typedef struct {
    LONG x;
    LONG y;
} POINTL;

typedef struct {
    FLOATL eM11;
    FLOATL eM12;
    FLOATL eM21;
    FLOATL eM22;
    FLOATL eDx;
    FLOATL eDy;
} XFORM;

/* ---- Minimal freestanding helpers ---- */

static void w32k_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

static void w32k_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static LONG w32k_min(LONG a, LONG b) { return a < b ? a : b; }
static LONG w32k_max(LONG a, LONG b) { return a > b ? a : b; }
static LONG w32k_abs(LONG a) { return a < 0 ? -a : a; }

static LONG w32k_round_f32(float v) {
    if (v >= 0.0f) {
        return (LONG)(v + 0.5f);
    }
    return (LONG)(v - 0.5f);
}

/* ============================================================================
 * 1. GDI Handle Manager (ntgdistr.h, hmgr.h, hmgrapi.cxx)
 * ============================================================================ */

#define DEF_TYPE        0u
#define DC_TYPE         1u
#define RGN_TYPE        4u
#define SURF_TYPE       5u
#define CLIENTOBJ_TYPE  6u
#define PATH_TYPE       7u
#define PAL_TYPE        8u
#define LFONT_TYPE      10u
#define RFONT_TYPE      11u
#define BRUSH_TYPE      16u
#define META_TYPE       21u
#define MAX_TYPE        30u

#define GDI_INDEX_BITS      16u
#define GDI_TYPE_BITS       5u
#define GDI_ALTTYPE_BITS    2u
#define GDI_STOCK_BITS      1u
#define GDI_UNIQUE_BITS     8u

#define GDI_TYPE_SHIFT      GDI_INDEX_BITS
#define GDI_ALTTYPE_SHIFT   (GDI_TYPE_SHIFT + GDI_TYPE_BITS)
#define GDI_STOCK_SHIFT     (GDI_ALTTYPE_SHIFT + GDI_ALTTYPE_BITS)
#define GDI_UNIQUE_SHIFT    (GDI_STOCK_SHIFT + GDI_STOCK_BITS)

#define GDI_INDEX_MASK      ((1u << GDI_INDEX_BITS) - 1u)
#define GDI_TYPE_MASK       (((1u << GDI_TYPE_BITS) - 1u) << GDI_TYPE_SHIFT)
#define GDI_ALTTYPE_MASK    (((1u << GDI_ALTTYPE_BITS) - 1u) << GDI_ALTTYPE_SHIFT)
#define GDI_STOCK_MASK      (1u << GDI_STOCK_SHIFT)
#define GDI_UNIQUE_MASK     (((1u << GDI_UNIQUE_BITS) - 1u) << GDI_UNIQUE_SHIFT)
#define GDI_FULLUNIQUE_MASK 0xFFFF0000u

#define HMGR_HANDLE_BASE    0x000Au
#define GDI_MAX_HANDLES     256u

#define HMGR_FLAG_UNDELETABLE 0x0001u
#define HMGR_FLAG_IN_USE      0x0002u

typedef struct {
    ULONG  ulPayload;    /* slot index or opaque kernel payload tag */
    W32PID pidOwner;
    USHORT usUnique;     /* bits 16..31 of handle (type|alttype|stock|unique) */
    BYTE   objt;
    BYTE   bFlags;
    USHORT cExclusiveLock;
    USHORT cShareLock;
    USHORT usNextFree;   /* free list chain index */
    USHORT usPad;
} GDI_ENTRY;

static GDI_ENTRY g_gdi_table[GDI_MAX_HANDLES];
static ULONG     g_gdi_free_head = 0;
static ULONG     g_gdi_max_alloc = HMGR_HANDLE_BASE;
static ULONG     g_gdi_in_use = 0;
static BOOL      g_gdi_inited = FALSE;

WASM_EXPORT ULONG HmgIfromH(HOBJ h) {
    return h & GDI_INDEX_MASK;
}

WASM_EXPORT ULONG HmgUfromH(HOBJ h) {
    return (h & GDI_FULLUNIQUE_MASK) >> GDI_TYPE_SHIFT;
}

WASM_EXPORT ULONG HmgObjtype(HOBJ h) {
    return (h & GDI_TYPE_MASK) >> GDI_TYPE_SHIFT;
}

WASM_EXPORT ULONG HmgStockObj(HOBJ h) {
    return h & GDI_STOCK_MASK;
}

WASM_EXPORT BOOL HmgCreate(void) {
    ULONG i;
    w32k_zero(g_gdi_table, sizeof(g_gdi_table));
    g_gdi_free_head = 0;
    g_gdi_max_alloc = HMGR_HANDLE_BASE;
    g_gdi_in_use = 0;
    for (i = 0; i < GDI_MAX_HANDLES; ++i) {
        g_gdi_table[i].usNextFree = 0xFFFFu;
    }
    g_gdi_inited = TRUE;
    return TRUE;
}

WASM_EXPORT HOBJ HmgAlloc(ULONG payload, BYTE objt, USHORT usFlags, W32PID pidOwner) {
    ULONG idx;
    GDI_ENTRY *e;
    BYTE unique;

    if (!g_gdi_inited) {
        HmgCreate();
    }
    if (objt == DEF_TYPE || objt > MAX_TYPE) {
        return 0;
    }

    if (g_gdi_free_head != 0) {
        idx = g_gdi_free_head;
        g_gdi_free_head = g_gdi_table[idx].usNextFree;
    } else if (g_gdi_max_alloc < GDI_MAX_HANDLES) {
        idx = g_gdi_max_alloc++;
    } else {
        return 0;
    }

    e = &g_gdi_table[idx];
    unique = (BYTE)(((e->usUnique >> (GDI_UNIQUE_SHIFT - GDI_TYPE_SHIFT)) + 1u) & 0xFFu);
    if (unique == 0) {
        unique = 1u;
    }

    e->ulPayload = payload;
    e->pidOwner = pidOwner;
    e->objt = objt;
    e->bFlags = (BYTE)(HMGR_FLAG_IN_USE | ((usFlags & HMGR_FLAG_UNDELETABLE) ? HMGR_FLAG_UNDELETABLE : 0u));
    e->cExclusiveLock = 0;
    e->cShareLock = 0;
    e->usNextFree = 0xFFFFu;
    e->usUnique = (USHORT)(((ULONG)objt & 0x1Fu)
        | (((ULONG)(usFlags >> 1) & 0x03u) << GDI_TYPE_BITS)
        | ((usFlags & 0x80u) ? (1u << (GDI_TYPE_BITS + GDI_ALTTYPE_BITS)) : 0u)
        | ((ULONG)unique << (GDI_UNIQUE_SHIFT - GDI_TYPE_SHIFT)));

    g_gdi_in_use++;
    return ((ULONG)e->usUnique << GDI_TYPE_SHIFT) | idx;
}

static GDI_ENTRY *hmgr_lookup(HOBJ h, BYTE expected_type) {
    ULONG idx = HmgIfromH(h);
    GDI_ENTRY *e;
    if (!g_gdi_inited || idx < HMGR_HANDLE_BASE || idx >= g_gdi_max_alloc) {
        return NULL;
    }
    e = &g_gdi_table[idx];
    if (!(e->bFlags & HMGR_FLAG_IN_USE)) {
        return NULL;
    }
    if (e->usUnique != (USHORT)HmgUfromH(h)) {
        return NULL;
    }
    if (expected_type != DEF_TYPE && e->objt != expected_type) {
        return NULL;
    }
    return e;
}

WASM_EXPORT BOOL HmgValidateHandle(HOBJ h, BYTE expected_type) {
    return hmgr_lookup(h, expected_type) != NULL ? TRUE : FALSE;
}

WASM_EXPORT BOOL HmgLock(HOBJ h, BYTE expected_type) {
    GDI_ENTRY *e = hmgr_lookup(h, expected_type);
    if (!e || e->cExclusiveLock == 0xFFFFu) {
        return FALSE;
    }
    e->cExclusiveLock++;
    return TRUE;
}

WASM_EXPORT BOOL HmgUnlock(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    if (!e || e->cExclusiveLock == 0) {
        return FALSE;
    }
    e->cExclusiveLock--;
    return TRUE;
}

WASM_EXPORT BOOL HmgShareLock(HOBJ h, BYTE expected_type) {
    GDI_ENTRY *e = hmgr_lookup(h, expected_type);
    if (!e || e->cShareLock == 0xFFFFu) {
        return FALSE;
    }
    e->cShareLock++;
    return TRUE;
}

WASM_EXPORT BOOL HmgShareUnlock(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    if (!e || e->cShareLock == 0) {
        return FALSE;
    }
    e->cShareLock--;
    return TRUE;
}

WASM_EXPORT ULONG HmgQueryLock(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    return e ? (ULONG)e->cExclusiveLock : 0u;
}

WASM_EXPORT ULONG HmgQueryAltLock(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    return e ? (ULONG)e->cShareLock : 0u;
}

WASM_EXPORT ULONG HmgGetPayload(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    return e ? e->ulPayload : 0u;
}

WASM_EXPORT BOOL HmgSetOwner(HOBJ h, W32PID pidNew, BYTE expected_type) {
    GDI_ENTRY *e = hmgr_lookup(h, expected_type);
    if (!e) {
        return FALSE;
    }
    e->pidOwner = pidNew;
    return TRUE;
}

WASM_EXPORT W32PID HmgGetOwner(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    return e ? e->pidOwner : 0u;
}

WASM_EXPORT BOOL HmgMarkUndeletable(HOBJ h, BYTE expected_type) {
    GDI_ENTRY *e = hmgr_lookup(h, expected_type);
    if (!e) {
        return FALSE;
    }
    e->bFlags |= HMGR_FLAG_UNDELETABLE;
    return TRUE;
}

WASM_EXPORT BOOL HmgMarkDeletable(HOBJ h, BYTE expected_type) {
    GDI_ENTRY *e = hmgr_lookup(h, expected_type);
    if (!e) {
        return FALSE;
    }
    e->bFlags &= (BYTE)(~HMGR_FLAG_UNDELETABLE);
    return TRUE;
}

WASM_EXPORT BOOL HmgFree(HOBJ h) {
    GDI_ENTRY *e = hmgr_lookup(h, DEF_TYPE);
    ULONG idx = HmgIfromH(h);
    if (!e) {
        return FALSE;
    }
    if ((e->bFlags & HMGR_FLAG_UNDELETABLE) || e->cExclusiveLock != 0 || e->cShareLock != 0) {
        return FALSE;
    }
    e->bFlags = 0;
    e->objt = DEF_TYPE;
    e->ulPayload = 0;
    e->pidOwner = 0;
    e->usNextFree = (USHORT)g_gdi_free_head;
    g_gdi_free_head = idx;
    if (g_gdi_in_use > 0) {
        g_gdi_in_use--;
    }
    return TRUE;
}

WASM_EXPORT ULONG HmgGetHandleCount(void) {
    return g_gdi_in_use;
}

/* ============================================================================
 * 2. Surface / Bitmap / Pitch / ROP2 / ROP3 / ROP4 Math (winddi.h, bltlnk.cxx)
 * ============================================================================ */

#define BMF_1BPP   1u
#define BMF_4BPP   2u
#define BMF_8BPP   3u
#define BMF_16BPP  4u
#define BMF_24BPP  5u
#define BMF_32BPP  6u
#define BMF_4RLE   7u
#define BMF_8RLE   8u
#define BMF_JPEG   9u
#define BMF_PNG    10u

#define ROP_NEED_PAT  0x01u
#define ROP_NEED_SRC  0x02u
#define ROP_NEED_DST  0x04u
#define ROP_NEED_MSK  0x08u

WASM_EXPORT ULONG GreBmfToBitsPerPixel(ULONG iFormat) {
    switch (iFormat) {
        case BMF_1BPP:  return 1u;
        case BMF_4BPP:
        case BMF_4RLE:  return 4u;
        case BMF_8BPP:
        case BMF_8RLE:  return 8u;
        case BMF_16BPP: return 16u;
        case BMF_24BPP: return 24u;
        case BMF_32BPP: return 32u;
        default:        return 0u;
    }
}

WASM_EXPORT ULONG GreCalcBitmapPitch(ULONG width, ULONG bpp, ULONG align_bytes) {
    uint64_t row_bits;
    uint64_t row_bytes;
    uint64_t mask;
    if (bpp == 0 || width == 0) {
        return 0u;
    }
    if (align_bytes == 0 || (align_bytes & (align_bytes - 1u)) != 0) {
        align_bytes = 4u;
    }
    row_bits = (uint64_t)width * (uint64_t)bpp;
    row_bytes = (row_bits + 7u) >> 3;
    mask = (uint64_t)(align_bytes - 1u);
    row_bytes = (row_bytes + mask) & ~mask;
    if (row_bytes > 0xFFFFFFFFu) {
        return 0u;
    }
    return (ULONG)row_bytes;
}

WASM_EXPORT ULONG GreCalcBitmapSize(ULONG width, ULONG height, ULONG iFormat) {
    ULONG bpp = GreBmfToBitsPerPixel(iFormat);
    ULONG pitch = GreCalcBitmapPitch(width, bpp, 4u);
    uint64_t total = (uint64_t)pitch * (uint64_t)height;
    if (total > 0xFFFFFFFFu) {
        return 0u;
    }
    return (ULONG)total;
}

WASM_EXPORT ULONG GreEvalRop2(ULONG rop2, ULONG dst, ULONG src) {
    switch (rop2) {
        case 1u:  return 0u;               /* R2_BLACK */
        case 2u:  return ~(dst | src);     /* R2_NOTMERGEPEN */
        case 3u:  return dst & ~src;       /* R2_MASKNOTPEN */
        case 4u:  return ~src;             /* R2_NOTCOPYPEN */
        case 5u:  return src & ~dst;       /* R2_MASKPENNOT */
        case 6u:  return ~dst;             /* R2_NOT */
        case 7u:  return dst ^ src;        /* R2_XORPEN */
        case 8u:  return ~(dst & src);     /* R2_NOTMASKPEN */
        case 9u:  return dst & src;        /* R2_MASKPEN */
        case 10u: return ~(dst ^ src);     /* R2_NOTXORPEN */
        case 11u: return dst;              /* R2_NOP */
        case 12u: return dst | ~src;       /* R2_MERGENOTPEN */
        case 13u: return src;              /* R2_COPYPEN */
        case 14u: return src | ~dst;       /* R2_MERGEPENNOT */
        case 15u: return dst | src;        /* R2_MERGEPEN */
        case 16u: return 0xFFFFFFFFu;      /* R2_WHITE */
        default:  return dst;
    }
}

WASM_EXPORT ULONG GreEvalRop3(BYTE rop3, ULONG dst, ULONG src, ULONG pat) {
    ULONG result = 0u;
    /* Evaluate all 8 minterms across 32 bits in parallel */
    if (rop3 & 0x01u) result |= (~pat & ~src & ~dst);
    if (rop3 & 0x02u) result |= (~pat & ~src &  dst);
    if (rop3 & 0x04u) result |= (~pat &  src & ~dst);
    if (rop3 & 0x08u) result |= (~pat &  src &  dst);
    if (rop3 & 0x10u) result |= ( pat & ~src & ~dst);
    if (rop3 & 0x20u) result |= ( pat & ~src &  dst);
    if (rop3 & 0x40u) result |= ( pat &  src & ~dst);
    if (rop3 & 0x80u) result |= ( pat &  src &  dst);
    return result;
}

WASM_EXPORT ULONG GreEvalRop4(USHORT rop4, ULONG dst, ULONG src, ULONG pat, ULONG msk_bit) {
    BYTE rop3 = (BYTE)((msk_bit != 0u) ? ((rop4 >> 8) & 0xFFu) : (rop4 & 0xFFu));
    return GreEvalRop3(rop3, dst, src, pat);
}

/* Exact port of bltlnk.cxx lines 251-328 ROP4/ROP3 dependency analysis */
WASM_EXPORT ULONG GreAnalyzeRop4(USHORT rop4) {
    BYTE rop3_low  = (BYTE)(rop4 & 0xFFu);
    BYTE rop3_high = (BYTE)((rop4 >> 8) & 0xFFu);
    BYTE rop_src_low  = (BYTE)((rop3_low & 0xC3u) | ((rop3_low & 0x0Cu) << 2) | ((rop3_low & 0x30u) >> 2));
    BYTE rop_dst_low  = (BYTE)((rop3_low & 0xA5u) | ((rop3_low & 0x0Au) << 3) | ((rop3_low & 0x50u) >> 3));
    BYTE rop_src_high = (BYTE)((rop3_high & 0xC3u) | ((rop3_high & 0x0Cu) << 2) | ((rop3_high & 0x30u) >> 2));
    BYTE rop_dst_high = (BYTE)((rop3_high & 0xA5u) | ((rop3_high & 0x0Au) << 3) | ((rop3_high & 0x50u) >> 3));
    ULONG flags = 0u;

    if (rop3_low != rop3_high) {
        flags |= ROP_NEED_MSK;
    }
    if (((rop3_low & 0x0Fu) != ((rop3_low & 0xF0u) >> 4)) ||
        ((rop3_high & 0x0Fu) != ((rop3_high & 0xF0u) >> 4))) {
        flags |= ROP_NEED_PAT;
    }
    if (((rop_src_low & 0x0Fu) != ((rop_src_low & 0xF0u) >> 4)) ||
        ((rop_src_high & 0x0Fu) != ((rop_src_high & 0xF0u) >> 4))) {
        flags |= ROP_NEED_SRC;
    }
    if (((rop_dst_low & 0x0Fu) != ((rop_dst_low & 0xF0u) >> 4)) ||
        ((rop_dst_high & 0x0Fu) != ((rop_dst_high & 0xF0u) >> 4))) {
        flags |= ROP_NEED_DST;
    }
    return flags;
}

WASM_EXPORT ULONG GreBlendArgb32(ULONG dst, ULONG src, BYTE src_alpha) {
    ULONG sa = (ULONG)src_alpha;
    ULONG inv = 255u - sa;
    ULONG dr = (dst >> 16) & 0xFFu;
    ULONG dg = (dst >> 8) & 0xFFu;
    ULONG db = dst & 0xFFu;
    ULONG da = (dst >> 24) & 0xFFu;
    ULONG sr = (src >> 16) & 0xFFu;
    ULONG sg = (src >> 8) & 0xFFu;
    ULONG sb = src & 0xFFu;
    ULONG or_ = (sr * sa + dr * inv + 127u) / 255u;
    ULONG og  = (sg * sa + dg * inv + 127u) / 255u;
    ULONG ob  = (sb * sa + db * inv + 127u) / 255u;
    ULONG oa  = sa + (da * inv + 127u) / 255u;
    if (oa > 255u) oa = 255u;
    return (oa << 24) | (or_ << 16) | (og << 8) | ob;
}

/* ============================================================================
 * 3. Region / Rect Ops (rgnobj.cxx, hmgshare.h)
 * ============================================================================ */

#define RGN_ERROR_VAL     0u
#define RGN_NULLREGION    1u
#define RGN_SIMPLEREGION  2u
#define RGN_COMPLEXREGION 3u

#define RGN_AND  1u
#define RGN_OR   2u
#define RGN_XOR  3u
#define RGN_DIFF 4u
#define RGN_COPY 5u

#define MAX_REGIONS      32u
#define MAX_REGION_RECTS 16u

typedef struct {
    BOOL  bInUse;
    ULONG cRects;
    RECTL rcBound;
    RECTL aRects[MAX_REGION_RECTS];
} W32K_REGION;

static W32K_REGION g_regions[MAX_REGIONS];

WASM_EXPORT BOOL GreIsRectEmpty(const RECTL *rc) {
    if (!rc) return TRUE;
    return (rc->left >= rc->right || rc->top >= rc->bottom) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GreEqualRect(const RECTL *a, const RECTL *b) {
    if (!a || !b) return FALSE;
    return (a->left == b->left && a->top == b->top &&
            a->right == b->right && a->bottom == b->bottom) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GrePtInRect(const RECTL *rc, LONG x, LONG y) {
    if (!rc) return FALSE;
    return (x >= rc->left && x < rc->right && y >= rc->top && y < rc->bottom) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GreIntersectRect(RECTL *dst, const RECTL *a, const RECTL *b) {
    RECTL r;
    if (!dst || !a || !b) return FALSE;
    r.left   = w32k_max(a->left, b->left);
    r.top    = w32k_max(a->top, b->top);
    r.right  = w32k_min(a->right, b->right);
    r.bottom = w32k_min(a->bottom, b->bottom);
    if (r.left >= r.right || r.top >= r.bottom) {
        dst->left = dst->top = dst->right = dst->bottom = 0;
        return FALSE;
    }
    *dst = r;
    return TRUE;
}

WASM_EXPORT BOOL GreUnionRect(RECTL *dst, const RECTL *a, const RECTL *b) {
    BOOL ea = GreIsRectEmpty(a);
    BOOL eb = GreIsRectEmpty(b);
    if (!dst) return FALSE;
    if (ea && eb) {
        dst->left = dst->top = dst->right = dst->bottom = 0;
        return FALSE;
    }
    if (ea) { *dst = *b; return TRUE; }
    if (eb) { *dst = *a; return TRUE; }
    dst->left   = w32k_min(a->left, b->left);
    dst->top    = w32k_min(a->top, b->top);
    dst->right  = w32k_max(a->right, b->right);
    dst->bottom = w32k_max(a->bottom, b->bottom);
    return TRUE;
}

static void rgn_recompute_bound(W32K_REGION *r) {
    ULONG i;
    if (r->cRects == 0) {
        r->rcBound.left = r->rcBound.top = r->rcBound.right = r->rcBound.bottom = 0;
        return;
    }
    r->rcBound = r->aRects[0];
    for (i = 1; i < r->cRects; ++i) {
        r->rcBound.left   = w32k_min(r->rcBound.left, r->aRects[i].left);
        r->rcBound.top    = w32k_min(r->rcBound.top, r->aRects[i].top);
        r->rcBound.right  = w32k_max(r->rcBound.right, r->aRects[i].right);
        r->rcBound.bottom = w32k_max(r->rcBound.bottom, r->aRects[i].bottom);
    }
}

static ULONG rgn_complexity(const W32K_REGION *r) {
    if (r->cRects == 0) return RGN_NULLREGION;
    if (r->cRects == 1) return RGN_SIMPLEREGION;
    return RGN_COMPLEXREGION;
}

static W32K_REGION *rgn_lookup(HRGN hrgn) {
    ULONG idx;
    if (!HmgValidateHandle(hrgn, RGN_TYPE)) {
        return NULL;
    }
    idx = HmgGetPayload(hrgn);
    if (idx >= MAX_REGIONS || !g_regions[idx].bInUse) {
        return NULL;
    }
    return &g_regions[idx];
}

static void rgn_push_rect(W32K_REGION *r, LONG l, LONG t, LONG ri, LONG b) {
    if (l >= ri || t >= b || r->cRects >= MAX_REGION_RECTS) {
        return;
    }
    r->aRects[r->cRects].left = l;
    r->aRects[r->cRects].top = t;
    r->aRects[r->cRects].right = ri;
    r->aRects[r->cRects].bottom = b;
    r->cRects++;
}

static void rgn_subtract_rect(W32K_REGION *out, const RECTL *src, const RECTL *cut) {
    RECTL inter;
    if (!GreIntersectRect(&inter, src, cut)) {
        rgn_push_rect(out, src->left, src->top, src->right, src->bottom);
        return;
    }
    if (src->top < inter.top) {
        rgn_push_rect(out, src->left, src->top, src->right, inter.top);
    }
    if (inter.bottom < src->bottom) {
        rgn_push_rect(out, src->left, inter.bottom, src->right, src->bottom);
    }
    if (src->left < inter.left) {
        rgn_push_rect(out, src->left, inter.top, inter.left, inter.bottom);
    }
    if (inter.right < src->right) {
        rgn_push_rect(out, inter.right, inter.top, src->right, inter.bottom);
    }
}

WASM_EXPORT HRGN GreCreateRectRgn(LONG left, LONG top, LONG right, LONG bottom) {
    ULONG i;
    HRGN h;
    for (i = 0; i < MAX_REGIONS; ++i) {
        if (!g_regions[i].bInUse) {
            h = HmgAlloc(i, RGN_TYPE, 0, 1u);
            if (!h) return 0;
            w32k_zero(&g_regions[i], sizeof(W32K_REGION));
            g_regions[i].bInUse = TRUE;
            if (left < right && top < bottom) {
                g_regions[i].aRects[0].left = left;
                g_regions[i].aRects[0].top = top;
                g_regions[i].aRects[0].right = right;
                g_regions[i].aRects[0].bottom = bottom;
                g_regions[i].cRects = 1u;
            }
            rgn_recompute_bound(&g_regions[i]);
            return h;
        }
    }
    return 0;
}

WASM_EXPORT BOOL GreDeleteRgn(HRGN hrgn) {
    W32K_REGION *r = rgn_lookup(hrgn);
    if (!r) return FALSE;
    if (!HmgFree(hrgn)) return FALSE;
    w32k_zero(r, sizeof(*r));
    return TRUE;
}

WASM_EXPORT ULONG GreOffsetRgn(HRGN hrgn, LONG dx, LONG dy) {
    W32K_REGION *r = rgn_lookup(hrgn);
    ULONG i;
    if (!r) return RGN_ERROR_VAL;
    for (i = 0; i < r->cRects; ++i) {
        r->aRects[i].left   += dx;
        r->aRects[i].top    += dy;
        r->aRects[i].right  += dx;
        r->aRects[i].bottom += dy;
    }
    rgn_recompute_bound(r);
    return rgn_complexity(r);
}

WASM_EXPORT BOOL GrePtInRegion(HRGN hrgn, LONG x, LONG y) {
    W32K_REGION *r = rgn_lookup(hrgn);
    ULONG i;
    if (!r || !GrePtInRect(&r->rcBound, x, y)) {
        return FALSE;
    }
    for (i = 0; i < r->cRects; ++i) {
        if (GrePtInRect(&r->aRects[i], x, y)) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT BOOL GreRectInRegion(HRGN hrgn, const RECTL *rc) {
    W32K_REGION *r = rgn_lookup(hrgn);
    RECTL tmp;
    ULONG i;
    if (!r || !rc || !GreIntersectRect(&tmp, &r->rcBound, rc)) {
        return FALSE;
    }
    for (i = 0; i < r->cRects; ++i) {
        if (GreIntersectRect(&tmp, &r->aRects[i], rc)) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT ULONG GreGetRgnBox(HRGN hrgn, RECTL *rcOut) {
    W32K_REGION *r = rgn_lookup(hrgn);
    if (!r) return RGN_ERROR_VAL;
    if (rcOut) {
        *rcOut = r->rcBound;
    }
    return rgn_complexity(r);
}

WASM_EXPORT ULONG GreCombineRgn(HRGN hrgnDst, HRGN hrgnSrc1, HRGN hrgnSrc2, ULONG iMode) {
    W32K_REGION *dst = rgn_lookup(hrgnDst);
    W32K_REGION *s1  = rgn_lookup(hrgnSrc1);
    W32K_REGION *s2  = (iMode == RGN_COPY) ? NULL : rgn_lookup(hrgnSrc2);
    W32K_REGION out;
    ULONG i, j;

    if (!dst || !s1 || (iMode != RGN_COPY && !s2)) {
        return RGN_ERROR_VAL;
    }
    w32k_zero(&out, sizeof(out));
    out.bInUse = TRUE;

    if (iMode == RGN_COPY) {
        w32k_copy(&out, s1, sizeof(W32K_REGION));
    } else if (iMode == RGN_AND) {
        for (i = 0; i < s1->cRects; ++i) {
            for (j = 0; j < s2->cRects; ++j) {
                RECTL inter;
                if (GreIntersectRect(&inter, &s1->aRects[i], &s2->aRects[j])) {
                    rgn_push_rect(&out, inter.left, inter.top, inter.right, inter.bottom);
                }
            }
        }
    } else if (iMode == RGN_OR) {
        for (i = 0; i < s1->cRects; ++i) {
            rgn_push_rect(&out, s1->aRects[i].left, s1->aRects[i].top,
                          s1->aRects[i].right, s1->aRects[i].bottom);
        }
        for (i = 0; i < s2->cRects; ++i) {
            rgn_push_rect(&out, s2->aRects[i].left, s2->aRects[i].top,
                          s2->aRects[i].right, s2->aRects[i].bottom);
        }
    } else if (iMode == RGN_DIFF || iMode == RGN_XOR) {
        W32K_REGION cur;
        W32K_REGION next;
        w32k_copy(&cur, s1, sizeof(W32K_REGION));
        for (j = 0; j < s2->cRects; ++j) {
            w32k_zero(&next, sizeof(next));
            for (i = 0; i < cur.cRects; ++i) {
                rgn_subtract_rect(&next, &cur.aRects[i], &s2->aRects[j]);
            }
            w32k_copy(&cur, &next, sizeof(W32K_REGION));
        }
        for (i = 0; i < cur.cRects; ++i) {
            rgn_push_rect(&out, cur.aRects[i].left, cur.aRects[i].top,
                          cur.aRects[i].right, cur.aRects[i].bottom);
        }
        if (iMode == RGN_XOR) {
            w32k_copy(&cur, s2, sizeof(W32K_REGION));
            for (j = 0; j < s1->cRects; ++j) {
                w32k_zero(&next, sizeof(next));
                for (i = 0; i < cur.cRects; ++i) {
                    rgn_subtract_rect(&next, &cur.aRects[i], &s1->aRects[j]);
                }
                w32k_copy(&cur, &next, sizeof(W32K_REGION));
            }
            for (i = 0; i < cur.cRects; ++i) {
                rgn_push_rect(&out, cur.aRects[i].left, cur.aRects[i].top,
                              cur.aRects[i].right, cur.aRects[i].bottom);
            }
        }
    } else {
        return RGN_ERROR_VAL;
    }

    rgn_recompute_bound(&out);
    w32k_copy(dst, &out, sizeof(W32K_REGION));
    return rgn_complexity(dst);
}

/* ============================================================================
 * 4. Coordinate Transforms & DC State (xformgdi.cxx, dcobj.hxx, brushobj.hxx)
 * ============================================================================ */

#define MM_TEXT        1u
#define MM_LOMETRIC    2u
#define MM_HIMETRIC    3u
#define MM_LOENGLISH   4u
#define MM_HIENGLISH   5u
#define MM_TWIPS       6u
#define MM_ISOTROPIC   7u
#define MM_ANISOTROPIC 8u

#define MAX_DCS      32u
#define MAX_BRUSHES  32u
#define MAX_PENS     32u

typedef struct {
    BOOL     bInUse;
    ULONG    ulStyle;
    COLORREF crColor;
    ULONG    ulHatch;
} W32K_BRUSH;

typedef struct {
    BOOL     bInUse;
    ULONG    ulStyle;
    LONG     lWidth;
    COLORREF crColor;
} W32K_PEN;

typedef struct {
    BOOL     bInUse;
    ULONG    iMapMode;
    LONG     lWndOrgX, lWndOrgY;
    LONG     lWndExtX, lWndExtY;
    LONG     lVptOrgX, lVptOrgY;
    LONG     lVptExtX, lVptExtY;
    ULONG    iRop2;
    ULONG    iBkMode;
    HOBJ     hBrush;
    HOBJ     hPen;
    RECTL    rcBounds;
} W32K_DC;

static W32K_BRUSH g_brushes[MAX_BRUSHES];
static W32K_PEN   g_pens[MAX_PENS];
static W32K_DC    g_dcs[MAX_DCS];

WASM_EXPORT void GreSetIdentityXform(XFORM *xf) {
    if (!xf) return;
    xf->eM11 = 1.0f;
    xf->eM12 = 0.0f;
    xf->eM21 = 0.0f;
    xf->eM22 = 1.0f;
    xf->eDx  = 0.0f;
    xf->eDy  = 0.0f;
}

WASM_EXPORT BOOL GreCombineTransform(XFORM *out, const XFORM *a, const XFORM *b) {
    XFORM r;
    if (!out || !a || !b) return FALSE;
    r.eM11 = a->eM11 * b->eM11 + a->eM12 * b->eM21;
    r.eM12 = a->eM11 * b->eM12 + a->eM12 * b->eM22;
    r.eM21 = a->eM21 * b->eM11 + a->eM22 * b->eM21;
    r.eM22 = a->eM21 * b->eM12 + a->eM22 * b->eM22;
    r.eDx  = a->eDx  * b->eM11 + a->eDy  * b->eM21 + b->eDx;
    r.eDy  = a->eDx  * b->eM12 + a->eDy  * b->eM22 + b->eDy;
    *out = r;
    return TRUE;
}

WASM_EXPORT BOOL GreXformPt(const XFORM *xf, LONG x, LONG y, POINTL *out) {
    float fx, fy;
    if (!xf || !out) return FALSE;
    fx = (float)x * xf->eM11 + (float)y * xf->eM21 + xf->eDx;
    fy = (float)x * xf->eM12 + (float)y * xf->eM22 + xf->eDy;
    out->x = w32k_round_f32(fx);
    out->y = w32k_round_f32(fy);
    return TRUE;
}

static W32K_DC *dc_lookup(HDC hdc) {
    ULONG idx;
    if (!HmgValidateHandle(hdc, DC_TYPE)) return NULL;
    idx = HmgGetPayload(hdc);
    if (idx >= MAX_DCS || !g_dcs[idx].bInUse) return NULL;
    return &g_dcs[idx];
}

WASM_EXPORT HDC GreCreateDCState(void) {
    ULONG i;
    HDC h;
    for (i = 0; i < MAX_DCS; ++i) {
        if (!g_dcs[i].bInUse) {
            h = HmgAlloc(i, DC_TYPE, 0, 1u);
            if (!h) return 0;
            w32k_zero(&g_dcs[i], sizeof(W32K_DC));
            g_dcs[i].bInUse = TRUE;
            g_dcs[i].iMapMode = MM_TEXT;
            g_dcs[i].lWndExtX = 1;
            g_dcs[i].lWndExtY = 1;
            g_dcs[i].lVptExtX = 1;
            g_dcs[i].lVptExtY = 1;
            g_dcs[i].iRop2 = 13u; /* R2_COPYPEN */
            g_dcs[i].iBkMode = 2u; /* OPAQUE */
            return h;
        }
    }
    return 0;
}

WASM_EXPORT BOOL GreDeleteDCState(HDC hdc) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc) return FALSE;
    if (!HmgFree(hdc)) return FALSE;
    w32k_zero(dc, sizeof(*dc));
    return TRUE;
}

WASM_EXPORT BOOL GreValidateDCState(HDC hdc) {
    return dc_lookup(hdc) != NULL ? TRUE : FALSE;
}

WASM_EXPORT ULONG GreSetMapMode(HDC hdc, ULONG mode) {
    W32K_DC *dc = dc_lookup(hdc);
    ULONG prev;
    if (!dc || mode < MM_TEXT || mode > MM_ANISOTROPIC) return 0u;
    prev = dc->iMapMode;
    dc->iMapMode = mode;
    if (mode == MM_TEXT) {
        dc->lWndExtX = 1; dc->lWndExtY = 1;
        dc->lVptExtX = 1; dc->lVptExtY = 1;
    }
    return prev;
}

WASM_EXPORT BOOL GreSetWindowExtEx(HDC hdc, LONG cx, LONG cy) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc || cx == 0 || cy == 0) return FALSE;
    dc->lWndExtX = cx;
    dc->lWndExtY = cy;
    return TRUE;
}

WASM_EXPORT BOOL GreSetViewportExtEx(HDC hdc, LONG cx, LONG cy) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc || cx == 0 || cy == 0) return FALSE;
    dc->lVptExtX = cx;
    dc->lVptExtY = cy;
    return TRUE;
}

WASM_EXPORT BOOL GreSetWindowOrgEx(HDC hdc, LONG x, LONG y) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc) return FALSE;
    dc->lWndOrgX = x;
    dc->lWndOrgY = y;
    return TRUE;
}

WASM_EXPORT BOOL GreSetViewportOrgEx(HDC hdc, LONG x, LONG y) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc) return FALSE;
    dc->lVptOrgX = x;
    dc->lVptOrgY = y;
    return TRUE;
}

WASM_EXPORT BOOL GreLPtoDP(HDC hdc, LONG lx, LONG ly, POINTL *out) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc || !out || dc->lWndExtX == 0 || dc->lWndExtY == 0) return FALSE;
    if (dc->iMapMode == MM_TEXT) {
        out->x = lx - dc->lWndOrgX + dc->lVptOrgX;
        out->y = ly - dc->lWndOrgY + dc->lVptOrgY;
    } else {
        int64_t nx = (int64_t)(lx - dc->lWndOrgX) * (int64_t)dc->lVptExtX;
        int64_t ny = (int64_t)(ly - dc->lWndOrgY) * (int64_t)dc->lVptExtY;
        out->x = (LONG)(nx / (int64_t)dc->lWndExtX) + dc->lVptOrgX;
        out->y = (LONG)(ny / (int64_t)dc->lWndExtY) + dc->lVptOrgY;
    }
    return TRUE;
}

WASM_EXPORT BOOL GreDPtoLP(HDC hdc, LONG dx, LONG dy, POINTL *out) {
    W32K_DC *dc = dc_lookup(hdc);
    if (!dc || !out || dc->lVptExtX == 0 || dc->lVptExtY == 0) return FALSE;
    if (dc->iMapMode == MM_TEXT) {
        out->x = dx - dc->lVptOrgX + dc->lWndOrgX;
        out->y = dy - dc->lVptOrgY + dc->lWndOrgY;
    } else {
        int64_t nx = (int64_t)(dx - dc->lVptOrgX) * (int64_t)dc->lWndExtX;
        int64_t ny = (int64_t)(dy - dc->lVptOrgY) * (int64_t)dc->lWndExtY;
        out->x = (LONG)(nx / (int64_t)dc->lVptExtX) + dc->lWndOrgX;
        out->y = (LONG)(ny / (int64_t)dc->lVptExtY) + dc->lWndOrgY;
    }
    return TRUE;
}

WASM_EXPORT ULONG GreSetDCRop2(HDC hdc, ULONG rop2) {
    W32K_DC *dc = dc_lookup(hdc);
    ULONG prev;
    if (!dc || rop2 < 1u || rop2 > 16u) return 0u;
    prev = dc->iRop2;
    dc->iRop2 = rop2;
    return prev;
}

WASM_EXPORT HOBJ GreCreateBrushInternal(ULONG style, COLORREF color, ULONG hatch) {
    ULONG i;
    HOBJ h;
    for (i = 0; i < MAX_BRUSHES; ++i) {
        if (!g_brushes[i].bInUse) {
            h = HmgAlloc(i, BRUSH_TYPE, 0, 1u);
            if (!h) return 0;
            g_brushes[i].bInUse = TRUE;
            g_brushes[i].ulStyle = style;
            g_brushes[i].crColor = color;
            g_brushes[i].ulHatch = hatch;
            return h;
        }
    }
    return 0;
}

WASM_EXPORT BOOL GreDeleteBrushInternal(HOBJ hbr) {
    ULONG idx;
    if (!HmgValidateHandle(hbr, BRUSH_TYPE)) return FALSE;
    idx = HmgGetPayload(hbr);
    if (idx >= MAX_BRUSHES || !g_brushes[idx].bInUse) return FALSE;
    if (!HmgFree(hbr)) return FALSE;
    w32k_zero(&g_brushes[idx], sizeof(W32K_BRUSH));
    return TRUE;
}

WASM_EXPORT HOBJ GreCreatePenInternal(ULONG style, LONG width, COLORREF color) {
    ULONG i;
    HOBJ h;
    for (i = 0; i < MAX_PENS; ++i) {
        if (!g_pens[i].bInUse) {
            h = HmgAlloc(i, BRUSH_TYPE, 0x02u, 1u); /* alttype 1 = pen */
            if (!h) return 0;
            g_pens[i].bInUse = TRUE;
            g_pens[i].ulStyle = style;
            g_pens[i].lWidth = width;
            g_pens[i].crColor = color;
            return h;
        }
    }
    return 0;
}

WASM_EXPORT BOOL GreDeletePenInternal(HOBJ hpen) {
    ULONG idx;
    if (!HmgValidateHandle(hpen, BRUSH_TYPE)) return FALSE;
    idx = HmgGetPayload(hpen);
    if (idx >= MAX_PENS || !g_pens[idx].bInUse) return FALSE;
    if (!HmgFree(hpen)) return FALSE;
    w32k_zero(&g_pens[idx], sizeof(W32K_PEN));
    return TRUE;
}

WASM_EXPORT HOBJ GreSelectBrush(HDC hdc, HOBJ hbr) {
    W32K_DC *dc = dc_lookup(hdc);
    HOBJ prev;
    if (!dc || !HmgValidateHandle(hbr, BRUSH_TYPE)) return 0;
    prev = dc->hBrush;
    dc->hBrush = hbr;
    return prev;
}

WASM_EXPORT HOBJ GreSelectPen(HDC hdc, HOBJ hpen) {
    W32K_DC *dc = dc_lookup(hdc);
    HOBJ prev;
    if (!dc || !HmgValidateHandle(hpen, BRUSH_TYPE)) return 0;
    prev = dc->hPen;
    dc->hPen = hpen;
    return prev;
}

/* ============================================================================
 * 5. USER Handle Table (ntuser/inc/user.h, handtabl.c, validate.c)
 * ============================================================================ */

#define TYPE_FREE         0u
#define TYPE_WINDOW       1u
#define TYPE_MENU         2u
#define TYPE_CURSOR       3u
#define TYPE_SETWINDOWPOS 4u
#define TYPE_HOOK         5u
#define TYPE_CTYPES       20u

#define HMINDEXBITS       0x0000FFFFu
#define HMUNIQSHIFT       16u
#define USER_MAX_HANDLES  256u

typedef struct {
    ULONG  ulPayload;
    USHORT wUniq;
    BYTE   bType;
    BYTE   bFlags;
    USHORT cLockObj;
    USHORT usNextFree;
} USER_PHE;

static USER_PHE g_user_table[USER_MAX_HANDLES];
static ULONG    g_user_free_head = 0;
static ULONG    g_user_max_alloc = 1u; /* slot 0 reserved (NULL handle) */
static ULONG    g_user_in_use = 0;
static BOOL     g_user_inited = FALSE;

WASM_EXPORT BOOL HMInitHandleTable(void) {
    ULONG i;
    w32k_zero(g_user_table, sizeof(g_user_table));
    g_user_free_head = 0;
    g_user_max_alloc = 1u;
    g_user_in_use = 0;
    for (i = 0; i < USER_MAX_HANDLES; ++i) {
        g_user_table[i].usNextFree = 0xFFFFu;
    }
    g_user_inited = TRUE;
    return TRUE;
}

WASM_EXPORT HANDLE HMAllocObject(ULONG payload, BYTE bType) {
    ULONG idx;
    USER_PHE *phe;
    if (!g_user_inited) {
        HMInitHandleTable();
    }
    if (bType == TYPE_FREE || bType >= TYPE_CTYPES) {
        return 0;
    }
    if (g_user_free_head != 0) {
        idx = g_user_free_head;
        g_user_free_head = g_user_table[idx].usNextFree;
    } else if (g_user_max_alloc < USER_MAX_HANDLES) {
        idx = g_user_max_alloc++;
    } else {
        return 0;
    }
    phe = &g_user_table[idx];
    phe->wUniq = (USHORT)((phe->wUniq + 1u) & 0x7FFFu);
    if (phe->wUniq == 0) phe->wUniq = 1u;
    phe->ulPayload = payload;
    phe->bType = bType;
    phe->bFlags = 1u;
    phe->cLockObj = 0;
    phe->usNextFree = 0xFFFFu;
    g_user_in_use++;
    return ((ULONG)phe->wUniq << HMUNIQSHIFT) | idx;
}

static USER_PHE *hm_lookup(HANDLE h, BYTE expected_type) {
    ULONG idx = h & HMINDEXBITS;
    USHORT uniq = (USHORT)((h >> HMUNIQSHIFT) & 0xFFFFu);
    USER_PHE *phe;
    if (!g_user_inited || idx == 0 || idx >= g_user_max_alloc) {
        return NULL;
    }
    phe = &g_user_table[idx];
    if (phe->bType == TYPE_FREE || phe->wUniq != uniq) {
        return NULL;
    }
    if (expected_type != TYPE_FREE && phe->bType != expected_type) {
        return NULL;
    }
    return phe;
}

WASM_EXPORT BOOL HMValidateHandle(HANDLE h, BYTE expected_type) {
    return hm_lookup(h, expected_type) != NULL ? TRUE : FALSE;
}

WASM_EXPORT BOOL HMLockObject(HANDLE h) {
    USER_PHE *phe = hm_lookup(h, TYPE_FREE);
    if (!phe || phe->cLockObj == 0xFFFFu) return FALSE;
    phe->cLockObj++;
    return TRUE;
}

WASM_EXPORT BOOL HMUnlockObject(HANDLE h) {
    USER_PHE *phe = hm_lookup(h, TYPE_FREE);
    if (!phe || phe->cLockObj == 0) return FALSE;
    phe->cLockObj--;
    return TRUE;
}

WASM_EXPORT ULONG HMGetHandleType(HANDLE h) {
    USER_PHE *phe = hm_lookup(h, TYPE_FREE);
    return phe ? (ULONG)phe->bType : TYPE_FREE;
}

WASM_EXPORT BOOL HMFreeObject(HANDLE h) {
    USER_PHE *phe = hm_lookup(h, TYPE_FREE);
    ULONG idx = h & HMINDEXBITS;
    if (!phe || phe->cLockObj != 0) return FALSE;
    phe->bType = TYPE_FREE;
    phe->bFlags = 0;
    phe->ulPayload = 0;
    phe->usNextFree = (USHORT)g_user_free_head;
    g_user_free_head = idx;
    if (g_user_in_use > 0) g_user_in_use--;
    return TRUE;
}

WASM_EXPORT ULONG HMGetHandleCount(void) {
    return g_user_in_use;
}

/* ============================================================================
 * 6. USER Window Manager, Client Rect, Hit-Test, Message Queue
 *    (winmgr.c, calcclrc.c, winwhere.c, queue.c)
 * ============================================================================ */

#define WS_VISIBLE          0x10000000u
#define WS_DISABLED         0x08000000u
#define WS_MINIMIZE         0x20000000u
#define WS_CAPTION          0x00C00000u
#define WS_BORDER           0x00800000u
#define WS_DLGFRAME         0x00400000u
#define WS_VSCROLL          0x00200000u
#define WS_HSCROLL          0x00100000u
#define WS_SYSMENU          0x00080000u
#define WS_THICKFRAME       0x00040000u
#define WS_CHILD            0x40000000u

#define WS_EX_DLGMODALFRAME 0x00000001u
#define WS_EX_TRANSPARENT   0x00000020u
#define WS_EX_WINDOWEDGE    0x00000100u
#define WS_EX_CLIENTEDGE    0x00000200u
#define WS_EX_STATICEDGE    0x00020000u
#define WS_EX_LAYOUTRTL     0x00400000u

#define CWP_SKIPINVISIBLE   0x0001u
#define CWP_SKIPDISABLED    0x0002u
#define CWP_SKIPTRANSPARENT 0x0004u

#define HTNOWHERE      0
#define HTCLIENT       1
#define HTCAPTION      2
#define HTMINBUTTON    8
#define HTMAXBUTTON    9
#define HTLEFT         10
#define HTRIGHT        11
#define HTTOP          12
#define HTTOPLEFT      13
#define HTTOPRIGHT     14
#define HTBOTTOM       15
#define HTBOTTOMLEFT   16
#define HTBOTTOMRIGHT  17
#define HTCLOSE        20

#define SYS_CXBORDER   1
#define SYS_CYBORDER   1
#define SYS_CXEDGE     2
#define SYS_CYEDGE     2
#define SYS_CYCAPTION  19
#define SYS_CYMENU     19
#define SYS_CXVSCROLL  16
#define SYS_CYHSCROLL  16
#define SYS_GCLBORDER  3

#define MAX_WINDOWS 64u

typedef struct {
    BOOL  bInUse;
    HWND  hwndSelf;
    HWND  hwndParent;
    HWND  hwndChild;
    HWND  hwndNext;
    DWORD dwStyle;
    DWORD dwExStyle;
    RECTL rcWindow;
    RECTL rcClient;
    BOOL  bHasMenu;
} W32K_WND;

static W32K_WND g_windows[MAX_WINDOWS];

/* Exact port of ntuser/rtl/winmgr.c GetWindowBorders */
WASM_EXPORT INT UserGetWindowBorders(DWORD lStyle, DWORD dwExStyle, BOOL fWindow, BOOL fClient) {
    INT cBorders = 0;
    if (fWindow) {
        if (dwExStyle & WS_EX_WINDOWEDGE) {
            cBorders += 2;
        } else if (dwExStyle & WS_EX_STATICEDGE) {
            cBorders += 1;
        }
        if ((lStyle & WS_CAPTION) || (dwExStyle & WS_EX_DLGMODALFRAME)) {
            cBorders += 1;
        }
        if (lStyle & WS_THICKFRAME) {
            cBorders += SYS_GCLBORDER;
        }
    }
    if (fClient) {
        if (dwExStyle & WS_EX_CLIENTEDGE) {
            cBorders += 2;
        }
    }
    return cBorders;
}

/* Exact port of ntuser/kernel/calcclrc.c xxxCalcClientRect core math */
WASM_EXPORT void UserCalcClientRect(DWORD style, DWORD exStyle, BOOL bHasMenu,
                                    const RECTL *rcWindow, RECTL *rcClient) {
    RECTL rc;
    INT cBorders;
    INT cxFrame, cyFrame;
    if (!rcWindow || !rcClient) return;

    rc = *rcWindow;
    if (style & WS_MINIMIZE) {
        rc.right = rc.left;
        rc.bottom = rc.top;
        *rcClient = rc;
        return;
    }

    if ((style & WS_CAPTION) == WS_CAPTION) {
        rc.top += SYS_CYCAPTION;
    }

    cBorders = UserGetWindowBorders(style, exStyle, TRUE, FALSE);
    cxFrame = cBorders * SYS_CXBORDER;
    cyFrame = cBorders * SYS_CYBORDER;
    rc.left   += cxFrame;
    rc.top    += cyFrame;
    rc.right  -= cxFrame;
    rc.bottom -= cyFrame;

    if (!(style & WS_CHILD) && bHasMenu) {
        rc.top += SYS_CYMENU;
    }

    if (rc.top >= rc.bottom) {
        rc.bottom = rc.top;
        if (rc.left >= rc.right) rc.right = rc.left;
        *rcClient = rc;
        return;
    }
    if (rc.left >= rc.right) {
        rc.right = rc.left;
        *rcClient = rc;
        return;
    }

    if ((exStyle & WS_EX_CLIENTEDGE) &&
        (rc.right - rc.left >= 2 * SYS_CXEDGE) &&
        (rc.bottom - rc.top >= 2 * SYS_CYEDGE)) {
        rc.left   += SYS_CXEDGE;
        rc.top    += SYS_CYEDGE;
        rc.right  -= SYS_CXEDGE;
        rc.bottom -= SYS_CYEDGE;
    }

    if ((style & WS_HSCROLL) && (rc.bottom - rc.top > SYS_CYHSCROLL)) {
        rc.bottom -= SYS_CYHSCROLL;
    }
    if ((style & WS_VSCROLL) && (rc.right - rc.left >= SYS_CXVSCROLL)) {
        rc.right -= SYS_CXVSCROLL;
    }

    *rcClient = rc;
}

static W32K_WND *wnd_lookup(HWND hwnd) {
    ULONG idx;
    if (!HMValidateHandle(hwnd, TYPE_WINDOW)) return NULL;
    idx = g_user_table[hwnd & HMINDEXBITS].ulPayload;
    if (idx >= MAX_WINDOWS || !g_windows[idx].bInUse) return NULL;
    return &g_windows[idx];
}

static void wnd_unlink_child(W32K_WND *parent, HWND hwndChild) {
    HWND *link;
    W32K_WND *cur;
    if (!parent) return;
    link = &parent->hwndChild;
    while (*link != 0) {
        if (*link == hwndChild) {
            cur = wnd_lookup(hwndChild);
            *link = cur ? cur->hwndNext : 0;
            if (cur) cur->hwndNext = 0;
            return;
        }
        cur = wnd_lookup(*link);
        if (!cur) return;
        link = &cur->hwndNext;
    }
}

WASM_EXPORT HWND UserCreateWindow(HWND hwndParent, DWORD style, DWORD exStyle,
                                  LONG x, LONG y, LONG cx, LONG cy, BOOL bHasMenu) {
    ULONG i;
    HWND h;
    W32K_WND *w;
    W32K_WND *parent = hwndParent ? wnd_lookup(hwndParent) : NULL;
    for (i = 0; i < MAX_WINDOWS; ++i) {
        if (!g_windows[i].bInUse) {
            h = HMAllocObject(i, TYPE_WINDOW);
            if (!h) return 0;
            w = &g_windows[i];
            w32k_zero(w, sizeof(*w));
            w->bInUse = TRUE;
            w->hwndSelf = h;
            w->hwndParent = parent ? hwndParent : 0;
            w->dwStyle = style;
            w->dwExStyle = exStyle;
            w->bHasMenu = bHasMenu;
            w->rcWindow.left = x;
            w->rcWindow.top = y;
            w->rcWindow.right = x + w32k_max(0, cx);
            w->rcWindow.bottom = y + w32k_max(0, cy);
            UserCalcClientRect(style, exStyle, bHasMenu, &w->rcWindow, &w->rcClient);
            if (parent) {
                w->hwndNext = parent->hwndChild;
                parent->hwndChild = h;
            }
            return h;
        }
    }
    return 0;
}

WASM_EXPORT BOOL UserDestroyWindow(HWND hwnd) {
    W32K_WND *w = wnd_lookup(hwnd);
    W32K_WND *parent;
    if (!w) return FALSE;
    parent = w->hwndParent ? wnd_lookup(w->hwndParent) : NULL;
    wnd_unlink_child(parent, hwnd);
    if (!HMFreeObject(hwnd)) return FALSE;
    w32k_zero(w, sizeof(*w));
    return TRUE;
}

WASM_EXPORT BOOL UserBringWindowToTop(HWND hwnd) {
    W32K_WND *w = wnd_lookup(hwnd);
    W32K_WND *parent;
    if (!w || !w->hwndParent) return FALSE;
    parent = wnd_lookup(w->hwndParent);
    if (!parent) return FALSE;
    wnd_unlink_child(parent, hwnd);
    w->hwndNext = parent->hwndChild;
    parent->hwndChild = hwnd;
    return TRUE;
}

WASM_EXPORT BOOL UserGetWindowRect(HWND hwnd, RECTL *rcOut) {
    W32K_WND *w = wnd_lookup(hwnd);
    if (!w || !rcOut) return FALSE;
    *rcOut = w->rcWindow;
    return TRUE;
}

WASM_EXPORT BOOL UserGetClientRect(HWND hwnd, RECTL *rcOut) {
    W32K_WND *w = wnd_lookup(hwnd);
    if (!w || !rcOut) return FALSE;
    *rcOut = w->rcClient;
    return TRUE;
}

WASM_EXPORT BOOL UserSetWindowRect(HWND hwnd, LONG x, LONG y, LONG cx, LONG cy) {
    W32K_WND *w = wnd_lookup(hwnd);
    if (!w) return FALSE;
    w->rcWindow.left = x;
    w->rcWindow.top = y;
    w->rcWindow.right = x + w32k_max(0, cx);
    w->rcWindow.bottom = y + w32k_max(0, cy);
    UserCalcClientRect(w->dwStyle, w->dwExStyle, w->bHasMenu, &w->rcWindow, &w->rcClient);
    return TRUE;
}

/* Exact port of ntuser/kernel/winwhere.c _ChildWindowFromPointEx */
WASM_EXPORT HWND UserChildWindowFromPointEx(HWND hwndParent, LONG x, LONG y, UINT uFlags) {
    W32K_WND *pwnd = wnd_lookup(hwndParent);
    W32K_WND *child;
    HWND cur;
    LONG sx, sy;
    if (!pwnd) return 0;

    if (pwnd->hwndParent != 0) {
        if (pwnd->dwExStyle & WS_EX_LAYOUTRTL) {
            sx = pwnd->rcClient.right - x;
        } else {
            sx = pwnd->rcClient.left + x;
        }
        sy = pwnd->rcClient.top + y;
    } else {
        sx = x;
        sy = y;
    }

    if (!GrePtInRect(&pwnd->rcClient, sx, sy)) {
        return 0;
    }

    for (cur = pwnd->hwndChild; cur != 0; cur = child->hwndNext) {
        child = wnd_lookup(cur);
        if (!child) break;
        if ((uFlags & CWP_SKIPINVISIBLE) && !(child->dwStyle & WS_VISIBLE)) {
            continue;
        }
        if ((uFlags & CWP_SKIPDISABLED) && (child->dwStyle & WS_DISABLED)) {
            continue;
        }
        if ((uFlags & CWP_SKIPTRANSPARENT) && (child->dwExStyle & WS_EX_TRANSPARENT)) {
            continue;
        }
        if (GrePtInRect(&child->rcWindow, sx, sy)) {
            return child->hwndSelf;
        }
    }
    return pwnd->hwndSelf;
}

WASM_EXPORT INT UserHitTestNonClient(HWND hwnd, LONG x, LONG y) {
    W32K_WND *w = wnd_lookup(hwnd);
    LONG b;
    BOOL left, right, top, bottom;
    if (!w || !GrePtInRect(&w->rcWindow, x, y)) {
        return HTNOWHERE;
    }
    if (GrePtInRect(&w->rcClient, x, y)) {
        return HTCLIENT;
    }
    if (w->dwStyle & WS_THICKFRAME) {
        b = w32k_max(4, UserGetWindowBorders(w->dwStyle, w->dwExStyle, TRUE, FALSE));
        left   = (x < w->rcWindow.left + b);
        right  = (x >= w->rcWindow.right - b);
        top    = (y < w->rcWindow.top + b);
        bottom = (y >= w->rcWindow.bottom - b);
        if (top && left) return HTTOPLEFT;
        if (top && right) return HTTOPRIGHT;
        if (bottom && left) return HTBOTTOMLEFT;
        if (bottom && right) return HTBOTTOMRIGHT;
        if (left) return HTLEFT;
        if (right) return HTRIGHT;
        if (top) return HTTOP;
        if (bottom) return HTBOTTOM;
    }
    if ((w->dwStyle & WS_CAPTION) == WS_CAPTION &&
        y < w->rcWindow.top + SYS_CYCAPTION + SYS_CYBORDER * 4) {
        return HTCAPTION;
    }
    return HTCLIENT;
}

/* ---- Thread Message Queue Ring Buffer (queue.c) ---- */

#define MAX_QUEUES 4u
#define QUEUE_CAP  64u

typedef struct {
    HWND  hwnd;
    UINT  message;
    ULONG wParam;
    LONG  lParam;
    ULONG time;
} W32K_QMSG;

typedef struct {
    W32K_QMSG ring[QUEUE_CAP];
    ULONG     head;
    ULONG     tail;
    ULONG     count;
    BOOL      bQuit;
    ULONG     uExitCode;
} W32K_QUEUE;

static W32K_QUEUE g_queues[MAX_QUEUES];

WASM_EXPORT void UserClearQueue(ULONG qid) {
    if (qid >= MAX_QUEUES) return;
    w32k_zero(&g_queues[qid], sizeof(W32K_QUEUE));
}

WASM_EXPORT BOOL UserPostMessage(ULONG qid, HWND hwnd, UINT message,
                                 ULONG wParam, LONG lParam, ULONG time) {
    W32K_QUEUE *q;
    W32K_QMSG *m;
    if (qid >= MAX_QUEUES) return FALSE;
    q = &g_queues[qid];
    if (message == 0x0012u) { /* WM_QUIT */
        q->bQuit = TRUE;
        q->uExitCode = wParam;
        return TRUE;
    }
    if (q->count >= QUEUE_CAP) {
        return FALSE;
    }
    m = &q->ring[q->tail];
    m->hwnd = hwnd;
    m->message = message;
    m->wParam = wParam;
    m->lParam = lParam;
    m->time = time;
    q->tail = (q->tail + 1u) % QUEUE_CAP;
    q->count++;
    return TRUE;
}

WASM_EXPORT BOOL UserPeekMessage(ULONG qid, W32K_QMSG *out, BOOL bRemove) {
    W32K_QUEUE *q;
    if (qid >= MAX_QUEUES || !out) return FALSE;
    q = &g_queues[qid];
    if (q->count > 0) {
        *out = q->ring[q->head];
        if (bRemove) {
            q->head = (q->head + 1u) % QUEUE_CAP;
            q->count--;
        }
        return TRUE;
    }
    if (q->bQuit) {
        out->hwnd = 0;
        out->message = 0x0012u; /* WM_QUIT */
        out->wParam = q->uExitCode;
        out->lParam = 0;
        out->time = 0;
        if (bRemove) {
            q->bQuit = FALSE;
        }
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT ULONG UserGetQueueCount(ULONG qid) {
    if (qid >= MAX_QUEUES) return 0u;
    return g_queues[qid].count + (g_queues[qid].bQuit ? 1u : 0u);
}

WASM_EXPORT INT UserAbsHelper(LONG v) {
    return w32k_abs(v);
}
