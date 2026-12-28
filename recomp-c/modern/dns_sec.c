/*
 * Modern DNSSEC RR wire parser, key-tag calculator, and DS digest generator
 * ported to standalone C for wasm32-freestanding (backing dnsapi.dll).
 *
 * Verified references and specifications:
 *   - IETF RFC 4034 (Resource Records for the DNS Security Extensions):
 *       Section 2: DNSKEY RDATA format, flags, protocol, algorithm
 *       Section 3: RRSIG RDATA format and signer's name rules
 *       Section 4: NSEC RDATA format and type bit maps (Section 4.1.2)
 *       Section 5: DS RDATA format and digest calculation (Section 5.1.4)
 *       Section 6.2: Canonical DNS name form (lowercase wire format)
 *       Appendix B: Key Tag calculation (including B.1 RSAMD5 special case)
 *   - IETF RFC 4509 (Use of SHA-256 in DNSSEC Delegation Signer (DS) RRs)
 *   - IETF RFC 5011 (Automated Updates of DNSSEC Trust Anchors, REVOKE flag)
 *   - IETF RFC 5155 (DNSSEC Hashed Authenticated Denial of Existence):
 *       Section 3: NSEC3 RDATA format and validation
 *       Section 5: NSEC3 iterated SHA-1 hashing
 *   - IETF RFC 6605 / RFC 8080 / RFC 8624 (ECDSA, EdDSA, algorithm statuses)
 *   - FIPS 180-4 (SHA-1 and SHA-256)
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

/* ---- Module version & static scratch buffer ---- */

#define DS_ABI_VERSION          0x00010000u
#define DS_SCRATCH_SIZE         8192u

/* ---- Status / error codes ---- */

#define DS_OK                    0
#define DS_ERR_INVALID          -1
#define DS_ERR_BUFFER_SMALL     -2
#define DS_ERR_TRUNCATED        -3
#define DS_ERR_BAD_PROTOCOL     -4
#define DS_ERR_BAD_ALGORITHM    -5
#define DS_ERR_BAD_NAME         -6
#define DS_ERR_NAME_TOO_LONG    -7
#define DS_ERR_COMPRESSION      -8
#define DS_ERR_BAD_DIGEST_TYPE  -9
#define DS_ERR_BAD_DIGEST_LEN   -10
#define DS_ERR_BAD_BITMAP       -11
#define DS_ERR_BAD_HASH_ALG     -12
#define DS_ERR_BAD_HASH_LEN     -13
#define DS_ERR_MISMATCH         -14
#define DS_ERR_TIME_WINDOW      -15
#define DS_ERR_ITERATIONS       -16

/* ---- DNSSEC constants ---- */

#define DS_MAX_LABEL_LEN        63u
#define DS_MAX_NAME_LEN         255u

/* DNSKEY flags (RFC 4034 Section 2.1.1, RFC 5011 Section 2.1) */
#define DS_DNSKEY_FLAG_ZONE     0x0100u
#define DS_DNSKEY_FLAG_REVOKE   0x0080u
#define DS_DNSKEY_FLAG_SEP      0x0001u
#define DS_DNSKEY_PROTOCOL      3u

/* DNSSEC algorithm numbers (IANA) */
#define DS_ALG_DELETE           0u
#define DS_ALG_RSAMD5           1u
#define DS_ALG_DH               2u
#define DS_ALG_DSA              3u
#define DS_ALG_RSASHA1          5u
#define DS_ALG_DSA_NSEC3_SHA1   6u
#define DS_ALG_RSASHA1_NSEC3    7u
#define DS_ALG_RSASHA256        8u
#define DS_ALG_RSASHA512        10u
#define DS_ALG_ECC_GOST         12u
#define DS_ALG_ECDSAP256SHA256  13u
#define DS_ALG_ECDSAP384SHA384  14u
#define DS_ALG_ED25519          15u
#define DS_ALG_ED448            16u
#define DS_ALG_PRIVATEDNS       253u
#define DS_ALG_PRIVATEOID       254u

/* Algorithm status flags */
#define DS_ALG_FLAG_KNOWN       0x0001u
#define DS_ALG_FLAG_ZONE_SIGN   0x0002u
#define DS_ALG_FLAG_DEPRECATED  0x0004u
#define DS_ALG_FLAG_RECOMMENDED 0x0008u
#define DS_ALG_FLAG_MANDATORY   0x0010u

/* DS digest types (RFC 4034 / RFC 4509 / RFC 5933 / RFC 6605) */
#define DS_DIGEST_SHA1          1u
#define DS_DIGEST_SHA256        2u
#define DS_DIGEST_GOST94        3u
#define DS_DIGEST_SHA384        4u

#define DS_SHA1_LEN             20u
#define DS_SHA256_LEN           32u
#define DS_GOST94_LEN           32u
#define DS_SHA384_LEN           48u

/* NSEC3 constants (RFC 5155) */
#define DS_NSEC3_HASH_SHA1      1u
#define DS_NSEC3_FLAG_OPTOUT    0x01u
#define DS_NSEC3_MAX_ITER       2500u

/* ---- Parsed record output structs (wasm32 little-endian ABI) ---- */

typedef struct {
    WORD  flags;
    BYTE  protocol;
    BYTE  algorithm;
    BYTE  is_zone_key;
    BYTE  is_sep;
    BYTE  is_revoked;
    BYTE  reserved;
    WORD  key_tag;
    WORD  reserved2;
    DWORD pubkey_offset;
    DWORD pubkey_len;
} ds_dnskey_info_t;

typedef struct {
    WORD  type_covered;
    BYTE  algorithm;
    BYTE  labels;
    DWORD orig_ttl;
    DWORD expiration;
    DWORD inception;
    WORD  key_tag;
    WORD  reserved;
    DWORD signer_offset;
    DWORD signer_len;
    DWORD sig_offset;
    DWORD sig_len;
} ds_rrsig_info_t;

typedef struct {
    WORD  key_tag;
    BYTE  algorithm;
    BYTE  digest_type;
    DWORD digest_offset;
    DWORD digest_len;
} ds_ds_info_t;

typedef struct {
    DWORD next_name_offset;
    DWORD next_name_len;
    DWORD bitmap_offset;
    DWORD bitmap_len;
} ds_nsec_info_t;

typedef struct {
    BYTE  hash_alg;
    BYTE  flags;
    WORD  iterations;
    BYTE  is_optout;
    BYTE  salt_len;
    BYTE  hash_len;
    BYTE  reserved;
    DWORD salt_offset;
    DWORD hash_offset;
    DWORD bitmap_offset;
    DWORD bitmap_len;
} ds_nsec3_info_t;

typedef struct {
    BYTE  algorithm;
    BYTE  reserved;
    WORD  flags;
    WORD  fixed_pubkey_len; /* 0 if variable length */
    WORD  reserved2;
} ds_alg_info_t;

/* ---- Static scratch and crypto workspaces ---- */

static BYTE  g_scratch[DS_SCRATCH_SIZE];
static BYTE  g_canon_buf[DS_MAX_NAME_LEN + 1u];
static BYTE  g_hash_buf[64u];
static BYTE  g_nsec3_work[DS_MAX_NAME_LEN + 256u];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void ds_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void ds_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        d[i] = src[i];
    }
}

INTERNAL DWORD ds_const_eq(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD diff = 0u;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

INTERNAL WORD ds_read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD ds_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void ds_write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD ds_str_len(const BYTE *s) {
    DWORD n = 0u;
    while (s[n] != 0u) {
        ++n;
    }
    return n;
}

INTERNAL BYTE ds_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

/* ---- Module info exports ---- */

WASM_EXPORT DWORD ds_get_abi_version(void) {
    return DS_ABI_VERSION;
}

WASM_EXPORT BYTE *ds_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ds_get_scratch_size(void) {
    return DS_SCRATCH_SIZE;
}

/* ---- DNS wire-format domain name validator & canonicalizer ---- */

/*
 * Validates an uncompressed DNS wire-format domain name (RFC 4034 Section 3.1.7,
 * Section 4.1.1). Compression pointers (label byte >= 0xC0) are rejected.
 * On success returns DS_OK and writes total consumed wire length to *out_len.
 */
INTERNAL LONG ds_parse_uncompressed_name(const BYTE *buf,
                                         DWORD buf_len,
                                         DWORD offset,
                                         DWORD *out_len) {
    DWORD pos = offset;
    DWORD total = 0u;

    if (buf == NULL || out_len == NULL || offset >= buf_len) {
        return DS_ERR_TRUNCATED;
    }

    for (;;) {
        BYTE label_len;
        if (pos >= buf_len) {
            return DS_ERR_TRUNCATED;
        }
        label_len = buf[pos];
        if ((label_len & 0xC0u) != 0u) {
            return DS_ERR_COMPRESSION;
        }
        if (label_len == 0u) {
            total += 1u;
            if (total > DS_MAX_NAME_LEN) {
                return DS_ERR_NAME_TOO_LONG;
            }
            *out_len = total;
            return DS_OK;
        }
        if (label_len > DS_MAX_LABEL_LEN) {
            return DS_ERR_BAD_NAME;
        }
        if (pos + 1u + (DWORD)label_len > buf_len) {
            return DS_ERR_TRUNCATED;
        }
        pos += 1u + (DWORD)label_len;
        total += 1u + (DWORD)label_len;
        if (total > DS_MAX_NAME_LEN) {
            return DS_ERR_NAME_TOO_LONG;
        }
    }
}

/*
 * Validates and lowercases an uncompressed wire-format DNS name (RFC 4034 6.2).
 */
WASM_EXPORT LONG ds_canonicalize_name(const BYTE *wire,
                                      DWORD wire_len,
                                      BYTE *out_wire,
                                      DWORD out_cap,
                                      DWORD *out_len) {
    DWORD parsed_len = 0u;
    DWORD pos = 0u;
    LONG rc;

    if (wire == NULL || out_wire == NULL || out_len == NULL) {
        return DS_ERR_INVALID;
    }
    rc = ds_parse_uncompressed_name(wire, wire_len, 0u, &parsed_len);
    if (rc != DS_OK) {
        return rc;
    }
    if (out_cap < parsed_len) {
        return DS_ERR_BUFFER_SMALL;
    }

    while (pos < parsed_len) {
        BYTE label_len = wire[pos];
        DWORD i;
        out_wire[pos] = label_len;
        pos += 1u;
        if (label_len == 0u) {
            break;
        }
        for (i = 0u; i < (DWORD)label_len; ++i) {
            out_wire[pos + i] = ds_ascii_lower(wire[pos + i]);
        }
        pos += (DWORD)label_len;
    }

    *out_len = parsed_len;
    return DS_OK;
}

/*
 * Encodes a presentation-form domain name (e.g. "example.com." or "example.com")
 * into canonical lowercased DNS wire format.
 */
WASM_EXPORT LONG ds_name_to_canonical_wire(const BYTE *name,
                                           DWORD name_len,
                                           BYTE *out_wire,
                                           DWORD out_cap,
                                           DWORD *out_len) {
    DWORD in_pos = 0u;
    DWORD out_pos = 0u;

    if (name == NULL || out_wire == NULL || out_len == NULL) {
        return DS_ERR_INVALID;
    }
    if (name_len == 0u || (name_len == 1u && name[0] == (BYTE)'.')) {
        if (out_cap < 1u) {
            return DS_ERR_BUFFER_SMALL;
        }
        out_wire[0] = 0u;
        *out_len = 1u;
        return DS_OK;
    }

    while (in_pos < name_len) {
        DWORD label_start = in_pos;
        DWORD label_len;
        DWORD i;

        while (in_pos < name_len && name[in_pos] != (BYTE)'.') {
            ++in_pos;
        }
        label_len = in_pos - label_start;
        if (label_len == 0u || label_len > DS_MAX_LABEL_LEN) {
            return DS_ERR_BAD_NAME;
        }
        if (out_pos + 1u + label_len + 1u > DS_MAX_NAME_LEN) {
            return DS_ERR_NAME_TOO_LONG;
        }
        if (out_pos + 1u + label_len >= out_cap) {
            return DS_ERR_BUFFER_SMALL;
        }
        out_wire[out_pos++] = (BYTE)label_len;
        for (i = 0u; i < label_len; ++i) {
            out_wire[out_pos++] = ds_ascii_lower(name[label_start + i]);
        }
        if (in_pos < name_len && name[in_pos] == (BYTE)'.') {
            ++in_pos;
        }
    }

    if (out_pos >= out_cap) {
        return DS_ERR_BUFFER_SMALL;
    }
    out_wire[out_pos++] = 0u;
    *out_len = out_pos;
    return DS_OK;
}

/* ---- FIPS 180-4 SHA-256 (self-contained, static workspace friendly) ---- */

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
    DWORD    state[8];
    uint64_t bitlen;
    DWORD    datalen;
    BYTE     data[64];
} ds_sha256_ctx_t;

static ds_sha256_ctx_t g_sha256_ctx;
static DWORD g_sha256_w[64];

INTERNAL DWORD ds_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL DWORD ds_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL void ds_sha256_transform(ds_sha256_ctx_t *ctx, const BYTE *data) {
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        g_sha256_w[i] = ds_read_be32(data + i * 4u);
    }
    for (i = 16u; i < 64u; ++i) {
        DWORD s0 = ds_rotr32(g_sha256_w[i - 15u], 7u) ^
                   ds_rotr32(g_sha256_w[i - 15u], 18u) ^
                   (g_sha256_w[i - 15u] >> 3u);
        DWORD s1 = ds_rotr32(g_sha256_w[i - 2u], 17u) ^
                   ds_rotr32(g_sha256_w[i - 2u], 19u) ^
                   (g_sha256_w[i - 2u] >> 10u);
        g_sha256_w[i] = g_sha256_w[i - 16u] + s0 + g_sha256_w[i - 7u] + s1;
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];
    f = ctx->state[5];
    g = ctx->state[6];
    h = ctx->state[7];

    for (i = 0u; i < 64u; ++i) {
        DWORD S1 = ds_rotr32(e, 6u) ^ ds_rotr32(e, 11u) ^ ds_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + g_sha256_k[i] + g_sha256_w[i];
        DWORD S0 = ds_rotr32(a, 2u) ^ ds_rotr32(a, 13u) ^ ds_rotr32(a, 22u);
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

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
}

INTERNAL void ds_sha256_init(ds_sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0u;
    ctx->datalen = 0u;
}

INTERNAL void ds_sha256_update(ds_sha256_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        ctx->data[ctx->datalen++] = data[i];
        if (ctx->datalen == 64u) {
            ds_sha256_transform(ctx, ctx->data);
            ctx->bitlen += 512u;
            ctx->datalen = 0u;
        }
    }
}

INTERNAL void ds_sha256_final(ds_sha256_ctx_t *ctx, BYTE *out) {
    DWORD i = ctx->datalen;
    uint64_t total_bits = ctx->bitlen + ((uint64_t)ctx->datalen * 8u);

    ctx->data[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            ctx->data[i++] = 0u;
        }
        ds_sha256_transform(ctx, ctx->data);
        i = 0u;
    }
    while (i < 56u) {
        ctx->data[i++] = 0u;
    }

    ctx->data[56] = (BYTE)((total_bits >> 56) & 0xFFu);
    ctx->data[57] = (BYTE)((total_bits >> 48) & 0xFFu);
    ctx->data[58] = (BYTE)((total_bits >> 40) & 0xFFu);
    ctx->data[59] = (BYTE)((total_bits >> 32) & 0xFFu);
    ctx->data[60] = (BYTE)((total_bits >> 24) & 0xFFu);
    ctx->data[61] = (BYTE)((total_bits >> 16) & 0xFFu);
    ctx->data[62] = (BYTE)((total_bits >> 8)  & 0xFFu);
    ctx->data[63] = (BYTE)(total_bits & 0xFFu);
    ds_sha256_transform(ctx, ctx->data);

    for (i = 0u; i < 8u; ++i) {
        out[i * 4u + 0u] = (BYTE)((ctx->state[i] >> 24) & 0xFFu);
        out[i * 4u + 1u] = (BYTE)((ctx->state[i] >> 16) & 0xFFu);
        out[i * 4u + 2u] = (BYTE)((ctx->state[i] >> 8)  & 0xFFu);
        out[i * 4u + 3u] = (BYTE)(ctx->state[i] & 0xFFu);
    }
}

WASM_EXPORT LONG ds_sha256_hash(const BYTE *data, DWORD len, BYTE *out_32) {
    if (out_32 == NULL || (data == NULL && len != 0u)) {
        return DS_ERR_INVALID;
    }
    ds_sha256_init(&g_sha256_ctx);
    if (len != 0u) {
        ds_sha256_update(&g_sha256_ctx, data, len);
    }
    ds_sha256_final(&g_sha256_ctx, out_32);
    return DS_OK;
}

/* ---- FIPS 180-4 SHA-1 (for DS digest type 1 and NSEC3 hash alg 1) ---- */

typedef struct {
    DWORD    state[5];
    uint64_t bitlen;
    DWORD    datalen;
    BYTE     data[64];
} ds_sha1_ctx_t;

static ds_sha1_ctx_t g_sha1_ctx;
static DWORD g_sha1_w[80];

INTERNAL void ds_sha1_transform(ds_sha1_ctx_t *ctx, const BYTE *data) {
    DWORD a, b, c, d, e;
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        g_sha1_w[i] = ds_read_be32(data + i * 4u);
    }
    for (i = 16u; i < 80u; ++i) {
        g_sha1_w[i] = ds_rotl32(g_sha1_w[i - 3u] ^ g_sha1_w[i - 8u] ^
                                g_sha1_w[i - 14u] ^ g_sha1_w[i - 16u], 1u);
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];

    for (i = 0u; i < 80u; ++i) {
        DWORD f, k, temp;
        if (i < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5a827999u;
        } else if (i < 40u) {
            f = b ^ c ^ d;
            k = 0x6ed9eba1u;
        } else if (i < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8f1bbcdcu;
        } else {
            f = b ^ c ^ d;
            k = 0xca62c1d6u;
        }
        temp = ds_rotl32(a, 5u) + f + e + k + g_sha1_w[i];
        e = d;
        d = c;
        c = ds_rotl32(b, 30u);
        b = a;
        a = temp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

INTERNAL void ds_sha1_init(ds_sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xc3d2e1f0u;
    ctx->bitlen = 0u;
    ctx->datalen = 0u;
}

INTERNAL void ds_sha1_update(ds_sha1_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        ctx->data[ctx->datalen++] = data[i];
        if (ctx->datalen == 64u) {
            ds_sha1_transform(ctx, ctx->data);
            ctx->bitlen += 512u;
            ctx->datalen = 0u;
        }
    }
}

INTERNAL void ds_sha1_final(ds_sha1_ctx_t *ctx, BYTE *out) {
    DWORD i = ctx->datalen;
    uint64_t total_bits = ctx->bitlen + ((uint64_t)ctx->datalen * 8u);

    ctx->data[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            ctx->data[i++] = 0u;
        }
        ds_sha1_transform(ctx, ctx->data);
        i = 0u;
    }
    while (i < 56u) {
        ctx->data[i++] = 0u;
    }

    ctx->data[56] = (BYTE)((total_bits >> 56) & 0xFFu);
    ctx->data[57] = (BYTE)((total_bits >> 48) & 0xFFu);
    ctx->data[58] = (BYTE)((total_bits >> 40) & 0xFFu);
    ctx->data[59] = (BYTE)((total_bits >> 32) & 0xFFu);
    ctx->data[60] = (BYTE)((total_bits >> 24) & 0xFFu);
    ctx->data[61] = (BYTE)((total_bits >> 16) & 0xFFu);
    ctx->data[62] = (BYTE)((total_bits >> 8)  & 0xFFu);
    ctx->data[63] = (BYTE)(total_bits & 0xFFu);
    ds_sha1_transform(ctx, ctx->data);

    for (i = 0u; i < 5u; ++i) {
        out[i * 4u + 0u] = (BYTE)((ctx->state[i] >> 24) & 0xFFu);
        out[i * 4u + 1u] = (BYTE)((ctx->state[i] >> 16) & 0xFFu);
        out[i * 4u + 2u] = (BYTE)((ctx->state[i] >> 8)  & 0xFFu);
        out[i * 4u + 3u] = (BYTE)(ctx->state[i] & 0xFFu);
    }
}

WASM_EXPORT LONG ds_sha1_hash(const BYTE *data, DWORD len, BYTE *out_20) {
    if (out_20 == NULL || (data == NULL && len != 0u)) {
        return DS_ERR_INVALID;
    }
    ds_sha1_init(&g_sha1_ctx);
    if (len != 0u) {
        ds_sha1_update(&g_sha1_ctx, data, len);
    }
    ds_sha1_final(&g_sha1_ctx, out_20);
    return DS_OK;
}

/* ---- DNSSEC Algorithm table (IANA / RFC 8624) ---- */

INTERNAL const BYTE *ds_alg_mnemonic(BYTE alg) {
    switch (alg) {
        case DS_ALG_DELETE:          return (const BYTE *)"DELETE";
        case DS_ALG_RSAMD5:          return (const BYTE *)"RSAMD5";
        case DS_ALG_DH:              return (const BYTE *)"DH";
        case DS_ALG_DSA:             return (const BYTE *)"DSA";
        case DS_ALG_RSASHA1:         return (const BYTE *)"RSASHA1";
        case DS_ALG_DSA_NSEC3_SHA1:  return (const BYTE *)"DSA-NSEC3-SHA1";
        case DS_ALG_RSASHA1_NSEC3:   return (const BYTE *)"RSASHA1-NSEC3-SHA1";
        case DS_ALG_RSASHA256:       return (const BYTE *)"RSASHA256";
        case DS_ALG_RSASHA512:       return (const BYTE *)"RSASHA512";
        case DS_ALG_ECC_GOST:        return (const BYTE *)"ECC-GOST";
        case DS_ALG_ECDSAP256SHA256: return (const BYTE *)"ECDSAP256SHA256";
        case DS_ALG_ECDSAP384SHA384: return (const BYTE *)"ECDSAP384SHA384";
        case DS_ALG_ED25519:         return (const BYTE *)"ED25519";
        case DS_ALG_ED448:           return (const BYTE *)"ED448";
        case DS_ALG_PRIVATEDNS:      return (const BYTE *)"PRIVATEDNS";
        case DS_ALG_PRIVATEOID:      return (const BYTE *)"PRIVATEOID";
        default:                     return (const BYTE *)"UNKNOWN";
    }
}

WASM_EXPORT LONG ds_get_alg_info(BYTE alg, ds_alg_info_t *out_info) {
    if (out_info == NULL) {
        return DS_ERR_INVALID;
    }
    out_info->algorithm = alg;
    out_info->reserved = 0u;
    out_info->flags = 0u;
    out_info->fixed_pubkey_len = 0u;
    out_info->reserved2 = 0u;

    switch (alg) {
        case DS_ALG_RSAMD5:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_DEPRECATED;
            break;
        case DS_ALG_DH:
            out_info->flags = DS_ALG_FLAG_KNOWN;
            break;
        case DS_ALG_DSA:
        case DS_ALG_DSA_NSEC3_SHA1:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_DEPRECATED;
            break;
        case DS_ALG_RSASHA1:
        case DS_ALG_RSASHA1_NSEC3:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN;
            break;
        case DS_ALG_RSASHA256:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN |
                              DS_ALG_FLAG_RECOMMENDED | DS_ALG_FLAG_MANDATORY;
            break;
        case DS_ALG_RSASHA512:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN;
            break;
        case DS_ALG_ECC_GOST:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN |
                              DS_ALG_FLAG_DEPRECATED;
            out_info->fixed_pubkey_len = 64u;
            break;
        case DS_ALG_ECDSAP256SHA256:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN |
                              DS_ALG_FLAG_RECOMMENDED | DS_ALG_FLAG_MANDATORY;
            out_info->fixed_pubkey_len = 64u;
            break;
        case DS_ALG_ECDSAP384SHA384:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN;
            out_info->fixed_pubkey_len = 96u;
            break;
        case DS_ALG_ED25519:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN |
                              DS_ALG_FLAG_RECOMMENDED;
            out_info->fixed_pubkey_len = 32u;
            break;
        case DS_ALG_ED448:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN;
            out_info->fixed_pubkey_len = 57u;
            break;
        case DS_ALG_PRIVATEDNS:
        case DS_ALG_PRIVATEOID:
            out_info->flags = DS_ALG_FLAG_KNOWN | DS_ALG_FLAG_ZONE_SIGN;
            break;
        default:
            return DS_ERR_BAD_ALGORITHM;
    }
    return DS_OK;
}

WASM_EXPORT LONG ds_get_alg_name(BYTE alg,
                                 BYTE *out_buf,
                                 DWORD out_cap,
                                 DWORD *out_len) {
    const BYTE *name;
    DWORD len;

    if (out_buf == NULL || out_len == NULL) {
        return DS_ERR_INVALID;
    }
    name = ds_alg_mnemonic(alg);
    len = ds_str_len(name);
    if (out_cap < len + 1u) {
        return DS_ERR_BUFFER_SMALL;
    }
    ds_copy(out_buf, name, len);
    out_buf[len] = 0u;
    *out_len = len;
    return DS_OK;
}

/* ---- RFC 4034 Appendix B Key-Tag calculator ---- */

/*
 * Computes the 16-bit DNSSEC key tag over DNSKEY RDATA
 * (flags[2] || protocol[1] || algorithm[1] || public_key[...]).
 * Implements RFC 4034 Appendix B.1 special case for algorithm 1 (RSAMD5).
 */
WASM_EXPORT LONG ds_calc_key_tag(const BYTE *dnskey_rdata,
                                 DWORD rdata_len,
                                 DWORD *out_tag) {
    DWORD ac = 0u;
    DWORD i;
    BYTE alg;

    if (dnskey_rdata == NULL || out_tag == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len < 4u) {
        return DS_ERR_TRUNCATED;
    }

    alg = dnskey_rdata[3];
    if (alg == DS_ALG_RSAMD5) {
        /* RFC 4034 Appendix B.1: two octets preceding the last octet of RSA modulus */
        if (rdata_len < 7u) {
            return DS_ERR_TRUNCATED;
        }
        *out_tag = ((DWORD)dnskey_rdata[rdata_len - 3u] << 8) |
                   ((DWORD)dnskey_rdata[rdata_len - 2u]);
        return DS_OK;
    }

    for (i = 0u; i < rdata_len; ++i) {
        ac += (i & 1u) ? (DWORD)dnskey_rdata[i] : ((DWORD)dnskey_rdata[i] << 8);
    }
    ac += (ac >> 16) & 0xFFFFu;
    *out_tag = ac & 0xFFFFu;
    return DS_OK;
}

/* ---- RFC 4034 Section 2: DNSKEY parser ---- */

WASM_EXPORT LONG ds_parse_dnskey(const BYTE *rdata,
                                 DWORD rdata_len,
                                 ds_dnskey_info_t *out_info) {
    WORD flags;
    BYTE protocol;
    BYTE algorithm;
    DWORD key_tag = 0u;
    LONG rc;

    if (rdata == NULL || out_info == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len < 4u) {
        return DS_ERR_TRUNCATED;
    }

    flags = ds_read_be16(rdata);
    protocol = rdata[2];
    algorithm = rdata[3];

    if (protocol != DS_DNSKEY_PROTOCOL) {
        return DS_ERR_BAD_PROTOCOL;
    }

    rc = ds_calc_key_tag(rdata, rdata_len, &key_tag);
    if (rc != DS_OK) {
        return rc;
    }

    out_info->flags = flags;
    out_info->protocol = protocol;
    out_info->algorithm = algorithm;
    out_info->is_zone_key = (BYTE)((flags & DS_DNSKEY_FLAG_ZONE) ? 1u : 0u);
    out_info->is_sep = (BYTE)((flags & DS_DNSKEY_FLAG_SEP) ? 1u : 0u);
    out_info->is_revoked = (BYTE)((flags & DS_DNSKEY_FLAG_REVOKE) ? 1u : 0u);
    out_info->reserved = 0u;
    out_info->key_tag = (WORD)(key_tag & 0xFFFFu);
    out_info->reserved2 = 0u;
    out_info->pubkey_offset = 4u;
    out_info->pubkey_len = rdata_len - 4u;
    return DS_OK;
}

/* ---- RFC 4034 Section 3: RRSIG header parser ---- */

WASM_EXPORT LONG ds_parse_rrsig(const BYTE *rdata,
                                DWORD rdata_len,
                                ds_rrsig_info_t *out_info) {
    DWORD signer_len = 0u;
    DWORD sig_offset;
    LONG rc;

    if (rdata == NULL || out_info == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len < 19u) {
        return DS_ERR_TRUNCATED;
    }

    rc = ds_parse_uncompressed_name(rdata, rdata_len, 18u, &signer_len);
    if (rc != DS_OK) {
        return rc;
    }

    sig_offset = 18u + signer_len;
    if (sig_offset > rdata_len) {
        return DS_ERR_TRUNCATED;
    }

    out_info->type_covered = ds_read_be16(rdata);
    out_info->algorithm = rdata[2];
    out_info->labels = rdata[3];
    out_info->orig_ttl = ds_read_be32(rdata + 4u);
    out_info->expiration = ds_read_be32(rdata + 8u);
    out_info->inception = ds_read_be32(rdata + 12u);
    out_info->key_tag = ds_read_be16(rdata + 16u);
    out_info->reserved = 0u;
    out_info->signer_offset = 18u;
    out_info->signer_len = signer_len;
    out_info->sig_offset = sig_offset;
    out_info->sig_len = rdata_len - sig_offset;
    return DS_OK;
}

/*
 * RFC 1982 serial number arithmetic check for RRSIG validity window.
 * Returns DS_OK if inception <= now <= expiration (modulo 2^32).
 */
WASM_EXPORT LONG ds_rrsig_check_window(DWORD inception,
                                       DWORD expiration,
                                       DWORD now_epoch) {
    if ((LONG)(expiration - inception) <= 0) {
        return DS_ERR_TIME_WINDOW;
    }
    if ((LONG)(now_epoch - inception) < 0) {
        return DS_ERR_TIME_WINDOW;
    }
    if ((LONG)(expiration - now_epoch) < 0) {
        return DS_ERR_TIME_WINDOW;
    }
    return DS_OK;
}

/* ---- RFC 4034 Section 5 / RFC 4509: DS parser & digest builder ---- */

INTERNAL DWORD ds_expected_digest_len(BYTE digest_type) {
    switch (digest_type) {
        case DS_DIGEST_SHA1:   return DS_SHA1_LEN;
        case DS_DIGEST_SHA256: return DS_SHA256_LEN;
        case DS_DIGEST_GOST94: return DS_GOST94_LEN;
        case DS_DIGEST_SHA384: return DS_SHA384_LEN;
        default:               return 0u;
    }
}

WASM_EXPORT LONG ds_parse_ds(const BYTE *rdata,
                             DWORD rdata_len,
                             ds_ds_info_t *out_info) {
    BYTE digest_type;
    DWORD expected_len;
    DWORD actual_len;

    if (rdata == NULL || out_info == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len < 5u) {
        return DS_ERR_TRUNCATED;
    }

    digest_type = rdata[3];
    expected_len = ds_expected_digest_len(digest_type);
    actual_len = rdata_len - 4u;
    if (expected_len != 0u && actual_len != expected_len) {
        return DS_ERR_BAD_DIGEST_LEN;
    }

    out_info->key_tag = ds_read_be16(rdata);
    out_info->algorithm = rdata[2];
    out_info->digest_type = digest_type;
    out_info->digest_offset = 4u;
    out_info->digest_len = actual_len;
    return DS_OK;
}

/*
 * Computes DS digest over canonical_owner_wire || dnskey_rdata.
 * Supports digest_type 1 (SHA-1, 20 bytes) and 2 (SHA-256, 32 bytes).
 */
WASM_EXPORT LONG ds_compute_digest(const BYTE *owner_wire,
                                   DWORD owner_len,
                                   const BYTE *dnskey_rdata,
                                   DWORD dnskey_len,
                                   BYTE digest_type,
                                   BYTE *out_digest,
                                   DWORD out_cap,
                                   DWORD *out_len) {
    DWORD canon_len = 0u;
    LONG rc;

    if (owner_wire == NULL || dnskey_rdata == NULL ||
        out_digest == NULL || out_len == NULL) {
        return DS_ERR_INVALID;
    }
    if (dnskey_len < 4u) {
        return DS_ERR_TRUNCATED;
    }
    if (dnskey_rdata[2] != DS_DNSKEY_PROTOCOL) {
        return DS_ERR_BAD_PROTOCOL;
    }

    rc = ds_canonicalize_name(owner_wire, owner_len,
                              g_canon_buf, DS_MAX_NAME_LEN + 1u, &canon_len);
    if (rc != DS_OK) {
        return rc;
    }

    if (digest_type == DS_DIGEST_SHA256) {
        if (out_cap < DS_SHA256_LEN) {
            return DS_ERR_BUFFER_SMALL;
        }
        ds_sha256_init(&g_sha256_ctx);
        ds_sha256_update(&g_sha256_ctx, g_canon_buf, canon_len);
        ds_sha256_update(&g_sha256_ctx, dnskey_rdata, dnskey_len);
        ds_sha256_final(&g_sha256_ctx, out_digest);
        *out_len = DS_SHA256_LEN;
        return DS_OK;
    }

    if (digest_type == DS_DIGEST_SHA1) {
        if (out_cap < DS_SHA1_LEN) {
            return DS_ERR_BUFFER_SMALL;
        }
        ds_sha1_init(&g_sha1_ctx);
        ds_sha1_update(&g_sha1_ctx, g_canon_buf, canon_len);
        ds_sha1_update(&g_sha1_ctx, dnskey_rdata, dnskey_len);
        ds_sha1_final(&g_sha1_ctx, out_digest);
        *out_len = DS_SHA1_LEN;
        return DS_OK;
    }

    return DS_ERR_BAD_DIGEST_TYPE;
}

/*
 * Builds full DS wire RDATA (key_tag[2] || algorithm[1] || digest_type[1] || digest).
 */
WASM_EXPORT LONG ds_build_ds_rdata(const BYTE *owner_wire,
                                   DWORD owner_len,
                                   const BYTE *dnskey_rdata,
                                   DWORD dnskey_len,
                                   BYTE digest_type,
                                   BYTE *out_rdata,
                                   DWORD out_cap,
                                   DWORD *out_len) {
    DWORD key_tag = 0u;
    DWORD digest_len = 0u;
    LONG rc;

    if (owner_wire == NULL || dnskey_rdata == NULL ||
        out_rdata == NULL || out_len == NULL) {
        return DS_ERR_INVALID;
    }
    if (out_cap < 4u) {
        return DS_ERR_BUFFER_SMALL;
    }

    rc = ds_calc_key_tag(dnskey_rdata, dnskey_len, &key_tag);
    if (rc != DS_OK) {
        return rc;
    }
    rc = ds_compute_digest(owner_wire, owner_len,
                           dnskey_rdata, dnskey_len,
                           digest_type,
                           out_rdata + 4u, out_cap - 4u, &digest_len);
    if (rc != DS_OK) {
        return rc;
    }

    ds_write_be16(out_rdata, (WORD)(key_tag & 0xFFFFu));
    out_rdata[2] = dnskey_rdata[3];
    out_rdata[3] = digest_type;
    *out_len = 4u + digest_len;
    return DS_OK;
}

/*
 * Verifies a DS RR against a DNSKEY RR and its canonical owner name.
 * Returns DS_OK if key_tag, algorithm, digest_type, and digest all match.
 */
WASM_EXPORT LONG ds_verify_dnskey(const BYTE *owner_wire,
                                  DWORD owner_len,
                                  const BYTE *dnskey_rdata,
                                  DWORD dnskey_len,
                                  const BYTE *ds_rdata,
                                  DWORD ds_len) {
    ds_ds_info_t ds_info;
    ds_dnskey_info_t key_info;
    DWORD digest_len = 0u;
    LONG rc;

    rc = ds_parse_ds(ds_rdata, ds_len, &ds_info);
    if (rc != DS_OK) {
        return rc;
    }
    rc = ds_parse_dnskey(dnskey_rdata, dnskey_len, &key_info);
    if (rc != DS_OK) {
        return rc;
    }
    if (ds_info.key_tag != key_info.key_tag ||
        ds_info.algorithm != key_info.algorithm) {
        return DS_ERR_MISMATCH;
    }

    rc = ds_compute_digest(owner_wire, owner_len,
                           dnskey_rdata, dnskey_len,
                           ds_info.digest_type,
                           g_hash_buf, sizeof(g_hash_buf), &digest_len);
    if (rc != DS_OK) {
        return rc;
    }
    if (digest_len != ds_info.digest_len) {
        return DS_ERR_MISMATCH;
    }
    if (!ds_const_eq(g_hash_buf, ds_rdata + ds_info.digest_offset, digest_len)) {
        return DS_ERR_MISMATCH;
    }
    return DS_OK;
}

/* ---- RFC 4034 Section 4.1.2: Type Bit Maps decoder ---- */

/*
 * Validates an NSEC / NSEC3 Type Bit Maps field per RFC 4034 Section 4.1.2:
 *   - Strictly increasing window block numbers
 *   - Bitmap length in [1..32]
 *   - Last byte of each window bitmap must be non-zero
 */
WASM_EXPORT LONG ds_bitmap_validate(const BYTE *bitmap, DWORD bitmap_len) {
    DWORD pos = 0u;
    LONG prev_window = -1;

    if (bitmap == NULL && bitmap_len != 0u) {
        return DS_ERR_INVALID;
    }
    if (bitmap_len == 0u) {
        return DS_OK;
    }

    while (pos < bitmap_len) {
        BYTE window;
        BYTE win_len;

        if (pos + 2u > bitmap_len) {
            return DS_ERR_BAD_BITMAP;
        }
        window = bitmap[pos];
        win_len = bitmap[pos + 1u];
        pos += 2u;

        if ((LONG)window <= prev_window) {
            return DS_ERR_BAD_BITMAP;
        }
        if (win_len == 0u || win_len > 32u) {
            return DS_ERR_BAD_BITMAP;
        }
        if (pos + (DWORD)win_len > bitmap_len) {
            return DS_ERR_BAD_BITMAP;
        }
        if (bitmap[pos + (DWORD)win_len - 1u] == 0u) {
            return DS_ERR_BAD_BITMAP;
        }

        prev_window = (LONG)window;
        pos += (DWORD)win_len;
    }

    return DS_OK;
}

/*
 * Tests whether rr_type is present in a validated Type Bit Maps field.
 * Returns 1 if present, 0 if absent, or negative error code if malformed.
 */
WASM_EXPORT LONG ds_bitmap_contains(const BYTE *bitmap,
                                    DWORD bitmap_len,
                                    WORD rr_type) {
    DWORD pos = 0u;
    BYTE target_win = (BYTE)(rr_type >> 8);
    BYTE target_idx = (BYTE)((rr_type & 0xFFu) >> 3);
    BYTE target_mask = (BYTE)(0x80u >> (rr_type & 0x07u));
    LONG rc;

    rc = ds_bitmap_validate(bitmap, bitmap_len);
    if (rc != DS_OK) {
        return rc;
    }

    while (pos < bitmap_len) {
        BYTE window = bitmap[pos];
        BYTE win_len = bitmap[pos + 1u];
        pos += 2u;

        if (window == target_win) {
            if ((DWORD)target_idx < (DWORD)win_len &&
                (bitmap[pos + target_idx] & target_mask) != 0u) {
                return 1;
            }
            return 0;
        }
        if (window > target_win) {
            return 0;
        }
        pos += (DWORD)win_len;
    }
    return 0;
}

/*
 * Decodes all RR types set in a Type Bit Maps field into out_types (ascending).
 */
WASM_EXPORT LONG ds_bitmap_decode(const BYTE *bitmap,
                                  DWORD bitmap_len,
                                  WORD *out_types,
                                  DWORD max_types,
                                  DWORD *out_count) {
    DWORD pos = 0u;
    DWORD count = 0u;
    LONG rc;

    if (out_count == NULL || (out_types == NULL && max_types != 0u)) {
        return DS_ERR_INVALID;
    }
    rc = ds_bitmap_validate(bitmap, bitmap_len);
    if (rc != DS_OK) {
        return rc;
    }

    while (pos < bitmap_len) {
        BYTE window = bitmap[pos];
        BYTE win_len = bitmap[pos + 1u];
        DWORD byte_idx;
        pos += 2u;

        for (byte_idx = 0u; byte_idx < (DWORD)win_len; ++byte_idx) {
            BYTE b = bitmap[pos + byte_idx];
            DWORD bit;
            if (b == 0u) {
                continue;
            }
            for (bit = 0u; bit < 8u; ++bit) {
                if ((b & (BYTE)(0x80u >> bit)) != 0u) {
                    WORD rr_type = (WORD)(((WORD)window << 8) |
                                          (WORD)(byte_idx * 8u + bit));
                    if (count >= max_types) {
                        *out_count = count;
                        return DS_ERR_BUFFER_SMALL;
                    }
                    out_types[count++] = rr_type;
                }
            }
        }
        pos += (DWORD)win_len;
    }

    *out_count = count;
    return DS_OK;
}

/* ---- RFC 4034 Section 4: NSEC parser ---- */

WASM_EXPORT LONG ds_parse_nsec(const BYTE *rdata,
                               DWORD rdata_len,
                               ds_nsec_info_t *out_info) {
    DWORD next_len = 0u;
    DWORD bitmap_offset;
    DWORD bitmap_len;
    LONG rc;

    if (rdata == NULL || out_info == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len == 0u) {
        return DS_ERR_TRUNCATED;
    }

    rc = ds_parse_uncompressed_name(rdata, rdata_len, 0u, &next_len);
    if (rc != DS_OK) {
        return rc;
    }

    bitmap_offset = next_len;
    bitmap_len = rdata_len - bitmap_offset;
    if (bitmap_len != 0u) {
        rc = ds_bitmap_validate(rdata + bitmap_offset, bitmap_len);
        if (rc != DS_OK) {
            return rc;
        }
    }

    out_info->next_name_offset = 0u;
    out_info->next_name_len = next_len;
    out_info->bitmap_offset = bitmap_offset;
    out_info->bitmap_len = bitmap_len;
    return DS_OK;
}

/* ---- RFC 5155 Section 3: NSEC3 parser ---- */

WASM_EXPORT LONG ds_parse_nsec3(const BYTE *rdata,
                                DWORD rdata_len,
                                ds_nsec3_info_t *out_info) {
    BYTE hash_alg;
    BYTE flags;
    WORD iterations;
    BYTE salt_len;
    BYTE hash_len;
    DWORD pos;
    DWORD bitmap_len;
    LONG rc;

    if (rdata == NULL || out_info == NULL) {
        return DS_ERR_INVALID;
    }
    if (rdata_len < 6u) {
        return DS_ERR_TRUNCATED;
    }

    hash_alg = rdata[0];
    flags = rdata[1];
    iterations = ds_read_be16(rdata + 2u);
    salt_len = rdata[4];
    pos = 5u;

    if (hash_alg != DS_NSEC3_HASH_SHA1) {
        return DS_ERR_BAD_HASH_ALG;
    }
    if (pos + (DWORD)salt_len + 1u > rdata_len) {
        return DS_ERR_TRUNCATED;
    }

    pos += (DWORD)salt_len;
    hash_len = rdata[pos++];
    if (hash_alg == DS_NSEC3_HASH_SHA1 && hash_len != DS_SHA1_LEN) {
        return DS_ERR_BAD_HASH_LEN;
    }
    if (pos + (DWORD)hash_len > rdata_len) {
        return DS_ERR_TRUNCATED;
    }

    pos += (DWORD)hash_len;
    bitmap_len = rdata_len - pos;
    if (bitmap_len != 0u) {
        rc = ds_bitmap_validate(rdata + pos, bitmap_len);
        if (rc != DS_OK) {
            return rc;
        }
    }

    out_info->hash_alg = hash_alg;
    out_info->flags = flags;
    out_info->iterations = iterations;
    out_info->is_optout = (BYTE)((flags & DS_NSEC3_FLAG_OPTOUT) ? 1u : 0u);
    out_info->salt_len = salt_len;
    out_info->hash_len = hash_len;
    out_info->reserved = 0u;
    out_info->salt_offset = 5u;
    out_info->hash_offset = 6u + (DWORD)salt_len;
    out_info->bitmap_offset = pos;
    out_info->bitmap_len = bitmap_len;
    return DS_OK;
}

/* ---- RFC 5155 Section 5: NSEC3 iterated SHA-1 hash & Base32hex ---- */

WASM_EXPORT LONG ds_nsec3_hash(const BYTE *owner_wire,
                               DWORD owner_len,
                               const BYTE *salt,
                               DWORD salt_len,
                               WORD iterations,
                               BYTE *out_hash_20) {
    DWORD canon_len = 0u;
    DWORD k;
    LONG rc;

    if (owner_wire == NULL || out_hash_20 == NULL ||
        (salt == NULL && salt_len != 0u)) {
        return DS_ERR_INVALID;
    }
    if (salt_len > 255u) {
        return DS_ERR_INVALID;
    }
    if ((DWORD)iterations > DS_NSEC3_MAX_ITER) {
        return DS_ERR_ITERATIONS;
    }

    rc = ds_canonicalize_name(owner_wire, owner_len,
                              g_canon_buf, DS_MAX_NAME_LEN + 1u, &canon_len);
    if (rc != DS_OK) {
        return rc;
    }

    /* IH(salt, x, 0) = SHA-1(x || salt) */
    ds_sha1_init(&g_sha1_ctx);
    ds_sha1_update(&g_sha1_ctx, g_canon_buf, canon_len);
    if (salt_len != 0u) {
        ds_sha1_update(&g_sha1_ctx, salt, salt_len);
    }
    ds_sha1_final(&g_sha1_ctx, g_nsec3_work);

    /* IH(salt, x, k) = SHA-1(IH(salt, x, k-1) || salt) */
    for (k = 0u; k < (DWORD)iterations; ++k) {
        ds_sha1_init(&g_sha1_ctx);
        ds_sha1_update(&g_sha1_ctx, g_nsec3_work, DS_SHA1_LEN);
        if (salt_len != 0u) {
            ds_sha1_update(&g_sha1_ctx, salt, salt_len);
        }
        ds_sha1_final(&g_sha1_ctx, g_nsec3_work);
    }

    ds_copy(out_hash_20, g_nsec3_work, DS_SHA1_LEN);
    return DS_OK;
}

/*
 * Base32hex encoder (RFC 4648 Section 7, uppercase, no padding) for NSEC3 labels.
 */
WASM_EXPORT LONG ds_base32hex_encode(const BYTE *in,
                                     DWORD in_len,
                                     BYTE *out,
                                     DWORD out_cap,
                                     DWORD *out_len) {
    static const BYTE alphabet[32] = {
        '0','1','2','3','4','5','6','7',
        '8','9','A','B','C','D','E','F',
        'G','H','I','J','K','L','M','N',
        'O','P','Q','R','S','T','U','V'
    };
    DWORD in_pos = 0u;
    DWORD out_pos = 0u;
    DWORD acc = 0u;
    DWORD bits = 0u;
    DWORD needed;

    if (out_len == NULL || (in == NULL && in_len != 0u) || out == NULL) {
        return DS_ERR_INVALID;
    }

    needed = (in_len * 8u + 4u) / 5u;
    if (out_cap < needed + 1u) {
        return DS_ERR_BUFFER_SMALL;
    }

    while (in_pos < in_len) {
        acc = (acc << 8) | (DWORD)in[in_pos++];
        bits += 8u;
        while (bits >= 5u) {
            bits -= 5u;
            out[out_pos++] = alphabet[(acc >> bits) & 0x1Fu];
        }
    }
    if (bits > 0u) {
        out[out_pos++] = alphabet[(acc << (5u - bits)) & 0x1Fu];
    }
    out[out_pos] = 0u;
    *out_len = out_pos;
    return DS_OK;
}
