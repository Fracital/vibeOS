/*
 * NT 5.1 (Windows XP) comdlg32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/comdlg32/dlgs.c:     ERRORMAP, StoreExtendedError,
 *                                GetStoredExtendedError, CommDlgExtendedError,
 *                                RgbInvertRgb
 *   - shell/comdlg32/color2.c:   RGBtoHLS, HueToRGB, HLStoRGB
 *   - shell/comdlg32/parse.c:    ParseFileNew, ParseFileOld, ParseFile,
 *                                PathRemoveBslash, IsWild, AppendExt,
 *                                IsUNC, PortName
 *   - shell/comdlg32/fileopen.c: GetFileTitleA, GetFileTitleW
 *                                (via the ParseFile path of GetFileTitleX)
 *
 * Constants verified against:
 *   - shell/comdlg32/comdlg32.h (CHAR_*, PARSE_*)
 *   - shell/comdlg32/color.h    (RANGE, HLSMAX, RGBMAX)
 *   - shell/comdlg32/color2.c   (UNDEFINED)
 *   - public/sdk/inc/cderr.h    (CDERR_*, PDERR_*, CFERR_*, FNERR_*, FRERR_*)
 *
 * Export names verified against shell/comdlg32/comdlg32.def.
 * Zero imports. No UI stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef int16_t  SHORT;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  LONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define MAX_PATH 260

#define RGB(r, g, b) \
    ((DWORD)(((BYTE)(r) | ((WORD)((BYTE)(g)) << 8)) | (((DWORD)(BYTE)(b)) << 16)))
#define GetRValue(rgb) ((BYTE)(rgb))
#define GetGValue(rgb) ((BYTE)(((WORD)(rgb)) >> 8))
#define GetBValue(rgb) ((BYTE)((rgb) >> 16))

#define LOWORD(l) ((WORD)((DWORD)(l) & 0xFFFFu))
#define HIWORD(l) ((WORD)(((DWORD)(l) >> 16) & 0xFFFFu))
#define MAKELONG(a, b) ((DWORD)(((WORD)((DWORD)(a) & 0xFFFFu)) | \
                                (((DWORD)((WORD)((DWORD)(b) & 0xFFFFu))) << 16)))

/* ---- Color constants (shell/comdlg32/color.h, color2.c) ---- */

#define RANGE     240
#define HLSMAX    RANGE
#define RGBMAX    255
#define UNDEFINED (HLSMAX * 2 / 3)

/* ---- Character constants (shell/comdlg32/comdlg32.h) ---- */

#define CHAR_A          'a'
#define CHAR_CAP_A      'A'
#define CHAR_Z          'z'
#define CHAR_CAP_Z      'Z'
#define CHAR_NULL       '\0'
#define CHAR_COLON      ':'
#define CHAR_BSLASH     '\\'
#define CHAR_DOT        '.'
#define CHAR_QMARK      '?'
#define CHAR_STAR       '*'
#define CHAR_SLASH      '/'
#define CHAR_SPACE      ' '
#define CHAR_QUOTE      '"'
#define CHAR_PLUS       '+'
#define CHAR_LTHAN      '<'
#define CHAR_BAR        '|'
#define CHAR_COMMA      ','
#define CHAR_LBRACKET   '['
#define CHAR_RBRACKET   ']'
#define CHAR_EQUAL      '='
#define CHAR_SEMICOLON  ';'

/* ---- ParseFile return error codes (shell/comdlg32/comdlg32.h) ---- */

#define PARSE_DIRECTORYNAME     (-1)
#define PARSE_INVALIDDRIVE      (-2)
#define PARSE_INVALIDPERIOD     (-3)
#define PARSE_MISSINGDIRCHAR    (-4)
#define PARSE_INVALIDCHAR       (-5)
#define PARSE_INVALIDDIRCHAR    (-6)
#define PARSE_INVALIDSPACE      (-7)
#define PARSE_EXTENSIONTOOLONG  (-8)
#define PARSE_FILETOOLONG       (-9)
#define PARSE_EMPTYSTRING       (-10)
#define PARSE_WILDCARDINDIR     (-11)
#define PARSE_WILDCARDINFILE    (-12)
#define PARSE_INVALIDNETPATH    (-13)
#define PARSE_NOXMEMORY         (-14)

/* ---- Common dialog error codes (public/sdk/inc/cderr.h) ---- */

#define CDERR_DIALOGFAILURE     0xFFFFu
#define CDERR_STRUCTSIZE        0x0001u
#define CDERR_INITIALIZATION    0x0002u
#define CDERR_NOTEMPLATE        0x0003u
#define CDERR_NOHINSTANCE       0x0004u
#define CDERR_LOCKRESFAILURE    0x0008u
#define CDERR_MEMALLOCFAILURE   0x0009u
#define CDERR_NOHOOK            0x000Bu

#define PDERR_SETUPFAILURE      0x1001u
#define PDERR_RETDEFFAILURE     0x1003u
#define PDERR_INITFAILURE       0x1006u
#define PDERR_NODEFAULTPRN      0x1008u

#define CFERR_NOFONTS           0x2001u
#define CFERR_MAXLESSTHANMIN    0x2002u

#define FNERR_INVALIDFILENAME   0x3002u
#define FNERR_BUFFERTOOSMALL    0x3003u

#define FRERR_BUFFERLENGTHZERO  0x4001u

/* ---- Win32 error codes mapped by ERRORMAP (winerror.h) ---- */

#define ERROR_OUTOFMEMORY           14u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_INVALID_NAME          123u
#define E_FAIL                      0x80004005u

/* ---- Module state ---- */

static DWORD g_dwExtError = 0;
static DWORD g_dwLastWin32Error = 0;

WASM_EXPORT WORD gHue = 0;
WASM_EXPORT WORD gSat = 0;
WASM_EXPORT WORD gLum = 0;

/* ---- Local string helpers (zero imports) ---- */

static int cd_strlenA(const char *s)
{
    int n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static int cd_strlenW(const WCHAR *s)
{
    int n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static void cd_strcpyA(char *dst, const char *src)
{
    while ((*dst++ = *src++) != '\0') {
    }
}

static void cd_strcpyW(WCHAR *dst, const WCHAR *src)
{
    while ((*dst++ = *src++) != 0) {
    }
}

static const char *cd_strchrA(const char *s, char ch)
{
    if (!s) {
        return NULL;
    }
    while (*s != '\0') {
        if (*s == ch) {
            return s;
        }
        s++;
    }
    return NULL;
}

static const WCHAR *cd_strchrW(const WCHAR *s, WCHAR ch)
{
    if (!s) {
        return NULL;
    }
    while (*s != 0) {
        if (*s == ch) {
            return s;
        }
        s++;
    }
    return NULL;
}

static char cd_tolowerA(char c)
{
    if (c >= CHAR_CAP_A && c <= CHAR_CAP_Z) {
        return (char)(c + (CHAR_A - CHAR_CAP_A));
    }
    return c;
}

static int cd_strcmpiA(const char *a, const char *b)
{
    unsigned char ca, cb;
    do {
        ca = (unsigned char)cd_tolowerA(*a++);
        cb = (unsigned char)cd_tolowerA(*b++);
    } while (ca == cb && ca != 0);
    return (int)ca - (int)cb;
}

static void cd_path_remove_blanksA(char *s)
{
    char *start = s;
    char *p;
    char *end;

    if (!s) {
        return;
    }
    while (*start == CHAR_SPACE) {
        start++;
    }
    if (start != s) {
        cd_strcpyA(s, start);
    }
    p = s;
    end = s;
    while (*p != '\0') {
        if (*p != CHAR_SPACE) {
            end = p + 1;
        }
        p++;
    }
    *end = '\0';
}

static BOOL cd_path_is_rootA(const char *path)
{
    if (!path || !path[0]) {
        return FALSE;
    }
    /* "\" */
    if (path[0] == CHAR_BSLASH && path[1] == '\0') {
        return TRUE;
    }
    /* "X:\" */
    if (cd_tolowerA(path[0]) >= CHAR_A && cd_tolowerA(path[0]) <= CHAR_Z &&
        path[1] == CHAR_COLON && path[2] == CHAR_BSLASH && path[3] == '\0') {
        return TRUE;
    }
    return FALSE;
}

/* ============================================================================
 * shell/comdlg32/dlgs.c
 * ============================================================================ */

static const struct {
    DWORD dwCommDlgError;
    DWORD dwWin32Error;
} ERRORMAP[] = {
    { CDERR_INITIALIZATION,   ERROR_INVALID_PARAMETER   },
    { PDERR_INITFAILURE,      ERROR_INVALID_PARAMETER   },
    { CDERR_STRUCTSIZE,       ERROR_INVALID_PARAMETER   },
    { CDERR_NOTEMPLATE,       ERROR_INVALID_PARAMETER   },
    { CDERR_NOHINSTANCE,      ERROR_INVALID_PARAMETER   },
    { CDERR_NOHOOK,           ERROR_INVALID_PARAMETER   },
    { CDERR_MEMALLOCFAILURE,  ERROR_OUTOFMEMORY         },
    { CDERR_LOCKRESFAILURE,   ERROR_INVALID_HANDLE      },
    { CDERR_DIALOGFAILURE,    E_FAIL                    },
    { PDERR_SETUPFAILURE,     ERROR_INVALID_PARAMETER   },
    { PDERR_RETDEFFAILURE,    ERROR_INVALID_PARAMETER   },
    { FNERR_BUFFERTOOSMALL,   ERROR_INSUFFICIENT_BUFFER },
    { FRERR_BUFFERLENGTHZERO, ERROR_INSUFFICIENT_BUFFER },
    { FNERR_INVALIDFILENAME,  ERROR_INVALID_NAME        },
    { PDERR_NODEFAULTPRN,     E_FAIL                    },
    { CFERR_NOFONTS,          E_FAIL                    },
    { CFERR_MAXLESSTHANMIN,   ERROR_INVALID_PARAMETER   },
};

#define ERRORMAP_COUNT (int)(sizeof(ERRORMAP) / sizeof(ERRORMAP[0]))

WASM_EXPORT void StoreExtendedError(DWORD dwError)
{
    int i;
    for (i = 0; i < ERRORMAP_COUNT; i++) {
        if (ERRORMAP[i].dwCommDlgError == dwError) {
            g_dwLastWin32Error = ERRORMAP[i].dwWin32Error;
            break;
        }
    }
    g_dwExtError = dwError;
}

WASM_EXPORT DWORD GetStoredExtendedError(void)
{
    return g_dwExtError;
}

WASM_EXPORT DWORD CommDlgExtendedError(void)
{
    return GetStoredExtendedError();
}

WASM_EXPORT DWORD GetMappedWin32Error(void)
{
    return g_dwLastWin32Error;
}

WASM_EXPORT LONG RgbInvertRgb(LONG rgbOld)
{
    BYTE R = GetRValue(rgbOld);
    BYTE G = GetGValue(rgbOld);
    BYTE B = GetBValue(rgbOld);
    return (LONG)RGB(B, G, R);
}

/* ============================================================================
 * shell/comdlg32/color2.c
 * ============================================================================ */

WASM_EXPORT void RGBtoHLS(DWORD lRGBColor)
{
    WORD R, G, B;
    WORD cMax, cMin;
    WORD cSum, cDif;
    SHORT Rdelta, Gdelta, Bdelta;

    R = GetRValue(lRGBColor);
    G = GetGValue(lRGBColor);
    B = GetBValue(lRGBColor);

    cMax = (R > G) ? R : G;
    if (B > cMax) {
        cMax = B;
    }
    cMin = (R < G) ? R : G;
    if (B < cMin) {
        cMin = B;
    }
    cSum = (WORD)(cMax + cMin);
    gLum = (WORD)(((cSum * (DWORD)HLSMAX) + RGBMAX) / (2 * RGBMAX));

    cDif = (WORD)(cMax - cMin);
    if (!cDif) {
        gSat = 0;
        gHue = UNDEFINED;
    } else {
        if (gLum <= (HLSMAX / 2)) {
            gSat = (WORD)(((cDif * (DWORD)HLSMAX) + (cSum / 2)) / cSum);
        } else {
            gSat = (WORD)((DWORD)((cDif * (DWORD)HLSMAX) +
                                  (DWORD)((2 * RGBMAX - cSum) / 2)) /
                          (2 * RGBMAX - cSum));
        }

        Rdelta = (SHORT)((((cMax - R) * (DWORD)(HLSMAX / 6)) + (cDif / 2)) / cDif);
        Gdelta = (SHORT)((((cMax - G) * (DWORD)(HLSMAX / 6)) + (cDif / 2)) / cDif);
        Bdelta = (SHORT)((((cMax - B) * (DWORD)(HLSMAX / 6)) + (cDif / 2)) / cDif);

        if (R == cMax) {
            gHue = (WORD)(Bdelta - Gdelta);
        } else if (G == cMax) {
            gHue = (WORD)((HLSMAX / 3) + Rdelta - Bdelta);
        } else {
            gHue = (WORD)(((2 * HLSMAX) / 3) + Gdelta - Rdelta);
        }

        if ((SHORT)gHue < 0) {
            gHue = (WORD)(gHue + HLSMAX);
        }
        if (gHue >= HLSMAX) {
            gHue = (WORD)(gHue - HLSMAX);
        }
    }
}

WASM_EXPORT WORD HueToRGB(WORD n1, WORD n2, WORD hue)
{
    if (hue >= HLSMAX) {
        hue = (WORD)(hue - HLSMAX);
    }

    if (hue < (HLSMAX / 6)) {
        return (WORD)(n1 + (((n2 - n1) * hue + (HLSMAX / 12)) / (HLSMAX / 6)));
    }
    if (hue < (HLSMAX / 2)) {
        return n2;
    }
    if (hue < ((HLSMAX * 2) / 3)) {
        return (WORD)(n1 + (((n2 - n1) * (((HLSMAX * 2) / 3) - hue) +
                             (HLSMAX / 12)) / (HLSMAX / 6)));
    }
    return n1;
}

WASM_EXPORT DWORD HLStoRGB(WORD hue, WORD lum, WORD sat)
{
    WORD R, G, B;
    WORD Magic1, Magic2;

    if (sat == 0) {
        R = G = B = (WORD)((lum * RGBMAX) / HLSMAX);
    } else {
        if (lum <= (HLSMAX / 2)) {
            Magic2 = (WORD)((lum * ((DWORD)HLSMAX + sat) + (HLSMAX / 2)) / HLSMAX);
        } else {
            Magic2 = (WORD)(lum + sat -
                            (WORD)(((lum * sat) + (DWORD)(HLSMAX / 2)) / HLSMAX));
        }
        Magic1 = (WORD)(2 * lum - Magic2);

        R = (WORD)(((HueToRGB(Magic1, Magic2, (WORD)(hue + (HLSMAX / 3))) *
                     (DWORD)RGBMAX + (HLSMAX / 2))) / HLSMAX);
        G = (WORD)(((HueToRGB(Magic1, Magic2, hue) *
                     (DWORD)RGBMAX + (HLSMAX / 2))) / HLSMAX);
        B = (WORD)(((HueToRGB(Magic1, Magic2, (WORD)(hue - (HLSMAX / 3))) *
                     (DWORD)RGBMAX + (HLSMAX / 2))) / HLSMAX);
    }
    return RGB(R, G, B);
}

WASM_EXPORT WORD GetGHue(void) { return gHue; }
WASM_EXPORT WORD GetGSat(void) { return gSat; }
WASM_EXPORT WORD GetGLum(void) { return gLum; }

/* ============================================================================
 * shell/comdlg32/parse.c
 * ============================================================================ */

WASM_EXPORT DWORD ParseFile(
    char *lpstrFileName,
    BOOL bLFNFileSystem,
    BOOL bWowApp,
    BOOL bNewStyle)
{
    SHORT nFile, nExt, nFileOffset, nExtOffset = 0;
    BOOL bExt;
    BOOL bWildcard;
    SHORT nNetwork = 0;
    BOOL bUNCPath = FALSE;
    char *lpstr = lpstrFileName;

    if (!lpstr || !*lpstr) {
        nFileOffset = PARSE_EMPTYSTRING;
        goto ParseFile_Failure;
    }

    if (*(lpstr + 1) == CHAR_COLON) {
        char cDrive = cd_tolowerA(*lpstr);
        if ((cDrive < CHAR_A) || (cDrive > CHAR_Z)) {
            nFileOffset = PARSE_INVALIDDRIVE;
            goto ParseFile_Failure;
        }
        lpstr += 2;
    }

    if ((*lpstr == CHAR_BSLASH) || (*lpstr == CHAR_SLASH && !bNewStyle)) {
        if (*++lpstr == CHAR_DOT) {
            if ((*++lpstr != CHAR_BSLASH) && (*lpstr != CHAR_SLASH || bNewStyle)) {
                if (!*lpstr) {
                    goto MustBeDir;
                } else {
                    lpstr--;
                }
            } else {
                ++lpstr;
            }
        } else if ((*lpstr == CHAR_BSLASH) && (*(lpstr - 1) == CHAR_BSLASH)) {
            ++lpstr;
            nNetwork = -1;
            bUNCPath = TRUE;
        } else if (*lpstr == CHAR_SLASH && !bNewStyle) {
            nFileOffset = PARSE_INVALIDDIRCHAR;
            goto ParseFile_Failure;
        }
    } else if (*lpstr == CHAR_DOT) {
        if (*++lpstr == CHAR_DOT) {
            ++lpstr;
        }
        if (!*lpstr) {
            goto MustBeDir;
        }
        if ((*lpstr != CHAR_BSLASH) && (*lpstr != CHAR_SLASH || bNewStyle)) {
            nFileOffset = 0;
            goto ParseFile_Failure;
        } else {
            ++lpstr;
        }
    }

    if (!*lpstr) {
        goto MustBeDir;
    }

    nFileOffset = nExtOffset = nFile = nExt = 0;
    bWildcard = bExt = FALSE;
    while (*lpstr) {
        if (((UCHAR)*lpstr) < CHAR_SPACE) {
            nFileOffset = PARSE_INVALIDCHAR;
            goto ParseFile_Failure;
        }
        switch (*lpstr) {
            case CHAR_COLON:
            case CHAR_BAR:
            case CHAR_LTHAN:
            case CHAR_QUOTE:
                nFileOffset = PARSE_INVALIDCHAR;
                goto ParseFile_Failure;

            case CHAR_SEMICOLON:
            case CHAR_COMMA:
            case CHAR_PLUS:
            case CHAR_LBRACKET:
            case CHAR_RBRACKET:
            case CHAR_EQUAL:
                if (!bLFNFileSystem) {
                    nFileOffset = PARSE_INVALIDCHAR;
                    goto ParseFile_Failure;
                } else {
                    goto RegularCharacter;
                }

            case CHAR_SLASH:
                if (bNewStyle) {
                    nFileOffset = PARSE_INVALIDCHAR;
                    goto ParseFile_Failure;
                }
                /* fall through */
            case CHAR_BSLASH:
                nNetwork++;
                if (bWildcard) {
                    nFileOffset = PARSE_WILDCARDINDIR;
                    goto ParseFile_Failure;
                }
                if (nFile == 0) {
                    nFileOffset = PARSE_INVALIDDIRCHAR;
                    goto ParseFile_Failure;
                } else {
                    ++lpstr;
                    if (!nNetwork && !*lpstr) {
                        nFileOffset = PARSE_INVALIDNETPATH;
                        goto ParseFile_Failure;
                    }
                    nFile = nExt = 0;
                    nExtOffset = 0;
                    bExt = FALSE;
                }
                break;

            case CHAR_SPACE: {
                char *lpSpace = lpstr;
                if (bLFNFileSystem) {
                    goto RegularCharacter;
                }
                *lpSpace = CHAR_NULL;
                while (*++lpSpace) {
                    if (*lpSpace != CHAR_SPACE) {
                        *lpstr = CHAR_SPACE;
                        nFileOffset = PARSE_INVALIDSPACE;
                        goto ParseFile_Failure;
                    }
                }
                break;
            }

            case CHAR_DOT:
                if (bNewStyle) {
                    nExtOffset = (SHORT)(lpstr - lpstrFileName);
                    goto RegularCharacter;
                }
                if (nFile == 0) {
                    nFileOffset = (SHORT)(lpstr - lpstrFileName);
                    if (*++lpstr == CHAR_DOT) {
                        ++lpstr;
                    }
                    if (!*lpstr) {
                        goto MustBeDir;
                    }
                    nFile++;
                    ++lpstr;
                } else {
                    nExtOffset = 0;
                    ++lpstr;
                    bExt = TRUE;
                }
                break;

            case CHAR_STAR:
            case CHAR_QMARK:
                bWildcard = TRUE;
                /* fall through */
            default:
RegularCharacter:
                if (bExt) {
                    if (++nExt == 1) {
                        nExtOffset = (SHORT)(lpstr - lpstrFileName);
                    }
                } else if (++nFile == 1) {
                    nFileOffset = (SHORT)(lpstr - lpstrFileName);
                }
                lpstr++;
                break;
        }
    }

    if (nNetwork == -1) {
        nFileOffset = PARSE_INVALIDNETPATH;
        goto ParseFile_Failure;
    } else if (bUNCPath) {
        if (!nNetwork) {
            *lpstr = CHAR_NULL;
            nFileOffset = PARSE_DIRECTORYNAME;
            goto ParseFile_Failure;
        } else if ((nNetwork == 1) && !nFile) {
            *lpstr = CHAR_NULL;
            nFileOffset = PARSE_DIRECTORYNAME;
            goto ParseFile_Failure;
        }
    }

    if (!nFile) {
MustBeDir:
        nFileOffset = PARSE_DIRECTORYNAME;
        goto ParseFile_Failure;
    }

    if (!bNewStyle) {
        if ((bWowApp) &&
            (lpstr - lpstrFileName >= 2) &&
            (*(lpstr - 1) == CHAR_DOT) &&
            (*(lpstr - 2) == CHAR_DOT)) {
            *(lpstr - 1) = CHAR_NULL;
        } else if (!nExt) {
ParseFile_Failure:
            if (!bNewStyle && lpstrFileName && lpstr) {
                nExtOffset = (SHORT)(lpstr - lpstrFileName);
            }
        }
    }

    return MAKELONG(nFileOffset, nExtOffset);
}

WASM_EXPORT int ParseFileNew(
    char *pszPath,
    int *pnExtOffset,
    BOOL bWowApp,
    BOOL bNewStyle)
{
    DWORD lRet = ParseFile(pszPath, TRUE, bWowApp, bNewStyle);
    if (pnExtOffset && pszPath) {
        int nExt = (int)(SHORT)HIWORD(lRet);
        *pnExtOffset = (nExt && *(pszPath + nExt)) ? nExt : 0;
    }
    return (int)(SHORT)LOWORD(lRet);
}

WASM_EXPORT int ParseFileOld(
    char *pszPath,
    int *pnExtOffset,
    int *pnOldExt,
    BOOL bWowApp,
    BOOL bNewStyle)
{
    DWORD lRet = ParseFile(pszPath, TRUE, bWowApp, bNewStyle);
    int nExt = (int)(SHORT)HIWORD(lRet);
    if (pnExtOffset) {
        *pnExtOffset = nExt;
    }
    if (pnOldExt) {
        *pnOldExt = (nExt && pszPath && *(pszPath + nExt)) ? nExt + 1 : 0;
    }
    return (int)(SHORT)LOWORD(lRet);
}

WASM_EXPORT char *PathRemoveBslash(char *lpszPath)
{
    int len;
    if (!lpszPath || !*lpszPath) {
        return lpszPath;
    }
    len = cd_strlenA(lpszPath) - 1;
    if (!cd_path_is_rootA(lpszPath) && (lpszPath[len] == CHAR_BSLASH)) {
        lpszPath[len] = CHAR_NULL;
    }
    return lpszPath + len;
}

WASM_EXPORT BOOL IsWild(const char *lpsz)
{
    if (!lpsz) {
        return FALSE;
    }
    return (cd_strchrA(lpsz, CHAR_STAR) != NULL) ||
           (cd_strchrA(lpsz, CHAR_QMARK) != NULL);
}

WASM_EXPORT void AppendExt(
    char *lpszPath,
    const char *lpExtension,
    BOOL bWildcard)
{
    WORD wOffset;
    SHORT i;
    char szExt[MAX_PATH + 1];

    if (!lpszPath || !lpExtension || !*lpExtension) {
        return;
    }
    wOffset = (WORD)cd_strlenA(lpszPath);
    if (bWildcard) {
        *(lpszPath + wOffset++) = CHAR_STAR;
    }
    *(lpszPath + wOffset++) = CHAR_DOT;
    for (i = 0; *(lpExtension + i) && i < MAX_PATH; i++) {
        szExt[i] = *(lpExtension + i);
    }
    szExt[i] = '\0';
    cd_path_remove_blanksA(szExt);
    cd_strcpyA(lpszPath + wOffset, szExt);
}

WASM_EXPORT BOOL IsUNC(const char *lpszPath)
{
    if (!lpszPath || !lpszPath[0] || !lpszPath[1]) {
        return FALSE;
    }
    if (lpszPath[0] == CHAR_BSLASH && lpszPath[1] == CHAR_BSLASH) {
        return TRUE;
    }
    if (lpszPath[1] == CHAR_COLON &&
        lpszPath[2] == CHAR_BSLASH &&
        lpszPath[3] == CHAR_BSLASH) {
        return TRUE;
    }
    return FALSE;
}

#define PORTARRAY 14

WASM_EXPORT BOOL PortName(char *lpszFileName)
{
    static const char *const szPorts[PORTARRAY] = {
        "LPT1", "LPT2", "LPT3", "LPT4",
        "COM1", "COM2", "COM3", "COM4",
        "EPT",  "NUL",  "PRN",  "CLOCK$",
        "CON",  "AUX"
    };
    int len;
    SHORT i;
    char cSave = '\0';
    char cSave2 = '\0';

    if (!lpszFileName) {
        return FALSE;
    }
    len = cd_strlenA(lpszFileName);
    if (len > 4) {
        cSave = lpszFileName[4];
        if (cSave == CHAR_DOT) {
            lpszFileName[4] = CHAR_NULL;
        }
    }
    if (len > 3) {
        cSave2 = lpszFileName[3];
        if (cSave2 == CHAR_DOT) {
            lpszFileName[3] = CHAR_NULL;
        }
    }

    for (i = 0; i < PORTARRAY; i++) {
        if (cd_strcmpiA(szPorts[i], lpszFileName) == 0) {
            break;
        }
    }

    if (len > 4) {
        lpszFileName[4] = cSave;
    }
    if (len > 3) {
        lpszFileName[3] = cSave2;
    }

    return (i != PORTARRAY);
}

/* ============================================================================
 * shell/comdlg32/fileopen.c (GetFileTitleA / GetFileTitleW via ParseFile path)
 * ============================================================================ */

WASM_EXPORT SHORT GetFileTitleA(
    const char *lpszFile,
    char *lpszTitle,
    WORD wBufSize)
{
    char localBuf[MAX_PATH + 1];
    int len;
    SHORT nNeeded;
    const char *lpszPtr;

    if (!lpszFile || !*lpszFile) {
        return PARSE_EMPTYSTRING;
    }

    len = cd_strlenA(lpszFile);
    if (len > MAX_PATH) {
        return PARSE_FILETOOLONG;
    }
    cd_strcpyA(localBuf, lpszFile);

    nNeeded = (SHORT)(int)LOWORD(ParseFile(localBuf, TRUE, FALSE, FALSE));
    if (nNeeded >= 0) {
        lpszPtr = localBuf + nNeeded;
        nNeeded = (SHORT)(cd_strlenA(lpszPtr) + 1);
        if (nNeeded <= (int)wBufSize) {
            if (cd_strchrA(lpszPtr, CHAR_STAR) || cd_strchrA(lpszPtr, CHAR_QMARK)) {
                nNeeded = PARSE_WILDCARDINFILE;
            } else {
                if (!lpszTitle) {
                    return nNeeded;
                }
                cd_strcpyA(lpszTitle, lpszPtr);
                len = cd_strlenA(lpszTitle);
                while (len > 0 && lpszTitle[len - 1] == CHAR_SPACE) {
                    lpszTitle[--len] = CHAR_NULL;
                }
                nNeeded = 0;
            }
        }
    }
    return nNeeded;
}

static DWORD cd_parse_fileW(const WCHAR *lpstrFileName)
{
    SHORT nFile, nExt, nFileOffset, nExtOffset = 0;
    BOOL bExt, bWildcard;
    SHORT nNetwork = 0;
    BOOL bUNCPath = FALSE;
    const WCHAR *lpstr = lpstrFileName;

    if (!lpstr || !*lpstr) {
        nFileOffset = PARSE_EMPTYSTRING;
        goto fail;
    }

    if (lpstr[1] == (WCHAR)CHAR_COLON) {
        WCHAR cDrive = lpstr[0];
        if (cDrive >= (WCHAR)CHAR_CAP_A && cDrive <= (WCHAR)CHAR_CAP_Z) {
            cDrive = (WCHAR)(cDrive + (CHAR_A - CHAR_CAP_A));
        }
        if (cDrive < (WCHAR)CHAR_A || cDrive > (WCHAR)CHAR_Z) {
            nFileOffset = PARSE_INVALIDDRIVE;
            goto fail;
        }
        lpstr += 2;
    }

    if (*lpstr == (WCHAR)CHAR_BSLASH || *lpstr == (WCHAR)CHAR_SLASH) {
        if (*++lpstr == (WCHAR)CHAR_DOT) {
            if (*++lpstr != (WCHAR)CHAR_BSLASH && *lpstr != (WCHAR)CHAR_SLASH) {
                if (!*lpstr) {
                    nFileOffset = PARSE_DIRECTORYNAME;
                    goto fail;
                }
                lpstr--;
            } else {
                ++lpstr;
            }
        } else if (*lpstr == (WCHAR)CHAR_BSLASH && *(lpstr - 1) == (WCHAR)CHAR_BSLASH) {
            ++lpstr;
            nNetwork = -1;
            bUNCPath = TRUE;
        } else if (*lpstr == (WCHAR)CHAR_SLASH) {
            nFileOffset = PARSE_INVALIDDIRCHAR;
            goto fail;
        }
    } else if (*lpstr == (WCHAR)CHAR_DOT) {
        if (*++lpstr == (WCHAR)CHAR_DOT) {
            ++lpstr;
        }
        if (!*lpstr) {
            nFileOffset = PARSE_DIRECTORYNAME;
            goto fail;
        }
        if (*lpstr != (WCHAR)CHAR_BSLASH && *lpstr != (WCHAR)CHAR_SLASH) {
            nFileOffset = 0;
            goto fail;
        }
        ++lpstr;
    }

    if (!*lpstr) {
        nFileOffset = PARSE_DIRECTORYNAME;
        goto fail;
    }

    nFileOffset = nExtOffset = nFile = nExt = 0;
    bWildcard = bExt = FALSE;
    while (*lpstr) {
        if (*lpstr < (WCHAR)CHAR_SPACE) {
            nFileOffset = PARSE_INVALIDCHAR;
            goto fail;
        }
        switch (*lpstr) {
            case (WCHAR)CHAR_COLON:
            case (WCHAR)CHAR_BAR:
            case (WCHAR)CHAR_LTHAN:
            case (WCHAR)CHAR_QUOTE:
                nFileOffset = PARSE_INVALIDCHAR;
                goto fail;

            case (WCHAR)CHAR_SLASH:
            case (WCHAR)CHAR_BSLASH:
                nNetwork++;
                if (bWildcard) {
                    nFileOffset = PARSE_WILDCARDINDIR;
                    goto fail;
                }
                if (nFile == 0) {
                    nFileOffset = PARSE_INVALIDDIRCHAR;
                    goto fail;
                }
                ++lpstr;
                if (!nNetwork && !*lpstr) {
                    nFileOffset = PARSE_INVALIDNETPATH;
                    goto fail;
                }
                nFile = nExt = 0;
                nExtOffset = 0;
                bExt = FALSE;
                break;

            case (WCHAR)CHAR_DOT:
                if (nFile == 0) {
                    nFileOffset = (SHORT)(lpstr - lpstrFileName);
                    if (*++lpstr == (WCHAR)CHAR_DOT) {
                        ++lpstr;
                    }
                    if (!*lpstr) {
                        nFileOffset = PARSE_DIRECTORYNAME;
                        goto fail;
                    }
                    nFile++;
                    ++lpstr;
                } else {
                    nExtOffset = 0;
                    ++lpstr;
                    bExt = TRUE;
                }
                break;

            case (WCHAR)CHAR_STAR:
            case (WCHAR)CHAR_QMARK:
                bWildcard = TRUE;
                /* fall through */
            default:
                if (bExt) {
                    if (++nExt == 1) {
                        nExtOffset = (SHORT)(lpstr - lpstrFileName);
                    }
                } else if (++nFile == 1) {
                    nFileOffset = (SHORT)(lpstr - lpstrFileName);
                }
                lpstr++;
                break;
        }
    }

    if (nNetwork == -1) {
        nFileOffset = PARSE_INVALIDNETPATH;
        goto fail;
    } else if (bUNCPath) {
        if (!nNetwork || (nNetwork == 1 && !nFile)) {
            nFileOffset = PARSE_DIRECTORYNAME;
            goto fail;
        }
    }

    if (!nFile) {
        nFileOffset = PARSE_DIRECTORYNAME;
        goto fail;
    }

    if (!nExt) {
fail:
        if (lpstrFileName && lpstr) {
            nExtOffset = (SHORT)(lpstr - lpstrFileName);
        }
    }

    return MAKELONG(nFileOffset, nExtOffset);
}

WASM_EXPORT SHORT GetFileTitleW(
    const WCHAR *lpszFile,
    WCHAR *lpszTitle,
    WORD wBufSize)
{
    int len;
    SHORT nNeeded;
    const WCHAR *lpszPtr;

    if (!lpszFile || !*lpszFile) {
        return PARSE_EMPTYSTRING;
    }

    nNeeded = (SHORT)(int)LOWORD(cd_parse_fileW(lpszFile));
    if (nNeeded >= 0) {
        lpszPtr = lpszFile + nNeeded;
        nNeeded = (SHORT)(cd_strlenW(lpszPtr) + 1);
        if (nNeeded <= (int)wBufSize) {
            if (cd_strchrW(lpszPtr, (WCHAR)CHAR_STAR) ||
                cd_strchrW(lpszPtr, (WCHAR)CHAR_QMARK)) {
                nNeeded = PARSE_WILDCARDINFILE;
            } else {
                if (!lpszTitle) {
                    return nNeeded;
                }
                cd_strcpyW(lpszTitle, lpszPtr);
                len = cd_strlenW(lpszTitle);
                while (len > 0 && lpszTitle[len - 1] == (WCHAR)CHAR_SPACE) {
                    lpszTitle[--len] = 0;
                }
                nNeeded = 0;
            }
        }
    }
    return nNeeded;
}
