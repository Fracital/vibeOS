/*
 * Modern Windows ntdll.dll ETW / TraceLogging core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK evntprov.h:
 *     REGHANDLE, EVENT_DESCRIPTOR, EVENT_DATA_DESCRIPTOR,
 *     EVENT_DATA_DESCRIPTOR_TYPE_*, EVENT_ACTIVITY_CTRL_*,
 *     EVENT_INFO_CLASS, MAX_EVENT_DATA_DESCRIPTORS,
 *     EtwEventRegister, EtwEventUnregister, EtwEventSetInformation,
 *     EtwEventEnabled, EtwEventProviderEnabled,
 *     EtwEventWrite, EtwEventWriteEx, EtwEventWriteTransfer,
 *     EtwEventWriteString, EtwEventWriteNoRegistration,
 *     EtwEventActivityIdControl.
 *   - Windows SDK evntrace.h:
 *     TRACE_LEVEL_*, EVENT_CONTROL_CODE_*, EVENT_ENABLE_PROPERTY_*.
 *   - Windows SDK TraceLoggingProvider.h:
 *     TlgInType, TlgOutType, TlgInChain/Ccount/Vcount/Custom flags,
 *     self-describing provider metadata (Size + Name + Trait TLV) and
 *     event metadata (Size + Tag + EventName + Field TLV) wire format.
 *   - Windows SDK winerror.h:
 *     ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_INVALID_DATA,
 *     ERROR_BAD_LENGTH, ERROR_INVALID_PARAMETER, ERROR_INSUFFICIENT_BUFFER,
 *     ERROR_MORE_DATA, ERROR_NOT_FOUND, ERROR_NO_SYSTEM_RESOURCES.
 *
 * Notes on standalone behavior:
 *   - Zero imports, static pools only, plain ASCII only.
 *   - Timestamps use a monotonic 100ns counter unless set by EtwSetClock.
 *   - Activity ID generation uses a seedable SplitMix64/xorshift64* PRNG
 *     with RFC 4122 version 4 / variant 1 bits set.
 *   - Ring buffer stores up to ETW_RING_CAPACITY events and copies up to
 *     ETW_EVENT_MAX_PAYLOAD bytes of payload per event while recording the
 *     full original payload length.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / ETW base types (ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t ULONG;
typedef uint32_t DWORD;
typedef uint64_t ULONGLONG;
typedef uint64_t REGHANDLE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- winerror.h status codes ---- */

#define ERROR_SUCCESS             0u
#define ERROR_INVALID_HANDLE      6u
#define ERROR_INVALID_DATA        13u
#define ERROR_BAD_LENGTH          24u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_MORE_DATA           234u
#define ERROR_NOT_FOUND           1168u
#define ERROR_NO_SYSTEM_RESOURCES 1450u

/* ---- evntrace.h levels, control codes, and enable properties ---- */

#define TRACE_LEVEL_NONE        0u
#define TRACE_LEVEL_CRITICAL    1u
#define TRACE_LEVEL_ERROR       2u
#define TRACE_LEVEL_WARNING     3u
#define TRACE_LEVEL_INFORMATION 4u
#define TRACE_LEVEL_VERBOSE     5u
#define TRACE_LEVEL_RESERVED6   6u
#define TRACE_LEVEL_RESERVED7   7u
#define TRACE_LEVEL_RESERVED8   8u
#define TRACE_LEVEL_RESERVED9   9u

#define EVENT_CONTROL_CODE_DISABLE_PROVIDER 0u
#define EVENT_CONTROL_CODE_ENABLE_PROVIDER  1u
#define EVENT_CONTROL_CODE_CAPTURE_STATE    2u

#define EVENT_ENABLE_PROPERTY_SID                     0x00000001u
#define EVENT_ENABLE_PROPERTY_TS_ID                   0x00000002u
#define EVENT_ENABLE_PROPERTY_STACK_TRACE             0x00000004u
#define EVENT_ENABLE_PROPERTY_PSM_KEY                 0x00000008u
#define EVENT_ENABLE_PROPERTY_IGNORE_KEYWORD_0        0x00000010u
#define EVENT_ENABLE_PROPERTY_PROVIDER_GROUP          0x00000020u
#define EVENT_ENABLE_PROPERTY_ENABLE_KEYWORD_0        0x00000040u
#define EVENT_ENABLE_PROPERTY_PROCESS_START_KEY       0x00000080u
#define EVENT_ENABLE_PROPERTY_EVENT_KEY               0x00000100u
#define EVENT_ENABLE_PROPERTY_EXCLUDE_INPRIVATE       0x00000200u
#define EVENT_ENABLE_PROPERTY_ENABLE_SILOS            0x00000400u
#define EVENT_ENABLE_PROPERTY_SOURCE_CONTAINER_TRACKING 0x00000800u

/* ---- evntprov.h descriptor types and activity ID controls ---- */

#define EVENT_DATA_DESCRIPTOR_TYPE_NONE               0u
#define EVENT_DATA_DESCRIPTOR_TYPE_EVENT_METADATA     1u
#define EVENT_DATA_DESCRIPTOR_TYPE_PROVIDER_METADATA  2u
#define EVENT_DATA_DESCRIPTOR_TYPE_TIMESTAMP_OVERRIDE 3u

#define EVENT_ACTIVITY_CTRL_GET_ID        1u
#define EVENT_ACTIVITY_CTRL_SET_ID        2u
#define EVENT_ACTIVITY_CTRL_CREATE_ID     3u
#define EVENT_ACTIVITY_CTRL_GET_SET_ID    4u
#define EVENT_ACTIVITY_CTRL_CREATE_SET_ID 5u

#define EVENT_INFO_CLASS_BINARY_TRACK_INFO     0u
#define EVENT_INFO_CLASS_SET_RESERVED1         1u
#define EVENT_INFO_CLASS_SET_TRAITS            2u
#define EVENT_INFO_CLASS_USE_DESCRIPTOR_TYPE   3u
#define EVENT_INFO_CLASS_MAX                   4u

#define MAX_EVENT_DATA_DESCRIPTORS 128u
#define MAX_EVENT_DATA_SIZE        65482u

/* ---- TraceLoggingProvider.h InType / OutType constants ---- */

#define TLG_IN_NULL                 0u
#define TLG_IN_UNICODESTRING        1u
#define TLG_IN_ANSISTRING           2u
#define TLG_IN_INT8                 3u
#define TLG_IN_UINT8                4u
#define TLG_IN_INT16                5u
#define TLG_IN_UINT16               6u
#define TLG_IN_INT32                7u
#define TLG_IN_UINT32               8u
#define TLG_IN_INT64                9u
#define TLG_IN_UINT64               10u
#define TLG_IN_FLOAT                11u
#define TLG_IN_DOUBLE               12u
#define TLG_IN_BOOL32               13u
#define TLG_IN_BINARY               14u
#define TLG_IN_GUID                 15u
#define TLG_IN_POINTER_UNSUPPORTED  16u
#define TLG_IN_FILETIME             17u
#define TLG_IN_SYSTEMTIME           18u
#define TLG_IN_SID                  19u
#define TLG_IN_HEXINT32             20u
#define TLG_IN_HEXINT64             21u
#define TLG_IN_COUNTEDSTRING        22u
#define TLG_IN_COUNTEDANSISTRING    23u
#define TLG_IN_STRUCT               24u
#define TLG_IN_COUNTEDBINARY        25u

#define TLG_IN_TYPE_MASK            0x1Fu
#define TLG_IN_CCOUNT               0x20u
#define TLG_IN_VCOUNT               0x40u
#define TLG_IN_CUSTOM               0x60u
#define TLG_IN_COUNT_MASK           0x60u
#define TLG_IN_CHAIN                0x80u

#define TLG_OUT_NULL                0u
#define TLG_OUT_NOPRINT             1u
#define TLG_OUT_STRING              2u
#define TLG_OUT_BOOLEAN             3u
#define TLG_OUT_HEX                 4u
#define TLG_OUT_PID                 5u
#define TLG_OUT_TID                 6u
#define TLG_OUT_PORT                7u
#define TLG_OUT_IPV4                8u
#define TLG_OUT_IPV6                9u
#define TLG_OUT_SOCKETADDRESS       10u
#define TLG_OUT_XML                 11u
#define TLG_OUT_JSON                12u
#define TLG_OUT_WIN32ERROR          13u
#define TLG_OUT_NTSTATUS            14u
#define TLG_OUT_HRESULT             15u
#define TLG_OUT_FILETIME            16u
#define TLG_OUT_SIGNED              17u
#define TLG_OUT_UNSIGNED            18u
#define TLG_OUT_UTF8                35u

#define TLG_OUT_TYPE_MASK           0x7Fu
#define TLG_OUT_CHAIN               0x80u

/* ---- Windows SDK structures ---- */

typedef struct ETW_GUID {
    uint32_t Data1;
    uint16_t Data2;
    uint16_t Data3;
    uint8_t  Data4[8];
} ETW_GUID;

typedef struct ETW_EVENT_DESCRIPTOR {
    uint16_t Id;
    uint8_t  Version;
    uint8_t  Channel;
    uint8_t  Level;
    uint8_t  Opcode;
    uint16_t Task;
    uint64_t Keyword;
} ETW_EVENT_DESCRIPTOR;

typedef struct ETW_EVENT_DATA_DESCRIPTOR {
    uint64_t Ptr;
    uint32_t Size;
    uint32_t Type;
} ETW_EVENT_DATA_DESCRIPTOR;

/* ABI layout checks matching Windows evntprov.h */
_Static_assert(sizeof(ETW_GUID) == 16u, "GUID must be 16 bytes");
_Static_assert(sizeof(ETW_EVENT_DESCRIPTOR) == 16u, "EVENT_DESCRIPTOR must be 16 bytes");
_Static_assert(sizeof(ETW_EVENT_DATA_DESCRIPTOR) == 16u, "EVENT_DATA_DESCRIPTOR must be 16 bytes");

/* ---- Static pool configuration ---- */

#define ETW_MAX_PROVIDERS      64u
#define ETW_MAX_TRAITS_BYTES   128u
#define ETW_RING_CAPACITY      128u
#define ETW_RING_MASK          (ETW_RING_CAPACITY - 1u)
#define ETW_EVENT_MAX_PAYLOAD  512u
#define ETW_SCRATCH_SIZE       4096u
#define ETW_HANDLE_MAGIC_SHIFT 32u
#define ETW_HANDLE_MAGIC_MASK  0xFFFFFFFFu

typedef struct ETW_PROVIDER_SLOT {
    uint8_t  in_use;
    uint8_t  enabled;
    uint8_t  enable_level;
    uint8_t  use_descriptor_type;
    uint32_t generation;
    uint32_t enable_property;
    uint32_t flags;
    uint32_t traits_size;
    uint32_t events_written;
    uint32_t events_filtered;
    uint32_t capture_count;
    uint64_t match_any_keyword;
    uint64_t match_all_keyword;
    uint64_t context_ptr;
    ETW_GUID provider_id;
    uint8_t  traits[ETW_MAX_TRAITS_BYTES];
} ETW_PROVIDER_SLOT;

typedef struct ETW_RING_RECORD {
    uint64_t             sequence;
    uint64_t             timestamp_100ns;
    uint64_t             reg_handle;
    ETW_GUID             provider_id;
    ETW_GUID             activity_id;
    ETW_GUID             related_activity_id;
    ETW_EVENT_DESCRIPTOR descriptor;
    uint32_t             filter;
    uint32_t             flags;
    uint32_t             data_count;
    uint32_t             payload_total_size;
    uint32_t             payload_stored_size;
    uint32_t             has_related_activity;
    uint32_t             has_event_metadata;
    uint32_t             truncated;
    uint8_t              payload[ETW_EVENT_MAX_PAYLOAD];
} ETW_RING_RECORD;

typedef struct ETW_EVENT_HEADER_OUT {
    uint64_t             sequence;
    uint64_t             timestamp_100ns;
    uint64_t             reg_handle;
    ETW_GUID             provider_id;
    ETW_GUID             activity_id;
    ETW_GUID             related_activity_id;
    ETW_EVENT_DESCRIPTOR descriptor;
    uint32_t             filter;
    uint32_t             flags;
    uint32_t             data_count;
    uint32_t             payload_total_size;
    uint32_t             payload_stored_size;
    uint32_t             has_related_activity;
    uint32_t             has_event_metadata;
    uint32_t             truncated;
} ETW_EVENT_HEADER_OUT;

/* ---- Global static state ---- */

static ETW_PROVIDER_SLOT g_providers[ETW_MAX_PROVIDERS];
static ETW_RING_RECORD   g_ring[ETW_RING_CAPACITY];
static uint8_t           g_scratch[ETW_SCRATCH_SIZE];

static uint32_t g_next_generation = 1u;
static uint32_t g_provider_count  = 0u;
static uint32_t g_ring_head       = 0u;
static uint32_t g_ring_count      = 0u;
static uint64_t g_total_written   = 0u;
static uint64_t g_total_dropped   = 0u;
static uint64_t g_clock_100ns     = 133800000000000000ull;
static uint32_t g_clock_override  = 0u;
static uint64_t g_rng_state       = 0x9E3779B97F4A7C15ull;
static ETW_GUID g_current_activity;

/* ---- Internal freestanding memory helpers ---- */

INTERNAL void etw_mem_zero(void *dst, size_t n) {
    uint8_t *p = (uint8_t *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void etw_mem_copy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    size_t i;
    if (d == s || n == 0u) {
        return;
    }
    if (d < s) {
        for (i = 0u; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            d[i - 1u] = s[i - 1u];
        }
    }
}

INTERNAL uint32_t etw_guid_equal(const ETW_GUID *a, const ETW_GUID *b) {
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    size_t i;
    if (a == NULL || b == NULL) {
        return 0u;
    }
    for (i = 0u; i < 16u; i++) {
        if (pa[i] != pb[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL uint32_t etw_guid_is_zero(const ETW_GUID *g) {
    const uint8_t *p = (const uint8_t *)g;
    size_t i;
    if (g == NULL) {
        return 1u;
    }
    for (i = 0u; i < 16u; i++) {
        if (p[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL uint16_t etw_read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8u));
}

INTERNAL void etw_write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
}

INTERNAL uint64_t etw_read_u64_le(const uint8_t *p) {
    uint64_t v = 0u;
    size_t i;
    for (i = 0u; i < 8u; i++) {
        v |= ((uint64_t)p[i]) << (i * 8u);
    }
    return v;
}

INTERNAL uint64_t etw_next_timestamp(void) {
    uint64_t ts = g_clock_100ns;
    if (g_clock_override == 0u) {
        g_clock_100ns += 10u; /* 1 us default step */
    }
    return ts;
}

INTERNAL uint64_t etw_rng_next(void) {
    uint64_t x = g_rng_state;
    if (x == 0u) {
        x = 0x9E3779B97F4A7C15ull;
    }
    x ^= x >> 12u;
    x ^= x << 25u;
    x ^= x >> 27u;
    g_rng_state = x;
    return x * 0x2545F4914F6CDD1Dull;
}

INTERNAL void etw_generate_guid(ETW_GUID *out) {
    uint64_t lo = etw_rng_next();
    uint64_t hi = etw_rng_next();
    uint8_t *p = (uint8_t *)out;
    size_t i;
    for (i = 0u; i < 8u; i++) {
        p[i] = (uint8_t)((lo >> (i * 8u)) & 0xFFu);
        p[i + 8u] = (uint8_t)((hi >> (i * 8u)) & 0xFFu);
    }
    /* RFC 4122 version 4 and variant 1 bits */
    out->Data3 = (uint16_t)((out->Data3 & 0x0FFFu) | 0x4000u);
    out->Data4[0] = (uint8_t)((out->Data4[0] & 0x3Fu) | 0x80u);
}

INTERNAL uint32_t etw_cstr_len_bounded(const char *s, uint32_t max_len) {
    uint32_t i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (i < max_len && s[i] != '\0') {
        i++;
    }
    return i;
}

INTERNAL uint32_t etw_wstr_len_bounded(const uint16_t *s, uint32_t max_chars) {
    uint32_t i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (i < max_chars && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL REGHANDLE etw_make_handle(uint32_t slot_index, uint32_t generation) {
    return (((uint64_t)generation) << ETW_HANDLE_MAGIC_SHIFT) | (uint64_t)(slot_index + 1u);
}

INTERNAL ETW_PROVIDER_SLOT *etw_resolve_handle(REGHANDLE handle) {
    uint32_t low = (uint32_t)(handle & ETW_HANDLE_MAGIC_MASK);
    uint32_t gen = (uint32_t)(handle >> ETW_HANDLE_MAGIC_SHIFT);
    uint32_t idx;
    ETW_PROVIDER_SLOT *slot;

    if (low == 0u || low > ETW_MAX_PROVIDERS || gen == 0u) {
        return NULL;
    }
    idx = low - 1u;
    slot = &g_providers[idx];
    if (slot->in_use == 0u || slot->generation != gen) {
        return NULL;
    }
    return slot;
}

/*
 * Standard Windows ETW event enablement filter (EventEnabled semantics):
 *   1. Provider must be enabled.
 *   2. Level matches if provider enable_level == 0 (capture all) OR
 *      event level <= provider enable_level OR event level == 0 (always).
 *   3. Keywords match if:
 *      - (event_keyword == 0) AND !(IGNORE_KEYWORD_0 without ENABLE_KEYWORD_0)
 *        Note: if enable_property has IGNORE_KEYWORD_0, keyword 0 is rejected.
 *      - Otherwise: (match_any == 0 OR (event_keyword & match_any) != 0) AND
 *        ((event_keyword & match_all) == match_all).
 */
INTERNAL uint32_t etw_slot_event_enabled(const ETW_PROVIDER_SLOT *slot,
                                         uint8_t level,
                                         uint64_t keyword) {
    if (slot == NULL || slot->enabled == 0u) {
        return 0u;
    }
    if (slot->enable_level != 0u && level > slot->enable_level && level != 0u) {
        return 0u;
    }
    if (keyword == 0u) {
        if ((slot->enable_property & EVENT_ENABLE_PROPERTY_IGNORE_KEYWORD_0) != 0u &&
            (slot->enable_property & EVENT_ENABLE_PROPERTY_ENABLE_KEYWORD_0) == 0u) {
            return 0u;
        }
        return 1u;
    }
    if (slot->match_any_keyword != 0u && (keyword & slot->match_any_keyword) == 0u) {
        return 0u;
    }
    if ((keyword & slot->match_all_keyword) != slot->match_all_keyword) {
        return 0u;
    }
    return 1u;
}

INTERNAL uint32_t etw_write_record(ETW_PROVIDER_SLOT *slot,
                                   REGHANDLE handle,
                                   const ETW_EVENT_DESCRIPTOR *desc,
                                   uint32_t filter,
                                   uint32_t flags,
                                   const ETW_GUID *activity_id,
                                   const ETW_GUID *related_activity_id,
                                   uint32_t user_data_count,
                                   const ETW_EVENT_DATA_DESCRIPTOR *user_data) {
    ETW_RING_RECORD *rec;
    uint32_t total_size = 0u;
    uint32_t stored_size = 0u;
    uint32_t has_meta = 0u;
    uint32_t truncated = 0u;
    uint64_t ts;
    uint32_t i;

    if (user_data_count > MAX_EVENT_DATA_DESCRIPTORS) {
        return ERROR_INVALID_PARAMETER;
    }
    if (user_data_count > 0u && user_data == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    ts = etw_next_timestamp();

    /* First pass: validate total size and check for timestamp override / metadata */
    for (i = 0u; i < user_data_count; i++) {
        uint32_t sz = user_data[i].Size;
        uint32_t tp = user_data[i].Type;
        if (tp == EVENT_DATA_DESCRIPTOR_TYPE_EVENT_METADATA) {
            has_meta = 1u;
        } else if (tp == EVENT_DATA_DESCRIPTOR_TYPE_TIMESTAMP_OVERRIDE &&
                   sz == 8u && user_data[i].Ptr != 0u) {
            const uint8_t *tsp = (const uint8_t *)(uintptr_t)user_data[i].Ptr;
            ts = etw_read_u64_le(tsp);
        }
        if (sz > MAX_EVENT_DATA_SIZE || total_size + sz > MAX_EVENT_DATA_SIZE ||
            total_size + sz < total_size) {
            return ERROR_MORE_DATA;
        }
        total_size += sz;
    }

    if (g_ring_count == ETW_RING_CAPACITY) {
        g_total_dropped++;
    }

    rec = &g_ring[g_ring_head];
    etw_mem_zero(rec, sizeof(ETW_RING_RECORD));

    g_ring_head = (g_ring_head + 1u) & ETW_RING_MASK;
    if (g_ring_count < ETW_RING_CAPACITY) {
        g_ring_count++;
    }

    g_total_written++;
    rec->sequence = g_total_written;
    rec->timestamp_100ns = ts;
    rec->reg_handle = handle;
    if (slot != NULL) {
        rec->provider_id = slot->provider_id;
        slot->events_written++;
    }
    if (activity_id != NULL && etw_guid_is_zero(activity_id) == 0u) {
        rec->activity_id = *activity_id;
    } else {
        rec->activity_id = g_current_activity;
    }
    if (related_activity_id != NULL) {
        rec->related_activity_id = *related_activity_id;
        rec->has_related_activity = 1u;
    }
    rec->descriptor = *desc;
    rec->filter = filter;
    rec->flags = flags;
    rec->data_count = user_data_count;
    rec->has_event_metadata = has_meta;

    /* Second pass: copy payload bytes sequentially into bounded ring slot */
    for (i = 0u; i < user_data_count; i++) {
        uint32_t sz = user_data[i].Size;
        if (sz == 0u) {
            continue;
        }
        if (user_data[i].Ptr == 0u) {
            truncated = 1u;
            continue;
        }
        if (stored_size < ETW_EVENT_MAX_PAYLOAD) {
            uint32_t avail = ETW_EVENT_MAX_PAYLOAD - stored_size;
            uint32_t to_copy = sz < avail ? sz : avail;
            const uint8_t *src = (const uint8_t *)(uintptr_t)user_data[i].Ptr;
            etw_mem_copy(&rec->payload[stored_size], src, to_copy);
            stored_size += to_copy;
            if (to_copy < sz) {
                truncated = 1u;
            }
        } else {
            truncated = 1u;
        }
    }

    rec->payload_total_size = total_size;
    rec->payload_stored_size = stored_size;
    rec->truncated = truncated;
    return ERROR_SUCCESS;
}

/* ---- Control / utility exports ---- */

WASM_EXPORT void EtwReset(void) {
    etw_mem_zero(g_providers, sizeof(g_providers));
    etw_mem_zero(g_ring, sizeof(g_ring));
    etw_mem_zero(g_scratch, sizeof(g_scratch));
    etw_mem_zero(&g_current_activity, sizeof(g_current_activity));
    g_next_generation = 1u;
    g_provider_count = 0u;
    g_ring_head = 0u;
    g_ring_count = 0u;
    g_total_written = 0u;
    g_total_dropped = 0u;
    g_clock_100ns = 133800000000000000ull;
    g_clock_override = 0u;
    g_rng_state = 0x9E3779B97F4A7C15ull;
}

WASM_EXPORT uint8_t *EtwGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t EtwGetScratchSize(void) {
    return ETW_SCRATCH_SIZE;
}

WASM_EXPORT void EtwSetClock(uint64_t timestamp_100ns) {
    g_clock_100ns = timestamp_100ns;
    g_clock_override = (timestamp_100ns != 0u) ? 1u : 0u;
}

WASM_EXPORT uint64_t EtwGetClock(void) {
    return g_clock_100ns;
}

WASM_EXPORT void EtwSetRngSeed(uint64_t seed) {
    g_rng_state = (seed != 0u) ? seed : 0x9E3779B97F4A7C15ull;
}

/* ---- evntprov.h core API ---- */

WASM_EXPORT uint32_t EtwEventRegister(const ETW_GUID *provider_id,
                                      uint64_t enable_callback,
                                      uint64_t callback_context,
                                      REGHANDLE *reg_handle) {
    uint32_t i;
    uint32_t free_idx = ETW_MAX_PROVIDERS;
    ETW_PROVIDER_SLOT *slot;
    uint32_t gen;

    (void)enable_callback;

    if (provider_id == NULL || reg_handle == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    *reg_handle = 0u;

    for (i = 0u; i < ETW_MAX_PROVIDERS; i++) {
        if (g_providers[i].in_use == 0u) {
            free_idx = i;
            break;
        }
    }
    if (free_idx == ETW_MAX_PROVIDERS) {
        return ERROR_NO_SYSTEM_RESOURCES;
    }

    gen = g_next_generation++;
    if (g_next_generation == 0u) {
        g_next_generation = 1u;
    }

    slot = &g_providers[free_idx];
    etw_mem_zero(slot, sizeof(ETW_PROVIDER_SLOT));
    slot->in_use = 1u;
    slot->generation = gen;
    slot->provider_id = *provider_id;
    slot->context_ptr = callback_context;

    g_provider_count++;
    *reg_handle = etw_make_handle(free_idx, gen);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwEventUnregister(REGHANDLE reg_handle) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    etw_mem_zero(slot, sizeof(ETW_PROVIDER_SLOT));
    if (g_provider_count > 0u) {
        g_provider_count--;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwEventSetInformation(REGHANDLE reg_handle,
                                            uint32_t information_class,
                                            const void *event_information,
                                            uint32_t information_length) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (information_class >= EVENT_INFO_CLASS_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    switch (information_class) {
    case EVENT_INFO_CLASS_SET_TRAITS:
        if (information_length > 0u && event_information == NULL) {
            return ERROR_INVALID_PARAMETER;
        }
        if (information_length > ETW_MAX_TRAITS_BYTES) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        if (information_length > 0u) {
            etw_mem_copy(slot->traits, event_information, information_length);
        }
        slot->traits_size = information_length;
        return ERROR_SUCCESS;

    case EVENT_INFO_CLASS_USE_DESCRIPTOR_TYPE:
        if (information_length < 1u || event_information == NULL) {
            return ERROR_INVALID_PARAMETER;
        }
        slot->use_descriptor_type = ((const uint8_t *)event_information)[0] ? 1u : 0u;
        return ERROR_SUCCESS;

    case EVENT_INFO_CLASS_BINARY_TRACK_INFO:
    case EVENT_INFO_CLASS_SET_RESERVED1:
    default:
        return ERROR_SUCCESS;
    }
}

WASM_EXPORT uint32_t EtwEventGetTraits(REGHANDLE reg_handle,
                                       void *out_buffer,
                                       uint32_t buffer_size,
                                       uint32_t *out_size) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_size != NULL) {
        *out_size = slot->traits_size;
    }
    if (slot->traits_size == 0u) {
        return ERROR_SUCCESS;
    }
    if (out_buffer == NULL || buffer_size < slot->traits_size) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    etw_mem_copy(out_buffer, slot->traits, slot->traits_size);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwControlProviderByHandle(REGHANDLE reg_handle,
                                                uint32_t control_code,
                                                uint8_t level,
                                                uint64_t match_any_keyword,
                                                uint64_t match_all_keyword,
                                                uint32_t enable_property) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    switch (control_code) {
    case EVENT_CONTROL_CODE_DISABLE_PROVIDER:
        slot->enabled = 0u;
        slot->enable_level = 0u;
        slot->match_any_keyword = 0u;
        slot->match_all_keyword = 0u;
        slot->enable_property = 0u;
        return ERROR_SUCCESS;

    case EVENT_CONTROL_CODE_ENABLE_PROVIDER:
        slot->enabled = 1u;
        slot->enable_level = level;
        slot->match_any_keyword = match_any_keyword;
        slot->match_all_keyword = match_all_keyword;
        slot->enable_property = enable_property;
        return ERROR_SUCCESS;

    case EVENT_CONTROL_CODE_CAPTURE_STATE:
        slot->capture_count++;
        return ERROR_SUCCESS;

    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t EtwControlProvider(const ETW_GUID *provider_id,
                                        uint32_t control_code,
                                        uint8_t level,
                                        uint64_t match_any_keyword,
                                        uint64_t match_all_keyword,
                                        uint32_t enable_property) {
    uint32_t i;
    uint32_t matched = 0u;

    if (provider_id == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (control_code > EVENT_CONTROL_CODE_CAPTURE_STATE) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < ETW_MAX_PROVIDERS; i++) {
        ETW_PROVIDER_SLOT *slot = &g_providers[i];
        if (slot->in_use == 0u) {
            continue;
        }
        if (etw_guid_equal(&slot->provider_id, provider_id) != 0u) {
            matched++;
            if (control_code == EVENT_CONTROL_CODE_DISABLE_PROVIDER) {
                slot->enabled = 0u;
                slot->enable_level = 0u;
                slot->match_any_keyword = 0u;
                slot->match_all_keyword = 0u;
                slot->enable_property = 0u;
            } else if (control_code == EVENT_CONTROL_CODE_ENABLE_PROVIDER) {
                slot->enabled = 1u;
                slot->enable_level = level;
                slot->match_any_keyword = match_any_keyword;
                slot->match_all_keyword = match_all_keyword;
                slot->enable_property = enable_property;
            } else {
                slot->capture_count++;
            }
        }
    }
    return matched > 0u ? ERROR_SUCCESS : ERROR_NOT_FOUND;
}

WASM_EXPORT uint8_t EtwEventProviderEnabled(REGHANDLE reg_handle,
                                            uint8_t level,
                                            uint64_t keyword) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return 0u;
    }
    return (uint8_t)etw_slot_event_enabled(slot, level, keyword);
}

WASM_EXPORT uint8_t EtwEventEnabled(REGHANDLE reg_handle,
                                    const ETW_EVENT_DESCRIPTOR *event_descriptor) {
    ETW_PROVIDER_SLOT *slot;
    if (event_descriptor == NULL) {
        return 0u;
    }
    slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return 0u;
    }
    return (uint8_t)etw_slot_event_enabled(slot,
                                           event_descriptor->Level,
                                           event_descriptor->Keyword);
}

WASM_EXPORT uint32_t EtwEventWriteTransfer(REGHANDLE reg_handle,
                                           const ETW_EVENT_DESCRIPTOR *event_descriptor,
                                           const ETW_GUID *activity_id,
                                           const ETW_GUID *related_activity_id,
                                           uint32_t user_data_count,
                                           const ETW_EVENT_DATA_DESCRIPTOR *user_data) {
    ETW_PROVIDER_SLOT *slot;
    if (event_descriptor == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (etw_slot_event_enabled(slot,
                               event_descriptor->Level,
                               event_descriptor->Keyword) == 0u) {
        slot->events_filtered++;
        return ERROR_SUCCESS;
    }
    return etw_write_record(slot, reg_handle, event_descriptor, 0u, 0u,
                            activity_id, related_activity_id,
                            user_data_count, user_data);
}

WASM_EXPORT uint32_t EtwEventWriteEx(REGHANDLE reg_handle,
                                     const ETW_EVENT_DESCRIPTOR *event_descriptor,
                                     uint64_t filter,
                                     uint32_t flags,
                                     const ETW_GUID *activity_id,
                                     const ETW_GUID *related_activity_id,
                                     uint32_t user_data_count,
                                     const ETW_EVENT_DATA_DESCRIPTOR *user_data) {
    ETW_PROVIDER_SLOT *slot;
    if (event_descriptor == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (etw_slot_event_enabled(slot,
                               event_descriptor->Level,
                               event_descriptor->Keyword) == 0u) {
        slot->events_filtered++;
        return ERROR_SUCCESS;
    }
    return etw_write_record(slot, reg_handle, event_descriptor,
                            (uint32_t)(filter & 0xFFFFFFFFu), flags,
                            activity_id, related_activity_id,
                            user_data_count, user_data);
}

WASM_EXPORT uint32_t EtwEventWrite(REGHANDLE reg_handle,
                                   const ETW_EVENT_DESCRIPTOR *event_descriptor,
                                   uint32_t user_data_count,
                                   const ETW_EVENT_DATA_DESCRIPTOR *user_data) {
    return EtwEventWriteTransfer(reg_handle, event_descriptor, NULL, NULL,
                                 user_data_count, user_data);
}

WASM_EXPORT uint32_t EtwEventWriteNoRegistration(const ETW_GUID *provider_id,
                                                 const ETW_EVENT_DESCRIPTOR *event_descriptor,
                                                 uint32_t user_data_count,
                                                 const ETW_EVENT_DATA_DESCRIPTOR *user_data) {
    ETW_PROVIDER_SLOT temp;
    if (provider_id == NULL || event_descriptor == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    etw_mem_zero(&temp, sizeof(temp));
    temp.provider_id = *provider_id;
    return etw_write_record(&temp, 0u, event_descriptor, 0u, 0u,
                            NULL, NULL, user_data_count, user_data);
}

WASM_EXPORT uint32_t EtwEventWriteString(REGHANDLE reg_handle,
                                         uint8_t level,
                                         uint64_t keyword,
                                         const uint16_t *string_utf16) {
    ETW_PROVIDER_SLOT *slot;
    ETW_EVENT_DESCRIPTOR desc;
    ETW_EVENT_DATA_DESCRIPTOR data;
    uint32_t chars;

    if (string_utf16 == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (etw_slot_event_enabled(slot, level, keyword) == 0u) {
        slot->events_filtered++;
        return ERROR_SUCCESS;
    }

    etw_mem_zero(&desc, sizeof(desc));
    desc.Level = level;
    desc.Keyword = keyword;

    chars = etw_wstr_len_bounded(string_utf16, (MAX_EVENT_DATA_SIZE / 2u) - 1u);
    data.Ptr = (uint64_t)(uintptr_t)string_utf16;
    data.Size = (chars + 1u) * 2u;
    data.Type = EVENT_DATA_DESCRIPTOR_TYPE_NONE;

    return etw_write_record(slot, reg_handle, &desc, 0u, 0u,
                            NULL, NULL, 1u, &data);
}

WASM_EXPORT uint32_t EtwEventActivityIdControl(uint32_t control_code,
                                               ETW_GUID *activity_id) {
    ETW_GUID prev;
    if (activity_id == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    switch (control_code) {
    case EVENT_ACTIVITY_CTRL_GET_ID:
        *activity_id = g_current_activity;
        return ERROR_SUCCESS;

    case EVENT_ACTIVITY_CTRL_SET_ID:
        g_current_activity = *activity_id;
        return ERROR_SUCCESS;

    case EVENT_ACTIVITY_CTRL_CREATE_ID:
        etw_generate_guid(activity_id);
        return ERROR_SUCCESS;

    case EVENT_ACTIVITY_CTRL_GET_SET_ID:
        prev = g_current_activity;
        g_current_activity = *activity_id;
        *activity_id = prev;
        return ERROR_SUCCESS;

    case EVENT_ACTIVITY_CTRL_CREATE_SET_ID:
        prev = g_current_activity;
        etw_generate_guid(&g_current_activity);
        *activity_id = prev;
        return ERROR_SUCCESS;

    default:
        return ERROR_INVALID_PARAMETER;
    }
}

/* ---- Ring buffer and provider inspection exports ---- */

WASM_EXPORT uint32_t EtwGetProviderCount(void) {
    return g_provider_count;
}

WASM_EXPORT uint32_t EtwGetProviderStats(REGHANDLE reg_handle,
                                         uint32_t *out_written,
                                         uint32_t *out_filtered,
                                         uint32_t *out_captures) {
    ETW_PROVIDER_SLOT *slot = etw_resolve_handle(reg_handle);
    if (slot == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_written != NULL) {
        *out_written = slot->events_written;
    }
    if (out_filtered != NULL) {
        *out_filtered = slot->events_filtered;
    }
    if (out_captures != NULL) {
        *out_captures = slot->capture_count;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwGetRingCount(void) {
    return g_ring_count;
}

WASM_EXPORT uint32_t EtwGetRingCapacity(void) {
    return ETW_RING_CAPACITY;
}

WASM_EXPORT uint64_t EtwGetTotalWritten(void) {
    return g_total_written;
}

WASM_EXPORT uint64_t EtwGetDroppedCount(void) {
    return g_total_dropped;
}

WASM_EXPORT void EtwClearRing(void) {
    g_ring_head = 0u;
    g_ring_count = 0u;
}

/*
 * Read event by logical age index: index 0 is the oldest event currently
 * retained in the ring, and index (EtwGetRingCount() - 1) is the newest.
 */
WASM_EXPORT uint32_t EtwReadEvent(uint32_t index,
                                  ETW_EVENT_HEADER_OUT *out_header,
                                  uint8_t *out_payload,
                                  uint32_t payload_capacity,
                                  uint32_t *out_payload_bytes) {
    uint32_t oldest;
    uint32_t slot_idx;
    const ETW_RING_RECORD *rec;
    uint32_t to_copy;

    if (index >= g_ring_count) {
        return ERROR_NOT_FOUND;
    }
    oldest = (g_ring_head + ETW_RING_CAPACITY - g_ring_count) & ETW_RING_MASK;
    slot_idx = (oldest + index) & ETW_RING_MASK;
    rec = &g_ring[slot_idx];

    if (out_header != NULL) {
        out_header->sequence = rec->sequence;
        out_header->timestamp_100ns = rec->timestamp_100ns;
        out_header->reg_handle = rec->reg_handle;
        out_header->provider_id = rec->provider_id;
        out_header->activity_id = rec->activity_id;
        out_header->related_activity_id = rec->related_activity_id;
        out_header->descriptor = rec->descriptor;
        out_header->filter = rec->filter;
        out_header->flags = rec->flags;
        out_header->data_count = rec->data_count;
        out_header->payload_total_size = rec->payload_total_size;
        out_header->payload_stored_size = rec->payload_stored_size;
        out_header->has_related_activity = rec->has_related_activity;
        out_header->has_event_metadata = rec->has_event_metadata;
        out_header->truncated = rec->truncated;
    }
    if (out_payload_bytes != NULL) {
        *out_payload_bytes = rec->payload_stored_size;
    }
    if (out_payload != NULL && payload_capacity > 0u) {
        to_copy = rec->payload_stored_size < payload_capacity
                      ? rec->payload_stored_size
                      : payload_capacity;
        if (to_copy > 0u) {
            etw_mem_copy(out_payload, rec->payload, to_copy);
        }
    }
    return ERROR_SUCCESS;
}

/* ---- TraceLogging self-describing metadata TLV encoder/validator ---- */

/*
 * Encode a 28-bit TraceLogging tag using 7-bit continuation bytes (MSB 0x80
 * indicates another byte follows), matching TraceLoggingProvider.h.
 */
INTERNAL uint32_t etw_tl_encode_tag(uint8_t *dst, uint32_t cap, uint32_t tag) {
    uint32_t count = 0u;
    if (tag == 0u) {
        if (cap < 1u) {
            return 0u;
        }
        dst[0] = 0u;
        return 1u;
    }
    while (tag != 0u) {
        uint8_t byte_val = (uint8_t)(tag & 0x7Fu);
        tag >>= 7u;
        if (tag != 0u) {
            byte_val |= 0x80u;
        }
        if (count >= cap || count >= 4u) {
            return 0u;
        }
        dst[count++] = byte_val;
    }
    return count;
}

INTERNAL uint32_t etw_tl_skip_tag(const uint8_t *buf, uint32_t total, uint32_t *pos) {
    uint32_t n = 0u;
    while (n < 4u) {
        uint8_t b;
        if (*pos >= total) {
            return ERROR_INVALID_DATA;
        }
        b = buf[(*pos)++];
        n++;
        if ((b & 0x80u) == 0u) {
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_DATA;
}

/*
 * Initialize a TraceLogging provider metadata block:
 *   [UINT16 total_size][provider_name '\0']
 */
WASM_EXPORT uint32_t EtwTlInitProviderMetadata(uint8_t *buf,
                                               uint32_t cap,
                                               const char *provider_name,
                                               uint32_t *out_len) {
    uint32_t name_len;
    uint32_t total;

    if (buf == NULL || provider_name == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    name_len = etw_cstr_len_bounded(provider_name, cap);
    if (name_len == cap) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    total = 2u + name_len + 1u;
    if (total > cap || total > 0xFFFFu) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    etw_write_u16_le(buf, (uint16_t)total);
    if (name_len > 0u) {
        etw_mem_copy(&buf[2], provider_name, name_len);
    }
    buf[2u + name_len] = 0u;
    if (out_len != NULL) {
        *out_len = total;
    }
    return ERROR_SUCCESS;
}

/*
 * Append a provider trait TLV to an initialized provider metadata block:
 *   [UINT16 trait_size][UINT8 trait_type][data...]
 * trait_size includes itself (2 bytes) + trait_type (1 byte) + data_len.
 */
WASM_EXPORT uint32_t EtwTlAppendProviderTrait(uint8_t *buf,
                                              uint32_t cap,
                                              uint8_t trait_type,
                                              const uint8_t *data,
                                              uint32_t data_len,
                                              uint32_t *out_len) {
    uint32_t cur_len;
    uint32_t trait_size;
    uint32_t new_len;

    if (buf == NULL || cap < 3u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (data_len > 0u && data == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    cur_len = etw_read_u16_le(buf);
    if (cur_len < 3u || cur_len > cap) {
        return ERROR_INVALID_DATA;
    }
    trait_size = 3u + data_len;
    new_len = cur_len + trait_size;
    if (new_len < cur_len || new_len > cap || new_len > 0xFFFFu || trait_size > 0xFFFFu) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    etw_write_u16_le(&buf[cur_len], (uint16_t)trait_size);
    buf[cur_len + 2u] = trait_type;
    if (data_len > 0u) {
        etw_mem_copy(&buf[cur_len + 3u], data, data_len);
    }
    etw_write_u16_le(buf, (uint16_t)new_len);
    if (out_len != NULL) {
        *out_len = new_len;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwTlValidateProviderMetadata(const uint8_t *buf, uint32_t len) {
    uint32_t declared;
    uint32_t pos = 2u;

    if (buf == NULL || len < 3u) {
        return ERROR_BAD_LENGTH;
    }
    declared = etw_read_u16_le(buf);
    if (declared < 3u || declared > len) {
        return ERROR_INVALID_DATA;
    }
    while (pos < declared && buf[pos] != 0u) {
        pos++;
    }
    if (pos >= declared) {
        return ERROR_INVALID_DATA;
    }
    pos++; /* skip NUL terminator */

    while (pos < declared) {
        uint32_t trait_size;
        if (declared - pos < 3u) {
            return ERROR_INVALID_DATA;
        }
        trait_size = etw_read_u16_le(&buf[pos]);
        if (trait_size < 3u || trait_size > (declared - pos)) {
            return ERROR_INVALID_DATA;
        }
        pos += trait_size;
    }
    return ERROR_SUCCESS;
}

/*
 * Initialize a TraceLogging event metadata block:
 *   [UINT16 total_size][Tag (1-4 bytes)][event_name '\0']
 */
WASM_EXPORT uint32_t EtwTlInitEventMetadata(uint8_t *buf,
                                            uint32_t cap,
                                            uint32_t event_tag,
                                            const char *event_name,
                                            uint32_t *out_len) {
    uint8_t tag_bytes[4];
    uint32_t tag_len;
    uint32_t name_len;
    uint32_t total;

    if (buf == NULL || event_name == NULL || cap < 4u) {
        return ERROR_INVALID_PARAMETER;
    }
    tag_len = etw_tl_encode_tag(tag_bytes, sizeof(tag_bytes), event_tag);
    if (tag_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    name_len = etw_cstr_len_bounded(event_name, cap);
    if (name_len == cap) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    total = 2u + tag_len + name_len + 1u;
    if (total > cap || total > 0xFFFFu) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    etw_write_u16_le(buf, (uint16_t)total);
    etw_mem_copy(&buf[2], tag_bytes, tag_len);
    if (name_len > 0u) {
        etw_mem_copy(&buf[2u + tag_len], event_name, name_len);
    }
    buf[2u + tag_len + name_len] = 0u;
    if (out_len != NULL) {
        *out_len = total;
    }
    return ERROR_SUCCESS;
}

/*
 * Append a field descriptor to an initialized TraceLogging event metadata block:
 *   [field_name '\0'][UINT8 in_type][optional UINT8 out_type]
 *   [optional Tag (1-4 bytes)][optional UINT16 const_count]
 */
WASM_EXPORT uint32_t EtwTlAppendField(uint8_t *buf,
                                      uint32_t cap,
                                      const char *field_name,
                                      uint8_t in_type,
                                      uint8_t out_type,
                                      uint32_t field_tag,
                                      uint16_t const_count,
                                      uint32_t *out_len) {
    uint32_t cur_len;
    uint32_t name_len;
    uint32_t need_out;
    uint32_t need_tag;
    uint32_t need_ccount;
    uint8_t tag_bytes[4];
    uint32_t tag_len = 0u;
    uint8_t enc_in;
    uint8_t enc_out;
    uint32_t extra;
    uint32_t new_len;
    uint32_t pos;

    if (buf == NULL || field_name == NULL || cap < 4u) {
        return ERROR_INVALID_PARAMETER;
    }
    cur_len = etw_read_u16_le(buf);
    if (cur_len < 4u || cur_len > cap) {
        return ERROR_INVALID_DATA;
    }

    name_len = etw_cstr_len_bounded(field_name, cap - cur_len);
    if (name_len >= cap - cur_len) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    need_tag = (field_tag != 0u) ? 1u : 0u;
    need_out = (out_type != TLG_OUT_NULL || need_tag != 0u ||
                (in_type & TLG_IN_TYPE_MASK) == TLG_IN_STRUCT) ? 1u : 0u;
    need_ccount = ((in_type & TLG_IN_COUNT_MASK) == TLG_IN_CCOUNT) ? 1u : 0u;

    enc_in = (uint8_t)(in_type & (uint8_t)~TLG_IN_CHAIN);
    enc_out = (uint8_t)(out_type & (uint8_t)~TLG_OUT_CHAIN);
    if (need_out != 0u) {
        enc_in |= TLG_IN_CHAIN;
    }
    if (need_tag != 0u) {
        enc_out |= TLG_OUT_CHAIN;
        tag_len = etw_tl_encode_tag(tag_bytes, sizeof(tag_bytes), field_tag);
        if (tag_len == 0u) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    extra = name_len + 1u + 1u + need_out + tag_len + (need_ccount * 2u);
    new_len = cur_len + extra;
    if (new_len < cur_len || new_len > cap || new_len > 0xFFFFu) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    pos = cur_len;
    if (name_len > 0u) {
        etw_mem_copy(&buf[pos], field_name, name_len);
    }
    pos += name_len;
    buf[pos++] = 0u;
    buf[pos++] = enc_in;
    if (need_out != 0u) {
        buf[pos++] = enc_out;
    }
    if (need_tag != 0u) {
        etw_mem_copy(&buf[pos], tag_bytes, tag_len);
        pos += tag_len;
    }
    if (need_ccount != 0u) {
        etw_write_u16_le(&buf[pos], const_count);
        pos += 2u;
    }

    etw_write_u16_le(buf, (uint16_t)pos);
    if (out_len != NULL) {
        *out_len = pos;
    }
    return ERROR_SUCCESS;
}

INTERNAL uint32_t etw_tl_parse_event(const uint8_t *buf,
                                     uint32_t len,
                                     uint32_t *out_field_count) {
    uint32_t declared;
    uint32_t pos = 2u;
    uint32_t fields = 0u;
    uint32_t st;

    if (buf == NULL || len < 4u) {
        return ERROR_BAD_LENGTH;
    }
    declared = etw_read_u16_le(buf);
    if (declared < 4u || declared > len) {
        return ERROR_INVALID_DATA;
    }

    st = etw_tl_skip_tag(buf, declared, &pos);
    if (st != ERROR_SUCCESS) {
        return st;
    }

    /* Event name (NUL-terminated) */
    while (pos < declared && buf[pos] != 0u) {
        pos++;
    }
    if (pos >= declared) {
        return ERROR_INVALID_DATA;
    }
    pos++; /* skip NUL */

    /* Parse field entries */
    while (pos < declared) {
        uint8_t in_type;
        while (pos < declared && buf[pos] != 0u) {
            pos++;
        }
        if (pos >= declared) {
            return ERROR_INVALID_DATA;
        }
        pos++; /* skip field name NUL */

        if (pos >= declared) {
            return ERROR_INVALID_DATA;
        }
        in_type = buf[pos++];
        if ((in_type & TLG_IN_CHAIN) != 0u) {
            uint8_t out_type;
            if (pos >= declared) {
                return ERROR_INVALID_DATA;
            }
            out_type = buf[pos++];
            if ((out_type & TLG_OUT_CHAIN) != 0u) {
                st = etw_tl_skip_tag(buf, declared, &pos);
                if (st != ERROR_SUCCESS) {
                    return st;
                }
            }
        }
        if ((in_type & TLG_IN_COUNT_MASK) == TLG_IN_CCOUNT) {
            if (declared - pos < 2u) {
                return ERROR_INVALID_DATA;
            }
            pos += 2u;
        }
        fields++;
    }

    if (out_field_count != NULL) {
        *out_field_count = fields;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t EtwTlValidateEventMetadata(const uint8_t *buf, uint32_t len) {
    return etw_tl_parse_event(buf, len, NULL);
}

WASM_EXPORT uint32_t EtwTlCountEventFields(const uint8_t *buf,
                                           uint32_t len,
                                           uint32_t *out_count) {
    if (out_count == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_count = 0u;
    return etw_tl_parse_event(buf, len, out_count);
}
