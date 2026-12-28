/*
 * Modern Windows d3d10.dll / d3d10core.dll (Direct3D 10 / 10.1) core pure
 * routines and pipeline state machine ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/directx_legacy/d3d8_d3d10_glu.rs:
 *       D3D10_BIND_* flags, D3D10Device resource/view/state pools,
 *       D3D10BlendDesc, D3D10RasterizerDesc, D3D10DepthStencilDesc,
 *       IA/VS/PS/RS/OM bindings, viewport/scissor and draw/draw_indexed.
 *   - rust/crates/vibe-win/src/multimedia/d3d11.rs:
 *       constant buffer 16-byte alignment, mip chain sizing, map/unmap state
 *       machine, stage bindings and command ring counters.
 *   - rust/crates/vibe-win/src/directx_gpu_dlls/d3d11_warp_dxbc.rs:
 *       DXGI_FORMAT element sizing, feature level and driver type validation.
 *
 * Specification constants match Direct3D 10 / 10.1 / DXGI SDK headers:
 *   - d3d10.h (D3D10_USAGE, D3D10_BIND_FLAG, D3D10_CPU_ACCESS_FLAG,
 *              D3D10_MAP, D3D10_DRIVER_TYPE, D3D10_CLEAR_FLAG,
 *              D3D10_PRIMITIVE_TOPOLOGY, D3D10_COMPARISON_FUNC,
 *              D3D10_FILL_MODE, D3D10_CULL_MODE, D3D10_BLEND,
 *              D3D10_BLEND_OP, D3D10_STENCIL_OP, D3D10_FILTER,
 *              D3D10_TEXTURE_ADDRESS_MODE, D3D10_FORMAT_SUPPORT,
 *              D3D10CalcSubresource)
 *   - d3d10_1.h (D3D10_FEATURE_LEVEL1)
 *   - d3d10misc.h (D3D10_CREATE_DEVICE_FLAG)
 *   - dxgiformat.h (DXGI_FORMAT numeric values 0..132)
 *   - winerror.h (S_OK, E_INVALIDARG, E_OUTOFMEMORY, E_FAIL,
 *                 DXGI_ERROR_INVALID_CALL, DXGI_ERROR_UNSUPPORTED)
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- HRESULT status codes (winerror.h / dxgi.h) ---- */

#define S_OK                    0x00000000u
#define S_FALSE                 0x00000001u
#define E_FAIL                  0x80004005u
#define E_OUTOFMEMORY           0x8007000Eu
#define E_INVALIDARG            0x80070057u
#define DXGI_ERROR_INVALID_CALL 0x887A0001u
#define DXGI_ERROR_UNSUPPORTED  0x887A0004u

/* ---- D3D10 pipeline limits ---- */

#define D3D10_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT         16u
#define D3D10_1_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT       32u
#define D3D10_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT 14u
#define D3D10_COMMONSHADER_SAMPLER_SLOT_COUNT             16u
#define D3D10_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT      128u
#define D3D10_SIMULTANEOUS_RENDER_TARGET_COUNT            8u
#define D3D10_VIEWPORT_AND_SCISSORRECT_MAX_INDEX          15u
#define D3D10_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT       16u
#define D3D10_REQ_TEXTURE2D_U_OR_V_DIMENSION              8192u
#define D3D10_REQ_TEXTURE2D_ARRAY_AXIS_DIMENSION          512u
#define D3D10_REQ_MIP_LEVELS                              14u
#define D3D10_REQ_MULTI_ELEMENT_STRUCTURE_SIZE_IN_BYTES   2048u

#define MAX_BUFFERS   64u
#define MAX_TEXTURES  64u
#define MAX_VIEWS     64u
#define MAX_STATES    32u
#define MAX_LAYOUTS   32u
#define MAX_SHADERS   32u
#define MAX_COMMANDS  128u

/* Compact tracked SRV slot array per stage (API limit is 128). */
#define TRACKED_SRV_SLOTS 32u

/* ---- D3D10_DRIVER_TYPE ---- */

#define D3D10_DRIVER_TYPE_HARDWARE  0u
#define D3D10_DRIVER_TYPE_REFERENCE 1u
#define D3D10_DRIVER_TYPE_NULL      2u
#define D3D10_DRIVER_TYPE_SOFTWARE  3u
#define D3D10_DRIVER_TYPE_WARP      5u

/* ---- D3D10_FEATURE_LEVEL1 (d3d10_1.h) ---- */

#define D3D10_FEATURE_LEVEL_10_0 0xA000u
#define D3D10_FEATURE_LEVEL_10_1 0xA100u
#define D3D10_FEATURE_LEVEL_9_1  0x9100u
#define D3D10_FEATURE_LEVEL_9_2  0x9200u
#define D3D10_FEATURE_LEVEL_9_3  0x9300u

/* ---- D3D10_CREATE_DEVICE_FLAG ---- */

#define D3D10_CREATE_DEVICE_SINGLETHREADED                               0x0001u
#define D3D10_CREATE_DEVICE_DEBUG                                        0x0002u
#define D3D10_CREATE_DEVICE_SWITCH_TO_REF                                0x0004u
#define D3D10_CREATE_DEVICE_PREVENT_INTERNAL_THREADING_OPTIMIZATIONS     0x0008u
#define D3D10_CREATE_DEVICE_ALLOW_NULL_FROM_MAP                          0x0010u
#define D3D10_CREATE_DEVICE_BGRA_SUPPORT                                 0x0020u
#define D3D10_CREATE_DEVICE_VALID_MASK                                   0x003Fu

/* ---- DXGI_FORMAT (dxgiformat.h) ---- */

#define DXGI_FORMAT_UNKNOWN                0u
#define DXGI_FORMAT_R32G32B32A32_TYPELESS  1u
#define DXGI_FORMAT_R32G32B32A32_FLOAT     2u
#define DXGI_FORMAT_R32G32B32A32_UINT      3u
#define DXGI_FORMAT_R32G32B32A32_SINT      4u
#define DXGI_FORMAT_R32G32B32_TYPELESS     5u
#define DXGI_FORMAT_R32G32B32_FLOAT        6u
#define DXGI_FORMAT_R32G32B32_UINT         7u
#define DXGI_FORMAT_R32G32B32_SINT         8u
#define DXGI_FORMAT_R16G16B16A16_TYPELESS  9u
#define DXGI_FORMAT_R16G16B16A16_FLOAT     10u
#define DXGI_FORMAT_R16G16B16A16_UNORM     11u
#define DXGI_FORMAT_R16G16B16A16_UINT      12u
#define DXGI_FORMAT_R16G16B16A16_SNORM     13u
#define DXGI_FORMAT_R16G16B16A16_SINT      14u
#define DXGI_FORMAT_R32G32_TYPELESS        15u
#define DXGI_FORMAT_R32G32_FLOAT           16u
#define DXGI_FORMAT_R32G32_UINT            17u
#define DXGI_FORMAT_R32G32_SINT            18u
#define DXGI_FORMAT_R32G8X24_TYPELESS      19u
#define DXGI_FORMAT_D32_FLOAT_S8X24_UINT   20u
#define DXGI_FORMAT_R10G10B10A2_TYPELESS   23u
#define DXGI_FORMAT_R10G10B10A2_UNORM      24u
#define DXGI_FORMAT_R10G10B10A2_UINT       25u
#define DXGI_FORMAT_R11G11B10_FLOAT        26u
#define DXGI_FORMAT_R8G8B8A8_TYPELESS      27u
#define DXGI_FORMAT_R8G8B8A8_UNORM         28u
#define DXGI_FORMAT_R8G8B8A8_UNORM_SRGB    29u
#define DXGI_FORMAT_R8G8B8A8_UINT          30u
#define DXGI_FORMAT_R8G8B8A8_SNORM         31u
#define DXGI_FORMAT_R8G8B8A8_SINT          32u
#define DXGI_FORMAT_R16G16_TYPELESS        33u
#define DXGI_FORMAT_R16G16_FLOAT           34u
#define DXGI_FORMAT_R16G16_UNORM           35u
#define DXGI_FORMAT_R16G16_UINT            36u
#define DXGI_FORMAT_R16G16_SNORM           37u
#define DXGI_FORMAT_R16G16_SINT            38u
#define DXGI_FORMAT_R32_TYPELESS           39u
#define DXGI_FORMAT_D32_FLOAT              40u
#define DXGI_FORMAT_R32_FLOAT              41u
#define DXGI_FORMAT_R32_UINT               42u
#define DXGI_FORMAT_R32_SINT               43u
#define DXGI_FORMAT_R24G8_TYPELESS         44u
#define DXGI_FORMAT_D24_UNORM_S8_UINT      45u
#define DXGI_FORMAT_R8G8_TYPELESS          48u
#define DXGI_FORMAT_R8G8_UNORM             49u
#define DXGI_FORMAT_R8G8_UINT              50u
#define DXGI_FORMAT_R8G8_SNORM             51u
#define DXGI_FORMAT_R8G8_SINT              52u
#define DXGI_FORMAT_R16_TYPELESS           53u
#define DXGI_FORMAT_R16_FLOAT              54u
#define DXGI_FORMAT_D16_UNORM              55u
#define DXGI_FORMAT_R16_UNORM              56u
#define DXGI_FORMAT_R16_UINT               57u
#define DXGI_FORMAT_R16_SNORM              58u
#define DXGI_FORMAT_R16_SINT               59u
#define DXGI_FORMAT_R8_TYPELESS            60u
#define DXGI_FORMAT_R8_UNORM               61u
#define DXGI_FORMAT_R8_UINT                62u
#define DXGI_FORMAT_R8_SNORM               63u
#define DXGI_FORMAT_R8_SINT                64u
#define DXGI_FORMAT_A8_UNORM               65u
#define DXGI_FORMAT_BC1_TYPELESS           70u
#define DXGI_FORMAT_BC1_UNORM              71u
#define DXGI_FORMAT_BC1_UNORM_SRGB         72u
#define DXGI_FORMAT_BC2_TYPELESS           73u
#define DXGI_FORMAT_BC2_UNORM              74u
#define DXGI_FORMAT_BC2_UNORM_SRGB         75u
#define DXGI_FORMAT_BC3_TYPELESS           76u
#define DXGI_FORMAT_BC3_UNORM              77u
#define DXGI_FORMAT_BC3_UNORM_SRGB         78u
#define DXGI_FORMAT_BC4_TYPELESS           79u
#define DXGI_FORMAT_BC4_UNORM              80u
#define DXGI_FORMAT_BC4_SNORM              81u
#define DXGI_FORMAT_BC5_TYPELESS           82u
#define DXGI_FORMAT_BC5_UNORM              83u
#define DXGI_FORMAT_BC5_SNORM              84u
#define DXGI_FORMAT_B5G6R5_UNORM           85u
#define DXGI_FORMAT_B5G5R5A1_UNORM         86u
#define DXGI_FORMAT_B8G8R8A8_UNORM         87u
#define DXGI_FORMAT_B8G8R8X8_UNORM         88u
#define DXGI_FORMAT_B8G8R8A8_TYPELESS      90u
#define DXGI_FORMAT_B8G8R8A8_UNORM_SRGB    91u
#define DXGI_FORMAT_B8G8R8X8_TYPELESS      92u
#define DXGI_FORMAT_B8G8R8X8_UNORM_SRGB    93u

/* ---- D3D10_FORMAT_SUPPORT ---- */

#define D3D10_FORMAT_SUPPORT_BUFFER                  0x00000001u
#define D3D10_FORMAT_SUPPORT_IA_VERTEX_BUFFER        0x00000002u
#define D3D10_FORMAT_SUPPORT_IA_INDEX_BUFFER         0x00000004u
#define D3D10_FORMAT_SUPPORT_SO_BUFFER               0x00000008u
#define D3D10_FORMAT_SUPPORT_TEXTURE1D               0x00000010u
#define D3D10_FORMAT_SUPPORT_TEXTURE2D               0x00000020u
#define D3D10_FORMAT_SUPPORT_TEXTURE3D               0x00000040u
#define D3D10_FORMAT_SUPPORT_TEXTURECUBE             0x00000080u
#define D3D10_FORMAT_SUPPORT_SHADER_LOAD             0x00000100u
#define D3D10_FORMAT_SUPPORT_SHADER_SAMPLE           0x00000200u
#define D3D10_FORMAT_SUPPORT_SHADER_SAMPLE_COMPARE   0x00000400u
#define D3D10_FORMAT_SUPPORT_MIP                     0x00001000u
#define D3D10_FORMAT_SUPPORT_RENDER_TARGET           0x00004000u
#define D3D10_FORMAT_SUPPORT_BLENDABLE               0x00008000u
#define D3D10_FORMAT_SUPPORT_DEPTH_STENCIL           0x00010000u
#define D3D10_FORMAT_SUPPORT_CPU_LOCKABLE            0x00020000u
#define D3D10_FORMAT_SUPPORT_MULTISAMPLE_RESOLVE     0x00040000u
#define D3D10_FORMAT_SUPPORT_DISPLAY                 0x00080000u
#define D3D10_FORMAT_SUPPORT_MULTISAMPLE_RENDERTARGET 0x00200000u
#define D3D10_FORMAT_SUPPORT_MULTISAMPLE_LOAD        0x00400000u

/* ---- D3D10_USAGE ---- */

#define D3D10_USAGE_DEFAULT   0u
#define D3D10_USAGE_IMMUTABLE 1u
#define D3D10_USAGE_DYNAMIC   2u
#define D3D10_USAGE_STAGING   3u

/* ---- D3D10_BIND_FLAG ---- */

#define D3D10_BIND_VERTEX_BUFFER   0x0001u
#define D3D10_BIND_INDEX_BUFFER    0x0002u
#define D3D10_BIND_CONSTANT_BUFFER 0x0004u
#define D3D10_BIND_SHADER_RESOURCE 0x0008u
#define D3D10_BIND_STREAM_OUTPUT   0x0010u
#define D3D10_BIND_RENDER_TARGET   0x0020u
#define D3D10_BIND_DEPTH_STENCIL   0x0040u

/* ---- D3D10_CPU_ACCESS_FLAG ---- */

#define D3D10_CPU_ACCESS_WRITE 0x00010000u
#define D3D10_CPU_ACCESS_READ  0x00020000u

/* ---- D3D10_RESOURCE_MISC_FLAG ---- */

#define D3D10_RESOURCE_MISC_GENERATE_MIPS     0x0001u
#define D3D10_RESOURCE_MISC_SHARED            0x0002u
#define D3D10_RESOURCE_MISC_TEXTURECUBE       0x0004u
#define D3D10_RESOURCE_MISC_SHARED_KEYEDMUTEX 0x0010u
#define D3D10_RESOURCE_MISC_GDI_COMPATIBLE    0x0020u

/* ---- D3D10_MAP ---- */

#define D3D10_MAP_READ               1u
#define D3D10_MAP_WRITE              2u
#define D3D10_MAP_READ_WRITE         3u
#define D3D10_MAP_WRITE_DISCARD      4u
#define D3D10_MAP_WRITE_NO_OVERWRITE 5u

/* ---- D3D10_CLEAR_FLAG ---- */

#define D3D10_CLEAR_DEPTH   0x01u
#define D3D10_CLEAR_STENCIL 0x02u

/* ---- D3D10_PRIMITIVE_TOPOLOGY ---- */

#define D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED         0u
#define D3D10_PRIMITIVE_TOPOLOGY_POINTLIST         1u
#define D3D10_PRIMITIVE_TOPOLOGY_LINELIST          2u
#define D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP         3u
#define D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST      4u
#define D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP     5u
#define D3D10_PRIMITIVE_TOPOLOGY_LINELIST_ADJ      10u
#define D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP_ADJ     11u
#define D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST_ADJ  12u
#define D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP_ADJ 13u

/* ---- D3D10_COMPARISON_FUNC ---- */

#define D3D10_COMPARISON_NEVER         1u
#define D3D10_COMPARISON_LESS          2u
#define D3D10_COMPARISON_EQUAL         3u
#define D3D10_COMPARISON_LESS_EQUAL    4u
#define D3D10_COMPARISON_GREATER       5u
#define D3D10_COMPARISON_NOT_EQUAL     6u
#define D3D10_COMPARISON_GREATER_EQUAL 7u
#define D3D10_COMPARISON_ALWAYS        8u

/* ---- D3D10_FILL_MODE / D3D10_CULL_MODE ---- */

#define D3D10_FILL_WIREFRAME 2u
#define D3D10_FILL_SOLID     3u

#define D3D10_CULL_NONE  1u
#define D3D10_CULL_FRONT 2u
#define D3D10_CULL_BACK  3u

/* ---- D3D10_BLEND / D3D10_BLEND_OP ---- */

#define D3D10_BLEND_ZERO             1u
#define D3D10_BLEND_ONE              2u
#define D3D10_BLEND_SRC_COLOR        3u
#define D3D10_BLEND_INV_SRC_COLOR    4u
#define D3D10_BLEND_SRC_ALPHA        5u
#define D3D10_BLEND_INV_SRC_ALPHA    6u
#define D3D10_BLEND_DEST_ALPHA       7u
#define D3D10_BLEND_INV_DEST_ALPHA   8u
#define D3D10_BLEND_DEST_COLOR       9u
#define D3D10_BLEND_INV_DEST_COLOR   10u
#define D3D10_BLEND_SRC_ALPHA_SAT    11u
#define D3D10_BLEND_BLEND_FACTOR     14u
#define D3D10_BLEND_INV_BLEND_FACTOR 15u
#define D3D10_BLEND_SRC1_COLOR       16u
#define D3D10_BLEND_INV_SRC1_COLOR   17u
#define D3D10_BLEND_SRC1_ALPHA       18u
#define D3D10_BLEND_INV_SRC1_ALPHA   19u

#define D3D10_BLEND_OP_ADD          1u
#define D3D10_BLEND_OP_SUBTRACT     2u
#define D3D10_BLEND_OP_REV_SUBTRACT 3u
#define D3D10_BLEND_OP_MIN          4u
#define D3D10_BLEND_OP_MAX          5u

/* ---- D3D10_STENCIL_OP ---- */

#define D3D10_STENCIL_OP_KEEP     1u
#define D3D10_STENCIL_OP_ZERO     2u
#define D3D10_STENCIL_OP_REPLACE  3u
#define D3D10_STENCIL_OP_INCR_SAT 4u
#define D3D10_STENCIL_OP_DECR_SAT 5u
#define D3D10_STENCIL_OP_INVERT   6u
#define D3D10_STENCIL_OP_INCR     7u
#define D3D10_STENCIL_OP_DECR     8u

/* ---- D3D10_FILTER / D3D10_TEXTURE_ADDRESS_MODE ---- */

#define D3D10_FILTER_MIN_MAG_MIP_POINT                          0x00u
#define D3D10_FILTER_MIN_MAG_POINT_MIP_LINEAR                   0x01u
#define D3D10_FILTER_MIN_POINT_MAG_LINEAR_MIP_POINT             0x04u
#define D3D10_FILTER_MIN_POINT_MAG_MIP_LINEAR                   0x05u
#define D3D10_FILTER_MIN_LINEAR_MAG_MIP_POINT                   0x10u
#define D3D10_FILTER_MIN_LINEAR_MAG_POINT_MIP_LINEAR            0x11u
#define D3D10_FILTER_MIN_MAG_LINEAR_MIP_POINT                   0x14u
#define D3D10_FILTER_MIN_MAG_MIP_LINEAR                         0x15u
#define D3D10_FILTER_ANISOTROPIC                                0x55u
#define D3D10_FILTER_COMPARISON_MIN_MAG_MIP_POINT               0x80u
#define D3D10_FILTER_COMPARISON_MIN_MAG_MIP_LINEAR              0x95u
#define D3D10_FILTER_COMPARISON_ANISOTROPIC                     0xD5u

#define D3D10_TEXTURE_ADDRESS_WRAP        1u
#define D3D10_TEXTURE_ADDRESS_MIRROR      2u
#define D3D10_TEXTURE_ADDRESS_CLAMP       3u
#define D3D10_TEXTURE_ADDRESS_BORDER      4u
#define D3D10_TEXTURE_ADDRESS_MIRROR_ONCE 5u

/* ---- View / State / Shader / Command kinds ---- */

#define TARGET_KIND_BUFFER  1u
#define TARGET_KIND_TEXTURE 2u

#define VIEW_KIND_RTV 1u
#define VIEW_KIND_DSV 2u
#define VIEW_KIND_SRV 3u

#define STATE_KIND_BLEND         1u
#define STATE_KIND_RASTERIZER    2u
#define STATE_KIND_DEPTH_STENCIL 3u
#define STATE_KIND_SAMPLER       4u

#define SHADER_KIND_VS 1u
#define SHADER_KIND_GS 2u
#define SHADER_KIND_PS 3u

#define CMD_CLEAR_RTV              1u
#define CMD_CLEAR_DSV              2u
#define CMD_DRAW                   3u
#define CMD_DRAW_INDEXED           4u
#define CMD_DRAW_INSTANCED         5u
#define CMD_DRAW_INDEXED_INSTANCED 6u

/* ---- Internal state structs ---- */

typedef struct {
    uint8_t  in_use;
    uint8_t  mapped;
    uint8_t  usage;
    uint8_t  reserved;
    uint32_t byte_width;
    uint32_t bind_flags;
    uint32_t cpu_access_flags;
    uint32_t misc_flags;
    uint32_t map_type;
    uint32_t ref_count;
} D3D10BufferSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  mapped;
    uint8_t  usage;
    uint8_t  reserved;
    uint32_t width;
    uint32_t height;
    uint32_t mip_levels;
    uint32_t array_size;
    uint32_t format;
    uint32_t sample_count;
    uint32_t sample_quality;
    uint32_t bind_flags;
    uint32_t cpu_access_flags;
    uint32_t misc_flags;
    uint32_t total_bytes;
    uint32_t map_subresource;
    uint32_t map_type;
    uint32_t ref_count;
} D3D10Texture2DSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  view_kind;
    uint8_t  target_kind;
    uint8_t  reserved;
    uint32_t target_handle;
    uint32_t format;
    uint32_t most_detailed_mip;
    uint32_t mip_levels;
    uint32_t ref_count;
} D3D10ViewSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  state_kind;
    uint8_t  flag_a;
    uint8_t  flag_b;
    uint32_t p0;
    uint32_t p1;
    uint32_t p2;
    uint32_t p3;
    uint32_t p4;
    uint32_t p5;
    uint32_t p6;
    uint32_t ref_count;
} D3D10StateSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  reserved[3];
    uint32_t element_count;
    uint32_t vertex_stride;
    uint32_t input_slot_mask;
    uint32_t ref_count;
} D3D10InputLayoutSlot;

typedef struct {
    uint8_t  in_use;
    uint8_t  shader_kind;
    uint8_t  reserved[2];
    uint32_t bytecode_len;
    uint32_t has_dxbc_magic;
    uint32_t ref_count;
} D3D10ShaderSlot;

typedef struct {
    uint32_t buffer_handle;
    uint32_t stride;
    uint32_t offset;
} D3D10VbBinding;

typedef struct {
    float x;
    float y;
    float width;
    float height;
    float min_depth;
    float max_depth;
} D3D10Viewport;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} D3D10ScissorRect;

typedef struct {
    uint32_t kind;
    uint32_t a;
    uint32_t b;
    uint32_t c;
} D3D10CommandEntry;

typedef struct {
    uint8_t  initialized;
    uint8_t  is_d3d10_1;
    uint8_t  reserved[2];
    uint32_t driver_type;
    uint32_t creation_flags;
    uint32_t feature_level;
    uint32_t device_removed_reason;

    D3D10BufferSlot      buffers[MAX_BUFFERS];
    D3D10Texture2DSlot   textures[MAX_TEXTURES];
    D3D10ViewSlot        views[MAX_VIEWS];
    D3D10StateSlot       states[MAX_STATES];
    D3D10InputLayoutSlot layouts[MAX_LAYOUTS];
    D3D10ShaderSlot      shaders[MAX_SHADERS];

    /* IA state */
    uint32_t       ia_topology;
    uint32_t       ia_input_layout;
    D3D10VbBinding ia_vbs[D3D10_1_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT];
    uint32_t       ia_ib_handle;
    uint32_t       ia_ib_format;
    uint32_t       ia_ib_offset;

    /* Shader stage state */
    uint32_t vs_shader;
    uint32_t gs_shader;
    uint32_t ps_shader;
    uint32_t vs_cbuffers[D3D10_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];
    uint32_t gs_cbuffers[D3D10_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];
    uint32_t ps_cbuffers[D3D10_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT];
    uint32_t vs_srvs[TRACKED_SRV_SLOTS];
    uint32_t gs_srvs[TRACKED_SRV_SLOTS];
    uint32_t ps_srvs[TRACKED_SRV_SLOTS];
    uint32_t vs_samplers[D3D10_COMMONSHADER_SAMPLER_SLOT_COUNT];
    uint32_t gs_samplers[D3D10_COMMONSHADER_SAMPLER_SLOT_COUNT];
    uint32_t ps_samplers[D3D10_COMMONSHADER_SAMPLER_SLOT_COUNT];

    /* RS state */
    uint32_t         rs_state;
    uint32_t         rs_viewport_count;
    D3D10Viewport    rs_viewports[D3D10_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT];
    uint32_t         rs_scissor_count;
    D3D10ScissorRect rs_scissors[D3D10_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT];

    /* OM state */
    uint32_t om_rtvs[D3D10_SIMULTANEOUS_RENDER_TARGET_COUNT];
    uint32_t om_dsv;
    uint32_t om_blend_state;
    float    om_blend_factor[4];
    uint32_t om_sample_mask;
    uint32_t om_ds_state;
    uint32_t om_stencil_ref;

    /* Command ring & counters */
    D3D10CommandEntry commands[MAX_COMMANDS];
    uint32_t cmd_count;
    uint32_t draw_calls;
    uint32_t clear_calls;
    uint32_t flush_count;
    uint32_t last_handle;
} D3D10State;

static D3D10State g_d3d10;

/* ---- Internal helpers ---- */

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *b = (uint8_t *)ptr;
    for (uint32_t i = 0; i < len; ++i) {
        b[i] = 0u;
    }
}

static float clamp01(float v) {
    if (v < 0.0f) return 0.0f;
    if (v > 1.0f) return 1.0f;
    return v;
}

static void record_cmd(uint32_t kind, uint32_t a, uint32_t b, uint32_t c) {
    if (g_d3d10.cmd_count < MAX_COMMANDS) {
        D3D10CommandEntry *e = &g_d3d10.commands[g_d3d10.cmd_count];
        e->kind = kind;
        e->a = a;
        e->b = b;
        e->c = c;
    }
    g_d3d10.cmd_count++;
}

static uint32_t max_vb_slots(void) {
    return g_d3d10.is_d3d10_1
        ? D3D10_1_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT
        : D3D10_IA_VERTEX_INPUT_RESOURCE_SLOT_COUNT;
}

static int valid_usage(uint32_t usage) {
    return usage <= D3D10_USAGE_STAGING;
}

static int validate_usage_cpu_access(uint32_t usage, uint32_t bind_flags, uint32_t cpu_access) {
    if (!valid_usage(usage)) return 0;
    if ((cpu_access & ~(D3D10_CPU_ACCESS_READ | D3D10_CPU_ACCESS_WRITE)) != 0u) return 0;
    if (usage == D3D10_USAGE_DEFAULT) {
        if (cpu_access != 0u) return 0;
    } else if (usage == D3D10_USAGE_IMMUTABLE) {
        if (cpu_access != 0u) return 0;
        if ((bind_flags & (D3D10_BIND_RENDER_TARGET | D3D10_BIND_DEPTH_STENCIL | D3D10_BIND_STREAM_OUTPUT)) != 0u) {
            return 0;
        }
    } else if (usage == D3D10_USAGE_DYNAMIC) {
        if (cpu_access != D3D10_CPU_ACCESS_WRITE) return 0;
        if ((bind_flags & (D3D10_BIND_RENDER_TARGET | D3D10_BIND_DEPTH_STENCIL | D3D10_BIND_STREAM_OUTPUT)) != 0u) {
            return 0;
        }
    } else if (usage == D3D10_USAGE_STAGING) {
        if (bind_flags != 0u) return 0;
        if (cpu_access == 0u) return 0;
    }
    return 1;
}

static int validate_map_type(uint32_t usage, uint32_t cpu_access, uint32_t map_type) {
    if (usage == D3D10_USAGE_DEFAULT || usage == D3D10_USAGE_IMMUTABLE) return 0;
    switch (map_type) {
        case D3D10_MAP_READ:
            return (cpu_access & D3D10_CPU_ACCESS_READ) != 0u;
        case D3D10_MAP_WRITE:
            return (usage == D3D10_USAGE_STAGING) && ((cpu_access & D3D10_CPU_ACCESS_WRITE) != 0u);
        case D3D10_MAP_READ_WRITE:
            return (usage == D3D10_USAGE_STAGING)
                && ((cpu_access & D3D10_CPU_ACCESS_READ) != 0u)
                && ((cpu_access & D3D10_CPU_ACCESS_WRITE) != 0u);
        case D3D10_MAP_WRITE_DISCARD:
        case D3D10_MAP_WRITE_NO_OVERWRITE:
            return (usage == D3D10_USAGE_DYNAMIC) && ((cpu_access & D3D10_CPU_ACCESS_WRITE) != 0u);
        default:
            return 0;
    }
}

static int is_valid_topology(uint32_t topology) {
    switch (topology) {
        case D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED:
        case D3D10_PRIMITIVE_TOPOLOGY_POINTLIST:
        case D3D10_PRIMITIVE_TOPOLOGY_LINELIST:
        case D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP:
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST:
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP:
        case D3D10_PRIMITIVE_TOPOLOGY_LINELIST_ADJ:
        case D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP_ADJ:
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST_ADJ:
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP_ADJ:
            return 1;
        default:
            return 0;
    }
}

static int is_valid_blend(uint32_t b) {
    return (b >= D3D10_BLEND_ZERO && b <= D3D10_BLEND_SRC_ALPHA_SAT)
        || (b >= D3D10_BLEND_BLEND_FACTOR && b <= D3D10_BLEND_INV_SRC1_ALPHA);
}

static int is_valid_blend_op(uint32_t op) {
    return op >= D3D10_BLEND_OP_ADD && op <= D3D10_BLEND_OP_MAX;
}

static int is_valid_comparison(uint32_t func) {
    return func >= D3D10_COMPARISON_NEVER && func <= D3D10_COMPARISON_ALWAYS;
}

static int is_valid_stencil_op(uint32_t op) {
    return op >= D3D10_STENCIL_OP_KEEP && op <= D3D10_STENCIL_OP_DECR;
}

static int is_valid_address_mode(uint32_t mode) {
    return mode >= D3D10_TEXTURE_ADDRESS_WRAP && mode <= D3D10_TEXTURE_ADDRESS_MIRROR_ONCE;
}

static int is_power_of_two(uint32_t x) {
    return x != 0u && (x & (x - 1u)) == 0u;
}

/* ---- DXGI_FORMAT geometry & support helpers ---- */

WASM_EXPORT uint32_t d3d10_dxgi_format_byte_size(uint32_t fmt) {
    switch (fmt) {
        case DXGI_FORMAT_R32G32B32A32_TYPELESS:
        case DXGI_FORMAT_R32G32B32A32_FLOAT:
        case DXGI_FORMAT_R32G32B32A32_UINT:
        case DXGI_FORMAT_R32G32B32A32_SINT:
            return 16u;
        case DXGI_FORMAT_R32G32B32_TYPELESS:
        case DXGI_FORMAT_R32G32B32_FLOAT:
        case DXGI_FORMAT_R32G32B32_UINT:
        case DXGI_FORMAT_R32G32B32_SINT:
            return 12u;
        case DXGI_FORMAT_R16G16B16A16_TYPELESS:
        case DXGI_FORMAT_R16G16B16A16_FLOAT:
        case DXGI_FORMAT_R16G16B16A16_UNORM:
        case DXGI_FORMAT_R16G16B16A16_UINT:
        case DXGI_FORMAT_R16G16B16A16_SNORM:
        case DXGI_FORMAT_R16G16B16A16_SINT:
        case DXGI_FORMAT_R32G32_TYPELESS:
        case DXGI_FORMAT_R32G32_FLOAT:
        case DXGI_FORMAT_R32G32_UINT:
        case DXGI_FORMAT_R32G32_SINT:
        case DXGI_FORMAT_R32G8X24_TYPELESS:
        case DXGI_FORMAT_D32_FLOAT_S8X24_UINT:
            return 8u;
        case DXGI_FORMAT_R10G10B10A2_TYPELESS:
        case DXGI_FORMAT_R10G10B10A2_UNORM:
        case DXGI_FORMAT_R10G10B10A2_UINT:
        case DXGI_FORMAT_R11G11B10_FLOAT:
        case DXGI_FORMAT_R8G8B8A8_TYPELESS:
        case DXGI_FORMAT_R8G8B8A8_UNORM:
        case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB:
        case DXGI_FORMAT_R8G8B8A8_UINT:
        case DXGI_FORMAT_R8G8B8A8_SNORM:
        case DXGI_FORMAT_R8G8B8A8_SINT:
        case DXGI_FORMAT_R16G16_TYPELESS:
        case DXGI_FORMAT_R16G16_FLOAT:
        case DXGI_FORMAT_R16G16_UNORM:
        case DXGI_FORMAT_R16G16_UINT:
        case DXGI_FORMAT_R16G16_SNORM:
        case DXGI_FORMAT_R16G16_SINT:
        case DXGI_FORMAT_R32_TYPELESS:
        case DXGI_FORMAT_D32_FLOAT:
        case DXGI_FORMAT_R32_FLOAT:
        case DXGI_FORMAT_R32_UINT:
        case DXGI_FORMAT_R32_SINT:
        case DXGI_FORMAT_R24G8_TYPELESS:
        case DXGI_FORMAT_D24_UNORM_S8_UINT:
        case DXGI_FORMAT_B8G8R8A8_UNORM:
        case DXGI_FORMAT_B8G8R8X8_UNORM:
        case DXGI_FORMAT_B8G8R8A8_TYPELESS:
        case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
        case DXGI_FORMAT_B8G8R8X8_TYPELESS:
        case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB:
            return 4u;
        case DXGI_FORMAT_R8G8_TYPELESS:
        case DXGI_FORMAT_R8G8_UNORM:
        case DXGI_FORMAT_R8G8_UINT:
        case DXGI_FORMAT_R8G8_SNORM:
        case DXGI_FORMAT_R8G8_SINT:
        case DXGI_FORMAT_R16_TYPELESS:
        case DXGI_FORMAT_R16_FLOAT:
        case DXGI_FORMAT_D16_UNORM:
        case DXGI_FORMAT_R16_UNORM:
        case DXGI_FORMAT_R16_UINT:
        case DXGI_FORMAT_R16_SNORM:
        case DXGI_FORMAT_R16_SINT:
        case DXGI_FORMAT_B5G6R5_UNORM:
        case DXGI_FORMAT_B5G5R5A1_UNORM:
            return 2u;
        case DXGI_FORMAT_R8_TYPELESS:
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

WASM_EXPORT uint32_t d3d10_dxgi_format_block_size(uint32_t fmt) {
    switch (fmt) {
        case DXGI_FORMAT_BC1_TYPELESS:
        case DXGI_FORMAT_BC1_UNORM:
        case DXGI_FORMAT_BC1_UNORM_SRGB:
        case DXGI_FORMAT_BC4_TYPELESS:
        case DXGI_FORMAT_BC4_UNORM:
        case DXGI_FORMAT_BC4_SNORM:
            return 8u;
        case DXGI_FORMAT_BC2_TYPELESS:
        case DXGI_FORMAT_BC2_UNORM:
        case DXGI_FORMAT_BC2_UNORM_SRGB:
        case DXGI_FORMAT_BC3_TYPELESS:
        case DXGI_FORMAT_BC3_UNORM:
        case DXGI_FORMAT_BC3_UNORM_SRGB:
        case DXGI_FORMAT_BC5_TYPELESS:
        case DXGI_FORMAT_BC5_UNORM:
        case DXGI_FORMAT_BC5_SNORM:
            return 16u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d10_dxgi_format_is_block_compressed(uint32_t fmt) {
    return d3d10_dxgi_format_block_size(fmt) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d10_dxgi_format_is_depth_stencil(uint32_t fmt) {
    return (fmt == DXGI_FORMAT_D32_FLOAT_S8X24_UINT
        || fmt == DXGI_FORMAT_D32_FLOAT
        || fmt == DXGI_FORMAT_D24_UNORM_S8_UINT
        || fmt == DXGI_FORMAT_D16_UNORM) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d10_dxgi_format_is_srgb(uint32_t fmt) {
    return (fmt == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_BC1_UNORM_SRGB
        || fmt == DXGI_FORMAT_BC2_UNORM_SRGB
        || fmt == DXGI_FORMAT_BC3_UNORM_SRGB
        || fmt == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_B8G8R8X8_UNORM_SRGB) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d10_dxgi_format_is_typeless(uint32_t fmt) {
    switch (fmt) {
        case DXGI_FORMAT_R32G32B32A32_TYPELESS:
        case DXGI_FORMAT_R32G32B32_TYPELESS:
        case DXGI_FORMAT_R16G16B16A16_TYPELESS:
        case DXGI_FORMAT_R32G32_TYPELESS:
        case DXGI_FORMAT_R32G8X24_TYPELESS:
        case DXGI_FORMAT_R10G10B10A2_TYPELESS:
        case DXGI_FORMAT_R8G8B8A8_TYPELESS:
        case DXGI_FORMAT_R16G16_TYPELESS:
        case DXGI_FORMAT_R32_TYPELESS:
        case DXGI_FORMAT_R24G8_TYPELESS:
        case DXGI_FORMAT_R8G8_TYPELESS:
        case DXGI_FORMAT_R16_TYPELESS:
        case DXGI_FORMAT_R8_TYPELESS:
        case DXGI_FORMAT_BC1_TYPELESS:
        case DXGI_FORMAT_BC2_TYPELESS:
        case DXGI_FORMAT_BC3_TYPELESS:
        case DXGI_FORMAT_BC4_TYPELESS:
        case DXGI_FORMAT_BC5_TYPELESS:
        case DXGI_FORMAT_B8G8R8A8_TYPELESS:
        case DXGI_FORMAT_B8G8R8X8_TYPELESS:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d10_dxgi_format_row_pitch(uint32_t fmt, uint32_t width) {
    uint32_t block = d3d10_dxgi_format_block_size(fmt);
    if (block != 0u) {
        uint32_t blocks_w = width == 0u ? 0u : ((width + 3u) / 4u);
        return blocks_w * block;
    }
    return width * d3d10_dxgi_format_byte_size(fmt);
}

WASM_EXPORT uint32_t d3d10_dxgi_format_surface_size(uint32_t fmt, uint32_t width, uint32_t height) {
    uint32_t block = d3d10_dxgi_format_block_size(fmt);
    if (block != 0u) {
        uint32_t blocks_w = width == 0u ? 0u : ((width + 3u) / 4u);
        uint32_t blocks_h = height == 0u ? 0u : ((height + 3u) / 4u);
        return blocks_w * blocks_h * block;
    }
    return width * height * d3d10_dxgi_format_byte_size(fmt);
}

WASM_EXPORT uint32_t d3d10_check_format_support(uint32_t fmt) {
    if (d3d10_dxgi_format_is_block_compressed(fmt)) {
        if (d3d10_dxgi_format_is_typeless(fmt)) {
            return D3D10_FORMAT_SUPPORT_TEXTURE2D | D3D10_FORMAT_SUPPORT_TEXTURECUBE
                | D3D10_FORMAT_SUPPORT_MIP | D3D10_FORMAT_SUPPORT_CPU_LOCKABLE;
        }
        return D3D10_FORMAT_SUPPORT_TEXTURE2D | D3D10_FORMAT_SUPPORT_TEXTURECUBE
            | D3D10_FORMAT_SUPPORT_SHADER_SAMPLE | D3D10_FORMAT_SUPPORT_MIP
            | D3D10_FORMAT_SUPPORT_CPU_LOCKABLE;
    }
    if (d3d10_dxgi_format_is_depth_stencil(fmt)) {
        return D3D10_FORMAT_SUPPORT_TEXTURE2D | D3D10_FORMAT_SUPPORT_TEXTURECUBE
            | D3D10_FORMAT_SUPPORT_DEPTH_STENCIL | D3D10_FORMAT_SUPPORT_SHADER_SAMPLE_COMPARE
            | D3D10_FORMAT_SUPPORT_MULTISAMPLE_RENDERTARGET | D3D10_FORMAT_SUPPORT_CPU_LOCKABLE;
    }
    uint32_t bpp = d3d10_dxgi_format_byte_size(fmt);
    if (bpp == 0u) return 0u;
    if (d3d10_dxgi_format_is_typeless(fmt)) {
        return D3D10_FORMAT_SUPPORT_BUFFER | D3D10_FORMAT_SUPPORT_TEXTURE1D
            | D3D10_FORMAT_SUPPORT_TEXTURE2D | D3D10_FORMAT_SUPPORT_TEXTURE3D
            | D3D10_FORMAT_SUPPORT_TEXTURECUBE | D3D10_FORMAT_SUPPORT_MIP
            | D3D10_FORMAT_SUPPORT_CPU_LOCKABLE;
    }
    uint32_t flags = D3D10_FORMAT_SUPPORT_BUFFER
        | D3D10_FORMAT_SUPPORT_TEXTURE1D
        | D3D10_FORMAT_SUPPORT_TEXTURE2D
        | D3D10_FORMAT_SUPPORT_TEXTURE3D
        | D3D10_FORMAT_SUPPORT_TEXTURECUBE
        | D3D10_FORMAT_SUPPORT_SHADER_LOAD
        | D3D10_FORMAT_SUPPORT_SHADER_SAMPLE
        | D3D10_FORMAT_SUPPORT_MIP
        | D3D10_FORMAT_SUPPORT_CPU_LOCKABLE;
    if (fmt == DXGI_FORMAT_R16_UINT || fmt == DXGI_FORMAT_R32_UINT) {
        flags |= D3D10_FORMAT_SUPPORT_IA_INDEX_BUFFER;
    }
    if (fmt == DXGI_FORMAT_R32G32_FLOAT || fmt == DXGI_FORMAT_R32G32B32_FLOAT
        || fmt == DXGI_FORMAT_R32G32B32A32_FLOAT || fmt == DXGI_FORMAT_R8G8B8A8_UNORM) {
        flags |= D3D10_FORMAT_SUPPORT_IA_VERTEX_BUFFER | D3D10_FORMAT_SUPPORT_SO_BUFFER;
    }
    if (fmt == DXGI_FORMAT_R8G8B8A8_UNORM || fmt == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_B8G8R8A8_UNORM || fmt == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_B8G8R8X8_UNORM || fmt == DXGI_FORMAT_R10G10B10A2_UNORM
        || fmt == DXGI_FORMAT_R16G16B16A16_FLOAT || fmt == DXGI_FORMAT_R32G32B32A32_FLOAT
        || fmt == DXGI_FORMAT_R11G11B10_FLOAT || fmt == DXGI_FORMAT_R16G16_FLOAT
        || fmt == DXGI_FORMAT_R32_FLOAT) {
        flags |= D3D10_FORMAT_SUPPORT_RENDER_TARGET | D3D10_FORMAT_SUPPORT_BLENDABLE
            | D3D10_FORMAT_SUPPORT_MULTISAMPLE_RENDERTARGET
            | D3D10_FORMAT_SUPPORT_MULTISAMPLE_RESOLVE
            | D3D10_FORMAT_SUPPORT_MULTISAMPLE_LOAD;
    }
    if (fmt == DXGI_FORMAT_R8G8B8A8_UNORM || fmt == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_B8G8R8A8_UNORM || fmt == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB
        || fmt == DXGI_FORMAT_R10G10B10A2_UNORM || fmt == DXGI_FORMAT_R16G16B16A16_FLOAT) {
        flags |= D3D10_FORMAT_SUPPORT_DISPLAY;
    }
    return flags;
}

WASM_EXPORT uint32_t d3d10_check_multisample_quality_levels(uint32_t fmt, uint32_t sample_count) {
    if (sample_count == 0u || sample_count > 32u || !is_power_of_two(sample_count)) {
        return 0u;
    }
    uint32_t sup = d3d10_check_format_support(fmt);
    if ((sup & D3D10_FORMAT_SUPPORT_MULTISAMPLE_RENDERTARGET) == 0u) {
        return sample_count == 1u ? 1u : 0u;
    }
    if (sample_count == 1u || sample_count == 2u || sample_count == 4u || sample_count == 8u) {
        return 1u;
    }
    return 0u;
}

/* ---- Mip & subresource geometry helpers ---- */

WASM_EXPORT uint32_t d3d10_calc_mip_levels(uint32_t width, uint32_t height, uint32_t depth) {
    uint32_t m = width;
    if (height > m) m = height;
    if (depth > m) m = depth;
    if (m == 0u) return 0u;
    uint32_t levels = 1u;
    while (m > 1u) {
        m >>= 1u;
        levels++;
    }
    return levels;
}

WASM_EXPORT uint32_t d3d10_calc_subresource(
    uint32_t mip_slice,
    uint32_t array_slice,
    uint32_t mip_levels
) {
    return mip_slice + (array_slice * mip_levels);
}

WASM_EXPORT uint32_t d3d10_mip_dimension(uint32_t base_dim, uint32_t mip_slice) {
    if (base_dim == 0u) return 0u;
    if (mip_slice >= 32u) return 1u;
    uint32_t d = base_dim >> mip_slice;
    return d == 0u ? 1u : d;
}

WASM_EXPORT uint32_t d3d10_calc_texture2d_total_bytes(
    uint32_t fmt,
    uint32_t width,
    uint32_t height,
    uint32_t mip_levels,
    uint32_t array_size
) {
    if (width == 0u || height == 0u || array_size == 0u) return 0u;
    uint32_t mips = mip_levels == 0u ? d3d10_calc_mip_levels(width, height, 1u) : mip_levels;
    uint32_t single = 0u;
    for (uint32_t m = 0u; m < mips; ++m) {
        uint32_t mw = d3d10_mip_dimension(width, m);
        uint32_t mh = d3d10_mip_dimension(height, m);
        uint32_t sz = d3d10_dxgi_format_surface_size(fmt, mw, mh);
        if (sz == 0u) return 0u;
        if (single > UINT32_MAX - sz) return 0u;
        single += sz;
    }
    if (single > UINT32_MAX / array_size) return 0u;
    return single * array_size;
}

/* ---- Device creation & feature level validation ---- */

WASM_EXPORT uint32_t d3d10_is_valid_driver_type(uint32_t driver_type) {
    return (driver_type == D3D10_DRIVER_TYPE_HARDWARE
        || driver_type == D3D10_DRIVER_TYPE_REFERENCE
        || driver_type == D3D10_DRIVER_TYPE_NULL
        || driver_type == D3D10_DRIVER_TYPE_SOFTWARE
        || driver_type == D3D10_DRIVER_TYPE_WARP) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d10_is_valid_feature_level(uint32_t level) {
    return (level == D3D10_FEATURE_LEVEL_9_1
        || level == D3D10_FEATURE_LEVEL_9_2
        || level == D3D10_FEATURE_LEVEL_9_3
        || level == D3D10_FEATURE_LEVEL_10_0
        || level == D3D10_FEATURE_LEVEL_10_1) ? 1u : 0u;
}

WASM_EXPORT uint32_t D3D10CoreCreateDevice_CheckFeatureLevel(
    uint32_t driver_type,
    uint32_t requested_level
) {
    if (!d3d10_is_valid_driver_type(driver_type)) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    if (requested_level == 0u) {
        return D3D10_FEATURE_LEVEL_10_0;
    }
    if (!d3d10_is_valid_feature_level(requested_level)) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    return requested_level;
}

static uint32_t init_device_common(
    uint32_t driver_type,
    uint32_t flags,
    uint32_t requested_level,
    uint8_t is_10_1
) {
    if ((flags & ~D3D10_CREATE_DEVICE_VALID_MASK) != 0u) {
        return E_INVALIDARG;
    }
    if (requested_level == 0u) {
        requested_level = is_10_1 ? D3D10_FEATURE_LEVEL_10_1 : D3D10_FEATURE_LEVEL_10_0;
    }
    if (!is_10_1 && requested_level != D3D10_FEATURE_LEVEL_10_0) {
        return DXGI_ERROR_UNSUPPORTED;
    }
    uint32_t res = D3D10CoreCreateDevice_CheckFeatureLevel(driver_type, requested_level);
    if (res == DXGI_ERROR_UNSUPPORTED) {
        return res;
    }
    zero_bytes(&g_d3d10, (uint32_t)sizeof(g_d3d10));
    g_d3d10.initialized = 1u;
    g_d3d10.is_d3d10_1 = is_10_1;
    g_d3d10.driver_type = driver_type;
    g_d3d10.creation_flags = flags;
    g_d3d10.feature_level = res;
    g_d3d10.device_removed_reason = S_OK;
    g_d3d10.ia_topology = D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED;
    g_d3d10.om_sample_mask = 0xFFFFFFFFu;
    g_d3d10.om_blend_factor[0] = 1.0f;
    g_d3d10.om_blend_factor[1] = 1.0f;
    g_d3d10.om_blend_factor[2] = 1.0f;
    g_d3d10.om_blend_factor[3] = 1.0f;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_create_device(uint32_t driver_type, uint32_t flags) {
    return init_device_common(driver_type, flags, D3D10_FEATURE_LEVEL_10_0, 0u);
}

WASM_EXPORT uint32_t d3d10_create_device1(
    uint32_t driver_type,
    uint32_t flags,
    uint32_t requested_level
) {
    return init_device_common(driver_type, flags, requested_level, 1u);
}

WASM_EXPORT void d3d10_reset_all(void) {
    zero_bytes(&g_d3d10, (uint32_t)sizeof(g_d3d10));
}

WASM_EXPORT uint32_t d3d10_get_feature_level(void) {
    return g_d3d10.initialized ? g_d3d10.feature_level : 0u;
}

WASM_EXPORT uint32_t d3d10_get_driver_type(void) {
    return g_d3d10.initialized ? g_d3d10.driver_type : 0u;
}

WASM_EXPORT uint32_t d3d10_get_creation_flags(void) {
    return g_d3d10.initialized ? g_d3d10.creation_flags : 0u;
}

WASM_EXPORT uint32_t d3d10_get_device_removed_reason(void) {
    return g_d3d10.initialized ? g_d3d10.device_removed_reason : E_FAIL;
}

WASM_EXPORT uint32_t d3d10_get_last_handle(void) {
    return g_d3d10.last_handle;
}

/* ---- Buffer pool ---- */

WASM_EXPORT uint32_t d3d10_create_buffer(
    uint32_t byte_width,
    uint8_t  usage,
    uint32_t bind_flags,
    uint32_t cpu_access_flags,
    uint32_t misc_flags
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (byte_width == 0u) return E_INVALIDARG;
    if (!validate_usage_cpu_access((uint32_t)usage, bind_flags, cpu_access_flags)) {
        return E_INVALIDARG;
    }
    if ((bind_flags & D3D10_BIND_CONSTANT_BUFFER) != 0u) {
        if ((byte_width & 15u) != 0u) return E_INVALIDARG;
        if (bind_flags != D3D10_BIND_CONSTANT_BUFFER) return E_INVALIDARG;
    }
    for (uint32_t i = 0u; i < MAX_BUFFERS; ++i) {
        if (!g_d3d10.buffers[i].in_use) {
            D3D10BufferSlot *b = &g_d3d10.buffers[i];
            b->in_use = 1u;
            b->mapped = 0u;
            b->usage = usage;
            b->reserved = 0u;
            b->byte_width = byte_width;
            b->bind_flags = bind_flags;
            b->cpu_access_flags = cpu_access_flags;
            b->misc_flags = misc_flags;
            b->map_type = 0u;
            b->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_release_buffer(uint32_t handle) {
    if (handle == 0u || handle > MAX_BUFFERS) return E_INVALIDARG;
    D3D10BufferSlot *b = &g_d3d10.buffers[handle - 1u];
    if (!b->in_use) return E_INVALIDARG;
    if (b->ref_count > 1u) {
        b->ref_count--;
        return b->ref_count;
    }
    zero_bytes(b, (uint32_t)sizeof(*b));
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_map_buffer(uint32_t handle, uint32_t map_type) {
    if (handle == 0u || handle > MAX_BUFFERS) return E_INVALIDARG;
    D3D10BufferSlot *b = &g_d3d10.buffers[handle - 1u];
    if (!b->in_use) return E_INVALIDARG;
    if (b->mapped) return DXGI_ERROR_INVALID_CALL;
    if (!validate_map_type((uint32_t)b->usage, b->cpu_access_flags, map_type)) {
        return E_INVALIDARG;
    }
    b->mapped = 1u;
    b->map_type = map_type;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_unmap_buffer(uint32_t handle) {
    if (handle == 0u || handle > MAX_BUFFERS) return E_INVALIDARG;
    D3D10BufferSlot *b = &g_d3d10.buffers[handle - 1u];
    if (!b->in_use || !b->mapped) return DXGI_ERROR_INVALID_CALL;
    b->mapped = 0u;
    b->map_type = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_get_buffer_byte_width(uint32_t handle) {
    if (handle == 0u || handle > MAX_BUFFERS) return 0u;
    D3D10BufferSlot *b = &g_d3d10.buffers[handle - 1u];
    return b->in_use ? b->byte_width : 0u;
}

/* ---- Texture2D pool ---- */

WASM_EXPORT uint32_t d3d10_create_texture2d(
    uint32_t width,
    uint32_t height,
    uint32_t mip_levels,
    uint32_t array_size,
    uint32_t format,
    uint32_t sample_count,
    uint32_t sample_quality,
    uint8_t  usage,
    uint32_t bind_flags,
    uint32_t cpu_access_flags,
    uint32_t misc_flags
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (width == 0u || height == 0u || array_size == 0u) return E_INVALIDARG;
    if (width > D3D10_REQ_TEXTURE2D_U_OR_V_DIMENSION
        || height > D3D10_REQ_TEXTURE2D_U_OR_V_DIMENSION
        || array_size > D3D10_REQ_TEXTURE2D_ARRAY_AXIS_DIMENSION) {
        return E_INVALIDARG;
    }
    if (!validate_usage_cpu_access((uint32_t)usage, bind_flags, cpu_access_flags)) {
        return E_INVALIDARG;
    }
    if (sample_count == 0u || !is_power_of_two(sample_count)) return E_INVALIDARG;
    if (sample_count > 1u) {
        if (d3d10_check_multisample_quality_levels(format, sample_count) == 0u) {
            return E_INVALIDARG;
        }
        if (sample_quality >= d3d10_check_multisample_quality_levels(format, sample_count)) {
            return E_INVALIDARG;
        }
        if (mip_levels > 1u) return E_INVALIDARG;
    }
    if ((misc_flags & D3D10_RESOURCE_MISC_TEXTURECUBE) != 0u) {
        if (width != height || (array_size % 6u) != 0u) return E_INVALIDARG;
    }
    if ((misc_flags & D3D10_RESOURCE_MISC_GENERATE_MIPS) != 0u) {
        if ((bind_flags & (D3D10_BIND_RENDER_TARGET | D3D10_BIND_SHADER_RESOURCE))
            != (D3D10_BIND_RENDER_TARGET | D3D10_BIND_SHADER_RESOURCE)) {
            return E_INVALIDARG;
        }
    }
    if ((bind_flags & D3D10_BIND_DEPTH_STENCIL) != 0u
        && !d3d10_dxgi_format_is_depth_stencil(format)
        && !d3d10_dxgi_format_is_typeless(format)) {
        return E_INVALIDARG;
    }
    uint32_t max_mips = d3d10_calc_mip_levels(width, height, 1u);
    uint32_t actual_mips = mip_levels == 0u ? max_mips : mip_levels;
    if (actual_mips > max_mips || actual_mips > D3D10_REQ_MIP_LEVELS) {
        return E_INVALIDARG;
    }
    uint32_t total = d3d10_calc_texture2d_total_bytes(format, width, height, actual_mips, array_size);
    if (total == 0u) return E_INVALIDARG;

    for (uint32_t i = 0u; i < MAX_TEXTURES; ++i) {
        if (!g_d3d10.textures[i].in_use) {
            D3D10Texture2DSlot *t = &g_d3d10.textures[i];
            t->in_use = 1u;
            t->mapped = 0u;
            t->usage = usage;
            t->reserved = 0u;
            t->width = width;
            t->height = height;
            t->mip_levels = actual_mips;
            t->array_size = array_size;
            t->format = format;
            t->sample_count = sample_count;
            t->sample_quality = sample_quality;
            t->bind_flags = bind_flags;
            t->cpu_access_flags = cpu_access_flags;
            t->misc_flags = misc_flags;
            t->total_bytes = total;
            t->map_subresource = 0u;
            t->map_type = 0u;
            t->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_release_texture2d(uint32_t handle) {
    if (handle == 0u || handle > MAX_TEXTURES) return E_INVALIDARG;
    D3D10Texture2DSlot *t = &g_d3d10.textures[handle - 1u];
    if (!t->in_use) return E_INVALIDARG;
    if (t->ref_count > 1u) {
        t->ref_count--;
        return t->ref_count;
    }
    zero_bytes(t, (uint32_t)sizeof(*t));
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_map_texture2d(uint32_t handle, uint32_t subresource, uint32_t map_type) {
    if (handle == 0u || handle > MAX_TEXTURES) return E_INVALIDARG;
    D3D10Texture2DSlot *t = &g_d3d10.textures[handle - 1u];
    if (!t->in_use) return E_INVALIDARG;
    if (t->mapped) return DXGI_ERROR_INVALID_CALL;
    if (subresource >= t->mip_levels * t->array_size) return E_INVALIDARG;
    if (!validate_map_type((uint32_t)t->usage, t->cpu_access_flags, map_type)) {
        return E_INVALIDARG;
    }
    t->mapped = 1u;
    t->map_subresource = subresource;
    t->map_type = map_type;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_unmap_texture2d(uint32_t handle, uint32_t subresource) {
    if (handle == 0u || handle > MAX_TEXTURES) return E_INVALIDARG;
    D3D10Texture2DSlot *t = &g_d3d10.textures[handle - 1u];
    if (!t->in_use || !t->mapped || t->map_subresource != subresource) {
        return DXGI_ERROR_INVALID_CALL;
    }
    t->mapped = 0u;
    t->map_subresource = 0u;
    t->map_type = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_get_texture2d_mip_levels(uint32_t handle) {
    if (handle == 0u || handle > MAX_TEXTURES) return 0u;
    D3D10Texture2DSlot *t = &g_d3d10.textures[handle - 1u];
    return t->in_use ? t->mip_levels : 0u;
}

WASM_EXPORT uint32_t d3d10_get_texture2d_total_bytes(uint32_t handle) {
    if (handle == 0u || handle > MAX_TEXTURES) return 0u;
    D3D10Texture2DSlot *t = &g_d3d10.textures[handle - 1u];
    return t->in_use ? t->total_bytes : 0u;
}

/* ---- View pool (RTV, DSV, SRV) ---- */

static uint32_t create_view_internal(
    uint8_t view_kind,
    uint8_t target_kind,
    uint32_t target_handle,
    uint32_t format,
    uint32_t required_bind,
    uint32_t most_detailed_mip,
    uint32_t mip_levels
) {
    if (!g_d3d10.initialized) return E_FAIL;
    uint32_t bind_flags = 0u;
    uint32_t res_fmt = 0u;
    if (target_kind == TARGET_KIND_BUFFER) {
        if (target_handle == 0u || target_handle > MAX_BUFFERS) return E_INVALIDARG;
        D3D10BufferSlot *b = &g_d3d10.buffers[target_handle - 1u];
        if (!b->in_use) return E_INVALIDARG;
        bind_flags = b->bind_flags;
    } else if (target_kind == TARGET_KIND_TEXTURE) {
        if (target_handle == 0u || target_handle > MAX_TEXTURES) return E_INVALIDARG;
        D3D10Texture2DSlot *t = &g_d3d10.textures[target_handle - 1u];
        if (!t->in_use) return E_INVALIDARG;
        bind_flags = t->bind_flags;
        res_fmt = t->format;
        if (most_detailed_mip >= t->mip_levels) return E_INVALIDARG;
        if (mip_levels != 0xFFFFFFFFu && mip_levels != 0u
            && most_detailed_mip + mip_levels > t->mip_levels) {
            return E_INVALIDARG;
        }
    } else {
        return E_INVALIDARG;
    }

    if ((bind_flags & required_bind) == 0u) return E_INVALIDARG;
    uint32_t effective_fmt = format == DXGI_FORMAT_UNKNOWN ? res_fmt : format;
    if (view_kind == VIEW_KIND_DSV && !d3d10_dxgi_format_is_depth_stencil(effective_fmt)) {
        return E_INVALIDARG;
    }
    if (view_kind == VIEW_KIND_RTV && d3d10_dxgi_format_is_depth_stencil(effective_fmt)) {
        return E_INVALIDARG;
    }

    for (uint32_t i = 0u; i < MAX_VIEWS; ++i) {
        if (!g_d3d10.views[i].in_use) {
            D3D10ViewSlot *v = &g_d3d10.views[i];
            v->in_use = 1u;
            v->view_kind = view_kind;
            v->target_kind = target_kind;
            v->reserved = 0u;
            v->target_handle = target_handle;
            v->format = effective_fmt;
            v->most_detailed_mip = most_detailed_mip;
            v->mip_levels = mip_levels;
            v->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_create_rtv(uint8_t target_kind, uint32_t target_handle, uint32_t format) {
    return create_view_internal(VIEW_KIND_RTV, target_kind, target_handle, format, D3D10_BIND_RENDER_TARGET, 0u, 1u);
}

WASM_EXPORT uint32_t d3d10_create_dsv(uint32_t tex_handle, uint32_t format) {
    return create_view_internal(VIEW_KIND_DSV, TARGET_KIND_TEXTURE, tex_handle, format, D3D10_BIND_DEPTH_STENCIL, 0u, 1u);
}

WASM_EXPORT uint32_t d3d10_create_srv(
    uint8_t target_kind,
    uint32_t target_handle,
    uint32_t format,
    uint32_t most_detailed_mip,
    uint32_t mip_levels
) {
    return create_view_internal(
        VIEW_KIND_SRV, target_kind, target_handle, format,
        D3D10_BIND_SHADER_RESOURCE, most_detailed_mip, mip_levels
    );
}

WASM_EXPORT uint32_t d3d10_release_view(uint32_t handle) {
    if (handle == 0u || handle > MAX_VIEWS) return E_INVALIDARG;
    D3D10ViewSlot *v = &g_d3d10.views[handle - 1u];
    if (!v->in_use) return E_INVALIDARG;
    if (v->ref_count > 1u) {
        v->ref_count--;
        return v->ref_count;
    }
    zero_bytes(v, (uint32_t)sizeof(*v));
    return S_OK;
}

/* ---- State object pools ---- */

static uint32_t alloc_state_slot(
    uint8_t kind,
    uint8_t flag_a,
    uint8_t flag_b,
    uint32_t p0,
    uint32_t p1,
    uint32_t p2,
    uint32_t p3,
    uint32_t p4,
    uint32_t p5,
    uint32_t p6
) {
    if (!g_d3d10.initialized) return E_FAIL;
    for (uint32_t i = 0u; i < MAX_STATES; ++i) {
        if (!g_d3d10.states[i].in_use) {
            D3D10StateSlot *s = &g_d3d10.states[i];
            s->in_use = 1u;
            s->state_kind = kind;
            s->flag_a = flag_a;
            s->flag_b = flag_b;
            s->p0 = p0;
            s->p1 = p1;
            s->p2 = p2;
            s->p3 = p3;
            s->p4 = p4;
            s->p5 = p5;
            s->p6 = p6;
            s->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_create_blend_state(
    uint8_t alpha_to_coverage,
    uint8_t blend_enable,
    uint32_t src_blend,
    uint32_t dst_blend,
    uint32_t blend_op,
    uint32_t src_blend_alpha,
    uint32_t dst_blend_alpha,
    uint32_t blend_op_alpha,
    uint8_t write_mask
) {
    if (!is_valid_blend(src_blend) || !is_valid_blend(dst_blend)
        || !is_valid_blend_op(blend_op)
        || !is_valid_blend(src_blend_alpha) || !is_valid_blend(dst_blend_alpha)
        || !is_valid_blend_op(blend_op_alpha)) {
        return E_INVALIDARG;
    }
    if ((write_mask & ~0x0Fu) != 0u) return E_INVALIDARG;
    return alloc_state_slot(
        STATE_KIND_BLEND, alpha_to_coverage ? 1u : 0u, blend_enable ? 1u : 0u,
        src_blend, dst_blend, blend_op, src_blend_alpha, dst_blend_alpha,
        blend_op_alpha, (uint32_t)write_mask
    );
}

WASM_EXPORT uint32_t d3d10_create_rasterizer_state(
    uint32_t fill_mode,
    uint32_t cull_mode,
    uint8_t front_ccw,
    int32_t depth_bias,
    uint8_t depth_clip_enable,
    uint8_t scissor_enable,
    uint8_t multisample_enable,
    uint8_t antialiased_line_enable
) {
    if (fill_mode != D3D10_FILL_WIREFRAME && fill_mode != D3D10_FILL_SOLID) {
        return E_INVALIDARG;
    }
    if (cull_mode != D3D10_CULL_NONE && cull_mode != D3D10_CULL_FRONT && cull_mode != D3D10_CULL_BACK) {
        return E_INVALIDARG;
    }
    uint32_t flags = (front_ccw ? 1u : 0u)
        | (depth_clip_enable ? 2u : 0u)
        | (scissor_enable ? 4u : 0u)
        | (multisample_enable ? 8u : 0u)
        | (antialiased_line_enable ? 16u : 0u);
    return alloc_state_slot(
        STATE_KIND_RASTERIZER, 0u, 0u,
        fill_mode, cull_mode, (uint32_t)depth_bias, flags, 0u, 0u, 0u
    );
}

WASM_EXPORT uint32_t d3d10_create_depth_stencil_state(
    uint8_t depth_enable,
    uint8_t depth_write_mask,
    uint32_t depth_func,
    uint8_t stencil_enable,
    uint8_t stencil_read_mask,
    uint8_t stencil_write_mask,
    uint32_t front_fail_op,
    uint32_t front_depth_fail_op,
    uint32_t front_pass_op,
    uint32_t front_func
) {
    if (!is_valid_comparison(depth_func) || !is_valid_comparison(front_func)) {
        return E_INVALIDARG;
    }
    if (!is_valid_stencil_op(front_fail_op)
        || !is_valid_stencil_op(front_depth_fail_op)
        || !is_valid_stencil_op(front_pass_op)) {
        return E_INVALIDARG;
    }
    uint32_t masks = ((uint32_t)depth_write_mask)
        | ((uint32_t)stencil_read_mask << 8u)
        | ((uint32_t)stencil_write_mask << 16u);
    return alloc_state_slot(
        STATE_KIND_DEPTH_STENCIL, depth_enable ? 1u : 0u, stencil_enable ? 1u : 0u,
        depth_func, masks, front_fail_op, front_depth_fail_op, front_pass_op, front_func, 0u
    );
}

WASM_EXPORT uint32_t d3d10_create_sampler_state(
    uint32_t filter,
    uint32_t address_u,
    uint32_t address_v,
    uint32_t address_w,
    uint32_t max_anisotropy,
    uint32_t comparison_func
) {
    if (!is_valid_address_mode(address_u)
        || !is_valid_address_mode(address_v)
        || !is_valid_address_mode(address_w)) {
        return E_INVALIDARG;
    }
    if (max_anisotropy < 1u || max_anisotropy > 16u) return E_INVALIDARG;
    if (!is_valid_comparison(comparison_func)) return E_INVALIDARG;
    return alloc_state_slot(
        STATE_KIND_SAMPLER, 0u, 0u,
        filter, address_u, address_v, address_w, max_anisotropy, comparison_func, 0u
    );
}

WASM_EXPORT uint32_t d3d10_release_state(uint32_t handle) {
    if (handle == 0u || handle > MAX_STATES) return E_INVALIDARG;
    D3D10StateSlot *s = &g_d3d10.states[handle - 1u];
    if (!s->in_use) return E_INVALIDARG;
    if (s->ref_count > 1u) {
        s->ref_count--;
        return s->ref_count;
    }
    zero_bytes(s, (uint32_t)sizeof(*s));
    return S_OK;
}

/* ---- Input layout pool ---- */

WASM_EXPORT uint32_t d3d10_create_input_layout(
    uint32_t element_count,
    uint32_t vertex_stride,
    uint32_t input_slot_mask
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (element_count == 0u || element_count > 32u) return E_INVALIDARG;
    if (vertex_stride > D3D10_REQ_MULTI_ELEMENT_STRUCTURE_SIZE_IN_BYTES) return E_INVALIDARG;
    for (uint32_t i = 0u; i < MAX_LAYOUTS; ++i) {
        if (!g_d3d10.layouts[i].in_use) {
            D3D10InputLayoutSlot *l = &g_d3d10.layouts[i];
            l->in_use = 1u;
            l->element_count = element_count;
            l->vertex_stride = vertex_stride;
            l->input_slot_mask = input_slot_mask;
            l->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_release_input_layout(uint32_t handle) {
    if (handle == 0u || handle > MAX_LAYOUTS) return E_INVALIDARG;
    D3D10InputLayoutSlot *l = &g_d3d10.layouts[handle - 1u];
    if (!l->in_use) return E_INVALIDARG;
    if (l->ref_count > 1u) {
        l->ref_count--;
        return l->ref_count;
    }
    zero_bytes(l, (uint32_t)sizeof(*l));
    return S_OK;
}

/* ---- Shader pool (VS, GS, PS) ---- */

static uint32_t create_shader_internal(uint8_t kind, uint32_t bytecode_len, uint32_t magic) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (bytecode_len < 4u) return E_INVALIDARG;
    uint32_t has_dxbc = (magic == 0x43425844u) ? 1u : 0u; /* "DXBC" little-endian */
    for (uint32_t i = 0u; i < MAX_SHADERS; ++i) {
        if (!g_d3d10.shaders[i].in_use) {
            D3D10ShaderSlot *s = &g_d3d10.shaders[i];
            s->in_use = 1u;
            s->shader_kind = kind;
            s->bytecode_len = bytecode_len;
            s->has_dxbc_magic = has_dxbc;
            s->ref_count = 1u;
            g_d3d10.last_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d10_create_vertex_shader(uint32_t bytecode_len, uint32_t magic) {
    return create_shader_internal(SHADER_KIND_VS, bytecode_len, magic);
}

WASM_EXPORT uint32_t d3d10_create_geometry_shader(uint32_t bytecode_len, uint32_t magic) {
    return create_shader_internal(SHADER_KIND_GS, bytecode_len, magic);
}

WASM_EXPORT uint32_t d3d10_create_pixel_shader(uint32_t bytecode_len, uint32_t magic) {
    return create_shader_internal(SHADER_KIND_PS, bytecode_len, magic);
}

WASM_EXPORT uint32_t d3d10_release_shader(uint32_t handle) {
    if (handle == 0u || handle > MAX_SHADERS) return E_INVALIDARG;
    D3D10ShaderSlot *s = &g_d3d10.shaders[handle - 1u];
    if (!s->in_use) return E_INVALIDARG;
    if (s->ref_count > 1u) {
        s->ref_count--;
        return s->ref_count;
    }
    zero_bytes(s, (uint32_t)sizeof(*s));
    return S_OK;
}

/* ---- Input Assembler (IA) ---- */

WASM_EXPORT uint32_t d3d10_ia_set_primitive_topology(uint32_t topology) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (!is_valid_topology(topology)) return E_INVALIDARG;
    g_d3d10.ia_topology = topology;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_ia_set_input_layout(uint32_t layout_handle) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (layout_handle != 0u) {
        if (layout_handle > MAX_LAYOUTS || !g_d3d10.layouts[layout_handle - 1u].in_use) {
            return E_INVALIDARG;
        }
    }
    g_d3d10.ia_input_layout = layout_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_ia_set_vertex_buffer(
    uint32_t slot,
    uint32_t buf_handle,
    uint32_t stride,
    uint32_t offset
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= max_vb_slots()) return E_INVALIDARG;
    if (buf_handle != 0u) {
        if (buf_handle > MAX_BUFFERS) return E_INVALIDARG;
        D3D10BufferSlot *b = &g_d3d10.buffers[buf_handle - 1u];
        if (!b->in_use || (b->bind_flags & D3D10_BIND_VERTEX_BUFFER) == 0u) {
            return E_INVALIDARG;
        }
        if (offset > b->byte_width) return E_INVALIDARG;
    }
    g_d3d10.ia_vbs[slot].buffer_handle = buf_handle;
    g_d3d10.ia_vbs[slot].stride = stride;
    g_d3d10.ia_vbs[slot].offset = offset;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_ia_set_index_buffer(
    uint32_t buf_handle,
    uint32_t format,
    uint32_t offset
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (buf_handle != 0u) {
        if (buf_handle > MAX_BUFFERS) return E_INVALIDARG;
        D3D10BufferSlot *b = &g_d3d10.buffers[buf_handle - 1u];
        if (!b->in_use || (b->bind_flags & D3D10_BIND_INDEX_BUFFER) == 0u) {
            return E_INVALIDARG;
        }
        if (format != DXGI_FORMAT_R16_UINT && format != DXGI_FORMAT_R32_UINT) {
            return E_INVALIDARG;
        }
        if (offset > b->byte_width) return E_INVALIDARG;
    }
    g_d3d10.ia_ib_handle = buf_handle;
    g_d3d10.ia_ib_format = format;
    g_d3d10.ia_ib_offset = offset;
    return S_OK;
}

/* ---- Shader stage bindings (VS / GS / PS) ---- */

static uint32_t set_shader_slot(uint8_t kind, uint32_t handle, uint32_t *target) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (handle != 0u) {
        if (handle > MAX_SHADERS) return E_INVALIDARG;
        D3D10ShaderSlot *s = &g_d3d10.shaders[handle - 1u];
        if (!s->in_use || s->shader_kind != kind) return E_INVALIDARG;
    }
    *target = handle;
    return S_OK;
}

static uint32_t set_cb_slot(uint32_t *slots, uint32_t slot, uint32_t buf_handle) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT) return E_INVALIDARG;
    if (buf_handle != 0u) {
        if (buf_handle > MAX_BUFFERS) return E_INVALIDARG;
        D3D10BufferSlot *b = &g_d3d10.buffers[buf_handle - 1u];
        if (!b->in_use || (b->bind_flags & D3D10_BIND_CONSTANT_BUFFER) == 0u) {
            return E_INVALIDARG;
        }
    }
    slots[slot] = buf_handle;
    return S_OK;
}

static uint32_t set_srv_slot(uint32_t *slots, uint32_t slot, uint32_t view_handle) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT) return E_INVALIDARG;
    if (view_handle != 0u) {
        if (view_handle > MAX_VIEWS) return E_INVALIDARG;
        D3D10ViewSlot *v = &g_d3d10.views[view_handle - 1u];
        if (!v->in_use || v->view_kind != VIEW_KIND_SRV) return E_INVALIDARG;
    }
    if (slot < TRACKED_SRV_SLOTS) {
        slots[slot] = view_handle;
    }
    return S_OK;
}

static uint32_t set_sampler_slot(uint32_t *slots, uint32_t slot, uint32_t state_handle) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_COMMONSHADER_SAMPLER_SLOT_COUNT) return E_INVALIDARG;
    if (state_handle != 0u) {
        if (state_handle > MAX_STATES) return E_INVALIDARG;
        D3D10StateSlot *s = &g_d3d10.states[state_handle - 1u];
        if (!s->in_use || s->state_kind != STATE_KIND_SAMPLER) return E_INVALIDARG;
    }
    slots[slot] = state_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_vs_set_shader(uint32_t handle) {
    return set_shader_slot(SHADER_KIND_VS, handle, &g_d3d10.vs_shader);
}
WASM_EXPORT uint32_t d3d10_gs_set_shader(uint32_t handle) {
    return set_shader_slot(SHADER_KIND_GS, handle, &g_d3d10.gs_shader);
}
WASM_EXPORT uint32_t d3d10_ps_set_shader(uint32_t handle) {
    return set_shader_slot(SHADER_KIND_PS, handle, &g_d3d10.ps_shader);
}

WASM_EXPORT uint32_t d3d10_vs_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d10.vs_cbuffers, slot, buf_handle);
}
WASM_EXPORT uint32_t d3d10_gs_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d10.gs_cbuffers, slot, buf_handle);
}
WASM_EXPORT uint32_t d3d10_ps_set_constant_buffer(uint32_t slot, uint32_t buf_handle) {
    return set_cb_slot(g_d3d10.ps_cbuffers, slot, buf_handle);
}

WASM_EXPORT uint32_t d3d10_vs_set_srv(uint32_t slot, uint32_t view_handle) {
    return set_srv_slot(g_d3d10.vs_srvs, slot, view_handle);
}
WASM_EXPORT uint32_t d3d10_gs_set_srv(uint32_t slot, uint32_t view_handle) {
    return set_srv_slot(g_d3d10.gs_srvs, slot, view_handle);
}
WASM_EXPORT uint32_t d3d10_ps_set_srv(uint32_t slot, uint32_t view_handle) {
    return set_srv_slot(g_d3d10.ps_srvs, slot, view_handle);
}

WASM_EXPORT uint32_t d3d10_vs_set_sampler(uint32_t slot, uint32_t state_handle) {
    return set_sampler_slot(g_d3d10.vs_samplers, slot, state_handle);
}
WASM_EXPORT uint32_t d3d10_gs_set_sampler(uint32_t slot, uint32_t state_handle) {
    return set_sampler_slot(g_d3d10.gs_samplers, slot, state_handle);
}
WASM_EXPORT uint32_t d3d10_ps_set_sampler(uint32_t slot, uint32_t state_handle) {
    return set_sampler_slot(g_d3d10.ps_samplers, slot, state_handle);
}

/* ---- Rasterizer Stage (RS) ---- */

WASM_EXPORT uint32_t d3d10_rs_set_state(uint32_t state_handle) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (state_handle != 0u) {
        if (state_handle > MAX_STATES) return E_INVALIDARG;
        D3D10StateSlot *s = &g_d3d10.states[state_handle - 1u];
        if (!s->in_use || s->state_kind != STATE_KIND_RASTERIZER) return E_INVALIDARG;
    }
    g_d3d10.rs_state = state_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_rs_set_viewport(
    uint32_t slot,
    float x,
    float y,
    float w,
    float h,
    float min_z,
    float max_z
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT) return E_INVALIDARG;
    if (w < 0.0f || h < 0.0f) return E_INVALIDARG;
    if (min_z < 0.0f || max_z > 1.0f || min_z > max_z) return E_INVALIDARG;
    g_d3d10.rs_viewports[slot].x = x;
    g_d3d10.rs_viewports[slot].y = y;
    g_d3d10.rs_viewports[slot].width = w;
    g_d3d10.rs_viewports[slot].height = h;
    g_d3d10.rs_viewports[slot].min_depth = min_z;
    g_d3d10.rs_viewports[slot].max_depth = max_z;
    if (slot + 1u > g_d3d10.rs_viewport_count) {
        g_d3d10.rs_viewport_count = slot + 1u;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_rs_set_scissor_rect(
    uint32_t slot,
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_VIEWPORT_AND_SCISSORRECT_OBJECT_COUNT) return E_INVALIDARG;
    if (right < left || bottom < top) return E_INVALIDARG;
    g_d3d10.rs_scissors[slot].left = left;
    g_d3d10.rs_scissors[slot].top = top;
    g_d3d10.rs_scissors[slot].right = right;
    g_d3d10.rs_scissors[slot].bottom = bottom;
    if (slot + 1u > g_d3d10.rs_scissor_count) {
        g_d3d10.rs_scissor_count = slot + 1u;
    }
    return S_OK;
}

/* ---- Output Merger (OM) ---- */

WASM_EXPORT uint32_t d3d10_om_set_render_target(
    uint32_t slot,
    uint32_t rtv_handle,
    uint32_t dsv_handle
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (slot >= D3D10_SIMULTANEOUS_RENDER_TARGET_COUNT) return E_INVALIDARG;
    if (rtv_handle != 0u) {
        if (rtv_handle > MAX_VIEWS) return E_INVALIDARG;
        D3D10ViewSlot *v = &g_d3d10.views[rtv_handle - 1u];
        if (!v->in_use || v->view_kind != VIEW_KIND_RTV) return E_INVALIDARG;
    }
    if (dsv_handle != 0u) {
        if (dsv_handle > MAX_VIEWS) return E_INVALIDARG;
        D3D10ViewSlot *v = &g_d3d10.views[dsv_handle - 1u];
        if (!v->in_use || v->view_kind != VIEW_KIND_DSV) return E_INVALIDARG;
    }
    g_d3d10.om_rtvs[slot] = rtv_handle;
    g_d3d10.om_dsv = dsv_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_om_set_blend_state(
    uint32_t state_handle,
    float r,
    float g,
    float b,
    float a,
    uint32_t sample_mask
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (state_handle != 0u) {
        if (state_handle > MAX_STATES) return E_INVALIDARG;
        D3D10StateSlot *s = &g_d3d10.states[state_handle - 1u];
        if (!s->in_use || s->state_kind != STATE_KIND_BLEND) return E_INVALIDARG;
    }
    g_d3d10.om_blend_state = state_handle;
    g_d3d10.om_blend_factor[0] = r;
    g_d3d10.om_blend_factor[1] = g;
    g_d3d10.om_blend_factor[2] = b;
    g_d3d10.om_blend_factor[3] = a;
    g_d3d10.om_sample_mask = sample_mask;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_om_set_depth_stencil_state(
    uint32_t state_handle,
    uint32_t stencil_ref
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (state_handle != 0u) {
        if (state_handle > MAX_STATES) return E_INVALIDARG;
        D3D10StateSlot *s = &g_d3d10.states[state_handle - 1u];
        if (!s->in_use || s->state_kind != STATE_KIND_DEPTH_STENCIL) return E_INVALIDARG;
    }
    g_d3d10.om_ds_state = state_handle;
    g_d3d10.om_stencil_ref = stencil_ref;
    return S_OK;
}

/* ---- Clear / Draw / Flush / ClearState ---- */

WASM_EXPORT uint32_t d3d10_clear_rtv(uint32_t rtv_handle, float r, float g, float b, float a) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (rtv_handle == 0u || rtv_handle > MAX_VIEWS) return E_INVALIDARG;
    D3D10ViewSlot *v = &g_d3d10.views[rtv_handle - 1u];
    if (!v->in_use || v->view_kind != VIEW_KIND_RTV) return E_INVALIDARG;
    uint32_t rgba = ((uint32_t)(clamp01(r) * 255.0f + 0.5f) << 24u)
        | ((uint32_t)(clamp01(g) * 255.0f + 0.5f) << 16u)
        | ((uint32_t)(clamp01(b) * 255.0f + 0.5f) << 8u)
        | ((uint32_t)(clamp01(a) * 255.0f + 0.5f));
    record_cmd(CMD_CLEAR_RTV, rtv_handle, rgba, 0u);
    g_d3d10.clear_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_clear_dsv(
    uint32_t dsv_handle,
    uint32_t clear_flags,
    float depth,
    uint8_t stencil
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (dsv_handle == 0u || dsv_handle > MAX_VIEWS) return E_INVALIDARG;
    D3D10ViewSlot *v = &g_d3d10.views[dsv_handle - 1u];
    if (!v->in_use || v->view_kind != VIEW_KIND_DSV) return E_INVALIDARG;
    if ((clear_flags & ~(D3D10_CLEAR_DEPTH | D3D10_CLEAR_STENCIL)) != 0u) return E_INVALIDARG;
    uint32_t d_q = (uint32_t)(clamp01(depth) * 65535.0f + 0.5f);
    record_cmd(CMD_CLEAR_DSV, dsv_handle, clear_flags | ((uint32_t)stencil << 8u), d_q);
    g_d3d10.clear_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_draw(uint32_t vertex_count, uint32_t start_vertex) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (vertex_count == 0u) return E_INVALIDARG;
    if (g_d3d10.ia_topology == D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.vs_shader == 0u) return DXGI_ERROR_INVALID_CALL;
    record_cmd(CMD_DRAW, vertex_count, start_vertex, 0u);
    g_d3d10.draw_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_draw_indexed(
    uint32_t index_count,
    uint32_t start_index,
    int32_t base_vertex
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (index_count == 0u) return E_INVALIDARG;
    if (g_d3d10.ia_ib_handle == 0u) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.ia_topology == D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.vs_shader == 0u) return DXGI_ERROR_INVALID_CALL;
    record_cmd(CMD_DRAW_INDEXED, index_count, start_index, (uint32_t)base_vertex);
    g_d3d10.draw_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_draw_instanced(
    uint32_t vertex_count_per_instance,
    uint32_t instance_count,
    uint32_t start_vertex,
    uint32_t start_instance
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (vertex_count_per_instance == 0u || instance_count == 0u) return E_INVALIDARG;
    if (g_d3d10.ia_topology == D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.vs_shader == 0u) return DXGI_ERROR_INVALID_CALL;
    record_cmd(CMD_DRAW_INSTANCED, vertex_count_per_instance, instance_count, start_vertex ^ (start_instance << 16u));
    g_d3d10.draw_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_draw_indexed_instanced(
    uint32_t index_count_per_instance,
    uint32_t instance_count,
    uint32_t start_index,
    int32_t base_vertex,
    uint32_t start_instance
) {
    if (!g_d3d10.initialized) return E_FAIL;
    if (index_count_per_instance == 0u || instance_count == 0u) return E_INVALIDARG;
    if (g_d3d10.ia_ib_handle == 0u) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.ia_topology == D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED) return DXGI_ERROR_INVALID_CALL;
    if (g_d3d10.vs_shader == 0u) return DXGI_ERROR_INVALID_CALL;
    record_cmd(CMD_DRAW_INDEXED_INSTANCED, index_count_per_instance, instance_count,
        start_index ^ ((uint32_t)base_vertex << 8u) ^ (start_instance << 16u));
    g_d3d10.draw_calls++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d10_flush(void) {
    if (!g_d3d10.initialized) return 0u;
    uint32_t flushed = g_d3d10.cmd_count;
    g_d3d10.cmd_count = 0u;
    g_d3d10.flush_count++;
    return flushed;
}

WASM_EXPORT void d3d10_clear_state(void) {
    if (!g_d3d10.initialized) return;
    g_d3d10.ia_topology = D3D10_PRIMITIVE_TOPOLOGY_UNDEFINED;
    g_d3d10.ia_input_layout = 0u;
    zero_bytes(g_d3d10.ia_vbs, (uint32_t)sizeof(g_d3d10.ia_vbs));
    g_d3d10.ia_ib_handle = 0u;
    g_d3d10.ia_ib_format = 0u;
    g_d3d10.ia_ib_offset = 0u;
    g_d3d10.vs_shader = 0u;
    g_d3d10.gs_shader = 0u;
    g_d3d10.ps_shader = 0u;
    zero_bytes(g_d3d10.vs_cbuffers, (uint32_t)sizeof(g_d3d10.vs_cbuffers));
    zero_bytes(g_d3d10.gs_cbuffers, (uint32_t)sizeof(g_d3d10.gs_cbuffers));
    zero_bytes(g_d3d10.ps_cbuffers, (uint32_t)sizeof(g_d3d10.ps_cbuffers));
    zero_bytes(g_d3d10.vs_srvs, (uint32_t)sizeof(g_d3d10.vs_srvs));
    zero_bytes(g_d3d10.gs_srvs, (uint32_t)sizeof(g_d3d10.gs_srvs));
    zero_bytes(g_d3d10.ps_srvs, (uint32_t)sizeof(g_d3d10.ps_srvs));
    zero_bytes(g_d3d10.vs_samplers, (uint32_t)sizeof(g_d3d10.vs_samplers));
    zero_bytes(g_d3d10.gs_samplers, (uint32_t)sizeof(g_d3d10.gs_samplers));
    zero_bytes(g_d3d10.ps_samplers, (uint32_t)sizeof(g_d3d10.ps_samplers));
    g_d3d10.rs_state = 0u;
    g_d3d10.rs_viewport_count = 0u;
    g_d3d10.rs_scissor_count = 0u;
    zero_bytes(g_d3d10.om_rtvs, (uint32_t)sizeof(g_d3d10.om_rtvs));
    g_d3d10.om_dsv = 0u;
    g_d3d10.om_blend_state = 0u;
    g_d3d10.om_blend_factor[0] = 1.0f;
    g_d3d10.om_blend_factor[1] = 1.0f;
    g_d3d10.om_blend_factor[2] = 1.0f;
    g_d3d10.om_blend_factor[3] = 1.0f;
    g_d3d10.om_sample_mask = 0xFFFFFFFFu;
    g_d3d10.om_ds_state = 0u;
    g_d3d10.om_stencil_ref = 0u;
}

WASM_EXPORT uint32_t d3d10_get_draw_calls(void) {
    return g_d3d10.draw_calls;
}

WASM_EXPORT uint32_t d3d10_get_clear_calls(void) {
    return g_d3d10.clear_calls;
}

WASM_EXPORT uint32_t d3d10_get_command_count(void) {
    return g_d3d10.cmd_count;
}

WASM_EXPORT uint32_t d3d10_get_flush_count(void) {
    return g_d3d10.flush_count;
}

/* ---- Pure comparison, blend & primitive math helpers ---- */

WASM_EXPORT uint32_t d3d10_eval_comparison(uint32_t func, float src, float dst) {
    switch (func) {
        case D3D10_COMPARISON_NEVER:         return 0u;
        case D3D10_COMPARISON_LESS:          return src < dst ? 1u : 0u;
        case D3D10_COMPARISON_EQUAL:         return src == dst ? 1u : 0u;
        case D3D10_COMPARISON_LESS_EQUAL:    return src <= dst ? 1u : 0u;
        case D3D10_COMPARISON_GREATER:       return src > dst ? 1u : 0u;
        case D3D10_COMPARISON_NOT_EQUAL:     return src != dst ? 1u : 0u;
        case D3D10_COMPARISON_GREATER_EQUAL: return src >= dst ? 1u : 0u;
        case D3D10_COMPARISON_ALWAYS:        return 1u;
        default:                             return 0u;
    }
}

static float resolve_blend_factor(
    uint32_t blend,
    float src,
    float dst,
    float src_a,
    float dst_a,
    float factor
) {
    switch (blend) {
        case D3D10_BLEND_ZERO:             return 0.0f;
        case D3D10_BLEND_ONE:              return 1.0f;
        case D3D10_BLEND_SRC_COLOR:        return src;
        case D3D10_BLEND_INV_SRC_COLOR:    return 1.0f - src;
        case D3D10_BLEND_SRC_ALPHA:        return src_a;
        case D3D10_BLEND_INV_SRC_ALPHA:    return 1.0f - src_a;
        case D3D10_BLEND_DEST_ALPHA:       return dst_a;
        case D3D10_BLEND_INV_DEST_ALPHA:   return 1.0f - dst_a;
        case D3D10_BLEND_DEST_COLOR:       return dst;
        case D3D10_BLEND_INV_DEST_COLOR:   return 1.0f - dst;
        case D3D10_BLEND_SRC_ALPHA_SAT: {
            float inv_d = 1.0f - dst_a;
            return src_a < inv_d ? src_a : inv_d;
        }
        case D3D10_BLEND_BLEND_FACTOR:     return factor;
        case D3D10_BLEND_INV_BLEND_FACTOR: return 1.0f - factor;
        default:                           return 0.0f;
    }
}

WASM_EXPORT float d3d10_blend_channel(
    float src,
    float dst,
    float src_a,
    float dst_a,
    float factor,
    uint32_t src_blend,
    uint32_t dst_blend,
    uint32_t blend_op
) {
    float s = src * resolve_blend_factor(src_blend, src, dst, src_a, dst_a, factor);
    float d = dst * resolve_blend_factor(dst_blend, src, dst, src_a, dst_a, factor);
    switch (blend_op) {
        case D3D10_BLEND_OP_ADD:          return s + d;
        case D3D10_BLEND_OP_SUBTRACT:     return s - d;
        case D3D10_BLEND_OP_REV_SUBTRACT: return d - s;
        case D3D10_BLEND_OP_MIN:          return src < dst ? src : dst;
        case D3D10_BLEND_OP_MAX:          return src > dst ? src : dst;
        default:                          return src;
    }
}

WASM_EXPORT uint32_t d3d10_primitive_count(uint32_t topology, uint32_t vertex_count) {
    switch (topology) {
        case D3D10_PRIMITIVE_TOPOLOGY_POINTLIST:
            return vertex_count;
        case D3D10_PRIMITIVE_TOPOLOGY_LINELIST:
            return vertex_count / 2u;
        case D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP:
            return vertex_count >= 2u ? (vertex_count - 1u) : 0u;
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST:
            return vertex_count / 3u;
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP:
            return vertex_count >= 3u ? (vertex_count - 2u) : 0u;
        case D3D10_PRIMITIVE_TOPOLOGY_LINELIST_ADJ:
            return vertex_count / 4u;
        case D3D10_PRIMITIVE_TOPOLOGY_LINESTRIP_ADJ:
            return vertex_count >= 4u ? (vertex_count - 3u) : 0u;
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLELIST_ADJ:
            return vertex_count / 6u;
        case D3D10_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP_ADJ:
            return vertex_count >= 6u ? ((vertex_count - 4u) / 2u) : 0u;
        default:
            return 0u;
    }
}
