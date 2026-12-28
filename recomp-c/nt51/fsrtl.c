/*
 * NT 5.1 (Windows XP SP1) FsRtl (Filesystem Runtime Library) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/fsrtl/fsrtlpc.c:
 *       LocalLegalAnsiCharacterArray / FsRtlLegalAnsiCharacterArray
 *   - base/ntos/inc/fsrtl.h:
 *       FSRTL_FAT_LEGAL, FSRTL_HPFS_LEGAL, FSRTL_NTFS_LEGAL,
 *       FSRTL_WILD_CHARACTER, FSRTL_OLE_LEGAL, FSRTL_NTFS_STREAM_LEGAL,
 *       FsRtlTestAnsiCharacter, FsRtlIsAnsiCharacter*, FsRtlIsUnicodeCharacterWild
 *   - public/sdk/inc/ntioapi.h:
 *       ANSI_DOS_STAR ('<'), ANSI_DOS_QM ('>'), ANSI_DOS_DOT ('"'),
 *       DOS_STAR (L'<'), DOS_QM (L'>'), DOS_DOT (L'"')
 *   - base/ntos/fsrtl/name.c:
 *       FsRtlDissectName, FsRtlDoesNameContainWildCards,
 *       FsRtlAreNamesEqual, FsRtlIsNameInExpression
 *   - base/ntos/fsrtl/dbcsname.c:
 *       FsRtlDissectDbcs, FsRtlDoesDbcsContainWildCards,
 *       FsRtlIsDbcsInExpression, FsRtlIsFatDbcsLegal, FsRtlIsHpfsDbcsLegal
 *   - base/ntos/fsrtl/largemcb.c:
 *       FsRtlInitializeLargeMcb, FsRtlUninitializeLargeMcb, FsRtlResetLargeMcb,
 *       FsRtlAddLargeMcbEntry, FsRtlRemoveLargeMcbEntry, FsRtlTruncateLargeMcb,
 *       FsRtlLookupLargeMcbEntry, FsRtlLookupLastLargeMcbEntry,
 *       FsRtlLookupLastLargeMcbEntryAndIndex, FsRtlNumberOfRunsInLargeMcb,
 *       FsRtlGetNextLargeMcbEntry, FsRtlSplitLargeMcb
 *   - base/ntos/fsrtl/filelock.c:
 *       FsRtlInitializeFileLock, FsRtlUninitializeFileLock,
 *       FsRtlAreThereCurrentFileLocks, FsRtlFastLock,
 *       FsRtlFastUnlockSingle, FsRtlFastUnlockAll, FsRtlFastUnlockAllByKey,
 *       FsRtlFastCheckLockForRead, FsRtlFastCheckLockForWrite,
 *       FsRtlGetNextFileLock
 *   - base/ntos/fsrtl/tunnel.c:
 *       FsRtlInitializeTunnelCache, FsRtlDeleteTunnelCache,
 *       FsRtlAddToTunnelCache, FsRtlFindInTunnelCache,
 *       FsRtlDeleteKeyFromTunnelCache
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Legal character flags (base/ntos/inc/fsrtl.h) ---- */

#define FSRTL_FAT_LEGAL         0x01U
#define FSRTL_HPFS_LEGAL        0x02U
#define FSRTL_NTFS_LEGAL        0x04U
#define FSRTL_WILD_CHARACTER    0x08U
#define FSRTL_OLE_LEGAL         0x10U
#define FSRTL_NTFS_STREAM_LEGAL (FSRTL_NTFS_LEGAL | FSRTL_OLE_LEGAL)

/* ---- DOS wildcard characters (public/sdk/inc/ntioapi.h) ---- */

#define ANSI_DOS_STAR   ((BYTE)'<')
#define ANSI_DOS_QM     ((BYTE)'>')
#define ANSI_DOS_DOT    ((BYTE)'"')

#define DOS_STAR        ((WCHAR)L'<')
#define DOS_QM          ((WCHAR)L'>')
#define DOS_DOT         ((WCHAR)L'"')

/* ---- Limits for static pools ---- */

#define FSRTL_SCRATCH_BYTES      16384U
#define FSRTL_MATCH_ARRAY_CAP    512U

#define FSRTL_MAX_MCBS           16U
#define FSRTL_MAX_MCB_PAIRS      256U
#define FSRTL_UNUSED_LBN         ((LONGLONG)(-1))

#define FSRTL_MAX_FILE_LOCKS     16U
#define FSRTL_MAX_LOCKS_PER_FILE 128U

#define FSRTL_MAX_TUNNELS        4U
#define FSRTL_MAX_TUNNEL_ENTRIES 64U
#define FSRTL_TUNNEL_SHORT_CAP   16U
#define FSRTL_TUNNEL_LONG_CAP    64U
#define FSRTL_TUNNEL_DATA_CAP    64U

/* ---- Freestanding helpers ---- */

static void fsrtl_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void fsrtl_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static WCHAR fsrtl_upcase_wchar(WCHAR c, const WCHAR *upcase_table) {
    if (upcase_table != NULL) {
        return upcase_table[c];
    }
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - (WCHAR)('a' - 'A'));
    }
    if (c >= 0x00E0U && c <= 0x00F6U) {
        return (WCHAR)(c - 0x20U);
    }
    if (c >= 0x00F8U && c <= 0x00FEU) {
        return (WCHAR)(c - 0x20U);
    }
    return c;
}

/* ---- Scratch buffer for JS/wasm callers ---- */

static BYTE g_scratch[FSRTL_SCRATCH_BYTES];

WASM_EXPORT
BYTE *FsRtlGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT
uint32_t FsRtlGetScratchSize(void) {
    return FSRTL_SCRATCH_BYTES;
}

/* ---- Legal ANSI character table (base/ntos/fsrtl/fsrtlpc.c) ---- */

#define _FAT_  FSRTL_FAT_LEGAL
#define _HPFS_ FSRTL_HPFS_LEGAL
#define _NTFS_ FSRTL_NTFS_LEGAL
#define _OLE_  FSRTL_OLE_LEGAL
#define _WILD_ FSRTL_WILD_CHARACTER

static const BYTE g_legal_ansi_char_array[128] = {
    0                                   ,   /* 0x00 ^@ */
                                   _OLE_,   /* 0x01 ^A */
                                   _OLE_,   /* 0x02 ^B */
                                   _OLE_,   /* 0x03 ^C */
                                   _OLE_,   /* 0x04 ^D */
                                   _OLE_,   /* 0x05 ^E */
                                   _OLE_,   /* 0x06 ^F */
                                   _OLE_,   /* 0x07 ^G */
                                   _OLE_,   /* 0x08 ^H */
                                   _OLE_,   /* 0x09 ^I */
                                   _OLE_,   /* 0x0A ^J */
                                   _OLE_,   /* 0x0B ^K */
                                   _OLE_,   /* 0x0C ^L */
                                   _OLE_,   /* 0x0D ^M */
                                   _OLE_,   /* 0x0E ^N */
                                   _OLE_,   /* 0x0F ^O */
                                   _OLE_,   /* 0x10 ^P */
                                   _OLE_,   /* 0x11 ^Q */
                                   _OLE_,   /* 0x12 ^R */
                                   _OLE_,   /* 0x13 ^S */
                                   _OLE_,   /* 0x14 ^T */
                                   _OLE_,   /* 0x15 ^U */
                                   _OLE_,   /* 0x16 ^V */
                                   _OLE_,   /* 0x17 ^W */
                                   _OLE_,   /* 0x18 ^X */
                                   _OLE_,   /* 0x19 ^Y */
                                   _OLE_,   /* 0x1A ^Z */
                                   _OLE_,   /* 0x1B ESC */
                                   _OLE_,   /* 0x1C FS */
                                   _OLE_,   /* 0x1D GS */
                                   _OLE_,   /* 0x1E RS */
                                   _OLE_,   /* 0x1F US */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x20 space */
    _FAT_ | _HPFS_ | _NTFS_              ,  /* 0x21 ! */
                            _WILD_| _OLE_,  /* 0x22 " */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x23 # */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x24 $ */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x25 % */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x26 & */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x27 ' */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x28 ( */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x29 ) */
                            _WILD_| _OLE_,  /* 0x2A * */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x2B + */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x2C , */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x2D - */
    _FAT_ | _HPFS_ | _NTFS_              ,  /* 0x2E . */
    0                                    ,  /* 0x2F / */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x30 0 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x31 1 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x32 2 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x33 3 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x34 4 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x35 5 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x36 6 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x37 7 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x38 8 */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x39 9 */
                     _NTFS_              ,  /* 0x3A : */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x3B ; */
                            _WILD_| _OLE_,  /* 0x3C < */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x3D = */
                            _WILD_| _OLE_,  /* 0x3E > */
                            _WILD_| _OLE_,  /* 0x3F ? */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x40 @ */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x41 A */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x42 B */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x43 C */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x44 D */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x45 E */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x46 F */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x47 G */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x48 H */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x49 I */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4A J */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4B K */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4C L */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4D M */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4E N */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x4F O */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x50 P */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x51 Q */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x52 R */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x53 S */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x54 T */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x55 U */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x56 V */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x57 W */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x58 X */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x59 Y */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x5A Z */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x5B [ */
    0                                    ,  /* 0x5C backslash */
            _HPFS_ | _NTFS_       | _OLE_,  /* 0x5D ] */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x5E ^ */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x5F _ */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x60 ` */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x61 a */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x62 b */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x63 c */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x64 d */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x65 e */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x66 f */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x67 g */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x68 h */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x69 i */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6A j */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6B k */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6C l */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6D m */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6E n */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x6F o */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x70 p */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x71 q */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x72 r */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x73 s */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x74 t */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x75 u */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x76 v */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x77 w */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x78 x */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x79 y */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x7A z */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x7B { */
    0                             | _OLE_,  /* 0x7C | */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x7D } */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_,  /* 0x7E ~ */
    _FAT_ | _HPFS_ | _NTFS_       | _OLE_   /* 0x7F DEL */
};

#undef _FAT_
#undef _HPFS_
#undef _NTFS_
#undef _OLE_
#undef _WILD_

/* Optional DBCS lead-byte bitmap (default: all 0 for SBCS). */
static BYTE g_dbcs_lead_byte_map[256];
static BYTE g_dbcs_enabled = 0;

WASM_EXPORT
void FsRtlClearDbcsLeadByteTable(void) {
    fsrtl_zero(g_dbcs_lead_byte_map, sizeof(g_dbcs_lead_byte_map));
    g_dbcs_enabled = 0;
}

WASM_EXPORT
void FsRtlSetDbcsLeadByteRange(BYTE start, BYTE end) {
    uint32_t i;
    if (start > end) {
        return;
    }
    for (i = (uint32_t)start; i <= (uint32_t)end; i++) {
        g_dbcs_lead_byte_map[i] = 1;
    }
    g_dbcs_enabled = 1;
}

WASM_EXPORT
BYTE FsRtlIsLeadDbcsCharacter(BYTE c) {
    return g_dbcs_enabled ? g_dbcs_lead_byte_map[c] : 0;
}

static BYTE fsrtl_test_ansi_char(BYTE c, BYTE default_ret, BYTE wild_ok, BYTE flags) {
    if (c >= 0x80U) {
        return default_ret;
    }
    BYTE mask = (BYTE)(flags | (wild_ok ? FSRTL_WILD_CHARACTER : 0U));
    return (BYTE)((g_legal_ansi_char_array[c] & mask) != 0);
}

WASM_EXPORT
const BYTE *FsRtlGetLegalAnsiCharacterArray(void) {
    return g_legal_ansi_char_array;
}

WASM_EXPORT
BYTE FsRtlGetLegalAnsiCharacterFlags(BYTE c) {
    if (c >= 0x80U) {
        return (BYTE)(FSRTL_FAT_LEGAL | FSRTL_HPFS_LEGAL | FSRTL_NTFS_LEGAL);
    }
    return g_legal_ansi_char_array[c];
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterWild(BYTE c) {
    return fsrtl_test_ansi_char(c, 0, 0, FSRTL_WILD_CHARACTER);
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterLegalFat(BYTE c, BYTE wild_ok) {
    return fsrtl_test_ansi_char(c, 1, wild_ok, FSRTL_FAT_LEGAL);
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterLegalHpfs(BYTE c, BYTE wild_ok) {
    return fsrtl_test_ansi_char(c, 1, wild_ok, FSRTL_HPFS_LEGAL);
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterLegalNtfs(BYTE c, BYTE wild_ok) {
    return fsrtl_test_ansi_char(c, 1, wild_ok, FSRTL_NTFS_LEGAL);
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterLegalNtfsStream(BYTE c, BYTE wild_ok) {
    return fsrtl_test_ansi_char(c, 1, wild_ok, FSRTL_NTFS_STREAM_LEGAL);
}

WASM_EXPORT
BYTE FsRtlIsAnsiCharacterLegal(BYTE c, BYTE flags) {
    return fsrtl_test_ansi_char(c, 1, 0, flags);
}

WASM_EXPORT
BYTE FsRtlIsUnicodeCharacterWild(WCHAR c) {
    if (c >= 0x40U) {
        return 0;
    }
    return (BYTE)((g_legal_ansi_char_array[c] & FSRTL_WILD_CHARACTER) != 0);
}

WASM_EXPORT
BYTE FsRtlIsUnicodeCharacterLegalNtfs(WCHAR c, BYTE wild_ok) {
    if (c >= 0x80U) {
        return 1;
    }
    BYTE mask = (BYTE)(FSRTL_NTFS_LEGAL | (wild_ok ? FSRTL_WILD_CHARACTER : 0U));
    return (BYTE)((g_legal_ansi_char_array[c] & mask) != 0);
}

/* ---- Unicode name routines (base/ntos/fsrtl/name.c) ---- */

WASM_EXPORT
void FsRtlDissectName(
    const WCHAR *path,
    uint32_t path_chars,
    uint32_t *out_first_off,
    uint32_t *out_first_len,
    uint32_t *out_rem_off,
    uint32_t *out_rem_len
) {
    uint32_t i = 0;
    uint32_t first_start;

    if (out_first_off) *out_first_off = 0;
    if (out_first_len) *out_first_len = 0;
    if (out_rem_off)   *out_rem_off = 0;
    if (out_rem_len)   *out_rem_len = 0;

    if (path == NULL || path_chars == 0) {
        return;
    }

    if (path[0] == (WCHAR)L'\\') {
        i = 1;
    }

    for (first_start = i; i < path_chars && path[i] != (WCHAR)L'\\'; i++) {
        /* scan first component */
    }

    if (out_first_off) *out_first_off = first_start;
    if (out_first_len) *out_first_len = i - first_start;

    if (i < path_chars) {
        if (out_rem_off) *out_rem_off = i + 1;
        if (out_rem_len) *out_rem_len = path_chars - (i + 1);
    }
}

WASM_EXPORT
BYTE FsRtlDoesNameContainWildCards(const WCHAR *name, uint32_t name_chars) {
    uint32_t i;
    if (name == NULL || name_chars == 0) {
        return 0;
    }
    i = name_chars;
    while (i > 0) {
        i--;
        if (name[i] == (WCHAR)L'\\') {
            break;
        }
        if (FsRtlIsUnicodeCharacterWild(name[i])) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT
BYTE FsRtlAreNamesEqual(
    const WCHAR *a,
    uint32_t a_chars,
    const WCHAR *b,
    uint32_t b_chars,
    BYTE ignore_case,
    const WCHAR *upcase_table
) {
    uint32_t i;
    if (a_chars != b_chars) {
        return 0;
    }
    if (a_chars == 0) {
        return 1;
    }
    if (a == NULL || b == NULL) {
        return 0;
    }
    if (!ignore_case) {
        for (i = 0; i < a_chars; i++) {
            if (a[i] != b[i]) {
                return 0;
            }
        }
        return 1;
    }
    for (i = 0; i < a_chars; i++) {
        if (fsrtl_upcase_wchar(a[i], upcase_table) !=
            fsrtl_upcase_wchar(b[i], upcase_table)) {
            return 0;
        }
    }
    return 1;
}

/* Static NFA match arrays shared across name/dbcs expression matching. */
static USHORT g_match_buf_a[FSRTL_MATCH_ARRAY_CAP];
static USHORT g_match_buf_b[FSRTL_MATCH_ARRAY_CAP];

WASM_EXPORT
BYTE FsRtlIsNameInExpression(
    const WCHAR *expr,
    uint32_t expr_chars,
    const WCHAR *name,
    uint32_t name_chars,
    BYTE ignore_case,
    const WCHAR *upcase_table
) {
    USHORT *prev_matches = g_match_buf_a;
    USHORT *curr_matches = g_match_buf_b;
    uint32_t matches_count = 1;
    uint32_t name_offset = 0;
    uint32_t max_state;
    BYTE name_finished = 0;

    if (name_chars == 0 || expr_chars == 0) {
        return (BYTE)((name_chars + expr_chars) == 0);
    }
    if (expr == NULL || name == NULL) {
        return 0;
    }

    /* Fast path: expression is "*" */
    if (expr_chars == 1 && expr[0] == (WCHAR)L'*') {
        return 1;
    }

    /* Fast path: expression is "*X" with no further wildcards in X */
    if (expr[0] == (WCHAR)L'*') {
        uint32_t suffix_len = expr_chars - 1;
        if (!FsRtlDoesNameContainWildCards(expr + 1, suffix_len)) {
            uint32_t start;
            uint32_t i;
            if (name_chars < suffix_len) {
                return 0;
            }
            start = name_chars - suffix_len;
            for (i = 0; i < suffix_len; i++) {
                WCHAR nc = name[start + i];
                WCHAR ec = expr[1 + i];
                if (ignore_case) {
                    nc = fsrtl_upcase_wchar(nc, upcase_table);
                    ec = fsrtl_upcase_wchar(ec, upcase_table);
                }
                if (nc != ec) {
                    return 0;
                }
            }
            return 1;
        }
    }

    /* Guard against USHORT state overflow */
    if (expr_chars > 16000U) {
        return 0;
    }

    max_state = expr_chars * 2U;
    prev_matches[0] = 0;

    while (!name_finished) {
        WCHAR name_char = 0;
        uint32_t src_count = 0;
        uint32_t dest_count = 0;
        uint32_t prev_dest_count = 0;

        if (name_offset < name_chars) {
            name_char = name[name_offset++];
        } else {
            name_finished = 1;
            if (prev_matches[matches_count - 1] == (USHORT)max_state) {
                break;
            }
        }

        while (src_count < matches_count) {
            uint32_t expr_offset = (uint32_t)((prev_matches[src_count++] + 1U) / 2U);
            uint32_t step = 0;

            while (1) {
                uint32_t curr_state;
                WCHAR expr_char;

                if (expr_offset == expr_chars) {
                    break;
                }

                expr_offset += step;
                step = 1;
                curr_state = expr_offset * 2U;

                if (dest_count + 2U >= FSRTL_MATCH_ARRAY_CAP) {
                    return 0;
                }

                if (expr_offset == expr_chars) {
                    curr_matches[dest_count++] = (USHORT)max_state;
                    break;
                }

                expr_char = expr[expr_offset];

                if (expr_char == (WCHAR)L'*') {
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    curr_matches[dest_count++] = (USHORT)(curr_state + 3U);
                    continue;
                }

                if (expr_char == DOS_STAR) {
                    BYTE can_eat_dot = 0;
                    if (!name_finished && name_char == (WCHAR)L'.') {
                        uint32_t off;
                        for (off = name_offset; off < name_chars; off++) {
                            if (name[off] == (WCHAR)L'.') {
                                can_eat_dot = 1;
                                break;
                            }
                        }
                    }
                    if (name_finished || name_char != (WCHAR)L'.' || can_eat_dot) {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        curr_matches[dest_count++] = (USHORT)(curr_state + 3U);
                    } else {
                        curr_matches[dest_count++] = (USHORT)(curr_state + 3U);
                    }
                    continue;
                }

                curr_state += 2U;

                if (expr_char == DOS_QM) {
                    if (name_finished || name_char == (WCHAR)L'.') {
                        continue;
                    }
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    break;
                }

                if (expr_char == DOS_DOT) {
                    if (name_finished) {
                        continue;
                    }
                    if (name_char == (WCHAR)L'.') {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        break;
                    }
                }

                if (name_finished) {
                    break;
                }

                if (expr_char == (WCHAR)L'?') {
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    break;
                }

                if (ignore_case) {
                    if (fsrtl_upcase_wchar(expr_char, upcase_table) ==
                        fsrtl_upcase_wchar(name_char, upcase_table)) {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        break;
                    }
                } else {
                    if (expr_char == name_char) {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        break;
                    }
                }

                break;
            }

            while (src_count < matches_count && prev_dest_count < dest_count) {
                while (src_count < matches_count &&
                       prev_matches[src_count] < curr_matches[prev_dest_count]) {
                    src_count++;
                }
                prev_dest_count++;
            }
        }

        if (dest_count == 0) {
            return 0;
        }

        {
            USHORT *tmp = prev_matches;
            prev_matches = curr_matches;
            curr_matches = tmp;
        }
        matches_count = dest_count;
    }

    return (BYTE)(prev_matches[matches_count - 1] == (USHORT)max_state);
}

/* ---- DBCS / ANSI name routines (base/ntos/fsrtl/dbcsname.c) ---- */

static void fsrtl_get_dbcs(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t offset,
    WCHAR *out_char,
    uint32_t *out_len
) {
    if (FsRtlIsLeadDbcsCharacter(buf[offset]) && (offset + 1U) < buf_len) {
        *out_char = (WCHAR)((uint32_t)buf[offset] + (0x100U * (uint32_t)buf[offset + 1U]));
        *out_len = 2U;
    } else {
        *out_char = (WCHAR)buf[offset];
        *out_len = 1U;
    }
}

WASM_EXPORT
void FsRtlDissectDbcs(
    const BYTE *path,
    uint32_t path_bytes,
    uint32_t *out_first_off,
    uint32_t *out_first_len,
    uint32_t *out_rem_off,
    uint32_t *out_rem_len
) {
    uint32_t i = 0;
    uint32_t first_start;

    if (out_first_off) *out_first_off = 0;
    if (out_first_len) *out_first_len = 0;
    if (out_rem_off)   *out_rem_off = 0;
    if (out_rem_len)   *out_rem_len = 0;

    if (path == NULL || path_bytes == 0) {
        return;
    }

    if (path[0] == (BYTE)'\\') {
        i = 1;
    }

    for (first_start = i; i < path_bytes && path[i] != (BYTE)'\\'; i++) {
        if (FsRtlIsLeadDbcsCharacter(path[i]) && (i + 1U) < path_bytes) {
            i++;
        }
    }

    if (out_first_off) *out_first_off = first_start;
    if (out_first_len) *out_first_len = i - first_start;

    if (i < path_bytes) {
        if (out_rem_off) *out_rem_off = i + 1;
        if (out_rem_len) *out_rem_len = path_bytes - (i + 1);
    }
}

WASM_EXPORT
BYTE FsRtlDoesDbcsContainWildCards(const BYTE *name, uint32_t name_bytes) {
    uint32_t i;
    if (name == NULL || name_bytes == 0) {
        return 0;
    }
    for (i = 0; i < name_bytes; i++) {
        if (FsRtlIsLeadDbcsCharacter(name[i])) {
            if ((i + 1U) < name_bytes) {
                i++;
            }
        } else if (FsRtlIsAnsiCharacterWild(name[i])) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT
BYTE FsRtlIsDbcsInExpression(
    const BYTE *expr,
    uint32_t expr_bytes,
    const BYTE *name,
    uint32_t name_bytes
) {
    USHORT *prev_matches = g_match_buf_a;
    USHORT *curr_matches = g_match_buf_b;
    uint32_t matches_count = 1;
    uint32_t name_offset = 0;
    uint32_t max_state;
    BYTE name_finished = 0;

    if (name_bytes == 0 || expr_bytes == 0) {
        return (BYTE)((name_bytes + expr_bytes) == 0);
    }
    if (expr == NULL || name == NULL) {
        return 0;
    }

    /* Fast path: expression is "*" */
    if (expr_bytes == 1 && expr[0] == (BYTE)'*') {
        return 1;
    }

    /* Fast path: expression is "*X" with no further wildcards in X */
    if (expr[0] == (BYTE)'*') {
        uint32_t suffix_len = expr_bytes - 1;
        if (!FsRtlDoesDbcsContainWildCards(expr + 1, suffix_len)) {
            uint32_t start;
            uint32_t i;
            if (name_bytes < suffix_len) {
                return 0;
            }
            start = name_bytes - suffix_len;
            if (g_dbcs_enabled) {
                i = 0;
                while (i < start) {
                    i += FsRtlIsLeadDbcsCharacter(name[i]) ? 2U : 1U;
                }
                if (i > start) {
                    return 0;
                }
            }
            for (i = 0; i < suffix_len; i++) {
                if (expr[1 + i] != name[start + i]) {
                    return 0;
                }
            }
            return 1;
        }
    }

    if (expr_bytes > 16000U) {
        return 0;
    }

    max_state = expr_bytes * 2U;
    prev_matches[0] = 0;

    while (!name_finished) {
        WCHAR name_char = 0;
        uint32_t step = 0;
        uint32_t src_count = 0;
        uint32_t dest_count = 0;
        uint32_t prev_dest_count = 0;

        if (name_offset < name_bytes) {
            fsrtl_get_dbcs(name, name_bytes, name_offset, &name_char, &step);
            name_offset += step;
        } else {
            name_finished = 1;
            if (prev_matches[matches_count - 1] == (USHORT)max_state) {
                break;
            }
        }

        while (src_count < matches_count) {
            uint32_t expr_offset = (uint32_t)((prev_matches[src_count++] + 1U) / 2U);
            step = 0;

            while (1) {
                uint32_t curr_state;
                WCHAR expr_char;

                if (expr_offset == expr_bytes) {
                    break;
                }

                expr_offset += step;
                curr_state = expr_offset * 2U;

                if (dest_count + 2U >= FSRTL_MATCH_ARRAY_CAP) {
                    return 0;
                }

                if (expr_offset == expr_bytes) {
                    curr_matches[dest_count++] = (USHORT)max_state;
                    break;
                }

                fsrtl_get_dbcs(expr, expr_bytes, expr_offset, &expr_char, &step);

                if (expr_char == (WCHAR)'*') {
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    curr_matches[dest_count++] = (USHORT)(curr_state + 1U);
                    continue;
                }

                if (expr_char == (WCHAR)ANSI_DOS_STAR) {
                    BYTE can_eat_dot = 0;
                    if (!name_finished && name_char == (WCHAR)'.') {
                        uint32_t off = name_offset;
                        WCHAR nc;
                        uint32_t nlen;
                        while (off < name_bytes) {
                            fsrtl_get_dbcs(name, name_bytes, off, &nc, &nlen);
                            off += nlen;
                            if (nc == (WCHAR)'.') {
                                can_eat_dot = 1;
                                break;
                            }
                        }
                    }
                    if (name_finished || name_char != (WCHAR)'.' || can_eat_dot) {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        curr_matches[dest_count++] = (USHORT)(curr_state + 1U);
                    } else {
                        curr_matches[dest_count++] = (USHORT)(curr_state + 1U);
                    }
                    continue;
                }

                curr_state += step * 2U;

                if (expr_char == (WCHAR)ANSI_DOS_QM) {
                    if (name_finished || name_char == (WCHAR)'.') {
                        continue;
                    }
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    break;
                }

                if (expr_char == (WCHAR)ANSI_DOS_DOT) {
                    if (name_finished) {
                        continue;
                    }
                    if (name_char == (WCHAR)'.') {
                        curr_matches[dest_count++] = (USHORT)curr_state;
                        break;
                    }
                }

                if (name_finished) {
                    break;
                }

                if (expr_char == (WCHAR)'?') {
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    break;
                }

                if (expr_char == name_char) {
                    curr_matches[dest_count++] = (USHORT)curr_state;
                    break;
                }

                break;
            }

            while (src_count < matches_count && prev_dest_count < dest_count) {
                while (src_count < matches_count &&
                       prev_matches[src_count] < curr_matches[prev_dest_count]) {
                    src_count++;
                }
                prev_dest_count++;
            }
        }

        if (dest_count == 0) {
            return 0;
        }

        {
            USHORT *tmp = prev_matches;
            prev_matches = curr_matches;
            curr_matches = tmp;
        }
        matches_count = dest_count;
    }

    return (BYTE)(prev_matches[matches_count - 1] == (USHORT)max_state);
}

WASM_EXPORT
BYTE FsRtlIsFatDbcsLegal(
    const BYTE *name,
    uint32_t name_bytes,
    BYTE wild_ok,
    BYTE path_ok,
    BYTE leading_backslash_ok
) {
    BYTE ext_present = 0;
    BYTE ch = 0;
    uint32_t i;

    if (name == NULL || name_bytes == 0) {
        return 0;
    }

    if (wild_ok) {
        if (name_bytes == 1 && (name[0] == (BYTE)'.' || name[0] == ANSI_DOS_DOT)) {
            return 1;
        }
        if (name_bytes == 2 &&
            ((name[0] == (BYTE)'.' && name[1] == (BYTE)'.') ||
             (name[0] == ANSI_DOS_DOT && name[1] == ANSI_DOS_DOT))) {
            return 1;
        }
    }

    if (name[0] == (BYTE)'\\') {
        if (!leading_backslash_ok) {
            return 0;
        }
        if (name_bytes == 1) {
            return 1;
        }
        name += 1;
        name_bytes -= 1;
    }

    if (path_ok) {
        uint32_t rem_off = 0;
        uint32_t rem_len = name_bytes;
        const BYTE *base = name;

        while (rem_len != 0) {
            uint32_t first_off, first_len, next_off, next_len;
            if (base[rem_off] == (BYTE)'\\') {
                return 0;
            }
            FsRtlDissectDbcs(
                base + rem_off,
                rem_len,
                &first_off,
                &first_len,
                &next_off,
                &next_len
            );
            if (!FsRtlIsFatDbcsLegal(base + rem_off + first_off, first_len, wild_ok, 0, 0)) {
                return 0;
            }
            rem_off += next_off;
            rem_len = next_len;
        }
        return 1;
    }

    if (wild_ok && FsRtlDoesDbcsContainWildCards(name, name_bytes)) {
        for (i = 0; i < name_bytes; i++) {
            ch = name[i];
            if (FsRtlIsLeadDbcsCharacter(ch)) {
                if (i == name_bytes - 1U) {
                    return 0;
                }
                i++;
                continue;
            }
            if (!FsRtlIsAnsiCharacterLegalFat(ch, wild_ok)) {
                return 0;
            }
        }
        return 1;
    }

    if (name_bytes > 12U) {
        return 0;
    }

    for (i = 0; i < name_bytes; i++) {
        ch = name[i];
        if (FsRtlIsLeadDbcsCharacter(ch)) {
            if ((!ext_present && i >= 7U) || (i == name_bytes - 1U)) {
                return 0;
            }
            i++;
            continue;
        }
        if (!FsRtlIsAnsiCharacterLegalFat(ch, wild_ok)) {
            return 0;
        }
        if (ch == (BYTE)'.' || ch == ANSI_DOS_DOT) {
            if (i == 0 ||
                ext_present ||
                (name_bytes - (i + 1U)) > 3U ||
                name[i - 1U] == (BYTE)' ') {
                return 0;
            }
            ext_present = 1;
        }
        if (i >= 8U && !ext_present) {
            return 0;
        }
    }

    if (ch == (BYTE)' ' || ch == (BYTE)'.' || ch == ANSI_DOS_DOT) {
        return 0;
    }

    return 1;
}

WASM_EXPORT
BYTE FsRtlIsHpfsDbcsLegal(
    const BYTE *name,
    uint32_t name_bytes,
    BYTE wild_ok,
    BYTE path_ok,
    BYTE leading_backslash_ok
) {
    BYTE ch = 0;
    uint32_t i;

    if (name == NULL || name_bytes == 0) {
        return 0;
    }

    if (wild_ok) {
        if (name_bytes == 1 && (name[0] == (BYTE)'.' || name[0] == ANSI_DOS_DOT)) {
            return 1;
        }
        if (name_bytes == 2 &&
            ((name[0] == (BYTE)'.' && name[1] == (BYTE)'.') ||
             (name[0] == ANSI_DOS_DOT && name[1] == ANSI_DOS_DOT))) {
            return 1;
        }
    }

    if (name[0] == (BYTE)'\\') {
        if (!leading_backslash_ok) {
            return 0;
        }
        if (name_bytes == 1) {
            return 1;
        }
        name += 1;
        name_bytes -= 1;
    }

    if (path_ok) {
        uint32_t rem_off = 0;
        uint32_t rem_len = name_bytes;
        const BYTE *base = name;

        while (rem_len != 0) {
            uint32_t first_off, first_len, next_off, next_len;
            if (base[rem_off] == (BYTE)'\\') {
                return 0;
            }
            FsRtlDissectDbcs(
                base + rem_off,
                rem_len,
                &first_off,
                &first_len,
                &next_off,
                &next_len
            );
            if (!FsRtlIsHpfsDbcsLegal(base + rem_off + first_off, first_len, wild_ok, 0, 0)) {
                return 0;
            }
            rem_off += next_off;
            rem_len = next_len;
        }
        return 1;
    }

    if (name_bytes > 255U) {
        return 0;
    }

    for (i = 0; i < name_bytes; i++) {
        ch = name[i];
        if (FsRtlIsLeadDbcsCharacter(ch)) {
            if (i == name_bytes - 1U) {
                return 0;
            }
            i++;
            continue;
        }
        if (!FsRtlIsAnsiCharacterLegalHpfs(ch, wild_ok)) {
            return 0;
        }
    }

    if (ch == (BYTE)' ' || ch == (BYTE)'.' || ch == ANSI_DOS_DOT) {
        return 0;
    }

    return 1;
}

WASM_EXPORT
BYTE FsRtlIsNtfsNameLegal(
    const WCHAR *name,
    uint32_t name_chars,
    BYTE wild_ok,
    BYTE path_ok,
    BYTE leading_backslash_ok
) {
    uint32_t i;

    if (name == NULL || name_chars == 0) {
        return 0;
    }

    if (name[0] == (WCHAR)L'\\') {
        if (!leading_backslash_ok) {
            return 0;
        }
        if (name_chars == 1) {
            return 1;
        }
        name += 1;
        name_chars -= 1;
    }

    if (path_ok) {
        uint32_t rem_off = 0;
        uint32_t rem_len = name_chars;
        const WCHAR *base = name;

        while (rem_len != 0) {
            uint32_t first_off, first_len, next_off, next_len;
            if (base[rem_off] == (WCHAR)L'\\') {
                return 0;
            }
            FsRtlDissectName(
                base + rem_off,
                rem_len,
                &first_off,
                &first_len,
                &next_off,
                &next_len
            );
            if (!FsRtlIsNtfsNameLegal(base + rem_off + first_off, first_len, wild_ok, 0, 0)) {
                return 0;
            }
            rem_off += next_off;
            rem_len = next_len;
        }
        return 1;
    }

    if (name_chars > 255U) {
        return 0;
    }

    for (i = 0; i < name_chars; i++) {
        if (!FsRtlIsUnicodeCharacterLegalNtfs(name[i], wild_ok)) {
            return 0;
        }
    }

    return 1;
}

/* ---- LargeMCB VBN<->LBN extent map (base/ntos/fsrtl/largemcb.c) ---- */

typedef struct _FSRTL_LARGE_MAPPING {
    LONGLONG next_vbn;
    LONGLONG lbn;
} FSRTL_LARGE_MAPPING;

typedef struct _FSRTL_LARGE_MCB {
    BYTE in_use;
    uint32_t pair_count;
    FSRTL_LARGE_MAPPING mapping[FSRTL_MAX_MCB_PAIRS];
} FSRTL_LARGE_MCB;

static FSRTL_LARGE_MCB g_mcbs[FSRTL_MAX_MCBS];
static FSRTL_LARGE_MAPPING g_mcb_tmp[FSRTL_MAX_MCB_PAIRS + 8U];

static LONGLONG mcb_start_vbn(const FSRTL_LARGE_MCB *mcb, uint32_t idx) {
    return (idx == 0U) ? 0 : mcb->mapping[idx - 1U].next_vbn;
}

static uint32_t mcb_push_run(uint32_t count, LONGLONG start_vbn, LONGLONG end_vbn, LONGLONG lbn) {
    if (end_vbn <= start_vbn) {
        return count;
    }
    if (count > 0U) {
        LONGLONG prev_start = (count == 1U) ? 0 : g_mcb_tmp[count - 2U].next_vbn;
        LONGLONG prev_end = g_mcb_tmp[count - 1U].next_vbn;
        LONGLONG prev_lbn = g_mcb_tmp[count - 1U].lbn;
        if (prev_end == start_vbn) {
            if (prev_lbn == FSRTL_UNUSED_LBN && lbn == FSRTL_UNUSED_LBN) {
                g_mcb_tmp[count - 1U].next_vbn = end_vbn;
                return count;
            }
            if (prev_lbn != FSRTL_UNUSED_LBN && lbn != FSRTL_UNUSED_LBN &&
                prev_lbn + (prev_end - prev_start) == lbn) {
                g_mcb_tmp[count - 1U].next_vbn = end_vbn;
                return count;
            }
        }
    }
    if (count < (FSRTL_MAX_MCB_PAIRS + 8U)) {
        g_mcb_tmp[count].next_vbn = end_vbn;
        g_mcb_tmp[count].lbn = lbn;
        return count + 1U;
    }
    return count + 1U; /* signal overflow */
}

static BYTE mcb_is_valid_handle(int32_t handle) {
    return (BYTE)(handle >= 0 && (uint32_t)handle < FSRTL_MAX_MCBS && g_mcbs[handle].in_use);
}

WASM_EXPORT
int32_t FsRtlInitializeLargeMcb(void) {
    uint32_t i;
    for (i = 0; i < FSRTL_MAX_MCBS; i++) {
        if (!g_mcbs[i].in_use) {
            g_mcbs[i].in_use = 1;
            g_mcbs[i].pair_count = 0;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT
void FsRtlUninitializeLargeMcb(int32_t handle) {
    if (!mcb_is_valid_handle(handle)) {
        return;
    }
    g_mcbs[handle].in_use = 0;
    g_mcbs[handle].pair_count = 0;
}

WASM_EXPORT
void FsRtlResetLargeMcb(int32_t handle) {
    if (!mcb_is_valid_handle(handle)) {
        return;
    }
    g_mcbs[handle].pair_count = 0;
}

WASM_EXPORT
BYTE FsRtlAddLargeMcbEntry(
    int32_t handle,
    LONGLONG vbn,
    LONGLONG lbn,
    LONGLONG sector_count
) {
    FSRTL_LARGE_MCB *mcb;
    LONGLONG req_end;
    LONGLONG cur_end;
    uint32_t out_count = 0;
    uint32_t i;
    BYTE inserted = 0;

    if (!mcb_is_valid_handle(handle)) {
        return 0;
    }
    if (sector_count <= 0) {
        return 1;
    }
    if (vbn < 0 || lbn < FSRTL_UNUSED_LBN) {
        return 0;
    }
    if (vbn > 0x7FFFFFFFFFFFFFFFLL - sector_count) {
        return 0;
    }

    mcb = &g_mcbs[handle];
    req_end = vbn + sector_count;
    cur_end = (mcb->pair_count > 0U) ? mcb->mapping[mcb->pair_count - 1U].next_vbn : 0;

    for (i = 0; i < mcb->pair_count; i++) {
        LONGLONG r_start = mcb_start_vbn(mcb, i);
        LONGLONG r_end = mcb->mapping[i].next_vbn;
        LONGLONG r_lbn = mcb->mapping[i].lbn;

        /* Existing run completely before request */
        if (r_end <= vbn) {
            out_count = mcb_push_run(out_count, r_start, r_end, r_lbn);
            continue;
        }

        /* Existing run completely after request */
        if (r_start >= req_end) {
            if (!inserted) {
                out_count = mcb_push_run(out_count, vbn, req_end, lbn);
                inserted = 1;
            }
            out_count = mcb_push_run(out_count, r_start, r_end, r_lbn);
            continue;
        }

        /* Overlapping run: keep left piece if any */
        if (r_start < vbn) {
            out_count = mcb_push_run(out_count, r_start, vbn, r_lbn);
        }

        /* Insert replacement run once */
        if (!inserted) {
            out_count = mcb_push_run(out_count, vbn, req_end, lbn);
            inserted = 1;
        }

        /* Keep right piece if any */
        if (r_end > req_end) {
            LONGLONG right_lbn = (r_lbn == FSRTL_UNUSED_LBN)
                ? FSRTL_UNUSED_LBN
                : (r_lbn + (req_end - r_start));
            out_count = mcb_push_run(out_count, req_end, r_end, right_lbn);
        }
    }

    if (!inserted) {
        if (vbn > cur_end) {
            out_count = mcb_push_run(out_count, cur_end, vbn, FSRTL_UNUSED_LBN);
        }
        out_count = mcb_push_run(out_count, vbn, req_end, lbn);
    }

    /* Trim trailing hole runs (matches NT LargeMCB semantics). */
    while (out_count > 0U && out_count <= (FSRTL_MAX_MCB_PAIRS + 8U) &&
           g_mcb_tmp[out_count - 1U].lbn == FSRTL_UNUSED_LBN) {
        out_count--;
    }

    if (out_count > FSRTL_MAX_MCB_PAIRS) {
        return 0;
    }

    for (i = 0; i < out_count; i++) {
        mcb->mapping[i] = g_mcb_tmp[i];
    }
    mcb->pair_count = out_count;
    return 1;
}

WASM_EXPORT
void FsRtlRemoveLargeMcbEntry(
    int32_t handle,
    LONGLONG vbn,
    LONGLONG sector_count
) {
    if (!mcb_is_valid_handle(handle) || sector_count <= 0 || vbn < 0) {
        return;
    }
    (void)FsRtlAddLargeMcbEntry(handle, vbn, FSRTL_UNUSED_LBN, sector_count);
}

WASM_EXPORT
void FsRtlTruncateLargeMcb(int32_t handle, LONGLONG vbn) {
    FSRTL_LARGE_MCB *mcb;
    uint32_t i;

    if (!mcb_is_valid_handle(handle)) {
        return;
    }
    mcb = &g_mcbs[handle];
    if (vbn <= 0) {
        mcb->pair_count = 0;
        return;
    }

    for (i = 0; i < mcb->pair_count; i++) {
        LONGLONG r_start = mcb_start_vbn(mcb, i);
        LONGLONG r_end = mcb->mapping[i].next_vbn;
        if (vbn <= r_start) {
            mcb->pair_count = i;
            break;
        }
        if (vbn < r_end) {
            mcb->mapping[i].next_vbn = vbn;
            mcb->pair_count = i + 1U;
            break;
        }
    }

    while (mcb->pair_count > 0U &&
           mcb->mapping[mcb->pair_count - 1U].lbn == FSRTL_UNUSED_LBN) {
        mcb->pair_count--;
    }
}

static uint32_t mcb_find_index(const FSRTL_LARGE_MCB *mcb, LONGLONG vbn) {
    uint32_t lo = 0;
    uint32_t hi = mcb->pair_count;
    while (lo < hi) {
        uint32_t mid = lo + (hi - lo) / 2U;
        if (mcb->mapping[mid].next_vbn <= vbn) {
            lo = mid + 1U;
        } else {
            hi = mid;
        }
    }
    return lo;
}

WASM_EXPORT
BYTE FsRtlLookupLargeMcbEntry(
    int32_t handle,
    LONGLONG vbn,
    LONGLONG *out_lbn,
    LONGLONG *out_sector_count_from_lbn,
    LONGLONG *out_starting_lbn,
    LONGLONG *out_sector_count_from_starting_lbn,
    uint32_t *out_index
) {
    const FSRTL_LARGE_MCB *mcb;
    uint32_t idx;
    LONGLONG r_start, r_end, r_lbn;

    if (!mcb_is_valid_handle(handle) || vbn < 0) {
        return 0;
    }

    mcb = &g_mcbs[handle];
    idx = mcb_find_index(mcb, vbn);
    if (idx >= mcb->pair_count) {
        return 0;
    }

    r_start = mcb_start_vbn(mcb, idx);
    r_end = mcb->mapping[idx].next_vbn;
    r_lbn = mcb->mapping[idx].lbn;

    if (out_lbn) {
        *out_lbn = (r_lbn == FSRTL_UNUSED_LBN) ? FSRTL_UNUSED_LBN : (r_lbn + (vbn - r_start));
    }
    if (out_sector_count_from_lbn) {
        *out_sector_count_from_lbn = r_end - vbn;
    }
    if (out_starting_lbn) {
        *out_starting_lbn = r_lbn;
    }
    if (out_sector_count_from_starting_lbn) {
        *out_sector_count_from_starting_lbn = r_end - r_start;
    }
    if (out_index) {
        *out_index = idx;
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlLookupLastLargeMcbEntryAndIndex(
    int32_t handle,
    LONGLONG *out_vbn,
    LONGLONG *out_lbn,
    uint32_t *out_index
) {
    const FSRTL_LARGE_MCB *mcb;
    uint32_t idx;
    LONGLONG r_start, r_end, r_lbn;

    if (!mcb_is_valid_handle(handle)) {
        return 0;
    }
    mcb = &g_mcbs[handle];
    if (mcb->pair_count == 0U) {
        return 0;
    }
    idx = mcb->pair_count - 1U;
    r_start = mcb_start_vbn(mcb, idx);
    r_end = mcb->mapping[idx].next_vbn;
    r_lbn = mcb->mapping[idx].lbn;

    if (out_vbn) {
        *out_vbn = r_end - 1;
    }
    if (out_lbn) {
        *out_lbn = (r_lbn == FSRTL_UNUSED_LBN) ? FSRTL_UNUSED_LBN : (r_lbn + (r_end - r_start - 1));
    }
    if (out_index) {
        *out_index = idx;
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlLookupLastLargeMcbEntry(
    int32_t handle,
    LONGLONG *out_vbn,
    LONGLONG *out_lbn
) {
    return FsRtlLookupLastLargeMcbEntryAndIndex(handle, out_vbn, out_lbn, NULL);
}

WASM_EXPORT
uint32_t FsRtlNumberOfRunsInLargeMcb(int32_t handle) {
    if (!mcb_is_valid_handle(handle)) {
        return 0;
    }
    return g_mcbs[handle].pair_count;
}

WASM_EXPORT
BYTE FsRtlGetNextLargeMcbEntry(
    int32_t handle,
    uint32_t run_index,
    LONGLONG *out_vbn,
    LONGLONG *out_lbn,
    LONGLONG *out_sector_count
) {
    const FSRTL_LARGE_MCB *mcb;
    LONGLONG r_start, r_end;

    if (!mcb_is_valid_handle(handle)) {
        return 0;
    }
    mcb = &g_mcbs[handle];
    if (run_index >= mcb->pair_count) {
        return 0;
    }
    r_start = mcb_start_vbn(mcb, run_index);
    r_end = mcb->mapping[run_index].next_vbn;
    if (out_vbn)          *out_vbn = r_start;
    if (out_lbn)          *out_lbn = mcb->mapping[run_index].lbn;
    if (out_sector_count) *out_sector_count = r_end - r_start;
    return 1;
}

WASM_EXPORT
BYTE FsRtlSplitLargeMcb(int32_t handle, LONGLONG vbn, LONGLONG amount) {
    FSRTL_LARGE_MCB *mcb;
    uint32_t out_count = 0;
    uint32_t i;
    BYTE split_done = 0;

    if (!mcb_is_valid_handle(handle) || vbn < 0 || amount < 0) {
        return 0;
    }
    if (amount == 0) {
        return 1;
    }

    mcb = &g_mcbs[handle];
    if (mcb->pair_count == 0U) {
        return 1;
    }

    for (i = 0; i < mcb->pair_count; i++) {
        LONGLONG r_start = mcb_start_vbn(mcb, i);
        LONGLONG r_end = mcb->mapping[i].next_vbn;
        LONGLONG r_lbn = mcb->mapping[i].lbn;

        if (r_end <= vbn) {
            out_count = mcb_push_run(out_count, r_start, r_end, r_lbn);
            continue;
        }

        if (!split_done) {
            if (r_start < vbn) {
                out_count = mcb_push_run(out_count, r_start, vbn, r_lbn);
                out_count = mcb_push_run(out_count, vbn, vbn + amount, FSRTL_UNUSED_LBN);
                {
                    LONGLONG right_lbn = (r_lbn == FSRTL_UNUSED_LBN)
                        ? FSRTL_UNUSED_LBN
                        : (r_lbn + (vbn - r_start));
                    out_count = mcb_push_run(out_count, vbn + amount, r_end + amount, right_lbn);
                }
            } else {
                out_count = mcb_push_run(out_count, r_start, r_start + amount, FSRTL_UNUSED_LBN);
                out_count = mcb_push_run(out_count, r_start + amount, r_end + amount, r_lbn);
            }
            split_done = 1;
            continue;
        }

        out_count = mcb_push_run(out_count, r_start + amount, r_end + amount, r_lbn);
    }

    if (out_count > FSRTL_MAX_MCB_PAIRS) {
        return 0;
    }
    for (i = 0; i < out_count; i++) {
        mcb->mapping[i] = g_mcb_tmp[i];
    }
    mcb->pair_count = out_count;
    return 1;
}

/* ---- Byte-range file locks (base/ntos/fsrtl/filelock.c) ---- */

typedef struct _FSRTL_LOCK_REC {
    BYTE active;
    BYTE exclusive;
    ULONGLONG start;
    ULONGLONG end;      /* inclusive when length > 0 */
    ULONGLONG length;
    uint32_t key;
    uint32_t file_obj_id;
    uint32_t proc_id;
} FSRTL_LOCK_REC;

typedef struct _FSRTL_FILE_LOCK {
    BYTE in_use;
    uint32_t count;
    FSRTL_LOCK_REC locks[FSRTL_MAX_LOCKS_PER_FILE];
} FSRTL_FILE_LOCK;

static FSRTL_FILE_LOCK g_file_locks[FSRTL_MAX_FILE_LOCKS];

static BYTE fl_is_valid_handle(int32_t handle) {
    return (BYTE)(handle >= 0 && (uint32_t)handle < FSRTL_MAX_FILE_LOCKS && g_file_locks[handle].in_use);
}

static BYTE fl_ranges_overlap(ULONGLONG a_start, ULONGLONG a_len, ULONGLONG b_start, ULONGLONG b_len) {
    /* NT 5.1 zero-length lock semantics (filelock.c lines 187-196):
     *   - Two zero-length locks never conflict.
     *   - A zero-length lock conflicts with a non-zero lock only if
     *     strictly interior to it.
     */
    if (a_len == 0 && b_len == 0) {
        return 0;
    }
    if (a_len == 0) {
        ULONGLONG b_end = b_start + (b_len - 1U);
        return (BYTE)(a_start > b_start && a_start < b_end);
    }
    if (b_len == 0) {
        ULONGLONG a_end = a_start + (a_len - 1U);
        return (BYTE)(b_start > a_start && b_start < a_end);
    }
    {
        ULONGLONG a_end = a_start + (a_len - 1U);
        ULONGLONG b_end = b_start + (b_len - 1U);
        return (BYTE)(a_start <= b_end && b_start <= a_end);
    }
}

WASM_EXPORT
int32_t FsRtlInitializeFileLock(void) {
    uint32_t i;
    for (i = 0; i < FSRTL_MAX_FILE_LOCKS; i++) {
        if (!g_file_locks[i].in_use) {
            g_file_locks[i].in_use = 1;
            g_file_locks[i].count = 0;
            fsrtl_zero(g_file_locks[i].locks, sizeof(g_file_locks[i].locks));
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT
void FsRtlUninitializeFileLock(int32_t handle) {
    if (!fl_is_valid_handle(handle)) {
        return;
    }
    g_file_locks[handle].in_use = 0;
    g_file_locks[handle].count = 0;
}

WASM_EXPORT
BYTE FsRtlAreThereCurrentFileLocks(int32_t handle) {
    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    return (BYTE)(g_file_locks[handle].count > 0U);
}

WASM_EXPORT
uint32_t FsRtlGetFileLockCount(int32_t handle) {
    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    return g_file_locks[handle].count;
}

WASM_EXPORT
BYTE FsRtlFastLock(
    int32_t handle,
    ULONGLONG file_offset,
    ULONGLONG length,
    uint32_t key,
    uint32_t file_obj_id,
    uint32_t proc_id,
    BYTE exclusive_lock
) {
    FSRTL_FILE_LOCK *fl;
    uint32_t i;
    int32_t free_slot = -1;

    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    if (length > 0 && file_offset > 0xFFFFFFFFFFFFFFFFULL - (length - 1U)) {
        return 0;
    }

    fl = &g_file_locks[handle];

    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        const FSRTL_LOCK_REC *r = &fl->locks[i];
        if (!r->active) {
            if (free_slot < 0) {
                free_slot = (int32_t)i;
            }
            continue;
        }
        if (!fl_ranges_overlap(file_offset, length, r->start, r->length)) {
            continue;
        }
        if (exclusive_lock) {
            /* Exclusive lock conflicts with any overlapping shared or exclusive lock. */
            return 0;
        }
        /* Shared lock conflicts only with an exclusive lock held by another owner. */
        if (r->exclusive && r->proc_id != proc_id) {
            return 0;
        }
    }

    if (free_slot < 0) {
        return 0;
    }

    {
        FSRTL_LOCK_REC *slot = &fl->locks[free_slot];
        slot->active = 1;
        slot->exclusive = exclusive_lock ? 1 : 0;
        slot->start = file_offset;
        slot->length = length;
        slot->end = (length > 0) ? (file_offset + (length - 1U)) : file_offset;
        slot->key = key;
        slot->file_obj_id = file_obj_id;
        slot->proc_id = proc_id;
        fl->count++;
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlFastUnlockSingle(
    int32_t handle,
    ULONGLONG file_offset,
    ULONGLONG length,
    uint32_t key,
    uint32_t file_obj_id,
    uint32_t proc_id
) {
    FSRTL_FILE_LOCK *fl;
    uint32_t i;

    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        FSRTL_LOCK_REC *r = &fl->locks[i];
        if (r->active &&
            r->start == file_offset &&
            r->length == length &&
            r->key == key &&
            r->file_obj_id == file_obj_id &&
            r->proc_id == proc_id) {
            r->active = 0;
            fl->count--;
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT
uint32_t FsRtlFastUnlockAll(int32_t handle, uint32_t file_obj_id) {
    FSRTL_FILE_LOCK *fl;
    uint32_t i, removed = 0;

    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        if (fl->locks[i].active && fl->locks[i].file_obj_id == file_obj_id) {
            fl->locks[i].active = 0;
            fl->count--;
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT
uint32_t FsRtlFastUnlockAllByKey(int32_t handle, uint32_t file_obj_id, uint32_t key) {
    FSRTL_FILE_LOCK *fl;
    uint32_t i, removed = 0;

    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        if (fl->locks[i].active &&
            fl->locks[i].file_obj_id == file_obj_id &&
            fl->locks[i].key == key) {
            fl->locks[i].active = 0;
            fl->count--;
            removed++;
        }
    }
    return removed;
}

WASM_EXPORT
BYTE FsRtlFastCheckLockForRead(
    int32_t handle,
    ULONGLONG file_offset,
    ULONGLONG length,
    uint32_t key,
    uint32_t file_obj_id
) {
    const FSRTL_FILE_LOCK *fl;
    uint32_t i;

    if (!fl_is_valid_handle(handle)) {
        return 1;
    }
    if (length == 0) {
        return 1;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        const FSRTL_LOCK_REC *r = &fl->locks[i];
        if (!r->active || !r->exclusive) {
            continue;
        }
        if (fl_ranges_overlap(file_offset, length, r->start, r->length)) {
            if (r->file_obj_id != file_obj_id || r->key != key) {
                return 0;
            }
        }
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlFastCheckLockForWrite(
    int32_t handle,
    ULONGLONG file_offset,
    ULONGLONG length,
    uint32_t key,
    uint32_t file_obj_id
) {
    const FSRTL_FILE_LOCK *fl;
    uint32_t i;

    if (!fl_is_valid_handle(handle)) {
        return 1;
    }
    if (length == 0) {
        return 1;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        const FSRTL_LOCK_REC *r = &fl->locks[i];
        if (!r->active) {
            continue;
        }
        if (fl_ranges_overlap(file_offset, length, r->start, r->length)) {
            if (!r->exclusive) {
                return 0;
            }
            if (r->file_obj_id != file_obj_id || r->key != key) {
                return 0;
            }
        }
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlGetNextFileLock(
    int32_t handle,
    uint32_t index,
    ULONGLONG *out_offset,
    ULONGLONG *out_length,
    uint32_t *out_key,
    uint32_t *out_file_obj_id,
    uint32_t *out_proc_id,
    BYTE *out_exclusive
) {
    const FSRTL_FILE_LOCK *fl;
    uint32_t i, seen = 0;

    if (!fl_is_valid_handle(handle)) {
        return 0;
    }
    fl = &g_file_locks[handle];
    for (i = 0; i < FSRTL_MAX_LOCKS_PER_FILE; i++) {
        const FSRTL_LOCK_REC *r = &fl->locks[i];
        if (!r->active) {
            continue;
        }
        if (seen == index) {
            if (out_offset)      *out_offset = r->start;
            if (out_length)      *out_length = r->length;
            if (out_key)         *out_key = r->key;
            if (out_file_obj_id) *out_file_obj_id = r->file_obj_id;
            if (out_proc_id)     *out_proc_id = r->proc_id;
            if (out_exclusive)   *out_exclusive = r->exclusive;
            return 1;
        }
        seen++;
    }
    return 0;
}

/* ---- Tunnel cache (base/ntos/fsrtl/tunnel.c) ---- */

typedef struct _FSRTL_TUNNEL_ENTRY {
    BYTE active;
    BYTE key_short;
    uint32_t seq;
    ULONGLONG dir_key;
    ULONGLONG create_time;
    uint32_t short_len;
    WCHAR short_name[FSRTL_TUNNEL_SHORT_CAP];
    uint32_t long_len;
    WCHAR long_name[FSRTL_TUNNEL_LONG_CAP];
    uint32_t data_len;
    BYTE data[FSRTL_TUNNEL_DATA_CAP];
} FSRTL_TUNNEL_ENTRY;

typedef struct _FSRTL_TUNNEL {
    BYTE in_use;
    uint32_t count;
    uint32_t next_seq;
    FSRTL_TUNNEL_ENTRY entries[FSRTL_MAX_TUNNEL_ENTRIES];
} FSRTL_TUNNEL;

static FSRTL_TUNNEL g_tunnels[FSRTL_MAX_TUNNELS];
static uint32_t g_tunnel_max_entries = FSRTL_MAX_TUNNEL_ENTRIES;
static ULONGLONG g_tunnel_max_age = 150000000ULL; /* 15s in 100ns ticks */

static BYTE tunnel_is_valid_handle(int32_t handle) {
    return (BYTE)(handle >= 0 && (uint32_t)handle < FSRTL_MAX_TUNNELS && g_tunnels[handle].in_use);
}

static void tunnel_prune(FSRTL_TUNNEL *t, ULONGLONG now_ticks) {
    uint32_t i;
    for (i = 0; i < FSRTL_MAX_TUNNEL_ENTRIES; i++) {
        if (t->entries[i].active &&
            now_ticks > t->entries[i].create_time &&
            (now_ticks - t->entries[i].create_time) > g_tunnel_max_age) {
            t->entries[i].active = 0;
            t->count--;
        }
    }
}

WASM_EXPORT
void FsRtlSetTunnelParams(uint32_t max_entries, ULONGLONG max_age_ticks) {
    if (max_entries > FSRTL_MAX_TUNNEL_ENTRIES) {
        max_entries = FSRTL_MAX_TUNNEL_ENTRIES;
    }
    g_tunnel_max_entries = max_entries;
    g_tunnel_max_age = max_age_ticks;
}

WASM_EXPORT
int32_t FsRtlInitializeTunnelCache(void) {
    uint32_t i;
    for (i = 0; i < FSRTL_MAX_TUNNELS; i++) {
        if (!g_tunnels[i].in_use) {
            g_tunnels[i].in_use = 1;
            g_tunnels[i].count = 0;
            g_tunnels[i].next_seq = 1;
            fsrtl_zero(g_tunnels[i].entries, sizeof(g_tunnels[i].entries));
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT
void FsRtlDeleteTunnelCache(int32_t handle) {
    if (!tunnel_is_valid_handle(handle)) {
        return;
    }
    g_tunnels[handle].in_use = 0;
    g_tunnels[handle].count = 0;
}

WASM_EXPORT
uint32_t FsRtlGetTunnelEntryCount(int32_t handle) {
    if (!tunnel_is_valid_handle(handle)) {
        return 0;
    }
    return g_tunnels[handle].count;
}

WASM_EXPORT
BYTE FsRtlAddToTunnelCache(
    int32_t handle,
    ULONGLONG dir_key,
    const WCHAR *short_name,
    uint32_t short_chars,
    const WCHAR *long_name,
    uint32_t long_chars,
    BYTE key_by_short,
    const BYTE *data,
    uint32_t data_len,
    ULONGLONG now_ticks
) {
    FSRTL_TUNNEL *t;
    uint32_t i;
    int32_t slot = -1;
    uint32_t oldest_seq = 0xFFFFFFFFU;
    int32_t oldest_idx = 0;

    if (!tunnel_is_valid_handle(handle) || g_tunnel_max_entries == 0U) {
        return 0;
    }
    if (short_chars > FSRTL_TUNNEL_SHORT_CAP ||
        long_chars > FSRTL_TUNNEL_LONG_CAP ||
        data_len > FSRTL_TUNNEL_DATA_CAP) {
        return 0;
    }

    t = &g_tunnels[handle];
    tunnel_prune(t, now_ticks);

    /* Update existing entry with matching dir_key + key name if present. */
    for (i = 0; i < FSRTL_MAX_TUNNEL_ENTRIES; i++) {
        FSRTL_TUNNEL_ENTRY *e = &t->entries[i];
        if (!e->active) {
            if (slot < 0) {
                slot = (int32_t)i;
            }
            continue;
        }
        if (e->seq < oldest_seq) {
            oldest_seq = e->seq;
            oldest_idx = (int32_t)i;
        }
        if (e->dir_key == dir_key) {
            const WCHAR *key_ptr = key_by_short ? short_name : long_name;
            uint32_t key_len = key_by_short ? short_chars : long_chars;
            const WCHAR *ent_ptr = e->key_short ? e->short_name : e->long_name;
            uint32_t ent_len = e->key_short ? e->short_len : e->long_len;
            if (FsRtlAreNamesEqual(ent_ptr, ent_len, key_ptr, key_len, 1, NULL)) {
                slot = (int32_t)i;
                t->count--;
                break;
            }
        }
    }

    if (slot < 0 || t->count >= g_tunnel_max_entries) {
        slot = oldest_idx;
        if (t->entries[slot].active) {
            t->count--;
        }
    }

    {
        FSRTL_TUNNEL_ENTRY *e = &t->entries[slot];
        e->active = 1;
        e->key_short = key_by_short ? 1 : 0;
        e->seq = t->next_seq++;
        e->dir_key = dir_key;
        e->create_time = now_ticks;
        e->short_len = short_chars;
        if (short_chars > 0 && short_name != NULL) {
            fsrtl_copy(e->short_name, short_name, short_chars * sizeof(WCHAR));
        }
        e->long_len = long_chars;
        if (long_chars > 0 && long_name != NULL) {
            fsrtl_copy(e->long_name, long_name, long_chars * sizeof(WCHAR));
        }
        e->data_len = data_len;
        if (data_len > 0 && data != NULL) {
            fsrtl_copy(e->data, data, data_len);
        }
        t->count++;
    }
    return 1;
}

WASM_EXPORT
BYTE FsRtlFindInTunnelCache(
    int32_t handle,
    ULONGLONG dir_key,
    const WCHAR *name,
    uint32_t name_chars,
    WCHAR *out_short_name,
    uint32_t *inout_short_chars,
    WCHAR *out_long_name,
    uint32_t *inout_long_chars,
    BYTE *out_data,
    uint32_t *inout_data_len,
    ULONGLONG now_ticks
) {
    FSRTL_TUNNEL *t;
    uint32_t i;

    if (!tunnel_is_valid_handle(handle) || name == NULL || name_chars == 0) {
        return 0;
    }

    t = &g_tunnels[handle];
    tunnel_prune(t, now_ticks);

    for (i = 0; i < FSRTL_MAX_TUNNEL_ENTRIES; i++) {
        FSRTL_TUNNEL_ENTRY *e = &t->entries[i];
        if (!e->active || e->dir_key != dir_key) {
            continue;
        }
        if (FsRtlAreNamesEqual(e->short_name, e->short_len, name, name_chars, 1, NULL) ||
            FsRtlAreNamesEqual(e->long_name, e->long_len, name, name_chars, 1, NULL)) {
            if (inout_short_chars) {
                uint32_t cap = *inout_short_chars;
                uint32_t copy_n = (e->short_len < cap) ? e->short_len : cap;
                if (out_short_name && copy_n > 0) {
                    fsrtl_copy(out_short_name, e->short_name, copy_n * sizeof(WCHAR));
                }
                *inout_short_chars = e->short_len;
            }
            if (inout_long_chars) {
                uint32_t cap = *inout_long_chars;
                uint32_t copy_n = (e->long_len < cap) ? e->long_len : cap;
                if (out_long_name && copy_n > 0) {
                    fsrtl_copy(out_long_name, e->long_name, copy_n * sizeof(WCHAR));
                }
                *inout_long_chars = e->long_len;
            }
            if (inout_data_len) {
                uint32_t cap = *inout_data_len;
                uint32_t copy_n = (e->data_len < cap) ? e->data_len : cap;
                if (out_data && copy_n > 0) {
                    fsrtl_copy(out_data, e->data, copy_n);
                }
                *inout_data_len = e->data_len;
            }
            e->active = 0;
            t->count--;
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT
uint32_t FsRtlDeleteKeyFromTunnelCache(int32_t handle, ULONGLONG dir_key) {
    FSRTL_TUNNEL *t;
    uint32_t i, removed = 0;

    if (!tunnel_is_valid_handle(handle)) {
        return 0;
    }
    t = &g_tunnels[handle];
    for (i = 0; i < FSRTL_MAX_TUNNEL_ENTRIES; i++) {
        if (t->entries[i].active && t->entries[i].dir_key == dir_key) {
            t->entries[i].active = 0;
            t->count--;
            removed++;
        }
    }
    return removed;
}
