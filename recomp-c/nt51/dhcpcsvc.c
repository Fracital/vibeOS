/*
 * NT 5.1 (Windows XP SP1) dhcpcsvc.dll core ported to standalone wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/dhcpcsdk.h:
 *       Standard DHCP option IDs (OPTION_PAD..OPTION_END), API flags.
 *   - net/dhcp/inc/dhcp.h:
 *       DHCP_MESSAGE layout, DHCP_OPTION, DHCP_MAGIC_COOKIE_BYTE1..4,
 *       BOOT_REQUEST/BOOT_REPLY, DHCP_*_MESSAGE types, hardware types,
 *       ports (67/68), flags (DHCP_BROADCAST, DHCP_MBIT), message sizes.
 *   - net/dhcp/client/inc/dhcpdef.h:
 *       Retry/timer constants (ADDRESS_ALLOCATION_RETRY, RENEWAL_RETRY,
 *       DHCP_MAX_RETRIES, DHCP_EXPO_DELAY, MAX_RETRY_TIME, MIN_SLEEP_TIME,
 *       DHCP_MINIMUM_LEASE), autonet constants.
 *   - net/dhcp/client/dhcp/protocol.c:
 *       DhcpCalculateWaitTime, DhcpExtractFullOrLiteOptions,
 *       FormatDhcpDiscover, FormatDhcpRequest, FormatDhcpRelease,
 *       FormatDhcpDecline, FormatDhcpInform, state machine transitions.
 *   - net/dhcp/client/dhcp/dhcpmsg.c:
 *       Minimum packet padding (DHCP_MIN_SEND_RECV_PK_SIZE = 300),
 *       unicast vs broadcast destination selection relative to T2.
 *   - net/dhcp/client/dhcp/options.c:
 *       Static option pool add/find/delete/expiry management.
 *   - net/dhcp/client/dhcp/dhcpinit.c:
 *       CalculateTimeToSleep (T1/T2/LeaseExpires sleep and broadcast calc).
 *   - net/dhcp/client/dhcp/autonet.c:
 *       GrandHashing and reserved autonet subnet (169.254.255.0/24).
 *   - net/dhcp/client/nt/dhcp.c:
 *       T1/T2/LeaseExpires computation with default 1/2 and 7/8 rules
 *       and overflow clamping.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / NT types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t DHCP_IP_ADDRESS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 status codes ---- */

#define ERROR_SUCCESS               0u
#define ERROR_FILE_NOT_FOUND        2u
#define ERROR_ACCESS_DENIED         5u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_INVALID_DATA          13u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_BUFFER_OVERFLOW       111u
#define ERROR_SEM_TIMEOUT           121u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_MORE_DATA             234u
#define ERROR_NO_MORE_ITEMS         259u
#define ERROR_NO_SYSTEM_RESOURCES   1450u
#define ERROR_DHCP_ADDRESS_CONFLICT 20019u

/* ---- Constants from net/dhcp/inc/dhcp.h ---- */

#define DHCP_CLIENT_PORT            68u
#define DHCP_SERVR_PORT             67u
#define MADCAP_SERVER_PORT          2535u

#define BOOT_REQUEST                1u
#define BOOT_REPLY                  2u

#define HARDWARE_TYPE_NONE          0u
#define HARDWARE_TYPE_10MB_ETHERNET 1u
#define HARDWARE_TYPE_IEEE_802      6u
#define HARDWARE_ARCNET             7u
#define HARDWARE_PPP                8u
#define HARDWARE_1394               24u

#define DHCP_BROADCAST              0x8000u
#define DHCP_NO_BROADCAST           0x0000u
#define DHCP_MBIT                   0x4000u

#define DHCP_MAGIC_COOKIE_BYTE1     99u
#define DHCP_MAGIC_COOKIE_BYTE2     130u
#define DHCP_MAGIC_COOKIE_BYTE3     83u
#define DHCP_MAGIC_COOKIE_BYTE4     99u
#define DHCP_MAGIC_COOKIE           0x63825363u

#define DHCP_DISCOVER_MESSAGE       1u
#define DHCP_OFFER_MESSAGE          2u
#define DHCP_REQUEST_MESSAGE        3u
#define DHCP_DECLINE_MESSAGE        4u
#define DHCP_ACK_MESSAGE            5u
#define DHCP_NACK_MESSAGE           6u
#define DHCP_RELEASE_MESSAGE        7u
#define DHCP_INFORM_MESSAGE         8u

#define BOOT_SERVER_SIZE            64u
#define BOOT_FILE_SIZE              128u
#define DHCP_CHADDR_SIZE            16u
#define DHCP_MESSAGE_FIXED_PART_SIZE 236u
#define DHCP_MIN_SEND_RECV_PK_SIZE  300u
#define DHCP_MESSAGE_SIZE           576u
#define DHCP_SEND_MESSAGE_SIZE      1024u
#define DHCP_RECV_MESSAGE_SIZE      4096u

#define INFINIT_LEASE               0xFFFFFFFFu

/* ---- Standard options (public/sdk/inc/dhcpcsdk.h, net/dhcp/inc/dhcp.h) ---- */

#define OPTION_PAD                      0u
#define OPTION_SUBNET_MASK              1u
#define OPTION_TIME_OFFSET              2u
#define OPTION_ROUTER_ADDRESS           3u
#define OPTION_TIME_SERVERS             4u
#define OPTION_IEN116_NAME_SERVERS      5u
#define OPTION_DOMAIN_NAME_SERVERS      6u
#define OPTION_HOST_NAME                12u
#define OPTION_DOMAIN_NAME              15u
#define OPTION_MTU                      26u
#define OPTION_BROADCAST_ADDRESS        28u
#define OPTION_STATIC_ROUTES            33u
#define OPTION_VENDOR_SPEC_INFO         43u
#define OPTION_NETBIOS_NAME_SERVER      44u
#define OPTION_NETBIOS_NODE_TYPE        46u
#define OPTION_REQUESTED_ADDRESS        50u
#define OPTION_LEASE_TIME               51u
#define OPTION_OK_TO_OVERLAY            52u
#define OPTION_MESSAGE_TYPE             53u
#define OPTION_SERVER_IDENTIFIER        54u
#define OPTION_PARAMETER_REQUEST_LIST   55u
#define OPTION_MESSAGE                  56u
#define OPTION_MESSAGE_LENGTH           57u
#define OPTION_RENEWAL_TIME             58u
#define OPTION_REBIND_TIME              59u
#define OPTION_CLIENT_CLASS_INFO        60u
#define OPTION_CLIENT_ID                61u
#define OPTION_TFTP_SERVER_NAME         66u
#define OPTION_BOOTFILE_NAME            67u
#define OPTION_USER_CLASS               77u
#define OPTION_DYNDNS_BOTH              81u
#define OPTION_IETF_AUTOCONF            116u
#define OPTION_CLASSLESS_ROUTES         249u
#define OPTION_MSFT_CONTINUED           250u
#define OPTION_MSFT_AUTOCONF            251u
#define OPTION_END                      255u

/* ---- Timers & retries (net/dhcp/client/inc/dhcpdef.h) ---- */

#define ADDRESS_ALLOCATION_RETRY        300u
#define EASYNET_ALLOCATION_RETRY        300u
#define RENEWAL_RETRY                   600u
#define DHCP_MAX_RETRIES                4u
#define DHCP_ACCEPT_RETRIES             2u
#define DHCP_MAX_RENEW_RETRIES          3u
#define ADDRESS_CONFLICT_RETRY          10u
#define DHCP_EXPO_DELAY                 4u
#define MAX_RETRY_TIME                  3600u
#define MIN_SLEEP_TIME                  5u
#define DHCP_MINIMUM_LEASE              3600u
#define WAIT_FOR_RESPONSE_TIME          5u
#define DHCP_RAND_MAX                   32767u

/* Autonet constants (169.254.0.0/16, reserved 169.254.255.0/24) */
#define AUTONET_DEFAULT_SUBNET_NET      0x0000FEA9u /* 169.254.0.0 LE net order */
#define AUTONET_DEFAULT_MASK_NET        0x0000FFFFu /* 255.255.0.0 LE net order */
#define AUTONET_RESERVED_SUBNET_NET     0x00FFFEA9u /* 169.254.255.0 LE net order */
#define AUTONET_RESERVED_MASK_NET       0x00FFFFFFu /* 255.255.255.0 LE net order */

/* ---- Lease state machine states ---- */

#define DHCP_STATE_INIT                 0u
#define DHCP_STATE_SELECTING            1u
#define DHCP_STATE_REQUESTING           2u
#define DHCP_STATE_BOUND                3u
#define DHCP_STATE_RENEWING             4u
#define DHCP_STATE_REBINDING            5u
#define DHCP_STATE_INIT_REBOOT          6u
#define DHCP_STATE_REBOOTING            7u
#define DHCP_STATE_AUTONET              8u
#define DHCP_STATE_DECLINING            9u
#define DHCP_STATE_RELEASING            10u

/* ---- Limits for static pools ---- */

#define MAX_OPTION_DATA_LEN             255u
#define MAX_POOL_OPTIONS                64u
#define MAX_PARSED_IPS                  8u
#define MAX_DOMAIN_LEN                  256u
#define MAX_MSG_LEN                     128u
#define MAX_DHCP_CONTEXTS               8u
#define SCRATCH_BUF_SIZE                8192u
#define PACKET_BUF_SIZE                 1024u

/* ---- Flat structs exposed to C/JS callers ---- */

typedef struct {
    DWORD op;
    DWORD htype;
    DWORD hlen;
    DWORD hops;
    DWORD xid;
    DWORD secs;
    DWORD flags;
    DWORD ciaddr;
    DWORD yiaddr;
    DWORD siaddr;
    DWORD giaddr;
    BYTE  chaddr[DHCP_CHADDR_SIZE];
    DWORD has_magic_cookie;
    DWORD options_offset;
    DWORD options_len;
} DHCP_HEADER_INFO;

typedef struct {
    DWORD has_message_type;
    DWORD message_type;
    DWORD has_subnet_mask;
    DWORD subnet_mask;
    DWORD has_lease_time;
    DWORD lease_time;        /* host byte order seconds */
    DWORD has_t1_time;
    DWORD t1_time;           /* host byte order seconds */
    DWORD has_t2_time;
    DWORD t2_time;           /* host byte order seconds */
    DWORD has_server_id;
    DWORD server_id;
    DWORD has_requested_ip;
    DWORD requested_ip;
    DWORD has_broadcast_addr;
    DWORD broadcast_addr;
    DWORD has_autoconf;
    DWORD autoconf_option;
    DWORD has_mtu;
    DWORD mtu;
    DWORD n_gateways;
    DWORD gateways[MAX_PARSED_IPS];
    DWORD n_dns_servers;
    DWORD dns_servers[MAX_PARSED_IPS];
    DWORD n_wins_servers;
    DWORD wins_servers[MAX_PARSED_IPS];
    DWORD domain_name_len;
    BYTE  domain_name[MAX_DOMAIN_LEN];
    DWORD host_name_len;
    BYTE  host_name[MAX_DOMAIN_LEN];
    DWORD server_msg_len;
    BYTE  server_msg[MAX_MSG_LEN];
} DHCP_PARSED_OPTIONS;

typedef struct {
    BOOL  used;
    DWORD option_id;
    BOOL  is_vendor;
    DWORD server_id;
    DWORD expiry_time;
    DWORD data_len;
    BYTE  data[MAX_OPTION_DATA_LEN];
} DHCP_OPT_ENTRY;

typedef struct {
    BOOL  used;
    DWORD state;
    BYTE  hw_type;
    BYTE  hw_len;
    BYTE  hw_addr[DHCP_CHADDR_SIZE];
    DWORD xid;
    DWORD ip_address;
    DWORD subnet_mask;
    DWORD server_address;
    DWORD desired_ip;
    DWORD nacked_ip;
    DWORD lease_time;
    DWORD lease_obtained;
    DWORD t1_time;
    DWORD t2_time;
    DWORD lease_expires;
    DWORD retries;
    DWORD next_retry_time;
    DWORD last_state_time;
    BOOL  broadcast_flag;
    BOOL  autonet_enabled;
    DWORD autonet_seed;
    DWORD n_gateways;
    DWORD gateways[MAX_PARSED_IPS];
    DWORD n_dns_servers;
    DWORD dns_servers[MAX_PARSED_IPS];
    DWORD domain_name_len;
    BYTE  domain_name[MAX_DOMAIN_LEN];
} DHCP_LEASE_CONTEXT;

/* ---- Static module state ---- */

static BYTE g_scratch[SCRATCH_BUF_SIZE];
static DWORD g_scratch_used = 0u;
static BYTE g_pkt_buf[PACKET_BUF_SIZE];

static DHCP_OPT_ENTRY g_opt_pool[MAX_POOL_OPTIONS];
static DHCP_LEASE_CONTEXT g_ctx_pool[MAX_DHCP_CONTEXTS];
static DWORD g_rand_seed = 0x51A7C0DEu;
static BOOL g_api_initialized = FALSE;

/* ---- Freestanding helpers ---- */

static void my_memset(void *dst, BYTE val, DWORD len) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = val;
    }
}

static void my_memcpy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static int my_memcmp(const void *a, const void *b, DWORD len) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static DWORD read_be16(const BYTE *p) {
    return ((DWORD)p[0] << 8) | (DWORD)p[1];
}

static DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

static void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static DWORD read_raw32(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

static void write_raw32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static DWORD dhcp_rand15(void) {
    /* LCG from NT 5.1 net/dhcp/client/dhcp/autonet.c */
    g_rand_seed = g_rand_seed * 1103515245u + 12345u;
    return (g_rand_seed >> 16) & DHCP_RAND_MAX;
}

static DHCP_LEASE_CONTEXT *get_ctx(DWORD handle) {
    if (handle == 0u || handle > MAX_DHCP_CONTEXTS) {
        return NULL;
    }
    if (!g_ctx_pool[handle - 1u].used) {
        return NULL;
    }
    return &g_ctx_pool[handle - 1u];
}

/* ---- Byte-order helpers ---- */

WASM_EXPORT
WORD DhcpHtons(WORD v) {
    return (WORD)(((v & 0x00FFu) << 8) | ((v & 0xFF00u) >> 8));
}

WASM_EXPORT
WORD DhcpNtohs(WORD v) {
    return DhcpHtons(v);
}

WASM_EXPORT
DWORD DhcpHtonl(DWORD v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0xFF000000u) >> 24);
}

WASM_EXPORT
DWORD DhcpNtohl(DWORD v) {
    return DhcpHtonl(v);
}

/* ---- Scratch buffer & lifecycle helpers ---- */

WASM_EXPORT
DWORD DhcpWasmGetScratchPtr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT
DWORD DhcpWasmGetScratchSize(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT
DWORD DhcpWasmGetPacketBufPtr(void) {
    return (DWORD)(uintptr_t)g_pkt_buf;
}

WASM_EXPORT
DWORD DhcpWasmGetPacketBufSize(void) {
    return PACKET_BUF_SIZE;
}

WASM_EXPORT
void DhcpWasmResetScratch(void) {
    g_scratch_used = 0u;
}

WASM_EXPORT
DWORD DhcpWasmAlloc(DWORD size) {
    DWORD aligned;
    DWORD ptr;
    if (size == 0u) {
        return 0u;
    }
    aligned = (size + 3u) & ~3u;
    if (aligned < size || g_scratch_used + aligned > SCRATCH_BUF_SIZE) {
        return 0u;
    }
    ptr = (DWORD)(uintptr_t)(g_scratch + g_scratch_used);
    g_scratch_used += aligned;
    return ptr;
}

WASM_EXPORT
DWORD DhcpCApiInitialize(DWORD *Version) {
    g_api_initialized = TRUE;
    if (Version != NULL) {
        *Version = 2u; /* DHCPCSDK API version 2 on NT 5.1 */
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
void DhcpCApiCleanup(void) {
    g_api_initialized = FALSE;
}

WASM_EXPORT
void DhcpSeedRandom(DWORD seed) {
    g_rand_seed = seed;
}

WASM_EXPORT
DWORD DhcpGenerateXid(void) {
    DWORD hi = dhcp_rand15();
    DWORD lo = dhcp_rand15();
    DWORD xid = (hi << 16) ^ (lo << 1) ^ 0x1u;
    return xid;
}

/* ---- IPv4 / Autonet helpers (autonet.c) ---- */

WASM_EXPORT
DWORD DhcpDefaultSubnetMask(DWORD ip_net_order) {
    BYTE first = (BYTE)(ip_net_order & 0xFFu);
    if (first < 128u) {
        return 0x000000FFu; /* 255.0.0.0 */
    }
    if (first < 192u) {
        return 0x0000FFFFu; /* 255.255.0.0 */
    }
    if (first < 224u) {
        return 0x00FFFFFFu; /* 255.255.255.0 */
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT
BOOL DhcpIsReservedAutonet(DWORD ip_net_order) {
    return ((ip_net_order & AUTONET_RESERVED_MASK_NET) == AUTONET_RESERVED_SUBNET_NET)
        ? TRUE : FALSE;
}

WASM_EXPORT
DWORD DhcpGrandHashing(
    const BYTE *hw_addr,
    DWORD hw_len,
    DWORD *seed,
    DWORD mask_net,
    DWORD subnet_net
) {
    DWORD s;
    DWORD hash;
    DWORD shift;
    DWORD i;

    if (seed == NULL) {
        return 0u;
    }
    s = *seed;
    if (hw_addr != NULL) {
        for (i = 0u; i < hw_len; i++) {
            s += (DWORD)hw_addr[i];
        }
    }

    s = s * 1103515245u + 12345u;
    hash = (s >> 16) << 16;
    s = s * 1103515245u + 12345u;
    hash += (s >> 16);
    *seed = s;

    shift = hash % 4u;
    if (hw_addr != NULL) {
        for (i = 0u; i < hw_len; i++) {
            hash += ((DWORD)hw_addr[i]) << (8u * shift);
            shift = (shift + 1u) % 4u;
        }
    }

    return (hash & ~mask_net) | subnet_net;
}

/* ---- Magic cookie & TLV options encoding ---- */

WASM_EXPORT
BOOL DhcpCheckMagicCookie(const BYTE *buf, DWORD buf_len) {
    if (buf == NULL || buf_len < 4u) {
        return FALSE;
    }
    if (buf[0] != DHCP_MAGIC_COOKIE_BYTE1 ||
        buf[1] != DHCP_MAGIC_COOKIE_BYTE2 ||
        buf[2] != DHCP_MAGIC_COOKIE_BYTE3 ||
        buf[3] != DHCP_MAGIC_COOKIE_BYTE4) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
DWORD DhcpAppendMagicCookie(BYTE *buf, DWORD buf_len) {
    if (buf == NULL || buf_len < 4u) {
        return 0u;
    }
    buf[0] = DHCP_MAGIC_COOKIE_BYTE1;
    buf[1] = DHCP_MAGIC_COOKIE_BYTE2;
    buf[2] = DHCP_MAGIC_COOKIE_BYTE3;
    buf[3] = DHCP_MAGIC_COOKIE_BYTE4;
    return 4u;
}

WASM_EXPORT
DWORD DhcpAppendOption(
    BYTE *opt_buf,
    DWORD offset,
    DWORD buf_len,
    BYTE opt_type,
    const BYTE *data,
    BYTE data_len
) {
    if (opt_buf == NULL || offset >= buf_len) {
        return 0u;
    }
    if (opt_type == OPTION_PAD || opt_type == OPTION_END) {
        opt_buf[offset] = opt_type;
        return offset + 1u;
    }
    if (data_len > 0u && data == NULL) {
        return 0u;
    }
    if (offset + 2u + (DWORD)data_len > buf_len) {
        return 0u;
    }
    opt_buf[offset] = opt_type;
    opt_buf[offset + 1u] = data_len;
    if (data_len > 0u) {
        my_memcpy(opt_buf + offset + 2u, data, (DWORD)data_len);
    }
    return offset + 2u + (DWORD)data_len;
}

WASM_EXPORT
DWORD DhcpAppendEndOption(BYTE *opt_buf, DWORD offset, DWORD buf_len) {
    return DhcpAppendOption(opt_buf, offset, buf_len, OPTION_END, NULL, 0u);
}

WASM_EXPORT
DWORD DhcpAppendClientIDOption(
    BYTE *opt_buf,
    DWORD offset,
    DWORD buf_len,
    BYTE hw_type,
    const BYTE *hw_addr,
    BYTE hw_len
) {
    BYTE cid[1u + DHCP_CHADDR_SIZE];
    if (hw_addr == NULL || hw_len == 0u || hw_len > DHCP_CHADDR_SIZE) {
        return 0u;
    }
    cid[0] = hw_type;
    my_memcpy(cid + 1u, hw_addr, (DWORD)hw_len);
    return DhcpAppendOption(
        opt_buf,
        offset,
        buf_len,
        OPTION_CLIENT_ID,
        cid,
        (BYTE)(1u + hw_len)
    );
}

static DWORD append_ip_option(
    BYTE *pkt,
    DWORD offset,
    DWORD pkt_cap,
    BYTE opt_code,
    DWORD ip_net_order
) {
    BYTE raw[4];
    write_raw32(raw, ip_net_order);
    return DhcpAppendOption(pkt, offset, pkt_cap, opt_code, raw, 4u);
}

static DWORD append_u32_be_option(
    BYTE *pkt,
    DWORD offset,
    DWORD pkt_cap,
    BYTE opt_code,
    DWORD value_host_order
) {
    BYTE raw[4];
    write_be32(raw, value_host_order);
    return DhcpAppendOption(pkt, offset, pkt_cap, opt_code, raw, 4u);
}

/* ---- Message header pack/parse ---- */

WASM_EXPORT
DWORD DhcpPackHeader(
    BYTE *pkt,
    DWORD pkt_cap,
    BYTE op,
    BYTE htype,
    BYTE hlen,
    BYTE hops,
    DWORD xid,
    WORD secs,
    WORD flags,
    DWORD ciaddr,
    DWORD yiaddr,
    DWORD siaddr,
    DWORD giaddr,
    const BYTE *chaddr
) {
    if (pkt == NULL || pkt_cap < DHCP_MESSAGE_FIXED_PART_SIZE) {
        return 0u;
    }
    if (hlen > DHCP_CHADDR_SIZE) {
        return 0u;
    }
    my_memset(pkt, 0u, DHCP_MESSAGE_FIXED_PART_SIZE);
    pkt[0] = op;
    pkt[1] = htype;
    pkt[2] = hlen;
    pkt[3] = hops;
    write_be32(pkt + 4u, xid);
    write_be16(pkt + 8u, secs);
    write_be16(pkt + 10u, flags);
    write_raw32(pkt + 12u, ciaddr);
    write_raw32(pkt + 16u, yiaddr);
    write_raw32(pkt + 20u, siaddr);
    write_raw32(pkt + 24u, giaddr);
    if (chaddr != NULL && hlen > 0u) {
        my_memcpy(pkt + 28u, chaddr, (DWORD)hlen);
    }
    return DHCP_MESSAGE_FIXED_PART_SIZE;
}

WASM_EXPORT
DWORD DhcpParseHeader(
    const BYTE *pkt,
    DWORD pkt_len,
    DHCP_HEADER_INFO *out
) {
    DWORD hlen;
    if (pkt == NULL || out == NULL || pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE) {
        return ERROR_INVALID_DATA;
    }
    my_memset(out, 0u, (DWORD)sizeof(*out));
    out->op = (DWORD)pkt[0];
    out->htype = (DWORD)pkt[1];
    hlen = (DWORD)pkt[2];
    if (hlen > DHCP_CHADDR_SIZE) {
        return ERROR_INVALID_DATA;
    }
    out->hlen = hlen;
    out->hops = (DWORD)pkt[3];
    out->xid = read_be32(pkt + 4u);
    out->secs = read_be16(pkt + 8u);
    out->flags = read_be16(pkt + 10u);
    out->ciaddr = read_raw32(pkt + 12u);
    out->yiaddr = read_raw32(pkt + 16u);
    out->siaddr = read_raw32(pkt + 20u);
    out->giaddr = read_raw32(pkt + 24u);
    my_memcpy(out->chaddr, pkt + 28u, DHCP_CHADDR_SIZE);

    if (pkt_len >= DHCP_MESSAGE_FIXED_PART_SIZE + 4u &&
        DhcpCheckMagicCookie(pkt + DHCP_MESSAGE_FIXED_PART_SIZE, pkt_len - DHCP_MESSAGE_FIXED_PART_SIZE)) {
        out->has_magic_cookie = 1u;
        out->options_offset = DHCP_MESSAGE_FIXED_PART_SIZE + 4u;
        out->options_len = pkt_len - out->options_offset;
    }
    return ERROR_SUCCESS;
}

/* ---- Option lookup & full parser (protocol.c DhcpExtractFullOrLiteOptions) ---- */

WASM_EXPORT
DWORD DhcpFindOptionInPacket(
    const BYTE *pkt,
    DWORD pkt_len,
    BYTE opt_code,
    BYTE *out_data,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD pos;
    DWORD copied;
    DWORD total_len;
    BYTE code;
    BYTE len;

    if (out_len != NULL) {
        *out_len = 0u;
    }
    if (pkt == NULL || pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE + 4u) {
        return ERROR_INVALID_DATA;
    }
    if (!DhcpCheckMagicCookie(pkt + DHCP_MESSAGE_FIXED_PART_SIZE, pkt_len - DHCP_MESSAGE_FIXED_PART_SIZE)) {
        return ERROR_INVALID_DATA;
    }

    pos = DHCP_MESSAGE_FIXED_PART_SIZE + 4u;
    while (pos < pkt_len) {
        code = pkt[pos];
        if (code == OPTION_END) {
            break;
        }
        if (code == OPTION_PAD) {
            pos++;
            continue;
        }
        if (pos + 2u > pkt_len) {
            break;
        }
        len = pkt[pos + 1u];
        if (pos + 2u + (DWORD)len > pkt_len) {
            break;
        }
        if (code == opt_code) {
            total_len = (DWORD)len;
            copied = 0u;
            if (out_data != NULL && out_cap > 0u) {
                DWORD n = total_len;
                if (n > out_cap) {
                    n = out_cap;
                }
                my_memcpy(out_data, pkt + pos + 2u, n);
                copied = n;
            }
            pos += 2u + (DWORD)len;
            /* Concatenate NT 5.1 OPTION_MSFT_CONTINUED (250) segments. */
            while (pos + 2u <= pkt_len && pkt[pos] == OPTION_MSFT_CONTINUED) {
                BYTE cont_len = pkt[pos + 1u];
                if (pos + 2u + (DWORD)cont_len > pkt_len) {
                    break;
                }
                if (out_data != NULL && copied < out_cap) {
                    DWORD avail = out_cap - copied;
                    DWORD n = (DWORD)cont_len;
                    if (n > avail) {
                        n = avail;
                    }
                    my_memcpy(out_data + copied, pkt + pos + 2u, n);
                    copied += n;
                }
                total_len += (DWORD)cont_len;
                pos += 2u + (DWORD)cont_len;
            }
            if (out_len != NULL) {
                *out_len = total_len;
            }
            if (out_data != NULL && out_cap < total_len) {
                return ERROR_MORE_DATA;
            }
            return ERROR_SUCCESS;
        }
        pos += 2u + (DWORD)len;
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT
DWORD DhcpParseOptions(
    const BYTE *pkt,
    DWORD pkt_len,
    DHCP_PARSED_OPTIONS *out
) {
    DWORD pos;
    BYTE code;
    BYTE len;
    const BYTE *val;
    DWORD i;
    DWORD count;

    if (pkt == NULL || out == NULL || pkt_len < DHCP_MESSAGE_FIXED_PART_SIZE + 4u) {
        return ERROR_INVALID_DATA;
    }
    if (!DhcpCheckMagicCookie(pkt + DHCP_MESSAGE_FIXED_PART_SIZE, pkt_len - DHCP_MESSAGE_FIXED_PART_SIZE)) {
        return ERROR_INVALID_DATA;
    }

    my_memset(out, 0u, (DWORD)sizeof(*out));
    pos = DHCP_MESSAGE_FIXED_PART_SIZE + 4u;

    while (pos < pkt_len) {
        code = pkt[pos];
        if (code == OPTION_END) {
            break;
        }
        if (code == OPTION_PAD) {
            pos++;
            continue;
        }
        if (pos + 2u > pkt_len) {
            break;
        }
        len = pkt[pos + 1u];
        if (pos + 2u + (DWORD)len > pkt_len) {
            break;
        }
        val = pkt + pos + 2u;

        switch (code) {
        case OPTION_MESSAGE_TYPE:
            if (len != 1u) {
                return ERROR_INVALID_DATA;
            }
            out->has_message_type = 1u;
            out->message_type = (DWORD)val[0];
            break;
        case OPTION_SUBNET_MASK:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_subnet_mask = 1u;
            out->subnet_mask = read_raw32(val);
            break;
        case OPTION_LEASE_TIME:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_lease_time = 1u;
            out->lease_time = read_be32(val);
            break;
        case OPTION_RENEWAL_TIME:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_t1_time = 1u;
            out->t1_time = read_be32(val);
            break;
        case OPTION_REBIND_TIME:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_t2_time = 1u;
            out->t2_time = read_be32(val);
            break;
        case OPTION_SERVER_IDENTIFIER:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_server_id = 1u;
            out->server_id = read_raw32(val);
            break;
        case OPTION_REQUESTED_ADDRESS:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_requested_ip = 1u;
            out->requested_ip = read_raw32(val);
            break;
        case OPTION_BROADCAST_ADDRESS:
            if (len != 4u) {
                return ERROR_INVALID_DATA;
            }
            out->has_broadcast_addr = 1u;
            out->broadcast_addr = read_raw32(val);
            break;
        case OPTION_MTU:
            if (len == 2u) {
                out->has_mtu = 1u;
                out->mtu = read_be16(val);
            }
            break;
        case OPTION_MSFT_AUTOCONF:
        case OPTION_IETF_AUTOCONF:
            if (len != 1u) {
                return ERROR_INVALID_DATA;
            }
            out->has_autoconf = 1u;
            out->autoconf_option = (DWORD)val[0];
            break;
        case OPTION_ROUTER_ADDRESS:
            if (len < 4u || (len % 4u) != 0u) {
                return ERROR_INVALID_DATA;
            }
            count = (DWORD)len / 4u;
            if (count > MAX_PARSED_IPS) {
                count = MAX_PARSED_IPS;
            }
            for (i = 0u; i < count; i++) {
                out->gateways[i] = read_raw32(val + i * 4u);
            }
            out->n_gateways = count;
            break;
        case OPTION_DOMAIN_NAME_SERVERS:
            if (len < 4u || (len % 4u) != 0u) {
                return ERROR_INVALID_DATA;
            }
            count = (DWORD)len / 4u;
            if (count > MAX_PARSED_IPS) {
                count = MAX_PARSED_IPS;
            }
            for (i = 0u; i < count; i++) {
                out->dns_servers[i] = read_raw32(val + i * 4u);
            }
            out->n_dns_servers = count;
            break;
        case OPTION_NETBIOS_NAME_SERVER:
            if (len >= 4u && (len % 4u) == 0u) {
                count = (DWORD)len / 4u;
                if (count > MAX_PARSED_IPS) {
                    count = MAX_PARSED_IPS;
                }
                for (i = 0u; i < count; i++) {
                    out->wins_servers[i] = read_raw32(val + i * 4u);
                }
                out->n_wins_servers = count;
            }
            break;
        case OPTION_DOMAIN_NAME:
            if (len == 0u) {
                return ERROR_INVALID_DATA;
            }
            count = (DWORD)len;
            if (count >= MAX_DOMAIN_LEN) {
                count = MAX_DOMAIN_LEN - 1u;
            }
            my_memcpy(out->domain_name, val, count);
            out->domain_name[count] = 0u;
            out->domain_name_len = count;
            break;
        case OPTION_HOST_NAME:
            if (len > 0u) {
                count = (DWORD)len;
                if (count >= MAX_DOMAIN_LEN) {
                    count = MAX_DOMAIN_LEN - 1u;
                }
                my_memcpy(out->host_name, val, count);
                out->host_name[count] = 0u;
                out->host_name_len = count;
            }
            break;
        case OPTION_MESSAGE:
            if (len > 0u) {
                count = (DWORD)len;
                if (count >= MAX_MSG_LEN) {
                    count = MAX_MSG_LEN - 1u;
                }
                my_memcpy(out->server_msg, val, count);
                out->server_msg[count] = 0u;
                out->server_msg_len = count;
            }
            break;
        default:
            break;
        }

        pos += 2u + (DWORD)len;
    }

    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpGetOptionByte(const BYTE *pkt, DWORD pkt_len, BYTE opt_code, BYTE *out_val) {
    BYTE buf[1];
    DWORD len = 0u;
    DWORD err;
    if (out_val == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    err = DhcpFindOptionInPacket(pkt, pkt_len, opt_code, buf, 1u, &len);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (len != 1u) {
        return ERROR_INVALID_DATA;
    }
    *out_val = buf[0];
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpGetOptionIp(const BYTE *pkt, DWORD pkt_len, BYTE opt_code, DWORD *out_ip) {
    BYTE buf[4];
    DWORD len = 0u;
    DWORD err;
    if (out_ip == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    err = DhcpFindOptionInPacket(pkt, pkt_len, opt_code, buf, 4u, &len);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (len != 4u) {
        return ERROR_INVALID_DATA;
    }
    *out_ip = read_raw32(buf);
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpGetOptionDword(const BYTE *pkt, DWORD pkt_len, BYTE opt_code, DWORD *out_val) {
    BYTE buf[4];
    DWORD len = 0u;
    DWORD err;
    if (out_val == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    err = DhcpFindOptionInPacket(pkt, pkt_len, opt_code, buf, 4u, &len);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (len != 4u) {
        return ERROR_INVALID_DATA;
    }
    *out_val = read_be32(buf);
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpGetOptionIpList(
    const BYTE *pkt,
    DWORD pkt_len,
    BYTE opt_code,
    DWORD *out_ips,
    DWORD max_ips,
    DWORD *out_count
) {
    BYTE buf[MAX_OPTION_DATA_LEN];
    DWORD len = 0u;
    DWORD err;
    DWORD count;
    DWORD i;

    if (out_count != NULL) {
        *out_count = 0u;
    }
    err = DhcpFindOptionInPacket(pkt, pkt_len, opt_code, buf, MAX_OPTION_DATA_LEN, &len);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (len < 4u || (len % 4u) != 0u) {
        return ERROR_INVALID_DATA;
    }
    count = len / 4u;
    if (out_count != NULL) {
        *out_count = count;
    }
    if (out_ips == NULL || max_ips == 0u) {
        return ERROR_SUCCESS;
    }
    if (count > max_ips) {
        count = max_ips;
    }
    for (i = 0u; i < count; i++) {
        out_ips[i] = read_raw32(buf + i * 4u);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpGetSubnetMask(const BYTE *pkt, DWORD pkt_len, DWORD *out_mask) {
    return DhcpGetOptionIp(pkt, pkt_len, OPTION_SUBNET_MASK, out_mask);
}

WASM_EXPORT
DWORD DhcpGetGatewayList(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_ips,
    DWORD max_ips,
    DWORD *out_count
) {
    return DhcpGetOptionIpList(pkt, pkt_len, OPTION_ROUTER_ADDRESS, out_ips, max_ips, out_count);
}

WASM_EXPORT
DWORD DhcpGetDnsServerList(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_ips,
    DWORD max_ips,
    DWORD *out_count
) {
    return DhcpGetOptionIpList(pkt, pkt_len, OPTION_DOMAIN_NAME_SERVERS, out_ips, max_ips, out_count);
}

WASM_EXPORT
DWORD DhcpGetDomainName(
    const BYTE *pkt,
    DWORD pkt_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    return DhcpFindOptionInPacket(pkt, pkt_len, OPTION_DOMAIN_NAME, out_buf, out_cap, out_len);
}

/* ---- Packet builders (protocol.c FormatDhcp*) ---- */

static DWORD pad_to_min_dhcp_size(BYTE *pkt, DWORD pos, DWORD pkt_cap) {
    if (pos == 0u) {
        return 0u;
    }
    if (pos < DHCP_MIN_SEND_RECV_PK_SIZE) {
        if (pkt_cap < DHCP_MIN_SEND_RECV_PK_SIZE) {
            return pos;
        }
        my_memset(pkt + pos, 0u, DHCP_MIN_SEND_RECV_PK_SIZE - pos);
        return DHCP_MIN_SEND_RECV_PK_SIZE;
    }
    return pos;
}

WASM_EXPORT
DWORD DhcpFormatDiscover(
    BYTE *pkt,
    DWORD pkt_cap,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD xid,
    WORD secs,
    BOOL broadcast,
    const BYTE *param_req_list,
    BYTE param_req_len,
    const BYTE *hostname,
    BYTE hostname_len,
    DWORD requested_ip,
    const BYTE *class_id,
    BYTE class_id_len
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_DISCOVER_MESSAGE;
    WORD flags = broadcast ? (WORD)DHCP_BROADCAST : (WORD)DHCP_NO_BROADCAST;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REQUEST, htype, chaddr_len, 0u,
        xid, secs, flags,
        0u, 0u, 0u, 0u,
        chaddr
    );
    if (pos == 0u) {
        return 0u;
    }
    if (pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;

    if (chaddr != NULL && chaddr_len > 0u) {
        pos = DhcpAppendClientIDOption(pkt, pos, pkt_cap, htype, chaddr, chaddr_len);
        if (pos == 0u) return 0u;
    }
    if (requested_ip != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_REQUESTED_ADDRESS, requested_ip);
        if (pos == 0u) return 0u;
    }
    if (hostname != NULL && hostname_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_HOST_NAME, hostname, hostname_len);
        if (pos == 0u) return 0u;
    }
    if (class_id != NULL && class_id_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_USER_CLASS, class_id, class_id_len);
        if (pos == 0u) return 0u;
    }
    if (param_req_list != NULL && param_req_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_PARAMETER_REQUEST_LIST, param_req_list, param_req_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatOffer(
    BYTE *pkt,
    DWORD pkt_cap,
    DWORD xid,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    WORD flags,
    DWORD yiaddr,
    DWORD server_id,
    DWORD subnet_mask,
    DWORD lease_time,
    DWORD router,
    DWORD dns,
    DWORD t1,
    DWORD t2
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_OFFER_MESSAGE;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REPLY, htype, chaddr_len, 0u,
        xid, 0u, flags,
        0u, yiaddr, server_id, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
    if (pos == 0u) return 0u;
    if (subnet_mask != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SUBNET_MASK, subnet_mask);
        if (pos == 0u) return 0u;
    }
    if (lease_time != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_LEASE_TIME, lease_time);
        if (pos == 0u) return 0u;
    }
    if (t1 != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_RENEWAL_TIME, t1);
        if (pos == 0u) return 0u;
    }
    if (t2 != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_REBIND_TIME, t2);
        if (pos == 0u) return 0u;
    }
    if (router != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_ROUTER_ADDRESS, router);
        if (pos == 0u) return 0u;
    }
    if (dns != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_DOMAIN_NAME_SERVERS, dns);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatRequest(
    BYTE *pkt,
    DWORD pkt_cap,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD xid,
    WORD secs,
    BOOL use_ciaddr,
    DWORD ciaddr,
    DWORD requested_ip,
    DWORD server_id,
    BOOL broadcast,
    const BYTE *param_req_list,
    BYTE param_req_len,
    const BYTE *hostname,
    BYTE hostname_len
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_REQUEST_MESSAGE;
    WORD flags = (!use_ciaddr && broadcast) ? (WORD)DHCP_BROADCAST : (WORD)DHCP_NO_BROADCAST;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REQUEST, htype, chaddr_len, 0u,
        xid, secs, flags,
        use_ciaddr ? ciaddr : 0u,
        0u, 0u, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;

    if (chaddr != NULL && chaddr_len > 0u) {
        pos = DhcpAppendClientIDOption(pkt, pos, pkt_cap, htype, chaddr, chaddr_len);
        if (pos == 0u) return 0u;
    }
    if (!use_ciaddr && requested_ip != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_REQUESTED_ADDRESS, requested_ip);
        if (pos == 0u) return 0u;
    }
    if (!use_ciaddr && server_id != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
        if (pos == 0u) return 0u;
    }
    if (hostname != NULL && hostname_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_HOST_NAME, hostname, hostname_len);
        if (pos == 0u) return 0u;
    }
    if (param_req_list != NULL && param_req_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_PARAMETER_REQUEST_LIST, param_req_list, param_req_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatAck(
    BYTE *pkt,
    DWORD pkt_cap,
    DWORD xid,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    WORD flags,
    DWORD ciaddr,
    DWORD yiaddr,
    DWORD server_id,
    DWORD subnet_mask,
    DWORD lease_time,
    DWORD t1,
    DWORD t2,
    const DWORD *routers,
    DWORD n_routers,
    const DWORD *dns_servers,
    DWORD n_dns,
    const BYTE *domain_name,
    BYTE domain_len
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_ACK_MESSAGE;
    BYTE ip_list_buf[MAX_PARSED_IPS * 4u];
    DWORD i;
    DWORD count;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REPLY, htype, chaddr_len, 0u,
        xid, 0u, flags,
        ciaddr, yiaddr, server_id, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
    if (pos == 0u) return 0u;
    if (subnet_mask != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SUBNET_MASK, subnet_mask);
        if (pos == 0u) return 0u;
    }
    if (lease_time != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_LEASE_TIME, lease_time);
        if (pos == 0u) return 0u;
    }
    if (t1 != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_RENEWAL_TIME, t1);
        if (pos == 0u) return 0u;
    }
    if (t2 != 0u) {
        pos = append_u32_be_option(pkt, pos, pkt_cap, OPTION_REBIND_TIME, t2);
        if (pos == 0u) return 0u;
    }
    if (routers != NULL && n_routers > 0u) {
        count = n_routers;
        if (count > MAX_PARSED_IPS) count = MAX_PARSED_IPS;
        for (i = 0u; i < count; i++) {
            write_raw32(ip_list_buf + i * 4u, routers[i]);
        }
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_ROUTER_ADDRESS, ip_list_buf, (BYTE)(count * 4u));
        if (pos == 0u) return 0u;
    }
    if (dns_servers != NULL && n_dns > 0u) {
        count = n_dns;
        if (count > MAX_PARSED_IPS) count = MAX_PARSED_IPS;
        for (i = 0u; i < count; i++) {
            write_raw32(ip_list_buf + i * 4u, dns_servers[i]);
        }
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_DOMAIN_NAME_SERVERS, ip_list_buf, (BYTE)(count * 4u));
        if (pos == 0u) return 0u;
    }
    if (domain_name != NULL && domain_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_DOMAIN_NAME, domain_name, domain_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatNak(
    BYTE *pkt,
    DWORD pkt_cap,
    DWORD xid,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD server_id,
    const BYTE *message,
    BYTE message_len
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_NACK_MESSAGE;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REPLY, htype, chaddr_len, 0u,
        xid, 0u, (WORD)DHCP_BROADCAST,
        0u, 0u, server_id, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
    if (pos == 0u) return 0u;
    if (message != NULL && message_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE, message, message_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatRelease(
    BYTE *pkt,
    DWORD pkt_cap,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD xid,
    WORD secs,
    DWORD ciaddr,
    DWORD server_id
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_RELEASE_MESSAGE;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REQUEST, htype, chaddr_len, 0u,
        xid, secs, (WORD)DHCP_BROADCAST,
        ciaddr, 0u, 0u, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
    if (pos == 0u) return 0u;
    if (chaddr != NULL && chaddr_len > 0u) {
        pos = DhcpAppendClientIDOption(pkt, pos, pkt_cap, htype, chaddr, chaddr_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatDecline(
    BYTE *pkt,
    DWORD pkt_cap,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD xid,
    WORD secs,
    DWORD declined_ip,
    DWORD server_id
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_DECLINE_MESSAGE;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REQUEST, htype, chaddr_len, 0u,
        xid, secs, 0u,
        declined_ip, 0u, 0u, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    if (declined_ip != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_REQUESTED_ADDRESS, declined_ip);
        if (pos == 0u) return 0u;
    }
    if (server_id != 0u) {
        pos = append_ip_option(pkt, pos, pkt_cap, OPTION_SERVER_IDENTIFIER, server_id);
        if (pos == 0u) return 0u;
    }
    if (chaddr != NULL && chaddr_len > 0u) {
        pos = DhcpAppendClientIDOption(pkt, pos, pkt_cap, htype, chaddr, chaddr_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

WASM_EXPORT
DWORD DhcpFormatInform(
    BYTE *pkt,
    DWORD pkt_cap,
    const BYTE *chaddr,
    BYTE chaddr_len,
    BYTE htype,
    DWORD xid,
    WORD secs,
    DWORD ciaddr,
    const BYTE *param_req_list,
    BYTE param_req_len
) {
    DWORD pos;
    BYTE msg_type = (BYTE)DHCP_INFORM_MESSAGE;

    pos = DhcpPackHeader(
        pkt, pkt_cap,
        (BYTE)BOOT_REQUEST, htype, chaddr_len, 0u,
        xid, secs, 0u,
        ciaddr, 0u, 0u, 0u,
        chaddr
    );
    if (pos == 0u || pos + 4u > pkt_cap) {
        return 0u;
    }
    pos += DhcpAppendMagicCookie(pkt + pos, pkt_cap - pos);

    pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_MESSAGE_TYPE, &msg_type, 1u);
    if (pos == 0u) return 0u;
    if (param_req_list != NULL && param_req_len > 0u) {
        pos = DhcpAppendOption(pkt, pos, pkt_cap, OPTION_PARAMETER_REQUEST_LIST, param_req_list, param_req_len);
        if (pos == 0u) return 0u;
    }
    pos = DhcpAppendEndOption(pkt, pos, pkt_cap);
    return pad_to_min_dhcp_size(pkt, pos, pkt_cap);
}

/* ---- Options pool (net/dhcp/client/dhcp/options.c) ---- */

WASM_EXPORT
void DhcpOptionsPoolClear(void) {
    DWORD i;
    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        g_opt_pool[i].used = FALSE;
    }
}

WASM_EXPORT
DWORD DhcpAddOption(
    DWORD opt_id,
    BOOL is_vendor,
    DWORD server_id,
    const BYTE *data,
    DWORD data_len,
    DWORD expiry_time
) {
    DWORD i;
    DWORD free_idx = MAX_POOL_OPTIONS;
    DHCP_OPT_ENTRY *e;

    if (data_len > MAX_OPTION_DATA_LEN || (data_len > 0u && data == NULL)) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        if (g_opt_pool[i].used) {
            if (g_opt_pool[i].option_id == opt_id &&
                g_opt_pool[i].is_vendor == (is_vendor ? TRUE : FALSE)) {
                free_idx = i;
                break;
            }
        } else if (free_idx == MAX_POOL_OPTIONS) {
            free_idx = i;
        }
    }
    if (free_idx >= MAX_POOL_OPTIONS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    e = &g_opt_pool[free_idx];
    e->used = TRUE;
    e->option_id = opt_id;
    e->is_vendor = is_vendor ? TRUE : FALSE;
    e->server_id = server_id;
    e->expiry_time = expiry_time;
    e->data_len = data_len;
    if (data_len > 0u) {
        my_memcpy(e->data, data, data_len);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpFindOption(
    DWORD opt_id,
    BOOL is_vendor,
    DWORD server_id,
    BYTE *out_data,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD i;
    if (out_len != NULL) {
        *out_len = 0u;
    }
    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        DHCP_OPT_ENTRY *e = &g_opt_pool[i];
        if (!e->used) {
            continue;
        }
        if (e->option_id != opt_id || e->is_vendor != (is_vendor ? TRUE : FALSE)) {
            continue;
        }
        if (server_id != 0u && e->server_id != server_id) {
            continue;
        }
        if (out_len != NULL) {
            *out_len = e->data_len;
        }
        if (out_data != NULL) {
            if (out_cap < e->data_len) {
                return ERROR_MORE_DATA;
            }
            if (e->data_len > 0u) {
                my_memcpy(out_data, e->data, e->data_len);
            }
        }
        return ERROR_SUCCESS;
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT
DWORD DhcpDelOption(DWORD opt_id, BOOL is_vendor) {
    DWORD i;
    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        if (g_opt_pool[i].used &&
            g_opt_pool[i].option_id == opt_id &&
            g_opt_pool[i].is_vendor == (is_vendor ? TRUE : FALSE)) {
            g_opt_pool[i].used = FALSE;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT
DWORD DhcpGetExpiredOptions(DWORD now_sec, DWORD *out_expired_count) {
    DWORD i;
    DWORD expired = 0u;
    DWORD earliest = 0u;

    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        DHCP_OPT_ENTRY *e = &g_opt_pool[i];
        if (!e->used) {
            continue;
        }
        if (e->expiry_time != 0u && e->expiry_time <= now_sec) {
            e->used = FALSE;
            expired++;
        } else if (e->expiry_time != 0u) {
            if (earliest == 0u || e->expiry_time < earliest) {
                earliest = e->expiry_time;
            }
        }
    }
    if (out_expired_count != NULL) {
        *out_expired_count = expired;
    }
    return earliest;
}

WASM_EXPORT
DWORD DhcpGetOptionCount(void) {
    DWORD i;
    DWORD n = 0u;
    for (i = 0u; i < MAX_POOL_OPTIONS; i++) {
        if (g_opt_pool[i].used) {
            n++;
        }
    }
    return n;
}

/* ---- Timer & retry backoff calculations (protocol.c, dhcpinit.c, nt/dhcp.c) ---- */

WASM_EXPORT
DWORD DhcpCalculateWaitTime(DWORD round_num, DWORD *out_wait_ms) {
    static const DWORD wait_times[4] = { 4000u, 8000u, 16000u, 32000u };
    DWORD r;
    DWORD ms;

    if (out_wait_ms != NULL) {
        *out_wait_ms = 0u;
    }
    if (round_num >= 4u) {
        return 0u;
    }
    r = dhcp_rand15();
    ms = wait_times[round_num] - 1000u + ((r * 2000u) / DHCP_RAND_MAX);
    if (out_wait_ms != NULL) {
        *out_wait_ms = ms;
    }
    return (ms + 501u) / 1000u;
}

WASM_EXPORT
void DhcpComputeTimers(
    DWORD lease_obtained,
    DWORD lease_time,
    DWORD opt_t1,
    DWORD opt_t2,
    DWORD *out_t1,
    DWORD *out_t2,
    DWORD *out_expires
) {
    DWORD t1_rel;
    DWORD t2_rel;
    DWORD t1_abs;
    DWORD t2_abs;
    DWORD exp_abs;

    if (lease_time == 0u) {
        lease_time = DHCP_MINIMUM_LEASE;
    }
    if (lease_time == INFINIT_LEASE) {
        if (out_t1 != NULL) *out_t1 = INFINIT_LEASE;
        if (out_t2 != NULL) *out_t2 = INFINIT_LEASE;
        if (out_expires != NULL) *out_expires = INFINIT_LEASE;
        return;
    }

    t1_rel = (opt_t1 == 0u) ? (lease_time / 2u) : opt_t1;
    t2_rel = (opt_t2 == 0u) ? (DWORD)(((uint64_t)lease_time * 7u) / 8u) : opt_t2;

    t1_abs = lease_obtained + t1_rel;
    if (t1_abs < lease_obtained) {
        t1_abs = INFINIT_LEASE;
    }
    t2_abs = lease_obtained + t2_rel;
    if (t2_abs < lease_obtained) {
        t2_abs = INFINIT_LEASE;
    }
    exp_abs = lease_obtained + lease_time;
    if (exp_abs < lease_obtained) {
        exp_abs = INFINIT_LEASE;
    }

    if (out_t1 != NULL) *out_t1 = t1_abs;
    if (out_t2 != NULL) *out_t2 = t2_abs;
    if (out_expires != NULL) *out_expires = exp_abs;
}

WASM_EXPORT
DWORD DhcpCalculateTimeToSleep(
    DWORD ip_addr,
    DWORD lease_time,
    DWORD t1_time,
    DWORD t2_time,
    DWORD lease_expires,
    DWORD now_sec,
    DWORD *out_use_broadcast
) {
    DWORD diff;

    if (out_use_broadcast != NULL) {
        *out_use_broadcast = 0u;
    }
    if (ip_addr == 0u) {
        if (out_use_broadcast != NULL) *out_use_broadcast = 1u;
        return ADDRESS_ALLOCATION_RETRY;
    }
    if (lease_time == INFINIT_LEASE) {
        if (out_use_broadcast != NULL) *out_use_broadcast = 1u;
        return INFINIT_LEASE;
    }
    if (now_sec < t1_time) {
        return t1_time - now_sec;
    }
    if (now_sec < t2_time) {
        diff = (t2_time - now_sec) / 2u;
        if (diff < MIN_SLEEP_TIME) {
            diff = MIN_SLEEP_TIME;
        }
        if (now_sec + diff < t2_time && now_sec + diff >= now_sec) {
            return diff;
        }
        return t2_time - now_sec;
    }
    if (now_sec < lease_expires) {
        if (out_use_broadcast != NULL) *out_use_broadcast = 1u;
        diff = (lease_expires - now_sec) / 2u;
        if (diff < MIN_SLEEP_TIME) {
            diff = MIN_SLEEP_TIME;
        }
        if (now_sec + diff < lease_expires && now_sec + diff >= now_sec) {
            return diff;
        }
        return 0u;
    }
    if (out_use_broadcast != NULL) *out_use_broadcast = 1u;
    return 0u;
}

/* ---- Lease state machine contexts ---- */

static void clear_lease_fields(DHCP_LEASE_CONTEXT *ctx) {
    ctx->ip_address = 0u;
    ctx->subnet_mask = 0u;
    ctx->server_address = 0u;
    ctx->lease_time = 0u;
    ctx->lease_obtained = 0u;
    ctx->t1_time = 0u;
    ctx->t2_time = 0u;
    ctx->lease_expires = 0u;
    ctx->n_gateways = 0u;
    ctx->n_dns_servers = 0u;
    ctx->domain_name_len = 0u;
    ctx->domain_name[0] = 0u;
}

WASM_EXPORT
DWORD DhcpCtxCreate(BYTE htype, const BYTE *chaddr, BYTE chaddr_len) {
    DWORD i;
    if (chaddr == NULL || chaddr_len == 0u || chaddr_len > DHCP_CHADDR_SIZE) {
        return 0u;
    }
    for (i = 0u; i < MAX_DHCP_CONTEXTS; i++) {
        if (!g_ctx_pool[i].used) {
            DHCP_LEASE_CONTEXT *ctx = &g_ctx_pool[i];
            my_memset(ctx, 0u, (DWORD)sizeof(*ctx));
            ctx->used = TRUE;
            ctx->state = DHCP_STATE_INIT;
            ctx->hw_type = htype;
            ctx->hw_len = chaddr_len;
            my_memcpy(ctx->hw_addr, chaddr, (DWORD)chaddr_len);
            ctx->autonet_enabled = TRUE;
            ctx->autonet_seed = 0x12345678u ^ (i + 1u);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT
DWORD DhcpCtxDestroy(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    if (ctx == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    my_memset(ctx, 0u, (DWORD)sizeof(*ctx));
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpCtxReset(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    if (ctx == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    clear_lease_fields(ctx);
    ctx->desired_ip = 0u;
    ctx->nacked_ip = 0u;
    ctx->xid = 0u;
    ctx->retries = 0u;
    ctx->next_retry_time = 0u;
    ctx->last_state_time = 0u;
    ctx->state = DHCP_STATE_INIT;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpCtxGetState(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->state : 0xFFFFFFFFu;
}

WASM_EXPORT
DWORD DhcpCtxGetIpAddress(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->ip_address : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetSubnetMask(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->subnet_mask : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetServerAddress(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->server_address : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetLeaseTime(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->lease_time : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetT1Time(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->t1_time : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetT2Time(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->t2_time : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetLeaseExpires(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->lease_expires : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetXid(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->xid : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetRetries(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->retries : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetGatewayCount(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->n_gateways : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetGateway(DWORD handle, DWORD idx) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    if (ctx == NULL || idx >= ctx->n_gateways) {
        return 0u;
    }
    return ctx->gateways[idx];
}

WASM_EXPORT
DWORD DhcpCtxGetDnsCount(DWORD handle) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    return ctx ? ctx->n_dns_servers : 0u;
}

WASM_EXPORT
DWORD DhcpCtxGetDns(DWORD handle, DWORD idx) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    if (ctx == NULL || idx >= ctx->n_dns_servers) {
        return 0u;
    }
    return ctx->dns_servers[idx];
}

WASM_EXPORT
DWORD DhcpCtxGetDomainName(DWORD handle, BYTE *out_buf, DWORD out_cap) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DWORD n;
    if (ctx == NULL || out_buf == NULL || out_cap == 0u) {
        return 0u;
    }
    n = ctx->domain_name_len;
    if (n >= out_cap) {
        n = out_cap - 1u;
    }
    if (n > 0u) {
        my_memcpy(out_buf, ctx->domain_name, n);
    }
    out_buf[n] = 0u;
    return n;
}

static const BYTE g_default_prl[6] = {
    (BYTE)OPTION_SUBNET_MASK,
    (BYTE)OPTION_ROUTER_ADDRESS,
    (BYTE)OPTION_DOMAIN_NAME_SERVERS,
    (BYTE)OPTION_DOMAIN_NAME,
    (BYTE)OPTION_RENEWAL_TIME,
    (BYTE)OPTION_REBIND_TIME
};

WASM_EXPORT
DWORD DhcpCtxStartDiscover(
    DWORD handle,
    DWORD now_sec,
    BYTE *pkt_out,
    DWORD pkt_cap,
    DWORD *pkt_len
) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DWORD len;
    DWORD wait_sec;

    if (ctx == NULL || pkt_out == NULL || pkt_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    ctx->xid = DhcpGenerateXid();
    ctx->retries = 0u;
    ctx->last_state_time = now_sec;
    wait_sec = DhcpCalculateWaitTime(0u, NULL);
    ctx->next_retry_time = now_sec + wait_sec;
    ctx->state = DHCP_STATE_SELECTING;

    len = DhcpFormatDiscover(
        pkt_out, pkt_cap,
        ctx->hw_addr, ctx->hw_len, ctx->hw_type,
        ctx->xid, 0u, ctx->broadcast_flag,
        g_default_prl, (BYTE)sizeof(g_default_prl),
        NULL, 0u,
        ctx->desired_ip,
        NULL, 0u
    );
    if (len == 0u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    *pkt_len = len;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpCtxProcessPacket(
    DWORD handle,
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD now_sec,
    BYTE *reply_out,
    DWORD reply_cap,
    DWORD *reply_len
) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DHCP_HEADER_INFO hdr;
    DHCP_PARSED_OPTIONS opts;
    DWORD err;
    DWORD msg_type;
    DWORD len;
    DWORD i;

    if (reply_len != NULL) {
        *reply_len = 0u;
    }
    if (ctx == NULL || pkt == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    err = DhcpParseHeader(pkt, pkt_len, &hdr);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (hdr.op != BOOT_REPLY || hdr.xid != ctx->xid) {
        return ERROR_INVALID_DATA;
    }
    if (hdr.hlen != (DWORD)ctx->hw_len ||
        my_memcmp(hdr.chaddr, ctx->hw_addr, (DWORD)ctx->hw_len) != 0) {
        return ERROR_INVALID_DATA;
    }
    err = DhcpParseOptions(pkt, pkt_len, &opts);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (!opts.has_message_type) {
        return ERROR_INVALID_DATA;
    }
    msg_type = opts.message_type;

    if (ctx->state == DHCP_STATE_SELECTING && msg_type == DHCP_OFFER_MESSAGE) {
        if (hdr.yiaddr == 0u || !opts.has_server_id) {
            return ERROR_INVALID_DATA;
        }
        ctx->desired_ip = hdr.yiaddr;
        ctx->server_address = opts.server_id;
        ctx->retries = 0u;
        ctx->last_state_time = now_sec;
        ctx->next_retry_time = now_sec + DhcpCalculateWaitTime(0u, NULL);
        ctx->state = DHCP_STATE_REQUESTING;

        if (reply_out != NULL && reply_cap > 0u && reply_len != NULL) {
            len = DhcpFormatRequest(
                reply_out, reply_cap,
                ctx->hw_addr, ctx->hw_len, ctx->hw_type,
                ctx->xid, 0u,
                FALSE, 0u,
                ctx->desired_ip, ctx->server_address,
                ctx->broadcast_flag,
                g_default_prl, (BYTE)sizeof(g_default_prl),
                NULL, 0u
            );
            if (len == 0u) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            *reply_len = len;
        }
        return ERROR_SUCCESS;
    }

    if (ctx->state == DHCP_STATE_REQUESTING ||
        ctx->state == DHCP_STATE_RENEWING ||
        ctx->state == DHCP_STATE_REBINDING ||
        ctx->state == DHCP_STATE_REBOOTING) {

        if (msg_type == DHCP_ACK_MESSAGE) {
            DWORD lease_time = opts.has_lease_time ? opts.lease_time : DHCP_MINIMUM_LEASE;
            DWORD opt_t1 = opts.has_t1_time ? opts.t1_time : 0u;
            DWORD opt_t2 = opts.has_t2_time ? opts.t2_time : 0u;

            ctx->ip_address = hdr.yiaddr;
            ctx->desired_ip = hdr.yiaddr;
            if (opts.has_server_id) {
                ctx->server_address = opts.server_id;
            }
            ctx->subnet_mask = opts.has_subnet_mask
                ? opts.subnet_mask
                : DhcpDefaultSubnetMask(hdr.yiaddr);
            ctx->lease_time = lease_time;
            ctx->lease_obtained = now_sec;
            DhcpComputeTimers(
                now_sec, lease_time, opt_t1, opt_t2,
                &ctx->t1_time, &ctx->t2_time, &ctx->lease_expires
            );
            ctx->n_gateways = opts.n_gateways;
            for (i = 0u; i < opts.n_gateways; i++) {
                ctx->gateways[i] = opts.gateways[i];
            }
            ctx->n_dns_servers = opts.n_dns_servers;
            for (i = 0u; i < opts.n_dns_servers; i++) {
                ctx->dns_servers[i] = opts.dns_servers[i];
            }
            ctx->domain_name_len = opts.domain_name_len;
            if (opts.domain_name_len > 0u) {
                my_memcpy(ctx->domain_name, opts.domain_name, opts.domain_name_len);
                ctx->domain_name[opts.domain_name_len] = 0u;
            } else {
                ctx->domain_name[0] = 0u;
            }
            ctx->retries = 0u;
            ctx->last_state_time = now_sec;
            ctx->next_retry_time = ctx->t1_time;
            ctx->state = DHCP_STATE_BOUND;
            return ERROR_SUCCESS;
        }

        if (msg_type == DHCP_NACK_MESSAGE) {
            ctx->nacked_ip = (ctx->ip_address != 0u) ? ctx->ip_address : ctx->desired_ip;
            clear_lease_fields(ctx);
            ctx->desired_ip = 0u;
            ctx->retries = 0u;
            ctx->last_state_time = now_sec;
            ctx->next_retry_time = now_sec + 1u;
            ctx->state = DHCP_STATE_INIT;
            return ERROR_ACCESS_DENIED;
        }
    }

    return ERROR_NO_MORE_ITEMS;
}

WASM_EXPORT
DWORD DhcpCtxTick(
    DWORD handle,
    DWORD now_sec,
    BYTE *pkt_out,
    DWORD pkt_cap,
    DWORD *pkt_len
) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DWORD len;
    DWORD sleep_sec;
    DWORD use_bcast = 0u;

    if (pkt_len != NULL) {
        *pkt_len = 0u;
    }
    if (ctx == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    if (ctx->state == DHCP_STATE_BOUND) {
        if (ctx->lease_time != INFINIT_LEASE && now_sec >= ctx->lease_expires) {
            clear_lease_fields(ctx);
            ctx->state = DHCP_STATE_INIT;
            ctx->last_state_time = now_sec;
            return ERROR_SEM_TIMEOUT;
        }
        if (ctx->lease_time != INFINIT_LEASE && now_sec >= ctx->t1_time) {
            ctx->xid = DhcpGenerateXid();
            ctx->state = (now_sec >= ctx->t2_time) ? DHCP_STATE_REBINDING : DHCP_STATE_RENEWING;
            ctx->retries = 0u;
            ctx->last_state_time = now_sec;
            sleep_sec = DhcpCalculateTimeToSleep(
                ctx->ip_address, ctx->lease_time,
                ctx->t1_time, ctx->t2_time, ctx->lease_expires,
                now_sec, &use_bcast
            );
            ctx->next_retry_time = now_sec + sleep_sec;
            if (pkt_out != NULL && pkt_cap > 0u && pkt_len != NULL) {
                len = DhcpFormatRequest(
                    pkt_out, pkt_cap,
                    ctx->hw_addr, ctx->hw_len, ctx->hw_type,
                    ctx->xid, 0u,
                    TRUE, ctx->ip_address,
                    0u, 0u,
                    (BOOL)use_bcast,
                    g_default_prl, (BYTE)sizeof(g_default_prl),
                    NULL, 0u
                );
                if (len == 0u) return ERROR_INSUFFICIENT_BUFFER;
                *pkt_len = len;
            }
            return ERROR_SUCCESS;
        }
        return ERROR_SUCCESS;
    }

    if (ctx->state == DHCP_STATE_RENEWING) {
        if (now_sec >= ctx->lease_expires) {
            clear_lease_fields(ctx);
            ctx->state = DHCP_STATE_INIT;
            ctx->last_state_time = now_sec;
            return ERROR_SEM_TIMEOUT;
        }
        if (now_sec >= ctx->t2_time) {
            ctx->state = DHCP_STATE_REBINDING;
            ctx->retries = 0u;
            ctx->last_state_time = now_sec;
            sleep_sec = DhcpCalculateTimeToSleep(
                ctx->ip_address, ctx->lease_time,
                ctx->t1_time, ctx->t2_time, ctx->lease_expires,
                now_sec, &use_bcast
            );
            ctx->next_retry_time = now_sec + sleep_sec;
            if (pkt_out != NULL && pkt_cap > 0u && pkt_len != NULL) {
                len = DhcpFormatRequest(
                    pkt_out, pkt_cap,
                    ctx->hw_addr, ctx->hw_len, ctx->hw_type,
                    ctx->xid, 0u,
                    TRUE, ctx->ip_address,
                    0u, 0u,
                    TRUE,
                    g_default_prl, (BYTE)sizeof(g_default_prl),
                    NULL, 0u
                );
                if (len == 0u) return ERROR_INSUFFICIENT_BUFFER;
                *pkt_len = len;
            }
            return ERROR_SUCCESS;
        }
        return ERROR_SUCCESS;
    }

    if (ctx->state == DHCP_STATE_REBINDING) {
        if (now_sec >= ctx->lease_expires) {
            clear_lease_fields(ctx);
            ctx->state = DHCP_STATE_INIT;
            ctx->last_state_time = now_sec;
            return ERROR_SEM_TIMEOUT;
        }
        return ERROR_SUCCESS;
    }

    if (ctx->state == DHCP_STATE_SELECTING || ctx->state == DHCP_STATE_REQUESTING) {
        if (now_sec >= ctx->next_retry_time) {
            ctx->retries++;
            if (ctx->retries >= DHCP_MAX_RETRIES) {
                ctx->state = ctx->autonet_enabled ? DHCP_STATE_AUTONET : DHCP_STATE_INIT;
                ctx->last_state_time = now_sec;
                if (ctx->autonet_enabled) {
                    DWORD auto_ip;
                    do {
                        auto_ip = DhcpGrandHashing(
                            ctx->hw_addr, (DWORD)ctx->hw_len,
                            &ctx->autonet_seed,
                            AUTONET_DEFAULT_MASK_NET,
                            AUTONET_DEFAULT_SUBNET_NET
                        );
                    } while (DhcpIsReservedAutonet(auto_ip));
                    ctx->ip_address = auto_ip;
                    ctx->subnet_mask = AUTONET_DEFAULT_MASK_NET;
                    ctx->lease_expires = INFINIT_LEASE;
                }
                return ERROR_SEM_TIMEOUT;
            }
            ctx->next_retry_time = now_sec + DhcpCalculateWaitTime(ctx->retries, NULL);
            if (pkt_out != NULL && pkt_cap > 0u && pkt_len != NULL) {
                if (ctx->state == DHCP_STATE_SELECTING) {
                    len = DhcpFormatDiscover(
                        pkt_out, pkt_cap,
                        ctx->hw_addr, ctx->hw_len, ctx->hw_type,
                        ctx->xid, (WORD)(now_sec - ctx->last_state_time),
                        ctx->broadcast_flag,
                        g_default_prl, (BYTE)sizeof(g_default_prl),
                        NULL, 0u,
                        ctx->desired_ip,
                        NULL, 0u
                    );
                } else {
                    len = DhcpFormatRequest(
                        pkt_out, pkt_cap,
                        ctx->hw_addr, ctx->hw_len, ctx->hw_type,
                        ctx->xid, (WORD)(now_sec - ctx->last_state_time),
                        FALSE, 0u,
                        ctx->desired_ip, ctx->server_address,
                        ctx->broadcast_flag,
                        g_default_prl, (BYTE)sizeof(g_default_prl),
                        NULL, 0u
                    );
                }
                if (len == 0u) return ERROR_INSUFFICIENT_BUFFER;
                *pkt_len = len;
            }
        }
        return ERROR_SUCCESS;
    }

    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpCtxRelease(
    DWORD handle,
    DWORD now_sec,
    BYTE *pkt_out,
    DWORD pkt_cap,
    DWORD *pkt_len
) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DWORD len;

    if (pkt_len != NULL) {
        *pkt_len = 0u;
    }
    if (ctx == NULL || pkt_out == NULL || pkt_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    ctx->state = DHCP_STATE_RELEASING;
    len = DhcpFormatRelease(
        pkt_out, pkt_cap,
        ctx->hw_addr, ctx->hw_len, ctx->hw_type,
        DhcpGenerateXid(), 0u,
        ctx->ip_address, ctx->server_address
    );
    if (len == 0u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    *pkt_len = len;
    clear_lease_fields(ctx);
    ctx->desired_ip = 0u;
    ctx->last_state_time = now_sec;
    ctx->state = DHCP_STATE_INIT;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD DhcpCtxDecline(
    DWORD handle,
    DWORD declined_ip,
    DWORD server_id,
    BYTE *pkt_out,
    DWORD pkt_cap,
    DWORD *pkt_len
) {
    DHCP_LEASE_CONTEXT *ctx = get_ctx(handle);
    DWORD len;

    if (pkt_len != NULL) {
        *pkt_len = 0u;
    }
    if (ctx == NULL || pkt_out == NULL || pkt_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    ctx->state = DHCP_STATE_DECLINING;
    len = DhcpFormatDecline(
        pkt_out, pkt_cap,
        ctx->hw_addr, ctx->hw_len, ctx->hw_type,
        DhcpGenerateXid(), 0u,
        declined_ip, server_id
    );
    if (len == 0u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    *pkt_len = len;
    clear_lease_fields(ctx);
    ctx->desired_ip = 0u;
    ctx->state = DHCP_STATE_INIT;
    return ERROR_SUCCESS;
}
