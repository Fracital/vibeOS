/*
 * Modern Windows d3d9.dll (Direct3D 9) core pure routines, validation,
 * fixed-function transform math, resource pools, and stateblock lifecycle
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/multimedia/d3d9.rs:
 *       Direct3D9, D3D9Device, D3dFormat sizing, D3dCaps9 SM 3.0 profile,
 *       D3dPrimitiveType vertex math, D3dMatrix transforms, pending/committed
 *       dirty-state coalescing, resource locking, Reset() releasing
 *       D3DPOOL_DEFAULT only, BeginScene/EndScene/Present state machine.
 *
 * Specification constants match Direct3D 9 SDK headers:
 *   - d3d9.h (D3D_SDK_VERSION, D3D9b_SDK_VERSION, D3DADAPTER_DEFAULT,
 *             D3DERR_* HRESULT codes)
 *   - d3d9types.h (D3DFORMAT, D3DPOOL, D3DUSAGE_*, D3DPRIMITIVETYPE,
 *                  D3DFVF_*, D3DCLEAR_*, D3DSBT_*, D3DRENDERSTATETYPE,
 *                  D3DTEXTURESTAGESTATETYPE, D3DSAMPLERSTATETYPE,
 *                  D3DTRANSFORMSTATETYPE, D3DDEVTYPE, D3DRESOURCETYPE)
 *   - d3d9caps.h (D3DCAPS9 limits and shader version tokens)
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- HRESULT status codes (winerror.h / d3d9.h) ---- */

#define S_OK                       0x00000000u
#define S_FALSE                    0x00000001u
#define E_OUTOFMEMORY              0x8007000Eu
#define E_INVALIDARG               0x80070057u
#define D3DERR_WRONGTEXTUREFORMAT  0x88760818u
#define D3DERR_OUTOFVIDEOMEMORY    0x8876017Cu
#define D3DERR_DEVICELOST          0x88760868u
#define D3DERR_DEVICENOTRESET      0x88760869u
#define D3DERR_NOTAVAILABLE        0x8876086Au
#define D3DERR_INVALIDDEVICE       0x8876086Bu
#define D3DERR_INVALIDCALL         0x8876086Cu
#define D3DERR_DRIVERINTERNALERROR 0x88760827u
#define D3DERR_WASSTILLDRAWING     0x8876021Cu
#define D3DERR_MOREDATA            0x88760865u

/* ---- SDK constants and limits ---- */

#define D3D_SDK_VERSION            32u
#define D3D9b_SDK_VERSION          31u
#define D3DADAPTER_DEFAULT         0u

#define D3D9_MAX_TEXTURE_STAGES    8u
#define D3D9_MAX_STREAMS           16u
#define D3D9_MAX_SIMULTANEOUS_RTS  4u
#define D3D9_MAX_CLIP_PLANES       6u
#define D3D9_MAX_ACTIVE_LIGHTS     8u
#define D3D9_MAX_TEXTURE_DIM       4096u
#define D3D9_MAX_TEXTURE_REPEAT    8192u
#define D3D9_MAX_ANISOTROPY        16u
#define D3D9_MAX_STREAM_STRIDE     255u
#define D3D9_MAX_PRIMITIVE_COUNT   1048575u
#define D3D9_MAX_VERTEX_INDEX      1048575u
#define D3D9_VS_VERSION_3_0        0xFFFE0300u
#define D3D9_PS_VERSION_3_0        0xFFFF0300u

/* Compact tracked state tables inside each device. */
#define TRACKED_RENDER_STATES      210u
#define TRACKED_TSS_STATES         33u
#define TRACKED_SAMPLER_STATES     14u
#define TRACKED_TRANSFORMS         14u

/* Static pool sizes. */
#define MAX_DEVICES                4u
#define MAX_VERTEX_BUFFERS         64u
#define MAX_INDEX_BUFFERS          64u
#define MAX_TEXTURES               64u
#define MAX_SURFACES               64u
#define MAX_STATEBLOCKS            16u
#define MAX_SCRATCH_MATS           8u

/* ---- D3DFORMAT (d3d9types.h) ---- */

#define D3DFMT_UNKNOWN             0u
#define D3DFMT_R8G8B8              20u
#define D3DFMT_A8R8G8B8            21u
#define D3DFMT_X8R8G8B8            22u
#define D3DFMT_R5G6B5              23u
#define D3DFMT_X1R5G5B5            24u
#define D3DFMT_A1R5G5B5            25u
#define D3DFMT_A4R4G4B4            26u
#define D3DFMT_R3G3B2              27u
#define D3DFMT_A8                  28u
#define D3DFMT_A8R3G3B2            29u
#define D3DFMT_X4R4G4B4            30u
#define D3DFMT_A2B10G10R10         31u
#define D3DFMT_A8B8G8R8            32u
#define D3DFMT_X8B8G8R8            33u
#define D3DFMT_G16R16              34u
#define D3DFMT_A2R10G10B10         35u
#define D3DFMT_A16B16G16R16        36u
#define D3DFMT_A8P8                40u
#define D3DFMT_P8                  41u
#define D3DFMT_L8                  50u
#define D3DFMT_A8L8                51u
#define D3DFMT_A4L4                52u
#define D3DFMT_V8U8                60u
#define D3DFMT_L6V5U5              61u
#define D3DFMT_X8L8V8U8            62u
#define D3DFMT_Q8W8V8U8            63u
#define D3DFMT_V16U16              64u
#define D3DFMT_A2W10V10U10         67u
#define D3DFMT_D16_LOCKABLE        70u
#define D3DFMT_D32                 71u
#define D3DFMT_D15S1               73u
#define D3DFMT_D24S8               75u
#define D3DFMT_D24X8               77u
#define D3DFMT_D24X4S4             79u
#define D3DFMT_D16                 80u
#define D3DFMT_L16                 81u
#define D3DFMT_D32F_LOCKABLE       82u
#define D3DFMT_D24FS8              83u
#define D3DFMT_VERTEXDATA          100u
#define D3DFMT_INDEX16             101u
#define D3DFMT_INDEX32             102u
#define D3DFMT_Q16W16V16U16        110u
#define D3DFMT_R16F                111u
#define D3DFMT_G16R16F             112u
#define D3DFMT_A16B16G16R16F       113u
#define D3DFMT_R32F                114u
#define D3DFMT_G32R32F             115u
#define D3DFMT_A32B32G32R32F       116u

#define MAKEFOURCC_U32(a, b, c, d) \
    ((uint32_t)(uint8_t)(a) | \
     ((uint32_t)(uint8_t)(b) << 8) | \
     ((uint32_t)(uint8_t)(c) << 16) | \
     ((uint32_t)(uint8_t)(d) << 24))

#define D3DFMT_UYVY                MAKEFOURCC_U32('U', 'Y', 'V', 'Y')
#define D3DFMT_YUY2                MAKEFOURCC_U32('Y', 'U', 'Y', '2')
#define D3DFMT_DXT1                MAKEFOURCC_U32('D', 'X', 'T', '1')
#define D3DFMT_DXT2                MAKEFOURCC_U32('D', 'X', 'T', '2')
#define D3DFMT_DXT3                MAKEFOURCC_U32('D', 'X', 'T', '3')
#define D3DFMT_DXT4                MAKEFOURCC_U32('D', 'X', 'T', '4')
#define D3DFMT_DXT5                MAKEFOURCC_U32('D', 'X', 'T', '5')

/* ---- D3DPOOL ---- */

#define D3DPOOL_DEFAULT            0u
#define D3DPOOL_MANAGED            1u
#define D3DPOOL_SYSTEMMEM          2u
#define D3DPOOL_SCRATCH            3u

/* ---- D3DRESOURCETYPE ---- */

#define D3DRTYPE_SURFACE           1u
#define D3DRTYPE_VOLUME            2u
#define D3DRTYPE_TEXTURE           3u
#define D3DRTYPE_VOLUMETEXTURE     4u
#define D3DRTYPE_CUBETEXTURE       5u
#define D3DRTYPE_VERTEXBUFFER      6u
#define D3DRTYPE_INDEXBUFFER       7u

/* ---- D3DUSAGE_* ---- */

#define D3DUSAGE_RENDERTARGET      0x00000001u
#define D3DUSAGE_DEPTHSTENCIL      0x00000002u
#define D3DUSAGE_WRITEONLY         0x00000008u
#define D3DUSAGE_SOFTWAREPROCESSING 0x00000010u
#define D3DUSAGE_DONOTCLIP         0x00000020u
#define D3DUSAGE_POINTS            0x00000040u
#define D3DUSAGE_RTPATCHES         0x00000080u
#define D3DUSAGE_NPATCHES          0x00000100u
#define D3DUSAGE_DYNAMIC           0x00000200u
#define D3DUSAGE_AUTOGENMIPMAP     0x00000400u
#define D3DUSAGE_DMAP              0x00004000u
#define D3DUSAGE_QUERY_LEGACYBUMPMAP 0x00008000u
#define D3DUSAGE_QUERY_SRGBREAD    0x00010000u
#define D3DUSAGE_QUERY_FILTER      0x00020000u
#define D3DUSAGE_QUERY_SRGBWRITE   0x00040000u
#define D3DUSAGE_QUERY_POSTPIXELSHADER_BLENDING 0x00080000u
#define D3DUSAGE_QUERY_VERTEXTEXTURE 0x00100000u
#define D3DUSAGE_KNOWN_MASK \
    (D3DUSAGE_RENDERTARGET | D3DUSAGE_DEPTHSTENCIL | D3DUSAGE_WRITEONLY | \
     D3DUSAGE_SOFTWAREPROCESSING | D3DUSAGE_DONOTCLIP | D3DUSAGE_POINTS | \
     D3DUSAGE_RTPATCHES | D3DUSAGE_NPATCHES | D3DUSAGE_DYNAMIC | \
     D3DUSAGE_AUTOGENMIPMAP | D3DUSAGE_DMAP | D3DUSAGE_QUERY_LEGACYBUMPMAP | \
     D3DUSAGE_QUERY_SRGBREAD | D3DUSAGE_QUERY_FILTER | D3DUSAGE_QUERY_SRGBWRITE | \
     D3DUSAGE_QUERY_POSTPIXELSHADER_BLENDING | D3DUSAGE_QUERY_VERTEXTEXTURE)

/* ---- D3DCLEAR_* ---- */

#define D3DCLEAR_TARGET            0x00000001u
#define D3DCLEAR_ZBUFFER           0x00000002u
#define D3DCLEAR_STENCIL           0x00000004u

/* ---- D3DPRIMITIVETYPE ---- */

#define D3DPT_POINTLIST            1u
#define D3DPT_LINELIST             2u
#define D3DPT_LINESTRIP            3u
#define D3DPT_TRIANGLELIST         4u
#define D3DPT_TRIANGLESTRIP        5u
#define D3DPT_TRIANGLEFAN          6u

/* ---- D3DSTATEBLOCKTYPE ---- */

#define D3DSBT_ALL                 1u
#define D3DSBT_PIXELSTATE          2u
#define D3DSBT_VERTEXSTATE         3u

/* ---- D3DFVF_* ---- */

#define D3DFVF_POSITION_MASK       0x400Eu
#define D3DFVF_XYZ                 0x0002u
#define D3DFVF_XYZRHW              0x0004u
#define D3DFVF_XYZB1               0x0006u
#define D3DFVF_XYZB2               0x0008u
#define D3DFVF_XYZB3               0x000Au
#define D3DFVF_XYZB4               0x000Cu
#define D3DFVF_XYZB5               0x000Eu
#define D3DFVF_XYZW                0x4002u
#define D3DFVF_NORMAL              0x0010u
#define D3DFVF_PSIZE               0x0020u
#define D3DFVF_DIFFUSE             0x0040u
#define D3DFVF_SPECULAR            0x0080u
#define D3DFVF_TEXCOUNT_MASK       0x0F00u
#define D3DFVF_TEXCOUNT_SHIFT      8u
#define D3DFVF_LASTBETA_UBYTE4     0x1000u
#define D3DFVF_LASTBETA_D3DCOLOR   0x8000u
#define D3DFVF_KNOWN_MASK          0x1FFFFu

/* FVF component ids for d3d9_fvf_component_offset. */
#define FVF_COMP_POSITION          0u
#define FVF_COMP_BLENDWEIGHT       1u
#define FVF_COMP_BLENDINDICES      2u
#define FVF_COMP_NORMAL            3u
#define FVF_COMP_PSIZE             4u
#define FVF_COMP_DIFFUSE           5u
#define FVF_COMP_SPECULAR          6u
#define FVF_COMP_TEXCOORD0         10u

/* ---- D3DTRANSFORMSTATETYPE ---- */

#define D3DTS_VIEW                 2u
#define D3DTS_PROJECTION           3u
#define D3DTS_TEXTURE0             16u
#define D3DTS_TEXTURE7             23u
#define D3DTS_WORLD                256u
#define D3DTS_WORLD1               257u
#define D3DTS_WORLD2               258u
#define D3DTS_WORLD3               259u

/* Compact transform slot indices. */
#define TSLOT_VIEW                 0u
#define TSLOT_PROJECTION           1u
#define TSLOT_WORLD0               2u
#define TSLOT_WORLD1               3u
#define TSLOT_WORLD2               4u
#define TSLOT_WORLD3               5u
#define TSLOT_TEXTURE0             6u

/* ---- Key D3DRENDERSTATETYPE values ---- */

#define D3DRS_ZENABLE              7u
#define D3DRS_FILLMODE             8u
#define D3DRS_SHADEMODE            9u
#define D3DRS_ZWRITEENABLE         14u
#define D3DRS_ALPHATESTENABLE      15u
#define D3DRS_SRCBLEND             19u
#define D3DRS_DESTBLEND            20u
#define D3DRS_CULLMODE             22u
#define D3DRS_ZFUNC                23u
#define D3DRS_ALPHAREF             24u
#define D3DRS_ALPHAFUNC            25u
#define D3DRS_DITHERENABLE         26u
#define D3DRS_ALPHABLENDENABLE     27u
#define D3DRS_FOGENABLE            28u
#define D3DRS_SPECULARENABLE       29u
#define D3DRS_FOGCOLOR             34u
#define D3DRS_FOGTABLEMODE         35u
#define D3DRS_FOGSTART             36u
#define D3DRS_FOGEND               37u
#define D3DRS_FOGDENSITY           38u
#define D3DRS_STENCILENABLE        52u
#define D3DRS_STENCILFAIL          53u
#define D3DRS_STENCILZFAIL         54u
#define D3DRS_STENCILPASS          55u
#define D3DRS_STENCILFUNC          56u
#define D3DRS_STENCILREF           57u
#define D3DRS_STENCILMASK          58u
#define D3DRS_STENCILWRITEMASK     59u
#define D3DRS_TEXTUREFACTOR        60u
#define D3DRS_LIGHTING             137u
#define D3DRS_AMBIENT              139u
#define D3DRS_COLORVERTEX          141u
#define D3DRS_NORMALIZENORMALS     143u
#define D3DRS_COLORWRITEENABLE     168u
#define D3DRS_BLENDOP              171u
#define D3DRS_SCISSORTESTENABLE    174u

/* ---- D3DTEXTURESTAGESTATETYPE ---- */

#define D3DTSS_COLOROP             1u
#define D3DTSS_COLORARG1           2u
#define D3DTSS_COLORARG2           3u
#define D3DTSS_ALPHAOP             4u
#define D3DTSS_ALPHAARG1           5u
#define D3DTSS_ALPHAARG2           6u
#define D3DTSS_BUMPENVMAT00        7u
#define D3DTSS_TEXCOORDINDEX       11u
#define D3DTSS_TEXTURETRANSFORMFLAGS 24u
#define D3DTSS_COLORARG0           26u
#define D3DTSS_ALPHAARG0           27u
#define D3DTSS_RESULTARG           28u
#define D3DTSS_CONSTANT            32u

/* ---- D3DSAMPLERSTATETYPE ---- */

#define D3DSAMP_ADDRESSU           1u
#define D3DSAMP_ADDRESSV           2u
#define D3DSAMP_ADDRESSW           3u
#define D3DSAMP_BORDERCOLOR        4u
#define D3DSAMP_MAGFILTER          5u
#define D3DSAMP_MINFILTER          6u
#define D3DSAMP_MIPFILTER          7u
#define D3DSAMP_MIPMAPLODBIAS      8u
#define D3DSAMP_MAXMIPLEVEL        9u
#define D3DSAMP_MAXANISOTROPY      10u
#define D3DSAMP_SRGBTEXTURE        11u
#define D3DSAMP_ELEMENTINDEX       12u
#define D3DSAMP_DMAPOFFSET         13u

/* ---- Caps field ids for d3d9_get_caps_value ---- */

#define CAPS_MAX_TEXTURE_WIDTH        0u
#define CAPS_MAX_TEXTURE_HEIGHT       1u
#define CAPS_MAX_TEXTURE_REPEAT       2u
#define CAPS_MAX_ANISOTROPY           3u
#define CAPS_MAX_ACTIVE_LIGHTS        4u
#define CAPS_MAX_USER_CLIP_PLANES     5u
#define CAPS_MAX_VERTEX_BLEND_MATS    6u
#define CAPS_MAX_SIMUL_TEXTURES       7u
#define CAPS_MAX_TEX_BLEND_STAGES     8u
#define CAPS_MAX_STREAMS              9u
#define CAPS_MAX_STREAM_STRIDE        10u
#define CAPS_MAX_PRIMITIVE_COUNT      11u
#define CAPS_MAX_VERTEX_INDEX         12u
#define CAPS_VERTEX_SHADER_VERSION    13u
#define CAPS_PIXEL_SHADER_VERSION     14u
#define CAPS_NUM_SIMUL_RTS            15u

/* ---- Device stats field ids ---- */

#define STAT_FRAME_INDEX              0u
#define STAT_DRAW_CALLS               1u
#define STAT_PRIMITIVES_SUBMITTED     2u
#define STAT_STATE_CHANGES_RECORDED   3u
#define STAT_STATE_CHANGES_ELIDED     4u
#define STAT_CLEAR_COUNT              5u
#define STAT_LAST_ERROR               6u

/* ---- Small freestanding helpers (no libc/libm imports) ---- */

/* Hidden symbols satisfy clang -O2 struct-copy lowering without exporting them. */
__attribute__((visibility("hidden")))
void *memcpy(void *dst, const void *src, __SIZE_TYPE__ n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (__SIZE_TYPE__ i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

__attribute__((visibility("hidden")))
void *memset(void *dst, int val, __SIZE_TYPE__ n) {
    uint8_t *d = (uint8_t *)dst;
    uint8_t b = (uint8_t)val;
    for (__SIZE_TYPE__ i = 0; i < n; i++) {
        d[i] = b;
    }
    return dst;
}

static void mem_zero(void *dst, uint32_t bytes) {
    memset(dst, 0, bytes);
}

static void mem_copy(void *dst, const void *src, uint32_t bytes) {
    memcpy(dst, src, bytes);
}

static int32_t mem_eq_f32x16(const float *a, const float *b) {
    for (uint32_t i = 0; i < 16u; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static uint32_t u32_max(uint32_t a, uint32_t b) {
    return a > b ? a : b;
}

static uint32_t u32_ilog2(uint32_t v) {
    uint32_t r = 0u;
    while (v > 1u) {
        v >>= 1;
        r++;
    }
    return r;
}

static uint32_t sat_mul_u32(uint32_t a, uint32_t b) {
    uint64_t r = (uint64_t)a * (uint64_t)b;
    return r > 0xFFFFFFFFull ? 0xFFFFFFFFu : (uint32_t)r;
}

static uint32_t sat_add_u32(uint32_t a, uint32_t b) {
    uint64_t r = (uint64_t)a + (uint64_t)b;
    return r > 0xFFFFFFFFull ? 0xFFFFFFFFu : (uint32_t)r;
}

/* Freestanding float sqrt/sin/cos/tan for fixed-function matrix helpers. */
static float ff_fabs(float x) {
    return x < 0.0f ? -x : x;
}

static float ff_sqrt(float x) {
    if (x <= 0.0f) {
        return 0.0f;
    }
    float g = x;
    if (g < 1.0f) {
        g = 1.0f;
    }
    for (int i = 0; i < 20; i++) {
        g = 0.5f * (g + x / g);
    }
    return g;
}

static float ff_wrap_pi(float x) {
    const float pi = 3.14159265358979323846f;
    const float two_pi = 6.28318530717958647692f;
    while (x > pi) {
        x -= two_pi;
    }
    while (x < -pi) {
        x += two_pi;
    }
    return x;
}

static float ff_sin(float x) {
    const float pi = 3.14159265358979323846f;
    const float half_pi = 1.57079632679489661923f;
    x = ff_wrap_pi(x);
    if (x > half_pi) {
        x = pi - x;
    } else if (x < -half_pi) {
        x = -pi - x;
    }
    float x2 = x * x;
    /* Degree-9 Taylor polynomial is accurate to ~1e-7 on [-pi/2, pi/2]. */
    return x * (1.0f - x2 * (1.0f / 6.0f - x2 * (1.0f / 120.0f -
           x2 * (1.0f / 5040.0f - x2 * (1.0f / 362880.0f)))));
}

static float ff_cos(float x) {
    return ff_sin(x + 1.57079632679489661923f);
}

static float ff_tan(float x) {
    float c = ff_cos(x);
    if (ff_fabs(c) < 1e-7f) {
        return c < 0.0f ? -1e7f : 1e7f;
    }
    return ff_sin(x) / c;
}

/* ---- Internal state structs ---- */

typedef struct {
    uint32_t x;
    uint32_t y;
    uint32_t width;
    uint32_t height;
    float min_z;
    float max_z;
} D3d9Viewport;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} D3d9Rect;

typedef struct {
    uint32_t vb_handle;
    uint32_t offset_bytes;
    uint32_t stride;
} D3d9StreamSource;

typedef struct {
    D3d9Viewport viewport;
    D3d9Rect scissor;
    float transforms[TRACKED_TRANSFORMS][16];
    uint32_t render_states[TRACKED_RENDER_STATES];
    uint32_t textures[D3D9_MAX_TEXTURE_STAGES];
    uint32_t tss[D3D9_MAX_TEXTURE_STAGES][TRACKED_TSS_STATES];
    uint32_t samplers[D3D9_MAX_TEXTURE_STAGES][TRACKED_SAMPLER_STATES];
    uint32_t fvf;
    D3d9StreamSource streams[D3D9_MAX_STREAMS];
    uint32_t indices_handle;
} D3d9PipelineState;

typedef struct {
    uint8_t active;
    uint8_t in_scene;
    uint8_t device_lost;
    uint8_t windowed;
    uint32_t adapter;
    uint32_t back_width;
    uint32_t back_height;
    uint32_t back_format;
    uint8_t auto_ds;
    uint32_t ds_format;
    uint32_t frame_index;
    uint32_t draw_calls;
    uint32_t primitives_submitted;
    uint32_t state_changes_recorded;
    uint32_t state_changes_elided;
    uint32_t clear_count;
    uint32_t last_error;
    D3d9PipelineState pending;
    D3d9PipelineState committed;
} D3d9Device;

typedef struct {
    uint8_t active;
    uint8_t locked;
    uint16_t pad;
    uint32_t dev_id;
    uint32_t length;
    uint32_t usage;
    uint32_t fvf;
    uint32_t pool;
    uint32_t lock_offset;
    uint32_t lock_size;
} D3d9VertexBuffer;

typedef struct {
    uint8_t active;
    uint8_t locked;
    uint16_t pad;
    uint32_t dev_id;
    uint32_t length;
    uint32_t usage;
    uint32_t format;
    uint32_t pool;
    uint32_t lock_offset;
    uint32_t lock_size;
} D3d9IndexBuffer;

typedef struct {
    uint8_t active;
    uint8_t pad[3];
    uint32_t dev_id;
    uint32_t width;
    uint32_t height;
    uint32_t levels;
    uint32_t usage;
    uint32_t format;
    uint32_t pool;
    uint32_t locked_mask;
} D3d9Texture;

typedef struct {
    uint8_t active;
    uint8_t locked;
    uint16_t pad;
    uint32_t dev_id;
    uint32_t width;
    uint32_t height;
    uint32_t usage;
    uint32_t format;
    uint32_t pool;
    uint32_t byte_size;
    uint32_t pitch;
} D3d9Surface;

typedef struct {
    uint8_t active;
    uint8_t captured;
    uint16_t pad;
    uint32_t dev_id;
    uint32_t type;
    D3d9PipelineState snapshot;
} D3d9StateBlock;

static D3d9Device g_devices[MAX_DEVICES];
static D3d9VertexBuffer g_vbs[MAX_VERTEX_BUFFERS];
static D3d9IndexBuffer g_ibs[MAX_INDEX_BUFFERS];
static D3d9Texture g_textures[MAX_TEXTURES];
static D3d9Surface g_surfaces[MAX_SURFACES];
static D3d9StateBlock g_stateblocks[MAX_STATEBLOCKS];
static float g_scratch_mats[MAX_SCRATCH_MATS][16];

/* ---- Matrix helpers (static internal) ---- */

static void mat4_set_identity(float *out) {
    mem_zero(out, 16u * sizeof(float));
    out[0] = 1.0f;
    out[5] = 1.0f;
    out[10] = 1.0f;
    out[15] = 1.0f;
}

static void mat4_mul_internal(float *out, const float *a, const float *b) {
    float tmp[16];
    for (uint32_t r = 0u; r < 4u; r++) {
        for (uint32_t c = 0u; c < 4u; c++) {
            tmp[r * 4u + c] =
                a[r * 4u + 0u] * b[0u * 4u + c] +
                a[r * 4u + 1u] * b[1u * 4u + c] +
                a[r * 4u + 2u] * b[2u * 4u + c] +
                a[r * 4u + 3u] * b[3u * 4u + c];
        }
    }
    mem_copy(out, tmp, sizeof(tmp));
}

static void init_pipeline_state(D3d9PipelineState *s, uint32_t w, uint32_t h, uint32_t auto_ds) {
    mem_zero(s, sizeof(*s));
    s->viewport.x = 0u;
    s->viewport.y = 0u;
    s->viewport.width = w;
    s->viewport.height = h;
    s->viewport.min_z = 0.0f;
    s->viewport.max_z = 1.0f;

    s->scissor.left = 0;
    s->scissor.top = 0;
    s->scissor.right = (int32_t)w;
    s->scissor.bottom = (int32_t)h;

    for (uint32_t i = 0u; i < TRACKED_TRANSFORMS; i++) {
        mat4_set_identity(s->transforms[i]);
    }

    s->render_states[D3DRS_ZENABLE] = auto_ds ? 1u : 0u;
    s->render_states[D3DRS_FILLMODE] = 3u;     /* D3DFILL_SOLID */
    s->render_states[D3DRS_SHADEMODE] = 2u;    /* D3DSHADE_GOURAUD */
    s->render_states[D3DRS_ZWRITEENABLE] = 1u;
    s->render_states[D3DRS_CULLMODE] = 3u;     /* D3DCULL_CCW */
    s->render_states[D3DRS_ZFUNC] = 4u;        /* D3DCMP_LESSEQUAL */
    s->render_states[D3DRS_SRCBLEND] = 2u;     /* D3DBLEND_ONE */
    s->render_states[D3DRS_DESTBLEND] = 1u;    /* D3DBLEND_ZERO */
    s->render_states[D3DRS_LIGHTING] = 1u;
    s->render_states[D3DRS_COLORWRITEENABLE] = 0xFu;
    s->render_states[D3DRS_BLENDOP] = 1u;      /* D3DBLENDOP_ADD */
    s->render_states[D3DRS_STENCILMASK] = 0xFFFFFFFFu;
    s->render_states[D3DRS_STENCILWRITEMASK] = 0xFFFFFFFFu;

    /* Stage 0 defaults to MODULATE(TEXTURE, CURRENT); stages 1..7 DISABLE. */
    s->tss[0][D3DTSS_COLOROP] = 4u;   /* D3DTOP_MODULATE */
    s->tss[0][D3DTSS_COLORARG1] = 2u; /* D3DTA_TEXTURE */
    s->tss[0][D3DTSS_COLORARG2] = 1u; /* D3DTA_CURRENT */
    s->tss[0][D3DTSS_ALPHAOP] = 2u;   /* D3DTOP_SELECTARG1 */
    s->tss[0][D3DTSS_ALPHAARG1] = 2u;
    s->tss[0][D3DTSS_ALPHAARG2] = 1u;
    for (uint32_t st = 1u; st < D3D9_MAX_TEXTURE_STAGES; st++) {
        s->tss[st][D3DTSS_COLOROP] = 1u; /* D3DTOP_DISABLE */
        s->tss[st][D3DTSS_ALPHAOP] = 1u;
    }

    for (uint32_t st = 0u; st < D3D9_MAX_TEXTURE_STAGES; st++) {
        s->samplers[st][D3DSAMP_ADDRESSU] = 1u; /* D3DTADDRESS_WRAP */
        s->samplers[st][D3DSAMP_ADDRESSV] = 1u;
        s->samplers[st][D3DSAMP_ADDRESSW] = 1u;
        s->samplers[st][D3DSAMP_MAGFILTER] = 1u; /* D3DTEXF_POINT */
        s->samplers[st][D3DSAMP_MINFILTER] = 1u;
        s->samplers[st][D3DSAMP_MIPFILTER] = 0u; /* D3DTEXF_NONE */
        s->samplers[st][D3DSAMP_MAXANISOTROPY] = 1u;
    }
}

static int32_t transform_to_slot(uint32_t state) {
    if (state == D3DTS_VIEW) {
        return (int32_t)TSLOT_VIEW;
    }
    if (state == D3DTS_PROJECTION) {
        return (int32_t)TSLOT_PROJECTION;
    }
    if (state >= D3DTS_WORLD && state <= D3DTS_WORLD3) {
        return (int32_t)(TSLOT_WORLD0 + (state - D3DTS_WORLD));
    }
    if (state >= D3DTS_TEXTURE0 && state <= D3DTS_TEXTURE7) {
        return (int32_t)(TSLOT_TEXTURE0 + (state - D3DTS_TEXTURE0));
    }
    return -1;
}

static uint32_t is_pixel_render_state(uint32_t rs) {
    switch (rs) {
        case D3DRS_ZENABLE:
        case D3DRS_FILLMODE:
        case D3DRS_SHADEMODE:
        case D3DRS_ZWRITEENABLE:
        case D3DRS_ALPHATESTENABLE:
        case D3DRS_SRCBLEND:
        case D3DRS_DESTBLEND:
        case D3DRS_ZFUNC:
        case D3DRS_ALPHAREF:
        case D3DRS_ALPHAFUNC:
        case D3DRS_DITHERENABLE:
        case D3DRS_ALPHABLENDENABLE:
        case D3DRS_STENCILENABLE:
        case D3DRS_STENCILFAIL:
        case D3DRS_STENCILZFAIL:
        case D3DRS_STENCILPASS:
        case D3DRS_STENCILFUNC:
        case D3DRS_STENCILREF:
        case D3DRS_STENCILMASK:
        case D3DRS_STENCILWRITEMASK:
        case D3DRS_TEXTUREFACTOR:
        case D3DRS_COLORWRITEENABLE:
        case D3DRS_BLENDOP:
        case D3DRS_SCISSORTESTENABLE:
            return 1u;
        default:
            return 0u;
    }
}

static D3d9Device *get_dev(uint32_t handle) {
    if (handle == 0u || handle > MAX_DEVICES) {
        return (D3d9Device *)0;
    }
    D3d9Device *d = &g_devices[handle - 1u];
    return d->active ? d : (D3d9Device *)0;
}

static D3d9VertexBuffer *get_vb(uint32_t handle) {
    if (handle == 0u || handle > MAX_VERTEX_BUFFERS) {
        return (D3d9VertexBuffer *)0;
    }
    D3d9VertexBuffer *vb = &g_vbs[handle - 1u];
    return vb->active ? vb : (D3d9VertexBuffer *)0;
}

static D3d9IndexBuffer *get_ib(uint32_t handle) {
    if (handle == 0u || handle > MAX_INDEX_BUFFERS) {
        return (D3d9IndexBuffer *)0;
    }
    D3d9IndexBuffer *ib = &g_ibs[handle - 1u];
    return ib->active ? ib : (D3d9IndexBuffer *)0;
}

static D3d9Texture *get_tex(uint32_t handle) {
    if (handle == 0u || handle > MAX_TEXTURES) {
        return (D3d9Texture *)0;
    }
    D3d9Texture *t = &g_textures[handle - 1u];
    return t->active ? t : (D3d9Texture *)0;
}

static D3d9Surface *get_surf(uint32_t handle) {
    if (handle == 0u || handle > MAX_SURFACES) {
        return (D3d9Surface *)0;
    }
    D3d9Surface *s = &g_surfaces[handle - 1u];
    return s->active ? s : (D3d9Surface *)0;
}

static D3d9StateBlock *get_sb(uint32_t handle) {
    if (handle == 0u || handle > MAX_STATEBLOCKS) {
        return (D3d9StateBlock *)0;
    }
    D3d9StateBlock *sb = &g_stateblocks[handle - 1u];
    return sb->active ? sb : (D3d9StateBlock *)0;
}

static void flush_dirty_state(D3d9Device *d) {
    D3d9PipelineState *p = &d->pending;
    D3d9PipelineState *c = &d->committed;

    if (p->viewport.x != c->viewport.x ||
        p->viewport.y != c->viewport.y ||
        p->viewport.width != c->viewport.width ||
        p->viewport.height != c->viewport.height ||
        p->viewport.min_z != c->viewport.min_z ||
        p->viewport.max_z != c->viewport.max_z) {
        c->viewport = p->viewport;
        d->state_changes_recorded++;
    }
    if (p->scissor.left != c->scissor.left ||
        p->scissor.top != c->scissor.top ||
        p->scissor.right != c->scissor.right ||
        p->scissor.bottom != c->scissor.bottom) {
        c->scissor = p->scissor;
        d->state_changes_recorded++;
    }
    for (uint32_t i = 0u; i < TRACKED_TRANSFORMS; i++) {
        if (!mem_eq_f32x16(p->transforms[i], c->transforms[i])) {
            mem_copy(c->transforms[i], p->transforms[i], 16u * sizeof(float));
            d->state_changes_recorded++;
        }
    }
    for (uint32_t i = 0u; i < TRACKED_RENDER_STATES; i++) {
        if (p->render_states[i] != c->render_states[i]) {
            c->render_states[i] = p->render_states[i];
            d->state_changes_recorded++;
        }
    }
    for (uint32_t st = 0u; st < D3D9_MAX_TEXTURE_STAGES; st++) {
        if (p->textures[st] != c->textures[st]) {
            c->textures[st] = p->textures[st];
            d->state_changes_recorded++;
        }
        for (uint32_t i = 0u; i < TRACKED_TSS_STATES; i++) {
            if (p->tss[st][i] != c->tss[st][i]) {
                c->tss[st][i] = p->tss[st][i];
                d->state_changes_recorded++;
            }
        }
        for (uint32_t i = 0u; i < TRACKED_SAMPLER_STATES; i++) {
            if (p->samplers[st][i] != c->samplers[st][i]) {
                c->samplers[st][i] = p->samplers[st][i];
                d->state_changes_recorded++;
            }
        }
    }
    if (p->fvf != c->fvf) {
        c->fvf = p->fvf;
        d->state_changes_recorded++;
    }
    for (uint32_t s = 0u; s < D3D9_MAX_STREAMS; s++) {
        if (p->streams[s].vb_handle != c->streams[s].vb_handle ||
            p->streams[s].offset_bytes != c->streams[s].offset_bytes ||
            p->streams[s].stride != c->streams[s].stride) {
            c->streams[s] = p->streams[s];
            d->state_changes_recorded++;
        }
    }
    if (p->indices_handle != c->indices_handle) {
        c->indices_handle = p->indices_handle;
        d->state_changes_recorded++;
    }
}

/* ---- Exported SDK / format helpers ---- */

WASM_EXPORT uint32_t d3d9_get_sdk_version(void) {
    return D3D_SDK_VERSION;
}

WASM_EXPORT uint32_t d3d9_make_fourcc(uint8_t a, uint8_t b, uint8_t c, uint8_t d) {
    return MAKEFOURCC_U32(a, b, c, d);
}

WASM_EXPORT uint32_t d3d9_format_is_compressed(uint32_t fmt) {
    return (fmt == D3DFMT_DXT1 || fmt == D3DFMT_DXT2 || fmt == D3DFMT_DXT3 ||
            fmt == D3DFMT_DXT4 || fmt == D3DFMT_DXT5) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d9_format_is_depth(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_D16_LOCKABLE:
        case D3DFMT_D32:
        case D3DFMT_D15S1:
        case D3DFMT_D24S8:
        case D3DFMT_D24X8:
        case D3DFMT_D24X4S4:
        case D3DFMT_D16:
        case D3DFMT_D32F_LOCKABLE:
        case D3DFMT_D24FS8:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_format_is_index(uint32_t fmt) {
    return (fmt == D3DFMT_INDEX16 || fmt == D3DFMT_INDEX32) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d9_format_is_float(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_R16F:
        case D3DFMT_G16R16F:
        case D3DFMT_A16B16G16R16F:
        case D3DFMT_R32F:
        case D3DFMT_G32R32F:
        case D3DFMT_A32B32G32R32F:
        case D3DFMT_D32F_LOCKABLE:
        case D3DFMT_D24FS8:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_format_has_alpha(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_A8R8G8B8:
        case D3DFMT_A1R5G5B5:
        case D3DFMT_A4R4G4B4:
        case D3DFMT_A8:
        case D3DFMT_A8R3G3B2:
        case D3DFMT_A2B10G10R10:
        case D3DFMT_A8B8G8R8:
        case D3DFMT_A2R10G10B10:
        case D3DFMT_A16B16G16R16:
        case D3DFMT_A8P8:
        case D3DFMT_A8L8:
        case D3DFMT_A4L4:
        case D3DFMT_A2W10V10U10:
        case D3DFMT_A16B16G16R16F:
        case D3DFMT_A32B32G32R32F:
        case D3DFMT_DXT1:
        case D3DFMT_DXT2:
        case D3DFMT_DXT3:
        case D3DFMT_DXT4:
        case D3DFMT_DXT5:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_format_bytes_per_pixel(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_R3G3B2:
        case D3DFMT_A8:
        case D3DFMT_P8:
        case D3DFMT_L8:
        case D3DFMT_A4L4:
            return 1u;
        case D3DFMT_R5G6B5:
        case D3DFMT_X1R5G5B5:
        case D3DFMT_A1R5G5B5:
        case D3DFMT_A4R4G4B4:
        case D3DFMT_A8R3G3B2:
        case D3DFMT_X4R4G4B4:
        case D3DFMT_A8P8:
        case D3DFMT_A8L8:
        case D3DFMT_V8U8:
        case D3DFMT_L6V5U5:
        case D3DFMT_D16_LOCKABLE:
        case D3DFMT_D15S1:
        case D3DFMT_D16:
        case D3DFMT_L16:
        case D3DFMT_INDEX16:
        case D3DFMT_R16F:
            return 2u;
        case D3DFMT_R8G8B8:
            return 3u;
        case D3DFMT_A8R8G8B8:
        case D3DFMT_X8R8G8B8:
        case D3DFMT_A2B10G10R10:
        case D3DFMT_A8B8G8R8:
        case D3DFMT_X8B8G8R8:
        case D3DFMT_G16R16:
        case D3DFMT_A2R10G10B10:
        case D3DFMT_X8L8V8U8:
        case D3DFMT_Q8W8V8U8:
        case D3DFMT_V16U16:
        case D3DFMT_A2W10V10U10:
        case D3DFMT_D32:
        case D3DFMT_D24S8:
        case D3DFMT_D24X8:
        case D3DFMT_D24X4S4:
        case D3DFMT_D32F_LOCKABLE:
        case D3DFMT_D24FS8:
        case D3DFMT_INDEX32:
        case D3DFMT_G16R16F:
        case D3DFMT_R32F:
            return 4u;
        case D3DFMT_A16B16G16R16:
        case D3DFMT_Q16W16V16U16:
        case D3DFMT_A16B16G16R16F:
        case D3DFMT_G32R32F:
            return 8u;
        case D3DFMT_A32B32G32R32F:
            return 16u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_format_block_bytes(uint32_t fmt) {
    if (fmt == D3DFMT_DXT1) {
        return 8u;
    }
    if (fmt == D3DFMT_DXT2 || fmt == D3DFMT_DXT3 ||
        fmt == D3DFMT_DXT4 || fmt == D3DFMT_DXT5) {
        return 16u;
    }
    if (fmt == D3DFMT_UYVY || fmt == D3DFMT_YUY2) {
        return 4u;
    }
    return d3d9_format_bytes_per_pixel(fmt);
}

WASM_EXPORT uint32_t d3d9_format_bits_per_pixel(uint32_t fmt) {
    if (fmt == D3DFMT_DXT1) {
        return 4u;
    }
    if (fmt == D3DFMT_DXT2 || fmt == D3DFMT_DXT3 ||
        fmt == D3DFMT_DXT4 || fmt == D3DFMT_DXT5) {
        return 8u;
    }
    if (fmt == D3DFMT_UYVY || fmt == D3DFMT_YUY2) {
        return 16u;
    }
    return d3d9_format_bytes_per_pixel(fmt) * 8u;
}

WASM_EXPORT uint32_t d3d9_format_is_valid(uint32_t fmt) {
    if (fmt == D3DFMT_VERTEXDATA) {
        return 1u;
    }
    return d3d9_format_block_bytes(fmt) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d9_format_row_pitch(uint32_t fmt, uint32_t width) {
    if (width == 0u) {
        return 0u;
    }
    if (d3d9_format_is_compressed(fmt)) {
        uint32_t blocks_x = (width + 3u) / 4u;
        uint32_t blk_bytes = d3d9_format_block_bytes(fmt);
        uint64_t pitch = (uint64_t)blocks_x * (uint64_t)blk_bytes;
        return pitch > 0xFFFFFFFFull ? 0u : (uint32_t)pitch;
    }
    if (fmt == D3DFMT_UYVY || fmt == D3DFMT_YUY2) {
        uint32_t pairs = (width + 1u) / 2u;
        uint64_t pitch = (uint64_t)pairs * 4ull;
        return pitch > 0xFFFFFFFFull ? 0u : (uint32_t)pitch;
    }
    uint32_t bpp = d3d9_format_bytes_per_pixel(fmt);
    if (bpp == 0u) {
        return 0u;
    }
    uint64_t pitch = (uint64_t)width * (uint64_t)bpp;
    return pitch > 0xFFFFFFFFull ? 0u : (uint32_t)pitch;
}

WASM_EXPORT uint32_t d3d9_format_surface_size(uint32_t fmt, uint32_t width, uint32_t height) {
    if (width == 0u || height == 0u) {
        return 0u;
    }
    uint32_t pitch = d3d9_format_row_pitch(fmt, width);
    if (pitch == 0u) {
        return 0u;
    }
    uint32_t rows = d3d9_format_is_compressed(fmt) ? ((height + 3u) / 4u) : height;
    uint64_t total = (uint64_t)pitch * (uint64_t)rows;
    return total > 0xFFFFFFFFull ? 0u : (uint32_t)total;
}

WASM_EXPORT uint32_t d3d9_format_mip_levels(uint32_t width, uint32_t height, uint32_t requested) {
    if (width == 0u || height == 0u) {
        return 0u;
    }
    uint32_t max_levels = u32_ilog2(u32_max(width, height)) + 1u;
    if (requested == 0u || requested > max_levels) {
        return max_levels;
    }
    return requested;
}

WASM_EXPORT uint32_t d3d9_format_mip_chain_size(uint32_t fmt, uint32_t width, uint32_t height, uint32_t levels) {
    uint32_t count = d3d9_format_mip_levels(width, height, levels);
    if (count == 0u) {
        return 0u;
    }
    uint64_t total = 0ull;
    uint32_t w = width;
    uint32_t h = height;
    for (uint32_t i = 0u; i < count; i++) {
        uint32_t sz = d3d9_format_surface_size(fmt, w, h);
        if (sz == 0u) {
            return 0u;
        }
        total += (uint64_t)sz;
        if (total > 0xFFFFFFFFull) {
            return 0u;
        }
        w = w > 1u ? (w >> 1) : 1u;
        h = h > 1u ? (h >> 1) : 1u;
    }
    return (uint32_t)total;
}

/* ---- D3DFVF vertex stride and offset calculator ---- */

WASM_EXPORT uint32_t d3d9_fvf_texcount(uint32_t fvf) {
    return (fvf & D3DFVF_TEXCOUNT_MASK) >> D3DFVF_TEXCOUNT_SHIFT;
}

WASM_EXPORT uint32_t d3d9_fvf_texcoord_size(uint32_t fvf, uint32_t stage) {
    if (stage >= 8u) {
        return 0u;
    }
    uint32_t code = (fvf >> (stage * 2u + 16u)) & 0x3u;
    switch (code) {
        case 0u: return 8u;  /* D3DFVF_TEXCOORDSIZE2 */
        case 1u: return 12u; /* D3DFVF_TEXCOORDSIZE3 */
        case 2u: return 16u; /* D3DFVF_TEXCOORDSIZE4 */
        case 3u: return 4u;  /* D3DFVF_TEXCOORDSIZE1 */
        default: return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_fvf_is_valid(uint32_t fvf) {
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    if (pos == 0u) {
        return 0u;
    }
    switch (pos) {
        case D3DFVF_XYZ:
        case D3DFVF_XYZRHW:
        case D3DFVF_XYZW:
        case D3DFVF_XYZB1:
        case D3DFVF_XYZB2:
        case D3DFVF_XYZB3:
        case D3DFVF_XYZB4:
        case D3DFVF_XYZB5:
            break;
        default:
            return 0u;
    }
    if (d3d9_fvf_texcount(fvf) > 8u) {
        return 0u;
    }
    if ((pos == D3DFVF_XYZRHW || pos == D3DFVF_XYZW) && (fvf & D3DFVF_NORMAL)) {
        return 0u;
    }
    return 1u;
}

static uint32_t fvf_blend_count(uint32_t pos) {
    switch (pos) {
        case D3DFVF_XYZB1: return 1u;
        case D3DFVF_XYZB2: return 2u;
        case D3DFVF_XYZB3: return 3u;
        case D3DFVF_XYZB4: return 4u;
        case D3DFVF_XYZB5: return 5u;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_fvf_vertex_size(uint32_t fvf) {
    if (!d3d9_fvf_is_valid(fvf)) {
        return 0u;
    }
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    uint32_t size = 0u;
    if (pos == D3DFVF_XYZRHW || pos == D3DFVF_XYZW) {
        size += 16u;
    } else {
        size += 12u;
    }
    size += fvf_blend_count(pos) * 4u;
    if (fvf & D3DFVF_NORMAL) {
        size += 12u;
    }
    if (fvf & D3DFVF_PSIZE) {
        size += 4u;
    }
    if (fvf & D3DFVF_DIFFUSE) {
        size += 4u;
    }
    if (fvf & D3DFVF_SPECULAR) {
        size += 4u;
    }
    uint32_t tc = d3d9_fvf_texcount(fvf);
    for (uint32_t i = 0u; i < tc; i++) {
        size += d3d9_fvf_texcoord_size(fvf, i);
    }
    return size;
}

WASM_EXPORT int32_t d3d9_fvf_component_offset(uint32_t fvf, uint32_t component_id) {
    if (!d3d9_fvf_is_valid(fvf)) {
        return -1;
    }
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    uint32_t off = 0u;
    if (component_id == FVF_COMP_POSITION) {
        return 0;
    }
    off += (pos == D3DFVF_XYZRHW || pos == D3DFVF_XYZW) ? 16u : 12u;

    uint32_t blends = fvf_blend_count(pos);
    uint32_t has_last_beta = ((fvf & D3DFVF_LASTBETA_UBYTE4) ||
                              (fvf & D3DFVF_LASTBETA_D3DCOLOR)) && blends > 0u;
    if (component_id == FVF_COMP_BLENDWEIGHT) {
        if (blends == 0u || (blends == 1u && has_last_beta)) {
            return -1;
        }
        return (int32_t)off;
    }
    if (component_id == FVF_COMP_BLENDINDICES) {
        if (!has_last_beta) {
            return -1;
        }
        return (int32_t)(off + (blends - 1u) * 4u);
    }
    off += blends * 4u;

    if (component_id == FVF_COMP_NORMAL) {
        return (fvf & D3DFVF_NORMAL) ? (int32_t)off : -1;
    }
    if (fvf & D3DFVF_NORMAL) {
        off += 12u;
    }
    if (component_id == FVF_COMP_PSIZE) {
        return (fvf & D3DFVF_PSIZE) ? (int32_t)off : -1;
    }
    if (fvf & D3DFVF_PSIZE) {
        off += 4u;
    }
    if (component_id == FVF_COMP_DIFFUSE) {
        return (fvf & D3DFVF_DIFFUSE) ? (int32_t)off : -1;
    }
    if (fvf & D3DFVF_DIFFUSE) {
        off += 4u;
    }
    if (component_id == FVF_COMP_SPECULAR) {
        return (fvf & D3DFVF_SPECULAR) ? (int32_t)off : -1;
    }
    if (fvf & D3DFVF_SPECULAR) {
        off += 4u;
    }
    uint32_t tc = d3d9_fvf_texcount(fvf);
    if (component_id >= FVF_COMP_TEXCOORD0 && component_id < FVF_COMP_TEXCOORD0 + tc) {
        uint32_t target = component_id - FVF_COMP_TEXCOORD0;
        for (uint32_t i = 0u; i < target; i++) {
            off += d3d9_fvf_texcoord_size(fvf, i);
        }
        return (int32_t)off;
    }
    return -1;
}

/* ---- Primitive math ---- */

WASM_EXPORT uint32_t d3d9_primitive_type_valid(uint32_t prim_type) {
    return (prim_type >= D3DPT_POINTLIST && prim_type <= D3DPT_TRIANGLEFAN) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d9_primitive_vertex_count(uint32_t prim_type, uint32_t prim_count) {
    if (prim_count == 0u) {
        return 0u;
    }
    switch (prim_type) {
        case D3DPT_POINTLIST:
            return prim_count;
        case D3DPT_LINELIST:
            return sat_mul_u32(prim_count, 2u);
        case D3DPT_LINESTRIP:
            return sat_add_u32(prim_count, 1u);
        case D3DPT_TRIANGLELIST:
            return sat_mul_u32(prim_count, 3u);
        case D3DPT_TRIANGLESTRIP:
        case D3DPT_TRIANGLEFAN:
            return sat_add_u32(prim_count, 2u);
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_primitive_count_from_vertices(uint32_t prim_type, uint32_t vertex_count) {
    switch (prim_type) {
        case D3DPT_POINTLIST:
            return vertex_count;
        case D3DPT_LINELIST:
            return vertex_count / 2u;
        case D3DPT_LINESTRIP:
            return vertex_count >= 2u ? vertex_count - 1u : 0u;
        case D3DPT_TRIANGLELIST:
            return vertex_count / 3u;
        case D3DPT_TRIANGLESTRIP:
        case D3DPT_TRIANGLEFAN:
            return vertex_count >= 3u ? vertex_count - 2u : 0u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_validate_draw(uint32_t prim_type, uint32_t prim_count, uint32_t max_prim) {
    if (!d3d9_primitive_type_valid(prim_type)) {
        return D3DERR_INVALIDCALL;
    }
    if (prim_count == 0u || prim_count > max_prim) {
        return D3DERR_INVALIDCALL;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_calc_subresource(uint32_t mip_level, uint32_t array_slice, uint32_t mip_levels) {
    return mip_level + array_slice * mip_levels;
}

/* ---- 4x4 fixed-function matrix helpers ---- */

WASM_EXPORT uint32_t d3d9_mat4_scratch_ptr(uint32_t index) {
    if (index >= MAX_SCRATCH_MATS) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)&g_scratch_mats[index][0];
}

WASM_EXPORT void d3d9_mat4_identity(float *out) {
    if (!out) {
        return;
    }
    mat4_set_identity(out);
}

WASM_EXPORT void d3d9_mat4_multiply(float *out, const float *a, const float *b) {
    if (!out || !a || !b) {
        return;
    }
    mat4_mul_internal(out, a, b);
}

WASM_EXPORT void d3d9_mat4_translation(float *out, float x, float y, float z) {
    if (!out) {
        return;
    }
    mat4_set_identity(out);
    out[12] = x;
    out[13] = y;
    out[14] = z;
}

WASM_EXPORT void d3d9_mat4_scaling(float *out, float sx, float sy, float sz) {
    if (!out) {
        return;
    }
    mem_zero(out, 16u * sizeof(float));
    out[0] = sx;
    out[5] = sy;
    out[10] = sz;
    out[15] = 1.0f;
}

WASM_EXPORT void d3d9_mat4_rotation_x(float *out, float angle) {
    if (!out) {
        return;
    }
    float s = ff_sin(angle);
    float c = ff_cos(angle);
    mat4_set_identity(out);
    out[5] = c;
    out[6] = s;
    out[9] = -s;
    out[10] = c;
}

WASM_EXPORT void d3d9_mat4_rotation_y(float *out, float angle) {
    if (!out) {
        return;
    }
    float s = ff_sin(angle);
    float c = ff_cos(angle);
    mat4_set_identity(out);
    out[0] = c;
    out[2] = -s;
    out[8] = s;
    out[10] = c;
}

WASM_EXPORT void d3d9_mat4_rotation_z(float *out, float angle) {
    if (!out) {
        return;
    }
    float s = ff_sin(angle);
    float c = ff_cos(angle);
    mat4_set_identity(out);
    out[0] = c;
    out[1] = s;
    out[4] = -s;
    out[5] = c;
}

WASM_EXPORT uint32_t d3d9_mat4_ortho_lh(float *out, float w, float h, float zn, float zf) {
    if (!out || w == 0.0f || h == 0.0f || zf == zn) {
        return D3DERR_INVALIDCALL;
    }
    mem_zero(out, 16u * sizeof(float));
    out[0] = 2.0f / w;
    out[5] = 2.0f / h;
    out[10] = 1.0f / (zf - zn);
    out[14] = -zn / (zf - zn);
    out[15] = 1.0f;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_mat4_perspective_fov_lh(
    float *out, float fovy, float aspect, float zn, float zf
) {
    if (!out || aspect == 0.0f || zf == zn || fovy <= 0.0f) {
        return D3DERR_INVALIDCALL;
    }
    float t = ff_tan(fovy * 0.5f);
    if (ff_fabs(t) < 1e-7f) {
        return D3DERR_INVALIDCALL;
    }
    float y_scale = 1.0f / t;
    float x_scale = y_scale / aspect;
    float q = zf / (zf - zn);
    mem_zero(out, 16u * sizeof(float));
    out[0] = x_scale;
    out[5] = y_scale;
    out[10] = q;
    out[11] = 1.0f;
    out[14] = -zn * q;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_mat4_look_at_lh(
    float *out,
    float ex, float ey, float ez,
    float ax, float ay, float az,
    float ux, float uy, float uz
) {
    if (!out) {
        return D3DERR_INVALIDCALL;
    }
    float zx = ax - ex, zy = ay - ey, zz = az - ez;
    float zlen = ff_sqrt(zx * zx + zy * zy + zz * zz);
    if (zlen < 1e-7f) {
        return D3DERR_INVALIDCALL;
    }
    zx /= zlen; zy /= zlen; zz /= zlen;

    float xx = uy * zz - uz * zy;
    float xy = uz * zx - ux * zz;
    float xz = ux * zy - uy * zx;
    float xlen = ff_sqrt(xx * xx + xy * xy + xz * xz);
    if (xlen < 1e-7f) {
        return D3DERR_INVALIDCALL;
    }
    xx /= xlen; xy /= xlen; xz /= xlen;

    float yx = zy * xz - zz * xy;
    float yy = zz * xx - zx * xz;
    float yz = zx * xy - zy * xx;

    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0.0f;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0.0f;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0.0f;
    out[12] = -(xx * ex + xy * ey + xz * ez);
    out[13] = -(yx * ex + yy * ey + yz * ez);
    out[14] = -(zx * ex + zy * ey + zz * ez);
    out[15] = 1.0f;
    return S_OK;
}

WASM_EXPORT void d3d9_mat4_transpose(float *out, const float *in) {
    if (!out || !in) {
        return;
    }
    float tmp[16];
    for (uint32_t r = 0u; r < 4u; r++) {
        for (uint32_t c = 0u; c < 4u; c++) {
            tmp[c * 4u + r] = in[r * 4u + c];
        }
    }
    mem_copy(out, tmp, sizeof(tmp));
}

WASM_EXPORT void d3d9_mat4_transform_vec4(
    float *out, const float *m, float x, float y, float z, float w
) {
    if (!out || !m) {
        return;
    }
    float rx = x * m[0] + y * m[4] + z * m[8] + w * m[12];
    float ry = x * m[1] + y * m[5] + z * m[9] + w * m[13];
    float rz = x * m[2] + y * m[6] + z * m[10] + w * m[14];
    float rw = x * m[3] + y * m[7] + z * m[11] + w * m[15];
    out[0] = rx;
    out[1] = ry;
    out[2] = rz;
    out[3] = rw;
}

/* ---- Caps and validation ---- */

WASM_EXPORT uint32_t d3d9_get_caps_value(uint32_t adapter, uint32_t field_id) {
    if (adapter != D3DADAPTER_DEFAULT) {
        return 0u;
    }
    switch (field_id) {
        case CAPS_MAX_TEXTURE_WIDTH:     return D3D9_MAX_TEXTURE_DIM;
        case CAPS_MAX_TEXTURE_HEIGHT:    return D3D9_MAX_TEXTURE_DIM;
        case CAPS_MAX_TEXTURE_REPEAT:    return D3D9_MAX_TEXTURE_REPEAT;
        case CAPS_MAX_ANISOTROPY:        return D3D9_MAX_ANISOTROPY;
        case CAPS_MAX_ACTIVE_LIGHTS:     return D3D9_MAX_ACTIVE_LIGHTS;
        case CAPS_MAX_USER_CLIP_PLANES:  return D3D9_MAX_CLIP_PLANES;
        case CAPS_MAX_VERTEX_BLEND_MATS: return 4u;
        case CAPS_MAX_SIMUL_TEXTURES:    return D3D9_MAX_TEXTURE_STAGES;
        case CAPS_MAX_TEX_BLEND_STAGES:  return D3D9_MAX_TEXTURE_STAGES;
        case CAPS_MAX_STREAMS:           return D3D9_MAX_STREAMS;
        case CAPS_MAX_STREAM_STRIDE:     return D3D9_MAX_STREAM_STRIDE;
        case CAPS_MAX_PRIMITIVE_COUNT:   return D3D9_MAX_PRIMITIVE_COUNT;
        case CAPS_MAX_VERTEX_INDEX:      return D3D9_MAX_VERTEX_INDEX;
        case CAPS_VERTEX_SHADER_VERSION: return D3D9_VS_VERSION_3_0;
        case CAPS_PIXEL_SHADER_VERSION:  return D3D9_PS_VERSION_3_0;
        case CAPS_NUM_SIMUL_RTS:         return D3D9_MAX_SIMULTANEOUS_RTS;
        default:                         return 0u;
    }
}

WASM_EXPORT uint32_t d3d9_validate_pool(uint32_t pool) {
    return pool <= D3DPOOL_SCRATCH ? S_OK : D3DERR_INVALIDCALL;
}

WASM_EXPORT uint32_t d3d9_validate_usage(uint32_t usage, uint32_t rtype) {
    if ((usage & ~D3DUSAGE_KNOWN_MASK) != 0u) {
        return D3DERR_INVALIDCALL;
    }
    if ((usage & D3DUSAGE_RENDERTARGET) && (usage & D3DUSAGE_DEPTHSTENCIL)) {
        return D3DERR_INVALIDCALL;
    }
    if (rtype == D3DRTYPE_VERTEXBUFFER || rtype == D3DRTYPE_INDEXBUFFER) {
        if (usage & (D3DUSAGE_RENDERTARGET | D3DUSAGE_DEPTHSTENCIL | D3DUSAGE_AUTOGENMIPMAP)) {
            return D3DERR_INVALIDCALL;
        }
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_validate_render_state(uint32_t state, uint32_t value) {
    if (state == 0u || state >= TRACKED_RENDER_STATES) {
        return D3DERR_INVALIDCALL;
    }
    switch (state) {
        case D3DRS_FILLMODE:
            return (value >= 1u && value <= 3u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_SHADEMODE:
            return (value >= 1u && value <= 3u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_CULLMODE:
            return (value >= 1u && value <= 3u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_ZFUNC:
        case D3DRS_ALPHAFUNC:
        case D3DRS_STENCILFUNC:
            return (value >= 1u && value <= 8u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_SRCBLEND:
        case D3DRS_DESTBLEND:
            return (value >= 1u && value <= 17u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_BLENDOP:
            return (value >= 1u && value <= 5u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_STENCILFAIL:
        case D3DRS_STENCILZFAIL:
        case D3DRS_STENCILPASS:
            return (value >= 1u && value <= 8u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_ZENABLE:
            return (value <= 2u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_ALPHAREF:
            return (value <= 255u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DRS_COLORWRITEENABLE:
            return (value <= 0xFu) ? S_OK : D3DERR_INVALIDCALL;
        default:
            return S_OK;
    }
}

WASM_EXPORT uint32_t d3d9_validate_sampler_state(uint32_t state, uint32_t value) {
    if (state == 0u || state >= TRACKED_SAMPLER_STATES) {
        return D3DERR_INVALIDCALL;
    }
    switch (state) {
        case D3DSAMP_ADDRESSU:
        case D3DSAMP_ADDRESSV:
        case D3DSAMP_ADDRESSW:
            return (value >= 1u && value <= 5u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DSAMP_MAGFILTER:
        case D3DSAMP_MINFILTER:
        case D3DSAMP_MIPFILTER:
            return (value <= 8u) ? S_OK : D3DERR_INVALIDCALL;
        case D3DSAMP_MAXANISOTROPY:
            return (value >= 1u && value <= D3D9_MAX_ANISOTROPY) ? S_OK : D3DERR_INVALIDCALL;
        case D3DSAMP_SRGBTEXTURE:
            return (value <= 1u) ? S_OK : D3DERR_INVALIDCALL;
        default:
            return S_OK;
    }
}

WASM_EXPORT uint32_t d3d9_validate_texture_stage_state(uint32_t state, uint32_t value) {
    if (state == 0u || state >= TRACKED_TSS_STATES) {
        return D3DERR_INVALIDCALL;
    }
    if (state == D3DTSS_COLOROP || state == D3DTSS_ALPHAOP) {
        return (value >= 1u && value <= 26u) ? S_OK : D3DERR_INVALIDCALL;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_validate_transform_state(uint32_t state) {
    return transform_to_slot(state) >= 0 ? S_OK : D3DERR_INVALIDCALL;
}

WASM_EXPORT uint32_t d3d9_check_device_format(uint32_t usage, uint32_t rtype, uint32_t fmt) {
    if (!d3d9_format_is_valid(fmt)) {
        return D3DERR_NOTAVAILABLE;
    }
    if (rtype == D3DRTYPE_INDEXBUFFER) {
        return d3d9_format_is_index(fmt) ? S_OK : D3DERR_NOTAVAILABLE;
    }
    if (usage & D3DUSAGE_DEPTHSTENCIL) {
        return d3d9_format_is_depth(fmt) ? S_OK : D3DERR_NOTAVAILABLE;
    }
    if (usage & D3DUSAGE_RENDERTARGET) {
        if (d3d9_format_is_compressed(fmt) || d3d9_format_is_depth(fmt)) {
            return D3DERR_NOTAVAILABLE;
        }
        return (fmt == D3DFMT_A8R8G8B8 || fmt == D3DFMT_X8R8G8B8 ||
                fmt == D3DFMT_R5G6B5 || fmt == D3DFMT_A2B10G10R10 ||
                fmt == D3DFMT_A16B16G16R16F || fmt == D3DFMT_R32F ||
                fmt == D3DFMT_G32R32F || fmt == D3DFMT_A32B32G32R32F)
            ? S_OK : D3DERR_NOTAVAILABLE;
    }
    return S_OK;
}

/* ---- Pool reset and device lifecycle ---- */

WASM_EXPORT void d3d9_reset_all(void) {
    mem_zero(g_devices, sizeof(g_devices));
    mem_zero(g_vbs, sizeof(g_vbs));
    mem_zero(g_ibs, sizeof(g_ibs));
    mem_zero(g_textures, sizeof(g_textures));
    mem_zero(g_surfaces, sizeof(g_surfaces));
    mem_zero(g_stateblocks, sizeof(g_stateblocks));
    mem_zero(g_scratch_mats, sizeof(g_scratch_mats));
}

WASM_EXPORT uint32_t d3d9_device_create(
    uint32_t adapter,
    uint32_t width,
    uint32_t height,
    uint32_t format,
    uint32_t windowed,
    uint32_t auto_ds,
    uint32_t ds_format
) {
    if (adapter != D3DADAPTER_DEFAULT || width == 0u || height == 0u) {
        return 0u;
    }
    if (!d3d9_format_is_valid(format) || d3d9_format_is_compressed(format)) {
        return 0u;
    }
    if (auto_ds && !d3d9_format_is_depth(ds_format)) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_DEVICES; i++) {
        if (!g_devices[i].active) {
            D3d9Device *d = &g_devices[i];
            mem_zero(d, sizeof(*d));
            d->active = 1u;
            d->adapter = adapter;
            d->back_width = width;
            d->back_height = height;
            d->back_format = format;
            d->windowed = windowed ? 1u : 0u;
            d->auto_ds = auto_ds ? 1u : 0u;
            d->ds_format = ds_format;
            d->last_error = S_OK;
            init_pipeline_state(&d->pending, width, height, auto_ds);
            d->committed = d->pending;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_device_destroy(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    for (uint32_t i = 0u; i < MAX_VERTEX_BUFFERS; i++) {
        if (g_vbs[i].active && g_vbs[i].dev_id == dev) {
            g_vbs[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_INDEX_BUFFERS; i++) {
        if (g_ibs[i].active && g_ibs[i].dev_id == dev) {
            g_ibs[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_TEXTURES; i++) {
        if (g_textures[i].active && g_textures[i].dev_id == dev) {
            g_textures[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_SURFACES; i++) {
        if (g_surfaces[i].active && g_surfaces[i].dev_id == dev) {
            g_surfaces[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_STATEBLOCKS; i++) {
        if (g_stateblocks[i].active && g_stateblocks[i].dev_id == dev) {
            g_stateblocks[i].active = 0u;
        }
    }
    d->active = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_reset(
    uint32_t dev, uint32_t width, uint32_t height, uint32_t format, uint32_t windowed
) {
    D3d9Device *d = get_dev(dev);
    if (!d || width == 0u || height == 0u || !d3d9_format_is_valid(format)) {
        return D3DERR_INVALIDCALL;
    }
    /* Release only D3DPOOL_DEFAULT resources; preserve MANAGED/SYSTEMMEM/SCRATCH. */
    for (uint32_t i = 0u; i < MAX_VERTEX_BUFFERS; i++) {
        if (g_vbs[i].active && g_vbs[i].dev_id == dev && g_vbs[i].pool == D3DPOOL_DEFAULT) {
            g_vbs[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_INDEX_BUFFERS; i++) {
        if (g_ibs[i].active && g_ibs[i].dev_id == dev && g_ibs[i].pool == D3DPOOL_DEFAULT) {
            g_ibs[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_TEXTURES; i++) {
        if (g_textures[i].active && g_textures[i].dev_id == dev && g_textures[i].pool == D3DPOOL_DEFAULT) {
            g_textures[i].active = 0u;
        }
    }
    for (uint32_t i = 0u; i < MAX_SURFACES; i++) {
        if (g_surfaces[i].active && g_surfaces[i].dev_id == dev && g_surfaces[i].pool == D3DPOOL_DEFAULT) {
            g_surfaces[i].active = 0u;
        }
    }
    d->back_width = width;
    d->back_height = height;
    d->back_format = format;
    d->windowed = windowed ? 1u : 0u;
    d->in_scene = 0u;
    d->device_lost = 0u;
    d->draw_calls = 0u;
    d->primitives_submitted = 0u;
    d->state_changes_recorded = 0u;
    d->state_changes_elided = 0u;
    d->clear_count = 0u;
    d->last_error = S_OK;
    init_pipeline_state(&d->pending, width, height, d->auto_ds);
    d->committed = d->pending;
    return S_OK;
}

WASM_EXPORT void d3d9_device_set_lost(uint32_t dev, uint32_t lost) {
    D3d9Device *d = get_dev(dev);
    if (d) {
        d->device_lost = lost ? 1u : 0u;
    }
}

WASM_EXPORT uint32_t d3d9_device_test_cooperative_level(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    return d->device_lost ? D3DERR_DEVICELOST : S_OK;
}

WASM_EXPORT uint32_t d3d9_device_begin_scene(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    if (d->device_lost) {
        return d->last_error = D3DERR_DEVICELOST;
    }
    if (d->in_scene) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    d->in_scene = 1u;
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_end_scene(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    if (!d || !d->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    d->in_scene = 0u;
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_in_scene(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    return (d && d->in_scene) ? 1u : 0u;
}

/* ---- Resource pools: VertexBuffer, IndexBuffer, Texture, Surface ---- */

WASM_EXPORT uint32_t d3d9_vb_create(
    uint32_t dev, uint32_t length, uint32_t usage, uint32_t fvf, uint32_t pool
) {
    if (!get_dev(dev) || length == 0u || d3d9_validate_pool(pool) != S_OK ||
        d3d9_validate_usage(usage, D3DRTYPE_VERTEXBUFFER) != S_OK) {
        return 0u;
    }
    if (fvf != 0u && !d3d9_fvf_is_valid(fvf)) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_VERTEX_BUFFERS; i++) {
        if (!g_vbs[i].active) {
            D3d9VertexBuffer *vb = &g_vbs[i];
            mem_zero(vb, sizeof(*vb));
            vb->active = 1u;
            vb->dev_id = dev;
            vb->length = length;
            vb->usage = usage;
            vb->fvf = fvf;
            vb->pool = pool;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_vb_lock(uint32_t vb_handle, uint32_t offset, uint32_t size) {
    D3d9VertexBuffer *vb = get_vb(vb_handle);
    if (!vb || vb->locked) {
        return D3DERR_INVALIDCALL;
    }
    uint32_t eff_size = (size == 0u && offset == 0u) ? vb->length : size;
    if (offset > vb->length || eff_size > vb->length - offset) {
        return D3DERR_INVALIDCALL;
    }
    vb->locked = 1u;
    vb->lock_offset = offset;
    vb->lock_size = eff_size;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_vb_unlock(uint32_t vb_handle) {
    D3d9VertexBuffer *vb = get_vb(vb_handle);
    if (!vb || !vb->locked) {
        return D3DERR_INVALIDCALL;
    }
    vb->locked = 0u;
    vb->lock_offset = 0u;
    vb->lock_size = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_vb_release(uint32_t vb_handle) {
    D3d9VertexBuffer *vb = get_vb(vb_handle);
    if (!vb) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Device *d = get_dev(vb->dev_id);
    if (d) {
        for (uint32_t s = 0u; s < D3D9_MAX_STREAMS; s++) {
            if (d->pending.streams[s].vb_handle == vb_handle) {
                d->pending.streams[s].vb_handle = 0u;
                d->pending.streams[s].offset_bytes = 0u;
                d->pending.streams[s].stride = 0u;
            }
        }
    }
    vb->active = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_vb_get_length(uint32_t vb_handle) {
    D3d9VertexBuffer *vb = get_vb(vb_handle);
    return vb ? vb->length : 0u;
}

WASM_EXPORT uint32_t d3d9_vb_is_locked(uint32_t vb_handle) {
    D3d9VertexBuffer *vb = get_vb(vb_handle);
    return (vb && vb->locked) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d9_ib_create(
    uint32_t dev, uint32_t length, uint32_t usage, uint32_t format, uint32_t pool
) {
    if (!get_dev(dev) || length == 0u || !d3d9_format_is_index(format) ||
        d3d9_validate_pool(pool) != S_OK ||
        d3d9_validate_usage(usage, D3DRTYPE_INDEXBUFFER) != S_OK) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_INDEX_BUFFERS; i++) {
        if (!g_ibs[i].active) {
            D3d9IndexBuffer *ib = &g_ibs[i];
            mem_zero(ib, sizeof(*ib));
            ib->active = 1u;
            ib->dev_id = dev;
            ib->length = length;
            ib->usage = usage;
            ib->format = format;
            ib->pool = pool;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_ib_lock(uint32_t ib_handle, uint32_t offset, uint32_t size) {
    D3d9IndexBuffer *ib = get_ib(ib_handle);
    if (!ib || ib->locked) {
        return D3DERR_INVALIDCALL;
    }
    uint32_t eff_size = (size == 0u && offset == 0u) ? ib->length : size;
    if (offset > ib->length || eff_size > ib->length - offset) {
        return D3DERR_INVALIDCALL;
    }
    ib->locked = 1u;
    ib->lock_offset = offset;
    ib->lock_size = eff_size;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_ib_unlock(uint32_t ib_handle) {
    D3d9IndexBuffer *ib = get_ib(ib_handle);
    if (!ib || !ib->locked) {
        return D3DERR_INVALIDCALL;
    }
    ib->locked = 0u;
    ib->lock_offset = 0u;
    ib->lock_size = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_ib_release(uint32_t ib_handle) {
    D3d9IndexBuffer *ib = get_ib(ib_handle);
    if (!ib) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Device *d = get_dev(ib->dev_id);
    if (d && d->pending.indices_handle == ib_handle) {
        d->pending.indices_handle = 0u;
    }
    ib->active = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_ib_get_length(uint32_t ib_handle) {
    D3d9IndexBuffer *ib = get_ib(ib_handle);
    return ib ? ib->length : 0u;
}

WASM_EXPORT uint32_t d3d9_ib_get_format(uint32_t ib_handle) {
    D3d9IndexBuffer *ib = get_ib(ib_handle);
    return ib ? ib->format : D3DFMT_UNKNOWN;
}

WASM_EXPORT uint32_t d3d9_tex_create(
    uint32_t dev, uint32_t width, uint32_t height, uint32_t levels,
    uint32_t usage, uint32_t format, uint32_t pool
) {
    if (!get_dev(dev) || width == 0u || height == 0u ||
        width > D3D9_MAX_TEXTURE_DIM || height > D3D9_MAX_TEXTURE_DIM) {
        return 0u;
    }
    if (!d3d9_format_is_valid(format) || d3d9_format_is_index(format) ||
        d3d9_validate_pool(pool) != S_OK ||
        d3d9_validate_usage(usage, D3DRTYPE_TEXTURE) != S_OK) {
        return 0u;
    }
    uint32_t mip_count = d3d9_format_mip_levels(width, height, levels);
    if (mip_count == 0u || mip_count > 32u) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_TEXTURES; i++) {
        if (!g_textures[i].active) {
            D3d9Texture *t = &g_textures[i];
            mem_zero(t, sizeof(*t));
            t->active = 1u;
            t->dev_id = dev;
            t->width = width;
            t->height = height;
            t->levels = mip_count;
            t->usage = usage;
            t->format = format;
            t->pool = pool;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_tex_lock_rect(uint32_t tex_handle, uint32_t level) {
    D3d9Texture *t = get_tex(tex_handle);
    if (!t || level >= t->levels) {
        return D3DERR_INVALIDCALL;
    }
    uint32_t bit = 1u << level;
    if (t->locked_mask & bit) {
        return D3DERR_INVALIDCALL;
    }
    t->locked_mask |= bit;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_tex_unlock_rect(uint32_t tex_handle, uint32_t level) {
    D3d9Texture *t = get_tex(tex_handle);
    if (!t || level >= t->levels) {
        return D3DERR_INVALIDCALL;
    }
    uint32_t bit = 1u << level;
    if (!(t->locked_mask & bit)) {
        return D3DERR_INVALIDCALL;
    }
    t->locked_mask &= ~bit;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_tex_release(uint32_t tex_handle) {
    D3d9Texture *t = get_tex(tex_handle);
    if (!t) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Device *d = get_dev(t->dev_id);
    if (d) {
        for (uint32_t st = 0u; st < D3D9_MAX_TEXTURE_STAGES; st++) {
            if (d->pending.textures[st] == tex_handle) {
                d->pending.textures[st] = 0u;
            }
        }
    }
    t->active = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_tex_get_level_count(uint32_t tex_handle) {
    D3d9Texture *t = get_tex(tex_handle);
    return t ? t->levels : 0u;
}

WASM_EXPORT uint32_t d3d9_tex_get_surface_size(uint32_t tex_handle, uint32_t level) {
    D3d9Texture *t = get_tex(tex_handle);
    if (!t || level >= t->levels) {
        return 0u;
    }
    uint32_t w = t->width >> level;
    uint32_t h = t->height >> level;
    if (w == 0u) {
        w = 1u;
    }
    if (h == 0u) {
        h = 1u;
    }
    return d3d9_format_surface_size(t->format, w, h);
}

WASM_EXPORT uint32_t d3d9_surface_create(
    uint32_t dev, uint32_t width, uint32_t height, uint32_t usage, uint32_t format, uint32_t pool
) {
    if (!get_dev(dev) || width == 0u || height == 0u ||
        width > D3D9_MAX_TEXTURE_DIM || height > D3D9_MAX_TEXTURE_DIM) {
        return 0u;
    }
    if (d3d9_check_device_format(usage, D3DRTYPE_SURFACE, format) != S_OK ||
        d3d9_validate_pool(pool) != S_OK) {
        return 0u;
    }
    uint32_t pitch = d3d9_format_row_pitch(format, width);
    uint32_t byte_size = d3d9_format_surface_size(format, width, height);
    if (pitch == 0u || byte_size == 0u) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_SURFACES; i++) {
        if (!g_surfaces[i].active) {
            D3d9Surface *s = &g_surfaces[i];
            mem_zero(s, sizeof(*s));
            s->active = 1u;
            s->dev_id = dev;
            s->width = width;
            s->height = height;
            s->usage = usage;
            s->format = format;
            s->pool = pool;
            s->pitch = pitch;
            s->byte_size = byte_size;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_surface_lock(uint32_t surf_handle) {
    D3d9Surface *s = get_surf(surf_handle);
    if (!s || s->locked) {
        return D3DERR_INVALIDCALL;
    }
    s->locked = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_surface_unlock(uint32_t surf_handle) {
    D3d9Surface *s = get_surf(surf_handle);
    if (!s || !s->locked) {
        return D3DERR_INVALIDCALL;
    }
    s->locked = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_surface_release(uint32_t surf_handle) {
    D3d9Surface *s = get_surf(surf_handle);
    if (!s) {
        return D3DERR_INVALIDCALL;
    }
    s->active = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_surface_get_size(uint32_t surf_handle) {
    D3d9Surface *s = get_surf(surf_handle);
    return s ? s->byte_size : 0u;
}

/* ---- Device pipeline state setters/getters ---- */

WASM_EXPORT uint32_t d3d9_device_set_render_state(uint32_t dev, uint32_t state, uint32_t value) {
    D3d9Device *d = get_dev(dev);
    if (!d || d3d9_validate_render_state(state, value) != S_OK) {
        return D3DERR_INVALIDCALL;
    }
    if (d->pending.render_states[state] == value) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.render_states[state] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_render_state(uint32_t dev, uint32_t state) {
    D3d9Device *d = get_dev(dev);
    if (!d || state >= TRACKED_RENDER_STATES) {
        return 0u;
    }
    return d->pending.render_states[state];
}

WASM_EXPORT uint32_t d3d9_device_set_texture(uint32_t dev, uint32_t stage, uint32_t tex_handle) {
    D3d9Device *d = get_dev(dev);
    if (!d || stage >= D3D9_MAX_TEXTURE_STAGES) {
        return D3DERR_INVALIDCALL;
    }
    if (tex_handle != 0u) {
        D3d9Texture *t = get_tex(tex_handle);
        if (!t || t->dev_id != dev) {
            return D3DERR_INVALIDCALL;
        }
    }
    if (d->pending.textures[stage] == tex_handle) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.textures[stage] = tex_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_set_tss(uint32_t dev, uint32_t stage, uint32_t state, uint32_t value) {
    D3d9Device *d = get_dev(dev);
    if (!d || stage >= D3D9_MAX_TEXTURE_STAGES ||
        d3d9_validate_texture_stage_state(state, value) != S_OK) {
        return D3DERR_INVALIDCALL;
    }
    if (d->pending.tss[stage][state] == value) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.tss[stage][state] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_tss(uint32_t dev, uint32_t stage, uint32_t state) {
    D3d9Device *d = get_dev(dev);
    if (!d || stage >= D3D9_MAX_TEXTURE_STAGES || state >= TRACKED_TSS_STATES) {
        return 0u;
    }
    return d->pending.tss[stage][state];
}

WASM_EXPORT uint32_t d3d9_device_set_sampler_state(uint32_t dev, uint32_t stage, uint32_t state, uint32_t value) {
    D3d9Device *d = get_dev(dev);
    if (!d || stage >= D3D9_MAX_TEXTURE_STAGES ||
        d3d9_validate_sampler_state(state, value) != S_OK) {
        return D3DERR_INVALIDCALL;
    }
    if (d->pending.samplers[stage][state] == value) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.samplers[stage][state] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_sampler_state(uint32_t dev, uint32_t stage, uint32_t state) {
    D3d9Device *d = get_dev(dev);
    if (!d || stage >= D3D9_MAX_TEXTURE_STAGES || state >= TRACKED_SAMPLER_STATES) {
        return 0u;
    }
    return d->pending.samplers[stage][state];
}

WASM_EXPORT uint32_t d3d9_device_set_fvf(uint32_t dev, uint32_t fvf) {
    D3d9Device *d = get_dev(dev);
    if (!d || (fvf != 0u && !d3d9_fvf_is_valid(fvf))) {
        return D3DERR_INVALIDCALL;
    }
    if (d->pending.fvf == fvf) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.fvf = fvf;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_fvf(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    return d ? d->pending.fvf : 0u;
}

WASM_EXPORT uint32_t d3d9_device_set_viewport(
    uint32_t dev, uint32_t x, uint32_t y, uint32_t w, uint32_t h, float min_z, float max_z
) {
    D3d9Device *d = get_dev(dev);
    if (!d || w == 0u || h == 0u) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Viewport *vp = &d->pending.viewport;
    if (vp->x == x && vp->y == y && vp->width == w && vp->height == h &&
        vp->min_z == min_z && vp->max_z == max_z) {
        d->state_changes_elided++;
        return S_OK;
    }
    vp->x = x;
    vp->y = y;
    vp->width = w;
    vp->height = h;
    vp->min_z = min_z;
    vp->max_z = max_z;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_set_scissor_rect(
    uint32_t dev, int32_t left, int32_t top, int32_t right, int32_t bottom
) {
    D3d9Device *d = get_dev(dev);
    if (!d || right < left || bottom < top) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Rect *rc = &d->pending.scissor;
    if (rc->left == left && rc->top == top && rc->right == right && rc->bottom == bottom) {
        d->state_changes_elided++;
        return S_OK;
    }
    rc->left = left;
    rc->top = top;
    rc->right = right;
    rc->bottom = bottom;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_set_stream_source(
    uint32_t dev, uint32_t stream, uint32_t vb_handle, uint32_t offset, uint32_t stride
) {
    D3d9Device *d = get_dev(dev);
    if (!d || stream >= D3D9_MAX_STREAMS) {
        return D3DERR_INVALIDCALL;
    }
    if (vb_handle != 0u) {
        D3d9VertexBuffer *vb = get_vb(vb_handle);
        if (!vb || vb->dev_id != dev || stride > D3D9_MAX_STREAM_STRIDE) {
            return D3DERR_INVALIDCALL;
        }
    }
    D3d9StreamSource *ss = &d->pending.streams[stream];
    if (ss->vb_handle == vb_handle && ss->offset_bytes == offset && ss->stride == stride) {
        d->state_changes_elided++;
        return S_OK;
    }
    ss->vb_handle = vb_handle;
    ss->offset_bytes = vb_handle ? offset : 0u;
    ss->stride = vb_handle ? stride : 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_set_indices(uint32_t dev, uint32_t ib_handle) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    if (ib_handle != 0u) {
        D3d9IndexBuffer *ib = get_ib(ib_handle);
        if (!ib || ib->dev_id != dev) {
            return D3DERR_INVALIDCALL;
        }
    }
    if (d->pending.indices_handle == ib_handle) {
        d->state_changes_elided++;
        return S_OK;
    }
    d->pending.indices_handle = ib_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_set_transform(uint32_t dev, uint32_t state, const float *mat) {
    D3d9Device *d = get_dev(dev);
    int32_t slot = transform_to_slot(state);
    if (!d || slot < 0 || !mat) {
        return D3DERR_INVALIDCALL;
    }
    if (mem_eq_f32x16(d->pending.transforms[slot], mat)) {
        d->state_changes_elided++;
        return S_OK;
    }
    mem_copy(d->pending.transforms[slot], mat, 16u * sizeof(float));
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_transform(uint32_t dev, uint32_t state, float *out) {
    D3d9Device *d = get_dev(dev);
    int32_t slot = transform_to_slot(state);
    if (!d || slot < 0 || !out) {
        return D3DERR_INVALIDCALL;
    }
    mem_copy(out, d->pending.transforms[slot], 16u * sizeof(float));
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_device_multiply_transform(uint32_t dev, uint32_t state, const float *rhs) {
    D3d9Device *d = get_dev(dev);
    int32_t slot = transform_to_slot(state);
    if (!d || slot < 0 || !rhs) {
        return D3DERR_INVALIDCALL;
    }
    float tmp[16];
    mat4_mul_internal(tmp, d->pending.transforms[slot], rhs);
    return d3d9_device_set_transform(dev, state, tmp);
}

/* ---- StateBlock lifecycle ---- */

WASM_EXPORT uint32_t d3d9_stateblock_create(uint32_t dev, uint32_t type) {
    D3d9Device *d = get_dev(dev);
    if (!d || type < D3DSBT_ALL || type > D3DSBT_VERTEXSTATE) {
        return 0u;
    }
    for (uint32_t i = 0u; i < MAX_STATEBLOCKS; i++) {
        if (!g_stateblocks[i].active) {
            D3d9StateBlock *sb = &g_stateblocks[i];
            mem_zero(sb, sizeof(*sb));
            sb->active = 1u;
            sb->dev_id = dev;
            sb->type = type;
            sb->snapshot = d->pending;
            sb->captured = 1u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d9_stateblock_capture(uint32_t sb_handle) {
    D3d9StateBlock *sb = get_sb(sb_handle);
    if (!sb) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Device *d = get_dev(sb->dev_id);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    sb->snapshot = d->pending;
    sb->captured = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_stateblock_apply(uint32_t sb_handle) {
    D3d9StateBlock *sb = get_sb(sb_handle);
    if (!sb || !sb->captured) {
        return D3DERR_INVALIDCALL;
    }
    D3d9Device *d = get_dev(sb->dev_id);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    if (sb->type == D3DSBT_ALL) {
        d->pending = sb->snapshot;
    } else if (sb->type == D3DSBT_PIXELSTATE) {
        for (uint32_t rs = 0u; rs < TRACKED_RENDER_STATES; rs++) {
            if (is_pixel_render_state(rs)) {
                d->pending.render_states[rs] = sb->snapshot.render_states[rs];
            }
        }
        for (uint32_t st = 0u; st < D3D9_MAX_TEXTURE_STAGES; st++) {
            mem_copy(d->pending.tss[st], sb->snapshot.tss[st], sizeof(d->pending.tss[st]));
            mem_copy(d->pending.samplers[st], sb->snapshot.samplers[st], sizeof(d->pending.samplers[st]));
        }
    } else if (sb->type == D3DSBT_VERTEXSTATE) {
        for (uint32_t rs = 0u; rs < TRACKED_RENDER_STATES; rs++) {
            if (!is_pixel_render_state(rs)) {
                d->pending.render_states[rs] = sb->snapshot.render_states[rs];
            }
        }
        mem_copy(d->pending.transforms, sb->snapshot.transforms, sizeof(d->pending.transforms));
        d->pending.fvf = sb->snapshot.fvf;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d9_stateblock_release(uint32_t sb_handle) {
    D3d9StateBlock *sb = get_sb(sb_handle);
    if (!sb) {
        return D3DERR_INVALIDCALL;
    }
    sb->active = 0u;
    return S_OK;
}

/* ---- Clear / Draw / Present ---- */

WASM_EXPORT uint32_t d3d9_device_clear(
    uint32_t dev, uint32_t flags, uint32_t color, float z, uint32_t stencil
) {
    (void)color;
    (void)z;
    (void)stencil;
    D3d9Device *d = get_dev(dev);
    if (!d || flags == 0u || (flags & ~(D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER | D3DCLEAR_STENCIL)) != 0u) {
        return D3DERR_INVALIDCALL;
    }
    if ((flags & (D3DCLEAR_ZBUFFER | D3DCLEAR_STENCIL)) && !d->auto_ds) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    d->clear_count++;
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_draw_primitive(
    uint32_t dev, uint32_t prim_type, uint32_t start_vertex, uint32_t prim_count
) {
    (void)start_vertex;
    D3d9Device *d = get_dev(dev);
    if (!d || !d->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    if (d3d9_validate_draw(prim_type, prim_count, D3D9_MAX_PRIMITIVE_COUNT) != S_OK) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    if (d->pending.streams[0].vb_handle == 0u) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    flush_dirty_state(d);
    d->draw_calls++;
    d->primitives_submitted = sat_add_u32(d->primitives_submitted, prim_count);
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_draw_indexed_primitive(
    uint32_t dev,
    uint32_t prim_type,
    int32_t base_vertex_index,
    uint32_t min_vertex_index,
    uint32_t num_vertices,
    uint32_t start_index,
    uint32_t prim_count
) {
    (void)base_vertex_index;
    (void)min_vertex_index;
    (void)num_vertices;
    (void)start_index;
    D3d9Device *d = get_dev(dev);
    if (!d || !d->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    if (d3d9_validate_draw(prim_type, prim_count, D3D9_MAX_PRIMITIVE_COUNT) != S_OK) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    if (d->pending.streams[0].vb_handle == 0u || d->pending.indices_handle == 0u) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    flush_dirty_state(d);
    d->draw_calls++;
    d->primitives_submitted = sat_add_u32(d->primitives_submitted, prim_count);
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_present(uint32_t dev) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return D3DERR_INVALIDCALL;
    }
    if (d->device_lost) {
        return d->last_error = D3DERR_DEVICELOST;
    }
    if (d->in_scene) {
        return d->last_error = D3DERR_INVALIDCALL;
    }
    d->frame_index++;
    return d->last_error = S_OK;
}

WASM_EXPORT uint32_t d3d9_device_get_stats(uint32_t dev, uint32_t field) {
    D3d9Device *d = get_dev(dev);
    if (!d) {
        return 0u;
    }
    switch (field) {
        case STAT_FRAME_INDEX:            return d->frame_index;
        case STAT_DRAW_CALLS:             return d->draw_calls;
        case STAT_PRIMITIVES_SUBMITTED:   return d->primitives_submitted;
        case STAT_STATE_CHANGES_RECORDED: return d->state_changes_recorded;
        case STAT_STATE_CHANGES_ELIDED:   return d->state_changes_elided;
        case STAT_CLEAR_COUNT:            return d->clear_count;
        case STAT_LAST_ERROR:             return d->last_error;
        default:                          return 0u;
    }
}
