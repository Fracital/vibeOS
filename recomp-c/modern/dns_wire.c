/*
 * Modern DNS wire-format encoder and decoder ported to standalone C for
 * wasm32-freestanding (backing dnsapi.dll).
 *
 * Verified references and specifications:
 *   - IETF RFC 1035 (Domain Names - Implementation and Specification):
 *       Section 4.1.1: 12-byte header format
 *       Section 4.1.2: Question section format
 *       Section 4.1.3: Resource record format (A, NS, CNAME, PTR, MX, TXT)
 *       Section 4.1.4: Message compression (0xC0 14-bit pointers)
 *   - IETF RFC 2782 (DNS SRV RR, type 33)
 *   - IETF RFC 3596 (DNS Extensions to Support IP Version 6, AAAA type 28)
 *   - IETF RFC 4035 / RFC 3225 (AD, CD, and EDNS0 DO flags)
 *   - IETF RFC 6891 (Extension Mechanisms for DNS, EDNS(0) OPT type 41)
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

#define DW_ABI_VERSION          0x00010000u
#define DW_SCRATCH_SIZE         8192u

/* ---- Status / error codes ---- */

#define DW_OK                    0
#define DW_ERR_INVALID          -1
#define DW_ERR_BUFFER_SMALL     -2
#define DW_ERR_TRUNCATED        -3
#define DW_ERR_BAD_LABEL        -4
#define DW_ERR_NAME_TOO_LONG    -5
#define DW_ERR_PTR_LOOP         -6
#define DW_ERR_PTR_OOB          -7
#define DW_ERR_BAD_TYPE         -8
#define DW_ERR_BAD_RDATA        -9
#define DW_ERR_BAD_OPT          -10
#define DW_ERR_MULTIPLE_OPT     -11
#define DW_ERR_BAD_HEADER       -12
#define DW_ERR_BAD_COUNT        -13
#define DW_ERR_NOT_FOUND        -14
#define DW_ERR_BAD_CHAR         -15

/* ---- RFC 1035 / RFC 3596 / RFC 6891 constants ---- */

#define DW_HEADER_LEN           12u
#define DW_MAX_LABEL_LEN        63u
#define DW_MAX_NAME_LEN         255u
#define DW_MAX_POINTER_JUMPS    16u
#define DW_MAX_POINTER_OFFSET   0x3FFFu
#define DW_MAX_VISITED_OFFSETS  64u
#define DW_BITSET_BYTES         64u     /* tracks offsets 0..511 in O(1) */
#define DW_MAX_COMP_ENTRIES     128u
#define DW_MIN_EDNS_PAYLOAD     512u
#define DW_DEFAULT_EDNS_PAYLOAD 1232u

/* Header flag bits (network byte order 16-bit word) */
#define DW_FLAG_QR              0x8000u
#define DW_FLAG_OPCODE_MASK     0x7800u
#define DW_FLAG_OPCODE_SHIFT    11u
#define DW_FLAG_AA              0x0400u
#define DW_FLAG_TC              0x0200u
#define DW_FLAG_RD              0x0100u
#define DW_FLAG_RA              0x0080u
#define DW_FLAG_Z               0x0040u
#define DW_FLAG_AD              0x0020u
#define DW_FLAG_CD              0x0010u
#define DW_FLAG_RCODE_MASK      0x000Fu

/* EDNS0 TTL flag bits (RFC 3225 / RFC 6891) */
#define DW_EDNS_FLAG_DO         0x8000u

/* Opcodes */
#define DW_OPCODE_QUERY         0u
#define DW_OPCODE_IQUERY        1u
#define DW_OPCODE_STATUS        2u
#define DW_OPCODE_NOTIFY        4u
#define DW_OPCODE_UPDATE        5u

/* RCODEs */
#define DW_RCODE_NOERROR        0u
#define DW_RCODE_FORMERR        1u
#define DW_RCODE_SERVFAIL       2u
#define DW_RCODE_NXDOMAIN       3u
#define DW_RCODE_NOTIMP         4u
#define DW_RCODE_REFUSED        5u

/* RR types */
#define DW_TYPE_A               1u
#define DW_TYPE_NS              2u
#define DW_TYPE_CNAME           5u
#define DW_TYPE_PTR             12u
#define DW_TYPE_MX              15u
#define DW_TYPE_TXT             16u
#define DW_TYPE_AAAA            28u
#define DW_TYPE_SRV             33u
#define DW_TYPE_OPT             41u
#define DW_TYPE_ANY             255u

/* Classes */
#define DW_CLASS_IN             1u
#define DW_CLASS_CH             3u
#define DW_CLASS_HS             4u
#define DW_CLASS_ANY            255u

/* Walker sections */
#define DW_SEC_QUESTION         0u
#define DW_SEC_ANSWER           1u
#define DW_SEC_AUTHORITY        2u
#define DW_SEC_ADDITIONAL       3u
#define DW_SEC_DONE             4u

/* ---- Public structs (explicit fixed-width fields) ---- */

typedef struct DwHeader {
    WORD id;
    BYTE qr;
    BYTE opcode;
    BYTE aa;
    BYTE tc;
    BYTE rd;
    BYTE ra;
    BYTE z;
    BYTE ad;
    BYTE cd;
    BYTE rcode;
    WORD qdcount;
    WORD ancount;
    WORD nscount;
    WORD arcount;
} DwHeader;

typedef struct DwWalker {
    DWORD msg_len;
    DWORD offset;
    DWORD section;
    DWORD remaining;
    WORD qdcount;
    WORD ancount;
    WORD nscount;
    WORD arcount;
    DWORD opt_seen;
    DWORD header_valid;
} DwWalker;

/* ---- Compression table entry ---- */

typedef struct DwCompEntry {
    DWORD offset;
    DWORD suffix_len;
    BYTE suffix[DW_MAX_NAME_LEN];
} DwCompEntry;

/* ---- Static pools (zero heap, zero large stack frames) ---- */

static BYTE g_scratch[DW_SCRATCH_SIZE];
static BYTE g_visited_bits[DW_BITSET_BYTES];
static DWORD g_visited_list[DW_MAX_VISITED_OFFSETS];
static BYTE g_tmp_name[DW_MAX_NAME_LEN + 1u];
static BYTE g_tmp_name_b[DW_MAX_NAME_LEN + 1u];
static BYTE g_tmp_wire[DW_MAX_NAME_LEN + 1u];
static DwCompEntry g_comp_table[DW_MAX_COMP_ENTRIES];
static DWORD g_comp_count;

/* ---- Freestanding memory and byte helpers (no libc imports) ---- */

INTERNAL void dw_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void dw_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        d[i] = src[i];
    }
}

INTERNAL BYTE dw_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL WORD dw_read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL void dw_write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD dw_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void dw_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL int dw_is_valid_label_char(BYTE c) {
    /* RFC 1035 / SRV / TXT-less hostnames: printable ASCII excluding space and dot. */
    return (c >= 0x21u && c <= 0x7Eu && c != (BYTE)'.');
}

INTERNAL void dw_visited_clear(void) {
    dw_zero(g_visited_bits, DW_BITSET_BYTES);
}

INTERNAL int dw_visited_add(DWORD offset, DWORD *list_count) {
    DWORD i;
    if (offset < (DW_BITSET_BYTES * 8u)) {
        DWORD byte_idx = offset >> 3;
        BYTE mask = (BYTE)(1u << (offset & 7u));
        if ((g_visited_bits[byte_idx] & mask) != 0u) {
            return 0;
        }
        g_visited_bits[byte_idx] |= mask;
        return 1;
    }
    for (i = 0u; i < *list_count; ++i) {
        if (g_visited_list[i] == offset) {
            return 0;
        }
    }
    if (*list_count >= DW_MAX_VISITED_OFFSETS) {
        return 0;
    }
    g_visited_list[*list_count] = offset;
    *list_count += 1u;
    return 1;
}

/* ---- Module exports ---- */

WASM_EXPORT DWORD dw_abi_version(void) {
    return DW_ABI_VERSION;
}

WASM_EXPORT BYTE *dw_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD dw_scratch_size(void) {
    return DW_SCRATCH_SIZE;
}

WASM_EXPORT void dw_reset(void) {
    g_comp_count = 0u;
    dw_zero(g_scratch, DW_SCRATCH_SIZE);
    dw_visited_clear();
}

WASM_EXPORT const BYTE *dw_strerror(LONG code) {
    switch (code) {
        case DW_OK:                return (const BYTE *)"OK";
        case DW_ERR_INVALID:       return (const BYTE *)"Invalid argument";
        case DW_ERR_BUFFER_SMALL:  return (const BYTE *)"Buffer too small";
        case DW_ERR_TRUNCATED:     return (const BYTE *)"Truncated message";
        case DW_ERR_BAD_LABEL:     return (const BYTE *)"Invalid DNS label";
        case DW_ERR_NAME_TOO_LONG: return (const BYTE *)"DNS name exceeds 255 octets";
        case DW_ERR_PTR_LOOP:      return (const BYTE *)"Compression pointer loop or forward jump";
        case DW_ERR_PTR_OOB:       return (const BYTE *)"Compression pointer out of bounds";
        case DW_ERR_BAD_TYPE:      return (const BYTE *)"Invalid or unsupported RR type";
        case DW_ERR_BAD_RDATA:     return (const BYTE *)"Malformed RR RDATA";
        case DW_ERR_BAD_OPT:       return (const BYTE *)"Malformed EDNS0 OPT record";
        case DW_ERR_MULTIPLE_OPT:  return (const BYTE *)"Multiple EDNS0 OPT records";
        case DW_ERR_BAD_HEADER:    return (const BYTE *)"Invalid DNS header";
        case DW_ERR_BAD_COUNT:     return (const BYTE *)"Invalid section count";
        case DW_ERR_NOT_FOUND:     return (const BYTE *)"Entry not found";
        case DW_ERR_BAD_CHAR:      return (const BYTE *)"Invalid character";
        default:                   return (const BYTE *)"Unknown DNS wire error";
    }
}

/* ---- 12-byte DNS Header pack / unpack ---- */

WASM_EXPORT DWORD dw_header_size(void) {
    return (DWORD)sizeof(DwHeader);
}

WASM_EXPORT LONG dw_header_pack_fields(
    WORD id,
    BYTE qr,
    BYTE opcode,
    BYTE aa,
    BYTE tc,
    BYTE rd,
    BYTE ra,
    BYTE z,
    BYTE ad,
    BYTE cd,
    BYTE rcode,
    WORD qdcount,
    WORD ancount,
    WORD nscount,
    WORD arcount,
    BYTE *out,
    DWORD out_cap
) {
    WORD flags = 0u;
    if (out == NULL) {
        return DW_ERR_INVALID;
    }
    if (out_cap < DW_HEADER_LEN) {
        return DW_ERR_BUFFER_SMALL;
    }
    if (opcode > 15u || rcode > 15u) {
        return DW_ERR_BAD_HEADER;
    }
    if (qr) {
        flags |= DW_FLAG_QR;
    }
    flags |= (WORD)(((WORD)opcode << DW_FLAG_OPCODE_SHIFT) & DW_FLAG_OPCODE_MASK);
    if (aa) {
        flags |= DW_FLAG_AA;
    }
    if (tc) {
        flags |= DW_FLAG_TC;
    }
    if (rd) {
        flags |= DW_FLAG_RD;
    }
    if (ra) {
        flags |= DW_FLAG_RA;
    }
    if (z) {
        flags |= DW_FLAG_Z;
    }
    if (ad) {
        flags |= DW_FLAG_AD;
    }
    if (cd) {
        flags |= DW_FLAG_CD;
    }
    flags |= (WORD)(rcode & DW_FLAG_RCODE_MASK);

    dw_write_be16(out + 0u, id);
    dw_write_be16(out + 2u, flags);
    dw_write_be16(out + 4u, qdcount);
    dw_write_be16(out + 6u, ancount);
    dw_write_be16(out + 8u, nscount);
    dw_write_be16(out + 10u, arcount);
    return (LONG)DW_HEADER_LEN;
}

WASM_EXPORT LONG dw_header_pack(const DwHeader *hdr, BYTE *out, DWORD out_cap) {
    if (hdr == NULL) {
        return DW_ERR_INVALID;
    }
    return dw_header_pack_fields(
        hdr->id, hdr->qr, hdr->opcode, hdr->aa, hdr->tc,
        hdr->rd, hdr->ra, hdr->z, hdr->ad, hdr->cd, hdr->rcode,
        hdr->qdcount, hdr->ancount, hdr->nscount, hdr->arcount,
        out, out_cap
    );
}

WASM_EXPORT LONG dw_header_unpack(const BYTE *msg, DWORD msg_len, DwHeader *out) {
    WORD flags;
    if (msg == NULL || out == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    flags = dw_read_be16(msg + 2u);
    out->id      = dw_read_be16(msg + 0u);
    out->qr      = (BYTE)((flags & DW_FLAG_QR) ? 1u : 0u);
    out->opcode  = (BYTE)((flags & DW_FLAG_OPCODE_MASK) >> DW_FLAG_OPCODE_SHIFT);
    out->aa      = (BYTE)((flags & DW_FLAG_AA) ? 1u : 0u);
    out->tc      = (BYTE)((flags & DW_FLAG_TC) ? 1u : 0u);
    out->rd      = (BYTE)((flags & DW_FLAG_RD) ? 1u : 0u);
    out->ra      = (BYTE)((flags & DW_FLAG_RA) ? 1u : 0u);
    out->z       = (BYTE)((flags & DW_FLAG_Z) ? 1u : 0u);
    out->ad      = (BYTE)((flags & DW_FLAG_AD) ? 1u : 0u);
    out->cd      = (BYTE)((flags & DW_FLAG_CD) ? 1u : 0u);
    out->rcode   = (BYTE)(flags & DW_FLAG_RCODE_MASK);
    out->qdcount = dw_read_be16(msg + 4u);
    out->ancount = dw_read_be16(msg + 6u);
    out->nscount = dw_read_be16(msg + 8u);
    out->arcount = dw_read_be16(msg + 10u);
    return (LONG)DW_HEADER_LEN;
}

WASM_EXPORT LONG dw_header_get_id(const BYTE *msg, DWORD msg_len) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    return (LONG)dw_read_be16(msg + 0u);
}

WASM_EXPORT LONG dw_header_set_id(BYTE *msg, DWORD msg_len, WORD id) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    dw_write_be16(msg + 0u, id);
    return DW_OK;
}

WASM_EXPORT LONG dw_header_get_flags(const BYTE *msg, DWORD msg_len) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    return (LONG)dw_read_be16(msg + 2u);
}

WASM_EXPORT LONG dw_header_set_flags(BYTE *msg, DWORD msg_len, WORD flags) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    dw_write_be16(msg + 2u, flags);
    return DW_OK;
}

WASM_EXPORT LONG dw_header_get_counts(
    const BYTE *msg,
    DWORD msg_len,
    WORD *out_qd,
    WORD *out_an,
    WORD *out_ns,
    WORD *out_ar
) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    if (out_qd != NULL) { *out_qd = dw_read_be16(msg + 4u); }
    if (out_an != NULL) { *out_an = dw_read_be16(msg + 6u); }
    if (out_ns != NULL) { *out_ns = dw_read_be16(msg + 8u); }
    if (out_ar != NULL) { *out_ar = dw_read_be16(msg + 10u); }
    return DW_OK;
}

WASM_EXPORT LONG dw_header_set_counts(
    BYTE *msg,
    DWORD msg_len,
    WORD qd,
    WORD an,
    WORD ns,
    WORD ar
) {
    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    dw_write_be16(msg + 4u, qd);
    dw_write_be16(msg + 6u, an);
    dw_write_be16(msg + 8u, ns);
    dw_write_be16(msg + 10u, ar);
    return DW_OK;
}

/* ---- Domain name label encode / decode with 0xC0 compression ---- */

WASM_EXPORT LONG dw_name_encode(
    const BYTE *text,
    DWORD text_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_written
) {
    DWORD i = 0u;
    DWORD pos = 0u;
    DWORD label_start;
    DWORD label_len;

    if (out == NULL || (text == NULL && text_len > 0u)) {
        return DW_ERR_INVALID;
    }

    /* Root domain: "" or "." -> single 0x00 terminator */
    if (text_len == 0u || (text_len == 1u && text[0] == (BYTE)'.')) {
        if (out_cap < 1u) {
            return DW_ERR_BUFFER_SMALL;
        }
        out[0] = 0u;
        if (out_written != NULL) {
            *out_written = 1u;
        }
        return DW_OK;
    }

    /* Reject leading dot for non-root names (e.g. ".example.com") */
    if (text[0] == (BYTE)'.') {
        return DW_ERR_BAD_LABEL;
    }

    while (i < text_len) {
        label_start = i;
        while (i < text_len && text[i] != (BYTE)'.') {
            if (!dw_is_valid_label_char(text[i])) {
                return DW_ERR_BAD_CHAR;
            }
            i += 1u;
        }
        label_len = i - label_start;
        if (label_len == 0u) {
            /* Consecutive dots ("a..b") are invalid */
            return DW_ERR_BAD_LABEL;
        }
        if (label_len > DW_MAX_LABEL_LEN) {
            return DW_ERR_BAD_LABEL;
        }
        /* Reserve room for length byte, label bytes, and eventual trailing 0x00 */
        if (pos + 1u + label_len + 1u > DW_MAX_NAME_LEN) {
            return DW_ERR_NAME_TOO_LONG;
        }
        if (pos + 1u + label_len + 1u > out_cap) {
            return DW_ERR_BUFFER_SMALL;
        }
        out[pos] = (BYTE)label_len;
        dw_copy(out + pos + 1u, text + label_start, label_len);
        pos += 1u + label_len;

        if (i < text_len && text[i] == (BYTE)'.') {
            i += 1u;
            /* A single trailing dot is permitted and terminates the name */
        }
    }

    if (pos + 1u > DW_MAX_NAME_LEN) {
        return DW_ERR_NAME_TOO_LONG;
    }
    if (pos + 1u > out_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    out[pos] = 0u;
    pos += 1u;

    if (out_written != NULL) {
        *out_written = pos;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_name_decode(
    const BYTE *msg,
    DWORD msg_len,
    DWORD offset,
    BYTE *out_text,
    DWORD out_cap,
    DWORD *out_text_len,
    DWORD *out_next_offset
) {
    DWORD cur = offset;
    DWORD end_offset = 0u;
    DWORD jumped = 0u;
    DWORD jump_count = 0u;
    DWORD visited_count = 0u;
    DWORD wire_len = 0u;
    DWORD text_pos = 0u;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (offset >= msg_len) {
        return DW_ERR_TRUNCATED;
    }

    dw_visited_clear();

    for (;;) {
        BYTE len_byte;
        if (cur >= msg_len) {
            return DW_ERR_TRUNCATED;
        }
        len_byte = msg[cur];

        if (len_byte == 0u) {
            wire_len += 1u;
            if (wire_len > DW_MAX_NAME_LEN) {
                return DW_ERR_NAME_TOO_LONG;
            }
            if (!jumped) {
                end_offset = cur + 1u;
            }
            break;
        }

        if ((len_byte & 0xC0u) == 0xC0u) {
            DWORD ptr;
            if (cur + 1u >= msg_len) {
                return DW_ERR_TRUNCATED;
            }
            ptr = (((DWORD)(len_byte & 0x3Fu)) << 8) | (DWORD)msg[cur + 1u];

            if (!jumped) {
                end_offset = cur + 2u;
                jumped = 1u;
            }
            if (ptr >= msg_len) {
                return DW_ERR_PTR_OOB;
            }
            /* RFC 1035 Section 4.1.4: pointer must refer to a prior occurrence.
             * Rejecting self-pointers and forward jumps eliminates cycles; the
             * visited set and jump cap provide defense in depth. */
            if (ptr >= cur) {
                return DW_ERR_PTR_LOOP;
            }
            jump_count += 1u;
            if (jump_count > DW_MAX_POINTER_JUMPS) {
                return DW_ERR_PTR_LOOP;
            }
            if (!dw_visited_add(cur, &visited_count) ||
                !dw_visited_add(ptr, &visited_count)) {
                return DW_ERR_PTR_LOOP;
            }
            cur = ptr;
            continue;
        }

        if ((len_byte & 0xC0u) != 0u) {
            /* Reserved label types 01xxxxxx (extended) and 10xxxxxx */
            return DW_ERR_BAD_LABEL;
        }

        if (len_byte > DW_MAX_LABEL_LEN) {
            return DW_ERR_BAD_LABEL;
        }
        if (cur + 1u + (DWORD)len_byte > msg_len) {
            return DW_ERR_TRUNCATED;
        }

        /* Track expanded uncompressed wire length (length byte + label bytes) */
        wire_len += 1u + (DWORD)len_byte;
        /* Must still leave 1 byte for the terminating zero octet */
        if (wire_len + 1u > DW_MAX_NAME_LEN) {
            return DW_ERR_NAME_TOO_LONG;
        }

        if (out_text != NULL) {
            if (text_pos > 0u) {
                if (text_pos + 1u > out_cap) {
                    return DW_ERR_BUFFER_SMALL;
                }
                out_text[text_pos] = (BYTE)'.';
                text_pos += 1u;
            }
            if (text_pos + (DWORD)len_byte > out_cap) {
                return DW_ERR_BUFFER_SMALL;
            }
            dw_copy(out_text + text_pos, msg + cur + 1u, (DWORD)len_byte);
        } else {
            if (text_pos > 0u) {
                text_pos += 1u;
            }
        }
        text_pos += (DWORD)len_byte;
        cur += 1u + (DWORD)len_byte;
    }

    /* NUL-terminate if space permits (not counted in out_text_len) */
    if (out_text != NULL && text_pos < out_cap) {
        out_text[text_pos] = 0u;
    }
    if (out_text_len != NULL) {
        *out_text_len = text_pos;
    }
    if (out_next_offset != NULL) {
        *out_next_offset = end_offset;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_name_skip(
    const BYTE *msg,
    DWORD msg_len,
    DWORD offset,
    DWORD *out_next_offset
) {
    return dw_name_decode(msg, msg_len, offset, NULL, 0u, NULL, out_next_offset);
}

/* ---- Compression table for encoding names with 0xC0 pointers ---- */

WASM_EXPORT void dw_comp_reset(void) {
    g_comp_count = 0u;
}

WASM_EXPORT DWORD dw_comp_count(void) {
    return g_comp_count;
}

INTERNAL int dw_wire_suffix_eq_ci(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i = 0u;
    while (i < len) {
        BYTE la = a[i];
        BYTE lb = b[i];
        DWORD j;
        if (la != lb) {
            return 0;
        }
        if (la == 0u) {
            return (i + 1u == len);
        }
        if (i + 1u + (DWORD)la > len) {
            return 0;
        }
        for (j = 0u; j < (DWORD)la; ++j) {
            if (dw_ascii_lower(a[i + 1u + j]) != dw_ascii_lower(b[i + 1u + j])) {
                return 0;
            }
        }
        i += 1u + (DWORD)la;
    }
    return 1;
}

INTERNAL LONG dw_comp_find(const BYTE *suffix, DWORD suffix_len, DWORD *out_offset) {
    DWORD i;
    for (i = 0u; i < g_comp_count; ++i) {
        if (g_comp_table[i].suffix_len == suffix_len) {
            if (dw_wire_suffix_eq_ci(g_comp_table[i].suffix, suffix, suffix_len)) {
                *out_offset = g_comp_table[i].offset;
                return 1;
            }
        }
    }
    return 0;
}

INTERNAL void dw_comp_add(DWORD offset, const BYTE *suffix, DWORD suffix_len) {
    if (offset > DW_MAX_POINTER_OFFSET) {
        return;
    }
    if (suffix_len <= 1u || suffix_len > DW_MAX_NAME_LEN) {
        return;
    }
    if (g_comp_count >= DW_MAX_COMP_ENTRIES) {
        return;
    }
    g_comp_table[g_comp_count].offset = offset;
    g_comp_table[g_comp_count].suffix_len = suffix_len;
    dw_copy(g_comp_table[g_comp_count].suffix, suffix, suffix_len);
    g_comp_count += 1u;
}

WASM_EXPORT LONG dw_name_encode_compressed(
    BYTE *msg,
    DWORD msg_cap,
    DWORD write_pos,
    const BYTE *text,
    DWORD text_len,
    DWORD *out_next
) {
    DWORD wire_len = 0u;
    DWORD i = 0u;
    DWORD pos = write_pos;
    LONG rc;

    if (msg == NULL || (text == NULL && text_len > 0u)) {
        return DW_ERR_INVALID;
    }
    rc = dw_name_encode(text, text_len, g_tmp_wire, sizeof(g_tmp_wire), &wire_len);
    if (rc != DW_OK) {
        return rc;
    }

    while (i < wire_len) {
        DWORD rem = wire_len - i;
        DWORD match_off = 0u;
        BYTE l;

        if (rem == 1u && g_tmp_wire[i] == 0u) {
            if (pos + 1u > msg_cap) {
                return DW_ERR_BUFFER_SMALL;
            }
            msg[pos] = 0u;
            pos += 1u;
            break;
        }

        if (dw_comp_find(g_tmp_wire + i, rem, &match_off) && match_off < pos) {
            if (pos + 2u > msg_cap) {
                return DW_ERR_BUFFER_SMALL;
            }
            msg[pos] = (BYTE)(0xC0u | ((match_off >> 8) & 0x3Fu));
            msg[pos + 1u] = (BYTE)(match_off & 0xFFu);
            pos += 2u;
            if (out_next != NULL) {
                *out_next = pos;
            }
            return DW_OK;
        }

        dw_comp_add(pos, g_tmp_wire + i, rem);

        l = g_tmp_wire[i];
        if (pos + 1u + (DWORD)l > msg_cap) {
            return DW_ERR_BUFFER_SMALL;
        }
        msg[pos] = l;
        dw_copy(msg + pos + 1u, g_tmp_wire + i + 1u, (DWORD)l);
        pos += 1u + (DWORD)l;
        i += 1u + (DWORD)l;
    }

    if (out_next != NULL) {
        *out_next = pos;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_name_equal_ci(
    const BYTE *msg,
    DWORD msg_len,
    DWORD off_a,
    DWORD off_b
) {
    DWORD len_a = 0u;
    DWORD len_b = 0u;
    DWORD i;
    LONG rc;

    rc = dw_name_decode(msg, msg_len, off_a, g_tmp_name, sizeof(g_tmp_name), &len_a, NULL);
    if (rc != DW_OK) {
        return rc;
    }
    rc = dw_name_decode(msg, msg_len, off_b, g_tmp_name_b, sizeof(g_tmp_name_b), &len_b, NULL);
    if (rc != DW_OK) {
        return rc;
    }
    if (len_a != len_b) {
        return 0;
    }
    for (i = 0u; i < len_a; ++i) {
        if (dw_ascii_lower(g_tmp_name[i]) != dw_ascii_lower(g_tmp_name_b[i])) {
            return 0;
        }
    }
    return 1;
}

/* ---- Question section encode / decode ---- */

WASM_EXPORT LONG dw_question_encode(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    WORD qtype,
    WORD qclass,
    DWORD *out_next
) {
    DWORD next = pos;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (pos > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    rc = dw_name_encode_compressed(msg, msg_cap, pos, name, name_len, &next);
    if (rc != DW_OK) {
        return rc;
    }
    if (next + 4u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_write_be16(msg + next, qtype);
    dw_write_be16(msg + next + 2u, qclass);
    next += 4u;
    if (out_next != NULL) {
        *out_next = next;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_question_decode(
    const BYTE *msg,
    DWORD msg_len,
    DWORD offset,
    BYTE *out_name,
    DWORD out_name_cap,
    DWORD *out_name_len,
    WORD *out_qtype,
    WORD *out_qclass,
    DWORD *out_next
) {
    DWORD next = 0u;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    rc = dw_name_decode(msg, msg_len, offset, out_name, out_name_cap, out_name_len, &next);
    if (rc != DW_OK) {
        return rc;
    }
    if (next + 4u > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    if (out_qtype != NULL) {
        *out_qtype = dw_read_be16(msg + next);
    }
    if (out_qclass != NULL) {
        *out_qclass = dw_read_be16(msg + next + 2u);
    }
    if (out_next != NULL) {
        *out_next = next + 4u;
    }
    return DW_OK;
}

/* ---- Resource Record header encode / decode ---- */

INTERNAL LONG dw_rr_header_encode_mode(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD use_comp,
    WORD rtype,
    WORD rclass,
    DWORD ttl,
    WORD rdlength,
    DWORD *out_rdata_offset
) {
    DWORD next = pos;
    DWORD written = 0u;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (pos > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    if (use_comp) {
        rc = dw_name_encode_compressed(msg, msg_cap, pos, name, name_len, &next);
    } else {
        rc = dw_name_encode(name, name_len, msg + pos, msg_cap - pos, &written);
        next = pos + written;
    }
    if (rc != DW_OK) {
        return rc;
    }
    if (next + 10u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_write_be16(msg + next + 0u, rtype);
    dw_write_be16(msg + next + 2u, rclass);
    dw_write_be32(msg + next + 4u, ttl);
    dw_write_be16(msg + next + 8u, rdlength);
    if (out_rdata_offset != NULL) {
        *out_rdata_offset = next + 10u;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_header_encode(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    WORD rtype,
    WORD rclass,
    DWORD ttl,
    WORD rdlength,
    DWORD *out_rdata_offset
) {
    return dw_rr_header_encode_mode(
        msg, msg_cap, pos, name, name_len, 1u, rtype, rclass, ttl, rdlength, out_rdata_offset
    );
}

WASM_EXPORT LONG dw_rr_header_decode(
    const BYTE *msg,
    DWORD msg_len,
    DWORD offset,
    BYTE *out_name,
    DWORD out_name_cap,
    DWORD *out_name_len,
    WORD *out_rtype,
    WORD *out_rclass,
    DWORD *out_ttl,
    DWORD *out_rdata_off,
    WORD *out_rdlen,
    DWORD *out_next
) {
    DWORD after_name = 0u;
    WORD rdlen;
    DWORD rdata_off;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    rc = dw_name_decode(msg, msg_len, offset, out_name, out_name_cap, out_name_len, &after_name);
    if (rc != DW_OK) {
        return rc;
    }
    if (after_name + 10u > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    rdlen = dw_read_be16(msg + after_name + 8u);
    rdata_off = after_name + 10u;
    if (rdata_off + (DWORD)rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    if (out_rtype != NULL) { *out_rtype = dw_read_be16(msg + after_name + 0u); }
    if (out_rclass != NULL) { *out_rclass = dw_read_be16(msg + after_name + 2u); }
    if (out_ttl != NULL) { *out_ttl = dw_read_be32(msg + after_name + 4u); }
    if (out_rdata_off != NULL) { *out_rdata_off = rdata_off; }
    if (out_rdlen != NULL) { *out_rdlen = rdlen; }
    if (out_next != NULL) { *out_next = rdata_off + (DWORD)rdlen; }
    return DW_OK;
}

/* ---- RR writers: A, NS, CNAME, PTR, MX, TXT, AAAA, SRV, OPT EDNS0 ---- */

WASM_EXPORT LONG dw_rr_write_a(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    const BYTE *ipv4_4,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    LONG rc;
    if (ipv4_4 == NULL) {
        return DW_ERR_INVALID;
    }
    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_A, DW_CLASS_IN, ttl, 4u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    if (rdata_off + 4u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_copy(msg + rdata_off, ipv4_4, 4u);
    if (out_next != NULL) {
        *out_next = rdata_off + 4u;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_aaaa(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    const BYTE *ipv6_16,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    LONG rc;
    if (ipv6_16 == NULL) {
        return DW_ERR_INVALID;
    }
    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_AAAA, DW_CLASS_IN, ttl, 16u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    if (rdata_off + 16u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_copy(msg + rdata_off, ipv6_16, 16u);
    if (out_next != NULL) {
        *out_next = rdata_off + 16u;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_name_rr(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    WORD rtype,
    DWORD ttl,
    const BYTE *target,
    DWORD target_len,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    DWORD rdata_end = 0u;
    DWORD rdlen;
    LONG rc;

    if (rtype != DW_TYPE_NS && rtype != DW_TYPE_CNAME && rtype != DW_TYPE_PTR) {
        return DW_ERR_BAD_TYPE;
    }
    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, rtype, DW_CLASS_IN, ttl, 0u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    rc = dw_name_encode_compressed(msg, msg_cap, rdata_off, target, target_len, &rdata_end);
    if (rc != DW_OK) {
        return rc;
    }
    rdlen = rdata_end - rdata_off;
    if (rdlen > 0xFFFFu) {
        return DW_ERR_BAD_RDATA;
    }
    dw_write_be16(msg + rdata_off - 2u, (WORD)rdlen);
    if (out_next != NULL) {
        *out_next = rdata_end;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_ns(
    BYTE *msg, DWORD msg_cap, DWORD pos,
    const BYTE *name, DWORD name_len, DWORD ttl,
    const BYTE *target, DWORD target_len, DWORD *out_next
) {
    return dw_rr_write_name_rr(msg, msg_cap, pos, name, name_len, DW_TYPE_NS, ttl, target, target_len, out_next);
}

WASM_EXPORT LONG dw_rr_write_cname(
    BYTE *msg, DWORD msg_cap, DWORD pos,
    const BYTE *name, DWORD name_len, DWORD ttl,
    const BYTE *target, DWORD target_len, DWORD *out_next
) {
    return dw_rr_write_name_rr(msg, msg_cap, pos, name, name_len, DW_TYPE_CNAME, ttl, target, target_len, out_next);
}

WASM_EXPORT LONG dw_rr_write_ptr(
    BYTE *msg, DWORD msg_cap, DWORD pos,
    const BYTE *name, DWORD name_len, DWORD ttl,
    const BYTE *target, DWORD target_len, DWORD *out_next
) {
    return dw_rr_write_name_rr(msg, msg_cap, pos, name, name_len, DW_TYPE_PTR, ttl, target, target_len, out_next);
}

WASM_EXPORT LONG dw_rr_write_mx(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    WORD preference,
    const BYTE *exchange,
    DWORD exchange_len,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    DWORD rdata_end = 0u;
    DWORD rdlen;
    LONG rc;

    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_MX, DW_CLASS_IN, ttl, 0u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    if (rdata_off + 2u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_write_be16(msg + rdata_off, preference);
    rc = dw_name_encode_compressed(msg, msg_cap, rdata_off + 2u, exchange, exchange_len, &rdata_end);
    if (rc != DW_OK) {
        return rc;
    }
    rdlen = rdata_end - rdata_off;
    if (rdlen > 0xFFFFu) {
        return DW_ERR_BAD_RDATA;
    }
    dw_write_be16(msg + rdata_off - 2u, (WORD)rdlen);
    if (out_next != NULL) {
        *out_next = rdata_end;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_txt(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    const BYTE *txt,
    DWORD txt_len,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    DWORD cur;
    DWORD rem;
    DWORD offset = 0u;
    DWORD rdlen;
    LONG rc;

    if (txt == NULL && txt_len > 0u) {
        return DW_ERR_INVALID;
    }
    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_TXT, DW_CLASS_IN, ttl, 0u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    cur = rdata_off;
    if (txt_len == 0u) {
        if (cur + 1u > msg_cap) {
            return DW_ERR_BUFFER_SMALL;
        }
        msg[cur] = 0u;
        cur += 1u;
    } else {
        rem = txt_len;
        while (rem > 0u) {
            DWORD chunk = rem > 255u ? 255u : rem;
            if (cur + 1u + chunk > msg_cap) {
                return DW_ERR_BUFFER_SMALL;
            }
            msg[cur] = (BYTE)chunk;
            dw_copy(msg + cur + 1u, txt + offset, chunk);
            cur += 1u + chunk;
            offset += chunk;
            rem -= chunk;
        }
    }
    rdlen = cur - rdata_off;
    if (rdlen > 0xFFFFu) {
        return DW_ERR_BAD_RDATA;
    }
    dw_write_be16(msg + rdata_off - 2u, (WORD)rdlen);
    if (out_next != NULL) {
        *out_next = cur;
    }
    return DW_OK;
}

INTERNAL LONG dw_validate_txt_rdata(const BYTE *rdata, DWORD rdlen, DWORD *out_str_count) {
    DWORD p = 0u;
    DWORD count = 0u;
    if (rdlen == 0u) {
        return DW_ERR_BAD_RDATA;
    }
    while (p < rdlen) {
        DWORD slen = (DWORD)rdata[p];
        if (p + 1u + slen > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        p += 1u + slen;
        count += 1u;
    }
    if (out_str_count != NULL) {
        *out_str_count = count;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_txt_raw(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    const BYTE *rdata,
    DWORD rdlen,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    LONG rc;

    if (rdata == NULL || rdlen > 0xFFFFu) {
        return DW_ERR_INVALID;
    }
    rc = dw_validate_txt_rdata(rdata, rdlen, NULL);
    if (rc != DW_OK) {
        return rc;
    }
    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_TXT, DW_CLASS_IN, ttl, (WORD)rdlen, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    if (rdata_off + rdlen > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_copy(msg + rdata_off, rdata, rdlen);
    if (out_next != NULL) {
        *out_next = rdata_off + rdlen;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_srv(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    const BYTE *name,
    DWORD name_len,
    DWORD ttl,
    WORD priority,
    WORD weight,
    WORD port,
    const BYTE *target,
    DWORD target_len,
    DWORD *out_next
) {
    DWORD rdata_off = 0u;
    DWORD target_written = 0u;
    DWORD rdlen;
    LONG rc;

    rc = dw_rr_header_encode(msg, msg_cap, pos, name, name_len, DW_TYPE_SRV, DW_CLASS_IN, ttl, 0u, &rdata_off);
    if (rc != DW_OK) {
        return rc;
    }
    if (rdata_off + 6u > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_write_be16(msg + rdata_off + 0u, priority);
    dw_write_be16(msg + rdata_off + 2u, weight);
    dw_write_be16(msg + rdata_off + 4u, port);
    /* RFC 2782: SRV target MUST NOT be compressed. */
    rc = dw_name_encode(target, target_len, msg + rdata_off + 6u, msg_cap - (rdata_off + 6u), &target_written);
    if (rc != DW_OK) {
        return rc;
    }
    rdlen = 6u + target_written;
    if (rdlen > 0xFFFFu) {
        return DW_ERR_BAD_RDATA;
    }
    dw_write_be16(msg + rdata_off - 2u, (WORD)rdlen);
    if (out_next != NULL) {
        *out_next = rdata_off + rdlen;
    }
    return DW_OK;
}

INTERNAL LONG dw_validate_opt_rdata(const BYTE *rdata, DWORD rdlen, DWORD *out_opt_count) {
    DWORD p = 0u;
    DWORD count = 0u;
    while (p < rdlen) {
        DWORD opt_len;
        if (p + 4u > rdlen) {
            return DW_ERR_BAD_OPT;
        }
        opt_len = (DWORD)dw_read_be16(rdata + p + 2u);
        if (p + 4u + opt_len > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        p += 4u + opt_len;
        count += 1u;
    }
    if (out_opt_count != NULL) {
        *out_opt_count = count;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_write_opt(
    BYTE *msg,
    DWORD msg_cap,
    DWORD pos,
    WORD udp_payload_size,
    BYTE ext_rcode,
    BYTE edns_version,
    WORD edns_flags,
    const BYTE *options_rdata,
    DWORD options_len,
    DWORD *out_next
) {
    DWORD ttl;
    DWORD rdata_off;
    LONG rc;

    if (msg == NULL || (options_rdata == NULL && options_len > 0u)) {
        return DW_ERR_INVALID;
    }
    if (options_len > 0xFFFFu) {
        return DW_ERR_BAD_OPT;
    }
    if (options_len > 0u) {
        rc = dw_validate_opt_rdata(options_rdata, options_len, NULL);
        if (rc != DW_OK) {
            return rc;
        }
    }
    if (pos + 11u + options_len > msg_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    ttl = ((DWORD)ext_rcode << 24) | ((DWORD)edns_version << 16) | (DWORD)edns_flags;
    /* RFC 6891: OPT owner name MUST be root (single 0x00 octet). */
    msg[pos] = 0u;
    dw_write_be16(msg + pos + 1u, DW_TYPE_OPT);
    dw_write_be16(msg + pos + 3u, udp_payload_size);
    dw_write_be32(msg + pos + 5u, ttl);
    dw_write_be16(msg + pos + 9u, (WORD)options_len);
    rdata_off = pos + 11u;
    if (options_len > 0u) {
        dw_copy(msg + rdata_off, options_rdata, options_len);
    }
    if (out_next != NULL) {
        *out_next = rdata_off + options_len;
    }
    return DW_OK;
}

/* ---- RR parsers: A, NS, CNAME, PTR, MX, TXT, AAAA, SRV, OPT EDNS0 ---- */

WASM_EXPORT LONG dw_rr_parse_a(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    BYTE *out_ipv4_4
) {
    if (msg == NULL || out_ipv4_4 == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdlen != 4u) {
        return DW_ERR_BAD_RDATA;
    }
    if (rdata_off + 4u > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    dw_copy(out_ipv4_4, msg + rdata_off, 4u);
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_aaaa(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    BYTE *out_ipv6_16
) {
    if (msg == NULL || out_ipv6_16 == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdlen != 16u) {
        return DW_ERR_BAD_RDATA;
    }
    if (rdata_off + 16u > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    dw_copy(out_ipv6_16, msg + rdata_off, 16u);
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_name_rr(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    BYTE *out_name,
    DWORD out_cap,
    DWORD *out_name_len
) {
    DWORD next = 0u;
    LONG rc;

    if (msg == NULL || rdlen == 0u) {
        return DW_ERR_INVALID;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    rc = dw_name_decode(msg, msg_len, rdata_off, out_name, out_cap, out_name_len, &next);
    if (rc != DW_OK) {
        return rc;
    }
    if (next != rdata_off + rdlen) {
        return DW_ERR_BAD_RDATA;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_mx(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    WORD *out_preference,
    BYTE *out_exchange,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD next = 0u;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdlen < 3u) {
        return DW_ERR_BAD_RDATA;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    if (out_preference != NULL) {
        *out_preference = dw_read_be16(msg + rdata_off);
    }
    rc = dw_name_decode(msg, msg_len, rdata_off + 2u, out_exchange, out_cap, out_len, &next);
    if (rc != DW_OK) {
        return rc;
    }
    if (next != rdata_off + rdlen) {
        return DW_ERR_BAD_RDATA;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_txt(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len,
    DWORD *out_str_count
) {
    DWORD p = 0u;
    DWORD w = 0u;
    DWORD count = 0u;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdlen == 0u) {
        return DW_ERR_BAD_RDATA;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    while (p < rdlen) {
        DWORD slen = (DWORD)msg[rdata_off + p];
        if (p + 1u + slen > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        if (out_buf != NULL) {
            if (w + slen > out_cap) {
                return DW_ERR_BUFFER_SMALL;
            }
            if (slen > 0u) {
                dw_copy(out_buf + w, msg + rdata_off + p + 1u, slen);
            }
        }
        w += slen;
        p += 1u + slen;
        count += 1u;
    }
    if (out_buf != NULL && w < out_cap) {
        out_buf[w] = 0u;
    }
    if (out_len != NULL) {
        *out_len = w;
    }
    if (out_str_count != NULL) {
        *out_str_count = count;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_txt_at(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    DWORD index,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD p = 0u;
    DWORD count = 0u;

    if (msg == NULL || rdlen == 0u) {
        return DW_ERR_INVALID;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    while (p < rdlen) {
        DWORD slen = (DWORD)msg[rdata_off + p];
        if (p + 1u + slen > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        if (count == index) {
            if (out_buf != NULL) {
                if (slen > out_cap) {
                    return DW_ERR_BUFFER_SMALL;
                }
                if (slen > 0u) {
                    dw_copy(out_buf, msg + rdata_off + p + 1u, slen);
                }
                if (slen < out_cap) {
                    out_buf[slen] = 0u;
                }
            }
            if (out_len != NULL) {
                *out_len = slen;
            }
            return DW_OK;
        }
        p += 1u + slen;
        count += 1u;
    }
    return DW_ERR_NOT_FOUND;
}

WASM_EXPORT LONG dw_rr_parse_srv(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    WORD *out_priority,
    WORD *out_weight,
    WORD *out_port,
    BYTE *out_target,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD next = 0u;
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdlen < 7u) {
        return DW_ERR_BAD_RDATA;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    if (out_priority != NULL) { *out_priority = dw_read_be16(msg + rdata_off + 0u); }
    if (out_weight != NULL)   { *out_weight   = dw_read_be16(msg + rdata_off + 2u); }
    if (out_port != NULL)     { *out_port     = dw_read_be16(msg + rdata_off + 4u); }
    rc = dw_name_decode(msg, msg_len, rdata_off + 6u, out_target, out_cap, out_len, &next);
    if (rc != DW_OK) {
        return rc;
    }
    if (next != rdata_off + rdlen) {
        return DW_ERR_BAD_RDATA;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_rr_parse_opt(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    WORD rr_class,
    DWORD rr_ttl,
    WORD *out_udp_size,
    BYTE *out_ext_rcode,
    BYTE *out_version,
    WORD *out_flags,
    DWORD *out_opt_count
) {
    LONG rc;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    rc = dw_validate_opt_rdata(msg + rdata_off, rdlen, out_opt_count);
    if (rc != DW_OK) {
        return rc;
    }
    if (out_udp_size != NULL)  { *out_udp_size  = rr_class; }
    if (out_ext_rcode != NULL) { *out_ext_rcode = (BYTE)((rr_ttl >> 24) & 0xFFu); }
    if (out_version != NULL)   { *out_version   = (BYTE)((rr_ttl >> 16) & 0xFFu); }
    if (out_flags != NULL)     { *out_flags     = (WORD)(rr_ttl & 0xFFFFu); }
    return DW_OK;
}

WASM_EXPORT LONG dw_opt_encode_option(
    BYTE *out,
    DWORD out_cap,
    DWORD pos,
    WORD code,
    const BYTE *val,
    WORD val_len,
    DWORD *out_next
) {
    if (out == NULL || (val == NULL && val_len > 0u)) {
        return DW_ERR_INVALID;
    }
    if (pos + 4u + (DWORD)val_len > out_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_write_be16(out + pos + 0u, code);
    dw_write_be16(out + pos + 2u, val_len);
    if (val_len > 0u) {
        dw_copy(out + pos + 4u, val, (DWORD)val_len);
    }
    if (out_next != NULL) {
        *out_next = pos + 4u + (DWORD)val_len;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_opt_option_get(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    DWORD index,
    WORD *out_code,
    DWORD *out_val_off,
    WORD *out_val_len
) {
    DWORD p = 0u;
    DWORD count = 0u;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    while (p < rdlen) {
        WORD code;
        WORD olen;
        if (p + 4u > rdlen) {
            return DW_ERR_BAD_OPT;
        }
        code = dw_read_be16(msg + rdata_off + p);
        olen = dw_read_be16(msg + rdata_off + p + 2u);
        if (p + 4u + (DWORD)olen > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        if (count == index) {
            if (out_code != NULL)    { *out_code    = code; }
            if (out_val_off != NULL) { *out_val_off = rdata_off + p + 4u; }
            if (out_val_len != NULL) { *out_val_len = olen; }
            return DW_OK;
        }
        p += 4u + (DWORD)olen;
        count += 1u;
    }
    return DW_ERR_NOT_FOUND;
}

WASM_EXPORT LONG dw_opt_find_option(
    const BYTE *msg,
    DWORD msg_len,
    DWORD rdata_off,
    DWORD rdlen,
    WORD target_code,
    DWORD *out_val_off,
    WORD *out_val_len
) {
    DWORD p = 0u;

    if (msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (rdata_off + rdlen > msg_len) {
        return DW_ERR_TRUNCATED;
    }
    while (p < rdlen) {
        WORD code;
        WORD olen;
        if (p + 4u > rdlen) {
            return DW_ERR_BAD_OPT;
        }
        code = dw_read_be16(msg + rdata_off + p);
        olen = dw_read_be16(msg + rdata_off + p + 2u);
        if (p + 4u + (DWORD)olen > rdlen) {
            return DW_ERR_TRUNCATED;
        }
        if (code == target_code) {
            if (out_val_off != NULL) { *out_val_off = rdata_off + p + 4u; }
            if (out_val_len != NULL) { *out_val_len = olen; }
            return DW_OK;
        }
        p += 4u + (DWORD)olen;
    }
    return DW_ERR_NOT_FOUND;
}

/* ---- Query Builder ---- */

WASM_EXPORT LONG dw_build_query(
    WORD id,
    const BYTE *name,
    DWORD name_len,
    WORD qtype,
    WORD qclass,
    DWORD rd,
    WORD edns_udp_size,
    DWORD edns_do,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD pos = DW_HEADER_LEN;
    WORD arcount = edns_udp_size > 0u ? 1u : 0u;
    LONG rc;

    if (out == NULL) {
        return DW_ERR_INVALID;
    }
    dw_comp_reset();
    rc = dw_header_pack_fields(
        id, 0u, DW_OPCODE_QUERY, 0u, 0u, (BYTE)(rd ? 1u : 0u), 0u, 0u, 0u, 0u, 0u,
        1u, 0u, 0u, arcount,
        out, out_cap
    );
    if (rc < 0) {
        return rc;
    }
    rc = dw_question_encode(out, out_cap, pos, name, name_len, qtype, qclass, &pos);
    if (rc != DW_OK) {
        return rc;
    }
    if (edns_udp_size > 0u) {
        WORD flags = edns_do ? DW_EDNS_FLAG_DO : 0u;
        rc = dw_rr_write_opt(out, out_cap, pos, edns_udp_size, 0u, 0u, flags, NULL, 0u, &pos);
        if (rc != DW_OK) {
            return rc;
        }
    }
    if (out_len != NULL) {
        *out_len = pos;
    }
    return DW_OK;
}

/* ---- Answer / Section Walker ---- */

WASM_EXPORT DWORD dw_walker_size(void) {
    return (DWORD)sizeof(DwWalker);
}

INTERNAL void dw_walker_advance_section(DwWalker *w) {
    while (w->remaining == 0u && w->section < DW_SEC_DONE) {
        w->section += 1u;
        if (w->section == DW_SEC_ANSWER) {
            w->remaining = (DWORD)w->ancount;
        } else if (w->section == DW_SEC_AUTHORITY) {
            w->remaining = (DWORD)w->nscount;
        } else if (w->section == DW_SEC_ADDITIONAL) {
            w->remaining = (DWORD)w->arcount;
        } else {
            w->section = DW_SEC_DONE;
            w->remaining = 0u;
        }
    }
}

WASM_EXPORT LONG dw_walker_init(DwWalker *w, const BYTE *msg, DWORD msg_len) {
    DWORD i;
    DWORD pos;
    LONG rc;

    if (w == NULL || msg == NULL) {
        return DW_ERR_INVALID;
    }
    if (msg_len < DW_HEADER_LEN) {
        return DW_ERR_TRUNCATED;
    }
    w->msg_len = msg_len;
    w->qdcount = dw_read_be16(msg + 4u);
    w->ancount = dw_read_be16(msg + 6u);
    w->nscount = dw_read_be16(msg + 8u);
    w->arcount = dw_read_be16(msg + 10u);
    w->opt_seen = 0u;
    w->header_valid = 1u;

    pos = DW_HEADER_LEN;
    for (i = 0u; i < (DWORD)w->qdcount; ++i) {
        rc = dw_question_decode(msg, msg_len, pos, NULL, 0u, NULL, NULL, NULL, &pos);
        if (rc != DW_OK) {
            w->header_valid = 0u;
            return rc;
        }
    }

    w->offset = pos;
    w->section = DW_SEC_QUESTION;
    w->remaining = 0u;
    dw_walker_advance_section(w);
    return DW_OK;
}

WASM_EXPORT LONG dw_walker_next_rr(
    DwWalker *w,
    const BYTE *msg,
    DWORD msg_len,
    DWORD *out_section,
    BYTE *out_name,
    DWORD out_name_cap,
    DWORD *out_name_len,
    WORD *out_rtype,
    WORD *out_rclass,
    DWORD *out_ttl,
    DWORD *out_rdata_off,
    WORD *out_rdlen
) {
    DWORD sec;
    DWORD name_len = 0u;
    DWORD rdata_off = 0u;
    DWORD next = 0u;
    WORD rtype = 0u;
    WORD rclass = 0u;
    WORD rdlen = 0u;
    DWORD ttl = 0u;
    LONG rc;

    if (w == NULL || msg == NULL || !w->header_valid || msg_len != w->msg_len) {
        return DW_ERR_INVALID;
    }
    dw_walker_advance_section(w);
    if (w->section >= DW_SEC_DONE) {
        return 0;
    }
    sec = w->section;

    rc = dw_rr_header_decode(
        msg, msg_len, w->offset,
        g_tmp_name, sizeof(g_tmp_name), &name_len,
        &rtype, &rclass, &ttl, &rdata_off, &rdlen, &next
    );
    if (rc != DW_OK) {
        return rc;
    }

    if (rtype == DW_TYPE_OPT) {
        if (sec != DW_SEC_ADDITIONAL || name_len != 0u) {
            return DW_ERR_BAD_OPT;
        }
        if (w->opt_seen) {
            return DW_ERR_MULTIPLE_OPT;
        }
        rc = dw_validate_opt_rdata(msg + rdata_off, (DWORD)rdlen, NULL);
        if (rc != DW_OK) {
            return rc;
        }
        w->opt_seen = 1u;
    }

    if (out_name != NULL) {
        if (name_len > out_name_cap) {
            return DW_ERR_BUFFER_SMALL;
        }
        if (name_len > 0u) {
            dw_copy(out_name, g_tmp_name, name_len);
        }
        if (name_len < out_name_cap) {
            out_name[name_len] = 0u;
        }
    }
    if (out_section != NULL)   { *out_section   = sec; }
    if (out_name_len != NULL)  { *out_name_len  = name_len; }
    if (out_rtype != NULL)     { *out_rtype     = rtype; }
    if (out_rclass != NULL)    { *out_rclass    = rclass; }
    if (out_ttl != NULL)       { *out_ttl       = ttl; }
    if (out_rdata_off != NULL) { *out_rdata_off = rdata_off; }
    if (out_rdlen != NULL)     { *out_rdlen     = rdlen; }

    w->offset = next;
    w->remaining -= 1u;
    dw_walker_advance_section(w);
    return 1;
}

WASM_EXPORT LONG dw_walker_next_answer(
    DwWalker *w,
    const BYTE *msg,
    DWORD msg_len,
    BYTE *out_name,
    DWORD out_name_cap,
    DWORD *out_name_len,
    WORD *out_rtype,
    WORD *out_rclass,
    DWORD *out_ttl,
    DWORD *out_rdata_off,
    WORD *out_rdlen
) {
    DWORD sec = 0u;
    if (w == NULL || !w->header_valid) {
        return DW_ERR_INVALID;
    }
    if (w->section != DW_SEC_ANSWER || w->remaining == 0u) {
        return 0;
    }
    return dw_walker_next_rr(
        w, msg, msg_len, &sec,
        out_name, out_name_cap, out_name_len,
        out_rtype, out_rclass, out_ttl, out_rdata_off, out_rdlen
    );
}

/* ---- Full Message Validator ---- */

WASM_EXPORT LONG dw_validate_message(
    const BYTE *msg,
    DWORD msg_len,
    DWORD *out_qd,
    DWORD *out_an,
    DWORD *out_ns,
    DWORD *out_ar,
    DWORD *out_has_opt,
    WORD *out_edns_udp,
    BYTE *out_full_rcode
) {
    DwWalker w;
    DWORD sec = 0u;
    DWORD rdata_off = 0u;
    WORD rtype = 0u;
    WORD rclass = 0u;
    WORD rdlen = 0u;
    DWORD ttl = 0u;
    DWORD has_opt = 0u;
    WORD edns_udp = 0u;
    BYTE ext_rcode = 0u;
    BYTE base_rcode;
    LONG rc;

    rc = dw_walker_init(&w, msg, msg_len);
    if (rc != DW_OK) {
        return rc;
    }
    base_rcode = (BYTE)(dw_read_be16(msg + 2u) & DW_FLAG_RCODE_MASK);

    for (;;) {
        rc = dw_walker_next_rr(
            &w, msg, msg_len, &sec,
            NULL, 0u, NULL,
            &rtype, &rclass, &ttl, &rdata_off, &rdlen
        );
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            break;
        }
        switch (rtype) {
            case DW_TYPE_A:
                if (rdlen != 4u) { return DW_ERR_BAD_RDATA; }
                break;
            case DW_TYPE_AAAA:
                if (rdlen != 16u) { return DW_ERR_BAD_RDATA; }
                break;
            case DW_TYPE_NS:
            case DW_TYPE_CNAME:
            case DW_TYPE_PTR:
                rc = dw_rr_parse_name_rr(msg, msg_len, rdata_off, (DWORD)rdlen, NULL, 0u, NULL);
                if (rc != DW_OK) { return rc; }
                break;
            case DW_TYPE_MX:
                rc = dw_rr_parse_mx(msg, msg_len, rdata_off, (DWORD)rdlen, NULL, NULL, 0u, NULL);
                if (rc != DW_OK) { return rc; }
                break;
            case DW_TYPE_TXT:
                rc = dw_rr_parse_txt(msg, msg_len, rdata_off, (DWORD)rdlen, NULL, 0u, NULL, NULL);
                if (rc != DW_OK) { return rc; }
                break;
            case DW_TYPE_SRV:
                rc = dw_rr_parse_srv(msg, msg_len, rdata_off, (DWORD)rdlen, NULL, NULL, NULL, NULL, 0u, NULL);
                if (rc != DW_OK) { return rc; }
                break;
            case DW_TYPE_OPT:
                has_opt = 1u;
                edns_udp = rclass;
                ext_rcode = (BYTE)((ttl >> 24) & 0xFFu);
                break;
            default:
                break;
        }
    }

    if (out_qd != NULL)         { *out_qd = (DWORD)w.qdcount; }
    if (out_an != NULL)         { *out_an = (DWORD)w.ancount; }
    if (out_ns != NULL)         { *out_ns = (DWORD)w.nscount; }
    if (out_ar != NULL)         { *out_ar = (DWORD)w.arcount; }
    if (out_has_opt != NULL)    { *out_has_opt = has_opt; }
    if (out_edns_udp != NULL)   { *out_edns_udp = edns_udp; }
    if (out_full_rcode != NULL) { *out_full_rcode = (BYTE)((ext_rcode << 4) | base_rcode); }
    return DW_OK;
}

/* ---- IPv4 / IPv6 formatting helpers ---- */

INTERNAL DWORD dw_write_dec_u8(BYTE v, BYTE *out) {
    if (v >= 100u) {
        out[0] = (BYTE)('0' + (v / 100u));
        out[1] = (BYTE)('0' + ((v / 10u) % 10u));
        out[2] = (BYTE)('0' + (v % 10u));
        return 3u;
    }
    if (v >= 10u) {
        out[0] = (BYTE)('0' + (v / 10u));
        out[1] = (BYTE)('0' + (v % 10u));
        return 2u;
    }
    out[0] = (BYTE)('0' + v);
    return 1u;
}

WASM_EXPORT LONG dw_format_ipv4(const BYTE *ipv4_4, BYTE *out, DWORD out_cap, DWORD *out_len) {
    BYTE buf[16];
    DWORD p = 0u;
    DWORD i;
    if (ipv4_4 == NULL || out == NULL) {
        return DW_ERR_INVALID;
    }
    for (i = 0u; i < 4u; ++i) {
        if (i > 0u) {
            buf[p++] = (BYTE)'.';
        }
        p += dw_write_dec_u8(ipv4_4[i], buf + p);
    }
    if (p > out_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_copy(out, buf, p);
    if (p < out_cap) {
        out[p] = 0u;
    }
    if (out_len != NULL) {
        *out_len = p;
    }
    return DW_OK;
}

WASM_EXPORT LONG dw_parse_ipv4(const BYTE *text, DWORD text_len, BYTE *out_ipv4_4) {
    DWORD i = 0u;
    DWORD octet = 0u;
    DWORD val;
    DWORD digits;

    if (text == NULL || out_ipv4_4 == NULL || text_len < 7u) {
        return DW_ERR_INVALID;
    }
    for (octet = 0u; octet < 4u; ++octet) {
        val = 0u;
        digits = 0u;
        while (i < text_len && text[i] >= (BYTE)'0' && text[i] <= (BYTE)'9') {
            val = val * 10u + (DWORD)(text[i] - (BYTE)'0');
            if (val > 255u) {
                return DW_ERR_BAD_CHAR;
            }
            digits += 1u;
            i += 1u;
        }
        if (digits == 0u || digits > 3u) {
            return DW_ERR_BAD_CHAR;
        }
        /* Reject leading zeros like "01" */
        if (digits > 1u && text[i - digits] == (BYTE)'0') {
            return DW_ERR_BAD_CHAR;
        }
        out_ipv4_4[octet] = (BYTE)val;
        if (octet < 3u) {
            if (i >= text_len || text[i] != (BYTE)'.') {
                return DW_ERR_BAD_CHAR;
            }
            i += 1u;
        }
    }
    if (i != text_len) {
        return DW_ERR_BAD_CHAR;
    }
    return DW_OK;
}

INTERNAL DWORD dw_write_hex_group(WORD g, BYTE *out) {
    static const BYTE hex[16] = "0123456789abcdef";
    BYTE tmp[4];
    DWORD start = 0u;
    DWORD len = 0u;
    tmp[0] = hex[(g >> 12) & 0xFu];
    tmp[1] = hex[(g >> 8) & 0xFu];
    tmp[2] = hex[(g >> 4) & 0xFu];
    tmp[3] = hex[g & 0xFu];
    while (start < 3u && tmp[start] == (BYTE)'0') {
        start += 1u;
    }
    while (start < 4u) {
        out[len++] = tmp[start++];
    }
    return len;
}

WASM_EXPORT LONG dw_format_ipv6(const BYTE *ipv6_16, BYTE *out, DWORD out_cap, DWORD *out_len) {
    WORD groups[8];
    BYTE buf[40];
    DWORD i;
    DWORD best_start = 8u;
    DWORD best_len = 0u;
    DWORD cur_start = 0u;
    DWORD cur_len = 0u;
    DWORD p = 0u;

    if (ipv6_16 == NULL || out == NULL) {
        return DW_ERR_INVALID;
    }
    for (i = 0u; i < 8u; ++i) {
        groups[i] = dw_read_be16(ipv6_16 + i * 2u);
    }
    /* RFC 5952 longest run of >=2 zero groups */
    for (i = 0u; i < 8u; ++i) {
        if (groups[i] == 0u) {
            if (cur_len == 0u) {
                cur_start = i;
            }
            cur_len += 1u;
            if (cur_len > best_len) {
                best_len = cur_len;
                best_start = cur_start;
            }
        } else {
            cur_len = 0u;
        }
    }
    if (best_len < 2u) {
        best_start = 8u;
        best_len = 0u;
    }
    i = 0u;
    while (i < 8u) {
        if (i == best_start) {
            buf[p++] = (BYTE)':';
            buf[p++] = (BYTE)':';
            i += best_len;
            continue;
        }
        if (i > 0u && i != best_start + best_len) {
            buf[p++] = (BYTE)':';
        }
        p += dw_write_hex_group(groups[i], buf + p);
        i += 1u;
    }
    if (p > out_cap) {
        return DW_ERR_BUFFER_SMALL;
    }
    dw_copy(out, buf, p);
    if (p < out_cap) {
        out[p] = 0u;
    }
    if (out_len != NULL) {
        *out_len = p;
    }
    return DW_OK;
}
