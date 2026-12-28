/*
 * NT 5.1 (Windows XP SP1) DOS Keyboard Definition (KDF / KEYBOARD.SYS) core
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/keyboard/kdf.asm:
 *       File header signature: 0FFh, 'KEYB   ' (8 bytes)
 *       Language count: DW 17 (SP, PO, FR, DK, SG, GR, IT, UK, SF, BE, NL,
 *         NO, CF, SV, SU, LA, US).
 *   - base/mvdm/dos/v86/dev/keyboard/keybshar.inc:
 *       SPECIAL_FEATURES: TYPEWRITER_CAPS_LK (8000h), SHIFTS_TO_LOGIC (2000h),
 *         SWITCHABLE (1000h).
 *       EXT_KB_FLAG: EITHER_SHIFT (80h), EITHER_CTL (40h), EITHER_ALT (20h),
 *         SCAN_MATCH (08h), SHIFTS_PRESSED (04h).
 *       XLAT_OPTIONS: ASCII_ONLY (80h), TYPE_2_TAB (40h), ZERO_SCAN (20h).
 *       KB types: ANY_KB (0FFFFh), XT_KB (4000h), AT_KB (2000h), G_KB (1000h),
 *         P_KB (0800h), P12_KB (0400h).
 *   - base/mvdm/dos/v86/inc/postequ.inc:
 *       KB_FLAG bits: INS_STATE (80h), CAPS_STATE (40h), NUM_STATE (20h),
 *         SCROLL_STATE (10h), ALT_SHIFT (08h), CTL_SHIFT (04h),
 *         LEFT_SHIFT (02h), RIGHT_SHIFT (01h).
 *   - base/mvdm/dos/v86/dev/keyboard/kdfuk.asm:
 *       UK_LOGIC (special_features = 0), NON_ALPHA_LOWER / NON_ALPHA_UPPER,
 *       THIRD_SHIFT (CP437 scan 41 -> 0DDh).
 *   - base/mvdm/dos/v86/dev/keyboard/kdfge.asm:
 *       GE_LOGIC (special_features = 0), ALPHA_LOWER / ALPHA_UPPER Y/Z swap
 *       and umlauts (26 -> 81h/9Ah, 39 -> 94h/99h, 40 -> 84h/8Eh, 44 -> y/Y,
 *       21 -> z/Z), ALT_CASE / CTRL_CASE Y/Z swap, THIRD_SHIFT (16 -> '@',
 *       27 -> '~', 50 -> 0E6h).
 *   - base/mvdm/dos/v86/dev/keyboard/kdffr.asm:
 *       FR_LOGIC (special_features = TYPEWRITER_CAPS_LK = 8000h),
 *       ALPHA_LOWER / ALPHA_UPPER AZERTY swaps (16 -> a/A, 17 -> z/Z,
 *       30 -> q/Q, 39 -> m/M, 44 -> w/W), DEAD_LOWER (26 -> CIRCUMFLEX),
 *       DEAD_UPPER (26 -> DIARESIS), THIRD_SHIFT (3 -> '~', 4 -> '#').
 *   - base/mvdm/dos/v86/dev/keyboard/kdfsp.asm:
 *       SP_LOGIC (special_features = 0), ALPHA_LOWER / ALPHA_UPPER
 *       (39 -> 164/165 n-tilde, 43 -> 135/128 c-cedilla), DEAD_LOWER
 *       (26 -> GRAVE, 40 -> ACUTE), DEAD_UPPER (26 -> CIRCUMFLEX,
 *       40 -> DIARESIS), THIRD_SHIFT (41 -> '\\', 2 -> '|', 3 -> '@',
 *       4 -> '#', 26 -> '[', 27 -> ']', 40 -> '{', 43 -> '}'),
 *       CP437 dead-key translation tables (ACUTE, GRAVE, CIRCUMFLEX, DIARESIS).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte arrays and scalar globals only (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- KDF Header Constants (kdf.asm) ---- */
#define KDF_NUM_LANGUAGES        17u
#define KDF_MAX_COMMON_XLAT      650u
#define KDF_MAX_SPECIFIC_XLAT    350u
#define KDF_MAX_STATE_LOGIC      400u

/* ---- SPECIAL_FEATURES (keybshar.inc) ---- */
#define KDF_TYPEWRITER_CAPS_LK   0x8000u
#define KDF_SHIFTS_TO_LOGIC      0x2000u
#define KDF_SWITCHABLE           0x1000u

/* ---- BIOS KB_FLAG bits (postequ.inc) ---- */
#define BIOS_INS_STATE           0x80u
#define BIOS_CAPS_STATE          0x40u
#define BIOS_NUM_STATE           0x20u
#define BIOS_SCROLL_STATE        0x10u
#define BIOS_ALT_SHIFT           0x08u
#define BIOS_CTL_SHIFT           0x04u
#define BIOS_LEFT_SHIFT          0x02u
#define BIOS_RIGHT_SHIFT         0x01u

/* ---- BIOS KB_FLAG_2 / Right-Alt indicator (R_ALT_SHIFT in keybshar/kb) ---- */
#define BIOS_R_ALT_SHIFT         0x08u
#define BIOS_R_CTL_SHIFT         0x04u

/* ---- Normalized flag bits returned by devkbd_decode_flags ---- */
#define DEVKBD_F_SHIFT           0x001u
#define DEVKBD_F_CTRL            0x002u
#define DEVKBD_F_ALT             0x004u
#define DEVKBD_F_RIGHT_ALT       0x008u
#define DEVKBD_F_ALTGR           0x010u
#define DEVKBD_F_CAPS            0x020u
#define DEVKBD_F_NUM             0x040u
#define DEVKBD_F_SCROLL          0x080u
#define DEVKBD_F_ENHANCED        0x100u
#define DEVKBD_F_LEFT_SHIFT      0x200u
#define DEVKBD_F_RIGHT_SHIFT     0x400u

/* ---- Layout IDs ---- */
#define DEVKBD_LAYOUT_US         0u
#define DEVKBD_LAYOUT_UK         1u
#define DEVKBD_LAYOUT_DE         2u
#define DEVKBD_LAYOUT_FR         3u
#define DEVKBD_LAYOUT_ES         4u
#define DEVKBD_LAYOUT_COUNT      5u
#define DEVKBD_LAYOUT_INVALID    0xFFFFFFFFu

/* ---- Dead key IDs ---- */
#define DEVKBD_DEAD_NONE         0u
#define DEVKBD_DEAD_ACUTE        1u
#define DEVKBD_DEAD_GRAVE        2u
#define DEVKBD_DEAD_CIRCUMFLEX   3u
#define DEVKBD_DEAD_DIARESIS     4u

#define DEVKBD_DEAD_TAG          0x100u

/* ---- KDF header signature from kdf.asm: DB 0FFh, 'KEYB   ' ---- */
static const uint8_t g_kdf_sig[8] = {
    0xFFu, 'K', 'E', 'Y', 'B', ' ', ' ', ' '
};

/* ---- Base US XT/AT Set 1 scan-code tables (scan codes 0..57) ---- */
static const uint8_t g_us_lower[58] = {
    0u,   27u,  '1',  '2',  '3',  '4',  '5',  '6',  /* 00..07 */
    '7',  '8',  '9',  '0',  '-',  '=',   8u,   9u,  /* 08..0F */
    'q',  'w',  'e',  'r',  't',  'y',  'u',  'i',  /* 10..17 */
    'o',  'p',  '[',  ']',  13u,   0u,  'a',  's',  /* 18..1F */
    'd',  'f',  'g',  'h',  'j',  'k',  'l',  ';',  /* 20..27 */
    '\'', '`',   0u,  '\\', 'z',  'x',  'c',  'v',  /* 28..2F */
    'b',  'n',  'm',  ',',  '.',  '/',   0u,  '*',  /* 30..37 */
    0u,   ' '                                       /* 38..39 */
};

static const uint8_t g_us_upper[58] = {
    0u,   27u,  '!',  '@',  '#',  '$',  '%',  '^',  /* 00..07 */
    '&',  '*',  '(',  ')',  '_',  '+',   8u,   9u,  /* 08..0F */
    'Q',  'W',  'E',  'R',  'T',  'Y',  'U',  'I',  /* 10..17 */
    'O',  'P',  '{',  '}',  13u,   0u,  'A',  'S',  /* 18..1F */
    'D',  'F',  'G',  'H',  'J',  'K',  'L',  ':',  /* 20..27 */
    '"',  '~',   0u,  '|',  'Z',  'X',  'C',  'V',  /* 28..2F */
    'B',  'N',  'M',  '<',  '>',  '?',   0u,  '*',  /* 30..37 */
    0u,   ' '                                       /* 38..39 */
};

/* ---- Static driver state (no heap, no large stack frames) ---- */
static uint32_t g_active_layout = DEVKBD_LAYOUT_US;
static uint32_t g_pending_dead = DEVKBD_DEAD_NONE;
static uint32_t g_last_error_char = 0u;
static uint32_t g_alt_num_acc = 0u;
static uint32_t g_alt_num_active = 0u;

/* ---- Internal helpers ---- */

static uint32_t ascii_to_upper(uint32_t ch) {
    if (ch >= 'a' && ch <= 'z') {
        return ch - ('a' - 'A');
    }
    return ch;
}

static uint32_t is_alpha_scancode(uint32_t layout, uint32_t sc) {
    uint8_t base;

    if (sc >= 58u) {
        return 0u;
    }
    /* Layout-specific alphabetic keys from KDF ALPHA_LOWER/ALPHA_UPPER */
    if (layout == DEVKBD_LAYOUT_DE) {
        /* kdfge.asm: 26=u-umlaut, 39=o-umlaut, 40=a-umlaut */
        if (sc == 26u || sc == 39u || sc == 40u) {
            return 1u;
        }
    } else if (layout == DEVKBD_LAYOUT_FR) {
        /* kdffr.asm: 39='m'/'M' (replaces US ';') */
        if (sc == 39u) {
            return 1u;
        }
    } else if (layout == DEVKBD_LAYOUT_ES) {
        /* kdfsp.asm: 39=n-tilde, 43=c-cedilla */
        if (sc == 39u || sc == 43u) {
            return 1u;
        }
    }

    base = g_us_lower[sc];
    return (base >= 'a' && base <= 'z') ? 1u : 0u;
}

static uint32_t lookup_third_shift(uint32_t layout, uint32_t sc) {
    if (layout == DEVKBD_LAYOUT_UK) {
        /* kdfuk.asm CP437_THIRD_K1: scan 41 -> 0DDh (solid vertical bar) */
        if (sc == 41u) return 0xDDu;
        return 0u;
    }
    if (layout == DEVKBD_LAYOUT_DE) {
        /* kdfge.asm COM_THIRD_K1/K2/K3 */
        switch (sc) {
        case 16u: return '@';   /* AltGr+Q -> @ */
        case 26u: return '[';   /* AltGr+[ position (K2/K3) */
        case 27u: return '~';   /* AltGr++ -> ~ (COM_THIRD_K1) */
        case 50u: return 0xE6u; /* AltGr+M -> mu symbol */
        default:  return 0u;
        }
    }
    if (layout == DEVKBD_LAYOUT_FR) {
        /* kdffr.asm COM_THIRD_K1 */
        switch (sc) {
        case 3u:  return '~';   /* AltGr+2 -> ~ */
        case 4u:  return '#';   /* AltGr+3 -> # */
        case 5u:  return '{';   /* AltGr+4 -> { */
        case 6u:  return '[';   /* AltGr+5 -> [ */
        case 7u:  return '|';   /* AltGr+6 -> | */
        case 8u:  return '`';   /* AltGr+7 -> ` */
        case 9u:  return '\\';  /* AltGr+8 -> \ */
        case 10u: return '^';   /* AltGr+9 -> ^ */
        case 11u: return '@';   /* AltGr+0 -> @ */
        case 12u: return ']';   /* AltGr+) -> ] */
        case 13u: return '}';   /* AltGr+= -> } */
        default:  return 0u;
        }
    }
    if (layout == DEVKBD_LAYOUT_ES) {
        /* kdfsp.asm COM_THIRD_K1 */
        switch (sc) {
        case 2u:  return '|';
        case 3u:  return '@';
        case 4u:  return '#';
        case 7u:  return 170u;
        case 26u: return '[';
        case 27u: return ']';
        case 40u: return '{';
        case 41u: return '\\';
        case 43u: return '}';
        default:  return 0u;
        }
    }
    return 0u;
}

static uint32_t lookup_dead_key(uint32_t layout, uint32_t sc, uint32_t shifted) {
    if (layout == DEVKBD_LAYOUT_FR) {
        /* kdffr.asm DEAD_LOWER/DEAD_UPPER: scan 26 -> CIRCUMFLEX / DIARESIS */
        if (sc == 26u) {
            return shifted ? DEVKBD_DEAD_DIARESIS : DEVKBD_DEAD_CIRCUMFLEX;
        }
        return DEVKBD_DEAD_NONE;
    }
    if (layout == DEVKBD_LAYOUT_ES) {
        /* kdfsp.asm COM_DK_LO_K1 / COM_DK_UP_K1 (G_KB+P12_KB) */
        if (sc == 26u) {
            return shifted ? DEVKBD_DEAD_CIRCUMFLEX : DEVKBD_DEAD_GRAVE;
        }
        if (sc == 40u) {
            return shifted ? DEVKBD_DEAD_DIARESIS : DEVKBD_DEAD_ACUTE;
        }
        return DEVKBD_DEAD_NONE;
    }
    return DEVKBD_DEAD_NONE;
}

static uint32_t lookup_layout_char(uint32_t layout, uint32_t sc, uint32_t upper) {
    if (sc == 86u) {
        /* ISO 102nd key (between Left Shift and Z/Y) */
        if (layout == DEVKBD_LAYOUT_UK) return upper ? '|' : '\\';
        if (layout == DEVKBD_LAYOUT_ES) return upper ? '>' : '<';
        if (layout == DEVKBD_LAYOUT_DE) return upper ? '>' : '<';
        if (layout == DEVKBD_LAYOUT_FR) return upper ? '>' : '<';
        return 0u;
    }
    if (sc >= 58u) {
        return 0u;
    }

    if (layout == DEVKBD_LAYOUT_UK) {
        /* kdfuk.asm COM_NA_LO_K1 / COM_NA_UP_K1 */
        if (!upper) {
            if (sc == 40u) return '\'';
            if (sc == 43u) return '#';
        } else {
            if (sc == 3u)  return '"';
            if (sc == 4u)  return 0x9Cu; /* GBP pound sign in CP437 */
            if (sc == 40u) return '@';
            if (sc == 41u) return 0xAAu; /* logical NOT sign in CP437 */
            if (sc == 43u) return '~';
        }
    } else if (layout == DEVKBD_LAYOUT_DE) {
        /* kdfge.asm ALPHA_LOWER / ALPHA_UPPER / NON_ALPHA_* */
        if (!upper) {
            switch (sc) {
            case 21u: return 'z';    /* QWERTZ swap */
            case 44u: return 'y';    /* QWERTZ swap */
            case 26u: return 0x81u;  /* u-umlaut in CP437 */
            case 39u: return 0x94u;  /* o-umlaut in CP437 */
            case 40u: return 0x84u;  /* a-umlaut in CP437 */
            case 27u: return '+';
            case 53u: return '-';
            default:  break;
            }
        } else {
            switch (sc) {
            case 21u: return 'Z';    /* QWERTZ swap */
            case 44u: return 'Y';    /* QWERTZ swap */
            case 26u: return 0x9Au;  /* U-umlaut in CP437 */
            case 39u: return 0x99u;  /* O-umlaut in CP437 */
            case 40u: return 0x8Eu;  /* A-umlaut in CP437 */
            case 4u:  return 0x15u;  /* Section symbol (CP437_NA_UP) */
            case 27u: return '*';
            case 53u: return '_';
            default:  break;
            }
        }
    } else if (layout == DEVKBD_LAYOUT_FR) {
        /* kdffr.asm ALPHA_LOWER / ALPHA_UPPER (AZERTY swaps) */
        if (!upper) {
            switch (sc) {
            case 16u: return 'a';
            case 17u: return 'z';
            case 30u: return 'q';
            case 39u: return 'm';
            case 44u: return 'w';
            default:  break;
            }
        } else {
            switch (sc) {
            case 16u: return 'A';
            case 17u: return 'Z';
            case 30u: return 'Q';
            case 39u: return 'M';
            case 44u: return 'W';
            default:  break;
            }
        }
    } else if (layout == DEVKBD_LAYOUT_ES) {
        /* kdfsp.asm ALPHA_LOWER/UPPER + COM_NA_LO_K1 / COM_NA_UP_K1 */
        if (!upper) {
            switch (sc) {
            case 12u: return '\'';
            case 13u: return 173u;   /* inverted exclamation */
            case 27u: return '+';
            case 39u: return 164u;   /* n-tilde */
            case 41u: return 167u;   /* masculine ordinal */
            case 43u: return 135u;   /* c-cedilla */
            case 53u: return '-';
            default:  break;
            }
        } else {
            switch (sc) {
            case 3u:  return '"';
            case 4u:  return 250u;   /* middle dot */
            case 7u:  return '&';
            case 8u:  return '/';
            case 9u:  return '(';
            case 10u: return ')';
            case 11u: return '=';
            case 12u: return '?';
            case 13u: return 168u;   /* inverted question */
            case 27u: return '*';
            case 39u: return 165u;   /* N-tilde */
            case 41u: return 166u;   /* feminine ordinal */
            case 43u: return 128u;   /* C-cedilla */
            case 51u: return ';';
            case 52u: return ':';
            case 53u: return '_';
            default:  break;
            }
        }
    }

    return upper ? g_us_upper[sc] : g_us_lower[sc];
}

/* ---- Exported WASM API ---- */

WASM_EXPORT uint32_t devkbd_kdf_signature_ok(const uint8_t *hdr, uint32_t len) {
    uint32_t i;
    if (!hdr || len < 8u) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        if (hdr[i] != g_kdf_sig[i]) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t devkbd_kdf_lang_count(void) {
    return KDF_NUM_LANGUAGES;
}

WASM_EXPORT uint32_t devkbd_kdf_special_features(uint32_t layout) {
    /* kdffr.asm line 55: DW TYPEWRITER_CAPS_LK (8000h) */
    if (layout == DEVKBD_LAYOUT_FR) {
        return KDF_TYPEWRITER_CAPS_LK;
    }
    return 0u;
}

WASM_EXPORT uint32_t devkbd_layout_from_tag(uint32_t c0, uint32_t c1) {
    uint32_t a = ascii_to_upper(c0 & 0xFFu);
    uint32_t b = ascii_to_upper(c1 & 0xFFu);

    if (a == 'U' && b == 'S') return DEVKBD_LAYOUT_US;
    if (a == 'U' && b == 'K') return DEVKBD_LAYOUT_UK;
    if ((a == 'D' && b == 'E') || (a == 'G' && b == 'R')) return DEVKBD_LAYOUT_DE;
    if (a == 'F' && b == 'R') return DEVKBD_LAYOUT_FR;
    if ((a == 'E' && b == 'S') || (a == 'S' && b == 'P')) return DEVKBD_LAYOUT_ES;
    return DEVKBD_LAYOUT_INVALID;
}

WASM_EXPORT uint32_t devkbd_decode_flags(
    uint32_t kb_flag,
    uint32_t kb_flag_2,
    uint32_t is_e0
) {
    uint32_t out = 0u;
    uint32_t left_shift = (kb_flag & BIOS_LEFT_SHIFT) ? 1u : 0u;
    uint32_t right_shift = (kb_flag & BIOS_RIGHT_SHIFT) ? 1u : 0u;
    uint32_t alt = (kb_flag & BIOS_ALT_SHIFT) ? 1u : 0u;
    uint32_t ctl = (kb_flag & BIOS_CTL_SHIFT) ? 1u : 0u;
    uint32_t right_alt = (kb_flag_2 & BIOS_R_ALT_SHIFT) ? 1u : 0u;

    if (left_shift)  out |= DEVKBD_F_LEFT_SHIFT;
    if (right_shift) out |= DEVKBD_F_RIGHT_SHIFT;
    if (left_shift || right_shift) out |= DEVKBD_F_SHIFT;
    if (ctl) out |= DEVKBD_F_CTRL;
    if (alt || right_alt) out |= DEVKBD_F_ALT;
    if (right_alt) out |= DEVKBD_F_RIGHT_ALT;

    /* AltGr per KDF state logic: Right Alt (G_KB) or Ctrl+Alt (XT/AT fallback). */
    if (right_alt || (ctl && alt)) {
        out |= DEVKBD_F_ALTGR;
    }

    if (kb_flag & BIOS_CAPS_STATE)   out |= DEVKBD_F_CAPS;
    if (kb_flag & BIOS_NUM_STATE)    out |= DEVKBD_F_NUM;
    if (kb_flag & BIOS_SCROLL_STATE) out |= DEVKBD_F_SCROLL;
    if (is_e0)                       out |= DEVKBD_F_ENHANCED;

    return out;
}

WASM_EXPORT uint32_t devkbd_caps_is_upper(
    uint32_t shift_down,
    uint32_t caps_on,
    uint32_t is_alpha,
    uint32_t typewriter_caps
) {
    uint32_t s = shift_down ? 1u : 0u;
    uint32_t c = caps_on ? 1u : 0u;

    /* TYPEWRITER_CAPS_LK (SGML/typewriter shift-lock): CapsLock inverts all keys. */
    if (typewriter_caps) {
        return s ^ c;
    }
    /* Normal BIOS CapsLock: inverts alphabetic keys only. */
    if (is_alpha) {
        return s ^ c;
    }
    return s;
}

WASM_EXPORT uint32_t devkbd_dead_standalone(uint32_t dead_id) {
    switch (dead_id) {
    case DEVKBD_DEAD_ACUTE:      return '\'';  /* kdfsp.asm CP437_AC_LO error char 39 */
    case DEVKBD_DEAD_GRAVE:      return '`';   /* kdfsp.asm COM_GR_LO error char 96 */
    case DEVKBD_DEAD_CIRCUMFLEX: return '^';   /* kdfsp.asm COM_CI_LO error char 94 */
    case DEVKBD_DEAD_DIARESIS:   return 249u;  /* kdfsp.asm COM_DI_LO error char 249 */
    default:                     return 0u;
    }
}

WASM_EXPORT uint32_t devkbd_compose_dead(uint32_t dead_id, uint32_t base_ascii) {
    uint32_t ch = base_ascii & 0xFFu;

    if (ch == ' ') {
        return devkbd_dead_standalone(dead_id);
    }

    switch (dead_id) {
    case DEVKBD_DEAD_ACUTE:
        /* kdfsp.asm CP437_AC_LO / CP437_AC_UP */
        switch (ch) {
        case 'a': return 160u;
        case 'e': return 130u;
        case 'i': return 161u;
        case 'o': return 162u;
        case 'u': return 163u;
        case 'E': return 144u;
        default:  return 0u;
        }
    case DEVKBD_DEAD_GRAVE:
        /* kdfsp.asm COM_GR_LO */
        switch (ch) {
        case 'a': return 133u;
        case 'e': return 138u;
        case 'i': return 141u;
        case 'o': return 149u;
        case 'u': return 151u;
        default:  return 0u;
        }
    case DEVKBD_DEAD_CIRCUMFLEX:
        /* kdfsp.asm / kdffr.asm / kdfge.asm COM_CI_LO */
        switch (ch) {
        case 'a': return 131u;
        case 'e': return 136u;
        case 'i': return 140u;
        case 'o': return 147u;
        case 'u': return 150u;
        default:  return 0u;
        }
    case DEVKBD_DEAD_DIARESIS:
        /* kdfsp.asm COM_DI_LO / COM_DI_UP */
        switch (ch) {
        case 'a': return 132u;
        case 'e': return 137u;
        case 'i': return 139u;
        case 'o': return 148u;
        case 'u': return 129u;
        case 'y': return 152u;
        case 'A': return 142u;
        case 'O': return 153u;
        case 'U': return 154u;
        default:  return 0u;
        }
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t devkbd_translate(
    uint32_t layout,
    uint32_t scancode,
    uint32_t flags
) {
    uint32_t sc = scancode & 0x7Fu;
    uint32_t shift = (flags & DEVKBD_F_SHIFT) ? 1u : 0u;
    uint32_t ctrl = (flags & DEVKBD_F_CTRL) ? 1u : 0u;
    uint32_t alt = (flags & DEVKBD_F_ALT) ? 1u : 0u;
    uint32_t altgr = (flags & DEVKBD_F_ALTGR) ? 1u : 0u;
    uint32_t caps = (flags & DEVKBD_F_CAPS) ? 1u : 0u;
    uint32_t tw_caps;
    uint32_t is_alpha;
    uint32_t upper;
    uint32_t dead;

    if (layout >= DEVKBD_LAYOUT_COUNT) {
        layout = DEVKBD_LAYOUT_US;
    }

    /* Enhanced E0 slash is numeric keypad '/' and bypasses layout remap. */
    if ((flags & DEVKBD_F_ENHANCED) && sc == 53u) {
        return '/';
    }

    /* AltGr (THIRD_SHIFT) takes precedence over plain Shift/Ctrl. */
    if (altgr) {
        return lookup_third_shift(layout, sc);
    }

    /* Ctrl produces ASCII control code 1..26 from layout letter (e.g. DE Y/Z, FR AZERTY). */
    if (ctrl && !alt) {
        uint32_t ch = lookup_layout_char(layout, sc, 0u);
        uint32_t up = ascii_to_upper(ch);
        if (up >= 'A' && up <= 'Z') {
            return up - ('A' - 1u);
        }
        return 0u;
    }

    /* Plain Alt (not AltGr) returns 0 (BIOS scan-only entry). */
    if (alt) {
        return 0u;
    }

    /* Dead key check before emitting character. */
    dead = lookup_dead_key(layout, sc, shift);
    if (dead != DEVKBD_DEAD_NONE) {
        return DEVKBD_DEAD_TAG | dead;
    }

    tw_caps = (devkbd_kdf_special_features(layout) & KDF_TYPEWRITER_CAPS_LK) ? 1u : 0u;
    is_alpha = is_alpha_scancode(layout, sc);
    upper = devkbd_caps_is_upper(shift, caps, is_alpha, tw_caps);

    return lookup_layout_char(layout, sc, upper);
}

/* ---- Stateful translator (pending dead key + error char) ---- */

WASM_EXPORT void devkbd_reset(void) {
    g_active_layout = DEVKBD_LAYOUT_US;
    g_pending_dead = DEVKBD_DEAD_NONE;
    g_last_error_char = 0u;
    g_alt_num_acc = 0u;
    g_alt_num_active = 0u;
}

WASM_EXPORT uint32_t devkbd_set_layout(uint32_t layout) {
    if (layout >= DEVKBD_LAYOUT_COUNT) {
        return 0u;
    }
    g_active_layout = layout;
    g_pending_dead = DEVKBD_DEAD_NONE;
    g_last_error_char = 0u;
    return 1u;
}

WASM_EXPORT uint32_t devkbd_get_layout(void) {
    return g_active_layout;
}

WASM_EXPORT uint32_t devkbd_get_pending_dead(void) {
    return g_pending_dead;
}

WASM_EXPORT uint32_t devkbd_last_error_char(void) {
    return g_last_error_char;
}

WASM_EXPORT uint32_t devkbd_process_key(uint32_t scancode, uint32_t flags) {
    uint32_t val = devkbd_translate(g_active_layout, scancode, flags);

    g_last_error_char = 0u;

    if (val & DEVKBD_DEAD_TAG) {
        uint32_t new_dead = val & 0xFFu;
        if (g_pending_dead != DEVKBD_DEAD_NONE) {
            /* Dead key + dead key: emit previous standalone accent as error char. */
            g_last_error_char = devkbd_dead_standalone(g_pending_dead);
        }
        g_pending_dead = new_dead;
        return 0u;
    }

    if (g_pending_dead != DEVKBD_DEAD_NONE && val != 0u) {
        uint32_t dead = g_pending_dead;
        uint32_t composed = devkbd_compose_dead(dead, val);
        g_pending_dead = DEVKBD_DEAD_NONE;
        if (composed != 0u) {
            return composed;
        }
        /* Invalid dead-key combination: record standalone accent, return base char. */
        g_last_error_char = devkbd_dead_standalone(dead);
        return val;
    }

    return val;
}

/* ---- Alt+Numpad decimal code-point accumulator (byte mod 256) ---- */

WASM_EXPORT void devkbd_alt_numpad_reset(void) {
    g_alt_num_acc = 0u;
    g_alt_num_active = 0u;
}

WASM_EXPORT uint32_t devkbd_alt_numpad_feed(uint32_t digit) {
    if (digit > 9u) {
        return 0xFFFFFFFFu;
    }
    g_alt_num_acc = (g_alt_num_acc * 10u + digit) & 0xFFFFu;
    g_alt_num_active = 1u;
    return g_alt_num_acc;
}

WASM_EXPORT uint32_t devkbd_alt_numpad_active(void) {
    return g_alt_num_active;
}

WASM_EXPORT uint32_t devkbd_alt_numpad_finalize(void) {
    uint32_t out;
    if (!g_alt_num_active) {
        return 0u;
    }
    out = g_alt_num_acc & 0xFFu;
    g_alt_num_acc = 0u;
    g_alt_num_active = 0u;
    return out;
}
