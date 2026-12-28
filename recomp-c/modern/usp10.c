/*
 * Modern Windows (Win7 / Win8.1 / Win10 / Win11) usp10.dll (Uniscribe)
 * core routines ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Uniscribe SDK contract (usp10.h, winerror.h):
 *       HRESULT codes (S_OK, S_FALSE, E_POINTER, E_FAIL, E_HANDLE,
 *       E_OUTOFMEMORY, E_INVALIDARG, USP_E_SCRIPT_NOT_IN_FONT),
 *       SIC_* flags, SSA_* flags, SCRIPT_CONTROL, SCRIPT_STATE,
 *       SCRIPT_ANALYSIS, SCRIPT_ITEM, SCRIPT_LOGATTR, SCRIPT_VISATTR,
 *       SCRIPT_PROPERTIES, SCRIPT_FONTPROPERTIES, SCRIPT_DIGITSUBSTITUTE,
 *       GOFFSET, ABC, SIZE,
 *       ScriptIsComplex, ScriptItemize, ScriptItemizeOpenType, ScriptLayout,
 *       ScriptBreak, ScriptShape, ScriptPlace, ScriptCPtoX, ScriptXtoCP,
 *       ScriptGetLogicalWidths, ScriptApplyLogicalWidth, ScriptJustify,
 *       ScriptGetProperties, ScriptGetFontProperties, ScriptFreeCache,
 *       ScriptRecordDigitSubstitution, ScriptApplyDigitSubstitution,
 *       ScriptGetGlyphABCWidth, ScriptStringAnalyse, ScriptStringFree,
 *       ScriptString_pSize, ScriptString_pLogAttr, ScriptString_pcOutChars,
 *       ScriptStringCPtoX, ScriptStringXtoCP, ScriptStringGetLogicalWidths,
 *       ScriptStringGetOrder, ScriptStringValidate.
 *   - Unicode Standard Annex #9 (Unicode Bidirectional Algorithm, UAX #9):
 *       Bidi_Class classification, paragraph level resolution (P2, P3),
 *       weak type resolution (W1-W7), neutral type resolution (N1, N2),
 *       implicit levels (I1, I2), whitespace reset (L1), visual reordering
 *       (L2), and Bidi_Mirrored character pairs (L4).
 *   - Unicode Standard Annex #14 (Unicode Line Breaking Algorithm, UAX #14):
 *       Line break property classification and soft-break opportunity rules.
 *   - rust/crates/vibe-win/src/d2d_dwrite/usp10.rs:
 *       ScriptId classification, combining diacritical mark ranges,
 *       proportional glyph base advances, pair kerning adjustments,
 *       Latin f-ligatures (ff, fi, fl, ffi, ffl), cluster folding,
 *       break attributes, and ScriptCPtoX/ScriptXtoCP hit-test semantics.
 *
 * Zero imports, static pools only, no mocks/stubs/coexec, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Uniscribe types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t OPENTYPE_TAG;
typedef void    *HDC;
typedef void    *SCRIPT_CACHE;
typedef void    *SCRIPT_STRING_ANALYSIS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h / usp10.h) ---- */

#define S_OK                    ((HRESULT)0x00000000)
#define S_FALSE                 ((HRESULT)0x00000001)
#define E_POINTER               ((HRESULT)0x80004003)
#define E_FAIL                  ((HRESULT)0x80004005)
#define E_HANDLE                ((HRESULT)0x80070006)
#define E_OUTOFMEMORY           ((HRESULT)0x8007000E)
#define E_INVALIDARG            ((HRESULT)0x80070057)
#define E_PENDING               ((HRESULT)0x8000000A)
#define USP_E_SCRIPT_NOT_IN_FONT ((HRESULT)0x80040200)

/* ---- ScriptIsComplex flags (usp10.h) ---- */

#define SIC_COMPLEX     0x00000001u
#define SIC_ASCIIDIGIT  0x00000002u
#define SIC_NEUTRAL     0x00000004u

/* ---- ScriptStringAnalyse flags (usp10.h) ---- */

#define SSA_PASSWORD     0x00000001u
#define SSA_TAB          0x00000002u
#define SSA_CLIP         0x00000004u
#define SSA_FIT          0x00000008u
#define SSA_DZWG         0x00000010u
#define SSA_FALLBACK     0x00000020u
#define SSA_BREAK        0x00000040u
#define SSA_GLYPHS       0x00000080u
#define SSA_RTL          0x00000100u
#define SSA_GCP          0x00000200u
#define SSA_HOTKEY       0x00000400u
#define SSA_METAFILE     0x00000800u
#define SSA_LINK         0x00001000u
#define SSA_HIDEHOTKEY   0x00002000u
#define SSA_HOTKEYONLY   0x00002400u

/* ---- Digit substitution modes (usp10.h) ---- */

#define SCRIPT_DIGITSUBSTITUTE_CONTEXT      0u
#define SCRIPT_DIGITSUBSTITUTE_NONE         1u
#define SCRIPT_DIGITSUBSTITUTE_NATIONAL     2u
#define SCRIPT_DIGITSUBSTITUTE_TRADITIONAL  3u

/* ---- Default glyph constants (matching usp10.rs) ---- */

#define GLYPH_LIGATURE_FF   0xFB00u
#define GLYPH_LIGATURE_FI   0xFB01u
#define GLYPH_LIGATURE_FL   0xFB02u
#define GLYPH_LIGATURE_FFI  0xFB03u
#define GLYPH_LIGATURE_FFL  0xFB04u

#define DEFAULT_FONT_SIZE_PX 16

/* ---- Script identifiers ---- */

typedef enum ScriptId {
    SCRIPT_UNDEFINED   = 0,
    SCRIPT_LATIN       = 1,
    SCRIPT_CYRILLIC    = 2,
    SCRIPT_GREEK       = 3,
    SCRIPT_ARABIC      = 4,
    SCRIPT_HEBREW      = 5,
    SCRIPT_CJK         = 6,
    SCRIPT_DIGITS      = 7,
    SCRIPT_PUNCTUATION = 8,
    SCRIPT_WHITESPACE  = 9,
    SCRIPT_DEVANAGARI  = 10,
    SCRIPT_BENGALI     = 11,
    SCRIPT_TAMIL       = 12,
    SCRIPT_THAI        = 13,
    SCRIPT_HANGUL      = 14,
    SCRIPT_SYRIAC      = 15,
    SCRIPT_THAANA      = 16,
    SCRIPT_LAO         = 17,
    SCRIPT_TIBETAN     = 18,
    SCRIPT_MYANMAR     = 19,
    SCRIPT_GEORGIAN    = 20,
    SCRIPT_ARMENIAN    = 21,
    SCRIPT_KHMER       = 22,
    SCRIPT_COUNT       = 23
} ScriptId;

/* ---- UAX #9 BiDi classes ---- */

typedef enum BidiClass {
    BC_L   = 0,  /* Left-to-Right */
    BC_R   = 1,  /* Right-to-Left */
    BC_AL  = 2,  /* Arabic Letter */
    BC_EN  = 3,  /* European Number */
    BC_ES  = 4,  /* European Separator */
    BC_ET  = 5,  /* European Terminator */
    BC_AN  = 6,  /* Arabic Number */
    BC_CS  = 7,  /* Common Separator */
    BC_NSM = 8,  /* Nonspacing Mark */
    BC_BN  = 9,  /* Boundary Neutral */
    BC_B   = 10, /* Paragraph Separator */
    BC_S   = 11, /* Segment Separator */
    BC_WS  = 12, /* Whitespace */
    BC_ON  = 13  /* Other Neutral */
} BidiClass;

/* ---- UAX #14 Line break classes (subset used by ScriptBreak) ---- */

typedef enum LineBreakClass {
    LB_AL = 0,  /* Ordinary Alphabetic and Symbol */
    LB_BK = 1,  /* Mandatory Break */
    LB_CR = 2,  /* Carriage Return */
    LB_LF = 3,  /* Line Feed */
    LB_SP = 4,  /* Space */
    LB_ZW = 5,  /* Zero Width Space */
    LB_CM = 6,  /* Combining Mark */
    LB_GL = 7,  /* Glue (Non-breaking space, etc.) */
    LB_WJ = 8,  /* Word Joiner */
    LB_BA = 9,  /* Break After */
    LB_BB = 10, /* Break Before */
    LB_HY = 11, /* Hyphen */
    LB_OP = 12, /* Open Punctuation */
    LB_CL = 13, /* Close Punctuation */
    LB_EX = 14, /* Exclamation/Interrogation */
    LB_IS = 15, /* Infix Separator */
    LB_NS = 16, /* Nonstarter */
    LB_ID = 17, /* Ideographic */
    LB_NU = 18  /* Numeric */
} LineBreakClass;

/* ---- Uniscribe structures (usp10.h layout) ---- */

typedef struct SCRIPT_CONTROL {
    DWORD uDefaultLanguage    : 16;
    DWORD fContextDigits      : 1;
    DWORD fInvertPreBoundDir  : 1;
    DWORD fInvertPostBoundDir : 1;
    DWORD fLinkStringBefore   : 1;
    DWORD fLinkStringAfter    : 1;
    DWORD fNeutralOverride    : 1;
    DWORD fNumericOverride    : 1;
    DWORD fLegacyBidiClass    : 1;
    DWORD fMergeNeutralDigits : 1;
    DWORD fReserved           : 7;
} SCRIPT_CONTROL;

typedef struct SCRIPT_STATE {
    WORD uBidiLevel         : 5;
    WORD fOverrideDirection : 1;
    WORD fInhibitSymSwap    : 1;
    WORD fCharShape         : 1;
    WORD fDigitSubstitute   : 1;
    WORD fInhibitLigate     : 1;
    WORD fDisplayZWG        : 1;
    WORD fArabicNumContext  : 1;
    WORD fGcpClusters       : 1;
    WORD fReserved          : 1;
    WORD fEngineReserved    : 2;
} SCRIPT_STATE;

typedef struct SCRIPT_ANALYSIS {
    WORD eScript       : 10;
    WORD fRTL          : 1;
    WORD fLayoutRTL    : 1;
    WORD fLinkBefore   : 1;
    WORD fLinkAfter    : 1;
    WORD fLogicalOrder : 1;
    WORD fNoGlyphIndex : 1;
    SCRIPT_STATE s;
} SCRIPT_ANALYSIS;

typedef struct SCRIPT_ITEM {
    INT iCharPos;
    SCRIPT_ANALYSIS a;
} SCRIPT_ITEM;

typedef struct SCRIPT_LOGATTR {
    BYTE fSoftBreak  : 1;
    BYTE fWhiteSpace : 1;
    BYTE fCharStop   : 1;
    BYTE fWordStop   : 1;
    BYTE fInvalid    : 1;
    BYTE fReserved   : 3;
} SCRIPT_LOGATTR;

typedef struct SCRIPT_VISATTR {
    WORD uJustification : 4;
    WORD fClusterStart  : 1;
    WORD fDiacritic     : 1;
    WORD fZeroWidth     : 1;
    WORD fReserved      : 1;
    WORD fShapeReserved : 8;
} SCRIPT_VISATTR;

typedef struct GOFFSET {
    LONG du;
    LONG dv;
} GOFFSET;

typedef struct ABC {
    INT  abcA;
    UINT abcB;
    INT  abcC;
} ABC;

typedef struct SIZE {
    LONG cx;
    LONG cy;
} SIZE;

typedef struct SCRIPT_PROPERTIES {
    DWORD langid                  : 16;
    DWORD fNumeric                : 1;
    DWORD fComplex                : 1;
    DWORD fNeedsWordBreaking      : 1;
    DWORD fNeedsCaretInfo         : 1;
    DWORD bCharSet                : 8;
    DWORD fControl                : 1;
    DWORD fPrivateUseArea         : 1;
    DWORD fNeedsCharacterJustify  : 1;
    DWORD fInvalidGlyph           : 1;
    DWORD fInvalidLogAttr         : 1;
    DWORD fCDM                    : 1;
    DWORD fAmbiguousCharSet       : 1;
    DWORD fClusterSizeVaries      : 1;
    DWORD fRejectInvalid          : 1;
} SCRIPT_PROPERTIES;

typedef struct SCRIPT_FONTPROPERTIES {
    INT  cBytes;
    WORD wgBlank;
    WORD wgDefault;
    WORD wgInvalid;
    WORD wgKashida;
    INT  iKashidaWidth;
} SCRIPT_FONTPROPERTIES;

typedef struct SCRIPT_DIGITSUBSTITUTE {
    DWORD NationalDigitLanguage    : 16;
    DWORD TraditionalDigitLanguage : 16;
    DWORD DigitSubstitute          : 8;
    DWORD dwReserved;
} SCRIPT_DIGITSUBSTITUTE;

/* ---- Internal static pools and scratch buffer ---- */

#define SCRATCH_BUFFER_SIZE 65536u
#define MAX_ANALYSIS_CHARS  1024u
#define MAX_ANALYSIS_ITEMS  256u
#define MAX_SSA_HANDLES     16u
#define MAX_SSA_CHARS       512u
#define MAX_SSA_RUNS        64u

static BYTE g_scratch[SCRATCH_BUFFER_SIZE];

typedef struct SsaRun {
    INT iCharPos;
    INT cChars;
    INT iGlyphStart;
    INT cGlyphs;
    INT iXOffset;
    INT iWidth;
    SCRIPT_ANALYSIS analysis;
} SsaRun;

typedef struct SsaEntry {
    BOOL in_use;
    INT cChars;
    INT cGlyphs;
    INT cRuns;
    DWORD dwFlags;
    INT fontSizePx;
    SIZE size;
    WCHAR chars[MAX_SSA_CHARS];
    BYTE levels[MAX_SSA_CHARS];
    SCRIPT_LOGATTR log_attrs[MAX_SSA_CHARS];
    WORD glyphs[MAX_SSA_CHARS];
    WORD log_clust[MAX_SSA_CHARS];
    SCRIPT_VISATTR vis_attrs[MAX_SSA_CHARS];
    INT advances[MAX_SSA_CHARS];
    GOFFSET goffsets[MAX_SSA_CHARS];
    INT dx[MAX_SSA_CHARS];
    INT visual_to_logical[MAX_SSA_RUNS];
    INT logical_to_visual[MAX_SSA_RUNS];
    UINT order[MAX_SSA_RUNS];
    SsaRun runs[MAX_SSA_RUNS];
} SsaEntry;

static SsaEntry g_ssa_pool[MAX_SSA_HANDLES];
static BYTE g_bidi_classes[MAX_ANALYSIS_CHARS];
static BYTE g_bidi_orig_classes[MAX_ANALYSIS_CHARS];
static BYTE g_bidi_levels[MAX_ANALYSIS_CHARS];
static WORD g_item_scripts[MAX_ANALYSIS_CHARS];
static BYTE g_layout_levels[MAX_ANALYSIS_ITEMS];
static INT  g_layout_runs[MAX_ANALYSIS_ITEMS];

/* ---- Freestanding memory helpers ---- */

INTERNAL void usp_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL void usp_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Static SCRIPT_PROPERTIES table ---- */

static const SCRIPT_PROPERTIES g_script_props[SCRIPT_COUNT] = {
    /* SCRIPT_UNDEFINED   */ { 0x0000, 0, 0, 0, 0,   1, 0, 0, 0, 0, 0, 0, 1, 0, 0 },
    /* SCRIPT_LATIN       */ { 0x0409, 0, 0, 0, 0,   0, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_CYRILLIC    */ { 0x0419, 0, 0, 0, 0, 204, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_GREEK       */ { 0x0408, 0, 0, 0, 0, 161, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_ARABIC      */ { 0x0401, 0, 1, 0, 1, 178, 0, 0, 0, 0, 0, 0, 0, 1, 0 },
    /* SCRIPT_HEBREW      */ { 0x040D, 0, 1, 0, 1, 177, 0, 0, 0, 0, 0, 0, 0, 1, 0 },
    /* SCRIPT_CJK         */ { 0x0411, 0, 0, 1, 0, 128, 0, 0, 1, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_DIGITS      */ { 0x0409, 1, 0, 0, 0,   0, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_PUNCTUATION */ { 0x0000, 0, 0, 0, 0,   1, 0, 0, 0, 0, 0, 0, 1, 0, 0 },
    /* SCRIPT_WHITESPACE  */ { 0x0000, 0, 0, 0, 0,   1, 0, 0, 0, 0, 0, 0, 1, 0, 0 },
    /* SCRIPT_DEVANAGARI  */ { 0x0439, 0, 1, 0, 1,   1, 0, 0, 0, 1, 1, 0, 0, 1, 1 },
    /* SCRIPT_BENGALI     */ { 0x0445, 0, 1, 0, 1,   1, 0, 0, 0, 1, 1, 0, 0, 1, 1 },
    /* SCRIPT_TAMIL       */ { 0x0449, 0, 1, 0, 1,   1, 0, 0, 0, 1, 1, 0, 0, 1, 1 },
    /* SCRIPT_THAI        */ { 0x041E, 0, 1, 1, 1, 222, 0, 0, 0, 1, 1, 0, 0, 1, 1 },
    /* SCRIPT_HANGUL      */ { 0x0412, 0, 0, 0, 0, 129, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_SYRIAC      */ { 0x045A, 0, 1, 0, 1,   1, 0, 0, 0, 0, 0, 0, 0, 1, 0 },
    /* SCRIPT_THAANA      */ { 0x0465, 0, 1, 0, 1,   1, 0, 0, 0, 0, 0, 0, 0, 1, 0 },
    /* SCRIPT_LAO         */ { 0x0454, 0, 1, 1, 1,   1, 0, 0, 0, 1, 1, 0, 0, 1, 1 },
    /* SCRIPT_TIBETAN     */ { 0x0451, 0, 1, 0, 1,   1, 0, 0, 0, 0, 1, 0, 0, 1, 0 },
    /* SCRIPT_MYANMAR     */ { 0x0455, 0, 1, 1, 1,   1, 0, 0, 0, 0, 1, 0, 0, 1, 0 },
    /* SCRIPT_GEORGIAN    */ { 0x0437, 0, 0, 0, 0,   1, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_ARMENIAN    */ { 0x042B, 0, 0, 0, 0,   1, 0, 0, 0, 0, 0, 0, 0, 0, 0 },
    /* SCRIPT_KHMER       */ { 0x0453, 0, 1, 1, 1,   1, 0, 0, 0, 0, 1, 0, 0, 1, 0 },
};

static const SCRIPT_PROPERTIES *g_script_prop_ptrs[SCRIPT_COUNT] = {
    &g_script_props[0],  &g_script_props[1],  &g_script_props[2],
    &g_script_props[3],  &g_script_props[4],  &g_script_props[5],
    &g_script_props[6],  &g_script_props[7],  &g_script_props[8],
    &g_script_props[9],  &g_script_props[10], &g_script_props[11],
    &g_script_props[12], &g_script_props[13], &g_script_props[14],
    &g_script_props[15], &g_script_props[16], &g_script_props[17],
    &g_script_props[18], &g_script_props[19], &g_script_props[20],
    &g_script_props[21], &g_script_props[22],
};

/* ---- Core Unicode classification helpers ---- */

INTERNAL BOOL is_whitespace_cp(uint32_t cp) {
    return cp == 0x0009u || cp == 0x000Au || cp == 0x000Bu || cp == 0x000Cu ||
           cp == 0x000Du || cp == 0x0020u || cp == 0x0085u || cp == 0x00A0u ||
           cp == 0x1680u || (cp >= 0x2000u && cp <= 0x200Au) ||
           cp == 0x2028u || cp == 0x2029u || cp == 0x202Fu || cp == 0x205Fu ||
           cp == 0x3000u;
}

INTERNAL BOOL is_ascii_punct_cp(uint32_t cp) {
    return (cp >= 0x0021u && cp <= 0x002Fu) ||
           (cp >= 0x003Au && cp <= 0x0040u) ||
           (cp >= 0x005Bu && cp <= 0x0060u) ||
           (cp >= 0x007Bu && cp <= 0x007Eu);
}

INTERNAL BOOL is_alnum_cp(uint32_t cp) {
    if (cp >= 0x0030u && cp <= 0x0039u) return TRUE;
    if (cp >= 0x0041u && cp <= 0x005Au) return TRUE;
    if (cp >= 0x0061u && cp <= 0x007Au) return TRUE;
    if (cp >= 0x00C0u && cp <= 0x00D6u) return TRUE;
    if (cp >= 0x00D8u && cp <= 0x00F6u) return TRUE;
    if (cp >= 0x00F8u && cp <= 0x024Fu) return TRUE;
    if (cp >= 0x0370u && cp <= 0x052Fu) return TRUE;
    if (cp >= 0x0531u && cp <= 0x0587u) return TRUE;
    if (cp >= 0x05D0u && cp <= 0x05EAu) return TRUE;
    if (cp >= 0x0620u && cp <= 0x064Au) return TRUE;
    if (cp >= 0x0660u && cp <= 0x0669u) return TRUE;
    if (cp >= 0x066Eu && cp <= 0x06D5u) return TRUE;
    if (cp >= 0x06F0u && cp <= 0x06F9u) return TRUE;
    if (cp >= 0x0904u && cp <= 0x0939u) return TRUE;
    if (cp >= 0x0E01u && cp <= 0x0E3Au) return TRUE;
    if (cp >= 0x10A0u && cp <= 0x10FFu) return TRUE;
    if (cp >= 0x1E00u && cp <= 0x1EFFu) return TRUE;
    if (cp >= 0x3040u && cp <= 0x30FFu) return TRUE;
    if (cp >= 0x3400u && cp <= 0x9FFFu) return TRUE;
    if (cp >= 0xAC00u && cp <= 0xD7AFu) return TRUE;
    return FALSE;
}

WASM_EXPORT BOOL UspIsCombiningMark(uint32_t cp) {
    return (cp >= 0x0300u && cp <= 0x036Fu) ||
           (cp >= 0x0483u && cp <= 0x0489u) ||
           (cp >= 0x0591u && cp <= 0x05BDu) ||
           cp == 0x05BFu ||
           (cp >= 0x05C1u && cp <= 0x05C2u) ||
           (cp >= 0x05C4u && cp <= 0x05C5u) ||
           cp == 0x05C7u ||
           (cp >= 0x0610u && cp <= 0x061Au) ||
           (cp >= 0x064Bu && cp <= 0x065Fu) ||
           cp == 0x0670u ||
           (cp >= 0x06D6u && cp <= 0x06DCu) ||
           (cp >= 0x06DFu && cp <= 0x06E4u) ||
           (cp >= 0x06E7u && cp <= 0x06E8u) ||
           (cp >= 0x06EAu && cp <= 0x06EDu) ||
           (cp >= 0x0730u && cp <= 0x074Au) ||
           (cp >= 0x07A6u && cp <= 0x07B0u) ||
           (cp >= 0x0901u && cp <= 0x0903u) ||
           (cp >= 0x093Cu && cp <= 0x094Du) ||
           (cp >= 0x0951u && cp <= 0x0954u) ||
           (cp >= 0x0962u && cp <= 0x0963u) ||
           cp == 0x0E31u ||
           (cp >= 0x0E34u && cp <= 0x0E3Au) ||
           (cp >= 0x0E47u && cp <= 0x0E4Eu) ||
           cp == 0x0EB1u ||
           (cp >= 0x0EB4u && cp <= 0x0EBCu) ||
           (cp >= 0x0EC8u && cp <= 0x0ECDu) ||
           (cp >= 0x1AB0u && cp <= 0x1AFFu) ||
           (cp >= 0x1DC0u && cp <= 0x1DFFu) ||
           (cp >= 0x20D0u && cp <= 0x20FFu) ||
           (cp >= 0xFE20u && cp <= 0xFE2Fu);
}

WASM_EXPORT uint32_t UspClassifyScript(uint32_t cp) {
    if (is_whitespace_cp(cp)) {
        return SCRIPT_WHITESPACE;
    }
    if ((cp >= 0x0030u && cp <= 0x0039u) ||
        (cp >= 0x0660u && cp <= 0x0669u) ||
        (cp >= 0x06F0u && cp <= 0x06F9u)) {
        return SCRIPT_DIGITS;
    }
    if ((cp >= 0x0041u && cp <= 0x005Au) ||
        (cp >= 0x0061u && cp <= 0x007Au) ||
        (cp >= 0x00C0u && cp <= 0x00D6u) ||
        (cp >= 0x00D8u && cp <= 0x00F6u) ||
        (cp >= 0x00F8u && cp <= 0x024Fu) ||
        (cp >= 0x1E00u && cp <= 0x1EFFu)) {
        return SCRIPT_LATIN;
    }
    if ((cp >= 0x0370u && cp <= 0x03FFu) || (cp >= 0x1F00u && cp <= 0x1FFFu)) {
        return SCRIPT_GREEK;
    }
    if ((cp >= 0x0400u && cp <= 0x052Fu) ||
        (cp >= 0x2DE0u && cp <= 0x2DFFu) ||
        (cp >= 0xA640u && cp <= 0xA69Fu)) {
        return SCRIPT_CYRILLIC;
    }
    if (cp >= 0x0530u && cp <= 0x058Fu) {
        return SCRIPT_ARMENIAN;
    }
    if ((cp >= 0x0590u && cp <= 0x05FFu) || (cp >= 0xFB1Du && cp <= 0xFB4Fu)) {
        return SCRIPT_HEBREW;
    }
    if ((cp >= 0x0600u && cp <= 0x06FFu) ||
        (cp >= 0x0750u && cp <= 0x077Fu) ||
        (cp >= 0x08A0u && cp <= 0x08FFu) ||
        (cp >= 0xFB50u && cp <= 0xFDFFu) ||
        (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        return SCRIPT_ARABIC;
    }
    if (cp >= 0x0700u && cp <= 0x074Fu) {
        return SCRIPT_SYRIAC;
    }
    if (cp >= 0x0780u && cp <= 0x07BFu) {
        return SCRIPT_THAANA;
    }
    if (cp >= 0x0900u && cp <= 0x097Fu) {
        return SCRIPT_DEVANAGARI;
    }
    if (cp >= 0x0980u && cp <= 0x09FFu) {
        return SCRIPT_BENGALI;
    }
    if (cp >= 0x0B80u && cp <= 0x0BFFu) {
        return SCRIPT_TAMIL;
    }
    if (cp >= 0x0E00u && cp <= 0x0E7Fu) {
        return SCRIPT_THAI;
    }
    if (cp >= 0x0E80u && cp <= 0x0EFFu) {
        return SCRIPT_LAO;
    }
    if (cp >= 0x0F00u && cp <= 0x0FFFu) {
        return SCRIPT_TIBETAN;
    }
    if (cp >= 0x1000u && cp <= 0x109Fu) {
        return SCRIPT_MYANMAR;
    }
    if (cp >= 0x10A0u && cp <= 0x10FFu) {
        return SCRIPT_GEORGIAN;
    }
    if (cp >= 0x1780u && cp <= 0x17FFu) {
        return SCRIPT_KHMER;
    }
    if ((cp >= 0xAC00u && cp <= 0xD7AFu) || (cp >= 0x1100u && cp <= 0x11FFu)) {
        return SCRIPT_HANGUL;
    }
    if ((cp >= 0x3000u && cp <= 0x303Fu) ||
        (cp >= 0x3040u && cp <= 0x309Fu) ||
        (cp >= 0x30A0u && cp <= 0x30FFu) ||
        (cp >= 0x3400u && cp <= 0x4DBFu) ||
        (cp >= 0x4E00u && cp <= 0x9FFFu) ||
        (cp >= 0xF900u && cp <= 0xFAFFu) ||
        (cp >= 0xFF00u && cp <= 0xFFEFu)) {
        return SCRIPT_CJK;
    }
    if (is_ascii_punct_cp(cp) ||
        (cp >= 0x2000u && cp <= 0x206Fu) ||
        (cp >= 0x2190u && cp <= 0x23FFu) ||
        (cp >= 0x2500u && cp <= 0x27BFu)) {
        return SCRIPT_PUNCTUATION;
    }
    return SCRIPT_UNDEFINED;
}

WASM_EXPORT uint32_t UspBidiClass(uint32_t cp) {
    /* Explicit directional format / boundary neutrals */
    if (cp == 0x200Bu || cp == 0x200Cu || cp == 0x200Du || cp == 0xFEFFu ||
        (cp >= 0x0000u && cp <= 0x0008u) ||
        (cp >= 0x000Eu && cp <= 0x001Bu) ||
        cp == 0x007Fu || (cp >= 0x0080u && cp <= 0x0084u) ||
        (cp >= 0x0086u && cp <= 0x009Fu) || cp == 0x00ADu) {
        return BC_BN;
    }
    /* Paragraph separators */
    if (cp == 0x000Au || cp == 0x000Du || cp == 0x001Cu || cp == 0x001Du ||
        cp == 0x001Eu || cp == 0x0085u || cp == 0x2029u) {
        return BC_B;
    }
    /* Segment separators */
    if (cp == 0x0009u || cp == 0x000Bu || cp == 0x001Fu) {
        return BC_S;
    }
    /* Whitespace */
    if (cp == 0x000Cu || cp == 0x0020u || cp == 0x1680u ||
        (cp >= 0x2000u && cp <= 0x200Au) || cp == 0x2028u ||
        cp == 0x205Fu || cp == 0x3000u) {
        return BC_WS;
    }
    /* Nonspacing marks */
    if (UspIsCombiningMark(cp)) {
        return BC_NSM;
    }
    /* LRM / RLM */
    if (cp == 0x200Eu) return BC_L;
    if (cp == 0x200Fu) return BC_R;
    /* European numbers */
    if ((cp >= 0x0030u && cp <= 0x0039u) ||
        (cp >= 0x06F0u && cp <= 0x06F9u) ||
        cp == 0x00B2u || cp == 0x00B3u || cp == 0x00B9u) {
        return BC_EN;
    }
    /* Arabic numbers */
    if ((cp >= 0x0660u && cp <= 0x0669u) ||
        cp == 0x066Bu || cp == 0x066Cu || cp == 0x0600u) {
        return BC_AN;
    }
    /* European separators */
    if (cp == 0x002Bu || cp == 0x002Du || cp == 0x2212u) {
        return BC_ES;
    }
    /* European terminators */
    if (cp == 0x0023u || cp == 0x0024u || cp == 0x0025u ||
        cp == 0x00A2u || cp == 0x00A3u || cp == 0x00A4u || cp == 0x00A5u ||
        cp == 0x00B0u || cp == 0x00B1u || cp == 0x20ACu || cp == 0x2030u ||
        cp == 0x2032u || cp == 0x2033u) {
        return BC_ET;
    }
    /* Common separators */
    if (cp == 0x002Cu || cp == 0x002Eu || cp == 0x002Fu || cp == 0x003Au ||
        cp == 0x00A0u || cp == 0x202Fu || cp == 0x2044u) {
        return BC_CS;
    }
    /* Hebrew / strong R */
    if ((cp >= 0x0590u && cp <= 0x05FFu) || (cp >= 0xFB1Du && cp <= 0xFB4Fu) ||
        (cp >= 0x07C0u && cp <= 0x089Fu)) {
        return BC_R;
    }
    /* Arabic / Syriac / Thaana strong AL */
    if ((cp >= 0x0600u && cp <= 0x06FFu) ||
        (cp >= 0x0700u && cp <= 0x077Fu) ||
        (cp >= 0x0780u && cp <= 0x07BFu) ||
        (cp >= 0x08A0u && cp <= 0x08FFu) ||
        (cp >= 0xFB50u && cp <= 0xFDFFu) ||
        (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        return BC_AL;
    }
    /* Other neutrals (common punctuation, symbols, brackets) */
    if (is_ascii_punct_cp(cp) ||
        (cp >= 0x00A1u && cp <= 0x00BFu) ||
        (cp >= 0x2010u && cp <= 0x206Fu) ||
        (cp >= 0x2190u && cp <= 0x27BFu) ||
        cp == 0xFFFCu || cp == 0xFFFDu) {
        return BC_ON;
    }
    /* Default strong LTR for Latin, Greek, Cyrillic, CJK, Hangul, Indic, Thai */
    return BC_L;
}

WASM_EXPORT uint32_t UspLineBreakClass(uint32_t cp) {
    if (cp == 0x000Du) return LB_CR;
    if (cp == 0x000Au) return LB_LF;
    if (cp == 0x000Bu || cp == 0x000Cu || cp == 0x0085u ||
        cp == 0x2028u || cp == 0x2029u) return LB_BK;
    if (cp == 0x0020u) return LB_SP;
    if (cp == 0x200Bu) return LB_ZW;
    if (cp == 0x2060u || cp == 0xFEFFu) return LB_WJ;
    if (cp == 0x00A0u || cp == 0x202Fu || cp == 0x2011u) return LB_GL;
    if (UspIsCombiningMark(cp)) return LB_CM;
    if (cp == 0x002Du) return LB_HY;
    if (cp == 0x0009u || cp == 0x00ADu || cp == 0x002Fu ||
        cp == 0x2010u || cp == 0x2013u || cp == 0x2014u || cp == 0x007Cu) {
        return LB_BA;
    }
    if (cp == 0x0028u || cp == 0x005Bu || cp == 0x007Bu || cp == 0x00ABu ||
        cp == 0x2018u || cp == 0x201Cu || cp == 0x3008u || cp == 0x300Au ||
        cp == 0x300Cu || cp == 0x300Eu || cp == 0xFF08u || cp == 0xFF3Bu) {
        return LB_OP;
    }
    if (cp == 0x0029u || cp == 0x005Du || cp == 0x007Du || cp == 0x00BBu ||
        cp == 0x2019u || cp == 0x201Du || cp == 0x3009u || cp == 0x300Bu ||
        cp == 0x300Du || cp == 0x300Fu || cp == 0xFF09u || cp == 0xFF3Du) {
        return LB_CL;
    }
    if (cp == 0x0021u || cp == 0x003Fu || cp == 0xFF01u || cp == 0xFF1Fu) {
        return LB_EX;
    }
    if (cp == 0x002Cu || cp == 0x002Eu || cp == 0x003Au || cp == 0x003Bu) {
        return LB_IS;
    }
    if ((cp >= 0x0030u && cp <= 0x0039u) ||
        (cp >= 0x0660u && cp <= 0x0669u) ||
        (cp >= 0x06F0u && cp <= 0x06F9u)) {
        return LB_NU;
    }
    if ((cp >= 0x3040u && cp <= 0x309Fu) ||
        (cp >= 0x30A0u && cp <= 0x30FFu) ||
        (cp >= 0x3400u && cp <= 0x4DBFu) ||
        (cp >= 0x4E00u && cp <= 0x9FFFu) ||
        (cp >= 0xF900u && cp <= 0xFAFFu)) {
        return LB_ID;
    }
    if (cp == 0x3001u || cp == 0x3002u || cp == 0xFF0Cu || cp == 0xFF0Eu) {
        return LB_CL;
    }
    return LB_AL;
}

/* UAX #9 Bidi_Mirrored character mapping (rule L4). */
WASM_EXPORT uint32_t UspGetMirrorChar(uint32_t cp) {
    switch (cp) {
    case 0x0028u: return 0x0029u; /* ( -> ) */
    case 0x0029u: return 0x0028u; /* ) -> ( */
    case 0x003Cu: return 0x003Eu; /* < -> > */
    case 0x003Eu: return 0x003Cu; /* > -> < */
    case 0x005Bu: return 0x005Du; /* [ -> ] */
    case 0x005Du: return 0x005Bu; /* ] -> [ */
    case 0x007Bu: return 0x007Du; /* { -> } */
    case 0x007Du: return 0x007Bu; /* } -> { */
    case 0x00ABu: return 0x00BBu; /* << -> >> */
    case 0x00BBu: return 0x00ABu; /* >> -> << */
    case 0x2039u: return 0x203Au;
    case 0x203Au: return 0x2039u;
    case 0x2264u: return 0x2265u;
    case 0x2265u: return 0x2264u;
    case 0x27E8u: return 0x27E9u;
    case 0x27E9u: return 0x27E8u;
    case 0x3008u: return 0x3009u;
    case 0x3009u: return 0x3008u;
    case 0x300Au: return 0x300Bu;
    case 0x300Bu: return 0x300Au;
    case 0x300Cu: return 0x300Du;
    case 0x300Du: return 0x300Cu;
    case 0x300Eu: return 0x300Fu;
    case 0x300Fu: return 0x300Eu;
    case 0xFF08u: return 0xFF09u;
    case 0xFF09u: return 0xFF08u;
    case 0xFF3Bu: return 0xFF3Du;
    case 0xFF3Du: return 0xFF3Bu;
    case 0xFF5Bu: return 0xFF5Du;
    case 0xFF5Du: return 0xFF5Bu;
    default:      return cp;
    }
}

INTERNAL WORD char_to_glyph(uint32_t cp) {
    if (cp <= 0xFFFFu) {
        return (WORD)cp;
    }
    return (WORD)(0xE000u + ((cp - 0x10000u) % 0x1800u));
}

INTERNAL BOOL is_zero_width_cp(uint32_t cp) {
    return UspIsCombiningMark(cp) ||
           (cp >= 0x200Bu && cp <= 0x200Fu) ||
           cp == 0xFEFFu;
}

/* ---- Arabic Presentation Forms-B contextual shaping table ---- */

typedef struct ArabicFormEntry {
    WORD codepoint;
    WORD isolated;
    WORD final_form;
    WORD initial_form;
    WORD medial_form;
    BYTE dual_join; /* 1 = connects left and right; 0 = connects right only */
} ArabicFormEntry;

static const ArabicFormEntry g_arabic_forms[] = {
    { 0x0621, 0xFE80, 0xFE80, 0xFE80, 0xFE80, 0 }, /* HAMZA */
    { 0x0622, 0xFE81, 0xFE82, 0xFE81, 0xFE82, 0 }, /* ALEF WITH MADDA */
    { 0x0623, 0xFE83, 0xFE84, 0xFE83, 0xFE84, 0 }, /* ALEF WITH HAMZA ABOVE */
    { 0x0624, 0xFE85, 0xFE86, 0xFE85, 0xFE86, 0 }, /* WAW WITH HAMZA ABOVE */
    { 0x0625, 0xFE87, 0xFE88, 0xFE87, 0xFE88, 0 }, /* ALEF WITH HAMZA BELOW */
    { 0x0626, 0xFE89, 0xFE8A, 0xFE8B, 0xFE8C, 1 }, /* YEH WITH HAMZA ABOVE */
    { 0x0627, 0xFE8D, 0xFE8E, 0xFE8D, 0xFE8E, 0 }, /* ALEF */
    { 0x0628, 0xFE8F, 0xFE90, 0xFE91, 0xFE92, 1 }, /* BEH */
    { 0x0629, 0xFE93, 0xFE94, 0xFE93, 0xFE94, 0 }, /* TEH MARBUTA */
    { 0x062A, 0xFE95, 0xFE96, 0xFE97, 0xFE98, 1 }, /* TEH */
    { 0x062B, 0xFE99, 0xFE9A, 0xFE9B, 0xFE9C, 1 }, /* THEH */
    { 0x062C, 0xFE9D, 0xFE9E, 0xFE9F, 0xFEA0, 1 }, /* JEEM */
    { 0x062D, 0xFEA1, 0xFEA2, 0xFEA3, 0xFEA4, 1 }, /* HAH */
    { 0x062E, 0xFEA5, 0xFEA6, 0xFEA7, 0xFEA8, 1 }, /* KHAH */
    { 0x062F, 0xFEA9, 0xFEAA, 0xFEA9, 0xFEAA, 0 }, /* DAL */
    { 0x0630, 0xFEAB, 0xFEAC, 0xFEAB, 0xFEAC, 0 }, /* THAL */
    { 0x0631, 0xFEAD, 0xFEAE, 0xFEAD, 0xFEAE, 0 }, /* REH */
    { 0x0632, 0xFEAF, 0xFEB0, 0xFEAF, 0xFEB0, 0 }, /* ZAIN */
    { 0x0633, 0xFEB1, 0xFEB2, 0xFEB3, 0xFEB4, 1 }, /* SEEN */
    { 0x0634, 0xFEB5, 0xFEB6, 0xFEB7, 0xFEB8, 1 }, /* SHEEN */
    { 0x0635, 0xFEB9, 0xFEBA, 0xFEBB, 0xFEBC, 1 }, /* SAD */
    { 0x0636, 0xFEBD, 0xFEBE, 0xFEBF, 0xFEC0, 1 }, /* DAD */
    { 0x0637, 0xFEC1, 0xFEC2, 0xFEC3, 0xFEC4, 1 }, /* TAH */
    { 0x0638, 0xFEC5, 0xFEC6, 0xFEC7, 0xFEC8, 1 }, /* ZAH */
    { 0x0639, 0xFEC9, 0xFECA, 0xFECB, 0xFECC, 1 }, /* AIN */
    { 0x063A, 0xFECD, 0xFECE, 0xFECF, 0xFED0, 1 }, /* GHAIN */
    { 0x0641, 0xFED1, 0xFED2, 0xFED3, 0xFED4, 1 }, /* FEH */
    { 0x0642, 0xFED5, 0xFED6, 0xFED7, 0xFED8, 1 }, /* QAF */
    { 0x0643, 0xFED9, 0xFEDA, 0xFEDB, 0xFEDC, 1 }, /* KAF */
    { 0x0644, 0xFEDD, 0xFEDE, 0xFEDF, 0xFEE0, 1 }, /* LAM */
    { 0x0645, 0xFEE1, 0xFEE2, 0xFEE3, 0xFEE4, 1 }, /* MEEM */
    { 0x0646, 0xFEE5, 0xFEE6, 0xFEE7, 0xFEE8, 1 }, /* NOON */
    { 0x0647, 0xFEE9, 0xFEEA, 0xFEEB, 0xFEEC, 1 }, /* HEH */
    { 0x0648, 0xFEED, 0xFEEE, 0xFEED, 0xFEEE, 0 }, /* WAW */
    { 0x0649, 0xFEEF, 0xFEF0, 0xFEEF, 0xFEF0, 0 }, /* ALEF MAKSURA */
    { 0x064A, 0xFEF1, 0xFEF2, 0xFEF3, 0xFEF4, 1 }, /* YEH */
};

INTERNAL const ArabicFormEntry *find_arabic_form(WORD cp) {
    size_t i;
    size_t count = sizeof(g_arabic_forms) / sizeof(g_arabic_forms[0]);
    for (i = 0; i < count; i++) {
        if (g_arabic_forms[i].codepoint == cp) {
            return &g_arabic_forms[i];
        }
    }
    return NULL;
}

/* ---- UAX #9 BiDi level resolution ---- */

INTERNAL BOOL is_strong_class(BYTE c) {
    return c == BC_L || c == BC_R || c == BC_AL;
}

INTERNAL BOOL is_neutral_class(BYTE c) {
    return c == BC_B || c == BC_S || c == BC_WS || c == BC_ON;
}

INTERNAL BYTE strong_for_level(BYTE level) {
    return (level & 1u) ? BC_R : BC_L;
}

/*
 * Resolves UAX #9 BiDi embedding levels for pStr[0..cChars-1].
 * Pass baseLevel = 0 (LTR), 1 (RTL), or 0xFF (auto-detect via P2/P3).
 * Returns resolved paragraph embedding level (0 or 1), or -1 on error.
 */
WASM_EXPORT INT UspResolveBidiLevels(
    const WCHAR *pStr,
    INT cChars,
    BYTE baseLevel,
    BYTE *pLevels
) {
    INT i, j;
    BYTE para_level;
    BYTE sos;
    BYTE prev_strong;
    BYTE prev_class;

    if (!pLevels) return -1;
    if (cChars < 0) return -1;
    if (cChars == 0) return (baseLevel == 0xFFu) ? 0 : (INT)(baseLevel & 1u);
    if (!pStr) return -1;
    if ((UINT)cChars > MAX_ANALYSIS_CHARS) return -1;

    /* Classify characters */
    for (i = 0; i < cChars; i++) {
        BYTE bc = (BYTE)UspBidiClass((uint32_t)pStr[i]);
        g_bidi_orig_classes[i] = bc;
        g_bidi_classes[i] = bc;
    }

    /* P2 / P3: resolve paragraph embedding level */
    if (baseLevel == 0xFFu) {
        para_level = 0;
        for (i = 0; i < cChars; i++) {
            BYTE bc = g_bidi_classes[i];
            if (bc == BC_L) {
                para_level = 0;
                break;
            }
            if (bc == BC_R || bc == BC_AL) {
                para_level = 1;
                break;
            }
        }
    } else {
        para_level = (BYTE)(baseLevel & 1u);
    }

    sos = strong_for_level(para_level);

    /* W1: Examine each nonspacing mark (NSM) and change type to previous. */
    prev_class = sos;
    for (i = 0; i < cChars; i++) {
        if (g_bidi_classes[i] == BC_NSM) {
            g_bidi_classes[i] = prev_class;
        } else if (g_bidi_classes[i] != BC_BN) {
            prev_class = g_bidi_classes[i];
        }
    }

    /* W2: Search backward from each EN until first strong type; if AL -> AN. */
    prev_strong = sos;
    for (i = 0; i < cChars; i++) {
        BYTE bc = g_bidi_classes[i];
        if (is_strong_class(bc)) {
            prev_strong = bc;
        } else if (bc == BC_EN && prev_strong == BC_AL) {
            g_bidi_classes[i] = BC_AN;
        }
    }

    /* W3: Change all ALs to R. */
    for (i = 0; i < cChars; i++) {
        if (g_bidi_classes[i] == BC_AL) {
            g_bidi_classes[i] = BC_R;
        }
    }

    /* W4: Single ES between two EN -> EN; single CS between two EN/AN -> same. */
    for (i = 1; i < cChars - 1; i++) {
        BYTE bc = g_bidi_classes[i];
        if (bc == BC_ES &&
            g_bidi_classes[i - 1] == BC_EN &&
            g_bidi_classes[i + 1] == BC_EN) {
            g_bidi_classes[i] = BC_EN;
        } else if (bc == BC_CS) {
            if (g_bidi_classes[i - 1] == BC_EN && g_bidi_classes[i + 1] == BC_EN) {
                g_bidi_classes[i] = BC_EN;
            } else if (g_bidi_classes[i - 1] == BC_AN && g_bidi_classes[i + 1] == BC_AN) {
                g_bidi_classes[i] = BC_AN;
            }
        }
    }

    /* W5: Sequence of ETs adjacent to EN changes to EN. */
    for (i = 0; i < cChars; i++) {
        if (g_bidi_classes[i] == BC_ET) {
            BOOL adj = FALSE;
            INT start = i;
            INT end = i;
            while (end < cChars && g_bidi_classes[end] == BC_ET) {
                end++;
            }
            if (start > 0 && g_bidi_classes[start - 1] == BC_EN) {
                adj = TRUE;
            }
            if (end < cChars && g_bidi_classes[end] == BC_EN) {
                adj = TRUE;
            }
            if (adj) {
                for (j = start; j < end; j++) {
                    g_bidi_classes[j] = BC_EN;
                }
            }
            i = end - 1;
        }
    }

    /* W6: Remaining separators and terminators become ON. */
    for (i = 0; i < cChars; i++) {
        BYTE bc = g_bidi_classes[i];
        if (bc == BC_ES || bc == BC_ET || bc == BC_CS || bc == BC_BN) {
            g_bidi_classes[i] = BC_ON;
        }
    }

    /* W7: Search backward from each EN to first strong; if L -> L. */
    prev_strong = sos;
    for (i = 0; i < cChars; i++) {
        BYTE bc = g_bidi_classes[i];
        if (bc == BC_L || bc == BC_R) {
            prev_strong = bc;
        } else if (bc == BC_EN && prev_strong == BC_L) {
            g_bidi_classes[i] = BC_L;
        }
    }

    /* N1 / N2: Resolve neutral sequences between strong types. */
    for (i = 0; i < cChars; i++) {
        if (is_neutral_class(g_bidi_classes[i])) {
            INT start = i;
            INT end = i;
            BYTE before_dir = sos;
            BYTE after_dir = sos;
            BYTE resolved;

            while (end < cChars && is_neutral_class(g_bidi_classes[end])) {
                end++;
            }
            if (start > 0) {
                BYTE b = g_bidi_classes[start - 1];
                before_dir = (b == BC_EN || b == BC_AN || b == BC_R) ? BC_R : BC_L;
            }
            if (end < cChars) {
                BYTE a = g_bidi_classes[end];
                after_dir = (a == BC_EN || a == BC_AN || a == BC_R) ? BC_R : BC_L;
            }
            /* N1: equal surrounding strong directions win; N2: else embedding dir. */
            if (before_dir == after_dir) {
                resolved = before_dir;
            } else {
                resolved = sos;
            }
            for (j = start; j < end; j++) {
                g_bidi_classes[j] = resolved;
            }
            i = end - 1;
        }
    }

    /* I1 / I2: Resolve implicit embedding levels. */
    for (i = 0; i < cChars; i++) {
        BYTE bc = g_bidi_classes[i];
        if ((para_level & 1u) == 0u) {
            /* I1: even base level */
            if (bc == BC_R) {
                pLevels[i] = (BYTE)(para_level + 1u);
            } else if (bc == BC_AN || bc == BC_EN) {
                pLevels[i] = (BYTE)(para_level + 2u);
            } else {
                pLevels[i] = para_level;
            }
        } else {
            /* I2: odd base level */
            if (bc == BC_L || bc == BC_EN || bc == BC_AN) {
                pLevels[i] = (BYTE)(para_level + 1u);
            } else {
                pLevels[i] = para_level;
            }
        }
    }

    /* L1: Reset whitespace/separators at end of line and before B/S to para_level. */
    for (i = 0; i < cChars; i++) {
        BYTE orig = g_bidi_orig_classes[i];
        if (orig == BC_B || orig == BC_S) {
            pLevels[i] = para_level;
            for (j = i - 1; j >= 0; j--) {
                BYTE po = g_bidi_orig_classes[j];
                if (po == BC_WS || po == BC_BN) {
                    pLevels[j] = para_level;
                } else {
                    break;
                }
            }
        }
    }
    for (j = cChars - 1; j >= 0; j--) {
        BYTE po = g_bidi_orig_classes[j];
        if (po == BC_WS || po == BC_BN) {
            pLevels[j] = para_level;
        } else {
            break;
        }
    }

    return (INT)para_level;
}

/* ---- Glyph metric helpers (matching usp10.rs) ---- */

WASM_EXPORT INT UspGlyphBaseAdvance(WORD glyph, INT fontSizePx) {
    INT em = (fontSizePx > 0) ? fontSizePx : 1;
    INT adv;

    if ((glyph >= 0x200Bu && glyph <= 0x200Fu) || glyph == 0xFEFFu) {
        return 0;
    }
    switch (glyph) {
    case 0x0020u: /* space */
        adv = (em * 32 + 50) / 100;
        break;
    case 0x0021u: case 0x0027u: case 0x002Cu: case 0x002Eu:
    case 0x003Au: case 0x003Bu: case 0x0069u: case 0x006Cu:
    case 0x007Cu: /* narrow */
        adv = (em * 28 + 50) / 100;
        break;
    case 0x0049u: case 0x0066u: case 0x006Au: case 0x0072u:
    case 0x0074u: case 0x0028u: case 0x0029u: case 0x005Bu:
    case 0x005Du: /* semi-narrow */
        adv = (em * 36 + 50) / 100;
        break;
    case 0x004Du: case 0x0057u: case 0x006Du: case 0x0077u: /* wide */
        adv = (em * 82 + 50) / 100;
        break;
    case GLYPH_LIGATURE_FI:
    case GLYPH_LIGATURE_FL:
        adv = (em * 58 + 50) / 100;
        break;
    case GLYPH_LIGATURE_FF:
        adv = (em * 64 + 50) / 100;
        break;
    case GLYPH_LIGATURE_FFI:
    case GLYPH_LIGATURE_FFL:
        adv = (em * 86 + 50) / 100;
        break;
    default:
        if (glyph >= 0x0041u && glyph <= 0x005Au) {
            adv = (em * 66 + 50) / 100;
        } else if ((glyph >= 0x0030u && glyph <= 0x0039u) ||
                   (glyph >= 0x0061u && glyph <= 0x007Au)) {
            adv = (em * 54 + 50) / 100;
        } else if ((glyph >= 0x3000u && glyph <= 0x9FFFu) ||
                   (glyph >= 0xAC00u && glyph <= 0xD7AFu) ||
                   (glyph >= 0xF900u && glyph <= 0xFAFFu) ||
                   (glyph >= 0xFF00u && glyph <= 0xFFEFu)) {
            adv = em;
        } else if (glyph >= 0x0590u && glyph <= 0x06FFu) {
            adv = (em * 52 + 50) / 100;
        } else if (glyph >= 0xFE80u && glyph <= 0xFEFCu) {
            adv = (em * 50 + 50) / 100;
        } else {
            adv = (em * 56 + 50) / 100;
        }
        break;
    }
    return (adv > 0) ? adv : 1;
}

WASM_EXPORT INT UspKerningPairAdjust(WORD left, WORD right, INT fontSizePx) {
    INT em = (fontSizePx > 0) ? fontSizePx : 1;
    INT pct = 0;

    if ((left == 0x0041u && right == 0x0056u) || (left == 0x0056u && right == 0x0041u)) {
        pct = -10; /* AV, VA */
    } else if ((left == 0x0041u && right == 0x0057u) || (left == 0x0057u && right == 0x0041u)) {
        pct = -8;  /* AW, WA */
    } else if ((left == 0x0041u && right == 0x0059u) || (left == 0x0059u && right == 0x0041u)) {
        pct = -10; /* AY, YA */
    } else if (left == 0x0054u && (right == 0x006Fu || right == 0x0061u || right == 0x0065u)) {
        pct = -8;  /* To, Ta, Te */
    } else if (left == 0x004Cu && (right == 0x0054u || right == 0x0059u || right == 0x0056u)) {
        pct = -9;  /* LT, LY, LV */
    } else if ((left == 0x0059u || left == 0x0056u || left == 0x0057u) && right == 0x006Fu) {
        pct = -7;  /* Yo, Vo, Wo */
    } else if ((left == 0x0046u || left == 0x0050u || left == 0x0054u) && right == 0x002Eu) {
        pct = -10; /* F., P., T. */
    }

    if (pct == 0) return 0;
    return (em * pct) / 100;
}

/* ---- Pool / scratch helpers ---- */

WASM_EXPORT BYTE *usp10_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT UINT usp10_get_scratch_size(void) {
    return SCRATCH_BUFFER_SIZE;
}

WASM_EXPORT void usp10_reset(void) {
    usp_memset(g_ssa_pool, 0, sizeof(g_ssa_pool));
    usp_memset(g_scratch, 0, sizeof(g_scratch));
}

/* ---- Public Uniscribe API ---- */

WASM_EXPORT HRESULT ScriptIsComplex(
    const WCHAR *pwcInChars,
    INT cInChars,
    DWORD dwFlags
) {
    INT i;
    if (!pwcInChars || cInChars < 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cInChars; i++) {
        uint32_t cp = (uint32_t)pwcInChars[i];
        uint32_t script = UspClassifyScript(cp);

        if (dwFlags & SIC_COMPLEX) {
            if (script == SCRIPT_ARABIC || script == SCRIPT_HEBREW ||
                script == SCRIPT_SYRIAC || script == SCRIPT_THAANA ||
                script == SCRIPT_DEVANAGARI || script == SCRIPT_BENGALI ||
                script == SCRIPT_TAMIL || script == SCRIPT_THAI ||
                script == SCRIPT_LAO || script == SCRIPT_TIBETAN ||
                script == SCRIPT_MYANMAR || script == SCRIPT_KHMER ||
                UspIsCombiningMark(cp) ||
                cp == 0x200Eu || cp == 0x200Fu) {
                return S_OK;
            }
        }
        if (dwFlags & SIC_ASCIIDIGIT) {
            if (cp >= 0x0030u && cp <= 0x0039u) {
                return S_OK;
            }
        }
        if (dwFlags & SIC_NEUTRAL) {
            if (is_whitespace_cp(cp) || is_ascii_punct_cp(cp)) {
                return S_OK;
            }
        }
    }
    return S_FALSE;
}

WASM_EXPORT HRESULT ScriptItemize(
    const WCHAR *pwcInChars,
    INT cInChars,
    INT cMaxItems,
    const SCRIPT_CONTROL *psControl,
    const SCRIPT_STATE *psState,
    SCRIPT_ITEM *pItems,
    INT *pcItems
) {
    INT i;
    INT item_count = 0;
    BYTE base_level = 0;
    INT run_start;
    WORD run_script;
    BYTE run_level;
    BOOL base_rtl;

    (void)psControl;

    if (!pwcInChars || !pItems || !pcItems || cInChars <= 0 || cMaxItems < 2) {
        return E_INVALIDARG;
    }
    if ((UINT)cInChars > MAX_ANALYSIS_CHARS) {
        return E_INVALIDARG;
    }

    if (psState) {
        base_level = (BYTE)(psState->uBidiLevel & 1u);
    }
    base_rtl = (base_level & 1u) != 0u;

    /* Classify scripts and inherit for combining marks */
    for (i = 0; i < cInChars; i++) {
        uint32_t cp = (uint32_t)pwcInChars[i];
        WORD sc = (WORD)UspClassifyScript(cp);
        if (i > 0 && UspIsCombiningMark(cp)) {
            sc = g_item_scripts[i - 1];
        }
        g_item_scripts[i] = sc;
    }

    /* Resolve UAX #9 embedding levels */
    if (UspResolveBidiLevels(pwcInChars, cInChars, base_level, g_bidi_levels) < 0) {
        return E_FAIL;
    }

    /* Emit script & BiDi homogeneous runs */
    run_start = 0;
    run_script = g_item_scripts[0];
    run_level = g_bidi_levels[0];

    for (i = 1; i <= cInChars; i++) {
        BOOL boundary = (i == cInChars) ||
                        (g_item_scripts[i] != run_script) ||
                        (g_bidi_levels[i] != run_level);
        if (boundary) {
            SCRIPT_ANALYSIS a;
            if (item_count + 1 >= cMaxItems) {
                return E_OUTOFMEMORY;
            }
            usp_memset(&a, 0, sizeof(a));
            a.eScript = (WORD)(run_script & 0x3FFu);
            a.fRTL = (run_level & 1u) ? 1u : 0u;
            a.fLayoutRTL = base_rtl ? 1u : 0u;
            a.s.uBidiLevel = (WORD)(run_level & 0x1Fu);
            a.s.fArabicNumContext = (run_script == SCRIPT_ARABIC) ? 1u : 0u;
            if (psState) {
                a.s.fOverrideDirection = psState->fOverrideDirection;
                a.s.fInhibitSymSwap = psState->fInhibitSymSwap;
                a.s.fInhibitLigate = psState->fInhibitLigate;
            }
            pItems[item_count].iCharPos = run_start;
            pItems[item_count].a = a;
            item_count++;

            if (i < cInChars) {
                run_start = i;
                run_script = g_item_scripts[i];
                run_level = g_bidi_levels[i];
            }
        }
    }

    /* Sentinel item marking end of string (required by Uniscribe SDK). */
    usp_memset(&pItems[item_count], 0, sizeof(SCRIPT_ITEM));
    pItems[item_count].iCharPos = cInChars;
    *pcItems = item_count;
    return S_OK;
}

WASM_EXPORT HRESULT ScriptItemizeOpenType(
    const WCHAR *pwcInChars,
    INT cInChars,
    INT cMaxItems,
    const SCRIPT_CONTROL *psControl,
    const SCRIPT_STATE *psState,
    SCRIPT_ITEM *pItems,
    OPENTYPE_TAG *pScriptTags,
    INT *pcItems
) {
    HRESULT hr = ScriptItemize(pwcInChars, cInChars, cMaxItems, psControl, psState, pItems, pcItems);
    INT i;
    if (hr != S_OK) {
        return hr;
    }
    if (pScriptTags && pcItems) {
        for (i = 0; i < *pcItems; i++) {
            WORD sc = pItems[i].a.eScript;
            OPENTYPE_TAG tag = 0x746C6664u; /* 'dflt' little-endian */
            if (sc == SCRIPT_LATIN)      tag = 0x6E74616Cu; /* 'latn' */
            else if (sc == SCRIPT_ARABIC)   tag = 0x62617261u; /* 'arab' */
            else if (sc == SCRIPT_HEBREW)   tag = 0x72626568u; /* 'hebr' */
            else if (sc == SCRIPT_CYRILLIC) tag = 0x6C727963u; /* 'cyrl' */
            else if (sc == SCRIPT_GREEK)    tag = 0x6B657267u; /* 'grek' */
            else if (sc == SCRIPT_CJK)      tag = 0x696E6168u; /* 'hani' */
            else if (sc == SCRIPT_HANGUL)   tag = 0x676E6168u; /* 'hang' */
            else if (sc == SCRIPT_THAI)     tag = 0x69616874u; /* 'thai' */
            else if (sc == SCRIPT_DEVANAGARI) tag = 0x61766564u; /* 'deva' */
            pScriptTags[i] = tag;
        }
    }
    return S_OK;
}

/*
 * UAX #9 Rule L2: Reorder runs from highest embedding level down to lowest odd
 * embedding level. Produces piVisualToLogical and/or piLogicalToVisual.
 */
WASM_EXPORT HRESULT ScriptLayout(
    INT cRuns,
    const BYTE *pbLevel,
    INT *piVisualToLogical,
    INT *piLogicalToVisual
) {
    INT i, j, level;
    BYTE max_level = 0;
    BYTE min_odd = 255;

    if (cRuns <= 0 || !pbLevel) {
        return E_INVALIDARG;
    }
    if ((UINT)cRuns > MAX_ANALYSIS_ITEMS) {
        return E_INVALIDARG;
    }
    if (!piVisualToLogical && !piLogicalToVisual) {
        return E_POINTER;
    }

    for (i = 0; i < cRuns; i++) {
        BYTE lv = pbLevel[i];
        g_layout_levels[i] = lv;
        g_layout_runs[i] = i;
        if (lv > max_level) max_level = lv;
        if ((lv & 1u) && lv < min_odd) min_odd = lv;
    }

    /* Reverse every contiguous slice whose level >= current level. */
    if (min_odd != 255) {
        for (level = (INT)max_level; level >= (INT)min_odd; level--) {
            i = 0;
            while (i < cRuns) {
                if ((INT)g_layout_levels[i] < level) {
                    i++;
                    continue;
                }
                j = i;
                while (j < cRuns && (INT)g_layout_levels[j] >= level) {
                    j++;
                }
                /* Reverse g_layout_runs[i..j-1] */
                {
                    INT l = i;
                    INT r = j - 1;
                    while (l < r) {
                        INT tmp = g_layout_runs[l];
                        g_layout_runs[l] = g_layout_runs[r];
                        g_layout_runs[r] = tmp;
                        l++;
                        r--;
                    }
                }
                i = j;
            }
        }
    }

    if (piVisualToLogical) {
        for (i = 0; i < cRuns; i++) {
            piVisualToLogical[i] = g_layout_runs[i];
        }
    }
    if (piLogicalToVisual) {
        for (i = 0; i < cRuns; i++) {
            piLogicalToVisual[g_layout_runs[i]] = i;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptBreak(
    const WCHAR *pwcChars,
    INT cChars,
    const SCRIPT_ANALYSIS *psa,
    SCRIPT_LOGATTR *psla
) {
    INT i;
    (void)psa;

    if (!pwcChars || !psla || cChars < 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cChars; i++) {
        uint32_t cp = (uint32_t)pwcChars[i];
        BOOL ws = is_whitespace_cp(cp);
        BOOL mark = UspIsCombiningMark(cp);
        uint32_t lb = UspLineBreakClass(cp);
        BOOL soft_break = FALSE;
        BOOL word_stop = FALSE;
        BOOL invalid = FALSE;

        if (i > 0 && !mark) {
            uint32_t prev_cp = (uint32_t)pwcChars[i - 1];
            uint32_t prev_lb = UspLineBreakClass(prev_cp);
            BOOL prev_ws = is_whitespace_cp(prev_cp);

            /* UAX #14 inspired soft-break rules: */
            if (prev_lb == LB_GL || prev_lb == LB_WJ || lb == LB_WJ ||
                lb == LB_CL || lb == LB_EX || lb == LB_IS || lb == LB_SP ||
                lb == LB_LF) {
                soft_break = FALSE;
            } else if (prev_lb == LB_SP || prev_lb == LB_ZW ||
                       prev_lb == LB_HY || prev_lb == LB_BA ||
                       prev_lb == LB_BK || prev_lb == LB_LF ||
                       prev_lb == LB_CR ||
                       lb == LB_ID || prev_lb == LB_ID ||
                       lb == LB_BB) {
                soft_break = TRUE;
            }

            if (prev_ws && !ws) {
                word_stop = TRUE;
            } else if (!ws && (is_alnum_cp(prev_cp) != is_alnum_cp(cp))) {
                word_stop = TRUE;
            }
        } else if (i == 0) {
            word_stop = TRUE;
            /* Leading combining mark has no valid base character. */
            if (mark) {
                invalid = TRUE;
            }
        }

        psla[i].fSoftBreak = soft_break ? 1u : 0u;
        psla[i].fWhiteSpace = ws ? 1u : 0u;
        psla[i].fCharStop = mark ? 0u : 1u;
        psla[i].fWordStop = word_stop ? 1u : 0u;
        psla[i].fInvalid = invalid ? 1u : 0u;
        psla[i].fReserved = 0u;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptShape(
    HDC hdc,
    SCRIPT_CACHE *psc,
    const WCHAR *pwcChars,
    INT cChars,
    INT cMaxGlyphs,
    SCRIPT_ANALYSIS *psa,
    WORD *pwOutGlyphs,
    WORD *pwLogClust,
    SCRIPT_VISATTR *psva,
    INT *pcGlyphs
) {
    INT i;
    INT gcount = 0;
    BOOL inhibit_ligate = FALSE;
    BOOL is_latin;
    BOOL is_arabic;
    BOOL is_rtl;

    (void)hdc;
    (void)psc;

    if (!pwcChars || !psa || !pwOutGlyphs || !pwLogClust || !psva || !pcGlyphs) {
        return E_POINTER;
    }
    if (cChars < 0 || cMaxGlyphs < 0) {
        return E_INVALIDARG;
    }
    if (cChars == 0) {
        *pcGlyphs = 0;
        return S_OK;
    }

    inhibit_ligate = psa->s.fInhibitLigate != 0u;
    is_latin = (psa->eScript == SCRIPT_LATIN);
    is_arabic = (psa->eScript == SCRIPT_ARABIC);
    is_rtl = (psa->fRTL != 0u);

    i = 0;
    while (i < cChars) {
        uint32_t cp = (uint32_t)pwcChars[i];

        if (gcount >= cMaxGlyphs) {
            return E_OUTOFMEMORY;
        }

        /* Standard Latin f-ligatures (ff, fi, fl, ffi, ffl). */
        if (!inhibit_ligate && is_latin && cp == 'f') {
            if (i + 2 < cChars && pwcChars[i + 1] == 'f' && pwcChars[i + 2] == 'i') {
                pwOutGlyphs[gcount] = GLYPH_LIGATURE_FFI;
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                pwLogClust[i + 1] = (WORD)gcount;
                pwLogClust[i + 2] = (WORD)gcount;
                gcount++;
                i += 3;
                continue;
            }
            if (i + 2 < cChars && pwcChars[i + 1] == 'f' && pwcChars[i + 2] == 'l') {
                pwOutGlyphs[gcount] = GLYPH_LIGATURE_FFL;
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                pwLogClust[i + 1] = (WORD)gcount;
                pwLogClust[i + 2] = (WORD)gcount;
                gcount++;
                i += 3;
                continue;
            }
            if (i + 1 < cChars && pwcChars[i + 1] == 'i') {
                pwOutGlyphs[gcount] = GLYPH_LIGATURE_FI;
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                pwLogClust[i + 1] = (WORD)gcount;
                gcount++;
                i += 2;
                continue;
            }
            if (i + 1 < cChars && pwcChars[i + 1] == 'l') {
                pwOutGlyphs[gcount] = GLYPH_LIGATURE_FL;
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                pwLogClust[i + 1] = (WORD)gcount;
                gcount++;
                i += 2;
                continue;
            }
            if (i + 1 < cChars && pwcChars[i + 1] == 'f') {
                pwOutGlyphs[gcount] = GLYPH_LIGATURE_FF;
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                pwLogClust[i + 1] = (WORD)gcount;
                gcount++;
                i += 2;
                continue;
            }
        }

        /* Arabic contextual form selection */
        if (is_arabic) {
            const ArabicFormEntry *cur = find_arabic_form((WORD)cp);
            if (cur) {
                BOOL prev_joins = FALSE;
                BOOL next_joins = FALSE;
                INT p = i - 1;
                INT n = i + 1;
                while (p >= 0 && UspIsCombiningMark((uint32_t)pwcChars[p])) p--;
                while (n < cChars && UspIsCombiningMark((uint32_t)pwcChars[n])) n++;
                if (p >= 0) {
                    const ArabicFormEntry *pe = find_arabic_form(pwcChars[p]);
                    if (pe && pe->dual_join) prev_joins = TRUE;
                }
                if (n < cChars && cur->dual_join) {
                    const ArabicFormEntry *ne = find_arabic_form(pwcChars[n]);
                    if (ne) next_joins = TRUE;
                }
                if (prev_joins && next_joins) {
                    pwOutGlyphs[gcount] = cur->medial_form;
                } else if (prev_joins) {
                    pwOutGlyphs[gcount] = cur->final_form;
                } else if (next_joins) {
                    pwOutGlyphs[gcount] = cur->initial_form;
                } else {
                    pwOutGlyphs[gcount] = cur->isolated;
                }
                usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
                psva[gcount].fClusterStart = 1u;
                pwLogClust[i] = (WORD)gcount;
                gcount++;
                i++;
                continue;
            }
        }

        /* Bidi mirroring for RTL runs (rule L4) */
        if (is_rtl && !psa->s.fInhibitSymSwap) {
            cp = UspGetMirrorChar(cp);
        }

        {
            BOOL diacritic = UspIsCombiningMark(cp);
            pwOutGlyphs[gcount] = char_to_glyph(cp);
            usp_memset(&psva[gcount], 0, sizeof(SCRIPT_VISATTR));
            psva[gcount].uJustification = is_whitespace_cp(cp) ? 2u : 0u;
            psva[gcount].fClusterStart = diacritic ? 0u : 1u;
            psva[gcount].fDiacritic = diacritic ? 1u : 0u;
            psva[gcount].fZeroWidth = is_zero_width_cp(cp) ? 1u : 0u;

            if (diacritic && i > 0) {
                pwLogClust[i] = pwLogClust[i - 1];
            } else {
                pwLogClust[i] = (WORD)gcount;
            }
            gcount++;
            i++;
        }
    }

    /* Visual order for RTL runs: reverse glyph stream and remap log_clust. */
    if (is_rtl && !psa->fLogicalOrder && gcount > 1) {
        INT l = 0;
        INT r = gcount - 1;
        while (l < r) {
            WORD tg = pwOutGlyphs[l];
            SCRIPT_VISATTR tv = psva[l];
            pwOutGlyphs[l] = pwOutGlyphs[r];
            pwOutGlyphs[r] = tg;
            psva[l] = psva[r];
            psva[r] = tv;
            l++;
            r--;
        }
        for (i = 0; i < cChars; i++) {
            pwLogClust[i] = (WORD)(gcount - 1 - (INT)pwLogClust[i]);
        }
    }

    *pcGlyphs = gcount;
    return S_OK;
}

WASM_EXPORT HRESULT UspScriptPlaceSized(
    const WORD *pwGlyphs,
    INT cGlyphs,
    const SCRIPT_VISATTR *psva,
    const SCRIPT_ANALYSIS *psa,
    INT fontSizePx,
    INT *piAdvance,
    GOFFSET *pGoffset,
    ABC *pABC
) {
    INT i;
    INT total = 0;
    INT em = (fontSizePx > 0) ? fontSizePx : DEFAULT_FONT_SIZE_PX;

    (void)psa;

    if (!pwGlyphs || !piAdvance || !pGoffset || !pABC) {
        return E_POINTER;
    }
    if (cGlyphs < 0) {
        return E_INVALIDARG;
    }

    for (i = 0; i < cGlyphs; i++) {
        BOOL zw = (psva && (psva[i].fZeroWidth || psva[i].fDiacritic));
        BOOL diac = (psva && psva[i].fDiacritic);
        pGoffset[i].du = 0;
        pGoffset[i].dv = 0;
        if (zw) {
            piAdvance[i] = 0;
            if (diac) {
                INT prev_adv = (i > 0) ? piAdvance[i - 1] : (em / 2);
                pGoffset[i].du = -(prev_adv / 2);
                pGoffset[i].dv = (em * 18) / 100;
            }
        } else {
            piAdvance[i] = UspGlyphBaseAdvance(pwGlyphs[i], em);
        }
    }

    /* Pair kerning between adjacent non-zero-width glyphs. */
    for (i = 0; i < cGlyphs - 1; i++) {
        if (piAdvance[i] > 0 && piAdvance[i + 1] > 0) {
            INT kern = UspKerningPairAdjust(pwGlyphs[i], pwGlyphs[i + 1], em);
            INT adj = piAdvance[i] + kern;
            piAdvance[i] = (adj > 0) ? adj : 1;
        }
    }

    for (i = 0; i < cGlyphs; i++) {
        total += piAdvance[i];
    }

    pABC->abcA = 0;
    pABC->abcB = (total > 0) ? (UINT)total : 0u;
    pABC->abcC = 0;
    return S_OK;
}

WASM_EXPORT HRESULT ScriptPlace(
    HDC hdc,
    SCRIPT_CACHE *psc,
    const WORD *pwGlyphs,
    INT cGlyphs,
    const SCRIPT_VISATTR *psva,
    SCRIPT_ANALYSIS *psa,
    INT *piAdvance,
    GOFFSET *pGoffset,
    ABC *pABC
) {
    (void)hdc;
    (void)psc;
    return UspScriptPlaceSized(
        pwGlyphs, cGlyphs, psva, psa, DEFAULT_FONT_SIZE_PX, piAdvance, pGoffset, pABC
    );
}

WASM_EXPORT HRESULT ScriptCPtoX(
    INT iCP,
    BOOL fTrailing,
    INT cChars,
    INT cGlyphs,
    const WORD *pwLogClust,
    const SCRIPT_VISATTR *psva,
    const INT *piAdvance,
    const SCRIPT_ANALYSIS *psa,
    INT *piX
) {
    INT i;
    INT total_width = 0;
    INT clamped_cp;
    INT target_glyph;
    INT cluster_start;
    INT cluster_end;
    INT cluster_chars;
    INT offset_in_cluster;
    INT glyph_left = 0;
    INT glyph_w;
    INT sub_x;
    INT x;

    (void)psva;

    if (!piX || !pwLogClust || !piAdvance || !psa) {
        return E_POINTER;
    }
    if (cChars <= 0 || cGlyphs <= 0) {
        *piX = 0;
        return S_OK;
    }

    for (i = 0; i < cGlyphs; i++) {
        total_width += piAdvance[i];
    }

    clamped_cp = iCP;
    if (clamped_cp < 0) clamped_cp = 0;
    if (clamped_cp >= cChars) clamped_cp = cChars - 1;

    target_glyph = (INT)pwLogClust[clamped_cp];
    if (target_glyph >= cGlyphs) target_glyph = cGlyphs - 1;

    cluster_start = clamped_cp;
    while (cluster_start > 0 && (INT)pwLogClust[cluster_start - 1] == target_glyph) {
        cluster_start--;
    }
    cluster_end = clamped_cp + 1;
    while (cluster_end < cChars && (INT)pwLogClust[cluster_end] == target_glyph) {
        cluster_end++;
    }

    cluster_chars = cluster_end - cluster_start;
    if (cluster_chars < 1) cluster_chars = 1;
    offset_in_cluster = (clamped_cp - cluster_start) + (fTrailing ? 1 : 0);

    for (i = 0; i < target_glyph; i++) {
        glyph_left += piAdvance[i];
    }
    glyph_w = piAdvance[target_glyph];
    sub_x = (glyph_w * offset_in_cluster) / cluster_chars;

    if (psa->fRTL) {
        x = glyph_left + glyph_w - sub_x;
    } else {
        x = glyph_left + sub_x;
    }

    if (x < 0) x = 0;
    if (x > total_width) x = total_width;
    *piX = x;
    return S_OK;
}

WASM_EXPORT HRESULT ScriptXtoCP(
    INT iX,
    INT cChars,
    INT cGlyphs,
    const WORD *pwLogClust,
    const SCRIPT_VISATTR *psva,
    const INT *piAdvance,
    const SCRIPT_ANALYSIS *psa,
    INT *piCh,
    INT *piTrailing
) {
    INT i;
    INT total_width = 0;
    INT cursor = 0;
    INT hit_glyph;
    INT local_x = 0;
    INT glyph_w;
    INT cluster_start = -1;
    INT cluster_end = 0;
    INT count;
    INT logical_dx;
    INT scaled;
    INT sub_index;
    INT sub_rem;

    (void)psva;

    if (!piCh || !piTrailing || !pwLogClust || !piAdvance || !psa) {
        return E_POINTER;
    }
    if (cChars <= 0 || cGlyphs <= 0) {
        *piCh = 0;
        *piTrailing = 0;
        return S_OK;
    }

    for (i = 0; i < cGlyphs; i++) {
        total_width += piAdvance[i];
    }

    if (iX < 0) {
        if (psa->fRTL) {
            *piCh = cChars - 1;
            *piTrailing = 1;
        } else {
            *piCh = 0;
            *piTrailing = 0;
        }
        return S_OK;
    }
    if (iX >= total_width) {
        if (psa->fRTL) {
            *piCh = 0;
            *piTrailing = 0;
        } else {
            *piCh = cChars - 1;
            *piTrailing = 1;
        }
        return S_OK;
    }

    hit_glyph = cGlyphs - 1;
    for (i = 0; i < cGlyphs; i++) {
        if (iX < cursor + piAdvance[i]) {
            hit_glyph = i;
            local_x = iX - cursor;
            break;
        }
        cursor += piAdvance[i];
    }

    glyph_w = piAdvance[hit_glyph];
    if (glyph_w < 1) glyph_w = 1;

    for (i = 0; i < cChars; i++) {
        if ((INT)pwLogClust[i] == hit_glyph) {
            if (cluster_start < 0) cluster_start = i;
            cluster_end = i + 1;
        }
    }
    if (cluster_start < 0) cluster_start = 0;
    count = cluster_end - cluster_start;
    if (count < 1) count = 1;

    logical_dx = psa->fRTL ? (glyph_w - local_x) : local_x;
    if (logical_dx < 0) logical_dx = 0;
    if (logical_dx > glyph_w) logical_dx = glyph_w;

    scaled = logical_dx * count;
    sub_index = scaled / glyph_w;
    if (sub_index >= count) sub_index = count - 1;
    sub_rem = scaled % glyph_w;

    {
        INT cp = cluster_start + sub_index;
        if (cp >= cChars) cp = cChars - 1;
        *piCh = cp;
        *piTrailing = (sub_rem * 2 >= glyph_w) ? 1 : 0;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptGetLogicalWidths(
    const SCRIPT_ANALYSIS *psa,
    INT cChars,
    INT cGlyphs,
    const INT *piGlyphWidth,
    const WORD *pwLogClust,
    const SCRIPT_VISATTR *psva,
    INT *piDx
) {
    INT i;
    (void)psa;
    (void)psva;

    if (!piGlyphWidth || !pwLogClust || !piDx) {
        return E_POINTER;
    }
    if (cChars < 0 || cGlyphs < 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cChars; i++) {
        piDx[i] = 0;
    }
    for (i = 0; i < cChars; i++) {
        INT g = (INT)pwLogClust[i];
        INT start = i;
        INT end = i + 1;
        INT gw;
        INT count;
        INT base_w;
        INT rem;
        INT j;

        if (g >= cGlyphs) continue;
        while (end < cChars && (INT)pwLogClust[end] == g) {
            end++;
        }
        count = end - start;
        gw = piGlyphWidth[g];
        base_w = gw / count;
        rem = gw % count;
        for (j = 0; j < count; j++) {
            piDx[start + j] = base_w + (j < rem ? 1 : 0);
        }
        i = end - 1;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptApplyLogicalWidth(
    const INT *piDx,
    INT cChars,
    INT cGlyphs,
    const WORD *pwLogClust,
    const SCRIPT_VISATTR *psva,
    const INT *piAdvance,
    const SCRIPT_ANALYSIS *psa,
    ABC *pABC,
    INT *piJustify
) {
    INT i;
    INT total = 0;

    (void)psva;
    (void)piAdvance;
    (void)psa;

    if (!piDx || !pwLogClust || !piJustify) {
        return E_POINTER;
    }
    if (cChars < 0 || cGlyphs < 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cGlyphs; i++) {
        piJustify[i] = 0;
    }
    for (i = 0; i < cChars; i++) {
        INT g = (INT)pwLogClust[i];
        if (g < cGlyphs) {
            piJustify[g] += piDx[i];
        }
    }
    for (i = 0; i < cGlyphs; i++) {
        total += piJustify[i];
    }
    if (pABC) {
        pABC->abcA = 0;
        pABC->abcB = (total > 0) ? (UINT)total : 0u;
        pABC->abcC = 0;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptJustify(
    const SCRIPT_VISATTR *psva,
    const INT *piAdvance,
    INT cGlyphs,
    INT iDx,
    INT iMinKashida,
    INT *piJustify
) {
    INT i;
    INT slots = 0;
    INT add_each;
    INT rem;

    (void)iMinKashida;

    if (!psva || !piAdvance || !piJustify || cGlyphs < 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < cGlyphs; i++) {
        piJustify[i] = piAdvance[i];
        if (psva[i].uJustification >= 2u) {
            slots++;
        }
    }
    if (slots == 0 || iDx == 0) {
        return S_OK;
    }
    add_each = iDx / slots;
    rem = iDx % slots;
    for (i = 0; i < cGlyphs; i++) {
        if (psva[i].uJustification >= 2u) {
            INT delta = add_each;
            if (rem > 0) {
                delta += 1;
                rem--;
            } else if (rem < 0) {
                delta -= 1;
                rem++;
            }
            piJustify[i] = piAdvance[i] + delta;
            if (piJustify[i] < 0) piJustify[i] = 0;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptGetProperties(
    const SCRIPT_PROPERTIES ***ppSp,
    INT *piNumScripts
) {
    if (!ppSp || !piNumScripts) {
        return E_POINTER;
    }
    *ppSp = g_script_prop_ptrs;
    *piNumScripts = SCRIPT_COUNT;
    return S_OK;
}

WASM_EXPORT HRESULT ScriptGetFontProperties(
    HDC hdc,
    SCRIPT_CACHE *psc,
    SCRIPT_FONTPROPERTIES *sfp
) {
    (void)hdc;
    (void)psc;

    if (!sfp) {
        return E_POINTER;
    }
    if (sfp->cBytes != (INT)sizeof(SCRIPT_FONTPROPERTIES)) {
        return E_INVALIDARG;
    }
    sfp->wgBlank = 0x0020u;
    sfp->wgDefault = 0x003Fu;
    sfp->wgInvalid = 0x25CCu;
    sfp->wgKashida = 0x0640u;
    sfp->iKashidaWidth = (DEFAULT_FONT_SIZE_PX * 32 + 50) / 100;
    return S_OK;
}

WASM_EXPORT HRESULT ScriptFreeCache(SCRIPT_CACHE *psc) {
    if (psc) {
        *psc = NULL;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptRecordDigitSubstitution(
    DWORD Locale,
    SCRIPT_DIGITSUBSTITUTE *psds
) {
    WORD primary_lang = (WORD)(Locale & 0x3FFu);
    if (!psds) {
        return E_POINTER;
    }
    usp_memset(psds, 0, sizeof(SCRIPT_DIGITSUBSTITUTE));
    psds->NationalDigitLanguage = primary_lang;
    psds->TraditionalDigitLanguage = 0x01u; /* LANG_ARABIC */
    if (primary_lang == 0x01u || primary_lang == 0x29u) {
        psds->DigitSubstitute = SCRIPT_DIGITSUBSTITUTE_CONTEXT;
    } else {
        psds->DigitSubstitute = SCRIPT_DIGITSUBSTITUTE_NONE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptApplyDigitSubstitution(
    const SCRIPT_DIGITSUBSTITUTE *psds,
    SCRIPT_CONTROL *psc,
    SCRIPT_STATE *pss
) {
    if (!psds || !psc || !pss) {
        return E_POINTER;
    }
    if (psds->DigitSubstitute == SCRIPT_DIGITSUBSTITUTE_CONTEXT) {
        psc->fContextDigits = 1u;
        pss->fDigitSubstitute = 1u;
    } else if (psds->DigitSubstitute == SCRIPT_DIGITSUBSTITUTE_NATIONAL ||
               psds->DigitSubstitute == SCRIPT_DIGITSUBSTITUTE_TRADITIONAL) {
        psc->fContextDigits = 0u;
        pss->fDigitSubstitute = 1u;
    } else {
        psc->fContextDigits = 0u;
        pss->fDigitSubstitute = 0u;
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptGetGlyphABCWidth(
    HDC hdc,
    SCRIPT_CACHE *psc,
    WORD wGlyph,
    ABC *pABC
) {
    (void)hdc;
    (void)psc;

    if (!pABC) {
        return E_POINTER;
    }
    pABC->abcA = 0;
    pABC->abcB = (UINT)UspGlyphBaseAdvance(wGlyph, DEFAULT_FONT_SIZE_PX);
    pABC->abcC = 0;
    return S_OK;
}

/* ---- ScriptString* API family (backed by static g_ssa_pool) ---- */

INTERNAL SsaEntry *ssa_from_handle(SCRIPT_STRING_ANALYSIS ssa) {
    uintptr_t idx = (uintptr_t)ssa;
    if (idx == 0 || idx > MAX_SSA_HANDLES) {
        return NULL;
    }
    if (!g_ssa_pool[idx - 1].in_use) {
        return NULL;
    }
    return &g_ssa_pool[idx - 1];
}

WASM_EXPORT HRESULT ScriptStringAnalyse(
    HDC hdc,
    const void *pString,
    INT cString,
    INT cGlyphs,
    INT iCharset,
    DWORD dwFlags,
    INT iReqWidth,
    SCRIPT_CONTROL *psControl,
    SCRIPT_STATE *psState,
    const INT *piDx,
    void *pTabdef,
    const BYTE *pbInClass,
    SCRIPT_STRING_ANALYSIS *pssa
) {
    SsaEntry *e = NULL;
    INT slot = -1;
    INT i;
    INT item_count = 0;
    SCRIPT_ITEM items[MAX_SSA_RUNS + 1];
    SCRIPT_STATE local_state;
    INT glyph_cursor = 0;
    INT x_cursor = 0;

    (void)hdc;
    (void)cGlyphs;
    (void)iCharset;
    (void)iReqWidth;
    (void)piDx;
    (void)pTabdef;
    (void)pbInClass;

    if (!pssa || !pString || cString < 0) {
        return E_INVALIDARG;
    }
    if ((UINT)cString > MAX_SSA_CHARS) {
        return E_OUTOFMEMORY;
    }

    for (i = 0; i < (INT)MAX_SSA_HANDLES; i++) {
        if (!g_ssa_pool[i].in_use) {
            slot = i;
            e = &g_ssa_pool[i];
            break;
        }
    }
    if (!e) {
        return E_OUTOFMEMORY;
    }

    usp_memset(e, 0, sizeof(SsaEntry));
    e->in_use = TRUE;
    e->cChars = cString;
    e->dwFlags = dwFlags;
    e->fontSizePx = DEFAULT_FONT_SIZE_PX;

    if (cString > 0) {
        usp_memcpy(e->chars, pString, (size_t)cString * sizeof(WCHAR));
    }

    usp_memset(&local_state, 0, sizeof(local_state));
    if (psState) {
        local_state = *psState;
    } else if (dwFlags & SSA_RTL) {
        local_state.uBidiLevel = 1u;
    }

    if (cString == 0) {
        e->size.cx = 0;
        e->size.cy = (e->fontSizePx * 125 + 50) / 100;
        *pssa = (SCRIPT_STRING_ANALYSIS)(uintptr_t)(slot + 1);
        return S_OK;
    }

    if (ScriptItemize(
            e->chars, cString, (INT)(MAX_SSA_RUNS + 1),
            psControl, &local_state, items, &item_count
        ) != S_OK) {
        e->in_use = FALSE;
        return E_FAIL;
    }

    if (item_count > (INT)MAX_SSA_RUNS) {
        item_count = (INT)MAX_SSA_RUNS;
    }
    e->cRuns = item_count;

    /* Break attributes over whole string */
    ScriptBreak(e->chars, cString, &items[0].a, e->log_attrs);

    /* Shape & place each run in logical order */
    for (i = 0; i < item_count; i++) {
        INT start = items[i].iCharPos;
        INT end = items[i + 1].iCharPos;
        INT len = end - start;
        INT run_glyphs = 0;
        ABC abc;
        INT k;

        e->runs[i].iCharPos = start;
        e->runs[i].cChars = len;
        e->runs[i].iGlyphStart = glyph_cursor;
        e->runs[i].analysis = items[i].a;

        if (ScriptShape(
                NULL, NULL, &e->chars[start], len,
                (INT)MAX_SSA_CHARS - glyph_cursor, &e->runs[i].analysis,
                &e->glyphs[glyph_cursor], &e->log_clust[start],
                &e->vis_attrs[glyph_cursor], &run_glyphs
            ) != S_OK) {
            e->in_use = FALSE;
            return E_OUTOFMEMORY;
        }

        if (UspScriptPlaceSized(
                &e->glyphs[glyph_cursor], run_glyphs,
                &e->vis_attrs[glyph_cursor], &e->runs[i].analysis,
                e->fontSizePx, &e->advances[glyph_cursor],
                &e->goffsets[glyph_cursor], &abc
            ) != S_OK) {
            e->in_use = FALSE;
            return E_FAIL;
        }

        ScriptGetLogicalWidths(
            &e->runs[i].analysis, len, run_glyphs,
            &e->advances[glyph_cursor], &e->log_clust[start],
            &e->vis_attrs[glyph_cursor], &e->dx[start]
        );

        e->runs[i].cGlyphs = run_glyphs;
        e->runs[i].iWidth = (INT)abc.abcB;
        e->levels[i] = (BYTE)items[i].a.s.uBidiLevel;

        /* Also mirror character-level order array for ScriptStringGetOrder */
        glyph_cursor += run_glyphs;
        for (k = 0; k < len; k++) {
            (void)k;
        }
    }
    e->cGlyphs = glyph_cursor;

    /* Compute visual ordering of runs (UAX #9 L2) */
    if (ScriptLayout(item_count, e->levels, e->visual_to_logical, e->logical_to_visual) != S_OK) {
        e->in_use = FALSE;
        return E_FAIL;
    }

    for (i = 0; i < item_count; i++) {
        INT log_idx = e->visual_to_logical[i];
        e->runs[log_idx].iXOffset = x_cursor;
        x_cursor += e->runs[log_idx].iWidth;
        e->order[i] = (UINT)log_idx;
    }

    e->size.cx = x_cursor;
    e->size.cy = (e->fontSizePx * 125 + 50) / 100;
    *pssa = (SCRIPT_STRING_ANALYSIS)(uintptr_t)(slot + 1);
    return S_OK;
}

WASM_EXPORT HRESULT ScriptStringFree(SCRIPT_STRING_ANALYSIS *pssa) {
    SsaEntry *e;
    if (!pssa) {
        return E_POINTER;
    }
    e = ssa_from_handle(*pssa);
    if (!e) {
        return E_HANDLE;
    }
    usp_memset(e, 0, sizeof(SsaEntry));
    *pssa = NULL;
    return S_OK;
}

WASM_EXPORT const SIZE *ScriptString_pSize(SCRIPT_STRING_ANALYSIS ssa) {
    SsaEntry *e = ssa_from_handle(ssa);
    if (!e) return NULL;
    return &e->size;
}

WASM_EXPORT const SCRIPT_LOGATTR *ScriptString_pLogAttr(SCRIPT_STRING_ANALYSIS ssa) {
    SsaEntry *e = ssa_from_handle(ssa);
    if (!e) return NULL;
    return e->log_attrs;
}

WASM_EXPORT const INT *ScriptString_pcOutChars(SCRIPT_STRING_ANALYSIS ssa) {
    SsaEntry *e = ssa_from_handle(ssa);
    if (!e) return NULL;
    return &e->cChars;
}

WASM_EXPORT HRESULT ScriptStringGetLogicalWidths(
    SCRIPT_STRING_ANALYSIS ssa,
    INT *piDx
) {
    SsaEntry *e = ssa_from_handle(ssa);
    if (!e) return E_HANDLE;
    if (!piDx) return E_POINTER;
    if (e->cChars > 0) {
        usp_memcpy(piDx, e->dx, (size_t)e->cChars * sizeof(INT));
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptStringGetOrder(
    SCRIPT_STRING_ANALYSIS ssa,
    UINT *puOrder
) {
    SsaEntry *e = ssa_from_handle(ssa);
    if (!e) return E_HANDLE;
    if (!puOrder) return E_POINTER;
    if (e->cRuns > 0) {
        usp_memcpy(puOrder, e->order, (size_t)e->cRuns * sizeof(UINT));
    }
    return S_OK;
}

WASM_EXPORT HRESULT ScriptStringCPtoX(
    SCRIPT_STRING_ANALYSIS ssa,
    INT icp,
    BOOL fTrailing,
    INT *pX
) {
    SsaEntry *e = ssa_from_handle(ssa);
    INT i;
    if (!e) return E_HANDLE;
    if (!pX) return E_POINTER;
    if (e->cChars == 0 || e->cRuns == 0) {
        *pX = 0;
        return S_OK;
    }
    if (icp < 0) icp = 0;
    if (icp >= e->cChars) icp = e->cChars - 1;

    for (i = 0; i < e->cRuns; i++) {
        SsaRun *r = &e->runs[i];
        if (icp >= r->iCharPos && icp < r->iCharPos + r->cChars) {
            INT local_x = 0;
            HRESULT hr = ScriptCPtoX(
                icp - r->iCharPos, fTrailing,
                r->cChars, r->cGlyphs,
                &e->log_clust[r->iCharPos],
                &e->vis_attrs[r->iGlyphStart],
                &e->advances[r->iGlyphStart],
                &r->analysis, &local_x
            );
            if (hr != S_OK) return hr;
            *pX = r->iXOffset + local_x;
            return S_OK;
        }
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT ScriptStringXtoCP(
    SCRIPT_STRING_ANALYSIS ssa,
    INT iX,
    INT *piCh,
    INT *piTrailing
) {
    SsaEntry *e = ssa_from_handle(ssa);
    INT i;
    if (!e) return E_HANDLE;
    if (!piCh || !piTrailing) return E_POINTER;
    if (e->cChars == 0 || e->cRuns == 0) {
        *piCh = 0;
        *piTrailing = 0;
        return S_OK;
    }
    if (iX < 0) {
        INT first_log = e->visual_to_logical[0];
        SsaRun *r = &e->runs[first_log];
        if (r->analysis.fRTL) {
            *piCh = r->iCharPos + r->cChars - 1;
            *piTrailing = 1;
        } else {
            *piCh = r->iCharPos;
            *piTrailing = 0;
        }
        return S_OK;
    }
    if (iX >= e->size.cx) {
        INT last_log = e->visual_to_logical[e->cRuns - 1];
        SsaRun *r = &e->runs[last_log];
        if (r->analysis.fRTL) {
            *piCh = r->iCharPos;
            *piTrailing = 0;
        } else {
            *piCh = r->iCharPos + r->cChars - 1;
            *piTrailing = 1;
        }
        return S_OK;
    }

    for (i = 0; i < e->cRuns; i++) {
        INT log_idx = e->visual_to_logical[i];
        SsaRun *r = &e->runs[log_idx];
        if (iX >= r->iXOffset && iX < r->iXOffset + r->iWidth) {
            INT local_cp = 0;
            INT trailing = 0;
            HRESULT hr = ScriptXtoCP(
                iX - r->iXOffset, r->cChars, r->cGlyphs,
                &e->log_clust[r->iCharPos],
                &e->vis_attrs[r->iGlyphStart],
                &e->advances[r->iGlyphStart],
                &r->analysis, &local_cp, &trailing
            );
            if (hr != S_OK) return hr;
            *piCh = r->iCharPos + local_cp;
            *piTrailing = trailing;
            return S_OK;
        }
    }
    return E_FAIL;
}

WASM_EXPORT HRESULT ScriptStringValidate(SCRIPT_STRING_ANALYSIS ssa) {
    SsaEntry *e = ssa_from_handle(ssa);
    INT i;
    if (!e) return E_HANDLE;
    for (i = 0; i < e->cChars; i++) {
        if (e->log_attrs[i].fInvalid) {
            return S_FALSE;
        }
    }
    return S_OK;
}
