/*
 * Modern RFC 5424 and RFC 3164 Syslog message parser, formatter,
 * structured-data codec, and facility/severity name tables ported to
 * standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 5424 (The Syslog Protocol):
 *       Section 6.2.1: PRI (<0..191>, facility = PRI >> 3, severity = PRI & 7)
 *                      and VERSION (must be 1)
 *       Section 6.2.3: TIMESTAMP (RFC 3339 full-date "T" full-time, or NILVALUE '-')
 *       Section 6.2.4: HOSTNAME (1..255 PRINTUSASCII or '-')
 *       Section 6.2.5: APP-NAME (1..48 PRINTUSASCII or '-')
 *       Section 6.2.6: PROCID (1..128 PRINTUSASCII or '-')
 *       Section 6.2.7: MSGID (1..32 PRINTUSASCII or '-')
 *       Section 6.3:   STRUCTURED-DATA (NILVALUE '-' or 1*SD-ELEMENT,
 *                      escaped \" \\ \] inside PARAM-VALUE)
 *       Section 6.4:   MSG (optional UTF-8 BOM 0xEF 0xBB 0xBF + payload)
 *       Table 1:       Facility codes 0..23
 *       Table 2:       Severity codes 0..7
 *   - IETF RFC 3164 (The BSD Syslog Protocol):
 *       Section 4.1:   <PRI>MMM DD HH:MM:SS HOST TAG: MSG
 *       Section 4.3.3: Default PRI 13 (user.notice) when <PRI> is absent
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define SYSLOG_ABI_VERSION          0x00010000u
#define SYSLOG_SCRATCH_SIZE         16384u
#define SYSLOG_MSG_BUF_SIZE         8192u
#define SYSLOG_SD_BUF_SIZE          4096u
#define SYSLOG_STR_BUF_SIZE         512u

#define SYSLOG_MAX_HOSTNAME         255u
#define SYSLOG_MAX_APP_NAME         48u
#define SYSLOG_MAX_PROCID           128u
#define SYSLOG_MAX_MSGID            32u
#define SYSLOG_MAX_SD_NAME          32u
#define SYSLOG_MAX_TIMESTAMP        64u
#define SYSLOG_MAX_MSG              4096u
#define SYSLOG_MAX_SD_ELEMENTS      16u
#define SYSLOG_MAX_SD_PARAMS        64u
#define SYSLOG_MAX_PARAM_VALUE      512u

#define SYSLOG_MAX_PRI              191u
#define SYSLOG_MAX_FACILITY         23u
#define SYSLOG_MAX_SEVERITY         7u
#define SYSLOG_DEFAULT_PRI          13u     /* RFC 3164 Sec 4.3.3: user.notice */

/* ---- Status / error codes ---- */

#define SYSLOG_OK                    0
#define SYSLOG_ERR_INVALID          -1
#define SYSLOG_ERR_BUFFER_SMALL     -2
#define SYSLOG_ERR_TRUNCATED        -3
#define SYSLOG_ERR_BAD_PRI          -4
#define SYSLOG_ERR_BAD_VERSION      -5
#define SYSLOG_ERR_BAD_TIMESTAMP    -6
#define SYSLOG_ERR_BAD_HEADER       -7
#define SYSLOG_ERR_BAD_SD           -8
#define SYSLOG_ERR_BAD_ESCAPE       -9
#define SYSLOG_ERR_OVERFLOW         -10
#define SYSLOG_ERR_NOT_FOUND        -11
#define SYSLOG_ERR_RANGE            -12

/* ---- Format tags ---- */

#define SYSLOG_FMT_NONE             0u
#define SYSLOG_FMT_RFC5424          1u
#define SYSLOG_FMT_RFC3164          2u

/* ---- Parsed timestamp (RFC 3339 or RFC 3164) ---- */

typedef struct SyslogTimestamp {
    DWORD is_nil;       /* 1 if '-' */
    DWORD has_year;     /* 1 for RFC 3339, 0 for RFC 3164 */
    DWORD year;         /* 0000..9999 */
    DWORD month;        /* 1..12 */
    DWORD day;          /* 1..31 */
    DWORD hour;         /* 0..23 */
    DWORD minute;       /* 0..59 */
    DWORD second;       /* 0..60 (leap second allowed) */
    DWORD frac_ns;      /* fractional seconds normalized to nanoseconds */
    DWORD frac_digits;  /* number of fractional digits present */
    DWORD is_utc;       /* 1 if 'Z' or 'z' */
    LONG  tz_offset_min;/* timezone offset in minutes (-1439..+1439) */
    DWORD has_tz;       /* 1 if 'Z' or +/-HH:MM present */
} SyslogTimestamp;

/* ---- Structured data tables ---- */

typedef struct SyslogSdParam {
    DWORD elem_index;
    DWORD name_len;
    DWORD val_len;
    BYTE  name[SYSLOG_MAX_SD_NAME + 1u];
    BYTE  value[SYSLOG_MAX_PARAM_VALUE + 1u];
} SyslogSdParam;

typedef struct SyslogSdElement {
    DWORD id_len;
    DWORD first_param;
    DWORD param_count;
    BYTE  id[SYSLOG_MAX_SD_NAME + 1u];
} SyslogSdElement;

/* ---- Parsed message state ---- */

typedef struct SyslogMessage {
    DWORD format;       /* SYSLOG_FMT_RFC5424 or SYSLOG_FMT_RFC3164 */
    DWORD pri;          /* 0..191 */
    DWORD facility;     /* 0..23 */
    DWORD severity;     /* 0..7 */
    DWORD version;      /* 1 for RFC 5424, 0 for RFC 3164 */
    DWORD has_pri;      /* 1 if explicit <PRI> was parsed */
    DWORD has_utf8_bom; /* 1 if MSG began with EF BB BF */

    SyslogTimestamp ts;

    DWORD ts_len;
    DWORD hostname_len;
    DWORD app_name_len;
    DWORD procid_len;
    DWORD msgid_len;
    DWORD sd_raw_len;
    DWORD msg_len;      /* length without BOM if has_utf8_bom is 1 */
    DWORD sd_elem_count;
    DWORD sd_param_count;

    BYTE timestamp[SYSLOG_MAX_TIMESTAMP + 1u];
    BYTE hostname[SYSLOG_MAX_HOSTNAME + 1u];
    BYTE app_name[SYSLOG_MAX_APP_NAME + 1u];
    BYTE procid[SYSLOG_MAX_PROCID + 1u];
    BYTE msgid[SYSLOG_MAX_MSGID + 1u];
    BYTE sd_raw[SYSLOG_SD_BUF_SIZE];
    BYTE msg[SYSLOG_MAX_MSG + 1u];

    SyslogSdElement sd_elems[SYSLOG_MAX_SD_ELEMENTS];
    SyslogSdParam   sd_params[SYSLOG_MAX_SD_PARAMS];
} SyslogMessage;

/* ---- Static module buffers (never on wasm32 stack) ---- */

static BYTE g_sl_scratch[SYSLOG_SCRATCH_SIZE];
static BYTE g_sl_out_buf[SYSLOG_MSG_BUF_SIZE];
static BYTE g_sl_tmp_buf[SYSLOG_STR_BUF_SIZE];
static SyslogMessage g_sl_msg;

/* ---- Freestanding byte/memory helpers ---- */

INTERNAL void sl_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void sl_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL DWORD sl_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL BYTE sl_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL DWORD sl_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1u : 0u;
}

INTERNAL DWORD sl_is_print_usascii(BYTE c) {
    return (c >= 33u && c <= 126u) ? 1u : 0u;
}

INTERNAL DWORD sl_is_sd_name_char(BYTE c) {
    if (!sl_is_print_usascii(c)) {
        return 0u;
    }
    if (c == (BYTE)'=' || c == (BYTE)']' || c == (BYTE)'"') {
        return 0u;
    }
    return 1u;
}

INTERNAL DWORD sl_eq_ci_n(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (sl_ascii_lower(a[i]) != sl_ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL DWORD sl_eq_ci_cstr(const BYTE *a, DWORD alen, const BYTE *cstr) {
    DWORD blen = sl_cstr_len(cstr);
    return sl_eq_ci_n(a, alen, cstr, blen);
}

INTERNAL LONG sl_write_str_out(BYTE *dst, DWORD dst_cap, const BYTE *src, DWORD src_len) {
    if (!dst || dst_cap == 0u) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }
    if (src_len >= dst_cap) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }
    if (src_len > 0u) {
        sl_copy(dst, src, src_len);
    }
    dst[src_len] = 0u;
    return (LONG)src_len;
}

/* ---- Facility (0..23) and Severity (0..7) tables ---- */

static const BYTE *const g_facility_names[24] = {
    (const BYTE *)"kern",          /* 0 */
    (const BYTE *)"user",          /* 1 */
    (const BYTE *)"mail",          /* 2 */
    (const BYTE *)"daemon",        /* 3 */
    (const BYTE *)"auth",          /* 4 */
    (const BYTE *)"syslog",        /* 5 */
    (const BYTE *)"lpr",           /* 6 */
    (const BYTE *)"news",          /* 7 */
    (const BYTE *)"uucp",          /* 8 */
    (const BYTE *)"cron",          /* 9 */
    (const BYTE *)"authpriv",      /* 10 */
    (const BYTE *)"ftp",           /* 11 */
    (const BYTE *)"ntp",           /* 12 */
    (const BYTE *)"audit",         /* 13 (logaudit / security) */
    (const BYTE *)"alert",         /* 14 (logalert / console) */
    (const BYTE *)"clock",         /* 15 (solaris-cron / cron2) */
    (const BYTE *)"local0",        /* 16 */
    (const BYTE *)"local1",        /* 17 */
    (const BYTE *)"local2",        /* 18 */
    (const BYTE *)"local3",        /* 19 */
    (const BYTE *)"local4",        /* 20 */
    (const BYTE *)"local5",        /* 21 */
    (const BYTE *)"local6",        /* 22 */
    (const BYTE *)"local7"         /* 23 */
};

static const BYTE *const g_severity_names[8] = {
    (const BYTE *)"emerg",         /* 0 */
    (const BYTE *)"alert",         /* 1 */
    (const BYTE *)"crit",          /* 2 */
    (const BYTE *)"err",           /* 3 */
    (const BYTE *)"warning",       /* 4 */
    (const BYTE *)"notice",        /* 5 */
    (const BYTE *)"info",          /* 6 */
    (const BYTE *)"debug"          /* 7 */
};

static const BYTE *const g_month_names[12] = {
    (const BYTE *)"Jan", (const BYTE *)"Feb", (const BYTE *)"Mar",
    (const BYTE *)"Apr", (const BYTE *)"May", (const BYTE *)"Jun",
    (const BYTE *)"Jul", (const BYTE *)"Aug", (const BYTE *)"Sep",
    (const BYTE *)"Oct", (const BYTE *)"Nov", (const BYTE *)"Dec"
};

/* ---- PRI helpers ---- */

WASM_EXPORT DWORD syslog_abi_version(void) {
    return SYSLOG_ABI_VERSION;
}

WASM_EXPORT BYTE *syslog_scratch_ptr(void) {
    return g_sl_scratch;
}

WASM_EXPORT DWORD syslog_scratch_size(void) {
    return SYSLOG_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *syslog_out_ptr(void) {
    return g_sl_out_buf;
}

WASM_EXPORT DWORD syslog_out_size(void) {
    return SYSLOG_MSG_BUF_SIZE;
}

WASM_EXPORT LONG syslog_pri_encode(DWORD facility, DWORD severity) {
    if (facility > SYSLOG_MAX_FACILITY || severity > SYSLOG_MAX_SEVERITY) {
        return SYSLOG_ERR_RANGE;
    }
    return (LONG)((facility << 3) | severity);
}

WASM_EXPORT LONG syslog_pri_facility(DWORD pri) {
    if (pri > SYSLOG_MAX_PRI) {
        return SYSLOG_ERR_RANGE;
    }
    return (LONG)(pri >> 3);
}

WASM_EXPORT LONG syslog_pri_severity(DWORD pri) {
    if (pri > SYSLOG_MAX_PRI) {
        return SYSLOG_ERR_RANGE;
    }
    return (LONG)(pri & 7u);
}

/* ---- Facility / severity name lookups ---- */

WASM_EXPORT const BYTE *syslog_facility_name_ptr(DWORD facility) {
    if (facility > SYSLOG_MAX_FACILITY) {
        return NULL;
    }
    return g_facility_names[facility];
}

WASM_EXPORT LONG syslog_facility_name(DWORD facility, BYTE *out, DWORD out_cap) {
    const BYTE *name;
    if (facility > SYSLOG_MAX_FACILITY) {
        return SYSLOG_ERR_RANGE;
    }
    name = g_facility_names[facility];
    return sl_write_str_out(out, out_cap, name, sl_cstr_len(name));
}

WASM_EXPORT LONG syslog_facility_from_name(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (!name || name_len == 0u) {
        return SYSLOG_ERR_INVALID;
    }
    for (i = 0u; i <= SYSLOG_MAX_FACILITY; i++) {
        if (sl_eq_ci_cstr(name, name_len, g_facility_names[i])) {
            return (LONG)i;
        }
    }
    /* Standard RFC / BSD aliases */
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"security")) {
        return 4;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"logaudit")) {
        return 13;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"logalert") ||
        sl_eq_ci_cstr(name, name_len, (const BYTE *)"console")) {
        return 14;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"solaris-cron") ||
        sl_eq_ci_cstr(name, name_len, (const BYTE *)"cron2")) {
        return 15;
    }
    return SYSLOG_ERR_NOT_FOUND;
}

WASM_EXPORT const BYTE *syslog_severity_name_ptr(DWORD severity) {
    if (severity > SYSLOG_MAX_SEVERITY) {
        return NULL;
    }
    return g_severity_names[severity];
}

WASM_EXPORT LONG syslog_severity_name(DWORD severity, BYTE *out, DWORD out_cap) {
    const BYTE *name;
    if (severity > SYSLOG_MAX_SEVERITY) {
        return SYSLOG_ERR_RANGE;
    }
    name = g_severity_names[severity];
    return sl_write_str_out(out, out_cap, name, sl_cstr_len(name));
}

WASM_EXPORT LONG syslog_severity_from_name(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (!name || name_len == 0u) {
        return SYSLOG_ERR_INVALID;
    }
    for (i = 0u; i <= SYSLOG_MAX_SEVERITY; i++) {
        if (sl_eq_ci_cstr(name, name_len, g_severity_names[i])) {
            return (LONG)i;
        }
    }
    /* Common RFC / BSD aliases */
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"panic") ||
        sl_eq_ci_cstr(name, name_len, (const BYTE *)"emergency")) {
        return 0;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"critical")) {
        return 2;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"error")) {
        return 3;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"warn")) {
        return 4;
    }
    if (sl_eq_ci_cstr(name, name_len, (const BYTE *)"informational")) {
        return 6;
    }
    return SYSLOG_ERR_NOT_FOUND;
}

/* ---- Timestamp helpers ---- */

INTERNAL DWORD sl_is_leap_year(DWORD year) {
    if ((year % 400u) == 0u) {
        return 1u;
    }
    if ((year % 100u) == 0u) {
        return 0u;
    }
    return ((year % 4u) == 0u) ? 1u : 0u;
}

INTERNAL DWORD sl_days_in_month(DWORD year, DWORD month) {
    static const BYTE days[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && sl_is_leap_year(year)) {
        return 29u;
    }
    return (DWORD)days[month - 1u];
}

INTERNAL LONG sl_parse_fixed_digits(const BYTE *buf, DWORD len, DWORD pos, DWORD count, DWORD *out_val) {
    DWORD i;
    DWORD val = 0u;
    if (pos + count > len) {
        return SYSLOG_ERR_TRUNCATED;
    }
    for (i = 0u; i < count; i++) {
        BYTE c = buf[pos + i];
        if (!sl_is_digit(c)) {
            return SYSLOG_ERR_INVALID;
        }
        val = val * 10u + (DWORD)(c - (BYTE)'0');
    }
    *out_val = val;
    return SYSLOG_OK;
}

/*
 * Parse RFC 3339 timestamp per RFC 5424 Section 6.2.3.
 * Accepts '-' (NILVALUE) or YYYY-MM-DDTHH:MM:SS(.frac)?(Z|(+|-)HH:MM).
 * On success, fills *ts and returns bytes consumed (>0).
 */
INTERNAL LONG sl_parse_rfc3339(const BYTE *buf, DWORD len, DWORD pos, SyslogTimestamp *ts) {
    DWORD start = pos;
    DWORD year = 0u, month = 0u, day = 0u;
    DWORD hour = 0u, minute = 0u, second = 0u;
    DWORD frac_ns = 0u, frac_digits = 0u;
    DWORD tz_h = 0u, tz_m = 0u;
    BYTE sign;

    sl_zero(ts, (DWORD)sizeof(*ts));

    if (pos >= len) {
        return SYSLOG_ERR_TRUNCATED;
    }
    if (buf[pos] == (BYTE)'-') {
        ts->is_nil = 1u;
        return 1;
    }

    /* YYYY-MM-DDTHH:MM:SS is at least 19 bytes + TZ (at least 1 byte 'Z') */
    if (pos + 20u > len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 4u, &year) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 4u;
    if (buf[pos++] != (BYTE)'-') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &month) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (buf[pos++] != (BYTE)'-') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &day) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (month < 1u || month > 12u || day < 1u || day > sl_days_in_month(year, month)) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (buf[pos] != (BYTE)'T' && buf[pos] != (BYTE)'t') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos++;

    if (sl_parse_fixed_digits(buf, len, pos, 2u, &hour) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (buf[pos++] != (BYTE)':') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &minute) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (buf[pos++] != (BYTE)':') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &second) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (hour > 23u || minute > 59u || second > 60u) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }

    /* Optional fractional seconds: '.' 1*6DIGIT (RFC 5424 Sec 6.2.3 limits to 6, we accept up to 9) */
    if (pos < len && buf[pos] == (BYTE)'.') {
        DWORD scale = 100000000u;
        pos++;
        if (pos >= len || !sl_is_digit(buf[pos])) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        while (pos < len && sl_is_digit(buf[pos])) {
            DWORD d = (DWORD)(buf[pos] - (BYTE)'0');
            if (frac_digits < 9u) {
                frac_ns += d * scale;
                scale /= 10u;
            }
            frac_digits++;
            pos++;
        }
    }

    if (pos >= len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    sign = buf[pos];
    if (sign == (BYTE)'Z' || sign == (BYTE)'z') {
        ts->is_utc = 1u;
        ts->tz_offset_min = 0;
        ts->has_tz = 1u;
        pos++;
    } else if (sign == (BYTE)'+' || sign == (BYTE)'-') {
        pos++;
        if (pos + 5u > len) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        if (sl_parse_fixed_digits(buf, len, pos, 2u, &tz_h) != SYSLOG_OK) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        pos += 2u;
        if (buf[pos++] != (BYTE)':') {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        if (sl_parse_fixed_digits(buf, len, pos, 2u, &tz_m) != SYSLOG_OK) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        pos += 2u;
        if (tz_h > 23u || tz_m > 59u) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        ts->tz_offset_min = (LONG)(tz_h * 60u + tz_m);
        if (sign == (BYTE)'-') {
            ts->tz_offset_min = -ts->tz_offset_min;
        }
        ts->has_tz = 1u;
    } else {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }

    ts->has_year = 1u;
    ts->year = year;
    ts->month = month;
    ts->day = day;
    ts->hour = hour;
    ts->minute = minute;
    ts->second = second;
    ts->frac_ns = frac_ns;
    ts->frac_digits = frac_digits;
    return (LONG)(pos - start);
}

WASM_EXPORT LONG syslog_validate_rfc3339(const BYTE *buf, DWORD len) {
    SyslogTimestamp ts;
    LONG consumed;
    if (!buf || len == 0u) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    consumed = sl_parse_rfc3339(buf, len, 0u, &ts);
    if (consumed < 0) {
        return consumed;
    }
    if ((DWORD)consumed != len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    return SYSLOG_OK;
}

/* ---- Structured-Data escape / unescape ---- */

WASM_EXPORT LONG syslog_sd_escape(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD i;
    DWORD out = 0u;
    if (!dst || (!src && src_len > 0u)) {
        return SYSLOG_ERR_INVALID;
    }
    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        if (c == (BYTE)'\\' || c == (BYTE)'"' || c == (BYTE)']') {
            if (out + 2u > dst_cap) {
                return SYSLOG_ERR_BUFFER_SMALL;
            }
            dst[out++] = (BYTE)'\\';
            dst[out++] = c;
        } else {
            if (out + 1u > dst_cap) {
                return SYSLOG_ERR_BUFFER_SMALL;
            }
            dst[out++] = c;
        }
    }
    if (out < dst_cap) {
        dst[out] = 0u;
    }
    return (LONG)out;
}

WASM_EXPORT LONG syslog_sd_unescape(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD i = 0u;
    DWORD out = 0u;
    if (!dst || (!src && src_len > 0u)) {
        return SYSLOG_ERR_INVALID;
    }
    while (i < src_len) {
        BYTE c = src[i++];
        if (c == (BYTE)'\\') {
            BYTE next;
            if (i >= src_len) {
                return SYSLOG_ERR_BAD_ESCAPE;
            }
            next = src[i++];
            if (next != (BYTE)'\\' && next != (BYTE)'"' && next != (BYTE)']') {
                return SYSLOG_ERR_BAD_ESCAPE;
            }
            c = next;
        } else if (c == (BYTE)'"' || c == (BYTE)']') {
            return SYSLOG_ERR_BAD_ESCAPE;
        }
        if (out + 1u > dst_cap) {
            return SYSLOG_ERR_BUFFER_SMALL;
        }
        dst[out++] = c;
    }
    if (out < dst_cap) {
        dst[out] = 0u;
    }
    return (LONG)out;
}

/* ---- Internal PRI & header token parsers ---- */

/*
 * Parse <PRI> at buf[pos..len).
 * If strict_rfc5424 is 1, forbids leading zeros (except single '0').
 * Returns bytes consumed (>0) or negative error.
 */
INTERNAL LONG sl_parse_pri(const BYTE *buf, DWORD len, DWORD pos, DWORD strict_rfc5424, DWORD *out_pri) {
    DWORD start = pos;
    DWORD val = 0u;
    DWORD digits = 0u;

    if (pos >= len || buf[pos] != (BYTE)'<') {
        return SYSLOG_ERR_BAD_PRI;
    }
    pos++;
    if (pos >= len || !sl_is_digit(buf[pos])) {
        return SYSLOG_ERR_BAD_PRI;
    }
    if (strict_rfc5424 && buf[pos] == (BYTE)'0' && pos + 1u < len && sl_is_digit(buf[pos + 1u])) {
        return SYSLOG_ERR_BAD_PRI;
    }
    while (pos < len && sl_is_digit(buf[pos])) {
        digits++;
        if (digits > 3u) {
            return SYSLOG_ERR_BAD_PRI;
        }
        val = val * 10u + (DWORD)(buf[pos] - (BYTE)'0');
        pos++;
    }
    if (pos >= len || buf[pos] != (BYTE)'>') {
        return SYSLOG_ERR_BAD_PRI;
    }
    if (val > SYSLOG_MAX_PRI) {
        return SYSLOG_ERR_BAD_PRI;
    }
    *out_pri = val;
    return (LONG)((pos + 1u) - start);
}

/*
 * Parse an RFC 5424 header token bounded by SP (or end of buffer).
 * Returns token length (0 for NILVALUE '-') or negative error.
 * Advances *io_pos past the token (pointing at SP or end).
 */
INTERNAL LONG sl_parse_header_token(const BYTE *buf, DWORD len, DWORD *io_pos,
                                    BYTE *dst, DWORD max_len, DWORD *out_len) {
    DWORD pos = *io_pos;
    DWORD start = pos;
    DWORD tok_len;

    if (pos >= len) {
        return SYSLOG_ERR_TRUNCATED;
    }
    while (pos < len && buf[pos] != (BYTE)' ') {
        if (!sl_is_print_usascii(buf[pos])) {
            return SYSLOG_ERR_BAD_HEADER;
        }
        pos++;
    }
    tok_len = pos - start;
    if (tok_len == 0u || tok_len > max_len) {
        return SYSLOG_ERR_BAD_HEADER;
    }
    if (tok_len == 1u && buf[start] == (BYTE)'-') {
        dst[0] = 0u;
        *out_len = 0u;
    } else {
        sl_copy(dst, buf + start, tok_len);
        dst[tok_len] = 0u;
        *out_len = tok_len;
    }
    *io_pos = pos;
    return (LONG)tok_len;
}

/*
 * Parse RFC 5424 STRUCTURED-DATA starting at buf[*io_pos..len).
 * Accepts '-' or 1*SD-ELEMENT ("[id k=\"v\" ...]").
 * Populates msg->sd_elems, msg->sd_params, msg->sd_raw.
 */
INTERNAL LONG sl_parse_structured_data(const BYTE *buf, DWORD len, DWORD *io_pos, SyslogMessage *msg) {
    DWORD pos = *io_pos;
    DWORD raw_start = pos;

    msg->sd_elem_count = 0u;
    msg->sd_param_count = 0u;
    msg->sd_raw_len = 0u;

    if (pos >= len) {
        return SYSLOG_ERR_TRUNCATED;
    }
    if (buf[pos] == (BYTE)'-') {
        pos++;
        if (pos < len && buf[pos] != (BYTE)' ') {
            return SYSLOG_ERR_BAD_SD;
        }
        msg->sd_raw[0] = (BYTE)'-';
        msg->sd_raw[1] = 0u;
        msg->sd_raw_len = 1u;
        *io_pos = pos;
        return SYSLOG_OK;
    }
    if (buf[pos] != (BYTE)'[') {
        return SYSLOG_ERR_BAD_SD;
    }

    while (pos < len && buf[pos] == (BYTE)'[') {
        SyslogSdElement *el;
        DWORD id_start, id_len;
        if (msg->sd_elem_count >= SYSLOG_MAX_SD_ELEMENTS) {
            return SYSLOG_ERR_OVERFLOW;
        }
        el = &msg->sd_elems[msg->sd_elem_count];
        sl_zero(el, (DWORD)sizeof(*el));
        el->first_param = msg->sd_param_count;

        pos++; /* skip '[' */
        id_start = pos;
        while (pos < len && sl_is_sd_name_char(buf[pos])) {
            pos++;
        }
        id_len = pos - id_start;
        if (id_len == 0u || id_len > SYSLOG_MAX_SD_NAME) {
            return SYSLOG_ERR_BAD_SD;
        }
        sl_copy(el->id, buf + id_start, id_len);
        el->id[id_len] = 0u;
        el->id_len = id_len;

        /* Zero or more SP SD-PARAM */
        while (pos < len && buf[pos] == (BYTE)' ') {
            SyslogSdParam *pm;
            DWORD pn_start, pn_len;
            DWORD val_len = 0u;

            pos++; /* skip SP */
            if (msg->sd_param_count >= SYSLOG_MAX_SD_PARAMS) {
                return SYSLOG_ERR_OVERFLOW;
            }
            pn_start = pos;
            while (pos < len && sl_is_sd_name_char(buf[pos])) {
                pos++;
            }
            pn_len = pos - pn_start;
            if (pn_len == 0u || pn_len > SYSLOG_MAX_SD_NAME) {
                return SYSLOG_ERR_BAD_SD;
            }
            if (pos + 1u >= len || buf[pos] != (BYTE)'=' || buf[pos + 1u] != (BYTE)'"') {
                return SYSLOG_ERR_BAD_SD;
            }
            pos += 2u; /* skip =" */

            pm = &msg->sd_params[msg->sd_param_count];
            sl_zero(pm, (DWORD)sizeof(*pm));
            pm->elem_index = msg->sd_elem_count;
            sl_copy(pm->name, buf + pn_start, pn_len);
            pm->name[pn_len] = 0u;
            pm->name_len = pn_len;

            /* Read PARAM-VALUE until unescaped '"' */
            for (;;) {
                BYTE c;
                if (pos >= len) {
                    return SYSLOG_ERR_BAD_SD;
                }
                c = buf[pos++];
                if (c == (BYTE)'"') {
                    break;
                }
                if (c == (BYTE)']') {
                    return SYSLOG_ERR_BAD_ESCAPE;
                }
                if (c == (BYTE)'\\') {
                    BYTE next;
                    if (pos >= len) {
                        return SYSLOG_ERR_BAD_ESCAPE;
                    }
                    next = buf[pos++];
                    if (next != (BYTE)'\\' && next != (BYTE)'"' && next != (BYTE)']') {
                        return SYSLOG_ERR_BAD_ESCAPE;
                    }
                    c = next;
                }
                if (val_len >= SYSLOG_MAX_PARAM_VALUE) {
                    return SYSLOG_ERR_OVERFLOW;
                }
                pm->value[val_len++] = c;
            }
            pm->value[val_len] = 0u;
            pm->val_len = val_len;
            msg->sd_param_count++;
            el->param_count++;
        }

        if (pos >= len || buf[pos] != (BYTE)']') {
            return SYSLOG_ERR_BAD_SD;
        }
        pos++; /* skip ']' */
        msg->sd_elem_count++;
    }

    if (pos < len && buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_SD;
    }

    {
        DWORD raw_len = pos - raw_start;
        if (raw_len >= SYSLOG_SD_BUF_SIZE) {
            return SYSLOG_ERR_OVERFLOW;
        }
        sl_copy(msg->sd_raw, buf + raw_start, raw_len);
        msg->sd_raw[raw_len] = 0u;
        msg->sd_raw_len = raw_len;
    }

    *io_pos = pos;
    return SYSLOG_OK;
}

/* ---- RFC 5424 Parser ---- */

WASM_EXPORT LONG syslog_parse_rfc5424(const BYTE *buf, DWORD len) {
    DWORD pos = 0u;
    DWORD pri = 0u;
    LONG n;

    sl_zero(&g_sl_msg, (DWORD)sizeof(g_sl_msg));

    if (!buf || len == 0u) {
        return SYSLOG_ERR_INVALID;
    }

    /* <PRI> */
    n = sl_parse_pri(buf, len, pos, 1u, &pri);
    if (n < 0) {
        return n;
    }
    pos += (DWORD)n;
    g_sl_msg.pri = pri;
    g_sl_msg.facility = pri >> 3;
    g_sl_msg.severity = pri & 7u;
    g_sl_msg.has_pri = 1u;

    /* VERSION (must be exactly '1') */
    if (pos >= len || buf[pos] != (BYTE)'1') {
        return SYSLOG_ERR_BAD_VERSION;
    }
    pos++;
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_VERSION;
    }
    pos++; /* skip SP */
    g_sl_msg.version = 1u;

    /* TIMESTAMP */
    n = sl_parse_rfc3339(buf, len, pos, &g_sl_msg.ts);
    if (n < 0) {
        return n;
    }
    if ((DWORD)n > SYSLOG_MAX_TIMESTAMP) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (g_sl_msg.ts.is_nil) {
        g_sl_msg.timestamp[0] = 0u;
        g_sl_msg.ts_len = 0u;
    } else {
        sl_copy(g_sl_msg.timestamp, buf + pos, (DWORD)n);
        g_sl_msg.timestamp[n] = 0u;
        g_sl_msg.ts_len = (DWORD)n;
    }
    pos += (DWORD)n;
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos++;

    /* HOSTNAME */
    n = sl_parse_header_token(buf, len, &pos, g_sl_msg.hostname, SYSLOG_MAX_HOSTNAME, &g_sl_msg.hostname_len);
    if (n < 0) {
        return n;
    }
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_HEADER;
    }
    pos++;

    /* APP-NAME */
    n = sl_parse_header_token(buf, len, &pos, g_sl_msg.app_name, SYSLOG_MAX_APP_NAME, &g_sl_msg.app_name_len);
    if (n < 0) {
        return n;
    }
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_HEADER;
    }
    pos++;

    /* PROCID */
    n = sl_parse_header_token(buf, len, &pos, g_sl_msg.procid, SYSLOG_MAX_PROCID, &g_sl_msg.procid_len);
    if (n < 0) {
        return n;
    }
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_HEADER;
    }
    pos++;

    /* MSGID */
    n = sl_parse_header_token(buf, len, &pos, g_sl_msg.msgid, SYSLOG_MAX_MSGID, &g_sl_msg.msgid_len);
    if (n < 0) {
        return n;
    }
    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_HEADER;
    }
    pos++;

    /* STRUCTURED-DATA */
    n = sl_parse_structured_data(buf, len, &pos, &g_sl_msg);
    if (n < 0) {
        return n;
    }

    /* Optional SP MSG (with optional UTF-8 BOM EF BB BF) */
    if (pos < len) {
        DWORD msg_len;
        if (buf[pos] != (BYTE)' ') {
            return SYSLOG_ERR_BAD_HEADER;
        }
        pos++;
        msg_len = len - pos;
        if (msg_len >= 3u &&
            buf[pos] == 0xEFu &&
            buf[pos + 1u] == 0xBBu &&
            buf[pos + 2u] == 0xBFu) {
            g_sl_msg.has_utf8_bom = 1u;
            pos += 3u;
            msg_len -= 3u;
        }
        if (msg_len > SYSLOG_MAX_MSG) {
            return SYSLOG_ERR_OVERFLOW;
        }
        if (msg_len > 0u) {
            sl_copy(g_sl_msg.msg, buf + pos, msg_len);
        }
        g_sl_msg.msg[msg_len] = 0u;
        g_sl_msg.msg_len = msg_len;
    }

    g_sl_msg.format = SYSLOG_FMT_RFC5424;
    return SYSLOG_OK;
}

/* ---- RFC 3164 BSD Legacy Parser ---- */

INTERNAL LONG sl_parse_month(const BYTE *buf, DWORD len, DWORD pos) {
    DWORD i;
    if (pos + 3u > len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    for (i = 0u; i < 12u; i++) {
        if (sl_eq_ci_n(buf + pos, 3u, g_month_names[i], 3u)) {
            return (LONG)(i + 1u);
        }
    }
    return SYSLOG_ERR_BAD_TIMESTAMP;
}

/*
 * Parse RFC 3164 BSD message: [<PRI>]MMM DD HH:MM:SS HOST TAG: MSG
 * Supports space-padded single-digit day ("Jan  5") and TAG[PID]:.
 */
WASM_EXPORT LONG syslog_parse_rfc3164(const BYTE *buf, DWORD len) {
    DWORD pos = 0u;
    DWORD pri = SYSLOG_DEFAULT_PRI;
    LONG month;
    DWORD day = 0u, hour = 0u, minute = 0u, second = 0u;
    DWORD ts_start, ts_len;
    DWORD host_start, host_len;

    sl_zero(&g_sl_msg, (DWORD)sizeof(g_sl_msg));

    if (!buf || len == 0u) {
        return SYSLOG_ERR_INVALID;
    }

    /* Optional <PRI> */
    if (buf[pos] == (BYTE)'<') {
        LONG n = sl_parse_pri(buf, len, pos, 0u, &pri);
        if (n < 0) {
            return n;
        }
        pos += (DWORD)n;
        g_sl_msg.has_pri = 1u;
    }
    g_sl_msg.pri = pri;
    g_sl_msg.facility = pri >> 3;
    g_sl_msg.severity = pri & 7u;
    g_sl_msg.version = 0u;

    /* Timestamp: "Mmm dd hh:mm:ss" (exactly 15 bytes) */
    if (pos + 15u > len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    ts_start = pos;
    month = sl_parse_month(buf, len, pos);
    if (month < 0) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 3u;
    if (buf[pos++] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (buf[pos] == (BYTE)' ') {
        pos++;
        if (!sl_is_digit(buf[pos])) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        day = (DWORD)(buf[pos++] - (BYTE)'0');
    } else {
        if (sl_parse_fixed_digits(buf, len, pos, 2u, &day) != SYSLOG_OK) {
            return SYSLOG_ERR_BAD_TIMESTAMP;
        }
        pos += 2u;
    }
    if (day < 1u || day > 31u) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (buf[pos++] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &hour) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (buf[pos++] != (BYTE)':') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &minute) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (buf[pos++] != (BYTE)':') {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    if (sl_parse_fixed_digits(buf, len, pos, 2u, &second) != SYSLOG_OK) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    pos += 2u;
    if (hour > 23u || minute > 59u || second > 59u) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }

    ts_len = pos - ts_start;
    sl_copy(g_sl_msg.timestamp, buf + ts_start, ts_len);
    g_sl_msg.timestamp[ts_len] = 0u;
    g_sl_msg.ts_len = ts_len;
    g_sl_msg.ts.month = (DWORD)month;
    g_sl_msg.ts.day = day;
    g_sl_msg.ts.hour = hour;
    g_sl_msg.ts.minute = minute;
    g_sl_msg.ts.second = second;

    if (pos >= len || buf[pos] != (BYTE)' ') {
        return SYSLOG_ERR_BAD_HEADER;
    }
    pos++;

    /* HOSTNAME */
    host_start = pos;
    while (pos < len && buf[pos] != (BYTE)' ') {
        pos++;
    }
    host_len = pos - host_start;
    if (host_len == 0u || host_len > SYSLOG_MAX_HOSTNAME) {
        return SYSLOG_ERR_BAD_HEADER;
    }
    sl_copy(g_sl_msg.hostname, buf + host_start, host_len);
    g_sl_msg.hostname[host_len] = 0u;
    g_sl_msg.hostname_len = host_len;

    if (pos < len && buf[pos] == (BYTE)' ') {
        pos++;
    }

    /* TAG[PID]: MSG */
    if (pos < len) {
        DWORD scan = pos;
        DWORD colon = len;
        while (scan < len && scan - pos <= 64u) {
            BYTE c = buf[scan];
            if (c == (BYTE)':') {
                colon = scan;
                break;
            }
            if (c == (BYTE)' ') {
                break;
            }
            scan++;
        }
        if (colon < len && colon > pos) {
            DWORD tag_start = pos;
            DWORD tag_end = colon;
            DWORD bracket = colon;
            DWORD k;
            for (k = tag_start; k < tag_end; k++) {
                if (buf[k] == (BYTE)'[') {
                    bracket = k;
                    break;
                }
            }
            if (bracket < tag_end && buf[tag_end - 1u] == (BYTE)']') {
                DWORD app_len = bracket - tag_start;
                DWORD pid_start = bracket + 1u;
                DWORD pid_len = (tag_end - 1u) - pid_start;
                if (app_len <= SYSLOG_MAX_APP_NAME) {
                    sl_copy(g_sl_msg.app_name, buf + tag_start, app_len);
                    g_sl_msg.app_name[app_len] = 0u;
                    g_sl_msg.app_name_len = app_len;
                }
                if (pid_len <= SYSLOG_MAX_PROCID) {
                    sl_copy(g_sl_msg.procid, buf + pid_start, pid_len);
                    g_sl_msg.procid[pid_len] = 0u;
                    g_sl_msg.procid_len = pid_len;
                }
            } else {
                DWORD app_len = tag_end - tag_start;
                if (app_len <= SYSLOG_MAX_APP_NAME) {
                    sl_copy(g_sl_msg.app_name, buf + tag_start, app_len);
                    g_sl_msg.app_name[app_len] = 0u;
                    g_sl_msg.app_name_len = app_len;
                }
            }
            pos = colon + 1u;
            if (pos < len && buf[pos] == (BYTE)' ') {
                pos++;
            }
        }
    }

    /* Remaining payload is MSG */
    if (pos < len) {
        DWORD msg_len = len - pos;
        if (msg_len > SYSLOG_MAX_MSG) {
            return SYSLOG_ERR_OVERFLOW;
        }
        sl_copy(g_sl_msg.msg, buf + pos, msg_len);
        g_sl_msg.msg[msg_len] = 0u;
        g_sl_msg.msg_len = msg_len;
    }

    g_sl_msg.format = SYSLOG_FMT_RFC3164;
    return SYSLOG_OK;
}

/* Auto-detect RFC 5424 ("<PRI>1 ") vs RFC 3164 */
WASM_EXPORT LONG syslog_parse_auto(const BYTE *buf, DWORD len) {
    DWORD pos = 0u;
    DWORD pri = 0u;
    if (!buf || len == 0u) {
        return SYSLOG_ERR_INVALID;
    }
    if (buf[0] == (BYTE)'<') {
        LONG n = sl_parse_pri(buf, len, 0u, 1u, &pri);
        if (n > 0) {
            pos = (DWORD)n;
            if (pos + 1u < len && buf[pos] == (BYTE)'1' && buf[pos + 1u] == (BYTE)' ') {
                return syslog_parse_rfc5424(buf, len);
            }
        }
    }
    return syslog_parse_rfc3164(buf, len);
}

/* ---- Message builder / formatter (RFC 5424) ---- */

WASM_EXPORT void syslog_builder_reset(void) {
    sl_zero(&g_sl_msg, (DWORD)sizeof(g_sl_msg));
    g_sl_msg.format = SYSLOG_FMT_RFC5424;
    g_sl_msg.version = 1u;
    g_sl_msg.pri = SYSLOG_DEFAULT_PRI;
    g_sl_msg.facility = SYSLOG_DEFAULT_PRI >> 3;
    g_sl_msg.severity = SYSLOG_DEFAULT_PRI & 7u;
    g_sl_msg.has_pri = 1u;
    g_sl_msg.ts.is_nil = 1u;
}

WASM_EXPORT LONG syslog_builder_set_pri(DWORD facility, DWORD severity) {
    if (facility > SYSLOG_MAX_FACILITY || severity > SYSLOG_MAX_SEVERITY) {
        return SYSLOG_ERR_RANGE;
    }
    g_sl_msg.facility = facility;
    g_sl_msg.severity = severity;
    g_sl_msg.pri = (facility << 3) | severity;
    g_sl_msg.has_pri = 1u;
    return (LONG)g_sl_msg.pri;
}

WASM_EXPORT LONG syslog_builder_set_timestamp(const BYTE *buf, DWORD len) {
    SyslogTimestamp ts;
    LONG consumed;
    if (!buf || len == 0u || (len == 1u && buf[0] == (BYTE)'-')) {
        sl_zero(&g_sl_msg.ts, (DWORD)sizeof(g_sl_msg.ts));
        g_sl_msg.ts.is_nil = 1u;
        g_sl_msg.timestamp[0] = 0u;
        g_sl_msg.ts_len = 0u;
        return SYSLOG_OK;
    }
    if (len > SYSLOG_MAX_TIMESTAMP) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    consumed = sl_parse_rfc3339(buf, len, 0u, &ts);
    if (consumed < 0 || (DWORD)consumed != len) {
        return SYSLOG_ERR_BAD_TIMESTAMP;
    }
    g_sl_msg.ts = ts;
    sl_copy(g_sl_msg.timestamp, buf, len);
    g_sl_msg.timestamp[len] = 0u;
    g_sl_msg.ts_len = len;
    return SYSLOG_OK;
}

INTERNAL LONG sl_set_ascii_header(BYTE *dst, DWORD *out_len, DWORD max_len,
                                  const BYTE *buf, DWORD len) {
    DWORD i;
    if (!buf || len == 0u || (len == 1u && buf[0] == (BYTE)'-')) {
        dst[0] = 0u;
        *out_len = 0u;
        return SYSLOG_OK;
    }
    if (len > max_len) {
        return SYSLOG_ERR_BAD_HEADER;
    }
    for (i = 0u; i < len; i++) {
        if (!sl_is_print_usascii(buf[i])) {
            return SYSLOG_ERR_BAD_HEADER;
        }
    }
    sl_copy(dst, buf, len);
    dst[len] = 0u;
    *out_len = len;
    return SYSLOG_OK;
}

WASM_EXPORT LONG syslog_builder_set_hostname(const BYTE *buf, DWORD len) {
    return sl_set_ascii_header(g_sl_msg.hostname, &g_sl_msg.hostname_len, SYSLOG_MAX_HOSTNAME, buf, len);
}

WASM_EXPORT LONG syslog_builder_set_app_name(const BYTE *buf, DWORD len) {
    return sl_set_ascii_header(g_sl_msg.app_name, &g_sl_msg.app_name_len, SYSLOG_MAX_APP_NAME, buf, len);
}

WASM_EXPORT LONG syslog_builder_set_procid(const BYTE *buf, DWORD len) {
    return sl_set_ascii_header(g_sl_msg.procid, &g_sl_msg.procid_len, SYSLOG_MAX_PROCID, buf, len);
}

WASM_EXPORT LONG syslog_builder_set_msgid(const BYTE *buf, DWORD len) {
    return sl_set_ascii_header(g_sl_msg.msgid, &g_sl_msg.msgid_len, SYSLOG_MAX_MSGID, buf, len);
}

WASM_EXPORT LONG syslog_builder_add_sd_element(const BYTE *id, DWORD id_len) {
    DWORD i;
    SyslogSdElement *el;
    if (!id || id_len == 0u || id_len > SYSLOG_MAX_SD_NAME) {
        return SYSLOG_ERR_BAD_SD;
    }
    if (g_sl_msg.sd_elem_count >= SYSLOG_MAX_SD_ELEMENTS) {
        return SYSLOG_ERR_OVERFLOW;
    }
    for (i = 0u; i < id_len; i++) {
        if (!sl_is_sd_name_char(id[i])) {
            return SYSLOG_ERR_BAD_SD;
        }
    }
    el = &g_sl_msg.sd_elems[g_sl_msg.sd_elem_count];
    sl_zero(el, (DWORD)sizeof(*el));
    sl_copy(el->id, id, id_len);
    el->id[id_len] = 0u;
    el->id_len = id_len;
    el->first_param = g_sl_msg.sd_param_count;
    return (LONG)(g_sl_msg.sd_elem_count++);
}

WASM_EXPORT LONG syslog_builder_add_sd_param(DWORD elem_index, const BYTE *name, DWORD name_len,
                                             const BYTE *val, DWORD val_len) {
    DWORD i;
    SyslogSdElement *el;
    SyslogSdParam *pm;
    if (elem_index >= g_sl_msg.sd_elem_count) {
        return SYSLOG_ERR_RANGE;
    }
    if (!name || name_len == 0u || name_len > SYSLOG_MAX_SD_NAME) {
        return SYSLOG_ERR_BAD_SD;
    }
    if (!val && val_len > 0u) {
        return SYSLOG_ERR_INVALID;
    }
    if (val_len > SYSLOG_MAX_PARAM_VALUE) {
        return SYSLOG_ERR_OVERFLOW;
    }
    if (g_sl_msg.sd_param_count >= SYSLOG_MAX_SD_PARAMS) {
        return SYSLOG_ERR_OVERFLOW;
    }
    for (i = 0u; i < name_len; i++) {
        if (!sl_is_sd_name_char(name[i])) {
            return SYSLOG_ERR_BAD_SD;
        }
    }
    el = &g_sl_msg.sd_elems[elem_index];
    pm = &g_sl_msg.sd_params[g_sl_msg.sd_param_count];
    sl_zero(pm, (DWORD)sizeof(*pm));
    pm->elem_index = elem_index;
    sl_copy(pm->name, name, name_len);
    pm->name[name_len] = 0u;
    pm->name_len = name_len;
    if (val_len > 0u) {
        sl_copy(pm->value, val, val_len);
    }
    pm->value[val_len] = 0u;
    pm->val_len = val_len;
    g_sl_msg.sd_param_count++;
    el->param_count++;
    return SYSLOG_OK;
}

WASM_EXPORT LONG syslog_builder_set_msg(const BYTE *buf, DWORD len, DWORD with_utf8_bom) {
    if (!buf && len > 0u) {
        return SYSLOG_ERR_INVALID;
    }
    if (len > SYSLOG_MAX_MSG) {
        return SYSLOG_ERR_OVERFLOW;
    }
    if (len > 0u) {
        sl_copy(g_sl_msg.msg, buf, len);
    }
    g_sl_msg.msg[len] = 0u;
    g_sl_msg.msg_len = len;
    g_sl_msg.has_utf8_bom = with_utf8_bom ? 1u : 0u;
    return SYSLOG_OK;
}

INTERNAL LONG sl_append_byte(BYTE *dst, DWORD cap, DWORD *pos, BYTE b) {
    if (*pos + 1u >= cap) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }
    dst[(*pos)++] = b;
    return SYSLOG_OK;
}

INTERNAL LONG sl_append_bytes(BYTE *dst, DWORD cap, DWORD *pos, const BYTE *src, DWORD len) {
    if (*pos + len >= cap) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }
    if (len > 0u) {
        sl_copy(dst + *pos, src, len);
        *pos += len;
    }
    return SYSLOG_OK;
}

INTERNAL LONG sl_append_u32(BYTE *dst, DWORD cap, DWORD *pos, DWORD val) {
    BYTE rev[12];
    DWORD n = 0u;
    if (val == 0u) {
        return sl_append_byte(dst, cap, pos, (BYTE)'0');
    }
    while (val > 0u) {
        rev[n++] = (BYTE)((BYTE)'0' + (BYTE)(val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        if (sl_append_byte(dst, cap, pos, rev[--n]) != SYSLOG_OK) {
            return SYSLOG_ERR_BUFFER_SMALL;
        }
    }
    return SYSLOG_OK;
}

INTERNAL LONG sl_append_field_or_nil(BYTE *dst, DWORD cap, DWORD *pos, const BYTE *src, DWORD len) {
    if (len == 0u) {
        return sl_append_byte(dst, cap, pos, (BYTE)'-');
    }
    return sl_append_bytes(dst, cap, pos, src, len);
}

WASM_EXPORT LONG syslog_format_rfc5424(BYTE *dst, DWORD dst_cap) {
    DWORD pos = 0u;
    DWORD i;
    DWORD j;
    if (!dst || dst_cap == 0u) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }
    if (g_sl_msg.pri > SYSLOG_MAX_PRI) {
        return SYSLOG_ERR_BAD_PRI;
    }

    /* <PRI>1 SP */
    if (sl_append_byte(dst, dst_cap, &pos, (BYTE)'<') != SYSLOG_OK ||
        sl_append_u32(dst, dst_cap, &pos, g_sl_msg.pri) != SYSLOG_OK ||
        sl_append_bytes(dst, dst_cap, &pos, (const BYTE *)">1 ", 3u) != SYSLOG_OK) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }

    /* TIMESTAMP SP HOSTNAME SP APP-NAME SP PROCID SP MSGID SP */
    if (sl_append_field_or_nil(dst, dst_cap, &pos, g_sl_msg.timestamp, g_sl_msg.ts_len) != SYSLOG_OK ||
        sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK ||
        sl_append_field_or_nil(dst, dst_cap, &pos, g_sl_msg.hostname, g_sl_msg.hostname_len) != SYSLOG_OK ||
        sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK ||
        sl_append_field_or_nil(dst, dst_cap, &pos, g_sl_msg.app_name, g_sl_msg.app_name_len) != SYSLOG_OK ||
        sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK ||
        sl_append_field_or_nil(dst, dst_cap, &pos, g_sl_msg.procid, g_sl_msg.procid_len) != SYSLOG_OK ||
        sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK ||
        sl_append_field_or_nil(dst, dst_cap, &pos, g_sl_msg.msgid, g_sl_msg.msgid_len) != SYSLOG_OK ||
        sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK) {
        return SYSLOG_ERR_BUFFER_SMALL;
    }

    /* STRUCTURED-DATA */
    if (g_sl_msg.sd_elem_count == 0u) {
        if (sl_append_byte(dst, dst_cap, &pos, (BYTE)'-') != SYSLOG_OK) {
            return SYSLOG_ERR_BUFFER_SMALL;
        }
    } else {
        for (i = 0u; i < g_sl_msg.sd_elem_count; i++) {
            const SyslogSdElement *el = &g_sl_msg.sd_elems[i];
            if (sl_append_byte(dst, dst_cap, &pos, (BYTE)'[') != SYSLOG_OK ||
                sl_append_bytes(dst, dst_cap, &pos, el->id, el->id_len) != SYSLOG_OK) {
                return SYSLOG_ERR_BUFFER_SMALL;
            }
            for (j = 0u; j < g_sl_msg.sd_param_count; j++) {
                const SyslogSdParam *pm = &g_sl_msg.sd_params[j];
                LONG esc_len;
                if (pm->elem_index != i) {
                    continue;
                }
                if (sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK ||
                    sl_append_bytes(dst, dst_cap, &pos, pm->name, pm->name_len) != SYSLOG_OK ||
                    sl_append_bytes(dst, dst_cap, &pos, (const BYTE *)"=\"", 2u) != SYSLOG_OK) {
                    return SYSLOG_ERR_BUFFER_SMALL;
                }
                esc_len = syslog_sd_escape(pm->value, pm->val_len, dst + pos, dst_cap - pos - 1u);
                if (esc_len < 0) {
                    return esc_len;
                }
                pos += (DWORD)esc_len;
                if (sl_append_byte(dst, dst_cap, &pos, (BYTE)'"') != SYSLOG_OK) {
                    return SYSLOG_ERR_BUFFER_SMALL;
                }
            }
            if (sl_append_byte(dst, dst_cap, &pos, (BYTE)']') != SYSLOG_OK) {
                return SYSLOG_ERR_BUFFER_SMALL;
            }
        }
    }

    /* Optional SP [BOM] MSG */
    if (g_sl_msg.msg_len > 0u || g_sl_msg.has_utf8_bom) {
        if (sl_append_byte(dst, dst_cap, &pos, (BYTE)' ') != SYSLOG_OK) {
            return SYSLOG_ERR_BUFFER_SMALL;
        }
        if (g_sl_msg.has_utf8_bom) {
            static const BYTE bom[3] = { 0xEFu, 0xBBu, 0xBFu };
            if (sl_append_bytes(dst, dst_cap, &pos, bom, 3u) != SYSLOG_OK) {
                return SYSLOG_ERR_BUFFER_SMALL;
            }
        }
        if (sl_append_bytes(dst, dst_cap, &pos, g_sl_msg.msg, g_sl_msg.msg_len) != SYSLOG_OK) {
            return SYSLOG_ERR_BUFFER_SMALL;
        }
    }

    dst[pos] = 0u;
    return (LONG)pos;
}

/* ---- Parsed message getters ---- */

WASM_EXPORT DWORD syslog_get_format(void)       { return g_sl_msg.format; }
WASM_EXPORT DWORD syslog_get_pri(void)          { return g_sl_msg.pri; }
WASM_EXPORT DWORD syslog_get_facility(void)     { return g_sl_msg.facility; }
WASM_EXPORT DWORD syslog_get_severity(void)     { return g_sl_msg.severity; }
WASM_EXPORT DWORD syslog_get_version(void)      { return g_sl_msg.version; }
WASM_EXPORT DWORD syslog_get_has_pri(void)      { return g_sl_msg.has_pri; }
WASM_EXPORT DWORD syslog_get_has_utf8_bom(void) { return g_sl_msg.has_utf8_bom; }

WASM_EXPORT DWORD syslog_get_ts_is_nil(void)       { return g_sl_msg.ts.is_nil; }
WASM_EXPORT DWORD syslog_get_ts_year(void)         { return g_sl_msg.ts.year; }
WASM_EXPORT DWORD syslog_get_ts_month(void)        { return g_sl_msg.ts.month; }
WASM_EXPORT DWORD syslog_get_ts_day(void)          { return g_sl_msg.ts.day; }
WASM_EXPORT DWORD syslog_get_ts_hour(void)         { return g_sl_msg.ts.hour; }
WASM_EXPORT DWORD syslog_get_ts_minute(void)       { return g_sl_msg.ts.minute; }
WASM_EXPORT DWORD syslog_get_ts_second(void)       { return g_sl_msg.ts.second; }
WASM_EXPORT DWORD syslog_get_ts_frac_ns(void)      { return g_sl_msg.ts.frac_ns; }
WASM_EXPORT LONG  syslog_get_ts_tz_offset_min(void){ return g_sl_msg.ts.tz_offset_min; }

WASM_EXPORT LONG syslog_get_timestamp(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.timestamp, g_sl_msg.ts_len);
}
WASM_EXPORT LONG syslog_get_hostname(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.hostname, g_sl_msg.hostname_len);
}
WASM_EXPORT LONG syslog_get_app_name(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.app_name, g_sl_msg.app_name_len);
}
WASM_EXPORT LONG syslog_get_procid(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.procid, g_sl_msg.procid_len);
}
WASM_EXPORT LONG syslog_get_msgid(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.msgid, g_sl_msg.msgid_len);
}
WASM_EXPORT LONG syslog_get_sd_raw(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.sd_raw, g_sl_msg.sd_raw_len);
}
WASM_EXPORT LONG syslog_get_msg(BYTE *out, DWORD cap) {
    return sl_write_str_out(out, cap, g_sl_msg.msg, g_sl_msg.msg_len);
}

WASM_EXPORT DWORD syslog_get_sd_elem_count(void) {
    return g_sl_msg.sd_elem_count;
}
WASM_EXPORT DWORD syslog_get_sd_param_count(void) {
    return g_sl_msg.sd_param_count;
}
WASM_EXPORT LONG syslog_get_sd_elem_id(DWORD elem_index, BYTE *out, DWORD cap) {
    if (elem_index >= g_sl_msg.sd_elem_count) {
        return SYSLOG_ERR_RANGE;
    }
    return sl_write_str_out(out, cap, g_sl_msg.sd_elems[elem_index].id, g_sl_msg.sd_elems[elem_index].id_len);
}
WASM_EXPORT LONG syslog_get_sd_param_name(DWORD param_index, BYTE *out, DWORD cap) {
    if (param_index >= g_sl_msg.sd_param_count) {
        return SYSLOG_ERR_RANGE;
    }
    return sl_write_str_out(out, cap, g_sl_msg.sd_params[param_index].name, g_sl_msg.sd_params[param_index].name_len);
}
WASM_EXPORT LONG syslog_get_sd_param_value(DWORD param_index, BYTE *out, DWORD cap) {
    if (param_index >= g_sl_msg.sd_param_count) {
        return SYSLOG_ERR_RANGE;
    }
    return sl_write_str_out(out, cap, g_sl_msg.sd_params[param_index].value, g_sl_msg.sd_params[param_index].val_len);
}
WASM_EXPORT LONG syslog_get_sd_param_elem(DWORD param_index) {
    if (param_index >= g_sl_msg.sd_param_count) {
        return SYSLOG_ERR_RANGE;
    }
    return (LONG)g_sl_msg.sd_params[param_index].elem_index;
}
WASM_EXPORT LONG syslog_find_sd_param(const BYTE *elem_id, DWORD id_len,
                                      const BYTE *param_name, DWORD name_len,
                                      BYTE *out, DWORD cap) {
    DWORD i;
    DWORD j;
    if (!elem_id || !param_name) {
        return SYSLOG_ERR_INVALID;
    }
    for (i = 0u; i < g_sl_msg.sd_elem_count; i++) {
        const SyslogSdElement *el = &g_sl_msg.sd_elems[i];
        if (el->id_len != id_len) {
            continue;
        }
        if (!sl_eq_ci_n(el->id, el->id_len, elem_id, id_len)) {
            continue;
        }
        for (j = 0u; j < g_sl_msg.sd_param_count; j++) {
            const SyslogSdParam *pm = &g_sl_msg.sd_params[j];
            if (pm->elem_index != i || pm->name_len != name_len) {
                continue;
            }
            if (sl_eq_ci_n(pm->name, pm->name_len, param_name, name_len)) {
                return sl_write_str_out(out, cap, pm->value, pm->val_len);
            }
        }
    }
    return SYSLOG_ERR_NOT_FOUND;
}

/* ---- Built-in self-test ---- */

WASM_EXPORT LONG syslog_selftest(void) {
    static const BYTE sample5424[] =
        "<165>1 2003-10-11T22:14:15.003Z mymachine.example.com evntslog - ID47 "
        "[exampleSDID@32473 iut=\"3\" eventSource=\"App \\\"A\\\"\\\\[1\\]\" eventID=\"1011\"] "
        "\xEF\xBB\xBF" "BOMAn application event log entry...";
    static const BYTE sample3164[] =
        "<34>Oct 11 22:14:15 mymachine su[123]: 'su root' failed for lonvick";
    LONG rc;

    if (syslog_pri_encode(20u, 5u) != 165) return -101;
    if (syslog_pri_facility(165u) != 20) return -102;
    if (syslog_pri_severity(165u) != 5) return -103;
    if (syslog_pri_encode(24u, 0u) >= 0) return -104;
    if (syslog_pri_encode(0u, 8u) >= 0) return -105;

    if (syslog_facility_from_name((const BYTE *)"local4", 6u) != 20) return -106;
    if (syslog_severity_from_name((const BYTE *)"notice", 6u) != 5) return -107;
    if (syslog_facility_from_name((const BYTE *)"KERN", 4u) != 0) return -108;
    if (syslog_severity_from_name((const BYTE *)"warn", 4u) != 4) return -109;

    rc = syslog_parse_rfc5424(sample5424, (DWORD)(sizeof(sample5424) - 1u));
    if (rc != SYSLOG_OK) return -200 + rc;
    if (g_sl_msg.pri != 165u || g_sl_msg.facility != 20u || g_sl_msg.severity != 5u) return -220;
    if (g_sl_msg.version != 1u || g_sl_msg.has_utf8_bom != 1u) return -221;
    if (g_sl_msg.ts.year != 2003u || g_sl_msg.ts.month != 10u || g_sl_msg.ts.day != 11u) return -222;
    if (g_sl_msg.ts.frac_ns != 3000000u) return -223;
    if (g_sl_msg.sd_elem_count != 1u || g_sl_msg.sd_param_count != 3u) return -224;

    rc = syslog_format_rfc5424(g_sl_out_buf, SYSLOG_MSG_BUF_SIZE);
    if (rc <= 0) return -230;
    if ((DWORD)rc != (DWORD)(sizeof(sample5424) - 1u)) return -231;

    rc = syslog_parse_rfc5424(g_sl_out_buf, (DWORD)rc);
    if (rc != SYSLOG_OK) return -232;

    rc = syslog_sd_escape((const BYTE *)"a\"b\\c]d", 7u, g_sl_tmp_buf, SYSLOG_STR_BUF_SIZE);
    if (rc != 10) return -240;
    rc = syslog_sd_unescape(g_sl_tmp_buf, 10u, g_sl_scratch, SYSLOG_SCRATCH_SIZE);
    if (rc != 7) return -241;

    rc = syslog_parse_rfc3164(sample3164, (DWORD)(sizeof(sample3164) - 1u));
    if (rc != SYSLOG_OK) return -300 + rc;
    if (g_sl_msg.pri != 34u || g_sl_msg.facility != 4u || g_sl_msg.severity != 2u) return -310;
    if (g_sl_msg.ts.month != 10u || g_sl_msg.ts.day != 11u) return -311;
    if (g_sl_msg.app_name_len != 2u || g_sl_msg.procid_len != 3u) return -312;

    return SYSLOG_OK;
}
