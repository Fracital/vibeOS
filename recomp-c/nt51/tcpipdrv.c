/*
 * Standalone freestanding C->WASM port of NT 5.1 TCP/IP driver (tcpip.sys)
 * address object table, ephemeral port allocator, and security filter helpers.
 *
 * Grounded in NT 5.1 XPSP1 sources under /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/tcp/:
 *   - addr.h    (AddrObj flags, signatures, MIN_USER_PORT, NETBT_SESSION_PORT, IS_PROMIS_AO)
 *   - addr.c    (ComputeAddrObjTableIndex, InitAddr table sizes 31/257, GetAddrObj,
 *                FindAddrObjWithPort, PortBitmapTcp/PortBitmapUdp, NextUserPort)
 *   - secfltr.c (3-level security filter DB: interface -> protocol -> 16-bucket value hash,
 *                DHCP_CLIENT_PORT=68, ADD/DELETE_VALUE_SECURITY_FILTER, ModifyProtocolEntry,
 *                IsPermittedSecurityFilter)
 *   - dgram.h   (dsr_signature, drr_signature, IP_PKTINFO=19, IPPROTO_IP=0, DGDeliverInfo flags)
 *
 * ABI: all exported functions take/return uint32_t only (no signext i8, no 64-bit ops).
 * Freestanding: no libc, no memcpy/memset, all large state is static.
 */

#include <stdint.h>

/* ---- Constants from addr.h ---- */
#define AO_SIGNATURE            0x20204F41u  /* 'AO  ' */
#define WILDCARD_PORT           0u
#define MIN_USER_PORT           1025u
#define DEFAULT_MAX_USER_PORT   5000u
#define MAX_PORT_NUMBER         65535u
#define NETBT_SESSION_PORT      139u

#define AO_DELETE_FLAG          0x0001u
#define AO_OPTIONS_FLAG         0x0002u
#define AO_SEND_FLAG            0x0004u
#define AO_XSUM_FLAG            0x0008u
#define AO_QUEUED_FLAG          0x0010u
#define AO_OOR_FLAG             0x0020u
#define AO_BUSY_FLAG            0x0040u
#define AO_VALID_FLAG           0x0080u
#define AO_DHCP_FLAG            0x0100u
#define AO_RAW_FLAG             0x0200u
#define AO_BROADCAST_FLAG       0x0400u
#define AO_CONNUDP_FLAG         0x0800u
#define AO_SHARE_FLAG           0x1000u
#define AO_PKTINFO_FLAG         0x2000u
#define AO_DEFERRED_FLAG        0x4000u
#define AO_PENDING_MASK         (AO_DELETE_FLAG | AO_OPTIONS_FLAG | AO_SEND_FLAG)

#define AMA_VALID_FLAG          0x01u

/* ---- Constants from addr.c ---- */
#define AO_TABLE_SIZE_WORKSTATION   31u
#define AO_TABLE_SIZE_SERVER        257u
#define MAX_ADDR_OBJS               256u
#define PORT_BITMAP_WORDS           2048u    /* (1 << 16) / 32 */
#define INVALID_INDEX               0xFFFFFFFFu

/* ---- Constants from secfltr.c ---- */
#define DHCP_CLIENT_PORT                68u
#define ADD_VALUE_SECURITY_FILTER       0u
#define DELETE_VALUE_SECURITY_FILTER    1u
#define VALUE_ENTRY_HASH_SIZE           16u
#define VALUE_ENTRY_HASH(v)             ((v) % VALUE_ENTRY_HASH_SIZE)

#define MAX_SEC_INTERFACES      8u
#define MAX_SEC_PROTOS          24u
#define MAX_SEC_VALUES          128u

/* Standard IP protocol numbers */
#define IPPROTO_IP              0u   /* dgram.h */
#define PROTOCOL_TCP            6u
#define PROTOCOL_UDP            17u

/* ---- Constants from dgram.h ---- */
#define DSR_SIGNATURE           0x20525338u
#define DRR_SIGNATURE           0x20525238u
#define IP_PKTINFO              19u
#define DG_NEED_CHECKSUM        0x1u
#define DG_IS_BCAST             0x2u
#define DG_SRC_LOCAL            0x4u

/* Status codes matching secfltr.c semantics */
#define SF_STATUS_SUCCESS           0u
#define SF_STATUS_INVALID_PARAMETER 1u
#define SF_STATUS_ADDR_INVALID      2u
#define SF_STATUS_NO_RESOURCES      3u

/* Stat IDs */
#define STAT_AO_LOOKUPS         0u
#define STAT_AO_HITS            1u
#define STAT_AO_MISSES          2u
#define STAT_AO_INSERTS         3u
#define STAT_AO_REMOVES         4u
#define STAT_AO_ACTIVE          5u
#define STAT_UDP_ADDRS          6u
#define STAT_PORT_ALLOCS        7u
#define STAT_PORT_FREES         8u
#define STAT_PORT_FAILS         9u
#define STAT_SEC_CHECKS         10u
#define STAT_SEC_ALLOWS         11u
#define STAT_SEC_DENIES         12u
#define STAT_SEC_ENABLED        13u
#define STAT_AO_TABLE_SIZE      14u
#define STAT_NEXT_USER_PORT     15u
#define STAT_MAX_USER_PORT      16u
#define STAT_COUNT              17u

/* ---- Static structures ---- */

typedef struct {
    uint32_t next;
    uint32_t flags;
    uint32_t addr;          /* IPAddr (network byte order) */
    uint32_t port;          /* Local port (uint16 range) */
    uint32_t prot;          /* Protocol (uint8 range) */
    uint32_t usecnt;
    uint32_t bindindex;
    uint32_t promis_bits;   /* bit0=rcvall, bit1=rcvall_mcast, bit2=absorb_rtralert */
    uint32_t owningpid;
    uint32_t in_use;
} AoSlot;

typedef struct {
    uint32_t next;
    uint32_t value;
    uint32_t in_use;
} SecValueSlot;

typedef struct {
    uint32_t next;
    uint32_t protocol;
    uint32_t accept_all;
    uint32_t buckets[VALUE_ENTRY_HASH_SIZE];
    uint32_t in_use;
} SecProtoSlot;

typedef struct {
    uint32_t next;
    uint32_t address;       /* IPAddr (network byte order) */
    uint32_t proto_head;
    uint32_t in_use;
} SecIfaceSlot;

static uint32_t g_initialized = 0u;
static uint32_t g_ao_table_size = AO_TABLE_SIZE_WORKSTATION;
static uint32_t g_ao_table[AO_TABLE_SIZE_SERVER];
static AoSlot   g_ao_pool[MAX_ADDR_OBJS];
static uint32_t g_last_ao = INVALID_INDEX;

static uint32_t g_next_user_port = MIN_USER_PORT;
static uint32_t g_max_user_port = DEFAULT_MAX_USER_PORT;
static uint32_t g_port_bitmap_tcp[PORT_BITMAP_WORDS];
static uint32_t g_port_bitmap_udp[PORT_BITMAP_WORDS];

static uint32_t     g_sec_enabled = 0u;
static uint32_t     g_sec_iface_head = INVALID_INDEX;
static SecIfaceSlot g_sec_ifaces[MAX_SEC_INTERFACES];
static SecProtoSlot g_sec_protos[MAX_SEC_PROTOS];
static SecValueSlot g_sec_values[MAX_SEC_VALUES];

static uint32_t g_stats[STAT_COUNT];

/* Prevent clang -O2 from turning zeroing loops into libc memset calls. */
static void zero_u32_array(uint32_t *dst, uint32_t count) {
    volatile uint32_t *p = (volatile uint32_t *)dst;
    uint32_t i;
    for (i = 0u; i < count; i++) {
        p[i] = 0u;
    }
}

static void fill_u32_array(uint32_t *dst, uint32_t count, uint32_t val) {
    volatile uint32_t *p = (volatile uint32_t *)dst;
    uint32_t i;
    for (i = 0u; i < count; i++) {
        p[i] = val;
    }
}

static uint32_t is_loopback_addr(uint32_t addr_nbo) {
    /* On little-endian x86/wasm, 127.x.x.x in network byte order has 0x7F in low byte. */
    return ((addr_nbo & 0xFFu) == 127u) ? 1u : 0u;
}

/* ComputeAddrObjTableIndex from addr.c */
static uint32_t compute_ao_index(uint32_t addr, uint32_t port, uint32_t prot) {
    return (addr + (((prot & 0xFFu) << 16) | (port & 0xFFFFu))) % g_ao_table_size;
}

static uint32_t *get_port_bitmap(uint32_t prot) {
    if (prot == PROTOCOL_TCP) {
        return g_port_bitmap_tcp;
    }
    if (prot == PROTOCOL_UDP) {
        return g_port_bitmap_udp;
    }
    return 0;
}

static uint32_t bitmap_test(uint32_t *bm, uint32_t port) {
    uint32_t word = (port >> 5) & (PORT_BITMAP_WORDS - 1u);
    uint32_t bit = 1u << (port & 31u);
    return (bm[word] & bit) ? 1u : 0u;
}

static void bitmap_set(uint32_t *bm, uint32_t port) {
    uint32_t word = (port >> 5) & (PORT_BITMAP_WORDS - 1u);
    uint32_t bit = 1u << (port & 31u);
    bm[word] |= bit;
}

static void bitmap_clear(uint32_t *bm, uint32_t port) {
    uint32_t word = (port >> 5) & (PORT_BITMAP_WORDS - 1u);
    uint32_t bit = 1u << (port & 31u);
    bm[word] &= ~bit;
}

static void clear_sec_proto_values(uint32_t p_idx) {
    uint32_t b;
    for (b = 0u; b < VALUE_ENTRY_HASH_SIZE; b++) {
        uint32_t v_idx = g_sec_protos[p_idx].buckets[b];
        while (v_idx != INVALID_INDEX) {
            uint32_t next = g_sec_values[v_idx].next;
            g_sec_values[v_idx].in_use = 0u;
            g_sec_values[v_idx].next = INVALID_INDEX;
            g_sec_values[v_idx].value = 0u;
            v_idx = next;
        }
        g_sec_protos[p_idx].buckets[b] = INVALID_INDEX;
    }
}

static uint32_t find_sec_iface(uint32_t iface_addr) {
    uint32_t idx = g_sec_iface_head;
    while (idx != INVALID_INDEX) {
        if (g_sec_ifaces[idx].address == iface_addr) {
            return idx;
        }
        idx = g_sec_ifaces[idx].next;
    }
    return INVALID_INDEX;
}

static uint32_t find_sec_proto(uint32_t i_idx, uint32_t prot) {
    uint32_t idx = g_sec_ifaces[i_idx].proto_head;
    while (idx != INVALID_INDEX) {
        if (g_sec_protos[idx].protocol == prot) {
            return idx;
        }
        idx = g_sec_protos[idx].next;
    }
    return INVALID_INDEX;
}

static uint32_t find_sec_value(uint32_t p_idx, uint32_t val, uint32_t *out_prev) {
    uint32_t bucket = VALUE_ENTRY_HASH(val);
    uint32_t prev = INVALID_INDEX;
    uint32_t cur = g_sec_protos[p_idx].buckets[bucket];
    while (cur != INVALID_INDEX) {
        if (g_sec_values[cur].value == val) {
            if (out_prev) {
                *out_prev = prev;
            }
            return cur;
        }
        prev = cur;
        cur = g_sec_values[cur].next;
    }
    if (out_prev) {
        *out_prev = INVALID_INDEX;
    }
    return INVALID_INDEX;
}

static uint32_t alloc_sec_iface(void) {
    uint32_t i;
    for (i = 0u; i < MAX_SEC_INTERFACES; i++) {
        if (!g_sec_ifaces[i].in_use) {
            g_sec_ifaces[i].in_use = 1u;
            g_sec_ifaces[i].next = INVALID_INDEX;
            g_sec_ifaces[i].address = 0u;
            g_sec_ifaces[i].proto_head = INVALID_INDEX;
            return i;
        }
    }
    return INVALID_INDEX;
}

static uint32_t alloc_sec_proto(void) {
    uint32_t i;
    for (i = 0u; i < MAX_SEC_PROTOS; i++) {
        if (!g_sec_protos[i].in_use) {
            g_sec_protos[i].in_use = 1u;
            g_sec_protos[i].next = INVALID_INDEX;
            g_sec_protos[i].protocol = 0u;
            g_sec_protos[i].accept_all = 0u;
            fill_u32_array(g_sec_protos[i].buckets, VALUE_ENTRY_HASH_SIZE, INVALID_INDEX);
            return i;
        }
    }
    return INVALID_INDEX;
}

static uint32_t alloc_sec_value(void) {
    uint32_t i;
    for (i = 0u; i < MAX_SEC_VALUES; i++) {
        if (!g_sec_values[i].in_use) {
            g_sec_values[i].in_use = 1u;
            g_sec_values[i].next = INVALID_INDEX;
            g_sec_values[i].value = 0u;
            return i;
        }
    }
    return INVALID_INDEX;
}

static uint32_t modify_sec_proto(uint32_t op, uint32_t p_idx, uint32_t val) {
    if (val == 0u) {
        g_sec_protos[p_idx].accept_all = (op == ADD_VALUE_SECURITY_FILTER) ? 1u : 0u;
        clear_sec_proto_values(p_idx);
        return SF_STATUS_SUCCESS;
    }

    uint32_t prev = INVALID_INDEX;
    uint32_t v_idx = find_sec_value(p_idx, val, &prev);
    uint32_t bucket = VALUE_ENTRY_HASH(val);

    if (op == ADD_VALUE_SECURITY_FILTER) {
        if (v_idx == INVALID_INDEX) {
            v_idx = alloc_sec_value();
            if (v_idx == INVALID_INDEX) {
                return SF_STATUS_NO_RESOURCES;
            }
            g_sec_values[v_idx].value = val;
            g_sec_values[v_idx].next = g_sec_protos[p_idx].buckets[bucket];
            g_sec_protos[p_idx].buckets[bucket] = v_idx;
            g_sec_protos[p_idx].accept_all = 0u;
        }
    } else {
        if (v_idx != INVALID_INDEX) {
            if (prev == INVALID_INDEX) {
                g_sec_protos[p_idx].buckets[bucket] = g_sec_values[v_idx].next;
            } else {
                g_sec_values[prev].next = g_sec_values[v_idx].next;
            }
            g_sec_values[v_idx].in_use = 0u;
            g_sec_values[v_idx].next = INVALID_INDEX;
            g_sec_values[v_idx].value = 0u;
        }
    }
    return SF_STATUS_SUCCESS;
}

static uint32_t modify_sec_iface(uint32_t op, uint32_t i_idx, uint32_t prot, uint32_t val) {
    if (prot == 0u) {
        uint32_t ret = SF_STATUS_SUCCESS;
        uint32_t p_idx = g_sec_ifaces[i_idx].proto_head;
        while (p_idx != INVALID_INDEX) {
            uint32_t st = modify_sec_proto(op, p_idx, val);
            if (st != SF_STATUS_SUCCESS) {
                ret = st;
            }
            p_idx = g_sec_protos[p_idx].next;
        }
        return ret;
    }

    uint32_t p_idx = find_sec_proto(i_idx, prot);
    if (p_idx == INVALID_INDEX) {
        return SF_STATUS_INVALID_PARAMETER;
    }
    return modify_sec_proto(op, p_idx, val);
}

static uint32_t modify_sec_filter(uint32_t op, uint32_t iface_addr, uint32_t prot, uint32_t val) {
    if (iface_addr == 0u) {
        uint32_t ret = SF_STATUS_SUCCESS;
        uint32_t i_idx = g_sec_iface_head;
        while (i_idx != INVALID_INDEX) {
            uint32_t st = modify_sec_iface(op, i_idx, prot, val);
            if (st != SF_STATUS_SUCCESS) {
                ret = st;
            }
            i_idx = g_sec_ifaces[i_idx].next;
        }
        return ret;
    }

    uint32_t i_idx = find_sec_iface(iface_addr);
    if (i_idx == INVALID_INDEX) {
        return SF_STATUS_ADDR_INVALID;
    }
    return modify_sec_iface(op, i_idx, prot, val);
}

/* ---- Exported API ---- */
#define WASM_EXPORT __attribute__((visibility("default")))

WASM_EXPORT uint32_t tcpipdrv_reset(uint32_t is_server) {
    uint32_t i;

    g_ao_table_size = is_server ? AO_TABLE_SIZE_SERVER : AO_TABLE_SIZE_WORKSTATION;
    fill_u32_array(g_ao_table, AO_TABLE_SIZE_SERVER, INVALID_INDEX);
    for (i = 0u; i < MAX_ADDR_OBJS; i++) {
        g_ao_pool[i].next = INVALID_INDEX;
        g_ao_pool[i].flags = 0u;
        g_ao_pool[i].addr = 0u;
        g_ao_pool[i].port = 0u;
        g_ao_pool[i].prot = 0u;
        g_ao_pool[i].usecnt = 0u;
        g_ao_pool[i].bindindex = 0u;
        g_ao_pool[i].promis_bits = 0u;
        g_ao_pool[i].owningpid = 0u;
        g_ao_pool[i].in_use = 0u;
    }
    g_last_ao = INVALID_INDEX;

    g_next_user_port = MIN_USER_PORT;
    g_max_user_port = DEFAULT_MAX_USER_PORT;
    zero_u32_array(g_port_bitmap_tcp, PORT_BITMAP_WORDS);
    zero_u32_array(g_port_bitmap_udp, PORT_BITMAP_WORDS);

    g_sec_enabled = 0u;
    g_sec_iface_head = INVALID_INDEX;
    for (i = 0u; i < MAX_SEC_INTERFACES; i++) {
        g_sec_ifaces[i].in_use = 0u;
        g_sec_ifaces[i].next = INVALID_INDEX;
        g_sec_ifaces[i].address = 0u;
        g_sec_ifaces[i].proto_head = INVALID_INDEX;
    }
    for (i = 0u; i < MAX_SEC_PROTOS; i++) {
        g_sec_protos[i].in_use = 0u;
        g_sec_protos[i].next = INVALID_INDEX;
        g_sec_protos[i].protocol = 0u;
        g_sec_protos[i].accept_all = 0u;
        fill_u32_array(g_sec_protos[i].buckets, VALUE_ENTRY_HASH_SIZE, INVALID_INDEX);
    }
    for (i = 0u; i < MAX_SEC_VALUES; i++) {
        g_sec_values[i].in_use = 0u;
        g_sec_values[i].next = INVALID_INDEX;
        g_sec_values[i].value = 0u;
    }

    zero_u32_array(g_stats, STAT_COUNT);
    g_initialized = 1u;
    return g_ao_table_size;
}

static void ensure_init(void) {
    if (!g_initialized) {
        tcpipdrv_reset(0u);
    }
}

WASM_EXPORT uint32_t tcpipdrv_get_signature(uint32_t kind) {
    if (kind == 0u) return AO_SIGNATURE;
    if (kind == 1u) return DSR_SIGNATURE;
    if (kind == 2u) return DRR_SIGNATURE;
    if (kind == 3u) return IP_PKTINFO;
    if (kind == 4u) return NETBT_SESSION_PORT;
    if (kind == 5u) return DHCP_CLIENT_PORT;
    if (kind == 6u) return MIN_USER_PORT;
    return 0u;
}

WASM_EXPORT uint32_t tcpipdrv_ao_hash(uint32_t addr, uint32_t port, uint32_t prot) {
    ensure_init();
    return compute_ao_index(addr, port, prot);
}

/* Inserts an AddrObj into the bucket sorted by ascending slot index (addr.c InsertAddrObj). */
WASM_EXPORT uint32_t tcpipdrv_ao_insert(uint32_t addr, uint32_t port, uint32_t prot, uint32_t flags, uint32_t owningpid) {
    ensure_init();
    uint32_t slot = INVALID_INDEX;
    uint32_t i;

    for (i = 0u; i < MAX_ADDR_OBJS; i++) {
        if (!g_ao_pool[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == INVALID_INDEX) {
        return INVALID_INDEX;
    }

    g_ao_pool[slot].in_use = 1u;
    g_ao_pool[slot].addr = addr;
    g_ao_pool[slot].port = port & 0xFFFFu;
    g_ao_pool[slot].prot = prot & 0xFFu;
    g_ao_pool[slot].flags = flags | AO_VALID_FLAG;
    g_ao_pool[slot].usecnt = 1u;
    g_ao_pool[slot].bindindex = 0u;
    g_ao_pool[slot].promis_bits = 0u;
    g_ao_pool[slot].owningpid = owningpid;

    uint32_t bucket = compute_ao_index(addr, port, prot);
    uint32_t prev = INVALID_INDEX;
    uint32_t cur = g_ao_table[bucket];
    while (cur != INVALID_INDEX && slot > cur) {
        prev = cur;
        cur = g_ao_pool[cur].next;
    }
    g_ao_pool[slot].next = cur;
    if (prev == INVALID_INDEX) {
        g_ao_table[bucket] = slot;
    } else {
        g_ao_pool[prev].next = slot;
    }

    g_stats[STAT_AO_INSERTS]++;
    g_stats[STAT_AO_ACTIVE]++;
    if ((prot & 0xFFu) == PROTOCOL_UDP) {
        g_stats[STAT_UDP_ADDRS]++;
    }
    return slot;
}

WASM_EXPORT uint32_t tcpipdrv_ao_remove(uint32_t slot) {
    ensure_init();
    if (slot >= MAX_ADDR_OBJS || !g_ao_pool[slot].in_use) {
        return 0u;
    }

    uint32_t bucket = compute_ao_index(g_ao_pool[slot].addr, g_ao_pool[slot].port, g_ao_pool[slot].prot);
    uint32_t prev = INVALID_INDEX;
    uint32_t cur = g_ao_table[bucket];
    while (cur != INVALID_INDEX) {
        if (cur == slot) {
            if (prev == INVALID_INDEX) {
                g_ao_table[bucket] = g_ao_pool[cur].next;
            } else {
                g_ao_pool[prev].next = g_ao_pool[cur].next;
            }
            if (g_ao_pool[cur].prot == PROTOCOL_UDP && g_stats[STAT_UDP_ADDRS] > 0u) {
                g_stats[STAT_UDP_ADDRS]--;
            }
            if (g_last_ao == cur) {
                g_last_ao = INVALID_INDEX;
            }
            g_ao_pool[cur].in_use = 0u;
            g_ao_pool[cur].flags = 0u;
            g_ao_pool[cur].next = INVALID_INDEX;
            g_stats[STAT_AO_REMOVES]++;
            if (g_stats[STAT_AO_ACTIVE] > 0u) {
                g_stats[STAT_AO_ACTIVE]--;
            }
            return 1u;
        }
        prev = cur;
        cur = g_ao_pool[cur].next;
    }
    return 0u;
}

/* Matches GetAddrObj from addr.c: exact local addr first, then wildcard NULL_IP_ADDR (0). */
WASM_EXPORT uint32_t tcpipdrv_ao_lookup(uint32_t local_addr, uint32_t local_port, uint32_t prot, uint32_t previous_slot) {
    ensure_init();
    uint32_t port = local_port & 0xFFFFu;
    uint32_t p = prot & 0xFFu;
    uint32_t search_addr = local_addr;
    uint32_t prev = previous_slot;

    g_stats[STAT_AO_LOOKUPS]++;

    for (;;) {
        uint32_t bucket = compute_ao_index(search_addr, port, p);
        uint32_t cur = g_ao_table[bucket];
        while (cur != INVALID_INDEX) {
            uint32_t after_prev = (prev == INVALID_INDEX) || (cur > prev);
            if (after_prev && g_ao_pool[cur].in_use && (g_ao_pool[cur].flags & AO_VALID_FLAG)) {
                if (!(g_ao_pool[cur].flags & AO_RAW_FLAG)) {
                    if (g_ao_pool[cur].addr == search_addr &&
                        g_ao_pool[cur].port == port &&
                        g_ao_pool[cur].prot == p) {
                        g_last_ao = cur;
                        g_stats[STAT_AO_HITS]++;
                        return cur;
                    }
                } else if (p != PROTOCOL_UDP && p != PROTOCOL_TCP) {
                    if (g_ao_pool[cur].addr == search_addr &&
                        (g_ao_pool[cur].prot == p || g_ao_pool[cur].prot == 0u)) {
                        g_last_ao = cur;
                        g_stats[STAT_AO_HITS]++;
                        return cur;
                    }
                }
            }
            cur = g_ao_pool[cur].next;
        }
        if (search_addr != 0u) {
            search_addr = 0u;
            prev = INVALID_INDEX;
        } else {
            g_stats[STAT_AO_MISSES]++;
            return INVALID_INDEX;
        }
    }
}

WASM_EXPORT uint32_t tcpipdrv_ao_find_by_port(uint32_t port) {
    ensure_init();
    uint32_t target = port & 0xFFFFu;
    uint32_t i;
    for (i = 0u; i < g_ao_table_size; i++) {
        uint32_t cur = g_ao_table[i];
        while (cur != INVALID_INDEX) {
            if (g_ao_pool[cur].in_use && g_ao_pool[cur].port == target) {
                return cur;
            }
            cur = g_ao_pool[cur].next;
        }
    }
    return INVALID_INDEX;
}

WASM_EXPORT uint32_t tcpipdrv_ao_get_flags(uint32_t slot) {
    if (slot >= MAX_ADDR_OBJS || !g_ao_pool[slot].in_use) {
        return 0u;
    }
    return g_ao_pool[slot].flags;
}

WASM_EXPORT uint32_t tcpipdrv_ao_set_flags(uint32_t slot, uint32_t set_mask, uint32_t clear_mask) {
    if (slot >= MAX_ADDR_OBJS || !g_ao_pool[slot].in_use) {
        return 0u;
    }
    g_ao_pool[slot].flags = (g_ao_pool[slot].flags | set_mask) & ~clear_mask;
    return g_ao_pool[slot].flags;
}

WASM_EXPORT uint32_t tcpipdrv_ao_is_pending(uint32_t slot) {
    if (slot >= MAX_ADDR_OBJS || !g_ao_pool[slot].in_use) {
        return 0u;
    }
    return (g_ao_pool[slot].flags & AO_PENDING_MASK) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcpipdrv_ao_set_promis(uint32_t slot, uint32_t promis_bits) {
    if (slot >= MAX_ADDR_OBJS || !g_ao_pool[slot].in_use) {
        return 0u;
    }
    g_ao_pool[slot].promis_bits = promis_bits & 0x7u;
    return g_ao_pool[slot].promis_bits ? 1u : 0u;
}

WASM_EXPORT uint32_t tcpipdrv_set_max_user_port(uint32_t max_port) {
    ensure_init();
    if (max_port < MIN_USER_PORT || max_port > MAX_PORT_NUMBER) {
        return 0u;
    }
    g_max_user_port = max_port;
    if (g_next_user_port > g_max_user_port) {
        g_next_user_port = MIN_USER_PORT;
    }
    return g_max_user_port;
}

/* Ephemeral port allocator backed by PortBitmapTcp/PortBitmapUdp and NextUserPort (addr.c). */
WASM_EXPORT uint32_t tcpipdrv_port_alloc(uint32_t prot, uint32_t requested_port) {
    ensure_init();
    uint32_t *bm = get_port_bitmap(prot & 0xFFu);
    if (!bm) {
        g_stats[STAT_PORT_FAILS]++;
        return 0u;
    }

    if (requested_port != WILDCARD_PORT) {
        uint32_t p = requested_port & 0xFFFFu;
        if (bitmap_test(bm, p)) {
            g_stats[STAT_PORT_FAILS]++;
            return 0u;
        }
        bitmap_set(bm, p);
        g_stats[STAT_PORT_ALLOCS]++;
        return p;
    }

    uint32_t span = g_max_user_port - MIN_USER_PORT + 1u;
    uint32_t i;
    for (i = 0u; i < span; i++) {
        uint32_t candidate = g_next_user_port;
        g_next_user_port++;
        if (g_next_user_port > g_max_user_port) {
            g_next_user_port = MIN_USER_PORT;
        }
        if (!bitmap_test(bm, candidate)) {
            bitmap_set(bm, candidate);
            g_stats[STAT_PORT_ALLOCS]++;
            return candidate;
        }
    }

    g_stats[STAT_PORT_FAILS]++;
    return 0u;
}

WASM_EXPORT uint32_t tcpipdrv_port_free(uint32_t prot, uint32_t port) {
    ensure_init();
    uint32_t *bm = get_port_bitmap(prot & 0xFFu);
    uint32_t p = port & 0xFFFFu;
    if (!bm || p == 0u || !bitmap_test(bm, p)) {
        return 0u;
    }
    bitmap_clear(bm, p);
    g_stats[STAT_PORT_FREES]++;
    return 1u;
}

WASM_EXPORT uint32_t tcpipdrv_port_is_in_use(uint32_t prot, uint32_t port) {
    ensure_init();
    uint32_t *bm = get_port_bitmap(prot & 0xFFu);
    if (!bm) {
        return 0u;
    }
    return bitmap_test(bm, port & 0xFFFFu);
}

/* ---- Security filter API (secfltr.c) ---- */

WASM_EXPORT uint32_t tcpipdrv_secfltr_enable(uint32_t enabled) {
    ensure_init();
    g_sec_enabled = enabled ? 1u : 0u;
    return g_sec_enabled;
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_is_enabled(void) {
    ensure_init();
    return g_sec_enabled;
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_add_protocol(uint32_t iface_addr, uint32_t prot) {
    ensure_init();
    if (iface_addr == 0u || is_loopback_addr(iface_addr)) {
        return SF_STATUS_ADDR_INVALID;
    }
    if (prot == 0u || prot > 0xFFu) {
        return SF_STATUS_INVALID_PARAMETER;
    }

    uint32_t i_idx = find_sec_iface(iface_addr);
    if (i_idx == INVALID_INDEX) {
        i_idx = alloc_sec_iface();
        if (i_idx == INVALID_INDEX) {
            return SF_STATUS_NO_RESOURCES;
        }
        uint32_t p_idx = alloc_sec_proto();
        if (p_idx == INVALID_INDEX) {
            g_sec_ifaces[i_idx].in_use = 0u;
            return SF_STATUS_NO_RESOURCES;
        }
        g_sec_ifaces[i_idx].address = iface_addr;
        g_sec_ifaces[i_idx].next = g_sec_iface_head;
        g_sec_iface_head = i_idx;

        g_sec_protos[p_idx].protocol = prot;
        g_sec_protos[p_idx].accept_all = 0u;
        g_sec_protos[p_idx].next = INVALID_INDEX;
        g_sec_ifaces[i_idx].proto_head = p_idx;
        return SF_STATUS_SUCCESS;
    }

    if (find_sec_proto(i_idx, prot) == INVALID_INDEX) {
        uint32_t p_idx = alloc_sec_proto();
        if (p_idx == INVALID_INDEX) {
            return SF_STATUS_NO_RESOURCES;
        }
        g_sec_protos[p_idx].protocol = prot;
        g_sec_protos[p_idx].accept_all = 0u;
        g_sec_protos[p_idx].next = g_sec_ifaces[i_idx].proto_head;
        g_sec_ifaces[i_idx].proto_head = p_idx;
    }
    return SF_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_del_protocol(uint32_t iface_addr, uint32_t prot) {
    ensure_init();
    uint32_t prev_i = INVALID_INDEX;
    uint32_t i_idx = g_sec_iface_head;
    while (i_idx != INVALID_INDEX) {
        if (g_sec_ifaces[i_idx].address == iface_addr) {
            break;
        }
        prev_i = i_idx;
        i_idx = g_sec_ifaces[i_idx].next;
    }
    if (i_idx == INVALID_INDEX) {
        return SF_STATUS_ADDR_INVALID;
    }

    uint32_t prev_p = INVALID_INDEX;
    uint32_t p_idx = g_sec_ifaces[i_idx].proto_head;
    while (p_idx != INVALID_INDEX) {
        if (g_sec_protos[p_idx].protocol == prot) {
            break;
        }
        prev_p = p_idx;
        p_idx = g_sec_protos[p_idx].next;
    }
    if (p_idx == INVALID_INDEX) {
        return SF_STATUS_INVALID_PARAMETER;
    }

    if (prev_p == INVALID_INDEX) {
        g_sec_ifaces[i_idx].proto_head = g_sec_protos[p_idx].next;
    } else {
        g_sec_protos[prev_p].next = g_sec_protos[p_idx].next;
    }
    clear_sec_proto_values(p_idx);
    g_sec_protos[p_idx].in_use = 0u;
    g_sec_protos[p_idx].next = INVALID_INDEX;

    if (g_sec_ifaces[i_idx].proto_head == INVALID_INDEX) {
        if (prev_i == INVALID_INDEX) {
            g_sec_iface_head = g_sec_ifaces[i_idx].next;
        } else {
            g_sec_ifaces[prev_i].next = g_sec_ifaces[i_idx].next;
        }
        g_sec_ifaces[i_idx].in_use = 0u;
        g_sec_ifaces[i_idx].next = INVALID_INDEX;
    }
    return SF_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_add_value(uint32_t iface_addr, uint32_t prot, uint32_t val) {
    ensure_init();
    return modify_sec_filter(ADD_VALUE_SECURITY_FILTER, iface_addr, prot, val);
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_del_value(uint32_t iface_addr, uint32_t prot, uint32_t val) {
    ensure_init();
    return modify_sec_filter(DELETE_VALUE_SECURITY_FILTER, iface_addr, prot, val);
}

/* Matches IsPermittedSecurityFilter in secfltr.c */
WASM_EXPORT uint32_t tcpipdrv_secfltr_is_permitted(uint32_t iface_addr, uint32_t is_dhcp_iface, uint32_t prot, uint32_t filter_value) {
    ensure_init();
    g_stats[STAT_SEC_CHECKS]++;

    if (!g_sec_enabled) {
        g_stats[STAT_SEC_ALLOWS]++;
        return 1u;
    }

    uint32_t i_idx = find_sec_iface(iface_addr);
    if (i_idx != INVALID_INDEX) {
        uint32_t p_idx = find_sec_proto(i_idx, prot & 0xFFu);
        if (p_idx != INVALID_INDEX) {
            if (g_sec_protos[p_idx].accept_all) {
                g_stats[STAT_SEC_ALLOWS]++;
                return 1u;
            }
            if (find_sec_value(p_idx, filter_value, 0) != INVALID_INDEX) {
                g_stats[STAT_SEC_ALLOWS]++;
                return 1u;
            }
            g_stats[STAT_SEC_DENIES]++;
            return 0u;
        }
        g_stats[STAT_SEC_DENIES]++;
        return 0u;
    }

    if (is_loopback_addr(iface_addr)) {
        g_stats[STAT_SEC_ALLOWS]++;
        return 1u;
    }

    if ((prot & 0xFFu) == PROTOCOL_UDP && filter_value == DHCP_CLIENT_PORT && is_dhcp_iface) {
        g_stats[STAT_SEC_ALLOWS]++;
        return 1u;
    }

    g_stats[STAT_SEC_DENIES]++;
    return 0u;
}

WASM_EXPORT uint32_t tcpipdrv_secfltr_count(void) {
    ensure_init();
    uint32_t count = 0u;
    uint32_t i_idx = g_sec_iface_head;
    while (i_idx != INVALID_INDEX) {
        uint32_t p_idx = g_sec_ifaces[i_idx].proto_head;
        while (p_idx != INVALID_INDEX) {
            if (g_sec_protos[p_idx].accept_all) {
                count++;
            } else {
                uint32_t b;
                for (b = 0u; b < VALUE_ENTRY_HASH_SIZE; b++) {
                    uint32_t v_idx = g_sec_protos[p_idx].buckets[b];
                    while (v_idx != INVALID_INDEX) {
                        count++;
                        v_idx = g_sec_values[v_idx].next;
                    }
                }
            }
            p_idx = g_sec_protos[p_idx].next;
        }
        i_idx = g_sec_ifaces[i_idx].next;
    }
    return count;
}

WASM_EXPORT uint32_t tcpipdrv_get_stat(uint32_t stat_id) {
    ensure_init();
    switch (stat_id) {
        case STAT_SEC_ENABLED:    return g_sec_enabled;
        case STAT_AO_TABLE_SIZE:  return g_ao_table_size;
        case STAT_NEXT_USER_PORT: return g_next_user_port;
        case STAT_MAX_USER_PORT:  return g_max_user_port;
        default:
            if (stat_id < STAT_COUNT) {
                return g_stats[stat_id];
            }
            return 0u;
    }
}
