/*
 * Windows XP SP1 Hangul BIOS (HBIOS) core port to freestanding C/WASM.
 *
 * Source references (real NT 5.1 XPSP1 tree):
 *   base/mvdm/dos/v86/dev/hbios/equ.inc     - ModeStat/CodeStat/KbStat/HjStat/HjMenuStat flags
 *   base/mvdm/dos/v86/dev/hbios/kb.asm      - Automata, HangeulAutomata, TypeTbl, StateTbl,
 *                                             DCTbl, DVTbl, ConvTbl1, ConvTbl2, Ch2Ks
 *   base/mvdm/dos/v86/dev/hbios/compose.inc - 5-bit Johab Cho/Jung/Jong field extraction
 *   base/mvdm/dos/v86/dev/hbios/chab.inc    - Johab (combination Hangul) code range notes
 *   base/mvdm/dos/v86/dev/hbios/choi.inc    - Choseong bitmap index table reference
 *   base/mvdm/dos/v86/dev/hbios/jungi.inc   - Jungseong bitmap index table reference
 *   base/mvdm/dos/v86/dev/hbios/jongi.inc   - Jongseong bitmap index table reference
 *
 * Freestanding rules:
 *   - No libc, no dynamic memory, no memcpy/memset/stack-protector calls.
 *   - Exported functions use uint32_t/uint8_t to avoid wasm32 signext i8 ABI issues.
 *   - Pure ASCII comments and identifiers.
 */

typedef unsigned char  uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int   uint32_t;
typedef signed int     int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * NT 5.1 HBIOS status flag constants (from equ.inc)
 * ------------------------------------------------------------------------- */

/* CodeStat (equ.inc lines 255-262) */
#define HBIOS_CODE_INST_PAT_GEN      0x80u /* InstPatGen */
#define HBIOS_CODE_HANGEUL_MODE      0x40u /* HangeulMode */
#define HBIOS_CODE_CHAB_LOAD         0x20u /* ChabLoad */
#define HBIOS_CODE_WSUNG7            0x04u /* WSung7 */
#define HBIOS_CODE_CHAB              0x02u /* Chab (Johab combination code) */
#define HBIOS_CODE_WSUNG             0x00u /* WSung (KS C 5601 Wansung code) */
#define HBIOS_CODE_HANGEUL_VIDEO     0x01u /* HangeulVideoMode */

/* KbStat (equ.inc lines 270-276) */
#define HBIOS_KB_USER_DEFINE_KEY     0x80u /* UserDefineKey */
#define HBIOS_KB_REQ_ENVR_CHG        0x40u /* ReqEnvrChg */
#define HBIOS_KB_HAN_KEYIN_MODE      0x20u /* HanKeyinMode */
#define HBIOS_KB_EXT_10X_KEY         0x10u /* Ext10xKey */
#define HBIOS_KB_HE_STAT             0x04u /* HEStat (1 = Hangul, 0 = English) */
#define HBIOS_KB_JJ_STAT             0x01u /* JJStat (1 = fullwidth, 0 = halfwidth) */

/* HjStat / OrgHjStat (equ.inc lines 281-285) */
#define HBIOS_HJ_UDC_LOADED          0x80u /* UdcLoaded */
#define HBIOS_HJ_UDC_AREA            0x40u /* UdcArea */
#define HBIOS_HJ_LOADED              0x20u /* HjLoaded */
#define HBIOS_HJ_MODE_ENABLE         0x01u /* HjModeEnable */

/* HjMenuStat (equ.inc lines 287-288) */
#define HBIOS_HJ_MENU_MODE           0x01u /* HjMenuMode */

/* Johab fill codes (kb.asm lines 3192-3195) */
#define HBIOS_JOHAB_MSB              0x8000u /* MsbCode (bit 15 = 1) */
#define HBIOS_CHO_FILL               1u      /* fFillCode = 0x04 >> 2 */
#define HBIOS_JUNG_FILL              2u      /* vFillCode = 0x40 >> 5 */
#define HBIOS_JONG_FILL              1u      /* lFillCode = 0x01 */

/* Unicode Hangul Syllables block bounds (19 * 21 * 28 = 11172) */
#define UNICODE_HANGUL_BASE          0xAC00u
#define UNICODE_HANGUL_END           0xD7A3u
#define UNICODE_CHO_COUNT            19u
#define UNICODE_JUNG_COUNT           21u
#define UNICODE_JONG_COUNT           28u

/* 2-set (Dubeolsik) automaton high-level states */
#define HBIOS_STATE_EMPTY            0u
#define HBIOS_STATE_CHO              1u
#define HBIOS_STATE_JUNG             2u
#define HBIOS_STATE_JUNG_COMP        3u
#define HBIOS_STATE_JONG             4u
#define HBIOS_STATE_JONG_COMP        5u

/* Key class values matching kb.asm TypeTbl (lines 3302-3308, 3400-3405) */
#define KEY_TYPE_DC                  0u /* Double-capable consonant: g, n, r, b */
#define KEY_TYPE_SC                  1u /* Single consonant */
#define KEY_TYPE_FC                  2u /* First-consonant only: dd, jj, bb */
#define KEY_TYPE_SV                  3u /* Single vowel */
#define KEY_TYPE_DV                  4u /* Double-capable vowel: o, u, eu */

/* -------------------------------------------------------------------------
 * Johab 5-bit <-> Unicode index tables
 *
 * Johab layout (16-bit):
 *   bit 15     : 1 (MsbCode)
 *   bits 14:10 : Choseong  (fill=1, 19 initials = 2..20)
 *   bits  9: 5 : Jungseong (fill=2, 21 medials  = 3..7,10..15,18..23,26..29)
 *   bits  4: 0 : Jongseong (fill=1, 27 finals   = 2..17,19..29; 18 unused)
 * ------------------------------------------------------------------------- */

/* Unicode Jungseong index (0..20) -> Johab 5-bit Jungseong code */
static const uint8_t s_uni_to_johab_jung[UNICODE_JUNG_COUNT] = {
    3,  4,  5,  6,  7, 10, 11, 12, 13, 14, 15,
    18, 19, 20, 21, 22, 23, 26, 27, 28, 29
};

/* Unicode Jongseong index (0..27, 0=none/fill) -> Johab 5-bit Jongseong code */
static const uint8_t s_uni_to_johab_jong[UNICODE_JONG_COUNT] = {
    1,
    2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15, 16, 17,
    19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29
};

/* Johab 5-bit Jungseong code (0..31) -> Unicode index (0..20), or 0xFF */
static const uint8_t s_johab_to_uni_jung[32] = {
    0xFF, 0xFF, 0xFF, 0,    1,    2,    3,    4,
    0xFF, 0xFF, 5,    6,    7,    8,    9,    10,
    0xFF, 0xFF, 11,   12,   13,   14,   15,   16,
    0xFF, 0xFF, 17,   18,   19,   20,   0xFF, 0xFF
};

/* Johab 5-bit Jongseong code (0..31) -> Unicode index (0..27), or 0xFF */
static const uint8_t s_johab_to_uni_jong[32] = {
    0xFF, 0,    1,    2,    3,    4,    5,    6,
    7,    8,    9,    10,   11,   12,   13,   14,
    15,   16,   0xFF, 17,   18,   19,   20,   21,
    22,   23,   24,   25,   26,   27,   0xFF, 0xFF
};

/* -------------------------------------------------------------------------
 * NT 5.1 kb.asm key mapping tables (indexed by ASCII - 'A', 0..57)
 * ------------------------------------------------------------------------- */

/* TypeTbl (kb.asm lines 3400-3405) */
static const uint8_t s_type_tbl[58] = {
    /* A..M */ 1, 3, 1, 1, 2, 0, 1, 4, 3, 3, 3, 3, 4,
    /* N..Z */ 4, 3, 3, 2, 1, 0, 1, 3, 1, 2, 1, 3, 1,
    /* [..` */ 0, 0, 0, 0, 0, 0,
    /* a..m */ 1, 3, 1, 1, 1, 0, 1, 4, 3, 3, 3, 3, 4,
    /* n..z */ 4, 3, 3, 0, 0, 0, 1, 3, 1, 1, 1, 3, 1
};

/* ConvTbl1 (kb.asm lines 3489-3496): cho = val >> 2, jung = val >> 1 */
static const uint8_t s_conv_tbl1[58] = {
    /* A..M */ 0x20, 0x34, 0x40, 0x34, 0x18, 0x1C, 0x50, 0x1A, 0x0A, 0x0E, 0x06, 0x3A, 0x36,
    /* N..Z */ 0x28, 0x0C, 0x18, 0x28, 0x0C, 0x10, 0x30, 0x16, 0x4C, 0x3C, 0x48, 0x26, 0x44,
    /* [..` */ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* a..m */ 0x20, 0x34, 0x40, 0x34, 0x14, 0x1C, 0x50, 0x1A, 0x0A, 0x0E, 0x06, 0x3A, 0x36,
    /* n..z */ 0x28, 0x08, 0x14, 0x24, 0x08, 0x10, 0x2C, 0x16, 0x4C, 0x38, 0x48, 0x26, 0x44
};

/* ConvTbl2 (kb.asm lines 3497-3503): jong 5-bit code in low 5 bits */
static const uint8_t s_conv_tbl2[58] = {
    /* A..M */ 0x11, 0x34, 0x19, 0x17, 0x18, 0x09, 0x1D, 0x1A, 0x0A, 0x0E, 0x06, 0x3A, 0x36,
    /* N..Z */ 0x28, 0x0C, 0x18, 0x28, 0x03, 0x05, 0x16, 0x16, 0x1C, 0x3C, 0x1B, 0x26, 0x1A,
    /* [..` */ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* a..m */ 0x11, 0x34, 0x19, 0x17, 0x08, 0x09, 0x1D, 0x1A, 0x0A, 0x0E, 0x06, 0x3A, 0x36,
    /* n..z */ 0x28, 0x08, 0x14, 0x13, 0x02, 0x05, 0x15, 0x16, 0x1C, 0x18, 0x1B, 0x26, 0x1A
};

/* Compound vowel table derived from DVTbl (kb.asm lines 3473-3488).
 * Each entry: first jung5, second jung5, combined jung5. */
struct comp_entry {
    uint8_t first;
    uint8_t second;
    uint8_t combined;
};

static const struct comp_entry s_comp_jung[7] = {
    { 13,  3, 14 }, /* o  + a  -> wa  (0x1C >> 1) */
    { 13,  4, 15 }, /* o  + ae -> wae (0x1E >> 1) */
    { 13, 29, 18 }, /* o  + i  -> oe  (0x24 >> 1) */
    { 20,  7, 21 }, /* u  + eo -> wo  (0x2A >> 1) */
    { 20, 10, 22 }, /* u  + e  -> we  (0x2C >> 1) */
    { 20, 29, 23 }, /* u  + i  -> wi  (0x2E >> 1) */
    { 27, 29, 28 }  /* eu + i  -> ui  (0x38 >> 1) */
};

/* Compound final consonant table derived from DCTbl (kb.asm lines 3452-3472).
 * Each entry: first jong5, second jong5, combined jong5. */
static const struct comp_entry s_comp_jong[11] = {
    {  2, 21,  4 }, /* g + s -> gs (0x04) */
    {  5, 24,  6 }, /* n + j -> nj (0x06) */
    {  5, 29,  7 }, /* n + h -> nh (0x07) */
    {  9,  2, 10 }, /* l + g -> lg (0x0A) */
    {  9, 17, 11 }, /* l + m -> lm (0x0B) */
    {  9, 19, 12 }, /* l + b -> lb (0x0C) */
    {  9, 21, 13 }, /* l + s -> ls (0x0D) */
    {  9, 27, 14 }, /* l + t -> lt (0x0E) */
    {  9, 28, 15 }, /* l + p -> lp (0x0F) */
    {  9, 29, 16 }, /* l + h -> lh (0x10) */
    { 19, 21, 20 }  /* b + s -> bs (0x14) */
};

/* Maps single Jongseong 5-bit code -> corresponding Choseong 5-bit code
 * (used when a vowel arrives after JONG or JONG_COMP to split syllables). */
static const uint8_t s_jong_to_cho[32] = {
    0,  0,  2,  3,  0,  4,  0,  0,
    5,  7,  0,  0,  0,  0,  0,  0,
    0,  8,  0,  9,  0,  11, 12, 13,
    14, 16, 17, 18, 19, 20, 0,  0
};

/* -------------------------------------------------------------------------
 * Static module state (no stack-heavy locals)
 * ------------------------------------------------------------------------- */

/* HBIOS mode status bytes (from equ.inc / data.inc) */
static uint8_t s_code_stat    = HBIOS_CODE_HANGEUL_MODE | HBIOS_CODE_CHAB;
static uint8_t s_kb_stat      = HBIOS_KB_HAN_KEYIN_MODE;
static uint8_t s_hj_stat      = HBIOS_HJ_LOADED;
static uint8_t s_hj_menu_stat = 0;

/* 2-set automaton state */
static uint8_t  s_auto_state     = HBIOS_STATE_EMPTY;
static uint8_t  s_cho            = 0;
static uint8_t  s_jung           = 0;
static uint8_t  s_jong           = 0;
static uint8_t  s_jung_base      = 0; /* first component when in JUNG_COMP */
static uint8_t  s_jong_base      = 0; /* first component when in JONG_COMP */
static uint8_t  s_jong_split     = 0; /* second component when in JONG_COMP */
static uint32_t s_last_committed = 0;

/* -------------------------------------------------------------------------
 * Internal helpers
 * ------------------------------------------------------------------------- */

static uint32_t is_ascii_letter(uint32_t c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

static uint32_t is_vowel_type(uint32_t key_type) {
    return key_type == KEY_TYPE_SV || key_type == KEY_TYPE_DV;
}

static uint32_t pack_johab_raw(uint32_t cho, uint32_t jung, uint32_t jong) {
    return HBIOS_JOHAB_MSB |
           ((cho  & 0x1Fu) << 10) |
           ((jung & 0x1Fu) <<  5) |
           ( jong & 0x1Fu);
}

static uint32_t find_comp_jung(uint32_t first, uint32_t second) {
    uint32_t i;
    for (i = 0; i < 7u; i++) {
        if (s_comp_jung[i].first == first && s_comp_jung[i].second == second) {
            return s_comp_jung[i].combined;
        }
    }
    return 0;
}

static uint32_t find_comp_jong(uint32_t first, uint32_t second) {
    uint32_t i;
    for (i = 0; i < 11u; i++) {
        if (s_comp_jong[i].first == first && s_comp_jong[i].second == second) {
            return s_comp_jong[i].combined;
        }
    }
    return 0;
}

static uint32_t find_decomp_jung_first(uint32_t combined) {
    uint32_t i;
    for (i = 0; i < 7u; i++) {
        if (s_comp_jung[i].combined == combined) {
            return s_comp_jung[i].first;
        }
    }
    return 0;
}

static uint32_t is_comp_jung(uint32_t jung) {
    return find_decomp_jung_first(jung) != 0;
}

static uint32_t current_interim_internal(void) {
    if (s_auto_state == HBIOS_STATE_EMPTY) {
        return 0;
    }
    return pack_johab_raw(
        s_cho  ? s_cho  : HBIOS_CHO_FILL,
        s_jung ? s_jung : HBIOS_JUNG_FILL,
        s_jong ? s_jong : HBIOS_JONG_FILL
    );
}

static void clear_auto_fields(void) {
    s_auto_state = HBIOS_STATE_EMPTY;
    s_cho        = 0;
    s_jung       = 0;
    s_jong       = 0;
    s_jung_base  = 0;
    s_jong_base  = 0;
    s_jong_split = 0;
}

static uint32_t commit_current_and_clear(void) {
    uint32_t code = current_interim_internal();
    clear_auto_fields();
    if (code != 0) {
        s_last_committed = code;
    }
    return code;
}

/* -------------------------------------------------------------------------
 * 1. Johab 16-bit pack / unpack / validate exports
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t hbios_johab_pack(uint32_t cho, uint32_t jung, uint32_t jong) {
    return pack_johab_raw(cho, jung, jong);
}

WASM_EXPORT uint32_t hbios_johab_get_cho(uint32_t code) {
    return (code >> 10) & 0x1Fu;
}

WASM_EXPORT uint32_t hbios_johab_get_jung(uint32_t code) {
    return (code >> 5) & 0x1Fu;
}

WASM_EXPORT uint32_t hbios_johab_get_jong(uint32_t code) {
    return code & 0x1Fu;
}

WASM_EXPORT uint32_t hbios_johab_is_valid_cho(uint32_t cho) {
    return (cho >= 1u && cho <= 20u) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_johab_is_valid_jung(uint32_t jung) {
    if (jung == HBIOS_JUNG_FILL) {
        return 1u;
    }
    if (jung >= 32u) {
        return 0u;
    }
    return (s_johab_to_uni_jung[jung] != 0xFFu) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_johab_is_valid_jong(uint32_t jong) {
    if (jong >= 32u) {
        return 0u;
    }
    return (s_johab_to_uni_jong[jong] != 0xFFu) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_johab_is_valid(uint32_t code) {
    uint32_t cho, jung, jong;
    if ((code & 0xFFFF0000u) != 0u || (code & HBIOS_JOHAB_MSB) == 0u) {
        return 0u;
    }
    cho  = hbios_johab_get_cho(code);
    jung = hbios_johab_get_jung(code);
    jong = hbios_johab_get_jong(code);
    return (hbios_johab_is_valid_cho(cho) &&
            hbios_johab_is_valid_jung(jung) &&
            hbios_johab_is_valid_jong(jong)) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_johab_is_syllable(uint32_t code) {
    uint32_t cho, jung, jong;
    if ((code & 0xFFFF0000u) != 0u || (code & HBIOS_JOHAB_MSB) == 0u) {
        return 0u;
    }
    cho  = hbios_johab_get_cho(code);
    jung = hbios_johab_get_jung(code);
    jong = hbios_johab_get_jong(code);
    if (cho < 2u || cho > 20u) {
        return 0u;
    }
    if (jung >= 32u || s_johab_to_uni_jung[jung] == 0xFFu) {
        return 0u;
    }
    if (jong >= 32u || s_johab_to_uni_jong[jong] == 0xFFu) {
        return 0u;
    }
    return 1u;
}

/* -------------------------------------------------------------------------
 * 2. Johab <-> Unicode Hangul Syllables (U+AC00..U+D7A3) conversion
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t hbios_johab_to_unicode(uint32_t johab) {
    uint32_t cho, jung, jong;
    uint32_t ucho, ujung, ujong;
    if (!hbios_johab_is_syllable(johab)) {
        return 0u;
    }
    cho   = hbios_johab_get_cho(johab);
    jung  = hbios_johab_get_jung(johab);
    jong  = hbios_johab_get_jong(johab);
    ucho  = cho - 2u;
    ujung = s_johab_to_uni_jung[jung];
    ujong = s_johab_to_uni_jong[jong];
    return UNICODE_HANGUL_BASE +
           (ucho * UNICODE_JUNG_COUNT + ujung) * UNICODE_JONG_COUNT + ujong;
}

WASM_EXPORT uint32_t hbios_unicode_to_johab(uint32_t codepoint) {
    uint32_t idx, ucho, ujung, ujong;
    if (codepoint < UNICODE_HANGUL_BASE || codepoint > UNICODE_HANGUL_END) {
        return 0u;
    }
    idx   = codepoint - UNICODE_HANGUL_BASE;
    ujong = idx % UNICODE_JONG_COUNT;
    idx   = idx / UNICODE_JONG_COUNT;
    ujung = idx % UNICODE_JUNG_COUNT;
    ucho  = idx / UNICODE_JUNG_COUNT;
    if (ucho >= UNICODE_CHO_COUNT) {
        return 0u;
    }
    return pack_johab_raw(
        ucho + 2u,
        s_uni_to_johab_jung[ujung],
        s_uni_to_johab_jong[ujong]
    );
}

/* -------------------------------------------------------------------------
 * 3. 2-set (Dubeolsik) Hangul Jamo composition automaton exports
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t hbios_auto_compose_key_to_cho(uint32_t ascii_key) {
    uint32_t idx, kt;
    if (!is_ascii_letter(ascii_key)) {
        return 0u;
    }
    idx = ascii_key - 'A';
    kt  = s_type_tbl[idx];
    if (is_vowel_type(kt)) {
        return 0u;
    }
    return (uint32_t)(s_conv_tbl1[idx] >> 2);
}

WASM_EXPORT uint32_t hbios_auto_compose_key_to_jung(uint32_t ascii_key) {
    uint32_t idx, kt;
    if (!is_ascii_letter(ascii_key)) {
        return 0u;
    }
    idx = ascii_key - 'A';
    kt  = s_type_tbl[idx];
    if (!is_vowel_type(kt)) {
        return 0u;
    }
    return (uint32_t)(s_conv_tbl1[idx] >> 1);
}

WASM_EXPORT uint32_t hbios_auto_compose_key_to_jong(uint32_t ascii_key) {
    uint32_t idx, kt, code;
    if (!is_ascii_letter(ascii_key)) {
        return 0u;
    }
    idx = ascii_key - 'A';
    kt  = s_type_tbl[idx];
    if (is_vowel_type(kt) || kt == KEY_TYPE_FC) {
        return 0u;
    }
    code = s_conv_tbl2[idx] & 0x1Fu;
    return hbios_johab_is_valid_jong(code) ? code : 0u;
}

WASM_EXPORT uint32_t hbios_auto_reset(void) {
    clear_auto_fields();
    s_last_committed = 0u;
    return 0u;
}

WASM_EXPORT uint32_t hbios_auto_state(void) {
    return (uint32_t)s_auto_state;
}

WASM_EXPORT uint32_t hbios_auto_interim(void) {
    return current_interim_internal();
}

WASM_EXPORT uint32_t hbios_auto_last_committed(void) {
    return s_last_committed;
}

WASM_EXPORT uint32_t hbios_auto_flush(void) {
    return commit_current_and_clear();
}

/*
 * Feed one ASCII keystroke ('A'..'Z' or 'a'..'z' for 2-set Hangul Jamo).
 * Non-letter keys flush any active syllable and return it (or 0 if EMPTY).
 * When a letter key completes a previous syllable, returns that committed
 * 16-bit Johab word; otherwise returns 0 (check hbios_auto_interim()).
 */
WASM_EXPORT uint32_t hbios_auto_feed(uint32_t ascii_key) {
    uint32_t idx, kt, committed = 0u;
    uint32_t cho, jung, jong, comp;

    if (!is_ascii_letter(ascii_key)) {
        if (s_auto_state != HBIOS_STATE_EMPTY) {
            return commit_current_and_clear();
        }
        return 0u;
    }

    idx = ascii_key - 'A';
    kt  = s_type_tbl[idx];

    if (is_vowel_type(kt)) {
        jung = (uint32_t)(s_conv_tbl1[idx] >> 1);
        switch (s_auto_state) {
        case HBIOS_STATE_EMPTY:
            /* Standalone vowel syllable (cho = fill) */
            s_cho        = 0;
            s_jung       = (uint8_t)jung;
            s_jong       = 0;
            s_jung_base  = 0;
            s_auto_state = HBIOS_STATE_JUNG;
            break;

        case HBIOS_STATE_CHO:
            s_jung       = (uint8_t)jung;
            s_jong       = 0;
            s_jung_base  = 0;
            s_auto_state = HBIOS_STATE_JUNG;
            break;

        case HBIOS_STATE_JUNG:
            comp = find_comp_jung(s_jung, jung);
            if (comp != 0u) {
                s_jung_base  = s_jung;
                s_jung       = (uint8_t)comp;
                s_auto_state = HBIOS_STATE_JUNG_COMP;
            } else {
                committed    = commit_current_and_clear();
                s_jung       = (uint8_t)jung;
                s_auto_state = HBIOS_STATE_JUNG;
            }
            break;

        case HBIOS_STATE_JUNG_COMP:
            committed    = commit_current_and_clear();
            s_jung       = (uint8_t)jung;
            s_auto_state = HBIOS_STATE_JUNG;
            break;

        case HBIOS_STATE_JONG:
            /* Split final consonant into next syllable's Choseong (kb.asm Act7/Act8) */
            cho = s_jong_to_cho[s_jong & 0x1Fu];
            s_jong = 0;
            committed    = commit_current_and_clear();
            s_cho        = (uint8_t)cho;
            s_jung       = (uint8_t)jung;
            s_auto_state = HBIOS_STATE_JUNG;
            break;

        case HBIOS_STATE_JONG_COMP:
            /* Split compound jong: keep first as jong, second becomes next cho */
            cho    = s_jong_to_cho[s_jong_split & 0x1Fu];
            s_jong = s_jong_base;
            committed    = commit_current_and_clear();
            s_cho        = (uint8_t)cho;
            s_jung       = (uint8_t)jung;
            s_auto_state = HBIOS_STATE_JUNG;
            break;

        default:
            break;
        }
    } else {
        /* Consonant key */
        cho  = (uint32_t)(s_conv_tbl1[idx] >> 2);
        jong = (kt == KEY_TYPE_FC) ? 0u : (uint32_t)(s_conv_tbl2[idx] & 0x1Fu);
        if (jong != 0u && !hbios_johab_is_valid_jong(jong)) {
            jong = 0u;
        }

        switch (s_auto_state) {
        case HBIOS_STATE_EMPTY:
            s_cho        = (uint8_t)cho;
            s_auto_state = HBIOS_STATE_CHO;
            break;

        case HBIOS_STATE_CHO:
        case HBIOS_STATE_JONG_COMP:
            committed    = commit_current_and_clear();
            s_cho        = (uint8_t)cho;
            s_auto_state = HBIOS_STATE_CHO;
            break;

        case HBIOS_STATE_JUNG:
        case HBIOS_STATE_JUNG_COMP:
            if (s_cho != 0u && jong != 0u) {
                s_jong       = (uint8_t)jong;
                s_jong_base  = 0;
                s_jong_split = 0;
                s_auto_state = HBIOS_STATE_JONG;
            } else {
                /* Standalone vowel or FC-only consonant (dd/jj/bb) cannot be jong */
                committed    = commit_current_and_clear();
                s_cho        = (uint8_t)cho;
                s_auto_state = HBIOS_STATE_CHO;
            }
            break;

        case HBIOS_STATE_JONG:
            if (jong != 0u) {
                comp = find_comp_jong(s_jong, jong);
                if (comp != 0u) {
                    s_jong_base  = s_jong;
                    s_jong_split = (uint8_t)jong;
                    s_jong       = (uint8_t)comp;
                    s_auto_state = HBIOS_STATE_JONG_COMP;
                    break;
                }
            }
            committed    = commit_current_and_clear();
            s_cho        = (uint8_t)cho;
            s_auto_state = HBIOS_STATE_CHO;
            break;

        default:
            break;
        }
    }

    return committed;
}

/*
 * Backspace decomposition inside the composing syllable.
 * Returns 1 if the automaton consumed the backspace, 0 if buffer was EMPTY.
 */
WASM_EXPORT uint32_t hbios_auto_backspace(void) {
    switch (s_auto_state) {
    case HBIOS_STATE_EMPTY:
        return 0u;

    case HBIOS_STATE_CHO:
        clear_auto_fields();
        return 1u;

    case HBIOS_STATE_JUNG:
        s_jung      = 0;
        s_jung_base = 0;
        if (s_cho != 0u) {
            s_auto_state = HBIOS_STATE_CHO;
        } else {
            clear_auto_fields();
        }
        return 1u;

    case HBIOS_STATE_JUNG_COMP:
        s_jung       = s_jung_base ? s_jung_base : (uint8_t)find_decomp_jung_first(s_jung);
        s_jung_base  = 0;
        s_auto_state = HBIOS_STATE_JUNG;
        return 1u;

    case HBIOS_STATE_JONG:
        s_jong       = 0;
        s_jong_base  = 0;
        s_jong_split = 0;
        s_auto_state = is_comp_jung(s_jung) ? HBIOS_STATE_JUNG_COMP : HBIOS_STATE_JUNG;
        return 1u;

    case HBIOS_STATE_JONG_COMP:
        s_jong       = s_jong_base;
        s_jong_base  = 0;
        s_jong_split = 0;
        s_auto_state = HBIOS_STATE_JONG;
        return 1u;

    default:
        clear_auto_fields();
        return 0u;
    }
}

/* -------------------------------------------------------------------------
 * 4. Hangul/English, Ban/Jun, and Hanja mode toggle flags helpers (equ.inc)
 * ------------------------------------------------------------------------- */

WASM_EXPORT void hbios_mode_reset(void) {
    s_code_stat    = HBIOS_CODE_HANGEUL_MODE | HBIOS_CODE_CHAB;
    s_kb_stat      = HBIOS_KB_HAN_KEYIN_MODE;
    s_hj_stat      = HBIOS_HJ_LOADED;
    s_hj_menu_stat = 0;
}

WASM_EXPORT uint32_t hbios_mode_get_kbstat(void) {
    return (uint32_t)s_kb_stat;
}

WASM_EXPORT uint32_t hbios_mode_set_kbstat(uint32_t value) {
    s_kb_stat = (uint8_t)(value & 0xFFu);
    return (uint32_t)s_kb_stat;
}

WASM_EXPORT uint32_t hbios_mode_get_codestat(void) {
    return (uint32_t)s_code_stat;
}

WASM_EXPORT uint32_t hbios_mode_set_codestat(uint32_t value) {
    s_code_stat = (uint8_t)(value & 0xFFu);
    return (uint32_t)s_code_stat;
}

WASM_EXPORT uint32_t hbios_mode_get_hjstat(void) {
    return (uint32_t)s_hj_stat;
}

WASM_EXPORT uint32_t hbios_mode_set_hjstat(uint32_t value) {
    s_hj_stat = (uint8_t)(value & 0xFFu);
    return (uint32_t)s_hj_stat;
}

WASM_EXPORT uint32_t hbios_mode_get_hjmenustat(void) {
    return (uint32_t)s_hj_menu_stat;
}

/* ToggleHangEngInMode (kb.asm line 3246): xor [KbStat], HEStat */
WASM_EXPORT uint32_t hbios_mode_toggle_han_eng(void) {
    s_kb_stat ^= HBIOS_KB_HE_STAT;
    if ((s_kb_stat & HBIOS_KB_HE_STAT) == 0u && s_auto_state != HBIOS_STATE_EMPTY) {
        commit_current_and_clear();
    }
    return (s_kb_stat & HBIOS_KB_HE_STAT) ? 1u : 0u;
}

/* ToggleBanJun (kb.asm line 1342): toggle JJStat (half/full width) */
WASM_EXPORT uint32_t hbios_mode_toggle_ban_jun(void) {
    s_kb_stat ^= HBIOS_KB_JJ_STAT;
    return (s_kb_stat & HBIOS_KB_JJ_STAT) ? 1u : 0u;
}

/* Toggle HjModeEnable if HjLoaded is set (kb.asm lines 1487-1515) */
WASM_EXPORT uint32_t hbios_mode_toggle_hanja(void) {
    if ((s_hj_stat & HBIOS_HJ_LOADED) == 0u) {
        return 0u;
    }
    s_hj_stat ^= HBIOS_HJ_MODE_ENABLE;
    if ((s_hj_stat & HBIOS_HJ_MODE_ENABLE) == 0u) {
        s_hj_menu_stat &= (uint8_t)(~HBIOS_HJ_MENU_MODE);
    }
    return (s_hj_stat & HBIOS_HJ_MODE_ENABLE) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_mode_set_hanja_menu(uint32_t enable) {
    if (enable && (s_hj_stat & (HBIOS_HJ_LOADED | HBIOS_HJ_MODE_ENABLE)) ==
                  (HBIOS_HJ_LOADED | HBIOS_HJ_MODE_ENABLE)) {
        s_hj_menu_stat |= HBIOS_HJ_MENU_MODE;
    } else {
        s_hj_menu_stat &= (uint8_t)(~HBIOS_HJ_MENU_MODE);
    }
    return (s_hj_menu_stat & HBIOS_HJ_MENU_MODE) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_mode_is_hangul(void) {
    return (s_kb_stat & HBIOS_KB_HE_STAT) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_mode_is_hanja_enabled(void) {
    return ((s_hj_stat & (HBIOS_HJ_LOADED | HBIOS_HJ_MODE_ENABLE)) ==
            (HBIOS_HJ_LOADED | HBIOS_HJ_MODE_ENABLE)) ? 1u : 0u;
}

WASM_EXPORT uint32_t hbios_mode_is_johab(void) {
    return (s_code_stat & HBIOS_CODE_CHAB) ? 1u : 0u;
}
