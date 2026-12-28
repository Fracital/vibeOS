/*
 * NT 5.1 (Windows XP SP1) TAPI SDP Blob Parser (net/tapi/skywalker/sdpblb
 * and net/tapi/skywalker/parser) RFC 2327/4566 SDP line parser, field codecs
 * (v=, o=, c=, t=, m=), RTP payload type classifier, session state-machine
 * validator, and full blob summary walker ported from real NT 5.1 source to
 * freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tapi/skywalker/sdpblb/blbconn.h:
 *       ITConnectionImpl (network type, address type, start address, TTL,
 *       number of addresses, bandwidth modifier/value).
 *   - net/tapi/skywalker/sdpblb/blbtime.h:
 *       MAX_NTP_TIME_STRLEN (10), FIRST_POSSIBLE_YEAR (1970),
 *       NTP_OFFSET (0x83aa7e80u).
 *   - net/tapi/skywalker/sdpblb/addrgen.h:
 *       OTHER_PORT (0), AUDIO_PORT (1), WHITEBOARD_PORT (2), VIDEO_PORT (3),
 *       MSA_INVALID_DATA (1), MSA_NOT_AVAILABLE (2),
 *       MSA_INVALID_PORT_GROUP (3).
 *   - net/tapi/skywalker/sdpblb/blbmedia.h:
 *       MAX_PORT_STRLEN (5), MEDIA class wrapping SDP_MEDIA.
 *   - net/tapi/skywalker/sdpblb/sdpblob.h:
 *       CSdpConferenceBlob::GetTtl / GetAdvertisingScope
 *       (RAS_LOCAL <= 1, RAS_SITE <= 15, RAS_REGION <= 63, RAS_WORLD <= 127).
 *   - net/tapi/skywalker/inc/sdpdef.h:
 *       CHAR_VERSION ('v'), CHAR_ORIGIN ('o'), CHAR_SESSION_NAME ('s'),
 *       CHAR_TITLE ('i'), CHAR_URI ('u'), CHAR_EMAIL ('e'), CHAR_PHONE ('p'),
 *       CHAR_CONNECTION ('c'), CHAR_BANDWIDTH ('b'), CHAR_TIME ('t'),
 *       CHAR_REPEAT ('r'), CHAR_ADJUSTMENT ('z'), CHAR_KEY ('k'),
 *       CHAR_ATTRIBUTE ('a'), CHAR_MEDIA ('m'), INTERNET_STRING ("IN"),
 *       IP4_STRING ("IP4"), HRESULT_FROM_ERROR_CODE(e).
 *   - net/tapi/skywalker/inc/sdpver.h:
 *       CURRENT_SDP_VERSION (0).
 *   - net/tapi/skywalker/parser/sdp.cpp:
 *       g_TransitionTable (STATE_START -> STATE_VERSION -> STATE_ORIGIN ->
 *       STATE_SESSION_NAME -> [i,u,e,p] -> c -> [b] -> t -> [r,z] -> [k] ->
 *       [a] -> m -> [i,c,b,k,a]).
 *   - net/tapi/skywalker/parser/sdporigi.cpp:
 *       SDP_ORIGIN transition states (username, sess-id, sess-ver, nettype,
 *       addrtype, unicast-addr).
 *   - net/tapi/skywalker/parser/sdpconn.cpp:
 *       SDP_CONNECTION transition states (nettype, addrtype, address,
 *       optional /TTL and /num-addresses).
 *   - net/tapi/skywalker/parser/sdpmedia.cpp:
 *       SDP_MEDIA transition states (name, port[/num-ports], proto, fmt list).
 *   - net/tapi/skywalker/parser/sdptime.cpp:
 *       SDP_TIME transition states (start-time, stop-time).
 *   - net/tapi/skywalker/parser/sdpver.cpp:
 *       SDP_VERSION parser validating version <= CURRENT_SDP_VERSION (0).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 sdpblb constants ---- */

/* net/tapi/skywalker/sdpblb/blbtime.h */
#define MAX_NTP_TIME_STRLEN     10u
#define FIRST_POSSIBLE_YEAR     1970u
#define NTP_OFFSET              0x83aa7e80u

/* net/tapi/skywalker/sdpblb/blbmedia.h */
#define MAX_PORT_STRLEN         5u

/* net/tapi/skywalker/sdpblb/addrgen.h */
#define OTHER_PORT              0u
#define AUDIO_PORT              1u
#define WHITEBOARD_PORT         2u
#define VIDEO_PORT              3u

#define MSA_INVALID_DATA        1u
#define MSA_NOT_AVAILABLE       2u
#define MSA_INVALID_PORT_GROUP  3u

/* net/tapi/skywalker/sdpblb/addrgen.h port ranges */
#define AUDIO_PORT_MIN          16384u
#define AUDIO_PORT_MAX          32766u
#define WHITEBOARD_PORT_MIN     32768u
#define WHITEBOARD_PORT_MAX     49151u
#define VIDEO_PORT_MIN          49152u
#define VIDEO_PORT_MAX          65534u

/* net/tapi/skywalker/sdpblb/sdpblob.h advertising scopes */
#define RAS_LOCAL               1u
#define RAS_SITE                2u
#define RAS_REGION              3u
#define RAS_WORLD               4u

/* net/tapi/skywalker/inc/sdpver.h */
#define CURRENT_SDP_VERSION     0u

/* net/tapi/skywalker/inc/sdpdef.h line type characters */
#define CHAR_VERSION            'v'
#define CHAR_ORIGIN             'o'
#define CHAR_SESSION_NAME       's'
#define CHAR_TITLE              'i'
#define CHAR_URI                'u'
#define CHAR_EMAIL              'e'
#define CHAR_PHONE              'p'
#define CHAR_CONNECTION         'c'
#define CHAR_BANDWIDTH          'b'
#define CHAR_TIME               't'
#define CHAR_REPEAT             'r'
#define CHAR_ADJUSTMENT         'z'
#define CHAR_KEY                'k'
#define CHAR_ATTRIBUTE          'a'
#define CHAR_MEDIA              'm'

/* ---- SDP error codes ---- */
#define SDP_OK                          0u
#define SDP_ERR_NULL_OR_EMPTY           1u
#define SDP_ERR_BAD_LINE_FORMAT         2u
#define SDP_ERR_UNKNOWN_TYPE            3u
#define SDP_ERR_BAD_LINE_ORDER          4u
#define SDP_ERR_INVALID_VERSION         5u
#define SDP_ERR_INVALID_ORIGIN          6u
#define SDP_ERR_INVALID_CONNECTION      7u
#define SDP_ERR_INVALID_TIME            8u
#define SDP_ERR_INVALID_MEDIA           9u
#define SDP_ERR_INVALID_NUMBER          10u
#define SDP_ERR_MISSING_REQUIRED        11u
#define SDP_ERR_INVALID_NETTYPE         12u
#define SDP_ERR_INVALID_ADDRTYPE        13u
#define SDP_ERR_INVALID_TTL             14u
#define SDP_ERR_INVALID_PORT            15u
#define SDP_ERR_BUFFER_TOO_SMALL        16u
#define SDP_ERR_TRUNCATED_LINE          17u

/* ---- Session parser states (net/tapi/skywalker/parser/sdp.cpp) ---- */
#define STATE_START                     0u
#define STATE_VERSION                   1u
#define STATE_ORIGIN                    2u
#define STATE_SESSION_NAME              3u
#define STATE_TITLE                     4u
#define STATE_URI                       5u
#define STATE_EMAIL                     6u
#define STATE_PHONE                     7u
#define STATE_CONNECTION                8u
#define STATE_BANDWIDTH                 9u
#define STATE_TIME                      10u
#define STATE_REPEAT                    11u
#define STATE_ADJUSTMENT                12u
#define STATE_KEY                       13u
#define STATE_ATTRIBUTE                 14u
#define STATE_MEDIA                     15u
#define STATE_MEDIA_TITLE               16u
#define STATE_MEDIA_CONNECTION          17u
#define STATE_MEDIA_BANDWIDTH           18u
#define STATE_MEDIA_KEY                 19u
#define STATE_MEDIA_ATTRIBUTE           20u
#define STATE_NUM_STATES                21u

/* ---- Network and address type codes ---- */
#define NETTYPE_UNKNOWN                 0u
#define NETTYPE_IN                      1u

#define ADDRTYPE_UNKNOWN                0u
#define ADDRTYPE_IP4                    4u
#define ADDRTYPE_IP6                    6u

/* ---- Media type codes ---- */
#define MEDIA_TYPE_UNKNOWN              0u
#define MEDIA_TYPE_AUDIO                1u
#define MEDIA_TYPE_VIDEO                2u
#define MEDIA_TYPE_TEXT                 3u
#define MEDIA_TYPE_APPLICATION          4u
#define MEDIA_TYPE_MESSAGE              5u
#define MEDIA_TYPE_DATA                 6u

/* ---- Transport protocol codes ---- */
#define PROTO_UNKNOWN                   0u
#define PROTO_RTP_AVP                   1u
#define PROTO_RTP_SAVP                  2u
#define PROTO_RTP_AVPF                  3u
#define PROTO_RTP_SAVPF                 4u
#define PROTO_UDP                       5u
#define PROTO_TCP                       6u

/* ---- RTP payload type classes ---- */
#define RTP_CLASS_UNKNOWN               0u
#define RTP_CLASS_AUDIO_STATIC          1u
#define RTP_CLASS_VIDEO_STATIC          2u
#define RTP_CLASS_DYNAMIC               3u
#define RTP_CLASS_RESERVED              4u
#define RTP_CLASS_UNASSIGNED            5u

/* ---- RTP static payload types (RFC 3551 / 1890) ---- */
#define RTP_PT_PCMU                     0u
#define RTP_PT_GSM                      3u
#define RTP_PT_G723                     4u
#define RTP_PT_DVI4_8000                5u
#define RTP_PT_DVI4_16000               6u
#define RTP_PT_LPC                      7u
#define RTP_PT_PCMA                     8u
#define RTP_PT_G722                     9u
#define RTP_PT_L16_2                    10u
#define RTP_PT_L16_1                    11u
#define RTP_PT_QCELP                    12u
#define RTP_PT_CN                       13u
#define RTP_PT_MPA                      14u
#define RTP_PT_G728                     15u
#define RTP_PT_DVI4_11025               16u
#define RTP_PT_DVI4_22050               17u
#define RTP_PT_G729                     18u
#define RTP_PT_CELB                     25u
#define RTP_PT_JPEG                     26u
#define RTP_PT_NV                       28u
#define RTP_PT_H261                     31u
#define RTP_PT_MPV                      32u
#define RTP_PT_MP2T                     33u
#define RTP_PT_H263                     34u
#define RTP_PT_DYNAMIC_FIRST            96u
#define RTP_PT_DYNAMIC_LAST             127u

/* ---- Static scratch buffer for freestanding wasm32 (no large stack frames) ---- */
#define SDP_WORK_BUF_CAP                8192u
#define SDP_MAX_FMTS                    64u

static uint8_t g_work_buf[SDP_WORK_BUF_CAP];

/* Structured parse result buffers written by field/blob parsers */
typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t version;
} sdp_version_info_t;

typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t user_off;
    uint32_t user_len;
    uint32_t sess_id_off;
    uint32_t sess_id_len;
    uint32_t sess_ver_off;
    uint32_t sess_ver_len;
    uint32_t nettype;
    uint32_t addrtype;
    uint32_t addr_off;
    uint32_t addr_len;
    uint32_t is_ipv4_valid;
    uint32_t ipv4_addr;
} sdp_origin_info_t;

typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t nettype;
    uint32_t addrtype;
    uint32_t addr_off;
    uint32_t addr_len;
    uint32_t has_ttl;
    uint32_t ttl;
    uint32_t has_addr_count;
    uint32_t addr_count;
    uint32_t is_multicast;
    uint32_t adv_scope;
} sdp_conn_info_t;

typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t start_time;
    uint32_t stop_time;
    uint32_t start_overflow;
    uint32_t stop_overflow;
    uint32_t is_permanent;
} sdp_time_info_t;

typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t media_type;
    uint32_t port;
    uint32_t num_ports;
    uint32_t proto;
    uint32_t fmt_count;
    uint32_t first_fmt;
    uint32_t port_class;
    uint32_t fmts[SDP_MAX_FMTS];
} sdp_media_info_t;

typedef struct {
    uint32_t valid;
    uint32_t err;
    uint32_t line_count;
    uint32_t version;
    uint32_t has_v;
    uint32_t has_o;
    uint32_t has_s;
    uint32_t has_c;
    uint32_t has_t;
    uint32_t media_count;
    uint32_t audio_count;
    uint32_t video_count;
    uint32_t text_count;
    uint32_t app_count;
    uint32_t attr_count;
    uint32_t conn_count;
    uint32_t time_count;
    uint32_t last_state;
    uint32_t error_line;
    uint32_t max_ttl;
    uint32_t adv_scope;
    uint32_t min_start_time;
    uint32_t max_stop_time;
    uint32_t dynamic_fmt_count;
    uint32_t static_audio_fmt_count;
    uint32_t static_video_fmt_count;
} sdp_summary_t;

static sdp_version_info_t g_ver_info;
static sdp_origin_info_t  g_origin_info;
static sdp_conn_info_t    g_conn_info;
static sdp_time_info_t    g_time_info;
static sdp_media_info_t   g_media_info;
static sdp_summary_t      g_summary;

/* ---- Freestanding byte/char helpers (no libc imports) ---- */

static void zero_bytes(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static uint32_t is_digit_ch(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_sp_ch(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t') ? 1u : 0u;
}

static uint32_t is_token_eq(const uint8_t *buf, uint32_t off, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (buf[off + i] != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t is_token_ieq(const uint8_t *buf, uint32_t off, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        uint8_t a;
        uint8_t b;
        if (i >= len) {
            return 0u;
        }
        a = buf[off + i];
        b = (uint8_t)lit[i];
        if (a >= (uint8_t)'A' && a <= (uint8_t)'Z') {
            a = (uint8_t)(a + 32u);
        }
        if (b >= (uint8_t)'A' && b <= (uint8_t)'Z') {
            b = (uint8_t)(b + 32u);
        }
        if (a != b) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

/* Parse unsigned 32-bit decimal integer with overflow detection. */
static uint32_t parse_u32_span(const uint8_t *buf, uint32_t off, uint32_t len,
                               uint32_t *out_val, uint32_t *out_overflow) {
    uint32_t i;
    uint32_t val = 0u;
    uint32_t ovf = 0u;

    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[off + i];
        uint32_t d;
        if (!is_digit_ch(c)) {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (!ovf) {
            if (val > 429496729u || (val == 429496729u && d > 5u)) {
                ovf = 1u;
                val = 0xFFFFFFFFu;
            } else {
                val = val * 10u + d;
            }
        }
    }
    if (out_val) {
        *out_val = val;
    }
    if (out_overflow) {
        *out_overflow = ovf;
    }
    return 1u;
}

/* Parse dotted-quad IPv4 address into host-order uint32_t. */
static uint32_t parse_ipv4_span(const uint8_t *buf, uint32_t off, uint32_t len,
                                uint32_t *out_ip) {
    uint32_t pos = 0u;
    uint32_t octet_idx;
    uint32_t ip = 0u;

    if (len < 7u || len > 15u) {
        return 0u;
    }
    for (octet_idx = 0u; octet_idx < 4u; octet_idx++) {
        uint32_t start = pos;
        uint32_t val = 0u;
        uint32_t digits = 0u;
        while (pos < len && buf[off + pos] != (uint8_t)'.') {
            uint8_t c = buf[off + pos];
            if (!is_digit_ch(c)) {
                return 0u;
            }
            digits++;
            if (digits > 3u) {
                return 0u;
            }
            val = val * 10u + (uint32_t)(c - (uint8_t)'0');
            pos++;
        }
        if (digits == 0u || val > 255u) {
            return 0u;
        }
        /* Reject leading zeros like 01 unless single '0' */
        if (digits > 1u && buf[off + start] == (uint8_t)'0') {
            return 0u;
        }
        ip = (ip << 8u) | val;
        if (octet_idx < 3u) {
            if (pos >= len || buf[off + pos] != (uint8_t)'.') {
                return 0u;
            }
            pos++;
        }
    }
    if (pos != len) {
        return 0u;
    }
    if (out_ip) {
        *out_ip = ip;
    }
    return 1u;
}

static uint32_t is_ipv4_multicast(uint32_t host_ip) {
    uint32_t first = (host_ip >> 24u) & 0xFFu;
    return (first >= 224u && first <= 239u) ? 1u : 0u;
}

static uint32_t is_valid_ipv6_chars(const uint8_t *buf, uint32_t off, uint32_t len) {
    uint32_t i;
    uint32_t colons = 0u;
    if (len < 2u || len > 45u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[off + i];
        uint32_t ok = 0u;
        if (is_digit_ch(c)) {
            ok = 1u;
        } else if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
            ok = 1u;
        } else if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
            ok = 1u;
        } else if (c == (uint8_t)':') {
            colons++;
            ok = 1u;
        } else if (c == (uint8_t)'.') {
            ok = 1u;
        }
        if (!ok) {
            return 0u;
        }
    }
    return (colons >= 2u) ? 1u : 0u;
}

/* Match net/tapi/skywalker/sdpblb/sdpblob.h GetAdvertisingScope(BYTE Ttl). */
static uint32_t ttl_to_adv_scope(uint32_t ttl) {
    if (ttl <= 1u) {
        return RAS_LOCAL;
    } else if (ttl <= 15u) {
        return RAS_SITE;
    } else if (ttl <= 63u) {
        return RAS_REGION;
    }
    return RAS_WORLD;
}

/* Match net/tapi/skywalker/sdpblb/addrgen.h well-known port ranges. */
static uint32_t classify_port_range(uint32_t port) {
    if (port >= AUDIO_PORT_MIN && port <= AUDIO_PORT_MAX) {
        return AUDIO_PORT;
    }
    if (port >= WHITEBOARD_PORT_MIN && port <= WHITEBOARD_PORT_MAX) {
        return WHITEBOARD_PORT;
    }
    if (port >= VIDEO_PORT_MIN && port <= VIDEO_PORT_MAX) {
        return VIDEO_PORT;
    }
    return OTHER_PORT;
}

/* Match net/tapi/skywalker/inc/sdpdef.h HRESULT_FROM_ERROR_CODE. */
static uint32_t hresult_from_err(uint32_t err) {
    if (err == SDP_OK) {
        return 0u;
    }
    return 0x80070000u | (0xA000FFFFu & err);
}

/*
 * State transition table matching net/tapi/skywalker/parser/sdp.cpp
 * g_TransitionTable. Allows standard RFC 2327/4566 ordering and optional
 * session-level fields. Also accepts m= after t= or a= or c= or b= or k=
 * and allows c= to be omitted if a media section provides one.
 */
static uint32_t sdp_next_state(uint32_t state, uint8_t ch) {
    switch (state) {
    case STATE_START:
        if (ch == (uint8_t)CHAR_VERSION) return STATE_VERSION;
        return 0xFFFFFFFFu;
    case STATE_VERSION:
        if (ch == (uint8_t)CHAR_ORIGIN) return STATE_ORIGIN;
        return 0xFFFFFFFFu;
    case STATE_ORIGIN:
        if (ch == (uint8_t)CHAR_SESSION_NAME) return STATE_SESSION_NAME;
        return 0xFFFFFFFFu;
    case STATE_SESSION_NAME:
        if (ch == (uint8_t)CHAR_TITLE) return STATE_TITLE;
        if (ch == (uint8_t)CHAR_URI) return STATE_URI;
        if (ch == (uint8_t)CHAR_EMAIL) return STATE_EMAIL;
        if (ch == (uint8_t)CHAR_PHONE) return STATE_PHONE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        return 0xFFFFFFFFu;
    case STATE_TITLE:
        if (ch == (uint8_t)CHAR_URI) return STATE_URI;
        if (ch == (uint8_t)CHAR_EMAIL) return STATE_EMAIL;
        if (ch == (uint8_t)CHAR_PHONE) return STATE_PHONE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        return 0xFFFFFFFFu;
    case STATE_URI:
        if (ch == (uint8_t)CHAR_EMAIL) return STATE_EMAIL;
        if (ch == (uint8_t)CHAR_PHONE) return STATE_PHONE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        return 0xFFFFFFFFu;
    case STATE_EMAIL:
        if (ch == (uint8_t)CHAR_EMAIL) return STATE_EMAIL;
        if (ch == (uint8_t)CHAR_PHONE) return STATE_PHONE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        return 0xFFFFFFFFu;
    case STATE_PHONE:
        if (ch == (uint8_t)CHAR_PHONE) return STATE_PHONE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        return 0xFFFFFFFFu;
    case STATE_CONNECTION:
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        if (ch == (uint8_t)CHAR_KEY) return STATE_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_BANDWIDTH:
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_BANDWIDTH;
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        if (ch == (uint8_t)CHAR_KEY) return STATE_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_TIME:
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        if (ch == (uint8_t)CHAR_REPEAT) return STATE_REPEAT;
        if (ch == (uint8_t)CHAR_ADJUSTMENT) return STATE_ADJUSTMENT;
        if (ch == (uint8_t)CHAR_KEY) return STATE_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_REPEAT:
        if (ch == (uint8_t)CHAR_TIME) return STATE_TIME;
        if (ch == (uint8_t)CHAR_REPEAT) return STATE_REPEAT;
        if (ch == (uint8_t)CHAR_ADJUSTMENT) return STATE_ADJUSTMENT;
        if (ch == (uint8_t)CHAR_KEY) return STATE_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_ADJUSTMENT:
        if (ch == (uint8_t)CHAR_KEY) return STATE_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_KEY:
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_ATTRIBUTE:
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_ATTRIBUTE;
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        return 0xFFFFFFFFu;
    case STATE_MEDIA:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_TITLE) return STATE_MEDIA_TITLE;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_MEDIA_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_MEDIA_BANDWIDTH;
        if (ch == (uint8_t)CHAR_KEY) return STATE_MEDIA_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    case STATE_MEDIA_TITLE:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_CONNECTION) return STATE_MEDIA_CONNECTION;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_MEDIA_BANDWIDTH;
        if (ch == (uint8_t)CHAR_KEY) return STATE_MEDIA_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    case STATE_MEDIA_CONNECTION:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_MEDIA_BANDWIDTH;
        if (ch == (uint8_t)CHAR_KEY) return STATE_MEDIA_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    case STATE_MEDIA_BANDWIDTH:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_BANDWIDTH) return STATE_MEDIA_BANDWIDTH;
        if (ch == (uint8_t)CHAR_KEY) return STATE_MEDIA_KEY;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    case STATE_MEDIA_KEY:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    case STATE_MEDIA_ATTRIBUTE:
        if (ch == (uint8_t)CHAR_MEDIA) return STATE_MEDIA;
        if (ch == (uint8_t)CHAR_ATTRIBUTE) return STATE_MEDIA_ATTRIBUTE;
        return 0xFFFFFFFFu;
    default:
        return 0xFFFFFFFFu;
    }
}

/* Split next whitespace-delimited token from buf[pos..end). */
static uint32_t next_ws_token(const uint8_t *buf, uint32_t end, uint32_t *pos,
                              uint32_t *tok_off, uint32_t *tok_len) {
    uint32_t p = *pos;
    uint32_t start;
    while (p < end && is_sp_ch(buf[p])) {
        p++;
    }
    if (p >= end) {
        *pos = p;
        return 0u;
    }
    start = p;
    while (p < end && !is_sp_ch(buf[p])) {
        p++;
    }
    *tok_off = start;
    *tok_len = p - start;
    *pos = p;
    return 1u;
}

/* ---- Internal field parsers ---- */

static uint32_t parse_version_internal(const uint8_t *val, uint32_t len, sdp_version_info_t *out) {
    uint32_t v = 0u;
    uint32_t ovf = 0u;
    zero_bytes(out, sizeof(*out));
    if (len == 0u) {
        out->err = SDP_ERR_INVALID_VERSION;
        return out->err;
    }
    if (!parse_u32_span(val, 0u, len, &v, &ovf) || ovf || v > CURRENT_SDP_VERSION) {
        out->err = SDP_ERR_INVALID_VERSION;
        return out->err;
    }
    out->valid = 1u;
    out->err = SDP_OK;
    out->version = v;
    return SDP_OK;
}

static uint32_t parse_nettype(const uint8_t *buf, uint32_t off, uint32_t len) {
    if (is_token_eq(buf, off, len, "IN")) {
        return NETTYPE_IN;
    }
    return NETTYPE_UNKNOWN;
}

static uint32_t parse_addrtype(const uint8_t *buf, uint32_t off, uint32_t len) {
    if (is_token_eq(buf, off, len, "IP4")) {
        return ADDRTYPE_IP4;
    }
    if (is_token_eq(buf, off, len, "IP6")) {
        return ADDRTYPE_IP6;
    }
    return ADDRTYPE_UNKNOWN;
}

static uint32_t parse_origin_internal(const uint8_t *val, uint32_t len, sdp_origin_info_t *out) {
    uint32_t pos = 0u;
    uint32_t t_off = 0u;
    uint32_t t_len = 0u;
    uint32_t dummy = 0u;

    zero_bytes(out, sizeof(*out));

    /* 1. username (non-empty, may be "-") */
    if (!next_ws_token(val, len, &pos, &out->user_off, &out->user_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    /* 2. sess-id (digits) */
    if (!next_ws_token(val, len, &pos, &out->sess_id_off, &out->sess_id_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    {
        uint32_t i;
        for (i = 0u; i < out->sess_id_len; i++) {
            if (!is_digit_ch(val[out->sess_id_off + i])) {
                out->err = SDP_ERR_INVALID_ORIGIN;
                return out->err;
            }
        }
    }
    /* 3. sess-version (digits) */
    if (!next_ws_token(val, len, &pos, &out->sess_ver_off, &out->sess_ver_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    {
        uint32_t i;
        for (i = 0u; i < out->sess_ver_len; i++) {
            if (!is_digit_ch(val[out->sess_ver_off + i])) {
                out->err = SDP_ERR_INVALID_ORIGIN;
                return out->err;
            }
        }
    }
    /* 4. nettype ("IN") */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    out->nettype = parse_nettype(val, t_off, t_len);
    if (out->nettype == NETTYPE_UNKNOWN) {
        out->err = SDP_ERR_INVALID_NETTYPE;
        return out->err;
    }
    /* 5. addrtype ("IP4" or "IP6") */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    out->addrtype = parse_addrtype(val, t_off, t_len);
    if (out->addrtype == ADDRTYPE_UNKNOWN) {
        out->err = SDP_ERR_INVALID_ADDRTYPE;
        return out->err;
    }
    /* 6. unicast-address */
    if (!next_ws_token(val, len, &pos, &out->addr_off, &out->addr_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }
    /* Reject unexpected trailing tokens */
    if (next_ws_token(val, len, &pos, &dummy, &t_len)) {
        out->err = SDP_ERR_INVALID_ORIGIN;
        return out->err;
    }

    if (out->addrtype == ADDRTYPE_IP4) {
        uint32_t ip = 0u;
        if (parse_ipv4_span(val, out->addr_off, out->addr_len, &ip)) {
            out->is_ipv4_valid = 1u;
            out->ipv4_addr = ip;
        }
    }

    out->valid = 1u;
    out->err = SDP_OK;
    return SDP_OK;
}

static uint32_t parse_conn_internal(const uint8_t *val, uint32_t len, sdp_conn_info_t *out) {
    uint32_t pos = 0u;
    uint32_t t_off = 0u;
    uint32_t t_len = 0u;
    uint32_t dummy = 0u;
    uint32_t s1 = 0xFFFFFFFFu;
    uint32_t s2 = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t ip = 0u;

    zero_bytes(out, sizeof(*out));
    out->addr_count = 1u;

    /* 1. nettype ("IN") */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_CONNECTION;
        return out->err;
    }
    out->nettype = parse_nettype(val, t_off, t_len);
    if (out->nettype == NETTYPE_UNKNOWN) {
        out->err = SDP_ERR_INVALID_NETTYPE;
        return out->err;
    }

    /* 2. addrtype ("IP4" or "IP6") */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_CONNECTION;
        return out->err;
    }
    out->addrtype = parse_addrtype(val, t_off, t_len);
    if (out->addrtype == ADDRTYPE_UNKNOWN) {
        out->err = SDP_ERR_INVALID_ADDRTYPE;
        return out->err;
    }

    /* 3. connection-address[/ttl][/number-of-addresses] */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_CONNECTION;
        return out->err;
    }
    if (next_ws_token(val, len, &pos, &dummy, &dummy)) {
        out->err = SDP_ERR_INVALID_CONNECTION;
        return out->err;
    }

    /* Split on '/' */
    for (i = 0u; i < t_len; i++) {
        if (val[t_off + i] == (uint8_t)'/') {
            if (s1 == 0xFFFFFFFFu) {
                s1 = i;
            } else if (s2 == 0xFFFFFFFFu) {
                s2 = i;
            } else {
                out->err = SDP_ERR_INVALID_CONNECTION;
                return out->err;
            }
        }
    }

    out->addr_off = t_off;
    out->addr_len = (s1 == 0xFFFFFFFFu) ? t_len : s1;
    if (out->addr_len == 0u) {
        out->err = SDP_ERR_INVALID_CONNECTION;
        return out->err;
    }

    if (out->addrtype == ADDRTYPE_IP4) {
        if (!parse_ipv4_span(val, out->addr_off, out->addr_len, &ip)) {
            out->err = SDP_ERR_INVALID_CONNECTION;
            return out->err;
        }
        out->is_multicast = is_ipv4_multicast(ip);
        if (s1 != 0xFFFFFFFFu) {
            uint32_t ttl_off = t_off + s1 + 1u;
            uint32_t ttl_len = (s2 == 0xFFFFFFFFu) ? (t_len - s1 - 1u) : (s2 - s1 - 1u);
            uint32_t ttl_val = 0u;
            uint32_t ovf = 0u;
            if (!parse_u32_span(val, ttl_off, ttl_len, &ttl_val, &ovf) || ovf || ttl_val > 255u) {
                out->err = SDP_ERR_INVALID_TTL;
                return out->err;
            }
            out->has_ttl = 1u;
            out->ttl = ttl_val;
            out->adv_scope = ttl_to_adv_scope(ttl_val);
        } else {
            out->adv_scope = RAS_LOCAL;
        }
        if (s2 != 0xFFFFFFFFu) {
            uint32_t cnt_off = t_off + s2 + 1u;
            uint32_t cnt_len = t_len - s2 - 1u;
            uint32_t cnt_val = 0u;
            uint32_t ovf = 0u;
            if (!parse_u32_span(val, cnt_off, cnt_len, &cnt_val, &ovf) || ovf || cnt_val == 0u) {
                out->err = SDP_ERR_INVALID_CONNECTION;
                return out->err;
            }
            out->has_addr_count = 1u;
            out->addr_count = cnt_val;
        }
    } else {
        /* IP6: optional /<number-of-addresses> only (no TTL in RFC 4566) */
        if (!is_valid_ipv6_chars(val, out->addr_off, out->addr_len)) {
            out->err = SDP_ERR_INVALID_CONNECTION;
            return out->err;
        }
        if (s2 != 0xFFFFFFFFu) {
            out->err = SDP_ERR_INVALID_CONNECTION;
            return out->err;
        }
        if (s1 != 0xFFFFFFFFu) {
            uint32_t cnt_off = t_off + s1 + 1u;
            uint32_t cnt_len = t_len - s1 - 1u;
            uint32_t cnt_val = 0u;
            uint32_t ovf = 0u;
            if (!parse_u32_span(val, cnt_off, cnt_len, &cnt_val, &ovf) || ovf || cnt_val == 0u) {
                out->err = SDP_ERR_INVALID_CONNECTION;
                return out->err;
            }
            out->has_addr_count = 1u;
            out->addr_count = cnt_val;
        }
        /* IPv6 multicast starts with ff/FF */
        if (out->addr_len >= 2u &&
            (val[out->addr_off] == (uint8_t)'f' || val[out->addr_off] == (uint8_t)'F') &&
            (val[out->addr_off + 1u] == (uint8_t)'f' || val[out->addr_off + 1u] == (uint8_t)'F')) {
            out->is_multicast = 1u;
        }
        out->adv_scope = RAS_LOCAL;
    }

    out->valid = 1u;
    out->err = SDP_OK;
    return SDP_OK;
}

static uint32_t parse_time_internal(const uint8_t *val, uint32_t len, sdp_time_info_t *out) {
    uint32_t pos = 0u;
    uint32_t t_off = 0u;
    uint32_t t_len = 0u;
    uint32_t dummy = 0u;

    zero_bytes(out, sizeof(*out));

    /* 1. start-time */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_TIME;
        return out->err;
    }
    if (!parse_u32_span(val, t_off, t_len, &out->start_time, &out->start_overflow)) {
        out->err = SDP_ERR_INVALID_TIME;
        return out->err;
    }
    /* 2. stop-time */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_TIME;
        return out->err;
    }
    if (!parse_u32_span(val, t_off, t_len, &out->stop_time, &out->stop_overflow)) {
        out->err = SDP_ERR_INVALID_TIME;
        return out->err;
    }
    /* No extra tokens */
    if (next_ws_token(val, len, &pos, &dummy, &dummy)) {
        out->err = SDP_ERR_INVALID_TIME;
        return out->err;
    }
    /* Stop must be 0 (unbounded) or >= start when neither overflowed 32-bit */
    if (!out->start_overflow && !out->stop_overflow) {
        if (out->stop_time != 0u && out->stop_time < out->start_time) {
            out->err = SDP_ERR_INVALID_TIME;
            return out->err;
        }
    }
    out->is_permanent = (out->start_time == 0u && out->stop_time == 0u) ? 1u : 0u;
    out->valid = 1u;
    out->err = SDP_OK;
    return SDP_OK;
}

static uint32_t parse_media_type(const uint8_t *buf, uint32_t off, uint32_t len) {
    if (is_token_ieq(buf, off, len, "audio")) return MEDIA_TYPE_AUDIO;
    if (is_token_ieq(buf, off, len, "video")) return MEDIA_TYPE_VIDEO;
    if (is_token_ieq(buf, off, len, "text")) return MEDIA_TYPE_TEXT;
    if (is_token_ieq(buf, off, len, "application")) return MEDIA_TYPE_APPLICATION;
    if (is_token_ieq(buf, off, len, "message")) return MEDIA_TYPE_MESSAGE;
    if (is_token_ieq(buf, off, len, "data")) return MEDIA_TYPE_DATA;
    return MEDIA_TYPE_UNKNOWN;
}

static uint32_t parse_proto(const uint8_t *buf, uint32_t off, uint32_t len) {
    if (is_token_eq(buf, off, len, "RTP/AVP")) return PROTO_RTP_AVP;
    if (is_token_eq(buf, off, len, "RTP/SAVP")) return PROTO_RTP_SAVP;
    if (is_token_eq(buf, off, len, "RTP/AVPF")) return PROTO_RTP_AVPF;
    if (is_token_eq(buf, off, len, "RTP/SAVPF")) return PROTO_RTP_SAVPF;
    if (is_token_eq(buf, off, len, "udp")) return PROTO_UDP;
    if (is_token_eq(buf, off, len, "UDP")) return PROTO_UDP;
    if (is_token_eq(buf, off, len, "TCP")) return PROTO_TCP;
    if (is_token_eq(buf, off, len, "tcp")) return PROTO_TCP;
    return PROTO_UNKNOWN;
}

static uint32_t parse_media_internal(const uint8_t *val, uint32_t len, sdp_media_info_t *out) {
    uint32_t pos = 0u;
    uint32_t t_off = 0u;
    uint32_t t_len = 0u;
    uint32_t slash = 0xFFFFFFFFu;
    uint32_t i;
    uint32_t port_val = 0u;
    uint32_t ovf = 0u;

    zero_bytes(out, sizeof(*out));
    out->num_ports = 1u;

    /* 1. media name */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_MEDIA;
        return out->err;
    }
    out->media_type = parse_media_type(val, t_off, t_len);

    /* 2. port[/number-of-ports] */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_MEDIA;
        return out->err;
    }
    for (i = 0u; i < t_len; i++) {
        if (val[t_off + i] == (uint8_t)'/') {
            if (slash == 0xFFFFFFFFu) {
                slash = i;
            } else {
                out->err = SDP_ERR_INVALID_PORT;
                return out->err;
            }
        }
    }
    if (slash == 0xFFFFFFFFu) {
        if (!parse_u32_span(val, t_off, t_len, &port_val, &ovf) || ovf || port_val > 65535u) {
            out->err = SDP_ERR_INVALID_PORT;
            return out->err;
        }
    } else {
        uint32_t np = 0u;
        if (!parse_u32_span(val, t_off, slash, &port_val, &ovf) || ovf || port_val > 65535u) {
            out->err = SDP_ERR_INVALID_PORT;
            return out->err;
        }
        if (!parse_u32_span(val, t_off + slash + 1u, t_len - slash - 1u, &np, &ovf) ||
            ovf || np == 0u || np > 65535u) {
            out->err = SDP_ERR_INVALID_PORT;
            return out->err;
        }
        out->num_ports = np;
    }
    out->port = port_val;
    out->port_class = classify_port_range(port_val);

    /* 3. transport protocol */
    if (!next_ws_token(val, len, &pos, &t_off, &t_len)) {
        out->err = SDP_ERR_INVALID_MEDIA;
        return out->err;
    }
    out->proto = parse_proto(val, t_off, t_len);

    /* 4. format list (at least one fmt token required by RFC 2327/4566) */
    while (next_ws_token(val, len, &pos, &t_off, &t_len)) {
        uint32_t fmt_num = 0xFFFFFFFFu;
        uint32_t f_ovf = 0u;
        if (parse_u32_span(val, t_off, t_len, &fmt_num, &f_ovf) && !f_ovf && fmt_num <= 127u) {
            if (out->fmt_count == 0u) {
                out->first_fmt = fmt_num;
            }
            if (out->fmt_count < SDP_MAX_FMTS) {
                out->fmts[out->fmt_count] = fmt_num;
            }
        } else {
            if (out->fmt_count == 0u) {
                out->first_fmt = 0xFFFFFFFFu;
            }
            if (out->fmt_count < SDP_MAX_FMTS) {
                out->fmts[out->fmt_count] = 0xFFFFFFFFu;
            }
        }
        out->fmt_count++;
    }
    if (out->fmt_count == 0u) {
        out->err = SDP_ERR_INVALID_MEDIA;
        return out->err;
    }

    out->valid = 1u;
    out->err = SDP_OK;
    return SDP_OK;
}

static uint32_t is_known_sdp_type(uint8_t ch) {
    switch (ch) {
    case (uint8_t)CHAR_VERSION:
    case (uint8_t)CHAR_ORIGIN:
    case (uint8_t)CHAR_SESSION_NAME:
    case (uint8_t)CHAR_TITLE:
    case (uint8_t)CHAR_URI:
    case (uint8_t)CHAR_EMAIL:
    case (uint8_t)CHAR_PHONE:
    case (uint8_t)CHAR_CONNECTION:
    case (uint8_t)CHAR_BANDWIDTH:
    case (uint8_t)CHAR_TIME:
    case (uint8_t)CHAR_REPEAT:
    case (uint8_t)CHAR_ADJUSTMENT:
    case (uint8_t)CHAR_KEY:
    case (uint8_t)CHAR_ATTRIBUTE:
    case (uint8_t)CHAR_MEDIA:
        return 1u;
    default:
        return 0u;
    }
}

/* Internal line splitter that supports CRLF and LF. */
static uint32_t read_next_line(const uint8_t *buf, uint32_t len, uint32_t *pos,
                               uint32_t *line_off, uint32_t *line_len) {
    uint32_t p = *pos;
    uint32_t start = p;
    uint32_t end;

    if (p >= len) {
        return 0u;
    }
    while (p < len && buf[p] != (uint8_t)'\n' && buf[p] != (uint8_t)'\r') {
        p++;
    }
    end = p;
    if (p < len && buf[p] == (uint8_t)'\r') {
        p++;
        if (p < len && buf[p] == (uint8_t)'\n') {
            p++;
        }
    } else if (p < len && buf[p] == (uint8_t)'\n') {
        p++;
    }
    *line_off = start;
    *line_len = end - start;
    *pos = p;
    return 1u;
}

/* ---- Exported buffer access ---- */

WASM_EXPORT uint32_t sdp_get_work_buf(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT uint32_t sdp_get_work_buf_cap(void) {
    return SDP_WORK_BUF_CAP;
}

WASM_EXPORT uint32_t sdp_get_version_info_ptr(void) {
    return (uint32_t)(uintptr_t)&g_ver_info;
}

WASM_EXPORT uint32_t sdp_get_origin_info_ptr(void) {
    return (uint32_t)(uintptr_t)&g_origin_info;
}

WASM_EXPORT uint32_t sdp_get_conn_info_ptr(void) {
    return (uint32_t)(uintptr_t)&g_conn_info;
}

WASM_EXPORT uint32_t sdp_get_time_info_ptr(void) {
    return (uint32_t)(uintptr_t)&g_time_info;
}

WASM_EXPORT uint32_t sdp_get_media_info_ptr(void) {
    return (uint32_t)(uintptr_t)&g_media_info;
}

WASM_EXPORT uint32_t sdp_get_summary_ptr(void) {
    return (uint32_t)(uintptr_t)&g_summary;
}

/* ---- Exported NT 5.1 sdpblb helpers ---- */

WASM_EXPORT uint32_t sdp_ntp_offset(void) {
    return NTP_OFFSET;
}

WASM_EXPORT uint32_t sdp_unix_to_ntp(uint32_t unix_sec) {
    return unix_sec + NTP_OFFSET;
}

WASM_EXPORT uint32_t sdp_ntp_to_unix(uint32_t ntp_sec) {
    return ntp_sec - NTP_OFFSET;
}

WASM_EXPORT uint32_t sdp_get_adv_scope(uint32_t ttl) {
    return ttl_to_adv_scope(ttl);
}

WASM_EXPORT uint32_t sdp_classify_port(uint32_t port) {
    return classify_port_range(port);
}

WASM_EXPORT uint32_t sdp_hresult_from_error(uint32_t err) {
    return hresult_from_err(err);
}

/* ---- Exported RTP payload type classifier ---- */

WASM_EXPORT uint32_t sdp_rtp_classify_pt(uint32_t pt) {
    if (pt > 127u) {
        return RTP_CLASS_UNKNOWN;
    }
    if (pt >= RTP_PT_DYNAMIC_FIRST && pt <= RTP_PT_DYNAMIC_LAST) {
        return RTP_CLASS_DYNAMIC;
    }
    switch (pt) {
    case RTP_PT_PCMU:
    case RTP_PT_GSM:
    case RTP_PT_G723:
    case RTP_PT_DVI4_8000:
    case RTP_PT_DVI4_16000:
    case RTP_PT_LPC:
    case RTP_PT_PCMA:
    case RTP_PT_G722:
    case RTP_PT_L16_2:
    case RTP_PT_L16_1:
    case RTP_PT_QCELP:
    case RTP_PT_CN:
    case RTP_PT_MPA:
    case RTP_PT_G728:
    case RTP_PT_DVI4_11025:
    case RTP_PT_DVI4_22050:
    case RTP_PT_G729:
        return RTP_CLASS_AUDIO_STATIC;
    case RTP_PT_CELB:
    case RTP_PT_JPEG:
    case RTP_PT_NV:
    case RTP_PT_H261:
    case RTP_PT_MPV:
    case RTP_PT_MP2T:
    case RTP_PT_H263:
        return RTP_CLASS_VIDEO_STATIC;
    case 72u:
    case 73u:
    case 74u:
    case 75u:
    case 76u:
        return RTP_CLASS_RESERVED;
    default:
        return RTP_CLASS_UNASSIGNED;
    }
}

WASM_EXPORT uint32_t sdp_rtp_pt_clock_rate(uint32_t pt) {
    switch (pt) {
    case RTP_PT_PCMU:
    case RTP_PT_GSM:
    case RTP_PT_G723:
    case RTP_PT_DVI4_8000:
    case RTP_PT_LPC:
    case RTP_PT_PCMA:
    case RTP_PT_G722:
    case RTP_PT_QCELP:
    case RTP_PT_CN:
    case RTP_PT_G728:
    case RTP_PT_G729:
        return 8000u;
    case RTP_PT_DVI4_11025:
        return 11025u;
    case RTP_PT_DVI4_16000:
        return 16000u;
    case RTP_PT_DVI4_22050:
        return 22050u;
    case RTP_PT_L16_2:
    case RTP_PT_L16_1:
        return 44100u;
    case RTP_PT_MPA:
    case RTP_PT_CELB:
    case RTP_PT_JPEG:
    case RTP_PT_NV:
    case RTP_PT_H261:
    case RTP_PT_MPV:
    case RTP_PT_MP2T:
    case RTP_PT_H263:
        return 90000u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t sdp_rtp_pt_channels(uint32_t pt) {
    switch (pt) {
    case RTP_PT_L16_2:
        return 2u;
    case RTP_PT_PCMU:
    case RTP_PT_GSM:
    case RTP_PT_G723:
    case RTP_PT_DVI4_8000:
    case RTP_PT_DVI4_16000:
    case RTP_PT_LPC:
    case RTP_PT_PCMA:
    case RTP_PT_G722:
    case RTP_PT_L16_1:
    case RTP_PT_QCELP:
    case RTP_PT_CN:
    case RTP_PT_MPA:
    case RTP_PT_G728:
    case RTP_PT_DVI4_11025:
    case RTP_PT_DVI4_22050:
    case RTP_PT_G729:
        return 1u;
    default:
        return 0u;
    }
}

/* ---- Exported line validator and field parsers ---- */

/* Validate a single "<type>=<value>" SDP line (no trailing CRLF/LF required). */
WASM_EXPORT uint32_t sdp_validate_line(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    if (!buf || len < 2u) {
        return SDP_ERR_BAD_LINE_FORMAT;
    }
    if (buf[1] != (uint8_t)'=') {
        return SDP_ERR_BAD_LINE_FORMAT;
    }
    if (!is_known_sdp_type(buf[0])) {
        return SDP_ERR_UNKNOWN_TYPE;
    }
    return SDP_OK;
}

/* Parse a v= line or just the value after "v=". */
WASM_EXPORT uint32_t sdp_parse_version(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t off = 0u;
    if (!buf || len == 0u) {
        zero_bytes(&g_ver_info, sizeof(g_ver_info));
        g_ver_info.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }
    if (len >= 2u && buf[0] == (uint8_t)'v' && buf[1] == (uint8_t)'=') {
        off = 2u;
    }
    return parse_version_internal(buf + off, len - off, &g_ver_info);
}

/* Parse an o= line or just the value after "o=". */
WASM_EXPORT uint32_t sdp_parse_origin(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t off = 0u;
    if (!buf || len == 0u) {
        zero_bytes(&g_origin_info, sizeof(g_origin_info));
        g_origin_info.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }
    if (len >= 2u && buf[0] == (uint8_t)'o' && buf[1] == (uint8_t)'=') {
        off = 2u;
    }
    return parse_origin_internal(buf + off, len - off, &g_origin_info);
}

/* Parse a c= line or just the value after "c=". */
WASM_EXPORT uint32_t sdp_parse_connection(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t off = 0u;
    if (!buf || len == 0u) {
        zero_bytes(&g_conn_info, sizeof(g_conn_info));
        g_conn_info.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }
    if (len >= 2u && buf[0] == (uint8_t)'c' && buf[1] == (uint8_t)'=') {
        off = 2u;
    }
    return parse_conn_internal(buf + off, len - off, &g_conn_info);
}

/* Parse a t= line or just the value after "t=". */
WASM_EXPORT uint32_t sdp_parse_time(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t off = 0u;
    if (!buf || len == 0u) {
        zero_bytes(&g_time_info, sizeof(g_time_info));
        g_time_info.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }
    if (len >= 2u && buf[0] == (uint8_t)'t' && buf[1] == (uint8_t)'=') {
        off = 2u;
    }
    return parse_time_internal(buf + off, len - off, &g_time_info);
}

/* Parse an m= line or just the value after "m=". */
WASM_EXPORT uint32_t sdp_parse_media(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t off = 0u;
    if (!buf || len == 0u) {
        zero_bytes(&g_media_info, sizeof(g_media_info));
        g_media_info.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }
    if (len >= 2u && buf[0] == (uint8_t)'m' && buf[1] == (uint8_t)'=') {
        off = 2u;
    }
    return parse_media_internal(buf + off, len - off, &g_media_info);
}

/* ---- Exported state-machine helper ---- */

WASM_EXPORT uint32_t sdp_transition_state(uint32_t current_state, uint8_t line_type) {
    return sdp_next_state(current_state, line_type);
}

/* ---- Exported full SDP blob summary walker ---- */

WASM_EXPORT uint32_t sdp_parse_blob(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t pos = 0u;
    uint32_t line_off = 0u;
    uint32_t line_len = 0u;
    uint32_t state = STATE_START;
    uint32_t line_num = 0u;

    zero_bytes(&g_summary, sizeof(g_summary));
    g_summary.min_start_time = 0xFFFFFFFFu;
    g_summary.adv_scope = RAS_LOCAL;

    if (!buf || len == 0u) {
        g_summary.err = SDP_ERR_NULL_OR_EMPTY;
        return SDP_ERR_NULL_OR_EMPTY;
    }

    while (read_next_line(buf, len, &pos, &line_off, &line_len)) {
        uint8_t type;
        const uint8_t *val;
        uint32_t val_len;
        uint32_t next_st;
        uint32_t err;

        /* Skip trailing empty line */
        if (line_len == 0u) {
            continue;
        }
        line_num++;
        g_summary.line_count = line_num;

        if (line_len < 2u || buf[line_off + 1u] != (uint8_t)'=') {
            g_summary.err = SDP_ERR_BAD_LINE_FORMAT;
            g_summary.error_line = line_num;
            g_summary.last_state = state;
            return g_summary.err;
        }

        type = buf[line_off];
        if (!is_known_sdp_type(type)) {
            g_summary.err = SDP_ERR_UNKNOWN_TYPE;
            g_summary.error_line = line_num;
            g_summary.last_state = state;
            return g_summary.err;
        }

        next_st = sdp_next_state(state, type);
        if (next_st == 0xFFFFFFFFu) {
            g_summary.err = SDP_ERR_BAD_LINE_ORDER;
            g_summary.error_line = line_num;
            g_summary.last_state = state;
            return g_summary.err;
        }
        state = next_st;

        val = buf + line_off + 2u;
        val_len = line_len - 2u;

        switch (type) {
        case (uint8_t)CHAR_VERSION:
            err = parse_version_internal(val, val_len, &g_ver_info);
            if (err != SDP_OK) {
                g_summary.err = err;
                g_summary.error_line = line_num;
                g_summary.last_state = state;
                return err;
            }
            g_summary.has_v = 1u;
            g_summary.version = g_ver_info.version;
            break;

        case (uint8_t)CHAR_ORIGIN:
            err = parse_origin_internal(val, val_len, &g_origin_info);
            if (err != SDP_OK) {
                g_summary.err = err;
                g_summary.error_line = line_num;
                g_summary.last_state = state;
                return err;
            }
            g_summary.has_o = 1u;
            break;

        case (uint8_t)CHAR_SESSION_NAME:
            g_summary.has_s = 1u;
            break;

        case (uint8_t)CHAR_CONNECTION:
            err = parse_conn_internal(val, val_len, &g_conn_info);
            if (err != SDP_OK) {
                g_summary.err = err;
                g_summary.error_line = line_num;
                g_summary.last_state = state;
                return err;
            }
            g_summary.has_c = 1u;
            g_summary.conn_count++;
            {
                uint32_t eff_ttl = g_conn_info.has_ttl ? g_conn_info.ttl : 1u;
                if (eff_ttl > g_summary.max_ttl) {
                    g_summary.max_ttl = eff_ttl;
                    g_summary.adv_scope = ttl_to_adv_scope(eff_ttl);
                }
            }
            break;

        case (uint8_t)CHAR_TIME:
            err = parse_time_internal(val, val_len, &g_time_info);
            if (err != SDP_OK) {
                g_summary.err = err;
                g_summary.error_line = line_num;
                g_summary.last_state = state;
                return err;
            }
            g_summary.has_t = 1u;
            g_summary.time_count++;
            if (g_time_info.start_time < g_summary.min_start_time) {
                g_summary.min_start_time = g_time_info.start_time;
            }
            if (g_time_info.stop_time > g_summary.max_stop_time) {
                g_summary.max_stop_time = g_time_info.stop_time;
            }
            break;

        case (uint8_t)CHAR_ATTRIBUTE:
            g_summary.attr_count++;
            break;

        case (uint8_t)CHAR_MEDIA:
            err = parse_media_internal(val, val_len, &g_media_info);
            if (err != SDP_OK) {
                g_summary.err = err;
                g_summary.error_line = line_num;
                g_summary.last_state = state;
                return err;
            }
            g_summary.media_count++;
            if (g_media_info.media_type == MEDIA_TYPE_AUDIO) {
                g_summary.audio_count++;
            } else if (g_media_info.media_type == MEDIA_TYPE_VIDEO) {
                g_summary.video_count++;
            } else if (g_media_info.media_type == MEDIA_TYPE_TEXT) {
                g_summary.text_count++;
            } else if (g_media_info.media_type == MEDIA_TYPE_APPLICATION) {
                g_summary.app_count++;
            }
            {
                uint32_t fi;
                uint32_t limit = (g_media_info.fmt_count < SDP_MAX_FMTS)
                                     ? g_media_info.fmt_count
                                     : SDP_MAX_FMTS;
                for (fi = 0u; fi < limit; fi++) {
                    uint32_t pt = g_media_info.fmts[fi];
                    if (pt != 0xFFFFFFFFu) {
                        uint32_t cls = sdp_rtp_classify_pt(pt);
                        if (cls == RTP_CLASS_DYNAMIC) {
                            g_summary.dynamic_fmt_count++;
                        } else if (cls == RTP_CLASS_AUDIO_STATIC) {
                            g_summary.static_audio_fmt_count++;
                        } else if (cls == RTP_CLASS_VIDEO_STATIC) {
                            g_summary.static_video_fmt_count++;
                        }
                    }
                }
            }
            break;

        default:
            break;
        }
    }

    g_summary.last_state = state;
    if (g_summary.time_count == 0u) {
        g_summary.min_start_time = 0u;
    }

    if (!g_summary.has_v || !g_summary.has_o || !g_summary.has_s || !g_summary.has_t) {
        g_summary.err = SDP_ERR_MISSING_REQUIRED;
        return g_summary.err;
    }

    g_summary.valid = 1u;
    g_summary.err = SDP_OK;
    return SDP_OK;
}
