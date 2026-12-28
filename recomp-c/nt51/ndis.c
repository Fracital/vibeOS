/*
 * NT 5.1 (Windows XP) NDIS core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/ndis/sys/wrapper.h:
 *       NDIS_MAJOR_VERSION (5), NDIS_MINOR_VERSION (1)
 *   - net/ndis/sys/ndis.c:
 *       NdisGetVersion, ndisAddMediaTypeToArray
 *   - net/ndis/sys/common.c:
 *       NdisAllocatePacketPool, NdisAllocatePacketPoolEx,
 *       NdisAllocatePacket, NdisCopyBuffer, NdisCopyFromPacketToPacket
 *   - net/ndis/sys/efilter.c:
 *       EthCreateFilter, EthDeleteFilter, ethFindMulticast,
 *       EthShouldAddressLoopBack
 *   - net/ndis/sys/filter.h:
 *       EthShouldAddressLoopBackMacro
 *   - net/ndis/sys/mac.c:
 *       ndisSplitStatisticsOids, ndisValidOid
 *   - public/ddk/inc/xfilter.h:
 *       ETH_LENGTH_OF_ADDRESS, ETH_IS_MULTICAST, ETH_IS_BROADCAST,
 *       ETH_COMPARE_NETWORK_ADDRESSES, ETH_COMPARE_NETWORK_ADDRESSES_EQ
 *   - public/ddk/inc/ndis.h:
 *       NDIS_STATUS_* codes
 *   - public/sdk/inc/ntddndis.h:
 *       OID_GEN_*, OID_802_3_*, NDIS_MEDIUM, NDIS_PHYSICAL_MEDIUM,
 *       NDIS_HARDWARE_STATUS, NDIS_MEDIA_STATE, NDIS_PACKET_TYPE_*,
 *       NDIS_PROTOCOL_ID_*
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types (wasm32 ILP32 matches Win32 32-bit layout) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef uint32_t NDIS_STATUS;
typedef uint32_t NDIS_OID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NDIS version (net/ndis/sys/wrapper.h) ---- */

#define NDIS_MAJOR_VERSION 5u
#define NDIS_MINOR_VERSION 1u

/* ---- NDIS_STATUS codes (public/ddk/inc/ndis.h) ---- */

#define NDIS_STATUS_SUCCESS             0x00000000u
#define NDIS_STATUS_PENDING             0x00000103u
#define NDIS_STATUS_NOT_RECOGNIZED      0x00010001u
#define NDIS_STATUS_NOT_COPIED          0x00010002u
#define NDIS_STATUS_NOT_ACCEPTED        0x00010003u
#define NDIS_STATUS_CALL_ACTIVE         0x00010007u
#define NDIS_STATUS_FAILURE             0xC0000001u
#define NDIS_STATUS_RESOURCES           0xC000009Au
#define NDIS_STATUS_NOT_SUPPORTED       0xC00000BBu
#define NDIS_STATUS_BAD_VERSION         0xC0010004u
#define NDIS_STATUS_MULTICAST_FULL      0xC0010009u
#define NDIS_STATUS_INVALID_LENGTH      0xC0010014u
#define NDIS_STATUS_INVALID_DATA        0xC0010015u
#define NDIS_STATUS_BUFFER_TOO_SHORT    0xC0010016u
#define NDIS_STATUS_INVALID_OID         0xC0010017u

/* ---- NDIS_MEDIUM (public/sdk/inc/ntddndis.h) ---- */

#define NdisMedium802_3         0u
#define NdisMedium802_5         1u
#define NdisMediumFddi          2u
#define NdisMediumWan           3u
#define NdisMediumLocalTalk     4u
#define NdisMediumDix           5u
#define NdisMediumArcnetRaw     6u
#define NdisMediumArcnet878_2   7u
#define NdisMediumAtm           8u
#define NdisMediumWirelessWan   9u
#define NdisMediumIrda          10u
#define NdisMediumBpc           11u
#define NdisMediumCoWan         12u
#define NdisMedium1394          13u
#define NdisMediumMax           14u

/* ---- NDIS_PHYSICAL_MEDIUM (public/sdk/inc/ntddndis.h) ---- */

#define NdisPhysicalMediumUnspecified   0u
#define NdisPhysicalMediumWirelessLan   1u
#define NdisPhysicalMediumCableModem    2u
#define NdisPhysicalMediumPhoneLine     3u
#define NdisPhysicalMediumPowerLine     4u
#define NdisPhysicalMediumDSL           5u
#define NdisPhysicalMediumFibreChannel  6u
#define NdisPhysicalMedium1394          7u
#define NdisPhysicalMediumWirelessWan   8u
#define NdisPhysicalMediumMax           9u

/* ---- NDIS_HARDWARE_STATUS (public/sdk/inc/ntddndis.h) ---- */

#define NdisHardwareStatusReady         0u
#define NdisHardwareStatusInitializing  1u
#define NdisHardwareStatusReset         2u
#define NdisHardwareStatusClosing       3u
#define NdisHardwareStatusNotReady      4u

/* ---- NDIS_MEDIA_STATE (public/sdk/inc/ntddndis.h) ---- */

#define NdisMediaStateConnected         0u
#define NdisMediaStateDisconnected      1u

/* ---- NDIS_PROTOCOL_ID_* (public/sdk/inc/ntddndis.h) ---- */

#define NDIS_PROTOCOL_ID_DEFAULT        0x00u
#define NDIS_PROTOCOL_ID_TCP_IP         0x02u
#define NDIS_PROTOCOL_ID_IPX            0x06u
#define NDIS_PROTOCOL_ID_NBF            0x07u
#define NDIS_PROTOCOL_ID_MAX            0x0Fu
#define NDIS_PROTOCOL_ID_MASK           0x0Fu

/* ---- Packet filter bitmasks (public/sdk/inc/ntddndis.h) ---- */

#define NDIS_PACKET_TYPE_DIRECTED        0x00000001u
#define NDIS_PACKET_TYPE_MULTICAST       0x00000002u
#define NDIS_PACKET_TYPE_ALL_MULTICAST   0x00000004u
#define NDIS_PACKET_TYPE_BROADCAST       0x00000008u
#define NDIS_PACKET_TYPE_SOURCE_ROUTING  0x00000010u
#define NDIS_PACKET_TYPE_PROMISCUOUS     0x00000020u
#define NDIS_PACKET_TYPE_SMT             0x00000040u
#define NDIS_PACKET_TYPE_ALL_LOCAL       0x00000080u
#define NDIS_PACKET_TYPE_GROUP           0x00001000u
#define NDIS_PACKET_TYPE_ALL_FUNCTIONAL  0x00002000u
#define NDIS_PACKET_TYPE_FUNCTIONAL      0x00004000u
#define NDIS_PACKET_TYPE_MAC_FRAME       0x00008000u

/* ---- General OIDs (public/sdk/inc/ntddndis.h) ---- */

#define OID_GEN_SUPPORTED_LIST              0x00010101u
#define OID_GEN_HARDWARE_STATUS             0x00010102u
#define OID_GEN_MEDIA_SUPPORTED             0x00010103u
#define OID_GEN_MEDIA_IN_USE                0x00010104u
#define OID_GEN_MAXIMUM_LOOKAHEAD           0x00010105u
#define OID_GEN_MAXIMUM_FRAME_SIZE          0x00010106u
#define OID_GEN_LINK_SPEED                  0x00010107u
#define OID_GEN_TRANSMIT_BUFFER_SPACE       0x00010108u
#define OID_GEN_RECEIVE_BUFFER_SPACE        0x00010109u
#define OID_GEN_TRANSMIT_BLOCK_SIZE         0x0001010Au
#define OID_GEN_RECEIVE_BLOCK_SIZE          0x0001010Bu
#define OID_GEN_VENDOR_ID                   0x0001010Cu
#define OID_GEN_VENDOR_DESCRIPTION          0x0001010Du
#define OID_GEN_CURRENT_PACKET_FILTER       0x0001010Eu
#define OID_GEN_CURRENT_LOOKAHEAD           0x0001010Fu
#define OID_GEN_DRIVER_VERSION              0x00010110u
#define OID_GEN_MAXIMUM_TOTAL_SIZE          0x00010111u
#define OID_GEN_PROTOCOL_OPTIONS            0x00010112u
#define OID_GEN_MAC_OPTIONS                 0x00010113u
#define OID_GEN_MEDIA_CONNECT_STATUS        0x00010114u
#define OID_GEN_MAXIMUM_SEND_PACKETS        0x00010115u
#define OID_GEN_VENDOR_DRIVER_VERSION       0x00010116u
#define OID_GEN_SUPPORTED_GUIDS             0x00010117u
#define OID_GEN_NETWORK_LAYER_ADDRESSES     0x00010118u
#define OID_GEN_TRANSPORT_HEADER_OFFSET     0x00010119u
#define OID_GEN_MACHINE_NAME                0x0001021Au
#define OID_GEN_RNDIS_CONFIG_PARAMETER      0x0001021Bu
#define OID_GEN_VLAN_ID                     0x0001021Cu
#define OID_GEN_MEDIA_CAPABILITIES          0x00010201u
#define OID_GEN_PHYSICAL_MEDIUM             0x00010202u

/* ---- General statistics OIDs ---- */

#define OID_GEN_XMIT_OK                     0x00020101u
#define OID_GEN_RCV_OK                      0x00020102u
#define OID_GEN_XMIT_ERROR                  0x00020103u
#define OID_GEN_RCV_ERROR                   0x00020104u
#define OID_GEN_RCV_NO_BUFFER               0x00020105u
#define OID_GEN_DIRECTED_BYTES_XMIT         0x00020201u
#define OID_GEN_DIRECTED_FRAMES_XMIT        0x00020202u
#define OID_GEN_MULTICAST_BYTES_XMIT        0x00020203u
#define OID_GEN_MULTICAST_FRAMES_XMIT       0x00020204u
#define OID_GEN_BROADCAST_BYTES_XMIT        0x00020205u
#define OID_GEN_BROADCAST_FRAMES_XMIT       0x00020206u
#define OID_GEN_DIRECTED_BYTES_RCV          0x00020207u
#define OID_GEN_DIRECTED_FRAMES_RCV         0x00020208u
#define OID_GEN_MULTICAST_BYTES_RCV         0x00020209u
#define OID_GEN_MULTICAST_FRAMES_RCV        0x0002020Au
#define OID_GEN_BROADCAST_BYTES_RCV         0x0002020Bu
#define OID_GEN_BROADCAST_FRAMES_RCV        0x0002020Cu
#define OID_GEN_RCV_CRC_ERROR               0x0002020Du
#define OID_GEN_TRANSMIT_QUEUE_LENGTH       0x0002020Eu
#define OID_GEN_GET_TIME_CAPS               0x0002020Fu
#define OID_GEN_GET_NETCARD_TIME            0x00020210u
#define OID_GEN_NETCARD_LOAD                0x00020211u
#define OID_GEN_DEVICE_PROFILE              0x00020212u
#define OID_GEN_INIT_TIME_MS                0x00020213u
#define OID_GEN_RESET_COUNTS                0x00020214u
#define OID_GEN_MEDIA_SENSE_COUNTS          0x00020215u
#define OID_GEN_FRIENDLY_NAME               0x00020216u
#define OID_GEN_MINIPORT_INFO               0x00020217u
#define OID_GEN_RESET_VERIFY_PARAMETERS     0x00020218u

/* ---- 802.3 Ethernet OIDs ---- */

#define OID_802_3_PERMANENT_ADDRESS         0x01010101u
#define OID_802_3_CURRENT_ADDRESS           0x01010102u
#define OID_802_3_MULTICAST_LIST            0x01010103u
#define OID_802_3_MAXIMUM_LIST_SIZE         0x01010104u
#define OID_802_3_MAC_OPTIONS               0x01010105u
#define OID_802_3_RCV_ERROR_ALIGNMENT       0x01020101u
#define OID_802_3_XMIT_ONE_COLLISION        0x01020102u
#define OID_802_3_XMIT_MORE_COLLISIONS      0x01020103u
#define OID_802_3_XMIT_DEFERRED             0x01020201u
#define OID_802_3_XMIT_MAX_COLLISIONS       0x01020202u
#define OID_802_3_RCV_OVERRUN               0x01020203u
#define OID_802_3_XMIT_UNDERRUN             0x01020204u
#define OID_802_3_XMIT_HEARTBEAT_FAILURE    0x01020205u
#define OID_802_3_XMIT_TIMES_CRS_LOST       0x01020206u
#define OID_802_3_XMIT_LATE_COLLISIONS      0x01020207u

/* ---- Ethernet frame constants ---- */

#define ETH_LENGTH_OF_ADDRESS   6u
#define ETH_HEADER_SIZE         14u
#define ETH_VLAN_HEADER_SIZE    18u
#define ETH_VLAN_TPID           0x8100u
#define ETH_MIN_FRAME_SIZE      60u
#define ETH_MAX_PAYLOAD_SIZE    1500u
#define ETH_MAX_FRAME_SIZE      1514u
#define ETH_MAX_VLAN_FRAME_SIZE 1518u
#define ETH_FCS_SIZE            4u
#define ETH_802_3_MAX_LENGTH    0x05DCu
#define ETH_II_MIN_TYPE         0x0600u

/* ---- Static pool limits ---- */

#define NDIS_MAX_MEDIA_ARRAY    16u
#define NDIS_MAX_FILTERS        8u
#define NDIS_MAX_MULTICAST_LIST 32u
#define NDIS_MAX_PACKETS        64u
#define NDIS_MAX_BUFFERS        128u
#define NDIS_DATA_POOL_SIZE     65536u
#define NDIS_INVALID_HANDLE     0xFFFFFFFFu

/* ---- Small freestanding memory helpers ---- */

static void ndis_memcpy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static void ndis_memset(void *dst, BYTE val, ULONG len) {
    BYTE *d = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = val;
    }
}

static USHORT read_be16(const BYTE *p) {
    return (USHORT)(((USHORT)p[0] << 8) | (USHORT)p[1]);
}

static void write_be16(BYTE *p, USHORT v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static ULONG read_le32(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static USHORT read_le16(const BYTE *p) {
    return (USHORT)(((USHORT)p[0]) | ((USHORT)p[1] << 8));
}

/* ============================================================================
 * 1. NDIS version and media constants
 *    Origins: net/ndis/sys/wrapper.h, net/ndis/sys/ndis.c, ntddndis.h
 * ============================================================================ */

static ULONG g_media_array[NDIS_MAX_MEDIA_ARRAY];
static ULONG g_media_array_count = 0u;

WASM_EXPORT ULONG NdisGetVersion(void) {
    return (NDIS_MAJOR_VERSION << 16) | NDIS_MINOR_VERSION;
}

WASM_EXPORT BOOL ndis_is_valid_medium(ULONG medium) {
    return (medium < NdisMediumMax) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ndis_is_valid_physical_medium(ULONG phys_medium) {
    return (phys_medium < NdisPhysicalMediumMax) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ndis_is_valid_hardware_status(ULONG status) {
    return (status <= NdisHardwareStatusNotReady) ? TRUE : FALSE;
}

WASM_EXPORT ULONG ndis_medium_max_frame_size(ULONG medium) {
    switch (medium) {
        case NdisMedium802_3:
        case NdisMediumDix:
            return ETH_MAX_PAYLOAD_SIZE;
        case NdisMedium802_5:
            return 4082u;
        case NdisMediumFddi:
            return 4478u;
        case NdisMediumWan:
        case NdisMediumCoWan:
            return 1500u;
        case NdisMediumLocalTalk:
            return 600u;
        case NdisMediumArcnetRaw:
        case NdisMediumArcnet878_2:
            return 1500u;
        case NdisMediumAtm:
            return 9180u;
        case NdisMediumIrda:
            return 2048u;
        case NdisMedium1394:
            return 2048u;
        default:
            return 0u;
    }
}

WASM_EXPORT ULONG ndis_medium_header_size(ULONG medium) {
    switch (medium) {
        case NdisMedium802_3:
        case NdisMediumDix:
            return ETH_HEADER_SIZE;
        case NdisMedium802_5:
            return 14u;
        case NdisMediumFddi:
            return 13u;
        case NdisMediumLocalTalk:
            return 3u;
        case NdisMediumArcnetRaw:
            return 2u;
        case NdisMediumArcnet878_2:
            return 6u;
        default:
            return 0u;
    }
}

WASM_EXPORT ULONG ndis_medium_addr_length(ULONG medium) {
    switch (medium) {
        case NdisMedium802_3:
        case NdisMedium802_5:
        case NdisMediumFddi:
        case NdisMediumDix:
            return ETH_LENGTH_OF_ADDRESS;
        case NdisMediumLocalTalk:
        case NdisMediumArcnetRaw:
        case NdisMediumArcnet878_2:
            return 1u;
        case NdisMedium1394:
            return 8u;
        default:
            return 0u;
    }
}

WASM_EXPORT void ndis_media_array_reset(void) {
    g_media_array_count = 0u;
    ndis_memset(g_media_array, 0, sizeof(g_media_array));
}

/*
 * Mirrors ndisAddMediaTypeToArray (net/ndis/sys/ndis.c):
 * Rejects built-in values <= NdisMediumIrda and rejects duplicates.
 */
WASM_EXPORT NDIS_STATUS ndis_media_array_add(ULONG medium) {
    ULONG i;
    if (medium <= NdisMediumIrda) {
        return NDIS_STATUS_NOT_ACCEPTED;
    }
    for (i = 0; i < g_media_array_count; i++) {
        if (g_media_array[i] == medium) {
            return NDIS_STATUS_SUCCESS;
        }
    }
    if (g_media_array_count >= NDIS_MAX_MEDIA_ARRAY) {
        return NDIS_STATUS_RESOURCES;
    }
    g_media_array[g_media_array_count++] = medium;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_media_array_count(void) {
    return g_media_array_count;
}

WASM_EXPORT ULONG ndis_media_array_get(ULONG index) {
    if (index >= g_media_array_count) {
        return NDIS_INVALID_HANDLE;
    }
    return g_media_array[index];
}

/* ============================================================================
 * 2. Ethernet 802.3 / Ethernet II header & address helpers
 *    Origins: public/ddk/inc/xfilter.h, net/ndis/sys/efilter.c
 * ============================================================================ */

WASM_EXPORT BOOL eth_is_multicast(const BYTE *addr) {
    if (addr == NULL) {
        return FALSE;
    }
    return (addr[0] & 0x01u) ? TRUE : FALSE;
}

/*
 * Full 6-byte Ethernet broadcast check (ff:ff:ff:ff:ff:ff).
 * Note: xfilter.h ETH_IS_BROADCAST only tests bytes 0..1; we check all 6.
 */
WASM_EXPORT BOOL eth_is_broadcast(const BYTE *addr) {
    if (addr == NULL) {
        return FALSE;
    }
    return (addr[0] == 0xFFu && addr[1] == 0xFFu &&
            addr[2] == 0xFFu && addr[3] == 0xFFu &&
            addr[4] == 0xFFu && addr[5] == 0xFFu) ? TRUE : FALSE;
}

WASM_EXPORT BOOL eth_is_unicast(const BYTE *addr) {
    if (addr == NULL) {
        return FALSE;
    }
    return (addr[0] & 0x01u) ? FALSE : TRUE;
}

WASM_EXPORT BOOL eth_is_zero_addr(const BYTE *addr) {
    ULONG i;
    if (addr == NULL) {
        return TRUE;
    }
    for (i = 0; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (addr[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

/*
 * Exact ordering of ETH_COMPARE_NETWORK_ADDRESSES in public/ddk/inc/xfilter.h:
 * Compare bytes [2..5] as little-endian ULONG, then bytes [0..1] as LE USHORT.
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
WASM_EXPORT INT eth_compare_addresses(const BYTE *a, const BYTE *b) {
    ULONG a_hi, b_hi;
    USHORT a_lo, b_lo;
    if (a == NULL || b == NULL) {
        return (a == b) ? 0 : ((a == NULL) ? -1 : 1);
    }
    a_hi = read_le32(a + 2);
    b_hi = read_le32(b + 2);
    if (a_hi > b_hi) {
        return 1;
    }
    if (a_hi < b_hi) {
        return -1;
    }
    a_lo = read_le16(a);
    b_lo = read_le16(b);
    if (a_lo > b_lo) {
        return 1;
    }
    if (a_lo < b_lo) {
        return -1;
    }
    return 0;
}

/*
 * Exact ETH_COMPARE_NETWORK_ADDRESSES_EQ semantics:
 * Returns 0 if equal, 1 if not equal.
 */
WASM_EXPORT INT eth_compare_addresses_eq(const BYTE *a, const BYTE *b) {
    return (eth_compare_addresses(a, b) == 0) ? 0 : 1;
}

WASM_EXPORT void eth_copy_address(BYTE *dst, const BYTE *src) {
    if (dst == NULL || src == NULL) {
        return;
    }
    ndis_memcpy(dst, src, ETH_LENGTH_OF_ADDRESS);
}

/*
 * Validates an Ethernet II or IEEE 802.3 frame (without FCS).
 * Rejects frames shorter than header or longer than max frame size,
 * and rejects the undefined EtherType/Length gap 0x05DD..0x05FF.
 * For 802.3 length frames, verifies payload length is >= stated length.
 */
WASM_EXPORT NDIS_STATUS eth_validate_frame(const BYTE *frame, ULONG frame_len) {
    USHORT type_or_len;
    ULONG hdr_len = ETH_HEADER_SIZE;
    ULONG payload_len;

    if (frame == NULL || frame_len < ETH_HEADER_SIZE) {
        return NDIS_STATUS_BUFFER_TOO_SHORT;
    }

    type_or_len = read_be16(frame + 12);
    if (type_or_len == ETH_VLAN_TPID) {
        if (frame_len < ETH_VLAN_HEADER_SIZE) {
            return NDIS_STATUS_BUFFER_TOO_SHORT;
        }
        if (frame_len > ETH_MAX_VLAN_FRAME_SIZE) {
            return NDIS_STATUS_INVALID_LENGTH;
        }
        hdr_len = ETH_VLAN_HEADER_SIZE;
        type_or_len = read_be16(frame + 16);
    } else {
        if (frame_len > ETH_MAX_FRAME_SIZE) {
            return NDIS_STATUS_INVALID_LENGTH;
        }
    }

    if (type_or_len > ETH_802_3_MAX_LENGTH && type_or_len < ETH_II_MIN_TYPE) {
        return NDIS_STATUS_INVALID_DATA;
    }

    payload_len = frame_len - hdr_len;
    if (type_or_len <= ETH_802_3_MAX_LENGTH && payload_len < (ULONG)type_or_len) {
        return NDIS_STATUS_INVALID_LENGTH;
    }

    return NDIS_STATUS_SUCCESS;
}

/*
 * Parses an Ethernet II / 802.3 header (with optional 802.1Q VLAN tag).
 * Writes:
 *   dst_out (6 bytes, optional)
 *   src_out (6 bytes, optional)
 *   type_or_len_out (uint16/ULONG, optional)
 *   vlan_tci_out (uint16/ULONG, optional; 0xFFFFFFFF if untagged)
 *   hdr_len_out (ULONG, optional; 14 or 18)
 */
WASM_EXPORT NDIS_STATUS eth_parse_header(
    const BYTE *frame,
    ULONG frame_len,
    BYTE *dst_out,
    BYTE *src_out,
    ULONG *type_or_len_out,
    ULONG *vlan_tci_out,
    ULONG *hdr_len_out
) {
    NDIS_STATUS status;
    USHORT tpid;
    ULONG hdr_len = ETH_HEADER_SIZE;
    ULONG vlan_tci = NDIS_INVALID_HANDLE;

    status = eth_validate_frame(frame, frame_len);
    if (status != NDIS_STATUS_SUCCESS) {
        return status;
    }

    if (dst_out != NULL) {
        ndis_memcpy(dst_out, frame, ETH_LENGTH_OF_ADDRESS);
    }
    if (src_out != NULL) {
        ndis_memcpy(src_out, frame + 6, ETH_LENGTH_OF_ADDRESS);
    }

    tpid = read_be16(frame + 12);
    if (tpid == ETH_VLAN_TPID) {
        vlan_tci = (ULONG)read_be16(frame + 14);
        tpid = read_be16(frame + 16);
        hdr_len = ETH_VLAN_HEADER_SIZE;
    }

    if (type_or_len_out != NULL) {
        *type_or_len_out = (ULONG)tpid;
    }
    if (vlan_tci_out != NULL) {
        *vlan_tci_out = vlan_tci;
    }
    if (hdr_len_out != NULL) {
        *hdr_len_out = hdr_len;
    }
    return NDIS_STATUS_SUCCESS;
}

/*
 * Builds an Ethernet II / 802.3 header in out_buf.
 * If vlan_tci != 0xFFFFFFFF, inserts a 4-byte 802.1Q tag (TPID 0x8100).
 * Returns header length written (14 or 18) via hdr_len_out.
 */
WASM_EXPORT NDIS_STATUS eth_build_header(
    BYTE *out_buf,
    ULONG out_cap,
    const BYTE *dst,
    const BYTE *src,
    ULONG type_or_len,
    ULONG vlan_tci,
    ULONG *hdr_len_out
) {
    BOOL has_vlan = (vlan_tci != NDIS_INVALID_HANDLE) ? TRUE : FALSE;
    ULONG hdr_len = has_vlan ? ETH_VLAN_HEADER_SIZE : ETH_HEADER_SIZE;

    if (out_buf == NULL || dst == NULL || src == NULL) {
        return NDIS_STATUS_INVALID_DATA;
    }
    if (out_cap < hdr_len) {
        return NDIS_STATUS_BUFFER_TOO_SHORT;
    }
    if (type_or_len > 0xFFFFu ||
        (type_or_len > ETH_802_3_MAX_LENGTH && type_or_len < ETH_II_MIN_TYPE)) {
        return NDIS_STATUS_INVALID_DATA;
    }

    ndis_memcpy(out_buf, dst, ETH_LENGTH_OF_ADDRESS);
    ndis_memcpy(out_buf + 6, src, ETH_LENGTH_OF_ADDRESS);
    if (has_vlan) {
        write_be16(out_buf + 12, ETH_VLAN_TPID);
        write_be16(out_buf + 14, (USHORT)(vlan_tci & 0xFFFFu));
        write_be16(out_buf + 16, (USHORT)(type_or_len & 0xFFFFu));
    } else {
        write_be16(out_buf + 12, (USHORT)(type_or_len & 0xFFFFu));
    }

    if (hdr_len_out != NULL) {
        *hdr_len_out = hdr_len;
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG eth_extract_ethertype(const BYTE *frame, ULONG frame_len) {
    USHORT t;
    if (frame == NULL || frame_len < ETH_HEADER_SIZE) {
        return NDIS_INVALID_HANDLE;
    }
    t = read_be16(frame + 12);
    if (t == ETH_VLAN_TPID) {
        if (frame_len < ETH_VLAN_HEADER_SIZE) {
            return NDIS_INVALID_HANDLE;
        }
        t = read_be16(frame + 16);
    }
    return (ULONG)t;
}

/* ============================================================================
 * 3. IEEE 802.3 CRC-32 and 64-bit multicast hash filter
 * ============================================================================ */

static ULONG g_crc32_table[256];
static BOOL g_crc32_ready = FALSE;

static void eth_crc32_init_table(void) {
    ULONG i, j, c;
    if (g_crc32_ready) {
        return;
    }
    for (i = 0; i < 256u; i++) {
        c = i;
        for (j = 0; j < 8u; j++) {
            if (c & 1u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = TRUE;
}

WASM_EXPORT ULONG eth_crc32_update(ULONG init_crc, const BYTE *data, ULONG len) {
    ULONG i, crc;
    eth_crc32_init_table();
    crc = init_crc;
    if (data == NULL) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        crc = g_crc32_table[(crc ^ data[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

WASM_EXPORT ULONG eth_crc32(const BYTE *data, ULONG len) {
    return eth_crc32_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/*
 * Verifies an Ethernet frame whose final 4 bytes are the little-endian FCS.
 */
WASM_EXPORT BOOL eth_crc32_verify(const BYTE *frame, ULONG frame_len_with_fcs) {
    ULONG payload_len;
    ULONG computed;
    ULONG stored;
    if (frame == NULL || frame_len_with_fcs < ETH_HEADER_SIZE + ETH_FCS_SIZE) {
        return FALSE;
    }
    payload_len = frame_len_with_fcs - ETH_FCS_SIZE;
    computed = eth_crc32(frame, payload_len);
    stored = read_le32(frame + payload_len);
    return (computed == stored) ? TRUE : FALSE;
}

/*
 * Standard 802.3 multicast hash index (0..63):
 * Uses the top 6 bits of the raw (non-inverted) IEEE 802.3 CRC-32 accumulator
 * or inverted CRC-32; the classic NE2000/8390/RTL8139 convention takes
 * bits [31:26] of the CRC-32 over the 6-byte destination MAC.
 */
WASM_EXPORT ULONG eth_multicast_hash_bit(const BYTE *addr) {
    ULONG crc;
    if (addr == NULL) {
        return 0u;
    }
    crc = eth_crc32(addr, ETH_LENGTH_OF_ADDRESS);
    return (crc >> 26) & 0x3Fu;
}

/*
 * hash_regs points to 2 little-endian uint32 words (64 bits total):
 * hash_regs[0] = bits 0..31, hash_regs[1] = bits 32..63.
 */
WASM_EXPORT void eth_multicast_hash_set_bit(ULONG *hash_regs, const BYTE *addr) {
    ULONG bit;
    if (hash_regs == NULL || addr == NULL) {
        return;
    }
    bit = eth_multicast_hash_bit(addr);
    hash_regs[bit >> 5] |= (1u << (bit & 31u));
}

WASM_EXPORT BOOL eth_multicast_hash_test_bit(const ULONG *hash_regs, const BYTE *addr) {
    ULONG bit;
    if (hash_regs == NULL || addr == NULL) {
        return FALSE;
    }
    bit = eth_multicast_hash_bit(addr);
    return (hash_regs[bit >> 5] & (1u << (bit & 31u))) ? TRUE : FALSE;
}

/* ============================================================================
 * 4. Ethernet filter database and packet filter bitmask evaluation
 *    Origins: net/ndis/sys/efilter.c, net/ndis/sys/filter.h
 * ============================================================================ */

typedef struct {
    BOOL  used;
    BYTE  adapter_addr[ETH_LENGTH_OF_ADDRESS];
    ULONG packet_filter;
    ULONG media_state;
    ULONG num_mcast;
    BYTE  mcast_list[NDIS_MAX_MULTICAST_LIST][ETH_LENGTH_OF_ADDRESS];
    ULONG mcast_hash[2];
} EthFilterSlot;

static EthFilterSlot g_filters[NDIS_MAX_FILTERS];

static void eth_rebuild_hash(EthFilterSlot *f) {
    ULONG i;
    f->mcast_hash[0] = 0u;
    f->mcast_hash[1] = 0u;
    for (i = 0; i < f->num_mcast; i++) {
        eth_multicast_hash_set_bit(f->mcast_hash, f->mcast_list[i]);
    }
}

/*
 * Direct port of ethFindMulticast (net/ndis/sys/efilter.c):
 * Binary search over the sorted multicast address array.
 */
static BOOL eth_find_multicast_sorted(
    ULONG count,
    const BYTE addrs[][ETH_LENGTH_OF_ADDRESS],
    const BYTE *target
) {
    ULONG bottom = 0u;
    ULONG middle;
    ULONG top;
    INT result;

    if (count == 0u || target == NULL) {
        return FALSE;
    }

    middle = count / 2u;
    top = count - 1u;

    while (middle <= top && middle >= bottom) {
        result = eth_compare_addresses(addrs[middle], target);
        if (result == 0) {
            return TRUE;
        }
        if (result > 0) {
            if (middle == 0u) {
                break;
            }
            top = middle - 1u;
        } else {
            bottom = middle + 1u;
        }
        middle = bottom + (((top + 1u) - bottom) / 2u);
    }

    return FALSE;
}

WASM_EXPORT void eth_filter_reset_all(void) {
    ndis_memset(g_filters, 0, sizeof(g_filters));
}

WASM_EXPORT ULONG eth_filter_create(const BYTE *adapter_addr) {
    ULONG i;
    for (i = 0; i < NDIS_MAX_FILTERS; i++) {
        if (!g_filters[i].used) {
            ndis_memset(&g_filters[i], 0, sizeof(EthFilterSlot));
            g_filters[i].used = TRUE;
            g_filters[i].media_state = NdisMediaStateConnected;
            if (adapter_addr != NULL) {
                eth_copy_address(g_filters[i].adapter_addr, adapter_addr);
            }
            return i;
        }
    }
    return NDIS_INVALID_HANDLE;
}

WASM_EXPORT NDIS_STATUS eth_filter_delete(ULONG handle) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    ndis_memset(&g_filters[handle], 0, sizeof(EthFilterSlot));
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS eth_filter_set_adapter_addr(ULONG handle, const BYTE *addr) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used || addr == NULL) {
        return NDIS_STATUS_INVALID_DATA;
    }
    eth_copy_address(g_filters[handle].adapter_addr, addr);
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS eth_filter_set_packet_filter(ULONG handle, ULONG filter_bits) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    g_filters[handle].packet_filter = filter_bits;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG eth_filter_get_packet_filter(ULONG handle) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return 0u;
    }
    return g_filters[handle].packet_filter;
}

WASM_EXPORT NDIS_STATUS eth_filter_set_media_state(ULONG handle, ULONG media_state) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    if (media_state != NdisMediaStateConnected &&
        media_state != NdisMediaStateDisconnected) {
        return NDIS_STATUS_INVALID_DATA;
    }
    g_filters[handle].media_state = media_state;
    return NDIS_STATUS_SUCCESS;
}

/*
 * Replaces the multicast address list for a filter slot.
 * Sorts entries using eth_compare_addresses and deduplicates so
 * ethFindMulticast binary search works identically to NT 5.1.
 */
WASM_EXPORT NDIS_STATUS eth_filter_set_multicast_list(
    ULONG handle,
    const BYTE *addrs,
    ULONG byte_len
) {
    EthFilterSlot *f;
    ULONG count;
    ULONG i, j;
    BYTE temp[ETH_LENGTH_OF_ADDRESS];
    ULONG unique_count = 0u;

    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    if ((byte_len % ETH_LENGTH_OF_ADDRESS) != 0u) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    count = byte_len / ETH_LENGTH_OF_ADDRESS;
    if (count > NDIS_MAX_MULTICAST_LIST) {
        return NDIS_STATUS_MULTICAST_FULL;
    }
    if (count > 0u && addrs == NULL) {
        return NDIS_STATUS_INVALID_DATA;
    }

    f = &g_filters[handle];
    for (i = 0; i < count; i++) {
        const BYTE *src = addrs + (i * ETH_LENGTH_OF_ADDRESS);
        if (!eth_is_multicast(src)) {
            return NDIS_STATUS_INVALID_DATA;
        }
        eth_copy_address(f->mcast_list[i], src);
    }

    /* Insertion sort using ETH_COMPARE_NETWORK_ADDRESSES ordering */
    for (i = 1; i < count; i++) {
        eth_copy_address(temp, f->mcast_list[i]);
        j = i;
        while (j > 0u && eth_compare_addresses(f->mcast_list[j - 1u], temp) > 0) {
            eth_copy_address(f->mcast_list[j], f->mcast_list[j - 1u]);
            j--;
        }
        eth_copy_address(f->mcast_list[j], temp);
    }

    /* Deduplicate in place */
    for (i = 0; i < count; i++) {
        if (unique_count == 0u ||
            eth_compare_addresses(f->mcast_list[unique_count - 1u], f->mcast_list[i]) != 0) {
            if (unique_count != i) {
                eth_copy_address(f->mcast_list[unique_count], f->mcast_list[i]);
            }
            unique_count++;
        }
    }

    f->num_mcast = unique_count;
    eth_rebuild_hash(f);
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG eth_filter_count_multicast(ULONG handle) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used) {
        return 0u;
    }
    return g_filters[handle].num_mcast;
}

WASM_EXPORT BOOL eth_filter_find_multicast(ULONG handle, const BYTE *addr) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used || addr == NULL) {
        return FALSE;
    }
    return eth_find_multicast_sorted(
        g_filters[handle].num_mcast,
        (const BYTE (*)[ETH_LENGTH_OF_ADDRESS])g_filters[handle].mcast_list,
        addr
    );
}

WASM_EXPORT NDIS_STATUS eth_filter_get_multicast_hash(ULONG handle, ULONG *hash_out) {
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used || hash_out == NULL) {
        return NDIS_STATUS_FAILURE;
    }
    hash_out[0] = g_filters[handle].mcast_hash[0];
    hash_out[1] = g_filters[handle].mcast_hash[1];
    return NDIS_STATUS_SUCCESS;
}

/*
 * Evaluates a destination MAC address against the filter's packet filter
 * bitmask (DIRECTED, MULTICAST, ALL_MULTICAST, BROADCAST, PROMISCUOUS,
 * ALL_LOCAL) and media state.
 * Returns the matched NDIS_PACKET_TYPE_* bitmask (0 means drop).
 */
WASM_EXPORT ULONG eth_filter_evaluate_packet(ULONG handle, const BYTE *dst_addr) {
    const EthFilterSlot *f;
    ULONG classes;
    ULONG matched = 0u;

    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used || dst_addr == NULL) {
        return 0u;
    }
    f = &g_filters[handle];
    if (f->media_state != NdisMediaStateConnected) {
        return 0u;
    }

    classes = f->packet_filter;

    if (eth_is_multicast(dst_addr)) {
        if (eth_is_broadcast(dst_addr)) {
            if (classes & NDIS_PACKET_TYPE_BROADCAST) {
                matched |= NDIS_PACKET_TYPE_BROADCAST;
            }
        } else {
            if (classes & NDIS_PACKET_TYPE_ALL_MULTICAST) {
                matched |= NDIS_PACKET_TYPE_ALL_MULTICAST;
            }
            if ((classes & NDIS_PACKET_TYPE_MULTICAST) &&
                eth_find_multicast_sorted(
                    f->num_mcast,
                    (const BYTE (*)[ETH_LENGTH_OF_ADDRESS])f->mcast_list,
                    dst_addr)) {
                matched |= NDIS_PACKET_TYPE_MULTICAST;
            }
        }
    } else {
        if ((classes & NDIS_PACKET_TYPE_DIRECTED) &&
            eth_compare_addresses_eq(dst_addr, f->adapter_addr) == 0) {
            matched |= NDIS_PACKET_TYPE_DIRECTED;
        }
    }

    if (classes & NDIS_PACKET_TYPE_PROMISCUOUS) {
        matched |= NDIS_PACKET_TYPE_PROMISCUOUS;
    }
    if (classes & NDIS_PACKET_TYPE_ALL_LOCAL) {
        matched |= NDIS_PACKET_TYPE_ALL_LOCAL;
    }

    return matched;
}

/*
 * Direct port of EthShouldAddressLoopBack / EthShouldAddressLoopBackMacro
 * (net/ndis/sys/efilter.c, net/ndis/sys/filter.h).
 * Returns TRUE if the frame should loop back.
 * Sets *self_directed_out to TRUE if destination equals adapter address.
 */
WASM_EXPORT BOOL eth_filter_should_loopback(
    ULONG handle,
    const BYTE *dst_addr,
    BOOL *self_directed_out
) {
    const EthFilterSlot *f;
    ULONG classes;
    BOOL loopback = FALSE;
    BOOL self_directed = FALSE;

    if (self_directed_out != NULL) {
        *self_directed_out = FALSE;
    }
    if (handle >= NDIS_MAX_FILTERS || !g_filters[handle].used || dst_addr == NULL) {
        return FALSE;
    }
    f = &g_filters[handle];
    classes = f->packet_filter;

    if (eth_is_multicast(dst_addr)) {
        if (eth_is_broadcast(dst_addr)) {
            if (classes & NDIS_PACKET_TYPE_BROADCAST) {
                loopback = TRUE;
            }
        } else {
            if ((classes & NDIS_PACKET_TYPE_ALL_MULTICAST) ||
                ((classes & NDIS_PACKET_TYPE_MULTICAST) &&
                 eth_find_multicast_sorted(
                     f->num_mcast,
                     (const BYTE (*)[ETH_LENGTH_OF_ADDRESS])f->mcast_list,
                     dst_addr))) {
                loopback = TRUE;
            }
        }
    } else {
        if (eth_compare_addresses_eq(dst_addr, f->adapter_addr) == 0) {
            loopback = TRUE;
            self_directed = TRUE;
        }
    }

    if (classes & (NDIS_PACKET_TYPE_PROMISCUOUS | NDIS_PACKET_TYPE_ALL_LOCAL)) {
        loopback = TRUE;
    }

    if (self_directed_out != NULL) {
        *self_directed_out = self_directed;
    }
    return loopback;
}

/* ============================================================================
 * 5. NDIS_PACKET / NDIS_BUFFER descriptor pool & chain math
 *    Origins: net/ndis/sys/common.c (NdisAllocatePacketPoolEx,
 *             NdisAllocatePacket, NdisCopyFromPacketToPacket)
 * ============================================================================ */

typedef struct {
    BOOL  used;
    ULONG next;       /* NDIS_INVALID_HANDLE for end of chain */
    ULONG data_off;   /* Offset in g_data_pool */
    ULONG capacity;   /* Allocated slice size in g_data_pool */
    ULONG byte_count; /* Current active MDL byte length */
} NdisBufferDesc;

typedef struct {
    BOOL  used;
    ULONG head;
    ULONG tail;
    ULONG buf_count;
    ULONG total_len;
    ULONG status;
    ULONG header_size;
    ULONG oob_flags;
} NdisPacketDesc;

static NdisBufferDesc g_buffers[NDIS_MAX_BUFFERS];
static NdisPacketDesc g_packets[NDIS_MAX_PACKETS];
static BYTE g_data_pool[NDIS_DATA_POOL_SIZE];
static ULONG g_data_pool_used = 0u;

static void packet_recalc(NdisPacketDesc *pkt) {
    ULONG cur = pkt->head;
    ULONG count = 0u;
    ULONG total = 0u;
    ULONG last = NDIS_INVALID_HANDLE;

    while (cur != NDIS_INVALID_HANDLE && cur < NDIS_MAX_BUFFERS && count < NDIS_MAX_BUFFERS) {
        if (!g_buffers[cur].used) {
            break;
        }
        total += g_buffers[cur].byte_count;
        last = cur;
        count++;
        cur = g_buffers[cur].next;
    }

    pkt->buf_count = count;
    pkt->total_len = total;
    pkt->tail = last;
}

WASM_EXPORT void ndis_reset_pools(void) {
    ndis_memset(g_buffers, 0, sizeof(g_buffers));
    ndis_memset(g_packets, 0, sizeof(g_packets));
    g_data_pool_used = 0u;
}

WASM_EXPORT ULONG ndis_free_packet_count(void) {
    ULONG i, free_cnt = 0u;
    for (i = 0; i < NDIS_MAX_PACKETS; i++) {
        if (!g_packets[i].used) {
            free_cnt++;
        }
    }
    return free_cnt;
}

WASM_EXPORT ULONG ndis_free_buffer_count(void) {
    ULONG i, free_cnt = 0u;
    for (i = 0; i < NDIS_MAX_BUFFERS; i++) {
        if (!g_buffers[i].used) {
            free_cnt++;
        }
    }
    return free_cnt;
}

WASM_EXPORT ULONG ndis_alloc_buffer(ULONG byte_len) {
    ULONG i;
    if (byte_len > (NDIS_DATA_POOL_SIZE - g_data_pool_used)) {
        return NDIS_INVALID_HANDLE;
    }
    for (i = 0; i < NDIS_MAX_BUFFERS; i++) {
        if (!g_buffers[i].used) {
            g_buffers[i].used = TRUE;
            g_buffers[i].next = NDIS_INVALID_HANDLE;
            g_buffers[i].data_off = g_data_pool_used;
            g_buffers[i].capacity = byte_len;
            g_buffers[i].byte_count = byte_len;
            if (byte_len > 0u) {
                ndis_memset(g_data_pool + g_data_pool_used, 0, byte_len);
            }
            g_data_pool_used += byte_len;
            return i;
        }
    }
    return NDIS_INVALID_HANDLE;
}

WASM_EXPORT NDIS_STATUS ndis_free_buffer(ULONG buf_handle) {
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    ndis_memset(&g_buffers[buf_handle], 0, sizeof(NdisBufferDesc));
    g_buffers[buf_handle].next = NDIS_INVALID_HANDLE;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_adjust_buffer_length(ULONG buf_handle, ULONG new_len) {
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    if (new_len > g_buffers[buf_handle].capacity) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    g_buffers[buf_handle].byte_count = new_len;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_query_buffer_length(ULONG buf_handle) {
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return 0u;
    }
    return g_buffers[buf_handle].byte_count;
}

WASM_EXPORT ULONG ndis_get_next_buffer(ULONG buf_handle) {
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_INVALID_HANDLE;
    }
    return g_buffers[buf_handle].next;
}

WASM_EXPORT NDIS_STATUS ndis_buffer_write(
    ULONG buf_handle,
    ULONG offset,
    const BYTE *src,
    ULONG len
) {
    NdisBufferDesc *b;
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    b = &g_buffers[buf_handle];
    if (src == NULL && len > 0u) {
        return NDIS_STATUS_INVALID_DATA;
    }
    if (offset > b->byte_count || len > (b->byte_count - offset)) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    if (len > 0u) {
        ndis_memcpy(g_data_pool + b->data_off + offset, src, len);
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_buffer_read(
    ULONG buf_handle,
    ULONG offset,
    BYTE *dst,
    ULONG len
) {
    NdisBufferDesc *b;
    if (buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    b = &g_buffers[buf_handle];
    if (dst == NULL && len > 0u) {
        return NDIS_STATUS_INVALID_DATA;
    }
    if (offset > b->byte_count || len > (b->byte_count - offset)) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    if (len > 0u) {
        ndis_memcpy(dst, g_data_pool + b->data_off + offset, len);
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_alloc_packet(void) {
    ULONG i;
    for (i = 0; i < NDIS_MAX_PACKETS; i++) {
        if (!g_packets[i].used) {
            g_packets[i].used = TRUE;
            g_packets[i].head = NDIS_INVALID_HANDLE;
            g_packets[i].tail = NDIS_INVALID_HANDLE;
            g_packets[i].buf_count = 0u;
            g_packets[i].total_len = 0u;
            g_packets[i].status = NDIS_STATUS_SUCCESS;
            g_packets[i].header_size = ETH_HEADER_SIZE;
            g_packets[i].oob_flags = 0u;
            return i;
        }
    }
    return NDIS_INVALID_HANDLE;
}

WASM_EXPORT NDIS_STATUS ndis_free_packet(ULONG pkt_handle) {
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    ndis_memset(&g_packets[pkt_handle], 0, sizeof(NdisPacketDesc));
    g_packets[pkt_handle].head = NDIS_INVALID_HANDLE;
    g_packets[pkt_handle].tail = NDIS_INVALID_HANDLE;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_reinitialize_packet(ULONG pkt_handle) {
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    g_packets[pkt_handle].head = NDIS_INVALID_HANDLE;
    g_packets[pkt_handle].tail = NDIS_INVALID_HANDLE;
    g_packets[pkt_handle].buf_count = 0u;
    g_packets[pkt_handle].total_len = 0u;
    g_packets[pkt_handle].status = NDIS_STATUS_SUCCESS;
    g_packets[pkt_handle].oob_flags = 0u;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_chain_buffer_at_front(ULONG pkt_handle, ULONG buf_handle) {
    NdisPacketDesc *p;
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used ||
        buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    p = &g_packets[pkt_handle];
    g_buffers[buf_handle].next = p->head;
    p->head = buf_handle;
    if (p->tail == NDIS_INVALID_HANDLE) {
        p->tail = buf_handle;
    }
    p->buf_count++;
    p->total_len += g_buffers[buf_handle].byte_count;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_chain_buffer_at_back(ULONG pkt_handle, ULONG buf_handle) {
    NdisPacketDesc *p;
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used ||
        buf_handle >= NDIS_MAX_BUFFERS || !g_buffers[buf_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    p = &g_packets[pkt_handle];
    g_buffers[buf_handle].next = NDIS_INVALID_HANDLE;
    if (p->tail == NDIS_INVALID_HANDLE) {
        p->head = buf_handle;
        p->tail = buf_handle;
    } else {
        g_buffers[p->tail].next = buf_handle;
        p->tail = buf_handle;
    }
    p->buf_count++;
    p->total_len += g_buffers[buf_handle].byte_count;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_unchain_buffer_at_front(ULONG pkt_handle) {
    NdisPacketDesc *p;
    ULONG buf;
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return NDIS_INVALID_HANDLE;
    }
    p = &g_packets[pkt_handle];
    buf = p->head;
    if (buf == NDIS_INVALID_HANDLE) {
        return NDIS_INVALID_HANDLE;
    }
    p->head = g_buffers[buf].next;
    g_buffers[buf].next = NDIS_INVALID_HANDLE;
    if (p->head == NDIS_INVALID_HANDLE) {
        p->tail = NDIS_INVALID_HANDLE;
    }
    packet_recalc(p);
    return buf;
}

WASM_EXPORT ULONG ndis_unchain_buffer_at_back(ULONG pkt_handle) {
    NdisPacketDesc *p;
    ULONG cur, prev = NDIS_INVALID_HANDLE;
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return NDIS_INVALID_HANDLE;
    }
    p = &g_packets[pkt_handle];
    cur = p->head;
    if (cur == NDIS_INVALID_HANDLE) {
        return NDIS_INVALID_HANDLE;
    }
    while (g_buffers[cur].next != NDIS_INVALID_HANDLE) {
        prev = cur;
        cur = g_buffers[cur].next;
    }
    if (prev == NDIS_INVALID_HANDLE) {
        p->head = NDIS_INVALID_HANDLE;
        p->tail = NDIS_INVALID_HANDLE;
    } else {
        g_buffers[prev].next = NDIS_INVALID_HANDLE;
        p->tail = prev;
    }
    packet_recalc(p);
    return cur;
}

WASM_EXPORT NDIS_STATUS ndis_query_packet(
    ULONG pkt_handle,
    ULONG *buf_count_out,
    ULONG *total_len_out,
    ULONG *first_buf_out
) {
    NdisPacketDesc *p;
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return NDIS_STATUS_FAILURE;
    }
    p = &g_packets[pkt_handle];
    packet_recalc(p);
    if (buf_count_out != NULL) {
        *buf_count_out = p->buf_count;
    }
    if (total_len_out != NULL) {
        *total_len_out = p->total_len;
    }
    if (first_buf_out != NULL) {
        *first_buf_out = p->head;
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_packet_total_length(ULONG pkt_handle) {
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return 0u;
    }
    packet_recalc(&g_packets[pkt_handle]);
    return g_packets[pkt_handle].total_len;
}

WASM_EXPORT ULONG ndis_packet_buffer_count(ULONG pkt_handle) {
    if (pkt_handle >= NDIS_MAX_PACKETS || !g_packets[pkt_handle].used) {
        return 0u;
    }
    packet_recalc(&g_packets[pkt_handle]);
    return g_packets[pkt_handle].buf_count;
}

/*
 * Direct port of NdisCopyFromPacketToPacket (net/ndis/sys/common.c):
 * Copies up to bytes_to_copy bytes across arbitrary fragmented MDL chains,
 * respecting dst_offset and src_offset, returning actual bytes copied.
 */
WASM_EXPORT ULONG ndis_copy_from_packet_to_packet(
    ULONG dst_pkt,
    ULONG dst_offset,
    ULONG bytes_to_copy,
    ULONG src_pkt,
    ULONG src_offset
) {
    ULONG dst_cur, src_cur;
    ULONG dst_rem, src_rem;
    ULONG dst_pos, src_pos;
    ULONG copied = 0u;

    if (bytes_to_copy == 0u ||
        dst_pkt >= NDIS_MAX_PACKETS || !g_packets[dst_pkt].used ||
        src_pkt >= NDIS_MAX_PACKETS || !g_packets[src_pkt].used) {
        return 0u;
    }

    dst_cur = g_packets[dst_pkt].head;
    src_cur = g_packets[src_pkt].head;
    if (dst_cur == NDIS_INVALID_HANDLE || src_cur == NDIS_INVALID_HANDLE) {
        return 0u;
    }

    dst_pos = 0u;
    dst_rem = g_buffers[dst_cur].byte_count;
    while (dst_offset > 0u) {
        if (dst_offset < dst_rem) {
            dst_pos = dst_offset;
            dst_rem -= dst_offset;
            dst_offset = 0u;
        } else {
            dst_offset -= dst_rem;
            dst_cur = g_buffers[dst_cur].next;
            if (dst_cur == NDIS_INVALID_HANDLE) {
                return 0u;
            }
            dst_pos = 0u;
            dst_rem = g_buffers[dst_cur].byte_count;
        }
    }

    src_pos = 0u;
    src_rem = g_buffers[src_cur].byte_count;
    while (src_offset > 0u) {
        if (src_offset < src_rem) {
            src_pos = src_offset;
            src_rem -= src_offset;
            src_offset = 0u;
        } else {
            src_offset -= src_rem;
            src_cur = g_buffers[src_cur].next;
            if (src_cur == NDIS_INVALID_HANDLE) {
                return 0u;
            }
            src_pos = 0u;
            src_rem = g_buffers[src_cur].byte_count;
        }
    }

    while (copied < bytes_to_copy) {
        ULONG chunk;
        ULONG left = bytes_to_copy - copied;

        if (dst_rem == 0u) {
            dst_cur = g_buffers[dst_cur].next;
            if (dst_cur == NDIS_INVALID_HANDLE) {
                break;
            }
            dst_pos = 0u;
            dst_rem = g_buffers[dst_cur].byte_count;
            continue;
        }
        if (src_rem == 0u) {
            src_cur = g_buffers[src_cur].next;
            if (src_cur == NDIS_INVALID_HANDLE) {
                break;
            }
            src_pos = 0u;
            src_rem = g_buffers[src_cur].byte_count;
            continue;
        }

        chunk = (dst_rem < src_rem) ? dst_rem : src_rem;
        if (left < chunk) {
            chunk = left;
        }

        ndis_memcpy(
            g_data_pool + g_buffers[dst_cur].data_off + dst_pos,
            g_data_pool + g_buffers[src_cur].data_off + src_pos,
            chunk
        );

        dst_pos += chunk;
        dst_rem -= chunk;
        src_pos += chunk;
        src_rem -= chunk;
        copied += chunk;
    }

    return copied;
}

WASM_EXPORT ULONG ndis_copy_from_packet_to_mem(
    ULONG src_pkt,
    ULONG src_offset,
    BYTE *dst_mem,
    ULONG bytes_to_copy
) {
    ULONG src_cur, src_pos, src_rem;
    ULONG copied = 0u;

    if (dst_mem == NULL || bytes_to_copy == 0u ||
        src_pkt >= NDIS_MAX_PACKETS || !g_packets[src_pkt].used) {
        return 0u;
    }

    src_cur = g_packets[src_pkt].head;
    if (src_cur == NDIS_INVALID_HANDLE) {
        return 0u;
    }

    src_pos = 0u;
    src_rem = g_buffers[src_cur].byte_count;
    while (src_offset > 0u) {
        if (src_offset < src_rem) {
            src_pos = src_offset;
            src_rem -= src_offset;
            src_offset = 0u;
        } else {
            src_offset -= src_rem;
            src_cur = g_buffers[src_cur].next;
            if (src_cur == NDIS_INVALID_HANDLE) {
                return 0u;
            }
            src_pos = 0u;
            src_rem = g_buffers[src_cur].byte_count;
        }
    }

    while (copied < bytes_to_copy && src_cur != NDIS_INVALID_HANDLE) {
        ULONG chunk;
        ULONG left = bytes_to_copy - copied;
        if (src_rem == 0u) {
            src_cur = g_buffers[src_cur].next;
            if (src_cur == NDIS_INVALID_HANDLE) {
                break;
            }
            src_pos = 0u;
            src_rem = g_buffers[src_cur].byte_count;
            continue;
        }
        chunk = (left < src_rem) ? left : src_rem;
        ndis_memcpy(
            dst_mem + copied,
            g_data_pool + g_buffers[src_cur].data_off + src_pos,
            chunk
        );
        src_pos += chunk;
        src_rem -= chunk;
        copied += chunk;
    }

    return copied;
}

WASM_EXPORT ULONG ndis_copy_from_mem_to_packet(
    ULONG dst_pkt,
    ULONG dst_offset,
    const BYTE *src_mem,
    ULONG bytes_to_copy
) {
    ULONG dst_cur, dst_pos, dst_rem;
    ULONG copied = 0u;

    if (src_mem == NULL || bytes_to_copy == 0u ||
        dst_pkt >= NDIS_MAX_PACKETS || !g_packets[dst_pkt].used) {
        return 0u;
    }

    dst_cur = g_packets[dst_pkt].head;
    if (dst_cur == NDIS_INVALID_HANDLE) {
        return 0u;
    }

    dst_pos = 0u;
    dst_rem = g_buffers[dst_cur].byte_count;
    while (dst_offset > 0u) {
        if (dst_offset < dst_rem) {
            dst_pos = dst_offset;
            dst_rem -= dst_offset;
            dst_offset = 0u;
        } else {
            dst_offset -= dst_rem;
            dst_cur = g_buffers[dst_cur].next;
            if (dst_cur == NDIS_INVALID_HANDLE) {
                return 0u;
            }
            dst_pos = 0u;
            dst_rem = g_buffers[dst_cur].byte_count;
        }
    }

    while (copied < bytes_to_copy && dst_cur != NDIS_INVALID_HANDLE) {
        ULONG chunk;
        ULONG left = bytes_to_copy - copied;
        if (dst_rem == 0u) {
            dst_cur = g_buffers[dst_cur].next;
            if (dst_cur == NDIS_INVALID_HANDLE) {
                break;
            }
            dst_pos = 0u;
            dst_rem = g_buffers[dst_cur].byte_count;
            continue;
        }
        chunk = (left < dst_rem) ? left : dst_rem;
        ndis_memcpy(
            g_data_pool + g_buffers[dst_cur].data_off + dst_pos,
            src_mem + copied,
            chunk
        );
        dst_pos += chunk;
        dst_rem -= chunk;
        copied += chunk;
    }

    return copied;
}

/* ============================================================================
 * 6. OID registry table & query/set validation
 *    Origins: net/ndis/sys/mac.c (ndisValidOid, ndisSplitStatisticsOids),
 *             public/sdk/inc/ntddndis.h
 * ============================================================================ */

#define OID_FLAG_QUERY      0x01u
#define OID_FLAG_SET        0x02u
#define OID_FLAG_STATS      0x04u
#define OID_FLAG_MANDATORY  0x08u

typedef struct {
    NDIS_OID oid;
    BYTE     flags;
    BYTE     align_bytes; /* 0 = byte aligned, 6 = MAC address multiple */
    USHORT   min_len;
} OidEntry;

static const OidEntry g_oid_table[] = {
    /* General operational (mandatory + optional) */
    { OID_GEN_SUPPORTED_LIST,           OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_HARDWARE_STATUS,          OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MEDIA_SUPPORTED,          OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MEDIA_IN_USE,             OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MAXIMUM_LOOKAHEAD,        OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MAXIMUM_FRAME_SIZE,       OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_LINK_SPEED,               OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_TRANSMIT_BUFFER_SPACE,    OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_RECEIVE_BUFFER_SPACE,     OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_TRANSMIT_BLOCK_SIZE,      OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_RECEIVE_BLOCK_SIZE,       OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_VENDOR_ID,                OID_FLAG_QUERY | OID_FLAG_MANDATORY, 0u, 3u },
    { OID_GEN_VENDOR_DESCRIPTION,       OID_FLAG_QUERY | OID_FLAG_MANDATORY, 0u, 1u },
    { OID_GEN_CURRENT_PACKET_FILTER,    OID_FLAG_QUERY | OID_FLAG_SET | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_CURRENT_LOOKAHEAD,        OID_FLAG_QUERY | OID_FLAG_SET | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_DRIVER_VERSION,           OID_FLAG_QUERY | OID_FLAG_MANDATORY, 0u, 2u },
    { OID_GEN_MAXIMUM_TOTAL_SIZE,       OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_PROTOCOL_OPTIONS,         OID_FLAG_SET,                        4u, 4u },
    { OID_GEN_MAC_OPTIONS,              OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MEDIA_CONNECT_STATUS,     OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_MAXIMUM_SEND_PACKETS,     OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_VENDOR_DRIVER_VERSION,    OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_SUPPORTED_GUIDS,          OID_FLAG_QUERY,                      0u, 1u },
    { OID_GEN_NETWORK_LAYER_ADDRESSES,  OID_FLAG_SET,                        0u, 4u },
    { OID_GEN_TRANSPORT_HEADER_OFFSET,  OID_FLAG_SET,                        4u, 4u },
    { OID_GEN_MACHINE_NAME,             OID_FLAG_QUERY | OID_FLAG_SET,       0u, 2u },
    { OID_GEN_RNDIS_CONFIG_PARAMETER,   OID_FLAG_SET,                        0u, 8u },
    { OID_GEN_VLAN_ID,                  OID_FLAG_QUERY | OID_FLAG_SET,       4u, 4u },
    { OID_GEN_MEDIA_CAPABILITIES,       OID_FLAG_QUERY,                      4u, 4u },
    { OID_GEN_PHYSICAL_MEDIUM,          OID_FLAG_QUERY,                      4u, 4u },

    /* General statistics */
    { OID_GEN_XMIT_OK,                  OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_RCV_OK,                   OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_XMIT_ERROR,               OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_RCV_ERROR,                OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_RCV_NO_BUFFER,            OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_GEN_DIRECTED_BYTES_XMIT,      OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_DIRECTED_FRAMES_XMIT,     OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_MULTICAST_BYTES_XMIT,     OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_MULTICAST_FRAMES_XMIT,    OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_BROADCAST_BYTES_XMIT,     OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_BROADCAST_FRAMES_XMIT,    OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_DIRECTED_BYTES_RCV,       OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_DIRECTED_FRAMES_RCV,      OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_MULTICAST_BYTES_RCV,      OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_MULTICAST_FRAMES_RCV,     OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_BROADCAST_BYTES_RCV,      OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_BROADCAST_FRAMES_RCV,     OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_RCV_CRC_ERROR,            OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_TRANSMIT_QUEUE_LENGTH,    OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_GET_TIME_CAPS,            OID_FLAG_QUERY | OID_FLAG_STATS, 0u, 8u },
    { OID_GEN_GET_NETCARD_TIME,         OID_FLAG_QUERY | OID_FLAG_STATS, 0u, 8u },
    { OID_GEN_NETCARD_LOAD,             OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_DEVICE_PROFILE,           OID_FLAG_QUERY | OID_FLAG_STATS, 0u, 4u },
    { OID_GEN_INIT_TIME_MS,             OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_RESET_COUNTS,             OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_MEDIA_SENSE_COUNTS,       OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_FRIENDLY_NAME,            OID_FLAG_QUERY | OID_FLAG_STATS, 0u, 2u },
    { OID_GEN_MINIPORT_INFO,            OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_GEN_RESET_VERIFY_PARAMETERS,  OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },

    /* 802.3 Ethernet operational and statistics */
    { OID_802_3_PERMANENT_ADDRESS,      OID_FLAG_QUERY | OID_FLAG_MANDATORY, 6u, 6u },
    { OID_802_3_CURRENT_ADDRESS,        OID_FLAG_QUERY | OID_FLAG_MANDATORY, 6u, 6u },
    { OID_802_3_MULTICAST_LIST,         OID_FLAG_QUERY | OID_FLAG_SET | OID_FLAG_MANDATORY, 6u, 0u },
    { OID_802_3_MAXIMUM_LIST_SIZE,      OID_FLAG_QUERY | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_802_3_MAC_OPTIONS,            OID_FLAG_QUERY,                      4u, 4u },
    { OID_802_3_RCV_ERROR_ALIGNMENT,    OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_802_3_XMIT_ONE_COLLISION,     OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_802_3_XMIT_MORE_COLLISIONS,   OID_FLAG_QUERY | OID_FLAG_STATS | OID_FLAG_MANDATORY, 4u, 4u },
    { OID_802_3_XMIT_DEFERRED,          OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_XMIT_MAX_COLLISIONS,    OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_RCV_OVERRUN,            OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_XMIT_UNDERRUN,          OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_XMIT_HEARTBEAT_FAILURE, OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_XMIT_TIMES_CRS_LOST,    OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u },
    { OID_802_3_XMIT_LATE_COLLISIONS,   OID_FLAG_QUERY | OID_FLAG_STATS, 4u, 4u }
};

#define OID_TABLE_COUNT ((ULONG)(sizeof(g_oid_table) / sizeof(g_oid_table[0])))

static const OidEntry *find_oid_entry(NDIS_OID oid) {
    ULONG i;
    for (i = 0; i < OID_TABLE_COUNT; i++) {
        if (g_oid_table[i].oid == oid) {
            return &g_oid_table[i];
        }
    }
    return NULL;
}

WASM_EXPORT ULONG ndis_oid_count(void) {
    return OID_TABLE_COUNT;
}

WASM_EXPORT NDIS_OID ndis_oid_get_at(ULONG index) {
    if (index >= OID_TABLE_COUNT) {
        return 0u;
    }
    return g_oid_table[index].oid;
}

/*
 * Direct port of ndisValidOid (net/ndis/sys/mac.c):
 * Vendor-specific OIDs (top byte non-zero) are always allowed.
 */
WASM_EXPORT BOOL ndis_oid_is_valid(NDIS_OID oid) {
    if ((oid & 0xFF000000u) != 0u) {
        return TRUE;
    }
    return (find_oid_entry(oid) != NULL) ? TRUE : FALSE;
}

/*
 * Direct port of statistics classification in ndisSplitStatisticsOids
 * (net/ndis/sys/mac.c).
 */
WASM_EXPORT BOOL ndis_oid_is_statistics(NDIS_OID oid) {
    return (((oid & 0x00FF0000u) == 0x00020000u) &&
            ((oid & 0xFF000000u) != 0xFF000000u)) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ndis_oid_is_mandatory(NDIS_OID oid) {
    const OidEntry *e = find_oid_entry(oid);
    if (e == NULL) {
        return FALSE;
    }
    return (e->flags & OID_FLAG_MANDATORY) ? TRUE : FALSE;
}

WASM_EXPORT BOOL ndis_oid_is_vendor(NDIS_OID oid) {
    return ((oid & 0xFF000000u) == 0xFF000000u) ? TRUE : FALSE;
}

WASM_EXPORT NDIS_STATUS ndis_oid_validate_query(
    NDIS_OID oid,
    ULONG buf_len,
    ULONG *min_len_out
) {
    const OidEntry *e;
    if (min_len_out != NULL) {
        *min_len_out = 0u;
    }
    if ((oid & 0xFF000000u) == 0xFF000000u) {
        return NDIS_STATUS_SUCCESS;
    }
    e = find_oid_entry(oid);
    if (e == NULL) {
        return NDIS_STATUS_INVALID_OID;
    }
    if (min_len_out != NULL) {
        *min_len_out = (ULONG)e->min_len;
    }
    if (!(e->flags & OID_FLAG_QUERY)) {
        return NDIS_STATUS_NOT_SUPPORTED;
    }
    if (buf_len < (ULONG)e->min_len) {
        return NDIS_STATUS_BUFFER_TOO_SHORT;
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT NDIS_STATUS ndis_oid_validate_set(
    NDIS_OID oid,
    ULONG buf_len,
    ULONG *min_len_out
) {
    const OidEntry *e;
    if (min_len_out != NULL) {
        *min_len_out = 0u;
    }
    if ((oid & 0xFF000000u) == 0xFF000000u) {
        return NDIS_STATUS_SUCCESS;
    }
    e = find_oid_entry(oid);
    if (e == NULL) {
        return NDIS_STATUS_INVALID_OID;
    }
    if (min_len_out != NULL) {
        *min_len_out = (ULONG)e->min_len;
    }
    if (!(e->flags & OID_FLAG_SET)) {
        return NDIS_STATUS_NOT_SUPPORTED;
    }
    if (buf_len < (ULONG)e->min_len) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    if (e->align_bytes != 0u && (buf_len % (ULONG)e->align_bytes) != 0u) {
        return NDIS_STATUS_INVALID_LENGTH;
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT ULONG ndis_oid_split_statistics(
    const NDIS_OID *in_oids,
    ULONG count,
    NDIS_OID *out_stats,
    ULONG max_stats
) {
    ULONG i, n = 0u;
    if (in_oids == NULL) {
        return 0u;
    }
    for (i = 0; i < count; i++) {
        if (ndis_oid_is_statistics(in_oids[i])) {
            if (out_stats != NULL && n < max_stats) {
                out_stats[n] = in_oids[i];
            }
            n++;
        }
    }
    return n;
}
