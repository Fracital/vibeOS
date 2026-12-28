/*
 * Standalone wasm32 RFC 8866 / RFC 4566 SDP (Session Description Protocol)
 * parser, validator, builder, and RFC 8839 ICE candidate parser.
 *
 * Origins and specifications:
 *   - RFC 8866 (SDP: Session Description Protocol)
 *   - RFC 4566 (SDP: Session Description Protocol, legacy compatibility)
 *   - RFC 8839 (Session Description Protocol Offer/Answer for ICE)
 *   - RFC 5763 / RFC 8122 (DTLS-SRTP fingerprint and setup attributes)
 *   - RFC 5888 (SDP media grouping and mid attribute)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32: 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large structs and buffers are static (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (uint8_t / uint32_t / int32_t only).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- ABI version, limits, and status codes ---- */

#define SDP_ABI_VERSION          0x00010000u

#define SDP_SCRATCH_CAP          65536u
#define SDP_BUILD_CAP            16384u

#define SDP_MAX_MEDIA            16u
#define SDP_MAX_TIMINGS          4u
#define SDP_MAX_RTPMAPS          24u
#define SDP_MAX_FMTPS            24u
#define SDP_MAX_CANDIDATES       16u
#define SDP_MAX_ATTRS            64u

#define SDP_TOK_SHORT            32u
#define SDP_TOK_MED              64u
#define SDP_TOK_ADDR             128u
#define SDP_TOK_LONG             256u
#define SDP_TOK_FMTS             128u
#define SDP_FP_MAX_BYTES         64u

/* Status / error codes */
#define SDP_OK                    0
#define SDP_ERR_NULL             -1
#define SDP_ERR_EMPTY            -2
#define SDP_ERR_LINE_FORMAT      -3
#define SDP_ERR_VERSION          -4
#define SDP_ERR_ORDER            -5
#define SDP_ERR_ORIGIN           -6
#define SDP_ERR_SESSION_NAME     -7
#define SDP_ERR_CONNECTION       -8
#define SDP_ERR_TIMING           -9
#define SDP_ERR_MEDIA            -10
#define SDP_ERR_RTPMAP           -11
#define SDP_ERR_FMTP             -12
#define SDP_ERR_ICE_UFRAG        -13
#define SDP_ERR_ICE_PWD          -14
#define SDP_ERR_FINGERPRINT      -15
#define SDP_ERR_SETUP            -16
#define SDP_ERR_MID              -17
#define SDP_ERR_CANDIDATE        -18
#define SDP_ERR_MISSING_REQ      -19
#define SDP_ERR_OVERFLOW         -20
#define SDP_ERR_RANGE            -21
#define SDP_ERR_NOT_FOUND        -22
#define SDP_ERR_BOUNDS           -23

/* Direction enum */
#define SDP_DIR_UNSPECIFIED       0u
#define SDP_DIR_SENDRECV          1u
#define SDP_DIR_SENDONLY          2u
#define SDP_DIR_RECVONLY          3u
#define SDP_DIR_INACTIVE          4u

/* DTLS setup role enum (RFC 4145 / RFC 8122) */
#define SDP_SETUP_NONE            0u
#define SDP_SETUP_ACTIVE          1u
#define SDP_SETUP_PASSIVE         2u
#define SDP_SETUP_ACTPASS         3u
#define SDP_SETUP_HOLDCONN        4u

/* ICE candidate type enum (RFC 8839 / RFC 8445) */
#define SDP_CAND_TYPE_UNKNOWN     0u
#define SDP_CAND_TYPE_HOST        1u
#define SDP_CAND_TYPE_SRFLX       2u
#define SDP_CAND_TYPE_PRFLX       3u
#define SDP_CAND_TYPE_RELAY       4u

/* ---- Data structures (all instantiated statically) ---- */

typedef struct {
    uint8_t data[SDP_TOK_SHORT];
    uint32_t len;
} SdpStr32;

typedef struct {
    uint8_t data[SDP_TOK_MED];
    uint32_t len;
} SdpStr64;

typedef struct {
    uint8_t data[SDP_TOK_ADDR];
    uint32_t len;
} SdpStr128;

typedef struct {
    uint8_t data[SDP_TOK_LONG];
    uint32_t len;
} SdpStr256;

typedef struct {
    SdpStr32 start;
    SdpStr32 stop;
} SdpTiming;

typedef struct {
    uint32_t present;
    SdpStr32 nettype;
    SdpStr32 addrtype;
    SdpStr128 addr;
} SdpConnection;

typedef struct {
    uint32_t present;
    SdpStr32 hash_func;
    SdpStr256 hex;
    uint8_t digest[SDP_FP_MAX_BYTES];
    uint32_t digest_len;
} SdpFingerprint;

typedef struct {
    uint32_t pt;
    SdpStr64 encoding;
    uint32_t clock_rate;
    uint32_t channels;
} SdpRtpmap;

typedef struct {
    uint32_t pt;
    SdpStr256 params;
} SdpFmtp;

typedef struct {
    uint32_t valid;
    SdpStr64 foundation;
    uint32_t component;
    SdpStr32 transport;
    uint32_t priority;
    SdpStr128 addr;
    uint32_t port;
    uint32_t type;
    uint32_t has_raddr;
    SdpStr128 raddr;
    uint32_t has_rport;
    uint32_t rport;
    uint32_t ext_count;
} SdpCandidate;

typedef struct {
    SdpStr32 media;
    uint32_t port;
    uint32_t num_ports;
    SdpStr64 proto;
    SdpStr128 fmts;
    SdpConnection conn;
    SdpStr64 mid;
    uint32_t direction;
    SdpStr64 ice_ufrag;
    SdpStr256 ice_pwd;
    SdpFingerprint fp;
    uint32_t setup;
    SdpRtpmap rtpmaps[SDP_MAX_RTPMAPS];
    uint32_t rtpmap_count;
    SdpFmtp fmtps[SDP_MAX_FMTPS];
    uint32_t fmtp_count;
    SdpCandidate cands[SDP_MAX_CANDIDATES];
    uint32_t cand_count;
    SdpStr256 attrs[SDP_MAX_ATTRS];
    uint32_t attr_count;
} SdpMedia;

typedef struct {
    uint32_t valid;
    uint32_t version;
    uint32_t has_version;
    uint32_t has_origin;
    uint32_t has_session_name;
    SdpStr64 orig_username;
    SdpStr64 orig_sess_id;
    SdpStr64 orig_sess_ver;
    SdpStr32 orig_nettype;
    SdpStr32 orig_addrtype;
    SdpStr128 orig_addr;
    SdpStr256 session_name;
    SdpConnection conn;
    SdpTiming timings[SDP_MAX_TIMINGS];
    uint32_t timing_count;
    uint32_t direction;
    SdpStr64 ice_ufrag;
    SdpStr256 ice_pwd;
    SdpFingerprint fp;
    uint32_t setup;
    SdpStr256 attrs[SDP_MAX_ATTRS];
    uint32_t attr_count;
    SdpMedia media[SDP_MAX_MEDIA];
    uint32_t media_count;
    uint32_t last_error_line;
} SdpSession;

/* Static storage to stay well within the 64 KiB wasm32 stack limit. */
static uint8_t g_sdp_scratch[SDP_SCRATCH_CAP];
static SdpSession g_sdp_session;
static SdpCandidate g_sdp_cand;
static uint8_t g_sdp_build_buf[SDP_BUILD_CAP];
static uint32_t g_sdp_build_len;
static int32_t g_sdp_build_err;

/* ---- Freestanding byte/string helpers (avoid libc/memcpy/memset imports) ---- */

static void sdp_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    volatile uint8_t *vd = (volatile uint8_t *)dst;
    for (i = 0u; i < n; i++) {
        vd[i] = 0u;
    }
}

static void sdp_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    volatile uint8_t *vd = (volatile uint8_t *)dst;
    for (i = 0u; i < n; i++) {
        vd[i] = src[i];
    }
}

static uint32_t sdp_write_out(uint8_t *out, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n;
    if (out == NULL || cap == 0u) {
        return len;
    }
    n = (len < cap) ? len : cap;
    for (i = 0u; i < n; i++) {
        out[i] = src[i];
    }
    if (n < cap) {
        out[n] = 0u;
    }
    return len;
}

static int32_t sdp_set_str(uint8_t *dst, uint32_t *out_len, uint32_t cap,
                           const uint8_t *src, uint32_t len) {
    if (len >= cap) {
        return SDP_ERR_OVERFLOW;
    }
    sdp_copy(dst, src, len);
    dst[len] = 0u;
    *out_len = len;
    return SDP_OK;
}

static uint8_t sdp_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static int sdp_eq_lit(const uint8_t *s, uint32_t len, const uint8_t *lit) {
    uint32_t i = 0u;
    while (lit[i] != 0u) {
        if (i >= len || s[i] != lit[i]) {
            return 0;
        }
        i++;
    }
    return (i == len) ? 1 : 0;
}

static int sdp_eq_lit_ci(const uint8_t *s, uint32_t len, const uint8_t *lit) {
    uint32_t i = 0u;
    while (lit[i] != 0u) {
        if (i >= len || sdp_lower(s[i]) != sdp_lower(lit[i])) {
            return 0;
        }
        i++;
    }
    return (i == len) ? 1 : 0;
}

static int sdp_starts_with(const uint8_t *s, uint32_t len, const uint8_t *prefix,
                           uint32_t *plen_out) {
    uint32_t i = 0u;
    while (prefix[i] != 0u) {
        if (i >= len || s[i] != prefix[i]) {
            return 0;
        }
        i++;
    }
    if (plen_out != NULL) {
        *plen_out = i;
    }
    return 1;
}

static int sdp_starts_with_ci(const uint8_t *s, uint32_t len, const uint8_t *prefix,
                              uint32_t *plen_out) {
    uint32_t i = 0u;
    while (prefix[i] != 0u) {
        if (i >= len || sdp_lower(s[i]) != sdp_lower(prefix[i])) {
            return 0;
        }
        i++;
    }
    if (plen_out != NULL) {
        *plen_out = i;
    }
    return 1;
}

static int sdp_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1 : 0;
}

static int sdp_is_alpha(uint8_t c) {
    return ((c >= (uint8_t)'a' && c <= (uint8_t)'z') ||
            (c >= (uint8_t)'A' && c <= (uint8_t)'Z')) ? 1 : 0;
}

static int sdp_is_ice_char(uint8_t c) {
    if (sdp_is_alpha(c) || sdp_is_digit(c) || c == (uint8_t)'+' || c == (uint8_t)'/') {
        return 1;
    }
    return 0;
}

static int sdp_hex_val(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return (int)(c - (uint8_t)'0');
    }
    if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
        return (int)(c - (uint8_t)'a' + 10u);
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
        return (int)(c - (uint8_t)'A' + 10u);
    }
    return -1;
}

static int sdp_parse_u32(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0;
    }
    for (i = 0u; i < len; i++) {
        uint32_t d;
        if (!sdp_is_digit(s[i])) {
            return 0;
        }
        d = (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0;
        }
        val = val * 10u + d;
    }
    *out = val;
    return 1;
}

static int sdp_all_digits(const uint8_t *s, uint32_t len) {
    uint32_t i;
    if (len == 0u) {
        return 0;
    }
    for (i = 0u; i < len; i++) {
        if (!sdp_is_digit(s[i])) {
            return 0;
        }
    }
    return 1;
}

static int sdp_next_tok(const uint8_t *s, uint32_t len, uint32_t *pos,
                        const uint8_t **tok, uint32_t *tlen) {
    uint32_t p = *pos;
    uint32_t start;
    while (p < len && s[p] == (uint8_t)' ') {
        p++;
    }
    if (p >= len) {
        *pos = p;
        return 0;
    }
    start = p;
    while (p < len && s[p] != (uint8_t)' ') {
        p++;
    }
    *tok = s + start;
    *tlen = p - start;
    *pos = p;
    return 1;
}

static uint32_t sdp_find_char(const uint8_t *s, uint32_t len, uint8_t ch) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (s[i] == ch) {
            return i;
        }
    }
    return len;
}

/* ---- Shared field parsers ---- */

static int32_t sdp_parse_connection_val(const uint8_t *s, uint32_t len, SdpConnection *c) {
    uint32_t pos = 0u;
    const uint8_t *t1, *t2, *t3, *extra;
    uint32_t l1, l2, l3, el;
    int32_t rc;

    if (!sdp_next_tok(s, len, &pos, &t1, &l1) ||
        !sdp_next_tok(s, len, &pos, &t2, &l2) ||
        !sdp_next_tok(s, len, &pos, &t3, &l3)) {
        return SDP_ERR_CONNECTION;
    }
    if (sdp_next_tok(s, len, &pos, &extra, &el)) {
        return SDP_ERR_CONNECTION;
    }
    if (l1 == 0u || l2 == 0u || l3 == 0u) {
        return SDP_ERR_CONNECTION;
    }
    rc = sdp_set_str(c->nettype.data, &c->nettype.len, SDP_TOK_SHORT, t1, l1);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(c->addrtype.data, &c->addrtype.len, SDP_TOK_SHORT, t2, l2);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(c->addr.data, &c->addr.len, SDP_TOK_ADDR, t3, l3);
    if (rc != SDP_OK) return rc;
    c->present = 1u;
    return SDP_OK;
}

static int32_t sdp_parse_ice_ufrag_val(const uint8_t *s, uint32_t len, SdpStr64 *out) {
    uint32_t i;
    if (len < 4u || len >= SDP_TOK_MED) {
        return SDP_ERR_ICE_UFRAG;
    }
    for (i = 0u; i < len; i++) {
        if (!sdp_is_ice_char(s[i])) {
            return SDP_ERR_ICE_UFRAG;
        }
    }
    return sdp_set_str(out->data, &out->len, SDP_TOK_MED, s, len);
}

static int32_t sdp_parse_ice_pwd_val(const uint8_t *s, uint32_t len, SdpStr256 *out) {
    uint32_t i;
    if (len < 22u || len >= SDP_TOK_LONG) {
        return SDP_ERR_ICE_PWD;
    }
    for (i = 0u; i < len; i++) {
        if (!sdp_is_ice_char(s[i])) {
            return SDP_ERR_ICE_PWD;
        }
    }
    return sdp_set_str(out->data, &out->len, SDP_TOK_LONG, s, len);
}

static int32_t sdp_parse_fingerprint_val(const uint8_t *s, uint32_t len, SdpFingerprint *fp) {
    uint32_t pos = 0u;
    const uint8_t *hfunc, *hex, *extra;
    uint32_t hlen, xlen, el;
    uint32_t i = 0u;
    uint32_t dlen = 0u;
    int32_t rc;

    if (!sdp_next_tok(s, len, &pos, &hfunc, &hlen) ||
        !sdp_next_tok(s, len, &pos, &hex, &xlen)) {
        return SDP_ERR_FINGERPRINT;
    }
    if (sdp_next_tok(s, len, &pos, &extra, &el)) {
        return SDP_ERR_FINGERPRINT;
    }
    if (hlen == 0u || xlen < 2u) {
        return SDP_ERR_FINGERPRINT;
    }
    /* Parse colon-separated hex byte pairs: AA:BB:CC... */
    while (i < xlen) {
        int hi, lo;
        if (i + 1u >= xlen) {
            return SDP_ERR_FINGERPRINT;
        }
        hi = sdp_hex_val(hex[i]);
        lo = sdp_hex_val(hex[i + 1u]);
        if (hi < 0 || lo < 0) {
            return SDP_ERR_FINGERPRINT;
        }
        if (dlen >= SDP_FP_MAX_BYTES) {
            return SDP_ERR_OVERFLOW;
        }
        fp->digest[dlen++] = (uint8_t)((hi << 4) | lo);
        i += 2u;
        if (i < xlen) {
            if (hex[i] != (uint8_t)':') {
                return SDP_ERR_FINGERPRINT;
            }
            i++;
            if (i == xlen) {
                return SDP_ERR_FINGERPRINT;
            }
        }
    }
    if (dlen == 0u) {
        return SDP_ERR_FINGERPRINT;
    }
    rc = sdp_set_str(fp->hash_func.data, &fp->hash_func.len, SDP_TOK_SHORT, hfunc, hlen);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(fp->hex.data, &fp->hex.len, SDP_TOK_LONG, hex, xlen);
    if (rc != SDP_OK) return rc;
    fp->digest_len = dlen;
    fp->present = 1u;
    return SDP_OK;
}

static uint32_t sdp_parse_setup_val(const uint8_t *s, uint32_t len) {
    if (sdp_eq_lit(s, len, (const uint8_t *)"active")) {
        return SDP_SETUP_ACTIVE;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"passive")) {
        return SDP_SETUP_PASSIVE;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"actpass")) {
        return SDP_SETUP_ACTPASS;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"holdconn")) {
        return SDP_SETUP_HOLDCONN;
    }
    return SDP_SETUP_NONE;
}

static uint32_t sdp_parse_direction_val(const uint8_t *s, uint32_t len) {
    if (sdp_eq_lit(s, len, (const uint8_t *)"sendrecv")) {
        return SDP_DIR_SENDRECV;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"sendonly")) {
        return SDP_DIR_SENDONLY;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"recvonly")) {
        return SDP_DIR_RECVONLY;
    }
    if (sdp_eq_lit(s, len, (const uint8_t *)"inactive")) {
        return SDP_DIR_INACTIVE;
    }
    return SDP_DIR_UNSPECIFIED;
}

static int32_t sdp_parse_rtpmap_val(const uint8_t *s, uint32_t len, SdpRtpmap *rm) {
    uint32_t pos = 0u;
    const uint8_t *pt_tok, *enc_tok, *extra;
    uint32_t pt_len, enc_len, extra_len;
    uint32_t pt, clock_rate, channels = 0u;
    uint32_t sl1, sl2;

    if (!sdp_next_tok(s, len, &pos, &pt_tok, &pt_len) ||
        !sdp_next_tok(s, len, &pos, &enc_tok, &enc_len)) {
        return SDP_ERR_RTPMAP;
    }
    if (sdp_next_tok(s, len, &pos, &extra, &extra_len)) {
        return SDP_ERR_RTPMAP;
    }
    if (!sdp_parse_u32(pt_tok, pt_len, &pt) || pt > 127u) {
        return SDP_ERR_RTPMAP;
    }
    sl1 = sdp_find_char(enc_tok, enc_len, (uint8_t)'/');
    if (sl1 == 0u || sl1 >= enc_len) {
        return SDP_ERR_RTPMAP;
    }
    sl2 = sl1 + 1u + sdp_find_char(enc_tok + sl1 + 1u, enc_len - sl1 - 1u, (uint8_t)'/');
    if (!sdp_parse_u32(enc_tok + sl1 + 1u, sl2 - sl1 - 1u, &clock_rate) || clock_rate == 0u) {
        return SDP_ERR_RTPMAP;
    }
    if (sl2 < enc_len) {
        const uint8_t *ch_tok = enc_tok + sl2 + 1u;
        uint32_t ch_len = enc_len - sl2 - 1u;
        if (!sdp_parse_u32(ch_tok, ch_len, &channels) || channels == 0u) {
            return SDP_ERR_RTPMAP;
        }
    }
    rm->pt = pt;
    rm->clock_rate = clock_rate;
    rm->channels = channels;
    return sdp_set_str(rm->encoding.data, &rm->encoding.len, SDP_TOK_MED, enc_tok, sl1);
}

static int32_t sdp_parse_fmtp_val(const uint8_t *s, uint32_t len, SdpFmtp *fm) {
    uint32_t pos = 0u;
    const uint8_t *pt_tok;
    uint32_t pt_len, pt;

    if (!sdp_next_tok(s, len, &pos, &pt_tok, &pt_len)) {
        return SDP_ERR_FMTP;
    }
    if (!sdp_parse_u32(pt_tok, pt_len, &pt) || pt > 127u) {
        return SDP_ERR_FMTP;
    }
    while (pos < len && s[pos] == (uint8_t)' ') {
        pos++;
    }
    if (pos >= len) {
        return SDP_ERR_FMTP;
    }
    fm->pt = pt;
    return sdp_set_str(fm->params.data, &fm->params.len, SDP_TOK_LONG, s + pos, len - pos);
}

static int32_t sdp_parse_candidate_internal(const uint8_t *buf, uint32_t len, SdpCandidate *out) {
    uint32_t p = 0u;
    uint32_t plen = 0u;
    const uint8_t *tok;
    uint32_t tlen;
    uint32_t i;
    uint32_t comp, prio, port;
    int32_t rc;

    sdp_zero((uint8_t *)out, (uint32_t)sizeof(SdpCandidate));

    if (sdp_starts_with_ci(buf, len, (const uint8_t *)"a=candidate:", &plen)) {
        buf += plen;
        len -= plen;
    } else if (sdp_starts_with_ci(buf, len, (const uint8_t *)"candidate:", &plen)) {
        buf += plen;
        len -= plen;
    }

    /* 1. foundation (1..32 ice-char) */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen)) {
        return SDP_ERR_CANDIDATE;
    }
    if (tlen == 0u || tlen > 32u) {
        return SDP_ERR_CANDIDATE;
    }
    for (i = 0u; i < tlen; i++) {
        if (!sdp_is_ice_char(tok[i])) {
            return SDP_ERR_CANDIDATE;
        }
    }
    rc = sdp_set_str(out->foundation.data, &out->foundation.len, SDP_TOK_MED, tok, tlen);
    if (rc != SDP_OK) return rc;

    /* 2. component-id (1..256) */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) ||
        !sdp_parse_u32(tok, tlen, &comp) || comp < 1u || comp > 256u) {
        return SDP_ERR_CANDIDATE;
    }
    out->component = comp;

    /* 3. transport (e.g. UDP/TCP) */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) || tlen == 0u) {
        return SDP_ERR_CANDIDATE;
    }
    rc = sdp_set_str(out->transport.data, &out->transport.len, SDP_TOK_SHORT, tok, tlen);
    if (rc != SDP_OK) return rc;

    /* 4. priority (uint32) */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) || !sdp_parse_u32(tok, tlen, &prio)) {
        return SDP_ERR_CANDIDATE;
    }
    out->priority = prio;

    /* 5. connection-address */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) || tlen == 0u) {
        return SDP_ERR_CANDIDATE;
    }
    rc = sdp_set_str(out->addr.data, &out->addr.len, SDP_TOK_ADDR, tok, tlen);
    if (rc != SDP_OK) return rc;

    /* 6. port (0..65535) */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) ||
        !sdp_parse_u32(tok, tlen, &port) || port > 65535u) {
        return SDP_ERR_CANDIDATE;
    }
    out->port = port;

    /* 7. literal "typ" */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen) ||
        !sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"typ")) {
        return SDP_ERR_CANDIDATE;
    }

    /* 8. candidate type */
    if (!sdp_next_tok(buf, len, &p, &tok, &tlen)) {
        return SDP_ERR_CANDIDATE;
    }
    if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"host")) {
        out->type = SDP_CAND_TYPE_HOST;
    } else if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"srflx")) {
        out->type = SDP_CAND_TYPE_SRFLX;
    } else if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"prflx")) {
        out->type = SDP_CAND_TYPE_PRFLX;
    } else if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"relay")) {
        out->type = SDP_CAND_TYPE_RELAY;
    } else {
        return SDP_ERR_CANDIDATE;
    }

    /* Optional key-value pairs: raddr, rport, and extensions */
    while (sdp_next_tok(buf, len, &p, &tok, &tlen)) {
        const uint8_t *val;
        uint32_t vlen;
        if (!sdp_next_tok(buf, len, &p, &val, &vlen)) {
            return SDP_ERR_CANDIDATE;
        }
        if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"raddr")) {
            rc = sdp_set_str(out->raddr.data, &out->raddr.len, SDP_TOK_ADDR, val, vlen);
            if (rc != SDP_OK) return rc;
            out->has_raddr = 1u;
        } else if (sdp_eq_lit_ci(tok, tlen, (const uint8_t *)"rport")) {
            uint32_t rp;
            if (!sdp_parse_u32(val, vlen, &rp) || rp > 65535u) {
                return SDP_ERR_CANDIDATE;
            }
            out->rport = rp;
            out->has_rport = 1u;
        } else {
            out->ext_count++;
        }
    }

    out->valid = 1u;
    return SDP_OK;
}

static int32_t sdp_parse_origin_val(const uint8_t *s, uint32_t len, SdpSession *sess) {
    uint32_t pos = 0u;
    const uint8_t *u, *sid, *sver, *nt, *at, *addr, *extra;
    uint32_t ul, sidl, sverl, ntl, atl, addrl, el;
    int32_t rc;

    if (!sdp_next_tok(s, len, &pos, &u, &ul) ||
        !sdp_next_tok(s, len, &pos, &sid, &sidl) ||
        !sdp_next_tok(s, len, &pos, &sver, &sverl) ||
        !sdp_next_tok(s, len, &pos, &nt, &ntl) ||
        !sdp_next_tok(s, len, &pos, &at, &atl) ||
        !sdp_next_tok(s, len, &pos, &addr, &addrl)) {
        return SDP_ERR_ORIGIN;
    }
    if (sdp_next_tok(s, len, &pos, &extra, &el)) {
        return SDP_ERR_ORIGIN;
    }
    if (!sdp_all_digits(sid, sidl) || !sdp_all_digits(sver, sverl)) {
        return SDP_ERR_ORIGIN;
    }
    rc = sdp_set_str(sess->orig_username.data, &sess->orig_username.len, SDP_TOK_MED, u, ul);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(sess->orig_sess_id.data, &sess->orig_sess_id.len, SDP_TOK_MED, sid, sidl);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(sess->orig_sess_ver.data, &sess->orig_sess_ver.len, SDP_TOK_MED, sver, sverl);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(sess->orig_nettype.data, &sess->orig_nettype.len, SDP_TOK_SHORT, nt, ntl);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(sess->orig_addrtype.data, &sess->orig_addrtype.len, SDP_TOK_SHORT, at, atl);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(sess->orig_addr.data, &sess->orig_addr.len, SDP_TOK_ADDR, addr, addrl);
    if (rc != SDP_OK) return rc;
    sess->has_origin = 1u;
    return SDP_OK;
}

static int32_t sdp_parse_timing_val(const uint8_t *s, uint32_t len, SdpSession *sess) {
    uint32_t pos = 0u;
    const uint8_t *st, *sp, *extra;
    uint32_t stl, spl, el;
    SdpTiming *tm;
    int32_t rc;

    if (sess->timing_count >= SDP_MAX_TIMINGS) {
        return SDP_ERR_OVERFLOW;
    }
    if (!sdp_next_tok(s, len, &pos, &st, &stl) ||
        !sdp_next_tok(s, len, &pos, &sp, &spl)) {
        return SDP_ERR_TIMING;
    }
    if (sdp_next_tok(s, len, &pos, &extra, &el)) {
        return SDP_ERR_TIMING;
    }
    if (!sdp_all_digits(st, stl) || !sdp_all_digits(sp, spl)) {
        return SDP_ERR_TIMING;
    }
    tm = &sess->timings[sess->timing_count];
    rc = sdp_set_str(tm->start.data, &tm->start.len, SDP_TOK_SHORT, st, stl);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(tm->stop.data, &tm->stop.len, SDP_TOK_SHORT, sp, spl);
    if (rc != SDP_OK) return rc;
    sess->timing_count++;
    return SDP_OK;
}

static int32_t sdp_parse_media_val(const uint8_t *s, uint32_t len, SdpSession *sess) {
    uint32_t pos = 0u;
    const uint8_t *m_tok, *p_tok, *pr_tok;
    uint32_t m_len, p_len, pr_len;
    uint32_t sl;
    uint32_t port, num_ports = 1u;
    SdpMedia *m;
    int32_t rc;

    if (sess->media_count >= SDP_MAX_MEDIA) {
        return SDP_ERR_OVERFLOW;
    }
    if (!sdp_next_tok(s, len, &pos, &m_tok, &m_len) ||
        !sdp_next_tok(s, len, &pos, &p_tok, &p_len) ||
        !sdp_next_tok(s, len, &pos, &pr_tok, &pr_len)) {
        return SDP_ERR_MEDIA;
    }
    sl = sdp_find_char(p_tok, p_len, (uint8_t)'/');
    if (!sdp_parse_u32(p_tok, sl, &port) || port > 65535u) {
        return SDP_ERR_MEDIA;
    }
    if (sl < p_len) {
        if (!sdp_parse_u32(p_tok + sl + 1u, p_len - sl - 1u, &num_ports) || num_ports == 0u) {
            return SDP_ERR_MEDIA;
        }
    }
    while (pos < len && s[pos] == (uint8_t)' ') {
        pos++;
    }
    if (pos >= len) {
        return SDP_ERR_MEDIA;
    }
    m = &sess->media[sess->media_count];
    sdp_zero((uint8_t *)m, (uint32_t)sizeof(SdpMedia));
    rc = sdp_set_str(m->media.data, &m->media.len, SDP_TOK_SHORT, m_tok, m_len);
    if (rc != SDP_OK) return rc;
    m->port = port;
    m->num_ports = num_ports;
    rc = sdp_set_str(m->proto.data, &m->proto.len, SDP_TOK_MED, pr_tok, pr_len);
    if (rc != SDP_OK) return rc;
    rc = sdp_set_str(m->fmts.data, &m->fmts.len, SDP_TOK_FMTS, s + pos, len - pos);
    if (rc != SDP_OK) return rc;
    sess->media_count++;
    return SDP_OK;
}

static int32_t sdp_parse_attr_val(const uint8_t *s, uint32_t len, SdpSession *sess, SdpMedia *cur_media) {
    uint32_t plen = 0u;
    int32_t rc;
    uint32_t dir;

    if (len == 0u) {
        return SDP_ERR_LINE_FORMAT;
    }

    /* Store raw attribute if space remains */
    if (cur_media != NULL) {
        if (cur_media->attr_count < SDP_MAX_ATTRS) {
            SdpStr256 *a = &cur_media->attrs[cur_media->attr_count];
            if (len < SDP_TOK_LONG) {
                sdp_set_str(a->data, &a->len, SDP_TOK_LONG, s, len);
                cur_media->attr_count++;
            }
        }
    } else {
        if (sess->attr_count < SDP_MAX_ATTRS) {
            SdpStr256 *a = &sess->attrs[sess->attr_count];
            if (len < SDP_TOK_LONG) {
                sdp_set_str(a->data, &a->len, SDP_TOK_LONG, s, len);
                sess->attr_count++;
            }
        }
    }

    dir = sdp_parse_direction_val(s, len);
    if (dir != SDP_DIR_UNSPECIFIED) {
        if (cur_media != NULL) {
            cur_media->direction = dir;
        } else {
            sess->direction = dir;
        }
        return SDP_OK;
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"rtpmap:", &plen)) {
        if (cur_media == NULL) {
            return SDP_ERR_RTPMAP;
        }
        if (cur_media->rtpmap_count >= SDP_MAX_RTPMAPS) {
            return SDP_ERR_OVERFLOW;
        }
        rc = sdp_parse_rtpmap_val(s + plen, len - plen,
                                  &cur_media->rtpmaps[cur_media->rtpmap_count]);
        if (rc != SDP_OK) return rc;
        cur_media->rtpmap_count++;
        return SDP_OK;
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"fmtp:", &plen)) {
        if (cur_media == NULL) {
            return SDP_ERR_FMTP;
        }
        if (cur_media->fmtp_count >= SDP_MAX_FMTPS) {
            return SDP_ERR_OVERFLOW;
        }
        rc = sdp_parse_fmtp_val(s + plen, len - plen,
                                &cur_media->fmtps[cur_media->fmtp_count]);
        if (rc != SDP_OK) return rc;
        cur_media->fmtp_count++;
        return SDP_OK;
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"ice-ufrag:", &plen)) {
        SdpStr64 *dst = (cur_media != NULL) ? &cur_media->ice_ufrag : &sess->ice_ufrag;
        return sdp_parse_ice_ufrag_val(s + plen, len - plen, dst);
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"ice-pwd:", &plen)) {
        SdpStr256 *dst = (cur_media != NULL) ? &cur_media->ice_pwd : &sess->ice_pwd;
        return sdp_parse_ice_pwd_val(s + plen, len - plen, dst);
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"fingerprint:", &plen)) {
        SdpFingerprint *dst = (cur_media != NULL) ? &cur_media->fp : &sess->fp;
        return sdp_parse_fingerprint_val(s + plen, len - plen, dst);
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"setup:", &plen)) {
        uint32_t role = sdp_parse_setup_val(s + plen, len - plen);
        if (role == SDP_SETUP_NONE) {
            return SDP_ERR_SETUP;
        }
        if (cur_media != NULL) {
            cur_media->setup = role;
        } else {
            sess->setup = role;
        }
        return SDP_OK;
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"mid:", &plen)) {
        if (cur_media == NULL) {
            return SDP_ERR_MID;
        }
        if (len <= plen) {
            return SDP_ERR_MID;
        }
        return sdp_set_str(cur_media->mid.data, &cur_media->mid.len,
                           SDP_TOK_MED, s + plen, len - plen);
    }

    if (sdp_starts_with(s, len, (const uint8_t *)"candidate:", &plen)) {
        if (cur_media == NULL) {
            return SDP_ERR_CANDIDATE;
        }
        if (cur_media->cand_count >= SDP_MAX_CANDIDATES) {
            return SDP_ERR_OVERFLOW;
        }
        rc = sdp_parse_candidate_internal(s + plen, len - plen,
                                          &cur_media->cands[cur_media->cand_count]);
        if (rc != SDP_OK) return rc;
        cur_media->cand_count++;
        return SDP_OK;
    }

    return SDP_OK;
}

/* ---- Builder internal helpers ---- */

static void sdp_b_append_bytes(const uint8_t *s, uint32_t len) {
    if (g_sdp_build_err != SDP_OK) {
        return;
    }
    if (g_sdp_build_len + len > SDP_BUILD_CAP) {
        g_sdp_build_err = SDP_ERR_OVERFLOW;
        return;
    }
    sdp_copy(g_sdp_build_buf + g_sdp_build_len, s, len);
    g_sdp_build_len += len;
}

static void sdp_b_append_cstr(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    sdp_b_append_bytes(s, n);
}

static void sdp_b_append_u32(uint32_t val) {
    uint8_t tmp[12];
    uint32_t i = 0u;
    if (val == 0u) {
        tmp[0] = (uint8_t)'0';
        sdp_b_append_bytes(tmp, 1u);
        return;
    }
    while (val > 0u) {
        tmp[i++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (i > 0u) {
        i--;
        sdp_b_append_bytes(tmp + i, 1u);
    }
}

static void sdp_b_append_crlf(void) {
    static const uint8_t crlf[2] = { '\r', '\n' };
    sdp_b_append_bytes(crlf, 2u);
}

/* ---- Exported API: Metadata and scratch ---- */

WASM_EXPORT uint32_t sdp_abi_version(void) {
    return SDP_ABI_VERSION;
}

WASM_EXPORT uint8_t *sdp_scratch_ptr(void) {
    return g_sdp_scratch;
}

WASM_EXPORT uint32_t sdp_scratch_cap(void) {
    return SDP_SCRATCH_CAP;
}

WASM_EXPORT void sdp_reset(void) {
    sdp_zero((uint8_t *)&g_sdp_session, (uint32_t)sizeof(SdpSession));
    sdp_zero((uint8_t *)&g_sdp_cand, (uint32_t)sizeof(SdpCandidate));
}

/* ---- Exported API: RFC 8866 / RFC 4566 SDP Parser & Validator ---- */

WASM_EXPORT int32_t sdp_parse(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t line_no = 0u;
    int32_t rc = SDP_OK;
    SdpMedia *cur_media = NULL;

    sdp_zero((uint8_t *)&g_sdp_session, (uint32_t)sizeof(SdpSession));

    if (buf == NULL) {
        return SDP_ERR_NULL;
    }
    if (len == 0u) {
        return SDP_ERR_EMPTY;
    }

    while (pos < len) {
        uint32_t line_start = pos;
        uint32_t line_end;
        uint32_t line_len;
        uint8_t type_ch;
        const uint8_t *val;
        uint32_t vlen;

        while (pos < len && buf[pos] != (uint8_t)'\n' && buf[pos] != (uint8_t)'\r') {
            pos++;
        }
        line_end = pos;
        line_len = line_end - line_start;

        /* Consume line terminator (\r\n or \n) */
        if (pos < len && buf[pos] == (uint8_t)'\r') {
            pos++;
            if (pos < len && buf[pos] == (uint8_t)'\n') {
                pos++;
            } else {
                g_sdp_session.last_error_line = line_no + 1u;
                return SDP_ERR_LINE_FORMAT;
            }
        } else if (pos < len && buf[pos] == (uint8_t)'\n') {
            pos++;
        }

        /* Allow a trailing blank line only at EOF */
        if (line_len == 0u) {
            if (pos >= len) {
                break;
            }
            g_sdp_session.last_error_line = line_no + 1u;
            return SDP_ERR_LINE_FORMAT;
        }

        line_no++;
        g_sdp_session.last_error_line = line_no;

        if (line_len < 2u || buf[line_start + 1u] != (uint8_t)'=') {
            return SDP_ERR_LINE_FORMAT;
        }
        type_ch = buf[line_start];
        if (!(type_ch >= (uint8_t)'a' && type_ch <= (uint8_t)'z')) {
            return SDP_ERR_LINE_FORMAT;
        }
        val = buf + line_start + 2u;
        vlen = line_len - 2u;

        /* First line must be v=0 */
        if (line_no == 1u) {
            uint32_t ver = 0u;
            if (type_ch != (uint8_t)'v' || !sdp_parse_u32(val, vlen, &ver) || ver != 0u) {
                return SDP_ERR_VERSION;
            }
            g_sdp_session.version = 0u;
            g_sdp_session.has_version = 1u;
            continue;
        }

        switch (type_ch) {
            case (uint8_t)'v':
                return SDP_ERR_ORDER;
            case (uint8_t)'o':
                if (cur_media != NULL || g_sdp_session.has_origin != 0u) {
                    return SDP_ERR_ORDER;
                }
                rc = sdp_parse_origin_val(val, vlen, &g_sdp_session);
                if (rc != SDP_OK) return rc;
                break;
            case (uint8_t)'s':
                if (cur_media != NULL || g_sdp_session.has_session_name != 0u) {
                    return SDP_ERR_ORDER;
                }
                if (vlen == 0u) {
                    return SDP_ERR_SESSION_NAME;
                }
                rc = sdp_set_str(g_sdp_session.session_name.data,
                                 &g_sdp_session.session_name.len,
                                 SDP_TOK_LONG, val, vlen);
                if (rc != SDP_OK) return rc;
                g_sdp_session.has_session_name = 1u;
                break;
            case (uint8_t)'c':
                rc = sdp_parse_connection_val(val, vlen,
                    (cur_media != NULL) ? &cur_media->conn : &g_sdp_session.conn);
                if (rc != SDP_OK) return rc;
                break;
            case (uint8_t)'t':
                if (cur_media != NULL) {
                    return SDP_ERR_ORDER;
                }
                rc = sdp_parse_timing_val(val, vlen, &g_sdp_session);
                if (rc != SDP_OK) return rc;
                break;
            case (uint8_t)'m':
                rc = sdp_parse_media_val(val, vlen, &g_sdp_session);
                if (rc != SDP_OK) return rc;
                cur_media = &g_sdp_session.media[g_sdp_session.media_count - 1u];
                break;
            case (uint8_t)'a':
                rc = sdp_parse_attr_val(val, vlen, &g_sdp_session, cur_media);
                if (rc != SDP_OK) return rc;
                break;
            case (uint8_t)'i':
            case (uint8_t)'u':
            case (uint8_t)'e':
            case (uint8_t)'p':
            case (uint8_t)'b':
            case (uint8_t)'z':
            case (uint8_t)'r':
            case (uint8_t)'k':
                /* Valid RFC 8866 lines accepted by parser */
                break;
            default:
                return SDP_ERR_LINE_FORMAT;
        }
    }

    /* Validate required session-level fields */
    if (!g_sdp_session.has_version || !g_sdp_session.has_origin ||
        !g_sdp_session.has_session_name || g_sdp_session.timing_count == 0u) {
        return SDP_ERR_MISSING_REQ;
    }

    g_sdp_session.last_error_line = 0u;
    g_sdp_session.valid = 1u;
    return SDP_OK;
}

WASM_EXPORT uint32_t sdp_last_error_line(void) {
    return g_sdp_session.last_error_line;
}

WASM_EXPORT uint32_t sdp_is_valid(void) {
    return g_sdp_session.valid;
}

WASM_EXPORT uint32_t sdp_version(void) {
    return g_sdp_session.version;
}

WASM_EXPORT uint32_t sdp_get_origin_username(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_username.data,
                         g_sdp_session.orig_username.len);
}

WASM_EXPORT uint32_t sdp_get_origin_sess_id(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_sess_id.data,
                         g_sdp_session.orig_sess_id.len);
}

WASM_EXPORT uint32_t sdp_get_origin_sess_ver(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_sess_ver.data,
                         g_sdp_session.orig_sess_ver.len);
}

WASM_EXPORT uint32_t sdp_get_origin_nettype(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_nettype.data,
                         g_sdp_session.orig_nettype.len);
}

WASM_EXPORT uint32_t sdp_get_origin_addrtype(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_addrtype.data,
                         g_sdp_session.orig_addrtype.len);
}

WASM_EXPORT uint32_t sdp_get_origin_addr(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.orig_addr.data,
                         g_sdp_session.orig_addr.len);
}

WASM_EXPORT uint32_t sdp_get_session_name(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.session_name.data,
                         g_sdp_session.session_name.len);
}

WASM_EXPORT uint32_t sdp_has_session_conn(void) {
    return g_sdp_session.conn.present;
}

WASM_EXPORT uint32_t sdp_get_session_conn_nettype(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.conn.nettype.data,
                         g_sdp_session.conn.nettype.len);
}

WASM_EXPORT uint32_t sdp_get_session_conn_addrtype(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.conn.addrtype.data,
                         g_sdp_session.conn.addrtype.len);
}

WASM_EXPORT uint32_t sdp_get_session_conn_addr(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.conn.addr.data,
                         g_sdp_session.conn.addr.len);
}

WASM_EXPORT uint32_t sdp_timing_count(void) {
    return g_sdp_session.timing_count;
}

WASM_EXPORT uint32_t sdp_get_timing_start(uint32_t idx, uint8_t *out, uint32_t cap) {
    if (idx >= g_sdp_session.timing_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.timings[idx].start.data,
                         g_sdp_session.timings[idx].start.len);
}

WASM_EXPORT uint32_t sdp_get_timing_stop(uint32_t idx, uint8_t *out, uint32_t cap) {
    if (idx >= g_sdp_session.timing_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.timings[idx].stop.data,
                         g_sdp_session.timings[idx].stop.len);
}

WASM_EXPORT uint32_t sdp_get_session_direction(void) {
    return g_sdp_session.direction;
}

WASM_EXPORT uint32_t sdp_get_session_ice_ufrag(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.ice_ufrag.data,
                         g_sdp_session.ice_ufrag.len);
}

WASM_EXPORT uint32_t sdp_get_session_ice_pwd(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.ice_pwd.data,
                         g_sdp_session.ice_pwd.len);
}

WASM_EXPORT uint32_t sdp_get_session_fingerprint_hash(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.fp.hash_func.data,
                         g_sdp_session.fp.hash_func.len);
}

WASM_EXPORT uint32_t sdp_get_session_fingerprint_hex(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_session.fp.hex.data,
                         g_sdp_session.fp.hex.len);
}

WASM_EXPORT uint32_t sdp_get_session_fingerprint_bytes(uint8_t *out, uint32_t cap) {
    uint32_t i;
    uint32_t n = g_sdp_session.fp.digest_len;
    if (out != NULL && cap > 0u) {
        uint32_t m = (n < cap) ? n : cap;
        for (i = 0u; i < m; i++) {
            out[i] = g_sdp_session.fp.digest[i];
        }
    }
    return n;
}

WASM_EXPORT uint32_t sdp_get_session_setup(void) {
    return g_sdp_session.setup;
}

WASM_EXPORT uint32_t sdp_media_count(void) {
    return g_sdp_session.media_count;
}

WASM_EXPORT uint32_t sdp_get_media_name(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].media.data,
                         g_sdp_session.media[midx].media.len);
}

WASM_EXPORT uint32_t sdp_get_media_port(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[midx].port;
}

WASM_EXPORT uint32_t sdp_get_media_num_ports(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[midx].num_ports;
}

WASM_EXPORT uint32_t sdp_get_media_proto(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].proto.data,
                         g_sdp_session.media[midx].proto.len);
}

WASM_EXPORT uint32_t sdp_get_media_fmts(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].fmts.data,
                         g_sdp_session.media[midx].fmts.len);
}

WASM_EXPORT uint32_t sdp_get_media_conn_addr(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].conn.addr.data,
                         g_sdp_session.media[midx].conn.addr.len);
}

WASM_EXPORT uint32_t sdp_get_media_conn_addrtype(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].conn.addrtype.data,
                         g_sdp_session.media[midx].conn.addrtype.len);
}

WASM_EXPORT uint32_t sdp_get_media_mid(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].mid.data,
                         g_sdp_session.media[midx].mid.len);
}

WASM_EXPORT uint32_t sdp_get_media_direction(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return SDP_DIR_UNSPECIFIED;
    return g_sdp_session.media[midx].direction;
}

WASM_EXPORT uint32_t sdp_get_media_ice_ufrag(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].ice_ufrag.data,
                         g_sdp_session.media[midx].ice_ufrag.len);
}

WASM_EXPORT uint32_t sdp_get_media_ice_pwd(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].ice_pwd.data,
                         g_sdp_session.media[midx].ice_pwd.len);
}

WASM_EXPORT uint32_t sdp_get_media_fingerprint_hash(uint32_t midx, uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].fp.hash_func.data,
                         g_sdp_session.media[midx].fp.hash_func.len);
}

WASM_EXPORT uint32_t sdp_get_media_fingerprint_bytes(uint32_t midx, uint8_t *out, uint32_t cap) {
    uint32_t i, n;
    if (midx >= g_sdp_session.media_count) return 0u;
    n = g_sdp_session.media[midx].fp.digest_len;
    if (out != NULL && cap > 0u) {
        uint32_t m = (n < cap) ? n : cap;
        for (i = 0u; i < m; i++) {
            out[i] = g_sdp_session.media[midx].fp.digest[i];
        }
    }
    return n;
}

WASM_EXPORT uint32_t sdp_get_media_setup(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return SDP_SETUP_NONE;
    return g_sdp_session.media[midx].setup;
}

WASM_EXPORT uint32_t sdp_media_rtpmap_count(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[midx].rtpmap_count;
}

WASM_EXPORT uint32_t sdp_get_rtpmap_pt(uint32_t midx, uint32_t ridx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (ridx >= g_sdp_session.media[midx].rtpmap_count) return 0u;
    return g_sdp_session.media[midx].rtpmaps[ridx].pt;
}

WASM_EXPORT uint32_t sdp_get_rtpmap_encoding(uint32_t midx, uint32_t ridx,
                                             uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (ridx >= g_sdp_session.media[midx].rtpmap_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].rtpmaps[ridx].encoding.data,
                         g_sdp_session.media[midx].rtpmaps[ridx].encoding.len);
}

WASM_EXPORT uint32_t sdp_get_rtpmap_clock(uint32_t midx, uint32_t ridx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (ridx >= g_sdp_session.media[midx].rtpmap_count) return 0u;
    return g_sdp_session.media[midx].rtpmaps[ridx].clock_rate;
}

WASM_EXPORT uint32_t sdp_get_rtpmap_channels(uint32_t midx, uint32_t ridx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (ridx >= g_sdp_session.media[midx].rtpmap_count) return 0u;
    return g_sdp_session.media[midx].rtpmaps[ridx].channels;
}

WASM_EXPORT uint32_t sdp_media_fmtp_count(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[midx].fmtp_count;
}

WASM_EXPORT uint32_t sdp_get_fmtp_pt(uint32_t midx, uint32_t fidx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (fidx >= g_sdp_session.media[midx].fmtp_count) return 0u;
    return g_sdp_session.media[midx].fmtps[fidx].pt;
}

WASM_EXPORT uint32_t sdp_get_fmtp_params(uint32_t midx, uint32_t fidx,
                                         uint8_t *out, uint32_t cap) {
    if (midx >= g_sdp_session.media_count) return 0u;
    if (fidx >= g_sdp_session.media[midx].fmtp_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[midx].fmtps[fidx].params.data,
                         g_sdp_session.media[midx].fmtps[fidx].params.len);
}

WASM_EXPORT uint32_t sdp_media_candidate_count(uint32_t midx) {
    if (midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[midx].cand_count;
}

WASM_EXPORT int32_t sdp_select_media_candidate(uint32_t midx, uint32_t cidx) {
    if (midx >= g_sdp_session.media_count) return SDP_ERR_NOT_FOUND;
    if (cidx >= g_sdp_session.media[midx].cand_count) return SDP_ERR_NOT_FOUND;
    sdp_copy((uint8_t *)&g_sdp_cand,
             (const uint8_t *)&g_sdp_session.media[midx].cands[cidx],
             (uint32_t)sizeof(SdpCandidate));
    return SDP_OK;
}

WASM_EXPORT uint32_t sdp_attr_count(int32_t midx) {
    if (midx < 0) return g_sdp_session.attr_count;
    if ((uint32_t)midx >= g_sdp_session.media_count) return 0u;
    return g_sdp_session.media[(uint32_t)midx].attr_count;
}

WASM_EXPORT uint32_t sdp_get_attr(int32_t midx, uint32_t aidx, uint8_t *out, uint32_t cap) {
    if (midx < 0) {
        if (aidx >= g_sdp_session.attr_count) return 0u;
        return sdp_write_out(out, cap, g_sdp_session.attrs[aidx].data,
                             g_sdp_session.attrs[aidx].len);
    }
    if ((uint32_t)midx >= g_sdp_session.media_count) return 0u;
    if (aidx >= g_sdp_session.media[(uint32_t)midx].attr_count) return 0u;
    return sdp_write_out(out, cap, g_sdp_session.media[(uint32_t)midx].attrs[aidx].data,
                         g_sdp_session.media[(uint32_t)midx].attrs[aidx].len);
}

/* ---- Exported API: RFC 8839 ICE Candidate Parser ---- */

WASM_EXPORT int32_t sdp_parse_ice_candidate(const uint8_t *buf, uint32_t len) {
    if (buf == NULL) return SDP_ERR_NULL;
    if (len == 0u) return SDP_ERR_EMPTY;
    return sdp_parse_candidate_internal(buf, len, &g_sdp_cand);
}

WASM_EXPORT uint32_t sdp_cand_is_valid(void) {
    return g_sdp_cand.valid;
}

WASM_EXPORT uint32_t sdp_cand_get_foundation(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_cand.foundation.data, g_sdp_cand.foundation.len);
}

WASM_EXPORT uint32_t sdp_cand_get_component(void) {
    return g_sdp_cand.component;
}

WASM_EXPORT uint32_t sdp_cand_get_transport(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_cand.transport.data, g_sdp_cand.transport.len);
}

WASM_EXPORT uint32_t sdp_cand_get_priority(void) {
    return g_sdp_cand.priority;
}

WASM_EXPORT uint32_t sdp_cand_get_addr(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_cand.addr.data, g_sdp_cand.addr.len);
}

WASM_EXPORT uint32_t sdp_cand_get_port(void) {
    return g_sdp_cand.port;
}

WASM_EXPORT uint32_t sdp_cand_get_type(void) {
    return g_sdp_cand.type;
}

WASM_EXPORT uint32_t sdp_cand_has_raddr(void) {
    return g_sdp_cand.has_raddr;
}

WASM_EXPORT uint32_t sdp_cand_get_raddr(uint8_t *out, uint32_t cap) {
    return sdp_write_out(out, cap, g_sdp_cand.raddr.data, g_sdp_cand.raddr.len);
}

WASM_EXPORT uint32_t sdp_cand_has_rport(void) {
    return g_sdp_cand.has_rport;
}

WASM_EXPORT uint32_t sdp_cand_get_rport(void) {
    return g_sdp_cand.rport;
}

WASM_EXPORT uint32_t sdp_cand_ext_count(void) {
    return g_sdp_cand.ext_count;
}

/* ---- Exported API: RFC 8866 SDP Builder ---- */

WASM_EXPORT void sdp_build_reset(void) {
    g_sdp_build_len = 0u;
    g_sdp_build_err = SDP_OK;
    sdp_b_append_cstr((const uint8_t *)"v=0");
    sdp_b_append_crlf();
}

WASM_EXPORT int32_t sdp_build_origin(const uint8_t *user, uint32_t ulen,
                                     const uint8_t *sess_id, uint32_t sidlen,
                                     const uint8_t *sess_ver, uint32_t sverlen,
                                     const uint8_t *nettype, uint32_t nlen,
                                     const uint8_t *addrtype, uint32_t alen,
                                     const uint8_t *addr, uint32_t addlen) {
    if (!user || !sess_id || !sess_ver || !nettype || !addrtype || !addr) {
        return SDP_ERR_NULL;
    }
    if (!sdp_all_digits(sess_id, sidlen) || !sdp_all_digits(sess_ver, sverlen)) {
        return SDP_ERR_ORIGIN;
    }
    sdp_b_append_cstr((const uint8_t *)"o=");
    sdp_b_append_bytes(user, ulen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(sess_id, sidlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(sess_ver, sverlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(nettype, nlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(addrtype, alen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(addr, addlen);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_session_name(const uint8_t *name, uint32_t len) {
    if (!name || len == 0u) return SDP_ERR_SESSION_NAME;
    sdp_b_append_cstr((const uint8_t *)"s=");
    sdp_b_append_bytes(name, len);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_connection(const uint8_t *nettype, uint32_t nlen,
                                         const uint8_t *addrtype, uint32_t alen,
                                         const uint8_t *addr, uint32_t addlen) {
    if (!nettype || !addrtype || !addr || nlen == 0u || alen == 0u || addlen == 0u) {
        return SDP_ERR_CONNECTION;
    }
    sdp_b_append_cstr((const uint8_t *)"c=");
    sdp_b_append_bytes(nettype, nlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(addrtype, alen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(addr, addlen);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_timing(uint32_t start, uint32_t stop) {
    sdp_b_append_cstr((const uint8_t *)"t=");
    sdp_b_append_u32(start);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_u32(stop);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_media(const uint8_t *media, uint32_t mlen,
                                    uint32_t port, uint32_t num_ports,
                                    const uint8_t *proto, uint32_t plen,
                                    const uint8_t *fmts, uint32_t flen) {
    if (!media || !proto || !fmts || mlen == 0u || plen == 0u || flen == 0u) {
        return SDP_ERR_MEDIA;
    }
    if (port > 65535u) {
        return SDP_ERR_RANGE;
    }
    sdp_b_append_cstr((const uint8_t *)"m=");
    sdp_b_append_bytes(media, mlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_u32(port);
    if (num_ports > 1u) {
        sdp_b_append_cstr((const uint8_t *)"/");
        sdp_b_append_u32(num_ports);
    }
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(proto, plen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(fmts, flen);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_rtpmap(uint32_t pt, const uint8_t *enc, uint32_t elen,
                                     uint32_t clock_rate, uint32_t channels) {
    if (!enc || elen == 0u || pt > 127u || clock_rate == 0u) {
        return SDP_ERR_RTPMAP;
    }
    sdp_b_append_cstr((const uint8_t *)"a=rtpmap:");
    sdp_b_append_u32(pt);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(enc, elen);
    sdp_b_append_cstr((const uint8_t *)"/");
    sdp_b_append_u32(clock_rate);
    if (channels > 0u) {
        sdp_b_append_cstr((const uint8_t *)"/");
        sdp_b_append_u32(channels);
    }
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_fmtp(uint32_t pt, const uint8_t *params, uint32_t plen) {
    if (!params || plen == 0u || pt > 127u) {
        return SDP_ERR_FMTP;
    }
    sdp_b_append_cstr((const uint8_t *)"a=fmtp:");
    sdp_b_append_u32(pt);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(params, plen);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_ice_ufrag(const uint8_t *ufrag, uint32_t len) {
    if (!ufrag || len < 4u) return SDP_ERR_ICE_UFRAG;
    sdp_b_append_cstr((const uint8_t *)"a=ice-ufrag:");
    sdp_b_append_bytes(ufrag, len);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_ice_pwd(const uint8_t *pwd, uint32_t len) {
    if (!pwd || len < 22u) return SDP_ERR_ICE_PWD;
    sdp_b_append_cstr((const uint8_t *)"a=ice-pwd:");
    sdp_b_append_bytes(pwd, len);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_fingerprint(const uint8_t *hash_func, uint32_t hlen,
                                          const uint8_t *hex, uint32_t xlen) {
    if (!hash_func || !hex || hlen == 0u || xlen == 0u) return SDP_ERR_FINGERPRINT;
    sdp_b_append_cstr((const uint8_t *)"a=fingerprint:");
    sdp_b_append_bytes(hash_func, hlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(hex, xlen);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_setup(uint32_t role) {
    const uint8_t *s = NULL;
    if (role == SDP_SETUP_ACTIVE) s = (const uint8_t *)"active";
    else if (role == SDP_SETUP_PASSIVE) s = (const uint8_t *)"passive";
    else if (role == SDP_SETUP_ACTPASS) s = (const uint8_t *)"actpass";
    else if (role == SDP_SETUP_HOLDCONN) s = (const uint8_t *)"holdconn";
    else return SDP_ERR_SETUP;
    sdp_b_append_cstr((const uint8_t *)"a=setup:");
    sdp_b_append_cstr(s);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_mid(const uint8_t *mid, uint32_t len) {
    if (!mid || len == 0u) return SDP_ERR_MID;
    sdp_b_append_cstr((const uint8_t *)"a=mid:");
    sdp_b_append_bytes(mid, len);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_direction(uint32_t dir) {
    const uint8_t *s = NULL;
    if (dir == SDP_DIR_SENDRECV) s = (const uint8_t *)"sendrecv";
    else if (dir == SDP_DIR_SENDONLY) s = (const uint8_t *)"sendonly";
    else if (dir == SDP_DIR_RECVONLY) s = (const uint8_t *)"recvonly";
    else if (dir == SDP_DIR_INACTIVE) s = (const uint8_t *)"inactive";
    else return SDP_ERR_RANGE;
    sdp_b_append_cstr((const uint8_t *)"a=");
    sdp_b_append_cstr(s);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_candidate(const uint8_t *foundation, uint32_t flen,
                                        uint32_t component,
                                        const uint8_t *transport, uint32_t tlen,
                                        uint32_t priority,
                                        const uint8_t *addr, uint32_t alen,
                                        uint32_t port,
                                        uint32_t type,
                                        const uint8_t *raddr, uint32_t ralen,
                                        uint32_t rport) {
    const uint8_t *typ_s = NULL;
    if (!foundation || !transport || !addr || flen == 0u || tlen == 0u || alen == 0u) {
        return SDP_ERR_CANDIDATE;
    }
    if (component < 1u || component > 256u || port > 65535u) {
        return SDP_ERR_RANGE;
    }
    if (type == SDP_CAND_TYPE_HOST) typ_s = (const uint8_t *)"host";
    else if (type == SDP_CAND_TYPE_SRFLX) typ_s = (const uint8_t *)"srflx";
    else if (type == SDP_CAND_TYPE_PRFLX) typ_s = (const uint8_t *)"prflx";
    else if (type == SDP_CAND_TYPE_RELAY) typ_s = (const uint8_t *)"relay";
    else return SDP_ERR_CANDIDATE;

    sdp_b_append_cstr((const uint8_t *)"a=candidate:");
    sdp_b_append_bytes(foundation, flen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_u32(component);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(transport, tlen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_u32(priority);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_bytes(addr, alen);
    sdp_b_append_cstr((const uint8_t *)" ");
    sdp_b_append_u32(port);
    sdp_b_append_cstr((const uint8_t *)" typ ");
    sdp_b_append_cstr(typ_s);
    if (raddr != NULL && ralen > 0u) {
        sdp_b_append_cstr((const uint8_t *)" raddr ");
        sdp_b_append_bytes(raddr, ralen);
        sdp_b_append_cstr((const uint8_t *)" rport ");
        sdp_b_append_u32(rport);
    }
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT int32_t sdp_build_attr(const uint8_t *attr, uint32_t len) {
    if (!attr || len == 0u) return SDP_ERR_LINE_FORMAT;
    sdp_b_append_cstr((const uint8_t *)"a=");
    sdp_b_append_bytes(attr, len);
    sdp_b_append_crlf();
    return g_sdp_build_err;
}

WASM_EXPORT uint8_t *sdp_build_ptr(void) {
    return g_sdp_build_buf;
}

WASM_EXPORT uint32_t sdp_build_len(void) {
    return g_sdp_build_len;
}

WASM_EXPORT int32_t sdp_build_finish(uint8_t *out, uint32_t cap) {
    if (g_sdp_build_err != SDP_OK) {
        return g_sdp_build_err;
    }
    if (out != NULL) {
        if (g_sdp_build_len > cap) {
            return SDP_ERR_OVERFLOW;
        }
        sdp_copy(out, g_sdp_build_buf, g_sdp_build_len);
    }
    return (int32_t)g_sdp_build_len;
}
