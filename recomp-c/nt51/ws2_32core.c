/*
 * NT 5.1 (Windows XP) ws2_32.dll address, addrinfo, and catalog core helpers
 * ported to standalone freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/sockets/winsock2/ws2_32/src/addrconv.cpp:
 *       NToACharStrings, htonl, htons, ntohl, ntohs, inet_addr, inet_ntoa,
 *       WSAHtonl/WSAHtons/WSANtohl/WSANtohs byte-order rules
 *       (MAX_EIGHT_BIT_VALUE, MAX_SIXTEEN_BIT_VALUE, MAX_TWENTY_FOUR_BIT_VALUE,
 *       BASE_TEN, BASE_EIGHT, BASE_SIXTEEN, SWAP_LONG, WS_SWAP_SHORT)
 *   - net/sockets/winsock2/ws2_32/src/addrinfo.cpp:
 *       ParseV4Address, DomainNameLength, CopyDomainName, getaddrinfo hints
 *       validation (PF_UNSPEC/PF_INET/PF_INET6, AI_CANONNAME, AI_NUMERICHOST,
 *       EAI_BADFLAGS/EAI_FAMILY/EAI_SOCKTYPE/EAI_NONAME/EAI_FAIL),
 *       getipnodebyaddr reverse IPv4 formatting (in-addr.arpa.)
 *   - net/sockets/winsock2/ws2_32/src/dcatitem.cpp:
 *       PROTO_CATALOG_ITEM sequence key formatting (SEQUENCE_KEY_DIGITS = 12),
 *       PACKED_CAT_ITEM flat field packing
 *   - net/sockets/winsock2/ws2_32/src/dcatalog.cpp:
 *       DCATALOG::GetCountedCatalogItemFromAttributes matching strength rules
 *       (MATCHED_NONE, MATCHED_TYPE, MATCHED_TYPE_FAMILY,
 *       MATCHED_TYPE_FAMILY_PROTOCOL, LAYERED_PROTOCOL, PFL_MATCHES_PROTOCOL_ZERO)
 *
 * Exported ABI rules:
 *   - Use uint32_t for exported scalar/offset parameters (no signext i8).
 *   - Large scratch buffers are static (64 KiB wasm stack).
 *   - Byte loops instead of struct copies or memset/memcpy.
 *   - 32-bit arithmetic only (no 64-bit __multi3 helpers).
 *   - Zero imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 WinSock2 constants (winsock2.h / ws2tcpip.h / dcatalog.cpp) ---- */

#define ERROR_SUCCESS              0u
#define WS2_SOCKET_ERROR           0xFFFFFFFFu

#define AF_UNSPEC                  0u
#define AF_INET                    2u
#define AF_INET6                   23u
#define PF_UNSPEC                  AF_UNSPEC
#define PF_INET                    AF_INET
#define PF_INET6                   AF_INET6

#define SOCK_STREAM                1u
#define SOCK_DGRAM                 2u
#define SOCK_RAW                   3u

#define IPPROTO_IP                 0u
#define IPPROTO_ICMP               1u
#define IPPROTO_TCP                6u
#define IPPROTO_UDP                17u

#define INADDR_ANY                 0x00000000u
#define INADDR_LOOPBACK            0x7F000001u
#define INADDR_NONE                0xFFFFFFFFu

/* addrconv.cpp range and base constants */
#define MAX_EIGHT_BIT_VALUE        0xFFu
#define MAX_SIXTEEN_BIT_VALUE      0xFFFFu
#define MAX_TWENTY_FOUR_BIT_VALUE  0xFFFFFFu
#define BASE_TEN                   10u
#define BASE_EIGHT                 8u
#define BASE_SIXTEEN               16u

/* winsock2.h byte order constants used by WSAHtonl/WSAHtons */
#define BIGENDIAN                  0x0000u
#define LITTLEENDIAN               0x0001u

/* winsock2.h catalog constants */
#define LAYERED_PROTOCOL           0u
#define BASE_PROTOCOL              1u
#define PFL_MATCHES_PROTOCOL_ZERO  0x00000004u

/* dcatalog.cpp match strength constants */
#define MATCHED_NONE                 0u
#define MATCHED_TYPE                 1u
#define MATCHED_TYPE_FAMILY          2u
#define MATCHED_TYPE_FAMILY_PROTOCOL 3u

/* dcatitem.cpp registry key formatting constant */
#define SEQUENCE_KEY_DIGITS        12u

/* addrinfo.cpp / ws2tcpip.h constants */
#define NI_MAXHOST                 1025u
#define AI_PASSIVE                 0x01u
#define AI_CANONNAME               0x02u
#define AI_NUMERICHOST             0x04u

/* WSA error codes (winerror.h / winsock2.h) */
#define WSABASEERR                 10000u
#define WSAEINTR                   (WSABASEERR + 4u)
#define WSAEBADF                   (WSABASEERR + 9u)
#define WSAEACCES                  (WSABASEERR + 13u)
#define WSAEFAULT                  (WSABASEERR + 14u)
#define WSAEINVAL                  (WSABASEERR + 22u)
#define WSAEMFILE                  (WSABASEERR + 24u)
#define WSAEWOULDBLOCK             (WSABASEERR + 35u)
#define WSAEINPROGRESS             (WSABASEERR + 36u)
#define WSAEALREADY                (WSABASEERR + 37u)
#define WSAENOTSOCK                (WSABASEERR + 38u)
#define WSAEDESTADDRREQ            (WSABASEERR + 39u)
#define WSAEMSGSIZE                (WSABASEERR + 40u)
#define WSAEPROTOTYPE              (WSABASEERR + 41u)
#define WSAENOPROTOOPT             (WSABASEERR + 42u)
#define WSAEPROTONOSUPPORT         (WSABASEERR + 43u)
#define WSAESOCKTNOSUPPORT         (WSABASEERR + 44u)
#define WSAEOPNOTSUPP              (WSABASEERR + 45u)
#define WSAEPFNOSUPPORT            (WSABASEERR + 46u)
#define WSAEAFNOSUPPORT            (WSABASEERR + 47u)
#define WSAEADDRINUSE              (WSABASEERR + 48u)
#define WSAEADDRNOTAVAIL           (WSABASEERR + 49u)
#define WSAENETDOWN                (WSABASEERR + 50u)
#define WSAENETUNREACH             (WSABASEERR + 51u)
#define WSAENETRESET               (WSABASEERR + 52u)
#define WSAECONNABORTED            (WSABASEERR + 53u)
#define WSAECONNRESET              (WSABASEERR + 54u)
#define WSAENOBUFS                 (WSABASEERR + 55u)
#define WSAEISCONN                 (WSABASEERR + 56u)
#define WSAENOTCONN                (WSABASEERR + 57u)
#define WSAESHUTDOWN               (WSABASEERR + 58u)
#define WSAETIMEDOUT               (WSABASEERR + 60u)
#define WSAECONNREFUSED            (WSABASEERR + 61u)
#define WSAEHOSTDOWN               (WSABASEERR + 64u)
#define WSAEHOSTUNREACH            (WSABASEERR + 65u)
#define WSASYSNOTREADY             (WSABASEERR + 91u)
#define WSAVERNOTSUPPORTED         (WSABASEERR + 92u)
#define WSANOTINITIALISED          (WSABASEERR + 93u)
#define WSASYSCALLFAILURE          (WSABASEERR + 107u)
#define WSAHOST_NOT_FOUND          (WSABASEERR + 1001u)
#define WSATRY_AGAIN               (WSABASEERR + 1002u)
#define WSANO_RECOVERY             (WSABASEERR + 1003u)
#define WSANO_DATA                 (WSABASEERR + 1004u)

/* getaddrinfo EAI_* aliases (ws2tcpip.h) */
#define EAI_AGAIN                  WSATRY_AGAIN
#define EAI_BADFLAGS               WSAEINVAL
#define EAI_FAIL                   WSANO_RECOVERY
#define EAI_FAMILY                 WSAEAFNOSUPPORT
#define EAI_NONAME                 WSAHOST_NOT_FOUND
#define EAI_SOCKTYPE               WSAESOCKTNOSUPPORT

/* Byte-swap macros from addrconv.cpp */
#define SWAP_LONG(l)                                \
    ( ( ((l) >> 24) & 0x000000FFu ) |               \
      ( ((l) >>  8) & 0x0000FF00u ) |               \
      ( ((l) <<  8) & 0x00FF0000u ) |               \
      ( ((l) << 24) & 0xFF000000u ) )

#define WS_SWAP_SHORT(s)                            \
    ( ( ((s) >> 8) & 0x00FFu ) |                    \
      ( ((s) << 8) & 0xFF00u ) )

/* ---- Static buffers and state (keep stack small for wasm32) ---- */

#define WS2_IO_BUF_SIZE      2048u
#define WS2_NTOA_BUF_SIZE    16u
#define WS2_KEY_BUF_SIZE     16u
#define WS2_REV_BUF_SIZE     48u
#define WS2_MAX_CATALOG      16u
#define WS2_NAME_BUF_SIZE    1028u

static uint8_t  g_io_buf[WS2_IO_BUF_SIZE];
static uint8_t  g_ntoa_buf[WS2_NTOA_BUF_SIZE];
static uint8_t  g_key_buf[WS2_KEY_BUF_SIZE];
static uint8_t  g_rev_buf[WS2_REV_BUF_SIZE];
static uint8_t  g_name_buf[WS2_NAME_BUF_SIZE];

static uint32_t g_last_error = ERROR_SUCCESS;

/* Counters for ws2_get_stats() */
static uint32_t g_stat_addr_conv = 0u;
static uint32_t g_stat_dns_parse = 0u;
static uint32_t g_stat_cat_lookup = 0u;
static uint32_t g_stat_cat_hits = 0u;
static uint32_t g_stat_err_classify = 0u;

/* Flat PROTO_CATALOG_ITEM subset from dcatitem.cpp / WSAPROTOCOL_INFOW */
typedef struct {
    uint32_t in_use;
    uint32_t catalog_entry_id;
    uint32_t chain_len;          /* ProtocolChain.ChainLen (0 == LAYERED_PROTOCOL) */
    uint32_t address_family;     /* iAddressFamily */
    uint32_t socket_type;        /* iSocketType */
    uint32_t protocol;           /* iProtocol */
    uint32_t protocol_max_off;   /* iProtocolMaxOffset */
    uint32_t provider_flags;     /* dwProviderFlags */
    uint32_t service_flags1;     /* dwServiceFlags1 */
    uint32_t network_byte_order; /* iNetworkByteOrder */
} WS2_CATALOG_ENTRY;

static WS2_CATALOG_ENTRY g_catalog[WS2_MAX_CATALOG];
static uint32_t g_catalog_count = 0u;
static uint32_t g_next_catalog_id = 1001u;

/*
 * NToACharStrings from addrconv.cpp:
 * Compact formatting helper that reproduces the exact 4-byte lookup semantics
 * (up to 3 ASCII digits plus length) without inflating WASM data section size.
 */
static uint32_t format_octet(uint8_t val, uint8_t *dst) {
    uint32_t v = (uint32_t)val;
    if (v >= 100u) {
        uint32_t h = v / 100u;
        uint32_t rem = v - h * 100u;
        uint32_t t = rem / 10u;
        uint32_t o = rem - t * 10u;
        dst[0] = (uint8_t)('0' + h);
        dst[1] = (uint8_t)('0' + t);
        dst[2] = (uint8_t)('0' + o);
        return 3u;
    }
    if (v >= 10u) {
        uint32_t t = v / 10u;
        uint32_t o = v - t * 10u;
        dst[0] = (uint8_t)('0' + t);
        dst[1] = (uint8_t)('0' + o);
        return 2u;
    }
    dst[0] = (uint8_t)('0' + v);
    return 1u;
}

static uint32_t is_ascii_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\n' ||
            c == '\v' || c == '\f' || c == '\r');
}

static void zero_bytes(uint8_t *p, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

/* ---- Buffer accessors for host/WASM interop ---- */

WASM_EXPORT uint32_t ws2_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t ws2_io_buf_size(void) {
    return WS2_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t ws2_ntoa_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_ntoa_buf;
}

WASM_EXPORT uint32_t ws2_key_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_key_buf;
}

WASM_EXPORT uint32_t ws2_rev_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_rev_buf;
}

WASM_EXPORT uint32_t ws2_name_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_name_buf;
}

/* ---- Error slot ---- */

WASM_EXPORT uint32_t ws2_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void ws2_set_last_error(uint32_t err) {
    g_last_error = err;
}

/* ---- addrconv.cpp: byte-order conversion ---- */

WASM_EXPORT uint32_t ws2_htonl(uint32_t hostlong) {
    return SWAP_LONG(hostlong);
}

WASM_EXPORT uint32_t ws2_htons(uint32_t hostshort) {
    return WS_SWAP_SHORT(hostshort & 0xFFFFu);
}

WASM_EXPORT uint32_t ws2_ntohl(uint32_t netlong) {
    return SWAP_LONG(netlong);
}

WASM_EXPORT uint32_t ws2_ntohs(uint32_t netshort) {
    return WS_SWAP_SHORT(netshort & 0xFFFFu);
}

/*
 * Byte-order conversion conditioned on WSAPROTOCOL_INFOW.iNetworkByteOrder
 * as implemented in WSAHtonl/WSANtohl and WSAHtons/WSANtohs (addrconv.cpp).
 */
WASM_EXPORT uint32_t ws2_wsa_conv_long(uint32_t val, uint32_t network_byte_order) {
    if (network_byte_order == LITTLEENDIAN) {
        return val;
    }
    return SWAP_LONG(val);
}

WASM_EXPORT uint32_t ws2_wsa_conv_short(uint32_t val, uint32_t network_byte_order) {
    uint32_t s = val & 0xFFFFu;
    if (network_byte_order == LITTLEENDIAN) {
        return s;
    }
    return WS_SWAP_SHORT(s);
}

/* ---- addrconv.cpp: inet_addr / inet_ntoa ---- */

/*
 * Parse an IPv4 dotted address from g_io_buf[0..len].
 * Matches NT 5.1 addrconv.cpp rules:
 *   - " " returns INADDR_ANY (0.0.0.0).
 *   - Supports 1, 2, 3, or 4 dot-separated parts in base 10, 8, or 16
 *     with range checks against MAX_EIGHT_BIT_VALUE, MAX_SIXTEEN_BIT_VALUE,
 *     and MAX_TWENTY_FOUR_BIT_VALUE.
 *   - Trailing ASCII whitespace is allowed; other trailing bytes fail.
 * Returns network-order uint32_t (little-endian memory bytes b0,b1,b2,b3),
 * or INADDR_NONE (0xFFFFFFFF) on error.
 */
WASM_EXPORT uint32_t ws2_inet_addr(uint32_t len) {
    uint32_t parts[4];
    uint32_t num_parts = 0u;
    uint32_t pos = 0u;
    uint32_t out_val = 0u;

    g_stat_addr_conv++;

    if (len > WS2_IO_BUF_SIZE) {
        g_last_error = WSAEFAULT;
        return INADDR_NONE;
    }

    /* Special case documented in addrconv.cpp: " " returns INADDR_ANY */
    if (len == 1u && g_io_buf[0] == ' ') {
        g_last_error = ERROR_SUCCESS;
        return INADDR_ANY;
    }
    if (len == 2u && g_io_buf[0] == ' ' && g_io_buf[1] == '\0') {
        g_last_error = ERROR_SUCCESS;
        return INADDR_ANY;
    }

    if (len == 0u || g_io_buf[0] == '\0') {
        g_last_error = ERROR_SUCCESS;
        return INADDR_NONE;
    }

    while (num_parts < 4u) {
        uint32_t base = BASE_TEN;
        uint32_t val = 0u;
        uint32_t digits = 0u;

        if (pos >= len || g_io_buf[pos] == '\0') {
            return INADDR_NONE;
        }

        if (g_io_buf[pos] == '0') {
            if (pos + 1u < len && (g_io_buf[pos + 1u] == 'x' || g_io_buf[pos + 1u] == 'X')) {
                base = BASE_SIXTEEN;
                pos += 2u;
            } else {
                base = BASE_EIGHT;
            }
        }

        while (pos < len) {
            uint8_t c = g_io_buf[pos];
            uint32_t d;

            if (c >= '0' && c <= '9') {
                d = (uint32_t)(c - '0');
            } else if (base == BASE_SIXTEEN && c >= 'a' && c <= 'f') {
                d = (uint32_t)(c - 'a' + 10u);
            } else if (base == BASE_SIXTEEN && c >= 'A' && c <= 'F') {
                d = (uint32_t)(c - 'A' + 10u);
            } else {
                break;
            }

            if (d >= base) {
                return INADDR_NONE;
            }
            /* Prevent 32-bit wrap while accumulating */
            if (base == BASE_TEN && val > 429496729u) {
                return INADDR_NONE;
            }
            if (base == BASE_EIGHT && val > 0x1FFFFFFFu) {
                return INADDR_NONE;
            }
            if (base == BASE_SIXTEEN && val > 0x0FFFFFFFu) {
                return INADDR_NONE;
            }
            {
                uint32_t next = val * base + d;
                if (next < val) {
                    return INADDR_NONE;
                }
                val = next;
            }
            digits++;
            pos++;
        }

        if (digits == 0u) {
            return INADDR_NONE;
        }

        parts[num_parts++] = val;

        if (pos < len && g_io_buf[pos] == '.') {
            if (num_parts == 4u) {
                return INADDR_NONE;
            }
            pos++;
            continue;
        }
        break;
    }

    /* Check trailing characters: NUL or ASCII whitespace only */
    if (pos < len && g_io_buf[pos] != '\0') {
        if (!is_ascii_space(g_io_buf[pos])) {
            return INADDR_NONE;
        }
    }

    switch (num_parts) {
        case 1u:
            out_val = SWAP_LONG(parts[0]);
            break;
        case 2u:
            if (parts[0] > MAX_EIGHT_BIT_VALUE || parts[1] > MAX_TWENTY_FOUR_BIT_VALUE) {
                return INADDR_NONE;
            }
            out_val = (parts[0]) |
                      ((parts[1] >> 16) & 0xFFu) << 8 |
                      ((parts[1] >> 8) & 0xFFu) << 16 |
                      (parts[1] & 0xFFu) << 24;
            break;
        case 3u:
            if (parts[0] > MAX_EIGHT_BIT_VALUE || parts[1] > MAX_EIGHT_BIT_VALUE ||
                parts[2] > MAX_SIXTEEN_BIT_VALUE) {
                return INADDR_NONE;
            }
            out_val = (parts[0]) |
                      (parts[1] << 8) |
                      ((parts[2] >> 8) & 0xFFu) << 16 |
                      (parts[2] & 0xFFu) << 24;
            break;
        case 4u:
            if (parts[0] > MAX_EIGHT_BIT_VALUE || parts[1] > MAX_EIGHT_BIT_VALUE ||
                parts[2] > MAX_EIGHT_BIT_VALUE || parts[3] > MAX_EIGHT_BIT_VALUE) {
                return INADDR_NONE;
            }
            out_val = (parts[0]) |
                      (parts[1] << 8) |
                      (parts[2] << 16) |
                      (parts[3] << 24);
            break;
        default:
            return INADDR_NONE;
    }

    g_last_error = ERROR_SUCCESS;
    return out_val;
}

/*
 * Format network-order IPv4 uint32_t into g_ntoa_buf (NUL-terminated).
 * Mirrors inet_ntoa in addrconv.cpp. Returns formatted length (excluding NUL).
 */
WASM_EXPORT uint32_t ws2_inet_ntoa(uint32_t in_addr_net) {
    uint32_t pos = 0u;
    uint32_t i;

    g_stat_addr_conv++;
    zero_bytes(g_ntoa_buf, WS2_NTOA_BUF_SIZE);

    for (i = 0u; i < 4u; i++) {
        uint8_t b = (uint8_t)((in_addr_net >> (i * 8u)) & 0xFFu);
        pos += format_octet(b, &g_ntoa_buf[pos]);
        if (i < 3u) {
            g_ntoa_buf[pos++] = '.';
        }
    }
    g_ntoa_buf[pos] = '\0';
    return pos;
}

/* ---- addrinfo.cpp: ParseV4Address, reverse IPv4, DNS label helpers, hints ---- */

/*
 * Strict IPv4 literal parser from addrinfo.cpp (ParseV4Address).
 * Syntax: a.b.c.d with decimal digits only, no leading zeros (except "0"),
 * each octet in [0, 255].
 * Reads g_io_buf[0..len]. Returns 1 on success (stores result at *out_addr
 * or retrievable via ws2_inet_addr; here returns packed value via a static slot),
 * 0 on failure.
 */
static uint32_t g_parsed_v4 = 0u;

WASM_EXPORT uint32_t ws2_get_parsed_v4(void) {
    return g_parsed_v4;
}

WASM_EXPORT uint32_t ws2_parse_v4_address(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t out = 0u;
    uint32_t i;

    g_stat_addr_conv++;
    g_parsed_v4 = 0u;

    if (len == 0u || len > WS2_IO_BUF_SIZE) {
        return 0u;
    }

    for (i = 0u; i < 4u; i++) {
        uint32_t number = 0u;
        uint32_t num_chars = 0u;

        for (;;) {
            uint8_t ch;
            if (pos >= len) {
                if (num_chars > 0u && i == 3u) {
                    break;
                }
                return 0u;
            }
            ch = g_io_buf[pos++];
            if (ch == '\0') {
                if (num_chars > 0u && i == 3u) {
                    break;
                }
                return 0u;
            } else if (ch == '.') {
                if (num_chars > 0u && i < 3u) {
                    break;
                }
                return 0u;
            } else if (ch >= '0' && ch <= '9') {
                if (num_chars != 0u && number == 0u) {
                    return 0u;
                }
                num_chars++;
                if (num_chars <= 3u) {
                    number = 10u * number + (uint32_t)(ch - '0');
                } else {
                    return 0u;
                }
            } else {
                return 0u;
            }
        }

        if (number > 255u) {
            return 0u;
        }
        out |= (number << (i * 8u));
    }

    g_parsed_v4 = out;
    return 1u;
}

/*
 * Format reverse DNS lookup name for IPv4 as in getipnodebyaddr (addrinfo.cpp):
 * "%u.%u.%u.%u.in-addr.arpa." written into g_rev_buf.
 * Returns string length (excluding NUL).
 */
WASM_EXPORT uint32_t ws2_format_reverse_v4(uint32_t in_addr_net) {
    static const uint8_t suffix[] = ".in-addr.arpa.";
    uint32_t pos = 0u;
    uint32_t i;

    zero_bytes(g_rev_buf, WS2_REV_BUF_SIZE);

    for (i = 0u; i < 4u; i++) {
        uint32_t idx = 3u - i;
        uint8_t b = (uint8_t)((in_addr_net >> (idx * 8u)) & 0xFFu);
        pos += format_octet(b, &g_rev_buf[pos]);
        if (i < 3u) {
            g_rev_buf[pos++] = '.';
        }
    }

    for (i = 0u; suffix[i] != '\0'; i++) {
        g_rev_buf[pos++] = suffix[i];
    }
    g_rev_buf[pos] = '\0';
    return pos;
}

/*
 * DomainNameLength from addrinfo.cpp.
 * Message lives in g_io_buf[0..total]. Name starts at byte offset `start_off`.
 * Handles DNS compression pointers (0xC0) with NI_MAXHOST (1025) loop guard.
 * Returns length including NUL terminator on success, or 0 on error.
 */
WASM_EXPORT uint32_t ws2_domain_name_length(uint32_t total, uint32_t start_off) {
    uint32_t name_len = 0u;
    uint32_t off = start_off;
    uint32_t size;

    g_stat_dns_parse++;

    if (total > WS2_IO_BUF_SIZE || start_off >= total) {
        return 0u;
    }
    size = total - off;

    for (;;) {
        uint8_t label_len;
        if (size < 1u) {
            return 0u;
        }
        label_len = g_io_buf[off];

        if ((label_len & 0xC0u) == 0xC0u) {
            uint32_t pointer;
            if (size < 2u) {
                return 0u;
            }
            pointer = (((uint32_t)(label_len & 0x3Fu)) << 8) | (uint32_t)g_io_buf[off + 1u];
            if (pointer >= total) {
                return 0u;
            }
            off = pointer;
            size = total - pointer;
            continue;
        }

        off += 1u;
        size -= 1u;

        if (label_len == 0u) {
            break;
        }
        if (size < (uint32_t)label_len) {
            return 0u;
        }

        name_len += (uint32_t)label_len + 1u;
        off += (uint32_t)label_len;
        size -= (uint32_t)label_len;

        if (name_len > NI_MAXHOST) {
            return 0u;
        }
    }

    return name_len;
}

/*
 * CopyDomainName from addrinfo.cpp.
 * Validates with ws2_domain_name_length first, then writes NUL-terminated
 * dotted string to g_name_buf. Returns string length (excluding NUL),
 * or 0 on error.
 */
WASM_EXPORT uint32_t ws2_copy_domain_name(uint32_t total, uint32_t start_off) {
    uint32_t needed = ws2_domain_name_length(total, start_off);
    uint32_t off = start_off;
    uint32_t out_pos = 0u;

    zero_bytes(g_name_buf, WS2_NAME_BUF_SIZE);
    if (needed == 0u || needed >= WS2_NAME_BUF_SIZE) {
        return 0u;
    }

    for (;;) {
        uint8_t label_len = g_io_buf[off];
        if ((label_len & 0xC0u) == 0xC0u) {
            off = (((uint32_t)(label_len & 0x3Fu)) << 8) | (uint32_t)g_io_buf[off + 1u];
            continue;
        }
        off += 1u;
        if (label_len == 0u) {
            if (out_pos > 0u) {
                g_name_buf[out_pos - 1u] = '\0';
                out_pos--;
            } else {
                g_name_buf[0] = '\0';
            }
            break;
        }
        copy_bytes(&g_name_buf[out_pos], &g_io_buf[off], (uint32_t)label_len);
        out_pos += (uint32_t)label_len;
        g_name_buf[out_pos++] = '.';
        off += (uint32_t)label_len;
    }

    return out_pos;
}

/*
 * Validate getaddrinfo hints fields per addrinfo.cpp.
 * Returns ERROR_SUCCESS (0) or EAI_* (WSA error code).
 */
WASM_EXPORT uint32_t ws2_validate_addrinfo_hints(
    uint32_t has_node_name,
    uint32_t has_service_name,
    uint32_t ai_flags,
    uint32_t ai_family,
    uint32_t ai_socktype,
    uint32_t ai_protocol,
    uint32_t non_hint_fields_nonzero
) {
    (void)ai_protocol;

    if (!has_node_name && !has_service_name) {
        g_last_error = EAI_NONAME;
        return EAI_NONAME;
    }

    if (non_hint_fields_nonzero) {
        g_last_error = EAI_FAIL;
        return EAI_FAIL;
    }

    if ((ai_flags & AI_CANONNAME) != 0u && !has_node_name) {
        g_last_error = EAI_BADFLAGS;
        return EAI_BADFLAGS;
    }

    if (ai_family != PF_UNSPEC && ai_family != PF_INET && ai_family != PF_INET6) {
        g_last_error = EAI_FAMILY;
        return EAI_FAMILY;
    }

    if (ai_socktype != 0u && ai_socktype != SOCK_STREAM &&
        ai_socktype != SOCK_DGRAM && ai_socktype != SOCK_RAW) {
        g_last_error = EAI_SOCKTYPE;
        return EAI_SOCKTYPE;
    }

    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- dcatitem.cpp / dcatalog.cpp: WSAPROTOCOL_INFO catalog core ---- */

/*
 * Format the 12-digit zero-padded sequence key name used by
 * PROTO_CATALOG_ITEM::InitializeFromRegistry / WriteToRegistry in dcatitem.cpp
 * (SEQUENCE_KEY_DIGITS = 12). Writes into g_key_buf. Returns 12.
 */
WASM_EXPORT uint32_t ws2_cat_format_keyname(uint32_t seq_num) {
    uint32_t val = seq_num;
    uint32_t i;

    zero_bytes(g_key_buf, WS2_KEY_BUF_SIZE);
    for (i = SEQUENCE_KEY_DIGITS; i > 0u; i--) {
        uint32_t d = val % 10u;
        val = val / 10u;
        g_key_buf[i - 1u] = (uint8_t)('0' + d);
    }
    g_key_buf[SEQUENCE_KEY_DIGITS] = '\0';
    return SEQUENCE_KEY_DIGITS;
}

WASM_EXPORT void ws2_cat_reset(void) {
    uint32_t i;
    for (i = 0u; i < WS2_MAX_CATALOG; i++) {
        g_catalog[i].in_use = 0u;
        g_catalog[i].catalog_entry_id = 0u;
        g_catalog[i].chain_len = 0u;
        g_catalog[i].address_family = 0u;
        g_catalog[i].socket_type = 0u;
        g_catalog[i].protocol = 0u;
        g_catalog[i].protocol_max_off = 0u;
        g_catalog[i].provider_flags = 0u;
        g_catalog[i].service_flags1 = 0u;
        g_catalog[i].network_byte_order = BIGENDIAN;
    }
    g_catalog_count = 0u;
    g_next_catalog_id = 1001u;
}

WASM_EXPORT uint32_t ws2_cat_count(void) {
    return g_catalog_count;
}

/*
 * Add a PROTO_CATALOG_ITEM entry. Returns assigned dwCatalogEntryId,
 * or 0 if the static catalog table is full.
 */
WASM_EXPORT uint32_t ws2_cat_add_item(
    uint32_t chain_len,
    uint32_t address_family,
    uint32_t socket_type,
    uint32_t protocol,
    uint32_t protocol_max_off,
    uint32_t provider_flags,
    uint32_t service_flags1,
    uint32_t network_byte_order
) {
    uint32_t i;
    for (i = 0u; i < WS2_MAX_CATALOG; i++) {
        if (!g_catalog[i].in_use) {
            uint32_t id = g_next_catalog_id++;
            g_catalog[i].in_use = 1u;
            g_catalog[i].catalog_entry_id = id;
            g_catalog[i].chain_len = chain_len;
            g_catalog[i].address_family = address_family;
            g_catalog[i].socket_type = socket_type;
            g_catalog[i].protocol = protocol;
            g_catalog[i].protocol_max_off = protocol_max_off;
            g_catalog[i].provider_flags = provider_flags;
            g_catalog[i].service_flags1 = service_flags1;
            g_catalog[i].network_byte_order = network_byte_order;
            g_catalog_count++;
            return id;
        }
    }
    g_last_error = WSASYSCALLFAILURE;
    return 0u;
}

/*
 * DCATALOG::GetCountedCatalogItemFromAttributes matching algorithm
 * from dcatalog.cpp.
 * Skips layered protocols (ChainLen == LAYERED_PROTOCOL == 0).
 * Matches type -> family -> protocol range (or protocol == 0 with
 * PFL_MATCHES_PROTOCOL_ZERO).
 *
 * Returns matched dwCatalogEntryId (> 0) and sets g_last_error = ERROR_SUCCESS,
 * or returns 0 and sets g_last_error to WSAEINVAL / WSAESOCKTNOSUPPORT /
 * WSAEAFNOSUPPORT / WSAEPROTONOSUPPORT.
 */
WASM_EXPORT uint32_t ws2_cat_match_attributes(
    uint32_t af,
    uint32_t type,
    uint32_t protocol,
    uint32_t start_after_id
) {
    uint32_t match_strength = MATCHED_NONE;
    uint32_t matched_id = 0u;
    uint32_t started = (start_after_id == 0u) ? 1u : 0u;
    uint32_t i;

    g_stat_cat_lookup++;

    if (af == AF_UNSPEC && protocol == 0u) {
        g_last_error = WSAEINVAL;
        return 0u;
    }

    for (i = 0u; i < WS2_MAX_CATALOG && match_strength < MATCHED_TYPE_FAMILY_PROTOCOL; i++) {
        WS2_CATALOG_ENTRY *e = &g_catalog[i];
        if (!e->in_use) {
            continue;
        }
        if (!started) {
            if (e->catalog_entry_id == start_after_id) {
                started = 1u;
            }
            continue;
        }
        if (e->chain_len == LAYERED_PROTOCOL) {
            continue;
        }

        if (e->socket_type == type || type == 0u) {
            if (match_strength < MATCHED_TYPE) {
                match_strength = MATCHED_TYPE;
            }
            if (e->address_family == af || af == AF_UNSPEC) {
                if (match_strength < MATCHED_TYPE_FAMILY) {
                    match_strength = MATCHED_TYPE_FAMILY;
                }
                {
                    uint32_t range_lo = e->protocol;
                    uint32_t range_hi = range_lo + e->protocol_max_off;
                    uint32_t proto_ok = (protocol >= range_lo && protocol <= range_hi) ||
                                        (protocol == 0u &&
                                         ((e->provider_flags & PFL_MATCHES_PROTOCOL_ZERO) ==
                                          PFL_MATCHES_PROTOCOL_ZERO));
                    if (proto_ok) {
                        match_strength = MATCHED_TYPE_FAMILY_PROTOCOL;
                        matched_id = e->catalog_entry_id;
                    }
                }
            }
        }
    }

    switch (match_strength) {
        case MATCHED_NONE:
            g_last_error = WSAESOCKTNOSUPPORT;
            return 0u;
        case MATCHED_TYPE:
            g_last_error = WSAEAFNOSUPPORT;
            return 0u;
        case MATCHED_TYPE_FAMILY:
            g_last_error = WSAEPROTONOSUPPORT;
            return 0u;
        case MATCHED_TYPE_FAMILY_PROTOCOL:
            g_stat_cat_hits++;
            g_last_error = ERROR_SUCCESS;
            return matched_id;
        default:
            g_last_error = WSASYSCALLFAILURE;
            return 0u;
    }
}

/*
 * Query a field of a catalog entry by dwCatalogEntryId.
 * field: 0=chain_len, 1=af, 2=type, 3=protocol, 4=max_off,
 *        5=provider_flags, 6=service_flags1, 7=network_byte_order.
 */
WASM_EXPORT uint32_t ws2_cat_get_field(uint32_t entry_id, uint32_t field) {
    uint32_t i;
    for (i = 0u; i < WS2_MAX_CATALOG; i++) {
        if (g_catalog[i].in_use && g_catalog[i].catalog_entry_id == entry_id) {
            switch (field) {
                case 0u: return g_catalog[i].chain_len;
                case 1u: return g_catalog[i].address_family;
                case 2u: return g_catalog[i].socket_type;
                case 3u: return g_catalog[i].protocol;
                case 4u: return g_catalog[i].protocol_max_off;
                case 5u: return g_catalog[i].provider_flags;
                case 6u: return g_catalog[i].service_flags1;
                case 7u: return g_catalog[i].network_byte_order;
                default: return 0u;
            }
        }
    }
    return 0u;
}

/* ---- WSA error code classification ---- */

/*
 * Classify a WinSock2 error code (WSABASEERR range):
 *   0 = ERROR_SUCCESS
 *   1 = argument / validation error
 *   2 = address / family / protocol / socket-type error
 *   3 = connection / socket state error
 *   4 = resource / transient / non-blocking error
 *   5 = DNS / RnR resolution error
 *   6 = subsystem init / version / syscall error
 *   9 = unknown
 */
WASM_EXPORT uint32_t ws2_classify_error(uint32_t err) {
    g_stat_err_classify++;

    switch (err) {
        case ERROR_SUCCESS:
            return 0u;
        case WSAEBADF:
        case WSAEACCES:
        case WSAEFAULT:
        case WSAEINVAL:
        case WSAENOTSOCK:
        case WSAEDESTADDRREQ:
        case WSAEMSGSIZE:
        case WSAENOPROTOOPT:
        case WSAEOPNOTSUPP:
            return 1u;
        case WSAEPROTOTYPE:
        case WSAEPROTONOSUPPORT:
        case WSAESOCKTNOSUPPORT:
        case WSAEPFNOSUPPORT:
        case WSAEAFNOSUPPORT:
        case WSAEADDRINUSE:
        case WSAEADDRNOTAVAIL:
            return 2u;
        case WSAENETDOWN:
        case WSAENETUNREACH:
        case WSAENETRESET:
        case WSAECONNABORTED:
        case WSAECONNRESET:
        case WSAEISCONN:
        case WSAENOTCONN:
        case WSAESHUTDOWN:
        case WSAETIMEDOUT:
        case WSAECONNREFUSED:
        case WSAEHOSTDOWN:
        case WSAEHOSTUNREACH:
            return 3u;
        case WSAEINTR:
        case WSAEMFILE:
        case WSAEWOULDBLOCK:
        case WSAEINPROGRESS:
        case WSAEALREADY:
        case WSAENOBUFS:
            return 4u;
        case WSAHOST_NOT_FOUND:
        case WSATRY_AGAIN:
        case WSANO_RECOVERY:
        case WSANO_DATA:
            return 5u;
        case WSASYSNOTREADY:
        case WSAVERNOTSUPPORTED:
        case WSANOTINITIALISED:
        case WSASYSCALLFAILURE:
            return 6u;
        default:
            return 9u;
    }
}

/* ---- Stats ---- */

WASM_EXPORT uint32_t ws2_get_stat(uint32_t which) {
    switch (which) {
        case 0u: return g_stat_addr_conv;
        case 1u: return g_stat_dns_parse;
        case 2u: return g_stat_cat_lookup;
        case 3u: return g_stat_cat_hits;
        case 4u: return g_stat_err_classify;
        default: return 0u;
    }
}

WASM_EXPORT void ws2_reset_stats(void) {
    g_stat_addr_conv = 0u;
    g_stat_dns_parse = 0u;
    g_stat_cat_lookup = 0u;
    g_stat_cat_hits = 0u;
    g_stat_err_classify = 0u;
}
