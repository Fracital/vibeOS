/*
 * Standalone freestanding C -> WASM port of NT 5.1 ulib.dll core utility
 * helpers: BITVECTOR, ARGUMENT_LEXEMIZER classifier/tokenizer, TIMEINFO
 * calendar & DOS date/time pack/unpack, and deterministic buffer checksums.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/ulib/inc/bitvect.hxx
 *   base/fs/utils/ulib/src/bitvect.cxx
 *   base/fs/utils/ulib/inc/arg.hxx
 *   base/fs/utils/ulib/src/arg.cxx
 *   base/fs/utils/ulib/inc/timeinfo.hxx
 *   base/fs/utils/ulib/src/timeinfo.cxx
 *   base/fs/utils/ulib/inc/chkmsg.hxx
 *   base/fs/utils/ulib/src/chkmsg.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Constants grounded in NT 5.1 ulib.dll headers and sources
 * -------------------------------------------------------------------------- */

/* bitvect.hxx / bitvect.cxx: PT = ULONG (32-bit), InvalidBitCount = (PT)-1 */
#define ULIB_BV_BITS_PER_PT         32u
#define ULIB_BV_INDEX_SHIFT         5u
#define ULIB_BV_POS_MASK            31u
#define ULIB_BV_INVALID_BIT_COUNT   0xFFFFFFFFu
#define ULIB_BV_BIT_RESET           0u
#define ULIB_BV_BIT_SET             1u
#define ULIB_BV_MAX_PTS             256u /* 8192 bits max in static storage */

/* arg.cxx: CHARPOS_INCREMENT = 64 */
#define ULIB_ARG_CHARPOS_INCREMENT  64u
#define ULIB_ARG_MAX_TOKENS         128u
#define ULIB_IO_BUF_CAP             4096u
#define ULIB_ARG_SET_CAP            64u

/* Character classification flags matching ARGUMENT_LEXEMIZER sets */
#define ULIB_ARG_CHAR_WHITESPACE    0x00000001u
#define ULIB_ARG_CHAR_SWITCH        0x00000002u
#define ULIB_ARG_CHAR_SEPARATOR     0x00000004u
#define ULIB_ARG_CHAR_META          0x00000008u
#define ULIB_ARG_CHAR_MULTI_SWITCH  0x00000010u
#define ULIB_ARG_CHAR_START_QUOTE   0x00000020u
#define ULIB_ARG_CHAR_END_QUOTE     0x00000040u
#define ULIB_ARG_CHAR_COLON         0x00000080u

/* Lexeme kinds emitted by ulib_arg_lex_buffer */
#define ULIB_TOK_NONE               0u
#define ULIB_TOK_VALUE              1u
#define ULIB_TOK_SWITCH             2u
#define ULIB_TOK_QUOTED             3u
#define ULIB_TOK_MULTI_SWITCH       4u

/* --------------------------------------------------------------------------
 * Static lookup tables from NT 5.1 ulib sources
 * -------------------------------------------------------------------------- */

/* BITVECTOR::_BitsSetLookUp[256] from base/fs/utils/ulib/src/bitvect.cxx */
static const uint8_t g_bits_set_lookup[256] = {
    0, 1, 1, 2, 1, 2, 2, 3,
    1, 2, 2, 3, 2, 3, 3, 4,
    1, 2, 2, 3, 2, 3, 3, 4,
    2, 3, 3, 4, 3, 4, 4, 5,
    1, 2, 2, 3, 2, 3, 3, 4,
    2, 3, 3, 4, 3, 4, 4, 5,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    1, 2, 2, 3, 2, 3, 3, 4,
    2, 3, 3, 4, 3, 4, 4, 5,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    3, 4, 4, 5, 4, 5, 5, 6,
    4, 5, 5, 6, 5, 6, 6, 7,
    1, 2, 2, 3, 2, 3, 3, 4,
    2, 3, 3, 4, 3, 4, 4, 5,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    3, 4, 4, 5, 4, 5, 5, 6,
    4, 5, 5, 6, 5, 6, 6, 7,
    2, 3, 3, 4, 3, 4, 4, 5,
    3, 4, 4, 5, 4, 5, 5, 6,
    3, 4, 4, 5, 4, 5, 5, 6,
    4, 5, 5, 6, 5, 6, 6, 7,
    3, 4, 4, 5, 4, 5, 5, 6,
    4, 5, 5, 6, 5, 6, 6, 7,
    4, 5, 5, 6, 5, 6, 6, 7,
    5, 6, 6, 7, 6, 7, 7, 8
};

/* LeapYearDaysPrecedingMonth[13] from base/fs/utils/ulib/src/timeinfo.cxx */
static const uint16_t g_leap_days_preceding[13] = {
    0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366
};

/* NormalYearDaysPrecedingMonth[13] from base/fs/utils/ulib/src/timeinfo.cxx */
static const uint16_t g_norm_days_preceding[13] = {
    0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365
};

/* LeapYearDaysInMonth[12] from base/fs/utils/ulib/src/timeinfo.cxx */
static const uint16_t g_leap_days_in_month[12] = {
    31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
};

/* NormalYearDaysInMonth[12] from base/fs/utils/ulib/src/timeinfo.cxx */
static const uint16_t g_norm_days_in_month[12] = {
    31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
};

/* --------------------------------------------------------------------------
 * Static module state (no heap, stays off the 64 KiB wasm stack)
 * -------------------------------------------------------------------------- */

static uint8_t g_io_buf[ULIB_IO_BUF_CAP];

/* BITVECTOR state */
static uint32_t g_bv_words[ULIB_BV_MAX_PTS];
static uint32_t g_bv_pt_count = 1u;

/* ARGUMENT_LEXEMIZER state */
static uint8_t g_arg_switch_chars[ULIB_ARG_SET_CAP];
static uint32_t g_arg_switch_len;
static uint8_t g_arg_ws_chars[ULIB_ARG_SET_CAP];
static uint32_t g_arg_ws_len;
static uint8_t g_arg_sep_chars[ULIB_ARG_SET_CAP];
static uint32_t g_arg_sep_len;
static uint8_t g_arg_meta_chars[ULIB_ARG_SET_CAP];
static uint32_t g_arg_meta_len;
static uint8_t g_arg_multi_chars[ULIB_ARG_SET_CAP];
static uint32_t g_arg_multi_len;
static uint8_t g_arg_start_quote[ULIB_ARG_SET_CAP];
static uint32_t g_arg_start_quote_len;
static uint8_t g_arg_end_quote[ULIB_ARG_SET_CAP];
static uint32_t g_arg_end_quote_len;
static uint32_t g_arg_case_sensitive = 1u;
static uint32_t g_arg_allow_glomming = 0u;
static uint32_t g_arg_initialized = 0u;

static uint32_t g_tok_off[ULIB_ARG_MAX_TOKENS];
static uint32_t g_tok_len[ULIB_ARG_MAX_TOKENS];
static uint32_t g_tok_kind[ULIB_ARG_MAX_TOKENS];
static uint32_t g_tok_count;

/* Evaluation statistics */
static uint32_t g_stat_bv_ops;
static uint32_t g_stat_arg_lex_calls;
static uint32_t g_stat_arg_tokens;
static uint32_t g_stat_time_ops;
static uint32_t g_stat_chksm_ops;
static uint32_t g_stat_last_chksm;

/* --------------------------------------------------------------------------
 * Internal freestanding helpers (manual loops avoid memcpy/memset imports)
 * -------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void fill_words(uint32_t *dst, uint32_t count, uint32_t val) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = val;
    }
}

static uint32_t char_in_set(uint8_t ch, const uint8_t *set, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (set[i] == ch) {
            return 1u;
        }
    }
    return 0u;
}

static uint8_t ascii_to_lower(uint8_t ch) {
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') {
        return (uint8_t)(ch + 32u);
    }
    return ch;
}

static void ensure_arg_defaults(void) {
    if (g_arg_initialized) {
        return;
    }
    /* Defaults from ARGUMENT_LEXEMIZER::Initialize (arg.cxx):
     *   _SwitchChars = "/"
     *   _WhiteSpace  = " \t"
     *   _CaseSensitive = TRUE, _AllowGlomming = FALSE
     */
    g_arg_switch_chars[0] = (uint8_t)'/';
    g_arg_switch_len = 1u;
    g_arg_ws_chars[0] = (uint8_t)' ';
    g_arg_ws_chars[1] = (uint8_t)'\t';
    g_arg_ws_len = 2u;
    g_arg_sep_len = 0u;
    g_arg_meta_len = 0u;
    g_arg_multi_len = 0u;
    g_arg_start_quote[0] = (uint8_t)'"';
    g_arg_start_quote_len = 1u;
    g_arg_end_quote[0] = (uint8_t)'"';
    g_arg_end_quote_len = 1u;
    g_arg_case_sensitive = 1u;
    g_arg_allow_glomming = 0u;
    g_arg_initialized = 1u;
}

/* --------------------------------------------------------------------------
 * Buffer & stats exports
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ulib_get_io_buf_ptr(void) {
    return (uint32_t)(unsigned long)&g_io_buf[0];
}

WASM_EXPORT uint32_t ulib_get_io_buf_cap(void) {
    return ULIB_IO_BUF_CAP;
}

WASM_EXPORT void ulib_stats_reset(void) {
    g_stat_bv_ops = 0u;
    g_stat_arg_lex_calls = 0u;
    g_stat_arg_tokens = 0u;
    g_stat_time_ops = 0u;
    g_stat_chksm_ops = 0u;
    g_stat_last_chksm = 0u;
}

WASM_EXPORT uint32_t ulib_get_stat_bv_ops(void) {
    return g_stat_bv_ops;
}

WASM_EXPORT uint32_t ulib_get_stat_arg_lex_calls(void) {
    return g_stat_arg_lex_calls;
}

WASM_EXPORT uint32_t ulib_get_stat_arg_tokens(void) {
    return g_stat_arg_tokens;
}

WASM_EXPORT uint32_t ulib_get_stat_time_ops(void) {
    return g_stat_time_ops;
}

WASM_EXPORT uint32_t ulib_get_stat_chksm_ops(void) {
    return g_stat_chksm_ops;
}

WASM_EXPORT uint32_t ulib_get_stat_last_chksm(void) {
    return g_stat_last_chksm;
}

/* --------------------------------------------------------------------------
 * BITVECTOR helpers (base/fs/utils/ulib/src/bitvect.cxx)
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ulib_bv_init(uint32_t bit_size, uint32_t initial_value) {
    uint32_t pt_count;
    uint32_t fill_val;

    /* Minimum size is 1 PT (32 bits), rounded up to whole PTs. */
    if (bit_size == 0u) {
        pt_count = 1u;
    } else {
        pt_count = (bit_size + (ULIB_BV_BITS_PER_PT - 1u)) / ULIB_BV_BITS_PER_PT;
    }
    if (pt_count > ULIB_BV_MAX_PTS) {
        return 0u;
    }

    g_bv_pt_count = pt_count;
    fill_val = (initial_value == ULIB_BV_BIT_SET) ? 0xFFFFFFFFu : 0u;
    fill_words(g_bv_words, g_bv_pt_count, fill_val);
    g_stat_bv_ops++;
    return g_bv_pt_count * ULIB_BV_BITS_PER_PT;
}

WASM_EXPORT uint32_t ulib_bv_query_size(void) {
    return g_bv_pt_count * ULIB_BV_BITS_PER_PT;
}

WASM_EXPORT uint32_t ulib_bv_query_word(uint32_t pt_index) {
    if (pt_index >= g_bv_pt_count) {
        return 0u;
    }
    return g_bv_words[pt_index];
}

WASM_EXPORT void ulib_bv_set_all(void) {
    fill_words(g_bv_words, g_bv_pt_count, 0xFFFFFFFFu);
    g_stat_bv_ops++;
}

WASM_EXPORT void ulib_bv_reset_all(void) {
    fill_words(g_bv_words, g_bv_pt_count, 0u);
    g_stat_bv_ops++;
}

WASM_EXPORT uint32_t ulib_bv_is_bit_set(uint32_t index) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    if (index >= total) {
        return 0u;
    }
    return (g_bv_words[index >> ULIB_BV_INDEX_SHIFT] & (1u << (index & ULIB_BV_POS_MASK))) ? 1u : 0u;
}

WASM_EXPORT uint32_t ulib_bv_set_bit(uint32_t index) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    if (index >= total) {
        return 0u;
    }
    g_bv_words[index >> ULIB_BV_INDEX_SHIFT] |= (1u << (index & ULIB_BV_POS_MASK));
    g_stat_bv_ops++;
    return 1u;
}

WASM_EXPORT uint32_t ulib_bv_reset_bit(uint32_t index) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    if (index >= total) {
        return 0u;
    }
    g_bv_words[index >> ULIB_BV_INDEX_SHIFT] &= ~(1u << (index & ULIB_BV_POS_MASK));
    g_stat_bv_ops++;
    return 1u;
}

/* Matches BITVECTOR::SetBit(Index, Count) in bitvect.cxx */
WASM_EXPORT uint32_t ulib_bv_set_range(uint32_t index, uint32_t count) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    uint32_t end;
    uint32_t cur;

    if (index > total || count > total - index) {
        return 0u;
    }
    end = index + count;
    cur = index;

    while (cur < end && (cur & ULIB_BV_POS_MASK) != 0u) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] |= (1u << (cur & ULIB_BV_POS_MASK));
        cur++;
    }
    while (cur + ULIB_BV_BITS_PER_PT <= end) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] = 0xFFFFFFFFu;
        cur += ULIB_BV_BITS_PER_PT;
    }
    while (cur < end) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] |= (1u << (cur & ULIB_BV_POS_MASK));
        cur++;
    }
    g_stat_bv_ops++;
    return count;
}

/* Matches BITVECTOR::ResetBit(Index, Count) in bitvect.cxx */
WASM_EXPORT uint32_t ulib_bv_reset_range(uint32_t index, uint32_t count) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    uint32_t end;
    uint32_t cur;

    if (index > total || count > total - index) {
        return 0u;
    }
    end = index + count;
    cur = index;

    while (cur < end && (cur & ULIB_BV_POS_MASK) != 0u) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] &= ~(1u << (cur & ULIB_BV_POS_MASK));
        cur++;
    }
    while (cur + ULIB_BV_BITS_PER_PT <= end) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] = 0u;
        cur += ULIB_BV_BITS_PER_PT;
    }
    while (cur < end) {
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] &= ~(1u << (cur & ULIB_BV_POS_MASK));
        cur++;
    }
    g_stat_bv_ops++;
    return count;
}

/* Matches BITVECTOR::ToggleBit(Index, Count) in bitvect.cxx */
WASM_EXPORT uint32_t ulib_bv_toggle_range(uint32_t index, uint32_t count) {
    uint32_t total = g_bv_pt_count * ULIB_BV_BITS_PER_PT;
    uint32_t i;

    if (index > total || count > total - index) {
        return 0u;
    }
    for (i = 0u; i < count; i++) {
        uint32_t cur = index + i;
        g_bv_words[cur >> ULIB_BV_INDEX_SHIFT] ^= (1u << (cur & ULIB_BV_POS_MASK));
    }
    g_stat_bv_ops++;
    return count;
}

/* Matches BITVECTOR::ComputeCountSet() byte-table loop in bitvect.cxx */
WASM_EXPORT uint32_t ulib_bv_compute_count_set(void) {
    const uint8_t *bytes = (const uint8_t *)g_bv_words;
    uint32_t byte_count = g_bv_pt_count * 4u;
    uint32_t bits_set = 0u;
    uint32_t i;

    for (i = 0u; i < byte_count; i++) {
        bits_set += (uint32_t)g_bits_set_lookup[bytes[i]];
    }
    g_stat_bv_ops++;
    return bits_set;
}

WASM_EXPORT uint32_t ulib_bv_invalid_count(void) {
    return ULIB_BV_INVALID_BIT_COUNT;
}

/* --------------------------------------------------------------------------
 * ARGUMENT_LEXEMIZER helpers (base/fs/utils/ulib/src/arg.cxx)
 * -------------------------------------------------------------------------- */

WASM_EXPORT void ulib_arg_reset(void) {
    zero_bytes(g_arg_switch_chars, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_ws_chars, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_sep_chars, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_meta_chars, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_multi_chars, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_start_quote, ULIB_ARG_SET_CAP);
    zero_bytes(g_arg_end_quote, ULIB_ARG_SET_CAP);
    g_arg_initialized = 0u;
    g_tok_count = 0u;
    ensure_arg_defaults();
}

static uint32_t copy_set_from_io(uint8_t *dst, uint32_t len) {
    uint32_t n = len;
    uint32_t i;
    if (n > ULIB_IO_BUF_CAP) {
        n = ULIB_IO_BUF_CAP;
    }
    if (n > ULIB_ARG_SET_CAP) {
        n = ULIB_ARG_SET_CAP;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = g_io_buf[i];
    }
    return n;
}

WASM_EXPORT uint32_t ulib_arg_set_switches_from_io(uint32_t len) {
    ensure_arg_defaults();
    g_arg_switch_len = copy_set_from_io(g_arg_switch_chars, len);
    return g_arg_switch_len;
}

WASM_EXPORT uint32_t ulib_arg_set_separators_from_io(uint32_t len) {
    ensure_arg_defaults();
    g_arg_sep_len = copy_set_from_io(g_arg_sep_chars, len);
    return g_arg_sep_len;
}

WASM_EXPORT uint32_t ulib_arg_set_meta_from_io(uint32_t len) {
    ensure_arg_defaults();
    g_arg_meta_len = copy_set_from_io(g_arg_meta_chars, len);
    return g_arg_meta_len;
}

WASM_EXPORT uint32_t ulib_arg_set_multi_from_io(uint32_t len) {
    ensure_arg_defaults();
    g_arg_multi_len = copy_set_from_io(g_arg_multi_chars, len);
    return g_arg_multi_len;
}

WASM_EXPORT void ulib_arg_set_case_sensitive(uint32_t flag) {
    ensure_arg_defaults();
    g_arg_case_sensitive = flag ? 1u : 0u;
}

WASM_EXPORT void ulib_arg_set_allow_glomming(uint32_t flag) {
    ensure_arg_defaults();
    g_arg_allow_glomming = flag ? 1u : 0u;
}

WASM_EXPORT uint32_t ulib_arg_classify_char(uint32_t ch_val) {
    uint8_t ch = (uint8_t)(ch_val & 0xFFu);
    uint32_t mask = 0u;

    ensure_arg_defaults();

    if (char_in_set(ch, g_arg_ws_chars, g_arg_ws_len)) {
        mask |= ULIB_ARG_CHAR_WHITESPACE;
        mask |= ULIB_ARG_CHAR_SEPARATOR;
    }
    if (char_in_set(ch, g_arg_switch_chars, g_arg_switch_len)) {
        mask |= ULIB_ARG_CHAR_SWITCH;
        mask |= ULIB_ARG_CHAR_SEPARATOR;
    }
    if (char_in_set(ch, g_arg_sep_chars, g_arg_sep_len)) {
        mask |= ULIB_ARG_CHAR_SEPARATOR;
    }
    if (char_in_set(ch, g_arg_meta_chars, g_arg_meta_len)) {
        mask |= ULIB_ARG_CHAR_META;
    }
    if (char_in_set(ch, g_arg_multi_chars, g_arg_multi_len)) {
        mask |= ULIB_ARG_CHAR_MULTI_SWITCH;
    }
    if (char_in_set(ch, g_arg_start_quote, g_arg_start_quote_len)) {
        mask |= ULIB_ARG_CHAR_START_QUOTE;
        mask |= ULIB_ARG_CHAR_SEPARATOR;
    }
    if (char_in_set(ch, g_arg_end_quote, g_arg_end_quote_len)) {
        mask |= ULIB_ARG_CHAR_END_QUOTE;
    }
    if (ch == (uint8_t)':') {
        mask |= ULIB_ARG_CHAR_COLON;
    }
    return mask;
}

WASM_EXPORT uint32_t ulib_arg_lex_buffer(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t n = (len <= ULIB_IO_BUF_CAP) ? len : ULIB_IO_BUF_CAP;

    ensure_arg_defaults();
    g_tok_count = 0u;
    g_stat_arg_lex_calls++;

    while (pos < n && g_tok_count < ULIB_ARG_MAX_TOKENS) {
        uint8_t ch = g_io_buf[pos];
        uint32_t start;
        uint32_t kind = ULIB_TOK_VALUE;

        if (char_in_set(ch, g_arg_ws_chars, g_arg_ws_len)) {
            pos++;
            continue;
        }

        if (char_in_set(ch, g_arg_start_quote, g_arg_start_quote_len)) {
            pos++;
            start = pos;
            kind = ULIB_TOK_QUOTED;
            while (pos < n) {
                if (char_in_set(g_io_buf[pos], g_arg_meta_chars, g_arg_meta_len) && (pos + 1u) < n) {
                    pos += 2u;
                    continue;
                }
                if (char_in_set(g_io_buf[pos], g_arg_end_quote, g_arg_end_quote_len)) {
                    break;
                }
                pos++;
            }
            g_tok_off[g_tok_count] = start;
            g_tok_len[g_tok_count] = pos - start;
            g_tok_kind[g_tok_count] = kind;
            g_tok_count++;
            if (pos < n) {
                pos++;
            }
            continue;
        }

        if (char_in_set(ch, g_arg_switch_chars, g_arg_switch_len)) {
            start = pos;
            pos++;
            kind = ULIB_TOK_SWITCH;
            while (pos < n) {
                uint8_t c2 = g_io_buf[pos];
                if (char_in_set(c2, g_arg_ws_chars, g_arg_ws_len) ||
                    char_in_set(c2, g_arg_sep_chars, g_arg_sep_len)) {
                    break;
                }
                if (g_arg_allow_glomming &&
                    char_in_set(c2, g_arg_switch_chars, g_arg_switch_len)) {
                    break;
                }
                pos++;
            }
            if ((pos - start) > 2u && g_arg_multi_len > 0u) {
                uint32_t k;
                uint32_t all_multi = 1u;
                for (k = start + 1u; k < pos; k++) {
                    if (!char_in_set(g_io_buf[k], g_arg_multi_chars, g_arg_multi_len)) {
                        all_multi = 0u;
                        break;
                    }
                }
                if (all_multi) {
                    kind = ULIB_TOK_MULTI_SWITCH;
                }
            }
            g_tok_off[g_tok_count] = start;
            g_tok_len[g_tok_count] = pos - start;
            g_tok_kind[g_tok_count] = kind;
            g_tok_count++;
            continue;
        }

        start = pos;
        while (pos < n) {
            uint8_t c2 = g_io_buf[pos];
            if (char_in_set(c2, g_arg_meta_chars, g_arg_meta_len) && (pos + 1u) < n) {
                pos += 2u;
                continue;
            }
            if (char_in_set(c2, g_arg_ws_chars, g_arg_ws_len) ||
                char_in_set(c2, g_arg_sep_chars, g_arg_sep_len) ||
                char_in_set(c2, g_arg_start_quote, g_arg_start_quote_len)) {
                break;
            }
            if (g_arg_allow_glomming &&
                char_in_set(c2, g_arg_switch_chars, g_arg_switch_len)) {
                break;
            }
            pos++;
        }
        g_tok_off[g_tok_count] = start;
        g_tok_len[g_tok_count] = pos - start;
        g_tok_kind[g_tok_count] = kind;
        g_tok_count++;
    }

    g_stat_arg_tokens += g_tok_count;
    return g_tok_count;
}

WASM_EXPORT uint32_t ulib_arg_get_token_count(void) {
    return g_tok_count;
}

WASM_EXPORT uint32_t ulib_arg_get_token_offset(uint32_t index) {
    if (index >= g_tok_count) {
        return 0u;
    }
    return g_tok_off[index];
}

WASM_EXPORT uint32_t ulib_arg_get_token_length(uint32_t index) {
    if (index >= g_tok_count) {
        return 0u;
    }
    return g_tok_len[index];
}

WASM_EXPORT uint32_t ulib_arg_get_token_kind(uint32_t index) {
    if (index >= g_tok_count) {
        return ULIB_TOK_NONE;
    }
    return g_tok_kind[index];
}

WASM_EXPORT uint32_t ulib_arg_match_token(uint32_t tok_index, uint32_t pat_off, uint32_t pat_len) {
    uint32_t t_off;
    uint32_t t_len;
    uint32_t i;

    ensure_arg_defaults();
    if (tok_index >= g_tok_count) {
        return 0u;
    }
    if (pat_off > ULIB_IO_BUF_CAP || pat_len > ULIB_IO_BUF_CAP - pat_off) {
        return 0u;
    }

    t_off = g_tok_off[tok_index];
    t_len = g_tok_len[tok_index];
    if (t_len != pat_len) {
        return 0u;
    }
    for (i = 0u; i < t_len; i++) {
        uint8_t a = g_io_buf[t_off + i];
        uint8_t b = g_io_buf[pat_off + i];
        if (!g_arg_case_sensitive) {
            a = ascii_to_lower(a);
            b = ascii_to_lower(b);
        }
        if (a != b) {
            return 0u;
        }
    }
    return 1u;
}

/* --------------------------------------------------------------------------
 * TIMEINFO & DOS date/time helpers (base/fs/utils/ulib/src/timeinfo.cxx)
 * -------------------------------------------------------------------------- */

/* Matches TIMEINFO::IsLeapYear in timeinfo.hxx */
WASM_EXPORT uint32_t ulib_time_is_leap_year(uint32_t year) {
    g_stat_time_ops++;
    if (((year % 400u) == 0u) || (((year % 100u) != 0u) && ((year % 4u) == 0u))) {
        return 1u;
    }
    return 0u;
}

/* Matches TIMEINFO::QueryDaysInYear in timeinfo.cxx */
WASM_EXPORT uint32_t ulib_time_days_in_year(uint32_t year) {
    if (ulib_time_is_leap_year(year)) {
        return (uint32_t)g_leap_days_preceding[12];
    }
    return (uint32_t)g_norm_days_preceding[12];
}

/*
 * Uses LeapYearDaysInMonth / NormalYearDaysInMonth from timeinfo.cxx.
 * Note: NT 5.1 timeinfo.cxx indexed these tables by wMonth (1-based) instead
 * of wMonth - 1; this port bounds-checks 1..12 and indexes month - 1.
 */
WASM_EXPORT uint32_t ulib_time_days_in_month(uint32_t year, uint32_t month) {
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (ulib_time_is_leap_year(year)) {
        return (uint32_t)g_leap_days_in_month[month - 1u];
    }
    return (uint32_t)g_norm_days_in_month[month - 1u];
}

/*
 * Uses LeapYearDaysPrecedingMonth / NormalYearDaysPrecedingMonth from timeinfo.cxx.
 * Returns 1-based day offset within the year, or 0 if date is out of range.
 */
WASM_EXPORT uint32_t ulib_time_day_offset(uint32_t year, uint32_t month, uint32_t day) {
    uint32_t dim;
    uint32_t preceding;

    if (month < 1u || month > 12u) {
        return 0u;
    }
    dim = ulib_time_days_in_month(year, month);
    if (day < 1u || day > dim) {
        return 0u;
    }
    if (ulib_time_is_leap_year(year)) {
        preceding = (uint32_t)g_leap_days_preceding[month - 1u];
    } else {
        preceding = (uint32_t)g_norm_days_preceding[month - 1u];
    }
    return preceding + day;
}

/* FAT / MS-DOS 16-bit packed date: [15:9] year-1980, [8:5] month, [4:0] day */
WASM_EXPORT uint32_t ulib_dos_date_pack(uint32_t year, uint32_t month, uint32_t day) {
    uint32_t dim;
    if (year < 1980u || year > 2107u) {
        return 0u;
    }
    dim = ulib_time_days_in_month(year, month);
    if (dim == 0u || day < 1u || day > dim) {
        return 0u;
    }
    return ((year - 1980u) << 9u) | (month << 5u) | day;
}

WASM_EXPORT uint32_t ulib_dos_date_year(uint32_t packed) {
    return 1980u + ((packed >> 9u) & 0x7Fu);
}

WASM_EXPORT uint32_t ulib_dos_date_month(uint32_t packed) {
    return (packed >> 5u) & 0x0Fu;
}

WASM_EXPORT uint32_t ulib_dos_date_day(uint32_t packed) {
    return packed & 0x1Fu;
}

/* FAT / MS-DOS 16-bit packed time: [15:11] hour, [10:5] minute, [4:0] second/2 */
WASM_EXPORT uint32_t ulib_dos_time_pack(uint32_t hour, uint32_t minute, uint32_t second) {
    g_stat_time_ops++;
    if (hour > 23u || minute > 59u || second > 59u) {
        return 0u;
    }
    return (hour << 11u) | (minute << 5u) | (second >> 1u);
}

WASM_EXPORT uint32_t ulib_dos_time_hour(uint32_t packed) {
    return (packed >> 11u) & 0x1Fu;
}

WASM_EXPORT uint32_t ulib_dos_time_minute(uint32_t packed) {
    return (packed >> 5u) & 0x3Fu;
}

WASM_EXPORT uint32_t ulib_dos_time_second(uint32_t packed) {
    return (packed & 0x1Fu) << 1u;
}

/* --------------------------------------------------------------------------
 * Deterministic checksum helpers (32-bit only, zero imports)
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ulib_chksm_sum32(uint32_t len) {
    uint32_t n = (len <= ULIB_IO_BUF_CAP) ? len : ULIB_IO_BUF_CAP;
    uint32_t sum = 0u;
    uint32_t i;

    for (i = 0u; i < n; i++) {
        sum += (uint32_t)g_io_buf[i];
    }
    g_stat_chksm_ops++;
    g_stat_last_chksm = sum;
    return sum;
}

WASM_EXPORT uint32_t ulib_chksm_xor32(uint32_t len) {
    uint32_t n = (len <= ULIB_IO_BUF_CAP) ? len : ULIB_IO_BUF_CAP;
    uint32_t acc = 0u;
    uint32_t i;

    for (i = 0u; i < n; i++) {
        acc ^= ((uint32_t)g_io_buf[i]) << ((i & 3u) * 8u);
    }
    g_stat_chksm_ops++;
    g_stat_last_chksm = acc;
    return acc;
}

WASM_EXPORT uint32_t ulib_chksm_crc32(uint32_t len) {
    uint32_t n = (len <= ULIB_IO_BUF_CAP) ? len : ULIB_IO_BUF_CAP;
    uint32_t crc = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t bit;

    for (i = 0u; i < n; i++) {
        crc ^= (uint32_t)g_io_buf[i];
        for (bit = 0u; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1u) ^ 0xEDB88320u;
            } else {
                crc >>= 1u;
            }
        }
    }
    crc ^= 0xFFFFFFFFu;
    g_stat_chksm_ops++;
    g_stat_last_chksm = crc;
    return crc;
}

WASM_EXPORT uint32_t ulib_chksm_bitvec(void) {
    uint32_t crc = 0xFFFFFFFFu;
    const uint8_t *bytes = (const uint8_t *)g_bv_words;
    uint32_t byte_count = g_bv_pt_count * 4u;
    uint32_t i;
    uint32_t bit;

    for (i = 0u; i < byte_count; i++) {
        crc ^= (uint32_t)bytes[i];
        for (bit = 0u; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1u) ^ 0xEDB88320u;
            } else {
                crc >>= 1u;
            }
        }
    }
    crc ^= 0xFFFFFFFFu;
    g_stat_chksm_ops++;
    g_stat_last_chksm = crc;
    return crc;
}
