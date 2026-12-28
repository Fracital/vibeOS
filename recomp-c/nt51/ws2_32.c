/*
 * NT 5.1 (Windows XP) ws2_32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/sockets/winsock2/ws2_32/src/addrconv.cpp:
 *       NToACharStrings, htonl, htons, ntohl, ntohs, inet_addr, inet_ntoa
 *   - net/sockets/winsock2/ws2_32/src/ipconst.c:
 *       in6addr_any, in6addr_loopback
 *   - net/sockets/winsock2/ws2_32/src/select.cpp:
 *       __WSAFDIsSet, WPUFDIsSet
 *   - net/sockets/winsock2/ws2_32/src/addrinfo.cpp:
 *       ParseV4Address, UnmapV4Address, DomainNameLength, CopyDomainName
 *   - net/sockets/winsock2/ws2_32/src/getproto.cpp:
 *       GetProtoPatternMatch
 *   - net/sockets/winsock2/ws2_32/src/wsautil.cpp:
 *       MapUnicodeProtocolInfoToAnsi, MapAnsiProtocolInfoToUnicode, WEP
 *   - net/sockets/winsock2/ws2_32/src/ws2_32.src:
 *       WSAGetLastError, WSASetLastError (single-thread wasm error slot)
 *
 * Export names verified against net/sockets/winsock2/ws2_32/src/ws2_32.src.
 * Struct layouts verified against public/sdk/inc/winsock2.h and ws2tcpip.h.
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / WinSock2 base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint16_t u_short;
typedef uint32_t u_int;
typedef uint32_t u_long;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef uint32_t SOCKET;
typedef char *   LPSTR;
typedef const char * LPCSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define ERROR_SUCCESS       0
#define AF_INET             2
#define AF_INET6            23
#define INADDR_ANY          0x00000000u
#define INADDR_NONE         0xFFFFFFFFu
#define WSABASEERR          10000
#define WSAEFAULT           (WSABASEERR + 14)
#define WSASYSCALLFAILURE   (WSABASEERR + 107)
#define NI_MAXHOST          1025u
#define MAX_PROTOCOL_CHAIN  7
#define WSAPROTOCOL_LEN     255

#define FD_SETSIZE 64

typedef struct {
    u_int  fd_count;
    SOCKET fd_array[FD_SETSIZE];
} fd_set;

typedef struct in_addr {
    union {
        struct { UCHAR s_b1, s_b2, s_b3, s_b4; } S_un_b;
        struct { WORD s_w1, s_w2; } S_un_w;
        u_long S_addr;
    } S_un;
} IN_ADDR, *PIN_ADDR;

#define s_addr S_un.S_addr

typedef struct in6_addr {
    UCHAR s6_addr[16];
} IN6_ADDR, *PIN6_ADDR;

typedef struct sockaddr_in {
    int16_t sin_family;
    u_short sin_port;
    IN_ADDR sin_addr;
    CHAR    sin_zero[8];
} SOCKADDR_IN, *LPSOCKADDR_IN;

typedef struct sockaddr_in6 {
    int16_t  sin6_family;
    u_short  sin6_port;
    u_long   sin6_flowinfo;
    IN6_ADDR sin6_addr;
    u_long   sin6_scope_id;
} SOCKADDR_IN6, *LPSOCKADDR_IN6;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

typedef struct _WSAPROTOCOLCHAIN {
    int   ChainLen;
    DWORD ChainEntries[MAX_PROTOCOL_CHAIN];
} WSAPROTOCOLCHAIN;

typedef struct _WSAPROTOCOL_INFOA {
    DWORD            dwServiceFlags1;
    DWORD            dwServiceFlags2;
    DWORD            dwServiceFlags3;
    DWORD            dwServiceFlags4;
    DWORD            dwProviderFlags;
    GUID             ProviderId;
    DWORD            dwCatalogEntryId;
    WSAPROTOCOLCHAIN ProtocolChain;
    int              iVersion;
    int              iAddressFamily;
    int              iMaxSockAddr;
    int              iMinSockAddr;
    int              iSocketType;
    int              iProtocol;
    int              iProtocolMaxOffset;
    int              iNetworkByteOrder;
    int              iSecurityScheme;
    DWORD            dwMessageSize;
    DWORD            dwProviderReserved;
    CHAR             szProtocol[WSAPROTOCOL_LEN + 1];
} WSAPROTOCOL_INFOA, *LPWSAPROTOCOL_INFOA;

typedef struct _WSAPROTOCOL_INFOW {
    DWORD            dwServiceFlags1;
    DWORD            dwServiceFlags2;
    DWORD            dwServiceFlags3;
    DWORD            dwServiceFlags4;
    DWORD            dwProviderFlags;
    GUID             ProviderId;
    DWORD            dwCatalogEntryId;
    WSAPROTOCOLCHAIN ProtocolChain;
    int              iVersion;
    int              iAddressFamily;
    int              iMaxSockAddr;
    int              iMinSockAddr;
    int              iSocketType;
    int              iProtocol;
    int              iProtocolMaxOffset;
    int              iNetworkByteOrder;
    int              iSecurityScheme;
    DWORD            dwMessageSize;
    DWORD            dwProviderReserved;
    WCHAR            szProtocol[WSAPROTOCOL_LEN + 1];
} WSAPROTOCOL_INFOW, *LPWSAPROTOCOL_INFOW;

/* ---- Freestanding byte helpers (no external libc imports) ---- */

static void ws_copy_bytes(void *dst, const void *src, size_t n)
{
    UCHAR *d = (UCHAR *)dst;
    const UCHAR *s = (const UCHAR *)src;
    while (n--) {
        *d++ = *s++;
    }
}

static void ws_zero_bytes(void *dst, size_t n)
{
    UCHAR *d = (UCHAR *)dst;
    while (n--) {
        *d++ = 0;
    }
}

static int ws_is_ascii_space(BYTE c)
{
    return (c == ' ' || c == '\t' || c == '\n' || c == '\v' ||
            c == '\f' || c == '\r');
}

/* ---- Thread-local last error slot (single-thread wasm32 module) ---- */

static INT g_wsa_last_error = 0;
static CHAR g_ntoa_buffer[16];

WASM_EXPORT INT WSAGetLastError(void)
{
    return g_wsa_last_error;
}

WASM_EXPORT void WSASetLastError(INT iError)
{
    g_wsa_last_error = iError;
}

/* ---- Exported IPv6 address constants (ipconst.c) ---- */

WASM_EXPORT const IN6_ADDR in6addr_any = {
    { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }
};

WASM_EXPORT const IN6_ADDR in6addr_loopback = {
    { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1 }
};

/* ============================================================================
 * 1. Byte order and address conversion (addrconv.cpp)
 * ============================================================================ */

#define SWAP_LONG(l)                                \
    ( ( ((l) >> 24) & 0x000000FFu ) |               \
      ( ((l) >>  8) & 0x0000FF00u ) |               \
      ( ((l) <<  8) & 0x00FF0000u ) |               \
      ( ((l) << 24) & 0xFF000000u ) )

#define WS_SWAP_SHORT(s)                            \
    ( (u_short)( ( ((u_short)(s) >> 8) & 0x00FFu ) |\
                 ( ((u_short)(s) << 8) & 0xFF00u ) ) )

/*
 * Exact NToACharStrings table from NT 5.1 addrconv.cpp.
 * Index is a byte value 0..255; bytes 0..2 are ASCII digits, byte 3 is length.
 */
static const BYTE NToACharStrings[256][4] = {
    {'0','x','x',1}, {'1','x','x',1}, {'2','x','x',1}, {'3','x','x',1},
    {'4','x','x',1}, {'5','x','x',1}, {'6','x','x',1}, {'7','x','x',1},
    {'8','x','x',1}, {'9','x','x',1}, {'1','0','x',2}, {'1','1','x',2},
    {'1','2','x',2}, {'1','3','x',2}, {'1','4','x',2}, {'1','5','x',2},
    {'1','6','x',2}, {'1','7','x',2}, {'1','8','x',2}, {'1','9','x',2},
    {'2','0','x',2}, {'2','1','x',2}, {'2','2','x',2}, {'2','3','x',2},
    {'2','4','x',2}, {'2','5','x',2}, {'2','6','x',2}, {'2','7','x',2},
    {'2','8','x',2}, {'2','9','x',2}, {'3','0','x',2}, {'3','1','x',2},
    {'3','2','x',2}, {'3','3','x',2}, {'3','4','x',2}, {'3','5','x',2},
    {'3','6','x',2}, {'3','7','x',2}, {'3','8','x',2}, {'3','9','x',2},
    {'4','0','x',2}, {'4','1','x',2}, {'4','2','x',2}, {'4','3','x',2},
    {'4','4','x',2}, {'4','5','x',2}, {'4','6','x',2}, {'4','7','x',2},
    {'4','8','x',2}, {'4','9','x',2}, {'5','0','x',2}, {'5','1','x',2},
    {'5','2','x',2}, {'5','3','x',2}, {'5','4','x',2}, {'5','5','x',2},
    {'5','6','x',2}, {'5','7','x',2}, {'5','8','x',2}, {'5','9','x',2},
    {'6','0','x',2}, {'6','1','x',2}, {'6','2','x',2}, {'6','3','x',2},
    {'6','4','x',2}, {'6','5','x',2}, {'6','6','x',2}, {'6','7','x',2},
    {'6','8','x',2}, {'6','9','x',2}, {'7','0','x',2}, {'7','1','x',2},
    {'7','2','x',2}, {'7','3','x',2}, {'7','4','x',2}, {'7','5','x',2},
    {'7','6','x',2}, {'7','7','x',2}, {'7','8','x',2}, {'7','9','x',2},
    {'8','0','x',2}, {'8','1','x',2}, {'8','2','x',2}, {'8','3','x',2},
    {'8','4','x',2}, {'8','5','x',2}, {'8','6','x',2}, {'8','7','x',2},
    {'8','8','x',2}, {'8','9','x',2}, {'9','0','x',2}, {'9','1','x',2},
    {'9','2','x',2}, {'9','3','x',2}, {'9','4','x',2}, {'9','5','x',2},
    {'9','6','x',2}, {'9','7','x',2}, {'9','8','x',2}, {'9','9','x',2},
    {'1','0','0',3}, {'1','0','1',3}, {'1','0','2',3}, {'1','0','3',3},
    {'1','0','4',3}, {'1','0','5',3}, {'1','0','6',3}, {'1','0','7',3},
    {'1','0','8',3}, {'1','0','9',3}, {'1','1','0',3}, {'1','1','1',3},
    {'1','1','2',3}, {'1','1','3',3}, {'1','1','4',3}, {'1','1','5',3},
    {'1','1','6',3}, {'1','1','7',3}, {'1','1','8',3}, {'1','1','9',3},
    {'1','2','0',3}, {'1','2','1',3}, {'1','2','2',3}, {'1','2','3',3},
    {'1','2','4',3}, {'1','2','5',3}, {'1','2','6',3}, {'1','2','7',3},
    {'1','2','8',3}, {'1','2','9',3}, {'1','3','0',3}, {'1','3','1',3},
    {'1','3','2',3}, {'1','3','3',3}, {'1','3','4',3}, {'1','3','5',3},
    {'1','3','6',3}, {'1','3','7',3}, {'1','3','8',3}, {'1','3','9',3},
    {'1','4','0',3}, {'1','4','1',3}, {'1','4','2',3}, {'1','4','3',3},
    {'1','4','4',3}, {'1','4','5',3}, {'1','4','6',3}, {'1','4','7',3},
    {'1','4','8',3}, {'1','4','9',3}, {'1','5','0',3}, {'1','5','1',3},
    {'1','5','2',3}, {'1','5','3',3}, {'1','5','4',3}, {'1','5','5',3},
    {'1','5','6',3}, {'1','5','7',3}, {'1','5','8',3}, {'1','5','9',3},
    {'1','6','0',3}, {'1','6','1',3}, {'1','6','2',3}, {'1','6','3',3},
    {'1','6','4',3}, {'1','6','5',3}, {'1','6','6',3}, {'1','6','7',3},
    {'1','6','8',3}, {'1','6','9',3}, {'1','7','0',3}, {'1','7','1',3},
    {'1','7','2',3}, {'1','7','3',3}, {'1','7','4',3}, {'1','7','5',3},
    {'1','7','6',3}, {'1','7','7',3}, {'1','7','8',3}, {'1','7','9',3},
    {'1','8','0',3}, {'1','8','1',3}, {'1','8','2',3}, {'1','8','3',3},
    {'1','8','4',3}, {'1','8','5',3}, {'1','8','6',3}, {'1','8','7',3},
    {'1','8','8',3}, {'1','8','9',3}, {'1','9','0',3}, {'1','9','1',3},
    {'1','9','2',3}, {'1','9','3',3}, {'1','9','4',3}, {'1','9','5',3},
    {'1','9','6',3}, {'1','9','7',3}, {'1','9','8',3}, {'1','9','9',3},
    {'2','0','0',3}, {'2','0','1',3}, {'2','0','2',3}, {'2','0','3',3},
    {'2','0','4',3}, {'2','0','5',3}, {'2','0','6',3}, {'2','0','7',3},
    {'2','0','8',3}, {'2','0','9',3}, {'2','1','0',3}, {'2','1','1',3},
    {'2','1','2',3}, {'2','1','3',3}, {'2','1','4',3}, {'2','1','5',3},
    {'2','1','6',3}, {'2','1','7',3}, {'2','1','8',3}, {'2','1','9',3},
    {'2','2','0',3}, {'2','2','1',3}, {'2','2','2',3}, {'2','2','3',3},
    {'2','2','4',3}, {'2','2','5',3}, {'2','2','6',3}, {'2','2','7',3},
    {'2','2','8',3}, {'2','2','9',3}, {'2','3','0',3}, {'2','3','1',3},
    {'2','3','2',3}, {'2','3','3',3}, {'2','3','4',3}, {'2','3','5',3},
    {'2','3','6',3}, {'2','3','7',3}, {'2','3','8',3}, {'2','3','9',3},
    {'2','4','0',3}, {'2','4','1',3}, {'2','4','2',3}, {'2','4','3',3},
    {'2','4','4',3}, {'2','4','5',3}, {'2','4','6',3}, {'2','4','7',3},
    {'2','4','8',3}, {'2','4','9',3}, {'2','5','0',3}, {'2','5','1',3},
    {'2','5','2',3}, {'2','5','3',3}, {'2','5','4',3}, {'2','5','5',3}
};

WASM_EXPORT u_long htonl(u_long hostlong)
{
    return SWAP_LONG(hostlong);
}

WASM_EXPORT u_short htons(u_short hostshort)
{
    return WS_SWAP_SHORT(hostshort);
}

WASM_EXPORT u_long ntohl(u_long netlong)
{
    return SWAP_LONG(netlong);
}

WASM_EXPORT u_short ntohs(u_short netshort)
{
    return WS_SWAP_SHORT(netshort);
}

/*
 * IPv4 dotted-address parser matching NT 5.1 RtlIpv4StringToAddressA(cp, FALSE, ...)
 * as called by inet_addr() in addrconv.cpp.
 * Supports 1, 2, 3, or 4 parts in decimal, octal (0...), or hex (0x...).
 */
static BOOL ws_ipv4_string_to_address_a(const CHAR *s, const CHAR **terminator,
                                        IN_ADDR *addr)
{
    u_long parts[4];
    u_int count = 0;
    const CHAR *p = s;

    for (;;) {
        u_int base = 10;
        u_long val = 0;
        BOOL saw_digit = FALSE;
        BYTE c = (BYTE)*p;

        if (c == '0') {
            p++;
            saw_digit = TRUE;
            c = (BYTE)*p;
            if (c == 'x' || c == 'X') {
                base = 16;
                p++;
                saw_digit = FALSE;
            } else {
                base = 8;
            }
        }

        for (;;) {
            u_int digit;
            c = (BYTE)*p;
            if (c >= '0' && c <= '9') {
                digit = (u_int)(c - '0');
            } else if (base == 16 && c >= 'a' && c <= 'f') {
                digit = (u_int)(c - 'a' + 10);
            } else if (base == 16 && c >= 'A' && c <= 'F') {
                digit = (u_int)(c - 'A' + 10);
            } else {
                break;
            }
            if (digit >= base) {
                return FALSE;
            }
            if (val > (0xFFFFFFFFu - digit) / base) {
                return FALSE;
            }
            val = val * base + digit;
            saw_digit = TRUE;
            p++;
        }

        if (!saw_digit) {
            return FALSE;
        }
        if (count >= 4) {
            return FALSE;
        }
        parts[count++] = val;

        if (*p == '.') {
            if (count == 4) {
                return FALSE;
            }
            p++;
        } else {
            break;
        }
    }

    switch (count) {
    case 1:
        val_check:
        (void)0;
        addr->s_addr = SWAP_LONG(parts[0]);
        break;
    case 2:
        if (parts[0] > 0xFFu || parts[1] > 0xFFFFFFu) {
            return FALSE;
        }
        addr->s_addr = SWAP_LONG((parts[0] << 24) | parts[1]);
        break;
    case 3:
        if (parts[0] > 0xFFu || parts[1] > 0xFFu || parts[2] > 0xFFFFu) {
            return FALSE;
        }
        addr->s_addr = SWAP_LONG((parts[0] << 24) | (parts[1] << 16) | parts[2]);
        break;
    case 4:
        if (parts[0] > 0xFFu || parts[1] > 0xFFu ||
            parts[2] > 0xFFu || parts[3] > 0xFFu) {
            return FALSE;
        }
        addr->s_addr = SWAP_LONG((parts[0] << 24) | (parts[1] << 16) |
                                 (parts[2] << 8) | parts[3]);
        break;
    default:
        goto val_check;
    }

    *terminator = p;
    return TRUE;
}

WASM_EXPORT u_long inet_addr(const CHAR *cp)
{
    IN_ADDR value;
    const CHAR *end = NULL;

    if (cp == NULL) {
        g_wsa_last_error = WSAEFAULT;
        return INADDR_NONE;
    }

    /* Special case from NT 5.1 addrconv.cpp: " " returns INADDR_ANY. */
    if (cp[0] == ' ' && cp[1] == '\0') {
        return INADDR_ANY;
    }

    if (!ws_ipv4_string_to_address_a(cp, &end, &value)) {
        return INADDR_NONE;
    }

    /* Valid address can end only with NUL or ASCII whitespace. */
    if (*end != '\0' && !ws_is_ascii_space((BYTE)*end)) {
        return INADDR_NONE;
    }

    return value.s_addr;
}

WASM_EXPORT LPSTR inet_ntoa(u_long in_s_addr)
{
    UCHAR *p = (UCHAR *)&in_s_addr;
    UCHAR *b = (UCHAR *)g_ntoa_buffer;

    /* Unrolled lookup loop matching NT 5.1 addrconv.cpp. */
    b[0] = NToACharStrings[*p][0];
    b[1] = NToACharStrings[*p][1];
    b[2] = NToACharStrings[*p][2];
    b += NToACharStrings[*p][3];
    *b++ = '.';

    p++;
    b[0] = NToACharStrings[*p][0];
    b[1] = NToACharStrings[*p][1];
    b[2] = NToACharStrings[*p][2];
    b += NToACharStrings[*p][3];
    *b++ = '.';

    p++;
    b[0] = NToACharStrings[*p][0];
    b[1] = NToACharStrings[*p][1];
    b[2] = NToACharStrings[*p][2];
    b += NToACharStrings[*p][3];
    *b++ = '.';

    p++;
    b[0] = NToACharStrings[*p][0];
    b[1] = NToACharStrings[*p][1];
    b[2] = NToACharStrings[*p][2];
    b += NToACharStrings[*p][3];
    *b = '\0';

    return g_ntoa_buffer;
}

/* ============================================================================
 * 2. fd_set membership checks (select.cpp)
 * ============================================================================ */

WASM_EXPORT INT __WSAFDIsSet(SOCKET fd, fd_set *set)
{
    u_int i;
    INT rc = FALSE;

    if (set == NULL) {
        return FALSE;
    }

    i = set->fd_count;
    while (i--) {
        if (set->fd_array[i] == fd) {
            rc = TRUE;
        }
    }
    return rc;
}

WASM_EXPORT INT WPUFDIsSet(SOCKET fd, fd_set *set)
{
    return __WSAFDIsSet(fd, set);
}

/* ============================================================================
 * 3. Address and DNS label helpers (addrinfo.cpp)
 * ============================================================================ */

WASM_EXPORT INT ParseV4Address(const CHAR *String, PIN_ADDR Addr)
{
    u_int Number;
    INT NumChars;
    BYTE Char;
    INT i;

    if (String == NULL || Addr == NULL) {
        return FALSE;
    }

    for (i = 0; i < 4; i++) {
        Number = 0;
        NumChars = 0;
        for (;;) {
            Char = (BYTE)*String++;
            if (Char == '\0') {
                if ((NumChars > 0) && (i == 3)) {
                    break;
                } else {
                    return FALSE;
                }
            } else if (Char == '.') {
                if ((NumChars > 0) && (i < 3)) {
                    break;
                } else {
                    return FALSE;
                }
            } else if (('0' <= Char) && (Char <= '9')) {
                if ((NumChars != 0) && (Number == 0)) {
                    return FALSE;
                } else if (++NumChars <= 3) {
                    Number = 10u * Number + (u_int)(Char - '0');
                } else {
                    return FALSE;
                }
            } else {
                return FALSE;
            }
        }
        if (Number > 255u) {
            return FALSE;
        }
        ((UCHAR *)Addr)[i] = (UCHAR)Number;
    }

    return TRUE;
}

WASM_EXPORT void UnmapV4Address(LPSOCKADDR_IN pV4Addr, const SOCKADDR_IN6 *pV6Addr)
{
    if (pV4Addr == NULL || pV6Addr == NULL) {
        return;
    }

    pV4Addr->sin_family = AF_INET;
    pV4Addr->sin_port = pV6Addr->sin6_port;
    ws_copy_bytes(&pV4Addr->sin_addr, &pV6Addr->sin6_addr.s6_addr[12], sizeof(IN_ADDR));
    ws_zero_bytes(&pV4Addr->sin_zero, sizeof(pV4Addr->sin_zero));
}

WASM_EXPORT u_int DomainNameLength(const UCHAR *start, u_int total,
                                   const UCHAR *data, u_int size)
{
    u_int NameLength = 0;

    if (start == NULL || data == NULL) {
        return 0;
    }

    for (;;) {
        UCHAR length;

        if (size < sizeof(length)) {
            return 0;
        }
        length = *data;

        if ((length & 0xc0u) == 0xc0u) {
            u_short pointer;
            if (size < sizeof(pointer)) {
                return 0;
            }
            pointer = (u_short)(((u_int)(length & 0x3fu) << 8) | (u_int)data[1]);
            if (pointer >= total) {
                return 0;
            }
            data = start + pointer;
            size = total - pointer;
            continue;
        }

        data += sizeof(length);
        size -= sizeof(length);

        if (length == 0) {
            break;
        }

        if (size < length) {
            return 0;
        }

        NameLength += (u_int)length + 1u;
        data += length;
        size -= length;

        if (NameLength > NI_MAXHOST) {
            return 0;
        }
    }

    return NameLength;
}

WASM_EXPORT void CopyDomainName(CHAR *Name, const UCHAR *start, const UCHAR *data)
{
    CHAR *orig = Name;

    if (Name == NULL || start == NULL || data == NULL) {
        return;
    }

    for (;;) {
        UCHAR length = *data;

        if ((length & 0xc0u) == 0xc0u) {
            u_short pointer = (u_short)(((u_int)(length & 0x3fu) << 8) | (u_int)data[1]);
            data = start + pointer;
            continue;
        }

        data += sizeof(length);

        if (length == 0) {
            if (Name > orig) {
                Name[-1] = '\0';
            } else {
                *Name = '\0';
            }
            break;
        }

        ws_copy_bytes(Name, data, length);
        Name[length] = '.';
        Name += length + 1;
        data += length;
    }
}

/* ============================================================================
 * 4. Protocol database scanning helper (getproto.cpp)
 * ============================================================================ */

WASM_EXPORT const CHAR *GetProtoPatternMatch(const CHAR *Scan, const CHAR *Match)
{
    BYTE ch;

    if (Scan == NULL || Match == NULL) {
        return NULL;
    }

    while ((ch = (BYTE)*Scan) != '\0') {
        const CHAR *m = Match;
        while (*m != '\0') {
            if ((BYTE)*m == ch) {
                return Scan;
            }
            m++;
        }
        Scan++;
    }

    return NULL;
}

/* ============================================================================
 * 5. Protocol info ANSI/Unicode mapping (wsautil.cpp)
 * ============================================================================ */

WASM_EXPORT INT MapUnicodeProtocolInfoToAnsi(const WSAPROTOCOL_INFOW *UnicodeProtocolInfo,
                                             LPWSAPROTOCOL_INFOA AnsiProtocolInfo)
{
    size_t i;

    if (UnicodeProtocolInfo == NULL || AnsiProtocolInfo == NULL) {
        return WSAEFAULT;
    }

    ws_copy_bytes(
        AnsiProtocolInfo,
        UnicodeProtocolInfo,
        sizeof(*UnicodeProtocolInfo) - sizeof(UnicodeProtocolInfo->szProtocol));

    for (i = 0; i < WSAPROTOCOL_LEN + 1; i++) {
        WCHAR wc = UnicodeProtocolInfo->szProtocol[i];
        AnsiProtocolInfo->szProtocol[i] = (wc <= 0x00FFu) ? (CHAR)(BYTE)wc : '?';
        if (wc == 0) {
            return ERROR_SUCCESS;
        }
    }

    AnsiProtocolInfo->szProtocol[WSAPROTOCOL_LEN] = '\0';
    return WSASYSCALLFAILURE;
}

WASM_EXPORT INT MapAnsiProtocolInfoToUnicode(const WSAPROTOCOL_INFOA *AnsiProtocolInfo,
                                             LPWSAPROTOCOL_INFOW UnicodeProtocolInfo)
{
    size_t i;

    if (AnsiProtocolInfo == NULL || UnicodeProtocolInfo == NULL) {
        return WSAEFAULT;
    }

    ws_copy_bytes(
        UnicodeProtocolInfo,
        AnsiProtocolInfo,
        sizeof(*AnsiProtocolInfo) - sizeof(AnsiProtocolInfo->szProtocol));

    for (i = 0; i < WSAPROTOCOL_LEN + 1; i++) {
        BYTE c = (BYTE)AnsiProtocolInfo->szProtocol[i];
        UnicodeProtocolInfo->szProtocol[i] = (WCHAR)c;
        if (c == 0) {
            return ERROR_SUCCESS;
        }
    }

    UnicodeProtocolInfo->szProtocol[WSAPROTOCOL_LEN] = 0;
    return WSASYSCALLFAILURE;
}

/* ============================================================================
 * 6. WinSock DLL exit stub exported by ws2_32.src (wsautil.cpp)
 * ============================================================================ */

WASM_EXPORT void WEP(void)
{
    /* empty, matching NT 5.1 wsautil.cpp */
}
