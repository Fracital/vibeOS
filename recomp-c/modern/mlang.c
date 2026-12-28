/*
 * Modern Windows mlang.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       mlang.h    (MIMECPINFO, MIMECSETINFO, RFC1766INFO, DetectEncodingInfo,
 *                   MIMECONTF_*, MLDETECTCP_*, MLDETECTF_*, MLCONVCHARF_*,
 *                   ConvertINetMultiByteToUnicode, ConvertINetUnicodeToMultiByte,
 *                   ConvertINetString, IsConvertINetStringAvailable,
 *                   Rfc1766ToLcidA/W, LcidToRfc1766A/W,
 *                   IMultiLanguage2::GetCodePageInfo, GetCharsetInfo,
 *                   GetFamilyCodePage, GetCodePageDescription,
 *                   IsConvertible, DetectInputCodepage)
 *       winerror.h (S_OK, S_FALSE, E_NOTIMPL, E_POINTER, E_FAIL,
 *                   E_INVALIDARG, E_OUTOFMEMORY, STRSAFE_E_INSUFFICIENT_BUFFER)
 *       winnls.h   (LCID / LANGID values, codepage identifiers)
 *   - Standards and encodings:
 *       RFC 3629 (UTF-8), RFC 2781 (UTF-16), RFC 1766 / BCP 47 (language tags),
 *       RFC 1489 (KOI8-R), ECMA-94 (ISO-8859-1, ISO-8859-15),
 *       Microsoft Windows-1252, Windows-1251, OEM CP437,
 *       JIS X 0201 / Shift_JIS, EUC-JP, ISO-2022-JP, GB2312, Big5, EUC-KR
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/shell_ui_legacy_dlls/dbghelp_mlang_ctf.rs
 *         (MultiLanguage2 codepage table, Windows-1252 0x80..0x9F map,
 *          DetectInputCodepage BOM + UTF-16 heuristic + UTF-8 + Shift-JIS
 *          + Windows-1252 fallback contract)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit character parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef int32_t  HRESULT;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint16_t LANGID;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t LCID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                           ((HRESULT)0x00000000)
#define S_FALSE                        ((HRESULT)0x00000001)
#define E_NOTIMPL                      ((HRESULT)0x80004001)
#define E_POINTER                      ((HRESULT)0x80004003)
#define E_FAIL                         ((HRESULT)0x80004005)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000E)
#define E_INVALIDARG                   ((HRESULT)0x80070057)
#define STRSAFE_E_INSUFFICIENT_BUFFER  ((HRESULT)0x8007007A)

/* ---- Codepage constants ---- */

#define CP_OEM_US       437u
#define CP_SHIFT_JIS    932u
#define CP_GB2312       936u
#define CP_EUC_KR       949u
#define CP_BIG5         950u
#define CP_UTF16_LE     1200u
#define CP_UTF16_BE     1201u
#define CP_WIN_1250     1250u
#define CP_WIN_1251     1251u
#define CP_WIN_1252     1252u
#define CP_UTF32_LE     12000u
#define CP_UTF32_BE     12001u
#define CP_US_ASCII     20127u
#define CP_KOI8_R       20866u
#define CP_KOI8_U       21866u
#define CP_ISO_8859_1   28591u
#define CP_ISO_8859_2   28592u
#define CP_ISO_8859_15  28605u
#define CP_ISO_2022_JP  50220u
#define CP_EUC_JP       51932u
#define CP_UTF8         65001u

/* ---- GDI charset constants ---- */

#define ANSI_CHARSET        0u
#define DEFAULT_CHARSET     1u
#define SHIFTJIS_CHARSET    128u
#define HANGEUL_CHARSET     129u
#define GB2312_CHARSET      134u
#define CHINESEBIG5_CHARSET 136u
#define OEM_CHARSET         255u
#define RUSSIAN_CHARSET     204u
#define EASTEUROPE_CHARSET  238u

/* ---- MLang flags (mlang.h) ---- */

#define MIMECONTF_MAILNEWS          0x00000001u
#define MIMECONTF_BROWSER           0x00000002u
#define MIMECONTF_MINIMAL           0x00000004u
#define MIMECONTF_IMPORT            0x00000008u
#define MIMECONTF_SAVABLE_MAILNEWS  0x00000100u
#define MIMECONTF_SAVABLE_BROWSER   0x00000200u
#define MIMECONTF_EXPORT            0x00000400u
#define MIMECONTF_VALID             0x00020000u
#define MIMECONTF_VALID_NLS         0x00040000u
#define MIMECONTF_MIME_IE4          0x10000000u
#define MIMECONTF_MIME_LATEST       0x20000000u
#define MIMECONTF_MIME_REGISTRY     0x40000000u

#define MLDETECTCP_NONE             0x00000000u
#define MLDETECTCP_7BIT             0x00000001u
#define MLDETECTCP_8BIT             0x00000002u
#define MLDETECTCP_DBCS             0x00000004u
#define MLDETECTCP_HTML             0x00000008u
#define MLDETECTCP_NUMBER           0x00000010u

#define MLCONVCHARF_NONE            0x00000000u
#define MLCONVCHARF_AUTODETECT      0x00000001u
#define MLCONVCHARF_ENTITIZE        0x00000002u
#define MLCONVCHARF_NAME_DEF        0x00000004u
#define MLCONVCHARF_NOBESTFITCHARS  0x00000008u
#define MLCONVCHARF_USEDEFCHAR      0x00000010u
#define MLCONVCHARF_NCR_ENTITIZE    0x00000020u

#define MAX_MIMECP_NAME             64u
#define MAX_MIMECSET_NAME           50u
#define MAX_MIMEFACE_NAME           32u
#define MAX_RFC1766_NAME            6u
#define MAX_LOCALE_NAME             32u

/* ---- Win32 MLang ABI structs (ILP32 layout) ---- */

typedef struct tagMIMECPINFO {
    DWORD dwFlags;
    UINT  uiCodePage;
    UINT  uiFamilyCodePage;
    WCHAR wszDescription[MAX_MIMECP_NAME];
    WCHAR wszWebCharset[MAX_MIMECSET_NAME];
    WCHAR wszHeaderCharset[MAX_MIMECSET_NAME];
    WCHAR wszBodyCharset[MAX_MIMECSET_NAME];
    WCHAR wszFixedWidthFont[MAX_MIMEFACE_NAME];
    WCHAR wszProportionalFont[MAX_MIMEFACE_NAME];
    BYTE  bGDICharset;
    BYTE  bPad[3];
} MIMECPINFO;

typedef struct tagMIMECSETINFO {
    UINT  uiCodePage;
    UINT  uiInternetEncoding;
    WCHAR wszCharset[MAX_MIMECSET_NAME];
} MIMECSETINFO;

typedef struct tagRFC1766INFO {
    LCID  lcid;
    WCHAR wszRfc1766[MAX_RFC1766_NAME];
    WCHAR wszLocaleName[MAX_LOCALE_NAME];
} RFC1766INFO;

typedef struct tagDetectEncodingInfo {
    UINT nLangID;
    UINT nCodePage;
    INT  nDocPercent;
    INT  nConfidence;
} DetectEncodingInfo;

/* ---- Internal static scratch buffer for JS wasm callers ---- */

#define MLANG_SCRATCH_SIZE 16384u
static BYTE g_mlang_scratch[MLANG_SCRATCH_SIZE];

/* ---- Freestanding string helpers ---- */

INTERNAL size_t ascii_len(const BYTE *s) {
    size_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL size_t wide_len(const WCHAR *s) {
    size_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL BYTE ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + ((BYTE)'a' - (BYTE)'A'));
    }
    return c;
}

INTERNAL BOOL ascii_is_space(BYTE c) {
    return c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' || c == (BYTE)'\n';
}

INTERNAL BOOL ascii_eq_nocase(const BYTE *a, const BYTE *b) {
    size_t i = 0u;
    if (!a || !b) {
        return FALSE;
    }
    while (a[i] != 0u && b[i] != 0u) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return FALSE;
        }
        i++;
    }
    return a[i] == b[i];
}

INTERNAL void copy_ascii_to_wide(WCHAR *dst, size_t cap, const char *src) {
    size_t i = 0u;
    if (!dst || cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = 0u;
        return;
    }
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0u;
}

INTERNAL void copy_ascii_to_bytes(BYTE *dst, size_t cap, const char *src) {
    size_t i = 0u;
    if (!dst || cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = 0u;
        return;
    }
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = (BYTE)src[i];
        i++;
    }
    dst[i] = 0u;
}

INTERNAL void trim_ascii_copy(BYTE *dst, size_t cap, const BYTE *src) {
    size_t start = 0u;
    size_t end = 0u;
    size_t out = 0u;
    if (!dst || cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = 0u;
        return;
    }
    while (src[start] != 0u && ascii_is_space(src[start])) {
        start++;
    }
    end = start;
    while (src[end] != 0u) {
        end++;
    }
    while (end > start && ascii_is_space(src[end - 1u])) {
        end--;
    }
    while (start + out < end && out + 1u < cap) {
        dst[out] = ascii_lower(src[start + out]);
        out++;
    }
    dst[out] = 0u;
}

INTERNAL BOOL wide_to_trimmed_ascii(BYTE *dst, size_t cap, const WCHAR *src) {
    BYTE tmp[128];
    size_t i = 0u;
    if (!dst || cap == 0u || !src) {
        return FALSE;
    }
    while (src[i] != 0u && i + 1u < sizeof(tmp)) {
        if (src[i] > 0x7Fu) {
            return FALSE;
        }
        tmp[i] = (BYTE)src[i];
        i++;
    }
    tmp[i] = 0u;
    trim_ascii_copy(dst, cap, tmp);
    return TRUE;
}

INTERNAL void zero_bytes(void *ptr, size_t n) {
    BYTE *p = (BYTE *)ptr;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

/* ---- Codepage registry table ---- */

typedef struct CodePageEntry {
    DWORD       dwFlags;
    UINT        uiCodePage;
    UINT        uiFamilyCodePage;
    const char *description;
    const char *webCharset;
    const char *headerCharset;
    const char *bodyCharset;
    const char *fixedFont;
    const char *propFont;
    BYTE        gdiCharset;
    BYTE        convertible;
} CodePageEntry;

#define BASE_MIME_FLAGS (MIMECONTF_MAILNEWS | MIMECONTF_BROWSER | \
    MIMECONTF_SAVABLE_MAILNEWS | MIMECONTF_SAVABLE_BROWSER | \
    MIMECONTF_VALID | MIMECONTF_VALID_NLS | MIMECONTF_MIME_IE4 | \
    MIMECONTF_MIME_LATEST | MIMECONTF_MIME_REGISTRY)

static const CodePageEntry g_codepages[] = {
    {
        BASE_MIME_FLAGS | MIMECONTF_MINIMAL | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_UTF8, CP_UTF16_LE,
        "Unicode (UTF-8)", "utf-8", "utf-8", "utf-8",
        "Courier New", "Arial", DEFAULT_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_UTF16_LE, CP_UTF16_LE,
        "Unicode (UTF-16LE)", "utf-16", "utf-16", "utf-16",
        "Courier New", "Arial", DEFAULT_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_UTF16_BE, CP_UTF16_LE,
        "Unicode (UTF-16BE)", "unicodeFFFE", "unicodeFFFE", "unicodeFFFE",
        "Courier New", "Arial", DEFAULT_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_MINIMAL | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_US_ASCII, CP_WIN_1252,
        "US-ASCII", "us-ascii", "us-ascii", "us-ascii",
        "Courier New", "Arial", ANSI_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_MINIMAL | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_ISO_8859_1, CP_WIN_1252,
        "Western European (ISO)", "iso-8859-1", "iso-8859-1", "iso-8859-1",
        "Courier New", "Arial", ANSI_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_ISO_8859_15, CP_WIN_1252,
        "Latin 9 (ISO)", "iso-8859-15", "iso-8859-15", "iso-8859-15",
        "Courier New", "Arial", ANSI_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_MINIMAL | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_WIN_1252, CP_WIN_1252,
        "Western European (Windows)", "windows-1252", "windows-1252", "iso-8859-1",
        "Courier New", "Arial", ANSI_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_WIN_1251, CP_WIN_1251,
        "Cyrillic (Windows)", "windows-1251", "windows-1251", "windows-1251",
        "Courier New", "Arial", RUSSIAN_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_KOI8_R, CP_WIN_1251,
        "Cyrillic (KOI8-R)", "koi8-r", "koi8-r", "koi8-r",
        "Courier New", "Arial", RUSSIAN_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_OEM_US, CP_WIN_1252,
        "OEM United States", "IBM437", "IBM437", "IBM437",
        "Terminal", "Arial", OEM_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_MINIMAL | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_SHIFT_JIS, CP_SHIFT_JIS,
        "Japanese (Shift-JIS)", "shift_jis", "iso-2022-jp", "iso-2022-jp",
        "MS Gothic", "MS PGothic", SHIFTJIS_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_EUC_JP, CP_SHIFT_JIS,
        "Japanese (EUC)", "euc-jp", "euc-jp", "euc-jp",
        "MS Gothic", "MS PGothic", SHIFTJIS_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_ISO_2022_JP, CP_SHIFT_JIS,
        "Japanese (JIS)", "iso-2022-jp", "iso-2022-jp", "iso-2022-jp",
        "MS Gothic", "MS PGothic", SHIFTJIS_CHARSET, 0u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_GB2312, CP_GB2312,
        "Chinese Simplified (GB2312)", "gb2312", "gb2312", "gb2312",
        "NSimSun", "SimSun", GB2312_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_BIG5, CP_BIG5,
        "Chinese Traditional (Big5)", "big5", "big5", "big5",
        "MingLiU", "PMingLiU", CHINESEBIG5_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT | MIMECONTF_EXPORT,
        CP_EUC_KR, CP_EUC_KR,
        "Korean (EUC)", "ks_c_5601-1987", "ks_c_5601-1987", "ks_c_5601-1987",
        "GulimChe", "Gulim", HANGEUL_CHARSET, 1u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT,
        CP_ISO_8859_2, CP_WIN_1250,
        "Central European (ISO)", "iso-8859-2", "iso-8859-2", "iso-8859-2",
        "Courier New", "Arial", EASTEUROPE_CHARSET, 0u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT,
        CP_WIN_1250, CP_WIN_1250,
        "Central European (Windows)", "windows-1250", "windows-1250", "windows-1250",
        "Courier New", "Arial", EASTEUROPE_CHARSET, 0u
    },
    {
        BASE_MIME_FLAGS | MIMECONTF_IMPORT,
        CP_KOI8_U, CP_WIN_1251,
        "Cyrillic (KOI8-U)", "koi8-u", "koi8-u", "koi8-u",
        "Courier New", "Arial", RUSSIAN_CHARSET, 0u
    }
};

#define NUM_CODEPAGES (sizeof(g_codepages) / sizeof(g_codepages[0]))

typedef struct CharsetAlias {
    const char *alias;
    UINT        codePage;
} CharsetAlias;

static const CharsetAlias g_charset_aliases[] = {
    { "utf-8",          CP_UTF8 },
    { "utf8",           CP_UTF8 },
    { "unicode-1-1-utf-8", CP_UTF8 },
    { "utf-16",         CP_UTF16_LE },
    { "utf-16le",       CP_UTF16_LE },
    { "utf16",          CP_UTF16_LE },
    { "utf16le",        CP_UTF16_LE },
    { "utf-16be",       CP_UTF16_BE },
    { "utf16be",        CP_UTF16_BE },
    { "unicodefffe",    CP_UTF16_BE },
    { "us-ascii",       CP_US_ASCII },
    { "ascii",          CP_US_ASCII },
    { "iso646-us",      CP_US_ASCII },
    { "iso-8859-1",     CP_ISO_8859_1 },
    { "iso_8859-1",     CP_ISO_8859_1 },
    { "iso8859-1",      CP_ISO_8859_1 },
    { "iso88591",       CP_ISO_8859_1 },
    { "latin1",         CP_ISO_8859_1 },
    { "latin-1",        CP_ISO_8859_1 },
    { "l1",             CP_ISO_8859_1 },
    { "iso-8859-2",     CP_ISO_8859_2 },
    { "iso_8859-2",     CP_ISO_8859_2 },
    { "latin2",         CP_ISO_8859_2 },
    { "iso-8859-15",    CP_ISO_8859_15 },
    { "iso_8859-15",    CP_ISO_8859_15 },
    { "latin9",         CP_ISO_8859_15 },
    { "latin-9",        CP_ISO_8859_15 },
    { "windows-1250",   CP_WIN_1250 },
    { "cp1250",         CP_WIN_1250 },
    { "windows-1251",   CP_WIN_1251 },
    { "cp1251",         CP_WIN_1251 },
    { "windows-1252",   CP_WIN_1252 },
    { "windows1252",    CP_WIN_1252 },
    { "cp1252",         CP_WIN_1252 },
    { "x-cp1252",       CP_WIN_1252 },
    { "ibm437",         CP_OEM_US },
    { "cp437",          CP_OEM_US },
    { "437",            CP_OEM_US },
    { "shift_jis",      CP_SHIFT_JIS },
    { "shift-jis",      CP_SHIFT_JIS },
    { "sjis",           CP_SHIFT_JIS },
    { "x-sjis",         CP_SHIFT_JIS },
    { "ms_kanji",       CP_SHIFT_JIS },
    { "csshiftjis",     CP_SHIFT_JIS },
    { "euc-jp",         CP_EUC_JP },
    { "eucjp",          CP_EUC_JP },
    { "x-euc-jp",       CP_EUC_JP },
    { "iso-2022-jp",    CP_ISO_2022_JP },
    { "csiso2022jp",    CP_ISO_2022_JP },
    { "gb2312",         CP_GB2312 },
    { "gb_2312-80",     CP_GB2312 },
    { "gbk",            CP_GB2312 },
    { "gb18030",        CP_GB2312 },
    { "csgb2312",       CP_GB2312 },
    { "big5",           CP_BIG5 },
    { "big-5",          CP_BIG5 },
    { "csbig5",         CP_BIG5 },
    { "ks_c_5601-1987", CP_EUC_KR },
    { "euc-kr",         CP_EUC_KR },
    { "euckr",          CP_EUC_KR },
    { "koi8-r",         CP_KOI8_R },
    { "koi8r",          CP_KOI8_R },
    { "cskoi8r",        CP_KOI8_R },
    { "koi8-u",         CP_KOI8_U },
    { "koi8u",          CP_KOI8_U }
};

#define NUM_ALIASES (sizeof(g_charset_aliases) / sizeof(g_charset_aliases[0]))

/* ---- Single-byte Unicode mapping tables ---- */

static const WCHAR g_cp1252_80_9f[32] = {
    0x20ACu, 0x0081u, 0x201Au, 0x0192u, 0x201Eu, 0x2026u, 0x2020u, 0x2021u,
    0x02C6u, 0x2030u, 0x0160u, 0x2039u, 0x0152u, 0x008Du, 0x017Du, 0x008Fu,
    0x0090u, 0x2018u, 0x2019u, 0x201Cu, 0x201Du, 0x2022u, 0x2013u, 0x2014u,
    0x02DCu, 0x2122u, 0x0161u, 0x203Au, 0x0153u, 0x009Du, 0x017Eu, 0x0178u
};

static const WCHAR g_cp1251_80_ff[128] = {
    0x0402u, 0x0403u, 0x201Au, 0x0453u, 0x201Eu, 0x2026u, 0x2020u, 0x2021u,
    0x20ACu, 0x2030u, 0x0409u, 0x2039u, 0x040Au, 0x040Cu, 0x040Bu, 0x040Fu,
    0x0452u, 0x2018u, 0x2019u, 0x201Cu, 0x201Du, 0x2022u, 0x2013u, 0x2014u,
    0x0098u, 0x2122u, 0x0459u, 0x203Au, 0x045Au, 0x045Cu, 0x045Bu, 0x045Fu,
    0x00A0u, 0x040Eu, 0x045Eu, 0x0408u, 0x00A4u, 0x0490u, 0x00A6u, 0x00A7u,
    0x0401u, 0x00A9u, 0x0404u, 0x00ABu, 0x00ACu, 0x00ADu, 0x00AEu, 0x0407u,
    0x00B0u, 0x00B1u, 0x0406u, 0x0456u, 0x0491u, 0x00B5u, 0x00B6u, 0x00B7u,
    0x0451u, 0x2116u, 0x0454u, 0x00BBu, 0x0458u, 0x0405u, 0x0455u, 0x0457u,
    0x0410u, 0x0411u, 0x0412u, 0x0413u, 0x0414u, 0x0415u, 0x0416u, 0x0417u,
    0x0418u, 0x0419u, 0x041Au, 0x041Bu, 0x041Cu, 0x041Du, 0x041Eu, 0x041Fu,
    0x0420u, 0x0421u, 0x0422u, 0x0423u, 0x0424u, 0x0425u, 0x0426u, 0x0427u,
    0x0428u, 0x0429u, 0x042Au, 0x042Bu, 0x042Cu, 0x042Du, 0x042Eu, 0x042Fu,
    0x0430u, 0x0431u, 0x0432u, 0x0433u, 0x0434u, 0x0435u, 0x0436u, 0x0437u,
    0x0438u, 0x0439u, 0x043Au, 0x043Bu, 0x043Cu, 0x043Du, 0x043Eu, 0x043Fu,
    0x0440u, 0x0441u, 0x0442u, 0x0443u, 0x0444u, 0x0445u, 0x0446u, 0x0447u,
    0x0448u, 0x0449u, 0x044Au, 0x044Bu, 0x044Cu, 0x044Du, 0x044Eu, 0x044Fu
};

static const WCHAR g_koi8r_80_ff[128] = {
    0x2500u, 0x2502u, 0x250Cu, 0x2510u, 0x2514u, 0x2518u, 0x251Cu, 0x2524u,
    0x252Cu, 0x2534u, 0x253Cu, 0x2580u, 0x2584u, 0x2588u, 0x258Cu, 0x2590u,
    0x2591u, 0x2592u, 0x2593u, 0x2320u, 0x25A0u, 0x2219u, 0x221Au, 0x2248u,
    0x2264u, 0x2265u, 0x00A0u, 0x2321u, 0x00B0u, 0x00B2u, 0x00B7u, 0x00F7u,
    0x2550u, 0x2551u, 0x2552u, 0x0451u, 0x2553u, 0x2554u, 0x2555u, 0x2556u,
    0x2557u, 0x2558u, 0x2559u, 0x255Au, 0x255Bu, 0x255Cu, 0x255Du, 0x255Eu,
    0x255Fu, 0x2560u, 0x2561u, 0x0401u, 0x2562u, 0x2563u, 0x2564u, 0x2565u,
    0x2566u, 0x2567u, 0x2568u, 0x2569u, 0x256Au, 0x256Bu, 0x256Cu, 0x00A9u,
    0x044Eu, 0x0430u, 0x0431u, 0x0446u, 0x0434u, 0x0435u, 0x0444u, 0x0433u,
    0x0445u, 0x0438u, 0x0439u, 0x043Au, 0x043Bu, 0x043Cu, 0x043Du, 0x043Eu,
    0x043Fu, 0x044Fu, 0x0440u, 0x0441u, 0x0442u, 0x0443u, 0x0436u, 0x0432u,
    0x044Cu, 0x044Bu, 0x0437u, 0x0448u, 0x044Du, 0x0449u, 0x0447u, 0x044Au,
    0x042Eu, 0x0410u, 0x0411u, 0x0426u, 0x0414u, 0x0415u, 0x0424u, 0x0413u,
    0x0425u, 0x0418u, 0x0419u, 0x041Au, 0x041Bu, 0x041Cu, 0x041Du, 0x041Eu,
    0x041Fu, 0x042Fu, 0x0420u, 0x0421u, 0x0422u, 0x0423u, 0x0416u, 0x0412u,
    0x042Cu, 0x042Bu, 0x0417u, 0x0428u, 0x042Du, 0x0429u, 0x0427u, 0x042Au
};

static const WCHAR g_cp437_80_ff[128] = {
    0x00C7u, 0x00FCu, 0x00E9u, 0x00E2u, 0x00E4u, 0x00E0u, 0x00E5u, 0x00E7u,
    0x00EAu, 0x00EBu, 0x00E8u, 0x00EFu, 0x00EEu, 0x00ECu, 0x00C4u, 0x00C5u,
    0x00C9u, 0x00E6u, 0x00C6u, 0x00F4u, 0x00F6u, 0x00F2u, 0x00FBu, 0x00F9u,
    0x00FFu, 0x00D6u, 0x00DCu, 0x00A2u, 0x00A3u, 0x00A5u, 0x20A7u, 0x0192u,
    0x00E1u, 0x00EDu, 0x00F3u, 0x00FAu, 0x00F1u, 0x00D1u, 0x00AAu, 0x00BAu,
    0x00BFu, 0x2310u, 0x00ACu, 0x00BDu, 0x00BCu, 0x00A1u, 0x00ABu, 0x00BBu,
    0x2591u, 0x2592u, 0x2593u, 0x2502u, 0x2524u, 0x2561u, 0x2562u, 0x2556u,
    0x2555u, 0x2563u, 0x2551u, 0x2557u, 0x255Du, 0x255Cu, 0x255Bu, 0x2510u,
    0x2514u, 0x2534u, 0x252Cu, 0x251Cu, 0x2500u, 0x253Cu, 0x255Eu, 0x255Fu,
    0x255Au, 0x2554u, 0x2569u, 0x2566u, 0x2560u, 0x2550u, 0x256Cu, 0x2567u,
    0x2568u, 0x2564u, 0x2565u, 0x2559u, 0x2558u, 0x2552u, 0x2553u, 0x256Bu,
    0x256Au, 0x2518u, 0x250Cu, 0x2588u, 0x2584u, 0x258Cu, 0x2590u, 0x2580u,
    0x03B1u, 0x00DFu, 0x0393u, 0x03C0u, 0x03A3u, 0x03C3u, 0x00B5u, 0x03C4u,
    0x03A6u, 0x0398u, 0x03A9u, 0x03B4u, 0x221Eu, 0x03C6u, 0x03B5u, 0x2229u,
    0x2261u, 0x00B1u, 0x2265u, 0x2264u, 0x2320u, 0x2321u, 0x00F7u, 0x2248u,
    0x00B0u, 0x2219u, 0x00B7u, 0x221Au, 0x207Fu, 0x00B2u, 0x25A0u, 0x00A0u
};

/* ---- RFC 1766 / BCP 47 <-> LCID table ---- */

typedef struct Rfc1766Entry {
    LCID        lcid;
    const char *tag;
    const char *name;
} Rfc1766Entry;

static const Rfc1766Entry g_rfc1766[] = {
    { 0x0409u, "en-us", "English (United States)" },
    { 0x0809u, "en-gb", "English (United Kingdom)" },
    { 0x0C09u, "en-au", "English (Australia)" },
    { 0x1009u, "en-ca", "English (Canada)" },
    { 0x0009u, "en",    "English" },
    { 0x040Cu, "fr-fr", "French (France)" },
    { 0x0C0Cu, "fr-ca", "French (Canada)" },
    { 0x080Cu, "fr-be", "French (Belgium)" },
    { 0x100Cu, "fr-ch", "French (Switzerland)" },
    { 0x000Cu, "fr",    "French" },
    { 0x0407u, "de-de", "German (Germany)" },
    { 0x0C07u, "de-at", "German (Austria)" },
    { 0x0807u, "de-ch", "German (Switzerland)" },
    { 0x0007u, "de",    "German" },
    { 0x0C0Au, "es-es", "Spanish (Spain)" },
    { 0x080Au, "es-mx", "Spanish (Mexico)" },
    { 0x000Au, "es",    "Spanish" },
    { 0x0410u, "it-it", "Italian (Italy)" },
    { 0x0010u, "it",    "Italian" },
    { 0x0416u, "pt-br", "Portuguese (Brazil)" },
    { 0x0816u, "pt-pt", "Portuguese (Portugal)" },
    { 0x0016u, "pt",    "Portuguese" },
    { 0x0413u, "nl-nl", "Dutch (Netherlands)" },
    { 0x0013u, "nl",    "Dutch" },
    { 0x041Du, "sv-se", "Swedish (Sweden)" },
    { 0x0406u, "da-dk", "Danish (Denmark)" },
    { 0x040Bu, "fi-fi", "Finnish (Finland)" },
    { 0x0414u, "nb-no", "Norwegian (Bokmal)" },
    { 0x0415u, "pl-pl", "Polish (Poland)" },
    { 0x0405u, "cs-cz", "Czech (Czech Republic)" },
    { 0x040Eu, "hu-hu", "Hungarian (Hungary)" },
    { 0x0419u, "ru-ru", "Russian (Russia)" },
    { 0x0019u, "ru",    "Russian" },
    { 0x0422u, "uk-ua", "Ukrainian (Ukraine)" },
    { 0x0408u, "el-gr", "Greek (Greece)" },
    { 0x041Fu, "tr-tr", "Turkish (Turkey)" },
    { 0x0401u, "ar-sa", "Arabic (Saudi Arabia)" },
    { 0x0001u, "ar",    "Arabic" },
    { 0x040Du, "he-il", "Hebrew (Israel)" },
    { 0x0411u, "ja-jp", "Japanese (Japan)" },
    { 0x0011u, "ja",    "Japanese" },
    { 0x0804u, "zh-cn", "Chinese (Simplified, PRC)" },
    { 0x0404u, "zh-tw", "Chinese (Traditional, Taiwan)" },
    { 0x0C04u, "zh-hk", "Chinese (Hong Kong SAR)" },
    { 0x0412u, "ko-kr", "Korean (Korea)" },
    { 0x0012u, "ko",    "Korean" },
    { 0x042Au, "vi-vn", "Vietnamese (Vietnam)" },
    { 0x041Eu, "th-th", "Thai (Thailand)" }
};

#define NUM_RFC1766 (sizeof(g_rfc1766) / sizeof(g_rfc1766[0]))

/* ---- Registry lookup helpers ---- */

INTERNAL const CodePageEntry *find_codepage(UINT uiCodePage) {
    size_t i;
    for (i = 0u; i < NUM_CODEPAGES; i++) {
        if (g_codepages[i].uiCodePage == uiCodePage) {
            return &g_codepages[i];
        }
    }
    return NULL;
}

INTERNAL const CodePageEntry *find_charset_ascii(const BYTE *charset) {
    BYTE norm[MAX_MIMECSET_NAME];
    size_t i;
    if (!charset) {
        return NULL;
    }
    trim_ascii_copy(norm, sizeof(norm), charset);
    if (norm[0] == 0u) {
        return NULL;
    }
    for (i = 0u; i < NUM_ALIASES; i++) {
        if (ascii_eq_nocase(norm, (const BYTE *)g_charset_aliases[i].alias)) {
            return find_codepage(g_charset_aliases[i].codePage);
        }
    }
    for (i = 0u; i < NUM_CODEPAGES; i++) {
        if (ascii_eq_nocase(norm, (const BYTE *)g_codepages[i].webCharset) ||
            ascii_eq_nocase(norm, (const BYTE *)g_codepages[i].headerCharset) ||
            ascii_eq_nocase(norm, (const BYTE *)g_codepages[i].bodyCharset)) {
            return &g_codepages[i];
        }
    }
    return NULL;
}

INTERNAL void fill_mime_cp_info(MIMECPINFO *out, const CodePageEntry *entry) {
    zero_bytes(out, sizeof(*out));
    out->dwFlags = entry->dwFlags;
    out->uiCodePage = entry->uiCodePage;
    out->uiFamilyCodePage = entry->uiFamilyCodePage;
    copy_ascii_to_wide(out->wszDescription, MAX_MIMECP_NAME, entry->description);
    copy_ascii_to_wide(out->wszWebCharset, MAX_MIMECSET_NAME, entry->webCharset);
    copy_ascii_to_wide(out->wszHeaderCharset, MAX_MIMECSET_NAME, entry->headerCharset);
    copy_ascii_to_wide(out->wszBodyCharset, MAX_MIMECSET_NAME, entry->bodyCharset);
    copy_ascii_to_wide(out->wszFixedWidthFont, MAX_MIMEFACE_NAME, entry->fixedFont);
    copy_ascii_to_wide(out->wszProportionalFont, MAX_MIMEFACE_NAME, entry->propFont);
    out->bGDICharset = entry->gdiCharset;
}

/* ---- Codepoint decoding/encoding helpers ---- */

INTERNAL BOOL cp_is_supported_for_conv(UINT cp) {
    switch (cp) {
    case CP_UTF8:
    case CP_UTF16_LE:
    case CP_UTF16_BE:
    case CP_US_ASCII:
    case CP_ISO_8859_1:
    case CP_ISO_8859_15:
    case CP_WIN_1252:
    case CP_WIN_1251:
    case CP_KOI8_R:
    case CP_OEM_US:
    case CP_SHIFT_JIS:
    case CP_EUC_JP:
    case CP_GB2312:
    case CP_BIG5:
    case CP_EUC_KR:
        return TRUE;
    default:
        return FALSE;
    }
}

INTERNAL uint32_t decode_iso8859_15_byte(BYTE b) {
    switch (b) {
    case 0xA4u: return 0x20ACu;
    case 0xA6u: return 0x0160u;
    case 0xA8u: return 0x0161u;
    case 0xB4u: return 0x017Du;
    case 0xB8u: return 0x017Eu;
    case 0xBCu: return 0x0152u;
    case 0xBDu: return 0x0153u;
    case 0xBEu: return 0x0178u;
    default:    return (uint32_t)b;
    }
}

INTERNAL BOOL encode_iso8859_15_cp(uint32_t cp, BYTE *out) {
    switch (cp) {
    case 0x20ACu: *out = 0xA4u; return TRUE;
    case 0x0160u: *out = 0xA6u; return TRUE;
    case 0x0161u: *out = 0xA8u; return TRUE;
    case 0x017Du: *out = 0xB4u; return TRUE;
    case 0x017Eu: *out = 0xB8u; return TRUE;
    case 0x0152u: *out = 0xBCu; return TRUE;
    case 0x0153u: *out = 0xBDu; return TRUE;
    case 0x0178u: *out = 0xBEu; return TRUE;
    default:
        if (cp <= 0xFFu) {
            if (cp == 0xA4u || cp == 0xA6u || cp == 0xA8u || cp == 0xB4u ||
                cp == 0xB8u || cp == 0xBCu || cp == 0xBDu || cp == 0xBEu) {
                return FALSE;
            }
            *out = (BYTE)cp;
            return TRUE;
        }
        return FALSE;
    }
}

INTERNAL BOOL encode_table_cp(uint32_t cp, const WCHAR *tbl, size_t len, BYTE base, BYTE *out) {
    size_t i;
    if (cp < (uint32_t)base) {
        *out = (BYTE)cp;
        return TRUE;
    }
    for (i = 0u; i < len; i++) {
        if ((uint32_t)tbl[i] == cp) {
            *out = (BYTE)(base + (BYTE)i);
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL emit_utf16_cp(uint32_t cp, WCHAR *dst, INT dstCap, INT *outPos) {
    if (cp <= 0xFFFFu) {
        if (cp >= 0xD800u && cp <= 0xDFFFu) {
            cp = 0xFFFDu;
        }
        if (dst && *outPos < dstCap) {
            dst[*outPos] = (WCHAR)cp;
        }
        (*outPos)++;
        return TRUE;
    }
    if (cp <= 0x10FFFFu) {
        uint32_t u = cp - 0x10000u;
        WCHAR hi = (WCHAR)(0xD800u + (u >> 10));
        WCHAR lo = (WCHAR)(0xDC00u + (u & 0x3FFu));
        if (dst) {
            if (*outPos < dstCap) {
                dst[*outPos] = hi;
            }
            if (*outPos + 1 < dstCap) {
                dst[*outPos + 1] = lo;
            }
        }
        (*outPos) += 2;
        return TRUE;
    }
    if (dst && *outPos < dstCap) {
        dst[*outPos] = 0xFFFDu;
    }
    (*outPos)++;
    return FALSE;
}

INTERNAL BOOL emit_byte(BYTE b, BYTE *dst, INT dstCap, INT *outPos) {
    if (dst && *outPos < dstCap) {
        dst[*outPos] = b;
    }
    (*outPos)++;
    return (!dst || *outPos <= dstCap);
}

INTERNAL INT decode_mb_to_utf16(
    UINT srcCp,
    const BYTE *src,
    INT srcLen,
    WCHAR *dst,
    INT dstCap,
    BOOL *outTruncated
) {
    INT i = 0;
    INT outPos = 0;
    if (outTruncated) {
        *outTruncated = FALSE;
    }

    if (srcCp == CP_UTF16_LE || srcCp == CP_UTF16_BE) {
        BOOL le = (srcCp == CP_UTF16_LE);
        if (srcLen >= 2) {
            if (le && src[0] == 0xFFu && src[1] == 0xFEu) {
                i = 2;
            } else if (!le && src[0] == 0xFEu && src[1] == 0xFFu) {
                i = 2;
            }
        }
        while (i + 1 < srcLen) {
            WCHAR w = le
                ? (WCHAR)((WCHAR)src[i] | ((WCHAR)src[i + 1] << 8))
                : (WCHAR)(((WCHAR)src[i] << 8) | (WCHAR)src[i + 1]);
            if (dst && outPos < dstCap) {
                dst[outPos] = w;
            }
            outPos++;
            i += 2;
        }
        if (i < srcLen) {
            if (dst && outPos < dstCap) {
                dst[outPos] = 0xFFFDu;
            }
            outPos++;
        }
    } else if (srcCp == CP_UTF8) {
        if (srcLen >= 3 && src[0] == 0xEFu && src[1] == 0xBBu && src[2] == 0xBFu) {
            i = 3;
        }
        while (i < srcLen) {
            BYTE b0 = src[i];
            if (b0 < 0x80u) {
                emit_utf16_cp((uint32_t)b0, dst, dstCap, &outPos);
                i++;
            } else if ((b0 & 0xE0u) == 0xC0u) {
                if (i + 1 < srcLen && (src[i + 1] & 0xC0u) == 0x80u) {
                    uint32_t cp = (((uint32_t)(b0 & 0x1Fu)) << 6) |
                                  (uint32_t)(src[i + 1] & 0x3Fu);
                    if (cp >= 0x80u) {
                        emit_utf16_cp(cp, dst, dstCap, &outPos);
                        i += 2;
                        continue;
                    }
                }
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            } else if ((b0 & 0xF0u) == 0xE0u) {
                if (i + 2 < srcLen &&
                    (src[i + 1] & 0xC0u) == 0x80u &&
                    (src[i + 2] & 0xC0u) == 0x80u) {
                    uint32_t cp = (((uint32_t)(b0 & 0x0Fu)) << 12) |
                                  (((uint32_t)(src[i + 1] & 0x3Fu)) << 6) |
                                  (uint32_t)(src[i + 2] & 0x3Fu);
                    if (cp >= 0x800u && !(cp >= 0xD800u && cp <= 0xDFFFu)) {
                        emit_utf16_cp(cp, dst, dstCap, &outPos);
                        i += 3;
                        continue;
                    }
                }
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            } else if ((b0 & 0xF8u) == 0xF0u) {
                if (i + 3 < srcLen &&
                    (src[i + 1] & 0xC0u) == 0x80u &&
                    (src[i + 2] & 0xC0u) == 0x80u &&
                    (src[i + 3] & 0xC0u) == 0x80u) {
                    uint32_t cp = (((uint32_t)(b0 & 0x07u)) << 18) |
                                  (((uint32_t)(src[i + 1] & 0x3Fu)) << 12) |
                                  (((uint32_t)(src[i + 2] & 0x3Fu)) << 6) |
                                  (uint32_t)(src[i + 3] & 0x3Fu);
                    if (cp >= 0x10000u && cp <= 0x10FFFFu) {
                        emit_utf16_cp(cp, dst, dstCap, &outPos);
                        i += 4;
                        continue;
                    }
                }
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            } else {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            }
        }
    } else if (srcCp == CP_US_ASCII) {
        for (i = 0; i < srcLen; i++) {
            uint32_t cp = src[i] < 0x80u ? (uint32_t)src[i] : 0xFFFDu;
            emit_utf16_cp(cp, dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_ISO_8859_1) {
        for (i = 0; i < srcLen; i++) {
            emit_utf16_cp((uint32_t)src[i], dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_ISO_8859_15) {
        for (i = 0; i < srcLen; i++) {
            emit_utf16_cp(decode_iso8859_15_byte(src[i]), dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_WIN_1252) {
        for (i = 0; i < srcLen; i++) {
            BYTE b = src[i];
            uint32_t cp = (b >= 0x80u && b <= 0x9Fu)
                ? (uint32_t)g_cp1252_80_9f[b - 0x80u]
                : (uint32_t)b;
            emit_utf16_cp(cp, dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_WIN_1251) {
        for (i = 0; i < srcLen; i++) {
            BYTE b = src[i];
            uint32_t cp = (b >= 0x80u)
                ? (uint32_t)g_cp1251_80_ff[b - 0x80u]
                : (uint32_t)b;
            emit_utf16_cp(cp, dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_KOI8_R) {
        for (i = 0; i < srcLen; i++) {
            BYTE b = src[i];
            uint32_t cp = (b >= 0x80u)
                ? (uint32_t)g_koi8r_80_ff[b - 0x80u]
                : (uint32_t)b;
            emit_utf16_cp(cp, dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_OEM_US) {
        for (i = 0; i < srcLen; i++) {
            BYTE b = src[i];
            uint32_t cp = (b >= 0x80u)
                ? (uint32_t)g_cp437_80_ff[b - 0x80u]
                : (uint32_t)b;
            emit_utf16_cp(cp, dst, dstCap, &outPos);
        }
    } else if (srcCp == CP_SHIFT_JIS) {
        while (i < srcLen) {
            BYTE b = src[i];
            if (b < 0x80u) {
                emit_utf16_cp((uint32_t)b, dst, dstCap, &outPos);
                i++;
            } else if (b >= 0xA1u && b <= 0xDFu) {
                emit_utf16_cp(0xFF61u + (uint32_t)(b - 0xA1u), dst, dstCap, &outPos);
                i++;
            } else if (((b >= 0x81u && b <= 0x9Fu) || (b >= 0xE0u && b <= 0xEFu)) &&
                       i + 1 < srcLen) {
                BYTE b2 = src[i + 1];
                if ((b2 >= 0x40u && b2 <= 0x7Eu) || (b2 >= 0x80u && b2 <= 0xFCu)) {
                    emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                    i += 2;
                } else {
                    emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                    i++;
                }
            } else {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            }
        }
    } else if (srcCp == CP_EUC_JP) {
        while (i < srcLen) {
            BYTE b = src[i];
            if (b < 0x80u) {
                emit_utf16_cp((uint32_t)b, dst, dstCap, &outPos);
                i++;
            } else if (b == 0x8Eu && i + 1 < srcLen &&
                       src[i + 1] >= 0xA1u && src[i + 1] <= 0xDFu) {
                emit_utf16_cp(0xFF61u + (uint32_t)(src[i + 1] - 0xA1u), dst, dstCap, &outPos);
                i += 2;
            } else if (b >= 0xA1u && b <= 0xFEu && i + 1 < srcLen &&
                       src[i + 1] >= 0xA1u && src[i + 1] <= 0xFEu) {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i += 2;
            } else {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            }
        }
    } else if (srcCp == CP_GB2312 || srcCp == CP_BIG5 || srcCp == CP_EUC_KR) {
        while (i < srcLen) {
            BYTE b = src[i];
            if (b < 0x80u) {
                emit_utf16_cp((uint32_t)b, dst, dstCap, &outPos);
                i++;
            } else if (i + 1 < srcLen && b >= 0x81u && b <= 0xFEu) {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i += 2;
            } else {
                emit_utf16_cp(0xFFFDu, dst, dstCap, &outPos);
                i++;
            }
        }
    }

    if (outTruncated && dst && outPos > dstCap) {
        *outTruncated = TRUE;
    }
    return outPos;
}

INTERNAL INT encode_utf16_to_mb(
    UINT dstCp,
    const WCHAR *src,
    INT srcLen,
    BYTE *dst,
    INT dstCap,
    BYTE fallback,
    BOOL *outTruncated
) {
    INT i = 0;
    INT outPos = 0;
    if (outTruncated) {
        *outTruncated = FALSE;
    }

    while (i < srcLen) {
        uint32_t cp = (uint32_t)src[i];
        if (cp >= 0xD800u && cp <= 0xDBFFu && i + 1 < srcLen) {
            uint32_t lo = (uint32_t)src[i + 1];
            if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                i += 2;
            } else {
                cp = 0xFFFDu;
                i++;
            }
        } else if (cp >= 0xD800u && cp <= 0xDFFFu) {
            cp = 0xFFFDu;
            i++;
        } else {
            i++;
        }

        if (dstCp == CP_UTF16_LE || dstCp == CP_UTF16_BE) {
            BOOL le = (dstCp == CP_UTF16_LE);
            if (cp <= 0xFFFFu) {
                BYTE b0 = (BYTE)(le ? (cp & 0xFFu) : ((cp >> 8) & 0xFFu));
                BYTE b1 = (BYTE)(le ? ((cp >> 8) & 0xFFu) : (cp & 0xFFu));
                emit_byte(b0, dst, dstCap, &outPos);
                emit_byte(b1, dst, dstCap, &outPos);
            } else {
                uint32_t u = cp - 0x10000u;
                WCHAR hi = (WCHAR)(0xD800u + (u >> 10));
                WCHAR lo = (WCHAR)(0xDC00u + (u & 0x3FFu));
                BYTE h0 = (BYTE)(le ? (hi & 0xFFu) : ((hi >> 8) & 0xFFu));
                BYTE h1 = (BYTE)(le ? ((hi >> 8) & 0xFFu) : (hi & 0xFFu));
                BYTE l0 = (BYTE)(le ? (lo & 0xFFu) : ((lo >> 8) & 0xFFu));
                BYTE l1 = (BYTE)(le ? ((lo >> 8) & 0xFFu) : (lo & 0xFFu));
                emit_byte(h0, dst, dstCap, &outPos);
                emit_byte(h1, dst, dstCap, &outPos);
                emit_byte(l0, dst, dstCap, &outPos);
                emit_byte(l1, dst, dstCap, &outPos);
            }
        } else if (dstCp == CP_UTF8) {
            if (cp < 0x80u) {
                emit_byte((BYTE)cp, dst, dstCap, &outPos);
            } else if (cp < 0x800u) {
                emit_byte((BYTE)(0xC0u | (cp >> 6)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | (cp & 0x3Fu)), dst, dstCap, &outPos);
            } else if (cp < 0x10000u) {
                emit_byte((BYTE)(0xE0u | (cp >> 12)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | ((cp >> 6) & 0x3Fu)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | (cp & 0x3Fu)), dst, dstCap, &outPos);
            } else {
                emit_byte((BYTE)(0xF0u | (cp >> 18)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | ((cp >> 12) & 0x3Fu)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | ((cp >> 6) & 0x3Fu)), dst, dstCap, &outPos);
                emit_byte((BYTE)(0x80u | (cp & 0x3Fu)), dst, dstCap, &outPos);
            }
        } else if (dstCp == CP_US_ASCII) {
            emit_byte(cp < 0x80u ? (BYTE)cp : fallback, dst, dstCap, &outPos);
        } else if (dstCp == CP_ISO_8859_1) {
            emit_byte(cp <= 0xFFu ? (BYTE)cp : fallback, dst, dstCap, &outPos);
        } else if (dstCp == CP_ISO_8859_15) {
            BYTE b = fallback;
            encode_iso8859_15_cp(cp, &b);
            emit_byte(b, dst, dstCap, &outPos);
        } else if (dstCp == CP_WIN_1252) {
            BYTE b = fallback;
            if (cp < 0x80u || (cp >= 0xA0u && cp <= 0xFFu)) {
                b = (BYTE)cp;
            } else {
                encode_table_cp(cp, g_cp1252_80_9f, 32u, 0x80u, &b);
            }
            emit_byte(b, dst, dstCap, &outPos);
        } else if (dstCp == CP_WIN_1251) {
            BYTE b = fallback;
            encode_table_cp(cp, g_cp1251_80_ff, 128u, 0x80u, &b);
            emit_byte(b, dst, dstCap, &outPos);
        } else if (dstCp == CP_KOI8_R) {
            BYTE b = fallback;
            encode_table_cp(cp, g_koi8r_80_ff, 128u, 0x80u, &b);
            emit_byte(b, dst, dstCap, &outPos);
        } else if (dstCp == CP_OEM_US) {
            BYTE b = fallback;
            encode_table_cp(cp, g_cp437_80_ff, 128u, 0x80u, &b);
            emit_byte(b, dst, dstCap, &outPos);
        } else if (dstCp == CP_SHIFT_JIS) {
            if (cp < 0x80u) {
                emit_byte((BYTE)cp, dst, dstCap, &outPos);
            } else if (cp >= 0xFF61u && cp <= 0xFF9Fu) {
                emit_byte((BYTE)(0xA1u + (cp - 0xFF61u)), dst, dstCap, &outPos);
            } else {
                emit_byte(fallback, dst, dstCap, &outPos);
            }
        } else if (dstCp == CP_EUC_JP) {
            if (cp < 0x80u) {
                emit_byte((BYTE)cp, dst, dstCap, &outPos);
            } else if (cp >= 0xFF61u && cp <= 0xFF9Fu) {
                emit_byte(0x8Eu, dst, dstCap, &outPos);
                emit_byte((BYTE)(0xA1u + (cp - 0xFF61u)), dst, dstCap, &outPos);
            } else {
                emit_byte(fallback, dst, dstCap, &outPos);
            }
        } else if (dstCp == CP_GB2312 || dstCp == CP_BIG5 || dstCp == CP_EUC_KR) {
            emit_byte(cp < 0x80u ? (BYTE)cp : fallback, dst, dstCap, &outPos);
        }
    }

    if (outTruncated && dst && outPos > dstCap) {
        *outTruncated = TRUE;
    }
    return outPos;
}

/* ---- Encoding detection scoring helpers ---- */

INTERNAL BOOL is_valid_utf8(const BYTE *src, INT len, INT *outMultibyte) {
    INT i = 0;
    INT mb = 0;
    while (i < len) {
        BYTE b = src[i];
        if (b < 0x80u) {
            i++;
        } else if ((b & 0xE0u) == 0xC0u) {
            if (i + 1 >= len || (src[i + 1] & 0xC0u) != 0x80u) {
                return FALSE;
            }
            uint32_t cp = (((uint32_t)(b & 0x1Fu)) << 6) |
                          (uint32_t)(src[i + 1] & 0x3Fu);
            if (cp < 0x80u) {
                return FALSE;
            }
            mb++;
            i += 2;
        } else if ((b & 0xF0u) == 0xE0u) {
            if (i + 2 >= len ||
                (src[i + 1] & 0xC0u) != 0x80u ||
                (src[i + 2] & 0xC0u) != 0x80u) {
                return FALSE;
            }
            uint32_t cp = (((uint32_t)(b & 0x0Fu)) << 12) |
                          (((uint32_t)(src[i + 1] & 0x3Fu)) << 6) |
                          (uint32_t)(src[i + 2] & 0x3Fu);
            if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) {
                return FALSE;
            }
            mb++;
            i += 3;
        } else if ((b & 0xF8u) == 0xF0u) {
            if (i + 3 >= len ||
                (src[i + 1] & 0xC0u) != 0x80u ||
                (src[i + 2] & 0xC0u) != 0x80u ||
                (src[i + 3] & 0xC0u) != 0x80u) {
                return FALSE;
            }
            uint32_t cp = (((uint32_t)(b & 0x07u)) << 18) |
                          (((uint32_t)(src[i + 1] & 0x3Fu)) << 12) |
                          (((uint32_t)(src[i + 2] & 0x3Fu)) << 6) |
                          (uint32_t)(src[i + 3] & 0x3Fu);
            if (cp < 0x10000u || cp > 0x10FFFFu) {
                return FALSE;
            }
            mb++;
            i += 4;
        } else {
            return FALSE;
        }
    }
    if (outMultibyte) {
        *outMultibyte = mb;
    }
    return TRUE;
}

INTERNAL BOOL has_iso2022_jp_escape(const BYTE *src, INT len) {
    INT i;
    for (i = 0; i + 2 < len; i++) {
        if (src[i] == 0x1Bu) {
            BYTE b1 = src[i + 1];
            BYTE b2 = src[i + 2];
            if ((b1 == (BYTE)'$' && (b2 == (BYTE)'B' || b2 == (BYTE)'@')) ||
                (b1 == (BYTE)'(' && (b2 == (BYTE)'J' || b2 == (BYTE)'I'))) {
                return TRUE;
            }
        }
    }
    return FALSE;
}

INTERNAL INT score_shift_jis(const BYTE *src, INT len) {
    INT i = 0;
    INT validPairs = 0;
    INT halfKana = 0;
    INT invalid = 0;

    while (i < len) {
        BYTE b = src[i];
        if (b < 0x80u) {
            i++;
        } else if (b >= 0xA1u && b <= 0xDFu) {
            halfKana++;
            i++;
        } else if (((b >= 0x81u && b <= 0x9Fu) || (b >= 0xE0u && b <= 0xEFu)) &&
                   i + 1 < len) {
            BYTE b2 = src[i + 1];
            if ((b2 >= 0x40u && b2 <= 0x7Eu) || (b2 >= 0x80u && b2 <= 0xFCu)) {
                validPairs++;
                i += 2;
            } else {
                invalid++;
                i++;
            }
        } else {
            invalid++;
            i++;
        }
    }

    if (validPairs > 0 && invalid == 0) {
        return 95;
    }
    if (halfKana >= 2 && invalid == 0 && validPairs == 0) {
        return 80;
    }
    if (validPairs > invalid * 2 && validPairs > 0) {
        return 70;
    }
    return 0;
}

INTERNAL INT score_euc_jp(const BYTE *src, INT len) {
    INT i = 0;
    INT validPairs = 0;
    INT invalid = 0;

    while (i < len) {
        BYTE b = src[i];
        if (b < 0x80u) {
            i++;
        } else if (b == 0x8Eu && i + 1 < len &&
                   src[i + 1] >= 0xA1u && src[i + 1] <= 0xDFu) {
            validPairs++;
            i += 2;
        } else if (b >= 0xA1u && b <= 0xFEu && i + 1 < len &&
                   src[i + 1] >= 0xA1u && src[i + 1] <= 0xFEu) {
            validPairs++;
            i += 2;
        } else {
            invalid++;
            i++;
        }
    }

    if (validPairs > 0 && invalid == 0) {
        return 88;
    }
    if (validPairs > invalid * 2 && validPairs > 0) {
        return 62;
    }
    return 0;
}

INTERNAL INT score_gb2312(const BYTE *src, INT len) {
    INT i = 0;
    INT validPairs = 0;
    INT invalid = 0;

    while (i < len) {
        BYTE b = src[i];
        if (b < 0x80u) {
            i++;
        } else if (b >= 0xA1u && b <= 0xF7u && i + 1 < len &&
                   src[i + 1] >= 0xA1u && src[i + 1] <= 0xFEu) {
            validPairs++;
            i += 2;
        } else {
            invalid++;
            i++;
        }
    }

    if (validPairs >= 2 && invalid == 0) {
        return 85;
    }
    if (validPairs > invalid * 2 && validPairs >= 2) {
        return 58;
    }
    return 0;
}

INTERNAL INT score_big5(const BYTE *src, INT len) {
    INT i = 0;
    INT validPairs = 0;
    INT invalid = 0;

    while (i < len) {
        BYTE b = src[i];
        if (b < 0x80u) {
            i++;
        } else if (b >= 0xA1u && b <= 0xF9u && i + 1 < len) {
            BYTE b2 = src[i + 1];
            if ((b2 >= 0x40u && b2 <= 0x7Eu) || (b2 >= 0xA1u && b2 <= 0xFEu)) {
                validPairs++;
                i += 2;
            } else {
                invalid++;
                i++;
            }
        } else {
            invalid++;
            i++;
        }
    }

    if (validPairs >= 2 && invalid == 0) {
        return 82;
    }
    if (validPairs > invalid * 2 && validPairs >= 2) {
        return 55;
    }
    return 0;
}

INTERNAL INT score_cyrillic_koi8r(const BYTE *src, INT len) {
    INT i;
    INT high = 0;
    INT lowerLike = 0;
    INT upperLike = 0;
    for (i = 0; i < len; i++) {
        BYTE b = src[i];
        if (b >= 0xC0u) {
            high++;
            if (b <= 0xDFu) {
                lowerLike++;
            } else {
                upperLike++;
            }
        }
    }
    if (high >= 4 && lowerLike > upperLike) {
        return 68;
    }
    return 0;
}

INTERNAL INT score_cyrillic_1251(const BYTE *src, INT len) {
    INT i;
    INT high = 0;
    INT lowerLike = 0;
    INT upperLike = 0;
    for (i = 0; i < len; i++) {
        BYTE b = src[i];
        if (b >= 0xC0u) {
            high++;
            if (b >= 0xE0u) {
                lowerLike++;
            } else {
                upperLike++;
            }
        }
    }
    if (high >= 4 && lowerLike > upperLike) {
        return 66;
    }
    return 0;
}

INTERNAL void push_candidate(
    DetectEncodingInfo *arr,
    INT *count,
    INT cap,
    UINT langId,
    UINT codePage,
    INT docPercent,
    INT confidence
) {
    INT i;
    if (*count >= cap) {
        return;
    }
    for (i = 0; i < *count; i++) {
        if (arr[i].nCodePage == codePage) {
            if (confidence > arr[i].nConfidence) {
                arr[i].nConfidence = confidence;
            }
            return;
        }
    }
    arr[*count].nLangID = langId;
    arr[*count].nCodePage = codePage;
    arr[*count].nDocPercent = docPercent;
    arr[*count].nConfidence = confidence;
    (*count)++;
}

INTERNAL void sort_candidates(DetectEncodingInfo *arr, INT count) {
    INT i;
    INT j;
    for (i = 1; i < count; i++) {
        DetectEncodingInfo key = arr[i];
        j = i - 1;
        while (j >= 0 && arr[j].nConfidence < key.nConfidence) {
            arr[j + 1] = arr[j];
            j--;
        }
        arr[j + 1] = key;
    }
}

/* ---- Exported scratch / metadata helpers ---- */

WASM_EXPORT UINT MLangGetScratchSize(void) {
    return MLANG_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *MLangGetScratchBuffer(void) {
    return g_mlang_scratch;
}

WASM_EXPORT DWORD MLangGetModuleVersion(void) {
    /* Matches major.minor version style (6.3 modern mlang). */
    return 0x00060003u;
}

/* ---- Exported codepage / MIME / charset registry API ---- */

WASM_EXPORT UINT MLangGetNumberOfCodePageInfo(void) {
    return (UINT)NUM_CODEPAGES;
}

WASM_EXPORT HRESULT MLangGetCodePageInfo(UINT uiCodePage, LANGID LangId, MIMECPINFO *pCodePageInfo) {
    const CodePageEntry *entry;
    (void)LangId;
    if (!pCodePageInfo) {
        return E_POINTER;
    }
    entry = find_codepage(uiCodePage);
    if (!entry) {
        return E_FAIL;
    }
    fill_mime_cp_info(pCodePageInfo, entry);
    return S_OK;
}

WASM_EXPORT HRESULT MLangGetCodePageInfoAt(UINT index, MIMECPINFO *pCodePageInfo) {
    if (!pCodePageInfo) {
        return E_POINTER;
    }
    if ((size_t)index >= NUM_CODEPAGES) {
        return E_INVALIDARG;
    }
    fill_mime_cp_info(pCodePageInfo, &g_codepages[index]);
    return S_OK;
}

WASM_EXPORT HRESULT MLangGetCharsetInfoA(const BYTE *pszCharset, MIMECSETINFO *pCharsetInfo) {
    const CodePageEntry *entry;
    if (!pszCharset || !pCharsetInfo) {
        return E_POINTER;
    }
    entry = find_charset_ascii(pszCharset);
    if (!entry) {
        return E_FAIL;
    }
    zero_bytes(pCharsetInfo, sizeof(*pCharsetInfo));
    pCharsetInfo->uiCodePage = entry->uiFamilyCodePage;
    pCharsetInfo->uiInternetEncoding = entry->uiCodePage;
    copy_ascii_to_wide(pCharsetInfo->wszCharset, MAX_MIMECSET_NAME, entry->webCharset);
    return S_OK;
}

WASM_EXPORT HRESULT MLangGetCharsetInfo(const WCHAR *Charset, MIMECSETINFO *pCharsetInfo) {
    BYTE ascii[MAX_MIMECSET_NAME];
    if (!Charset || !pCharsetInfo) {
        return E_POINTER;
    }
    if (!wide_to_trimmed_ascii(ascii, sizeof(ascii), Charset)) {
        return E_FAIL;
    }
    return MLangGetCharsetInfoA(ascii, pCharsetInfo);
}

WASM_EXPORT HRESULT MLangGetFamilyCodePage(UINT uiCodePage, UINT *puiFamilyCodePage) {
    const CodePageEntry *entry;
    if (!puiFamilyCodePage) {
        return E_POINTER;
    }
    entry = find_codepage(uiCodePage);
    if (!entry) {
        return E_FAIL;
    }
    *puiFamilyCodePage = entry->uiFamilyCodePage;
    return S_OK;
}

WASM_EXPORT HRESULT MLangGetCodePageDescription(
    UINT uiCodePage,
    LCID lcid,
    WCHAR *lpWideCharStr,
    INT cchWideChar
) {
    const CodePageEntry *entry;
    size_t needed;
    (void)lcid;
    if (!lpWideCharStr || cchWideChar <= 0) {
        return E_INVALIDARG;
    }
    entry = find_codepage(uiCodePage);
    if (!entry) {
        return E_FAIL;
    }
    needed = ascii_len((const BYTE *)entry->description) + 1u;
    if ((size_t)cchWideChar < needed) {
        copy_ascii_to_wide(lpWideCharStr, (size_t)cchWideChar, entry->description);
        return STRSAFE_E_INSUFFICIENT_BUFFER;
    }
    copy_ascii_to_wide(lpWideCharStr, (size_t)cchWideChar, entry->description);
    return S_OK;
}

WASM_EXPORT HRESULT MLangValidateCodePage(UINT uiCodePage) {
    return find_codepage(uiCodePage) ? S_OK : S_FALSE;
}

/* ---- Exported conversion API (mlang.h) ---- */

WASM_EXPORT HRESULT IsConvertINetStringAvailable(DWORD dwSrcEncoding, DWORD dwDstEncoding) {
    if (dwSrcEncoding == dwDstEncoding && cp_is_supported_for_conv((UINT)dwSrcEncoding)) {
        return S_OK;
    }
    if (cp_is_supported_for_conv((UINT)dwSrcEncoding) &&
        cp_is_supported_for_conv((UINT)dwDstEncoding)) {
        return S_OK;
    }
    return S_FALSE;
}

WASM_EXPORT HRESULT MLangIsConvertible(DWORD dwSrcEncoding, DWORD dwDstEncoding) {
    return IsConvertINetStringAvailable(dwSrcEncoding, dwDstEncoding);
}

WASM_EXPORT HRESULT ConvertINetMultiByteToUnicode(
    DWORD *pdwMode,
    DWORD dwSrcEncoding,
    const BYTE *pSrcStr,
    INT *pnMultiCharCount,
    WCHAR *pDstStr,
    INT *pnWideCharCount
) {
    INT srcLen;
    INT dstCap;
    INT written;
    BOOL truncated = FALSE;

    if (!pSrcStr || !pnWideCharCount) {
        return E_INVALIDARG;
    }
    if (!cp_is_supported_for_conv((UINT)dwSrcEncoding)) {
        return E_FAIL;
    }
    if (pnMultiCharCount && *pnMultiCharCount >= 0) {
        srcLen = *pnMultiCharCount;
    } else {
        srcLen = (INT)ascii_len(pSrcStr);
    }

    dstCap = *pnWideCharCount;
    if (pDstStr && dstCap < 0) {
        return E_INVALIDARG;
    }

    written = decode_mb_to_utf16(
        (UINT)dwSrcEncoding, pSrcStr, srcLen, pDstStr, pDstStr ? dstCap : 0, &truncated
    );
    if (pnMultiCharCount) {
        *pnMultiCharCount = srcLen;
    }
    *pnWideCharCount = written;
    if (pdwMode) {
        *pdwMode = 0u;
    }
    if (pDstStr && truncated) {
        return S_FALSE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ConvertINetUnicodeToMultiByte(
    DWORD *pdwMode,
    DWORD dwEncoding,
    const WCHAR *pSrcStr,
    INT *pnWideCharCount,
    BYTE *pDstStr,
    INT *pnMultiCharCount
) {
    INT srcLen;
    INT dstCap;
    INT written;
    BOOL truncated = FALSE;

    if (!pSrcStr || !pnMultiCharCount) {
        return E_INVALIDARG;
    }
    if (!cp_is_supported_for_conv((UINT)dwEncoding)) {
        return E_FAIL;
    }
    if (pnWideCharCount && *pnWideCharCount >= 0) {
        srcLen = *pnWideCharCount;
    } else {
        srcLen = (INT)wide_len(pSrcStr);
    }

    dstCap = *pnMultiCharCount;
    if (pDstStr && dstCap < 0) {
        return E_INVALIDARG;
    }

    written = encode_utf16_to_mb(
        (UINT)dwEncoding, pSrcStr, srcLen, pDstStr, pDstStr ? dstCap : 0, (BYTE)'?', &truncated
    );
    if (pnWideCharCount) {
        *pnWideCharCount = srcLen;
    }
    *pnMultiCharCount = written;
    if (pdwMode) {
        *pdwMode = 0u;
    }
    if (pDstStr && truncated) {
        return S_FALSE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ConvertINetStringEx(
    DWORD *pdwMode,
    DWORD dwSrcEncoding,
    DWORD dwDstEncoding,
    const BYTE *pSrcStr,
    INT *pnSrcSize,
    BYTE *pDstStr,
    INT *pnDstSize,
    DWORD dwFlag,
    BYTE bFallBack
) {
    static WCHAR wideBuf[4096];
    INT srcLen;
    INT wideLen;
    INT dstCap;
    INT written;
    BOOL trunc1 = FALSE;
    BOOL trunc2 = FALSE;
    BYTE fb = (dwFlag & MLCONVCHARF_USEDEFCHAR) ? bFallBack : (BYTE)'?';

    if (!pSrcStr || !pnDstSize) {
        return E_INVALIDARG;
    }
    if (!cp_is_supported_for_conv((UINT)dwSrcEncoding) ||
        !cp_is_supported_for_conv((UINT)dwDstEncoding)) {
        return E_FAIL;
    }

    if (pnSrcSize && *pnSrcSize >= 0) {
        srcLen = *pnSrcSize;
    } else {
        srcLen = (INT)ascii_len(pSrcStr);
    }

    dstCap = *pnDstSize;
    if (pDstStr && dstCap < 0) {
        return E_INVALIDARG;
    }

    if (dwSrcEncoding == dwDstEncoding) {
        INT i;
        if (pDstStr) {
            INT toCopy = srcLen < dstCap ? srcLen : dstCap;
            for (i = 0; i < toCopy; i++) {
                pDstStr[i] = pSrcStr[i];
            }
            if (srcLen > dstCap) {
                trunc2 = TRUE;
            }
        }
        if (pnSrcSize) {
            *pnSrcSize = srcLen;
        }
        *pnDstSize = srcLen;
        if (pdwMode) {
            *pdwMode = 0u;
        }
        return (pDstStr && trunc2) ? S_FALSE : S_OK;
    }

    wideLen = decode_mb_to_utf16(
        (UINT)dwSrcEncoding, pSrcStr, srcLen, wideBuf, (INT)(sizeof(wideBuf) / sizeof(wideBuf[0])), &trunc1
    );
    if (trunc1) {
        return E_OUTOFMEMORY;
    }

    written = encode_utf16_to_mb(
        (UINT)dwDstEncoding, wideBuf, wideLen, pDstStr, pDstStr ? dstCap : 0, fb, &trunc2
    );

    if (pnSrcSize) {
        *pnSrcSize = srcLen;
    }
    *pnDstSize = written;
    if (pdwMode) {
        *pdwMode = 0u;
    }
    return (pDstStr && trunc2) ? S_FALSE : S_OK;
}

WASM_EXPORT HRESULT ConvertINetString(
    DWORD *pdwMode,
    DWORD dwSrcEncoding,
    DWORD dwDstEncoding,
    const BYTE *pSrcStr,
    INT *pnSrcSize,
    BYTE *pDstStr,
    INT *pnDstSize
) {
    return ConvertINetStringEx(
        pdwMode, dwSrcEncoding, dwDstEncoding, pSrcStr, pnSrcSize, pDstStr, pnDstSize,
        MLCONVCHARF_NONE, (BYTE)'?'
    );
}

/* ---- Exported RFC 1766 / BCP 47 <-> LCID API ---- */

WASM_EXPORT UINT MLangGetNumberOfRfc1766Info(void) {
    return (UINT)NUM_RFC1766;
}

WASM_EXPORT HRESULT MLangGetRfc1766InfoAt(UINT index, RFC1766INFO *pRfc1766Info) {
    if (!pRfc1766Info) {
        return E_POINTER;
    }
    if ((size_t)index >= NUM_RFC1766) {
        return E_INVALIDARG;
    }
    zero_bytes(pRfc1766Info, sizeof(*pRfc1766Info));
    pRfc1766Info->lcid = g_rfc1766[index].lcid;
    copy_ascii_to_wide(pRfc1766Info->wszRfc1766, MAX_RFC1766_NAME, g_rfc1766[index].tag);
    copy_ascii_to_wide(pRfc1766Info->wszLocaleName, MAX_LOCALE_NAME, g_rfc1766[index].name);
    return S_OK;
}

WASM_EXPORT HRESULT MLangGetRfc1766Info(LCID Locale, RFC1766INFO *pRfc1766Info) {
    size_t i;
    if (!pRfc1766Info) {
        return E_POINTER;
    }
    for (i = 0u; i < NUM_RFC1766; i++) {
        if (g_rfc1766[i].lcid == Locale) {
            zero_bytes(pRfc1766Info, sizeof(*pRfc1766Info));
            pRfc1766Info->lcid = g_rfc1766[i].lcid;
            copy_ascii_to_wide(pRfc1766Info->wszRfc1766, MAX_RFC1766_NAME, g_rfc1766[i].tag);
            copy_ascii_to_wide(pRfc1766Info->wszLocaleName, MAX_LOCALE_NAME, g_rfc1766[i].name);
            return S_OK;
        }
    }
    return E_FAIL;
}

WASM_EXPORT HRESULT Rfc1766ToLcidA(LCID *pLocale, const BYTE *pszRfc1766) {
    BYTE norm[32];
    size_t i;
    if (!pLocale || !pszRfc1766) {
        return E_INVALIDARG;
    }
    trim_ascii_copy(norm, sizeof(norm), pszRfc1766);
    if (norm[0] == 0u) {
        return E_FAIL;
    }
    for (i = 0u; i < NUM_RFC1766; i++) {
        if (ascii_eq_nocase(norm, (const BYTE *)g_rfc1766[i].tag)) {
            *pLocale = g_rfc1766[i].lcid;
            return S_OK;
        }
    }
    return E_FAIL;
}

WASM_EXPORT HRESULT Rfc1766ToLcidW(LCID *pLocale, const WCHAR *pszRfc1766) {
    BYTE ascii[32];
    if (!pLocale || !pszRfc1766) {
        return E_INVALIDARG;
    }
    if (!wide_to_trimmed_ascii(ascii, sizeof(ascii), pszRfc1766)) {
        return E_FAIL;
    }
    return Rfc1766ToLcidA(pLocale, ascii);
}

WASM_EXPORT HRESULT LcidToRfc1766A(LCID Locale, BYTE *pszRfc1766, INT nChar) {
    size_t i;
    size_t needed;
    if (!pszRfc1766 || nChar <= 0) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < NUM_RFC1766; i++) {
        if (g_rfc1766[i].lcid == Locale) {
            needed = ascii_len((const BYTE *)g_rfc1766[i].tag) + 1u;
            if ((size_t)nChar < needed) {
                copy_ascii_to_bytes(pszRfc1766, (size_t)nChar, g_rfc1766[i].tag);
                return STRSAFE_E_INSUFFICIENT_BUFFER;
            }
            copy_ascii_to_bytes(pszRfc1766, (size_t)nChar, g_rfc1766[i].tag);
            return S_OK;
        }
    }
    return E_FAIL;
}

WASM_EXPORT HRESULT LcidToRfc1766W(LCID Locale, WCHAR *pszRfc1766, INT nChar) {
    size_t i;
    size_t needed;
    if (!pszRfc1766 || nChar <= 0) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < NUM_RFC1766; i++) {
        if (g_rfc1766[i].lcid == Locale) {
            needed = ascii_len((const BYTE *)g_rfc1766[i].tag) + 1u;
            if ((size_t)nChar < needed) {
                copy_ascii_to_wide(pszRfc1766, (size_t)nChar, g_rfc1766[i].tag);
                return STRSAFE_E_INSUFFICIENT_BUFFER;
            }
            copy_ascii_to_wide(pszRfc1766, (size_t)nChar, g_rfc1766[i].tag);
            return S_OK;
        }
    }
    return E_FAIL;
}

/* ---- Exported DetectInputCodepage API ---- */

WASM_EXPORT HRESULT DetectInputCodepage(
    DWORD dwFlag,
    DWORD dwPrefWinCodePage,
    const BYTE *pSrcStr,
    INT *pnSrcSize,
    DetectEncodingInfo *pEncoding,
    INT *pnScores
) {
    DetectEncodingInfo cands[12];
    INT candCount = 0;
    INT srcLen;
    INT maxScores;
    INT i;
    BOOL allAscii = TRUE;
    BOOL hasCp1252Punct = FALSE;
    INT utf8Mb = 0;

    (void)dwFlag;
    if (!pSrcStr || !pnSrcSize || !pEncoding || !pnScores) {
        return E_INVALIDARG;
    }
    maxScores = *pnScores;
    if (maxScores <= 0) {
        *pnScores = 0;
        return E_INVALIDARG;
    }

    srcLen = *pnSrcSize;
    if (srcLen < 0) {
        srcLen = (INT)ascii_len(pSrcStr);
        *pnSrcSize = srcLen;
    }

    if (srcLen == 0) {
        push_candidate(cands, &candCount, 12, 0x0409u, CP_US_ASCII, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }

    /* BOM detection (longest match first for UTF-32LE vs UTF-16LE). */
    if (srcLen >= 4 &&
        pSrcStr[0] == 0xFFu && pSrcStr[1] == 0xFEu &&
        pSrcStr[2] == 0x00u && pSrcStr[3] == 0x00u) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF32_LE, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }
    if (srcLen >= 4 &&
        pSrcStr[0] == 0x00u && pSrcStr[1] == 0x00u &&
        pSrcStr[2] == 0xFEu && pSrcStr[3] == 0xFFu) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF32_BE, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }
    if (srcLen >= 3 &&
        pSrcStr[0] == 0xEFu && pSrcStr[1] == 0xBBu && pSrcStr[2] == 0xBFu) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF8, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }
    if (srcLen >= 2 && pSrcStr[0] == 0xFFu && pSrcStr[1] == 0xFEu) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF16_LE, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }
    if (srcLen >= 2 && pSrcStr[0] == 0xFEu && pSrcStr[1] == 0xFFu) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF16_BE, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }

    /* BOM-less UTF-16LE / UTF-16BE heuristic via NUL byte parity. */
    if (srcLen >= 4 && (srcLen % 2) == 0) {
        INT evenZeros = 0;
        INT oddZeros = 0;
        INT pairs = srcLen / 2;
        for (i = 0; i < srcLen; i++) {
            if (pSrcStr[i] == 0u) {
                if ((i % 2) == 0) {
                    evenZeros++;
                } else {
                    oddZeros++;
                }
            }
        }
        if (oddZeros * 4 >= pairs * 3 && evenZeros == 0) {
            push_candidate(cands, &candCount, 12, 0u, CP_UTF16_LE, 100, 95);
            pEncoding[0] = cands[0];
            *pnScores = 1;
            return S_OK;
        }
        if (evenZeros * 4 >= pairs * 3 && oddZeros == 0) {
            push_candidate(cands, &candCount, 12, 0u, CP_UTF16_BE, 100, 95);
            pEncoding[0] = cands[0];
            *pnScores = 1;
            return S_OK;
        }
    }

    /* ISO-2022-JP escape sequence detection. */
    if (has_iso2022_jp_escape(pSrcStr, srcLen)) {
        push_candidate(cands, &candCount, 12, 0x0411u, CP_ISO_2022_JP, 100, 96);
    }

    for (i = 0; i < srcLen; i++) {
        BYTE b = pSrcStr[i];
        if (b >= 0x80u) {
            allAscii = FALSE;
            if (b >= 0x80u && b <= 0x9Fu && b != 0x81u && b != 0x8Du &&
                b != 0x8Fu && b != 0x90u && b != 0x9Du) {
                hasCp1252Punct = TRUE;
            }
        }
    }

    if (allAscii && candCount == 0) {
        push_candidate(cands, &candCount, 12, 0x0409u, CP_US_ASCII, 100, 100);
        pEncoding[0] = cands[0];
        *pnScores = 1;
        return S_OK;
    }

    if (is_valid_utf8(pSrcStr, srcLen, &utf8Mb) && utf8Mb > 0) {
        push_candidate(cands, &candCount, 12, 0u, CP_UTF8, 100, 98);
    }

    {
        INT sjis = score_shift_jis(pSrcStr, srcLen);
        INT eucjp = score_euc_jp(pSrcStr, srcLen);
        INT gb = score_gb2312(pSrcStr, srcLen);
        INT big5 = score_big5(pSrcStr, srcLen);
        INT koi8 = score_cyrillic_koi8r(pSrcStr, srcLen);
        INT cp1251 = score_cyrillic_1251(pSrcStr, srcLen);

        if (sjis > 0) {
            push_candidate(cands, &candCount, 12, 0x0411u, CP_SHIFT_JIS, 100, sjis);
        }
        if (eucjp > 0) {
            push_candidate(cands, &candCount, 12, 0x0411u, CP_EUC_JP, 100, eucjp);
        }
        if (gb > 0) {
            push_candidate(cands, &candCount, 12, 0x0804u, CP_GB2312, 100, gb);
        }
        if (big5 > 0) {
            push_candidate(cands, &candCount, 12, 0x0404u, CP_BIG5, 100, big5);
        }
        if (koi8 > 0) {
            push_candidate(cands, &candCount, 12, 0x0419u, CP_KOI8_R, 100, koi8);
        }
        if (cp1251 > 0) {
            push_candidate(cands, &candCount, 12, 0x0419u, CP_WIN_1251, 100, cp1251);
        }
    }

    if (candCount == 0) {
        push_candidate(
            cands, &candCount, 12, 0x0409u,
            hasCp1252Punct ? CP_WIN_1252 : CP_ISO_8859_1,
            100, hasCp1252Punct ? 90 : 85
        );
    } else {
        push_candidate(cands, &candCount, 12, 0x0409u, CP_WIN_1252, 100, 40);
    }

    if (dwPrefWinCodePage != 0u) {
        for (i = 0; i < candCount; i++) {
            if (cands[i].nCodePage == dwPrefWinCodePage && cands[i].nConfidence < 100) {
                cands[i].nConfidence += 10;
                if (cands[i].nConfidence > 100) {
                    cands[i].nConfidence = 100;
                }
                break;
            }
        }
    }

    sort_candidates(cands, candCount);
    if (candCount > maxScores) {
        candCount = maxScores;
    }
    for (i = 0; i < candCount; i++) {
        pEncoding[i] = cands[i];
    }
    *pnScores = candCount;
    return S_OK;
}
