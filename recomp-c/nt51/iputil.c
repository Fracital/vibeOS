/*
 * NT 5.1 IP kernel utility helpers ported to standalone freestanding C/WASM.
 *
 * Source references from Windows XP SP1 (NT 5.1):
 *   net/rras/ip/utility/ipkern/ipkern.c
 *   net/rras/ip/utility/ipkern/ipkern.h
 *   net/rras/ip/utility/ipkern/ipkern.rc
 *   net/rras/ip/utility/ipkern/inc.h
 *   net/rras/ip/utility/ipkern/strdefs.h
 *   net/rras/ip/utility/ipkern/addr.c
 *   net/rras/ip/utility/ipkern/arp.c
 *   net/rras/ip/utility/ipkern/if.c
 *   net/rras/ip/utility/ipkern/route.c
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* strdefs.h token IDs */
#define TOKEN_ROUTE          1001U
#define TOKEN_ADDRESS        1002U
#define TOKEN_INTERFACE      1003U
#define TOKEN_ARP            1004U
#define TOKEN_IFINFO         1005U

#define TOKEN_ADD            2001U
#define TOKEN_DELETE         2002U
#define TOKEN_PRINT          2003U
#define TOKEN_MATCH          2004U
#define TOKEN_FLUSH          2005U
#define TOKEN_ENABLE         2006U

#define TOKEN_MASK           3001U
#define TOKEN_METRIC         3002U
#define TOKEN_SRC            3003U

#define TOKEN_STATS          4001U
#define TOKEN_INFO           4002U
#define TOKEN_NAME           4003U
#define TOKEN_GUID           4004U

/* strdefs.h error message IDs */
#define EMSG_NO_ENTRIES1         20001U
#define EMSG_NO_ENTRIES2         20002U
#define EMSG_RETRIEVAL_ERROR1    20003U
#define EMSG_RETRIEVAL_ERROR2    20004U
#define EMSG_UNIQUE_ROUTE_ABSENT 20005U
#define EMSG_SET_ERROR1          20006U
#define EMSG_SET_ERROR2          20007U
#define EMSG_RT_BAD_DEST         20008U
#define EMSG_RT_BAD_NHOP         20009U
#define EMSG_RT_BAD_MASK         20010U
#define EMSG_RT_ZERO_IF_METRIC   20011U
#define EMSG_RT_BAD_IF_NHOP      20012U
#define EMSG_ARP_NO_SUCH_IF      20013U
#define EMSG_UNABLE_TO_FLUSH_ARP 20014U
#define EMSG_ROUTE_ENABLE        20015U
#define EMSG_NO_SUCH_IF          20016U

/* strdefs.h descriptive string IDs */
#define STR_RTTABLE              30001U
#define STR_ADDRTABLE            30002U
#define STR_RTENTRY              30003U
#define STR_ARPTABLE             30004U
#define STR_IFTABLE              30005U
#define STR_OTHER                30006U
#define STR_INVALID              30007U
#define STR_DYNAMIC              30008U
#define STR_STATIC               30009U
#define STR_ETHERNET             30011U
#define STR_TOKENRING            30012U
#define STR_FDDI                 30013U
#define STR_PPP                  30014U
#define STR_LOOPBACK             30015U
#define STR_SLIP                 30016U
#define STR_UP                   30017U
#define STR_DOWN                 30018U
#define STR_TESTING              30019U
#define STR_NON_OPERATIONAL      30020U
#define STR_UNREACHABLE          30021U
#define STR_DISCONNECTED         30022U
#define STR_CONNECTING           30023U
#define STR_CONNECTED            30024U
#define STR_OPERATIONAL          30025U

/* Win32 / MIB constants referenced by ipkern */
#define IPKERN_NO_ERROR                  0U
#define IPKERN_ERROR_INVALID_PARAMETER   87U
#define IPKERN_INADDR_NONE               0xFFFFFFFFU
#define IPKERN_MAXLEN_PHYSADDR           8U
#define IPKERN_MAX_TOKEN_LENGTH          64U

#define IPKERN_MIB_IPNET_TYPE_OTHER      1U
#define IPKERN_MIB_IPNET_TYPE_INVALID    2U
#define IPKERN_MIB_IPNET_TYPE_DYNAMIC    3U
#define IPKERN_MIB_IPNET_TYPE_STATIC     4U

#define IPKERN_MIB_IPROUTE_TYPE_OTHER    1U
#define IPKERN_MIB_IPROUTE_TYPE_INVALID  2U
#define IPKERN_MIB_IPROUTE_TYPE_DIRECT   3U
#define IPKERN_MIB_IPROUTE_TYPE_INDIRECT 4U

#define IPKERN_MIB_IPPROTO_LOCAL         2U

#define IPKERN_IF_TYPE_OTHER             1U
#define IPKERN_IF_TYPE_ETHERNET_CSMACD   6U
#define IPKERN_IF_TYPE_ISO88025_TOKENRING 9U
#define IPKERN_IF_TYPE_FDDI              15U
#define IPKERN_IF_TYPE_PPP               23U
#define IPKERN_IF_TYPE_SOFTWARE_LOOPBACK 24U
#define IPKERN_IF_TYPE_SLIP              28U

#define IPKERN_IF_ADMIN_STATUS_UP        1U
#define IPKERN_IF_ADMIN_STATUS_DOWN      2U
#define IPKERN_IF_ADMIN_STATUS_TESTING   3U

#define IPKERN_IF_OPER_STATUS_NON_OPERATIONAL 0U
#define IPKERN_IF_OPER_STATUS_UNREACHABLE     1U
#define IPKERN_IF_OPER_STATUS_DISCONNECTED    2U
#define IPKERN_IF_OPER_STATUS_CONNECTING      3U
#define IPKERN_IF_OPER_STATUS_CONNECTED       4U
#define IPKERN_IF_OPER_STATUS_OPERATIONAL     5U

/* Static table capacities */
#define MAX_ADDR_ENTRIES  16U
#define MAX_ROUTE_ENTRIES 32U
#define MAX_ARP_ENTRIES   32U

typedef struct {
    uint32_t dwAddr;
    uint32_t dwMask;
    uint32_t dwBCastAddr;
    uint32_t dwIndex;
    uint32_t dwReasmSize;
} IPKERN_ADDR_ROW;

typedef struct {
    uint32_t dwForwardDest;
    uint32_t dwForwardMask;
    uint32_t dwForwardNextHop;
    uint32_t dwForwardIfIndex;
    uint32_t dwForwardMetric1;
    uint32_t dwForwardProto;
    uint32_t dwForwardType;
} IPKERN_ROUTE_ROW;

typedef struct {
    uint32_t dwIndex;
    uint32_t dwAddr;
    uint32_t dwPhysAddrLen;
    uint32_t dwType;
    uint8_t  bPhysAddr[IPKERN_MAXLEN_PHYSADDR];
} IPKERN_ARP_ROW;

typedef struct {
    uint32_t dwTokenId;
    const char *pszText;
} IPKERN_STR_ENTRY;

/* Static state tables (no heap, no large stack buffers) */
static IPKERN_ADDR_ROW  g_addr_table[MAX_ADDR_ENTRIES];
static uint32_t         g_addr_count = 0U;

static IPKERN_ROUTE_ROW g_route_table[MAX_ROUTE_ENTRIES];
static uint32_t         g_route_count = 0U;

static IPKERN_ARP_ROW   g_arp_table[MAX_ARP_ENTRIES];
static uint32_t         g_arp_count = 0U;

/* Shared scratch buffer for host/JS interop */
static uint8_t g_scratch[256];

/*
 * ipkern.rc string table entries used by MatchToken and type formatters.
 */
static const IPKERN_STR_ENTRY g_token_strings[] = {
    { TOKEN_ROUTE,     "ROUTE" },
    { TOKEN_ADDRESS,   "ADDRESS" },
    { TOKEN_INTERFACE, "IF" },
    { TOKEN_ARP,       "ARP" },
    { TOKEN_IFINFO,    "IFINFO" },
    { TOKEN_ADD,       "ADD" },
    { TOKEN_DELETE,    "DELETE" },
    { TOKEN_PRINT,     "PRINT" },
    { TOKEN_MATCH,     "MATCH" },
    { TOKEN_FLUSH,     "FLUSH" },
    { TOKEN_ENABLE,    "ENABLE" },
    { TOKEN_MASK,      "MASK" },
    { TOKEN_METRIC,    "METRIC" },
    { TOKEN_SRC,       "SRC" },
    { TOKEN_STATS,     "STATS" },
    { TOKEN_INFO,      "INFO" },
    { TOKEN_NAME,      "NAME" },
    { TOKEN_GUID,      "GUID" },
};

static const IPKERN_STR_ENTRY g_desc_strings[] = {
    { STR_RTTABLE,         "Route Table" },
    { STR_ADDRTABLE,       "Address Table" },
    { STR_RTENTRY,         "Route Entry" },
    { STR_ARPTABLE,        "ARP Table" },
    { STR_IFTABLE,         "Interface Table" },
    { STR_OTHER,           "Other" },
    { STR_INVALID,         "Invalid" },
    { STR_DYNAMIC,         "Dynamic" },
    { STR_STATIC,          "Static" },
    { STR_ETHERNET,        "Ethernet" },
    { STR_TOKENRING,       "Token Ring" },
    { STR_FDDI,            "FDDI" },
    { STR_PPP,             "PPP" },
    { STR_LOOPBACK,        "Loop Back" },
    { STR_SLIP,            "SLIP" },
    { STR_UP,              "Up" },
    { STR_DOWN,            "Down" },
    { STR_TESTING,         "Testing" },
    { STR_NON_OPERATIONAL, "Non Operational" },
    { STR_UNREACHABLE,     "Unreachable" },
    { STR_DISCONNECTED,    "Disconnected" },
    { STR_CONNECTING,      "Connecting" },
    { STR_CONNECTED,       "Connected" },
    { STR_OPERATIONAL,     "Operational" },
};

/*
 * Static byte helpers to avoid emitting libc memcpy/memset imports.
 */
static void ipk_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = 0U;
    }
}

static uint32_t ipk_ascii_upper(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return ch - 32U;
    }
    return ch;
}

static uint32_t ipk_str_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t ipk_hex_digit(uint32_t nibble) {
    nibble &= 0xFU;
    if (nibble < 10U) {
        return (uint32_t)'0' + nibble;
    }
    return (uint32_t)'a' + (nibble - 10U);
}

static uint32_t ipk_hex_digit_upper(uint32_t nibble) {
    nibble &= 0xFU;
    if (nibble < 10U) {
        return (uint32_t)'0' + nibble;
    }
    return (uint32_t)'A' + (nibble - 10U);
}

static uint32_t ipk_parse_hex_nibble(uint32_t ch, uint32_t *ok) {
    if (ch >= (uint32_t)'0' && ch <= (uint32_t)'9') {
        return ch - (uint32_t)'0';
    }
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'f') {
        return ch - (uint32_t)'a' + 10U;
    }
    if (ch >= (uint32_t)'A' && ch <= (uint32_t)'F') {
        return ch - (uint32_t)'A' + 10U;
    }
    *ok = 0U;
    return 0U;
}

/*
 * Return pointer to static scratch buffer for JS callers without an allocator.
 */
WASM_EXPORT uint8_t *ipkern_get_scratch(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t ipkern_get_scratch_size(void) {
    return (uint32_t)sizeof(g_scratch);
}

/*
 * RtlUlongByteSwap equivalent used by route.c mask validation.
 */
WASM_EXPORT uint32_t ipkern_byte_swap32(uint32_t val) {
    return ((val & 0x000000FFU) << 24) |
           ((val & 0x0000FF00U) << 8)  |
           ((val & 0x00FF0000U) >> 8)  |
           ((val & 0xFF000000U) >> 24);
}

/*
 * Write decimal representation of a single byte (0..255) without division
 * or libc, mirroring the NToUWCharStrings algorithm in ipkern.c.
 */
static uint32_t ipk_write_octet_ascii(uint8_t value, uint8_t *out) {
    uint32_t v = (uint32_t)value;
    uint32_t hundreds = 0U;
    uint32_t tens = 0U;

    if (v >= 200U) {
        hundreds = 2U;
        v -= 200U;
    } else if (v >= 100U) {
        hundreds = 1U;
        v -= 100U;
    }

    while (v >= 10U) {
        tens++;
        v -= 10U;
    }

    if (hundreds > 0U) {
        out[0] = (uint8_t)((uint32_t)'0' + hundreds);
        out[1] = (uint8_t)((uint32_t)'0' + tens);
        out[2] = (uint8_t)((uint32_t)'0' + v);
        return 3U;
    }
    if (tens > 0U) {
        out[0] = (uint8_t)((uint32_t)'0' + tens);
        out[1] = (uint8_t)((uint32_t)'0' + v);
        return 2U;
    }
    out[0] = (uint8_t)((uint32_t)'0' + v);
    return 1U;
}

/*
 * ASCII equivalent of NetworkToUnicode (ipkern.c).
 * Formats dwAddress (network byte order, little-endian memory bytes b0..b3)
 * as "a.b.c.d\0". Returns string length excluding NUL, or 0 if out_cap < 16.
 */
WASM_EXPORT uint32_t ipkern_net_to_ascii(uint32_t dwAddress, uint8_t *out, uint32_t out_cap) {
    uint32_t pos = 0U;
    uint32_t i;

    if (out == 0 || out_cap < 16U) {
        return 0U;
    }

    for (i = 0U; i < 4U; i++) {
        uint8_t octet = (uint8_t)((dwAddress >> (i * 8U)) & 0xFFU);
        if (i > 0U) {
            out[pos++] = (uint8_t)'.';
        }
        pos += ipk_write_octet_ascii(octet, out + pos);
    }
    out[pos] = 0U;
    return pos;
}

/*
 * UTF-16LE NetworkToUnicode (ipkern.c).
 * Writes "a.b.c.d\0" into out (capacity in uint16_t code units, >= 16).
 */
WASM_EXPORT uint32_t ipkern_net_to_utf16(uint32_t dwAddress, uint16_t *out, uint32_t out_chars) {
    uint8_t tmp[16];
    uint32_t len;
    uint32_t i;

    if (out == 0 || out_chars < 16U) {
        return 0U;
    }

    len = ipkern_net_to_ascii(dwAddress, tmp, (uint32_t)sizeof(tmp));
    for (i = 0U; i <= len; i++) {
        out[i] = (uint16_t)tmp[i];
    }
    return len;
}

/*
 * Freestanding inet_addr equivalent used by UnicodeToNetwork (ipkern.c).
 * Parses strict dotted-quad IPv4 "a.b.c.d" into network byte order uint32_t.
 * Returns IPKERN_INADDR_NONE (0xFFFFFFFF) on malformed input.
 */
WASM_EXPORT uint32_t ipkern_ascii_to_net(const uint8_t *s, uint32_t len) {
    uint32_t result = 0U;
    uint32_t pos = 0U;
    uint32_t part;

    if (s == 0 || len == 0U || len > 15U) {
        return IPKERN_INADDR_NONE;
    }

    for (part = 0U; part < 4U; part++) {
        uint32_t val = 0U;
        uint32_t digits = 0U;

        while (pos < len) {
            uint8_t ch = s[pos];
            if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
                val = (val * 10U) + (uint32_t)(ch - (uint8_t)'0');
                if (val > 255U) {
                    return IPKERN_INADDR_NONE;
                }
                digits++;
                pos++;
            } else {
                break;
            }
        }

        if (digits == 0U) {
            return IPKERN_INADDR_NONE;
        }

        result |= (val << (part * 8U));

        if (part < 3U) {
            if (pos >= len || s[pos] != (uint8_t)'.') {
                return IPKERN_INADDR_NONE;
            }
            pos++;
        }
    }

    if (pos != len) {
        return IPKERN_INADDR_NONE;
    }

    return result;
}

/*
 * PhysAddrToUnicode macro equivalent (ipkern.h).
 * Clamps addr_len to MAXLEN_PHYSADDR (8) and writes uppercase "XX-XX-...\0".
 * Returns length excluding NUL, or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t ipkern_phys_addr_to_ascii(const uint8_t *addr, uint32_t addr_len,
                                   uint8_t *out, uint32_t out_cap) {
    uint32_t n;
    uint32_t i;
    uint32_t pos = 0U;

    if (out == 0 || out_cap == 0U) {
        return 0U;
    }
    if (addr == 0 || addr_len == 0U) {
        out[0] = 0U;
        return 0U;
    }

    n = (addr_len <= IPKERN_MAXLEN_PHYSADDR) ? addr_len : IPKERN_MAXLEN_PHYSADDR;
    if (out_cap < (n * 3U)) {
        out[0] = 0U;
        return 0U;
    }

    for (i = 0U; i < n; i++) {
        uint8_t b = addr[i];
        out[pos++] = (uint8_t)ipk_hex_digit_upper((uint32_t)(b >> 4));
        out[pos++] = (uint8_t)ipk_hex_digit_upper((uint32_t)(b & 0x0FU));
        if (i + 1U < n) {
            out[pos++] = (uint8_t)'-';
        }
    }
    out[pos] = 0U;
    return pos;
}

/*
 * MatchToken equivalent (ipkern.c) against ipkern.rc string table.
 * Returns 1 on case-insensitive match, 0 otherwise.
 */
WASM_EXPORT uint32_t ipkern_match_token(const uint8_t *token, uint32_t len, uint32_t token_id) {
    uint32_t i;
    uint32_t count = (uint32_t)(sizeof(g_token_strings) / sizeof(g_token_strings[0]));

    if (token == 0 || len == 0U || len >= IPKERN_MAX_TOKEN_LENGTH) {
        return 0U;
    }

    for (i = 0U; i < count; i++) {
        if (g_token_strings[i].dwTokenId == token_id) {
            const char *expected = g_token_strings[i].pszText;
            uint32_t expected_len = ipk_str_len(expected);
            uint32_t j;

            if (expected_len != len) {
                return 0U;
            }
            for (j = 0U; j < len; j++) {
                if (ipk_ascii_upper((uint32_t)token[j]) !=
                    ipk_ascii_upper((uint32_t)(uint8_t)expected[j])) {
                    return 0U;
                }
            }
            return 1U;
        }
    }
    return 0U;
}

static uint32_t ipk_parse_cmd_list(const uint8_t *token, uint32_t len,
                                   const uint32_t *ids, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        if (ipkern_match_token(token, len, ids[i])) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

/*
 * Command table parsers mirroring g_rgMainCmdTable (ipkern.c),
 * g_rgRouteCmdTable (route.c), g_rgArpCmdTable (arp.c),
 * and g_rgIfCmdTable (if.c).
 */
WASM_EXPORT uint32_t ipkern_parse_main_cmd(const uint8_t *token, uint32_t len) {
    static const uint32_t ids[4] = {
        TOKEN_ROUTE, TOKEN_ADDRESS, TOKEN_INTERFACE, TOKEN_ARP
    };
    return ipk_parse_cmd_list(token, len, ids, 4U);
}

WASM_EXPORT uint32_t ipkern_parse_route_cmd(const uint8_t *token, uint32_t len) {
    static const uint32_t ids[5] = {
        TOKEN_ADD, TOKEN_DELETE, TOKEN_PRINT, TOKEN_MATCH, TOKEN_ENABLE
    };
    return ipk_parse_cmd_list(token, len, ids, 5U);
}

WASM_EXPORT uint32_t ipkern_parse_arp_cmd(const uint8_t *token, uint32_t len) {
    static const uint32_t ids[2] = {
        TOKEN_PRINT, TOKEN_FLUSH
    };
    return ipk_parse_cmd_list(token, len, ids, 2U);
}

WASM_EXPORT uint32_t ipkern_parse_if_cmd(const uint8_t *token, uint32_t len) {
    static const uint32_t ids[4] = {
        TOKEN_STATS, TOKEN_INFO, TOKEN_NAME, TOKEN_GUID
    };
    return ipk_parse_cmd_list(token, len, ids, 4U);
}

/*
 * ConvertGuidToString (if.c): formats a 16-byte little-endian GUID as
 * "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}\0" (38 chars + NUL).
 * Returns 38 on success, 0 if buffer is too small.
 */
static void ipk_write_hex_be(uint32_t val, uint32_t digits, uint8_t *out) {
    uint32_t i;
    for (i = 0U; i < digits; i++) {
        uint32_t shift = (digits - 1U - i) * 4U;
        out[i] = (uint8_t)ipk_hex_digit((val >> shift) & 0xFU);
    }
}

WASM_EXPORT uint32_t ipkern_guid_to_ascii(const uint8_t *guid16, uint8_t *out, uint32_t out_cap) {
    uint32_t data1;
    uint32_t data2;
    uint32_t data3;
    uint32_t i;
    uint32_t pos = 0U;

    if (guid16 == 0 || out == 0 || out_cap < 39U) {
        return 0U;
    }

    data1 = ((uint32_t)guid16[0]) |
            ((uint32_t)guid16[1] << 8) |
            ((uint32_t)guid16[2] << 16) |
            ((uint32_t)guid16[3] << 24);
    data2 = ((uint32_t)guid16[4]) | ((uint32_t)guid16[5] << 8);
    data3 = ((uint32_t)guid16[6]) | ((uint32_t)guid16[7] << 8);

    out[pos++] = (uint8_t)'{';
    ipk_write_hex_be(data1, 8U, out + pos);
    pos += 8U;
    out[pos++] = (uint8_t)'-';
    ipk_write_hex_be(data2, 4U, out + pos);
    pos += 4U;
    out[pos++] = (uint8_t)'-';
    ipk_write_hex_be(data3, 4U, out + pos);
    pos += 4U;
    out[pos++] = (uint8_t)'-';
    for (i = 0U; i < 2U; i++) {
        ipk_write_hex_be((uint32_t)guid16[8U + i], 2U, out + pos);
        pos += 2U;
    }
    out[pos++] = (uint8_t)'-';
    for (i = 2U; i < 8U; i++) {
        ipk_write_hex_be((uint32_t)guid16[8U + i], 2U, out + pos);
        pos += 2U;
    }
    out[pos++] = (uint8_t)'}';
    out[pos] = 0U;
    return pos;
}

static uint32_t ipk_read_hex_be(const uint8_t *src, uint32_t digits, uint32_t *ok) {
    uint32_t val = 0U;
    uint32_t i;
    for (i = 0U; i < digits; i++) {
        val = (val << 4) | ipk_parse_hex_nibble((uint32_t)src[i], ok);
    }
    return val;
}

/*
 * ConvertStringToGuid + ScanHexFormat (if.c).
 * Parses "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}" into 16-byte GUID.
 * Returns IPKERN_NO_ERROR (0) or IPKERN_ERROR_INVALID_PARAMETER (87).
 */
WASM_EXPORT uint32_t ipkern_ascii_to_guid(const uint8_t *str, uint32_t len, uint8_t *guid16_out) {
    uint32_t ok = 1U;
    uint32_t data1;
    uint32_t data2;
    uint32_t data3;
    uint32_t i;

    if (str == 0 || guid16_out == 0 || len != 38U) {
        return IPKERN_ERROR_INVALID_PARAMETER;
    }
    if (str[0] != (uint8_t)'{' ||
        str[9] != (uint8_t)'-' ||
        str[14] != (uint8_t)'-' ||
        str[19] != (uint8_t)'-' ||
        str[24] != (uint8_t)'-' ||
        str[37] != (uint8_t)'}') {
        return IPKERN_ERROR_INVALID_PARAMETER;
    }

    data1 = ipk_read_hex_be(str + 1U, 8U, &ok);
    data2 = ipk_read_hex_be(str + 10U, 4U, &ok);
    data3 = ipk_read_hex_be(str + 15U, 4U, &ok);

    guid16_out[0] = (uint8_t)(data1 & 0xFFU);
    guid16_out[1] = (uint8_t)((data1 >> 8) & 0xFFU);
    guid16_out[2] = (uint8_t)((data1 >> 16) & 0xFFU);
    guid16_out[3] = (uint8_t)((data1 >> 24) & 0xFFU);
    guid16_out[4] = (uint8_t)(data2 & 0xFFU);
    guid16_out[5] = (uint8_t)((data2 >> 8) & 0xFFU);
    guid16_out[6] = (uint8_t)(data3 & 0xFFU);
    guid16_out[7] = (uint8_t)((data3 >> 8) & 0xFFU);

    for (i = 0U; i < 2U; i++) {
        guid16_out[8U + i] = (uint8_t)ipk_read_hex_be(str + 20U + (i * 2U), 2U, &ok);
    }
    for (i = 0U; i < 6U; i++) {
        guid16_out[10U + i] = (uint8_t)ipk_read_hex_be(str + 25U + (i * 2U), 2U, &ok);
    }

    if (!ok) {
        ipk_zero_bytes(guid16_out, 16U);
        return IPKERN_ERROR_INVALID_PARAMETER;
    }
    return IPKERN_NO_ERROR;
}

WASM_EXPORT uint32_t ipkern_guid_is_null(const uint8_t *guid16) {
    uint32_t i;
    if (guid16 == 0) {
        return 1U;
    }
    for (i = 0U; i < 16U; i++) {
        if (guid16[i] != 0U) {
            return 0U;
        }
    }
    return 1U;
}

/*
 * Contiguous subnet mask check from AddRoute (route.c).
 * Matches masks of 0..32 leading 1-bits in network byte order.
 */
WASM_EXPORT uint32_t ipkern_is_valid_mask(uint32_t dwMask) {
    uint32_t dwTestMask = 0U;
    uint32_t i;

    if (dwMask == 0U) {
        return 1U;
    }

    for (i = 0U; i < 32U; i++) {
        dwTestMask = 0x80000000U | (dwTestMask >> 1);
        if (dwMask == ipkern_byte_swap32(dwTestMask)) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Convert valid contiguous network-order mask to CIDR prefix length (0..32).
 * Returns 0xFFFFFFFF if mask is non-contiguous.
 */
WASM_EXPORT uint32_t ipkern_mask_to_prefix(uint32_t dwMask) {
    uint32_t dwTestMask = 0U;
    uint32_t i;

    if (dwMask == 0U) {
        return 0U;
    }

    for (i = 1U; i <= 32U; i++) {
        dwTestMask = 0x80000000U | (dwTestMask >> 1);
        if (dwMask == ipkern_byte_swap32(dwTestMask)) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

/*
 * Convert CIDR prefix length (0..32) to network-order subnet mask.
 * Returns 0 for prefix_len == 0 or prefix_len > 32.
 */
WASM_EXPORT uint32_t ipkern_prefix_to_mask(uint32_t prefix_len) {
    uint32_t host_mask;
    if (prefix_len == 0U || prefix_len > 32U) {
        return 0U;
    }
    host_mask = (prefix_len == 32U) ? 0xFFFFFFFFU : (0xFFFFFFFFU << (32U - prefix_len));
    return ipkern_byte_swap32(host_mask);
}

/*
 * Route parameter validation from AddRoute (route.c).
 * Returns IPKERN_NO_ERROR (0) or EMSG_RT_* error code.
 */
WASM_EXPORT uint32_t ipkern_validate_route_add(uint32_t dwDest, uint32_t dwMask, uint32_t dwNHop,
                                   uint32_t dwIfIndex, uint32_t dwMetric,
                                   uint32_t has_if_metric) {
    if (dwDest == IPKERN_INADDR_NONE) {
        return EMSG_RT_BAD_DEST;
    }
    if (dwNHop == IPKERN_INADDR_NONE) {
        return EMSG_RT_BAD_NHOP;
    }
    if (!ipkern_is_valid_mask(dwMask)) {
        return EMSG_RT_BAD_MASK;
    }
    if ((dwDest & dwMask) != dwDest) {
        return EMSG_RT_BAD_DEST;
    }
    if (has_if_metric != 0U && (dwIfIndex == 0U || dwMetric == 0U)) {
        return EMSG_RT_ZERO_IF_METRIC;
    }
    return IPKERN_NO_ERROR;
}

/*
 * Direct vs indirect classification from AddRoute (route.c).
 */
WASM_EXPORT uint32_t ipkern_route_type_for_add(uint32_t dwDest, uint32_t dwNHop, uint32_t dwIfAddr) {
    if (dwDest == dwIfAddr || dwDest == dwNHop) {
        return IPKERN_MIB_IPROUTE_TYPE_DIRECT;
    }
    return IPKERN_MIB_IPROUTE_TYPE_INDIRECT;
}

/*
 * Host-order IPv4 comparison: returns 0xFFFFFFFF (-1), 0, or 1.
 */
WASM_EXPORT uint32_t ipkern_compare_addr(uint32_t a, uint32_t b) {
    uint32_t ha = ipkern_byte_swap32(a);
    uint32_t hb = ipkern_byte_swap32(b);
    if (ha < hb) {
        return 0xFFFFFFFFU;
    }
    if (ha > hb) {
        return 1U;
    }
    return 0U;
}

/*
 * IPv4 address class letter ('A'..'E') from first octet in network order.
 */
WASM_EXPORT uint32_t ipkern_addr_class(uint32_t dwAddr) {
    uint32_t first = dwAddr & 0xFFU;
    if (first < 128U) {
        return (uint32_t)'A';
    }
    if (first < 192U) {
        return (uint32_t)'B';
    }
    if (first < 224U) {
        return (uint32_t)'C';
    }
    if (first < 240U) {
        return (uint32_t)'D';
    }
    return (uint32_t)'E';
}

WASM_EXPORT uint32_t ipkern_same_subnet(uint32_t addr1, uint32_t addr2, uint32_t mask) {
    return ((addr1 & mask) == (addr2 & mask)) ? 1U : 0U;
}

/*
 * Reset all static diagnostic tables.
 */
WASM_EXPORT void ipkern_reset_tables(void) {
    g_addr_count = 0U;
    g_route_count = 0U;
    g_arp_count = 0U;
    ipk_zero_bytes((uint8_t *)g_addr_table, (uint32_t)sizeof(g_addr_table));
    ipk_zero_bytes((uint8_t *)g_route_table, (uint32_t)sizeof(g_route_table));
    ipk_zero_bytes((uint8_t *)g_arp_table, (uint32_t)sizeof(g_arp_table));
}

/*
 * Address table helpers (addr.c).
 */
WASM_EXPORT uint32_t ipkern_addr_add(uint32_t dwAddr, uint32_t dwMask, uint32_t dwBCastAddr,
                         uint32_t dwIndex, uint32_t dwReasmSize) {
    IPKERN_ADDR_ROW *row;
    if (g_addr_count >= MAX_ADDR_ENTRIES) {
        return 0U;
    }
    row = &g_addr_table[g_addr_count++];
    row->dwAddr = dwAddr;
    row->dwMask = dwMask;
    row->dwBCastAddr = dwBCastAddr;
    row->dwIndex = dwIndex;
    row->dwReasmSize = dwReasmSize;
    return g_addr_count;
}

WASM_EXPORT uint32_t ipkern_addr_count(void) {
    return g_addr_count;
}

/*
 * Interface existence check used by FlushArp (arp.c).
 */
WASM_EXPORT uint32_t ipkern_addr_exists_if(uint32_t dwIfIndex) {
    uint32_t i;
    for (i = 0U; i < g_addr_count; i++) {
        if (g_addr_table[i].dwIndex == dwIfIndex) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Interface/next-hop lookup loop from AddRoute (route.c).
 * Pass dwIfIndex == 0xFFFFFFFF to auto-select an interface on the same subnet.
 * Returns matched interface index (> 0) or 0 if no valid interface matches.
 */
WASM_EXPORT uint32_t ipkern_find_if_for_nhop(uint32_t dwNHop, uint32_t dwIfIndex) {
    uint32_t i;
    for (i = 0U; i < g_addr_count; i++) {
        uint32_t addr = g_addr_table[i].dwAddr;
        uint32_t mask = g_addr_table[i].dwMask;
        uint32_t idx  = g_addr_table[i].dwIndex;
        uint32_t net;

        if (addr == 0U || mask == 0U) {
            continue;
        }

        if (dwIfIndex != 0xFFFFFFFFU) {
            if (idx == dwIfIndex) {
                if (mask == 0xFFFFFFFFU) {
                    return idx;
                }
                net = addr & mask;
                if ((dwNHop & mask) == net) {
                    return idx;
                }
            }
        } else {
            net = addr & mask;
            if ((dwNHop & mask) == net) {
                return idx;
            }
        }
    }
    return 0U;
}

static uint32_t ipk_find_if_addr(uint32_t dwIfIndex) {
    uint32_t i;
    for (i = 0U; i < g_addr_count; i++) {
        if (g_addr_table[i].dwIndex == dwIfIndex) {
            return g_addr_table[i].dwAddr;
        }
    }
    return 0U;
}

/*
 * Route table helpers (route.c).
 */
WASM_EXPORT uint32_t ipkern_route_add(uint32_t dwDest, uint32_t dwMask, uint32_t dwNHop,
                          uint32_t dwIfIndex, uint32_t dwMetric, uint32_t dwProto) {
    uint32_t err;
    uint32_t resolved_if;
    uint32_t if_addr;
    IPKERN_ROUTE_ROW *row;

    err = ipkern_validate_route_add(dwDest, dwMask, dwNHop,
                                    dwIfIndex, dwMetric,
                                    (dwIfIndex != 0xFFFFFFFFU) ? 1U : 0U);
    if (err != IPKERN_NO_ERROR) {
        return err;
    }

    resolved_if = ipkern_find_if_for_nhop(dwNHop, dwIfIndex);
    if (resolved_if == 0U) {
        return EMSG_RT_BAD_IF_NHOP;
    }

    if (g_route_count >= MAX_ROUTE_ENTRIES) {
        return EMSG_SET_ERROR2;
    }

    if_addr = ipk_find_if_addr(resolved_if);
    row = &g_route_table[g_route_count++];
    row->dwForwardDest = dwDest;
    row->dwForwardMask = dwMask;
    row->dwForwardNextHop = dwNHop;
    row->dwForwardIfIndex = resolved_if;
    row->dwForwardMetric1 = (dwMetric == 0U) ? 1U : dwMetric;
    row->dwForwardProto = (dwProto == 0U) ? IPKERN_MIB_IPPROTO_LOCAL : dwProto;
    row->dwForwardType = ipkern_route_type_for_add(dwDest, dwNHop, if_addr);
    return IPKERN_NO_ERROR;
}

WASM_EXPORT uint32_t ipkern_route_count(void) {
    return g_route_count;
}

/*
 * DeleteRoute semantics (route.c).
 * If bAny != 0, deletes only when dwDest matches a unique route entry.
 * Otherwise requires exact match of dest, mask, nhop, and if_index.
 */
WASM_EXPORT uint32_t ipkern_route_delete(uint32_t dwDest, uint32_t dwMask, uint32_t dwNHop,
                             uint32_t dwIfIndex, uint32_t bAny) {
    uint32_t match_idx = 0xFFFFFFFFU;
    uint32_t match_count = 0U;
    uint32_t i;

    for (i = 0U; i < g_route_count; i++) {
        if (g_route_table[i].dwForwardDest == dwDest) {
            if (bAny != 0U) {
                match_idx = i;
                match_count++;
            } else if (g_route_table[i].dwForwardMask == dwMask &&
                       g_route_table[i].dwForwardNextHop == dwNHop &&
                       g_route_table[i].dwForwardIfIndex == dwIfIndex) {
                match_idx = i;
                match_count = 1U;
                break;
            }
        }
    }

    if (match_count != 1U || match_idx == 0xFFFFFFFFU) {
        return EMSG_UNIQUE_ROUTE_ABSENT;
    }

    for (i = match_idx; i + 1U < g_route_count; i++) {
        g_route_table[i].dwForwardDest    = g_route_table[i + 1U].dwForwardDest;
        g_route_table[i].dwForwardMask    = g_route_table[i + 1U].dwForwardMask;
        g_route_table[i].dwForwardNextHop = g_route_table[i + 1U].dwForwardNextHop;
        g_route_table[i].dwForwardIfIndex = g_route_table[i + 1U].dwForwardIfIndex;
        g_route_table[i].dwForwardMetric1 = g_route_table[i + 1U].dwForwardMetric1;
        g_route_table[i].dwForwardProto   = g_route_table[i + 1U].dwForwardProto;
        g_route_table[i].dwForwardType    = g_route_table[i + 1U].dwForwardType;
    }
    g_route_count--;
    return IPKERN_NO_ERROR;
}

/*
 * MatchRoute (route.c): longest-prefix match with lowest metric tie-break.
 * Writes matched entry fields into out_row[0..6] =
 *   { dest, mask, nhop, if_index, metric, proto, type }
 * Returns IPKERN_NO_ERROR (0) or EMSG_UNIQUE_ROUTE_ABSENT (20005).
 */
WASM_EXPORT uint32_t ipkern_route_match(uint32_t dwDest, uint32_t *out_row) {
    uint32_t best_idx = 0xFFFFFFFFU;
    uint32_t best_prefix = 0U;
    uint32_t best_metric = 0xFFFFFFFFU;
    uint32_t i;

    for (i = 0U; i < g_route_count; i++) {
        uint32_t mask = g_route_table[i].dwForwardMask;
        if ((dwDest & mask) == g_route_table[i].dwForwardDest) {
            uint32_t prefix = ipkern_mask_to_prefix(mask);
            uint32_t metric = g_route_table[i].dwForwardMetric1;
            if (prefix == 0xFFFFFFFFU) {
                continue;
            }
            if (best_idx == 0xFFFFFFFFU ||
                prefix > best_prefix ||
                (prefix == best_prefix && metric < best_metric)) {
                best_idx = i;
                best_prefix = prefix;
                best_metric = metric;
            }
        }
    }

    if (best_idx == 0xFFFFFFFFU) {
        return EMSG_UNIQUE_ROUTE_ABSENT;
    }

    if (out_row != 0) {
        out_row[0] = g_route_table[best_idx].dwForwardDest;
        out_row[1] = g_route_table[best_idx].dwForwardMask;
        out_row[2] = g_route_table[best_idx].dwForwardNextHop;
        out_row[3] = g_route_table[best_idx].dwForwardIfIndex;
        out_row[4] = g_route_table[best_idx].dwForwardMetric1;
        out_row[5] = g_route_table[best_idx].dwForwardProto;
        out_row[6] = g_route_table[best_idx].dwForwardType;
    }
    return IPKERN_NO_ERROR;
}

/*
 * ARP table helpers (arp.c).
 */
WASM_EXPORT uint32_t ipkern_arp_add(uint32_t dwIfIndex, uint32_t dwAddr, uint32_t dwType,
                        const uint8_t *bPhysAddr, uint32_t dwPhysAddrLen) {
    IPKERN_ARP_ROW *row;
    uint32_t n;
    uint32_t i;

    if (g_arp_count >= MAX_ARP_ENTRIES) {
        return 0U;
    }
    row = &g_arp_table[g_arp_count++];
    row->dwIndex = dwIfIndex;
    row->dwAddr = dwAddr;
    row->dwType = dwType;
    n = (dwPhysAddrLen <= IPKERN_MAXLEN_PHYSADDR) ? dwPhysAddrLen : IPKERN_MAXLEN_PHYSADDR;
    row->dwPhysAddrLen = n;
    ipk_zero_bytes(row->bPhysAddr, IPKERN_MAXLEN_PHYSADDR);
    if (bPhysAddr != 0) {
        for (i = 0U; i < n; i++) {
            row->bPhysAddr[i] = bPhysAddr[i];
        }
    }
    return g_arp_count;
}

WASM_EXPORT uint32_t ipkern_arp_count(void) {
    return g_arp_count;
}

/*
 * FlushArp (arp.c): requires interface existence in address table.
 */
WASM_EXPORT uint32_t ipkern_arp_flush(uint32_t dwIfIndex) {
    uint32_t write_idx = 0U;
    uint32_t i;
    uint32_t j;

    if (!ipkern_addr_exists_if(dwIfIndex)) {
        return EMSG_ARP_NO_SUCH_IF;
    }

    for (i = 0U; i < g_arp_count; i++) {
        if (g_arp_table[i].dwIndex != dwIfIndex) {
            if (write_idx != i) {
                g_arp_table[write_idx].dwIndex = g_arp_table[i].dwIndex;
                g_arp_table[write_idx].dwAddr = g_arp_table[i].dwAddr;
                g_arp_table[write_idx].dwPhysAddrLen = g_arp_table[i].dwPhysAddrLen;
                g_arp_table[write_idx].dwType = g_arp_table[i].dwType;
                for (j = 0U; j < IPKERN_MAXLEN_PHYSADDR; j++) {
                    g_arp_table[write_idx].bPhysAddr[j] = g_arp_table[i].bPhysAddr[j];
                }
            }
            write_idx++;
        }
    }
    g_arp_count = write_idx;
    return IPKERN_NO_ERROR;
}

/*
 * Interface / ARP enum to STR_* ID mappers (if.c, arp.c).
 */
WASM_EXPORT uint32_t ipkern_if_type_str_id(uint32_t dwType) {
    switch (dwType) {
        case IPKERN_IF_TYPE_OTHER:              return STR_OTHER;
        case IPKERN_IF_TYPE_ETHERNET_CSMACD:    return STR_ETHERNET;
        case IPKERN_IF_TYPE_ISO88025_TOKENRING: return STR_TOKENRING;
        case IPKERN_IF_TYPE_FDDI:               return STR_FDDI;
        case IPKERN_IF_TYPE_PPP:                return STR_PPP;
        case IPKERN_IF_TYPE_SOFTWARE_LOOPBACK:  return STR_LOOPBACK;
        case IPKERN_IF_TYPE_SLIP:               return STR_SLIP;
        default:                                return 0U;
    }
}

WASM_EXPORT uint32_t ipkern_admin_status_str_id(uint32_t dwAdminStatus) {
    switch (dwAdminStatus) {
        case IPKERN_IF_ADMIN_STATUS_UP:      return STR_UP;
        case IPKERN_IF_ADMIN_STATUS_DOWN:    return STR_DOWN;
        case IPKERN_IF_ADMIN_STATUS_TESTING: return STR_TESTING;
        default:                             return 0U;
    }
}

WASM_EXPORT uint32_t ipkern_oper_status_str_id(uint32_t dwOperStatus) {
    switch (dwOperStatus) {
        case IPKERN_IF_OPER_STATUS_NON_OPERATIONAL: return STR_NON_OPERATIONAL;
        case IPKERN_IF_OPER_STATUS_UNREACHABLE:     return STR_UNREACHABLE;
        case IPKERN_IF_OPER_STATUS_DISCONNECTED:    return STR_DISCONNECTED;
        case IPKERN_IF_OPER_STATUS_CONNECTING:      return STR_CONNECTING;
        case IPKERN_IF_OPER_STATUS_CONNECTED:       return STR_CONNECTED;
        case IPKERN_IF_OPER_STATUS_OPERATIONAL:     return STR_OPERATIONAL;
        default:                                    return 0U;
    }
}

WASM_EXPORT uint32_t ipkern_arp_type_str_id(uint32_t dwType) {
    switch (dwType) {
        case IPKERN_MIB_IPNET_TYPE_OTHER:   return STR_OTHER;
        case IPKERN_MIB_IPNET_TYPE_INVALID: return STR_INVALID;
        case IPKERN_MIB_IPNET_TYPE_DYNAMIC: return STR_DYNAMIC;
        case IPKERN_MIB_IPNET_TYPE_STATIC:  return STR_STATIC;
        default:                            return 0U;
    }
}

/*
 * Copy a STR_* description string from ipkern.rc into out (NUL-terminated).
 * Returns length excluding NUL, or 0 if not found or buffer too small.
 */
WASM_EXPORT uint32_t ipkern_get_str(uint32_t str_id, uint8_t *out, uint32_t out_cap) {
    uint32_t i;
    uint32_t count = (uint32_t)(sizeof(g_desc_strings) / sizeof(g_desc_strings[0]));

    if (out == 0 || out_cap == 0U) {
        return 0U;
    }

    for (i = 0U; i < count; i++) {
        if (g_desc_strings[i].dwTokenId == str_id) {
            const char *s = g_desc_strings[i].pszText;
            uint32_t len = ipk_str_len(s);
            uint32_t j;
            if (len + 1U > out_cap) {
                return 0U;
            }
            for (j = 0U; j < len; j++) {
                out[j] = (uint8_t)s[j];
            }
            out[len] = 0U;
            return len;
        }
    }
    out[0] = 0U;
    return 0U;
}
