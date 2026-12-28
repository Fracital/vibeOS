/*
 * Modern Windows msasn1.dll core (ASN.1 BER/DER TLV encode/decode,
 * indefinite-length handling, OID/INTEGER/BIT STRING/OCTET STRING/BOOLEAN/
 * NULL/SEQUENCE/SET codecs, string validators, strict DER validation, and
 * recursive BER/DER tree validator) ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - ITU-T X.690 (02/2021) / ISO/IEC 8825-1:
 *       * Basic Encoding Rules (BER) and Distinguished Encoding Rules (DER).
 *       * Tag identifier octets (short form <= 30, long form base-128).
 *       * Length octets (short <= 127, definite long, indefinite 0x80..0x0000).
 *       * Minimal encoding rules for DER tags, lengths, INTEGER, ENUMERATED,
 *         BOOLEAN (0x00/0xFF), NULL (length 0), BIT STRING (unused bits 0..7,
 *         zeroed padding bits, primitive only), OCTET STRING (primitive only),
 *         OBJECT IDENTIFIER (base-128 subidentifiers, first octet 40*a + b).
 *       * Restricted character string validation (UTF8String RFC 3629,
 *         IA5String, PrintableString, NumericString, VisibleString, BMPString,
 *         UTCTime, GeneralizedTime).
 *   - Windows SDK msasn1.h:
 *       * Error codes (ASN1_SUCCESS, ASN1_ERR_*, ASN1_WRN_NOEOD).
 *       * Encoding rules (ASN1_BER_RULE_BER, ASN1_BER_RULE_CER, ASN1_BER_RULE_DER).
 *       * Encoder/decoder lifecycle and BER/DER helper conventions.
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

/* ---- Windows SDK msasn1.h error codes ---- */

#define ASN1_SUCCESS            0
#define ASN1_WRN_NOEOD          1001
#define ASN1_ERR_INTERNAL       (-1001)
#define ASN1_ERR_EOD            (-1002)
#define ASN1_ERR_CORRUPT        (-1003)
#define ASN1_ERR_LARGE          (-1004)
#define ASN1_ERR_MEMORY         (-1005)
#define ASN1_ERR_BADARGS        (-1006)
#define ASN1_ERR_BADREAL        (-1007)
#define ASN1_ERR_BADTAG         (-1008)
#define ASN1_ERR_CHOICE         (-1009)
#define ASN1_ERR_RULE           (-1010)
#define ASN1_ERR_UTF8           (-1011)

/* ---- Windows SDK msasn1.h encoding rules ---- */

#define ASN1_BER_RULE_BER       0x0100u
#define ASN1_BER_RULE_CER       0x0200u
#define ASN1_BER_RULE_DER       0x0400u

/* ---- ITU-T X.690 tag classes and forms ---- */

#define ASN1_CLASS_MASK         0xC0u
#define ASN1_CLASS_UNIVERSAL    0x00u
#define ASN1_CLASS_APPLICATION  0x40u
#define ASN1_CLASS_CONTEXT      0x80u
#define ASN1_CLASS_PRIVATE      0xC0u

#define ASN1_FORM_CONSTRUCTED   0x20u
#define ASN1_FORM_PRIMITIVE     0x00u
#define ASN1_TAG_MASK           0x1Fu

/* ---- ITU-T X.680 / X.690 universal tag numbers ---- */

#define ASN1_TAG_EOC                0u
#define ASN1_TAG_BOOLEAN            1u
#define ASN1_TAG_INTEGER            2u
#define ASN1_TAG_BIT_STRING         3u
#define ASN1_TAG_OCTET_STRING       4u
#define ASN1_TAG_NULL               5u
#define ASN1_TAG_OID                6u
#define ASN1_TAG_OBJECT_DESCRIPTOR  7u
#define ASN1_TAG_EXTERNAL           8u
#define ASN1_TAG_REAL               9u
#define ASN1_TAG_ENUMERATED         10u
#define ASN1_TAG_EMBEDDED_PDV       11u
#define ASN1_TAG_UTF8_STRING        12u
#define ASN1_TAG_RELATIVE_OID       13u
#define ASN1_TAG_SEQUENCE           16u
#define ASN1_TAG_SET                17u
#define ASN1_TAG_NUMERIC_STRING     18u
#define ASN1_TAG_PRINTABLE_STRING   19u
#define ASN1_TAG_T61_STRING         20u
#define ASN1_TAG_VIDEOTEX_STRING    21u
#define ASN1_TAG_IA5_STRING         22u
#define ASN1_TAG_UTC_TIME           23u
#define ASN1_TAG_GENERALIZED_TIME   24u
#define ASN1_TAG_GRAPHIC_STRING     25u
#define ASN1_TAG_VISIBLE_STRING     26u
#define ASN1_TAG_GENERAL_STRING     27u
#define ASN1_TAG_UNIVERSAL_STRING   28u
#define ASN1_TAG_BMP_STRING         30u

/* ---- Static pool limits ---- */

#define ASN1_SCRATCH_SIZE       16384u
#define ASN1_ENC_BUF_SIZE       16384u
#define ASN1_MAX_CTX            8u
#define ASN1_MAX_DEPTH          32u
#define ASN1_MAX_NODES          256u
#define ASN1_MAX_OID_ARCS       32u
#define ASN1_MAX_FRAME_STACK    32u

/* ---- Static pools ---- */

typedef struct {
    DWORD start_pos;
    DWORD len_pos;
    BYTE  indefinite;
    BYTE  reserved[3];
} Asn1EncFrame;

typedef struct {
    DWORD        in_use;
    DWORD        rule;
    DWORD        pos;
    DWORD        cap;
    DWORD        depth;
    INT32        error;
    Asn1EncFrame stack[ASN1_MAX_FRAME_STACK];
    BYTE         buf[ASN1_ENC_BUF_SIZE];
} Asn1EncCtx;

typedef struct {
    DWORD in_use;
    DWORD rule;
    DWORD pos;
    DWORD len;
    DWORD buf_ptr;
    INT32 error;
} Asn1DecCtx;

typedef struct {
    BYTE  cls;
    BYTE  constructed;
    BYTE  indefinite;
    BYTE  depth;
    DWORD tag_num;
    DWORD header_off;
    DWORD value_off;
    DWORD value_len;
    DWORD total_len;
    INT32 parent_idx;
} Asn1TlvNode;

static BYTE        g_scratch[ASN1_SCRATCH_SIZE];
static BYTE        g_out_buf[ASN1_SCRATCH_SIZE];
static Asn1EncCtx  g_enc_pool[ASN1_MAX_CTX];
static Asn1DecCtx  g_dec_pool[ASN1_MAX_CTX];
static Asn1TlvNode g_nodes[ASN1_MAX_NODES];
static DWORD       g_node_count = 0u;
static INT32       g_last_error = ASN1_SUCCESS;
static DWORD       g_oid_arcs[ASN1_MAX_OID_ARCS];

/* ---- Freestanding memory helpers ---- */

INTERNAL void asn1_memset(BYTE *dst, BYTE val, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = val;
    }
}

INTERNAL void asn1_memcpy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

INTERNAL INT32 set_err(INT32 err) {
    g_last_error = err;
    return err;
}

/* ---- Pool accessors for JS / harness callers ---- */

WASM_EXPORT BYTE *ASN1GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ASN1GetScratchSize(void) {
    return ASN1_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *ASN1GetOutPtr(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD ASN1GetOutSize(void) {
    return ASN1_SCRATCH_SIZE;
}

WASM_EXPORT DWORD *ASN1GetOidArcsPtr(void) {
    return g_oid_arcs;
}

WASM_EXPORT DWORD ASN1GetOidArcsMax(void) {
    return ASN1_MAX_OID_ARCS;
}

WASM_EXPORT INT32 ASN1GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void ASN1ResetState(void) {
    asn1_memset(g_scratch, 0u, ASN1_SCRATCH_SIZE);
    asn1_memset(g_out_buf, 0u, ASN1_SCRATCH_SIZE);
    asn1_memset((BYTE *)g_enc_pool, 0u, (DWORD)sizeof(g_enc_pool));
    asn1_memset((BYTE *)g_dec_pool, 0u, (DWORD)sizeof(g_dec_pool));
    asn1_memset((BYTE *)g_nodes, 0u, (DWORD)sizeof(g_nodes));
    asn1_memset((BYTE *)g_oid_arcs, 0u, (DWORD)sizeof(g_oid_arcs));
    g_node_count = 0u;
    g_last_error = ASN1_SUCCESS;
}

/* ---- Tag encode / decode (X.690 8.1.2) ---- */

WASM_EXPORT INT32 ASN1BEREncTag(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    BYTE cls,
    BYTE constructed,
    DWORD tag_num
) {
    BYTE lead;
    BYTE tmp[5];
    DWORD count = 0u;
    DWORD i;
    DWORD val;

    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    lead = (BYTE)((cls & ASN1_CLASS_MASK) | (constructed ? ASN1_FORM_CONSTRUCTED : 0u));

    if (tag_num < 31u) {
        if (cap < 1u) {
            return set_err(ASN1_ERR_MEMORY);
        }
        buf[0] = (BYTE)(lead | (BYTE)tag_num);
        *out_len = 1u;
        return set_err(ASN1_SUCCESS);
    }

    val = tag_num;
    while (val > 0u) {
        tmp[count++] = (BYTE)(val & 0x7Fu);
        val >>= 7u;
    }
    if (1u + count > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = (BYTE)(lead | ASN1_TAG_MASK);
    for (i = 0u; i < count; i++) {
        BYTE b = tmp[count - 1u - i];
        if (i + 1u < count) {
            b |= 0x80u;
        }
        buf[1u + i] = b;
    }
    *out_len = 1u + count;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecTag(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    BYTE *out_cls,
    BYTE *out_constructed,
    DWORD *out_tag_num,
    DWORD strict_der
) {
    BYTE first;
    DWORD tag_num;
    DWORD idx;

    if (!buf || !consumed || !out_cls || !out_constructed || !out_tag_num) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (len < 1u) {
        return set_err(ASN1_ERR_EOD);
    }

    first = buf[0];
    *out_cls = (BYTE)(first & ASN1_CLASS_MASK);
    *out_constructed = (BYTE)((first & ASN1_FORM_CONSTRUCTED) ? 1u : 0u);
    tag_num = (DWORD)(first & ASN1_TAG_MASK);

    if (tag_num < 31u) {
        *out_tag_num = tag_num;
        *consumed = 1u;
        return set_err(ASN1_SUCCESS);
    }

    /* Long-form tag (high-tag-number) */
    if (len < 2u) {
        return set_err(ASN1_ERR_EOD);
    }
    if (buf[1] == 0x80u) {
        /* Leading zero continuation octet prohibited by X.690 8.1.2.4.2(c). */
        return set_err(ASN1_ERR_BADTAG);
    }

    tag_num = 0u;
    idx = 1u;
    for (;;) {
        BYTE b;
        if (idx >= len) {
            return set_err(ASN1_ERR_EOD);
        }
        b = buf[idx++];
        if (tag_num > (0xFFFFFFFFu >> 7u)) {
            return set_err(ASN1_ERR_LARGE);
        }
        tag_num = (tag_num << 7u) | (DWORD)(b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            break;
        }
    }

    if (strict_der && tag_num < 31u) {
        /* X.690 8.1.2.4.2 / DER: tags < 31 must use short form. */
        return set_err(ASN1_ERR_RULE);
    }

    *out_tag_num = tag_num;
    *consumed = idx;
    return set_err(ASN1_SUCCESS);
}

/* ---- Length encode / decode (X.690 8.1.3 & 10.1) ---- */

WASM_EXPORT INT32 ASN1BEREncLength(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    DWORD length
) {
    BYTE tmp[4];
    DWORD count = 0u;
    DWORD val;
    DWORD i;

    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (length < 128u) {
        if (cap < 1u) {
            return set_err(ASN1_ERR_MEMORY);
        }
        buf[0] = (BYTE)length;
        *out_len = 1u;
        return set_err(ASN1_SUCCESS);
    }

    val = length;
    while (val > 0u) {
        tmp[count++] = (BYTE)(val & 0xFFu);
        val >>= 8u;
    }
    if (1u + count > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = (BYTE)(0x80u | (BYTE)count);
    for (i = 0u; i < count; i++) {
        buf[1u + i] = tmp[count - 1u - i];
    }
    *out_len = 1u + count;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncIndefiniteLength(BYTE *buf, DWORD cap, DWORD *out_len) {
    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (cap < 1u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = 0x80u;
    *out_len = 1u;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncEndOfContents(BYTE *buf, DWORD cap, DWORD *out_len) {
    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (cap < 2u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = 0x00u;
    buf[1] = 0x00u;
    *out_len = 2u;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecLength(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_val_len,
    BYTE *out_indefinite,
    DWORD strict_der
) {
    BYTE first;
    DWORD num_octets;
    DWORD val = 0u;
    DWORD i;

    if (!buf || !consumed || !out_val_len || !out_indefinite) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (len < 1u) {
        return set_err(ASN1_ERR_EOD);
    }

    first = buf[0];
    *out_indefinite = 0u;

    if ((first & 0x80u) == 0u) {
        *out_val_len = (DWORD)first;
        *consumed = 1u;
        return set_err(ASN1_SUCCESS);
    }

    if (first == 0x80u) {
        if (strict_der) {
            return set_err(ASN1_ERR_RULE);
        }
        *out_val_len = 0u;
        *out_indefinite = 1u;
        *consumed = 1u;
        return set_err(ASN1_SUCCESS);
    }

    if (first == 0xFFu) {
        /* Reserved by X.690 8.1.3.5(c). */
        return set_err(ASN1_ERR_CORRUPT);
    }

    num_octets = (DWORD)(first & 0x7Fu);
    if (num_octets > 4u) {
        return set_err(ASN1_ERR_LARGE);
    }
    if (1u + num_octets > len) {
        return set_err(ASN1_ERR_EOD);
    }
    if (strict_der && buf[1] == 0u) {
        /* X.690 10.1: definite length must use fewest possible octets. */
        return set_err(ASN1_ERR_RULE);
    }

    for (i = 0u; i < num_octets; i++) {
        val = (val << 8u) | (DWORD)buf[1u + i];
    }

    if (strict_der && val < 128u) {
        /* X.690 10.1: lengths < 128 must use short form. */
        return set_err(ASN1_ERR_RULE);
    }

    *out_val_len = val;
    *consumed = 1u + num_octets;
    return set_err(ASN1_SUCCESS);
}

/* ---- Indefinite-length EOC finder ---- */

WASM_EXPORT INT32 ASN1BERFindIndefiniteEnd(
    const BYTE *buf,
    DWORD len,
    DWORD start_offset,
    DWORD max_depth,
    DWORD *out_content_end,
    DWORD *out_total_end
) {
    DWORD pos = start_offset;
    DWORD depth_left = max_depth;

    if (!buf || !out_content_end || !out_total_end) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (depth_left == 0u) {
        return set_err(ASN1_ERR_LARGE);
    }

    while (pos < len) {
        BYTE cls = 0u;
        BYTE constructed = 0u;
        BYTE indef = 0u;
        DWORD tag_num = 0u;
        DWORD tag_len = 0u;
        DWORD len_len = 0u;
        DWORD val_len = 0u;
        INT32 rc;

        if (len - pos >= 2u && buf[pos] == 0x00u && buf[pos + 1u] == 0x00u) {
            *out_content_end = pos;
            *out_total_end = pos + 2u;
            return set_err(ASN1_SUCCESS);
        }

        rc = ASN1BERDecTag(buf + pos, len - pos, &tag_len, &cls, &constructed, &tag_num, 0u);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
        pos += tag_len;

        rc = ASN1BERDecLength(buf + pos, len - pos, &len_len, &val_len, &indef, 0u);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
        pos += len_len;

        if (indef) {
            DWORD inner_content_end = 0u;
            DWORD inner_total_end = 0u;
            if (!constructed) {
                return set_err(ASN1_ERR_CORRUPT);
            }
            rc = ASN1BERFindIndefiniteEnd(
                buf, len, pos, depth_left - 1u, &inner_content_end, &inner_total_end
            );
            if (rc != ASN1_SUCCESS) {
                return rc;
            }
            pos = inner_total_end;
        } else {
            if (val_len > len - pos) {
                return set_err(ASN1_ERR_EOD);
            }
            pos += val_len;
        }
    }

    return set_err(ASN1_ERR_EOD);
}

/* ---- Single TLV decode ---- */

WASM_EXPORT INT32 ASN1BERDecTLV(
    const BYTE *buf,
    DWORD len,
    BYTE *out_cls,
    BYTE *out_constructed,
    DWORD *out_tag_num,
    DWORD *out_val_off,
    DWORD *out_val_len,
    DWORD *out_total_len,
    BYTE *out_indefinite,
    DWORD strict_der
) {
    DWORD tag_len = 0u;
    DWORD len_len = 0u;
    DWORD val_off = 0u;
    DWORD val_len = 0u;
    BYTE indef = 0u;
    INT32 rc;

    if (!buf || !out_cls || !out_constructed || !out_tag_num ||
        !out_val_off || !out_val_len || !out_total_len || !out_indefinite) {
        return set_err(ASN1_ERR_BADARGS);
    }

    rc = ASN1BERDecTag(buf, len, &tag_len, out_cls, out_constructed, out_tag_num, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }

    rc = ASN1BERDecLength(buf + tag_len, len - tag_len, &len_len, &val_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }

    val_off = tag_len + len_len;
    *out_indefinite = indef;

    if (indef) {
        DWORD content_end = 0u;
        DWORD total_end = 0u;
        if (!(*out_constructed)) {
            return set_err(ASN1_ERR_CORRUPT);
        }
        rc = ASN1BERFindIndefiniteEnd(buf, len, val_off, ASN1_MAX_DEPTH, &content_end, &total_end);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
        *out_val_off = val_off;
        *out_val_len = content_end - val_off;
        *out_total_len = total_end;
        return set_err(ASN1_SUCCESS);
    }

    if (val_len > len - val_off) {
        return set_err(ASN1_ERR_EOD);
    }

    *out_val_off = val_off;
    *out_val_len = val_len;
    *out_total_len = val_off + val_len;
    return set_err(ASN1_SUCCESS);
}

/* ---- Primitive validators ---- */

WASM_EXPORT INT32 ASN1DERValidateInteger(const BYTE *val, DWORD val_len) {
    if (!val || val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (val_len >= 2u) {
        /* X.690 8.3.2: first 9 bits must not be all 0 or all 1. */
        if (val[0] == 0x00u && (val[1] & 0x80u) == 0u) {
            return set_err(ASN1_ERR_RULE);
        }
        if (val[0] == 0xFFu && (val[1] & 0x80u) != 0u) {
            return set_err(ASN1_ERR_RULE);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1DERValidateBitString(const BYTE *val, DWORD val_len, DWORD strict_der) {
    BYTE unused;
    if (!val || val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    unused = val[0];
    if (unused > 7u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (val_len == 1u && unused != 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (strict_der && unused > 0u) {
        BYTE mask = (BYTE)((1u << unused) - 1u);
        if ((val[val_len - 1u] & mask) != 0u) {
            return set_err(ASN1_ERR_RULE);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1DERValidateOID(const BYTE *val, DWORD val_len) {
    DWORD i = 0u;
    DWORD in_sub = 0u;
    DWORD first_sub_val = 0u;
    DWORD first_done = 0u;

    if (!val || val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    while (i < val_len) {
        BYTE b = val[i++];
        if (!in_sub) {
            if (b == 0x80u) {
                /* X.690 8.19.2: subidentifier must use fewest octets. */
                return set_err(ASN1_ERR_RULE);
            }
            in_sub = 1u;
            if (!first_done) {
                first_sub_val = (DWORD)(b & 0x7Fu);
            }
        } else if (!first_done) {
            if (first_sub_val > (0xFFFFFFFFu >> 7u)) {
                return set_err(ASN1_ERR_LARGE);
            }
            first_sub_val = (first_sub_val << 7u) | (DWORD)(b & 0x7Fu);
        }
        if ((b & 0x80u) == 0u) {
            in_sub = 0u;
            first_done = 1u;
        }
    }
    if (in_sub) {
        /* Last byte had continuation bit set. */
        return set_err(ASN1_ERR_EOD);
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1DERValidateRelativeOID(const BYTE *val, DWORD val_len) {
    DWORD i = 0u;
    DWORD in_sub = 0u;

    if (!val || val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    while (i < val_len) {
        BYTE b = val[i++];
        if (!in_sub) {
            if (b == 0x80u) {
                return set_err(ASN1_ERR_RULE);
            }
            in_sub = 1u;
        }
        if ((b & 0x80u) == 0u) {
            in_sub = 0u;
        }
    }
    if (in_sub) {
        return set_err(ASN1_ERR_EOD);
    }
    return set_err(ASN1_SUCCESS);
}

/* ---- String validators ---- */

WASM_EXPORT INT32 ASN1ValidateUTF8(const BYTE *buf, DWORD len) {
    DWORD i = 0u;
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    while (i < len) {
        BYTE b0 = buf[i];
        if (b0 <= 0x7Fu) {
            i++;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (i + 1u >= len) {
                return set_err(ASN1_ERR_UTF8);
            }
            if ((buf[i + 1u] & 0xC0u) != 0x80u) {
                return set_err(ASN1_ERR_UTF8);
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            BYTE b1, b2;
            DWORD cp;
            if (i + 2u >= len) {
                return set_err(ASN1_ERR_UTF8);
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return set_err(ASN1_ERR_UTF8);
            }
            cp = (((DWORD)(b0 & 0x0Fu)) << 12u) |
                 (((DWORD)(b1 & 0x3Fu)) << 6u) |
                 ((DWORD)(b2 & 0x3Fu));
            if (cp < 0x0800u || (cp >= 0xD800u && cp <= 0xDFFFu)) {
                return set_err(ASN1_ERR_UTF8);
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            BYTE b1, b2, b3;
            DWORD cp;
            if (i + 3u >= len) {
                return set_err(ASN1_ERR_UTF8);
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            b3 = buf[i + 3u];
            if ((b1 & 0xC0u) != 0x80u ||
                (b2 & 0xC0u) != 0x80u ||
                (b3 & 0xC0u) != 0x80u) {
                return set_err(ASN1_ERR_UTF8);
            }
            cp = (((DWORD)(b0 & 0x07u)) << 18u) |
                 (((DWORD)(b1 & 0x3Fu)) << 12u) |
                 (((DWORD)(b2 & 0x3Fu)) << 6u) |
                 ((DWORD)(b3 & 0x3Fu));
            if (cp < 0x10000u || cp > 0x10FFFFu) {
                return set_err(ASN1_ERR_UTF8);
            }
            i += 4u;
        } else {
            return set_err(ASN1_ERR_UTF8);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateIA5String(const BYTE *buf, DWORD len) {
    DWORD i;
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    for (i = 0u; i < len; i++) {
        if (buf[i] > 0x7Fu) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    return set_err(ASN1_SUCCESS);
}

INTERNAL int is_printable_char(BYTE c) {
    if ((c >= 'A' && c <= 'Z') ||
        (c >= 'a' && c <= 'z') ||
        (c >= '0' && c <= '9')) {
        return 1;
    }
    switch (c) {
        case ' ': case '\'': case '(': case ')': case '+':
        case ',': case '-': case '.': case '/': case ':':
        case '=': case '?':
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT INT32 ASN1ValidatePrintableString(const BYTE *buf, DWORD len) {
    DWORD i;
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    for (i = 0u; i < len; i++) {
        if (!is_printable_char(buf[i])) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateNumericString(const BYTE *buf, DWORD len) {
    DWORD i;
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        if (!((c >= '0' && c <= '9') || c == ' ')) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateVisibleString(const BYTE *buf, DWORD len) {
    DWORD i;
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    for (i = 0u; i < len; i++) {
        if (buf[i] < 0x20u || buf[i] > 0x7Eu) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateBMPString(const BYTE *buf, DWORD len) {
    if (!buf && len > 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if ((len & 1u) != 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    return set_err(ASN1_SUCCESS);
}

INTERNAL int is_digit(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL DWORD parse_2digits(const BYTE *p) {
    return (DWORD)(p[0] - '0') * 10u + (DWORD)(p[1] - '0');
}

WASM_EXPORT INT32 ASN1ValidateUTCTime(const BYTE *buf, DWORD len, DWORD strict_der) {
    DWORD i, mm, dd, hh, mn, ss;
    if (!buf) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (strict_der) {
        /* DER UTCTime: YYMMDDHHMMSSZ (13 bytes). */
        if (len != 13u || buf[12] != 'Z') {
            return set_err(ASN1_ERR_RULE);
        }
        for (i = 0u; i < 12u; i++) {
            if (!is_digit(buf[i])) {
                return set_err(ASN1_ERR_CORRUPT);
            }
        }
        mm = parse_2digits(buf + 2u);
        dd = parse_2digits(buf + 4u);
        hh = parse_2digits(buf + 6u);
        mn = parse_2digits(buf + 8u);
        ss = parse_2digits(buf + 10u);
        if (mm < 1u || mm > 12u || dd < 1u || dd > 31u ||
            hh > 23u || mn > 59u || ss > 59u) {
            return set_err(ASN1_ERR_CORRUPT);
        }
        return set_err(ASN1_SUCCESS);
    }
    if (len < 11u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    for (i = 0u; i < 10u; i++) {
        if (!is_digit(buf[i])) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateGeneralizedTime(const BYTE *buf, DWORD len, DWORD strict_der) {
    DWORD i, mm, dd, hh, mn, ss;
    if (!buf) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (len < 15u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    for (i = 0u; i < 14u; i++) {
        if (!is_digit(buf[i])) {
            return set_err(ASN1_ERR_CORRUPT);
        }
    }
    mm = parse_2digits(buf + 4u);
    dd = parse_2digits(buf + 6u);
    hh = parse_2digits(buf + 8u);
    mn = parse_2digits(buf + 10u);
    ss = parse_2digits(buf + 12u);
    if (mm < 1u || mm > 12u || dd < 1u || dd > 31u ||
        hh > 23u || mn > 59u || ss > 59u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (strict_der) {
        if (buf[len - 1u] != 'Z') {
            return set_err(ASN1_ERR_RULE);
        }
        if (len > 15u) {
            if (buf[14] != '.') {
                return set_err(ASN1_ERR_RULE);
            }
            if (len == 16u || buf[len - 2u] == '0') {
                /* Trailing zeros or empty fraction prohibited in DER. */
                return set_err(ASN1_ERR_RULE);
            }
            for (i = 15u; i < len - 1u; i++) {
                if (!is_digit(buf[i])) {
                    return set_err(ASN1_ERR_CORRUPT);
                }
            }
        }
    }
    return set_err(ASN1_SUCCESS);
}

/* ---- Primitive TLV encoders / decoders ---- */

WASM_EXPORT INT32 ASN1BEREncBool(BYTE *buf, DWORD cap, DWORD *out_len, DWORD val) {
    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (cap < 3u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = ASN1_TAG_BOOLEAN;
    buf[1] = 0x01u;
    buf[2] = val ? 0xFFu : 0x00u;
    *out_len = 3u;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecBool(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_val,
    DWORD strict_der
) {
    if (!buf || !consumed || !out_val) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (len < 3u) {
        return set_err(ASN1_ERR_EOD);
    }
    if (buf[0] != ASN1_TAG_BOOLEAN) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (buf[1] != 0x01u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (strict_der && buf[2] != 0x00u && buf[2] != 0xFFu) {
        return set_err(ASN1_ERR_RULE);
    }
    *out_val = buf[2] ? 1u : 0u;
    *consumed = 3u;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncNull(BYTE *buf, DWORD cap, DWORD *out_len) {
    if (!buf || !out_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (cap < 2u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = ASN1_TAG_NULL;
    buf[1] = 0x00u;
    *out_len = 2u;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecNull(const BYTE *buf, DWORD len, DWORD *consumed) {
    if (!buf || !consumed) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (len < 2u) {
        return set_err(ASN1_ERR_EOD);
    }
    if (buf[0] != ASN1_TAG_NULL) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (buf[1] != 0x00u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    *consumed = 2u;
    return set_err(ASN1_SUCCESS);
}

INTERNAL INT32 enc_int_be_bytes(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    BYTE tag,
    const BYTE *be_bytes,
    DWORD count
) {
    DWORD start = 0u;
    DWORD n;
    if (!buf || !out_len || count == 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    /* Strip redundant leading 0x00 or 0xFF octets (X.690 8.3.2). */
    while (start + 1u < count) {
        if (be_bytes[start] == 0x00u && (be_bytes[start + 1u] & 0x80u) == 0u) {
            start++;
        } else if (be_bytes[start] == 0xFFu && (be_bytes[start + 1u] & 0x80u) != 0u) {
            start++;
        } else {
            break;
        }
    }
    n = count - start;
    if (2u + n > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = tag;
    buf[1] = (BYTE)n;
    asn1_memcpy(buf + 2u, be_bytes + start, n);
    *out_len = 2u + n;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncS32(BYTE *buf, DWORD cap, DWORD *out_len, INT32 val) {
    DWORD u = (DWORD)val;
    BYTE be[4];
    be[0] = (BYTE)((u >> 24u) & 0xFFu);
    be[1] = (BYTE)((u >> 16u) & 0xFFu);
    be[2] = (BYTE)((u >> 8u) & 0xFFu);
    be[3] = (BYTE)(u & 0xFFu);
    return enc_int_be_bytes(buf, cap, out_len, ASN1_TAG_INTEGER, be, 4u);
}

WASM_EXPORT INT32 ASN1BEREncU32(BYTE *buf, DWORD cap, DWORD *out_len, DWORD val) {
    BYTE be[5];
    be[0] = 0x00u;
    be[1] = (BYTE)((val >> 24u) & 0xFFu);
    be[2] = (BYTE)((val >> 16u) & 0xFFu);
    be[3] = (BYTE)((val >> 8u) & 0xFFu);
    be[4] = (BYTE)(val & 0xFFu);
    return enc_int_be_bytes(buf, cap, out_len, ASN1_TAG_INTEGER, be, 5u);
}

WASM_EXPORT INT32 ASN1BEREncS64(BYTE *buf, DWORD cap, DWORD *out_len, INT64 val) {
    QWORD u = (QWORD)val;
    BYTE be[8];
    DWORD i;
    for (i = 0u; i < 8u; i++) {
        be[7u - i] = (BYTE)(u & 0xFFu);
        u >>= 8u;
    }
    return enc_int_be_bytes(buf, cap, out_len, ASN1_TAG_INTEGER, be, 8u);
}

WASM_EXPORT INT32 ASN1BEREncU64(BYTE *buf, DWORD cap, DWORD *out_len, QWORD val) {
    BYTE be[9];
    DWORD i;
    be[0] = 0x00u;
    for (i = 0u; i < 8u; i++) {
        be[8u - i] = (BYTE)(val & 0xFFu);
        val >>= 8u;
    }
    return enc_int_be_bytes(buf, cap, out_len, ASN1_TAG_INTEGER, be, 9u);
}

WASM_EXPORT INT32 ASN1BERDecS32(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    INT32 *out_val,
    DWORD strict_der
) {
    BYTE cls, constructed, indef;
    DWORD tag_num, val_off, val_len, total_len, i;
    DWORD acc;
    INT32 rc;

    if (!buf || !consumed || !out_val) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecTLV(buf, len, &cls, &constructed, &tag_num, &val_off, &val_len, &total_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (cls != ASN1_CLASS_UNIVERSAL || constructed ||
        (tag_num != ASN1_TAG_INTEGER && tag_num != ASN1_TAG_ENUMERATED)) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (strict_der) {
        rc = ASN1DERValidateInteger(buf + val_off, val_len);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
    }
    if (val_len > 4u) {
        return set_err(ASN1_ERR_LARGE);
    }
    acc = (buf[val_off] & 0x80u) ? 0xFFFFFFFFu : 0u;
    for (i = 0u; i < val_len; i++) {
        acc = (acc << 8u) | (DWORD)buf[val_off + i];
    }
    *out_val = (INT32)acc;
    *consumed = total_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecU32(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_val,
    DWORD strict_der
) {
    BYTE cls, constructed, indef;
    DWORD tag_num, val_off, val_len, total_len, i, start;
    DWORD acc = 0u;
    INT32 rc;

    if (!buf || !consumed || !out_val) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecTLV(buf, len, &cls, &constructed, &tag_num, &val_off, &val_len, &total_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (cls != ASN1_CLASS_UNIVERSAL || constructed || tag_num != ASN1_TAG_INTEGER) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (val_len == 0u) {
        return set_err(ASN1_ERR_CORRUPT);
    }
    if (strict_der) {
        rc = ASN1DERValidateInteger(buf + val_off, val_len);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
    }
    if ((buf[val_off] & 0x80u) != 0u) {
        return set_err(ASN1_ERR_LARGE);
    }
    start = val_off;
    if (buf[start] == 0x00u && val_len > 1u) {
        start++;
        val_len--;
    }
    if (val_len > 4u) {
        return set_err(ASN1_ERR_LARGE);
    }
    for (i = 0u; i < val_len; i++) {
        acc = (acc << 8u) | (DWORD)buf[start + i];
    }
    *out_val = acc;
    *consumed = total_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncOctetString(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    const BYTE *data,
    DWORD data_len
) {
    DWORD len_len = 0u;
    INT32 rc;

    if (!buf || !out_len || (!data && data_len > 0u)) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (cap < 2u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = ASN1_TAG_OCTET_STRING;
    rc = ASN1BEREncLength(buf + 1u, cap - 1u, &len_len, data_len);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (1u + len_len + data_len > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    if (data_len > 0u) {
        asn1_memcpy(buf + 1u + len_len, data, data_len);
    }
    *out_len = 1u + len_len + data_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecOctetString(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_data_off,
    DWORD *out_data_len,
    DWORD strict_der
) {
    BYTE cls, constructed, indef;
    DWORD tag_num, val_off, val_len, total_len;
    INT32 rc;

    if (!buf || !consumed || !out_data_off || !out_data_len) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecTLV(buf, len, &cls, &constructed, &tag_num, &val_off, &val_len, &total_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (cls != ASN1_CLASS_UNIVERSAL || tag_num != ASN1_TAG_OCTET_STRING) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (strict_der && constructed) {
        return set_err(ASN1_ERR_RULE);
    }
    *out_data_off = val_off;
    *out_data_len = val_len;
    *consumed = total_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncBitString(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    const BYTE *data,
    DWORD data_len,
    BYTE unused_bits
) {
    DWORD len_len = 0u;
    DWORD content_len;
    INT32 rc;

    if (!buf || !out_len || (!data && data_len > 0u)) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (unused_bits > 7u || (data_len == 0u && unused_bits != 0u)) {
        return set_err(ASN1_ERR_BADARGS);
    }
    content_len = 1u + data_len;
    if (cap < 2u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = ASN1_TAG_BIT_STRING;
    rc = ASN1BEREncLength(buf + 1u, cap - 1u, &len_len, content_len);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (1u + len_len + content_len > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[1u + len_len] = unused_bits;
    if (data_len > 0u) {
        asn1_memcpy(buf + 2u + len_len, data, data_len);
        if (unused_bits > 0u) {
            BYTE mask = (BYTE)~((1u << unused_bits) - 1u);
            buf[1u + len_len + data_len] &= mask;
        }
    }
    *out_len = 1u + len_len + content_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecBitString(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_data_off,
    DWORD *out_data_len,
    BYTE *out_unused_bits,
    DWORD strict_der
) {
    BYTE cls, constructed, indef;
    DWORD tag_num, val_off, val_len, total_len;
    INT32 rc;

    if (!buf || !consumed || !out_data_off || !out_data_len || !out_unused_bits) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecTLV(buf, len, &cls, &constructed, &tag_num, &val_off, &val_len, &total_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (cls != ASN1_CLASS_UNIVERSAL || tag_num != ASN1_TAG_BIT_STRING) {
        return set_err(ASN1_ERR_BADTAG);
    }
    if (strict_der && constructed) {
        return set_err(ASN1_ERR_RULE);
    }
    if (!constructed) {
        rc = ASN1DERValidateBitString(buf + val_off, val_len, strict_der);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
        *out_unused_bits = buf[val_off];
        *out_data_off = val_off + 1u;
        *out_data_len = val_len - 1u;
    } else {
        *out_unused_bits = 0u;
        *out_data_off = val_off;
        *out_data_len = val_len;
    }
    *consumed = total_len;
    return set_err(ASN1_SUCCESS);
}

/* ---- OID encode / decode (X.690 8.19) ---- */

INTERNAL INT32 enc_base128_u32(BYTE *buf, DWORD cap, DWORD *pos, DWORD val) {
    BYTE tmp[5];
    DWORD count = 0u;
    DWORD i;
    if (val == 0u) {
        if (*pos >= cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        buf[(*pos)++] = 0x00u;
        return set_err(ASN1_SUCCESS);
    }
    while (val > 0u) {
        tmp[count++] = (BYTE)(val & 0x7Fu);
        val >>= 7u;
    }
    if (*pos + count > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    for (i = 0u; i < count; i++) {
        BYTE b = tmp[count - 1u - i];
        if (i + 1u < count) {
            b |= 0x80u;
        }
        buf[(*pos)++] = b;
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncOID(
    BYTE *buf,
    DWORD cap,
    DWORD *out_len,
    const DWORD *arcs,
    DWORD arc_count
) {
    BYTE content[160];
    DWORD cpos = 0u;
    DWORD first_sub;
    DWORD i, len_len = 0u;
    INT32 rc;

    if (!buf || !out_len || !arcs || arc_count < 2u || arc_count > ASN1_MAX_OID_ARCS) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (arcs[0] > 2u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (arcs[0] < 2u && arcs[1] >= 40u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    first_sub = arcs[0] * 40u + arcs[1];
    rc = enc_base128_u32(content, (DWORD)sizeof(content), &cpos, first_sub);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    for (i = 2u; i < arc_count; i++) {
        rc = enc_base128_u32(content, (DWORD)sizeof(content), &cpos, arcs[i]);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
    }
    if (cap < 2u) {
        return set_err(ASN1_ERR_MEMORY);
    }
    buf[0] = ASN1_TAG_OID;
    rc = ASN1BEREncLength(buf + 1u, cap - 1u, &len_len, cpos);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (1u + len_len + cpos > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    asn1_memcpy(buf + 1u + len_len, content, cpos);
    *out_len = 1u + len_len + cpos;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BERDecOID(
    const BYTE *buf,
    DWORD len,
    DWORD *consumed,
    DWORD *out_arcs,
    DWORD max_arcs,
    DWORD *out_arc_count,
    DWORD strict_der
) {
    BYTE cls, constructed, indef;
    DWORD tag_num, val_off, val_len, total_len;
    DWORD i = 0u;
    DWORD arc_idx = 0u;
    DWORD first_done = 0u;
    const BYTE *val;
    INT32 rc;

    if (!buf || !consumed || !out_arcs || !out_arc_count || max_arcs < 2u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecTLV(buf, len, &cls, &constructed, &tag_num, &val_off, &val_len, &total_len, &indef, strict_der);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (cls != ASN1_CLASS_UNIVERSAL || constructed || tag_num != ASN1_TAG_OID) {
        return set_err(ASN1_ERR_BADTAG);
    }
    val = buf + val_off;
    rc = ASN1DERValidateOID(val, val_len);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }

    while (i < val_len) {
        DWORD sub = 0u;
        for (;;) {
            BYTE b;
            if (i >= val_len) {
                return set_err(ASN1_ERR_EOD);
            }
            b = val[i++];
            if (sub > (0xFFFFFFFFu >> 7u)) {
                return set_err(ASN1_ERR_LARGE);
            }
            sub = (sub << 7u) | (DWORD)(b & 0x7Fu);
            if ((b & 0x80u) == 0u) {
                break;
            }
        }
        if (!first_done) {
            if (sub < 40u) {
                out_arcs[arc_idx++] = 0u;
                out_arcs[arc_idx++] = sub;
            } else if (sub < 80u) {
                out_arcs[arc_idx++] = 1u;
                out_arcs[arc_idx++] = sub - 40u;
            } else {
                out_arcs[arc_idx++] = 2u;
                out_arcs[arc_idx++] = sub - 80u;
            }
            first_done = 1u;
        } else {
            if (arc_idx >= max_arcs) {
                return set_err(ASN1_ERR_LARGE);
            }
            out_arcs[arc_idx++] = sub;
        }
    }

    *out_arc_count = arc_idx;
    *consumed = total_len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1OIDFromDotted(
    const BYTE *dotted,
    DWORD dotted_len,
    BYTE *out_der,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD arcs[ASN1_MAX_OID_ARCS];
    DWORD arc_count = 0u;
    DWORD i = 0u;

    if (!dotted || !out_der || !out_len || dotted_len == 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }

    while (i < dotted_len) {
        DWORD val = 0u;
        DWORD digits = 0u;
        if (arc_count >= ASN1_MAX_OID_ARCS) {
            return set_err(ASN1_ERR_LARGE);
        }
        while (i < dotted_len && dotted[i] != '.') {
            BYTE c = dotted[i++];
            if (!is_digit(c)) {
                return set_err(ASN1_ERR_CORRUPT);
            }
            if (digits == 1u && val == 0u) {
                /* Leading zero arc component not allowed. */
                return set_err(ASN1_ERR_CORRUPT);
            }
            if (val > (0xFFFFFFFFu - (DWORD)(c - '0')) / 10u) {
                return set_err(ASN1_ERR_LARGE);
            }
            val = val * 10u + (DWORD)(c - '0');
            digits++;
        }
        if (digits == 0u) {
            return set_err(ASN1_ERR_CORRUPT);
        }
        arcs[arc_count++] = val;
        if (i < dotted_len && dotted[i] == '.') {
            i++;
            if (i == dotted_len) {
                return set_err(ASN1_ERR_CORRUPT);
            }
        }
    }

    return ASN1BEREncOID(out_der, out_cap, out_len, arcs, arc_count);
}

INTERNAL INT32 append_u32_dec(BYTE *dst, DWORD cap, DWORD *pos, DWORD val) {
    BYTE tmp[10];
    DWORD count = 0u;
    DWORD i;
    if (val == 0u) {
        if (*pos >= cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        dst[(*pos)++] = '0';
        return set_err(ASN1_SUCCESS);
    }
    while (val > 0u) {
        tmp[count++] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
    if (*pos + count > cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    for (i = 0u; i < count; i++) {
        dst[(*pos)++] = tmp[count - 1u - i];
    }
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1OIDToDotted(
    const BYTE *der_buf,
    DWORD der_len,
    BYTE *out_str,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD arcs[ASN1_MAX_OID_ARCS];
    DWORD arc_count = 0u;
    DWORD consumed = 0u;
    DWORD pos = 0u;
    DWORD i;
    INT32 rc;

    if (!der_buf || !out_str || !out_len || out_cap == 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    rc = ASN1BERDecOID(der_buf, der_len, &consumed, arcs, ASN1_MAX_OID_ARCS, &arc_count, 1u);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    for (i = 0u; i < arc_count; i++) {
        if (i > 0u) {
            if (pos >= out_cap - 1u) {
                return set_err(ASN1_ERR_MEMORY);
            }
            out_str[pos++] = '.';
        }
        rc = append_u32_dec(out_str, out_cap - 1u, &pos, arcs[i]);
        if (rc != ASN1_SUCCESS) {
            return rc;
        }
    }
    out_str[pos] = '\0';
    *out_len = pos;
    return set_err(ASN1_SUCCESS);
}

/* ---- Encoder / Decoder context lifecycle (msasn1.h style) ---- */

WASM_EXPORT INT32 ASN1_CreateEncoder(DWORD rule_flags) {
    DWORD i;
    for (i = 0u; i < ASN1_MAX_CTX; i++) {
        if (!g_enc_pool[i].in_use) {
            asn1_memset((BYTE *)&g_enc_pool[i], 0u, (DWORD)sizeof(Asn1EncCtx));
            g_enc_pool[i].in_use = 1u;
            g_enc_pool[i].rule = rule_flags ? rule_flags : ASN1_BER_RULE_DER;
            g_enc_pool[i].cap = ASN1_ENC_BUF_SIZE;
            return (INT32)(i + 1u);
        }
    }
    return set_err(ASN1_ERR_MEMORY);
}

WASM_EXPORT INT32 ASN1_CloseEncoder(INT32 handle) {
    DWORD idx;
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return set_err(ASN1_ERR_BADARGS);
    }
    idx = (DWORD)handle - 1u;
    if (!g_enc_pool[idx].in_use) {
        return set_err(ASN1_ERR_BADARGS);
    }
    asn1_memset((BYTE *)&g_enc_pool[idx], 0u, (DWORD)sizeof(Asn1EncCtx));
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT BYTE *ASN1BEREncGetBuf(INT32 handle) {
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return NULL;
    }
    if (!g_enc_pool[(DWORD)handle - 1u].in_use) {
        return NULL;
    }
    return g_enc_pool[(DWORD)handle - 1u].buf;
}

WASM_EXPORT DWORD ASN1BEREncGetLen(INT32 handle) {
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return 0u;
    }
    if (!g_enc_pool[(DWORD)handle - 1u].in_use) {
        return 0u;
    }
    return g_enc_pool[(DWORD)handle - 1u].pos;
}

INTERNAL Asn1EncCtx *get_enc(INT32 handle) {
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return NULL;
    }
    if (!g_enc_pool[(DWORD)handle - 1u].in_use) {
        return NULL;
    }
    return &g_enc_pool[(DWORD)handle - 1u];
}

WASM_EXPORT INT32 ASN1BEREncOpenConstructed(
    INT32 handle,
    BYTE cls,
    DWORD tag_num,
    DWORD indefinite
) {
    Asn1EncCtx *ctx = get_enc(handle);
    DWORD tag_len = 0u;
    INT32 rc;

    if (!ctx) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (ctx->depth >= ASN1_MAX_FRAME_STACK) {
        return set_err(ASN1_ERR_LARGE);
    }
    if (indefinite && (ctx->rule & ASN1_BER_RULE_DER)) {
        return set_err(ASN1_ERR_RULE);
    }
    rc = ASN1BEREncTag(ctx->buf + ctx->pos, ctx->cap - ctx->pos, &tag_len, cls, 1u, tag_num);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    ctx->stack[ctx->depth].start_pos = ctx->pos;
    ctx->pos += tag_len;
    ctx->stack[ctx->depth].len_pos = ctx->pos;
    if (indefinite) {
        if (ctx->pos >= ctx->cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        ctx->buf[ctx->pos++] = 0x80u;
        ctx->stack[ctx->depth].indefinite = 1u;
    } else {
        /* Reserve 1 byte for short length; shifted on close if >= 128. */
        if (ctx->pos >= ctx->cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        ctx->buf[ctx->pos++] = 0x00u;
        ctx->stack[ctx->depth].indefinite = 0u;
    }
    ctx->depth++;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncCloseConstructed(INT32 handle) {
    Asn1EncCtx *ctx = get_enc(handle);
    Asn1EncFrame frame;
    DWORD content_start;
    DWORD content_len;
    BYTE len_buf[5];
    DWORD len_len = 0u;
    INT32 rc;

    if (!ctx || ctx->depth == 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    frame = ctx->stack[--ctx->depth];
    if (frame.indefinite) {
        if (ctx->pos + 2u > ctx->cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        ctx->buf[ctx->pos++] = 0x00u;
        ctx->buf[ctx->pos++] = 0x00u;
        return set_err(ASN1_SUCCESS);
    }

    content_start = frame.len_pos + 1u;
    content_len = ctx->pos - content_start;
    rc = ASN1BEREncLength(len_buf, (DWORD)sizeof(len_buf), &len_len, content_len);
    if (rc != ASN1_SUCCESS) {
        return rc;
    }
    if (len_len > 1u) {
        DWORD extra = len_len - 1u;
        if (ctx->pos + extra > ctx->cap) {
            return set_err(ASN1_ERR_MEMORY);
        }
        asn1_memcpy(ctx->buf + content_start + extra, ctx->buf + content_start, content_len);
        ctx->pos += extra;
    }
    asn1_memcpy(ctx->buf + frame.len_pos, len_buf, len_len);
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1BEREncSequenceStart(INT32 handle, DWORD indefinite) {
    return ASN1BEREncOpenConstructed(handle, ASN1_CLASS_UNIVERSAL, ASN1_TAG_SEQUENCE, indefinite);
}

WASM_EXPORT INT32 ASN1BEREncSequenceEnd(INT32 handle) {
    return ASN1BEREncCloseConstructed(handle);
}

WASM_EXPORT INT32 ASN1BEREncSetStart(INT32 handle, DWORD indefinite) {
    return ASN1BEREncOpenConstructed(handle, ASN1_CLASS_UNIVERSAL, ASN1_TAG_SET, indefinite);
}

WASM_EXPORT INT32 ASN1BEREncSetEnd(INT32 handle) {
    return ASN1BEREncCloseConstructed(handle);
}

WASM_EXPORT INT32 ASN1BEREncAppendRaw(INT32 handle, const BYTE *data, DWORD len) {
    Asn1EncCtx *ctx = get_enc(handle);
    if (!ctx || (!data && len > 0u)) {
        return set_err(ASN1_ERR_BADARGS);
    }
    if (ctx->pos + len > ctx->cap) {
        return set_err(ASN1_ERR_MEMORY);
    }
    asn1_memcpy(ctx->buf + ctx->pos, data, len);
    ctx->pos += len;
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1_CreateDecoder(DWORD rule_flags, DWORD buf_len) {
    DWORD i;
    if (buf_len > ASN1_SCRATCH_SIZE) {
        return set_err(ASN1_ERR_LARGE);
    }
    for (i = 0u; i < ASN1_MAX_CTX; i++) {
        if (!g_dec_pool[i].in_use) {
            asn1_memset((BYTE *)&g_dec_pool[i], 0u, (DWORD)sizeof(Asn1DecCtx));
            g_dec_pool[i].in_use = 1u;
            g_dec_pool[i].rule = rule_flags ? rule_flags : ASN1_BER_RULE_DER;
            g_dec_pool[i].len = buf_len;
            g_dec_pool[i].pos = 0u;
            return (INT32)(i + 1u);
        }
    }
    return set_err(ASN1_ERR_MEMORY);
}

WASM_EXPORT INT32 ASN1_CloseDecoder(INT32 handle) {
    DWORD idx;
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return set_err(ASN1_ERR_BADARGS);
    }
    idx = (DWORD)handle - 1u;
    if (!g_dec_pool[idx].in_use) {
        return set_err(ASN1_ERR_BADARGS);
    }
    asn1_memset((BYTE *)&g_dec_pool[idx], 0u, (DWORD)sizeof(Asn1DecCtx));
    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT DWORD ASN1BERDecGetPos(INT32 handle) {
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return 0u;
    }
    return g_dec_pool[(DWORD)handle - 1u].pos;
}

WASM_EXPORT DWORD ASN1BERDecRemaining(INT32 handle) {
    DWORD idx;
    if (handle <= 0 || (DWORD)handle > ASN1_MAX_CTX) {
        return 0u;
    }
    idx = (DWORD)handle - 1u;
    if (!g_dec_pool[idx].in_use || g_dec_pool[idx].pos > g_dec_pool[idx].len) {
        return 0u;
    }
    return g_dec_pool[idx].len - g_dec_pool[idx].pos;
}

/* ---- Recursive BER/DER tree validator ---- */

INTERNAL INT32 validate_universal_primitive(
    DWORD tag_num,
    const BYTE *val,
    DWORD val_len,
    DWORD strict_der
) {
    switch (tag_num) {
        case ASN1_TAG_BOOLEAN:
            if (val_len != 1u) {
                return set_err(ASN1_ERR_CORRUPT);
            }
            if (strict_der && val[0] != 0x00u && val[0] != 0xFFu) {
                return set_err(ASN1_ERR_RULE);
            }
            return ASN1_SUCCESS;
        case ASN1_TAG_INTEGER:
        case ASN1_TAG_ENUMERATED:
            if (val_len == 0u) {
                return set_err(ASN1_ERR_CORRUPT);
            }
            return strict_der ? ASN1DERValidateInteger(val, val_len) : ASN1_SUCCESS;
        case ASN1_TAG_BIT_STRING:
            return ASN1DERValidateBitString(val, val_len, strict_der);
        case ASN1_TAG_NULL:
            return (val_len == 0u) ? ASN1_SUCCESS : set_err(ASN1_ERR_CORRUPT);
        case ASN1_TAG_OID:
            return ASN1DERValidateOID(val, val_len);
        case ASN1_TAG_RELATIVE_OID:
            return ASN1DERValidateRelativeOID(val, val_len);
        case ASN1_TAG_UTF8_STRING:
            return ASN1ValidateUTF8(val, val_len);
        case ASN1_TAG_IA5_STRING:
            return ASN1ValidateIA5String(val, val_len);
        case ASN1_TAG_PRINTABLE_STRING:
            return ASN1ValidatePrintableString(val, val_len);
        case ASN1_TAG_NUMERIC_STRING:
            return ASN1ValidateNumericString(val, val_len);
        case ASN1_TAG_VISIBLE_STRING:
            return ASN1ValidateVisibleString(val, val_len);
        case ASN1_TAG_BMP_STRING:
            return ASN1ValidateBMPString(val, val_len);
        case ASN1_TAG_UTC_TIME:
            return ASN1ValidateUTCTime(val, val_len, strict_der);
        case ASN1_TAG_GENERALIZED_TIME:
            return ASN1ValidateGeneralizedTime(val, val_len, strict_der);
        case ASN1_TAG_SEQUENCE:
        case ASN1_TAG_SET:
            /* SEQUENCE and SET must always be constructed (X.690 8.9/8.11). */
            return set_err(ASN1_ERR_BADTAG);
        default:
            return ASN1_SUCCESS;
    }
}

INTERNAL INT32 validate_tree_rec(
    const BYTE *buf,
    DWORD base_off,
    DWORD len,
    DWORD strict_der,
    DWORD depth,
    DWORD max_depth,
    INT32 parent_idx
) {
    DWORD pos = 0u;
    if (depth > max_depth) {
        return set_err(ASN1_ERR_LARGE);
    }

    while (pos < len) {
        BYTE cls = 0u, constructed = 0u, indef = 0u;
        DWORD tag_num = 0u, val_off = 0u, val_len = 0u, total_len = 0u;
        INT32 rc;
        INT32 my_idx = -1;

        rc = ASN1BERDecTLV(
            buf + pos,
            len - pos,
            &cls,
            &constructed,
            &tag_num,
            &val_off,
            &val_len,
            &total_len,
            &indef,
            strict_der
        );
        if (rc != ASN1_SUCCESS) {
            return rc;
        }

        if (cls == ASN1_CLASS_UNIVERSAL && tag_num == ASN1_TAG_EOC) {
            return set_err(ASN1_ERR_CORRUPT);
        }

        if (strict_der && cls == ASN1_CLASS_UNIVERSAL && constructed) {
            /* DER prohibits constructed encodings for string/primitive types. */
            switch (tag_num) {
                case ASN1_TAG_BOOLEAN:
                case ASN1_TAG_INTEGER:
                case ASN1_TAG_BIT_STRING:
                case ASN1_TAG_OCTET_STRING:
                case ASN1_TAG_NULL:
                case ASN1_TAG_OID:
                case ASN1_TAG_ENUMERATED:
                case ASN1_TAG_UTF8_STRING:
                case ASN1_TAG_RELATIVE_OID:
                case ASN1_TAG_NUMERIC_STRING:
                case ASN1_TAG_PRINTABLE_STRING:
                case ASN1_TAG_IA5_STRING:
                case ASN1_TAG_UTC_TIME:
                case ASN1_TAG_GENERALIZED_TIME:
                case ASN1_TAG_VISIBLE_STRING:
                case ASN1_TAG_BMP_STRING:
                    return set_err(ASN1_ERR_RULE);
                default:
                    break;
            }
        }

        if (g_node_count < ASN1_MAX_NODES) {
            my_idx = (INT32)g_node_count;
            g_nodes[g_node_count].cls = cls;
            g_nodes[g_node_count].constructed = constructed;
            g_nodes[g_node_count].indefinite = indef;
            g_nodes[g_node_count].depth = (BYTE)depth;
            g_nodes[g_node_count].tag_num = tag_num;
            g_nodes[g_node_count].header_off = base_off + pos;
            g_nodes[g_node_count].value_off = base_off + pos + val_off;
            g_nodes[g_node_count].value_len = val_len;
            g_nodes[g_node_count].total_len = total_len;
            g_nodes[g_node_count].parent_idx = parent_idx;
            g_node_count++;
        }

        if (constructed) {
            rc = validate_tree_rec(
                buf + pos + val_off,
                base_off + pos + val_off,
                val_len,
                strict_der,
                depth + 1u,
                max_depth,
                my_idx
            );
            if (rc != ASN1_SUCCESS) {
                return rc;
            }
        } else if (cls == ASN1_CLASS_UNIVERSAL) {
            rc = validate_universal_primitive(
                tag_num,
                buf + pos + val_off,
                val_len,
                strict_der
            );
            if (rc != ASN1_SUCCESS) {
                return rc;
            }
        }

        pos += total_len;
    }

    return set_err(ASN1_SUCCESS);
}

WASM_EXPORT INT32 ASN1ValidateTree(
    const BYTE *buf,
    DWORD len,
    DWORD rule_flags,
    DWORD max_depth,
    DWORD *out_node_count
) {
    DWORD strict_der;
    DWORD depth_lim;
    INT32 rc;

    if (!buf || len == 0u) {
        return set_err(ASN1_ERR_BADARGS);
    }
    strict_der = (rule_flags & ASN1_BER_RULE_DER) ? 1u : 0u;
    depth_lim = (max_depth == 0u || max_depth > ASN1_MAX_DEPTH) ? ASN1_MAX_DEPTH : max_depth;
    g_node_count = 0u;

    rc = validate_tree_rec(buf, 0u, len, strict_der, 0u, depth_lim, -1);
    if (out_node_count) {
        *out_node_count = g_node_count;
    }
    return rc;
}

WASM_EXPORT DWORD ASN1GetNodeCount(void) {
    return g_node_count;
}

/*
 * Node field selector:
 *   0 = cls, 1 = constructed, 2 = indefinite, 3 = depth,
 *   4 = tag_num, 5 = header_off, 6 = value_off, 7 = value_len,
 *   8 = total_len, 9 = parent_idx (as DWORD).
 */
WASM_EXPORT DWORD ASN1GetNodeField(DWORD idx, DWORD field) {
    const Asn1TlvNode *n;
    if (idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[idx];
    switch (field) {
        case 0u: return (DWORD)n->cls;
        case 1u: return (DWORD)n->constructed;
        case 2u: return (DWORD)n->indefinite;
        case 3u: return (DWORD)n->depth;
        case 4u: return n->tag_num;
        case 5u: return n->header_off;
        case 6u: return n->value_off;
        case 7u: return n->value_len;
        case 8u: return n->total_len;
        case 9u: return (DWORD)n->parent_idx;
        default: return 0u;
    }
}
