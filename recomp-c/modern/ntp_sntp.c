/*
 * Standalone freestanding wasm32 RFC 5905 / RFC 4330 NTPv4 / SNTP
 * 48-byte wire-format packet codec, 64-bit fixed-point timestamp converter,
 * KoD classifier, clock offset/delay estimator, peer clock filter, and
 * SNTP client query builder / response validator.
 *
 * Backing library: w32time.dll (Windows Time Service / SNTP client).
 *
 * Specifications:
 *   - RFC 5905: Network Time Protocol Version 4 (NTPv4)
 *   - RFC 4330: Simple Network Time Protocol (SNTP) Version 4
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or libm imports emitted.
 *   - All 8-bit parameters callable from JS wasm use uint8_t (no signed char ABI).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Protocol constants ---- */

#define NTP_PACKET_SIZE             48u
#define NTP_CRYPTO_NAK_SIZE         52u
#define NTP_PORT                    123u

#define NTP_EPOCH_UNIX_SEC          2208988800ULL   /* 1900-01-01 to 1970-01-01 */
#define WIN_EPOCH_UNIX_SEC          11644473600ULL  /* 1601-01-01 to 1970-01-01 */
#define NTP_EPOCH_FILETIME_SEC      9435484800ULL   /* 1601-01-01 to 1900-01-01 */
#define FILETIME_TICKS_PER_SEC      10000000ULL     /* 100-ns ticks per second */
#define FILETIME_TICKS_PER_MS       10000ULL        /* 100-ns ticks per millisecond */
#define FILETIME_TICKS_PER_US       10ULL           /* 100-ns ticks per microsecond */
#define NTP_ERA_SECONDS             4294967296ULL   /* 2^32 seconds per NTP era */
#define NTP_FRAC_SCALE_F64          4294967296.0    /* 2^32 */

/* Leap Indicator (LI) */
#define NTP_LI_NONE                 0u
#define NTP_LI_ADD_SEC              1u
#define NTP_LI_SUB_SEC              2u
#define NTP_LI_UNSYNC               3u

/* Version Number (VN) */
#define NTP_VN_1                    1u
#define NTP_VN_2                    2u
#define NTP_VN_3                    3u
#define NTP_VN_4                    4u

/* Mode */
#define NTP_MODE_RESERVED           0u
#define NTP_MODE_SYM_ACTIVE         1u
#define NTP_MODE_SYM_PASSIVE        2u
#define NTP_MODE_CLIENT             3u
#define NTP_MODE_SERVER             4u
#define NTP_MODE_BROADCAST          5u
#define NTP_MODE_CONTROL            6u
#define NTP_MODE_PRIVATE            7u

/* Stratum */
#define NTP_STRATUM_KOD             0u
#define NTP_STRATUM_PRIMARY         1u
#define NTP_STRATUM_SECONDARY_MIN   2u
#define NTP_STRATUM_SECONDARY_MAX   15u
#define NTP_STRATUM_UNSYNC          16u

/* Default client parameters */
#define NTP_DEFAULT_POLL            6u              /* 2^6 = 64 seconds */
#define NTP_DEFAULT_PRECISION       0xECu           /* (uint8_t)(int8_t)-20 (~1 us) */

/* Peer clock filter capacity (RFC 5905 Section 10.3) */
#define NTP_FILTER_SIZE             8u

/* Default validation thresholds (16.16 fixed-point: 1.0 s = 65536) */
#define NTP_MAX_ROOT_DELAY_DEFAULT  (16u * 65536u)  /* 16 seconds */
#define NTP_MAX_ROOT_DISP_DEFAULT   (16u * 65536u)  /* 16 seconds */

/* ---- Status / error codes ---- */

#define NTP_OK                      0
#define NTP_ERR_NULL                (-1)
#define NTP_ERR_LENGTH              (-2)
#define NTP_ERR_VERSION             (-3)
#define NTP_ERR_MODE                (-4)
#define NTP_ERR_LEAP_UNSYNC         (-5)
#define NTP_ERR_STRATUM_UNSYNC      (-6)
#define NTP_ERR_KOD                 (-7)
#define NTP_ERR_ORIGIN_MISMATCH     (-8)
#define NTP_ERR_ZERO_TRANSMIT       (-9)
#define NTP_ERR_ZERO_RECEIVE        (-10)
#define NTP_ERR_ROOT_DELAY          (-11)
#define NTP_ERR_ROOT_DISP           (-12)
#define NTP_ERR_INVALID_ARG         (-13)
#define NTP_ERR_OVERFLOW            (-14)
#define NTP_ERR_EMPTY               (-15)
#define NTP_ERR_BUFFER_SMALL        (-16)

/* ---- KoD (Kiss-o'-Death) codes (RFC 5905 Section 7.4) ---- */

#define NTP_KOD_NONE                0u
#define NTP_KOD_UNKNOWN             1u
#define NTP_KOD_ACST                2u
#define NTP_KOD_AUTH                3u
#define NTP_KOD_AUTO                4u
#define NTP_KOD_BCST                5u
#define NTP_KOD_CRYP                6u
#define NTP_KOD_DENY                7u
#define NTP_KOD_DROP                8u
#define NTP_KOD_RSTR                9u
#define NTP_KOD_INIT                10u
#define NTP_KOD_MCST                11u
#define NTP_KOD_NKEY                12u
#define NTP_KOD_RATE                13u
#define NTP_KOD_RMOT                14u
#define NTP_KOD_STEP                15u

/* KoD action classes */
#define NTP_KOD_ACTION_NONE         0u
#define NTP_KOD_ACTION_STOP         1u  /* Stop querying server (DENY, RSTR, AUTH, etc.) */
#define NTP_KOD_ACTION_BACKOFF      2u  /* Increase poll interval (RATE) */
#define NTP_KOD_ACTION_RETRY        3u  /* Temporary / retry later (INIT, STEP, DROP) */
#define NTP_KOD_ACTION_INFO         4u  /* Informational mode change (ACST, BCST, MCST) */

/* Reference ID classification */
#define NTP_REFID_UNSPEC            0u
#define NTP_REFID_KOD               1u
#define NTP_REFID_ASCII             2u  /* Stratum 1 clock source */
#define NTP_REFID_IPV4_OR_HASH      3u  /* Stratum 2..15 IPv4 or IPv6 MD5 hash */

/* Validation option flags */
#define NTP_VAL_ALLOW_BROADCAST     0x01u
#define NTP_VAL_SKIP_ORIGIN_CHECK   0x02u
#define NTP_VAL_SKIP_ROOT_CHECKS    0x04u
#define NTP_VAL_REQUIRE_VN4         0x08u

/* ---- Data structures ---- */

typedef struct {
    uint32_t sec;
    uint32_t frac;
} ntp_ts_t;

typedef struct {
    uint8_t  li;
    uint8_t  vn;
    uint8_t  mode;
    uint8_t  stratum;
    uint8_t  poll;              /* Interpret as int8_t (log2 seconds) */
    uint8_t  precision;         /* Interpret as int8_t (log2 seconds) */
    uint8_t  pad[2];
    int32_t  root_delay;        /* Signed 16.16 fixed-point seconds */
    uint32_t root_dispersion;   /* Unsigned 16.16 fixed-point seconds */
    uint32_t ref_id;            /* Big-endian uint32_t representation */
    uint8_t  ref_id_bytes[4];   /* Raw wire bytes */
    uint8_t  pad2[4];
    ntp_ts_t ref_ts;            /* Reference timestamp */
    ntp_ts_t orig_ts;           /* Origin timestamp (T1) */
    ntp_ts_t recv_ts;           /* Receive timestamp (T2) */
    ntp_ts_t tx_ts;             /* Transmit timestamp (T3) */
} ntp_packet_t;

typedef struct {
    int32_t  status;            /* NTP_OK or negative NTP_ERR_* */
    uint32_t kod_code;          /* NTP_KOD_* if stratum == 0 */
    uint32_t kod_action;        /* NTP_KOD_ACTION_* */
    uint32_t refid_kind;        /* NTP_REFID_* */
    int64_t  delay_ns;          /* delta = (T4 - T1) - (T3 - T2), in ns */
    int64_t  offset_ns;         /* theta = ((T2 - T1) + (T3 - T4)) / 2, in ns */
    int64_t  root_delay_us;     /* Root delay in microseconds */
    int64_t  root_disp_us;      /* Root dispersion in microseconds */
    int64_t  root_dist_us;      /* root_disp + abs(root_delay)/2 in us */
    int64_t  sync_dist_us;      /* root_disp + (abs(root_delay)+abs(delay))/2 in us */
    int64_t  est_unix_ms;       /* Adjusted client Unix time (T4 + theta) in ms */
    uint64_t est_filetime;      /* Adjusted client Windows FILETIME */
    double   delay_ms;          /* Round-trip delay in milliseconds */
    double   offset_ms;         /* Clock offset in milliseconds */
} ntp_sample_result_t;

typedef struct {
    int64_t  delay_ns;
    int64_t  offset_ns;
    uint64_t disp_ns;
    uint64_t epoch_sec;
    uint32_t valid;
    uint32_t pad;
} ntp_filter_entry_t;

typedef struct {
    ntp_filter_entry_t entries[NTP_FILTER_SIZE];
    uint32_t head;
    uint32_t count;
    int64_t  best_delay_ns;
    int64_t  best_offset_ns;
    uint64_t peer_disp_ns;
    uint64_t peer_jitter_ns;
} ntp_clock_filter_t;

/* ---- Static buffers (wasm32 64 KiB stack limit) ---- */

static uint8_t            g_packet_buf[128];
static uint8_t            g_scratch_buf[256];
static ntp_packet_t       g_decoded_pkt;
static ntp_packet_t       g_build_pkt;
static ntp_sample_result_t g_sample_result;
static ntp_clock_filter_t g_clock_filter;
static uint8_t            g_ascii_refid[5];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void ntp_memzero(void *dst, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void ntp_memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL size_t ntp_strlen(const char *s) {
    size_t len = 0u;
    if (!s) {
        return 0u;
    }
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

INTERNAL uint32_t ntp_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void ntp_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint64_t ntp_read_be64(const uint8_t *p) {
    return ((uint64_t)ntp_read_be32(p) << 32) | (uint64_t)ntp_read_be32(p + 4);
}

INTERNAL int64_t ntp_abs_i64(int64_t x) {
    if (x == (-9223372036854775807LL - 1LL)) {
        return 9223372036854775807LL;
    }
    return (x < 0) ? -x : x;
}

/* Integer square root for uint64_t (no libm sqrt import). */
INTERNAL uint64_t ntp_isqrt_u64(uint64_t x) {
    uint64_t op = x;
    uint64_t res = 0u;
    uint64_t one = 1ULL << 62;
    while (one > op) {
        one >>= 2;
    }
    while (one != 0u) {
        if (op >= res + one) {
            op -= res + one;
            res = res + (one << 1);
        }
        res >>= 1;
        one >>= 2;
    }
    return res;
}

/* 64x64 -> 128-bit unsigned multiplication using 32-bit limbs (zero helper imports). */
INTERNAL void ntp_mul_u64(uint64_t a, uint64_t b, uint64_t *hi_out, uint64_t *lo_out) {
    uint64_t a_lo = a & 0xFFFFFFFFULL;
    uint64_t a_hi = a >> 32;
    uint64_t b_lo = b & 0xFFFFFFFFULL;
    uint64_t b_hi = b >> 32;

    uint64_t p0 = a_lo * b_lo;
    uint64_t p1 = a_lo * b_hi;
    uint64_t p2 = a_hi * b_lo;
    uint64_t p3 = a_hi * b_hi;

    uint64_t mid = (p0 >> 32) + (p1 & 0xFFFFFFFFULL) + (p2 & 0xFFFFFFFFULL);
    *lo_out = (p0 & 0xFFFFFFFFULL) | (mid << 32);
    *hi_out = p3 + (p1 >> 32) + (p2 >> 32) + (mid >> 32);
}

/* Convert NTP fractional 32-bit value to nanoseconds (0..999999999), rounded. */
INTERNAL uint32_t ntp_frac_to_ns_u32(uint32_t frac) {
    uint64_t prod = (uint64_t)frac * 1000000000ULL + 0x80000000ULL;
    return (uint32_t)(prod >> 32);
}

/* Convert nanoseconds (0..999999999) to NTP fractional 32-bit value, rounded. */
INTERNAL uint32_t ntp_ns_to_frac_u32(uint32_t ns) {
    uint64_t v = (uint64_t)ns;
    if (v >= 1000000000ULL) {
        v %= 1000000000ULL;
    }
    return (uint32_t)(((v << 32) + 500000000ULL) / 1000000000ULL);
}

/* Exact signed 32.32 fixed-point difference: (a - b) as signed 64-bit ns. */
INTERNAL int64_t ntp_diff_to_ns(uint64_t a, uint64_t b) {
    uint64_t raw_diff = a - b;
    int64_t sec_diff = (int64_t)(int32_t)(uint32_t)(raw_diff >> 32);
    uint32_t frac_diff = (uint32_t)(raw_diff & 0xFFFFFFFFULL);
    int64_t frac_ns = (int64_t)(((uint64_t)frac_diff * 1000000000ULL + 0x80000000ULL) >> 32);
    return sec_diff * 1000000000LL + frac_ns;
}

/* Exact signed 32.32 fixed-point difference to double milliseconds. */
INTERNAL double ntp_diff_to_ms_f64(uint64_t a, uint64_t b) {
    uint64_t raw_diff = a - b;
    int32_t sec_diff = (int32_t)(uint32_t)(raw_diff >> 32);
    uint32_t frac_diff = (uint32_t)(raw_diff & 0xFFFFFFFFULL);
    double sec = (double)sec_diff + ((double)frac_diff / NTP_FRAC_SCALE_F64);
    return sec * 1000.0;
}

INTERNAL int ntp_is_printable_ascii(uint8_t c) {
    return (c >= 0x20u && c <= 0x7Eu);
}

/* ---- Buffer accessors for JS / wasm32 callers ---- */

WASM_EXPORT uint8_t *ntp_get_packet_buf(void) {
    return g_packet_buf;
}

WASM_EXPORT uint32_t ntp_get_packet_buf_size(void) {
    return (uint32_t)sizeof(g_packet_buf);
}

WASM_EXPORT uint8_t *ntp_get_scratch_buf(void) {
    return g_scratch_buf;
}

WASM_EXPORT uint32_t ntp_get_scratch_buf_size(void) {
    return (uint32_t)sizeof(g_scratch_buf);
}

WASM_EXPORT ntp_packet_t *ntp_get_decoded_pkt_ptr(void) {
    return &g_decoded_pkt;
}

WASM_EXPORT ntp_packet_t *ntp_get_build_pkt_ptr(void) {
    return &g_build_pkt;
}

WASM_EXPORT ntp_sample_result_t *ntp_get_result_ptr(void) {
    return &g_sample_result;
}

WASM_EXPORT ntp_clock_filter_t *ntp_get_filter_ptr(void) {
    return &g_clock_filter;
}

WASM_EXPORT uint32_t ntp_packet_struct_size(void) {
    return (uint32_t)sizeof(ntp_packet_t);
}

WASM_EXPORT uint32_t ntp_result_struct_size(void) {
    return (uint32_t)sizeof(ntp_sample_result_t);
}

/* ---- Error and status strings ---- */

WASM_EXPORT const char *ntp_strerror(int32_t code) {
    switch (code) {
        case NTP_OK:                  return "OK";
        case NTP_ERR_NULL:            return "Null pointer";
        case NTP_ERR_LENGTH:          return "Invalid packet length (expected >= 48 bytes)";
        case NTP_ERR_VERSION:         return "Unsupported NTP version";
        case NTP_ERR_MODE:            return "Unexpected NTP mode";
        case NTP_ERR_LEAP_UNSYNC:     return "Server leap indicator is unsynchronized (LI=3)";
        case NTP_ERR_STRATUM_UNSYNC:  return "Server stratum is unsynchronized (>= 16)";
        case NTP_ERR_KOD:             return "Kiss-o'-Death packet received (stratum 0)";
        case NTP_ERR_ORIGIN_MISMATCH: return "Origin timestamp (T1) mismatch";
        case NTP_ERR_ZERO_TRANSMIT:   return "Zero transmit timestamp (T3)";
        case NTP_ERR_ZERO_RECEIVE:    return "Zero receive timestamp (T2)";
        case NTP_ERR_ROOT_DELAY:      return "Root delay exceeds maximum threshold";
        case NTP_ERR_ROOT_DISP:       return "Root dispersion exceeds maximum threshold";
        case NTP_ERR_INVALID_ARG:     return "Invalid argument";
        case NTP_ERR_OVERFLOW:        return "Arithmetic overflow";
        case NTP_ERR_EMPTY:           return "No samples available";
        case NTP_ERR_BUFFER_SMALL:    return "Output buffer too small";
        default:                      return "Unknown NTP error";
    }
}

/* ---- 16.16 fixed-point short format helpers ---- */

WASM_EXPORT int64_t ntp_short_signed_to_us(int32_t fixed_16_16) {
    int64_t v = (int64_t)fixed_16_16;
    if (v >= 0) {
        return (v * 1000000LL + 32768LL) >> 16;
    }
    return -(((-v) * 1000000LL + 32768LL) >> 16);
}

WASM_EXPORT uint64_t ntp_short_unsigned_to_us(uint32_t fixed_16_16) {
    return ((uint64_t)fixed_16_16 * 1000000ULL + 32768ULL) >> 16;
}

WASM_EXPORT int32_t ntp_us_to_short_signed(int64_t us) {
    int64_t scaled;
    if (us >= 0) {
        scaled = (us * 65536LL + 500000LL) / 1000000LL;
        if (scaled > 2147483647LL) {
            return 2147483647;
        }
        return (int32_t)scaled;
    }
    scaled = ((-us) * 65536LL + 500000LL) / 1000000LL;
    if (scaled > 2147483648LL) {
        return (-2147483647 - 1);
    }
    return (int32_t)(-scaled);
}

WASM_EXPORT uint32_t ntp_us_to_short_unsigned(uint64_t us) {
    uint64_t scaled = (us * 65536ULL + 500000ULL) / 1000000ULL;
    if (scaled > 0xFFFFFFFFULL) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)scaled;
}

WASM_EXPORT double ntp_short_signed_to_sec(int32_t fixed_16_16) {
    return (double)fixed_16_16 / 65536.0;
}

WASM_EXPORT double ntp_short_unsigned_to_sec(uint32_t fixed_16_16) {
    return (double)fixed_16_16 / 65536.0;
}

/* ---- 64-bit NTP fixed-point timestamp conversions ---- */

WASM_EXPORT uint64_t ntp_ts_pack(uint32_t sec, uint32_t frac) {
    return ((uint64_t)sec << 32) | (uint64_t)frac;
}

WASM_EXPORT uint32_t ntp_ts_sec(uint64_t ts) {
    return (uint32_t)(ts >> 32);
}

WASM_EXPORT uint32_t ntp_ts_frac(uint64_t ts) {
    return (uint32_t)(ts & 0xFFFFFFFFULL);
}

WASM_EXPORT uint32_t ntp_ts_is_zero(uint64_t ts) {
    return (ts == 0ULL) ? 1u : 0u;
}

WASM_EXPORT uint32_t ntp_frac_to_ms(uint32_t frac) {
    return (uint32_t)(((uint64_t)frac * 1000ULL + 0x80000000ULL) >> 32);
}

WASM_EXPORT uint32_t ntp_ms_to_frac(uint32_t ms) {
    uint64_t v = (uint64_t)(ms % 1000u);
    return (uint32_t)(((v << 32) + 500ULL) / 1000ULL);
}

WASM_EXPORT uint32_t ntp_frac_to_us(uint32_t frac) {
    return (uint32_t)(((uint64_t)frac * 1000000ULL + 0x80000000ULL) >> 32);
}

WASM_EXPORT uint32_t ntp_us_to_frac(uint32_t us) {
    uint64_t v = (uint64_t)(us % 1000000u);
    return (uint32_t)(((v << 32) + 500000ULL) / 1000000ULL);
}

WASM_EXPORT uint32_t ntp_frac_to_ns(uint32_t frac) {
    return ntp_frac_to_ns_u32(frac);
}

WASM_EXPORT uint32_t ntp_ns_to_frac(uint32_t ns) {
    return ntp_ns_to_frac_u32(ns);
}

WASM_EXPORT uint32_t ntp_frac_to_ft100ns(uint32_t frac) {
    return (uint32_t)(((uint64_t)frac * 10000000ULL + 0x80000000ULL) >> 32);
}

WASM_EXPORT uint32_t ntp_ft100ns_to_frac(uint32_t ticks) {
    uint64_t v = (uint64_t)(ticks % 10000000u);
    return (uint32_t)(((v << 32) + 5000000ULL) / 10000000ULL);
}

/* Compute NTP era (0 for 1900..2036, 1 for 2036..2172, etc.) from Unix seconds. */
WASM_EXPORT uint32_t ntp_era_from_unix_sec(int64_t unix_sec) {
    int64_t ntp_total = unix_sec + (int64_t)NTP_EPOCH_UNIX_SEC;
    if (ntp_total < 0) {
        return 0u;
    }
    return (uint32_t)((uint64_t)ntp_total >> 32);
}

/* NTP timestamp (with explicit era) -> Unix milliseconds. */
WASM_EXPORT int64_t ntp_to_unix_ms_era(uint32_t sec, uint32_t frac, uint32_t era) {
    uint64_t full_ntp_sec = ((uint64_t)era << 32) | (uint64_t)sec;
    int64_t unix_sec = (int64_t)full_ntp_sec - (int64_t)NTP_EPOCH_UNIX_SEC;
    uint32_t ms = (uint32_t)(((uint64_t)frac * 1000ULL + 0x80000000ULL) >> 32);
    if (ms >= 1000u) {
        ms -= 1000u;
        unix_sec += 1;
    }
    return unix_sec * 1000LL + (int64_t)ms;
}

/* NTP timestamp (Era 0 default, 1900..2036) -> Unix milliseconds. */
WASM_EXPORT int64_t ntp_to_unix_ms(uint32_t sec, uint32_t frac) {
    return ntp_to_unix_ms_era(sec, frac, 0u);
}

/* Packed 64-bit NTP timestamp (Era 0) -> Unix milliseconds. */
WASM_EXPORT int64_t ntp_ts_to_unix_ms(uint64_t ts) {
    return ntp_to_unix_ms_era((uint32_t)(ts >> 32), (uint32_t)(ts & 0xFFFFFFFFULL), 0u);
}

/* Packed 64-bit NTP timestamp (with era) -> Unix nanoseconds. */
WASM_EXPORT int64_t ntp_to_unix_ns_era(uint32_t sec, uint32_t frac, uint32_t era) {
    uint64_t full_ntp_sec = ((uint64_t)era << 32) | (uint64_t)sec;
    int64_t unix_sec = (int64_t)full_ntp_sec - (int64_t)NTP_EPOCH_UNIX_SEC;
    uint32_t ns = ntp_frac_to_ns_u32(frac);
    if (ns >= 1000000000u) {
        ns -= 1000000000u;
        unix_sec += 1;
    }
    return unix_sec * 1000000000LL + (int64_t)ns;
}

/* Unix milliseconds -> packed 64-bit NTP timestamp (sec in high 32, frac in low 32). */
WASM_EXPORT uint64_t unix_ms_to_ntp_ts(int64_t unix_ms) {
    int64_t unix_sec = unix_ms / 1000LL;
    int64_t rem_ms = unix_ms % 1000LL;
    if (rem_ms < 0) {
        rem_ms += 1000LL;
        unix_sec -= 1;
    }
    uint64_t ntp_sec = (uint64_t)(unix_sec + (int64_t)NTP_EPOCH_UNIX_SEC);
    uint32_t sec = (uint32_t)(ntp_sec & 0xFFFFFFFFULL);
    uint32_t frac = ntp_ms_to_frac((uint32_t)rem_ms);
    return ntp_ts_pack(sec, frac);
}

/* Unix nanoseconds -> packed 64-bit NTP timestamp. */
WASM_EXPORT uint64_t unix_ns_to_ntp_ts(int64_t unix_ns) {
    int64_t unix_sec = unix_ns / 1000000000LL;
    int64_t rem_ns = unix_ns % 1000000000LL;
    if (rem_ns < 0) {
        rem_ns += 1000000000LL;
        unix_sec -= 1;
    }
    uint64_t ntp_sec = (uint64_t)(unix_sec + (int64_t)NTP_EPOCH_UNIX_SEC);
    uint32_t sec = (uint32_t)(ntp_sec & 0xFFFFFFFFULL);
    uint32_t frac = ntp_ns_to_frac_u32((uint32_t)rem_ns);
    return ntp_ts_pack(sec, frac);
}

/* NTP timestamp (with explicit era) -> Windows FILETIME (100-ns ticks since 1601-01-01). */
WASM_EXPORT uint64_t ntp_to_filetime_era(uint32_t sec, uint32_t frac, uint32_t era) {
    uint64_t full_ntp_sec = ((uint64_t)era << 32) | (uint64_t)sec;
    uint64_t ft_sec = full_ntp_sec + NTP_EPOCH_FILETIME_SEC;
    uint32_t ticks = (uint32_t)(((uint64_t)frac * FILETIME_TICKS_PER_SEC + 0x80000000ULL) >> 32);
    if (ticks >= 10000000u) {
        ticks -= 10000000u;
        ft_sec += 1u;
    }
    return ft_sec * FILETIME_TICKS_PER_SEC + (uint64_t)ticks;
}

/* NTP timestamp (Era 0 default) -> Windows FILETIME. */
WASM_EXPORT uint64_t ntp_to_filetime(uint32_t sec, uint32_t frac) {
    return ntp_to_filetime_era(sec, frac, 0u);
}

/* Packed 64-bit NTP timestamp (Era 0) -> Windows FILETIME. */
WASM_EXPORT uint64_t ntp_ts_to_filetime(uint64_t ts) {
    return ntp_to_filetime_era((uint32_t)(ts >> 32), (uint32_t)(ts & 0xFFFFFFFFULL), 0u);
}

/* Windows FILETIME -> packed 64-bit NTP timestamp (mod 2^32 seconds). */
WASM_EXPORT uint64_t filetime_to_ntp_ts(uint64_t filetime) {
    uint64_t ft_sec = filetime / FILETIME_TICKS_PER_SEC;
    uint64_t rem_ticks = filetime % FILETIME_TICKS_PER_SEC;
    if (ft_sec < NTP_EPOCH_FILETIME_SEC) {
        return 0ULL;
    }
    uint64_t ntp_sec = ft_sec - NTP_EPOCH_FILETIME_SEC;
    uint32_t sec = (uint32_t)(ntp_sec & 0xFFFFFFFFULL);
    uint32_t frac = ntp_ft100ns_to_frac((uint32_t)rem_ticks);
    return ntp_ts_pack(sec, frac);
}

/* Windows FILETIME -> NTP era. */
WASM_EXPORT uint32_t filetime_to_ntp_era(uint64_t filetime) {
    uint64_t ft_sec = filetime / FILETIME_TICKS_PER_SEC;
    if (ft_sec < NTP_EPOCH_FILETIME_SEC) {
        return 0u;
    }
    return (uint32_t)((ft_sec - NTP_EPOCH_FILETIME_SEC) >> 32);
}

/* Unix milliseconds -> Windows FILETIME. */
WASM_EXPORT uint64_t unix_ms_to_filetime(int64_t unix_ms) {
    int64_t ft_ms = unix_ms + (int64_t)(WIN_EPOCH_UNIX_SEC * 1000ULL);
    if (ft_ms < 0) {
        return 0ULL;
    }
    return (uint64_t)ft_ms * FILETIME_TICKS_PER_MS;
}

/* Windows FILETIME -> Unix milliseconds. */
WASM_EXPORT int64_t filetime_to_unix_ms(uint64_t filetime) {
    int64_t ft_ms = (int64_t)(filetime / FILETIME_TICKS_PER_MS);
    return ft_ms - (int64_t)(WIN_EPOCH_UNIX_SEC * 1000ULL);
}

/* Add a signed millisecond delta to a packed NTP timestamp (wrapping modulo 2^32 s). */
WASM_EXPORT uint64_t ntp_ts_add_ms(uint64_t ts, int64_t delta_ms) {
    int64_t sec_delta = delta_ms / 1000LL;
    int64_t ms_rem = delta_ms % 1000LL;
    if (ms_rem < 0) {
        ms_rem += 1000LL;
        sec_delta -= 1;
    }
    uint64_t frac_add = (uint64_t)ntp_ms_to_frac((uint32_t)ms_rem);
    uint64_t frac_sum = (uint64_t)(ts & 0xFFFFFFFFULL) + frac_add;
    uint64_t carry = frac_sum >> 32;
    uint32_t new_sec = (uint32_t)((int64_t)(ts >> 32) + sec_delta + (int64_t)carry);
    return ntp_ts_pack(new_sec, (uint32_t)(frac_sum & 0xFFFFFFFFULL));
}

/* Compare two packed NTP timestamps using RFC 5905 modular signed difference.
 * Returns -1 if a < b, 0 if a == b, +1 if a > b. */
WASM_EXPORT int32_t ntp_ts_compare(uint64_t a, uint64_t b) {
    uint64_t diff;
    int32_t sec_diff;
    if (a == b) {
        return 0;
    }
    diff = a - b;
    sec_diff = (int32_t)(uint32_t)(diff >> 32);
    if (sec_diff > 0) {
        return 1;
    }
    if (sec_diff < 0) {
        return -1;
    }
    return ((uint32_t)(diff & 0xFFFFFFFFULL) != 0u) ? 1 : -1;
}

/* ---- RFC 5905 KoD classifier and reference ID helpers ---- */

INTERNAL uint32_t ntp_fourcc_be(char a, char b, char c, char d) {
    return ((uint32_t)(uint8_t)a << 24) |
           ((uint32_t)(uint8_t)b << 16) |
           ((uint32_t)(uint8_t)c << 8)  |
           ((uint32_t)(uint8_t)d);
}

WASM_EXPORT uint32_t ntp_kod_classify(uint32_t ref_id) {
    if (ref_id == ntp_fourcc_be('A', 'C', 'S', 'T')) return NTP_KOD_ACST;
    if (ref_id == ntp_fourcc_be('A', 'U', 'T', 'H')) return NTP_KOD_AUTH;
    if (ref_id == ntp_fourcc_be('A', 'U', 'T', 'O')) return NTP_KOD_AUTO;
    if (ref_id == ntp_fourcc_be('B', 'C', 'S', 'T')) return NTP_KOD_BCST;
    if (ref_id == ntp_fourcc_be('C', 'R', 'Y', 'P')) return NTP_KOD_CRYP;
    if (ref_id == ntp_fourcc_be('D', 'E', 'N', 'Y')) return NTP_KOD_DENY;
    if (ref_id == ntp_fourcc_be('D', 'R', 'O', 'P')) return NTP_KOD_DROP;
    if (ref_id == ntp_fourcc_be('R', 'S', 'T', 'R')) return NTP_KOD_RSTR;
    if (ref_id == ntp_fourcc_be('I', 'N', 'I', 'T')) return NTP_KOD_INIT;
    if (ref_id == ntp_fourcc_be('M', 'C', 'S', 'T')) return NTP_KOD_MCST;
    if (ref_id == ntp_fourcc_be('N', 'K', 'E', 'Y')) return NTP_KOD_NKEY;
    if (ref_id == ntp_fourcc_be('R', 'A', 'T', 'E')) return NTP_KOD_RATE;
    if (ref_id == ntp_fourcc_be('R', 'M', 'O', 'T')) return NTP_KOD_RMOT;
    if (ref_id == ntp_fourcc_be('S', 'T', 'E', 'P')) return NTP_KOD_STEP;
    if (ref_id == 0u) return NTP_KOD_NONE;
    return NTP_KOD_UNKNOWN;
}

WASM_EXPORT uint32_t ntp_kod_classify_bytes(const uint8_t *bytes) {
    if (!bytes) {
        return NTP_KOD_NONE;
    }
    return ntp_kod_classify(ntp_read_be32(bytes));
}

WASM_EXPORT uint32_t ntp_kod_action(uint32_t kod_code) {
    switch (kod_code) {
        case NTP_KOD_NONE: return NTP_KOD_ACTION_NONE;
        case NTP_KOD_DENY:
        case NTP_KOD_RSTR:
        case NTP_KOD_AUTH:
        case NTP_KOD_AUTO:
        case NTP_KOD_CRYP:
        case NTP_KOD_NKEY:
        case NTP_KOD_RMOT: return NTP_KOD_ACTION_STOP;
        case NTP_KOD_RATE: return NTP_KOD_ACTION_BACKOFF;
        case NTP_KOD_DROP:
        case NTP_KOD_INIT:
        case NTP_KOD_STEP: return NTP_KOD_ACTION_RETRY;
        case NTP_KOD_ACST:
        case NTP_KOD_BCST:
        case NTP_KOD_MCST: return NTP_KOD_ACTION_INFO;
        default:           return NTP_KOD_ACTION_RETRY;
    }
}

WASM_EXPORT const char *ntp_kod_name(uint32_t kod_code) {
    switch (kod_code) {
        case NTP_KOD_NONE: return "NONE";
        case NTP_KOD_ACST: return "ACST";
        case NTP_KOD_AUTH: return "AUTH";
        case NTP_KOD_AUTO: return "AUTO";
        case NTP_KOD_BCST: return "BCST";
        case NTP_KOD_CRYP: return "CRYP";
        case NTP_KOD_DENY: return "DENY";
        case NTP_KOD_DROP: return "DROP";
        case NTP_KOD_RSTR: return "RSTR";
        case NTP_KOD_INIT: return "INIT";
        case NTP_KOD_MCST: return "MCST";
        case NTP_KOD_NKEY: return "NKEY";
        case NTP_KOD_RATE: return "RATE";
        case NTP_KOD_RMOT: return "RMOT";
        case NTP_KOD_STEP: return "STEP";
        default:           return "UNKN";
    }
}

WASM_EXPORT const char *ntp_kod_description(uint32_t kod_code) {
    switch (kod_code) {
        case NTP_KOD_NONE: return "No kiss code";
        case NTP_KOD_ACST: return "Association belongs to anycast server";
        case NTP_KOD_AUTH: return "Server authentication failed";
        case NTP_KOD_AUTO: return "Autokey sequence failed";
        case NTP_KOD_BCST: return "Association belongs to broadcast server";
        case NTP_KOD_CRYP: return "Cryptographic authentication or identification failed";
        case NTP_KOD_DENY: return "Access denied by remote server";
        case NTP_KOD_DROP: return "Lost peer in symmetric mode";
        case NTP_KOD_RSTR: return "Access denied due to local policy";
        case NTP_KOD_INIT: return "Association has not yet synchronized for the first time";
        case NTP_KOD_MCST: return "Association belongs to dynamically discovered multicast server";
        case NTP_KOD_NKEY: return "No key found";
        case NTP_KOD_RATE: return "Rate exceeded; reduce polling rate";
        case NTP_KOD_RMOT: return "Alteration of association from remote host";
        case NTP_KOD_STEP: return "Step change in system time occurred";
        default:           return "Unknown kiss-o'-death code";
    }
}

WASM_EXPORT uint32_t ntp_classify_refid(uint8_t stratum, uint32_t ref_id) {
    if (stratum == NTP_STRATUM_KOD) {
        if (ref_id == 0u) {
            return NTP_REFID_UNSPEC;
        }
        return NTP_REFID_KOD;
    }
    if (stratum == NTP_STRATUM_PRIMARY) {
        return NTP_REFID_ASCII;
    }
    if (stratum >= NTP_STRATUM_SECONDARY_MIN && stratum <= NTP_STRATUM_SECONDARY_MAX) {
        return NTP_REFID_IPV4_OR_HASH;
    }
    return NTP_REFID_UNSPEC;
}

/* Format 4-byte ASCII reference ID into NUL-terminated static buffer. */
WASM_EXPORT const uint8_t *ntp_refid_to_ascii(uint32_t ref_id) {
    uint32_t i;
    uint8_t b[4];
    b[0] = (uint8_t)((ref_id >> 24) & 0xFFu);
    b[1] = (uint8_t)((ref_id >> 16) & 0xFFu);
    b[2] = (uint8_t)((ref_id >> 8)  & 0xFFu);
    b[3] = (uint8_t)(ref_id & 0xFFu);
    for (i = 0u; i < 4u; i++) {
        if (b[i] == 0u) {
            g_ascii_refid[i] = 0u;
            break;
        }
        g_ascii_refid[i] = ntp_is_printable_ascii(b[i]) ? b[i] : (uint8_t)'?';
    }
    g_ascii_refid[4] = 0u;
    return g_ascii_refid;
}

/* ---- 48-byte NTPv4 packet encode / decode ---- */

WASM_EXPORT int32_t ntp_packet_inspect_size(uint32_t len) {
    if (len < NTP_PACKET_SIZE) {
        return NTP_ERR_LENGTH;
    }
    if (len == NTP_PACKET_SIZE) {
        return 0; /* Standard 48-byte packet, no extensions/MAC */
    }
    if (len == NTP_CRYPTO_NAK_SIZE) {
        return 1; /* 48-byte packet + 4-byte crypto-NAK */
    }
    if ((len - NTP_PACKET_SIZE) >= 16u && ((len - NTP_PACKET_SIZE) % 4u) == 0u) {
        return 2; /* 48-byte packet + extension fields and/or MAC */
    }
    return 3; /* Non-standard trailing bytes */
}

WASM_EXPORT int32_t ntp_packet_encode(const ntp_packet_t *pkt, uint8_t *out, uint32_t out_len) {
    uint8_t first;
    if (!pkt || !out) {
        return NTP_ERR_NULL;
    }
    if (out_len < NTP_PACKET_SIZE) {
        return NTP_ERR_BUFFER_SMALL;
    }
    first = (uint8_t)(((pkt->li & 0x03u) << 6) |
                      ((pkt->vn & 0x07u) << 3) |
                      (pkt->mode & 0x07u));
    out[0] = first;
    out[1] = pkt->stratum;
    out[2] = pkt->poll;
    out[3] = pkt->precision;

    ntp_write_be32(out + 4,  (uint32_t)pkt->root_delay);
    ntp_write_be32(out + 8,  pkt->root_dispersion);
    ntp_write_be32(out + 12, pkt->ref_id);

    ntp_write_be32(out + 16, pkt->ref_ts.sec);
    ntp_write_be32(out + 20, pkt->ref_ts.frac);
    ntp_write_be32(out + 24, pkt->orig_ts.sec);
    ntp_write_be32(out + 28, pkt->orig_ts.frac);
    ntp_write_be32(out + 32, pkt->recv_ts.sec);
    ntp_write_be32(out + 36, pkt->recv_ts.frac);
    ntp_write_be32(out + 40, pkt->tx_ts.sec);
    ntp_write_be32(out + 44, pkt->tx_ts.frac);

    return (int32_t)NTP_PACKET_SIZE;
}

WASM_EXPORT int32_t ntp_packet_decode(const uint8_t *buf, uint32_t len, ntp_packet_t *out) {
    uint8_t first;
    if (!buf || !out) {
        return NTP_ERR_NULL;
    }
    if (len < NTP_PACKET_SIZE) {
        return NTP_ERR_LENGTH;
    }
    ntp_memzero(out, sizeof(*out));
    first = buf[0];
    out->li        = (uint8_t)((first >> 6) & 0x03u);
    out->vn        = (uint8_t)((first >> 3) & 0x07u);
    out->mode      = (uint8_t)(first & 0x07u);
    out->stratum   = buf[1];
    out->poll      = buf[2];
    out->precision = buf[3];

    out->root_delay      = (int32_t)ntp_read_be32(buf + 4);
    out->root_dispersion = ntp_read_be32(buf + 8);
    out->ref_id          = ntp_read_be32(buf + 12);
    out->ref_id_bytes[0] = buf[12];
    out->ref_id_bytes[1] = buf[13];
    out->ref_id_bytes[2] = buf[14];
    out->ref_id_bytes[3] = buf[15];

    out->ref_ts.sec   = ntp_read_be32(buf + 16);
    out->ref_ts.frac  = ntp_read_be32(buf + 20);
    out->orig_ts.sec  = ntp_read_be32(buf + 24);
    out->orig_ts.frac = ntp_read_be32(buf + 28);
    out->recv_ts.sec  = ntp_read_be32(buf + 32);
    out->recv_ts.frac = ntp_read_be32(buf + 36);
    out->tx_ts.sec    = ntp_read_be32(buf + 40);
    out->tx_ts.frac   = ntp_read_be32(buf + 44);

    return NTP_OK;
}

/* Convenience wrappers operating on static g_packet_buf / g_decoded_pkt. */
WASM_EXPORT int32_t ntp_decode_static(uint32_t len) {
    return ntp_packet_decode(g_packet_buf, len, &g_decoded_pkt);
}

WASM_EXPORT int32_t ntp_encode_static(void) {
    return ntp_packet_encode(&g_build_pkt, g_packet_buf, (uint32_t)sizeof(g_packet_buf));
}

/* Direct scalar field getters for g_decoded_pkt (zero struct-offset bugs in JS). */
WASM_EXPORT uint32_t ntp_pkt_li(void)              { return g_decoded_pkt.li; }
WASM_EXPORT uint32_t ntp_pkt_vn(void)              { return g_decoded_pkt.vn; }
WASM_EXPORT uint32_t ntp_pkt_mode(void)            { return g_decoded_pkt.mode; }
WASM_EXPORT uint32_t ntp_pkt_stratum(void)         { return g_decoded_pkt.stratum; }
WASM_EXPORT int32_t  ntp_pkt_poll(void)            { return (int32_t)(int8_t)g_decoded_pkt.poll; }
WASM_EXPORT int32_t  ntp_pkt_precision(void)       { return (int32_t)(int8_t)g_decoded_pkt.precision; }
WASM_EXPORT int32_t  ntp_pkt_root_delay(void)      { return g_decoded_pkt.root_delay; }
WASM_EXPORT uint32_t ntp_pkt_root_dispersion(void) { return g_decoded_pkt.root_dispersion; }
WASM_EXPORT uint32_t ntp_pkt_ref_id(void)          { return g_decoded_pkt.ref_id; }
WASM_EXPORT uint64_t ntp_pkt_ref_ts(void)          { return ntp_ts_pack(g_decoded_pkt.ref_ts.sec, g_decoded_pkt.ref_ts.frac); }
WASM_EXPORT uint64_t ntp_pkt_orig_ts(void)         { return ntp_ts_pack(g_decoded_pkt.orig_ts.sec, g_decoded_pkt.orig_ts.frac); }
WASM_EXPORT uint64_t ntp_pkt_recv_ts(void)         { return ntp_ts_pack(g_decoded_pkt.recv_ts.sec, g_decoded_pkt.recv_ts.frac); }
WASM_EXPORT uint64_t ntp_pkt_tx_ts(void)           { return ntp_ts_pack(g_decoded_pkt.tx_ts.sec, g_decoded_pkt.tx_ts.frac); }

/* ---- RFC 5905 Section 8 round-trip delay and clock offset estimator ---- */

/* delta = (T4 - T1) - (T3 - T2), in nanoseconds. */
WASM_EXPORT int64_t ntp_calc_delay_ns(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    int64_t d41 = ntp_diff_to_ns(t4, t1);
    int64_t d32 = ntp_diff_to_ns(t3, t2);
    return d41 - d32;
}

/* theta = ((T2 - T1) + (T3 - T4)) / 2, in nanoseconds. */
WASM_EXPORT int64_t ntp_calc_offset_ns(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    int64_t d21 = ntp_diff_to_ns(t2, t1);
    int64_t d34 = ntp_diff_to_ns(t3, t4);
    /* Avoid signed overflow on (d21 + d34) / 2. */
    return (d21 / 2) + (d34 / 2) + (((d21 % 2) + (d34 % 2)) / 2);
}

WASM_EXPORT int64_t ntp_calc_delay_us(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    return ntp_calc_delay_ns(t1, t2, t3, t4) / 1000LL;
}

WASM_EXPORT int64_t ntp_calc_offset_us(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    return ntp_calc_offset_ns(t1, t2, t3, t4) / 1000LL;
}

WASM_EXPORT double ntp_calc_delay_ms(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    return ntp_diff_to_ms_f64(t4, t1) - ntp_diff_to_ms_f64(t3, t2);
}

WASM_EXPORT double ntp_calc_offset_ms(uint64_t t1, uint64_t t2, uint64_t t3, uint64_t t4) {
    return 0.5 * (ntp_diff_to_ms_f64(t2, t1) + ntp_diff_to_ms_f64(t3, t4));
}

/* Synchronization distance in microseconds (RFC 5905): root_disp + abs(root_delay)/2. */
WASM_EXPORT int64_t ntp_calc_root_distance_us(int32_t root_delay_fp, uint32_t root_disp_fp) {
    int64_t rd = ntp_abs_i64(ntp_short_signed_to_us(root_delay_fp));
    int64_t rp = (int64_t)ntp_short_unsigned_to_us(root_disp_fp);
    return rp + (rd / 2);
}

/* ---- Peer clock filter (RFC 5905 Section 10.3) ---- */

WASM_EXPORT void ntp_filter_reset(void) {
    ntp_memzero(&g_clock_filter, sizeof(g_clock_filter));
}

WASM_EXPORT uint32_t ntp_filter_push(int64_t delay_ns, int64_t offset_ns,
                                     uint64_t disp_ns, uint64_t epoch_sec) {
    uint32_t idx = g_clock_filter.head;
    uint32_t i;
    uint32_t best_idx = 0u;
    int64_t best_delay = 0;
    uint64_t best_disp = 0u;
    int found = 0;

    g_clock_filter.entries[idx].delay_ns  = delay_ns;
    g_clock_filter.entries[idx].offset_ns = offset_ns;
    g_clock_filter.entries[idx].disp_ns   = disp_ns;
    g_clock_filter.entries[idx].epoch_sec = epoch_sec;
    g_clock_filter.entries[idx].valid     = 1u;

    g_clock_filter.head = (idx + 1u) % NTP_FILTER_SIZE;
    if (g_clock_filter.count < NTP_FILTER_SIZE) {
        g_clock_filter.count++;
    }

    /* Select valid sample with minimum delay (break ties by newer epoch_sec). */
    for (i = 0u; i < NTP_FILTER_SIZE; i++) {
        if (!g_clock_filter.entries[i].valid) {
            continue;
        }
        if (!found ||
            g_clock_filter.entries[i].delay_ns < best_delay ||
            (g_clock_filter.entries[i].delay_ns == best_delay &&
             g_clock_filter.entries[i].epoch_sec > g_clock_filter.entries[best_idx].epoch_sec)) {
            found = 1;
            best_idx = i;
            best_delay = g_clock_filter.entries[i].delay_ns;
            best_disp = g_clock_filter.entries[i].disp_ns;
        }
    }

    if (found) {
        int64_t best_off = g_clock_filter.entries[best_idx].offset_ns;
        uint64_t sum_hi = 0u;
        uint64_t sum_lo = 0u;
        uint32_t n_diff = 0u;

        g_clock_filter.best_delay_ns  = best_delay;
        g_clock_filter.best_offset_ns = best_off;
        g_clock_filter.peer_disp_ns   = best_disp;

        /* Compute RMS offset jitter against best sample using 128-bit sum. */
        for (i = 0u; i < NTP_FILTER_SIZE; i++) {
            uint64_t diff;
            uint64_t p_hi, p_lo;
            uint64_t new_lo;
            if (!g_clock_filter.entries[i].valid || i == best_idx) {
                continue;
            }
            diff = (uint64_t)ntp_abs_i64(g_clock_filter.entries[i].offset_ns - best_off);
            ntp_mul_u64(diff, diff, &p_hi, &p_lo);
            new_lo = sum_lo + p_lo;
            if (new_lo < sum_lo) {
                sum_hi += 1u;
            }
            sum_lo = new_lo;
            sum_hi += p_hi;
            n_diff++;
        }

        if (n_diff > 0u) {
            /* Approximate mean cleanly: if sum_hi == 0 divide directly; else shift down. */
            if (sum_hi == 0u) {
                g_clock_filter.peer_jitter_ns = ntp_isqrt_u64(sum_lo / (uint64_t)n_diff);
            } else {
                uint32_t shift = 0u;
                uint64_t hi = sum_hi;
                uint64_t lo = sum_lo;
                while (hi != 0u && shift < 62u) {
                    lo = (lo >> 2) | (hi << 62);
                    hi >>= 2;
                    shift += 1u;
                }
                g_clock_filter.peer_jitter_ns = ntp_isqrt_u64(lo / (uint64_t)n_diff) << shift;
            }
        } else {
            g_clock_filter.peer_jitter_ns = 0u;
        }
    }

    return g_clock_filter.count;
}

WASM_EXPORT int64_t  ntp_filter_best_delay_ns(void)  { return g_clock_filter.best_delay_ns; }
WASM_EXPORT int64_t  ntp_filter_best_offset_ns(void) { return g_clock_filter.best_offset_ns; }
WASM_EXPORT uint64_t ntp_filter_peer_disp_ns(void)   { return g_clock_filter.peer_disp_ns; }
WASM_EXPORT uint64_t ntp_filter_peer_jitter_ns(void) { return g_clock_filter.peer_jitter_ns; }
WASM_EXPORT uint32_t ntp_filter_count(void)          { return g_clock_filter.count; }

/* ---- SNTP client query builder & server response builder ---- */

WASM_EXPORT int32_t ntp_build_client_query(uint8_t vn, uint8_t poll, uint8_t precision,
                                           uint64_t tx_ts, uint8_t *out, uint32_t out_len) {
    ntp_packet_t pkt;
    if (!out) {
        return NTP_ERR_NULL;
    }
    if (out_len < NTP_PACKET_SIZE) {
        return NTP_ERR_BUFFER_SMALL;
    }
    if (vn < NTP_VN_1 || vn > NTP_VN_4) {
        return NTP_ERR_VERSION;
    }
    ntp_memzero(&pkt, sizeof(pkt));
    pkt.li        = NTP_LI_NONE;
    pkt.vn        = vn;
    pkt.mode      = NTP_MODE_CLIENT;
    pkt.stratum   = 0u;
    pkt.poll      = poll;
    pkt.precision = precision;
    pkt.tx_ts.sec  = ntp_ts_sec(tx_ts);
    pkt.tx_ts.frac = ntp_ts_frac(tx_ts);
    return ntp_packet_encode(&pkt, out, out_len);
}

/* Convenience wrapper writing a default SNTPv4 client query into g_packet_buf. */
WASM_EXPORT int32_t ntp_build_sntp_query_static(uint64_t tx_ts) {
    return ntp_build_client_query(NTP_VN_4, NTP_DEFAULT_POLL, NTP_DEFAULT_PRECISION,
                                  tx_ts, g_packet_buf, (uint32_t)sizeof(g_packet_buf));
}

/* Build a 48-byte NTPv4 server response (for loopback/self-test or local server). */
WASM_EXPORT int32_t ntp_build_server_response(uint8_t li, uint8_t vn, uint8_t stratum,
                                              uint8_t poll, uint8_t precision,
                                              int32_t root_delay, uint32_t root_disp,
                                              uint32_t ref_id, uint64_t ref_ts,
                                              uint64_t orig_ts, uint64_t recv_ts,
                                              uint64_t tx_ts, uint8_t *out, uint32_t out_len) {
    ntp_packet_t pkt;
    if (!out) {
        return NTP_ERR_NULL;
    }
    if (out_len < NTP_PACKET_SIZE) {
        return NTP_ERR_BUFFER_SMALL;
    }
    if (vn < NTP_VN_1 || vn > NTP_VN_4) {
        return NTP_ERR_VERSION;
    }
    ntp_memzero(&pkt, sizeof(pkt));
    pkt.li              = (uint8_t)(li & 0x03u);
    pkt.vn              = vn;
    pkt.mode            = NTP_MODE_SERVER;
    pkt.stratum         = stratum;
    pkt.poll            = poll;
    pkt.precision       = precision;
    pkt.root_delay      = root_delay;
    pkt.root_dispersion = root_disp;
    pkt.ref_id          = ref_id;
    pkt.ref_ts.sec      = ntp_ts_sec(ref_ts);
    pkt.ref_ts.frac     = ntp_ts_frac(ref_ts);
    pkt.orig_ts.sec     = ntp_ts_sec(orig_ts);
    pkt.orig_ts.frac    = ntp_ts_frac(orig_ts);
    pkt.recv_ts.sec     = ntp_ts_sec(recv_ts);
    pkt.recv_ts.frac    = ntp_ts_frac(recv_ts);
    pkt.tx_ts.sec       = ntp_ts_sec(tx_ts);
    pkt.tx_ts.frac      = ntp_ts_frac(tx_ts);
    return ntp_packet_encode(&pkt, out, out_len);
}

/* ---- SNTP response validator + sample calculator ---- */

WASM_EXPORT int32_t ntp_validate_response(const uint8_t *buf, uint32_t len,
                                          uint64_t t1_expected, uint64_t t4_recv,
                                          uint32_t flags,
                                          uint32_t max_root_delay_fp,
                                          uint32_t max_root_disp_fp,
                                          ntp_sample_result_t *out) {
    ntp_packet_t pkt;
    int32_t rc;
    uint64_t orig_ts, recv_ts, tx_ts;
    int64_t abs_rd_us, abs_delay_us;
    int64_t t4_unix_ms;

    if (!buf || !out) {
        return NTP_ERR_NULL;
    }
    ntp_memzero(out, sizeof(*out));

    rc = ntp_packet_decode(buf, len, &pkt);
    if (rc != NTP_OK) {
        out->status = rc;
        return rc;
    }

    /* Keep g_decoded_pkt synchronized for scalar inspection. */
    ntp_memcpy(&g_decoded_pkt, &pkt, sizeof(pkt));

    out->refid_kind = ntp_classify_refid(pkt.stratum, pkt.ref_id);
    out->root_delay_us = ntp_short_signed_to_us(pkt.root_delay);
    out->root_disp_us  = (int64_t)ntp_short_unsigned_to_us(pkt.root_dispersion);
    out->root_dist_us  = out->root_disp_us + (ntp_abs_i64(out->root_delay_us) / 2);

    /* Version check */
    if ((flags & NTP_VAL_REQUIRE_VN4) != 0u) {
        if (pkt.vn != NTP_VN_4) {
            out->status = NTP_ERR_VERSION;
            return NTP_ERR_VERSION;
        }
    } else if (pkt.vn < NTP_VN_1 || pkt.vn > NTP_VN_4) {
        out->status = NTP_ERR_VERSION;
        return NTP_ERR_VERSION;
    }

    /* Mode check */
    if (pkt.mode != NTP_MODE_SERVER) {
        if (!((flags & NTP_VAL_ALLOW_BROADCAST) != 0u && pkt.mode == NTP_MODE_BROADCAST)) {
            out->status = NTP_ERR_MODE;
            return NTP_ERR_MODE;
        }
    }

    /* Stratum 0: KoD packet (check before LI because servers often send LI=3 with KoD). */
    if (pkt.stratum == NTP_STRATUM_KOD) {
        out->kod_code = ntp_kod_classify(pkt.ref_id);
        out->kod_action = ntp_kod_action(out->kod_code);
        out->status = NTP_ERR_KOD;
        return NTP_ERR_KOD;
    }

    /* Leap Indicator unsynchronized check */
    if (pkt.li == NTP_LI_UNSYNC) {
        out->status = NTP_ERR_LEAP_UNSYNC;
        return NTP_ERR_LEAP_UNSYNC;
    }

    /* Stratum unsynchronized check */
    if (pkt.stratum >= NTP_STRATUM_UNSYNC) {
        out->status = NTP_ERR_STRATUM_UNSYNC;
        return NTP_ERR_STRATUM_UNSYNC;
    }

    orig_ts = ntp_ts_pack(pkt.orig_ts.sec, pkt.orig_ts.frac);
    recv_ts = ntp_ts_pack(pkt.recv_ts.sec, pkt.recv_ts.frac);
    tx_ts   = ntp_ts_pack(pkt.tx_ts.sec,   pkt.tx_ts.frac);

    /* Transmit timestamp (T3) must be non-zero. */
    if (tx_ts == 0ULL) {
        out->status = NTP_ERR_ZERO_TRANSMIT;
        return NTP_ERR_ZERO_TRANSMIT;
    }

    /* In server mode (mode 4), verify Origin (T1) and non-zero Receive (T2). */
    if (pkt.mode == NTP_MODE_SERVER) {
        if ((flags & NTP_VAL_SKIP_ORIGIN_CHECK) == 0u && orig_ts != t1_expected) {
            out->status = NTP_ERR_ORIGIN_MISMATCH;
            return NTP_ERR_ORIGIN_MISMATCH;
        }
        if (recv_ts == 0ULL) {
            out->status = NTP_ERR_ZERO_RECEIVE;
            return NTP_ERR_ZERO_RECEIVE;
        }
    }

    /* Root delay and root dispersion sanity checks. */
    if ((flags & NTP_VAL_SKIP_ROOT_CHECKS) == 0u) {
        uint32_t max_rd = (max_root_delay_fp == 0u) ? NTP_MAX_ROOT_DELAY_DEFAULT : max_root_delay_fp;
        uint32_t max_rp = (max_root_disp_fp == 0u)  ? NTP_MAX_ROOT_DISP_DEFAULT  : max_root_disp_fp;
        if (pkt.root_delay < 0 || (uint32_t)pkt.root_delay > max_rd) {
            out->status = NTP_ERR_ROOT_DELAY;
            return NTP_ERR_ROOT_DELAY;
        }
        if (pkt.root_dispersion > max_rp) {
            out->status = NTP_ERR_ROOT_DISP;
            return NTP_ERR_ROOT_DISP;
        }
    }

    /* Compute RFC 5905 delay/offset sample. */
    if (pkt.mode == NTP_MODE_SERVER) {
        out->delay_ns  = ntp_calc_delay_ns(t1_expected, recv_ts, tx_ts, t4_recv);
        out->offset_ns = ntp_calc_offset_ns(t1_expected, recv_ts, tx_ts, t4_recv);
        out->delay_ms  = ntp_calc_delay_ms(t1_expected, recv_ts, tx_ts, t4_recv);
        out->offset_ms = ntp_calc_offset_ms(t1_expected, recv_ts, tx_ts, t4_recv);
    } else {
        /* Broadcast mode has no T1/T2 round-trip; offset is T3 - T4. */
        out->delay_ns  = 0;
        out->offset_ns = ntp_diff_to_ns(tx_ts, t4_recv);
        out->delay_ms  = 0.0;
        out->offset_ms = ntp_diff_to_ms_f64(tx_ts, t4_recv);
    }

    abs_rd_us    = ntp_abs_i64(out->root_delay_us);
    abs_delay_us = ntp_abs_i64(out->delay_ns / 1000LL);
    out->sync_dist_us = out->root_disp_us + ((abs_rd_us + abs_delay_us) / 2);

    t4_unix_ms = ntp_ts_to_unix_ms(t4_recv);
    out->est_unix_ms  = t4_unix_ms + (out->offset_ns / 1000000LL);
    out->est_filetime = unix_ms_to_filetime(out->est_unix_ms);
    out->status = NTP_OK;
    return NTP_OK;
}

/* Convenience wrapper validating response currently in g_packet_buf. */
WASM_EXPORT int32_t ntp_validate_static(uint32_t len, uint64_t t1_expected,
                                        uint64_t t4_recv, uint32_t flags) {
    return ntp_validate_response(g_packet_buf, len, t1_expected, t4_recv, flags,
                                 NTP_MAX_ROOT_DELAY_DEFAULT, NTP_MAX_ROOT_DISP_DEFAULT,
                                 &g_sample_result);
}

/* Direct scalar result getters for g_sample_result. */
WASM_EXPORT int32_t  ntp_res_status(void)       { return g_sample_result.status; }
WASM_EXPORT uint32_t ntp_res_kod_code(void)     { return g_sample_result.kod_code; }
WASM_EXPORT uint32_t ntp_res_kod_action(void)   { return g_sample_result.kod_action; }
WASM_EXPORT uint32_t ntp_res_refid_kind(void)   { return g_sample_result.refid_kind; }
WASM_EXPORT int64_t  ntp_res_delay_ns(void)     { return g_sample_result.delay_ns; }
WASM_EXPORT int64_t  ntp_res_offset_ns(void)    { return g_sample_result.offset_ns; }
WASM_EXPORT int64_t  ntp_res_root_delay_us(void){ return g_sample_result.root_delay_us; }
WASM_EXPORT int64_t  ntp_res_root_disp_us(void) { return g_sample_result.root_disp_us; }
WASM_EXPORT int64_t  ntp_res_root_dist_us(void) { return g_sample_result.root_dist_us; }
WASM_EXPORT int64_t  ntp_res_sync_dist_us(void) { return g_sample_result.sync_dist_us; }
WASM_EXPORT int64_t  ntp_res_est_unix_ms(void)  { return g_sample_result.est_unix_ms; }
WASM_EXPORT uint64_t ntp_res_est_filetime(void) { return g_sample_result.est_filetime; }
WASM_EXPORT double   ntp_res_delay_ms(void)     { return g_sample_result.delay_ms; }
WASM_EXPORT double   ntp_res_offset_ms(void)    { return g_sample_result.offset_ms; }

/* ---- Self-test entry point (returns 0 on PASS, positive fail code otherwise) ---- */

WASM_EXPORT uint32_t ntp_self_test(void) {
    uint8_t qbuf[NTP_PACKET_SIZE];
    uint8_t rbuf[NTP_PACKET_SIZE];
    ntp_sample_result_t res;
    uint64_t t1, t2, t3, t4;
    uint64_t ft, ts_back;
    int64_t unix_ms_orig = 1704067200123LL; /* 2024-01-01T00:00:00.123Z */
    int64_t unix_ms_back;
    int32_t rc;

    /* 1. Round-trip Unix ms <-> NTP timestamp */
    t1 = unix_ms_to_ntp_ts(unix_ms_orig);
    unix_ms_back = ntp_ts_to_unix_ms(t1);
    if (unix_ms_back != unix_ms_orig) {
        return 1u;
    }

    /* 2. Round-trip NTP <-> Windows FILETIME */
    ft = ntp_ts_to_filetime(t1);
    ts_back = filetime_to_ntp_ts(ft);
    if (ntp_ts_to_unix_ms(ts_back) != unix_ms_orig) {
        return 2u;
    }

    /* 3. Client query builder */
    rc = ntp_build_client_query(NTP_VN_4, NTP_DEFAULT_POLL, NTP_DEFAULT_PRECISION,
                                t1, qbuf, sizeof(qbuf));
    if (rc != (int32_t)NTP_PACKET_SIZE) {
        return 3u;
    }
    if ((qbuf[0] & 0x3Fu) != ((4u << 3) | 3u)) {
        return 4u;
    }

    /* 4. Simulated server response: server clock is +500 ms ahead, 20 ms RTT, 2 ms proc. */
    t2 = ntp_ts_add_ms(t1, 510LL);
    t3 = ntp_ts_add_ms(t2, 2LL);
    t4 = ntp_ts_add_ms(t1, 22LL);

    rc = ntp_build_server_response(NTP_LI_NONE, NTP_VN_4, 1u, 6u, 0xECu,
                                   65536 / 100, /* 10 ms root delay */
                                   65536 / 200, /*  5 ms root disp */
                                   ntp_fourcc_be('N', 'I', 'S', 'T'),
                                   t2, t1, t2, t3, rbuf, sizeof(rbuf));
    if (rc != (int32_t)NTP_PACKET_SIZE) {
        return 5u;
    }

    rc = ntp_validate_response(rbuf, sizeof(rbuf), t1, t4, 0u, 0u, 0u, &res);
    if (rc != NTP_OK) {
        return 6u;
    }
    if (ntp_abs_i64(res.delay_ns - 20000000LL) > 1000LL) {
        return 7u;
    }
    if (ntp_abs_i64(res.offset_ns - 500000000LL) > 1000LL) {
        return 8u;
    }

    /* 5. KoD packet classification */
    rc = ntp_build_server_response(NTP_LI_UNSYNC, NTP_VN_4, 0u, 6u, 0xECu,
                                   0, 0, ntp_fourcc_be('R', 'A', 'T', 'E'),
                                   0ULL, t1, 0ULL, t3, rbuf, sizeof(rbuf));
    if (rc != (int32_t)NTP_PACKET_SIZE) {
        return 9u;
    }
    rc = ntp_validate_response(rbuf, sizeof(rbuf), t1, t4, 0u, 0u, 0u, &res);
    if (rc != NTP_ERR_KOD || res.kod_code != NTP_KOD_RATE ||
        res.kod_action != NTP_KOD_ACTION_BACKOFF) {
        return 10u;
    }

    /* 6. Origin mismatch rejection */
    rc = ntp_build_server_response(NTP_LI_NONE, NTP_VN_4, 2u, 6u, 0xECu,
                                   65536 / 100, 65536 / 100, 0x81060F1Du,
                                   t2, t1 + 1ULL, t2, t3, rbuf, sizeof(rbuf));
    if (rc != (int32_t)NTP_PACKET_SIZE) {
        return 11u;
    }
    rc = ntp_validate_response(rbuf, sizeof(rbuf), t1, t4, 0u, 0u, 0u, &res);
    if (rc != NTP_ERR_ORIGIN_MISMATCH) {
        return 12u;
    }

    /* 7. Peer clock filter picks minimum-delay sample */
    ntp_filter_reset();
    ntp_filter_push(40000000LL, 490000000LL, 5000000ULL, 100ULL);
    ntp_filter_push(12000000LL, 502000000LL, 3000000ULL, 101ULL);
    ntp_filter_push(25000000LL, 498000000LL, 4000000ULL, 102ULL);
    if (ntp_filter_count() != 3u || ntp_filter_best_delay_ns() != 12000000LL ||
        ntp_filter_best_offset_ns() != 502000000LL) {
        return 13u;
    }

    return 0u;
}
