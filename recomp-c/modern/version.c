/*
 * Modern Windows version.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       winver.h   (VS_FIXEDFILEINFO, VS_FFI_SIGNATURE, VS_FFI_STRUCVERSION,
 *                   VS_FF_*, VOS_*, VFT_*, VFT2_*, VFFF_*, VFF_*, VIFF_*,
 *                   VIF_*, FILE_VER_GET_*, VerQueryValueA/W,
 *                   VerLanguageNameA/W, VerFindFileA/W, VerInstallFileA/W,
 *                   GetFileVersionInfoSize[Ex]A/W, GetFileVersionInfo[Ex]A/W)
 *       ver.h      (legacy 16/32-bit version resource layout and flags)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_RESOURCE_DATA_NOT_FOUND,
 *                   ERROR_RESOURCE_TYPE_NOT_FOUND,
 *                   ERROR_RESOURCE_NAME_NOT_FOUND,
 *                   ERROR_RESOURCE_LANG_NOT_FOUND)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/gdiplus_comdlg_usp/comdlg_version_archive.rs
 *         (VS_VERSIONINFO binary block parser/builder, 4-byte alignment,
 *          VS_FIXEDFILEINFO 52-byte serialization, VerQueryValueW)
 *       rust/crates/vibe-win/src/win11_compat/sys_dlls.rs
 *         (VsFixedFileInfo, VerQueryValue for "\\",
 *          "\\VarFileInfo\\Translation", "\\StringFileInfo\\<langcp>\\<key>")
 *       src/nt/x86hle/liberntDlls.ts & src/nt/x86hle/coverageSmallDlls.ts
 *         (GetFileVersionInfoSize/Info, VerQueryValueA/W, VerFindFile,
 *          VerInstallFile flag semantics)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef uint32_t ULONG;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_RESOURCE_DATA_NOT_FOUND   1812u
#define ERROR_RESOURCE_TYPE_NOT_FOUND   1813u
#define ERROR_RESOURCE_NAME_NOT_FOUND   1814u
#define ERROR_RESOURCE_LANG_NOT_FOUND   1815u

/* ---- VS_FIXEDFILEINFO constants (winver.h / ver.h) ---- */

#define VS_FFI_SIGNATURE                0xFEEF04BDu
#define VS_FFI_STRUCVERSION             0x00010000u
#define VS_FIXEDFILEINFO_SIZE           52u

#define VS_FF_DEBUG                     0x00000001u
#define VS_FF_PRERELEASE                0x00000002u
#define VS_FF_PATCHED                   0x00000004u
#define VS_FF_PRIVATEBUILD              0x00000008u
#define VS_FF_INFOINFERRED              0x00000010u
#define VS_FF_SPECIALBUILD              0x00000020u

#define VOS_UNKNOWN                     0x00000000u
#define VOS_DOS                         0x00010000u
#define VOS_OS216                       0x00020000u
#define VOS_OS232                       0x00030000u
#define VOS_NT                          0x00040000u
#define VOS_WINCE                       0x00050000u
#define VOS__BASE                       0x00000000u
#define VOS__WINDOWS16                  0x00000001u
#define VOS__PM16                       0x00000002u
#define VOS__PM32                       0x00000003u
#define VOS__WINDOWS32                  0x00000004u
#define VOS_NT_WINDOWS32                0x00040004u

#define VFT_UNKNOWN                     0x00000000u
#define VFT_APP                         0x00000001u
#define VFT_DLL                         0x00000002u
#define VFT_DRV                         0x00000003u
#define VFT_FONT                        0x00000004u
#define VFT_VXD                         0x00000005u
#define VFT_STATIC_LIB                  0x00000007u

/* ---- GetFileVersionInfoEx flags (winver.h) ---- */

#define FILE_VER_GET_LOCALISED          0x00000001u
#define FILE_VER_GET_NEUTRAL            0x00000002u
#define FILE_VER_GET_PREFETCHED         0x00000004u
#define FILE_VER_GET_VALID_MASK         0x00000007u

/* ---- VerFindFile / VerInstallFile flags (winver.h) ---- */

#define VFFF_ISSHAREDFILE               0x0001u

#define VFF_CURNEDEST                   0x0001u
#define VFF_FILEINUSE                   0x0002u
#define VFF_BUFFTOOSMALL                0x0004u

#define VIFF_FORCEINSTALL               0x0001u
#define VIFF_DONTDELETEOLD              0x0002u

#define VIF_TEMPFILE                    0x00000001u
#define VIF_MISMATCH                    0x00000002u
#define VIF_SRCOLD                      0x00000004u
#define VIF_DIFFLANG                    0x00000008u
#define VIF_DIFFCODEPG                  0x00000010u
#define VIF_DIFFTYPE                    0x00000020u
#define VIF_WRITEPROT                   0x00000040u
#define VIF_FILEINUSE                   0x00000080u
#define VIF_OUTOFSPACE                  0x00000100u
#define VIF_ACCESSVIOLATION             0x00000200u
#define VIF_SHARINGVIOLATION            0x00000400u
#define VIF_CANNOTCREATE                0x00000800u
#define VIF_CANNOTDELETE                0x00001000u
#define VIF_CANNOTRENAME                0x00002000u
#define VIF_CANNOTDELETECUR             0x00004000u
#define VIF_OUTOFMEMORY                 0x00008000u
#define VIF_CANNOTREADSRC               0x00010000u
#define VIF_CANNOTREADDST               0x00020000u
#define VIF_BUFFTOOSMALL                0x00040000u
#define VIF_CANNOTLOADLZ32              0x00080000u
#define VIF_CANNOTLOADCABINET           0x00100000u

/* Exact 52-byte Windows VS_FIXEDFILEINFO layout */
typedef struct {
    DWORD dwSignature;
    DWORD dwStrucVersion;
    DWORD dwFileVersionMS;
    DWORD dwFileVersionLS;
    DWORD dwProductVersionMS;
    DWORD dwProductVersionLS;
    DWORD dwFileFlagsMask;
    DWORD dwFileFlags;
    DWORD dwFileOS;
    DWORD dwFileType;
    DWORD dwFileSubtype;
    DWORD dwFileDateMS;
    DWORD dwFileDateLS;
} VS_FIXEDFILEINFO;

/* Parsed VS_VERSIONINFO node header returned by VerParseBlockHeader */
typedef struct {
    DWORD blockOffset;
    DWORD blockEnd;
    DWORD valueOffset;
    DWORD valueByteLen;
    DWORD childrenOffset;
    WORD  wLength;
    WORD  wValueLength;
    WORD  wType;
    WORD  keyCharLen;
} VER_BLOCK_INFO;

/* ---- Static pools & module state ---- */

#define VER_ALLOC_POOL_SIZE   65536u
#define VER_ANSI_POOL_SIZE     8192u
#define VER_MAX_DEPTH            16u
#define VER_MAX_SEGMENTS         16u
#define VER_MAX_KEY_CHARS       128u

static BYTE  g_alloc_pool[VER_ALLOC_POOL_SIZE];
static DWORD g_alloc_pos = 0u;

static BYTE  g_ansi_pool[VER_ANSI_POOL_SIZE];
static DWORD g_ansi_pos = 0u;

static DWORD g_last_error = ERROR_SUCCESS;

/* ---- Minimal freestanding helpers ---- */

static DWORD align4_u32(DWORD n) {
    return (n + 3u) & ~3u;
}

static void v_memset(void *dst, BYTE val, DWORD len) {
    BYTE *p = (BYTE *)dst;
    for (DWORD i = 0u; i < len; i++) {
        p[i] = val;
    }
}

static void v_memcpy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (DWORD i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static WORD read_u16_le(const BYTE *buf, DWORD off) {
    return (WORD)((WORD)buf[off] | ((WORD)buf[off + 1u] << 8));
}

static DWORD read_u32_le(const BYTE *buf, DWORD off) {
    return (DWORD)buf[off]
         | ((DWORD)buf[off + 1u] << 8)
         | ((DWORD)buf[off + 2u] << 16)
         | ((DWORD)buf[off + 3u] << 24);
}

static void write_u16_le(BYTE *buf, DWORD off, WORD v) {
    buf[off]      = (BYTE)(v & 0xFFu);
    buf[off + 1u] = (BYTE)((v >> 8) & 0xFFu);
}

static void write_u32_le(BYTE *buf, DWORD off, DWORD v) {
    buf[off]      = (BYTE)(v & 0xFFu);
    buf[off + 1u] = (BYTE)((v >> 8) & 0xFFu);
    buf[off + 2u] = (BYTE)((v >> 16) & 0xFFu);
    buf[off + 3u] = (BYTE)((v >> 24) & 0xFFu);
}

static BYTE v_tolower_ascii(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static WORD v_tolower_w(WORD c) {
    if (c >= (WORD)'A' && c <= (WORD)'Z') {
        return (WORD)(c + 32u);
    }
    return c;
}

static DWORD v_strlen_a(const BYTE *s, DWORD maxLen) {
    if (s == NULL) return 0u;
    DWORD i = 0u;
    while (i < maxLen && s[i] != 0u) {
        i++;
    }
    return i;
}

static DWORD v_strlen_w(const WCHAR *s, DWORD maxChars) {
    if (s == NULL) return 0u;
    DWORD i = 0u;
    while (i < maxChars && s[i] != 0u) {
        i++;
    }
    return i;
}

static BOOL ascii_ieq_w(const WCHAR *a, DWORD aLen, const char *b) {
    DWORD i = 0u;
    while (i < aLen && b[i] != '\0') {
        if (v_tolower_w(a[i]) != (WORD)v_tolower_ascii((BYTE)b[i])) {
            return FALSE;
        }
        i++;
    }
    return (i == aLen && b[i] == '\0') ? TRUE : FALSE;
}

static BOOL w_ieq(const WCHAR *a, DWORD aLen, const WCHAR *b, DWORD bLen) {
    if (aLen != bLen) return FALSE;
    for (DWORD i = 0u; i < aLen; i++) {
        if (v_tolower_w(a[i]) != v_tolower_w(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL read_utf16_key_ieq(const BYTE *buf, DWORD keyOff, DWORD keyCharLen,
                               const WCHAR *seg, DWORD segLen) {
    if (keyCharLen != segLen) return FALSE;
    for (DWORD i = 0u; i < keyCharLen; i++) {
        WORD u = read_u16_le(buf, keyOff + i * 2u);
        if (v_tolower_w(u) != v_tolower_w(seg[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL read_utf16_key_ieq_ascii(const BYTE *buf, DWORD keyOff, DWORD keyCharLen,
                                     const char *lit) {
    DWORD i = 0u;
    while (i < keyCharLen && lit[i] != '\0') {
        WORD u = read_u16_le(buf, keyOff + i * 2u);
        if (v_tolower_w(u) != (WORD)v_tolower_ascii((BYTE)lit[i])) {
            return FALSE;
        }
        i++;
    }
    return (i == keyCharLen && lit[i] == '\0') ? TRUE : FALSE;
}

static BYTE *ansi_pool_alloc(DWORD bytes) {
    DWORD aligned = align4_u32(bytes);
    if (aligned == 0u) aligned = 4u;
    if (aligned > VER_ANSI_POOL_SIZE) {
        return NULL;
    }
    if (g_ansi_pos + aligned > VER_ANSI_POOL_SIZE) {
        g_ansi_pos = 0u;
    }
    BYTE *ptr = &g_ansi_pool[g_ansi_pos];
    g_ansi_pos += aligned;
    return ptr;
}

/* ---- Module state & scratch pool exports ---- */

WASM_EXPORT void version_reset(void) {
    g_alloc_pos = 0u;
    g_ansi_pos = 0u;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT void *version_alloc(DWORD size) {
    DWORD aligned = align4_u32(size);
    if (aligned == 0u) aligned = 4u;
    if (aligned > VER_ALLOC_POOL_SIZE - g_alloc_pos) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return NULL;
    }
    void *ptr = &g_alloc_pool[g_alloc_pos];
    g_alloc_pos += aligned;
    return ptr;
}

WASM_EXPORT void version_reset_scratch(void) {
    g_alloc_pos = 0u;
    g_ansi_pos = 0u;
}

WASM_EXPORT DWORD VerGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void VerSetLastError(DWORD err) {
    g_last_error = err;
}

/* ---- VS_VERSIONINFO binary tree parser ---- */

/*
 * Parse a single VS_VERSIONINFO / StringFileInfo / StringTable / String /
 * VarFileInfo / Var node header with strict 4-byte alignment relative to
 * pBlock and overflow-safe bounds checks against blockLimit.
 */
static BOOL parse_block_header_internal(const BYTE *base, DWORD start,
                                        DWORD blockLimit, VER_BLOCK_INFO *out) {
    if (base == NULL || out == NULL) return FALSE;
    if (blockLimit < 6u || start > blockLimit - 6u) return FALSE;

    WORD wLength      = read_u16_le(base, start);
    WORD wValueLength = read_u16_le(base, start + 2u);
    WORD wType        = read_u16_le(base, start + 4u);

    if (wLength < 6u) return FALSE;
    if ((DWORD)wLength > blockLimit - start) return FALSE;

    DWORD blockEnd = start + (DWORD)wLength;
    DWORD pos = start + 6u;
    DWORD keyStart = pos;
    DWORD keyChars = 0u;
    BOOL foundNul = FALSE;

    while (pos <= blockEnd - 2u) {
        WORD u = read_u16_le(base, pos);
        pos += 2u;
        if (u == 0u) {
            foundNul = TRUE;
            break;
        }
        keyChars++;
        if (keyChars > 4096u) {
            return FALSE;
        }
    }
    if (!foundNul) return FALSE;

    /* Value starts on a 4-byte boundary relative to the resource root. */
    DWORD valOff = align4_u32(pos);
    if (valOff > blockEnd) {
        valOff = blockEnd;
    }

    /* For wType == 1 (text), wValueLength is in WCHARs; for wType == 0, bytes. */
    DWORD valueByteLen = (wType == 1u) ? ((DWORD)wValueLength * 2u) : (DWORD)wValueLength;
    if (valueByteLen > blockEnd - valOff) {
        valueByteLen = blockEnd - valOff;
    }

    DWORD valEnd = valOff + valueByteLen;
    DWORD childOff = align4_u32(valEnd);
    if (childOff > blockEnd) {
        childOff = blockEnd;
    }

    (void)keyStart;
    out->blockOffset    = start;
    out->blockEnd       = blockEnd;
    out->valueOffset    = valOff;
    out->valueByteLen   = valueByteLen;
    out->childrenOffset = childOff;
    out->wLength        = wLength;
    out->wValueLength   = wValueLength;
    out->wType          = wType;
    out->keyCharLen     = (keyChars <= 0xFFFFu) ? (WORD)keyChars : 0xFFFFu;
    return TRUE;
}

WASM_EXPORT BOOL VerParseBlockHeader(const BYTE *pBlock, DWORD blockLen,
                                     DWORD offset, VER_BLOCK_INFO *outInfo) {
    if (pBlock == NULL || outInfo == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!parse_block_header_internal(pBlock, offset, blockLen, outInfo)) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL validate_tree_recursive(const BYTE *base, DWORD start,
                                    DWORD limit, DWORD depth, DWORD *outNodes) {
    if (depth > VER_MAX_DEPTH) return FALSE;
    VER_BLOCK_INFO info;
    if (!parse_block_header_internal(base, start, limit, &info)) {
        return FALSE;
    }
    if (outNodes != NULL) {
        (*outNodes)++;
    }
    DWORD pos = info.childrenOffset;
    while (pos <= info.blockEnd && (info.blockEnd - pos) >= 6u) {
        VER_BLOCK_INFO child;
        if (!parse_block_header_internal(base, pos, info.blockEnd, &child)) {
            /* Stop on trailing padding bytes if all zero, else fail. */
            BOOL allZero = TRUE;
            for (DWORD i = pos; i < info.blockEnd; i++) {
                if (base[i] != 0u) {
                    allZero = FALSE;
                    break;
                }
            }
            return allZero;
        }
        if (child.blockEnd <= pos) return FALSE;
        if (!validate_tree_recursive(base, pos, info.blockEnd, depth + 1u, outNodes)) {
            return FALSE;
        }
        pos = align4_u32(child.blockEnd);
    }
    return TRUE;
}

WASM_EXPORT BOOL VerValidateVersionBlock(const BYTE *pBlock, DWORD blockLen,
                                         DWORD *outNodeCount) {
    if (pBlock == NULL || blockLen < 6u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    VER_BLOCK_INFO root;
    if (!parse_block_header_internal(pBlock, 0u, blockLen, &root)) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    if (!read_utf16_key_ieq_ascii(pBlock, 6u, root.keyCharLen, "VS_VERSION_INFO")) {
        g_last_error = ERROR_RESOURCE_TYPE_NOT_FOUND;
        return FALSE;
    }
    if (root.valueByteLen < VS_FIXEDFILEINFO_SIZE) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    DWORD sig = read_u32_le(pBlock, root.valueOffset);
    if (sig != VS_FFI_SIGNATURE) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    DWORD nodes = 0u;
    if (!validate_tree_recursive(pBlock, 0u, blockLen, 0u, &nodes)) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    if (outNodeCount != NULL) {
        *outNodeCount = nodes;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static BOOL find_child_by_segment(const BYTE *base, const VER_BLOCK_INFO *parent,
                                  const WCHAR *seg, DWORD segLen,
                                  VER_BLOCK_INFO *outChild) {
    DWORD pos = parent->childrenOffset;
    while (pos <= parent->blockEnd && (parent->blockEnd - pos) >= 6u) {
        VER_BLOCK_INFO child;
        if (!parse_block_header_internal(base, pos, parent->blockEnd, &child)) {
            return FALSE;
        }
        if (read_utf16_key_ieq(base, child.blockOffset + 6u, child.keyCharLen,
                               seg, segLen)) {
            *outChild = child;
            return TRUE;
        }
        if (child.blockEnd <= pos) {
            return FALSE;
        }
        pos = align4_u32(child.blockEnd);
    }
    return FALSE;
}

static BOOL ver_query_value_core(const BYTE *pBlock, DWORD blockLimit,
                                 const WCHAR *subBlock, DWORD subLen,
                                 DWORD *outPtr, DWORD *outLen, BOOL asAnsi) {
    if (pBlock == NULL || outPtr == NULL || blockLimit < 6u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *outPtr = 0u;
    if (outLen != NULL) *outLen = 0u;

    VER_BLOCK_INFO root;
    if (!parse_block_header_internal(pBlock, 0u, blockLimit, &root)) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    if (!read_utf16_key_ieq_ascii(pBlock, 6u, root.keyCharLen, "VS_VERSION_INFO")) {
        g_last_error = ERROR_RESOURCE_TYPE_NOT_FOUND;
        return FALSE;
    }

    /* Trim leading/trailing whitespace not needed; handle "", "\\", and leading/trailing slashes. */
    DWORD s = 0u;
    DWORD e = subLen;
    while (s < e && (subBlock[s] == (WCHAR)' ' || subBlock[s] == (WCHAR)'\t')) s++;
    while (e > s && (subBlock[e - 1u] == (WCHAR)' ' || subBlock[e - 1u] == (WCHAR)'\t')) e--;

    /* Root query: "" or "\\" or "/" */
    BOOL isRoot = (s == e) ? TRUE : FALSE;
    if (!isRoot && (e - s) == 1u && (subBlock[s] == (WCHAR)'\\' || subBlock[s] == (WCHAR)'/')) {
        isRoot = TRUE;
    }
    if (isRoot) {
        if (root.valueByteLen < VS_FIXEDFILEINFO_SIZE) {
            g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
            return FALSE;
        }
        if (read_u32_le(pBlock, root.valueOffset) != VS_FFI_SIGNATURE) {
            g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
            return FALSE;
        }
        *outPtr = (DWORD)(uintptr_t)(pBlock + root.valueOffset);
        if (outLen != NULL) *outLen = VS_FIXEDFILEINFO_SIZE;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Walk backslash-separated path segments. */
    VER_BLOCK_INFO cur = root;
    DWORD segCount = 0u;
    DWORD pos = s;
    while (pos < e) {
        while (pos < e && (subBlock[pos] == (WCHAR)'\\' || subBlock[pos] == (WCHAR)'/')) {
            pos++;
        }
        if (pos >= e) break;
        DWORD segStart = pos;
        while (pos < e && subBlock[pos] != (WCHAR)'\\' && subBlock[pos] != (WCHAR)'/') {
            pos++;
        }
        DWORD segLen = pos - segStart;
        if (segLen == 0u) continue;
        if (segCount >= VER_MAX_SEGMENTS) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        VER_BLOCK_INFO next;
        if (!find_child_by_segment(pBlock, &cur, subBlock + segStart, segLen, &next)) {
            g_last_error = ERROR_RESOURCE_TYPE_NOT_FOUND;
            return FALSE;
        }
        cur = next;
        segCount++;
    }

    if (segCount == 0u) {
        if (root.valueByteLen < VS_FIXEDFILEINFO_SIZE) {
            g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
            return FALSE;
        }
        if (read_u32_le(pBlock, root.valueOffset) != VS_FFI_SIGNATURE) {
            g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
            return FALSE;
        }
        *outPtr = (DWORD)(uintptr_t)(pBlock + root.valueOffset);
        if (outLen != NULL) *outLen = VS_FIXEDFILEINFO_SIZE;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Text value (wType == 1) */
    if (cur.wType == 1u) {
        DWORD wcharAvail = cur.valueByteLen / 2u;
        if (!asAnsi) {
            *outPtr = (DWORD)(uintptr_t)(pBlock + cur.valueOffset);
            if (outLen != NULL) *outLen = wcharAvail;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        /* Convert UTF-16LE string to ANSI inside static scratch pool. */
        DWORD needed = wcharAvail + 1u;
        BYTE *ansi = ansi_pool_alloc(needed);
        if (ansi == NULL) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        DWORD outChars = 0u;
        BOOL sawNul = FALSE;
        for (DWORD i = 0u; i < wcharAvail; i++) {
            WORD u = read_u16_le(pBlock, cur.valueOffset + i * 2u);
            if (u == 0u) {
                ansi[outChars++] = 0u;
                sawNul = TRUE;
                break;
            }
            ansi[outChars++] = (u < 0x80u) ? (BYTE)u : (BYTE)'?';
        }
        if (!sawNul) {
            ansi[outChars++] = 0u;
        }
        *outPtr = (DWORD)(uintptr_t)ansi;
        if (outLen != NULL) *outLen = outChars;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Binary value (wType == 0, e.g. \VarFileInfo\Translation or VS_FIXEDFILEINFO). */
    *outPtr = (DWORD)(uintptr_t)(pBlock + cur.valueOffset);
    if (outLen != NULL) *outLen = cur.valueByteLen;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL VerQueryValueWBounded(const BYTE *pBlock, DWORD blockLen,
                                       LPCWSTR lpSubBlock,
                                       DWORD *lplpBuffer, DWORD *puLen) {
    if (pBlock == NULL || lpSubBlock == NULL || lplpBuffer == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD subLen = v_strlen_w(lpSubBlock, 512u);
    return ver_query_value_core(pBlock, blockLen, lpSubBlock, subLen,
                                lplpBuffer, puLen, FALSE);
}

WASM_EXPORT BOOL VerQueryValueABounded(const BYTE *pBlock, DWORD blockLen,
                                       LPCSTR lpSubBlock,
                                       DWORD *lplpBuffer, DWORD *puLen) {
    if (pBlock == NULL || lpSubBlock == NULL || lplpBuffer == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    WCHAR wideSub[VER_MAX_KEY_CHARS];
    DWORD len = v_strlen_a((const BYTE *)lpSubBlock, VER_MAX_KEY_CHARS - 1u);
    for (DWORD i = 0u; i < len; i++) {
        wideSub[i] = (WCHAR)(BYTE)lpSubBlock[i];
    }
    wideSub[len] = 0u;
    return ver_query_value_core(pBlock, blockLen, wideSub, len,
                                lplpBuffer, puLen, TRUE);
}

WASM_EXPORT BOOL VerQueryValueW(const BYTE *pBlock, LPCWSTR lpSubBlock,
                                DWORD *lplpBuffer, DWORD *puLen) {
    if (pBlock == NULL || lpSubBlock == NULL || lplpBuffer == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD rootLen = (DWORD)read_u16_le(pBlock, 0u);
    if (rootLen < 6u) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    return VerQueryValueWBounded(pBlock, rootLen, lpSubBlock, lplpBuffer, puLen);
}

WASM_EXPORT BOOL VerQueryValueA(const BYTE *pBlock, LPCSTR lpSubBlock,
                                DWORD *lplpBuffer, DWORD *puLen) {
    if (pBlock == NULL || lpSubBlock == NULL || lplpBuffer == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD rootLen = (DWORD)read_u16_le(pBlock, 0u);
    if (rootLen < 6u) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    return VerQueryValueABounded(pBlock, rootLen, lpSubBlock, lplpBuffer, puLen);
}

/* ---- GetFileVersionInfo format & build helpers ---- */

WASM_EXPORT BOOL VerValidateExFlags(DWORD dwFlags) {
    if ((dwFlags & ~FILE_VER_GET_VALID_MASK) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD VerCalcFileVersionInfoSize(DWORD baseBlobLen, DWORD dwFlags) {
    if (!VerValidateExFlags(dwFlags)) {
        return 0u;
    }
    if (baseBlobLen < 6u) {
        g_last_error = ERROR_RESOURCE_TYPE_NOT_FOUND;
        return 0u;
    }
    DWORD aligned = align4_u32(baseBlobLen);
    if (aligned < baseBlobLen) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return aligned;
}

WASM_EXPORT BOOL VerCopyVersionInfo(BYTE *lpDst, DWORD dwDstLen,
                                    const BYTE *lpSrc, DWORD dwSrcLen) {
    if (lpDst == NULL || lpSrc == NULL || dwSrcLen < 6u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD declared = (DWORD)read_u16_le(lpSrc, 0u);
    if (declared < 6u || declared > dwSrcLen) {
        g_last_error = ERROR_RESOURCE_DATA_NOT_FOUND;
        return FALSE;
    }
    if (dwDstLen < declared) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    v_memcpy(lpDst, lpSrc, declared);
    if (dwDstLen > declared) {
        DWORD padTo = align4_u32(declared);
        if (padTo > dwDstLen) padTo = dwDstLen;
        v_memset(lpDst + declared, 0u, padTo - declared);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT void VerInitFixedFileInfo(VS_FIXEDFILEINFO *out,
                                      DWORD fileVerMS, DWORD fileVerLS,
                                      DWORD prodVerMS, DWORD prodVerLS,
                                      DWORD fileFlags, DWORD fileOS,
                                      DWORD fileType, DWORD fileSubtype) {
    if (out == NULL) return;
    out->dwSignature        = VS_FFI_SIGNATURE;
    out->dwStrucVersion     = VS_FFI_STRUCVERSION;
    out->dwFileVersionMS    = fileVerMS;
    out->dwFileVersionLS    = fileVerLS;
    out->dwProductVersionMS = prodVerMS;
    out->dwProductVersionLS = prodVerLS;
    out->dwFileFlagsMask    = 0x0000003Fu;
    out->dwFileFlags        = fileFlags;
    out->dwFileOS           = fileOS;
    out->dwFileType         = fileType;
    out->dwFileSubtype      = fileSubtype;
    out->dwFileDateMS       = 0u;
    out->dwFileDateLS       = 0u;
}

WASM_EXPORT INT VerCompareFileVersions(DWORD aMS, DWORD aLS,
                                       DWORD bMS, DWORD bLS) {
    if (aMS < bMS) return -1;
    if (aMS > bMS) return 1;
    if (aLS < bLS) return -1;
    if (aLS > bLS) return 1;
    return 0;
}

static DWORD u16_to_dec_a(WORD val, char *out) {
    char tmp[8];
    DWORD n = 0u;
    if (val == 0u) {
        out[0] = '0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = (char)('0' + (val % 10u));
        val = (WORD)(val / 10u);
    }
    for (DWORD i = 0u; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

WASM_EXPORT DWORD VerFormatVersionStringA(DWORD verMS, DWORD verLS,
                                          LPSTR out, DWORD outCap) {
    if (out == NULL || outCap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    char tmp[32];
    DWORD pos = 0u;
    WORD parts[4];
    parts[0] = (WORD)((verMS >> 16) & 0xFFFFu);
    parts[1] = (WORD)(verMS & 0xFFFFu);
    parts[2] = (WORD)((verLS >> 16) & 0xFFFFu);
    parts[3] = (WORD)(verLS & 0xFFFFu);
    for (DWORD i = 0u; i < 4u; i++) {
        if (i > 0u) tmp[pos++] = '.';
        pos += u16_to_dec_a(parts[i], tmp + pos);
    }
    tmp[pos] = '\0';
    DWORD copy = (pos < outCap) ? pos : (outCap - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        out[i] = tmp[i];
    }
    out[copy] = '\0';
    g_last_error = (pos < outCap) ? ERROR_SUCCESS : ERROR_INSUFFICIENT_BUFFER;
    return copy;
}

WASM_EXPORT DWORD VerFormatVersionStringW(DWORD verMS, DWORD verLS,
                                          LPWSTR out, DWORD outCap) {
    if (out == NULL || outCap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    char tmp[32];
    DWORD n = VerFormatVersionStringA(verMS, verLS, tmp, (DWORD)sizeof(tmp));
    DWORD copy = (n < outCap) ? n : (outCap - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        out[i] = (WCHAR)(BYTE)tmp[i];
    }
    out[copy] = 0u;
    g_last_error = (n < outCap) ? ERROR_SUCCESS : ERROR_INSUFFICIENT_BUFFER;
    return copy;
}

static char hex_digit_upper(DWORD nibble) {
    nibble &= 0xFu;
    return (nibble < 10u) ? (char)('0' + nibble) : (char)('A' + (nibble - 10u));
}

static INT hex_nibble_value(WORD c) {
    if (c >= (WORD)'0' && c <= (WORD)'9') return (INT)(c - (WORD)'0');
    if (c >= (WORD)'A' && c <= (WORD)'F') return (INT)(c - (WORD)'A' + 10u);
    if (c >= (WORD)'a' && c <= (WORD)'f') return (INT)(c - (WORD)'a' + 10u);
    return -1;
}

WASM_EXPORT DWORD VerFormatLangCodePageA(WORD langId, WORD codePage,
                                         LPSTR out, DWORD outCap) {
    if (out == NULL || outCap < 9u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    out[0] = hex_digit_upper((DWORD)(langId >> 12));
    out[1] = hex_digit_upper((DWORD)(langId >> 8));
    out[2] = hex_digit_upper((DWORD)(langId >> 4));
    out[3] = hex_digit_upper((DWORD)langId);
    out[4] = hex_digit_upper((DWORD)(codePage >> 12));
    out[5] = hex_digit_upper((DWORD)(codePage >> 8));
    out[6] = hex_digit_upper((DWORD)(codePage >> 4));
    out[7] = hex_digit_upper((DWORD)codePage);
    out[8] = '\0';
    g_last_error = ERROR_SUCCESS;
    return 8u;
}

WASM_EXPORT DWORD VerFormatLangCodePageW(WORD langId, WORD codePage,
                                         LPWSTR out, DWORD outCap) {
    if (out == NULL || outCap < 9u) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    char tmp[9];
    VerFormatLangCodePageA(langId, codePage, tmp, 9u);
    for (DWORD i = 0u; i < 9u; i++) {
        out[i] = (WCHAR)(BYTE)tmp[i];
    }
    g_last_error = ERROR_SUCCESS;
    return 8u;
}

WASM_EXPORT BOOL VerParseLangCodePageW(LPCWSTR s, WORD *outLang, WORD *outCp) {
    if (s == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD lang = 0u;
    DWORD cp = 0u;
    for (DWORD i = 0u; i < 4u; i++) {
        INT v = hex_nibble_value(s[i]);
        if (v < 0) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        lang = (lang << 4) | (DWORD)v;
    }
    for (DWORD i = 0u; i < 4u; i++) {
        INT v = hex_nibble_value(s[4u + i]);
        if (v < 0) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        cp = (cp << 4) | (DWORD)v;
    }
    if (outLang != NULL) *outLang = (WORD)lang;
    if (outCp != NULL)   *outCp   = (WORD)cp;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL VerParseLangCodePageA(LPCSTR s, WORD *outLang, WORD *outCp) {
    if (s == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    WCHAR wide[9];
    for (DWORD i = 0u; i < 8u; i++) {
        if (s[i] == '\0') {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        wide[i] = (WCHAR)(BYTE)s[i];
    }
    wide[8] = 0u;
    return VerParseLangCodePageW(wide, outLang, outCp);
}

/* ---- VS_VERSIONINFO binary blob builder (for GetFileVersionInfo formatting) ---- */

typedef struct {
    BYTE *buf;
    DWORD cap;
    DWORD len;
    BOOL  overflow;
} VER_WRITER;

static void vw_pad4(VER_WRITER *w) {
    while ((w->len & 3u) != 0u) {
        if (w->len >= w->cap) {
            w->overflow = TRUE;
            return;
        }
        w->buf[w->len++] = 0u;
    }
}

static void vw_write_bytes(VER_WRITER *w, const BYTE *data, DWORD n) {
    if (w->overflow || n > w->cap - w->len) {
        w->overflow = TRUE;
        return;
    }
    v_memcpy(w->buf + w->len, data, n);
    w->len += n;
}

static void vw_write_u16(VER_WRITER *w, WORD v) {
    BYTE tmp[2];
    write_u16_le(tmp, 0u, v);
    vw_write_bytes(w, tmp, 2u);
}

static void vw_write_wstr_nul(VER_WRITER *w, const WCHAR *s) {
    DWORD i = 0u;
    if (s != NULL) {
        while (s[i] != 0u && i < 2048u) {
            vw_write_u16(w, s[i]);
            i++;
        }
    }
    vw_write_u16(w, 0u);
}

static void vw_write_ascii_as_wstr_nul(VER_WRITER *w, const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        vw_write_u16(w, (WORD)(BYTE)s[i]);
        i++;
    }
    vw_write_u16(w, 0u);
}

static DWORD vw_begin_block(VER_WRITER *w, const char *asciiKey,
                            const WCHAR *wideKey, WORD wValueLength, WORD wType) {
    vw_pad4(w);
    DWORD start = w->len;
    vw_write_u16(w, 0u); /* wLength placeholder */
    vw_write_u16(w, wValueLength);
    vw_write_u16(w, wType);
    if (asciiKey != NULL) {
        vw_write_ascii_as_wstr_nul(w, asciiKey);
    } else {
        vw_write_wstr_nul(w, wideKey);
    }
    vw_pad4(w);
    return start;
}

static void vw_end_block(VER_WRITER *w, DWORD start) {
    if (w->overflow) return;
    DWORD total = w->len - start;
    if (total > 0xFFFFu) {
        w->overflow = TRUE;
        return;
    }
    write_u16_le(w->buf, start, (WORD)total);
}

static void vw_write_string_entry(VER_WRITER *w, const char *key, const WCHAR *val) {
    if (val == NULL) return;
    DWORD vlen = v_strlen_w(val, 1024u) + 1u;
    DWORD st = vw_begin_block(w, key, NULL, (WORD)vlen, 1u);
    for (DWORD i = 0u; i < vlen - 1u; i++) {
        vw_write_u16(w, val[i]);
    }
    vw_write_u16(w, 0u);
    vw_end_block(w, st);
}

WASM_EXPORT DWORD VerBuildSimpleVersionInfoW(BYTE *outBuf, DWORD outCap,
                                             const VS_FIXEDFILEINFO *ffi,
                                             WORD langId, WORD codePage,
                                             LPCWSTR companyName,
                                             LPCWSTR fileDescription,
                                             LPCWSTR fileVersion,
                                             LPCWSTR productName,
                                             LPCWSTR productVersion,
                                             LPCWSTR originalFilename) {
    if (outBuf == NULL || outCap < 64u || ffi == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (ffi->dwSignature != VS_FFI_SIGNATURE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    VER_WRITER w;
    w.buf = outBuf;
    w.cap = outCap;
    w.len = 0u;
    w.overflow = FALSE;

    DWORD root = vw_begin_block(&w, "VS_VERSION_INFO", NULL,
                                (WORD)VS_FIXEDFILEINFO_SIZE, 0u);
    BYTE ffiBytes[VS_FIXEDFILEINFO_SIZE];
    write_u32_le(ffiBytes, 0u,  ffi->dwSignature);
    write_u32_le(ffiBytes, 4u,  ffi->dwStrucVersion);
    write_u32_le(ffiBytes, 8u,  ffi->dwFileVersionMS);
    write_u32_le(ffiBytes, 12u, ffi->dwFileVersionLS);
    write_u32_le(ffiBytes, 16u, ffi->dwProductVersionMS);
    write_u32_le(ffiBytes, 20u, ffi->dwProductVersionLS);
    write_u32_le(ffiBytes, 24u, ffi->dwFileFlagsMask);
    write_u32_le(ffiBytes, 28u, ffi->dwFileFlags);
    write_u32_le(ffiBytes, 32u, ffi->dwFileOS);
    write_u32_le(ffiBytes, 36u, ffi->dwFileType);
    write_u32_le(ffiBytes, 40u, ffi->dwFileSubtype);
    write_u32_le(ffiBytes, 44u, ffi->dwFileDateMS);
    write_u32_le(ffiBytes, 48u, ffi->dwFileDateLS);
    vw_write_bytes(&w, ffiBytes, VS_FIXEDFILEINFO_SIZE);

    if (companyName != NULL || fileDescription != NULL || fileVersion != NULL ||
        productName != NULL || productVersion != NULL || originalFilename != NULL) {
        char langCp[9];
        VerFormatLangCodePageA(langId, codePage, langCp, 9u);
        DWORD sfi = vw_begin_block(&w, "StringFileInfo", NULL, 0u, 1u);
        DWORD tbl = vw_begin_block(&w, langCp, NULL, 0u, 1u);
        vw_write_string_entry(&w, "CompanyName", companyName);
        vw_write_string_entry(&w, "FileDescription", fileDescription);
        vw_write_string_entry(&w, "FileVersion", fileVersion);
        vw_write_string_entry(&w, "OriginalFilename", originalFilename);
        vw_write_string_entry(&w, "ProductName", productName);
        vw_write_string_entry(&w, "ProductVersion", productVersion);
        vw_end_block(&w, tbl);
        vw_end_block(&w, sfi);
    }

    DWORD vfi = vw_begin_block(&w, "VarFileInfo", NULL, 0u, 1u);
    DWORD tr  = vw_begin_block(&w, "Translation", NULL, 4u, 0u);
    vw_write_u16(&w, langId);
    vw_write_u16(&w, codePage);
    vw_end_block(&w, tr);
    vw_end_block(&w, vfi);

    vw_end_block(&w, root);
    if (w.overflow) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return w.len;
}

/* ---- VerLanguageNameA / VerLanguageNameW ---- */

typedef struct {
    WORD langId;
    const char *name;
} VER_LANG_ENTRY;

static const VER_LANG_ENTRY g_lang_table[] = {
    { 0x0000u, "Language Neutral" },
    { 0x007Fu, "Invariant Language (Invariant Country)" },
    { 0x0400u, "Process Default Language" },
    { 0x0800u, "System Default Language" },
    { 0x0401u, "Arabic (Saudi Arabia)" },
    { 0x0801u, "Arabic (Iraq)" },
    { 0x0C01u, "Arabic (Egypt)" },
    { 0x0402u, "Bulgarian (Bulgaria)" },
    { 0x0403u, "Catalan (Catalan)" },
    { 0x0404u, "Chinese (Traditional, Taiwan)" },
    { 0x0804u, "Chinese (Simplified, PRC)" },
    { 0x0C04u, "Chinese (Traditional, Hong Kong S.A.R.)" },
    { 0x1004u, "Chinese (Simplified, Singapore)" },
    { 0x1404u, "Chinese (Traditional, Macao S.A.R.)" },
    { 0x0405u, "Czech (Czech Republic)" },
    { 0x0406u, "Danish (Denmark)" },
    { 0x0407u, "German (Germany)" },
    { 0x0807u, "German (Switzerland)" },
    { 0x0C07u, "German (Austria)" },
    { 0x1007u, "German (Luxembourg)" },
    { 0x0408u, "Greek (Greece)" },
    { 0x0409u, "English (United States)" },
    { 0x0809u, "English (United Kingdom)" },
    { 0x0C09u, "English (Australia)" },
    { 0x1009u, "English (Canada)" },
    { 0x1409u, "English (New Zealand)" },
    { 0x1809u, "English (Ireland)" },
    { 0x1C09u, "English (South Africa)" },
    { 0x040Au, "Spanish (Spain)" },
    { 0x080Au, "Spanish (Mexico)" },
    { 0x0C0Au, "Spanish (Spain, International Sort)" },
    { 0x100Au, "Spanish (Guatemala)" },
    { 0x2C0Au, "Spanish (Argentina)" },
    { 0x040Bu, "Finnish (Finland)" },
    { 0x040Cu, "French (France)" },
    { 0x080Cu, "French (Belgium)" },
    { 0x0C0Cu, "French (Canada)" },
    { 0x100Cu, "French (Switzerland)" },
    { 0x040Du, "Hebrew (Israel)" },
    { 0x040Eu, "Hungarian (Hungary)" },
    { 0x040Fu, "Icelandic (Iceland)" },
    { 0x0410u, "Italian (Italy)" },
    { 0x0810u, "Italian (Switzerland)" },
    { 0x0411u, "Japanese (Japan)" },
    { 0x0412u, "Korean (Korea)" },
    { 0x0413u, "Dutch (Netherlands)" },
    { 0x0813u, "Dutch (Belgium)" },
    { 0x0414u, "Norwegian (Bokmal, Norway)" },
    { 0x0814u, "Norwegian (Nynorsk, Norway)" },
    { 0x0415u, "Polish (Poland)" },
    { 0x0416u, "Portuguese (Brazil)" },
    { 0x0816u, "Portuguese (Portugal)" },
    { 0x0418u, "Romanian (Romania)" },
    { 0x0419u, "Russian (Russia)" },
    { 0x041Au, "Croatian (Croatia)" },
    { 0x041Bu, "Slovak (Slovakia)" },
    { 0x041Du, "Swedish (Sweden)" },
    { 0x081Du, "Swedish (Finland)" },
    { 0x041Eu, "Thai (Thailand)" },
    { 0x041Fu, "Turkish (Turkey)" },
    { 0x0421u, "Indonesian (Indonesia)" },
    { 0x0422u, "Ukrainian (Ukraine)" },
    { 0x0424u, "Slovenian (Slovenia)" },
    { 0x0425u, "Estonian (Estonia)" },
    { 0x0426u, "Latvian (Latvia)" },
    { 0x0427u, "Lithuanian (Lithuania)" },
    { 0x0429u, "Persian (Iran)" },
    { 0x042Au, "Vietnamese (Vietnam)" },
    { 0x0439u, "Hindi (India)" },
};

static const char *lookup_lang_name(DWORD wLang) {
    WORD lid = (WORD)(wLang & 0xFFFFu);
    DWORD count = (DWORD)(sizeof(g_lang_table) / sizeof(g_lang_table[0]));
    for (DWORD i = 0u; i < count; i++) {
        if (g_lang_table[i].langId == lid) {
            return g_lang_table[i].name;
        }
    }
    /* Primary language fallback (SUBLANG_DEFAULT = 0x01 << 10 = 0x0400). */
    WORD primary = (WORD)(lid & 0x03FFu);
    if (primary != 0u) {
        WORD defId = (WORD)(primary | 0x0400u);
        for (DWORD i = 0u; i < count; i++) {
            if (g_lang_table[i].langId == defId) {
                return g_lang_table[i].name;
            }
        }
        for (DWORD i = 0u; i < count; i++) {
            if ((g_lang_table[i].langId & 0x03FFu) == primary) {
                return g_lang_table[i].name;
            }
        }
    }
    return "Language Neutral";
}

WASM_EXPORT DWORD VerLanguageNameA(DWORD wLang, LPSTR szLang, DWORD cchLang) {
    if (szLang == NULL || cchLang == 0u) {
        return 0u;
    }
    const char *name = lookup_lang_name(wLang);
    DWORD len = v_strlen_a((const BYTE *)name, 1024u);
    DWORD copy = (len < cchLang) ? len : (cchLang - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        szLang[i] = name[i];
    }
    szLang[copy] = '\0';
    return copy;
}

WASM_EXPORT DWORD VerLanguageNameW(DWORD wLang, LPWSTR szLang, DWORD cchLang) {
    if (szLang == NULL || cchLang == 0u) {
        return 0u;
    }
    const char *name = lookup_lang_name(wLang);
    DWORD len = v_strlen_a((const BYTE *)name, 1024u);
    DWORD copy = (len < cchLang) ? len : (cchLang - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        szLang[i] = (WCHAR)(BYTE)name[i];
    }
    szLang[copy] = 0u;
    return copy;
}

/* ---- VerFindFile / VerInstallFile path and flag helpers ---- */

static BOOL is_slash_a(BYTE c) {
    return (c == (BYTE)'\\' || c == (BYTE)'/') ? TRUE : FALSE;
}

static BOOL is_slash_w(WORD c) {
    return (c == (WORD)'\\' || c == (WORD)'/') ? TRUE : FALSE;
}

WASM_EXPORT DWORD VerNormalizeDirA(LPCSTR inDir, LPSTR outDir, DWORD outCap) {
    if (inDir == NULL || outDir == NULL || outCap == 0u) {
        return 0u;
    }
    DWORD len = v_strlen_a((const BYTE *)inDir, 1024u);
    while (len > 3u && is_slash_a((BYTE)inDir[len - 1u])) {
        len--;
    }
    if (len == 2u && is_slash_a((BYTE)inDir[1])) {
        /* preserve single root slash */
        len = 2u;
    }
    DWORD copy = (len < outCap) ? len : (outCap - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        BYTE c = (BYTE)inDir[i];
        outDir[i] = (c == (BYTE)'/') ? '\\' : (char)c;
    }
    outDir[copy] = '\0';
    return copy;
}

WASM_EXPORT DWORD VerNormalizeDirW(LPCWSTR inDir, LPWSTR outDir, DWORD outCap) {
    if (inDir == NULL || outDir == NULL || outCap == 0u) {
        return 0u;
    }
    DWORD len = v_strlen_w(inDir, 1024u);
    while (len > 3u && is_slash_w(inDir[len - 1u])) {
        len--;
    }
    DWORD copy = (len < outCap) ? len : (outCap - 1u);
    for (DWORD i = 0u; i < copy; i++) {
        WORD c = inDir[i];
        outDir[i] = (c == (WORD)'/') ? (WCHAR)'\\' : c;
    }
    outDir[copy] = 0u;
    return copy;
}

WASM_EXPORT DWORD VerJoinPathA(LPCSTR dir, LPCSTR file,
                               LPSTR out, DWORD outCap) {
    if (out == NULL || outCap == 0u) return 0u;
    DWORD dLen = v_strlen_a((const BYTE *)dir, 1024u);
    DWORD fLen = v_strlen_a((const BYTE *)file, 1024u);
    BOOL needSlash = FALSE;
    if (dLen > 0u) {
        BYTE last = (BYTE)dir[dLen - 1u];
        if (!is_slash_a(last) && last != (BYTE)':') {
            needSlash = TRUE;
        }
    }
    DWORD total = dLen + (needSlash ? 1u : 0u) + fLen;
    DWORD pos = 0u;
    for (DWORD i = 0u; i < dLen && pos + 1u < outCap; i++) {
        BYTE c = (BYTE)dir[i];
        out[pos++] = (c == (BYTE)'/') ? '\\' : (char)c;
    }
    if (needSlash && pos + 1u < outCap) {
        out[pos++] = '\\';
    }
    for (DWORD i = 0u; i < fLen && pos + 1u < outCap; i++) {
        BYTE c = (BYTE)file[i];
        out[pos++] = (c == (BYTE)'/') ? '\\' : (char)c;
    }
    out[pos] = '\0';
    g_last_error = (total < outCap) ? ERROR_SUCCESS : ERROR_INSUFFICIENT_BUFFER;
    return total;
}

WASM_EXPORT DWORD VerJoinPathW(LPCWSTR dir, LPCWSTR file,
                               LPWSTR out, DWORD outCap) {
    if (out == NULL || outCap == 0u) return 0u;
    DWORD dLen = v_strlen_w(dir, 1024u);
    DWORD fLen = v_strlen_w(file, 1024u);
    BOOL needSlash = FALSE;
    if (dLen > 0u) {
        WORD last = dir[dLen - 1u];
        if (!is_slash_w(last) && last != (WORD)':') {
            needSlash = TRUE;
        }
    }
    DWORD total = dLen + (needSlash ? 1u : 0u) + fLen;
    DWORD pos = 0u;
    for (DWORD i = 0u; i < dLen && pos + 1u < outCap; i++) {
        WORD c = dir[i];
        out[pos++] = (c == (WORD)'/') ? (WCHAR)'\\' : c;
    }
    if (needSlash && pos + 1u < outCap) {
        out[pos++] = (WCHAR)'\\';
    }
    for (DWORD i = 0u; i < fLen && pos + 1u < outCap; i++) {
        WORD c = file[i];
        out[pos++] = (c == (WORD)'/') ? (WCHAR)'\\' : c;
    }
    out[pos] = 0u;
    g_last_error = (total < outCap) ? ERROR_SUCCESS : ERROR_INSUFFICIENT_BUFFER;
    return total;
}

WASM_EXPORT BOOL VerIsPathEqualA(LPCSTR a, LPCSTR b) {
    char na[512];
    char nb[512];
    DWORD la = VerNormalizeDirA(a, na, 512u);
    DWORD lb = VerNormalizeDirA(b, nb, 512u);
    if (la != lb) return FALSE;
    for (DWORD i = 0u; i < la; i++) {
        if (v_tolower_ascii((BYTE)na[i]) != v_tolower_ascii((BYTE)nb[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL VerIsPathEqualW(LPCWSTR a, LPCWSTR b) {
    WCHAR na[512];
    WCHAR nb[512];
    DWORD la = VerNormalizeDirW(a, na, 512u);
    DWORD lb = VerNormalizeDirW(b, nb, 512u);
    return w_ieq(na, la, nb, lb);
}

WASM_EXPORT DWORD VerFindFilePickDestW(DWORD uFlags, LPCWSTR winDir,
                                       LPCWSTR sysDir, LPCWSTR appDir,
                                       LPWSTR outDest, DWORD outCap) {
    if (outDest == NULL || outCap == 0u) return 0u;
    LPCWSTR chosen = appDir;
    if ((uFlags & VFFF_ISSHAREDFILE) != 0u) {
        WCHAR nw[512];
        WCHAR ns[512];
        DWORD lw = VerNormalizeDirW(winDir, nw, 512u);
        DWORD ls = VerNormalizeDirW(sysDir, ns, 512u);
        BOOL insideWin = FALSE;
        if (lw > 0u && ls > lw && ns[lw] == (WCHAR)'\\') {
            insideWin = w_ieq(nw, lw, ns, lw);
        }
        chosen = insideWin ? sysDir : winDir;
    }
    return VerNormalizeDirW(chosen, outDest, outCap);
}

WASM_EXPORT DWORD VerFindFilePickDestA(DWORD uFlags, LPCSTR winDir,
                                       LPCSTR sysDir, LPCSTR appDir,
                                       LPSTR outDest, DWORD outCap) {
    if (outDest == NULL || outCap == 0u) return 0u;
    LPCSTR chosen = appDir;
    if ((uFlags & VFFF_ISSHAREDFILE) != 0u) {
        char nw[512];
        char ns[512];
        DWORD lw = VerNormalizeDirA(winDir, nw, 512u);
        DWORD ls = VerNormalizeDirA(sysDir, ns, 512u);
        BOOL insideWin = FALSE;
        if (lw > 0u && ls > lw && ns[lw] == '\\') {
            insideWin = TRUE;
            for (DWORD i = 0u; i < lw; i++) {
                if (v_tolower_ascii((BYTE)nw[i]) != v_tolower_ascii((BYTE)ns[i])) {
                    insideWin = FALSE;
                    break;
                }
            }
        }
        chosen = insideWin ? sysDir : winDir;
    }
    return VerNormalizeDirA(chosen, outDest, outCap);
}

WASM_EXPORT DWORD VerFindFileEvalFlags(DWORD uFlags, BOOL curEqualsDest,
                                       BOOL fileInUse, BOOL curBufOk,
                                       BOOL destBufOk) {
    (void)uFlags;
    DWORD r = 0u;
    if (!curBufOk || !destBufOk) r |= VFF_BUFFTOOSMALL;
    if (!curEqualsDest)          r |= VFF_CURNEDEST;
    if (fileInUse)               r |= VFF_FILEINUSE;
    return r;
}

WASM_EXPORT DWORD VerInstallFileEvalFlags(DWORD uFlags, BOOL dstExists,
                                          DWORD srcVerMS, DWORD srcVerLS,
                                          DWORD dstVerMS, DWORD dstVerLS,
                                          DWORD srcType, DWORD srcSubtype,
                                          DWORD dstType, DWORD dstSubtype,
                                          WORD srcLang, WORD dstLang,
                                          WORD srcCp, WORD dstCp) {
    DWORD r = 0u;
    if (!dstExists) {
        return 0u;
    }
    if ((uFlags & VIFF_FORCEINSTALL) != 0u) {
        return 0u;
    }
    INT cmp = VerCompareFileVersions(srcVerMS, srcVerLS, dstVerMS, dstVerLS);
    if (cmp < 0) {
        r |= (VIF_MISMATCH | VIF_SRCOLD);
    }
    if (srcType != dstType || srcSubtype != dstSubtype) {
        r |= (VIF_MISMATCH | VIF_DIFFTYPE);
    }
    if (srcLang != dstLang) {
        r |= (VIF_MISMATCH | VIF_DIFFLANG);
    }
    if (srcCp != dstCp) {
        r |= (VIF_MISMATCH | VIF_DIFFCODEPG);
    }
    return r;
}

WASM_EXPORT BOOL VerIsCompressedExtA(LPCSTR filename) {
    DWORD len = v_strlen_a((const BYTE *)filename, 1024u);
    return (len > 0u && filename[len - 1u] == '_') ? TRUE : FALSE;
}

WASM_EXPORT BOOL VerIsCompressedExtW(LPCWSTR filename) {
    DWORD len = v_strlen_w(filename, 1024u);
    return (len > 0u && filename[len - 1u] == (WCHAR)'_') ? TRUE : FALSE;
}

/* Keep unused helper check clean under -Wall -Wextra -Werror */
WASM_EXPORT BOOL VerAsciiIEqW(LPCWSTR a, LPCSTR b) {
    if (a == NULL || b == NULL) return FALSE;
    return ascii_ieq_w(a, v_strlen_w(a, 1024u), b);
}
