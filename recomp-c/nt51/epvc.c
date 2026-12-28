/*
 * Freestanding C -> WASM port of the NT 5.1 ATMEPVC (ATM Ethernet
 * Emulation / Encapsulation over PVC) intermediate driver subsystem.
 *
 * Real NT 5.1 references:
 *   net/atm/epvc/sys/ccdefs.h   - version, tags, frame/pool constants
 *   net/atm/epvc/sys/client.h   - CoNDIS client lifecycle entrypoints
 *   net/atm/epvc/sys/miniport.h - minimum ethernet length, padding, ops
 *   net/atm/epvc/sys/macros.h   - FAIL/PEND, flag helpers, LINKSPEED_TO_CPS
 *   net/atm/epvc/sys/priv.h     - adapter/miniport states, flags, encap enum
 *   net/atm/epvc/sys/miniport.c - NICRegTable, LLCSnapEthernet, LLCSnapIpv4,
 *                                 epvcInitializeMiniportParameters
 */

#include <stdint.h>

/* --------------------------------------------------------------------------
 * Constants from ccdefs.h, miniport.h, priv.h, miniport.c
 * -------------------------------------------------------------------------- */

#define EPVC_NDIS_MAJOR_VERSION         5u
#define EPVC_NDIS_MINOR_VERSION         0u

#define EPVC_TAG                        0x45707663u /* 'Epvc' */
#define ATMEPVC_GLOBALS_SIG             0x47767045u /* 'GvpE' */

#define ATMEPVC_DEF_MAX_AAL5_PDU_SIZE   ((64u * 1024u) - 1u)

#define EPVC_ETH_HEADERSIZE             14u
#define EPVC_HEADERSIZE                 4u
#define MCAST_LIST_SIZE                 32u
#define MAX_ETHERNET_FRAME              1514u
#define MAX_IPV4_FRAME                  (MAX_ETHERNET_FRAME - EPVC_ETH_HEADERSIZE)
#define EPVC_MAX_FRAME_SIZE             MAX_ETHERNET_FRAME
#define EPVC_MAX_PT_SIZE                (EPVC_MAX_FRAME_SIZE + 20u)
#define EPVC_IP_HEADER_SIZE             20u
#define MIN_ETHERNET_SIZE               (EPVC_IP_HEADER_SIZE + EPVC_ETH_HEADERSIZE)
#define EPVC_ETH_ENCAP_SIZE             2u

#define MINIMUM_ETHERNET_LENGTH         64u
#define ETHERNET_PADDING_LENGTH         2u

#define MAX_PACKET_POOL_SIZE            0x0000FFFFu
#define MIN_PACKET_POOL_SIZE            0x000000FFu

#define ARP_802_ADDR_LENGTH             6u
#define ARP_HW_ENET                     1u
#define ARP_HW_802                      6u
#define ARP_ETYPE_ARP                   0x0806u
#define IP_PROT_TYPE                    0x0800u
#define ARP_REQUEST                     1u
#define ARP_RESPONSE                    2u

/* NICRegTable bounds from miniport.c */
#define EPVC_VPI_MIN                    0u
#define EPVC_VPI_MAX                    255u
#define EPVC_VCI_MIN                    0u
#define EPVC_VCI_MAX                    65535u
#define EPVC_ENCAP_MIN                  0u
#define EPVC_ENCAP_MAX                  3u
#define EPVC_ENCAP_DEFAULT              2u

/* Encapsulation enum from priv.h */
#define IPV4_ENCAP_TYPE                 0u
#define IPV4_LLC_SNAP_ENCAP_TYPE        1u
#define ETHERNET_ENCAP_TYPE             2u
#define ETHERNET_LLC_SNAP_ENCAP_TYPE    3u

/* Adapter primary state flags from priv.h */
#define EPVC_AD_PS_MASK                 0x0000000Fu
#define EPVC_AD_PS_DEINITED             0x00000000u
#define EPVC_AD_PS_INITED               0x00000001u
#define EPVC_AD_PS_FAILEDINIT           0x00000002u
#define EPVC_AD_PS_INITING              0x00000003u
#define EPVC_AD_PS_REINITING            0x00000004u
#define EPVC_AD_PS_DEINITING            0x00000005u

/* Adapter active state flags from priv.h */
#define EPVC_AD_AS_MASK                 0x000000F0u
#define EPVC_AD_AS_DEACTIVATED          0x00000000u
#define EPVC_AD_AS_ACTIVATED            0x00000010u
#define EPVC_AD_AS_FAILEDACTIVATE       0x00000020u
#define EPVC_AD_AS_DEACTIVATING         0x00000030u
#define EPVC_AD_AS_ACTIVATING           0x00000040u

#define EPVC_AD_INFO_AD_CLOSED          0x10000000u

/* Miniport flags (EPVC_I_MINIPORT.Hdr.State) from priv.h */
#define fMP_AddressFamilyOpened         0x00000001u
#define fMP_DevInstanceInitialized      0x00000010u
#define fMP_MiniportInitialized         0x00000020u
#define fMP_MiniportCancelInstance      0x00000080u
#define fMP_MiniportVcSetup             0x00000100u
#define fMP_MakeCallSucceeded           0x00000200u
#define fMP_WaitingForHalt              0x00000400u

#define fMP_InfoAfClosed                0x01000000u
#define fMP_InfoClosingCall             0x10000000u
#define fMP_InfoCallClosed              0x20000000u
#define fMP_InfoMakingCall              0x40000000u
#define fMP_InfoHalting                 0x80000000u

/* VC/AF/Miniport transition events modeled from client.h & miniport.h */
#define EPVC_EV_OPEN_AF_COMPLETE        1u
#define EPVC_EV_CLOSE_AF_COMPLETE       2u
#define EPVC_EV_CREATE_VC               3u
#define EPVC_EV_DELETE_VC               4u
#define EPVC_EV_MAKE_CALL_BEGIN         5u
#define EPVC_EV_MAKE_CALL_COMPLETE      6u
#define EPVC_EV_MAKE_CALL_FAILED        7u
#define EPVC_EV_CLOSE_CALL_BEGIN        8u
#define EPVC_EV_CLOSE_CALL_COMPLETE     9u
#define EPVC_EV_MINIPORT_INIT           10u
#define EPVC_EV_MINIPORT_HALT_BEGIN     11u
#define EPVC_EV_MINIPORT_HALT_DONE      12u
#define EPVC_EV_CANCEL_INSTANCE         13u

/* NDIS status subset */
#define NDIS_STATUS_SUCCESS             0x00000000u
#define NDIS_STATUS_PENDING             0x00000103u
#define NDIS_STATUS_FAILURE             0xC0000001u
#define NDIS_STATUS_RESOURCES           0xC000009Au
#define NDIS_STATUS_NOT_ACCEPTED        0xC0010003u
#define NDIS_STATUS_INVALID_LENGTH      0xC0010014u
#define NDIS_STATUS_INVALID_DATA        0xC0010015u

/* FAIL/PEND macros from macros.h */
#define EPVC_FAIL(status)               ((status) != NDIS_STATUS_SUCCESS)
#define EPVC_PEND(status)               ((status) == NDIS_STATUS_PENDING)

/* Media state */
#define NDIS_MEDIA_STATE_CONNECTED      0u
#define NDIS_MEDIA_STATE_DISCONNECTED   1u

/* Module table limits */
#define EPVC_MAX_ADAPTERS               8u
#define EPVC_MAX_PVC_ENTRIES            32u
#define EPVC_IO_BUF_SIZE                4096u

/* Predefined LLC/SNAP headers from net/atm/epvc/sys/miniport.c */
static const uint8_t g_llc_snap_ethernet[10] = {
    0xAAu, 0xAAu, 0x03u, /* LLC */
    0x00u, 0x80u, 0xC2u, /* OUI */
    0x00u, 0x07u,        /* PID */
    0x00u, 0x00u         /* PAD */
};

static const uint8_t g_llc_snap_ipv4[8] = {
    0xAAu, 0xAAu, 0x03u, /* LLC */
    0x00u, 0x00u, 0x00u, /* OUI */
    0x08u, 0x00u         /* PID */
};

/* --------------------------------------------------------------------------
 * Internal structures (static storage, no heap, no libc)
 * -------------------------------------------------------------------------- */

typedef struct epvc_adapter_s {
    uint32_t in_use;
    uint32_t hdr_state;        /* primary (0x00f) | active (0x0f0) | info */
    uint32_t max_aal5_pdu;
    uint32_t link_speed;
    uint32_t media_state;
    uint32_t num_miniports;
    uint8_t  mac[ARP_802_ADDR_LENGTH];
} epvc_adapter_t;

typedef struct epvc_pvc_s {
    uint32_t in_use;
    uint32_t adapter_id;       /* 1-based index into g_adapters */
    uint32_t vpi;
    uint32_t vci;
    uint32_t encap;
    uint32_t f_add_llc;
    uint32_t f_ip_encap;
    uint32_t llc_len;
    uint32_t min_acceptable_pkt;
    uint32_t max_acceptable_pkt;
    uint32_t hdr_state;        /* fMP_* flags */
    uint32_t packet_filter;
    uint32_t media_state;
    uint32_t mcast_count;
    uint8_t  mac_eth[ARP_802_ADDR_LENGTH];
    uint8_t  mac_dest[ARP_802_ADDR_LENGTH];
    uint8_t  mcast_addrs[MCAST_LIST_SIZE][ARP_802_ADDR_LENGTH];
    uint32_t frames_xmit_ok;
    uint32_t frames_recv_ok;
    uint32_t recv_dropped;
    uint32_t bytes_xmit;
    uint32_t bytes_recv;
    uint32_t encap_errors;
    uint32_t pad_count;
} epvc_pvc_t;

static uint32_t       g_global_sig;
static uint32_t       g_global_tag;
static uint32_t       g_global_initialized;
static epvc_adapter_t g_adapters[EPVC_MAX_ADAPTERS];
static epvc_pvc_t     g_pvcs[EPVC_MAX_PVC_ENTRIES];
static uint8_t        g_epvc_io_buf[EPVC_IO_BUF_SIZE];

/* --------------------------------------------------------------------------
 * Static byte helpers (avoid clang emitting memcpy/memset imports)
 * -------------------------------------------------------------------------- */

static void epvc_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void epvc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t epvc_eq_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static void epvc_store_mac(uint8_t dst[ARP_802_ADDR_LENGTH], uint32_t hi, uint32_t lo) {
    dst[0] = (uint8_t)((hi >> 8) & 0xFFu);
    dst[1] = (uint8_t)(hi & 0xFFu);
    dst[2] = (uint8_t)((lo >> 24) & 0xFFu);
    dst[3] = (uint8_t)((lo >> 16) & 0xFFu);
    dst[4] = (uint8_t)((lo >> 8) & 0xFFu);
    dst[5] = (uint8_t)(lo & 0xFFu);
}

/* Models epvcInitializeMiniportParameters from miniport.c */
static void epvc_init_encap_params(epvc_pvc_t *p) {
    p->f_ip_encap = 0u;
    p->f_add_llc = 0u;
    p->llc_len = 0u;

    switch (p->encap) {
        case IPV4_ENCAP_TYPE:
            p->f_ip_encap = 1u;
            p->min_acceptable_pkt = EPVC_IP_HEADER_SIZE;
            p->max_acceptable_pkt = EPVC_MAX_FRAME_SIZE - EPVC_ETH_HEADERSIZE;
            break;

        case IPV4_LLC_SNAP_ENCAP_TYPE:
            p->f_add_llc = 1u;
            p->f_ip_encap = 1u;
            p->llc_len = (uint32_t)sizeof(g_llc_snap_ipv4);
            p->min_acceptable_pkt = EPVC_IP_HEADER_SIZE + p->llc_len;
            p->max_acceptable_pkt = EPVC_MAX_FRAME_SIZE + p->llc_len - EPVC_ETH_HEADERSIZE;
            break;

        case ETHERNET_LLC_SNAP_ENCAP_TYPE:
            p->f_add_llc = 1u;
            p->llc_len = (uint32_t)sizeof(g_llc_snap_ethernet);
            p->min_acceptable_pkt = MIN_ETHERNET_SIZE + p->llc_len;
            p->max_acceptable_pkt = EPVC_MAX_FRAME_SIZE + p->llc_len;
            break;

        case ETHERNET_ENCAP_TYPE:
        default:
            p->encap = ETHERNET_ENCAP_TYPE;
            p->min_acceptable_pkt = MIN_ETHERNET_SIZE;
            p->max_acceptable_pkt = EPVC_MAX_FRAME_SIZE + EPVC_ETH_ENCAP_SIZE;
            break;
    }
}

static epvc_adapter_t *epvc_get_adapter(uint32_t adapter_id) {
    if (adapter_id == 0u || adapter_id > EPVC_MAX_ADAPTERS) {
        return 0;
    }
    if (!g_adapters[adapter_id - 1u].in_use) {
        return 0;
    }
    return &g_adapters[adapter_id - 1u];
}

static epvc_pvc_t *epvc_get_pvc(uint32_t pvc_id) {
    if (pvc_id == 0u || pvc_id > EPVC_MAX_PVC_ENTRIES) {
        return 0;
    }
    if (!g_pvcs[pvc_id - 1u].in_use) {
        return 0;
    }
    return &g_pvcs[pvc_id - 1u];
}

#define WASM_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Global identity and IO buffer exports
 * -------------------------------------------------------------------------- */

WASM_EXPORT void epvc_reset(void) {
    epvc_zero_bytes((uint8_t *)g_adapters, (uint32_t)sizeof(g_adapters));
    epvc_zero_bytes((uint8_t *)g_pvcs, (uint32_t)sizeof(g_pvcs));
    epvc_zero_bytes(g_epvc_io_buf, EPVC_IO_BUF_SIZE);
    g_global_sig = ATMEPVC_GLOBALS_SIG;
    g_global_tag = EPVC_TAG;
    g_global_initialized = 1u;
}

WASM_EXPORT uint32_t epvc_get_global_sig(void) {
    if (!g_global_initialized) {
        epvc_reset();
    }
    return g_global_sig;
}

WASM_EXPORT uint32_t epvc_get_tag(void) {
    if (!g_global_initialized) {
        epvc_reset();
    }
    return g_global_tag;
}

WASM_EXPORT uint32_t epvc_get_version(void) {
    return (EPVC_NDIS_MAJOR_VERSION << 16) | EPVC_NDIS_MINOR_VERSION;
}

/* LINKSPEED_TO_CPS(_LinkSpeed) from macros.h: ((_LinkSpeed * 100) / (48 * 8)) */
WASM_EXPORT uint32_t epvc_linkspeed_to_cps(uint32_t link_speed) {
    uint32_t denom = 48u * 8u; /* 384 */
    uint32_t q = link_speed / denom;
    uint32_t r = link_speed % denom;
    /* Avoid 32-bit overflow in link_speed * 100 without emitting 64-bit div */
    return (q * 100u) + ((r * 100u) / denom);
}

WASM_EXPORT uint32_t epvc_io_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_epvc_io_buf[0];
}

WASM_EXPORT uint32_t epvc_io_buffer_size(void) {
    return EPVC_IO_BUF_SIZE;
}

/* --------------------------------------------------------------------------
 * Adapter state machine (priv.h EPVC_AD_PS_* and EPVC_AD_AS_*)
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t epvc_adapter_create(uint32_t link_speed, uint32_t max_aal5_pdu) {
    uint32_t i;
    if (!g_global_initialized) {
        epvc_reset();
    }
    if (max_aal5_pdu == 0u || max_aal5_pdu > ATMEPVC_DEF_MAX_AAL5_PDU_SIZE) {
        max_aal5_pdu = ATMEPVC_DEF_MAX_AAL5_PDU_SIZE;
    }
    for (i = 0u; i < EPVC_MAX_ADAPTERS; i++) {
        if (!g_adapters[i].in_use) {
            epvc_zero_bytes((uint8_t *)&g_adapters[i], (uint32_t)sizeof(epvc_adapter_t));
            g_adapters[i].in_use = 1u;
            g_adapters[i].hdr_state = EPVC_AD_PS_DEINITED | EPVC_AD_AS_DEACTIVATED;
            g_adapters[i].link_speed = link_speed;
            g_adapters[i].max_aal5_pdu = max_aal5_pdu;
            g_adapters[i].media_state = NDIS_MEDIA_STATE_DISCONNECTED;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t epvc_adapter_destroy(uint32_t adapter_id) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    uint32_t i;
    if (!ad) {
        return NDIS_STATUS_INVALID_DATA;
    }
    for (i = 0u; i < EPVC_MAX_PVC_ENTRIES; i++) {
        if (g_pvcs[i].in_use && g_pvcs[i].adapter_id == adapter_id) {
            epvc_zero_bytes((uint8_t *)&g_pvcs[i], (uint32_t)sizeof(epvc_pvc_t));
        }
    }
    ad->hdr_state = EPVC_AD_PS_DEINITED | EPVC_AD_AS_DEACTIVATED | EPVC_AD_INFO_AD_CLOSED;
    ad->in_use = 0u;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_adapter_get_state(uint32_t adapter_id) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    if (!ad) {
        return 0u;
    }
    return ad->hdr_state;
}

WASM_EXPORT uint32_t epvc_adapter_set_primary_state(uint32_t adapter_id, uint32_t ps) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    if (!ad || (ps & ~EPVC_AD_PS_MASK) != 0u || ps > EPVC_AD_PS_DEINITING) {
        return NDIS_STATUS_INVALID_DATA;
    }
    ad->hdr_state = (ad->hdr_state & ~EPVC_AD_PS_MASK) | ps;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_adapter_set_active_state(uint32_t adapter_id, uint32_t as) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    if (!ad || (as & ~EPVC_AD_AS_MASK) != 0u || as > EPVC_AD_AS_ACTIVATING) {
        return NDIS_STATUS_INVALID_DATA;
    }
    ad->hdr_state = (ad->hdr_state & ~EPVC_AD_AS_MASK) | as;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_adapter_set_media_state(uint32_t adapter_id, uint32_t media_state) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    uint32_t i;
    if (!ad) {
        return NDIS_STATUS_INVALID_DATA;
    }
    ad->media_state = media_state ? NDIS_MEDIA_STATE_DISCONNECTED : NDIS_MEDIA_STATE_CONNECTED;
    for (i = 0u; i < EPVC_MAX_PVC_ENTRIES; i++) {
        if (g_pvcs[i].in_use && g_pvcs[i].adapter_id == adapter_id) {
            g_pvcs[i].media_state = ad->media_state;
        }
    }
    return NDIS_STATUS_SUCCESS;
}

/* --------------------------------------------------------------------------
 * PVC / Miniport table lookup, add, remove, flags, and config
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t epvc_pvc_lookup(uint32_t adapter_id, uint32_t vpi, uint32_t vci) {
    uint32_t i;
    for (i = 0u; i < EPVC_MAX_PVC_ENTRIES; i++) {
        if (g_pvcs[i].in_use &&
            g_pvcs[i].adapter_id == adapter_id &&
            g_pvcs[i].vpi == vpi &&
            g_pvcs[i].vci == vci) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t epvc_pvc_add(uint32_t adapter_id, uint32_t vpi, uint32_t vci, uint32_t encap) {
    epvc_adapter_t *ad = epvc_get_adapter(adapter_id);
    uint32_t i;
    if (!ad) {
        return 0u;
    }
    if (vpi > EPVC_VPI_MAX || vci > EPVC_VCI_MAX || encap > EPVC_ENCAP_MAX) {
        return 0u;
    }
    if (epvc_pvc_lookup(adapter_id, vpi, vci) != 0u) {
        return 0u;
    }
    for (i = 0u; i < EPVC_MAX_PVC_ENTRIES; i++) {
        if (!g_pvcs[i].in_use) {
            epvc_zero_bytes((uint8_t *)&g_pvcs[i], (uint32_t)sizeof(epvc_pvc_t));
            g_pvcs[i].in_use = 1u;
            g_pvcs[i].adapter_id = adapter_id;
            g_pvcs[i].vpi = vpi;
            g_pvcs[i].vci = vci;
            g_pvcs[i].encap = encap;
            g_pvcs[i].media_state = ad->media_state;
            epvc_init_encap_params(&g_pvcs[i]);
            ad->num_miniports++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t epvc_pvc_remove(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    epvc_adapter_t *ad;
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    ad = epvc_get_adapter(p->adapter_id);
    if (ad && ad->num_miniports > 0u) {
        ad->num_miniports--;
    }
    epvc_zero_bytes((uint8_t *)p, (uint32_t)sizeof(epvc_pvc_t));
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_pvc_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < EPVC_MAX_PVC_ENTRIES; i++) {
        if (g_pvcs[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t epvc_pvc_get_flags(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    return p ? p->hdr_state : 0u;
}

WASM_EXPORT uint32_t epvc_pvc_set_flags(uint32_t pvc_id, uint32_t mask) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return 0u;
    }
    p->hdr_state |= mask;
    return p->hdr_state;
}

WASM_EXPORT uint32_t epvc_pvc_clear_flags(uint32_t pvc_id, uint32_t mask) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return 0u;
    }
    p->hdr_state &= ~mask;
    return p->hdr_state;
}

/* CanMiniportIndicate(_M) from macros.h */
WASM_EXPORT uint32_t epvc_pvc_can_indicate(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return 0u;
    }
    return (p->hdr_state & fMP_MiniportInitialized) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t epvc_pvc_get_encap(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    return p ? p->encap : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t epvc_pvc_get_llc_len(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    return p ? p->llc_len : 0u;
}

WASM_EXPORT uint32_t epvc_pvc_get_min_pkt(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    return p ? p->min_acceptable_pkt : 0u;
}

WASM_EXPORT uint32_t epvc_pvc_get_max_pkt(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    return p ? p->max_acceptable_pkt : 0u;
}

WASM_EXPORT uint32_t epvc_pvc_set_packet_filter(uint32_t pvc_id, uint32_t filter) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    p->packet_filter = filter;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_pvc_set_mac(uint32_t pvc_id, uint32_t hi, uint32_t lo) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    epvc_store_mac(p->mac_eth, hi, lo);
    epvc_store_mac(p->mac_dest, hi, lo);
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_pvc_mcast_add(uint32_t pvc_id, uint32_t hi, uint32_t lo) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    uint8_t mac[ARP_802_ADDR_LENGTH];
    uint32_t i;
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    epvc_store_mac(mac, hi, lo);
    for (i = 0u; i < p->mcast_count; i++) {
        if (epvc_eq_bytes(p->mcast_addrs[i], mac, ARP_802_ADDR_LENGTH)) {
            return NDIS_STATUS_SUCCESS;
        }
    }
    if (p->mcast_count >= MCAST_LIST_SIZE) {
        return NDIS_STATUS_RESOURCES;
    }
    epvc_copy_bytes(p->mcast_addrs[p->mcast_count], mac, ARP_802_ADDR_LENGTH);
    p->mcast_count++;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_pvc_mcast_clear(uint32_t pvc_id) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    epvc_zero_bytes((uint8_t *)p->mcast_addrs, (uint32_t)sizeof(p->mcast_addrs));
    p->mcast_count = 0u;
    return NDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t epvc_pvc_vc_transition(uint32_t pvc_id, uint32_t event) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return NDIS_STATUS_INVALID_DATA;
    }
    switch (event) {
        case EPVC_EV_OPEN_AF_COMPLETE:
            p->hdr_state |= fMP_AddressFamilyOpened;
            p->hdr_state &= ~fMP_InfoAfClosed;
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_CLOSE_AF_COMPLETE:
            p->hdr_state &= ~fMP_AddressFamilyOpened;
            p->hdr_state |= fMP_InfoAfClosed;
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_CREATE_VC:
            p->hdr_state |= fMP_MiniportVcSetup;
            p->hdr_state &= ~fMP_InfoCallClosed;
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_DELETE_VC:
            p->hdr_state &= ~(fMP_MiniportVcSetup | fMP_MakeCallSucceeded);
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_MAKE_CALL_BEGIN:
            if ((p->hdr_state & fMP_MiniportVcSetup) == 0u) {
                return NDIS_STATUS_NOT_ACCEPTED;
            }
            p->hdr_state |= fMP_InfoMakingCall;
            p->hdr_state &= ~fMP_InfoCallClosed;
            return NDIS_STATUS_PENDING;

        case EPVC_EV_MAKE_CALL_COMPLETE:
            p->hdr_state &= ~fMP_InfoMakingCall;
            p->hdr_state |= fMP_MakeCallSucceeded;
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_MAKE_CALL_FAILED:
            p->hdr_state &= ~(fMP_InfoMakingCall | fMP_MakeCallSucceeded);
            p->hdr_state |= fMP_InfoCallClosed;
            return NDIS_STATUS_FAILURE;

        case EPVC_EV_CLOSE_CALL_BEGIN:
            p->hdr_state |= fMP_InfoClosingCall;
            return NDIS_STATUS_PENDING;

        case EPVC_EV_CLOSE_CALL_COMPLETE:
            p->hdr_state &= ~(fMP_InfoClosingCall | fMP_MakeCallSucceeded);
            p->hdr_state |= fMP_InfoCallClosed;
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_MINIPORT_INIT:
            p->hdr_state |= (fMP_DevInstanceInitialized | fMP_MiniportInitialized);
            p->hdr_state &= ~(fMP_InfoHalting | fMP_WaitingForHalt);
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_MINIPORT_HALT_BEGIN:
            p->hdr_state |= (fMP_InfoHalting | fMP_WaitingForHalt);
            p->hdr_state &= ~fMP_MiniportInitialized;
            return NDIS_STATUS_PENDING;

        case EPVC_EV_MINIPORT_HALT_DONE:
            p->hdr_state &= ~(fMP_InfoHalting | fMP_WaitingForHalt | fMP_DevInstanceInitialized | fMP_MiniportInitialized);
            return NDIS_STATUS_SUCCESS;

        case EPVC_EV_CANCEL_INSTANCE:
            p->hdr_state |= fMP_MiniportCancelInstance;
            p->hdr_state &= ~fMP_MiniportInitialized;
            return NDIS_STATUS_SUCCESS;

        default:
            return NDIS_STATUS_INVALID_DATA;
    }
}

/* --------------------------------------------------------------------------
 * LLC/SNAP encapsulation header build/parse over g_epvc_io_buf
 * -------------------------------------------------------------------------- */

WASM_EXPORT uint32_t epvc_build_encap(uint32_t pvc_id, uint32_t in_offset, uint32_t in_len, uint32_t out_offset) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    uint32_t payload_off;
    uint32_t payload_len;
    uint32_t total_len;
    uint32_t pad_len = 0u;
    const uint8_t *llc_hdr = 0;

    if (!p) {
        return 0u;
    }
    if (in_offset > EPVC_IO_BUF_SIZE || in_len > (EPVC_IO_BUF_SIZE - in_offset)) {
        p->encap_errors++;
        return 0u;
    }

    if (p->f_ip_encap) {
        if (in_len < MIN_ETHERNET_SIZE || in_len > EPVC_MAX_FRAME_SIZE) {
            p->encap_errors++;
            return 0u;
        }
        payload_off = in_offset + EPVC_ETH_HEADERSIZE;
        payload_len = in_len - EPVC_ETH_HEADERSIZE;
        if (p->f_add_llc) {
            llc_hdr = g_llc_snap_ipv4;
        }
    } else {
        if (in_len < EPVC_ETH_HEADERSIZE || in_len > EPVC_MAX_FRAME_SIZE) {
            p->encap_errors++;
            return 0u;
        }
        payload_off = in_offset;
        payload_len = in_len;
        if (payload_len < MINIMUM_ETHERNET_LENGTH) {
            pad_len = MINIMUM_ETHERNET_LENGTH - payload_len;
        }
        if (p->f_add_llc) {
            llc_hdr = g_llc_snap_ethernet;
        }
    }

    total_len = p->llc_len + payload_len + pad_len;
    if (out_offset > EPVC_IO_BUF_SIZE || total_len > (EPVC_IO_BUF_SIZE - out_offset)) {
        p->encap_errors++;
        return 0u;
    }

    /* Require non-overlapping output when out_offset != in_offset */
    if (out_offset < (in_offset + in_len) && (out_offset + total_len) > in_offset) {
        p->encap_errors++;
        return 0u;
    }

    if (p->f_add_llc && llc_hdr != 0) {
        epvc_copy_bytes(&g_epvc_io_buf[out_offset], llc_hdr, p->llc_len);
    }
    epvc_copy_bytes(&g_epvc_io_buf[out_offset + p->llc_len], &g_epvc_io_buf[payload_off], payload_len);
    if (pad_len > 0u) {
        epvc_zero_bytes(&g_epvc_io_buf[out_offset + p->llc_len + payload_len], pad_len);
        p->pad_count++;
    }

    p->frames_xmit_ok++;
    p->bytes_xmit += total_len;
    return total_len;
}

WASM_EXPORT uint32_t epvc_parse_encap(uint32_t pvc_id, uint32_t in_offset, uint32_t in_len, uint32_t out_offset) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    uint32_t payload_len;
    uint32_t out_len;
    const uint8_t *expected_llc = 0;

    if (!p) {
        return 0u;
    }
    if (in_offset > EPVC_IO_BUF_SIZE || in_len > (EPVC_IO_BUF_SIZE - in_offset)) {
        p->recv_dropped++;
        p->encap_errors++;
        return 0u;
    }
    if (in_len < p->min_acceptable_pkt || in_len > p->max_acceptable_pkt) {
        p->recv_dropped++;
        return 0u;
    }

    if (p->f_add_llc) {
        expected_llc = p->f_ip_encap ? g_llc_snap_ipv4 : g_llc_snap_ethernet;
        if (!epvc_eq_bytes(&g_epvc_io_buf[in_offset], expected_llc, p->llc_len)) {
            p->recv_dropped++;
            p->encap_errors++;
            return 0u;
        }
    }

    payload_len = in_len - p->llc_len;
    out_len = p->f_ip_encap ? (EPVC_ETH_HEADERSIZE + payload_len) : payload_len;

    if (out_offset > EPVC_IO_BUF_SIZE || out_len > (EPVC_IO_BUF_SIZE - out_offset)) {
        p->recv_dropped++;
        p->encap_errors++;
        return 0u;
    }
    if (out_offset < (in_offset + in_len) && (out_offset + out_len) > in_offset) {
        p->recv_dropped++;
        p->encap_errors++;
        return 0u;
    }

    if (p->f_ip_encap) {
        /* Synthesize 14-byte Ethernet header with EtherType IPv4 (0x0800) */
        epvc_copy_bytes(&g_epvc_io_buf[out_offset], p->mac_dest, ARP_802_ADDR_LENGTH);
        epvc_copy_bytes(&g_epvc_io_buf[out_offset + 6u], p->mac_eth, ARP_802_ADDR_LENGTH);
        g_epvc_io_buf[out_offset + 12u] = 0x08u;
        g_epvc_io_buf[out_offset + 13u] = 0x00u;
        epvc_copy_bytes(&g_epvc_io_buf[out_offset + EPVC_ETH_HEADERSIZE],
                        &g_epvc_io_buf[in_offset + p->llc_len],
                        payload_len);
    } else {
        epvc_copy_bytes(&g_epvc_io_buf[out_offset],
                        &g_epvc_io_buf[in_offset + p->llc_len],
                        payload_len);
    }

    p->frames_recv_ok++;
    p->bytes_recv += out_len;
    return out_len;
}

WASM_EXPORT uint32_t epvc_pvc_get_stat(uint32_t pvc_id, uint32_t which) {
    epvc_pvc_t *p = epvc_get_pvc(pvc_id);
    if (!p) {
        return 0u;
    }
    switch (which) {
        case 0u: return p->frames_xmit_ok;
        case 1u: return p->frames_recv_ok;
        case 2u: return p->recv_dropped;
        case 3u: return p->bytes_xmit;
        case 4u: return p->bytes_recv;
        case 5u: return p->encap_errors;
        case 6u: return p->pad_count;
        case 7u: return p->mcast_count;
        default: return 0u;
    }
}
