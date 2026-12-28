/*
 * dxcore.dll (Microsoft DirectX Core / DXCore Adapter Enumeration API) core
 * routines and state machines ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications implemented:
 *   - Windows SDK dxcore_interface.h (IIDs, attribute GUIDs,
 *     DXCoreAdapterProperty, DXCoreAdapterState, DXCoreSegmentGroup,
 *     DXCoreNotificationType, DXCoreAdapterPreference, DXCoreWorkload,
 *     DXCoreRuntimeFilterFlags, DXCoreHardwareTypeFilterFlags,
 *     IDXCoreAdapterFactory, IDXCoreAdapterFactory1, IDXCoreAdapterList,
 *     IDXCoreAdapter, IDXCoreAdapter1)
 *   - Windows SDK dxcore.h (DXCoreCreateAdapterFactory)
 *   - Windows SDK winerror.h (HRESULT and DXGI_ERROR_* codes)
 *
 * Zero imports, zero heap allocation, static pools, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef int32_t  HRESULT;
typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint64_t UINT64;
typedef uint64_t SIZE_T;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT and error codes (winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_NOTIMPL                    ((HRESULT)0x80004001)
#define E_NOINTERFACE                ((HRESULT)0x80004002)
#define E_POINTER                    ((HRESULT)0x80004003)
#define E_FAIL                       ((HRESULT)0x80004005)
#define E_ACCESSDENIED               ((HRESULT)0x80070005)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000E)
#define E_INVALIDARG                 ((HRESULT)0x80070057)

#define DXGI_ERROR_INVALID_CALL      ((HRESULT)0x887A0001)
#define DXGI_ERROR_NOT_FOUND         ((HRESULT)0x887A0002)
#define DXGI_ERROR_MORE_DATA         ((HRESULT)0x887A0003)
#define DXGI_ERROR_UNSUPPORTED       ((HRESULT)0x887A0004)
#define DXGI_ERROR_DEVICE_REMOVED    ((HRESULT)0x887A0005)

/* ---- Core structures ---- */

typedef struct {
    uint32_t Data1;
    uint16_t Data2;
    uint16_t Data3;
    uint8_t  Data4[8];
} DXCORE_GUID;

typedef struct {
    uint32_t LowPart;
    int32_t  HighPart;
} DXCORE_LUID;

typedef struct {
    uint32_t vendorID;
    uint32_t deviceID;
    uint32_t subSysID;
    uint32_t revision;
} DXCoreHardwareID;

typedef struct {
    uint32_t vendorID;
    uint32_t deviceID;
    uint32_t subSysID;
    uint32_t revision;
    uint32_t subVendorID;
} DXCoreHardwareIDParts;

typedef struct {
    uint32_t nodeIndex;
    uint32_t segmentGroup;
} DXCoreAdapterMemoryBudgetNodeSegmentGroup;

typedef struct {
    uint64_t budget;
    uint64_t currentUsage;
    uint64_t availableForReservation;
    uint64_t currentReservation;
} DXCoreAdapterMemoryBudget;

typedef struct {
    uint32_t physicalAdapterIndex;
    uint32_t engineIndex;
} DXCoreAdapterEngineIndex;

typedef struct {
    uint32_t physicalAdapterIndex;
    uint32_t memoryType;
} DXCoreMemoryQueryInput;

typedef struct {
    uint64_t committed;
    uint64_t resident;
} DXCoreMemoryUsage;

typedef struct {
    uint32_t physicalAdapterIndex;
    uint32_t memoryType;
} DXCoreProcessMemoryQueryInput;

typedef struct {
    uint64_t memoryUsage;
    uint64_t processQueryLimit;
} DXCoreProcessMemoryQueryOutput;

typedef struct {
    uint64_t frequency;
    uint64_t maxFrequency;
    uint64_t maxOverclockedFrequency;
} DXCoreFrequencyQueryOutput;

/* ---- DXCore enumerations (dxcore_interface.h) ---- */

enum {
    DXCoreAdapterProperty_InstanceLuid                  = 0,
    DXCoreAdapterProperty_DriverVersion                 = 1,
    DXCoreAdapterProperty_DriverDescription             = 2,
    DXCoreAdapterProperty_HardwareID                    = 3,
    DXCoreAdapterProperty_KmdModelVersion               = 4,
    DXCoreAdapterProperty_ComputePreemptionGranularity  = 5,
    DXCoreAdapterProperty_GraphicsPreemptionGranularity = 6,
    DXCoreAdapterProperty_DedicatedAdapterMemory        = 7,
    DXCoreAdapterProperty_DedicatedSystemMemory         = 8,
    DXCoreAdapterProperty_SharedSystemMemory            = 9,
    DXCoreAdapterProperty_AcgCompatible                 = 10,
    DXCoreAdapterProperty_IsHardware                    = 11,
    DXCoreAdapterProperty_IsIntegrated                  = 12,
    DXCoreAdapterProperty_IsDetachable                  = 13,
    DXCoreAdapterProperty_HardwareIDParts               = 14,
    DXCoreAdapterProperty_PhysicalAdapterCount          = 15,
    DXCoreAdapterProperty_AdapterEngineCount            = 16,
    DXCoreAdapterProperty_AdapterEngineName             = 17
};

enum {
    DXCoreAdapterState_IsDriverUpdateInProgress                   = 0,
    DXCoreAdapterState_AdapterMemoryBudget                        = 1,
    DXCoreAdapterState_AdapterMemoryUsageBytes                    = 2,
    DXCoreAdapterState_AdapterMemoryUsageByProcessBytes           = 3,
    DXCoreAdapterState_AdapterEngineRunningTimeMicroseconds       = 4,
    DXCoreAdapterState_AdapterEngineRunningTimeByProcessMicros    = 5,
    DXCoreAdapterState_AdapterTemperatureCelsius                  = 6,
    DXCoreAdapterState_AdapterInUseProcessCount                   = 7,
    DXCoreAdapterState_AdapterInUseProcessSetPids                 = 8,
    DXCoreAdapterState_AdapterEngineFrequencyHertz                = 9,
    DXCoreAdapterState_AdapterMemoryFrequencyHertz                = 10
};

enum {
    DXCoreSegmentGroup_Local    = 0,
    DXCoreSegmentGroup_NonLocal = 1
};

enum {
    DXCoreNotificationType_AdapterListStale                      = 0,
    DXCoreNotificationType_AdapterNoLongerValid                  = 1,
    DXCoreNotificationType_AdapterBudgetChange                   = 2,
    DXCoreNotificationType_AdapterHardwareContentProtectionChange = 3
};

enum {
    DXCoreAdapterPreference_Hardware        = 0,
    DXCoreAdapterPreference_MinimumPower    = 1,
    DXCoreAdapterPreference_HighPerformance = 2
};

enum {
    DXCoreWorkload_Graphics        = 0,
    DXCoreWorkload_Compute         = 1,
    DXCoreWorkload_Media           = 2,
    DXCoreWorkload_MachineLearning = 3
};

enum {
    DXCoreRuntimeFilterFlags_None  = 0,
    DXCoreRuntimeFilterFlags_D3D11 = 1,
    DXCoreRuntimeFilterFlags_D3D12 = 2
};

enum {
    DXCoreHardwareTypeFilterFlags_None               = 0,
    DXCoreHardwareTypeFilterFlags_GPU                = 1,
    DXCoreHardwareTypeFilterFlags_ComputeAccelerator = 2,
    DXCoreHardwareTypeFilterFlags_NPU                = 4,
    DXCoreHardwareTypeFilterFlags_MediaAccelerator   = 8
};

enum {
    DXCoreMemoryType_Dedicated = 0,
    DXCoreMemoryType_Shared    = 1
};

/* Attribute bitmask used internally for fast matching */
#define ATTR_BIT_D3D11_GRAPHICS     (1u << 0)
#define ATTR_BIT_D3D12_GRAPHICS     (1u << 1)
#define ATTR_BIT_D3D12_CORE_COMPUTE (1u << 2)
#define ATTR_BIT_D3D12_GENERIC_ML   (1u << 3)
#define ATTR_BIT_D3D12_GENERIC_MEDIA (1u << 4)
#define ATTR_BIT_HW_GPU             (1u << 5)
#define ATTR_BIT_HW_COMPUTE_ACCEL   (1u << 6)
#define ATTR_BIT_HW_NPU             (1u << 7)
#define ATTR_BIT_HW_MEDIA_ACCEL     (1u << 8)

/* Well-known GUID ids for dxcore_get_guid() */
enum {
    DXCORE_GUID_IUNKNOWN               = 0,
    DXCORE_GUID_FACTORY                = 1,
    DXCORE_GUID_FACTORY1               = 2,
    DXCORE_GUID_ADAPTER_LIST           = 3,
    DXCORE_GUID_ADAPTER                = 4,
    DXCORE_GUID_ADAPTER1               = 5,
    DXCORE_GUID_ATTR_D3D11_GRAPHICS    = 6,
    DXCORE_GUID_ATTR_D3D12_GRAPHICS    = 7,
    DXCORE_GUID_ATTR_D3D12_CORE_COMPUTE = 8,
    DXCORE_GUID_ATTR_D3D12_GENERIC_ML  = 9,
    DXCORE_GUID_ATTR_D3D12_GENERIC_MEDIA = 10,
    DXCORE_GUID_HW_GPU                 = 11,
    DXCORE_GUID_HW_COMPUTE_ACCEL       = 12,
    DXCORE_GUID_HW_NPU                 = 13,
    DXCORE_GUID_HW_MEDIA_ACCEL         = 14
};

/* Exact GUID constants from Windows SDK dxcore_interface.h */

static const DXCORE_GUID GUID_IUNKNOWN = {
    0x00000000u, 0x0000u, 0x0000u, {0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}
};
static const DXCORE_GUID GUID_IDXCORE_ADAPTER_FACTORY = {
    0x78ee5945u, 0xc36eu, 0x4b13u, {0xa6, 0x69, 0x00, 0x5d, 0xd1, 0x1c, 0x0f, 0x06}
};
static const DXCORE_GUID GUID_IDXCORE_ADAPTER_FACTORY1 = {
    0xd5682e19u, 0x6d21u, 0x401cu, {0x82, 0x7a, 0x9a, 0x51, 0xa4, 0xea, 0x35, 0xd7}
};
static const DXCORE_GUID GUID_IDXCORE_ADAPTER_LIST = {
    0x526c7776u, 0x40e9u, 0x459bu, {0xb7, 0x11, 0xf3, 0x2a, 0xd7, 0x6d, 0xfc, 0x28}
};
static const DXCORE_GUID GUID_IDXCORE_ADAPTER = {
    0xf0db4c7fu, 0xfe5au, 0x42a2u, {0xbd, 0x62, 0xf2, 0xa6, 0xcf, 0x6f, 0xc8, 0x3e}
};
static const DXCORE_GUID GUID_IDXCORE_ADAPTER1 = {
    0xa0783366u, 0xcfa3u, 0x43beu, {0x9d, 0x79, 0x55, 0xb2, 0xda, 0x97, 0xc6, 0x3c}
};
static const DXCORE_GUID GUID_ATTR_D3D11_GRAPHICS = {
    0x8c47866bu, 0x7583u, 0x450du, {0xf0, 0xf0, 0x6b, 0xad, 0xa8, 0x95, 0xaf, 0x4b}
};
static const DXCORE_GUID GUID_ATTR_D3D12_GRAPHICS = {
    0x0c9ece4du, 0x2f6eu, 0x4f01u, {0x8c, 0x96, 0xe8, 0x9e, 0x33, 0x1b, 0x47, 0xb1}
};
static const DXCORE_GUID GUID_ATTR_D3D12_CORE_COMPUTE = {
    0x248e2800u, 0xa793u, 0x4724u, {0xab, 0xaa, 0x23, 0xa6, 0xde, 0x1b, 0xe0, 0x90}
};
static const DXCORE_GUID GUID_ATTR_D3D12_GENERIC_ML = {
    0xb71b0d41u, 0x1088u, 0x422fu, {0xa2, 0x7c, 0x02, 0x50, 0xb7, 0xd3, 0xa9, 0x88}
};
static const DXCORE_GUID GUID_ATTR_D3D12_GENERIC_MEDIA = {
    0x8eb2c848u, 0x82f6u, 0x4b49u, {0xaa, 0x87, 0xae, 0xcf, 0xcf, 0x01, 0x74, 0xc6}
};
static const DXCORE_GUID GUID_HW_GPU = {
    0xb69eb219u, 0x3dedu, 0x4464u, {0x97, 0x9f, 0xa0, 0x0b, 0xd4, 0x68, 0x70, 0x06}
};
static const DXCORE_GUID GUID_HW_COMPUTE_ACCELERATOR = {
    0xe0b195dau, 0x58efu, 0x4a22u, {0x90, 0xf1, 0x1f, 0x28, 0x16, 0x9c, 0xab, 0x8d}
};
static const DXCORE_GUID GUID_HW_NPU = {
    0xd46140c4u, 0xadd7u, 0x451bu, {0x9e, 0x56, 0x06, 0xfe, 0x8c, 0x3b, 0x58, 0xed}
};
static const DXCORE_GUID GUID_HW_MEDIA_ACCELERATOR = {
    0x66bdb96au, 0x050bu, 0x44c7u, {0xa4, 0xfd, 0xd1, 0x44, 0xce, 0x0a, 0xb4, 0x43}
};

/* ---- Handle encoding ---- */

#define HANDLE_TYPE_MASK   0xFF000000u
#define HANDLE_INDEX_MASK  0x00FFFFFFu
#define HANDLE_FACTORY     0x10000000u
#define HANDLE_LIST        0x20000000u
#define HANDLE_ADAPTER     0x30000000u

#define MAX_ADAPTERS       4u
#define MAX_FACTORIES      8u
#define MAX_LISTS          16u
#define MAX_NOTIFICATIONS  32u
#define MAX_DESC_LEN       96u
#define MAX_FILTER_ATTRS   8u
#define SCRATCH_SIZE       4096u

/* ---- Internal static pool structs ---- */

typedef struct {
    BYTE in_use;
    BYTE is_valid;
    BYTE is_hardware;
    BYTE is_integrated;
    BYTE is_detachable;
    BYTE acg_compatible;
    BYTE is_driver_update_in_progress;
    BYTE pad0;

    uint32_t ref_count;
    DXCORE_LUID luid;
    uint64_t driver_version;
    char description[MAX_DESC_LEN];
    DXCoreHardwareIDParts hw_id_parts;
    uint32_t kmd_model_version;
    uint32_t compute_preemption;
    uint32_t graphics_preemption;
    uint64_t dedicated_adapter_memory;
    uint64_t dedicated_system_memory;
    uint64_t shared_system_memory;
    uint32_t physical_adapter_count;
    uint32_t engine_count;
    uint32_t attr_mask;
    uint32_t power_score;       /* Higher means lower power draw */
    uint32_t perf_score;        /* Higher means higher performance */
    uint32_t temperature_c;
    uint32_t in_use_process_count;
    uint64_t engine_freq_hz;
    uint64_t memory_freq_hz;
    uint64_t engine_running_time_us;

    DXCoreAdapterMemoryBudget mem_budget[2]; /* [0]=Local, [1]=NonLocal */
} AdapterEntry;

typedef struct {
    BYTE in_use;
    BYTE is_v1;
    uint16_t pad0;
    uint32_t ref_count;
} FactoryEntry;

typedef struct {
    BYTE in_use;
    BYTE is_stale;
    uint16_t adapter_count;
    uint32_t ref_count;
    uint32_t factory_handle;
    uint32_t adapter_indices[MAX_ADAPTERS];
    uint32_t filter_mask;
    uint32_t last_sort_pref;
    uint32_t sort_count;
} AdapterListEntry;

typedef struct {
    BYTE in_use;
    uint8_t pad0[3];
    uint32_t cookie;
    uint32_t factory_handle;
    uint32_t obj_handle;
    uint32_t notification_type;
    uint32_t callback_id;
    uint32_t callback_context;
} NotificationEntry;

static BYTE g_initialized = 0;
static AdapterEntry g_adapters[MAX_ADAPTERS];
static uint32_t g_adapter_count = 0;
static FactoryEntry g_factories[MAX_FACTORIES];
static AdapterListEntry g_lists[MAX_LISTS];
static NotificationEntry g_notifications[MAX_NOTIFICATIONS];
static uint32_t g_next_cookie = 1;
static uint32_t g_notification_events[4];
static uint32_t g_stat_factories_created = 0;
static uint32_t g_stat_lists_created = 0;
static uint32_t g_stat_budget_queries = 0;
static uint32_t g_stat_budget_sets = 0;
static uint32_t g_stat_luid_lookups = 0;
static uint32_t g_stat_sorts = 0;
static uint8_t g_scratch[SCRATCH_SIZE];

/* ---- Freestanding memory/string helpers ---- */

static void dx_memset(void *dst, uint8_t val, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        p[i] = val;
    }
}

static void dx_memcpy(void *dst, const void *src, uint32_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static uint32_t dx_strlen(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void dx_strcpy(char *dst, const char *src, uint32_t cap) {
    uint32_t i = 0;
    if (cap == 0) {
        return;
    }
    while (src[i] != '\0' && i + 1 < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static BOOL dx_guid_eq(const DXCORE_GUID *a, const DXCORE_GUID *b) {
    uint32_t i;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return FALSE;
    }
    for (i = 0; i < 8; ++i) {
        if (a->Data4[i] != b->Data4[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static uint32_t dx_attr_guid_to_bit(const DXCORE_GUID *g) {
    if (g == NULL) return 0;
    if (dx_guid_eq(g, &GUID_ATTR_D3D11_GRAPHICS))      return ATTR_BIT_D3D11_GRAPHICS;
    if (dx_guid_eq(g, &GUID_ATTR_D3D12_GRAPHICS))      return ATTR_BIT_D3D12_GRAPHICS;
    if (dx_guid_eq(g, &GUID_ATTR_D3D12_CORE_COMPUTE))  return ATTR_BIT_D3D12_CORE_COMPUTE;
    if (dx_guid_eq(g, &GUID_ATTR_D3D12_GENERIC_ML))    return ATTR_BIT_D3D12_GENERIC_ML;
    if (dx_guid_eq(g, &GUID_ATTR_D3D12_GENERIC_MEDIA)) return ATTR_BIT_D3D12_GENERIC_MEDIA;
    if (dx_guid_eq(g, &GUID_HW_GPU))                   return ATTR_BIT_HW_GPU;
    if (dx_guid_eq(g, &GUID_HW_COMPUTE_ACCELERATOR))   return ATTR_BIT_HW_COMPUTE_ACCEL;
    if (dx_guid_eq(g, &GUID_HW_NPU))                   return ATTR_BIT_HW_NPU;
    if (dx_guid_eq(g, &GUID_HW_MEDIA_ACCELERATOR))     return ATTR_BIT_HW_MEDIA_ACCEL;
    return 0;
}

static void dx_seed_adapters(void) {
    AdapterEntry *a;

    dx_memset(g_adapters, 0, (uint32_t)sizeof(g_adapters));
    g_adapter_count = 2;

    /* Adapter 0: vibeOS Virtual GPU (hardware-backed discrete/virtual GPU) */
    a = &g_adapters[0];
    a->in_use = 1;
    a->is_valid = 1;
    a->is_hardware = 1;
    a->is_integrated = 0;
    a->is_detachable = 0;
    a->acg_compatible = 1;
    a->is_driver_update_in_progress = 0;
    a->ref_count = 1;
    a->luid.LowPart = 0x00001001u;
    a->luid.HighPart = 0;
    a->driver_version = 0x000A00004A610001ULL; /* 10.0.19041.1 */
    dx_strcpy(a->description, "vibeOS Virtual GPU", MAX_DESC_LEN);
    a->hw_id_parts.vendorID = 0x1414u;
    a->hw_id_parts.deviceID = 0x008Eu;
    a->hw_id_parts.subSysID = 0x00011001u;
    a->hw_id_parts.revision = 1u;
    a->hw_id_parts.subVendorID = 0x1414u;
    a->kmd_model_version = 3000u; /* WDDM 3.0 */
    a->compute_preemption = 2u;   /* DMA buffer */
    a->graphics_preemption = 2u;  /* DMA buffer */
    a->dedicated_adapter_memory = 2ULL * 1024ULL * 1024ULL * 1024ULL;
    a->dedicated_system_memory = 0ULL;
    a->shared_system_memory = 4ULL * 1024ULL * 1024ULL * 1024ULL;
    a->physical_adapter_count = 1u;
    a->engine_count = 4u;
    a->attr_mask = ATTR_BIT_D3D11_GRAPHICS |
                   ATTR_BIT_D3D12_GRAPHICS |
                   ATTR_BIT_D3D12_CORE_COMPUTE |
                   ATTR_BIT_HW_GPU;
    a->power_score = 40u;
    a->perf_score = 100u;
    a->temperature_c = 45u;
    a->in_use_process_count = 1u;
    a->engine_freq_hz = 1200000000ULL;
    a->memory_freq_hz = 1800000000ULL;
    a->engine_running_time_us = 1000ULL;

    a->mem_budget[DXCoreSegmentGroup_Local].budget =
        (uint64_t)(a->dedicated_adapter_memory - (128ULL * 1024ULL * 1024ULL));
    a->mem_budget[DXCoreSegmentGroup_Local].currentUsage = 64ULL * 1024ULL * 1024ULL;
    a->mem_budget[DXCoreSegmentGroup_Local].availableForReservation =
        a->mem_budget[DXCoreSegmentGroup_Local].budget / 2ULL;
    a->mem_budget[DXCoreSegmentGroup_Local].currentReservation = 0ULL;

    a->mem_budget[DXCoreSegmentGroup_NonLocal].budget =
        (uint64_t)(a->shared_system_memory - (256ULL * 1024ULL * 1024ULL));
    a->mem_budget[DXCoreSegmentGroup_NonLocal].currentUsage = 32ULL * 1024ULL * 1024ULL;
    a->mem_budget[DXCoreSegmentGroup_NonLocal].availableForReservation =
        a->mem_budget[DXCoreSegmentGroup_NonLocal].budget / 2ULL;
    a->mem_budget[DXCoreSegmentGroup_NonLocal].currentReservation = 0ULL;

    /* Adapter 1: Microsoft Basic Render Driver (software/integrated fallback) */
    a = &g_adapters[1];
    a->in_use = 1;
    a->is_valid = 1;
    a->is_hardware = 0;
    a->is_integrated = 1;
    a->is_detachable = 0;
    a->acg_compatible = 1;
    a->is_driver_update_in_progress = 0;
    a->ref_count = 1;
    a->luid.LowPart = 0x00001002u;
    a->luid.HighPart = 0;
    a->driver_version = 0x000A00004A610000ULL; /* 10.0.19041.0 */
    dx_strcpy(a->description, "Microsoft Basic Render Driver", MAX_DESC_LEN);
    a->hw_id_parts.vendorID = 0x1414u;
    a->hw_id_parts.deviceID = 0x008Cu;
    a->hw_id_parts.subSysID = 0u;
    a->hw_id_parts.revision = 0u;
    a->hw_id_parts.subVendorID = 0x1414u;
    a->kmd_model_version = 2700u; /* WDDM 2.7 */
    a->compute_preemption = 4u;   /* Instruction */
    a->graphics_preemption = 4u;  /* Instruction */
    a->dedicated_adapter_memory = 0ULL;
    a->dedicated_system_memory = 0ULL;
    a->shared_system_memory = 2ULL * 1024ULL * 1024ULL * 1024ULL;
    a->physical_adapter_count = 1u;
    a->engine_count = 2u;
    a->attr_mask = ATTR_BIT_D3D11_GRAPHICS |
                   ATTR_BIT_D3D12_GRAPHICS |
                   ATTR_BIT_D3D12_CORE_COMPUTE |
                   ATTR_BIT_HW_GPU;
    a->power_score = 95u;
    a->perf_score = 20u;
    a->temperature_c = 32u;
    a->in_use_process_count = 0u;
    a->engine_freq_hz = 500000000ULL;
    a->memory_freq_hz = 800000000ULL;
    a->engine_running_time_us = 200ULL;

    a->mem_budget[DXCoreSegmentGroup_Local].budget = 0ULL;
    a->mem_budget[DXCoreSegmentGroup_Local].currentUsage = 0ULL;
    a->mem_budget[DXCoreSegmentGroup_Local].availableForReservation = 0ULL;
    a->mem_budget[DXCoreSegmentGroup_Local].currentReservation = 0ULL;

    a->mem_budget[DXCoreSegmentGroup_NonLocal].budget =
        (uint64_t)(a->shared_system_memory - (128ULL * 1024ULL * 1024ULL));
    a->mem_budget[DXCoreSegmentGroup_NonLocal].currentUsage = 8ULL * 1024ULL * 1024ULL;
    a->mem_budget[DXCoreSegmentGroup_NonLocal].availableForReservation =
        a->mem_budget[DXCoreSegmentGroup_NonLocal].budget / 2ULL;
    a->mem_budget[DXCoreSegmentGroup_NonLocal].currentReservation = 0ULL;
}

static void dx_ensure_init(void) {
    if (g_initialized != 0) {
        return;
    }
    dx_memset(g_factories, 0, (uint32_t)sizeof(g_factories));
    dx_memset(g_lists, 0, (uint32_t)sizeof(g_lists));
    dx_memset(g_notifications, 0, (uint32_t)sizeof(g_notifications));
    dx_memset(g_notification_events, 0, (uint32_t)sizeof(g_notification_events));
    dx_memset(g_scratch, 0, (uint32_t)sizeof(g_scratch));
    g_next_cookie = 1;
    g_stat_factories_created = 0;
    g_stat_lists_created = 0;
    g_stat_budget_queries = 0;
    g_stat_budget_sets = 0;
    g_stat_luid_lookups = 0;
    g_stat_sorts = 0;
    dx_seed_adapters();
    g_initialized = 1;
}

static FactoryEntry *dx_get_factory(uint32_t h) {
    uint32_t idx;
    if ((h & HANDLE_TYPE_MASK) != HANDLE_FACTORY) {
        return NULL;
    }
    idx = h & HANDLE_INDEX_MASK;
    if (idx >= MAX_FACTORIES || g_factories[idx].in_use == 0) {
        return NULL;
    }
    return &g_factories[idx];
}

static AdapterListEntry *dx_get_list(uint32_t h) {
    uint32_t idx;
    if ((h & HANDLE_TYPE_MASK) != HANDLE_LIST) {
        return NULL;
    }
    idx = h & HANDLE_INDEX_MASK;
    if (idx >= MAX_LISTS || g_lists[idx].in_use == 0) {
        return NULL;
    }
    return &g_lists[idx];
}

static AdapterEntry *dx_get_adapter(uint32_t h) {
    uint32_t idx;
    if ((h & HANDLE_TYPE_MASK) != HANDLE_ADAPTER) {
        return NULL;
    }
    idx = h & HANDLE_INDEX_MASK;
    if (idx >= g_adapter_count || g_adapters[idx].in_use == 0) {
        return NULL;
    }
    return &g_adapters[idx];
}

static uint32_t dx_alloc_factory(BYTE is_v1) {
    uint32_t i;
    for (i = 0; i < MAX_FACTORIES; ++i) {
        if (g_factories[i].in_use == 0) {
            g_factories[i].in_use = 1;
            g_factories[i].is_v1 = is_v1;
            g_factories[i].ref_count = 1;
            g_stat_factories_created++;
            return HANDLE_FACTORY | i;
        }
    }
    return 0;
}

static uint32_t dx_create_list_from_mask(uint32_t factory_h, uint32_t filter_mask) {
    uint32_t i, slot, count;
    slot = MAX_LISTS;
    for (i = 0; i < MAX_LISTS; ++i) {
        if (g_lists[i].in_use == 0) {
            slot = i;
            break;
        }
    }
    if (slot == MAX_LISTS) {
        return 0;
    }
    dx_memset(&g_lists[slot], 0, (uint32_t)sizeof(AdapterListEntry));
    g_lists[slot].in_use = 1;
    g_lists[slot].is_stale = 0;
    g_lists[slot].ref_count = 1;
    g_lists[slot].factory_handle = factory_h;
    g_lists[slot].filter_mask = filter_mask;
    g_lists[slot].last_sort_pref = DXCoreAdapterPreference_Hardware;

    count = 0;
    for (i = 0; i < g_adapter_count; ++i) {
        if (g_adapters[i].in_use == 0 || g_adapters[i].is_valid == 0) {
            continue;
        }
        if ((g_adapters[i].attr_mask & filter_mask) == filter_mask) {
            g_lists[slot].adapter_indices[count++] = i;
        }
    }
    g_lists[slot].adapter_count = (uint16_t)count;
    g_stat_lists_created++;
    return HANDLE_LIST | slot;
}

static int32_t dx_compare_adapters_by_pref(const AdapterEntry *a, const AdapterEntry *b, uint32_t pref) {
    switch (pref) {
    case DXCoreAdapterPreference_Hardware:
        if (a->is_hardware != b->is_hardware) {
            return a->is_hardware ? -1 : 1;
        }
        return 0;
    case DXCoreAdapterPreference_MinimumPower:
        if (a->power_score != b->power_score) {
            return (a->power_score > b->power_score) ? -1 : 1;
        }
        return 0;
    case DXCoreAdapterPreference_HighPerformance:
        if (a->perf_score != b->perf_score) {
            return (a->perf_score > b->perf_score) ? -1 : 1;
        }
        if (a->dedicated_adapter_memory != b->dedicated_adapter_memory) {
            return (a->dedicated_adapter_memory > b->dedicated_adapter_memory) ? -1 : 1;
        }
        return 0;
    default:
        return 0;
    }
}

static int32_t dx_compare_adapters(uint32_t ia, uint32_t ib, uint32_t num_prefs, const uint32_t *prefs) {
    uint32_t p;
    const AdapterEntry *a = &g_adapters[ia];
    const AdapterEntry *b = &g_adapters[ib];
    for (p = 0; p < num_prefs; ++p) {
        int32_t c = dx_compare_adapters_by_pref(a, b, prefs[p]);
        if (c != 0) {
            return c;
        }
    }
    return (ia < ib) ? -1 : ((ia > ib) ? 1 : 0);
}

/* ---- Exported utility functions ---- */

WASM_EXPORT void dxcore_init(void) {
    dx_ensure_init();
}

WASM_EXPORT void dxcore_reset(void) {
    g_initialized = 0;
    dx_ensure_init();
}

WASM_EXPORT uint32_t dxcore_get_scratch_ptr(void) {
    dx_ensure_init();
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t dxcore_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT HRESULT dxcore_get_guid(uint32_t which, DXCORE_GUID *out_guid) {
    const DXCORE_GUID *src = NULL;
    if (out_guid == NULL) {
        return E_POINTER;
    }
    switch (which) {
    case DXCORE_GUID_IUNKNOWN:                src = &GUID_IUNKNOWN; break;
    case DXCORE_GUID_FACTORY:                 src = &GUID_IDXCORE_ADAPTER_FACTORY; break;
    case DXCORE_GUID_FACTORY1:                src = &GUID_IDXCORE_ADAPTER_FACTORY1; break;
    case DXCORE_GUID_ADAPTER_LIST:            src = &GUID_IDXCORE_ADAPTER_LIST; break;
    case DXCORE_GUID_ADAPTER:                 src = &GUID_IDXCORE_ADAPTER; break;
    case DXCORE_GUID_ADAPTER1:                src = &GUID_IDXCORE_ADAPTER1; break;
    case DXCORE_GUID_ATTR_D3D11_GRAPHICS:     src = &GUID_ATTR_D3D11_GRAPHICS; break;
    case DXCORE_GUID_ATTR_D3D12_GRAPHICS:     src = &GUID_ATTR_D3D12_GRAPHICS; break;
    case DXCORE_GUID_ATTR_D3D12_CORE_COMPUTE: src = &GUID_ATTR_D3D12_CORE_COMPUTE; break;
    case DXCORE_GUID_ATTR_D3D12_GENERIC_ML:   src = &GUID_ATTR_D3D12_GENERIC_ML; break;
    case DXCORE_GUID_ATTR_D3D12_GENERIC_MEDIA: src = &GUID_ATTR_D3D12_GENERIC_MEDIA; break;
    case DXCORE_GUID_HW_GPU:                  src = &GUID_HW_GPU; break;
    case DXCORE_GUID_HW_COMPUTE_ACCEL:        src = &GUID_HW_COMPUTE_ACCELERATOR; break;
    case DXCORE_GUID_HW_NPU:                  src = &GUID_HW_NPU; break;
    case DXCORE_GUID_HW_MEDIA_ACCEL:          src = &GUID_HW_MEDIA_ACCELERATOR; break;
    default:
        return E_INVALIDARG;
    }
    dx_memcpy(out_guid, src, (uint32_t)sizeof(DXCORE_GUID));
    return S_OK;
}

WASM_EXPORT BOOL dxcore_guid_equal(const DXCORE_GUID *a, const DXCORE_GUID *b) {
    return dx_guid_eq(a, b);
}

/* ---- Top-level DXCoreCreateAdapterFactory (dxcore.h) ---- */

WASM_EXPORT HRESULT DXCoreCreateAdapterFactory(const DXCORE_GUID *riid, uint32_t *ppv) {
    BYTE is_v1 = 0;
    uint32_t h;
    dx_ensure_init();
    if (ppv == NULL || riid == NULL) {
        return E_POINTER;
    }
    *ppv = 0;
    if (dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_FACTORY1)) {
        is_v1 = 1;
    } else if (!dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_FACTORY) &&
               !dx_guid_eq(riid, &GUID_IUNKNOWN)) {
        return E_NOINTERFACE;
    }
    h = dx_alloc_factory(is_v1);
    if (h == 0) {
        return E_OUTOFMEMORY;
    }
    *ppv = h;
    return S_OK;
}

/* ---- IDXCoreAdapterFactory / IDXCoreAdapterFactory1 ---- */

WASM_EXPORT uint32_t IDXCoreAdapterFactory_AddRef(uint32_t factory_h) {
    FactoryEntry *f = dx_get_factory(factory_h);
    if (f == NULL) return 0;
    return ++f->ref_count;
}

WASM_EXPORT uint32_t IDXCoreAdapterFactory_Release(uint32_t factory_h) {
    FactoryEntry *f = dx_get_factory(factory_h);
    if (f == NULL) return 0;
    if (f->ref_count > 1) {
        return --f->ref_count;
    }
    f->ref_count = 0;
    f->in_use = 0;
    return 0;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_QueryInterface(
    uint32_t factory_h, const DXCORE_GUID *riid, uint32_t *ppv)
{
    FactoryEntry *f = dx_get_factory(factory_h);
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (f == NULL) return E_INVALIDARG;
    if (dx_guid_eq(riid, &GUID_IUNKNOWN) ||
        dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_FACTORY) ||
        dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_FACTORY1)) {
        if (dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_FACTORY1)) {
            f->is_v1 = 1;
        }
        f->ref_count++;
        *ppv = factory_h;
        return S_OK;
    }
    return E_NOINTERFACE;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_CreateAdapterList(
    uint32_t factory_h,
    uint32_t num_attributes,
    const DXCORE_GUID *filter_attributes,
    const DXCORE_GUID *riid,
    uint32_t *ppv)
{
    uint32_t i;
    uint32_t filter_mask = 0;
    uint32_t list_h;
    dx_ensure_init();
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (dx_get_factory(factory_h) == NULL) return E_INVALIDARG;
    if (num_attributes > 0 && filter_attributes == NULL) return E_INVALIDARG;
    if (num_attributes > MAX_FILTER_ATTRS) return E_INVALIDARG;
    if (!dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_LIST) &&
        !dx_guid_eq(riid, &GUID_IUNKNOWN)) {
        return E_NOINTERFACE;
    }
    for (i = 0; i < num_attributes; ++i) {
        uint32_t bit = dx_attr_guid_to_bit(&filter_attributes[i]);
        if (bit == 0) {
            /* Unknown attribute GUID yields an empty list rather than failing */
            filter_mask = 0xFFFFFFFFu;
            break;
        }
        filter_mask |= bit;
    }
    list_h = dx_create_list_from_mask(factory_h, filter_mask);
    if (list_h == 0) return E_OUTOFMEMORY;
    *ppv = list_h;
    return S_OK;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_CreateAdapterListByWorkload(
    uint32_t factory_h,
    uint32_t workload,
    uint32_t runtime_filter,
    uint32_t hardware_type_filter,
    const DXCORE_GUID *riid,
    uint32_t *ppv)
{
    uint32_t filter_mask = 0;
    uint32_t list_h;
    dx_ensure_init();
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (dx_get_factory(factory_h) == NULL) return E_INVALIDARG;
    if (workload > DXCoreWorkload_MachineLearning) return E_INVALIDARG;
    if (!dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_LIST) &&
        !dx_guid_eq(riid, &GUID_IUNKNOWN)) {
        return E_NOINTERFACE;
    }

    if (runtime_filter & DXCoreRuntimeFilterFlags_D3D11) {
        filter_mask |= ATTR_BIT_D3D11_GRAPHICS;
    }
    if (runtime_filter & DXCoreRuntimeFilterFlags_D3D12) {
        if (workload == DXCoreWorkload_Graphics) {
            filter_mask |= ATTR_BIT_D3D12_GRAPHICS;
        } else if (workload == DXCoreWorkload_Compute) {
            filter_mask |= ATTR_BIT_D3D12_CORE_COMPUTE;
        } else if (workload == DXCoreWorkload_Media) {
            filter_mask |= ATTR_BIT_D3D12_GENERIC_MEDIA;
        } else if (workload == DXCoreWorkload_MachineLearning) {
            filter_mask |= ATTR_BIT_D3D12_GENERIC_ML;
        }
    }
    if (hardware_type_filter & DXCoreHardwareTypeFilterFlags_GPU) {
        filter_mask |= ATTR_BIT_HW_GPU;
    }
    if (hardware_type_filter & DXCoreHardwareTypeFilterFlags_ComputeAccelerator) {
        filter_mask |= ATTR_BIT_HW_COMPUTE_ACCEL;
    }
    if (hardware_type_filter & DXCoreHardwareTypeFilterFlags_NPU) {
        filter_mask |= ATTR_BIT_HW_NPU;
    }
    if (hardware_type_filter & DXCoreHardwareTypeFilterFlags_MediaAccelerator) {
        filter_mask |= ATTR_BIT_HW_MEDIA_ACCEL;
    }

    list_h = dx_create_list_from_mask(factory_h, filter_mask);
    if (list_h == 0) return E_OUTOFMEMORY;
    *ppv = list_h;
    return S_OK;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_GetAdapterByLuid(
    uint32_t factory_h,
    const DXCORE_LUID *adapter_luid,
    const DXCORE_GUID *riid,
    uint32_t *ppv)
{
    uint32_t i;
    dx_ensure_init();
    if (ppv == NULL || adapter_luid == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (dx_get_factory(factory_h) == NULL) return E_INVALIDARG;
    if (!dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER) &&
        !dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER1) &&
        !dx_guid_eq(riid, &GUID_IUNKNOWN)) {
        return E_NOINTERFACE;
    }
    g_stat_luid_lookups++;
    for (i = 0; i < g_adapter_count; ++i) {
        if (g_adapters[i].in_use != 0 &&
            g_adapters[i].luid.LowPart == adapter_luid->LowPart &&
            g_adapters[i].luid.HighPart == adapter_luid->HighPart) {
            g_adapters[i].ref_count++;
            *ppv = HANDLE_ADAPTER | i;
            return S_OK;
        }
    }
    return DXGI_ERROR_NOT_FOUND;
}

WASM_EXPORT BOOL IDXCoreAdapterFactory_IsNotificationTypeSupported(
    uint32_t factory_h, uint32_t notification_type)
{
    if (dx_get_factory(factory_h) == NULL) return FALSE;
    return (notification_type <= DXCoreNotificationType_AdapterHardwareContentProtectionChange)
        ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_RegisterEventNotification(
    uint32_t factory_h,
    uint32_t obj_handle,
    uint32_t notification_type,
    uint32_t callback_id,
    uint32_t callback_context,
    uint32_t *event_cookie)
{
    uint32_t i;
    if (event_cookie == NULL) return E_POINTER;
    *event_cookie = 0;
    if (dx_get_factory(factory_h) == NULL) return E_INVALIDARG;
    if (notification_type > DXCoreNotificationType_AdapterHardwareContentProtectionChange) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (notification_type == DXCoreNotificationType_AdapterListStale) {
        if (dx_get_list(obj_handle) == NULL) return E_INVALIDARG;
    } else {
        if (dx_get_adapter(obj_handle) == NULL) return E_INVALIDARG;
    }
    for (i = 0; i < MAX_NOTIFICATIONS; ++i) {
        if (g_notifications[i].in_use == 0) {
            uint32_t cookie = g_next_cookie++;
            if (cookie == 0) cookie = g_next_cookie++;
            g_notifications[i].in_use = 1;
            g_notifications[i].cookie = cookie;
            g_notifications[i].factory_handle = factory_h;
            g_notifications[i].obj_handle = obj_handle;
            g_notifications[i].notification_type = notification_type;
            g_notifications[i].callback_id = callback_id;
            g_notifications[i].callback_context = callback_context;
            *event_cookie = cookie;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT IDXCoreAdapterFactory_UnregisterEventNotification(
    uint32_t factory_h, uint32_t event_cookie)
{
    uint32_t i;
    if (dx_get_factory(factory_h) == NULL) return E_INVALIDARG;
    if (event_cookie == 0) return E_INVALIDARG;
    for (i = 0; i < MAX_NOTIFICATIONS; ++i) {
        if (g_notifications[i].in_use != 0 &&
            g_notifications[i].factory_handle == factory_h &&
            g_notifications[i].cookie == event_cookie) {
            g_notifications[i].in_use = 0;
            return S_OK;
        }
    }
    return DXGI_ERROR_NOT_FOUND;
}

/* ---- IDXCoreAdapterList ---- */

WASM_EXPORT uint32_t IDXCoreAdapterList_AddRef(uint32_t list_h) {
    AdapterListEntry *l = dx_get_list(list_h);
    if (l == NULL) return 0;
    return ++l->ref_count;
}

WASM_EXPORT uint32_t IDXCoreAdapterList_Release(uint32_t list_h) {
    AdapterListEntry *l = dx_get_list(list_h);
    if (l == NULL) return 0;
    if (l->ref_count > 1) {
        return --l->ref_count;
    }
    l->ref_count = 0;
    l->in_use = 0;
    return 0;
}

WASM_EXPORT HRESULT IDXCoreAdapterList_QueryInterface(
    uint32_t list_h, const DXCORE_GUID *riid, uint32_t *ppv)
{
    AdapterListEntry *l = dx_get_list(list_h);
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (l == NULL) return E_INVALIDARG;
    if (dx_guid_eq(riid, &GUID_IUNKNOWN) ||
        dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER_LIST)) {
        l->ref_count++;
        *ppv = list_h;
        return S_OK;
    }
    return E_NOINTERFACE;
}

WASM_EXPORT HRESULT IDXCoreAdapterList_GetAdapter(
    uint32_t list_h, uint32_t index, const DXCORE_GUID *riid, uint32_t *ppv)
{
    AdapterListEntry *l = dx_get_list(list_h);
    uint32_t adapter_idx;
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (l == NULL) return E_INVALIDARG;
    if (index >= l->adapter_count) return E_INVALIDARG;
    if (!dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER) &&
        !dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER1) &&
        !dx_guid_eq(riid, &GUID_IUNKNOWN)) {
        return E_NOINTERFACE;
    }
    adapter_idx = l->adapter_indices[index];
    g_adapters[adapter_idx].ref_count++;
    *ppv = HANDLE_ADAPTER | adapter_idx;
    return S_OK;
}

WASM_EXPORT uint32_t IDXCoreAdapterList_GetAdapterCount(uint32_t list_h) {
    AdapterListEntry *l = dx_get_list(list_h);
    if (l == NULL) return 0;
    return (uint32_t)l->adapter_count;
}

WASM_EXPORT BOOL IDXCoreAdapterList_IsStale(uint32_t list_h) {
    AdapterListEntry *l = dx_get_list(list_h);
    if (l == NULL) return TRUE;
    return l->is_stale ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapterList_GetFactory(
    uint32_t list_h, const DXCORE_GUID *riid, uint32_t *ppv)
{
    AdapterListEntry *l = dx_get_list(list_h);
    if (l == NULL) return E_INVALIDARG;
    return IDXCoreAdapterFactory_QueryInterface(l->factory_handle, riid, ppv);
}

WASM_EXPORT BOOL IDXCoreAdapterList_IsAdapterPreferenceSupported(
    uint32_t list_h, uint32_t preference)
{
    if (dx_get_list(list_h) == NULL) return FALSE;
    return (preference <= DXCoreAdapterPreference_HighPerformance) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapterList_Sort(
    uint32_t list_h, uint32_t num_preferences, const uint32_t *preferences)
{
    AdapterListEntry *l = dx_get_list(list_h);
    uint32_t i, j;
    if (l == NULL) return E_INVALIDARG;
    if (num_preferences > 0 && preferences == NULL) return E_INVALIDARG;
    for (i = 0; i < num_preferences; ++i) {
        if (preferences[i] > DXCoreAdapterPreference_HighPerformance) {
            return E_INVALIDARG;
        }
    }
    /* Insertion sort keeps order deterministic and handles small adapter counts cleanly */
    for (i = 1; i < l->adapter_count; ++i) {
        uint32_t key = l->adapter_indices[i];
        j = i;
        while (j > 0 && dx_compare_adapters(key, l->adapter_indices[j - 1], num_preferences, preferences) < 0) {
            l->adapter_indices[j] = l->adapter_indices[j - 1];
            j--;
        }
        l->adapter_indices[j] = key;
    }
    if (num_preferences > 0) {
        l->last_sort_pref = preferences[0];
    }
    l->sort_count++;
    g_stat_sorts++;
    return S_OK;
}

/* ---- IDXCoreAdapter / IDXCoreAdapter1 ---- */

WASM_EXPORT uint32_t IDXCoreAdapter_AddRef(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (a == NULL) return 0;
    return ++a->ref_count;
}

WASM_EXPORT uint32_t IDXCoreAdapter_Release(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (a == NULL) return 0;
    if (a->ref_count > 1) {
        return --a->ref_count;
    }
    /* Pool-backed adapters stay resident at ref_count=1 floor */
    return a->ref_count;
}

WASM_EXPORT HRESULT IDXCoreAdapter_QueryInterface(
    uint32_t adapter_h, const DXCORE_GUID *riid, uint32_t *ppv)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (a == NULL) return E_INVALIDARG;
    if (dx_guid_eq(riid, &GUID_IUNKNOWN) ||
        dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER) ||
        dx_guid_eq(riid, &GUID_IDXCORE_ADAPTER1)) {
        a->ref_count++;
        *ppv = adapter_h;
        return S_OK;
    }
    return E_NOINTERFACE;
}

WASM_EXPORT BOOL IDXCoreAdapter_IsValid(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (a == NULL) return FALSE;
    return a->is_valid ? TRUE : FALSE;
}

WASM_EXPORT BOOL IDXCoreAdapter_IsAttributeSupported(
    uint32_t adapter_h, const DXCORE_GUID *attribute_guid)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    uint32_t bit;
    if (a == NULL || attribute_guid == NULL) return FALSE;
    bit = dx_attr_guid_to_bit(attribute_guid);
    if (bit == 0) return FALSE;
    return ((a->attr_mask & bit) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL IDXCoreAdapter_IsPropertySupported(
    uint32_t adapter_h, uint32_t property)
{
    if (dx_get_adapter(adapter_h) == NULL) return FALSE;
    return (property <= DXCoreAdapterProperty_AdapterEngineName) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapter_GetPropertySize(
    uint32_t adapter_h, uint32_t property, uint32_t *buffer_size)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (buffer_size == NULL) return E_POINTER;
    *buffer_size = 0;
    if (a == NULL) return E_INVALIDARG;

    switch (property) {
    case DXCoreAdapterProperty_InstanceLuid:
        *buffer_size = (uint32_t)sizeof(DXCORE_LUID);
        return S_OK;
    case DXCoreAdapterProperty_DriverVersion:
    case DXCoreAdapterProperty_DedicatedAdapterMemory:
    case DXCoreAdapterProperty_DedicatedSystemMemory:
    case DXCoreAdapterProperty_SharedSystemMemory:
        *buffer_size = (uint32_t)sizeof(uint64_t);
        return S_OK;
    case DXCoreAdapterProperty_DriverDescription:
        *buffer_size = dx_strlen(a->description) + 1u;
        return S_OK;
    case DXCoreAdapterProperty_HardwareID:
        *buffer_size = (uint32_t)sizeof(DXCoreHardwareID);
        return S_OK;
    case DXCoreAdapterProperty_HardwareIDParts:
        *buffer_size = (uint32_t)sizeof(DXCoreHardwareIDParts);
        return S_OK;
    case DXCoreAdapterProperty_KmdModelVersion:
    case DXCoreAdapterProperty_ComputePreemptionGranularity:
    case DXCoreAdapterProperty_GraphicsPreemptionGranularity:
    case DXCoreAdapterProperty_PhysicalAdapterCount:
    case DXCoreAdapterProperty_AdapterEngineCount:
        *buffer_size = (uint32_t)sizeof(uint32_t);
        return S_OK;
    case DXCoreAdapterProperty_AcgCompatible:
    case DXCoreAdapterProperty_IsHardware:
    case DXCoreAdapterProperty_IsIntegrated:
    case DXCoreAdapterProperty_IsDetachable:
        *buffer_size = 1u;
        return S_OK;
    case DXCoreAdapterProperty_AdapterEngineName:
        *buffer_size = 8u; /* "3D\0" / "Copy\0" upper bound */
        return S_OK;
    default:
        return DXGI_ERROR_UNSUPPORTED;
    }
}

WASM_EXPORT HRESULT IDXCoreAdapter_GetProperty(
    uint32_t adapter_h, uint32_t property, uint32_t buffer_size, void *property_data)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    uint32_t needed = 0;
    HRESULT hr;
    if (property_data == NULL) return E_POINTER;
    if (a == NULL) return E_INVALIDARG;

    hr = IDXCoreAdapter_GetPropertySize(adapter_h, property, &needed);
    if (hr != S_OK) return hr;
    if (buffer_size < needed) return E_INVALIDARG;

    switch (property) {
    case DXCoreAdapterProperty_InstanceLuid:
        dx_memcpy(property_data, &a->luid, (uint32_t)sizeof(DXCORE_LUID));
        return S_OK;
    case DXCoreAdapterProperty_DriverVersion:
        dx_memcpy(property_data, &a->driver_version, (uint32_t)sizeof(uint64_t));
        return S_OK;
    case DXCoreAdapterProperty_DriverDescription:
        dx_memcpy(property_data, a->description, needed);
        return S_OK;
    case DXCoreAdapterProperty_HardwareID: {
        DXCoreHardwareID hw;
        hw.vendorID = a->hw_id_parts.vendorID;
        hw.deviceID = a->hw_id_parts.deviceID;
        hw.subSysID = a->hw_id_parts.subSysID;
        hw.revision = a->hw_id_parts.revision;
        dx_memcpy(property_data, &hw, (uint32_t)sizeof(DXCoreHardwareID));
        return S_OK;
    }
    case DXCoreAdapterProperty_HardwareIDParts:
        dx_memcpy(property_data, &a->hw_id_parts, (uint32_t)sizeof(DXCoreHardwareIDParts));
        return S_OK;
    case DXCoreAdapterProperty_KmdModelVersion:
        dx_memcpy(property_data, &a->kmd_model_version, (uint32_t)sizeof(uint32_t));
        return S_OK;
    case DXCoreAdapterProperty_ComputePreemptionGranularity:
        dx_memcpy(property_data, &a->compute_preemption, (uint32_t)sizeof(uint32_t));
        return S_OK;
    case DXCoreAdapterProperty_GraphicsPreemptionGranularity:
        dx_memcpy(property_data, &a->graphics_preemption, (uint32_t)sizeof(uint32_t));
        return S_OK;
    case DXCoreAdapterProperty_DedicatedAdapterMemory:
        dx_memcpy(property_data, &a->dedicated_adapter_memory, (uint32_t)sizeof(uint64_t));
        return S_OK;
    case DXCoreAdapterProperty_DedicatedSystemMemory:
        dx_memcpy(property_data, &a->dedicated_system_memory, (uint32_t)sizeof(uint64_t));
        return S_OK;
    case DXCoreAdapterProperty_SharedSystemMemory:
        dx_memcpy(property_data, &a->shared_system_memory, (uint32_t)sizeof(uint64_t));
        return S_OK;
    case DXCoreAdapterProperty_AcgCompatible:
        ((BYTE *)property_data)[0] = a->acg_compatible;
        return S_OK;
    case DXCoreAdapterProperty_IsHardware:
        ((BYTE *)property_data)[0] = a->is_hardware;
        return S_OK;
    case DXCoreAdapterProperty_IsIntegrated:
        ((BYTE *)property_data)[0] = a->is_integrated;
        return S_OK;
    case DXCoreAdapterProperty_IsDetachable:
        ((BYTE *)property_data)[0] = a->is_detachable;
        return S_OK;
    case DXCoreAdapterProperty_PhysicalAdapterCount:
        dx_memcpy(property_data, &a->physical_adapter_count, (uint32_t)sizeof(uint32_t));
        return S_OK;
    case DXCoreAdapterProperty_AdapterEngineCount:
        dx_memcpy(property_data, &a->engine_count, (uint32_t)sizeof(uint32_t));
        return S_OK;
    case DXCoreAdapterProperty_AdapterEngineName:
        dx_strcpy((char *)property_data, "3D", buffer_size);
        return S_OK;
    default:
        return DXGI_ERROR_UNSUPPORTED;
    }
}

WASM_EXPORT BOOL IDXCoreAdapter_IsQueryStateSupported(
    uint32_t adapter_h, uint32_t state)
{
    if (dx_get_adapter(adapter_h) == NULL) return FALSE;
    return (state <= DXCoreAdapterState_AdapterMemoryFrequencyHertz) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapter_QueryState(
    uint32_t adapter_h,
    uint32_t state,
    uint32_t input_state_details_size,
    const void *input_state_details,
    uint32_t output_buffer_size,
    void *output_buffer)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (output_buffer == NULL) return E_POINTER;
    if (a == NULL) return E_INVALIDARG;
    if (a->is_valid == 0) return DXGI_ERROR_DEVICE_REMOVED;

    switch (state) {
    case DXCoreAdapterState_IsDriverUpdateInProgress:
        if (output_buffer_size < 1u) return E_INVALIDARG;
        ((BYTE *)output_buffer)[0] = a->is_driver_update_in_progress;
        return S_OK;

    case DXCoreAdapterState_AdapterMemoryBudget: {
        DXCoreAdapterMemoryBudgetNodeSegmentGroup grp;
        if (input_state_details == NULL ||
            input_state_details_size < (uint32_t)sizeof(DXCoreAdapterMemoryBudgetNodeSegmentGroup)) {
            return E_INVALIDARG;
        }
        if (output_buffer_size < (uint32_t)sizeof(DXCoreAdapterMemoryBudget)) {
            return E_INVALIDARG;
        }
        dx_memcpy(&grp, input_state_details, (uint32_t)sizeof(DXCoreAdapterMemoryBudgetNodeSegmentGroup));
        if (grp.nodeIndex != 0 || grp.segmentGroup > DXCoreSegmentGroup_NonLocal) {
            return E_INVALIDARG;
        }
        dx_memcpy(output_buffer, &a->mem_budget[grp.segmentGroup],
                  (uint32_t)sizeof(DXCoreAdapterMemoryBudget));
        g_stat_budget_queries++;
        return S_OK;
    }

    case DXCoreAdapterState_AdapterMemoryUsageBytes: {
        DXCoreMemoryQueryInput qin;
        DXCoreMemoryUsage out;
        if (input_state_details == NULL ||
            input_state_details_size < (uint32_t)sizeof(DXCoreMemoryQueryInput)) {
            return E_INVALIDARG;
        }
        if (output_buffer_size < (uint32_t)sizeof(DXCoreMemoryUsage)) {
            return E_INVALIDARG;
        }
        dx_memcpy(&qin, input_state_details, (uint32_t)sizeof(qin));
        if (qin.memoryType > DXCoreMemoryType_Shared) return E_INVALIDARG;
        out.committed = a->mem_budget[qin.memoryType].currentUsage;
        out.resident = a->mem_budget[qin.memoryType].currentUsage;
        dx_memcpy(output_buffer, &out, (uint32_t)sizeof(out));
        return S_OK;
    }

    case DXCoreAdapterState_AdapterMemoryUsageByProcessBytes: {
        DXCoreProcessMemoryQueryInput pin;
        DXCoreProcessMemoryQueryOutput out;
        if (input_state_details == NULL ||
            input_state_details_size < (uint32_t)sizeof(DXCoreProcessMemoryQueryInput)) {
            return E_INVALIDARG;
        }
        if (output_buffer_size < (uint32_t)sizeof(DXCoreProcessMemoryQueryOutput)) {
            return E_INVALIDARG;
        }
        dx_memcpy(&pin, input_state_details, (uint32_t)sizeof(pin));
        if (pin.memoryType > DXCoreMemoryType_Shared) return E_INVALIDARG;
        out.memoryUsage = a->mem_budget[pin.memoryType].currentUsage;
        out.processQueryLimit = a->mem_budget[pin.memoryType].budget;
        dx_memcpy(output_buffer, &out, (uint32_t)sizeof(out));
        return S_OK;
    }

    case DXCoreAdapterState_AdapterEngineRunningTimeMicroseconds:
    case DXCoreAdapterState_AdapterEngineRunningTimeByProcessMicros:
        if (output_buffer_size < (uint32_t)sizeof(uint64_t)) return E_INVALIDARG;
        dx_memcpy(output_buffer, &a->engine_running_time_us, (uint32_t)sizeof(uint64_t));
        return S_OK;

    case DXCoreAdapterState_AdapterTemperatureCelsius:
        if (output_buffer_size < (uint32_t)sizeof(uint32_t)) return E_INVALIDARG;
        dx_memcpy(output_buffer, &a->temperature_c, (uint32_t)sizeof(uint32_t));
        return S_OK;

    case DXCoreAdapterState_AdapterInUseProcessCount:
        if (output_buffer_size < (uint32_t)sizeof(uint32_t)) return E_INVALIDARG;
        dx_memcpy(output_buffer, &a->in_use_process_count, (uint32_t)sizeof(uint32_t));
        return S_OK;

    case DXCoreAdapterState_AdapterInUseProcessSetPids:
        if (output_buffer_size < (uint32_t)sizeof(uint32_t)) return E_INVALIDARG;
        {
            uint32_t pid = 1000u;
            dx_memcpy(output_buffer, &pid, (uint32_t)sizeof(uint32_t));
        }
        return S_OK;

    case DXCoreAdapterState_AdapterEngineFrequencyHertz: {
        DXCoreFrequencyQueryOutput fq;
        if (output_buffer_size < (uint32_t)sizeof(DXCoreFrequencyQueryOutput)) return E_INVALIDARG;
        fq.frequency = a->engine_freq_hz;
        fq.maxFrequency = a->engine_freq_hz;
        fq.maxOverclockedFrequency = a->engine_freq_hz;
        dx_memcpy(output_buffer, &fq, (uint32_t)sizeof(fq));
        return S_OK;
    }

    case DXCoreAdapterState_AdapterMemoryFrequencyHertz: {
        DXCoreFrequencyQueryOutput fq;
        if (output_buffer_size < (uint32_t)sizeof(DXCoreFrequencyQueryOutput)) return E_INVALIDARG;
        fq.frequency = a->memory_freq_hz;
        fq.maxFrequency = a->memory_freq_hz;
        fq.maxOverclockedFrequency = a->memory_freq_hz;
        dx_memcpy(output_buffer, &fq, (uint32_t)sizeof(fq));
        return S_OK;
    }

    default:
        return DXGI_ERROR_UNSUPPORTED;
    }
}

WASM_EXPORT BOOL IDXCoreAdapter_IsSetStateSupported(
    uint32_t adapter_h, uint32_t state)
{
    if (dx_get_adapter(adapter_h) == NULL) return FALSE;
    return (state == DXCoreAdapterState_AdapterMemoryBudget) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT IDXCoreAdapter_SetState(
    uint32_t adapter_h,
    uint32_t state,
    uint32_t input_state_details_size,
    const void *input_state_details,
    uint32_t input_data_size,
    const void *input_data)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    DXCoreAdapterMemoryBudgetNodeSegmentGroup grp;
    uint64_t new_reservation = 0;

    if (a == NULL) return E_INVALIDARG;
    if (a->is_valid == 0) return DXGI_ERROR_DEVICE_REMOVED;
    if (state != DXCoreAdapterState_AdapterMemoryBudget) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    if (input_state_details == NULL ||
        input_state_details_size < (uint32_t)sizeof(DXCoreAdapterMemoryBudgetNodeSegmentGroup)) {
        return E_INVALIDARG;
    }
    if (input_data == NULL || input_data_size < (uint32_t)sizeof(uint64_t)) {
        return E_INVALIDARG;
    }
    dx_memcpy(&grp, input_state_details, (uint32_t)sizeof(DXCoreAdapterMemoryBudgetNodeSegmentGroup));
    if (grp.nodeIndex != 0 || grp.segmentGroup > DXCoreSegmentGroup_NonLocal) {
        return E_INVALIDARG;
    }
    dx_memcpy(&new_reservation, input_data, (uint32_t)sizeof(uint64_t));
    if (new_reservation > a->mem_budget[grp.segmentGroup].availableForReservation) {
        new_reservation = a->mem_budget[grp.segmentGroup].availableForReservation;
    }
    if (a->mem_budget[grp.segmentGroup].currentReservation != new_reservation) {
        a->mem_budget[grp.segmentGroup].currentReservation = new_reservation;
        g_notification_events[DXCoreNotificationType_AdapterBudgetChange]++;
    }
    g_stat_budget_sets++;
    return S_OK;
}

WASM_EXPORT HRESULT IDXCoreAdapter_GetFactory(
    uint32_t adapter_h, const DXCORE_GUID *riid, uint32_t *ppv)
{
    uint32_t i;
    if (ppv == NULL || riid == NULL) return E_POINTER;
    *ppv = 0;
    if (dx_get_adapter(adapter_h) == NULL) return E_INVALIDARG;
    for (i = 0; i < MAX_FACTORIES; ++i) {
        if (g_factories[i].in_use != 0) {
            return IDXCoreAdapterFactory_QueryInterface(HANDLE_FACTORY | i, riid, ppv);
        }
    }
    return DXCoreCreateAdapterFactory(riid, ppv);
}

/* ---- Direct accessors & runtime state helpers ---- */

WASM_EXPORT uint32_t dxcore_get_adapter_count_total(void) {
    dx_ensure_init();
    return g_adapter_count;
}

WASM_EXPORT uint32_t dxcore_get_adapter_luid_low(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    return (a != NULL) ? a->luid.LowPart : 0u;
}

WASM_EXPORT int32_t dxcore_get_adapter_luid_high(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    return (a != NULL) ? a->luid.HighPart : 0;
}

WASM_EXPORT BOOL dxcore_adapter_is_hardware(uint32_t adapter_h) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    return (a != NULL && a->is_hardware != 0) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT dxcore_adapter_set_memory_usage(
    uint32_t adapter_h, uint32_t segment_group, uint64_t usage_bytes)
{
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (a == NULL || segment_group > DXCoreSegmentGroup_NonLocal) {
        return E_INVALIDARG;
    }
    a->mem_budget[segment_group].currentUsage = usage_bytes;
    g_notification_events[DXCoreNotificationType_AdapterBudgetChange]++;
    return S_OK;
}

WASM_EXPORT uint32_t dxcore_get_notification_event_count(uint32_t notification_type) {
    dx_ensure_init();
    if (notification_type > DXCoreNotificationType_AdapterHardwareContentProtectionChange) {
        return 0u;
    }
    return g_notification_events[notification_type];
}

WASM_EXPORT void dxcore_mark_adapter_lists_stale(void) {
    uint32_t i;
    dx_ensure_init();
    for (i = 0; i < MAX_LISTS; ++i) {
        if (g_lists[i].in_use != 0) {
            g_lists[i].is_stale = 1;
        }
    }
    g_notification_events[DXCoreNotificationType_AdapterListStale]++;
}

WASM_EXPORT HRESULT dxcore_set_adapter_valid(uint32_t adapter_h, BYTE is_valid) {
    AdapterEntry *a = dx_get_adapter(adapter_h);
    if (a == NULL) return E_INVALIDARG;
    a->is_valid = is_valid ? 1 : 0;
    if (is_valid == 0) {
        g_notification_events[DXCoreNotificationType_AdapterNoLongerValid]++;
        dxcore_mark_adapter_lists_stale();
    }
    return S_OK;
}

WASM_EXPORT uint32_t dxcore_get_stats(uint32_t which) {
    dx_ensure_init();
    switch (which) {
    case 0: return g_stat_factories_created;
    case 1: return g_stat_lists_created;
    case 2: return g_stat_budget_queries;
    case 3: return g_stat_budget_sets;
    case 4: return g_stat_luid_lookups;
    case 5: return g_stat_sorts;
    default: return 0u;
    }
}
