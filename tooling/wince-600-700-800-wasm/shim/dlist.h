#ifndef _VIBE_WINCE_DLIST_H_
#define _VIBE_WINCE_DLIST_H_

#include <windows.h>

typedef struct _DLIST DLIST, *PDLIST;
struct _DLIST {
    PDLIST pFwd;
    PDLIST pBack;
};

typedef BOOL (*PFN_DLISTENUM)(PDLIST pItem, LPVOID pEnumData);

static __inline void InitDList(PDLIST pdl) {
    pdl->pFwd = pdl->pBack = pdl;
}

static __inline BOOL IsDListEmpty(const DLIST *pdl) {
    return pdl->pFwd == pdl;
}

static __inline void AddToDListHead(PDLIST pdlHead, PDLIST pdlItem) {
    pdlItem->pFwd = pdlHead->pFwd;
    pdlItem->pBack = pdlHead;
    pdlHead->pFwd->pBack = pdlItem;
    pdlHead->pFwd = pdlItem;
}

static __inline void AddToDListTail(PDLIST pdlHead, PDLIST pdlItem) {
    pdlItem->pFwd = pdlHead;
    pdlItem->pBack = pdlHead->pBack;
    pdlHead->pBack->pFwd = pdlItem;
    pdlHead->pBack = pdlItem;
}

static __inline void RemoveDList(PDLIST pdlItem) {
    pdlItem->pBack->pFwd = pdlItem->pFwd;
    pdlItem->pFwd->pBack = pdlItem->pBack;
}

PDLIST EnumerateDList(PDLIST phead, PFN_DLISTENUM pfnEnum, LPVOID pEnumData);
void DestroyDList(PDLIST phead, PFN_DLISTENUM pfnEnum, LPVOID pEnumData);
void MergeDList(PDLIST pdlDst, PDLIST pdlSrc);

#endif
