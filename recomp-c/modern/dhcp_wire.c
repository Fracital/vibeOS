/*
 * Modern RFC 2131 / RFC 2132 DHCPv4 wire-format packet encoder, decoder,
 * and TLV option walker ported to standalone C for wasm32-freestanding
 * (backing dhcpcsvc.dll).
 *
 * Verified specifications and references:
 *   - IETF RFC 2131 (Dynamic Host Configuration Protocol):
 *       Section 2: 236-byte BOOTP/DHCPv4 fixed header format
 *       Section 3: Magic cookie 0x63825363 and client-server message formats
 *       Section 4.1: Constructing and sending DHCP messages, option overload
 *   - IETF RFC 2132 (DHCP Options and BOOTP Vendor Extensions):
 *       Section 3.1: Pad Option (0)
 *       Section 3.2: End Option (255)
 *       Section 3.3: Subnet Mask (1)
 *       Section 3.5: Router Option (3)
 *       Section 3.8: Domain Name Server Option (6)
 *       Section 3.14: Host Name Option (12)
 *       Section 9.1: Requested IP Address (50)
 *       Section 9.2: IP Address Lease Time (51)
 *       Section 9.3: Option Overload (52)
 *       Section 9.6: DHCP Message Type (53: 1..8)
 *       Section 9.7: Server Identifier (54)
 *       Section 9.8: Parameter Request List (55)
 *       Section 9.11: Renewal (T1) Time Value (58)
 *       Section 9.12: Rebinding (T2) Time Value (59)
 *       Section 9.14: Client-identifier (61)
 *   - In-repo cross-reference:
 *       rust/crates/vibe-box/src/net_backend.rs (236-byte header + cookie)
 *       recomp-c/nt51/dhcpcsvc.c (NT 5.1 dhcpcsvc.dll constants)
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

/* ---- Module ABI & static scratch buffers ---- */

#define DHCP_ABI_VERSION        0x00010000u
#define DHCP_SCRATCH_SIZE       8192u
#define DHCP_PACKET_BUF_SIZE    2048u

/* ---- Status / error codes ---- */

#define DHCP_OK                  0
#define DHCP_MORE                1
#define DHCP_DONE                2
#define DHCP_ERR_INVALID        -1
#define DHCP_ERR_BUFFER_SMALL   -2
#define DHCP_ERR_TRUNCATED      -3
#define DHCP_ERR_BAD_MAGIC      -4
#define DHCP_ERR_BAD_HEADER     -5
#define DHCP_ERR_BAD_OP         -6
#define DHCP_ERR_BAD_HLEN       -7
#define DHCP_ERR_BAD_OPTION     -8
#define DHCP_ERR_BAD_LENGTH     -9
#define DHCP_ERR_BAD_MSG_TYPE   -10
#define DHCP_ERR_NOT_FOUND      -11
#define DHCP_ERR_NO_END         -12
#define DHCP_ERR_OVERFLOW       -13
#define DHCP_ERR_FINALIZED      -14

/* ---- RFC 2131 fixed header & packet constants ---- */

#define DHCP_HEADER_LEN         236u
#define DHCP_MAGIC_LEN          4u
#define DHCP_MIN_PACKET_LEN     240u    /* 236-byte header + 4-byte cookie */
#define DHCP_BOOTP_MIN_LEN      300u    /* RFC 2131 common minimum BOOTP size */
#define DHCP_MAX_PACKET_LEN     1500u
#define DHCP_MAGIC_COOKIE       0x63825363u

/* Header field offsets (RFC 2131 Section 2) */
#define DHCP_OFF_OP             0u
#define DHCP_OFF_HTYPE          1u
#define DHCP_OFF_HLEN           2u
#define DHCP_OFF_HOPS           3u
#define DHCP_OFF_XID            4u
#define DHCP_OFF_SECS           8u
#define DHCP_OFF_FLAGS          10u
#define DHCP_OFF_CIADDR         12u
#define DHCP_OFF_YIADDR         16u
#define DHCP_OFF_SIADDR         20u
#define DHCP_OFF_GIADDR         24u
#define DHCP_OFF_CHADDR         28u
#define DHCP_OFF_SNAME          44u
#define DHCP_OFF_FILE           108u
#define DHCP_OFF_MAGIC          236u
#define DHCP_OFF_OPTIONS        240u

#define DHCP_CHADDR_LEN         16u
#define DHCP_SNAME_LEN          64u
#define DHCP_FILE_LEN           128u

/* BOOTP opcodes */
#define DHCP_OP_BOOTREQUEST     1u
#define DHCP_OP_BOOTREPLY       2u

/* Hardware types (RFC 1700 / IANA ARP) */
#define DHCP_HTYPE_ETHERNET     1u

/* BOOTP flags */
#define DHCP_FLAG_BROADCAST     0x8000u

/* ---- RFC 2132 option codes ---- */

#define DHCP_OPT_PAD            0u
#define DHCP_OPT_SUBNET_MASK    1u
#define DHCP_OPT_ROUTER         3u
#define DHCP_OPT_DNS            6u
#define DHCP_OPT_HOSTNAME       12u
#define DHCP_OPT_REQUESTED_IP   50u
#define DHCP_OPT_LEASE_TIME     51u
#define DHCP_OPT_OVERLOAD       52u
#define DHCP_OPT_MSG_TYPE       53u
#define DHCP_OPT_SERVER_ID      54u
#define DHCP_OPT_PARAM_REQ_LIST 55u
#define DHCP_OPT_RENEWAL_T1     58u
#define DHCP_OPT_REBINDING_T2   59u
#define DHCP_OPT_CLIENT_ID      61u
#define DHCP_OPT_END            255u

/* Option overload bitmask (option 52) */
#define DHCP_OVERLOAD_FILE      1u
#define DHCP_OVERLOAD_SNAME     2u
#define DHCP_OVERLOAD_BOTH      3u

/* ---- RFC 2132 DHCP Message Types (option 53) ---- */

#define DHCP_MSG_DISCOVER       1u
#define DHCP_MSG_OFFER          2u
#define DHCP_MSG_REQUEST        3u
#define DHCP_MSG_DECLINE        4u
#define DHCP_MSG_ACK            5u
#define DHCP_MSG_NAK            6u
#define DHCP_MSG_RELEASE        7u
#define DHCP_MSG_INFORM         8u

/* Summary array limits */
#define DHCP_MAX_ROUTERS        4u
#define DHCP_MAX_DNS            4u
#define DHCP_MAX_HOSTNAME       64u
#define DHCP_MAX_PRL            32u
#define DHCP_MAX_CLIENT_ID      32u

/* ---- Wire-decoded structures ---- */

typedef struct {
    BYTE  op;
    BYTE  htype;
    BYTE  hlen;
    BYTE  hops;
    DWORD xid;
    WORD  secs;
    WORD  flags;
    DWORD ciaddr;
    DWORD yiaddr;
    DWORD siaddr;
    DWORD giaddr;
    BYTE  chaddr[DHCP_CHADDR_LEN];
    BYTE  sname[DHCP_SNAME_LEN];
    BYTE  file[DHCP_FILE_LEN];
} DHCP_HEADER;

typedef struct {
    const BYTE *buf;
    DWORD       len;
    DWORD       pos;
    DWORD       end;
    DWORD       stage;     /* 0=options, 1=file, 2=sname, 3=done */
    BYTE        overload;  /* option 52 value seen in main options */
    BYTE        saw_end;
    BYTE        allow_overload;
    BYTE        reserved;
} DHCP_OPT_WALKER;

typedef struct {
    BYTE  code;
    BYTE  len;
    WORD  reserved;
    DWORD offset;          /* byte offset of value inside packet */
} DHCP_OPT_VIEW;

typedef struct {
    BYTE  buf_ptr_unused;  /* keep struct self-contained for ABI clarity */
    BYTE  finalized;
    WORD  reserved;
    DWORD cap;
    DWORD pos;
} DHCP_BUILDER;

typedef struct {
    DHCP_HEADER header;
    BYTE  has_msg_type;
    BYTE  msg_type;
    BYTE  has_subnet_mask;
    BYTE  has_requested_ip;
    DWORD subnet_mask;
    DWORD requested_ip;
    BYTE  has_lease_time;
    BYTE  has_server_id;
    BYTE  has_t1;
    BYTE  has_t2;
    DWORD lease_time;
    DWORD server_id;
    DWORD renewal_t1;
    DWORD rebinding_t2;
    DWORD router_count;
    DWORD routers[DHCP_MAX_ROUTERS];
    DWORD dns_count;
    DWORD dns[DHCP_MAX_DNS];
    DWORD hostname_len;
    BYTE  hostname[DHCP_MAX_HOSTNAME];
    DWORD prl_len;
    BYTE  prl[DHCP_MAX_PRL];
    DWORD client_id_len;
    BYTE  client_id[DHCP_MAX_CLIENT_ID];
    DWORD total_options;
    BYTE  overload;
    BYTE  saw_end;
    WORD  pad;
} DHCP_SUMMARY;

/* ---- Static module buffers (no large stack frames) ---- */

static BYTE g_scratch[DHCP_SCRATCH_SIZE];
static BYTE g_packet_buf[DHCP_PACKET_BUF_SIZE];

/* ---- Freestanding memory helpers (barrier prevents libc libcalls) ---- */

INTERNAL void dw_memset(void *dst, BYTE val, DWORD len) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = val;
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL void dw_memcpy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL DWORD dw_str_copy(BYTE *dst, DWORD cap, const char *src) {
    DWORD i = 0u;
    if (dst == NULL || cap == 0u || src == NULL) {
        return 0u;
    }
    while (src[i] != '\0' && i + 1u < cap) {
        dst[i] = (BYTE)src[i];
        __asm__ volatile("" : : : "memory");
        i++;
    }
    dst[i] = 0u;
    return i;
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
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

INTERNAL void dw_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL LONG dw_validate_option_shape(BYTE code, BYTE opt_len, const BYTE *val) {
    switch (code) {
    case DHCP_OPT_SUBNET_MASK:
    case DHCP_OPT_REQUESTED_IP:
    case DHCP_OPT_LEASE_TIME:
    case DHCP_OPT_SERVER_ID:
    case DHCP_OPT_RENEWAL_T1:
    case DHCP_OPT_REBINDING_T2:
        return (opt_len == 4u) ? DHCP_OK : DHCP_ERR_BAD_LENGTH;
    case DHCP_OPT_ROUTER:
    case DHCP_OPT_DNS:
        return (opt_len >= 4u && (opt_len & 3u) == 0u) ? DHCP_OK : DHCP_ERR_BAD_LENGTH;
    case DHCP_OPT_HOSTNAME:
    case DHCP_OPT_PARAM_REQ_LIST:
        return (opt_len >= 1u) ? DHCP_OK : DHCP_ERR_BAD_LENGTH;
    case DHCP_OPT_OVERLOAD:
        if (opt_len != 1u || val == NULL) {
            return DHCP_ERR_BAD_LENGTH;
        }
        return (val[0] >= 1u && val[0] <= 3u) ? DHCP_OK : DHCP_ERR_BAD_OPTION;
    case DHCP_OPT_MSG_TYPE:
        if (opt_len != 1u || val == NULL) {
            return DHCP_ERR_BAD_LENGTH;
        }
        return (val[0] >= DHCP_MSG_DISCOVER && val[0] <= DHCP_MSG_INFORM)
                   ? DHCP_OK
                   : DHCP_ERR_BAD_MSG_TYPE;
    case DHCP_OPT_CLIENT_ID:
        return (opt_len >= 2u) ? DHCP_OK : DHCP_ERR_BAD_LENGTH;
    default:
        return DHCP_OK;
    }
}

INTERNAL LONG dw_builder_append_raw(
    BYTE *buf,
    DHCP_BUILDER *b,
    BYTE code,
    const BYTE *val,
    DWORD val_len
) {
    if (buf == NULL || b == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (b->finalized) {
        return DHCP_ERR_FINALIZED;
    }
    if (code == DHCP_OPT_PAD || code == DHCP_OPT_END) {
        return DHCP_ERR_BAD_OPTION;
    }
    if (val_len > 255u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (val_len > 0u && val == NULL) {
        return DHCP_ERR_INVALID;
    }
    /* Reserve at least 1 byte for trailing END (255). */
    if (b->pos > b->cap || b->cap - b->pos < 2u + val_len + 1u) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    buf[b->pos++] = code;
    buf[b->pos++] = (BYTE)val_len;
    if (val_len > 0u) {
        dw_memcpy(buf + b->pos, val, val_len);
        b->pos += val_len;
    }
    return DHCP_OK;
}

INTERNAL LONG dw_builder_append_be32(
    BYTE *buf,
    DHCP_BUILDER *b,
    BYTE code,
    DWORD value
) {
    BYTE tmp[4];
    dw_write_be32(tmp, value);
    return dw_builder_append_raw(buf, b, code, tmp, 4u);
}

INTERNAL LONG dw_builder_finish(BYTE *buf, DHCP_BUILDER *b, DWORD min_len) {
    if (buf == NULL || b == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (b->finalized) {
        return (LONG)b->pos;
    }
    if (b->pos >= b->cap) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    buf[b->pos++] = DHCP_OPT_END;
    if (min_len > 0u && b->pos < min_len) {
        if (min_len > b->cap) {
            return DHCP_ERR_BUFFER_SMALL;
        }
        dw_memset(buf + b->pos, DHCP_OPT_PAD, min_len - b->pos);
        b->pos = min_len;
    }
    b->finalized = 1u;
    return (LONG)b->pos;
}

/* ---- Exported ABI / buffer helpers ---- */

WASM_EXPORT DWORD dhcp_abi_version(void) {
    return DHCP_ABI_VERSION;
}

WASM_EXPORT BYTE *dhcp_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD dhcp_scratch_size(void) {
    return DHCP_SCRATCH_SIZE;
}

WASM_EXPORT void dhcp_reset_scratch(void) {
    dw_memset(g_scratch, 0u, DHCP_SCRATCH_SIZE);
}

WASM_EXPORT BYTE *dhcp_packet_buf_ptr(void) {
    return g_packet_buf;
}

WASM_EXPORT DWORD dhcp_packet_buf_size(void) {
    return DHCP_PACKET_BUF_SIZE;
}

WASM_EXPORT DWORD dhcp_header_size(void) {
    return (DWORD)sizeof(DHCP_HEADER);
}

WASM_EXPORT DWORD dhcp_walker_size(void) {
    return (DWORD)sizeof(DHCP_OPT_WALKER);
}

WASM_EXPORT DWORD dhcp_opt_view_size(void) {
    return (DWORD)sizeof(DHCP_OPT_VIEW);
}

WASM_EXPORT DWORD dhcp_builder_size(void) {
    return (DWORD)sizeof(DHCP_BUILDER);
}

WASM_EXPORT DWORD dhcp_summary_size(void) {
    return (DWORD)sizeof(DHCP_SUMMARY);
}

WASM_EXPORT WORD dhcp_read_be16(const BYTE *p) {
    if (p == NULL) {
        return 0u;
    }
    return dw_read_be16(p);
}

WASM_EXPORT void dhcp_write_be16(BYTE *p, WORD v) {
    if (p == NULL) {
        return;
    }
    dw_write_be16(p, v);
}

WASM_EXPORT DWORD dhcp_read_be32(const BYTE *p) {
    if (p == NULL) {
        return 0u;
    }
    return dw_read_be32(p);
}

WASM_EXPORT void dhcp_write_be32(BYTE *p, DWORD v) {
    if (p == NULL) {
        return;
    }
    dw_write_be32(p, v);
}

WASM_EXPORT DWORD dhcp_ipv4_from_octets(BYTE a, BYTE b, BYTE c, BYTE d) {
    return ((DWORD)a << 24) | ((DWORD)b << 16) | ((DWORD)c << 8) | (DWORD)d;
}

/* ---- Magic cookie helpers (RFC 2131 Section 3) ---- */

WASM_EXPORT LONG dhcp_validate_magic(const BYTE *pkt, DWORD len) {
    if (pkt == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (len < DHCP_MIN_PACKET_LEN) {
        return DHCP_ERR_TRUNCATED;
    }
    if (dw_read_be32(pkt + DHCP_OFF_MAGIC) != DHCP_MAGIC_COOKIE) {
        return DHCP_ERR_BAD_MAGIC;
    }
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_write_magic(BYTE *pkt, DWORD cap) {
    if (pkt == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (cap < DHCP_MIN_PACKET_LEN) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    dw_write_be32(pkt + DHCP_OFF_MAGIC, DHCP_MAGIC_COOKIE);
    return DHCP_OK;
}

/* ---- 236-byte BOOTP/DHCPv4 fixed header pack / unpack ---- */

WASM_EXPORT LONG dhcp_header_unpack(
    const BYTE *pkt,
    DWORD len,
    DHCP_HEADER *out_hdr
) {
    if (pkt == NULL || out_hdr == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (len < DHCP_HEADER_LEN) {
        return DHCP_ERR_TRUNCATED;
    }
    if (pkt[DHCP_OFF_OP] != DHCP_OP_BOOTREQUEST &&
        pkt[DHCP_OFF_OP] != DHCP_OP_BOOTREPLY) {
        return DHCP_ERR_BAD_OP;
    }
    if (pkt[DHCP_OFF_HLEN] > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }

    out_hdr->op     = pkt[DHCP_OFF_OP];
    out_hdr->htype  = pkt[DHCP_OFF_HTYPE];
    out_hdr->hlen   = pkt[DHCP_OFF_HLEN];
    out_hdr->hops   = pkt[DHCP_OFF_HOPS];
    out_hdr->xid    = dw_read_be32(pkt + DHCP_OFF_XID);
    out_hdr->secs   = dw_read_be16(pkt + DHCP_OFF_SECS);
    out_hdr->flags  = dw_read_be16(pkt + DHCP_OFF_FLAGS);
    out_hdr->ciaddr = dw_read_be32(pkt + DHCP_OFF_CIADDR);
    out_hdr->yiaddr = dw_read_be32(pkt + DHCP_OFF_YIADDR);
    out_hdr->siaddr = dw_read_be32(pkt + DHCP_OFF_SIADDR);
    out_hdr->giaddr = dw_read_be32(pkt + DHCP_OFF_GIADDR);
    dw_memcpy(out_hdr->chaddr, pkt + DHCP_OFF_CHADDR, DHCP_CHADDR_LEN);
    dw_memcpy(out_hdr->sname, pkt + DHCP_OFF_SNAME, DHCP_SNAME_LEN);
    dw_memcpy(out_hdr->file, pkt + DHCP_OFF_FILE, DHCP_FILE_LEN);
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_header_pack(
    const DHCP_HEADER *hdr,
    BYTE *pkt,
    DWORD cap
) {
    if (hdr == NULL || pkt == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (cap < DHCP_HEADER_LEN) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    if (hdr->op != DHCP_OP_BOOTREQUEST && hdr->op != DHCP_OP_BOOTREPLY) {
        return DHCP_ERR_BAD_OP;
    }
    if (hdr->hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }

    pkt[DHCP_OFF_OP]    = hdr->op;
    pkt[DHCP_OFF_HTYPE] = hdr->htype;
    pkt[DHCP_OFF_HLEN]  = hdr->hlen;
    pkt[DHCP_OFF_HOPS]  = hdr->hops;
    dw_write_be32(pkt + DHCP_OFF_XID, hdr->xid);
    dw_write_be16(pkt + DHCP_OFF_SECS, hdr->secs);
    dw_write_be16(pkt + DHCP_OFF_FLAGS, hdr->flags);
    dw_write_be32(pkt + DHCP_OFF_CIADDR, hdr->ciaddr);
    dw_write_be32(pkt + DHCP_OFF_YIADDR, hdr->yiaddr);
    dw_write_be32(pkt + DHCP_OFF_SIADDR, hdr->siaddr);
    dw_write_be32(pkt + DHCP_OFF_GIADDR, hdr->giaddr);
    dw_memcpy(pkt + DHCP_OFF_CHADDR, hdr->chaddr, DHCP_CHADDR_LEN);
    dw_memcpy(pkt + DHCP_OFF_SNAME, hdr->sname, DHCP_SNAME_LEN);
    dw_memcpy(pkt + DHCP_OFF_FILE, hdr->file, DHCP_FILE_LEN);
    return (LONG)DHCP_HEADER_LEN;
}

/* ---- TLV option walker (PAD=0, END=255, optional RFC 2131 overload) ---- */

WASM_EXPORT LONG dhcp_opt_walk_init(
    DHCP_OPT_WALKER *w,
    const BYTE *pkt,
    DWORD len,
    BYTE allow_overload
) {
    LONG rc;
    if (w == NULL || pkt == NULL) {
        return DHCP_ERR_INVALID;
    }
    rc = dhcp_validate_magic(pkt, len);
    if (rc != DHCP_OK) {
        return rc;
    }
    dw_memset(w, 0u, (DWORD)sizeof(*w));
    w->buf = pkt;
    w->len = len;
    w->pos = DHCP_OFF_OPTIONS;
    w->end = len;
    w->stage = 0u;
    w->allow_overload = allow_overload ? 1u : 0u;
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_opt_walk_next(
    DHCP_OPT_WALKER *w,
    DHCP_OPT_VIEW *out_opt
) {
    if (w == NULL || out_opt == NULL || w->buf == NULL) {
        return DHCP_ERR_INVALID;
    }

    while (w->stage < 3u) {
        if (w->pos < w->end) {
            BYTE code = w->buf[w->pos++];
            BYTE opt_len;
            DWORD val_off;

            if (code == DHCP_OPT_PAD) {
                continue;
            }
            if (code == DHCP_OPT_END) {
                w->saw_end = 1u;
                w->pos = w->end;
                continue;
            }
            if (w->pos >= w->end) {
                return DHCP_ERR_TRUNCATED;
            }
            opt_len = w->buf[w->pos++];
            if (w->end - w->pos < (DWORD)opt_len) {
                return DHCP_ERR_TRUNCATED;
            }
            val_off = w->pos;
            w->pos += (DWORD)opt_len;

            if (w->stage == 0u && code == DHCP_OPT_OVERLOAD && opt_len == 1u) {
                if (w->buf[val_off] >= 1u && w->buf[val_off] <= 3u) {
                    w->overload = w->buf[val_off];
                }
            }

            out_opt->code = code;
            out_opt->len = opt_len;
            out_opt->reserved = 0u;
            out_opt->offset = val_off;
            return DHCP_MORE;
        }

        if (!w->allow_overload) {
            w->stage = 3u;
            break;
        }

        if (w->stage == 0u) {
            w->stage = 1u;
            if ((w->overload & DHCP_OVERLOAD_FILE) != 0u) {
                w->pos = DHCP_OFF_FILE;
                w->end = DHCP_OFF_FILE + DHCP_FILE_LEN;
                continue;
            }
        }
        if (w->stage == 1u) {
            w->stage = 2u;
            if ((w->overload & DHCP_OVERLOAD_SNAME) != 0u) {
                w->pos = DHCP_OFF_SNAME;
                w->end = DHCP_OFF_SNAME + DHCP_SNAME_LEN;
                continue;
            }
        }
        w->stage = 3u;
    }

    return DHCP_DONE;
}

WASM_EXPORT LONG dhcp_opt_find(
    const BYTE *pkt,
    DWORD len,
    BYTE target_code,
    DHCP_OPT_VIEW *out_opt
) {
    DHCP_OPT_WALKER w;
    DHCP_OPT_VIEW cur;
    LONG rc;

    if (target_code == DHCP_OPT_PAD || target_code == DHCP_OPT_END) {
        return DHCP_ERR_BAD_OPTION;
    }
    rc = dhcp_opt_walk_init(&w, pkt, len, 1u);
    if (rc != DHCP_OK) {
        return rc;
    }
    while ((rc = dhcp_opt_walk_next(&w, &cur)) == DHCP_MORE) {
        if (cur.code == target_code) {
            if (out_opt != NULL) {
                *out_opt = cur;
            }
            return DHCP_OK;
        }
    }
    if (rc < 0) {
        return rc;
    }
    return DHCP_ERR_NOT_FOUND;
}

/* ---- Typed option getters ---- */

WASM_EXPORT LONG dhcp_get_msg_type(const BYTE *pkt, DWORD len) {
    DHCP_OPT_VIEW v;
    LONG rc = dhcp_opt_find(pkt, len, DHCP_OPT_MSG_TYPE, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (v.len != 1u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (pkt[v.offset] < DHCP_MSG_DISCOVER || pkt[v.offset] > DHCP_MSG_INFORM) {
        return DHCP_ERR_BAD_MSG_TYPE;
    }
    return (LONG)pkt[v.offset];
}

WASM_EXPORT LONG dhcp_get_option_be32(
    const BYTE *pkt,
    DWORD len,
    BYTE code,
    DWORD *out_val
) {
    DHCP_OPT_VIEW v;
    LONG rc;
    if (out_val == NULL) {
        return DHCP_ERR_INVALID;
    }
    rc = dhcp_opt_find(pkt, len, code, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (v.len != 4u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    *out_val = dw_read_be32(pkt + v.offset);
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_get_subnet_mask(const BYTE *pkt, DWORD len, DWORD *out_ip) {
    return dhcp_get_option_be32(pkt, len, DHCP_OPT_SUBNET_MASK, out_ip);
}

WASM_EXPORT LONG dhcp_get_requested_ip(const BYTE *pkt, DWORD len, DWORD *out_ip) {
    return dhcp_get_option_be32(pkt, len, DHCP_OPT_REQUESTED_IP, out_ip);
}

WASM_EXPORT LONG dhcp_get_lease_time(const BYTE *pkt, DWORD len, DWORD *out_sec) {
    return dhcp_get_option_be32(pkt, len, DHCP_OPT_LEASE_TIME, out_sec);
}

WASM_EXPORT LONG dhcp_get_server_id(const BYTE *pkt, DWORD len, DWORD *out_ip) {
    return dhcp_get_option_be32(pkt, len, DHCP_OPT_SERVER_ID, out_ip);
}

WASM_EXPORT LONG dhcp_get_ipv4_list(
    const BYTE *pkt,
    DWORD len,
    BYTE code,
    DWORD *out_ips,
    DWORD max_ips
) {
    DHCP_OPT_VIEW v;
    DWORD count;
    DWORD i;
    LONG rc;

    if (out_ips == NULL && max_ips > 0u) {
        return DHCP_ERR_INVALID;
    }
    rc = dhcp_opt_find(pkt, len, code, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (v.len < 4u || (v.len & 3u) != 0u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    count = (DWORD)(v.len >> 2);
    if (count > max_ips) {
        count = max_ips;
    }
    for (i = 0u; i < count; i++) {
        out_ips[i] = dw_read_be32(pkt + v.offset + (i << 2));
    }
    return (LONG)count;
}

WASM_EXPORT LONG dhcp_get_routers(
    const BYTE *pkt,
    DWORD len,
    DWORD *out_ips,
    DWORD max_ips
) {
    return dhcp_get_ipv4_list(pkt, len, DHCP_OPT_ROUTER, out_ips, max_ips);
}

WASM_EXPORT LONG dhcp_get_dns(
    const BYTE *pkt,
    DWORD len,
    DWORD *out_ips,
    DWORD max_ips
) {
    return dhcp_get_ipv4_list(pkt, len, DHCP_OPT_DNS, out_ips, max_ips);
}

WASM_EXPORT LONG dhcp_get_option_bytes(
    const BYTE *pkt,
    DWORD len,
    BYTE code,
    BYTE *out_buf,
    DWORD cap
) {
    DHCP_OPT_VIEW v;
    LONG rc;

    rc = dhcp_opt_find(pkt, len, code, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (out_buf == NULL) {
        return (LONG)v.len;
    }
    if (cap < (DWORD)v.len) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    dw_memcpy(out_buf, pkt + v.offset, (DWORD)v.len);
    return (LONG)v.len;
}

WASM_EXPORT LONG dhcp_get_hostname(
    const BYTE *pkt,
    DWORD len,
    BYTE *out_buf,
    DWORD cap
) {
    DHCP_OPT_VIEW v;
    LONG rc = dhcp_opt_find(pkt, len, DHCP_OPT_HOSTNAME, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (v.len < 1u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (out_buf == NULL) {
        return (LONG)v.len;
    }
    if (cap < (DWORD)v.len) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    dw_memcpy(out_buf, pkt + v.offset, (DWORD)v.len);
    return (LONG)v.len;
}

WASM_EXPORT LONG dhcp_get_param_req_list(
    const BYTE *pkt,
    DWORD len,
    BYTE *out_buf,
    DWORD cap
) {
    return dhcp_get_option_bytes(pkt, len, DHCP_OPT_PARAM_REQ_LIST, out_buf, cap);
}

WASM_EXPORT LONG dhcp_get_client_id(
    const BYTE *pkt,
    DWORD len,
    BYTE *out_buf,
    DWORD cap
) {
    DHCP_OPT_VIEW v;
    LONG rc = dhcp_opt_find(pkt, len, DHCP_OPT_CLIENT_ID, &v);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (v.len < 2u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (out_buf == NULL) {
        return (LONG)v.len;
    }
    if (cap < (DWORD)v.len) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    dw_memcpy(out_buf, pkt + v.offset, (DWORD)v.len);
    return (LONG)v.len;
}

/* ---- Full packet validator and summary parser ---- */

WASM_EXPORT LONG dhcp_validate_packet(const BYTE *pkt, DWORD len) {
    DHCP_OPT_WALKER w;
    DHCP_OPT_VIEW cur;
    LONG rc;
    BYTE has_msg_type = 0u;

    if (pkt == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (len < DHCP_MIN_PACKET_LEN) {
        return DHCP_ERR_TRUNCATED;
    }
    if (pkt[DHCP_OFF_OP] != DHCP_OP_BOOTREQUEST &&
        pkt[DHCP_OFF_OP] != DHCP_OP_BOOTREPLY) {
        return DHCP_ERR_BAD_OP;
    }
    if (pkt[DHCP_OFF_HLEN] > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    rc = dhcp_opt_walk_init(&w, pkt, len, 1u);
    if (rc != DHCP_OK) {
        return rc;
    }
    while ((rc = dhcp_opt_walk_next(&w, &cur)) == DHCP_MORE) {
        rc = dw_validate_option_shape(cur.code, cur.len, pkt + cur.offset);
        if (rc != DHCP_OK) {
            return rc;
        }
        if (cur.code == DHCP_OPT_MSG_TYPE) {
            has_msg_type = 1u;
        }
    }
    if (rc < 0) {
        return rc;
    }
    if (!has_msg_type) {
        return DHCP_ERR_BAD_MSG_TYPE;
    }
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_parse_summary(
    const BYTE *pkt,
    DWORD len,
    DHCP_SUMMARY *out_sum
) {
    DHCP_OPT_WALKER w;
    DHCP_OPT_VIEW cur;
    LONG rc;

    if (pkt == NULL || out_sum == NULL) {
        return DHCP_ERR_INVALID;
    }
    dw_memset(out_sum, 0u, (DWORD)sizeof(*out_sum));

    rc = dhcp_header_unpack(pkt, len, &out_sum->header);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_opt_walk_init(&w, pkt, len, 1u);
    if (rc != DHCP_OK) {
        return rc;
    }
    while ((rc = dhcp_opt_walk_next(&w, &cur)) == DHCP_MORE) {
        const BYTE *val = pkt + cur.offset;
        LONG shape_rc = dw_validate_option_shape(cur.code, cur.len, val);
        if (shape_rc != DHCP_OK) {
            return shape_rc;
        }
        out_sum->total_options++;

        switch (cur.code) {
        case DHCP_OPT_MSG_TYPE:
            out_sum->has_msg_type = 1u;
            out_sum->msg_type = val[0];
            break;
        case DHCP_OPT_SUBNET_MASK:
            out_sum->has_subnet_mask = 1u;
            out_sum->subnet_mask = dw_read_be32(val);
            break;
        case DHCP_OPT_ROUTER: {
            DWORD count = (DWORD)(cur.len >> 2);
            DWORD i;
            for (i = 0u; i < count && out_sum->router_count < DHCP_MAX_ROUTERS; i++) {
                out_sum->routers[out_sum->router_count++] =
                    dw_read_be32(val + (i << 2));
            }
            break;
        }
        case DHCP_OPT_DNS: {
            DWORD count = (DWORD)(cur.len >> 2);
            DWORD i;
            for (i = 0u; i < count && out_sum->dns_count < DHCP_MAX_DNS; i++) {
                out_sum->dns[out_sum->dns_count++] =
                    dw_read_be32(val + (i << 2));
            }
            break;
        }
        case DHCP_OPT_HOSTNAME: {
            DWORD n = (DWORD)cur.len;
            if (n > DHCP_MAX_HOSTNAME) {
                n = DHCP_MAX_HOSTNAME;
            }
            dw_memcpy(out_sum->hostname, val, n);
            out_sum->hostname_len = n;
            break;
        }
        case DHCP_OPT_REQUESTED_IP:
            out_sum->has_requested_ip = 1u;
            out_sum->requested_ip = dw_read_be32(val);
            break;
        case DHCP_OPT_LEASE_TIME:
            out_sum->has_lease_time = 1u;
            out_sum->lease_time = dw_read_be32(val);
            break;
        case DHCP_OPT_OVERLOAD:
            out_sum->overload = val[0];
            break;
        case DHCP_OPT_SERVER_ID:
            out_sum->has_server_id = 1u;
            out_sum->server_id = dw_read_be32(val);
            break;
        case DHCP_OPT_PARAM_REQ_LIST: {
            DWORD n = (DWORD)cur.len;
            if (n > DHCP_MAX_PRL) {
                n = DHCP_MAX_PRL;
            }
            dw_memcpy(out_sum->prl, val, n);
            out_sum->prl_len = n;
            break;
        }
        case DHCP_OPT_RENEWAL_T1:
            out_sum->has_t1 = 1u;
            out_sum->renewal_t1 = dw_read_be32(val);
            break;
        case DHCP_OPT_REBINDING_T2:
            out_sum->has_t2 = 1u;
            out_sum->rebinding_t2 = dw_read_be32(val);
            break;
        case DHCP_OPT_CLIENT_ID: {
            DWORD n = (DWORD)cur.len;
            if (n > DHCP_MAX_CLIENT_ID) {
                n = DHCP_MAX_CLIENT_ID;
            }
            dw_memcpy(out_sum->client_id, val, n);
            out_sum->client_id_len = n;
            break;
        }
        default:
            break;
        }
    }
    if (rc < 0) {
        return rc;
    }
    out_sum->saw_end = w.saw_end;
    return DHCP_OK;
}

/* ---- TLV option builder API ---- */

WASM_EXPORT LONG dhcp_builder_init(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD cap,
    const DHCP_HEADER *hdr
) {
    LONG rc;
    if (b == NULL || buf == NULL || hdr == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (cap < DHCP_MIN_PACKET_LEN + 1u) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    dw_memset(buf, 0u, DHCP_MIN_PACKET_LEN);
    rc = dhcp_header_pack(hdr, buf, cap);
    if (rc < 0) {
        return rc;
    }
    dw_write_be32(buf + DHCP_OFF_MAGIC, DHCP_MAGIC_COOKIE);
    b->buf_ptr_unused = 0u;
    b->finalized = 0u;
    b->reserved = 0u;
    b->cap = cap;
    b->pos = DHCP_OFF_OPTIONS;
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_builder_add_pad(DHCP_BUILDER *b, BYTE *buf, DWORD count) {
    if (b == NULL || buf == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (b->finalized) {
        return DHCP_ERR_FINALIZED;
    }
    if (b->pos > b->cap || b->cap - b->pos < count + 1u) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    if (count > 0u) {
        dw_memset(buf + b->pos, DHCP_OPT_PAD, count);
        b->pos += count;
    }
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_builder_add_raw(
    DHCP_BUILDER *b,
    BYTE *buf,
    BYTE code,
    const BYTE *val,
    DWORD val_len
) {
    return dw_builder_append_raw(buf, b, code, val, val_len);
}

WASM_EXPORT LONG dhcp_builder_add_msg_type(
    DHCP_BUILDER *b,
    BYTE *buf,
    BYTE msg_type
) {
    if (msg_type < DHCP_MSG_DISCOVER || msg_type > DHCP_MSG_INFORM) {
        return DHCP_ERR_BAD_MSG_TYPE;
    }
    return dw_builder_append_raw(buf, b, DHCP_OPT_MSG_TYPE, &msg_type, 1u);
}

WASM_EXPORT LONG dhcp_builder_add_subnet_mask(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD mask
) {
    return dw_builder_append_be32(buf, b, DHCP_OPT_SUBNET_MASK, mask);
}

WASM_EXPORT LONG dhcp_builder_add_routers(
    DHCP_BUILDER *b,
    BYTE *buf,
    const DWORD *ips,
    DWORD count
) {
    DWORD i;
    BYTE tmp[4];
    if (b == NULL || buf == NULL || ips == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (b->finalized) {
        return DHCP_ERR_FINALIZED;
    }
    if (count == 0u || count > 63u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (b->pos > b->cap || b->cap - b->pos < 2u + (count << 2) + 1u) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    buf[b->pos++] = DHCP_OPT_ROUTER;
    buf[b->pos++] = (BYTE)(count << 2);
    for (i = 0u; i < count; i++) {
        dw_write_be32(tmp, ips[i]);
        dw_memcpy(buf + b->pos, tmp, 4u);
        b->pos += 4u;
    }
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_builder_add_dns(
    DHCP_BUILDER *b,
    BYTE *buf,
    const DWORD *ips,
    DWORD count
) {
    DWORD i;
    BYTE tmp[4];
    if (b == NULL || buf == NULL || ips == NULL) {
        return DHCP_ERR_INVALID;
    }
    if (b->finalized) {
        return DHCP_ERR_FINALIZED;
    }
    if (count == 0u || count > 63u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    if (b->pos > b->cap || b->cap - b->pos < 2u + (count << 2) + 1u) {
        return DHCP_ERR_BUFFER_SMALL;
    }
    buf[b->pos++] = DHCP_OPT_DNS;
    buf[b->pos++] = (BYTE)(count << 2);
    for (i = 0u; i < count; i++) {
        dw_write_be32(tmp, ips[i]);
        dw_memcpy(buf + b->pos, tmp, 4u);
        b->pos += 4u;
    }
    return DHCP_OK;
}

WASM_EXPORT LONG dhcp_builder_add_hostname(
    DHCP_BUILDER *b,
    BYTE *buf,
    const BYTE *name,
    DWORD name_len
) {
    if (name_len == 0u || name_len > 255u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    return dw_builder_append_raw(buf, b, DHCP_OPT_HOSTNAME, name, name_len);
}

WASM_EXPORT LONG dhcp_builder_add_requested_ip(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD ip
) {
    return dw_builder_append_be32(buf, b, DHCP_OPT_REQUESTED_IP, ip);
}

WASM_EXPORT LONG dhcp_builder_add_lease_time(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD seconds
) {
    return dw_builder_append_be32(buf, b, DHCP_OPT_LEASE_TIME, seconds);
}

WASM_EXPORT LONG dhcp_builder_add_server_id(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD server_ip
) {
    return dw_builder_append_be32(buf, b, DHCP_OPT_SERVER_ID, server_ip);
}

WASM_EXPORT LONG dhcp_builder_add_param_req_list(
    DHCP_BUILDER *b,
    BYTE *buf,
    const BYTE *codes,
    DWORD count
) {
    if (count == 0u || count > 255u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    return dw_builder_append_raw(buf, b, DHCP_OPT_PARAM_REQ_LIST, codes, count);
}

WASM_EXPORT LONG dhcp_builder_add_client_id(
    DHCP_BUILDER *b,
    BYTE *buf,
    const BYTE *cid,
    DWORD cid_len
) {
    if (cid_len < 2u || cid_len > 255u) {
        return DHCP_ERR_BAD_LENGTH;
    }
    return dw_builder_append_raw(buf, b, DHCP_OPT_CLIENT_ID, cid, cid_len);
}

WASM_EXPORT LONG dhcp_builder_add_end(
    DHCP_BUILDER *b,
    BYTE *buf,
    DWORD min_packet_len
) {
    return dw_builder_finish(buf, b, min_packet_len);
}

/* ---- Complete DISCOVER / REQUEST / RELEASE / DECLINE / INFORM builders ---- */

WASM_EXPORT LONG dhcp_build_discover(
    BYTE *out,
    DWORD cap,
    DWORD xid,
    WORD flags,
    const BYTE *chaddr,
    BYTE hlen,
    const BYTE *hostname,
    DWORD hostname_len,
    const BYTE *prl,
    DWORD prl_len,
    const BYTE *client_id,
    DWORD client_id_len
) {
    DHCP_HEADER hdr;
    DHCP_BUILDER b;
    LONG rc;

    if (out == NULL || (hlen > 0u && chaddr == NULL)) {
        return DHCP_ERR_INVALID;
    }
    if (hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    dw_memset(&hdr, 0u, (DWORD)sizeof(hdr));
    hdr.op = DHCP_OP_BOOTREQUEST;
    hdr.htype = DHCP_HTYPE_ETHERNET;
    hdr.hlen = hlen;
    hdr.xid = xid;
    hdr.flags = flags;
    if (hlen > 0u) {
        dw_memcpy(hdr.chaddr, chaddr, (DWORD)hlen);
    }

    rc = dhcp_builder_init(&b, out, cap, &hdr);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_builder_add_msg_type(&b, out, DHCP_MSG_DISCOVER);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (client_id != NULL && client_id_len > 0u) {
        rc = dhcp_builder_add_client_id(&b, out, client_id, client_id_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (hostname != NULL && hostname_len > 0u) {
        rc = dhcp_builder_add_hostname(&b, out, hostname, hostname_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (prl != NULL && prl_len > 0u) {
        rc = dhcp_builder_add_param_req_list(&b, out, prl, prl_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    return dhcp_builder_add_end(&b, out, DHCP_BOOTP_MIN_LEN);
}

WASM_EXPORT LONG dhcp_build_request(
    BYTE *out,
    DWORD cap,
    DWORD xid,
    WORD flags,
    DWORD ciaddr,
    const BYTE *chaddr,
    BYTE hlen,
    DWORD requested_ip,
    DWORD server_id,
    const BYTE *hostname,
    DWORD hostname_len,
    const BYTE *prl,
    DWORD prl_len,
    const BYTE *client_id,
    DWORD client_id_len
) {
    DHCP_HEADER hdr;
    DHCP_BUILDER b;
    LONG rc;

    if (out == NULL || (hlen > 0u && chaddr == NULL)) {
        return DHCP_ERR_INVALID;
    }
    if (hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    dw_memset(&hdr, 0u, (DWORD)sizeof(hdr));
    hdr.op = DHCP_OP_BOOTREQUEST;
    hdr.htype = DHCP_HTYPE_ETHERNET;
    hdr.hlen = hlen;
    hdr.xid = xid;
    hdr.flags = flags;
    hdr.ciaddr = ciaddr;
    if (hlen > 0u) {
        dw_memcpy(hdr.chaddr, chaddr, (DWORD)hlen);
    }

    rc = dhcp_builder_init(&b, out, cap, &hdr);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_builder_add_msg_type(&b, out, DHCP_MSG_REQUEST);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (requested_ip != 0u) {
        rc = dhcp_builder_add_requested_ip(&b, out, requested_ip);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (server_id != 0u) {
        rc = dhcp_builder_add_server_id(&b, out, server_id);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (client_id != NULL && client_id_len > 0u) {
        rc = dhcp_builder_add_client_id(&b, out, client_id, client_id_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (hostname != NULL && hostname_len > 0u) {
        rc = dhcp_builder_add_hostname(&b, out, hostname, hostname_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (prl != NULL && prl_len > 0u) {
        rc = dhcp_builder_add_param_req_list(&b, out, prl, prl_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    return dhcp_builder_add_end(&b, out, DHCP_BOOTP_MIN_LEN);
}

WASM_EXPORT LONG dhcp_build_release(
    BYTE *out,
    DWORD cap,
    DWORD xid,
    DWORD ciaddr,
    const BYTE *chaddr,
    BYTE hlen,
    DWORD server_id,
    const BYTE *client_id,
    DWORD client_id_len
) {
    DHCP_HEADER hdr;
    DHCP_BUILDER b;
    LONG rc;

    if (out == NULL || (hlen > 0u && chaddr == NULL)) {
        return DHCP_ERR_INVALID;
    }
    if (hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    dw_memset(&hdr, 0u, (DWORD)sizeof(hdr));
    hdr.op = DHCP_OP_BOOTREQUEST;
    hdr.htype = DHCP_HTYPE_ETHERNET;
    hdr.hlen = hlen;
    hdr.xid = xid;
    hdr.ciaddr = ciaddr;
    if (hlen > 0u) {
        dw_memcpy(hdr.chaddr, chaddr, (DWORD)hlen);
    }

    rc = dhcp_builder_init(&b, out, cap, &hdr);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_builder_add_msg_type(&b, out, DHCP_MSG_RELEASE);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (server_id != 0u) {
        rc = dhcp_builder_add_server_id(&b, out, server_id);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (client_id != NULL && client_id_len > 0u) {
        rc = dhcp_builder_add_client_id(&b, out, client_id, client_id_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    return dhcp_builder_add_end(&b, out, DHCP_BOOTP_MIN_LEN);
}

WASM_EXPORT LONG dhcp_build_decline(
    BYTE *out,
    DWORD cap,
    DWORD xid,
    const BYTE *chaddr,
    BYTE hlen,
    DWORD requested_ip,
    DWORD server_id,
    const BYTE *client_id,
    DWORD client_id_len
) {
    DHCP_HEADER hdr;
    DHCP_BUILDER b;
    LONG rc;

    if (out == NULL || (hlen > 0u && chaddr == NULL)) {
        return DHCP_ERR_INVALID;
    }
    if (hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    dw_memset(&hdr, 0u, (DWORD)sizeof(hdr));
    hdr.op = DHCP_OP_BOOTREQUEST;
    hdr.htype = DHCP_HTYPE_ETHERNET;
    hdr.hlen = hlen;
    hdr.xid = xid;
    if (hlen > 0u) {
        dw_memcpy(hdr.chaddr, chaddr, (DWORD)hlen);
    }

    rc = dhcp_builder_init(&b, out, cap, &hdr);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_builder_add_msg_type(&b, out, DHCP_MSG_DECLINE);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (requested_ip != 0u) {
        rc = dhcp_builder_add_requested_ip(&b, out, requested_ip);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (server_id != 0u) {
        rc = dhcp_builder_add_server_id(&b, out, server_id);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (client_id != NULL && client_id_len > 0u) {
        rc = dhcp_builder_add_client_id(&b, out, client_id, client_id_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    return dhcp_builder_add_end(&b, out, DHCP_BOOTP_MIN_LEN);
}

WASM_EXPORT LONG dhcp_build_inform(
    BYTE *out,
    DWORD cap,
    DWORD xid,
    DWORD ciaddr,
    const BYTE *chaddr,
    BYTE hlen,
    const BYTE *hostname,
    DWORD hostname_len,
    const BYTE *prl,
    DWORD prl_len,
    const BYTE *client_id,
    DWORD client_id_len
) {
    DHCP_HEADER hdr;
    DHCP_BUILDER b;
    LONG rc;

    if (out == NULL || (hlen > 0u && chaddr == NULL)) {
        return DHCP_ERR_INVALID;
    }
    if (hlen > DHCP_CHADDR_LEN) {
        return DHCP_ERR_BAD_HLEN;
    }
    dw_memset(&hdr, 0u, (DWORD)sizeof(hdr));
    hdr.op = DHCP_OP_BOOTREQUEST;
    hdr.htype = DHCP_HTYPE_ETHERNET;
    hdr.hlen = hlen;
    hdr.xid = xid;
    hdr.ciaddr = ciaddr;
    if (hlen > 0u) {
        dw_memcpy(hdr.chaddr, chaddr, (DWORD)hlen);
    }

    rc = dhcp_builder_init(&b, out, cap, &hdr);
    if (rc != DHCP_OK) {
        return rc;
    }
    rc = dhcp_builder_add_msg_type(&b, out, DHCP_MSG_INFORM);
    if (rc != DHCP_OK) {
        return rc;
    }
    if (client_id != NULL && client_id_len > 0u) {
        rc = dhcp_builder_add_client_id(&b, out, client_id, client_id_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (hostname != NULL && hostname_len > 0u) {
        rc = dhcp_builder_add_hostname(&b, out, hostname, hostname_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    if (prl != NULL && prl_len > 0u) {
        rc = dhcp_builder_add_param_req_list(&b, out, prl, prl_len);
        if (rc != DHCP_OK) {
            return rc;
        }
    }
    return dhcp_builder_add_end(&b, out, DHCP_BOOTP_MIN_LEN);
}

/* ---- Diagnostic name lookup helpers ---- */

WASM_EXPORT LONG dhcp_msg_type_name(BYTE msg_type, BYTE *out, DWORD cap) {
    const char *s;
    switch (msg_type) {
    case DHCP_MSG_DISCOVER: s = "DISCOVER"; break;
    case DHCP_MSG_OFFER:    s = "OFFER";    break;
    case DHCP_MSG_REQUEST:  s = "REQUEST";  break;
    case DHCP_MSG_DECLINE:  s = "DECLINE";  break;
    case DHCP_MSG_ACK:      s = "ACK";      break;
    case DHCP_MSG_NAK:      s = "NAK";      break;
    case DHCP_MSG_RELEASE:  s = "RELEASE";  break;
    case DHCP_MSG_INFORM:   s = "INFORM";   break;
    default: return DHCP_ERR_BAD_MSG_TYPE;
    }
    return (LONG)dw_str_copy(out, cap, s);
}

WASM_EXPORT LONG dhcp_opt_name(BYTE opt_code, BYTE *out, DWORD cap) {
    const char *s;
    switch (opt_code) {
    case DHCP_OPT_PAD:            s = "PAD";            break;
    case DHCP_OPT_SUBNET_MASK:    s = "SUBNET_MASK";    break;
    case DHCP_OPT_ROUTER:         s = "ROUTER";         break;
    case DHCP_OPT_DNS:            s = "DNS";            break;
    case DHCP_OPT_HOSTNAME:       s = "HOSTNAME";       break;
    case DHCP_OPT_REQUESTED_IP:   s = "REQUESTED_IP";   break;
    case DHCP_OPT_LEASE_TIME:     s = "LEASE_TIME";     break;
    case DHCP_OPT_OVERLOAD:       s = "OVERLOAD";       break;
    case DHCP_OPT_MSG_TYPE:       s = "MSG_TYPE";       break;
    case DHCP_OPT_SERVER_ID:      s = "SERVER_ID";      break;
    case DHCP_OPT_PARAM_REQ_LIST: s = "PARAM_REQ_LIST"; break;
    case DHCP_OPT_RENEWAL_T1:     s = "RENEWAL_T1";     break;
    case DHCP_OPT_REBINDING_T2:   s = "REBINDING_T2";   break;
    case DHCP_OPT_CLIENT_ID:      s = "CLIENT_ID";      break;
    case DHCP_OPT_END:            s = "END";            break;
    default: return DHCP_ERR_NOT_FOUND;
    }
    return (LONG)dw_str_copy(out, cap, s);
}
