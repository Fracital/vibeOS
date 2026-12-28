/*
 * NT 5.1 (Windows XP) user32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - windows/core/ntuser/rtl/rect.c:
 *       SetRect, SetRectEmpty, CopyRect, CopyInflateRect, CopyOffsetRect,
 *       IsRectEmpty, PtInRect, OffsetRect, InflateRect, IntersectRect,
 *       UnionRect, EqualRect, SubtractRect, RECTFromSIZERECT, SIZERECTFromRECT
 *   - windows/core/ntuser/rtl/random.c:
 *       FindCharPosition, wcsncpycch, strncpycch
 *   - windows/core/ntuser/client/strings.c:
 *       CharLowerA, CharUpperA, CharNextA, CharPrevA, CharNextExA,
 *       CharPrevExA, CharLowerBuffA, CharUpperBuffA, IsCharLowerA,
 *       IsCharUpperA, IsCharAlphaA, IsCharAlphaNumericA
 *   - windows/core/ntuser/client/wstrings.c:
 *       CharLowerW, CharUpperW, CharNextW, CharPrevW, CharLowerBuffW,
 *       CharUpperBuffW, IsCharLowerW, IsCharUpperW, IsCharAlphaW,
 *       IsCharAlphaNumericW
 *   - windows/core/ntuser/client/wsprintf.c:
 *       SP_PutNumber, SP_Reverse, SP_GetFmtValue, SP_GetFmtValueW,
 *       wvsprintfA, wsprintfA, SP_PutNumberW, SP_ReverseW,
 *       wvsprintfW, wsprintfW
 *
 * Public API export names verified against
 * windows/core/ntuser/client/user32.def.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stdarg.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int64_t  LONG64;
typedef uint64_t ULONG64;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT, *LPRECT;

typedef const RECT *LPCRECT;

typedef struct {
    LONG x;
    LONG y;
} POINT, *LPPOINT;

typedef struct {
    LONG x;
    LONG y;
    LONG cx;
    LONG cy;
} SIZERECT, *PSIZERECT;

typedef const SIZERECT *PCSIZERECT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define u32_min(a, b) ((a) < (b) ? (a) : (b))
#define u32_max(a, b) ((a) > (b) ? (a) : (b))

/* Matches NT 5.1 user.h IS_PTR check (high word non-zero) */
#define IS_PTR(p) ((((uintptr_t)(p)) & ~((uintptr_t)0xFFFFu)) != 0u)

/* Matches NT 5.1 wsprintf.c WSPRINTF_LIMIT (maximum 1024 chars incl. NUL) */
#define WSPRINTF_LIMIT 1024

/* Matches NT 5.1 strings.c / wstrings.c Latin-1 (CP-1252) defines */
#define LATIN_CAPITAL_LETTER_A_GRAVE   0xC0u
#define LATIN_CAPITAL_LETTER_THORN     0xDEu
#define LATIN_SMALL_LETTER_SHARP_S     0xDFu
#define LATIN_SMALL_LETTER_Y_DIAERESIS 0xFFu
#define MULTIPLICATION_SIGN            0xD7u
#define DIVISION_SIGN                  0xF7u
#define IS_UNICODE_BLK1(wch)           ((DWORD)(wch) <= 0x00FFu)

/* ============================================================================
 * 1. Rectangle manipulation APIs (windows/core/ntuser/rtl/rect.c)
 * ============================================================================ */

#define VALIDATERECT(prc, retval) if ((prc) == NULL) return (retval)

WASM_EXPORT BOOL SetRectEmpty(LPRECT prc)
{
    VALIDATERECT(prc, FALSE);

    prc->left = 0;
    prc->top = 0;
    prc->right = 0;
    prc->bottom = 0;
    return TRUE;
}

WASM_EXPORT BOOL SetRect(LPRECT prc, int left, int top, int right, int bottom)
{
    VALIDATERECT(prc, FALSE);

    prc->left = left;
    prc->top = top;
    prc->right = right;
    prc->bottom = bottom;
    return TRUE;
}

WASM_EXPORT BOOL CopyRect(LPRECT prcDst, LPCRECT prcSrc)
{
    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc, FALSE);

    *prcDst = *prcSrc;
    return TRUE;
}

WASM_EXPORT BOOL CopyInflateRect(LPRECT prcDst, LPCRECT prcSrc, int cx, int cy)
{
    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc, FALSE);

    prcDst->left   = prcSrc->left   - cx;
    prcDst->right  = prcSrc->right  + cx;
    prcDst->top    = prcSrc->top    - cy;
    prcDst->bottom = prcSrc->bottom + cy;
    return TRUE;
}

WASM_EXPORT BOOL CopyOffsetRect(LPRECT prcDst, LPCRECT prcSrc, int cx, int cy)
{
    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc, FALSE);

    prcDst->left   = prcSrc->left   + cx;
    prcDst->right  = prcSrc->right  + cx;
    prcDst->top    = prcSrc->top    + cy;
    prcDst->bottom = prcSrc->bottom + cy;
    return TRUE;
}

WASM_EXPORT BOOL IsRectEmpty(LPCRECT prc)
{
    VALIDATERECT(prc, TRUE);

    return ((prc->left >= prc->right) || (prc->top >= prc->bottom)) ? TRUE : FALSE;
}

WASM_EXPORT BOOL PtInRect(LPCRECT prc, POINT pt)
{
    VALIDATERECT(prc, FALSE);

    return ((pt.x >= prc->left) && (pt.x < prc->right) &&
            (pt.y >= prc->top)  && (pt.y < prc->bottom)) ? TRUE : FALSE;
}

WASM_EXPORT BOOL OffsetRect(LPRECT prc, int cx, int cy)
{
    VALIDATERECT(prc, FALSE);

    prc->left   += cx;
    prc->right  += cx;
    prc->bottom += cy;
    prc->top    += cy;
    return TRUE;
}

WASM_EXPORT BOOL InflateRect(LPRECT prc, int cx, int cy)
{
    VALIDATERECT(prc, FALSE);

    prc->left   -= cx;
    prc->right  += cx;
    prc->top    -= cy;
    prc->bottom += cy;
    return TRUE;
}

WASM_EXPORT BOOL IntersectRect(LPRECT prcDst, LPCRECT prcSrc1, LPCRECT prcSrc2)
{
    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc1, FALSE);
    VALIDATERECT(prcSrc2, FALSE);

    prcDst->left  = u32_max(prcSrc1->left, prcSrc2->left);
    prcDst->right = u32_min(prcSrc1->right, prcSrc2->right);

    if (prcDst->left < prcDst->right) {
        prcDst->top    = u32_max(prcSrc1->top, prcSrc2->top);
        prcDst->bottom = u32_min(prcSrc1->bottom, prcSrc2->bottom);

        if (prcDst->top < prcDst->bottom) {
            return TRUE;
        }
    }

    SetRectEmpty(prcDst);
    return FALSE;
}

WASM_EXPORT BOOL UnionRect(LPRECT prcDst, LPCRECT prcSrc1, LPCRECT prcSrc2)
{
    BOOL frc1Empty, frc2Empty;

    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc1, FALSE);
    VALIDATERECT(prcSrc2, FALSE);

    frc1Empty = (prcSrc1->left >= prcSrc1->right) || (prcSrc1->top >= prcSrc1->bottom);
    frc2Empty = (prcSrc2->left >= prcSrc2->right) || (prcSrc2->top >= prcSrc2->bottom);

    if (frc1Empty && frc2Empty) {
        SetRectEmpty(prcDst);
        return FALSE;
    }

    if (frc1Empty) {
        *prcDst = *prcSrc2;
        return TRUE;
    }

    if (frc2Empty) {
        *prcDst = *prcSrc1;
        return TRUE;
    }

    prcDst->left   = u32_min(prcSrc1->left,   prcSrc2->left);
    prcDst->top    = u32_min(prcSrc1->top,    prcSrc2->top);
    prcDst->right  = u32_max(prcSrc1->right,  prcSrc2->right);
    prcDst->bottom = u32_max(prcSrc1->bottom, prcSrc2->bottom);
    return TRUE;
}

WASM_EXPORT BOOL EqualRect(LPCRECT prc1, LPCRECT prc2)
{
    VALIDATERECT(prc1, FALSE);
    VALIDATERECT(prc2, FALSE);

    return (prc1->left   == prc2->left  &&
            prc1->top    == prc2->top   &&
            prc1->right  == prc2->right &&
            prc1->bottom == prc2->bottom) ? TRUE : FALSE;
}

WASM_EXPORT BOOL SubtractRect(LPRECT prcDst, LPCRECT prcSrc1, LPCRECT prcSrc2)
{
    int cSidesOut;
    BOOL fIntersect;
    RECT rcInt;

    VALIDATERECT(prcDst, FALSE);
    VALIDATERECT(prcSrc1, FALSE);
    VALIDATERECT(prcSrc2, FALSE);

    fIntersect = IntersectRect(&rcInt, prcSrc1, prcSrc2);

    /* Copy after IntersectRect in case prcDst aliases prcSrc2 */
    *prcDst = *prcSrc1;

    if (fIntersect) {
        cSidesOut = 0;
        if (rcInt.left   <= prcSrc1->left)   cSidesOut++;
        if (rcInt.top    <= prcSrc1->top)    cSidesOut++;
        if (rcInt.right  >= prcSrc1->right)  cSidesOut++;
        if (rcInt.bottom >= prcSrc1->bottom) cSidesOut++;

        if (cSidesOut == 4) {
            SetRectEmpty(prcDst);
            return FALSE;
        }

        if (cSidesOut == 3) {
            if (rcInt.left > prcSrc1->left) {
                prcDst->right = rcInt.left;
            } else if (rcInt.right < prcSrc1->right) {
                prcDst->left = rcInt.right;
            } else if (rcInt.top > prcSrc1->top) {
                prcDst->bottom = rcInt.top;
            } else if (rcInt.bottom < prcSrc1->bottom) {
                prcDst->top = rcInt.bottom;
            }
        }
    }

    if ((prcDst->left >= prcDst->right) || (prcDst->top >= prcDst->bottom)) {
        return FALSE;
    }

    return TRUE;
}

WASM_EXPORT void RECTFromSIZERECT(LPRECT prc, PCSIZERECT psrc)
{
    if (!prc || !psrc) return;
    prc->left   = psrc->x;
    prc->top    = psrc->y;
    prc->right  = psrc->x + psrc->cx;
    prc->bottom = psrc->y + psrc->cy;
}

WASM_EXPORT void SIZERECTFromRECT(PSIZERECT psrc, LPCRECT prc)
{
    if (!psrc || !prc) return;
    psrc->x  = prc->left;
    psrc->y  = prc->top;
    psrc->cx = prc->right - prc->left;
    psrc->cy = prc->bottom - prc->top;
}

/* ============================================================================
 * 2. String utility helpers (windows/core/ntuser/rtl/random.c)
 * ============================================================================ */

WASM_EXPORT DWORD FindCharPosition(LPWSTR lpString, WCHAR ch)
{
    DWORD dwPos = 0u;
    if (!lpString) return 0u;

    while (*lpString && *lpString != ch) {
        ++lpString;
        ++dwPos;
    }
    return dwPos;
}

WASM_EXPORT DWORD wcsncpycch(LPWSTR dest, LPCWSTR source, DWORD count)
{
    LPWSTR start = dest;
    if (!dest || !source) return 0u;

    while (count && (*dest++ = *source++)) {
        count--;
    }
    return (DWORD)(dest - start);
}

WASM_EXPORT DWORD strncpycch(LPSTR dest, LPCSTR source, DWORD count)
{
    LPSTR start = dest;
    if (!dest || !source) return 0u;

    while (count && (*dest++ = *source++)) {
        count--;
    }
    return (DWORD)(dest - start);
}

static DWORD u32_strlen_a(LPCSTR s)
{
    DWORD n = 0u;
    if (!s) return 0u;
    while (s[n]) n++;
    return n;
}

static DWORD u32_strlen_w(LPCWSTR s)
{
    DWORD n = 0u;
    if (!s) return 0u;
    while (s[n]) n++;
    return n;
}

/* ============================================================================
 * 3. Character classification & casing (windows/core/ntuser/client/strings.c
 *    and wstrings.c, code page 1252 / Unicode block 1 fallback semantics)
 * ============================================================================ */

static BOOL u32_is_upper_byte(BYTE ch)
{
    if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') return TRUE;
    if (ch >= LATIN_CAPITAL_LETTER_A_GRAVE &&
        ch <= LATIN_CAPITAL_LETTER_THORN &&
        ch != MULTIPLICATION_SIGN) {
        return TRUE;
    }
    return FALSE;
}

static BOOL u32_is_lower_byte(BYTE ch)
{
    if (ch >= (BYTE)'a' && ch <= (BYTE)'z') return TRUE;
    if (ch == LATIN_SMALL_LETTER_SHARP_S || ch == LATIN_SMALL_LETTER_Y_DIAERESIS) {
        return TRUE;
    }
    if (ch >= 0xE0u && ch <= 0xFEu && ch != DIVISION_SIGN) {
        return TRUE;
    }
    return FALSE;
}

static BYTE u32_to_lower_byte(BYTE ch)
{
    if (u32_is_upper_byte(ch)) {
        return (BYTE)(ch + ('a' - 'A'));
    }
    return ch;
}

static BYTE u32_to_upper_byte(BYTE ch)
{
    if (u32_is_lower_byte(ch) &&
        ch != LATIN_SMALL_LETTER_SHARP_S &&
        ch != LATIN_SMALL_LETTER_Y_DIAERESIS) {
        return (BYTE)(ch - ('a' - 'A'));
    }
    return ch;
}

WASM_EXPORT BOOL IsCharLowerA(BYTE cChar)
{
    return u32_is_lower_byte(cChar);
}

WASM_EXPORT BOOL IsCharUpperA(BYTE cChar)
{
    return u32_is_upper_byte(cChar);
}

WASM_EXPORT BOOL IsCharAlphaA(BYTE cChar)
{
    return (u32_is_upper_byte(cChar) || u32_is_lower_byte(cChar)) ? TRUE : FALSE;
}

WASM_EXPORT BOOL IsCharAlphaNumericA(BYTE cChar)
{
    if (cChar >= (BYTE)'0' && cChar <= (BYTE)'9') return TRUE;
    return IsCharAlphaA(cChar);
}

WASM_EXPORT BOOL IsCharLowerW(WCHAR wChar)
{
    if (IS_UNICODE_BLK1(wChar)) {
        return u32_is_lower_byte((BYTE)wChar);
    }
    return FALSE;
}

WASM_EXPORT BOOL IsCharUpperW(WCHAR wChar)
{
    if (IS_UNICODE_BLK1(wChar)) {
        return u32_is_upper_byte((BYTE)wChar);
    }
    return FALSE;
}

WASM_EXPORT BOOL IsCharAlphaW(WCHAR wChar)
{
    if (IS_UNICODE_BLK1(wChar)) {
        return IsCharAlphaA((CHAR)wChar);
    }
    return FALSE;
}

WASM_EXPORT BOOL IsCharAlphaNumericW(WCHAR wChar)
{
    if (IS_UNICODE_BLK1(wChar)) {
        return IsCharAlphaNumericA((CHAR)wChar);
    }
    return FALSE;
}

WASM_EXPORT DWORD CharLowerBuffA(LPSTR psz, DWORD nLength)
{
    DWORD i;
    if (!psz || nLength == 0u) return 0u;

    for (i = 0u; i < nLength; i++) {
        psz[i] = (CHAR)u32_to_lower_byte((BYTE)psz[i]);
    }
    return nLength;
}

WASM_EXPORT DWORD CharUpperBuffA(LPSTR psz, DWORD nLength)
{
    DWORD i;
    if (!psz || nLength == 0u) return 0u;

    for (i = 0u; i < nLength; i++) {
        psz[i] = (CHAR)u32_to_upper_byte((BYTE)psz[i]);
    }
    return nLength;
}

WASM_EXPORT LPSTR CharLowerA(LPSTR psz)
{
    if (psz == NULL) return NULL;
    if (!IS_PTR(psz)) {
        BYTE ch = (BYTE)((uintptr_t)psz & 0xFFu);
        return (LPSTR)(uintptr_t)u32_to_lower_byte(ch);
    }
    CharLowerBuffA(psz, u32_strlen_a(psz) + 1u);
    return psz;
}

WASM_EXPORT LPSTR CharUpperA(LPSTR psz)
{
    if (psz == NULL) return NULL;
    if (!IS_PTR(psz)) {
        BYTE ch = (BYTE)((uintptr_t)psz & 0xFFu);
        return (LPSTR)(uintptr_t)u32_to_upper_byte(ch);
    }
    CharUpperBuffA(psz, u32_strlen_a(psz) + 1u);
    return psz;
}

WASM_EXPORT DWORD CharLowerBuffW(LPWSTR pwsz, DWORD cwch)
{
    DWORD i;
    if (!pwsz || cwch == 0u) return 0u;

    for (i = 0u; i < cwch; i++) {
        if (IS_UNICODE_BLK1(pwsz[i])) {
            pwsz[i] = (WCHAR)u32_to_lower_byte((BYTE)pwsz[i]);
        }
    }
    return cwch;
}

WASM_EXPORT DWORD CharUpperBuffW(LPWSTR pwsz, DWORD cwch)
{
    DWORD i;
    if (!pwsz || cwch == 0u) return 0u;

    for (i = 0u; i < cwch; i++) {
        if (IS_UNICODE_BLK1(pwsz[i])) {
            pwsz[i] = (WCHAR)u32_to_upper_byte((BYTE)pwsz[i]);
        }
    }
    return cwch;
}

WASM_EXPORT LPWSTR CharLowerW(LPWSTR pwsz)
{
    if (pwsz == NULL) return NULL;
    if (!IS_PTR(pwsz)) {
        WCHAR wch = (WCHAR)((uintptr_t)pwsz & 0xFFFFu);
        if (IS_UNICODE_BLK1(wch)) {
            wch = (WCHAR)u32_to_lower_byte((BYTE)wch);
        }
        return (LPWSTR)(uintptr_t)wch;
    }
    CharLowerBuffW(pwsz, u32_strlen_w(pwsz) + 1u);
    return pwsz;
}

WASM_EXPORT LPWSTR CharUpperW(LPWSTR pwsz)
{
    if (pwsz == NULL) return NULL;
    if (!IS_PTR(pwsz)) {
        WCHAR wch = (WCHAR)((uintptr_t)pwsz & 0xFFFFu);
        if (IS_UNICODE_BLK1(wch)) {
            wch = (WCHAR)u32_to_upper_byte((BYTE)wch);
        }
        return (LPWSTR)(uintptr_t)wch;
    }
    CharUpperBuffW(pwsz, u32_strlen_w(pwsz) + 1u);
    return pwsz;
}

WASM_EXPORT LPSTR CharNextA(LPCSTR lpCurrentChar)
{
    if (!lpCurrentChar) return NULL;
    if (*lpCurrentChar) {
        lpCurrentChar++;
    }
    return (LPSTR)lpCurrentChar;
}

WASM_EXPORT LPSTR CharPrevA(LPCSTR lpStart, LPCSTR lpCurrentChar)
{
    if (lpCurrentChar > lpStart) {
        lpCurrentChar--;
    }
    return (LPSTR)lpCurrentChar;
}

WASM_EXPORT LPSTR CharNextExA(WORD CodePage, LPCSTR lpCurrentChar, DWORD dwFlags)
{
    (void)CodePage;
    (void)dwFlags;
    if (lpCurrentChar == NULL) {
        return NULL;
    }
    if (*lpCurrentChar) {
        lpCurrentChar++;
    }
    return (LPSTR)lpCurrentChar;
}

WASM_EXPORT LPSTR CharPrevExA(WORD CodePage, LPCSTR lpStart, LPCSTR lpCurrentChar, DWORD dwFlags)
{
    (void)CodePage;
    (void)dwFlags;
    if (lpCurrentChar > lpStart) {
        lpCurrentChar--;
    }
    return (LPSTR)lpCurrentChar;
}

WASM_EXPORT LPWSTR CharNextW(LPCWSTR lpwCurrentChar)
{
    if (!lpwCurrentChar) return NULL;
    if (*lpwCurrentChar) {
        lpwCurrentChar++;
    }
    return (LPWSTR)lpwCurrentChar;
}

WASM_EXPORT LPWSTR CharPrevW(LPCWSTR lpwStart, LPCWSTR lpwCurrentChar)
{
    if (lpwCurrentChar > lpwStart) {
        lpwCurrentChar--;
    }
    return (LPWSTR)lpwCurrentChar;
}

/* ============================================================================
 * 4. Formatted string routines (windows/core/ntuser/client/wsprintf.c)
 * ============================================================================ */

#define out_a(c) do { if (cchLimit > 1) { *lpOut++ = (c); cchLimit--; } else { goto errorout; } } while (0)
#define out_w(c) do { if (cchLimit > 1) { *lpOut++ = (c); cchLimit--; } else { goto errorout; } } while (0)

WASM_EXPORT int SP_PutNumber(LPSTR lpstr, ULONG64 n, int limit, DWORD radix, int uppercase)
{
    DWORD mod;
    int count = 0;
    int bias = uppercase ? ('A' - '0' - 10) : ('a' - '0' - 10);

    if (radix < 2u || radix > 36u || !lpstr) {
        return 0;
    }

    if (count < limit) {
        do {
            mod = (DWORD)(n % radix);
            n /= radix;

            mod += '0';
            if (mod > '9') {
                mod += (DWORD)bias;
            }
            *lpstr++ = (CHAR)mod;
            count++;
        } while ((count < limit) && n);
    }

    return count;
}

WASM_EXPORT void SP_Reverse(LPSTR lpFirst, LPSTR lpLast)
{
    CHAR ch;
    while (lpLast > lpFirst) {
        ch = *lpFirst;
        *lpFirst++ = *lpLast;
        *lpLast-- = ch;
    }
}

WASM_EXPORT LPCSTR SP_GetFmtValue(LPCSTR lpch, int *lpw)
{
    int ii = 0;
    while (*lpch >= '0' && *lpch <= '9') {
        ii *= 10;
        ii += (int)(*lpch - '0');
        lpch++;
    }
    *lpw = ii;
    return lpch;
}

WASM_EXPORT int SP_PutNumberW(LPWSTR lpstr, ULONG64 n, int limit, DWORD radix, int uppercase)
{
    DWORD mod;
    int count = 0;
    int bias = uppercase ? ('A' - '0' - 10) : ('a' - '0' - 10);

    if (radix < 2u || radix > 36u || !lpstr) {
        return 0;
    }

    if (count < limit) {
        do {
            mod = (DWORD)(n % radix);
            n /= radix;

            mod += '0';
            if (mod > '9') {
                mod += (DWORD)bias;
            }
            *lpstr++ = (WCHAR)mod;
            count++;
        } while ((count < limit) && n);
    }

    return count;
}

WASM_EXPORT void SP_ReverseW(LPWSTR lpFirst, LPWSTR lpLast)
{
    WCHAR ch;
    while (lpLast > lpFirst) {
        ch = *lpFirst;
        *lpFirst++ = *lpLast;
        *lpLast-- = ch;
    }
}

WASM_EXPORT LPCWSTR SP_GetFmtValueW(LPCWSTR lpch, int *lpw)
{
    int ii = 0;
    while (*lpch >= (WCHAR)'0' && *lpch <= (WCHAR)'9') {
        ii *= 10;
        ii += (int)(*lpch - (WCHAR)'0');
        lpch++;
    }
    *lpw = ii;
    return lpch;
}

WASM_EXPORT int wvsprintfA(LPSTR lpOut, LPCSTR lpFmt, va_list arglist)
{
    CHAR prefix, fillch;
    int left, width, prec, size, sign, radix, upper, hprefix;
    int cchLimit = WSPRINTF_LIMIT;
    int cch;
    LPSTR lpT;
    LPWSTR pwsz;
    va_list varglist;
    union {
        LONG64 l;
        ULONG64 ul;
        CHAR sz[2];
        WCHAR wsz[2];
    } val;

    if (!lpOut || !lpFmt) return 0;
    va_copy(varglist, arglist);

    while (*lpFmt != 0) {
        if (*lpFmt == '%') {
            left = 0;
            prefix = 0;
            while (*++lpFmt) {
                if (*lpFmt == '-') {
                    left++;
                } else if (*lpFmt == '#') {
                    prefix++;
                } else {
                    break;
                }
            }

            if (*lpFmt == '0') {
                fillch = '0';
                lpFmt++;
            } else {
                fillch = ' ';
            }

            lpFmt = SP_GetFmtValue(lpFmt, &cch);
            width = cch;

            if (*lpFmt == '.') {
                lpFmt = SP_GetFmtValue(++lpFmt, &cch);
                prec = cch;
            } else {
                prec = -1;
            }

            hprefix = 0;
            if (*lpFmt == 'w') {
                size = 2;
                lpFmt++;
            } else if (*lpFmt == 'l') {
                size = 1;
                lpFmt++;
            } else if (*lpFmt == 't') {
                size = 0;
                lpFmt++;
            } else if (*lpFmt == 'I') {
                if (lpFmt[1] == '3' && lpFmt[2] == '2') {
                    size = 1;
                    lpFmt += 3;
                } else if (lpFmt[1] == '6' && lpFmt[2] == '4') {
                    size = 3;
                    lpFmt += 3;
                } else {
                    size = 1;
                    lpFmt++;
                }
            } else {
                size = 0;
                if (*lpFmt == 'h') {
                    lpFmt++;
                    hprefix = 1;
                } else if (*lpFmt == 'i' || *lpFmt == 'd') {
                    size = 1;
                }
            }

            upper = 0;
            sign = 0;
            radix = 10;

            switch (*lpFmt) {
            case 0:
                goto errorout;

            case 'i':
            case 'd':
                sign++;
                /* fall through */
            case 'u':
                prefix = 0;
donumeric:
                if (left || prec >= 0) {
                    fillch = ' ';
                }

                if (size == 3) {
                    val.l = va_arg(varglist, LONG64);
                } else if (size) {
                    val.l = (LONG64)va_arg(varglist, LONG);
                } else if (sign) {
                    val.l = (LONG64)(int16_t)va_arg(varglist, int);
                } else {
                    val.ul = (ULONG64)va_arg(varglist, UINT);
                }

                if (sign && val.l < 0) {
                    val.ul = (ULONG64)(-(val.l + 1)) + 1ULL;
                } else {
                    sign = 0;
                }

                if (size != 3) {
                    val.ul &= 0xFFFFFFFFULL;
                }

                lpT = lpOut;
                cch = SP_PutNumber(lpOut, val.ul, cchLimit - 1, (DWORD)radix, upper);
                cchLimit -= cch;
                if (cchLimit <= 0) {
                    goto errorout;
                }

                lpOut += cch;
                width -= cch;
                prec -= cch;
                if (prec > 0) {
                    width -= prec;
                }

                while (prec-- > 0) {
                    out_a('0');
                }

                if (width > 0 && !left) {
                    if (fillch != '0') {
                        if (sign) {
                            sign = 0;
                            out_a('-');
                            width--;
                        }
                        if (prefix) {
                            out_a(prefix);
                            out_a('0');
                            prefix = 0;
                        }
                    }
                    if (sign) width--;
                    while (width-- > 0) {
                        out_a(fillch);
                    }
                    if (sign) {
                        out_a('-');
                    }
                    if (prefix) {
                        out_a(prefix);
                        out_a('0');
                    }
                    SP_Reverse(lpT, lpOut - 1);
                } else {
                    if (sign) {
                        out_a('-');
                        width--;
                    }
                    if (prefix) {
                        out_a(prefix);
                        out_a('0');
                    }
                    SP_Reverse(lpT, lpOut - 1);
                    while (width-- > 0) {
                        out_a(fillch);
                    }
                }
                break;

            case 'p':
                size = 1;
                if (prec == -1) {
                    prec = 8;
                }
                /* fall through */
            case 'X':
                upper++;
                /* fall through */
            case 'x':
                radix = 16;
                if (prefix) {
                    prefix = upper ? 'X' : 'x';
                }
                goto donumeric;

            case 'C':
                if (!size && !hprefix) {
                    size = 1;
                }
                /* fall through */
            case 'c':
                if (size) {
                    WCHAR wch = (WCHAR)va_arg(varglist, UINT);
                    val.sz[0] = (CHAR)(wch <= 0xFFu ? wch : '?');
                } else {
                    val.sz[0] = (CHAR)va_arg(varglist, int);
                }
                val.sz[1] = 0;
                lpT = val.sz;
                cch = 1;
                goto emit_str_a;

            case 'S':
                if (!size && !hprefix) {
                    size = 1;
                }
                /* fall through */
            case 's':
                if (size) {
                    pwsz = va_arg(varglist, LPWSTR);
                    cch = pwsz ? (int)u32_strlen_w(pwsz) : 0;
                    if (prec >= 0 && cch > prec) cch = prec;
                    width -= cch;
                    if (!left) {
                        while (width-- > 0) out_a(fillch);
                    }
                    while (cch-- > 0) {
                        WCHAR wch = *pwsz++;
                        out_a((CHAR)(wch <= 0xFFu ? wch : '?'));
                    }
                    if (left) {
                        while (width-- > 0) out_a(fillch);
                    }
                    break;
                } else {
                    lpT = va_arg(varglist, LPSTR);
                    cch = lpT ? (int)u32_strlen_a(lpT) : 0;
                }
emit_str_a:
                if (prec >= 0 && cch > prec) cch = prec;
                width -= cch;
                if (!left) {
                    while (width-- > 0) out_a(fillch);
                }
                while (cch-- > 0) {
                    out_a(*lpT++);
                }
                if (left) {
                    while (width-- > 0) out_a(fillch);
                }
                break;

            default:
normalch_a:
                out_a(*lpFmt);
                break;
            }
        } else {
            goto normalch_a;
        }
        lpFmt++;
    }

errorout:
    va_end(varglist);
    *lpOut = 0;
    return WSPRINTF_LIMIT - cchLimit;
}

WASM_EXPORT int wsprintfA(LPSTR lpOut, LPCSTR lpFmt, ...)
{
    va_list arglist;
    int ret;
    va_start(arglist, lpFmt);
    ret = wvsprintfA(lpOut, lpFmt, arglist);
    va_end(arglist);
    return ret;
}

WASM_EXPORT int wvsprintfW(LPWSTR lpOut, LPCWSTR lpFmt, va_list arglist)
{
    WCHAR prefix, fillch;
    int left, width, prec, size, sign, radix, upper, hprefix;
    int cchLimit = WSPRINTF_LIMIT;
    int cch;
    LPWSTR lpT;
    LPSTR psz;
    va_list varglist;
    union {
        LONG64 l;
        ULONG64 ul;
        CHAR sz[2];
        WCHAR wsz[2];
    } val;

    if (!lpOut || !lpFmt) return 0;
    va_copy(varglist, arglist);

    while (*lpFmt != 0) {
        if (*lpFmt == (WCHAR)'%') {
            left = 0;
            prefix = 0;
            while (*++lpFmt) {
                if (*lpFmt == (WCHAR)'-') {
                    left++;
                } else if (*lpFmt == (WCHAR)'#') {
                    prefix++;
                } else {
                    break;
                }
            }

            if (*lpFmt == (WCHAR)'0') {
                fillch = (WCHAR)'0';
                lpFmt++;
            } else {
                fillch = (WCHAR)' ';
            }

            lpFmt = SP_GetFmtValueW(lpFmt, &cch);
            width = cch;

            if (*lpFmt == (WCHAR)'.') {
                lpFmt = SP_GetFmtValueW(++lpFmt, &cch);
                prec = cch;
            } else {
                prec = -1;
            }

            hprefix = 0;
            if (*lpFmt == (WCHAR)'w') {
                size = 2;
                lpFmt++;
            } else if (*lpFmt == (WCHAR)'l') {
                size = 1;
                lpFmt++;
            } else if (*lpFmt == (WCHAR)'t') {
                size = 0;
                lpFmt++;
            } else if (*lpFmt == (WCHAR)'I') {
                if (lpFmt[1] == (WCHAR)'3' && lpFmt[2] == (WCHAR)'2') {
                    size = 1;
                    lpFmt += 3;
                } else if (lpFmt[1] == (WCHAR)'6' && lpFmt[2] == (WCHAR)'4') {
                    size = 3;
                    lpFmt += 3;
                } else {
                    size = 1;
                    lpFmt++;
                }
            } else {
                size = 0;
                if (*lpFmt == (WCHAR)'h') {
                    lpFmt++;
                    hprefix = 1;
                } else if (*lpFmt == (WCHAR)'i' || *lpFmt == (WCHAR)'d') {
                    size = 1;
                }
            }

            upper = 0;
            sign = 0;
            radix = 10;

            switch (*lpFmt) {
            case 0:
                goto errorout;

            case 'i':
            case 'd':
                sign++;
                /* fall through */
            case 'u':
                prefix = 0;
donumeric_w:
                if (left || prec >= 0) {
                    fillch = (WCHAR)' ';
                }

                if (size == 3) {
                    val.l = va_arg(varglist, LONG64);
                } else if (size) {
                    val.l = (LONG64)va_arg(varglist, LONG);
                } else if (sign) {
                    val.l = (LONG64)(int16_t)va_arg(varglist, int);
                } else {
                    val.ul = (ULONG64)va_arg(varglist, UINT);
                }

                if (sign && val.l < 0) {
                    val.ul = (ULONG64)(-(val.l + 1)) + 1ULL;
                } else {
                    sign = 0;
                }

                if (size != 3) {
                    val.ul &= 0xFFFFFFFFULL;
                }

                lpT = lpOut;
                cch = SP_PutNumberW(lpOut, val.ul, cchLimit - 1, (DWORD)radix, upper);
                cchLimit -= cch;
                if (cchLimit <= 0) {
                    goto errorout;
                }

                lpOut += cch;
                width -= cch;
                prec -= cch;
                if (prec > 0) {
                    width -= prec;
                }

                while (prec-- > 0) {
                    out_w((WCHAR)'0');
                }

                if (width > 0 && !left) {
                    if (fillch != (WCHAR)'0') {
                        if (sign) {
                            sign = 0;
                            out_w((WCHAR)'-');
                            width--;
                        }
                        if (prefix) {
                            out_w(prefix);
                            out_w((WCHAR)'0');
                            prefix = 0;
                        }
                    }
                    if (sign) width--;
                    while (width-- > 0) {
                        out_w(fillch);
                    }
                    if (sign) {
                        out_w((WCHAR)'-');
                    }
                    if (prefix) {
                        out_w(prefix);
                        out_w((WCHAR)'0');
                    }
                    SP_ReverseW(lpT, lpOut - 1);
                } else {
                    if (sign) {
                        out_w((WCHAR)'-');
                        width--;
                    }
                    if (prefix) {
                        out_w(prefix);
                        out_w((WCHAR)'0');
                    }
                    SP_ReverseW(lpT, lpOut - 1);
                    while (width-- > 0) {
                        out_w(fillch);
                    }
                }
                break;

            case 'p':
                size = 1;
                if (prec == -1) {
                    prec = 8;
                }
                /* fall through */
            case 'X':
                upper++;
                /* fall through */
            case 'x':
                radix = 16;
                if (prefix) {
                    prefix = upper ? (WCHAR)'X' : (WCHAR)'x';
                }
                goto donumeric_w;

            case 'c':
                if (!size && !hprefix) {
                    size = 1;
                }
                /* fall through */
            case 'C':
                if (size) {
                    val.wsz[0] = (WCHAR)va_arg(varglist, UINT);
                } else {
                    val.wsz[0] = (WCHAR)(BYTE)va_arg(varglist, int);
                }
                val.wsz[1] = 0;
                lpT = val.wsz;
                cch = 1;
                goto emit_str_w;

            case 's':
                if (!size && !hprefix) {
                    size = 1;
                }
                /* fall through */
            case 'S':
                if (size) {
                    lpT = va_arg(varglist, LPWSTR);
                    cch = lpT ? (int)u32_strlen_w(lpT) : 0;
                } else {
                    psz = va_arg(varglist, LPSTR);
                    cch = psz ? (int)u32_strlen_a(psz) : 0;
                    if (prec >= 0 && cch > prec) cch = prec;
                    width -= cch;
                    if (!left) {
                        while (width-- > 0) out_w(fillch);
                    }
                    while (cch-- > 0) {
                        out_w((WCHAR)(BYTE)*psz++);
                    }
                    if (left) {
                        while (width-- > 0) out_w(fillch);
                    }
                    break;
                }
emit_str_w:
                if (prec >= 0 && cch > prec) cch = prec;
                width -= cch;
                if (!left) {
                    while (width-- > 0) out_w(fillch);
                }
                while (cch-- > 0) {
                    out_w(*lpT++);
                }
                if (left) {
                    while (width-- > 0) out_w(fillch);
                }
                break;

            default:
normalch_w:
                out_w(*lpFmt);
                break;
            }
        } else {
            goto normalch_w;
        }
        lpFmt++;
    }

errorout:
    va_end(varglist);
    *lpOut = 0;
    return WSPRINTF_LIMIT - cchLimit;
}

WASM_EXPORT int wsprintfW(LPWSTR lpOut, LPCWSTR lpFmt, ...)
{
    va_list arglist;
    int ret;
    va_start(arglist, lpFmt);
    ret = wvsprintfW(lpOut, lpFmt, arglist);
    va_end(arglist);
    return ret;
}
