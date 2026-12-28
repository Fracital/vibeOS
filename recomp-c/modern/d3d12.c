/*
 * Modern Windows d3d12.dll (Direct3D 12) core validation, alignment math,
 * synchronization, descriptor heap, resource lifecycle, root signature, and
 * command list state machine ported to standalone C for wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/d3d12_wic/d3d12.rs:
 *       D3D12Device, D3D12CommandQueue, D3D12CommandAllocator,
 *       D3D12GraphicsCommandList, D3D12Fence, D3D12DescriptorHeap,
 *       D3D12Resource, D3D12RootSignature, D3D12CommandListType,
 *       D3D12ResourceStates, D3D12ResourceBarrier, D3D12HeapType,
 *       D3D12ResourceDimension, D3D12Error HRESULT mappings.
 *
 * Specification constants match Direct3D 12 / DXGI SDK headers:
 *   - d3dcommon.h (D3D_FEATURE_LEVEL 11_0..12_2, D3D_PRIMITIVE_TOPOLOGY)
 *   - dxgiformat.h (DXGI_FORMAT values and element/block sizing)
 *   - d3d12.h (D3D12_COMMAND_LIST_TYPE, D3D12_DESCRIPTOR_HEAP_TYPE,
 *              D3D12_DESCRIPTOR_HEAP_FLAGS, D3D12_RESOURCE_STATES,
 *              D3D12_RESOURCE_DIMENSION, D3D12_HEAP_TYPE,
 *              D3D12_TEXTURE_DATA_PITCH_ALIGNMENT = 256,
 *              D3D12_TEXTURE_DATA_PLACEMENT_ALIGNMENT = 512,
 *              D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT = 65536,
 *              D3D12_DEFAULT_MSAA_RESOURCE_PLACEMENT_ALIGNMENT = 4194304,
 *              D3D12_MAX_ROOT_COST = 64,
 *              D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION = 65535,
 *              D3D12CalcSubresource)
 *   - winerror.h (S_OK, E_INVALIDARG, E_OUTOFMEMORY, E_HANDLE,
 *                 DXGI_ERROR_INVALID_CALL, DXGI_ERROR_UNSUPPORTED)
 *
 * Zero imports, static pools, no stubs, no mocks, no placeholders.
 * Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

/* ---- HRESULT status codes ---- */

#define S_OK                    0x00000000u
#define E_INVALIDARG            0x80070057u
#define E_OUTOFMEMORY           0x8007000Eu
#define E_HANDLE                0x80070006u
#define DXGI_ERROR_INVALID_CALL 0x887A0001u
#define DXGI_ERROR_UNSUPPORTED  0x887A0004u

/* ---- D3D12 limits and alignment constants ---- */

#define D3D12_TEXTURE_DATA_PITCH_ALIGNMENT               256u
#define D3D12_TEXTURE_DATA_PLACEMENT_ALIGNMENT           512u
#define D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT       65536u
#define D3D12_DEFAULT_MSAA_RESOURCE_PLACEMENT_ALIGNMENT  4194304u
#define D3D12_CONSTANT_BUFFER_DATA_PLACEMENT_ALIGNMENT   256u
#define D3D12_MAX_ROOT_COST                              64u
#define D3D12_MAX_ROOT_PARAMETERS                        64u
#define D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIM      65535u
#define D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES          0xFFFFFFFFu

#define D3D12_DESCRIPTOR_INC_CBV_SRV_UAV 32u
#define D3D12_DESCRIPTOR_INC_SAMPLER     16u
#define D3D12_DESCRIPTOR_INC_RTV         16u
#define D3D12_DESCRIPTOR_INC_DSV         16u

/* ---- D3D_FEATURE_LEVEL ---- */

#define D3D_FEATURE_LEVEL_11_0 0xB000u
#define D3D_FEATURE_LEVEL_11_1 0xB100u
#define D3D_FEATURE_LEVEL_12_0 0xC000u
#define D3D_FEATURE_LEVEL_12_1 0xC100u
#define D3D_FEATURE_LEVEL_12_2 0xC200u

/* ---- D3D12_COMMAND_LIST_TYPE ---- */

#define D3D12_COMMAND_LIST_TYPE_DIRECT  0u
#define D3D12_COMMAND_LIST_TYPE_BUNDLE  1u
#define D3D12_COMMAND_LIST_TYPE_COMPUTE 2u
#define D3D12_COMMAND_LIST_TYPE_COPY    3u

/* ---- D3D12_DESCRIPTOR_HEAP_TYPE ---- */

#define D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV 0u
#define D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER     1u
#define D3D12_DESCRIPTOR_HEAP_TYPE_RTV         2u
#define D3D12_DESCRIPTOR_HEAP_TYPE_DSV         3u

/* ---- D3D12_DESCRIPTOR_HEAP_FLAGS ---- */

#define D3D12_DESCRIPTOR_HEAP_FLAG_NONE           0u
#define D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE 1u

/* ---- Descriptor slot kinds ---- */

#define D3D12_DESC_KIND_EMPTY   0u
#define D3D12_DESC_KIND_CBV     1u
#define D3D12_DESC_KIND_SRV     2u
#define D3D12_DESC_KIND_UAV     3u
#define D3D12_DESC_KIND_SAMPLER 4u
#define D3D12_DESC_KIND_RTV     5u
#define D3D12_DESC_KIND_DSV     6u

/* ---- D3D12_HEAP_TYPE ---- */

#define D3D12_HEAP_TYPE_DEFAULT  1u
#define D3D12_HEAP_TYPE_UPLOAD   2u
#define D3D12_HEAP_TYPE_READBACK 3u
#define D3D12_HEAP_TYPE_CUSTOM   4u

/* ---- D3D12_RESOURCE_DIMENSION ---- */

#define D3D12_RESOURCE_DIMENSION_BUFFER    1u
#define D3D12_RESOURCE_DIMENSION_TEXTURE1D 2u
#define D3D12_RESOURCE_DIMENSION_TEXTURE2D 3u
#define D3D12_RESOURCE_DIMENSION_TEXTURE3D 4u

/* ---- D3D12_RESOURCE_STATES ---- */

#define D3D12_RESOURCE_STATE_COMMON                    0x00000000u
#define D3D12_RESOURCE_STATE_VERTEX_AND_CONSTANT_BUFFER 0x00000001u
#define D3D12_RESOURCE_STATE_INDEX_BUFFER              0x00000002u
#define D3D12_RESOURCE_STATE_RENDER_TARGET             0x00000004u
#define D3D12_RESOURCE_STATE_UNORDERED_ACCESS          0x00000008u
#define D3D12_RESOURCE_STATE_DEPTH_WRITE               0x00000010u
#define D3D12_RESOURCE_STATE_DEPTH_READ                0x00000020u
#define D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE 0x00000040u
#define D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE     0x00000080u
#define D3D12_RESOURCE_STATE_COPY_DEST                 0x00000400u
#define D3D12_RESOURCE_STATE_COPY_SOURCE               0x00000800u
#define D3D12_RESOURCE_STATE_GENERIC_READ              (0x1u | 0x2u | 0x40u | 0x80u | 0x800u)

/* ---- D3D12_ROOT_PARAMETER_TYPE ---- */

#define D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE 0u
#define D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS  1u
#define D3D12_ROOT_PARAMETER_TYPE_CBV              2u
#define D3D12_ROOT_PARAMETER_TYPE_SRV              3u
#define D3D12_ROOT_PARAMETER_TYPE_UAV              4u

/* ---- D3D12_ROOT_SIGNATURE_FLAGS valid mask ---- */

#define D3D12_ROOT_SIGNATURE_VALID_FLAGS_MASK 0x000007FFu

/* ---- D3D12_SHADER_VISIBILITY ---- */

#define D3D12_SHADER_VISIBILITY_ALL           0u
#define D3D12_SHADER_VISIBILITY_AMPLIFICATION 6u
#define D3D12_SHADER_VISIBILITY_MESH          7u

/* ---- D3D_PRIMITIVE_TOPOLOGY ---- */

#define D3D_PRIMITIVE_TOPOLOGY_UNDEFINED     0u
#define D3D_PRIMITIVE_TOPOLOGY_POINTLIST     1u
#define D3D_PRIMITIVE_TOPOLOGY_LINELIST      2u
#define D3D_PRIMITIVE_TOPOLOGY_LINESTRIP     3u
#define D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST  4u
#define D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP 5u

/* ---- D3D12_CLEAR_FLAGS ---- */

#define D3D12_CLEAR_FLAG_DEPTH   0x1u
#define D3D12_CLEAR_FLAG_STENCIL 0x2u

/* ---- DXGI_FORMAT values used by sizing and alignment ---- */

#define DXGI_FORMAT_UNKNOWN             0u
#define DXGI_FORMAT_R32G32B32A32_FLOAT  2u
#define DXGI_FORMAT_R32G32B32A32_UINT   3u
#define DXGI_FORMAT_R32G32B32A32_SINT   4u
#define DXGI_FORMAT_R32G32B32_FLOAT     6u
#define DXGI_FORMAT_R32G32B32_UINT      7u
#define DXGI_FORMAT_R32G32B32_SINT      8u
#define DXGI_FORMAT_R16G16B16A16_FLOAT  10u
#define DXGI_FORMAT_R16G16B16A16_UNORM  11u
#define DXGI_FORMAT_R16G16B16A16_UINT   12u
#define DXGI_FORMAT_R16G16B16A16_SNORM  13u
#define DXGI_FORMAT_R16G16B16A16_SINT   14u
#define DXGI_FORMAT_R32G32_FLOAT        16u
#define DXGI_FORMAT_R32G32_UINT         17u
#define DXGI_FORMAT_R32G32_SINT         18u
#define DXGI_FORMAT_R10G10B10A2_UNORM   24u
#define DXGI_FORMAT_R10G10B10A2_UINT    25u
#define DXGI_FORMAT_R11G11B10_FLOAT     26u
#define DXGI_FORMAT_R8G8B8A8_UNORM      28u
#define DXGI_FORMAT_R8G8B8A8_UNORM_SRGB 29u
#define DXGI_FORMAT_R8G8B8A8_UINT       30u
#define DXGI_FORMAT_R8G8B8A8_SNORM      31u
#define DXGI_FORMAT_R8G8B8A8_SINT       32u
#define DXGI_FORMAT_R16G16_FLOAT        34u
#define DXGI_FORMAT_R16G16_UNORM        35u
#define DXGI_FORMAT_R16G16_UINT         36u
#define DXGI_FORMAT_R16G16_SNORM        37u
#define DXGI_FORMAT_R16G16_SINT         38u
#define DXGI_FORMAT_D32_FLOAT           40u
#define DXGI_FORMAT_R32_FLOAT           41u
#define DXGI_FORMAT_R32_UINT            42u
#define DXGI_FORMAT_R32_SINT            43u
#define DXGI_FORMAT_D24_UNORM_S8_UINT   45u
#define DXGI_FORMAT_R8G8_UNORM          49u
#define DXGI_FORMAT_R8G8_UINT           50u
#define DXGI_FORMAT_R8G8_SNORM          51u
#define DXGI_FORMAT_R8G8_SINT           52u
#define DXGI_FORMAT_R16_FLOAT           54u
#define DXGI_FORMAT_D16_UNORM           55u
#define DXGI_FORMAT_R16_UNORM           56u
#define DXGI_FORMAT_R16_UINT            57u
#define DXGI_FORMAT_R16_SNORM           58u
#define DXGI_FORMAT_R16_SINT            59u
#define DXGI_FORMAT_R8_UNORM            61u
#define DXGI_FORMAT_R8_UINT             62u
#define DXGI_FORMAT_R8_SNORM            63u
#define DXGI_FORMAT_R8_SINT             64u
#define DXGI_FORMAT_A8_UNORM            65u
#define DXGI_FORMAT_BC1_UNORM           71u
#define DXGI_FORMAT_BC1_UNORM_SRGB      72u
#define DXGI_FORMAT_BC2_UNORM           74u
#define DXGI_FORMAT_BC2_UNORM_SRGB      75u
#define DXGI_FORMAT_BC3_UNORM           77u
#define DXGI_FORMAT_BC3_UNORM_SRGB      78u
#define DXGI_FORMAT_BC4_UNORM           80u
#define DXGI_FORMAT_BC4_SNORM           81u
#define DXGI_FORMAT_BC5_UNORM           83u
#define DXGI_FORMAT_BC5_SNORM           84u
#define DXGI_FORMAT_B5G6R5_UNORM        85u
#define DXGI_FORMAT_B5G5R5A1_UNORM      86u
#define DXGI_FORMAT_B8G8R8A8_UNORM      87u
#define DXGI_FORMAT_B8G8R8X8_UNORM      88u
#define DXGI_FORMAT_B8G8R8A8_UNORM_SRGB 91u
#define DXGI_FORMAT_B8G8R8X8_UNORM_SRGB 93u
#define DXGI_FORMAT_BC6H_UF16           95u
#define DXGI_FORMAT_BC6H_SF16           96u
#define DXGI_FORMAT_BC7_UNORM           98u
#define DXGI_FORMAT_BC7_UNORM_SRGB      99u
#define DXGI_FORMAT_B4G4R4A4_UNORM      115u

/* ---- Static pool capacities ---- */

#define MAX_DEVICES       8u
#define MAX_QUEUES        16u
#define MAX_ALLOCATORS    32u
#define MAX_CMDLISTS      32u
#define MAX_FENCES        32u
#define MAX_DESC_HEAPS    16u
#define MAX_DESCS_PER_HEAP 256u
#define MAX_RESOURCES     64u
#define MAX_ROOT_SIGS     32u
#define MAX_PENDING_BARRIERS 64u

/* ---- Internal object structs ---- */

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t adapter_luid_lo;
    uint32_t adapter_luid_hi;
    uint32_t feature_level;
    uint32_t removed_reason;
} D3D12DeviceObj;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t type;
    uint32_t priority;
    uint32_t flags;
    uint32_t execute_count;
} D3D12QueueObj;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t type;
    uint32_t in_flight;
    uint32_t reset_count;
} D3D12AllocObj;

typedef struct {
    uint32_t res_h;
    uint32_t subresource;
    uint32_t state_before;
    uint32_t state_after;
} PendingBarrier;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t type;
    uint32_t alloc_h;
    uint32_t is_closed;
    uint32_t graphics_root_sig;
    uint32_t compute_root_sig;
    uint32_t primitive_topology;
    uint32_t command_count;
    uint32_t draw_count;
    uint32_t dispatch_count;
    uint32_t barrier_count;
    uint32_t copy_count;
    uint32_t clear_count;
    uint32_t pending_barrier_count;
    PendingBarrier pending_barriers[MAX_PENDING_BARRIERS];
} D3D12CmdListObj;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint64_t completed_value;
    uint32_t signal_count;
    uint32_t flags;
} D3D12FenceObj;

typedef struct {
    uint32_t kind;
    uint32_t resource_h;
    uint32_t format;
} D3D12DescSlot;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t heap_type;
    uint32_t flags;
    uint32_t num_descriptors;
    uint32_t increment_size;
    D3D12DescSlot slots[MAX_DESCS_PER_HEAP];
} D3D12DescHeapObj;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t heap_type;
    uint32_t dimension;
    uint64_t width;
    uint32_t height;
    uint32_t depth_or_array;
    uint32_t mip_levels;
    uint32_t format;
    uint32_t state;
    uint64_t byte_size;
    uint64_t gpu_va;
} D3D12ResourceObj;

typedef struct {
    uint32_t alive;
    uint32_t generation;
    uint32_t device_h;
    uint32_t flags;
    uint32_t num_params;
    uint32_t dword_cost;
} D3D12RootSigObj;

/* ---- Global static pools ---- */

static D3D12DeviceObj   g_devices[MAX_DEVICES];
static D3D12QueueObj    g_queues[MAX_QUEUES];
static D3D12AllocObj    g_allocs[MAX_ALLOCATORS];
static D3D12CmdListObj  g_cmdlists[MAX_CMDLISTS];
static D3D12FenceObj    g_fences[MAX_FENCES];
static D3D12DescHeapObj g_heaps[MAX_DESC_HEAPS];
static D3D12ResourceObj g_resources[MAX_RESOURCES];
static D3D12RootSigObj  g_rootsigs[MAX_ROOT_SIGS];

/* ---- Freestanding zero helper ---- */

static void zero_mem(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

/* ---- Handle encoding: (generation << 16) | (index + 1) ---- */

static uint32_t make_handle(uint32_t gen, uint32_t idx) {
    uint32_t g = (gen == 0u) ? 1u : (gen & 0xFFFFu);
    return (g << 16) | ((idx + 1u) & 0xFFFFu);
}

static uint32_t handle_to_index(uint32_t h, uint32_t max_count, uint32_t *out_gen) {
    uint32_t raw_idx = h & 0xFFFFu;
    if (raw_idx == 0u || raw_idx > max_count) {
        return max_count;
    }
    *out_gen = (h >> 16) & 0xFFFFu;
    return raw_idx - 1u;
}

/* ---- Pool lookup helpers ---- */

static D3D12DeviceObj *get_device(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_DEVICES, &gen);
    if (idx >= MAX_DEVICES || !g_devices[idx].alive || g_devices[idx].generation != gen) {
        return (D3D12DeviceObj *)0;
    }
    return &g_devices[idx];
}

static D3D12QueueObj *get_queue(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_QUEUES, &gen);
    if (idx >= MAX_QUEUES || !g_queues[idx].alive || g_queues[idx].generation != gen) {
        return (D3D12QueueObj *)0;
    }
    return &g_queues[idx];
}

static D3D12AllocObj *get_alloc(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_ALLOCATORS, &gen);
    if (idx >= MAX_ALLOCATORS || !g_allocs[idx].alive || g_allocs[idx].generation != gen) {
        return (D3D12AllocObj *)0;
    }
    return &g_allocs[idx];
}

static D3D12CmdListObj *get_cmdlist(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_CMDLISTS, &gen);
    if (idx >= MAX_CMDLISTS || !g_cmdlists[idx].alive || g_cmdlists[idx].generation != gen) {
        return (D3D12CmdListObj *)0;
    }
    return &g_cmdlists[idx];
}

static D3D12FenceObj *get_fence(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_FENCES, &gen);
    if (idx >= MAX_FENCES || !g_fences[idx].alive || g_fences[idx].generation != gen) {
        return (D3D12FenceObj *)0;
    }
    return &g_fences[idx];
}

static D3D12DescHeapObj *get_heap(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_DESC_HEAPS, &gen);
    if (idx >= MAX_DESC_HEAPS || !g_heaps[idx].alive || g_heaps[idx].generation != gen) {
        return (D3D12DescHeapObj *)0;
    }
    return &g_heaps[idx];
}

static D3D12ResourceObj *get_resource(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_RESOURCES, &gen);
    if (idx >= MAX_RESOURCES || !g_resources[idx].alive || g_resources[idx].generation != gen) {
        return (D3D12ResourceObj *)0;
    }
    return &g_resources[idx];
}

static D3D12RootSigObj *get_rootsig(uint32_t h) {
    uint32_t gen = 0u;
    uint32_t idx = handle_to_index(h, MAX_ROOT_SIGS, &gen);
    if (idx >= MAX_ROOT_SIGS || !g_rootsigs[idx].alive || g_rootsigs[idx].generation != gen) {
        return (D3D12RootSigObj *)0;
    }
    return &g_rootsigs[idx];
}

/* ---- Internal validation helpers ---- */

static uint32_t is_valid_feature_level(uint32_t fl) {
    return (fl == D3D_FEATURE_LEVEL_11_0 ||
            fl == D3D_FEATURE_LEVEL_11_1 ||
            fl == D3D_FEATURE_LEVEL_12_0 ||
            fl == D3D_FEATURE_LEVEL_12_1 ||
            fl == D3D_FEATURE_LEVEL_12_2) ? 1u : 0u;
}

static uint32_t descriptor_increment_for_type(uint32_t heap_type) {
    switch (heap_type) {
    case D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV:
        return D3D12_DESCRIPTOR_INC_CBV_SRV_UAV;
    case D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER:
        return D3D12_DESCRIPTOR_INC_SAMPLER;
    case D3D12_DESCRIPTOR_HEAP_TYPE_RTV:
        return D3D12_DESCRIPTOR_INC_RTV;
    case D3D12_DESCRIPTOR_HEAP_TYPE_DSV:
        return D3D12_DESCRIPTOR_INC_DSV;
    default:
        return 0u;
    }
}

static uint64_t align_up_u64(uint64_t value, uint64_t alignment) {
    uint64_t rem;
    if (alignment <= 1u) {
        return value;
    }
    rem = value % alignment;
    if (rem == 0u) {
        return value;
    }
    return value + (alignment - rem);
}

/* ---- Reset all pools ---- */

WASM_EXPORT void d3d12_reset_all(void) {
    zero_mem(g_devices, (uint32_t)sizeof(g_devices));
    zero_mem(g_queues, (uint32_t)sizeof(g_queues));
    zero_mem(g_allocs, (uint32_t)sizeof(g_allocs));
    zero_mem(g_cmdlists, (uint32_t)sizeof(g_cmdlists));
    zero_mem(g_fences, (uint32_t)sizeof(g_fences));
    zero_mem(g_heaps, (uint32_t)sizeof(g_heaps));
    zero_mem(g_resources, (uint32_t)sizeof(g_resources));
    zero_mem(g_rootsigs, (uint32_t)sizeof(g_rootsigs));
}

/* ---- DXGI_FORMAT and alignment math ---- */

WASM_EXPORT uint32_t d3d12_format_is_block_compressed(uint32_t format) {
    switch (format) {
    case DXGI_FORMAT_BC1_UNORM:
    case DXGI_FORMAT_BC1_UNORM_SRGB:
    case DXGI_FORMAT_BC2_UNORM:
    case DXGI_FORMAT_BC2_UNORM_SRGB:
    case DXGI_FORMAT_BC3_UNORM:
    case DXGI_FORMAT_BC3_UNORM_SRGB:
    case DXGI_FORMAT_BC4_UNORM:
    case DXGI_FORMAT_BC4_SNORM:
    case DXGI_FORMAT_BC5_UNORM:
    case DXGI_FORMAT_BC5_SNORM:
    case DXGI_FORMAT_BC6H_UF16:
    case DXGI_FORMAT_BC6H_SF16:
    case DXGI_FORMAT_BC7_UNORM:
    case DXGI_FORMAT_BC7_UNORM_SRGB:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t d3d12_format_is_depth_stencil(uint32_t format) {
    switch (format) {
    case DXGI_FORMAT_D16_UNORM:
    case DXGI_FORMAT_D24_UNORM_S8_UINT:
    case DXGI_FORMAT_D32_FLOAT:
        return 1u;
    default:
        return 0u;
    }
}

/* Returns bytes per pixel (uncompressed) or bytes per 4x4 block (BC). */
WASM_EXPORT uint32_t d3d12_format_bytes_per_element(uint32_t format) {
    switch (format) {
    case DXGI_FORMAT_UNKNOWN:
        return 1u;
    case DXGI_FORMAT_R32G32B32A32_FLOAT:
    case DXGI_FORMAT_R32G32B32A32_UINT:
    case DXGI_FORMAT_R32G32B32A32_SINT:
    case DXGI_FORMAT_BC2_UNORM:
    case DXGI_FORMAT_BC2_UNORM_SRGB:
    case DXGI_FORMAT_BC3_UNORM:
    case DXGI_FORMAT_BC3_UNORM_SRGB:
    case DXGI_FORMAT_BC5_UNORM:
    case DXGI_FORMAT_BC5_SNORM:
    case DXGI_FORMAT_BC6H_UF16:
    case DXGI_FORMAT_BC6H_SF16:
    case DXGI_FORMAT_BC7_UNORM:
    case DXGI_FORMAT_BC7_UNORM_SRGB:
        return 16u;
    case DXGI_FORMAT_R32G32B32_FLOAT:
    case DXGI_FORMAT_R32G32B32_UINT:
    case DXGI_FORMAT_R32G32B32_SINT:
        return 12u;
    case DXGI_FORMAT_R16G16B16A16_FLOAT:
    case DXGI_FORMAT_R16G16B16A16_UNORM:
    case DXGI_FORMAT_R16G16B16A16_UINT:
    case DXGI_FORMAT_R16G16B16A16_SNORM:
    case DXGI_FORMAT_R16G16B16A16_SINT:
    case DXGI_FORMAT_R32G32_FLOAT:
    case DXGI_FORMAT_R32G32_UINT:
    case DXGI_FORMAT_R32G32_SINT:
    case DXGI_FORMAT_BC1_UNORM:
    case DXGI_FORMAT_BC1_UNORM_SRGB:
    case DXGI_FORMAT_BC4_UNORM:
    case DXGI_FORMAT_BC4_SNORM:
        return 8u;
    case DXGI_FORMAT_R10G10B10A2_UNORM:
    case DXGI_FORMAT_R10G10B10A2_UINT:
    case DXGI_FORMAT_R11G11B10_FLOAT:
    case DXGI_FORMAT_R8G8B8A8_UNORM:
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB:
    case DXGI_FORMAT_R8G8B8A8_UINT:
    case DXGI_FORMAT_R8G8B8A8_SNORM:
    case DXGI_FORMAT_R8G8B8A8_SINT:
    case DXGI_FORMAT_R16G16_FLOAT:
    case DXGI_FORMAT_R16G16_UNORM:
    case DXGI_FORMAT_R16G16_UINT:
    case DXGI_FORMAT_R16G16_SNORM:
    case DXGI_FORMAT_R16G16_SINT:
    case DXGI_FORMAT_D32_FLOAT:
    case DXGI_FORMAT_R32_FLOAT:
    case DXGI_FORMAT_R32_UINT:
    case DXGI_FORMAT_R32_SINT:
    case DXGI_FORMAT_D24_UNORM_S8_UINT:
    case DXGI_FORMAT_B8G8R8A8_UNORM:
    case DXGI_FORMAT_B8G8R8X8_UNORM:
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
    case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB:
        return 4u;
    case DXGI_FORMAT_R8G8_UNORM:
    case DXGI_FORMAT_R8G8_UINT:
    case DXGI_FORMAT_R8G8_SNORM:
    case DXGI_FORMAT_R8G8_SINT:
    case DXGI_FORMAT_R16_FLOAT:
    case DXGI_FORMAT_D16_UNORM:
    case DXGI_FORMAT_R16_UNORM:
    case DXGI_FORMAT_R16_UINT:
    case DXGI_FORMAT_R16_SNORM:
    case DXGI_FORMAT_R16_SINT:
    case DXGI_FORMAT_B5G6R5_UNORM:
    case DXGI_FORMAT_B5G5R5A1_UNORM:
    case DXGI_FORMAT_B4G4R4A4_UNORM:
        return 2u;
    case DXGI_FORMAT_R8_UNORM:
    case DXGI_FORMAT_R8_UINT:
    case DXGI_FORMAT_R8_SNORM:
    case DXGI_FORMAT_R8_SINT:
    case DXGI_FORMAT_A8_UNORM:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t d3d12_calc_subresource(
    uint32_t mip_slice,
    uint32_t array_slice,
    uint32_t plane_slice,
    uint32_t mip_levels,
    uint32_t array_size) {
    return mip_slice + (array_slice * mip_levels) + (plane_slice * mip_levels * array_size);
}

WASM_EXPORT uint64_t d3d12_align_up_u64(uint64_t value, uint64_t alignment) {
    return align_up_u64(value, alignment);
}

/*
 * Exact D3D12 GetCopyableFootprints alignment math:
 *   - row pitch aligned to D3D12_TEXTURE_DATA_PITCH_ALIGNMENT (256 bytes)
 *   - subresource placement offset aligned to D3D12_TEXTURE_DATA_PLACEMENT_ALIGNMENT (512 bytes)
 *   - BC formats operate on 4x4 texel blocks
 */
WASM_EXPORT uint32_t d3d12_get_copyable_footprints(
    uint32_t width,
    uint32_t height,
    uint32_t depth,
    uint32_t mip_levels,
    uint32_t array_size,
    uint32_t format,
    uint64_t base_offset,
    uint32_t *out_row_pitch,
    uint32_t *out_num_rows,
    uint64_t *out_slice_pitch,
    uint64_t *out_total_bytes) {
    uint32_t bpe;
    uint32_t is_bc;
    uint32_t a_idx;
    uint32_t m_idx;
    uint64_t cursor;
    uint32_t first_row_pitch = 0u;
    uint32_t first_num_rows = 0u;
    uint64_t first_slice_pitch = 0u;
    uint32_t first_set = 0u;

    if (width == 0u || height == 0u || depth == 0u || mip_levels == 0u || array_size == 0u) {
        return E_INVALIDARG;
    }
    bpe = d3d12_format_bytes_per_element(format);
    if (bpe == 0u) {
        return E_INVALIDARG;
    }
    is_bc = d3d12_format_is_block_compressed(format);
    cursor = base_offset;

    for (a_idx = 0u; a_idx < array_size; a_idx++) {
        for (m_idx = 0u; m_idx < mip_levels; m_idx++) {
            uint32_t mw = width >> m_idx;
            uint32_t mh = height >> m_idx;
            uint32_t md = depth >> m_idx;
            uint32_t row_blocks;
            uint32_t num_rows;
            uint64_t unaligned_row;
            uint32_t row_pitch;
            uint64_t slice_pitch;
            uint64_t subresource_bytes;

            if (mw == 0u) { mw = 1u; }
            if (mh == 0u) { mh = 1u; }
            if (md == 0u) { md = 1u; }

            cursor = align_up_u64(cursor, (uint64_t)D3D12_TEXTURE_DATA_PLACEMENT_ALIGNMENT);

            if (is_bc) {
                row_blocks = (mw + 3u) / 4u;
                num_rows = (mh + 3u) / 4u;
            } else {
                row_blocks = mw;
                num_rows = mh;
            }

            unaligned_row = (uint64_t)row_blocks * (uint64_t)bpe;
            row_pitch = (uint32_t)align_up_u64(unaligned_row, (uint64_t)D3D12_TEXTURE_DATA_PITCH_ALIGNMENT);
            slice_pitch = (uint64_t)row_pitch * (uint64_t)num_rows;

            if (!first_set) {
                first_row_pitch = row_pitch;
                first_num_rows = num_rows;
                first_slice_pitch = slice_pitch;
                first_set = 1u;
            }

            if (md == 1u) {
                subresource_bytes = slice_pitch;
            } else {
                subresource_bytes = slice_pitch * (uint64_t)md;
            }
            cursor += subresource_bytes;
        }
    }

    if (out_row_pitch) { *out_row_pitch = first_row_pitch; }
    if (out_num_rows) { *out_num_rows = first_num_rows; }
    if (out_slice_pitch) { *out_slice_pitch = first_slice_pitch; }
    if (out_total_bytes) { *out_total_bytes = cursor - base_offset; }
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_get_resource_allocation_info(
    uint32_t dimension,
    uint64_t width,
    uint32_t height,
    uint32_t depth_or_array,
    uint32_t mip_levels,
    uint32_t format,
    uint32_t sample_count,
    uint64_t *out_size,
    uint64_t *out_alignment) {
    uint64_t alignment;
    uint64_t raw_size;
    uint32_t bpe;

    if (width == 0u || height == 0u || depth_or_array == 0u || mip_levels == 0u) {
        return E_INVALIDARG;
    }
    if (sample_count == 0u) {
        sample_count = 1u;
    }

    if (dimension == D3D12_RESOURCE_DIMENSION_BUFFER) {
        alignment = (uint64_t)D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT;
        raw_size = align_up_u64(width, alignment);
    } else if (dimension == D3D12_RESOURCE_DIMENSION_TEXTURE1D ||
               dimension == D3D12_RESOURCE_DIMENSION_TEXTURE2D ||
               dimension == D3D12_RESOURCE_DIMENSION_TEXTURE3D) {
        bpe = d3d12_format_bytes_per_element(format);
        if (bpe == 0u) {
            return E_INVALIDARG;
        }
        alignment = (sample_count > 1u)
            ? (uint64_t)D3D12_DEFAULT_MSAA_RESOURCE_PLACEMENT_ALIGNMENT
            : (uint64_t)D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT;
        raw_size = width * (uint64_t)height * (uint64_t)depth_or_array * (uint64_t)bpe * (uint64_t)sample_count;
        raw_size = align_up_u64(raw_size, alignment);
    } else {
        return E_INVALIDARG;
    }

    if (out_size) { *out_size = raw_size; }
    if (out_alignment) { *out_alignment = alignment; }
    return S_OK;
}

/* ---- Device lifecycle ---- */

WASM_EXPORT uint32_t d3d12_create_device(
    uint32_t adapter_luid_lo,
    uint32_t adapter_luid_hi,
    uint32_t minimum_feature_level,
    uint32_t *out_handle) {
    uint32_t i;
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!is_valid_feature_level(minimum_feature_level)) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    for (i = 0u; i < MAX_DEVICES; i++) {
        if (!g_devices[i].alive) {
            uint32_t gen = g_devices[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_devices[i].alive = 1u;
            g_devices[i].generation = gen;
            g_devices[i].adapter_luid_lo = adapter_luid_lo;
            g_devices[i].adapter_luid_hi = adapter_luid_hi;
            g_devices[i].feature_level = D3D_FEATURE_LEVEL_12_2;
            g_devices[i].removed_reason = S_OK;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d12_device_release(uint32_t device_h) {
    D3D12DeviceObj *dev = get_device(device_h);
    if (!dev) {
        return E_HANDLE;
    }
    dev->alive = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_device_get_feature_level(uint32_t device_h) {
    D3D12DeviceObj *dev = get_device(device_h);
    if (!dev) {
        return 0u;
    }
    return dev->feature_level;
}

WASM_EXPORT uint32_t d3d12_device_check_feature_level(uint32_t device_h, uint32_t feature_level) {
    D3D12DeviceObj *dev = get_device(device_h);
    if (!dev) {
        return E_HANDLE;
    }
    if (!is_valid_feature_level(feature_level) || feature_level > dev->feature_level) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_device_get_descriptor_handle_increment_size(uint32_t device_h, uint32_t heap_type) {
    D3D12DeviceObj *dev = get_device(device_h);
    if (!dev) {
        return 0u;
    }
    return descriptor_increment_for_type(heap_type);
}

WASM_EXPORT uint32_t d3d12_device_get_node_count(uint32_t device_h) {
    return get_device(device_h) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d12_device_get_removed_reason(uint32_t device_h) {
    D3D12DeviceObj *dev = get_device(device_h);
    if (!dev) {
        return E_HANDLE;
    }
    return dev->removed_reason;
}

/* ---- Root signature validation core ---- */

WASM_EXPORT uint32_t d3d12_create_root_signature(
    uint32_t device_h,
    uint32_t flags,
    uint32_t *out_handle) {
    uint32_t i;
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    if ((flags & ~D3D12_ROOT_SIGNATURE_VALID_FLAGS_MASK) != 0u) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < MAX_ROOT_SIGS; i++) {
        if (!g_rootsigs[i].alive) {
            uint32_t gen = g_rootsigs[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_rootsigs[i].alive = 1u;
            g_rootsigs[i].generation = gen;
            g_rootsigs[i].device_h = device_h;
            g_rootsigs[i].flags = flags;
            g_rootsigs[i].num_params = 0u;
            g_rootsigs[i].dword_cost = 0u;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d12_root_sig_add_param(
    uint32_t root_sig_h,
    uint32_t param_type,
    uint32_t shader_register,
    uint32_t register_space,
    uint32_t count,
    BYTE visibility) {
    D3D12RootSigObj *rs = get_rootsig(root_sig_h);
    uint32_t cost = 0u;

    (void)shader_register;
    (void)register_space;

    if (!rs) {
        return E_HANDLE;
    }
    if (visibility > D3D12_SHADER_VISIBILITY_MESH) {
        return E_INVALIDARG;
    }
    if (rs->num_params >= D3D12_MAX_ROOT_PARAMETERS) {
        return E_INVALIDARG;
    }

    switch (param_type) {
    case D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE:
        if (count == 0u) {
            return E_INVALIDARG;
        }
        cost = 1u;
        break;
    case D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS:
        if (count == 0u || count > D3D12_MAX_ROOT_COST) {
            return E_INVALIDARG;
        }
        cost = count;
        break;
    case D3D12_ROOT_PARAMETER_TYPE_CBV:
    case D3D12_ROOT_PARAMETER_TYPE_SRV:
    case D3D12_ROOT_PARAMETER_TYPE_UAV:
        cost = 2u;
        break;
    default:
        return E_INVALIDARG;
    }

    if (rs->dword_cost + cost > D3D12_MAX_ROOT_COST) {
        return E_INVALIDARG;
    }

    rs->dword_cost += cost;
    rs->num_params += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_root_sig_get_dword_cost(uint32_t root_sig_h) {
    D3D12RootSigObj *rs = get_rootsig(root_sig_h);
    return rs ? rs->dword_cost : 0u;
}

WASM_EXPORT uint32_t d3d12_root_sig_get_param_count(uint32_t root_sig_h) {
    D3D12RootSigObj *rs = get_rootsig(root_sig_h);
    return rs ? rs->num_params : 0u;
}

WASM_EXPORT uint32_t d3d12_root_sig_release(uint32_t root_sig_h) {
    D3D12RootSigObj *rs = get_rootsig(root_sig_h);
    if (!rs) {
        return E_HANDLE;
    }
    rs->alive = 0u;
    return S_OK;
}

/* ---- Fence lifecycle and monotonic sync ---- */

WASM_EXPORT uint32_t d3d12_create_fence(
    uint32_t device_h,
    uint64_t initial_value,
    uint32_t flags,
    uint32_t *out_handle) {
    uint32_t i;
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    for (i = 0u; i < MAX_FENCES; i++) {
        if (!g_fences[i].alive) {
            uint32_t gen = g_fences[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_fences[i].alive = 1u;
            g_fences[i].generation = gen;
            g_fences[i].device_h = device_h;
            g_fences[i].completed_value = initial_value;
            g_fences[i].signal_count = 0u;
            g_fences[i].flags = flags;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint64_t d3d12_fence_get_completed_value(uint32_t fence_h) {
    D3D12FenceObj *f = get_fence(fence_h);
    if (!f) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    return f->completed_value;
}

WASM_EXPORT uint32_t d3d12_fence_signal(uint32_t fence_h, uint64_t value) {
    D3D12FenceObj *f = get_fence(fence_h);
    if (!f) {
        return E_HANDLE;
    }
    if (value < f->completed_value) {
        return DXGI_ERROR_INVALID_CALL;
    }
    f->completed_value = value;
    f->signal_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_fence_wait_check(uint32_t fence_h, uint64_t value) {
    D3D12FenceObj *f = get_fence(fence_h);
    if (!f) {
        return E_HANDLE;
    }
    return (f->completed_value >= value) ? S_OK : DXGI_ERROR_INVALID_CALL;
}

WASM_EXPORT uint32_t d3d12_fence_get_signal_count(uint32_t fence_h) {
    D3D12FenceObj *f = get_fence(fence_h);
    return f ? f->signal_count : 0u;
}

WASM_EXPORT uint32_t d3d12_fence_release(uint32_t fence_h) {
    D3D12FenceObj *f = get_fence(fence_h);
    if (!f) {
        return E_HANDLE;
    }
    f->alive = 0u;
    return S_OK;
}

/* ---- Descriptor heap lifecycle and handle math ---- */

WASM_EXPORT uint32_t d3d12_create_descriptor_heap(
    uint32_t device_h,
    uint32_t heap_type,
    uint32_t num_descriptors,
    uint32_t flags,
    uint32_t *out_handle) {
    uint32_t i;
    uint32_t inc;

    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    inc = descriptor_increment_for_type(heap_type);
    if (inc == 0u || num_descriptors == 0u || num_descriptors > MAX_DESCS_PER_HEAP) {
        return E_INVALIDARG;
    }
    if (flags != D3D12_DESCRIPTOR_HEAP_FLAG_NONE &&
        flags != D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE) {
        return E_INVALIDARG;
    }
    if ((heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_RTV ||
         heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_DSV) &&
        flags == D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < MAX_DESC_HEAPS; i++) {
        if (!g_heaps[i].alive) {
            uint32_t gen = g_heaps[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            zero_mem(g_heaps[i].slots, (uint32_t)sizeof(g_heaps[i].slots));
            g_heaps[i].alive = 1u;
            g_heaps[i].generation = gen;
            g_heaps[i].device_h = device_h;
            g_heaps[i].heap_type = heap_type;
            g_heaps[i].flags = flags;
            g_heaps[i].num_descriptors = num_descriptors;
            g_heaps[i].increment_size = inc;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint64_t d3d12_descriptor_heap_get_cpu_handle(uint32_t heap_h, uint32_t index) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    uint32_t idx = (heap_h & 0xFFFFu);
    if (!h || index >= h->num_descriptors) {
        return 0u;
    }
    return ((uint64_t)idx << 20) + ((uint64_t)index * (uint64_t)h->increment_size);
}

WASM_EXPORT uint64_t d3d12_descriptor_heap_get_gpu_handle(uint32_t heap_h, uint32_t index) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    uint32_t idx = (heap_h & 0xFFFFu);
    if (!h || h->flags != D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE || index >= h->num_descriptors) {
        return 0u;
    }
    return 0x200000000000ull + ((uint64_t)idx << 20) + ((uint64_t)index * (uint64_t)h->increment_size);
}

WASM_EXPORT uint64_t d3d12_descriptor_handle_offset(
    uint64_t base_ptr,
    uint32_t offset_in_descriptors,
    uint32_t increment_size) {
    return base_ptr + ((uint64_t)offset_in_descriptors * (uint64_t)increment_size);
}

WASM_EXPORT uint32_t d3d12_descriptor_heap_set_descriptor(
    uint32_t heap_h,
    uint32_t index,
    uint32_t desc_kind,
    uint32_t resource_h,
    uint32_t format) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    uint32_t valid = 0u;

    if (!h) {
        return E_HANDLE;
    }
    if (index >= h->num_descriptors) {
        return E_INVALIDARG;
    }

    if (desc_kind == D3D12_DESC_KIND_EMPTY) {
        valid = 1u;
    } else if (h->heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV &&
               (desc_kind == D3D12_DESC_KIND_CBV ||
                desc_kind == D3D12_DESC_KIND_SRV ||
                desc_kind == D3D12_DESC_KIND_UAV)) {
        valid = 1u;
    } else if (h->heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER &&
               desc_kind == D3D12_DESC_KIND_SAMPLER) {
        valid = 1u;
    } else if (h->heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_RTV &&
               desc_kind == D3D12_DESC_KIND_RTV) {
        valid = 1u;
    } else if (h->heap_type == D3D12_DESCRIPTOR_HEAP_TYPE_DSV &&
               desc_kind == D3D12_DESC_KIND_DSV) {
        valid = 1u;
    }

    if (!valid) {
        return E_INVALIDARG;
    }
    if (desc_kind != D3D12_DESC_KIND_EMPTY &&
        desc_kind != D3D12_DESC_KIND_SAMPLER &&
        !get_resource(resource_h)) {
        return E_HANDLE;
    }

    h->slots[index].kind = desc_kind;
    h->slots[index].resource_h = resource_h;
    h->slots[index].format = format;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_descriptor_heap_get_descriptor_kind(uint32_t heap_h, uint32_t index) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    if (!h || index >= h->num_descriptors) {
        return 0u;
    }
    return h->slots[index].kind;
}

WASM_EXPORT uint32_t d3d12_descriptor_heap_get_increment_size(uint32_t heap_h) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    return h ? h->increment_size : 0u;
}

WASM_EXPORT uint32_t d3d12_descriptor_heap_release(uint32_t heap_h) {
    D3D12DescHeapObj *h = get_heap(heap_h);
    if (!h) {
        return E_HANDLE;
    }
    h->alive = 0u;
    return S_OK;
}

/* ---- Resource pool lifecycle ---- */

WASM_EXPORT uint32_t d3d12_create_committed_resource(
    uint32_t device_h,
    uint32_t heap_type,
    uint32_t dimension,
    uint64_t width,
    uint32_t height,
    uint32_t depth_or_array,
    uint32_t mip_levels,
    uint32_t format,
    uint32_t initial_state,
    uint32_t *out_handle) {
    uint32_t i;
    uint64_t byte_size = 0u;

    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    if (heap_type < D3D12_HEAP_TYPE_DEFAULT || heap_type > D3D12_HEAP_TYPE_CUSTOM) {
        return E_INVALIDARG;
    }
    if (width == 0u || height == 0u || depth_or_array == 0u || mip_levels == 0u) {
        return E_INVALIDARG;
    }

    if (heap_type == D3D12_HEAP_TYPE_UPLOAD &&
        (initial_state & ~D3D12_RESOURCE_STATE_GENERIC_READ) != 0u) {
        return E_INVALIDARG;
    }
    if (heap_type == D3D12_HEAP_TYPE_READBACK &&
        initial_state != D3D12_RESOURCE_STATE_COPY_DEST) {
        return E_INVALIDARG;
    }

    if (dimension == D3D12_RESOURCE_DIMENSION_BUFFER) {
        byte_size = width;
    } else if (dimension == D3D12_RESOURCE_DIMENSION_TEXTURE1D ||
               dimension == D3D12_RESOURCE_DIMENSION_TEXTURE2D ||
               dimension == D3D12_RESOURCE_DIMENSION_TEXTURE3D) {
        uint32_t bpe = d3d12_format_bytes_per_element(format);
        if (bpe == 0u) {
            return E_INVALIDARG;
        }
        byte_size = width * (uint64_t)height * (uint64_t)depth_or_array * (uint64_t)bpe;
    } else {
        return E_INVALIDARG;
    }

    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (!g_resources[i].alive) {
            uint32_t gen = g_resources[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_resources[i].alive = 1u;
            g_resources[i].generation = gen;
            g_resources[i].device_h = device_h;
            g_resources[i].heap_type = heap_type;
            g_resources[i].dimension = dimension;
            g_resources[i].width = width;
            g_resources[i].height = height;
            g_resources[i].depth_or_array = depth_or_array;
            g_resources[i].mip_levels = mip_levels;
            g_resources[i].format = format;
            g_resources[i].state = initial_state;
            g_resources[i].byte_size = byte_size;
            g_resources[i].gpu_va = 0x100000000000ull + ((uint64_t)(i + 1u) << 24);
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint64_t d3d12_resource_get_gpu_va(uint32_t res_h) {
    D3D12ResourceObj *r = get_resource(res_h);
    return r ? r->gpu_va : 0u;
}

WASM_EXPORT uint32_t d3d12_resource_get_state(uint32_t res_h) {
    D3D12ResourceObj *r = get_resource(res_h);
    return r ? r->state : 0u;
}

WASM_EXPORT uint64_t d3d12_resource_get_byte_size(uint32_t res_h) {
    D3D12ResourceObj *r = get_resource(res_h);
    return r ? r->byte_size : 0u;
}

WASM_EXPORT uint32_t d3d12_resource_release(uint32_t res_h) {
    D3D12ResourceObj *r = get_resource(res_h);
    if (!r) {
        return E_HANDLE;
    }
    r->alive = 0u;
    return S_OK;
}

/* ---- Command allocator lifecycle ---- */

WASM_EXPORT uint32_t d3d12_create_command_allocator(
    uint32_t device_h,
    uint32_t type,
    uint32_t *out_handle) {
    uint32_t i;
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    if (type > D3D12_COMMAND_LIST_TYPE_COPY) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < MAX_ALLOCATORS; i++) {
        if (!g_allocs[i].alive) {
            uint32_t gen = g_allocs[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_allocs[i].alive = 1u;
            g_allocs[i].generation = gen;
            g_allocs[i].device_h = device_h;
            g_allocs[i].type = type;
            g_allocs[i].in_flight = 0u;
            g_allocs[i].reset_count = 0u;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d12_command_allocator_reset(uint32_t alloc_h) {
    D3D12AllocObj *a = get_alloc(alloc_h);
    if (!a) {
        return E_HANDLE;
    }
    if (a->in_flight) {
        return DXGI_ERROR_INVALID_CALL;
    }
    a->reset_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_command_allocator_is_in_flight(uint32_t alloc_h) {
    D3D12AllocObj *a = get_alloc(alloc_h);
    return a ? a->in_flight : 0u;
}

WASM_EXPORT uint32_t d3d12_command_allocator_get_reset_count(uint32_t alloc_h) {
    D3D12AllocObj *a = get_alloc(alloc_h);
    return a ? a->reset_count : 0u;
}

WASM_EXPORT uint32_t d3d12_command_allocator_release(uint32_t alloc_h) {
    D3D12AllocObj *a = get_alloc(alloc_h);
    if (!a) {
        return E_HANDLE;
    }
    a->alive = 0u;
    return S_OK;
}

/* ---- Command queue lifecycle and execution ---- */

WASM_EXPORT uint32_t d3d12_create_command_queue(
    uint32_t device_h,
    uint32_t type,
    uint32_t priority,
    uint32_t flags,
    uint32_t *out_handle) {
    uint32_t i;
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    if (type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        type != D3D12_COMMAND_LIST_TYPE_COMPUTE &&
        type != D3D12_COMMAND_LIST_TYPE_COPY) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < MAX_QUEUES; i++) {
        if (!g_queues[i].alive) {
            uint32_t gen = g_queues[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_queues[i].alive = 1u;
            g_queues[i].generation = gen;
            g_queues[i].device_h = device_h;
            g_queues[i].type = type;
            g_queues[i].priority = priority;
            g_queues[i].flags = flags;
            g_queues[i].execute_count = 0u;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d12_command_queue_signal(uint32_t queue_h, uint32_t fence_h, uint64_t value) {
    if (!get_queue(queue_h)) {
        return E_HANDLE;
    }
    return d3d12_fence_signal(fence_h, value);
}

WASM_EXPORT uint32_t d3d12_command_queue_execute_command_lists(
    uint32_t queue_h,
    uint32_t count,
    const uint32_t *list_handles) {
    D3D12QueueObj *q = get_queue(queue_h);
    uint32_t i;

    if (!q) {
        return E_HANDLE;
    }
    if (count == 0u || !list_handles) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < count; i++) {
        D3D12CmdListObj *cl = get_cmdlist(list_handles[i]);
        if (!cl) {
            return E_HANDLE;
        }
        if (!cl->is_closed) {
            return DXGI_ERROR_INVALID_CALL;
        }
        if (cl->type != q->type) {
            return DXGI_ERROR_INVALID_CALL;
        }
    }

    for (i = 0u; i < count; i++) {
        D3D12CmdListObj *cl = get_cmdlist(list_handles[i]);
        uint32_t b;
        D3D12AllocObj *a;
        for (b = 0u; b < cl->pending_barrier_count; b++) {
            D3D12ResourceObj *r = get_resource(cl->pending_barriers[b].res_h);
            if (r) {
                r->state = cl->pending_barriers[b].state_after;
            }
        }
        cl->pending_barrier_count = 0u;
        a = get_alloc(cl->alloc_h);
        if (a) {
            a->in_flight = 0u;
        }
    }

    q->execute_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_command_queue_get_execute_count(uint32_t queue_h) {
    D3D12QueueObj *q = get_queue(queue_h);
    return q ? q->execute_count : 0u;
}

WASM_EXPORT uint32_t d3d12_command_queue_release(uint32_t queue_h) {
    D3D12QueueObj *q = get_queue(queue_h);
    if (!q) {
        return E_HANDLE;
    }
    q->alive = 0u;
    return S_OK;
}

/* ---- Graphics command list state machine ---- */

WASM_EXPORT uint32_t d3d12_create_command_list(
    uint32_t device_h,
    uint32_t type,
    uint32_t alloc_h,
    uint32_t *out_handle) {
    D3D12AllocObj *a;
    uint32_t i;

    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (!get_device(device_h)) {
        return E_HANDLE;
    }
    a = get_alloc(alloc_h);
    if (!a) {
        return E_HANDLE;
    }
    if (type > D3D12_COMMAND_LIST_TYPE_COPY || a->type != type) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < MAX_CMDLISTS; i++) {
        if (!g_cmdlists[i].alive) {
            uint32_t gen = g_cmdlists[i].generation + 1u;
            if (gen == 0u || gen > 0xFFFFu) { gen = 1u; }
            g_cmdlists[i].alive = 1u;
            g_cmdlists[i].generation = gen;
            g_cmdlists[i].device_h = device_h;
            g_cmdlists[i].type = type;
            g_cmdlists[i].alloc_h = alloc_h;
            g_cmdlists[i].is_closed = 0u;
            g_cmdlists[i].graphics_root_sig = 0u;
            g_cmdlists[i].compute_root_sig = 0u;
            g_cmdlists[i].primitive_topology = D3D_PRIMITIVE_TOPOLOGY_UNDEFINED;
            g_cmdlists[i].command_count = 0u;
            g_cmdlists[i].draw_count = 0u;
            g_cmdlists[i].dispatch_count = 0u;
            g_cmdlists[i].barrier_count = 0u;
            g_cmdlists[i].copy_count = 0u;
            g_cmdlists[i].clear_count = 0u;
            g_cmdlists[i].pending_barrier_count = 0u;
            a->in_flight = 1u;
            *out_handle = make_handle(gen, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d12_cmdlist_close(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->is_closed = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_reset(uint32_t list_h, uint32_t alloc_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    D3D12AllocObj *a = get_alloc(alloc_h);
    if (!cl || !a) {
        return E_HANDLE;
    }
    if (!cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (a->type != cl->type) {
        return E_INVALIDARG;
    }
    cl->alloc_h = alloc_h;
    cl->is_closed = 0u;
    cl->graphics_root_sig = 0u;
    cl->compute_root_sig = 0u;
    cl->primitive_topology = D3D_PRIMITIVE_TOPOLOGY_UNDEFINED;
    cl->command_count = 0u;
    cl->draw_count = 0u;
    cl->dispatch_count = 0u;
    cl->barrier_count = 0u;
    cl->copy_count = 0u;
    cl->clear_count = 0u;
    cl->pending_barrier_count = 0u;
    a->in_flight = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_resource_barrier_transition(
    uint32_t list_h,
    uint32_t res_h,
    uint32_t subresource,
    uint32_t state_before,
    uint32_t state_after) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    D3D12ResourceObj *r = get_resource(res_h);
    PendingBarrier *pb;

    if (!cl || !r) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (state_before == state_after) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->pending_barrier_count >= MAX_PENDING_BARRIERS) {
        return E_OUTOFMEMORY;
    }
    pb = &cl->pending_barriers[cl->pending_barrier_count++];
    pb->res_h = res_h;
    pb->subresource = subresource;
    pb->state_before = state_before;
    pb->state_after = state_after;
    cl->barrier_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_resource_barrier_uav(uint32_t list_h, uint32_t res_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl || !get_resource(res_h)) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->barrier_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_resource_barrier_aliasing(
    uint32_t list_h,
    uint32_t res_before_h,
    uint32_t res_after_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl || !get_resource(res_before_h) || !get_resource(res_after_h)) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->barrier_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_set_graphics_root_signature(uint32_t list_h, uint32_t root_sig_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl || !get_rootsig(root_sig_h)) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_BUNDLE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->graphics_root_sig = root_sig_h;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_set_compute_root_signature(uint32_t list_h, uint32_t root_sig_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl || !get_rootsig(root_sig_h)) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_COMPUTE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->compute_root_sig = root_sig_h;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_clear_rtv(uint32_t list_h, uint32_t rtv_heap_h, uint32_t rtv_index) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    D3D12DescHeapObj *h = get_heap(rtv_heap_h);
    if (!cl || !h) {
        return E_HANDLE;
    }
    if (cl->is_closed || cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (h->heap_type != D3D12_DESCRIPTOR_HEAP_TYPE_RTV || rtv_index >= h->num_descriptors) {
        return E_INVALIDARG;
    }
    cl->clear_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_clear_dsv(
    uint32_t list_h,
    uint32_t dsv_heap_h,
    uint32_t dsv_index,
    uint32_t clear_flags) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    D3D12DescHeapObj *h = get_heap(dsv_heap_h);
    if (!cl || !h) {
        return E_HANDLE;
    }
    if (cl->is_closed || cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (h->heap_type != D3D12_DESCRIPTOR_HEAP_TYPE_DSV || dsv_index >= h->num_descriptors) {
        return E_INVALIDARG;
    }
    if (clear_flags == 0u ||
        (clear_flags & ~(D3D12_CLEAR_FLAG_DEPTH | D3D12_CLEAR_FLAG_STENCIL)) != 0u) {
        return E_INVALIDARG;
    }
    cl->clear_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_set_primitive_topology(uint32_t list_h, uint32_t topology) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_BUNDLE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (topology > D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP) {
        return E_INVALIDARG;
    }
    cl->primitive_topology = topology;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_draw_instanced(
    uint32_t list_h,
    uint32_t vertex_count_per_instance,
    uint32_t instance_count,
    uint32_t start_vertex_location,
    uint32_t start_instance_location) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    (void)vertex_count_per_instance;
    (void)instance_count;
    (void)start_vertex_location;
    (void)start_instance_location;

    if (!cl) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_BUNDLE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->draw_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_draw_indexed_instanced(
    uint32_t list_h,
    uint32_t index_count_per_instance,
    uint32_t instance_count,
    uint32_t start_index_location,
    int32_t base_vertex_location,
    uint32_t start_instance_location) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    (void)index_count_per_instance;
    (void)instance_count;
    (void)start_index_location;
    (void)base_vertex_location;
    (void)start_instance_location;

    if (!cl) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_BUNDLE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    cl->draw_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_dispatch(
    uint32_t list_h,
    uint32_t thread_group_count_x,
    uint32_t thread_group_count_y,
    uint32_t thread_group_count_z) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (cl->type != D3D12_COMMAND_LIST_TYPE_DIRECT &&
        cl->type != D3D12_COMMAND_LIST_TYPE_COMPUTE) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (thread_group_count_x == 0u || thread_group_count_x > D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIM ||
        thread_group_count_y == 0u || thread_group_count_y > D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIM ||
        thread_group_count_z == 0u || thread_group_count_z > D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIM) {
        return E_INVALIDARG;
    }
    cl->dispatch_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_copy_buffer_region(
    uint32_t list_h,
    uint32_t dst_res_h,
    uint64_t dst_offset,
    uint32_t src_res_h,
    uint64_t src_offset,
    uint64_t num_bytes) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    D3D12ResourceObj *dst = get_resource(dst_res_h);
    D3D12ResourceObj *src = get_resource(src_res_h);

    if (!cl || !dst || !src) {
        return E_HANDLE;
    }
    if (cl->is_closed) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (dst->dimension != D3D12_RESOURCE_DIMENSION_BUFFER ||
        src->dimension != D3D12_RESOURCE_DIMENSION_BUFFER) {
        return E_INVALIDARG;
    }
    if (dst_offset > dst->byte_size || num_bytes > dst->byte_size - dst_offset ||
        src_offset > src->byte_size || num_bytes > src->byte_size - src_offset) {
        return E_INVALIDARG;
    }
    cl->copy_count += 1u;
    cl->command_count += 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_command_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->command_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_draw_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->draw_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_dispatch_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->dispatch_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_barrier_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->barrier_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_copy_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->copy_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_clear_count(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->clear_count : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_get_is_closed(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    return cl ? cl->is_closed : 0u;
}

WASM_EXPORT uint32_t d3d12_cmdlist_release(uint32_t list_h) {
    D3D12CmdListObj *cl = get_cmdlist(list_h);
    if (!cl) {
        return E_HANDLE;
    }
    cl->alive = 0u;
    return S_OK;
}
