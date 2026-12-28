/*
 * Windows XP SP1 Language Pack (lpk.dll) freestanding C->WASM module.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - windows/core/cslpk/lpk/lpk.h        (BIDI/THAI/INDIAN shaping engine IDs)
 *   - windows/core/cslpk/lpk/lpk_gdi.cxx  (InternalTextOut, ETO_*, GCPgenerateClass)
 *   - windows/core/cslpk/lpk/lpk_user.cxx (LpkInternalPSMTextOut, DT_* prefix flags)
 *   - windows/core/cslpk/lpk/lpk_edit.c   (Unicode bidi control characters)
 *   - windows/core/cslpk/lpk/lpk_usp.cxx  (LpkStringAnalyse flags)
 *   - public/sdk/inc/wingdi.h             (ETO_*, GCPCLASS_*)
 *   - public/sdk/inc/usp10.h              (SIC_*, SCRIPT_DIGITSUBSTITUTE_*)
 *
 * Freestanding rules:
 *   - No libc, no memcpy/memset imports, no 64-bit multiplies (__multi3).
 *   - Exported integer params use uint32_t/uint8_t to avoid wasm32 signext i8.
 *   - Large scratch buffers are static (64 KiB wasm32 stack limit).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Shaping engine IDs from windows/core/cslpk/lpk/lpk.h */
#define BIDI_SHAPING_ENGINE_DLL    (1u << 0)
#define THAI_SHAPING_ENGINE_DLL    (1u << 1)
#define INDIAN_SHAPING_ENGINE_DLL  (1u << 4)

/* ExtTextOut flags from public/sdk/inc/wingdi.h */
#define ETO_OPAQUE                 0x0002u
#define ETO_CLIPPED                0x0004u
#define ETO_GLYPH_INDEX            0x0010u
#define ETO_RTLREADING             0x0080u
#define ETO_NUMERICSLOCAL          0x0400u
#define ETO_NUMERICSLATIN          0x0800u
#define ETO_IGNORELANGUAGE         0x1000u
#define ETO_PDY                    0x2000u

#define ETO_KNOWN_MASK ( \
    ETO_OPAQUE | ETO_CLIPPED | ETO_GLYPH_INDEX | ETO_RTLREADING | \
    ETO_NUMERICSLOCAL | ETO_NUMERICSLATIN | ETO_IGNORELANGUAGE | ETO_PDY )

/* GCP legacy classification values from public/sdk/inc/wingdi.h */
#define GCPCLASS_LATIN                  1u
#define GCPCLASS_HEBREW                 2u
#define GCPCLASS_ARABIC                 2u
#define GCPCLASS_NEUTRAL                3u
#define GCPCLASS_LOCALNUMBER            4u
#define GCPCLASS_LATINNUMBER            5u
#define GCPCLASS_LATINNUMERICTERMINATOR 6u
#define GCPCLASS_LATINNUMERICSEPARATOR  7u
#define GCPCLASS_NUMERICSEPARATOR       8u

/* ScriptIsComplex flags from public/sdk/inc/usp10.h */
#define SIC_COMPLEX                     1u
#define SIC_ASCIIDIGIT                  2u
#define SIC_NEUTRAL                     4u

/* Digit substitution modes from public/sdk/inc/usp10.h */
#define SCRIPT_DIGITSUBSTITUTE_CONTEXT      0u
#define SCRIPT_DIGITSUBSTITUTE_NONE         1u
#define SCRIPT_DIGITSUBSTITUTE_NATIONAL     2u
#define SCRIPT_DIGITSUBSTITUTE_TRADITIONAL  3u

/* DrawText prefix flags used in LpkInternalPSMTextOut (lpk_user.cxx) */
#define DT_NOPREFIX                     0x00000800u
#define DT_HIDEPREFIX                   0x00100000u
#define DT_PREFIXONLY                   0x00200000u

/* Unicode control characters from windows/core/cslpk/lpk/lpk_edit.c */
#define U_TAB                           0x0009u
#define U_LF                            0x000Au
#define U_CR                            0x000Du
#define U_FS                            0x001Cu
#define U_GS                            0x001Du
#define U_RS                            0x001Eu
#define U_US                            0x001Fu
#define U_ZWNJ                          0x200Cu
#define U_ZWJ                           0x200Du
#define U_LRM                           0x200Eu
#define U_RLM                           0x200Fu
#define U_LRE                           0x202Au
#define U_RLE                           0x202Bu
#define U_PDF                           0x202Cu
#define U_LRO                           0x202Du
#define U_RLO                           0x202Eu
#define U_ISS                           0x206Au
#define U_ASS                           0x206Bu
#define U_IAFS                          0x206Cu
#define U_AAFS                          0x206Du
#define U_NADS                          0x206Eu
#define U_NODS                          0x206Fu

/* Script range classification codes */
#define LPK_SCRIPT_BASIC_LATIN          0u
#define LPK_SCRIPT_LATIN_EXT            1u
#define LPK_SCRIPT_GREEK                2u
#define LPK_SCRIPT_CYRILLIC             3u
#define LPK_SCRIPT_HEBREW               4u
#define LPK_SCRIPT_ARABIC               5u
#define LPK_SCRIPT_DEVANAGARI           6u
#define LPK_SCRIPT_THAI                 7u
#define LPK_SCRIPT_HANGUL               8u
#define LPK_SCRIPT_CJK                  9u
#define LPK_SCRIPT_SURROGATE            10u
#define LPK_SCRIPT_OTHER                11u

/* Bidi direction / character classes */
#define LPK_BIDI_L                      0u /* Strong left-to-right */
#define LPK_BIDI_R                      1u /* Strong right-to-left */
#define LPK_BIDI_EN                     2u /* European digits */
#define LPK_BIDI_AN                     3u /* Arabic-Indic / local digits */
#define LPK_BIDI_WS                     4u /* Whitespace */
#define LPK_BIDI_ON                     5u /* Other neutral / weak punctuation */

#define LPK_NO_UNDERLINE                0xFFFFFFFFu

/* Static scratch buffer for JS/WASM UTF-16 string operations (4 KiB). */
#define LPK_SCRATCH_CAP                 2048u
static uint16_t g_scratch_in[LPK_SCRATCH_CAP];
static uint16_t g_scratch_out[LPK_SCRATCH_CAP];

static uint32_t g_mnemonic_display_len = 0u;
static uint32_t g_mnemonic_underline_idx = LPK_NO_UNDERLINE;
static uint32_t g_mnemonic_underline_char = 0u;

/* Static export accessors for linear-memory scratch buffers. */
WASM_EXPORT uint32_t lpk_get_scratch_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_in;
}

WASM_EXPORT uint32_t lpk_get_scratch_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_out;
}

WASM_EXPORT uint32_t lpk_get_scratch_cap(void) {
    return LPK_SCRATCH_CAP;
}

/* ---------- UTF-16 surrogate helpers ---------- */

static uint32_t is_high_surrogate(uint32_t ch) {
    return (ch >= 0xD800u && ch <= 0xDBFFu) ? 1u : 0u;
}

static uint32_t is_low_surrogate(uint32_t ch) {
    return (ch >= 0xDC00u && ch <= 0xDFFFu) ? 1u : 0u;
}

static uint32_t decode_surrogate_pair(uint32_t hi, uint32_t lo) {
    return 0x10000u + (((hi - 0xD800u) << 10) | (lo - 0xDC00u));
}

/* ---------- 1. Script / Unicode range classifier & complex detection ---------- */

WASM_EXPORT uint32_t lpk_classify_script(uint32_t cp) {
    if (cp <= 0x007Fu) {
        return LPK_SCRIPT_BASIC_LATIN;
    }
    if ((cp >= 0x0080u && cp <= 0x024Fu) ||
        (cp >= 0x1E00u && cp <= 0x1EFFu) ||
        (cp >= 0x2C60u && cp <= 0x2C7Fu)) {
        return LPK_SCRIPT_LATIN_EXT;
    }
    if ((cp >= 0x0370u && cp <= 0x03FFu) ||
        (cp >= 0x1F00u && cp <= 0x1FFFu)) {
        return LPK_SCRIPT_GREEK;
    }
    if ((cp >= 0x0400u && cp <= 0x052Fu) ||
        (cp >= 0x2DE0u && cp <= 0x2DFFu)) {
        return LPK_SCRIPT_CYRILLIC;
    }
    if ((cp >= 0x0590u && cp <= 0x05FFu) ||
        (cp >= 0xFB1Du && cp <= 0xFB4Fu)) {
        return LPK_SCRIPT_HEBREW;
    }
    if ((cp >= 0x0600u && cp <= 0x06FFu) ||
        (cp >= 0x0750u && cp <= 0x077Fu) ||
        (cp >= 0xFB50u && cp <= 0xFDFFu) ||
        (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        return LPK_SCRIPT_ARABIC;
    }
    if ((cp >= 0x0900u && cp <= 0x097Fu) ||
        (cp >= 0xA8E0u && cp <= 0xA8FFu)) {
        return LPK_SCRIPT_DEVANAGARI;
    }
    if (cp >= 0x0E00u && cp <= 0x0E7Fu) {
        return LPK_SCRIPT_THAI;
    }
    if ((cp >= 0x1100u && cp <= 0x11FFu) ||
        (cp >= 0x3130u && cp <= 0x318Fu) ||
        (cp >= 0xAC00u && cp <= 0xD7AFu)) {
        return LPK_SCRIPT_HANGUL;
    }
    if ((cp >= 0x2E80u && cp <= 0x2EFFu) ||
        (cp >= 0x3000u && cp <= 0x30FFu) ||
        (cp >= 0x3400u && cp <= 0x4DBFu) ||
        (cp >= 0x4E00u && cp <= 0x9FFFu) ||
        (cp >= 0xF900u && cp <= 0xFAFFu)) {
        return LPK_SCRIPT_CJK;
    }
    if (cp >= 0xD800u && cp <= 0xDFFFu) {
        return LPK_SCRIPT_SURROGATE;
    }
    return LPK_SCRIPT_OTHER;
}

/* Map complex scripts to the shaping engine bitmask in lpk.h. */
WASM_EXPORT uint32_t lpk_shaping_engine_mask(uint32_t cp) {
    uint32_t script = lpk_classify_script(cp);
    if (script == LPK_SCRIPT_HEBREW || script == LPK_SCRIPT_ARABIC) {
        return BIDI_SHAPING_ENGINE_DLL;
    }
    if (script == LPK_SCRIPT_THAI) {
        return THAI_SHAPING_ENGINE_DLL;
    }
    if (script == LPK_SCRIPT_DEVANAGARI) {
        return INDIAN_SHAPING_ENGINE_DLL;
    }
    return 0u;
}

WASM_EXPORT uint32_t lpk_is_bidi_control(uint32_t cp) {
    if (cp == U_ZWNJ || cp == U_ZWJ || cp == U_LRM || cp == U_RLM) {
        return 1u;
    }
    if (cp >= U_LRE && cp <= U_RLO) {
        return 1u;
    }
    if (cp >= U_ISS && cp <= U_NODS) {
        return 1u;
    }
    return 0u;
}

/* ---------- 2. Bidi character classifier & paragraph direction ---------- */

WASM_EXPORT uint32_t lpk_bidi_class(uint32_t cp) {
    /* Explicit directional marks and overrides from lpk_edit.c */
    if (cp == U_LRM || cp == U_LRE || cp == U_LRO) {
        return LPK_BIDI_L;
    }
    if (cp == U_RLM || cp == U_RLE || cp == U_RLO) {
        return LPK_BIDI_R;
    }
    if (cp == U_PDF || cp == U_ZWNJ || cp == U_ZWJ) {
        return LPK_BIDI_ON;
    }

    /* Whitespace (ASCII + common Unicode spaces) */
    if (cp == 0x0020u || cp == U_TAB || cp == U_LF || cp == U_CR ||
        cp == 0x000Bu || cp == 0x000Cu || cp == 0x0085u || cp == 0x00A0u ||
        cp == 0x1680u || (cp >= 0x2000u && cp <= 0x200Au) ||
        cp == 0x2028u || cp == 0x2029u || cp == 0x202Fu ||
        cp == 0x205Fu || cp == 0x3000u) {
        return LPK_BIDI_WS;
    }

    /* European digits */
    if (cp >= 0x0030u && cp <= 0x0039u) {
        return LPK_BIDI_EN;
    }

    /* Arabic-Indic and Extended Arabic-Indic digits */
    if ((cp >= 0x0660u && cp <= 0x0669u) ||
        (cp >= 0x06F0u && cp <= 0x06F9u)) {
        return LPK_BIDI_AN;
    }

    /* Strong RTL scripts: Hebrew, Arabic, Syriac, Thaana, Presentation Forms */
    if ((cp >= 0x0590u && cp <= 0x05FFu) ||
        (cp >= 0x0600u && cp <= 0x074Fu) ||
        (cp >= 0x0750u && cp <= 0x07BFu) ||
        (cp >= 0xFB1Du && cp <= 0xFDFFu) ||
        (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        /* Arabic punctuation/combining marks treated as neutral when needed */
        if (cp == 0x060Cu || cp == 0x061Bu || cp == 0x061Fu ||
            cp == 0x066Au || cp == 0x066Bu || cp == 0x066Cu ||
            cp == 0xFEFFu) {
            return LPK_BIDI_ON;
        }
        return LPK_BIDI_R;
    }

    /* Strong LTR ASCII letters */
    if ((cp >= 0x0041u && cp <= 0x005Au) ||
        (cp >= 0x0061u && cp <= 0x007Au)) {
        return LPK_BIDI_L;
    }

    /* Other strong LTR scripts in BMP */
    uint32_t script = lpk_classify_script(cp);
    if (script == LPK_SCRIPT_LATIN_EXT ||
        script == LPK_SCRIPT_GREEK ||
        script == LPK_SCRIPT_CYRILLIC ||
        script == LPK_SCRIPT_DEVANAGARI ||
        script == LPK_SCRIPT_THAI ||
        script == LPK_SCRIPT_HANGUL ||
        script == LPK_SCRIPT_CJK) {
        if (cp >= 0x3000u && cp <= 0x303Fu) {
            return LPK_BIDI_ON;
        }
        return LPK_BIDI_L;
    }

    /* Weak / neutral punctuation, symbols, and format controls */
    return LPK_BIDI_ON;
}

/* Legacy GetCharacterPlacement class mapping (matches wingdi.h GCPCLASS_*). */
WASM_EXPORT uint32_t lpk_gcp_class(uint32_t cp) {
    uint32_t bc = lpk_bidi_class(cp);
    if (bc == LPK_BIDI_L) {
        return GCPCLASS_LATIN;
    }
    if (bc == LPK_BIDI_R) {
        return GCPCLASS_ARABIC; /* Same value (2) as GCPCLASS_HEBREW */
    }
    if (bc == LPK_BIDI_EN) {
        return GCPCLASS_LATINNUMBER;
    }
    if (bc == LPK_BIDI_AN) {
        return GCPCLASS_LOCALNUMBER;
    }
    if (cp == 0x0023u || cp == 0x0024u || cp == 0x0025u || cp == 0x20ACu) {
        return GCPCLASS_LATINNUMERICTERMINATOR;
    }
    if (cp == 0x002Cu || cp == 0x002Eu || cp == 0x002Fu) {
        return GCPCLASS_LATINNUMERICSEPARATOR;
    }
    if (cp == 0x066Bu || cp == 0x066Cu) {
        return GCPCLASS_NUMERICSEPARATOR;
    }
    return GCPCLASS_NEUTRAL;
}

WASM_EXPORT uint32_t lpk_is_combining_mark(uint32_t cp) {
    if (cp >= 0x0300u && cp <= 0x036Fu) {
        return 1u;
    }
    if ((cp >= 0x0591u && cp <= 0x05BDu) || cp == 0x05BFu ||
        cp == 0x05C1u || cp == 0x05C2u || cp == 0x05C4u ||
        cp == 0x05C5u || cp == 0x05C7u) {
        return 1u;
    }
    if ((cp >= 0x064Bu && cp <= 0x0655u) || cp == 0x0670u) {
        return 1u;
    }
    if ((cp >= 0x0901u && cp <= 0x0903u) || cp == 0x093Cu ||
        (cp >= 0x093Eu && cp <= 0x094Du) || (cp >= 0x0951u && cp <= 0x0954u) ||
        (cp >= 0x0962u && cp <= 0x0963u)) {
        return 1u;
    }
    if (cp == 0x0E31u || (cp >= 0x0E34u && cp <= 0x0E3Au) ||
        (cp >= 0x0E47u && cp <= 0x0E4Eu)) {
        return 1u;
    }
    if ((cp >= 0x20D0u && cp <= 0x20FFu) ||
        (cp >= 0xFE00u && cp <= 0xFE0Fu) ||
        (cp >= 0xFE20u && cp <= 0xFE2Fu)) {
        return 1u;
    }
    return 0u;
}

/* Decide whether a single codepoint forces the Uniscribe path under SIC_* flags. */
WASM_EXPORT uint32_t lpk_is_complex_char(uint32_t cp, uint32_t sic_flags) {
    if (sic_flags & SIC_COMPLEX) {
        uint32_t script = lpk_classify_script(cp);
        if (script == LPK_SCRIPT_HEBREW ||
            script == LPK_SCRIPT_ARABIC ||
            script == LPK_SCRIPT_DEVANAGARI ||
            script == LPK_SCRIPT_THAI ||
            script == LPK_SCRIPT_SURROGATE) {
            return 1u;
        }
        if (lpk_is_bidi_control(cp) || lpk_is_combining_mark(cp)) {
            return 1u;
        }
    }
    if (sic_flags & SIC_ASCIIDIGIT) {
        if (cp >= 0x0030u && cp <= 0x0039u) {
            return 1u;
        }
    }
    if (sic_flags & SIC_NEUTRAL) {
        uint32_t bc = lpk_bidi_class(cp);
        if (bc == LPK_BIDI_WS || bc == LPK_BIDI_ON) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t lpk_string_is_complex(const uint16_t *str, uint32_t count, uint32_t sic_flags) {
    uint32_t i = 0u;
    if (!str || count == 0u) {
        return 0u;
    }
    while (i < count) {
        uint32_t cp = (uint32_t)str[i];
        if (is_high_surrogate(cp) && (i + 1u) < count && is_low_surrogate((uint32_t)str[i + 1u])) {
            return (sic_flags & SIC_COMPLEX) ? 1u : 0u;
        }
        if (lpk_is_complex_char(cp, sic_flags)) {
            return 1u;
        }
        i++;
    }
    return 0u;
}

/* First-strong paragraph direction resolver: 0 = LTR, 1 = RTL. */
WASM_EXPORT uint32_t lpk_detect_paragraph_dir(const uint16_t *str, uint32_t count, uint32_t default_rtl) {
    uint32_t i = 0u;
    uint32_t fallback = default_rtl ? 1u : 0u;
    if (!str || count == 0u) {
        return fallback;
    }
    while (i < count) {
        uint32_t cp = (uint32_t)str[i];
        if (is_high_surrogate(cp) && (i + 1u) < count && is_low_surrogate((uint32_t)str[i + 1u])) {
            cp = decode_surrogate_pair(cp, (uint32_t)str[i + 1u]);
            i += 2u;
        } else {
            i++;
        }
        uint32_t bc = lpk_bidi_class(cp);
        if (bc == LPK_BIDI_L) {
            return 0u;
        }
        if (bc == LPK_BIDI_R) {
            return 1u;
        }
    }
    return fallback;
}

/* ---------- 3. Accelerator / mnemonic (&) prefix stripping ---------- */

WASM_EXPORT uint32_t lpk_mnemonic_get_display_len(void) {
    return g_mnemonic_display_len;
}

WASM_EXPORT uint32_t lpk_mnemonic_get_underline_index(void) {
    return g_mnemonic_underline_idx;
}

WASM_EXPORT uint32_t lpk_mnemonic_get_underline_char(void) {
    return g_mnemonic_underline_char;
}

/*
 * Strip Win32 '&' mnemonics matching LpkInternalPSMTextOut behavior in lpk_user.cxx.
 *   - DT_NOPREFIX: leave string untouched, no underline.
 *   - DT_HIDEPREFIX: strip '&' (unescaping '&&' -> '&'), report no underline.
 *   - DT_PREFIXONLY: record underline index/char for the first underlined char,
 *     output only that character if dst is provided.
 *   - default: strip '&', unescape '&&' -> '&', record index of the char after the last single '&'.
 */
WASM_EXPORT uint32_t lpk_strip_mnemonic(
    const uint16_t *src,
    uint32_t src_len,
    uint32_t dt_flags,
    uint16_t *dst,
    uint32_t dst_cap)
{
    uint32_t i = 0u;
    uint32_t out_len = 0u;
    uint32_t ul_idx = LPK_NO_UNDERLINE;
    uint32_t ul_char = 0u;

    g_mnemonic_display_len = 0u;
    g_mnemonic_underline_idx = LPK_NO_UNDERLINE;
    g_mnemonic_underline_char = 0u;

    if (!src || src_len == 0u) {
        return 0u;
    }

    if (dt_flags & DT_NOPREFIX) {
        for (i = 0u; i < src_len; i++) {
            if (dst && out_len < dst_cap) {
                dst[out_len] = src[i];
            }
            out_len++;
        }
        g_mnemonic_display_len = out_len;
        return out_len;
    }

    while (i < src_len) {
        uint16_t ch = src[i];
        if (ch == (uint16_t)'&' && (i + 1u) < src_len) {
            uint16_t next = src[i + 1u];
            if (next == (uint16_t)'&') {
                /* Escaped literal ampersand */
                if (!(dt_flags & DT_PREFIXONLY)) {
                    if (dst && out_len < dst_cap) {
                        dst[out_len] = (uint16_t)'&';
                    }
                    out_len++;
                }
                i += 2u;
                continue;
            }
            /* Single prefix before next character */
            if (!(dt_flags & DT_HIDEPREFIX)) {
                ul_idx = (dt_flags & DT_PREFIXONLY) ? 0u : out_len;
                ul_char = (uint32_t)next;
            }
            if (dt_flags & DT_PREFIXONLY) {
                if (dst && dst_cap > 0u) {
                    dst[0] = next;
                }
                out_len = 1u;
                i += 2u;
                continue;
            }
            if (dst && out_len < dst_cap) {
                dst[out_len] = next;
            }
            out_len++;
            i += 2u;
            continue;
        }
        if (ch == (uint16_t)'&') {
            /* Trailing lone '&' is dropped in Win32 prefix handling */
            i++;
            continue;
        }
        if (!(dt_flags & DT_PREFIXONLY)) {
            if (dst && out_len < dst_cap) {
                dst[out_len] = ch;
            }
            out_len++;
        }
        i++;
    }

    if (dt_flags & DT_HIDEPREFIX) {
        ul_idx = LPK_NO_UNDERLINE;
        ul_char = 0u;
    }

    g_mnemonic_display_len = out_len;
    g_mnemonic_underline_idx = ul_idx;
    g_mnemonic_underline_char = ul_char;
    return out_len;
}

/* ---------- 4. UTF-16 caret / character cluster boundary stepper ---------- */

static uint32_t is_cluster_extender(uint32_t cp) {
    if (lpk_is_combining_mark(cp)) {
        return 1u;
    }
    if (cp == U_ZWNJ || cp == U_ZWJ) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t lpk_next_cluster(const uint16_t *str, uint32_t len, uint32_t pos) {
    if (!str || len == 0u || pos >= len) {
        return len;
    }

    uint32_t c0 = (uint32_t)str[pos];
    /* Keep CRLF together as a single line-break cluster */
    if (c0 == U_CR && (pos + 1u) < len && (uint32_t)str[pos + 1u] == U_LF) {
        return pos + 2u;
    }

    uint32_t cur = pos + 1u;
    if (is_high_surrogate(c0) && cur < len && is_low_surrogate((uint32_t)str[cur])) {
        cur++;
    }

    /* Skip trailing combining marks / ZWJ / ZWNJ attached to the base character */
    while (cur < len) {
        uint32_t ch = (uint32_t)str[cur];
        if (is_high_surrogate(ch) && (cur + 1u) < len && is_low_surrogate((uint32_t)str[cur + 1u])) {
            break;
        }
        if (!is_cluster_extender(ch)) {
            break;
        }
        cur++;
    }
    return cur;
}

WASM_EXPORT uint32_t lpk_prev_cluster(const uint16_t *str, uint32_t len, uint32_t pos) {
    if (!str || len == 0u || pos == 0u) {
        return 0u;
    }
    if (pos > len) {
        pos = len;
    }

    uint32_t cur = pos;
    /* CRLF pair: stepping back from after LF lands before CR */
    if (cur >= 2u && (uint32_t)str[cur - 1u] == U_LF && (uint32_t)str[cur - 2u] == U_CR) {
        return cur - 2u;
    }

    /* Walk back over combining marks / ZWJ / ZWNJ */
    while (cur > 0u && is_cluster_extender((uint32_t)str[cur - 1u])) {
        cur--;
    }

    if (cur == 0u) {
        return 0u;
    }

    /* Step back over the base code unit or surrogate pair */
    cur--;
    if (cur > 0u && is_low_surrogate((uint32_t)str[cur]) && is_high_surrogate((uint32_t)str[cur - 1u])) {
        cur--;
    }
    return cur;
}

WASM_EXPORT uint32_t lpk_is_cluster_boundary(const uint16_t *str, uint32_t len, uint32_t pos) {
    if (!str) {
        return 0u;
    }
    if (pos == 0u || pos == len) {
        return 1u;
    }
    if (pos > len) {
        return 0u;
    }
    uint32_t prev = (uint32_t)str[pos - 1u];
    uint32_t cur = (uint32_t)str[pos];
    /* Inside CRLF */
    if (prev == U_CR && cur == U_LF) {
        return 0u;
    }
    /* Inside surrogate pair */
    if (is_high_surrogate(prev) && is_low_surrogate(cur)) {
        return 0u;
    }
    /* Before combining mark / joiner */
    if (is_cluster_extender(cur)) {
        return 0u;
    }
    return 1u;
}

/* ---------- 5. GCP_RESULTS / ExtTextOut ETO_* flags validator ---------- */

WASM_EXPORT uint32_t lpk_validate_eto_flags(uint32_t flags) {
    return flags & ETO_KNOWN_MASK;
}

WASM_EXPORT uint32_t lpk_eto_has_flag(uint32_t flags, uint32_t mask) {
    uint32_t valid = flags & ETO_KNOWN_MASK;
    return ((mask != 0u) && ((valid & mask) == mask)) ? 1u : 0u;
}

/*
 * Exact NT 5.1 InternalTextOut (lpk_gdi.cxx) digit substitution resolution.
 * Returns 0xFFFFFFFFu (-1) to indicate "use locale default".
 */
WASM_EXPORT uint32_t lpk_eto_digit_substitute(uint32_t flags) {
    uint32_t both = ETO_NUMERICSLOCAL | ETO_NUMERICSLATIN;
    if ((flags & both) == both) {
        return SCRIPT_DIGITSUBSTITUTE_CONTEXT;
    }
    if (flags & ETO_NUMERICSLOCAL) {
        return SCRIPT_DIGITSUBSTITUTE_TRADITIONAL;
    }
    if (flags & ETO_NUMERICSLATIN) {
        return SCRIPT_DIGITSUBSTITUTE_NONE;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t lpk_eto_strip_numerics(uint32_t flags) {
    return (flags & ETO_KNOWN_MASK) & ~(ETO_NUMERICSLOCAL | ETO_NUMERICSLATIN);
}

/*
 * Decide whether LpkExtTextOut must route through Uniscribe shaping.
 * Matches InternalTextOut in windows/core/cslpk/lpk/lpk_gdi.cxx.
 */
WASM_EXPORT uint32_t lpk_eto_needs_lpk(uint32_t flags, uint32_t ta_rtl, uint32_t is_complex) {
    if (flags & ETO_PDY) {
        return 0u;
    }
    if (flags & ETO_IGNORELANGUAGE) {
        return 0u;
    }
    if (flags & ETO_GLYPH_INDEX) {
        return 0u;
    }
    if (flags & (ETO_RTLREADING | ETO_NUMERICSLOCAL | ETO_NUMERICSLATIN)) {
        return 1u;
    }
    if (ta_rtl) {
        return 1u;
    }
    return is_complex ? 1u : 0u;
}
