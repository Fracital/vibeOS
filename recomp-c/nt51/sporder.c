/*
 * Standalone freestanding C->WASM port of NT 5.1 sporder.dll
 * (Winsock 2.2 Service Provider Order library).
 *
 * Source reference:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/sockets/winsock2/util/sporder/dll/dllmain.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/sockets/winsock2/util/sporder/dll/sporder.def
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/sockets/winsock2/util/sporder/exe/sporder.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winerror.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winsock2.h
 *
 * No libc, no imports, no 64-bit math, no struct copies that emit memcpy/memset.
 * All exported parameters use uint32_t / uint8_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* NT 5.1 dllmain.c line 25 */
#define SPORDER_MAX_ENTRIES 1000u

/* NT 5.1 winerror.h / winsock2.h constants */
#define SPORDER_ERROR_SUCCESS         0u
#define SPORDER_WSA_NOT_ENOUGH_MEMORY 8u      /* ERROR_NOT_ENOUGH_MEMORY */
#define SPORDER_ERROR_BUSY            170u
#define SPORDER_ERROR_NO_MORE_ITEMS   259u
#define SPORDER_WSAEINVAL             10022u
#define SPORDER_WSAEINVALIDPROVIDER   10105u
#define SPORDER_WSASYSCALLFAILURE     10107u
#define SPORDER_WSATRY_AGAIN          11002u

/* NT 5.1 winsock2.h constants */
#define SPORDER_MAX_PATH        260u
#define SPORDER_WSAPROTOCOL_LEN 255u
#define SPORDER_NS_ALL          0u
#define SPORDER_NS_DNS          12u

#define SPORDER_INVALID_INDEX   0xFFFFFFFFu
#define SPORDER_MATCH_SENTINEL  0xFFFFFFFFu

/* NT 5.1 GUID layout (16 bytes, little-endian Data1/Data2/Data3, byte Data4[8]) */
typedef struct {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t  data4[8];
} sporder_guid_t;

/* Compact projection of PACKED_CAT_ITEM / WSAPROTOCOL_INFOW from dllmain.c */
typedef struct {
    uint32_t catalog_entry_id;
    uint32_t address_family;
    uint32_t socket_type;
    uint32_t protocol;
    uint32_t service_flags1;
    uint32_t version;
    uint32_t chain_len;
} sporder_proto_item_t;

/* Compact projection of NSP_ITEM from dllmain.c */
typedef struct {
    sporder_guid_t provider_id;
    uint32_t       supported_namespace;
    uint32_t       enabled;
    uint32_t       stores_service_class_info;
    uint32_t       version;
} sporder_nsp_item_t;

/* Registry key names from NT 5.1 dllmain.c lines 93-107 */
static const char k_base_key[] =
    "SYSTEM\\CurrentControlSet\\Services\\WinSock2\\Parameters";
static const char k_protocol_catalog[] = "Protocol_Catalog9";
static const char k_namespace_catalog[] = "NameSpace_Catalog5";
static const char k_current_protocol_catalog[] = "Current_Protocol_Catalog";
static const char k_current_namespace_catalog[] = "Current_NameSpace_Catalog";
static const char k_catalog_entries[] = "Catalog_Entries";
static const char k_packed_item_keyname[] = "PackedCatalogItem";
static const char k_mutex_name[] = "sporder.dll";

static const char *const k_reg_keys[] = {
    k_base_key,
    k_protocol_catalog,
    k_namespace_catalog,
    k_current_protocol_catalog,
    k_current_namespace_catalog,
    k_catalog_entries,
    k_packed_item_keyname,
    k_mutex_name
};

#define SPORDER_REG_KEY_COUNT 8u

/* Static catalog state (BSS, keeps 64 KiB wasm stack clean) */
static sporder_proto_item_t g_proto_cat[SPORDER_MAX_ENTRIES];
static sporder_proto_item_t g_proto_tmp[SPORDER_MAX_ENTRIES];
static uint32_t g_proto_count;
static uint32_t g_proto_format_ok = 1u;
static uint32_t g_proto_mapping[SPORDER_MAX_ENTRIES];
static uint32_t g_proto_staged[SPORDER_MAX_ENTRIES];
static uint32_t g_proto_last_writes;

static sporder_nsp_item_t g_nsp_cat[SPORDER_MAX_ENTRIES];
static sporder_nsp_item_t g_nsp_tmp[SPORDER_MAX_ENTRIES];
static uint32_t g_nsp_count;
static uint32_t g_nsp_format_ok = 1u;
static uint32_t g_nsp_mapping[SPORDER_MAX_ENTRIES];
static sporder_guid_t g_nsp_staged[SPORDER_MAX_ENTRIES];
static uint32_t g_nsp_last_writes;

/* Shared validation arrays mirroring dwDummy / dwMapping in dllmain.c */
static uint32_t g_dummy[SPORDER_MAX_ENTRIES];
static uint32_t g_seen_src[SPORDER_MAX_ENTRIES];

/* Simulated sporder.dll named mutex state (dllmain.c lines 242-254, 836-848) */
static uint32_t g_mutex_busy;

/* Static scratch buffer for callers passing raw arrays to WSC* exports */
static uint8_t g_scratch[SPORDER_MAX_ENTRIES * 16u];

/* Operational statistics */
static uint32_t g_stat_calls;
static uint32_t g_stat_success;
static uint32_t g_stat_einval;
static uint32_t g_stat_busy;
static uint32_t g_stat_oom;
static uint32_t g_stat_proto_writes;
static uint32_t g_stat_nsp_writes;
static uint32_t g_stat_last_error;

static void zero_u32(uint32_t *buf, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        buf[i] = 0u;
    }
}

static void zero_bytes(uint8_t *buf, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        buf[i] = 0u;
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void copy_proto_item(sporder_proto_item_t *dst, const sporder_proto_item_t *src) {
    dst->catalog_entry_id = src->catalog_entry_id;
    dst->address_family   = src->address_family;
    dst->socket_type      = src->socket_type;
    dst->protocol         = src->protocol;
    dst->service_flags1   = src->service_flags1;
    dst->version          = src->version;
    dst->chain_len        = src->chain_len;
}

static void copy_guid(sporder_guid_t *dst, const sporder_guid_t *src) {
    uint32_t i;
    dst->data1 = src->data1;
    dst->data2 = src->data2;
    dst->data3 = src->data3;
    for (i = 0u; i < 8u; i++) {
        dst->data4[i] = src->data4[i];
    }
}

static void set_guid_words(sporder_guid_t *dst,
                           uint32_t data1,
                           uint32_t data23,
                           uint32_t data4_lo,
                           uint32_t data4_hi) {
    dst->data1 = data1;
    dst->data2 = (uint16_t)(data23 & 0xFFFFu);
    dst->data3 = (uint16_t)((data23 >> 16) & 0xFFFFu);
    dst->data4[0] = (uint8_t)(data4_lo & 0xFFu);
    dst->data4[1] = (uint8_t)((data4_lo >> 8) & 0xFFu);
    dst->data4[2] = (uint8_t)((data4_lo >> 16) & 0xFFu);
    dst->data4[3] = (uint8_t)((data4_lo >> 24) & 0xFFu);
    dst->data4[4] = (uint8_t)(data4_hi & 0xFFu);
    dst->data4[5] = (uint8_t)((data4_hi >> 8) & 0xFFu);
    dst->data4[6] = (uint8_t)((data4_hi >> 16) & 0xFFu);
    dst->data4[7] = (uint8_t)((data4_hi >> 24) & 0xFFu);
}

static void copy_nsp_item(sporder_nsp_item_t *dst, const sporder_nsp_item_t *src) {
    copy_guid(&dst->provider_id, &src->provider_id);
    dst->supported_namespace       = src->supported_namespace;
    dst->enabled                   = src->enabled;
    dst->stores_service_class_info = src->stores_service_class_info;
    dst->version                   = src->version;
}

/* GUIDEQUAL macro logic from NT 5.1 dllmain.c lines 649-660 */
static uint32_t guid_equal(const sporder_guid_t *a, const sporder_guid_t *b) {
    return (a->data1 == b->data1 &&
            a->data2 == b->data2 &&
            a->data3 == b->data3 &&
            a->data4[0] == b->data4[0] &&
            a->data4[1] == b->data4[1] &&
            a->data4[2] == b->data4[2] &&
            a->data4[3] == b->data4[3] &&
            a->data4[4] == b->data4[4] &&
            a->data4[5] == b->data4[5] &&
            a->data4[6] == b->data4[6] &&
            a->data4[7] == b->data4[7]) ? 1u : 0u;
}

static uint32_t fnv1a_u32(uint32_t hash, uint32_t value) {
    hash ^= (value & 0xFFu);
    hash *= 16777619u;
    hash ^= ((value >> 8) & 0xFFu);
    hash *= 16777619u;
    hash ^= ((value >> 16) & 0xFFu);
    hash *= 16777619u;
    hash ^= ((value >> 24) & 0xFFu);
    hash *= 16777619u;
    return hash;
}

static uint32_t record_error(uint32_t err) {
    g_stat_last_error = err;
    if (err == SPORDER_ERROR_SUCCESS) {
        g_stat_success++;
    } else if (err == SPORDER_WSAEINVAL) {
        g_stat_einval++;
    } else if (err == SPORDER_WSATRY_AGAIN || err == SPORDER_ERROR_BUSY) {
        g_stat_busy++;
    } else if (err == SPORDER_WSA_NOT_ENOUGH_MEMORY) {
        g_stat_oom++;
    }
    return err;
}

/* Public exports */

WASM_EXPORT void sporder_reset(void) {
    g_proto_count = 0u;
    g_proto_format_ok = 1u;
    g_proto_last_writes = 0u;

    g_nsp_count = 0u;
    g_nsp_format_ok = 1u;
    g_nsp_last_writes = 0u;

    g_mutex_busy = 0u;

    g_stat_calls = 0u;
    g_stat_success = 0u;
    g_stat_einval = 0u;
    g_stat_busy = 0u;
    g_stat_oom = 0u;
    g_stat_proto_writes = 0u;
    g_stat_nsp_writes = 0u;
    g_stat_last_error = SPORDER_ERROR_SUCCESS;

    zero_u32(g_proto_mapping, SPORDER_MAX_ENTRIES);
    zero_u32(g_proto_staged, SPORDER_MAX_ENTRIES);
    zero_u32(g_nsp_mapping, SPORDER_MAX_ENTRIES);
    zero_u32(g_dummy, SPORDER_MAX_ENTRIES);
    zero_u32(g_seen_src, SPORDER_MAX_ENTRIES);
    zero_bytes(g_scratch, 256u);
}

WASM_EXPORT void sporder_init(void) {
    sporder_reset();
}

WASM_EXPORT uint32_t sporder_get_max_entries(void) {
    return SPORDER_MAX_ENTRIES;
}

WASM_EXPORT uint32_t sporder_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t sporder_get_error_code(uint32_t which) {
    switch (which) {
    case 0u: return SPORDER_ERROR_SUCCESS;
    case 1u: return SPORDER_WSA_NOT_ENOUGH_MEMORY;
    case 2u: return SPORDER_ERROR_BUSY;
    case 3u: return SPORDER_WSAEINVAL;
    case 4u: return SPORDER_WSASYSCALLFAILURE;
    case 5u: return SPORDER_WSATRY_AGAIN;
    case 6u: return SPORDER_ERROR_NO_MORE_ITEMS;
    case 7u: return SPORDER_WSAEINVALIDPROVIDER;
    default: return SPORDER_INVALID_INDEX;
    }
}

WASM_EXPORT void sporder_set_mutex_busy(uint32_t busy) {
    g_mutex_busy = busy ? 1u : 0u;
}

WASM_EXPORT uint32_t sporder_get_mutex_busy(void) {
    return g_mutex_busy;
}

WASM_EXPORT void sporder_set_proto_catalog_format(uint32_t format_ok) {
    g_proto_format_ok = format_ok ? 1u : 0u;
}

WASM_EXPORT void sporder_set_nsp_catalog_format(uint32_t format_ok) {
    g_nsp_format_ok = format_ok ? 1u : 0u;
}

WASM_EXPORT uint32_t sporder_get_reg_key_char(uint32_t key_id, uint32_t offset) {
    const char *s;
    uint32_t i = 0u;
    if (key_id >= SPORDER_REG_KEY_COUNT) {
        return 0u;
    }
    s = k_reg_keys[key_id];
    while (i < offset) {
        if (s[i] == '\0') {
            return 0u;
        }
        i++;
    }
    return (uint32_t)(uint8_t)s[i];
}

/* Protocol catalog operations (Protocol_Catalog9) */

WASM_EXPORT uint32_t sporder_proto_add(uint32_t catalog_entry_id,
                           uint32_t address_family,
                           uint32_t socket_type,
                           uint32_t protocol,
                           uint32_t service_flags1,
                           uint32_t version,
                           uint32_t chain_len) {
    uint32_t idx;
    if (g_proto_count >= SPORDER_MAX_ENTRIES) {
        return SPORDER_INVALID_INDEX;
    }
    idx = g_proto_count;
    g_proto_cat[idx].catalog_entry_id = catalog_entry_id;
    g_proto_cat[idx].address_family   = address_family;
    g_proto_cat[idx].socket_type      = socket_type;
    g_proto_cat[idx].protocol         = protocol;
    g_proto_cat[idx].service_flags1   = service_flags1;
    g_proto_cat[idx].version          = version;
    g_proto_cat[idx].chain_len        = chain_len;
    g_proto_mapping[idx] = idx;
    g_proto_count++;
    return idx;
}

WASM_EXPORT uint32_t sporder_proto_count(void) {
    return g_proto_count;
}

WASM_EXPORT uint32_t sporder_proto_get_id(uint32_t index) {
    if (index >= g_proto_count) {
        return 0u;
    }
    return g_proto_cat[index].catalog_entry_id;
}

WASM_EXPORT uint32_t sporder_proto_find_by_id(uint32_t catalog_entry_id) {
    uint32_t i;
    for (i = 0u; i < g_proto_count; i++) {
        if (g_proto_cat[i].catalog_entry_id == catalog_entry_id) {
            return i;
        }
    }
    return SPORDER_INVALID_INDEX;
}

WASM_EXPORT uint32_t sporder_proto_get_field(uint32_t index, uint32_t field) {
    if (index >= g_proto_count) {
        return 0u;
    }
    switch (field) {
    case 0u: return g_proto_cat[index].catalog_entry_id;
    case 1u: return g_proto_cat[index].address_family;
    case 2u: return g_proto_cat[index].socket_type;
    case 3u: return g_proto_cat[index].protocol;
    case 4u: return g_proto_cat[index].service_flags1;
    case 5u: return g_proto_cat[index].version;
    case 6u: return g_proto_cat[index].chain_len;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t sporder_proto_swap(uint32_t index_a, uint32_t index_b) {
    sporder_proto_item_t tmp;
    if (index_a >= g_proto_count || index_b >= g_proto_count) {
        return record_error(SPORDER_WSAEINVAL);
    }
    if (index_a != index_b) {
        copy_proto_item(&tmp, &g_proto_cat[index_a]);
        copy_proto_item(&g_proto_cat[index_a], &g_proto_cat[index_b]);
        copy_proto_item(&g_proto_cat[index_b], &tmp);
    }
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT uint32_t sporder_proto_move(uint32_t from_index, uint32_t to_index) {
    sporder_proto_item_t saved;
    uint32_t i;
    if (from_index >= g_proto_count || to_index >= g_proto_count) {
        return record_error(SPORDER_WSAEINVAL);
    }
    if (from_index == to_index) {
        return record_error(SPORDER_ERROR_SUCCESS);
    }
    copy_proto_item(&saved, &g_proto_cat[from_index]);
    if (from_index < to_index) {
        for (i = from_index; i < to_index; i++) {
            copy_proto_item(&g_proto_cat[i], &g_proto_cat[i + 1u]);
        }
    } else {
        for (i = from_index; i > to_index; i--) {
            copy_proto_item(&g_proto_cat[i], &g_proto_cat[i - 1u]);
        }
    }
    copy_proto_item(&g_proto_cat[to_index], &saved);
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT void sporder_proto_stage_order_at(uint32_t slot, uint32_t catalog_entry_id) {
    if (slot < SPORDER_MAX_ENTRIES) {
        g_proto_staged[slot] = catalog_entry_id;
    }
}

/*
 * Strict bijection check for staged protocol IDs.
 * Note: NT 5.1 dllmain.c lines 455-475 only checks dwDummy[j] == -1, which
 * can pass duplicates if another valid ID is omitted. This helper detects
 * both missing and duplicate entries.
 */
WASM_EXPORT uint32_t sporder_validate_strict_proto_order(uint32_t num_entries) {
    uint32_t i;
    uint32_t j;
    if (num_entries > SPORDER_MAX_ENTRIES) {
        return SPORDER_WSA_NOT_ENOUGH_MEMORY;
    }
    if (num_entries != g_proto_count) {
        return SPORDER_WSAEINVAL;
    }
    zero_u32(g_dummy, num_entries);
    zero_u32(g_seen_src, num_entries);
    for (i = 0u; i < num_entries; i++) {
        for (j = 0u; j < num_entries; j++) {
            if (g_proto_cat[i].catalog_entry_id == g_proto_staged[j]) {
                g_dummy[j] = SPORDER_MATCH_SENTINEL;
                g_seen_src[i] = SPORDER_MATCH_SENTINEL;
            }
        }
    }
    for (i = 0u; i < num_entries; i++) {
        if (g_dummy[i] != SPORDER_MATCH_SENTINEL ||
            g_seen_src[i] != SPORDER_MATCH_SENTINEL) {
            return SPORDER_WSAEINVAL;
        }
    }
    return SPORDER_ERROR_SUCCESS;
}

/*
 * Core WSCWriteProviderOrder algorithm from NT 5.1 dllmain.c lines 225-525.
 * Returns WSATRY_AGAIN when the sporder.dll mutex is held.
 */
static uint32_t apply_provider_order_internal(const uint32_t *ids, uint32_t num_entries) {
    uint32_t i;
    uint32_t j;
    uint32_t writes = 0u;

    g_stat_calls++;

    if (num_entries > SPORDER_MAX_ENTRIES) {
        return record_error(SPORDER_WSA_NOT_ENOUGH_MEMORY);
    }

    if (g_mutex_busy) {
        return record_error(SPORDER_WSATRY_AGAIN);
    }

    if (!g_proto_format_ok) {
        return record_error(SPORDER_WSAEINVAL);
    }

    if (num_entries != g_proto_count) {
        return record_error(SPORDER_WSAEINVAL);
    }

    zero_u32(g_dummy, num_entries);
    zero_u32(g_proto_mapping, num_entries);

    for (i = 0u; i < num_entries; i++) {
        for (j = 0u; j < num_entries; j++) {
            if (g_proto_cat[i].catalog_entry_id == ids[j]) {
                g_dummy[j] = SPORDER_MATCH_SENTINEL;
                g_proto_mapping[j] = i;
            }
        }
    }

    for (j = 0u; j < num_entries; j++) {
        if (g_dummy[j] != SPORDER_MATCH_SENTINEL) {
            return record_error(SPORDER_WSAEINVAL);
        }
    }

    for (i = 0u; i < num_entries; i++) {
        copy_proto_item(&g_proto_tmp[i], &g_proto_cat[i]);
    }

    for (i = 0u; i < num_entries; i++) {
        if (g_proto_mapping[i] != i) {
            copy_proto_item(&g_proto_cat[i], &g_proto_tmp[g_proto_mapping[i]]);
            writes++;
        }
    }

    g_proto_last_writes = writes;
    g_stat_proto_writes += writes;
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT uint32_t sporder_proto_apply_staged_order(uint32_t num_entries) {
    return apply_provider_order_internal(g_proto_staged, num_entries);
}

WASM_EXPORT uint32_t WSCWriteProviderOrder(uint32_t order_ptr, uint32_t num_entries) {
    const uint8_t *raw;
    uint32_t i;
    if (num_entries > SPORDER_MAX_ENTRIES) {
        g_stat_calls++;
        return record_error(SPORDER_WSA_NOT_ENOUGH_MEMORY);
    }
    if (order_ptr == 0u && num_entries != 0u) {
        g_stat_calls++;
        return record_error(SPORDER_WSAEINVAL);
    }
    raw = (const uint8_t *)(uintptr_t)order_ptr;
    for (i = 0u; i < num_entries; i++) {
        g_proto_staged[i] = read_u32_le(raw + (i * 4u));
    }
    return apply_provider_order_internal(g_proto_staged, num_entries);
}

WASM_EXPORT uint32_t sporder_proto_get_last_writes(void) {
    return g_proto_last_writes;
}

WASM_EXPORT uint32_t sporder_proto_get_mapping_at(uint32_t index) {
    if (index >= g_proto_count) {
        return SPORDER_INVALID_INDEX;
    }
    return g_proto_mapping[index];
}

WASM_EXPORT uint32_t sporder_proto_get_checksum(void) {
    uint32_t h = 2166136261u;
    uint32_t i;
    for (i = 0u; i < g_proto_count; i++) {
        h = fnv1a_u32(h, g_proto_cat[i].catalog_entry_id);
        h = fnv1a_u32(h, g_proto_cat[i].address_family);
        h = fnv1a_u32(h, g_proto_cat[i].socket_type);
        h = fnv1a_u32(h, g_proto_cat[i].protocol);
    }
    return h;
}

/* Name-space catalog operations (NameSpace_Catalog5) */

WASM_EXPORT uint32_t sporder_nsp_add(uint32_t data1,
                         uint32_t data23,
                         uint32_t data4_lo,
                         uint32_t data4_hi,
                         uint32_t namespace_id,
                         uint32_t enabled,
                         uint32_t stores_class_info,
                         uint32_t version) {
    uint32_t idx;
    if (g_nsp_count >= SPORDER_MAX_ENTRIES) {
        return SPORDER_INVALID_INDEX;
    }
    idx = g_nsp_count;
    set_guid_words(&g_nsp_cat[idx].provider_id, data1, data23, data4_lo, data4_hi);
    g_nsp_cat[idx].supported_namespace       = namespace_id;
    g_nsp_cat[idx].enabled                   = enabled ? 1u : 0u;
    g_nsp_cat[idx].stores_service_class_info = stores_class_info ? 1u : 0u;
    g_nsp_cat[idx].version                   = version;
    g_nsp_mapping[idx] = idx;
    g_nsp_count++;
    return idx;
}

WASM_EXPORT uint32_t sporder_nsp_count(void) {
    return g_nsp_count;
}

WASM_EXPORT uint32_t sporder_nsp_find_by_guid(uint32_t data1,
                                  uint32_t data23,
                                  uint32_t data4_lo,
                                  uint32_t data4_hi) {
    sporder_guid_t target;
    uint32_t i;
    set_guid_words(&target, data1, data23, data4_lo, data4_hi);
    for (i = 0u; i < g_nsp_count; i++) {
        if (guid_equal(&g_nsp_cat[i].provider_id, &target)) {
            return i;
        }
    }
    return SPORDER_INVALID_INDEX;
}

WASM_EXPORT uint32_t sporder_nsp_get_field(uint32_t index, uint32_t field) {
    if (index >= g_nsp_count) {
        return 0u;
    }
    switch (field) {
    case 0u: return g_nsp_cat[index].provider_id.data1;
    case 1u: return ((uint32_t)g_nsp_cat[index].provider_id.data2) |
                    ((uint32_t)g_nsp_cat[index].provider_id.data3 << 16);
    case 2u: return g_nsp_cat[index].supported_namespace;
    case 3u: return g_nsp_cat[index].enabled;
    case 4u: return g_nsp_cat[index].stores_service_class_info;
    case 5u: return g_nsp_cat[index].version;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t sporder_nsp_set_enabled(uint32_t index, uint32_t enabled) {
    if (index >= g_nsp_count) {
        return record_error(SPORDER_WSAEINVAL);
    }
    g_nsp_cat[index].enabled = enabled ? 1u : 0u;
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT uint32_t sporder_nsp_enabled_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < g_nsp_count; i++) {
        if (g_nsp_cat[i].enabled) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t sporder_nsp_move(uint32_t from_index, uint32_t to_index) {
    sporder_nsp_item_t saved;
    uint32_t i;
    if (from_index >= g_nsp_count || to_index >= g_nsp_count) {
        return record_error(SPORDER_WSAEINVAL);
    }
    if (from_index == to_index) {
        return record_error(SPORDER_ERROR_SUCCESS);
    }
    copy_nsp_item(&saved, &g_nsp_cat[from_index]);
    if (from_index < to_index) {
        for (i = from_index; i < to_index; i++) {
            copy_nsp_item(&g_nsp_cat[i], &g_nsp_cat[i + 1u]);
        }
    } else {
        for (i = from_index; i > to_index; i--) {
            copy_nsp_item(&g_nsp_cat[i], &g_nsp_cat[i - 1u]);
        }
    }
    copy_nsp_item(&g_nsp_cat[to_index], &saved);
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT void sporder_nsp_stage_guid_at(uint32_t slot,
                               uint32_t data1,
                               uint32_t data23,
                               uint32_t data4_lo,
                               uint32_t data4_hi) {
    if (slot < SPORDER_MAX_ENTRIES) {
        set_guid_words(&g_nsp_staged[slot], data1, data23, data4_lo, data4_hi);
    }
}

WASM_EXPORT uint32_t sporder_validate_guid_equal(uint32_t idx_a, uint32_t idx_b) {
    if (idx_a >= g_nsp_count || idx_b >= g_nsp_count) {
        return 0u;
    }
    return guid_equal(&g_nsp_cat[idx_a].provider_id, &g_nsp_cat[idx_b].provider_id);
}

/*
 * Core WSCWriteNameSpaceOrder algorithm from NT 5.1 dllmain.c lines 828-1122.
 * Returns ERROR_BUSY (170) when the sporder.dll mutex is held, matching line 844.
 */
static uint32_t apply_namespace_order_internal(const sporder_guid_t *guids, uint32_t num_entries) {
    uint32_t i;
    uint32_t j;
    uint32_t writes = 0u;

    g_stat_calls++;

    if (num_entries > SPORDER_MAX_ENTRIES) {
        return record_error(SPORDER_WSA_NOT_ENOUGH_MEMORY);
    }

    if (g_mutex_busy) {
        return record_error(SPORDER_ERROR_BUSY);
    }

    if (!g_nsp_format_ok) {
        return record_error(SPORDER_WSAEINVAL);
    }

    if (num_entries != g_nsp_count) {
        return record_error(SPORDER_WSAEINVAL);
    }

    zero_u32(g_dummy, num_entries);
    zero_u32(g_nsp_mapping, num_entries);

    for (i = 0u; i < num_entries; i++) {
        for (j = 0u; j < num_entries; j++) {
            if (guid_equal(&g_nsp_cat[i].provider_id, &guids[j])) {
                g_dummy[j] = SPORDER_MATCH_SENTINEL;
                g_nsp_mapping[j] = i;
            }
        }
    }

    for (j = 0u; j < num_entries; j++) {
        if (g_dummy[j] != SPORDER_MATCH_SENTINEL) {
            return record_error(SPORDER_WSAEINVAL);
        }
    }

    for (i = 0u; i < num_entries; i++) {
        copy_nsp_item(&g_nsp_tmp[i], &g_nsp_cat[i]);
    }

    for (i = 0u; i < num_entries; i++) {
        if (g_nsp_mapping[i] != i) {
            copy_nsp_item(&g_nsp_cat[i], &g_nsp_tmp[g_nsp_mapping[i]]);
            writes++;
        }
    }

    g_nsp_last_writes = writes;
    g_stat_nsp_writes += writes;
    return record_error(SPORDER_ERROR_SUCCESS);
}

WASM_EXPORT uint32_t sporder_nsp_apply_staged_order(uint32_t num_entries) {
    return apply_namespace_order_internal(g_nsp_staged, num_entries);
}

WASM_EXPORT uint32_t WSCWriteNameSpaceOrder(uint32_t guid_array_ptr, uint32_t num_entries) {
    const uint8_t *raw;
    uint32_t i;
    if (num_entries > SPORDER_MAX_ENTRIES) {
        g_stat_calls++;
        return record_error(SPORDER_WSA_NOT_ENOUGH_MEMORY);
    }
    if (guid_array_ptr == 0u && num_entries != 0u) {
        g_stat_calls++;
        return record_error(SPORDER_WSAEINVAL);
    }
    raw = (const uint8_t *)(uintptr_t)guid_array_ptr;
    for (i = 0u; i < num_entries; i++) {
        const uint8_t *p = raw + (i * 16u);
        uint32_t data1 = read_u32_le(p);
        uint32_t data23 = read_u32_le(p + 4u);
        uint32_t data4_lo = read_u32_le(p + 8u);
        uint32_t data4_hi = read_u32_le(p + 12u);
        set_guid_words(&g_nsp_staged[i], data1, data23, data4_lo, data4_hi);
    }
    return apply_namespace_order_internal(g_nsp_staged, num_entries);
}

WASM_EXPORT uint32_t sporder_nsp_get_last_writes(void) {
    return g_nsp_last_writes;
}

WASM_EXPORT uint32_t sporder_nsp_get_mapping_at(uint32_t index) {
    if (index >= g_nsp_count) {
        return SPORDER_INVALID_INDEX;
    }
    return g_nsp_mapping[index];
}

WASM_EXPORT uint32_t sporder_nsp_get_checksum(void) {
    uint32_t h = 2166136261u;
    uint32_t i;
    for (i = 0u; i < g_nsp_count; i++) {
        h = fnv1a_u32(h, g_nsp_cat[i].provider_id.data1);
        h = fnv1a_u32(h, g_nsp_cat[i].supported_namespace);
        h = fnv1a_u32(h, g_nsp_cat[i].enabled);
    }
    return h;
}

WASM_EXPORT uint32_t sporder_get_stat(uint32_t which) {
    switch (which) {
    case 0u: return g_stat_calls;
    case 1u: return g_stat_success;
    case 2u: return g_stat_einval;
    case 3u: return g_stat_busy;
    case 4u: return g_stat_oom;
    case 5u: return g_stat_proto_writes;
    case 6u: return g_stat_nsp_writes;
    case 7u: return g_stat_last_error;
    default: return 0u;
    }
}
