/*
 * NT 5.1 (Windows XP SP1) ATMARP Admin Utility (atmarp.exe)
 * Freestanding C->WASM port of real management/diagnostic helpers.
 *
 * Source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/net/atm/arp/:
 *   - atmarp/common.h, atmarp/externs.h:
 *       OPTIONS (DispStats, DispCache, DoResetStats), MSG_NO_MESSAGE (0).
 *   - atmarp/atmarp.c:
 *       Option enum (DISP_HELP=0, DISP_STATS=1, DISP_CACHES=2, DO_RESET=3,
 *       UNKNOWN_OPTION=4), CmdOptions table (/?, -?, /s, -s, /c, -c,
 *       /reset, -reset), FindOption (case-insensitive prefix match),
 *       ParseCmdLine (default DispStats=1 when argc <= 1).
 *   - atmarp/aac.c, atmarpc/ioctl.h:
 *       MAX_ATMARPC_ADAPTERS (64), MAX_ATMARPC_LISS (64),
 *       MAX_ATMARPC_NAME_LEN (256), MAX_ATMARPC_ARP_ENTRIES (4096),
 *       MAX_ATMARPC_CONNECTIONS (4096), ARPC_IOCTL_VERSION (0),
 *       ARPC_IOCTL_QUERY_VERSION (fn 100) .. ARPC_IOCTL_ADD_ARPENTRY (fn 105).
 *   - atmarp/aas.c, atmarps/ioctl.h:
 *       IpAddrToString (%u.%u.%u.%u),
 *       AtmAddrToString (20-byte NSAP grouped as 1.2.1.3.2.2.2.6.1 bytes hex),
 *       MacAddrToString (6-byte dot-separated hex aa.bb.cc.dd.ee.ff),
 *       ElanStateToString (0..11), ElanLanTypeToString (0..2),
 *       ElanMaxFrameSizeToString (1516, 4544, 9234, 18190),
 *       McastVcTypeToString (0..2),
 *       AasDisplayArpCache (<ip> -> <atm>),
 *       AasDisplayMarsCache (promiscuous -> <atm> for IpAddr==0, blank-padded
 *       continuation lines),
 *       AasDisplayArpStats, AasDisplayMarsStats (total acks = VCMeshAcks+MCSAcks),
 *       MARSENTRY_MCS_SERVED (0x1), SIG_MARSENTRY (0xf69052f5),
 *       ARPS_IOCTL_QUERY_INTERFACES (fn 100) .. ARPS_IOCTL_RESET_STATISTICS (fn 112).
 *   - atmarp/atmmsg.mc:
 *       Message IDs MSG_ARPC_BANNER (10000) .. MSG_ERROR_RESETTING_STATS (10341).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from atmarp/aac.c --- */
#define MAX_ATMARPC_ADAPTERS    64u
#define MAX_ATMARPC_LISS        64u
#define MAX_ATMARPC_NAME_LEN    256u
#define MAX_ATMARPC_ARP_ENTRIES 4096u
#define MAX_ATMARPC_CONNECTIONS 4096u
#define ARPC_IOCTL_VERSION      0u

/* --- Constants from atmarps/ioctl.h --- */
#define MARSENTRY_MCS_SERVED    0x1u
#define SIG_MARSENTRY           0xF69052F5u

/* --- CTL_CODE(FILE_DEVICE_NETWORK=0x12, fn, METHOD_BUFFERED=0, FILE_ANY_ACCESS=0) --- */
#define NT_CTL_CODE_NET(fn)     ((0x0012u << 16) | ((fn) << 2))

/* atmarpc/ioctl.h */
#define ARPC_IOCTL_QUERY_VERSION    NT_CTL_CODE_NET(100u)
#define ARPC_IOCTL_QUERY_INTERFACES NT_CTL_CODE_NET(101u)
#define ARPC_IOCTL_QUERY_INTERFACE  NT_CTL_CODE_NET(102u)
#define ARPC_IOCTL_QUERY_IPENTRY    NT_CTL_CODE_NET(103u)
#define ARPC_IOCTL_QUERY_ATMENTR    NT_CTL_CODE_NET(104u)
#define ARPC_IOCTL_ADD_ARPENTRY     NT_CTL_CODE_NET(105u)

/* atmarps/ioctl.h */
#define ARPS_IOCTL_QUERY_INTERFACES      NT_CTL_CODE_NET(100u)
#define ARPS_IOCTL_FLUSH_ARPCACHE        NT_CTL_CODE_NET(101u)
#define ARPS_IOCTL_QUERY_ARPCACHE        NT_CTL_CODE_NET(102u)
#define ARPS_IOCTL_ADD_ARPENTRY          NT_CTL_CODE_NET(103u)
#define ARPS_IOCTL_QUERY_IP_FROM_ATM     NT_CTL_CODE_NET(104u)
#define ARPS_IOCTL_QUERY_ATM_FROM_IP     NT_CTL_CODE_NET(105u)
#define ARPS_IOCTL_QUERY_ARP_STATISTICS  NT_CTL_CODE_NET(106u)
#define ARPS_IOCTL_QUERY_MARSCACHE       NT_CTL_CODE_NET(110u)
#define ARPS_IOCTL_QUERY_MARS_STATISTICS NT_CTL_CODE_NET(111u)
#define ARPS_IOCTL_RESET_STATISTICS      NT_CTL_CODE_NET(112u)

/* --- Option enum from atmarp/atmarp.c --- */
#define OPT_DISP_HELP      0u
#define OPT_DISP_STATS     1u
#define OPT_DISP_CACHES    2u
#define OPT_DO_RESET       3u
#define OPT_UNKNOWN_OPTION 4u

/* Option bitmask returned by parse_cmdline helper */
#define OPT_FLAG_STATS     0x01u
#define OPT_FLAG_CACHE     0x02u
#define OPT_FLAG_RESET     0x04u
#define OPT_FLAG_HELP      0x08u
#define OPT_FLAG_INVALID   0x10u

/* --- ATM NSAP address length (20 bytes) --- */
#define ATM_NSAP_LEN       20u
#define ATM_NSAP_STR_LEN   48u  /* 40 hex + 8 dots */
#define MAC_ADDR_LEN       6u
#define MAC_ADDR_STR_LEN   17u  /* 12 hex + 5 dots */

/* --- Message IDs from atmarp/atmmsg.mc --- */
#define MSG_NO_MESSAGE                  0u
#define MSG_ARPC_BANNER                 10000u
#define MSG_ERROR_OPENING_ARPC          10001u
#define MSG_ERROR_GETTING_ARPC_VERSION  10002u
#define MSG_ERROR_INVALID_ARPC_VERSION  10003u
#define MSG_ATMARPS_BANNER              10200u
#define MSG_ERROR_OPENING_ATMARPS       10201u
#define MSG_AAS_C00_ARP_CACHE           10210u
#define MSG_AAS_C01_ARP_STATS           10211u
#define MSG_AAS_ARP_CACHE_ENTRY         10212u
#define MSG_AAS_ARP_PROMIS_CACHE_ENTRY  10213u
#define MSG_AAS_C00_MARS_CACHE          10310u
#define MSG_AAS_MARS_CACHE_ENTRY        10311u
#define MSG_AAS_C02_MARS_STATS          10312u
#define MSG_STATS_ELAPSED_TIME          10333u
#define MSG_STATS_RESET_STATS           10340u
#define MSG_ERROR_RESETTING_STATS       10341u

/* --- Static scratch buffers (keep off the 64 KiB wasm stack) --- */
static uint8_t g_in_buf[1024];
static uint8_t g_out_buf[2048];
static uint8_t g_addr_buf[32];
static uint32_t g_opts_stats;
static uint32_t g_opts_cache;
static uint32_t g_opts_reset;

static const char g_hex_lower[17] = "0123456789abcdef";

/* --- Freestanding byte helpers (avoid libc memcpy/memset) --- */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t ascii_lower(uint32_t c) {
    if (c >= 'A' && c <= 'Z') {
        return c + ('a' - 'A');
    }
    return c;
}

static int32_t hex_nibble(uint32_t c) {
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (int32_t)(c - 'a' + 10u);
    }
    if (c >= 'A' && c <= 'F') {
        return (int32_t)(c - 'A' + 10u);
    }
    return -1;
}

static uint32_t append_byte(uint8_t *out, uint32_t pos, uint32_t cap, uint8_t b) {
    if (pos + 1u < cap) {
        out[pos] = b;
        return pos + 1u;
    }
    return pos;
}

static uint32_t append_cstr(uint8_t *out, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        if (pos + 1u >= cap) {
            break;
        }
        out[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t append_u32_dec(uint8_t *out, uint32_t pos, uint32_t cap, uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        return append_byte(out, pos, cap, (uint8_t)'0');
    }
    while (v > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        n--;
        pos = append_byte(out, pos, cap, tmp[n]);
    }
    return pos;
}

static uint32_t append_hex_byte(uint8_t *out, uint32_t pos, uint32_t cap, uint8_t b) {
    pos = append_byte(out, pos, cap, (uint8_t)g_hex_lower[(b >> 4) & 0x0Fu]);
    pos = append_byte(out, pos, cap, (uint8_t)g_hex_lower[b & 0x0Fu]);
    return pos;
}

static uint32_t finish_str(uint8_t *out, uint32_t pos, uint32_t cap) {
    if (cap > 0u) {
        if (pos >= cap) {
            pos = cap - 1u;
        }
        out[pos] = 0u;
    }
    return pos;
}

/* --- Exported buffer accessors --- */
WASM_EXPORT uint32_t atmarp_in_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t atmarp_in_buf_cap(void) {
    return (uint32_t)sizeof(g_in_buf);
}

WASM_EXPORT uint32_t atmarp_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t atmarp_out_buf_cap(void) {
    return (uint32_t)sizeof(g_out_buf);
}

WASM_EXPORT uint32_t atmarp_addr_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_addr_buf;
}

/* --- Exported constants / version / IOCTL helpers --- */
WASM_EXPORT uint32_t atmarp_check_version(uint32_t version) {
    return (version == ARPC_IOCTL_VERSION) ? 1u : 0u;
}

WASM_EXPORT uint32_t atmarp_limit(uint32_t which) {
    switch (which) {
    case 0u: return MAX_ATMARPC_ADAPTERS;
    case 1u: return MAX_ATMARPC_LISS;
    case 2u: return MAX_ATMARPC_NAME_LEN;
    case 3u: return MAX_ATMARPC_ARP_ENTRIES;
    case 4u: return MAX_ATMARPC_CONNECTIONS;
    case 5u: return ARPC_IOCTL_VERSION;
    case 6u: return SIG_MARSENTRY;
    case 7u: return MARSENTRY_MCS_SERVED;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t atmarp_ioctl_code(uint32_t is_server, uint32_t index) {
    if (is_server == 0u) {
        switch (index) {
        case 0u: return ARPC_IOCTL_QUERY_VERSION;
        case 1u: return ARPC_IOCTL_QUERY_INTERFACES;
        case 2u: return ARPC_IOCTL_QUERY_INTERFACE;
        case 3u: return ARPC_IOCTL_QUERY_IPENTRY;
        case 4u: return ARPC_IOCTL_QUERY_ATMENTR;
        case 5u: return ARPC_IOCTL_ADD_ARPENTRY;
        default: return 0u;
        }
    }
    switch (index) {
    case 0u: return ARPS_IOCTL_QUERY_INTERFACES;
    case 1u: return ARPS_IOCTL_FLUSH_ARPCACHE;
    case 2u: return ARPS_IOCTL_QUERY_ARPCACHE;
    case 3u: return ARPS_IOCTL_ADD_ARPENTRY;
    case 4u: return ARPS_IOCTL_QUERY_IP_FROM_ATM;
    case 5u: return ARPS_IOCTL_QUERY_ATM_FROM_IP;
    case 6u: return ARPS_IOCTL_QUERY_ARP_STATISTICS;
    case 7u: return ARPS_IOCTL_QUERY_MARSCACHE;
    case 8u: return ARPS_IOCTL_QUERY_MARS_STATISTICS;
    case 9u: return ARPS_IOCTL_RESET_STATISTICS;
    default: return 0u;
    }
}

/* --- Command-line option classifier (atmarp/atmarp.c: FindOption) --- */
static uint32_t match_prefix_ci(const uint8_t *arg, uint32_t len, const char *opt) {
    uint32_t i = 0u;
    while (opt[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_lower((uint32_t)arg[i]) != ascii_lower((uint32_t)(uint8_t)opt[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

WASM_EXPORT uint32_t atmarp_find_option(uint32_t ptr, uint32_t len) {
    const uint8_t *arg;
    if (ptr == 0u || len == 0u) {
        return OPT_UNKNOWN_OPTION;
    }
    arg = (const uint8_t *)(uintptr_t)ptr;
    if (match_prefix_ci(arg, len, "/?") || match_prefix_ci(arg, len, "-?")) {
        return OPT_DISP_HELP;
    }
    if (match_prefix_ci(arg, len, "/s") || match_prefix_ci(arg, len, "-s")) {
        return OPT_DISP_STATS;
    }
    if (match_prefix_ci(arg, len, "/c") || match_prefix_ci(arg, len, "-c")) {
        return OPT_DISP_CACHES;
    }
    if (match_prefix_ci(arg, len, "/reset") || match_prefix_ci(arg, len, "-reset")) {
        return OPT_DO_RESET;
    }
    return OPT_UNKNOWN_OPTION;
}

/* Reset parsed OPTIONS state (atmarp/atmarp.c: g) */
WASM_EXPORT void atmarp_opts_reset(void) {
    g_opts_stats = 0u;
    g_opts_cache = 0u;
    g_opts_reset = 0u;
}

/* Apply one option argument; returns updated OPT_FLAG_* bitmask */
WASM_EXPORT uint32_t atmarp_opts_apply(uint32_t ptr, uint32_t len) {
    uint32_t opt = atmarp_find_option(ptr, len);
    uint32_t flags = 0u;
    if (opt == OPT_DISP_STATS) {
        g_opts_stats = 1u;
    } else if (opt == OPT_DISP_CACHES) {
        g_opts_cache = 1u;
    } else if (opt == OPT_DO_RESET) {
        g_opts_reset = 1u;
    } else if (opt == OPT_DISP_HELP) {
        flags |= OPT_FLAG_HELP;
    } else {
        flags |= OPT_FLAG_INVALID;
    }
    if (g_opts_stats) { flags |= OPT_FLAG_STATS; }
    if (g_opts_cache) { flags |= OPT_FLAG_CACHE; }
    if (g_opts_reset) { flags |= OPT_FLAG_RESET; }
    return flags;
}

/* Finalize options with argc <= 1 default (DispStats = TRUE) */
WASM_EXPORT uint32_t atmarp_opts_finalize(uint32_t argc) {
    uint32_t flags = 0u;
    if (argc <= 1u) {
        g_opts_stats = 1u;
    }
    if (g_opts_stats) { flags |= OPT_FLAG_STATS; }
    if (g_opts_cache) { flags |= OPT_FLAG_CACHE; }
    if (g_opts_reset) { flags |= OPT_FLAG_RESET; }
    return flags;
}

/* --- IPv4 formatting/parsing (atmarp/aas.c: IpAddrToString) --- */
static uint32_t fmt_ipv4_internal(uint8_t *out, uint32_t pos, uint32_t cap,
                                  uint32_t b0, uint32_t b1, uint32_t b2, uint32_t b3) {
    pos = append_u32_dec(out, pos, cap, b0 & 0xFFu);
    pos = append_byte(out, pos, cap, (uint8_t)'.');
    pos = append_u32_dec(out, pos, cap, b1 & 0xFFu);
    pos = append_byte(out, pos, cap, (uint8_t)'.');
    pos = append_u32_dec(out, pos, cap, b2 & 0xFFu);
    pos = append_byte(out, pos, cap, (uint8_t)'.');
    pos = append_u32_dec(out, pos, cap, b3 & 0xFFu);
    return pos;
}

/* Format 32-bit IPv4 in network byte order (LSB = first octet, matching x86 IPADDR) */
WASM_EXPORT uint32_t atmarp_fmt_ip_u32(uint32_t ip_nbo, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    pos = fmt_ipv4_internal(
        out, 0u, out_cap,
        ip_nbo & 0xFFu,
        (ip_nbo >> 8) & 0xFFu,
        (ip_nbo >> 16) & 0xFFu,
        (ip_nbo >> 24) & 0xFFu
    );
    return finish_str(out, pos, out_cap);
}

/* Parse dotted-decimal IPv4 string into network-order uint32_t written to out_u32_ptr.
 * Returns 1 on valid IPv4, 0 on error. */
WASM_EXPORT uint32_t atmarp_parse_ip_u32(uint32_t in_ptr, uint32_t in_len, uint32_t out_u32_ptr) {
    const uint8_t *s;
    uint32_t i = 0u;
    uint32_t octet;
    uint32_t parts[4];
    if (in_ptr == 0u || in_len < 7u || in_len > 15u || out_u32_ptr == 0u) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)in_ptr;
    for (octet = 0u; octet < 4u; octet++) {
        uint32_t val = 0u;
        uint32_t digits = 0u;
        while (i < in_len && s[i] >= (uint8_t)'0' && s[i] <= (uint8_t)'9') {
            val = val * 10u + (uint32_t)(s[i] - (uint8_t)'0');
            if (val > 255u) {
                return 0u;
            }
            digits++;
            i++;
        }
        if (digits == 0u) {
            return 0u;
        }
        parts[octet] = val;
        if (octet < 3u) {
            if (i >= in_len || s[i] != (uint8_t)'.') {
                return 0u;
            }
            i++;
        }
    }
    if (i != in_len) {
        return 0u;
    }
    *((uint32_t *)(uintptr_t)out_u32_ptr) =
        parts[0] | (parts[1] << 8) | (parts[2] << 16) | (parts[3] << 24);
    return 1u;
}

/* --- ATM NSAP address formatting/parsing/validation (atmarp/aas.c: AtmAddrToString) ---
 * Exact NT 5.1 dot placement after byte index: 1, 3, 4, 7, 9, 11, 13, 19 (1-based)
 * i.e. 1.23.4.567.89.1011.1213.141516171819.20
 */
static uint32_t fmt_nsap_internal(uint8_t *out, uint32_t pos, uint32_t cap,
                                  const uint8_t *addr) {
    uint32_t i;
    for (i = 0u; i < ATM_NSAP_LEN; i++) {
        pos = append_hex_byte(out, pos, cap, addr[i]);
        if (i == 0u || i == 2u || i == 3u || i == 6u ||
            i == 8u || i == 10u || i == 12u || i == 18u) {
            pos = append_byte(out, pos, cap, (uint8_t)'.');
        }
    }
    return pos;
}

WASM_EXPORT uint32_t atmarp_fmt_atm_addr(uint32_t addr_ptr, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *addr = (const uint8_t *)(uintptr_t)addr_ptr;
    uint32_t pos;
    if (addr_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    pos = fmt_nsap_internal(out, 0u, out_cap, addr);
    return finish_str(out, pos, out_cap);
}

/* Parse 20-byte ATM NSAP string (accepts optional '.' separators and optional ':' separators).
 * Writes exactly 20 bytes to out_addr_ptr. Returns 20 on success, 0 on invalid input. */
WASM_EXPORT uint32_t atmarp_parse_atm_addr(uint32_t in_ptr, uint32_t in_len, uint32_t out_addr_ptr) {
    const uint8_t *s;
    uint8_t *out;
    uint32_t i = 0u;
    uint32_t nibbles = 0u;
    uint32_t cur = 0u;
    if (in_ptr == 0u || in_len < 40u || out_addr_ptr == 0u) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)in_ptr;
    out = (uint8_t *)(uintptr_t)out_addr_ptr;
    zero_bytes(out, ATM_NSAP_LEN);

    for (i = 0u; i < in_len; i++) {
        uint8_t c = s[i];
        int32_t n;
        if (c == (uint8_t)'.' || c == (uint8_t)':') {
            /* Do not allow splitting inside a byte pair */
            if ((nibbles & 1u) != 0u) {
                return 0u;
            }
            continue;
        }
        n = hex_nibble((uint32_t)c);
        if (n < 0) {
            return 0u;
        }
        if (nibbles >= ATM_NSAP_LEN * 2u) {
            return 0u;
        }
        if ((nibbles & 1u) == 0u) {
            cur = ((uint32_t)n) << 4;
        } else {
            out[nibbles >> 1] = (uint8_t)(cur | (uint32_t)n);
        }
        nibbles++;
    }
    return (nibbles == ATM_NSAP_LEN * 2u) ? ATM_NSAP_LEN : 0u;
}

/* Validate 20-byte ATM NSAP binary address.
 * Returns: 0 = invalid (all zeros), 1 = DCC (AFI 0x39), 2 = ICD (AFI 0x47),
 * 3 = E.164 NSAP (AFI 0x45), 4 = other non-zero NSAP. */
WASM_EXPORT uint32_t atmarp_validate_nsap(uint32_t addr_ptr, uint32_t len) {
    const uint8_t *addr;
    uint32_t i;
    uint32_t nonzero = 0u;
    uint8_t afi;
    if (addr_ptr == 0u || len != ATM_NSAP_LEN) {
        return 0u;
    }
    addr = (const uint8_t *)(uintptr_t)addr_ptr;
    for (i = 0u; i < ATM_NSAP_LEN; i++) {
        if (addr[i] != 0u) {
            nonzero = 1u;
            break;
        }
    }
    if (!nonzero) {
        return 0u;
    }
    afi = addr[0];
    if (afi == 0x39u) { return 1u; } /* DCC ATM format */
    if (afi == 0x47u) { return 2u; } /* ICD ATM format */
    if (afi == 0x45u) { return 3u; } /* E.164 ATM format */
    return 4u;
}

/* --- MAC address formatting (atmarp/aas.c: MacAddrToString) --- */
WASM_EXPORT uint32_t atmarp_fmt_mac_addr(uint32_t mac_ptr, uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *mac = (const uint8_t *)(uintptr_t)mac_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i;
    uint32_t pos = 0u;
    if (mac_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < MAC_ADDR_LEN; i++) {
        pos = append_hex_byte(out, pos, out_cap, mac[i]);
        if (i + 1u < MAC_ADDR_LEN) {
            pos = append_byte(out, pos, out_cap, (uint8_t)'.');
        }
    }
    return finish_str(out, pos, out_cap);
}

/* --- Enum-to-string classifiers from atmarp/aas.c (#if 0 reference helpers) --- */
WASM_EXPORT uint32_t atmarp_elan_state_str(uint32_t state, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const char *s;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    switch (state) {
    case 1u:  s = "INITIAL"; break;
    case 2u:  s = "LECS CONNECT ILMI"; break;
    case 3u:  s = "LECS CONNECT WKA"; break;
    case 4u:  s = "LECS CONNECT PVC"; break;
    case 5u:  s = "LECS CONNECT CFG"; break;
    case 6u:  s = "CONFIGURE"; break;
    case 7u:  s = "LES CONNECT"; break;
    case 8u:  s = "JOIN"; break;
    case 9u:  s = "BUS CONNECT"; break;
    case 10u: s = "OPERATIONAL"; break;
    case 11u: s = "SHUTDOWN"; break;
    default:  s = " ? "; break;
    }
    return finish_str(out, append_cstr(out, 0u, out_cap, s), out_cap);
}

WASM_EXPORT uint32_t atmarp_elan_lan_type_str(uint32_t lan_type, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const char *s;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    switch (lan_type) {
    case 0u: s = "Unspecified"; break;
    case 1u: s = "Ethernet/802.3"; break;
    case 2u: s = "Token Ring/802.5"; break;
    default: s = " ? "; break;
    }
    return finish_str(out, append_cstr(out, 0u, out_cap, s), out_cap);
}

WASM_EXPORT uint32_t atmarp_elan_max_frame_size_str(uint32_t code, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const char *s;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    switch (code) {
    case 0u: s = "Unspecified"; break;
    case 1u: s = "1516"; break;
    case 2u: s = "4544"; break;
    case 3u: s = "9234"; break;
    case 4u: s = "18190"; break;
    default: s = " ? "; break;
    }
    return finish_str(out, append_cstr(out, 0u, out_cap, s), out_cap);
}

WASM_EXPORT uint32_t atmarp_mcast_vc_type_str(uint32_t vc_type, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const char *s;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    switch (vc_type) {
    case 0u: s = "Best Effort"; break;
    case 1u: s = "Variable"; break;
    case 2u: s = "Constant"; break;
    default: s = " ? "; break;
    }
    return finish_str(out, append_cstr(out, 0u, out_cap, s), out_cap);
}

/* --- Cache entry formatters (atmarp/aas.c: AasDisplayArpCache, AasDisplayMarsCache) --- */
WASM_EXPORT uint32_t atmarp_fmt_arp_entry(uint32_t ip_nbo, uint32_t atm_ptr,
                                          uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *atm = (const uint8_t *)(uintptr_t)atm_ptr;
    uint32_t pos = 0u;
    if (atm_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    pos = fmt_ipv4_internal(
        out, pos, out_cap,
        ip_nbo & 0xFFu,
        (ip_nbo >> 8) & 0xFFu,
        (ip_nbo >> 16) & 0xFFu,
        (ip_nbo >> 24) & 0xFFu
    );
    pos = append_cstr(out, pos, out_cap, " -> ");
    pos = fmt_nsap_internal(out, pos, out_cap, atm);
    return finish_str(out, pos, out_cap);
}

/* Format a MARS cache entry line:
 * - is_continuation == 0 && ip_nbo == 0: "promiscuous -> <atm>"
 * - is_continuation == 0 && ip_nbo != 0: "<ip> -> <atm>"
 * - is_continuation != 0: spaces matching width of ip/promiscuous + " -> <atm>"
 */
WASM_EXPORT uint32_t atmarp_fmt_mars_entry(uint32_t ip_nbo, uint32_t atm_ptr,
                                           uint32_t is_continuation,
                                           uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *atm = (const uint8_t *)(uintptr_t)atm_ptr;
    uint8_t ip_tmp[20];
    uint32_t ip_len;
    uint32_t pos = 0u;
    uint32_t i;
    if (atm_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    if (ip_nbo == 0u) {
        if (is_continuation == 0u) {
            pos = append_cstr(out, pos, out_cap, "promiscuous -> ");
        } else {
            for (i = 0u; i < 11u; i++) {
                pos = append_byte(out, pos, out_cap, (uint8_t)' ');
            }
            pos = append_cstr(out, pos, out_cap, " -> ");
        }
    } else {
        ip_len = fmt_ipv4_internal(
            ip_tmp, 0u, sizeof(ip_tmp),
            ip_nbo & 0xFFu,
            (ip_nbo >> 8) & 0xFFu,
            (ip_nbo >> 16) & 0xFFu,
            (ip_nbo >> 24) & 0xFFu
        );
        ip_len = finish_str(ip_tmp, ip_len, sizeof(ip_tmp));
        if (is_continuation == 0u) {
            pos = append_cstr(out, pos, out_cap, (const char *)ip_tmp);
        } else {
            for (i = 0u; i < ip_len; i++) {
                pos = append_byte(out, pos, out_cap, (uint8_t)' ');
            }
        }
        pos = append_cstr(out, pos, out_cap, " -> ");
    }
    pos = fmt_nsap_internal(out, pos, out_cap, atm);
    return finish_str(out, pos, out_cap);
}

/* --- Statistics summary helpers (atmarp/aas.c: AasDisplayArpStats, AasDisplayMarsStats) --- */
/* Reads 12 uint32_t fields of ARP_SERVER_STATISTICS from stats_ptr */
WASM_EXPORT uint32_t atmarp_fmt_arp_stats(uint32_t stats_ptr, uint32_t out_ptr, uint32_t out_cap) {
    const uint32_t *st = (const uint32_t *)(uintptr_t)stats_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    if (stats_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    pos = append_cstr(out, pos, out_cap, "Arp Server Statistics\n");
    pos = append_cstr(out, pos, out_cap, "    Elapsed Time: ");
    pos = append_u32_dec(out, pos, out_cap, st[0]);
    pos = append_cstr(out, pos, out_cap, " seconds\n");

    pos = append_cstr(out, pos, out_cap, "    Recvd. Pkts.: ");
    pos = append_u32_dec(out, pos, out_cap, st[1]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[2]);
    pos = append_cstr(out, pos, out_cap, " discarded)\n");

    pos = append_cstr(out, pos, out_cap, "         Entries: ");
    pos = append_u32_dec(out, pos, out_cap, st[3]);
    pos = append_cstr(out, pos, out_cap, " current (");
    pos = append_u32_dec(out, pos, out_cap, st[4]);
    pos = append_cstr(out, pos, out_cap, " max)\n");

    pos = append_cstr(out, pos, out_cap, "       Responses: ");
    pos = append_u32_dec(out, pos, out_cap, st[5]);
    pos = append_cstr(out, pos, out_cap, " acks (");
    pos = append_u32_dec(out, pos, out_cap, st[6]);
    pos = append_cstr(out, pos, out_cap, " naks)\n");

    pos = append_cstr(out, pos, out_cap, "      Client VCs: ");
    pos = append_u32_dec(out, pos, out_cap, st[7]);
    pos = append_cstr(out, pos, out_cap, " current (");
    pos = append_u32_dec(out, pos, out_cap, st[8]);
    pos = append_cstr(out, pos, out_cap, " max)\n");

    pos = append_cstr(out, pos, out_cap, "  Incoming Calls: ");
    pos = append_u32_dec(out, pos, out_cap, st[10]);
    pos = append_cstr(out, pos, out_cap, " total\n");
    return finish_str(out, pos, out_cap);
}

/* Reads 27 uint32_t fields of MARS_SERVER_STATISTICS from stats_ptr (atmarps/ioctl.h):
 *   0:ElapsedSeconds 1:TotalRecvPkts 2:DiscardedRecvPkts
 *   3:TotalMCDataPkts 4:DiscardedMCDataPkts 5:ReflectedMCDataPkts
 *   6:CurrentClusterMembers 7:MaxClusterMembers
 *   8:TotalCCVCAddParties 9:FailedCCVCAddParties
 *   10:RegistrationRequests 11:FailedRegistrations
 *   12:TotalJoins 13:FailedJoins 14:DuplicateJoins 15:SuccessfulVCMeshJoins
 *   16:TotalLeaves 17:FailedLeaves 18:TotalRequests
 *   19:Naks 20:VCMeshAcks 21:MCSAcks
 *   22:CurrentGroups 23:MaxGroups 24:CurrentPromiscuous 25:MaxPromiscuous
 *   26:MaxAddressesPerGroup
 * Total acks matches aas.c: pMarsStats->VCMeshAcks + pMarsStats->MCSAcks. */
WASM_EXPORT uint32_t atmarp_fmt_mars_stats(uint32_t stats_ptr, uint32_t out_ptr, uint32_t out_cap) {
    const uint32_t *st = (const uint32_t *)(uintptr_t)stats_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint32_t total_acks;
    if (stats_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    total_acks = st[20] + st[21]; /* VCMeshAcks + MCSAcks */

    pos = append_cstr(out, pos, out_cap, "Mars Server Statistics\n");
    pos = append_cstr(out, pos, out_cap, "    Recvd. Pkts.: ");
    pos = append_u32_dec(out, pos, out_cap, st[1]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[2]);
    pos = append_cstr(out, pos, out_cap, " discarded)\n");

    pos = append_cstr(out, pos, out_cap, "    MCData Pkts.: ");
    pos = append_u32_dec(out, pos, out_cap, st[3]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[4]);
    pos = append_cstr(out, pos, out_cap, " discarded, ");
    pos = append_u32_dec(out, pos, out_cap, st[5]);
    pos = append_cstr(out, pos, out_cap, " reflected)\n");

    pos = append_cstr(out, pos, out_cap, "         Members: ");
    pos = append_u32_dec(out, pos, out_cap, st[6]);
    pos = append_cstr(out, pos, out_cap, " current (");
    pos = append_u32_dec(out, pos, out_cap, st[7]);
    pos = append_cstr(out, pos, out_cap, " max)\n");

    pos = append_cstr(out, pos, out_cap, "         Promis.: ");
    pos = append_u32_dec(out, pos, out_cap, st[24]);
    pos = append_cstr(out, pos, out_cap, " current (");
    pos = append_u32_dec(out, pos, out_cap, st[25]);
    pos = append_cstr(out, pos, out_cap, " max)\n");

    pos = append_cstr(out, pos, out_cap, "       Add Party: ");
    pos = append_u32_dec(out, pos, out_cap, st[8]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[9]);
    pos = append_cstr(out, pos, out_cap, " failed)\n");

    pos = append_cstr(out, pos, out_cap, "    Registration: ");
    pos = append_u32_dec(out, pos, out_cap, st[10]);
    pos = append_cstr(out, pos, out_cap, " requests (");
    pos = append_u32_dec(out, pos, out_cap, st[11]);
    pos = append_cstr(out, pos, out_cap, " failed)\n");

    pos = append_cstr(out, pos, out_cap, "           Joins: ");
    pos = append_u32_dec(out, pos, out_cap, st[12]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[13]);
    pos = append_cstr(out, pos, out_cap, " failed, ");
    pos = append_u32_dec(out, pos, out_cap, st[14]);
    pos = append_cstr(out, pos, out_cap, " dup's)\n");

    pos = append_cstr(out, pos, out_cap, "          Leaves: ");
    pos = append_u32_dec(out, pos, out_cap, st[16]);
    pos = append_cstr(out, pos, out_cap, " total (");
    pos = append_u32_dec(out, pos, out_cap, st[17]);
    pos = append_cstr(out, pos, out_cap, " failed)\n");

    pos = append_cstr(out, pos, out_cap, "        Requests: ");
    pos = append_u32_dec(out, pos, out_cap, st[18]);
    pos = append_cstr(out, pos, out_cap, " total\n");

    pos = append_cstr(out, pos, out_cap, "       Responses: ");
    pos = append_u32_dec(out, pos, out_cap, total_acks);
    pos = append_cstr(out, pos, out_cap, " acks (");
    pos = append_u32_dec(out, pos, out_cap, st[19]);
    pos = append_cstr(out, pos, out_cap, " naks)\n");

    pos = append_cstr(out, pos, out_cap, "         VC Mesh: ");
    pos = append_u32_dec(out, pos, out_cap, st[15]);
    pos = append_cstr(out, pos, out_cap, " joins (");
    pos = append_u32_dec(out, pos, out_cap, st[20]);
    pos = append_cstr(out, pos, out_cap, " acks)\n");

    pos = append_cstr(out, pos, out_cap, "          Groups: ");
    pos = append_u32_dec(out, pos, out_cap, st[22]);
    pos = append_cstr(out, pos, out_cap, " current (");
    pos = append_u32_dec(out, pos, out_cap, st[23]);
    pos = append_cstr(out, pos, out_cap, " max)\n");

    pos = append_cstr(out, pos, out_cap, "      Group Size: ");
    pos = append_u32_dec(out, pos, out_cap, st[26]);
    pos = append_cstr(out, pos, out_cap, " max\n");
    return finish_str(out, pos, out_cap);
}

/* Compute MARS stats summary:
 * field 0: drop rate pct (0..100, 0 if total==0)
 * field 1: total responses (VCMeshAcks + MCSAcks + Naks)
 * field 2: total acks (VCMeshAcks + MCSAcks)
 * field 3: failed join+leave+reg total
 */
WASM_EXPORT uint32_t atmarp_mars_stats_metric(uint32_t stats_ptr, uint32_t metric_id) {
    const uint32_t *st = (const uint32_t *)(uintptr_t)stats_ptr;
    if (stats_ptr == 0u) {
        return 0u;
    }
    switch (metric_id) {
    case 0u:
        if (st[1] == 0u) { return 0u; }
        return (st[2] * 100u) / st[1];
    case 1u:
        return st[19] + st[20] + st[21];
    case 2u:
        return st[20] + st[21];
    case 3u:
        return st[11] + st[13] + st[17];
    default:
        return 0u;
    }
}

/* --- Message ID lookup helper (atmarp/atmmsg.mc) --- */
WASM_EXPORT uint32_t atmarp_msg_id(uint32_t key) {
    switch (key) {
    case 0u:  return MSG_NO_MESSAGE;
    case 1u:  return MSG_ARPC_BANNER;
    case 2u:  return MSG_ERROR_OPENING_ARPC;
    case 3u:  return MSG_ERROR_GETTING_ARPC_VERSION;
    case 4u:  return MSG_ERROR_INVALID_ARPC_VERSION;
    case 5u:  return MSG_ATMARPS_BANNER;
    case 6u:  return MSG_ERROR_OPENING_ATMARPS;
    case 7u:  return MSG_AAS_C00_ARP_CACHE;
    case 8u:  return MSG_AAS_C01_ARP_STATS;
    case 9u:  return MSG_AAS_ARP_CACHE_ENTRY;
    case 10u: return MSG_AAS_ARP_PROMIS_CACHE_ENTRY;
    case 11u: return MSG_AAS_C00_MARS_CACHE;
    case 12u: return MSG_AAS_MARS_CACHE_ENTRY;
    case 13u: return MSG_AAS_C02_MARS_STATS;
    case 14u: return MSG_STATS_ELAPSED_TIME;
    case 15u: return MSG_STATS_RESET_STATS;
    case 16u: return MSG_ERROR_RESETTING_STATS;
    default:  return MSG_NO_MESSAGE;
    }
}
