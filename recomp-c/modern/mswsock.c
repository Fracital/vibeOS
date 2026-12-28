/*
 * Modern Windows mswsock.dll (Microsoft Windows Sockets Extensions) core
 * routines ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Winsock Extensions SDK contracts:
 *       mswsock.h   (WSAID_TRANSMITFILE, WSAID_ACCEPTEX,
 *                    WSAID_GETACCEPTEXSOCKADDRS, WSAID_TRANSMITPACKETS,
 *                    WSAID_CONNECTEX, WSAID_DISCONNECTEX,
 *                    WSAID_WSARECVMSG, WSAID_WSASENDMSG,
 *                    GetAcceptExSockaddrs, SO_UPDATE_ACCEPT_CONTEXT,
 *                    SO_UPDATE_CONNECT_CONTEXT, SO_CONNECT_TIME,
 *                    SO_OPENTYPE, SO_BSP_STATE, TF_*, TP_*,
 *                    TRANSMIT_FILE_BUFFERS, TRANSMIT_PACKETS_ELEMENT)
 *       ws2def.h    (WSACMSGHDR, WSAMSG, WSABUF, SOCKADDR, SOCKADDR_IN,
 *                    SOCKADDR_IN6, AF_*, SOL_SOCKET, WSA_CMSGHDR_ALIGN,
 *                    WSA_CMSGDATA_ALIGN, WSA_CMSG_FIRSTHDR,
 *                    WSA_CMSG_NXTHDR, WSA_CMSG_DATA, WSA_CMSG_SPACE,
 *                    WSA_CMSG_LEN, SIO_GET_EXTENSION_FUNCTION_POINTER)
 *       winerror.h  (ERROR_SUCCESS, WSAEFAULT, WSAEINVAL,
 *                    WSAENOTSOCK, WSAENOPROTOOPT, WSAEMSGSIZE,
 *                    WSA_INVALID_PARAMETER, WSAEOPNOTSUPP, WSAEAFNOSUPPORT,
 *                    WSAENOBUFS, WSA_IO_PENDING)
 *
 * Zero imports, static pools, nolibc/freestanding, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Winsock types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t UINT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t SIZE_T;
typedef int32_t  INT;
typedef int32_t  BOOL;
typedef uint32_t SOCKET;
typedef uint32_t ADDRESS_FAMILY;

#define TRUE           1
#define FALSE          0
#define INVALID_SOCKET ((SOCKET)0xFFFFFFFFu)
#define SOCKET_ERROR   (-1)

typedef struct MSW_GUID {
    uint32_t Data1;
    uint16_t Data2;
    uint16_t Data3;
    uint8_t  Data4[8];
} MSW_GUID;

typedef struct MSW_SOCKADDR {
    uint16_t sa_family;
    uint8_t  sa_data[14];
} MSW_SOCKADDR;

typedef struct MSW_IN_ADDR {
    uint8_t s_b1, s_b2, s_b3, s_b4;
} MSW_IN_ADDR;

typedef struct MSW_SOCKADDR_IN {
    uint16_t    sin_family;
    uint16_t    sin_port;
    MSW_IN_ADDR sin_addr;
    uint8_t     sin_zero[8];
} MSW_SOCKADDR_IN;

typedef struct MSW_IN6_ADDR {
    uint8_t byte[16];
} MSW_IN6_ADDR;

typedef struct MSW_SOCKADDR_IN6 {
    uint16_t     sin6_family;
    uint16_t     sin6_port;
    uint32_t     sin6_flowinfo;
    MSW_IN6_ADDR sin6_addr;
    uint32_t     sin6_scope_id;
} MSW_SOCKADDR_IN6;

typedef struct MSW_WSABUF {
    uint32_t len;
    uint32_t buf; /* guest/linear-memory pointer */
} MSW_WSABUF;

typedef struct MSW_WSACMSGHDR {
    uint32_t cmsg_len;
    int32_t  cmsg_level;
    int32_t  cmsg_type;
} MSW_WSACMSGHDR;

typedef struct MSW_WSAMSG {
    uint32_t name;          /* LPSOCKADDR */
    int32_t  namelen;
    uint32_t lpBuffers;     /* LPWSABUF */
    uint32_t dwBufferCount;
    MSW_WSABUF Control;
    uint32_t dwFlags;
} MSW_WSAMSG;

typedef struct MSW_TRANSMIT_FILE_BUFFERS {
    uint32_t Head;
    uint32_t HeadLength;
    uint32_t Tail;
    uint32_t TailLength;
} MSW_TRANSMIT_FILE_BUFFERS;

typedef struct MSW_TRANSMIT_PACKETS_ELEMENT {
    uint32_t dwElFlags;
    uint32_t cLength;
    uint64_t nFileOffset; /* overlaps pBuffer on ILP32 */
    uint32_t hFile;       /* HANDLE */
} MSW_TRANSMIT_PACKETS_ELEMENT;

typedef struct MSW_ACCEPTEX_LAYOUT {
    uint32_t data_offset;
    uint32_t data_length;
    uint32_t local_offset;
    uint32_t local_length;
    uint32_t remote_offset;
    uint32_t remote_length;
    uint32_t total_required;
    int32_t  error;
} MSW_ACCEPTEX_LAYOUT;

typedef struct MSW_SOCKET_ADDRESS {
    uint32_t lpSockaddr;
    int32_t  iSockaddrLength;
} MSW_SOCKET_ADDRESS;

typedef struct MSW_CSADDR_INFO {
    MSW_SOCKET_ADDRESS LocalAddr;
    MSW_SOCKET_ADDRESS RemoteAddr;
    int32_t            iSocketType;
    int32_t            iProtocol;
} MSW_CSADDR_INFO;

/* ---- Standard Winsock / Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS           0u
#define WSA_INVALID_HANDLE      6u
#define WSA_NOT_ENOUGH_MEMORY   8u
#define WSA_INVALID_PARAMETER   87u
#define WSA_IO_PENDING          997u
#define WSAEFAULT               10014u
#define WSAEINVAL               10022u
#define WSAENOTSOCK             10038u
#define WSAEMSGSIZE             10040u
#define WSAENOPROTOOPT          10042u
#define WSAEOPNOTSUPP           10045u
#define WSAEAFNOSUPPORT         10047u
#define WSAENOBUFS              10055u
#define WSANO_DATA              11004u

/* ---- Address families (ws2def.h) ---- */

#define AF_UNSPEC               0u
#define AF_UNIX                 1u
#define AF_INET                 2u
#define AF_INET6                23u
#define AF_IRDA                 26u
#define AF_BTH                  32u

/* ---- Socket levels & options (ws2def.h, mswsock.h) ---- */

#define SOL_SOCKET              0xFFFFu
#define SO_OPENTYPE             0x7008u
#define SO_SYNCHRONOUS_ALERT    0x10u
#define SO_SYNCHRONOUS_NONALERT 0x20u
#define SO_UPDATE_ACCEPT_CONTEXT  0x700Bu
#define SO_CONNECT_TIME         0x700Cu
#define SO_UPDATE_CONNECT_CONTEXT 0x7010u
#define SO_BSP_STATE            0x1009u

/* ---- TransmitFile / TransmitPackets / DisconnectEx flags (mswsock.h) ---- */

#define TF_DISCONNECT           0x01u
#define TF_REUSE_SOCKET         0x02u
#define TF_WRITE_BEHIND         0x04u
#define TF_USE_DEFAULT_WORKER   0x00u
#define TF_USE_SYSTEM_THREAD    0x10u
#define TF_USE_KERNEL_APC       0x20u
#define TF_VALID_MASK           (TF_DISCONNECT | TF_REUSE_SOCKET | \
                                 TF_WRITE_BEHIND | TF_USE_SYSTEM_THREAD | \
                                 TF_USE_KERNEL_APC)

#define TP_DISCONNECT           TF_DISCONNECT
#define TP_REUSE_SOCKET         TF_REUSE_SOCKET
#define TP_USE_DEFAULT_WORKER   TF_USE_DEFAULT_WORKER
#define TP_USE_SYSTEM_THREAD    TF_USE_SYSTEM_THREAD
#define TP_USE_KERNEL_APC       TF_USE_KERNEL_APC
#define TP_VALID_MASK           (TP_DISCONNECT | TP_REUSE_SOCKET | \
                                 TP_USE_SYSTEM_THREAD | TP_USE_KERNEL_APC)

#define TP_ELEMENT_MEMORY       0x01u
#define TP_ELEMENT_FILE         0x02u
#define TP_ELEMENT_EOP          0x04u
#define TP_ELEMENT_VALID_MASK   (TP_ELEMENT_MEMORY | TP_ELEMENT_FILE | TP_ELEMENT_EOP)

#define DISCONNECTEX_VALID_MASK (TF_REUSE_SOCKET)

/* ---- WSAIoctl code (ws2def.h) ---- */

#define SIO_GET_EXTENSION_FUNCTION_POINTER 0xC8000006u

/* ---- Extension IDs ---- */

#define MSW_EXT_NONE                 0u
#define MSW_EXT_TRANSMITFILE         1u
#define MSW_EXT_ACCEPTEX             2u
#define MSW_EXT_GETACCEPTEXSOCKADDRS 3u
#define MSW_EXT_TRANSMITPACKETS      4u
#define MSW_EXT_CONNECTEX            5u
#define MSW_EXT_DISCONNECTEX         6u
#define MSW_EXT_WSARECVMSG           7u
#define MSW_EXT_WSASENDMSG           8u
#define MSW_EXT_COUNT                8u

/* ---- AcceptEx address overhead (mswsock.h) ---- */

#define MSW_ACCEPTEX_ADDR_OVERHEAD   16u
#define MSW_SOCKADDR_IN_SIZE         16u
#define MSW_SOCKADDR_IN6_SIZE        28u
#define MSW_CSADDR_INFO_SIZE         24u

/* ---- WSACMSGHDR alignment (ws2def.h, ILP32 wasm32) ---- */

#define MSW_CMSGHDR_ALIGN_VAL        4u
#define MSW_CMSGDATA_ALIGN_VAL       4u
#define MSW_CMSGHDR_SIZE             12u

/* ---- Static freestanding memory helpers ---- */

INTERNAL void msw_memzero(void *dst, size_t n) {
    uint8_t *p = (uint8_t *)dst;
    while (n--) {
        *p++ = 0;
    }
}

INTERNAL void msw_memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    while (n--) {
        *d++ = *s++;
    }
}

INTERNAL int msw_memcmp(const void *a, const void *b, size_t n) {
    const uint8_t *x = (const uint8_t *)a;
    const uint8_t *y = (const uint8_t *)b;
    while (n--) {
        if (*x != *y) {
            return (int)*x - (int)*y;
        }
        x++;
        y++;
    }
    return 0;
}

INTERNAL int msw_guid_equal(const MSW_GUID *a, const MSW_GUID *b) {
    return a && b &&
           a->Data1 == b->Data1 &&
           a->Data2 == b->Data2 &&
           a->Data3 == b->Data3 &&
           msw_memcmp(a->Data4, b->Data4, 8) == 0;
}

INTERNAL int msw_add_overflow_u32(uint32_t a, uint32_t b, uint32_t *out) {
    uint32_t sum = a + b;
    if (sum < a) {
        return 1;
    }
    *out = sum;
    return 0;
}

INTERNAL uint32_t msw_align_up(uint32_t val, uint32_t align) {
    if (align <= 1u || (align & (align - 1u)) != 0u) {
        return val;
    }
    uint32_t mask = align - 1u;
    if (val > 0xFFFFFFFFu - mask) {
        return 0xFFFFFFFFu;
    }
    return (val + mask) & ~mask;
}

/* ---- Static pools & module state ---- */

#define MSW_SCRATCH_SIZE 4096u
#define MSW_POOL_SIZE    65536u
#define MSW_MAX_EXT_REG  16u

typedef struct MSW_EXT_ENTRY {
    uint32_t id;
    uint32_t fn_token;
    MSW_GUID guid;
    const char *name;
    uint8_t active;
    uint8_t reserved[3];
} MSW_EXT_ENTRY;

static uint32_t g_last_error = ERROR_SUCCESS;
static uint8_t  g_scratch[MSW_SCRATCH_SIZE];
static uint8_t  g_pool[MSW_POOL_SIZE];
static uint32_t g_pool_used = 0;
static uint32_t g_ext_count = 0;
static MSW_EXT_ENTRY g_ext_table[MSW_MAX_EXT_REG];

/* Canonical WSAID GUIDs from Windows SDK mswsock.h */
static const MSW_GUID k_wsaid_transmitfile = {
    0xb5367df0u, 0xcbacu, 0x11cfu,
    { 0x95u, 0xcau, 0x00u, 0x80u, 0x5fu, 0x48u, 0xa1u, 0x92u }
};
static const MSW_GUID k_wsaid_acceptex = {
    0xb5367df1u, 0xcbacu, 0x11cfu,
    { 0x95u, 0xcau, 0x00u, 0x80u, 0x5fu, 0x48u, 0xa1u, 0x92u }
};
static const MSW_GUID k_wsaid_getacceptexsockaddrs = {
    0xb5367df2u, 0xcbacu, 0x11cfu,
    { 0x95u, 0xcau, 0x00u, 0x80u, 0x5fu, 0x48u, 0xa1u, 0x92u }
};
static const MSW_GUID k_wsaid_transmitpackets = {
    0xd9689da0u, 0x1f90u, 0x11d3u,
    { 0x99u, 0x71u, 0x00u, 0xc0u, 0x4fu, 0x68u, 0xc8u, 0x76u }
};
static const MSW_GUID k_wsaid_connectex = {
    0x25a207b9u, 0xddf3u, 0x4660u,
    { 0x8eu, 0xe9u, 0x76u, 0xe5u, 0x8cu, 0x74u, 0x06u, 0x3eu }
};
static const MSW_GUID k_wsaid_disconnectex = {
    0x7fda2e11u, 0x8630u, 0x436fu,
    { 0xa0u, 0x31u, 0xf5u, 0x36u, 0xa6u, 0xeeu, 0xc1u, 0x57u }
};
static const MSW_GUID k_wsaid_wsarecvmsg = {
    0xf689d7c8u, 0x6f1fu, 0x436bu,
    { 0x8au, 0x53u, 0xe5u, 0x4fu, 0xe3u, 0x51u, 0xc3u, 0x22u }
};
static const MSW_GUID k_wsaid_wsasendmsg = {
    0xa441e712u, 0x754fu, 0x43cau,
    { 0x84u, 0xa7u, 0x0du, 0xeeu, 0x44u, 0xcfu, 0x60u, 0x6du }
};

INTERNAL void msw_init_ext_table(void) {
    if (g_ext_count != 0u) {
        return;
    }
    const struct {
        uint32_t id;
        const MSW_GUID *guid;
        const char *name;
    } builtins[MSW_EXT_COUNT] = {
        { MSW_EXT_TRANSMITFILE,         &k_wsaid_transmitfile,         "TransmitFile" },
        { MSW_EXT_ACCEPTEX,             &k_wsaid_acceptex,             "AcceptEx" },
        { MSW_EXT_GETACCEPTEXSOCKADDRS, &k_wsaid_getacceptexsockaddrs, "GetAcceptExSockaddrs" },
        { MSW_EXT_TRANSMITPACKETS,      &k_wsaid_transmitpackets,      "TransmitPackets" },
        { MSW_EXT_CONNECTEX,            &k_wsaid_connectex,            "ConnectEx" },
        { MSW_EXT_DISCONNECTEX,         &k_wsaid_disconnectex,         "DisconnectEx" },
        { MSW_EXT_WSARECVMSG,           &k_wsaid_wsarecvmsg,           "WSARecvMsg" },
        { MSW_EXT_WSASENDMSG,           &k_wsaid_wsasendmsg,           "WSASendMsg" }
    };

    for (uint32_t i = 0; i < MSW_EXT_COUNT; i++) {
        g_ext_table[i].id = builtins[i].id;
        g_ext_table[i].fn_token = 0x53000000u + builtins[i].id;
        g_ext_table[i].guid = *builtins[i].guid;
        g_ext_table[i].name = builtins[i].name;
        g_ext_table[i].active = 1u;
    }
    g_ext_count = MSW_EXT_COUNT;
}

/* ---- Module state & scratch/pool exports ---- */

WASM_EXPORT void mswsock_reset(void) {
    g_last_error = ERROR_SUCCESS;
    g_pool_used = 0u;
    g_ext_count = 0u;
    msw_memzero(g_scratch, sizeof(g_scratch));
    msw_memzero(g_ext_table, sizeof(g_ext_table));
    msw_init_ext_table();
}

WASM_EXPORT DWORD mswsock_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void mswsock_set_last_error(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT uint32_t mswsock_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t mswsock_scratch_size(void) {
    return MSW_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t mswsock_pool_alloc(uint32_t size) {
    uint32_t aligned = msw_align_up(size, 8u);
    if (size == 0u || aligned == 0xFFFFFFFFu) {
        g_last_error = WSAEINVAL;
        return 0u;
    }
    uint32_t next = 0u;
    if (msw_add_overflow_u32(g_pool_used, aligned, &next) || next > MSW_POOL_SIZE) {
        g_last_error = WSA_NOT_ENOUGH_MEMORY;
        return 0u;
    }
    uint32_t ptr = (uint32_t)(uintptr_t)&g_pool[g_pool_used];
    msw_memzero(&g_pool[g_pool_used], aligned);
    g_pool_used = next;
    g_last_error = ERROR_SUCCESS;
    return ptr;
}

WASM_EXPORT uint32_t mswsock_pool_used(void) {
    return g_pool_used;
}

WASM_EXPORT void mswsock_pool_reset(void) {
    g_pool_used = 0u;
}

/* ---- WSAID extension GUID registry ---- */

WASM_EXPORT uint32_t mswsock_wsaid_count(void) {
    msw_init_ext_table();
    return g_ext_count;
}

WASM_EXPORT uint32_t mswsock_wsaid_lookup(const MSW_GUID *guid) {
    msw_init_ext_table();
    if (!guid) {
        g_last_error = WSAEFAULT;
        return MSW_EXT_NONE;
    }
    for (uint32_t i = 0; i < g_ext_count; i++) {
        if (g_ext_table[i].active && msw_guid_equal(&g_ext_table[i].guid, guid)) {
            g_last_error = ERROR_SUCCESS;
            return g_ext_table[i].id;
        }
    }
    g_last_error = WSAEINVAL;
    return MSW_EXT_NONE;
}

WASM_EXPORT uint32_t mswsock_wsaid_get_guid(uint32_t ext_id, MSW_GUID *out_guid) {
    msw_init_ext_table();
    if (!out_guid) {
        g_last_error = WSAEFAULT;
        return 0u;
    }
    for (uint32_t i = 0; i < g_ext_count; i++) {
        if (g_ext_table[i].active && g_ext_table[i].id == ext_id) {
            *out_guid = g_ext_table[i].guid;
            g_last_error = ERROR_SUCCESS;
            return 1u;
        }
    }
    g_last_error = WSAEINVAL;
    return 0u;
}

WASM_EXPORT uint32_t mswsock_wsaid_get_name(uint32_t ext_id) {
    msw_init_ext_table();
    for (uint32_t i = 0; i < g_ext_count; i++) {
        if (g_ext_table[i].active && g_ext_table[i].id == ext_id) {
            g_last_error = ERROR_SUCCESS;
            return (uint32_t)(uintptr_t)g_ext_table[i].name;
        }
    }
    g_last_error = WSAEINVAL;
    return 0u;
}

WASM_EXPORT uint32_t mswsock_wsaid_get_token(const MSW_GUID *guid) {
    msw_init_ext_table();
    if (!guid) {
        g_last_error = WSAEFAULT;
        return 0u;
    }
    for (uint32_t i = 0; i < g_ext_count; i++) {
        if (g_ext_table[i].active && msw_guid_equal(&g_ext_table[i].guid, guid)) {
            g_last_error = ERROR_SUCCESS;
            return g_ext_table[i].fn_token;
        }
    }
    g_last_error = WSAEOPNOTSUPP;
    return 0u;
}

WASM_EXPORT uint32_t mswsock_wsaid_register(const MSW_GUID *guid, uint32_t fn_token) {
    msw_init_ext_table();
    if (!guid || fn_token == 0u) {
        g_last_error = WSAEINVAL;
        return 0u;
    }
    for (uint32_t i = 0; i < g_ext_count; i++) {
        if (g_ext_table[i].active && msw_guid_equal(&g_ext_table[i].guid, guid)) {
            g_ext_table[i].fn_token = fn_token;
            g_last_error = ERROR_SUCCESS;
            return g_ext_table[i].id;
        }
    }
    if (g_ext_count >= MSW_MAX_EXT_REG) {
        g_last_error = WSAENOBUFS;
        return 0u;
    }
    uint32_t idx = g_ext_count++;
    g_ext_table[idx].id = idx + 1u;
    g_ext_table[idx].fn_token = fn_token;
    g_ext_table[idx].guid = *guid;
    g_ext_table[idx].name = "CustomExtension";
    g_ext_table[idx].active = 1u;
    g_last_error = ERROR_SUCCESS;
    return g_ext_table[idx].id;
}

WASM_EXPORT int32_t mswsock_wsaioctl_get_ext_fn(
    uint32_t ioctl_code,
    const MSW_GUID *in_buf,
    uint32_t in_len,
    uint32_t *out_token,
    uint32_t out_len,
    uint32_t *out_bytes_returned
) {
    msw_init_ext_table();
    if (ioctl_code != SIO_GET_EXTENSION_FUNCTION_POINTER) {
        g_last_error = WSAEOPNOTSUPP;
        return SOCKET_ERROR;
    }
    if (!in_buf || !out_token || in_len < sizeof(MSW_GUID) || out_len < sizeof(uint32_t)) {
        g_last_error = WSAEFAULT;
        return SOCKET_ERROR;
    }
    uint32_t token = mswsock_wsaid_get_token(in_buf);
    if (token == 0u) {
        return SOCKET_ERROR;
    }
    *out_token = token;
    if (out_bytes_returned) {
        *out_bytes_returned = (uint32_t)sizeof(uint32_t);
    }
    g_last_error = ERROR_SUCCESS;
    return 0;
}

/* ---- Sockaddr & GetAcceptExSockaddrs buffer layout ---- */

WASM_EXPORT uint32_t mswsock_sockaddr_min_size(uint32_t family) {
    switch (family) {
        case AF_INET:  return MSW_SOCKADDR_IN_SIZE;
        case AF_INET6: return MSW_SOCKADDR_IN6_SIZE;
        case AF_UNIX:  return 2u;
        case AF_UNSPEC: return 2u;
        default:       return 0u;
    }
}

WASM_EXPORT DWORD mswsock_validate_sockaddr(const uint8_t *sa, uint32_t sa_len, uint32_t allow_unspec) {
    if (!sa) {
        return WSAEFAULT;
    }
    if (sa_len < 2u) {
        return WSAEINVAL;
    }
    uint16_t family = (uint16_t)((uint16_t)sa[0] | ((uint16_t)sa[1] << 8));
    if (family == AF_UNSPEC) {
        return allow_unspec ? ERROR_SUCCESS : WSAEAFNOSUPPORT;
    }
    uint32_t min_sz = mswsock_sockaddr_min_size(family);
    if (min_sz == 0u) {
        return WSAEAFNOSUPPORT;
    }
    if (sa_len < min_sz) {
        return WSAEINVAL;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD mswsock_acceptex_calc_layout(
    uint32_t buffer_cap,
    uint32_t recv_data_len,
    uint32_t local_addr_len,
    uint32_t remote_addr_len,
    MSW_ACCEPTEX_LAYOUT *out_layout
) {
    if (!out_layout) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    msw_memzero(out_layout, sizeof(*out_layout));

    if (local_addr_len < MSW_ACCEPTEX_ADDR_OVERHEAD + 2u ||
        remote_addr_len < MSW_ACCEPTEX_ADDR_OVERHEAD + 2u) {
        out_layout->error = (int32_t)WSAEINVAL;
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }

    uint32_t local_off = recv_data_len;
    uint32_t remote_off = 0u;
    uint32_t total = 0u;
    if (msw_add_overflow_u32(local_off, local_addr_len, &remote_off) ||
        msw_add_overflow_u32(remote_off, remote_addr_len, &total)) {
        out_layout->error = (int32_t)WSAEINVAL;
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }

    out_layout->data_offset = 0u;
    out_layout->data_length = recv_data_len;
    out_layout->local_offset = local_off;
    out_layout->local_length = local_addr_len;
    out_layout->remote_offset = remote_off;
    out_layout->remote_length = remote_addr_len;
    out_layout->total_required = total;

    if (buffer_cap < total) {
        out_layout->error = (int32_t)WSAENOBUFS;
        g_last_error = WSAENOBUFS;
        return WSAENOBUFS;
    }

    out_layout->error = (int32_t)ERROR_SUCCESS;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT void GetAcceptExSockaddrs(
    uint8_t *lpOutputBuffer,
    DWORD dwReceiveDataLength,
    DWORD dwLocalAddressLength,
    DWORD dwRemoteAddressLength,
    uint32_t *LocalSockaddr,
    INT *LocalSockaddrLength,
    uint32_t *RemoteSockaddr,
    INT *RemoteSockaddrLength
) {
    if (!lpOutputBuffer || !LocalSockaddr || !LocalSockaddrLength ||
        !RemoteSockaddr || !RemoteSockaddrLength) {
        g_last_error = WSAEFAULT;
        return;
    }

    *LocalSockaddr = 0u;
    *LocalSockaddrLength = 0;
    *RemoteSockaddr = 0u;
    *RemoteSockaddrLength = 0;

    if (dwLocalAddressLength < MSW_ACCEPTEX_ADDR_OVERHEAD + 2u ||
        dwRemoteAddressLength < MSW_ACCEPTEX_ADDR_OVERHEAD + 2u) {
        g_last_error = WSAEINVAL;
        return;
    }

    uint32_t local_off = dwReceiveDataLength;
    uint32_t remote_off = 0u;
    uint32_t total = 0u;
    if (msw_add_overflow_u32(local_off, dwLocalAddressLength, &remote_off) ||
        msw_add_overflow_u32(remote_off, dwRemoteAddressLength, &total)) {
        g_last_error = WSAEINVAL;
        return;
    }

    uint8_t *local_ptr = lpOutputBuffer + local_off;
    uint8_t *remote_ptr = lpOutputBuffer + remote_off;

    /* Determine effective sockaddr lengths from family when recognized. */
    uint16_t local_fam = (uint16_t)((uint16_t)local_ptr[0] | ((uint16_t)local_ptr[1] << 8));
    uint16_t remote_fam = (uint16_t)((uint16_t)remote_ptr[0] | ((uint16_t)remote_ptr[1] << 8));

    uint32_t max_local = dwLocalAddressLength - MSW_ACCEPTEX_ADDR_OVERHEAD;
    uint32_t max_remote = dwRemoteAddressLength - MSW_ACCEPTEX_ADDR_OVERHEAD;

    uint32_t eff_local = mswsock_sockaddr_min_size(local_fam);
    uint32_t eff_remote = mswsock_sockaddr_min_size(remote_fam);

    if (eff_local == 0u || eff_local > max_local) {
        eff_local = max_local;
    }
    if (eff_remote == 0u || eff_remote > max_remote) {
        eff_remote = max_remote;
    }

    *LocalSockaddr = (uint32_t)(uintptr_t)local_ptr;
    *LocalSockaddrLength = (INT)eff_local;
    *RemoteSockaddr = (uint32_t)(uintptr_t)remote_ptr;
    *RemoteSockaddrLength = (INT)eff_remote;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD mswsock_acceptex_build_buffer(
    uint8_t *out_buf,
    uint32_t out_cap,
    const uint8_t *init_data,
    uint32_t init_data_len,
    const uint8_t *local_sa,
    uint32_t local_sa_len,
    uint32_t local_slot_len,
    const uint8_t *remote_sa,
    uint32_t remote_sa_len,
    uint32_t remote_slot_len
) {
    MSW_ACCEPTEX_LAYOUT layout;
    if (!out_buf || !local_sa || !remote_sa) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    if (init_data_len > 0u && !init_data) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    DWORD err = mswsock_acceptex_calc_layout(
        out_cap, init_data_len, local_slot_len, remote_slot_len, &layout);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (local_sa_len > local_slot_len - MSW_ACCEPTEX_ADDR_OVERHEAD ||
        remote_sa_len > remote_slot_len - MSW_ACCEPTEX_ADDR_OVERHEAD) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    err = mswsock_validate_sockaddr(local_sa, local_sa_len, 0u);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    err = mswsock_validate_sockaddr(remote_sa, remote_sa_len, 0u);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }

    msw_memzero(out_buf, layout.total_required);
    if (init_data_len > 0u) {
        msw_memcpy(out_buf, init_data, init_data_len);
    }
    msw_memcpy(out_buf + layout.local_offset, local_sa, local_sa_len);
    msw_memcpy(out_buf + layout.remote_offset, remote_sa, remote_sa_len);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- WSACMSGHDR ancillary control message walk & append ---- */

WASM_EXPORT uint32_t mswsock_cmsg_hdr_align(uint32_t length) {
    return msw_align_up(length, MSW_CMSGHDR_ALIGN_VAL);
}

WASM_EXPORT uint32_t mswsock_cmsg_data_align(uint32_t length) {
    return msw_align_up(length, MSW_CMSGDATA_ALIGN_VAL);
}

WASM_EXPORT uint32_t mswsock_cmsg_data_align_n(uint32_t length, BYTE align) {
    if (align == 0u || (align & (BYTE)(align - 1u)) != 0u) {
        g_last_error = WSAEINVAL;
        return 0xFFFFFFFFu;
    }
    g_last_error = ERROR_SUCCESS;
    return msw_align_up(length, (uint32_t)align);
}

WASM_EXPORT uint32_t mswsock_cmsg_len(uint32_t data_len) {
    uint32_t hdr_aligned = msw_align_up(MSW_CMSGHDR_SIZE, MSW_CMSGDATA_ALIGN_VAL);
    uint32_t out = 0u;
    if (msw_add_overflow_u32(hdr_aligned, data_len, &out)) {
        return 0xFFFFFFFFu;
    }
    return out;
}

WASM_EXPORT uint32_t mswsock_cmsg_space(uint32_t data_len) {
    uint32_t hdr_aligned = msw_align_up(MSW_CMSGHDR_SIZE, MSW_CMSGDATA_ALIGN_VAL);
    uint32_t data_aligned = msw_align_up(data_len, MSW_CMSGHDR_ALIGN_VAL);
    uint32_t out = 0u;
    if (data_aligned == 0xFFFFFFFFu || msw_add_overflow_u32(hdr_aligned, data_aligned, &out)) {
        return 0xFFFFFFFFu;
    }
    return out;
}

WASM_EXPORT uint32_t mswsock_cmsg_firsthdr(const uint8_t *buf, uint32_t buf_len) {
    if (!buf || buf_len < MSW_CMSGHDR_SIZE) {
        return 0u;
    }
    const MSW_WSACMSGHDR *hdr = (const MSW_WSACMSGHDR *)buf;
    if (hdr->cmsg_len < MSW_CMSGHDR_SIZE || hdr->cmsg_len > buf_len) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)hdr;
}

WASM_EXPORT uint32_t mswsock_cmsg_nxthdr(
    const uint8_t *buf,
    uint32_t buf_len,
    const uint8_t *cur
) {
    if (!buf || !cur) {
        return 0u;
    }
    if (cur < buf || (uint32_t)(cur - buf) >= buf_len) {
        return 0u;
    }
    uint32_t cur_off = (uint32_t)(cur - buf);
    if (buf_len - cur_off < MSW_CMSGHDR_SIZE) {
        return 0u;
    }
    const MSW_WSACMSGHDR *hdr = (const MSW_WSACMSGHDR *)cur;
    if (hdr->cmsg_len < MSW_CMSGHDR_SIZE) {
        return 0u;
    }
    uint32_t step = msw_align_up(hdr->cmsg_len, MSW_CMSGHDR_ALIGN_VAL);
    uint32_t next_off = 0u;
    if (step == 0xFFFFFFFFu || msw_add_overflow_u32(cur_off, step, &next_off)) {
        return 0u;
    }
    if (next_off >= buf_len || buf_len - next_off < MSW_CMSGHDR_SIZE) {
        return 0u;
    }
    const MSW_WSACMSGHDR *next = (const MSW_WSACMSGHDR *)(buf + next_off);
    if (next->cmsg_len < MSW_CMSGHDR_SIZE || next->cmsg_len > buf_len - next_off) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)next;
}

WASM_EXPORT uint32_t mswsock_cmsg_data_ptr(const uint8_t *cmsg) {
    if (!cmsg) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)(cmsg + msw_align_up(MSW_CMSGHDR_SIZE, MSW_CMSGDATA_ALIGN_VAL));
}

WASM_EXPORT DWORD mswsock_cmsg_append(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t *cur_len_inout,
    int32_t level,
    int32_t type,
    const uint8_t *data,
    uint32_t data_len
) {
    if (!buf || !cur_len_inout) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    if (data_len > 0u && !data) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    uint32_t cur_off = msw_align_up(*cur_len_inout, MSW_CMSGHDR_ALIGN_VAL);
    uint32_t space = mswsock_cmsg_space(data_len);
    uint32_t len = mswsock_cmsg_len(data_len);
    uint32_t next_off = 0u;
    if (cur_off == 0xFFFFFFFFu || space == 0xFFFFFFFFu || len == 0xFFFFFFFFu ||
        msw_add_overflow_u32(cur_off, space, &next_off) || next_off > buf_cap) {
        g_last_error = WSAEMSGSIZE;
        return WSAEMSGSIZE;
    }

    msw_memzero(buf + cur_off, space);
    MSW_WSACMSGHDR *hdr = (MSW_WSACMSGHDR *)(buf + cur_off);
    hdr->cmsg_len = len;
    hdr->cmsg_level = level;
    hdr->cmsg_type = type;

    if (data_len > 0u) {
        uint8_t *dst = buf + cur_off + msw_align_up(MSW_CMSGHDR_SIZE, MSW_CMSGDATA_ALIGN_VAL);
        msw_memcpy(dst, data, data_len);
    }

    *cur_len_inout = next_off;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t mswsock_cmsg_count(const uint8_t *buf, uint32_t buf_len) {
    uint32_t count = 0u;
    uint32_t ptr = mswsock_cmsg_firsthdr(buf, buf_len);
    while (ptr != 0u) {
        count++;
        ptr = mswsock_cmsg_nxthdr(buf, buf_len, (const uint8_t *)(uintptr_t)ptr);
        if (count > buf_len) {
            break;
        }
    }
    return count;
}

WASM_EXPORT uint32_t mswsock_cmsg_find(
    const uint8_t *buf,
    uint32_t buf_len,
    int32_t level,
    int32_t type,
    uint32_t *out_data_len
) {
    if (out_data_len) {
        *out_data_len = 0u;
    }
    uint32_t ptr = mswsock_cmsg_firsthdr(buf, buf_len);
    while (ptr != 0u) {
        const MSW_WSACMSGHDR *hdr = (const MSW_WSACMSGHDR *)(uintptr_t)ptr;
        if (hdr->cmsg_level == level && hdr->cmsg_type == type) {
            uint32_t hdr_size = msw_align_up(MSW_CMSGHDR_SIZE, MSW_CMSGDATA_ALIGN_VAL);
            if (out_data_len && hdr->cmsg_len >= hdr_size) {
                *out_data_len = hdr->cmsg_len - hdr_size;
            }
            g_last_error = ERROR_SUCCESS;
            return mswsock_cmsg_data_ptr((const uint8_t *)hdr);
        }
        ptr = mswsock_cmsg_nxthdr(buf, buf_len, (const uint8_t *)hdr);
    }
    g_last_error = WSANO_DATA;
    return 0u;
}

/* ---- TransmitFile / TransmitPackets / ConnectEx / DisconnectEx validators ---- */

WASM_EXPORT DWORD mswsock_validate_transmit_file(
    SOCKET s,
    DWORD dwFlags,
    const MSW_TRANSMIT_FILE_BUFFERS *lpTransmitBuffers
) {
    if (s == INVALID_SOCKET || s == 0u) {
        g_last_error = WSAENOTSOCK;
        return WSAENOTSOCK;
    }
    if ((dwFlags & ~TF_VALID_MASK) != 0u) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if ((dwFlags & TF_REUSE_SOCKET) != 0u && (dwFlags & TF_DISCONNECT) == 0u) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if ((dwFlags & (TF_USE_SYSTEM_THREAD | TF_USE_KERNEL_APC)) ==
        (TF_USE_SYSTEM_THREAD | TF_USE_KERNEL_APC)) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if (lpTransmitBuffers) {
        if (lpTransmitBuffers->HeadLength > 0u && lpTransmitBuffers->Head == 0u) {
            g_last_error = WSAEFAULT;
            return WSAEFAULT;
        }
        if (lpTransmitBuffers->TailLength > 0u && lpTransmitBuffers->Tail == 0u) {
            g_last_error = WSAEFAULT;
            return WSAEFAULT;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD mswsock_validate_transmit_packets(
    SOCKET s,
    const MSW_TRANSMIT_PACKETS_ELEMENT *lpPacketArray,
    DWORD nElementCount,
    DWORD dwFlags
) {
    if (s == INVALID_SOCKET || s == 0u) {
        g_last_error = WSAENOTSOCK;
        return WSAENOTSOCK;
    }
    if ((dwFlags & ~TP_VALID_MASK) != 0u) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if ((dwFlags & TP_REUSE_SOCKET) != 0u && (dwFlags & TP_DISCONNECT) == 0u) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if ((dwFlags & (TP_USE_SYSTEM_THREAD | TP_USE_KERNEL_APC)) ==
        (TP_USE_SYSTEM_THREAD | TP_USE_KERNEL_APC)) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if (nElementCount > 0u && !lpPacketArray) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    for (DWORD i = 0; i < nElementCount; i++) {
        uint32_t ef = lpPacketArray[i].dwElFlags;
        if ((ef & ~TP_ELEMENT_VALID_MASK) != 0u) {
            g_last_error = WSAEINVAL;
            return WSAEINVAL;
        }
        /* Memory and File bits are mutually exclusive on one element. */
        if ((ef & (TP_ELEMENT_MEMORY | TP_ELEMENT_FILE)) ==
            (TP_ELEMENT_MEMORY | TP_ELEMENT_FILE)) {
            g_last_error = WSAEINVAL;
            return WSAEINVAL;
        }
        if ((ef & TP_ELEMENT_MEMORY) != 0u &&
            lpPacketArray[i].cLength > 0u &&
            (uint32_t)(lpPacketArray[i].nFileOffset & 0xFFFFFFFFu) == 0u) {
            g_last_error = WSAEFAULT;
            return WSAEFAULT;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD mswsock_validate_connect_ex(
    SOCKET s,
    const uint8_t *name,
    int32_t namelen,
    const uint8_t *lpSendBuffer,
    DWORD dwSendDataLength
) {
    if (s == INVALID_SOCKET || s == 0u) {
        g_last_error = WSAENOTSOCK;
        return WSAENOTSOCK;
    }
    if (!name || namelen <= 0) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    DWORD err = mswsock_validate_sockaddr(name, (uint32_t)namelen, 0u);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (dwSendDataLength > 0u && !lpSendBuffer) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD mswsock_validate_disconnect_ex(SOCKET s, DWORD dwFlags) {
    if (s == INVALID_SOCKET || s == 0u) {
        g_last_error = WSAENOTSOCK;
        return WSAENOTSOCK;
    }
    if ((dwFlags & ~DISCONNECTEX_VALID_MASK) != 0u) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- SO_UPDATE_ACCEPT_CONTEXT / SO_BSP_STATE / SO_CONNECT_TIME / SO_OPENTYPE validators ---- */

WASM_EXPORT DWORD mswsock_validate_sockopt_set(
    uint32_t level,
    uint32_t optname,
    const uint8_t *optval,
    int32_t optlen
) {
    if (level != SOL_SOCKET) {
        g_last_error = WSAENOPROTOOPT;
        return WSAENOPROTOOPT;
    }
    if (optlen < 0) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    switch (optname) {
        case SO_UPDATE_ACCEPT_CONTEXT: {
            if (!optval || (uint32_t)optlen < sizeof(SOCKET)) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            SOCKET listen_sock = 0u;
            msw_memcpy(&listen_sock, optval, sizeof(SOCKET));
            if (listen_sock == INVALID_SOCKET || listen_sock == 0u) {
                g_last_error = WSAENOTSOCK;
                return WSAENOTSOCK;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
        case SO_UPDATE_CONNECT_CONTEXT: {
            if (optlen > 0 && !optval) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
        case SO_OPENTYPE: {
            if (!optval || (uint32_t)optlen < sizeof(DWORD)) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            DWORD flags = 0u;
            msw_memcpy(&flags, optval, sizeof(DWORD));
            if ((flags & ~(SO_SYNCHRONOUS_ALERT | SO_SYNCHRONOUS_NONALERT)) != 0u) {
                g_last_error = WSAEINVAL;
                return WSAEINVAL;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
        default:
            g_last_error = WSAENOPROTOOPT;
            return WSAENOPROTOOPT;
    }
}

WASM_EXPORT DWORD mswsock_validate_sockopt_get(
    uint32_t level,
    uint32_t optname,
    const uint8_t *optval,
    const int32_t *optlen
) {
    if (level != SOL_SOCKET) {
        g_last_error = WSAENOPROTOOPT;
        return WSAENOPROTOOPT;
    }
    if (!optval || !optlen || *optlen < 0) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    switch (optname) {
        case SO_BSP_STATE:
            if ((uint32_t)*optlen < MSW_CSADDR_INFO_SIZE) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        case SO_CONNECT_TIME:
            if ((uint32_t)*optlen < sizeof(DWORD)) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        case SO_OPENTYPE:
            if ((uint32_t)*optlen < sizeof(DWORD)) {
                g_last_error = WSAEFAULT;
                return WSAEFAULT;
            }
            g_last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        default:
            g_last_error = WSAENOPROTOOPT;
            return WSAENOPROTOOPT;
    }
}

WASM_EXPORT DWORD mswsock_validate_wsamsg(const MSW_WSAMSG *msg, BYTE require_name) {
    if (!msg) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    if (require_name != 0u) {
        if (msg->name == 0u || msg->namelen < 2) {
            g_last_error = WSAEFAULT;
            return WSAEFAULT;
        }
        DWORD err = mswsock_validate_sockaddr(
            (const uint8_t *)(uintptr_t)msg->name, (uint32_t)msg->namelen, 0u);
        if (err != ERROR_SUCCESS) {
            g_last_error = err;
            return err;
        }
    } else if (msg->name != 0u && msg->namelen < 2) {
        g_last_error = WSAEINVAL;
        return WSAEINVAL;
    }
    if (msg->dwBufferCount > 0u && msg->lpBuffers == 0u) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    if (msg->Control.len > 0u && msg->Control.buf == 0u) {
        g_last_error = WSAEFAULT;
        return WSAEFAULT;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}
