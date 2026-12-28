/*
 * Standalone freestanding wasm32 RFC 9000 QUIC v1 varint, packet header,
 * frame header, and packet number codec.
 *
 * Implements RFC 9000 (QUIC: A UDP-Based Multiplexed and Secure Transport)
 * and RFC 9369 version identifier recognition:
 *   - Section 16: 62-bit variable-length integer encode/decode (1/2/4/8 B)
 *     with canonical length enforcement and truncation checks.
 *   - Section 17.2: Long Header decode/encode (Form=1, Fixed=1,
 *     Initial=0 / 0-RTT=1 / Handshake=2 / Retry=3, type-specific bits,
 *     32-bit version, DCID, SCID, Initial token, Length varint, PN 1..4 B,
 *     Retry token and 16-byte integrity tag range).
 *   - Section 17.2.1: Version Negotiation packet detector and parser
 *     (Version == 0x00000000) plus v1 (0x00000001) and v2 (0x6B3343CF)
 *     classifier.
 *   - Section 17.3: Short Header (1-RTT) parser (Form=0, Fixed=1, Spin,
 *     Reserved, Key Phase, PN length, caller-supplied DCID length).
 *   - Section 19: Frame header decoder for PADDING (0x00), PING (0x01),
 *     ACK (0x02/0x03 with optional ECN counts), RESET_STREAM (0x04),
 *     STOP_SENDING (0x05), CRYPTO (0x06), STREAM (0x08..0x0F with
 *     FIN/LEN/OFF bits), MAX_DATA (0x10), CONNECTION_CLOSE (0x1C/0x1D),
 *     and HANDSHAKE_DONE (0x1E).
 *   - Appendix A.3: Packet Number reconstruction decode_pn.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or __multi3 emitted (-fno-builtin).
 *   - Exported integer parameters use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module constants ---- */

#define QUIC_MODULE_VERSION         0x00010001u

/* RFC 9000 Section 16 variable-length integer maximum (2^62 - 1) */
#define QUIC_VARINT_MAX             0x3FFFFFFFFFFFFFFFULL
#define QUIC_VARINT_MAX_HI          0x3FFFFFFFu
#define QUIC_VARINT_MAX_1B          0x3Fu
#define QUIC_VARINT_MAX_2B          0x3FFFu
#define QUIC_VARINT_MAX_4B          0x3FFFFFFFu

/* RFC 9000 / RFC 9369 versions */
#define QUIC_VERSION_NEGOTIATION    0x00000000u
#define QUIC_VERSION_1              0x00000001u
#define QUIC_VERSION_2              0x6B3343CFu

/* Version classifier return values */
#define QUIC_VER_CLASS_UNKNOWN      0u
#define QUIC_VER_CLASS_NEGOTIATION  1u
#define QUIC_VER_CLASS_V1           2u
#define QUIC_VER_CLASS_V2           3u

/* Long header packet types (RFC 9000 Section 17.2) */
#define QUIC_PKT_INITIAL            0u
#define QUIC_PKT_0RTT               1u
#define QUIC_PKT_HANDSHAKE          2u
#define QUIC_PKT_RETRY              3u
#define QUIC_PKT_SHORT              4u
#define QUIC_PKT_VERSION_NEG        5u

/* Maximum CID lengths */
#define QUIC_V1_MAX_CID_LEN         20u
#define QUIC_VN_MAX_CID_LEN         255u
#define QUIC_RETRY_TAG_LEN          16u

/* Frame types (RFC 9000 Section 19) */
#define QUIC_FRAME_PADDING          0x00u
#define QUIC_FRAME_PING             0x01u
#define QUIC_FRAME_ACK              0x02u
#define QUIC_FRAME_ACK_ECN          0x03u
#define QUIC_FRAME_RESET_STREAM     0x04u
#define QUIC_FRAME_STOP_SENDING     0x05u
#define QUIC_FRAME_CRYPTO           0x06u
#define QUIC_FRAME_STREAM_BASE      0x08u
#define QUIC_FRAME_STREAM_MAX       0x0Fu
#define QUIC_FRAME_MAX_DATA         0x10u
#define QUIC_FRAME_CONN_CLOSE       0x1Cu
#define QUIC_FRAME_CONN_CLOSE_APP   0x1Du
#define QUIC_FRAME_HANDSHAKE_DONE   0x1Eu

/* Error codes */
#define QUIC_OK                      0
#define QUIC_ERR_TRUNCATED          (-1)
#define QUIC_ERR_INVALID            (-2)
#define QUIC_ERR_NON_CANONICAL      (-3)
#define QUIC_ERR_OVERFLOW           (-4)
#define QUIC_ERR_FIXED_BIT          (-5)
#define QUIC_ERR_CID_LEN            (-6)
#define QUIC_ERR_PN_LEN             (-7)
#define QUIC_ERR_BAD_TYPE           (-8)
#define QUIC_ERR_BAD_ARG            (-9)
#define QUIC_ERR_BUF_SMALL          (-10)

/* Static scratch capacities */
#define QUIC_IO_BUF_SIZE            4096u
#define QUIC_TOKEN_BUF_SIZE         1024u
#define QUIC_VN_MAX_VERSIONS        64u

/* ---- Static buffers and parsed state ---- */

static BYTE  g_io_buf[QUIC_IO_BUF_SIZE];
static BYTE  g_dcid_buf[256];
static BYTE  g_scid_buf[256];
static BYTE  g_token_buf[QUIC_TOKEN_BUF_SIZE];
static DWORD g_vn_versions[QUIC_VN_MAX_VERSIONS];

/* Last varint decode/encode state */
static DWORD g_vi_hi;
static DWORD g_vi_lo;
static DWORD g_vi_len;
static DWORD g_vi_canonical;

/* Last Version Negotiation state */
static DWORD g_vn_count;
static DWORD g_vn_total;
static DWORD g_vn_has_v1;
static DWORD g_vn_has_v2;

/* Last Long Header state */
static DWORD g_lh_first_byte;
static DWORD g_lh_form;
static DWORD g_lh_fixed_bit;
static DWORD g_lh_pkt_type;
static DWORD g_lh_type_specific;
static DWORD g_lh_reserved_bits;
static DWORD g_lh_pn_len;
static DWORD g_lh_version;
static DWORD g_lh_is_vn;
static DWORD g_lh_dcid_len;
static DWORD g_lh_scid_len;
static DWORD g_lh_token_off;
static DWORD g_lh_token_len;
static DWORD g_lh_length_hi;
static DWORD g_lh_length_lo;
static DWORD g_lh_pn_off;
static DWORD g_lh_pn_raw;
static DWORD g_lh_payload_off;
static DWORD g_lh_payload_len;
static DWORD g_lh_payload_truncated;
static DWORD g_lh_retry_tag_off;
static DWORD g_lh_header_len;

/* Last Short Header state */
static DWORD g_sh_first_byte;
static DWORD g_sh_form;
static DWORD g_sh_fixed_bit;
static DWORD g_sh_spin_bit;
static DWORD g_sh_reserved_bits;
static DWORD g_sh_key_phase;
static DWORD g_sh_pn_len;
static DWORD g_sh_dcid_len;
static DWORD g_sh_pn_off;
static DWORD g_sh_pn_raw;
static DWORD g_sh_payload_off;
static DWORD g_sh_payload_len;
static DWORD g_sh_header_len;

/* Last Frame Header state */
static DWORD g_fr_type;
static DWORD g_fr_base_type;
static DWORD g_fr_header_len;
static DWORD g_fr_total_len;
static DWORD g_fr_payload_truncated;
/* ACK fields */
static DWORD g_fr_ack_largest_hi;
static DWORD g_fr_ack_largest_lo;
static DWORD g_fr_ack_delay_hi;
static DWORD g_fr_ack_delay_lo;
static DWORD g_fr_ack_range_count;
static DWORD g_fr_ack_first_range_hi;
static DWORD g_fr_ack_first_range_lo;
static DWORD g_fr_ack_has_ecn;
static DWORD g_fr_ack_ect0_lo;
static DWORD g_fr_ack_ect1_lo;
static DWORD g_fr_ack_ecn_ce_lo;
/* STREAM / CRYPTO / RESET_STREAM / STOP_SENDING / MAX_DATA / CLOSE */
static DWORD g_fr_stream_fin;
static DWORD g_fr_stream_has_len;
static DWORD g_fr_stream_has_off;
static DWORD g_fr_stream_id_hi;
static DWORD g_fr_stream_id_lo;
static DWORD g_fr_offset_hi;
static DWORD g_fr_offset_lo;
static DWORD g_fr_data_off;
static DWORD g_fr_data_len_hi;
static DWORD g_fr_data_len_lo;
static DWORD g_fr_error_code_hi;
static DWORD g_fr_error_code_lo;
static DWORD g_fr_final_size_hi;
static DWORD g_fr_final_size_lo;
static DWORD g_fr_max_data_hi;
static DWORD g_fr_max_data_lo;
static DWORD g_fr_close_frame_type;
static DWORD g_fr_reason_off;
static DWORD g_fr_reason_len;

/* Last PN decode state */
static DWORD g_pn_last_hi;
static DWORD g_pn_last_lo;

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

INTERNAL void q_zero(volatile BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void q_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *vdst = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        vdst[i] = src[i];
    }
}

INTERNAL DWORD q_read_u32be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void q_write_u32be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD q_read_pn_be(const BYTE *p, DWORD pn_len) {
    DWORD v = 0u;
    DWORD i;
    for (i = 0u; i < pn_len; i++) {
        v = (v << 8) | (DWORD)p[i];
    }
    return v;
}

INTERNAL void q_write_pn_be(BYTE *p, DWORD v, DWORD pn_len) {
    DWORD i;
    for (i = 0u; i < pn_len; i++) {
        DWORD shift = (pn_len - 1u - i) * 8u;
        p[i] = (BYTE)((v >> shift) & 0xFFu);
    }
}

INTERNAL QWORD q_make_u64(DWORD hi, DWORD lo) {
    return ((QWORD)hi << 32) | (QWORD)lo;
}

INTERNAL DWORD q_u64_hi(QWORD v) {
    return (DWORD)(v >> 32);
}

INTERNAL DWORD q_u64_lo(QWORD v) {
    return (DWORD)(v & 0xFFFFFFFFu);
}

/* ---- Internal varint codec (RFC 9000 Section 16) ---- */

INTERNAL DWORD q_varint_min_len(QWORD v) {
    if (v <= (QWORD)QUIC_VARINT_MAX_1B) return 1u;
    if (v <= (QWORD)QUIC_VARINT_MAX_2B) return 2u;
    if (v <= (QWORD)QUIC_VARINT_MAX_4B) return 4u;
    if (v <= QUIC_VARINT_MAX)          return 8u;
    return 0u;
}

INTERNAL INT32 q_varint_decode_raw(
    const BYTE *buf,
    DWORD len,
    QWORD *out_val,
    DWORD *out_canonical,
    DWORD strict_canonical
) {
    BYTE first;
    DWORD enc_len;
    QWORD val = 0u;
    DWORD i;
    DWORD min_len;
    DWORD is_canon;

    if (!buf || len == 0u) {
        return QUIC_ERR_TRUNCATED;
    }

    first = buf[0];
    enc_len = 1u << ((DWORD)(first >> 6) & 0x03u);
    if (len < enc_len) {
        return QUIC_ERR_TRUNCATED;
    }

    val = (QWORD)(first & 0x3Fu);
    for (i = 1u; i < enc_len; i++) {
        val = (val << 8) | (QWORD)buf[i];
    }

    min_len = q_varint_min_len(val);
    is_canon = (min_len == enc_len) ? 1u : 0u;

    if (out_canonical) {
        *out_canonical = is_canon;
    }
    if (out_val) {
        *out_val = val;
    }

    if (strict_canonical && !is_canon) {
        return QUIC_ERR_NON_CANONICAL;
    }

    return (INT32)enc_len;
}

INTERNAL INT32 q_varint_encode_raw(QWORD val, BYTE *out, DWORD out_cap) {
    DWORD enc_len;
    DWORD i;
    BYTE prefix;

    if (val > QUIC_VARINT_MAX) {
        return QUIC_ERR_OVERFLOW;
    }
    if (!out) {
        return QUIC_ERR_BAD_ARG;
    }

    enc_len = q_varint_min_len(val);
    if (out_cap < enc_len) {
        return QUIC_ERR_BUF_SMALL;
    }

    if (enc_len == 1u) {
        prefix = 0x00u;
    } else if (enc_len == 2u) {
        prefix = 0x40u;
    } else if (enc_len == 4u) {
        prefix = 0x80u;
    } else {
        prefix = 0xC0u;
    }

    for (i = 0u; i < enc_len; i++) {
        DWORD shift = (enc_len - 1u - i) * 8u;
        out[i] = (BYTE)((val >> shift) & 0xFFu);
    }
    out[0] = (BYTE)((out[0] & 0x3Fu) | prefix);

    return (INT32)enc_len;
}

/* ---- Internal state reset helpers ---- */

INTERNAL void q_reset_lh(void) {
    g_lh_first_byte = 0u;
    g_lh_form = 0u;
    g_lh_fixed_bit = 0u;
    g_lh_pkt_type = 0u;
    g_lh_type_specific = 0u;
    g_lh_reserved_bits = 0u;
    g_lh_pn_len = 0u;
    g_lh_version = 0u;
    g_lh_is_vn = 0u;
    g_lh_dcid_len = 0u;
    g_lh_scid_len = 0u;
    g_lh_token_off = 0u;
    g_lh_token_len = 0u;
    g_lh_length_hi = 0u;
    g_lh_length_lo = 0u;
    g_lh_pn_off = 0u;
    g_lh_pn_raw = 0u;
    g_lh_payload_off = 0u;
    g_lh_payload_len = 0u;
    g_lh_payload_truncated = 0u;
    g_lh_retry_tag_off = 0u;
    g_lh_header_len = 0u;
}

INTERNAL void q_reset_sh(void) {
    g_sh_first_byte = 0u;
    g_sh_form = 0u;
    g_sh_fixed_bit = 0u;
    g_sh_spin_bit = 0u;
    g_sh_reserved_bits = 0u;
    g_sh_key_phase = 0u;
    g_sh_pn_len = 0u;
    g_sh_dcid_len = 0u;
    g_sh_pn_off = 0u;
    g_sh_pn_raw = 0u;
    g_sh_payload_off = 0u;
    g_sh_payload_len = 0u;
    g_sh_header_len = 0u;
}

INTERNAL void q_reset_vn(void) {
    g_vn_count = 0u;
    g_vn_total = 0u;
    g_vn_has_v1 = 0u;
    g_vn_has_v2 = 0u;
}

INTERNAL void q_reset_fr(void) {
    g_fr_type = 0u;
    g_fr_base_type = 0u;
    g_fr_header_len = 0u;
    g_fr_total_len = 0u;
    g_fr_payload_truncated = 0u;
    g_fr_ack_largest_hi = 0u;
    g_fr_ack_largest_lo = 0u;
    g_fr_ack_delay_hi = 0u;
    g_fr_ack_delay_lo = 0u;
    g_fr_ack_range_count = 0u;
    g_fr_ack_first_range_hi = 0u;
    g_fr_ack_first_range_lo = 0u;
    g_fr_ack_has_ecn = 0u;
    g_fr_ack_ect0_lo = 0u;
    g_fr_ack_ect1_lo = 0u;
    g_fr_ack_ecn_ce_lo = 0u;
    g_fr_stream_fin = 0u;
    g_fr_stream_has_len = 0u;
    g_fr_stream_has_off = 0u;
    g_fr_stream_id_hi = 0u;
    g_fr_stream_id_lo = 0u;
    g_fr_offset_hi = 0u;
    g_fr_offset_lo = 0u;
    g_fr_data_off = 0u;
    g_fr_data_len_hi = 0u;
    g_fr_data_len_lo = 0u;
    g_fr_error_code_hi = 0u;
    g_fr_error_code_lo = 0u;
    g_fr_final_size_hi = 0u;
    g_fr_final_size_lo = 0u;
    g_fr_max_data_hi = 0u;
    g_fr_max_data_lo = 0u;
    g_fr_close_frame_type = 0u;
    g_fr_reason_off = 0u;
    g_fr_reason_len = 0u;
}

/* ---- Internal Version Negotiation parser ---- */

INTERNAL INT32 q_parse_vn_internal(const BYTE *buf, DWORD len) {
    DWORD off;
    DWORD dcid_len;
    DWORD scid_len;
    DWORD rem;
    DWORD n_ver;
    DWORD i;

    q_reset_vn();

    if (!buf || len < 7u) {
        return QUIC_ERR_TRUNCATED;
    }
    if ((buf[0] & 0x80u) == 0u) {
        return QUIC_ERR_BAD_TYPE;
    }
    if (q_read_u32be(buf + 1u) != QUIC_VERSION_NEGOTIATION) {
        return QUIC_ERR_BAD_TYPE;
    }

    off = 5u;
    dcid_len = (DWORD)buf[off++];
    if (off + dcid_len >= len) {
        return QUIC_ERR_TRUNCATED;
    }
    q_copy(g_dcid_buf, buf + off, dcid_len);
    off += dcid_len;

    scid_len = (DWORD)buf[off++];
    if (off + scid_len > len) {
        return QUIC_ERR_TRUNCATED;
    }
    q_copy(g_scid_buf, buf + off, scid_len);
    off += scid_len;

    rem = len - off;
    if (rem < 4u || (rem & 3u) != 0u) {
        return QUIC_ERR_INVALID;
    }

    n_ver = rem >> 2;
    g_vn_total = n_ver;
    for (i = 0u; i < n_ver; i++) {
        DWORD v = q_read_u32be(buf + off + (i << 2));
        if (i < QUIC_VN_MAX_VERSIONS) {
            g_vn_versions[i] = v;
            g_vn_count++;
        }
        if (v == QUIC_VERSION_1) g_vn_has_v1 = 1u;
        if (v == QUIC_VERSION_2) g_vn_has_v2 = 1u;
    }

    g_lh_first_byte = (DWORD)buf[0];
    g_lh_form = 1u;
    g_lh_fixed_bit = ((DWORD)buf[0] >> 6) & 1u;
    g_lh_pkt_type = QUIC_PKT_VERSION_NEG;
    g_lh_type_specific = (DWORD)buf[0] & 0x0Fu;
    g_lh_version = QUIC_VERSION_NEGOTIATION;
    g_lh_is_vn = 1u;
    g_lh_dcid_len = dcid_len;
    g_lh_scid_len = scid_len;
    g_lh_header_len = off;
    g_lh_payload_off = off;
    g_lh_payload_len = rem;

    return (INT32)off;
}

/* ---- Internal Long Header decoder ---- */

INTERNAL INT32 q_decode_lh_internal(const BYTE *buf, DWORD len) {
    BYTE first;
    DWORD version;
    DWORD off;
    DWORD dcid_len;
    DWORD scid_len;
    DWORD pkt_type;
    DWORD pn_len;
    QWORD tok_len;
    QWORD pkt_len;
    DWORD canon;
    INT32 r;

    q_reset_lh();

    if (!buf || len < 6u) {
        return QUIC_ERR_TRUNCATED;
    }

    first = buf[0];
    if ((first & 0x80u) == 0u) {
        return QUIC_ERR_BAD_TYPE;
    }

    version = q_read_u32be(buf + 1u);
    if (version == QUIC_VERSION_NEGOTIATION) {
        return q_parse_vn_internal(buf, len);
    }

    /* RFC 9000 Section 17.2: Fixed Bit MUST be 1 for known versions. */
    if ((first & 0x40u) == 0u) {
        return QUIC_ERR_FIXED_BIT;
    }

    pkt_type = ((DWORD)first >> 4) & 0x03u;
    pn_len = ((DWORD)first & 0x03u) + 1u;

    g_lh_first_byte = (DWORD)first;
    g_lh_form = 1u;
    g_lh_fixed_bit = 1u;
    g_lh_pkt_type = pkt_type;
    g_lh_type_specific = (DWORD)first & 0x0Fu;
    g_lh_reserved_bits = ((DWORD)first >> 2) & 0x03u;
    g_lh_pn_len = (pkt_type == QUIC_PKT_RETRY) ? 0u : pn_len;
    g_lh_version = version;
    g_lh_is_vn = 0u;

    off = 5u;
    dcid_len = (DWORD)buf[off++];
    if (dcid_len > QUIC_V1_MAX_CID_LEN) {
        return QUIC_ERR_CID_LEN;
    }
    if (off + dcid_len >= len) {
        return QUIC_ERR_TRUNCATED;
    }
    if (dcid_len > 0u) {
        q_copy(g_dcid_buf, buf + off, dcid_len);
    }
    off += dcid_len;
    g_lh_dcid_len = dcid_len;

    scid_len = (DWORD)buf[off++];
    if (scid_len > QUIC_V1_MAX_CID_LEN) {
        return QUIC_ERR_CID_LEN;
    }
    if (off + scid_len > len) {
        return QUIC_ERR_TRUNCATED;
    }
    if (scid_len > 0u) {
        q_copy(g_scid_buf, buf + off, scid_len);
    }
    off += scid_len;
    g_lh_scid_len = scid_len;

    /* Retry packets have no Length or PN; tail is 16-byte integrity tag. */
    if (pkt_type == QUIC_PKT_RETRY) {
        DWORD rem;
        DWORD rtok_len;
        if (off + QUIC_RETRY_TAG_LEN > len) {
            return QUIC_ERR_TRUNCATED;
        }
        rem = len - off;
        rtok_len = rem - QUIC_RETRY_TAG_LEN;
        g_lh_token_off = off;
        g_lh_token_len = rtok_len;
        if (rtok_len > 0u && rtok_len <= QUIC_TOKEN_BUF_SIZE) {
            q_copy(g_token_buf, buf + off, rtok_len);
        }
        g_lh_retry_tag_off = off + rtok_len;
        g_lh_header_len = off;
        g_lh_payload_off = off;
        g_lh_payload_len = rtok_len;
        return (INT32)off;
    }

    /* Initial packets include Token Length (varint) and Token bytes. */
    if (pkt_type == QUIC_PKT_INITIAL) {
        r = q_varint_decode_raw(buf + off, len - off, &tok_len, &canon, 1u);
        if (r < 0) {
            return r;
        }
        off += (DWORD)r;
        if (tok_len > (QWORD)(len - off)) {
            return QUIC_ERR_TRUNCATED;
        }
        g_lh_token_off = off;
        g_lh_token_len = (DWORD)tok_len;
        if (tok_len > 0u && tok_len <= (QWORD)QUIC_TOKEN_BUF_SIZE) {
            q_copy(g_token_buf, buf + off, (DWORD)tok_len);
        }
        off += (DWORD)tok_len;
    }

    /* Length varint covers Packet Number + Payload. */
    r = q_varint_decode_raw(buf + off, len - off, &pkt_len, &canon, 1u);
    if (r < 0) {
        return r;
    }
    off += (DWORD)r;
    g_lh_length_hi = q_u64_hi(pkt_len);
    g_lh_length_lo = q_u64_lo(pkt_len);

    if (pkt_len < (QWORD)pn_len) {
        return QUIC_ERR_INVALID;
    }
    if (off + pn_len > len) {
        return QUIC_ERR_TRUNCATED;
    }

    g_lh_pn_off = off;
    g_lh_pn_raw = q_read_pn_be(buf + off, pn_len);
    off += pn_len;

    g_lh_header_len = off;
    g_lh_payload_off = off;

    if (pkt_len > (QWORD)(len - g_lh_pn_off)) {
        g_lh_payload_truncated = 1u;
        g_lh_payload_len = len - off;
    } else {
        g_lh_payload_truncated = 0u;
        g_lh_payload_len = (DWORD)(pkt_len - (QWORD)pn_len);
    }

    return (INT32)off;
}

/* ---- Internal Short Header decoder ---- */

INTERNAL INT32 q_decode_sh_internal(const BYTE *buf, DWORD len, BYTE known_dcid_len) {
    BYTE first;
    DWORD off;
    DWORD pn_len;

    q_reset_sh();

    if (known_dcid_len > QUIC_V1_MAX_CID_LEN) {
        return QUIC_ERR_CID_LEN;
    }
    if (!buf || len < 1u + (DWORD)known_dcid_len + 1u) {
        return QUIC_ERR_TRUNCATED;
    }

    first = buf[0];
    if ((first & 0x80u) != 0u) {
        return QUIC_ERR_BAD_TYPE;
    }
    if ((first & 0x40u) == 0u) {
        return QUIC_ERR_FIXED_BIT;
    }

    pn_len = ((DWORD)first & 0x03u) + 1u;
    if (1u + (DWORD)known_dcid_len + pn_len > len) {
        return QUIC_ERR_TRUNCATED;
    }

    g_sh_first_byte = (DWORD)first;
    g_sh_form = 0u;
    g_sh_fixed_bit = 1u;
    g_sh_spin_bit = ((DWORD)first >> 5) & 1u;
    g_sh_reserved_bits = ((DWORD)first >> 3) & 3u;
    g_sh_key_phase = ((DWORD)first >> 2) & 1u;
    g_sh_pn_len = pn_len;
    g_sh_dcid_len = (DWORD)known_dcid_len;

    off = 1u;
    if (known_dcid_len > 0u) {
        q_copy(g_dcid_buf, buf + off, (DWORD)known_dcid_len);
    }
    off += (DWORD)known_dcid_len;

    g_sh_pn_off = off;
    g_sh_pn_raw = q_read_pn_be(buf + off, pn_len);
    off += pn_len;

    g_sh_header_len = off;
    g_sh_payload_off = off;
    g_sh_payload_len = len - off;

    return (INT32)off;
}

/* ---- Internal Frame Header decoder (RFC 9000 Section 19) ---- */

INTERNAL INT32 q_decode_frame_internal(const BYTE *buf, DWORD len) {
    QWORD ftype_q;
    DWORD ftype;
    DWORD off = 0u;
    DWORD canon = 0u;
    INT32 r;
    QWORD v1, v2, v3;

    q_reset_fr();

    if (!buf || len == 0u) {
        return QUIC_ERR_TRUNCATED;
    }

    r = q_varint_decode_raw(buf, len, &ftype_q, &canon, 1u);
    if (r < 0) {
        return r;
    }
    if (ftype_q > 0xFFFFFFFFULL) {
        return QUIC_ERR_BAD_TYPE;
    }
    off += (DWORD)r;
    ftype = (DWORD)ftype_q;
    g_fr_type = ftype;
    g_fr_base_type = ftype;

    if (ftype == QUIC_FRAME_PADDING ||
        ftype == QUIC_FRAME_PING ||
        ftype == QUIC_FRAME_HANDSHAKE_DONE) {
        g_fr_header_len = off;
        g_fr_total_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_ACK || ftype == QUIC_FRAME_ACK_ECN) {
        QWORD range_cnt;
        QWORD i;

        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_ack_largest_hi = q_u64_hi(v1);
        g_fr_ack_largest_lo = q_u64_lo(v1);

        r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_ack_delay_hi = q_u64_hi(v2);
        g_fr_ack_delay_lo = q_u64_lo(v2);

        r = q_varint_decode_raw(buf + off, len - off, &range_cnt, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_ack_range_count = q_u64_lo(range_cnt);

        r = q_varint_decode_raw(buf + off, len - off, &v3, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_ack_first_range_hi = q_u64_hi(v3);
        g_fr_ack_first_range_lo = q_u64_lo(v3);

        /* Reject impossible range counts before looping. */
        if (range_cnt > (QWORD)((len - off) >> 1)) {
            return QUIC_ERR_TRUNCATED;
        }
        for (i = 0u; i < range_cnt; i++) {
            QWORD gap, arl;
            r = q_varint_decode_raw(buf + off, len - off, &gap, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            r = q_varint_decode_raw(buf + off, len - off, &arl, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            (void)gap;
            (void)arl;
        }

        if (ftype == QUIC_FRAME_ACK_ECN) {
            g_fr_ack_has_ecn = 1u;
            r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_ack_ect0_lo = q_u64_lo(v1);

            r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_ack_ect1_lo = q_u64_lo(v2);

            r = q_varint_decode_raw(buf + off, len - off, &v3, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_ack_ecn_ce_lo = q_u64_lo(v3);
        }

        g_fr_header_len = off;
        g_fr_total_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_RESET_STREAM) {
        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_stream_id_hi = q_u64_hi(v1);
        g_fr_stream_id_lo = q_u64_lo(v1);

        r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_error_code_hi = q_u64_hi(v2);
        g_fr_error_code_lo = q_u64_lo(v2);

        r = q_varint_decode_raw(buf + off, len - off, &v3, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_final_size_hi = q_u64_hi(v3);
        g_fr_final_size_lo = q_u64_lo(v3);

        g_fr_header_len = off;
        g_fr_total_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_STOP_SENDING) {
        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_stream_id_hi = q_u64_hi(v1);
        g_fr_stream_id_lo = q_u64_lo(v1);

        r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_error_code_hi = q_u64_hi(v2);
        g_fr_error_code_lo = q_u64_lo(v2);

        g_fr_header_len = off;
        g_fr_total_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_CRYPTO) {
        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_offset_hi = q_u64_hi(v1);
        g_fr_offset_lo = q_u64_lo(v1);

        r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_data_off = off;
        g_fr_data_len_hi = q_u64_hi(v2);
        g_fr_data_len_lo = q_u64_lo(v2);
        g_fr_header_len = off;

        if (v2 > (QWORD)(len - off)) {
            g_fr_payload_truncated = 1u;
            g_fr_total_len = len;
        } else {
            g_fr_payload_truncated = 0u;
            g_fr_total_len = off + (DWORD)v2;
        }
        return (INT32)off;
    }

    if (ftype >= QUIC_FRAME_STREAM_BASE && ftype <= QUIC_FRAME_STREAM_MAX) {
        DWORD fin_bit = ftype & 0x01u;
        DWORD len_bit = (ftype >> 1) & 0x01u;
        DWORD off_bit = (ftype >> 2) & 0x01u;

        g_fr_base_type = QUIC_FRAME_STREAM_BASE;
        g_fr_stream_fin = fin_bit;
        g_fr_stream_has_len = len_bit;
        g_fr_stream_has_off = off_bit;

        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_stream_id_hi = q_u64_hi(v1);
        g_fr_stream_id_lo = q_u64_lo(v1);

        if (off_bit) {
            r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_offset_hi = q_u64_hi(v2);
            g_fr_offset_lo = q_u64_lo(v2);
        }

        if (len_bit) {
            r = q_varint_decode_raw(buf + off, len - off, &v3, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_data_off = off;
            g_fr_data_len_hi = q_u64_hi(v3);
            g_fr_data_len_lo = q_u64_lo(v3);
            if (v3 > (QWORD)(len - off)) {
                g_fr_payload_truncated = 1u;
                g_fr_total_len = len;
            } else {
                g_fr_payload_truncated = 0u;
                g_fr_total_len = off + (DWORD)v3;
            }
        } else {
            g_fr_data_off = off;
            g_fr_data_len_hi = 0u;
            g_fr_data_len_lo = len - off;
            g_fr_total_len = len;
        }

        g_fr_header_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_MAX_DATA) {
        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_max_data_hi = q_u64_hi(v1);
        g_fr_max_data_lo = q_u64_lo(v1);
        g_fr_header_len = off;
        g_fr_total_len = off;
        return (INT32)off;
    }

    if (ftype == QUIC_FRAME_CONN_CLOSE || ftype == QUIC_FRAME_CONN_CLOSE_APP) {
        r = q_varint_decode_raw(buf + off, len - off, &v1, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_error_code_hi = q_u64_hi(v1);
        g_fr_error_code_lo = q_u64_lo(v1);

        if (ftype == QUIC_FRAME_CONN_CLOSE) {
            r = q_varint_decode_raw(buf + off, len - off, &v2, &canon, 1u);
            if (r < 0) return r;
            off += (DWORD)r;
            g_fr_close_frame_type = q_u64_lo(v2);
        }

        r = q_varint_decode_raw(buf + off, len - off, &v3, &canon, 1u);
        if (r < 0) return r;
        off += (DWORD)r;
        g_fr_reason_off = off;
        g_fr_reason_len = q_u64_lo(v3);
        g_fr_header_len = off;

        if (v3 > (QWORD)(len - off)) {
            g_fr_payload_truncated = 1u;
            g_fr_total_len = len;
        } else {
            g_fr_payload_truncated = 0u;
            g_fr_total_len = off + (DWORD)v3;
        }
        return (INT32)off;
    }

    return QUIC_ERR_BAD_TYPE;
}

/* ---- Internal Packet Number reconstruction (RFC 9000 Appendix A.3) ---- */

INTERNAL INT32 q_decode_pn_internal(QWORD largest_pn, DWORD truncated_pn, BYTE pn_nbits, QWORD *out_pn) {
    QWORD expected_pn;
    QWORD pn_win;
    QWORD pn_hwin;
    QWORD pn_mask;
    QWORD candidate_pn;
    QWORD max_pn_limit;

    if (pn_nbits != 8u && pn_nbits != 16u && pn_nbits != 24u && pn_nbits != 32u) {
        return QUIC_ERR_PN_LEN;
    }
    if (largest_pn > QUIC_VARINT_MAX) {
        return QUIC_ERR_OVERFLOW;
    }

    expected_pn = largest_pn + 1ULL;
    pn_win = 1ULL << pn_nbits;
    pn_hwin = pn_win >> 1;
    pn_mask = pn_win - 1ULL;
    candidate_pn = (expected_pn & ~pn_mask) | ((QWORD)truncated_pn & pn_mask);
    max_pn_limit = (1ULL << 62) - pn_win;

    /* Avoid unsigned underflow when expected_pn < pn_hwin. */
    if ((candidate_pn + pn_hwin <= expected_pn) && (candidate_pn < max_pn_limit)) {
        candidate_pn += pn_win;
    } else if ((candidate_pn > expected_pn + pn_hwin) && (candidate_pn >= pn_win)) {
        candidate_pn -= pn_win;
    }

    if (out_pn) {
        *out_pn = candidate_pn;
    }
    return QUIC_OK;
}

/* ========================================================================
 * Public WASM exports
 * ======================================================================== */

WASM_EXPORT DWORD quic_module_version(void) {
    return QUIC_MODULE_VERSION;
}

/* Buffer accessors */
WASM_EXPORT BYTE *quic_get_io_buf(void)    { return g_io_buf; }
WASM_EXPORT DWORD quic_get_io_buf_size(void){ return QUIC_IO_BUF_SIZE; }
WASM_EXPORT BYTE *quic_get_dcid_buf(void)  { return g_dcid_buf; }
WASM_EXPORT BYTE *quic_get_scid_buf(void)  { return g_scid_buf; }
WASM_EXPORT BYTE *quic_get_token_buf(void) { return g_token_buf; }

WASM_EXPORT void quic_reset_all(void) {
    q_zero(g_io_buf, QUIC_IO_BUF_SIZE);
    q_zero(g_dcid_buf, 256u);
    q_zero(g_scid_buf, 256u);
    q_zero(g_token_buf, QUIC_TOKEN_BUF_SIZE);
    g_vi_hi = 0u;
    g_vi_lo = 0u;
    g_vi_len = 0u;
    g_vi_canonical = 0u;
    q_reset_vn();
    q_reset_lh();
    q_reset_sh();
    q_reset_fr();
    g_pn_last_hi = 0u;
    g_pn_last_lo = 0u;
}

/* ---- Version helpers ---- */

WASM_EXPORT DWORD quic_classify_version(DWORD version) {
    if (version == QUIC_VERSION_NEGOTIATION) return QUIC_VER_CLASS_NEGOTIATION;
    if (version == QUIC_VERSION_1)           return QUIC_VER_CLASS_V1;
    if (version == QUIC_VERSION_2)           return QUIC_VER_CLASS_V2;
    return QUIC_VER_CLASS_UNKNOWN;
}

WASM_EXPORT DWORD quic_is_version_negotiation(DWORD len) {
    if (len > QUIC_IO_BUF_SIZE) {
        return 0u;
    }
    return (q_parse_vn_internal(g_io_buf, len) >= 0) ? 1u : 0u;
}

WASM_EXPORT INT32 quic_parse_version_negotiation(DWORD len) {
    if (len > QUIC_IO_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    return q_parse_vn_internal(g_io_buf, len);
}

WASM_EXPORT DWORD quic_vn_version_count(void) { return g_vn_count; }
WASM_EXPORT DWORD quic_vn_total_count(void)   { return g_vn_total; }
WASM_EXPORT DWORD quic_vn_has_v1(void)        { return g_vn_has_v1; }
WASM_EXPORT DWORD quic_vn_has_v2(void)        { return g_vn_has_v2; }

WASM_EXPORT DWORD quic_vn_get_version(DWORD idx) {
    if (idx >= g_vn_count) return 0u;
    return g_vn_versions[idx];
}

/* ---- Varint exports (operating on g_io_buf) ---- */

WASM_EXPORT DWORD quic_varint_min_len_u64(DWORD hi, DWORD lo) {
    return q_varint_min_len(q_make_u64(hi, lo));
}

WASM_EXPORT INT32 quic_varint_encode(DWORD hi, DWORD lo) {
    INT32 r = q_varint_encode_raw(q_make_u64(hi, lo), g_io_buf, QUIC_IO_BUF_SIZE);
    if (r > 0) {
        g_vi_hi = hi;
        g_vi_lo = lo;
        g_vi_len = (DWORD)r;
        g_vi_canonical = 1u;
    }
    return r;
}

WASM_EXPORT INT32 quic_varint_decode(DWORD len, DWORD strict_canonical) {
    QWORD val = 0u;
    DWORD canon = 0u;
    INT32 r;
    if (len > QUIC_IO_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    r = q_varint_decode_raw(g_io_buf, len, &val, &canon, strict_canonical);
    g_vi_canonical = canon;
    if (r > 0) {
        g_vi_hi = q_u64_hi(val);
        g_vi_lo = q_u64_lo(val);
        g_vi_len = (DWORD)r;
    }
    return r;
}

WASM_EXPORT DWORD quic_varint_last_hi(void)        { return g_vi_hi; }
WASM_EXPORT DWORD quic_varint_last_lo(void)        { return g_vi_lo; }
WASM_EXPORT DWORD quic_varint_last_len(void)       { return g_vi_len; }
WASM_EXPORT DWORD quic_varint_last_canonical(void) { return g_vi_canonical; }

/* ---- Long Header exports ---- */

WASM_EXPORT INT32 quic_decode_long_header(DWORD len) {
    if (len > QUIC_IO_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    return q_decode_lh_internal(g_io_buf, len);
}

/*
 * Encodes a Long Header into g_io_buf using g_dcid_buf[0..dcid_len),
 * g_scid_buf[0..scid_len), and g_token_buf[0..token_len).
 * For Initial/0-RTT/Handshake, Length varint is set to pn_len + payload_len.
 * For Retry, writes the header and retry token (caller appends 16-byte tag).
 */
WASM_EXPORT INT32 quic_encode_long_header(
    DWORD pkt_type,
    DWORD version,
    BYTE  reserved_bits,
    BYTE  dcid_len,
    BYTE  scid_len,
    DWORD token_len,
    DWORD pn_val,
    BYTE  pn_len,
    DWORD payload_len
) {
    DWORD off = 0u;
    INT32 r;
    BYTE first;

    if (pkt_type > QUIC_PKT_RETRY) {
        return QUIC_ERR_BAD_TYPE;
    }
    if (version == QUIC_VERSION_NEGOTIATION) {
        return QUIC_ERR_INVALID;
    }
    if (dcid_len > QUIC_V1_MAX_CID_LEN || scid_len > QUIC_V1_MAX_CID_LEN) {
        return QUIC_ERR_CID_LEN;
    }
    if (token_len > QUIC_TOKEN_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    if (pkt_type != QUIC_PKT_RETRY && (pn_len < 1u || pn_len > 4u)) {
        return QUIC_ERR_PN_LEN;
    }

    first = (BYTE)(0xC0u | ((pkt_type & 0x03u) << 4));
    if (pkt_type != QUIC_PKT_RETRY) {
        first = (BYTE)(first | (((DWORD)reserved_bits & 0x03u) << 2) | ((DWORD)(pn_len - 1u) & 0x03u));
    } else {
        first = (BYTE)(first | ((DWORD)reserved_bits & 0x0Fu));
    }

    g_io_buf[off++] = first;
    q_write_u32be(g_io_buf + off, version);
    off += 4u;

    g_io_buf[off++] = dcid_len;
    if (dcid_len > 0u) {
        q_copy(g_io_buf + off, g_dcid_buf, (DWORD)dcid_len);
        off += (DWORD)dcid_len;
    }

    g_io_buf[off++] = scid_len;
    if (scid_len > 0u) {
        q_copy(g_io_buf + off, g_scid_buf, (DWORD)scid_len);
        off += (DWORD)scid_len;
    }

    if (pkt_type == QUIC_PKT_RETRY) {
        if (off + token_len > QUIC_IO_BUF_SIZE) {
            return QUIC_ERR_BUF_SMALL;
        }
        if (token_len > 0u) {
            q_copy(g_io_buf + off, g_token_buf, token_len);
            off += token_len;
        }
        return (INT32)off;
    }

    if (pkt_type == QUIC_PKT_INITIAL) {
        r = q_varint_encode_raw((QWORD)token_len, g_io_buf + off, QUIC_IO_BUF_SIZE - off);
        if (r < 0) return r;
        off += (DWORD)r;
        if (off + token_len > QUIC_IO_BUF_SIZE) {
            return QUIC_ERR_BUF_SMALL;
        }
        if (token_len > 0u) {
            q_copy(g_io_buf + off, g_token_buf, token_len);
            off += token_len;
        }
    }

    r = q_varint_encode_raw((QWORD)pn_len + (QWORD)payload_len, g_io_buf + off, QUIC_IO_BUF_SIZE - off);
    if (r < 0) return r;
    off += (DWORD)r;

    if (off + (DWORD)pn_len > QUIC_IO_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    q_write_pn_be(g_io_buf + off, pn_val, (DWORD)pn_len);
    off += (DWORD)pn_len;

    return (INT32)off;
}

WASM_EXPORT DWORD quic_lh_first_byte(void)        { return g_lh_first_byte; }
WASM_EXPORT DWORD quic_lh_form(void)              { return g_lh_form; }
WASM_EXPORT DWORD quic_lh_fixed_bit(void)         { return g_lh_fixed_bit; }
WASM_EXPORT DWORD quic_lh_pkt_type(void)          { return g_lh_pkt_type; }
WASM_EXPORT DWORD quic_lh_type_specific(void)     { return g_lh_type_specific; }
WASM_EXPORT DWORD quic_lh_reserved_bits(void)     { return g_lh_reserved_bits; }
WASM_EXPORT DWORD quic_lh_pn_len(void)            { return g_lh_pn_len; }
WASM_EXPORT DWORD quic_lh_version(void)           { return g_lh_version; }
WASM_EXPORT DWORD quic_lh_is_version_neg(void)    { return g_lh_is_vn; }
WASM_EXPORT DWORD quic_lh_dcid_len(void)          { return g_lh_dcid_len; }
WASM_EXPORT DWORD quic_lh_scid_len(void)          { return g_lh_scid_len; }
WASM_EXPORT DWORD quic_lh_token_off(void)         { return g_lh_token_off; }
WASM_EXPORT DWORD quic_lh_token_len(void)         { return g_lh_token_len; }
WASM_EXPORT DWORD quic_lh_length_hi(void)         { return g_lh_length_hi; }
WASM_EXPORT DWORD quic_lh_length_lo(void)         { return g_lh_length_lo; }
WASM_EXPORT DWORD quic_lh_pn_off(void)            { return g_lh_pn_off; }
WASM_EXPORT DWORD quic_lh_pn_raw(void)            { return g_lh_pn_raw; }
WASM_EXPORT DWORD quic_lh_payload_off(void)       { return g_lh_payload_off; }
WASM_EXPORT DWORD quic_lh_payload_len(void)       { return g_lh_payload_len; }
WASM_EXPORT DWORD quic_lh_payload_truncated(void) { return g_lh_payload_truncated; }
WASM_EXPORT DWORD quic_lh_retry_tag_off(void)     { return g_lh_retry_tag_off; }
WASM_EXPORT DWORD quic_lh_header_len(void)        { return g_lh_header_len; }

/* ---- Short Header (1-RTT) exports ---- */

WASM_EXPORT INT32 quic_decode_short_header(DWORD len, BYTE known_dcid_len) {
    if (len > QUIC_IO_BUF_SIZE) {
        return QUIC_ERR_BUF_SMALL;
    }
    return q_decode_sh_internal(g_io_buf, len, known_dcid_len);
}

WASM_EXPORT DWORD quic_sh_first_byte(void)    { return g_sh_first_byte; }
WASM_EXPORT DWORD quic_sh_form(void)          { return g_sh_form; }
WASM_EXPORT DWORD quic_sh_fixed_bit(void)     { return g_sh_fixed_bit; }
WASM_EXPORT DWORD quic_sh_spin_bit(void)      { return g_sh_spin_bit; }
WASM_EXPORT DWORD quic_sh_reserved_bits(void) { return g_sh_reserved_bits; }
WASM_EXPORT DWORD quic_sh_key_phase(void)     { return g_sh_key_phase; }
WASM_EXPORT DWORD quic_sh_pn_len(void)        { return g_sh_pn_len; }
WASM_EXPORT DWORD quic_sh_dcid_len(void)      { return g_sh_dcid_len; }
WASM_EXPORT DWORD quic_sh_pn_off(void)        { return g_sh_pn_off; }
WASM_EXPORT DWORD quic_sh_pn_raw(void)        { return g_sh_pn_raw; }
WASM_EXPORT DWORD quic_sh_payload_off(void)   { return g_sh_payload_off; }
WASM_EXPORT DWORD quic_sh_payload_len(void)   { return g_sh_payload_len; }
WASM_EXPORT DWORD quic_sh_header_len(void)    { return g_sh_header_len; }

/* ---- Frame Header exports ---- */

WASM_EXPORT INT32 quic_decode_frame(DWORD off, DWORD len) {
    if (off > QUIC_IO_BUF_SIZE || len > QUIC_IO_BUF_SIZE - off) {
        return QUIC_ERR_BUF_SMALL;
    }
    return q_decode_frame_internal(g_io_buf + off, len);
}

WASM_EXPORT DWORD quic_fr_type(void)              { return g_fr_type; }
WASM_EXPORT DWORD quic_fr_base_type(void)         { return g_fr_base_type; }
WASM_EXPORT DWORD quic_fr_header_len(void)        { return g_fr_header_len; }
WASM_EXPORT DWORD quic_fr_total_len(void)         { return g_fr_total_len; }
WASM_EXPORT DWORD quic_fr_payload_truncated(void) { return g_fr_payload_truncated; }
WASM_EXPORT DWORD quic_fr_ack_largest_hi(void)    { return g_fr_ack_largest_hi; }
WASM_EXPORT DWORD quic_fr_ack_largest_lo(void)    { return g_fr_ack_largest_lo; }
WASM_EXPORT DWORD quic_fr_ack_delay_hi(void)      { return g_fr_ack_delay_hi; }
WASM_EXPORT DWORD quic_fr_ack_delay_lo(void)      { return g_fr_ack_delay_lo; }
WASM_EXPORT DWORD quic_fr_ack_range_count(void)   { return g_fr_ack_range_count; }
WASM_EXPORT DWORD quic_fr_ack_first_range_hi(void){ return g_fr_ack_first_range_hi; }
WASM_EXPORT DWORD quic_fr_ack_first_range_lo(void){ return g_fr_ack_first_range_lo; }
WASM_EXPORT DWORD quic_fr_ack_has_ecn(void)       { return g_fr_ack_has_ecn; }
WASM_EXPORT DWORD quic_fr_ack_ect0_lo(void)       { return g_fr_ack_ect0_lo; }
WASM_EXPORT DWORD quic_fr_ack_ect1_lo(void)       { return g_fr_ack_ect1_lo; }
WASM_EXPORT DWORD quic_fr_ack_ecn_ce_lo(void)     { return g_fr_ack_ecn_ce_lo; }
WASM_EXPORT DWORD quic_fr_stream_fin(void)        { return g_fr_stream_fin; }
WASM_EXPORT DWORD quic_fr_stream_has_len(void)    { return g_fr_stream_has_len; }
WASM_EXPORT DWORD quic_fr_stream_has_off(void)    { return g_fr_stream_has_off; }
WASM_EXPORT DWORD quic_fr_stream_id_hi(void)      { return g_fr_stream_id_hi; }
WASM_EXPORT DWORD quic_fr_stream_id_lo(void)      { return g_fr_stream_id_lo; }
WASM_EXPORT DWORD quic_fr_offset_hi(void)         { return g_fr_offset_hi; }
WASM_EXPORT DWORD quic_fr_offset_lo(void)         { return g_fr_offset_lo; }
WASM_EXPORT DWORD quic_fr_data_off(void)          { return g_fr_data_off; }
WASM_EXPORT DWORD quic_fr_data_len_hi(void)       { return g_fr_data_len_hi; }
WASM_EXPORT DWORD quic_fr_data_len_lo(void)       { return g_fr_data_len_lo; }
WASM_EXPORT DWORD quic_fr_error_code_hi(void)     { return g_fr_error_code_hi; }
WASM_EXPORT DWORD quic_fr_error_code_lo(void)     { return g_fr_error_code_lo; }
WASM_EXPORT DWORD quic_fr_final_size_hi(void)     { return g_fr_final_size_hi; }
WASM_EXPORT DWORD quic_fr_final_size_lo(void)     { return g_fr_final_size_lo; }
WASM_EXPORT DWORD quic_fr_max_data_hi(void)       { return g_fr_max_data_hi; }
WASM_EXPORT DWORD quic_fr_max_data_lo(void)       { return g_fr_max_data_lo; }
WASM_EXPORT DWORD quic_fr_close_frame_type(void)  { return g_fr_close_frame_type; }
WASM_EXPORT DWORD quic_fr_reason_off(void)        { return g_fr_reason_off; }
WASM_EXPORT DWORD quic_fr_reason_len(void)        { return g_fr_reason_len; }

/* ---- Packet Number Reconstruction exports (RFC 9000 Appendix A.3) ---- */

WASM_EXPORT INT32 quic_decode_pn_u64(DWORD largest_hi, DWORD largest_lo, DWORD truncated_pn, BYTE pn_nbits) {
    QWORD out_pn = 0u;
    INT32 r = q_decode_pn_internal(q_make_u64(largest_hi, largest_lo), truncated_pn, pn_nbits, &out_pn);
    if (r == QUIC_OK) {
        g_pn_last_hi = q_u64_hi(out_pn);
        g_pn_last_lo = q_u64_lo(out_pn);
    }
    return r;
}

WASM_EXPORT DWORD quic_decode_pn(DWORD largest_pn, DWORD truncated_pn, BYTE pn_nbits) {
    QWORD out_pn = 0u;
    if (q_decode_pn_internal((QWORD)largest_pn, truncated_pn, pn_nbits, &out_pn) != QUIC_OK) {
        return 0xFFFFFFFFu;
    }
    g_pn_last_hi = q_u64_hi(out_pn);
    g_pn_last_lo = q_u64_lo(out_pn);
    return q_u64_lo(out_pn);
}

WASM_EXPORT DWORD quic_pn_last_hi(void) { return g_pn_last_hi; }
WASM_EXPORT DWORD quic_pn_last_lo(void) { return g_pn_last_lo; }
