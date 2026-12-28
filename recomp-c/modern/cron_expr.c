/*
 * Standalone freestanding wasm32 5-field POSIX/Vixie cron expression parser,
 * validator, matcher, formatter, and next/prev-fire-time calculator.
 *
 * Backing library: taskschd.dll / schedule trigger engine.
 *
 * Specifications:
 *   - 5-field cron:
 *       minute: 0-59
 *       hour:   0-23
 *       dom:    1-31
 *       month:  1-12 (names JAN-DEC, case-insensitive)
 *       dow:    0-7  (7 normalized to 0 = Sunday; names SUN-SAT, case-insensitive)
 *   - Operators: *, ranges a-b, steps (star/s, a-b/s, a/s), comma-separated lists
 *   - Macros (case-insensitive):
 *       @yearly, @annually, @monthly, @weekly, @daily, @midnight, @hourly
 *   - Vixie cron DOM/DOW semantics:
 *       When both DOM and DOW are restricted (neither is wildcard), a date
 *       matches if DOM matches OR DOW matches.
 *       When either or both are wildcard, a date matches if DOM matches AND
 *       DOW matches.
 *   - Howard Hinnant proleptic Gregorian calendar math (days_from_civil /
 *     civil_from_days) with UTC Unix timestamps (int64_t seconds).
 *   - Fast field-skipping next_fire / prev_fire over a full 400-year Gregorian
 *     cycle, skipping non-existent dates (e.g. Feb 30, non-leap Feb 29, Apr 31).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit character parameters callable from JS wasm use uint8_t.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Status / error codes ---- */

#define CRON_OK                 0
#define CRON_ERR_NULL           (-1)
#define CRON_ERR_EMPTY          (-2)
#define CRON_ERR_SYNTAX         (-3)
#define CRON_ERR_RANGE          (-4)
#define CRON_ERR_STEP           (-5)
#define CRON_ERR_NAME           (-6)
#define CRON_ERR_MACRO          (-7)
#define CRON_ERR_EXTRA_FIELDS   (-8)
#define CRON_ERR_MISSING_FIELDS (-9)
#define CRON_ERR_NO_MATCH       (-10)
#define CRON_ERR_BUFFER_SMALL   (-11)
#define CRON_ERR_OVERFLOW       (-12)

/* ---- Expression flags ---- */

#define CRON_FLAG_VALID         0x01u
#define CRON_FLAG_MACRO         0x02u

/* ---- Field bounds ---- */

#define CRON_MIN_MINUTE         0u
#define CRON_MAX_MINUTE         59u
#define CRON_MIN_HOUR           0u
#define CRON_MAX_HOUR           23u
#define CRON_MIN_DOM            1u
#define CRON_MAX_DOM            31u
#define CRON_MIN_MONTH          1u
#define CRON_MAX_MONTH          12u
#define CRON_MIN_DOW            0u
#define CRON_MAX_DOW            7u

/* Full-field bitmasks */
#define CRON_MASK_ALL_MINUTES   0x0FFFFFFFFFFFFFFFULL /* bits 0..59 */
#define CRON_MASK_ALL_HOURS     0x00FFFFFFu           /* bits 0..23 */
#define CRON_MASK_ALL_DOM       0xFFFFFFFEu           /* bits 1..31 */
#define CRON_MASK_ALL_MONTHS    0x00001FFEu           /* bits 1..12 */
#define CRON_MASK_ALL_DOW       0x0000007Fu           /* bits 0..6  */

/* Maximum integer accepted while parsing a numeric token */
#define CRON_MAX_TOKEN_NUM      999999u

/* Gregorian calendar cycle length in years */
#define CRON_SEARCH_MAX_YEARS   400

/* Scratch buffer capacity for JS/wasm interop */
#define CRON_SCRATCH_CAP        1024u

/* ---- Compiled cron expression ---- */

typedef struct CRON_EXPR {
    uint64_t minutes;   /* bits 0..59 */
    uint32_t hours;     /* bits 0..23 */
    uint32_t dom;       /* bits 1..31 */
    uint32_t months;    /* bits 1..12 */
    uint32_t dow;       /* bits 0..6 (0 = Sunday, 7 normalized to 0) */
    uint8_t  dom_star;  /* 1 if DOM field used wildcard '*' */
    uint8_t  dow_star;  /* 1 if DOW field used wildcard '*' */
    uint8_t  flags;     /* CRON_FLAG_* */
    uint8_t  reserved;
} CRON_EXPR;

/* ---- Static state & scratch buffer ---- */

static CRON_EXPR g_cron_default_expr;
static uint8_t   g_cron_scratch[CRON_SCRATCH_CAP];

/* ---- Static lookup tables ---- */

static const uint8_t g_month_names[12][3] = {
    { 'J', 'A', 'N' }, { 'F', 'E', 'B' }, { 'M', 'A', 'R' },
    { 'A', 'P', 'R' }, { 'M', 'A', 'Y' }, { 'J', 'U', 'N' },
    { 'J', 'U', 'L' }, { 'A', 'U', 'G' }, { 'S', 'E', 'P' },
    { 'O', 'C', 'T' }, { 'N', 'O', 'V' }, { 'D', 'E', 'C' }
};

static const uint8_t g_dow_names[7][3] = {
    { 'S', 'U', 'N' }, { 'M', 'O', 'N' }, { 'T', 'U', 'E' },
    { 'W', 'E', 'D' }, { 'T', 'H', 'U' }, { 'F', 'R', 'I' },
    { 'S', 'A', 'T' }
};

/* Maximum valid day-of-month across all Gregorian years (Feb = 29). */
static const uint8_t g_month_max_days[13] = {
    0u, 31u, 29u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
};

/* ---- Internal freestanding helpers ---- */

INTERNAL void cron_zero_expr(CRON_EXPR *e) {
    uint8_t *p = (uint8_t *)e;
    uint32_t i;
    for (i = 0; i < (uint32_t)sizeof(CRON_EXPR); ++i) {
        p[i] = 0u;
    }
}

INTERNAL uint8_t cron_is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

INTERNAL uint8_t cron_is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

INTERNAL uint8_t cron_is_alpha(uint8_t c) {
    return ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) ? 1u : 0u;
}

INTERNAL uint8_t cron_to_upper(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - ('a' - 'A'));
    }
    return c;
}

INTERNAL int32_t cron_str_eq_ci_lit(const uint8_t *s, uint32_t len,
                                    const uint8_t *lit, uint32_t lit_len) {
    uint32_t i;
    if (len != lit_len) {
        return 0;
    }
    for (i = 0; i < len; ++i) {
        if (cron_to_upper(s[i]) != cron_to_upper(lit[i])) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int64_t cron_floor_div_i64(int64_t a, int64_t b) {
    int64_t q = a / b;
    int64_t r = a % b;
    if (r != 0 && ((r < 0) != (b < 0))) {
        q -= 1;
    }
    return q;
}

/* ---- Howard Hinnant proleptic Gregorian calendar math ---- */

INTERNAL int64_t cron_days_from_civil(int64_t y, uint32_t m, uint32_t d) {
    int64_t era;
    uint64_t yoe;
    uint64_t doy;
    uint64_t doe;
    uint64_t mp;

    y -= (m <= 2u) ? 1 : 0;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = (uint64_t)(y - era * 400);
    mp = (uint64_t)(m + (m > 2u ? (uint32_t)-3 : 9u));
    doy = (153u * mp + 2u) / 5u + (uint64_t)d - 1u;
    doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
    return era * 146097LL + (int64_t)doe - 719468LL;
}

INTERNAL void cron_civil_from_days(int64_t z, int64_t *out_y,
                                   uint32_t *out_m, uint32_t *out_d) {
    int64_t era;
    uint64_t doe;
    uint64_t yoe;
    int64_t y;
    uint64_t doy;
    uint64_t mp;
    uint32_t d;
    uint32_t m;

    z += 719468LL;
    era = (z >= 0 ? z : z - 146096LL) / 146097LL;
    doe = (uint64_t)(z - era * 146097LL);
    yoe = (doe - doe / 1460u + doe / 36524u - doe / 146096u) / 365u;
    y = (int64_t)yoe + era * 400LL;
    doy = doe - (365u * yoe + yoe / 4u - yoe / 100u);
    mp = (5u * doy + 2u) / 153u;
    d = (uint32_t)(doy - (153u * mp + 2u) / 5u + 1u);
    m = (uint32_t)(mp + (mp < 10u ? 3u : (uint64_t)-9));
    y += (m <= 2u) ? 1 : 0;

    *out_y = y;
    *out_m = m;
    *out_d = d;
}

INTERNAL uint32_t cron_is_leap_year(int64_t y) {
    if ((y % 4) != 0) {
        return 0u;
    }
    if ((y % 100) != 0) {
        return 1u;
    }
    return ((y % 400) == 0) ? 1u : 0u;
}

INTERNAL uint32_t cron_days_in_month(int64_t y, uint32_t m) {
    if (m < 1u || m > 12u) {
        return 0u;
    }
    if (m == 2u) {
        return cron_is_leap_year(y) ? 29u : 28u;
    }
    return g_month_max_days[m];
}

/* 0 = Sunday, 1 = Monday, ..., 6 = Saturday. Unix epoch 1970-01-01 = 4 (Thursday). */
INTERNAL uint32_t cron_weekday_from_days(int64_t z) {
    return (uint32_t)(z >= -4 ? (z + 4) % 7 : (z + 5) % 7 + 6);
}

/* ---- Token / field parsing helpers ---- */

INTERNAL int32_t cron_lookup_name(const uint8_t *s, uint32_t len, uint32_t field_idx,
                                  uint32_t *out_val) {
    uint32_t i;
    if (len != 3u) {
        return CRON_ERR_NAME;
    }
    if (field_idx == 3u) {
        for (i = 0; i < 12u; ++i) {
            if (cron_to_upper(s[0]) == g_month_names[i][0] &&
                cron_to_upper(s[1]) == g_month_names[i][1] &&
                cron_to_upper(s[2]) == g_month_names[i][2]) {
                *out_val = i + 1u;
                return CRON_OK;
            }
        }
        return CRON_ERR_NAME;
    }
    if (field_idx == 4u) {
        for (i = 0; i < 7u; ++i) {
            if (cron_to_upper(s[0]) == g_dow_names[i][0] &&
                cron_to_upper(s[1]) == g_dow_names[i][1] &&
                cron_to_upper(s[2]) == g_dow_names[i][2]) {
                *out_val = i;
                return CRON_OK;
            }
        }
        return CRON_ERR_NAME;
    }
    return CRON_ERR_NAME;
}

INTERNAL int32_t cron_parse_uint(const uint8_t *s, uint32_t len,
                                 uint32_t *pos, uint32_t *out_val) {
    uint32_t p = *pos;
    uint32_t v = 0u;
    uint32_t digits = 0u;

    while (p < len && cron_is_digit(s[p])) {
        uint32_t d = (uint32_t)(s[p] - '0');
        if (v > (CRON_MAX_TOKEN_NUM - d) / 10u) {
            return CRON_ERR_OVERFLOW;
        }
        v = v * 10u + d;
        ++p;
        ++digits;
    }
    if (digits == 0u) {
        return CRON_ERR_SYNTAX;
    }
    *pos = p;
    *out_val = v;
    return CRON_OK;
}

INTERNAL int32_t cron_parse_value(const uint8_t *s, uint32_t len,
                                  uint32_t *pos, uint32_t field_idx,
                                  uint32_t min_val, uint32_t max_val,
                                  uint32_t *out_val) {
    uint32_t p = *pos;
    int32_t rc;
    uint32_t v = 0u;

    if (p >= len) {
        return CRON_ERR_SYNTAX;
    }

    if (cron_is_alpha(s[p])) {
        uint32_t start = p;
        while (p < len && cron_is_alpha(s[p])) {
            ++p;
        }
        rc = cron_lookup_name(s + start, p - start, field_idx, &v);
        if (rc != CRON_OK) {
            return rc;
        }
        *pos = p;
        *out_val = v;
        return CRON_OK;
    }

    if (cron_is_digit(s[p])) {
        rc = cron_parse_uint(s, len, &p, &v);
        if (rc != CRON_OK) {
            return rc;
        }
        if (v < min_val || v > max_val) {
            return CRON_ERR_RANGE;
        }
        *pos = p;
        *out_val = v;
        return CRON_OK;
    }

    return CRON_ERR_SYNTAX;
}

INTERNAL void cron_set_range_bits(uint64_t *mask, uint32_t lo, uint32_t hi,
                                  uint32_t step, uint32_t field_idx) {
    uint32_t v;
    for (v = lo; v <= hi; v += step) {
        uint32_t bit = v;
        if (field_idx == 4u && bit == 7u) {
            bit = 0u;
        }
        *mask |= (1ULL << bit);
        /* Guard against unsigned wrap if step is large */
        if (hi - v < step) {
            break;
        }
    }
}

INTERNAL int32_t cron_parse_field(const uint8_t *s, uint32_t len,
                                  uint32_t field_idx,
                                  uint32_t min_val, uint32_t max_val,
                                  uint64_t *out_mask, uint8_t *out_star) {
    uint32_t p = 0u;
    uint64_t mask = 0ULL;
    uint8_t is_star = 0u;

    if (len == 0u) {
        return CRON_ERR_EMPTY;
    }

    for (;;) {
        uint32_t lo = min_val;
        uint32_t hi = (field_idx == 4u) ? 6u : max_val;
        uint32_t step = 1u;
        uint8_t has_star = 0u;
        int32_t rc;

        if (p >= len) {
            return CRON_ERR_SYNTAX;
        }

        if (s[p] == '*') {
            has_star = 1u;
            is_star = 1u;
            ++p;
            /* Wildcard covers 0..6 for dow, min_val..max_val otherwise. */
            lo = min_val;
            hi = (field_idx == 4u) ? 6u : max_val;
        } else {
            rc = cron_parse_value(s, len, &p, field_idx, min_val, max_val, &lo);
            if (rc != CRON_OK) {
                return rc;
            }
            if (p < len && s[p] == '-') {
                ++p;
                rc = cron_parse_value(s, len, &p, field_idx, min_val, max_val, &hi);
                if (rc != CRON_OK) {
                    return rc;
                }
                if (lo > hi) {
                    return CRON_ERR_RANGE;
                }
            } else {
                hi = lo;
            }
        }

        if (p < len && s[p] == '/') {
            ++p;
            if (p >= len || !cron_is_digit(s[p])) {
                return CRON_ERR_STEP;
            }
            rc = cron_parse_uint(s, len, &p, &step);
            if (rc != CRON_OK) {
                return rc;
            }
            if (step == 0u || step > (max_val + 1u)) {
                return CRON_ERR_STEP;
            }
            /* Vixie cron: single value with step "a/s" means "a-max/s". */
            if (!has_star && hi == lo) {
                hi = (field_idx == 4u) ? 6u : max_val;
            }
        }

        cron_set_range_bits(&mask, lo, hi, step, field_idx);

        if (p >= len) {
            break;
        }
        if (s[p] != ',') {
            return CRON_ERR_SYNTAX;
        }
        ++p;
    }

    if (mask == 0ULL) {
        return CRON_ERR_SYNTAX;
    }
    *out_mask = mask;
    if (out_star != NULL) {
        *out_star = is_star;
    }
    return CRON_OK;
}

INTERNAL int32_t cron_apply_macro(const uint8_t *s, uint32_t len, CRON_EXPR *out) {
    static const uint8_t m_yearly[]   = { '@', 'y', 'e', 'a', 'r', 'l', 'y' };
    static const uint8_t m_annually[] = { '@', 'a', 'n', 'n', 'u', 'a', 'l', 'l', 'y' };
    static const uint8_t m_monthly[]  = { '@', 'm', 'o', 'n', 't', 'h', 'l', 'y' };
    static const uint8_t m_weekly[]   = { '@', 'w', 'e', 'e', 'k', 'l', 'y' };
    static const uint8_t m_daily[]    = { '@', 'd', 'a', 'i', 'l', 'y' };
    static const uint8_t m_midnight[] = { '@', 'm', 'i', 'd', 'n', 'i', 'g', 'h', 't' };
    static const uint8_t m_hourly[]   = { '@', 'h', 'o', 'u', 'r', 'l', 'y' };

    cron_zero_expr(out);

    if (cron_str_eq_ci_lit(s, len, m_yearly, (uint32_t)sizeof(m_yearly)) ||
        cron_str_eq_ci_lit(s, len, m_annually, (uint32_t)sizeof(m_annually))) {
        out->minutes  = (1ULL << 0);
        out->hours    = (1u << 0);
        out->dom      = (1u << 1);
        out->months   = (1u << 1);
        out->dow      = CRON_MASK_ALL_DOW;
        out->dom_star = 0u;
        out->dow_star = 1u;
        out->flags    = (uint8_t)(CRON_FLAG_VALID | CRON_FLAG_MACRO);
        return CRON_OK;
    }
    if (cron_str_eq_ci_lit(s, len, m_monthly, (uint32_t)sizeof(m_monthly))) {
        out->minutes  = (1ULL << 0);
        out->hours    = (1u << 0);
        out->dom      = (1u << 1);
        out->months   = CRON_MASK_ALL_MONTHS;
        out->dow      = CRON_MASK_ALL_DOW;
        out->dom_star = 0u;
        out->dow_star = 1u;
        out->flags    = (uint8_t)(CRON_FLAG_VALID | CRON_FLAG_MACRO);
        return CRON_OK;
    }
    if (cron_str_eq_ci_lit(s, len, m_weekly, (uint32_t)sizeof(m_weekly))) {
        out->minutes  = (1ULL << 0);
        out->hours    = (1u << 0);
        out->dom      = CRON_MASK_ALL_DOM;
        out->months   = CRON_MASK_ALL_MONTHS;
        out->dow      = (1u << 0);
        out->dom_star = 1u;
        out->dow_star = 0u;
        out->flags    = (uint8_t)(CRON_FLAG_VALID | CRON_FLAG_MACRO);
        return CRON_OK;
    }
    if (cron_str_eq_ci_lit(s, len, m_daily, (uint32_t)sizeof(m_daily)) ||
        cron_str_eq_ci_lit(s, len, m_midnight, (uint32_t)sizeof(m_midnight))) {
        out->minutes  = (1ULL << 0);
        out->hours    = (1u << 0);
        out->dom      = CRON_MASK_ALL_DOM;
        out->months   = CRON_MASK_ALL_MONTHS;
        out->dow      = CRON_MASK_ALL_DOW;
        out->dom_star = 1u;
        out->dow_star = 1u;
        out->flags    = (uint8_t)(CRON_FLAG_VALID | CRON_FLAG_MACRO);
        return CRON_OK;
    }
    if (cron_str_eq_ci_lit(s, len, m_hourly, (uint32_t)sizeof(m_hourly))) {
        out->minutes  = (1ULL << 0);
        out->hours    = CRON_MASK_ALL_HOURS;
        out->dom      = CRON_MASK_ALL_DOM;
        out->months   = CRON_MASK_ALL_MONTHS;
        out->dow      = CRON_MASK_ALL_DOW;
        out->dom_star = 1u;
        out->dow_star = 1u;
        out->flags    = (uint8_t)(CRON_FLAG_VALID | CRON_FLAG_MACRO);
        return CRON_OK;
    }
    return CRON_ERR_MACRO;
}

/* ---- Date / matching helpers ---- */

INTERNAL uint32_t cron_day_matches(const CRON_EXPR *e, uint32_t dom, uint32_t dow) {
    uint32_t dom_hit = (e->dom >> dom) & 1u;
    uint32_t dow_hit = (e->dow >> dow) & 1u;
    if (e->dom_star || e->dow_star) {
        return (dom_hit && dow_hit) ? 1u : 0u;
    }
    /* Vixie cron OR semantics when both DOM and DOW are restricted. */
    return (dom_hit || dow_hit) ? 1u : 0u;
}

/* Quick check whether any Gregorian date can ever match this expression. */
INTERNAL uint32_t cron_has_possible_date(const CRON_EXPR *e) {
    uint32_t m;
    if (e->minutes == 0ULL || e->hours == 0u || e->months == 0u ||
        e->dom == 0u || e->dow == 0u) {
        return 0u;
    }
    /* If DOW is restricted and DOM is unrestricted (or OR semantics apply),
       every valid month contains all 7 weekdays so a match always exists. */
    if (!e->dow_star) {
        return 1u;
    }
    /* DOM-restricted (with DOW wildcard): need at least one (month, dom) pair
       where dom <= max possible days in that month (Feb allows 29). */
    for (m = 1u; m <= 12u; ++m) {
        uint32_t d;
        if (((e->months >> m) & 1u) == 0u) {
            continue;
        }
        for (d = 1u; d <= g_month_max_days[m]; ++d) {
            if ((e->dom >> d) & 1u) {
                return 1u;
            }
        }
    }
    return 0u;
}

INTERNAL int32_t cron_next_bit_u64(uint64_t mask, uint32_t start, uint32_t max_bit) {
    uint32_t b;
    for (b = start; b <= max_bit; ++b) {
        if ((mask >> b) & 1ULL) {
            return (int32_t)b;
        }
    }
    return -1;
}

INTERNAL int32_t cron_prev_bit_u64(uint64_t mask, uint32_t start, uint32_t min_bit) {
    uint32_t b = start;
    for (;;) {
        if ((mask >> b) & 1ULL) {
            return (int32_t)b;
        }
        if (b == min_bit) {
            break;
        }
        --b;
    }
    return -1;
}

/* ---- Canonical formatter helpers ---- */

INTERNAL uint32_t cron_append_byte(uint8_t *out, uint32_t cap, uint32_t pos, uint8_t c) {
    if (pos < cap) {
        out[pos] = c;
    }
    return pos + 1u;
}

INTERNAL uint32_t cron_append_uint(uint8_t *out, uint32_t cap, uint32_t pos, uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        return cron_append_byte(out, cap, pos, '0');
    }
    while (v > 0u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        pos = cron_append_byte(out, cap, pos, tmp[--n]);
    }
    return pos;
}

INTERNAL uint32_t cron_format_mask(uint64_t mask, uint32_t min_v, uint32_t max_v,
                                   uint64_t full_mask, uint8_t force_star,
                                   uint8_t *out, uint32_t cap, uint32_t pos) {
    uint32_t v = min_v;
    uint32_t first = 1u;

    if (force_star && (mask & full_mask) == full_mask) {
        return cron_append_byte(out, cap, pos, '*');
    }
    if (!force_star && (mask & full_mask) == full_mask) {
        return cron_append_byte(out, cap, pos, '*');
    }

    while (v <= max_v) {
        uint32_t start;
        uint32_t end;
        if (((mask >> v) & 1ULL) == 0ULL) {
            ++v;
            continue;
        }
        start = v;
        while (v + 1u <= max_v && ((mask >> (v + 1u)) & 1ULL) != 0ULL) {
            ++v;
        }
        end = v;
        if (!first) {
            pos = cron_append_byte(out, cap, pos, ',');
        }
        first = 0u;
        pos = cron_append_uint(out, cap, pos, start);
        if (end > start) {
            if (end == start + 1u) {
                pos = cron_append_byte(out, cap, pos, ',');
            } else {
                pos = cron_append_byte(out, cap, pos, '-');
            }
            pos = cron_append_uint(out, cap, pos, end);
        }
        ++v;
    }
    return pos;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t cron_expr_size(void) {
    return (uint32_t)sizeof(CRON_EXPR);
}

WASM_EXPORT uint8_t *cron_scratch_ptr(void) {
    return g_cron_scratch;
}

WASM_EXPORT uint32_t cron_scratch_size(void) {
    return CRON_SCRATCH_CAP;
}

WASM_EXPORT CRON_EXPR *cron_default_expr_ptr(void) {
    return &g_cron_default_expr;
}

WASM_EXPORT int32_t cron_parse(const uint8_t *str, uint32_t len, CRON_EXPR *out) {
    uint32_t p = 0u;
    uint32_t f_start[5];
    uint32_t f_len[5];
    uint32_t count = 0u;
    uint64_t mask = 0ULL;
    uint8_t star = 0u;
    int32_t rc;

    if (str == NULL || out == NULL) {
        return CRON_ERR_NULL;
    }
    cron_zero_expr(out);

    while (p < len && cron_is_space(str[p])) {
        ++p;
    }
    if (p >= len) {
        return CRON_ERR_EMPTY;
    }

    /* Handle @macro syntax */
    if (str[p] == '@') {
        uint32_t m_start = p;
        uint32_t m_end;
        while (p < len && !cron_is_space(str[p])) {
            ++p;
        }
        m_end = p;
        while (p < len && cron_is_space(str[p])) {
            ++p;
        }
        if (p < len) {
            return CRON_ERR_EXTRA_FIELDS;
        }
        return cron_apply_macro(str + m_start, m_end - m_start, out);
    }

    /* Split into 5 whitespace-separated fields */
    while (p < len) {
        uint32_t start;
        while (p < len && cron_is_space(str[p])) {
            ++p;
        }
        if (p >= len) {
            break;
        }
        if (count >= 5u) {
            return CRON_ERR_EXTRA_FIELDS;
        }
        start = p;
        while (p < len && !cron_is_space(str[p])) {
            ++p;
        }
        f_start[count] = start;
        f_len[count] = p - start;
        ++count;
    }

    if (count < 5u) {
        return CRON_ERR_MISSING_FIELDS;
    }

    rc = cron_parse_field(str + f_start[0], f_len[0], 0u,
                          CRON_MIN_MINUTE, CRON_MAX_MINUTE, &mask, NULL);
    if (rc != CRON_OK) {
        return rc;
    }
    out->minutes = mask & CRON_MASK_ALL_MINUTES;

    rc = cron_parse_field(str + f_start[1], f_len[1], 1u,
                          CRON_MIN_HOUR, CRON_MAX_HOUR, &mask, NULL);
    if (rc != CRON_OK) {
        return rc;
    }
    out->hours = (uint32_t)(mask & CRON_MASK_ALL_HOURS);

    rc = cron_parse_field(str + f_start[2], f_len[2], 2u,
                          CRON_MIN_DOM, CRON_MAX_DOM, &mask, &star);
    if (rc != CRON_OK) {
        return rc;
    }
    out->dom = (uint32_t)(mask & CRON_MASK_ALL_DOM);
    out->dom_star = star;

    rc = cron_parse_field(str + f_start[3], f_len[3], 3u,
                          CRON_MIN_MONTH, CRON_MAX_MONTH, &mask, NULL);
    if (rc != CRON_OK) {
        return rc;
    }
    out->months = (uint32_t)(mask & CRON_MASK_ALL_MONTHS);

    rc = cron_parse_field(str + f_start[4], f_len[4], 4u,
                          CRON_MIN_DOW, CRON_MAX_DOW, &mask, &star);
    if (rc != CRON_OK) {
        return rc;
    }
    out->dow = (uint32_t)(mask & CRON_MASK_ALL_DOW);
    out->dow_star = star;

    out->flags = CRON_FLAG_VALID;
    return CRON_OK;
}

WASM_EXPORT int32_t cron_parse_default(const uint8_t *str, uint32_t len) {
    return cron_parse(str, len, &g_cron_default_expr);
}

WASM_EXPORT int32_t cron_validate(const uint8_t *str, uint32_t len) {
    CRON_EXPR tmp;
    return cron_parse(str, len, &tmp);
}

WASM_EXPORT int32_t cron_matches(const CRON_EXPR *expr, int64_t ts_sec) {
    int64_t days;
    int64_t rem;
    int64_t y;
    uint32_t m;
    uint32_t d;
    uint32_t hour;
    uint32_t minute;
    uint32_t dow;

    if (expr == NULL || (expr->flags & CRON_FLAG_VALID) == 0u) {
        return 0;
    }

    days = cron_floor_div_i64(ts_sec, 86400LL);
    rem = ts_sec - days * 86400LL;
    hour = (uint32_t)(rem / 3600LL);
    minute = (uint32_t)((rem % 3600LL) / 60LL);

    cron_civil_from_days(days, &y, &m, &d);
    (void)y;
    dow = cron_weekday_from_days(days);

    if (((expr->months >> m) & 1u) == 0u) {
        return 0;
    }
    if (!cron_day_matches(expr, d, dow)) {
        return 0;
    }
    if (((expr->hours >> hour) & 1u) == 0u) {
        return 0;
    }
    if (((expr->minutes >> minute) & 1ULL) == 0ULL) {
        return 0;
    }
    return 1;
}

WASM_EXPORT int32_t cron_matches_exact(const CRON_EXPR *expr, int64_t ts_sec) {
    int64_t days = cron_floor_div_i64(ts_sec, 86400LL);
    int64_t rem = ts_sec - days * 86400LL;
    if ((rem % 60LL) != 0LL) {
        return 0;
    }
    return cron_matches(expr, ts_sec);
}

WASM_EXPORT int32_t cron_matches_default(int64_t ts_sec) {
    return cron_matches(&g_cron_default_expr, ts_sec);
}

WASM_EXPORT int32_t cron_next_fire(const CRON_EXPR *expr, int64_t after_ts_sec,
                                   int64_t *out_ts_sec) {
    int64_t start_min;
    int64_t next_ts;
    int64_t days;
    int64_t rem;
    int64_t y;
    int64_t max_y;
    uint32_t m;
    uint32_t d;
    uint32_t hour;
    uint32_t minute;

    if (expr == NULL || out_ts_sec == NULL) {
        return CRON_ERR_NULL;
    }
    if ((expr->flags & CRON_FLAG_VALID) == 0u) {
        return CRON_ERR_SYNTAX;
    }
    if (!cron_has_possible_date(expr)) {
        return CRON_ERR_NO_MATCH;
    }

    /* Strictly after after_ts_sec, rounded up to the next minute boundary. */
    start_min = cron_floor_div_i64(after_ts_sec, 60LL);
    if (start_min > (INT64_MAX / 60LL) - 1LL) {
        return CRON_ERR_OVERFLOW;
    }
    next_ts = (start_min + 1LL) * 60LL;

    days = cron_floor_div_i64(next_ts, 86400LL);
    rem = next_ts - days * 86400LL;
    hour = (uint32_t)(rem / 3600LL);
    minute = (uint32_t)((rem % 3600LL) / 60LL);

    cron_civil_from_days(days, &y, &m, &d);
    max_y = y + CRON_SEARCH_MAX_YEARS;

    while (y <= max_y) {
        int32_t nm;
        uint32_t dim;
        uint32_t dow;
        int32_t nh;
        int32_t nmin;

        nm = cron_next_bit_u64((uint64_t)expr->months, m, CRON_MAX_MONTH);
        if (nm < 0) {
            ++y;
            m = 1u;
            d = 1u;
            hour = 0u;
            minute = 0u;
            continue;
        }
        if ((uint32_t)nm != m) {
            m = (uint32_t)nm;
            d = 1u;
            hour = 0u;
            minute = 0u;
        }

        dim = cron_days_in_month(y, m);
        if (d > dim) {
            if (m == 12u) {
                ++y;
                m = 1u;
            } else {
                ++m;
            }
            d = 1u;
            hour = 0u;
            minute = 0u;
            continue;
        }

        days = cron_days_from_civil(y, m, d);
        dow = cron_weekday_from_days(days);
        if (!cron_day_matches(expr, d, dow)) {
            ++d;
            hour = 0u;
            minute = 0u;
            continue;
        }

        nh = cron_next_bit_u64((uint64_t)expr->hours, hour, CRON_MAX_HOUR);
        if (nh < 0) {
            ++d;
            hour = 0u;
            minute = 0u;
            continue;
        }
        if ((uint32_t)nh != hour) {
            hour = (uint32_t)nh;
            minute = 0u;
        }

        nmin = cron_next_bit_u64(expr->minutes, minute, CRON_MAX_MINUTE);
        if (nmin < 0) {
            ++hour;
            minute = 0u;
            if (hour > CRON_MAX_HOUR) {
                hour = 0u;
                ++d;
            }
            continue;
        }
        minute = (uint32_t)nmin;

        *out_ts_sec = days * 86400LL + (int64_t)hour * 3600LL + (int64_t)minute * 60LL;
        return CRON_OK;
    }

    return CRON_ERR_NO_MATCH;
}

WASM_EXPORT int64_t cron_next_fire_default(int64_t after_ts_sec) {
    int64_t out = -1LL;
    if (cron_next_fire(&g_cron_default_expr, after_ts_sec, &out) != CRON_OK) {
        return -1LL;
    }
    return out;
}

WASM_EXPORT int32_t cron_prev_fire(const CRON_EXPR *expr, int64_t before_ts_sec,
                                   int64_t *out_ts_sec) {
    int64_t prev_min;
    int64_t prev_ts;
    int64_t days;
    int64_t rem;
    int64_t y;
    int64_t min_y;
    uint32_t m;
    uint32_t d;
    uint32_t hour;
    uint32_t minute;

    if (expr == NULL || out_ts_sec == NULL) {
        return CRON_ERR_NULL;
    }
    if ((expr->flags & CRON_FLAG_VALID) == 0u) {
        return CRON_ERR_SYNTAX;
    }
    if (!cron_has_possible_date(expr)) {
        return CRON_ERR_NO_MATCH;
    }

    /* Strictly before before_ts_sec, rounded down to the previous minute boundary. */
    if (before_ts_sec <= INT64_MIN + 60LL) {
        return CRON_ERR_OVERFLOW;
    }
    prev_min = cron_floor_div_i64(before_ts_sec - 1LL, 60LL);
    prev_ts = prev_min * 60LL;

    days = cron_floor_div_i64(prev_ts, 86400LL);
    rem = prev_ts - days * 86400LL;
    hour = (uint32_t)(rem / 3600LL);
    minute = (uint32_t)((rem % 3600LL) / 60LL);

    cron_civil_from_days(days, &y, &m, &d);
    min_y = y - CRON_SEARCH_MAX_YEARS;

    while (y >= min_y) {
        int32_t pm;
        uint32_t dim;
        uint32_t dow;
        int32_t ph;
        int32_t pmin;

        pm = cron_prev_bit_u64((uint64_t)expr->months, m, CRON_MIN_MONTH);
        if (pm < 0) {
            --y;
            m = 12u;
            d = cron_days_in_month(y, m);
            hour = CRON_MAX_HOUR;
            minute = CRON_MAX_MINUTE;
            continue;
        }
        if ((uint32_t)pm != m) {
            m = (uint32_t)pm;
            d = cron_days_in_month(y, m);
            hour = CRON_MAX_HOUR;
            minute = CRON_MAX_MINUTE;
        }

        dim = cron_days_in_month(y, m);
        if (d > dim) {
            d = dim;
            hour = CRON_MAX_HOUR;
            minute = CRON_MAX_MINUTE;
        }

        days = cron_days_from_civil(y, m, d);
        dow = cron_weekday_from_days(days);
        if (!cron_day_matches(expr, d, dow)) {
            if (d == 1u) {
                if (m == 1u) {
                    --y;
                    m = 12u;
                } else {
                    --m;
                }
                d = cron_days_in_month(y, m);
            } else {
                --d;
            }
            hour = CRON_MAX_HOUR;
            minute = CRON_MAX_MINUTE;
            continue;
        }

        ph = cron_prev_bit_u64((uint64_t)expr->hours, hour, CRON_MIN_HOUR);
        if (ph < 0) {
            if (d == 1u) {
                if (m == 1u) {
                    --y;
                    m = 12u;
                } else {
                    --m;
                }
                d = cron_days_in_month(y, m);
            } else {
                --d;
            }
            hour = CRON_MAX_HOUR;
            minute = CRON_MAX_MINUTE;
            continue;
        }
        if ((uint32_t)ph != hour) {
            hour = (uint32_t)ph;
            minute = CRON_MAX_MINUTE;
        }

        pmin = cron_prev_bit_u64(expr->minutes, minute, CRON_MIN_MINUTE);
        if (pmin < 0) {
            if (hour == 0u) {
                hour = CRON_MAX_HOUR;
                if (d == 1u) {
                    if (m == 1u) {
                        --y;
                        m = 12u;
                    } else {
                        --m;
                    }
                    d = cron_days_in_month(y, m);
                } else {
                    --d;
                }
            } else {
                --hour;
            }
            minute = CRON_MAX_MINUTE;
            continue;
        }
        minute = (uint32_t)pmin;

        *out_ts_sec = days * 86400LL + (int64_t)hour * 3600LL + (int64_t)minute * 60LL;
        return CRON_OK;
    }

    return CRON_ERR_NO_MATCH;
}

WASM_EXPORT int64_t cron_prev_fire_default(int64_t before_ts_sec) {
    int64_t out = -1LL;
    if (cron_prev_fire(&g_cron_default_expr, before_ts_sec, &out) != CRON_OK) {
        return -1LL;
    }
    return out;
}

WASM_EXPORT int32_t cron_next_n(const CRON_EXPR *expr, int64_t after_ts_sec,
                                int64_t *out_arr, uint32_t max_count) {
    uint32_t i;
    int64_t cursor = after_ts_sec;

    if (expr == NULL || (max_count > 0u && out_arr == NULL)) {
        return CRON_ERR_NULL;
    }
    for (i = 0; i < max_count; ++i) {
        int64_t next = 0LL;
        int32_t rc = cron_next_fire(expr, cursor, &next);
        if (rc != CRON_OK) {
            return (i > 0u) ? (int32_t)i : rc;
        }
        out_arr[i] = next;
        cursor = next;
    }
    return (int32_t)max_count;
}

WASM_EXPORT int32_t cron_format(const CRON_EXPR *expr, uint8_t *out, uint32_t cap) {
    uint32_t pos = 0u;

    if (expr == NULL || out == NULL) {
        return CRON_ERR_NULL;
    }
    if ((expr->flags & CRON_FLAG_VALID) == 0u) {
        return CRON_ERR_SYNTAX;
    }

    pos = cron_format_mask(expr->minutes, CRON_MIN_MINUTE, CRON_MAX_MINUTE,
                           CRON_MASK_ALL_MINUTES, 1u, out, cap, pos);
    pos = cron_append_byte(out, cap, pos, ' ');
    pos = cron_format_mask((uint64_t)expr->hours, CRON_MIN_HOUR, CRON_MAX_HOUR,
                           (uint64_t)CRON_MASK_ALL_HOURS, 1u, out, cap, pos);
    pos = cron_append_byte(out, cap, pos, ' ');
    pos = cron_format_mask((uint64_t)expr->dom, CRON_MIN_DOM, CRON_MAX_DOM,
                           (uint64_t)CRON_MASK_ALL_DOM, expr->dom_star, out, cap, pos);
    pos = cron_append_byte(out, cap, pos, ' ');
    pos = cron_format_mask((uint64_t)expr->months, CRON_MIN_MONTH, CRON_MAX_MONTH,
                           (uint64_t)CRON_MASK_ALL_MONTHS, 1u, out, cap, pos);
    pos = cron_append_byte(out, cap, pos, ' ');
    pos = cron_format_mask((uint64_t)expr->dow, CRON_MIN_DOW, 6u,
                           (uint64_t)CRON_MASK_ALL_DOW, expr->dow_star, out, cap, pos);

    if (pos >= cap) {
        if (cap > 0u) {
            out[cap - 1u] = 0u;
        }
        return CRON_ERR_BUFFER_SMALL;
    }
    out[pos] = 0u;
    return (int32_t)pos;
}

/* ---- Direct field accessors for JS / diagnostics ---- */

WASM_EXPORT uint64_t cron_get_minutes(const CRON_EXPR *expr) {
    return (expr != NULL) ? expr->minutes : 0ULL;
}

WASM_EXPORT uint32_t cron_get_hours(const CRON_EXPR *expr) {
    return (expr != NULL) ? expr->hours : 0u;
}

WASM_EXPORT uint32_t cron_get_dom(const CRON_EXPR *expr) {
    return (expr != NULL) ? expr->dom : 0u;
}

WASM_EXPORT uint32_t cron_get_months(const CRON_EXPR *expr) {
    return (expr != NULL) ? expr->months : 0u;
}

WASM_EXPORT uint32_t cron_get_dow(const CRON_EXPR *expr) {
    return (expr != NULL) ? expr->dow : 0u;
}

WASM_EXPORT uint32_t cron_get_dom_star(const CRON_EXPR *expr) {
    return (expr != NULL) ? (uint32_t)expr->dom_star : 0u;
}

WASM_EXPORT uint32_t cron_get_dow_star(const CRON_EXPR *expr) {
    return (expr != NULL) ? (uint32_t)expr->dow_star : 0u;
}

WASM_EXPORT uint32_t cron_is_valid(const CRON_EXPR *expr) {
    return (expr != NULL && (expr->flags & CRON_FLAG_VALID) != 0u) ? 1u : 0u;
}

/* ---- Direct Howard Hinnant calendar helpers exported for verification ---- */

WASM_EXPORT int64_t cron_export_days_from_civil(int64_t y, uint32_t m, uint32_t d) {
    return cron_days_from_civil(y, m, d);
}

WASM_EXPORT uint32_t cron_export_days_in_month(int64_t y, uint32_t m) {
    return cron_days_in_month(y, m);
}

WASM_EXPORT uint32_t cron_export_weekday_from_days(int64_t z) {
    return cron_weekday_from_days(z);
}
