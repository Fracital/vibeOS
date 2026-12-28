/*
 * Standalone freestanding C -> WASM port of the NT 5.1 QoS Traffic Control
 * (traffic.dll) subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/qos/tc/dll/handfact.h
 *   net/qos/tc/dll/handfact.c
 *   net/qos/tc/dll/handles.c
 *   net/qos/tc/dll/tctypes.h
 *   net/qos/tc/dll/tcmacro.h
 *   net/qos/tc/dll/api.c
 *   net/qos/tc/dll/apiutil.c
 *   net/qos/tc/dll/oscode.c
 *   public/sdk/inc/traffic.h
 *   public/sdk/inc/qos.h
 *   public/sdk/inc/tcerror.h
 *
 * Freestanding WASM ABI rules:
 *   - uint8_t / uint32_t exported parameters only (no signext i8)
 *   - static storage only (fits well inside 64 KiB wasm stack)
 *   - explicit byte/element loops (no memcpy/memset imports)
 *   - 32-bit arithmetic only (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define QOSTC_EXPORT __attribute__((used, visibility("default")))
#else
#define QOSTC_EXPORT
#endif

/* --- Version and sentinel constants (public/sdk/inc/traffic.h) --- */
#define CURRENT_TCI_VERSION             0x00000002u
#define TC_INVALID_HANDLE               0x00000000u
#define TC_INVALID_HANDLE_VALUE         0xFFFFFFFFu

/* --- Win32 error codes used by net/qos/tc/dll/api.c --- */
#define NO_ERROR                        0u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_NOT_FOUND                 1168u
#define ERROR_NO_SYSTEM_RESOURCES       1450u
#define ERROR_NETWORK_UNREACHABLE       1231u
#define ERROR_CALL_NOT_IMPLEMENTED      120u
#define ERROR_INVALID_DATA              13u
#define ERROR_TOO_MANY_OPEN_FILES       4u
#define ERROR_GEN_FAILURE               31u
#define ERROR_BUSY                      170u

/* --- TC error codes (public/sdk/inc/tcerror.h) --- */
#define TCBASE                          7500u
#define ERROR_INCOMPATIBLE_TCI_VERSION  (TCBASE + 1u)
#define ERROR_INVALID_SERVICE_TYPE      (TCBASE + 2u)
#define ERROR_INVALID_TOKEN_RATE        (TCBASE + 3u)
#define ERROR_INVALID_PEAK_RATE         (TCBASE + 4u)
#define ERROR_INVALID_SD_MODE           (TCBASE + 5u)
#define ERROR_INVALID_QOS_PRIORITY      (TCBASE + 6u)
#define ERROR_INVALID_TRAFFIC_CLASS     (TCBASE + 7u)
#define ERROR_INVALID_ADDRESS_TYPE      (TCBASE + 8u)
#define ERROR_DUPLICATE_FILTER          (TCBASE + 9u)
#define ERROR_FILTER_CONFLICT           (TCBASE + 10u)
#define ERROR_ADDRESS_TYPE_NOT_SUPPORTED (TCBASE + 11u)
#define ERROR_TC_SUPPORTED_OBJECTS_EXIST (TCBASE + 12u)
#define ERROR_INCOMPATABLE_QOS          (TCBASE + 13u)
#define ERROR_TC_NOT_SUPPORTED          (TCBASE + 14u)
#define ERROR_TC_OBJECT_LENGTH_INVALID  (TCBASE + 15u)
#define ERROR_INVALID_FLOW_MODE         (TCBASE + 16u)
#define ERROR_INVALID_DIFFSERV_FLOW     (TCBASE + 17u)
#define ERROR_DS_MAPPING_EXISTS         (TCBASE + 18u)
#define ERROR_INVALID_SHAPE_RATE        (TCBASE + 19u)
#define ERROR_INVALID_DS_CLASS          (TCBASE + 20u)
#define ERROR_TOO_MANY_CLIENTS          (TCBASE + 21u)

/* --- NTSTATUS / NDIS_STATUS subset mapped in oscode.c --- */
#define NDIS_STATUS_INCOMPATABLE_QOS    0xC0010027u
#define STATUS_TOO_MANY_OPENED_FILES    0xC000011Fu
#define STATUS_NOT_IMPLEMENTED          0xC0000002u
#define STATUS_DATA_ERROR               0xC000003Eu
#define STATUS_NETWORK_UNREACHABLE      0xC000023Cu
#define STATUS_DELETE_PENDING           0xC0000056u
#define QOS_STATUS_INVALID_SERVICE_TYPE 0xC00A0001u
#define QOS_STATUS_INVALID_TOKEN_RATE   0xC00A0002u
#define QOS_STATUS_INVALID_PEAK_RATE    0xC00A0003u
#define QOS_STATUS_INVALID_SD_MODE      0xC00A0004u
#define QOS_STATUS_INVALID_QOS_PRIORITY 0xC00A0005u
#define QOS_STATUS_INVALID_TRAFFIC_CLASS 0xC00A0006u
#define QOS_STATUS_TC_OBJECT_LENGTH_INVALID 0xC00A0007u
#define QOS_STATUS_INVALID_FLOW_MODE    0xC00A0008u
#define QOS_STATUS_INVALID_DIFFSERV_FLOW 0xC00A0009u
#define QOS_STATUS_DS_MAPPING_EXISTS    0xC00A000Au
#define QOS_STATUS_INVALID_SHAPE_RATE   0xC00A000Bu
#define QOS_STATUS_INVALID_DS_CLASS     0xC00A000Cu

/* --- Service types and FLOWSPEC sentinels (public/sdk/inc/qos.h) --- */
#define SERVICETYPE_NOTRAFFIC           0x00000000u
#define SERVICETYPE_BESTEFFORT          0x00000001u
#define SERVICETYPE_CONTROLLEDLOAD      0x00000002u
#define SERVICETYPE_GUARANTEED          0x00000003u
#define SERVICETYPE_NETWORK_UNAVAILABLE 0x00000004u
#define SERVICETYPE_GENERAL_INFORMATION 0x00000005u
#define SERVICETYPE_NOCHANGE            0x00000006u
#define SERVICETYPE_NONCONFORMING       0x00000009u
#define SERVICETYPE_NETWORK_CONTROL     0x0000000Au
#define SERVICETYPE_QUALITATIVE         0x0000000Du

#define SERVICE_NO_TRAFFIC_CONTROL      0x81000000u
#define SERVICE_NO_QOS_SIGNALING        0x40000000u
#define SERVICE_FLAGS_MASK              (SERVICE_NO_TRAFFIC_CONTROL | SERVICE_NO_QOS_SIGNALING)

#define QOS_NOT_SPECIFIED               0xFFFFFFFFu
#define POSITIVE_INFINITY_RATE          0xFFFFFFFEu

/* --- Shape/discard modes (public/sdk/inc/qos.h) --- */
#define TC_NONCONF_BORROW               0u
#define TC_NONCONF_SHAPE                1u
#define TC_NONCONF_DISCARD              2u
#define TC_NONCONF_BORROW_PLUS          3u /* Not supported in NT 5.1 */

/* --- Default FLOWSPEC values when fields are QOS_NOT_SPECIFIED --- */
#define TC_DEFAULT_BESTEFFORT_RATE      0u
#define TC_DEFAULT_MAX_SDU_SIZE         1500u
#define TC_DEFAULT_MIN_POLICED_SIZE     64u
#define TC_DEFAULT_BUCKET_MULT          2u
#define TC_MIN_SDU_SIZE                 20u
#define TC_MAX_SDU_SIZE                 65535u
#define TC_MAX_QOS_PRIORITY             7u
#define TC_MAX_DS_CLASS                 63u

/* --- Object types (net/qos/tc/dll/tctypes.h) --- */
#define ENUM_CLIENT_TYPE                0x00000001u
#define ENUM_INTERFACE_TYPE             0x00000002u
#define ENUM_GEN_FLOW_TYPE              0x00000004u
#define ENUM_CLASS_MAP_FLOW_TYPE        0x00000008u
#define ENUM_FILTER_TYPE                0x00000010u

/* --- Object states (enum _STATE in net/qos/tc/dll/tctypes.h) --- */
#define TC_STATE_INVALID                0u
#define TC_STATE_INSTALLING             1u
#define TC_STATE_OPEN                   2u
#define TC_STATE_USERCLOSED_KERNELCLOSEPENDING 3u
#define TC_STATE_FORCED_KERNELCLOSE     4u
#define TC_STATE_KERNELCLOSED_USERCLEANUP 5u
#define TC_STATE_REMOVED                6u
#define TC_STATE_EXIT_CLEANUP           7u
#define TC_STATE_MAX                    8u

/* --- Internal flow/filter flags (net/qos/tc/dll/tctypes.h) --- */
#define TC_FLAGS_INSTALLING             0x00010000u
#define TC_FLAGS_MODIFYING              0x00020000u
#define TC_FLAGS_DELETING               0x00040000u
#define TC_FLAGS_REMOVED                0x00080000u
#define TC_FLAGS_WAITING                0x00100000u

/* --- HandleFactory constants (net/qos/tc/dll/handfact.c) --- */
#define LD_PRIMARY                      0u
#define LD_SECONDARY                    1u
#define LD_ASSIGNED                     2u
#define LD_LIST_COUNT                   3u

#define HANDLE_RANGE_STEP               0x20000000u
#define MAX_HANDLE_RANGE                0x90000000u
#define ALLOCATION_COST                 12u

/* Static capacity bounds for freestanding WASM */
#define HF_MIN_TABLE_SIZE               2u
#define HF_MAX_TABLE_SIZE               256u
#define HF_NIL_INDEX                    0xFFFFFFFFu

/* Pseudo-indices for entry_list[0..2] sentinels */
#define HF_SENTINEL_PRIMARY             (HF_MAX_TABLE_SIZE + LD_PRIMARY)
#define HF_SENTINEL_SECONDARY           (HF_MAX_TABLE_SIZE + LD_SECONDARY)
#define HF_SENTINEL_ASSIGNED            (HF_MAX_TABLE_SIZE + LD_ASSIGNED)
#define HF_NODE_COUNT                   (HF_MAX_TABLE_SIZE + LD_LIST_COUNT)

/* Object pool bounds */
#define TC_MAX_CLIENTS                  16u
#define TC_MAX_KERNEL_IFCS              8u
#define TC_MAX_INTERFACES               32u
#define TC_MAX_FLOWS                    128u
#define TC_MAX_FILTERS                  128u

/* Object pool tag encoding inside HandleFactory reference value */
#define TC_REF_TAG_SHIFT                16u
#define TC_REF_INDEX_MASK               0x0000FFFFu
#define TC_REF_TAG_RAW                  0x00000000u
#define TC_REF_TAG_CLIENT               0x00010000u
#define TC_REF_TAG_INTERFACE            0x00020000u
#define TC_REF_TAG_FLOW                 0x00030000u
#define TC_REF_TAG_FILTER               0x00040000u

/* --- Freestanding structures --- */

typedef struct {
    uint32_t handle;
    uint32_t next_handle;
    uint32_t reference;
    uint32_t next_idx;
    uint32_t prev_idx;
} HFNode;

typedef struct {
    uint32_t table_size;
    uint32_t active_buf;
    uint32_t handle_base;
    uint32_t population;
    uint32_t pair_count;
    uint32_t hysteresis_debt;
    uint32_t expansions;
    uint32_t contractions;
    uint32_t revocations;
    uint32_t assigns;
    uint32_t releases;
    uint32_t suspends;
    uint32_t reinstates;
    uint32_t derefs;
    /* Double buffer of entries + 3 list sentinels at tail of each buffer */
    HFNode pool[2][HF_NODE_COUNT];
} HFState;

/* FLOWSPEC matching public/sdk/inc/qos.h */
typedef struct {
    uint32_t token_rate;
    uint32_t token_bucket_size;
    uint32_t peak_bandwidth;
    uint32_t latency;
    uint32_t delay_variation;
    uint32_t service_type;
    uint32_t max_sdu_size;
    uint32_t min_policed_size;
} TcFlowspec;

typedef struct {
    uint32_t in_use;
    uint32_t ifc_index;
    uint32_t link_ctx;
    uint32_t state;
    uint32_t ref_count;
    uint32_t name_hash;
} TcKernelIfc;

typedef struct {
    uint32_t object_type;
    uint32_t state;
    uint32_t handle;
    uint32_t reg_ctx;
    uint32_t notify_handler;
    uint32_t ref_count;
    uint32_t interface_count;
    uint32_t in_use;
} TcClientObj;

typedef struct {
    uint32_t object_type;
    uint32_t state;
    uint32_t handle;
    uint32_t cl_ifc_ctx;
    uint32_t client_idx;
    uint32_t k_ifc_idx;
    uint32_t ref_count;
    uint32_t flow_count;
    uint32_t flags;
    uint32_t in_use;
} TcInterfaceObj;

typedef struct {
    uint32_t object_type;
    uint32_t state;
    uint32_t handle;
    uint32_t cl_flow_ctx;
    uint32_t interface_idx;
    uint32_t ref_count;
    uint32_t filter_count;
    uint32_t flags;
    uint32_t user_flags;
    uint32_t sd_mode;
    uint32_t shaping_rate;
    TcFlowspec send_spec;
    TcFlowspec recv_spec;
    uint32_t in_use;
} TcFlowObj;

typedef struct {
    uint32_t object_type;
    uint32_t state;
    uint32_t handle;
    uint32_t flow_idx;
    uint32_t ref_count;
    uint32_t flags;
    uint32_t protocol_template;
    uint32_t src_addr;
    uint32_t dst_addr;
    uint32_t src_mask;
    uint32_t dst_mask;
    uint32_t src_port;
    uint32_t dst_port;
    uint32_t protocol_id;
    uint32_t in_use;
} TcFilterObj;

typedef struct {
    uint32_t initialized;
    uint32_t last_error;
    uint32_t total_clients_created;
    uint32_t total_clients_deleted;
    uint32_t total_ifcs_opened;
    uint32_t total_ifcs_closed;
    uint32_t total_flows_added;
    uint32_t total_flows_modified;
    uint32_t total_flows_deleted;
    uint32_t total_filters_added;
    uint32_t total_filters_deleted;
    uint32_t flowspec_validations;
    uint32_t flowspec_failures;
} TcStats;

/* --- Static module state (zero heap, zero stack overflow risk) --- */
static HFState g_hf;
static TcKernelIfc g_k_ifcs[TC_MAX_KERNEL_IFCS];
static TcClientObj g_clients[TC_MAX_CLIENTS];
static TcInterfaceObj g_ifcs[TC_MAX_INTERFACES];
static TcFlowObj g_flows[TC_MAX_FLOWS];
static TcFilterObj g_filters[TC_MAX_FILTERS];
static TcStats g_stats;

/* --- Freestanding byte helpers (no libc/memcpy/memset imports) --- */

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

static void copy_bytes(void *dst, const void *src, uint32_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static uint32_t is_length_words(uint32_t len) {
    /* IS_LENGTH from net/qos/tc/dll/tcmacro.h */
    return (len + 3u) >> 2;
}

/* --- HandleFactory implementation (net/qos/tc/dll/handfact.c) --- */

static void hf_list_init(HFNode *nodes, uint32_t sentinel_idx) {
    nodes[sentinel_idx].handle = 0u;
    nodes[sentinel_idx].next_handle = 0u;
    nodes[sentinel_idx].reference = 0u;
    nodes[sentinel_idx].next_idx = sentinel_idx;
    nodes[sentinel_idx].prev_idx = sentinel_idx;
}

static void hf_list_remove(HFNode *nodes, uint32_t idx) {
    uint32_t prev = nodes[idx].prev_idx;
    uint32_t next = nodes[idx].next_idx;
    nodes[prev].next_idx = next;
    nodes[next].prev_idx = prev;
}

static void hf_list_push_tail(HFNode *nodes, uint32_t sentinel_idx, uint32_t idx) {
    uint32_t tail = nodes[sentinel_idx].prev_idx;
    nodes[idx].next_idx = sentinel_idx;
    nodes[idx].prev_idx = tail;
    nodes[tail].next_idx = idx;
    nodes[sentinel_idx].prev_idx = idx;
}

static void hf_init(HFState *hf) {
    HFNode *nodes;
    uint32_t table_size = HF_MIN_TABLE_SIZE;

    zero_bytes(hf, (uint32_t)sizeof(HFState));
    hf->table_size = table_size;
    hf->active_buf = 0u;
    hf->handle_base = 0u;
    hf->population = 0u;
    hf->pair_count = 0u;
    hf->hysteresis_debt = 0u;

    nodes = hf->pool[0];
    hf_list_init(nodes, HF_SENTINEL_PRIMARY);
    hf_list_init(nodes, HF_SENTINEL_SECONDARY);
    hf_list_init(nodes, HF_SENTINEL_ASSIGNED);

    /* Entry 0 gets table_size (2) because handle 0 is reserved (handfact.c) */
    nodes[0].handle = table_size;
    nodes[0].next_handle = table_size;
    nodes[0].reference = 0u;
    hf_list_push_tail(nodes, HF_SENTINEL_SECONDARY, 0u);

    /* Entry 1 gets 1 and goes on primary list (handfact.c) */
    nodes[1].handle = 1u;
    nodes[1].next_handle = 1u;
    nodes[1].reference = 0u;
    hf_list_push_tail(nodes, HF_SENTINEL_PRIMARY, 1u);

    /* Adjust handle_base so suspended handles cannot slip past revocation */
    hf->handle_base -= HANDLE_RANGE_STEP;
}

static uint32_t hf_expand_table(HFState *hf) {
    uint32_t old_size = hf->table_size;
    uint32_t new_size;
    uint32_t old_buf = hf->active_buf;
    uint32_t new_buf = old_buf ^ 1u;
    HFNode *old_nodes = hf->pool[old_buf];
    HFNode *new_nodes = hf->pool[new_buf];
    uint32_t mask;
    uint32_t i;

    if (old_size >= HF_MAX_TABLE_SIZE) {
        return 1u;
    }
    new_size = old_size << 1;
    mask = new_size - 1u;

    hf_list_init(new_nodes, HF_SENTINEL_PRIMARY);
    hf_list_init(new_nodes, HF_SENTINEL_SECONDARY);
    hf_list_init(new_nodes, HF_SENTINEL_ASSIGNED);

    for (i = 0; i < new_size; i++) {
        new_nodes[i].handle = 0u;
        new_nodes[i].next_handle = 0u;
        new_nodes[i].reference = 0u;
        new_nodes[i].next_idx = HF_NIL_INDEX;
        new_nodes[i].prev_idx = HF_NIL_INDEX;
    }

    /* Relocate every assigned entry in assignment age order */
    {
        uint32_t cur = old_nodes[HF_SENTINEL_ASSIGNED].next_idx;
        while (cur != HF_SENTINEL_ASSIGNED) {
            uint32_t h = old_nodes[cur].handle;
            uint32_t nh = old_nodes[cur].next_handle;
            uint32_t ref = old_nodes[cur].reference;
            uint32_t low_idx = cur;
            uint32_t high_idx = cur + old_size;
            uint32_t other_h = nh + old_size;
            uint32_t target_idx;
            uint32_t free_idx;

            if (other_h == 0u) {
                other_h = new_size;
            }
            if ((h & old_size) == 0u) {
                target_idx = low_idx;
                free_idx = high_idx;
            } else {
                target_idx = high_idx;
                free_idx = low_idx;
            }

            if ((nh & old_size) == 0u) {
                if (target_idx == low_idx) {
                    new_nodes[low_idx].next_handle = nh;
                    new_nodes[high_idx].handle = other_h;
                    new_nodes[high_idx].next_handle = other_h;
                } else {
                    new_nodes[high_idx].next_handle = other_h;
                    new_nodes[low_idx].handle = nh;
                    new_nodes[low_idx].next_handle = nh;
                }
            } else {
                if (target_idx == low_idx) {
                    new_nodes[low_idx].next_handle = other_h;
                    new_nodes[high_idx].handle = nh;
                    new_nodes[high_idx].next_handle = nh;
                } else {
                    new_nodes[high_idx].next_handle = nh;
                    new_nodes[low_idx].handle = other_h;
                    new_nodes[low_idx].next_handle = other_h;
                }
            }

            new_nodes[target_idx].handle = h;
            new_nodes[target_idx].reference = ref;
            hf_list_push_tail(new_nodes, HF_SENTINEL_ASSIGNED, target_idx);

            new_nodes[free_idx].reference = 0u;
            /* Sanity check matching handfact.c index formula */
            (void)mask;
            cur = old_nodes[cur].next_idx;
        }
    }

    /* Place unassigned partners onto the secondary list in age order */
    {
        uint32_t cur = new_nodes[HF_SENTINEL_ASSIGNED].next_idx;
        while (cur != HF_SENTINEL_ASSIGNED) {
            uint32_t partner = cur ^ old_size;
            hf_list_push_tail(new_nodes, HF_SENTINEL_SECONDARY, partner);
            cur = new_nodes[cur].next_idx;
        }
    }

    hf->table_size = new_size;
    hf->active_buf = new_buf;
    hf->pair_count = 0u;
    hf->hysteresis_debt += ALLOCATION_COST + old_size;
    hf->expansions++;
    return 0u;
}

static uint32_t hf_contract_table(HFState *hf) {
    uint32_t old_size = hf->table_size;
    uint32_t half_size;
    uint32_t old_buf = hf->active_buf;
    uint32_t new_buf = old_buf ^ 1u;
    HFNode *old_nodes = hf->pool[old_buf];
    HFNode *new_nodes = hf->pool[new_buf];
    uint32_t i;

    if (old_size <= HF_MIN_TABLE_SIZE || hf->pair_count != 0u) {
        return 1u;
    }
    half_size = old_size >> 1;

    hf_list_init(new_nodes, HF_SENTINEL_PRIMARY);
    hf_list_init(new_nodes, HF_SENTINEL_SECONDARY);
    hf_list_init(new_nodes, HF_SENTINEL_ASSIGNED);

    for (i = 0; i < half_size; i++) {
        uint32_t low = i;
        uint32_t high = i + half_size;
        uint32_t low_assigned = (old_nodes[low].handle != old_nodes[low].next_handle);
        uint32_t high_assigned = (old_nodes[high].handle != old_nodes[high].next_handle);

        if (low_assigned) {
            uint32_t nh = old_nodes[low].next_handle;
            uint32_t other_nh = old_nodes[high].next_handle;
            if ((nh - hf->handle_base) > (other_nh - hf->handle_base)) {
                nh = other_nh;
            }
            new_nodes[i].handle = old_nodes[low].handle;
            new_nodes[i].next_handle = nh;
            new_nodes[i].reference = old_nodes[low].reference;
        } else if (high_assigned) {
            uint32_t nh = old_nodes[high].next_handle;
            uint32_t other_nh = old_nodes[low].next_handle;
            if ((nh - hf->handle_base) > (other_nh - hf->handle_base)) {
                nh = other_nh;
            }
            new_nodes[i].handle = old_nodes[high].handle;
            new_nodes[i].next_handle = nh;
            new_nodes[i].reference = old_nodes[high].reference;
        } else {
            uint32_t h_low = old_nodes[low].handle;
            uint32_t h_high = old_nodes[high].handle;
            uint32_t chosen = h_low;
            if ((h_high - hf->handle_base) < (h_low - hf->handle_base)) {
                chosen = h_high;
            }
            new_nodes[i].handle = chosen;
            new_nodes[i].next_handle = chosen;
            new_nodes[i].reference = 0u;
        }
        new_nodes[i].next_idx = HF_NIL_INDEX;
        new_nodes[i].prev_idx = HF_NIL_INDEX;
    }

    /* Rebuild assigned list in original order */
    {
        uint32_t cur = old_nodes[HF_SENTINEL_ASSIGNED].next_idx;
        while (cur != HF_SENTINEL_ASSIGNED) {
            uint32_t idx = cur & (half_size - 1u);
            hf_list_push_tail(new_nodes, HF_SENTINEL_ASSIGNED, idx);
            cur = old_nodes[cur].next_idx;
        }
    }

    /* Rebuild primary/secondary free lists for half-size table */
    {
        uint32_t quarter = half_size >> 1;
        for (i = 0; i < quarter; i++) {
            uint32_t a = i;
            uint32_t b = i + quarter;
            uint32_t a_assigned = (new_nodes[a].handle != new_nodes[a].next_handle);
            uint32_t b_assigned = (new_nodes[b].handle != new_nodes[b].next_handle);
            if (!a_assigned && !b_assigned) {
                if ((new_nodes[a].handle - hf->handle_base) <
                    (new_nodes[b].handle - hf->handle_base)) {
                    hf_list_push_tail(new_nodes, HF_SENTINEL_PRIMARY, a);
                    hf_list_push_tail(new_nodes, HF_SENTINEL_SECONDARY, b);
                } else {
                    hf_list_push_tail(new_nodes, HF_SENTINEL_PRIMARY, b);
                    hf_list_push_tail(new_nodes, HF_SENTINEL_SECONDARY, a);
                }
            } else if (!a_assigned) {
                hf_list_push_tail(new_nodes, HF_SENTINEL_SECONDARY, a);
                hf->pair_count++;
            } else if (!b_assigned) {
                hf_list_push_tail(new_nodes, HF_SENTINEL_SECONDARY, b);
                hf->pair_count++;
            }
        }
    }

    /* Count pairs for contraction invariant */
    hf->pair_count = 0u;
    {
        uint32_t quarter = half_size >> 1;
        for (i = 0; i < quarter; i++) {
            uint32_t a = i;
            uint32_t b = i + quarter;
            if ((new_nodes[a].handle != new_nodes[a].next_handle) &&
                (new_nodes[b].handle != new_nodes[b].next_handle)) {
                hf->pair_count++;
            }
        }
    }

    hf->table_size = half_size;
    hf->active_buf = new_buf;
    hf->hysteresis_debt += ALLOCATION_COST + half_size;
    hf->contractions++;
    return 0u;
}

static uint32_t hf_release_internal(HFState *hf, uint32_t handle) {
    uint32_t table_size = hf->table_size;
    HFNode *nodes = hf->pool[hf->active_buf];
    uint32_t idx = handle & (table_size - 1u);
    uint32_t other_idx;
    uint32_t list_sentinel;

    if (handle == TC_INVALID_HANDLE) {
        return 1u;
    }
    if ((nodes[idx].handle != handle &&
         nodes[idx].handle != (handle + HANDLE_RANGE_STEP)) ||
        nodes[idx].handle == nodes[idx].next_handle) {
        return 1u;
    }

    other_idx = idx ^ (table_size >> 1);
    if (nodes[other_idx].handle == nodes[other_idx].next_handle) {
        uint32_t adj_nh = nodes[idx].next_handle - hf->handle_base;
        uint32_t adj_other_nh = nodes[other_idx].next_handle - hf->handle_base;
        if (adj_other_nh < adj_nh) {
            hf_list_remove(nodes, other_idx);
            hf_list_push_tail(nodes, HF_SENTINEL_PRIMARY, other_idx);
            list_sentinel = HF_SENTINEL_SECONDARY;
        } else {
            list_sentinel = HF_SENTINEL_PRIMARY;
        }
    } else {
        list_sentinel = HF_SENTINEL_SECONDARY;
        if (hf->pair_count > 0u) {
            hf->pair_count--;
        }
    }

    hf_list_remove(nodes, idx);
    hf_list_push_tail(nodes, list_sentinel, idx);

    nodes[idx].handle = nodes[idx].next_handle;
    nodes[idx].reference = 0u;
    if (hf->population > 0u) {
        hf->population--;
    }
    if (hf->hysteresis_debt > 0u) {
        hf->hysteresis_debt--;
    }
    hf->releases++;

    if (hf->pair_count == 0u && table_size > HF_MIN_TABLE_SIZE &&
        hf->hysteresis_debt == 0u) {
        (void)hf_contract_table(hf);
    }
    return 0u;
}

static void hf_revoke_ancient(HFState *hf) {
    HFNode *nodes = hf->pool[hf->active_buf];
    uint32_t threshold = HANDLE_RANGE_STEP << 1;
    uint32_t cur = nodes[HF_SENTINEL_ASSIGNED].next_idx;

    while (cur != HF_SENTINEL_ASSIGNED) {
        uint32_t next = nodes[cur].next_idx;
        uint32_t h = nodes[cur].handle;
        if ((h - hf->handle_base) < threshold) {
            (void)hf_release_internal(hf, h);
            hf->revocations++;
        }
        cur = next;
    }
    hf->handle_base += HANDLE_RANGE_STEP;
}

static uint32_t hf_assign(HFState *hf, uint32_t reference) {
    uint32_t table_size = hf->table_size;
    HFNode *nodes;
    uint32_t list_sentinel;
    uint32_t idx;
    uint32_t handle;
    uint32_t handle_range;

    if (hf->population >= table_size) {
        uint32_t exp_fail = hf_expand_table(hf);
        table_size = hf->table_size;
        if (exp_fail != 0u) {
            /* Table at static max: revoke least-recently-assigned handle */
            nodes = hf->pool[hf->active_buf];
            idx = nodes[HF_SENTINEL_ASSIGNED].next_idx;
            if (idx == HF_SENTINEL_ASSIGNED) {
                return TC_INVALID_HANDLE;
            }
            hf_list_remove(nodes, idx);
            hf_list_push_tail(nodes, HF_SENTINEL_SECONDARY, idx);
            nodes[idx].handle = nodes[idx].next_handle;
            nodes[idx].reference = 0u;
            if (hf->pair_count > 0u) {
                hf->pair_count--;
            }
            if (hf->population > 0u) {
                hf->population--;
            }
            hf->revocations++;
        }
    }

    nodes = hf->pool[hf->active_buf];
    list_sentinel = HF_SENTINEL_PRIMARY;
    if (nodes[HF_SENTINEL_PRIMARY].next_idx == HF_SENTINEL_PRIMARY) {
        list_sentinel = HF_SENTINEL_SECONDARY;
        hf->pair_count++;
    }

    idx = nodes[list_sentinel].next_idx;
    if (idx == list_sentinel) {
        return TC_INVALID_HANDLE;
    }
    handle = nodes[idx].handle;
    hf_list_remove(nodes, idx);
    hf_list_push_tail(nodes, HF_SENTINEL_ASSIGNED, idx);

    nodes[idx].reference = reference;
    nodes[idx].next_handle = handle + table_size;
    if (nodes[idx].next_handle == 0u) {
        /* Handle 0 is reserved (handfact.c) */
        nodes[idx].next_handle = table_size;
    }

    hf->population++;
    hf->assigns++;

    handle_range = handle - hf->handle_base;
    if (handle_range > MAX_HANDLE_RANGE) {
        hf_revoke_ancient(hf);
    }

    if (hf->hysteresis_debt > 0u) {
        hf->hysteresis_debt--;
    }
    return handle;
}

static uint32_t hf_suspend(HFState *hf, uint32_t handle) {
    uint32_t table_size = hf->table_size;
    HFNode *nodes = hf->pool[hf->active_buf];
    uint32_t idx = handle & (table_size - 1u);

    if (handle == TC_INVALID_HANDLE) {
        return 1u;
    }
    if (nodes[idx].handle != handle ||
        nodes[idx].handle == nodes[idx].next_handle) {
        return 1u;
    }
    nodes[idx].handle += HANDLE_RANGE_STEP;
    if (hf->hysteresis_debt > 0u) {
        hf->hysteresis_debt--;
    }
    hf->suspends++;
    return 0u;
}

static uint32_t hf_reinstate(HFState *hf, uint32_t handle) {
    uint32_t table_size = hf->table_size;
    HFNode *nodes = hf->pool[hf->active_buf];
    uint32_t idx = handle & (table_size - 1u);

    if (handle == TC_INVALID_HANDLE) {
        return 1u;
    }
    if (nodes[idx].handle != (handle + HANDLE_RANGE_STEP) ||
        nodes[idx].handle == nodes[idx].next_handle) {
        return 1u;
    }
    nodes[idx].handle -= HANDLE_RANGE_STEP;
    if (hf->hysteresis_debt > 0u) {
        hf->hysteresis_debt--;
    }
    hf->reinstates++;
    return 0u;
}

static uint32_t hf_deref(HFState *hf, uint32_t handle, uint32_t *out_found) {
    uint32_t table_size = hf->table_size;
    HFNode *nodes = hf->pool[hf->active_buf];
    uint32_t idx = handle & (table_size - 1u);

    hf->derefs++;
    if (handle == TC_INVALID_HANDLE) {
        *out_found = 0u;
        return 0u;
    }
    if (nodes[idx].handle != handle ||
        nodes[idx].handle == nodes[idx].next_handle) {
        *out_found = 0u;
        return 0u;
    }
    *out_found = 1u;
    return nodes[idx].reference;
}

/* --- Internal object lookup helpers (net/qos/tc/dll/handles.c) --- */

static uint32_t get_object_type_for_ref(uint32_t ref) {
    uint32_t tag = ref & 0xFFFF0000u;
    uint32_t idx = ref & TC_REF_INDEX_MASK;

    if (tag == TC_REF_TAG_CLIENT && idx < TC_MAX_CLIENTS && g_clients[idx].in_use) {
        return g_clients[idx].object_type;
    }
    if (tag == TC_REF_TAG_INTERFACE && idx < TC_MAX_INTERFACES && g_ifcs[idx].in_use) {
        return g_ifcs[idx].object_type;
    }
    if (tag == TC_REF_TAG_FLOW && idx < TC_MAX_FLOWS && g_flows[idx].in_use) {
        return g_flows[idx].object_type;
    }
    if (tag == TC_REF_TAG_FILTER && idx < TC_MAX_FILTERS && g_filters[idx].in_use) {
        return g_filters[idx].object_type;
    }
    return 0u;
}

static uint32_t get_handle_object(uint32_t handle, uint32_t type_mask, uint32_t *out_ref) {
    uint32_t found = 0u;
    uint32_t ref = hf_deref(&g_hf, handle, &found);
    uint32_t obj_type;

    if (!found) {
        return 0u;
    }
    obj_type = get_object_type_for_ref(ref);
    if ((obj_type & type_mask) == 0u) {
        return 0u;
    }
    *out_ref = ref;
    return 1u;
}

static uint32_t get_handle_object_with_ref(uint32_t handle, uint32_t exact_type, uint32_t *out_ref) {
    uint32_t found = 0u;
    uint32_t ref = hf_deref(&g_hf, handle, &found);
    uint32_t tag;
    uint32_t idx;
    uint32_t obj_type;

    if (!found) {
        return 0u;
    }
    obj_type = get_object_type_for_ref(ref);
    if (obj_type != exact_type) {
        return 0u;
    }
    tag = ref & 0xFFFF0000u;
    idx = ref & TC_REF_INDEX_MASK;

    if (tag == TC_REF_TAG_CLIENT) {
        if (g_clients[idx].state == TC_STATE_OPEN) {
            g_clients[idx].ref_count++;
            *out_ref = ref;
            return 1u;
        }
        return 0u;
    }
    if (tag == TC_REF_TAG_INTERFACE) {
        if (g_ifcs[idx].state == TC_STATE_OPEN) {
            g_ifcs[idx].ref_count++;
            *out_ref = ref;
            return 1u;
        }
        return 0u;
    }
    if (tag == TC_REF_TAG_FLOW) {
        if (g_flows[idx].state == TC_STATE_OPEN) {
            g_flows[idx].ref_count++;
            *out_ref = ref;
            return 1u;
        }
        /* Match handles.c: ENUM_GEN_FLOW_TYPE returns INVALID_HANDLE_VALUE when non-OPEN */
        if (exact_type == ENUM_GEN_FLOW_TYPE) {
            *out_ref = TC_INVALID_HANDLE_VALUE;
            return 2u;
        }
        return 0u;
    }
    if (tag == TC_REF_TAG_FILTER) {
        if (g_filters[idx].state == TC_STATE_OPEN) {
            g_filters[idx].ref_count++;
            *out_ref = ref;
            return 1u;
        }
        return 0u;
    }
    return 0u;
}

static void release_object_ref(uint32_t ref) {
    uint32_t tag = ref & 0xFFFF0000u;
    uint32_t idx = ref & TC_REF_INDEX_MASK;

    if (tag == TC_REF_TAG_CLIENT && idx < TC_MAX_CLIENTS && g_clients[idx].ref_count > 0u) {
        g_clients[idx].ref_count--;
    } else if (tag == TC_REF_TAG_INTERFACE && idx < TC_MAX_INTERFACES && g_ifcs[idx].ref_count > 0u) {
        g_ifcs[idx].ref_count--;
    } else if (tag == TC_REF_TAG_FLOW && idx < TC_MAX_FLOWS && g_flows[idx].ref_count > 0u) {
        g_flows[idx].ref_count--;
    } else if (tag == TC_REF_TAG_FILTER && idx < TC_MAX_FILTERS && g_filters[idx].ref_count > 0u) {
        g_filters[idx].ref_count--;
    }
}

/* --- FLOWSPEC validation and defaults (public/sdk/inc/qos.h, tcerror.h) --- */

static uint32_t is_valid_service_type(uint32_t raw_service_type) {
    uint32_t base = raw_service_type & ~SERVICE_FLAGS_MASK;
    switch (base) {
        case SERVICETYPE_NOTRAFFIC:
        case SERVICETYPE_BESTEFFORT:
        case SERVICETYPE_CONTROLLEDLOAD:
        case SERVICETYPE_GUARANTEED:
        case SERVICETYPE_NETWORK_UNAVAILABLE:
        case SERVICETYPE_GENERAL_INFORMATION:
        case SERVICETYPE_NOCHANGE:
        case SERVICETYPE_NONCONFORMING:
        case SERVICETYPE_NETWORK_CONTROL:
        case SERVICETYPE_QUALITATIVE:
            return 1u;
        default:
            return 0u;
    }
}

static uint32_t validate_flowspec_internal(const TcFlowspec *fs) {
    uint32_t base_type = fs->service_type & ~SERVICE_FLAGS_MASK;

    g_stats.flowspec_validations++;
    if (!is_valid_service_type(fs->service_type)) {
        g_stats.flowspec_failures++;
        return ERROR_INVALID_SERVICE_TYPE;
    }
    if (base_type == SERVICETYPE_NOTRAFFIC ||
        base_type == SERVICETYPE_NOCHANGE ||
        base_type == SERVICETYPE_QUALITATIVE ||
        base_type == SERVICETYPE_NETWORK_UNAVAILABLE ||
        base_type == SERVICETYPE_GENERAL_INFORMATION) {
        return NO_ERROR;
    }

    /* Controlled Load and Guaranteed require a specified positive TokenRate */
    if (base_type == SERVICETYPE_CONTROLLEDLOAD ||
        base_type == SERVICETYPE_GUARANTEED) {
        if (fs->token_rate == 0u || fs->token_rate == QOS_NOT_SPECIFIED) {
            g_stats.flowspec_failures++;
            return ERROR_INVALID_TOKEN_RATE;
        }
    }

    /* Reject PeakBandwidth < TokenRate when both are finite and specified */
    if (fs->token_rate != QOS_NOT_SPECIFIED &&
        fs->peak_bandwidth != QOS_NOT_SPECIFIED &&
        fs->peak_bandwidth != POSITIVE_INFINITY_RATE) {
        if (fs->peak_bandwidth < fs->token_rate) {
            g_stats.flowspec_failures++;
            return ERROR_INVALID_PEAK_RATE;
        }
    }

    /* Reject MaxSduSize below IPv4 header size or above 64 KiB when specified */
    if (fs->max_sdu_size != QOS_NOT_SPECIFIED) {
        if (fs->max_sdu_size < TC_MIN_SDU_SIZE || fs->max_sdu_size > TC_MAX_SDU_SIZE) {
            g_stats.flowspec_failures++;
            return ERROR_INCOMPATABLE_QOS;
        }
    }

    /* MinimumPolicedSize cannot exceed MaxSduSize when both specified */
    if (fs->min_policed_size != QOS_NOT_SPECIFIED &&
        fs->max_sdu_size != QOS_NOT_SPECIFIED) {
        if (fs->min_policed_size > fs->max_sdu_size) {
            g_stats.flowspec_failures++;
            return ERROR_INCOMPATABLE_QOS;
        }
    }

    return NO_ERROR;
}

static void normalize_flowspec_internal(TcFlowspec *fs) {
    uint32_t base_type = fs->service_type & ~SERVICE_FLAGS_MASK;

    if (fs->max_sdu_size == QOS_NOT_SPECIFIED) {
        fs->max_sdu_size = TC_DEFAULT_MAX_SDU_SIZE;
    }
    if (fs->min_policed_size == QOS_NOT_SPECIFIED) {
        fs->min_policed_size = TC_DEFAULT_MIN_POLICED_SIZE;
        if (fs->min_policed_size > fs->max_sdu_size) {
            fs->min_policed_size = fs->max_sdu_size;
        }
    }
    if (base_type == SERVICETYPE_BESTEFFORT ||
        base_type == SERVICETYPE_NONCONFORMING ||
        base_type == SERVICETYPE_NETWORK_CONTROL) {
        if (fs->token_rate == QOS_NOT_SPECIFIED) {
            fs->token_rate = TC_DEFAULT_BESTEFFORT_RATE;
        }
    }
    if (fs->token_bucket_size == QOS_NOT_SPECIFIED) {
        if (fs->max_sdu_size <= (0xFFFFFFFFu / TC_DEFAULT_BUCKET_MULT)) {
            fs->token_bucket_size = fs->max_sdu_size * TC_DEFAULT_BUCKET_MULT;
        } else {
            fs->token_bucket_size = TC_DEFAULT_MAX_SDU_SIZE * TC_DEFAULT_BUCKET_MULT;
        }
    }
    if (fs->peak_bandwidth == QOS_NOT_SPECIFIED) {
        fs->peak_bandwidth = POSITIVE_INFINITY_RATE;
    }
}

static uint32_t validate_sd_mode_internal(uint32_t sd_mode, uint32_t token_rate, uint32_t shaping_rate) {
    if (sd_mode > TC_NONCONF_DISCARD) {
        /* TC_NONCONF_BORROW_PLUS (3) is explicitly unsupported in qos.h */
        return ERROR_INVALID_SD_MODE;
    }
    if (sd_mode == TC_NONCONF_SHAPE || sd_mode == TC_NONCONF_DISCARD) {
        if (token_rate == 0u || token_rate == QOS_NOT_SPECIFIED) {
            return ERROR_INVALID_TOKEN_RATE;
        }
    }
    if (shaping_rate != QOS_NOT_SPECIFIED && shaping_rate != 0u) {
        if (token_rate != QOS_NOT_SPECIFIED && shaping_rate < token_rate) {
            return ERROR_INVALID_SHAPE_RATE;
        }
    }
    return NO_ERROR;
}

static void init_default_kernel_ifcs(void) {
    uint32_t i;
    zero_bytes(g_k_ifcs, (uint32_t)sizeof(g_k_ifcs));
    for (i = 0; i < 2u; i++) {
        g_k_ifcs[i].in_use = 1u;
        g_k_ifcs[i].ifc_index = i + 1u;
        g_k_ifcs[i].link_ctx = 0u;
        g_k_ifcs[i].state = TC_STATE_OPEN;
        g_k_ifcs[i].ref_count = 1u;
        g_k_ifcs[i].name_hash = 0x54434946u + i;
    }
}

static void ensure_init(void) {
    if (!g_stats.initialized) {
        hf_init(&g_hf);
        zero_bytes(g_clients, (uint32_t)sizeof(g_clients));
        zero_bytes(g_ifcs, (uint32_t)sizeof(g_ifcs));
        zero_bytes(g_flows, (uint32_t)sizeof(g_flows));
        zero_bytes(g_filters, (uint32_t)sizeof(g_filters));
        zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
        init_default_kernel_ifcs();
        g_stats.initialized = 1u;
    }
}

/* --- Exported lifecycle and utility functions --- */

QOSTC_EXPORT uint32_t qostc_init(void) {
    hf_init(&g_hf);
    zero_bytes(g_clients, (uint32_t)sizeof(g_clients));
    zero_bytes(g_ifcs, (uint32_t)sizeof(g_ifcs));
    zero_bytes(g_flows, (uint32_t)sizeof(g_flows));
    zero_bytes(g_filters, (uint32_t)sizeof(g_filters));
    zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
    init_default_kernel_ifcs();
    g_stats.initialized = 1u;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_reset(void) {
    return qostc_init();
}

QOSTC_EXPORT uint32_t qostc_get_last_error(void) {
    ensure_init();
    return g_stats.last_error;
}

QOSTC_EXPORT uint32_t qostc_get_tci_version(void) {
    return CURRENT_TCI_VERSION;
}

QOSTC_EXPORT uint32_t qostc_is_length(uint32_t byte_len) {
    return is_length_words(byte_len);
}

/* --- Exported HandleFactory API (handfact.c) --- */

QOSTC_EXPORT uint32_t qostc_hf_assign(uint32_t reference) {
    ensure_init();
    return hf_assign(&g_hf, reference);
}

QOSTC_EXPORT uint32_t qostc_hf_release(uint32_t handle) {
    ensure_init();
    return hf_release_internal(&g_hf, handle);
}

QOSTC_EXPORT uint32_t qostc_hf_suspend(uint32_t handle) {
    ensure_init();
    return hf_suspend(&g_hf, handle);
}

QOSTC_EXPORT uint32_t qostc_hf_reinstate(uint32_t handle) {
    ensure_init();
    return hf_reinstate(&g_hf, handle);
}

QOSTC_EXPORT uint32_t qostc_hf_deref(uint32_t handle) {
    uint32_t found = 0u;
    uint32_t ref;
    ensure_init();
    ref = hf_deref(&g_hf, handle, &found);
    return found ? ref : 0u;
}

QOSTC_EXPORT uint32_t qostc_hf_get_stat(uint32_t field_id) {
    ensure_init();
    switch (field_id) {
        case 0u: return g_hf.table_size;
        case 1u: return g_hf.population;
        case 2u: return g_hf.pair_count;
        case 3u: return g_hf.hysteresis_debt;
        case 4u: return g_hf.expansions;
        case 5u: return g_hf.contractions;
        case 6u: return g_hf.revocations;
        case 7u: return g_hf.assigns;
        case 8u: return g_hf.releases;
        case 9u: return g_hf.suspends;
        case 10u: return g_hf.reinstates;
        case 11u: return g_hf.derefs;
        case 12u: return g_hf.handle_base;
        default: return 0u;
    }
}

/* --- Exported FLOWSPEC & SD mode validation --- */

QOSTC_EXPORT uint32_t qostc_validate_flowspec(
    uint32_t service_type,
    uint32_t token_rate,
    uint32_t token_bucket_size,
    uint32_t peak_bandwidth,
    uint32_t latency,
    uint32_t delay_variation,
    uint32_t max_sdu_size,
    uint32_t min_policed_size
) {
    TcFlowspec fs;
    ensure_init();
    fs.service_type = service_type;
    fs.token_rate = token_rate;
    fs.token_bucket_size = token_bucket_size;
    fs.peak_bandwidth = peak_bandwidth;
    fs.latency = latency;
    fs.delay_variation = delay_variation;
    fs.max_sdu_size = max_sdu_size;
    fs.min_policed_size = min_policed_size;
    g_stats.last_error = validate_flowspec_internal(&fs);
    return g_stats.last_error;
}

QOSTC_EXPORT uint32_t qostc_validate_sd_mode(
    uint32_t sd_mode,
    uint32_t token_rate,
    uint32_t shaping_rate
) {
    ensure_init();
    g_stats.last_error = validate_sd_mode_internal(sd_mode, token_rate, shaping_rate);
    return g_stats.last_error;
}

QOSTC_EXPORT uint32_t qostc_validate_priority(uint32_t priority) {
    ensure_init();
    g_stats.last_error = (priority <= TC_MAX_QOS_PRIORITY)
        ? NO_ERROR
        : ERROR_INVALID_QOS_PRIORITY;
    return g_stats.last_error;
}

QOSTC_EXPORT uint32_t qostc_validate_ds_class(uint32_t ds_class) {
    ensure_init();
    g_stats.last_error = (ds_class <= TC_MAX_DS_CLASS)
        ? NO_ERROR
        : ERROR_INVALID_DS_CLASS;
    return g_stats.last_error;
}

QOSTC_EXPORT uint32_t qostc_ntstatus_to_tc_error(uint32_t nt_status) {
    /* Mapping derived from net/qos/tc/dll/oscode.c */
    switch (nt_status) {
        case NO_ERROR: return NO_ERROR;
        case STATUS_DELETE_PENDING: return ERROR_TC_SUPPORTED_OBJECTS_EXIST;
        case STATUS_TOO_MANY_OPENED_FILES: return ERROR_TOO_MANY_OPEN_FILES;
        case STATUS_NOT_IMPLEMENTED: return ERROR_CALL_NOT_IMPLEMENTED;
        case STATUS_DATA_ERROR: return ERROR_INVALID_DATA;
        case NDIS_STATUS_INCOMPATABLE_QOS: return ERROR_INCOMPATABLE_QOS;
        case QOS_STATUS_INVALID_SERVICE_TYPE: return ERROR_INVALID_SERVICE_TYPE;
        case QOS_STATUS_INVALID_TOKEN_RATE: return ERROR_INVALID_TOKEN_RATE;
        case QOS_STATUS_INVALID_PEAK_RATE: return ERROR_INVALID_PEAK_RATE;
        case QOS_STATUS_INVALID_SD_MODE: return ERROR_INVALID_SD_MODE;
        case QOS_STATUS_INVALID_QOS_PRIORITY: return ERROR_INVALID_QOS_PRIORITY;
        case QOS_STATUS_INVALID_TRAFFIC_CLASS: return ERROR_INVALID_TRAFFIC_CLASS;
        case QOS_STATUS_TC_OBJECT_LENGTH_INVALID: return ERROR_TC_OBJECT_LENGTH_INVALID;
        case QOS_STATUS_INVALID_FLOW_MODE: return ERROR_INVALID_FLOW_MODE;
        case QOS_STATUS_INVALID_DIFFSERV_FLOW: return ERROR_INVALID_DIFFSERV_FLOW;
        case QOS_STATUS_DS_MAPPING_EXISTS: return ERROR_DS_MAPPING_EXISTS;
        case QOS_STATUS_INVALID_SHAPE_RATE: return ERROR_INVALID_SHAPE_RATE;
        case STATUS_NETWORK_UNREACHABLE: return ERROR_NETWORK_UNREACHABLE;
        case QOS_STATUS_INVALID_DS_CLASS: return ERROR_INVALID_DS_CLASS;
        case ERROR_TOO_MANY_OPEN_FILES: return ERROR_TOO_MANY_CLIENTS;
        default: return ERROR_GEN_FAILURE;
    }
}

/* --- Exported Traffic Control Client/Interface/Flow/Filter API --- */

QOSTC_EXPORT uint32_t qostc_register_client(
    uint32_t tci_version,
    uint32_t cl_reg_ctx,
    uint32_t notify_handler
) {
    uint32_t i;
    uint32_t handle;

    ensure_init();
    if (tci_version != CURRENT_TCI_VERSION) {
        g_stats.last_error = ERROR_INCOMPATIBLE_TCI_VERSION;
        return TC_INVALID_HANDLE;
    }
    if (notify_handler == 0u) {
        g_stats.last_error = ERROR_INVALID_PARAMETER;
        return TC_INVALID_HANDLE;
    }

    for (i = 0; i < TC_MAX_CLIENTS; i++) {
        if (!g_clients[i].in_use) {
            break;
        }
    }
    if (i >= TC_MAX_CLIENTS) {
        g_stats.last_error = ERROR_TOO_MANY_CLIENTS;
        return TC_INVALID_HANDLE;
    }

    handle = hf_assign(&g_hf, TC_REF_TAG_CLIENT | i);
    if (handle == TC_INVALID_HANDLE) {
        g_stats.last_error = ERROR_NO_SYSTEM_RESOURCES;
        return TC_INVALID_HANDLE;
    }

    zero_bytes(&g_clients[i], (uint32_t)sizeof(TcClientObj));
    g_clients[i].object_type = ENUM_CLIENT_TYPE;
    g_clients[i].state = TC_STATE_OPEN;
    g_clients[i].handle = handle;
    g_clients[i].reg_ctx = cl_reg_ctx;
    g_clients[i].notify_handler = notify_handler;
    g_clients[i].ref_count = 1u;
    g_clients[i].interface_count = 0u;
    g_clients[i].in_use = 1u;

    g_stats.total_clients_created++;
    g_stats.last_error = NO_ERROR;
    return handle;
}

QOSTC_EXPORT uint32_t qostc_deregister_client(uint32_t client_handle) {
    uint32_t ref = 0u;
    uint32_t idx;

    ensure_init();
    if (!get_handle_object_with_ref(client_handle, ENUM_CLIENT_TYPE, &ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    idx = ref & TC_REF_INDEX_MASK;

    if (g_clients[idx].interface_count > 0u) {
        release_object_ref(ref);
        g_stats.last_error = ERROR_TC_SUPPORTED_OBJECTS_EXIST;
        return ERROR_TC_SUPPORTED_OBJECTS_EXIST;
    }

    g_clients[idx].state = TC_STATE_REMOVED;
    (void)hf_release_internal(&g_hf, client_handle);
    release_object_ref(ref);
    g_clients[idx].in_use = 0u;
    g_clients[idx].handle = TC_INVALID_HANDLE;

    g_stats.total_clients_deleted++;
    g_stats.last_error = NO_ERROR;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_enum_interfaces(uint32_t client_handle) {
    uint32_t ref = 0u;
    uint32_t count = 0u;
    uint32_t i;

    ensure_init();
    if (!get_handle_object(client_handle, ENUM_CLIENT_TYPE, &ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    for (i = 0; i < TC_MAX_KERNEL_IFCS; i++) {
        if (g_k_ifcs[i].in_use && g_k_ifcs[i].state == TC_STATE_OPEN) {
            count++;
        }
    }
    g_stats.last_error = NO_ERROR;
    return count;
}

QOSTC_EXPORT uint32_t qostc_open_interface(
    uint32_t client_handle,
    uint32_t k_ifc_index,
    uint32_t cl_ifc_ctx
) {
    uint32_t cl_ref = 0u;
    uint32_t cl_idx;
    uint32_t k_idx;
    uint32_t i;
    uint32_t handle;

    ensure_init();
    if (!get_handle_object_with_ref(client_handle, ENUM_CLIENT_TYPE, &cl_ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return TC_INVALID_HANDLE;
    }
    cl_idx = cl_ref & TC_REF_INDEX_MASK;

    k_idx = TC_MAX_KERNEL_IFCS;
    for (i = 0; i < TC_MAX_KERNEL_IFCS; i++) {
        if (g_k_ifcs[i].in_use &&
            g_k_ifcs[i].ifc_index == k_ifc_index &&
            g_k_ifcs[i].state == TC_STATE_OPEN) {
            k_idx = i;
            break;
        }
    }
    if (k_idx >= TC_MAX_KERNEL_IFCS) {
        release_object_ref(cl_ref);
        g_stats.last_error = ERROR_NOT_FOUND;
        return TC_INVALID_HANDLE;
    }

    for (i = 0; i < TC_MAX_INTERFACES; i++) {
        if (!g_ifcs[i].in_use) {
            break;
        }
    }
    if (i >= TC_MAX_INTERFACES) {
        release_object_ref(cl_ref);
        g_stats.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return TC_INVALID_HANDLE;
    }

    handle = hf_assign(&g_hf, TC_REF_TAG_INTERFACE | i);
    if (handle == TC_INVALID_HANDLE) {
        release_object_ref(cl_ref);
        g_stats.last_error = ERROR_NO_SYSTEM_RESOURCES;
        return TC_INVALID_HANDLE;
    }

    zero_bytes(&g_ifcs[i], (uint32_t)sizeof(TcInterfaceObj));
    g_ifcs[i].object_type = ENUM_INTERFACE_TYPE;
    g_ifcs[i].state = TC_STATE_OPEN;
    g_ifcs[i].handle = handle;
    g_ifcs[i].cl_ifc_ctx = cl_ifc_ctx;
    g_ifcs[i].client_idx = cl_idx;
    g_ifcs[i].k_ifc_idx = k_idx;
    g_ifcs[i].ref_count = 1u;
    g_ifcs[i].flow_count = 0u;
    g_ifcs[i].in_use = 1u;

    g_clients[cl_idx].interface_count++;
    release_object_ref(cl_ref);

    g_stats.total_ifcs_opened++;
    g_stats.last_error = NO_ERROR;
    return handle;
}

QOSTC_EXPORT uint32_t qostc_close_interface(uint32_t ifc_handle) {
    uint32_t ref = 0u;
    uint32_t idx;
    uint32_t cl_idx;

    ensure_init();
    if (!get_handle_object_with_ref(ifc_handle, ENUM_INTERFACE_TYPE, &ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    idx = ref & TC_REF_INDEX_MASK;

    if (g_ifcs[idx].flow_count > 0u) {
        release_object_ref(ref);
        g_stats.last_error = ERROR_TC_SUPPORTED_OBJECTS_EXIST;
        return ERROR_TC_SUPPORTED_OBJECTS_EXIST;
    }

    cl_idx = g_ifcs[idx].client_idx;
    if (cl_idx < TC_MAX_CLIENTS && g_clients[cl_idx].interface_count > 0u) {
        g_clients[cl_idx].interface_count--;
    }

    g_ifcs[idx].state = TC_STATE_REMOVED;
    (void)hf_release_internal(&g_hf, ifc_handle);
    release_object_ref(ref);
    g_ifcs[idx].in_use = 0u;
    g_ifcs[idx].handle = TC_INVALID_HANDLE;

    g_stats.total_ifcs_closed++;
    g_stats.last_error = NO_ERROR;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_add_flow(
    uint32_t ifc_handle,
    uint32_t cl_flow_ctx,
    uint32_t flags,
    uint32_t send_service_type,
    uint32_t send_token_rate,
    uint32_t send_peak_bw,
    uint32_t send_max_sdu,
    uint32_t recv_service_type,
    uint32_t recv_token_rate,
    uint32_t sd_mode
) {
    uint32_t ifc_ref = 0u;
    uint32_t ifc_idx;
    uint32_t i;
    uint32_t handle;
    uint32_t err;
    TcFlowspec send_fs;
    TcFlowspec recv_fs;

    ensure_init();
    if (!get_handle_object_with_ref(ifc_handle, ENUM_INTERFACE_TYPE, &ifc_ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return TC_INVALID_HANDLE;
    }
    ifc_idx = ifc_ref & TC_REF_INDEX_MASK;

    zero_bytes(&send_fs, (uint32_t)sizeof(TcFlowspec));
    send_fs.service_type = send_service_type;
    send_fs.token_rate = send_token_rate;
    send_fs.token_bucket_size = QOS_NOT_SPECIFIED;
    send_fs.peak_bandwidth = send_peak_bw;
    send_fs.latency = QOS_NOT_SPECIFIED;
    send_fs.delay_variation = QOS_NOT_SPECIFIED;
    send_fs.max_sdu_size = send_max_sdu;
    send_fs.min_policed_size = QOS_NOT_SPECIFIED;

    err = validate_flowspec_internal(&send_fs);
    if (err != NO_ERROR) {
        release_object_ref(ifc_ref);
        g_stats.last_error = err;
        return TC_INVALID_HANDLE;
    }

    zero_bytes(&recv_fs, (uint32_t)sizeof(TcFlowspec));
    recv_fs.service_type = recv_service_type;
    recv_fs.token_rate = recv_token_rate;
    recv_fs.token_bucket_size = QOS_NOT_SPECIFIED;
    recv_fs.peak_bandwidth = QOS_NOT_SPECIFIED;
    recv_fs.latency = QOS_NOT_SPECIFIED;
    recv_fs.delay_variation = QOS_NOT_SPECIFIED;
    recv_fs.max_sdu_size = QOS_NOT_SPECIFIED;
    recv_fs.min_policed_size = QOS_NOT_SPECIFIED;

    err = validate_flowspec_internal(&recv_fs);
    if (err != NO_ERROR) {
        release_object_ref(ifc_ref);
        g_stats.last_error = err;
        return TC_INVALID_HANDLE;
    }

    normalize_flowspec_internal(&send_fs);
    normalize_flowspec_internal(&recv_fs);

    err = validate_sd_mode_internal(sd_mode, send_fs.token_rate, QOS_NOT_SPECIFIED);
    if (err != NO_ERROR) {
        release_object_ref(ifc_ref);
        g_stats.last_error = err;
        return TC_INVALID_HANDLE;
    }

    for (i = 0; i < TC_MAX_FLOWS; i++) {
        if (!g_flows[i].in_use) {
            break;
        }
    }
    if (i >= TC_MAX_FLOWS) {
        release_object_ref(ifc_ref);
        g_stats.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return TC_INVALID_HANDLE;
    }

    handle = hf_assign(&g_hf, TC_REF_TAG_FLOW | i);
    if (handle == TC_INVALID_HANDLE) {
        release_object_ref(ifc_ref);
        g_stats.last_error = ERROR_NO_SYSTEM_RESOURCES;
        return TC_INVALID_HANDLE;
    }

    zero_bytes(&g_flows[i], (uint32_t)sizeof(TcFlowObj));
    g_flows[i].object_type = ENUM_GEN_FLOW_TYPE;
    g_flows[i].state = TC_STATE_OPEN;
    g_flows[i].handle = handle;
    g_flows[i].cl_flow_ctx = cl_flow_ctx;
    g_flows[i].interface_idx = ifc_idx;
    g_flows[i].ref_count = 1u;
    g_flows[i].filter_count = 0u;
    g_flows[i].flags = 0u;
    g_flows[i].user_flags = flags;
    g_flows[i].sd_mode = sd_mode;
    g_flows[i].shaping_rate = QOS_NOT_SPECIFIED;
    copy_bytes(&g_flows[i].send_spec, &send_fs, (uint32_t)sizeof(TcFlowspec));
    copy_bytes(&g_flows[i].recv_spec, &recv_fs, (uint32_t)sizeof(TcFlowspec));
    g_flows[i].in_use = 1u;

    g_ifcs[ifc_idx].flow_count++;
    release_object_ref(ifc_ref);

    g_stats.total_flows_added++;
    g_stats.last_error = NO_ERROR;
    return handle;
}

QOSTC_EXPORT uint32_t qostc_modify_flow(
    uint32_t flow_handle,
    uint32_t send_service_type,
    uint32_t send_token_rate,
    uint32_t send_peak_bw,
    uint32_t send_max_sdu,
    uint32_t sd_mode
) {
    uint32_t ref = 0u;
    uint32_t lookup;
    uint32_t idx;
    uint32_t err;
    TcFlowspec send_fs;

    ensure_init();
    lookup = get_handle_object_with_ref(flow_handle, ENUM_GEN_FLOW_TYPE, &ref);
    if (lookup == 0u) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (lookup == 2u) {
        g_stats.last_error = ERROR_BUSY;
        return ERROR_BUSY;
    }
    idx = ref & TC_REF_INDEX_MASK;

    zero_bytes(&send_fs, (uint32_t)sizeof(TcFlowspec));
    send_fs.service_type = send_service_type;
    send_fs.token_rate = send_token_rate;
    send_fs.token_bucket_size = QOS_NOT_SPECIFIED;
    send_fs.peak_bandwidth = send_peak_bw;
    send_fs.latency = QOS_NOT_SPECIFIED;
    send_fs.delay_variation = QOS_NOT_SPECIFIED;
    send_fs.max_sdu_size = send_max_sdu;
    send_fs.min_policed_size = QOS_NOT_SPECIFIED;

    err = validate_flowspec_internal(&send_fs);
    if (err != NO_ERROR) {
        release_object_ref(ref);
        g_stats.last_error = err;
        return err;
    }
    normalize_flowspec_internal(&send_fs);

    err = validate_sd_mode_internal(sd_mode, send_fs.token_rate, g_flows[idx].shaping_rate);
    if (err != NO_ERROR) {
        release_object_ref(ref);
        g_stats.last_error = err;
        return err;
    }

    copy_bytes(&g_flows[idx].send_spec, &send_fs, (uint32_t)sizeof(TcFlowspec));
    g_flows[idx].sd_mode = sd_mode;
    release_object_ref(ref);

    g_stats.total_flows_modified++;
    g_stats.last_error = NO_ERROR;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_delete_flow(uint32_t flow_handle) {
    uint32_t ref = 0u;
    uint32_t lookup;
    uint32_t idx;
    uint32_t ifc_idx;

    ensure_init();
    lookup = get_handle_object_with_ref(flow_handle, ENUM_GEN_FLOW_TYPE, &ref);
    if (lookup == 0u) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (lookup == 2u) {
        g_stats.last_error = ERROR_BUSY;
        return ERROR_BUSY;
    }
    idx = ref & TC_REF_INDEX_MASK;

    if (g_flows[idx].filter_count > 0u) {
        release_object_ref(ref);
        g_stats.last_error = ERROR_TC_SUPPORTED_OBJECTS_EXIST;
        return ERROR_TC_SUPPORTED_OBJECTS_EXIST;
    }

    ifc_idx = g_flows[idx].interface_idx;
    if (ifc_idx < TC_MAX_INTERFACES && g_ifcs[ifc_idx].flow_count > 0u) {
        g_ifcs[ifc_idx].flow_count--;
    }

    g_flows[idx].state = TC_STATE_REMOVED;
    g_flows[idx].flags |= TC_FLAGS_REMOVED;
    (void)hf_release_internal(&g_hf, flow_handle);
    release_object_ref(ref);
    g_flows[idx].in_use = 0u;
    g_flows[idx].handle = TC_INVALID_HANDLE;

    g_stats.total_flows_deleted++;
    g_stats.last_error = NO_ERROR;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_add_filter(
    uint32_t flow_handle,
    uint32_t protocol_template,
    uint32_t src_addr,
    uint32_t dst_addr,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t protocol_id
) {
    uint32_t flow_ref = 0u;
    uint32_t lookup;
    uint32_t flow_idx;
    uint32_t i;
    uint32_t handle;

    ensure_init();
    lookup = get_handle_object_with_ref(flow_handle, ENUM_GEN_FLOW_TYPE, &flow_ref);
    if (lookup != 1u) {
        g_stats.last_error = (lookup == 2u) ? ERROR_BUSY : ERROR_INVALID_HANDLE;
        return TC_INVALID_HANDLE;
    }
    flow_idx = flow_ref & TC_REF_INDEX_MASK;

    /* Check for duplicate filter on the same flow (ERROR_DUPLICATE_FILTER) */
    for (i = 0; i < TC_MAX_FILTERS; i++) {
        if (g_filters[i].in_use &&
            g_filters[i].flow_idx == flow_idx &&
            g_filters[i].protocol_template == protocol_template &&
            g_filters[i].src_addr == src_addr &&
            g_filters[i].dst_addr == dst_addr &&
            g_filters[i].src_port == src_port &&
            g_filters[i].dst_port == dst_port &&
            g_filters[i].protocol_id == protocol_id) {
            release_object_ref(flow_ref);
            g_stats.last_error = ERROR_DUPLICATE_FILTER;
            return TC_INVALID_HANDLE;
        }
    }

    for (i = 0; i < TC_MAX_FILTERS; i++) {
        if (!g_filters[i].in_use) {
            break;
        }
    }
    if (i >= TC_MAX_FILTERS) {
        release_object_ref(flow_ref);
        g_stats.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return TC_INVALID_HANDLE;
    }

    handle = hf_assign(&g_hf, TC_REF_TAG_FILTER | i);
    if (handle == TC_INVALID_HANDLE) {
        release_object_ref(flow_ref);
        g_stats.last_error = ERROR_NO_SYSTEM_RESOURCES;
        return TC_INVALID_HANDLE;
    }

    zero_bytes(&g_filters[i], (uint32_t)sizeof(TcFilterObj));
    g_filters[i].object_type = ENUM_FILTER_TYPE;
    g_filters[i].state = TC_STATE_OPEN;
    g_filters[i].handle = handle;
    g_filters[i].flow_idx = flow_idx;
    g_filters[i].ref_count = 1u;
    g_filters[i].flags = 0u;
    g_filters[i].protocol_template = protocol_template;
    g_filters[i].src_addr = src_addr;
    g_filters[i].dst_addr = dst_addr;
    g_filters[i].src_mask = 0xFFFFFFFFu;
    g_filters[i].dst_mask = 0xFFFFFFFFu;
    g_filters[i].src_port = src_port;
    g_filters[i].dst_port = dst_port;
    g_filters[i].protocol_id = protocol_id;
    g_filters[i].in_use = 1u;

    g_flows[flow_idx].filter_count++;
    release_object_ref(flow_ref);

    g_stats.total_filters_added++;
    g_stats.last_error = NO_ERROR;
    return handle;
}

QOSTC_EXPORT uint32_t qostc_delete_filter(uint32_t filter_handle) {
    uint32_t ref = 0u;
    uint32_t idx;
    uint32_t flow_idx;

    ensure_init();
    if (!get_handle_object_with_ref(filter_handle, ENUM_FILTER_TYPE, &ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    idx = ref & TC_REF_INDEX_MASK;

    flow_idx = g_filters[idx].flow_idx;
    if (flow_idx < TC_MAX_FLOWS && g_flows[flow_idx].filter_count > 0u) {
        g_flows[flow_idx].filter_count--;
    }

    g_filters[idx].state = TC_STATE_REMOVED;
    g_filters[idx].flags |= TC_FLAGS_REMOVED;
    (void)hf_release_internal(&g_hf, filter_handle);
    release_object_ref(ref);
    g_filters[idx].in_use = 0u;
    g_filters[idx].handle = TC_INVALID_HANDLE;

    g_stats.total_filters_deleted++;
    g_stats.last_error = NO_ERROR;
    return NO_ERROR;
}

QOSTC_EXPORT uint32_t qostc_mark_interface_closing(uint32_t ifc_handle, uint32_t state_to_mark) {
    /* Mirrors MarkAllNodesForClosing in net/qos/tc/dll/apiutil.c */
    uint32_t ifc_ref = 0u;
    uint32_t ifc_idx;
    uint32_t i;
    uint32_t j;
    uint32_t marked = 0u;

    ensure_init();
    if (state_to_mark != TC_STATE_FORCED_KERNELCLOSE &&
        state_to_mark != TC_STATE_EXIT_CLEANUP) {
        g_stats.last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (!get_handle_object(ifc_handle, ENUM_INTERFACE_TYPE, &ifc_ref)) {
        g_stats.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    ifc_idx = ifc_ref & TC_REF_INDEX_MASK;

    for (i = 0; i < TC_MAX_FLOWS; i++) {
        if (g_flows[i].in_use && g_flows[i].interface_idx == ifc_idx) {
            if (g_flows[i].state == TC_STATE_OPEN) {
                g_flows[i].state = state_to_mark;
                marked++;
            }
            for (j = 0; j < TC_MAX_FILTERS; j++) {
                if (g_filters[j].in_use && g_filters[j].flow_idx == i) {
                    if (g_filters[j].state == TC_STATE_OPEN) {
                        g_filters[j].state = state_to_mark;
                        marked++;
                    }
                }
            }
        }
    }

    g_stats.last_error = NO_ERROR;
    return marked;
}

QOSTC_EXPORT uint32_t qostc_get_object_type(uint32_t handle) {
    uint32_t found = 0u;
    uint32_t ref;
    ensure_init();
    ref = hf_deref(&g_hf, handle, &found);
    if (!found) {
        return 0u;
    }
    return get_object_type_for_ref(ref);
}

QOSTC_EXPORT uint32_t qostc_get_object_state(uint32_t handle) {
    uint32_t found = 0u;
    uint32_t ref;
    uint32_t tag;
    uint32_t idx;

    ensure_init();
    ref = hf_deref(&g_hf, handle, &found);
    if (!found) {
        return TC_STATE_INVALID;
    }
    tag = ref & 0xFFFF0000u;
    idx = ref & TC_REF_INDEX_MASK;
    if (tag == TC_REF_TAG_CLIENT && idx < TC_MAX_CLIENTS && g_clients[idx].in_use) {
        return g_clients[idx].state;
    }
    if (tag == TC_REF_TAG_INTERFACE && idx < TC_MAX_INTERFACES && g_ifcs[idx].in_use) {
        return g_ifcs[idx].state;
    }
    if (tag == TC_REF_TAG_FLOW && idx < TC_MAX_FLOWS && g_flows[idx].in_use) {
        return g_flows[idx].state;
    }
    if (tag == TC_REF_TAG_FILTER && idx < TC_MAX_FILTERS && g_filters[idx].in_use) {
        return g_filters[idx].state;
    }
    return TC_STATE_INVALID;
}

QOSTC_EXPORT uint32_t qostc_get_stat(uint32_t field_id) {
    ensure_init();
    switch (field_id) {
        case 0u: return g_stats.total_clients_created;
        case 1u: return g_stats.total_clients_deleted;
        case 2u: return g_stats.total_ifcs_opened;
        case 3u: return g_stats.total_ifcs_closed;
        case 4u: return g_stats.total_flows_added;
        case 5u: return g_stats.total_flows_modified;
        case 6u: return g_stats.total_flows_deleted;
        case 7u: return g_stats.total_filters_added;
        case 8u: return g_stats.total_filters_deleted;
        case 9u: return g_stats.flowspec_validations;
        case 10u: return g_stats.flowspec_failures;
        case 11u: return g_stats.last_error;
        default: return 0u;
    }
}
