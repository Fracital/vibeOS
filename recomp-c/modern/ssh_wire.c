/*
 * Standalone freestanding wasm32 SSH wire-format codec and public-key parser.
 *
 * Specifications:
 *   - RFC 4251: SSH Protocol Architecture (Section 5 data types, Section 6 names)
 *   - RFC 4253: SSH Transport Layer Protocol (Section 6 binary packet protocol,
 *               Section 6.6 public key algorithms / ssh-rsa)
 *   - RFC 5656: Elliptic Curve Algorithm Integration (ecdsa-sha2-nistp256/384/521)
 *   - RFC 8709: Ed25519 and Ed448 Public Key Algorithms (ssh-ed25519)
 *   - OpenSSH authorized_keys line format and unpadded SHA256:<base64> fingerprint
 *   - FIPS 180-4: SHA-256
 *   - RFC 4648: Base64 encoding and decoding
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Version and status codes ---- */

#define SSH_WIRE_VERSION 0x00010000u

#define SSH_OK               0
#define SSH_ERR_INVALID     (-1)
#define SSH_ERR_OVERFLOW    (-2)
#define SSH_ERR_TRUNCATED   (-3)
#define SSH_ERR_FORMAT      (-4)
#define SSH_ERR_UNSUPPORTED (-5)
#define SSH_ERR_MISMATCH    (-6)
#define SSH_ERR_PADDING     (-7)

/* ---- Key type identifiers ---- */

#define SSH_KEY_UNKNOWN     0u
#define SSH_KEY_ED25519     1u
#define SSH_KEY_RSA         2u
#define SSH_KEY_ECDSA_P256  3u
#define SSH_KEY_ECDSA_P384  4u
#define SSH_KEY_ECDSA_P521  5u

/* ---- RFC 4253 defaults ---- */

#define SSH_DEFAULT_BLOCK_SIZE   8u
#define SSH_MIN_PACKET_SIZE      16u
#define SSH_MIN_PADDING_LEN      4u
#define SSH_MAX_PADDING_LEN      255u
#define SSH_DEFAULT_MAX_PACKET   35000u
#define SSH_MAX_NAME_LEN         64u

#define SSH_FP_PREFIX_LEN        7u
#define SSH_FP_B64_LEN           43u
#define SSH_FP_TOTAL_LEN         50u

/* ---- Static buffers (64 KiB wasm32 stack limit) ---- */

#define SSH_SCRATCH_CAP          65536u
#define SSH_OUT_CAP              65536u
#define SSH_AUTHKEY_BLOB_CAP     8192u

static BYTE g_scratch[SSH_SCRATCH_CAP];
static BYTE g_out[SSH_OUT_CAP];
static BYTE g_authkey_blob[SSH_AUTHKEY_BLOB_CAP];

/* ---- Volatile memory helpers (prevent clang emitting memcpy/memset imports) ---- */

INTERNAL void ssh_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void ssh_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void ssh_memset_val(void *dst, BYTE val, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL INT32 ssh_memeq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL DWORD ssh_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL INT32 ssh_eq_lit(const BYTE *buf, DWORD len, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= len || buf[i] != (BYTE)lit[i]) {
            return 0;
        }
        i++;
    }
    return (i == len) ? 1 : 0;
}

/* ---- Big-endian integer helpers ---- */

INTERNAL DWORD ssh_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24)
         | ((DWORD)p[1] << 16)
         | ((DWORD)p[2] << 8)
         | ((DWORD)p[3]);
}

INTERNAL void ssh_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL QWORD ssh_load_be64(const BYTE *p) {
    return ((QWORD)ssh_load_be32(p) << 32) | (QWORD)ssh_load_be32(p + 4);
}

INTERNAL void ssh_store_be64(BYTE *p, QWORD v) {
    ssh_store_be32(p, (DWORD)(v >> 32));
    ssh_store_be32(p + 4, (DWORD)(v & 0xFFFFFFFFu));
}

INTERNAL DWORD ssh_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

/* ---- Buffer accessors for JS/wasm interop ---- */

WASM_EXPORT DWORD ssh_wire_version(void) {
    return SSH_WIRE_VERSION;
}

WASM_EXPORT BYTE *ssh_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ssh_scratch_cap(void) {
    return SSH_SCRATCH_CAP;
}

WASM_EXPORT BYTE *ssh_out_ptr(void) {
    return g_out;
}

WASM_EXPORT DWORD ssh_out_cap(void) {
    return SSH_OUT_CAP;
}

/* ---- RFC 4251 Section 5: Data type encode/decode ---- */

WASM_EXPORT INT32 ssh_encode_uint32(BYTE *out, DWORD out_cap, DWORD val) {
    if (!out || out_cap < 4u) {
        return SSH_ERR_OVERFLOW;
    }
    ssh_store_be32(out, val);
    return 4;
}

WASM_EXPORT INT32 ssh_decode_uint32(const BYTE *in, DWORD in_len, DWORD *out_val) {
    if (!in || !out_val) {
        return SSH_ERR_INVALID;
    }
    if (in_len < 4u) {
        return SSH_ERR_TRUNCATED;
    }
    *out_val = ssh_load_be32(in);
    return 4;
}

WASM_EXPORT INT32 ssh_encode_uint64(BYTE *out, DWORD out_cap, QWORD val) {
    if (!out || out_cap < 8u) {
        return SSH_ERR_OVERFLOW;
    }
    ssh_store_be64(out, val);
    return 8;
}

WASM_EXPORT INT32 ssh_decode_uint64(const BYTE *in, DWORD in_len, QWORD *out_val) {
    if (!in || !out_val) {
        return SSH_ERR_INVALID;
    }
    if (in_len < 8u) {
        return SSH_ERR_TRUNCATED;
    }
    *out_val = ssh_load_be64(in);
    return 8;
}

WASM_EXPORT INT32 ssh_encode_bool(BYTE *out, DWORD out_cap, BYTE val) {
    if (!out || out_cap < 1u) {
        return SSH_ERR_OVERFLOW;
    }
    out[0] = (val != 0u) ? 1u : 0u;
    return 1;
}

WASM_EXPORT INT32 ssh_decode_bool(const BYTE *in, DWORD in_len, BYTE *out_val) {
    if (!in || !out_val) {
        return SSH_ERR_INVALID;
    }
    if (in_len < 1u) {
        return SSH_ERR_TRUNCATED;
    }
    /* RFC 4251 Section 5: non-zero values MUST be interpreted as TRUE. */
    *out_val = (in[0] != 0u) ? 1u : 0u;
    return 1;
}

WASM_EXPORT INT32 ssh_encode_string(BYTE *out, DWORD out_cap,
                                    const BYTE *data, DWORD data_len) {
    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (data_len > 0u && !data) {
        return SSH_ERR_INVALID;
    }
    if (out_cap < 4u || data_len > out_cap - 4u) {
        return SSH_ERR_OVERFLOW;
    }
    ssh_store_be32(out, data_len);
    if (data_len > 0u) {
        ssh_memcpy(out + 4, data, data_len);
    }
    return (INT32)(4u + data_len);
}

WASM_EXPORT INT32 ssh_encode_cstring(BYTE *out, DWORD out_cap, const BYTE *cstr) {
    DWORD len;
    if (!out || !cstr) {
        return SSH_ERR_INVALID;
    }
    len = ssh_cstr_len(cstr);
    return ssh_encode_string(out, out_cap, cstr, len);
}

WASM_EXPORT INT32 ssh_decode_string(const BYTE *in, DWORD in_len,
                                    DWORD *out_data_off, DWORD *out_data_len) {
    DWORD len;
    if (!in || !out_data_off || !out_data_len) {
        return SSH_ERR_INVALID;
    }
    if (in_len < 4u) {
        return SSH_ERR_TRUNCATED;
    }
    len = ssh_load_be32(in);
    if (len > in_len - 4u) {
        return SSH_ERR_TRUNCATED;
    }
    *out_data_off = 4u;
    *out_data_len = len;
    return (INT32)(4u + len);
}

/* ---- RFC 4251 Section 5 & Section 6: name-list ---- */

INTERNAL INT32 ssh_is_valid_name_char(BYTE c) {
    /* RFC 4251 Section 6: printable US-ASCII without ',' (0x2C) or control chars. */
    if (c < 0x21u || c > 0x7Eu || c == (BYTE)',') {
        return 0;
    }
    return 1;
}

INTERNAL INT32 ssh_validate_namelist_bytes(const BYTE *data, DWORD len, DWORD *out_count) {
    DWORD i = 0u;
    DWORD count = 0u;
    DWORD item_len = 0u;

    if (len == 0u) {
        if (out_count) {
            *out_count = 0u;
        }
        return SSH_OK;
    }

    for (i = 0u; i < len; i++) {
        BYTE c = data[i];
        if (c == (BYTE)',') {
            if (item_len == 0u || item_len > SSH_MAX_NAME_LEN) {
                return SSH_ERR_FORMAT;
            }
            count++;
            item_len = 0u;
        } else {
            if (!ssh_is_valid_name_char(c)) {
                return SSH_ERR_FORMAT;
            }
            item_len++;
            if (item_len > SSH_MAX_NAME_LEN) {
                return SSH_ERR_FORMAT;
            }
        }
    }

    /* Trailing comma produces an empty final item, which is invalid. */
    if (item_len == 0u) {
        return SSH_ERR_FORMAT;
    }
    count++;

    if (out_count) {
        *out_count = count;
    }
    return SSH_OK;
}

WASM_EXPORT INT32 ssh_encode_namelist(BYTE *out, DWORD out_cap,
                                      const BYTE *names_csv, DWORD csv_len) {
    INT32 rc;
    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (csv_len > 0u && !names_csv) {
        return SSH_ERR_INVALID;
    }
    rc = ssh_validate_namelist_bytes(names_csv, csv_len, (DWORD *)0);
    if (rc != SSH_OK) {
        return rc;
    }
    return ssh_encode_string(out, out_cap, names_csv, csv_len);
}

WASM_EXPORT INT32 ssh_decode_namelist(const BYTE *in, DWORD in_len,
                                      DWORD *out_data_off, DWORD *out_data_len,
                                      DWORD *out_count) {
    DWORD off = 0u;
    DWORD len = 0u;
    DWORD count = 0u;
    INT32 consumed;
    INT32 rc;

    if (!out_data_off || !out_data_len || !out_count) {
        return SSH_ERR_INVALID;
    }
    consumed = ssh_decode_string(in, in_len, &off, &len);
    if (consumed < 0) {
        return consumed;
    }
    rc = ssh_validate_namelist_bytes(in + off, len, &count);
    if (rc != SSH_OK) {
        return rc;
    }
    *out_data_off = off;
    *out_data_len = len;
    *out_count = count;
    return consumed;
}

WASM_EXPORT INT32 ssh_namelist_next(const BYTE *list, DWORD list_len,
                                    DWORD *cursor,
                                    DWORD *out_item_off, DWORD *out_item_len) {
    DWORD pos;
    DWORD start;
    if (!cursor || !out_item_off || !out_item_len) {
        return SSH_ERR_INVALID;
    }
    if (list_len > 0u && !list) {
        return SSH_ERR_INVALID;
    }
    pos = *cursor;
    if (pos >= list_len) {
        return 0;
    }
    start = pos;
    while (pos < list_len && list[pos] != (BYTE)',') {
        pos++;
    }
    *out_item_off = start;
    *out_item_len = pos - start;
    if (pos < list_len && list[pos] == (BYTE)',') {
        *cursor = pos + 1u;
    } else {
        *cursor = pos;
    }
    return 1;
}

WASM_EXPORT INT32 ssh_namelist_contains(const BYTE *list, DWORD list_len,
                                        const BYTE *name, DWORD name_len) {
    DWORD cursor = 0u;
    DWORD item_off = 0u;
    DWORD item_len = 0u;
    INT32 rc;

    if (list_len > 0u && !list) {
        return SSH_ERR_INVALID;
    }
    if (name_len == 0u || !name) {
        return 0;
    }
    while ((rc = ssh_namelist_next(list, list_len, &cursor, &item_off, &item_len)) > 0) {
        if (item_len == name_len && ssh_memeq(list + item_off, name, name_len)) {
            return 1;
        }
    }
    return 0;
}

/* ---- RFC 4251 Section 5: mpint (minimal two's complement) ---- */

WASM_EXPORT INT32 ssh_encode_mpint_be(BYTE *out, DWORD out_cap,
                                      const BYTE *mag, DWORD mag_len,
                                      BYTE is_negative) {
    DWORD start = 0u;
    DWORD sig_len;
    DWORD enc_len;
    DWORD i;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (mag_len > 0u && !mag) {
        return SSH_ERR_INVALID;
    }

    /* Strip leading zero bytes from unsigned magnitude. */
    while (start < mag_len && mag[start] == 0u) {
        start++;
    }
    sig_len = mag_len - start;

    /* Zero is always encoded as empty string (length 0), regardless of sign. */
    if (sig_len == 0u) {
        if (out_cap < 4u) {
            return SSH_ERR_OVERFLOW;
        }
        ssh_store_be32(out, 0u);
        return 4;
    }

    if (is_negative == 0u) {
        BYTE need_pad = ((mag[start] & 0x80u) != 0u) ? 1u : 0u;
        enc_len = sig_len + need_pad;
        if (out_cap < 4u || enc_len > out_cap - 4u) {
            return SSH_ERR_OVERFLOW;
        }
        ssh_store_be32(out, enc_len);
        if (need_pad != 0u) {
            out[4] = 0x00u;
            ssh_memcpy(out + 5, mag + start, sig_len);
        } else {
            ssh_memcpy(out + 4, mag + start, sig_len);
        }
        return (INT32)(4u + enc_len);
    }

    /* Negative: compute two's complement (~mag + 1) directly into output. */
    {
        DWORD write_pos;
        DWORD carry = 1u;
        DWORD trim = 0u;
        DWORD final_len;

        /* Reserve at most sig_len + 1 bytes in case top byte stays < 0x80. */
        if (out_cap < 4u || sig_len > out_cap - 4u) {
            return SSH_ERR_OVERFLOW;
        }

        for (i = 0u; i < sig_len; i++) {
            DWORD idx = sig_len - 1u - i;
            DWORD inv = (DWORD)(BYTE)(~mag[start + idx]) + carry;
            out[4u + idx] = (BYTE)(inv & 0xFFu);
            carry = (inv >> 8) & 1u;
        }

        /* Strip redundant leading 0xFF bytes when next byte still has bit 7 set. */
        while (trim + 1u < sig_len &&
               out[4u + trim] == 0xFFu &&
               (out[4u + trim + 1u] & 0x80u) != 0u) {
            trim++;
        }

        final_len = sig_len - trim;
        if (trim > 0u) {
            for (i = 0u; i < final_len; i++) {
                out[4u + i] = out[4u + trim + i];
            }
        }

        /* If MSB is clear, prepend 0xFF so two's complement remains negative. */
        if ((out[4u] & 0x80u) == 0u) {
            if (final_len + 1u > out_cap - 4u) {
                return SSH_ERR_OVERFLOW;
            }
            for (write_pos = final_len; write_pos > 0u; write_pos--) {
                out[4u + write_pos] = out[4u + write_pos - 1u];
            }
            out[4u] = 0xFFu;
            final_len++;
        }

        ssh_store_be32(out, final_len);
        return (INT32)(4u + final_len);
    }
}

WASM_EXPORT INT32 ssh_encode_mpint_raw_tc(BYTE *out, DWORD out_cap,
                                          const BYTE *tc, DWORD tc_len) {
    DWORD start = 0u;
    DWORD rem;
    DWORD i;
    INT32 all_zero = 1;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (tc_len > 0u && !tc) {
        return SSH_ERR_INVALID;
    }
    for (i = 0u; i < tc_len; i++) {
        if (tc[i] != 0u) {
            all_zero = 0;
            break;
        }
    }
    if (all_zero) {
        if (out_cap < 4u) {
            return SSH_ERR_OVERFLOW;
        }
        ssh_store_be32(out, 0u);
        return 4;
    }

    while (start + 1u < tc_len) {
        if (tc[start] == 0x00u && (tc[start + 1u] & 0x80u) == 0u) {
            start++;
        } else if (tc[start] == 0xFFu && (tc[start + 1u] & 0x80u) != 0u) {
            start++;
        } else {
            break;
        }
    }
    rem = tc_len - start;
    return ssh_encode_string(out, out_cap, tc + start, rem);
}

WASM_EXPORT INT32 ssh_decode_mpint(const BYTE *in, DWORD in_len,
                                   DWORD *out_data_off, DWORD *out_data_len,
                                   BYTE *out_is_negative) {
    DWORD off = 0u;
    DWORD len = 0u;
    INT32 consumed;
    const BYTE *b;

    if (!out_data_off || !out_data_len || !out_is_negative) {
        return SSH_ERR_INVALID;
    }
    consumed = ssh_decode_string(in, in_len, &off, &len);
    if (consumed < 0) {
        return consumed;
    }
    if (len == 0u) {
        *out_data_off = off;
        *out_data_len = 0u;
        *out_is_negative = 0u;
        return consumed;
    }

    b = in + off;
    /* RFC 4251 Section 5: reject non-minimal leading 0x00 or 0xFF bytes. */
    if (b[0] == 0x00u) {
        if (len == 1u || (b[1] & 0x80u) == 0u) {
            return SSH_ERR_FORMAT;
        }
    } else if (b[0] == 0xFFu) {
        if (len > 1u && (b[1] & 0x80u) != 0u) {
            return SSH_ERR_FORMAT;
        }
    }

    *out_data_off = off;
    *out_data_len = len;
    *out_is_negative = ((b[0] & 0x80u) != 0u) ? 1u : 0u;
    return consumed;
}

WASM_EXPORT INT32 ssh_mpint_to_magnitude(const BYTE *tc, DWORD tc_len,
                                         BYTE *out_mag, DWORD out_cap,
                                         BYTE *out_is_negative) {
    DWORD start = 0u;
    DWORD i;
    DWORD carry = 1u;

    if (!out_mag || !out_is_negative) {
        return SSH_ERR_INVALID;
    }
    if (tc_len == 0u) {
        *out_is_negative = 0u;
        return 0;
    }
    if (!tc) {
        return SSH_ERR_INVALID;
    }

    if ((tc[0] & 0x80u) == 0u) {
        *out_is_negative = 0u;
        while (start < tc_len && tc[start] == 0u) {
            start++;
        }
        if (tc_len - start > out_cap) {
            return SSH_ERR_OVERFLOW;
        }
        if (tc_len - start > 0u) {
            ssh_memcpy(out_mag, tc + start, tc_len - start);
        }
        return (INT32)(tc_len - start);
    }

    /* Negative: negate two's complement (~tc + 1). */
    *out_is_negative = 1u;
    if (tc_len > out_cap) {
        return SSH_ERR_OVERFLOW;
    }
    for (i = 0u; i < tc_len; i++) {
        DWORD idx = tc_len - 1u - i;
        DWORD inv = (DWORD)(BYTE)(~tc[idx]) + carry;
        out_mag[idx] = (BYTE)(inv & 0xFFu);
        carry = (inv >> 8) & 1u;
    }
    while (start < tc_len && out_mag[start] == 0u) {
        start++;
    }
    if (start > 0u) {
        for (i = 0u; i < tc_len - start; i++) {
            out_mag[i] = out_mag[start + i];
        }
    }
    /* Special case: single-byte -128 -> 0x80 magnitude fits, carry=0. */
    return (INT32)(tc_len - start);
}

/* ---- RFC 4253 Section 6: Binary packet framing ---- */

INTERNAL DWORD ssh_effective_block_size(DWORD block_size) {
    return (block_size < SSH_DEFAULT_BLOCK_SIZE) ? SSH_DEFAULT_BLOCK_SIZE : block_size;
}

WASM_EXPORT INT32 ssh_packet_calc_padding(DWORD payload_len, DWORD block_size) {
    DWORD align = ssh_effective_block_size(block_size);
    DWORD base;
    DWORD rem;
    DWORD pad_len;

    if (payload_len > 0x7FFFFFF0u) {
        return SSH_ERR_OVERFLOW;
    }
    base = 5u + payload_len;
    rem = base % align;
    pad_len = (rem == 0u) ? align : (align - rem);
    while (pad_len < SSH_MIN_PADDING_LEN) {
        pad_len += align;
    }
    while (base + pad_len < SSH_MIN_PACKET_SIZE) {
        pad_len += align;
    }
    if (pad_len > SSH_MAX_PADDING_LEN) {
        return SSH_ERR_PADDING;
    }
    return (INT32)pad_len;
}

WASM_EXPORT INT32 ssh_packet_frame(const BYTE *payload, DWORD payload_len,
                                   const BYTE *pad_bytes, DWORD pad_bytes_len,
                                   DWORD block_size,
                                   BYTE *out, DWORD out_cap) {
    INT32 pad_len_i;
    DWORD pad_len;
    DWORD packet_len;
    DWORD total_len;
    DWORD i;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (payload_len > 0u && !payload) {
        return SSH_ERR_INVALID;
    }
    pad_len_i = ssh_packet_calc_padding(payload_len, block_size);
    if (pad_len_i < 0) {
        return pad_len_i;
    }
    pad_len = (DWORD)pad_len_i;
    packet_len = 1u + payload_len + pad_len;
    total_len = 4u + packet_len;
    if (total_len > out_cap) {
        return SSH_ERR_OVERFLOW;
    }

    ssh_store_be32(out, packet_len);
    out[4] = (BYTE)pad_len;
    if (payload_len > 0u) {
        ssh_memcpy(out + 5, payload, payload_len);
    }
    if (pad_bytes && pad_bytes_len >= pad_len) {
        ssh_memcpy(out + 5u + payload_len, pad_bytes, pad_len);
    } else if (pad_bytes && pad_bytes_len > 0u) {
        for (i = 0u; i < pad_len; i++) {
            out[5u + payload_len + i] = pad_bytes[i % pad_bytes_len];
        }
    } else {
        ssh_memset_val(out + 5u + payload_len, 0u, pad_len);
    }
    return (INT32)total_len;
}

WASM_EXPORT INT32 ssh_packet_parse(const BYTE *in, DWORD in_len,
                                   DWORD block_size, DWORD max_packet_len,
                                   DWORD *out_payload_off,
                                   DWORD *out_payload_len,
                                   DWORD *out_padding_len) {
    DWORD align = ssh_effective_block_size(block_size);
    DWORD limit = (max_packet_len == 0u) ? SSH_DEFAULT_MAX_PACKET : max_packet_len;
    DWORD packet_len;
    DWORD total_len;
    DWORD pad_len;

    if (!in || !out_payload_off || !out_payload_len || !out_padding_len) {
        return SSH_ERR_INVALID;
    }
    if (in_len < 4u) {
        return SSH_ERR_TRUNCATED;
    }
    packet_len = ssh_load_be32(in);
    if (packet_len < 1u + SSH_MIN_PADDING_LEN || packet_len > limit) {
        return SSH_ERR_PADDING;
    }
    if (packet_len > 0xFFFFFFFFu - 4u) {
        return SSH_ERR_OVERFLOW;
    }
    total_len = 4u + packet_len;
    if (total_len > in_len) {
        return SSH_ERR_TRUNCATED;
    }
    if (total_len < SSH_MIN_PACKET_SIZE || (total_len % align) != 0u) {
        return SSH_ERR_PADDING;
    }
    pad_len = (DWORD)in[4];
    if (pad_len < SSH_MIN_PADDING_LEN || pad_len >= packet_len) {
        return SSH_ERR_PADDING;
    }

    *out_payload_off = 5u;
    *out_payload_len = packet_len - 1u - pad_len;
    *out_padding_len = pad_len;
    return (INT32)total_len;
}

/* ---- FIPS 180-4: SHA-256 ---- */

static const DWORD g_sha256_k[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

typedef struct {
    DWORD state[8];
    QWORD bitlen;
    BYTE  buf[64];
    DWORD buflen;
} ssh_sha256_ctx_t;

static ssh_sha256_ctx_t g_sha_ctx;

INTERNAL void ssh_sha256_transform(DWORD state[8], const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        w[i] = ssh_load_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; i++) {
        DWORD s0 = ssh_rotr32(w[i - 15u], 7u) ^ ssh_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3u);
        DWORD s1 = ssh_rotr32(w[i - 2u], 17u) ^ ssh_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10u);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];
    f = state[5];
    g = state[6];
    h = state[7];

    for (i = 0u; i < 64u; i++) {
        DWORD S1 = ssh_rotr32(e, 6u) ^ ssh_rotr32(e, 11u) ^ ssh_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + g_sha256_k[i] + w[i];
        DWORD S0 = ssh_rotr32(a, 2u) ^ ssh_rotr32(a, 13u) ^ ssh_rotr32(a, 22u);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD temp2 = S0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
}

INTERNAL void ssh_sha256_ctx_init(ssh_sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0u;
    ctx->buflen = 0u;
    ssh_memzero(ctx->buf, sizeof(ctx->buf));
}

INTERNAL void ssh_sha256_ctx_update(ssh_sha256_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        ctx->buf[ctx->buflen++] = data[i];
        if (ctx->buflen == 64u) {
            ssh_sha256_transform(ctx->state, ctx->buf);
            ctx->bitlen += 512u;
            ctx->buflen = 0u;
        }
    }
}

INTERNAL void ssh_sha256_ctx_final(ssh_sha256_ctx_t *ctx, BYTE out_digest[32]) {
    DWORD i = ctx->buflen;
    ctx->bitlen += (QWORD)ctx->buflen * 8u;

    ctx->buf[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            ctx->buf[i++] = 0u;
        }
        ssh_sha256_transform(ctx->state, ctx->buf);
        i = 0u;
    }
    while (i < 56u) {
        ctx->buf[i++] = 0u;
    }
    ssh_store_be64(ctx->buf + 56, ctx->bitlen);
    ssh_sha256_transform(ctx->state, ctx->buf);

    for (i = 0u; i < 8u; i++) {
        ssh_store_be32(out_digest + i * 4u, ctx->state[i]);
    }
}

WASM_EXPORT void ssh_sha256_init(void) {
    ssh_sha256_ctx_init(&g_sha_ctx);
}

WASM_EXPORT void ssh_sha256_update(const BYTE *data, DWORD len) {
    if (len > 0u && data) {
        ssh_sha256_ctx_update(&g_sha_ctx, data, len);
    }
}

WASM_EXPORT INT32 ssh_sha256_final(BYTE *out_digest) {
    if (!out_digest) {
        return SSH_ERR_INVALID;
    }
    ssh_sha256_ctx_final(&g_sha_ctx, out_digest);
    return 32;
}

WASM_EXPORT INT32 ssh_sha256(const BYTE *data, DWORD len, BYTE *out_digest) {
    ssh_sha256_ctx_t ctx;
    if (!out_digest) {
        return SSH_ERR_INVALID;
    }
    if (len > 0u && !data) {
        return SSH_ERR_INVALID;
    }
    ssh_sha256_ctx_init(&ctx);
    if (len > 0u) {
        ssh_sha256_ctx_update(&ctx, data, len);
    }
    ssh_sha256_ctx_final(&ctx, out_digest);
    return 32;
}

/* ---- RFC 4648: Base64 encode/decode ---- */

static const BYTE g_b64_alphabet[64] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

INTERNAL INT32 ssh_b64_val(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return (INT32)(c - (BYTE)'A');
    if (c >= (BYTE)'a' && c <= (BYTE)'z') return (INT32)(c - (BYTE)'a' + 26u);
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (INT32)(c - (BYTE)'0' + 52u);
    if (c == (BYTE)'+') return 62;
    if (c == (BYTE)'/') return 63;
    return -1;
}

WASM_EXPORT INT32 ssh_base64_encode(const BYTE *in, DWORD in_len,
                                    BYTE *out, DWORD out_cap, BYTE pad) {
    DWORD i = 0u;
    DWORD o = 0u;
    DWORD full_groups = in_len / 3u;
    DWORD rem = in_len % 3u;
    DWORD req;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (in_len > 0u && !in) {
        return SSH_ERR_INVALID;
    }
    if (full_groups > (0x7FFFFFFFu / 4u)) {
        return SSH_ERR_OVERFLOW;
    }
    req = full_groups * 4u;
    if (rem == 1u) {
        req += (pad != 0u) ? 4u : 2u;
    } else if (rem == 2u) {
        req += (pad != 0u) ? 4u : 3u;
    }
    if (req > out_cap) {
        return SSH_ERR_OVERFLOW;
    }

    for (i = 0u; i < full_groups * 3u; i += 3u) {
        DWORD v = ((DWORD)in[i] << 16) | ((DWORD)in[i + 1u] << 8) | (DWORD)in[i + 2u];
        out[o++] = g_b64_alphabet[(v >> 18) & 0x3Fu];
        out[o++] = g_b64_alphabet[(v >> 12) & 0x3Fu];
        out[o++] = g_b64_alphabet[(v >> 6) & 0x3Fu];
        out[o++] = g_b64_alphabet[v & 0x3Fu];
    }

    if (rem == 1u) {
        DWORD v = (DWORD)in[i] << 16;
        out[o++] = g_b64_alphabet[(v >> 18) & 0x3Fu];
        out[o++] = g_b64_alphabet[(v >> 12) & 0x3Fu];
        if (pad != 0u) {
            out[o++] = (BYTE)'=';
            out[o++] = (BYTE)'=';
        }
    } else if (rem == 2u) {
        DWORD v = ((DWORD)in[i] << 16) | ((DWORD)in[i + 1u] << 8);
        out[o++] = g_b64_alphabet[(v >> 18) & 0x3Fu];
        out[o++] = g_b64_alphabet[(v >> 12) & 0x3Fu];
        out[o++] = g_b64_alphabet[(v >> 6) & 0x3Fu];
        if (pad != 0u) {
            out[o++] = (BYTE)'=';
        }
    }

    if (o < out_cap) {
        out[o] = 0u;
    }
    return (INT32)o;
}

WASM_EXPORT INT32 ssh_base64_decode(const BYTE *in, DWORD in_len,
                                    BYTE *out, DWORD out_cap) {
    DWORD i = 0u;
    DWORD o = 0u;
    DWORD q_len = 0u;
    INT32 q[4];
    DWORD pad_count = 0u;
    INT32 seen_pad = 0;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (in_len > 0u && !in) {
        return SSH_ERR_INVALID;
    }

    for (i = 0u; i < in_len; i++) {
        BYTE c = in[i];
        INT32 v;
        if (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' || c == (BYTE)'\n') {
            continue;
        }
        if (c == (BYTE)'=') {
            seen_pad = 1;
            pad_count++;
            if (pad_count > 2u || q_len < 2u) {
                return SSH_ERR_FORMAT;
            }
            q[q_len++] = -1;
        } else {
            if (seen_pad) {
                return SSH_ERR_FORMAT;
            }
            v = ssh_b64_val(c);
            if (v < 0) {
                return SSH_ERR_FORMAT;
            }
            q[q_len++] = v;
        }

        if (q_len == 4u) {
            if (q[2] < 0 && q[3] >= 0) {
                return SSH_ERR_FORMAT;
            }
            if (o >= out_cap) {
                return SSH_ERR_OVERFLOW;
            }
            out[o++] = (BYTE)(((DWORD)q[0] << 2) | ((DWORD)q[1] >> 4));
            if (q[2] >= 0) {
                if (o >= out_cap) {
                    return SSH_ERR_OVERFLOW;
                }
                out[o++] = (BYTE)((((DWORD)q[1] & 0x0Fu) << 4) | ((DWORD)q[2] >> 2));
                if (q[3] >= 0) {
                    if (o >= out_cap) {
                        return SSH_ERR_OVERFLOW;
                    }
                    out[o++] = (BYTE)((((DWORD)q[2] & 0x03u) << 6) | (DWORD)q[3]);
                } else if ((q[2] & 0x03) != 0) {
                    return SSH_ERR_FORMAT;
                }
            } else if ((q[1] & 0x0F) != 0) {
                return SSH_ERR_FORMAT;
            }
            q_len = 0u;
        }
    }

    /* Handle unpadded trailing quantum. */
    if (q_len == 1u) {
        return SSH_ERR_FORMAT;
    } else if (q_len == 2u) {
        if (seen_pad || (q[1] & 0x0F) != 0) {
            return SSH_ERR_FORMAT;
        }
        if (o >= out_cap) {
            return SSH_ERR_OVERFLOW;
        }
        out[o++] = (BYTE)(((DWORD)q[0] << 2) | ((DWORD)q[1] >> 4));
    } else if (q_len == 3u) {
        if (seen_pad || (q[2] & 0x03) != 0) {
            return SSH_ERR_FORMAT;
        }
        if (o + 2u > out_cap) {
            return SSH_ERR_OVERFLOW;
        }
        out[o++] = (BYTE)(((DWORD)q[0] << 2) | ((DWORD)q[1] >> 4));
        out[o++] = (BYTE)((((DWORD)q[1] & 0x0Fu) << 4) | ((DWORD)q[2] >> 2));
    }

    return (INT32)o;
}

/* ---- OpenSSH SHA256:<unpadded-b64> fingerprint formatter ---- */

WASM_EXPORT INT32 ssh_fingerprint_sha256(const BYTE *key_blob, DWORD blob_len,
                                         BYTE *out, DWORD out_cap) {
    BYTE digest[32];
    INT32 rc;

    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (blob_len > 0u && !key_blob) {
        return SSH_ERR_INVALID;
    }
    if (out_cap < SSH_FP_TOTAL_LEN) {
        return SSH_ERR_OVERFLOW;
    }

    ssh_sha256(key_blob, blob_len, digest);
    out[0] = (BYTE)'S';
    out[1] = (BYTE)'H';
    out[2] = (BYTE)'A';
    out[3] = (BYTE)'2';
    out[4] = (BYTE)'5';
    out[5] = (BYTE)'6';
    out[6] = (BYTE)':';
    rc = ssh_base64_encode(digest, 32u, out + SSH_FP_PREFIX_LEN,
                           out_cap - SSH_FP_PREFIX_LEN, 0u);
    if (rc != (INT32)SSH_FP_B64_LEN) {
        return SSH_ERR_OVERFLOW;
    }
    if (out_cap > SSH_FP_TOTAL_LEN) {
        out[SSH_FP_TOTAL_LEN] = 0u;
    }
    return (INT32)SSH_FP_TOTAL_LEN;
}

/* ---- SSH public key wire blob parser (RFC 4253 / RFC 5656 / RFC 8709) ---- */

typedef struct {
    DWORD key_type;
    DWORD bits;
    DWORD algo_off;
    DWORD algo_len;
    DWORD field1_off;
    DWORD field1_len;
    DWORD field2_off;
    DWORD field2_len;
    DWORD blob_len;
} ssh_pubkey_t;

static ssh_pubkey_t g_last_pubkey;

INTERNAL DWORD ssh_classify_key_algo(const BYTE *algo, DWORD algo_len) {
    if (ssh_eq_lit(algo, algo_len, "ssh-ed25519")) {
        return SSH_KEY_ED25519;
    }
    if (ssh_eq_lit(algo, algo_len, "ssh-rsa")) {
        return SSH_KEY_RSA;
    }
    if (ssh_eq_lit(algo, algo_len, "ecdsa-sha2-nistp256")) {
        return SSH_KEY_ECDSA_P256;
    }
    if (ssh_eq_lit(algo, algo_len, "ecdsa-sha2-nistp384")) {
        return SSH_KEY_ECDSA_P384;
    }
    if (ssh_eq_lit(algo, algo_len, "ecdsa-sha2-nistp521")) {
        return SSH_KEY_ECDSA_P521;
    }
    return SSH_KEY_UNKNOWN;
}

INTERNAL DWORD ssh_unsigned_mpint_bits(const BYTE *b, DWORD len) {
    DWORD i = 0u;
    DWORD top;
    DWORD bits;
    while (i < len && b[i] == 0u) {
        i++;
    }
    if (i >= len) {
        return 0u;
    }
    top = (DWORD)b[i];
    bits = (len - i - 1u) * 8u;
    while (top != 0u) {
        bits++;
        top >>= 1;
    }
    return bits;
}

INTERNAL INT32 ssh_parse_pubkey_impl(const BYTE *blob, DWORD blob_len, ssh_pubkey_t *pk) {
    DWORD pos = 0u;
    DWORD off = 0u;
    DWORD len = 0u;
    INT32 consumed;
    DWORD ktype;

    if (!blob || !pk) {
        return SSH_ERR_INVALID;
    }
    ssh_memzero(pk, sizeof(*pk));

    consumed = ssh_decode_string(blob + pos, blob_len - pos, &off, &len);
    if (consumed < 0) {
        return consumed;
    }
    pk->algo_off = pos + off;
    pk->algo_len = len;
    pos += (DWORD)consumed;

    ktype = ssh_classify_key_algo(blob + pk->algo_off, pk->algo_len);
    if (ktype == SSH_KEY_UNKNOWN) {
        return SSH_ERR_UNSUPPORTED;
    }
    pk->key_type = ktype;
    pk->blob_len = blob_len;

    if (ktype == SSH_KEY_ED25519) {
        /* RFC 8709 Section 4: string "ssh-ed25519", string key (32 bytes). */
        consumed = ssh_decode_string(blob + pos, blob_len - pos, &off, &len);
        if (consumed < 0) {
            return consumed;
        }
        if (len != 32u) {
            return SSH_ERR_FORMAT;
        }
        pk->field1_off = pos + off;
        pk->field1_len = len;
        pk->bits = 256u;
        pos += (DWORD)consumed;
    } else if (ktype == SSH_KEY_RSA) {
        /* RFC 4253 Section 6.6: string "ssh-rsa", mpint e, mpint n. */
        BYTE is_neg = 0u;
        consumed = ssh_decode_mpint(blob + pos, blob_len - pos, &off, &len, &is_neg);
        if (consumed < 0) {
            return consumed;
        }
        if (len == 0u || is_neg != 0u) {
            return SSH_ERR_FORMAT;
        }
        pk->field1_off = pos + off;
        pk->field1_len = len;
        pos += (DWORD)consumed;

        consumed = ssh_decode_mpint(blob + pos, blob_len - pos, &off, &len, &is_neg);
        if (consumed < 0) {
            return consumed;
        }
        if (len == 0u || is_neg != 0u) {
            return SSH_ERR_FORMAT;
        }
        pk->field2_off = pos + off;
        pk->field2_len = len;
        pk->bits = ssh_unsigned_mpint_bits(blob + pk->field2_off, pk->field2_len);
        pos += (DWORD)consumed;
    } else {
        /* RFC 5656 Section 3.1: string algo, string curve_id, string Q. */
        const char *expected_curve;
        DWORD coord_len;
        DWORD q_len;
        BYTE q_prefix;

        if (ktype == SSH_KEY_ECDSA_P256) {
            expected_curve = "nistp256";
            coord_len = 32u;
            pk->bits = 256u;
        } else if (ktype == SSH_KEY_ECDSA_P384) {
            expected_curve = "nistp384";
            coord_len = 48u;
            pk->bits = 384u;
        } else {
            expected_curve = "nistp521";
            coord_len = 66u;
            pk->bits = 521u;
        }

        consumed = ssh_decode_string(blob + pos, blob_len - pos, &off, &len);
        if (consumed < 0) {
            return consumed;
        }
        if (!ssh_eq_lit(blob + pos + off, len, expected_curve)) {
            return SSH_ERR_MISMATCH;
        }
        pk->field1_off = pos + off;
        pk->field1_len = len;
        pos += (DWORD)consumed;

        consumed = ssh_decode_string(blob + pos, blob_len - pos, &off, &len);
        if (consumed < 0) {
            return consumed;
        }
        if (len < 1u) {
            return SSH_ERR_FORMAT;
        }
        q_prefix = blob[pos + off];
        q_len = len;
        /* SEC1 uncompressed (0x04 || X || Y) or compressed (0x02/0x03 || X). */
        if (q_prefix == 0x04u) {
            if (q_len != 1u + 2u * coord_len) {
                return SSH_ERR_FORMAT;
            }
        } else if (q_prefix == 0x02u || q_prefix == 0x03u) {
            if (q_len != 1u + coord_len) {
                return SSH_ERR_FORMAT;
            }
        } else {
            return SSH_ERR_FORMAT;
        }
        pk->field2_off = pos + off;
        pk->field2_len = len;
        pos += (DWORD)consumed;
    }

    if (pos != blob_len) {
        return SSH_ERR_FORMAT;
    }
    return (INT32)ktype;
}

WASM_EXPORT INT32 ssh_parse_pubkey(const BYTE *blob, DWORD blob_len) {
    return ssh_parse_pubkey_impl(blob, blob_len, &g_last_pubkey);
}

WASM_EXPORT INT32 ssh_parse_pubkey_info(const BYTE *blob, DWORD blob_len, DWORD *out_info8) {
    ssh_pubkey_t pk;
    INT32 rc;
    if (!out_info8) {
        return SSH_ERR_INVALID;
    }
    rc = ssh_parse_pubkey_impl(blob, blob_len, &pk);
    if (rc < 0) {
        return rc;
    }
    out_info8[0] = pk.key_type;
    out_info8[1] = pk.bits;
    out_info8[2] = pk.algo_off;
    out_info8[3] = pk.algo_len;
    out_info8[4] = pk.field1_off;
    out_info8[5] = pk.field1_len;
    out_info8[6] = pk.field2_off;
    out_info8[7] = pk.field2_len;
    return rc;
}

WASM_EXPORT DWORD ssh_pubkey_type(void)       { return g_last_pubkey.key_type; }
WASM_EXPORT DWORD ssh_pubkey_bits(void)       { return g_last_pubkey.bits; }
WASM_EXPORT DWORD ssh_pubkey_algo_off(void)   { return g_last_pubkey.algo_off; }
WASM_EXPORT DWORD ssh_pubkey_algo_len(void)   { return g_last_pubkey.algo_len; }
WASM_EXPORT DWORD ssh_pubkey_field1_off(void) { return g_last_pubkey.field1_off; }
WASM_EXPORT DWORD ssh_pubkey_field1_len(void) { return g_last_pubkey.field1_len; }
WASM_EXPORT DWORD ssh_pubkey_field2_off(void) { return g_last_pubkey.field2_off; }
WASM_EXPORT DWORD ssh_pubkey_field2_len(void) { return g_last_pubkey.field2_len; }
WASM_EXPORT DWORD ssh_pubkey_blob_len(void)   { return g_last_pubkey.blob_len; }

/* ---- OpenSSH authorized_keys line parser ---- */

typedef struct {
    DWORD key_type;
    DWORD options_off;
    DWORD options_len;
    DWORD type_off;
    DWORD type_len;
    DWORD b64_off;
    DWORD b64_len;
    DWORD comment_off;
    DWORD comment_len;
    DWORD blob_len;
    BYTE  fingerprint[SSH_FP_TOTAL_LEN + 1u];
} ssh_authkey_t;

static ssh_authkey_t g_last_authkey;

INTERNAL INT32 ssh_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? 1 : 0;
}

INTERNAL DWORD ssh_scan_options(const BYTE *line, DWORD pos, DWORD end) {
    INT32 in_quotes = 0;
    while (pos < end) {
        BYTE c = line[pos];
        if (in_quotes) {
            if (c == (BYTE)'\\' && pos + 1u < end) {
                pos += 2u;
                continue;
            }
            if (c == (BYTE)'"') {
                in_quotes = 0;
            }
            pos++;
        } else {
            if (ssh_is_ws(c)) {
                break;
            }
            if (c == (BYTE)'"') {
                in_quotes = 1;
            }
            pos++;
        }
    }
    return pos;
}

WASM_EXPORT INT32 ssh_parse_authorized_key(const BYTE *line, DWORD line_len) {
    DWORD end = line_len;
    DWORD pos = 0u;
    DWORD tok_start;
    DWORD tok_end;
    DWORD ktype;
    INT32 blob_len_i;
    INT32 pk_rc;

    ssh_memzero(&g_last_authkey, sizeof(g_last_authkey));
    ssh_memzero(&g_last_pubkey, sizeof(g_last_pubkey));

    if (!line) {
        return SSH_ERR_INVALID;
    }

    /* Trim trailing CR/LF/whitespace. */
    while (end > 0u && (line[end - 1u] == (BYTE)'\n' ||
                        line[end - 1u] == (BYTE)'\r' ||
                        ssh_is_ws(line[end - 1u]))) {
        end--;
    }

    /* Skip leading whitespace. */
    while (pos < end && ssh_is_ws(line[pos])) {
        pos++;
    }

    /* Blank or comment line. */
    if (pos >= end || line[pos] == (BYTE)'#') {
        return 0;
    }

    /* First token: either key type or OpenSSH authorized_keys options field. */
    tok_start = pos;
    tok_end = ssh_scan_options(line, pos, end);
    ktype = ssh_classify_key_algo(line + tok_start, tok_end - tok_start);
    if (ktype == SSH_KEY_UNKNOWN) {
        /* Treat first token as options and read next token as key type. */
        g_last_authkey.options_off = tok_start;
        g_last_authkey.options_len = tok_end - tok_start;
        pos = tok_end;
        while (pos < end && ssh_is_ws(line[pos])) {
            pos++;
        }
        if (pos >= end) {
            return SSH_ERR_FORMAT;
        }
        tok_start = pos;
        while (pos < end && !ssh_is_ws(line[pos])) {
            pos++;
        }
        tok_end = pos;
        ktype = ssh_classify_key_algo(line + tok_start, tok_end - tok_start);
        if (ktype == SSH_KEY_UNKNOWN) {
            return SSH_ERR_UNSUPPORTED;
        }
    }

    g_last_authkey.type_off = tok_start;
    g_last_authkey.type_len = tok_end - tok_start;
    pos = tok_end;

    /* Skip whitespace before base64 blob. */
    while (pos < end && ssh_is_ws(line[pos])) {
        pos++;
    }
    if (pos >= end) {
        return SSH_ERR_FORMAT;
    }

    tok_start = pos;
    while (pos < end && !ssh_is_ws(line[pos])) {
        pos++;
    }
    tok_end = pos;
    g_last_authkey.b64_off = tok_start;
    g_last_authkey.b64_len = tok_end - tok_start;

    /* Optional trailing comment. */
    while (pos < end && ssh_is_ws(line[pos])) {
        pos++;
    }
    if (pos < end) {
        g_last_authkey.comment_off = pos;
        g_last_authkey.comment_len = end - pos;
    }

    /* Decode base64 wire blob. */
    blob_len_i = ssh_base64_decode(line + g_last_authkey.b64_off,
                                   g_last_authkey.b64_len,
                                   g_authkey_blob, SSH_AUTHKEY_BLOB_CAP);
    if (blob_len_i <= 0) {
        return (blob_len_i < 0) ? blob_len_i : SSH_ERR_FORMAT;
    }
    g_last_authkey.blob_len = (DWORD)blob_len_i;

    /* Parse and validate wire blob structure. */
    pk_rc = ssh_parse_pubkey_impl(g_authkey_blob, g_last_authkey.blob_len, &g_last_pubkey);
    if (pk_rc < 0) {
        return pk_rc;
    }

    /* Verify line key type matches embedded algorithm string. */
    if ((DWORD)pk_rc != ktype) {
        return SSH_ERR_MISMATCH;
    }
    g_last_authkey.key_type = ktype;

    /* Compute OpenSSH SHA256:<unpadded-b64> fingerprint. */
    ssh_fingerprint_sha256(g_authkey_blob, g_last_authkey.blob_len,
                           g_last_authkey.fingerprint, SSH_FP_TOTAL_LEN + 1u);

    return (INT32)ktype;
}

WASM_EXPORT INT32 ssh_fingerprint_sha256_from_line(const BYTE *line, DWORD line_len,
                                                   BYTE *out, DWORD out_cap) {
    INT32 rc;
    if (!out) {
        return SSH_ERR_INVALID;
    }
    if (out_cap < SSH_FP_TOTAL_LEN) {
        return SSH_ERR_OVERFLOW;
    }
    rc = ssh_parse_authorized_key(line, line_len);
    if (rc <= 0) {
        return (rc == 0) ? SSH_ERR_FORMAT : rc;
    }
    ssh_memcpy(out, g_last_authkey.fingerprint, SSH_FP_TOTAL_LEN);
    if (out_cap > SSH_FP_TOTAL_LEN) {
        out[SSH_FP_TOTAL_LEN] = 0u;
    }
    return (INT32)SSH_FP_TOTAL_LEN;
}

WASM_EXPORT DWORD ssh_authkey_key_type(void)        { return g_last_authkey.key_type; }
WASM_EXPORT DWORD ssh_authkey_options_off(void)     { return g_last_authkey.options_off; }
WASM_EXPORT DWORD ssh_authkey_options_len(void)     { return g_last_authkey.options_len; }
WASM_EXPORT DWORD ssh_authkey_type_off(void)        { return g_last_authkey.type_off; }
WASM_EXPORT DWORD ssh_authkey_type_len(void)        { return g_last_authkey.type_len; }
WASM_EXPORT DWORD ssh_authkey_b64_off(void)         { return g_last_authkey.b64_off; }
WASM_EXPORT DWORD ssh_authkey_b64_len(void)         { return g_last_authkey.b64_len; }
WASM_EXPORT DWORD ssh_authkey_comment_off(void)     { return g_last_authkey.comment_off; }
WASM_EXPORT DWORD ssh_authkey_comment_len(void)     { return g_last_authkey.comment_len; }
WASM_EXPORT BYTE *ssh_authkey_blob_ptr(void)        { return g_authkey_blob; }
WASM_EXPORT DWORD ssh_authkey_blob_len(void)        { return g_last_authkey.blob_len; }
WASM_EXPORT BYTE *ssh_authkey_fingerprint_ptr(void) { return g_last_authkey.fingerprint; }
