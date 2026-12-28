/*
 * Modern RFC 4511 / ITU-T X.690 ASN.1 BER LDAPv3 wire-format codec and
 * RFC 4514 Distinguished Name parser ported to standalone C for
 * wasm32-freestanding (backing wldap32.dll / Active Directory).
 *
 * Verified specifications and references:
 *   - ITU-T X.690 / ISO/IEC 8825-1 (ASN.1 BER encoding rules):
 *       Section 8.1.2: Identifier octets (short & high-tag-number form)
 *       Section 8.1.3: Length octets (short & definite long form)
 *       Section 8.2:   Boolean encoding (0x00 false, 0xFF true)
 *       Section 8.3:   Integer minimal two's-complement encoding
 *       Section 8.4:   Enumerated encoding
 *       Section 8.7:   Octet string encoding
 *       Section 8.8:   Null encoding
 *       Section 8.9/8.10: Sequence and Set encoding
 *   - IETF RFC 4511 (Lightweight Directory Access Protocol v3):
 *       Section 4.1.1: LDAPMessage envelope (messageID, protocolOp, controls)
 *       Section 4.1.9: Result codes (LDAPResult)
 *       Section 4.2:   BindRequest / BindResponse (simple & SASL auth)
 *       Section 4.3:   UnbindRequest
 *       Section 4.5.1: SearchRequest, scope, derefAliases, Filter tags
 *       Section 4.5.2: SearchResultEntry, SearchResultDone
 *   - IETF RFC 4514 (LDAP String Representation of Distinguished Names):
 *       Section 2/3:   RDN, multivalued '+', attributeType/OID, escapes, #hex
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters or return types (BYTE / uint8_t only).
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

/* ---- Module ABI & static buffers ---- */

#define LDAP_ABI_VERSION          0x00010000u
#define LDAP_SCRATCH_SIZE         8192u
#define LDAP_MAX_FILTER_DEPTH     32u
#define LDAP_MAX_FILTER_NODES     256u
#define LDAP_MAX_DN_ATTRS         64u

/* ---- Status / error codes ---- */

#define LDAP_OK                    0
#define LDAP_MORE                  1
#define LDAP_ERR_INVALID          -1
#define LDAP_ERR_BUFFER_SMALL     -2
#define LDAP_ERR_TRUNCATED        -3
#define LDAP_ERR_BAD_TAG          -4
#define LDAP_ERR_BAD_LENGTH       -5
#define LDAP_ERR_INDEFINITE_LEN   -6
#define LDAP_ERR_OVERFLOW         -7
#define LDAP_ERR_BAD_TYPE         -8
#define LDAP_ERR_BAD_MSG_ID       -9
#define LDAP_ERR_BAD_OP           -10
#define LDAP_ERR_BAD_VERSION      -11
#define LDAP_ERR_BAD_AUTH         -12
#define LDAP_ERR_BAD_SCOPE        -13
#define LDAP_ERR_BAD_DEREF        -14
#define LDAP_ERR_BAD_FILTER       -15
#define LDAP_ERR_DEPTH_LIMIT      -16
#define LDAP_ERR_BAD_DN           -17
#define LDAP_ERR_BAD_ESCAPE       -18
#define LDAP_ERR_BAD_HEX          -19
#define LDAP_ERR_NOT_FOUND        -20

/* ---- ITU-T X.690 BER tag classes and flags ---- */

#define BER_CLASS_UNIVERSAL       0x00u
#define BER_CLASS_APPLICATION     0x01u
#define BER_CLASS_CONTEXT         0x02u
#define BER_CLASS_PRIVATE         0x03u

#define BER_PRIMITIVE             0x00u
#define BER_CONSTRUCTED           0x01u

#define BER_TAG_BOOLEAN           0x01u
#define BER_TAG_INTEGER           0x02u
#define BER_TAG_OCTET_STRING      0x04u
#define BER_TAG_NULL              0x05u
#define BER_TAG_ENUMERATED        0x0Au
#define BER_TAG_SEQUENCE          0x10u
#define BER_TAG_SET               0x11u

/* ---- RFC 4511 protocolOp APPLICATION tag numbers ---- */

#define LDAP_OP_BIND_REQUEST             0u
#define LDAP_OP_BIND_RESPONSE            1u
#define LDAP_OP_UNBIND_REQUEST           2u
#define LDAP_OP_SEARCH_REQUEST           3u
#define LDAP_OP_SEARCH_RESULT_ENTRY      4u
#define LDAP_OP_SEARCH_RESULT_DONE       5u
#define LDAP_OP_MODIFY_REQUEST           6u
#define LDAP_OP_MODIFY_RESPONSE          7u
#define LDAP_OP_ADD_REQUEST              8u
#define LDAP_OP_ADD_RESPONSE             9u
#define LDAP_OP_DEL_REQUEST             10u
#define LDAP_OP_DEL_RESPONSE            11u
#define LDAP_OP_MOD_DN_REQUEST          12u
#define LDAP_OP_MOD_DN_RESPONSE         13u
#define LDAP_OP_COMPARE_REQUEST         14u
#define LDAP_OP_COMPARE_RESPONSE        15u
#define LDAP_OP_ABANDON_REQUEST         16u
#define LDAP_OP_SEARCH_RESULT_REFERENCE 19u
#define LDAP_OP_EXTENDED_REQUEST        23u
#define LDAP_OP_EXTENDED_RESPONSE       24u
#define LDAP_OP_INTERMEDIATE_RESPONSE   25u

/* ProtocolOp classification categories */
#define LDAP_OP_CAT_UNKNOWN              0u
#define LDAP_OP_CAT_REQUEST              1u
#define LDAP_OP_CAT_RESPONSE             2u
#define LDAP_OP_CAT_UNSOLICITED          3u

/* ---- RFC 4511 AuthenticationChoice context tags ---- */

#define LDAP_AUTH_SIMPLE                 0u
#define LDAP_AUTH_SASL                   3u

/* ---- RFC 4511 BindResponse / LDAPResult context tags ---- */

#define LDAP_RES_REFERRAL_TAG            3u
#define LDAP_BIND_SERVER_SASL_TAG        7u

/* ---- RFC 4511 LDAPMessage context tags ---- */

#define LDAP_MSG_CONTROLS_TAG            0u

/* ---- RFC 4511 SearchRequest scope & derefAliases ---- */

#define LDAP_SCOPE_BASE                  0u
#define LDAP_SCOPE_ONE                   1u
#define LDAP_SCOPE_SUB                   2u

#define LDAP_DEREF_NEVER                 0u
#define LDAP_DEREF_IN_SEARCH             1u
#define LDAP_DEREF_FINDING               2u
#define LDAP_DEREF_ALWAYS                3u

/* ---- RFC 4511 Search Filter context tags ---- */

#define LDAP_FILTER_AND                  0u
#define LDAP_FILTER_OR                   1u
#define LDAP_FILTER_NOT                  2u
#define LDAP_FILTER_EQ                   3u
#define LDAP_FILTER_SUBSTRINGS           4u
#define LDAP_FILTER_GE                   5u
#define LDAP_FILTER_LE                   6u
#define LDAP_FILTER_PRESENT              7u
#define LDAP_FILTER_APPROX               8u
#define LDAP_FILTER_EXT_MATCH            9u

/* ---- RFC 4511 SubstringFilter CHOICE context tags ---- */

#define LDAP_SUBSTR_INITIAL              0u
#define LDAP_SUBSTR_ANY                  1u
#define LDAP_SUBSTR_FINAL                2u

/* ---- RFC 4511 common LDAP resultCode values ---- */

#define LDAP_RC_SUCCESS                  0u
#define LDAP_RC_OPERATIONS_ERROR         1u
#define LDAP_RC_PROTOCOL_ERROR           2u
#define LDAP_RC_TIME_LIMIT_EXCEEDED      3u
#define LDAP_RC_SIZE_LIMIT_EXCEEDED      4u
#define LDAP_RC_COMPARE_FALSE            5u
#define LDAP_RC_COMPARE_TRUE             6u
#define LDAP_RC_AUTH_METHOD_NOT_SUPP     7u
#define LDAP_RC_STRONGER_AUTH_REQ        8u
#define LDAP_RC_REFERRAL                10u
#define LDAP_RC_ADMIN_LIMIT_EXCEEDED    11u
#define LDAP_RC_UNAVAILABLE_CRIT_EXT    12u
#define LDAP_RC_CONFIDENTIALITY_REQ     13u
#define LDAP_RC_SASL_BIND_IN_PROGRESS   14u
#define LDAP_RC_NO_SUCH_ATTRIBUTE       16u
#define LDAP_RC_UNDEFINED_ATTR_TYPE     17u
#define LDAP_RC_INAPPROPRIATE_MATCHING  18u
#define LDAP_RC_CONSTRAINT_VIOLATION    19u
#define LDAP_RC_ATTR_OR_VAL_EXISTS      20u
#define LDAP_RC_INVALID_ATTR_SYNTAX     21u
#define LDAP_RC_NO_SUCH_OBJECT          32u
#define LDAP_RC_ALIAS_PROBLEM           33u
#define LDAP_RC_INVALID_DN_SYNTAX       34u
#define LDAP_RC_BUSY                    51u
#define LDAP_RC_UNAVAILABLE             52u
#define LDAP_RC_UNWILLING_TO_PERFORM    53u
#define LDAP_RC_INVALID_CREDENTIALS     49u
#define LDAP_RC_INSUFFICIENT_ACCESS     50u
#define LDAP_RC_OTHER                   80u

/* ---- Public ABI structs (all unsigned 32-bit fields for clean wasm32 ABI) ---- */

typedef struct ldap_tlv_info {
    DWORD tag_class;
    DWORD constructed;
    DWORD tag_num;
    DWORD header_len;
    DWORD val_offset;
    DWORD val_len;
    DWORD next_offset;
} ldap_tlv_info_t;

typedef struct ldap_message_info {
    DWORD message_id;
    DWORD op_tag;
    DWORD op_constructed;
    DWORD op_tlv_offset;
    DWORD op_tlv_len;
    DWORD op_val_offset;
    DWORD op_val_len;
    DWORD has_controls;
    DWORD controls_offset;
    DWORD controls_len;
    DWORD total_len;
} ldap_message_info_t;

typedef struct ldap_bind_req_info {
    DWORD message_id;
    DWORD version;
    DWORD name_offset;
    DWORD name_len;
    DWORD auth_tag;
    DWORD auth_offset;
    DWORD auth_len;
    DWORD total_len;
} ldap_bind_req_info_t;

typedef struct ldap_result_info {
    DWORD message_id;
    DWORD op_tag;
    DWORD result_code;
    DWORD matched_dn_offset;
    DWORD matched_dn_len;
    DWORD diag_msg_offset;
    DWORD diag_msg_len;
    DWORD has_referral;
    DWORD referral_offset;
    DWORD referral_len;
    DWORD has_sasl_creds;
    DWORD sasl_creds_offset;
    DWORD sasl_creds_len;
    DWORD total_len;
} ldap_result_info_t;

typedef struct ldap_search_req_info {
    DWORD message_id;
    DWORD base_dn_offset;
    DWORD base_dn_len;
    DWORD scope;
    DWORD deref_aliases;
    DWORD size_limit;
    DWORD time_limit;
    DWORD types_only;
    DWORD filter_offset;
    DWORD filter_len;
    DWORD attrs_offset;
    DWORD attrs_len;
    DWORD attr_count;
    DWORD total_len;
} ldap_search_req_info_t;

typedef struct ldap_search_entry_info {
    DWORD message_id;
    DWORD object_name_offset;
    DWORD object_name_len;
    DWORD attrs_offset;
    DWORD attrs_len;
    DWORD attr_count;
    DWORD total_len;
} ldap_search_entry_info_t;

typedef struct ldap_partial_attr_info {
    DWORD type_offset;
    DWORD type_len;
    DWORD vals_offset;
    DWORD vals_len;
    DWORD val_count;
    DWORD next_offset;
} ldap_partial_attr_info_t;

typedef struct ldap_filter_node_info {
    DWORD filter_tag;
    DWORD constructed;
    DWORD val_offset;
    DWORD val_len;
    DWORD attr_offset;
    DWORD attr_len;
    DWORD assertion_offset;
    DWORD assertion_len;
    DWORD next_offset;
} ldap_filter_node_info_t;

typedef struct ldap_dn_attr {
    DWORD rdn_index;
    DWORD is_multivalued;
    DWORD is_hex;
    DWORD type_offset;
    DWORD type_len;
    DWORD val_offset;
    DWORD val_len;
} ldap_dn_attr_t;

/* ---- Static scratch buffer & internal state ---- */

static BYTE g_ldap_scratch[LDAP_SCRATCH_SIZE];

/* Iterative validation stack kept static to avoid wasm32 64 KiB stack pressure */
typedef struct ldap_filter_frame {
    DWORD offset;
    DWORD end;
    DWORD depth;
} ldap_filter_frame_t;

static ldap_filter_frame_t g_filter_stack[LDAP_MAX_FILTER_DEPTH + 4u];

/* ---- Freestanding byte helpers (avoid clang memcpy/memset emission) ---- */

INTERNAL void ldap_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (!dst || !src) return;
    if (dst <= src || dst >= src + len) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
            __asm__ volatile("" ::: "memory");
        }
    } else {
        for (i = len; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
            __asm__ volatile("" ::: "memory");
        }
    }
}

INTERNAL void ldap_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    if (!dst) return;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
        __asm__ volatile("" ::: "memory");
    }
}

INTERNAL BYTE ldap_to_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL DWORD ldap_is_alpha(BYTE c) {
    return ((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'a' && c <= (BYTE)'z')) ? 1u : 0u;
}

INTERNAL DWORD ldap_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1u : 0u;
}

INTERNAL DWORD ldap_is_hex(BYTE c) {
    return (ldap_is_digit(c) ||
            (c >= (BYTE)'A' && c <= (BYTE)'F') ||
            (c >= (BYTE)'a' && c <= (BYTE)'f')) ? 1u : 0u;
}

INTERNAL BYTE ldap_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (BYTE)(c - (BYTE)'0');
    if (c >= (BYTE)'A' && c <= (BYTE)'F') return (BYTE)(c - (BYTE)'A' + 10u);
    if (c >= (BYTE)'a' && c <= (BYTE)'f') return (BYTE)(c - (BYTE)'a' + 10u);
    return 0xFFu;
}

INTERNAL DWORD ldap_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? 1u : 0u;
}

INTERNAL DWORD ldap_str_len_max(const BYTE *s, DWORD max_len) {
    DWORD n = 0u;
    if (!s) return 0u;
    while (n < max_len && s[n] != 0u) n++;
    return n;
}

INTERNAL DWORD ldap_eq_ascii_ci(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) return 0u;
    for (i = 0u; i < alen; i++) {
        if (ldap_to_lower(a[i]) != ldap_to_lower(b[i])) return 0u;
    }
    return 1u;
}

/* ---- Module ABI helpers ---- */

WASM_EXPORT DWORD ldap_abi_version(void) {
    return LDAP_ABI_VERSION;
}

WASM_EXPORT BYTE *ldap_get_scratch_ptr(void) {
    return g_ldap_scratch;
}

WASM_EXPORT DWORD ldap_get_scratch_size(void) {
    return LDAP_SCRATCH_SIZE;
}

WASM_EXPORT void ldap_clear_scratch(void) {
    ldap_zero_bytes(g_ldap_scratch, LDAP_SCRATCH_SIZE);
}

/* ---- ITU-T X.690 BER encoding primitives ---- */

WASM_EXPORT LONG ldap_ber_tag_len(DWORD tag_num) {
    DWORD len = 1u;
    if (tag_num < 31u) return 1;
    while (tag_num > 0u) {
        len++;
        tag_num >>= 7u;
        if (len > 6u) return LDAP_ERR_OVERFLOW;
    }
    return (LONG)len;
}

WASM_EXPORT LONG ldap_ber_length_len(DWORD val_len) {
    if (val_len < 128u) return 1;
    if (val_len <= 0xFFu) return 2;
    if (val_len <= 0xFFFFu) return 3;
    if (val_len <= 0xFFFFFFu) return 4;
    return 5;
}

WASM_EXPORT LONG ldap_ber_encode_tag(
    BYTE *out,
    DWORD cap,
    DWORD tag_class,
    DWORD constructed,
    DWORD tag_num
) {
    BYTE first;
    BYTE tmp[5];
    DWORD count = 0u;
    DWORD i;

    if (!out || tag_class > 3u || constructed > 1u) return LDAP_ERR_INVALID;
    first = (BYTE)((tag_class << 6u) | (constructed << 5u));

    if (tag_num < 31u) {
        if (cap < 1u) return LDAP_ERR_BUFFER_SMALL;
        out[0] = (BYTE)(first | (BYTE)tag_num);
        return 1;
    }

    /* High-tag-number form (X.690 Section 8.1.2.4): base-128 big-endian VLQ */
    while (tag_num > 0u) {
        if (count >= 5u) return LDAP_ERR_OVERFLOW;
        tmp[count++] = (BYTE)(tag_num & 0x7Fu);
        tag_num >>= 7u;
    }
    if (cap < 1u + count) return LDAP_ERR_BUFFER_SMALL;

    out[0] = (BYTE)(first | 0x1Fu);
    for (i = 0u; i < count; i++) {
        BYTE b = tmp[count - 1u - i];
        if (i + 1u < count) b |= 0x80u;
        out[1u + i] = b;
    }
    return (LONG)(1u + count);
}

WASM_EXPORT LONG ldap_ber_encode_length(BYTE *out, DWORD cap, DWORD val_len) {
    DWORD nbytes;
    DWORD i;

    if (!out) return LDAP_ERR_INVALID;
    if (val_len < 128u) {
        if (cap < 1u) return LDAP_ERR_BUFFER_SMALL;
        out[0] = (BYTE)val_len;
        return 1;
    }

    if (val_len <= 0xFFu) nbytes = 1u;
    else if (val_len <= 0xFFFFu) nbytes = 2u;
    else if (val_len <= 0xFFFFFFu) nbytes = 3u;
    else nbytes = 4u;

    if (cap < 1u + nbytes) return LDAP_ERR_BUFFER_SMALL;
    out[0] = (BYTE)(0x80u | nbytes);
    for (i = 0u; i < nbytes; i++) {
        out[1u + i] = (BYTE)((val_len >> ((nbytes - 1u - i) * 8u)) & 0xFFu);
    }
    return (LONG)(1u + nbytes);
}

WASM_EXPORT LONG ldap_ber_encode_tlv(
    BYTE *out,
    DWORD cap,
    DWORD tag_class,
    DWORD constructed,
    DWORD tag_num,
    const BYTE *val,
    DWORD val_len
) {
    LONG tlen;
    LONG llen;
    DWORD hdr_len;

    if (!out) return LDAP_ERR_INVALID;
    if (val_len > 0u && !val) return LDAP_ERR_INVALID;

    tlen = ldap_ber_encode_tag(out, cap, tag_class, constructed, tag_num);
    if (tlen < 0) return tlen;
    llen = ldap_ber_encode_length(out + (DWORD)tlen, cap - (DWORD)tlen, val_len);
    if (llen < 0) return llen;

    hdr_len = (DWORD)tlen + (DWORD)llen;
    if (val_len > cap - hdr_len) return LDAP_ERR_BUFFER_SMALL;
    if (val_len > 0u) {
        ldap_copy_bytes(out + hdr_len, val, val_len);
    }
    return (LONG)(hdr_len + val_len);
}

INTERNAL LONG ldap_ber_encode_int_bytes(
    BYTE *out,
    DWORD cap,
    DWORD tag_class,
    DWORD tag_num,
    LONG value
) {
    BYTE buf[5];
    DWORD uval = (DWORD)value;
    DWORD len = 0u;
    DWORD i;

    /* Minimal two's-complement big-endian representation (X.690 8.3.2) */
    if (value >= 0) {
        if (uval <= 0x7Fu) {
            buf[0] = (BYTE)uval;
            len = 1u;
        } else if (uval <= 0x7FFFu) {
            buf[0] = (BYTE)(uval >> 8u);
            buf[1] = (BYTE)(uval & 0xFFu);
            len = 2u;
        } else if (uval <= 0x7FFFFFu) {
            buf[0] = (BYTE)(uval >> 16u);
            buf[1] = (BYTE)((uval >> 8u) & 0xFFu);
            buf[2] = (BYTE)(uval & 0xFFu);
            len = 3u;
        } else {
            buf[0] = (BYTE)(uval >> 24u);
            buf[1] = (BYTE)((uval >> 16u) & 0xFFu);
            buf[2] = (BYTE)((uval >> 8u) & 0xFFu);
            buf[3] = (BYTE)(uval & 0xFFu);
            len = 4u;
        }
    } else {
        if (value >= -128) {
            buf[0] = (BYTE)(uval & 0xFFu);
            len = 1u;
        } else if (value >= -32768) {
            buf[0] = (BYTE)((uval >> 8u) & 0xFFu);
            buf[1] = (BYTE)(uval & 0xFFu);
            len = 2u;
        } else if (value >= -8388608) {
            buf[0] = (BYTE)((uval >> 16u) & 0xFFu);
            buf[1] = (BYTE)((uval >> 8u) & 0xFFu);
            buf[2] = (BYTE)(uval & 0xFFu);
            len = 3u;
        } else {
            for (i = 0u; i < 4u; i++) {
                buf[i] = (BYTE)((uval >> ((3u - i) * 8u)) & 0xFFu);
            }
            len = 4u;
        }
    }

    return ldap_ber_encode_tlv(out, cap, tag_class, BER_PRIMITIVE, tag_num, buf, len);
}

WASM_EXPORT LONG ldap_ber_encode_int32(BYTE *out, DWORD cap, LONG value) {
    return ldap_ber_encode_int_bytes(out, cap, BER_CLASS_UNIVERSAL, BER_TAG_INTEGER, value);
}

WASM_EXPORT LONG ldap_ber_encode_uint32(BYTE *out, DWORD cap, DWORD value) {
    BYTE buf[5];
    DWORD len = 0u;

    if (value <= 0x7Fu) {
        buf[0] = (BYTE)value;
        len = 1u;
    } else if (value <= 0x7FFFu) {
        buf[0] = (BYTE)(value >> 8u);
        buf[1] = (BYTE)(value & 0xFFu);
        len = 2u;
    } else if (value <= 0x7FFFFFu) {
        buf[0] = (BYTE)(value >> 16u);
        buf[1] = (BYTE)((value >> 8u) & 0xFFu);
        buf[2] = (BYTE)(value & 0xFFu);
        len = 3u;
    } else if (value <= 0x7FFFFFFFu) {
        buf[0] = (BYTE)(value >> 24u);
        buf[1] = (BYTE)((value >> 16u) & 0xFFu);
        buf[2] = (BYTE)((value >> 8u) & 0xFFu);
        buf[3] = (BYTE)(value & 0xFFu);
        len = 4u;
    } else {
        buf[0] = 0x00u;
        buf[1] = (BYTE)(value >> 24u);
        buf[2] = (BYTE)((value >> 16u) & 0xFFu);
        buf[3] = (BYTE)((value >> 8u) & 0xFFu);
        buf[4] = (BYTE)(value & 0xFFu);
        len = 5u;
    }
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_PRIMITIVE, BER_TAG_INTEGER, buf, len);
}

WASM_EXPORT LONG ldap_ber_encode_enumerated(BYTE *out, DWORD cap, DWORD value) {
    BYTE buf[5];
    DWORD len = 0u;

    if (value <= 0x7Fu) {
        buf[0] = (BYTE)value;
        len = 1u;
    } else if (value <= 0x7FFFu) {
        buf[0] = (BYTE)(value >> 8u);
        buf[1] = (BYTE)(value & 0xFFu);
        len = 2u;
    } else if (value <= 0x7FFFFFu) {
        buf[0] = (BYTE)(value >> 16u);
        buf[1] = (BYTE)((value >> 8u) & 0xFFu);
        buf[2] = (BYTE)(value & 0xFFu);
        len = 3u;
    } else if (value <= 0x7FFFFFFFu) {
        buf[0] = (BYTE)(value >> 24u);
        buf[1] = (BYTE)((value >> 16u) & 0xFFu);
        buf[2] = (BYTE)((value >> 8u) & 0xFFu);
        buf[3] = (BYTE)(value & 0xFFu);
        len = 4u;
    } else {
        buf[0] = 0x00u;
        buf[1] = (BYTE)(value >> 24u);
        buf[2] = (BYTE)((value >> 16u) & 0xFFu);
        buf[3] = (BYTE)((value >> 8u) & 0xFFu);
        buf[4] = (BYTE)(value & 0xFFu);
        len = 5u;
    }
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_PRIMITIVE, BER_TAG_ENUMERATED, buf, len);
}

WASM_EXPORT LONG ldap_ber_encode_bool(BYTE *out, DWORD cap, DWORD value) {
    BYTE b = value ? 0xFFu : 0x00u;
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_PRIMITIVE, BER_TAG_BOOLEAN, &b, 1u);
}

WASM_EXPORT LONG ldap_ber_encode_octet_string(BYTE *out, DWORD cap, const BYTE *data, DWORD len) {
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_PRIMITIVE, BER_TAG_OCTET_STRING, data, len);
}

WASM_EXPORT LONG ldap_ber_encode_null(BYTE *out, DWORD cap) {
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_PRIMITIVE, BER_TAG_NULL, NULL, 0u);
}

WASM_EXPORT LONG ldap_ber_encode_sequence(BYTE *out, DWORD cap, const BYTE *body, DWORD body_len) {
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SEQUENCE, body, body_len);
}

WASM_EXPORT LONG ldap_ber_encode_set(BYTE *out, DWORD cap, const BYTE *body, DWORD body_len) {
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SET, body, body_len);
}

/* ---- ITU-T X.690 BER decoding primitives ---- */

WASM_EXPORT LONG ldap_ber_decode_tlv(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    ldap_tlv_info_t *out
) {
    DWORD pos = offset;
    BYTE first;
    DWORD tag_class;
    DWORD constructed;
    DWORD tag_num;
    BYTE len_byte;
    DWORD val_len = 0u;

    if (!buf || !out) return LDAP_ERR_INVALID;
    if (offset >= len) return LDAP_ERR_TRUNCATED;

    first = buf[pos++];
    tag_class = (DWORD)((first >> 6u) & 0x03u);
    constructed = (DWORD)((first >> 5u) & 0x01u);
    tag_num = (DWORD)(first & 0x1Fu);

    if (tag_num == 0x1Fu) {
        /* High-tag-number form */
        DWORD shift_count = 0u;
        tag_num = 0u;
        for (;;) {
            BYTE b;
            if (pos >= len) return LDAP_ERR_TRUNCATED;
            b = buf[pos++];
            if (shift_count == 0u && b == 0x80u) return LDAP_ERR_BAD_TAG;
            if (tag_num > (0xFFFFFFFFu >> 7u)) return LDAP_ERR_OVERFLOW;
            tag_num = (tag_num << 7u) | (DWORD)(b & 0x7Fu);
            shift_count++;
            if ((b & 0x80u) == 0u) break;
            if (shift_count >= 5u) return LDAP_ERR_OVERFLOW;
        }
        if (tag_num < 31u) return LDAP_ERR_BAD_TAG;
    }

    if (pos >= len) return LDAP_ERR_TRUNCATED;
    len_byte = buf[pos++];
    if ((len_byte & 0x80u) == 0u) {
        val_len = (DWORD)len_byte;
    } else {
        DWORD nbytes = (DWORD)(len_byte & 0x7Fu);
        DWORD i;
        if (nbytes == 0u) return LDAP_ERR_INDEFINITE_LEN;
        if (nbytes == 0x7Fu) return LDAP_ERR_BAD_LENGTH;
        if (nbytes > 4u) return LDAP_ERR_OVERFLOW;
        if (pos + nbytes > len) return LDAP_ERR_TRUNCATED;
        for (i = 0u; i < nbytes; i++) {
            val_len = (val_len << 8u) | (DWORD)buf[pos++];
        }
    }

    if (val_len > len - pos) return LDAP_ERR_TRUNCATED;

    out->tag_class = tag_class;
    out->constructed = constructed;
    out->tag_num = tag_num;
    out->header_len = pos - offset;
    out->val_offset = pos;
    out->val_len = val_len;
    out->next_offset = pos + val_len;
    return LDAP_OK;
}

INTERNAL LONG ldap_ber_decode_int_body(const BYTE *buf, DWORD val_offset, DWORD val_len, LONG *out_val) {
    DWORD i;
    DWORD uval;

    if (!buf || !out_val) return LDAP_ERR_INVALID;
    if (val_len == 0u || val_len > 4u) return LDAP_ERR_BAD_LENGTH;

    if (buf[val_offset] & 0x80u) {
        uval = 0xFFFFFFFFu;
    } else {
        uval = 0u;
    }
    for (i = 0u; i < val_len; i++) {
        uval = (uval << 8u) | (DWORD)buf[val_offset + i];
    }
    *out_val = (LONG)uval;
    return LDAP_OK;
}

INTERNAL LONG ldap_ber_decode_uint_body(const BYTE *buf, DWORD val_offset, DWORD val_len, DWORD *out_val) {
    DWORD i;
    DWORD uval = 0u;

    if (!buf || !out_val) return LDAP_ERR_INVALID;
    if (val_len == 0u || val_len > 5u) return LDAP_ERR_BAD_LENGTH;
    if (buf[val_offset] & 0x80u) return LDAP_ERR_OVERFLOW; /* negative */
    if (val_len == 5u && buf[val_offset] != 0x00u) return LDAP_ERR_OVERFLOW;

    for (i = 0u; i < val_len; i++) {
        uval = (uval << 8u) | (DWORD)buf[val_offset + i];
    }
    *out_val = uval;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_ber_decode_int32(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    LONG *out_val,
    DWORD *out_next
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!out_val) return LDAP_ERR_INVALID;
    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_UNIVERSAL || tlv.constructed != BER_PRIMITIVE ||
        tlv.tag_num != BER_TAG_INTEGER) {
        return LDAP_ERR_BAD_TYPE;
    }
    rc = ldap_ber_decode_int_body(buf, tlv.val_offset, tlv.val_len, out_val);
    if (rc != LDAP_OK) return rc;
    if (out_next) *out_next = tlv.next_offset;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_ber_decode_uint32(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD *out_val,
    DWORD *out_next
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!out_val) return LDAP_ERR_INVALID;
    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_UNIVERSAL || tlv.constructed != BER_PRIMITIVE ||
        tlv.tag_num != BER_TAG_INTEGER) {
        return LDAP_ERR_BAD_TYPE;
    }
    rc = ldap_ber_decode_uint_body(buf, tlv.val_offset, tlv.val_len, out_val);
    if (rc != LDAP_OK) return rc;
    if (out_next) *out_next = tlv.next_offset;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_ber_decode_enumerated(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD *out_val,
    DWORD *out_next
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!out_val) return LDAP_ERR_INVALID;
    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_UNIVERSAL || tlv.constructed != BER_PRIMITIVE ||
        tlv.tag_num != BER_TAG_ENUMERATED) {
        return LDAP_ERR_BAD_TYPE;
    }
    rc = ldap_ber_decode_uint_body(buf, tlv.val_offset, tlv.val_len, out_val);
    if (rc != LDAP_OK) return rc;
    if (out_next) *out_next = tlv.next_offset;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_ber_decode_bool(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD *out_val,
    DWORD *out_next
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!out_val) return LDAP_ERR_INVALID;
    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_UNIVERSAL || tlv.constructed != BER_PRIMITIVE ||
        tlv.tag_num != BER_TAG_BOOLEAN) {
        return LDAP_ERR_BAD_TYPE;
    }
    if (tlv.val_len != 1u) return LDAP_ERR_BAD_LENGTH;
    *out_val = (buf[tlv.val_offset] != 0u) ? 1u : 0u;
    if (out_next) *out_next = tlv.next_offset;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_ber_decode_octet_string(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD *out_val_off,
    DWORD *out_val_len,
    DWORD *out_next
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!out_val_off || !out_val_len) return LDAP_ERR_INVALID;
    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_UNIVERSAL || tlv.constructed != BER_PRIMITIVE ||
        tlv.tag_num != BER_TAG_OCTET_STRING) {
        return LDAP_ERR_BAD_TYPE;
    }
    *out_val_off = tlv.val_offset;
    *out_val_len = tlv.val_len;
    if (out_next) *out_next = tlv.next_offset;
    return LDAP_OK;
}

/* ---- RFC 4511 protocolOp classifier & names ---- */

WASM_EXPORT DWORD ldap_classify_op(DWORD op_tag) {
    switch (op_tag) {
        case LDAP_OP_BIND_REQUEST:
        case LDAP_OP_UNBIND_REQUEST:
        case LDAP_OP_SEARCH_REQUEST:
        case LDAP_OP_MODIFY_REQUEST:
        case LDAP_OP_ADD_REQUEST:
        case LDAP_OP_DEL_REQUEST:
        case LDAP_OP_MOD_DN_REQUEST:
        case LDAP_OP_COMPARE_REQUEST:
        case LDAP_OP_ABANDON_REQUEST:
        case LDAP_OP_EXTENDED_REQUEST:
            return LDAP_OP_CAT_REQUEST;
        case LDAP_OP_BIND_RESPONSE:
        case LDAP_OP_SEARCH_RESULT_ENTRY:
        case LDAP_OP_SEARCH_RESULT_DONE:
        case LDAP_OP_MODIFY_RESPONSE:
        case LDAP_OP_ADD_RESPONSE:
        case LDAP_OP_DEL_RESPONSE:
        case LDAP_OP_MOD_DN_RESPONSE:
        case LDAP_OP_COMPARE_RESPONSE:
        case LDAP_OP_SEARCH_RESULT_REFERENCE:
        case LDAP_OP_EXTENDED_RESPONSE:
            return LDAP_OP_CAT_RESPONSE;
        case LDAP_OP_INTERMEDIATE_RESPONSE:
            return LDAP_OP_CAT_UNSOLICITED;
        default:
            return LDAP_OP_CAT_UNKNOWN;
    }
}

WASM_EXPORT const BYTE *ldap_op_name(DWORD op_tag) {
    switch (op_tag) {
        case LDAP_OP_BIND_REQUEST:            return (const BYTE *)"BindRequest";
        case LDAP_OP_BIND_RESPONSE:           return (const BYTE *)"BindResponse";
        case LDAP_OP_UNBIND_REQUEST:          return (const BYTE *)"UnbindRequest";
        case LDAP_OP_SEARCH_REQUEST:          return (const BYTE *)"SearchRequest";
        case LDAP_OP_SEARCH_RESULT_ENTRY:     return (const BYTE *)"SearchResultEntry";
        case LDAP_OP_SEARCH_RESULT_DONE:      return (const BYTE *)"SearchResultDone";
        case LDAP_OP_MODIFY_REQUEST:          return (const BYTE *)"ModifyRequest";
        case LDAP_OP_MODIFY_RESPONSE:         return (const BYTE *)"ModifyResponse";
        case LDAP_OP_ADD_REQUEST:             return (const BYTE *)"AddRequest";
        case LDAP_OP_ADD_RESPONSE:            return (const BYTE *)"AddResponse";
        case LDAP_OP_DEL_REQUEST:             return (const BYTE *)"DelRequest";
        case LDAP_OP_DEL_RESPONSE:            return (const BYTE *)"DelResponse";
        case LDAP_OP_MOD_DN_REQUEST:          return (const BYTE *)"ModifyDNRequest";
        case LDAP_OP_MOD_DN_RESPONSE:         return (const BYTE *)"ModifyDNResponse";
        case LDAP_OP_COMPARE_REQUEST:         return (const BYTE *)"CompareRequest";
        case LDAP_OP_COMPARE_RESPONSE:        return (const BYTE *)"CompareResponse";
        case LDAP_OP_ABANDON_REQUEST:         return (const BYTE *)"AbandonRequest";
        case LDAP_OP_SEARCH_RESULT_REFERENCE: return (const BYTE *)"SearchResultReference";
        case LDAP_OP_EXTENDED_REQUEST:        return (const BYTE *)"ExtendedRequest";
        case LDAP_OP_EXTENDED_RESPONSE:       return (const BYTE *)"ExtendedResponse";
        case LDAP_OP_INTERMEDIATE_RESPONSE:   return (const BYTE *)"IntermediateResponse";
        default:                              return (const BYTE *)"UnknownOp";
    }
}

WASM_EXPORT const BYTE *ldap_result_code_name(DWORD code) {
    switch (code) {
        case LDAP_RC_SUCCESS:                return (const BYTE *)"success";
        case LDAP_RC_OPERATIONS_ERROR:       return (const BYTE *)"operationsError";
        case LDAP_RC_PROTOCOL_ERROR:         return (const BYTE *)"protocolError";
        case LDAP_RC_TIME_LIMIT_EXCEEDED:    return (const BYTE *)"timeLimitExceeded";
        case LDAP_RC_SIZE_LIMIT_EXCEEDED:    return (const BYTE *)"sizeLimitExceeded";
        case LDAP_RC_COMPARE_FALSE:          return (const BYTE *)"compareFalse";
        case LDAP_RC_COMPARE_TRUE:           return (const BYTE *)"compareTrue";
        case LDAP_RC_AUTH_METHOD_NOT_SUPP:   return (const BYTE *)"authMethodNotSupported";
        case LDAP_RC_STRONGER_AUTH_REQ:      return (const BYTE *)"strongerAuthRequired";
        case LDAP_RC_REFERRAL:               return (const BYTE *)"referral";
        case LDAP_RC_ADMIN_LIMIT_EXCEEDED:   return (const BYTE *)"adminLimitExceeded";
        case LDAP_RC_UNAVAILABLE_CRIT_EXT:   return (const BYTE *)"unavailableCriticalExtension";
        case LDAP_RC_CONFIDENTIALITY_REQ:    return (const BYTE *)"confidentialityRequired";
        case LDAP_RC_SASL_BIND_IN_PROGRESS:  return (const BYTE *)"saslBindInProgress";
        case LDAP_RC_NO_SUCH_ATTRIBUTE:      return (const BYTE *)"noSuchAttribute";
        case LDAP_RC_UNDEFINED_ATTR_TYPE:    return (const BYTE *)"undefinedAttributeType";
        case LDAP_RC_INAPPROPRIATE_MATCHING: return (const BYTE *)"inappropriateMatching";
        case LDAP_RC_CONSTRAINT_VIOLATION:   return (const BYTE *)"constraintViolation";
        case LDAP_RC_ATTR_OR_VAL_EXISTS:     return (const BYTE *)"attributeOrValueExists";
        case LDAP_RC_INVALID_ATTR_SYNTAX:    return (const BYTE *)"invalidAttributeSyntax";
        case LDAP_RC_NO_SUCH_OBJECT:         return (const BYTE *)"noSuchObject";
        case LDAP_RC_ALIAS_PROBLEM:          return (const BYTE *)"aliasProblem";
        case LDAP_RC_INVALID_DN_SYNTAX:      return (const BYTE *)"invalidDNSyntax";
        case LDAP_RC_INVALID_CREDENTIALS:    return (const BYTE *)"invalidCredentials";
        case LDAP_RC_INSUFFICIENT_ACCESS:    return (const BYTE *)"insufficientAccessRights";
        case LDAP_RC_BUSY:                   return (const BYTE *)"busy";
        case LDAP_RC_UNAVAILABLE:            return (const BYTE *)"unavailable";
        case LDAP_RC_UNWILLING_TO_PERFORM:   return (const BYTE *)"unwillingToPerform";
        case LDAP_RC_OTHER:                  return (const BYTE *)"other";
        default:                             return (const BYTE *)"unknown";
    }
}

/* ---- RFC 4511 LDAPMessage envelope ---- */

WASM_EXPORT LONG ldap_encode_message_with_controls(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD op_tag,
    DWORD op_constructed,
    const BYTE *op_val,
    DWORD op_len,
    const BYTE *controls_val,
    DWORD controls_len
) {
    BYTE id_buf[8];
    LONG id_len;
    LONG op_tlen, op_llen;
    LONG ctrl_tlen = 0, ctrl_llen = 0;
    DWORD body_len;
    LONG seq_tlen, seq_llen;
    DWORD pos;

    if (!out) return LDAP_ERR_INVALID;
    if (msg_id > 0x7FFFFFFFu) return LDAP_ERR_BAD_MSG_ID;
    if (op_len > 0u && !op_val) return LDAP_ERR_INVALID;
    if (controls_len > 0u && !controls_val) return LDAP_ERR_INVALID;

    id_len = ldap_ber_encode_uint32(id_buf, sizeof(id_buf), msg_id);
    if (id_len < 0) return id_len;

    op_tlen = ldap_ber_tag_len(op_tag);
    if (op_tlen < 0) return op_tlen;
    op_llen = ldap_ber_length_len(op_len);
    body_len = (DWORD)id_len + (DWORD)op_tlen + (DWORD)op_llen + op_len;

    if (controls_len > 0u) {
        ctrl_tlen = ldap_ber_tag_len(LDAP_MSG_CONTROLS_TAG);
        ctrl_llen = ldap_ber_length_len(controls_len);
        body_len += (DWORD)ctrl_tlen + (DWORD)ctrl_llen + controls_len;
    }

    seq_tlen = ldap_ber_tag_len(BER_TAG_SEQUENCE);
    seq_llen = ldap_ber_length_len(body_len);
    if ((DWORD)seq_tlen + (DWORD)seq_llen + body_len > cap) {
        return LDAP_ERR_BUFFER_SMALL;
    }

    pos = 0u;
    pos += (DWORD)ldap_ber_encode_tag(out + pos, cap - pos, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SEQUENCE);
    pos += (DWORD)ldap_ber_encode_length(out + pos, cap - pos, body_len);
    ldap_copy_bytes(out + pos, id_buf, (DWORD)id_len);
    pos += (DWORD)id_len;
    pos += (DWORD)ldap_ber_encode_tlv(out + pos, cap - pos, BER_CLASS_APPLICATION, op_constructed ? BER_CONSTRUCTED : BER_PRIMITIVE, op_tag, op_val, op_len);
    if (controls_len > 0u) {
        pos += (DWORD)ldap_ber_encode_tlv(out + pos, cap - pos, BER_CLASS_CONTEXT, BER_CONSTRUCTED, LDAP_MSG_CONTROLS_TAG, controls_val, controls_len);
    }
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_encode_message(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD op_tag,
    DWORD op_constructed,
    const BYTE *op_val,
    DWORD op_len
) {
    return ldap_encode_message_with_controls(out, cap, msg_id, op_tag, op_constructed, op_val, op_len, NULL, 0u);
}

WASM_EXPORT LONG ldap_decode_message(
    const BYTE *buf,
    DWORD len,
    ldap_message_info_t *out
) {
    ldap_tlv_info_t seq, op, ctrl;
    DWORD msg_end;
    DWORD pos;
    DWORD msg_id = 0u;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_ber_decode_tlv(buf, len, 0u, &seq);
    if (rc != LDAP_OK) return rc;
    if (seq.tag_class != BER_CLASS_UNIVERSAL || seq.constructed != BER_CONSTRUCTED ||
        seq.tag_num != BER_TAG_SEQUENCE) {
        return LDAP_ERR_BAD_TYPE;
    }

    msg_end = seq.next_offset;
    pos = seq.val_offset;

    rc = ldap_ber_decode_uint32(buf, msg_end, pos, &msg_id, &pos);
    if (rc != LDAP_OK) return rc;
    if (msg_id > 0x7FFFFFFFu) return LDAP_ERR_BAD_MSG_ID;

    rc = ldap_ber_decode_tlv(buf, msg_end, pos, &op);
    if (rc != LDAP_OK) return rc;
    if (op.tag_class != BER_CLASS_APPLICATION) return LDAP_ERR_BAD_OP;

    out->message_id = msg_id;
    out->op_tag = op.tag_num;
    out->op_constructed = op.constructed;
    out->op_tlv_offset = pos;
    out->op_tlv_len = op.header_len + op.val_len;
    out->op_val_offset = op.val_offset;
    out->op_val_len = op.val_len;
    out->total_len = msg_end;

    pos = op.next_offset;
    if (pos < msg_end) {
        rc = ldap_ber_decode_tlv(buf, msg_end, pos, &ctrl);
        if (rc != LDAP_OK) return rc;
        if (ctrl.tag_class == BER_CLASS_CONTEXT &&
            ctrl.constructed == BER_CONSTRUCTED &&
            ctrl.tag_num == LDAP_MSG_CONTROLS_TAG) {
            out->has_controls = 1u;
            out->controls_offset = ctrl.val_offset;
            out->controls_len = ctrl.val_len;
        } else {
            return LDAP_ERR_BAD_TAG;
        }
    }

    return LDAP_OK;
}

/* ---- RFC 4511 UnbindRequest (Section 4.3) ---- */

WASM_EXPORT LONG ldap_encode_unbind_request(BYTE *out, DWORD cap, DWORD msg_id) {
    return ldap_encode_message(out, cap, msg_id, LDAP_OP_UNBIND_REQUEST, BER_PRIMITIVE, NULL, 0u);
}

WASM_EXPORT LONG ldap_decode_unbind_request(const BYTE *buf, DWORD len, DWORD *out_msg_id) {
    ldap_message_info_t msg;
    LONG rc;

    if (!out_msg_id) return LDAP_ERR_INVALID;
    rc = ldap_decode_message(buf, len, &msg);
    if (rc != LDAP_OK) return rc;
    if (msg.op_tag != LDAP_OP_UNBIND_REQUEST || msg.op_constructed != BER_PRIMITIVE) {
        return LDAP_ERR_BAD_OP;
    }
    if (msg.op_val_len != 0u) return LDAP_ERR_BAD_LENGTH;
    *out_msg_id = msg.message_id;
    return LDAP_OK;
}

/* ---- RFC 4511 BindRequest / BindResponse (Section 4.2) ---- */

WASM_EXPORT LONG ldap_encode_bind_request_simple(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD version,
    const BYTE *dn,
    DWORD dn_len,
    const BYTE *password,
    DWORD pw_len
) {
    BYTE ver_buf[4];
    LONG ver_len;
    DWORD op_len;
    BYTE *op_buf;
    DWORD pos = 0u;

    if (!out) return LDAP_ERR_INVALID;
    if (version < 1u || version > 127u) return LDAP_ERR_BAD_VERSION;
    if (dn_len > 0u && !dn) return LDAP_ERR_INVALID;
    if (pw_len > 0u && !password) return LDAP_ERR_INVALID;

    ver_len = ldap_ber_encode_uint32(ver_buf, sizeof(ver_buf), version);
    if (ver_len < 0) return ver_len;

    op_len = (DWORD)ver_len
           + 1u + (DWORD)ldap_ber_length_len(dn_len) + dn_len
           + 1u + (DWORD)ldap_ber_length_len(pw_len) + pw_len;

    if (op_len > LDAP_SCRATCH_SIZE) return LDAP_ERR_BUFFER_SMALL;
    op_buf = g_ldap_scratch;

    ldap_copy_bytes(op_buf + pos, ver_buf, (DWORD)ver_len);
    pos += (DWORD)ver_len;
    pos += (DWORD)ldap_ber_encode_octet_string(op_buf + pos, LDAP_SCRATCH_SIZE - pos, dn, dn_len);
    pos += (DWORD)ldap_ber_encode_tlv(op_buf + pos, LDAP_SCRATCH_SIZE - pos, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_AUTH_SIMPLE, password, pw_len);

    return ldap_encode_message(out, cap, msg_id, LDAP_OP_BIND_REQUEST, BER_CONSTRUCTED, op_buf, pos);
}

WASM_EXPORT LONG ldap_decode_bind_request(
    const BYTE *buf,
    DWORD len,
    ldap_bind_req_info_t *out
) {
    ldap_message_info_t msg;
    ldap_tlv_info_t auth;
    DWORD op_end;
    DWORD pos;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_decode_message(buf, len, &msg);
    if (rc != LDAP_OK) return rc;
    if (msg.op_tag != LDAP_OP_BIND_REQUEST || msg.op_constructed != BER_CONSTRUCTED) {
        return LDAP_ERR_BAD_OP;
    }

    op_end = msg.op_val_offset + msg.op_val_len;
    pos = msg.op_val_offset;

    rc = ldap_ber_decode_uint32(buf, op_end, pos, &out->version, &pos);
    if (rc != LDAP_OK) return rc;
    if (out->version < 1u || out->version > 127u) return LDAP_ERR_BAD_VERSION;

    rc = ldap_ber_decode_octet_string(buf, op_end, pos, &out->name_offset, &out->name_len, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_tlv(buf, op_end, pos, &auth);
    if (rc != LDAP_OK) return rc;
    if (auth.tag_class != BER_CLASS_CONTEXT) return LDAP_ERR_BAD_AUTH;

    out->message_id = msg.message_id;
    out->auth_tag = auth.tag_num;
    out->auth_offset = auth.val_offset;
    out->auth_len = auth.val_len;
    out->total_len = msg.total_len;
    return LDAP_OK;
}

INTERNAL LONG ldap_encode_result_op(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD op_tag,
    DWORD result_code,
    const BYTE *matched_dn,
    DWORD matched_len,
    const BYTE *diag_msg,
    DWORD diag_len,
    const BYTE *sasl_creds,
    DWORD sasl_len,
    DWORD has_sasl
) {
    BYTE rc_buf[8];
    LONG rc_len;
    DWORD op_len;
    BYTE *op_buf;
    DWORD pos = 0u;

    if (!out) return LDAP_ERR_INVALID;
    if (matched_len > 0u && !matched_dn) return LDAP_ERR_INVALID;
    if (diag_len > 0u && !diag_msg) return LDAP_ERR_INVALID;
    if (has_sasl && sasl_len > 0u && !sasl_creds) return LDAP_ERR_INVALID;

    rc_len = ldap_ber_encode_enumerated(rc_buf, sizeof(rc_buf), result_code);
    if (rc_len < 0) return rc_len;

    op_len = (DWORD)rc_len
           + 1u + (DWORD)ldap_ber_length_len(matched_len) + matched_len
           + 1u + (DWORD)ldap_ber_length_len(diag_len) + diag_len;
    if (has_sasl) {
        op_len += 1u + (DWORD)ldap_ber_length_len(sasl_len) + sasl_len;
    }

    if (op_len > LDAP_SCRATCH_SIZE) return LDAP_ERR_BUFFER_SMALL;
    op_buf = g_ldap_scratch;

    ldap_copy_bytes(op_buf + pos, rc_buf, (DWORD)rc_len);
    pos += (DWORD)rc_len;
    pos += (DWORD)ldap_ber_encode_octet_string(op_buf + pos, LDAP_SCRATCH_SIZE - pos, matched_dn, matched_len);
    pos += (DWORD)ldap_ber_encode_octet_string(op_buf + pos, LDAP_SCRATCH_SIZE - pos, diag_msg, diag_len);
    if (has_sasl) {
        pos += (DWORD)ldap_ber_encode_tlv(op_buf + pos, LDAP_SCRATCH_SIZE - pos, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_BIND_SERVER_SASL_TAG, sasl_creds, sasl_len);
    }

    return ldap_encode_message(out, cap, msg_id, op_tag, BER_CONSTRUCTED, op_buf, pos);
}

INTERNAL LONG ldap_decode_result_op(
    const BYTE *buf,
    DWORD len,
    DWORD expected_op,
    ldap_result_info_t *out
) {
    ldap_message_info_t msg;
    ldap_tlv_info_t opt;
    DWORD op_end;
    DWORD pos;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_decode_message(buf, len, &msg);
    if (rc != LDAP_OK) return rc;
    if (expected_op != 0xFFFFFFFFu && msg.op_tag != expected_op) {
        return LDAP_ERR_BAD_OP;
    }
    if (msg.op_constructed != BER_CONSTRUCTED) return LDAP_ERR_BAD_OP;

    op_end = msg.op_val_offset + msg.op_val_len;
    pos = msg.op_val_offset;

    rc = ldap_ber_decode_enumerated(buf, op_end, pos, &out->result_code, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_octet_string(buf, op_end, pos, &out->matched_dn_offset, &out->matched_dn_len, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_octet_string(buf, op_end, pos, &out->diag_msg_offset, &out->diag_msg_len, &pos);
    if (rc != LDAP_OK) return rc;

    while (pos < op_end) {
        rc = ldap_ber_decode_tlv(buf, op_end, pos, &opt);
        if (rc != LDAP_OK) return rc;
        if (opt.tag_class == BER_CLASS_CONTEXT && opt.tag_num == LDAP_RES_REFERRAL_TAG &&
            opt.constructed == BER_CONSTRUCTED) {
            out->has_referral = 1u;
            out->referral_offset = opt.val_offset;
            out->referral_len = opt.val_len;
        } else if (msg.op_tag == LDAP_OP_BIND_RESPONSE &&
                   opt.tag_class == BER_CLASS_CONTEXT && opt.tag_num == LDAP_BIND_SERVER_SASL_TAG &&
                   opt.constructed == BER_PRIMITIVE) {
            out->has_sasl_creds = 1u;
            out->sasl_creds_offset = opt.val_offset;
            out->sasl_creds_len = opt.val_len;
        } else {
            return LDAP_ERR_BAD_TAG;
        }
        pos = opt.next_offset;
    }

    out->message_id = msg.message_id;
    out->op_tag = msg.op_tag;
    out->total_len = msg.total_len;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_encode_bind_response(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD result_code,
    const BYTE *matched_dn,
    DWORD matched_len,
    const BYTE *diag_msg,
    DWORD diag_len,
    const BYTE *sasl_creds,
    DWORD sasl_len,
    DWORD has_sasl
) {
    return ldap_encode_result_op(
        out, cap, msg_id, LDAP_OP_BIND_RESPONSE,
        result_code, matched_dn, matched_len, diag_msg, diag_len,
        sasl_creds, sasl_len, has_sasl
    );
}

WASM_EXPORT LONG ldap_decode_bind_response(
    const BYTE *buf,
    DWORD len,
    ldap_result_info_t *out
) {
    return ldap_decode_result_op(buf, len, LDAP_OP_BIND_RESPONSE, out);
}

/* ---- RFC 4511 Search Filter encoders & decoders (Section 4.5.1) ---- */

WASM_EXPORT LONG ldap_encode_filter_present(
    BYTE *out,
    DWORD cap,
    const BYTE *attr,
    DWORD attr_len
) {
    if (!out || (attr_len > 0u && !attr)) return LDAP_ERR_INVALID;
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_FILTER_PRESENT, attr, attr_len);
}

WASM_EXPORT LONG ldap_encode_filter_ava(
    BYTE *out,
    DWORD cap,
    DWORD filter_tag,
    const BYTE *attr,
    DWORD attr_len,
    const BYTE *val,
    DWORD val_len
) {
    DWORD inner_len;
    DWORD pos = 0u;
    LONG tlen, llen;

    if (!out) return LDAP_ERR_INVALID;
    if (filter_tag != LDAP_FILTER_EQ &&
        filter_tag != LDAP_FILTER_GE &&
        filter_tag != LDAP_FILTER_LE &&
        filter_tag != LDAP_FILTER_APPROX) {
        return LDAP_ERR_BAD_FILTER;
    }
    if ((attr_len > 0u && !attr) || (val_len > 0u && !val)) return LDAP_ERR_INVALID;

    inner_len = 1u + (DWORD)ldap_ber_length_len(attr_len) + attr_len
              + 1u + (DWORD)ldap_ber_length_len(val_len) + val_len;

    tlen = ldap_ber_encode_tag(out, cap, BER_CLASS_CONTEXT, BER_CONSTRUCTED, filter_tag);
    if (tlen < 0) return tlen;
    llen = ldap_ber_encode_length(out + (DWORD)tlen, cap - (DWORD)tlen, inner_len);
    if (llen < 0) return llen;
    pos = (DWORD)tlen + (DWORD)llen;
    if (inner_len > cap - pos) return LDAP_ERR_BUFFER_SMALL;

    pos += (DWORD)ldap_ber_encode_octet_string(out + pos, cap - pos, attr, attr_len);
    pos += (DWORD)ldap_ber_encode_octet_string(out + pos, cap - pos, val, val_len);
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_encode_filter_not(
    BYTE *out,
    DWORD cap,
    const BYTE *inner_filter,
    DWORD inner_len
) {
    if (!out || !inner_filter || inner_len == 0u) return LDAP_ERR_INVALID;
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_CONTEXT, BER_CONSTRUCTED, LDAP_FILTER_NOT, inner_filter, inner_len);
}

WASM_EXPORT LONG ldap_encode_filter_compound(
    BYTE *out,
    DWORD cap,
    DWORD filter_tag,
    const BYTE *children_ber,
    DWORD children_len
) {
    if (!out) return LDAP_ERR_INVALID;
    if (filter_tag != LDAP_FILTER_AND && filter_tag != LDAP_FILTER_OR) {
        return LDAP_ERR_BAD_FILTER;
    }
    if (children_len > 0u && !children_ber) return LDAP_ERR_INVALID;
    return ldap_ber_encode_tlv(out, cap, BER_CLASS_CONTEXT, BER_CONSTRUCTED, filter_tag, children_ber, children_len);
}

WASM_EXPORT LONG ldap_encode_filter_substrings(
    BYTE *out,
    DWORD cap,
    const BYTE *attr,
    DWORD attr_len,
    const BYTE *initial,
    DWORD initial_len,
    const BYTE *any_val,
    DWORD any_len,
    const BYTE *final_val,
    DWORD final_len
) {
    DWORD seq_body_len = 0u;
    DWORD outer_len;
    LONG tlen, llen;
    DWORD pos = 0u;

    if (!out || (attr_len > 0u && !attr)) return LDAP_ERR_INVALID;
    if (initial_len > 0u && !initial) return LDAP_ERR_INVALID;
    if (any_len > 0u && !any_val) return LDAP_ERR_INVALID;
    if (final_len > 0u && !final_val) return LDAP_ERR_INVALID;
    if (initial_len == 0u && any_len == 0u && final_len == 0u) return LDAP_ERR_BAD_FILTER;

    if (initial_len > 0u) {
        seq_body_len += 1u + (DWORD)ldap_ber_length_len(initial_len) + initial_len;
    }
    if (any_len > 0u) {
        seq_body_len += 1u + (DWORD)ldap_ber_length_len(any_len) + any_len;
    }
    if (final_len > 0u) {
        seq_body_len += 1u + (DWORD)ldap_ber_length_len(final_len) + final_len;
    }

    outer_len = 1u + (DWORD)ldap_ber_length_len(attr_len) + attr_len
              + 1u + (DWORD)ldap_ber_length_len(seq_body_len) + seq_body_len;

    tlen = ldap_ber_encode_tag(out, cap, BER_CLASS_CONTEXT, BER_CONSTRUCTED, LDAP_FILTER_SUBSTRINGS);
    if (tlen < 0) return tlen;
    llen = ldap_ber_encode_length(out + (DWORD)tlen, cap - (DWORD)tlen, outer_len);
    if (llen < 0) return llen;
    pos = (DWORD)tlen + (DWORD)llen;
    if (outer_len > cap - pos) return LDAP_ERR_BUFFER_SMALL;

    pos += (DWORD)ldap_ber_encode_octet_string(out + pos, cap - pos, attr, attr_len);
    pos += (DWORD)ldap_ber_encode_tag(out + pos, cap - pos, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SEQUENCE);
    pos += (DWORD)ldap_ber_encode_length(out + pos, cap - pos, seq_body_len);
    if (initial_len > 0u) {
        pos += (DWORD)ldap_ber_encode_tlv(out + pos, cap - pos, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_SUBSTR_INITIAL, initial, initial_len);
    }
    if (any_len > 0u) {
        pos += (DWORD)ldap_ber_encode_tlv(out + pos, cap - pos, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_SUBSTR_ANY, any_val, any_len);
    }
    if (final_len > 0u) {
        pos += (DWORD)ldap_ber_encode_tlv(out + pos, cap - pos, BER_CLASS_CONTEXT, BER_PRIMITIVE, LDAP_SUBSTR_FINAL, final_val, final_len);
    }
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_decode_filter_node(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    ldap_filter_node_info_t *out
) {
    ldap_tlv_info_t tlv;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_ber_decode_tlv(buf, len, offset, &tlv);
    if (rc != LDAP_OK) return rc;
    if (tlv.tag_class != BER_CLASS_CONTEXT) return LDAP_ERR_BAD_FILTER;

    out->filter_tag = tlv.tag_num;
    out->constructed = tlv.constructed;
    out->val_offset = tlv.val_offset;
    out->val_len = tlv.val_len;
    out->next_offset = tlv.next_offset;

    switch (tlv.tag_num) {
        case LDAP_FILTER_AND:
        case LDAP_FILTER_OR:
        case LDAP_FILTER_NOT:
            if (tlv.constructed != BER_CONSTRUCTED) return LDAP_ERR_BAD_FILTER;
            break;
        case LDAP_FILTER_PRESENT:
            if (tlv.constructed != BER_PRIMITIVE) return LDAP_ERR_BAD_FILTER;
            out->attr_offset = tlv.val_offset;
            out->attr_len = tlv.val_len;
            break;
        case LDAP_FILTER_EQ:
        case LDAP_FILTER_GE:
        case LDAP_FILTER_LE:
        case LDAP_FILTER_APPROX: {
            DWORD pos = tlv.val_offset;
            DWORD end = tlv.val_offset + tlv.val_len;
            if (tlv.constructed != BER_CONSTRUCTED) return LDAP_ERR_BAD_FILTER;
            rc = ldap_ber_decode_octet_string(buf, end, pos, &out->attr_offset, &out->attr_len, &pos);
            if (rc != LDAP_OK) return rc;
            rc = ldap_ber_decode_octet_string(buf, end, pos, &out->assertion_offset, &out->assertion_len, &pos);
            if (rc != LDAP_OK) return rc;
            if (pos != end) return LDAP_ERR_BAD_FILTER;
            break;
        }
        case LDAP_FILTER_SUBSTRINGS: {
            DWORD pos = tlv.val_offset;
            DWORD end = tlv.val_offset + tlv.val_len;
            ldap_tlv_info_t sub_seq;
            if (tlv.constructed != BER_CONSTRUCTED) return LDAP_ERR_BAD_FILTER;
            rc = ldap_ber_decode_octet_string(buf, end, pos, &out->attr_offset, &out->attr_len, &pos);
            if (rc != LDAP_OK) return rc;
            rc = ldap_ber_decode_tlv(buf, end, pos, &sub_seq);
            if (rc != LDAP_OK) return rc;
            if (sub_seq.tag_class != BER_CLASS_UNIVERSAL ||
                sub_seq.constructed != BER_CONSTRUCTED ||
                sub_seq.tag_num != BER_TAG_SEQUENCE) {
                return LDAP_ERR_BAD_FILTER;
            }
            out->assertion_offset = sub_seq.val_offset;
            out->assertion_len = sub_seq.val_len;
            if (sub_seq.next_offset != end) return LDAP_ERR_BAD_FILTER;
            break;
        }
        case LDAP_FILTER_EXT_MATCH:
            if (tlv.constructed != BER_CONSTRUCTED) return LDAP_ERR_BAD_FILTER;
            break;
        default:
            return LDAP_ERR_BAD_FILTER;
    }

    return LDAP_OK;
}

WASM_EXPORT LONG ldap_validate_filter(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD max_depth,
    DWORD *out_next,
    DWORD *out_node_count
) {
    DWORD sp = 0u;
    DWORD nodes = 0u;
    ldap_tlv_info_t first;
    LONG rc;

    if (!buf) return LDAP_ERR_INVALID;
    if (max_depth == 0u || max_depth > LDAP_MAX_FILTER_DEPTH) {
        max_depth = LDAP_MAX_FILTER_DEPTH;
    }

    rc = ldap_ber_decode_tlv(buf, len, offset, &first);
    if (rc != LDAP_OK) return rc;
    if (out_next) *out_next = first.next_offset;

    g_filter_stack[sp].offset = offset;
    g_filter_stack[sp].end = first.next_offset;
    g_filter_stack[sp].depth = 1u;
    sp++;

    while (sp > 0u) {
        ldap_filter_frame_t frame = g_filter_stack[--sp];
        DWORD pos = frame.offset;

        while (pos < frame.end) {
            ldap_filter_node_info_t node;
            if (nodes >= LDAP_MAX_FILTER_NODES) return LDAP_ERR_OVERFLOW;
            rc = ldap_decode_filter_node(buf, frame.end, pos, &node);
            if (rc != LDAP_OK) return rc;
            nodes++;

            if (node.filter_tag == LDAP_FILTER_AND || node.filter_tag == LDAP_FILTER_OR) {
                if (frame.depth + 1u > max_depth) return LDAP_ERR_DEPTH_LIMIT;
                if (node.val_len == 0u) return LDAP_ERR_BAD_FILTER;
                g_filter_stack[sp].offset = node.val_offset;
                g_filter_stack[sp].end = node.val_offset + node.val_len;
                g_filter_stack[sp].depth = frame.depth + 1u;
                sp++;
            } else if (node.filter_tag == LDAP_FILTER_NOT) {
                ldap_tlv_info_t inner;
                if (frame.depth + 1u > max_depth) return LDAP_ERR_DEPTH_LIMIT;
                rc = ldap_ber_decode_tlv(buf, node.val_offset + node.val_len, node.val_offset, &inner);
                if (rc != LDAP_OK) return rc;
                if (inner.next_offset != node.val_offset + node.val_len) return LDAP_ERR_BAD_FILTER;
                g_filter_stack[sp].offset = node.val_offset;
                g_filter_stack[sp].end = node.val_offset + node.val_len;
                g_filter_stack[sp].depth = frame.depth + 1u;
                sp++;
            } else if (node.filter_tag == LDAP_FILTER_SUBSTRINGS) {
                DWORD spos = node.assertion_offset;
                DWORD send = node.assertion_offset + node.assertion_len;
                DWORD scount = 0u;
                while (spos < send) {
                    ldap_tlv_info_t part;
                    rc = ldap_ber_decode_tlv(buf, send, spos, &part);
                    if (rc != LDAP_OK) return rc;
                    if (part.tag_class != BER_CLASS_CONTEXT || part.constructed != BER_PRIMITIVE) {
                        return LDAP_ERR_BAD_FILTER;
                    }
                    if (part.tag_num > LDAP_SUBSTR_FINAL) return LDAP_ERR_BAD_FILTER;
                    scount++;
                    spos = part.next_offset;
                }
                if (scount == 0u) return LDAP_ERR_BAD_FILTER;
            }
            pos = node.next_offset;
        }
    }

    if (out_node_count) *out_node_count = nodes;
    return LDAP_OK;
}

/* ---- RFC 4511 SearchRequest / SearchResultEntry / SearchResultDone ---- */

WASM_EXPORT LONG ldap_encode_attr_list_csv(
    BYTE *out,
    DWORD cap,
    const BYTE *csv,
    DWORD csv_len
) {
    DWORD i = 0u;
    DWORD pos = 0u;

    if (!out) return LDAP_ERR_INVALID;
    if (csv_len == 0u) return 0;
    if (!csv) return LDAP_ERR_INVALID;

    while (i < csv_len) {
        DWORD start, end;
        LONG n;
        while (i < csv_len && (csv[i] == (BYTE)',' || ldap_is_ws(csv[i]))) i++;
        if (i >= csv_len) break;
        start = i;
        while (i < csv_len && csv[i] != (BYTE)',') i++;
        end = i;
        while (end > start && ldap_is_ws(csv[end - 1u])) end--;
        if (end > start) {
            n = ldap_ber_encode_octet_string(out + pos, cap - pos, csv + start, end - start);
            if (n < 0) return n;
            pos += (DWORD)n;
        }
    }
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_encode_search_request(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    const BYTE *base_dn,
    DWORD base_len,
    DWORD scope,
    DWORD deref_aliases,
    DWORD size_limit,
    DWORD time_limit,
    DWORD types_only,
    const BYTE *filter_ber,
    DWORD filter_len,
    const BYTE *attrs_body,
    DWORD attrs_body_len
) {
    BYTE *op_buf = g_ldap_scratch;
    DWORD pos = 0u;
    LONG n;

    if (!out || !filter_ber || filter_len == 0u) return LDAP_ERR_INVALID;
    if (base_len > 0u && !base_dn) return LDAP_ERR_INVALID;
    if (attrs_body_len > 0u && !attrs_body) return LDAP_ERR_INVALID;
    if (scope > LDAP_SCOPE_SUB) return LDAP_ERR_BAD_SCOPE;
    if (deref_aliases > LDAP_DEREF_ALWAYS) return LDAP_ERR_BAD_DEREF;

    n = ldap_ber_encode_octet_string(op_buf + pos, LDAP_SCRATCH_SIZE - pos, base_dn, base_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_enumerated(op_buf + pos, LDAP_SCRATCH_SIZE - pos, scope);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_enumerated(op_buf + pos, LDAP_SCRATCH_SIZE - pos, deref_aliases);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_uint32(op_buf + pos, LDAP_SCRATCH_SIZE - pos, size_limit);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_uint32(op_buf + pos, LDAP_SCRATCH_SIZE - pos, time_limit);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_bool(op_buf + pos, LDAP_SCRATCH_SIZE - pos, types_only);
    if (n < 0) return n;
    pos += (DWORD)n;

    if (filter_len > LDAP_SCRATCH_SIZE - pos) return LDAP_ERR_BUFFER_SMALL;
    ldap_copy_bytes(op_buf + pos, filter_ber, filter_len);
    pos += filter_len;

    n = ldap_ber_encode_sequence(op_buf + pos, LDAP_SCRATCH_SIZE - pos, attrs_body, attrs_body_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    return ldap_encode_message(out, cap, msg_id, LDAP_OP_SEARCH_REQUEST, BER_CONSTRUCTED, op_buf, pos);
}

WASM_EXPORT LONG ldap_decode_search_request(
    const BYTE *buf,
    DWORD len,
    ldap_search_req_info_t *out
) {
    ldap_message_info_t msg;
    ldap_tlv_info_t filt, attrs;
    DWORD op_end;
    DWORD pos;
    DWORD apos;
    DWORD aend;
    DWORD acount = 0u;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_decode_message(buf, len, &msg);
    if (rc != LDAP_OK) return rc;
    if (msg.op_tag != LDAP_OP_SEARCH_REQUEST || msg.op_constructed != BER_CONSTRUCTED) {
        return LDAP_ERR_BAD_OP;
    }

    op_end = msg.op_val_offset + msg.op_val_len;
    pos = msg.op_val_offset;

    rc = ldap_ber_decode_octet_string(buf, op_end, pos, &out->base_dn_offset, &out->base_dn_len, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_enumerated(buf, op_end, pos, &out->scope, &pos);
    if (rc != LDAP_OK) return rc;
    if (out->scope > LDAP_SCOPE_SUB) return LDAP_ERR_BAD_SCOPE;

    rc = ldap_ber_decode_enumerated(buf, op_end, pos, &out->deref_aliases, &pos);
    if (rc != LDAP_OK) return rc;
    if (out->deref_aliases > LDAP_DEREF_ALWAYS) return LDAP_ERR_BAD_DEREF;

    rc = ldap_ber_decode_uint32(buf, op_end, pos, &out->size_limit, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_uint32(buf, op_end, pos, &out->time_limit, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_bool(buf, op_end, pos, &out->types_only, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_tlv(buf, op_end, pos, &filt);
    if (rc != LDAP_OK) return rc;
    if (filt.tag_class != BER_CLASS_CONTEXT) return LDAP_ERR_BAD_FILTER;
    out->filter_offset = pos;
    out->filter_len = filt.header_len + filt.val_len;
    pos = filt.next_offset;

    rc = ldap_ber_decode_tlv(buf, op_end, pos, &attrs);
    if (rc != LDAP_OK) return rc;
    if (attrs.tag_class != BER_CLASS_UNIVERSAL || attrs.constructed != BER_CONSTRUCTED ||
        attrs.tag_num != BER_TAG_SEQUENCE) {
        return LDAP_ERR_BAD_TYPE;
    }

    apos = attrs.val_offset;
    aend = attrs.val_offset + attrs.val_len;
    while (apos < aend) {
        DWORD dummy_off, dummy_len;
        rc = ldap_ber_decode_octet_string(buf, aend, apos, &dummy_off, &dummy_len, &apos);
        if (rc != LDAP_OK) return rc;
        acount++;
    }

    out->message_id = msg.message_id;
    out->attrs_offset = attrs.val_offset;
    out->attrs_len = attrs.val_len;
    out->attr_count = acount;
    out->total_len = msg.total_len;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_encode_partial_attr(
    BYTE *out,
    DWORD cap,
    const BYTE *type,
    DWORD type_len,
    const BYTE *val,
    DWORD val_len
) {
    DWORD val_tlv_len;
    DWORD set_tlv_len;
    DWORD inner_len;
    LONG tlen, llen;
    DWORD pos = 0u;

    if (!out || (type_len > 0u && !type) || (val_len > 0u && !val)) return LDAP_ERR_INVALID;

    val_tlv_len = 1u + (DWORD)ldap_ber_length_len(val_len) + val_len;
    set_tlv_len = 1u + (DWORD)ldap_ber_length_len(val_tlv_len) + val_tlv_len;
    inner_len = 1u + (DWORD)ldap_ber_length_len(type_len) + type_len + set_tlv_len;

    tlen = ldap_ber_encode_tag(out, cap, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SEQUENCE);
    if (tlen < 0) return tlen;
    llen = ldap_ber_encode_length(out + (DWORD)tlen, cap - (DWORD)tlen, inner_len);
    if (llen < 0) return llen;
    pos = (DWORD)tlen + (DWORD)llen;
    if (inner_len > cap - pos) return LDAP_ERR_BUFFER_SMALL;

    pos += (DWORD)ldap_ber_encode_octet_string(out + pos, cap - pos, type, type_len);
    pos += (DWORD)ldap_ber_encode_tag(out + pos, cap - pos, BER_CLASS_UNIVERSAL, BER_CONSTRUCTED, BER_TAG_SET);
    pos += (DWORD)ldap_ber_encode_length(out + pos, cap - pos, val_tlv_len);
    pos += (DWORD)ldap_ber_encode_octet_string(out + pos, cap - pos, val, val_len);
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_encode_search_entry(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    const BYTE *object_name,
    DWORD obj_len,
    const BYTE *attrs_body,
    DWORD attrs_body_len
) {
    BYTE *op_buf = g_ldap_scratch;
    DWORD pos = 0u;
    LONG n;

    if (!out) return LDAP_ERR_INVALID;
    if (obj_len > 0u && !object_name) return LDAP_ERR_INVALID;
    if (attrs_body_len > 0u && !attrs_body) return LDAP_ERR_INVALID;

    n = ldap_ber_encode_octet_string(op_buf + pos, LDAP_SCRATCH_SIZE - pos, object_name, obj_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = ldap_ber_encode_sequence(op_buf + pos, LDAP_SCRATCH_SIZE - pos, attrs_body, attrs_body_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    return ldap_encode_message(out, cap, msg_id, LDAP_OP_SEARCH_RESULT_ENTRY, BER_CONSTRUCTED, op_buf, pos);
}

WASM_EXPORT LONG ldap_decode_search_entry(
    const BYTE *buf,
    DWORD len,
    ldap_search_entry_info_t *out
) {
    ldap_message_info_t msg;
    ldap_tlv_info_t attrs, item;
    DWORD op_end;
    DWORD pos, aend;
    DWORD count = 0u;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_decode_message(buf, len, &msg);
    if (rc != LDAP_OK) return rc;
    if (msg.op_tag != LDAP_OP_SEARCH_RESULT_ENTRY || msg.op_constructed != BER_CONSTRUCTED) {
        return LDAP_ERR_BAD_OP;
    }

    op_end = msg.op_val_offset + msg.op_val_len;
    pos = msg.op_val_offset;

    rc = ldap_ber_decode_octet_string(buf, op_end, pos, &out->object_name_offset, &out->object_name_len, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_tlv(buf, op_end, pos, &attrs);
    if (rc != LDAP_OK) return rc;
    if (attrs.tag_class != BER_CLASS_UNIVERSAL || attrs.constructed != BER_CONSTRUCTED ||
        attrs.tag_num != BER_TAG_SEQUENCE) {
        return LDAP_ERR_BAD_TYPE;
    }

    pos = attrs.val_offset;
    aend = attrs.val_offset + attrs.val_len;
    while (pos < aend) {
        rc = ldap_ber_decode_tlv(buf, aend, pos, &item);
        if (rc != LDAP_OK) return rc;
        if (item.tag_class != BER_CLASS_UNIVERSAL || item.constructed != BER_CONSTRUCTED ||
            item.tag_num != BER_TAG_SEQUENCE) {
            return LDAP_ERR_BAD_TYPE;
        }
        count++;
        pos = item.next_offset;
    }

    out->message_id = msg.message_id;
    out->attrs_offset = attrs.val_offset;
    out->attrs_len = attrs.val_len;
    out->attr_count = count;
    out->total_len = msg.total_len;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_search_entry_next_attr(
    const BYTE *buf,
    DWORD len,
    DWORD cursor,
    DWORD attrs_end,
    ldap_partial_attr_info_t *out
) {
    ldap_tlv_info_t seq, vals, vitem;
    DWORD pos, vend;
    DWORD vcount = 0u;
    LONG rc;

    if (!buf || !out) return LDAP_ERR_INVALID;
    if (attrs_end > len) return LDAP_ERR_TRUNCATED;
    if (cursor >= attrs_end) return LDAP_ERR_NOT_FOUND;

    ldap_zero_bytes((BYTE *)out, (DWORD)sizeof(*out));

    rc = ldap_ber_decode_tlv(buf, attrs_end, cursor, &seq);
    if (rc != LDAP_OK) return rc;
    if (seq.tag_class != BER_CLASS_UNIVERSAL || seq.constructed != BER_CONSTRUCTED ||
        seq.tag_num != BER_TAG_SEQUENCE) {
        return LDAP_ERR_BAD_TYPE;
    }

    pos = seq.val_offset;
    rc = ldap_ber_decode_octet_string(buf, seq.next_offset, pos, &out->type_offset, &out->type_len, &pos);
    if (rc != LDAP_OK) return rc;

    rc = ldap_ber_decode_tlv(buf, seq.next_offset, pos, &vals);
    if (rc != LDAP_OK) return rc;
    if (vals.tag_class != BER_CLASS_UNIVERSAL || vals.constructed != BER_CONSTRUCTED ||
        vals.tag_num != BER_TAG_SET) {
        return LDAP_ERR_BAD_TYPE;
    }

    pos = vals.val_offset;
    vend = vals.val_offset + vals.val_len;
    while (pos < vend) {
        rc = ldap_ber_decode_tlv(buf, vend, pos, &vitem);
        if (rc != LDAP_OK) return rc;
        if (vitem.tag_class != BER_CLASS_UNIVERSAL || vitem.constructed != BER_PRIMITIVE ||
            vitem.tag_num != BER_TAG_OCTET_STRING) {
            return LDAP_ERR_BAD_TYPE;
        }
        vcount++;
        pos = vitem.next_offset;
    }

    out->vals_offset = vals.val_offset;
    out->vals_len = vals.val_len;
    out->val_count = vcount;
    out->next_offset = seq.next_offset;
    return LDAP_OK;
}

WASM_EXPORT LONG ldap_encode_search_done(
    BYTE *out,
    DWORD cap,
    DWORD msg_id,
    DWORD result_code,
    const BYTE *matched_dn,
    DWORD matched_len,
    const BYTE *diag_msg,
    DWORD diag_len
) {
    return ldap_encode_result_op(
        out, cap, msg_id, LDAP_OP_SEARCH_RESULT_DONE,
        result_code, matched_dn, matched_len, diag_msg, diag_len,
        NULL, 0u, 0u
    );
}

WASM_EXPORT LONG ldap_decode_search_done(
    const BYTE *buf,
    DWORD len,
    ldap_result_info_t *out
) {
    return ldap_decode_result_op(buf, len, LDAP_OP_SEARCH_RESULT_DONE, out);
}

/* ---- RFC 4514 Distinguished Name attribute parser ---- */

INTERNAL DWORD ldap_is_dn_special(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'"' || c == (BYTE)'#' ||
            c == (BYTE)'+' || c == (BYTE)',' || c == (BYTE)';' ||
            c == (BYTE)'<' || c == (BYTE)'=' || c == (BYTE)'>' ||
            c == (BYTE)'\\') ? 1u : 0u;
}

WASM_EXPORT LONG ldap_dn_parse(
    const BYTE *dn,
    DWORD dn_len,
    ldap_dn_attr_t *out_attrs,
    DWORD max_attrs
) {
    DWORD pos = 0u;
    DWORD count = 0u;
    DWORD rdn_idx = 0u;
    DWORD is_multi = 0u;
    DWORD expect_more = 0u;

    if (!dn && dn_len > 0u) return LDAP_ERR_INVALID;
    if (dn_len == 0u) return 0; /* Empty DN (root DSE) is valid per RFC 4514 */

    while (pos < dn_len) {
        DWORD type_start, type_end;
        DWORD val_start, val_end;
        DWORD is_hex = 0u;

        while (pos < dn_len && ldap_is_ws(dn[pos])) pos++;
        if (pos >= dn_len) {
            if (expect_more) return LDAP_ERR_BAD_DN;
            break;
        }

        /* AttributeType: descriptor (ALPHA *(ALPHA/DIGIT/"-")) or dotted numeric OID */
        type_start = pos;
        if (ldap_is_alpha(dn[pos])) {
            pos++;
            while (pos < dn_len && (ldap_is_alpha(dn[pos]) || ldap_is_digit(dn[pos]) || dn[pos] == (BYTE)'-')) {
                pos++;
            }
        } else if (ldap_is_digit(dn[pos])) {
            DWORD seg_digits = 0u;
            while (pos < dn_len) {
                if (ldap_is_digit(dn[pos])) {
                    seg_digits++;
                    pos++;
                } else if (dn[pos] == (BYTE)'.') {
                    if (seg_digits == 0u) return LDAP_ERR_BAD_DN;
                    seg_digits = 0u;
                    pos++;
                } else {
                    break;
                }
            }
            if (seg_digits == 0u) return LDAP_ERR_BAD_DN;
        } else {
            return LDAP_ERR_BAD_DN;
        }
        type_end = pos;

        while (pos < dn_len && ldap_is_ws(dn[pos])) pos++;
        if (pos >= dn_len || dn[pos] != (BYTE)'=') return LDAP_ERR_BAD_DN;
        pos++;
        while (pos < dn_len && ldap_is_ws(dn[pos])) pos++;

        /* AttributeValue: #hexstring or escaped string */
        val_start = pos;
        if (pos < dn_len && dn[pos] == (BYTE)'#') {
            DWORD hcount = 0u;
            is_hex = 1u;
            pos++;
            val_start = pos;
            while (pos < dn_len && ldap_is_hex(dn[pos])) {
                hcount++;
                pos++;
            }
            if (hcount == 0u || (hcount & 1u) != 0u) return LDAP_ERR_BAD_HEX;
            val_end = pos;
            while (pos < dn_len && ldap_is_ws(dn[pos])) pos++;
            if (pos < dn_len && dn[pos] != (BYTE)',' && dn[pos] != (BYTE)'+') {
                return LDAP_ERR_BAD_DN;
            }
        } else {
            DWORD last_non_ws = pos;
            while (pos < dn_len) {
                BYTE c = dn[pos];
                if (c == (BYTE)'\\') {
                    if (pos + 1u >= dn_len) return LDAP_ERR_BAD_ESCAPE;
                    if (ldap_is_dn_special(dn[pos + 1u])) {
                        pos += 2u;
                        last_non_ws = pos;
                    } else if (pos + 2u < dn_len &&
                               ldap_is_hex(dn[pos + 1u]) &&
                               ldap_is_hex(dn[pos + 2u])) {
                        pos += 3u;
                        last_non_ws = pos;
                    } else {
                        return LDAP_ERR_BAD_ESCAPE;
                    }
                } else if (c == (BYTE)',' || c == (BYTE)'+') {
                    break;
                } else if (c == (BYTE)'"' || c == (BYTE)';' || c == (BYTE)'<' ||
                           c == (BYTE)'>' || c == (BYTE)'=' || c == 0u) {
                    return LDAP_ERR_BAD_DN;
                } else {
                    pos++;
                    if (!ldap_is_ws(c)) {
                        last_non_ws = pos;
                    }
                }
            }
            val_end = last_non_ws;
        }

        if (out_attrs && count < max_attrs) {
            out_attrs[count].rdn_index = rdn_idx;
            out_attrs[count].is_multivalued = is_multi;
            out_attrs[count].is_hex = is_hex;
            out_attrs[count].type_offset = type_start;
            out_attrs[count].type_len = type_end - type_start;
            out_attrs[count].val_offset = val_start;
            out_attrs[count].val_len = val_end - val_start;
        }
        count++;
        if (count >= LDAP_MAX_DN_ATTRS && pos < dn_len) return LDAP_ERR_OVERFLOW;

        if (pos < dn_len) {
            if (dn[pos] == (BYTE)',') {
                pos++;
                rdn_idx++;
                is_multi = 0u;
                expect_more = 1u;
            } else if (dn[pos] == (BYTE)'+') {
                pos++;
                is_multi = 1u;
                expect_more = 1u;
            } else {
                return LDAP_ERR_BAD_DN;
            }
        } else {
            expect_more = 0u;
        }
    }

    if (expect_more) return LDAP_ERR_BAD_DN;
    return (LONG)count;
}

WASM_EXPORT LONG ldap_dn_unescape_value(
    const BYTE *dn,
    DWORD val_off,
    DWORD val_len,
    DWORD is_hex,
    BYTE *out,
    DWORD cap
) {
    DWORD i = 0u;
    DWORD pos = 0u;

    if (!dn || !out) return LDAP_ERR_INVALID;

    if (is_hex) {
        if ((val_len & 1u) != 0u) return LDAP_ERR_BAD_HEX;
        for (i = 0u; i < val_len; i += 2u) {
            BYTE hi = ldap_hex_val(dn[val_off + i]);
            BYTE lo = ldap_hex_val(dn[val_off + i + 1u]);
            if (hi == 0xFFu || lo == 0xFFu) return LDAP_ERR_BAD_HEX;
            if (pos >= cap) return LDAP_ERR_BUFFER_SMALL;
            out[pos++] = (BYTE)((hi << 4u) | lo);
        }
        return (LONG)pos;
    }

    while (i < val_len) {
        BYTE c = dn[val_off + i];
        if (c == (BYTE)'\\') {
            if (i + 1u >= val_len) return LDAP_ERR_BAD_ESCAPE;
            if (ldap_is_dn_special(dn[val_off + i + 1u])) {
                if (pos >= cap) return LDAP_ERR_BUFFER_SMALL;
                out[pos++] = dn[val_off + i + 1u];
                i += 2u;
            } else if (i + 2u < val_len &&
                       ldap_is_hex(dn[val_off + i + 1u]) &&
                       ldap_is_hex(dn[val_off + i + 2u])) {
                BYTE hi = ldap_hex_val(dn[val_off + i + 1u]);
                BYTE lo = ldap_hex_val(dn[val_off + i + 2u]);
                if (pos >= cap) return LDAP_ERR_BUFFER_SMALL;
                out[pos++] = (BYTE)((hi << 4u) | lo);
                i += 3u;
            } else {
                return LDAP_ERR_BAD_ESCAPE;
            }
        } else {
            if (pos >= cap) return LDAP_ERR_BUFFER_SMALL;
            out[pos++] = c;
            i++;
        }
    }
    return (LONG)pos;
}

WASM_EXPORT LONG ldap_dn_find_attr(
    const BYTE *dn,
    DWORD dn_len,
    const BYTE *attr_name,
    DWORD attr_name_len,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    static ldap_dn_attr_t tmp_attrs[LDAP_MAX_DN_ATTRS];
    LONG count;
    DWORD i;

    if (!dn || !attr_name || attr_name_len == 0u || !out_val_off || !out_val_len) {
        return LDAP_ERR_INVALID;
    }

    count = ldap_dn_parse(dn, dn_len, tmp_attrs, LDAP_MAX_DN_ATTRS);
    if (count < 0) return count;

    for (i = 0u; i < (DWORD)count; i++) {
        if (ldap_eq_ascii_ci(dn + tmp_attrs[i].type_offset, tmp_attrs[i].type_len,
                             attr_name, attr_name_len)) {
            *out_val_off = tmp_attrs[i].val_offset;
            *out_val_len = tmp_attrs[i].val_len;
            return (LONG)i;
        }
    }
    return LDAP_ERR_NOT_FOUND;
}

WASM_EXPORT LONG ldap_dn_count_rdns(const BYTE *dn, DWORD dn_len) {
    static ldap_dn_attr_t tmp_attrs[LDAP_MAX_DN_ATTRS];
    LONG count;
    if (!dn && dn_len > 0u) return LDAP_ERR_INVALID;
    if (dn_len == 0u) return 0;
    count = ldap_dn_parse(dn, dn_len, tmp_attrs, LDAP_MAX_DN_ATTRS);
    if (count <= 0) return count;
    return (LONG)(tmp_attrs[count - 1].rdn_index + 1u);
}

/* ---- Utility: copy NUL-terminated static string length ---- */

WASM_EXPORT DWORD ldap_cstr_len(const BYTE *s, DWORD max_len) {
    return ldap_str_len_max(s, max_len);
}
