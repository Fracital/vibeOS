/*
 * Modern Windows d3d11.dll (Direct3D 11) core pure routines and pipeline
 * state machine ported to standalone C for wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/multimedia/d3d11.rs:
 *       D3D11Device, D3D11DeviceContext, resource/view bind-flag validation,
 *       constant buffer 16-byte alignment, mip chain sizing, map/unmap state
 *       machine, stage bindings, draw/draw_indexed/draw_instanced/dispatch
 *       validation and command counters.
 *   - rust/crates/vibe-win/src/directx_gpu_dlls/d3d11_warp_dxbc.rs:
 *       D3D_DRIVER_TYPE, D3D_FEATURE_LEVEL, DXGI_FORMAT element sizing.
 *
 * Specification constants match Direct3D 11 / DXGI SDK headers:
 *   - d3dcommon.h (D3D_DRIVER_TYPE, D3D_FEATURE_LEVEL, D3D_PRIMITIVE_TOPOLOGY)
 *   - dxgiformat.h (DXGI_FORMAT numeric values 0..132)
 *   - d3d11.h (D3D11_USAGE, D3D11_BIND_FLAG, D3D11_CPU_ACCESS_FLAG,
 *              D3D11_COMPARISON_FUNC, D3D11_FILL_MODE, D3D11_CULL_MODE,
 *              D3D11_BLEND, D3D11_BLEND_OP, D3D11CalcSubresource)
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- HRESULT status codes ---- */

#define S_OK                    0x00000000u
#define E_INVALIDARG            0x80070057u
#define E_OUTOFMEMORY           0x8007000Eu
#define DXGI_ERROR_INVALID_CALL 0x887A0001u
#define DXGI_ERROR_UNSUPPORTED  0x887A0004u

/* ---- D3D11 pipeline limits ---- */

#define D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT        32u
#define D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT 14u
#define D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT            8u
#define D3D11_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION 65535u

#define MAX_BUFFERS   64u
#define MAX_TEXTURES  64u
#define MAX_VIEWS     64u
#define MAX_STATES    32u
#define MAX_SHADERS   32u
#define MAX_COMMANDS  128u

/* ---- D3D_DRIVER_TYPE ---- */

#define D3D_DRIVER_TYPE_UNKNOWN   0u
#define D3D_DRIVER_TYPE_HARDWARE  1u
#define D3D_DRIVER_TYPE_REFERENCE 2u
#define D3D_DRIVER_TYPE_NULL      3u
#define D3D_DRIVER_TYPE_SOFTWARE  4u
#define D3D_DRIVER_TYPE_WARP      5u

/* ---- D3D_FEATURE_LEVEL ---- */

#define D3D_FEATURE_LEVEL_9_1  0x9100u
#define D3D_FEATURE_LEVEL_9_2  0x9200u
#define D3D_FEATURE_LEVEL_9_3  0x9300u
#define D3D_FEATURE_LEVEL_10_0 0xA000u
#define D3D_FEATURE_LEVEL_10_1 0xA100u
#define D3D_FEATURE_LEVEL_11_0 0xB000u
#define D3D_FEATURE_LEVEL_11_1 0xB100u

/* ---- DXGI_FORMAT ---- */

#define DXGI_FORMAT_UNKNOWN                0u
#define DXGI_FORMAT_R32G32B32A32_FLOAT     2u
#define DXGI_FORMAT_R32G32B32A32_UINT      3u
#define DXGI_FORMAT_R32G32B32A32_SINT      4u
#define DXGI_FORMAT_R32G32B32_FLOAT        6u
#define DXGI_FORMAT_R32G32B32_UINT         7u
#define DXGI_FORMAT_R32G32B32_SINT         8u
#define DXGI_FORMAT_R16G16B16A16_FLOAT     10u
#define DXGI_FORMAT_R16G16B16A16_UNORM     11u
#define DXGI_FORMAT_R16G16B16A16_UINT      12u
#define DXGI_FORMAT_R16G16B16A16_SNORM     13u
#define DXGI_FORMAT_R16G16B16A16_SINT      14u
#define DXGI_FORMAT_R32G32_FLOAT           16u
#define DXGI_FORMAT_R32G32_UINT            17u
#define DXGI_FORMAT_R32G32_SINT            18u
#define DXGI_FORMAT_R10G10B10A2_UNORM      24u
#define DXGI_FORMAT_R10G10B10A2_UINT       25u
#define DXGI_FORMAT_R11G11B10_FLOAT        26u
#define DXGI_FORMAT_R8G8B8A8_UNORM         28u
#define DXGI_FORMAT_R8G8B8A8_UNORM_SRGB    29u
#define DXGI_FORMAT_R8G8B8A8_UINT          30u
#define DXGI_FORMAT_R8G8B8A8_SNORM         31u
#define DXGI_FORMAT_R8G8B8A8_SINT          32u
#define DXGI_FORMAT_R16G16_FLOAT           34u
#define DXGI_FORMAT_R16G16_UNORM           35u
#define DXGI_FORMAT_R16G16_UINT            36u
#define DXGI_FORMAT_R16G16_SNORM           37u
#define DXGI_FORMAT_R16G16_SINT            38u
#define DXGI_FORMAT_D32_FLOAT              40u
#define DXGI_FORMAT_R32_FLOAT              41u
#define DXGI_FORMAT_R32_UINT               42u
#define DXGI_FORMAT_R32_SINT               43u
#define DXGI_FORMAT_D24_UNORM_S8_UINT      45u
#define DXGI_FORMAT_R8G8_UNORM             49u
#define DXGI_FORMAT_R8G8_UINT              50u
#define DXGI_FORMAT_R8G8_SNORM             51u
#define DXGI_FORMAT_R8G8_SINT              52u
#define DXGI_FORMAT_R16_FLOAT              54u
#define DXGI_FORMAT_D16_UNORM              55u
#define DXGI_FORMAT_R16_UNORM              56u
#define DXGI_FORMAT_R16_UINT               57u
#define DXGI_FORMAT_R16_SNORM              58u
#define DXGI_FORMAT_R16_SINT               59u
#define DXGI_FORMAT_R8_UNORM               61u
#define DXGI_FORMAT_R8_UINT                62u
#define DXGI_FORMAT_R8_SNORM               63u
#define DXGI_FORMAT_R8_SINT                64u
#define DXGI_FORMAT_A8_UNORM               65u
#define DXGI_FORMAT_BC1_UNORM              71u
#define DXGI_FORMAT_BC1_UNORM_SRGB         72u
#define DXGI_FORMAT_BC2_UNORM              74u
#define DXGI_FORMAT_BC2_UNORM_SRGB         75u
#define DXGI_FORMAT_BC3_UNORM              77u
#define DXGI_FORMAT_BC3_UNORM_SRGB         78u
#define DXGI_FORMAT_BC4_UNORM              80u
#define DXGI_FORMAT_BC4_SNORM              81u
#define DXGI_FORMAT_BC5_UNORM              83u
#define DXGI_FORMAT_BC5_SNORM              84u
#define DXGI_FORMAT_B5G6R5_UNORM           85u
#define DXGI_FORMAT_B5G5R5A1_UNORM         86u
#define DXGI_FORMAT_B8G8R8A8_UNORM         87u
#define DXGI_FORMAT_B8G8R8X8_UNORM         88u
#define DXGI_FORMAT_B8G8R8A8_UNORM_SRGB    91u
#define DXGI_FORMAT_B8G8R8X8_UNORM_SRGB    93u
#define DXGI_FORMAT_BC6H_UF16              95u
#define DXGI_FORMAT_BC6H_SF16              96u
#define DXGI_FORMAT_BC7_UNORM              98u
#define DXGI_FORMAT_BC7_UNORM_SRGB         99u
#define DXGI_FORMAT_NV12                   103u
#define DXGI_FORMAT_B4G4R4A4_UNORM         115u

/* ---- D3D11_USAGE ---- */

#define D3D11_USAGE_DEFAULT   0u
#define D3D11_USAGE_IMMUTABLE 1u
#define D3D11_USAGE_DYNAMIC   2u
#define D3D11_USAGE_STAGING   3u

/* ---- D3D11_BIND_FLAG ---- */

#define D3D11_BIND_VERTEX_BUFFER    0x0001u
#define D3D11_BIND_INDEX_BUFFER     0x0002u
#define D3D11_BIND_CONSTANT_BUFFER  0x0004u
#define D3D11_BIND_SHADER_RESOURCE  0x0008u
#define D3D11_BIND_STREAM_OUTPUT    0x0010u
#define D3D11_BIND_RENDER_TARGET    0x0020u
#define D3D11_BIND_DEPTH_STENCIL    0x0040u
#define D3D11_BIND_UNORDERED_ACCESS 0x0080u

/* ---- D3D11_CPU_ACCESS_FLAG ---- */

#define D3D11_CPU_ACCESS_WRITE 0x00010000u
#define D3D11_CPU_ACCESS_READ  0x00020000u

/* ---- D3D11_PRIMITIVE_TOPOLOGY ---- */

#define D3D11_PRIMITIVE_TOPOLOGY_UNDEFINED     0u
#define D3D11_PRIMITIVE_TOPOLOGY_POINTLIST     1u
#define D3D11_PRIMITIVE_TOPOLOGY_LINELIST      2u
#define D3D11_PRIMITIVE_TOPOLOGY_LINESTRIP     3u
#define D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST  4u
#define D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP 5u
#define D3D11_PRIMITIVE_TOPOLOGY_LINELIST_ADJ  10u
#define D3D11_PRIMITIVE_TOPOLOGY_LINESTRIP_ADJ 11u
#define D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST_ADJ  12u
#define D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP_ADJ 13u

/* ---- D3D11_COMPARISON_FUNC ---- */

#define D3D11_COMPARISON_NEVER         1u
#define D3D11_COMPARISON_LESS          2u
#define D3D11_COMPARISON_EQUAL         3u
#define D3D11_COMPARISON_LESS_EQUAL    4u
#define D3D11_COMPARISON_GREATER       5u
#define D3D11_COMPARISON_NOT_EQUAL     6u
#define D3D11_COMPARISON_GREATER_EQUAL 7u
#define D3D11_COMPARISON_ALWAYS        8u

/* ---- D3D11_FILL_MODE / D3D11_CULL_MODE ---- */

#define D3D11_FILL_WIREFRAME 2u
#define D3D11_FILL_SOLID     3u

#define D3D11_CULL_NONE  1u
#define D3D11_CULL_FRONT 2u
#define D3D11_CULL_BACK  3u

/* ---- D3D11_BLEND / D3D11_BLEND_OP ---- */

#define D3D11_BLEND_ZERO           1u
#define D3D11_BLEND_ONE            2u
#define D3D11_BLEND_SRC_COLOR      3u
#define D3D11_BLEND_INV_SRC_COLOR  4u
#define D3D11_BLEND_SRC_ALPHA      5u
#define D3D11_BLEND_INV_SRC_ALPHA  6u
#define D3D11_BLEND_DEST_ALPHA     7u
#define D3D11_BLEND_INV_DEST_ALPHA 8u
#define D3D11_BLEND_DEST_COLOR     9u
#define D3D11_BLEND_INV_DEST_COLOR 10u

#define D3D11_BLEND_OP_ADD          1u
#define D3D11_BLEND_OP_SUBTRACT     2u
#define D3D11_BLEND_OP_REV_SUBTRACT 3u
#define D3D11_BLEND_OP_MIN          4u
#define D3D11_BLEND_OP_MAX          5u

/* ---- D3D11_MAP ---- */

#define D3D11_MAP_READ               1u
#define D3D11_MAP_WRITE              2u
#define D3D11_MAP_READ_WRITE         3u
#define D3D11_MAP_WRITE_DISCARD      4u
#define D3D11_MAP_WRITE_NO_OVERWRITE 5u

/* ---- View target kinds ---- */

#define D3D11_TARGET_BUFFER    1u
#define D3D11_TARGET_TEXTURE2D 2u

/* ---- Command types ---- */

#define CMD_CLEAR_RTV              1u
#define CMD_CLEAR_DSV              2u
#define CMD_DRAW                   3u
#define CMD_DRAW_INDEXED           4u
#define CMD_DRAW_INSTANCED         5u
#define CMD_DRAW_INDEXED_INSTANCED 6u
#define CMD_DISPATCH               7u

/* ---- Internal state records ---- */

typedef struct {
    uint32_t handle;
    uint32_t byte_width;
    uint32_t usage;
    uint32_t bind_flags;
    uint32_t cpu_access_flags;
    uint32_t structure_byte_stride;
    uint8_t  mapped;
    uint8_t  used;
    uint8_t  pad[2];
} D3D11BufferRec;

typedef struct {
    uint32_t handle;
    uint32_t width;
    uint32_t height;
    uint32_t mip_levels;
    uint32_t array_size;
    uint32_t format;
    uint32_t usage;
    uint32_t bind_flags;
    uint32_t cpu_access_flags;
    uint32_t total_bytes;
    uint8_t  used;
    uint8_t  pad[3];
} D3D11Texture2DRec;

typedef struct {
    uint32_t handle;
    uint32_t target_kind;
    uint32_t target_handle;
    uint32_t format;
    uint8_t  used;
    uint8_t  pad[3];
} D3D11ViewRec;

typedef struct {
    uint32_t handle;
    uint32_t a;
    uint32_t b;
    uint32_t c;
    uint32_t d;
    uint32_t e;
    uint32_t f;
    uint8_t  used;
    uint8_t  pad[3];
} D3D11StateRec;

typedef struct {
    uint32_t handle;
    uint32_t bytecode_len;
    uint8_t  used;
    uint8_t  pad[3];
} D3D11ShaderRec;

typedef struct {
    uint32_t cmd_type;
    uint32_t p0;
    uint32_t p1;
    uint32_t p2;
    uint32_t p3;
} D3D11CommandRec;

typedef struct {
    uint32_t buffer;
    uint32_t stride;
    uint32_t offset;
} VertexBufferBinding;

typedef struct {
    uint32_t initialized;
    uint32_t driver_type;
    uint32_t feature_level;
    uint32_t create_flags;
    uint32_t next_handle;

    D3D11BufferRec    buffers[MAX_BUFFERS];
    D3D11Texture2DRec textures[MAX_TEXTURES];
    D3D11ViewRec      rtvs[MAX_VIEWS];
    D3D11ViewRec      dsvs[MAX_VIEWS];
    D3D11ViewRec      srvs[MAX_VIEWS];
    D3D11ViewRec      uavs[MAX_VIEWS];
    D3D11StateRec     blend_states[MAX_STATES];
    D3D11StateRec     raster_states[MAX_STATES];
    D3D11StateRec     depth_states[MAX_STATES];
    D3D11StateRec     sampler_states[MAX_STATES];
    D3D11ShaderRec    vs_shaders[MAX_SHADERS];
    D3D11ShaderRec    ps_shaders[MAX_SHADERS];
    D3D11ShaderRec    cs_shaders[MAX_SHADERS];

    /* Immediate context bindings */
    uint32_t            topology;
    VertexBufferBinding vb_slots[D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT];
    uint32_t            ib_buffer;
    uint32_t            ib_format;
    uint32_t            ib_offset;

    uint32_t vs_bound;
    uint32_t ps_bound;
    uint32_t cs_bound;

    uint32_t vs_cb[D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];
    uint32_t ps_cb[D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];
    uint32_t cs_cb[D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];

    uint32_t rs_state;
    float    vp_x, vp_y, vp_w, vp_h, vp_min_z, vp_max_z;
    int32_t  scissor_l, scissor_t, scissor_r, scissor_b;

    uint32_t om_rtvs[D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT];
    uint32_t om_dsv;
    uint32_t om_blend_state;
    uint32_t om_depth_state;
    uint32_t om_stencil_ref;

    /* Recorded commands and counters */
    D3D11CommandRec commands[MAX_COMMANDS];
    uint32_t        command_count;
    uint32_t        draw_calls;
    uint32_t        dispatch_calls;
    uint32_t        clear_calls;
    uint64_t        total_thread_groups;
} D3D11DeviceState;

static D3D11DeviceState g_d3d;

static void zero_bytes(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    for (uint32_t i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

static uint32_t alloc_handle(void) {
    uint32_t id = g_d3d.next_handle;
    if (id == 0) {
        id = 1;
    }
    g_d3d.next_handle = id + 1u;
    if (g_d3d.next_handle == 0) {
        g_d3d.next_handle = 1u;
    }
    return id;
}

static float clamp01(float x) {
    if (x < 0.0f) {
        return 0.0f;
    }
    if (x > 1.0f) {
        return 1.0f;
    }
    return x;
}

static void record_cmd(uint32_t type, uint32_t p0, uint32_t p1, uint32_t p2, uint32_t p3) {
    if (g_d3d.command_count < MAX_COMMANDS) {
        D3D11CommandRec *c = &g_d3d.commands[g_d3d.command_count++];
        c->cmd_type = type;
        c->p0 = p0;
        c->p1 = p1;
        c->p2 = p2;
        c->p3 = p3;
    }
}

static D3D11BufferRec *find_buffer(uint32_t handle) {
    if (handle == 0) {
        return (D3D11BufferRec *)0;
    }
    for (uint32_t i = 0; i < MAX_BUFFERS; ++i) {
        if (g_d3d.buffers[i].used && g_d3d.buffers[i].handle == handle) {
            return &g_d3d.buffers[i];
        }
    }
    return (D3D11BufferRec *)0;
}

static D3D11Texture2DRec *find_texture(uint32_t handle) {
    if (handle == 0) {
        return (D3D11Texture2DRec *)0;
    }
    for (uint32_t i = 0; i < MAX_TEXTURES; ++i) {
        if (g_d3d.textures[i].used && g_d3d.textures[i].handle == handle) {
            return &g_d3d.textures[i];
        }
    }
    return (D3D11Texture2DRec *)0;
}

static D3D11ViewRec *find_view(D3D11ViewRec *pool, uint32_t handle) {
    if (handle == 0) {
        return (D3D11ViewRec *)0;
    }
    for (uint32_t i = 0; i < MAX_VIEWS; ++i) {
        if (pool[i].used && pool[i].handle == handle) {
            return &pool[i];
        }
    }
    return (D3D11ViewRec *)0;
}

static D3D11StateRec *find_state(D3D11StateRec *pool, uint32_t handle) {
    if (handle == 0) {
        return (D3D11StateRec *)0;
    }
    for (uint32_t i = 0; i < MAX_STATES; ++i) {
        if (pool[i].used && pool[i].handle == handle) {
            return &pool[i];
        }
    }
    return (D3D11StateRec *)0;
}

static D3D11ShaderRec *find_shader(D3D11ShaderRec *pool, uint32_t handle) {
    if (handle == 0) {
        return (D3D11ShaderRec *)0;
    }
    for (uint32_t i = 0; i < MAX_SHADERS; ++i) {
        if (pool[i].used && pool[i].handle == handle) {
            return &pool[i];
        }
    }
    return (D3D11ShaderRec *)0;
}

static uint32_t validate_resource_usage(uint32_t usage, uint32_t bind_flags, uint32_t cpu_access, uint32_t has_init) {
    if (usage > D3D11_USAGE_STAGING) {
        return E_INVALIDARG;
    }
    if (usage == D3D11_USAGE_IMMUTABLE) {
        if (!has_init || cpu_access != 0) {
            return E_INVALIDARG;
        }
        if (bind_flags & (D3D11_BIND_RENDER_TARGET | D3D11_BIND_DEPTH_STENCIL | D3D11_BIND_UNORDERED_ACCESS)) {
            return E_INVALIDARG;
        }
    } else if (usage == D3D11_USAGE_DYNAMIC) {
        if ((cpu_access & D3D11_CPU_ACCESS_WRITE) == 0 || (cpu_access & D3D11_CPU_ACCESS_READ) != 0) {
            return E_INVALIDARG;
        }
        if (bind_flags & (D3D11_BIND_RENDER_TARGET | D3D11_BIND_DEPTH_STENCIL | D3D11_BIND_UNORDERED_ACCESS)) {
            return E_INVALIDARG;
        }
    } else if (usage == D3D11_USAGE_STAGING) {
        if (bind_flags != 0) {
            return E_INVALIDARG;
        }
    } else {
        /* D3D11_USAGE_DEFAULT forbids CPU access flags. */
        if (cpu_access != 0) {
            return E_INVALIDARG;
        }
    }
    return S_OK;
}

/* ============================================================================
 * 1. Pure DXGI_FORMAT and subresource geometry helpers
 * ============================================================================ */

WASM_EXPORT uint32_t d3d11_dxgi_format_byte_size(uint32_t fmt) {
    switch (fmt) {
        case DXGI_FORMAT_R32G32B32A32_FLOAT:
        case DXGI_FORMAT_R32G32B32A32_UINT:
        case DXGI_FORMAT_R32G32B32A32_SINT:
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
        case DXGI_FORMAT_NV12:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d11_dxgi_format_block_size(uint32_t fmt) {
    switch (fmt) {
        case DXGI_FORMAT_BC1_UNORM:
        case DXGI_FORMAT_BC1_UNORM_SRGB:
        case DXGI_FORMAT_BC4_UNORM:
        case DXGI_FORMAT_BC4_SNORM:
            return 8u;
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
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d11_dxgi_format_is_block_compressed(uint32_t fmt) {
    return d3d11_dxgi_format_block_size(fmt) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d11_dxgi_format_is_depth_stencil(uint32_t fmt) {
    return (fmt == DXGI_FORMAT_D32_FLOAT ||
            fmt == DXGI_FORMAT_D24_UNORM_S8_UINT ||
            fmt == DXGI_FORMAT_D16_UNORM) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d11_dxgi_format_row_pitch(uint32_t fmt, uint32_t width) {
    uint32_t bpp = d3d11_dxgi_format_byte_size(fmt);
    if (bpp != 0u) {
        return width * bpp;
    }
    uint32_t bs = d3d11_dxgi_format_block_size(fmt);
    if (bs != 0u) {
        uint32_t bw = (width + 3u) / 4u;
        return bw * bs;
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d11_dxgi_format_surface_size(uint32_t fmt, uint32_t width, uint32_t height) {
    uint32_t bpp = d3d11_dxgi_format_byte_size(fmt);
    if (bpp != 0u) {
        if (fmt == DXGI_FORMAT_NV12) {
            /* NV12 is 4:2:0 planar: Y plane (w*h) + interleaved UV plane (w*h/2). */
            return (width * height * 3u) / 2u;
        }
        return width * height * bpp;
    }
    uint32_t bs = d3d11_dxgi_format_block_size(fmt);
    if (bs != 0u) {
        uint32_t bw = (width + 3u) / 4u;
        uint32_t bh = (height + 3u) / 4u;
        return bw * bh * bs;
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d11_calc_mip_levels(uint32_t width, uint32_t height, uint32_t depth) {
    uint32_t m = width;
    if (height > m) {
        m = height;
    }
    if (depth > m) {
        m = depth;
    }
    if (m == 0u) {
        return 0u;
    }
    uint32_t levels = 1u;
    while (m > 1u) {
        m >>= 1u;
        ++levels;
    }
    return levels;
}

WASM_EXPORT uint32_t d3d11_calc_subresource(uint32_t mip_slice, uint32_t array_slice, uint32_t mip_levels) {
    return mip_slice + array_slice * mip_levels;
}

WASM_EXPORT uint32_t d3d11_mip_dimension(uint32_t base_dim, uint32_t mip_slice) {
    if (base_dim == 0u) {
        return 0u;
    }
    if (mip_slice >= 32u) {
        return 1u;
    }
    uint32_t v = base_dim >> mip_slice;
    return v == 0u ? 1u : v;
}

WASM_EXPORT uint32_t d3d11_calc_texture2d_total_bytes(
    uint32_t fmt,
    uint32_t width,
    uint32_t height,
    uint32_t mip_levels,
    uint32_t array_size
) {
    if (width == 0u || height == 0u || array_size == 0u) {
        return 0u;
    }
    uint32_t max_mips = d3d11_calc_mip_levels(width, height, 1u);
    if (mip_levels == 0u || mip_levels > max_mips) {
        mip_levels = max_mips;
    }
    uint32_t per_slice = 0u;
    uint32_t w = width;
    uint32_t h = height;
    for (uint32_t m = 0u; m < mip_levels; ++m) {
        per_slice += d3d11_dxgi_format_surface_size(fmt, w, h);
        w = w > 1u ? (w >> 1u) : 1u;
        h = h > 1u ? (h >> 1u) : 1u;
    }
    return per_slice * array_size;
}

/* ============================================================================
 * 2. Device creation and feature-level negotiation
 * ============================================================================ */

WASM_EXPORT uint32_t D3D11CoreCreateDevice_CheckFeatureLevel(uint32_t driver_type, uint32_t requested_level) {
    uint32_t max_level = 0u;
    switch (driver_type) {
        case D3D_DRIVER_TYPE_HARDWARE:
        case D3D_DRIVER_TYPE_REFERENCE:
        case D3D_DRIVER_TYPE_NULL:
        case D3D_DRIVER_TYPE_WARP:
            max_level = D3D_FEATURE_LEVEL_11_1;
            break;
        case D3D_DRIVER_TYPE_SOFTWARE:
            max_level = D3D_FEATURE_LEVEL_10_1;
            break;
        default:
            return 0u;
    }
    if (requested_level == 0u) {
        return D3D_FEATURE_LEVEL_11_0 <= max_level ? D3D_FEATURE_LEVEL_11_0 : max_level;
    }
    if (requested_level != D3D_FEATURE_LEVEL_9_1 &&
        requested_level != D3D_FEATURE_LEVEL_9_2 &&
        requested_level != D3D_FEATURE_LEVEL_9_3 &&
        requested_level != D3D_FEATURE_LEVEL_10_0 &&
        requested_level != D3D_FEATURE_LEVEL_10_1 &&
        requested_level != D3D_FEATURE_LEVEL_11_0 &&
        requested_level != D3D_FEATURE_LEVEL_11_1) {
        return 0u;
    }
    return requested_level <= max_level ? requested_level : 0u;
}

WASM_EXPORT uint32_t d3d11_create_device(uint32_t driver_type, uint32_t flags, uint32_t requested_level) {
    uint32_t fl = D3D11CoreCreateDevice_CheckFeatureLevel(driver_type, requested_level);
    if (driver_type == D3D_DRIVER_TYPE_UNKNOWN || driver_type > D3D_DRIVER_TYPE_WARP) {
        return E_INVALIDARG;
    }
    if (fl == 0u) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    zero_bytes(&g_d3d, sizeof(g_d3d));
    g_d3d.initialized = 1u;
    g_d3d.driver_type = driver_type;
    g_d3d.feature_level = fl;
    g_d3d.create_flags = flags;
    g_d3d.next_handle = 1u;
    g_d3d.vp_min_z = 0.0f;
    g_d3d.vp_max_z = 1.0f;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_get_feature_level(void) {
    return g_d3d.initialized ? g_d3d.feature_level : 0u;
}

/* ============================================================================
 * 3. Resource creation, map/unmap, and view validation
 * ============================================================================ */

WASM_EXPORT uint32_t d3d11_create_buffer(
    uint32_t byte_width,
    uint32_t usage,
    uint32_t bind_flags,
    uint32_t cpu_access,
    uint32_t structure_byte_stride,
    uint32_t has_initial_data,
    uint32_t *out_handle
) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (byte_width == 0u || !out_handle) {
        return E_INVALIDARG;
    }
    if ((bind_flags & D3D11_BIND_CONSTANT_BUFFER) != 0u && (byte_width % 16u) != 0u) {
        return E_INVALIDARG;
    }
    uint32_t hr = validate_resource_usage(usage, bind_flags, cpu_access, has_initial_data);
    if (hr != S_OK) {
        return hr;
    }
    for (uint32_t i = 0; i < MAX_BUFFERS; ++i) {
        if (!g_d3d.buffers[i].used) {
            uint32_t h = alloc_handle();
            g_d3d.buffers[i].handle = h;
            g_d3d.buffers[i].byte_width = byte_width;
            g_d3d.buffers[i].usage = usage;
            g_d3d.buffers[i].bind_flags = bind_flags;
            g_d3d.buffers[i].cpu_access_flags = cpu_access;
            g_d3d.buffers[i].structure_byte_stride = structure_byte_stride;
            g_d3d.buffers[i].mapped = 0u;
            g_d3d.buffers[i].used = 1u;
            *out_handle = h;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d11_map_buffer(uint32_t handle, uint32_t map_type) {
    D3D11BufferRec *b = find_buffer(handle);
    if (!b) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (map_type < D3D11_MAP_READ || map_type > D3D11_MAP_WRITE_NO_OVERWRITE) {
        return E_INVALIDARG;
    }
    if (b->usage == D3D11_USAGE_IMMUTABLE || b->usage == D3D11_USAGE_DEFAULT) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (b->mapped) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if ((map_type == D3D11_MAP_READ || map_type == D3D11_MAP_READ_WRITE) &&
        (b->cpu_access_flags & D3D11_CPU_ACCESS_READ) == 0u) {
        return E_INVALIDARG;
    }
    if (map_type != D3D11_MAP_READ &&
        (b->cpu_access_flags & D3D11_CPU_ACCESS_WRITE) == 0u) {
        return E_INVALIDARG;
    }
    b->mapped = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_unmap_buffer(uint32_t handle) {
    D3D11BufferRec *b = find_buffer(handle);
    if (!b || !b->mapped) {
        return DXGI_ERROR_INVALID_CALL;
    }
    b->mapped = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_get_buffer_byte_width(uint32_t handle) {
    D3D11BufferRec *b = find_buffer(handle);
    return b ? b->byte_width : 0u;
}

WASM_EXPORT uint32_t d3d11_create_texture2d(
    uint32_t width,
    uint32_t height,
    uint32_t mip_levels,
    uint32_t array_size,
    uint32_t format,
    uint32_t usage,
    uint32_t bind_flags,
    uint32_t cpu_access,
    uint32_t has_initial_data,
    uint32_t *out_handle
) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (width == 0u || height == 0u || array_size == 0u || format == DXGI_FORMAT_UNKNOWN || !out_handle) {
        return E_INVALIDARG;
    }
    uint32_t hr = validate_resource_usage(usage, bind_flags, cpu_access, has_initial_data);
    if (hr != S_OK) {
        return hr;
    }
    uint32_t max_mips = d3d11_calc_mip_levels(width, height, 1u);
    if (mip_levels == 0u || mip_levels > max_mips) {
        mip_levels = max_mips;
    }
    uint32_t total = d3d11_calc_texture2d_total_bytes(format, width, height, mip_levels, array_size);
    for (uint32_t i = 0; i < MAX_TEXTURES; ++i) {
        if (!g_d3d.textures[i].used) {
            uint32_t h = alloc_handle();
            g_d3d.textures[i].handle = h;
            g_d3d.textures[i].width = width;
            g_d3d.textures[i].height = height;
            g_d3d.textures[i].mip_levels = mip_levels;
            g_d3d.textures[i].array_size = array_size;
            g_d3d.textures[i].format = format;
            g_d3d.textures[i].usage = usage;
            g_d3d.textures[i].bind_flags = bind_flags;
            g_d3d.textures[i].cpu_access_flags = cpu_access;
            g_d3d.textures[i].total_bytes = total;
            g_d3d.textures[i].used = 1u;
            *out_handle = h;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d11_get_texture2d_mip_levels(uint32_t handle) {
    D3D11Texture2DRec *t = find_texture(handle);
    return t ? t->mip_levels : 0u;
}

WASM_EXPORT uint32_t d3d11_get_texture2d_total_bytes(uint32_t handle) {
    D3D11Texture2DRec *t = find_texture(handle);
    return t ? t->total_bytes : 0u;
}

static uint32_t create_view_common(
    D3D11ViewRec *pool,
    uint32_t target_kind,
    uint32_t target_handle,
    uint32_t format,
    uint32_t required_bind,
    uint32_t *out_handle
) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (!out_handle) {
        return E_INVALIDARG;
    }
    if (target_kind == D3D11_TARGET_BUFFER) {
        D3D11BufferRec *b = find_buffer(target_handle);
        if (!b || (b->bind_flags & required_bind) == 0u) {
            return DXGI_ERROR_INVALID_CALL;
        }
    } else if (target_kind == D3D11_TARGET_TEXTURE2D) {
        D3D11Texture2DRec *t = find_texture(target_handle);
        if (!t || (t->bind_flags & required_bind) == 0u) {
            return DXGI_ERROR_INVALID_CALL;
        }
    } else {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < MAX_VIEWS; ++i) {
        if (!pool[i].used) {
            uint32_t h = alloc_handle();
            pool[i].handle = h;
            pool[i].target_kind = target_kind;
            pool[i].target_handle = target_handle;
            pool[i].format = format;
            pool[i].used = 1u;
            *out_handle = h;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d11_create_rtv(uint32_t target_kind, uint32_t target_handle, uint32_t format, uint32_t *out_handle) {
    return create_view_common(g_d3d.rtvs, target_kind, target_handle, format, D3D11_BIND_RENDER_TARGET, out_handle);
}

WASM_EXPORT uint32_t d3d11_create_dsv(uint32_t tex_handle, uint32_t format, uint32_t *out_handle) {
    if (!d3d11_dxgi_format_is_depth_stencil(format)) {
        return E_INVALIDARG;
    }
    return create_view_common(g_d3d.dsvs, D3D11_TARGET_TEXTURE2D, tex_handle, format, D3D11_BIND_DEPTH_STENCIL, out_handle);
}

WASM_EXPORT uint32_t d3d11_create_srv(uint32_t target_kind, uint32_t target_handle, uint32_t format, uint32_t *out_handle) {
    return create_view_common(g_d3d.srvs, target_kind, target_handle, format, D3D11_BIND_SHADER_RESOURCE, out_handle);
}

WASM_EXPORT uint32_t d3d11_create_uav(uint32_t target_kind, uint32_t target_handle, uint32_t format, uint32_t *out_handle) {
    return create_view_common(g_d3d.uavs, target_kind, target_handle, format, D3D11_BIND_UNORDERED_ACCESS, out_handle);
}

/* ============================================================================
 * 4. Pipeline state objects and shaders
 * ============================================================================ */

static uint32_t create_state_common(
    D3D11StateRec *pool,
    uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t f,
    uint32_t *out_handle
) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (!out_handle) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < MAX_STATES; ++i) {
        if (!pool[i].used) {
            uint32_t h = alloc_handle();
            pool[i].handle = h;
            pool[i].a = a;
            pool[i].b = b;
            pool[i].c = c;
            pool[i].d = d;
            pool[i].e = e;
            pool[i].f = f;
            pool[i].used = 1u;
            *out_handle = h;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d11_create_blend_state(
    uint32_t blend_enable,
    uint32_t src_blend,
    uint32_t dest_blend,
    uint32_t blend_op,
    uint32_t write_mask,
    uint32_t *out_handle
) {
    if (src_blend < D3D11_BLEND_ZERO || src_blend > D3D11_BLEND_INV_DEST_COLOR ||
        dest_blend < D3D11_BLEND_ZERO || dest_blend > D3D11_BLEND_INV_DEST_COLOR ||
        blend_op < D3D11_BLEND_OP_ADD || blend_op > D3D11_BLEND_OP_MAX) {
        return E_INVALIDARG;
    }
    return create_state_common(
        g_d3d.blend_states,
        blend_enable ? 1u : 0u,
        src_blend,
        dest_blend,
        blend_op,
        write_mask & 0x0Fu,
        0u,
        out_handle
    );
}

WASM_EXPORT uint32_t d3d11_create_rasterizer_state(
    uint32_t fill_mode,
    uint32_t cull_mode,
    uint32_t front_ccw,
    int32_t depth_bias,
    uint32_t scissor_enable,
    uint32_t *out_handle
) {
    if ((fill_mode != D3D11_FILL_WIREFRAME && fill_mode != D3D11_FILL_SOLID) ||
        (cull_mode < D3D11_CULL_NONE || cull_mode > D3D11_CULL_BACK)) {
        return E_INVALIDARG;
    }
    return create_state_common(
        g_d3d.raster_states,
        fill_mode,
        cull_mode,
        front_ccw ? 1u : 0u,
        (uint32_t)depth_bias,
        scissor_enable ? 1u : 0u,
        0u,
        out_handle
    );
}

WASM_EXPORT uint32_t d3d11_create_depth_stencil_state(
    uint32_t depth_enable,
    uint32_t depth_write_enable,
    uint32_t depth_func,
    uint32_t stencil_enable,
    uint32_t read_mask,
    uint32_t write_mask,
    uint32_t *out_handle
) {
    if (depth_func < D3D11_COMPARISON_NEVER || depth_func > D3D11_COMPARISON_ALWAYS) {
        return E_INVALIDARG;
    }
    return create_state_common(
        g_d3d.depth_states,
        depth_enable ? 1u : 0u,
        depth_write_enable ? 1u : 0u,
        depth_func,
        stencil_enable ? 1u : 0u,
        read_mask & 0xFFu,
        write_mask & 0xFFu,
        out_handle
    );
}

WASM_EXPORT uint32_t d3d11_create_sampler_state(
    uint32_t filter,
    uint32_t addr_u,
    uint32_t addr_v,
    uint32_t addr_w,
    uint32_t max_anisotropy,
    uint32_t cmp_func,
    uint32_t *out_handle
) {
    if (max_anisotropy == 0u || max_anisotropy > 16u ||
        cmp_func < D3D11_COMPARISON_NEVER || cmp_func > D3D11_COMPARISON_ALWAYS) {
        return E_INVALIDARG;
    }
    return create_state_common(
        g_d3d.sampler_states,
        filter,
        addr_u,
        addr_v,
        addr_w,
        max_anisotropy,
        cmp_func,
        out_handle
    );
}

static uint32_t create_shader_common(D3D11ShaderRec *pool, uint32_t bytecode_len, uint32_t *out_handle) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (bytecode_len == 0u || !out_handle) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < MAX_SHADERS; ++i) {
        if (!pool[i].used) {
            uint32_t h = alloc_handle();
            pool[i].handle = h;
            pool[i].bytecode_len = bytecode_len;
            pool[i].used = 1u;
            *out_handle = h;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d11_create_vertex_shader(uint32_t bytecode_len, uint32_t *out_handle) {
    return create_shader_common(g_d3d.vs_shaders, bytecode_len, out_handle);
}

WASM_EXPORT uint32_t d3d11_create_pixel_shader(uint32_t bytecode_len, uint32_t *out_handle) {
    return create_shader_common(g_d3d.ps_shaders, bytecode_len, out_handle);
}

WASM_EXPORT uint32_t d3d11_create_compute_shader(uint32_t bytecode_len, uint32_t *out_handle) {
    return create_shader_common(g_d3d.cs_shaders, bytecode_len, out_handle);
}

/* ============================================================================
 * 5. Immediate context binding and draw/dispatch recording
 * ============================================================================ */

WASM_EXPORT uint32_t d3d11_ia_set_primitive_topology(uint32_t topology) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.topology = topology;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_ia_set_vertex_buffer(uint32_t slot, uint32_t buf_handle, uint32_t stride, uint32_t offset) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (slot >= D3D11_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT) {
        return E_INVALIDARG;
    }
    if (buf_handle != 0u) {
        D3D11BufferRec *b = find_buffer(buf_handle);
        if (!b || (b->bind_flags & D3D11_BIND_VERTEX_BUFFER) == 0u) {
            return DXGI_ERROR_INVALID_CALL;
        }
    }
    g_d3d.vb_slots[slot].buffer = buf_handle;
    g_d3d.vb_slots[slot].stride = stride;
    g_d3d.vb_slots[slot].offset = offset;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_ia_set_index_buffer(uint32_t buf_handle, uint32_t format, uint32_t offset) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (buf_handle != 0u) {
        D3D11BufferRec *b = find_buffer(buf_handle);
        if (!b || (b->bind_flags & D3D11_BIND_INDEX_BUFFER) == 0u) {
            return DXGI_ERROR_INVALID_CALL;
        }
        if (format != DXGI_FORMAT_R16_UINT && format != DXGI_FORMAT_R32_UINT) {
            return E_INVALIDARG;
        }
    }
    g_d3d.ib_buffer = buf_handle;
    g_d3d.ib_format = format;
    g_d3d.ib_offset = offset;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_vs_set_shader(uint32_t shader_handle) {
    if (shader_handle != 0u && !find_shader(g_d3d.vs_shaders, shader_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.vs_bound = shader_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_ps_set_shader(uint32_t shader_handle) {
    if (shader_handle != 0u && !find_shader(g_d3d.ps_shaders, shader_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.ps_bound = shader_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_cs_set_shader(uint32_t shader_handle) {
    if (shader_handle != 0u && !find_shader(g_d3d.cs_shaders, shader_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.cs_bound = shader_handle;
    return S_OK;
}

static uint32_t set_cb_slot(uint32_t *slots, uint32_t slot, uint32_t buf_handle) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (slot >= D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT) {
        return E_INVALIDARG;
    }
    if (buf_handle != 0u) {
        D3D11BufferRec *b = find_buffer(buf_handle);
        if (!b || (b->bind_flags & D3D11_BIND_CONSTANT_BUFFER) == 0u) {
            return DXGI_ERROR_INVALID_CALL;
        }
    }
    slots[slot] = buf_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_vs_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d.vs_cb, slot, buf_handle);
}

WASM_EXPORT uint32_t d3d11_ps_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d.ps_cb, slot, buf_handle);
}

WASM_EXPORT uint32_t d3d11_cs_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d.cs_cb, slot, buf_handle);
}

WASM_EXPORT uint32_t d3d11_rs_set_state(uint32_t state_handle) {
    if (state_handle != 0u && !find_state(g_d3d.raster_states, state_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.rs_state = state_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_rs_set_viewport(float x, float y, float w, float h, float min_z, float max_z) {
    if (w < 0.0f || h < 0.0f || min_z < 0.0f || max_z > 1.0f || min_z > max_z) {
        return E_INVALIDARG;
    }
    g_d3d.vp_x = x;
    g_d3d.vp_y = y;
    g_d3d.vp_w = w;
    g_d3d.vp_h = h;
    g_d3d.vp_min_z = min_z;
    g_d3d.vp_max_z = max_z;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_rs_set_scissor_rect(int32_t left, int32_t top, int32_t right, int32_t bottom) {
    if (left > right || top > bottom) {
        return E_INVALIDARG;
    }
    g_d3d.scissor_l = left;
    g_d3d.scissor_t = top;
    g_d3d.scissor_r = right;
    g_d3d.scissor_b = bottom;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_om_set_render_target(uint32_t slot, uint32_t rtv_handle, uint32_t dsv_handle) {
    if (!g_d3d.initialized) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (slot >= D3D11_SIMULTANEOUS_RENDER_TARGET_COUNT) {
        return E_INVALIDARG;
    }
    if (rtv_handle != 0u && !find_view(g_d3d.rtvs, rtv_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (dsv_handle != 0u && !find_view(g_d3d.dsvs, dsv_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.om_rtvs[slot] = rtv_handle;
    g_d3d.om_dsv = dsv_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_om_set_blend_state(uint32_t state_handle) {
    if (state_handle != 0u && !find_state(g_d3d.blend_states, state_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.om_blend_state = state_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_om_set_depth_stencil_state(uint32_t state_handle, uint32_t stencil_ref) {
    if (state_handle != 0u && !find_state(g_d3d.depth_states, state_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    g_d3d.om_depth_state = state_handle;
    g_d3d.om_stencil_ref = stencil_ref;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_clear_rtv(uint32_t rtv_handle, float r, float g, float b, float a) {
    if (!find_view(g_d3d.rtvs, rtv_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    (void)r;
    (void)g;
    (void)b;
    (void)a;
    record_cmd(CMD_CLEAR_RTV, rtv_handle, 0u, 0u, 0u);
    ++g_d3d.clear_calls;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_clear_dsv(uint32_t dsv_handle, uint32_t clear_flags, float depth, uint32_t stencil) {
    if (!find_view(g_d3d.dsvs, dsv_handle)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    (void)depth;
    record_cmd(CMD_CLEAR_DSV, dsv_handle, clear_flags, stencil & 0xFFu, 0u);
    ++g_d3d.clear_calls;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_draw(uint32_t vertex_count, uint32_t start_vertex) {
    if (!g_d3d.initialized || g_d3d.topology == D3D11_PRIMITIVE_TOPOLOGY_UNDEFINED) {
        return DXGI_ERROR_INVALID_CALL;
    }
    record_cmd(CMD_DRAW, vertex_count, start_vertex, g_d3d.topology, g_d3d.vs_bound);
    ++g_d3d.draw_calls;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_draw_indexed(uint32_t index_count, uint32_t start_index, int32_t base_vertex) {
    if (!g_d3d.initialized || g_d3d.topology == D3D11_PRIMITIVE_TOPOLOGY_UNDEFINED || g_d3d.ib_buffer == 0u) {
        return DXGI_ERROR_INVALID_CALL;
    }
    record_cmd(CMD_DRAW_INDEXED, index_count, start_index, (uint32_t)base_vertex, g_d3d.ib_buffer);
    ++g_d3d.draw_calls;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_draw_instanced(
    uint32_t vertex_count_per_instance,
    uint32_t instance_count,
    uint32_t start_vertex,
    uint32_t start_instance
) {
    if (!g_d3d.initialized || g_d3d.topology == D3D11_PRIMITIVE_TOPOLOGY_UNDEFINED) {
        return DXGI_ERROR_INVALID_CALL;
    }
    record_cmd(CMD_DRAW_INSTANCED, vertex_count_per_instance, instance_count, start_vertex, start_instance);
    ++g_d3d.draw_calls;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_dispatch(uint32_t gx, uint32_t gy, uint32_t gz) {
    if (!g_d3d.initialized || g_d3d.cs_bound == 0u) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (gx > D3D11_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION ||
        gy > D3D11_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION ||
        gz > D3D11_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION) {
        return E_INVALIDARG;
    }
    record_cmd(CMD_DISPATCH, g_d3d.cs_bound, gx, gy, gz);
    ++g_d3d.dispatch_calls;
    g_d3d.total_thread_groups += (uint64_t)gx * (uint64_t)gy * (uint64_t)gz;
    return S_OK;
}

WASM_EXPORT uint32_t d3d11_get_draw_calls(void) {
    return g_d3d.draw_calls;
}

WASM_EXPORT uint32_t d3d11_get_dispatch_calls(void) {
    return g_d3d.dispatch_calls;
}

WASM_EXPORT uint32_t d3d11_get_clear_calls(void) {
    return g_d3d.clear_calls;
}

WASM_EXPORT uint32_t d3d11_get_total_thread_groups_lo(void) {
    return (uint32_t)(g_d3d.total_thread_groups & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t d3d11_get_total_thread_groups_hi(void) {
    return (uint32_t)(g_d3d.total_thread_groups >> 32u);
}

WASM_EXPORT uint32_t d3d11_get_command_count(void) {
    return g_d3d.command_count;
}

WASM_EXPORT uint32_t d3d11_flush_commands(void) {
    uint32_t flushed = g_d3d.command_count;
    g_d3d.command_count = 0u;
    return flushed;
}

/* ============================================================================
 * 6. Pure depth/stencil, blend, topology, and edge-function math
 * ============================================================================ */

WASM_EXPORT uint32_t d3d11_eval_comparison(uint32_t func, float src, float dst) {
    switch (func) {
        case D3D11_COMPARISON_NEVER:         return 0u;
        case D3D11_COMPARISON_LESS:          return src < dst ? 1u : 0u;
        case D3D11_COMPARISON_EQUAL:         return src == dst ? 1u : 0u;
        case D3D11_COMPARISON_LESS_EQUAL:    return src <= dst ? 1u : 0u;
        case D3D11_COMPARISON_GREATER:       return src > dst ? 1u : 0u;
        case D3D11_COMPARISON_NOT_EQUAL:     return src != dst ? 1u : 0u;
        case D3D11_COMPARISON_GREATER_EQUAL: return src >= dst ? 1u : 0u;
        case D3D11_COMPARISON_ALWAYS:        return 1u;
        default:                             return 0u;
    }
}

static float resolve_blend_factor(uint32_t factor, float src_c, float dst_c, float src_a, float dst_a) {
    switch (factor) {
        case D3D11_BLEND_ZERO:           return 0.0f;
        case D3D11_BLEND_ONE:            return 1.0f;
        case D3D11_BLEND_SRC_COLOR:      return src_c;
        case D3D11_BLEND_INV_SRC_COLOR:  return 1.0f - src_c;
        case D3D11_BLEND_SRC_ALPHA:      return src_a;
        case D3D11_BLEND_INV_SRC_ALPHA:  return 1.0f - src_a;
        case D3D11_BLEND_DEST_ALPHA:     return dst_a;
        case D3D11_BLEND_INV_DEST_ALPHA: return 1.0f - dst_a;
        case D3D11_BLEND_DEST_COLOR:     return dst_c;
        case D3D11_BLEND_INV_DEST_COLOR: return 1.0f - dst_c;
        default:                         return 0.0f;
    }
}

WASM_EXPORT float d3d11_blend_channel(
    uint32_t blend_op,
    float src_val,
    float dst_val,
    uint32_t src_factor,
    uint32_t dst_factor,
    float src_a,
    float dst_a
) {
    float s = src_val * resolve_blend_factor(src_factor, src_val, dst_val, src_a, dst_a);
    float d = dst_val * resolve_blend_factor(dst_factor, src_val, dst_val, src_a, dst_a);
    float out = 0.0f;
    switch (blend_op) {
        case D3D11_BLEND_OP_ADD:          out = s + d; break;
        case D3D11_BLEND_OP_SUBTRACT:     out = s - d; break;
        case D3D11_BLEND_OP_REV_SUBTRACT: out = d - s; break;
        case D3D11_BLEND_OP_MIN:          out = src_val < dst_val ? src_val : dst_val; break;
        case D3D11_BLEND_OP_MAX:          out = src_val > dst_val ? src_val : dst_val; break;
        default:                          out = src_val; break;
    }
    return clamp01(out);
}

WASM_EXPORT uint32_t d3d11_primitive_count(uint32_t topology, uint32_t vertex_count) {
    switch (topology) {
        case D3D11_PRIMITIVE_TOPOLOGY_POINTLIST:
            return vertex_count;
        case D3D11_PRIMITIVE_TOPOLOGY_LINELIST:
            return vertex_count / 2u;
        case D3D11_PRIMITIVE_TOPOLOGY_LINESTRIP:
            return vertex_count >= 2u ? vertex_count - 1u : 0u;
        case D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST:
            return vertex_count / 3u;
        case D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP:
            return vertex_count >= 3u ? vertex_count - 2u : 0u;
        case D3D11_PRIMITIVE_TOPOLOGY_LINELIST_ADJ:
            return vertex_count / 4u;
        case D3D11_PRIMITIVE_TOPOLOGY_LINESTRIP_ADJ:
            return vertex_count >= 4u ? vertex_count - 3u : 0u;
        case D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST_ADJ:
            return vertex_count / 6u;
        case D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP_ADJ:
            return vertex_count >= 6u ? (vertex_count - 4u) / 2u : 0u;
        default:
            return 0u;
    }
}

WASM_EXPORT int32_t d3d11_edge_func_i32(
    int32_t ax, int32_t ay,
    int32_t bx, int32_t by,
    int32_t px, int32_t py
) {
    return (px - ax) * (by - ay) - (py - ay) * (bx - ax);
}
