/*
 * Standalone freestanding wasm32 OpenPGP (RFC 4880 / RFC 9580) codec.
 *
 * Implements:
 *   - OpenPGP CRC-24 ASCII armor checksum (init 0xB704CE, poly 0x1864CFB)
 *   - Old-format (1/2/4-byte/indeterminate, 4-bit tag) and new-format
 *     (1/2/5-byte/partial body, 6-bit tag) packet header encode/decode
 *   - Concatenated packet stream walker with bounds and partial-chain checks
 *   - Header decoders: Signature (v4/v6), Public Key (v4/v6),
 *     Literal Data ('b'/'t'/'u'), PKESK (v3/v6), SKESK (v4/v6)
 *   - S2K (String-to-Key) encoded iteration count decoder and encoder
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports (-fno-builtin + volatile loops).
 *   - Exported integer params use uint8_t/uint32_t (no signed char ABI).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module version & status codes ---- */

#define PGP_VERSION         0x00010000u

#define PGP_OK              0
#define PGP_ERR_INVALID     (-1)
#define PGP_ERR_TRUNCATED   (-2)
#define PGP_ERR_OVERFLOW    (-3)
#define PGP_ERR_UNSUPPORTED (-4)

/* ---- OpenPGP CRC-24 constants (RFC 4880 / RFC 9580 section 6.1) ---- */

#define PGP_CRC24_INIT      0x00B704CEu
#define PGP_CRC24_POLY      0x01864CFBu
#define PGP_CRC24_MASK      0x00FFFFFFu

/* ---- Common OpenPGP packet tag IDs ---- */

#define PGP_TAG_RESERVED    0u
#define PGP_TAG_PKESK       1u
#define PGP_TAG_SIGNATURE   2u
#define PGP_TAG_SKESK       3u
#define PGP_TAG_ONEPASS_SIG 4u
#define PGP_TAG_SECRET_KEY  5u
#define PGP_TAG_PUBLIC_KEY  6u
#define PGP_TAG_SECRET_SUB  7u
#define PGP_TAG_COMPRESSED  8u
#define PGP_TAG_SEIPD       18u
#define PGP_TAG_MARKER      10u
#define PGP_TAG_LITERAL     11u
#define PGP_TAG_TRUST       12u
#define PGP_TAG_USER_ID     13u
#define PGP_TAG_PUBLIC_SUB  14u
#define PGP_TAG_USER_ATTR   17u
#define PGP_TAG_MDC         19u

/* ---- Scratch buffer for JS/wasm interop ---- */

#define PGP_SCRATCH_CAP     65536u
static uint8_t g_scratch[PGP_SCRATCH_CAP];

/* ---- Volatile memory helpers (prevent clang emitting memset/memcpy) ---- */

INTERNAL void pgp_memzero(void *dst, uint32_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void pgp_memcpy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const uint8_t *s = src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Big-endian readers/writers ---- */

INTERNAL uint32_t pgp_read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

INTERNAL uint32_t pgp_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

INTERNAL void pgp_write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void pgp_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* ---- Decoded wire structures (all uint32_t for uniform wasm layout) ---- */

typedef struct {
    uint32_t tag;
    uint32_t body_len;
    uint32_t hdr_len;
    uint32_t is_new_fmt;
    uint32_t is_partial;
    uint32_t is_indeterminate;
    uint32_t length_type;
} PgpPacketHeader;

typedef struct {
    uint32_t version;
    uint32_t sig_type;
    uint32_t pubkey_algo;
    uint32_t hash_algo;
    uint32_t hashed_subpkt_off;
    uint32_t hashed_subpkt_len;
    uint32_t unhashed_subpkt_off;
    uint32_t unhashed_subpkt_len;
    uint32_t left16_off;
    uint32_t salt_len;
} PgpSigHeader;

typedef struct {
    uint32_t version;
    uint32_t created;
    uint32_t pubkey_algo;
    uint32_t key_material_off;
    uint32_t key_material_len;
} PgpPubKeyHeader;

typedef struct {
    uint32_t format;
    uint32_t filename_off;
    uint32_t filename_len;
    uint32_t date;
    uint32_t data_off;
    uint32_t data_len;
} PgpLiteralHeader;

typedef struct {
    uint32_t version;
    uint32_t pubkey_algo;
    uint32_t key_version;
    uint32_t key_id_off;
    uint32_t key_id_len;
    uint32_t hdr_len;
} PgpPkeskHeader;

typedef struct {
    uint32_t version;
    uint32_t cipher_algo;
    uint32_t aead_algo;
    uint32_t s2k_type;
    uint32_t s2k_hash_algo;
    uint32_t s2k_count_octet;
    uint32_t hdr_len;
} PgpSkeskHeader;

/* ---- Utility exports ---- */

WASM_EXPORT uint32_t pgp_version(void) {
    return PGP_VERSION;
}

WASM_EXPORT uint8_t *pgp_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t pgp_scratch_cap(void) {
    return PGP_SCRATCH_CAP;
}

/* ---- OpenPGP CRC-24 (RFC 4880 / RFC 9580 section 6.1) ---- */

WASM_EXPORT uint32_t pgp_crc24_init(void) {
    return PGP_CRC24_INIT;
}

WASM_EXPORT uint32_t pgp_crc24_update(uint32_t crc, const uint8_t *data, uint32_t len) {
    uint32_t i;
    uint32_t j;
    if (!data && len > 0u) {
        return crc & PGP_CRC24_MASK;
    }
    crc &= PGP_CRC24_MASK;
    for (i = 0u; i < len; i++) {
        crc ^= ((uint32_t)data[i]) << 16;
        for (j = 0u; j < 8u; j++) {
            crc <<= 1;
            if ((crc & 0x01000000u) != 0u) {
                crc ^= PGP_CRC24_POLY;
            }
        }
    }
    return crc & PGP_CRC24_MASK;
}

WASM_EXPORT uint32_t pgp_crc24_compute(const uint8_t *data, uint32_t len) {
    return pgp_crc24_update(PGP_CRC24_INIT, data, len);
}

WASM_EXPORT uint32_t pgp_crc24_verify(const uint8_t *data, uint32_t len, uint32_t expected) {
    if (!data && len > 0u) {
        return 0u;
    }
    return (pgp_crc24_compute(data, len) == (expected & PGP_CRC24_MASK)) ? 1u : 0u;
}

WASM_EXPORT int32_t pgp_crc24_encode_be(uint32_t crc, uint8_t *out, uint32_t out_cap) {
    if (!out || out_cap < 3u) {
        return PGP_ERR_TRUNCATED;
    }
    out[0] = (uint8_t)((crc >> 16) & 0xFFu);
    out[1] = (uint8_t)((crc >> 8) & 0xFFu);
    out[2] = (uint8_t)(crc & 0xFFu);
    return 3;
}

WASM_EXPORT uint32_t pgp_crc24_decode_be(const uint8_t *in, uint32_t in_len) {
    if (!in || in_len < 3u) {
        return 0u;
    }
    return ((uint32_t)in[0] << 16) | ((uint32_t)in[1] << 8) | (uint32_t)in[2];
}

/* ---- New-format length decoder helper ---- */

WASM_EXPORT int32_t pgp_pkt_decode_new_len(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_len,
    uint32_t *out_consumed,
    uint32_t *out_is_partial
) {
    uint32_t o1;
    if (!buf || !out_len || !out_consumed || !out_is_partial) {
        return PGP_ERR_INVALID;
    }
    if (buf_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    o1 = (uint32_t)buf[0];
    *out_is_partial = 0u;

    if (o1 < 192u) {
        *out_len = o1;
        *out_consumed = 1u;
        return PGP_OK;
    }
    if (o1 <= 223u) {
        if (buf_len < 2u) {
            return PGP_ERR_TRUNCATED;
        }
        *out_len = ((o1 - 192u) << 8) + (uint32_t)buf[1] + 192u;
        *out_consumed = 2u;
        return PGP_OK;
    }
    if (o1 == 255u) {
        if (buf_len < 5u) {
            return PGP_ERR_TRUNCATED;
        }
        *out_len = pgp_read_be32(buf + 1u);
        *out_consumed = 5u;
        return PGP_OK;
    }
    /* 224 <= o1 <= 254: partial body length = 1 << (o1 & 0x1F) */
    *out_len = 1u << (o1 & 0x1Fu);
    *out_consumed = 1u;
    *out_is_partial = 1u;
    return PGP_OK;
}

/* ---- Packet Tag & Length decoder (old and new formats) ---- */

WASM_EXPORT int32_t pgp_pkt_decode_header(
    const uint8_t *buf,
    uint32_t buf_len,
    PgpPacketHeader *out
) {
    uint32_t tag_byte;
    if (!buf || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpPacketHeader));
    if (buf_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    tag_byte = (uint32_t)buf[0];
    /* Bit 7 must always be 1 */
    if ((tag_byte & 0x80u) == 0u) {
        return PGP_ERR_INVALID;
    }

    if ((tag_byte & 0x40u) == 0u) {
        /* Old packet format */
        uint32_t tag = (tag_byte >> 2) & 0x0Fu;
        uint32_t lt = tag_byte & 0x03u;
        if (tag == PGP_TAG_RESERVED) {
            return PGP_ERR_INVALID;
        }
        out->tag = tag;
        out->is_new_fmt = 0u;
        out->length_type = lt;

        if (lt == 0u) {
            if (buf_len < 2u) {
                return PGP_ERR_TRUNCATED;
            }
            out->body_len = (uint32_t)buf[1];
            out->hdr_len = 2u;
        } else if (lt == 1u) {
            if (buf_len < 3u) {
                return PGP_ERR_TRUNCATED;
            }
            out->body_len = pgp_read_be16(buf + 1u);
            out->hdr_len = 3u;
        } else if (lt == 2u) {
            if (buf_len < 5u) {
                return PGP_ERR_TRUNCATED;
            }
            out->body_len = pgp_read_be32(buf + 1u);
            out->hdr_len = 5u;
        } else {
            /* lt == 3: indeterminate length */
            out->body_len = 0u;
            out->hdr_len = 1u;
            out->is_indeterminate = 1u;
        }
        return PGP_OK;
    } else {
        /* New packet format */
        uint32_t tag = tag_byte & 0x3Fu;
        uint32_t consumed = 0u;
        uint32_t is_partial = 0u;
        uint32_t body_len = 0u;
        int32_t rc;
        if (tag == PGP_TAG_RESERVED) {
            return PGP_ERR_INVALID;
        }
        rc = pgp_pkt_decode_new_len(buf + 1u, buf_len - 1u, &body_len, &consumed, &is_partial);
        if (rc != PGP_OK) {
            return rc;
        }
        out->tag = tag;
        out->body_len = body_len;
        out->hdr_len = 1u + consumed;
        out->is_new_fmt = 1u;
        out->is_partial = is_partial;
        out->length_type = is_partial ? 3u : consumed;
        return PGP_OK;
    }
}

/* ---- Packet Tag & Length encoders ---- */

WASM_EXPORT int32_t pgp_pkt_encode_old_header(
    uint8_t tag,
    uint32_t body_len,
    uint32_t indeterminate,
    uint8_t *out,
    uint32_t out_cap
) {
    if (!out || tag == 0u || tag > 15u) {
        return PGP_ERR_INVALID;
    }
    if (indeterminate != 0u) {
        if (out_cap < 1u) {
            return PGP_ERR_TRUNCATED;
        }
        out[0] = (uint8_t)(0x80u | ((uint32_t)tag << 2) | 3u);
        return 1;
    }
    if (body_len <= 0xFFu) {
        if (out_cap < 2u) {
            return PGP_ERR_TRUNCATED;
        }
        out[0] = (uint8_t)(0x80u | ((uint32_t)tag << 2) | 0u);
        out[1] = (uint8_t)body_len;
        return 2;
    }
    if (body_len <= 0xFFFFu) {
        if (out_cap < 3u) {
            return PGP_ERR_TRUNCATED;
        }
        out[0] = (uint8_t)(0x80u | ((uint32_t)tag << 2) | 1u);
        pgp_write_be16(out + 1u, body_len);
        return 3;
    }
    if (out_cap < 5u) {
        return PGP_ERR_TRUNCATED;
    }
    out[0] = (uint8_t)(0x80u | ((uint32_t)tag << 2) | 2u);
    pgp_write_be32(out + 1u, body_len);
    return 5;
}

WASM_EXPORT int32_t pgp_pkt_encode_new_header(
    uint8_t tag,
    uint32_t body_len,
    uint8_t *out,
    uint32_t out_cap
) {
    if (!out || tag == 0u || tag > 63u) {
        return PGP_ERR_INVALID;
    }
    if (body_len < 192u) {
        if (out_cap < 2u) {
            return PGP_ERR_TRUNCATED;
        }
        out[0] = (uint8_t)(0xC0u | (uint32_t)tag);
        out[1] = (uint8_t)body_len;
        return 2;
    }
    if (body_len <= 8383u) {
        uint32_t adj = body_len - 192u;
        if (out_cap < 3u) {
            return PGP_ERR_TRUNCATED;
        }
        out[0] = (uint8_t)(0xC0u | (uint32_t)tag);
        out[1] = (uint8_t)((adj >> 8) + 192u);
        out[2] = (uint8_t)(adj & 0xFFu);
        return 3;
    }
    if (out_cap < 6u) {
        return PGP_ERR_TRUNCATED;
    }
    out[0] = (uint8_t)(0xC0u | (uint32_t)tag);
    out[1] = 255u;
    pgp_write_be32(out + 2u, body_len);
    return 6;
}

WASM_EXPORT int32_t pgp_pkt_encode_new_partial(
    uint8_t tag,
    uint8_t power,
    uint8_t *out,
    uint32_t out_cap
) {
    if (!out || tag == 0u || tag > 63u || power > 30u) {
        return PGP_ERR_INVALID;
    }
    if (out_cap < 2u) {
        return PGP_ERR_TRUNCATED;
    }
    out[0] = (uint8_t)(0xC0u | (uint32_t)tag);
    out[1] = (uint8_t)(224u + (uint32_t)power);
    return 2;
}

WASM_EXPORT int32_t pgp_pkt_encode_partial_cont(
    uint8_t power,
    uint8_t *out,
    uint32_t out_cap
) {
    if (!out || power > 30u) {
        return PGP_ERR_INVALID;
    }
    if (out_cap < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    out[0] = (uint8_t)(224u + (uint32_t)power);
    return 1;
}

/* ---- Packet stream walker ---- */

WASM_EXPORT int32_t pgp_stream_next(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t offset,
    PgpPacketHeader *out_hdr,
    uint32_t *out_body_off,
    uint32_t *out_next_off
) {
    PgpPacketHeader hdr;
    int32_t rc;
    uint32_t pos;

    if (!buf || !out_hdr || !out_body_off || !out_next_off) {
        return PGP_ERR_INVALID;
    }
    if (offset >= buf_len) {
        return PGP_ERR_TRUNCATED;
    }

    rc = pgp_pkt_decode_header(buf + offset, buf_len - offset, &hdr);
    if (rc != PGP_OK) {
        return rc;
    }

    *out_hdr = hdr;
    pos = offset + hdr.hdr_len;
    *out_body_off = pos;

    if (hdr.is_indeterminate != 0u) {
        /* Indeterminate old-format packet runs to end of stream */
        *out_next_off = buf_len;
        return PGP_OK;
    }

    if (hdr.is_partial == 0u) {
        if (hdr.body_len > buf_len - pos) {
            return PGP_ERR_TRUNCATED;
        }
        *out_next_off = pos + hdr.body_len;
        return PGP_OK;
    }

    /* New-format partial body length chain */
    {
        uint32_t chunk_len = hdr.body_len;
        uint32_t is_partial = 1u;
        uint32_t consumed = 0u;
        for (;;) {
            if (chunk_len > buf_len - pos) {
                return PGP_ERR_TRUNCATED;
            }
            pos += chunk_len;
            if (is_partial == 0u) {
                break;
            }
            if (pos >= buf_len) {
                return PGP_ERR_TRUNCATED;
            }
            rc = pgp_pkt_decode_new_len(buf + pos, buf_len - pos, &chunk_len, &consumed, &is_partial);
            if (rc != PGP_OK) {
                return rc;
            }
            pos += consumed;
        }
        *out_next_off = pos;
    }
    return PGP_OK;
}

WASM_EXPORT int32_t pgp_stream_walk(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t *out_count
) {
    uint32_t offset = 0u;
    uint32_t count = 0u;
    PgpPacketHeader hdr;
    uint32_t body_off = 0u;
    uint32_t next_off = 0u;
    int32_t rc;

    if (!out_count) {
        return PGP_ERR_INVALID;
    }
    *out_count = 0u;
    if (!buf && buf_len > 0u) {
        return PGP_ERR_INVALID;
    }

    while (offset < buf_len) {
        rc = pgp_stream_next(buf, buf_len, offset, &hdr, &body_off, &next_off);
        if (rc != PGP_OK) {
            return rc;
        }
        if (next_off <= offset) {
            return PGP_ERR_INVALID;
        }
        count++;
        offset = next_off;
    }
    *out_count = count;
    return PGP_OK;
}

WASM_EXPORT int32_t pgp_stream_packet_count(const uint8_t *buf, uint32_t buf_len) {
    uint32_t count = 0u;
    int32_t rc = pgp_stream_walk(buf, buf_len, &count);
    if (rc != PGP_OK) {
        return rc;
    }
    return (int32_t)count;
}

/* ---- Signature Packet header decoder (v4 RFC 4880 / v6 RFC 9580) ---- */

WASM_EXPORT int32_t pgp_sig_decode_header(
    const uint8_t *body,
    uint32_t body_len,
    PgpSigHeader *out
) {
    uint32_t version;
    if (!body || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpSigHeader));
    if (body_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    version = (uint32_t)body[0];

    if (version == 4u) {
        uint32_t hashed_len;
        uint32_t unhashed_len;
        uint32_t off;
        if (body_len < 8u) {
            return PGP_ERR_TRUNCATED;
        }
        hashed_len = pgp_read_be16(body + 4u);
        if (hashed_len > body_len - 6u) {
            return PGP_ERR_TRUNCATED;
        }
        off = 6u + hashed_len;
        if (body_len - off < 2u) {
            return PGP_ERR_TRUNCATED;
        }
        unhashed_len = pgp_read_be16(body + off);
        off += 2u;
        if (unhashed_len > body_len - off) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 4u;
        out->sig_type = (uint32_t)body[1];
        out->pubkey_algo = (uint32_t)body[2];
        out->hash_algo = (uint32_t)body[3];
        out->hashed_subpkt_off = 6u;
        out->hashed_subpkt_len = hashed_len;
        out->unhashed_subpkt_off = 6u + hashed_len + 2u;
        out->unhashed_subpkt_len = unhashed_len;
        out->left16_off = off + unhashed_len;
        out->salt_len = 0u;
        return PGP_OK;
    }

    if (version == 6u) {
        uint32_t hashed_len;
        uint32_t unhashed_len;
        uint32_t off;
        if (body_len < 12u) {
            return PGP_ERR_TRUNCATED;
        }
        hashed_len = pgp_read_be32(body + 4u);
        if (hashed_len > body_len - 8u) {
            return PGP_ERR_TRUNCATED;
        }
        off = 8u + hashed_len;
        if (body_len - off < 4u) {
            return PGP_ERR_TRUNCATED;
        }
        unhashed_len = pgp_read_be32(body + off);
        off += 4u;
        if (unhashed_len > body_len - off) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 6u;
        out->sig_type = (uint32_t)body[1];
        out->pubkey_algo = (uint32_t)body[2];
        out->hash_algo = (uint32_t)body[3];
        out->hashed_subpkt_off = 8u;
        out->hashed_subpkt_len = hashed_len;
        out->unhashed_subpkt_off = 8u + hashed_len + 4u;
        out->unhashed_subpkt_len = unhashed_len;
        out->left16_off = off + unhashed_len;
        /* Optional salt length byte immediately follows 2-byte left16 hash prefix */
        if (body_len - out->left16_off >= 3u) {
            out->salt_len = (uint32_t)body[out->left16_off + 2u];
        } else {
            out->salt_len = 0u;
        }
        return PGP_OK;
    }

    return PGP_ERR_UNSUPPORTED;
}

/* ---- Public Key Packet header decoder (v4 RFC 4880 / v6 RFC 9580) ---- */

WASM_EXPORT int32_t pgp_pubkey_decode_header(
    const uint8_t *body,
    uint32_t body_len,
    PgpPubKeyHeader *out
) {
    uint32_t version;
    if (!body || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpPubKeyHeader));
    if (body_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    version = (uint32_t)body[0];

    if (version == 4u) {
        if (body_len < 6u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 4u;
        out->created = pgp_read_be32(body + 1u);
        out->pubkey_algo = (uint32_t)body[5];
        out->key_material_off = 6u;
        out->key_material_len = body_len - 6u;
        return PGP_OK;
    }

    if (version == 6u) {
        uint32_t mat_len;
        if (body_len < 10u) {
            return PGP_ERR_TRUNCATED;
        }
        mat_len = pgp_read_be32(body + 6u);
        if (mat_len > body_len - 10u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 6u;
        out->created = pgp_read_be32(body + 1u);
        out->pubkey_algo = (uint32_t)body[5];
        out->key_material_off = 10u;
        out->key_material_len = mat_len;
        return PGP_OK;
    }

    return PGP_ERR_UNSUPPORTED;
}

/* ---- Literal Data Packet header decoder (RFC 4880 / RFC 9580 sec 5.9) ---- */

WASM_EXPORT int32_t pgp_literal_decode_header(
    const uint8_t *body,
    uint32_t body_len,
    PgpLiteralHeader *out
) {
    uint32_t fmt;
    uint32_t name_len;
    uint32_t hdr_len;
    if (!body || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpLiteralHeader));
    if (body_len < 6u) {
        return PGP_ERR_TRUNCATED;
    }
    fmt = (uint32_t)body[0];
    if (fmt != (uint32_t)'b' && fmt != (uint32_t)'t' && fmt != (uint32_t)'u') {
        return PGP_ERR_INVALID;
    }
    name_len = (uint32_t)body[1];
    hdr_len = 2u + name_len + 4u;
    if (hdr_len > body_len) {
        return PGP_ERR_TRUNCATED;
    }
    out->format = fmt;
    out->filename_off = 2u;
    out->filename_len = name_len;
    out->date = pgp_read_be32(body + 2u + name_len);
    out->data_off = hdr_len;
    out->data_len = body_len - hdr_len;
    return PGP_OK;
}

/* ---- PKESK Packet header decoder (v3 RFC 4880 / v6 RFC 9580) ---- */

WASM_EXPORT int32_t pgp_pkesk_decode_header(
    const uint8_t *body,
    uint32_t body_len,
    PgpPkeskHeader *out
) {
    uint32_t version;
    if (!body || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpPkeskHeader));
    if (body_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    version = (uint32_t)body[0];

    if (version == 3u) {
        if (body_len < 10u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 3u;
        out->key_version = 4u;
        out->key_id_off = 1u;
        out->key_id_len = 8u;
        out->pubkey_algo = (uint32_t)body[9];
        out->hdr_len = 10u;
        return PGP_OK;
    }

    if (version == 6u) {
        uint32_t info_len;
        if (body_len < 3u) {
            return PGP_ERR_TRUNCATED;
        }
        info_len = (uint32_t)body[1];
        if (info_len > body_len - 3u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 6u;
        if (info_len > 0u) {
            out->key_version = (uint32_t)body[2];
            out->key_id_off = 3u;
            out->key_id_len = info_len - 1u;
        } else {
            out->key_version = 0u;
            out->key_id_off = 2u;
            out->key_id_len = 0u;
        }
        out->pubkey_algo = (uint32_t)body[2u + info_len];
        out->hdr_len = 3u + info_len;
        return PGP_OK;
    }

    return PGP_ERR_UNSUPPORTED;
}

/* ---- SKESK Packet header decoder (v4 RFC 4880 / v6 RFC 9580) ---- */

WASM_EXPORT int32_t pgp_skesk_decode_header(
    const uint8_t *body,
    uint32_t body_len,
    PgpSkeskHeader *out
) {
    uint32_t version;
    if (!body || !out) {
        return PGP_ERR_INVALID;
    }
    pgp_memzero(out, (uint32_t)sizeof(PgpSkeskHeader));
    if (body_len < 1u) {
        return PGP_ERR_TRUNCATED;
    }
    version = (uint32_t)body[0];

    if (version == 4u) {
        if (body_len < 3u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 4u;
        out->cipher_algo = (uint32_t)body[1];
        out->aead_algo = 0u;
        out->s2k_type = (uint32_t)body[2];
        out->hdr_len = 3u;
        if (body_len >= 4u) {
            out->s2k_hash_algo = (uint32_t)body[3];
            out->hdr_len = 4u;
        }
        /* Iterated & Salted S2K (type 3): 1B hash + 8B salt + 1B count */
        if (out->s2k_type == 3u && body_len >= 13u) {
            out->s2k_count_octet = (uint32_t)body[12];
            out->hdr_len = 13u;
        }
        return PGP_OK;
    }

    if (version == 6u) {
        uint32_t count;
        uint32_t s2k_len;
        if (body_len < 5u) {
            return PGP_ERR_TRUNCATED;
        }
        count = (uint32_t)body[1];
        if (count < 3u || count > body_len - 2u) {
            return PGP_ERR_TRUNCATED;
        }
        s2k_len = (uint32_t)body[4];
        if (s2k_len > count - 3u) {
            return PGP_ERR_TRUNCATED;
        }
        out->version = 6u;
        out->cipher_algo = (uint32_t)body[2];
        out->aead_algo = (uint32_t)body[3];
        out->hdr_len = 2u + count;
        if (s2k_len >= 1u) {
            out->s2k_type = (uint32_t)body[5];
        }
        if (s2k_len >= 2u) {
            out->s2k_hash_algo = (uint32_t)body[6];
        }
        if (out->s2k_type == 3u && s2k_len >= 11u) {
            out->s2k_count_octet = (uint32_t)body[15];
        }
        return PGP_OK;
    }

    return PGP_ERR_UNSUPPORTED;
}

/* ---- S2K encoded iteration count (RFC 4880 / RFC 9580 sec 3.7.1.3) ---- */

WASM_EXPORT uint32_t pgp_s2k_decode_count(uint8_t c) {
    uint32_t mant = 16u + ((uint32_t)c & 15u);
    uint32_t exp = ((uint32_t)c >> 4) + 6u;
    return mant << exp;
}

WASM_EXPORT uint8_t pgp_s2k_encode_count(uint32_t iterations) {
    uint32_t c;
    for (c = 0u; c < 256u; c++) {
        if (pgp_s2k_decode_count((uint8_t)c) >= iterations) {
            return (uint8_t)c;
        }
    }
    return 255u;
}
