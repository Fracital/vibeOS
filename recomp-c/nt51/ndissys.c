/*
 * ndissys.c - Windows XP SP1 NDIS 5.1 kernel wrapper helpers (ndis.sys)
 * Standalone freestanding C->WASM port.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/ndis/sys/afilter.c      - ArcFilterDprIndicateReceive, ArcFilterAdjust,
 *                                 ARC_MAX_FRAME_SIZE (504), ProtId 0xE8, 0xFF
 *                                 exception packet handling, split-flag state
 *   net/ndis/sys/efilter.c      - EthCreateFilter, EthChangeFilterAddresses,
 *                                 ETH_IS_MULTICAST / ETH_IS_BROADCAST matching
 *   net/ndis/sys/filter.h       - EthShouldAddressLoopBackMacro
 *   net/ndis/sys/common.c       - Package refcounting, memory flag checks
 *   net/ndis/sys/config.c       - NdisInitializeWrapper/NdisTerminateWrapper
 *                                 miniport driver flags
 *   net/ndis/sys/data.h         - ndisFlags, ndisCancelId, ndisInstanceNumber,
 *                                 ndisMediaTypeCl, ndisHexLookUp
 *   net/ndis/sys/data.c         - Global default values
 *   net/ndis/sys/mini.h         - fMINIPORT_* GeneralFlags, PnPFlags, XState
 *   net/ndis/sys/wrapper.h      - NDIS_GFLAG_* global warning/debug flags
 *   public/sdk/inc/ntddndis.h   - NDIS_PACKET_TYPE_*, OID_GEN_*, OID_802_3_*,
 *                                 OID_ARCNET_*, NDIS_MEDIUM
 *   public/ddk/inc/ndis.h       - NDIS_STATUS_* values
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8).
 *   - Large tables and work buffers are static (64 KiB wasm stack).
 *   - No struct copy/zero idioms that emit memcpy/memset; use byte loops.
 *   - No 64-bit arithmetic that emits __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NDIS_STATUS codes (public/ddk/inc/ndis.h)                          */
/* ------------------------------------------------------------------ */
#define NDIS_STATUS_SUCCESS             0x00000000u
#define NDIS_STATUS_PENDING             0x00000103u
#define NDIS_STATUS_FAILURE             0xC0000001u
#define NDIS_STATUS_NOT_SUPPORTED       0xC00000BBu
#define NDIS_STATUS_RESOURCES           0xC000009Au
#define NDIS_STATUS_MULTICAST_FULL      0xC0010009u
#define NDIS_STATUS_ADAPTER_NOT_READY   0xC0010011u
#define NDIS_STATUS_INVALID_LENGTH      0xC0010014u
#define NDIS_STATUS_BUFFER_TOO_SHORT    0xC0010016u
#define NDIS_STATUS_INVALID_ADDRESS     0xC0010022u

/* ------------------------------------------------------------------ */
/* NDIS_PACKET_TYPE_* filter bits (ntddndis.h:1621-1632)              */
/* ------------------------------------------------------------------ */
#define NDIS_PACKET_TYPE_DIRECTED       0x00000001u
#define NDIS_PACKET_TYPE_MULTICAST      0x00000002u
#define NDIS_PACKET_TYPE_ALL_MULTICAST  0x00000004u
#define NDIS_PACKET_TYPE_BROADCAST      0x00000008u
#define NDIS_PACKET_TYPE_SOURCE_ROUTING 0x00000010u
#define NDIS_PACKET_TYPE_PROMISCUOUS    0x00000020u
#define NDIS_PACKET_TYPE_SMT            0x00000040u
#define NDIS_PACKET_TYPE_ALL_LOCAL      0x00000080u
#define NDIS_PACKET_TYPE_GROUP          0x00001000u
#define NDIS_PACKET_TYPE_ALL_FUNCTIONAL 0x00002000u
#define NDIS_PACKET_TYPE_FUNCTIONAL     0x00004000u
#define NDIS_PACKET_TYPE_MAC_FRAME      0x00008000u

#define NDIS_PACKET_TYPE_VALID_MASK     0x0000F0FFu

/* ------------------------------------------------------------------ */
/* NDIS_MEDIUM enum (ntddndis.h:1233-1250)                            */
/* ------------------------------------------------------------------ */
#define NdisMedium802_3                 0u
#define NdisMedium802_5                 1u
#define NdisMediumFddi                  2u
#define NdisMediumWan                   3u
#define NdisMediumLocalTalk             4u
#define NdisMediumDix                   5u
#define NdisMediumArcnetRaw             6u
#define NdisMediumArcnet878_2           7u
#define NdisMediumAtm                   8u
#define NdisMediumWirelessWan           9u
#define NdisMediumIrda                  10u
#define NdisMediumBpc                   11u
#define NdisMediumCoWan                 12u
#define NdisMedium1394                  13u
#define NdisMediumMax                   14u

/* ------------------------------------------------------------------ */
/* NDIS_GFLAG_* global wrapper flags (wrapper.h:109-123)              */
/* ------------------------------------------------------------------ */
#define NDIS_GFLAG_INIT_TIME                    0x00000001u
#define NDIS_GFLAG_RESERVED                     0x00000002u
#define NDIS_GFLAG_INJECT_ALLOCATION_FAILURE    0x00000004u
#define NDIS_GFLAG_SPECIAL_POOL_ALLOCATION      0x00000008u
#define NDIS_GFLAG_WARNING_LEVEL_MASK           0x00000030u
#define NDIS_GFLAG_DONT_VERIFY                  0x00000100u
#define NDIS_GFLAG_BREAK_ON_WARNING             0x00000200u
#define NDIS_GFLAG_TRACK_MEM_ALLOCATION         0x00000400u
#define NDIS_GFLAG_ABORT_TRACK_MEM_ALLOCATION   0x00000800u

/* ------------------------------------------------------------------ */
/* NDIS_MINIPORT_BLOCK GeneralFlags (mini.h:174-205)                  */
/* ------------------------------------------------------------------ */
#define fMINIPORT_NORMAL_INTERRUPTS             0x00000001u
#define fMINIPORT_IN_INITIALIZE                 0x00000002u
#define fMINIPORT_ARCNET_BROADCAST_SET          0x00000004u
#define fMINIPORT_BUS_MASTER                    0x00000008u
#define fMINIPORT_64BITS_DMA                    0x00000010u
#define fMINIPORT_DEREGISTERED_INTERRUPT        0x00000020u
#define fMINIPORT_SG_LIST                       0x00000040u
#define fMINIPORT_REQUEST_TIMEOUT               0x00000100u
#define fMINIPORT_PROCESSING_REQUEST            0x00000400u
#define fMINIPORT_INTERMEDIATE_DRIVER           0x00008000u
#define fMINIPORT_IS_NDIS_5                     0x00010000u
#define fMINIPORT_IS_CO                         0x00020000u
#define fMINIPORT_DESERIALIZE                   0x00040000u
#define fMINIPORT_CALLING_RESET                 0x00080000u
#define fMINIPORT_RESET_REQUESTED               0x00100000u
#define fMINIPORT_RESET_IN_PROGRESS             0x00200000u
#define fMINIPORT_RESOURCES_AVAILABLE           0x00400000u
#define fMINIPORT_SEND_LOOPBACK_DIRECTED        0x00800000u
#define fMINIPORT_RESTORING_FILTERS             0x01000000u
#define fMINIPORT_REQUIRES_MEDIA_POLLING        0x02000000u
#define fMINIPORT_SUPPORTS_MEDIA_SENSE          0x04000000u
#define fMINIPORT_DOES_NOT_DO_LOOPBACK          0x08000000u
#define fMINIPORT_SECONDARY                     0x10000000u
#define fMINIPORT_MEDIA_CONNECTED               0x20000000u
#define fMINIPORT_NETBOOT_CARD                  0x40000000u
#define fMINIPORT_PM_HALTING                    0x80000000u

/* ------------------------------------------------------------------ */
/* NDIS_MINIPORT_BLOCK PnPFlags (mini.h:224-253)                      */
/* ------------------------------------------------------------------ */
#define fMINIPORT_PM_SUPPORTED                  0x00000001u
#define fMINIPORT_NO_SHUTDOWN                   0x00000004u
#define fMINIPORT_MEDIA_DISCONNECT_WAIT         0x00000008u
#define fMINIPORT_REMOVE_IN_PROGRESS            0x00000010u
#define fMINIPORT_DEVICE_POWER_ENABLE           0x00000020u
#define fMINIPORT_DEVICE_POWER_WAKE_ENABLE      0x00000040u
#define fMINIPORT_DEVICE_FAILED                 0x00000100u
#define fMINIPORT_SYSTEM_SLEEPING               0x00000800u
#define fMINIPORT_PM_HALTED                     0x00004000u
#define fMINIPORT_RECEIVED_START                0x00010000u
#define fMINIPORT_REJECT_REQUESTS               0x00020000u
#define fMINIPORT_HALTING                       0x00080000u
#define fMINIPORT_SHUT_DOWN                     0x00800000u
#define fMINIPORT_SHUTTING_DOWN                 0x01000000u

/* XState bits (mini.h:270-272) */
#define fMINIPORT_STATE_RESETTING               0x01u
#define fMINIPORT_STATE_MEDIA_DISCONNECTED      0x02u
#define fMINIPORT_STATE_PM_STOPPED              0x04u

/* ------------------------------------------------------------------ */
/* OID constants (ntddndis.h:115-550, 1027)                           */
/* ------------------------------------------------------------------ */
#define OID_GEN_SUPPORTED_LIST                  0x00010101u
#define OID_GEN_HARDWARE_STATUS                 0x00010102u
#define OID_GEN_MEDIA_SUPPORTED                 0x00010103u
#define OID_GEN_MEDIA_IN_USE                    0x00010104u
#define OID_GEN_MAXIMUM_LOOKAHEAD               0x00010105u
#define OID_GEN_MAXIMUM_FRAME_SIZE              0x00010106u
#define OID_GEN_LINK_SPEED                      0x00010107u
#define OID_GEN_TRANSMIT_BUFFER_SPACE           0x00010108u
#define OID_GEN_RECEIVE_BUFFER_SPACE            0x00010109u
#define OID_GEN_TRANSMIT_BLOCK_SIZE             0x0001010Au
#define OID_GEN_RECEIVE_BLOCK_SIZE              0x0001010Bu
#define OID_GEN_VENDOR_ID                       0x0001010Cu
#define OID_GEN_VENDOR_DESCRIPTION              0x0001010Du
#define OID_GEN_CURRENT_PACKET_FILTER           0x0001010Eu
#define OID_GEN_CURRENT_LOOKAHEAD               0x0001010Fu
#define OID_GEN_DRIVER_VERSION                  0x00010110u
#define OID_GEN_MAXIMUM_TOTAL_SIZE              0x00010111u
#define OID_GEN_PROTOCOL_OPTIONS                0x00010112u
#define OID_GEN_MAC_OPTIONS                     0x00010113u
#define OID_GEN_MEDIA_CONNECT_STATUS            0x00010114u
#define OID_GEN_MAXIMUM_SEND_PACKETS            0x00010115u
#define OID_GEN_VENDOR_DRIVER_VERSION           0x00010116u
#define OID_GEN_SUPPORTED_GUIDS                 0x00010117u
#define OID_GEN_NETWORK_LAYER_ADDRESSES         0x00010118u
#define OID_GEN_TRANSPORT_HEADER_OFFSET         0x00010119u
#define OID_GEN_MEDIA_CAPABILITIES              0x00010201u
#define OID_GEN_PHYSICAL_MEDIUM                 0x00010202u
#define OID_GEN_MACHINE_NAME                    0x0001021Au
#define OID_GEN_RNDIS_CONFIG_PARAMETER          0x0001021Bu
#define OID_GEN_VLAN_ID                         0x0001021Cu

#define OID_GEN_XMIT_OK                         0x00020101u
#define OID_GEN_RCV_OK                          0x00020102u
#define OID_GEN_XMIT_ERROR                      0x00020103u
#define OID_GEN_RCV_ERROR                       0x00020104u
#define OID_GEN_RCV_NO_BUFFER                   0x00020105u
#define OID_GEN_DIRECTED_BYTES_XMIT             0x00020201u
#define OID_GEN_DIRECTED_FRAMES_XMIT            0x00020202u
#define OID_GEN_MULTICAST_BYTES_XMIT            0x00020203u
#define OID_GEN_MULTICAST_FRAMES_XMIT           0x00020204u
#define OID_GEN_BROADCAST_BYTES_XMIT            0x00020205u
#define OID_GEN_BROADCAST_FRAMES_XMIT           0x00020206u
#define OID_GEN_DIRECTED_BYTES_RCV              0x00020207u
#define OID_GEN_DIRECTED_FRAMES_RCV             0x00020208u
#define OID_GEN_MULTICAST_BYTES_RCV             0x00020209u
#define OID_GEN_MULTICAST_FRAMES_RCV            0x0002020Au
#define OID_GEN_BROADCAST_BYTES_RCV             0x0002020Bu
#define OID_GEN_BROADCAST_FRAMES_RCV            0x0002020Cu
#define OID_GEN_RCV_CRC_ERROR                   0x0002020Du
#define OID_GEN_TRANSMIT_QUEUE_LENGTH           0x0002020Eu

#define OID_802_3_PERMANENT_ADDRESS             0x01010101u
#define OID_802_3_CURRENT_ADDRESS               0x01010102u
#define OID_802_3_MULTICAST_LIST                0x01010103u
#define OID_802_3_MAXIMUM_LIST_SIZE             0x01010104u
#define OID_ARCNET_PERMANENT_ADDRESS            0x06010101u
#define OID_ARCNET_CURRENT_ADDRESS              0x06010102u

/* ------------------------------------------------------------------ */
/* Filter / ARCnet / table limits                                     */
/* ------------------------------------------------------------------ */
#define ETH_LENGTH_OF_ADDRESS                   6u
#define NDIS_MAX_OPEN_BINDINGS                  16u
#define NDIS_MAX_MCAST_ADDRESSES                32u
#define ARC_MAX_FRAME_SIZE                      504u
#define ARC_ENCAP_PROTID                        0xE8u
#define ARC_EXCEPTION_MARKER                    0xFFu
#define ARC_MAX_OUTSTANDING                     8u
#define NDIS_WORK_BUF_SIZE                      256u

/* RX error classes for ndissys_stats_record_rx */
#define NDIS_RX_OK                              0u
#define NDIS_RX_ERROR                           1u
#define NDIS_RX_NO_BUFFER                       2u
#define NDIS_RX_CRC_ERROR                       3u

/* Packet address class for stats */
#define NDIS_PKT_DIRECTED                       0u
#define NDIS_PKT_MULTICAST                      1u
#define NDIS_PKT_BROADCAST                      2u

/* ARCnet reassembly result codes */
#define ARC_REASM_DROP                          0u
#define ARC_REASM_INCOMPLETE                    1u
#define ARC_REASM_COMPLETE                      2u
#define ARC_REASM_ENCAP_ETH                     3u
#define ARC_REASM_DUPLICATE                     4u
#define ARC_REASM_RESTARTED                     5u

/* ------------------------------------------------------------------ */
/* Static subsystem state                                             */
/* ------------------------------------------------------------------ */
static uint8_t  g_work_buf[NDIS_WORK_BUF_SIZE];
static uint8_t  g_adapter_mac[ETH_LENGTH_OF_ADDRESS];
static uint8_t  g_mcast_list[NDIS_MAX_MCAST_ADDRESSES][ETH_LENGTH_OF_ADDRESS];
static uint8_t  g_mcast_valid[NDIS_MAX_MCAST_ADDRESSES];
static uint32_t g_mcast_count = 0u;

static uint32_t g_eth_open_filters[NDIS_MAX_OPEN_BINDINGS];
static uint8_t  g_eth_open_active[NDIS_MAX_OPEN_BINDINGS];
static uint32_t g_eth_combined_filter = 0u;
static uint32_t g_eth_old_combined_filter = 0u;

static uint32_t g_arc_open_filters[NDIS_MAX_OPEN_BINDINGS];
static uint8_t  g_arc_open_active[NDIS_MAX_OPEN_BINDINGS];
static uint32_t g_arc_combined_filter = 0u;

typedef struct {
    uint8_t  in_use;
    uint8_t  src_id;
    uint8_t  dst_id;
    uint8_t  prot_id;
    uint16_t frame_seq;
    uint8_t  split_flag;
    uint8_t  last_split_flag;
    uint32_t frames_received;
    uint32_t total_length;
} arc_reasm_slot_t;

static arc_reasm_slot_t g_arc_slots[ARC_MAX_OUTSTANDING];

/* Global ndis.sys data (data.h / data.c) */
static uint32_t g_ndis_flags = 0u;
static uint32_t g_ndis_cancel_id = 0u;
static uint32_t g_ndis_instance_number = 0u;

/* Miniport state (mini.h) */
static uint32_t g_mp_medium = NdisMedium802_3;
static uint32_t g_mp_general_flags = 0u;
static uint32_t g_mp_pnp_flags = 0u;
static uint32_t g_mp_tx_queue_len = 0u;

/* Statistics counters (32-bit saturating, no 64-bit multiplies) */
static uint32_t g_stat_xmit_ok = 0u;
static uint32_t g_stat_rcv_ok = 0u;
static uint32_t g_stat_xmit_err = 0u;
static uint32_t g_stat_rcv_err = 0u;
static uint32_t g_stat_rcv_no_buf = 0u;
static uint32_t g_stat_rcv_crc_err = 0u;
static uint32_t g_stat_dir_tx_bytes = 0u;
static uint32_t g_stat_dir_tx_frames = 0u;
static uint32_t g_stat_mc_tx_bytes = 0u;
static uint32_t g_stat_mc_tx_frames = 0u;
static uint32_t g_stat_bc_tx_bytes = 0u;
static uint32_t g_stat_bc_tx_frames = 0u;
static uint32_t g_stat_dir_rx_bytes = 0u;
static uint32_t g_stat_dir_rx_frames = 0u;
static uint32_t g_stat_mc_rx_bytes = 0u;
static uint32_t g_stat_mc_rx_frames = 0u;
static uint32_t g_stat_bc_rx_bytes = 0u;
static uint32_t g_stat_bc_rx_frames = 0u;

static const uint8_t g_hex_lookup[16] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
};

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers                                          */
/* ------------------------------------------------------------------ */
static void ndis_byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void ndis_byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t eth_mac_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t eth_is_multicast(const uint8_t *addr) {
    return (addr[0] & 0x01u) ? 1u : 0u;
}

static uint32_t eth_is_broadcast(const uint8_t *addr) {
    uint32_t i;
    for (i = 0u; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (addr[i] != 0xFFu) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t sat_add(uint32_t a, uint32_t b) {
    uint32_t s = a + b;
    return (s < a) ? 0xFFFFFFFFu : s;
}

/* ------------------------------------------------------------------ */
/* Work buffer & full reset                                           */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT uint32_t ndissys_work_buf_size(void) {
    return NDIS_WORK_BUF_SIZE;
}

WASM_EXPORT void ndissys_stats_reset(void) {
    g_stat_xmit_ok = 0u;
    g_stat_rcv_ok = 0u;
    g_stat_xmit_err = 0u;
    g_stat_rcv_err = 0u;
    g_stat_rcv_no_buf = 0u;
    g_stat_rcv_crc_err = 0u;
    g_stat_dir_tx_bytes = 0u;
    g_stat_dir_tx_frames = 0u;
    g_stat_mc_tx_bytes = 0u;
    g_stat_mc_tx_frames = 0u;
    g_stat_bc_tx_bytes = 0u;
    g_stat_bc_tx_frames = 0u;
    g_stat_dir_rx_bytes = 0u;
    g_stat_dir_rx_frames = 0u;
    g_stat_mc_rx_bytes = 0u;
    g_stat_mc_rx_frames = 0u;
    g_stat_bc_rx_bytes = 0u;
    g_stat_bc_rx_frames = 0u;
}

WASM_EXPORT void ndissys_reset(void) {
    uint32_t i;
    ndis_byte_zero(g_work_buf, NDIS_WORK_BUF_SIZE);
    ndis_byte_zero(g_adapter_mac, ETH_LENGTH_OF_ADDRESS);
    for (i = 0u; i < NDIS_MAX_MCAST_ADDRESSES; i++) {
        ndis_byte_zero(g_mcast_list[i], ETH_LENGTH_OF_ADDRESS);
        g_mcast_valid[i] = 0u;
    }
    g_mcast_count = 0u;

    for (i = 0u; i < NDIS_MAX_OPEN_BINDINGS; i++) {
        g_eth_open_filters[i] = 0u;
        g_eth_open_active[i] = 0u;
        g_arc_open_filters[i] = 0u;
        g_arc_open_active[i] = 0u;
    }
    g_eth_combined_filter = 0u;
    g_eth_old_combined_filter = 0u;
    g_arc_combined_filter = 0u;

    for (i = 0u; i < ARC_MAX_OUTSTANDING; i++) {
        g_arc_slots[i].in_use = 0u;
        g_arc_slots[i].src_id = 0u;
        g_arc_slots[i].dst_id = 0u;
        g_arc_slots[i].prot_id = 0u;
        g_arc_slots[i].frame_seq = 0u;
        g_arc_slots[i].split_flag = 0u;
        g_arc_slots[i].last_split_flag = 0u;
        g_arc_slots[i].frames_received = 0u;
        g_arc_slots[i].total_length = 0u;
    }

    g_ndis_flags = 0u;
    g_ndis_cancel_id = 0u;
    g_ndis_instance_number = 0u;
    g_mp_medium = NdisMedium802_3;
    g_mp_general_flags = 0u;
    g_mp_pnp_flags = 0u;
    g_mp_tx_queue_len = 0u;
    ndissys_stats_reset();
}

/* ------------------------------------------------------------------ */
/* Ethernet / 802.3 Address Filter (efilter.c, filter.h)              */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_eth_set_adapter_mac(uint32_t mac_ptr) {
    const uint8_t *mac = (const uint8_t *)(uintptr_t)mac_ptr;
    if (mac_ptr == 0u) {
        return NDIS_STATUS_INVALID_ADDRESS;
    }
    if (eth_is_multicast(mac)) {
        return NDIS_STATUS_INVALID_ADDRESS;
    }
    ndis_byte_copy(g_adapter_mac, mac, ETH_LENGTH_OF_ADDRESS);
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_eth_is_multicast(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return eth_is_multicast((const uint8_t *)(uintptr_t)mac_ptr);
}

WASM_EXPORT uint32_t ndissys_eth_is_broadcast(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return eth_is_broadcast((const uint8_t *)(uintptr_t)mac_ptr);
}

WASM_EXPORT uint32_t ndissys_mcast_clear(void) {
    uint32_t i;
    for (i = 0u; i < NDIS_MAX_MCAST_ADDRESSES; i++) {
        ndis_byte_zero(g_mcast_list[i], ETH_LENGTH_OF_ADDRESS);
        g_mcast_valid[i] = 0u;
    }
    g_mcast_count = 0u;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_mcast_count(void) {
    return g_mcast_count;
}

/*
 * Returns index (0..31) or 0xFFFFFFFF if not present.
 */
WASM_EXPORT uint32_t ndissys_mcast_find(uint32_t mac_ptr) {
    uint32_t i;
    const uint8_t *mac = (const uint8_t *)(uintptr_t)mac_ptr;
    if (mac_ptr == 0u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < NDIS_MAX_MCAST_ADDRESSES; i++) {
        if (g_mcast_valid[i] && eth_mac_equal(g_mcast_list[i], mac)) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t ndissys_mcast_add(uint32_t mac_ptr) {
    uint32_t i;
    uint32_t free_idx = 0xFFFFFFFFu;
    const uint8_t *mac = (const uint8_t *)(uintptr_t)mac_ptr;
    if (mac_ptr == 0u || !eth_is_multicast(mac) || eth_is_broadcast(mac)) {
        return NDIS_STATUS_INVALID_ADDRESS;
    }
    for (i = 0u; i < NDIS_MAX_MCAST_ADDRESSES; i++) {
        if (g_mcast_valid[i]) {
            if (eth_mac_equal(g_mcast_list[i], mac)) {
                return NDIS_STATUS_SUCCESS;
            }
        } else if (free_idx == 0xFFFFFFFFu) {
            free_idx = i;
        }
    }
    if (free_idx == 0xFFFFFFFFu) {
        return NDIS_STATUS_MULTICAST_FULL;
    }
    ndis_byte_copy(g_mcast_list[free_idx], mac, ETH_LENGTH_OF_ADDRESS);
    g_mcast_valid[free_idx] = 1u;
    g_mcast_count++;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_mcast_remove(uint32_t mac_ptr) {
    uint32_t idx = ndissys_mcast_find(mac_ptr);
    if (idx == 0xFFFFFFFFu) {
        return NDIS_STATUS_INVALID_ADDRESS;
    }
    ndis_byte_zero(g_mcast_list[idx], ETH_LENGTH_OF_ADDRESS);
    g_mcast_valid[idx] = 0u;
    if (g_mcast_count > 0u) {
        g_mcast_count--;
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_eth_set_binding_filter(uint32_t open_idx, uint32_t filter_mask) {
    uint32_t i;
    uint32_t combined = 0u;
    if (open_idx >= NDIS_MAX_OPEN_BINDINGS) {
        return NDIS_STATUS_FAILURE;
    }
    if ((filter_mask & ~NDIS_PACKET_TYPE_VALID_MASK) != 0u) {
        return NDIS_STATUS_NOT_SUPPORTED;
    }
    g_eth_open_active[open_idx] = (filter_mask != 0u) ? 1u : 0u;
    g_eth_open_filters[open_idx] = filter_mask;
    g_eth_old_combined_filter = g_eth_combined_filter;
    for (i = 0u; i < NDIS_MAX_OPEN_BINDINGS; i++) {
        if (g_eth_open_active[i]) {
            combined |= g_eth_open_filters[i];
        }
    }
    g_eth_combined_filter = combined;
    /* Match ArcFilterAdjust/XFilterAdjust: PENDING when combined mask changed. */
    return (g_eth_old_combined_filter != g_eth_combined_filter)
        ? NDIS_STATUS_PENDING
        : NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_eth_combined_filter(void) {
    return g_eth_combined_filter;
}

/*
 * EthShouldAddressLoopBackMacro (filter.h:280-345).
 * Returns bitmask: bit 0 = loopback/accept, bit 1 = self-directed.
 */
WASM_EXPORT uint32_t ndissys_eth_match_filter(uint32_t filter_mask, uint32_t dst_mac_ptr) {
    const uint8_t *dst = (const uint8_t *)(uintptr_t)dst_mac_ptr;
    uint32_t accept = 0u;
    uint32_t self_dir = 0u;

    if (dst_mac_ptr == 0u) {
        return 0u;
    }

    if (eth_is_multicast(dst)) {
        if (eth_is_broadcast(dst)) {
            if (filter_mask & NDIS_PACKET_TYPE_BROADCAST) {
                accept = 1u;
            }
        } else {
            if ((filter_mask & NDIS_PACKET_TYPE_ALL_MULTICAST) ||
                ((filter_mask & NDIS_PACKET_TYPE_MULTICAST) &&
                 ndissys_mcast_find(dst_mac_ptr) != 0xFFFFFFFFu)) {
                accept = 1u;
            }
        }
    } else if (eth_mac_equal(dst, g_adapter_mac)) {
        self_dir = 1u;
        if (filter_mask & NDIS_PACKET_TYPE_DIRECTED) {
            accept = 1u;
        }
    }

    if (filter_mask & (NDIS_PACKET_TYPE_PROMISCUOUS | NDIS_PACKET_TYPE_ALL_LOCAL)) {
        accept = 1u;
    }

    return accept | (self_dir << 1);
}

WASM_EXPORT uint32_t ndissys_eth_should_loopback(uint32_t dst_mac_ptr) {
    return ndissys_eth_match_filter(g_eth_combined_filter, dst_mac_ptr);
}

/* ------------------------------------------------------------------ */
/* ARCnet 878.2 Filter & Reassembly (afilter.c)                       */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_arc_filter_adjust(uint32_t open_idx, uint32_t filter_classes) {
    uint32_t i;
    uint32_t old_combined = g_arc_combined_filter;
    uint32_t combined = 0u;
    if (open_idx >= NDIS_MAX_OPEN_BINDINGS) {
        return NDIS_STATUS_FAILURE;
    }
    g_arc_open_active[open_idx] = (filter_classes != 0u) ? 1u : 0u;
    g_arc_open_filters[open_idx] = filter_classes;
    for (i = 0u; i < NDIS_MAX_OPEN_BINDINGS; i++) {
        if (g_arc_open_active[i]) {
            combined |= g_arc_open_filters[i];
        }
    }
    g_arc_combined_filter = combined;
    return (old_combined != g_arc_combined_filter)
        ? NDIS_STATUS_PENDING
        : NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_arc_combined_filter(void) {
    return g_arc_combined_filter;
}

/*
 * Computes split frame count for ArcDataLength (afilter.c:2282-2287).
 */
WASM_EXPORT uint32_t ndissys_arc_frame_count(uint32_t arc_data_len) {
    uint32_t count = arc_data_len / ARC_MAX_FRAME_SIZE;
    if ((arc_data_len % ARC_MAX_FRAME_SIZE) != 0u) {
        count++;
    }
    return count;
}

/*
 * Parses ARCnet frame payload header after 2-byte SourceId/DestId + ProtId
 * (afilter.c:368-445). Writes parsed fields into g_work_buf[0..7]:
 *   [0]    = split_flag
 *   [1..2] = frame_seq (LE16)
 *   [3]    = data_offset (3 or 7 if exception packet 0xFF)
 *   [4..5] = payload_len (LE16)
 *   [6]    = is_exception (0/1)
 *   [7]    = is_encap_eth (0/1)
 * Returns NDIS_STATUS_SUCCESS or error status.
 */
WASM_EXPORT uint32_t ndissys_arc_parse_header(uint32_t prot_id, uint32_t data_ptr, uint32_t data_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)data_ptr;
    uint32_t offset = 0u;
    uint32_t is_exc = 0u;
    uint8_t split_flag;
    uint16_t seq;
    uint32_t payload_len;

    if (data_ptr == 0u || data_len == 0u) {
        return NDIS_STATUS_INVALID_LENGTH;
    }

    if ((prot_id & 0xFFu) == ARC_ENCAP_PROTID) {
        if (data_len >= (ARC_MAX_FRAME_SIZE + 4u)) {
            return NDIS_STATUS_INVALID_LENGTH;
        }
        g_work_buf[0] = 0u;
        g_work_buf[1] = 0u;
        g_work_buf[2] = 0u;
        g_work_buf[3] = 0u;
        g_work_buf[4] = (uint8_t)(data_len & 0xFFu);
        g_work_buf[5] = (uint8_t)((data_len >> 8) & 0xFFu);
        g_work_buf[6] = 0u;
        g_work_buf[7] = 1u;
        return NDIS_STATUS_SUCCESS;
    }

    if (data_len > (ARC_MAX_FRAME_SIZE + 3u)) {
        return NDIS_STATUS_INVALID_LENGTH;
    }

    if (p[0] == ARC_EXCEPTION_MARKER) {
        if (data_len < 7u) {
            return NDIS_STATUS_BUFFER_TOO_SHORT;
        }
        offset = 4u;
        is_exc = 1u;
    } else if (data_len < 3u) {
        return NDIS_STATUS_BUFFER_TOO_SHORT;
    }

    split_flag = p[offset];
    seq = (uint16_t)((uint16_t)p[offset + 1u] | ((uint16_t)p[offset + 2u] << 8));
    offset += 3u;
    payload_len = data_len - offset;

    g_work_buf[0] = split_flag;
    g_work_buf[1] = (uint8_t)(seq & 0xFFu);
    g_work_buf[2] = (uint8_t)((seq >> 8) & 0xFFu);
    g_work_buf[3] = (uint8_t)offset;
    g_work_buf[4] = (uint8_t)(payload_len & 0xFFu);
    g_work_buf[5] = (uint8_t)((payload_len >> 8) & 0xFFu);
    g_work_buf[6] = (uint8_t)is_exc;
    g_work_buf[7] = 0u;
    return NDIS_STATUS_SUCCESS;
}

/*
 * ARCnet split-flag reassembly state machine (afilter.c:470-590).
 * Returns ARC_REASM_* code.
 */
WASM_EXPORT uint32_t ndissys_arc_reassemble_step(
    uint32_t src_id,
    uint32_t dst_id,
    uint32_t prot_id,
    uint32_t split_flag,
    uint32_t frame_seq,
    uint32_t payload_len
) {
    uint32_t i;
    uint32_t slot_idx = 0xFFFFFFFFu;
    uint32_t free_idx = 0xFFFFFFFFu;
    uint8_t s_id = (uint8_t)(src_id & 0xFFu);
    uint8_t d_id = (uint8_t)(dst_id & 0xFFu);
    uint8_t p_id = (uint8_t)(prot_id & 0xFFu);
    uint8_t sf = (uint8_t)(split_flag & 0xFFu);
    uint16_t seq = (uint16_t)(frame_seq & 0xFFFFu);

    if (p_id == ARC_ENCAP_PROTID) {
        return (payload_len > 0u && payload_len < (ARC_MAX_FRAME_SIZE + 4u))
            ? ARC_REASM_ENCAP_ETH
            : ARC_REASM_DROP;
    }

    if (payload_len == 0u || payload_len > ARC_MAX_FRAME_SIZE) {
        return ARC_REASM_DROP;
    }

    for (i = 0u; i < ARC_MAX_OUTSTANDING; i++) {
        if (g_arc_slots[i].in_use) {
            if (g_arc_slots[i].src_id == s_id) {
                slot_idx = i;
                break;
            }
        } else if (free_idx == 0xFFFFFFFFu) {
            free_idx = i;
        }
    }

    if (slot_idx != 0xFFFFFFFFu) {
        arc_reasm_slot_t *s = &g_arc_slots[slot_idx];
        if (s->frame_seq == seq && s->dst_id == d_id && s->prot_id == p_id) {
            if ((uint32_t)(s->frames_received * 2u) == (uint32_t)sf) {
                s->split_flag = sf;
                s->frames_received++;
                s->total_length = sat_add(s->total_length, payload_len);
                if (sf == s->last_split_flag) {
                    s->in_use = 0u;
                    return ARC_REASM_COMPLETE;
                }
                return ARC_REASM_INCOMPLETE;
            }
            if (s->split_flag == sf) {
                return ARC_REASM_DUPLICATE;
            }
        }
        /* Corrupted or restarted sequence from same source: drop old packet. */
        s->in_use = 0u;
        free_idx = slot_idx;
    }

    /* New packet: split flag must be 0 (single frame) or odd (first fragment). */
    if (sf == 0u) {
        return ARC_REASM_COMPLETE;
    }
    if ((sf & 0x01u) == 0u) {
        return ARC_REASM_DROP;
    }
    if (free_idx == 0xFFFFFFFFu) {
        return ARC_REASM_DROP;
    }

    g_arc_slots[free_idx].in_use = 1u;
    g_arc_slots[free_idx].src_id = s_id;
    g_arc_slots[free_idx].dst_id = d_id;
    g_arc_slots[free_idx].prot_id = p_id;
    g_arc_slots[free_idx].frame_seq = seq;
    g_arc_slots[free_idx].split_flag = sf;
    g_arc_slots[free_idx].last_split_flag = (uint8_t)(sf + 1u);
    g_arc_slots[free_idx].frames_received = 1u;
    g_arc_slots[free_idx].total_length = payload_len;
    return (slot_idx != 0xFFFFFFFFu) ? ARC_REASM_RESTARTED : ARC_REASM_INCOMPLETE;
}

/* ------------------------------------------------------------------ */
/* OID classifiers & NDIS_MEDIUM table (ntddndis.h, data.h)           */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_oid_class(uint32_t oid) {
    return (oid >> 24) & 0xFFu;
}

WASM_EXPORT uint32_t ndissys_oid_type(uint32_t oid) {
    return (oid >> 16) & 0xFFu;
}

WASM_EXPORT uint32_t ndissys_oid_is_mandatory(uint32_t oid) {
    return (((oid >> 8) & 0xFFu) == 0x01u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ndissys_oid_is_stats(uint32_t oid) {
    return (((oid >> 16) & 0xFFu) == 0x02u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ndissys_oid_is_set_only(uint32_t oid) {
    if (oid == OID_GEN_NETWORK_LAYER_ADDRESSES ||
        oid == OID_GEN_TRANSPORT_HEADER_OFFSET ||
        oid == OID_GEN_RNDIS_CONFIG_PARAMETER) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t ndissys_oid_expected_min_len(uint32_t oid) {
    switch (oid) {
        case OID_GEN_HARDWARE_STATUS:
        case OID_GEN_MEDIA_SUPPORTED:
        case OID_GEN_MEDIA_IN_USE:
        case OID_GEN_MAXIMUM_LOOKAHEAD:
        case OID_GEN_MAXIMUM_FRAME_SIZE:
        case OID_GEN_LINK_SPEED:
        case OID_GEN_TRANSMIT_BUFFER_SPACE:
        case OID_GEN_RECEIVE_BUFFER_SPACE:
        case OID_GEN_TRANSMIT_BLOCK_SIZE:
        case OID_GEN_RECEIVE_BLOCK_SIZE:
        case OID_GEN_CURRENT_PACKET_FILTER:
        case OID_GEN_CURRENT_LOOKAHEAD:
        case OID_GEN_MAXIMUM_TOTAL_SIZE:
        case OID_GEN_PROTOCOL_OPTIONS:
        case OID_GEN_MAC_OPTIONS:
        case OID_GEN_MEDIA_CONNECT_STATUS:
        case OID_GEN_MAXIMUM_SEND_PACKETS:
        case OID_GEN_VENDOR_DRIVER_VERSION:
        case OID_GEN_PHYSICAL_MEDIUM:
        case OID_GEN_VLAN_ID:
        case OID_GEN_XMIT_OK:
        case OID_GEN_RCV_OK:
        case OID_GEN_XMIT_ERROR:
        case OID_GEN_RCV_ERROR:
        case OID_GEN_RCV_NO_BUFFER:
        case OID_GEN_RCV_CRC_ERROR:
        case OID_GEN_TRANSMIT_QUEUE_LENGTH:
        case OID_802_3_MAXIMUM_LIST_SIZE:
            return 4u;
        case OID_GEN_DRIVER_VERSION:
            return 2u;
        case OID_GEN_VENDOR_ID:
            return 3u;
        case OID_802_3_PERMANENT_ADDRESS:
        case OID_802_3_CURRENT_ADDRESS:
        case OID_802_3_MULTICAST_LIST:
            return ETH_LENGTH_OF_ADDRESS;
        case OID_ARCNET_PERMANENT_ADDRESS:
        case OID_ARCNET_CURRENT_ADDRESS:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ndissys_medium_is_valid(uint32_t medium) {
    return (medium < NdisMediumMax) ? 1u : 0u;
}

WASM_EXPORT uint32_t ndissys_medium_header_len(uint32_t medium) {
    switch (medium) {
        case NdisMedium802_3:
        case NdisMediumDix:
        case NdisMediumWan:
            return 14u;
        case NdisMedium802_5:
            return 14u;
        case NdisMediumFddi:
            return 13u;
        case NdisMediumArcnetRaw:
        case NdisMediumArcnet878_2:
            return 3u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ndissys_medium_max_frame(uint32_t medium) {
    switch (medium) {
        case NdisMedium802_3:
        case NdisMediumDix:
        case NdisMediumWan:
            return 1500u;
        case NdisMedium802_5:
            return 4082u;
        case NdisMediumFddi:
            return 4352u;
        case NdisMediumArcnetRaw:
        case NdisMediumArcnet878_2:
            return ARC_MAX_FRAME_SIZE;
        default:
            return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Miniport state, flags, PnP flags, global flags (mini.h, wrapper.h) */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_miniport_init(uint32_t medium, uint32_t general_flags, uint32_t pnp_flags) {
    if (medium >= NdisMediumMax) {
        return NDIS_STATUS_NOT_SUPPORTED;
    }
    g_mp_medium = medium;
    g_mp_general_flags = general_flags;
    g_mp_pnp_flags = pnp_flags;
    g_mp_tx_queue_len = 0u;
    ndissys_stats_reset();
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_miniport_get_flags(void) {
    return g_mp_general_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_set_flags(uint32_t mask) {
    g_mp_general_flags |= mask;
    return g_mp_general_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_clear_flags(uint32_t mask) {
    g_mp_general_flags &= ~mask;
    return g_mp_general_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_test_flag(uint32_t mask) {
    return ((g_mp_general_flags & mask) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ndissys_miniport_get_pnp_flags(void) {
    return g_mp_pnp_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_set_pnp_flags(uint32_t mask) {
    g_mp_pnp_flags |= mask;
    return g_mp_pnp_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_clear_pnp_flags(uint32_t mask) {
    g_mp_pnp_flags &= ~mask;
    return g_mp_pnp_flags;
}

WASM_EXPORT uint32_t ndissys_miniport_can_send(void) {
    uint32_t block_gen = fMINIPORT_IN_INITIALIZE |
                         fMINIPORT_RESET_IN_PROGRESS |
                         fMINIPORT_PM_HALTING;
    uint32_t block_pnp = fMINIPORT_REMOVE_IN_PROGRESS |
                         fMINIPORT_HALTING |
                         fMINIPORT_SHUT_DOWN |
                         fMINIPORT_SYSTEM_SLEEPING |
                         fMINIPORT_PM_HALTED;

    if ((g_mp_general_flags & fMINIPORT_MEDIA_CONNECTED) == 0u) {
        return 0u;
    }
    if ((g_mp_general_flags & block_gen) != 0u) {
        return 0u;
    }
    if ((g_mp_pnp_flags & block_pnp) != 0u) {
        return 0u;
    }
    return 1u;
}

/*
 * Computes XState bitmask (mini.h:270-272).
 */
WASM_EXPORT uint32_t ndissys_miniport_xstate(void) {
    uint32_t xs = 0u;
    if ((g_mp_general_flags & fMINIPORT_RESET_IN_PROGRESS) != 0u) {
        xs |= fMINIPORT_STATE_RESETTING;
    }
    if ((g_mp_general_flags & fMINIPORT_MEDIA_CONNECTED) == 0u) {
        xs |= fMINIPORT_STATE_MEDIA_DISCONNECTED;
    }
    if ((g_mp_pnp_flags & (fMINIPORT_PM_HALTED | fMINIPORT_SYSTEM_SLEEPING)) != 0u) {
        xs |= fMINIPORT_STATE_PM_STOPPED;
    }
    return xs;
}

WASM_EXPORT uint32_t ndissys_set_global_flags(uint32_t flags) {
    g_ndis_flags = flags;
    return g_ndis_flags;
}

WASM_EXPORT uint32_t ndissys_get_global_flags(void) {
    return g_ndis_flags;
}

WASM_EXPORT uint32_t ndissys_ndis_warn_level(void) {
    return (g_ndis_flags & NDIS_GFLAG_WARNING_LEVEL_MASK) >> 4;
}

/* ------------------------------------------------------------------ */
/* Media counters (OID_GEN_XMIT_OK / RCV_OK / etc.)                   */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_stats_record_tx(uint32_t pkt_class, uint32_t bytes, uint32_t ok) {
    if (!ok) {
        g_stat_xmit_err = sat_add(g_stat_xmit_err, 1u);
        return NDIS_STATUS_FAILURE;
    }
    g_stat_xmit_ok = sat_add(g_stat_xmit_ok, 1u);
    if (pkt_class == NDIS_PKT_DIRECTED) {
        g_stat_dir_tx_frames = sat_add(g_stat_dir_tx_frames, 1u);
        g_stat_dir_tx_bytes = sat_add(g_stat_dir_tx_bytes, bytes);
    } else if (pkt_class == NDIS_PKT_MULTICAST) {
        g_stat_mc_tx_frames = sat_add(g_stat_mc_tx_frames, 1u);
        g_stat_mc_tx_bytes = sat_add(g_stat_mc_tx_bytes, bytes);
    } else if (pkt_class == NDIS_PKT_BROADCAST) {
        g_stat_bc_tx_frames = sat_add(g_stat_bc_tx_frames, 1u);
        g_stat_bc_tx_bytes = sat_add(g_stat_bc_tx_bytes, bytes);
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_stats_record_rx(uint32_t pkt_class, uint32_t bytes, uint32_t rx_status) {
    if (rx_status == NDIS_RX_ERROR) {
        g_stat_rcv_err = sat_add(g_stat_rcv_err, 1u);
        return NDIS_STATUS_FAILURE;
    }
    if (rx_status == NDIS_RX_NO_BUFFER) {
        g_stat_rcv_no_buf = sat_add(g_stat_rcv_no_buf, 1u);
        return NDIS_STATUS_RESOURCES;
    }
    if (rx_status == NDIS_RX_CRC_ERROR) {
        g_stat_rcv_crc_err = sat_add(g_stat_rcv_crc_err, 1u);
        g_stat_rcv_err = sat_add(g_stat_rcv_err, 1u);
        return NDIS_STATUS_FAILURE;
    }
    g_stat_rcv_ok = sat_add(g_stat_rcv_ok, 1u);
    if (pkt_class == NDIS_PKT_DIRECTED) {
        g_stat_dir_rx_frames = sat_add(g_stat_dir_rx_frames, 1u);
        g_stat_dir_rx_bytes = sat_add(g_stat_dir_rx_bytes, bytes);
    } else if (pkt_class == NDIS_PKT_MULTICAST) {
        g_stat_mc_rx_frames = sat_add(g_stat_mc_rx_frames, 1u);
        g_stat_mc_rx_bytes = sat_add(g_stat_mc_rx_bytes, bytes);
    } else if (pkt_class == NDIS_PKT_BROADCAST) {
        g_stat_bc_rx_frames = sat_add(g_stat_bc_rx_frames, 1u);
        g_stat_bc_rx_bytes = sat_add(g_stat_bc_rx_bytes, bytes);
    }
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ndissys_stats_get(uint32_t oid) {
    switch (oid) {
        case OID_GEN_XMIT_OK:                return g_stat_xmit_ok;
        case OID_GEN_RCV_OK:                 return g_stat_rcv_ok;
        case OID_GEN_XMIT_ERROR:             return g_stat_xmit_err;
        case OID_GEN_RCV_ERROR:              return g_stat_rcv_err;
        case OID_GEN_RCV_NO_BUFFER:          return g_stat_rcv_no_buf;
        case OID_GEN_RCV_CRC_ERROR:          return g_stat_rcv_crc_err;
        case OID_GEN_DIRECTED_BYTES_XMIT:    return g_stat_dir_tx_bytes;
        case OID_GEN_DIRECTED_FRAMES_XMIT:   return g_stat_dir_tx_frames;
        case OID_GEN_MULTICAST_BYTES_XMIT:   return g_stat_mc_tx_bytes;
        case OID_GEN_MULTICAST_FRAMES_XMIT:  return g_stat_mc_tx_frames;
        case OID_GEN_BROADCAST_BYTES_XMIT:   return g_stat_bc_tx_bytes;
        case OID_GEN_BROADCAST_FRAMES_XMIT:  return g_stat_bc_tx_frames;
        case OID_GEN_DIRECTED_BYTES_RCV:     return g_stat_dir_rx_bytes;
        case OID_GEN_DIRECTED_FRAMES_RCV:    return g_stat_dir_rx_frames;
        case OID_GEN_MULTICAST_BYTES_RCV:    return g_stat_mc_rx_bytes;
        case OID_GEN_MULTICAST_FRAMES_RCV:   return g_stat_mc_rx_frames;
        case OID_GEN_BROADCAST_BYTES_RCV:    return g_stat_bc_rx_bytes;
        case OID_GEN_BROADCAST_FRAMES_RCV:   return g_stat_bc_rx_frames;
        case OID_GEN_TRANSMIT_QUEUE_LENGTH:  return g_mp_tx_queue_len;
        default:                             return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Wrapper data helpers (data.h / data.c)                             */
/* ------------------------------------------------------------------ */
WASM_EXPORT uint32_t ndissys_hex_nibble_to_char(uint32_t nibble) {
    return (uint32_t)g_hex_lookup[nibble & 0x0Fu];
}

WASM_EXPORT uint32_t ndissys_next_cancel_id(void) {
    g_ndis_cancel_id++;
    return g_ndis_cancel_id;
}

WASM_EXPORT uint32_t ndissys_alloc_instance_number(void) {
    uint32_t n = g_ndis_instance_number;
    g_ndis_instance_number++;
    return n;
}
