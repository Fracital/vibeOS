/*
 * Modern Windows tapi32.dll core ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows TAPI 2.2 SDK contract:
 *       tapi.h     (TAPI_CURRENT_VERSION 0x00020002, LINEERR_*,
 *                   LINECALLSTATE_*, LINEDISCONNECTMODE_*,
 *                   LINEBEARERMODE_*, LINEMEDIAMODE_*, LINECALLPRIVILEGE_*,
 *                   LINECALLORIGIN_*, LINECALLREASON_*,
 *                   LINETRANSLATEOPTION_*, LINETRANSLATERESULT_*,
 *                   lineInitializeEx, lineShutdown, lineNegotiateAPIVersion,
 *                   lineOpen, lineClose, lineMakeCall, lineDial, lineAccept,
 *                   lineAnswer, lineHold, lineUnhold, lineDrop,
 *                   lineDeallocateCall, lineTranslateAddress,
 *                   lineSetCurrentLocation, lineGetCallStatus,
 *                   lineGetCallInfo, lineGetLineDevStatus)
 *       winerror.h (ERROR_SUCCESS)
 *   - ITU-T E.164 (02/2010):
 *       International public telecommunication numbering plan
 *       (country code 1-3 digits, non-zero leading digit, max 15 total digits,
 *        canonical format "+CC (AC) subscriber")
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / TAPI types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef uint32_t ULONG;

typedef DWORD HLINEAPP;
typedef DWORD HLINE;
typedef DWORD HCALL;

#ifndef TRUE
#define TRUE 1
#endif
#ifndef FALSE
#define FALSE 0
#endif

/* ---- TAPI version constants (tapi.h) ---- */

#define TAPI_VERSION_1_0                ((DWORD)0x00010003)
#define TAPI_VERSION_1_4                ((DWORD)0x00010004)
#define TAPI_VERSION_2_0                ((DWORD)0x00020000)
#define TAPI_VERSION_2_1                ((DWORD)0x00020001)
#define TAPI_VERSION_2_2                ((DWORD)0x00020002)
#define TAPI_CURRENT_VERSION            TAPI_VERSION_2_2

/* ---- TAPI error codes (tapi.h) ---- */

#define LINEERR_OK                      ((LONG)0x00000000)
#define LINEERR_ALLOCATED               ((LONG)0x80000001)
#define LINEERR_BADDEVICEID             ((LONG)0x80000002)
#define LINEERR_BEARERMODEUNAVAIL       ((LONG)0x80000003)
#define LINEERR_CALLUNAVAIL             ((LONG)0x80000005)
#define LINEERR_INCOMPATIBLEAPIVERSION  ((LONG)0x8000000C)
#define LINEERR_INVALADDRESS            ((LONG)0x80000011)
#define LINEERR_INVALAPPHANDLE          ((LONG)0x80000013)
#define LINEERR_INVALCALLHANDLE         ((LONG)0x80000018)
#define LINEERR_INVALCALLSTATE          ((LONG)0x8000001C)
#define LINEERR_INVALCOUNTRYCODE        ((LONG)0x8000001E)
#define LINEERR_INVALDIGITS             ((LONG)0x80000022)
#define LINEERR_INVALLINEHANDLE         ((LONG)0x80000028)
#define LINEERR_INVALLINESTATE          ((LONG)0x80000029)
#define LINEERR_INVALLOCATION           ((LONG)0x8000002B)
#define LINEERR_INVALMEDIAMODE          ((LONG)0x8000002E)
#define LINEERR_INVALPARAM              ((LONG)0x80000032)
#define LINEERR_INVALPOINTER            ((LONG)0x80000035)
#define LINEERR_NODEVICE                ((LONG)0x80000042)
#define LINEERR_NOMEM                   ((LONG)0x80000044)
#define LINEERR_OPERATIONFAILED         ((LONG)0x80000048)
#define LINEERR_OPERATIONUNAVAIL        ((LONG)0x80000049)
#define LINEERR_RESOURCEUNAVAIL         ((LONG)0x8000004B)
#define LINEERR_STRUCTURETOOSMALL       ((LONG)0x8000004D)
#define LINEERR_UNINITIALIZED           ((LONG)0x80000050)
#define LINEERR_INVALCALLPRIVILEGE      ((LONG)0x8000001A)

/* ---- LINECALLSTATE bitmask (tapi.h) ---- */

#define LINECALLSTATE_IDLE                  ((DWORD)0x00000001)
#define LINECALLSTATE_OFFERING              ((DWORD)0x00000002)
#define LINECALLSTATE_ACCEPTED              ((DWORD)0x00000004)
#define LINECALLSTATE_DIALTONE              ((DWORD)0x00000008)
#define LINECALLSTATE_DIALING               ((DWORD)0x00000010)
#define LINECALLSTATE_RINGBACK              ((DWORD)0x00000020)
#define LINECALLSTATE_BUSY                  ((DWORD)0x00000040)
#define LINECALLSTATE_SPECIALINFO           ((DWORD)0x00000080)
#define LINECALLSTATE_CONNECTED             ((DWORD)0x00000100)
#define LINECALLSTATE_PROCEEDING            ((DWORD)0x00000200)
#define LINECALLSTATE_ONHOLD                ((DWORD)0x00000400)
#define LINECALLSTATE_CONFERENCED           ((DWORD)0x00000800)
#define LINECALLSTATE_ONHOLDPENDCONF        ((DWORD)0x00001000)
#define LINECALLSTATE_ONHOLDPENDTRANSFER    ((DWORD)0x00002000)
#define LINECALLSTATE_DISCONNECTED          ((DWORD)0x00004000)
#define LINECALLSTATE_UNKNOWN               ((DWORD)0x00008000)

/* ---- LINEDISCONNECTMODE flags (tapi.h) ---- */

#define LINEDISCONNECTMODE_NORMAL           ((DWORD)0x00000001)
#define LINEDISCONNECTMODE_UNKNOWN          ((DWORD)0x00000002)
#define LINEDISCONNECTMODE_REJECT           ((DWORD)0x00000004)
#define LINEDISCONNECTMODE_PICKUP           ((DWORD)0x00000008)
#define LINEDISCONNECTMODE_FORWARDED        ((DWORD)0x00000010)
#define LINEDISCONNECTMODE_BUSY             ((DWORD)0x00000020)
#define LINEDISCONNECTMODE_NOANSWER         ((DWORD)0x00000040)
#define LINEDISCONNECTMODE_BADADDRESS       ((DWORD)0x00000080)
#define LINEDISCONNECTMODE_UNREACHABLE      ((DWORD)0x00000100)
#define LINEDISCONNECTMODE_CONGESTION       ((DWORD)0x00000200)
#define LINEDISCONNECTMODE_INCOMPATIBLE     ((DWORD)0x00000400)
#define LINEDISCONNECTMODE_UNAVAIL          ((DWORD)0x00000800)
#define LINEDISCONNECTMODE_NODIALTONE       ((DWORD)0x00001000)

/* ---- LINEBEARERMODE / LINEMEDIAMODE / PRIVILEGE (tapi.h) ---- */

#define LINEBEARERMODE_VOICE                ((DWORD)0x00000001)
#define LINEBEARERMODE_SPEECH               ((DWORD)0x00000002)
#define LINEBEARERMODE_MULTIUSE             ((DWORD)0x00000004)
#define LINEBEARERMODE_DATA                 ((DWORD)0x00000008)
#define LINEBEARERMODE_ALL                  ((DWORD)0x0000000F)

#define LINEMEDIAMODE_UNKNOWN               ((DWORD)0x00000002)
#define LINEMEDIAMODE_INTERACTIVEVOICE      ((DWORD)0x00000004)
#define LINEMEDIAMODE_AUTOMATEDVOICE        ((DWORD)0x00000008)
#define LINEMEDIAMODE_DATAMODEM             ((DWORD)0x00000010)
#define LINEMEDIAMODE_G3FAX                 ((DWORD)0x00000020)
#define LINEMEDIAMODE_ALL                   ((DWORD)0x0000003E)

#define LINECALLPRIVILEGE_NONE              ((DWORD)0x00000001)
#define LINECALLPRIVILEGE_MONITOR           ((DWORD)0x00000002)
#define LINECALLPRIVILEGE_OWNER             ((DWORD)0x00000004)

/* ---- LINECALLORIGIN / LINECALLREASON (tapi.h) ---- */

#define LINECALLORIGIN_OUTBOUND             ((DWORD)0x00000001)
#define LINECALLORIGIN_INTERNAL             ((DWORD)0x00000002)
#define LINECALLORIGIN_EXTERNAL             ((DWORD)0x00000004)
#define LINECALLORIGIN_UNKNOWN              ((DWORD)0x00000010)

#define LINECALLREASON_DIRECT               ((DWORD)0x00000001)
#define LINECALLREASON_FWDUNCOND            ((DWORD)0x00000002)
#define LINECALLREASON_FWDBUSY              ((DWORD)0x00000004)
#define LINECALLREASON_FWDNOANSWER          ((DWORD)0x00000008)
#define LINECALLREASON_UNKNOWN              ((DWORD)0x00000080)

/* ---- LINETRANSLATEOPTION / LINETRANSLATERESULT (tapi.h) ---- */

#define LINETRANSLATEOPTION_CARDOVERRIDE        ((DWORD)0x00000001)
#define LINETRANSLATEOPTION_CANCELCALLWAITING   ((DWORD)0x00000002)
#define LINETRANSLATEOPTION_FORCELOCAL          ((DWORD)0x00000004)
#define LINETRANSLATEOPTION_FORCELD             ((DWORD)0x00000008)

#define LINETRANSLATERESULT_CANONICAL           ((DWORD)0x00000001)
#define LINETRANSLATERESULT_INTERNATIONAL       ((DWORD)0x00000002)
#define LINETRANSLATERESULT_LONGDISTANCE        ((DWORD)0x00000004)
#define LINETRANSLATERESULT_LOCAL               ((DWORD)0x00000008)
#define LINETRANSLATERESULT_INTOPERATOR         ((DWORD)0x00000010)
#define LINETRANSLATERESULT_LDOPERATOR          ((DWORD)0x00000020)
#define LINETRANSLATERESULT_DEDICATED           ((DWORD)0x00000040)
#define LINETRANSLATERESULT_STATEINDICATED      ((DWORD)0x00000080)
#define LINETRANSLATERESULT_CANCELCALLWAITING   ((DWORD)0x00000200)

/* ---- LINE message identifiers (tapi.h) ---- */

#define LINE_CALLSTATE                      ((DWORD)2)
#define LINE_CALLINFO                       ((DWORD)1)
#define LINE_LINEDEVSTATE                   ((DWORD)8)
#define LINE_CREATE                         ((DWORD)19)
#define LINE_CLOSE                          ((DWORD)4)

/* ---- Static pool capacities ---- */

#define TAPI_MAX_APPS           8
#define TAPI_MAX_DEVICES        4
#define TAPI_MAX_LINES          16
#define TAPI_MAX_CALLS          32
#define TAPI_MAX_LOCATIONS      8
#define TAPI_MAX_EVENTS         64

#define TAPI_ADDR_MAX           96
#define TAPI_CC_MAX             4
#define TAPI_AC_MAX             16
#define TAPI_SUB_MAX            32
#define TAPI_PREFIX_MAX         16
#define TAPI_LOC_NAME_MAX       32
#define TAPI_SCRATCH_SIZE       4096
#define E164_MAX_DIGITS         15

#define TAPI_HANDLE_APP_TAG     ((DWORD)0x10000000)
#define TAPI_HANDLE_LINE_TAG    ((DWORD)0x20000000)
#define TAPI_HANDLE_CALL_TAG    ((DWORD)0x30000000)

/* ---- Freestanding helpers ---- */

static uint32_t tapi_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static void tapi_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) d[i] = val;
}

static int tapi_strcmp(const char *a, const char *b) {
    if (a == b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    while (*a && (*a == *b)) {
        a++;
        b++;
    }
    return (int)(BYTE)(*a) - (int)(BYTE)(*b);
}

static void tapi_strcpy_trunc(char *dst, uint32_t dst_cap, const char *src) {
    if (!dst || dst_cap == 0) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    uint32_t i = 0;
    while (i + 1 < dst_cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static BOOL tapi_append_char(char *dst, uint32_t dst_cap, uint32_t *pos, char ch) {
    if (!dst || !pos || *pos + 1 >= dst_cap) return FALSE;
    dst[*pos] = ch;
    (*pos)++;
    dst[*pos] = '\0';
    return TRUE;
}

static BOOL tapi_append_str(char *dst, uint32_t dst_cap, uint32_t *pos, const char *s) {
    if (!s) return TRUE;
    while (*s != '\0') {
        if (!tapi_append_char(dst, dst_cap, pos, *s)) return FALSE;
        s++;
    }
    return TRUE;
}

static BOOL tapi_is_digit(BYTE c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

static BOOL tapi_is_space(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? TRUE : FALSE;
}

static BOOL tapi_is_dialable(BYTE c) {
    if (tapi_is_digit(c)) return TRUE;
    if (c == '*' || c == '#' || c == ',' || c == ';' || c == '!') return TRUE;
    if (c == 'A' || c == 'B' || c == 'C' || c == 'D') return TRUE;
    if (c == 'a' || c == 'b' || c == 'c' || c == 'd') return TRUE;
    if (c == 'P' || c == 'p' || c == 'T' || c == 't' || c == 'W' || c == 'w') return TRUE;
    return FALSE;
}

static uint32_t tapi_parse_u32(const char *s) {
    uint32_t v = 0;
    if (!s) return 0;
    while (*s && tapi_is_digit((BYTE)*s)) {
        v = v * 10u + (uint32_t)(*s - '0');
        s++;
    }
    return v;
}

/* ---- ITU-T E.164 country code metadata table ---- */

typedef struct {
    DWORD       country_code;
    const char *trunk_prefix;
    const char *intl_prefix;
    BYTE        cc_len;
} tapi_country_info_t;

static const tapi_country_info_t g_countries[] = {
    { 1,   "1",  "011", 1 },  /* NANP (US/Canada/Caribbean) */
    { 7,   "8",  "810", 1 },  /* Russia/Kazakhstan */
    { 20,  "0",  "00",  2 },  /* Egypt */
    { 27,  "0",  "00",  2 },  /* South Africa */
    { 30,  "0",  "00",  2 },  /* Greece */
    { 31,  "0",  "00",  2 },  /* Netherlands */
    { 32,  "0",  "00",  2 },  /* Belgium */
    { 33,  "0",  "00",  2 },  /* France */
    { 34,  "",   "00",  2 },  /* Spain */
    { 39,  "",   "00",  2 },  /* Italy */
    { 41,  "0",  "00",  2 },  /* Switzerland */
    { 43,  "0",  "00",  2 },  /* Austria */
    { 44,  "0",  "00",  2 },  /* United Kingdom */
    { 45,  "",   "00",  2 },  /* Denmark */
    { 46,  "0",  "00",  2 },  /* Sweden */
    { 47,  "",   "00",  2 },  /* Norway */
    { 48,  "0",  "00",  2 },  /* Poland */
    { 49,  "0",  "00",  2 },  /* Germany */
    { 51,  "0",  "00",  2 },  /* Peru */
    { 52,  "",   "00",  2 },  /* Mexico */
    { 54,  "0",  "00",  2 },  /* Argentina */
    { 55,  "0",  "00",  2 },  /* Brazil */
    { 60,  "0",  "00",  2 },  /* Malaysia */
    { 61,  "0",  "0011",2 },  /* Australia */
    { 62,  "0",  "001", 2 },  /* Indonesia */
    { 63,  "0",  "00",  2 },  /* Philippines */
    { 64,  "0",  "00",  2 },  /* New Zealand */
    { 65,  "",   "001", 2 },  /* Singapore */
    { 66,  "0",  "001", 2 },  /* Thailand */
    { 81,  "0",  "010", 2 },  /* Japan */
    { 82,  "0",  "001", 2 },  /* South Korea */
    { 84,  "0",  "00",  2 },  /* Vietnam */
    { 86,  "0",  "00",  2 },  /* China */
    { 90,  "0",  "00",  2 },  /* Turkey */
    { 91,  "0",  "00",  2 },  /* India */
    { 92,  "0",  "00",  2 },  /* Pakistan */
    { 351, "",   "00",  3 },  /* Portugal */
    { 353, "0",  "00",  3 },  /* Ireland */
    { 358, "0",  "00",  3 },  /* Finland */
    { 380, "0",  "00",  3 },  /* Ukraine */
    { 420, "",   "00",  3 },  /* Czechia */
    { 852, "",   "001", 3 },  /* Hong Kong */
    { 886, "0",  "002", 3 },  /* Taiwan */
    { 971, "0",  "00",  3 },  /* UAE */
    { 972, "0",  "00",  3 },  /* Israel */
};

#define TAPI_COUNTRY_COUNT (sizeof(g_countries) / sizeof(g_countries[0]))

static const tapi_country_info_t *tapi_find_country(DWORD cc) {
    for (size_t i = 0; i < TAPI_COUNTRY_COUNT; i++) {
        if (g_countries[i].country_code == cc) return &g_countries[i];
    }
    return NULL;
}

static uint32_t tapi_match_cc_prefix(const char *digits, uint32_t len) {
    /* Try 1, 2, 3 digit matches against known E.164 prefixes. */
    for (uint32_t k = 1; k <= 3 && k <= len; k++) {
        DWORD cc = 0;
        for (uint32_t i = 0; i < k; i++) {
            cc = cc * 10u + (DWORD)(digits[i] - '0');
        }
        if (tapi_find_country(cc) != NULL) return k;
    }
    return 0;
}

/* ---- Parsed E.164 address structure ---- */

typedef struct {
    BOOL     is_canonical;
    BOOL     has_area_code;
    DWORD    country_code;
    uint32_t total_digits;
    char     cc_str[TAPI_CC_MAX];
    char     area_code[TAPI_AC_MAX];
    char     subscriber[TAPI_SUB_MAX];
    char     extra[TAPI_SUB_MAX]; /* trailing dial modifiers like ;ext or ,123 */
} tapi_e164_t;

/*
 * Parse a TAPI canonical phone number "+CC (AC) subscriber" or raw digits.
 * Returns LINEERR_OK on success or LINEERR_INVALADDRESS / LINEERR_INVALCOUNTRYCODE.
 */
static LONG tapi_e164_parse_internal(const char *addr, tapi_e164_t *out) {
    if (!addr || !out) return LINEERR_INVALPOINTER;
    tapi_memset(out, 0, sizeof(*out));

    const char *p = addr;
    while (*p && tapi_is_space((BYTE)*p)) p++;
    if (*p == '\0') return LINEERR_INVALADDRESS;

    if (*p == '+') {
        out->is_canonical = TRUE;
        p++;
        while (*p && tapi_is_space((BYTE)*p)) p++;

        /* Country code: 1 to 3 digits, non-zero leading digit (ITU-T E.164). */
        if (!tapi_is_digit((BYTE)*p) || *p == '0') return LINEERR_INVALCOUNTRYCODE;

        /* Read initial digits run after '+' */
        char cc_buf[E164_MAX_DIGITS + 2];
        uint32_t cc_run = 0;
        while (*p && tapi_is_digit((BYTE)*p)) {
            if (cc_run >= E164_MAX_DIGITS + 1) return LINEERR_INVALADDRESS;
            cc_buf[cc_run++] = *p++;
        }
        cc_buf[cc_run] = '\0';

        uint32_t cc_len = 0;
        if (cc_run <= 3) {
            cc_len = cc_run;
        } else {
            cc_len = tapi_match_cc_prefix(cc_buf, cc_run);
            if (cc_len == 0) cc_len = 3;
        }

        uint32_t pos = 0;
        for (uint32_t i = 0; i < cc_len; i++) {
            out->cc_str[i] = cc_buf[i];
        }
        out->cc_str[cc_len] = '\0';
        out->country_code = tapi_parse_u32(out->cc_str);
        out->total_digits += cc_len;

        /* Any leftover digits from the first run belong to subscriber. */
        uint32_t sub_pos = 0;
        for (uint32_t i = cc_len; i < cc_run; i++) {
            if (out->total_digits >= E164_MAX_DIGITS) return LINEERR_INVALADDRESS;
            tapi_append_char(out->subscriber, TAPI_SUB_MAX, &sub_pos, cc_buf[i]);
            out->total_digits++;
        }

        while (*p && tapi_is_space((BYTE)*p)) p++;

        /* Optional area code in parentheses: "(AC)" */
        if (*p == '(' && sub_pos == 0) {
            p++;
            uint32_t ac_pos = 0;
            while (*p && *p != ')') {
                if (tapi_is_digit((BYTE)*p)) {
                    if (out->total_digits >= E164_MAX_DIGITS) return LINEERR_INVALADDRESS;
                    if (!tapi_append_char(out->area_code, TAPI_AC_MAX, &ac_pos, *p)) {
                        return LINEERR_INVALADDRESS;
                    }
                    out->total_digits++;
                } else if (!tapi_is_space((BYTE)*p) && *p != '-') {
                    return LINEERR_INVALADDRESS;
                }
                p++;
            }
            if (*p != ')') return LINEERR_INVALADDRESS;
            p++;
            if (ac_pos > 0) out->has_area_code = TRUE;
        }

        while (*p && tapi_is_space((BYTE)*p)) p++;

        /* Subscriber digits (spaces, hyphens, dots allowed as visual separators). */
        uint32_t extra_pos = 0;
        BOOL in_extra = FALSE;
        while (*p) {
            BYTE c = (BYTE)*p;
            if (!in_extra && (c == ',' || c == ';' || c == '!' || c == 'W' || c == 'w' ||
                              c == 'P' || c == 'p' || c == 'T' || c == 't')) {
                in_extra = TRUE;
            }
            if (in_extra) {
                if (!tapi_is_dialable(c)) return LINEERR_INVALADDRESS;
                if (!tapi_append_char(out->extra, TAPI_SUB_MAX, &extra_pos, *p)) {
                    return LINEERR_INVALADDRESS;
                }
            } else if (tapi_is_digit(c)) {
                if (out->total_digits >= E164_MAX_DIGITS) return LINEERR_INVALADDRESS;
                if (!tapi_append_char(out->subscriber, TAPI_SUB_MAX, &sub_pos, *p)) {
                    return LINEERR_INVALADDRESS;
                }
                out->total_digits++;
            } else if (c == ' ' || c == '-' || c == '.' || c == '(' || c == ')') {
                /* Visual separator ignored in normalized subscriber digits. */
            } else {
                return LINEERR_INVALADDRESS;
            }
            p++;
        }

        if (out->subscriber[0] == '\0' && !out->has_area_code) {
            return LINEERR_INVALADDRESS;
        }
        (void)pos;
        return LINEERR_OK;
    }

    /* Non-canonical address: collect dialable digits and modifiers. */
    uint32_t sub_pos = 0;
    uint32_t extra_pos = 0;
    BOOL in_extra = FALSE;
    while (*p) {
        BYTE c = (BYTE)*p;
        if (!in_extra && (c == ',' || c == ';' || c == '!' || c == 'W' || c == 'w' ||
                          c == 'P' || c == 'p' || c == 'T' || c == 't')) {
            in_extra = TRUE;
        }
        if (in_extra) {
            if (tapi_is_dialable(c)) {
                tapi_append_char(out->extra, TAPI_SUB_MAX, &extra_pos, *p);
            } else if (!tapi_is_space(c)) {
                return LINEERR_INVALADDRESS;
            }
        } else if (tapi_is_digit(c) || c == '*' || c == '#') {
            if (!tapi_append_char(out->subscriber, TAPI_SUB_MAX, &sub_pos, *p)) {
                return LINEERR_INVALADDRESS;
            }
            if (tapi_is_digit(c)) out->total_digits++;
        } else if (c == ' ' || c == '-' || c == '.' || c == '(' || c == ')') {
            /* Visual separator. */
        } else {
            return LINEERR_INVALADDRESS;
        }
        p++;
    }

    if (out->subscriber[0] == '\0' && out->extra[0] == '\0') {
        return LINEERR_INVALADDRESS;
    }
    return LINEERR_OK;
}

static LONG tapi_format_canonical_internal(const tapi_e164_t *e, char *out, uint32_t cap) {
    if (!e || !out || cap == 0) return LINEERR_INVALPOINTER;
    out[0] = '\0';
    if (!e->is_canonical && e->cc_str[0] == '\0') return LINEERR_INVALADDRESS;

    uint32_t pos = 0;
    if (!tapi_append_char(out, cap, &pos, '+')) return LINEERR_STRUCTURETOOSMALL;
    if (!tapi_append_str(out, cap, &pos, e->cc_str)) return LINEERR_STRUCTURETOOSMALL;

    if (e->has_area_code && e->area_code[0] != '\0') {
        if (!tapi_append_str(out, cap, &pos, " (")) return LINEERR_STRUCTURETOOSMALL;
        if (!tapi_append_str(out, cap, &pos, e->area_code)) return LINEERR_STRUCTURETOOSMALL;
        if (!tapi_append_char(out, cap, &pos, ')')) return LINEERR_STRUCTURETOOSMALL;
    }

    if (e->subscriber[0] != '\0') {
        if (!tapi_append_char(out, cap, &pos, ' ')) return LINEERR_STRUCTURETOOSMALL;
        if (!tapi_append_str(out, cap, &pos, e->subscriber)) return LINEERR_STRUCTURETOOSMALL;
    }

    if (e->extra[0] != '\0') {
        if (!tapi_append_str(out, cap, &pos, e->extra)) return LINEERR_STRUCTURETOOSMALL;
    }
    return LINEERR_OK;
}

static LONG tapi_format_dialable_internal(const char *src, char *out, uint32_t cap) {
    if (!src || !out || cap == 0) return LINEERR_INVALPOINTER;
    out[0] = '\0';
    uint32_t pos = 0;
    for (uint32_t i = 0; src[i] != '\0'; i++) {
        BYTE c = (BYTE)src[i];
        if (i == 0 && c == '+') {
            if (!tapi_append_char(out, cap, &pos, '+')) return LINEERR_STRUCTURETOOSMALL;
        } else if (tapi_is_dialable(c)) {
            if (!tapi_append_char(out, cap, &pos, (char)c)) return LINEERR_STRUCTURETOOSMALL;
        }
    }
    return LINEERR_OK;
}

static LONG tapi_format_displayable_internal(const tapi_e164_t *e, char *out, uint32_t cap) {
    if (!e || !out || cap == 0) return LINEERR_INVALPOINTER;
    out[0] = '\0';
    uint32_t pos = 0;

    if (e->is_canonical && e->cc_str[0] != '\0') {
        if (!tapi_append_char(out, cap, &pos, '+')) return LINEERR_STRUCTURETOOSMALL;
        if (!tapi_append_str(out, cap, &pos, e->cc_str)) return LINEERR_STRUCTURETOOSMALL;
        if (e->has_area_code && e->area_code[0] != '\0') {
            if (!tapi_append_str(out, cap, &pos, " (")) return LINEERR_STRUCTURETOOSMALL;
            if (!tapi_append_str(out, cap, &pos, e->area_code)) return LINEERR_STRUCTURETOOSMALL;
            if (!tapi_append_char(out, cap, &pos, ')')) return LINEERR_STRUCTURETOOSMALL;
        }
        if (e->subscriber[0] != '\0') {
            if (!tapi_append_char(out, cap, &pos, ' ')) return LINEERR_STRUCTURETOOSMALL;
            uint32_t slen = tapi_strlen(e->subscriber);
            if (e->country_code == 1 && slen == 7) {
                for (uint32_t i = 0; i < 3; i++) {
                    if (!tapi_append_char(out, cap, &pos, e->subscriber[i])) {
                        return LINEERR_STRUCTURETOOSMALL;
                    }
                }
                if (!tapi_append_char(out, cap, &pos, '-')) return LINEERR_STRUCTURETOOSMALL;
                if (!tapi_append_str(out, cap, &pos, e->subscriber + 3)) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            } else {
                if (!tapi_append_str(out, cap, &pos, e->subscriber)) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
        }
    } else {
        uint32_t slen = tapi_strlen(e->subscriber);
        if (slen == 10) {
            if (!tapi_append_char(out, cap, &pos, '(')) return LINEERR_STRUCTURETOOSMALL;
            for (uint32_t i = 0; i < 3; i++) {
                if (!tapi_append_char(out, cap, &pos, e->subscriber[i])) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
            if (!tapi_append_str(out, cap, &pos, ") ")) return LINEERR_STRUCTURETOOSMALL;
            for (uint32_t i = 3; i < 6; i++) {
                if (!tapi_append_char(out, cap, &pos, e->subscriber[i])) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
            if (!tapi_append_char(out, cap, &pos, '-')) return LINEERR_STRUCTURETOOSMALL;
            if (!tapi_append_str(out, cap, &pos, e->subscriber + 6)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        } else if (slen == 7) {
            for (uint32_t i = 0; i < 3; i++) {
                if (!tapi_append_char(out, cap, &pos, e->subscriber[i])) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
            if (!tapi_append_char(out, cap, &pos, '-')) return LINEERR_STRUCTURETOOSMALL;
            if (!tapi_append_str(out, cap, &pos, e->subscriber + 3)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        } else {
            if (!tapi_append_str(out, cap, &pos, e->subscriber)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        }
    }

    if (e->extra[0] != '\0') {
        if (!tapi_append_str(out, cap, &pos, e->extra)) return LINEERR_STRUCTURETOOSMALL;
    }
    return LINEERR_OK;
}

/* ---- Dialing locations ---- */

typedef struct {
    BOOL  used;
    DWORD location_id;
    DWORD country_code;
    char  name[TAPI_LOC_NAME_MAX];
    char  area_code[TAPI_AC_MAX];
    char  local_access[TAPI_PREFIX_MAX];
    char  ld_access[TAPI_PREFIX_MAX];
    char  intl_access[TAPI_PREFIX_MAX];
    char  call_waiting[TAPI_PREFIX_MAX];
} tapi_location_t;

/* ---- Apps, Lines, Calls, Events ---- */

typedef struct {
    BOOL     used;
    DWORD    gen;
    HLINEAPP handle;
    DWORD    api_version;
    DWORD    num_devs;
    DWORD    callback_instance;
} tapi_app_t;

typedef struct {
    BOOL     used;
    DWORD    gen;
    HLINE    handle;
    HLINEAPP app_handle;
    DWORD    device_id;
    DWORD    api_version;
    DWORD    privileges;
    DWORD    media_modes;
    DWORD    bearer_mode;
} tapi_line_t;

typedef struct {
    BOOL     used;
    DWORD    gen;
    HCALL    handle;
    HLINE    line_handle;
    DWORD    device_id;
    DWORD    state;
    DWORD    state_mode;
    DWORD    prev_state;
    DWORD    state_changes;
    DWORD    privilege;
    DWORD    origin;
    DWORD    reason;
    DWORD    bearer_mode;
    DWORD    media_mode;
    DWORD    disconnect_mode;
    char     orig_address[TAPI_ADDR_MAX];
    char     dialable_address[TAPI_ADDR_MAX];
    char     displayable_address[TAPI_ADDR_MAX];
    char     caller_id[TAPI_ADDR_MAX];
} tapi_call_t;

typedef struct {
    DWORD h_device;
    DWORD dw_message;
    DWORD dw_param1;
    DWORD dw_param2;
    DWORD dw_param3;
} tapi_event_t;

/* ---- Global static state pools ---- */

static tapi_location_t g_locations[TAPI_MAX_LOCATIONS];
static DWORD           g_current_location_id;
static DWORD           g_next_location_id;

static tapi_app_t      g_apps[TAPI_MAX_APPS];
static tapi_line_t     g_lines[TAPI_MAX_LINES];
static tapi_call_t     g_calls[TAPI_MAX_CALLS];

static tapi_event_t    g_events[TAPI_MAX_EVENTS];
static uint32_t        g_event_head;
static uint32_t        g_event_count;

static DWORD           g_gen_counter;
static BOOL            g_initialized_once;

static BYTE            g_scratch[TAPI_SCRATCH_SIZE];

static void tapi_push_event(DWORD h_device, DWORD msg, DWORD p1, DWORD p2, DWORD p3) {
    uint32_t idx;
    if (g_event_count < TAPI_MAX_EVENTS) {
        idx = (g_event_head + g_event_count) % TAPI_MAX_EVENTS;
        g_event_count++;
    } else {
        idx = g_event_head;
        g_event_head = (g_event_head + 1) % TAPI_MAX_EVENTS;
    }
    g_events[idx].h_device = h_device;
    g_events[idx].dw_message = msg;
    g_events[idx].dw_param1 = p1;
    g_events[idx].dw_param2 = p2;
    g_events[idx].dw_param3 = p3;
}

static void tapi_ensure_init(void) {
    if (g_initialized_once) return;
    g_initialized_once = TRUE;
    g_gen_counter = 1;
    g_next_location_id = 1;
    g_current_location_id = 0;

    tapi_memset(g_locations, 0, sizeof(g_locations));
    tapi_memset(g_apps, 0, sizeof(g_apps));
    tapi_memset(g_lines, 0, sizeof(g_lines));
    tapi_memset(g_calls, 0, sizeof(g_calls));
    tapi_memset(g_events, 0, sizeof(g_events));
    g_event_head = 0;
    g_event_count = 0;

    /* Default location 0: United States, +1 (415) */
    g_locations[0].used = TRUE;
    g_locations[0].location_id = 0;
    g_locations[0].country_code = 1;
    tapi_strcpy_trunc(g_locations[0].name, TAPI_LOC_NAME_MAX, "Default US Location");
    tapi_strcpy_trunc(g_locations[0].area_code, TAPI_AC_MAX, "415");
    tapi_strcpy_trunc(g_locations[0].local_access, TAPI_PREFIX_MAX, "");
    tapi_strcpy_trunc(g_locations[0].ld_access, TAPI_PREFIX_MAX, "1");
    tapi_strcpy_trunc(g_locations[0].intl_access, TAPI_PREFIX_MAX, "011");
    tapi_strcpy_trunc(g_locations[0].call_waiting, TAPI_PREFIX_MAX, "*70");
}

static tapi_location_t *tapi_find_location(DWORD location_id) {
    for (uint32_t i = 0; i < TAPI_MAX_LOCATIONS; i++) {
        if (g_locations[i].used && g_locations[i].location_id == location_id) {
            return &g_locations[i];
        }
    }
    return NULL;
}

static tapi_app_t *tapi_lookup_app(HLINEAPP h) {
    if ((h & 0xF0000000u) != TAPI_HANDLE_APP_TAG) return NULL;
    uint32_t idx = (h & 0x0000FFFFu);
    DWORD gen = (h >> 16) & 0x0FFFu;
    if (idx >= TAPI_MAX_APPS) return NULL;
    if (!g_apps[idx].used || g_apps[idx].gen != gen) return NULL;
    return &g_apps[idx];
}

static tapi_line_t *tapi_lookup_line(HLINE h) {
    if ((h & 0xF0000000u) != TAPI_HANDLE_LINE_TAG) return NULL;
    uint32_t idx = (h & 0x0000FFFFu);
    DWORD gen = (h >> 16) & 0x0FFFu;
    if (idx >= TAPI_MAX_LINES) return NULL;
    if (!g_lines[idx].used || g_lines[idx].gen != gen) return NULL;
    return &g_lines[idx];
}

static tapi_call_t *tapi_lookup_call(HCALL h) {
    if ((h & 0xF0000000u) != TAPI_HANDLE_CALL_TAG) return NULL;
    uint32_t idx = (h & 0x0000FFFFu);
    DWORD gen = (h >> 16) & 0x0FFFu;
    if (idx >= TAPI_MAX_CALLS) return NULL;
    if (!g_calls[idx].used || g_calls[idx].gen != gen) return NULL;
    return &g_calls[idx];
}

static DWORD tapi_next_gen(void) {
    DWORD g = (g_gen_counter++) & 0x0FFFu;
    if (g == 0) g = (g_gen_counter++) & 0x0FFFu;
    return g;
}

/* ---- Call state machine transition table (tapi.h) ---- */

static BOOL tapi_can_transition_internal(DWORD from, DWORD to) {
    if (from == to) return FALSE;
    switch (from) {
    case LINECALLSTATE_IDLE:
        return (to == LINECALLSTATE_OFFERING ||
                to == LINECALLSTATE_DIALTONE ||
                to == LINECALLSTATE_DIALING) ? TRUE : FALSE;

    case LINECALLSTATE_OFFERING:
        return (to == LINECALLSTATE_ACCEPTED ||
                to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_ACCEPTED:
        return (to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_DIALTONE:
        return (to == LINECALLSTATE_DIALING ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_DIALING:
        return (to == LINECALLSTATE_PROCEEDING ||
                to == LINECALLSTATE_RINGBACK ||
                to == LINECALLSTATE_BUSY ||
                to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_SPECIALINFO ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_PROCEEDING:
        return (to == LINECALLSTATE_RINGBACK ||
                to == LINECALLSTATE_BUSY ||
                to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_SPECIALINFO ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_RINGBACK:
        return (to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_BUSY ||
                to == LINECALLSTATE_SPECIALINFO ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_BUSY:
    case LINECALLSTATE_SPECIALINFO:
        return (to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_CONNECTED:
        return (to == LINECALLSTATE_ONHOLD ||
                to == LINECALLSTATE_ONHOLDPENDCONF ||
                to == LINECALLSTATE_ONHOLDPENDTRANSFER ||
                to == LINECALLSTATE_CONFERENCED ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_ONHOLD:
        return (to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_ONHOLDPENDCONF ||
                to == LINECALLSTATE_ONHOLDPENDTRANSFER ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_ONHOLDPENDCONF:
        return (to == LINECALLSTATE_CONFERENCED ||
                to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_ONHOLD ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_ONHOLDPENDTRANSFER:
        return (to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_ONHOLD ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_CONFERENCED:
        return (to == LINECALLSTATE_CONNECTED ||
                to == LINECALLSTATE_ONHOLD ||
                to == LINECALLSTATE_DISCONNECTED ||
                to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    case LINECALLSTATE_DISCONNECTED:
        return (to == LINECALLSTATE_IDLE) ? TRUE : FALSE;

    default:
        return FALSE;
    }
}

static LONG tapi_transition_call(tapi_call_t *call, DWORD new_state, DWORD mode) {
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (!tapi_can_transition_internal(call->state, new_state)) {
        return LINEERR_INVALCALLSTATE;
    }
    call->prev_state = call->state;
    call->state = new_state;
    call->state_mode = mode;
    call->state_changes++;
    if (new_state == LINECALLSTATE_DISCONNECTED) {
        call->disconnect_mode = mode;
    }
    tapi_push_event(call->handle, LINE_CALLSTATE, new_state, mode, call->privilege);
    return LINEERR_OK;
}

/* ---- Address translation helper (lineTranslateAddressA core) ---- */

static LONG tapi_translate_internal(
    const tapi_location_t *loc,
    const char *addr_in,
    DWORD translate_options,
    char *dialable_out,
    uint32_t dialable_cap,
    char *displayable_out,
    uint32_t displayable_cap,
    DWORD *result_flags_out,
    DWORD *dest_country_out
) {
    if (!loc || !addr_in || !dialable_out || !displayable_out) {
        return LINEERR_INVALPOINTER;
    }
    dialable_out[0] = '\0';
    displayable_out[0] = '\0';
    if (result_flags_out) *result_flags_out = 0;
    if (dest_country_out) *dest_country_out = 0;

    tapi_e164_t parsed;
    LONG rc = tapi_e164_parse_internal(addr_in, &parsed);
    if (rc != LINEERR_OK) return rc;

    DWORD flags = 0;
    uint32_t dpos = 0;

    if (translate_options & LINETRANSLATEOPTION_CANCELCALLWAITING) {
        if (loc->call_waiting[0] != '\0') {
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, loc->call_waiting)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
            flags |= LINETRANSLATERESULT_CANCELCALLWAITING;
        }
    }

    if (parsed.is_canonical) {
        flags |= LINETRANSLATERESULT_CANONICAL;
        if (dest_country_out) *dest_country_out = parsed.country_code;

        BOOL force_local = (translate_options & LINETRANSLATEOPTION_FORCELOCAL) ? TRUE : FALSE;
        BOOL force_ld = (translate_options & LINETRANSLATEOPTION_FORCELD) ? TRUE : FALSE;

        if (parsed.country_code != loc->country_code) {
            /* International call. */
            flags |= LINETRANSLATERESULT_INTERNATIONAL;
            const char *intl = loc->intl_access;
            if (intl[0] == '\0') {
                const tapi_country_info_t *ci = tapi_find_country(loc->country_code);
                intl = (ci && ci->intl_prefix[0] != '\0') ? ci->intl_prefix : "011";
            }
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, intl)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.cc_str)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
            if (parsed.has_area_code) {
                if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.area_code)) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.subscriber)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        } else {
            /* Same country: decide local vs long distance. */
            BOOL same_area = (parsed.has_area_code &&
                              tapi_strcmp(parsed.area_code, loc->area_code) == 0)
                                 ? TRUE : FALSE;
            if (force_local || (same_area && !force_ld)) {
                flags |= LINETRANSLATERESULT_LOCAL;
                if (loc->local_access[0] != '\0') {
                    if (!tapi_append_str(dialable_out, dialable_cap, &dpos, loc->local_access)) {
                        return LINEERR_STRUCTURETOOSMALL;
                    }
                }
                if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.subscriber)) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            } else {
                flags |= LINETRANSLATERESULT_LONGDISTANCE;
                const char *ld = loc->ld_access;
                if (ld[0] == '\0') {
                    const tapi_country_info_t *ci = tapi_find_country(loc->country_code);
                    if (ci) ld = ci->trunk_prefix;
                }
                if (ld[0] != '\0') {
                    if (!tapi_append_str(dialable_out, dialable_cap, &dpos, ld)) {
                        return LINEERR_STRUCTURETOOSMALL;
                    }
                }
                if (parsed.has_area_code) {
                    if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.area_code)) {
                        return LINEERR_STRUCTURETOOSMALL;
                    }
                }
                if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.subscriber)) {
                    return LINEERR_STRUCTURETOOSMALL;
                }
            }
        }

        if (parsed.extra[0] != '\0') {
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.extra)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        }

        rc = tapi_format_displayable_internal(&parsed, displayable_out, displayable_cap);
        if (rc != LINEERR_OK) return rc;
    } else {
        /* Non-canonical: strip formatting into dialable, keep readable displayable. */
        flags |= LINETRANSLATERESULT_LOCAL;
        if (dest_country_out) *dest_country_out = loc->country_code;
        if (loc->local_access[0] != '\0') {
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, loc->local_access)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        }
        if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.subscriber)) {
            return LINEERR_STRUCTURETOOSMALL;
        }
        if (parsed.extra[0] != '\0') {
            if (!tapi_append_str(dialable_out, dialable_cap, &dpos, parsed.extra)) {
                return LINEERR_STRUCTURETOOSMALL;
            }
        }
        rc = tapi_format_displayable_internal(&parsed, displayable_out, displayable_cap);
        if (rc != LINEERR_OK) return rc;
    }

    if (result_flags_out) *result_flags_out = flags;
    return LINEERR_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD tapi_api_version(void) {
    return TAPI_CURRENT_VERSION;
}

WASM_EXPORT BYTE *tapi_scratch_ptr(void) {
    tapi_ensure_init();
    return g_scratch;
}

WASM_EXPORT uint32_t tapi_scratch_size(void) {
    return TAPI_SCRATCH_SIZE;
}

WASM_EXPORT void tapi_reset(void) {
    g_initialized_once = FALSE;
    tapi_ensure_init();
}

WASM_EXPORT BOOL tapi_is_digit_byte(BYTE c) {
    return tapi_is_digit(c);
}

WASM_EXPORT BOOL tapi_is_dialable_byte(BYTE c) {
    return tapi_is_dialable(c);
}

WASM_EXPORT BOOL tapi_can_call_state_transition(DWORD from_state, DWORD to_state) {
    return tapi_can_transition_internal(from_state, to_state);
}

WASM_EXPORT const char *tapi_call_state_name(DWORD state) {
    switch (state) {
    case LINECALLSTATE_IDLE:                return "IDLE";
    case LINECALLSTATE_OFFERING:            return "OFFERING";
    case LINECALLSTATE_ACCEPTED:            return "ACCEPTED";
    case LINECALLSTATE_DIALTONE:            return "DIALTONE";
    case LINECALLSTATE_DIALING:             return "DIALING";
    case LINECALLSTATE_RINGBACK:            return "RINGBACK";
    case LINECALLSTATE_BUSY:                return "BUSY";
    case LINECALLSTATE_SPECIALINFO:         return "SPECIALINFO";
    case LINECALLSTATE_CONNECTED:           return "CONNECTED";
    case LINECALLSTATE_PROCEEDING:          return "PROCEEDING";
    case LINECALLSTATE_ONHOLD:              return "ONHOLD";
    case LINECALLSTATE_CONFERENCED:         return "CONFERENCED";
    case LINECALLSTATE_ONHOLDPENDCONF:      return "ONHOLDPENDCONF";
    case LINECALLSTATE_ONHOLDPENDTRANSFER:  return "ONHOLDPENDTRANSFER";
    case LINECALLSTATE_DISCONNECTED:        return "DISCONNECTED";
    default:                                return "UNKNOWN";
    }
}

WASM_EXPORT const char *tapi_error_name(LONG err) {
    switch (err) {
    case LINEERR_OK:                        return "LINEERR_OK";
    case LINEERR_ALLOCATED:                 return "LINEERR_ALLOCATED";
    case LINEERR_BADDEVICEID:               return "LINEERR_BADDEVICEID";
    case LINEERR_BEARERMODEUNAVAIL:         return "LINEERR_BEARERMODEUNAVAIL";
    case LINEERR_CALLUNAVAIL:               return "LINEERR_CALLUNAVAIL";
    case LINEERR_INCOMPATIBLEAPIVERSION:    return "LINEERR_INCOMPATIBLEAPIVERSION";
    case LINEERR_INVALADDRESS:              return "LINEERR_INVALADDRESS";
    case LINEERR_INVALAPPHANDLE:            return "LINEERR_INVALAPPHANDLE";
    case LINEERR_INVALCALLHANDLE:           return "LINEERR_INVALCALLHANDLE";
    case LINEERR_INVALCALLPRIVILEGE:        return "LINEERR_INVALCALLPRIVILEGE";
    case LINEERR_INVALCALLSTATE:            return "LINEERR_INVALCALLSTATE";
    case LINEERR_INVALCOUNTRYCODE:          return "LINEERR_INVALCOUNTRYCODE";
    case LINEERR_INVALDIGITS:               return "LINEERR_INVALDIGITS";
    case LINEERR_INVALLINEHANDLE:           return "LINEERR_INVALLINEHANDLE";
    case LINEERR_INVALLINESTATE:            return "LINEERR_INVALLINESTATE";
    case LINEERR_INVALLOCATION:             return "LINEERR_INVALLOCATION";
    case LINEERR_INVALMEDIAMODE:            return "LINEERR_INVALMEDIAMODE";
    case LINEERR_INVALPARAM:                return "LINEERR_INVALPARAM";
    case LINEERR_INVALPOINTER:              return "LINEERR_INVALPOINTER";
    case LINEERR_NODEVICE:                  return "LINEERR_NODEVICE";
    case LINEERR_NOMEM:                     return "LINEERR_NOMEM";
    case LINEERR_OPERATIONFAILED:           return "LINEERR_OPERATIONFAILED";
    case LINEERR_OPERATIONUNAVAIL:          return "LINEERR_OPERATIONUNAVAIL";
    case LINEERR_RESOURCEUNAVAIL:           return "LINEERR_RESOURCEUNAVAIL";
    case LINEERR_STRUCTURETOOSMALL:         return "LINEERR_STRUCTURETOOSMALL";
    case LINEERR_UNINITIALIZED:             return "LINEERR_UNINITIALIZED";
    default:                                return "LINEERR_UNKNOWN";
    }
}

/* ---- E.164 exported helpers ---- */

WASM_EXPORT LONG tapi_e164_validate(const char *addr) {
    tapi_e164_t parsed;
    LONG rc = tapi_e164_parse_internal(addr, &parsed);
    if (rc != LINEERR_OK) return rc;
    return parsed.is_canonical ? LINEERR_OK : LINEERR_INVALADDRESS;
}

WASM_EXPORT LONG tapi_e164_normalize(const char *addr, char *canonical_out, uint32_t cap) {
    tapi_e164_t parsed;
    LONG rc = tapi_e164_parse_internal(addr, &parsed);
    if (rc != LINEERR_OK) return rc;
    if (!parsed.is_canonical) return LINEERR_INVALADDRESS;
    return tapi_format_canonical_internal(&parsed, canonical_out, cap);
}

WASM_EXPORT LONG tapi_e164_to_dialable(const char *addr, char *out, uint32_t cap) {
    return tapi_format_dialable_internal(addr, out, cap);
}

WASM_EXPORT LONG tapi_e164_to_displayable(const char *addr, char *out, uint32_t cap) {
    tapi_e164_t parsed;
    LONG rc = tapi_e164_parse_internal(addr, &parsed);
    if (rc != LINEERR_OK) return rc;
    return tapi_format_displayable_internal(&parsed, out, cap);
}

WASM_EXPORT LONG tapi_e164_parse_parts(
    const char *addr,
    DWORD *country_code_out,
    char *area_code_out,
    uint32_t area_cap,
    char *subscriber_out,
    uint32_t sub_cap,
    DWORD *is_canonical_out
) {
    tapi_e164_t parsed;
    LONG rc = tapi_e164_parse_internal(addr, &parsed);
    if (rc != LINEERR_OK) return rc;
    if (country_code_out) *country_code_out = parsed.country_code;
    if (is_canonical_out) *is_canonical_out = parsed.is_canonical ? 1u : 0u;
    if (area_code_out && area_cap > 0) {
        tapi_strcpy_trunc(area_code_out, area_cap, parsed.area_code);
    }
    if (subscriber_out && sub_cap > 0) {
        tapi_strcpy_trunc(subscriber_out, sub_cap, parsed.subscriber);
    }
    return LINEERR_OK;
}

/* ---- Location management ---- */

WASM_EXPORT LONG lineSetCurrentLocation(HLINEAPP h_app, DWORD location_id) {
    tapi_ensure_init();
    if (!tapi_lookup_app(h_app)) return LINEERR_INVALAPPHANDLE;
    if (!tapi_find_location(location_id)) return LINEERR_INVALLOCATION;
    g_current_location_id = location_id;
    return LINEERR_OK;
}

WASM_EXPORT DWORD lineGetCurrentLocation(void) {
    tapi_ensure_init();
    return g_current_location_id;
}

WASM_EXPORT LONG lineAddLocation(
    DWORD country_code,
    const char *name,
    const char *area_code,
    const char *local_access,
    const char *ld_access,
    const char *intl_access,
    const char *call_waiting,
    DWORD *location_id_out
) {
    tapi_ensure_init();
    if (country_code == 0 || country_code > 999) return LINEERR_INVALCOUNTRYCODE;
    if (!location_id_out) return LINEERR_INVALPOINTER;

    for (uint32_t i = 0; i < TAPI_MAX_LOCATIONS; i++) {
        if (!g_locations[i].used) {
            tapi_location_t *loc = &g_locations[i];
            tapi_memset(loc, 0, sizeof(*loc));
            loc->used = TRUE;
            loc->location_id = g_next_location_id++;
            loc->country_code = country_code;
            tapi_strcpy_trunc(loc->name, TAPI_LOC_NAME_MAX, name ? name : "Custom");
            tapi_strcpy_trunc(loc->area_code, TAPI_AC_MAX, area_code);
            tapi_strcpy_trunc(loc->local_access, TAPI_PREFIX_MAX, local_access);
            tapi_strcpy_trunc(loc->ld_access, TAPI_PREFIX_MAX, ld_access);
            tapi_strcpy_trunc(loc->intl_access, TAPI_PREFIX_MAX, intl_access);
            tapi_strcpy_trunc(loc->call_waiting, TAPI_PREFIX_MAX, call_waiting);
            *location_id_out = loc->location_id;
            return LINEERR_OK;
        }
    }
    return LINEERR_NOMEM;
}

/* ---- Core TAPI 2.2 API ---- */

WASM_EXPORT LONG lineInitializeExA(
    HLINEAPP *h_app_out,
    DWORD *num_devs_out,
    DWORD *api_version_inout,
    DWORD callback_instance
) {
    tapi_ensure_init();
    if (!h_app_out || !num_devs_out) return LINEERR_INVALPOINTER;

    DWORD req_ver = api_version_inout ? *api_version_inout : TAPI_CURRENT_VERSION;
    if (req_ver < TAPI_VERSION_1_0) return LINEERR_INCOMPATIBLEAPIVERSION;
    DWORD neg_ver = (req_ver > TAPI_CURRENT_VERSION) ? TAPI_CURRENT_VERSION : req_ver;

    for (uint32_t i = 0; i < TAPI_MAX_APPS; i++) {
        if (!g_apps[i].used) {
            DWORD gen = tapi_next_gen();
            HLINEAPP h = TAPI_HANDLE_APP_TAG | (gen << 16) | i;
            g_apps[i].used = TRUE;
            g_apps[i].gen = gen;
            g_apps[i].handle = h;
            g_apps[i].api_version = neg_ver;
            g_apps[i].num_devs = TAPI_MAX_DEVICES;
            g_apps[i].callback_instance = callback_instance;
            *h_app_out = h;
            *num_devs_out = TAPI_MAX_DEVICES;
            if (api_version_inout) *api_version_inout = neg_ver;
            return LINEERR_OK;
        }
    }
    return LINEERR_NOMEM;
}

WASM_EXPORT LONG lineNegotiateAPIVersion(
    HLINEAPP h_app,
    DWORD device_id,
    DWORD api_low_version,
    DWORD api_high_version,
    DWORD *api_version_out
) {
    tapi_ensure_init();
    if (!tapi_lookup_app(h_app)) return LINEERR_INVALAPPHANDLE;
    if (device_id >= TAPI_MAX_DEVICES) return LINEERR_BADDEVICEID;
    if (!api_version_out) return LINEERR_INVALPOINTER;
    if (api_high_version < TAPI_VERSION_1_0 || api_low_version > TAPI_CURRENT_VERSION ||
        api_low_version > api_high_version) {
        return LINEERR_INCOMPATIBLEAPIVERSION;
    }
    *api_version_out = (api_high_version < TAPI_CURRENT_VERSION)
                           ? api_high_version
                           : TAPI_CURRENT_VERSION;
    return LINEERR_OK;
}

static LONG tapi_close_line_internal(tapi_line_t *line) {
    if (!line || !line->used) return LINEERR_INVALLINEHANDLE;
    /* Clean up any calls belonging to this line. */
    for (uint32_t i = 0; i < TAPI_MAX_CALLS; i++) {
        if (g_calls[i].used && g_calls[i].line_handle == line->handle) {
            if (g_calls[i].state != LINECALLSTATE_IDLE &&
                g_calls[i].state != LINECALLSTATE_DISCONNECTED) {
                tapi_transition_call(&g_calls[i], LINECALLSTATE_DISCONNECTED,
                                     LINEDISCONNECTMODE_NORMAL);
            }
            if (g_calls[i].state != LINECALLSTATE_IDLE) {
                tapi_transition_call(&g_calls[i], LINECALLSTATE_IDLE, 0);
            }
            g_calls[i].used = FALSE;
        }
    }
    tapi_push_event(line->handle, LINE_CLOSE, line->device_id, 0, 0);
    line->used = FALSE;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineShutdown(HLINEAPP h_app) {
    tapi_ensure_init();
    tapi_app_t *app = tapi_lookup_app(h_app);
    if (!app) return LINEERR_INVALAPPHANDLE;

    for (uint32_t i = 0; i < TAPI_MAX_LINES; i++) {
        if (g_lines[i].used && g_lines[i].app_handle == h_app) {
            tapi_close_line_internal(&g_lines[i]);
        }
    }
    app->used = FALSE;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineOpenA(
    HLINEAPP h_app,
    DWORD device_id,
    HLINE *h_line_out,
    DWORD api_version,
    DWORD privileges,
    DWORD media_modes
) {
    tapi_ensure_init();
    if (!tapi_lookup_app(h_app)) return LINEERR_INVALAPPHANDLE;
    if (device_id >= TAPI_MAX_DEVICES) return LINEERR_BADDEVICEID;
    if (!h_line_out) return LINEERR_INVALPOINTER;
    if (api_version < TAPI_VERSION_1_0 || api_version > TAPI_CURRENT_VERSION) {
        return LINEERR_INCOMPATIBLEAPIVERSION;
    }
    if (privileges == 0 ||
        (privileges & ~(LINECALLPRIVILEGE_NONE | LINECALLPRIVILEGE_MONITOR |
                        LINECALLPRIVILEGE_OWNER)) != 0) {
        return LINEERR_INVALCALLPRIVILEGE;
    }
    if ((privileges & LINECALLPRIVILEGE_OWNER) && media_modes == 0) {
        return LINEERR_INVALMEDIAMODE;
    }

    for (uint32_t i = 0; i < TAPI_MAX_LINES; i++) {
        if (!g_lines[i].used) {
            DWORD gen = tapi_next_gen();
            HLINE h = TAPI_HANDLE_LINE_TAG | (gen << 16) | i;
            g_lines[i].used = TRUE;
            g_lines[i].gen = gen;
            g_lines[i].handle = h;
            g_lines[i].app_handle = h_app;
            g_lines[i].device_id = device_id;
            g_lines[i].api_version = api_version;
            g_lines[i].privileges = privileges;
            g_lines[i].media_modes = media_modes;
            g_lines[i].bearer_mode = LINEBEARERMODE_VOICE;
            *h_line_out = h;
            return LINEERR_OK;
        }
    }
    return LINEERR_NOMEM;
}

WASM_EXPORT LONG lineClose(HLINE h_line) {
    tapi_ensure_init();
    tapi_line_t *line = tapi_lookup_line(h_line);
    if (!line) return LINEERR_INVALLINEHANDLE;
    return tapi_close_line_internal(line);
}

WASM_EXPORT LONG lineTranslateAddressA(
    HLINEAPP h_app,
    DWORD device_id,
    DWORD api_version,
    const char *address_in,
    DWORD translate_options,
    char *dialable_out,
    uint32_t dialable_cap,
    char *displayable_out,
    uint32_t displayable_cap,
    DWORD *result_flags_out,
    DWORD *dest_country_out
) {
    tapi_ensure_init();
    if (!tapi_lookup_app(h_app)) return LINEERR_INVALAPPHANDLE;
    if (device_id >= TAPI_MAX_DEVICES) return LINEERR_BADDEVICEID;
    if (api_version < TAPI_VERSION_1_0 || api_version > TAPI_CURRENT_VERSION) {
        return LINEERR_INCOMPATIBLEAPIVERSION;
    }
    tapi_location_t *loc = tapi_find_location(g_current_location_id);
    if (!loc) return LINEERR_INVALLOCATION;

    return tapi_translate_internal(
        loc, address_in, translate_options,
        dialable_out, dialable_cap,
        displayable_out, displayable_cap,
        result_flags_out, dest_country_out
    );
}

static tapi_call_t *tapi_alloc_call(tapi_line_t *line) {
    for (uint32_t i = 0; i < TAPI_MAX_CALLS; i++) {
        if (!g_calls[i].used) {
            DWORD gen = tapi_next_gen();
            HCALL h = TAPI_HANDLE_CALL_TAG | (gen << 16) | i;
            tapi_memset(&g_calls[i], 0, sizeof(g_calls[i]));
            g_calls[i].used = TRUE;
            g_calls[i].gen = gen;
            g_calls[i].handle = h;
            g_calls[i].line_handle = line->handle;
            g_calls[i].device_id = line->device_id;
            g_calls[i].state = LINECALLSTATE_IDLE;
            g_calls[i].prev_state = LINECALLSTATE_IDLE;
            g_calls[i].bearer_mode = line->bearer_mode;
            g_calls[i].media_mode = LINEMEDIAMODE_INTERACTIVEVOICE;
            return &g_calls[i];
        }
    }
    return NULL;
}

WASM_EXPORT LONG lineMakeCallA(
    HLINE h_line,
    HCALL *h_call_out,
    const char *dest_address,
    DWORD country_code
) {
    tapi_ensure_init();
    tapi_line_t *line = tapi_lookup_line(h_line);
    if (!line) return LINEERR_INVALLINEHANDLE;
    if (!h_call_out) return LINEERR_INVALPOINTER;

    char dialable[TAPI_ADDR_MAX];
    char displayable[TAPI_ADDR_MAX];
    dialable[0] = '\0';
    displayable[0] = '\0';

    BOOL has_addr = (dest_address && dest_address[0] != '\0') ? TRUE : FALSE;
    if (has_addr) {
        tapi_location_t *loc = tapi_find_location(g_current_location_id);
        if (!loc) return LINEERR_INVALLOCATION;
        DWORD dest_cc = 0;
        DWORD flags = 0;
        LONG trc = tapi_translate_internal(
            loc, dest_address, 0,
            dialable, TAPI_ADDR_MAX,
            displayable, TAPI_ADDR_MAX,
            &flags, &dest_cc
        );
        if (trc != LINEERR_OK) return trc;
        (void)country_code;
    }

    tapi_call_t *call = tapi_alloc_call(line);
    if (!call) return LINEERR_CALLUNAVAIL;

    call->privilege = LINECALLPRIVILEGE_OWNER;
    call->origin = LINECALLORIGIN_OUTBOUND;
    call->reason = LINECALLREASON_DIRECT;
    if (has_addr) {
        tapi_strcpy_trunc(call->orig_address, TAPI_ADDR_MAX, dest_address);
        tapi_strcpy_trunc(call->dialable_address, TAPI_ADDR_MAX, dialable);
        tapi_strcpy_trunc(call->displayable_address, TAPI_ADDR_MAX, displayable);
        tapi_transition_call(call, LINECALLSTATE_DIALING, 0);
    } else {
        tapi_transition_call(call, LINECALLSTATE_DIALTONE, 0);
    }

    *h_call_out = call->handle;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineSimulateInboundCall(
    HLINE h_line,
    HCALL *h_call_out,
    const char *caller_address
) {
    tapi_ensure_init();
    tapi_line_t *line = tapi_lookup_line(h_line);
    if (!line) return LINEERR_INVALLINEHANDLE;
    if (!h_call_out) return LINEERR_INVALPOINTER;

    tapi_call_t *call = tapi_alloc_call(line);
    if (!call) return LINEERR_CALLUNAVAIL;

    call->privilege = (line->privileges & LINECALLPRIVILEGE_OWNER)
                          ? LINECALLPRIVILEGE_OWNER
                          : LINECALLPRIVILEGE_MONITOR;
    call->origin = LINECALLORIGIN_EXTERNAL;
    call->reason = LINECALLREASON_DIRECT;
    if (caller_address && caller_address[0] != '\0') {
        tapi_strcpy_trunc(call->caller_id, TAPI_ADDR_MAX, caller_address);
        tapi_strcpy_trunc(call->orig_address, TAPI_ADDR_MAX, caller_address);
        tapi_e164_t parsed;
        if (tapi_e164_parse_internal(caller_address, &parsed) == LINEERR_OK) {
            tapi_format_displayable_internal(&parsed, call->displayable_address, TAPI_ADDR_MAX);
        }
        tapi_format_dialable_internal(caller_address, call->dialable_address, TAPI_ADDR_MAX);
    }

    tapi_transition_call(call, LINECALLSTATE_OFFERING, 0);
    *h_call_out = call->handle;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineDialA(HCALL h_call, const char *dest_address) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (!dest_address || dest_address[0] == '\0') return LINEERR_INVALADDRESS;
    if (call->state != LINECALLSTATE_DIALTONE && call->state != LINECALLSTATE_DIALING) {
        return LINEERR_INVALCALLSTATE;
    }

    char dialable[TAPI_ADDR_MAX];
    LONG rc = tapi_format_dialable_internal(dest_address, dialable, TAPI_ADDR_MAX);
    if (rc != LINEERR_OK) return rc;
    if (dialable[0] == '\0') return LINEERR_INVALDIGITS;

    uint32_t cur_len = tapi_strlen(call->dialable_address);
    tapi_append_str(call->dialable_address, TAPI_ADDR_MAX, &cur_len, dialable);
    if (call->orig_address[0] == '\0') {
        tapi_strcpy_trunc(call->orig_address, TAPI_ADDR_MAX, dest_address);
    }
    if (call->state == LINECALLSTATE_DIALTONE) {
        return tapi_transition_call(call, LINECALLSTATE_DIALING, 0);
    }
    return LINEERR_OK;
}

WASM_EXPORT LONG lineAccept(HCALL h_call) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (call->state != LINECALLSTATE_OFFERING) return LINEERR_INVALCALLSTATE;
    return tapi_transition_call(call, LINECALLSTATE_ACCEPTED, 0);
}

WASM_EXPORT LONG lineAnswer(HCALL h_call) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (call->state != LINECALLSTATE_OFFERING && call->state != LINECALLSTATE_ACCEPTED) {
        return LINEERR_INVALCALLSTATE;
    }
    return tapi_transition_call(call, LINECALLSTATE_CONNECTED, 0);
}

WASM_EXPORT LONG lineHold(HCALL h_call) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (call->state != LINECALLSTATE_CONNECTED) return LINEERR_INVALCALLSTATE;
    return tapi_transition_call(call, LINECALLSTATE_ONHOLD, 0);
}

WASM_EXPORT LONG lineUnhold(HCALL h_call) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (call->state != LINECALLSTATE_ONHOLD) return LINEERR_INVALCALLSTATE;
    return tapi_transition_call(call, LINECALLSTATE_CONNECTED, 0);
}

WASM_EXPORT LONG lineSetCallState(HCALL h_call, DWORD new_state, DWORD mode) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    return tapi_transition_call(call, new_state, mode);
}

WASM_EXPORT LONG lineDrop(HCALL h_call, DWORD disconnect_mode) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->privilege != LINECALLPRIVILEGE_OWNER) return LINEERR_INVALCALLPRIVILEGE;
    if (call->state == LINECALLSTATE_IDLE || call->state == LINECALLSTATE_DISCONNECTED) {
        return LINEERR_INVALCALLSTATE;
    }
    DWORD mode = (disconnect_mode != 0) ? disconnect_mode : LINEDISCONNECTMODE_NORMAL;
    return tapi_transition_call(call, LINECALLSTATE_DISCONNECTED, mode);
}

WASM_EXPORT LONG lineDeallocateCall(HCALL h_call) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (call->state != LINECALLSTATE_IDLE && call->state != LINECALLSTATE_DISCONNECTED) {
        return LINEERR_INVALCALLSTATE;
    }
    if (call->state == LINECALLSTATE_DISCONNECTED) {
        tapi_transition_call(call, LINECALLSTATE_IDLE, 0);
    }
    call->used = FALSE;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineGetCallStatus(
    HCALL h_call,
    DWORD *state_out,
    DWORD *mode_out,
    DWORD *privilege_out,
    DWORD *changes_out
) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (state_out) *state_out = call->state;
    if (mode_out) *mode_out = call->state_mode;
    if (privilege_out) *privilege_out = call->privilege;
    if (changes_out) *changes_out = call->state_changes;
    return LINEERR_OK;
}

WASM_EXPORT LONG lineGetCallInfo(
    HCALL h_call,
    DWORD *origin_out,
    DWORD *reason_out,
    DWORD *bearer_out,
    DWORD *media_out,
    char *dialable_out,
    uint32_t dialable_cap,
    char *displayable_out,
    uint32_t displayable_cap
) {
    tapi_ensure_init();
    tapi_call_t *call = tapi_lookup_call(h_call);
    if (!call) return LINEERR_INVALCALLHANDLE;
    if (origin_out) *origin_out = call->origin;
    if (reason_out) *reason_out = call->reason;
    if (bearer_out) *bearer_out = call->bearer_mode;
    if (media_out) *media_out = call->media_mode;
    if (dialable_out && dialable_cap > 0) {
        tapi_strcpy_trunc(dialable_out, dialable_cap, call->dialable_address);
    }
    if (displayable_out && displayable_cap > 0) {
        tapi_strcpy_trunc(displayable_out, displayable_cap, call->displayable_address);
    }
    return LINEERR_OK;
}

WASM_EXPORT LONG lineGetLineDevStatus(
    HLINE h_line,
    DWORD *num_opens_out,
    DWORD *num_active_calls_out,
    DWORD *num_on_hold_out,
    DWORD *open_media_modes_out
) {
    tapi_ensure_init();
    tapi_line_t *line = tapi_lookup_line(h_line);
    if (!line) return LINEERR_INVALLINEHANDLE;

    DWORD opens = 0;
    DWORD media = 0;
    for (uint32_t i = 0; i < TAPI_MAX_LINES; i++) {
        if (g_lines[i].used && g_lines[i].device_id == line->device_id) {
            opens++;
            media |= g_lines[i].media_modes;
        }
    }

    DWORD active = 0;
    DWORD on_hold = 0;
    for (uint32_t i = 0; i < TAPI_MAX_CALLS; i++) {
        if (g_calls[i].used && g_calls[i].device_id == line->device_id) {
            if (g_calls[i].state != LINECALLSTATE_IDLE &&
                g_calls[i].state != LINECALLSTATE_DISCONNECTED) {
                active++;
            }
            if (g_calls[i].state == LINECALLSTATE_ONHOLD ||
                g_calls[i].state == LINECALLSTATE_ONHOLDPENDCONF ||
                g_calls[i].state == LINECALLSTATE_ONHOLDPENDTRANSFER) {
                on_hold++;
            }
        }
    }

    if (num_opens_out) *num_opens_out = opens;
    if (num_active_calls_out) *num_active_calls_out = active;
    if (num_on_hold_out) *num_on_hold_out = on_hold;
    if (open_media_modes_out) *open_media_modes_out = media;
    return LINEERR_OK;
}

/* ---- Event queue inspection ---- */

WASM_EXPORT uint32_t lineGetEventCount(void) {
    tapi_ensure_init();
    return g_event_count;
}

WASM_EXPORT LONG linePopEvent(
    DWORD *h_device_out,
    DWORD *dw_message_out,
    DWORD *dw_param1_out,
    DWORD *dw_param2_out,
    DWORD *dw_param3_out
) {
    tapi_ensure_init();
    if (g_event_count == 0) return LINEERR_OPERATIONUNAVAIL;
    tapi_event_t *ev = &g_events[g_event_head];
    if (h_device_out) *h_device_out = ev->h_device;
    if (dw_message_out) *dw_message_out = ev->dw_message;
    if (dw_param1_out) *dw_param1_out = ev->dw_param1;
    if (dw_param2_out) *dw_param2_out = ev->dw_param2;
    if (dw_param3_out) *dw_param3_out = ev->dw_param3;
    g_event_head = (g_event_head + 1) % TAPI_MAX_EVENTS;
    g_event_count--;
    return LINEERR_OK;
}

WASM_EXPORT void tapi_pool_stats(
    uint32_t *apps_out,
    uint32_t *lines_out,
    uint32_t *calls_out,
    uint32_t *locations_out,
    uint32_t *events_out
) {
    tapi_ensure_init();
    uint32_t apps = 0, lines = 0, calls = 0, locs = 0;
    for (uint32_t i = 0; i < TAPI_MAX_APPS; i++) if (g_apps[i].used) apps++;
    for (uint32_t i = 0; i < TAPI_MAX_LINES; i++) if (g_lines[i].used) lines++;
    for (uint32_t i = 0; i < TAPI_MAX_CALLS; i++) if (g_calls[i].used) calls++;
    for (uint32_t i = 0; i < TAPI_MAX_LOCATIONS; i++) if (g_locations[i].used) locs++;
    if (apps_out) *apps_out = apps;
    if (lines_out) *lines_out = lines;
    if (calls_out) *calls_out = calls;
    if (locations_out) *locations_out = locs;
    if (events_out) *events_out = g_event_count;
}
