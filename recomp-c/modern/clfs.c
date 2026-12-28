/*
 * Modern Windows clfsw32.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK clfsw32.h, clfs.h, and winerror.h:
 *     CLFS_LSN (CLS_LSN 64-bit union), CLFS_CONTAINER_ID,
 *     CLFS_CONTAINER_STATE, CLFS_LOG_STATE, CLFS_LSN_INVALID, CLFS_LSN_NULL,
 *     ClfsLsnCreate, ClfsLsnContainer, ClfsLsnBlockOffset,
 *     ClfsLsnRecordSequence, ClfsLsnEqual, ClfsLsnLess, ClfsLsnGreater,
 *     ClfsLsnNull, ClfsLsnInvalid, ClfsLsnIncrement,
 *     ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER,
 *     ERROR_INSUFFICIENT_BUFFER, ERROR_CRC, ERROR_NOT_FOUND,
 *     ERROR_ALREADY_EXISTS, ERROR_OUTOFMEMORY, ERROR_LOG_FULL,
 *     ERROR_LOG_CORRUPTION_DETECTED, ERROR_LOG_BLOCK_VERSION.
 *   - Microsoft [MS-CLFS] Common Log File System wire format specification:
 *     CLFS_LOG_BLOCK_HEADER (112-byte on-disk header at offset 0x00),
 *     512-byte sector signature array encode/decode/verify for torn-write
 *     detection, IEEE 802.3 CRC-32 block checksum (polynomial 0xEDB88320
 *     with Checksum field zeroed), and BLF container metadata state machine.
 *
 * Notes on standalone behavior:
 *   - Static pools only (no heap, no OS imports, no file I/O).
 *   - Every 8-bit parameter exposed to JS wasm uses BYTE (uint8_t).
 *   - Zero imports. Zero warnings under -Wall -Wextra -Werror. Plain ASCII.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef uint32_t CLFS_CONTAINER_ID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 / CLFS error codes (winerror.h) ---- */

#define ERROR_SUCCESS                  ((DWORD)0u)
#define ERROR_INVALID_HANDLE           ((DWORD)6u)
#define ERROR_OUTOFMEMORY              ((DWORD)14u)
#define ERROR_CRC                      ((DWORD)23u)
#define ERROR_INVALID_PARAMETER        ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER      ((DWORD)122u)
#define ERROR_ALREADY_EXISTS           ((DWORD)183u)
#define ERROR_NOT_FOUND                ((DWORD)1168u)
#define ERROR_INVALID_STATE            ((DWORD)5023u)
#define ERROR_LOG_FULL                 ((DWORD)6603u)
#define ERROR_LOG_BLOCK_VERSION        ((DWORD)6607u)
#define ERROR_LOG_CORRUPTION_DETECTED  ((DWORD)6610u)
#define ERROR_LOG_CONTAINER_LIMIT      ((DWORD)6631u)
#define ERROR_LOG_LSN_INVALID          ((DWORD)6601u)

/* ---- CLFS constants (clfs.h / MS-CLFS) ---- */

#define CLFS_SECTOR_SIZE               512u
#define CLFS_SECTOR_SHIFT              9u
#define CLFS_SECTOR_MASK               0x1FFu
#define CLFS_BLOCK_OFFSET_MASK         0xFFFFFE00u
#define CLFS_RECORD_SEQ_MAX            0x1FFu
#define CLFS_CONTAINER_ID_MAX          0xFFFFFFFFu

#define CLFS_LSN_NULL_ULL              ((ULONGLONG)0x0000000000000000ULL)
#define CLFS_LSN_INVALID_ULL           ((ULONGLONG)0xFFFFFFFFFFFFFFFFULL)

#define CLFS_BLOCK_HEADER_SIZE         112u   /* 0x70 bytes */
#define CLFS_BLOCK_MAJOR_VERSION       ((BYTE)1u)
#define CLFS_BLOCK_MINOR_VERSION       ((BYTE)0u)
#define CLFS_BLOCK_RECORD_OFFSET_COUNT 16u
#define CLFS_BLOCK_CHECKSUM_OFFSET     0x0Cu

/* Sector signature flag bits in low byte of each 2-byte trailing signature. */
#define CLFS_SECTOR_FLAG_MIDDLE        ((BYTE)0x00u)
#define CLFS_SECTOR_FLAG_FIRST         ((BYTE)0x40u)
#define CLFS_SECTOR_FLAG_LAST          ((BYTE)0x80u)
#define CLFS_SECTOR_FLAG_SINGLE        ((BYTE)0xC0u)
#define CLFS_SECTOR_FLAG_DATA          ((BYTE)0x01u)
#define CLFS_SECTOR_FLAG_VALID_MASK    ((BYTE)0xC1u)

/* CLFS_CONTAINER_STATE flags (clfs.h) */
#define ClfsContainerInitializing              ((DWORD)0x01u)
#define ClfsContainerInactive                  ((DWORD)0x02u)
#define ClfsContainerActive                    ((DWORD)0x04u)
#define ClfsContainerActivePendingDelete       ((DWORD)0x08u)
#define ClfsContainerPendingArchive            ((DWORD)0x10u)
#define ClfsContainerPendingArchiveAndDelete   ((DWORD)0x20u)
#define ClfsContainerUnallocated               ((DWORD)0x40u)

/* CLFS log state flags (clfs.h) */
#define CLFS_LOG_UNINITIALIZED         ((DWORD)0x01u)
#define CLFS_LOG_CORRUPT               ((DWORD)0x02u)
#define CLFS_LOG_FLUSHING              ((DWORD)0x04u)
#define CLFS_LOG_ARCHIVE_ENABLED       ((DWORD)0x08u)
#define CLFS_LOG_SHUTDOWN              ((DWORD)0x10u)

/* Block header flags */
#define CLFS_BLOCK_FLAG_ENCODED        ((DWORD)0x00000001u)
#define CLFS_BLOCK_FLAG_DATA           ((DWORD)0x00000002u)
#define CLFS_BLOCK_FLAG_CONTROL        ((DWORD)0x00000004u)
#define CLFS_BLOCK_FLAG_RESTART        ((DWORD)0x00000008u)

/* Static pool limits */
#define CLFS_MAX_LOGS                  16u
#define CLFS_MAX_CONTAINERS            64u
#define CLFS_DEFAULT_CONTAINER_SIZE    ((ULONGLONG)(512u * 1024u))

/* ---- CLFS wire structures ---- */

typedef struct _CLFS_LSN {
    ULONGLONG ullOffset;
} CLFS_LSN;

typedef struct _CLFS_LOG_BLOCK_HEADER_EX {
    BYTE  MajorVersion;
    BYTE  MinorVersion;
    BYTE  Usn;
    BYTE  ClientId;
    WORD  TotalSectorCount;
    WORD  ValidSectorCount;
    DWORD Padding;
    DWORD Checksum;
    DWORD Flags;
    DWORD Reserved;
    ULONGLONG CurrentLsn;
    ULONGLONG NextLsn;
    DWORD RecordOffsets[CLFS_BLOCK_RECORD_OFFSET_COUNT];
    DWORD SignaturesOffset;
    DWORD Padding2;
} CLFS_LOG_BLOCK_HEADER_EX;

typedef struct _CLFS_CONTAINER_INFO_OUT {
    CLFS_CONTAINER_ID ContainerId;
    DWORD State;
    ULONGLONG PhysicalFileSize;
    ULONGLONG MinimumLsn;
    ULONGLONG MaximumLsn;
    DWORD BlockCount;
    DWORD Reserved;
} CLFS_CONTAINER_INFO_OUT;

typedef struct _CLFS_INFORMATION_OUT {
    ULONGLONG TotalAvailable;
    ULONGLONG CurrentAvailable;
    ULONGLONG TotalReservation;
    ULONGLONG BaseFileSize;
    ULONGLONG ContainerSize;
    DWORD TotalContainers;
    DWORD FreeContainers;
    DWORD TotalClients;
    DWORD Attributes;
    DWORD FlushThreshold;
    DWORD SectorSize;
    ULONGLONG MinArchiveTailLsn;
    ULONGLONG BaseLsn;
    ULONGLONG LastFlushedLsn;
    ULONGLONG LastLsn;
    ULONGLONG RestartLsn;
} CLFS_INFORMATION_OUT;

/* ---- Internal static pool types ---- */

typedef struct _CLFS_CONTAINER_SLOT {
    BOOL              inUse;
    CLFS_CONTAINER_ID id;
    DWORD             state;
    ULONGLONG         size;
    ULONGLONG         minLsn;
    ULONGLONG         maxLsn;
    DWORD             nextBlockOffset;
    DWORD             nextRecordSeq;
} CLFS_CONTAINER_SLOT;

typedef struct _CLFS_LOG_SLOT {
    BOOL                inUse;
    DWORD               generation;
    DWORD               logState;
    BYTE                usn;
    ULONGLONG           defaultContainerSize;
    DWORD               maxContainers;
    DWORD               containerCount;
    ULONGLONG           baseLsn;
    ULONGLONG           lastLsn;
    ULONGLONG           lastFlushedLsn;
    ULONGLONG           archiveTailLsn;
    ULONGLONG           restartLsn;
    DWORD               activeSlot;
    CLFS_CONTAINER_SLOT containers[CLFS_MAX_CONTAINERS];
} CLFS_LOG_SLOT;

static CLFS_LOG_SLOT g_logs[CLFS_MAX_LOGS];
static DWORD g_lastError = ERROR_SUCCESS;
static DWORD g_nextGen = 1u;

/* ---- Freestanding memory helpers ---- */

INTERNAL void clfs_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL WORD clfs_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL void clfs_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD clfs_read_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void clfs_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL ULONGLONG clfs_read_le64(const BYTE *p) {
    return (ULONGLONG)clfs_read_le32(p)
         | ((ULONGLONG)clfs_read_le32(p + 4) << 32);
}

INTERNAL void clfs_write_le64(BYTE *p, ULONGLONG v) {
    clfs_write_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    clfs_write_le32(p + 4, (DWORD)(v >> 32));
}

INTERNAL CLFS_LOG_SLOT *clfs_get_log(DWORD handle) {
    DWORD idx;
    DWORD gen;
    if (handle == 0u) {
        g_lastError = ERROR_INVALID_HANDLE;
        return NULL;
    }
    idx = (handle & 0xFFFFu) - 1u;
    gen = handle >> 16;
    if (idx >= CLFS_MAX_LOGS || !g_logs[idx].inUse || g_logs[idx].generation != gen) {
        g_lastError = ERROR_INVALID_HANDLE;
        return NULL;
    }
    return &g_logs[idx];
}

INTERNAL DWORD clfs_make_handle(DWORD idx, DWORD gen) {
    return ((gen & 0xFFFFu) << 16) | ((idx + 1u) & 0xFFFFu);
}

INTERNAL int clfs_find_container_idx(const CLFS_LOG_SLOT *log, CLFS_CONTAINER_ID cid) {
    DWORD i;
    for (i = 0; i < CLFS_MAX_CONTAINERS; i++) {
        if (log->containers[i].inUse && log->containers[i].id == cid) {
            return (int)i;
        }
    }
    return -1;
}

/* ---- Error and version exports ---- */

WASM_EXPORT DWORD ClfsGetLastError(void) {
    return g_lastError;
}

WASM_EXPORT void ClfsClearLastError(void) {
    g_lastError = ERROR_SUCCESS;
}

WASM_EXPORT DWORD ClfsGetVersion(void) {
    return ((DWORD)CLFS_BLOCK_MAJOR_VERSION << 16) | (DWORD)CLFS_BLOCK_MINOR_VERSION;
}

WASM_EXPORT DWORD ClfsGetBlockHeaderSize(void) {
    return CLFS_BLOCK_HEADER_SIZE;
}

WASM_EXPORT DWORD ClfsGetSectorSize(void) {
    return CLFS_SECTOR_SIZE;
}

/* ---- IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320) ---- */

WASM_EXPORT DWORD ClfsComputeCrc32(const BYTE *data, DWORD len, DWORD seed) {
    DWORD crc = ~seed;
    DWORD i;
    DWORD bit;
    if (data == NULL && len != 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0; i < len; i++) {
        crc ^= (DWORD)data[i];
        for (bit = 0; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return ~crc;
}

INTERNAL DWORD clfs_block_crc32(const BYTE *block, DWORD totalBytes) {
    DWORD crc = 0xFFFFFFFFu;
    DWORD i;
    DWORD bit;
    for (i = 0; i < totalBytes; i++) {
        BYTE b = block[i];
        /* CLFS computes CRC-32 with the 4-byte Checksum field at 0x0C zeroed. */
        if (i >= CLFS_BLOCK_CHECKSUM_OFFSET && i < CLFS_BLOCK_CHECKSUM_OFFSET + 4u) {
            b = 0u;
        }
        crc ^= (DWORD)b;
        for (bit = 0; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return ~crc;
}

/* ---- CLFS_LSN 64-bit math (clfs.h / clfsw32.h) ---- */

WASM_EXPORT ULONGLONG ClfsLsnCreate(CLFS_CONTAINER_ID cidContainer, ULONG offBlock, ULONG cRecord) {
    if (cRecord > CLFS_RECORD_SEQ_MAX || (offBlock & CLFS_SECTOR_MASK) != 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return CLFS_LSN_INVALID_ULL;
    }
    g_lastError = ERROR_SUCCESS;
    return ((ULONGLONG)cidContainer << 32)
         | ((ULONGLONG)(offBlock & CLFS_BLOCK_OFFSET_MASK))
         | ((ULONGLONG)(cRecord & CLFS_RECORD_SEQ_MAX));
}

WASM_EXPORT BOOL ClfsLsnCreateInto(
    CLFS_CONTAINER_ID cidContainer,
    ULONG offBlock,
    ULONG cRecord,
    CLFS_LSN *plsn
) {
    ULONGLONG v;
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    v = ClfsLsnCreate(cidContainer, offBlock, cRecord);
    plsn->ullOffset = v;
    return (v != CLFS_LSN_INVALID_ULL) ? TRUE : FALSE;
}

WASM_EXPORT CLFS_CONTAINER_ID ClfsLsnContainerU64(ULONGLONG lsn) {
    return (CLFS_CONTAINER_ID)(lsn >> 32);
}

WASM_EXPORT CLFS_CONTAINER_ID ClfsLsnContainer(const CLFS_LSN *plsn) {
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    return (CLFS_CONTAINER_ID)(plsn->ullOffset >> 32);
}

WASM_EXPORT ULONG ClfsLsnBlockOffsetU64(ULONGLONG lsn) {
    return (ULONG)(lsn & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK);
}

WASM_EXPORT ULONG ClfsLsnBlockOffset(const CLFS_LSN *plsn) {
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    return (ULONG)(plsn->ullOffset & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK);
}

WASM_EXPORT ULONG ClfsLsnBlockIndexU64(ULONGLONG lsn) {
    return (ULONG)((lsn & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK) >> CLFS_SECTOR_SHIFT);
}

WASM_EXPORT ULONG ClfsLsnRecordSequenceU64(ULONGLONG lsn) {
    return (ULONG)(lsn & (ULONGLONG)CLFS_RECORD_SEQ_MAX);
}

WASM_EXPORT ULONG ClfsLsnRecordSequence(const CLFS_LSN *plsn) {
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    return (ULONG)(plsn->ullOffset & (ULONGLONG)CLFS_RECORD_SEQ_MAX);
}

WASM_EXPORT BOOL ClfsLsnEqualU64(ULONGLONG lsn1, ULONGLONG lsn2) {
    return (lsn1 == lsn2) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnEqual(const CLFS_LSN *plsn1, const CLFS_LSN *plsn2) {
    if (plsn1 == NULL || plsn2 == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return (plsn1->ullOffset == plsn2->ullOffset) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnLessU64(ULONGLONG lsn1, ULONGLONG lsn2) {
    return (lsn1 < lsn2) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnLess(const CLFS_LSN *plsn1, const CLFS_LSN *plsn2) {
    if (plsn1 == NULL || plsn2 == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return (plsn1->ullOffset < plsn2->ullOffset) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnGreaterU64(ULONGLONG lsn1, ULONGLONG lsn2) {
    return (lsn1 > lsn2) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnGreater(const CLFS_LSN *plsn1, const CLFS_LSN *plsn2) {
    if (plsn1 == NULL || plsn2 == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return (plsn1->ullOffset > plsn2->ullOffset) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnNullU64(ULONGLONG lsn) {
    return (lsn == CLFS_LSN_NULL_ULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnNull(const CLFS_LSN *plsn) {
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return (plsn->ullOffset == CLFS_LSN_NULL_ULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnInvalidU64(ULONGLONG lsn) {
    return (lsn == CLFS_LSN_INVALID_ULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnInvalid(const CLFS_LSN *plsn) {
    if (plsn == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return TRUE;
    }
    return (plsn->ullOffset == CLFS_LSN_INVALID_ULL) ? TRUE : FALSE;
}

WASM_EXPORT ULONGLONG ClfsLsnIncrementU64(ULONGLONG lsn) {
    if (lsn == CLFS_LSN_INVALID_ULL) {
        g_lastError = ERROR_LOG_LSN_INVALID;
        return CLFS_LSN_INVALID_ULL;
    }
    /* Incrementing the packed 64-bit value carries record -> block offset -> container ID. */
    g_lastError = ERROR_SUCCESS;
    return lsn + 1ULL;
}

WASM_EXPORT BOOL ClfsLsnIncrementInto(const CLFS_LSN *plsn, CLFS_LSN *plsnOut) {
    ULONGLONG next;
    if (plsn == NULL || plsnOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    next = ClfsLsnIncrementU64(plsn->ullOffset);
    plsnOut->ullOffset = next;
    return (next != CLFS_LSN_INVALID_ULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ClfsLsnAdvanceBlock(
    const CLFS_LSN *plsn,
    DWORD cSectors,
    CLFS_LSN *plsnOut
) {
    CLFS_CONTAINER_ID cid;
    ULONG offBlock;
    ULONGLONG newOff;
    if (plsn == NULL || plsnOut == NULL || plsn->ullOffset == CLFS_LSN_INVALID_ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    cid = (CLFS_CONTAINER_ID)(plsn->ullOffset >> 32);
    offBlock = (ULONG)(plsn->ullOffset & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK);
    newOff = (ULONGLONG)offBlock + ((ULONGLONG)cSectors << CLFS_SECTOR_SHIFT);
    if (newOff > (ULONGLONG)CLFS_BLOCK_OFFSET_MASK) {
        if (cid == CLFS_CONTAINER_ID_MAX) {
            g_lastError = ERROR_LOG_FULL;
            plsnOut->ullOffset = CLFS_LSN_INVALID_ULL;
            return FALSE;
        }
        cid += 1u;
        newOff &= (ULONGLONG)CLFS_BLOCK_OFFSET_MASK;
    }
    plsnOut->ullOffset = ((ULONGLONG)cid << 32) | newOff;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsLsnDistance(
    const CLFS_LSN *plsnStart,
    const CLFS_LSN *plsnEnd,
    ULONG cbContainerSize,
    ULONGLONG *pcbDistance
) {
    CLFS_CONTAINER_ID cid1;
    CLFS_CONTAINER_ID cid2;
    ULONG off1;
    ULONG off2;
    ULONGLONG pos1;
    ULONGLONG pos2;
    if (plsnStart == NULL || plsnEnd == NULL || pcbDistance == NULL || cbContainerSize == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (plsnStart->ullOffset == CLFS_LSN_INVALID_ULL ||
        plsnEnd->ullOffset == CLFS_LSN_INVALID_ULL ||
        plsnEnd->ullOffset < plsnStart->ullOffset) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    cid1 = (CLFS_CONTAINER_ID)(plsnStart->ullOffset >> 32);
    cid2 = (CLFS_CONTAINER_ID)(plsnEnd->ullOffset >> 32);
    off1 = (ULONG)(plsnStart->ullOffset & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK);
    off2 = (ULONG)(plsnEnd->ullOffset & (ULONGLONG)CLFS_BLOCK_OFFSET_MASK);
    pos1 = (ULONGLONG)cid1 * (ULONGLONG)cbContainerSize + (ULONGLONG)off1;
    pos2 = (ULONGLONG)cid2 * (ULONGLONG)cbContainerSize + (ULONGLONG)off2;
    *pcbDistance = (pos2 >= pos1) ? (pos2 - pos1) : 0ULL;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

/* ---- CLFS_LOG_BLOCK_HEADER 112-byte pack / unpack / validate ---- */

WASM_EXPORT BOOL ClfsPackBlockHeader(
    const CLFS_LOG_BLOCK_HEADER_EX *pHdr,
    BYTE *pOut,
    DWORD cbOut
) {
    DWORD i;
    if (pHdr == NULL || pOut == NULL || cbOut < CLFS_BLOCK_HEADER_SIZE) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    clfs_zero(pOut, CLFS_BLOCK_HEADER_SIZE);
    pOut[0x00] = pHdr->MajorVersion;
    pOut[0x01] = pHdr->MinorVersion;
    pOut[0x02] = pHdr->Usn;
    pOut[0x03] = pHdr->ClientId;
    clfs_write_le16(pOut + 0x04, pHdr->TotalSectorCount);
    clfs_write_le16(pOut + 0x06, pHdr->ValidSectorCount);
    clfs_write_le32(pOut + 0x08, pHdr->Padding);
    clfs_write_le32(pOut + 0x0C, pHdr->Checksum);
    clfs_write_le32(pOut + 0x10, pHdr->Flags);
    clfs_write_le32(pOut + 0x14, pHdr->Reserved);
    clfs_write_le64(pOut + 0x18, pHdr->CurrentLsn);
    clfs_write_le64(pOut + 0x20, pHdr->NextLsn);
    for (i = 0; i < CLFS_BLOCK_RECORD_OFFSET_COUNT; i++) {
        clfs_write_le32(pOut + 0x28 + (i * 4u), pHdr->RecordOffsets[i]);
    }
    clfs_write_le32(pOut + 0x68, pHdr->SignaturesOffset);
    clfs_write_le32(pOut + 0x6C, pHdr->Padding2);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsUnpackBlockHeader(
    const BYTE *pIn,
    DWORD cbIn,
    CLFS_LOG_BLOCK_HEADER_EX *pHdr
) {
    DWORD i;
    if (pIn == NULL || pHdr == NULL || cbIn < CLFS_BLOCK_HEADER_SIZE) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    pHdr->MajorVersion = pIn[0x00];
    pHdr->MinorVersion = pIn[0x01];
    pHdr->Usn = pIn[0x02];
    pHdr->ClientId = pIn[0x03];
    pHdr->TotalSectorCount = clfs_read_le16(pIn + 0x04);
    pHdr->ValidSectorCount = clfs_read_le16(pIn + 0x06);
    pHdr->Padding = clfs_read_le32(pIn + 0x08);
    pHdr->Checksum = clfs_read_le32(pIn + 0x0C);
    pHdr->Flags = clfs_read_le32(pIn + 0x10);
    pHdr->Reserved = clfs_read_le32(pIn + 0x14);
    pHdr->CurrentLsn = clfs_read_le64(pIn + 0x18);
    pHdr->NextLsn = clfs_read_le64(pIn + 0x20);
    for (i = 0; i < CLFS_BLOCK_RECORD_OFFSET_COUNT; i++) {
        pHdr->RecordOffsets[i] = clfs_read_le32(pIn + 0x28 + (i * 4u));
    }
    pHdr->SignaturesOffset = clfs_read_le32(pIn + 0x68);
    pHdr->Padding2 = clfs_read_le32(pIn + 0x6C);
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD ClfsValidateBlockHeader(const BYTE *pBlock, DWORD cbBlock) {
    BYTE major;
    WORD totalSectors;
    WORD validSectors;
    DWORD sigOffset;
    DWORD sigBytes;
    DWORD expectedBlockBytes;
    if (pBlock == NULL || cbBlock < CLFS_BLOCK_HEADER_SIZE) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    major = pBlock[0x00];
    if (major != CLFS_BLOCK_MAJOR_VERSION) {
        g_lastError = ERROR_LOG_BLOCK_VERSION;
        return ERROR_LOG_BLOCK_VERSION;
    }
    totalSectors = clfs_read_le16(pBlock + 0x04);
    validSectors = clfs_read_le16(pBlock + 0x06);
    if (totalSectors == 0u || validSectors > totalSectors) {
        g_lastError = ERROR_LOG_CORRUPTION_DETECTED;
        return ERROR_LOG_CORRUPTION_DETECTED;
    }
    expectedBlockBytes = (DWORD)totalSectors * CLFS_SECTOR_SIZE;
    if (cbBlock < expectedBlockBytes) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    sigOffset = clfs_read_le32(pBlock + 0x68);
    sigBytes = (DWORD)totalSectors * 2u;
    if (sigOffset < CLFS_BLOCK_HEADER_SIZE || sigOffset + sigBytes < sigOffset) {
        g_lastError = ERROR_LOG_CORRUPTION_DETECTED;
        return ERROR_LOG_CORRUPTION_DETECTED;
    }
    /* Signature array must lie inside the first sector or before sector trailers. */
    if (sigOffset + sigBytes > expectedBlockBytes) {
        g_lastError = ERROR_LOG_CORRUPTION_DETECTED;
        return ERROR_LOG_CORRUPTION_DETECTED;
    }
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

INTERNAL BYTE clfs_sector_flag_for_index(WORD idx, WORD total, BYTE baseType) {
    BYTE flag = (BYTE)(baseType & CLFS_SECTOR_FLAG_DATA);
    if (total == 1u) {
        flag |= CLFS_SECTOR_FLAG_SINGLE;
    } else if (idx == 0u) {
        flag |= CLFS_SECTOR_FLAG_FIRST;
    } else if ((DWORD)idx + 1u == (DWORD)total) {
        flag |= CLFS_SECTOR_FLAG_LAST;
    } else {
        flag |= CLFS_SECTOR_FLAG_MIDDLE;
    }
    return flag;
}

/*
 * Encode a CLFS log block in place:
 *   1. Validates header bounds and sector count.
 *   2. Saves each 512-byte sector's trailing 2 bytes into SignaturesOffset.
 *   3. Replaces each trailing 2 bytes with (sectorFlag | (usn << 8)).
 *   4. Computes IEEE CRC-32 with Checksum field zeroed and stores at 0x0C.
 */
WASM_EXPORT DWORD ClfsEncodeBlockSignatures(
    BYTE *pBlock,
    DWORD cbBlock,
    BYTE usn,
    BYTE sectorTypeFlag
) {
    DWORD rc;
    WORD totalSectors;
    DWORD sigOffset;
    DWORD totalBytes;
    WORD i;
    DWORD flags;
    DWORD crc;

    rc = ClfsValidateBlockHeader(pBlock, cbBlock);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    totalSectors = clfs_read_le16(pBlock + 0x04);
    sigOffset = clfs_read_le32(pBlock + 0x68);
    totalBytes = (DWORD)totalSectors * CLFS_SECTOR_SIZE;

    /* Store USN and mark block encoded before hashing. */
    pBlock[0x02] = usn;
    flags = clfs_read_le32(pBlock + 0x10) | CLFS_BLOCK_FLAG_ENCODED;
    clfs_write_le32(pBlock + 0x10, flags);

    for (i = 0; i < totalSectors; i++) {
        DWORD trailerOff = ((DWORD)i * CLFS_SECTOR_SIZE) + (CLFS_SECTOR_SIZE - 2u);
        DWORD entryOff = sigOffset + ((DWORD)i * 2u);
        BYTE flag = clfs_sector_flag_for_index(i, totalSectors, sectorTypeFlag);
        WORD origTail = clfs_read_le16(pBlock + trailerOff);
        WORD sigWord = (WORD)flag | ((WORD)usn << 8);
        clfs_write_le16(pBlock + entryOff, origTail);
        clfs_write_le16(pBlock + trailerOff, sigWord);
    }

    crc = clfs_block_crc32(pBlock, totalBytes);
    clfs_write_le32(pBlock + CLFS_BLOCK_CHECKSUM_OFFSET, crc);
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Verify CRC-32 and every 512-byte sector signature without modifying data.
 */
WASM_EXPORT DWORD ClfsVerifyBlockSignatures(
    const BYTE *pBlock,
    DWORD cbBlock,
    BYTE sectorTypeFlag
) {
    DWORD rc;
    WORD totalSectors;
    DWORD totalBytes;
    BYTE usn;
    DWORD storedCrc;
    DWORD calcCrc;
    WORD i;

    rc = ClfsValidateBlockHeader(pBlock, cbBlock);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    totalSectors = clfs_read_le16(pBlock + 0x04);
    totalBytes = (DWORD)totalSectors * CLFS_SECTOR_SIZE;
    usn = pBlock[0x02];

    storedCrc = clfs_read_le32(pBlock + CLFS_BLOCK_CHECKSUM_OFFSET);
    calcCrc = clfs_block_crc32(pBlock, totalBytes);
    if (storedCrc != calcCrc) {
        g_lastError = ERROR_CRC;
        return ERROR_CRC;
    }

    for (i = 0; i < totalSectors; i++) {
        DWORD trailerOff = ((DWORD)i * CLFS_SECTOR_SIZE) + (CLFS_SECTOR_SIZE - 2u);
        BYTE flag = clfs_sector_flag_for_index(i, totalSectors, sectorTypeFlag);
        WORD expected = (WORD)flag | ((WORD)usn << 8);
        WORD actual = clfs_read_le16(pBlock + trailerOff);
        if (actual != expected) {
            g_lastError = ERROR_LOG_CORRUPTION_DETECTED;
            return ERROR_LOG_CORRUPTION_DETECTED;
        }
    }

    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Verify and decode a CLFS log block in place:
 *   1. Validates header, CRC-32, and every sector trailing signature.
 *   2. Restores original trailing 2 bytes from SignaturesOffset array.
 */
WASM_EXPORT DWORD ClfsDecodeBlockSignatures(
    BYTE *pBlock,
    DWORD cbBlock,
    BYTE sectorTypeFlag
) {
    DWORD rc;
    WORD totalSectors;
    DWORD sigOffset;
    WORD i;
    DWORD flags;

    rc = ClfsVerifyBlockSignatures(pBlock, cbBlock, sectorTypeFlag);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }

    totalSectors = clfs_read_le16(pBlock + 0x04);
    sigOffset = clfs_read_le32(pBlock + 0x68);
    for (i = 0; i < totalSectors; i++) {
        DWORD trailerOff = ((DWORD)i * CLFS_SECTOR_SIZE) + (CLFS_SECTOR_SIZE - 2u);
        DWORD entryOff = sigOffset + ((DWORD)i * 2u);
        WORD origTail = clfs_read_le16(pBlock + entryOff);
        clfs_write_le16(pBlock + trailerOff, origTail);
        clfs_write_le16(pBlock + entryOff, 0u);
    }

    flags = clfs_read_le32(pBlock + 0x10) & ~CLFS_BLOCK_FLAG_ENCODED;
    clfs_write_le32(pBlock + 0x10, flags);
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD ClfsInitBlockHeader(
    BYTE *pBlock,
    DWORD cbBlock,
    WORD totalSectors,
    BYTE clientId,
    BYTE usn,
    const CLFS_LSN *plsnCurrent,
    DWORD flags
) {
    CLFS_LOG_BLOCK_HEADER_EX hdr;
    DWORD sigOffset;
    DWORD totalBytes;
    if (pBlock == NULL || totalSectors == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    totalBytes = (DWORD)totalSectors * CLFS_SECTOR_SIZE;
    if (cbBlock < totalBytes) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    sigOffset = CLFS_BLOCK_HEADER_SIZE;
    if (sigOffset + ((DWORD)totalSectors * 2u) > CLFS_SECTOR_SIZE - 2u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    clfs_zero(&hdr, sizeof(hdr));
    hdr.MajorVersion = CLFS_BLOCK_MAJOR_VERSION;
    hdr.MinorVersion = CLFS_BLOCK_MINOR_VERSION;
    hdr.Usn = usn;
    hdr.ClientId = clientId;
    hdr.TotalSectorCount = totalSectors;
    hdr.ValidSectorCount = totalSectors;
    hdr.Flags = flags;
    hdr.CurrentLsn = (plsnCurrent != NULL) ? plsnCurrent->ullOffset : CLFS_LSN_NULL_ULL;
    hdr.NextLsn = CLFS_LSN_INVALID_ULL;
    hdr.SignaturesOffset = sigOffset;
    if (!ClfsPackBlockHeader(&hdr, pBlock, cbBlock)) {
        return g_lastError;
    }
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- BLF container pool (static, zero imports) ---- */

WASM_EXPORT void ClfsPoolReset(void) {
    clfs_zero(g_logs, sizeof(g_logs));
    g_lastError = ERROR_SUCCESS;
    g_nextGen = 1u;
}

WASM_EXPORT BOOL ClfsOpenLogPool(
    ULONG cbContainerSize,
    DWORD cMaxContainers,
    DWORD *pdwHandle
) {
    DWORD i;
    ULONGLONG cSize;
    if (pdwHandle == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *pdwHandle = 0u;
    if (cMaxContainers == 0u || cMaxContainers > CLFS_MAX_CONTAINERS) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    cSize = (cbContainerSize == 0u) ? CLFS_DEFAULT_CONTAINER_SIZE : (ULONGLONG)cbContainerSize;
    if ((cSize & (ULONGLONG)CLFS_SECTOR_MASK) != 0ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < CLFS_MAX_LOGS; i++) {
        if (!g_logs[i].inUse) {
            DWORD gen = g_nextGen++;
            if (g_nextGen == 0u || g_nextGen > 0xFFFFu) {
                g_nextGen = 1u;
            }
            clfs_zero(&g_logs[i], sizeof(g_logs[i]));
            g_logs[i].inUse = TRUE;
            g_logs[i].generation = gen;
            g_logs[i].logState = CLFS_LOG_UNINITIALIZED;
            g_logs[i].usn = 1u;
            g_logs[i].defaultContainerSize = cSize;
            g_logs[i].maxContainers = cMaxContainers;
            g_logs[i].baseLsn = CLFS_LSN_NULL_ULL;
            g_logs[i].lastLsn = CLFS_LSN_NULL_ULL;
            g_logs[i].lastFlushedLsn = CLFS_LSN_NULL_ULL;
            g_logs[i].archiveTailLsn = CLFS_LSN_NULL_ULL;
            g_logs[i].restartLsn = CLFS_LSN_INVALID_ULL;
            g_logs[i].activeSlot = 0xFFFFFFFFu;
            *pdwHandle = clfs_make_handle(i, gen);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL ClfsCloseLogPool(DWORD dwHandle) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    clfs_zero(log, sizeof(*log));
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsAddLogContainer(
    DWORD dwHandle,
    CLFS_CONTAINER_ID cid,
    ULONGLONG cbSize
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    ULONGLONG size;
    DWORD i;
    if (log == NULL) {
        return FALSE;
    }
    if (clfs_find_container_idx(log, cid) >= 0) {
        g_lastError = ERROR_ALREADY_EXISTS;
        return FALSE;
    }
    if (log->containerCount >= log->maxContainers) {
        g_lastError = ERROR_LOG_CONTAINER_LIMIT;
        return FALSE;
    }
    size = (cbSize == 0ULL) ? log->defaultContainerSize : cbSize;
    if ((size & (ULONGLONG)CLFS_SECTOR_MASK) != 0ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < CLFS_MAX_CONTAINERS; i++) {
        if (!log->containers[i].inUse) {
            CLFS_CONTAINER_SLOT *c = &log->containers[i];
            clfs_zero(c, sizeof(*c));
            c->inUse = TRUE;
            c->id = cid;
            c->state = ClfsContainerInactive;
            c->size = size;
            c->minLsn = ClfsLsnCreate(cid, 0u, 0u);
            c->maxLsn = ClfsLsnCreate(cid, (ULONG)(size - CLFS_SECTOR_SIZE), CLFS_RECORD_SEQ_MAX);
            c->nextBlockOffset = 0u;
            c->nextRecordSeq = 0u;
            log->containerCount++;
            if (log->activeSlot == 0xFFFFFFFFu) {
                c->state = ClfsContainerActive;
                log->activeSlot = i;
                log->logState &= ~CLFS_LOG_UNINITIALIZED;
                log->baseLsn = c->minLsn;
                log->lastLsn = c->minLsn;
                log->archiveTailLsn = c->minLsn;
            }
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_LOG_CONTAINER_LIMIT;
    return FALSE;
}

WASM_EXPORT BOOL ClfsRemoveLogContainer(
    DWORD dwHandle,
    CLFS_CONTAINER_ID cid,
    BOOL fForce
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    int idx;
    if (log == NULL) {
        return FALSE;
    }
    idx = clfs_find_container_idx(log, cid);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND;
        return FALSE;
    }
    if ((log->containers[idx].state & ClfsContainerActive) && !fForce) {
        log->containers[idx].state = ClfsContainerActivePendingDelete;
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    clfs_zero(&log->containers[idx], sizeof(log->containers[idx]));
    if (log->containerCount > 0u) {
        log->containerCount--;
    }
    if (log->activeSlot == (DWORD)idx) {
        DWORD i;
        log->activeSlot = 0xFFFFFFFFu;
        for (i = 0; i < CLFS_MAX_CONTAINERS; i++) {
            if (log->containers[i].inUse &&
                (log->containers[i].state == ClfsContainerInactive ||
                 log->containers[i].state == ClfsContainerActive)) {
                log->containers[i].state = ClfsContainerActive;
                log->activeSlot = i;
                break;
            }
        }
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsSetContainerState(
    DWORD dwHandle,
    CLFS_CONTAINER_ID cid,
    DWORD state
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    int idx;
    if (log == NULL) {
        return FALSE;
    }
    idx = clfs_find_container_idx(log, cid);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND;
        return FALSE;
    }
    log->containers[idx].state = state;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsQueryLogContainer(
    DWORD dwHandle,
    CLFS_CONTAINER_ID cid,
    CLFS_CONTAINER_INFO_OUT *pInfo
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    int idx;
    const CLFS_CONTAINER_SLOT *c;
    if (log == NULL) {
        return FALSE;
    }
    if (pInfo == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    idx = clfs_find_container_idx(log, cid);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND;
        return FALSE;
    }
    c = &log->containers[idx];
    pInfo->ContainerId = c->id;
    pInfo->State = c->state;
    pInfo->PhysicalFileSize = c->size;
    pInfo->MinimumLsn = c->minLsn;
    pInfo->MaximumLsn = c->maxLsn;
    pInfo->BlockCount = (DWORD)(c->size >> CLFS_SECTOR_SHIFT);
    pInfo->Reserved = 0u;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsGetContainerCount(DWORD dwHandle, DWORD *pcContainers) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (pcContainers == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *pcContainers = log->containerCount;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsGetLogFileInformation(
    DWORD dwHandle,
    CLFS_INFORMATION_OUT *pInfo
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    DWORD i;
    ULONGLONG totalBytes = 0ULL;
    ULONGLONG usedBytes = 0ULL;
    DWORD freeContainers = 0u;
    if (log == NULL) {
        return FALSE;
    }
    if (pInfo == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < CLFS_MAX_CONTAINERS; i++) {
        if (log->containers[i].inUse) {
            totalBytes += log->containers[i].size;
            usedBytes += (ULONGLONG)log->containers[i].nextBlockOffset;
            if (log->containers[i].state == ClfsContainerInactive) {
                freeContainers++;
            }
        }
    }
    clfs_zero(pInfo, sizeof(*pInfo));
    pInfo->TotalAvailable = totalBytes;
    pInfo->CurrentAvailable = (totalBytes >= usedBytes) ? (totalBytes - usedBytes) : 0ULL;
    pInfo->TotalReservation = 0ULL;
    pInfo->BaseFileSize = CLFS_BLOCK_HEADER_SIZE;
    pInfo->ContainerSize = log->defaultContainerSize;
    pInfo->TotalContainers = log->containerCount;
    pInfo->FreeContainers = freeContainers;
    pInfo->TotalClients = 1u;
    pInfo->Attributes = log->logState;
    pInfo->FlushThreshold = CLFS_SECTOR_SIZE;
    pInfo->SectorSize = CLFS_SECTOR_SIZE;
    pInfo->MinArchiveTailLsn = log->archiveTailLsn;
    pInfo->BaseLsn = log->baseLsn;
    pInfo->LastFlushedLsn = log->lastFlushedLsn;
    pInfo->LastLsn = log->lastLsn;
    pInfo->RestartLsn = log->restartLsn;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsAdvanceLogBase(DWORD dwHandle, const CLFS_LSN *plsnBase) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnBase == NULL || plsnBase->ullOffset == CLFS_LSN_INVALID_ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (plsnBase->ullOffset < log->baseLsn || plsnBase->ullOffset > log->lastLsn) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    log->baseLsn = plsnBase->ullOffset;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsSetEndOfLog(DWORD dwHandle, const CLFS_LSN *plsnEnd) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnEnd == NULL || plsnEnd->ullOffset == CLFS_LSN_INVALID_ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (plsnEnd->ullOffset < log->baseLsn) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    log->lastLsn = plsnEnd->ullOffset;
    log->lastFlushedLsn = plsnEnd->ullOffset;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsSetArchiveTail(DWORD dwHandle, const CLFS_LSN *plsnArchiveTail) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnArchiveTail == NULL || plsnArchiveTail->ullOffset == CLFS_LSN_INVALID_ULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    log->archiveTailLsn = plsnArchiveTail->ullOffset;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsGetBaseLsn(DWORD dwHandle, CLFS_LSN *plsnOut) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    plsnOut->ullOffset = log->baseLsn;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsGetLastLsn(DWORD dwHandle, CLFS_LSN *plsnOut) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    plsnOut->ullOffset = log->lastLsn;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsGetArchiveTail(DWORD dwHandle, CLFS_LSN *plsnOut) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    if (log == NULL) {
        return FALSE;
    }
    if (plsnOut == NULL) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    plsnOut->ullOffset = log->archiveTailLsn;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ClfsReserveAndAppendMeta(
    DWORD dwHandle,
    DWORD cbRecord,
    CLFS_LSN *plsnNew
) {
    CLFS_LOG_SLOT *log = clfs_get_log(dwHandle);
    CLFS_CONTAINER_SLOT *c;
    DWORD cbAligned;
    if (log == NULL) {
        return FALSE;
    }
    if (plsnNew == NULL || cbRecord == 0u) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (log->activeSlot == 0xFFFFFFFFu || !log->containers[log->activeSlot].inUse) {
        g_lastError = ERROR_LOG_FULL;
        return FALSE;
    }
    cbAligned = (cbRecord + CLFS_SECTOR_MASK) & CLFS_BLOCK_OFFSET_MASK;
    c = &log->containers[log->activeSlot];
    if ((ULONGLONG)c->nextBlockOffset + (ULONGLONG)cbAligned > c->size) {
        DWORD i;
        BOOL found = FALSE;
        for (i = 0; i < CLFS_MAX_CONTAINERS; i++) {
            if (log->containers[i].inUse && log->containers[i].state == ClfsContainerInactive) {
                log->containers[i].state = ClfsContainerActive;
                log->activeSlot = i;
                c = &log->containers[i];
                found = TRUE;
                break;
            }
        }
        if (!found) {
            g_lastError = ERROR_LOG_FULL;
            return FALSE;
        }
    }
    plsnNew->ullOffset = ClfsLsnCreate(c->id, c->nextBlockOffset, c->nextRecordSeq);
    log->lastLsn = plsnNew->ullOffset;
    c->nextRecordSeq++;
    if (c->nextRecordSeq > CLFS_RECORD_SEQ_MAX) {
        c->nextRecordSeq = 0u;
    }
    c->nextBlockOffset += cbAligned;
    log->usn++;
    if (log->usn == 0u) {
        log->usn = 1u;
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}
