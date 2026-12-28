/*
 * NT 5.1 Cluster Runtime Library (clusrtl.dll) standalone freestanding C port.
 *
 * Derived from NT 5.1 XPSP1 sources under:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clusrtl/
 *     hash.c    - ClRtlInitializeHash / InsertTailHash / GetEntryHash / RemoveEntryHash
 *     queue.c   - ClRtlInitializeQueue / DeleteQueue / RundownQueue / InsertTailQueue / RemoveHeadQueue
 *     bufpool.c - ClRtlCreateBufferPool / DestroyBufferPool / AllocateBuffer / FreeBuffer
 *     ipaddr.c  - ICMP ping parameters (ICMP_TTL, ICMP_TOS, ICMP_TIMEOUT, ICMP_TRY_COUNT)
 *     tcpcfg.c  - ClRtlIsValidTcpipAddress / SubnetMask / AddressAndSubnetMask
 *     netname.c - ClRtlIsNetNameValid / MsgFmtNcbName (NCBNAMSZ=16, MAX_COMPUTERNAME_LENGTH=15)
 *     oscheck.c - ClRtlIsOSValid / ClRtlIsOSTypeValid / ClRtlGetDefaultNodeLimit / ClRtlGetSuiteType
 *     clusrtl.c - Failure retry intervals and log file size defaults
 *     clusrtlp.h / ../inc/clusrtl.h - MAX_CL_HASH, CLRTL_MAX_POOL_BUFFERS, CLRTL_NAME_STATUS
 *
 * No heap, no libc, no 64-bit multiplies, no struct-copy memset/memcpy emission.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* Error codes from winerror.h / clusrtl */
#define ERROR_SUCCESS                  0U
#define ERROR_INVALID_HANDLE           6U
#define ERROR_NOT_ENOUGH_MEMORY        8U
#define ERROR_INVALID_PARAMETER        87U
#define WAIT_TIMEOUT                   258U
#define ERROR_CLUSTER_WRONG_OS_VERSION 5899U

/* Hash table constants from inc/clusrtl.h */
#define MAX_CL_HASH         16U
#define CL_HASH_POOL_CAP    64U

/* Queue constants (static node pool for standalone execution) */
#define CL_QUEUE_MAX_NODES  64U
#define CL_QUEUE_FLAG_ABORT 1U
#define CL_QUEUE_FLAG_EVENT 2U

/* Buffer pool constants from bufpool.c / inc/clusrtl.h */
#define BP_SIG                  0x6C6F6F70U /* 'loop' */
#define CLRTL_MAX_POOL_BUFFERS  0xFFFFFFFEU
#define BP_MAX_POOLS            4U
#define BP_MAX_SLOTS            32U
#define BP_MAX_BUF_BYTES        64U

/* IPv4 ping constants from ipaddr.c */
#define ICMP_TTL        128U
#define ICMP_TOS        0U
#define ICMP_TIMEOUT    500U
#define ICMP_TRY_COUNT  4U

/* Netname constants from netname.c / lmcons.h / nb30.h */
#define MAX_COMPUTERNAME_LENGTH 15U
#define NCBNAMSZ                16U

/* CLRTL_NAME_STATUS enum from inc/clusrtl.h */
#define NetNameOk              0U
#define NetNameEmpty           1U
#define NetNameTooLong         2U
#define NetNameInvalidChars    3U
#define NetNameInUse           4U
#define NetNameSystemError     5U
#define NetNameDNSNonRFCChars  6U

/* OS check / suite constants from oscheck.c and public/sdk/inc/winnt.h */
#define VER_NT_SERVER          3U
#define VER_SERVER_NT          0x80000000U
#define VER_SUITE_ENTERPRISE   0x00000002U
#define VER_SUITE_EMBEDDEDNT   0x00000040U
#define VER_SUITE_DATACENTER   0x00000080U

/* SuiteType values used in oscheck.c */
#define CL_SUITE_NONE          0U
#define CL_SUITE_ENTERPRISE    1U
#define CL_SUITE_DATACENTER    2U
#define CL_SUITE_EMBEDDEDNT    3U

#define DATACENTER_DEFAULT_NODE_LIMIT     8U
#define ADVANCEDSERVER_DEFAULT_NODE_LIMIT 4U
#define EMBEDDED_DEFAULT_NODE_LIMIT       4U
#define SERVER_DEFAULT_NODE_LIMIT         0U

/* Logging and retry defaults from clusrtl.c */
#define CLUSTER_FAILURE_MAX_STARTUP_RETRIES    30U
#define CLUSTER_FAILURE_INITIAL_RETRY_INTERVAL (60U * 1000U)
#define CLUSTER_FAILURE_FINAL_RETRY_INTERVAL   (60U * 1000U * 16U)
#define CLUSTER_DEFAULT_LOG_SIZE_MB            8U
#define CLUSTER_MAX_LOG_FILE_SIZE_MB           (0xFFFFF000U / (1024U * 1024U))

/* Static byte helpers to avoid freestanding memset/memcpy calls */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static void zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0U;
    }
}

/* =========================================================================
 * Hash Table (base/cluster/clusrtl/hash.c)
 * Maps non-zero DWORD IDs to DWORD data values across MAX_CL_HASH buckets.
 * Uses a static overflow chain pool instead of LocalAlloc.
 * ========================================================================= */

typedef struct {
    uint32_t id;
    uint32_t data;
    int32_t  next; /* index in hash_chain, or -1 */
    uint8_t  used;
} cl_hash_node_t;

static uint32_t g_hash_last_id = 0U;
static uint32_t g_hash_rollover = 0U;
static uint32_t g_hash_last_error = ERROR_SUCCESS;
static uint32_t g_hash_cache_free_id[MAX_CL_HASH];
static uint32_t g_hash_head_id[MAX_CL_HASH];
static uint32_t g_hash_head_data[MAX_CL_HASH];
static int32_t  g_hash_head_next[MAX_CL_HASH];
static cl_hash_node_t g_hash_chain[CL_HASH_POOL_CAP];

static int32_t hash_alloc_node(void) {
    uint32_t i;
    for (i = 0; i < CL_HASH_POOL_CAP; i++) {
        if (!g_hash_chain[i].used) {
            g_hash_chain[i].used = 1U;
            g_hash_chain[i].id = 0U;
            g_hash_chain[i].data = 0U;
            g_hash_chain[i].next = -1;
            return (int32_t)i;
        }
    }
    return -1;
}

static uint32_t hash_get_unsafe(uint32_t id, uint32_t *found) {
    uint32_t index;
    int32_t cur;

    *found = 0U;
    if (id == 0U) {
        return 0U;
    }

    index = id % MAX_CL_HASH;
    if (g_hash_head_id[index] == id) {
        *found = 1U;
        return g_hash_head_data[index];
    }

    cur = g_hash_head_next[index];
    while (cur >= 0) {
        if (g_hash_chain[cur].id == id) {
            *found = 1U;
            return g_hash_chain[cur].data;
        }
        cur = g_hash_chain[cur].next;
    }

    return 0U;
}

static uint32_t hash_find_unique_id_unsafe(uint32_t *out_id) {
    uint32_t old_id = g_hash_last_id;
    uint32_t index;
    uint32_t found = 0U;

    *out_id = 0U;
    do {
        index = g_hash_last_id % MAX_CL_HASH;
        if (g_hash_cache_free_id[index] != 0U) {
            *out_id = g_hash_cache_free_id[index];
            g_hash_cache_free_id[index] = 0U;
            return ERROR_SUCCESS;
        }

        (void)hash_get_unsafe(g_hash_last_id, &found);
        if (!found) {
            *out_id = g_hash_last_id;
            return ERROR_SUCCESS;
        }

        g_hash_last_id++;
        if (g_hash_last_id == 0U) {
            g_hash_last_id++;
        }
    } while (old_id != g_hash_last_id);

    return ERROR_INVALID_PARAMETER;
}

EXPORT void clrtl_hash_init(void) {
    uint32_t i;
    g_hash_last_id = 0U;
    g_hash_rollover = 0U;
    g_hash_last_error = ERROR_SUCCESS;
    zero_u32(g_hash_cache_free_id, MAX_CL_HASH);
    zero_u32(g_hash_head_id, MAX_CL_HASH);
    zero_u32(g_hash_head_data, MAX_CL_HASH);
    for (i = 0; i < MAX_CL_HASH; i++) {
        g_hash_head_next[i] = -1;
    }
    for (i = 0; i < CL_HASH_POOL_CAP; i++) {
        g_hash_chain[i].used = 0U;
        g_hash_chain[i].id = 0U;
        g_hash_chain[i].data = 0U;
        g_hash_chain[i].next = -1;
    }
}

/* Returns assigned ID (non-zero) on success, or 0 on error (check clrtl_hash_last_error). */
EXPORT uint32_t clrtl_hash_insert(uint32_t data) {
    uint32_t id;
    uint32_t index;
    int32_t node;
    int32_t cur;

    g_hash_last_id++;
    if (g_hash_last_id == 0U) {
        g_hash_rollover = 1U;
        g_hash_last_id++;
    }

    id = g_hash_last_id;
    index = id % MAX_CL_HASH;

    if (g_hash_head_id[index] == 0U) {
        g_hash_head_id[index] = id;
        g_hash_head_data[index] = data;
        if (g_hash_cache_free_id[index] == id) {
            g_hash_cache_free_id[index] = 0U;
        }
        g_hash_last_error = ERROR_SUCCESS;
        return id;
    }

    node = hash_alloc_node();
    if (node < 0) {
        g_hash_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0U;
    }

    if (g_hash_rollover) {
        uint32_t err = hash_find_unique_id_unsafe(&id);
        if (err != ERROR_SUCCESS) {
            g_hash_chain[node].used = 0U;
            g_hash_last_error = err;
            return 0U;
        }
        index = id % MAX_CL_HASH;
    }

    g_hash_chain[node].id = id;
    g_hash_chain[node].data = data;
    g_hash_chain[node].next = -1;
    if (g_hash_cache_free_id[index] == id) {
        g_hash_cache_free_id[index] = 0U;
    }

    if (g_hash_head_next[index] < 0) {
        g_hash_head_next[index] = node;
    } else {
        cur = g_hash_head_next[index];
        while (g_hash_chain[cur].next >= 0) {
            cur = g_hash_chain[cur].next;
        }
        g_hash_chain[cur].next = node;
    }

    g_hash_last_error = ERROR_SUCCESS;
    return id;
}

EXPORT uint32_t clrtl_hash_get(uint32_t id) {
    uint32_t found = 0U;
    uint32_t data;

    if (id == 0U) {
        g_hash_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }
    data = hash_get_unsafe(id, &found);
    g_hash_last_error = found ? ERROR_SUCCESS : ERROR_INVALID_PARAMETER;
    return data;
}

EXPORT uint32_t clrtl_hash_remove(uint32_t id) {
    uint32_t index;
    uint32_t data = 0U;
    uint32_t found = 0U;
    int32_t prev;
    int32_t cur;

    if (id == 0U) {
        g_hash_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }

    index = id % MAX_CL_HASH;
    if (g_hash_head_id[index] == id) {
        found = 1U;
        data = g_hash_head_data[index];
        if (g_hash_head_next[index] < 0) {
            g_hash_head_id[index] = 0U;
            g_hash_head_data[index] = 0U;
        } else {
            cur = g_hash_head_next[index];
            g_hash_head_id[index] = g_hash_chain[cur].id;
            g_hash_head_data[index] = g_hash_chain[cur].data;
            g_hash_head_next[index] = g_hash_chain[cur].next;
            g_hash_chain[cur].used = 0U;
            g_hash_chain[cur].id = 0U;
            g_hash_chain[cur].data = 0U;
            g_hash_chain[cur].next = -1;
        }
    } else {
        prev = -1;
        cur = g_hash_head_next[index];
        while (cur >= 0) {
            if (g_hash_chain[cur].id == id) {
                found = 1U;
                data = g_hash_chain[cur].data;
                if (prev < 0) {
                    g_hash_head_next[index] = g_hash_chain[cur].next;
                } else {
                    g_hash_chain[prev].next = g_hash_chain[cur].next;
                }
                g_hash_chain[cur].used = 0U;
                g_hash_chain[cur].id = 0U;
                g_hash_chain[cur].data = 0U;
                g_hash_chain[cur].next = -1;
                break;
            }
            prev = cur;
            cur = g_hash_chain[cur].next;
        }
    }

    g_hash_cache_free_id[index] = id;
    g_hash_last_error = found ? ERROR_SUCCESS : ERROR_INVALID_PARAMETER;
    return data;
}

EXPORT uint32_t clrtl_hash_last_error(void) {
    return g_hash_last_error;
}

/* =========================================================================
 * Queue / List Management (base/cluster/clusrtl/queue.c)
 * Single-threaded deterministic FIFO queue matching ClRtlInitializeQueue,
 * ClRtlInsertTailQueue, ClRtlRemoveHeadQueue, ClRtlRundownQueue.
 * ========================================================================= */

static uint32_t g_queue_ring[CL_QUEUE_MAX_NODES];
static uint32_t g_queue_head = 0U;
static uint32_t g_queue_tail = 0U;
static uint32_t g_queue_count = 0U;
static uint32_t g_queue_flags = 0U;
static uint32_t g_queue_last_error = ERROR_SUCCESS;

EXPORT uint32_t clrtl_queue_init(void) {
    g_queue_head = 0U;
    g_queue_tail = 0U;
    g_queue_count = 0U;
    g_queue_flags = 0U;
    g_queue_last_error = ERROR_SUCCESS;
    zero_u32(g_queue_ring, CL_QUEUE_MAX_NODES);
    return ERROR_SUCCESS;
}

EXPORT uint32_t clrtl_queue_insert_tail(uint32_t item) {
    if (g_queue_flags & CL_QUEUE_FLAG_ABORT) {
        g_queue_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (g_queue_count >= CL_QUEUE_MAX_NODES) {
        g_queue_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_queue_ring[g_queue_tail] = item;
    g_queue_tail = (g_queue_tail + 1U) % CL_QUEUE_MAX_NODES;
    g_queue_count++;
    if (g_queue_count == 1U) {
        g_queue_flags |= CL_QUEUE_FLAG_EVENT;
    }
    g_queue_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clrtl_queue_remove_head(void) {
    uint32_t item;
    if (g_queue_flags & CL_QUEUE_FLAG_ABORT) {
        g_queue_last_error = ERROR_INVALID_HANDLE;
        return 0U;
    }
    if (g_queue_count == 0U) {
        g_queue_last_error = WAIT_TIMEOUT;
        return 0U;
    }
    item = g_queue_ring[g_queue_head];
    g_queue_head = (g_queue_head + 1U) % CL_QUEUE_MAX_NODES;
    g_queue_count--;
    if (g_queue_count == 0U) {
        g_queue_flags &= ~CL_QUEUE_FLAG_EVENT;
    }
    g_queue_last_error = ERROR_SUCCESS;
    return item;
}

EXPORT uint32_t clrtl_queue_rundown(void) {
    uint32_t drained = g_queue_count;
    g_queue_flags |= CL_QUEUE_FLAG_ABORT;
    g_queue_flags &= ~CL_QUEUE_FLAG_EVENT;
    g_queue_head = 0U;
    g_queue_tail = 0U;
    g_queue_count = 0U;
    g_queue_last_error = ERROR_SUCCESS;
    return drained;
}

EXPORT uint32_t clrtl_queue_count(void) {
    return g_queue_count;
}

EXPORT uint32_t clrtl_queue_flags(void) {
    return g_queue_flags;
}

EXPORT uint32_t clrtl_queue_last_error(void) {
    return g_queue_last_error;
}

/* =========================================================================
 * Buffer Pool Manager (base/cluster/clusrtl/bufpool.c)
 * Implements BP_SIG ('loop'), CLRTL_MAX_POOL_BUFFERS check, cache freelist,
 * reference counting, and deferred destruction using static storage.
 * ========================================================================= */

typedef struct {
    uint32_t sig;
    uint32_t buf_size;
    uint32_t max_cached;
    uint32_t cur_cached;
    uint32_t max_alloc;
    uint32_t ref_count;
    uint8_t  slot_state[BP_MAX_SLOTS]; /* 0=free, 1=allocated, 2=cached */
    uint8_t  data[BP_MAX_SLOTS][BP_MAX_BUF_BYTES];
} cl_buf_pool_t;

static cl_buf_pool_t g_pools[BP_MAX_POOLS];
static uint32_t g_bp_last_error = ERROR_SUCCESS;

/* Returns pool handle (1..BP_MAX_POOLS) or 0 on error. */
EXPORT uint32_t clrtl_bufpool_create(uint32_t buf_size, uint32_t max_cached, uint32_t max_alloc) {
    uint32_t i;
    if (max_alloc > CLRTL_MAX_POOL_BUFFERS || max_cached > max_alloc ||
        max_alloc > BP_MAX_SLOTS || buf_size == 0U || buf_size > BP_MAX_BUF_BYTES) {
        g_bp_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }

    for (i = 0; i < BP_MAX_POOLS; i++) {
        if (g_pools[i].sig == 0U) {
            g_pools[i].sig = BP_SIG;
            g_pools[i].buf_size = buf_size;
            g_pools[i].max_cached = max_cached;
            g_pools[i].cur_cached = 0U;
            g_pools[i].max_alloc = max_alloc + 1U; /* includes initial pool ref */
            g_pools[i].ref_count = 1U;
            zero_bytes(g_pools[i].slot_state, BP_MAX_SLOTS);
            g_bp_last_error = ERROR_SUCCESS;
            return i + 1U;
        }
    }

    g_bp_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0U;
}

/* Returns encoded buffer id ((pool_handle << 8) | (slot + 1)) or 0 on error. */
EXPORT uint32_t clrtl_bufpool_alloc(uint32_t pool_handle) {
    cl_buf_pool_t *p;
    uint32_t i;

    if (pool_handle == 0U || pool_handle > BP_MAX_POOLS) {
        g_bp_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }
    p = &g_pools[pool_handle - 1U];
    if (p->sig != BP_SIG) {
        g_bp_last_error = ERROR_INVALID_HANDLE;
        return 0U;
    }

    /* Reuse cached buffer first, matching bufpool.c PopEntryList(&FreeList). */
    for (i = 0; i < BP_MAX_SLOTS; i++) {
        if (p->slot_state[i] == 2U) {
            p->slot_state[i] = 1U;
            if (p->cur_cached > 0U) {
                p->cur_cached--;
            }
            g_bp_last_error = ERROR_SUCCESS;
            return (pool_handle << 8U) | (i + 1U);
        }
    }

    if (p->ref_count < p->max_alloc) {
        for (i = 0; i < BP_MAX_SLOTS; i++) {
            if (p->slot_state[i] == 0U) {
                p->slot_state[i] = 1U;
                p->ref_count++;
                zero_bytes(p->data[i], p->buf_size);
                g_bp_last_error = ERROR_SUCCESS;
                return (pool_handle << 8U) | (i + 1U);
            }
        }
    }

    g_bp_last_error = ERROR_NOT_ENOUGH_MEMORY;
    return 0U;
}

EXPORT uint32_t clrtl_bufpool_free(uint32_t buf_id) {
    uint32_t pool_handle = buf_id >> 8U;
    uint32_t slot = (buf_id & 0xFFU);
    cl_buf_pool_t *p;

    if (pool_handle == 0U || pool_handle > BP_MAX_POOLS || slot == 0U || slot > BP_MAX_SLOTS) {
        g_bp_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    p = &g_pools[pool_handle - 1U];
    if (p->sig != BP_SIG) {
        g_bp_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    slot--;
    if (p->slot_state[slot] != 1U) {
        g_bp_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    if (p->cur_cached < p->max_cached) {
        p->slot_state[slot] = 2U;
        p->cur_cached++;
        g_bp_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    p->slot_state[slot] = 0U;
    if (p->ref_count > 0U) {
        p->ref_count--;
    }
    if (p->ref_count == 0U) {
        p->sig = 0U;
    }
    g_bp_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clrtl_bufpool_destroy(uint32_t pool_handle) {
    cl_buf_pool_t *p;
    uint32_t i;

    if (pool_handle == 0U || pool_handle > BP_MAX_POOLS) {
        g_bp_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    p = &g_pools[pool_handle - 1U];
    if (p->sig != BP_SIG) {
        g_bp_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }

    if (p->ref_count > 0U) {
        p->ref_count--;
    }
    for (i = 0; i < BP_MAX_SLOTS; i++) {
        if (p->slot_state[i] == 2U) {
            p->slot_state[i] = 0U;
            if (p->ref_count > 0U) {
                p->ref_count--;
            }
        }
    }
    p->cur_cached = 0U;
    p->max_cached = 0U;
    if (p->ref_count == 0U) {
        p->sig = 0U;
    }
    g_bp_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clrtl_bufpool_refcount(uint32_t pool_handle) {
    if (pool_handle == 0U || pool_handle > BP_MAX_POOLS) {
        return 0U;
    }
    return g_pools[pool_handle - 1U].ref_count;
}

EXPORT uint32_t clrtl_bufpool_cached(uint32_t pool_handle) {
    if (pool_handle == 0U || pool_handle > BP_MAX_POOLS) {
        return 0U;
    }
    return g_pools[pool_handle - 1U].cur_cached;
}

EXPORT uint32_t clrtl_bufpool_last_error(void) {
    return g_bp_last_error;
}

/* =========================================================================
 * IPv4 & Subnet Validation (tcpcfg.c / ipaddr.c)
 * Addresses and masks are passed in host byte order (e.g. 0xC0A8010A = 192.168.1.10).
 * ========================================================================= */

EXPORT uint32_t clrtl_is_valid_tcpip_address(uint32_t addr_host_order) {
    /* IN_CLASSA: (a & 0x80000000) == 0
     * IN_CLASSB: (a & 0xC0000000) == 0x80000000
     * IN_CLASSC: (a & 0xE0000000) == 0xC0000000
     */
    uint32_t is_a = (addr_host_order & 0x80000000U) == 0U;
    uint32_t is_b = (addr_host_order & 0xC0000000U) == 0x80000000U;
    uint32_t is_c = (addr_host_order & 0xE0000000U) == 0xC0000000U;
    if (addr_host_order == 0U || (!is_a && !is_b && !is_c)) {
        return 0U;
    }
    return 1U;
}

EXPORT uint32_t clrtl_is_valid_tcpip_subnet_mask(uint32_t mask_host_order) {
    if (mask_host_order == 0xFFFFFFFFU || mask_host_order == 0U) {
        return 0U;
    }
    return 1U;
}

EXPORT uint32_t clrtl_is_valid_tcpip_addr_and_mask(uint32_t addr, uint32_t mask) {
    uint32_t net_only = addr & mask;
    uint32_t host_only = addr & (~mask);

    if (net_only == 0U || net_only == mask || host_only == 0U || host_only == (~mask)) {
        return 0U;
    }
    return 1U;
}

EXPORT uint32_t clrtl_icmp_config_packed(void) {
    /* Pack TTL (bits 0..7), TRY_COUNT (bits 8..15), TIMEOUT (bits 16..31) from ipaddr.c */
    return (ICMP_TTL & 0xFFU) | ((ICMP_TRY_COUNT & 0xFFU) << 8U) | ((ICMP_TIMEOUT & 0xFFFFU) << 16U);
}

/* =========================================================================
 * Network Name Validation & NCB Formatting (base/cluster/clusrtl/netname.c)
 * Caller writes ASCII/UTF-8 bytes into g_name_buf via clrtl_name_buf_write.
 * ========================================================================= */

static uint8_t g_name_buf[64];
static uint8_t g_ncb_buf[NCBNAMSZ];

EXPORT void clrtl_name_buf_clear(void) {
    zero_bytes(g_name_buf, 64U);
    zero_bytes(g_ncb_buf, NCBNAMSZ);
}

EXPORT void clrtl_name_buf_set_byte(uint32_t idx, uint8_t ch) {
    if (idx < 64U) {
        g_name_buf[idx] = ch;
    }
}

EXPORT uint8_t clrtl_ncb_buf_get_byte(uint32_t idx) {
    if (idx < NCBNAMSZ) {
        return g_ncb_buf[idx];
    }
    return 0U;
}

static uint32_t is_alnum_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') return 1U;
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') return 1U;
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') return 1U;
    return 0U;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

/* Returns CLRTL_NAME_STATUS (0 = NetNameOk). */
EXPORT uint32_t clrtl_is_net_name_valid(uint32_t len) {
    uint32_t i;
    uint32_t all_digits = 1U;
    uint32_t non_rfc = 0U;

    if (len == 0U) {
        return NetNameEmpty;
    }
    if (len > MAX_COMPUTERNAME_LENGTH || len >= 64U) {
        return NetNameTooLong;
    }

    for (i = 0; i < len; i++) {
        uint8_t c = g_name_buf[i];
        if (c == 0U) {
            return NetNameInvalidChars;
        }
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            all_digits = 0U;
        }
        if (is_alnum_ascii(c)) {
            continue;
        }
        if (c == (uint8_t)'-') {
            if (i == 0U || i == len - 1U) {
                return NetNameInvalidChars;
            }
            continue;
        }
        if (c == (uint8_t)'_') {
            /* Low-line ('_') is allowed in NetBIOS but flagged by DNS RFC label check */
            non_rfc = 1U;
            continue;
        }
        return NetNameInvalidChars;
    }

    if (all_digits) {
        return NetNameDNSNonRFCChars;
    }
    if (non_rfc) {
        return NetNameDNSNonRFCChars;
    }
    return NetNameOk;
}

/* Formats g_name_buf[0..len) into 16-byte NCB name with space padding and type byte. */
EXPORT uint32_t clrtl_msg_fmt_ncb_name(uint32_t len, uint8_t name_type) {
    uint32_t i;
    uint32_t n = len;
    if (n > (NCBNAMSZ - 1U)) {
        n = NCBNAMSZ - 1U;
    }
    for (i = 0; i < n; i++) {
        if (g_name_buf[i] == 0U) {
            break;
        }
        g_ncb_buf[i] = ascii_upper(g_name_buf[i]);
    }
    for (; i < (NCBNAMSZ - 1U); i++) {
        g_ncb_buf[i] = (uint8_t)' ';
    }
    g_ncb_buf[NCBNAMSZ - 1U] = name_type;
    return ERROR_SUCCESS;
}

/* =========================================================================
 * OS / Version / Suite Checking (base/cluster/clusrtl/oscheck.c)
 * ========================================================================= */

EXPORT uint32_t clrtl_get_suite_type(uint32_t suite_mask, uint32_t product_type) {
    if ((suite_mask & VER_SUITE_DATACENTER) == VER_SUITE_DATACENTER) {
        return CL_SUITE_DATACENTER;
    }
    if ((suite_mask & VER_SUITE_ENTERPRISE) == VER_SUITE_ENTERPRISE) {
        return CL_SUITE_ENTERPRISE;
    }
    if ((suite_mask & VER_SUITE_EMBEDDEDNT) == VER_SUITE_EMBEDDEDNT) {
        return CL_SUITE_EMBEDDEDNT;
    }
    if (product_type == VER_NT_SERVER) {
        return VER_SERVER_NT;
    }
    return CL_SUITE_NONE;
}

EXPORT uint32_t clrtl_get_default_node_limit(uint32_t suite_type, uint32_t enable_cluster_reg) {
    switch (suite_type) {
        case CL_SUITE_DATACENTER:
            return DATACENTER_DEFAULT_NODE_LIMIT;
        case CL_SUITE_ENTERPRISE:
            return ADVANCEDSERVER_DEFAULT_NODE_LIMIT;
        case CL_SUITE_EMBEDDEDNT:
            return EMBEDDED_DEFAULT_NODE_LIMIT;
        case VER_SERVER_NT:
        default:
            return (enable_cluster_reg != 0U) ? 2U : SERVER_DEFAULT_NODE_LIMIT;
    }
}

EXPORT uint32_t clrtl_is_os_type_valid(uint32_t suite_mask, uint32_t product_type, uint32_t enable_cluster_reg) {
    uint32_t suite_type;
    if ((suite_mask & VER_SUITE_ENTERPRISE) == VER_SUITE_ENTERPRISE) {
        return 1U;
    }
    if ((suite_mask & VER_SUITE_EMBEDDEDNT) == VER_SUITE_EMBEDDEDNT) {
        return 1U;
    }
    suite_type = clrtl_get_suite_type(suite_mask, product_type);
    if (clrtl_get_default_node_limit(suite_type, enable_cluster_reg) > 0U) {
        return 1U;
    }
    return 0U;
}

EXPORT uint32_t clrtl_is_os_valid(
    uint32_t major,
    uint32_t minor,
    uint32_t sp_major,
    uint32_t suite_mask,
    uint32_t product_type,
    uint32_t enable_cluster_reg
) {
    uint32_t ver_ok = (major > 5U) || (major == 5U && minor >= 1U);
    (void)sp_major;
    if (ver_ok && clrtl_is_os_type_valid(suite_mask, product_type, enable_cluster_reg)) {
        return 1U;
    }
    if (clrtl_get_default_node_limit(clrtl_get_suite_type(suite_mask, product_type), enable_cluster_reg) > 0U) {
        return 1U;
    }
    return 0U;
}

EXPORT uint32_t clrtl_failure_retry_interval_ms(uint32_t attempt) {
    uint32_t interval = CLUSTER_FAILURE_INITIAL_RETRY_INTERVAL;
    uint32_t i;
    if (attempt >= CLUSTER_FAILURE_MAX_STARTUP_RETRIES) {
        return CLUSTER_FAILURE_FINAL_RETRY_INTERVAL;
    }
    for (i = 0; i < attempt && interval < CLUSTER_FAILURE_FINAL_RETRY_INTERVAL; i++) {
        interval = interval << 1U;
        if (interval > CLUSTER_FAILURE_FINAL_RETRY_INTERVAL) {
            interval = CLUSTER_FAILURE_FINAL_RETRY_INTERVAL;
        }
    }
    return interval;
}

EXPORT uint32_t clrtl_default_log_size_mb(void) {
    return CLUSTER_DEFAULT_LOG_SIZE_MB;
}

EXPORT uint32_t clrtl_max_log_size_mb(void) {
    return CLUSTER_MAX_LOG_FILE_SIZE_MB;
}
