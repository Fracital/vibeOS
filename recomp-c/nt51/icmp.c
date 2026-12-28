/*
 * NT 5.1 (Windows XP) icmp.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/apis/icmp/icmp.def:
 *       exported forwarding list (IcmpCreateFile, IcmpCloseHandle,
 *       IcmpParseReplies, IcmpSendEcho, IcmpSendEcho2)
 *   - net/tcpip/apis/iphlpapi/dll/icmp.c:
 *       IcmpCreateFile, IcmpCloseHandle, IcmpParseReplies, IcmpParseReplies2
 *   - net/tcpip/driver/ipv4/icmp.h and net/tcpip/driver/ipv4/icmp.c:
 *       ICMPHeader, ICMP_ECHO, ICMP_ECHO_RESP, ICMP_TIMESTAMP,
 *       ICMP_TIMESTAMP_RESP, MIN_ERRDATA_LENGTH, ICMPMapStatus,
 *       UpdateICMPStats
 *   - net/tcpip/driver/ipv4/ipdef.h:
 *       ICMP_DEST_UNREACH, ICMP_TIME_EXCEED, ICMP_PARAM_PROBLEM,
 *       ICMP_SOURCE_QUENCH, ICMP_REDIRECT, NET_UNREACH..HOST_UNREACH_TOS,
 *       TTL_IN_TRANSIT, IP_DEST_UNREACH_BASE
 *   - public/sdk/inc/ipexport.h and public/sdk/inc/icmpapi.h:
 *       IP_STATUS codes, IP_OPTION_INFORMATION, ICMP_ECHO_REPLY,
 *       IP_FLAG_DF, IP_OPT_*, MAX_OPT_SIZE
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 base types (wasm32 ILP32 matches Win32 32-bit layout) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t HANDLE;
typedef uint32_t IPAddr;
typedef uint32_t IP_STATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define INVALID_HANDLE_VALUE        ((HANDLE)0xFFFFFFFFu)
#define ERROR_SUCCESS               0u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_TOO_MANY_OPEN_FILES   4u

/* ---- IP_STATUS codes (public/sdk/inc/ipexport.h) ---- */

#define IP_STATUS_BASE              11000u
#define IP_SUCCESS                  0u
#define IP_BUF_TOO_SMALL            (IP_STATUS_BASE + 1u)
#define IP_DEST_NET_UNREACHABLE     (IP_STATUS_BASE + 2u)
#define IP_DEST_HOST_UNREACHABLE    (IP_STATUS_BASE + 3u)
#define IP_DEST_PROT_UNREACHABLE    (IP_STATUS_BASE + 4u)
#define IP_DEST_PORT_UNREACHABLE    (IP_STATUS_BASE + 5u)
#define IP_NO_RESOURCES             (IP_STATUS_BASE + 6u)
#define IP_BAD_OPTION               (IP_STATUS_BASE + 7u)
#define IP_HW_ERROR                 (IP_STATUS_BASE + 8u)
#define IP_PACKET_TOO_BIG           (IP_STATUS_BASE + 9u)
#define IP_REQ_TIMED_OUT            (IP_STATUS_BASE + 10u)
#define IP_BAD_REQ                  (IP_STATUS_BASE + 11u)
#define IP_BAD_ROUTE                (IP_STATUS_BASE + 12u)
#define IP_TTL_EXPIRED_TRANSIT      (IP_STATUS_BASE + 13u)
#define IP_TTL_EXPIRED_REASSEM      (IP_STATUS_BASE + 14u)
#define IP_PARAM_PROBLEM            (IP_STATUS_BASE + 15u)
#define IP_SOURCE_QUENCH            (IP_STATUS_BASE + 16u)
#define IP_OPTION_TOO_BIG           (IP_STATUS_BASE + 17u)
#define IP_BAD_DESTINATION          (IP_STATUS_BASE + 18u)
#define IP_NEGOTIATING_IPSEC        (IP_STATUS_BASE + 32u)
#define IP_GENERAL_FAILURE          (IP_STATUS_BASE + 50u)

#define IP_DEST_UNREACH_BASE        IP_DEST_NET_UNREACHABLE

/* ---- IPv4 / ICMP protocol constants (ipdef.h, icmp.h) ---- */

#define PROT_ICMP                   1u
#define IPV4_MIN_HEADER_LEN         20u
#define IPV4_MAX_HEADER_LEN         60u
#define MAX_OPT_SIZE                40u
#define IP_FLAG_DF                  0x2u
#define IP_OPT_EOL                  0u
#define IP_OPT_NOP                  1u

#define ICMP_HEADER_LEN             8u
#define ICMP_TIMESTAMP_BODY_LEN     12u
#define MIN_ERRDATA_LENGTH          8u

#define ICMP_ECHO_RESP              0u
#define ICMP_DEST_UNREACH           3u
#define ICMP_SOURCE_QUENCH          4u
#define ICMP_REDIRECT               5u
#define ICMP_ECHO                   8u
#define ICMP_ROUTER_ADVERTISEMENT   9u
#define ICMP_ROUTER_SOLICITATION    10u
#define ICMP_TIME_EXCEED            11u
#define ICMP_PARAM_PROBLEM          12u
#define ICMP_TIMESTAMP              13u
#define ICMP_TIMESTAMP_RESP         14u
#define ADDR_MASK_REQUEST           17u
#define ADDR_MASK_REPLY             18u

/* ICMP_DEST_UNREACH codes (net/tcpip/driver/ipv4/ipdef.h) */
#define NET_UNREACH                 0u
#define HOST_UNREACH                1u
#define PROT_UNREACH                2u
#define PORT_UNREACH                3u
#define FRAG_NEEDED                 4u
#define SR_FAILED                   5u
#define DEST_NET_UNKNOWN            6u
#define DEST_HOST_UNKNOWN           7u
#define SRC_ISOLATED                8u
#define DEST_NET_ADMIN              9u
#define DEST_HOST_ADMIN             10u
#define NET_UNREACH_TOS             11u
#define HOST_UNREACH_TOS            12u

/* ICMP_TIME_EXCEED codes */
#define TTL_IN_TRANSIT              0u
#define TTL_IN_REASSEM              1u

/* ---- Public NT 5.1 structs (public/sdk/inc/ipexport.h) ---- */

typedef struct IP_OPTION_INFORMATION {
    BYTE    Ttl;
    BYTE    Tos;
    BYTE    Flags;
    BYTE    OptionsSize;
    BYTE   *OptionsData;
} IP_OPTION_INFORMATION;

typedef struct ICMP_ECHO_REPLY {
    IPAddr  Address;
    ULONG   Status;
    ULONG   RoundTripTime;
    USHORT  DataSize;
    USHORT  Reserved;
    void   *Data;
    IP_OPTION_INFORMATION Options;
} ICMP_ECHO_REPLY;

/* ---- ICMP statistics (net/tcpip/driver/ipv4/icmp.c) ---- */

typedef struct IcmpStats {
    DWORD msgs;
    DWORD errors;
    DWORD dest_unreachs;
    DWORD time_excds;
    DWORD parm_probs;
    DWORD src_quenchs;
    DWORD redirects;
    DWORD echos;
    DWORD echo_reps;
    DWORD timestamps;
    DWORD timestamp_reps;
    DWORD addr_masks;
    DWORD addr_mask_reps;
} IcmpStats;

/* ---- Parsed packet views for JS/C callers ---- */

typedef struct IcmpParsedPacket {
    BYTE    type;
    BYTE    code;
    WORD    checksum;
    WORD    id;
    WORD    sequence;
    DWORD   param;
    DWORD   payload_offset;
    DWORD   payload_len;
    DWORD   orig_ts;
    DWORD   recv_ts;
    DWORD   xmit_ts;
    DWORD   mapped_status;
    BOOL    checksum_valid;
    BOOL    is_error;
    IPAddr  inner_src;
    IPAddr  inner_dst;
    BYTE    inner_protocol;
    BYTE    inner_header_len;
    WORD    inner_payload_len;
} IcmpParsedPacket;

typedef struct IcmpParsedIPv4 {
    BYTE    version;
    BYTE    ihl;
    BYTE    tos;
    BYTE    flags;
    WORD    total_len;
    WORD    id;
    WORD    frag_offset;
    BYTE    ttl;
    BYTE    protocol;
    WORD    header_checksum;
    IPAddr  src_addr;
    IPAddr  dst_addr;
    DWORD   header_len;
    DWORD   options_len;
    DWORD   payload_offset;
    DWORD   payload_len;
    BOOL    checksum_valid;
} IcmpParsedIPv4;

/* ---- Static pools ---- */

#define ICMP_MAX_HANDLES            64u
#define ICMP_HANDLE_BASE            0x00010000u
#define ICMP_SCRATCH_SIZE           65536u

typedef struct IcmpHandleSlot {
    BOOL    in_use;
    BYTE    default_ttl;
    BYTE    reserved[3];
    WORD    next_seq;
    WORD    pad;
    DWORD   sent_count;
    DWORD   recv_count;
} IcmpHandleSlot;

static IcmpHandleSlot g_handles[ICMP_MAX_HANDLES];
static BYTE           g_scratch[ICMP_SCRATCH_SIZE];
static DWORD          g_scratch_pos = 0u;
static DWORD          g_last_error = ERROR_SUCCESS;
static IcmpStats      g_in_stats;
static IcmpStats      g_out_stats;

/* ---- Freestanding helpers ---- */

static void icmp_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void icmp_memset(void *dst, BYTE val, DWORD n) {
    BYTE *d = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

static WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

static void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Error and scratch pool API ---- */

WASM_EXPORT DWORD IcmpGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void IcmpSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT void IcmpResetScratch(void) {
    g_scratch_pos = 0u;
}

WASM_EXPORT void *IcmpAllocScratch(DWORD size) {
    DWORD aligned;
    void *ptr;
    if (size == 0u) {
        return NULL;
    }
    aligned = (size + 7u) & ~7u;
    if (aligned > ICMP_SCRATCH_SIZE - g_scratch_pos) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return NULL;
    }
    ptr = &g_scratch[g_scratch_pos];
    g_scratch_pos += aligned;
    return ptr;
}

/* ---- Statistics (net/tcpip/driver/ipv4/icmp.c: UpdateICMPStats) ---- */

static void update_icmp_stats(IcmpStats *stats, BYTE type) {
    stats->msgs++;
    switch (type) {
    case ICMP_DEST_UNREACH:
        stats->dest_unreachs++;
        break;
    case ICMP_TIME_EXCEED:
        stats->time_excds++;
        break;
    case ICMP_PARAM_PROBLEM:
        stats->parm_probs++;
        break;
    case ICMP_SOURCE_QUENCH:
        stats->src_quenchs++;
        break;
    case ICMP_REDIRECT:
        stats->redirects++;
        break;
    case ICMP_TIMESTAMP:
        stats->timestamps++;
        break;
    case ICMP_TIMESTAMP_RESP:
        stats->timestamp_reps++;
        break;
    case ICMP_ECHO:
        stats->echos++;
        break;
    case ICMP_ECHO_RESP:
        stats->echo_reps++;
        break;
    case ADDR_MASK_REQUEST:
        stats->addr_masks++;
        break;
    case ADDR_MASK_REPLY:
        stats->addr_mask_reps++;
        break;
    default:
        break;
    }
}

WASM_EXPORT void IcmpResetStats(void) {
    icmp_memset(&g_in_stats, 0, (DWORD)sizeof(g_in_stats));
    icmp_memset(&g_out_stats, 0, (DWORD)sizeof(g_out_stats));
}

WASM_EXPORT void IcmpRecordInStat(BYTE type) {
    update_icmp_stats(&g_in_stats, type);
}

WASM_EXPORT void IcmpRecordOutStat(BYTE type) {
    update_icmp_stats(&g_out_stats, type);
}

WASM_EXPORT BOOL IcmpGetInStats(IcmpStats *out) {
    if (out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    icmp_memcpy(out, &g_in_stats, (DWORD)sizeof(g_in_stats));
    return TRUE;
}

WASM_EXPORT BOOL IcmpGetOutStats(IcmpStats *out) {
    if (out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    icmp_memcpy(out, &g_out_stats, (DWORD)sizeof(g_out_stats));
    return TRUE;
}

/* ---- Handle pool (IcmpCreateFile / IcmpCloseHandle) ---- */

static int handle_to_slot(HANDLE h) {
    DWORD idx;
    if (h < ICMP_HANDLE_BASE) {
        return -1;
    }
    idx = h - ICMP_HANDLE_BASE;
    if (idx >= ICMP_MAX_HANDLES) {
        return -1;
    }
    if (!g_handles[idx].in_use) {
        return -1;
    }
    return (int)idx;
}

WASM_EXPORT HANDLE IcmpCreateFile(void) {
    DWORD i;
    for (i = 0; i < ICMP_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            icmp_memset(&g_handles[i], 0, (DWORD)sizeof(g_handles[i]));
            g_handles[i].in_use = TRUE;
            g_handles[i].default_ttl = 128u;
            g_handles[i].next_seq = 1u;
            g_last_error = ERROR_SUCCESS;
            return ICMP_HANDLE_BASE + i;
        }
    }
    g_last_error = ERROR_TOO_MANY_OPEN_FILES;
    return INVALID_HANDLE_VALUE;
}

WASM_EXPORT BOOL IcmpCloseHandle(HANDLE h) {
    int slot = handle_to_slot(h);
    if (slot < 0) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    icmp_memset(&g_handles[slot], 0, (DWORD)sizeof(g_handles[slot]));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL IcmpIsValidHandle(HANDLE h) {
    return handle_to_slot(h) >= 0 ? TRUE : FALSE;
}

WASM_EXPORT DWORD IcmpGetHandleCount(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0; i < ICMP_MAX_HANDLES; i++) {
        if (g_handles[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT WORD IcmpHandleNextSeq(HANDLE h) {
    int slot = handle_to_slot(h);
    WORD seq;
    if (slot < 0) {
        g_last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    seq = g_handles[slot].next_seq++;
    g_handles[slot].sent_count++;
    g_last_error = ERROR_SUCCESS;
    return seq;
}

/* ---- RFC 1071 Internet Checksum ---- */

WASM_EXPORT WORD IcmpChecksum(const BYTE *data, DWORD len) {
    DWORD sum = 0u;
    DWORD i = 0u;

    if (data == NULL && len != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    while (i + 1u < len) {
        sum += (DWORD)read_be16(&data[i]);
        i += 2u;
    }
    if (i < len) {
        sum += (DWORD)data[i] << 8;
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)(~sum & 0xFFFFu);
}

WASM_EXPORT BOOL IcmpChecksumVerify(const BYTE *data, DWORD len) {
    if (data == NULL || len == 0u) {
        return FALSE;
    }
    return IcmpChecksum(data, len) == 0u ? TRUE : FALSE;
}

/* RFC 1624 incremental checksum update for a single 16-bit big-endian word */
WASM_EXPORT WORD IcmpChecksumUpdate(WORD old_checksum, WORD old_word, WORD new_word) {
    DWORD sum = (DWORD)(~old_checksum & 0xFFFFu);
    sum += (DWORD)(~old_word & 0xFFFFu);
    sum += (DWORD)new_word;
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)(~sum & 0xFFFFu);
}

/* ---- ICMP error-to-IP_STATUS mapping (net/tcpip/driver/ipv4/icmp.c) ---- */

WASM_EXPORT IP_STATUS ICMPMapStatus(BYTE type, BYTE code) {
    switch (type) {
    case ICMP_ECHO_RESP:
        return IP_SUCCESS;

    case ICMP_DEST_UNREACH:
        switch (code) {
        case NET_UNREACH:
        case HOST_UNREACH:
        case PROT_UNREACH:
        case PORT_UNREACH:
            return IP_DEST_UNREACH_BASE + (DWORD)code;
        case FRAG_NEEDED:
            return IP_PACKET_TOO_BIG;
        case SR_FAILED:
            return IP_BAD_ROUTE;
        case DEST_NET_UNKNOWN:
        case SRC_ISOLATED:
        case DEST_NET_ADMIN:
        case NET_UNREACH_TOS:
            return IP_DEST_NET_UNREACHABLE;
        case DEST_HOST_UNKNOWN:
        case DEST_HOST_ADMIN:
        case HOST_UNREACH_TOS:
            return IP_DEST_HOST_UNREACHABLE;
        default:
            return IP_DEST_NET_UNREACHABLE;
        }

    case ICMP_TIME_EXCEED:
        if (code == TTL_IN_TRANSIT) {
            return IP_TTL_EXPIRED_TRANSIT;
        }
        return IP_TTL_EXPIRED_REASSEM;

    case ICMP_PARAM_PROBLEM:
        return IP_PARAM_PROBLEM;

    case ICMP_SOURCE_QUENCH:
        return IP_SOURCE_QUENCH;

    default:
        return IP_GENERAL_FAILURE;
    }
}

/* ---- ICMPv4 packet builders ---- */

static DWORD build_echo_common(BYTE type, WORD id, WORD seq,
                               const BYTE *payload, DWORD payload_len,
                               BYTE *out_buf, DWORD out_buf_size) {
    DWORD total;
    WORD csum;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (payload == NULL && payload_len != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (payload_len > 0xFFFFu - ICMP_HEADER_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    total = ICMP_HEADER_LEN + payload_len;
    if (out_buf_size < total) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    out_buf[0] = type;
    out_buf[1] = 0u;
    out_buf[2] = 0u;
    out_buf[3] = 0u;
    write_be16(&out_buf[4], id);
    write_be16(&out_buf[6], seq);

    if (payload_len != 0u) {
        icmp_memcpy(&out_buf[ICMP_HEADER_LEN], payload, payload_len);
    }

    csum = IcmpChecksum(out_buf, total);
    write_be16(&out_buf[2], csum);

    update_icmp_stats(&g_out_stats, type);
    g_last_error = ERROR_SUCCESS;
    return total;
}

WASM_EXPORT DWORD IcmpBuildEchoRequest(WORD id, WORD seq,
                                       const BYTE *payload, DWORD payload_len,
                                       BYTE *out_buf, DWORD out_buf_size) {
    return build_echo_common(ICMP_ECHO, id, seq, payload, payload_len,
                             out_buf, out_buf_size);
}

WASM_EXPORT DWORD IcmpBuildEchoReply(WORD id, WORD seq,
                                     const BYTE *payload, DWORD payload_len,
                                     BYTE *out_buf, DWORD out_buf_size) {
    return build_echo_common(ICMP_ECHO_RESP, id, seq, payload, payload_len,
                             out_buf, out_buf_size);
}

WASM_EXPORT DWORD IcmpBuildErrorPacket(BYTE type, BYTE code, DWORD param,
                                       const BYTE *orig_ip_and_8, DWORD orig_len,
                                       BYTE *out_buf, DWORD out_buf_size) {
    DWORD total;
    WORD csum;

    if (out_buf == NULL || orig_ip_and_8 == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (orig_len < IPV4_MIN_HEADER_LEN + MIN_ERRDATA_LENGTH) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (orig_len > 0xFFFFu - ICMP_HEADER_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    total = ICMP_HEADER_LEN + orig_len;
    if (out_buf_size < total) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    out_buf[0] = type;
    out_buf[1] = code;
    out_buf[2] = 0u;
    out_buf[3] = 0u;
    write_be32(&out_buf[4], param);
    icmp_memcpy(&out_buf[ICMP_HEADER_LEN], orig_ip_and_8, orig_len);

    csum = IcmpChecksum(out_buf, total);
    write_be16(&out_buf[2], csum);

    update_icmp_stats(&g_out_stats, type);
    g_last_error = ERROR_SUCCESS;
    return total;
}

WASM_EXPORT DWORD IcmpBuildTimestampRequest(WORD id, WORD seq, DWORD orig_ts,
                                            BYTE *out_buf, DWORD out_buf_size) {
    DWORD total = ICMP_HEADER_LEN + ICMP_TIMESTAMP_BODY_LEN;
    WORD csum;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (out_buf_size < total) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    out_buf[0] = ICMP_TIMESTAMP;
    out_buf[1] = 0u;
    out_buf[2] = 0u;
    out_buf[3] = 0u;
    write_be16(&out_buf[4], id);
    write_be16(&out_buf[6], seq);
    write_be32(&out_buf[8], orig_ts);
    write_be32(&out_buf[12], 0u);
    write_be32(&out_buf[16], 0u);

    csum = IcmpChecksum(out_buf, total);
    write_be16(&out_buf[2], csum);

    update_icmp_stats(&g_out_stats, ICMP_TIMESTAMP);
    g_last_error = ERROR_SUCCESS;
    return total;
}

WASM_EXPORT DWORD IcmpBuildTimestampReply(WORD id, WORD seq,
                                          DWORD orig_ts, DWORD recv_ts, DWORD xmit_ts,
                                          BYTE *out_buf, DWORD out_buf_size) {
    DWORD total = ICMP_HEADER_LEN + ICMP_TIMESTAMP_BODY_LEN;
    WORD csum;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (out_buf_size < total) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    out_buf[0] = ICMP_TIMESTAMP_RESP;
    out_buf[1] = 0u;
    out_buf[2] = 0u;
    out_buf[3] = 0u;
    write_be16(&out_buf[4], id);
    write_be16(&out_buf[6], seq);
    write_be32(&out_buf[8], orig_ts);
    write_be32(&out_buf[12], recv_ts);
    write_be32(&out_buf[16], xmit_ts);

    csum = IcmpChecksum(out_buf, total);
    write_be16(&out_buf[2], csum);

    update_icmp_stats(&g_out_stats, ICMP_TIMESTAMP_RESP);
    g_last_error = ERROR_SUCCESS;
    return total;
}

/* ---- ICMPv4 parser and validator ---- */

static BOOL is_icmp_error_type(BYTE type) {
    return (type == ICMP_DEST_UNREACH ||
            type == ICMP_TIME_EXCEED ||
            type == ICMP_PARAM_PROBLEM ||
            type == ICMP_SOURCE_QUENCH ||
            type == ICMP_REDIRECT) ? TRUE : FALSE;
}

WASM_EXPORT IP_STATUS IcmpParsePacket(const BYTE *packet, DWORD packet_len,
                                      IcmpParsedPacket *out) {
    BYTE type;
    BYTE code;
    DWORD body_len;

    if (packet == NULL || out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BAD_REQ;
    }
    if (packet_len < ICMP_HEADER_LEN) {
        g_in_stats.errors++;
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BUF_TOO_SMALL;
    }

    icmp_memset(out, 0, (DWORD)sizeof(*out));
    type = packet[0];
    code = packet[1];

    out->type = type;
    out->code = code;
    out->checksum = read_be16(&packet[2]);
    out->id = read_be16(&packet[4]);
    out->sequence = read_be16(&packet[6]);
    out->param = read_be32(&packet[4]);
    out->payload_offset = ICMP_HEADER_LEN;
    body_len = packet_len - ICMP_HEADER_LEN;
    out->payload_len = body_len;
    out->checksum_valid = IcmpChecksumVerify(packet, packet_len);

    if (!out->checksum_valid) {
        g_in_stats.errors++;
        out->mapped_status = IP_GENERAL_FAILURE;
        return IP_GENERAL_FAILURE;
    }

    update_icmp_stats(&g_in_stats, type);

    if (is_icmp_error_type(type)) {
        out->is_error = TRUE;
        out->mapped_status = ICMPMapStatus(type, code);

        if (body_len >= IPV4_MIN_HEADER_LEN) {
            const BYTE *inner = &packet[ICMP_HEADER_LEN];
            BYTE ver = (BYTE)(inner[0] >> 4);
            BYTE ihl = (BYTE)(inner[0] & 0x0Fu);
            DWORD ihl_bytes = (DWORD)ihl * 4u;
            if (ver == 4u && ihl_bytes >= IPV4_MIN_HEADER_LEN && body_len >= ihl_bytes) {
                out->inner_header_len = (BYTE)ihl_bytes;
                out->inner_protocol = inner[9];
                out->inner_src = read_be32(&inner[12]);
                out->inner_dst = read_be32(&inner[16]);
                out->inner_payload_len = (WORD)(body_len - ihl_bytes);
            }
        }
        return out->mapped_status;
    }

    if ((type == ICMP_TIMESTAMP || type == ICMP_TIMESTAMP_RESP) &&
        body_len >= ICMP_TIMESTAMP_BODY_LEN) {
        out->orig_ts = read_be32(&packet[8]);
        out->recv_ts = read_be32(&packet[12]);
        out->xmit_ts = read_be32(&packet[16]);
    }

    out->mapped_status = IP_SUCCESS;
    return IP_SUCCESS;
}

WASM_EXPORT IP_STATUS IcmpValidateEchoReply(const BYTE *packet, DWORD packet_len,
                                            WORD expected_id, WORD expected_seq,
                                            const BYTE *expected_payload,
                                            DWORD expected_payload_len) {
    IcmpParsedPacket parsed;
    IP_STATUS status;
    DWORD i;

    status = IcmpParsePacket(packet, packet_len, &parsed);
    if (status != IP_SUCCESS) {
        return status;
    }
    if (parsed.type != ICMP_ECHO_RESP) {
        return IP_BAD_REQ;
    }
    if (parsed.code != 0u) {
        return IP_BAD_REQ;
    }
    if (parsed.id != expected_id || parsed.sequence != expected_seq) {
        return IP_BAD_REQ;
    }
    if (expected_payload != NULL) {
        if (parsed.payload_len != expected_payload_len) {
            return IP_BAD_REQ;
        }
        for (i = 0; i < expected_payload_len; i++) {
            if (packet[parsed.payload_offset + i] != expected_payload[i]) {
                return IP_BAD_REQ;
            }
        }
    }
    return IP_SUCCESS;
}

/* ---- IPv4 header + ICMP payload framing ---- */

WASM_EXPORT DWORD IcmpPackIPv4Header(IPAddr src_addr, IPAddr dst_addr,
                                      BYTE ttl, BYTE tos, BYTE flags,
                                      WORD ip_id, BYTE protocol,
                                      DWORD payload_len,
                                      const BYTE *options, BYTE options_len,
                                      BYTE *out_buf, DWORD out_buf_size) {
    DWORD opt_padded;
    DWORD header_len;
    DWORD total_len;
    WORD flags_frag;
    WORD csum;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (options_len > MAX_OPT_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (options_len != 0u && options == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    opt_padded = ((DWORD)options_len + 3u) & ~3u;
    header_len = IPV4_MIN_HEADER_LEN + opt_padded;
    if (payload_len > 0xFFFFu - header_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (out_buf_size < header_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    total_len = header_len + payload_len;
    flags_frag = (WORD)(((WORD)(flags & 0x07u)) << 13);

    out_buf[0] = (BYTE)((4u << 4) | (header_len / 4u));
    out_buf[1] = tos;
    write_be16(&out_buf[2], (WORD)total_len);
    write_be16(&out_buf[4], ip_id);
    write_be16(&out_buf[6], flags_frag);
    out_buf[8] = ttl;
    out_buf[9] = protocol;
    out_buf[10] = 0u;
    out_buf[11] = 0u;
    write_be32(&out_buf[12], src_addr);
    write_be32(&out_buf[16], dst_addr);

    if (opt_padded != 0u) {
        icmp_memset(&out_buf[IPV4_MIN_HEADER_LEN], IP_OPT_EOL, opt_padded);
        if (options_len != 0u) {
            icmp_memcpy(&out_buf[IPV4_MIN_HEADER_LEN], options, (DWORD)options_len);
        }
    }

    csum = IcmpChecksum(out_buf, header_len);
    write_be16(&out_buf[10], csum);

    g_last_error = ERROR_SUCCESS;
    return header_len;
}

WASM_EXPORT DWORD IcmpFrameEchoRequest(IPAddr src_addr, IPAddr dst_addr,
                                       BYTE ttl, BYTE tos, BYTE flags,
                                       WORD ip_id, WORD echo_id, WORD echo_seq,
                                       const BYTE *payload, DWORD payload_len,
                                       const BYTE *options, BYTE options_len,
                                       BYTE *out_buf, DWORD out_buf_size) {
    DWORD opt_padded;
    DWORD ip_hdr_len;
    DWORD icmp_len;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (options_len > MAX_OPT_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    opt_padded = ((DWORD)options_len + 3u) & ~3u;
    ip_hdr_len = IPV4_MIN_HEADER_LEN + opt_padded;
    if (payload_len > 0xFFFFu - ip_hdr_len - ICMP_HEADER_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (out_buf_size < ip_hdr_len + ICMP_HEADER_LEN + payload_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    icmp_len = IcmpBuildEchoRequest(echo_id, echo_seq, payload, payload_len,
                                    &out_buf[ip_hdr_len], out_buf_size - ip_hdr_len);
    if (icmp_len == 0u) {
        return 0u;
    }

    if (IcmpPackIPv4Header(src_addr, dst_addr, ttl, tos, flags, ip_id,
                           PROT_ICMP, icmp_len, options, options_len,
                           out_buf, out_buf_size) == 0u) {
        return 0u;
    }

    return ip_hdr_len + icmp_len;
}

WASM_EXPORT DWORD IcmpFrameEchoReply(IPAddr src_addr, IPAddr dst_addr,
                                     BYTE ttl, WORD ip_id,
                                     WORD echo_id, WORD echo_seq,
                                     const BYTE *payload, DWORD payload_len,
                                     BYTE *out_buf, DWORD out_buf_size) {
    DWORD ip_hdr_len = IPV4_MIN_HEADER_LEN;
    DWORD icmp_len;

    if (out_buf == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (payload_len > 0xFFFFu - ip_hdr_len - ICMP_HEADER_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (out_buf_size < ip_hdr_len + ICMP_HEADER_LEN + payload_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    icmp_len = IcmpBuildEchoReply(echo_id, echo_seq, payload, payload_len,
                                  &out_buf[ip_hdr_len], out_buf_size - ip_hdr_len);
    if (icmp_len == 0u) {
        return 0u;
    }

    if (IcmpPackIPv4Header(src_addr, dst_addr, ttl, 0u, 0u, ip_id,
                           PROT_ICMP, icmp_len, NULL, 0u,
                           out_buf, out_buf_size) == 0u) {
        return 0u;
    }

    return ip_hdr_len + icmp_len;
}

WASM_EXPORT IP_STATUS IcmpParseIPv4Packet(const BYTE *packet, DWORD packet_len,
                                          IcmpParsedIPv4 *out) {
    BYTE version;
    BYTE ihl;
    DWORD header_len;
    WORD total_len;
    WORD flags_frag;

    if (packet == NULL || out == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BAD_REQ;
    }
    if (packet_len < IPV4_MIN_HEADER_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BUF_TOO_SMALL;
    }

    icmp_memset(out, 0, (DWORD)sizeof(*out));
    version = (BYTE)(packet[0] >> 4);
    ihl = (BYTE)(packet[0] & 0x0Fu);
    header_len = (DWORD)ihl * 4u;

    if (version != 4u || header_len < IPV4_MIN_HEADER_LEN || header_len > packet_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BAD_OPTION;
    }

    total_len = read_be16(&packet[2]);
    if ((DWORD)total_len < header_len || (DWORD)total_len > packet_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BUF_TOO_SMALL;
    }

    flags_frag = read_be16(&packet[6]);

    out->version = version;
    out->ihl = ihl;
    out->tos = packet[1];
    out->total_len = total_len;
    out->id = read_be16(&packet[4]);
    out->flags = (BYTE)((flags_frag >> 13) & 0x07u);
    out->frag_offset = (WORD)(flags_frag & 0x1FFFu);
    out->ttl = packet[8];
    out->protocol = packet[9];
    out->header_checksum = read_be16(&packet[10]);
    out->src_addr = read_be32(&packet[12]);
    out->dst_addr = read_be32(&packet[16]);
    out->header_len = header_len;
    out->options_len = header_len - IPV4_MIN_HEADER_LEN;
    out->payload_offset = header_len;
    out->payload_len = (DWORD)total_len - header_len;
    out->checksum_valid = IcmpChecksumVerify(packet, header_len);

    if (!out->checksum_valid) {
        return IP_GENERAL_FAILURE;
    }
    return IP_SUCCESS;
}

WASM_EXPORT IP_STATUS IcmpProcessIPv4Echo(const BYTE *frame, DWORD frame_len,
                                          IcmpParsedIPv4 *out_ip,
                                          IcmpParsedPacket *out_icmp) {
    IP_STATUS status;

    if (frame == NULL || out_ip == NULL || out_icmp == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return IP_BAD_REQ;
    }

    status = IcmpParseIPv4Packet(frame, frame_len, out_ip);
    if (status != IP_SUCCESS) {
        return status;
    }
    if (out_ip->protocol != PROT_ICMP) {
        return IP_DEST_PROT_UNREACHABLE;
    }
    return IcmpParsePacket(&frame[out_ip->payload_offset], out_ip->payload_len, out_icmp);
}

/* ---- NT 5.1 IcmpParseReplies / IcmpParseReplies2 (iphlpapi/dll/icmp.c) ---- */

WASM_EXPORT DWORD IcmpParseReplies(void *reply_buffer, DWORD reply_size) {
    DWORD number_of_replies = 0u;
    ICMP_ECHO_REPLY *reply = (ICMP_ECHO_REPLY *)reply_buffer;
    USHORT i;

    if (reply == NULL || reply_size == 0u) {
        return 0u;
    }

    /* Convert IP_NEGOTIATING_IPSEC to IP_DEST_HOST_UNREACHABLE. */
    if (reply->Status == IP_NEGOTIATING_IPSEC) {
        reply->Status = IP_DEST_HOST_UNREACHABLE;
    }

    number_of_replies = (DWORD)reply->Reserved;
    reply->Reserved = 0u;

    if (number_of_replies == 0u) {
        g_last_error = reply->Status;
    } else {
        DWORD base_needed = number_of_replies * (DWORD)sizeof(ICMP_ECHO_REPLY);
        if (base_needed > reply_size) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0u;
        }
        for (i = 0u; i < (USHORT)number_of_replies; i++, reply++) {
            reply->Data = ((BYTE *)reply) + (uintptr_t)reply->Data;
            reply->Options.OptionsData =
                ((BYTE *)reply) + (uintptr_t)reply->Options.OptionsData;
        }
    }

    return number_of_replies;
}

WASM_EXPORT DWORD IcmpParseReplies2(void *reply_buffer, DWORD reply_size) {
    DWORD number_of_replies = 0u;
    ICMP_ECHO_REPLY *reply = (ICMP_ECHO_REPLY *)reply_buffer;
    USHORT i;

    if (reply == NULL || reply_size == 0u) {
        return 0u;
    }

    number_of_replies = (DWORD)reply->Reserved;
    reply->Reserved = 0u;

    if (number_of_replies == 0u) {
        g_last_error = reply->Status;
    } else {
        DWORD base_needed = number_of_replies * (DWORD)sizeof(ICMP_ECHO_REPLY);
        if (base_needed > reply_size) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0u;
        }
        for (i = 0u; i < (USHORT)number_of_replies; i++, reply++) {
            reply->Data = ((BYTE *)reply) + (uintptr_t)reply->Data;
            reply->Options.OptionsData =
                ((BYTE *)reply) + (uintptr_t)reply->Options.OptionsData;
        }
    }

    return number_of_replies;
}

WASM_EXPORT DWORD IcmpFormatEchoReply(BYTE *reply_buffer, DWORD reply_size,
                                      IPAddr address, IP_STATUS status,
                                      DWORD rtt_ms,
                                      const BYTE *data, WORD data_size,
                                      const IP_OPTION_INFORMATION *options,
                                      WORD reply_count) {
    ICMP_ECHO_REPLY *reply;
    DWORD opt_size = 0u;
    DWORD total;
    DWORD data_offset;
    DWORD opt_offset;

    if (reply_buffer == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (options != NULL) {
        opt_size = (DWORD)options->OptionsSize;
        if (opt_size > MAX_OPT_SIZE || (opt_size != 0u && options->OptionsData == NULL)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0u;
        }
    }
    if (data_size != 0u && data == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    data_offset = (DWORD)sizeof(ICMP_ECHO_REPLY);
    opt_offset = data_offset + (DWORD)data_size;
    total = opt_offset + opt_size;
    if (reply_size < total) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    icmp_memset(reply_buffer, 0, total);
    reply = (ICMP_ECHO_REPLY *)reply_buffer;
    reply->Address = address;
    reply->Status = status;
    reply->RoundTripTime = rtt_ms;
    reply->DataSize = data_size;
    reply->Reserved = reply_count;
    reply->Data = (void *)(uintptr_t)data_offset;
    reply->Options.OptionsData = (BYTE *)(uintptr_t)opt_offset;

    if (data_size != 0u) {
        icmp_memcpy(reply_buffer + data_offset, data, (DWORD)data_size);
    }
    if (options != NULL) {
        reply->Options.Ttl = options->Ttl;
        reply->Options.Tos = options->Tos;
        reply->Options.Flags = options->Flags;
        reply->Options.OptionsSize = options->OptionsSize;
        if (opt_size != 0u) {
            icmp_memcpy(reply_buffer + opt_offset, options->OptionsData, opt_size);
        }
    }

    g_last_error = ERROR_SUCCESS;
    return total;
}
