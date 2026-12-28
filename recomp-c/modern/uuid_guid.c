/*
 * Standalone freestanding wasm32 RFC 9562 / RFC 4122 UUID and Microsoft GUID
 * core.
 *
 * Backing libraries:
 *   - ole32.dll   (CLSIDFromString, IIDFromString, StringFromGUID2,
 *                  IsEqualGUID)
 *   - rpcrt4.dll  (UuidFromStringA/W, UuidToStringA/W, UuidCompare,
 *                  UuidIsNil, UuidCreateNil)
 *   - combase.dll (CLSIDFromString, IIDFromString, StringFromGUID2,
 *                  StringFromCLSID, StringFromIID)
 *
 * Origins and specifications:
 *   - RFC 9562: Universally Unique IDentifiers (UUIDs), May 2024
 *       Section 4:   UUID Format (128-bit big-endian octets, 8-4-4-4-12 text)
 *       Section 4.1: Variant Field
 *       Section 4.2: Version Field
 *       Section 5.4: UUID Version 4 (random)
 *       Section 5.7: UUID Version 7 (48-bit Unix Epoch ms + rand_a + rand_b)
 *       Section 5.9: Nil UUID (00000000-0000-0000-0000-000000000000)
 *       Section 5.10: Max UUID (ffffffff-ffff-ffff-ffff-ffffffffffff)
 *       Section 6.2: Monotonicity and Counters (rand_a 12-bit counter)
 *       Section 6.6: Namespace ID Usage and Constants
 *   - RFC 4122: A Universally Unique IDentifier (UUID) URN Namespace, July 2005
 *       Section 3:   urn:uuid:... syntax
 *       Appendix C:  DNS, URL, OID, X500 namespace UUIDs
 *   - Win32 GUID / COM ABI (guiddef.h, objbase.h, rpcdce.h):
 *       GUID struct: Data1 (LE32), Data2 (LE16), Data3 (LE16), Data4[8].
 *       CLSIDFromString requires braced {8-4-4-4-12} form.
 *       StringFromGUID2 outputs 39 UTF-16LE code units including NUL.
 *       UuidFromStringA/W expects canonical 36-char 8-4-4-4-12 form.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - No fake PRNG: v4 and v7 builders require caller-supplied entropy.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t QWORD;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & scratch buffer ---- */

#define UG_ABI_VERSION  0x00010000u
#define UG_SCRATCH_SIZE 4096u

/* ---- Status / error codes ---- */

#define UG_OK                 0
#define UG_ERR_INVALID       -1
#define UG_ERR_BUFFER_SMALL  -2
#define UG_ERR_BAD_CHAR      -3
#define UG_ERR_BAD_LENGTH    -4
#define UG_ERR_BAD_FORMAT    -5
#define UG_ERR_BAD_CASE      -6
#define UG_ERR_BAD_VERSION   -7
#define UG_ERR_BAD_VARIANT   -8
#define UG_ERR_OVERFLOW      -9

/* ---- Win32 HRESULT / RPC_STATUS constants ---- */

#define UG_S_OK                     ((LONG)0x00000000)
#define UG_E_INVALIDARG             ((LONG)0x80070057u)
#define UG_CO_E_CLASSSTRING         ((LONG)0x800401F3u)
#define UG_RPC_S_OK                 ((LONG)0)
#define UG_RPC_S_INVALID_STRING_UUID ((LONG)1705)

/* ---- UUID text formats ---- */

#define UG_FMT_CANONICAL   0u /* 8-4-4-4-12 (36 chars) */
#define UG_FMT_COMPACT     1u /* 32 hex chars (32 chars) */
#define UG_FMT_BRACED      2u /* {8-4-4-4-12} (38 chars) */
#define UG_FMT_URN         3u /* urn:uuid:8-4-4-4-12 (45 chars) */

#define UG_LEN_CANONICAL   36u
#define UG_LEN_COMPACT     32u
#define UG_LEN_BRACED      38u
#define UG_LEN_URN         45u
#define UG_LEN_URN_PREFIX  9u

/* ---- Parse flags ---- */

#define UG_ALLOW_CANONICAL    0x01u
#define UG_ALLOW_COMPACT      0x02u
#define UG_ALLOW_BRACED       0x04u
#define UG_ALLOW_URN          0x08u
#define UG_ALLOW_ALL          0x0Fu
#define UG_PARSE_STRICT_LOWER 0x10u
#define UG_PARSE_STRICT_UPPER 0x20u
#define UG_PARSE_TRIM_WS      0x40u
#define UG_PARSE_OUT_GUID     0x80u

/* ---- Format flags ---- */

#define UG_FMT_LOWER       0x00u
#define UG_FMT_UPPER       0x01u
#define UG_FMT_UPPER_URN   0x02u /* emit URN:UUID: instead of urn:uuid: */

/* ---- RFC 9562 variant classifications ---- */

#define UG_VARIANT_NCS       0
#define UG_VARIANT_RFC9562   1
#define UG_VARIANT_MICROSOFT 2
#define UG_VARIANT_FUTURE    3

/* ---- Namespace IDs (RFC 9562 Section 6.6 / RFC 4122 Appendix C) ---- */

#define UG_NS_DNS   0u
#define UG_NS_URL   1u
#define UG_NS_OID   2u
#define UG_NS_X500  3u

/* ---- Static state & RFC constants ---- */

static BYTE g_scratch[UG_SCRATCH_SIZE];
static LONG g_last_error = UG_OK;

static uint64_t g_v7_last_ms = 0u;
static WORD     g_v7_last_seq = 0u;
static DWORD    g_v7_seeded = 0u;

static const BYTE g_hex_lower[16] = {
    '0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'
};

static const BYTE g_hex_upper[16] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
};

static const BYTE g_uuid_nil[16] = {
    0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,
    0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00
};

static const BYTE g_uuid_max[16] = {
    0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,
    0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF,0xFF
};

/* 6ba7b810-9dad-11d1-80b4-00c04fd430c8 */
static const BYTE g_ns_dns[16] = {
    0x6b,0xa7,0xb8,0x10,0x9d,0xad,0x11,0xd1,
    0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8
};

/* 6ba7b811-9dad-11d1-80b4-00c04fd430c8 */
static const BYTE g_ns_url[16] = {
    0x6b,0xa7,0xb8,0x11,0x9d,0xad,0x11,0xd1,
    0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8
};

/* 6ba7b812-9dad-11d1-80b4-00c04fd430c8 */
static const BYTE g_ns_oid[16] = {
    0x6b,0xa7,0xb8,0x12,0x9d,0xad,0x11,0xd1,
    0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8
};

/* 6ba7b814-9dad-11d1-80b4-00c04fd430c8 */
static const BYTE g_ns_x500[16] = {
    0x6b,0xa7,0xb8,0x14,0x9d,0xad,0x11,0xd1,
    0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8
};

static const BYTE g_urn_prefix_lower[9] = {
    'u','r','n',':','u','u','i','d',':'
};

static const BYTE g_urn_prefix_upper[9] = {
    'U','R','N',':','U','U','I','D',':'
};

/* ---- Internal helpers (no libc memcpy/memset/memcmp) ---- */

INTERNAL LONG ug_fail(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL void ug_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    for (i = 0; i < len; i++) {
        vdst[i] = src[i];
    }
}

INTERNAL void ug_fill_bytes(BYTE *dst, BYTE val, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    for (i = 0; i < len; i++) {
        vdst[i] = val;
    }
}

INTERNAL LONG ug_is_ascii_ws(DWORD ch) {
    return (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n');
}

INTERNAL DWORD ug_to_lower_ascii(DWORD ch) {
    if (ch >= 'A' && ch <= 'Z') {
        return ch + ('a' - 'A');
    }
    return ch;
}

INTERNAL LONG ug_hex_nibble(DWORD ch, DWORD flags) {
    if (ch >= '0' && ch <= '9') {
        return (LONG)(ch - '0');
    }
    if (ch >= 'a' && ch <= 'f') {
        if (flags & UG_PARSE_STRICT_UPPER) {
            return UG_ERR_BAD_CASE;
        }
        return (LONG)(ch - 'a' + 10u);
    }
    if (ch >= 'A' && ch <= 'F') {
        if (flags & UG_PARSE_STRICT_LOWER) {
            return UG_ERR_BAD_CASE;
        }
        return (LONG)(ch - 'A' + 10u);
    }
    return UG_ERR_BAD_CHAR;
}

INTERNAL void ug_swap_to_guid(const BYTE *uuid16, BYTE *out16) {
    BYTE tmp[16];
    DWORD i;

    /* Data1: 32-bit swap (bytes 0..3) */
    tmp[0] = uuid16[3];
    tmp[1] = uuid16[2];
    tmp[2] = uuid16[1];
    tmp[3] = uuid16[0];
    /* Data2: 16-bit swap (bytes 4..5) */
    tmp[4] = uuid16[5];
    tmp[5] = uuid16[4];
    /* Data3: 16-bit swap (bytes 6..7) */
    tmp[6] = uuid16[7];
    tmp[7] = uuid16[6];
    /* Data4: raw big-endian order (bytes 8..15) */
    for (i = 8; i < 16; i++) {
        tmp[i] = uuid16[i];
    }
    ug_copy_bytes(out16, tmp, 16);
}

INTERNAL const BYTE *ug_ns_table_ptr(DWORD ns_id) {
    switch (ns_id) {
        case UG_NS_DNS:  return g_ns_dns;
        case UG_NS_URL:  return g_ns_url;
        case UG_NS_OID:  return g_ns_oid;
        case UG_NS_X500: return g_ns_x500;
        default:         return NULL;
    }
}

INTERNAL LONG ug_match_urn_prefix_a(const BYTE *src, DWORD len, DWORD flags) {
    DWORD i;
    if (len < UG_LEN_URN_PREFIX) {
        return 0;
    }
    for (i = 0; i < UG_LEN_URN_PREFIX; i++) {
        DWORD c = src[i];
        if (flags & UG_PARSE_STRICT_LOWER) {
            if (c != g_urn_prefix_lower[i]) {
                return 0;
            }
        } else if (flags & UG_PARSE_STRICT_UPPER) {
            if (c != g_urn_prefix_upper[i]) {
                return 0;
            }
        } else {
            if (ug_to_lower_ascii(c) != g_urn_prefix_lower[i]) {
                return 0;
            }
        }
    }
    return 1;
}

INTERNAL LONG ug_match_urn_prefix_w(const WORD *src, DWORD len, DWORD flags) {
    DWORD i;
    if (len < UG_LEN_URN_PREFIX) {
        return 0;
    }
    for (i = 0; i < UG_LEN_URN_PREFIX; i++) {
        DWORD c = src[i];
        if (c > 0x7Fu) {
            return 0;
        }
        if (flags & UG_PARSE_STRICT_LOWER) {
            if (c != g_urn_prefix_lower[i]) {
                return 0;
            }
        } else if (flags & UG_PARSE_STRICT_UPPER) {
            if (c != g_urn_prefix_upper[i]) {
                return 0;
            }
        } else {
            if (ug_to_lower_ascii(c) != g_urn_prefix_lower[i]) {
                return 0;
            }
        }
    }
    return 1;
}

INTERNAL LONG ug_parse_canonical_core_a(const BYTE *s, DWORD flags, BYTE *out16) {
    DWORD pos = 0;
    DWORD out_idx = 0;

    while (out_idx < 16u) {
        LONG hi;
        LONG lo;

        if (out_idx == 4u || out_idx == 6u || out_idx == 8u || out_idx == 10u) {
            if (s[pos] != '-') {
                return UG_ERR_BAD_FORMAT;
            }
            pos++;
        }
        hi = ug_hex_nibble(s[pos], flags);
        if (hi < 0) {
            return hi;
        }
        lo = ug_hex_nibble(s[pos + 1u], flags);
        if (lo < 0) {
            return lo;
        }
        out16[out_idx++] = (BYTE)((((DWORD)hi) << 4) | (DWORD)lo);
        pos += 2u;
    }
    return UG_OK;
}

INTERNAL LONG ug_parse_compact_core_a(const BYTE *s, DWORD flags, BYTE *out16) {
    DWORD i;
    for (i = 0; i < 16u; i++) {
        LONG hi = ug_hex_nibble(s[i * 2u], flags);
        LONG lo;
        if (hi < 0) {
            return hi;
        }
        lo = ug_hex_nibble(s[i * 2u + 1u], flags);
        if (lo < 0) {
            return lo;
        }
        out16[i] = (BYTE)((((DWORD)hi) << 4) | (DWORD)lo);
    }
    return UG_OK;
}

INTERNAL LONG ug_parse_canonical_core_w(const WORD *s, DWORD flags, BYTE *out16) {
    DWORD pos = 0;
    DWORD out_idx = 0;

    while (out_idx < 16u) {
        LONG hi;
        LONG lo;

        if (out_idx == 4u || out_idx == 6u || out_idx == 8u || out_idx == 10u) {
            if (s[pos] != (WORD)'-') {
                return UG_ERR_BAD_FORMAT;
            }
            pos++;
        }
        hi = ug_hex_nibble(s[pos], flags);
        if (hi < 0) {
            return hi;
        }
        lo = ug_hex_nibble(s[pos + 1u], flags);
        if (lo < 0) {
            return lo;
        }
        out16[out_idx++] = (BYTE)((((DWORD)hi) << 4) | (DWORD)lo);
        pos += 2u;
    }
    return UG_OK;
}

INTERNAL LONG ug_parse_compact_core_w(const WORD *s, DWORD flags, BYTE *out16) {
    DWORD i;
    for (i = 0; i < 16u; i++) {
        LONG hi = ug_hex_nibble(s[i * 2u], flags);
        LONG lo;
        if (hi < 0) {
            return hi;
        }
        lo = ug_hex_nibble(s[i * 2u + 1u], flags);
        if (lo < 0) {
            return lo;
        }
        out16[i] = (BYTE)((((DWORD)hi) << 4) | (DWORD)lo);
    }
    return UG_OK;
}

INTERNAL DWORD ug_format_bytes_len(DWORD format) {
    switch (format) {
        case UG_FMT_CANONICAL: return UG_LEN_CANONICAL;
        case UG_FMT_COMPACT:   return UG_LEN_COMPACT;
        case UG_FMT_BRACED:    return UG_LEN_BRACED;
        case UG_FMT_URN:       return UG_LEN_URN;
        default:               return 0u;
    }
}

INTERNAL LONG ug_format_to_stack_a(const BYTE *uuid16, DWORD format, DWORD flags, BYTE *buf) {
    const BYTE *hex = (flags & UG_FMT_UPPER) ? g_hex_upper : g_hex_lower;
    DWORD pos = 0;
    DWORD i;

    if (format == UG_FMT_BRACED) {
        buf[pos++] = '{';
    } else if (format == UG_FMT_URN) {
        const BYTE *pfx = (flags & UG_FMT_UPPER_URN) ? g_urn_prefix_upper : g_urn_prefix_lower;
        for (i = 0; i < UG_LEN_URN_PREFIX; i++) {
            buf[pos++] = pfx[i];
        }
    } else if (format != UG_FMT_CANONICAL && format != UG_FMT_COMPACT) {
        return UG_ERR_BAD_FORMAT;
    }

    for (i = 0; i < 16u; i++) {
        if (format != UG_FMT_COMPACT) {
            if (i == 4u || i == 6u || i == 8u || i == 10u) {
                buf[pos++] = '-';
            }
        }
        buf[pos++] = hex[(uuid16[i] >> 4) & 0x0Fu];
        buf[pos++] = hex[uuid16[i] & 0x0Fu];
    }

    if (format == UG_FMT_BRACED) {
        buf[pos++] = '}';
    }
    return (LONG)pos;
}

/* ---- Scratch & metadata exports ---- */

WASM_EXPORT BYTE *ug_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ug_scratch_size(void) {
    return UG_SCRATCH_SIZE;
}

WASM_EXPORT LONG ug_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD ug_version_info(void) {
    return UG_ABI_VERSION;
}

/* ---- Nil, Max, and Namespace constants ---- */

WASM_EXPORT const BYTE *ug_nil_ptr(void) {
    return g_uuid_nil;
}

WASM_EXPORT const BYTE *ug_max_ptr(void) {
    return g_uuid_max;
}

WASM_EXPORT const BYTE *ug_ns_dns_ptr(void) {
    return g_ns_dns;
}

WASM_EXPORT const BYTE *ug_ns_url_ptr(void) {
    return g_ns_url;
}

WASM_EXPORT const BYTE *ug_ns_oid_ptr(void) {
    return g_ns_oid;
}

WASM_EXPORT const BYTE *ug_ns_x500_ptr(void) {
    return g_ns_x500;
}

WASM_EXPORT LONG ug_nil(BYTE *out16) {
    if (!out16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_fill_bytes(out16, 0x00u, 16u);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_max(BYTE *out16) {
    if (!out16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_fill_bytes(out16, 0xFFu, 16u);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_is_nil(const BYTE *uuid16) {
    DWORD i;
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    for (i = 0; i < 16u; i++) {
        if (uuid16[i] != 0x00u) {
            g_last_error = UG_OK;
            return 0;
        }
    }
    g_last_error = UG_OK;
    return 1;
}

WASM_EXPORT LONG ug_is_max(const BYTE *uuid16) {
    DWORD i;
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    for (i = 0; i < 16u; i++) {
        if (uuid16[i] != 0xFFu) {
            g_last_error = UG_OK;
            return 0;
        }
    }
    g_last_error = UG_OK;
    return 1;
}

WASM_EXPORT LONG ug_namespace_uuid(DWORD ns_id, BYTE *out16) {
    const BYTE *ns = ug_ns_table_ptr(ns_id);
    if (!ns || !out16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_copy_bytes(out16, ns, 16u);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_namespace_guid(DWORD ns_id, BYTE *out_guid16) {
    const BYTE *ns = ug_ns_table_ptr(ns_id);
    if (!ns || !out_guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(ns, out_guid16);
    g_last_error = UG_OK;
    return UG_OK;
}

/* ---- Version, variant, and v7 timestamp extraction ---- */

WASM_EXPORT LONG ug_get_version(const BYTE *uuid16) {
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    g_last_error = UG_OK;
    return (LONG)((uuid16[6] >> 4) & 0x0Fu);
}

WASM_EXPORT LONG ug_get_variant(const BYTE *uuid16) {
    BYTE b;
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    g_last_error = UG_OK;
    b = uuid16[8];
    if ((b & 0x80u) == 0x00u) {
        return UG_VARIANT_NCS;
    }
    if ((b & 0xC0u) == 0x80u) {
        return UG_VARIANT_RFC9562;
    }
    if ((b & 0xE0u) == 0xC0u) {
        return UG_VARIANT_MICROSOFT;
    }
    return UG_VARIANT_FUTURE;
}

WASM_EXPORT LONG ug_is_rfc_variant(const BYTE *uuid16) {
    LONG v = ug_get_variant(uuid16);
    if (v < 0) {
        return v;
    }
    return (v == UG_VARIANT_RFC9562) ? 1 : 0;
}

WASM_EXPORT LONG ug_is_valid_rfc(const BYTE *uuid16) {
    LONG ver;
    LONG var;
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (ug_is_nil(uuid16) == 1 || ug_is_max(uuid16) == 1) {
        g_last_error = UG_OK;
        return 1;
    }
    var = ug_get_variant(uuid16);
    ver = ug_get_version(uuid16);
    g_last_error = UG_OK;
    if (var == UG_VARIANT_RFC9562 && ver >= 1 && ver <= 8) {
        return 1;
    }
    return 0;
}

WASM_EXPORT LONG ug_get_timestamp_ms_v7(const BYTE *uuid16, uint64_t *out_ms) {
    uint64_t ms;
    DWORD i;
    if (!uuid16 || !out_ms) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (((uuid16[6] >> 4) & 0x0Fu) != 7u) {
        return ug_fail(UG_ERR_BAD_VERSION);
    }
    ms = 0u;
    for (i = 0; i < 6u; i++) {
        ms = (ms << 8) | (uint64_t)uuid16[i];
    }
    *out_ms = ms;
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT DWORD ug_get_timestamp_v7_hi(const BYTE *uuid16) {
    if (!uuid16 || ((uuid16[6] >> 4) & 0x0Fu) != 7u) {
        g_last_error = uuid16 ? UG_ERR_BAD_VERSION : UG_ERR_INVALID;
        return 0u;
    }
    g_last_error = UG_OK;
    return (((DWORD)uuid16[0]) << 8) | (DWORD)uuid16[1];
}

WASM_EXPORT DWORD ug_get_timestamp_v7_lo(const BYTE *uuid16) {
    if (!uuid16 || ((uuid16[6] >> 4) & 0x0Fu) != 7u) {
        g_last_error = uuid16 ? UG_ERR_BAD_VERSION : UG_ERR_INVALID;
        return 0u;
    }
    g_last_error = UG_OK;
    return (((DWORD)uuid16[2]) << 24) |
           (((DWORD)uuid16[3]) << 16) |
           (((DWORD)uuid16[4]) << 8)  |
           ((DWORD)uuid16[5]);
}

/* ---- Comparison & hashing ---- */

WASM_EXPORT LONG ug_compare(const BYTE *a16, const BYTE *b16) {
    DWORD i;
    if (!a16 || !b16) {
        return ug_fail(UG_ERR_INVALID);
    }
    g_last_error = UG_OK;
    for (i = 0; i < 16u; i++) {
        if (a16[i] < b16[i]) {
            return -1;
        }
        if (a16[i] > b16[i]) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT LONG ug_equal(const BYTE *a16, const BYTE *b16) {
    DWORD i;
    BYTE diff = 0u;
    if (!a16 || !b16) {
        return ug_fail(UG_ERR_INVALID);
    }
    for (i = 0; i < 16u; i++) {
        diff |= (BYTE)(a16[i] ^ b16[i]);
    }
    g_last_error = UG_OK;
    return (diff == 0u) ? 1 : 0;
}

WASM_EXPORT LONG ug_compare_guid(const BYTE *guid_a16, const BYTE *guid_b16) {
    BYTE ua[16];
    BYTE ub[16];
    if (!guid_a16 || !guid_b16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(guid_a16, ua);
    ug_swap_to_guid(guid_b16, ub);
    return ug_compare(ua, ub);
}

WASM_EXPORT LONG ug_equal_guid(const BYTE *guid_a16, const BYTE *guid_b16) {
    return ug_equal(guid_a16, guid_b16);
}

WASM_EXPORT DWORD ug_hash32(const BYTE *uuid16) {
    DWORD h = 2166136261u;
    DWORD i;
    if (!uuid16) {
        g_last_error = UG_ERR_INVALID;
        return 0u;
    }
    for (i = 0; i < 16u; i++) {
        h ^= (DWORD)uuid16[i];
        h *= 16777619u;
    }
    g_last_error = UG_OK;
    return h;
}

/* ---- RFC 4122 <-> Win32 GUID mixed-endian conversion ---- */

WASM_EXPORT LONG ug_swap_endian_16(const BYTE *in16, BYTE *out16) {
    if (!in16 || !out16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(in16, out16);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_uuid_to_guid(const BYTE *uuid16, BYTE *out_guid16) {
    return ug_swap_endian_16(uuid16, out_guid16);
}

WASM_EXPORT LONG ug_guid_to_uuid(const BYTE *guid16, BYTE *out_uuid16) {
    return ug_swap_endian_16(guid16, out_uuid16);
}

WASM_EXPORT LONG ug_pack_guid(DWORD data1, WORD data2, WORD data3, const BYTE *data4_8, BYTE *out_guid16) {
    DWORD i;
    if (!data4_8 || !out_guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    out_guid16[0] = (BYTE)(data1 & 0xFFu);
    out_guid16[1] = (BYTE)((data1 >> 8) & 0xFFu);
    out_guid16[2] = (BYTE)((data1 >> 16) & 0xFFu);
    out_guid16[3] = (BYTE)((data1 >> 24) & 0xFFu);
    out_guid16[4] = (BYTE)(data2 & 0xFFu);
    out_guid16[5] = (BYTE)((data2 >> 8) & 0xFFu);
    out_guid16[6] = (BYTE)(data3 & 0xFFu);
    out_guid16[7] = (BYTE)((data3 >> 8) & 0xFFu);
    for (i = 0; i < 8u; i++) {
        out_guid16[8u + i] = data4_8[i];
    }
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_unpack_guid(const BYTE *guid16, DWORD *out_data1, WORD *out_data2, WORD *out_data3, BYTE *out_data4_8) {
    DWORD i;
    if (!guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (out_data1) {
        *out_data1 = ((DWORD)guid16[0]) |
                     (((DWORD)guid16[1]) << 8) |
                     (((DWORD)guid16[2]) << 16) |
                     (((DWORD)guid16[3]) << 24);
    }
    if (out_data2) {
        *out_data2 = (WORD)(((DWORD)guid16[4]) | (((DWORD)guid16[5]) << 8));
    }
    if (out_data3) {
        *out_data3 = (WORD)(((DWORD)guid16[6]) | (((DWORD)guid16[7]) << 8));
    }
    if (out_data4_8) {
        for (i = 0; i < 8u; i++) {
            out_data4_8[i] = guid16[8u + i];
        }
    }
    g_last_error = UG_OK;
    return UG_OK;
}

/* ---- Format detection & parsing (ASCII/UTF-8 and UTF-16LE) ---- */

WASM_EXPORT LONG ug_detect_format(const BYTE *src, DWORD len) {
    if (!src) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (len == UG_LEN_CANONICAL) {
        g_last_error = UG_OK;
        return (LONG)UG_FMT_CANONICAL;
    }
    if (len == UG_LEN_COMPACT) {
        g_last_error = UG_OK;
        return (LONG)UG_FMT_COMPACT;
    }
    if (len == UG_LEN_BRACED && src[0] == '{' && src[UG_LEN_BRACED - 1u] == '}') {
        g_last_error = UG_OK;
        return (LONG)UG_FMT_BRACED;
    }
    if (len == UG_LEN_URN && ug_match_urn_prefix_a(src, len, 0u) == 1) {
        g_last_error = UG_OK;
        return (LONG)UG_FMT_URN;
    }
    return ug_fail(UG_ERR_BAD_LENGTH);
}

WASM_EXPORT LONG ug_parse(const BYTE *src, DWORD len, DWORD flags, BYTE *out_uuid16) {
    DWORD allow = flags & UG_ALLOW_ALL;
    BYTE tmp[16];
    LONG rc;

    if (!src || !out_uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (allow == 0u) {
        allow = UG_ALLOW_ALL;
    }
    if (flags & UG_PARSE_TRIM_WS) {
        while (len > 0u && ug_is_ascii_ws(src[0])) {
            src++;
            len--;
        }
        while (len > 0u && ug_is_ascii_ws(src[len - 1u])) {
            len--;
        }
    }

    if (len == UG_LEN_CANONICAL) {
        if (!(allow & UG_ALLOW_CANONICAL)) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_a(src, flags, tmp);
    } else if (len == UG_LEN_COMPACT) {
        if (!(allow & UG_ALLOW_COMPACT)) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_compact_core_a(src, flags, tmp);
    } else if (len == UG_LEN_BRACED) {
        if (!(allow & UG_ALLOW_BRACED) || src[0] != '{' || src[UG_LEN_BRACED - 1u] != '}') {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_a(src + 1u, flags, tmp);
    } else if (len == UG_LEN_URN) {
        if (!(allow & UG_ALLOW_URN) || ug_match_urn_prefix_a(src, len, flags) != 1) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_a(src + UG_LEN_URN_PREFIX, flags, tmp);
    } else {
        return ug_fail(UG_ERR_BAD_LENGTH);
    }

    if (rc < 0) {
        return ug_fail(rc);
    }
    if (flags & UG_PARSE_OUT_GUID) {
        ug_swap_to_guid(tmp, out_uuid16);
    } else {
        ug_copy_bytes(out_uuid16, tmp, 16u);
    }
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_parse_guid(const BYTE *src, DWORD len, DWORD flags, BYTE *out_guid16) {
    return ug_parse(src, len, flags | UG_PARSE_OUT_GUID, out_guid16);
}

WASM_EXPORT LONG ug_parse_w(const WORD *src_w, DWORD wlen, DWORD flags, BYTE *out_uuid16) {
    DWORD allow = flags & UG_ALLOW_ALL;
    BYTE tmp[16];
    LONG rc;

    if (!src_w || !out_uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (allow == 0u) {
        allow = UG_ALLOW_ALL;
    }
    if (flags & UG_PARSE_TRIM_WS) {
        while (wlen > 0u && ug_is_ascii_ws(src_w[0])) {
            src_w++;
            wlen--;
        }
        while (wlen > 0u && ug_is_ascii_ws(src_w[wlen - 1u])) {
            wlen--;
        }
    }

    if (wlen == UG_LEN_CANONICAL) {
        if (!(allow & UG_ALLOW_CANONICAL)) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_w(src_w, flags, tmp);
    } else if (wlen == UG_LEN_COMPACT) {
        if (!(allow & UG_ALLOW_COMPACT)) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_compact_core_w(src_w, flags, tmp);
    } else if (wlen == UG_LEN_BRACED) {
        if (!(allow & UG_ALLOW_BRACED) || src_w[0] != (WORD)'{' || src_w[UG_LEN_BRACED - 1u] != (WORD)'}') {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_w(src_w + 1u, flags, tmp);
    } else if (wlen == UG_LEN_URN) {
        if (!(allow & UG_ALLOW_URN) || ug_match_urn_prefix_w(src_w, wlen, flags) != 1) {
            return ug_fail(UG_ERR_BAD_FORMAT);
        }
        rc = ug_parse_canonical_core_w(src_w + UG_LEN_URN_PREFIX, flags, tmp);
    } else {
        return ug_fail(UG_ERR_BAD_LENGTH);
    }

    if (rc < 0) {
        return ug_fail(rc);
    }
    if (flags & UG_PARSE_OUT_GUID) {
        ug_swap_to_guid(tmp, out_uuid16);
    } else {
        ug_copy_bytes(out_uuid16, tmp, 16u);
    }
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_parse_guid_w(const WORD *src_w, DWORD wlen, DWORD flags, BYTE *out_guid16) {
    return ug_parse_w(src_w, wlen, flags | UG_PARSE_OUT_GUID, out_guid16);
}

/* ---- Formatting (ASCII/UTF-8 and UTF-16LE) ---- */

WASM_EXPORT LONG ug_format_len(DWORD format) {
    DWORD n = ug_format_bytes_len(format);
    if (n == 0u) {
        return ug_fail(UG_ERR_BAD_FORMAT);
    }
    g_last_error = UG_OK;
    return (LONG)n;
}

WASM_EXPORT LONG ug_format(const BYTE *uuid16, DWORD format, DWORD flags, BYTE *out, DWORD out_cap) {
    BYTE buf[48];
    LONG n;
    if (!uuid16 || !out) {
        return ug_fail(UG_ERR_INVALID);
    }
    n = ug_format_to_stack_a(uuid16, format, flags, buf);
    if (n < 0) {
        return ug_fail(n);
    }
    if (out_cap < (DWORD)n) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    ug_copy_bytes(out, buf, (DWORD)n);
    if (out_cap > (DWORD)n) {
        out[n] = 0u;
    }
    g_last_error = UG_OK;
    return n;
}

WASM_EXPORT LONG ug_format_guid(const BYTE *guid16, DWORD format, DWORD flags, BYTE *out, DWORD out_cap) {
    BYTE uuid[16];
    if (!guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(guid16, uuid);
    return ug_format(uuid, format, flags, out, out_cap);
}

WASM_EXPORT LONG ug_format_w(const BYTE *uuid16, DWORD format, DWORD flags, WORD *out_w, DWORD out_wcap) {
    BYTE buf[48];
    LONG n;
    DWORD i;
    if (!uuid16 || !out_w) {
        return ug_fail(UG_ERR_INVALID);
    }
    n = ug_format_to_stack_a(uuid16, format, flags, buf);
    if (n < 0) {
        return ug_fail(n);
    }
    if (out_wcap < (DWORD)n) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    for (i = 0; i < (DWORD)n; i++) {
        out_w[i] = (WORD)buf[i];
    }
    if (out_wcap > (DWORD)n) {
        out_w[n] = 0u;
    }
    g_last_error = UG_OK;
    return n;
}

WASM_EXPORT LONG ug_format_guid_w(const BYTE *guid16, DWORD format, DWORD flags, WORD *out_w, DWORD out_wcap) {
    BYTE uuid[16];
    if (!guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(guid16, uuid);
    return ug_format_w(uuid, format, flags, out_w, out_wcap);
}

/* ---- Raw hex byte helpers ---- */

WASM_EXPORT LONG ug_parse_hex_bytes(const BYTE *src, DWORD len, BYTE *out, DWORD out_cap) {
    DWORD bytes;
    DWORD i;
    if (!src || !out) {
        return ug_fail(UG_ERR_INVALID);
    }
    if ((len & 1u) != 0u) {
        return ug_fail(UG_ERR_BAD_LENGTH);
    }
    bytes = len >> 1;
    if (out_cap < bytes) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    for (i = 0; i < bytes; i++) {
        LONG hi = ug_hex_nibble(src[i * 2u], 0u);
        LONG lo;
        if (hi < 0) {
            return ug_fail(hi);
        }
        lo = ug_hex_nibble(src[i * 2u + 1u], 0u);
        if (lo < 0) {
            return ug_fail(lo);
        }
        out[i] = (BYTE)((((DWORD)hi) << 4) | (DWORD)lo);
    }
    g_last_error = UG_OK;
    return (LONG)bytes;
}

WASM_EXPORT LONG ug_format_hex_bytes(const BYTE *in, DWORD len, DWORD uppercase, BYTE *out, DWORD out_cap) {
    const BYTE *hex = uppercase ? g_hex_upper : g_hex_lower;
    DWORD needed;
    DWORD i;
    if (!in || !out) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (len > (0x7FFFFFFFu >> 1)) {
        return ug_fail(UG_ERR_OVERFLOW);
    }
    needed = len << 1;
    if (out_cap < needed) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    for (i = 0; i < len; i++) {
        out[i * 2u]      = hex[(in[i] >> 4) & 0x0Fu];
        out[i * 2u + 1u] = hex[in[i] & 0x0Fu];
    }
    if (out_cap > needed) {
        out[needed] = 0u;
    }
    g_last_error = UG_OK;
    return (LONG)needed;
}

/* ---- v4 / v7 byte-buffer builders (caller-supplied entropy) ---- */

WASM_EXPORT LONG ug_set_version_variant(BYTE *uuid16, DWORD version, DWORD variant) {
    if (!uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    if (version > 15u) {
        return ug_fail(UG_ERR_BAD_VERSION);
    }
    if (variant > 3u) {
        return ug_fail(UG_ERR_BAD_VARIANT);
    }
    uuid16[6] = (BYTE)((uuid16[6] & 0x0Fu) | (BYTE)(version << 4));
    switch (variant) {
        case UG_VARIANT_NCS:
            uuid16[8] = (BYTE)(uuid16[8] & 0x7Fu);
            break;
        case UG_VARIANT_RFC9562:
            uuid16[8] = (BYTE)((uuid16[8] & 0x3Fu) | 0x80u);
            break;
        case UG_VARIANT_MICROSOFT:
            uuid16[8] = (BYTE)((uuid16[8] & 0x1Fu) | 0xC0u);
            break;
        case UG_VARIANT_FUTURE:
            uuid16[8] = (BYTE)((uuid16[8] & 0x1Fu) | 0xE0u);
            break;
        default:
            break;
    }
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_build_v4(const BYTE *rand16, BYTE *out_uuid16) {
    if (!rand16 || !out_uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_copy_bytes(out_uuid16, rand16, 16u);
    out_uuid16[6] = (BYTE)((out_uuid16[6] & 0x0Fu) | 0x40u);
    out_uuid16[8] = (BYTE)((out_uuid16[8] & 0x3Fu) | 0x80u);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_build_v4_guid(const BYTE *rand16, BYTE *out_guid16) {
    BYTE uuid[16];
    LONG rc = ug_build_v4(rand16, uuid);
    if (rc < 0) {
        return rc;
    }
    if (!out_guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(uuid, out_guid16);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_build_v7(uint64_t unix_ms, const BYTE *rand10, BYTE *out_uuid16) {
    DWORD i;
    if (!rand10 || !out_uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    /* 48-bit big-endian Unix timestamp in milliseconds (octets 0..5) */
    out_uuid16[0] = (BYTE)((unix_ms >> 40) & 0xFFu);
    out_uuid16[1] = (BYTE)((unix_ms >> 32) & 0xFFu);
    out_uuid16[2] = (BYTE)((unix_ms >> 24) & 0xFFu);
    out_uuid16[3] = (BYTE)((unix_ms >> 16) & 0xFFu);
    out_uuid16[4] = (BYTE)((unix_ms >> 8)  & 0xFFu);
    out_uuid16[5] = (BYTE)(unix_ms & 0xFFu);
    /* Caller entropy for rand_a (octets 6..7) and rand_b (octets 8..15) */
    for (i = 0; i < 10u; i++) {
        out_uuid16[6u + i] = rand10[i];
    }
    /* RFC 9562 version 7 (0111) and variant (10) */
    out_uuid16[6] = (BYTE)((out_uuid16[6] & 0x0Fu) | 0x70u);
    out_uuid16[8] = (BYTE)((out_uuid16[8] & 0x3Fu) | 0x80u);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT LONG ug_build_v7_parts(DWORD ms_hi, DWORD ms_lo, const BYTE *rand10, BYTE *out_uuid16) {
    uint64_t ms = (((uint64_t)(ms_hi & 0xFFFFu)) << 32) | (uint64_t)ms_lo;
    return ug_build_v7(ms, rand10, out_uuid16);
}

WASM_EXPORT LONG ug_build_v7_guid_parts(DWORD ms_hi, DWORD ms_lo, const BYTE *rand10, BYTE *out_guid16) {
    BYTE uuid[16];
    LONG rc = ug_build_v7_parts(ms_hi, ms_lo, rand10, uuid);
    if (rc < 0) {
        return rc;
    }
    if (!out_guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_swap_to_guid(uuid, out_guid16);
    g_last_error = UG_OK;
    return UG_OK;
}

WASM_EXPORT void ug_reset_v7_monotonic(void) {
    g_v7_last_ms = 0u;
    g_v7_last_seq = 0u;
    g_v7_seeded = 0u;
}

WASM_EXPORT LONG ug_build_v7_monotonic(DWORD ms_hi, DWORD ms_lo, const BYTE *rand10, BYTE *out_uuid16) {
    uint64_t ms = (((uint64_t)(ms_hi & 0xFFFFu)) << 32) | (uint64_t)ms_lo;
    WORD seq;
    DWORD i;

    if (!rand10 || !out_uuid16) {
        return ug_fail(UG_ERR_INVALID);
    }

    if (!g_v7_seeded || ms > g_v7_last_ms) {
        seq = (WORD)((((DWORD)(rand10[0] & 0x0Fu)) << 8) | (DWORD)rand10[1]);
        g_v7_last_ms = ms;
        g_v7_last_seq = seq;
        g_v7_seeded = 1u;
    } else {
        ms = g_v7_last_ms;
        g_v7_last_seq = (WORD)((g_v7_last_seq + 1u) & 0x0FFFu);
        if (g_v7_last_seq == 0u) {
            if (ms < 0x0000FFFFFFFFFFFFULL) {
                ms++;
                g_v7_last_ms = ms;
            } else {
                return ug_fail(UG_ERR_OVERFLOW);
            }
        }
        seq = g_v7_last_seq;
    }

    out_uuid16[0] = (BYTE)((ms >> 40) & 0xFFu);
    out_uuid16[1] = (BYTE)((ms >> 32) & 0xFFu);
    out_uuid16[2] = (BYTE)((ms >> 24) & 0xFFu);
    out_uuid16[3] = (BYTE)((ms >> 16) & 0xFFu);
    out_uuid16[4] = (BYTE)((ms >> 8)  & 0xFFu);
    out_uuid16[5] = (BYTE)(ms & 0xFFu);
    out_uuid16[6] = (BYTE)(0x70u | ((seq >> 8) & 0x0Fu));
    out_uuid16[7] = (BYTE)(seq & 0xFFu);
    for (i = 2u; i < 10u; i++) {
        out_uuid16[6u + i] = rand10[i];
    }
    out_uuid16[8] = (BYTE)((out_uuid16[8] & 0x3Fu) | 0x80u);
    g_last_error = UG_OK;
    return UG_OK;
}

/* ---- Win32 / COM / RPC-style wrappers ---- */

INTERNAL DWORD ug_wcs_len_bounded(const WORD *s, DWORD max_len) {
    DWORD n = 0u;
    while (n < max_len && s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL DWORD ug_str_len_bounded(const BYTE *s, DWORD max_len) {
    DWORD n = 0u;
    while (n < max_len && s[n] != 0u) {
        n++;
    }
    return n;
}

/*
 * Win32 CLSIDFromString (ole32.dll / combase.dll):
 *   Expects NUL-terminated UTF-16LE braced GUID string "{8-4-4-4-12}".
 *   Writes mixed-endian Win32 GUID to pclsid16.
 *   Returns S_OK (0), E_INVALIDARG (0x80070057), or CO_E_CLASSSTRING (0x800401F3).
 */
WASM_EXPORT LONG CLSIDFromStringW(const WORD *lpsz, BYTE *pclsid16) {
    DWORD len;
    LONG rc;
    if (!pclsid16) {
        return UG_E_INVALIDARG;
    }
    if (!lpsz) {
        ug_fill_bytes(pclsid16, 0x00u, 16u);
        return UG_S_OK;
    }
    len = ug_wcs_len_bounded(lpsz, UG_LEN_BRACED + 2u);
    if (len != UG_LEN_BRACED) {
        return UG_CO_E_CLASSSTRING;
    }
    rc = ug_parse_w(lpsz, len, UG_ALLOW_BRACED | UG_PARSE_OUT_GUID, pclsid16);
    if (rc < 0) {
        return UG_CO_E_CLASSSTRING;
    }
    return UG_S_OK;
}

/*
 * Win32 StringFromGUID2 (ole32.dll / combase.dll):
 *   Formats mixed-endian Win32 GUID as uppercase braced UTF-16LE string
 *   "{8-4-4-4-12}\0". Returns 39 (code units including NUL), or 0 if
 *   cchMax < 39 or a pointer is NULL.
 */
WASM_EXPORT LONG StringFromGUID2W(const BYTE *rguid16, WORD *lpsz, LONG cchMax) {
    LONG n;
    if (!rguid16 || !lpsz || cchMax < (LONG)(UG_LEN_BRACED + 1u)) {
        return 0;
    }
    n = ug_format_guid_w(rguid16, UG_FMT_BRACED, UG_FMT_UPPER, lpsz, (DWORD)cchMax);
    if (n != (LONG)UG_LEN_BRACED) {
        return 0;
    }
    return n + 1;
}

/*
 * Win32 UuidFromStringA / UuidFromStringW (rpcrt4.dll):
 *   Parses canonical 36-char "8-4-4-4-12" into mixed-endian Win32 GUID.
 *   Returns RPC_S_OK (0) or RPC_S_INVALID_STRING_UUID (1705).
 */
WASM_EXPORT LONG UuidFromStringA(const BYTE *str, BYTE *out_guid16) {
    DWORD len;
    LONG rc;
    if (!out_guid16) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    if (!str) {
        ug_fill_bytes(out_guid16, 0x00u, 16u);
        return UG_RPC_S_OK;
    }
    len = ug_str_len_bounded(str, UG_LEN_CANONICAL + 2u);
    if (len != UG_LEN_CANONICAL) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    rc = ug_parse(str, len, UG_ALLOW_CANONICAL | UG_PARSE_OUT_GUID, out_guid16);
    if (rc < 0) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    return UG_RPC_S_OK;
}

WASM_EXPORT LONG UuidFromStringW(const WORD *str_w, BYTE *out_guid16) {
    DWORD len;
    LONG rc;
    if (!out_guid16) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    if (!str_w) {
        ug_fill_bytes(out_guid16, 0x00u, 16u);
        return UG_RPC_S_OK;
    }
    len = ug_wcs_len_bounded(str_w, UG_LEN_CANONICAL + 2u);
    if (len != UG_LEN_CANONICAL) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    rc = ug_parse_w(str_w, len, UG_ALLOW_CANONICAL | UG_PARSE_OUT_GUID, out_guid16);
    if (rc < 0) {
        return UG_RPC_S_INVALID_STRING_UUID;
    }
    return UG_RPC_S_OK;
}

/*
 * Win32 UuidToStringA / UuidToStringW (rpcrt4.dll):
 *   Formats mixed-endian Win32 GUID into lowercase canonical 36-char string
 *   plus NUL terminator (requires out_cap >= 37).
 */
WASM_EXPORT LONG UuidToStringA(const BYTE *guid16, BYTE *out, DWORD out_cap) {
    LONG n;
    if (!guid16 || !out || out_cap < (UG_LEN_CANONICAL + 1u)) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    n = ug_format_guid(guid16, UG_FMT_CANONICAL, UG_FMT_LOWER, out, out_cap);
    if (n < 0) {
        return n;
    }
    return UG_RPC_S_OK;
}

WASM_EXPORT LONG UuidToStringW(const BYTE *guid16, WORD *out_w, DWORD out_wcap) {
    LONG n;
    if (!guid16 || !out_w || out_wcap < (UG_LEN_CANONICAL + 1u)) {
        return ug_fail(UG_ERR_BUFFER_SMALL);
    }
    n = ug_format_guid_w(guid16, UG_FMT_CANONICAL, UG_FMT_LOWER, out_w, out_wcap);
    if (n < 0) {
        return n;
    }
    return UG_RPC_S_OK;
}

WASM_EXPORT LONG IsEqualGUID(const BYTE *g1, const BYTE *g2) {
    LONG r = ug_equal(g1, g2);
    return (r == 1) ? 1 : 0;
}

WASM_EXPORT LONG UuidCompare(const BYTE *g1, const BYTE *g2, LONG *status) {
    DWORD d1a, d1b;
    WORD d2a, d2b, d3a, d3b;
    BYTE d4a[8], d4b[8];
    DWORD i;

    if (!g1 && !g2) {
        if (status) *status = UG_RPC_S_OK;
        return 0;
    }
    if (!g1) {
        if (status) *status = UG_RPC_S_OK;
        return -1;
    }
    if (!g2) {
        if (status) *status = UG_RPC_S_OK;
        return 1;
    }
    ug_unpack_guid(g1, &d1a, &d2a, &d3a, d4a);
    ug_unpack_guid(g2, &d1b, &d2b, &d3b, d4b);

    if (status) *status = UG_RPC_S_OK;
    if (d1a != d1b) return (d1a < d1b) ? -1 : 1;
    if (d2a != d2b) return (d2a < d2b) ? -1 : 1;
    if (d3a != d3b) return (d3a < d3b) ? -1 : 1;
    for (i = 0; i < 8u; i++) {
        if (d4a[i] != d4b[i]) return (d4a[i] < d4b[i]) ? -1 : 1;
    }
    return 0;
}

WASM_EXPORT LONG UuidIsNil(const BYTE *g, LONG *status) {
    if (status) *status = UG_RPC_S_OK;
    if (!g) {
        return 1;
    }
    return (ug_is_nil(g) == 1) ? 1 : 0;
}

WASM_EXPORT LONG UuidCreateNil(BYTE *out_guid16) {
    if (!out_guid16) {
        return ug_fail(UG_ERR_INVALID);
    }
    ug_fill_bytes(out_guid16, 0x00u, 16u);
    g_last_error = UG_OK;
    return UG_RPC_S_OK;
}
