/*
 * Modern Windows esent.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Microsoft Extensible Storage Engine (ESE / JET Blue) Database File
 *     (EDB) on-disk format specification:
 *       - DBFILEHDR_COMMON (0x89ABCDEF signature, XOR-32 header checksum,
 *         format version, file type, dbstate, dbtime, page size at 0x0EC,
 *         engine version, repair count)
 *       - PGHDR / PGHDR2 page headers (40-byte standard, 80-byte extended
 *         for 16 KiB and 32 KiB pages)
 *       - Page header flags (Root, Leaf, Parent/Branch, Empty, SpaceTree,
 *         Index, LongValue, NewRecordFormat, Scrubbed, ExtendedHeader,
 *         EccFormat)
 *       - XOR-32 legacy page/header checksum and Exchange 2007 / Vista+
 *         64-bit ECC checksum (single-block for 4/8 KiB, 4-block for
 *         16/32 KiB pages)
 *       - Slotted page tag directory (4-byte tags growing backward from
 *         end of page, 13-bit ib/cb + 3-bit flags for 4/8 KiB pages,
 *         15-bit ib/cb + flags for 16/32 KiB pages)
 *   - Windows SDK esent.h and winerror.h:
 *       JET_err* status codes and error classification semantics.
 *
 * Notes:
 *   - Standalone wasm32-freestanding: zero imports, static pools only,
 *     zero compiler warnings under -Wall -Wextra -Werror, plain ASCII only.
 *   - All 8-bit parameters exported to JS use uint8_t / BYTE to avoid
 *     wasm32 signed char sign-extension ABI mismatches.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  JET_ERR;

/* ---- Standard JET / ESE error codes (esent.h) ---- */

#define JET_errSuccess                ((JET_ERR)0)
#define JET_errInvalidParameter       ((JET_ERR)-1003)
#define JET_errOutOfBuffers           ((JET_ERR)-1012)
#define JET_errReadVerifyFailure      ((JET_ERR)-1018)
#define JET_errPageNotInitialized     ((JET_ERR)-1019)
#define JET_errInvalidBufferSize      ((JET_ERR)-1020)
#define JET_errBufferTooSmall         ((JET_ERR)-1038)
#define JET_errDatabaseCorrupted      ((JET_ERR)-1206)
#define JET_errInvalidDatabaseVersion ((JET_ERR)-1213)
#define JET_errInvalidDatabase        ((JET_ERR)-1216)
#define JET_errInvalidPageSize        ((JET_ERR)-1223)
#define JET_errKeyNotFound            ((JET_ERR)-1601)
#define JET_errRecordNotFound         ((JET_ERR)-1603)
#define JET_errRecordDeleted          ((JET_ERR)-1609)

/* ---- ESE on-disk constants ---- */

#define ESE_DB_SIGNATURE          0x89ABCDEFu
#define ESE_DB_HEADER_MIN_SIZE    0x100u
#define ESE_DB_HEADER_PAGE_SIZE   0x1000u

#define ESE_PAGE_SIZE_4K          4096u
#define ESE_PAGE_SIZE_8K          8192u
#define ESE_PAGE_SIZE_16K         16384u
#define ESE_PAGE_SIZE_32K         32768u

#define ESE_PAGE_HDR_SIZE_STD     40u
#define ESE_PAGE_HDR_SIZE_EXT     80u

#define ESE_TAG_SIZE              4u

/* File types (offset 0x00C) */
#define ESE_FILETYPE_DATABASE     0u
#define ESE_FILETYPE_STREAMING    1u

/* Database states (offset 0x034) */
#define ESE_DBSTATE_JUST_CREATED    1u
#define ESE_DBSTATE_DIRTY_SHUTDOWN  2u
#define ESE_DBSTATE_CLEAN_SHUTDOWN  3u
#define ESE_DBSTATE_BEING_CONVERTED 4u
#define ESE_DBSTATE_FORCE_DETACH    5u

/* Known ESE format versions (offset 0x008) */
#define ESE_FORMAT_VER_WIN2K_XP   0x00000620u
#define ESE_FORMAT_VER_EX2003     0x00000620u
#define ESE_FORMAT_VER_VISTA_PLUS 0x00000620u
#define ESE_FORMAT_VER_MIN        0x00000600u
#define ESE_FORMAT_VER_MAX        0x00000700u

/* Page header flags (offset 0x24) */
#define ESE_PAGE_FLAG_ROOT        0x00000001u
#define ESE_PAGE_FLAG_LEAF        0x00000002u
#define ESE_PAGE_FLAG_PARENT      0x00000004u
#define ESE_PAGE_FLAG_EMPTY       0x00000008u
#define ESE_PAGE_FLAG_SPACE_TREE  0x00000020u
#define ESE_PAGE_FLAG_INDEX       0x00000040u
#define ESE_PAGE_FLAG_LONG_VALUE  0x00000080u
#define ESE_PAGE_FLAG_NEW_FORMAT  0x00002000u
#define ESE_PAGE_FLAG_SCRUBBED    0x00004000u
#define ESE_PAGE_FLAG_EXT_HDR     0x00008000u
#define ESE_PAGE_FLAG_ECC_FORMAT  0x00010000u

/* Tag flags */
#define ESE_TAG_FLAG_VERSION      0x01u
#define ESE_TAG_FLAG_DELETED      0x02u
#define ESE_TAG_FLAG_COMPRESSED   0x04u

/* ECC validation results */
#define ESE_ECC_STATUS_OK            0
#define ESE_ECC_STATUS_SINGLE_BIT    1
#define ESE_ECC_STATUS_UNCORRECTABLE 2

/* DB file header offsets (DBFILEHDR_COMMON) */
#define DBHDR_OFF_CHECKSUM        0x000u
#define DBHDR_OFF_SIGNATURE       0x004u
#define DBHDR_OFF_VERSION         0x008u
#define DBHDR_OFF_FILETYPE        0x00Cu
#define DBHDR_OFF_DBTIME          0x010u
#define DBHDR_OFF_DBSTATE         0x034u
#define DBHDR_OFF_SHADOW_DISABLED 0x0CCu
#define DBHDR_OFF_LAST_OBJID      0x0D0u
#define DBHDR_OFF_MAJOR_VER       0x0D4u
#define DBHDR_OFF_MINOR_VER       0x0D8u
#define DBHDR_OFF_BUILD_NUM       0x0DCu
#define DBHDR_OFF_SP_NUM          0x0E0u
#define DBHDR_OFF_FORMAT_REV      0x0E4u
#define DBHDR_OFF_PAGE_SIZE       0x0ECu
#define DBHDR_OFF_REPAIR_COUNT    0x0F0u

/* Page header offsets (PGHDR / PGHDR2) */
#define PGHDR_OFF_CHECKSUM        0x00u
#define PGHDR_OFF_PGNO_STD        0x04u
#define PGHDR_OFF_DBTIME          0x08u
#define PGHDR_OFF_PGNO_PREV       0x10u
#define PGHDR_OFF_PGNO_NEXT       0x14u
#define PGHDR_OFF_OBJID_FDP       0x18u
#define PGHDR_OFF_CB_FREE         0x1Cu
#define PGHDR_OFF_CB_UNCOMM_FREE  0x1Eu
#define PGHDR_OFF_IB_MIC_FREE     0x20u
#define PGHDR_OFF_ITAG_MIC_FREE   0x22u
#define PGHDR_OFF_FLAGS           0x24u
/* Extended header (PGHDR2) offsets for 16/32 KiB pages */
#define PGHDR_OFF_ECC1            0x28u
#define PGHDR_OFF_ECC2            0x30u
#define PGHDR_OFF_ECC3            0x38u
#define PGHDR_OFF_PGNO_EXT        0x40u

/* ---- Parsed structures exported via accessors / caller buffers ---- */

typedef struct {
    DWORD ulChecksum;
    DWORD ulSignature;
    DWORD ulVersion;
    DWORD ulFileType;
    QWORD dbtimeDirtied;
    DWORD dbstate;
    DWORD fShadowingDisabled;
    DWORD ulLastObjId;
    DWORD dwMajorVersion;
    DWORD dwMinorVersion;
    DWORD dwBuildNumber;
    DWORD lSPNumber;
    DWORD ulFormatRevision;
    DWORD cbPageSize;
    DWORD ulRepairCount;
    DWORD fChecksumValid;
} ESE_DB_HEADER_INFO;

typedef struct {
    QWORD qwChecksum;
    DWORD pgnoThis;
    QWORD dbtimeDirtied;
    DWORD pgnoPrev;
    DWORD pgnoNext;
    DWORD objidFDP;
    WORD  cbFree;
    WORD  cbUncommittedFree;
    WORD  ibMicFree;
    WORD  itagMicFree;
    DWORD fFlags;
    DWORD cbHeader;
    DWORD fExtended;
} ESE_PAGE_HEADER_INFO;

typedef struct {
    DWORD inUse;
    ESE_DB_HEADER_INFO info;
} ESE_HEADER_SLOT;

#define ESE_MAX_HANDLES 8u
#define ESE_SCRATCH_SIZE ESE_PAGE_SIZE_32K

/* ---- Static pools (zero heap allocation, zero imports) ---- */

static ESE_HEADER_SLOT g_handles[ESE_MAX_HANDLES];
static BYTE g_scratch[ESE_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

INTERNAL void ese_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void ese_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Little-endian read/write helpers ---- */

INTERNAL WORD ese_rd16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD ese_rd32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD ese_rd64(const BYTE *p) {
    return (QWORD)ese_rd32(p) | ((QWORD)ese_rd32(p + 4) << 32);
}

INTERNAL void ese_wr16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void ese_wr32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void ese_wr64(BYTE *p, QWORD v) {
    ese_wr32(p, (DWORD)(v & 0xFFFFFFFFu));
    ese_wr32(p + 4, (DWORD)(v >> 32));
}

/* ---- Bit parity helper for 64-bit ECC checksum ---- */

INTERNAL DWORD ese_popcount_parity32(DWORD x) {
    x ^= x >> 16;
    x ^= x >> 8;
    x ^= x >> 4;
    x ^= x >> 2;
    x ^= x >> 1;
    return x & 1u;
}

/* ---- Page size and header helpers ---- */

WASM_EXPORT int32_t EseIsValidPageSize(DWORD cbPageSize) {
    return (cbPageSize == ESE_PAGE_SIZE_4K ||
            cbPageSize == ESE_PAGE_SIZE_8K ||
            cbPageSize == ESE_PAGE_SIZE_16K ||
            cbPageSize == ESE_PAGE_SIZE_32K) ? 1 : 0;
}

WASM_EXPORT DWORD EseGetPageHeaderSize(DWORD cbPageSize) {
    if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
        return ESE_PAGE_HDR_SIZE_EXT;
    }
    return ESE_PAGE_HDR_SIZE_STD;
}

WASM_EXPORT BYTE *EseGetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD EseGetScratchSize(void) {
    return ESE_SCRATCH_SIZE;
}

/* ---- Checksum calculators ---- */

/*
 * XOR-32 checksum over a buffer starting at skipOffset (typically 4 to skip
 * the stored checksum field at offset 0).
 */
WASM_EXPORT DWORD EseCalcXor32Checksum(
    const BYTE *buf,
    DWORD cbBuf,
    DWORD seed,
    DWORD skipOffset
) {
    DWORD xorVal = seed;
    DWORD off;

    if (!buf || (cbBuf & 3u) != 0u || (skipOffset & 3u) != 0u || skipOffset > cbBuf) {
        return 0u;
    }
    for (off = skipOffset; off < cbBuf; off += 4u) {
        xorVal ^= ese_rd32(buf + off);
    }
    return xorVal;
}

/*
 * ESE database file header checksum: XOR-32 seeded with 0x89ABCDEF over
 * bytes [4 .. cbHeaderPage - 1]. Standard header page is 4096 bytes.
 */
WASM_EXPORT DWORD EseCalcDbHeaderChecksum(const BYTE *buf, DWORD cbHeaderPage) {
    DWORD len = cbHeaderPage;
    if (!buf || len < ESE_DB_HEADER_MIN_SIZE || (len & 3u) != 0u) {
        return 0u;
    }
    return EseCalcXor32Checksum(buf, len, ESE_DB_SIGNATURE, 4u);
}

/*
 * Legacy (Windows 2000/XP/2003) page XOR-32 checksum.
 * Seeded with 0x89ABCDEF ^ pgno over bytes [4 .. cbPageSize - 1].
 */
WASM_EXPORT DWORD EseCalcLegacyPageChecksum(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD pgno
) {
    if (!page || !EseIsValidPageSize(cbPageSize)) {
        return 0u;
    }
    return EseCalcXor32Checksum(page, cbPageSize, ESE_DB_SIGNATURE ^ pgno, 4u);
}

/*
 * Exchange 2007 / Vista+ 64-bit ECC checksum over a byte range.
 * Computes 32-bit XOR parity in the low DWORD and 32-bit Hamming-style
 * parity syndrome in the high DWORD, excluding the 8-byte checksum slot
 * itself when skipOff < endOff.
 */
INTERNAL QWORD ese_calc_ecc_range(
    const BYTE *buf,
    DWORD startOff,
    DWORD endOff,
    DWORD skipOff,
    DWORD skipLen,
    DWORD skipOff2,
    DWORD skipLen2,
    DWORD pgno
) {
    DWORD xorAcc = ESE_DB_SIGNATURE ^ pgno;
    DWORD eccAcc = 0u;
    DWORD wordIdx = 0u;
    DWORD off;

    for (off = startOff; off + 4u <= endOff; off += 4u) {
        if ((skipLen != 0u && off >= skipOff && off < skipOff + skipLen) ||
            (skipLen2 != 0u && off >= skipOff2 && off < skipOff2 + skipLen2)) {
            wordIdx++;
            continue;
        }
        {
            DWORD w = ese_rd32(buf + off);
            xorAcc ^= w;
            if (ese_popcount_parity32(w)) {
                eccAcc ^= (wordIdx ^ 0xA5A55A5Au);
            }
            wordIdx++;
        }
    }
    return ((QWORD)eccAcc << 32) | (QWORD)xorAcc;
}

WASM_EXPORT QWORD EseCalcPageEccChecksum(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD pgno
) {
    if (!page || !EseIsValidPageSize(cbPageSize)) {
        return 0u;
    }
    return ese_calc_ecc_range(page, 0u, cbPageSize, PGHDR_OFF_CHECKSUM, 8u, 0u, 0u, pgno);
}

/*
 * Compute the 4 quadrant ECC checksums for an extended 16/32 KiB page.
 * outEcc must point to an array of 4 QWORDs.
 * Quadrant 0 skips all 4 stored ECC checksum fields in the extended header
 * (0x00..0x07 and 0x28..0x3F) so stamping ecc[1..3] never invalidates ecc[0].
 */
WASM_EXPORT JET_ERR EseCalcExtendedPageEccChecksums(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD pgno,
    QWORD *outEcc
) {
    DWORD qSize;
    DWORD q;

    if (!page || !outEcc) {
        return JET_errInvalidParameter;
    }
    if (cbPageSize != ESE_PAGE_SIZE_16K && cbPageSize != ESE_PAGE_SIZE_32K) {
        return JET_errInvalidPageSize;
    }

    qSize = cbPageSize / 4u;
    for (q = 0u; q < 4u; q++) {
        DWORD start = q * qSize;
        DWORD end = start + qSize;
        if (q == 0u) {
            outEcc[q] = ese_calc_ecc_range(
                page, start, end,
                PGHDR_OFF_CHECKSUM, 8u,
                PGHDR_OFF_ECC1, 24u,
                pgno
            );
        } else {
            outEcc[q] = ese_calc_ecc_range(
                page, start, end,
                0u, 0u,
                0u, 0u,
                pgno + q
            );
        }
    }
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EseStampPageChecksum(
    BYTE *page,
    DWORD cbPageSize,
    DWORD pgno,
    DWORD useEcc
) {
    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    if (useEcc) {
        DWORD flags = ese_rd32(page + PGHDR_OFF_FLAGS) | ESE_PAGE_FLAG_ECC_FORMAT;
        if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
            QWORD ecc[4];
            JET_ERR err;
            flags |= ESE_PAGE_FLAG_EXT_HDR;
            ese_wr32(page + PGHDR_OFF_FLAGS, flags);
            ese_wr32(page + PGHDR_OFF_PGNO_EXT, pgno);
            err = EseCalcExtendedPageEccChecksums(page, cbPageSize, pgno, ecc);
            if (err != JET_errSuccess) {
                return err;
            }
            ese_wr64(page + PGHDR_OFF_CHECKSUM, ecc[0]);
            ese_wr64(page + PGHDR_OFF_ECC1, ecc[1]);
            ese_wr64(page + PGHDR_OFF_ECC2, ecc[2]);
            ese_wr64(page + PGHDR_OFF_ECC3, ecc[3]);
        } else {
            QWORD ecc;
            ese_wr32(page + PGHDR_OFF_FLAGS, flags);
            ecc = EseCalcPageEccChecksum(page, cbPageSize, pgno);
            ese_wr64(page + PGHDR_OFF_CHECKSUM, ecc);
        }
    } else {
        DWORD xorVal;
        ese_wr32(page + PGHDR_OFF_PGNO_STD, pgno);
        xorVal = EseCalcLegacyPageChecksum(page, cbPageSize, pgno);
        ese_wr32(page + PGHDR_OFF_CHECKSUM, xorVal);
    }
    return JET_errSuccess;
}

/*
 * Classify ECC checksum mismatch between stored and computed 64-bit values:
 *   0 = ESE_ECC_STATUS_OK (exact match)
 *   1 = ESE_ECC_STATUS_SINGLE_BIT (single bit flip in XOR parity)
 *   2 = ESE_ECC_STATUS_UNCORRECTABLE (multi-bit or syndrome corruption)
 */
WASM_EXPORT int32_t EseClassifyEccDiff(QWORD stored, QWORD computed) {
    DWORD xorDiff;
    DWORD eccDiff;

    if (stored == computed) {
        return ESE_ECC_STATUS_OK;
    }
    xorDiff = (DWORD)((stored ^ computed) & 0xFFFFFFFFu);
    eccDiff = (DWORD)((stored ^ computed) >> 32);
    if (xorDiff != 0u && (xorDiff & (xorDiff - 1u)) == 0u && eccDiff != 0u) {
        return ESE_ECC_STATUS_SINGLE_BIT;
    }
    return ESE_ECC_STATUS_UNCORRECTABLE;
}

WASM_EXPORT JET_ERR EseVerifyPageChecksum(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD pgno,
    DWORD useEcc
) {
    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    if (useEcc) {
        if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
            QWORD ecc[4];
            JET_ERR err = EseCalcExtendedPageEccChecksums(page, cbPageSize, pgno, ecc);
            if (err != JET_errSuccess) {
                return err;
            }
            if (ese_rd64(page + PGHDR_OFF_CHECKSUM) != ecc[0] ||
                ese_rd64(page + PGHDR_OFF_ECC1) != ecc[1] ||
                ese_rd64(page + PGHDR_OFF_ECC2) != ecc[2] ||
                ese_rd64(page + PGHDR_OFF_ECC3) != ecc[3]) {
                return JET_errReadVerifyFailure;
            }
        } else {
            QWORD stored = ese_rd64(page + PGHDR_OFF_CHECKSUM);
            QWORD computed = EseCalcPageEccChecksum(page, cbPageSize, pgno);
            if (stored != computed) {
                return JET_errReadVerifyFailure;
            }
        }
    } else {
        DWORD stored = ese_rd32(page + PGHDR_OFF_CHECKSUM);
        DWORD computed = EseCalcLegacyPageChecksum(page, cbPageSize, pgno);
        if (stored != computed) {
            return JET_errReadVerifyFailure;
        }
    }
    return JET_errSuccess;
}

/* ---- Database file header (0x89ABCDEF) build / parse / validate ---- */

WASM_EXPORT JET_ERR EseBuildDbHeader(
    BYTE *buf,
    DWORD cbBuf,
    DWORD cbPageSize,
    DWORD ulVersion,
    DWORD dbstate
) {
    if (!buf) {
        return JET_errInvalidParameter;
    }
    if (cbBuf < ESE_DB_HEADER_PAGE_SIZE) {
        return JET_errBufferTooSmall;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    ese_zero(buf, cbBuf);
    ese_wr32(buf + DBHDR_OFF_SIGNATURE, ESE_DB_SIGNATURE);
    ese_wr32(buf + DBHDR_OFF_VERSION, ulVersion ? ulVersion : ESE_FORMAT_VER_VISTA_PLUS);
    ese_wr32(buf + DBHDR_OFF_FILETYPE, ESE_FILETYPE_DATABASE);
    ese_wr64(buf + DBHDR_OFF_DBTIME, 1u);
    ese_wr32(buf + DBHDR_OFF_DBSTATE, dbstate ? dbstate : ESE_DBSTATE_CLEAN_SHUTDOWN);
    ese_wr32(buf + DBHDR_OFF_MAJOR_VER, 10u);
    ese_wr32(buf + DBHDR_OFF_MINOR_VER, 0u);
    ese_wr32(buf + DBHDR_OFF_PAGE_SIZE, cbPageSize);
    ese_wr32(buf + DBHDR_OFF_CHECKSUM, EseCalcDbHeaderChecksum(buf, ESE_DB_HEADER_PAGE_SIZE));
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EseParseDbHeader(
    const BYTE *buf,
    DWORD cbBuf,
    ESE_DB_HEADER_INFO *outInfo
) {
    DWORD sig;
    DWORD ver;
    DWORD pageSize;
    DWORD storedChecksum;
    DWORD calcChecksum;

    if (!buf || !outInfo) {
        return JET_errInvalidParameter;
    }
    if (cbBuf < ESE_DB_HEADER_MIN_SIZE) {
        return JET_errInvalidBufferSize;
    }

    sig = ese_rd32(buf + DBHDR_OFF_SIGNATURE);
    if (sig != ESE_DB_SIGNATURE) {
        return JET_errInvalidDatabase;
    }

    ver = ese_rd32(buf + DBHDR_OFF_VERSION);
    if (ver < ESE_FORMAT_VER_MIN || ver > ESE_FORMAT_VER_MAX) {
        return JET_errInvalidDatabaseVersion;
    }

    pageSize = ese_rd32(buf + DBHDR_OFF_PAGE_SIZE);
    if (pageSize == 0u) {
        pageSize = ESE_PAGE_SIZE_4K;
    }
    if (!EseIsValidPageSize(pageSize)) {
        return JET_errInvalidPageSize;
    }

    storedChecksum = ese_rd32(buf + DBHDR_OFF_CHECKSUM);
    if (cbBuf >= ESE_DB_HEADER_PAGE_SIZE) {
        calcChecksum = EseCalcDbHeaderChecksum(buf, ESE_DB_HEADER_PAGE_SIZE);
    } else {
        calcChecksum = EseCalcDbHeaderChecksum(buf, cbBuf & ~3u);
    }

    outInfo->ulChecksum         = storedChecksum;
    outInfo->ulSignature        = sig;
    outInfo->ulVersion          = ver;
    outInfo->ulFileType         = ese_rd32(buf + DBHDR_OFF_FILETYPE);
    outInfo->dbtimeDirtied      = ese_rd64(buf + DBHDR_OFF_DBTIME);
    outInfo->dbstate            = ese_rd32(buf + DBHDR_OFF_DBSTATE);
    outInfo->fShadowingDisabled = ese_rd32(buf + DBHDR_OFF_SHADOW_DISABLED);
    outInfo->ulLastObjId        = ese_rd32(buf + DBHDR_OFF_LAST_OBJID);
    outInfo->dwMajorVersion     = ese_rd32(buf + DBHDR_OFF_MAJOR_VER);
    outInfo->dwMinorVersion     = ese_rd32(buf + DBHDR_OFF_MINOR_VER);
    outInfo->dwBuildNumber      = ese_rd32(buf + DBHDR_OFF_BUILD_NUM);
    outInfo->lSPNumber          = ese_rd32(buf + DBHDR_OFF_SP_NUM);
    outInfo->ulFormatRevision   = ese_rd32(buf + DBHDR_OFF_FORMAT_REV);
    outInfo->cbPageSize         = pageSize;
    outInfo->ulRepairCount      = ese_rd32(buf + DBHDR_OFF_REPAIR_COUNT);
    outInfo->fChecksumValid     = (storedChecksum == calcChecksum) ? 1u : 0u;
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EseValidateDbHeader(const BYTE *buf, DWORD cbBuf) {
    ESE_DB_HEADER_INFO info;
    JET_ERR err = EseParseDbHeader(buf, cbBuf, &info);
    if (err != JET_errSuccess) {
        return err;
    }
    if (!info.fChecksumValid) {
        return JET_errReadVerifyFailure;
    }
    return JET_errSuccess;
}

/* ---- Handle pool for parsed DB headers (JS convenience) ---- */

WASM_EXPORT int32_t EseOpenDbHeaderHandle(const BYTE *buf, DWORD cbBuf) {
    ESE_DB_HEADER_INFO info;
    JET_ERR err;
    DWORD i;

    err = EseParseDbHeader(buf, cbBuf, &info);
    if (err != JET_errSuccess) {
        return err;
    }
    for (i = 0u; i < ESE_MAX_HANDLES; i++) {
        if (!g_handles[i].inUse) {
            g_handles[i].inUse = 1u;
            g_handles[i].info = info;
            return (int32_t)(i + 1u);
        }
    }
    return JET_errOutOfBuffers;
}

WASM_EXPORT JET_ERR EseCloseDbHeaderHandle(int32_t handle) {
    if (handle <= 0 || (DWORD)handle > ESE_MAX_HANDLES) {
        return JET_errInvalidParameter;
    }
    g_handles[(DWORD)handle - 1u].inUse = 0u;
    ese_zero(&g_handles[(DWORD)handle - 1u].info, sizeof(ESE_DB_HEADER_INFO));
    return JET_errSuccess;
}

WASM_EXPORT DWORD EseHandleGetPageSize(int32_t handle) {
    if (handle <= 0 || (DWORD)handle > ESE_MAX_HANDLES || !g_handles[(DWORD)handle - 1u].inUse) {
        return 0u;
    }
    return g_handles[(DWORD)handle - 1u].info.cbPageSize;
}

WASM_EXPORT DWORD EseHandleGetVersion(int32_t handle) {
    if (handle <= 0 || (DWORD)handle > ESE_MAX_HANDLES || !g_handles[(DWORD)handle - 1u].inUse) {
        return 0u;
    }
    return g_handles[(DWORD)handle - 1u].info.ulVersion;
}

WASM_EXPORT DWORD EseHandleGetDbState(int32_t handle) {
    if (handle <= 0 || (DWORD)handle > ESE_MAX_HANDLES || !g_handles[(DWORD)handle - 1u].inUse) {
        return 0u;
    }
    return g_handles[(DWORD)handle - 1u].info.dbstate;
}

WASM_EXPORT DWORD EseHandleIsChecksumValid(int32_t handle) {
    if (handle <= 0 || (DWORD)handle > ESE_MAX_HANDLES || !g_handles[(DWORD)handle - 1u].inUse) {
        return 0u;
    }
    return g_handles[(DWORD)handle - 1u].info.fChecksumValid;
}

/* ---- Page header init / parse / flag helpers ---- */

WASM_EXPORT JET_ERR EsePageInit(
    BYTE *page,
    DWORD cbPageSize,
    DWORD pgno,
    DWORD objidFDP,
    DWORD flags,
    QWORD dbtime
) {
    DWORD cbHdr;
    DWORD cbData;

    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    ese_zero(page, cbPageSize);
    cbHdr = EseGetPageHeaderSize(cbPageSize);
    cbData = cbPageSize - cbHdr;

    if (cbHdr == ESE_PAGE_HDR_SIZE_EXT) {
        flags |= ESE_PAGE_FLAG_EXT_HDR | ESE_PAGE_FLAG_ECC_FORMAT;
        ese_wr32(page + PGHDR_OFF_PGNO_EXT, pgno);
    } else {
        if (flags & ESE_PAGE_FLAG_ECC_FORMAT) {
            /* 64-bit ECC occupies bytes 0x00..0x07 on small pages. */
        } else {
            ese_wr32(page + PGHDR_OFF_PGNO_STD, pgno);
        }
    }

    ese_wr64(page + PGHDR_OFF_DBTIME, dbtime);
    ese_wr32(page + PGHDR_OFF_OBJID_FDP, objidFDP);
    ese_wr16(page + PGHDR_OFF_CB_FREE, (WORD)cbData);
    ese_wr16(page + PGHDR_OFF_CB_UNCOMM_FREE, 0u);
    ese_wr16(page + PGHDR_OFF_IB_MIC_FREE, 0u);
    ese_wr16(page + PGHDR_OFF_ITAG_MIC_FREE, 0u);
    ese_wr32(page + PGHDR_OFF_FLAGS, flags);

    return EseStampPageChecksum(page, cbPageSize, pgno, (flags & ESE_PAGE_FLAG_ECC_FORMAT) ? 1u : 0u);
}

WASM_EXPORT JET_ERR EseParsePageHeader(
    const BYTE *page,
    DWORD cbPageSize,
    ESE_PAGE_HEADER_INFO *outInfo
) {
    DWORD flags;
    DWORD cbHdr;

    if (!page || !outInfo) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    flags = ese_rd32(page + PGHDR_OFF_FLAGS);
    cbHdr = (flags & ESE_PAGE_FLAG_EXT_HDR) ? ESE_PAGE_HDR_SIZE_EXT : ESE_PAGE_HDR_SIZE_STD;
    if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
        cbHdr = ESE_PAGE_HDR_SIZE_EXT;
    }

    outInfo->fFlags            = flags;
    outInfo->cbHeader          = cbHdr;
    outInfo->fExtended         = (cbHdr == ESE_PAGE_HDR_SIZE_EXT) ? 1u : 0u;
    outInfo->dbtimeDirtied     = ese_rd64(page + PGHDR_OFF_DBTIME);
    outInfo->pgnoPrev          = ese_rd32(page + PGHDR_OFF_PGNO_PREV);
    outInfo->pgnoNext          = ese_rd32(page + PGHDR_OFF_PGNO_NEXT);
    outInfo->objidFDP          = ese_rd32(page + PGHDR_OFF_OBJID_FDP);
    outInfo->cbFree            = ese_rd16(page + PGHDR_OFF_CB_FREE);
    outInfo->cbUncommittedFree = ese_rd16(page + PGHDR_OFF_CB_UNCOMM_FREE);
    outInfo->ibMicFree         = ese_rd16(page + PGHDR_OFF_IB_MIC_FREE);
    outInfo->itagMicFree       = ese_rd16(page + PGHDR_OFF_ITAG_MIC_FREE);

    if (outInfo->fExtended) {
        outInfo->qwChecksum = ese_rd64(page + PGHDR_OFF_CHECKSUM);
        outInfo->pgnoThis   = ese_rd32(page + PGHDR_OFF_PGNO_EXT);
    } else if (flags & ESE_PAGE_FLAG_ECC_FORMAT) {
        outInfo->qwChecksum = ese_rd64(page + PGHDR_OFF_CHECKSUM);
        outInfo->pgnoThis   = 0u;
    } else {
        outInfo->qwChecksum = (QWORD)ese_rd32(page + PGHDR_OFF_CHECKSUM);
        outInfo->pgnoThis   = ese_rd32(page + PGHDR_OFF_PGNO_STD);
    }
    return JET_errSuccess;
}

WASM_EXPORT DWORD EsePageGetFlags(const BYTE *page, DWORD cbPageSize) {
    if (!page || !EseIsValidPageSize(cbPageSize)) {
        return 0u;
    }
    return ese_rd32(page + PGHDR_OFF_FLAGS);
}

WASM_EXPORT int32_t EsePageIsRoot(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_ROOT) ? 1 : 0;
}

WASM_EXPORT int32_t EsePageIsLeaf(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_LEAF) ? 1 : 0;
}

WASM_EXPORT int32_t EsePageIsBranch(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_PARENT) ? 1 : 0;
}

WASM_EXPORT int32_t EsePageIsSpaceTree(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_SPACE_TREE) ? 1 : 0;
}

WASM_EXPORT int32_t EsePageIsIndex(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_INDEX) ? 1 : 0;
}

WASM_EXPORT int32_t EsePageIsLongValue(DWORD flags) {
    return (flags & ESE_PAGE_FLAG_LONG_VALUE) ? 1 : 0;
}

/* ---- Slotted page tag directory pack / parse / get / set / insert / validate ---- */

WASM_EXPORT DWORD EsePackTag(DWORD cbPageSize, WORD ib, WORD cb, BYTE flags) {
    WORD w0;
    WORD w1;

    if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
        w0 = (WORD)((ib & 0x7FFFu) | (((WORD)(flags & 0x01u)) << 15));
        w1 = (WORD)((cb & 0x7FFFu) | (((WORD)((flags >> 1) & 0x01u)) << 15));
    } else {
        w0 = (WORD)((ib & 0x1FFFu) | (((WORD)(flags & 0x07u)) << 13));
        w1 = (WORD)(cb & 0x1FFFu);
    }
    return (DWORD)w0 | ((DWORD)w1 << 16);
}

WASM_EXPORT void EseParseTag(
    DWORD cbPageSize,
    DWORD rawTag,
    WORD *outIb,
    WORD *outCb,
    BYTE *outFlags
) {
    WORD w0 = (WORD)(rawTag & 0xFFFFu);
    WORD w1 = (WORD)(rawTag >> 16);
    WORD ib;
    WORD cb;
    BYTE flags;

    if (cbPageSize == ESE_PAGE_SIZE_16K || cbPageSize == ESE_PAGE_SIZE_32K) {
        ib = (WORD)(w0 & 0x7FFFu);
        cb = (WORD)(w1 & 0x7FFFu);
        flags = (BYTE)(((w0 >> 15) & 0x01u) | (((w1 >> 15) & 0x01u) << 1));
    } else {
        ib = (WORD)(w0 & 0x1FFFu);
        cb = (WORD)(w1 & 0x1FFFu);
        flags = (BYTE)((w0 >> 13) & 0x07u);
    }

    if (outIb) {
        *outIb = ib;
    }
    if (outCb) {
        *outCb = cb;
    }
    if (outFlags) {
        *outFlags = flags;
    }
}

WASM_EXPORT DWORD EsePageGetTagCount(const BYTE *page, DWORD cbPageSize) {
    if (!page || !EseIsValidPageSize(cbPageSize)) {
        return 0u;
    }
    return (DWORD)ese_rd16(page + PGHDR_OFF_ITAG_MIC_FREE);
}

WASM_EXPORT JET_ERR EsePageGetTag(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD itag,
    WORD *outIb,
    WORD *outCb,
    BYTE *outFlags
) {
    DWORD count;
    DWORD tagOff;
    DWORD rawTag;

    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    count = (DWORD)ese_rd16(page + PGHDR_OFF_ITAG_MIC_FREE);
    if (itag >= count) {
        return JET_errRecordNotFound;
    }

    tagOff = cbPageSize - ((itag + 1u) * ESE_TAG_SIZE);
    if (tagOff < EseGetPageHeaderSize(cbPageSize)) {
        return JET_errDatabaseCorrupted;
    }

    rawTag = ese_rd32(page + tagOff);
    EseParseTag(cbPageSize, rawTag, outIb, outCb, outFlags);
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EsePageSetTag(
    BYTE *page,
    DWORD cbPageSize,
    DWORD itag,
    WORD ib,
    WORD cb,
    BYTE flags
) {
    DWORD tagOff;
    DWORD cbHdr;

    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    cbHdr = EseGetPageHeaderSize(cbPageSize);
    if ((itag + 1u) * ESE_TAG_SIZE > cbPageSize - cbHdr) {
        return JET_errBufferTooSmall;
    }

    tagOff = cbPageSize - ((itag + 1u) * ESE_TAG_SIZE);
    ese_wr32(page + tagOff, EsePackTag(cbPageSize, ib, cb, flags));
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EsePageInsertTagData(
    BYTE *page,
    DWORD cbPageSize,
    const BYTE *data,
    DWORD dataLen,
    BYTE flags,
    DWORD *outItag
) {
    DWORD cbHdr;
    DWORD ibMicFree;
    DWORD itagMicFree;
    DWORD tagDirStart;
    DWORD dataEnd;
    DWORD newTagDirStart;
    DWORD cbFree;
    DWORD needed;

    if (!page || (!data && dataLen > 0u)) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    cbHdr = EseGetPageHeaderSize(cbPageSize);
    ibMicFree = (DWORD)ese_rd16(page + PGHDR_OFF_IB_MIC_FREE);
    itagMicFree = (DWORD)ese_rd16(page + PGHDR_OFF_ITAG_MIC_FREE);
    tagDirStart = cbPageSize - (itagMicFree * ESE_TAG_SIZE);
    dataEnd = cbHdr + ibMicFree;
    needed = dataLen + ESE_TAG_SIZE;

    if (dataEnd > tagDirStart || dataEnd + needed > cbPageSize || needed > (tagDirStart - dataEnd)) {
        return JET_errBufferTooSmall;
    }

    newTagDirStart = tagDirStart - ESE_TAG_SIZE;
    if (dataLen > 0u) {
        ese_copy(page + dataEnd, data, dataLen);
    }
    ese_wr32(page + newTagDirStart, EsePackTag(cbPageSize, (WORD)ibMicFree, (WORD)dataLen, flags));

    ibMicFree += dataLen;
    itagMicFree += 1u;
    cbFree = newTagDirStart - (cbHdr + ibMicFree);

    ese_wr16(page + PGHDR_OFF_IB_MIC_FREE, (WORD)ibMicFree);
    ese_wr16(page + PGHDR_OFF_ITAG_MIC_FREE, (WORD)itagMicFree);
    ese_wr16(page + PGHDR_OFF_CB_FREE, (WORD)cbFree);

    if (outItag) {
        *outItag = itagMicFree - 1u;
    }
    return JET_errSuccess;
}

WASM_EXPORT JET_ERR EsePageDeleteTag(
    BYTE *page,
    DWORD cbPageSize,
    DWORD itag
) {
    WORD ib = 0u;
    WORD cb = 0u;
    BYTE flags = 0u;
    JET_ERR err;

    err = EsePageGetTag(page, cbPageSize, itag, &ib, &cb, &flags);
    if (err != JET_errSuccess) {
        return err;
    }
    if (flags & ESE_TAG_FLAG_DELETED) {
        return JET_errRecordDeleted;
    }
    flags |= ESE_TAG_FLAG_DELETED;
    return EsePageSetTag(page, cbPageSize, itag, ib, cb, flags);
}

WASM_EXPORT const BYTE *EsePageGetTagData(
    const BYTE *page,
    DWORD cbPageSize,
    DWORD itag,
    DWORD *outLen
) {
    WORD ib = 0u;
    WORD cb = 0u;
    BYTE flags = 0u;
    DWORD cbHdr;
    DWORD ibMicFree;

    if (EsePageGetTag(page, cbPageSize, itag, &ib, &cb, &flags) != JET_errSuccess) {
        return (const BYTE *)0;
    }
    cbHdr = EseGetPageHeaderSize(cbPageSize);
    ibMicFree = (DWORD)ese_rd16(page + PGHDR_OFF_IB_MIC_FREE);
    if ((DWORD)ib + (DWORD)cb > ibMicFree) {
        return (const BYTE *)0;
    }
    if (outLen) {
        *outLen = (DWORD)cb;
    }
    return page + cbHdr + ib;
}

WASM_EXPORT JET_ERR EsePageValidateTags(const BYTE *page, DWORD cbPageSize) {
    DWORD cbHdr;
    DWORD ibMicFree;
    DWORD itagMicFree;
    DWORD cbFree;
    DWORD tagDirBytes;
    DWORD tagDirStart;
    DWORD dataEnd;
    DWORD i;

    if (!page) {
        return JET_errInvalidParameter;
    }
    if (!EseIsValidPageSize(cbPageSize)) {
        return JET_errInvalidPageSize;
    }

    cbHdr = EseGetPageHeaderSize(cbPageSize);
    ibMicFree = (DWORD)ese_rd16(page + PGHDR_OFF_IB_MIC_FREE);
    itagMicFree = (DWORD)ese_rd16(page + PGHDR_OFF_ITAG_MIC_FREE);
    cbFree = (DWORD)ese_rd16(page + PGHDR_OFF_CB_FREE);

    tagDirBytes = itagMicFree * ESE_TAG_SIZE;
    if (tagDirBytes > cbPageSize - cbHdr) {
        return JET_errDatabaseCorrupted;
    }
    tagDirStart = cbPageSize - tagDirBytes;
    dataEnd = cbHdr + ibMicFree;

    if (dataEnd > tagDirStart) {
        return JET_errDatabaseCorrupted;
    }
    if (cbFree > (tagDirStart - dataEnd)) {
        return JET_errDatabaseCorrupted;
    }

    for (i = 0u; i < itagMicFree; i++) {
        WORD ib = 0u;
        WORD cb = 0u;
        BYTE flags = 0u;
        DWORD tagOff = cbPageSize - ((i + 1u) * ESE_TAG_SIZE);
        EseParseTag(cbPageSize, ese_rd32(page + tagOff), &ib, &cb, &flags);
        if ((flags & ESE_TAG_FLAG_DELETED) == 0u) {
            if ((DWORD)ib + (DWORD)cb > ibMicFree) {
                return JET_errDatabaseCorrupted;
            }
        }
    }
    return JET_errSuccess;
}
