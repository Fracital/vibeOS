/*
 * Standalone IPsec ESP (RFC 4303), AH (RFC 4302), IKEv2 (RFC 7296), and
 * RFC 4303 / RFC 6479 64-bit sliding anti-replay window wire codec for
 * freestanding wasm32.
 *
 * Specifications:
 *   - IETF RFC 4303: IP Encapsulating Security Payload (ESP)
 *       Section 2.1: SPI (4B) and Sequence Number (4B) header
 *       Section 2.4: Padding (0..255B), Pad Length (1B), Next Header (1B)
 *       Section 3.4.3 / Appendix A: Anti-replay check and update
 *   - IETF RFC 4302: IP Authentication Header (AH)
 *       Section 2: Next Header (1B), Payload Len (1B, 32-bit words minus 2),
 *                  Reserved (2B, zero), SPI (4B), Sequence Number (4B), ICV
 *   - IETF RFC 6479: IPsec Anti-Replay Algorithm without Bit Shifting
 *       64-bit sliding window state (last_seq 64-bit + bitmap 64-bit)
 *   - IETF RFC 7296: Internet Key Exchange Protocol Version 2 (IKEv2)
 *       Section 3.1:   28-byte IKE Header
 *       Section 3.2:   4-byte Generic Payload Header
 *       Section 3.3.1: Proposal Substructure (8B + SPI + Transforms)
 *       Section 3.3.2: Transform Substructure (8B + Attributes)
 *       Section 3.3.5: Transform Attribute (TV / TLV)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / uint32_t only).
 *   - No 64-bit multiplication patterns that emit __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module ABI & static scratch buffer ---- */

#define IPSEC_ABI_VERSION          0x00010000u
#define IPSEC_SCRATCH_SIZE         8192u

static uint8_t g_ipsec_scratch[IPSEC_SCRATCH_SIZE];

/* Default 64-bit anti-replay window state (4 x uint32_t):
 *   [0] = last_seq_lo
 *   [1] = last_seq_hi
 *   [2] = bitmap_lo (bit 0 = last_seq)
 *   [3] = bitmap_hi (bit 31 = last_seq - 63)
 */
static uint32_t g_replay_state[4];

/* ---- Return / status codes ---- */

#define IPSEC_OK                   0
#define IPSEC_REPLAY_ACCEPT        1
#define IPSEC_ERR_INVALID         -1
#define IPSEC_ERR_BUFFER_SMALL    -2
#define IPSEC_ERR_TRUNCATED       -3
#define IPSEC_ERR_BAD_LENGTH      -4
#define IPSEC_ERR_BAD_PADDING     -5
#define IPSEC_ERR_BAD_RESERVED    -6
#define IPSEC_ERR_BAD_ICV_LEN     -7
#define IPSEC_ERR_BAD_VERSION     -8
#define IPSEC_ERR_BAD_EXCHANGE    -9
#define IPSEC_ERR_BAD_FLAGS       -10
#define IPSEC_ERR_BAD_ALIGN       -11
#define IPSEC_ERR_BAD_SUBSTRUC    -12
#define IPSEC_ERR_BAD_SEQ         -13
#define IPSEC_ERR_REPLAY_DUP      -14
#define IPSEC_ERR_REPLAY_OLD      -15
#define IPSEC_ERR_NOT_FOUND       -16
#define IPSEC_ERR_LOOP_LIMIT      -17

/* ---- ESP constants (RFC 4303) ---- */

#define IPSEC_ESP_HDR_LEN          8u
#define IPSEC_ESP_TRAILER_MIN_LEN  2u
#define IPSEC_ESP_MAX_PAD_LEN      255u

/* ---- AH constants (RFC 4302) ---- */

#define IPSEC_AH_FIXED_HDR_LEN     12u

/* ---- IKEv2 constants (RFC 7296) ---- */

#define IKEV2_SPI_LEN              8u
#define IKEV2_HDR_LEN              28u
#define IKEV2_PAYLOAD_HDR_LEN      4u
#define IKEV2_PROPOSAL_HDR_LEN     8u
#define IKEV2_TRANSFORM_HDR_LEN    8u
#define IKEV2_ATTR_HDR_LEN         4u

#define IKEV2_VERSION_MAJOR        2u
#define IKEV2_VERSION_MINOR        0u
#define IKEV2_VERSION_2_0          0x20u

/* IKEv2 Exchange Types (RFC 7296 Section 3.1) */
#define IKEV2_EXCH_IKE_SA_INIT       34u
#define IKEV2_EXCH_IKE_AUTH          35u
#define IKEV2_EXCH_CREATE_CHILD_SA   36u
#define IKEV2_EXCH_INFORMATIONAL     37u

/* IKEv2 Flags (RFC 7296 Section 3.1) */
#define IKEV2_FLAG_INITIATOR       0x08u
#define IKEV2_FLAG_VERSION         0x10u
#define IKEV2_FLAG_RESPONSE        0x20u
#define IKEV2_FLAGS_MASK           0x38u

/* IKEv2 Payload Types (RFC 7296 Section 3.2) */
#define IKEV2_PAYLOAD_NONE         0u
#define IKEV2_PAYLOAD_SA           33u
#define IKEV2_PAYLOAD_KE           34u
#define IKEV2_PAYLOAD_IDi          35u
#define IKEV2_PAYLOAD_IDr          36u
#define IKEV2_PAYLOAD_CERT         37u
#define IKEV2_PAYLOAD_CERTREQ      38u
#define IKEV2_PAYLOAD_AUTH         39u
#define IKEV2_PAYLOAD_NONCE        40u
#define IKEV2_PAYLOAD_NOTIFY       41u
#define IKEV2_PAYLOAD_DELETE       42u
#define IKEV2_PAYLOAD_VENDOR_ID    43u
#define IKEV2_PAYLOAD_TSi          44u
#define IKEV2_PAYLOAD_TSr          45u
#define IKEV2_PAYLOAD_SK           46u
#define IKEV2_PAYLOAD_CP           47u
#define IKEV2_PAYLOAD_EAP          48u

/* IKEv2 Substructure Last flags (RFC 7296 Section 3.3) */
#define IKEV2_SUBSTRUC_LAST        0u
#define IKEV2_SUBSTRUC_MORE_PROP   2u
#define IKEV2_SUBSTRUC_MORE_XFORM  3u

/* IKEv2 Protocol IDs (RFC 7296 Section 3.3.1) */
#define IKEV2_PROTO_IKE            1u
#define IKEV2_PROTO_AH             2u
#define IKEV2_PROTO_ESP            3u

/* IKEv2 Transform Types (RFC 7296 Section 3.3.2) */
#define IKEV2_XFORM_ENCR           1u
#define IKEV2_XFORM_PRF            2u
#define IKEV2_XFORM_INTEG          3u
#define IKEV2_XFORM_DH             4u
#define IKEV2_XFORM_ESN            5u

/* Walk safety limit */
#define IKEV2_MAX_WALK_ITEMS       128u

/* ---- Anti-replay window state layout ---- */

#define IPSEC_REPLAY_WINDOW_BITS   64u
#define IPSEC_REPLAY_STATE_WORDS   4u

/* ---- Freestanding byte and endian helpers ---- */

INTERNAL void ipsec_memzero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void ipsec_memcopy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL int is_power_of_two(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- Module ABI exports ---- */

WASM_EXPORT uint32_t ipsec_abi_version(void) {
    return IPSEC_ABI_VERSION;
}

WASM_EXPORT uint8_t *ipsec_get_scratch_ptr(void) {
    return g_ipsec_scratch;
}

WASM_EXPORT uint32_t ipsec_get_scratch_size(void) {
    return IPSEC_SCRATCH_SIZE;
}

/* =========================================================================
 * 1. IPsec ESP (RFC 4303) Header, Trailer, and Padding Helpers
 * ========================================================================= */

/*
 * Encode 8-byte ESP header: SPI (4B BE) + Sequence Number (4B BE).
 * Returns IPSEC_ESP_HDR_LEN (8) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t spi,
    uint32_t seq
) {
    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < IPSEC_ESP_HDR_LEN) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    write_be32(out + 0u, spi);
    write_be32(out + 4u, seq);
    return (int32_t)IPSEC_ESP_HDR_LEN;
}

/*
 * Decode 8-byte ESP header: SPI (4B BE) + Sequence Number (4B BE).
 * Returns IPSEC_ESP_HDR_LEN (8) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_header_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_spi,
    uint32_t *out_seq
) {
    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IPSEC_ESP_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_spi != NULL) {
        *out_spi = read_be32(in + 0u);
    }
    if (out_seq != NULL) {
        *out_seq = read_be32(in + 4u);
    }
    return (int32_t)IPSEC_ESP_HDR_LEN;
}

/*
 * Compute RFC 4303 ESP padding length so that (payload_len + pad_len + 2)
 * is a multiple of align (must be a power of 2 in [4, 256]).
 * Returns pad_len (0..255) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_calc_pad_len(uint32_t payload_len, uint32_t align) {
    uint32_t rem;
    uint32_t pad_len;

    if (!is_power_of_two(align) || align < 4u || align > 256u) {
        return IPSEC_ERR_BAD_ALIGN;
    }
    rem = (payload_len + IPSEC_ESP_TRAILER_MIN_LEN) & (align - 1u);
    pad_len = (rem == 0u) ? 0u : (align - rem);
    if (pad_len > IPSEC_ESP_MAX_PAD_LEN) {
        return IPSEC_ERR_BAD_PADDING;
    }
    return (int32_t)pad_len;
}

/*
 * Encode ESP trailer: Padding (pad_len bytes) + Pad Length (1B) + Next Header (1B).
 * If fill_rfc4303 != 0, padding bytes are filled with 1, 2, 3, ..., pad_len.
 * Otherwise padding bytes are filled with 0.
 * Returns (pad_len + 2) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_trailer_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t pad_len,
    uint8_t next_header,
    uint8_t fill_rfc4303
) {
    uint32_t total = (uint32_t)pad_len + IPSEC_ESP_TRAILER_MIN_LEN;
    uint32_t i;

    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < total) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < (uint32_t)pad_len; i++) {
        out[i] = (fill_rfc4303 != 0u) ? (uint8_t)(i + 1u) : 0u;
    }
    out[pad_len] = pad_len;
    out[pad_len + 1u] = next_header;
    return (int32_t)total;
}

/*
 * Validate ESP padding bytes.
 * Checks pad_len <= buf_len and, if check_rfc4303_seq != 0, verifies the
 * default RFC 4303 Section 2.4 sequence: 0x01, 0x02, ..., pad_len.
 * Returns IPSEC_OK (0) if valid, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_validate_padding(
    const uint8_t *pad_bytes,
    uint32_t buf_len,
    uint8_t pad_len,
    uint8_t check_rfc4303_seq
) {
    uint32_t i;

    if (pad_len == 0u) {
        return IPSEC_OK;
    }
    if (pad_bytes == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (buf_len < (uint32_t)pad_len) {
        return IPSEC_ERR_BAD_PADDING;
    }
    if (check_rfc4303_seq != 0u) {
        for (i = 0u; i < (uint32_t)pad_len; i++) {
            if (pad_bytes[i] != (uint8_t)(i + 1u)) {
                return IPSEC_ERR_BAD_PADDING;
            }
        }
    }
    return IPSEC_OK;
}

/*
 * Decode ESP trailer from the end of a decrypted ESP packet body (excluding ICV,
 * or providing icv_len to strip the trailing ICV).
 * buf points to the start of the ESP payload area (after the 8-byte header).
 * On success, writes:
 *   *out_payload_len = bytes before padding
 *   *out_pad_len     = pad_len (0..255)
 *   *out_next_header = next_header
 * Returns IPSEC_OK (0) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_trailer_decode(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t icv_len,
    uint32_t *out_payload_len,
    uint32_t *out_pad_len,
    uint32_t *out_next_header
) {
    uint32_t body_len;
    uint8_t pad_len;
    uint8_t next_header;
    uint32_t trailer_len;

    if (buf == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (buf_len < icv_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    body_len = buf_len - icv_len;
    if (body_len < IPSEC_ESP_TRAILER_MIN_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    pad_len = buf[body_len - 2u];
    next_header = buf[body_len - 1u];
    trailer_len = (uint32_t)pad_len + IPSEC_ESP_TRAILER_MIN_LEN;
    if (trailer_len > body_len) {
        return IPSEC_ERR_BAD_PADDING;
    }
    if (out_payload_len != NULL) {
        *out_payload_len = body_len - trailer_len;
    }
    if (out_pad_len != NULL) {
        *out_pad_len = (uint32_t)pad_len;
    }
    if (out_next_header != NULL) {
        *out_next_header = (uint32_t)next_header;
    }
    return IPSEC_OK;
}

/*
 * Validate a complete plaintext/decrypted ESP packet (8B header + payload +
 * padding + 2B trailer + optional ICV).
 * If align != 0, enforces that (body_len) is a multiple of align.
 * If check_rfc4303_seq != 0, enforces sequential padding 1..pad_len.
 * Returns IPSEC_OK (0) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_esp_packet_validate(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t icv_len,
    uint32_t align,
    uint8_t check_rfc4303_seq,
    uint32_t *out_spi,
    uint32_t *out_seq,
    uint32_t *out_payload_len,
    uint32_t *out_next_header
) {
    uint32_t body_len;
    uint32_t payload_len = 0u;
    uint32_t pad_len = 0u;
    uint32_t next_header = 0u;
    int32_t rc;

    if (pkt == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (pkt_len < IPSEC_ESP_HDR_LEN + icv_len + IPSEC_ESP_TRAILER_MIN_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    body_len = pkt_len - IPSEC_ESP_HDR_LEN - icv_len;
    if (align != 0u) {
        if (!is_power_of_two(align) || align < 4u || align > 256u) {
            return IPSEC_ERR_BAD_ALIGN;
        }
        if ((body_len & (align - 1u)) != 0u) {
            return IPSEC_ERR_BAD_ALIGN;
        }
    }
    rc = ipsec_esp_header_decode(pkt, pkt_len, out_spi, out_seq);
    if (rc < 0) {
        return rc;
    }
    rc = ipsec_esp_trailer_decode(
        pkt + IPSEC_ESP_HDR_LEN,
        pkt_len - IPSEC_ESP_HDR_LEN,
        icv_len,
        &payload_len,
        &pad_len,
        &next_header
    );
    if (rc < 0) {
        return rc;
    }
    rc = ipsec_esp_validate_padding(
        pkt + IPSEC_ESP_HDR_LEN + payload_len,
        pad_len,
        (uint8_t)pad_len,
        check_rfc4303_seq
    );
    if (rc < 0) {
        return rc;
    }
    if (out_payload_len != NULL) {
        *out_payload_len = payload_len;
    }
    if (out_next_header != NULL) {
        *out_next_header = next_header;
    }
    return IPSEC_OK;
}

/* =========================================================================
 * 2. IPsec AH (RFC 4302) Header Encode, Decode, and Validation
 * ========================================================================= */

/*
 * Calculate RFC 4302 AH Payload Len field value (length in 32-bit words minus 2)
 * for a given ICV length in bytes. ICV length must be a multiple of 4 and
 * fit in the 8-bit Payload Len field.
 * Returns Payload Len (1..255) on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_ah_calc_payload_len(uint32_t icv_len) {
    uint32_t words;
    if ((icv_len & 3u) != 0u) {
        return IPSEC_ERR_BAD_ICV_LEN;
    }
    words = (IPSEC_AH_FIXED_HDR_LEN + icv_len) >> 2;
    if (words < 3u || (words - 2u) > 255u) {
        return IPSEC_ERR_BAD_ICV_LEN;
    }
    return (int32_t)(words - 2u);
}

/*
 * Encode RFC 4302 AH header:
 *   byte 0:    Next Header
 *   byte 1:    Payload Len ((12 + icv_len)/4 - 2)
 *   bytes 2-3: Reserved (0x0000)
 *   bytes 4-7: SPI (BE)
 *   bytes 8-11: Sequence Number (BE)
 *   bytes 12..: ICV (zero-filled if icv == NULL)
 * Returns total AH header length (12 + icv_len) on success, or negative error.
 */
WASM_EXPORT int32_t ipsec_ah_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t next_header,
    uint32_t spi,
    uint32_t seq,
    const uint8_t *icv,
    uint32_t icv_len
) {
    int32_t payload_len_field;
    uint32_t total_len;

    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    payload_len_field = ipsec_ah_calc_payload_len(icv_len);
    if (payload_len_field < 0) {
        return payload_len_field;
    }
    total_len = IPSEC_AH_FIXED_HDR_LEN + icv_len;
    if (out_len < total_len) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    out[0] = next_header;
    out[1] = (uint8_t)payload_len_field;
    write_be16(out + 2u, 0u);
    write_be32(out + 4u, spi);
    write_be32(out + 8u, seq);
    if (icv_len > 0u) {
        if (icv != NULL) {
            ipsec_memcopy(out + IPSEC_AH_FIXED_HDR_LEN, icv, icv_len);
        } else {
            ipsec_memzero(out + IPSEC_AH_FIXED_HDR_LEN, icv_len);
        }
    }
    return (int32_t)total_len;
}

/*
 * Decode RFC 4302 AH header.
 * Returns total AH header length ((payload_len + 2) * 4) on success, or negative error.
 */
WASM_EXPORT int32_t ipsec_ah_header_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_next_header,
    uint32_t *out_payload_len_words,
    uint32_t *out_reserved,
    uint32_t *out_spi,
    uint32_t *out_seq,
    uint32_t *out_icv_offset,
    uint32_t *out_icv_len
) {
    uint8_t next_hdr;
    uint8_t payload_len;
    uint16_t reserved;
    uint32_t total_len;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IPSEC_AH_FIXED_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    next_hdr = in[0];
    payload_len = in[1];
    reserved = read_be16(in + 2u);
    total_len = ((uint32_t)payload_len + 2u) << 2;
    if (total_len < IPSEC_AH_FIXED_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if (total_len > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_next_header != NULL) {
        *out_next_header = (uint32_t)next_hdr;
    }
    if (out_payload_len_words != NULL) {
        *out_payload_len_words = (uint32_t)payload_len;
    }
    if (out_reserved != NULL) {
        *out_reserved = (uint32_t)reserved;
    }
    if (out_spi != NULL) {
        *out_spi = read_be32(in + 4u);
    }
    if (out_seq != NULL) {
        *out_seq = read_be32(in + 8u);
    }
    if (out_icv_offset != NULL) {
        *out_icv_offset = IPSEC_AH_FIXED_HDR_LEN;
    }
    if (out_icv_len != NULL) {
        *out_icv_len = total_len - IPSEC_AH_FIXED_HDR_LEN;
    }
    return (int32_t)total_len;
}

/*
 * Validate RFC 4302 AH header.
 * Checks buffer bounds, Reserved == 0, Payload Len >= 1, and optional
 * expected_icv_len (when non-zero).
 * Returns total AH header length on success, or negative error code.
 */
WASM_EXPORT int32_t ipsec_ah_validate(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t expected_icv_len
) {
    uint32_t payload_len_words = 0u;
    uint32_t reserved = 0u;
    uint32_t icv_len = 0u;
    int32_t total_len;

    total_len = ipsec_ah_header_decode(
        in,
        in_len,
        NULL,
        &payload_len_words,
        &reserved,
        NULL,
        NULL,
        NULL,
        &icv_len
    );
    if (total_len < 0) {
        return total_len;
    }
    if (payload_len_words < 1u) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if (reserved != 0u) {
        return IPSEC_ERR_BAD_RESERVED;
    }
    if ((icv_len & 3u) != 0u) {
        return IPSEC_ERR_BAD_ICV_LEN;
    }
    if (expected_icv_len != 0u && icv_len != expected_icv_len) {
        return IPSEC_ERR_BAD_ICV_LEN;
    }
    return total_len;
}

/* =========================================================================
 * 3. IKEv2 (RFC 7296) Header Encode, Decode, and Validation
 * ========================================================================= */

WASM_EXPORT uint32_t ikev2_is_valid_exchange_type(uint8_t exchange_type) {
    return (exchange_type >= IKEV2_EXCH_IKE_SA_INIT &&
            exchange_type <= IKEV2_EXCH_INFORMATIONAL) ? 1u : 0u;
}

/*
 * Encode 28-byte IKEv2 header:
 *   bytes 0-7:   Initiator SPI (8B)
 *   bytes 8-15:  Responder SPI (8B)
 *   byte 16:     Next Payload
 *   byte 17:     Major/Minor Version (e.g. 0x20 for 2.0)
 *   byte 18:     Exchange Type
 *   byte 19:     Flags (I=0x08, V=0x10, R=0x20)
 *   bytes 20-23: Message ID (4B BE)
 *   bytes 24-27: Length (4B BE, includes 28B header)
 * Returns IKEV2_HDR_LEN (28) on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_header_encode(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *init_spi,
    const uint8_t *resp_spi,
    uint8_t next_payload,
    uint8_t version,
    uint8_t exchange_type,
    uint8_t flags,
    uint32_t message_id,
    uint32_t total_length
) {
    if (out == NULL || init_spi == NULL || resp_spi == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < IKEV2_HDR_LEN) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    if (total_length < IKEV2_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    ipsec_memcopy(out + 0u, init_spi, IKEV2_SPI_LEN);
    ipsec_memcopy(out + 8u, resp_spi, IKEV2_SPI_LEN);
    out[16] = next_payload;
    out[17] = version;
    out[18] = exchange_type;
    out[19] = flags;
    write_be32(out + 20u, message_id);
    write_be32(out + 24u, total_length);
    return (int32_t)IKEV2_HDR_LEN;
}

/*
 * Decode 28-byte IKEv2 header.
 * Returns IKEV2_HDR_LEN (28) on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_header_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint8_t *out_init_spi,
    uint8_t *out_resp_spi,
    uint32_t *out_next_payload,
    uint32_t *out_version,
    uint32_t *out_exchange_type,
    uint32_t *out_flags,
    uint32_t *out_message_id,
    uint32_t *out_length
) {
    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_init_spi != NULL) {
        ipsec_memcopy(out_init_spi, in + 0u, IKEV2_SPI_LEN);
    }
    if (out_resp_spi != NULL) {
        ipsec_memcopy(out_resp_spi, in + 8u, IKEV2_SPI_LEN);
    }
    if (out_next_payload != NULL) {
        *out_next_payload = (uint32_t)in[16];
    }
    if (out_version != NULL) {
        *out_version = (uint32_t)in[17];
    }
    if (out_exchange_type != NULL) {
        *out_exchange_type = (uint32_t)in[18];
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)in[19];
    }
    if (out_message_id != NULL) {
        *out_message_id = read_be32(in + 20u);
    }
    if (out_length != NULL) {
        *out_length = read_be32(in + 24u);
    }
    return (int32_t)IKEV2_HDR_LEN;
}

/*
 * Validate 28-byte IKEv2 header:
 *   - in_len >= 28
 *   - major version == 2
 *   - exchange type in [34..37] (IKE_SA_INIT, IKE_AUTH, CREATE_CHILD_SA, INFORMATIONAL)
 *   - flags have no undefined bits set (only I/V/R allowed)
 *   - length >= 28 and length <= in_len
 * Returns declared message length on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_header_validate(const uint8_t *in, uint32_t in_len) {
    uint8_t major;
    uint8_t exch;
    uint8_t flags;
    uint32_t msg_len;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    major = (uint8_t)(in[17] >> 4);
    if (major != IKEV2_VERSION_MAJOR) {
        return IPSEC_ERR_BAD_VERSION;
    }
    exch = in[18];
    if (ikev2_is_valid_exchange_type(exch) == 0u) {
        return IPSEC_ERR_BAD_EXCHANGE;
    }
    flags = in[19];
    if ((flags & (uint8_t)(~IKEV2_FLAGS_MASK)) != 0u) {
        return IPSEC_ERR_BAD_FLAGS;
    }
    msg_len = read_be32(in + 24u);
    if (msg_len < IKEV2_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if (msg_len > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    return (int32_t)msg_len;
}

WASM_EXPORT const char *ikev2_exchange_type_name(uint8_t exchange_type) {
    switch (exchange_type) {
        case IKEV2_EXCH_IKE_SA_INIT:     return "IKE_SA_INIT";
        case IKEV2_EXCH_IKE_AUTH:        return "IKE_AUTH";
        case IKEV2_EXCH_CREATE_CHILD_SA: return "CREATE_CHILD_SA";
        case IKEV2_EXCH_INFORMATIONAL:   return "INFORMATIONAL";
        default:                         return "UNKNOWN";
    }
}

WASM_EXPORT const char *ikev2_payload_type_name(uint8_t payload_type) {
    switch (payload_type) {
        case IKEV2_PAYLOAD_NONE:      return "NONE";
        case IKEV2_PAYLOAD_SA:        return "SA";
        case IKEV2_PAYLOAD_KE:        return "KE";
        case IKEV2_PAYLOAD_IDi:       return "IDi";
        case IKEV2_PAYLOAD_IDr:       return "IDr";
        case IKEV2_PAYLOAD_CERT:      return "CERT";
        case IKEV2_PAYLOAD_CERTREQ:   return "CERTREQ";
        case IKEV2_PAYLOAD_AUTH:      return "AUTH";
        case IKEV2_PAYLOAD_NONCE:     return "NONCE";
        case IKEV2_PAYLOAD_NOTIFY:    return "N";
        case IKEV2_PAYLOAD_DELETE:    return "D";
        case IKEV2_PAYLOAD_VENDOR_ID: return "V";
        case IKEV2_PAYLOAD_TSi:       return "TSi";
        case IKEV2_PAYLOAD_TSr:       return "TSr";
        case IKEV2_PAYLOAD_SK:        return "SK";
        case IKEV2_PAYLOAD_CP:        return "CP";
        case IKEV2_PAYLOAD_EAP:       return "EAP";
        default:                      return "UNKNOWN";
    }
}

/* =========================================================================
 * 4. IKEv2 Generic Payload Header & Proposal/Transform Walker Helpers
 * ========================================================================= */

/*
 * Encode 4-byte IKEv2 Generic Payload Header:
 *   byte 0:    Next Payload
 *   byte 1:    Critical bit (0x80) | Reserved (0x00)
 *   bytes 2-3: Payload Length (BE, includes 4B header, >= 4)
 * Returns IKEV2_PAYLOAD_HDR_LEN (4) on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_payload_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t next_payload,
    uint8_t critical,
    uint16_t payload_len
) {
    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < IKEV2_PAYLOAD_HDR_LEN) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    if (payload_len < IKEV2_PAYLOAD_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    out[0] = next_payload;
    out[1] = (critical != 0u) ? 0x80u : 0x00u;
    write_be16(out + 2u, payload_len);
    return (int32_t)IKEV2_PAYLOAD_HDR_LEN;
}

/*
 * Decode 4-byte IKEv2 Generic Payload Header.
 * Returns declared payload_len on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_payload_hdr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_next_payload,
    uint32_t *out_critical,
    uint32_t *out_reserved,
    uint32_t *out_payload_len
) {
    uint16_t payload_len;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_PAYLOAD_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    payload_len = read_be16(in + 2u);
    if (payload_len < IKEV2_PAYLOAD_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if ((uint32_t)payload_len > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_next_payload != NULL) {
        *out_next_payload = (uint32_t)in[0];
    }
    if (out_critical != NULL) {
        *out_critical = (uint32_t)((in[1] >> 7) & 0x01u);
    }
    if (out_reserved != NULL) {
        *out_reserved = (uint32_t)(in[1] & 0x7Fu);
    }
    if (out_payload_len != NULL) {
        *out_payload_len = (uint32_t)payload_len;
    }
    return (int32_t)payload_len;
}

/*
 * Walk chained IKEv2 payloads starting at offset (typically 28 after header).
 * If out_entries != NULL, writes 4 uint32_t words per payload:
 *   [0] payload_type
 *   [1] critical (0 or 1)
 *   [2] offset (from start of msg)
 *   [3] payload_len (including 4B header)
 * max_entries bounds the number of entries written if out_entries != NULL.
 * Returns total number of payloads walked on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_payload_walk(
    const uint8_t *msg,
    uint32_t msg_len,
    uint32_t start_offset,
    uint8_t first_payload_type,
    uint32_t *out_entries,
    uint32_t max_entries
) {
    uint32_t off = start_offset;
    uint8_t cur_type = first_payload_type;
    uint32_t count = 0u;

    if (msg == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (start_offset > msg_len) {
        return IPSEC_ERR_TRUNCATED;
    }

    while (cur_type != IKEV2_PAYLOAD_NONE) {
        uint32_t next_type = 0u;
        uint32_t critical = 0u;
        uint32_t reserved = 0u;
        uint32_t plen = 0u;
        int32_t rc;

        if (count >= IKEV2_MAX_WALK_ITEMS) {
            return IPSEC_ERR_LOOP_LIMIT;
        }
        rc = ikev2_payload_hdr_decode(
            msg + off,
            msg_len - off,
            &next_type,
            &critical,
            &reserved,
            &plen
        );
        if (rc < 0) {
            return rc;
        }
        if (out_entries != NULL && count < max_entries) {
            uint32_t base = count * 4u;
            out_entries[base + 0u] = (uint32_t)cur_type;
            out_entries[base + 1u] = critical;
            out_entries[base + 2u] = off;
            out_entries[base + 3u] = plen;
        }
        count++;
        off += plen;
        cur_type = (uint8_t)next_type;
    }
    return (int32_t)count;
}

/*
 * Encode 8-byte IKEv2 Proposal Substructure header (RFC 7296 Section 3.3.1).
 * Returns IKEV2_PROPOSAL_HDR_LEN (8) on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_proposal_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t last_substruc,
    uint16_t proposal_len,
    uint8_t proposal_num,
    uint8_t protocol_id,
    uint8_t spi_size,
    uint8_t num_transforms
) {
    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < IKEV2_PROPOSAL_HDR_LEN) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    if (proposal_len < (uint16_t)(IKEV2_PROPOSAL_HDR_LEN + (uint32_t)spi_size)) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    out[0] = last_substruc;
    out[1] = 0u;
    write_be16(out + 2u, proposal_len);
    out[4] = proposal_num;
    out[5] = protocol_id;
    out[6] = spi_size;
    out[7] = num_transforms;
    return (int32_t)IKEV2_PROPOSAL_HDR_LEN;
}

/*
 * Decode 8-byte IKEv2 Proposal Substructure header (RFC 7296 Section 3.3.1).
 * Returns declared proposal_len on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_proposal_hdr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_last_substruc,
    uint32_t *out_proposal_len,
    uint32_t *out_proposal_num,
    uint32_t *out_protocol_id,
    uint32_t *out_spi_size,
    uint32_t *out_num_transforms
) {
    uint16_t prop_len;
    uint8_t spi_size;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_PROPOSAL_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    prop_len = read_be16(in + 2u);
    spi_size = in[6];
    if ((uint32_t)prop_len < IKEV2_PROPOSAL_HDR_LEN + (uint32_t)spi_size) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if ((uint32_t)prop_len > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_last_substruc != NULL) {
        *out_last_substruc = (uint32_t)in[0];
    }
    if (out_proposal_len != NULL) {
        *out_proposal_len = (uint32_t)prop_len;
    }
    if (out_proposal_num != NULL) {
        *out_proposal_num = (uint32_t)in[4];
    }
    if (out_protocol_id != NULL) {
        *out_protocol_id = (uint32_t)in[5];
    }
    if (out_spi_size != NULL) {
        *out_spi_size = (uint32_t)spi_size;
    }
    if (out_num_transforms != NULL) {
        *out_num_transforms = (uint32_t)in[7];
    }
    return (int32_t)prop_len;
}

/*
 * Encode 8-byte IKEv2 Transform Substructure header (RFC 7296 Section 3.3.2).
 * Returns IKEV2_TRANSFORM_HDR_LEN (8) on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_transform_hdr_encode(
    uint8_t *out,
    uint32_t out_len,
    uint8_t last_substruc,
    uint16_t transform_len,
    uint8_t transform_type,
    uint16_t transform_id
) {
    if (out == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (out_len < IKEV2_TRANSFORM_HDR_LEN) {
        return IPSEC_ERR_BUFFER_SMALL;
    }
    if (transform_len < IKEV2_TRANSFORM_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    out[0] = last_substruc;
    out[1] = 0u;
    write_be16(out + 2u, transform_len);
    out[4] = transform_type;
    out[5] = 0u;
    write_be16(out + 6u, transform_id);
    return (int32_t)IKEV2_TRANSFORM_HDR_LEN;
}

/*
 * Decode 8-byte IKEv2 Transform Substructure header (RFC 7296 Section 3.3.2).
 * Returns declared transform_len on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_transform_hdr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_last_substruc,
    uint32_t *out_transform_len,
    uint32_t *out_transform_type,
    uint32_t *out_transform_id
) {
    uint16_t xform_len;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_TRANSFORM_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    xform_len = read_be16(in + 2u);
    if ((uint32_t)xform_len < IKEV2_TRANSFORM_HDR_LEN) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if ((uint32_t)xform_len > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_last_substruc != NULL) {
        *out_last_substruc = (uint32_t)in[0];
    }
    if (out_transform_len != NULL) {
        *out_transform_len = (uint32_t)xform_len;
    }
    if (out_transform_type != NULL) {
        *out_transform_type = (uint32_t)in[4];
    }
    if (out_transform_id != NULL) {
        *out_transform_id = (uint32_t)read_be16(in + 6u);
    }
    return (int32_t)xform_len;
}

/*
 * Decode a single IKEv2 Transform Attribute (RFC 7296 Section 3.3.5).
 *   AF = 1 (TV):  total length is 4 bytes, value is 16-bit in bytes 2..3.
 *   AF = 0 (TLV): bytes 2..3 are value length, total length is 4 + length.
 * Returns total attribute length on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_transform_attr_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_af,
    uint32_t *out_attr_type,
    uint32_t *out_val_or_len
) {
    uint16_t raw_type;
    uint32_t af;
    uint16_t val_or_len;
    uint32_t total;

    if (in == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (in_len < IKEV2_ATTR_HDR_LEN) {
        return IPSEC_ERR_TRUNCATED;
    }
    raw_type = read_be16(in + 0u);
    af = (uint32_t)((raw_type >> 15) & 0x01u);
    val_or_len = read_be16(in + 2u);
    total = (af != 0u) ? IKEV2_ATTR_HDR_LEN : (IKEV2_ATTR_HDR_LEN + (uint32_t)val_or_len);
    if (total > in_len) {
        return IPSEC_ERR_TRUNCATED;
    }
    if (out_af != NULL) {
        *out_af = af;
    }
    if (out_attr_type != NULL) {
        *out_attr_type = (uint32_t)(raw_type & 0x7FFFu);
    }
    if (out_val_or_len != NULL) {
        *out_val_or_len = (uint32_t)val_or_len;
    }
    return (int32_t)total;
}

/*
 * Walk all transforms inside a single Proposal substructure body
 * (starting right after the 8B proposal header + SPI).
 * If out_entries != NULL, writes 4 uint32_t words per transform:
 *   [0] transform_type
 *   [1] transform_id
 *   [2] offset (relative to prop_body)
 *   [3] transform_len
 * Returns number of transforms walked on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_walk_transforms(
    const uint8_t *prop_body,
    uint32_t prop_body_len,
    uint32_t expected_count,
    uint32_t *out_entries,
    uint32_t max_entries
) {
    uint32_t off = 0u;
    uint32_t count = 0u;

    if (prop_body == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (expected_count == 0u) {
        return (prop_body_len == 0u) ? 0 : IPSEC_ERR_BAD_LENGTH;
    }

    while (off < prop_body_len) {
        uint32_t last_sub = 0u;
        uint32_t xlen = 0u;
        uint32_t xtype = 0u;
        uint32_t xid = 0u;
        uint32_t attr_off;
        int32_t rc;

        if (count >= IKEV2_MAX_WALK_ITEMS) {
            return IPSEC_ERR_LOOP_LIMIT;
        }
        rc = ikev2_transform_hdr_decode(
            prop_body + off,
            prop_body_len - off,
            &last_sub,
            &xlen,
            &xtype,
            &xid
        );
        if (rc < 0) {
            return rc;
        }
        if (last_sub != IKEV2_SUBSTRUC_LAST && last_sub != IKEV2_SUBSTRUC_MORE_XFORM) {
            return IPSEC_ERR_BAD_SUBSTRUC;
        }
        /* Validate any trailing transform attributes within xlen */
        attr_off = IKEV2_TRANSFORM_HDR_LEN;
        while (attr_off < xlen) {
            int32_t alen = ikev2_transform_attr_decode(
                prop_body + off + attr_off,
                xlen - attr_off,
                NULL,
                NULL,
                NULL
            );
            if (alen < 0) {
                return alen;
            }
            attr_off += (uint32_t)alen;
        }
        if (out_entries != NULL && count < max_entries) {
            uint32_t base = count * 4u;
            out_entries[base + 0u] = xtype;
            out_entries[base + 1u] = xid;
            out_entries[base + 2u] = off;
            out_entries[base + 3u] = xlen;
        }
        count++;
        off += xlen;
        if (last_sub == IKEV2_SUBSTRUC_LAST) {
            break;
        }
    }
    if (off != prop_body_len) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    if (expected_count != 0u && count != expected_count) {
        return IPSEC_ERR_BAD_SUBSTRUC;
    }
    return (int32_t)count;
}

/*
 * Walk all proposals inside an IKEv2 SA payload body (after the 4B payload hdr).
 * Validates every proposal and every nested transform + attribute.
 * If out_entries != NULL, writes 6 uint32_t words per proposal:
 *   [0] proposal_num
 *   [1] protocol_id
 *   [2] spi_size
 *   [3] num_transforms
 *   [4] offset (relative to sa_body)
 *   [5] proposal_len
 * Returns number of proposals walked on success, or negative error code.
 */
WASM_EXPORT int32_t ikev2_walk_proposals(
    const uint8_t *sa_body,
    uint32_t sa_body_len,
    uint32_t *out_entries,
    uint32_t max_entries
) {
    uint32_t off = 0u;
    uint32_t count = 0u;

    if (sa_body == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (sa_body_len == 0u) {
        return IPSEC_ERR_TRUNCATED;
    }

    while (off < sa_body_len) {
        uint32_t last_sub = 0u;
        uint32_t prop_len = 0u;
        uint32_t prop_num = 0u;
        uint32_t proto_id = 0u;
        uint32_t spi_size = 0u;
        uint32_t num_xforms = 0u;
        uint32_t xform_off;
        int32_t rc;

        if (count >= IKEV2_MAX_WALK_ITEMS) {
            return IPSEC_ERR_LOOP_LIMIT;
        }
        rc = ikev2_proposal_hdr_decode(
            sa_body + off,
            sa_body_len - off,
            &last_sub,
            &prop_len,
            &prop_num,
            &proto_id,
            &spi_size,
            &num_xforms
        );
        if (rc < 0) {
            return rc;
        }
        if (last_sub != IKEV2_SUBSTRUC_LAST && last_sub != IKEV2_SUBSTRUC_MORE_PROP) {
            return IPSEC_ERR_BAD_SUBSTRUC;
        }
        xform_off = IKEV2_PROPOSAL_HDR_LEN + spi_size;
        rc = ikev2_walk_transforms(
            sa_body + off + xform_off,
            prop_len - xform_off,
            num_xforms,
            NULL,
            0u
        );
        if (rc < 0) {
            return rc;
        }
        if (out_entries != NULL && count < max_entries) {
            uint32_t base = count * 6u;
            out_entries[base + 0u] = prop_num;
            out_entries[base + 1u] = proto_id;
            out_entries[base + 2u] = spi_size;
            out_entries[base + 3u] = num_xforms;
            out_entries[base + 4u] = off;
            out_entries[base + 5u] = prop_len;
        }
        count++;
        off += prop_len;
        if (last_sub == IKEV2_SUBSTRUC_LAST) {
            break;
        }
    }
    if (off != sa_body_len) {
        return IPSEC_ERR_BAD_LENGTH;
    }
    return (int32_t)count;
}

/* =========================================================================
 * 5. RFC 4303 / RFC 6479 64-bit Sliding Anti-Replay Window
 *
 * Pure 32-bit arithmetic over (seq_hi, seq_lo) and 64-bit bitmap
 * (bitmap_hi, bitmap_lo) to avoid any compiler 64-bit helper imports.
 *
 * state layout (4 x uint32_t):
 *   state[0] = last_seq_lo
 *   state[1] = last_seq_hi
 *   state[2] = bitmap_lo  (bit 0 represents last_seq)
 *   state[3] = bitmap_hi  (bit 31 represents last_seq - 63)
 * ========================================================================= */

INTERNAL int u64_gt(uint32_t a_hi, uint32_t a_lo, uint32_t b_hi, uint32_t b_lo) {
    if (a_hi != b_hi) {
        return a_hi > b_hi;
    }
    return a_lo > b_lo;
}

/* Compute a - b assuming a >= b. Returns 1 if result fits in 0..63, else 0. */
INTERNAL int u64_diff_lt64(
    uint32_t a_hi,
    uint32_t a_lo,
    uint32_t b_hi,
    uint32_t b_lo,
    uint32_t *out_diff
) {
    uint32_t d_lo = a_lo - b_lo;
    uint32_t borrow = (a_lo < b_lo) ? 1u : 0u;
    uint32_t d_hi = a_hi - b_hi - borrow;

    if (d_hi != 0u || d_lo >= IPSEC_REPLAY_WINDOW_BITS) {
        return 0;
    }
    *out_diff = d_lo;
    return 1;
}

INTERNAL int replay_bit_test(const uint32_t *state, uint32_t bit_idx) {
    if (bit_idx < 32u) {
        return (int)((state[2] >> bit_idx) & 1u);
    }
    return (int)((state[3] >> (bit_idx - 32u)) & 1u);
}

INTERNAL void replay_bit_set(uint32_t *state, uint32_t bit_idx) {
    if (bit_idx < 32u) {
        state[2] |= (1u << bit_idx);
    } else {
        state[3] |= (1u << (bit_idx - 32u));
    }
}

INTERNAL void replay_shift_left(uint32_t *state, uint32_t shift) {
    if (shift == 0u) {
        return;
    }
    if (shift >= IPSEC_REPLAY_WINDOW_BITS) {
        state[2] = 0u;
        state[3] = 0u;
        return;
    }
    if (shift >= 32u) {
        state[3] = state[2] << (shift - 32u);
        state[2] = 0u;
        return;
    }
    state[3] = (state[3] << shift) | (state[2] >> (32u - shift));
    state[2] = state[2] << shift;
}

/*
 * Reset caller-supplied 4-word anti-replay state.
 */
WASM_EXPORT int32_t ipsec_replay_state_reset(uint32_t *state) {
    if (state == NULL) {
        return IPSEC_ERR_INVALID;
    }
    state[0] = 0u;
    state[1] = 0u;
    state[2] = 0u;
    state[3] = 0u;
    return IPSEC_OK;
}

/*
 * Check whether (seq_hi, seq_lo) would be accepted without mutating state.
 * Returns:
 *   IPSEC_REPLAY_ACCEPT (1) if fresh and within window (or above last_seq)
 *   IPSEC_ERR_BAD_SEQ (-13) if seq == 0
 *   IPSEC_ERR_REPLAY_DUP (-14) if already seen
 *   IPSEC_ERR_REPLAY_OLD (-15) if older than window (diff >= 64)
 */
WASM_EXPORT int32_t ipsec_replay_state_check(
    const uint32_t *state,
    uint32_t seq_hi,
    uint32_t seq_lo
) {
    uint32_t last_lo;
    uint32_t last_hi;
    uint32_t diff = 0u;

    if (state == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (seq_hi == 0u && seq_lo == 0u) {
        return IPSEC_ERR_BAD_SEQ;
    }
    last_lo = state[0];
    last_hi = state[1];
    if (u64_gt(seq_hi, seq_lo, last_hi, last_lo)) {
        return IPSEC_REPLAY_ACCEPT;
    }
    if (!u64_diff_lt64(last_hi, last_lo, seq_hi, seq_lo, &diff)) {
        return IPSEC_ERR_REPLAY_OLD;
    }
    if (replay_bit_test(state, diff) != 0) {
        return IPSEC_ERR_REPLAY_DUP;
    }
    return IPSEC_REPLAY_ACCEPT;
}

/*
 * Check and update caller-supplied 64-bit sliding anti-replay window.
 * Only mutates state when the sequence number is accepted.
 * Returns IPSEC_REPLAY_ACCEPT (1) if accepted, or negative error code.
 */
WASM_EXPORT int32_t ipsec_replay_state_update(
    uint32_t *state,
    uint32_t seq_hi,
    uint32_t seq_lo
) {
    uint32_t last_lo;
    uint32_t last_hi;
    uint32_t diff = 0u;

    if (state == NULL) {
        return IPSEC_ERR_INVALID;
    }
    if (seq_hi == 0u && seq_lo == 0u) {
        return IPSEC_ERR_BAD_SEQ;
    }
    last_lo = state[0];
    last_hi = state[1];
    if (u64_gt(seq_hi, seq_lo, last_hi, last_lo)) {
        if (u64_diff_lt64(seq_hi, seq_lo, last_hi, last_lo, &diff)) {
            replay_shift_left(state, diff);
            replay_bit_set(state, 0u);
        } else {
            state[2] = 1u;
            state[3] = 0u;
        }
        state[0] = seq_lo;
        state[1] = seq_hi;
        return IPSEC_REPLAY_ACCEPT;
    }
    if (!u64_diff_lt64(last_hi, last_lo, seq_hi, seq_lo, &diff)) {
        return IPSEC_ERR_REPLAY_OLD;
    }
    if (replay_bit_test(state, diff) != 0) {
        return IPSEC_ERR_REPLAY_DUP;
    }
    replay_bit_set(state, diff);
    return IPSEC_REPLAY_ACCEPT;
}

/* Convenience exports over the default static anti-replay state. */

WASM_EXPORT void ipsec_replay_reset(void) {
    (void)ipsec_replay_state_reset(g_replay_state);
}

WASM_EXPORT int32_t ipsec_replay_check(uint32_t seq_hi, uint32_t seq_lo) {
    return ipsec_replay_state_check(g_replay_state, seq_hi, seq_lo);
}

WASM_EXPORT int32_t ipsec_replay_update(uint32_t seq_hi, uint32_t seq_lo) {
    return ipsec_replay_state_update(g_replay_state, seq_hi, seq_lo);
}

WASM_EXPORT uint32_t ipsec_replay_get_last_seq_lo(void) {
    return g_replay_state[0];
}

WASM_EXPORT uint32_t ipsec_replay_get_last_seq_hi(void) {
    return g_replay_state[1];
}

WASM_EXPORT uint32_t ipsec_replay_get_bitmap_lo(void) {
    return g_replay_state[2];
}

WASM_EXPORT uint32_t ipsec_replay_get_bitmap_hi(void) {
    return g_replay_state[3];
}
