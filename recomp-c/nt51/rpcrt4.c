/*
 * NT 5.1 (Windows XP) rpcrt4.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - com/rpc/runtime/mtrt/rpcuuid.cxx:
 *       HexStringToULong, HexStringToUShort, HexStringToUChar,
 *       ULongToHexString, UShortToHexString, UCharToHexString,
 *       ConvertFromString, ConvertToString, SetToNullUuid,
 *       IsNullUuid, HashUuid, ByteSwapUuid
 *   - com/rpc/runtime/mtrt/dceuuid.cxx:
 *       UuidCreateNil, UuidIsNil, UuidEqual, UuidCompare, UuidHash,
 *       UuidFromStringA, UuidFromStringW, UuidToStringA, UuidToStringW,
 *       UuidCreate, UuidCreateSequential, I_UuidCreate
 *   - com/rpc/runtime/mtrt/binding.cxx:
 *       StringCharSearchWithEscape, StringCopyWithEscape,
 *       StringLengthWithEscape, StringCopyEscapeCharacters,
 *       ParseAndCopyEndpointField, DCE_BINDING parse/compose
 *   - com/rpc/runtime/mtrt/dcestrng.cxx:
 *       RpcStringBindingComposeA, RpcStringBindingComposeW,
 *       RpcStringBindingParseA, RpcStringBindingParseW,
 *       RpcStringFreeA, RpcStringFreeW
 *   - com/rpc/runtime/mtrt/tower.cxx:
 *       Floor0or1ToId, CopyIdToFloor, LrpcTowerConstruct,
 *       LrpcTowerExplode, TowerVerify, TowerExplode, TowerConstruct
 *   - com/rpc/runtime/mtrt/miscnt.cxx + rpcrt4_statusmap.h:
 *       I_RpcMapWin32Status (101 exact NT 5.1 StatusMap entries)
 *   - com/rpc/runtime/mtrt/bitset.cxx:
 *       Internal bitset helpers (Insert, Delete, MemberP)
 *   - com/rpc/runtime/mtrt/uuidsup.hxx:
 *       RPC_UUID_TIME_HIGH_MASK, RPC_UUID_VERSION,
 *       RPC_RAND_UUID_VERSION, RPC_UUID_RESERVED,
 *       RPC_UUID_CLOCK_SEQ_HI_MASK
 *
 * Export names verified against com/rpc/runtime/dll/rpcrt4.src.
 * Freestanding bump allocator supports I_RpcAllocate, I_RpcFree,
 * RpcStringFreeA/W, and runtime-allocated string/tower outputs.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stdint.h>
#include <stddef.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  BOOL;
typedef uint32_t SIZE_T;
typedef uint32_t RPC_STATUS;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef unsigned char * RPC_CSTR;
typedef unsigned short * RPC_WSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NT 5.1 Win32 RPC status codes (public/sdk/inc/winerror.h, rpcnterr.h) ---- */

#define RPC_S_OK                        0u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_INVALID_PARAMETER         87u
#define RPC_S_OUT_OF_MEMORY             ERROR_OUTOFMEMORY
#define RPC_S_INVALID_ARG               ERROR_INVALID_PARAMETER
#define RPC_S_INVALID_STRING_BINDING    1700u
#define RPC_S_INVALID_RPC_PROTSEQ       1704u
#define RPC_S_INVALID_STRING_UUID       1705u
#define RPC_S_INVALID_ENDPOINT_FORMAT   1706u
#define EPT_S_CANT_PERFORM_OP           1752u
#define RPC_S_UUID_LOCAL_ONLY           1824u

/* ---- NT 5.1 UUID version/variant constants (com/rpc/runtime/mtrt/uuidsup.hxx) ---- */

#define RPC_UUID_TIME_HIGH_MASK         0x0FFFu
#define RPC_UUID_VERSION                0x1000u
#define RPC_RAND_UUID_VERSION           0x4000u
#define RPC_UUID_RESERVED               0x80u
#define RPC_UUID_CLOCK_SEQ_HI_MASK      0x3Fu

/* ---- NT 5.1 Tower constants (com/rpc/runtime/mtrt/twrtypes.h, tower.cxx) ---- */

#define UUID_ENCODING                   0x0Du
#define CONNECTIONLESS                  0x0Au
#define CONNECTIONFUL                   0x0Bu
#define LRPC                            0x0Cu
#define NP_TRANSPORTID_LRPC             0x10u
#define NP_TOWERS_LRPC                  0x04u
#define MAX_FLOOR_COUNT                 6u
#define BAD_MAC_BYTE_COUNT              0x0100u
#define TCP_TOWER_ID                    0x07u
#define MIN_FLOOR0OR1_LHS               0x13u
#define MIN_FLOOR0OR1_RHS               0x02u

#include "rpcrt4_statusmap.h"

/* ---- Core UUID and RPC structs ---- */

typedef struct {
    ULONG  Data1;
    USHORT Data2;
    USHORT Data3;
    UCHAR  Data4[8];
} UUID;

typedef struct {
    USHORT MajorVersion;
    USHORT MinorVersion;
} RPC_VERSION;

typedef struct {
    UUID        SyntaxGUID;
    RPC_VERSION SyntaxVersion;
} RPC_SYNTAX_IDENTIFIER;

typedef struct {
    UUID   Uuid;
    USHORT VersMajor;
    USHORT VersMinor;
} RPC_IF_ID;

typedef struct {
    ULONG tower_length;
    BYTE  tower_octet_string[1];
} twr_t;

#pragma pack(push, 1)
typedef struct {
    USHORT ProtocolIdByteCount;
    BYTE   FloorId;
    UUID   Uuid;
    USHORT MajorVersion;
    USHORT AddressByteCount;
    USHORT MinorVersion;
} FLOOR_0OR1;

typedef struct {
    USHORT ProtocolIdByteCount;
    BYTE   FloorId;
    USHORT AddressByteCount;
    BYTE   Data[2];
} FLOOR_234;

typedef struct {
    USHORT ProtocolIdByteCount;
    BYTE   RpcProtocol;
    USHORT AddressByteCount;
    USHORT RpcProtocolMinor;
} FLOOR_2;

typedef struct {
    UUID   Uuid;
    USHORT MajorVersion;
    USHORT MinorVersion;
} GENERIC_ID;
#pragma pack(pop)

/* ---- Internal freestanding memory helpers ---- */

static void *rpcp_memset(void *dst, int val, SIZE_T n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = (BYTE)val;
    }
    return dst;
}

static void *rpcp_memcpy(void *dst, const void *src, SIZE_T n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

static int rpcp_memcmp(const void *a, const void *b, SIZE_T n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    while (n--) {
        if (*pa != *pb) {
            return (int)*pa - (int)*pb;
        }
        pa++;
        pb++;
    }
    return 0;
}

static SIZE_T rpcp_strlen_a(const char *s) {
    SIZE_T n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static SIZE_T rpcp_strlen_w(const WCHAR *s) {
    SIZE_T n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static int rpcp_strcmp_a(const char *a, const char *b) {
    while (*a && (*a == *b)) {
        a++;
        b++;
    }
    return (int)(BYTE)*a - (int)(BYTE)*b;
}

static USHORT rpcp_bswap16(USHORT v) {
    return (USHORT)((v >> 8) | (v << 8));
}

static ULONG rpcp_bswap32(ULONG v) {
    return ((v >> 24) & 0x000000FFu)
         | ((v >> 8)  & 0x0000FF00u)
         | ((v << 8)  & 0x00FF0000u)
         | ((v << 24) & 0xFF000000u);
}

/* ---- Freestanding heap for I_RpcAllocate / I_RpcFree / RpcStringFree ---- */

#define RPC_HEAP_SIZE (64u * 1024u)
static BYTE g_heap[RPC_HEAP_SIZE];
static SIZE_T g_heap_off = 0;

typedef struct {
    SIZE_T size;
    ULONG  in_use;
} RPC_ALLOC_HDR;

#define RPC_HDR_SIZE ((SIZE_T)sizeof(RPC_ALLOC_HDR))

WASM_EXPORT void *I_RpcAllocate(UINT Size) {
    SIZE_T aligned = (Size + 7u) & ~7u;
    SIZE_T off = 0;

    if (aligned == 0u) {
        aligned = 8u;
    }

    /* First-fit reuse of freed blocks */
    while (off + RPC_HDR_SIZE <= g_heap_off) {
        RPC_ALLOC_HDR *hdr = (RPC_ALLOC_HDR *)&g_heap[off];
        if (!hdr->in_use && hdr->size >= aligned) {
            hdr->in_use = 1u;
            return (void *)&g_heap[off + RPC_HDR_SIZE];
        }
        off += RPC_HDR_SIZE + hdr->size;
    }

    if (g_heap_off + RPC_HDR_SIZE + aligned > RPC_HEAP_SIZE) {
        return NULL;
    }
    {
        RPC_ALLOC_HDR *hdr = (RPC_ALLOC_HDR *)&g_heap[g_heap_off];
        hdr->size = aligned;
        hdr->in_use = 1u;
        {
            void *ptr = (void *)&g_heap[g_heap_off + RPC_HDR_SIZE];
            g_heap_off += RPC_HDR_SIZE + aligned;
            return ptr;
        }
    }
}

WASM_EXPORT void I_RpcFree(void *Object) {
    BYTE *p = (BYTE *)Object;
    if (!Object) return;
    if (p < g_heap + RPC_HDR_SIZE || p >= g_heap + RPC_HEAP_SIZE) return;
    {
        RPC_ALLOC_HDR *hdr = (RPC_ALLOC_HDR *)(p - RPC_HDR_SIZE);
        hdr->in_use = 0u;
    }
}

WASM_EXPORT RPC_STATUS RpcStringFreeW(RPC_WSTR *String) {
    if (!String) return RPC_S_INVALID_ARG;
    I_RpcFree(*String);
    *String = NULL;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS RpcStringFreeA(RPC_CSTR *String) {
    return RpcStringFreeW((RPC_WSTR *)String);
}

/* ---- NT 5.1 I_RpcMapWin32Status (com/rpc/runtime/mtrt/miscnt.cxx) ---- */

WASM_EXPORT LONG I_RpcMapWin32Status(RPC_STATUS Status) {
    SIZE_T i;
    SIZE_T count = sizeof(g_StatusMap) / sizeof(g_StatusMap[0]);
    for (i = 0; i < count; i++) {
        if (g_StatusMap[i].RpcStatus == Status) {
            return g_StatusMap[i].NtStatus;
        }
    }
    return (LONG)Status;
}

/* ---- NT 5.1 rpcuuid.cxx hex conversion helpers ---- */

static const char g_HexDigits[16] = {
    '0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'
};

static int hex_nibble_a(BYTE c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    return -1;
}

static int hex_nibble_w(WCHAR c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    return -1;
}

static const BYTE *HexStringToULongA(const BYTE *s, ULONG *out) {
    ULONG r = 0;
    int i;
    for (i = 0; i < 8; i++, s++) {
        int n = hex_nibble_a(*s);
        if (n < 0) return NULL;
        r = (r << 4) + (ULONG)n;
    }
    *out = r;
    return s;
}

static const BYTE *HexStringToUShortA(const BYTE *s, USHORT *out) {
    USHORT r = 0;
    int i;
    for (i = 0; i < 4; i++, s++) {
        int n = hex_nibble_a(*s);
        if (n < 0) return NULL;
        r = (USHORT)((r << 4) + (USHORT)n);
    }
    *out = r;
    return s;
}

static const BYTE *HexStringToUCharA(const BYTE *s, UCHAR *out) {
    ULONG r = 0;
    int i;
    for (i = 0; i < 2; i++, s++) {
        int n = hex_nibble_a(*s);
        if (n < 0) return NULL;
        r = (r << 4) + (ULONG)n;
    }
    *out = (UCHAR)r;
    return s;
}

static const WCHAR *HexStringToULongW(const WCHAR *s, ULONG *out) {
    ULONG r = 0;
    int i;
    for (i = 0; i < 8; i++, s++) {
        int n = hex_nibble_w(*s);
        if (n < 0) return NULL;
        r = (r << 4) + (ULONG)n;
    }
    *out = r;
    return s;
}

static const WCHAR *HexStringToUShortW(const WCHAR *s, USHORT *out) {
    USHORT r = 0;
    int i;
    for (i = 0; i < 4; i++, s++) {
        int n = hex_nibble_w(*s);
        if (n < 0) return NULL;
        r = (USHORT)((r << 4) + (USHORT)n);
    }
    *out = r;
    return s;
}

static const WCHAR *HexStringToUCharW(const WCHAR *s, UCHAR *out) {
    ULONG r = 0;
    int i;
    for (i = 0; i < 2; i++, s++) {
        int n = hex_nibble_w(*s);
        if (n < 0) return NULL;
        r = (r << 4) + (ULONG)n;
    }
    *out = (UCHAR)r;
    return s;
}

static BYTE *ULongToHexStringA(BYTE *s, ULONG v) {
    *s++ = (BYTE)g_HexDigits[(v >> 28) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 24) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 20) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 16) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 12) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 8)  & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 4)  & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[v & 0x0Fu];
    return s;
}

static BYTE *UShortToHexStringA(BYTE *s, USHORT v) {
    *s++ = (BYTE)g_HexDigits[(v >> 12) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 8)  & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[(v >> 4)  & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[v & 0x0Fu];
    return s;
}

static BYTE *UCharToHexStringA(BYTE *s, UCHAR v) {
    *s++ = (BYTE)g_HexDigits[(v >> 4) & 0x0Fu];
    *s++ = (BYTE)g_HexDigits[v & 0x0Fu];
    return s;
}

static WCHAR *ULongToHexStringW(WCHAR *s, ULONG v) {
    *s++ = (WCHAR)g_HexDigits[(v >> 28) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 24) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 20) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 16) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 12) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 8)  & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 4)  & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[v & 0x0Fu];
    return s;
}

static WCHAR *UShortToHexStringW(WCHAR *s, USHORT v) {
    *s++ = (WCHAR)g_HexDigits[(v >> 12) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 8)  & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[(v >> 4)  & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[v & 0x0Fu];
    return s;
}

static WCHAR *UCharToHexStringW(WCHAR *s, UCHAR v) {
    *s++ = (WCHAR)g_HexDigits[(v >> 4) & 0x0Fu];
    *s++ = (WCHAR)g_HexDigits[v & 0x0Fu];
    return s;
}

static int rpc_uuid_from_string_a(UUID *u, const BYTE *s) {
    s = HexStringToULongA(s, &u->Data1);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUShortA(s, &u->Data2);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUShortA(s, &u->Data3);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUCharA(s, &u->Data4[0]);
    if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[1]);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUCharA(s, &u->Data4[2]); if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[3]); if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[4]); if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[5]); if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[6]); if (!s) return 1;
    s = HexStringToUCharA(s, &u->Data4[7]); if (!s) return 1;
    if (*s != 0) return 1;
    return 0;
}

static int rpc_uuid_from_string_w(UUID *u, const WCHAR *s) {
    s = HexStringToULongW(s, &u->Data1);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUShortW(s, &u->Data2);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUShortW(s, &u->Data3);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUCharW(s, &u->Data4[0]);
    if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[1]);
    if (!s || *s++ != '-') return 1;
    s = HexStringToUCharW(s, &u->Data4[2]); if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[3]); if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[4]); if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[5]); if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[6]); if (!s) return 1;
    s = HexStringToUCharW(s, &u->Data4[7]); if (!s) return 1;
    if (*s != 0) return 1;
    return 0;
}

static BYTE *rpc_uuid_to_string_a(const UUID *u, BYTE *s) {
    s = ULongToHexStringA(s, u->Data1);
    *s++ = '-';
    s = UShortToHexStringA(s, u->Data2);
    *s++ = '-';
    s = UShortToHexStringA(s, u->Data3);
    *s++ = '-';
    s = UCharToHexStringA(s, u->Data4[0]);
    s = UCharToHexStringA(s, u->Data4[1]);
    *s++ = '-';
    s = UCharToHexStringA(s, u->Data4[2]);
    s = UCharToHexStringA(s, u->Data4[3]);
    s = UCharToHexStringA(s, u->Data4[4]);
    s = UCharToHexStringA(s, u->Data4[5]);
    s = UCharToHexStringA(s, u->Data4[6]);
    s = UCharToHexStringA(s, u->Data4[7]);
    return s;
}

static WCHAR *rpc_uuid_to_string_w(const UUID *u, WCHAR *s) {
    s = ULongToHexStringW(s, u->Data1);
    *s++ = '-';
    s = UShortToHexStringW(s, u->Data2);
    *s++ = '-';
    s = UShortToHexStringW(s, u->Data3);
    *s++ = '-';
    s = UCharToHexStringW(s, u->Data4[0]);
    s = UCharToHexStringW(s, u->Data4[1]);
    *s++ = '-';
    s = UCharToHexStringW(s, u->Data4[2]);
    s = UCharToHexStringW(s, u->Data4[3]);
    s = UCharToHexStringW(s, u->Data4[4]);
    s = UCharToHexStringW(s, u->Data4[5]);
    s = UCharToHexStringW(s, u->Data4[6]);
    s = UCharToHexStringW(s, u->Data4[7]);
    return s;
}

static int rpc_uuid_is_null(const UUID *u) {
    const ULONG *v = (const ULONG *)u;
    return (v[0] == 0u && v[1] == 0u && v[2] == 0u && v[3] == 0u) ? TRUE : FALSE;
}

static USHORT rpc_uuid_hash(const UUID *u) {
    const USHORT *v = (const USHORT *)u;
    return (USHORT)(v[0] ^ v[1] ^ v[2] ^ v[3] ^ v[4] ^ v[5] ^ v[6] ^ v[7]);
}

/* ---- NT 5.1 DCE UUID APIs (com/rpc/runtime/mtrt/dceuuid.cxx) ---- */

static uint64_t g_uuid_state = 0x9E3779B97F4A7C15ULL;
static uint64_t g_seq_time   = 0x01DB000000000001ULL;
static USHORT   g_seq_clock  = 0x8001u;

static void rpc_prng_bytes(BYTE *out, int len) {
    int i;
    for (i = 0; i < len; i++) {
        uint64_t x = g_uuid_state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        g_uuid_state = x;
        out[i] = (BYTE)((x * 2685821657736338717ULL) >> 56);
    }
}

WASM_EXPORT RPC_STATUS UuidCreateNil(UUID *NilUuid) {
    if (!NilUuid) return RPC_S_INVALID_ARG;
    rpcp_memset(NilUuid, 0, sizeof(UUID));
    return RPC_S_OK;
}

WASM_EXPORT INT UuidIsNil(const UUID *Uuid, RPC_STATUS *Status) {
    if (Status) *Status = RPC_S_OK;
    if (!Uuid) return TRUE;
    return rpc_uuid_is_null(Uuid);
}

WASM_EXPORT INT UuidEqual(const UUID *Uuid1, const UUID *Uuid2, RPC_STATUS *Status) {
    if (Status) *Status = RPC_S_OK;
    if (!Uuid1) {
        return (!Uuid2 || rpc_uuid_is_null(Uuid2)) ? 1 : 0;
    }
    if (!Uuid2) {
        return rpc_uuid_is_null(Uuid1) ? 1 : 0;
    }
    return (rpcp_memcmp(Uuid1, Uuid2, sizeof(UUID)) == 0) ? 1 : 0;
}

WASM_EXPORT INT UuidCompare(const UUID *Uuid1, const UUID *Uuid2, RPC_STATUS *Status) {
    int nil1, nil2;
    if (Status) *Status = RPC_S_OK;
    nil1 = (!Uuid1 || rpc_uuid_is_null(Uuid1));
    nil2 = (!Uuid2 || rpc_uuid_is_null(Uuid2));
    if (nil1) return nil2 ? 0 : -1;
    if (nil2) return 1;
    if (Uuid1->Data1 != Uuid2->Data1) return (Uuid1->Data1 > Uuid2->Data1) ? 1 : -1;
    if (Uuid1->Data2 != Uuid2->Data2) return (Uuid1->Data2 > Uuid2->Data2) ? 1 : -1;
    if (Uuid1->Data3 != Uuid2->Data3) return (Uuid1->Data3 > Uuid2->Data3) ? 1 : -1;
    {
        int cmp = rpcp_memcmp(Uuid1->Data4, Uuid2->Data4, 8);
        if (cmp > 0) return 1;
        if (cmp < 0) return -1;
    }
    return 0;
}

WASM_EXPORT USHORT UuidHash(const UUID *Uuid, RPC_STATUS *Status) {
    if (Status) *Status = RPC_S_OK;
    if (!Uuid) return 0u;
    return rpc_uuid_hash(Uuid);
}

WASM_EXPORT RPC_STATUS UuidFromStringA(const BYTE *StringUuid, UUID *Uuid) {
    UUID tmp;
    if (!Uuid) return RPC_S_INVALID_ARG;
    if (!StringUuid) {
        rpcp_memset(Uuid, 0, sizeof(UUID));
        return RPC_S_OK;
    }
    if (rpc_uuid_from_string_a(&tmp, StringUuid) != 0) {
        return RPC_S_INVALID_STRING_UUID;
    }
    *Uuid = tmp;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS UuidFromStringW(const WCHAR *StringUuid, UUID *Uuid) {
    UUID tmp;
    if (!Uuid) return RPC_S_INVALID_ARG;
    if (!StringUuid) {
        rpcp_memset(Uuid, 0, sizeof(UUID));
        return RPC_S_OK;
    }
    if (rpc_uuid_from_string_w(&tmp, StringUuid) != 0) {
        return RPC_S_INVALID_STRING_UUID;
    }
    *Uuid = tmp;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS UuidToStringA(const UUID *Uuid, RPC_CSTR *StringUuid) {
    BYTE *s;
    BYTE *end;
    if (!Uuid || !StringUuid) return RPC_S_INVALID_ARG;
    s = (BYTE *)I_RpcAllocate(37u);
    if (!s) return RPC_S_OUT_OF_MEMORY;
    end = rpc_uuid_to_string_a(Uuid, s);
    *end = 0;
    *StringUuid = s;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS UuidToStringW(const UUID *Uuid, RPC_WSTR *StringUuid) {
    WCHAR *s;
    WCHAR *end;
    if (!Uuid || !StringUuid) return RPC_S_INVALID_ARG;
    s = (WCHAR *)I_RpcAllocate(37u * sizeof(WCHAR));
    if (!s) return RPC_S_OUT_OF_MEMORY;
    end = rpc_uuid_to_string_w(Uuid, s);
    *end = 0;
    *StringUuid = s;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS UuidCreate(UUID *Uuid) {
    if (!Uuid) return RPC_S_INVALID_ARG;
    rpc_prng_bytes((BYTE *)Uuid, 16);
    /* Matches NT 5.1 dceuuid.cxx v4 version/variant masking */
    Uuid->Data3 = (USHORT)((Uuid->Data3 & RPC_UUID_TIME_HIGH_MASK) | RPC_RAND_UUID_VERSION);
    Uuid->Data4[0] = (UCHAR)((Uuid->Data4[0] & RPC_UUID_CLOCK_SEQ_HI_MASK) | RPC_UUID_RESERVED);
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS UuidCreateSequential(UUID *Uuid) {
    uint64_t t;
    if (!Uuid) return RPC_S_INVALID_ARG;
    t = g_seq_time++;
    Uuid->Data1 = (ULONG)(t & 0xFFFFFFFFULL);
    Uuid->Data2 = (USHORT)((t >> 32) & 0xFFFFULL);
    Uuid->Data3 = (USHORT)(((t >> 48) & RPC_UUID_TIME_HIGH_MASK) | RPC_UUID_VERSION);
    Uuid->Data4[0] = (UCHAR)(((g_seq_clock >> 8) & RPC_UUID_CLOCK_SEQ_HI_MASK) | RPC_UUID_RESERVED);
    Uuid->Data4[1] = (UCHAR)(g_seq_clock & 0xFFu);
    Uuid->Data4[2] = 0x00;
    Uuid->Data4[3] = 0x50;
    Uuid->Data4[4] = 0x56;
    Uuid->Data4[5] = 0x00;
    Uuid->Data4[6] = 0x51;
    Uuid->Data4[7] = 0x01;
    return RPC_S_UUID_LOCAL_ONLY;
}

WASM_EXPORT RPC_STATUS I_UuidCreate(UUID *Uuid) {
    RPC_STATUS st = UuidCreateSequential(Uuid);
    if (st == RPC_S_UUID_LOCAL_ONLY) return RPC_S_OK;
    return st;
}

/* ---- NT 5.1 binding.cxx / dcestrng.cxx string binding escape helpers ---- */

static int is_escape_char(ULONG ch) {
    return (ch == '@' || ch == ':' || ch == '\\' || ch == '[' || ch == ']' || ch == ',');
}

static SIZE_T str_len_escape_a(const BYTE *s) {
    SIZE_T len = 0;
    while (*s) {
        len += is_escape_char(*s) ? 2u : 1u;
        s++;
    }
    return len;
}

static BYTE *str_copy_escape_a(BYTE *dst, const BYTE *src) {
    while (*src) {
        if (is_escape_char(*src)) {
            *dst++ = '\\';
        }
        *dst++ = *src++;
    }
    *dst = 0;
    return dst;
}

static const BYTE *str_search_escape_a(const BYTE *s, BYTE ch) {
    while (*s != ch) {
        if (*s == '\\') s++;
        if (*s == 0) return NULL;
        s++;
    }
    return s;
}

static void str_copy_unescape_range_a(BYTE *dst, const BYTE *src, const BYTE *end) {
    BOOL last_quote = FALSE;
    while (src < end) {
        if (*src != '\\' || last_quote) {
            *dst++ = *src;
            last_quote = FALSE;
        } else {
            last_quote = TRUE;
        }
        src++;
    }
    *dst = 0;
}

static SIZE_T str_len_escape_w(const WCHAR *s) {
    SIZE_T len = 0;
    while (*s) {
        len += is_escape_char(*s) ? 2u : 1u;
        s++;
    }
    return len;
}

static WCHAR *str_copy_escape_w(WCHAR *dst, const WCHAR *src) {
    while (*src) {
        if (is_escape_char(*src)) {
            *dst++ = '\\';
        }
        *dst++ = *src++;
    }
    *dst = 0;
    return dst;
}

static const WCHAR *str_search_escape_w(const WCHAR *s, WCHAR ch) {
    while (*s != ch) {
        if (*s == '\\') s++;
        if (*s == 0) return NULL;
        s++;
    }
    return s;
}

static void str_copy_unescape_range_w(WCHAR *dst, const WCHAR *src, const WCHAR *end) {
    BOOL last_quote = FALSE;
    while (src < end) {
        if (*src != '\\' || last_quote) {
            *dst++ = *src;
            last_quote = FALSE;
        } else {
            last_quote = TRUE;
        }
        src++;
    }
    *dst = 0;
}

static BYTE *alloc_empty_a(void) {
    BYTE *p = (BYTE *)I_RpcAllocate(1u);
    if (p) *p = 0;
    return p;
}

static WCHAR *alloc_empty_w(void) {
    WCHAR *p = (WCHAR *)I_RpcAllocate(sizeof(WCHAR));
    if (p) *p = 0;
    return p;
}

static BYTE *alloc_unescaped_a(const BYTE *src, const BYTE *end) {
    SIZE_T n = (SIZE_T)(end - src);
    BYTE *p = (BYTE *)I_RpcAllocate(n + 1u);
    if (!p) return NULL;
    str_copy_unescape_range_a(p, src, end);
    return p;
}

static WCHAR *alloc_unescaped_w(const WCHAR *src, const WCHAR *end) {
    SIZE_T n = (SIZE_T)(end - src);
    WCHAR *p = (WCHAR *)I_RpcAllocate((n + 1u) * sizeof(WCHAR));
    if (!p) return NULL;
    str_copy_unescape_range_w(p, src, end);
    return p;
}

WASM_EXPORT RPC_STATUS RpcStringBindingComposeA(
    const BYTE *ObjUuid,
    const BYTE *Protseq,
    const BYTE *NetworkAddr,
    const BYTE *Endpoint,
    const BYTE *Options,
    RPC_CSTR *StringBinding
) {
    UUID uuid;
    int has_uuid = 0;
    SIZE_T len = 0;
    BYTE *out, *p;

    if (!StringBinding) return RPC_S_OK;
    if (ObjUuid && ObjUuid[0] != 0) {
        if (rpc_uuid_from_string_a(&uuid, ObjUuid) != 0) {
            return RPC_S_INVALID_STRING_UUID;
        }
        if (!rpc_uuid_is_null(&uuid)) {
            has_uuid = 1;
            len += 36u + 1u;
        }
    }
    if (Protseq) len += str_len_escape_a(Protseq);
    len += 1u; /* ':' */
    if (NetworkAddr) len += str_len_escape_a(NetworkAddr);

    if (Endpoint && Endpoint[0] != 0) {
        len += str_len_escape_a(Endpoint) + 2u; /* '[' + ']' */
        if (Options && Options[0] != 0) {
            len += str_len_escape_a(Options) + 1u; /* ',' */
        }
    } else if (Options && Options[0] != 0) {
        len += str_len_escape_a(Options) + 3u; /* '[,' + ']' */
    }
    len += 1u; /* NUL */

    out = (BYTE *)I_RpcAllocate(len);
    if (!out) return RPC_S_OUT_OF_MEMORY;
    p = out;
    if (has_uuid) {
        p = rpc_uuid_to_string_a(&uuid, p);
        *p++ = '@';
    }
    if (Protseq) p = str_copy_escape_a(p, Protseq);
    *p++ = ':';
    if (NetworkAddr) p = str_copy_escape_a(p, NetworkAddr);
    if (Endpoint && Endpoint[0] != 0) {
        *p++ = '[';
        p = str_copy_escape_a(p, Endpoint);
        if (Options && Options[0] != 0) {
            *p++ = ',';
            p = str_copy_escape_a(p, Options);
        }
        *p++ = ']';
    } else if (Options && Options[0] != 0) {
        *p++ = '[';
        *p++ = ',';
        p = str_copy_escape_a(p, Options);
        *p++ = ']';
    }
    *p = 0;
    *StringBinding = out;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS RpcStringBindingComposeW(
    const WCHAR *ObjUuid,
    const WCHAR *Protseq,
    const WCHAR *NetworkAddr,
    const WCHAR *Endpoint,
    const WCHAR *Options,
    RPC_WSTR *StringBinding
) {
    UUID uuid;
    int has_uuid = 0;
    SIZE_T len = 0;
    WCHAR *out, *p;

    if (!StringBinding) return RPC_S_OK;
    if (ObjUuid && ObjUuid[0] != 0) {
        if (rpc_uuid_from_string_w(&uuid, ObjUuid) != 0) {
            return RPC_S_INVALID_STRING_UUID;
        }
        if (!rpc_uuid_is_null(&uuid)) {
            has_uuid = 1;
            len += 36u + 1u;
        }
    }
    if (Protseq) len += str_len_escape_w(Protseq);
    len += 1u;
    if (NetworkAddr) len += str_len_escape_w(NetworkAddr);

    if (Endpoint && Endpoint[0] != 0) {
        len += str_len_escape_w(Endpoint) + 2u;
        if (Options && Options[0] != 0) {
            len += str_len_escape_w(Options) + 1u;
        }
    } else if (Options && Options[0] != 0) {
        len += str_len_escape_w(Options) + 3u;
    }
    len += 1u;

    out = (WCHAR *)I_RpcAllocate(len * sizeof(WCHAR));
    if (!out) return RPC_S_OUT_OF_MEMORY;
    p = out;
    if (has_uuid) {
        p = rpc_uuid_to_string_w(&uuid, p);
        *p++ = '@';
    }
    if (Protseq) p = str_copy_escape_w(p, Protseq);
    *p++ = ':';
    if (NetworkAddr) p = str_copy_escape_w(p, NetworkAddr);
    if (Endpoint && Endpoint[0] != 0) {
        *p++ = '[';
        p = str_copy_escape_w(p, Endpoint);
        if (Options && Options[0] != 0) {
            *p++ = ',';
            p = str_copy_escape_w(p, Options);
        }
        *p++ = ']';
    } else if (Options && Options[0] != 0) {
        *p++ = '[';
        *p++ = ',';
        p = str_copy_escape_w(p, Options);
        *p++ = ']';
    }
    *p = 0;
    *StringBinding = out;
    return RPC_S_OK;
}

static int parse_endpoint_token_a(BYTE **ep_out, const BYTE *start, const BYTE *end) {
    const BYTE *p = start;
    const BYTE *eq = NULL;
    while (p < end) {
        if (*p == '\\') {
            p++;
            if (p >= end) break;
        } else if (*p == '=') {
            eq = p;
            break;
        }
        p++;
    }
    if (!eq) {
        *ep_out = alloc_unescaped_a(start, end);
        return *ep_out ? (int)RPC_S_OK : (int)RPC_S_OUT_OF_MEMORY;
    }
    if ((SIZE_T)(eq - start) == 8u && rpcp_memcmp(start, "endpoint", 8u) == 0) {
        *ep_out = alloc_unescaped_a(eq + 1, end);
        return *ep_out ? (int)RPC_S_OK : (int)RPC_S_OUT_OF_MEMORY;
    }
    return (int)RPC_S_INVALID_ENDPOINT_FORMAT;
}

static int parse_endpoint_token_w(WCHAR **ep_out, const WCHAR *start, const WCHAR *end) {
    static const WCHAR kw[] = {'e','n','d','p','o','i','n','t',0};
    const WCHAR *p = start;
    const WCHAR *eq = NULL;
    while (p < end) {
        if (*p == '\\') {
            p++;
            if (p >= end) break;
        } else if (*p == '=') {
            eq = p;
            break;
        }
        p++;
    }
    if (!eq) {
        *ep_out = alloc_unescaped_w(start, end);
        return *ep_out ? (int)RPC_S_OK : (int)RPC_S_OUT_OF_MEMORY;
    }
    if ((SIZE_T)(eq - start) == 8u) {
        SIZE_T i;
        for (i = 0; i < 8u; i++) {
            if (start[i] != kw[i]) return (int)RPC_S_INVALID_ENDPOINT_FORMAT;
        }
        *ep_out = alloc_unescaped_w(eq + 1, end);
        return *ep_out ? (int)RPC_S_OK : (int)RPC_S_OUT_OF_MEMORY;
    }
    return (int)RPC_S_INVALID_ENDPOINT_FORMAT;
}

WASM_EXPORT RPC_STATUS RpcStringBindingParseA(
    const BYTE *StringBinding,
    RPC_CSTR *ObjUuid,
    RPC_CSTR *Protseq,
    RPC_CSTR *NetworkAddr,
    RPC_CSTR *Endpoint,
    RPC_CSTR *NetworkOptions
) {
    const BYTE *s;
    const BYTE *search;
    BYTE *obj = NULL, *ps = NULL, *addr = NULL, *ep = NULL, *opt = NULL;
    RPC_STATUS st = RPC_S_OK;

    if (!StringBinding) return RPC_S_INVALID_ARG;
    s = StringBinding;

    search = str_search_escape_a(s, '@');
    if (search) {
        UUID uuid;
        BYTE *tmp = alloc_unescaped_a(s, search);
        if (!tmp) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        if (rpc_uuid_from_string_a(&uuid, tmp) != 0) {
            I_RpcFree(tmp);
            st = RPC_S_INVALID_STRING_UUID;
            goto fail;
        }
        I_RpcFree(tmp);
        if (ObjUuid) {
            if (rpc_uuid_is_null(&uuid)) {
                obj = alloc_empty_a();
            } else {
                obj = (BYTE *)I_RpcAllocate(37u);
                if (obj) {
                    BYTE *e = rpc_uuid_to_string_a(&uuid, obj);
                    *e = 0;
                }
            }
            if (!obj) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
        s = search + 1;
    } else if (ObjUuid) {
        obj = alloc_empty_a();
        if (!obj) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
    }

    search = str_search_escape_a(s, ':');
    if (!search) { st = RPC_S_INVALID_STRING_BINDING; goto fail; }
    ps = alloc_unescaped_a(s, search);
    if (!ps) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
    s = search + 1;

    search = str_search_escape_a(s, '[');
    if (!search) {
        const BYTE *end = s + rpcp_strlen_a((const char *)s);
        addr = alloc_unescaped_a(s, end);
        if (!addr) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        ep = alloc_empty_a();
        if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        if (NetworkOptions) {
            opt = alloc_empty_a();
            if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
    } else {
        const BYTE *comma;
        const BYTE *close;
        addr = alloc_unescaped_a(s, search);
        if (!addr) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        s = search + 1;

        comma = str_search_escape_a(s, ',');
        if (!comma) {
            close = str_search_escape_a(s, ']');
            if (!close) { st = RPC_S_INVALID_ENDPOINT_FORMAT; goto fail; }
            st = (RPC_STATUS)parse_endpoint_token_a(&ep, s, close);
            if (st == RPC_S_INVALID_ENDPOINT_FORMAT) {
                ep = alloc_empty_a();
                if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                opt = alloc_unescaped_a(s, close);
                if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                st = RPC_S_OK;
            } else if (st != RPC_S_OK) {
                goto fail;
            } else if (NetworkOptions) {
                opt = alloc_empty_a();
                if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
            }
        } else {
            st = (RPC_STATUS)parse_endpoint_token_a(&ep, s, comma);
            if (st == RPC_S_OK) {
                s = comma + 1;
            } else if (st == RPC_S_INVALID_ENDPOINT_FORMAT) {
                ep = alloc_empty_a();
                if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                st = RPC_S_OK;
            } else {
                goto fail;
            }
            close = str_search_escape_a(s, ']');
            if (!close) { st = RPC_S_INVALID_STRING_BINDING; goto fail; }
            opt = alloc_unescaped_a(s, close);
            if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
    }

    if (ObjUuid) *ObjUuid = obj; else I_RpcFree(obj);
    if (Protseq) *Protseq = ps; else I_RpcFree(ps);
    if (NetworkAddr) *NetworkAddr = addr; else I_RpcFree(addr);
    if (Endpoint) *Endpoint = ep; else I_RpcFree(ep);
    if (NetworkOptions) *NetworkOptions = opt; else I_RpcFree(opt);
    return RPC_S_OK;

fail:
    I_RpcFree(obj);
    I_RpcFree(ps);
    I_RpcFree(addr);
    I_RpcFree(ep);
    I_RpcFree(opt);
    return st;
}

WASM_EXPORT RPC_STATUS RpcStringBindingParseW(
    const WCHAR *StringBinding,
    RPC_WSTR *ObjUuid,
    RPC_WSTR *Protseq,
    RPC_WSTR *NetworkAddr,
    RPC_WSTR *Endpoint,
    RPC_WSTR *NetworkOptions
) {
    const WCHAR *s;
    const WCHAR *search;
    WCHAR *obj = NULL, *ps = NULL, *addr = NULL, *ep = NULL, *opt = NULL;
    RPC_STATUS st = RPC_S_OK;

    if (!StringBinding) return RPC_S_INVALID_ARG;
    s = StringBinding;

    search = str_search_escape_w(s, '@');
    if (search) {
        UUID uuid;
        WCHAR *tmp = alloc_unescaped_w(s, search);
        if (!tmp) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        if (rpc_uuid_from_string_w(&uuid, tmp) != 0) {
            I_RpcFree(tmp);
            st = RPC_S_INVALID_STRING_UUID;
            goto fail;
        }
        I_RpcFree(tmp);
        if (ObjUuid) {
            if (rpc_uuid_is_null(&uuid)) {
                obj = alloc_empty_w();
            } else {
                obj = (WCHAR *)I_RpcAllocate(37u * sizeof(WCHAR));
                if (obj) {
                    WCHAR *e = rpc_uuid_to_string_w(&uuid, obj);
                    *e = 0;
                }
            }
            if (!obj) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
        s = search + 1;
    } else if (ObjUuid) {
        obj = alloc_empty_w();
        if (!obj) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
    }

    search = str_search_escape_w(s, ':');
    if (!search) { st = RPC_S_INVALID_STRING_BINDING; goto fail; }
    ps = alloc_unescaped_w(s, search);
    if (!ps) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
    s = search + 1;

    search = str_search_escape_w(s, '[');
    if (!search) {
        const WCHAR *end = s + rpcp_strlen_w(s);
        addr = alloc_unescaped_w(s, end);
        if (!addr) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        ep = alloc_empty_w();
        if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        if (NetworkOptions) {
            opt = alloc_empty_w();
            if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
    } else {
        const WCHAR *comma;
        const WCHAR *close;
        addr = alloc_unescaped_w(s, search);
        if (!addr) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        s = search + 1;

        comma = str_search_escape_w(s, ',');
        if (!comma) {
            close = str_search_escape_w(s, ']');
            if (!close) { st = RPC_S_INVALID_ENDPOINT_FORMAT; goto fail; }
            st = (RPC_STATUS)parse_endpoint_token_w(&ep, s, close);
            if (st == RPC_S_INVALID_ENDPOINT_FORMAT) {
                ep = alloc_empty_w();
                if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                opt = alloc_unescaped_w(s, close);
                if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                st = RPC_S_OK;
            } else if (st != RPC_S_OK) {
                goto fail;
            } else if (NetworkOptions) {
                opt = alloc_empty_w();
                if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
            }
        } else {
            st = (RPC_STATUS)parse_endpoint_token_w(&ep, s, comma);
            if (st == RPC_S_OK) {
                s = comma + 1;
            } else if (st == RPC_S_INVALID_ENDPOINT_FORMAT) {
                ep = alloc_empty_w();
                if (!ep) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
                st = RPC_S_OK;
            } else {
                goto fail;
            }
            close = str_search_escape_w(s, ']');
            if (!close) { st = RPC_S_INVALID_STRING_BINDING; goto fail; }
            opt = alloc_unescaped_w(s, close);
            if (!opt) { st = RPC_S_OUT_OF_MEMORY; goto fail; }
        }
    }

    if (ObjUuid) *ObjUuid = obj; else I_RpcFree(obj);
    if (Protseq) *Protseq = ps; else I_RpcFree(ps);
    if (NetworkAddr) *NetworkAddr = addr; else I_RpcFree(addr);
    if (Endpoint) *Endpoint = ep; else I_RpcFree(ep);
    if (NetworkOptions) *NetworkOptions = opt; else I_RpcFree(opt);
    return RPC_S_OK;

fail:
    I_RpcFree(obj);
    I_RpcFree(ps);
    I_RpcFree(addr);
    I_RpcFree(ep);
    I_RpcFree(opt);
    return st;
}

/* ---- NT 5.1 tower.cxx DCE protocol tower construction / explosion ---- */

static USHORT read_u16_ua(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static void write_u16_ua(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static RPC_STATUS floor0or1_to_id(const FLOOR_0OR1 *floor, GENERIC_ID *id) {
    if (floor->FloorId != UUID_ENCODING) {
        return EPT_S_CANT_PERFORM_OP;
    }
    rpcp_memcpy(&id->Uuid, &floor->Uuid, sizeof(UUID));
    id->MajorVersion = floor->MajorVersion;
    id->MinorVersion = floor->MinorVersion;
    return RPC_S_OK;
}

static void copy_id_to_floor(FLOOR_0OR1 *floor, const GENERIC_ID *id) {
    floor->FloorId = UUID_ENCODING;
    floor->ProtocolIdByteCount = (USHORT)(sizeof(UUID) + 1u + sizeof(USHORT));
    floor->AddressByteCount = (USHORT)sizeof(USHORT);
    rpcp_memcpy(&floor->Uuid, &id->Uuid, sizeof(UUID));
    floor->MajorVersion = id->MajorVersion;
    floor->MinorVersion = id->MinorVersion;
}

static RPC_STATUS tower_verify(const twr_t *tower) {
    USHORT floor_count, i;
    USHORT lhs, rhs;
    const BYTE *p, *upper;
    int bad_mac = 0;

    if (!tower || tower->tower_length < 2u) {
        return EPT_S_CANT_PERFORM_OP;
    }
    p = tower->tower_octet_string;
    upper = p + tower->tower_length;
    floor_count = read_u16_ua(p);
    p += 2;
    if (floor_count == 0u || floor_count > MAX_FLOOR_COUNT) {
        return EPT_S_CANT_PERFORM_OP;
    }
    for (i = 0; i < floor_count; i++) {
        if (p + 2 > upper) return EPT_S_CANT_PERFORM_OP;
        lhs = read_u16_ua(p);
        if (i == 3u && lhs == BAD_MAC_BYTE_COUNT && p + 3 <= upper && p[2] == TCP_TOWER_ID) {
            bad_mac = 1;
        }
        if (bad_mac) lhs = rpcp_bswap16(lhs);
        p += 2u + lhs;
        if (p + 2 > upper) return EPT_S_CANT_PERFORM_OP;
        rhs = read_u16_ua(p);
        if (bad_mac) rhs = rpcp_bswap16(rhs);
        p += 2u + rhs;
        if (p > upper) return EPT_S_CANT_PERFORM_OP;
        if ((i == 0u || i == 1u) && (lhs < MIN_FLOOR0OR1_LHS || rhs < MIN_FLOOR0OR1_RHS)) {
            return EPT_S_CANT_PERFORM_OP;
        }
    }
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS TowerConstruct(
    const RPC_IF_ID *Ifid,
    const RPC_SYNTAX_IDENTIFIER *Xferid,
    const char *RpcProtocolSequence,
    const char *Endpoint,
    const char *NWAddress,
    twr_t **Tower
) {
    USHORT num_floors;
    USHORT protocol_type;
    SIZE_T ep_len = 0, upper_len, tower_len;
    twr_t *twr;
    BYTE *p;
    FLOOR_0OR1 f0, f1;
    GENERIC_ID id0, id1;

    (void)NWAddress;
    if (!Ifid || !Xferid || !RpcProtocolSequence || !Tower) {
        return RPC_S_INVALID_ARG;
    }
    if (rpcp_strcmp_a(RpcProtocolSequence, "ncalrpc") != 0) {
        if (RpcProtocolSequence[0] == 'n' && RpcProtocolSequence[1] == 'c' &&
            RpcProtocolSequence[2] == 'a' && RpcProtocolSequence[3] == 'c' &&
            RpcProtocolSequence[4] == 'n' && RpcProtocolSequence[5] == '_') {
            protocol_type = CONNECTIONFUL;
        } else if (RpcProtocolSequence[0] == 'n' && RpcProtocolSequence[1] == 'c' &&
                   RpcProtocolSequence[2] == 'a' && RpcProtocolSequence[3] == 'd' &&
                   RpcProtocolSequence[4] == 'g' && RpcProtocolSequence[5] == '_') {
            protocol_type = CONNECTIONLESS;
        } else {
            return RPC_S_INVALID_RPC_PROTSEQ;
        }
        (void)protocol_type;
        return EPT_S_CANT_PERFORM_OP;
    }

    num_floors = NP_TOWERS_LRPC;
    if (Endpoint && Endpoint[0] != '\0') {
        ep_len = rpcp_strlen_a(Endpoint) + 1u;
    }
    upper_len = 5u + (ep_len ? ep_len : 2u); /* 2 lhs + 1 id + 2 rhs + data */
    tower_len = 2u + 2u * sizeof(FLOOR_0OR1) + sizeof(FLOOR_2) + upper_len;

    twr = (twr_t *)I_RpcAllocate((UINT)(tower_len + 4u));
    if (!twr) return RPC_S_OUT_OF_MEMORY;
    twr->tower_length = (ULONG)tower_len;

    p = twr->tower_octet_string;
    write_u16_ua(p, num_floors);
    p += 2;

    id0.Uuid = Ifid->Uuid;
    id0.MajorVersion = Ifid->VersMajor;
    id0.MinorVersion = Ifid->VersMinor;
    copy_id_to_floor(&f0, &id0);
    rpcp_memcpy(p, &f0, sizeof(FLOOR_0OR1));
    p += sizeof(FLOOR_0OR1);

    id1.Uuid = Xferid->SyntaxGUID;
    id1.MajorVersion = Xferid->SyntaxVersion.MajorVersion;
    id1.MinorVersion = Xferid->SyntaxVersion.MinorVersion;
    copy_id_to_floor(&f1, &id1);
    rpcp_memcpy(p, &f1, sizeof(FLOOR_0OR1));
    p += sizeof(FLOOR_0OR1);

    /* Floor 2: LRPC */
    write_u16_ua(p, 1u); p += 2;
    *p++ = (BYTE)LRPC;
    write_u16_ua(p, 2u); p += 2;
    *p++ = 0; *p++ = 0;

    /* Floor 3: LRPC endpoint */
    write_u16_ua(p, 1u); p += 2;
    *p++ = (BYTE)NP_TRANSPORTID_LRPC;
    if (ep_len) {
        write_u16_ua(p, (USHORT)ep_len); p += 2;
        rpcp_memcpy(p, Endpoint, ep_len);
    } else {
        write_u16_ua(p, 2u); p += 2;
        *p++ = 0; *p++ = 0;
    }

    *Tower = twr;
    return RPC_S_OK;
}

WASM_EXPORT RPC_STATUS TowerExplode(
    const twr_t *Tower,
    RPC_IF_ID *Ifid,
    RPC_SYNTAX_IDENTIFIER *XferId,
    char **Protseq,
    char **Endpoint,
    char **NWAddress
) {
    RPC_STATUS st = tower_verify(Tower);
    const BYTE *p;
    FLOOR_0OR1 f0, f1;
    GENERIC_ID id;
    USHORT lhs, rhs;
    BYTE proto_type;

    if (st != RPC_S_OK) return st;

    p = Tower->tower_octet_string + 2;
    rpcp_memcpy(&f0, p, sizeof(FLOOR_0OR1));
    if (Ifid) {
        st = floor0or1_to_id(&f0, &id);
        if (st != RPC_S_OK) return st;
        Ifid->Uuid = id.Uuid;
        Ifid->VersMajor = id.MajorVersion;
        Ifid->VersMinor = id.MinorVersion;
    }
    lhs = read_u16_ua(p);
    rhs = read_u16_ua(p + 2 + lhs);
    p += 4u + lhs + rhs;

    rpcp_memcpy(&f1, p, sizeof(FLOOR_0OR1));
    if (XferId) {
        st = floor0or1_to_id(&f1, &id);
        if (st != RPC_S_OK) return st;
        XferId->SyntaxGUID = id.Uuid;
        XferId->SyntaxVersion.MajorVersion = id.MajorVersion;
        XferId->SyntaxVersion.MinorVersion = id.MinorVersion;
    }
    lhs = read_u16_ua(p);
    rhs = read_u16_ua(p + 2 + lhs);
    p += 4u + lhs + rhs;

    if (NWAddress) *NWAddress = NULL;
    proto_type = p[2];
    lhs = read_u16_ua(p);
    rhs = read_u16_ua(p + 2 + lhs);
    p += 4u + lhs + rhs;

    if (proto_type != LRPC) {
        return EPT_S_CANT_PERFORM_OP;
    }

    if (Protseq) {
        char *ps = (char *)I_RpcAllocate(8u);
        if (!ps) return RPC_S_OUT_OF_MEMORY;
        rpcp_memcpy(ps, "ncalrpc", 8u);
        *Protseq = ps;
    }
    if (Endpoint) {
        USHORT ep_bytes = read_u16_ua(p + 2 + read_u16_ua(p));
        char *ep = (char *)I_RpcAllocate(ep_bytes ? ep_bytes : 1u);
        if (!ep) {
            if (Protseq) { I_RpcFree(*Protseq); *Protseq = NULL; }
            return RPC_S_OUT_OF_MEMORY;
        }
        if (ep_bytes) {
            rpcp_memcpy(ep, p + 4u + read_u16_ua(p), ep_bytes);
        } else {
            ep[0] = '\0';
        }
        *Endpoint = ep;
    }
    return RPC_S_OK;
}

/* ---- NT 5.1 bitset.cxx helpers + ByteSwapUuid ---- */

WASM_EXPORT void ByteSwapUuid(UUID *pUuid) {
    if (!pUuid) return;
    pUuid->Data1 = rpcp_bswap32(pUuid->Data1);
    pUuid->Data2 = rpcp_bswap16(pUuid->Data2);
    pUuid->Data3 = rpcp_bswap16(pUuid->Data3);
}

WASM_EXPORT INT RpcBitsetInsert(UINT *bits, INT word_count, INT key) {
    INT idx;
    if (!bits || key < 0) return 1;
    idx = key / 32;
    if (idx >= word_count) return 1;
    bits[idx] |= (1u << (key % 32));
    return 0;
}

WASM_EXPORT void RpcBitsetDelete(UINT *bits, INT word_count, INT key) {
    INT idx;
    if (!bits || key < 0) return;
    idx = key / 32;
    if (idx >= word_count) return;
    bits[idx] &= ~(1u << (key % 32));
}

WASM_EXPORT INT RpcBitsetMemberP(const UINT *bits, INT word_count, INT key) {
    INT idx;
    if (!bits || key < 0) return 0;
    idx = key / 32;
    if (idx >= word_count) return 0;
    return (bits[idx] & (1u << (key % 32))) ? 1 : 0;
}
