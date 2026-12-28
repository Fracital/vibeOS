/*
 * NT 5.1 (Windows XP SP1) sxs.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/sxstypes.h:
 *       ASSEMBLY_VERSION, ACTIVATION_CONTEXT_DATA, TOC header/entries,
 *       ACTIVATION_CONTEXT_STRING_SECTION_HEADER, hash table/bucket/entry,
 *       ACTIVATION_CONTEXT_DATA_MAGIC ('xtcA'),
 *       ACTIVATION_CONTEXT_STRING_SECTION_MAGIC ('dHsS'),
 *       section IDs and Whistler format constants
 *   - public/sdk/inc/winerror.h:
 *       ERROR_SXS_* error codes (14000..14080)
 *   - public/internal/base/inc/sxsapi.h:
 *       SXS_ASSEMBLY_IDENTITY_STD_ATTRIBUTE_NAME_*,
 *       SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_*,
 *       SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_*
 *   - base/win32/fusion/inc/fusionhashstring.h:
 *       FUSION_HASH_ALGORITHM (HASH_STRING_ALGORITHM_X65599)
 *   - base/win32/fusion/sxs/sxsntrtl.cpp:
 *       SxspHashString, SxspGetHashAlgorithm
 *   - base/ntos/rtl/nls.c:
 *       RtlHashUnicodeString (HASH_STRING_ALGORITHM_X65599: h = h * 65599 + ch)
 *   - base/win32/fusion/sxs/partialassemblyversion.cpp:
 *       CPartialAssemblyVersion::Parse
 *   - base/win32/fusion/sxs/strongname.cpp:
 *       SxspHashStringToBytes
 *   - base/win32/fusion/id/id.cpp:
 *       SxspValidateAssemblyIdentityAttributeNamespace,
 *       SxspValidateAssemblyIdentityAttributeName,
 *       SxspValidateAssemblyIdentityAttributeValue,
 *       SxsValidateAssemblyIdentityAttribute,
 *       SxsHashAssemblyIdentityAttribute
 *   - base/win32/fusion/id/encdec.cpp:
 *       SxspValidateXMLName
 *   - base/win32/fusion/sxs/ssgenctx.cpp:
 *       CSSGenCtx string section layout, bucket sizing (0/3/11/101),
 *       PseudoKey sorting, and collision chain generation
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef uint16_t      WORD;
typedef uint16_t      WCHAR;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint32_t      ULONG;
typedef uint64_t      ULONGLONG;
typedef WCHAR *       PWSTR;
typedef const WCHAR * PCWSTR;
typedef ULONG *       PULONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (public/sdk/inc/winerror.h) ---- */

#define ERROR_SUCCESS                                         0U
#define ERROR_INVALID_FUNCTION                                1U
#define ERROR_INVALID_HANDLE                                  6U
#define ERROR_OUTOFMEMORY                                     14U
#define ERROR_INVALID_PARAMETER                               87U
#define ERROR_INSUFFICIENT_BUFFER                             122U
#define ERROR_NO_MORE_ITEMS                                   259U

#define ERROR_SXS_SECTION_NOT_FOUND                           14000U
#define ERROR_SXS_CANT_GEN_ACTCTX                             14001U
#define ERROR_SXS_INVALID_ACTCTXDATA_FORMAT                   14002U
#define ERROR_SXS_ASSEMBLY_NOT_FOUND                          14003U
#define ERROR_SXS_MANIFEST_FORMAT_ERROR                       14004U
#define ERROR_SXS_MANIFEST_PARSE_ERROR                        14005U
#define ERROR_SXS_ACTIVATION_CONTEXT_DISABLED                 14006U
#define ERROR_SXS_KEY_NOT_FOUND                               14007U
#define ERROR_SXS_VERSION_CONFLICT                            14008U
#define ERROR_SXS_WRONG_SECTION_TYPE                          14009U
#define ERROR_SXS_INVALID_XML_NAMESPACE_URI                   14014U
#define ERROR_SXS_INVALID_ASSEMBLY_IDENTITY_ATTRIBUTE         14017U
#define ERROR_SXS_INVALID_ASSEMBLY_IDENTITY_ATTRIBUTE_NAME    14080U

/* ---- Hash algorithm constants (wdm.w, fusionhashstring.h) ---- */

#define HASH_STRING_ALGORITHM_DEFAULT                         0U
#define HASH_STRING_ALGORITHM_X65599                          1U
#define FUSION_HASH_ALGORITHM                                 HASH_STRING_ALGORITHM_X65599

/* ---- Activation context constants (public/sdk/inc/sxstypes.h) ---- */

#define ACTIVATION_CONTEXT_DATA_MAGIC                         0x78746341U /* 'xtcA' */
#define ACTIVATION_CONTEXT_DATA_FORMAT_WHISTLER               1U

#define ACTIVATION_CONTEXT_STRING_SECTION_MAGIC               0x64487353U /* 'dHsS' */
#define ACTIVATION_CONTEXT_STRING_SECTION_FORMAT_WHISTLER     1U

#define ACTIVATION_CONTEXT_STRING_SECTION_CASE_INSENSITIVE           0x00000001U
#define ACTIVATION_CONTEXT_STRING_SECTION_ENTRIES_IN_PSEUDOKEY_ORDER 0x00000002U

#define ACTIVATION_CONTEXT_SECTION_ASSEMBLY_INFORMATION         1U
#define ACTIVATION_CONTEXT_SECTION_DLL_REDIRECTION              2U
#define ACTIVATION_CONTEXT_SECTION_WINDOW_CLASS_REDIRECTION     3U
#define ACTIVATION_CONTEXT_SECTION_COM_SERVER_REDIRECTION       4U
#define ACTIVATION_CONTEXT_SECTION_COM_INTERFACE_REDIRECTION    5U
#define ACTIVATION_CONTEXT_SECTION_COM_TYPE_LIBRARY_REDIRECTION 6U
#define ACTIVATION_CONTEXT_SECTION_COM_PROGID_REDIRECTION       7U
#define ACTIVATION_CONTEXT_SECTION_GLOBAL_OBJECT_RENAME_TABLE   8U
#define ACTIVATION_CONTEXT_SECTION_CLR_SURROGATES               9U

#define ACTIVATION_CONTEXT_SECTION_FORMAT_UNKNOWN               0U
#define ACTIVATION_CONTEXT_SECTION_FORMAT_STRING_TABLE          1U
#define ACTIVATION_CONTEXT_SECTION_FORMAT_GUID_TABLE            2U

/* ---- Assembly identity flags (public/internal/base/inc/sxsapi.h) ---- */

#define SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAMESPACE  0x00000001U
#define SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAME       0x00000002U
#define SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_VALUE      0x00000004U
#define SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_WILDCARDS_PERMITTED 0x00000008U

#define SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAMESPACE         0x00000001U
#define SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAME              0x00000002U
#define SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_VALUE             0x00000004U

#define SXSP_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_VALUE_FLAG_WILDCARDS_PERMITTED 0x00000001U

/* ---- DeactivateActCtx flags ---- */

#define DEACTIVATE_ACTCTX_FLAG_FORCE_EARLY_DEACTIVATION       0x00000001U

/* ---- Version specified mask bits ---- */

#define SXS_VER_MAJOR_SPECIFIED    0x01U
#define SXS_VER_MINOR_SPECIFIED    0x02U
#define SXS_VER_REVISION_SPECIFIED 0x04U
#define SXS_VER_BUILD_SPECIFIED    0x08U

/* ---- On-disk / position-independent structures (sxstypes.h) ---- */

typedef union _ASSEMBLY_VERSION {
    struct {
        WORD Build;
        WORD Revision;
        WORD Minor;
        WORD Major;
    } Parts;
    ULONGLONG QuadPart;
} ASSEMBLY_VERSION, *PASSEMBLY_VERSION;

typedef struct _ACTIVATION_CONTEXT_DATA {
    ULONG Magic;
    ULONG HeaderSize;
    ULONG FormatVersion;
    ULONG TotalSize;
    ULONG DefaultTocOffset;
    ULONG ExtendedTocOffset;
    ULONG AssemblyRosterOffset;
    ULONG Flags;
} ACTIVATION_CONTEXT_DATA;

typedef struct _ACTIVATION_CONTEXT_DATA_TOC_HEADER {
    ULONG HeaderSize;
    ULONG EntryCount;
    ULONG FirstEntryOffset;
    ULONG Flags;
} ACTIVATION_CONTEXT_DATA_TOC_HEADER;

typedef struct _ACTIVATION_CONTEXT_DATA_TOC_ENTRY {
    ULONG Id;
    ULONG Offset;
    ULONG Length;
    ULONG Format;
} ACTIVATION_CONTEXT_DATA_TOC_ENTRY;

typedef struct _ACTIVATION_CONTEXT_STRING_SECTION_HEADER {
    ULONG Magic;
    ULONG HeaderSize;
    ULONG FormatVersion;
    ULONG DataFormatVersion;
    ULONG Flags;
    ULONG ElementCount;
    ULONG ElementListOffset;
    ULONG HashAlgorithm;
    ULONG SearchStructureOffset;
    ULONG UserDataOffset;
    ULONG UserDataSize;
} ACTIVATION_CONTEXT_STRING_SECTION_HEADER;

typedef struct _ACTIVATION_CONTEXT_STRING_SECTION_HASH_TABLE {
    ULONG BucketTableEntryCount;
    ULONG BucketTableOffset;
} ACTIVATION_CONTEXT_STRING_SECTION_HASH_TABLE;

typedef struct _ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET {
    ULONG ChainCount;
    ULONG ChainOffset;
} ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET;

typedef struct _ACTIVATION_CONTEXT_STRING_SECTION_ENTRY {
    ULONG PseudoKey;
    ULONG KeyOffset;
    ULONG KeyLength;
    ULONG Offset;
    ULONG Length;
    ULONG AssemblyRosterIndex;
} ACTIVATION_CONTEXT_STRING_SECTION_ENTRY;

/* ---- Static pools ---- */

#define SXS_SCRATCH_POOL_SIZE      16384U
#define SXS_MAX_ACTCTX_SLOTS       16U
#define SXS_MAX_ACTCTX_STACK       32U
#define SXS_MAX_BUILDER_ENTRIES    64U
#define SXS_BUILDER_KEY_POOL_SIZE  4096U
#define SXS_BUILDER_DATA_POOL_SIZE 8192U

typedef struct _SXS_ACTCTX_SLOT {
    BOOL  InUse;
    ULONG RefCount;
    DWORD Flags;
    const BYTE *Data;
    ULONG DataSize;
} SXS_ACTCTX_SLOT;

typedef struct _SXS_ACTCTX_FRAME {
    ULONG Handle;
    ULONG Cookie;
} SXS_ACTCTX_FRAME;

typedef struct _SXS_BUILDER_ENTRY {
    ULONG PseudoKey;
    ULONG KeyPoolOffset;
    ULONG KeyCch;
    ULONG DataPoolOffset;
    ULONG DataLength;
    ULONG RosterIndex;
    ULONG SectionEntryOffset;
    ULONG BucketIndex;
} SXS_BUILDER_ENTRY;

static DWORD g_last_error = ERROR_SUCCESS;
static BYTE g_scratch_pool[SXS_SCRATCH_POOL_SIZE];

static SXS_ACTCTX_SLOT g_actctx_slots[SXS_MAX_ACTCTX_SLOTS];
static SXS_ACTCTX_FRAME g_actctx_stack[SXS_MAX_ACTCTX_STACK];
static ULONG g_actctx_stack_top = 0;
static ULONG g_next_cookie = 1;

static BOOL g_builder_case_insensitive = TRUE;
static ULONG g_builder_data_format_version = 1;
static ULONG g_builder_entry_count = 0;
static ULONG g_builder_key_used = 0;
static ULONG g_builder_data_used = 0;
static SXS_BUILDER_ENTRY g_builder_entries[SXS_MAX_BUILDER_ENTRIES];
static WCHAR g_builder_keys[SXS_BUILDER_KEY_POOL_SIZE / sizeof(WCHAR)];
static BYTE g_builder_data[SXS_BUILDER_DATA_POOL_SIZE];

/* ---- Freestanding helpers ---- */

static ULONG round_up_4(ULONG n) {
    return (n + 3U) & ~3U;
}

static void mem_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void mem_copy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static ULONG read_u32_le(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static void write_u32_le(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static WCHAR upcase_w(WCHAR ch) {
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return (WCHAR)(ch - 32U);
    }
    return ch;
}

static BYTE upcase_a(BYTE ch) {
    if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
        return (BYTE)(ch - 32U);
    }
    return ch;
}

static BOOL read_str_eq_w(PCWSTR a, ULONG aCch, PCWSTR b, ULONG bCch, BOOL caseInsensitive) {
    ULONG i;
    if (aCch != bCch) {
        return FALSE;
    }
    if (aCch == 0) {
        return TRUE;
    }
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    for (i = 0; i < aCch; i++) {
        WCHAR ca = caseInsensitive ? upcase_w(a[i]) : a[i];
        WCHAR cb = caseInsensitive ? upcase_w(b[i]) : b[i];
        if (ca != cb) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL range_valid(ULONG offset, ULONG length, ULONG total) {
    if (offset > total) {
        return FALSE;
    }
    if (length > (total - offset)) {
        return FALSE;
    }
    return TRUE;
}

static BOOL check_mul_u32(ULONG a, ULONG b, PULONG out) {
    ULONGLONG prod = (ULONGLONG)a * (ULONGLONG)b;
    if (prod > 0xFFFFFFFFULL) {
        return FALSE;
    }
    *out = (ULONG)prod;
    return TRUE;
}

/* ---- Last error & static pool management ---- */

WASM_EXPORT
DWORD SxsGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT
BYTE *SxsGetScratchPool(void) {
    return g_scratch_pool;
}

WASM_EXPORT
ULONG SxsGetScratchPoolSize(void) {
    return SXS_SCRATCH_POOL_SIZE;
}

WASM_EXPORT
void SxsResetPools(void) {
    g_last_error = ERROR_SUCCESS;
    mem_zero(g_actctx_slots, sizeof(g_actctx_slots));
    mem_zero(g_actctx_stack, sizeof(g_actctx_stack));
    g_actctx_stack_top = 0;
    g_next_cookie = 1;
    g_builder_case_insensitive = TRUE;
    g_builder_data_format_version = 1;
    g_builder_entry_count = 0;
    g_builder_key_used = 0;
    g_builder_data_used = 0;
    mem_zero(g_scratch_pool, SXS_SCRATCH_POOL_SIZE);
}

/* ---- Hash functions (sxsntrtl.cpp, base/ntos/rtl/nls.c, strongname.cpp) ---- */

WASM_EXPORT
ULONG SxsGetHashAlgorithm(void) {
    return FUSION_HASH_ALGORITHM;
}

WASM_EXPORT
BOOL SxsHashStringW(PCWSTR str, ULONG cch, PULONG pHashOut, BOOL caseInsensitive) {
    ULONG h = 0;
    ULONG i;

    if (pHashOut != NULL) {
        *pHashOut = 0;
    }
    if (pHashOut == NULL || (cch != 0 && str == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (caseInsensitive) {
        for (i = 0; i < cch; i++) {
            h = (h * 65599U) + (ULONG)upcase_w(str[i]);
        }
    } else {
        for (i = 0; i < cch; i++) {
            h = (h * 65599U) + (ULONG)str[i];
        }
    }

    *pHashOut = h;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsHashStringA(const BYTE *str, ULONG cch, PULONG pHashOut, BOOL caseInsensitive) {
    ULONG h = 0;
    ULONG i;

    if (pHashOut != NULL) {
        *pHashOut = 0;
    }
    if (pHashOut == NULL || (cch != 0 && str == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (caseInsensitive) {
        for (i = 0; i < cch; i++) {
            h = (h * 65599U) + (ULONG)upcase_a(str[i]);
        }
    } else {
        for (i = 0; i < cch; i++) {
            h = (h * 65599U) + (ULONG)str[i];
        }
    }

    *pHashOut = h;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
LONG SxsHexDigitToValue(WCHAR ch) {
    if (ch >= (WCHAR)'0' && ch <= (WCHAR)'9') {
        return (LONG)(ch - (WCHAR)'0');
    }
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'f') {
        return (LONG)(ch - (WCHAR)'a' + 10);
    }
    if (ch >= (WCHAR)'A' && ch <= (WCHAR)'F') {
        return (LONG)(ch - (WCHAR)'A' + 10);
    }
    return -1;
}

WASM_EXPORT
BOOL SxsHashStringToBytesW(
    PCWSTR hashString,
    ULONG cchHashString,
    BYTE *outBuf,
    ULONG outCap,
    PULONG pBytesWritten
) {
    ULONG byteCount;
    ULONG i;
    ULONG idx = 0;

    if (pBytesWritten != NULL) {
        *pBytesWritten = 0;
    }
    if ((cchHashString != 0 && hashString == NULL) || (cchHashString % 2U) != 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    byteCount = cchHashString / 2U;
    if (byteCount > outCap || (byteCount != 0 && outBuf == NULL)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    for (i = 0; i < cchHashString; i += 2U) {
        LONG hi = SxsHexDigitToValue(hashString[i]);
        LONG lo = SxsHexDigitToValue(hashString[i + 1U]);
        if (hi < 0 || lo < 0) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        outBuf[idx++] = (BYTE)(((ULONG)hi << 4) | (ULONG)lo);
    }

    if (pBytesWritten != NULL) {
        *pBytesWritten = idx;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Assembly version parsing & comparison (partialassemblyversion.cpp, sxstypes.h) ---- */

static BOOL parse_version_part(
    PCWSTR sz,
    ULONG cch,
    ULONG *pos,
    BOOL allowWildcard,
    BOOL isLast,
    WORD *outVal,
    BOOL *outSpecified
) {
    ULONG accum = 0;
    BOOL specified = FALSE;

    while (*pos < cch) {
        WCHAR wch = sz[*pos];
        (*pos)++;

        if (wch == (WCHAR)'*') {
            if (!allowWildcard || specified) {
                g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
                return FALSE;
            }
            if (isLast) {
                if (*pos < cch) {
                    g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
                    return FALSE;
                }
            } else {
                if (*pos >= cch || sz[*pos] != (WCHAR)'.') {
                    g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
                    return FALSE;
                }
                (*pos)++;
            }
            *outVal = 0;
            *outSpecified = FALSE;
            return TRUE;
        }

        if (wch == (WCHAR)'.') {
            if (isLast || !specified) {
                g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
                return FALSE;
            }
            *outVal = (WORD)accum;
            *outSpecified = TRUE;
            return TRUE;
        }

        if (wch < (WCHAR)'0' || wch > (WCHAR)'9') {
            g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
            return FALSE;
        }

        accum = (accum * 10U) + (ULONG)(wch - (WCHAR)'0');
        if (accum > 65535U) {
            g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
            return FALSE;
        }
        specified = TRUE;
    }

    if (!isLast || !specified) {
        g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
        return FALSE;
    }

    *outVal = (WORD)accum;
    *outSpecified = TRUE;
    return TRUE;
}

WASM_EXPORT
BOOL SxsParsePartialAssemblyVersionW(
    PCWSTR sz,
    ULONG cch,
    PASSEMBLY_VERSION pVer,
    PULONG pSpecifiedMask
) {
    ULONG dots = 0;
    ULONG i;
    ULONG pos = 0;
    WORD major = 0, minor = 0, rev = 0, build = 0;
    BOOL hasMajor = FALSE, hasMinor = FALSE, hasRev = FALSE, hasBuild = FALSE;

    if (pVer == NULL || (cch != 0 && sz == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    pVer->QuadPart = 0;
    if (pSpecifiedMask != NULL) {
        *pSpecifiedMask = 0;
    }

    /* Trim trailing NULs as in CPartialAssemblyVersion::Parse */
    while (cch != 0 && sz[cch - 1U] == 0) {
        cch--;
    }

    if (cch == 0) {
        g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
        return FALSE;
    }

    if (cch == 1U && sz[0] == (WCHAR)'*') {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    for (i = 0; i < cch; i++) {
        WCHAR wch = sz[i];
        if (wch == (WCHAR)'.') {
            dots++;
            if (dots >= 4U) {
                g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
                return FALSE;
            }
        } else if (wch != (WCHAR)'*' && (wch < (WCHAR)'0' || wch > (WCHAR)'9')) {
            g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
            return FALSE;
        }
    }

    if (dots != 3U) {
        g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
        return FALSE;
    }

    if (!parse_version_part(sz, cch, &pos, TRUE, FALSE, &major, &hasMajor) ||
        !parse_version_part(sz, cch, &pos, TRUE, FALSE, &minor, &hasMinor) ||
        !parse_version_part(sz, cch, &pos, TRUE, FALSE, &rev, &hasRev) ||
        !parse_version_part(sz, cch, &pos, TRUE, TRUE, &build, &hasBuild)) {
        return FALSE;
    }

    pVer->Parts.Major = major;
    pVer->Parts.Minor = minor;
    pVer->Parts.Revision = rev;
    pVer->Parts.Build = build;

    if (pSpecifiedMask != NULL) {
        ULONG mask = 0;
        if (hasMajor) {
            mask |= SXS_VER_MAJOR_SPECIFIED;
        }
        if (hasMinor) {
            mask |= SXS_VER_MINOR_SPECIFIED;
        }
        if (hasRev) {
            mask |= SXS_VER_REVISION_SPECIFIED;
        }
        if (hasBuild) {
            mask |= SXS_VER_BUILD_SPECIFIED;
        }
        *pSpecifiedMask = mask;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsParseAssemblyVersionW(PCWSTR sz, ULONG cch, PASSEMBLY_VERSION pVer) {
    ULONG mask = 0;
    if (!SxsParsePartialAssemblyVersionW(sz, cch, pVer, &mask)) {
        return FALSE;
    }
    if (mask != 0x0FU) {
        g_last_error = ERROR_SXS_MANIFEST_PARSE_ERROR;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
LONG SxsCompareAssemblyVersion(const ASSEMBLY_VERSION *a, const ASSEMBLY_VERSION *b) {
    if (a == NULL || b == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    if (a->QuadPart < b->QuadPart) {
        return -1;
    }
    if (a->QuadPart > b->QuadPart) {
        return 1;
    }
    return 0;
}

WASM_EXPORT
BOOL SxsAssemblyVersionMatch(
    const ASSEMBLY_VERSION *candidate,
    const ASSEMBLY_VERSION *pattern,
    ULONG specifiedMask
) {
    if (candidate == NULL || pattern == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    if ((specifiedMask & SXS_VER_MAJOR_SPECIFIED) && candidate->Parts.Major != pattern->Parts.Major) {
        return FALSE;
    }
    if ((specifiedMask & SXS_VER_MINOR_SPECIFIED) && candidate->Parts.Minor != pattern->Parts.Minor) {
        return FALSE;
    }
    if ((specifiedMask & SXS_VER_REVISION_SPECIFIED) && candidate->Parts.Revision != pattern->Parts.Revision) {
        return FALSE;
    }
    if ((specifiedMask & SXS_VER_BUILD_SPECIFIED) && candidate->Parts.Build != pattern->Parts.Build) {
        return FALSE;
    }
    return TRUE;
}

/* ---- Assembly identity attribute validation & hashing (id.cpp, encdec.cpp) ---- */

static BOOL is_legal_namespace_char(WCHAR ch) {
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return TRUE;
    }
    if (ch >= (WCHAR)'0' && ch <= (WCHAR)'9') {
        return TRUE;
    }
    switch (ch) {
    case (WCHAR)'.':
    case (WCHAR)'-':
    case (WCHAR)'_':
    case (WCHAR)'/':
    case (WCHAR)'\\':
    case (WCHAR)':':
        return TRUE;
    default:
        return FALSE;
    }
}

static BOOL is_xml_letter(WCHAR ch) {
    return (ch >= (WCHAR)'A' && ch <= (WCHAR)'Z') ||
           (ch >= (WCHAR)'a' && ch <= (WCHAR)'z');
}

static BOOL is_xml_digit(WCHAR ch) {
    return (ch >= (WCHAR)'0' && ch <= (WCHAR)'9');
}

WASM_EXPORT
BOOL SxsValidateXMLNameW(PCWSTR psz, ULONG cch, PULONG pValid) {
    ULONG i;
    if (pValid != NULL) {
        *pValid = 0;
    }
    if (pValid == NULL || (cch != 0 && psz == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cch >= 1U) {
        WCHAR first = psz[0];
        if (is_xml_letter(first) || first == (WCHAR)'_' || first == (WCHAR)':') {
            for (i = 1U; i < cch; i++) {
                WCHAR ch = psz[i];
                if (!is_xml_letter(ch) &&
                    !is_xml_digit(ch) &&
                    ch != (WCHAR)'.' &&
                    ch != (WCHAR)'-' &&
                    ch != (WCHAR)'_' &&
                    ch != (WCHAR)':') {
                    break;
                }
            }
            if (i == cch) {
                *pValid = 1U;
            }
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsValidateAssemblyIdentityAttributeNamespaceW(
    DWORD flags,
    PCWSTR ns,
    ULONG nsCch
) {
    ULONG i;
    if (flags != 0 || (nsCch != 0 && ns == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < nsCch; i++) {
        if (!is_legal_namespace_char(ns[i])) {
            g_last_error = ERROR_SXS_INVALID_XML_NAMESPACE_URI;
            return FALSE;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsValidateAssemblyIdentityAttributeNameW(
    DWORD flags,
    PCWSTR name,
    ULONG nameCch
) {
    ULONG valid = 0;
    if (flags != 0 || (nameCch != 0 && name == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!SxsValidateXMLNameW(name, nameCch, &valid)) {
        return FALSE;
    }
    if (!valid) {
        g_last_error = ERROR_SXS_INVALID_ASSEMBLY_IDENTITY_ATTRIBUTE_NAME;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsValidateAssemblyIdentityAttributeValueW(
    DWORD flags,
    PCWSTR value,
    ULONG valueCch
) {
    (void)value;
    (void)valueCch;
    if ((flags & ~SXSP_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_VALUE_FLAG_WILDCARDS_PERMITTED) != 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL match_ascii_w(PCWSTR name, ULONG nameCch, const char *lit, ULONG litLen) {
    ULONG i;
    if (nameCch != litLen) {
        return FALSE;
    }
    for (i = 0; i < litLen; i++) {
        if (name[i] != (WCHAR)(BYTE)lit[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL is_builtin_attribute_name(PCWSTR name, ULONG nameCch) {
    return match_ascii_w(name, nameCch, "name", 4) ||
           match_ascii_w(name, nameCch, "version", 7) ||
           match_ascii_w(name, nameCch, "language", 8) ||
           match_ascii_w(name, nameCch, "publicKey", 9) ||
           match_ascii_w(name, nameCch, "publicKeyToken", 14) ||
           match_ascii_w(name, nameCch, "processorArchitecture", 21) ||
           match_ascii_w(name, nameCch, "type", 4);
}

WASM_EXPORT
BOOL SxsValidateAssemblyIdentityAttributeW(
    DWORD flags,
    PCWSTR ns,
    ULONG nsCch,
    PCWSTR name,
    ULONG nameCch,
    PCWSTR val,
    ULONG valCch,
    DWORD attrFlags
) {
    const DWORD allFlags =
        SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAMESPACE |
        SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAME |
        SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_VALUE |
        SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_WILDCARDS_PERMITTED;

    if ((flags & ~allFlags) != 0 || attrFlags != 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (flags == 0) {
        flags =
            SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAMESPACE |
            SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAME |
            SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_VALUE;
    }

    if (flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAMESPACE) {
        if (!SxsValidateAssemblyIdentityAttributeNamespaceW(0, ns, nsCch)) {
            return FALSE;
        }
    }
    if (flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAME) {
        if (!SxsValidateAssemblyIdentityAttributeNameW(0, name, nameCch)) {
            return FALSE;
        }
    }
    if (flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_VALUE) {
        DWORD valFlags = (flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_WILDCARDS_PERMITTED)
            ? SXSP_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_VALUE_FLAG_WILDCARDS_PERMITTED
            : 0U;
        if (!SxsValidateAssemblyIdentityAttributeValueW(valFlags, val, valCch)) {
            return FALSE;
        }
    }

    if ((flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAMESPACE) &&
        (flags & SXS_VALIDATE_ASSEMBLY_IDENTITY_ATTRIBUTE_FLAG_VALIDATE_NAME) &&
        nsCch == 0) {
        if (!is_builtin_attribute_name(name, nameCch)) {
            g_last_error = ERROR_SXS_INVALID_ASSEMBLY_IDENTITY_ATTRIBUTE;
            return FALSE;
        }
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsHashAssemblyIdentityAttributeW(
    DWORD flags,
    PCWSTR ns,
    ULONG nsCch,
    PCWSTR name,
    ULONG nameCch,
    PCWSTR val,
    ULONG valCch,
    PULONG pHashOut
) {
    const DWORD allFlags =
        SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAMESPACE |
        SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAME |
        SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_VALUE;
    ULONG hash = 0;
    ULONG temp = 0;

    if (pHashOut != NULL) {
        *pHashOut = 0;
    }
    if (flags == 0) {
        flags = allFlags;
    }
    if ((flags & ~allFlags) != 0 || pHashOut == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (((flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_VALUE) &&
         !(flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAME)) ||
        ((flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAME) &&
         !(flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAMESPACE))) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAMESPACE) {
        if (!SxsHashStringW(ns, nsCch, &temp, TRUE)) {
            return FALSE;
        }
        hash = temp;
    }
    if (flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_NAME) {
        if (!SxsHashStringW(name, nameCch, &temp, TRUE)) {
            return FALSE;
        }
        hash = (hash * 65599U) + temp;
    }
    if (flags & SXS_HASH_ASSEMBLY_IDENTITY_ATTRIBUTES_FLAG_HASH_VALUE) {
        if (!SxsHashStringW(val, valCch, &temp, TRUE)) {
            return FALSE;
        }
        hash = (hash * 65599U) + temp;
    }

    *pHashOut = hash;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- ACTIVATION_CONTEXT_DATA validation & section lookup (sxstypes.h) ---- */

WASM_EXPORT
BOOL SxsValidateActCtxData(const BYTE *base, ULONG totalSize) {
    ULONG magic, hdrSize, fmtVer, dataTotalSize;
    ULONG defaultTocOff, extTocOff, rosterOff;

    if (base == NULL || totalSize < sizeof(ACTIVATION_CONTEXT_DATA)) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    magic = read_u32_le(base + 0);
    hdrSize = read_u32_le(base + 4);
    fmtVer = read_u32_le(base + 8);
    dataTotalSize = read_u32_le(base + 12);
    defaultTocOff = read_u32_le(base + 16);
    extTocOff = read_u32_le(base + 20);
    rosterOff = read_u32_le(base + 24);

    if (magic != ACTIVATION_CONTEXT_DATA_MAGIC ||
        hdrSize < sizeof(ACTIVATION_CONTEXT_DATA) ||
        hdrSize > totalSize ||
        fmtVer != ACTIVATION_CONTEXT_DATA_FORMAT_WHISTLER ||
        dataTotalSize < hdrSize ||
        dataTotalSize > totalSize) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    if (defaultTocOff != 0) {
        ULONG tocHdrSize, entryCount, firstOff, entriesBytes;
        ULONG i;
        if (!range_valid(defaultTocOff, sizeof(ACTIVATION_CONTEXT_DATA_TOC_HEADER), dataTotalSize)) {
            g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
            return FALSE;
        }
        tocHdrSize = read_u32_le(base + defaultTocOff + 0);
        entryCount = read_u32_le(base + defaultTocOff + 4);
        firstOff = read_u32_le(base + defaultTocOff + 8);
        if (tocHdrSize < sizeof(ACTIVATION_CONTEXT_DATA_TOC_HEADER) ||
            !range_valid(defaultTocOff, tocHdrSize, dataTotalSize) ||
            !check_mul_u32(entryCount, sizeof(ACTIVATION_CONTEXT_DATA_TOC_ENTRY), &entriesBytes) ||
            !range_valid(firstOff, entriesBytes, dataTotalSize)) {
            g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
            return FALSE;
        }
        for (i = 0; i < entryCount; i++) {
            ULONG eo = firstOff + i * sizeof(ACTIVATION_CONTEXT_DATA_TOC_ENTRY);
            ULONG secOff = read_u32_le(base + eo + 4);
            ULONG secLen = read_u32_le(base + eo + 8);
            if (secLen != 0 && !range_valid(secOff, secLen, dataTotalSize)) {
                g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
                return FALSE;
            }
        }
    }

    if (extTocOff != 0 && !range_valid(extTocOff, 16U, dataTotalSize)) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }
    if (rosterOff != 0 && !range_valid(rosterOff, 20U, dataTotalSize)) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SxsFindActCtxSectionById(
    const BYTE *base,
    ULONG totalSize,
    ULONG sectionId,
    PULONG pOutOffset,
    PULONG pOutLength,
    PULONG pOutFormat
) {
    ULONG defaultTocOff, dataTotalSize, entryCount, firstOff;
    ULONG i;

    if (pOutOffset != NULL) *pOutOffset = 0;
    if (pOutLength != NULL) *pOutLength = 0;
    if (pOutFormat != NULL) *pOutFormat = ACTIVATION_CONTEXT_SECTION_FORMAT_UNKNOWN;

    if (!SxsValidateActCtxData(base, totalSize)) {
        return FALSE;
    }

    dataTotalSize = read_u32_le(base + 12);
    defaultTocOff = read_u32_le(base + 16);
    if (defaultTocOff == 0) {
        g_last_error = ERROR_SXS_SECTION_NOT_FOUND;
        return FALSE;
    }

    entryCount = read_u32_le(base + defaultTocOff + 4);
    firstOff = read_u32_le(base + defaultTocOff + 8);

    for (i = 0; i < entryCount; i++) {
        ULONG eo = firstOff + i * sizeof(ACTIVATION_CONTEXT_DATA_TOC_ENTRY);
        ULONG id = read_u32_le(base + eo + 0);
        if (id == sectionId) {
            ULONG secOff = read_u32_le(base + eo + 4);
            ULONG secLen = read_u32_le(base + eo + 8);
            ULONG secFmt = read_u32_le(base + eo + 12);
            if (!range_valid(secOff, secLen, dataTotalSize)) {
                g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
                return FALSE;
            }
            if (pOutOffset != NULL) *pOutOffset = secOff;
            if (pOutLength != NULL) *pOutLength = secLen;
            if (pOutFormat != NULL) *pOutFormat = secFmt;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_SXS_SECTION_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT
BOOL SxsValidateStringSection(const BYTE *sectionBase, ULONG sectionSize) {
    ULONG magic, hdrSize, fmtVer, elemCount, elemListOff, hashAlg, searchOff;
    ULONG userOff, userSize, entriesBytes;

    if (sectionBase == NULL || sectionSize < sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HEADER)) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    magic = read_u32_le(sectionBase + 0);
    hdrSize = read_u32_le(sectionBase + 4);
    fmtVer = read_u32_le(sectionBase + 8);
    elemCount = read_u32_le(sectionBase + 20);
    elemListOff = read_u32_le(sectionBase + 24);
    hashAlg = read_u32_le(sectionBase + 28);
    searchOff = read_u32_le(sectionBase + 32);
    userOff = read_u32_le(sectionBase + 36);
    userSize = read_u32_le(sectionBase + 40);

    (void)hashAlg;

    if (magic != ACTIVATION_CONTEXT_STRING_SECTION_MAGIC ||
        hdrSize < sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HEADER) ||
        hdrSize > sectionSize ||
        fmtVer != ACTIVATION_CONTEXT_STRING_SECTION_FORMAT_WHISTLER) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    if (userSize != 0 && !range_valid(userOff, userSize, sectionSize)) {
        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
        return FALSE;
    }

    if (elemCount != 0) {
        if (!check_mul_u32(elemCount, sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY), &entriesBytes) ||
            !range_valid(elemListOff, entriesBytes, sectionSize)) {
            g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
            return FALSE;
        }
    }

    if (searchOff != 0) {
        ULONG bucketCount, bucketTableOff, bucketsBytes, i;
        if (!range_valid(searchOff, sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_TABLE), sectionSize)) {
            g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
            return FALSE;
        }
        bucketCount = read_u32_le(sectionBase + searchOff + 0);
        bucketTableOff = read_u32_le(sectionBase + searchOff + 4);
        if (bucketCount != 0) {
            if (!check_mul_u32(bucketCount, sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET), &bucketsBytes) ||
                !range_valid(bucketTableOff, bucketsBytes, sectionSize)) {
                g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
                return FALSE;
            }
            for (i = 0; i < bucketCount; i++) {
                ULONG bo = bucketTableOff + i * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET);
                ULONG chainCount = read_u32_le(sectionBase + bo + 0);
                ULONG chainOff = read_u32_le(sectionBase + bo + 4);
                ULONG chainBytes;
                if (chainCount != 0) {
                    if (!check_mul_u32(chainCount, sizeof(ULONG), &chainBytes) ||
                        !range_valid(chainOff, chainBytes, sectionSize)) {
                        g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
                        return FALSE;
                    }
                }
            }
        }
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL match_section_entry(
    const BYTE *sectionBase,
    ULONG sectionSize,
    ULONG entryOff,
    ULONG pseudoKey,
    PCWSTR key,
    ULONG keyCch,
    BOOL caseInsensitive,
    PULONG pOutDataOffset,
    PULONG pOutDataLength,
    PULONG pOutRosterIndex
) {
    ULONG ePseudoKey, eKeyOff, eKeyLen, eDataOff, eDataLen, eRoster;
    if (!range_valid(entryOff, sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY), sectionSize)) {
        return FALSE;
    }
    ePseudoKey = read_u32_le(sectionBase + entryOff + 0);
    if (ePseudoKey != pseudoKey) {
        return FALSE;
    }
    eKeyOff = read_u32_le(sectionBase + entryOff + 4);
    eKeyLen = read_u32_le(sectionBase + entryOff + 8);
    if ((eKeyLen % sizeof(WCHAR)) != 0 || (eKeyLen / sizeof(WCHAR)) != keyCch) {
        return FALSE;
    }
    if (eKeyLen != 0 && !range_valid(eKeyOff, eKeyLen, sectionSize)) {
        return FALSE;
    }
    if (!read_str_eq_w((PCWSTR)(sectionBase + eKeyOff), keyCch, key, keyCch, caseInsensitive)) {
        return FALSE;
    }

    eDataOff = read_u32_le(sectionBase + entryOff + 12);
    eDataLen = read_u32_le(sectionBase + entryOff + 16);
    eRoster = read_u32_le(sectionBase + entryOff + 20);
    if (eDataLen != 0 && !range_valid(eDataOff, eDataLen, sectionSize)) {
        return FALSE;
    }

    if (pOutDataOffset != NULL) *pOutDataOffset = eDataOff;
    if (pOutDataLength != NULL) *pOutDataLength = eDataLen;
    if (pOutRosterIndex != NULL) *pOutRosterIndex = eRoster;
    return TRUE;
}

WASM_EXPORT
BOOL SxsFindStringInSectionW(
    const BYTE *sectionBase,
    ULONG sectionSize,
    PCWSTR key,
    ULONG keyCch,
    PULONG pOutDataOffset,
    PULONG pOutDataLength,
    PULONG pOutRosterIndex
) {
    ULONG flags, elemCount, elemListOff, hashAlg, searchOff;
    ULONG pseudoKey = 0;
    BOOL caseInsensitive;
    ULONG i;

    if (pOutDataOffset != NULL) *pOutDataOffset = 0;
    if (pOutDataLength != NULL) *pOutDataLength = 0;
    if (pOutRosterIndex != NULL) *pOutRosterIndex = 0;

    if (!SxsValidateStringSection(sectionBase, sectionSize)) {
        return FALSE;
    }
    if (keyCch != 0 && key == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    flags = read_u32_le(sectionBase + 16);
    elemCount = read_u32_le(sectionBase + 20);
    elemListOff = read_u32_le(sectionBase + 24);
    hashAlg = read_u32_le(sectionBase + 28);
    searchOff = read_u32_le(sectionBase + 32);
    caseInsensitive = (flags & ACTIVATION_CONTEXT_STRING_SECTION_CASE_INSENSITIVE) != 0;

    if (elemCount == 0) {
        g_last_error = ERROR_SXS_KEY_NOT_FOUND;
        return FALSE;
    }

    if (!SxsHashStringW(key, keyCch, &pseudoKey, caseInsensitive)) {
        return FALSE;
    }

    /* Path 1: hash table lookup if algorithm matches X65599 */
    if (searchOff != 0 && (hashAlg == HASH_STRING_ALGORITHM_X65599 || hashAlg == HASH_STRING_ALGORITHM_DEFAULT)) {
        ULONG bucketCount = read_u32_le(sectionBase + searchOff + 0);
        ULONG bucketTableOff = read_u32_le(sectionBase + searchOff + 4);
        if (bucketCount != 0) {
            ULONG bucketIdx = pseudoKey % bucketCount;
            ULONG bo = bucketTableOff + bucketIdx * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET);
            ULONG chainCount = read_u32_le(sectionBase + bo + 0);
            ULONG chainOff = read_u32_le(sectionBase + bo + 4);
            for (i = 0; i < chainCount; i++) {
                ULONG entryOff = read_u32_le(sectionBase + chainOff + i * sizeof(ULONG));
                if (match_section_entry(
                        sectionBase, sectionSize, entryOff, pseudoKey,
                        key, keyCch, caseInsensitive,
                        pOutDataOffset, pOutDataLength, pOutRosterIndex)) {
                    g_last_error = ERROR_SUCCESS;
                    return TRUE;
                }
            }
            g_last_error = ERROR_SXS_KEY_NOT_FOUND;
            return FALSE;
        }
    }

    /* Path 2: binary search when entries are sorted in PseudoKey order */
    if ((flags & ACTIVATION_CONTEXT_STRING_SECTION_ENTRIES_IN_PSEUDOKEY_ORDER) != 0 &&
        (hashAlg == HASH_STRING_ALGORITHM_X65599 || hashAlg == HASH_STRING_ALGORITHM_DEFAULT)) {
        ULONG lo = 0;
        ULONG hi = elemCount;
        while (lo < hi) {
            ULONG mid = lo + ((hi - lo) >> 1);
            ULONG entryOff = elemListOff + mid * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY);
            ULONG midKey = read_u32_le(sectionBase + entryOff + 0);
            if (midKey < pseudoKey) {
                lo = mid + 1U;
            } else {
                hi = mid;
            }
        }
        while (lo < elemCount) {
            ULONG entryOff = elemListOff + lo * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY);
            ULONG curKey = read_u32_le(sectionBase + entryOff + 0);
            if (curKey != pseudoKey) {
                break;
            }
            if (match_section_entry(
                    sectionBase, sectionSize, entryOff, pseudoKey,
                    key, keyCch, caseInsensitive,
                    pOutDataOffset, pOutDataLength, pOutRosterIndex)) {
                g_last_error = ERROR_SUCCESS;
                return TRUE;
            }
            lo++;
        }
        g_last_error = ERROR_SXS_KEY_NOT_FOUND;
        return FALSE;
    }

    /* Path 3: linear scan fallback */
    for (i = 0; i < elemCount; i++) {
        ULONG entryOff = elemListOff + i * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY);
        ULONG eKeyOff = read_u32_le(sectionBase + entryOff + 4);
        ULONG eKeyLen = read_u32_le(sectionBase + entryOff + 8);
        if ((eKeyLen % sizeof(WCHAR)) == 0 &&
            (eKeyLen / sizeof(WCHAR)) == keyCch &&
            (eKeyLen == 0 || range_valid(eKeyOff, eKeyLen, sectionSize)) &&
            read_str_eq_w((PCWSTR)(sectionBase + eKeyOff), keyCch, key, keyCch, caseInsensitive)) {
            ULONG eDataOff = read_u32_le(sectionBase + entryOff + 12);
            ULONG eDataLen = read_u32_le(sectionBase + entryOff + 16);
            ULONG eRoster = read_u32_le(sectionBase + entryOff + 20);
            if (eDataLen != 0 && !range_valid(eDataOff, eDataLen, sectionSize)) {
                g_last_error = ERROR_SXS_INVALID_ACTCTXDATA_FORMAT;
                return FALSE;
            }
            if (pOutDataOffset != NULL) *pOutDataOffset = eDataOff;
            if (pOutDataLength != NULL) *pOutDataLength = eDataLen;
            if (pOutRosterIndex != NULL) *pOutRosterIndex = eRoster;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_SXS_KEY_NOT_FOUND;
    return FALSE;
}

/* ---- String section builder (CSSGenCtx in ssgenctx.cpp) ---- */

WASM_EXPORT
void SxsSectionBuilderReset(BOOL caseInsensitive, ULONG dataFormatVersion) {
    g_builder_case_insensitive = (caseInsensitive != FALSE);
    g_builder_data_format_version = dataFormatVersion;
    g_builder_entry_count = 0;
    g_builder_key_used = 0;
    g_builder_data_used = 0;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT
BOOL SxsSectionBuilderAddW(
    PCWSTR key,
    ULONG keyCch,
    const BYTE *data,
    ULONG dataLen,
    ULONG rosterIndex,
    DWORD duplicateErrorCode
) {
    ULONG pseudoKey = 0;
    ULONG i;
    SXS_BUILDER_ENTRY *e;

    if (duplicateErrorCode == ERROR_SUCCESS || (keyCch != 0 && key == NULL) || (dataLen != 0 && data == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (g_builder_entry_count >= SXS_MAX_BUILDER_ENTRIES) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    if (!SxsHashStringW(key, keyCch, &pseudoKey, g_builder_case_insensitive)) {
        return FALSE;
    }

    for (i = 0; i < g_builder_entry_count; i++) {
        SXS_BUILDER_ENTRY *cur = &g_builder_entries[i];
        if (cur->PseudoKey == pseudoKey &&
            cur->KeyCch == keyCch &&
            read_str_eq_w(&g_builder_keys[cur->KeyPoolOffset], cur->KeyCch, key, keyCch, g_builder_case_insensitive)) {
            g_last_error = duplicateErrorCode;
            return FALSE;
        }
    }

    if ((g_builder_key_used + keyCch + 1U) > (SXS_BUILDER_KEY_POOL_SIZE / sizeof(WCHAR)) ||
        (g_builder_data_used + dataLen) > SXS_BUILDER_DATA_POOL_SIZE) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }

    e = &g_builder_entries[g_builder_entry_count++];
    e->PseudoKey = pseudoKey;
    e->KeyPoolOffset = g_builder_key_used;
    e->KeyCch = keyCch;
    for (i = 0; i < keyCch; i++) {
        g_builder_keys[g_builder_key_used + i] = key[i];
    }
    g_builder_keys[g_builder_key_used + keyCch] = 0;
    g_builder_key_used += keyCch + 1U;

    e->DataPoolOffset = g_builder_data_used;
    e->DataLength = dataLen;
    if (dataLen != 0) {
        mem_copy(g_builder_data + g_builder_data_used, data, dataLen);
        g_builder_data_used += dataLen;
    }
    e->RosterIndex = rosterIndex;
    e->SectionEntryOffset = 0;
    e->BucketIndex = 0;

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static void sort_builder_entries(void) {
    ULONG i, j;
    for (i = 1U; i < g_builder_entry_count; i++) {
        SXS_BUILDER_ENTRY tmp = g_builder_entries[i];
        j = i;
        while (j > 0 && g_builder_entries[j - 1U].PseudoKey > tmp.PseudoKey) {
            g_builder_entries[j] = g_builder_entries[j - 1U];
            j--;
        }
        g_builder_entries[j] = tmp;
    }
}

WASM_EXPORT
BOOL SxsSectionBuilderFinalize(BYTE *outBuf, ULONG outCap, PULONG pBytesWritten) {
    ULONG hashTableSize;
    ULONG hdrSize = sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HEADER);
    ULONG elemListOff = hdrSize;
    ULONG entriesSize = g_builder_entry_count * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY);
    ULONG cursor = elemListOff + entriesSize;
    ULONG flags = g_builder_case_insensitive ? ACTIVATION_CONTEXT_STRING_SECTION_CASE_INSENSITIVE : 0U;
    ULONG searchOff = 0;
    ULONG i;

    if (pBytesWritten != NULL) {
        *pBytesWritten = 0;
    }
    if (outBuf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    /* Exact bucket sizing rule from CSSGenCtx::DoneAdding() */
    if (g_builder_entry_count < 3U) {
        hashTableSize = 0;
    } else if (g_builder_entry_count < 15U) {
        hashTableSize = 3U;
    } else if (g_builder_entry_count < 100U) {
        hashTableSize = 11U;
    } else {
        hashTableSize = 101U;
    }

    if (hashTableSize == 0 && g_builder_entry_count != 0) {
        sort_builder_entries();
        flags |= ACTIVATION_CONTEXT_STRING_SECTION_ENTRIES_IN_PSEUDOKEY_ORDER;
    }

    if (cursor > outCap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    mem_zero(outBuf, cursor);

    for (i = 0; i < g_builder_entry_count; i++) {
        SXS_BUILDER_ENTRY *e = &g_builder_entries[i];
        ULONG entryOff = elemListOff + i * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_ENTRY);
        ULONG keyOff = 0;
        ULONG keyBytes = e->KeyCch * sizeof(WCHAR);
        ULONG dataOff = 0;

        e->SectionEntryOffset = entryOff;

        if (e->KeyCch != 0) {
            ULONG keyAlloc = round_up_4((e->KeyCch + 1U) * sizeof(WCHAR));
            if (cursor + keyAlloc > outCap) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            mem_zero(outBuf + cursor, keyAlloc);
            mem_copy(outBuf + cursor, &g_builder_keys[e->KeyPoolOffset], keyBytes);
            keyOff = cursor;
            cursor += keyAlloc;
        }

        if (e->DataLength != 0) {
            ULONG dataAlloc = round_up_4(e->DataLength);
            if (cursor + dataAlloc > outCap) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            mem_zero(outBuf + cursor, dataAlloc);
            mem_copy(outBuf + cursor, g_builder_data + e->DataPoolOffset, e->DataLength);
            dataOff = cursor;
            cursor += dataAlloc;
        }

        write_u32_le(outBuf + entryOff + 0, e->PseudoKey);
        write_u32_le(outBuf + entryOff + 4, keyOff);
        write_u32_le(outBuf + entryOff + 8, keyBytes);
        write_u32_le(outBuf + entryOff + 12, dataOff);
        write_u32_le(outBuf + entryOff + 16, e->DataLength);
        write_u32_le(outBuf + entryOff + 20, e->RosterIndex);
    }

    if (hashTableSize != 0) {
        ULONG htSize = sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_TABLE);
        ULONG bucketsSize = hashTableSize * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET);
        ULONG chainSize = g_builder_entry_count * sizeof(ULONG);
        ULONG bucketTableOff, chainStartOff, cCollisions = 0, b;

        if (cursor + htSize + bucketsSize + chainSize > outCap) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }

        searchOff = cursor;
        bucketTableOff = searchOff + htSize;
        chainStartOff = bucketTableOff + bucketsSize;
        mem_zero(outBuf + searchOff, htSize + bucketsSize + chainSize);

        write_u32_le(outBuf + searchOff + 0, hashTableSize);
        write_u32_le(outBuf + searchOff + 4, bucketTableOff);

        for (i = 0; i < g_builder_entry_count; i++) {
            g_builder_entries[i].BucketIndex = g_builder_entries[i].PseudoKey % hashTableSize;
        }

        for (b = 0; b < hashTableSize; b++) {
            ULONG bo = bucketTableOff + b * sizeof(ACTIVATION_CONTEXT_STRING_SECTION_HASH_BUCKET);
            ULONG count = 0;
            ULONG firstChainOff = 0;
            for (i = 0; i < g_builder_entry_count; i++) {
                if (g_builder_entries[i].BucketIndex == b) {
                    ULONG slotOff = chainStartOff + cCollisions * sizeof(ULONG);
                    if (count == 0) {
                        firstChainOff = slotOff;
                    }
                    write_u32_le(outBuf + slotOff, g_builder_entries[i].SectionEntryOffset);
                    cCollisions++;
                    count++;
                }
            }
            write_u32_le(outBuf + bo + 0, count);
            write_u32_le(outBuf + bo + 4, firstChainOff);
        }

        cursor = chainStartOff + chainSize;
    }

    write_u32_le(outBuf + 0, ACTIVATION_CONTEXT_STRING_SECTION_MAGIC);
    write_u32_le(outBuf + 4, hdrSize);
    write_u32_le(outBuf + 8, ACTIVATION_CONTEXT_STRING_SECTION_FORMAT_WHISTLER);
    write_u32_le(outBuf + 12, g_builder_data_format_version);
    write_u32_le(outBuf + 16, flags);
    write_u32_le(outBuf + 20, g_builder_entry_count);
    write_u32_le(outBuf + 24, (g_builder_entry_count != 0) ? elemListOff : 0U);
    write_u32_le(outBuf + 28, FUSION_HASH_ALGORITHM);
    write_u32_le(outBuf + 32, searchOff);
    write_u32_le(outBuf + 36, 0U);
    write_u32_le(outBuf + 40, 0U);

    if (pBytesWritten != NULL) {
        *pBytesWritten = cursor;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Static Activation Context pool & stack ---- */

static SXS_ACTCTX_SLOT *slot_from_handle(ULONG hActCtx) {
    if (hActCtx == 0 || hActCtx > SXS_MAX_ACTCTX_SLOTS) {
        return NULL;
    }
    if (!g_actctx_slots[hActCtx - 1U].InUse) {
        return NULL;
    }
    return &g_actctx_slots[hActCtx - 1U];
}

WASM_EXPORT
ULONG CreateActCtxFromData(const BYTE *data, ULONG dataSize, DWORD flags) {
    ULONG i;
    if (data != NULL && !SxsValidateActCtxData(data, dataSize)) {
        return 0;
    }
    for (i = 0; i < SXS_MAX_ACTCTX_SLOTS; i++) {
        if (!g_actctx_slots[i].InUse) {
            g_actctx_slots[i].InUse = TRUE;
            g_actctx_slots[i].RefCount = 1U;
            g_actctx_slots[i].Flags = flags;
            g_actctx_slots[i].Data = data;
            g_actctx_slots[i].DataSize = dataSize;
            g_last_error = ERROR_SUCCESS;
            return i + 1U;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return 0;
}

WASM_EXPORT
ULONG AddRefActCtx(ULONG hActCtx) {
    SXS_ACTCTX_SLOT *slot = slot_from_handle(hActCtx);
    if (slot == NULL) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    slot->RefCount++;
    g_last_error = ERROR_SUCCESS;
    return slot->RefCount;
}

WASM_EXPORT
ULONG ReleaseActCtx(ULONG hActCtx) {
    SXS_ACTCTX_SLOT *slot = slot_from_handle(hActCtx);
    if (slot == NULL) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0;
    }
    if (slot->RefCount > 0) {
        slot->RefCount--;
    }
    if (slot->RefCount == 0) {
        slot->InUse = FALSE;
        slot->Flags = 0;
        slot->Data = NULL;
        slot->DataSize = 0;
        g_last_error = ERROR_SUCCESS;
        return 0;
    }
    g_last_error = ERROR_SUCCESS;
    return slot->RefCount;
}

WASM_EXPORT
BOOL ActivateActCtx(ULONG hActCtx, PULONG pCookie) {
    ULONG cookie;
    if (pCookie == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *pCookie = 0;
    if (hActCtx != 0 && slot_from_handle(hActCtx) == NULL) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (g_actctx_stack_top >= SXS_MAX_ACTCTX_STACK) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }

    cookie = g_next_cookie++;
    if (g_next_cookie == 0) {
        g_next_cookie = 1;
    }
    if (hActCtx != 0) {
        g_actctx_slots[hActCtx - 1U].RefCount++;
    }
    g_actctx_stack[g_actctx_stack_top].Handle = hActCtx;
    g_actctx_stack[g_actctx_stack_top].Cookie = cookie;
    g_actctx_stack_top++;

    *pCookie = cookie;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL DeactivateActCtx(DWORD flags, ULONG cookie) {
    ULONG idx;
    if ((flags & ~DEACTIVATE_ACTCTX_FLAG_FORCE_EARLY_DEACTIVATION) != 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (g_actctx_stack_top == 0 || cookie == 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if ((flags & DEACTIVATE_ACTCTX_FLAG_FORCE_EARLY_DEACTIVATION) == 0) {
        SXS_ACTCTX_FRAME top = g_actctx_stack[g_actctx_stack_top - 1U];
        if (top.Cookie != cookie) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        g_actctx_stack_top--;
        if (top.Handle != 0) {
            ReleaseActCtx(top.Handle);
        }
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    for (idx = g_actctx_stack_top; idx > 0; idx--) {
        if (g_actctx_stack[idx - 1U].Cookie == cookie) {
            while (g_actctx_stack_top >= idx) {
                SXS_ACTCTX_FRAME f = g_actctx_stack[--g_actctx_stack_top];
                if (f.Handle != 0) {
                    ReleaseActCtx(f.Handle);
                }
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_INVALID_PARAMETER;
    return FALSE;
}

WASM_EXPORT
BOOL GetCurrentActCtx(PULONG phActCtx) {
    ULONG h = 0;
    if (phActCtx == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (g_actctx_stack_top > 0) {
        h = g_actctx_stack[g_actctx_stack_top - 1U].Handle;
        if (h != 0) {
            AddRefActCtx(h);
        }
    }
    *phActCtx = h;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
ULONG SxsGetActCtxStackDepth(void) {
    return g_actctx_stack_top;
}

WASM_EXPORT
BOOL FindActCtxSectionStringW(
    ULONG hActCtx,
    ULONG sectionId,
    PCWSTR key,
    ULONG keyCch,
    PULONG pOutDataOffset,
    PULONG pOutDataLength,
    PULONG pOutRosterIndex
) {
    SXS_ACTCTX_SLOT *slot;
    ULONG secOff = 0, secLen = 0, secFmt = 0;

    if (pOutDataOffset != NULL) *pOutDataOffset = 0;
    if (pOutDataLength != NULL) *pOutDataLength = 0;
    if (pOutRosterIndex != NULL) *pOutRosterIndex = 0;

    if (hActCtx == 0) {
        if (g_actctx_stack_top == 0) {
            g_last_error = ERROR_SXS_SECTION_NOT_FOUND;
            return FALSE;
        }
        hActCtx = g_actctx_stack[g_actctx_stack_top - 1U].Handle;
    }

    slot = slot_from_handle(hActCtx);
    if (slot == NULL || slot->Data == NULL) {
        g_last_error = ERROR_SXS_SECTION_NOT_FOUND;
        return FALSE;
    }

    if (!SxsFindActCtxSectionById(slot->Data, slot->DataSize, sectionId, &secOff, &secLen, &secFmt)) {
        return FALSE;
    }
    if (secFmt != ACTIVATION_CONTEXT_SECTION_FORMAT_STRING_TABLE) {
        g_last_error = ERROR_SXS_WRONG_SECTION_TYPE;
        return FALSE;
    }

    return SxsFindStringInSectionW(
        slot->Data + secOff,
        secLen,
        key,
        keyCch,
        pOutDataOffset,
        pOutDataLength,
        pOutRosterIndex);
}
