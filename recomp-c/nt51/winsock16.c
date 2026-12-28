/*
 * winsock16.c - Windows XP SP1 WOW16 WINSOCK 1.1 core structures, byte-order
 *               and address helpers, fd_set manipulation, and WSA error /
 *               async-select event classifiers ported to freestanding C->WASM.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/mvdm/wow16/winsock/winsock.def - WINSOCK 1.1 exports and ordinals
 *                                         (@1..@23, @51..@57, @101..@116,
 *                                          @151 __WSAFDIsSet, @500 WEP)
 *   base/mvdm/wow16/winsock/winsock.asm - WOW16 thunk table routing to WOW32
 *   base/mvdm/wow16/winsock/winsock.rcv - "Windows Socket 16-Bit DLL"
 *   base/mvdm/inc/wowwsock.h            - packed WSADATA16 (398 B), FD_SET16
 *                                         (130 B), SOCKADDR16 (16 B), FUN_*
 *   base/mvdm/wow32/winsockp.h          - ConvertFdSet16To32 / ConvertFdSet32To16
 *   public/sdk/inc/winsock.h            - WinSock 1.1 constants: FD_SETSIZE,
 *                                         WSADESCRIPTION_LEN, WSASYS_STATUS_LEN,
 *                                         AF_*, IN_CLASS*, INADDR_*, FD_READ..
 *                                         FD_CLOSE, WSABASEERR, WSAE* codes
 */

typedef unsigned char  uint8_t;
typedef signed short   int16_t;
typedef unsigned short uint16_t;
typedef signed int     int32_t;
typedef unsigned int   uint32_t;
typedef unsigned long  uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* WinSock 1.1 version constants (winsock.h / winsockp.h) */
#define WINSOCK_VERSION_1_0     0x0001u
#define WINSOCK_VERSION_1_1     0x0101u

/* Structure sizes and limits (wowwsock.h / winsock.h) */
#define WSADESCRIPTION_LEN      256u
#define WSASYS_STATUS_LEN       128u
#define WSADATA16_OFF_VERSION   0u
#define WSADATA16_OFF_HIGHVER   2u
#define WSADATA16_OFF_DESC      4u
#define WSADATA16_OFF_STATUS    261u
#define WSADATA16_OFF_MAXSOCK   390u
#define WSADATA16_OFF_MAXUDP    392u
#define WSADATA16_OFF_VENDOR    394u
#define WSADATA16_SIZE          398u

#define SOCKADDR_IN_SIZE        16u
#define SOCKADDR_IN_OFF_FAMILY  0u
#define SOCKADDR_IN_OFF_PORT    2u
#define SOCKADDR_IN_OFF_ADDR    4u
#define SOCKADDR_IN_OFF_ZERO    8u

#define FD_SETSIZE              64u
#define FD_SET16_SIZE           (2u + FD_SETSIZE * 2u) /* 130 bytes */
#define FD_SET32_SIZE           (4u + FD_SETSIZE * 4u) /* 260 bytes */

/* Default WinSock 1.1 WSADATA16 limits */
#define DEFAULT_MAX_SOCKETS     32767u
#define DEFAULT_MAX_UDP_DG      65467u

/* Address families (public/sdk/inc/winsock.h) */
#define AF_UNSPEC               0u
#define AF_INET                 2u
#define AF_MAX                  22u

/* Internet address constants (public/sdk/inc/winsock.h) */
#define INADDR_ANY              0x00000000u
#define INADDR_LOOPBACK         0x7F000001u
#define INADDR_BROADCAST        0xFFFFFFFFu
#define INADDR_NONE             0xFFFFFFFFu

/* WSAAsyncSelect event bit flags (public/sdk/inc/winsock.h) */
#define FD_READ                 0x01u
#define FD_WRITE                0x02u
#define FD_OOB                  0x04u
#define FD_ACCEPT               0x08u
#define FD_CONNECT              0x10u
#define FD_CLOSE                0x20u
#define FD_ALL_EVENTS           (FD_READ | FD_WRITE | FD_OOB | \
                                 FD_ACCEPT | FD_CONNECT | FD_CLOSE)

/* WinSock error codes (public/sdk/inc/winsock.h) */
#define WSABASEERR              10000u
#define WSAEINTR                (WSABASEERR + 4u)
#define WSAEBADF                (WSABASEERR + 9u)
#define WSAEACCES               (WSABASEERR + 13u)
#define WSAEFAULT               (WSABASEERR + 14u)
#define WSAEINVAL               (WSABASEERR + 22u)
#define WSAEMFILE               (WSABASEERR + 24u)

#define WSAEWOULDBLOCK          (WSABASEERR + 35u)
#define WSAEINPROGRESS          (WSABASEERR + 36u)
#define WSAEALREADY             (WSABASEERR + 37u)
#define WSAENOTSOCK             (WSABASEERR + 38u)
#define WSAEDESTADDRREQ         (WSABASEERR + 39u)
#define WSAEMSGSIZE             (WSABASEERR + 40u)
#define WSAEPROTOTYPE           (WSABASEERR + 41u)
#define WSAENOPROTOOPT          (WSABASEERR + 42u)
#define WSAEPROTONOSUPPORT      (WSABASEERR + 43u)
#define WSAESOCKTNOSUPPORT      (WSABASEERR + 44u)
#define WSAEOPNOTSUPP           (WSABASEERR + 45u)
#define WSAEPFNOSUPPORT         (WSABASEERR + 46u)
#define WSAEAFNOSUPPORT         (WSABASEERR + 47u)
#define WSAEADDRINUSE           (WSABASEERR + 48u)
#define WSAEADDRNOTAVAIL        (WSABASEERR + 49u)
#define WSAENETDOWN             (WSABASEERR + 50u)
#define WSAENETUNREACH          (WSABASEERR + 51u)
#define WSAENETRESET            (WSABASEERR + 52u)
#define WSAECONNABORTED         (WSABASEERR + 53u)
#define WSAECONNRESET           (WSABASEERR + 54u)
#define WSAENOBUFS              (WSABASEERR + 55u)
#define WSAEISCONN              (WSABASEERR + 56u)
#define WSAENOTCONN             (WSABASEERR + 57u)
#define WSAESHUTDOWN            (WSABASEERR + 58u)
#define WSAETOOMANYREFS         (WSABASEERR + 59u)
#define WSAETIMEDOUT            (WSABASEERR + 60u)
#define WSAECONNREFUSED         (WSABASEERR + 61u)
#define WSAELOOP                (WSABASEERR + 62u)
#define WSAENAMETOOLONG         (WSABASEERR + 63u)
#define WSAEHOSTDOWN            (WSABASEERR + 64u)
#define WSAEHOSTUNREACH         (WSABASEERR + 65u)
#define WSAENOTEMPTY            (WSABASEERR + 66u)
#define WSAEPROCLIM             (WSABASEERR + 67u)
#define WSAEUSERS               (WSABASEERR + 68u)
#define WSAEDQUOT               (WSABASEERR + 69u)
#define WSAESTALE               (WSABASEERR + 70u)
#define WSAEREMOTE              (WSABASEERR + 71u)

#define WSASYSNOTREADY          (WSABASEERR + 91u)
#define WSAVERNOTSUPPORTED      (WSABASEERR + 92u)
#define WSANOTINITIALISED       (WSABASEERR + 93u)
#define WSAEDISCON              (WSABASEERR + 101u)

#define WSAHOST_NOT_FOUND       (WSABASEERR + 1001u)
#define WSATRY_AGAIN            (WSABASEERR + 1002u)
#define WSANO_RECOVERY          (WSABASEERR + 1003u)
#define WSANO_DATA              (WSABASEERR + 1004u)

/* Static buffers kept out of wasm32 stack (64 KiB stack limit) */
#define SCRATCH_SIZE            2048u
static uint8_t s_scratch[SCRATCH_SIZE];
static uint8_t s_inet_ntoa_buf[16];

static const uint8_t s_default_desc[] = "WinSock 1.1";
static const uint8_t s_default_status[] = "Running";

/* Freestanding byte loops prevent clang from emitting memset/memcpy imports */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_cstr_padded(uint8_t *dst, const uint8_t *src, uint32_t cap) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return;
    }
    if (src != (const uint8_t *)0) {
        while (i + 1u < cap && src[i] != 0u) {
            dst[i] = src[i];
            i++;
        }
    }
    while (i < cap) {
        dst[i] = 0u;
        i++;
    }
}

static uint16_t rd_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void wr_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint32_t rd_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void wr_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint16_t bswap16(uint16_t v) {
    return (uint16_t)(((v & 0x00FFu) << 8) | ((v & 0xFF00u) >> 8));
}

static uint32_t bswap32(uint32_t v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8) |
           ((v & 0x00FF0000u) >> 8) |
           ((v & 0xFF000000u) >> 24);
}

static uint16_t rd_u16_be(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void wr_u16_be(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t rd_u32_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void wr_u32_be(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t is_ascii_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\n' || c == '\r' ||
            c == '\v' || c == '\f') ? 1u : 0u;
}

static int32_t hex_digit_val(uint8_t c) {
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

/* Scratch buffer exports for callers passing structs through linear memory */
WASM_EXPORT uint32_t winsock16_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)s_scratch;
}

WASM_EXPORT uint32_t winsock16_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

/* -------------------------------------------------------------------------
 * WSADATA16 encode/decode & WSAStartup version negotiation
 * (base/mvdm/inc/wowwsock.h: packed 398-byte WSADATA16)
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t winsock16_wsadata_size(void) {
    return WSADATA16_SIZE;
}

/*
 * Negotiates a WinSock version word (LOBYTE=major, HIBYTE=minor).
 * Returns the negotiated version word on success, or 0 if unsupported
 * (caller maps 0 to WSAVERNOTSUPPORTED = 10092).
 */
WASM_EXPORT uint32_t winsock16_negotiate_version(uint32_t requested,
                                                 uint32_t supported) {
    uint32_t req_maj = requested & 0xFFu;
    uint32_t req_min = (requested >> 8) & 0xFFu;
    uint32_t sup_maj = supported & 0xFFu;
    uint32_t sup_min = (supported >> 8) & 0xFFu;

    if (req_maj == 0u || sup_maj == 0u) {
        return 0u;
    }
    if (req_maj < sup_maj) {
        return requested & 0xFFFFu;
    }
    if (req_maj == sup_maj) {
        uint32_t neg_min = (req_min < sup_min) ? req_min : sup_min;
        return req_maj | (neg_min << 8);
    }
    /* req_maj > sup_maj: NT WinSock returns WSAVERNOTSUPPORTED */
    return 0u;
}

WASM_EXPORT uint32_t winsock16_wsa_startup_check(uint32_t requested,
                                                 uint32_t supported,
                                                 uint32_t out_negotiated_ptr) {
    uint32_t neg = winsock16_negotiate_version(requested, supported);
    if (out_negotiated_ptr != 0u) {
        uint8_t *out = (uint8_t *)(uintptr_t)out_negotiated_ptr;
        wr_u16_le(out, (uint16_t)(neg != 0u ? neg : (supported & 0xFFFFu)));
    }
    return (neg != 0u) ? 0u : WSAVERNOTSUPPORTED;
}

WASM_EXPORT uint32_t winsock16_wsadata_encode(uint32_t out_ptr,
                                              uint32_t wVersion,
                                              uint32_t wHighVersion,
                                              uint32_t desc_ptr,
                                              uint32_t status_ptr,
                                              uint32_t iMaxSockets,
                                              uint32_t iMaxUdpDg,
                                              uint32_t lpVendorInfo) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(out, WSADATA16_SIZE);
    wr_u16_le(out + WSADATA16_OFF_VERSION, (uint16_t)(wVersion & 0xFFFFu));
    wr_u16_le(out + WSADATA16_OFF_HIGHVER, (uint16_t)(wHighVersion & 0xFFFFu));
    copy_cstr_padded(out + WSADATA16_OFF_DESC,
                     (const uint8_t *)(uintptr_t)desc_ptr,
                     WSADESCRIPTION_LEN + 1u);
    copy_cstr_padded(out + WSADATA16_OFF_STATUS,
                     (const uint8_t *)(uintptr_t)status_ptr,
                     WSASYS_STATUS_LEN + 1u);
    wr_u16_le(out + WSADATA16_OFF_MAXSOCK, (uint16_t)(iMaxSockets & 0xFFFFu));
    wr_u16_le(out + WSADATA16_OFF_MAXUDP, (uint16_t)(iMaxUdpDg & 0xFFFFu));
    wr_u32_le(out + WSADATA16_OFF_VENDOR, lpVendorInfo);
    return WSADATA16_SIZE;
}

WASM_EXPORT uint32_t winsock16_wsadata_init_default(uint32_t out_ptr,
                                                    uint32_t req_version) {
    uint32_t neg = winsock16_negotiate_version(req_version,
                                               WINSOCK_VERSION_1_1);
    uint32_t ver = (neg != 0u) ? neg : WINSOCK_VERSION_1_1;
    if (out_ptr == 0u) {
        return WSAEFAULT;
    }
    winsock16_wsadata_encode(out_ptr,
                             ver,
                             WINSOCK_VERSION_1_1,
                             (uint32_t)(uintptr_t)s_default_desc,
                             (uint32_t)(uintptr_t)s_default_status,
                             DEFAULT_MAX_SOCKETS,
                             DEFAULT_MAX_UDP_DG,
                             0u);
    return (neg != 0u) ? 0u : WSAVERNOTSUPPORTED;
}

WASM_EXPORT uint32_t winsock16_wsadata_decode(uint32_t in_ptr,
                                              uint32_t out_wversion_ptr,
                                              uint32_t out_whigh_ptr,
                                              uint32_t out_max_sock_ptr,
                                              uint32_t out_max_udp_ptr,
                                              uint32_t out_vendor_ptr) {
    const uint8_t *in;
    if (in_ptr == 0u) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    if (out_wversion_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_wversion_ptr,
                  rd_u16_le(in + WSADATA16_OFF_VERSION));
    }
    if (out_whigh_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_whigh_ptr,
                  rd_u16_le(in + WSADATA16_OFF_HIGHVER));
    }
    if (out_max_sock_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_max_sock_ptr,
                  rd_u16_le(in + WSADATA16_OFF_MAXSOCK));
    }
    if (out_max_udp_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_max_udp_ptr,
                  rd_u16_le(in + WSADATA16_OFF_MAXUDP));
    }
    if (out_vendor_ptr != 0u) {
        wr_u32_le((uint8_t *)(uintptr_t)out_vendor_ptr,
                  rd_u32_le(in + WSADATA16_OFF_VENDOR));
    }
    return 1u;
}

WASM_EXPORT uint32_t winsock16_wsadata_get_version(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               WSADATA16_OFF_VERSION);
}

WASM_EXPORT uint32_t winsock16_wsadata_get_high_version(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               WSADATA16_OFF_HIGHVER);
}

WASM_EXPORT uint32_t winsock16_wsadata_get_max_sockets(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               WSADATA16_OFF_MAXSOCK);
}

WASM_EXPORT uint32_t winsock16_wsadata_get_max_udp_dg(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               WSADATA16_OFF_MAXUDP);
}

WASM_EXPORT uint32_t winsock16_wsadata_get_vendor_info(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return rd_u32_le((const uint8_t *)(uintptr_t)in_ptr +
                     WSADATA16_OFF_VENDOR);
}

WASM_EXPORT uint32_t winsock16_wsadata_get_description(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return in_ptr + WSADATA16_OFF_DESC;
}

WASM_EXPORT uint32_t winsock16_wsadata_get_status(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return in_ptr + WSADATA16_OFF_STATUS;
}

/* -------------------------------------------------------------------------
 * Byte order conversion (winsock.def @8, @9, @14, @15)
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t winsock16_htons(uint32_t hostshort) {
    return (uint32_t)bswap16((uint16_t)(hostshort & 0xFFFFu));
}

WASM_EXPORT uint32_t winsock16_ntohs(uint32_t netshort) {
    return (uint32_t)bswap16((uint16_t)(netshort & 0xFFFFu));
}

WASM_EXPORT uint32_t winsock16_htonl(uint32_t hostlong) {
    return bswap32(hostlong);
}

WASM_EXPORT uint32_t winsock16_ntohl(uint32_t netlong) {
    return bswap32(netlong);
}

/* -------------------------------------------------------------------------
 * sockaddr_in (16 bytes: sin_family LE, sin_port BE, sin_addr BE, sin_zero)
 * (public/sdk/inc/winsock.h, base/mvdm/inc/wowwsock.h)
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t winsock16_sockaddr_in_size(void) {
    return SOCKADDR_IN_SIZE;
}

/*
 * Encodes sockaddr_in taking sin_port in host byte order and sin_addr in
 * network byte order (matching the value returned by winsock16_inet_addr).
 */
WASM_EXPORT uint32_t winsock16_sockaddr_in_encode(uint32_t out_ptr,
                                                  uint32_t sin_family,
                                                  uint32_t sin_port_host,
                                                  uint32_t sin_addr_net) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(out, SOCKADDR_IN_SIZE);
    wr_u16_le(out + SOCKADDR_IN_OFF_FAMILY, (uint16_t)(sin_family & 0xFFFFu));
    wr_u16_be(out + SOCKADDR_IN_OFF_PORT, (uint16_t)(sin_port_host & 0xFFFFu));
    wr_u32_le(out + SOCKADDR_IN_OFF_ADDR, sin_addr_net);
    return SOCKADDR_IN_SIZE;
}

/*
 * Encodes sockaddr_in taking both sin_port and sin_addr in host byte order
 * (for example sin_addr_host = INADDR_LOOPBACK = 0x7F000001).
 */
WASM_EXPORT uint32_t winsock16_sockaddr_in_encode_host(uint32_t out_ptr,
                                                       uint32_t sin_family,
                                                       uint32_t sin_port_host,
                                                       uint32_t sin_addr_host) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(out, SOCKADDR_IN_SIZE);
    wr_u16_le(out + SOCKADDR_IN_OFF_FAMILY, (uint16_t)(sin_family & 0xFFFFu));
    wr_u16_be(out + SOCKADDR_IN_OFF_PORT, (uint16_t)(sin_port_host & 0xFFFFu));
    wr_u32_be(out + SOCKADDR_IN_OFF_ADDR, sin_addr_host);
    return SOCKADDR_IN_SIZE;
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_decode(uint32_t in_ptr,
                                                  uint32_t out_family_ptr,
                                                  uint32_t out_port_host_ptr,
                                                  uint32_t out_addr_net_ptr) {
    const uint8_t *in;
    if (in_ptr == 0u) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    if (out_family_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_family_ptr,
                  rd_u16_le(in + SOCKADDR_IN_OFF_FAMILY));
    }
    if (out_port_host_ptr != 0u) {
        wr_u16_le((uint8_t *)(uintptr_t)out_port_host_ptr,
                  rd_u16_be(in + SOCKADDR_IN_OFF_PORT));
    }
    if (out_addr_net_ptr != 0u) {
        wr_u32_le((uint8_t *)(uintptr_t)out_addr_net_ptr,
                  rd_u32_le(in + SOCKADDR_IN_OFF_ADDR));
    }
    return 1u;
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_get_family(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               SOCKADDR_IN_OFF_FAMILY);
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_get_port_host(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_be((const uint8_t *)(uintptr_t)in_ptr +
                               SOCKADDR_IN_OFF_PORT);
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_get_port_net(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)in_ptr +
                               SOCKADDR_IN_OFF_PORT);
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_get_addr_net(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return INADDR_NONE;
    }
    return rd_u32_le((const uint8_t *)(uintptr_t)in_ptr +
                     SOCKADDR_IN_OFF_ADDR);
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_get_addr_host(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return INADDR_NONE;
    }
    return rd_u32_be((const uint8_t *)(uintptr_t)in_ptr +
                     SOCKADDR_IN_OFF_ADDR);
}

WASM_EXPORT uint32_t winsock16_sockaddr_in_is_zero_pad(uint32_t in_ptr) {
    const uint8_t *in;
    uint32_t i;
    if (in_ptr == 0u) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    for (i = 0u; i < 8u; i++) {
        if (in[SOCKADDR_IN_OFF_ZERO + i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

/* -------------------------------------------------------------------------
 * inet_addr / inet_ntoa (winsock.def @10, @11; BSD/Winsock 1.1 rules)
 * ------------------------------------------------------------------------- */

/*
 * Parses an IPv4 dotted-quad (a.b.c.d, a.b.c, a.b, or a) with decimal,
 * octal (leading 0), or hex (0x/0X) components.
 * Returns network-order in_addr stored in little-endian memory layout
 * (so "1.2.3.4" returns 0x04030201), or INADDR_NONE (0xFFFFFFFF) on error.
 */
WASM_EXPORT uint32_t winsock16_inet_addr(uint32_t str_ptr) {
    const uint8_t *cp;
    uint32_t parts[4];
    uint32_t nparts = 0u;
    uint32_t val;
    uint32_t base;
    uint32_t digits;
    uint32_t host_addr;

    if (str_ptr == 0u) {
        return INADDR_NONE;
    }
    cp = (const uint8_t *)(uintptr_t)str_ptr;
    if (*cp == 0u) {
        return INADDR_NONE;
    }

    for (;;) {
        base = 10u;
        val = 0u;
        digits = 0u;

        if (*cp == '0') {
            base = 8u;
            cp++;
            digits = 1u;
            if (*cp == 'x' || *cp == 'X') {
                base = 16u;
                cp++;
                digits = 0u;
            }
        }

        for (;;) {
            int32_t d = hex_digit_val(*cp);
            if (d < 0 || (uint32_t)d >= base) {
                break;
            }
            /* Overflow guard without 64-bit arithmetic */
            if (val > (0xFFFFFFFFu - (uint32_t)d) / base) {
                return INADDR_NONE;
            }
            val = val * base + (uint32_t)d;
            cp++;
            digits++;
        }

        if (digits == 0u) {
            return INADDR_NONE;
        }

        if (*cp == '.') {
            if (nparts >= 3u) {
                return INADDR_NONE;
            }
            parts[nparts++] = val;
            cp++;
            if (*cp == 0u) {
                return INADDR_NONE;
            }
            continue;
        }
        break;
    }

    if (*cp != 0u && is_ascii_space(*cp) == 0u) {
        return INADDR_NONE;
    }

    parts[nparts++] = val;
    if (nparts == 1u) {
        host_addr = parts[0];
    } else if (nparts == 2u) {
        if (parts[0] > 0xFFu || parts[1] > 0xFFFFFFu) {
            return INADDR_NONE;
        }
        host_addr = (parts[0] << 24) | parts[1];
    } else if (nparts == 3u) {
        if (parts[0] > 0xFFu || parts[1] > 0xFFu || parts[2] > 0xFFFFu) {
            return INADDR_NONE;
        }
        host_addr = (parts[0] << 24) | (parts[1] << 16) | parts[2];
    } else {
        if (parts[0] > 0xFFu || parts[1] > 0xFFu ||
            parts[2] > 0xFFu || parts[3] > 0xFFu) {
            return INADDR_NONE;
        }
        host_addr = (parts[0] << 24) | (parts[1] << 16) |
                    (parts[2] << 8) | parts[3];
    }

    return bswap32(host_addr);
}

static uint32_t fmt_octet(uint8_t *dst, uint32_t v) {
    uint32_t pos = 0u;
    if (v >= 100u) {
        dst[pos++] = (uint8_t)('0' + (v / 100u));
        v %= 100u;
        dst[pos++] = (uint8_t)('0' + (v / 10u));
        dst[pos++] = (uint8_t)('0' + (v % 10u));
    } else if (v >= 10u) {
        dst[pos++] = (uint8_t)('0' + (v / 10u));
        dst[pos++] = (uint8_t)('0' + (v % 10u));
    } else {
        dst[pos++] = (uint8_t)('0' + v);
    }
    return pos;
}

WASM_EXPORT uint32_t winsock16_inet_ntoa_buf(uint32_t in_addr_net,
                                             uint32_t out_ptr,
                                             uint32_t out_cap) {
    uint8_t tmp[16];
    uint32_t pos = 0u;
    uint32_t i;
    uint8_t *out;

    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }

    pos += fmt_octet(tmp + pos, in_addr_net & 0xFFu);
    tmp[pos++] = '.';
    pos += fmt_octet(tmp + pos, (in_addr_net >> 8) & 0xFFu);
    tmp[pos++] = '.';
    pos += fmt_octet(tmp + pos, (in_addr_net >> 16) & 0xFFu);
    tmp[pos++] = '.';
    pos += fmt_octet(tmp + pos, (in_addr_net >> 24) & 0xFFu);
    tmp[pos] = 0u;

    if (pos + 1u > out_cap) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    for (i = 0u; i <= pos; i++) {
        out[i] = tmp[i];
    }
    return pos;
}

WASM_EXPORT uint32_t winsock16_inet_ntoa(uint32_t in_addr_net) {
    winsock16_inet_ntoa_buf(in_addr_net,
                            (uint32_t)(uintptr_t)s_inet_ntoa_buf,
                            16u);
    return (uint32_t)(uintptr_t)s_inet_ntoa_buf;
}

/* Classifies a host-order IPv4 address per IN_CLASSA/B/C in winsock.h */
WASM_EXPORT uint32_t winsock16_addr_class(uint32_t in_addr_host) {
    if ((in_addr_host & 0x80000000u) == 0u) {
        return 0u; /* Class A */
    }
    if ((in_addr_host & 0xC0000000u) == 0x80000000u) {
        return 1u; /* Class B */
    }
    if ((in_addr_host & 0xE0000000u) == 0xC0000000u) {
        return 2u; /* Class C */
    }
    if ((in_addr_host & 0xF0000000u) == 0xE0000000u) {
        return 3u; /* Class D (multicast) */
    }
    return 4u; /* Class E (reserved) */
}

/* -------------------------------------------------------------------------
 * fd_set helpers (FD_SET16 from wowwsock.h, fd_set from winsock.h)
 * Supports up to FD_SETSIZE = 64 sockets.
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t winsock16_fd_setsize(void) {
    return FD_SETSIZE;
}

WASM_EXPORT uint32_t winsock16_fd_set16_size(void) {
    return FD_SET16_SIZE;
}

WASM_EXPORT uint32_t winsock16_fd_set32_size(void) {
    return FD_SET32_SIZE;
}

WASM_EXPORT void winsock16_fd16_zero(uint32_t set_ptr) {
    if (set_ptr == 0u) {
        return;
    }
    wr_u16_le((uint8_t *)(uintptr_t)set_ptr, 0u);
}

WASM_EXPORT uint32_t winsock16_fd16_count(uint32_t set_ptr) {
    if (set_ptr == 0u) {
        return 0u;
    }
    return (uint32_t)rd_u16_le((const uint8_t *)(uintptr_t)set_ptr);
}

WASM_EXPORT uint32_t winsock16_fd16_isset(uint32_t fd, uint32_t set_ptr) {
    const uint8_t *s;
    uint32_t count;
    uint32_t i;
    uint16_t target = (uint16_t)(fd & 0xFFFFu);

    if (set_ptr == 0u) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)set_ptr;
    count = (uint32_t)rd_u16_le(s);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    for (i = 0u; i < count; i++) {
        if (rd_u16_le(s + 2u + i * 2u) == target) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t winsock16_fd16_set(uint32_t fd, uint32_t set_ptr) {
    uint8_t *s;
    uint32_t count;
    uint16_t target = (uint16_t)(fd & 0xFFFFu);

    if (set_ptr == 0u) {
        return 0u;
    }
    if (winsock16_fd16_isset(fd, set_ptr) != 0u) {
        return 1u;
    }
    s = (uint8_t *)(uintptr_t)set_ptr;
    count = (uint32_t)rd_u16_le(s);
    if (count >= FD_SETSIZE) {
        return 0u;
    }
    wr_u16_le(s + 2u + count * 2u, target);
    wr_u16_le(s, (uint16_t)(count + 1u));
    return 1u;
}

WASM_EXPORT uint32_t winsock16_fd16_clr(uint32_t fd, uint32_t set_ptr) {
    uint8_t *s;
    uint32_t count;
    uint32_t i;
    uint16_t target = (uint16_t)(fd & 0xFFFFu);

    if (set_ptr == 0u) {
        return 0u;
    }
    s = (uint8_t *)(uintptr_t)set_ptr;
    count = (uint32_t)rd_u16_le(s);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    for (i = 0u; i < count; i++) {
        if (rd_u16_le(s + 2u + i * 2u) == target) {
            while (i + 1u < count) {
                uint16_t next = rd_u16_le(s + 2u + (i + 1u) * 2u);
                wr_u16_le(s + 2u + i * 2u, next);
                i++;
            }
            wr_u16_le(s, (uint16_t)(count - 1u));
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT void winsock16_fd32_zero(uint32_t set_ptr) {
    if (set_ptr == 0u) {
        return;
    }
    wr_u32_le((uint8_t *)(uintptr_t)set_ptr, 0u);
}

WASM_EXPORT uint32_t winsock16_fd32_count(uint32_t set_ptr) {
    if (set_ptr == 0u) {
        return 0u;
    }
    return rd_u32_le((const uint8_t *)(uintptr_t)set_ptr);
}

WASM_EXPORT uint32_t winsock16_fd32_isset(uint32_t fd, uint32_t set_ptr) {
    const uint8_t *s;
    uint32_t count;
    uint32_t i;

    if (set_ptr == 0u) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)set_ptr;
    count = rd_u32_le(s);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    for (i = 0u; i < count; i++) {
        if (rd_u32_le(s + 4u + i * 4u) == fd) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t winsock16_fd32_set(uint32_t fd, uint32_t set_ptr) {
    uint8_t *s;
    uint32_t count;

    if (set_ptr == 0u) {
        return 0u;
    }
    if (winsock16_fd32_isset(fd, set_ptr) != 0u) {
        return 1u;
    }
    s = (uint8_t *)(uintptr_t)set_ptr;
    count = rd_u32_le(s);
    if (count >= FD_SETSIZE) {
        return 0u;
    }
    wr_u32_le(s + 4u + count * 4u, fd);
    wr_u32_le(s, count + 1u);
    return 1u;
}

WASM_EXPORT uint32_t winsock16_fd32_clr(uint32_t fd, uint32_t set_ptr) {
    uint8_t *s;
    uint32_t count;
    uint32_t i;

    if (set_ptr == 0u) {
        return 0u;
    }
    s = (uint8_t *)(uintptr_t)set_ptr;
    count = rd_u32_le(s);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    for (i = 0u; i < count; i++) {
        if (rd_u32_le(s + 4u + i * 4u) == fd) {
            while (i + 1u < count) {
                uint32_t next = rd_u32_le(s + 4u + (i + 1u) * 4u);
                wr_u32_le(s + 4u + i * 4u, next);
                i++;
            }
            wr_u32_le(s, count - 1u);
            return 1u;
        }
    }
    return 0u;
}

/* Mirrors ConvertFdSet16To32 / ConvertFdSet32To16 in wow32/winsockp.h */
WASM_EXPORT uint32_t winsock16_fd_convert_16to32(uint32_t set16_ptr,
                                                 uint32_t set32_ptr) {
    const uint8_t *s16;
    uint8_t *s32;
    uint32_t count;
    uint32_t i;

    if (set16_ptr == 0u || set32_ptr == 0u) {
        return 0u;
    }
    s16 = (const uint8_t *)(uintptr_t)set16_ptr;
    s32 = (uint8_t *)(uintptr_t)set32_ptr;
    count = (uint32_t)rd_u16_le(s16);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    wr_u32_le(s32, count);
    for (i = 0u; i < count; i++) {
        wr_u32_le(s32 + 4u + i * 4u, (uint32_t)rd_u16_le(s16 + 2u + i * 2u));
    }
    return count;
}

WASM_EXPORT uint32_t winsock16_fd_convert_32to16(uint32_t set32_ptr,
                                                 uint32_t set16_ptr) {
    const uint8_t *s32;
    uint8_t *s16;
    uint32_t count;
    uint32_t i;

    if (set32_ptr == 0u || set16_ptr == 0u) {
        return 0u;
    }
    s32 = (const uint8_t *)(uintptr_t)set32_ptr;
    s16 = (uint8_t *)(uintptr_t)set16_ptr;
    count = rd_u32_le(s32);
    if (count > FD_SETSIZE) {
        count = FD_SETSIZE;
    }
    wr_u16_le(s16, (uint16_t)count);
    for (i = 0u; i < count; i++) {
        wr_u16_le(s16 + 2u + i * 2u,
                  (uint16_t)(rd_u32_le(s32 + 4u + i * 4u) & 0xFFFFu));
    }
    return count;
}

/* -------------------------------------------------------------------------
 * WSAE* error code classifier & FD_* async-select event validator
 * (public/sdk/inc/winsock.h, base/mvdm/wow16/winsock/winsock.def)
 * ------------------------------------------------------------------------- */

/*
 * Returns:
 *   0 = not a defined WinSock 1.1 error code
 *   1 = Microsoft C / base error (10004, 10009, 10013, 10014, 10022, 10024)
 *   2 = Berkeley socket error (10035..10071, 10101)
 *   3 = Extended WinSock startup/init error (10091..10093)
 *   4 = Resolver / host database error (11001..11004)
 */
WASM_EXPORT uint32_t winsock16_wsa_error_category(uint32_t code) {
    switch (code) {
    case WSAEINTR:
    case WSAEBADF:
    case WSAEACCES:
    case WSAEFAULT:
    case WSAEINVAL:
    case WSAEMFILE:
        return 1u;
    case WSASYSNOTREADY:
    case WSAVERNOTSUPPORTED:
    case WSANOTINITIALISED:
        return 3u;
    case WSAHOST_NOT_FOUND:
    case WSATRY_AGAIN:
    case WSANO_RECOVERY:
    case WSANO_DATA:
        return 4u;
    case WSAEDISCON:
        return 2u;
    default:
        if (code >= WSAEWOULDBLOCK && code <= WSAEREMOTE) {
            return 2u;
        }
        return 0u;
    }
}

WASM_EXPORT uint32_t winsock16_wsa_is_valid_error(uint32_t code) {
    return (winsock16_wsa_error_category(code) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t winsock16_wsa_is_retryable(uint32_t code) {
    return (code == WSAEWOULDBLOCK ||
            code == WSAEINPROGRESS ||
            code == WSAEALREADY ||
            code == WSAEINTR ||
            code == WSATRY_AGAIN) ? 1u : 0u;
}

WASM_EXPORT uint32_t winsock16_wsa_error_name(uint32_t code) {
    const char *s = "";
    switch (code) {
    case WSAEINTR:           s = "WSAEINTR"; break;
    case WSAEBADF:           s = "WSAEBADF"; break;
    case WSAEACCES:          s = "WSAEACCES"; break;
    case WSAEFAULT:          s = "WSAEFAULT"; break;
    case WSAEINVAL:          s = "WSAEINVAL"; break;
    case WSAEMFILE:          s = "WSAEMFILE"; break;
    case WSAEWOULDBLOCK:     s = "WSAEWOULDBLOCK"; break;
    case WSAEINPROGRESS:     s = "WSAEINPROGRESS"; break;
    case WSAEALREADY:        s = "WSAEALREADY"; break;
    case WSAENOTSOCK:        s = "WSAENOTSOCK"; break;
    case WSAEDESTADDRREQ:    s = "WSAEDESTADDRREQ"; break;
    case WSAEMSGSIZE:        s = "WSAEMSGSIZE"; break;
    case WSAEPROTOTYPE:      s = "WSAEPROTOTYPE"; break;
    case WSAENOPROTOOPT:     s = "WSAENOPROTOOPT"; break;
    case WSAEPROTONOSUPPORT: s = "WSAEPROTONOSUPPORT"; break;
    case WSAESOCKTNOSUPPORT: s = "WSAESOCKTNOSUPPORT"; break;
    case WSAEOPNOTSUPP:      s = "WSAEOPNOTSUPP"; break;
    case WSAEPFNOSUPPORT:    s = "WSAEPFNOSUPPORT"; break;
    case WSAEAFNOSUPPORT:    s = "WSAEAFNOSUPPORT"; break;
    case WSAEADDRINUSE:      s = "WSAEADDRINUSE"; break;
    case WSAEADDRNOTAVAIL:   s = "WSAEADDRNOTAVAIL"; break;
    case WSAENETDOWN:        s = "WSAENETDOWN"; break;
    case WSAENETUNREACH:     s = "WSAENETUNREACH"; break;
    case WSAENETRESET:       s = "WSAENETRESET"; break;
    case WSAECONNABORTED:    s = "WSAECONNABORTED"; break;
    case WSAECONNRESET:      s = "WSAECONNRESET"; break;
    case WSAENOBUFS:         s = "WSAENOBUFS"; break;
    case WSAEISCONN:         s = "WSAEISCONN"; break;
    case WSAENOTCONN:        s = "WSAENOTCONN"; break;
    case WSAESHUTDOWN:       s = "WSAESHUTDOWN"; break;
    case WSAETOOMANYREFS:    s = "WSAETOOMANYREFS"; break;
    case WSAETIMEDOUT:       s = "WSAETIMEDOUT"; break;
    case WSAECONNREFUSED:    s = "WSAECONNREFUSED"; break;
    case WSAELOOP:           s = "WSAELOOP"; break;
    case WSAENAMETOOLONG:    s = "WSAENAMETOOLONG"; break;
    case WSAEHOSTDOWN:       s = "WSAEHOSTDOWN"; break;
    case WSAEHOSTUNREACH:    s = "WSAEHOSTUNREACH"; break;
    case WSAENOTEMPTY:       s = "WSAENOTEMPTY"; break;
    case WSAEPROCLIM:        s = "WSAEPROCLIM"; break;
    case WSAEUSERS:          s = "WSAEUSERS"; break;
    case WSAEDQUOT:          s = "WSAEDQUOT"; break;
    case WSAESTALE:          s = "WSAESTALE"; break;
    case WSAEREMOTE:         s = "WSAEREMOTE"; break;
    case WSASYSNOTREADY:     s = "WSASYSNOTREADY"; break;
    case WSAVERNOTSUPPORTED: s = "WSAVERNOTSUPPORTED"; break;
    case WSANOTINITIALISED:  s = "WSANOTINITIALISED"; break;
    case WSAEDISCON:         s = "WSAEDISCON"; break;
    case WSAHOST_NOT_FOUND:  s = "WSAHOST_NOT_FOUND"; break;
    case WSATRY_AGAIN:       s = "WSATRY_AGAIN"; break;
    case WSANO_RECOVERY:     s = "WSANO_RECOVERY"; break;
    case WSANO_DATA:         s = "WSANO_DATA"; break;
    default:                 break;
    }
    return (uint32_t)(uintptr_t)s;
}

WASM_EXPORT uint32_t winsock16_fd_event_is_valid(uint32_t events) {
    return ((events & ~FD_ALL_EVENTS) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t winsock16_fd_event_normalize(uint32_t events) {
    return events & FD_ALL_EVENTS;
}

WASM_EXPORT uint32_t winsock16_fd_event_count(uint32_t events) {
    uint32_t m = events & FD_ALL_EVENTS;
    uint32_t count = 0u;
    while (m != 0u) {
        count += (m & 1u);
        m >>= 1;
    }
    return count;
}

WASM_EXPORT uint32_t winsock16_fd_event_has(uint32_t events, uint32_t flag) {
    if (flag == 0u || (flag & ~FD_ALL_EVENTS) != 0u) {
        return 0u;
    }
    return ((events & flag) == flag) ? 1u : 0u;
}

WASM_EXPORT uint32_t winsock16_af_is_valid(uint32_t af) {
    return (af < AF_MAX) ? 1u : 0u;
}

/* Matches exported ordinals in base/mvdm/wow16/winsock/winsock.def */
WASM_EXPORT uint32_t winsock16_ordinal_is_valid(uint32_t ordinal) {
    if (ordinal >= 1u && ordinal <= 23u) {
        return 1u;
    }
    if (ordinal >= 51u && ordinal <= 57u) {
        return 1u;
    }
    if (ordinal >= 101u && ordinal <= 116u) {
        return 1u;
    }
    if (ordinal == 151u || ordinal == 500u) {
        return 1u;
    }
    return 0u;
}
