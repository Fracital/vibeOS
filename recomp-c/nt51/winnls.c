/*
 * NT 5.1 (Windows XP SP1) winnls core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/winnls.h:
 *       MB_*, WC_*, CT_*, C1_*, C2_*, C3_*, NORM_*, MAP_*, LCMAP_*,
 *       SORT_STRINGSORT, CSTR_*, CP_*, MAX_LEADBYTES, MAX_DEFAULTCHAR,
 *       CPINFO, CPINFOEXW
 *   - public/sdk/inc/winerror.h:
 *       ERROR_INVALID_PARAMETER (87), ERROR_INSUFFICIENT_BUFFER (122),
 *       ERROR_INVALID_FLAGS (1004), ERROR_NO_UNICODE_TRANSLATION (1113)
 *   - base/win32/winnls/utf.h, utf.c:
 *       UTF8ToUnicode, UnicodeToUTF8, UTF7ToUnicode, UnicodeToUTF7,
 *       UTFCPInfo, UTFToUnicode, UnicodeToUTF
 *   - base/win32/winnls/mbcs.c:
 *       IsValidCodePage, IsDBCSLeadByte, IsDBCSLeadByteEx,
 *       GetACP, GetOEMCP, GetCPInfo, MultiByteToWideChar, WideCharToMultiByte
 *   - base/win32/winnls/locale.c:
 *       GetUserDefaultLCID, GetSystemDefaultLCID, GetUserDefaultLangID,
 *       GetSystemDefaultLangID, GetThreadLocale, SetThreadLocale,
 *       ConvertDefaultLocale, IsValidLocale
 *   - base/win32/winnls/string.c:
 *       CompareStringW, GetStringTypeW, GetStringTypeExW
 *   - base/win32/winnls/map.c:
 *       LCMapStringW
 *   - base/win32/winnls/ansi.c:
 *       CompareStringA, LCMapStringA, GetStringTypeA
 *   - base/win32/winnls/data/codepage/ansi/1252.txt:
 *       CP1252 (0x80..0xFF) to Unicode mapping table
 *   - base/win32/winnls/data/codepage/oem/437.txt:
 *       CP437 (0x80..0xFF) to Unicode mapping table
 *   - base/win32/winnls/data/codepage/iso/28591.txt:
 *       ISO-8859-1 (identity 0x00..0xFF)
 *
 * WC_ERR_INVALID_CHARS (0x00000080) is supported for UTF-8 strict encoding.
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef BOOL *        LPBOOL;
typedef uint8_t       BYTE;
typedef char          CHAR;
typedef uint16_t      WORD;
typedef WORD *        LPWORD;
typedef uint16_t      WCHAR;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      UINT;
typedef uint32_t      DWORD;
typedef DWORD         LCID;
typedef WORD          LANGID;
typedef char *        LPSTR;
typedef const char *  LPCSTR;
typedef WCHAR *       LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (public/sdk/inc/winerror.h) ---- */

#define ERROR_SUCCESS                  0U
#define ERROR_INVALID_PARAMETER        87U
#define ERROR_INSUFFICIENT_BUFFER      122U
#define ERROR_INVALID_FLAGS            1004U
#define ERROR_NO_UNICODE_TRANSLATION   1113U

/* ---- String length maximums (public/sdk/inc/winnls.h) ---- */

#define MAX_LEADBYTES                  12
#define MAX_DEFAULTCHAR                2

/* ---- Translation flags (public/sdk/inc/winnls.h) ---- */

#define MB_PRECOMPOSED                 0x00000001U
#define MB_COMPOSITE                   0x00000002U
#define MB_USEGLYPHCHARS               0x00000004U
#define MB_ERR_INVALID_CHARS           0x00000008U

#define WC_COMPOSITECHECK              0x00000200U
#define WC_DISCARDNS                   0x00000010U
#define WC_SEPCHARS                    0x00000020U
#define WC_DEFAULTCHAR                 0x00000040U
#define WC_ERR_INVALID_CHARS           0x00000080U
#define WC_NO_BEST_FIT_CHARS           0x00000400U

/* ---- Character type flags (public/sdk/inc/winnls.h) ---- */

#define CT_CTYPE1                      0x00000001U
#define CT_CTYPE2                      0x00000002U
#define CT_CTYPE3                      0x00000004U

#define C1_UPPER                       0x0001U
#define C1_LOWER                       0x0002U
#define C1_DIGIT                       0x0004U
#define C1_SPACE                       0x0008U
#define C1_PUNCT                       0x0010U
#define C1_CNTRL                       0x0020U
#define C1_BLANK                       0x0040U
#define C1_XDIGIT                      0x0080U
#define C1_ALPHA                       0x0100U
#define C1_DEFINED                     0x0200U

#define C2_NOTAPPLICABLE               0x0000U
#define C2_LEFTTORIGHT                 0x0001U
#define C2_RIGHTTOLEFT                 0x0002U
#define C2_EUROPENUMBER                0x0003U
#define C2_EUROPESEPARATOR             0x0004U
#define C2_EUROPETERMINATOR            0x0005U
#define C2_ARABICNUMBER                0x0006U
#define C2_COMMONSEPARATOR             0x0007U
#define C2_BLOCKSEPARATOR              0x0008U
#define C2_SEGMENTSEPARATOR            0x0009U
#define C2_WHITESPACE                  0x000AU
#define C2_OTHERNEUTRAL                0x000BU

#define C3_NOTAPPLICABLE               0x0000U
#define C3_NONSPACING                  0x0001U
#define C3_DIACRITIC                   0x0002U
#define C3_VOWELMARK                   0x0004U
#define C3_SYMBOL                      0x0008U
#define C3_KATAKANA                    0x0010U
#define C3_HIRAGANA                    0x0020U
#define C3_HALFWIDTH                   0x0040U
#define C3_FULLWIDTH                   0x0080U
#define C3_IDEOGRAPH                   0x0100U
#define C3_KASHIDA                     0x0200U
#define C3_LEXICAL                     0x0400U
#define C3_ALPHA                       0x8000U

/* ---- String comparison flags (public/sdk/inc/winnls.h) ---- */

#define NORM_IGNORECASE                0x00000001U
#define NORM_IGNORENONSPACE            0x00000002U
#define NORM_IGNORESYMBOLS             0x00000004U
#define NORM_IGNOREKANATYPE            0x00010000U
#define NORM_IGNOREWIDTH               0x00020000U
#define SORT_STRINGSORT                0x00001000U

#define CSTR_LESS_THAN                 1
#define CSTR_EQUAL                     2
#define CSTR_GREATER_THAN              3

/* ---- Mapping flags (public/sdk/inc/winnls.h) ---- */

#define MAP_FOLDCZONE                  0x00000010U
#define MAP_PRECOMPOSED                0x00000020U
#define MAP_COMPOSITE                  0x00000040U
#define MAP_FOLDDIGITS                 0x00000080U
#define MAP_EXPAND_LIGATURES           0x00002000U

#define LCMAP_LOWERCASE                0x00000100U
#define LCMAP_UPPERCASE                0x00000200U
#define LCMAP_SORTKEY                  0x00000400U
#define LCMAP_BYTEREV                  0x00000800U
#define LCMAP_HIRAGANA                 0x00100000U
#define LCMAP_KATAKANA                 0x00200000U
#define LCMAP_HALFWIDTH                0x00400000U
#define LCMAP_FULLWIDTH                0x00800000U
#define LCMAP_LINGUISTIC_CASING        0x01000000U

/* ---- Code page constants ---- */

#define CP_ACP                         0U
#define CP_OEMCP                       1U
#define CP_MACCP                       2U
#define CP_THREAD_ACP                  3U
#define CP_SYMBOL                      42U
#define CP_OEM_437                     437U
#define CP_SHIFT_JIS                   932U
#define CP_GBK                         936U
#define CP_KOREAN                      949U
#define CP_BIG5                        950U
#define CP_UTF16_LE                    1200U
#define CP_UTF16_BE                    1201U
#define CP_WIN_1252                    1252U
#define CP_US_ASCII                    20127U
#define CP_ISO_8859_1                  28591U
#define CP_UTF7                        65000U
#define CP_UTF8                        65001U

/* ---- Locale constants ---- */

#define LANG_SYSTEM_DEFAULT            0x0800U
#define LANG_USER_DEFAULT              0x0400U
#define LOCALE_SYSTEM_DEFAULT          0x0800U
#define LOCALE_USER_DEFAULT            0x0400U
#define LOCALE_NEUTRAL                 0x0000U
#define LOCALE_INVARIANT               0x007FU
#define LOCALE_EN_US                   0x0409U
#define LCID_INSTALLED                 0x00000001U
#define LCID_SUPPORTED                 0x00000002U

/* ---- UTF constants (base/win32/winnls/utf.h) ---- */

#define UTF_ASCII_MAX                  0x007FU
#define SHIFT_IN                       '+'
#define SHIFT_OUT                      '-'
#define UTF8_2_MAX                     0x07FFU
#define UTF8_1ST_OF_2                  0xC0U
#define UTF8_1ST_OF_3                  0xE0U
#define UTF8_1ST_OF_4                  0xF0U
#define UTF8_TRAIL                     0x80U
#define HIGH_SURROGATE_START           0xD800U
#define HIGH_SURROGATE_END             0xDBFFU
#define LOW_SURROGATE_START            0xDC00U
#define LOW_SURROGATE_END              0xDFFFU
#define UNICODE_REPLACEMENT            0xFFFDU
#define UNICODE_MAX                    0x10FFFFU

#define HIGHER_6_BIT(u)                ((BYTE)(((u) >> 12) & 0x3FU))
#define MIDDLE_6_BIT(u)                ((BYTE)(((u) >> 6) & 0x3FU))
#define LOWER_6_BIT(u)                 ((BYTE)((u) & 0x3FU))

/* ---- CPINFO (public/sdk/inc/winnls.h) ---- */

typedef struct {
    UINT MaxCharSize;
    BYTE DefaultChar[MAX_DEFAULTCHAR];
    BYTE LeadByte[MAX_LEADBYTES];
} CPINFO, *LPCPINFO;

/* ---- Static state and scratch arena ---- */

#define WINNLS_ARENA_SIZE              (64U * 1024U)
#define WINNLS_TEMP_WCHARS             4096

static DWORD g_last_error = ERROR_SUCCESS;
static UINT  g_acp = CP_WIN_1252;
static UINT  g_oemcp = CP_OEM_437;
static LCID  g_system_lcid = LOCALE_EN_US;
static LCID  g_user_lcid = LOCALE_EN_US;
static LCID  g_thread_lcid = LOCALE_EN_US;

static BYTE  g_arena[WINNLS_ARENA_SIZE];
static DWORD g_arena_pos = 0U;

static WCHAR g_tmp_w1[WINNLS_TEMP_WCHARS];
static WCHAR g_tmp_w2[WINNLS_TEMP_WCHARS];

/* ---- UTF-7 tables (base/win32/winnls/utf.h) ---- */

static const CHAR g_base64[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "abcdefghijklmnopqrstuvwxyz"
    "0123456789"
    "+/";

static const BYTE g_shift_char[128] = {
    0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1,
    1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1
};

static const int8_t g_bit_base64[128] = {
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, 62, -1, -1, -1, 63,
    52, 53, 54, 55, 56, 57, 58, 59, 60, 61, -1, -1, -1, -1, -1, -1,
    -1,  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14,
    15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, -1, -1, -1, -1, -1,
    -1, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
    41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, -1, -1, -1, -1, -1
};

/* ---- CP1252 (0x80..0xFF) from data/codepage/ansi/1252.txt ---- */

static const WCHAR g_cp1252_upper[128] = {
    0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, /* 0x80-0x87 */
    0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D, 0x017D, 0x008F, /* 0x88-0x8F */
    0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, /* 0x90-0x97 */
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x009D, 0x017E, 0x0178, /* 0x98-0x9F */
    0x00A0, 0x00A1, 0x00A2, 0x00A3, 0x00A4, 0x00A5, 0x00A6, 0x00A7, /* 0xA0-0xA7 */
    0x00A8, 0x00A9, 0x00AA, 0x00AB, 0x00AC, 0x00AD, 0x00AE, 0x00AF, /* 0xA8-0xAF */
    0x00B0, 0x00B1, 0x00B2, 0x00B3, 0x00B4, 0x00B5, 0x00B6, 0x00B7, /* 0xB0-0xB7 */
    0x00B8, 0x00B9, 0x00BA, 0x00BB, 0x00BC, 0x00BD, 0x00BE, 0x00BF, /* 0xB8-0xBF */
    0x00C0, 0x00C1, 0x00C2, 0x00C3, 0x00C4, 0x00C5, 0x00C6, 0x00C7, /* 0xC0-0xC7 */
    0x00C8, 0x00C9, 0x00CA, 0x00CB, 0x00CC, 0x00CD, 0x00CE, 0x00CF, /* 0xC8-0xCF */
    0x00D0, 0x00D1, 0x00D2, 0x00D3, 0x00D4, 0x00D5, 0x00D6, 0x00D7, /* 0xD0-0xD7 */
    0x00D8, 0x00D9, 0x00DA, 0x00DB, 0x00DC, 0x00DD, 0x00DE, 0x00DF, /* 0xD8-0xDF */
    0x00E0, 0x00E1, 0x00E2, 0x00E3, 0x00E4, 0x00E5, 0x00E6, 0x00E7, /* 0xE0-0xE7 */
    0x00E8, 0x00E9, 0x00EA, 0x00EB, 0x00EC, 0x00ED, 0x00EE, 0x00EF, /* 0xE8-0xEF */
    0x00F0, 0x00F1, 0x00F2, 0x00F3, 0x00F4, 0x00F5, 0x00F6, 0x00F7, /* 0xF0-0xF7 */
    0x00F8, 0x00F9, 0x00FA, 0x00FB, 0x00FC, 0x00FD, 0x00FE, 0x00FF  /* 0xF8-0xFF */
};

/* ---- CP437 (0x80..0xFF) from data/codepage/oem/437.txt ---- */

static const WCHAR g_cp437_upper[128] = {
    0x00C7, 0x00FC, 0x00E9, 0x00E2, 0x00E4, 0x00E0, 0x00E5, 0x00E7, /* 0x80-0x87 */
    0x00EA, 0x00EB, 0x00E8, 0x00EF, 0x00EE, 0x00EC, 0x00C4, 0x00C5, /* 0x88-0x8F */
    0x00C9, 0x00E6, 0x00C6, 0x00F4, 0x00F6, 0x00F2, 0x00FB, 0x00F9, /* 0x90-0x97 */
    0x00FF, 0x00D6, 0x00DC, 0x00A2, 0x00A3, 0x00A5, 0x20A7, 0x0192, /* 0x98-0x9F */
    0x00E1, 0x00ED, 0x00F3, 0x00FA, 0x00F1, 0x00D1, 0x00AA, 0x00BA, /* 0xA0-0xA7 */
    0x00BF, 0x2310, 0x00AC, 0x00BD, 0x00BC, 0x00A1, 0x00AB, 0x00BB, /* 0xA8-0xAF */
    0x2591, 0x2592, 0x2593, 0x2502, 0x2524, 0x2561, 0x2562, 0x2556, /* 0xB0-0xB7 */
    0x2555, 0x2563, 0x2551, 0x2557, 0x255D, 0x255C, 0x255B, 0x2510, /* 0xB8-0xBF */
    0x2514, 0x2534, 0x252C, 0x251C, 0x2500, 0x253C, 0x255E, 0x255F, /* 0xC0-0xC7 */
    0x255A, 0x2554, 0x2569, 0x2566, 0x2560, 0x2550, 0x256C, 0x2567, /* 0xC8-0xCF */
    0x2568, 0x2564, 0x2565, 0x2559, 0x2558, 0x2552, 0x2553, 0x256B, /* 0xD0-0xD7 */
    0x256A, 0x2518, 0x250C, 0x2588, 0x2584, 0x258C, 0x2590, 0x2580, /* 0xD8-0xDF */
    0x03B1, 0x00DF, 0x0393, 0x03C0, 0x03A3, 0x03C3, 0x00B5, 0x03C4, /* 0xE0-0xE7 */
    0x03A6, 0x0398, 0x03A9, 0x03B4, 0x221E, 0x03C6, 0x03B5, 0x2229, /* 0xE8-0xEF */
    0x2261, 0x00B1, 0x2265, 0x2264, 0x2320, 0x2321, 0x00F7, 0x2248, /* 0xF0-0xF7 */
    0x00B0, 0x2219, 0x00B7, 0x221A, 0x207F, 0x00B2, 0x25A0, 0x00A0  /* 0xF8-0xFF */
};

/* ---- Internal helpers ---- */

static UINT resolve_codepage(UINT cp)
{
    if (cp == CP_ACP || cp == CP_THREAD_ACP) {
        return g_acp;
    }
    if (cp == CP_OEMCP) {
        return g_oemcp;
    }
    return cp;
}

static INT internal_strlen_a(LPCSTR s)
{
    INT n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static INT internal_strlen_w(LPCWSTR s)
{
    INT n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

/* ---- Last error and scratch arena exports ---- */

WASM_EXPORT DWORD GetLastError(void)
{
    return g_last_error;
}

WASM_EXPORT void SetLastError(DWORD dwErrCode)
{
    g_last_error = dwErrCode;
}

WASM_EXPORT void winnls_reset_arena(void)
{
    g_arena_pos = 0U;
}

WASM_EXPORT BYTE *winnls_alloc(DWORD size)
{
    DWORD aligned = (size + 7U) & ~7U;
    if (aligned == 0U) {
        aligned = 8U;
    }
    if (aligned > WINNLS_ARENA_SIZE || g_arena_pos > WINNLS_ARENA_SIZE - aligned) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return NULL;
    }
    BYTE *ptr = &g_arena[g_arena_pos];
    g_arena_pos += aligned;
    return ptr;
}

WASM_EXPORT BYTE *winnls_arena_ptr(void)
{
    return g_arena;
}

WASM_EXPORT DWORD winnls_arena_size(void)
{
    return WINNLS_ARENA_SIZE;
}

WASM_EXPORT INT lstrlenA(LPCSTR lpString)
{
    if (lpString == NULL) {
        return 0;
    }
    return internal_strlen_a(lpString);
}

WASM_EXPORT INT lstrlenW(LPCWSTR lpString)
{
    if (lpString == NULL) {
        return 0;
    }
    return internal_strlen_w(lpString);
}

/* ---- Code page & LCID / LANGID macros and queries ---- */

WASM_EXPORT UINT GetACP(void)
{
    return g_acp;
}

WASM_EXPORT UINT GetOEMCP(void)
{
    return g_oemcp;
}

WASM_EXPORT LCID GetSystemDefaultLCID(void)
{
    return g_system_lcid;
}

WASM_EXPORT LCID GetUserDefaultLCID(void)
{
    return g_user_lcid;
}

WASM_EXPORT LCID GetThreadLocale(void)
{
    return g_thread_lcid;
}

WASM_EXPORT BOOL SetThreadLocale(LCID Locale)
{
    if (Locale == 0U) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_thread_lcid = Locale;
    return TRUE;
}

WASM_EXPORT LANGID GetSystemDefaultLangID(void)
{
    return (LANGID)(g_system_lcid & 0xFFFFU);
}

WASM_EXPORT LANGID GetUserDefaultLangID(void)
{
    return (LANGID)(g_user_lcid & 0xFFFFU);
}

WASM_EXPORT LCID MakeLCID(WORD wLanguageID, WORD wSortID)
{
    return (((DWORD)(wSortID & 0x0FU)) << 16) | (DWORD)wLanguageID;
}

WASM_EXPORT LANGID MakeLangID(WORD usPrimaryLanguage, WORD usSubLanguage)
{
    return (LANGID)((((WORD)(usSubLanguage & 0x3FU)) << 10) |
                    (usPrimaryLanguage & 0x03FFU));
}

WASM_EXPORT LANGID LangIDFromLCID(LCID lcid)
{
    return (LANGID)(lcid & 0xFFFFU);
}

WASM_EXPORT WORD PrimaryLangID(WORD lgid)
{
    return (WORD)(lgid & 0x03FFU);
}

WASM_EXPORT WORD SubLangID(WORD lgid)
{
    return (WORD)((lgid >> 10) & 0x3FU);
}

WASM_EXPORT WORD SortIDFromLCID(LCID lcid)
{
    return (WORD)((lcid >> 16) & 0x0FU);
}

WASM_EXPORT WORD SortVersionFromLCID(LCID lcid)
{
    return (WORD)((lcid >> 20) & 0x0FU);
}

WASM_EXPORT LCID ConvertDefaultLocale(LCID Locale)
{
    if (Locale == LOCALE_NEUTRAL || Locale == LOCALE_USER_DEFAULT) {
        return g_user_lcid;
    }
    if (Locale == LOCALE_SYSTEM_DEFAULT) {
        return g_system_lcid;
    }
    if (Locale == 0x0C00U || Locale == 0x1000U || Locale == 0x1400U) {
        return g_user_lcid;
    }
    return Locale;
}

WASM_EXPORT BOOL IsValidLocale(LCID Locale, DWORD dwFlags)
{
    LCID resolved;
    if ((dwFlags & ~(LCID_INSTALLED | LCID_SUPPORTED)) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return FALSE;
    }
    resolved = ConvertDefaultLocale(Locale);
    if (resolved == LOCALE_INVARIANT ||
        resolved == LOCALE_EN_US ||
        resolved == 0x0809U || /* en-GB */
        resolved == 0x0407U || /* de-DE */
        resolved == 0x040CU || /* fr-FR */
        resolved == 0x0C0AU || /* es-ES */
        resolved == 0x0410U || /* it-IT */
        resolved == 0x0411U || /* ja-JP */
        resolved == 0x0412U || /* ko-KR */
        resolved == 0x0804U || /* zh-CN */
        resolved == 0x0404U) { /* zh-TW */
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL IsValidCodePage(UINT CodePage)
{
    /* NT 5.1 rejects CP_ACP, CP_OEMCP, CP_MACCP, CP_THREAD_ACP, CP_SYMBOL. */
    if (CodePage == CP_WIN_1252 ||
        CodePage == CP_OEM_437 ||
        CodePage == CP_ISO_8859_1 ||
        CodePage == CP_US_ASCII ||
        CodePage == CP_UTF7 ||
        CodePage == CP_UTF8) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL IsDBCSLeadByteEx(UINT CodePage, BYTE TestChar)
{
    UINT cp = resolve_codepage(CodePage);
    switch (cp) {
        case CP_SHIFT_JIS: /* 932: 0x81-0x9F, 0xE0-0xFC */
            return (TestChar >= 0x81U && TestChar <= 0x9FU) ||
                   (TestChar >= 0xE0U && TestChar <= 0xFCU);
        case CP_GBK:       /* 936: 0x81-0xFE */
        case CP_KOREAN:    /* 949: 0x81-0xFE */
        case CP_BIG5:      /* 950: 0x81-0xFE */
            return (TestChar >= 0x81U && TestChar <= 0xFEU);
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL IsDBCSLeadByte(BYTE TestChar)
{
    return IsDBCSLeadByteEx(g_acp, TestChar);
}

WASM_EXPORT BOOL GetCPInfo(UINT CodePage, LPCPINFO lpCPInfo)
{
    UINT cp;
    INT i;

    if (lpCPInfo == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    cp = resolve_codepage(CodePage);
    if (!IsValidCodePage(cp)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (cp == CP_UTF8) {
        lpCPInfo->MaxCharSize = 4U;
    } else if (cp == CP_UTF7) {
        lpCPInfo->MaxCharSize = 5U;
    } else {
        lpCPInfo->MaxCharSize = 1U;
    }
    lpCPInfo->DefaultChar[0] = (BYTE)'?';
    lpCPInfo->DefaultChar[1] = 0U;
    for (i = 0; i < MAX_LEADBYTES; i++) {
        lpCPInfo->LeadByte[i] = 0U;
    }
    return TRUE;
}

/* ---- UTF-8 conversion (ported from base/win32/winnls/utf.c) ---- */

static INT utf8_to_unicode(
    LPCSTR lpSrcStr,
    INT cchSrc,
    LPWSTR lpDestStr,
    INT cchDest,
    DWORD dwFlags)
{
    const BYTE *p = (const BYTE *)lpSrcStr;
    INT i = 0;
    INT out = 0;
    BOOL strict = ((dwFlags & MB_ERR_INVALID_CHARS) != 0U);

    while (i < cchSrc) {
        BYTE b0 = p[i];

        if (b0 <= 0x7FU) {
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out] = (WCHAR)b0;
            }
            out++;
            i++;
            continue;
        }

        if ((b0 & 0xE0U) == 0xC0U) {
            /* 2-byte sequence: 110xxxxx 10xxxxxx */
            if (i + 1 >= cchSrc) {
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            BYTE b1 = p[i + 1];
            if ((b1 & 0xC0U) != 0x80U || (b0 & 0x1EU) == 0U) {
                /* Invalid trail byte or overlong (< U+0080) */
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            WCHAR wc = (WCHAR)(((b0 & 0x1FU) << 6) | (b1 & 0x3FU));
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out] = wc;
            }
            out++;
            i += 2;
            continue;
        }

        if ((b0 & 0xF0U) == 0xE0U) {
            /* 3-byte sequence: 1110xxxx 10xxxxxx 10xxxxxx */
            if (i + 2 >= cchSrc) {
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            BYTE b1 = p[i + 1];
            BYTE b2 = p[i + 2];
            if ((b1 & 0xC0U) != 0x80U || (b2 & 0xC0U) != 0x80U) {
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            DWORD cp = (((DWORD)(b0 & 0x0FU)) << 12) |
                       (((DWORD)(b1 & 0x3FU)) << 6) |
                       ((DWORD)(b2 & 0x3FU));
            if (cp < 0x0800U || (cp >= HIGH_SURROGATE_START && cp <= LOW_SURROGATE_END)) {
                /* Overlong or UTF-16 surrogate encoded in UTF-8 */
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i += 3;
                continue;
            }
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out] = (WCHAR)cp;
            }
            out++;
            i += 3;
            continue;
        }

        if ((b0 & 0xF8U) == 0xF0U) {
            /* 4-byte sequence: 11110xxx 10xxxxxx 10xxxxxx 10xxxxxx */
            if (i + 3 >= cchSrc) {
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            BYTE b1 = p[i + 1];
            BYTE b2 = p[i + 2];
            BYTE b3 = p[i + 3];
            if ((b1 & 0xC0U) != 0x80U || (b2 & 0xC0U) != 0x80U || (b3 & 0xC0U) != 0x80U) {
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i++;
                continue;
            }
            DWORD cp = (((DWORD)(b0 & 0x07U)) << 18) |
                       (((DWORD)(b1 & 0x3FU)) << 12) |
                       (((DWORD)(b2 & 0x3FU)) << 6) |
                       ((DWORD)(b3 & 0x3FU));
            if (cp < 0x10000U || cp > UNICODE_MAX) {
                /* Overlong or beyond U+10FFFF */
                if (strict) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = UNICODE_REPLACEMENT;
                }
                out++;
                i += 4;
                continue;
            }
            cp -= 0x10000U;
            WCHAR hi = (WCHAR)(HIGH_SURROGATE_START + (cp >> 10));
            WCHAR lo = (WCHAR)(LOW_SURROGATE_START + (cp & 0x03FFU));
            if (cchDest > 0) {
                if (out + 1 >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out] = hi;
                lpDestStr[out + 1] = lo;
            }
            out += 2;
            i += 4;
            continue;
        }

        /* Lone trail byte (0x80..0xBF) or invalid lead byte (0xF8..0xFF) */
        if (strict) {
            g_last_error = ERROR_NO_UNICODE_TRANSLATION;
            return 0;
        }
        if (cchDest > 0) {
            if (out >= cchDest) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0;
            }
            lpDestStr[out] = UNICODE_REPLACEMENT;
        }
        out++;
        i++;
    }

    if (out == 0) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    return out;
}

static INT unicode_to_utf8(
    LPCWSTR lpSrcStr,
    INT cchSrc,
    LPSTR lpDestStr,
    INT cchDest,
    DWORD dwFlags)
{
    BYTE *dest = (BYTE *)lpDestStr;
    INT i = 0;
    INT out = 0;
    BOOL strict = ((dwFlags & WC_ERR_INVALID_CHARS) != 0U);

    while (i < cchSrc) {
        WCHAR wc = lpSrcStr[i];

        if (wc <= UTF_ASCII_MAX) {
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                dest[out] = (BYTE)wc;
            }
            out++;
            i++;
            continue;
        }

        if (wc >= HIGH_SURROGATE_START && wc <= HIGH_SURROGATE_END) {
            if (i + 1 < cchSrc &&
                lpSrcStr[i + 1] >= LOW_SURROGATE_START &&
                lpSrcStr[i + 1] <= LOW_SURROGATE_END) {
                DWORD cp = (((DWORD)(wc - HIGH_SURROGATE_START)) << 10) +
                           ((DWORD)(lpSrcStr[i + 1] - LOW_SURROGATE_START)) +
                           0x10000U;
                if (cchDest > 0) {
                    if (out + 3 >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    dest[out]     = (BYTE)(UTF8_1ST_OF_4 | (cp >> 18));
                    dest[out + 1] = (BYTE)(UTF8_TRAIL | ((cp >> 12) & 0x3FU));
                    dest[out + 2] = (BYTE)(UTF8_TRAIL | ((cp >> 6) & 0x3FU));
                    dest[out + 3] = (BYTE)(UTF8_TRAIL | (cp & 0x3FU));
                }
                out += 4;
                i += 2;
                continue;
            }
            /* Lone high surrogate */
            if (strict) {
                g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                return 0;
            }
            if (cchDest > 0) {
                if (out + 2 >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                dest[out]     = (BYTE)(UTF8_1ST_OF_3 | HIGHER_6_BIT(UNICODE_REPLACEMENT));
                dest[out + 1] = (BYTE)(UTF8_TRAIL | MIDDLE_6_BIT(UNICODE_REPLACEMENT));
                dest[out + 2] = (BYTE)(UTF8_TRAIL | LOWER_6_BIT(UNICODE_REPLACEMENT));
            }
            out += 3;
            i++;
            continue;
        }

        if (wc >= LOW_SURROGATE_START && wc <= LOW_SURROGATE_END) {
            /* Lone low surrogate */
            if (strict) {
                g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                return 0;
            }
            if (cchDest > 0) {
                if (out + 2 >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                dest[out]     = (BYTE)(UTF8_1ST_OF_3 | HIGHER_6_BIT(UNICODE_REPLACEMENT));
                dest[out + 1] = (BYTE)(UTF8_TRAIL | MIDDLE_6_BIT(UNICODE_REPLACEMENT));
                dest[out + 2] = (BYTE)(UTF8_TRAIL | LOWER_6_BIT(UNICODE_REPLACEMENT));
            }
            out += 3;
            i++;
            continue;
        }

        if (wc <= UTF8_2_MAX) {
            if (cchDest > 0) {
                if (out + 1 >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                dest[out]     = (BYTE)(UTF8_1ST_OF_2 | (wc >> 6));
                dest[out + 1] = (BYTE)(UTF8_TRAIL | LOWER_6_BIT(wc));
            }
            out += 2;
            i++;
            continue;
        }

        if (cchDest > 0) {
            if (out + 2 >= cchDest) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0;
            }
            dest[out]     = (BYTE)(UTF8_1ST_OF_3 | HIGHER_6_BIT(wc));
            dest[out + 1] = (BYTE)(UTF8_TRAIL | MIDDLE_6_BIT(wc));
            dest[out + 2] = (BYTE)(UTF8_TRAIL | LOWER_6_BIT(wc));
        }
        out += 3;
        i++;
    }

    return out;
}

/* ---- UTF-7 conversion (ported from base/win32/winnls/utf.c) ---- */

static INT utf7_to_unicode(
    LPCSTR lpSrcStr,
    INT cchSrc,
    LPWSTR lpDestStr,
    INT cchDest)
{
    const BYTE *p = (const BYTE *)lpSrcStr;
    INT i = 0;
    INT out = 0;
    BOOL fShift = FALSE;
    DWORD dwBit = 0U;
    INT iPos = 0;
    BOOL fFirstAfterShift = FALSE;

    while (i < cchSrc) {
        BYTE c = p[i];
        if (!fShift) {
            if (c == SHIFT_IN) {
                fShift = TRUE;
                fFirstAfterShift = TRUE;
                dwBit = 0U;
                iPos = 0;
            } else {
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = (WCHAR)c;
                }
                out++;
            }
        } else {
            int8_t val = (c <= 0x7FU) ? g_bit_base64[c] : (int8_t)-1;
            if (val >= 0) {
                fFirstAfterShift = FALSE;
                dwBit = (dwBit << 6) | (DWORD)val;
                iPos += 6;
                if (iPos >= 16) {
                    iPos -= 16;
                    WCHAR wc = (WCHAR)((dwBit >> iPos) & 0xFFFFU);
                    if (cchDest > 0) {
                        if (out >= cchDest) {
                            g_last_error = ERROR_INSUFFICIENT_BUFFER;
                            return 0;
                        }
                        lpDestStr[out] = wc;
                    }
                    out++;
                }
            } else {
                if (fFirstAfterShift && c == SHIFT_OUT) {
                    if (cchDest > 0) {
                        if (out >= cchDest) {
                            g_last_error = ERROR_INSUFFICIENT_BUFFER;
                            return 0;
                        }
                        lpDestStr[out] = (WCHAR)SHIFT_IN;
                    }
                    out++;
                    fShift = FALSE;
                    fFirstAfterShift = FALSE;
                } else {
                    fShift = FALSE;
                    fFirstAfterShift = FALSE;
                    if (c != SHIFT_OUT) {
                        if (cchDest > 0) {
                            if (out >= cchDest) {
                                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                                return 0;
                            }
                            lpDestStr[out] = (WCHAR)c;
                        }
                        out++;
                    }
                }
            }
        }
        i++;
    }
    return out;
}

static INT unicode_to_utf7(
    LPCWSTR lpSrcStr,
    INT cchSrc,
    LPSTR lpDestStr,
    INT cchDest)
{
    INT i = 0;
    INT out = 0;
    BOOL fShift = FALSE;
    DWORD dwBit = 0U;
    INT iPos = 0;

    while (i < cchSrc) {
        WCHAR wc = lpSrcStr[i];
        if (wc > UTF_ASCII_MAX || g_shift_char[wc]) {
            dwBit |= ((DWORD)wc) << (16 - iPos);
            iPos += 16;
            if (!fShift) {
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = SHIFT_IN;
                }
                out++;
                fShift = TRUE;
            }
            while (iPos >= 6) {
                if (cchDest > 0) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out] = g_base64[(dwBit >> 26) & 0x3FU];
                }
                out++;
                dwBit <<= 6;
                iPos -= 6;
            }
        } else {
            if (fShift) {
                fShift = FALSE;
                if (iPos != 0) {
                    if (cchDest > 0) {
                        if (out + 1 >= cchDest) {
                            g_last_error = ERROR_INSUFFICIENT_BUFFER;
                            return 0;
                        }
                        lpDestStr[out++] = g_base64[(dwBit >> 26) & 0x3FU];
                        lpDestStr[out++] = SHIFT_OUT;
                    } else {
                        out += 2;
                    }
                    dwBit = 0U;
                    iPos = 0;
                } else {
                    if (cchDest > 0) {
                        if (out >= cchDest) {
                            g_last_error = ERROR_INSUFFICIENT_BUFFER;
                            return 0;
                        }
                        lpDestStr[out++] = SHIFT_OUT;
                    } else {
                        out++;
                    }
                }
            }
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out++] = (CHAR)wc;
                if (wc == SHIFT_IN) {
                    if (out >= cchDest) {
                        g_last_error = ERROR_INSUFFICIENT_BUFFER;
                        return 0;
                    }
                    lpDestStr[out++] = SHIFT_OUT;
                }
            } else {
                out++;
                if (wc == SHIFT_IN) {
                    out++;
                }
            }
        }
        i++;
    }

    if (fShift) {
        if (iPos != 0) {
            if (cchDest > 0) {
                if (out + 1 >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out++] = g_base64[(dwBit >> 26) & 0x3FU];
                lpDestStr[out++] = SHIFT_OUT;
            } else {
                out += 2;
            }
        } else {
            if (cchDest > 0) {
                if (out >= cchDest) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return 0;
                }
                lpDestStr[out++] = SHIFT_OUT;
            } else {
                out++;
            }
        }
    }
    return out;
}

/* ---- SBCS mapping helpers ---- */

static WCHAR sbcs_to_wchar(UINT cp, BYTE b)
{
    if (b < 0x80U) {
        return (WCHAR)b;
    }
    if (cp == CP_WIN_1252) {
        return g_cp1252_upper[b - 0x80U];
    }
    if (cp == CP_OEM_437) {
        return g_cp437_upper[b - 0x80U];
    }
    if (cp == CP_ISO_8859_1) {
        return (WCHAR)b;
    }
    return UNICODE_REPLACEMENT;
}

static BOOL wchar_to_sbcs(UINT cp, WCHAR wc, BYTE *out_byte)
{
    INT i;
    if (wc < 0x80U) {
        *out_byte = (BYTE)wc;
        return TRUE;
    }
    if (cp == CP_US_ASCII) {
        return FALSE;
    }
    if (cp == CP_ISO_8859_1) {
        if (wc <= 0xFFU) {
            *out_byte = (BYTE)wc;
            return TRUE;
        }
        return FALSE;
    }
    if (cp == CP_WIN_1252) {
        for (i = 0; i < 128; i++) {
            if (g_cp1252_upper[i] == wc) {
                *out_byte = (BYTE)(0x80 + i);
                return TRUE;
            }
        }
        return FALSE;
    }
    if (cp == CP_OEM_437) {
        for (i = 0; i < 128; i++) {
            if (g_cp437_upper[i] == wc) {
                *out_byte = (BYTE)(0x80 + i);
                return TRUE;
            }
        }
        return FALSE;
    }
    return FALSE;
}

/* ---- MultiByteToWideChar / WideCharToMultiByte ---- */

WASM_EXPORT INT MultiByteToWideChar(
    UINT CodePage,
    DWORD dwFlags,
    LPCSTR lpMultiByteStr,
    INT cbMultiByte,
    LPWSTR lpWideCharStr,
    INT cchWideChar)
{
    UINT cp = resolve_codepage(CodePage);
    INT i;

    if (lpMultiByteStr == NULL || cbMultiByte == 0 || cchWideChar < 0 ||
        (cchWideChar > 0 && (lpWideCharStr == NULL ||
                            (const void *)lpMultiByteStr == (const void *)lpWideCharStr))) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if (cbMultiByte < 0) {
        cbMultiByte = internal_strlen_a(lpMultiByteStr) + 1;
    }

    if (cp == CP_UTF8) {
        if ((dwFlags & ~MB_ERR_INVALID_CHARS) != 0U) {
            g_last_error = ERROR_INVALID_FLAGS;
            return 0;
        }
        return utf8_to_unicode(lpMultiByteStr, cbMultiByte, lpWideCharStr, cchWideChar, dwFlags);
    }

    if (cp == CP_UTF7) {
        if (dwFlags != 0U) {
            g_last_error = ERROR_INVALID_FLAGS;
            return 0;
        }
        return utf7_to_unicode(lpMultiByteStr, cbMultiByte, lpWideCharStr, cchWideChar);
    }

    if (cp != CP_WIN_1252 && cp != CP_OEM_437 && cp != CP_ISO_8859_1 && cp != CP_US_ASCII) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if ((dwFlags & ~(MB_PRECOMPOSED | MB_COMPOSITE | MB_USEGLYPHCHARS | MB_ERR_INVALID_CHARS)) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }

    if (cchWideChar == 0) {
        if (cp == CP_US_ASCII && (dwFlags & MB_ERR_INVALID_CHARS) != 0U) {
            for (i = 0; i < cbMultiByte; i++) {
                if ((BYTE)lpMultiByteStr[i] >= 0x80U) {
                    g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                    return 0;
                }
            }
        }
        return cbMultiByte;
    }

    if (cchWideChar < cbMultiByte) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    for (i = 0; i < cbMultiByte; i++) {
        BYTE b = (BYTE)lpMultiByteStr[i];
        if (cp == CP_US_ASCII && b >= 0x80U) {
            if ((dwFlags & MB_ERR_INVALID_CHARS) != 0U) {
                g_last_error = ERROR_NO_UNICODE_TRANSLATION;
                return 0;
            }
            lpWideCharStr[i] = UNICODE_REPLACEMENT;
        } else {
            lpWideCharStr[i] = sbcs_to_wchar(cp, b);
        }
    }
    return cbMultiByte;
}

WASM_EXPORT INT WideCharToMultiByte(
    UINT CodePage,
    DWORD dwFlags,
    LPCWSTR lpWideCharStr,
    INT cchWideChar,
    LPSTR lpMultiByteStr,
    INT cbMultiByte,
    LPCSTR lpDefaultChar,
    LPBOOL lpUsedDefaultChar)
{
    UINT cp = resolve_codepage(CodePage);
    BYTE def_char;
    BOOL used_default = FALSE;
    INT i;

    if (lpWideCharStr == NULL || cchWideChar == 0 || cbMultiByte < 0 ||
        (cbMultiByte > 0 && (lpMultiByteStr == NULL ||
                            (const void *)lpWideCharStr == (const void *)lpMultiByteStr))) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if (cchWideChar < 0) {
        cchWideChar = internal_strlen_w(lpWideCharStr) + 1;
    }

    if (cp == CP_UTF8) {
        if (lpDefaultChar != NULL || lpUsedDefaultChar != NULL) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0;
        }
        if ((dwFlags & ~WC_ERR_INVALID_CHARS) != 0U) {
            g_last_error = ERROR_INVALID_FLAGS;
            return 0;
        }
        return unicode_to_utf8(lpWideCharStr, cchWideChar, lpMultiByteStr, cbMultiByte, dwFlags);
    }

    if (cp == CP_UTF7) {
        if (lpDefaultChar != NULL || lpUsedDefaultChar != NULL) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0;
        }
        if (dwFlags != 0U) {
            g_last_error = ERROR_INVALID_FLAGS;
            return 0;
        }
        return unicode_to_utf7(lpWideCharStr, cchWideChar, lpMultiByteStr, cbMultiByte);
    }

    if (cp != CP_WIN_1252 && cp != CP_OEM_437 && cp != CP_ISO_8859_1 && cp != CP_US_ASCII) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if ((dwFlags & ~(WC_COMPOSITECHECK | WC_DISCARDNS | WC_SEPCHARS |
                     WC_DEFAULTCHAR | WC_NO_BEST_FIT_CHARS)) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }

    def_char = (lpDefaultChar != NULL) ? (BYTE)lpDefaultChar[0] : (BYTE)'?';

    if (cbMultiByte == 0) {
        if (lpUsedDefaultChar != NULL) {
            for (i = 0; i < cchWideChar; i++) {
                BYTE tmp = 0U;
                if (!wchar_to_sbcs(cp, lpWideCharStr[i], &tmp)) {
                    used_default = TRUE;
                    break;
                }
            }
            *lpUsedDefaultChar = used_default;
        }
        return cchWideChar;
    }

    if (cbMultiByte < cchWideChar) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    for (i = 0; i < cchWideChar; i++) {
        BYTE mapped = 0U;
        if (wchar_to_sbcs(cp, lpWideCharStr[i], &mapped)) {
            lpMultiByteStr[i] = (CHAR)mapped;
        } else {
            lpMultiByteStr[i] = (CHAR)def_char;
            used_default = TRUE;
        }
    }

    if (lpUsedDefaultChar != NULL) {
        *lpUsedDefaultChar = used_default;
    }
    return cchWideChar;
}

/* ---- Case conversion helpers ---- */

WASM_EXPORT WCHAR CharUpperW(WCHAR wc)
{
    if (wc >= 'a' && wc <= 'z') {
        return (WCHAR)(wc - 0x20U);
    }
    if (wc >= 0x00E0U && wc <= 0x00FEU && wc != 0x00F7U) {
        return (WCHAR)(wc - 0x20U);
    }
    if (wc == 0x00FFU) {
        return 0x0178U; /* y-diaeresis -> Y-diaeresis */
    }
    if (wc == 0x0153U) {
        return 0x0152U; /* oe -> OE */
    }
    if (wc == 0x0161U) {
        return 0x0160U; /* s-caron -> S-caron */
    }
    if (wc == 0x017EU) {
        return 0x017DU; /* z-caron -> Z-caron */
    }
    if (wc == 0x0192U) {
        return 0x0191U;
    }
    if (wc >= 0x03B1U && wc <= 0x03C9U && wc != 0x03C2U) {
        return (WCHAR)(wc - 0x20U); /* Greek lowercase */
    }
    if (wc >= 0xFF41U && wc <= 0xFF5AU) {
        return (WCHAR)(wc - 0x20U); /* Fullwidth a-z */
    }
    return wc;
}

WASM_EXPORT WCHAR CharLowerW(WCHAR wc)
{
    if (wc >= 'A' && wc <= 'Z') {
        return (WCHAR)(wc + 0x20U);
    }
    if (wc >= 0x00C0U && wc <= 0x00DEU && wc != 0x00D7U) {
        return (WCHAR)(wc + 0x20U);
    }
    if (wc == 0x0178U) {
        return 0x00FFU;
    }
    if (wc == 0x0152U) {
        return 0x0153U;
    }
    if (wc == 0x0160U) {
        return 0x0161U;
    }
    if (wc == 0x017DU) {
        return 0x017EU;
    }
    if (wc == 0x0191U) {
        return 0x0192U;
    }
    if (wc >= 0x0391U && wc <= 0x03A9U && wc != 0x03A2U) {
        return (WCHAR)(wc + 0x20U); /* Greek uppercase */
    }
    if (wc >= 0xFF21U && wc <= 0xFF3AU) {
        return (WCHAR)(wc + 0x20U); /* Fullwidth A-Z */
    }
    return wc;
}

WASM_EXPORT DWORD CharUpperBuffW(LPWSTR lpsz, DWORD cchLength)
{
    DWORD i;
    if (lpsz == NULL) {
        return 0U;
    }
    for (i = 0U; i < cchLength; i++) {
        lpsz[i] = CharUpperW(lpsz[i]);
    }
    return cchLength;
}

WASM_EXPORT DWORD CharLowerBuffW(LPWSTR lpsz, DWORD cchLength)
{
    DWORD i;
    if (lpsz == NULL) {
        return 0U;
    }
    for (i = 0U; i < cchLength; i++) {
        lpsz[i] = CharLowerW(lpsz[i]);
    }
    return cchLength;
}

WASM_EXPORT DWORD CharUpperBuffA(LPSTR lpsz, DWORD cchLength)
{
    DWORD i;
    if (lpsz == NULL) {
        return 0U;
    }
    for (i = 0U; i < cchLength; i++) {
        WCHAR wc = sbcs_to_wchar(g_acp, (BYTE)lpsz[i]);
        WCHAR up = CharUpperW(wc);
        BYTE mapped = 0U;
        if (wchar_to_sbcs(g_acp, up, &mapped)) {
            lpsz[i] = (CHAR)mapped;
        }
    }
    return cchLength;
}

WASM_EXPORT DWORD CharLowerBuffA(LPSTR lpsz, DWORD cchLength)
{
    DWORD i;
    if (lpsz == NULL) {
        return 0U;
    }
    for (i = 0U; i < cchLength; i++) {
        WCHAR wc = sbcs_to_wchar(g_acp, (BYTE)lpsz[i]);
        WCHAR lo = CharLowerW(wc);
        BYTE mapped = 0U;
        if (wchar_to_sbcs(g_acp, lo, &mapped)) {
            lpsz[i] = (CHAR)mapped;
        }
    }
    return cchLength;
}

/* ---- CompareString helpers ---- */

static WCHAR fold_nonspace_latin1(WCHAR wc)
{
    if (wc >= 0x00C0U && wc <= 0x00C5U) return 'A';
    if (wc == 0x00C7U) return 'C';
    if (wc >= 0x00C8U && wc <= 0x00CBU) return 'E';
    if (wc >= 0x00CCU && wc <= 0x00CFU) return 'I';
    if (wc == 0x00D1U) return 'N';
    if (wc >= 0x00D2U && wc <= 0x00D6U) return 'O';
    if (wc == 0x00D8U) return 'O';
    if (wc >= 0x00D9U && wc <= 0x00DCU) return 'U';
    if (wc == 0x00DDU) return 'Y';
    if (wc >= 0x00E0U && wc <= 0x00E5U) return 'a';
    if (wc == 0x00E7U) return 'c';
    if (wc >= 0x00E8U && wc <= 0x00EBU) return 'e';
    if (wc >= 0x00ECU && wc <= 0x00EFU) return 'i';
    if (wc == 0x00F1U) return 'n';
    if (wc >= 0x00F2U && wc <= 0x00F6U) return 'o';
    if (wc == 0x00F8U) return 'o';
    if (wc >= 0x00F9U && wc <= 0x00FCU) return 'u';
    if (wc == 0x00FDU || wc == 0x00FFU) return 'y';
    return wc;
}

static BOOL is_symbol_char(WCHAR wc)
{
    if ((wc >= 0x0021U && wc <= 0x002FU) ||
        (wc >= 0x003AU && wc <= 0x0040U) ||
        (wc >= 0x005BU && wc <= 0x0060U) ||
        (wc >= 0x007BU && wc <= 0x007EU)) {
        return TRUE;
    }
    return FALSE;
}

static WCHAR to_halfwidth(WCHAR wc)
{
    if (wc == 0x3000U) {
        return 0x0020U;
    }
    if (wc >= 0xFF01U && wc <= 0xFF5EU) {
        return (WCHAR)(wc - 0xFEE0U);
    }
    return wc;
}

static WCHAR to_fullwidth(WCHAR wc)
{
    if (wc == 0x0020U) {
        return 0x3000U;
    }
    if (wc >= 0x0021U && wc <= 0x007EU) {
        return (WCHAR)(wc + 0xFEE0U);
    }
    return wc;
}

static WCHAR fold_digit(WCHAR wc)
{
    /* Fullwidth digits U+FF10..U+FF19 */
    if (wc >= 0xFF10U && wc <= 0xFF19U) {
        return (WCHAR)('0' + (wc - 0xFF10U));
    }
    /* Arabic-Indic digits U+0660..U+0669 */
    if (wc >= 0x0660U && wc <= 0x0669U) {
        return (WCHAR)('0' + (wc - 0x0660U));
    }
    return wc;
}

static WCHAR normalize_cmp_char(WCHAR wc, DWORD dwCmpFlags)
{
    if ((dwCmpFlags & NORM_IGNOREWIDTH) != 0U) {
        wc = to_halfwidth(wc);
    }
    if ((dwCmpFlags & NORM_IGNORENONSPACE) != 0U) {
        wc = fold_nonspace_latin1(wc);
    }
    if ((dwCmpFlags & NORM_IGNORECASE) != 0U) {
        wc = CharLowerW(wc);
    }
    return wc;
}

static BOOL should_skip_cmp_char(WCHAR wc, DWORD dwCmpFlags)
{
    if ((dwCmpFlags & NORM_IGNORENONSPACE) != 0U) {
        if (wc >= 0x0300U && wc <= 0x036FU) {
            return TRUE;
        }
    }
    if ((dwCmpFlags & NORM_IGNORESYMBOLS) != 0U) {
        if (is_symbol_char(wc) || wc == ' ' || wc == '\t') {
            return TRUE;
        }
    }
    if ((dwCmpFlags & SORT_STRINGSORT) == 0U) {
        /* Word sort ignores hyphen and apostrophe on primary weight pass. */
        if (wc == '-' || wc == '\'') {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- CompareStringW / CompareStringA ---- */

WASM_EXPORT INT CompareStringW(
    LCID Locale,
    DWORD dwCmpFlags,
    LPCWSTR lpString1,
    INT cchCount1,
    LPCWSTR lpString2,
    INT cchCount2)
{
    INT i1 = 0;
    INT i2 = 0;
    (void)Locale;

    if (lpString1 == NULL || lpString2 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if ((dwCmpFlags & ~(NORM_IGNORECASE | NORM_IGNORENONSPACE | NORM_IGNORESYMBOLS |
                        NORM_IGNOREKANATYPE | NORM_IGNOREWIDTH | SORT_STRINGSORT)) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }

    if (cchCount1 < 0) {
        cchCount1 = internal_strlen_w(lpString1);
    }
    if (cchCount2 < 0) {
        cchCount2 = internal_strlen_w(lpString2);
    }

    while (TRUE) {
        while (i1 < cchCount1 && should_skip_cmp_char(lpString1[i1], dwCmpFlags)) {
            i1++;
        }
        while (i2 < cchCount2 && should_skip_cmp_char(lpString2[i2], dwCmpFlags)) {
            i2++;
        }
        if (i1 >= cchCount1 || i2 >= cchCount2) {
            break;
        }
        WCHAR c1 = normalize_cmp_char(lpString1[i1], dwCmpFlags);
        WCHAR c2 = normalize_cmp_char(lpString2[i2], dwCmpFlags);
        if (c1 < c2) {
            return CSTR_LESS_THAN;
        }
        if (c1 > c2) {
            return CSTR_GREATER_THAN;
        }
        i1++;
        i2++;
    }

    if (i1 < cchCount1) {
        return CSTR_GREATER_THAN;
    }
    if (i2 < cchCount2) {
        return CSTR_LESS_THAN;
    }

    /* Word-sort tie-break: compare raw hyphen/apostrophe presence when primary weights match. */
    if ((dwCmpFlags & SORT_STRINGSORT) == 0U && (dwCmpFlags & NORM_IGNORESYMBOLS) == 0U) {
        INT j1 = 0;
        INT j2 = 0;
        while (j1 < cchCount1 && j2 < cchCount2) {
            WCHAR r1 = lpString1[j1];
            WCHAR r2 = lpString2[j2];
            if (r1 != r2) {
                if ((r1 == '-' || r1 == '\'') && !(r2 == '-' || r2 == '\'')) {
                    return CSTR_GREATER_THAN;
                }
                if ((r2 == '-' || r2 == '\'') && !(r1 == '-' || r1 == '\'')) {
                    return CSTR_LESS_THAN;
                }
            }
            j1++;
            j2++;
        }
        if (cchCount1 < cchCount2) {
            return CSTR_LESS_THAN;
        }
        if (cchCount1 > cchCount2) {
            return CSTR_GREATER_THAN;
        }
    }

    return CSTR_EQUAL;
}

WASM_EXPORT INT CompareStringA(
    LCID Locale,
    DWORD dwCmpFlags,
    LPCSTR lpString1,
    INT cchCount1,
    LPCSTR lpString2,
    INT cchCount2)
{
    INT len1;
    INT len2;

    if (lpString1 == NULL || lpString2 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (cchCount1 < 0) {
        cchCount1 = internal_strlen_a(lpString1);
    }
    if (cchCount2 < 0) {
        cchCount2 = internal_strlen_a(lpString2);
    }
    if (cchCount1 > WINNLS_TEMP_WCHARS || cchCount2 > WINNLS_TEMP_WCHARS) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    len1 = (cchCount1 == 0) ? 0 :
           MultiByteToWideChar(g_acp, 0U, lpString1, cchCount1, g_tmp_w1, WINNLS_TEMP_WCHARS);
    len2 = (cchCount2 == 0) ? 0 :
           MultiByteToWideChar(g_acp, 0U, lpString2, cchCount2, g_tmp_w2, WINNLS_TEMP_WCHARS);

    return CompareStringW(Locale, dwCmpFlags, g_tmp_w1, len1, g_tmp_w2, len2);
}

/* ---- LCMapStringW / LCMapStringA ---- */

WASM_EXPORT INT LCMapStringW(
    LCID Locale,
    DWORD dwMapFlags,
    LPCWSTR lpSrcStr,
    INT cchSrc,
    LPWSTR lpDestStr,
    INT cchDest)
{
    INT i;
    (void)Locale;

    if (lpSrcStr == NULL || cchSrc == 0 || cchDest < 0 ||
        (cchDest > 0 && lpDestStr == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if ((dwMapFlags & LCMAP_LOWERCASE) != 0U && (dwMapFlags & LCMAP_UPPERCASE) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }
    if ((dwMapFlags & LCMAP_HALFWIDTH) != 0U && (dwMapFlags & LCMAP_FULLWIDTH) != 0U) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }

    if (cchSrc < 0) {
        cchSrc = internal_strlen_w(lpSrcStr) + 1;
    }

    if (cchDest == 0) {
        return cchSrc;
    }
    if (cchDest < cchSrc) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    for (i = 0; i < cchSrc; i++) {
        WCHAR wc = lpSrcStr[i];
        if ((dwMapFlags & MAP_FOLDDIGITS) != 0U) {
            wc = fold_digit(wc);
        }
        if ((dwMapFlags & LCMAP_HALFWIDTH) != 0U) {
            wc = to_halfwidth(wc);
        } else if ((dwMapFlags & LCMAP_FULLWIDTH) != 0U) {
            wc = to_fullwidth(wc);
        }
        if ((dwMapFlags & NORM_IGNORENONSPACE) != 0U) {
            wc = fold_nonspace_latin1(wc);
        }
        if ((dwMapFlags & LCMAP_LOWERCASE) != 0U || (dwMapFlags & NORM_IGNORECASE) != 0U) {
            wc = CharLowerW(wc);
        } else if ((dwMapFlags & LCMAP_UPPERCASE) != 0U) {
            wc = CharUpperW(wc);
        }
        if ((dwMapFlags & LCMAP_BYTEREV) != 0U) {
            wc = (WCHAR)(((wc & 0x00FFU) << 8) | ((wc >> 8) & 0x00FFU));
        }
        lpDestStr[i] = wc;
    }

    return cchSrc;
}

WASM_EXPORT INT LCMapStringA(
    LCID Locale,
    DWORD dwMapFlags,
    LPCSTR lpSrcStr,
    INT cchSrc,
    LPSTR lpDestStr,
    INT cchDest)
{
    INT wlen;
    INT mapped;
    BOOL used_def = FALSE;

    if (lpSrcStr == NULL || cchSrc == 0 || cchDest < 0 ||
        (cchDest > 0 && lpDestStr == NULL)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (cchSrc < 0) {
        cchSrc = internal_strlen_a(lpSrcStr) + 1;
    }
    if (cchSrc > WINNLS_TEMP_WCHARS) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    if (cchDest == 0) {
        return cchSrc;
    }

    wlen = MultiByteToWideChar(g_acp, 0U, lpSrcStr, cchSrc, g_tmp_w1, WINNLS_TEMP_WCHARS);
    if (wlen == 0) {
        return 0;
    }
    mapped = LCMapStringW(Locale, dwMapFlags, g_tmp_w1, wlen, g_tmp_w2, WINNLS_TEMP_WCHARS);
    if (mapped == 0) {
        return 0;
    }
    return WideCharToMultiByte(g_acp, 0U, g_tmp_w2, mapped, lpDestStr, cchDest, NULL, &used_def);
}

/* ---- GetStringTypeW / GetStringTypeExW / GetStringTypeA ---- */

static WORD char_ctype1(WCHAR wc)
{
    WORD t = 0U;

    if (wc <= 0x007FU) {
        t |= C1_DEFINED;
        if (wc <= 0x001FU || wc == 0x007FU) {
            t |= C1_CNTRL;
            if (wc == '\t' || wc == '\n' || wc == '\v' || wc == '\f' || wc == '\r') {
                t |= C1_SPACE;
            }
            if (wc == '\t') {
                t |= C1_BLANK;
            }
        } else if (wc == ' ') {
            t |= (C1_SPACE | C1_BLANK);
        } else if (wc >= '0' && wc <= '9') {
            t |= (C1_DIGIT | C1_XDIGIT);
        } else if (wc >= 'A' && wc <= 'Z') {
            t |= (C1_UPPER | C1_ALPHA);
            if (wc <= 'F') {
                t |= C1_XDIGIT;
            }
        } else if (wc >= 'a' && wc <= 'z') {
            t |= (C1_LOWER | C1_ALPHA);
            if (wc <= 'f') {
                t |= C1_XDIGIT;
            }
        } else {
            t |= C1_PUNCT;
        }
        return t;
    }

    if (wc == 0x00A0U || wc == 0x3000U) {
        return (WORD)(C1_DEFINED | C1_SPACE | C1_BLANK);
    }
    if ((wc >= 0x00C0U && wc <= 0x00D6U) || (wc >= 0x00D8U && wc <= 0x00DEU) ||
        wc == 0x0152U || wc == 0x0160U || wc == 0x0178U || wc == 0x017DU) {
        return (WORD)(C1_DEFINED | C1_UPPER | C1_ALPHA);
    }
    if ((wc >= 0x00DFU && wc <= 0x00F6U) || (wc >= 0x00F8U && wc <= 0x00FFU) ||
        wc == 0x0153U || wc == 0x0161U || wc == 0x017EU || wc == 0x0192U) {
        return (WORD)(C1_DEFINED | C1_LOWER | C1_ALPHA);
    }
    if (wc >= 0xFF10U && wc <= 0xFF19U) {
        return (WORD)(C1_DEFINED | C1_DIGIT);
    }
    if (wc >= 0xFF21U && wc <= 0xFF3AU) {
        return (WORD)(C1_DEFINED | C1_UPPER | C1_ALPHA);
    }
    if (wc >= 0xFF41U && wc <= 0xFF5AU) {
        return (WORD)(C1_DEFINED | C1_LOWER | C1_ALPHA);
    }
    if (wc <= 0xFFFDU && !(wc >= HIGH_SURROGATE_START && wc <= LOW_SURROGATE_END)) {
        return C1_DEFINED;
    }
    return 0U;
}

static WORD char_ctype2(WCHAR wc)
{
    if (wc >= '0' && wc <= '9') {
        return C2_EUROPENUMBER;
    }
    if ((wc >= 'A' && wc <= 'Z') || (wc >= 'a' && wc <= 'z')) {
        return C2_LEFTTORIGHT;
    }
    if (wc == ' ' || wc == '\t' || wc == '\f' || wc == 0x00A0U || wc == 0x3000U) {
        return C2_WHITESPACE;
    }
    if (wc == '\n' || wc == '\r') {
        return C2_BLOCKSEPARATOR;
    }
    if (wc == '+' || wc == '-' || wc == '%' || wc == '$') {
        return C2_EUROPETERMINATOR;
    }
    if (wc == '.' || wc == ',') {
        return C2_COMMONSEPARATOR;
    }
    if (wc == '/' || wc == ':') {
        return C2_EUROPESEPARATOR;
    }
    if (wc >= 0x0590U && wc <= 0x06FFU) {
        if (wc >= 0x0660U && wc <= 0x0669U) {
            return C2_ARABICNUMBER;
        }
        return C2_RIGHTTOLEFT;
    }
    if (wc >= 0x00C0U && wc <= 0x00FFU && wc != 0x00D7U && wc != 0x00F7U) {
        return C2_LEFTTORIGHT;
    }
    if (wc < 0x0020U || wc == 0x007FU) {
        return C2_NOTAPPLICABLE;
    }
    return C2_OTHERNEUTRAL;
}

static WORD char_ctype3(WCHAR wc)
{
    WORD t = 0U;
    WORD c1 = char_ctype1(wc);
    if ((c1 & C1_ALPHA) != 0U) {
        t |= C3_ALPHA;
    }
    if (wc >= 0x0300U && wc <= 0x036FU) {
        t |= (C3_NONSPACING | C3_DIACRITIC);
    }
    if (wc >= 0x3040U && wc <= 0x309FU) {
        t |= C3_HIRAGANA;
    }
    if (wc >= 0x30A0U && wc <= 0x30FFU) {
        t |= C3_KATAKANA;
    }
    if (wc >= 0x4E00U && wc <= 0x9FFFU) {
        t |= C3_IDEOGRAPH;
    }
    if ((wc >= 0xFF01U && wc <= 0xFF5EU) || wc == 0x3000U) {
        t |= C3_FULLWIDTH;
    }
    if (wc >= 0xFF61U && wc <= 0xFF9FU) {
        t |= C3_HALFWIDTH;
        if (wc >= 0xFF66U && wc <= 0xFF9DU) {
            t |= C3_KATAKANA;
        }
    }
    if (wc == '+' || wc == '-' || wc == '=' || wc == '$' || wc == '<' || wc == '>') {
        t |= C3_SYMBOL;
    }
    return t;
}

WASM_EXPORT BOOL GetStringTypeW(
    DWORD dwInfoType,
    LPCWSTR lpSrcStr,
    INT cchSrc,
    LPWORD lpCharType)
{
    INT i;

    if (lpSrcStr == NULL || lpCharType == NULL || cchSrc == 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwInfoType != CT_CTYPE1 && dwInfoType != CT_CTYPE2 && dwInfoType != CT_CTYPE3) {
        g_last_error = ERROR_INVALID_FLAGS;
        return FALSE;
    }
    if (cchSrc < 0) {
        cchSrc = internal_strlen_w(lpSrcStr) + 1;
    }

    for (i = 0; i < cchSrc; i++) {
        if (dwInfoType == CT_CTYPE1) {
            lpCharType[i] = char_ctype1(lpSrcStr[i]);
        } else if (dwInfoType == CT_CTYPE2) {
            lpCharType[i] = char_ctype2(lpSrcStr[i]);
        } else {
            lpCharType[i] = char_ctype3(lpSrcStr[i]);
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL GetStringTypeExW(
    LCID Locale,
    DWORD dwInfoType,
    LPCWSTR lpSrcStr,
    INT cchSrc,
    LPWORD lpCharType)
{
    (void)Locale;
    return GetStringTypeW(dwInfoType, lpSrcStr, cchSrc, lpCharType);
}

WASM_EXPORT BOOL GetStringTypeA(
    LCID Locale,
    DWORD dwInfoType,
    LPCSTR lpSrcStr,
    INT cchSrc,
    LPWORD lpCharType)
{
    INT wlen;
    if (lpSrcStr == NULL || lpCharType == NULL || cchSrc == 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cchSrc < 0) {
        cchSrc = internal_strlen_a(lpSrcStr) + 1;
    }
    if (cchSrc > WINNLS_TEMP_WCHARS) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    wlen = MultiByteToWideChar(g_acp, 0U, lpSrcStr, cchSrc, g_tmp_w1, WINNLS_TEMP_WCHARS);
    if (wlen == 0) {
        return FALSE;
    }
    return GetStringTypeExW(Locale, dwInfoType, g_tmp_w1, wlen, lpCharType);
}
