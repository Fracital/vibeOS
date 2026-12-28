/*
 * Modern Windows normaliz.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Normaliz SDK contracts:
 *       winnls.h   (NORM_FORM: NormalizationOther/C/D/KC/KD,
 *                   IDN_ALLOW_UNASSIGNED, IDN_USE_STD3_ASCII_RULES,
 *                   IDN_EMAIL_ADDRESS, IDN_RAW_PUNYCODE,
 *                   IdnToAscii, IdnToUnicode, IdnToNameprepUnicode,
 *                   NormalizeString, IsNormalizedString)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_NAME,
 *                   ERROR_INVALID_FLAGS, ERROR_NO_UNICODE_TRANSLATION,
 *                   ERROR_ILLEGAL_CHARACTER)
 *   - IETF RFC 3492: Punycode: A Bootstring encoding of Unicode for IDNA
 *       (BASE=36, TMIN=1, TMAX=26, SKEW=38, DAMP=700, INITIAL_BIAS=72,
 *        INITIAL_N=128, DELIMITER='-', adapt(), overflow-safe encode/decode)
 *   - IETF RFC 5890-5891 (IDNA2008) and UTS #46 label rules:
 *       63-octet label limit, 253-octet total domain limit (254 with trailing
 *       root dot), hyphen placement rules, leading combining mark rejection,
 *       STD3 ASCII rule filtering, ACE prefix "xn--", Unicode dot separators.
 *   - Unicode Standard Annex #15 (UAX #15) core combining class (CCC) and
 *       ASCII / Latin-1 / Latin Extended-A canonical decomposition and
 *       composition tables for NFC/NFD/NFKC/NFKD checking and normalization.
 *
 * Zero imports, static pools, no malloc, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#define NORM_TRUE  1
#define NORM_FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS                0u
#define ERROR_INVALID_PARAMETER      87u
#define ERROR_INSUFFICIENT_BUFFER    122u
#define ERROR_INVALID_NAME           123u
#define ERROR_ILLEGAL_CHARACTER      582u
#define ERROR_INVALID_FLAGS          1004u
#define ERROR_NO_UNICODE_TRANSLATION 1113u

/* ---- Normalization forms (winnls.h) ---- */

#define NormalizationOther 0
#define NormalizationC     1
#define NormalizationD     2
#define NormalizationKC    5
#define NormalizationKD    6

/* ---- IDN flags (winnls.h) ---- */

#define IDN_ALLOW_UNASSIGNED     0x01u
#define IDN_USE_STD3_ASCII_RULES 0x02u
#define IDN_EMAIL_ADDRESS        0x04u
#define IDN_RAW_PUNYCODE         0x08u
#define IDN_KNOWN_FLAGS_MASK     0x0Fu

/* ---- RFC 3492 Punycode parameters ---- */

#define PC_BASE         36u
#define PC_TMIN         1u
#define PC_TMAX         26u
#define PC_SKEW         38u
#define PC_DAMP         700u
#define PC_INITIAL_BIAS 72u
#define PC_INITIAL_N    128u
#define PC_DELIMITER    ((uint32_t)'-')
#define PC_MAXINT       0xFFFFFFFFu
#define PC_MAX_UNICODE  0x10FFFFu

/* ---- RFC 5890 / 5891 / UTS #46 domain limits ---- */

#define IDN_MAX_LABEL_OCTETS  63u
#define IDN_MAX_DOMAIN_OCTETS 253u

/* ---- Static pools (no heap / zero imports) ---- */

#define NORM_SCRATCH_BYTES   16384u
#define NORM_MAX_U32_UNITS   1024u
#define NORM_MAX_UTF16_UNITS 1024u
#define NORM_MAX_ASCII_BYTES 1024u

static DWORD    g_last_error = ERROR_SUCCESS;
static BYTE     g_scratch[NORM_SCRATCH_BYTES];
static uint32_t g_work_u32_a[NORM_MAX_U32_UNITS];
static uint32_t g_work_u32_b[NORM_MAX_U32_UNITS];
static uint32_t g_work_u32_c[NORM_MAX_U32_UNITS];
static BYTE     g_work_ascii[NORM_MAX_ASCII_BYTES];
static BYTE     g_work_pc_ascii[NORM_MAX_ASCII_BYTES];

/* ---- Internal helpers ---- */

INTERNAL uint32_t norm_str_len_w(const WCHAR *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != 0 && n < NORM_MAX_UTF16_UNITS) n++;
    return n;
}

INTERNAL uint32_t norm_str_len_a(const BYTE *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != 0 && n < NORM_MAX_ASCII_BYTES) n++;
    return n;
}

INTERNAL uint32_t ascii_to_lower_u32(uint32_t cp) {
    if (cp >= (uint32_t)'A' && cp <= (uint32_t)'Z') {
        return cp + 32u;
    }
    return cp;
}

INTERNAL BOOL is_ascii_alpha(uint32_t cp) {
    return (cp >= (uint32_t)'A' && cp <= (uint32_t)'Z') ||
           (cp >= (uint32_t)'a' && cp <= (uint32_t)'z');
}

INTERNAL BOOL is_ascii_digit(uint32_t cp) {
    return (cp >= (uint32_t)'0' && cp <= (uint32_t)'9');
}

INTERNAL BOOL is_ascii_alnum(uint32_t cp) {
    return is_ascii_alpha(cp) || is_ascii_digit(cp);
}

INTERNAL BOOL is_dot_separator(uint32_t cp) {
    return cp == 0x002Eu || cp == 0x3002u || cp == 0xFF0Eu || cp == 0xFF61u;
}

INTERNAL BOOL is_surrogate(uint32_t cp) {
    return cp >= 0xD800u && cp <= 0xDFFFu;
}

INTERNAL BOOL is_noncharacter(uint32_t cp) {
    if (cp >= 0xFDD0u && cp <= 0xFDEFu) return NORM_TRUE;
    if ((cp & 0xFFFEu) == 0xFFFEu && cp <= PC_MAX_UNICODE) return NORM_TRUE;
    return NORM_FALSE;
}

INTERNAL BOOL is_valid_scalar(uint32_t cp) {
    return cp <= PC_MAX_UNICODE && !is_surrogate(cp);
}

/* ---- UTF-16 / UTF-8 / UTF-32 conversion ---- */

INTERNAL BOOL utf16_to_u32(const WCHAR *src, uint32_t src_len,
                           uint32_t *dst, uint32_t dst_cap,
                           uint32_t *out_len) {
    uint32_t i = 0;
    uint32_t o = 0;
    while (i < src_len) {
        uint32_t w1 = (uint32_t)src[i++];
        uint32_t cp = w1;
        if (w1 >= 0xD800u && w1 <= 0xDBFFu) {
            if (i >= src_len) return NORM_FALSE;
            uint32_t w2 = (uint32_t)src[i++];
            if (w2 < 0xDC00u || w2 > 0xDFFFu) return NORM_FALSE;
            cp = 0x10000u + (((w1 - 0xD800u) << 10) | (w2 - 0xDC00u));
        } else if (w1 >= 0xDC00u && w1 <= 0xDFFFu) {
            return NORM_FALSE;
        }
        if (o >= dst_cap) return NORM_FALSE;
        dst[o++] = cp;
    }
    *out_len = o;
    return NORM_TRUE;
}

INTERNAL BOOL u32_to_utf16(const uint32_t *src, uint32_t src_len,
                           WCHAR *dst, uint32_t dst_cap,
                           uint32_t *out_len) {
    uint32_t i = 0;
    uint32_t o = 0;
    while (i < src_len) {
        uint32_t cp = src[i++];
        if (!is_valid_scalar(cp)) return NORM_FALSE;
        if (cp <= 0xFFFFu) {
            if (dst && o < dst_cap) dst[o] = (WCHAR)cp;
            o++;
        } else {
            uint32_t v = cp - 0x10000u;
            WCHAR hi = (WCHAR)(0xD800u + (v >> 10));
            WCHAR lo = (WCHAR)(0xDC00u + (v & 0x3FFu));
            if (dst && (o + 1u) < dst_cap) {
                dst[o] = hi;
                dst[o + 1u] = lo;
            }
            o += 2u;
        }
    }
    *out_len = o;
    return NORM_TRUE;
}

INTERNAL BOOL utf8_to_u32(const BYTE *src, uint32_t src_len,
                          uint32_t *dst, uint32_t dst_cap,
                          uint32_t *out_len) {
    uint32_t i = 0;
    uint32_t o = 0;
    while (i < src_len) {
        uint32_t b0 = (uint32_t)src[i++];
        uint32_t cp = 0;
        if (b0 < 0x80u) {
            cp = b0;
        } else if ((b0 & 0xE0u) == 0xC0u) {
            if (i >= src_len) return NORM_FALSE;
            uint32_t b1 = (uint32_t)src[i++];
            if ((b1 & 0xC0u) != 0x80u) return NORM_FALSE;
            cp = ((b0 & 0x1Fu) << 6) | (b1 & 0x3Fu);
            if (cp < 0x80u) return NORM_FALSE;
        } else if ((b0 & 0xF0u) == 0xE0u) {
            if (i + 1u >= src_len) return NORM_FALSE;
            uint32_t b1 = (uint32_t)src[i++];
            uint32_t b2 = (uint32_t)src[i++];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) return NORM_FALSE;
            cp = ((b0 & 0x0Fu) << 12) | ((b1 & 0x3Fu) << 6) | (b2 & 0x3Fu);
            if (cp < 0x800u || is_surrogate(cp)) return NORM_FALSE;
        } else if ((b0 & 0xF8u) == 0xF0u) {
            if (i + 2u >= src_len) return NORM_FALSE;
            uint32_t b1 = (uint32_t)src[i++];
            uint32_t b2 = (uint32_t)src[i++];
            uint32_t b3 = (uint32_t)src[i++];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return NORM_FALSE;
            }
            cp = ((b0 & 0x07u) << 18) | ((b1 & 0x3Fu) << 12) |
                 ((b2 & 0x3Fu) << 6) | (b3 & 0x3Fu);
            if (cp < 0x10000u || cp > PC_MAX_UNICODE) return NORM_FALSE;
        } else {
            return NORM_FALSE;
        }
        if (o >= dst_cap) return NORM_FALSE;
        dst[o++] = cp;
    }
    *out_len = o;
    return NORM_TRUE;
}

INTERNAL BOOL u32_to_utf8(const uint32_t *src, uint32_t src_len,
                          BYTE *dst, uint32_t dst_cap,
                          uint32_t *out_len) {
    uint32_t i = 0;
    uint32_t o = 0;
    while (i < src_len) {
        uint32_t cp = src[i++];
        if (!is_valid_scalar(cp)) return NORM_FALSE;
        if (cp < 0x80u) {
            if (dst && o < dst_cap) dst[o] = (BYTE)cp;
            o += 1u;
        } else if (cp < 0x800u) {
            if (dst && (o + 1u) < dst_cap) {
                dst[o] = (BYTE)(0xC0u | (cp >> 6));
                dst[o + 1u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            o += 2u;
        } else if (cp < 0x10000u) {
            if (dst && (o + 2u) < dst_cap) {
                dst[o] = (BYTE)(0xE0u | (cp >> 12));
                dst[o + 1u] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
                dst[o + 2u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            o += 3u;
        } else {
            if (dst && (o + 3u) < dst_cap) {
                dst[o] = (BYTE)(0xF0u | (cp >> 18));
                dst[o + 1u] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
                dst[o + 2u] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
                dst[o + 3u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            o += 4u;
        }
    }
    *out_len = o;
    return NORM_TRUE;
}

/* ---- Unicode Canonical Combining Class (CCC) table ---- */

INTERNAL BYTE lookup_ccc(uint32_t cp) {
    /* Fast path: ASCII and Latin-1 have CCC 0. */
    if (cp < 0x0300u) return 0u;

    /* Combining Diacritical Marks block (U+0300..U+036F) */
    if (cp <= 0x036Fu) {
        switch (cp) {
            case 0x0300u: case 0x0301u: case 0x0302u: case 0x0303u:
            case 0x0304u: case 0x0305u: case 0x0306u: case 0x0307u:
            case 0x0308u: case 0x0309u: case 0x030Au: case 0x030Bu:
            case 0x030Cu: case 0x030Du: case 0x030Eu: case 0x030Fu:
            case 0x0310u: case 0x0311u: case 0x0312u: case 0x0313u:
            case 0x0314u: case 0x033Du: case 0x033Eu: case 0x033Fu:
            case 0x0340u: case 0x0341u: case 0x0342u: case 0x0343u:
            case 0x0344u: case 0x0346u: case 0x034Au: case 0x034Bu:
            case 0x034Cu: case 0x0350u: case 0x0351u: case 0x0352u:
            case 0x0357u: case 0x035Bu: case 0x0363u: case 0x0364u:
            case 0x0365u: case 0x0366u: case 0x0367u: case 0x0368u:
            case 0x0369u: case 0x036Au: case 0x036Bu: case 0x036Cu:
            case 0x036Du: case 0x036Eu: case 0x036Fu:
                return 230u; /* Above */
            case 0x0315u: case 0x0358u:
                return 232u; /* Above right */
            case 0x0316u: case 0x0317u: case 0x0318u: case 0x0319u:
            case 0x031Cu: case 0x031Du: case 0x031Eu: case 0x031Fu:
            case 0x0320u: case 0x0323u: case 0x0324u: case 0x0325u:
            case 0x0326u: case 0x0329u: case 0x032Au: case 0x032Bu:
            case 0x032Cu: case 0x032Du: case 0x032Eu: case 0x032Fu:
            case 0x0330u: case 0x0331u: case 0x0332u: case 0x0333u:
            case 0x0339u: case 0x033Au: case 0x033Bu: case 0x033Cu:
            case 0x0347u: case 0x0348u: case 0x0349u: case 0x034Du:
            case 0x034Eu: case 0x0353u: case 0x0354u: case 0x0355u:
            case 0x0356u: case 0x0359u: case 0x035Au:
                return 220u; /* Below */
            case 0x031Au:
                return 232u;
            case 0x031Bu:
                return 216u; /* Attached above right (horn) */
            case 0x0321u: case 0x0322u:
                return 202u; /* Attached below (palatalized/retroflex hook) */
            case 0x0327u: case 0x0328u:
                return 202u; /* Cedilla, ogonek */
            case 0x0334u: case 0x0335u: case 0x0336u: case 0x0337u:
            case 0x0338u:
                return 1u;   /* Overlay */
            case 0x0345u:
                return 240u; /* Iota subscript */
            case 0x035Cu: case 0x035Fu: case 0x0362u:
                return 233u; /* Double below */
            case 0x035Du: case 0x035Eu: case 0x0360u: case 0x0361u:
                return 234u; /* Double above */
            default:
                return 0u;
        }
    }

    /* Common Hebrew combining marks */
    if (cp >= 0x0591u && cp <= 0x05C7u) {
        if (cp == 0x05B0u) return 10u; /* sheva */
        if (cp == 0x05B1u) return 11u;
        if (cp == 0x05B2u) return 12u;
        if (cp == 0x05B3u) return 13u;
        if (cp == 0x05B4u) return 14u;
        if (cp == 0x05B5u) return 15u;
        if (cp == 0x05B6u) return 16u;
        if (cp == 0x05B7u) return 17u;
        if (cp == 0x05B8u) return 18u;
        if (cp == 0x05B9u || cp == 0x05BAu) return 19u;
        if (cp == 0x05BBu) return 20u;
        if (cp == 0x05BCu) return 21u; /* dagesh */
        if (cp == 0x05BDu) return 22u;
        if (cp == 0x05BFu) return 23u;
        if (cp == 0x05C1u) return 24u;
        if (cp == 0x05C2u) return 25u;
        if (cp == 0x05C7u) return 18u;
        if (cp == 0x0591u || cp == 0x0596u || cp == 0x059Bu ||
            cp == 0x05A2u || cp == 0x05A3u || cp == 0x05A4u ||
            cp == 0x05A5u || cp == 0x05A6u || cp == 0x05A7u ||
            cp == 0x05AAu) return 220u;
        if (cp == 0x0592u || cp == 0x0593u || cp == 0x0594u ||
            cp == 0x0595u || cp == 0x0597u || cp == 0x0598u ||
            cp == 0x0599u || cp == 0x059Cu || cp == 0x059Du ||
            cp == 0x059Eu || cp == 0x059Fu || cp == 0x05A0u ||
            cp == 0x05A1u || cp == 0x05A8u || cp == 0x05A9u ||
            cp == 0x05ABu || cp == 0x05ACu || cp == 0x05AFu ||
            cp == 0x05C4u) return 230u;
    }

    /* Common Arabic combining marks */
    if (cp >= 0x064Bu && cp <= 0x0655u) {
        static const BYTE arabic_ccc[11] = {
            27u, 28u, 29u, 30u, 31u, 32u, 33u, 34u, 230u, 230u, 220u
        };
        return arabic_ccc[cp - 0x064Bu];
    }
    if (cp == 0x0670u) return 35u; /* Arabic letter superscript alef */

    /* Devanagari nukta and virama */
    if (cp == 0x093Cu) return 7u;
    if (cp == 0x094Du) return 9u;

    /* Combining Half Marks */
    if (cp >= 0xFE20u && cp <= 0xFE2Du) return 230u;

    return 0u;
}

/* ---- Canonical decomposition pairs for Latin-1 and Latin Extended-A ---- */

typedef struct {
    uint16_t precomposed;
    uint16_t base;
    uint16_t mark;
} NormPair;

static const NormPair g_canon_pairs[] = {
    /* Latin-1 Supplement (U+00C0..U+00FF) */
    { 0x00C0u, 'A', 0x0300u }, { 0x00C1u, 'A', 0x0301u },
    { 0x00C2u, 'A', 0x0302u }, { 0x00C3u, 'A', 0x0303u },
    { 0x00C4u, 'A', 0x0308u }, { 0x00C5u, 'A', 0x030Au },
    { 0x00C7u, 'C', 0x0327u }, { 0x00C8u, 'E', 0x0300u },
    { 0x00C9u, 'E', 0x0301u }, { 0x00CAu, 'E', 0x0302u },
    { 0x00CBu, 'E', 0x0308u }, { 0x00CCu, 'I', 0x0300u },
    { 0x00CDu, 'I', 0x0301u }, { 0x00CEu, 'I', 0x0302u },
    { 0x00CFu, 'I', 0x0308u }, { 0x00D1u, 'N', 0x0303u },
    { 0x00D2u, 'O', 0x0300u }, { 0x00D3u, 'O', 0x0301u },
    { 0x00D4u, 'O', 0x0302u }, { 0x00D5u, 'O', 0x0303u },
    { 0x00D6u, 'O', 0x0308u }, { 0x00D9u, 'U', 0x0300u },
    { 0x00DAu, 'U', 0x0301u }, { 0x00DBu, 'U', 0x0302u },
    { 0x00DCu, 'U', 0x0308u }, { 0x00DDu, 'Y', 0x0301u },
    { 0x00E0u, 'a', 0x0300u }, { 0x00E1u, 'a', 0x0301u },
    { 0x00E2u, 'a', 0x0302u }, { 0x00E3u, 'a', 0x0303u },
    { 0x00E4u, 'a', 0x0308u }, { 0x00E5u, 'a', 0x030Au },
    { 0x00E7u, 'c', 0x0327u }, { 0x00E8u, 'e', 0x0300u },
    { 0x00E9u, 'e', 0x0301u }, { 0x00EAu, 'e', 0x0302u },
    { 0x00EBu, 'e', 0x0308u }, { 0x00ECu, 'i', 0x0300u },
    { 0x00EDu, 'i', 0x0301u }, { 0x00EEu, 'i', 0x0302u },
    { 0x00EFu, 'i', 0x0308u }, { 0x00F1u, 'n', 0x0303u },
    { 0x00F2u, 'o', 0x0300u }, { 0x00F3u, 'o', 0x0301u },
    { 0x00F4u, 'o', 0x0302u }, { 0x00F5u, 'o', 0x0303u },
    { 0x00F6u, 'o', 0x0308u }, { 0x00F9u, 'u', 0x0300u },
    { 0x00FAu, 'u', 0x0301u }, { 0x00FBu, 'u', 0x0302u },
    { 0x00FCu, 'u', 0x0308u }, { 0x00FDu, 'y', 0x0301u },
    { 0x00FFu, 'y', 0x0308u },
    /* Latin Extended-A common pairs (U+0100..U+017F) */
    { 0x0100u, 'A', 0x0304u }, { 0x0101u, 'a', 0x0304u },
    { 0x0102u, 'A', 0x0306u }, { 0x0103u, 'a', 0x0306u },
    { 0x0104u, 'A', 0x0328u }, { 0x0105u, 'a', 0x0328u },
    { 0x0106u, 'C', 0x0301u }, { 0x0107u, 'c', 0x0301u },
    { 0x0108u, 'C', 0x0302u }, { 0x0109u, 'c', 0x0302u },
    { 0x010Au, 'C', 0x0307u }, { 0x010Bu, 'c', 0x0307u },
    { 0x010Cu, 'C', 0x030Cu }, { 0x010Du, 'c', 0x030Cu },
    { 0x010Eu, 'D', 0x030Cu }, { 0x010Fu, 'd', 0x030Cu },
    { 0x0112u, 'E', 0x0304u }, { 0x0113u, 'e', 0x0304u },
    { 0x0114u, 'E', 0x0306u }, { 0x0115u, 'e', 0x0306u },
    { 0x0116u, 'E', 0x0307u }, { 0x0117u, 'e', 0x0307u },
    { 0x0118u, 'E', 0x0328u }, { 0x0119u, 'e', 0x0328u },
    { 0x011Au, 'E', 0x030Cu }, { 0x011Bu, 'e', 0x030Cu },
    { 0x011Cu, 'G', 0x0302u }, { 0x011Du, 'g', 0x0302u },
    { 0x011Eu, 'G', 0x0306u }, { 0x011Fu, 'g', 0x0306u },
    { 0x0120u, 'G', 0x0307u }, { 0x0121u, 'g', 0x0307u },
    { 0x0122u, 'G', 0x0327u }, { 0x0123u, 'g', 0x0327u },
    { 0x0128u, 'I', 0x0303u }, { 0x0129u, 'i', 0x0303u },
    { 0x012Au, 'I', 0x0304u }, { 0x012Bu, 'i', 0x0304u },
    { 0x012Eu, 'I', 0x0328u }, { 0x012Fu, 'i', 0x0328u },
    { 0x0130u, 'I', 0x0307u }, { 0x0134u, 'J', 0x0302u },
    { 0x0135u, 'j', 0x0302u }, { 0x0139u, 'L', 0x0301u },
    { 0x013Au, 'l', 0x0301u }, { 0x013Du, 'L', 0x030Cu },
    { 0x013Eu, 'l', 0x030Cu }, { 0x0143u, 'N', 0x0301u },
    { 0x0144u, 'n', 0x0301u }, { 0x0147u, 'N', 0x030Cu },
    { 0x0148u, 'n', 0x030Cu }, { 0x014Cu, 'O', 0x0304u },
    { 0x014Du, 'o', 0x0304u }, { 0x0150u, 'O', 0x030Bu },
    { 0x0151u, 'o', 0x030Bu }, { 0x0154u, 'R', 0x0301u },
    { 0x0155u, 'r', 0x0301u }, { 0x0158u, 'R', 0x030Cu },
    { 0x0159u, 'r', 0x030Cu }, { 0x015Au, 'S', 0x0301u },
    { 0x015Bu, 's', 0x0301u }, { 0x015Eu, 'S', 0x0327u },
    { 0x015Fu, 's', 0x0327u }, { 0x0160u, 'S', 0x030Cu },
    { 0x0161u, 's', 0x030Cu }, { 0x0164u, 'T', 0x030Cu },
    { 0x0165u, 't', 0x030Cu }, { 0x0168u, 'U', 0x0303u },
    { 0x0169u, 'u', 0x0303u }, { 0x016Au, 'U', 0x0304u },
    { 0x016Bu, 'u', 0x0304u }, { 0x016Eu, 'U', 0x030Au },
    { 0x016Fu, 'u', 0x030Au }, { 0x0170u, 'U', 0x030Bu },
    { 0x0171u, 'u', 0x030Bu }, { 0x0172u, 'U', 0x0328u },
    { 0x0173u, 'u', 0x0328u }, { 0x0174u, 'W', 0x0302u },
    { 0x0175u, 'w', 0x0302u }, { 0x0176u, 'Y', 0x0302u },
    { 0x0177u, 'y', 0x0302u }, { 0x0178u, 'Y', 0x0308u },
    { 0x0179u, 'Z', 0x0301u }, { 0x017Au, 'z', 0x0301u },
    { 0x017Bu, 'Z', 0x0307u }, { 0x017Cu, 'z', 0x0307u },
    { 0x017Du, 'Z', 0x030Cu }, { 0x017Eu, 'z', 0x030Cu }
};

#define CANON_PAIR_COUNT (sizeof(g_canon_pairs) / sizeof(g_canon_pairs[0]))

INTERNAL BOOL canon_decompose_one(uint32_t cp, uint32_t *base, uint32_t *mark) {
    /* Binary search on sorted precomposed field */
    uint32_t lo = 0;
    uint32_t hi = (uint32_t)CANON_PAIR_COUNT;
    while (lo < hi) {
        uint32_t mid = lo + ((hi - lo) >> 1);
        uint32_t key = (uint32_t)g_canon_pairs[mid].precomposed;
        if (key == cp) {
            *base = (uint32_t)g_canon_pairs[mid].base;
            *mark = (uint32_t)g_canon_pairs[mid].mark;
            return NORM_TRUE;
        }
        if (key < cp) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return NORM_FALSE;
}

INTERNAL uint32_t canon_compose_pair(uint32_t base, uint32_t mark) {
    uint32_t i;
    if (base > 0xFFFFu || mark > 0xFFFFu) return 0u;
    for (i = 0; i < (uint32_t)CANON_PAIR_COUNT; i++) {
        if ((uint32_t)g_canon_pairs[i].base == base &&
            (uint32_t)g_canon_pairs[i].mark == mark) {
            return (uint32_t)g_canon_pairs[i].precomposed;
        }
    }
    return 0u;
}

/* Compatibility mapping for common NFKC/NFKD ASCII equivalents */
INTERNAL uint32_t compat_map_one(uint32_t cp) {
    /* Fullwidth ASCII variants (U+FF01..U+FF5E -> U+0021..U+007E) */
    if (cp >= 0xFF01u && cp <= 0xFF5Eu) {
        return cp - 0xFEE0u;
    }
    /* Non-breaking space / ideographic space -> ASCII space */
    if (cp == 0x00A0u || cp == 0x3000u) {
        return 0x0020u;
    }
    return cp;
}

/* Decompose + canonical reorder (UAX #15) */
INTERNAL BOOL normalize_decompose_u32(const uint32_t *src, uint32_t src_len,
                                      uint32_t *dst, uint32_t dst_cap,
                                      uint32_t *out_len, BOOL compat) {
    uint32_t i;
    uint32_t o = 0;
    for (i = 0; i < src_len; i++) {
        uint32_t cp = src[i];
        uint32_t base = 0;
        uint32_t mark = 0;
        if (compat) cp = compat_map_one(cp);
        if (canon_decompose_one(cp, &base, &mark)) {
            if (o + 2u > dst_cap) return NORM_FALSE;
            dst[o++] = base;
            dst[o++] = mark;
        } else {
            if (o + 1u > dst_cap) return NORM_FALSE;
            dst[o++] = cp;
        }
    }
    /* Stable insertion sort of contiguous non-zero CCC runs */
    for (i = 1u; i < o; i++) {
        uint32_t cp = dst[i];
        BYTE ccc = lookup_ccc(cp);
        if (ccc == 0u) continue;
        uint32_t j = i;
        while (j > 0u) {
            BYTE prev_ccc = lookup_ccc(dst[j - 1u]);
            if (prev_ccc <= ccc) break;
            dst[j] = dst[j - 1u];
            j--;
        }
        dst[j] = cp;
    }
    *out_len = o;
    return NORM_TRUE;
}

/* Canonical composition on an already NFD-ordered buffer (in-place) */
INTERNAL uint32_t normalize_compose_inplace(uint32_t *buf, uint32_t len) {
    uint32_t starter_pos = 0;
    uint32_t starter_cp;
    BYTE last_ccc;
    uint32_t read_idx;
    uint32_t write_idx;

    if (len <= 1u) return len;

    starter_cp = buf[0];
    last_ccc = lookup_ccc(starter_cp);
    write_idx = 1u;

    for (read_idx = 1u; read_idx < len; read_idx++) {
        uint32_t ch = buf[read_idx];
        BYTE ch_ccc = lookup_ccc(ch);
        uint32_t composed = 0u;
        if (last_ccc == 0u || last_ccc < ch_ccc) {
            composed = canon_compose_pair(starter_cp, ch);
        }
        if (composed != 0u && lookup_ccc(starter_cp) == 0u) {
            buf[starter_pos] = composed;
            starter_cp = composed;
        } else {
            if (ch_ccc == 0u) {
                starter_pos = write_idx;
                starter_cp = ch;
            }
            last_ccc = ch_ccc;
            buf[write_idx++] = ch;
        }
    }
    return write_idx;
}

INTERNAL BOOL is_normalized_u32(int32_t form, const uint32_t *src, uint32_t len) {
    uint32_t i;
    BOOL compat;
    uint32_t norm_len = 0;

    if (form != NormalizationC && form != NormalizationD &&
        form != NormalizationKC && form != NormalizationKD) {
        return NORM_FALSE;
    }
    compat = (form == NormalizationKC || form == NormalizationKD);

    /* Fast path: pure ASCII is normalized in all four forms. */
    {
        BOOL all_ascii = NORM_TRUE;
        for (i = 0; i < len; i++) {
            if (src[i] >= 0x80u) {
                all_ascii = NORM_FALSE;
                break;
            }
        }
        if (all_ascii) return NORM_TRUE;
    }

    if (!normalize_decompose_u32(src, len, g_work_u32_c, NORM_MAX_U32_UNITS,
                                 &norm_len, compat)) {
        return NORM_FALSE;
    }
    if (form == NormalizationC || form == NormalizationKC) {
        norm_len = normalize_compose_inplace(g_work_u32_c, norm_len);
    }
    if (norm_len != len) return NORM_FALSE;
    for (i = 0; i < len; i++) {
        if (g_work_u32_c[i] != src[i]) return NORM_FALSE;
    }
    return NORM_TRUE;
}

/* ---- RFC 3492 Punycode core ---- */

INTERNAL uint32_t pc_adapt(uint32_t delta, uint32_t numpoints, BOOL firsttime) {
    uint32_t k = 0;
    delta = firsttime ? (delta / PC_DAMP) : (delta >> 1);
    delta += delta / numpoints;
    while (delta > ((PC_BASE - PC_TMIN) * PC_TMAX) / 2u) {
        delta /= (PC_BASE - PC_TMIN);
        k += PC_BASE;
    }
    return k + ((PC_BASE - PC_TMIN + 1u) * delta) / (delta + PC_SKEW);
}

INTERNAL uint32_t pc_decode_digit(uint32_t cp) {
    if (cp >= (uint32_t)'a' && cp <= (uint32_t)'z') return cp - (uint32_t)'a';
    if (cp >= (uint32_t)'A' && cp <= (uint32_t)'Z') return cp - (uint32_t)'A';
    if (cp >= (uint32_t)'0' && cp <= (uint32_t)'9') return (cp - (uint32_t)'0') + 26u;
    return PC_BASE;
}

INTERNAL BYTE pc_encode_digit(uint32_t d, BOOL uppercase) {
    if (d < 26u) {
        return (BYTE)(d + (uppercase ? (uint32_t)'A' : (uint32_t)'a'));
    }
    return (BYTE)((d - 26u) + (uint32_t)'0');
}

/*
 * Exact RFC 3492 Section 6.3 Punycode encoder.
 * Encodes UTF-32 code points in src[0..src_len) to ASCII bytes in dst[0..dst_cap).
 * Returns ERROR_SUCCESS on success, or a Win32 error code on failure.
 */
INTERNAL DWORD pc_encode(const uint32_t *src, uint32_t src_len,
                         BYTE *dst, uint32_t dst_cap,
                         uint32_t *out_len) {
    uint32_t n = PC_INITIAL_N;
    uint32_t delta = 0;
    uint32_t bias = PC_INITIAL_BIAS;
    uint32_t h = 0;
    uint32_t b = 0;
    uint32_t out = 0;
    uint32_t i;

    for (i = 0; i < src_len; i++) {
        uint32_t cp = src[i];
        if (!is_valid_scalar(cp)) return ERROR_NO_UNICODE_TRANSLATION;
        if (cp < 0x80u) {
            if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;
            dst[out++] = (BYTE)cp;
            b++;
        }
    }

    h = b;
    if (b > 0u) {
        if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;
        dst[out++] = (BYTE)PC_DELIMITER;
    }

    while (h < src_len) {
        uint32_t m = PC_MAXINT;
        uint32_t diff;
        for (i = 0; i < src_len; i++) {
            uint32_t cp = src[i];
            if (cp >= n && cp < m) m = cp;
        }
        if (m == PC_MAXINT) return ERROR_NO_UNICODE_TRANSLATION;

        diff = m - n;
        if (diff > (PC_MAXINT - delta) / (h + 1u)) {
            return ERROR_NO_UNICODE_TRANSLATION;
        }
        delta += diff * (h + 1u);
        n = m;

        for (i = 0; i < src_len; i++) {
            uint32_t cp = src[i];
            if (cp < n) {
                if (delta == PC_MAXINT) return ERROR_NO_UNICODE_TRANSLATION;
                delta++;
            } else if (cp == n) {
                uint32_t q = delta;
                uint32_t k;
                for (k = PC_BASE; ; k += PC_BASE) {
                    uint32_t t;
                    if (k <= bias) {
                        t = PC_TMIN;
                    } else if (k >= bias + PC_TMAX) {
                        t = PC_TMAX;
                    } else {
                        t = k - bias;
                    }
                    if (q < t) break;
                    if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;
                    dst[out++] = pc_encode_digit(t + ((q - t) % (PC_BASE - t)), NORM_FALSE);
                    q = (q - t) / (PC_BASE - t);
                }
                if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;
                dst[out++] = pc_encode_digit(q, NORM_FALSE);
                bias = pc_adapt(delta, h + 1u, (h == b));
                delta = 0;
                h++;
            }
        }
        if (delta == PC_MAXINT || n == PC_MAXINT) {
            return ERROR_NO_UNICODE_TRANSLATION;
        }
        delta++;
        n++;
    }

    *out_len = out;
    return ERROR_SUCCESS;
}

/*
 * Exact RFC 3492 Section 6.2 Punycode decoder.
 * Decodes ASCII bytes in src[0..src_len) to UTF-32 code points in dst[0..dst_cap).
 * Returns ERROR_SUCCESS on success, or a Win32 error code on failure.
 */
INTERNAL DWORD pc_decode(const BYTE *src, uint32_t src_len,
                         uint32_t *dst, uint32_t dst_cap,
                         uint32_t *out_len) {
    uint32_t n = PC_INITIAL_N;
    uint32_t out = 0;
    uint32_t i = 0;
    uint32_t bias = PC_INITIAL_BIAS;
    uint32_t b = 0;
    uint32_t j;
    uint32_t in_idx;

    /* Find the last delimiter '-' */
    for (j = 0; j < src_len; j++) {
        if ((uint32_t)src[j] >= 0x80u) return ERROR_INVALID_NAME;
        if ((uint32_t)src[j] == PC_DELIMITER) b = j;
    }

    /* Copy basic code points before last delimiter (if delimiter was present) */
    if (b > 0u || (src_len > 0u && (uint32_t)src[0] == PC_DELIMITER)) {
        for (j = 0; j < b; j++) {
            uint32_t cp = (uint32_t)src[j];
            if (cp >= 0x80u) return ERROR_INVALID_NAME;
            if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;
            dst[out++] = cp;
        }
        in_idx = b + 1u;
    } else {
        in_idx = 0u;
    }

    while (in_idx < src_len) {
        uint32_t oldi = i;
        uint32_t w = 1u;
        uint32_t k;
        uint32_t ins_pos;

        for (k = PC_BASE; ; k += PC_BASE) {
            uint32_t digit;
            uint32_t t;
            if (in_idx >= src_len) return ERROR_INVALID_NAME;
            digit = pc_decode_digit((uint32_t)src[in_idx++]);
            if (digit >= PC_BASE) return ERROR_INVALID_NAME;
            if (digit > (PC_MAXINT - i) / w) return ERROR_INVALID_NAME;
            i += digit * w;

            if (k <= bias) {
                t = PC_TMIN;
            } else if (k >= bias + PC_TMAX) {
                t = PC_TMAX;
            } else {
                t = k - bias;
            }
            if (digit < t) break;
            if (w > PC_MAXINT / (PC_BASE - t)) return ERROR_INVALID_NAME;
            w *= (PC_BASE - t);
        }

        bias = pc_adapt(i - oldi, out + 1u, (oldi == 0u));
        if (i / (out + 1u) > PC_MAXINT - n) return ERROR_INVALID_NAME;
        n += i / (out + 1u);
        i %= (out + 1u);

        if (!is_valid_scalar(n)) return ERROR_INVALID_NAME;
        if (out >= dst_cap) return ERROR_INSUFFICIENT_BUFFER;

        /* Insert n at position i */
        for (ins_pos = out; ins_pos > i; ins_pos--) {
            dst[ins_pos] = dst[ins_pos - 1u];
        }
        dst[i] = n;
        out++;
        i++;
    }

    *out_len = out;
    return ERROR_SUCCESS;
}

/* ---- IDNA label validation (RFC 5890-5891 / UTS #46) ---- */

INTERNAL BOOL has_ace_prefix_u32(const uint32_t *label, uint32_t len) {
    if (len < 4u) return NORM_FALSE;
    return ascii_to_lower_u32(label[0]) == (uint32_t)'x' &&
           ascii_to_lower_u32(label[1]) == (uint32_t)'n' &&
           label[2] == (uint32_t)'-' &&
           label[3] == (uint32_t)'-';
}

INTERNAL BOOL has_ace_prefix_a(const BYTE *label, uint32_t len) {
    if (len < 4u) return NORM_FALSE;
    return ascii_to_lower_u32((uint32_t)label[0]) == (uint32_t)'x' &&
           ascii_to_lower_u32((uint32_t)label[1]) == (uint32_t)'n' &&
           label[2] == (BYTE)'-' &&
           label[3] == (BYTE)'-';
}

INTERNAL DWORD validate_unicode_label(const uint32_t *label, uint32_t len, DWORD flags) {
    uint32_t i;
    BOOL std3 = (flags & IDN_USE_STD3_ASCII_RULES) != 0u;
    BOOL raw  = (flags & IDN_RAW_PUNYCODE) != 0u;

    if (len == 0u) return ERROR_INVALID_NAME;

    /* Leading combining mark is disallowed by RFC 5891 section 4.2.3.2 */
    if (lookup_ccc(label[0]) != 0u) return ERROR_INVALID_NAME;

    /* Leading or trailing hyphen is disallowed (RFC 5891 section 4.2.3.1) */
    if (label[0] == (uint32_t)'-' || label[len - 1u] == (uint32_t)'-') {
        return ERROR_INVALID_NAME;
    }

    /* Check invalid characters and STD3 ASCII rules */
    for (i = 0; i < len; i++) {
        uint32_t cp = label[i];
        if (!is_valid_scalar(cp) || is_noncharacter(cp)) {
            return ERROR_NO_UNICODE_TRANSLATION;
        }
        /* Reject ASCII control characters */
        if (cp < 0x20u || cp == 0x7Fu) {
            return ERROR_ILLEGAL_CHARACTER;
        }
        if (cp < 0x80u && std3) {
            if (!is_ascii_alnum(cp) && cp != (uint32_t)'-') {
                return ERROR_INVALID_NAME;
            }
        }
    }

    /* Disallow hyphen in positions 3 and 4 unless raw punycode or xn-- ACE */
    if (!raw && len >= 4u && label[2] == (uint32_t)'-' && label[3] == (uint32_t)'-') {
        if (!has_ace_prefix_u32(label, len)) {
            return ERROR_INVALID_NAME;
        }
    }

    return ERROR_SUCCESS;
}

INTERNAL DWORD validate_ascii_label(const BYTE *label, uint32_t len, DWORD flags) {
    uint32_t i;
    BOOL std3 = (flags & IDN_USE_STD3_ASCII_RULES) != 0u;

    if (len == 0u || len > IDN_MAX_LABEL_OCTETS) return ERROR_INVALID_NAME;
    if (label[0] == (BYTE)'-' || label[len - 1u] == (BYTE)'-') return ERROR_INVALID_NAME;

    for (i = 0; i < len; i++) {
        BYTE ch = label[i];
        if (ch >= 0x80u) return ERROR_INVALID_NAME;
        if (ch < 0x20u || ch == 0x7Fu) return ERROR_ILLEGAL_CHARACTER;
        if (std3 && !is_ascii_alnum((uint32_t)ch) && ch != (BYTE)'-') {
            return ERROR_INVALID_NAME;
        }
    }
    return ERROR_SUCCESS;
}

INTERNAL DWORD idn_convert_to_ascii_u32(DWORD flags, const uint32_t *src, uint32_t src_len,
                                        BYTE *dst, uint32_t dst_cap, uint32_t *out_len) {
    uint32_t pos = 0;
    uint32_t total = 0;
    BOOL trailing_dot = NORM_FALSE;

    if ((flags & ~IDN_KNOWN_FLAGS_MASK) != 0u) return ERROR_INVALID_FLAGS;
    if (src_len == 0u) return ERROR_INVALID_NAME;

    while (pos < src_len) {
        uint32_t start = pos;
        uint32_t label_len;
        BOOL all_ascii = NORM_TRUE;
        uint32_t i;
        DWORD err;

        while (pos < src_len && !is_dot_separator(src[pos])) {
            pos++;
        }
        label_len = pos - start;

        /* Allow a single trailing root dot */
        if (label_len == 0u) {
            return ERROR_INVALID_NAME;
        }

        /* Append dot separator between labels */
        if (total > 0u) {
            if (dst && total < dst_cap) dst[total] = (BYTE)'.';
            total++;
        }

        /* Copy and lowercase ASCII label into g_work_u32_b */
        if (label_len > NORM_MAX_U32_UNITS) return ERROR_INVALID_NAME;
        for (i = 0; i < label_len; i++) {
            uint32_t cp = ascii_to_lower_u32(src[start + i]);
            g_work_u32_b[i] = cp;
            if (cp >= 0x80u) all_ascii = NORM_FALSE;
        }

        err = validate_unicode_label(g_work_u32_b, label_len, flags);
        if (err != ERROR_SUCCESS) return err;

        if (all_ascii) {
            if (label_len > IDN_MAX_LABEL_OCTETS) return ERROR_INVALID_NAME;
            for (i = 0; i < label_len; i++) {
                if (dst && (total + i) < dst_cap) {
                    dst[total + i] = (BYTE)g_work_u32_b[i];
                }
            }
            total += label_len;
        } else {
            uint32_t enc_len = 0;
            uint32_t ace_len;
            /* NFC-normalize label before Punycode encoding */
            uint32_t nfd_len = 0;
            if (!normalize_decompose_u32(g_work_u32_b, label_len,
                                         g_work_u32_c, NORM_MAX_U32_UNITS,
                                         &nfd_len, NORM_FALSE)) {
                return ERROR_NO_UNICODE_TRANSLATION;
            }
            label_len = normalize_compose_inplace(g_work_u32_c, nfd_len);

            err = pc_encode(g_work_u32_c, label_len, g_work_pc_ascii,
                            NORM_MAX_ASCII_BYTES, &enc_len);
            if (err != ERROR_SUCCESS) return err;

            ace_len = 4u + enc_len;
            if (ace_len > IDN_MAX_LABEL_OCTETS) return ERROR_INVALID_NAME;

            if (dst && (total + ace_len) <= dst_cap) {
                dst[total]      = (BYTE)'x';
                dst[total + 1u] = (BYTE)'n';
                dst[total + 2u] = (BYTE)'-';
                dst[total + 3u] = (BYTE)'-';
                for (i = 0; i < enc_len; i++) {
                    dst[total + 4u + i] = g_work_pc_ascii[i];
                }
            }
            total += ace_len;
        }

        if (pos < src_len && is_dot_separator(src[pos])) {
            pos++;
            if (pos == src_len) trailing_dot = NORM_TRUE;
        }
    }

    if (trailing_dot) {
        if (dst && total < dst_cap) dst[total] = (BYTE)'.';
        total++;
    }

    /* Domain limit: 253 octets without trailing root dot, 254 with trailing dot */
    if (total > (trailing_dot ? (IDN_MAX_DOMAIN_OCTETS + 1u) : IDN_MAX_DOMAIN_OCTETS)) {
        return ERROR_INVALID_NAME;
    }

    *out_len = total;
    return ERROR_SUCCESS;
}

INTERNAL DWORD idn_convert_to_unicode_u32(DWORD flags, const uint32_t *src, uint32_t src_len,
                                          uint32_t *dst, uint32_t dst_cap, uint32_t *out_len) {
    uint32_t pos = 0;
    uint32_t total = 0;
    BOOL trailing_dot = NORM_FALSE;

    if ((flags & ~IDN_KNOWN_FLAGS_MASK) != 0u) return ERROR_INVALID_FLAGS;
    if (src_len == 0u) return ERROR_INVALID_NAME;

    while (pos < src_len) {
        uint32_t start = pos;
        uint32_t label_len;
        BOOL all_ascii = NORM_TRUE;
        uint32_t i;
        DWORD err;

        while (pos < src_len && !is_dot_separator(src[pos])) {
            pos++;
        }
        label_len = pos - start;
        if (label_len == 0u) return ERROR_INVALID_NAME;

        if (total > 0u) {
            if (dst && total < dst_cap) dst[total] = (uint32_t)'.';
            total++;
        }

        for (i = 0; i < label_len; i++) {
            uint32_t cp = src[start + i];
            if (cp >= 0x80u) all_ascii = NORM_FALSE;
        }

        if (all_ascii && has_ace_prefix_u32(&src[start], label_len)) {
            uint32_t dec_len = 0;
            uint32_t payload_len = label_len - 4u;
            if (label_len > IDN_MAX_LABEL_OCTETS) return ERROR_INVALID_NAME;
            if (payload_len == 0u) return ERROR_INVALID_NAME;

            for (i = 0; i < payload_len; i++) {
                g_work_ascii[i] = (BYTE)src[start + 4u + i];
            }
            err = pc_decode(g_work_ascii, payload_len, g_work_u32_c,
                            NORM_MAX_U32_UNITS, &dec_len);
            if (err != ERROR_SUCCESS) return err;

            err = validate_unicode_label(g_work_u32_c, dec_len, flags);
            if (err != ERROR_SUCCESS) return err;

            /* Reject ACE label that decodes only to ASCII (RFC 5891 section 5.4) */
            {
                BOOL has_non_ascii = NORM_FALSE;
                for (i = 0; i < dec_len; i++) {
                    if (g_work_u32_c[i] >= 0x80u) {
                        has_non_ascii = NORM_TRUE;
                        break;
                    }
                }
                if (!has_non_ascii) return ERROR_INVALID_NAME;
            }

            if (dst && (total + dec_len) <= dst_cap) {
                for (i = 0; i < dec_len; i++) {
                    dst[total + i] = g_work_u32_c[i];
                }
            }
            total += dec_len;
        } else {
            err = validate_unicode_label(&src[start], label_len, flags);
            if (err != ERROR_SUCCESS) return err;

            if (dst && (total + label_len) <= dst_cap) {
                for (i = 0; i < label_len; i++) {
                    dst[total + i] = src[start + i];
                }
            }
            total += label_len;
        }

        if (pos < src_len && is_dot_separator(src[pos])) {
            pos++;
            if (pos == src_len) trailing_dot = NORM_TRUE;
        }
    }

    if (trailing_dot) {
        if (dst && total < dst_cap) dst[total] = (uint32_t)'.';
        total++;
    }

    *out_len = total;
    return ERROR_SUCCESS;
}

/* ---- Exported state and memory pool helpers ---- */

WASM_EXPORT void norm_reset(void) {
    uint32_t i;
    g_last_error = ERROR_SUCCESS;
    for (i = 0; i < NORM_SCRATCH_BYTES; i++) g_scratch[i] = 0u;
}

WASM_EXPORT DWORD norm_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void norm_set_last_error(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT uint32_t norm_mem_base(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t norm_mem_size(void) {
    return NORM_SCRATCH_BYTES;
}

/* ---- Exported byte/char helpers (BYTE/uint8_t ABI) ---- */

WASM_EXPORT BYTE norm_ascii_lower_byte(BYTE ch) {
    if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') return (BYTE)(ch + 32u);
    return ch;
}

WASM_EXPORT BOOL norm_is_basic_byte(BYTE ch) {
    return (ch < 0x80u) ? NORM_TRUE : NORM_FALSE;
}

WASM_EXPORT BYTE norm_get_ccc(uint32_t cp) {
    return lookup_ccc(cp);
}

WASM_EXPORT BOOL norm_is_ascii(const BYTE *buf, uint32_t len) {
    uint32_t i;
    if (!buf && len > 0u) return NORM_FALSE;
    for (i = 0; i < len; i++) {
        if (buf[i] >= 0x80u) return NORM_FALSE;
    }
    return NORM_TRUE;
}

WASM_EXPORT BOOL norm_is_latin1(const WCHAR *buf, uint32_t len) {
    uint32_t i;
    if (!buf && len > 0u) return NORM_FALSE;
    for (i = 0; i < len; i++) {
        if (buf[i] > 0x00FFu) return NORM_FALSE;
    }
    return NORM_TRUE;
}

WASM_EXPORT BOOL norm_is_valid_idn_label_a(const BYTE *label, uint32_t len, DWORD flags) {
    if (!label || len == 0u) return NORM_FALSE;
    return (validate_ascii_label(label, len, flags) == ERROR_SUCCESS) ? NORM_TRUE : NORM_FALSE;
}

WASM_EXPORT BOOL norm_is_valid_idn_label_w(const WCHAR *label, uint32_t len, DWORD flags) {
    uint32_t u32_len = 0;
    if (!label || len == 0u) return NORM_FALSE;
    if (!utf16_to_u32(label, len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        return NORM_FALSE;
    }
    return (validate_unicode_label(g_work_u32_a, u32_len, flags) == ERROR_SUCCESS)
               ? NORM_TRUE
               : NORM_FALSE;
}

/* ---- Exported Punycode helpers ---- */

WASM_EXPORT int32_t norm_punycode_encode_u32(const uint32_t *src, uint32_t src_len,
                                             BYTE *dst, uint32_t dst_cap) {
    uint32_t out_len = 0;
    DWORD err;
    if (!src && src_len > 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    if (!dst && dst_cap > 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    err = pc_encode(src, src_len, dst, dst_cap, &out_len);
    g_last_error = err;
    return (err == ERROR_SUCCESS) ? (int32_t)out_len : -1;
}

WASM_EXPORT int32_t norm_punycode_decode_u32(const BYTE *src, uint32_t src_len,
                                             uint32_t *dst, uint32_t dst_cap) {
    uint32_t out_len = 0;
    DWORD err;
    if (!src && src_len > 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    if (!dst && dst_cap > 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    err = pc_decode(src, src_len, dst, dst_cap, &out_len);
    g_last_error = err;
    return (err == ERROR_SUCCESS) ? (int32_t)out_len : -1;
}

/* ---- Exported Windows normaliz.dll APIs (winnls.h) ---- */

WASM_EXPORT BOOL IsNormalizedString(int32_t NormForm, const WCHAR *lpString, int32_t cwLength) {
    uint32_t len;
    uint32_t u32_len = 0;
    BOOL ok;

    if (!lpString) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NORM_FALSE;
    }
    if (NormForm != NormalizationC && NormForm != NormalizationD &&
        NormForm != NormalizationKC && NormForm != NormalizationKD) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NORM_FALSE;
    }
    if (cwLength < -1) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NORM_FALSE;
    }
    len = (cwLength == -1) ? norm_str_len_w(lpString) : (uint32_t)cwLength;
    if (len == 0u) {
        g_last_error = ERROR_SUCCESS;
        return NORM_TRUE;
    }
    if (!utf16_to_u32(lpString, len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return NORM_FALSE;
    }
    ok = is_normalized_u32(NormForm, g_work_u32_a, u32_len);
    g_last_error = ERROR_SUCCESS;
    return ok;
}

WASM_EXPORT int32_t NormalizeString(int32_t NormForm, const WCHAR *lpSrcString,
                                    int32_t cwSrcLength, WCHAR *lpDstString,
                                    int32_t cwDstLength) {
    uint32_t src_len;
    uint32_t u32_len = 0;
    uint32_t norm_len = 0;
    uint32_t needed_u16 = 0;
    BOOL compat;
    BOOL null_term = NORM_FALSE;

    if (!lpSrcString || cwSrcLength < -1 || cwDstLength < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (NormForm != NormalizationC && NormForm != NormalizationD &&
        NormForm != NormalizationKC && NormForm != NormalizationKD) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }

    if (cwSrcLength == -1) {
        src_len = norm_str_len_w(lpSrcString);
        null_term = NORM_TRUE;
    } else {
        src_len = (uint32_t)cwSrcLength;
    }

    if (src_len == 0u) {
        if (cwDstLength == 0 || !lpDstString) {
            g_last_error = ERROR_SUCCESS;
            return null_term ? 1 : 0;
        }
        if (null_term) {
            lpDstString[0] = 0;
            g_last_error = ERROR_SUCCESS;
            return 1;
        }
        g_last_error = ERROR_SUCCESS;
        return 0;
    }

    compat = (NormForm == NormalizationKC || NormForm == NormalizationKD);
    if (!utf16_to_u32(lpSrcString, src_len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    if (!normalize_decompose_u32(g_work_u32_a, u32_len, g_work_u32_b,
                                 NORM_MAX_U32_UNITS, &norm_len, compat)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    if (NormForm == NormalizationC || NormForm == NormalizationKC) {
        norm_len = normalize_compose_inplace(g_work_u32_b, norm_len);
    }

    if (!u32_to_utf16(g_work_u32_b, norm_len, NULL, 0u, &needed_u16)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    if (null_term) needed_u16++;

    if (!lpDstString || cwDstLength == 0) {
        g_last_error = ERROR_SUCCESS;
        return (int32_t)needed_u16;
    }
    if ((uint32_t)cwDstLength < needed_u16) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return -(int32_t)needed_u16;
    }

    {
        uint32_t written = 0;
        uint32_t cap = null_term ? ((uint32_t)cwDstLength - 1u) : (uint32_t)cwDstLength;
        u32_to_utf16(g_work_u32_b, norm_len, lpDstString, cap, &written);
        if (null_term) {
            lpDstString[written++] = 0;
        }
        g_last_error = ERROR_SUCCESS;
        return (int32_t)written;
    }
}

WASM_EXPORT int32_t IdnToAscii(DWORD dwFlags, const WCHAR *lpUnicodeCharStr,
                               int32_t cchUnicodeChar, WCHAR *lpASCIICharStr,
                               int32_t cchASCIIChar) {
    uint32_t src_len;
    uint32_t u32_len = 0;
    uint32_t out_len = 0;
    uint32_t i;
    DWORD err;
    BOOL null_term = NORM_FALSE;

    if (!lpUnicodeCharStr || cchUnicodeChar < -1 || cchASCIIChar < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (cchUnicodeChar == -1) {
        src_len = norm_str_len_w(lpUnicodeCharStr);
        null_term = NORM_TRUE;
    } else {
        src_len = (uint32_t)cchUnicodeChar;
    }
    if (src_len == 0u) {
        g_last_error = ERROR_INVALID_NAME;
        return 0;
    }

    if (!utf16_to_u32(lpUnicodeCharStr, src_len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }

    err = idn_convert_to_ascii_u32(dwFlags, g_work_u32_a, u32_len,
                                   g_work_ascii, NORM_MAX_ASCII_BYTES, &out_len);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return 0;
    }

    {
        uint32_t needed = out_len + (null_term ? 1u : 0u);
        if (!lpASCIICharStr || cchASCIIChar == 0) {
            g_last_error = ERROR_SUCCESS;
            return (int32_t)needed;
        }
        if ((uint32_t)cchASCIIChar < needed) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0;
        }
        for (i = 0; i < out_len; i++) {
            lpASCIICharStr[i] = (WCHAR)g_work_ascii[i];
        }
        if (null_term) lpASCIICharStr[out_len] = 0;
        g_last_error = ERROR_SUCCESS;
        return (int32_t)needed;
    }
}

WASM_EXPORT int32_t IdnToUnicode(DWORD dwFlags, const WCHAR *lpASCIICharStr,
                                 int32_t cchASCIIChar, WCHAR *lpUnicodeCharStr,
                                 int32_t cchUnicodeChar) {
    uint32_t src_len;
    uint32_t u32_len = 0;
    uint32_t out_u32_len = 0;
    uint32_t needed_u16 = 0;
    DWORD err;
    BOOL null_term = NORM_FALSE;

    if (!lpASCIICharStr || cchASCIIChar < -1 || cchUnicodeChar < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (cchASCIIChar == -1) {
        src_len = norm_str_len_w(lpASCIICharStr);
        null_term = NORM_TRUE;
    } else {
        src_len = (uint32_t)cchASCIIChar;
    }
    if (src_len == 0u) {
        g_last_error = ERROR_INVALID_NAME;
        return 0;
    }

    if (!utf16_to_u32(lpASCIICharStr, src_len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }

    err = idn_convert_to_unicode_u32(dwFlags, g_work_u32_a, u32_len,
                                     g_work_u32_b, NORM_MAX_U32_UNITS, &out_u32_len);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return 0;
    }

    if (!u32_to_utf16(g_work_u32_b, out_u32_len, NULL, 0u, &needed_u16)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    if (null_term) needed_u16++;

    if (!lpUnicodeCharStr || cchUnicodeChar == 0) {
        g_last_error = ERROR_SUCCESS;
        return (int32_t)needed_u16;
    }
    if ((uint32_t)cchUnicodeChar < needed_u16) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    {
        uint32_t written = 0;
        uint32_t cap = null_term ? ((uint32_t)cchUnicodeChar - 1u) : (uint32_t)cchUnicodeChar;
        u32_to_utf16(g_work_u32_b, out_u32_len, lpUnicodeCharStr, cap, &written);
        if (null_term) lpUnicodeCharStr[written++] = 0;
        g_last_error = ERROR_SUCCESS;
        return (int32_t)written;
    }
}

WASM_EXPORT int32_t IdnToNameprepUnicode(DWORD dwFlags, const WCHAR *lpUnicodeCharStr,
                                         int32_t cchUnicodeChar, WCHAR *lpNameprepCharStr,
                                         int32_t cchNameprepChar) {
    uint32_t src_len;
    uint32_t u32_len = 0;
    uint32_t norm_len = 0;
    uint32_t needed_u16 = 0;
    uint32_t i;
    BOOL null_term = NORM_FALSE;

    if ((dwFlags & ~IDN_KNOWN_FLAGS_MASK) != 0u) {
        g_last_error = ERROR_INVALID_FLAGS;
        return 0;
    }
    if (!lpUnicodeCharStr || cchUnicodeChar < -1 || cchNameprepChar < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (cchUnicodeChar == -1) {
        src_len = norm_str_len_w(lpUnicodeCharStr);
        null_term = NORM_TRUE;
    } else {
        src_len = (uint32_t)cchUnicodeChar;
    }
    if (src_len == 0u) {
        g_last_error = ERROR_INVALID_NAME;
        return 0;
    }

    if (!utf16_to_u32(lpUnicodeCharStr, src_len, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    for (i = 0; i < u32_len; i++) {
        uint32_t cp = ascii_to_lower_u32(g_work_u32_a[i]);
        if (is_dot_separator(cp)) cp = 0x002Eu;
        g_work_u32_a[i] = cp;
    }
    if (!normalize_decompose_u32(g_work_u32_a, u32_len, g_work_u32_b,
                                 NORM_MAX_U32_UNITS, &norm_len, NORM_TRUE)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }
    norm_len = normalize_compose_inplace(g_work_u32_b, norm_len);

    if (!u32_to_utf16(g_work_u32_b, norm_len, NULL, 0u, &needed_u16)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return 0;
    }
    if (null_term) needed_u16++;

    if (!lpNameprepCharStr || cchNameprepChar == 0) {
        g_last_error = ERROR_SUCCESS;
        return (int32_t)needed_u16;
    }
    if ((uint32_t)cchNameprepChar < needed_u16) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0;
    }

    {
        uint32_t written = 0;
        uint32_t cap = null_term ? ((uint32_t)cchNameprepChar - 1u) : (uint32_t)cchNameprepChar;
        u32_to_utf16(g_work_u32_b, norm_len, lpNameprepCharStr, cap, &written);
        if (null_term) lpNameprepCharStr[written++] = 0;
        g_last_error = ERROR_SUCCESS;
        return (int32_t)written;
    }
}

/* ---- UTF-8 convenience wrappers for direct JS/wasm callers ---- */

WASM_EXPORT int32_t norm_idn_to_ascii_a(DWORD dwFlags, const BYTE *src,
                                        int32_t src_len, BYTE *dst, int32_t dst_cap) {
    uint32_t slen;
    uint32_t u32_len = 0;
    uint32_t out_len = 0;
    DWORD err;

    if (!src || src_len < -1 || dst_cap < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    slen = (src_len == -1) ? norm_str_len_a(src) : (uint32_t)src_len;
    if (!utf8_to_u32(src, slen, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return -1;
    }
    err = idn_convert_to_ascii_u32(dwFlags, g_work_u32_a, u32_len,
                                   dst, (uint32_t)dst_cap, &out_len);
    g_last_error = err;
    if (err != ERROR_SUCCESS) return -1;
    if (dst && (uint32_t)dst_cap < out_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return -(int32_t)out_len;
    }
    return (int32_t)out_len;
}

WASM_EXPORT int32_t norm_idn_to_unicode_a(DWORD dwFlags, const BYTE *src,
                                          int32_t src_len, BYTE *dst, int32_t dst_cap) {
    uint32_t slen;
    uint32_t u32_len = 0;
    uint32_t out_u32_len = 0;
    uint32_t needed_utf8 = 0;
    DWORD err;

    if (!src || src_len < -1 || dst_cap < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    slen = (src_len == -1) ? norm_str_len_a(src) : (uint32_t)src_len;
    if (!utf8_to_u32(src, slen, g_work_u32_a, NORM_MAX_U32_UNITS, &u32_len)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return -1;
    }
    err = idn_convert_to_unicode_u32(dwFlags, g_work_u32_a, u32_len,
                                     g_work_u32_b, NORM_MAX_U32_UNITS, &out_u32_len);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return -1;
    }
    if (!u32_to_utf8(g_work_u32_b, out_u32_len, NULL, 0u, &needed_utf8)) {
        g_last_error = ERROR_NO_UNICODE_TRANSLATION;
        return -1;
    }
    if (!dst || dst_cap == 0) {
        g_last_error = ERROR_SUCCESS;
        return (int32_t)needed_utf8;
    }
    if ((uint32_t)dst_cap < needed_utf8) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return -(int32_t)needed_utf8;
    }
    u32_to_utf8(g_work_u32_b, out_u32_len, dst, (uint32_t)dst_cap, &needed_utf8);
    g_last_error = ERROR_SUCCESS;
    return (int32_t)needed_utf8;
}
