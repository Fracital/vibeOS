/*
 * NT 5.1 (Windows XP) NetBT (NetBIOS over TCP/IP) core logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/netbt/inc/types.h:     NETBIOS_NAME_SIZE (16), MAX_SCOPE_LENGTH (255),
 *                                MAX_LABEL_LENGTH (63), PTR_TO_NAME / PTR_SIGNATURE (0xC0),
 *                                tSESSIONHDR, tSESSIONERROR, tSESSIONRETARGET,
 *                                NBT_SESSION_* types/flags/errors,
 *                                tNAMEHDR, tQUESTIONMODS, tGENERALRR, tQUERYRESP,
 *                                tADDSTRUCT, tNODENAME, tSTATISTICS,
 *                                OP_*, FL_*, QUEST_*, RR_*, RCODE codes,
 *                                NBT_NAMESERVICE_UDP_PORT (137),
 *                                NBT_DATAGRAM_UDP_PORT (138),
 *                                NBT_SESSION_TCP_PORT (139),
 *                                NBT_SMB_SESSION_TCP_PORT (445),
 *                                NBT_MINIMUM_* packet length constants
 *   - net/netbt/sys/nbtutils.c:  ConvertToHalfAscii, ConvertToAscii, Nbt_inet_addr
 *   - net/netbt/sys/inbound.c:   PTR_SIGNATURE compression pointer validation
 *   - net/netbt/sys/udpsend.c:   PTR_TO_NAME compression pointer encoding
 *   - public/sdk/inc/nb30.h:     NCBNAMSZ (16), NAME_FLAGS_MASK, GROUP_NAME,
 *                                UNIQUE_NAME, REGISTERING, REGISTERED,
 *                                DEREGISTERED, DUPLICATE, DUPLICATE_DEREG
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS            ((NTSTATUS)0x00000000U)
#define STATUS_UNSUCCESSFUL       ((NTSTATUS)0xC0000001U)
#define STATUS_INVALID_PARAMETER  ((NTSTATUS)0xC000000DU)
#define STATUS_BUFFER_TOO_SMALL   ((NTSTATUS)0xC0000023U)
#define STATUS_BAD_NETWORK_NAME   ((NTSTATUS)0xC00000CCU)
#define STATUS_DATA_ERROR         ((NTSTATUS)0xC000003EU)

/* ---- NetBT / RFC 1001 / RFC 1002 constants (net/netbt/inc/types.h) ---- */

#define NETBIOS_NAME_SIZE             16U
#define HALF_ASCII_NAME_SIZE          (NETBIOS_NAME_SIZE * 2U)
#define MAX_SCOPE_LENGTH              255U
#define MAX_LABEL_LENGTH              63U
#define MAX_NBT_DGRAM_SIZE            512U

#define PTR_TO_NAME                   0xC0U
#define PTR_SIGNATURE                 0xC0U
#define PTR_OFFSET_MASK               0x3FFFU
#define MAX_PTR_JUMPS                 16U

/* Ports */
#define NBT_NAMESERVICE_UDP_PORT      137U
#define NBT_DATAGRAM_UDP_PORT         138U
#define NBT_SESSION_TCP_PORT          139U
#define NBT_SMB_SESSION_TCP_PORT      445U

/* Session Header types (RFC 1002 section 4.3) */
#define NBT_SESSION_MESSAGE           0x00U
#define NBT_SESSION_REQUEST           0x81U
#define NBT_POSITIVE_SESSION_RESPONSE 0x82U
#define NBT_NEGATIVE_SESSION_RESPONSE 0x83U
#define NBT_RETARGET_SESSION_RESPONSE 0x84U
#define NBT_SESSION_KEEP_ALIVE        0x85U
#define NBT_SESSION_FLAGS_DEFAULT     0x00U
#define NBT_SESSION_MAX_LENGTH17      0x1FFFFU

/* Negative session response error codes */
#define SESSION_NOT_LISTENING_ON_CALLED_NAME   0x80U
#define SESSION_NOT_LISTENING_FOR_CALLING_NAME 0x81U
#define SESSION_CALLED_NAME_NOT_PRESENT        0x82U
#define SESSION_CALLED_NAME_PRESENT_NO_RESRC   0x83U
#define SESSION_UNSPECIFIED_ERROR              0x8FU

/* NBNS header size and question/RR types */
#define NBNS_HEADER_SIZE              12U
#define QUEST_NETBIOS                 0x0020U
#define QUEST_STATUS                  0x0021U
#define QUEST_CLASS                   0x0001U
#define RR_ADDRESS                    0x0001U
#define RR_NS                         0x0002U
#define RR_CNAME                      0x0005U
#define RR_NULL_WACK                  0x000AU
#define RR_PTR                        0x000CU
#define RR_NETBIOS                    0x0020U
#define RR_STATUS                     0x0021U
#define RR_INTERNET                   0x0001U

/* NBNS wire-order (big-endian) opcode/flag values */
#define NBNS_OP_QUERY                 0U
#define NBNS_OP_REGISTRATION          5U
#define NBNS_OP_RELEASE               6U
#define NBNS_OP_WACK                  7U
#define NBNS_OP_REFRESH               8U
#define NBNS_OP_REFRESH_UB            9U
#define NBNS_OP_REGISTER_MULTI        15U

#define NBNS_RCODE_NOERROR            0U
#define NBNS_RCODE_FORMAT_ERR         1U
#define NBNS_RCODE_SERVER_ERR         2U
#define NBNS_RCODE_NAME_ERR           3U
#define NBNS_RCODE_UNSUPP_ERR         4U
#define NBNS_RCODE_REFUSED_ERR        5U
#define NBNS_RCODE_ACTIVE_ERR         6U
#define NBNS_RCODE_CONFLICT_ERR       7U

/* NT 5.1 tNAMEHDR.OpCodeFlags little-endian bit definitions */
#define NT_OP_RESPONSE                0x0080U
#define NT_OP_REGISTRATION            0x0028U
#define NT_OP_REGISTER_MULTI          0x0078U
#define NT_OP_RELEASE                 0x0030U
#define NT_OP_WACK                    0x0038U
#define NT_OP_REFRESH                 0x0040U
#define NT_OP_REFRESH_UB              0x0048U
#define NT_FL_RCODE                   0x0F00U
#define NT_FL_AUTHORITY               0x0004U
#define NT_FL_TRUNCFLAG               0x0002U
#define NT_FL_RECURDESIRE             0x0001U
#define NT_FL_RECURAVAIL              0x8000U
#define NT_FL_BROADCAST               0x1000U

/* Minimum packet sizes (net/netbt/inc/types.h) */
#define NBT_MINIMUM_QUERY             50U
#define NBT_MINIMUM_QUERYRESPONSE     56U
#define NBT_MINIMUM_WACK              58U
#define NBT_MINIMUM_REGRESPONSE       62U
#define NBT_MINIMUM_REGREQUEST        68U
#define tADDSTRUCT_SIZE               6U

/* nb30.h name flag bits */
#define NB30_NAME_FLAGS_MASK          0x87U
#define NB30_GROUP_NAME               0x80U
#define NB30_UNIQUE_NAME              0x00U
#define NB30_REGISTERING              0x00U
#define NB30_REGISTERED               0x04U
#define NB30_DEREGISTERED             0x05U
#define NB30_DUPLICATE                0x06U
#define NB30_DUPLICATE_DEREG          0x07U

/* Static pool limits */
#define NETBT_SCRATCH_SIZE            4096U
#define NETBT_AUX_SIZE                1024U
#define NETBT_MAX_QUESTIONS           4U
#define NETBT_MAX_RRS                 8U
#define NETBT_MAX_ADDRS_PER_RR        8U

/* ---- Parsed packet structures ---- */

typedef struct _NETBT_PARSED_QUESTION {
    BYTE   name[NETBIOS_NAME_SIZE];
    BYTE   has_netbios_name;
    BYTE   reserved;
    USHORT qtype;
    USHORT qclass;
    USHORT name_offset;
    USHORT scope_offset;
} NETBT_PARSED_QUESTION;

typedef struct _NETBT_PARSED_ADDR {
    USHORT nb_flags;
    USHORT reserved;
    ULONG  ipv4;
} NETBT_PARSED_ADDR;

typedef struct _NETBT_PARSED_RR {
    BYTE   name[NETBIOS_NAME_SIZE];
    BYTE   has_netbios_name;
    BYTE   section; /* 0 = answer, 1 = authority, 2 = additional */
    USHORT rr_type;
    USHORT rr_class;
    ULONG  ttl;
    USHORT rdlength;
    USHORT rdata_offset;
    USHORT nb_flags;
    USHORT addr_count;
    ULONG  ipv4;
    NETBT_PARSED_ADDR addrs[NETBT_MAX_ADDRS_PER_RR];
    BYTE   nbstat_num_names;
    BYTE   unit_id[6];
    BYTE   reserved;
} NETBT_PARSED_RR;

typedef struct _NETBT_PARSED_NBNS {
    USHORT tx_id;
    USHORT wire_flags;
    USHORT nt_flags;
    USHORT qd_count;
    USHORT an_count;
    USHORT ns_count;
    USHORT ar_count;
    USHORT parsed_questions;
    USHORT parsed_rrs;
    ULONG  total_consumed;
    NETBT_PARSED_QUESTION questions[NETBT_MAX_QUESTIONS];
    NETBT_PARSED_RR       rrs[NETBT_MAX_RRS];
} NETBT_PARSED_NBNS;

/* ---- Static state pools ---- */

static BYTE              g_scratch[NETBT_SCRATCH_SIZE];
static BYTE              g_aux[NETBT_AUX_SIZE];
static NETBT_PARSED_NBNS g_parsed;
static NTSTATUS          g_last_error = STATUS_SUCCESS;

/* ---- Freestanding internal memory helpers ---- */

static void netbt_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void netbt_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static BYTE netbt_to_upper_ascii(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32U);
    }
    return c;
}

static USHORT netbt_read_be16(const BYTE *p) {
    return (USHORT)(((USHORT)p[0] << 8) | (USHORT)p[1]);
}

static void netbt_write_be16(BYTE *p, USHORT v) {
    p[0] = (BYTE)((v >> 8) & 0xFFU);
    p[1] = (BYTE)(v & 0xFFU);
}

static ULONG netbt_read_be32(const BYTE *p) {
    return ((ULONG)p[0] << 24) |
           ((ULONG)p[1] << 16) |
           ((ULONG)p[2] << 8)  |
           ((ULONG)p[3]);
}

static void netbt_write_be32(BYTE *p, ULONG v) {
    p[0] = (BYTE)((v >> 24) & 0xFFU);
    p[1] = (BYTE)((v >> 16) & 0xFFU);
    p[2] = (BYTE)((v >> 8)  & 0xFFU);
    p[3] = (BYTE)(v & 0xFFU);
}

static NTSTATUS netbt_fail(NTSTATUS st) {
    g_last_error = st;
    return st;
}

/* ---- Buffer and state exports ---- */

WASM_EXPORT BYTE *netbt_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT ULONG netbt_get_scratch_size(void) {
    return NETBT_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *netbt_get_aux_ptr(void) {
    return g_aux;
}

WASM_EXPORT ULONG netbt_get_aux_size(void) {
    return NETBT_AUX_SIZE;
}

WASM_EXPORT BYTE *netbt_get_parsed_ptr(void) {
    return (BYTE *)&g_parsed;
}

WASM_EXPORT ULONG netbt_get_parsed_size(void) {
    return (ULONG)sizeof(g_parsed);
}

WASM_EXPORT ULONG netbt_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void netbt_reset(void) {
    netbt_zero(g_scratch, sizeof(g_scratch));
    netbt_zero(g_aux, sizeof(g_aux));
    netbt_zero(&g_parsed, sizeof(g_parsed));
    g_last_error = STATUS_SUCCESS;
}

/* ---- NetBIOS 16-byte name helpers (nb30.h / RFC 1001) ---- */

WASM_EXPORT ULONG netbt_name_pad(
    const BYTE *src,
    ULONG src_len,
    BYTE suffix,
    BYTE uppercase,
    BYTE *dst16
) {
    ULONG i;
    ULONG copy_len;

    if (!dst16 || (!src && src_len > 0)) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }

    copy_len = src_len;
    if (copy_len > NETBIOS_NAME_SIZE - 1U) {
        copy_len = NETBIOS_NAME_SIZE - 1U;
    }

    for (i = 0; i < NETBIOS_NAME_SIZE - 1U; i++) {
        if (i < copy_len) {
            BYTE ch = src[i];
            if (ch == 0U) {
                break;
            }
            dst16[i] = uppercase ? netbt_to_upper_ascii(ch) : ch;
        } else {
            break;
        }
    }
    for (; i < NETBIOS_NAME_SIZE - 1U; i++) {
        dst16[i] = (BYTE)' ';
    }
    dst16[NETBIOS_NAME_SIZE - 1U] = suffix;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_name_get_suffix(const BYTE *name16) {
    if (!name16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    return (ULONG)name16[NETBIOS_NAME_SIZE - 1U];
}

WASM_EXPORT ULONG netbt_name_set_suffix(BYTE *name16, BYTE suffix) {
    if (!name16) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    name16[NETBIOS_NAME_SIZE - 1U] = suffix;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_name_trimmed_len(const BYTE *name16) {
    ULONG len = NETBIOS_NAME_SIZE - 1U;
    if (!name16) {
        return 0U;
    }
    while (len > 0U && name16[len - 1U] == (BYTE)' ') {
        len--;
    }
    return len;
}

WASM_EXPORT ULONG netbt_name_equal(
    const BYTE *a16,
    const BYTE *b16,
    BYTE case_insensitive
) {
    ULONG i;
    if (!a16 || !b16) {
        return 0U;
    }
    for (i = 0; i < NETBIOS_NAME_SIZE - 1U; i++) {
        BYTE ca = a16[i];
        BYTE cb = b16[i];
        if (case_insensitive) {
            ca = netbt_to_upper_ascii(ca);
            cb = netbt_to_upper_ascii(cb);
        }
        if (ca != cb) {
            return 0U;
        }
    }
    return (a16[NETBIOS_NAME_SIZE - 1U] == b16[NETBIOS_NAME_SIZE - 1U]) ? 1U : 0U;
}

WASM_EXPORT ULONG netbt_name_is_broadcast(const BYTE *name16) {
    if (!name16) {
        return 0U;
    }
    return (name16[0] == (BYTE)'*') ? 1U : 0U;
}

/*
 * Well-known NetBIOS 16th-byte suffix categories:
 *   0 = unknown / custom
 *   1 = workstation / domain (0x00)
 *   2 = messenger service (0x01, 0x03)
 *   3 = file server service (0x20)
 *   4 = domain master browser (0x1B)
 *   5 = domain controllers (0x1C)
 *   6 = master browser (0x1D)
 *   7 = browser service elections (0x1E)
 *   8 = NetDDE service (0x1F)
 */
WASM_EXPORT ULONG netbt_name_suffix_category(BYTE suffix) {
    switch (suffix) {
        case 0x00U: return 1U;
        case 0x01U:
        case 0x03U: return 2U;
        case 0x20U: return 3U;
        case 0x1BU: return 4U;
        case 0x1CU: return 5U;
        case 0x1DU: return 6U;
        case 0x1EU: return 7U;
        case 0x1FU: return 8U;
        default:    return 0U;
    }
}

WASM_EXPORT ULONG netbt_name_is_valid_nb30_flags(BYTE flags) {
    BYTE state = (BYTE)(flags & 0x07U);
    if ((flags & (BYTE)~NB30_NAME_FLAGS_MASK) != 0U) {
        return 0U;
    }
    if (state == NB30_REGISTERING ||
        state == NB30_REGISTERED ||
        state == NB30_DEREGISTERED ||
        state == NB30_DUPLICATE ||
        state == NB30_DUPLICATE_DEREG) {
        return 1U;
    }
    return 0U;
}

/* ---- Scope ID label encoding / decoding / loop-safe validation ---- */

WASM_EXPORT ULONG netbt_scope_encode(
    const BYTE *dotted_scope,
    ULONG scope_len,
    BYTE *dst,
    ULONG dst_cap,
    ULONG *out_len
) {
    ULONG pos = 0U;
    ULONG out = 0U;

    if (!dst || !out_len || (!dotted_scope && scope_len > 0U)) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }

    *out_len = 0U;

    /* Skip a single leading dot if provided (e.g. ".corp.example.com"). */
    if (scope_len > 0U && dotted_scope[0] == (BYTE)'.') {
        pos = 1U;
    }

    /* Empty scope encodes as a single terminating 0 byte. */
    if (pos >= scope_len) {
        if (dst_cap < 1U) {
            return netbt_fail(STATUS_BUFFER_TOO_SMALL);
        }
        dst[0] = 0U;
        *out_len = 1U;
        g_last_error = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    while (pos < scope_len) {
        ULONG label_start = pos;
        ULONG label_len;
        ULONG i;

        while (pos < scope_len && dotted_scope[pos] != (BYTE)'.') {
            if (dotted_scope[pos] == 0U) {
                return netbt_fail(STATUS_BAD_NETWORK_NAME);
            }
            pos++;
        }

        label_len = pos - label_start;
        if (label_len == 0U || label_len > MAX_LABEL_LENGTH) {
            return netbt_fail(STATUS_BAD_NETWORK_NAME);
        }

        if (out + 1U + label_len + 1U > MAX_SCOPE_LENGTH + 1U) {
            return netbt_fail(STATUS_BAD_NETWORK_NAME);
        }
        if (out + 1U + label_len + 1U > dst_cap) {
            return netbt_fail(STATUS_BUFFER_TOO_SMALL);
        }

        dst[out++] = (BYTE)label_len;
        for (i = 0U; i < label_len; i++) {
            dst[out++] = dotted_scope[label_start + i];
        }

        if (pos < scope_len && dotted_scope[pos] == (BYTE)'.') {
            pos++;
            /* Reject trailing dot producing an empty final label only if extra dots exist. */
            if (pos == scope_len) {
                break;
            }
        }
    }

    if (out + 1U > dst_cap) {
        return netbt_fail(STATUS_BUFFER_TOO_SMALL);
    }
    dst[out++] = 0U;
    *out_len = out;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/*
 * Loop-safe RFC 1002 / RFC 1035 label chain validator and decoder.
 * Tracks visited offsets to reject both self-loops and multi-hop pointer cycles.
 */
static NTSTATUS netbt_decode_labels_internal(
    const BYTE *pkt,
    ULONG pkt_len,
    ULONG offset,
    BYTE *dst,
    ULONG dst_cap,
    ULONG *out_str_len,
    ULONG *out_wire_consumed
) {
    ULONG cur = offset;
    ULONG consumed = 0U;
    ULONG jumped = 0U;
    ULONG jump_count = 0U;
    ULONG out = 0U;
    ULONG total_wire_len = 0U;
    BYTE  visited[64]; /* bitmap for offsets 0..511 */

    if (!pkt || offset >= pkt_len) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }

    netbt_zero(visited, sizeof(visited));

    for (;;) {
        BYTE len_byte;

        if (cur >= pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        /* Cycle check for offsets within the common 512-byte UDP packet range. */
        if (cur < 512U) {
            ULONG byte_idx = cur >> 3;
            BYTE  bit_mask = (BYTE)(1U << (cur & 7U));
            if ((visited[byte_idx] & bit_mask) != 0U) {
                return netbt_fail(STATUS_DATA_ERROR);
            }
            visited[byte_idx] |= bit_mask;
        }

        len_byte = pkt[cur];

        if (len_byte == 0U) {
            if (!jumped) {
                consumed = (cur - offset) + 1U;
            }
            break;
        }

        /* Compression pointer: top two bits set (0xC0). */
        if ((len_byte & 0xC0U) == PTR_SIGNATURE) {
            ULONG ptr_target;
            if (cur + 1U >= pkt_len) {
                return netbt_fail(STATUS_DATA_ERROR);
            }
            if (!jumped) {
                consumed = (cur - offset) + 2U;
                jumped = 1U;
            }
            ptr_target = (((ULONG)(len_byte & 0x3FU)) << 8) | (ULONG)pkt[cur + 1U];
            /* Reject pointers to self or out of packet bounds. */
            if (ptr_target >= pkt_len || ptr_target == cur) {
                return netbt_fail(STATUS_DATA_ERROR);
            }
            jump_count++;
            if (jump_count > MAX_PTR_JUMPS) {
                return netbt_fail(STATUS_DATA_ERROR);
            }
            cur = ptr_target;
            continue;
        }

        /* Reserved top-bit combinations (0x40, 0x80) are invalid per RFC 1035. */
        if ((len_byte & 0xC0U) != 0U) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        if (len_byte > MAX_LABEL_LENGTH) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        if (cur + 1U + (ULONG)len_byte > pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        total_wire_len += 1U + (ULONG)len_byte;
        if (total_wire_len > MAX_SCOPE_LENGTH) {
            return netbt_fail(STATUS_BAD_NETWORK_NAME);
        }

        if (dst) {
            ULONG i;
            if (out > 0U) {
                if (out + 1U > dst_cap) {
                    return netbt_fail(STATUS_BUFFER_TOO_SMALL);
                }
                dst[out++] = (BYTE)'.';
            }
            if (out + (ULONG)len_byte > dst_cap) {
                return netbt_fail(STATUS_BUFFER_TOO_SMALL);
            }
            for (i = 0U; i < (ULONG)len_byte; i++) {
                dst[out++] = pkt[cur + 1U + i];
            }
        }

        cur += 1U + (ULONG)len_byte;
    }

    if (dst && out < dst_cap) {
        dst[out] = 0U;
    }
    if (out_str_len) {
        *out_str_len = out;
    }
    if (out_wire_consumed) {
        *out_wire_consumed = consumed;
    }
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_scope_decode(
    const BYTE *wire,
    ULONG wire_len,
    ULONG offset,
    BYTE *dst,
    ULONG dst_cap,
    ULONG *out_str_len,
    ULONG *out_wire_consumed
) {
    if (!dst || !out_str_len || !out_wire_consumed) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    return netbt_decode_labels_internal(
        wire, wire_len, offset, dst, dst_cap, out_str_len, out_wire_consumed
    );
}

WASM_EXPORT ULONG netbt_decode_dns_name(
    const BYTE *pkt,
    ULONG pkt_len,
    ULONG offset,
    BYTE *dst,
    ULONG dst_cap,
    ULONG *out_len,
    ULONG *out_consumed
) {
    if (!dst || !out_len || !out_consumed) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    return netbt_decode_labels_internal(
        pkt, pkt_len, offset, dst, dst_cap, out_len, out_consumed
    );
}

WASM_EXPORT ULONG netbt_scope_validate_wire(
    const BYTE *wire,
    ULONG wire_len,
    ULONG offset,
    ULONG *out_consumed
) {
    if (!out_consumed) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    return netbt_decode_labels_internal(
        wire, wire_len, offset, NULL, 0U, NULL, out_consumed
    );
}

/* ---- RFC 1001/1002 first-level half-byte ASCII encoding / decoding ---- */

/*
 * Port of NT 5.1 ConvertToHalfAscii (net/netbt/sys/nbtutils.c).
 * Encodes 16-byte NetBIOS name as 0x20 followed by 32 'A'..'P' nibble chars,
 * followed by either wire-formatted scope (if scope_wire_len > 1) or 0x00.
 * Returns total bytes written, or 0 on error (setting g_last_error).
 */
WASM_EXPORT ULONG netbt_convert_to_half_ascii(
    BYTE *dst,
    ULONG dst_cap,
    const BYTE *name16,
    const BYTE *scope_wire,
    ULONG scope_wire_len
) {
    ULONG i;
    ULONG out = 0U;
    ULONG tail_len;

    if (!dst || !name16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }

    tail_len = (scope_wire && scope_wire_len > 1U) ? scope_wire_len : 1U;
    if (tail_len > (MAX_SCOPE_LENGTH + 1U)) {
        netbt_fail(STATUS_BAD_NETWORK_NAME);
        return 0U;
    }
    if (1U + HALF_ASCII_NAME_SIZE + tail_len > dst_cap) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }

    /* Length byte = 32 (0x20). */
    dst[out++] = (BYTE)HALF_ASCII_NAME_SIZE;

    /* Encode 16 bytes into 32 half-ascii chars ('A' + high_nibble, 'A' + low_nibble). */
    for (i = 0U; i < NETBIOS_NAME_SIZE; i++) {
        BYTE b = name16[i];
        dst[out++] = (BYTE)(((b >> 4) & 0x0FU) + (BYTE)'A');
        dst[out++] = (BYTE)((b & 0x0FU) + (BYTE)'A');
    }

    if (scope_wire && scope_wire_len > 1U) {
        netbt_copy(dst + out, scope_wire, scope_wire_len);
        out += scope_wire_len;
    } else {
        dst[out++] = 0U;
    }

    g_last_error = STATUS_SUCCESS;
    return out;
}

/*
 * Convenience encoder accepting a dotted ASCII scope string (e.g. "EXAMPLE.COM").
 */
WASM_EXPORT ULONG netbt_encode_name_dotted(
    BYTE *dst,
    ULONG dst_cap,
    const BYTE *name16,
    const BYTE *dotted_scope,
    ULONG scope_len
) {
    BYTE scope_wire[MAX_SCOPE_LENGTH + 2U];
    ULONG scope_wire_len = 0U;
    NTSTATUS st;

    st = netbt_scope_encode(dotted_scope, scope_len, scope_wire, sizeof(scope_wire), &scope_wire_len);
    if (st != STATUS_SUCCESS) {
        return 0U;
    }
    return netbt_convert_to_half_ascii(dst, dst_cap, name16, scope_wire, scope_wire_len);
}

/*
 * Port of NT 5.1 ConvertToAscii (net/netbt/sys/nbtutils.c) with strict
 * nibble validation ('A'..'P') and RFC 1002 compression pointer loop detection.
 *
 * Sets *name_wire_size_out to the bytes consumed in pkt starting at offset
 * (including the leading 0x20 length byte or 2-byte compression pointer).
 */
WASM_EXPORT ULONG netbt_convert_to_ascii(
    const BYTE *pkt,
    ULONG pkt_len,
    ULONG offset,
    BYTE *name16_out,
    ULONG *scope_offset_out,
    ULONG *name_wire_size_out
) {
    ULONG cur = offset;
    ULONG consumed = 0U;
    ULONG jumped = 0U;
    ULONG jump_count = 0U;
    ULONG i;
    ULONG scope_off;
    ULONG scope_consumed = 0U;
    BYTE  visited[64];
    NTSTATUS st;

    if (!pkt || !name16_out || offset >= pkt_len) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }

    netbt_zero(visited, sizeof(visited));

    /* Follow any leading compression pointers (e.g. 0xC00C in NBNS response RRs). */
    while (cur < pkt_len && (pkt[cur] & 0xC0U) == PTR_SIGNATURE) {
        ULONG ptr_target;

        if (cur < 512U) {
            ULONG byte_idx = cur >> 3;
            BYTE  bit_mask = (BYTE)(1U << (cur & 7U));
            if ((visited[byte_idx] & bit_mask) != 0U) {
                return netbt_fail(STATUS_DATA_ERROR);
            }
            visited[byte_idx] |= bit_mask;
        }

        if (cur + 1U >= pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }
        if (!jumped) {
            consumed = (cur - offset) + 2U;
            jumped = 1U;
        }
        ptr_target = (((ULONG)(pkt[cur] & 0x3FU)) << 8) | (ULONG)pkt[cur + 1U];
        if (ptr_target >= pkt_len || ptr_target == cur) {
            return netbt_fail(STATUS_DATA_ERROR);
        }
        jump_count++;
        if (jump_count > MAX_PTR_JUMPS) {
            return netbt_fail(STATUS_DATA_ERROR);
        }
        cur = ptr_target;
    }

    /* Expect 1-byte length 32 (0x20), 32 half-ascii bytes, and >= 1 byte scope/null. */
    if (cur + 1U + HALF_ASCII_NAME_SIZE >= pkt_len) {
        return netbt_fail(STATUS_UNSUCCESSFUL);
    }
    if (pkt[cur] != (BYTE)HALF_ASCII_NAME_SIZE) {
        return netbt_fail(STATUS_BAD_NETWORK_NAME);
    }

    /* Decode 32 bytes ('A'..'P') into 16 raw NetBIOS bytes. */
    for (i = 0U; i < NETBIOS_NAME_SIZE; i++) {
        BYTE hi = pkt[cur + 1U + i * 2U];
        BYTE lo = pkt[cur + 2U + i * 2U];
        if (hi < (BYTE)'A' || hi > (BYTE)'P' || lo < (BYTE)'A' || lo > (BYTE)'P') {
            return netbt_fail(STATUS_BAD_NETWORK_NAME);
        }
        name16_out[i] = (BYTE)(((hi - (BYTE)'A') << 4) | (lo - (BYTE)'A'));
    }

    scope_off = cur + 1U + HALF_ASCII_NAME_SIZE;
    st = netbt_decode_labels_internal(
        pkt, pkt_len, scope_off, NULL, 0U, NULL, &scope_consumed
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }

    /* NT 5.1 check: scope must not exceed (MAX_SCOPE_LENGTH + 1) - NETBIOS_NAME_SIZE. */
    if (scope_consumed > ((MAX_SCOPE_LENGTH + 1U) - NETBIOS_NAME_SIZE)) {
        return netbt_fail(STATUS_BAD_NETWORK_NAME);
    }

    if (!jumped) {
        consumed = 1U + HALF_ASCII_NAME_SIZE + scope_consumed;
    }

    if (scope_offset_out) {
        *scope_offset_out = scope_off;
    }
    if (name_wire_size_out) {
        *name_wire_size_out = consumed;
    }

    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- NetBT Session Service 4-byte header (RFC 1002 section 4.3) ---- */

WASM_EXPORT ULONG netbt_session_hdr_is_valid_type(BYTE type) {
    switch (type) {
        case NBT_SESSION_MESSAGE:
        case NBT_SESSION_REQUEST:
        case NBT_POSITIVE_SESSION_RESPONSE:
        case NBT_NEGATIVE_SESSION_RESPONSE:
        case NBT_RETARGET_SESSION_RESPONSE:
        case NBT_SESSION_KEEP_ALIVE:
            return 1U;
        default:
            return 0U;
    }
}

WASM_EXPORT ULONG netbt_session_hdr_build(
    BYTE *dst,
    ULONG dst_cap,
    BYTE type,
    BYTE flags,
    ULONG length17
) {
    BYTE out_flags;

    if (!dst) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    if (dst_cap < 4U) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    if (!netbt_session_hdr_is_valid_type(type)) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    /* Reserved bits 1..7 of flags must be zero; bit 0 is length bit 16. */
    if ((flags & 0xFEU) != 0U || length17 > NBT_SESSION_MAX_LENGTH17) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }

    out_flags = (BYTE)((flags & 0x01U) | ((length17 >> 16) & 0x01U));
    dst[0] = type;
    dst[1] = out_flags;
    netbt_write_be16(dst + 2, (USHORT)(length17 & 0xFFFFU));
    g_last_error = STATUS_SUCCESS;
    return 4U;
}

WASM_EXPORT ULONG netbt_session_hdr_parse(
    const BYTE *src,
    ULONG src_len,
    ULONG *out_type,
    ULONG *out_flags,
    ULONG *out_length17
) {
    BYTE type;
    BYTE flags;
    ULONG len17;

    if (!src || !out_type || !out_flags || !out_length17) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    if (src_len < 4U) {
        return netbt_fail(STATUS_BUFFER_TOO_SMALL);
    }

    type = src[0];
    flags = src[1];
    if (!netbt_session_hdr_is_valid_type(type)) {
        return netbt_fail(STATUS_DATA_ERROR);
    }
    if ((flags & 0xFEU) != 0U) {
        return netbt_fail(STATUS_DATA_ERROR);
    }

    len17 = (((ULONG)(flags & 0x01U)) << 16) | (ULONG)netbt_read_be16(src + 2);
    *out_type = (ULONG)type;
    *out_flags = (ULONG)flags;
    *out_length17 = len17;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_session_request_build(
    BYTE *dst,
    ULONG dst_cap,
    const BYTE *called16,
    const BYTE *calling16,
    const BYTE *dotted_scope,
    ULONG scope_len
) {
    ULONG n1;
    ULONG n2;

    if (!dst || !called16 || !calling16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    if (dst_cap < 4U) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }

    n1 = netbt_encode_name_dotted(dst + 4U, dst_cap - 4U, called16, dotted_scope, scope_len);
    if (n1 == 0U) {
        return 0U;
    }
    n2 = netbt_encode_name_dotted(dst + 4U + n1, dst_cap - 4U - n1, calling16, dotted_scope, scope_len);
    if (n2 == 0U) {
        return 0U;
    }

    if (netbt_session_hdr_build(dst, dst_cap, NBT_SESSION_REQUEST, 0U, n1 + n2) != 4U) {
        return 0U;
    }
    return 4U + n1 + n2;
}

WASM_EXPORT ULONG netbt_session_error_build(
    BYTE *dst,
    ULONG dst_cap,
    BYTE error_code
) {
    if (!dst) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    if (dst_cap < 5U) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    if (netbt_session_hdr_build(dst, dst_cap, NBT_NEGATIVE_SESSION_RESPONSE, 0U, 1U) != 4U) {
        return 0U;
    }
    dst[4] = error_code;
    return 5U;
}

WASM_EXPORT ULONG netbt_session_retarget_build(
    BYTE *dst,
    ULONG dst_cap,
    ULONG ipv4_host,
    USHORT port_host
) {
    if (!dst) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    if (dst_cap < 10U) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    if (netbt_session_hdr_build(dst, dst_cap, NBT_RETARGET_SESSION_RESPONSE, 0U, 6U) != 4U) {
        return 0U;
    }
    netbt_write_be32(dst + 4, ipv4_host);
    netbt_write_be16(dst + 8, port_host);
    return 10U;
}

WASM_EXPORT ULONG netbt_session_keepalive_build(BYTE *dst, ULONG dst_cap) {
    return netbt_session_hdr_build(dst, dst_cap, NBT_SESSION_KEEP_ALIVE, 0U, 0U);
}

/* ---- NBNS header and packet marshal / parse (RFC 1002 section 4.2) ---- */

WASM_EXPORT ULONG netbt_nbns_make_flags(
    BYTE qr,
    BYTE opcode,
    BYTE aa,
    BYTE tc,
    BYTE rd,
    BYTE ra,
    BYTE broadcast,
    BYTE rcode
) {
    USHORT f = 0U;
    f |= (USHORT)((qr & 0x01U) << 15);
    f |= (USHORT)((opcode & 0x0FU) << 11);
    f |= (USHORT)((aa & 0x01U) << 10);
    f |= (USHORT)((tc & 0x01U) << 9);
    f |= (USHORT)((rd & 0x01U) << 8);
    f |= (USHORT)((ra & 0x01U) << 7);
    f |= (USHORT)((broadcast & 0x01U) << 4);
    f |= (USHORT)(rcode & 0x0FU);
    return (ULONG)f;
}

/*
 * Convert big-endian wire flags (host uint16) to NT 5.1 tNAMEHDR.OpCodeFlags
 * byte-swapped layout used by OP_* / FL_* macros in net/netbt/inc/types.h.
 */
WASM_EXPORT ULONG netbt_nbns_flags_to_nt(USHORT wire_flags) {
    return (ULONG)(((wire_flags & 0x00FFU) << 8) | ((wire_flags >> 8) & 0x00FFU));
}

WASM_EXPORT ULONG netbt_nbns_hdr_build(
    BYTE *dst,
    ULONG dst_cap,
    USHORT tx_id,
    USHORT wire_flags,
    USHORT qd,
    USHORT an,
    USHORT ns,
    USHORT ar
) {
    if (!dst) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }
    if (dst_cap < NBNS_HEADER_SIZE) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    netbt_write_be16(dst + 0, tx_id);
    netbt_write_be16(dst + 2, wire_flags);
    netbt_write_be16(dst + 4, qd);
    netbt_write_be16(dst + 6, an);
    netbt_write_be16(dst + 8, ns);
    netbt_write_be16(dst + 10, ar);
    g_last_error = STATUS_SUCCESS;
    return NBNS_HEADER_SIZE;
}

WASM_EXPORT ULONG netbt_nbns_hdr_parse(const BYTE *src, ULONG src_len) {
    if (!src) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    if (src_len < NBNS_HEADER_SIZE) {
        return netbt_fail(STATUS_BUFFER_TOO_SMALL);
    }
    netbt_zero(&g_parsed, sizeof(g_parsed));
    g_parsed.tx_id = netbt_read_be16(src + 0);
    g_parsed.wire_flags = netbt_read_be16(src + 2);
    g_parsed.nt_flags = (USHORT)netbt_nbns_flags_to_nt(g_parsed.wire_flags);
    g_parsed.qd_count = netbt_read_be16(src + 4);
    g_parsed.an_count = netbt_read_be16(src + 6);
    g_parsed.ns_count = netbt_read_be16(src + 8);
    g_parsed.ar_count = netbt_read_be16(src + 10);
    g_parsed.total_consumed = NBNS_HEADER_SIZE;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_build_query(
    BYTE *dst,
    ULONG dst_cap,
    USHORT tx_id,
    const BYTE *name16,
    const BYTE *dotted_scope,
    ULONG scope_len,
    USHORT qtype,
    USHORT qclass,
    BYTE broadcast,
    BYTE recursion_desired
) {
    USHORT flags;
    ULONG n;
    ULONG off = NBNS_HEADER_SIZE;

    if (!dst || !name16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }

    flags = (USHORT)netbt_nbns_make_flags(
        0U, NBNS_OP_QUERY, 0U, 0U, recursion_desired, 0U, broadcast, 0U
    );

    if (netbt_nbns_hdr_build(dst, dst_cap, tx_id, flags, 1U, 0U, 0U, 0U) == 0U) {
        return 0U;
    }

    n = netbt_encode_name_dotted(dst + off, dst_cap - off, name16, dotted_scope, scope_len);
    if (n == 0U) {
        return 0U;
    }
    off += n;

    if (off + 4U > dst_cap) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    netbt_write_be16(dst + off, qtype);
    netbt_write_be16(dst + off + 2U, qclass);
    off += 4U;

    g_last_error = STATUS_SUCCESS;
    return off;
}

WASM_EXPORT ULONG netbt_nbns_build_query_response(
    BYTE *dst,
    ULONG dst_cap,
    USHORT tx_id,
    const BYTE *name16,
    const BYTE *dotted_scope,
    ULONG scope_len,
    ULONG ttl,
    USHORT nb_flags,
    ULONG ipv4_addr_host,
    BYTE rcode,
    BYTE authoritative
) {
    USHORT flags;
    ULONG n;
    ULONG off = NBNS_HEADER_SIZE;
    BYTE  is_neg = (rcode != NBNS_RCODE_NOERROR) ? 1U : 0U;

    if (!dst || !name16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }

    flags = (USHORT)netbt_nbns_make_flags(
        1U, NBNS_OP_QUERY, authoritative, 0U, 1U, 1U, 0U, rcode
    );

    if (netbt_nbns_hdr_build(dst, dst_cap, tx_id, flags, 0U, is_neg ? 0U : 1U, 0U, 0U) == 0U) {
        return 0U;
    }

    n = netbt_encode_name_dotted(dst + off, dst_cap - off, name16, dotted_scope, scope_len);
    if (n == 0U) {
        return 0U;
    }
    off += n;

    /* RrType (2), RrClass (2), TTL (4), RdLength (2) = 10 bytes. */
    if (off + 10U + (is_neg ? 0U : 6U) > dst_cap) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    netbt_write_be16(dst + off + 0U, RR_NETBIOS);
    netbt_write_be16(dst + off + 2U, RR_INTERNET);
    netbt_write_be32(dst + off + 4U, ttl);
    if (is_neg) {
        netbt_write_be16(dst + off + 8U, 0U);
        off += 10U;
    } else {
        netbt_write_be16(dst + off + 8U, 6U);
        netbt_write_be16(dst + off + 10U, nb_flags);
        netbt_write_be32(dst + off + 12U, ipv4_addr_host);
        off += 16U;
    }

    g_last_error = STATUS_SUCCESS;
    return off;
}

WASM_EXPORT ULONG netbt_nbns_build_reg_request(
    BYTE *dst,
    ULONG dst_cap,
    USHORT tx_id,
    const BYTE *name16,
    const BYTE *dotted_scope,
    ULONG scope_len,
    ULONG ttl,
    USHORT nb_flags,
    ULONG ipv4_addr_host,
    BYTE broadcast,
    BYTE recursion_desired,
    BYTE multihomed
) {
    BYTE   opcode = multihomed ? NBNS_OP_REGISTER_MULTI : NBNS_OP_REGISTRATION;
    USHORT flags;
    ULONG  n;
    ULONG  off = NBNS_HEADER_SIZE;

    if (!dst || !name16) {
        netbt_fail(STATUS_INVALID_PARAMETER);
        return 0U;
    }

    flags = (USHORT)netbt_nbns_make_flags(
        0U, opcode, 0U, 0U, recursion_desired, 0U, broadcast, 0U
    );

    if (netbt_nbns_hdr_build(dst, dst_cap, tx_id, flags, 1U, 0U, 0U, 1U) == 0U) {
        return 0U;
    }

    /* Question section. */
    n = netbt_encode_name_dotted(dst + off, dst_cap - off, name16, dotted_scope, scope_len);
    if (n == 0U) {
        return 0U;
    }
    off += n;

    if (off + 4U + 18U > dst_cap) {
        netbt_fail(STATUS_BUFFER_TOO_SMALL);
        return 0U;
    }
    netbt_write_be16(dst + off + 0U, QUEST_NETBIOS);
    netbt_write_be16(dst + off + 2U, QUEST_CLASS);
    off += 4U;

    /* Additional RR uses 0xC00C compression pointer to question name at offset 12. */
    dst[off + 0U] = PTR_TO_NAME;
    dst[off + 1U] = NBNS_HEADER_SIZE;
    netbt_write_be16(dst + off + 2U, RR_NETBIOS);
    netbt_write_be16(dst + off + 4U, RR_INTERNET);
    netbt_write_be32(dst + off + 6U, ttl);
    netbt_write_be16(dst + off + 10U, tADDSTRUCT_SIZE);
    netbt_write_be16(dst + off + 12U, nb_flags);
    netbt_write_be32(dst + off + 14U, ipv4_addr_host);
    off += 18U;

    g_last_error = STATUS_SUCCESS;
    return off;
}

static NTSTATUS netbt_parse_rr_section(
    const BYTE *pkt,
    ULONG pkt_len,
    ULONG *io_off,
    USHORT count,
    BYTE section
) {
    USHORT i;

    for (i = 0U; i < count; i++) {
        BYTE   tmp_name[NETBIOS_NAME_SIZE];
        ULONG  scope_off = 0U;
        ULONG  consumed = 0U;
        BYTE   has_nb = 0U;
        USHORT rr_type;
        USHORT rr_class;
        ULONG  ttl;
        USHORT rdlen;
        ULONG  rdata_off;
        NTSTATUS st;

        st = netbt_convert_to_ascii(pkt, pkt_len, *io_off, tmp_name, &scope_off, &consumed);
        if (st == STATUS_SUCCESS) {
            has_nb = 1U;
        } else {
            /* Fall back to general RFC 1035 label chain for DNS/NS/PTR names. */
            st = netbt_decode_labels_internal(pkt, pkt_len, *io_off, NULL, 0U, NULL, &consumed);
            if (st != STATUS_SUCCESS) {
                return st;
            }
            netbt_zero(tmp_name, sizeof(tmp_name));
        }

        *io_off += consumed;
        if (*io_off + 10U > pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        rr_type = netbt_read_be16(pkt + *io_off + 0U);
        rr_class = netbt_read_be16(pkt + *io_off + 2U);
        ttl = netbt_read_be32(pkt + *io_off + 4U);
        rdlen = netbt_read_be16(pkt + *io_off + 8U);
        *io_off += 10U;
        rdata_off = *io_off;

        if (rdata_off + (ULONG)rdlen > pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }

        if (g_parsed.parsed_rrs < NETBT_MAX_RRS) {
            NETBT_PARSED_RR *rr = &g_parsed.rrs[g_parsed.parsed_rrs++];
            netbt_zero(rr, sizeof(*rr));
            netbt_copy(rr->name, tmp_name, NETBIOS_NAME_SIZE);
            rr->has_netbios_name = has_nb;
            rr->section = section;
            rr->rr_type = rr_type;
            rr->rr_class = rr_class;
            rr->ttl = ttl;
            rr->rdlength = rdlen;
            rr->rdata_offset = (USHORT)rdata_off;

            if (rr_type == RR_NETBIOS && rdlen >= tADDSTRUCT_SIZE && (rdlen % tADDSTRUCT_SIZE) == 0U) {
                ULONG naddr = (ULONG)rdlen / tADDSTRUCT_SIZE;
                ULONG k;
                if (naddr > NETBT_MAX_ADDRS_PER_RR) {
                    naddr = NETBT_MAX_ADDRS_PER_RR;
                }
                rr->addr_count = (USHORT)naddr;
                for (k = 0U; k < naddr; k++) {
                    ULONG base = rdata_off + k * tADDSTRUCT_SIZE;
                    rr->addrs[k].nb_flags = netbt_read_be16(pkt + base);
                    rr->addrs[k].ipv4 = netbt_read_be32(pkt + base + 2U);
                }
                rr->nb_flags = rr->addrs[0].nb_flags;
                rr->ipv4 = rr->addrs[0].ipv4;
            } else if (rr_type == RR_ADDRESS && rdlen == 4U) {
                rr->addr_count = 1U;
                rr->ipv4 = netbt_read_be32(pkt + rdata_off);
                rr->addrs[0].ipv4 = rr->ipv4;
            } else if (rr_type == RR_STATUS && rdlen >= 1U) {
                BYTE num_names = pkt[rdata_off];
                ULONG stats_off = rdata_off + 1U + (ULONG)num_names * 18U;
                rr->nbstat_num_names = num_names;
                if (stats_off + 6U <= rdata_off + (ULONG)rdlen) {
                    netbt_copy(rr->unit_id, pkt + stats_off, 6U);
                }
            }
        }

        *io_off += (ULONG)rdlen;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_parse_packet(const BYTE *pkt, ULONG pkt_len) {
    ULONG off;
    USHORT i;
    NTSTATUS st;

    st = netbt_nbns_hdr_parse(pkt, pkt_len);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    off = NBNS_HEADER_SIZE;

    for (i = 0U; i < g_parsed.qd_count; i++) {
        BYTE  tmp_name[NETBIOS_NAME_SIZE];
        ULONG name_off = off;
        ULONG scope_off = 0U;
        ULONG consumed = 0U;
        BYTE  has_nb = 0U;
        USHORT qtype;
        USHORT qclass;

        st = netbt_convert_to_ascii(pkt, pkt_len, off, tmp_name, &scope_off, &consumed);
        if (st == STATUS_SUCCESS) {
            has_nb = 1U;
        } else {
            st = netbt_decode_labels_internal(pkt, pkt_len, off, NULL, 0U, NULL, &consumed);
            if (st != STATUS_SUCCESS) {
                return st;
            }
            netbt_zero(tmp_name, sizeof(tmp_name));
        }

        off += consumed;
        if (off + 4U > pkt_len) {
            return netbt_fail(STATUS_DATA_ERROR);
        }
        qtype = netbt_read_be16(pkt + off + 0U);
        qclass = netbt_read_be16(pkt + off + 2U);
        off += 4U;

        if (g_parsed.parsed_questions < NETBT_MAX_QUESTIONS) {
            NETBT_PARSED_QUESTION *q = &g_parsed.questions[g_parsed.parsed_questions++];
            netbt_copy(q->name, tmp_name, NETBIOS_NAME_SIZE);
            q->has_netbios_name = has_nb;
            q->qtype = qtype;
            q->qclass = qclass;
            q->name_offset = (USHORT)name_off;
            q->scope_offset = (USHORT)scope_off;
        }
    }

    st = netbt_parse_rr_section(pkt, pkt_len, &off, g_parsed.an_count, 0U);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    st = netbt_parse_rr_section(pkt, pkt_len, &off, g_parsed.ns_count, 1U);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    st = netbt_parse_rr_section(pkt, pkt_len, &off, g_parsed.ar_count, 2U);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    g_parsed.total_consumed = off;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/*
 * Parsed NBNS header / count accessor:
 *   0=tx_id, 1=wire_flags, 2=qr, 3=opcode, 4=aa, 5=tc, 6=rd, 7=ra,
 *   8=broadcast, 9=rcode, 10=qd_count, 11=an_count, 12=ns_count, 13=ar_count,
 *   14=parsed_questions, 15=parsed_rrs, 16=total_consumed, 17=nt_flags
 */
WASM_EXPORT ULONG netbt_nbns_get_field(ULONG field_id) {
    USHORT f = g_parsed.wire_flags;
    switch (field_id) {
        case 0U:  return (ULONG)g_parsed.tx_id;
        case 1U:  return (ULONG)f;
        case 2U:  return (ULONG)((f >> 15) & 0x01U);
        case 3U:  return (ULONG)((f >> 11) & 0x0FU);
        case 4U:  return (ULONG)((f >> 10) & 0x01U);
        case 5U:  return (ULONG)((f >> 9) & 0x01U);
        case 6U:  return (ULONG)((f >> 8) & 0x01U);
        case 7U:  return (ULONG)((f >> 7) & 0x01U);
        case 8U:  return (ULONG)((f >> 4) & 0x01U);
        case 9U:  return (ULONG)(f & 0x0FU);
        case 10U: return (ULONG)g_parsed.qd_count;
        case 11U: return (ULONG)g_parsed.an_count;
        case 12U: return (ULONG)g_parsed.ns_count;
        case 13U: return (ULONG)g_parsed.ar_count;
        case 14U: return (ULONG)g_parsed.parsed_questions;
        case 15U: return (ULONG)g_parsed.parsed_rrs;
        case 16U: return g_parsed.total_consumed;
        case 17U: return (ULONG)g_parsed.nt_flags;
        default:  return 0U;
    }
}

WASM_EXPORT ULONG netbt_nbns_get_question_name(ULONG idx, BYTE *dst16) {
    if (!dst16 || idx >= (ULONG)g_parsed.parsed_questions) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    netbt_copy(dst16, g_parsed.questions[idx].name, NETBIOS_NAME_SIZE);
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_get_question_type_class(
    ULONG idx,
    ULONG *out_qtype,
    ULONG *out_qclass
) {
    if (!out_qtype || !out_qclass || idx >= (ULONG)g_parsed.parsed_questions) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    *out_qtype = (ULONG)g_parsed.questions[idx].qtype;
    *out_qclass = (ULONG)g_parsed.questions[idx].qclass;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_get_rr_info(
    ULONG idx,
    ULONG *out_type,
    ULONG *out_class,
    ULONG *out_ttl,
    ULONG *out_rdlen,
    ULONG *out_nb_flags,
    ULONG *out_ipv4
) {
    NETBT_PARSED_RR *rr;
    if (idx >= (ULONG)g_parsed.parsed_rrs) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    rr = &g_parsed.rrs[idx];
    if (out_type)     { *out_type = (ULONG)rr->rr_type; }
    if (out_class)    { *out_class = (ULONG)rr->rr_class; }
    if (out_ttl)      { *out_ttl = rr->ttl; }
    if (out_rdlen)    { *out_rdlen = (ULONG)rr->rdlength; }
    if (out_nb_flags) { *out_nb_flags = (ULONG)rr->nb_flags; }
    if (out_ipv4)     { *out_ipv4 = rr->ipv4; }
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_get_rr_name(ULONG idx, BYTE *dst16) {
    if (!dst16 || idx >= (ULONG)g_parsed.parsed_rrs) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    netbt_copy(dst16, g_parsed.rrs[idx].name, NETBIOS_NAME_SIZE);
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG netbt_nbns_get_rr_addr_count(ULONG idx) {
    if (idx >= (ULONG)g_parsed.parsed_rrs) {
        return 0U;
    }
    return (ULONG)g_parsed.rrs[idx].addr_count;
}

WASM_EXPORT ULONG netbt_nbns_get_rr_addr(
    ULONG idx,
    ULONG addr_idx,
    ULONG *out_nb_flags,
    ULONG *out_ipv4
) {
    NETBT_PARSED_RR *rr;
    if (!out_nb_flags || !out_ipv4 || idx >= (ULONG)g_parsed.parsed_rrs) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    rr = &g_parsed.rrs[idx];
    if (addr_idx >= (ULONG)rr->addr_count) {
        return netbt_fail(STATUS_INVALID_PARAMETER);
    }
    *out_nb_flags = (ULONG)rr->addrs[addr_idx].nb_flags;
    *out_ipv4 = rr->addrs[addr_idx].ipv4;
    g_last_error = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- NT 5.1 Nbt_inet_addr (net/netbt/sys/nbtutils.c) ---- */

WASM_EXPORT ULONG netbt_inet_addr(const BYTE *str, ULONG len) {
    ULONG pos = 0U;
    ULONG fields_done = 0U;
    ULONG ip_host = 0U;

    if (!str || len == 0U) {
        return 0U;
    }

    while (fields_done < 4U && pos < len) {
        ULONG field_len = 0U;
        ULONG byte_val = 0U;
        BYTE  field_ok = 0U;
        BYTE  dot_found = 0U;

        while (field_len < 4U && pos < len) {
            BYTE ch = str[pos];
            if (ch >= (BYTE)'0' && ch <= (BYTE)'9') {
                if (byte_val > 25U || (byte_val == 25U && ch > (BYTE)'5')) {
                    return 0U;
                }
                byte_val = (byte_val * 10U) + (ULONG)(ch - (BYTE)'0');
                field_ok = 1U;
                pos++;
                field_len++;
            } else if (ch == (BYTE)'.' || ch == (BYTE)' ' || ch == 0U) {
                if (!field_ok) {
                    return 0U;
                }
                ip_host = (ip_host << 8) | byte_val;
                fields_done++;
                if (ch == (BYTE)'.') {
                    dot_found = 1U;
                }
                pos++;
                break;
            } else {
                return 0U;
            }
        }

        if (dot_found) {
            continue;
        }
        if (pos == len && field_ok && fields_done == 3U) {
            ip_host = (ip_host << 8) | byte_val;
            fields_done++;
            break;
        }
        if (!field_ok) {
            return 0U;
        }
        break;
    }

    if (fields_done != 4U) {
        return 0U;
    }

    while (pos < len) {
        BYTE ch = str[pos++];
        if (ch != (BYTE)' ' && ch != 0U) {
            return 0U;
        }
    }

    return ip_host;
}
