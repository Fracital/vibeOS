/*
 * NT 5.1 (Windows XP) shlwapi.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/shlwapi/strings.c:
 *       ChrCmpIA, ChrCmpIW, StrCpyW, StrCpyNXA, StrCpyNXW, StrCpyNW,
 *       StrCatW, StrNCatA, StrNCatW, StrCatBuffA, StrCatBuffW,
 *       StrChrA, StrChrW, StrChrNW, StrChrIA, StrChrIW, StrChrNIW,
 *       StrRChrA, StrRChrW, StrRChrIA, StrRChrIW,
 *       StrPBrkA, StrPBrkW, StrSpnA, StrSpnW, StrCSpnA, StrCSpnW,
 *       StrCSpnIA, StrCSpnIW, StrCmpW, StrCmpIW, StrCmpNA, StrCmpNW,
 *       StrCmpNIA, StrCmpNIW, StrIsIntlEqualA, StrIsIntlEqualW,
 *       StrCmpLogicalW, StrStrA, StrStrW, StrStrNW, StrStrIA, StrStrIW,
 *       StrStrNIW, StrRStrIA, StrRStrIW,
 *       StrToIntA, StrToIntW, StrToIntExA, StrToIntExW,
 *       StrToInt64ExA, StrToInt64ExW, StrTrimA, StrTrimW,
 *       StrFormatByteSizeA, StrFormatByteSize64A, StrFormatByteSizeW,
 *       StrFormatKBSizeA, StrFormatKBSizeW
 *   - shell/shlwapi/path.c:
 *       PathGetCharTypeA, PathGetCharTypeW, PathGetDriveNumberA,
 *       PathGetDriveNumberW, PathBuildRootA, PathBuildRootW,
 *       PathIsRootA, PathIsRootW, PathIsUNCA, PathIsUNCW,
 *       PathIsUNCServerA, PathIsUNCServerW, PathIsUNCServerShareA,
 *       PathIsUNCServerShareW, PathIsRelativeA, PathIsRelativeW,
 *       PathIsFileSpecA, PathIsFileSpecW, PathIsLFNFileSpecA,
 *       PathIsLFNFileSpecW, PathIsSameRootA, PathIsSameRootW,
 *       PathIsPrefixA, PathIsPrefixW, PathIsURLA, PathIsURLW,
 *       PathAddBackslashA, PathAddBackslashW, PathRemoveBackslashA,
 *       PathRemoveBackslashW, PathFindFileNameA, PathFindFileNameW,
 *       PathFindExtensionA, PathFindExtensionW, PathFindNextComponentA,
 *       PathFindNextComponentW, PathSkipRootA, PathSkipRootW,
 *       PathStripPathA, PathStripPathW, PathStripToRootA,
 *       PathStripToRootW, PathAddExtensionA, PathAddExtensionW,
 *       PathRemoveExtensionA, PathRemoveExtensionW, PathRenameExtensionA,
 *       PathRenameExtensionW, PathRemoveFileSpecA, PathRemoveFileSpecW,
 *       PathRemoveBlanksA, PathRemoveBlanksW, PathGetArgsA, PathGetArgsW,
 *       PathRemoveArgsA, PathRemoveArgsW, PathQuoteSpacesA,
 *       PathQuoteSpacesW, PathUnquoteSpacesA, PathUnquoteSpacesW,
 *       PathCommonPrefixA, PathCommonPrefixW, PathCanonicalizeA,
 *       PathCanonicalizeW, PathCombineA, PathCombineW, PathAppendA,
 *       PathAppendW, PathMatchSpecA, PathMatchSpecW
 *   - shell/shlwapi/urlpars.cpp:
 *       HashData, UrlHashA, UrlHashW, UrlIsA, UrlIsW, UrlIsOpaqueA,
 *       UrlIsOpaqueW, UrlIsNoHistoryA, UrlIsNoHistoryW, UrlGetLocationA,
 *       UrlGetLocationW, UrlCompareA, UrlCompareW, UrlEscapeA,
 *       UrlEscapeW, UrlUnescapeA, UrlUnescapeW
 *   - shell/shlwapi/color.c:
 *       ColorRGBToHLS, ColorHLSToRGB, ColorAdjustLuma
 *
 * Export names verified against shell/shlwapi/shlwapi.src.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / Shlwapi base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t DWORD;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef int32_t  HRESULT;
typedef DWORD    COLORREF;

typedef CHAR *        LPSTR;
typedef const CHAR *  LPCSTR;
typedef WCHAR *       LPWSTR;
typedef const WCHAR * LPCWSTR;
typedef BYTE *        LPBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define S_OK         ((HRESULT)0x00000000)
#define E_INVALIDARG ((HRESULT)0x80070057)
#define E_POINTER    ((HRESULT)0x80004003)

#define MAX_PATH 260u

/* StrToIntEx flags */
#define STIF_DEFAULT     0x00000000u
#define STIF_SUPPORT_HEX 0x00000001u

/* PathGetCharType flags */
#define GCT_INVALID   0x0000u
#define GCT_LFNCHAR   0x0001u
#define GCT_SHORTCHAR 0x0002u
#define GCT_WILD      0x0004u
#define GCT_SEPARATOR 0x0008u

/* URLIS enum values (shlwapi.h) */
#define URLIS_URL       0
#define URLIS_OPAQUE    1
#define URLIS_NOHISTORY 2
#define URLIS_FILEURL   3
#define URLIS_APPLIABLE 4
#define URLIS_DIRECTORY 5
#define URLIS_HASQUERY  6

/* UrlEscape flags (shlwapi.h) */
#define URL_UNESCAPE_INPLACE  0x00100000u
#define URL_ESCAPE_SPACES_ONLY 0x04000000u
#define URL_ESCAPE_PERCENT    0x00001000u
#define URL_ESCAPE_SEGMENT_ONLY 0x00002000u

/* Color macros (color.c) */
#define COLOR_RANGE    240
#define COLOR_HLSMAX   COLOR_RANGE
#define COLOR_RGBMAX   255
#define COLOR_UNDEF    (COLOR_HLSMAX * 2 / 3)
#define RGB_VAL(r,g,b) ((COLORREF)(((BYTE)(r)) | ((WORD)((BYTE)(g)) << 8) | (((DWORD)(BYTE)(b)) << 16)))
#define GET_R(c)       ((int)((c) & 0xFFu))
#define GET_G(c)       ((int)(((c) >> 8) & 0xFFu))
#define GET_B(c)       ((int)(((c) >> 16) & 0xFFu))

/* ---- Internal ASCII / Latin-1 helpers ---- */

static uint32_t shlw_strlen_a(LPCSTR s)
{
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static uint32_t shlw_strlen_w(LPCWSTR s)
{
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static BYTE shlw_tolower_a(BYTE c)
{
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + ('a' - 'A'));
    if (c >= 0xC0u && c <= 0xDEu && c != 0xD7u) return (BYTE)(c + 0x20u);
    return c;
}

static BYTE shlw_toupper_a(BYTE c)
{
    if (c >= 'a' && c <= 'z') return (BYTE)(c - ('a' - 'A'));
    if (c >= 0xE0u && c <= 0xFEu && c != 0xF7u) return (BYTE)(c - 0x20u);
    return c;
}

static WCHAR shlw_tolower_w(WCHAR c)
{
    if (c >= L'A' && c <= L'Z') return (WCHAR)(c + (L'a' - L'A'));
    if (c >= 0xC0u && c <= 0xDEu && c != 0xD7u) return (WCHAR)(c + 0x20u);
    return c;
}

static WCHAR shlw_toupper_w(WCHAR c)
{
    if (c >= L'a' && c <= L'z') return (WCHAR)(c - (L'a' - L'A'));
    if (c >= 0xE0u && c <= 0xFEu && c != 0xF7u) return (WCHAR)(c - 0x20u);
    return c;
}

static BOOL shlw_is_alpha_a(BYTE c)
{
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

static BOOL shlw_is_alpha_w(WCHAR c)
{
    return (c >= L'A' && c <= L'Z') || (c >= L'a' && c <= L'z');
}

static BOOL shlw_is_digit_a(BYTE c)
{
    return c >= '0' && c <= '9';
}

static BOOL shlw_is_digit_w(WCHAR c)
{
    return c >= L'0' && c <= L'9';
}

static BOOL shlw_is_alnum_a(BYTE c)
{
    return shlw_is_alpha_a(c) || shlw_is_digit_a(c);
}

static BOOL shlw_is_alnum_w(WCHAR c)
{
    return shlw_is_alpha_w(c) || shlw_is_digit_w(c);
}

static int shlw_hexval_w(WCHAR c)
{
    if (c >= L'0' && c <= L'9') return (int)(c - L'0');
    if (c >= L'a' && c <= L'f') return (int)(c - L'a' + 10);
    if (c >= L'A' && c <= L'F') return (int)(c - L'A' + 10);
    return -1;
}

static int shlw_hexval_a(BYTE c)
{
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    return -1;
}

/* ============================================================================
 * 1. String routines (shell/shlwapi/strings.c)
 * ============================================================================ */

WASM_EXPORT BOOL ChrCmpIA(WORD w1, WORD wMatch)
{
    BYTE c1 = shlw_tolower_a((BYTE)(w1 & 0xFFu));
    BYTE c2 = shlw_tolower_a((BYTE)(wMatch & 0xFFu));
    return (c1 != c2) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ChrCmpIW(WCHAR w1, WCHAR wMatch)
{
    return (shlw_tolower_w(w1) != shlw_tolower_w(wMatch)) ? TRUE : FALSE;
}

WASM_EXPORT LPWSTR StrCpyW(LPWSTR pszDst, LPCWSTR pszSrc)
{
    LPWSTR p = pszDst;
    if (!pszDst || !pszSrc) return pszDst;
    while ((*p++ = *pszSrc++) != 0) {
    }
    return pszDst;
}

WASM_EXPORT LPSTR StrCpyNXA(LPSTR pszDst, LPCSTR pszSrc, int cchMax)
{
    if (!pszDst) return NULL;
    if (cchMax > 0) {
        if (pszSrc) {
            while (--cchMax > 0 && (*pszDst = *pszSrc) != 0) {
                pszDst++;
                pszSrc++;
            }
        }
        *pszDst = 0;
    }
    return pszDst;
}

WASM_EXPORT LPWSTR StrCpyNXW(LPWSTR pszDst, LPCWSTR pszSrc, int cchMax)
{
    if (!pszDst) return NULL;
    if (cchMax > 0) {
        if (pszSrc) {
            while (--cchMax > 0 && (*pszDst = *pszSrc) != 0) {
                pszDst++;
                pszSrc++;
            }
        }
        *pszDst = 0;
    }
    return pszDst;
}

WASM_EXPORT LPWSTR StrCpyNW(LPWSTR pszDst, LPCWSTR pszSrc, int cchMax)
{
    StrCpyNXW(pszDst, pszSrc, cchMax);
    return pszDst;
}

WASM_EXPORT LPWSTR StrCatW(LPWSTR pszDst, LPCWSTR pszSrc)
{
    LPWSTR p = pszDst;
    if (!pszDst || !pszSrc) return pszDst;
    while (*p) p++;
    while ((*p++ = *pszSrc++) != 0) {
    }
    return pszDst;
}

WASM_EXPORT LPSTR StrCatBuffA(LPSTR pszDest, LPCSTR pszSrc, int cchDestBuffSize)
{
    if (!pszDest || !pszSrc || cchDestBuffSize <= 0) return pszDest;
    LPSTR p = pszDest;
    int left = cchDestBuffSize;
    while (left > 0 && *p) {
        p++;
        left--;
    }
    if (left > 0) {
        StrCpyNXA(p, pszSrc, left);
    }
    return pszDest;
}

WASM_EXPORT LPWSTR StrCatBuffW(LPWSTR pszDest, LPCWSTR pszSrc, int cchDestBuffSize)
{
    if (!pszDest || !pszSrc || cchDestBuffSize <= 0) return pszDest;
    LPWSTR p = pszDest;
    int left = cchDestBuffSize;
    while (left > 0 && *p) {
        p++;
        left--;
    }
    if (left > 0) {
        StrCpyNXW(p, pszSrc, left);
    }
    return pszDest;
}

WASM_EXPORT LPSTR StrNCatA(LPSTR front, LPCSTR back, int cchMax)
{
    if (!front || !back || cchMax <= 0) return front;
    LPSTR p = front;
    while (*p) p++;
    while (--cchMax > 0 && (*p = *back) != 0) {
        p++;
        back++;
    }
    *p = 0;
    return front;
}

WASM_EXPORT LPWSTR StrNCatW(LPWSTR front, LPCWSTR back, int cchMax)
{
    if (!front || !back || cchMax <= 0) return front;
    LPWSTR p = front;
    while (*p) p++;
    while (--cchMax > 0 && (*p = *back) != 0) {
        p++;
        back++;
    }
    *p = 0;
    return front;
}

WASM_EXPORT LPSTR StrChrA(LPCSTR lpStart, WORD wMatch)
{
    BYTE match = (BYTE)(wMatch & 0xFFu);
    if (!lpStart) return NULL;
    for (; *lpStart; lpStart++) {
        if ((BYTE)*lpStart == match) return (LPSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrW(LPCWSTR lpStart, WCHAR wMatch)
{
    if (!lpStart) return NULL;
    for (; *lpStart; lpStart++) {
        if (*lpStart == wMatch) return (LPWSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrNW(LPCWSTR lpStart, WCHAR wMatch, UINT cchMax)
{
    if (!lpStart) return NULL;
    for (; cchMax > 0 && *lpStart; lpStart++, cchMax--) {
        if (*lpStart == wMatch) return (LPWSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPSTR StrChrIA(LPCSTR lpStart, WORD wMatch)
{
    if (!lpStart) return NULL;
    for (; *lpStart; lpStart++) {
        if (!ChrCmpIA((WORD)(BYTE)*lpStart, wMatch)) return (LPSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrIW(LPCWSTR lpStart, WCHAR wMatch)
{
    if (!lpStart) return NULL;
    for (; *lpStart; lpStart++) {
        if (!ChrCmpIW(*lpStart, wMatch)) return (LPWSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrChrNIW(LPCWSTR lpStart, WCHAR wMatch, UINT cchMax)
{
    if (!lpStart) return NULL;
    for (; cchMax > 0 && *lpStart; lpStart++, cchMax--) {
        if (!ChrCmpIW(*lpStart, wMatch)) return (LPWSTR)lpStart;
    }
    return NULL;
}

WASM_EXPORT LPSTR StrRChrA(LPCSTR lpStart, LPCSTR lpEnd, WORD wMatch)
{
    LPCSTR lpFound = NULL;
    BYTE match = (BYTE)(wMatch & 0xFFu);
    if (!lpStart) return NULL;
    if (!lpEnd) lpEnd = lpStart + shlw_strlen_a(lpStart);
    for (; lpStart < lpEnd && *lpStart; lpStart++) {
        if ((BYTE)*lpStart == match) lpFound = lpStart;
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRChrW(LPCWSTR lpStart, LPCWSTR lpEnd, WCHAR wMatch)
{
    LPCWSTR lpFound = NULL;
    if (!lpStart) return NULL;
    if (!lpEnd) lpEnd = lpStart + shlw_strlen_w(lpStart);
    for (; lpStart < lpEnd && *lpStart; lpStart++) {
        if (*lpStart == wMatch) lpFound = lpStart;
    }
    return (LPWSTR)lpFound;
}

WASM_EXPORT LPSTR StrRChrIA(LPCSTR lpStart, LPCSTR lpEnd, WORD wMatch)
{
    LPCSTR lpFound = NULL;
    if (!lpStart) return NULL;
    if (!lpEnd) lpEnd = lpStart + shlw_strlen_a(lpStart);
    for (; lpStart < lpEnd && *lpStart; lpStart++) {
        if (!ChrCmpIA((WORD)(BYTE)*lpStart, wMatch)) lpFound = lpStart;
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRChrIW(LPCWSTR lpStart, LPCWSTR lpEnd, WCHAR wMatch)
{
    LPCWSTR lpFound = NULL;
    if (!lpStart) return NULL;
    if (!lpEnd) lpEnd = lpStart + shlw_strlen_w(lpStart);
    for (; lpStart < lpEnd && *lpStart; lpStart++) {
        if (!ChrCmpIW(*lpStart, wMatch)) lpFound = lpStart;
    }
    return (LPWSTR)lpFound;
}

WASM_EXPORT LPSTR StrPBrkA(LPCSTR psz, LPCSTR pszSet)
{
    if (!psz || !pszSet) return NULL;
    for (; *psz; psz++) {
        for (LPCSTR s = pszSet; *s; s++) {
            if (*psz == *s) return (LPSTR)psz;
        }
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrPBrkW(LPCWSTR psz, LPCWSTR pszSet)
{
    if (!psz || !pszSet) return NULL;
    for (; *psz; psz++) {
        for (LPCWSTR s = pszSet; *s; s++) {
            if (*psz == *s) return (LPWSTR)psz;
        }
    }
    return NULL;
}

WASM_EXPORT int StrSpnA(LPCSTR psz, LPCSTR pszSet)
{
    if (!psz || !pszSet) return 0;
    LPCSTR p = psz;
    for (; *p; p++) {
        BOOL found = FALSE;
        for (LPCSTR s = pszSet; *s; s++) {
            if (*p == *s) {
                found = TRUE;
                break;
            }
        }
        if (!found) break;
    }
    return (int)(p - psz);
}

WASM_EXPORT int StrSpnW(LPCWSTR psz, LPCWSTR pszSet)
{
    if (!psz || !pszSet) return 0;
    LPCWSTR p = psz;
    for (; *p; p++) {
        BOOL found = FALSE;
        for (LPCWSTR s = pszSet; *s; s++) {
            if (*p == *s) {
                found = TRUE;
                break;
            }
        }
        if (!found) break;
    }
    return (int)(p - psz);
}

WASM_EXPORT int StrCSpnA(LPCSTR lpStr, LPCSTR lpSet)
{
    if (!lpStr) return 0;
    LPCSTR p = lpStr;
    if (lpSet) {
        for (; *p; p++) {
            for (LPCSTR s = lpSet; *s; s++) {
                if (*p == *s) return (int)(p - lpStr);
            }
        }
    } else {
        while (*p) p++;
    }
    return (int)(p - lpStr);
}

WASM_EXPORT int StrCSpnW(LPCWSTR lpStr, LPCWSTR lpSet)
{
    if (!lpStr) return 0;
    LPCWSTR p = lpStr;
    if (lpSet) {
        for (; *p; p++) {
            for (LPCWSTR s = lpSet; *s; s++) {
                if (*p == *s) return (int)(p - lpStr);
            }
        }
    } else {
        while (*p) p++;
    }
    return (int)(p - lpStr);
}

WASM_EXPORT int StrCSpnIA(LPCSTR lpStr, LPCSTR lpSet)
{
    if (!lpStr) return 0;
    LPCSTR p = lpStr;
    if (lpSet) {
        for (; *p; p++) {
            for (LPCSTR s = lpSet; *s; s++) {
                if (!ChrCmpIA((WORD)(BYTE)*p, (WORD)(BYTE)*s)) return (int)(p - lpStr);
            }
        }
    } else {
        while (*p) p++;
    }
    return (int)(p - lpStr);
}

WASM_EXPORT int StrCSpnIW(LPCWSTR lpStr, LPCWSTR lpSet)
{
    if (!lpStr) return 0;
    LPCWSTR p = lpStr;
    if (lpSet) {
        for (; *p; p++) {
            for (LPCWSTR s = lpSet; *s; s++) {
                if (!ChrCmpIW(*p, *s)) return (int)(p - lpStr);
            }
        }
    } else {
        while (*p) p++;
    }
    return (int)(p - lpStr);
}

WASM_EXPORT int StrCmpW(LPCWSTR pwsz1, LPCWSTR pwsz2)
{
    if (!pwsz1 && !pwsz2) return 0;
    if (!pwsz1) return -1;
    if (!pwsz2) return 1;
    while (*pwsz1 && *pwsz1 == *pwsz2) {
        pwsz1++;
        pwsz2++;
    }
    if (*pwsz1 < *pwsz2) return -1;
    if (*pwsz1 > *pwsz2) return 1;
    return 0;
}

WASM_EXPORT int StrCmpIW(LPCWSTR pwsz1, LPCWSTR pwsz2)
{
    if (!pwsz1 && !pwsz2) return 0;
    if (!pwsz1) return -1;
    if (!pwsz2) return 1;
    while (*pwsz1 && shlw_tolower_w(*pwsz1) == shlw_tolower_w(*pwsz2)) {
        pwsz1++;
        pwsz2++;
    }
    WCHAR c1 = shlw_tolower_w(*pwsz1);
    WCHAR c2 = shlw_tolower_w(*pwsz2);
    if (c1 < c2) return -1;
    if (c1 > c2) return 1;
    return 0;
}

WASM_EXPORT int StrCmpNA(LPCSTR lpStr1, LPCSTR lpStr2, int nChar)
{
    if (nChar <= 0) return 0;
    if (!lpStr1 && !lpStr2) return 0;
    if (!lpStr1) return -1;
    if (!lpStr2) return 1;
    for (int i = 0; i < nChar; i++) {
        BYTE c1 = (BYTE)lpStr1[i];
        BYTE c2 = (BYTE)lpStr2[i];
        if (c1 != c2) return (c1 < c2) ? -1 : 1;
        if (c1 == 0) return 0;
    }
    return 0;
}

WASM_EXPORT int StrCmpNW(LPCWSTR lpStr1, LPCWSTR lpStr2, int nChar)
{
    if (nChar <= 0) return 0;
    if (!lpStr1 && !lpStr2) return 0;
    if (!lpStr1) return -1;
    if (!lpStr2) return 1;
    for (int i = 0; i < nChar; i++) {
        WCHAR c1 = lpStr1[i];
        WCHAR c2 = lpStr2[i];
        if (c1 != c2) return (c1 < c2) ? -1 : 1;
        if (c1 == 0) return 0;
    }
    return 0;
}

WASM_EXPORT int StrCmpNIA(LPCSTR lpStr1, LPCSTR lpStr2, int nChar)
{
    if (nChar <= 0) return 0;
    if (!lpStr1 && !lpStr2) return 0;
    if (!lpStr1) return -1;
    if (!lpStr2) return 1;
    for (int i = 0; i < nChar; i++) {
        BYTE c1 = shlw_tolower_a((BYTE)lpStr1[i]);
        BYTE c2 = shlw_tolower_a((BYTE)lpStr2[i]);
        if (c1 != c2) return (c1 < c2) ? -1 : 1;
        if (c1 == 0) return 0;
    }
    return 0;
}

WASM_EXPORT int StrCmpNIW(LPCWSTR lpStr1, LPCWSTR lpStr2, int nChar)
{
    if (nChar <= 0) return 0;
    if (!lpStr1 && !lpStr2) return 0;
    if (!lpStr1) return -1;
    if (!lpStr2) return 1;
    for (int i = 0; i < nChar; i++) {
        WCHAR c1 = shlw_tolower_w(lpStr1[i]);
        WCHAR c2 = shlw_tolower_w(lpStr2[i]);
        if (c1 != c2) return (c1 < c2) ? -1 : 1;
        if (c1 == 0) return 0;
    }
    return 0;
}

WASM_EXPORT BOOL StrIsIntlEqualA(BOOL fCaseSens, LPCSTR lpString1, LPCSTR lpString2, int nChar)
{
    if (fCaseSens) return (StrCmpNA(lpString1, lpString2, nChar) == 0) ? TRUE : FALSE;
    return (StrCmpNIA(lpString1, lpString2, nChar) == 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL StrIsIntlEqualW(BOOL fCaseSens, LPCWSTR psz1, LPCWSTR psz2, int nChar)
{
    if (fCaseSens) return (StrCmpNW(psz1, psz2, nChar) == 0) ? TRUE : FALSE;
    return (StrCmpNIW(psz1, psz2, nChar) == 0) ? TRUE : FALSE;
}

/* Matches NT 5.1 strings.c StrCmpLogicalW (numerical chunk comparison). */
WASM_EXPORT int StrCmpLogicalW(LPCWSTR psz1, LPCWSTR psz2)
{
    int iRet = 0;
    int iCmpNum = 0;
    if (!psz1 && !psz2) return 0;
    if (!psz1) return -1;
    if (!psz2) return 1;

    while (iRet == 0 && (*psz1 || *psz2)) {
        int cch1 = 0;
        int cch2 = 0;
        BOOL fIsDigit1 = shlw_is_digit_w(*psz1);
        BOOL fIsDigit2 = shlw_is_digit_w(*psz2);

        if (fIsDigit1 ^ fIsDigit2) {
            iRet = StrCmpIW(psz1, psz2);
        } else if (fIsDigit1 && fIsDigit2) {
            int cchZero1 = 0;
            int cchZero2 = 0;
            while (*psz1 == L'0') {
                psz1++;
                cchZero1++;
            }
            while (*psz2 == L'0') {
                psz2++;
                cchZero2++;
            }
            while (shlw_is_digit_w(psz1[cch1])) cch1++;
            while (shlw_is_digit_w(psz2[cch2])) cch2++;

            if (cch1 != cch2) {
                iRet = (cch1 > cch2) ? 1 : -1;
            } else {
                iRet = StrCmpNIW(psz1, psz2, cch1);
                if (iRet == 0 && iCmpNum == 0 && cchZero1 != cchZero2) {
                    iCmpNum = (cchZero2 > cchZero1) ? 1 : -1;
                }
            }
        } else {
            while (psz1[cch1] && !shlw_is_digit_w(psz1[cch1])) cch1++;
            while (psz2[cch2] && !shlw_is_digit_w(psz2[cch2])) cch2++;
            int minLen = (cch1 < cch2) ? cch1 : cch2;
            iRet = StrCmpNIW(psz1, psz2, minLen);
            if (iRet == 0 && cch1 != cch2) {
                iRet = (cch1 < cch2) ? -1 : 1;
            }
        }

        if (iRet == 0) {
            psz1 += cch1;
            psz2 += cch2;
        }
    }

    if (iRet == 0 && iCmpNum != 0) {
        return iCmpNum;
    }
    return iRet;
}

WASM_EXPORT LPSTR StrStrA(LPCSTR lpFirst, LPCSTR lpSrch)
{
    if (!lpFirst || !lpSrch) return NULL;
    if (!*lpSrch) return (LPSTR)lpFirst;
    UINT uLen = shlw_strlen_a(lpSrch);
    BYTE wMatch = (BYTE)*lpSrch;
    while ((lpFirst = StrChrA(lpFirst, wMatch)) != NULL) {
        if (!StrCmpNA(lpFirst, lpSrch, (int)uLen)) return (LPSTR)lpFirst;
        lpFirst++;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrW(LPCWSTR lpFirst, LPCWSTR lpSrch)
{
    if (!lpFirst || !lpSrch) return NULL;
    if (!*lpSrch) return (LPWSTR)lpFirst;
    UINT uLen = shlw_strlen_w(lpSrch);
    WCHAR wMatch = *lpSrch;
    while ((lpFirst = StrChrW(lpFirst, wMatch)) != NULL) {
        if (!StrCmpNW(lpFirst, lpSrch, (int)uLen)) return (LPWSTR)lpFirst;
        lpFirst++;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrNW(LPCWSTR lpFirst, LPCWSTR lpSrch, UINT cchMax)
{
    if (!lpFirst || !lpSrch || !*lpSrch || cchMax == 0) return NULL;
    UINT uLen = shlw_strlen_w(lpSrch);
    if (uLen > cchMax) return NULL;
    UINT remaining = cchMax - uLen + 1;
    while (remaining > 0 && *lpFirst) {
        if (*lpFirst == *lpSrch && !StrCmpNW(lpFirst, lpSrch, (int)uLen)) {
            return (LPWSTR)lpFirst;
        }
        lpFirst++;
        remaining--;
    }
    return NULL;
}

WASM_EXPORT LPSTR StrStrIA(LPCSTR lpFirst, LPCSTR lpSrch)
{
    if (!lpFirst || !lpSrch) return NULL;
    if (!*lpSrch) return (LPSTR)lpFirst;
    UINT uLen = shlw_strlen_a(lpSrch);
    WORD wMatch = (WORD)(BYTE)*lpSrch;
    while ((lpFirst = StrChrIA(lpFirst, wMatch)) != NULL) {
        if (!StrCmpNIA(lpFirst, lpSrch, (int)uLen)) return (LPSTR)lpFirst;
        lpFirst++;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrIW(LPCWSTR lpFirst, LPCWSTR lpSrch)
{
    if (!lpFirst || !lpSrch) return NULL;
    if (!*lpSrch) return (LPWSTR)lpFirst;
    UINT uLen = shlw_strlen_w(lpSrch);
    WCHAR wMatch = *lpSrch;
    while ((lpFirst = StrChrIW(lpFirst, wMatch)) != NULL) {
        if (!StrCmpNIW(lpFirst, lpSrch, (int)uLen)) return (LPWSTR)lpFirst;
        lpFirst++;
    }
    return NULL;
}

WASM_EXPORT LPWSTR StrStrNIW(LPCWSTR lpFirst, LPCWSTR lpSrch, UINT cchMax)
{
    if (!lpFirst || !lpSrch || !*lpSrch || cchMax == 0) return NULL;
    UINT uLen = shlw_strlen_w(lpSrch);
    if (uLen > cchMax) return NULL;
    UINT remaining = cchMax - uLen + 1;
    while (remaining > 0 && *lpFirst) {
        if (!ChrCmpIW(*lpFirst, *lpSrch) && !StrCmpNIW(lpFirst, lpSrch, (int)uLen)) {
            return (LPWSTR)lpFirst;
        }
        lpFirst++;
        remaining--;
    }
    return NULL;
}

WASM_EXPORT LPSTR StrRStrIA(LPCSTR lpSource, LPCSTR lpLast, LPCSTR lpSrch)
{
    LPCSTR lpFound = NULL;
    if (!lpSource || !lpSrch || !*lpSrch) return NULL;
    if (!lpLast) lpLast = lpSource + shlw_strlen_a(lpSource);
    UINT uLen = shlw_strlen_a(lpSrch);
    for (LPCSTR p = lpSource; p < lpLast && *p; p++) {
        if ((UINT)(lpLast - p) < uLen) break;
        if (!ChrCmpIA((WORD)(BYTE)*p, (WORD)(BYTE)*lpSrch) && !StrCmpNIA(p, lpSrch, (int)uLen)) {
            lpFound = p;
        }
    }
    return (LPSTR)lpFound;
}

WASM_EXPORT LPWSTR StrRStrIW(LPCWSTR lpSource, LPCWSTR lpLast, LPCWSTR lpSrch)
{
    LPCWSTR lpFound = NULL;
    if (!lpSource || !lpSrch || !*lpSrch) return NULL;
    if (!lpLast) lpLast = lpSource + shlw_strlen_w(lpSource);
    UINT uLen = shlw_strlen_w(lpSrch);
    for (LPCWSTR p = lpSource; p < lpLast && *p; p++) {
        if ((UINT)(lpLast - p) < uLen) break;
        if (!ChrCmpIW(*p, *lpSrch) && !StrCmpNIW(p, lpSrch, (int)uLen)) {
            lpFound = p;
        }
    }
    return (LPWSTR)lpFound;
}

WASM_EXPORT int StrToIntA(LPCSTR lpSrc)
{
    int n = 0;
    BOOL bNeg = FALSE;
    if (!lpSrc) return 0;
    if (*lpSrc == '-') {
        bNeg = TRUE;
        lpSrc++;
    }
    while (shlw_is_digit_a((BYTE)*lpSrc)) {
        n = n * 10 + (*lpSrc - '0');
        lpSrc++;
    }
    return bNeg ? -n : n;
}

WASM_EXPORT int StrToIntW(LPCWSTR lpSrc)
{
    int n = 0;
    BOOL bNeg = FALSE;
    if (!lpSrc) return 0;
    if (*lpSrc == L'-') {
        bNeg = TRUE;
        lpSrc++;
    }
    while (shlw_is_digit_w(*lpSrc)) {
        n = n * 10 + (*lpSrc - L'0');
        lpSrc++;
    }
    return bNeg ? -n : n;
}

/* Matches NT 5.1 strings.c StrToInt64ExW */
WASM_EXPORT BOOL StrToInt64ExW(LPCWSTR pszString, DWORD dwFlags, LONGLONG *pllRet)
{
    BOOL bRet = FALSE;
    if (!pszString) return FALSE;

    LONGLONG n = 0;
    BOOL bNeg = FALSE;
    LPCWSTR psz = pszString;
    while (*psz == L' ' || *psz == L'\n' || *psz == L'\t') psz++;

    if (*psz == L'+' || *psz == L'-') {
        bNeg = (*psz == L'-') ? TRUE : FALSE;
        psz++;
    }

    if ((dwFlags & STIF_SUPPORT_HEX) && psz[0] == L'0' && (psz[1] == L'x' || psz[1] == L'X')) {
        bNeg = FALSE;
        psz += 2;
        LPCWSTR start = psz;
        while (*psz) {
            int hv = shlw_hexval_w(*psz);
            if (hv < 0) break;
            n = (n << 4) + hv;
            psz++;
        }
        bRet = (psz != start) ? TRUE : FALSE;
    } else {
        LPCWSTR start = psz;
        while (shlw_is_digit_w(*psz)) {
            n = n * 10 + (*psz - L'0');
            psz++;
        }
        bRet = (psz != start) ? TRUE : FALSE;
    }

    if (pllRet && bRet) {
        *pllRet = bNeg ? -n : n;
    }
    return bRet;
}

WASM_EXPORT BOOL StrToInt64ExA(LPCSTR pszString, DWORD dwFlags, LONGLONG *pllRet)
{
    BOOL bRet = FALSE;
    if (!pszString) return FALSE;

    LONGLONG n = 0;
    BOOL bNeg = FALSE;
    LPCSTR psz = pszString;
    while (*psz == ' ' || *psz == '\n' || *psz == '\t') psz++;

    if (*psz == '+' || *psz == '-') {
        bNeg = (*psz == '-') ? TRUE : FALSE;
        psz++;
    }

    if ((dwFlags & STIF_SUPPORT_HEX) && psz[0] == '0' && (psz[1] == 'x' || psz[1] == 'X')) {
        bNeg = FALSE;
        psz += 2;
        LPCSTR start = psz;
        while (*psz) {
            int hv = shlw_hexval_a((BYTE)*psz);
            if (hv < 0) break;
            n = (n << 4) + hv;
            psz++;
        }
        bRet = (psz != start) ? TRUE : FALSE;
    } else {
        LPCSTR start = psz;
        while (shlw_is_digit_a((BYTE)*psz)) {
            n = n * 10 + (*psz - '0');
            psz++;
        }
        bRet = (psz != start) ? TRUE : FALSE;
    }

    if (pllRet && bRet) {
        *pllRet = bNeg ? -n : n;
    }
    return bRet;
}

WASM_EXPORT BOOL StrToIntExA(LPCSTR pszString, DWORD dwFlags, int *piRet)
{
    LONGLONG ll = 0;
    BOOL bRet = StrToInt64ExA(pszString, dwFlags, &ll);
    if (bRet && piRet) {
        *piRet = (int)ll;
    }
    return bRet;
}

WASM_EXPORT BOOL StrToIntExW(LPCWSTR pszString, DWORD dwFlags, int *piRet)
{
    LONGLONG ll = 0;
    BOOL bRet = StrToInt64ExW(pszString, dwFlags, &ll);
    if (bRet && piRet) {
        *piRet = (int)ll;
    }
    return bRet;
}

WASM_EXPORT BOOL StrTrimA(LPSTR pszTrimMe, LPCSTR pszTrimChars)
{
    BOOL bRet = FALSE;
    if (!pszTrimMe || !pszTrimChars) return FALSE;

    LPSTR psz = pszTrimMe;
    while (*psz && StrChrA(pszTrimChars, (WORD)(BYTE)*psz) != NULL) {
        psz++;
    }
    if (psz != pszTrimMe) {
        LPSTR dst = pszTrimMe;
        while ((*dst++ = *psz++) != 0) {
        }
        bRet = TRUE;
    }

    uint32_t len = shlw_strlen_a(pszTrimMe);
    while (len > 0 && StrChrA(pszTrimChars, (WORD)(BYTE)pszTrimMe[len - 1]) != NULL) {
        pszTrimMe[--len] = 0;
        bRet = TRUE;
    }
    return bRet;
}

WASM_EXPORT BOOL StrTrimW(LPWSTR pszTrimMe, LPCWSTR pszTrimChars)
{
    BOOL bRet = FALSE;
    if (!pszTrimMe || !pszTrimChars) return FALSE;

    LPWSTR psz = pszTrimMe;
    while (*psz && StrChrW(pszTrimChars, *psz) != NULL) {
        psz++;
    }
    if (psz != pszTrimMe) {
        LPWSTR dst = pszTrimMe;
        while ((*dst++ = *psz++) != 0) {
        }
        bRet = TRUE;
    }

    uint32_t len = shlw_strlen_w(pszTrimMe);
    while (len > 0 && StrChrW(pszTrimChars, pszTrimMe[len - 1]) != NULL) {
        pszTrimMe[--len] = 0;
        bRet = TRUE;
    }
    return bRet;
}

static uint32_t shlw_fmt_u64_commified_a(ULONGLONG n, CHAR *out, UINT cchOut)
{
    CHAR tmp[32];
    uint32_t pos = 0;
    uint32_t digits = 0;
    if (n == 0) {
        tmp[pos++] = '0';
    } else {
        while (n > 0 && pos < 30) {
            if (digits > 0 && (digits % 3) == 0) tmp[pos++] = ',';
            tmp[pos++] = (CHAR)('0' + (n % 10));
            n /= 10;
            digits++;
        }
    }
    uint32_t o = 0;
    while (pos > 0 && o + 1 < cchOut) {
        out[o++] = tmp[--pos];
    }
    if (cchOut > 0) out[o] = 0;
    return o;
}

static void shlw_ascii_to_wide_buf(LPCSTR src, LPWSTR dst, UINT cchDst)
{
    if (!dst || cchDst == 0) return;
    UINT i = 0;
    while (src && src[i] && i + 1 < cchDst) {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

/* Matches NT 5.1 strings.c StrFormatByteSize64A / StrFormatByteSizeW scaling */
WASM_EXPORT LPSTR StrFormatByteSize64A(LONGLONG dw, LPSTR pszBuf, UINT cchBuf)
{
    static const char *const s_units[] = { " bytes", " KB", " MB", " GB", " TB", " PB", " EB" };
    if (!pszBuf || cchBuf == 0) return pszBuf;

    CHAR num[48];
    UINT iOrder = 0;
    ULONGLONG n = (dw < 0) ? 0u : (ULONGLONG)dw;

    if (n < 1024u) {
        shlw_fmt_u64_commified_a(n, num, sizeof(num));
        iOrder = 0;
    } else {
        for (iOrder = 1; iOrder < 6 && n >= 1000u * 1024u; iOrder++) {
            n >>= 10;
        }
        ULONGLONG uInt = n >> 10;
        uint32_t uLen = shlw_fmt_u64_commified_a(uInt, num, sizeof(num));
        if (uLen < 3 && uLen + 4 < sizeof(num)) {
            UINT uDec = (UINT)((n - (uInt << 10)) * 1000u / 1024u);
            uDec /= 10u;
            num[uLen++] = '.';
            if (uLen == 3) {
                /* 2 integer digits -> 1 decimal digit */
                uDec /= 10u;
                num[uLen++] = (CHAR)('0' + (uDec % 10u));
            } else {
                /* 1 integer digit -> 2 decimal digits */
                num[uLen++] = (CHAR)('0' + ((uDec / 10u) % 10u));
                num[uLen++] = (CHAR)('0' + (uDec % 10u));
            }
            num[uLen] = 0;
        }
    }

    StrCpyNXA(pszBuf, num, (int)cchBuf);
    StrCatBuffA(pszBuf, s_units[iOrder], (int)cchBuf);
    return pszBuf;
}

WASM_EXPORT LPSTR StrFormatByteSizeA(DWORD dw, LPSTR pszBuf, UINT cchBuf)
{
    return StrFormatByteSize64A((LONGLONG)(ULONGLONG)dw, pszBuf, cchBuf);
}

WASM_EXPORT LPWSTR StrFormatByteSizeW(LONGLONG n, LPWSTR pszBuf, UINT cchBuf)
{
    CHAR tmp[64];
    if (!pszBuf || cchBuf == 0) return pszBuf;
    StrFormatByteSize64A(n, tmp, sizeof(tmp));
    shlw_ascii_to_wide_buf(tmp, pszBuf, cchBuf);
    return pszBuf;
}

WASM_EXPORT LPSTR StrFormatKBSizeA(LONGLONG n, LPSTR pszBuf, UINT cchBuf)
{
    CHAR num[48];
    if (!pszBuf || cchBuf == 0) return pszBuf;
    ULONGLONG v = (n < 0) ? 0u : (ULONGLONG)n;
    shlw_fmt_u64_commified_a((v + 1023u) / 1024u, num, sizeof(num));
    StrCpyNXA(pszBuf, num, (int)cchBuf);
    StrCatBuffA(pszBuf, " KB", (int)cchBuf);
    return pszBuf;
}

WASM_EXPORT LPWSTR StrFormatKBSizeW(LONGLONG n, LPWSTR pszBuf, UINT cchBuf)
{
    CHAR tmp[64];
    if (!pszBuf || cchBuf == 0) return pszBuf;
    StrFormatKBSizeA(n, tmp, sizeof(tmp));
    shlw_ascii_to_wide_buf(tmp, pszBuf, cchBuf);
    return pszBuf;
}

/* ============================================================================
 * 2. Path routines (shell/shlwapi/path.c)
 * ============================================================================ */

WASM_EXPORT UINT PathGetCharTypeA(BYTE ch)
{
    switch (ch) {
        case '|': case '>': case '<': case '"': case '/':
            return GCT_INVALID;
        case '?': case '*':
            return GCT_WILD;
        case '\\': case ':':
            return GCT_SEPARATOR;
        case ';': case ',': case ' ':
            return GCT_LFNCHAR;
        default:
            return (ch > ' ') ? (GCT_SHORTCHAR | GCT_LFNCHAR) : GCT_INVALID;
    }
}

WASM_EXPORT UINT PathGetCharTypeW(WCHAR ch)
{
    if (ch <= 0xFFu) return PathGetCharTypeA((BYTE)ch);
    return GCT_SHORTCHAR | GCT_LFNCHAR;
}

WASM_EXPORT int PathGetDriveNumberA(LPCSTR pszPath)
{
    if (!pszPath || !pszPath[0] || pszPath[1] != ':') return -1;
    BYTE c = shlw_toupper_a((BYTE)pszPath[0]);
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    return -1;
}

WASM_EXPORT int PathGetDriveNumberW(LPCWSTR pszPath)
{
    if (!pszPath || !pszPath[0] || pszPath[1] != L':') return -1;
    WCHAR c = shlw_toupper_w(pszPath[0]);
    if (c >= L'A' && c <= L'Z') return (int)(c - L'A');
    return -1;
}

WASM_EXPORT LPSTR PathBuildRootA(LPSTR szRoot, int iDrive)
{
    if (!szRoot || iDrive < 0 || iDrive > 25) return NULL;
    szRoot[0] = (CHAR)('A' + iDrive);
    szRoot[1] = ':';
    szRoot[2] = '\\';
    szRoot[3] = 0;
    return szRoot;
}

WASM_EXPORT LPWSTR PathBuildRootW(LPWSTR szRoot, int iDrive)
{
    if (!szRoot || iDrive < 0 || iDrive > 25) return NULL;
    szRoot[0] = (WCHAR)(L'A' + iDrive);
    szRoot[1] = L':';
    szRoot[2] = L'\\';
    szRoot[3] = 0;
    return szRoot;
}

WASM_EXPORT BOOL PathIsUNCA(LPCSTR pszPath)
{
    if (!pszPath) return FALSE;
    return (pszPath[0] == '\\' && pszPath[1] == '\\') ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsUNCW(LPCWSTR pszPath)
{
    if (!pszPath) return FALSE;
    return (pszPath[0] == L'\\' && pszPath[1] == L'\\') ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsUNCServerA(LPCSTR pszPath)
{
    if (!PathIsUNCA(pszPath)) return FALSE;
    LPCSTR p = pszPath + 2;
    if (!*p || *p == '\\') return FALSE;
    while (*p) {
        if (*p == '\\') return FALSE;
        p++;
    }
    return TRUE;
}

WASM_EXPORT BOOL PathIsUNCServerW(LPCWSTR pszPath)
{
    if (!PathIsUNCW(pszPath)) return FALSE;
    LPCWSTR p = pszPath + 2;
    if (!*p || *p == L'\\') return FALSE;
    while (*p) {
        if (*p == L'\\') return FALSE;
        p++;
    }
    return TRUE;
}

WASM_EXPORT BOOL PathIsUNCServerShareA(LPCSTR pszPath)
{
    if (!PathIsUNCA(pszPath)) return FALSE;
    LPCSTR p = pszPath + 2;
    if (!*p || *p == '\\') return FALSE;
    int slashes = 0;
    while (*p) {
        if (*p == '\\') {
            slashes++;
            if (slashes > 1 || p[1] == 0 || p[1] == '\\') return FALSE;
        }
        p++;
    }
    return (slashes == 1) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsUNCServerShareW(LPCWSTR pszPath)
{
    if (!PathIsUNCW(pszPath)) return FALSE;
    LPCWSTR p = pszPath + 2;
    if (!*p || *p == L'\\') return FALSE;
    int slashes = 0;
    while (*p) {
        if (*p == L'\\') {
            slashes++;
            if (slashes > 1 || p[1] == 0 || p[1] == L'\\') return FALSE;
        }
        p++;
    }
    return (slashes == 1) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsRootA(LPCSTR pPath)
{
    if (!pPath || !*pPath) return FALSE;
    if (pPath[0] == '\\' && pPath[1] == 0) return TRUE;
    if (shlw_is_alpha_a((BYTE)pPath[0]) && pPath[1] == ':' && pPath[2] == '\\' && pPath[3] == 0) return TRUE;
    if (PathIsUNCServerA(pPath) || PathIsUNCServerShareA(pPath)) return TRUE;
    return FALSE;
}

WASM_EXPORT BOOL PathIsRootW(LPCWSTR pPath)
{
    if (!pPath || !*pPath) return FALSE;
    if (pPath[0] == L'\\' && pPath[1] == 0) return TRUE;
    if (shlw_is_alpha_w(pPath[0]) && pPath[1] == L':' && pPath[2] == L'\\' && pPath[3] == 0) return TRUE;
    if (PathIsUNCServerW(pPath) || PathIsUNCServerShareW(pPath)) return TRUE;
    return FALSE;
}

WASM_EXPORT BOOL PathIsRelativeA(LPCSTR lpszPath)
{
    if (!lpszPath || !*lpszPath) return TRUE;
    if (lpszPath[0] == '\\') return FALSE;
    if (shlw_is_alpha_a((BYTE)lpszPath[0]) && lpszPath[1] == ':') return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL PathIsRelativeW(LPCWSTR lpszPath)
{
    if (!lpszPath || !*lpszPath) return TRUE;
    if (lpszPath[0] == L'\\') return FALSE;
    if (shlw_is_alpha_w(lpszPath[0]) && lpszPath[1] == L':') return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL PathIsFileSpecA(LPCSTR lpszPath)
{
    if (!lpszPath) return FALSE;
    for (; *lpszPath; lpszPath++) {
        if (*lpszPath == '\\' || *lpszPath == ':') return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL PathIsFileSpecW(LPCWSTR lpszPath)
{
    if (!lpszPath) return FALSE;
    for (; *lpszPath; lpszPath++) {
        if (*lpszPath == L'\\' || *lpszPath == L':') return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL PathIsLFNFileSpecA(LPCSTR lpName)
{
    if (!lpName) return FALSE;
    uint32_t len = shlw_strlen_a(lpName);
    if (len > 12) return TRUE;
    uint32_t baseLen = 0;
    uint32_t extLen = 0;
    BOOL seenDot = FALSE;
    for (uint32_t i = 0; i < len; i++) {
        BYTE c = (BYTE)lpName[i];
        if (c == ' ' || c == ',' || c == ';' || c == '=' || c == '+' || c == '[' || c == ']') return TRUE;
        if (c == '.') {
            if (seenDot) return TRUE;
            seenDot = TRUE;
        } else if (!seenDot) {
            baseLen++;
        } else {
            extLen++;
        }
    }
    return (baseLen > 8 || extLen > 3) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsLFNFileSpecW(LPCWSTR lpName)
{
    if (!lpName) return FALSE;
    uint32_t len = shlw_strlen_w(lpName);
    if (len > 12) return TRUE;
    uint32_t baseLen = 0;
    uint32_t extLen = 0;
    BOOL seenDot = FALSE;
    for (uint32_t i = 0; i < len; i++) {
        WCHAR c = lpName[i];
        if (c == L' ' || c == L',' || c == L';' || c == L'=' || c == L'+' || c == L'[' || c == L']') return TRUE;
        if (c == L'.') {
            if (seenDot) return TRUE;
            seenDot = TRUE;
        } else if (!seenDot) {
            baseLen++;
        } else {
            extLen++;
        }
    }
    return (baseLen > 8 || extLen > 3) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsURLA(LPCSTR pszPath)
{
    if (!pszPath) return FALSE;
    LPCSTR p = pszPath;
    if (!shlw_is_alpha_a((BYTE)*p)) return FALSE;
    p++;
    while (*p) {
        BYTE c = (BYTE)*p;
        if (c == ':') return TRUE;
        if (!shlw_is_alnum_a(c) && c != '+' && c != '-' && c != '.') return FALSE;
        p++;
    }
    return FALSE;
}

WASM_EXPORT BOOL PathIsURLW(LPCWSTR pszPath)
{
    if (!pszPath) return FALSE;
    LPCWSTR p = pszPath;
    if (!shlw_is_alpha_w(*p)) return FALSE;
    p++;
    while (*p) {
        WCHAR c = *p;
        if (c == L':') return TRUE;
        if (!shlw_is_alnum_w(c) && c != L'+' && c != L'-' && c != L'.') return FALSE;
        p++;
    }
    return FALSE;
}

WASM_EXPORT LPSTR PathAddBackslashA(LPSTR lpszPath)
{
    if (!lpszPath) return NULL;
    uint32_t len = shlw_strlen_a(lpszPath);
    LPSTR end = lpszPath + len;
    if (len > 0 && lpszPath[len - 1] != '\\') {
        if (len + 1 < MAX_PATH) {
            end[0] = '\\';
            end[1] = 0;
            end++;
        } else {
            return NULL;
        }
    }
    return end;
}

WASM_EXPORT LPWSTR PathAddBackslashW(LPWSTR lpszPath)
{
    if (!lpszPath) return NULL;
    uint32_t len = shlw_strlen_w(lpszPath);
    LPWSTR end = lpszPath + len;
    if (len > 0 && lpszPath[len - 1] != L'\\') {
        if (len + 1 < MAX_PATH) {
            end[0] = L'\\';
            end[1] = 0;
            end++;
        } else {
            return NULL;
        }
    }
    return end;
}

WASM_EXPORT LPSTR PathRemoveBackslashA(LPSTR lpszPath)
{
    if (!lpszPath) return NULL;
    uint32_t len = shlw_strlen_a(lpszPath);
    LPSTR end = lpszPath + len;
    if (len > 0 && lpszPath[len - 1] == '\\' && !PathIsRootA(lpszPath)) {
        end--;
        *end = 0;
    }
    return end;
}

WASM_EXPORT LPWSTR PathRemoveBackslashW(LPWSTR lpszPath)
{
    if (!lpszPath) return NULL;
    uint32_t len = shlw_strlen_w(lpszPath);
    LPWSTR end = lpszPath + len;
    if (len > 0 && lpszPath[len - 1] == L'\\' && !PathIsRootW(lpszPath)) {
        end--;
        *end = 0;
    }
    return end;
}

WASM_EXPORT LPSTR PathFindFileNameA(LPCSTR pPath)
{
    if (!pPath) return NULL;
    LPCSTR pT = pPath;
    for (; *pPath; pPath++) {
        if ((*pPath == '\\' || *pPath == ':' || *pPath == '/') && pPath[1] && pPath[1] != '\\' && pPath[1] != '/') {
            pT = pPath + 1;
        }
    }
    return (LPSTR)pT;
}

WASM_EXPORT LPWSTR PathFindFileNameW(LPCWSTR pPath)
{
    if (!pPath) return NULL;
    LPCWSTR pT = pPath;
    for (; *pPath; pPath++) {
        if ((*pPath == L'\\' || *pPath == L':' || *pPath == L'/') && pPath[1] && pPath[1] != L'\\' && pPath[1] != L'/') {
            pT = pPath + 1;
        }
    }
    return (LPWSTR)pT;
}

WASM_EXPORT LPSTR PathFindExtensionA(LPCSTR pszPath)
{
    if (!pszPath) return NULL;
    LPCSTR pszDot = NULL;
    for (; *pszPath; pszPath++) {
        if (*pszPath == '.') pszDot = pszPath;
        else if (*pszPath == '\\' || *pszPath == ' ') pszDot = NULL;
    }
    return (LPSTR)(pszDot ? pszDot : pszPath);
}

WASM_EXPORT LPWSTR PathFindExtensionW(LPCWSTR pszPath)
{
    if (!pszPath) return NULL;
    LPCWSTR pszDot = NULL;
    for (; *pszPath; pszPath++) {
        if (*pszPath == L'.') pszDot = pszPath;
        else if (*pszPath == L'\\' || *pszPath == L' ') pszDot = NULL;
    }
    return (LPWSTR)(pszDot ? pszDot : pszPath);
}

WASM_EXPORT LPSTR PathFindNextComponentA(LPCSTR pszPath)
{
    if (!pszPath || !*pszPath) return NULL;
    if (pszPath[0] == '\\' && pszPath[1] == '\\') {
        pszPath += 2;
        while (*pszPath && *pszPath != '\\') pszPath++;
    } else {
        while (*pszPath && *pszPath != '\\') pszPath++;
    }
    if (*pszPath == '\\') pszPath++;
    return (LPSTR)pszPath;
}

WASM_EXPORT LPWSTR PathFindNextComponentW(LPCWSTR pszPath)
{
    if (!pszPath || !*pszPath) return NULL;
    if (pszPath[0] == L'\\' && pszPath[1] == L'\\') {
        pszPath += 2;
        while (*pszPath && *pszPath != L'\\') pszPath++;
    } else {
        while (*pszPath && *pszPath != L'\\') pszPath++;
    }
    if (*pszPath == L'\\') pszPath++;
    return (LPWSTR)pszPath;
}

WASM_EXPORT LPSTR PathSkipRootA(LPCSTR pszPath)
{
    if (!pszPath || !*pszPath) return NULL;
    if (PathIsUNCA(pszPath)) {
        LPCSTR p = pszPath + 2;
        while (*p && *p != '\\') p++;
        if (*p == '\\') p++;
        while (*p && *p != '\\') p++;
        if (*p == '\\') p++;
        return (LPSTR)p;
    }
    if (shlw_is_alpha_a((BYTE)pszPath[0]) && pszPath[1] == ':') {
        return (LPSTR)((pszPath[2] == '\\') ? (pszPath + 3) : (pszPath + 2));
    }
    if (pszPath[0] == '\\') return (LPSTR)(pszPath + 1);
    return NULL;
}

WASM_EXPORT LPWSTR PathSkipRootW(LPCWSTR pszPath)
{
    if (!pszPath || !*pszPath) return NULL;
    if (PathIsUNCW(pszPath)) {
        LPCWSTR p = pszPath + 2;
        while (*p && *p != L'\\') p++;
        if (*p == L'\\') p++;
        while (*p && *p != L'\\') p++;
        if (*p == L'\\') p++;
        return (LPWSTR)p;
    }
    if (shlw_is_alpha_w(pszPath[0]) && pszPath[1] == L':') {
        return (LPWSTR)((pszPath[2] == L'\\') ? (pszPath + 3) : (pszPath + 2));
    }
    if (pszPath[0] == L'\\') return (LPWSTR)(pszPath + 1);
    return NULL;
}

WASM_EXPORT BOOL PathIsSameRootA(LPCSTR pszPath1, LPCSTR pszPath2)
{
    if (!pszPath1 || !pszPath2) return FALSE;
    int d1 = PathGetDriveNumberA(pszPath1);
    int d2 = PathGetDriveNumberA(pszPath2);
    if (d1 >= 0 && d2 >= 0) return (d1 == d2) ? TRUE : FALSE;
    LPSTR s1 = PathSkipRootA(pszPath1);
    LPSTR s2 = PathSkipRootA(pszPath2);
    if (!s1 || !s2) return FALSE;
    int n1 = (int)(s1 - pszPath1);
    int n2 = (int)(s2 - pszPath2);
    return (n1 == n2 && StrCmpNIA(pszPath1, pszPath2, n1) == 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsSameRootW(LPCWSTR pszPath1, LPCWSTR pszPath2)
{
    if (!pszPath1 || !pszPath2) return FALSE;
    int d1 = PathGetDriveNumberW(pszPath1);
    int d2 = PathGetDriveNumberW(pszPath2);
    if (d1 >= 0 && d2 >= 0) return (d1 == d2) ? TRUE : FALSE;
    LPWSTR s1 = PathSkipRootW(pszPath1);
    LPWSTR s2 = PathSkipRootW(pszPath2);
    if (!s1 || !s2) return FALSE;
    int n1 = (int)(s1 - pszPath1);
    int n2 = (int)(s2 - pszPath2);
    return (n1 == n2 && StrCmpNIW(pszPath1, pszPath2, n1) == 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsPrefixA(LPCSTR pszPrefix, LPCSTR pszPath)
{
    if (!pszPrefix || !pszPath) return FALSE;
    uint32_t plen = shlw_strlen_a(pszPrefix);
    if (plen == 0) return TRUE;
    if (StrCmpNIA(pszPrefix, pszPath, (int)plen) != 0) return FALSE;
    return (pszPath[plen] == 0 || pszPath[plen] == '\\' || pszPrefix[plen - 1] == '\\') ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathIsPrefixW(LPCWSTR pszPrefix, LPCWSTR pszPath)
{
    if (!pszPrefix || !pszPath) return FALSE;
    uint32_t plen = shlw_strlen_w(pszPrefix);
    if (plen == 0) return TRUE;
    if (StrCmpNIW(pszPrefix, pszPath, (int)plen) != 0) return FALSE;
    return (pszPath[plen] == 0 || pszPath[plen] == L'\\' || pszPrefix[plen - 1] == L'\\') ? TRUE : FALSE;
}

WASM_EXPORT void PathStripPathA(LPSTR pszPath)
{
    if (!pszPath) return;
    LPSTR fname = PathFindFileNameA(pszPath);
    if (fname && fname != pszPath) {
        LPSTR dst = pszPath;
        while ((*dst++ = *fname++) != 0) {
        }
    }
}

WASM_EXPORT void PathStripPathW(LPWSTR pszPath)
{
    if (!pszPath) return;
    LPWSTR fname = PathFindFileNameW(pszPath);
    if (fname && fname != pszPath) {
        LPWSTR dst = pszPath;
        while ((*dst++ = *fname++) != 0) {
        }
    }
}

WASM_EXPORT BOOL PathStripToRootA(LPSTR pszPath)
{
    if (!pszPath) return FALSE;
    LPSTR p = PathSkipRootA(pszPath);
    if (!p) return FALSE;
    *p = 0;
    return TRUE;
}

WASM_EXPORT BOOL PathStripToRootW(LPWSTR pszPath)
{
    if (!pszPath) return FALSE;
    LPWSTR p = PathSkipRootW(pszPath);
    if (!p) return FALSE;
    *p = 0;
    return TRUE;
}

WASM_EXPORT BOOL PathAddExtensionA(LPSTR pszPath, LPCSTR pszExtension)
{
    if (!pszPath || !pszExtension) return FALSE;
    LPSTR ext = PathFindExtensionA(pszPath);
    if (*ext != 0) return FALSE;
    uint32_t plen = shlw_strlen_a(pszPath);
    uint32_t elen = shlw_strlen_a(pszExtension);
    if (plen + elen >= MAX_PATH) return FALSE;
    StrCatBuffA(pszPath, pszExtension, (int)MAX_PATH);
    return TRUE;
}

WASM_EXPORT BOOL PathAddExtensionW(LPWSTR pszPath, LPCWSTR pszExtension)
{
    if (!pszPath || !pszExtension) return FALSE;
    LPWSTR ext = PathFindExtensionW(pszPath);
    if (*ext != 0) return FALSE;
    uint32_t plen = shlw_strlen_w(pszPath);
    uint32_t elen = shlw_strlen_w(pszExtension);
    if (plen + elen >= MAX_PATH) return FALSE;
    StrCatBuffW(pszPath, pszExtension, (int)MAX_PATH);
    return TRUE;
}

WASM_EXPORT void PathRemoveExtensionA(LPSTR pszPath)
{
    if (!pszPath) return;
    LPSTR p = PathFindExtensionA(pszPath);
    if (*p) *p = 0;
}

WASM_EXPORT void PathRemoveExtensionW(LPWSTR pszPath)
{
    if (!pszPath) return;
    LPWSTR p = PathFindExtensionW(pszPath);
    if (*p) *p = 0;
}

WASM_EXPORT BOOL PathRenameExtensionA(LPSTR pszPath, LPCSTR pszExt)
{
    if (!pszPath || !pszExt) return FALSE;
    LPSTR p = PathFindExtensionA(pszPath);
    uint32_t prefix = (uint32_t)(p - pszPath);
    uint32_t elen = shlw_strlen_a(pszExt);
    if (prefix + elen >= MAX_PATH) return FALSE;
    StrCpyNXA(p, pszExt, (int)(MAX_PATH - prefix));
    return TRUE;
}

WASM_EXPORT BOOL PathRenameExtensionW(LPWSTR pszPath, LPCWSTR pszExt)
{
    if (!pszPath || !pszExt) return FALSE;
    LPWSTR p = PathFindExtensionW(pszPath);
    uint32_t prefix = (uint32_t)(p - pszPath);
    uint32_t elen = shlw_strlen_w(pszExt);
    if (prefix + elen >= MAX_PATH) return FALSE;
    StrCpyNXW(p, pszExt, (int)(MAX_PATH - prefix));
    return TRUE;
}

WASM_EXPORT BOOL PathRemoveFileSpecA(LPSTR pFile)
{
    if (!pFile || !*pFile) return FALSE;
    LPSTR pArgs = pFile;
    LPSTR pSlash = NULL;
    while (*pArgs) {
        if (*pArgs == '\\') pSlash = pArgs;
        else if (*pArgs == ':') pSlash = pArgs + 1;
        pArgs++;
    }
    if (!pSlash) {
        *pFile = 0;
        return TRUE;
    }
    if (pSlash == pFile || (pSlash == pFile + 2 && pFile[1] == ':')) {
        if (pSlash[1] == 0) return FALSE;
        pSlash[1] = 0;
        return TRUE;
    }
    *pSlash = 0;
    return TRUE;
}

WASM_EXPORT BOOL PathRemoveFileSpecW(LPWSTR pFile)
{
    if (!pFile || !*pFile) return FALSE;
    LPWSTR pArgs = pFile;
    LPWSTR pSlash = NULL;
    while (*pArgs) {
        if (*pArgs == L'\\') pSlash = pArgs;
        else if (*pArgs == L':') pSlash = pArgs + 1;
        pArgs++;
    }
    if (!pSlash) {
        *pFile = 0;
        return TRUE;
    }
    if (pSlash == pFile || (pSlash == pFile + 2 && pFile[1] == L':')) {
        if (pSlash[1] == 0) return FALSE;
        pSlash[1] = 0;
        return TRUE;
    }
    *pSlash = 0;
    return TRUE;
}

WASM_EXPORT void PathRemoveBlanksA(LPSTR lpszString)
{
    if (!lpszString) return;
    LPSTR p = lpszString;
    while (*p == ' ' || *p == '\t') p++;
    if (p != lpszString) {
        LPSTR dst = lpszString;
        while ((*dst++ = *p++) != 0) {
        }
    }
    uint32_t len = shlw_strlen_a(lpszString);
    while (len > 0 && (lpszString[len - 1] == ' ' || lpszString[len - 1] == '\t')) {
        lpszString[--len] = 0;
    }
}

WASM_EXPORT void PathRemoveBlanksW(LPWSTR lpszString)
{
    if (!lpszString) return;
    LPWSTR p = lpszString;
    while (*p == L' ' || *p == L'\t') p++;
    if (p != lpszString) {
        LPWSTR dst = lpszString;
        while ((*dst++ = *p++) != 0) {
        }
    }
    uint32_t len = shlw_strlen_w(lpszString);
    while (len > 0 && (lpszString[len - 1] == L' ' || lpszString[len - 1] == L'\t')) {
        lpszString[--len] = 0;
    }
}

WASM_EXPORT LPSTR PathGetArgsA(LPCSTR pszPath)
{
    if (!pszPath) return NULL;
    BOOL inQuote = FALSE;
    while (*pszPath) {
        if (*pszPath == '"') {
            inQuote = !inQuote;
        } else if (!inQuote && (*pszPath == ' ' || *pszPath == '\t')) {
            while (*pszPath == ' ' || *pszPath == '\t') pszPath++;
            return (LPSTR)pszPath;
        }
        pszPath++;
    }
    return (LPSTR)pszPath;
}

WASM_EXPORT LPWSTR PathGetArgsW(LPCWSTR pszPath)
{
    if (!pszPath) return NULL;
    BOOL inQuote = FALSE;
    while (*pszPath) {
        if (*pszPath == L'"') {
            inQuote = !inQuote;
        } else if (!inQuote && (*pszPath == L' ' || *pszPath == L'\t')) {
            while (*pszPath == L' ' || *pszPath == L'\t') pszPath++;
            return (LPWSTR)pszPath;
        }
        pszPath++;
    }
    return (LPWSTR)pszPath;
}

WASM_EXPORT void PathRemoveArgsA(LPSTR pszPath)
{
    if (!pszPath) return;
    LPSTR args = PathGetArgsA(pszPath);
    if (args && *args) {
        while (args > pszPath && (args[-1] == ' ' || args[-1] == '\t')) args--;
        *args = 0;
    }
}

WASM_EXPORT void PathRemoveArgsW(LPWSTR pszPath)
{
    if (!pszPath) return;
    LPWSTR args = PathGetArgsW(pszPath);
    if (args && *args) {
        while (args > pszPath && (args[-1] == L' ' || args[-1] == L'\t')) args--;
        *args = 0;
    }
}

WASM_EXPORT void PathQuoteSpacesA(LPSTR lpsz)
{
    if (!lpsz) return;
    if (!StrChrA(lpsz, ' ')) return;
    uint32_t len = shlw_strlen_a(lpsz);
    if (len + 3 > MAX_PATH) return;
    for (uint32_t i = len + 1; i > 0; i--) {
        lpsz[i] = lpsz[i - 1];
    }
    lpsz[0] = '"';
    lpsz[len + 1] = '"';
    lpsz[len + 2] = 0;
}

WASM_EXPORT void PathQuoteSpacesW(LPWSTR lpsz)
{
    if (!lpsz) return;
    if (!StrChrW(lpsz, L' ')) return;
    uint32_t len = shlw_strlen_w(lpsz);
    if (len + 3 > MAX_PATH) return;
    for (uint32_t i = len + 1; i > 0; i--) {
        lpsz[i] = lpsz[i - 1];
    }
    lpsz[0] = L'"';
    lpsz[len + 1] = L'"';
    lpsz[len + 2] = 0;
}

WASM_EXPORT void PathUnquoteSpacesA(LPSTR lpsz)
{
    if (!lpsz) return;
    uint32_t len = shlw_strlen_a(lpsz);
    if (len >= 2 && lpsz[0] == '"' && lpsz[len - 1] == '"') {
        for (uint32_t i = 0; i < len - 2; i++) lpsz[i] = lpsz[i + 1];
        lpsz[len - 2] = 0;
    }
}

WASM_EXPORT void PathUnquoteSpacesW(LPWSTR lpsz)
{
    if (!lpsz) return;
    uint32_t len = shlw_strlen_w(lpsz);
    if (len >= 2 && lpsz[0] == L'"' && lpsz[len - 1] == L'"') {
        for (uint32_t i = 0; i < len - 2; i++) lpsz[i] = lpsz[i + 1];
        lpsz[len - 2] = 0;
    }
}

WASM_EXPORT int PathCommonPrefixA(LPCSTR pszFile1, LPCSTR pszFile2, LPSTR pszPath)
{
    if (!pszFile1 || !pszFile2) return 0;
    if (pszPath) *pszPath = 0;
    LPCSTR p1 = pszFile1;
    LPCSTR p2 = pszFile2;
    LPCSTR lastSlash = NULL;
    while (*p1 && *p2 && !ChrCmpIA((WORD)(BYTE)*p1, (WORD)(BYTE)*p2)) {
        if (*p1 == '\\') lastSlash = p1;
        p1++;
        p2++;
    }
    int len = 0;
    if ((*p1 == 0 && (*p2 == 0 || *p2 == '\\')) || (*p2 == 0 && *p1 == '\\')) {
        len = (int)(p1 - pszFile1);
    } else if (lastSlash) {
        len = (int)(lastSlash - pszFile1);
        if (len == 2 && pszFile1[1] == ':') len = 3;
    }
    if (pszPath && len > 0) {
        StrCpyNXA(pszPath, pszFile1, len + 1);
    }
    return len;
}

WASM_EXPORT int PathCommonPrefixW(LPCWSTR pszFile1, LPCWSTR pszFile2, LPWSTR pszPath)
{
    if (!pszFile1 || !pszFile2) return 0;
    if (pszPath) *pszPath = 0;
    LPCWSTR p1 = pszFile1;
    LPCWSTR p2 = pszFile2;
    LPCWSTR lastSlash = NULL;
    while (*p1 && *p2 && !ChrCmpIW(*p1, *p2)) {
        if (*p1 == L'\\') lastSlash = p1;
        p1++;
        p2++;
    }
    int len = 0;
    if ((*p1 == 0 && (*p2 == 0 || *p2 == L'\\')) || (*p2 == 0 && *p1 == L'\\')) {
        len = (int)(p1 - pszFile1);
    } else if (lastSlash) {
        len = (int)(lastSlash - pszFile1);
        if (len == 2 && pszFile1[1] == L':') len = 3;
    }
    if (pszPath && len > 0) {
        StrCpyNXW(pszPath, pszFile1, len + 1);
    }
    return len;
}

WASM_EXPORT BOOL PathCanonicalizeA(LPSTR lpszDst, LPCSTR lpszSrc)
{
    if (!lpszDst || !lpszSrc) return FALSE;
    LPCSTR src = lpszSrc;
    LPSTR dst = lpszDst;
    LPSTR dstEnd = lpszDst + MAX_PATH - 1;
    LPSTR rootEnd = lpszDst;

    if (shlw_is_alpha_a((BYTE)src[0]) && src[1] == ':') {
        if (dst + 2 >= dstEnd) return FALSE;
        *dst++ = *src++;
        *dst++ = *src++;
        if (*src == '\\') {
            *dst++ = *src++;
        }
        rootEnd = dst;
    } else if (src[0] == '\\') {
        *dst++ = *src++;
        if (*src == '\\') *dst++ = *src++;
        rootEnd = dst;
    }

    while (*src) {
        if (src[0] == '.' && (src[1] == '\\' || src[1] == 0)) {
            src += (src[1] == '\\') ? 2 : 1;
            continue;
        }
        if (src[0] == '.' && src[1] == '.' && (src[2] == '\\' || src[2] == 0)) {
            src += (src[2] == '\\') ? 3 : 2;
            if (dst > rootEnd) {
                if (dst[-1] == '\\') dst--;
                while (dst > rootEnd && dst[-1] != '\\') dst--;
            }
            continue;
        }
        while (*src && *src != '\\') {
            if (dst >= dstEnd) return FALSE;
            *dst++ = *src++;
        }
        if (*src == '\\') {
            if (dst >= dstEnd) return FALSE;
            *dst++ = *src++;
        }
    }

    if (dst > rootEnd && dst[-1] == '\\') {
        dst--;
    }
    *dst = 0;
    return TRUE;
}

WASM_EXPORT BOOL PathCanonicalizeW(LPWSTR lpszDst, LPCWSTR lpszSrc)
{
    if (!lpszDst || !lpszSrc) return FALSE;
    LPCWSTR src = lpszSrc;
    LPWSTR dst = lpszDst;
    LPWSTR dstEnd = lpszDst + MAX_PATH - 1;
    LPWSTR rootEnd = lpszDst;

    if (shlw_is_alpha_w(src[0]) && src[1] == L':') {
        if (dst + 2 >= dstEnd) return FALSE;
        *dst++ = *src++;
        *dst++ = *src++;
        if (*src == L'\\') {
            *dst++ = *src++;
        }
        rootEnd = dst;
    } else if (src[0] == L'\\') {
        *dst++ = *src++;
        if (*src == L'\\') *dst++ = *src++;
        rootEnd = dst;
    }

    while (*src) {
        if (src[0] == L'.' && (src[1] == L'\\' || src[1] == 0)) {
            src += (src[1] == L'\\') ? 2 : 1;
            continue;
        }
        if (src[0] == L'.' && src[1] == L'.' && (src[2] == L'\\' || src[2] == 0)) {
            src += (src[2] == L'\\') ? 3 : 2;
            if (dst > rootEnd) {
                if (dst[-1] == L'\\') dst--;
                while (dst > rootEnd && dst[-1] != L'\\') dst--;
            }
            continue;
        }
        while (*src && *src != L'\\') {
            if (dst >= dstEnd) return FALSE;
            *dst++ = *src++;
        }
        if (*src == L'\\') {
            if (dst >= dstEnd) return FALSE;
            *dst++ = *src++;
        }
    }

    if (dst > rootEnd && dst[-1] == L'\\') {
        dst--;
    }
    *dst = 0;
    return TRUE;
}

WASM_EXPORT LPSTR PathCombineA(LPSTR lpszDest, LPCSTR lpszDir, LPCSTR lpszFile)
{
    if (!lpszDest) return NULL;
    CHAR temp[MAX_PATH];
    if (!lpszDir && !lpszFile) {
        *lpszDest = 0;
        return lpszDest;
    }
    if (!lpszFile || !*lpszFile) {
        if (!PathCanonicalizeA(lpszDest, lpszDir)) return NULL;
        return lpszDest;
    }
    if (!PathIsRelativeA(lpszFile) || !lpszDir || !*lpszDir) {
        if (!PathCanonicalizeA(lpszDest, lpszFile)) return NULL;
        return lpszDest;
    }
    StrCpyNXA(temp, lpszDir, (int)MAX_PATH);
    if (!PathAddBackslashA(temp)) return NULL;
    StrCatBuffA(temp, lpszFile, (int)MAX_PATH);
    if (!PathCanonicalizeA(lpszDest, temp)) return NULL;
    return lpszDest;
}

WASM_EXPORT LPWSTR PathCombineW(LPWSTR lpszDest, LPCWSTR lpszDir, LPCWSTR lpszFile)
{
    if (!lpszDest) return NULL;
    WCHAR temp[MAX_PATH];
    if (!lpszDir && !lpszFile) {
        *lpszDest = 0;
        return lpszDest;
    }
    if (!lpszFile || !*lpszFile) {
        if (!PathCanonicalizeW(lpszDest, lpszDir)) return NULL;
        return lpszDest;
    }
    if (!PathIsRelativeW(lpszFile) || !lpszDir || !*lpszDir) {
        if (!PathCanonicalizeW(lpszDest, lpszFile)) return NULL;
        return lpszDest;
    }
    StrCpyNXW(temp, lpszDir, (int)MAX_PATH);
    if (!PathAddBackslashW(temp)) return NULL;
    StrCatBuffW(temp, lpszFile, (int)MAX_PATH);
    if (!PathCanonicalizeW(lpszDest, temp)) return NULL;
    return lpszDest;
}

WASM_EXPORT BOOL PathAppendA(LPSTR pszPath, LPCSTR pszMore)
{
    if (!pszPath || !pszMore) return FALSE;
    return (PathCombineA(pszPath, pszPath, pszMore) != NULL) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathAppendW(LPWSTR pszPath, LPCWSTR pszMore)
{
    if (!pszPath || !pszMore) return FALSE;
    return (PathCombineW(pszPath, pszPath, pszMore) != NULL) ? TRUE : FALSE;
}

/* Matches NT 5.1 path.c PathMatchSingleSpec */
static BOOL shlw_match_single_a(LPCSTR pszFile, LPCSTR pszSpec)
{
    while (*pszSpec == ' ') pszSpec++;
    while (*pszFile && *pszSpec && *pszSpec != ';') {
        if (*pszSpec == '?') {
            pszFile++;
            pszSpec++;
        } else if (*pszSpec == '*') {
            if (pszSpec[1] == 0 || pszSpec[1] == ';') return TRUE;
            pszSpec++;
            if (*pszSpec == '.') {
                pszSpec++;
                if (*pszSpec == '*' && (pszSpec[1] == 0 || pszSpec[1] == ';')) return TRUE;
                while (*pszFile) {
                    if (*pszFile == '.') {
                        if (shlw_match_single_a(pszFile + 1, pszSpec)) return TRUE;
                    }
                    pszFile++;
                }
                return FALSE;
            }
            while (*pszFile) {
                if (shlw_match_single_a(pszFile, pszSpec)) return TRUE;
                pszFile++;
            }
            return FALSE;
        } else {
            if (ChrCmpIA((WORD)(BYTE)*pszFile, (WORD)(BYTE)*pszSpec)) return FALSE;
            pszFile++;
            pszSpec++;
        }
    }
    while (*pszSpec == '*') pszSpec++;
    return (*pszFile == 0 && (*pszSpec == 0 || *pszSpec == ';')) ? TRUE : FALSE;
}

static BOOL shlw_match_single_w(LPCWSTR pszFile, LPCWSTR pszSpec)
{
    while (*pszSpec == L' ') pszSpec++;
    while (*pszFile && *pszSpec && *pszSpec != L';') {
        if (*pszSpec == L'?') {
            pszFile++;
            pszSpec++;
        } else if (*pszSpec == L'*') {
            if (pszSpec[1] == 0 || pszSpec[1] == L';') return TRUE;
            pszSpec++;
            if (*pszSpec == L'.') {
                pszSpec++;
                if (*pszSpec == L'*' && (pszSpec[1] == 0 || pszSpec[1] == L';')) return TRUE;
                while (*pszFile) {
                    if (*pszFile == L'.') {
                        if (shlw_match_single_w(pszFile + 1, pszSpec)) return TRUE;
                    }
                    pszFile++;
                }
                return FALSE;
            }
            while (*pszFile) {
                if (shlw_match_single_w(pszFile, pszSpec)) return TRUE;
                pszFile++;
            }
            return FALSE;
        } else {
            if (ChrCmpIW(*pszFile, *pszSpec)) return FALSE;
            pszFile++;
            pszSpec++;
        }
    }
    while (*pszSpec == L'*') pszSpec++;
    return (*pszFile == 0 && (*pszSpec == 0 || *pszSpec == L';')) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PathMatchSpecA(LPCSTR pszFile, LPCSTR pszSpec)
{
    if (!pszFile || !pszSpec) return FALSE;
    while (*pszSpec) {
        if (shlw_match_single_a(pszFile, pszSpec)) return TRUE;
        while (*pszSpec && *pszSpec != ';') pszSpec++;
        if (*pszSpec == ';') pszSpec++;
    }
    return FALSE;
}

WASM_EXPORT BOOL PathMatchSpecW(LPCWSTR pszFile, LPCWSTR pszSpec)
{
    if (!pszFile || !pszSpec) return FALSE;
    while (*pszSpec) {
        if (shlw_match_single_w(pszFile, pszSpec)) return TRUE;
        while (*pszSpec && *pszSpec != L';') pszSpec++;
        if (*pszSpec == L';') pszSpec++;
    }
    return FALSE;
}

/* ============================================================================
 * 3. URL & hash routines (shell/shlwapi/urlpars.cpp)
 * ============================================================================ */

/* Exact NT 5.1 urlpars.cpp Translate[256] Pearson hash table */
static const BYTE g_hash_translate[256] = {
    1, 14,110, 25, 97,174,132,119,138,170,125,118, 27,233,140, 51,
    87,197,177,107,234,169, 56, 68, 30,  7,173, 73,188, 40, 36, 65,
    49,213,104,190, 57,211,148,223, 48,115, 15,  2, 67,186,210, 28,
    12,181,103, 70, 22, 58, 75, 78,183,167,238,157,124,147,172,144,
    176,161,141, 86, 60, 66,128, 83,156,241, 79, 46,168,198, 41,254,
    178, 85,253,237,250,154,133, 88, 35,206, 95,116,252,192, 54,221,
    102,218,255,240, 82,106,158,201, 61,  3, 89,  9, 42,155,159, 93,
    166, 80, 50, 34,175,195,100, 99, 26,150, 16,145,  4, 33,  8,189,
    121, 64, 77, 72,208,245,130,122,143, 55,105,134, 29,164,185,194,
    193,239,101,242,  5,171,126, 11, 74, 59,137,228,108,191,232,139,
    6, 24, 81, 20,127, 17, 91, 92,251,151,225,207, 21, 98,113,112,
    84,226, 18,214,199,187, 13, 32, 94,220,224,212,247,204,196, 43,
    249,236, 45,244,111,182,153,136,129, 90,217,202, 19,165,231, 71,
    230,142, 96,227, 62,179,246,114,162, 53,160,215,205,180, 47,109,
    44, 38, 31,149,135,  0,216, 52, 63, 23, 37, 69, 39,117,146,184,
    163,200,222,235,248,243,219, 10,152,131,123,229,203, 76,120,209
};

static void shlw_hash_data(const BYTE *pbData, DWORD cbData, LPBYTE pbHash, DWORD cbHash)
{
    for (DWORD i = cbHash; i-- > 0;) {
        pbHash[i] = (BYTE)i;
    }
    for (DWORD j = cbData; j-- > 0;) {
        for (DWORD i = cbHash; i-- > 0;) {
            pbHash[i] = g_hash_translate[pbHash[i] ^ pbData[j]];
        }
    }
}

WASM_EXPORT HRESULT HashData(LPBYTE pbData, DWORD cbData, LPBYTE pbHash, DWORD cbHash)
{
    if (!pbData || !pbHash) return E_INVALIDARG;
    shlw_hash_data(pbData, cbData, pbHash, cbHash);
    return S_OK;
}

WASM_EXPORT HRESULT UrlHashA(LPCSTR psz, LPBYTE pb, DWORD cb)
{
    if (!psz || !pb) return E_INVALIDARG;
    shlw_hash_data((const BYTE *)psz, shlw_strlen_a(psz), pb, cb);
    return S_OK;
}

WASM_EXPORT HRESULT UrlHashW(LPCWSTR psz, LPBYTE pb, DWORD cb)
{
    if (!psz || !pb) return E_INVALIDARG;
    shlw_hash_data((const BYTE *)psz, shlw_strlen_w(psz) * sizeof(WCHAR), pb, cb);
    return S_OK;
}

static BOOL shlw_scheme_eq_a(LPCSTR url, LPCSTR scheme, uint32_t len)
{
    return (StrCmpNIA(url, scheme, (int)len) == 0 && url[len] == ':') ? TRUE : FALSE;
}

static BOOL shlw_scheme_eq_w(LPCWSTR url, LPCSTR scheme, uint32_t len)
{
    for (uint32_t i = 0; i < len; i++) {
        if (shlw_tolower_w(url[i]) != shlw_tolower_a((BYTE)scheme[i])) return FALSE;
    }
    return (url[len] == L':') ? TRUE : FALSE;
}

WASM_EXPORT BOOL UrlIsA(LPCSTR pszURL, int urlIs)
{
    if (!pszURL || !*pszURL) return FALSE;
    switch (urlIs) {
        case URLIS_URL:
            return PathIsURLA(pszURL);
        case URLIS_FILEURL:
            return shlw_scheme_eq_a(pszURL, "file", 4);
        case URLIS_OPAQUE:
            return (shlw_scheme_eq_a(pszURL, "javascript", 10) ||
                    shlw_scheme_eq_a(pszURL, "vbscript", 8) ||
                    shlw_scheme_eq_a(pszURL, "mailto", 6) ||
                    shlw_scheme_eq_a(pszURL, "about", 5)) ? TRUE : FALSE;
        case URLIS_NOHISTORY:
            return (shlw_scheme_eq_a(pszURL, "javascript", 10) ||
                    shlw_scheme_eq_a(pszURL, "vbscript", 8) ||
                    shlw_scheme_eq_a(pszURL, "about", 5)) ? TRUE : FALSE;
        case URLIS_HASQUERY:
            return (StrChrA(pszURL, '?') != NULL) ? TRUE : FALSE;
        case URLIS_DIRECTORY: {
            uint32_t len = shlw_strlen_a(pszURL);
            return (len > 0 && pszURL[len - 1] == '/') ? TRUE : FALSE;
        }
        case URLIS_APPLIABLE:
            return PathIsURLA(pszURL);
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL UrlIsW(LPCWSTR pszURL, int urlIs)
{
    if (!pszURL || !*pszURL) return FALSE;
    switch (urlIs) {
        case URLIS_URL:
            return PathIsURLW(pszURL);
        case URLIS_FILEURL:
            return shlw_scheme_eq_w(pszURL, "file", 4);
        case URLIS_OPAQUE:
            return (shlw_scheme_eq_w(pszURL, "javascript", 10) ||
                    shlw_scheme_eq_w(pszURL, "vbscript", 8) ||
                    shlw_scheme_eq_w(pszURL, "mailto", 6) ||
                    shlw_scheme_eq_w(pszURL, "about", 5)) ? TRUE : FALSE;
        case URLIS_NOHISTORY:
            return (shlw_scheme_eq_w(pszURL, "javascript", 10) ||
                    shlw_scheme_eq_w(pszURL, "vbscript", 8) ||
                    shlw_scheme_eq_w(pszURL, "about", 5)) ? TRUE : FALSE;
        case URLIS_HASQUERY:
            return (StrChrW(pszURL, L'?') != NULL) ? TRUE : FALSE;
        case URLIS_DIRECTORY: {
            uint32_t len = shlw_strlen_w(pszURL);
            return (len > 0 && pszURL[len - 1] == L'/') ? TRUE : FALSE;
        }
        case URLIS_APPLIABLE:
            return PathIsURLW(pszURL);
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL UrlIsOpaqueA(LPCSTR pszURL)
{
    return UrlIsA(pszURL, URLIS_OPAQUE);
}

WASM_EXPORT BOOL UrlIsOpaqueW(LPCWSTR pszURL)
{
    return UrlIsW(pszURL, URLIS_OPAQUE);
}

WASM_EXPORT BOOL UrlIsNoHistoryA(LPCSTR pszURL)
{
    return UrlIsA(pszURL, URLIS_NOHISTORY);
}

WASM_EXPORT BOOL UrlIsNoHistoryW(LPCWSTR pszURL)
{
    return UrlIsW(pszURL, URLIS_NOHISTORY);
}

WASM_EXPORT LPCSTR UrlGetLocationA(LPCSTR pszURL)
{
    if (!pszURL || !PathIsURLA(pszURL) || UrlIsOpaqueA(pszURL)) return NULL;
    return StrChrA(pszURL, '#');
}

WASM_EXPORT LPCWSTR UrlGetLocationW(LPCWSTR wzURL)
{
    if (!wzURL || !PathIsURLW(wzURL) || UrlIsOpaqueW(wzURL)) return NULL;
    return StrChrW(wzURL, L'#');
}

WASM_EXPORT int UrlCompareA(LPCSTR psz1, LPCSTR psz2, BOOL fIgnoreSlash)
{
    if (!psz1 && !psz2) return 0;
    if (!psz1) return -1;
    if (!psz2) return 1;
    uint32_t l1 = shlw_strlen_a(psz1);
    uint32_t l2 = shlw_strlen_a(psz2);
    if (fIgnoreSlash) {
        if (l1 > 0 && psz1[l1 - 1] == '/') l1--;
        if (l2 > 0 && psz2[l2 - 1] == '/') l2--;
    }
    uint32_t minL = (l1 < l2) ? l1 : l2;
    int r = StrCmpNA(psz1, psz2, (int)minL);
    if (r != 0) return r;
    if (l1 < l2) return -1;
    if (l1 > l2) return 1;
    return 0;
}

WASM_EXPORT int UrlCompareW(LPCWSTR psz1, LPCWSTR psz2, BOOL fIgnoreSlash)
{
    if (!psz1 && !psz2) return 0;
    if (!psz1) return -1;
    if (!psz2) return 1;
    uint32_t l1 = shlw_strlen_w(psz1);
    uint32_t l2 = shlw_strlen_w(psz2);
    if (fIgnoreSlash) {
        if (l1 > 0 && psz1[l1 - 1] == L'/') l1--;
        if (l2 > 0 && psz2[l2 - 1] == L'/') l2--;
    }
    uint32_t minL = (l1 < l2) ? l1 : l2;
    int r = StrCmpNW(psz1, psz2, (int)minL);
    if (r != 0) return r;
    if (l1 < l2) return -1;
    if (l1 > l2) return 1;
    return 0;
}

static BOOL shlw_needs_escape(BYTE c, DWORD dwFlags)
{
    if (dwFlags & URL_ESCAPE_SPACES_ONLY) return (c == ' ') ? TRUE : FALSE;
    if (c == '%' && (dwFlags & URL_ESCAPE_PERCENT)) return TRUE;
    if (c <= 0x20u || c >= 0x7Fu) return TRUE;
    if (c == '<' || c == '>' || c == '"' || c == '{' || c == '}' || c == '|' ||
        c == '\\' || c == '^' || c == '`' || c == '[' || c == ']' || c == ' ') {
        return TRUE;
    }
    if ((dwFlags & URL_ESCAPE_SEGMENT_ONLY) && (c == '/' || c == '?' || c == '#')) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT HRESULT UrlEscapeA(LPCSTR pszURL, LPSTR pszEscaped, DWORD *pcchEscaped, DWORD dwFlags)
{
    static const CHAR hex[] = "0123456789ABCDEF";
    if (!pszURL || !pszEscaped || !pcchEscaped || *pcchEscaped == 0) return E_INVALIDARG;
    DWORD cap = *pcchEscaped;
    DWORD out = 0;
    for (LPCSTR p = pszURL; *p; p++) {
        BYTE c = (BYTE)*p;
        if (shlw_needs_escape(c, dwFlags)) {
            if (out + 3 >= cap) {
                *pcchEscaped = out + 4;
                return E_POINTER;
            }
            pszEscaped[out++] = '%';
            pszEscaped[out++] = hex[(c >> 4) & 0xFu];
            pszEscaped[out++] = hex[c & 0xFu];
        } else {
            if (out + 1 >= cap) {
                *pcchEscaped = out + 2;
                return E_POINTER;
            }
            pszEscaped[out++] = (CHAR)c;
        }
    }
    pszEscaped[out] = 0;
    *pcchEscaped = out;
    return S_OK;
}

WASM_EXPORT HRESULT UrlEscapeW(LPCWSTR pszURL, LPWSTR pszEscaped, DWORD *pcchEscaped, DWORD dwFlags)
{
    static const CHAR hex[] = "0123456789ABCDEF";
    if (!pszURL || !pszEscaped || !pcchEscaped || *pcchEscaped == 0) return E_INVALIDARG;
    DWORD cap = *pcchEscaped;
    DWORD out = 0;
    for (LPCWSTR p = pszURL; *p; p++) {
        WCHAR wc = *p;
        if (wc <= 0xFFu && shlw_needs_escape((BYTE)wc, dwFlags)) {
            if (out + 3 >= cap) {
                *pcchEscaped = out + 4;
                return E_POINTER;
            }
            pszEscaped[out++] = L'%';
            pszEscaped[out++] = (WCHAR)hex[(wc >> 4) & 0xFu];
            pszEscaped[out++] = (WCHAR)hex[wc & 0xFu];
        } else {
            if (out + 1 >= cap) {
                *pcchEscaped = out + 2;
                return E_POINTER;
            }
            pszEscaped[out++] = wc;
        }
    }
    pszEscaped[out] = 0;
    *pcchEscaped = out;
    return S_OK;
}

WASM_EXPORT HRESULT UrlUnescapeA(LPSTR pszURL, LPSTR pszUnescaped, DWORD *pcchUnescaped, DWORD dwFlags)
{
    if (!pszURL) return E_INVALIDARG;
    LPSTR dst = (dwFlags & URL_UNESCAPE_INPLACE) ? pszURL : pszUnescaped;
    DWORD cap = (dwFlags & URL_UNESCAPE_INPLACE) ? (shlw_strlen_a(pszURL) + 1) : (pcchUnescaped ? *pcchUnescaped : 0);
    if (!dst || cap == 0) return E_INVALIDARG;

    DWORD out = 0;
    LPCSTR p = pszURL;
    while (*p) {
        if (out + 1 >= cap) {
            if (pcchUnescaped) *pcchUnescaped = out + 2;
            return E_POINTER;
        }
        if (p[0] == '%' && p[1] && p[2]) {
            int hi = shlw_hexval_a((BYTE)p[1]);
            int lo = shlw_hexval_a((BYTE)p[2]);
            if (hi >= 0 && lo >= 0) {
                dst[out++] = (CHAR)((hi << 4) | lo);
                p += 3;
                continue;
            }
        }
        dst[out++] = *p++;
    }
    dst[out] = 0;
    if (pcchUnescaped) *pcchUnescaped = out;
    return S_OK;
}

WASM_EXPORT HRESULT UrlUnescapeW(LPWSTR pszURL, LPWSTR pszUnescaped, DWORD *pcchUnescaped, DWORD dwFlags)
{
    if (!pszURL) return E_INVALIDARG;
    LPWSTR dst = (dwFlags & URL_UNESCAPE_INPLACE) ? pszURL : pszUnescaped;
    DWORD cap = (dwFlags & URL_UNESCAPE_INPLACE) ? (shlw_strlen_w(pszURL) + 1) : (pcchUnescaped ? *pcchUnescaped : 0);
    if (!dst || cap == 0) return E_INVALIDARG;

    DWORD out = 0;
    LPCWSTR p = pszURL;
    while (*p) {
        if (out + 1 >= cap) {
            if (pcchUnescaped) *pcchUnescaped = out + 2;
            return E_POINTER;
        }
        if (p[0] == L'%' && p[1] && p[2]) {
            int hi = shlw_hexval_w(p[1]);
            int lo = shlw_hexval_w(p[2]);
            if (hi >= 0 && lo >= 0) {
                dst[out++] = (WCHAR)((hi << 4) | lo);
                p += 3;
                continue;
            }
        }
        dst[out++] = *p++;
    }
    dst[out] = 0;
    if (pcchUnescaped) *pcchUnescaped = out;
    return S_OK;
}

/* ============================================================================
 * 4. Color conversion routines (shell/shlwapi/color.c)
 * ============================================================================ */

WASM_EXPORT void ColorRGBToHLS(COLORREF clrRGB, WORD *pwHue, WORD *pwLuminance, WORD *pwSaturation)
{
    int R = GET_R(clrRGB);
    int G = GET_G(clrRGB);
    int B = GET_B(clrRGB);

    int cMax = R > G ? (R > B ? R : B) : (G > B ? G : B);
    int cMin = R < G ? (R < B ? R : B) : (G < B ? G : B);
    DWORD cSum = (DWORD)(cMax + cMin);
    int L = (int)(((cSum * (DWORD)COLOR_HLSMAX) + (DWORD)COLOR_RGBMAX) / (2u * (DWORD)COLOR_RGBMAX));

    int H, S;
    int cDif = cMax - cMin;
    if (!cDif) {
        S = 0;
        H = COLOR_UNDEF;
    } else {
        if (L <= (COLOR_HLSMAX / 2)) {
            S = (int)((((DWORD)cDif * (DWORD)COLOR_HLSMAX) + (cSum / 2u)) / cSum);
        } else {
            DWORD denom = 2u * (DWORD)COLOR_RGBMAX - cSum;
            S = (int)((((DWORD)cDif * (DWORD)COLOR_HLSMAX) + (denom / 2u)) / denom);
        }
        int Rdelta = (int)((((DWORD)(cMax - R) * (DWORD)(COLOR_HLSMAX / 6)) + ((DWORD)cDif / 2u)) / (DWORD)cDif);
        int Gdelta = (int)((((DWORD)(cMax - G) * (DWORD)(COLOR_HLSMAX / 6)) + ((DWORD)cDif / 2u)) / (DWORD)cDif);
        int Bdelta = (int)((((DWORD)(cMax - B) * (DWORD)(COLOR_HLSMAX / 6)) + ((DWORD)cDif / 2u)) / (DWORD)cDif);

        if (R == cMax) {
            H = Bdelta - Gdelta;
        } else if (G == cMax) {
            H = (COLOR_HLSMAX / 3) + Rdelta - Bdelta;
        } else {
            H = ((2 * COLOR_HLSMAX) / 3) + Gdelta - Rdelta;
        }
        if (H < 0) H += COLOR_HLSMAX;
        if (H > COLOR_HLSMAX) H -= COLOR_HLSMAX;
    }

    if (pwHue) *pwHue = (WORD)H;
    if (pwLuminance) *pwLuminance = (WORD)L;
    if (pwSaturation) *pwSaturation = (WORD)S;
}

static WORD shlw_hue_to_rgb(WORD n1, WORD n2, WORD hue)
{
    if (hue > COLOR_HLSMAX) hue = (WORD)(hue - COLOR_HLSMAX);
    if (hue < (COLOR_HLSMAX / 6)) {
        return (WORD)(n1 + (((n2 - n1) * hue + (COLOR_HLSMAX / 12)) / (COLOR_HLSMAX / 6)));
    }
    if (hue < (COLOR_HLSMAX / 2)) {
        return n2;
    }
    if (hue < ((COLOR_HLSMAX * 2) / 3)) {
        return (WORD)(n1 + (((n2 - n1) * (((COLOR_HLSMAX * 2) / 3) - hue) + (COLOR_HLSMAX / 12)) / (COLOR_HLSMAX / 6)));
    }
    return n1;
}

WASM_EXPORT COLORREF ColorHLSToRGB(WORD wHue, WORD wLuminance, WORD wSaturation)
{
    WORD R, G, B;
    if (wSaturation == 0) {
        R = G = B = (WORD)((wLuminance * COLOR_RGBMAX) / COLOR_HLSMAX);
        if (wHue != COLOR_UNDEF) {
            R = G = B = 0;
        }
    } else {
        WORD Magic2;
        if (wLuminance <= (COLOR_HLSMAX / 2)) {
            Magic2 = (WORD)((wLuminance * ((DWORD)COLOR_HLSMAX + wSaturation) + (COLOR_HLSMAX / 2)) / COLOR_HLSMAX);
        } else {
            Magic2 = (WORD)(wLuminance + wSaturation - (WORD)(((wLuminance * wSaturation) + (DWORD)(COLOR_HLSMAX / 2)) / COLOR_HLSMAX));
        }
        WORD Magic1 = (WORD)(2 * wLuminance - Magic2);

        R = (WORD)(((shlw_hue_to_rgb(Magic1, Magic2, (WORD)(wHue + (WORD)(COLOR_HLSMAX / 3))) * (DWORD)COLOR_RGBMAX) + (COLOR_HLSMAX / 2)) / (WORD)COLOR_HLSMAX);
        G = (WORD)(((shlw_hue_to_rgb(Magic1, Magic2, wHue) * (DWORD)COLOR_RGBMAX) + (COLOR_HLSMAX / 2)) / (WORD)COLOR_HLSMAX);
        B = (WORD)(((shlw_hue_to_rgb(Magic1, Magic2, (WORD)(wHue - (WORD)(COLOR_HLSMAX / 3))) * (DWORD)COLOR_RGBMAX) + (COLOR_HLSMAX / 2)) / (WORD)COLOR_HLSMAX);
    }
    return RGB_VAL(R, G, B);
}

WASM_EXPORT COLORREF ColorAdjustLuma(COLORREF clrRGB, int n, BOOL fScale)
{
    if (n == 0) return clrRGB;
    WORD H = 0, L = 0, S = 0;
    ColorRGBToHLS(clrRGB, &H, &L, &S);
    if (fScale) {
        if (n > 0) {
            return ColorHLSToRGB(H, (WORD)(((LONG)L * (1000 - n) + (COLOR_RANGE + 1) * n) / 1000), S);
        }
        return ColorHLSToRGB(H, (WORD)(((LONG)L * (n + 1000)) / 1000), S);
    }
    int newL = (int)L + (int)((LONG)n * COLOR_RANGE / 1000);
    if (newL < 0) newL = 0;
    if (newL > COLOR_HLSMAX) newL = COLOR_HLSMAX;
    return ColorHLSToRGB(H, (WORD)newL, S);
}
