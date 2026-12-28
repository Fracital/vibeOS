/*
 * Standalone freestanding C -> WASM port of NT 5.1 Winsock 1.1 compatibility
 * socket-option mapper (wsock32.dll).
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/sockets/winsock2/wsock32/sockopt.c
 *   net/sockets/winsock2/wsock32/wsock32.def
 *   public/sdk/inc/winsock.h
 *   public/sdk/inc/winsock2.h
 *   public/sdk/inc/ws2tcpip.h
 *
 * Freestanding rules:
 *   - uint32_t exported parameters and return values only (no signext i8)
 *   - static state tables only (no large stack frames)
 *   - no struct copy/zeroing that emits memcpy/memset
 *   - no 64-bit arithmetic that emits __multi3
 */

#include <stdint.h>

#ifdef __wasm__
#define WSOCK32_EXPORT __attribute__((used, visibility("default")))
#else
#define WSOCK32_EXPORT
#endif

/* --- Return / error codes from winsock2.h --- */
#define NO_ERROR                    0u
#define SOCKET_ERROR_U32            0xFFFFFFFFu
#define WSABASEERR                  10000u
#define WSAEFAULT                   (WSABASEERR + 14u)
#define WSAEINVAL                   (WSABASEERR + 22u)
#define WSAEMSGSIZE                 (WSABASEERR + 40u)
#define WSAENOPROTOOPT              (WSABASEERR + 42u)

/* --- Socket levels from winsock2.h --- */
#define IPPROTO_IP                  0u
#define IPPROTO_TCP                 6u
#define IPPROTO_UDP                 17u
#define IPPROTO_IPV6                41u
#define SOL_SOCKET                  0xFFFFu

/* --- Receive flags from winsock2.h --- */
#define MSG_PARTIAL                 0x8000u

/* --- Legacy "Steve Deering" IPPROTO_IP values from sockopt.c / winsock.h --- */
#define OLD_IP_MULTICAST_IF         2u
#define OLD_IP_MULTICAST_TTL        3u
#define OLD_IP_MULTICAST_LOOP       4u
#define OLD_IP_ADD_MEMBERSHIP       5u
#define OLD_IP_DROP_MEMBERSHIP      6u
#define OLD_IP_TTL                  7u
#define OLD_IP_TOS                  8u
#define OLD_IP_DONTFRAGMENT         9u

/* --- Winsock 2.2 BSD IPPROTO_IP values from ws2tcpip.h --- */
#define IP_OPTIONS                  1u
#define IP_HDRINCL                  2u
#define IP_TOS                      3u
#define IP_TTL                      4u
#define IP_MULTICAST_IF             9u
#define IP_MULTICAST_TTL            10u
#define IP_MULTICAST_LOOP           11u
#define IP_ADD_MEMBERSHIP           12u
#define IP_DROP_MEMBERSHIP          13u
#define IP_DONTFRAGMENT             14u
#define IP_ADD_SOURCE_MEMBERSHIP    15u
#define IP_DROP_SOURCE_MEMBERSHIP   16u
#define IP_BLOCK_SOURCE             17u
#define IP_UNBLOCK_SOURCE           18u
#define IP_PKTINFO                  19u

/* --- Winsock 2.2 IPPROTO_IPV6 values from ws2tcpip.h --- */
#define IPV6_HDRINCL                2u
#define IPV6_UNICAST_HOPS           4u
#define IPV6_MULTICAST_IF           9u
#define IPV6_MULTICAST_HOPS         10u
#define IPV6_MULTICAST_LOOP         11u
#define IPV6_ADD_MEMBERSHIP         12u
#define IPV6_DROP_MEMBERSHIP        13u
#define IPV6_PKTINFO                19u
#define IPV6_HOPLIMIT               21u

/* --- Winsock 2.2 IPPROTO_UDP values from ws2tcpip.h --- */
#define UDP_NOCHECKSUM              1u
#define UDP_CHECKSUM_COVERAGE       20u

/* --- IPPROTO_TCP values from winsock2.h / ws2tcpip.h / sockopt.c --- */
#define TCP_NODELAY                 0x0001u
#define TCP_EXPEDITED_1122          0x0002u
#define TCP_BSDURGENT               0x7000u

/* --- SOL_SOCKET values from winsock2.h --- */
#define SO_DEBUG                    0x0001u
#define SO_ACCEPTCONN               0x0002u
#define SO_REUSEADDR                0x0004u
#define SO_KEEPALIVE                0x0008u
#define SO_DONTROUTE                0x0010u
#define SO_BROADCAST                0x0020u
#define SO_USELOOPBACK              0x0040u
#define SO_LINGER                   0x0080u
#define SO_OOBINLINE                0x0100u
#define SO_DONTLINGER               (~SO_LINGER)
#define SO_EXCLUSIVEADDRUSE         (~SO_REUSEADDR)
#define SO_SNDBUF                   0x1001u
#define SO_RCVBUF                   0x1002u
#define SO_SNDLOWAT                 0x1003u
#define SO_RCVLOWAT                 0x1004u
#define SO_SNDTIMEO                 0x1005u
#define SO_RCVTIMEO                 0x1006u
#define SO_ERROR                    0x1007u
#define SO_TYPE                     0x1008u
#define SO_GROUP_ID                 0x2001u
#define SO_MAX_MSG_SIZE             0x2003u

/* --- Structure sizes (WinSock 1.1 / 2.2 ABI) --- */
#define SIZE_INT                    4u
#define SIZE_LINGER                 4u
#define SIZE_IP_MREQ                8u
#define SIZE_IP_MREQ_SOURCE         12u
#define SIZE_IPV6_MREQ              20u

/* --- wsock32.def ordinals for local (non-forwarded) functions --- */
#define WSOCK32_ORD_GETSOCKOPT      7u
#define WSOCK32_ORD_RECV            16u
#define WSOCK32_ORD_RECVFROM        17u
#define WSOCK32_ORD_SETSOCKOPT      21u

/* --- History ring buffer for deterministic inspection --- */
#define WSOCK32_HISTORY_LEN         16u
#define WSOCK32_HISTORY_MASK        (WSOCK32_HISTORY_LEN - 1u)

/* --- Option capability flags --- */
#define OPT_FLAG_NONE               0u
#define OPT_FLAG_READONLY           1u
#define OPT_FLAG_LEGACY_MAP         2u
#define OPT_FLAG_INVERT_BOOL        4u

/* --- Static module state --- */
static uint32_t g_last_error;
static uint32_t g_last_level;
static uint32_t g_last_optname;
static uint32_t g_last_optval;
static uint32_t g_last_optlen;
static uint32_t g_last_is_set;

static uint32_t g_stat_calls;
static uint32_t g_stat_ip_mapped;
static uint32_t g_stat_tcp_urgent;
static uint32_t g_stat_errors;
static uint32_t g_stat_partial_recv;

static uint32_t g_hist_head;
static uint32_t g_hist_count;
static uint32_t g_hist_level[WSOCK32_HISTORY_LEN];
static uint32_t g_hist_in_opt[WSOCK32_HISTORY_LEN];
static uint32_t g_hist_out_opt[WSOCK32_HISTORY_LEN];
static uint32_t g_hist_err[WSOCK32_HISTORY_LEN];
static uint32_t g_hist_is_set[WSOCK32_HISTORY_LEN];

static void record_history(
    uint32_t level,
    uint32_t in_opt,
    uint32_t out_opt,
    uint32_t err,
    uint32_t is_set
) {
    uint32_t idx = g_hist_head & WSOCK32_HISTORY_MASK;
    g_hist_level[idx] = level;
    g_hist_in_opt[idx] = in_opt;
    g_hist_out_opt[idx] = out_opt;
    g_hist_err[idx] = err;
    g_hist_is_set[idx] = is_set ? 1u : 0u;
    g_hist_head = (g_hist_head + 1u) & WSOCK32_HISTORY_MASK;
    if (g_hist_count < WSOCK32_HISTORY_LEN) {
        g_hist_count += 1u;
    }
}

/*
 * Reset all wsock32 mapper statistics and history ring buffer.
 */
WSOCK32_EXPORT uint32_t wsock32_reset(void) {
    uint32_t i;

    g_last_error = NO_ERROR;
    g_last_level = 0u;
    g_last_optname = 0u;
    g_last_optval = 0u;
    g_last_optlen = 0u;
    g_last_is_set = 0u;

    g_stat_calls = 0u;
    g_stat_ip_mapped = 0u;
    g_stat_tcp_urgent = 0u;
    g_stat_errors = 0u;
    g_stat_partial_recv = 0u;

    g_hist_head = 0u;
    g_hist_count = 0u;
    for (i = 0u; i < WSOCK32_HISTORY_LEN; i += 1u) {
        g_hist_level[i] = 0u;
        g_hist_in_opt[i] = 0u;
        g_hist_out_opt[i] = 0u;
        g_hist_err[i] = 0u;
        g_hist_is_set[i] = 0u;
    }
    return 0u;
}

/*
 * Exact port of MapOldIpMulticastOptionToBsdValue() from
 * net/sockets/winsock2/wsock32/sockopt.c.
 */
WSOCK32_EXPORT uint32_t wsock32_map_old_ip_to_bsd(uint32_t optname) {
    switch (optname) {
    case OLD_IP_MULTICAST_IF:
        return IP_MULTICAST_IF;
    case OLD_IP_MULTICAST_TTL:
        return IP_MULTICAST_TTL;
    case OLD_IP_MULTICAST_LOOP:
        return IP_MULTICAST_LOOP;
    case OLD_IP_ADD_MEMBERSHIP:
        return IP_ADD_MEMBERSHIP;
    case OLD_IP_DROP_MEMBERSHIP:
        return IP_DROP_MEMBERSHIP;
    case OLD_IP_TTL:
        return IP_TTL;
    case OLD_IP_TOS:
        return IP_TOS;
    case OLD_IP_DONTFRAGMENT:
        return IP_DONTFRAGMENT;
    default:
        return optname;
    }
}

/*
 * Inverse mapping from Winsock 2.2 BSD IPPROTO_IP option values (ws2tcpip.h)
 * back to legacy Winsock 1.1 Steve Deering values (winsock.h / sockopt.c).
 */
WSOCK32_EXPORT uint32_t wsock32_map_bsd_ip_to_old(uint32_t optname) {
    switch (optname) {
    case IP_MULTICAST_IF:
        return OLD_IP_MULTICAST_IF;
    case IP_MULTICAST_TTL:
        return OLD_IP_MULTICAST_TTL;
    case IP_MULTICAST_LOOP:
        return OLD_IP_MULTICAST_LOOP;
    case IP_ADD_MEMBERSHIP:
        return OLD_IP_ADD_MEMBERSHIP;
    case IP_DROP_MEMBERSHIP:
        return OLD_IP_DROP_MEMBERSHIP;
    case IP_TTL:
        return OLD_IP_TTL;
    case IP_TOS:
        return OLD_IP_TOS;
    case IP_DONTFRAGMENT:
        return OLD_IP_DONTFRAGMENT;
    default:
        return optname;
    }
}

/*
 * Returns 1 if optname is one of the 8 legacy Steve Deering IPPROTO_IP options
 * remapped by sockopt.c, else 0.
 */
WSOCK32_EXPORT uint32_t wsock32_is_legacy_ip_opt(uint32_t optname) {
    if (optname >= OLD_IP_MULTICAST_IF && optname <= OLD_IP_DONTFRAGMENT) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns 1 if level is a recognized WinSock socket option level.
 */
WSOCK32_EXPORT uint32_t wsock32_is_valid_level(uint32_t level) {
    switch (level) {
    case SOL_SOCKET:
    case IPPROTO_IP:
    case IPPROTO_TCP:
    case IPPROTO_UDP:
    case IPPROTO_IPV6:
        return 1u;
    default:
        return 0u;
    }
}

/*
 * Returns option capability flags for a translated (BSD / Winsock 2.2)
 * level + optname pair.
 */
WSOCK32_EXPORT uint32_t wsock32_opt_flags(uint32_t level, uint32_t optname) {
    if (level == SOL_SOCKET) {
        switch (optname) {
        case SO_ACCEPTCONN:
        case SO_ERROR:
        case SO_TYPE:
        case SO_MAX_MSG_SIZE:
            return OPT_FLAG_READONLY;
        default:
            return OPT_FLAG_NONE;
        }
    }
    if (level == IPPROTO_TCP) {
        if (optname == TCP_BSDURGENT || optname == TCP_EXPEDITED_1122) {
            return OPT_FLAG_INVERT_BOOL;
        }
        return OPT_FLAG_NONE;
    }
    if (level == IPPROTO_IP) {
        if (wsock32_is_legacy_ip_opt(optname)) {
            return OPT_FLAG_LEGACY_MAP;
        }
        return OPT_FLAG_NONE;
    }
    return OPT_FLAG_NONE;
}

/*
 * Returns 1 if the option value requires boolean inversion between Winsock 1.1
 * TCP_BSDURGENT and Winsock 2.2 TCP_EXPEDITED_1122 (sockopt.c).
 */
WSOCK32_EXPORT uint32_t wsock32_opt_inverts_value(uint32_t level, uint32_t optname) {
    if (level == IPPROTO_TCP &&
        (optname == TCP_BSDURGENT || optname == TCP_EXPEDITED_1122)) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns the minimum valid buffer length in bytes for (level, optname), or
 * 0xFFFFFFFF if the option is unknown at the given level.
 * When is_v11 != 0, IPPROTO_IP and IPPROTO_TCP option names are translated
 * from Winsock 1.1 to Winsock 2.2 first.
 */
WSOCK32_EXPORT uint32_t wsock32_opt_min_len(
    uint32_t level,
    uint32_t optname,
    uint32_t is_v11
) {
    if (is_v11) {
        if (level == IPPROTO_IP) {
            optname = wsock32_map_old_ip_to_bsd(optname);
        } else if (level == IPPROTO_TCP && optname == TCP_BSDURGENT) {
            optname = TCP_EXPEDITED_1122;
        }
    }

    switch (level) {
    case SOL_SOCKET:
        switch (optname) {
        case SO_DEBUG:
        case SO_ACCEPTCONN:
        case SO_REUSEADDR:
        case SO_KEEPALIVE:
        case SO_DONTROUTE:
        case SO_BROADCAST:
        case SO_USELOOPBACK:
        case SO_OOBINLINE:
        case SO_DONTLINGER:
        case SO_EXCLUSIVEADDRUSE:
        case SO_SNDBUF:
        case SO_RCVBUF:
        case SO_SNDLOWAT:
        case SO_RCVLOWAT:
        case SO_SNDTIMEO:
        case SO_RCVTIMEO:
        case SO_ERROR:
        case SO_TYPE:
        case SO_GROUP_ID:
        case SO_MAX_MSG_SIZE:
            return SIZE_INT;
        case SO_LINGER:
            return SIZE_LINGER;
        default:
            return SOCKET_ERROR_U32;
        }

    case IPPROTO_IP:
        switch (optname) {
        case IP_OPTIONS:
            return 0u;
        case IP_HDRINCL:
        case IP_TOS:
        case IP_TTL:
        case IP_MULTICAST_IF:
        case IP_MULTICAST_TTL:
        case IP_MULTICAST_LOOP:
        case IP_DONTFRAGMENT:
        case IP_PKTINFO:
            return SIZE_INT;
        case IP_ADD_MEMBERSHIP:
        case IP_DROP_MEMBERSHIP:
            return SIZE_IP_MREQ;
        case IP_ADD_SOURCE_MEMBERSHIP:
        case IP_DROP_SOURCE_MEMBERSHIP:
        case IP_BLOCK_SOURCE:
        case IP_UNBLOCK_SOURCE:
            return SIZE_IP_MREQ_SOURCE;
        default:
            return SOCKET_ERROR_U32;
        }

    case IPPROTO_TCP:
        switch (optname) {
        case TCP_NODELAY:
        case TCP_EXPEDITED_1122:
            return SIZE_INT;
        default:
            return SOCKET_ERROR_U32;
        }

    case IPPROTO_UDP:
        switch (optname) {
        case UDP_NOCHECKSUM:
        case UDP_CHECKSUM_COVERAGE:
            return SIZE_INT;
        default:
            return SOCKET_ERROR_U32;
        }

    case IPPROTO_IPV6:
        switch (optname) {
        case IPV6_HDRINCL:
        case IPV6_UNICAST_HOPS:
        case IPV6_MULTICAST_IF:
        case IPV6_MULTICAST_HOPS:
        case IPV6_MULTICAST_LOOP:
        case IPV6_PKTINFO:
        case IPV6_HOPLIMIT:
            return SIZE_INT;
        case IPV6_ADD_MEMBERSHIP:
        case IPV6_DROP_MEMBERSHIP:
            return SIZE_IPV6_MREQ;
        default:
            return SOCKET_ERROR_U32;
        }

    default:
        return SOCKET_ERROR_U32;
    }
}

/*
 * Translate a Winsock 1.1 option code to its Winsock 2.2 (ws2_32.dll) value.
 * Mirrors getsockopt_v11 / setsockopt_v11 in sockopt.c.
 */
WSOCK32_EXPORT uint32_t wsock32_translate_opt_v11_to_v22(
    uint32_t level,
    uint32_t optname
) {
    uint32_t out_opt = optname;

    g_stat_calls += 1u;
    if (level == IPPROTO_IP) {
        out_opt = wsock32_map_old_ip_to_bsd(optname);
        if (out_opt != optname) {
            g_stat_ip_mapped += 1u;
        }
    } else if (level == IPPROTO_TCP && optname == TCP_BSDURGENT) {
        out_opt = TCP_EXPEDITED_1122;
        g_stat_tcp_urgent += 1u;
    }

    g_last_level = level;
    g_last_optname = out_opt;
    return out_opt;
}

/*
 * Translate a Winsock 2.2 (ws2_32.dll) option code back to Winsock 1.1.
 */
WSOCK32_EXPORT uint32_t wsock32_translate_opt_v22_to_v11(
    uint32_t level,
    uint32_t optname
) {
    uint32_t out_opt = optname;

    g_stat_calls += 1u;
    if (level == IPPROTO_IP) {
        out_opt = wsock32_map_bsd_ip_to_old(optname);
        if (out_opt != optname) {
            g_stat_ip_mapped += 1u;
        }
    } else if (level == IPPROTO_TCP && optname == TCP_EXPEDITED_1122) {
        out_opt = TCP_BSDURGENT;
        g_stat_tcp_urgent += 1u;
    }

    g_last_level = level;
    g_last_optname = out_opt;
    return out_opt;
}

/*
 * Validate socket option level, option name, direction, and length.
 * Returns NO_ERROR (0) on success, or WSAEINVAL / WSAENOPROTOOPT / WSAEFAULT.
 */
WSOCK32_EXPORT uint32_t wsock32_validate_opt(
    uint32_t level,
    uint32_t optname,
    uint32_t optlen,
    uint32_t is_set,
    uint32_t is_v11
) {
    uint32_t bsd_opt;
    uint32_t min_len;

    if (!wsock32_is_valid_level(level)) {
        return WSAEINVAL;
    }

    bsd_opt = optname;
    if (is_v11) {
        if (level == IPPROTO_IP) {
            bsd_opt = wsock32_map_old_ip_to_bsd(optname);
        } else if (level == IPPROTO_TCP && optname == TCP_BSDURGENT) {
            bsd_opt = TCP_EXPEDITED_1122;
        }
    }

    min_len = wsock32_opt_min_len(level, bsd_opt, 0u);
    if (min_len == SOCKET_ERROR_U32) {
        return WSAENOPROTOOPT;
    }

    if (is_set && (wsock32_opt_flags(level, bsd_opt) & OPT_FLAG_READONLY)) {
        return WSAENOPROTOOPT;
    }

    if (optlen < min_len) {
        return WSAEFAULT;
    }

    return NO_ERROR;
}

/*
 * Mirrors setsockopt_v11 value handling in sockopt.c: for TCP_BSDURGENT with
 * optlen >= sizeof(INT), the low byte is logically inverted before forwarding
 * as TCP_EXPEDITED_1122.
 */
WSOCK32_EXPORT uint32_t wsock32_translate_setsockopt_val(
    uint32_t level,
    uint32_t optname,
    uint32_t optval,
    uint32_t optlen
) {
    if (level == IPPROTO_TCP && optname == TCP_BSDURGENT && optlen >= SIZE_INT) {
        uint8_t low_byte = (uint8_t)(optval & 0xFFu);
        return low_byte ? 0u : 1u;
    }
    return optval;
}

/*
 * Mirrors getsockopt_v11 value handling in sockopt.c: TCP_BSDURGENT returns
 * the logical inverse of the TCP_EXPEDITED_1122 low byte.
 */
WSOCK32_EXPORT uint32_t wsock32_translate_getsockopt_val(
    uint32_t level,
    uint32_t optname,
    uint32_t optval
) {
    if (level == IPPROTO_TCP && optname == TCP_BSDURGENT) {
        uint8_t low_byte = (uint8_t)(optval & 0xFFu);
        uint32_t out = optval & 0xFFFFFF00u;
        return out | (low_byte ? 0u : 1u);
    }
    return optval;
}

/*
 * Full translation + validation + state recording pipeline for a Winsock 1.1
 * getsockopt_v11 / setsockopt_v11 call. Returns NO_ERROR or a WSA* error code.
 */
WSOCK32_EXPORT uint32_t wsock32_translate_and_record(
    uint32_t level,
    uint32_t optname,
    uint32_t optval,
    uint32_t optlen,
    uint32_t is_set
) {
    uint32_t out_opt = optname;
    uint32_t out_val = optval;
    uint32_t out_len = optlen;
    uint32_t err;

    g_stat_calls += 1u;

    if (level == IPPROTO_IP) {
        out_opt = wsock32_map_old_ip_to_bsd(optname);
        if (out_opt != optname) {
            g_stat_ip_mapped += 1u;
        }
    } else if (level == IPPROTO_TCP && optname == TCP_BSDURGENT) {
        out_opt = TCP_EXPEDITED_1122;
        g_stat_tcp_urgent += 1u;
        if (is_set) {
            if (optlen >= SIZE_INT) {
                out_val = wsock32_translate_setsockopt_val(level, optname, optval, optlen);
                out_len = SIZE_INT;
            }
        } else {
            out_val = wsock32_translate_getsockopt_val(level, optname, optval);
        }
    }

    err = wsock32_validate_opt(level, out_opt, out_len, is_set, 0u);
    if (err != NO_ERROR) {
        g_stat_errors += 1u;
    }

    g_last_error = err;
    g_last_level = level;
    g_last_optname = out_opt;
    g_last_optval = out_val;
    g_last_optlen = out_len;
    g_last_is_set = is_set ? 1u : 0u;

    record_history(level, optname, out_opt, err, is_set);
    return err;
}

/*
 * Mirrors recv() and recvfrom() in sockopt.c:
 *   - If wsarecv_rc == SOCKET_ERROR_U32, return SOCKET_ERROR_U32.
 *   - If (local_flags & MSG_PARTIAL) != 0, set last error to WSAEMSGSIZE and
 *     return negated byte count (two's complement uint32_t).
 *   - Otherwise clear last error and return bytes_received.
 */
WSOCK32_EXPORT uint32_t wsock32_map_recv_result(
    uint32_t bytes_received,
    uint32_t local_flags,
    uint32_t wsarecv_rc
) {
    if (wsarecv_rc == SOCKET_ERROR_U32) {
        g_stat_errors += 1u;
        return SOCKET_ERROR_U32;
    }
    if (local_flags & MSG_PARTIAL) {
        g_last_error = WSAEMSGSIZE;
        g_stat_partial_recv += 1u;
        return (uint32_t)(0u - bytes_received);
    }
    g_last_error = NO_ERROR;
    return bytes_received;
}

/*
 * Maps wsock32.def local (implemented in sockopt.c) export ordinals to a
 * compact tag: 1=getsockopt_v11, 2=recv, 3=recvfrom, 4=setsockopt_v11, 0=other.
 */
WSOCK32_EXPORT uint32_t wsock32_local_ordinal_kind(uint32_t ordinal) {
    switch (ordinal) {
    case WSOCK32_ORD_GETSOCKOPT:
        return 1u;
    case WSOCK32_ORD_RECV:
        return 2u;
    case WSOCK32_ORD_RECVFROM:
        return 3u;
    case WSOCK32_ORD_SETSOCKOPT:
        return 4u;
    default:
        return 0u;
    }
}

/* --- State and statistics getters --- */

WSOCK32_EXPORT uint32_t wsock32_get_last_error(void) {
    return g_last_error;
}

WSOCK32_EXPORT uint32_t wsock32_get_last_level(void) {
    return g_last_level;
}

WSOCK32_EXPORT uint32_t wsock32_get_last_optname(void) {
    return g_last_optname;
}

WSOCK32_EXPORT uint32_t wsock32_get_last_optval(void) {
    return g_last_optval;
}

WSOCK32_EXPORT uint32_t wsock32_get_last_optlen(void) {
    return g_last_optlen;
}

WSOCK32_EXPORT uint32_t wsock32_get_last_is_set(void) {
    return g_last_is_set;
}

WSOCK32_EXPORT uint32_t wsock32_get_stat_calls(void) {
    return g_stat_calls;
}

WSOCK32_EXPORT uint32_t wsock32_get_stat_ip_mapped(void) {
    return g_stat_ip_mapped;
}

WSOCK32_EXPORT uint32_t wsock32_get_stat_tcp_urgent(void) {
    return g_stat_tcp_urgent;
}

WSOCK32_EXPORT uint32_t wsock32_get_stat_errors(void) {
    return g_stat_errors;
}

WSOCK32_EXPORT uint32_t wsock32_get_stat_partial_recv(void) {
    return g_stat_partial_recv;
}

WSOCK32_EXPORT uint32_t wsock32_get_history_count(void) {
    return g_hist_count;
}

/*
 * Field selector for history ring entry index (0 = oldest retained if full):
 *   0=level, 1=in_opt, 2=out_opt, 3=err, 4=is_set.
 */
WSOCK32_EXPORT uint32_t wsock32_get_history_entry(uint32_t index, uint32_t field) {
    uint32_t slot;

    if (index >= g_hist_count) {
        return 0u;
    }
    if (g_hist_count < WSOCK32_HISTORY_LEN) {
        slot = index;
    } else {
        slot = (g_hist_head + index) & WSOCK32_HISTORY_MASK;
    }

    switch (field) {
    case 0u:
        return g_hist_level[slot];
    case 1u:
        return g_hist_in_opt[slot];
    case 2u:
        return g_hist_out_opt[slot];
    case 3u:
        return g_hist_err[slot];
    case 4u:
        return g_hist_is_set[slot];
    default:
        return 0u;
    }
}
