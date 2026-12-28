/*
 * ipconfig.c - Windows XP SP1 TCP/IP IP Configuration utility (ipconfig.exe)
 * Standalone freestanding C->WASM port of option parsing, wildcard interface
 * matching, NodeType/IfType/InternalError mapping, IPv4/MAC formatting,
 * global and per-interface display formatting, DHCP release/renew eligibility
 * evaluation, and session statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/tcpip/commands/ipconfig/precomp.h
 *     - NodeTypeUnknown (0) .. NodeTypeHybrid (4)
 *     - IfTypeUnknown (0) .. IfType1394 (9)
 *     - GlobalHostNameFailure (0) .. NoSpecificError (20)
 *     - INTERFACE_NETWORK_INFO, NETWORK_INFO, CMD_ARGS
 *   net/tcpip/commands/ipconfig/ipconfig.c
 *     - ParseCommandLine() (/debug, /?, /all, /renew, /release, /flushdns,
 *       /registerdns, /displaydns, /showclassid, /setclassid)
 *     - StringMatch(), InterfaceMatch(), DoRenew(), DoRelease()
 *   net/tcpip/commands/ipconfig/display.c
 *     - NodeTypeMap[], IfTypeMap[], InternalErrorMap[]
 *     - MapNodeType(), MapIfType(), MapInternalError(), MapIp()
 *     - FormatPerInterfaceInfo(), FormatNetworkInfo()
 *   net/tcpip/commands/ipconfig/info.c
 *     - LOCAL_WINS_ADDRESS (0x0000007f, 127.0.0.0)
 *     - MapIfType() (MIB IF_TYPE_* -> internal IfType*)
 *   net/tcpip/commands/ipconfig/ipconfig.mc
 *     - MSG_TITLE (10000) .. MSG_DISPLAYDNS_FAILED
 *
 * ABI notes:
 *   All exported parameters and return values use uint32_t (no signext i8).
 *   Large buffers are static globals to stay within the 64 KiB wasm stack.
 *   Static byte loops prevent clang from emitting memcpy/memset imports.
 *   No 64-bit arithmetic is used to avoid __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* Win32 error codes used by ipconfig.c                               */
/* ------------------------------------------------------------------ */

#define NO_ERROR                   0u
#define ERROR_INVALID_DATA         13u
#define ERROR_NOT_FOUND            1168u
#define ERROR_INVALID_COMMAND_LINE 1639u
#define ERROR_INTERNAL_ERROR       1359u
#define ERROR_MORE_DATA            234u
#define ERROR_SEM_TIMEOUT          121u
#define ERROR_FUNCTION_FAILED      1627u
#define INADDR_ANY                 0u

/* net/tcpip/commands/ipconfig/info.c */
#define LOCAL_WINS_ADDRESS         0x0000007fu /* 127.0.0.0 in network order */

/* ------------------------------------------------------------------ */
/* net/tcpip/commands/ipconfig/precomp.h enumerations                 */
/* ------------------------------------------------------------------ */

enum {
    NodeTypeUnknown   = 0u,
    NodeTypeBroadcast = 1u,
    NodeTypePeerPeer  = 2u,
    NodeTypeMixed     = 3u,
    NodeTypeHybrid    = 4u
};

enum {
    IfTypeUnknown   = 0u,
    IfTypeOther     = 1u,
    IfTypeEthernet  = 2u,
    IfTypeTokenring = 3u,
    IfTypeFddi      = 4u,
    IfTypeLoopback  = 5u,
    IfTypePPP       = 6u,
    IfTypeSlip      = 7u,
    IfTypeTunnel    = 8u,
    IfType1394      = 9u
};

/* MIB IF_TYPE_* values mapped in info.c:MapIfType() */
#define MIB_IF_TYPE_OTHER              1u
#define MIB_IF_TYPE_ETHERNET_CSMACD    6u
#define MIB_IF_TYPE_ISO88025_TOKENRING 9u
#define MIB_IF_TYPE_FDDI               15u
#define MIB_IF_TYPE_PPP                23u
#define MIB_IF_TYPE_SOFTWARE_LOOPBACK  24u
#define MIB_IF_TYPE_SLIP               28u
#define MIB_IF_TYPE_TUNNEL             131u
#define MIB_IF_TYPE_IEEE1394           144u

enum {
    GlobalHostNameFailure            = 0u,
    GlobalDomainNameFailure          = 2u,
    GlobalEnableRouterFailure        = 3u,
    GlobalEnableDnsFailure           = 4u,
    GlobalIfTableFailure             = 5u,
    GlobalIfInfoFailure              = 6u,
    GlobalIfNameInfoFailure          = 7u,
    GlobalAddrTableFailure           = 8u,
    GlobalRouteTableFailure          = 9u,
    InterfaceUnknownType             = 10u,
    InterfaceUnknownFriendlyName     = 11u,
    InterfaceUnknownMediaStatus      = 12u,
    InterfaceUnknownTcpipDevice      = 13u,
    InterfaceOpenTcpipKeyReadFailure = 14u,
    InterfaceDhcpValuesFailure       = 15u,
    InterfaceDnsValuesFailure        = 16u,
    InterfaceWinsValuesFailure       = 17u,
    InterfaceAddressValuesFailure    = 18u,
    InterfaceRouteValuesFailure      = 19u,
    NoSpecificError                  = 20u
};

/* Command actions parsed by ParseCommandLine() */
enum {
    IPCFG_CMD_NONE        = 0u,
    IPCFG_CMD_ALL         = 1u,
    IPCFG_CMD_RENEW       = 2u,
    IPCFG_CMD_RELEASE     = 3u,
    IPCFG_CMD_FLUSHDNS    = 4u,
    IPCFG_CMD_DISPLAYDNS  = 5u,
    IPCFG_CMD_REGISTERDNS = 6u,
    IPCFG_CMD_SHOWCLASSID = 7u,
    IPCFG_CMD_SETCLASSID  = 8u,
    IPCFG_CMD_HELP        = 9u
};

/* DHCP eligibility result codes for ipconfig_check_dhcp_action() */
enum {
    IPCFG_DHCP_OK           = 0u,
    IPCFG_DHCP_NO_MATCH     = 1u,
    IPCFG_DHCP_NOT_ENABLED  = 2u,
    IPCFG_DHCP_MEDIA_DOWN   = 3u,
    IPCFG_DHCP_ZERO_ADDRESS = 4u
};

/* ------------------------------------------------------------------ */
/* net/tcpip/commands/ipconfig/ipconfig.mc message IDs                */
/* Sequential from MessageId=10000 (MSG_TITLE)                        */
/* ------------------------------------------------------------------ */

#define MSG_TITLE                       10000u
#define MSG_HOST_NAME                   10001u
#define MSG_PRIMARY_DNS_SUFFIX          10002u
#define MSG_NODE_TYPE_UNKNOWN           10003u
#define MSG_NODE_TYPE_BROADCAST         10004u
#define MSG_NODE_TYPE_MIXED             10005u
#define MSG_NODE_TYPE_HYBRID            10006u
#define MSG_NODE_TYPE_PEER_PEER         10007u
#define MSG_ROUTING_DISABLED            10008u
#define MSG_ROUTING_ENABLED             10009u
#define MSG_WINS_PROXY_DISABLED         10010u
#define MSG_WINS_PROXY_ENABLED          10011u
#define MSG_DNS_SUFFIX_LIST             10012u
#define MSG_ADDITIONAL_ENTRY            10013u
#define MSG_IF_TYPE_UNKNOWN             10014u
#define MSG_IF_TYPE_OTHER               10015u
#define MSG_IF_TYPE_ETHERNET            10016u
#define MSG_IF_TYPE_TOKENRING           10017u
#define MSG_IF_TYPE_FDDI                10018u
#define MSG_IF_TYPE_LOOPBACK            10019u
#define MSG_IF_TYPE_PPP                 10020u
#define MSG_IF_TYPE_SLIP                10021u
#define MSG_IF_TYPE_TUNNEL              10022u
#define MSG_DEVICE_GUID                 10023u
#define MSG_MEDIA_DISCONNECTED          10024u
#define MSG_DOMAIN_NAME                 10025u
#define MSG_FRIENDLY_NAME               10026u
#define MSG_PHYSICAL_ADDRESS            10027u
#define MSG_DHCP_DISABLED               10028u
#define MSG_DHCP_ENABLED                10029u
#define MSG_AUTOCONFIG_DISABLED         10030u
#define MSG_AUTOCONFIG_ENABLED          10031u
#define MSG_IP_ADDRESS                  10032u
#define MSG_AUTO_ADDRESS                10033u
#define MSG_SUBNET_MASK                 10034u
#define MSG_DEFAULT_GATEWAY             10035u
#define MSG_DHCP_CLASS_ID               10036u
#define MSG_DHCP_SERVER                 10037u
#define MSG_DNS_SERVERS                 10038u
#define MSG_WINS_SERVER_1               10039u
#define MSG_WINS_SERVER_2               10040u
#define MSG_NETBIOS_DISABLED            10041u
#define MSG_LEASE_OBTAINED              10042u
#define MSG_LEASE_EXPIRES               10043u

#define MSG_FAILURE_HOST_NAME           10044u
#define MSG_FAILURE_DOM_NAME            10045u
#define MSG_FAILURE_ENABLE_ROUTER       10046u
#define MSG_FAILURE_ENABLE_DNS          10047u
#define MSG_FAILURE_IF_TABLE            10048u
#define MSG_FAILURE_IF_INFO             10049u
#define MSG_FAILURE_ADDR_TABLE          10050u
#define MSG_FAILURE_ROUTE_TABLE         10051u
#define MSG_FAILURE_UNKNOWN_IF          10052u
#define MSG_FAILURE_UNKNOWN_NAME        10053u
#define MSG_FAILURE_UNKNOWN_MEDIA_STATUS 10054u
#define MSG_FAILURE_UNKNOWN_TCPIP_DEVICE 10055u
#define MSG_FAILURE_OPEN_KEY            10056u
#define MSG_FAILURE_DHCP_VALUES         10057u
#define MSG_FAILURE_DNS_VALUES          10058u
#define MSG_FAILURE_WINS_VALUES         10059u
#define MSG_FAILURE_ADDRESS_VALUES      10060u
#define MSG_FAILURE_ROUTE_VALUES        10061u
#define MSG_FAILURE_NO_SPECIFIC         10062u

#define MSG_RENEW_FAILED_UNREACHABLE_DHCP 10075u
#define MSG_RENEW_FAILED                  10076u
#define MSG_OPERATION_ON_NONDHCP          10077u
#define MSG_RELEASE_FAILED                10078u
#define MSG_NO_MATCH                      10079u
#define MSG_MEDIA_SENSE                   10080u
#define MSG_ZERO_ADDRESS                  10081u
#define MSG_FLUSHDNS_FAILED               10082u
#define MSG_FLUSHDNS_SUCCEEDED            10083u
#define MSG_REGISTERDNS_SUCCEEDED         10084u
#define MSG_REGISTERDNS_FAILED            10085u
#define MSG_SETCLASSID_FAILED             10086u
#define MSG_SETCLASSID_SUCCEEDED          10087u
#define MSG_NO_CLASSES                    10088u
#define MSG_CLASSES_LIST_HEADER           10089u
#define MSG_CLASSID                       10090u
#define MSG_CLASSID_FAILED                10091u

/* ------------------------------------------------------------------ */
/* Exact mapping tables from display.c and info.c                     */
/* ------------------------------------------------------------------ */

struct u32_pair {
    uint32_t key;
    uint32_t val;
};

#define NODE_TYPE_MAP_COUNT 5u
static const struct u32_pair g_node_type_map[NODE_TYPE_MAP_COUNT] = {
    { NodeTypeUnknown,   MSG_NODE_TYPE_UNKNOWN   },
    { NodeTypeBroadcast, MSG_NODE_TYPE_BROADCAST },
    { NodeTypeMixed,     MSG_NODE_TYPE_MIXED     },
    { NodeTypeHybrid,    MSG_NODE_TYPE_HYBRID    },
    { NodeTypePeerPeer,  MSG_NODE_TYPE_PEER_PEER }
};

#define IF_TYPE_MAP_COUNT 10u
static const struct u32_pair g_if_type_map[IF_TYPE_MAP_COUNT] = {
    { IfTypeUnknown,   MSG_IF_TYPE_UNKNOWN   },
    { IfTypeOther,     MSG_IF_TYPE_OTHER     },
    { IfTypeEthernet,  MSG_IF_TYPE_ETHERNET  },
    { IfTypeTokenring, MSG_IF_TYPE_TOKENRING },
    { IfTypeFddi,      MSG_IF_TYPE_FDDI      },
    { IfTypeLoopback,  MSG_IF_TYPE_LOOPBACK  },
    { IfTypePPP,       MSG_IF_TYPE_PPP       },
    { IfTypeSlip,      MSG_IF_TYPE_SLIP      },
    { IfTypeTunnel,    MSG_IF_TYPE_TUNNEL    },
    { IfType1394,      MSG_IF_TYPE_OTHER     }
};

#define MIB_IF_MAP_COUNT 9u
static const struct u32_pair g_mib_if_map[MIB_IF_MAP_COUNT] = {
    { MIB_IF_TYPE_OTHER,              IfTypeOther     },
    { MIB_IF_TYPE_ETHERNET_CSMACD,    IfTypeEthernet  },
    { MIB_IF_TYPE_ISO88025_TOKENRING, IfTypeTokenring },
    { MIB_IF_TYPE_FDDI,               IfTypeFddi      },
    { MIB_IF_TYPE_PPP,                IfTypePPP       },
    { MIB_IF_TYPE_SOFTWARE_LOOPBACK,  IfTypeLoopback  },
    { MIB_IF_TYPE_SLIP,               IfTypeSlip      },
    { MIB_IF_TYPE_TUNNEL,             IfTypeTunnel    },
    { MIB_IF_TYPE_IEEE1394,           IfType1394      }
};

#define INTERNAL_ERROR_MAP_COUNT 19u
static const struct u32_pair g_internal_error_map[INTERNAL_ERROR_MAP_COUNT] = {
    { GlobalHostNameFailure,            MSG_FAILURE_HOST_NAME            },
    { GlobalDomainNameFailure,          MSG_FAILURE_DOM_NAME             },
    { GlobalEnableRouterFailure,        MSG_FAILURE_ENABLE_ROUTER        },
    { GlobalEnableDnsFailure,           MSG_FAILURE_ENABLE_DNS           },
    { GlobalIfTableFailure,             MSG_FAILURE_IF_TABLE             },
    { GlobalIfInfoFailure,              MSG_FAILURE_IF_INFO              },
    { GlobalAddrTableFailure,           MSG_FAILURE_ADDR_TABLE           },
    { GlobalRouteTableFailure,          MSG_FAILURE_ROUTE_TABLE          },
    { InterfaceUnknownType,             MSG_FAILURE_UNKNOWN_IF           },
    { InterfaceUnknownFriendlyName,     MSG_FAILURE_UNKNOWN_NAME         },
    { InterfaceUnknownMediaStatus,      MSG_FAILURE_UNKNOWN_MEDIA_STATUS },
    { InterfaceUnknownTcpipDevice,      MSG_FAILURE_UNKNOWN_TCPIP_DEVICE },
    { InterfaceOpenTcpipKeyReadFailure, MSG_FAILURE_OPEN_KEY             },
    { InterfaceDhcpValuesFailure,       MSG_FAILURE_DHCP_VALUES          },
    { InterfaceDnsValuesFailure,        MSG_FAILURE_DNS_VALUES           },
    { InterfaceWinsValuesFailure,       MSG_FAILURE_WINS_VALUES          },
    { InterfaceAddressValuesFailure,    MSG_FAILURE_ADDRESS_VALUES       },
    { InterfaceRouteValuesFailure,      MSG_FAILURE_ROUTE_VALUES         },
    { NoSpecificError,                  MSG_FAILURE_NO_SPECIFIC          }
};

/* ------------------------------------------------------------------ */
/* Static global buffers and state                                    */
/* ------------------------------------------------------------------ */

#define IO_BUF_CAP      4096u
#define SCRATCH_BUF_CAP 256u
#define MAX_ARGS        8u
#define MAX_ARG_LEN     64u
#define MAX_NAME_LEN    64u
#define MAX_MAC_LEN     16u
#define MAX_ADDRS       4u
#define MAX_INTERFACES  8u

struct if_entry {
    uint32_t if_type;
    uint32_t media_disconnected;
    uint32_t enable_dhcp;
    uint32_t enable_autoconfig;
    uint32_t autoconfig_active;
    uint32_t enable_nbt_over_tcpip;
    uint32_t dhcp_server;
    uint32_t mac_len;
    uint8_t  mac[MAX_MAC_LEN];
    uint8_t  guid[MAX_NAME_LEN];
    uint8_t  connection_name[MAX_NAME_LEN];
    uint8_t  friendly_name[MAX_NAME_LEN];
    uint8_t  dns_suffix[MAX_NAME_LEN];
    uint8_t  dhcp_class_id[MAX_NAME_LEN];
    uint32_t n_ips;
    uint32_t ips[MAX_ADDRS];
    uint32_t masks[MAX_ADDRS];
    uint32_t n_routers;
    uint32_t routers[MAX_ADDRS];
    uint32_t n_dns;
    uint32_t dns[MAX_ADDRS];
    uint32_t n_wins;
    uint32_t wins[MAX_ADDRS];
};

static uint8_t  g_io_buf[IO_BUF_CAP];
static uint32_t g_io_len;
static uint8_t  g_scratch_a[SCRATCH_BUF_CAP];
static uint8_t  g_scratch_b[SCRATCH_BUF_CAP];

static uint8_t  g_arg_buf[MAX_ARGS][MAX_ARG_LEN];
static uint32_t g_arg_len[MAX_ARGS];
static uint32_t g_argc;

/* Parsed command-line state */
static uint32_t g_cmd_action;
static uint32_t g_cmd_debug;
static uint32_t g_cmd_verbose;
static uint32_t g_cmd_error;
static uint8_t  g_adapter_pattern[MAX_ARG_LEN];
static uint32_t g_adapter_pattern_len;
static uint8_t  g_class_id[MAX_ARG_LEN];
static uint32_t g_class_id_len;

/* Global NETWORK_INFO state */
static uint8_t  g_host_name[MAX_NAME_LEN];
static uint8_t  g_domain_name[MAX_NAME_LEN];
static uint8_t  g_suffix_list[MAX_NAME_LEN];
static uint32_t g_node_type;
static uint32_t g_enable_routing;
static uint32_t g_enable_proxy;
static uint32_t g_n_interfaces;
static struct if_entry g_ifs[MAX_INTERFACES];

/* Session statistics:
 * [0]=parses, [1]=parse_errors, [2]=matches, [3]=formats,
 * [4]=dhcp_ok, [5]=dhcp_rejected, [6]=tunnels_skipped, [7]=wins_local_filtered
 */
#define STATS_COUNT 8u
static uint32_t g_stats[STATS_COUNT];

/* ------------------------------------------------------------------ */
/* Freestanding byte/string helpers (avoid libc/memcpy/memset imports) */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t max_len) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    while (i + 1u < cap && i < max_len && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint32_t cstr_len(const uint8_t *s, uint32_t cap) {
    uint32_t i = 0u;
    while (i < cap && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t str_eq_ci_lit(const uint8_t *s, const char *lit) {
    uint32_t i = 0u;
    while (s[i] != 0u && lit[i] != 0) {
        if (to_upper_ascii(s[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (s[i] == 0u && lit[i] == 0) ? 1u : 0u;
}

static void io_reset(void) {
    g_io_len = 0u;
    g_io_buf[0] = 0u;
}

static void io_append_byte(uint8_t c) {
    if (g_io_len + 1u < IO_BUF_CAP) {
        g_io_buf[g_io_len++] = c;
        g_io_buf[g_io_len] = 0u;
    }
}

static void io_append_lit(const char *s) {
    uint32_t i = 0u;
    while (s[i] != 0) {
        io_append_byte((uint8_t)s[i]);
        i++;
    }
}

static void io_append_cstr(const uint8_t *s, uint32_t cap) {
    uint32_t i = 0u;
    while (i < cap && s[i] != 0u) {
        io_append_byte(s[i]);
        i++;
    }
}

static uint32_t format_u8_dec(uint8_t *dst, uint32_t v) {
    uint32_t n = 0u;
    if (v >= 100u) {
        dst[n++] = (uint8_t)('0' + (v / 100u));
        v %= 100u;
        dst[n++] = (uint8_t)('0' + (v / 10u));
        v %= 10u;
    } else if (v >= 10u) {
        dst[n++] = (uint8_t)('0' + (v / 10u));
        v %= 10u;
    }
    dst[n++] = (uint8_t)('0' + v);
    return n;
}

static void io_append_ipv4(uint32_t ip_net) {
    /* network byte order: byte 0 is LSB on little-endian wasm */
    uint8_t tmp[4];
    uint32_t b;
    for (b = 0u; b < 4u; b++) {
        uint32_t oct = (ip_net >> (b * 8u)) & 0xffu;
        uint32_t n = format_u8_dec(tmp, oct);
        uint32_t j;
        if (b > 0u) {
            io_append_byte('.');
        }
        for (j = 0u; j < n; j++) {
            io_append_byte(tmp[j]);
        }
    }
}

static uint8_t hex_upper(uint32_t nibble) {
    nibble &= 0xfu;
    return (uint8_t)(nibble < 10u ? ('0' + nibble) : ('A' + (nibble - 10u)));
}

static void io_append_mac(const uint8_t *mac, uint32_t len) {
    uint32_t i;
    if (len > MAX_MAC_LEN) {
        len = MAX_MAC_LEN;
    }
    for (i = 0u; i < len; i++) {
        if (i > 0u) {
            io_append_byte('-');
        }
        io_append_byte(hex_upper((uint32_t)mac[i] >> 4u));
        io_append_byte(hex_upper((uint32_t)mac[i]));
    }
}

/* ------------------------------------------------------------------ */
/* Wildcard matching matching ipconfig.c:StringMatch()                */
/* Iterative implementation avoids recursion depth blowup in wasm.    */
/* ------------------------------------------------------------------ */

static uint32_t wildcard_match(const uint8_t *pat, uint32_t pat_len,
                               const uint8_t *str, uint32_t str_len,
                               uint32_t case_sensitive) {
    uint32_t pi = 0u;
    uint32_t si = 0u;
    uint32_t star_pi = 0xffffffffu;
    uint32_t star_si = 0u;

    while (si < str_len) {
        uint8_t pc = (pi < pat_len) ? pat[pi] : 0u;
        uint8_t sc = str[si];
        uint32_t match_char = 0u;

        if (pi < pat_len && pc == '*') {
            star_pi = pi++;
            star_si = si;
            continue;
        }
        if (pi < pat_len) {
            if (pc == '?') {
                match_char = 1u;
            } else if (case_sensitive) {
                match_char = (pc == sc) ? 1u : 0u;
            } else {
                match_char = (to_upper_ascii(pc) == to_upper_ascii(sc)) ? 1u : 0u;
            }
        }
        if (match_char) {
            pi++;
            si++;
        } else if (star_pi != 0xffffffffu) {
            pi = star_pi + 1u;
            si = ++star_si;
        } else {
            return 0u;
        }
    }
    while (pi < pat_len && pat[pi] == '*') {
        pi++;
    }
    return (pi == pat_len) ? 1u : 0u;
}

static uint32_t interface_matches_pattern(const struct if_entry *ife,
                                          const uint8_t *pat, uint32_t pat_len) {
    uint32_t name_len;
    if (pat_len == 0u) {
        return 1u;
    }
    name_len = cstr_len(ife->connection_name, MAX_NAME_LEN);
    if (name_len == 0u) {
        return 0u;
    }
    return wildcard_match(pat, pat_len, ife->connection_name, name_len, 0u);
}

static uint32_t tokenize_cmdline(const uint8_t *cmd, uint32_t len) {
    uint32_t i = 0u;
    g_argc = 0u;
    while (i < len && g_argc < MAX_ARGS) {
        uint32_t quote = 0u;
        uint32_t out = 0u;
        while (i < len && is_space(cmd[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        while (i < len) {
            uint8_t c = cmd[i];
            if (c == '"') {
                quote = quote ? 0u : 1u;
                i++;
                continue;
            }
            if (!quote && is_space(c)) {
                break;
            }
            if (out + 1u < MAX_ARG_LEN) {
                g_arg_buf[g_argc][out++] = c;
            }
            i++;
        }
        g_arg_buf[g_argc][out] = 0u;
        g_arg_len[g_argc] = out;
        g_argc++;
    }
    return g_argc;
}

/* ------------------------------------------------------------------ */
/* Display helpers (mirror display.c:FormatPerInterfaceInfo)          */
/* ------------------------------------------------------------------ */

static const char *if_type_label(uint32_t if_type) {
    switch (if_type) {
        case IfTypeOther:     return "Other adapter ";
        case IfTypeEthernet:  return "Ethernet adapter ";
        case IfTypeTokenring: return "Token Ring adapter ";
        case IfTypeFddi:      return "FDDI adapter ";
        case IfTypeLoopback:  return "Loopback adapter ";
        case IfTypePPP:       return "PPP adapter ";
        case IfTypeSlip:      return "SLIP adapter ";
        case IfTypeTunnel:    return "Tunnel adapter ";
        case IfType1394:      return "Other adapter ";
        default:              return "Unknown adapter ";
    }
}

static const char *node_type_label(uint32_t node_type) {
    switch (node_type) {
        case NodeTypeBroadcast: return "Broadcast";
        case NodeTypePeerPeer:  return "Peer-Peer";
        case NodeTypeMixed:     return "Mixed";
        case NodeTypeHybrid:    return "Hybrid";
        default:                return "Unknown";
    }
}

static void format_one_interface(const struct if_entry *ife, uint32_t verbose, uint32_t debug) {
    uint32_t i;
    uint32_t header_displayed;

    /* display.c: skip tunnels with no addresses unless /all */
    if (!verbose && ife->if_type == IfTypeTunnel && ife->n_ips == 0u) {
        g_stats[6]++;
        return;
    }

    io_append_lit("\n");
    io_append_lit(if_type_label(ife->if_type));
    if (ife->connection_name[0] != 0u) {
        io_append_cstr(ife->connection_name, MAX_NAME_LEN);
    } else {
        io_append_cstr(ife->guid, MAX_NAME_LEN);
    }
    if (ife->if_type != IfTypeUnknown) {
        io_append_lit(":");
    }
    io_append_lit("\n\n");

    if (debug) {
        io_append_lit("        Guid. . . . . . . . . . . . . . . : ");
        io_append_cstr(ife->guid, MAX_NAME_LEN);
        io_append_lit("\n");
    }

    if (ife->media_disconnected) {
        io_append_lit("        Media State . . . . . . . . . . . : Media disconnected\n");
    }

    if (debug || !ife->media_disconnected) {
        io_append_lit("        Connection-specific DNS Suffix  . : ");
        io_append_cstr(ife->dns_suffix, MAX_NAME_LEN);
        io_append_lit("\n");
    }

    if (verbose) {
        if (ife->friendly_name[0] != 0u) {
            io_append_lit("        Description . . . . . . . . . . . : ");
            io_append_cstr(ife->friendly_name, MAX_NAME_LEN);
            io_append_lit("\n");
        }
        if (ife->mac_len > 0u) {
            io_append_lit("        Physical Address. . . . . . . . . : ");
            io_append_mac(ife->mac, ife->mac_len);
            io_append_lit("\n");
        }
        if (!ife->media_disconnected) {
            io_append_lit("        Dhcp Enabled. . . . . . . . . . . : ");
            io_append_lit(ife->enable_dhcp ? "Yes\n" : "No\n");
            if (ife->enable_dhcp) {
                io_append_lit("        Autoconfiguration Enabled . . . . : ");
                io_append_lit(ife->enable_autoconfig ? "Yes\n" : "No\n");
            }
        }
    }

    if (ife->media_disconnected && !debug) {
        return;
    }

    /* display.c: secondary IPs printed in reverse order before primary */
    if (ife->n_ips > 0u) {
        for (i = ife->n_ips - 1u; i > 0u; i--) {
            io_append_lit("        IP Address. . . . . . . . . . . . : ");
            io_append_ipv4(ife->ips[i]);
            io_append_lit("\n        Subnet Mask . . . . . . . . . . . : ");
            io_append_ipv4(ife->masks[i]);
            io_append_lit("\n");
        }
        if (ife->autoconfig_active) {
            io_append_lit("        Autoconfiguration IP Address. . . : ");
        } else {
            io_append_lit("        IP Address. . . . . . . . . . . . : ");
        }
        io_append_ipv4(ife->ips[0]);
        io_append_lit("\n        Subnet Mask . . . . . . . . . . . : ");
        io_append_ipv4(ife->masks[0]);
        io_append_lit("\n");
    }

    header_displayed = 0u;
    for (i = 0u; i < ife->n_routers; i++) {
        if (!header_displayed) {
            io_append_lit("        Default Gateway . . . . . . . . . : ");
            header_displayed = 1u;
        } else {
            io_append_lit("                                            ");
        }
        io_append_ipv4(ife->routers[i]);
        io_append_lit("\n");
    }
    if (!header_displayed) {
        io_append_lit("        Default Gateway . . . . . . . . . : \n");
    }

    if (ife->dhcp_class_id[0] != 0u) {
        io_append_lit("        DHCP Class ID . . . . . . . . . . : ");
        io_append_cstr(ife->dhcp_class_id, MAX_NAME_LEN);
        io_append_lit("\n");
    }

    if (!verbose) {
        return;
    }

    if (ife->enable_dhcp && !ife->autoconfig_active) {
        io_append_lit("        DHCP Server . . . . . . . . . . . : ");
        io_append_ipv4(ife->dhcp_server);
        io_append_lit("\n");
    }

    if (ife->n_dns > 0u) {
        io_append_lit("        DNS Servers . . . . . . . . . . . : ");
        io_append_ipv4(ife->dns[0]);
        io_append_lit("\n");
        for (i = 1u; i < ife->n_dns; i++) {
            io_append_lit("                                            ");
            io_append_ipv4(ife->dns[i]);
            io_append_lit("\n");
        }
    }

    /* info.c: filter LOCAL_WINS_ADDRESS (127.0.0.0) from display */
    {
        uint32_t printed = 0u;
        for (i = 0u; i < ife->n_wins; i++) {
            if (ife->wins[i] == LOCAL_WINS_ADDRESS) {
                g_stats[7]++;
                continue;
            }
            if (printed == 0u) {
                io_append_lit("        Primary WINS Server . . . . . . . : ");
            } else if (printed == 1u) {
                io_append_lit("        Secondary WINS Server . . . . . . : ");
            } else {
                io_append_lit("                                            ");
            }
            io_append_ipv4(ife->wins[i]);
            io_append_lit("\n");
            printed++;
        }
    }

    if (!ife->enable_nbt_over_tcpip) {
        io_append_lit("        NetBIOS over Tcpip. . . . . . . . : Disabled\n");
    }
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipconfig_reset(void) {
    uint32_t i;
    zero_bytes(g_io_buf, IO_BUF_CAP);
    g_io_len = 0u;
    zero_bytes(g_scratch_a, SCRATCH_BUF_CAP);
    zero_bytes(g_scratch_b, SCRATCH_BUF_CAP);
    zero_bytes(g_host_name, MAX_NAME_LEN);
    zero_bytes(g_domain_name, MAX_NAME_LEN);
    zero_bytes(g_suffix_list, MAX_NAME_LEN);
    zero_bytes(g_adapter_pattern, MAX_ARG_LEN);
    zero_bytes(g_class_id, MAX_ARG_LEN);
    g_adapter_pattern_len = 0u;
    g_class_id_len = 0u;
    g_cmd_action = IPCFG_CMD_NONE;
    g_cmd_debug = 0u;
    g_cmd_verbose = 0u;
    g_cmd_error = NO_ERROR;
    g_node_type = NodeTypeUnknown;
    g_enable_routing = 0u;
    g_enable_proxy = 0u;
    g_n_interfaces = 0u;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        zero_bytes((uint8_t *)&g_ifs[i], (uint32_t)sizeof(struct if_entry));
    }
    for (i = 0u; i < STATS_COUNT; i++) {
        g_stats[i] = 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t ipconfig_get_io_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t ipconfig_get_io_len(void) {
    return g_io_len;
}

WASM_EXPORT uint32_t ipconfig_get_io_cap(void) {
    return IO_BUF_CAP;
}

WASM_EXPORT uint32_t ipconfig_get_scratch_a_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_a;
}

WASM_EXPORT uint32_t ipconfig_get_scratch_b_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_b;
}

WASM_EXPORT uint32_t ipconfig_get_stats_ptr(void) {
    return (uint32_t)(uintptr_t)g_stats;
}

WASM_EXPORT uint32_t ipconfig_get_cmd_action(void) {
    return g_cmd_action;
}

WASM_EXPORT uint32_t ipconfig_get_cmd_debug(void) {
    return g_cmd_debug;
}

WASM_EXPORT uint32_t ipconfig_get_cmd_verbose(void) {
    return g_cmd_verbose;
}

WASM_EXPORT uint32_t ipconfig_get_cmd_error(void) {
    return g_cmd_error;
}

/* display.c:MapNodeType */
WASM_EXPORT uint32_t ipconfig_map_node_type(uint32_t node_type) {
    uint32_t i;
    for (i = 0u; i < NODE_TYPE_MAP_COUNT; i++) {
        if (g_node_type_map[i].key == node_type) {
            return g_node_type_map[i].val;
        }
    }
    return MSG_NODE_TYPE_UNKNOWN;
}

/* display.c:MapIfType (internal IfType* -> MSG_IF_TYPE_*) */
WASM_EXPORT uint32_t ipconfig_map_if_type_msg(uint32_t if_type) {
    uint32_t i;
    for (i = 0u; i < IF_TYPE_MAP_COUNT; i++) {
        if (g_if_type_map[i].key == if_type) {
            return g_if_type_map[i].val;
        }
    }
    return MSG_IF_TYPE_UNKNOWN;
}

/* info.c:MapIfType (MIB IF_TYPE_* -> internal IfType*) */
WASM_EXPORT uint32_t ipconfig_map_mib_if_type(uint32_t mib_if_type) {
    uint32_t i;
    for (i = 0u; i < MIB_IF_MAP_COUNT; i++) {
        if (g_mib_if_map[i].key == mib_if_type) {
            return g_mib_if_map[i].val;
        }
    }
    return IfTypeUnknown;
}

/* display.c:MapInternalError */
WASM_EXPORT uint32_t ipconfig_map_internal_error(uint32_t internal_err) {
    uint32_t i;
    for (i = 0u; i < INTERNAL_ERROR_MAP_COUNT; i++) {
        if (g_internal_error_map[i].key == internal_err) {
            return g_internal_error_map[i].val;
        }
    }
    return 0u;
}

/* info.c: skip 127.0.0.0 (LOCAL_WINS_ADDRESS) */
WASM_EXPORT uint32_t ipconfig_is_local_wins(uint32_t ip_net) {
    return (ip_net == LOCAL_WINS_ADDRESS) ? 1u : 0u;
}

/* ipconfig.c:StringMatch(pattern, text, case_sensitive) */
WASM_EXPORT uint32_t ipconfig_string_match(uint32_t pat_len, uint32_t text_len, uint32_t case_sensitive) {
    uint32_t res;
    if (pat_len > SCRATCH_BUF_CAP) {
        pat_len = SCRATCH_BUF_CAP;
    }
    if (text_len > SCRATCH_BUF_CAP) {
        text_len = SCRATCH_BUF_CAP;
    }
    res = wildcard_match(g_scratch_a, pat_len, g_scratch_b, text_len, case_sensitive);
    if (res) {
        g_stats[2]++;
    }
    return res;
}

/* ipconfig.c:ParseCommandLine() on arguments written into g_io_buf */
WASM_EXPORT uint32_t ipconfig_parse_cmdline(uint32_t len) {
    uint32_t idx = 1u;
    uint32_t argc;
    const uint8_t *opt;

    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    g_stats[0]++;
    g_cmd_action = IPCFG_CMD_NONE;
    g_cmd_debug = 0u;
    g_cmd_verbose = 0u;
    g_cmd_error = NO_ERROR;
    g_adapter_pattern_len = 0u;
    g_adapter_pattern[0] = 0u;
    g_class_id_len = 0u;
    g_class_id[0] = 0u;

    argc = tokenize_cmdline(g_io_buf, len);
    if (argc <= 1u) {
        return NO_ERROR;
    }

    opt = g_arg_buf[idx];
    if (opt[0] != '/' && opt[0] != '-') {
        g_cmd_error = ERROR_INVALID_DATA;
        g_stats[1]++;
        return ERROR_INVALID_DATA;
    }
    opt++;

    if (str_eq_ci_lit(opt, "debug")) {
        g_cmd_debug = 1u;
        g_cmd_verbose = 1u;
        idx++;
        if (idx >= argc) {
            return NO_ERROR;
        }
        opt = g_arg_buf[idx];
        if (opt[0] != '/' && opt[0] != '-') {
            g_cmd_error = ERROR_INVALID_DATA;
            g_stats[1]++;
            return ERROR_INVALID_DATA;
        }
        opt++;
    }

    {
        uint32_t rem = argc - idx;
        if (rem >= 2u) {
            g_adapter_pattern_len = copy_cstr(g_adapter_pattern, MAX_ARG_LEN,
                                              g_arg_buf[idx + 1u], g_arg_len[idx + 1u]);
        }
        if (rem == 3u) {
            g_class_id_len = copy_cstr(g_class_id, MAX_ARG_LEN,
                                       g_arg_buf[idx + 2u], g_arg_len[idx + 2u]);
        }

        if (opt[0] == '?') {
            g_cmd_action = IPCFG_CMD_HELP;
            g_cmd_error = ERROR_INVALID_COMMAND_LINE;
            return ERROR_INVALID_COMMAND_LINE;
        }
        if (str_eq_ci_lit(opt, "all")) {
            if (rem != 1u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_ALL;
            g_cmd_verbose = 1u;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "flushdns")) {
            if (rem != 1u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_FLUSHDNS;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "registerdns")) {
            if (rem != 1u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_REGISTERDNS;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "displaydns")) {
            if (rem != 1u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_DISPLAYDNS;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "renew")) {
            if (rem > 2u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_RENEW;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "release")) {
            if (rem > 2u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_RELEASE;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "showclassid")) {
            if (rem != 2u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_SHOWCLASSID;
            return NO_ERROR;
        }
        if (str_eq_ci_lit(opt, "setclassid")) {
            if (rem != 2u && rem != 3u) {
                g_cmd_error = ERROR_INVALID_DATA;
                g_stats[1]++;
                return ERROR_INVALID_DATA;
            }
            g_cmd_action = IPCFG_CMD_SETCLASSID;
            return NO_ERROR;
        }
    }

    g_cmd_error = ERROR_INVALID_DATA;
    g_stats[1]++;
    return ERROR_INVALID_DATA;
}

/* Format IPv4 address (network byte order) into g_io_buf */
WASM_EXPORT uint32_t ipconfig_format_ipv4(uint32_t ip_net) {
    io_reset();
    io_append_ipv4(ip_net);
    return g_io_len;
}

/* Format MAC bytes from g_scratch_a[0..len) into g_io_buf as XX-XX-... */
WASM_EXPORT uint32_t ipconfig_format_mac(uint32_t len) {
    io_reset();
    if (len > SCRATCH_BUF_CAP) {
        len = SCRATCH_BUF_CAP;
    }
    io_append_mac(g_scratch_a, len);
    return g_io_len;
}

/* Configure global NETWORK_INFO fields (strings read from g_scratch_a/b) */
WASM_EXPORT uint32_t ipconfig_set_globals(uint32_t node_type, uint32_t enable_routing,
                                          uint32_t enable_proxy, uint32_t host_len,
                                          uint32_t domain_len) {
    g_node_type = node_type;
    g_enable_routing = enable_routing ? 1u : 0u;
    g_enable_proxy = enable_proxy ? 1u : 0u;
    copy_cstr(g_host_name, MAX_NAME_LEN, g_scratch_a, host_len);
    copy_cstr(g_domain_name, MAX_NAME_LEN, g_scratch_b, domain_len);
    return 0u;
}

/* Allocate/initialize a new interface slot, returning index or 0xffffffff */
WASM_EXPORT uint32_t ipconfig_add_interface(uint32_t if_type, uint32_t media_disconnected,
                                            uint32_t enable_dhcp, uint32_t enable_autoconfig,
                                            uint32_t enable_nbt, uint32_t name_len,
                                            uint32_t desc_len) {
    uint32_t idx;
    struct if_entry *ife;
    if (g_n_interfaces >= MAX_INTERFACES) {
        return 0xffffffffu;
    }
    idx = g_n_interfaces++;
    ife = &g_ifs[idx];
    zero_bytes((uint8_t *)ife, (uint32_t)sizeof(struct if_entry));
    ife->if_type = if_type;
    ife->media_disconnected = media_disconnected ? 1u : 0u;
    ife->enable_dhcp = enable_dhcp ? 1u : 0u;
    ife->enable_autoconfig = enable_autoconfig ? 1u : 0u;
    ife->enable_nbt_over_tcpip = enable_nbt ? 1u : 0u;
    copy_cstr(ife->connection_name, MAX_NAME_LEN, g_scratch_a, name_len);
    copy_cstr(ife->friendly_name, MAX_NAME_LEN, g_scratch_b, desc_len);
    return idx;
}

WASM_EXPORT uint32_t ipconfig_set_if_ip(uint32_t idx, uint32_t ip_net, uint32_t mask_net,
                                        uint32_t autoconfig_active) {
    struct if_entry *ife;
    if (idx >= g_n_interfaces) {
        return ERROR_NOT_FOUND;
    }
    ife = &g_ifs[idx];
    if (ife->n_ips >= MAX_ADDRS) {
        return ERROR_MORE_DATA;
    }
    if (ife->n_ips == 0u) {
        ife->autoconfig_active = autoconfig_active ? 1u : 0u;
    }
    ife->ips[ife->n_ips] = ip_net;
    ife->masks[ife->n_ips] = mask_net;
    ife->n_ips++;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ipconfig_set_if_gateway(uint32_t idx, uint32_t gw_net) {
    struct if_entry *ife;
    if (idx >= g_n_interfaces) {
        return ERROR_NOT_FOUND;
    }
    ife = &g_ifs[idx];
    if (ife->n_routers >= MAX_ADDRS) {
        return ERROR_MORE_DATA;
    }
    ife->routers[ife->n_routers++] = gw_net;
    return NO_ERROR;
}

WASM_EXPORT uint32_t ipconfig_set_if_dhcp_dns_wins(uint32_t idx, uint32_t dhcp_server,
                                                   uint32_t dns_server, uint32_t wins_server) {
    struct if_entry *ife;
    if (idx >= g_n_interfaces) {
        return ERROR_NOT_FOUND;
    }
    ife = &g_ifs[idx];
    ife->dhcp_server = dhcp_server;
    if (dns_server != 0u && ife->n_dns < MAX_ADDRS) {
        ife->dns[ife->n_dns++] = dns_server;
    }
    if (wins_server != 0u && ife->n_wins < MAX_ADDRS) {
        ife->wins[ife->n_wins++] = wins_server;
    }
    return NO_ERROR;
}

WASM_EXPORT uint32_t ipconfig_set_if_mac(uint32_t idx, uint32_t len) {
    struct if_entry *ife;
    uint32_t i;
    if (idx >= g_n_interfaces) {
        return ERROR_NOT_FOUND;
    }
    ife = &g_ifs[idx];
    if (len > MAX_MAC_LEN) {
        len = MAX_MAC_LEN;
    }
    for (i = 0u; i < len; i++) {
        ife->mac[i] = g_scratch_a[i];
    }
    ife->mac_len = len;
    return NO_ERROR;
}

/* Format full or brief network configuration into g_io_buf */
WASM_EXPORT uint32_t ipconfig_format_network_info(uint32_t verbose, uint32_t debug) {
    uint32_t i;
    if (debug) {
        verbose = 1u;
    }
    io_reset();
    io_append_lit("\nWindows IP Configuration\n\n");

    if (verbose) {
        io_append_lit("        Host Name . . . . . . . . . . . . : ");
        io_append_cstr(g_host_name, MAX_NAME_LEN);
        io_append_lit("\n        Primary Dns Suffix  . . . . . . . : ");
        io_append_cstr(g_domain_name, MAX_NAME_LEN);
        io_append_lit("\n        Node Type . . . . . . . . . . . . : ");
        io_append_lit(node_type_label(g_node_type));
        io_append_lit("\n        IP Routing Enabled. . . . . . . . : ");
        io_append_lit(g_enable_routing ? "Yes\n" : "No\n");
        io_append_lit("        WINS Proxy Enabled. . . . . . . . : ");
        io_append_lit(g_enable_proxy ? "Yes\n" : "No\n");
        if (g_suffix_list[0] != 0u) {
            io_append_lit("        DNS Suffix Search List. . . . . . : ");
            io_append_cstr(g_suffix_list, MAX_NAME_LEN);
            io_append_lit("\n");
        }
    }

    for (i = 0u; i < g_n_interfaces; i++) {
        format_one_interface(&g_ifs[i], verbose, debug);
    }

    g_stats[3]++;
    return g_io_len;
}

/*
 * Check DHCP renew/release eligibility matching ipconfig.c DoRenew/DoRelease.
 * is_release: 0 = renew, 1 = release (checks IpAddress[0] == INADDR_ANY).
 * Pattern is taken from g_adapter_pattern (length g_adapter_pattern_len).
 * Returns MSG_* ID for the first outcome, or NO_ERROR if at least one adapter
 * is eligible.
 */
WASM_EXPORT uint32_t ipconfig_check_dhcp_action(uint32_t is_release) {
    uint32_t i;
    uint32_t find_count = 0u;
    uint32_t ok_count = 0u;
    uint32_t first_err_msg = MSG_NO_MATCH;

    for (i = 0u; i < g_n_interfaces; i++) {
        const struct if_entry *ife = &g_ifs[i];
        if (!interface_matches_pattern(ife, g_adapter_pattern, g_adapter_pattern_len)) {
            continue;
        }
        find_count++;
        if (!ife->enable_dhcp || ife->n_ips == 0u) {
            if (g_adapter_pattern_len > 0u) {
                if (first_err_msg == MSG_NO_MATCH) {
                    first_err_msg = MSG_OPERATION_ON_NONDHCP;
                }
            } else {
                find_count--;
            }
        } else if (ife->media_disconnected) {
            if (first_err_msg == MSG_NO_MATCH) {
                first_err_msg = MSG_MEDIA_SENSE;
            }
        } else if (is_release && ife->ips[0] == INADDR_ANY) {
            if (first_err_msg == MSG_NO_MATCH) {
                first_err_msg = MSG_ZERO_ADDRESS;
            }
        } else {
            ok_count++;
        }
    }

    if (ok_count > 0u) {
        g_stats[4] += ok_count;
        return NO_ERROR;
    }
    g_stats[5]++;
    if (find_count == 0u) {
        return MSG_NO_MATCH;
    }
    return first_err_msg;
}
