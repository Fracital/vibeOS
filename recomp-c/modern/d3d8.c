/*
 * Modern Windows d3d8.dll (Direct3D 8.0 / 8.1) core pure routines and
 * pipeline state machine ported to standalone C for wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/directx_legacy/d3d8_d3d10_glu.rs:
 *       Mat4 row-major math (identity, translation, scaling, rotation_z,
 *       perspective_fov_lh, look_at_lh, mul, transform_vec4), FVF flags and
 *       FvfLayout stride/offset decoding, D3DCLEAR_*, D3DCULL_*,
 *       D3D8TransformState, D3D8RenderState, D3D8PrimitiveType,
 *       D3D8IndexFormat, D3D8Viewport, D3D8Device scene/draw lifecycle.
 *
 * Specification constants match Direct3D 8.0 / 8.1 SDK headers:
 *   - d3d8.h (D3D_SDK_VERSION, D3DERR_*, D3DDEVTYPE_*, D3DCREATE_*)
 *   - d3d8types.h (D3DFORMAT, D3DFVF_*, D3DTRANSFORMSTATETYPE,
 *                  D3DRENDERSTATETYPE, D3DTEXTURESTAGESTATETYPE,
 *                  D3DPRIMITIVETYPE, D3DSTATEBLOCKTYPE, D3DPOOL,
 *                  D3DUSAGE_*, D3DLOCK_*, D3DCMPFUNC, D3DFILTER,
 *                  D3DBLEND, D3DBLENDOP, D3DSTENCILOP, D3DCULL,
 *                  D3DFILLMODE, D3DSHADEMODE, D3DTEXTUREADDRESS,
 *                  D3DTEXTUREOP, D3DVIEWPORT8, D3DDISPLAYMODE)
 *   - d3d8caps.h (D3DCAPS8, D3DCAPS*, D3DCAPS2*, D3DCAPS3*,
 *                 D3DPRESENT_INTERVAL_*, D3DDEVCAPS_*, D3DPMISCCAPS_*,
 *                 D3DPRASTERCAPS_*, D3DPCMPCAPS_*, D3DPBLENDCAPS_*,
 *                 D3DPSHADECAPS_*, D3DPTEXTURECAPS_*, D3DPTFILTERCAPS_*,
 *                 D3DPTADDRESSCAPS_*, D3DLINECAPS_*, D3DVS_VERSION,
 *                 D3DPS_VERSION)
 *   - winerror.h (S_OK, S_FALSE, E_FAIL, E_OUTOFMEMORY, E_INVALIDARG,
 *                 E_POINTER, E_NOTIMPL)
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- HRESULT / D3DERR codes (winerror.h / d3d8.h) ---- */

#define S_OK                           0x00000000u
#define S_FALSE                        0x00000001u
#define E_NOTIMPL                      0x80004001u
#define E_POINTER                      0x80004003u
#define E_FAIL                         0x80004005u
#define E_OUTOFMEMORY                  0x8007000Eu
#define E_INVALIDARG                   0x80070057u

#define _FACD3D                        0x876u
#define MAKE_D3DHRESULT(code)          ((1u << 31) | (_FACD3D << 16) | (uint32_t)(code))

#define D3DERR_WRONGTEXTUREFORMAT      MAKE_D3DHRESULT(2072u)
#define D3DERR_UNSUPPORTEDCOLOROP      MAKE_D3DHRESULT(2073u)
#define D3DERR_UNSUPPORTEDALPHAOP      MAKE_D3DHRESULT(2075u)
#define D3DERR_UNSUPPORTEDFACTORVALUE  MAKE_D3DHRESULT(2079u)
#define D3DERR_CONFLICTINGRENDERSTATE  MAKE_D3DHRESULT(2081u)
#define D3DERR_TOOMANYOPERATIONS       MAKE_D3DHRESULT(2083u)
#define D3DERR_OUTOFVIDEOMEMORY        MAKE_D3DHRESULT(380u)
#define D3DERR_INVALIDDEVICE           MAKE_D3DHRESULT(2155u)
#define D3DERR_INVALIDCALL             MAKE_D3DHRESULT(2156u)
#define D3DERR_NOTAVAILABLE            MAKE_D3DHRESULT(2154u)
#define D3DERR_DEVICELOST              MAKE_D3DHRESULT(2152u)
#define D3DERR_DEVICENOTRESET          MAKE_D3DHRESULT(2153u)
#define D3DERR_DRIVERINTERNALERROR     MAKE_D3DHRESULT(2087u)

/* ---- SDK versions ---- */

#define D3D_SDK_VERSION_80             120u
#define D3D_SDK_VERSION_81             220u
#define D3D_SDK_VERSION                D3D_SDK_VERSION_81

/* ---- D3DDEVTYPE ---- */

#define D3DDEVTYPE_HAL                 1u
#define D3DDEVTYPE_REF                 2u
#define D3DDEVTYPE_SW                  3u

/* ---- D3DPOOL ---- */

#define D3DPOOL_DEFAULT                0u
#define D3DPOOL_MANAGED                1u
#define D3DPOOL_SYSTEMMEM              2u
#define D3DPOOL_SCRATCH                3u

/* ---- D3DRESOURCETYPE ---- */

#define D3DRTYPE_SURFACE               1u
#define D3DRTYPE_VOLUME                2u
#define D3DRTYPE_TEXTURE               3u
#define D3DRTYPE_VOLUMETEXTURE         4u
#define D3DRTYPE_CUBETEXTURE           5u
#define D3DRTYPE_VERTEXBUFFER          6u
#define D3DRTYPE_INDEXBUFFER           7u

/* ---- D3DUSAGE ---- */

#define D3DUSAGE_RENDERTARGET          0x00000001u
#define D3DUSAGE_DEPTHSTENCIL          0x00000002u
#define D3DUSAGE_WRITEONLY             0x00000008u
#define D3DUSAGE_SOFTWAREPROCESSING    0x00000010u
#define D3DUSAGE_DONOTCLIP             0x00000020u
#define D3DUSAGE_POINTS                0x00000040u
#define D3DUSAGE_RTPATCHES             0x00000080u
#define D3DUSAGE_NPATCHES              0x00000100u
#define D3DUSAGE_DYNAMIC               0x00000200u
#define D3DUSAGE_VALID_MASK            0x000003FBu

/* ---- D3DLOCK ---- */

#define D3DLOCK_READONLY               0x00000010u
#define D3DLOCK_DISCARD                0x00002000u
#define D3DLOCK_NOOVERWRITE            0x00001000u
#define D3DLOCK_NOSYSLOCK              0x00000800u
#define D3DLOCK_NO_DIRTY_UPDATE        0x00008000u

/* ---- D3DCLEAR flags ---- */

#define D3DCLEAR_TARGET                0x00000001u
#define D3DCLEAR_ZBUFFER               0x00000002u
#define D3DCLEAR_STENCIL               0x00000004u

/* ---- D3DPRIMITIVETYPE ---- */

#define D3DPT_POINTLIST                1u
#define D3DPT_LINELIST                 2u
#define D3DPT_LINESTRIP                3u
#define D3DPT_TRIANGLELIST             4u
#define D3DPT_TRIANGLESTRIP            5u
#define D3DPT_TRIANGLEFAN              6u

/* ---- D3DSTATEBLOCKTYPE ---- */

#define D3DSBT_ALL                     1u
#define D3DSBT_PIXELSTATE              2u
#define D3DSBT_VERTEXSTATE             3u

/* ---- D3DFORMAT (d3d8types.h) ---- */

#define MAKEFOURCC(a, b, c, d) \
    ((uint32_t)(uint8_t)(a) | ((uint32_t)(uint8_t)(b) << 8) | \
     ((uint32_t)(uint8_t)(c) << 16) | ((uint32_t)(uint8_t)(d) << 24))

#define D3DFMT_UNKNOWN                 0u
#define D3DFMT_R8G8B8                  20u
#define D3DFMT_A8R8G8B8                21u
#define D3DFMT_X8R8G8B8                22u
#define D3DFMT_R5G6B5                  23u
#define D3DFMT_X1R5G5B5                24u
#define D3DFMT_A1R5G5B5                25u
#define D3DFMT_A4R4G4B4                26u
#define D3DFMT_R3G3B2                  27u
#define D3DFMT_A8                      28u
#define D3DFMT_A8R3G3B2                29u
#define D3DFMT_X4R4G4B4                30u
#define D3DFMT_A2B10G10R10             31u
#define D3DFMT_G16R16                  34u
#define D3DFMT_A8P8                    40u
#define D3DFMT_P8                      41u
#define D3DFMT_L8                      50u
#define D3DFMT_A8L8                    51u
#define D3DFMT_A4L4                    52u
#define D3DFMT_V8U8                    60u
#define D3DFMT_L6V5U5                  61u
#define D3DFMT_X8L8V8U8                62u
#define D3DFMT_Q8W8V8U8                63u
#define D3DFMT_V16U16                  64u
#define D3DFMT_W11V11U10               65u
#define D3DFMT_A2W10V10U10             67u
#define D3DFMT_UYVY                    MAKEFOURCC('U', 'Y', 'V', 'Y')
#define D3DFMT_YUY2                    MAKEFOURCC('Y', 'U', 'Y', '2')
#define D3DFMT_DXT1                    MAKEFOURCC('D', 'X', 'T', '1')
#define D3DFMT_DXT2                    MAKEFOURCC('D', 'X', 'T', '2')
#define D3DFMT_DXT3                    MAKEFOURCC('D', 'X', 'T', '3')
#define D3DFMT_DXT4                    MAKEFOURCC('D', 'X', 'T', '4')
#define D3DFMT_DXT5                    MAKEFOURCC('D', 'X', 'T', '5')
#define D3DFMT_D16_LOCKABLE            70u
#define D3DFMT_D32                     71u
#define D3DFMT_D15S1                   73u
#define D3DFMT_D24S8                   75u
#define D3DFMT_D16                     80u
#define D3DFMT_D24X8                   77u
#define D3DFMT_D24X4S4                 79u
#define D3DFMT_VERTEXDATA              100u
#define D3DFMT_INDEX16                 101u
#define D3DFMT_INDEX32                 102u

/* ---- D3DFVF (d3d8types.h) ---- */

#define D3DFVF_POSITION_MASK           0x000Eu
#define D3DFVF_XYZ                     0x0002u
#define D3DFVF_XYZRHW                  0x0004u
#define D3DFVF_XYZB1                   0x0006u
#define D3DFVF_XYZB2                   0x0008u
#define D3DFVF_XYZB3                   0x000Au
#define D3DFVF_XYZB4                   0x000Cu
#define D3DFVF_XYZB5                   0x000Eu
#define D3DFVF_NORMAL                  0x0010u
#define D3DFVF_PSIZE                   0x0020u
#define D3DFVF_DIFFUSE                 0x0040u
#define D3DFVF_SPECULAR                0x0080u
#define D3DFVF_TEXCOUNT_MASK           0x0F00u
#define D3DFVF_TEXCOUNT_SHIFT          8u
#define D3DFVF_LASTBETA_UBYTE4         0x1000u
#define D3DFVF_RESERVED0               0x0001u
#define D3DFVF_RESERVED2               0xE000u

#define D3DFVF_TEXTUREFORMAT2          0u
#define D3DFVF_TEXTUREFORMAT1          3u
#define D3DFVF_TEXTUREFORMAT3          1u
#define D3DFVF_TEXTUREFORMAT4          2u

/* ---- D3DTRANSFORMSTATETYPE ---- */

#define D3DTS_VIEW                     2u
#define D3DTS_PROJECTION               3u
#define D3DTS_TEXTURE0                 16u
#define D3DTS_TEXTURE1                 17u
#define D3DTS_TEXTURE2                 18u
#define D3DTS_TEXTURE3                 19u
#define D3DTS_TEXTURE4                 20u
#define D3DTS_TEXTURE5                 21u
#define D3DTS_TEXTURE6                 22u
#define D3DTS_TEXTURE7                 23u
#define D3DTS_WORLD                    256u
#define D3DTS_WORLD1                   257u
#define D3DTS_WORLD2                   258u
#define D3DTS_WORLD3                   259u

/* Compact transform slots tracked per device */
#define TS_SLOT_WORLD0                 0u
#define TS_SLOT_WORLD1                 1u
#define TS_SLOT_WORLD2                 2u
#define TS_SLOT_WORLD3                 3u
#define TS_SLOT_VIEW                   4u
#define TS_SLOT_PROJ                   5u
#define TS_SLOT_TEX0                   6u
#define TS_SLOT_COUNT                  14u /* 4 world + view + proj + 8 tex */
#define MATRIX_STACK_DEPTH             8u

/* ---- D3DRENDERSTATETYPE (d3d8types.h) ---- */

#define D3DRS_ZENABLE                  7u
#define D3DRS_FILLMODE                 8u
#define D3DRS_SHADEMODE                9u
#define D3DRS_LINEPATTERN              10u
#define D3DRS_ZWRITEENABLE             14u
#define D3DRS_ALPHATESTENABLE          15u
#define D3DRS_LASTPIXEL                16u
#define D3DRS_SRCBLEND                 19u
#define D3DRS_DESTBLEND                20u
#define D3DRS_CULLMODE                 22u
#define D3DRS_ZFUNC                    23u
#define D3DRS_ALPHAREF                 24u
#define D3DRS_ALPHAFUNC                25u
#define D3DRS_DITHERENABLE             26u
#define D3DRS_ALPHABLENDENABLE         27u
#define D3DRS_FOGENABLE                28u
#define D3DRS_SPECULARENABLE           29u
#define D3DRS_ZVISIBLE                 30u
#define D3DRS_FOGCOLOR                 34u
#define D3DRS_FOGTABLEMODE             35u
#define D3DRS_FOGSTART                 36u
#define D3DRS_FOGEND                   37u
#define D3DRS_FOGDENSITY               38u
#define D3DRS_EDGEANTIALIAS            40u
#define D3DRS_ZBIAS                    47u
#define D3DRS_RANGEFOGENABLE           48u
#define D3DRS_STENCILENABLE            52u
#define D3DRS_STENCILFAIL              53u
#define D3DRS_STENCILZFAIL             54u
#define D3DRS_STENCILPASS              55u
#define D3DRS_STENCILFUNC              56u
#define D3DRS_STENCILREF               57u
#define D3DRS_STENCILMASK              58u
#define D3DRS_STENCILWRITEMASK         59u
#define D3DRS_TEXTUREFACTOR            60u
#define D3DRS_WRAP0                    128u
#define D3DRS_WRAP7                    135u
#define D3DRS_CLIPPING                 136u
#define D3DRS_LIGHTING                 137u
#define D3DRS_AMBIENT                  139u
#define D3DRS_FOGVERTEXMODE            140u
#define D3DRS_COLORVERTEX              141u
#define D3DRS_LOCALVIEWER              142u
#define D3DRS_NORMALIZENORMALS         143u
#define D3DRS_DIFFUSEMATERIALSOURCE    145u
#define D3DRS_SPECULARMATERIALSOURCE   146u
#define D3DRS_AMBIENTMATERIALSOURCE    147u
#define D3DRS_EMISSIVEMATERIALSOURCE   148u
#define D3DRS_VERTEXBLEND              151u
#define D3DRS_CLIPPLANEENABLE          152u
#define D3DRS_SOFTWAREVERTEXPROCESSING 153u
#define D3DRS_POINTSIZE                154u
#define D3DRS_POINTSIZE_MIN            155u
#define D3DRS_POINTSPRITEENABLE        156u
#define D3DRS_POINTSCALEENABLE         157u
#define D3DRS_POINTSCALE_A             158u
#define D3DRS_POINTSCALE_B             159u
#define D3DRS_POINTSCALE_C             160u
#define D3DRS_MULTISAMPLEANTIALIAS     161u
#define D3DRS_MULTISAMPLEMASK          162u
#define D3DRS_PATCHEDGESTYLE           163u
#define D3DRS_PATCHSEGMENTS            164u
#define D3DRS_DEBUGMONITORTOKEN        165u
#define D3DRS_POINTSIZE_MAX            166u
#define D3DRS_INDEXEDVERTEXBLENDENABLE 167u
#define D3DRS_COLORWRITEENABLE         168u
#define D3DRS_TWEENFACTOR              170u
#define D3DRS_BLENDOP                  171u
#define D3DRS_POSITIONORDER            172u
#define D3DRS_NORMALORDER              173u
#define D3DRS_MAX_STORAGE              176u

/* ---- D3DTEXTURESTAGESTATETYPE (d3d8types.h) ---- */

#define D3DTSS_COLOROP                 1u
#define D3DTSS_COLORARG1               2u
#define D3DTSS_COLORARG2               3u
#define D3DTSS_ALPHAOP                 4u
#define D3DTSS_ALPHAARG1               5u
#define D3DTSS_ALPHAARG2               6u
#define D3DTSS_BUMPENVMAT00            7u
#define D3DTSS_BUMPENVMAT01            8u
#define D3DTSS_BUMPENVMAT10            9u
#define D3DTSS_BUMPENVMAT11            10u
#define D3DTSS_TEXCOORDINDEX           11u
#define D3DTSS_ADDRESSU                13u
#define D3DTSS_ADDRESSV                14u
#define D3DTSS_BORDERCOLOR             15u
#define D3DTSS_MAGFILTER               16u
#define D3DTSS_MINFILTER               17u
#define D3DTSS_MIPFILTER               18u
#define D3DTSS_MIPMAPLODBIAS           19u
#define D3DTSS_MAXMIPLEVEL             20u
#define D3DTSS_MAXANISOTROPY           21u
#define D3DTSS_BUMPENVLSCALE           22u
#define D3DTSS_BUMPENVLOFFSET          23u
#define D3DTSS_TEXTURETRANSFORMFLAGS   24u
#define D3DTSS_ADDRESSW                25u
#define D3DTSS_COLORARG0               26u
#define D3DTSS_ALPHAARG0               27u
#define D3DTSS_RESULTARG               28u
#define D3DTSS_MAX_STORAGE             30u
#define D3D8_TEXTURE_STAGES            8u
#define D3D8_MAX_STREAMS               16u

/* ---- Common enum values ---- */

#define D3DFILL_POINT                  1u
#define D3DFILL_WIREFRAME              2u
#define D3DFILL_SOLID                  3u

#define D3DSHADE_FLAT                  1u
#define D3DSHADE_GOURAUD               2u
#define D3DSHADE_PHONG                 3u

#define D3DBLEND_ZERO                  1u
#define D3DBLEND_ONE                   2u
#define D3DBLEND_SRCCOLOR              3u
#define D3DBLEND_INVSRCCOLOR           4u
#define D3DBLEND_SRCALPHA              5u
#define D3DBLEND_INVSRCALPHA           6u
#define D3DBLEND_DESTALPHA             7u
#define D3DBLEND_INVDESTALPHA          8u
#define D3DBLEND_DESTCOLOR             9u
#define D3DBLEND_INVDESTCOLOR          10u
#define D3DBLEND_SRCALPHASAT           11u
#define D3DBLEND_BOTHSRCALPHA          12u
#define D3DBLEND_BOTHINVSRCALPHA       13u

#define D3DBLENDOP_ADD                 1u
#define D3DBLENDOP_SUBTRACT            2u
#define D3DBLENDOP_REVSUBTRACT         3u
#define D3DBLENDOP_MIN                 4u
#define D3DBLENDOP_MAX                 5u

#define D3DCULL_NONE                   1u
#define D3DCULL_CW                     2u
#define D3DCULL_CCW                    3u

#define D3DCMP_NEVER                   1u
#define D3DCMP_LESS                    2u
#define D3DCMP_EQUAL                   3u
#define D3DCMP_LESSEQUAL               4u
#define D3DCMP_GREATER                 5u
#define D3DCMP_NOTEQUAL                6u
#define D3DCMP_GREATEREQUAL            7u
#define D3DCMP_ALWAYS                  8u

#define D3DSTENCILOP_KEEP              1u
#define D3DSTENCILOP_ZERO              2u
#define D3DSTENCILOP_REPLACE           3u
#define D3DSTENCILOP_INCRSAT           4u
#define D3DSTENCILOP_DECRSAT           5u
#define D3DSTENCILOP_INVERT            6u
#define D3DSTENCILOP_INCR              7u
#define D3DSTENCILOP_DECR              8u

#define D3DTADDRESS_WRAP               1u
#define D3DTADDRESS_MIRROR             2u
#define D3DTADDRESS_CLAMP              3u
#define D3DTADDRESS_BORDER             4u
#define D3DTADDRESS_MIRRORONCE         5u

#define D3DTEXF_NONE                   0u
#define D3DTEXF_POINT                  1u
#define D3DTEXF_LINEAR                 2u
#define D3DTEXF_ANISOTROPIC            3u
#define D3DTEXF_FLATCUBIC              4u
#define D3DTEXF_GAUSSIANCUBIC          5u

#define D3DTOP_DISABLE                 1u
#define D3DTOP_SELECTARG1              2u
#define D3DTOP_SELECTARG2              3u
#define D3DTOP_MODULATE                4u
#define D3DTOP_MODULATE2X              5u
#define D3DTOP_MODULATE4X              6u
#define D3DTOP_ADD                     7u
#define D3DTOP_ADDSIGNED               8u
#define D3DTOP_ADDSIGNED2X             9u
#define D3DTOP_SUBTRACT                10u
#define D3DTOP_ADDSMOOTH               11u
#define D3DTOP_BLENDDIFFUSEALPHA       12u
#define D3DTOP_BLENDTEXTUREALPHA       13u
#define D3DTOP_BLENDFACTORALPHA        14u
#define D3DTOP_BLENDTEXTUREALPHAPM     15u
#define D3DTOP_BLENDCURRENTALPHA       16u
#define D3DTOP_PREMODULATE             17u
#define D3DTOP_MODULATEALPHA_ADDCOLOR  18u
#define D3DTOP_MODULATECOLOR_ADDALPHA  19u
#define D3DTOP_MODULATEINVALPHA_ADDCOLOR 20u
#define D3DTOP_MODULATEINVCOLOR_ADDALPHA 21u
#define D3DTOP_BUMPENVMAP              22u
#define D3DTOP_BUMPENVMAPLUMINANCE     23u
#define D3DTOP_DOTPRODUCT3             24u
#define D3DTOP_MULTIPLYADD             25u
#define D3DTOP_LERP                    26u

#define D3DTA_SELECTMASK               0x0Fu
#define D3DTA_DIFFUSE                  0x00u
#define D3DTA_CURRENT                  0x01u
#define D3DTA_TEXTURE                  0x02u
#define D3DTA_TFACTOR                  0x03u
#define D3DTA_SPECULAR                 0x04u
#define D3DTA_TEMP                     0x05u
#define D3DTA_COMPLEMENT               0x10u
#define D3DTA_ALPHAREPLICATE           0x20u

#define D3DVS_VERSION(major, minor)    (0xFFFE0000u | (((uint32_t)(major) & 0xFFu) << 8) | ((uint32_t)(minor) & 0xFFu))
#define D3DPS_VERSION(major, minor)    (0xFFFF0000u | (((uint32_t)(major) & 0xFFu) << 8) | ((uint32_t)(minor) & 0xFFu))

/* ---- Limits & static pools ---- */

#define D3D8_MAX_TEXTURE_DIM           4096u
#define D3D8_MAX_VOLUME_DIM            512u
#define D3D8_MAX_PRIMITIVE_COUNT       65535u
#define D3D8_MAX_VERTEX_INDEX          0x000FFFFFu
#define D3D8_MAX_ACTIVE_LIGHTS         8u

#define MAX_DEVICES                    8u
#define MAX_SWAPCHAINS                 8u
#define MAX_VERTEX_BUFFERS             64u
#define MAX_INDEX_BUFFERS              64u
#define MAX_TEXTURES                   64u
#define MAX_STATEBLOCKS                32u
#define SCRATCH_SIZE_BYTES             4096u

/* ---- Freestanding helpers (avoid compiler-emitted libc imports) ---- */

static void d3d8_memzero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void d3d8_memcpy_u32(uint32_t *dst, const uint32_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static void d3d8_memcpy_f32(float *dst, const float *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static float d3d8_absf(float x) {
    return x < 0.0f ? -x : x;
}

static uint32_t d3d8_f32_bits(float x) {
    union {
        float f;
        uint32_t u;
    } v;
    v.f = x;
    return v.u;
}

static float d3d8_sqrtf(float x) {
    float g;
    uint32_t i;
    if (x <= 0.0f) {
        return 0.0f;
    }
    g = x >= 1.0f ? x : 1.0f;
    for (i = 0u; i < 16u; i++) {
        g = 0.5f * (g + x / g);
    }
    return g;
}

static float d3d8_wrap_pi(float x) {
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

static float d3d8_sinf(float x) {
    float y = d3d8_wrap_pi(x);
    float y2;
    float term;
    float sum;
    uint32_t k;
    /* Reduce to [-pi/2, pi/2] for fast Taylor convergence. */
    const float pi = 3.14159265358979323846f;
    const float half_pi = 1.57079632679489661923f;
    if (y > half_pi) {
        y = pi - y;
    } else if (y < -half_pi) {
        y = -pi - y;
    }
    y2 = y * y;
    term = y;
    sum = y;
    for (k = 1u; k <= 6u; k++) {
        term = -term * y2 / (float)((2u * k) * (2u * k + 1u));
        sum += term;
    }
    return sum;
}

static float d3d8_cosf(float x) {
    const float half_pi = 1.57079632679489661923f;
    return d3d8_sinf(x + half_pi);
}

static float d3d8_tanf(float x) {
    float c = d3d8_cosf(x);
    if (d3d8_absf(c) < 1e-7f) {
        return 0.0f;
    }
    return d3d8_sinf(x) / c;
}

static uint32_t d3d8_mul_overflow_u32(uint32_t a, uint32_t b, uint32_t *out) {
    uint64_t p = (uint64_t)a * (uint64_t)b;
    if (p > 0xFFFFFFFFu) {
        return 1u;
    }
    *out = (uint32_t)p;
    return 0u;
}

/* ---- Structs & static pools ---- */

typedef struct {
    uint32_t x;
    uint32_t y;
    uint32_t width;
    uint32_t height;
    float min_z;
    float max_z;
} D3D8Viewport;

typedef struct {
    uint32_t vb_id;
    uint32_t stride;
} D3D8StreamBinding;

typedef struct {
    uint32_t active;
    uint32_t ref_count;
    uint32_t adapter;
    uint32_t dev_type;
    uint32_t behavior_flags;
    uint32_t back_width;
    uint32_t back_height;
    uint32_t back_format;
    uint32_t in_scene;
    uint32_t device_lost;
    uint32_t active_fvf;
    uint32_t active_ib;
    int32_t base_vertex_index;
    uint32_t recording_sb;
    uint32_t clear_count;
    uint32_t present_count;
    uint32_t draw_calls;
    uint32_t total_primitives;
    uint32_t last_clear_color;
    float last_clear_z;
    uint32_t last_clear_stencil;
    D3D8Viewport viewport;
    uint32_t render_states[D3DRS_MAX_STORAGE];
    uint32_t tss[D3D8_TEXTURE_STAGES][D3DTSS_MAX_STORAGE];
    uint32_t textures[D3D8_TEXTURE_STAGES];
    D3D8StreamBinding streams[D3D8_MAX_STREAMS];
    float matrices[TS_SLOT_COUNT][MATRIX_STACK_DEPTH][16];
    uint32_t matrix_top[TS_SLOT_COUNT];
} D3D8DeviceEntry;

typedef struct {
    uint32_t active;
    uint32_t ref_count;
    uint32_t dev_id;
    uint32_t width;
    uint32_t height;
    uint32_t format;
    uint32_t back_buffer_count;
    uint32_t swap_effect;
    uint32_t present_count;
} D3D8SwapChainEntry;

typedef struct {
    uint32_t active;
    uint32_t ref_count;
    uint32_t dev_id;
    uint32_t length;
    uint32_t usage;
    uint32_t fvf;
    uint32_t pool;
    uint32_t locked;
    uint32_t lock_offset;
    uint32_t lock_size;
    uint32_t lock_flags;
} D3D8VertexBufferEntry;

typedef struct {
    uint32_t active;
    uint32_t ref_count;
    uint32_t dev_id;
    uint32_t length;
    uint32_t usage;
    uint32_t format;
    uint32_t pool;
    uint32_t locked;
    uint32_t lock_offset;
    uint32_t lock_size;
    uint32_t lock_flags;
} D3D8IndexBufferEntry;

typedef struct {
    uint32_t active;
    uint32_t ref_count;
    uint32_t dev_id;
    uint32_t res_type; /* D3DRTYPE_TEXTURE / CUBETEXTURE / VOLUMETEXTURE */
    uint32_t width;
    uint32_t height;
    uint32_t depth;
    uint32_t levels;
    uint32_t usage;
    uint32_t format;
    uint32_t pool;
    uint32_t total_bytes;
    uint32_t locked_mask;
} D3D8TextureEntry;

typedef struct {
    uint32_t active;
    uint32_t dev_id;
    uint32_t sb_type; /* D3DSBT_ALL / PIXELSTATE / VERTEXSTATE */
    uint32_t rs_mask_hi;
    uint32_t rs_valid[6]; /* bitset for 0..191 */
    uint32_t render_states[D3DRS_MAX_STORAGE];
    uint32_t tss_valid[D3D8_TEXTURE_STAGES]; /* bitset for 0..31 */
    uint32_t tss[D3D8_TEXTURE_STAGES][D3DTSS_MAX_STORAGE];
    uint32_t fvf_valid;
    uint32_t fvf;
    uint32_t viewport_valid;
    D3D8Viewport viewport;
} D3D8StateBlockEntry;

static D3D8DeviceEntry g_devices[MAX_DEVICES];
static D3D8SwapChainEntry g_swapchains[MAX_SWAPCHAINS];
static D3D8VertexBufferEntry g_vbs[MAX_VERTEX_BUFFERS];
static D3D8IndexBufferEntry g_ibs[MAX_INDEX_BUFFERS];
static D3D8TextureEntry g_textures[MAX_TEXTURES];
static D3D8StateBlockEntry g_stateblocks[MAX_STATEBLOCKS];
static uint8_t g_scratch[SCRATCH_SIZE_BYTES];

/* ---- Internal lookup & validation helpers ---- */

static int32_t find_transform_slot(uint32_t state) {
    if (state >= D3DTS_WORLD && state <= D3DTS_WORLD3) {
        return (int32_t)(state - D3DTS_WORLD);
    }
    if (state == D3DTS_VIEW) {
        return (int32_t)TS_SLOT_VIEW;
    }
    if (state == D3DTS_PROJECTION) {
        return (int32_t)TS_SLOT_PROJ;
    }
    if (state >= D3DTS_TEXTURE0 && state <= D3DTS_TEXTURE7) {
        return (int32_t)(TS_SLOT_TEX0 + (state - D3DTS_TEXTURE0));
    }
    return -1;
}

static D3D8DeviceEntry *get_device(uint32_t dev_id) {
    if (dev_id == 0u || dev_id > MAX_DEVICES) {
        return 0;
    }
    if (!g_devices[dev_id - 1u].active) {
        return 0;
    }
    return &g_devices[dev_id - 1u];
}

static D3D8SwapChainEntry *get_swapchain(uint32_t sc_id) {
    if (sc_id == 0u || sc_id > MAX_SWAPCHAINS) {
        return 0;
    }
    if (!g_swapchains[sc_id - 1u].active) {
        return 0;
    }
    return &g_swapchains[sc_id - 1u];
}

static D3D8VertexBufferEntry *get_vb(uint32_t vb_id) {
    if (vb_id == 0u || vb_id > MAX_VERTEX_BUFFERS) {
        return 0;
    }
    if (!g_vbs[vb_id - 1u].active) {
        return 0;
    }
    return &g_vbs[vb_id - 1u];
}

static D3D8IndexBufferEntry *get_ib(uint32_t ib_id) {
    if (ib_id == 0u || ib_id > MAX_INDEX_BUFFERS) {
        return 0;
    }
    if (!g_ibs[ib_id - 1u].active) {
        return 0;
    }
    return &g_ibs[ib_id - 1u];
}

static D3D8TextureEntry *get_texture(uint32_t tex_id) {
    if (tex_id == 0u || tex_id > MAX_TEXTURES) {
        return 0;
    }
    if (!g_textures[tex_id - 1u].active) {
        return 0;
    }
    return &g_textures[tex_id - 1u];
}

static D3D8StateBlockEntry *get_stateblock(uint32_t sb_id) {
    if (sb_id == 0u || sb_id > MAX_STATEBLOCKS) {
        return 0;
    }
    if (!g_stateblocks[sb_id - 1u].active) {
        return 0;
    }
    return &g_stateblocks[sb_id - 1u];
}

static void sb_mark_rs(D3D8StateBlockEntry *sb, uint32_t state) {
    if (state < D3DRS_MAX_STORAGE) {
        sb->rs_valid[state >> 5] |= (1u << (state & 31u));
    }
}

static uint32_t sb_has_rs(const D3D8StateBlockEntry *sb, uint32_t state) {
    if (state >= D3DRS_MAX_STORAGE) {
        return 0u;
    }
    return (sb->rs_valid[state >> 5] >> (state & 31u)) & 1u;
}

static void mat4_set_identity(float out[16]) {
    uint32_t i;
    for (i = 0u; i < 16u; i++) {
        out[i] = 0.0f;
    }
    out[0] = 1.0f;
    out[5] = 1.0f;
    out[10] = 1.0f;
    out[15] = 1.0f;
}

static void mat4_mul_internal(const float a[16], const float b[16], float out[16]) {
    float tmp[16];
    uint32_t r;
    uint32_t c;
    uint32_t k;
    for (r = 0u; r < 4u; r++) {
        for (c = 0u; c < 4u; c++) {
            float sum = 0.0f;
            for (k = 0u; k < 4u; k++) {
                sum += a[r * 4u + k] * b[k * 4u + c];
            }
            tmp[r * 4u + c] = sum;
        }
    }
    d3d8_memcpy_f32(out, tmp, 16u);
}

static float dot3(const float a[3], const float b[3]) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

static void cross3(const float a[3], const float b[3], float out[3]) {
    out[0] = a[1] * b[2] - a[2] * b[1];
    out[1] = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
}

static void normalize3(const float v[3], float out[3]) {
    float len = d3d8_sqrtf(dot3(v, v));
    if (len > 1e-12f) {
        out[0] = v[0] / len;
        out[1] = v[1] / len;
        out[2] = v[2] / len;
    } else {
        out[0] = 0.0f;
        out[1] = 0.0f;
        out[2] = 0.0f;
    }
}

/* ---- SDK & scratch exports ---- */

WASM_EXPORT uint32_t d3d8_sdk_version(void) {
    return D3D_SDK_VERSION;
}

WASM_EXPORT uint32_t d3d8_validate_sdk_version(uint32_t version) {
    return (version == D3D_SDK_VERSION_80 || version == D3D_SDK_VERSION_81) ? 1u : 0u;
}

WASM_EXPORT uintptr_t d3d8_scratch_ptr(void) {
    return (uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t d3d8_scratch_size(void) {
    return SCRATCH_SIZE_BYTES;
}

WASM_EXPORT void d3d8_reset_all(void) {
    d3d8_memzero(g_devices, (uint32_t)sizeof(g_devices));
    d3d8_memzero(g_swapchains, (uint32_t)sizeof(g_swapchains));
    d3d8_memzero(g_vbs, (uint32_t)sizeof(g_vbs));
    d3d8_memzero(g_ibs, (uint32_t)sizeof(g_ibs));
    d3d8_memzero(g_textures, (uint32_t)sizeof(g_textures));
    d3d8_memzero(g_stateblocks, (uint32_t)sizeof(g_stateblocks));
    d3d8_memzero(g_scratch, (uint32_t)sizeof(g_scratch));
}

/* ---- D3DFORMAT queries & surface/pitch/mip math ---- */

WASM_EXPORT uint32_t d3d8_format_is_compressed(uint32_t fmt) {
    switch (fmt) {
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

WASM_EXPORT uint32_t d3d8_format_is_depth_stencil(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_D16_LOCKABLE:
        case D3DFMT_D32:
        case D3DFMT_D15S1:
        case D3DFMT_D24S8:
        case D3DFMT_D16:
        case D3DFMT_D24X8:
        case D3DFMT_D24X4S4:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_format_has_alpha(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_A8R8G8B8:
        case D3DFMT_A1R5G5B5:
        case D3DFMT_A4R4G4B4:
        case D3DFMT_A8:
        case D3DFMT_A8R3G3B2:
        case D3DFMT_A2B10G10R10:
        case D3DFMT_A8P8:
        case D3DFMT_A8L8:
        case D3DFMT_A4L4:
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

WASM_EXPORT uint32_t d3d8_format_bits_per_pixel(uint32_t fmt) {
    switch (fmt) {
        case D3DFMT_DXT1:
            return 4u;
        case D3DFMT_R3G3B2:
        case D3DFMT_A8:
        case D3DFMT_P8:
        case D3DFMT_L8:
        case D3DFMT_A4L4:
        case D3DFMT_DXT2:
        case D3DFMT_DXT3:
        case D3DFMT_DXT4:
        case D3DFMT_DXT5:
            return 8u;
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
        case D3DFMT_UYVY:
        case D3DFMT_YUY2:
        case D3DFMT_D16_LOCKABLE:
        case D3DFMT_D15S1:
        case D3DFMT_D16:
        case D3DFMT_INDEX16:
            return 16u;
        case D3DFMT_R8G8B8:
            return 24u;
        case D3DFMT_A8R8G8B8:
        case D3DFMT_X8R8G8B8:
        case D3DFMT_A2B10G10R10:
        case D3DFMT_G16R16:
        case D3DFMT_X8L8V8U8:
        case D3DFMT_Q8W8V8U8:
        case D3DFMT_V16U16:
        case D3DFMT_W11V11U10:
        case D3DFMT_A2W10V10U10:
        case D3DFMT_D32:
        case D3DFMT_D24S8:
        case D3DFMT_D24X8:
        case D3DFMT_D24X4S4:
        case D3DFMT_INDEX32:
            return 32u;
        case D3DFMT_VERTEXDATA:
            return 8u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_format_is_valid(uint32_t fmt) {
    return d3d8_format_bits_per_pixel(fmt) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d8_format_block_dim_x(uint32_t fmt) {
    if (d3d8_format_is_compressed(fmt)) {
        return 4u;
    }
    if (fmt == D3DFMT_UYVY || fmt == D3DFMT_YUY2) {
        return 2u;
    }
    return d3d8_format_is_valid(fmt) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d8_format_block_dim_y(uint32_t fmt) {
    if (d3d8_format_is_compressed(fmt)) {
        return 4u;
    }
    return d3d8_format_is_valid(fmt) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d8_format_block_size(uint32_t fmt) {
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
    return d3d8_format_bits_per_pixel(fmt) / 8u;
}

WASM_EXPORT uint32_t d3d8_format_row_pitch(uint32_t fmt, uint32_t width) {
    uint32_t bx = d3d8_format_block_dim_x(fmt);
    uint32_t bs = d3d8_format_block_size(fmt);
    uint32_t blocks_w;
    uint32_t pitch;
    if (bx == 0u || bs == 0u || width == 0u) {
        return 0u;
    }
    blocks_w = (width + bx - 1u) / bx;
    if (blocks_w == 0u) {
        blocks_w = 1u;
    }
    if (d3d8_mul_overflow_u32(blocks_w, bs, &pitch)) {
        return 0u;
    }
    return pitch;
}

WASM_EXPORT uint32_t d3d8_format_surface_size(uint32_t fmt, uint32_t width, uint32_t height) {
    uint32_t by = d3d8_format_block_dim_y(fmt);
    uint32_t pitch;
    uint32_t rows;
    uint32_t total;
    if (by == 0u || width == 0u || height == 0u) {
        return 0u;
    }
    pitch = d3d8_format_row_pitch(fmt, width);
    if (pitch == 0u) {
        return 0u;
    }
    rows = (height + by - 1u) / by;
    if (rows == 0u) {
        rows = 1u;
    }
    if (d3d8_mul_overflow_u32(pitch, rows, &total)) {
        return 0u;
    }
    return total;
}

WASM_EXPORT uint32_t d3d8_calc_mip_levels(uint32_t width, uint32_t height, uint32_t depth) {
    uint32_t m = width;
    uint32_t levels = 1u;
    if (width == 0u || height == 0u) {
        return 0u;
    }
    if (height > m) {
        m = height;
    }
    if (depth > m) {
        m = depth;
    }
    while (m > 1u) {
        m >>= 1u;
        levels++;
    }
    return levels;
}

WASM_EXPORT uint32_t d3d8_format_mip_chain_size(
    uint32_t fmt, uint32_t width, uint32_t height, uint32_t levels) {
    uint32_t max_levels = d3d8_calc_mip_levels(width, height, 1u);
    uint32_t count;
    uint32_t i;
    uint32_t w = width;
    uint32_t h = height;
    uint32_t total = 0u;
    if (max_levels == 0u || !d3d8_format_is_valid(fmt)) {
        return 0u;
    }
    count = (levels == 0u || levels > max_levels) ? max_levels : levels;
    for (i = 0u; i < count; i++) {
        uint32_t sz = d3d8_format_surface_size(fmt, w, h);
        if (sz == 0u || (0xFFFFFFFFu - total) < sz) {
            return 0u;
        }
        total += sz;
        w = w > 1u ? (w >> 1u) : 1u;
        h = h > 1u ? (h >> 1u) : 1u;
    }
    return total;
}

WASM_EXPORT uint32_t d3d8_format_volume_size(
    uint32_t fmt, uint32_t width, uint32_t height, uint32_t depth, uint32_t levels) {
    uint32_t max_levels;
    uint32_t count;
    uint32_t i;
    uint32_t w = width;
    uint32_t h = height;
    uint32_t d = depth;
    uint32_t total = 0u;
    if (width == 0u || height == 0u || depth == 0u || !d3d8_format_is_valid(fmt)) {
        return 0u;
    }
    max_levels = d3d8_calc_mip_levels(width, height, depth);
    count = (levels == 0u || levels > max_levels) ? max_levels : levels;
    for (i = 0u; i < count; i++) {
        uint32_t slice = d3d8_format_surface_size(fmt, w, h);
        uint32_t vol;
        if (slice == 0u || d3d8_mul_overflow_u32(slice, d, &vol) || (0xFFFFFFFFu - total) < vol) {
            return 0u;
        }
        total += vol;
        w = w > 1u ? (w >> 1u) : 1u;
        h = h > 1u ? (h >> 1u) : 1u;
        d = d > 1u ? (d >> 1u) : 1u;
    }
    return total;
}

/* ---- D3DFVF stride & component offset calculator ---- */

WASM_EXPORT uint32_t d3d8_fvf_tex_count(uint32_t fvf) {
    return (fvf & D3DFVF_TEXCOUNT_MASK) >> D3DFVF_TEXCOUNT_SHIFT;
}

WASM_EXPORT uint32_t d3d8_fvf_blend_count(uint32_t fvf) {
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    switch (pos) {
        case D3DFVF_XYZB1: return 1u;
        case D3DFVF_XYZB2: return 2u;
        case D3DFVF_XYZB3: return 3u;
        case D3DFVF_XYZB4: return 4u;
        case D3DFVF_XYZB5: return 5u;
        default:           return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_fvf_has_rhw(uint32_t fvf) {
    return ((fvf & D3DFVF_POSITION_MASK) == D3DFVF_XYZRHW) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d8_fvf_tex_size(uint32_t fvf, uint32_t stage) {
    uint32_t code;
    if (stage >= 8u) {
        return 0u;
    }
    code = (fvf >> (stage * 2u + 16u)) & 0x3u;
    switch (code) {
        case D3DFVF_TEXTUREFORMAT1: return 4u;
        case D3DFVF_TEXTUREFORMAT2: return 8u;
        case D3DFVF_TEXTUREFORMAT3: return 12u;
        case D3DFVF_TEXTUREFORMAT4: return 16u;
        default:                    return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_fvf_validate(uint32_t fvf) {
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    uint32_t tex_count = d3d8_fvf_tex_count(fvf);
    if ((fvf & (D3DFVF_RESERVED0 | D3DFVF_RESERVED2)) != 0u) {
        return 0u;
    }
    if (pos != D3DFVF_XYZ && pos != D3DFVF_XYZRHW &&
        pos != D3DFVF_XYZB1 && pos != D3DFVF_XYZB2 &&
        pos != D3DFVF_XYZB3 && pos != D3DFVF_XYZB4 &&
        pos != D3DFVF_XYZB5) {
        return 0u;
    }
    if (pos == D3DFVF_XYZRHW && (fvf & D3DFVF_NORMAL) != 0u) {
        return 0u;
    }
    if (tex_count > 8u) {
        return 0u;
    }
    if ((fvf & D3DFVF_LASTBETA_UBYTE4) != 0u && d3d8_fvf_blend_count(fvf) == 0u) {
        return 0u;
    }
    return 1u;
}

static uint32_t fvf_position_bytes(uint32_t fvf) {
    uint32_t pos = fvf & D3DFVF_POSITION_MASK;
    if (pos == D3DFVF_XYZRHW) {
        return 16u;
    }
    if (pos == D3DFVF_XYZ) {
        return 12u;
    }
    if (pos == D3DFVF_XYZB1) {
        return 12u + 4u;
    }
    if (pos == D3DFVF_XYZB2) {
        return 12u + 8u;
    }
    if (pos == D3DFVF_XYZB3) {
        return 12u + 12u;
    }
    if (pos == D3DFVF_XYZB4) {
        return 12u + 16u;
    }
    if (pos == D3DFVF_XYZB5) {
        return 12u + 20u;
    }
    return 0u;
}

WASM_EXPORT int32_t d3d8_fvf_pos_offset(uint32_t fvf) {
    return fvf_position_bytes(fvf) > 0u ? 0 : -1;
}

WASM_EXPORT int32_t d3d8_fvf_normal_offset(uint32_t fvf) {
    if ((fvf & D3DFVF_NORMAL) == 0u) {
        return -1;
    }
    return (int32_t)fvf_position_bytes(fvf);
}

WASM_EXPORT int32_t d3d8_fvf_psize_offset(uint32_t fvf) {
    uint32_t off;
    if ((fvf & D3DFVF_PSIZE) == 0u) {
        return -1;
    }
    off = fvf_position_bytes(fvf);
    if ((fvf & D3DFVF_NORMAL) != 0u) {
        off += 12u;
    }
    return (int32_t)off;
}

WASM_EXPORT int32_t d3d8_fvf_diffuse_offset(uint32_t fvf) {
    uint32_t off;
    if ((fvf & D3DFVF_DIFFUSE) == 0u) {
        return -1;
    }
    off = fvf_position_bytes(fvf);
    if ((fvf & D3DFVF_NORMAL) != 0u) {
        off += 12u;
    }
    if ((fvf & D3DFVF_PSIZE) != 0u) {
        off += 4u;
    }
    return (int32_t)off;
}

WASM_EXPORT int32_t d3d8_fvf_specular_offset(uint32_t fvf) {
    uint32_t off;
    if ((fvf & D3DFVF_SPECULAR) == 0u) {
        return -1;
    }
    off = fvf_position_bytes(fvf);
    if ((fvf & D3DFVF_NORMAL) != 0u) {
        off += 12u;
    }
    if ((fvf & D3DFVF_PSIZE) != 0u) {
        off += 4u;
    }
    if ((fvf & D3DFVF_DIFFUSE) != 0u) {
        off += 4u;
    }
    return (int32_t)off;
}

WASM_EXPORT int32_t d3d8_fvf_tex_offset(uint32_t fvf, uint32_t stage) {
    uint32_t tex_count = d3d8_fvf_tex_count(fvf);
    uint32_t off;
    uint32_t i;
    if (stage >= tex_count || tex_count > 8u) {
        return -1;
    }
    off = fvf_position_bytes(fvf);
    if ((fvf & D3DFVF_NORMAL) != 0u) {
        off += 12u;
    }
    if ((fvf & D3DFVF_PSIZE) != 0u) {
        off += 4u;
    }
    if ((fvf & D3DFVF_DIFFUSE) != 0u) {
        off += 4u;
    }
    if ((fvf & D3DFVF_SPECULAR) != 0u) {
        off += 4u;
    }
    for (i = 0u; i < stage; i++) {
        off += d3d8_fvf_tex_size(fvf, i);
    }
    return (int32_t)off;
}

WASM_EXPORT uint32_t d3d8_fvf_vertex_size(uint32_t fvf) {
    uint32_t off = fvf_position_bytes(fvf);
    uint32_t tex_count = d3d8_fvf_tex_count(fvf);
    uint32_t i;
    if ((fvf & D3DFVF_NORMAL) != 0u) {
        off += 12u;
    }
    if ((fvf & D3DFVF_PSIZE) != 0u) {
        off += 4u;
    }
    if ((fvf & D3DFVF_DIFFUSE) != 0u) {
        off += 4u;
    }
    if ((fvf & D3DFVF_SPECULAR) != 0u) {
        off += 4u;
    }
    for (i = 0u; i < tex_count && i < 8u; i++) {
        off += d3d8_fvf_tex_size(fvf, i);
    }
    return off;
}

/* Writes 8 x int32_t layout record:
 * [stride, pos_off, normal_off, psize_off, diffuse_off, specular_off, tex0_off, tex_count]
 */
WASM_EXPORT uint32_t d3d8_fvf_write_layout(uint32_t fvf, uintptr_t out_ptr, uint32_t out_bytes) {
    int32_t *out = (int32_t *)out_ptr;
    if (out_ptr == 0u || out_bytes < 32u) {
        return E_INVALIDARG;
    }
    out[0] = (int32_t)d3d8_fvf_vertex_size(fvf);
    out[1] = d3d8_fvf_pos_offset(fvf);
    out[2] = d3d8_fvf_normal_offset(fvf);
    out[3] = d3d8_fvf_psize_offset(fvf);
    out[4] = d3d8_fvf_diffuse_offset(fvf);
    out[5] = d3d8_fvf_specular_offset(fvf);
    out[6] = d3d8_fvf_tex_offset(fvf, 0u);
    out[7] = (int32_t)d3d8_fvf_tex_count(fvf);
    return S_OK;
}

/* ---- Primitive count validation & vertex count math ---- */

WASM_EXPORT uint32_t d3d8_validate_primitive_count(uint32_t prim_type, uint32_t prim_count) {
    if (prim_count == 0u || prim_count > D3D8_MAX_PRIMITIVE_COUNT) {
        return 0u;
    }
    switch (prim_type) {
        case D3DPT_POINTLIST:
        case D3DPT_LINELIST:
        case D3DPT_LINESTRIP:
        case D3DPT_TRIANGLELIST:
        case D3DPT_TRIANGLESTRIP:
        case D3DPT_TRIANGLEFAN:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_prim_vertex_count(uint32_t prim_type, uint32_t prim_count) {
    uint32_t out = 0u;
    if (!d3d8_validate_primitive_count(prim_type, prim_count)) {
        return 0u;
    }
    switch (prim_type) {
        case D3DPT_POINTLIST:
            return prim_count;
        case D3DPT_LINELIST:
            return d3d8_mul_overflow_u32(prim_count, 2u, &out) ? 0u : out;
        case D3DPT_LINESTRIP:
            return prim_count < 0xFFFFFFFFu ? prim_count + 1u : 0u;
        case D3DPT_TRIANGLELIST:
            return d3d8_mul_overflow_u32(prim_count, 3u, &out) ? 0u : out;
        case D3DPT_TRIANGLESTRIP:
        case D3DPT_TRIANGLEFAN:
            return prim_count <= 0xFFFFFFFDu ? prim_count + 2u : 0u;
        default:
            return 0u;
    }
}

/* ---- Render-state & texture-stage-state validation & defaults ---- */

WASM_EXPORT uint32_t d3d8_is_valid_render_state(uint32_t state) {
    if (state >= D3DRS_WRAP0 && state <= D3DRS_WRAP7) {
        return 1u;
    }
    switch (state) {
        case D3DRS_ZENABLE:
        case D3DRS_FILLMODE:
        case D3DRS_SHADEMODE:
        case D3DRS_LINEPATTERN:
        case D3DRS_ZWRITEENABLE:
        case D3DRS_ALPHATESTENABLE:
        case D3DRS_LASTPIXEL:
        case D3DRS_SRCBLEND:
        case D3DRS_DESTBLEND:
        case D3DRS_CULLMODE:
        case D3DRS_ZFUNC:
        case D3DRS_ALPHAREF:
        case D3DRS_ALPHAFUNC:
        case D3DRS_DITHERENABLE:
        case D3DRS_ALPHABLENDENABLE:
        case D3DRS_FOGENABLE:
        case D3DRS_SPECULARENABLE:
        case D3DRS_ZVISIBLE:
        case D3DRS_FOGCOLOR:
        case D3DRS_FOGTABLEMODE:
        case D3DRS_FOGSTART:
        case D3DRS_FOGEND:
        case D3DRS_FOGDENSITY:
        case D3DRS_EDGEANTIALIAS:
        case D3DRS_ZBIAS:
        case D3DRS_RANGEFOGENABLE:
        case D3DRS_STENCILENABLE:
        case D3DRS_STENCILFAIL:
        case D3DRS_STENCILZFAIL:
        case D3DRS_STENCILPASS:
        case D3DRS_STENCILFUNC:
        case D3DRS_STENCILREF:
        case D3DRS_STENCILMASK:
        case D3DRS_STENCILWRITEMASK:
        case D3DRS_TEXTUREFACTOR:
        case D3DRS_CLIPPING:
        case D3DRS_LIGHTING:
        case D3DRS_AMBIENT:
        case D3DRS_FOGVERTEXMODE:
        case D3DRS_COLORVERTEX:
        case D3DRS_LOCALVIEWER:
        case D3DRS_NORMALIZENORMALS:
        case D3DRS_DIFFUSEMATERIALSOURCE:
        case D3DRS_SPECULARMATERIALSOURCE:
        case D3DRS_AMBIENTMATERIALSOURCE:
        case D3DRS_EMISSIVEMATERIALSOURCE:
        case D3DRS_VERTEXBLEND:
        case D3DRS_CLIPPLANEENABLE:
        case D3DRS_SOFTWAREVERTEXPROCESSING:
        case D3DRS_POINTSIZE:
        case D3DRS_POINTSIZE_MIN:
        case D3DRS_POINTSPRITEENABLE:
        case D3DRS_POINTSCALEENABLE:
        case D3DRS_POINTSCALE_A:
        case D3DRS_POINTSCALE_B:
        case D3DRS_POINTSCALE_C:
        case D3DRS_MULTISAMPLEANTIALIAS:
        case D3DRS_MULTISAMPLEMASK:
        case D3DRS_PATCHEDGESTYLE:
        case D3DRS_PATCHSEGMENTS:
        case D3DRS_DEBUGMONITORTOKEN:
        case D3DRS_POINTSIZE_MAX:
        case D3DRS_INDEXEDVERTEXBLENDENABLE:
        case D3DRS_COLORWRITEENABLE:
        case D3DRS_TWEENFACTOR:
        case D3DRS_BLENDOP:
        case D3DRS_POSITIONORDER:
        case D3DRS_NORMALORDER:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_validate_render_state_value(uint32_t state, uint32_t value) {
    if (!d3d8_is_valid_render_state(state)) {
        return 0u;
    }
    switch (state) {
        case D3DRS_ZENABLE:
            return value <= 2u ? 1u : 0u;
        case D3DRS_FILLMODE:
            return (value >= D3DFILL_POINT && value <= D3DFILL_SOLID) ? 1u : 0u;
        case D3DRS_SHADEMODE:
            return (value >= D3DSHADE_FLAT && value <= D3DSHADE_PHONG) ? 1u : 0u;
        case D3DRS_SRCBLEND:
        case D3DRS_DESTBLEND:
            return (value >= D3DBLEND_ZERO && value <= D3DBLEND_BOTHINVSRCALPHA) ? 1u : 0u;
        case D3DRS_CULLMODE:
            return (value >= D3DCULL_NONE && value <= D3DCULL_CCW) ? 1u : 0u;
        case D3DRS_ZFUNC:
        case D3DRS_ALPHAFUNC:
        case D3DRS_STENCILFUNC:
            return (value >= D3DCMP_NEVER && value <= D3DCMP_ALWAYS) ? 1u : 0u;
        case D3DRS_STENCILFAIL:
        case D3DRS_STENCILZFAIL:
        case D3DRS_STENCILPASS:
            return (value >= D3DSTENCILOP_KEEP && value <= D3DSTENCILOP_DECR) ? 1u : 0u;
        case D3DRS_BLENDOP:
            return (value >= D3DBLENDOP_ADD && value <= D3DBLENDOP_MAX) ? 1u : 0u;
        case D3DRS_ALPHAREF:
            return value <= 255u ? 1u : 0u;
        case D3DRS_ZBIAS:
            return value <= 16u ? 1u : 0u;
        case D3DRS_COLORWRITEENABLE:
            return (value & ~0xFu) == 0u ? 1u : 0u;
        case D3DRS_VERTEXBLEND:
            return (value <= 3u || value == 255u) ? 1u : 0u;
        case D3DRS_ZWRITEENABLE:
        case D3DRS_ALPHATESTENABLE:
        case D3DRS_LASTPIXEL:
        case D3DRS_DITHERENABLE:
        case D3DRS_ALPHABLENDENABLE:
        case D3DRS_FOGENABLE:
        case D3DRS_SPECULARENABLE:
        case D3DRS_RANGEFOGENABLE:
        case D3DRS_STENCILENABLE:
        case D3DRS_CLIPPING:
        case D3DRS_LIGHTING:
        case D3DRS_COLORVERTEX:
        case D3DRS_LOCALVIEWER:
        case D3DRS_NORMALIZENORMALS:
        case D3DRS_SOFTWAREVERTEXPROCESSING:
        case D3DRS_POINTSPRITEENABLE:
        case D3DRS_POINTSCALEENABLE:
        case D3DRS_MULTISAMPLEANTIALIAS:
        case D3DRS_INDEXEDVERTEXBLENDENABLE:
            return value <= 1u ? 1u : 0u;
        default:
            return 1u;
    }
}

WASM_EXPORT uint32_t d3d8_default_render_state(uint32_t state) {
    switch (state) {
        case D3DRS_ZENABLE:                return 1u;
        case D3DRS_FILLMODE:               return D3DFILL_SOLID;
        case D3DRS_SHADEMODE:              return D3DSHADE_GOURAUD;
        case D3DRS_ZWRITEENABLE:           return 1u;
        case D3DRS_ALPHATESTENABLE:        return 0u;
        case D3DRS_LASTPIXEL:              return 1u;
        case D3DRS_SRCBLEND:               return D3DBLEND_ONE;
        case D3DRS_DESTBLEND:              return D3DBLEND_ZERO;
        case D3DRS_CULLMODE:               return D3DCULL_CCW;
        case D3DRS_ZFUNC:                  return D3DCMP_LESSEQUAL;
        case D3DRS_ALPHAREF:               return 0u;
        case D3DRS_ALPHAFUNC:              return D3DCMP_ALWAYS;
        case D3DRS_DITHERENABLE:           return 0u;
        case D3DRS_ALPHABLENDENABLE:       return 0u;
        case D3DRS_FOGENABLE:              return 0u;
        case D3DRS_SPECULARENABLE:         return 0u;
        case D3DRS_FOGSTART:               return d3d8_f32_bits(0.0f);
        case D3DRS_FOGEND:                 return d3d8_f32_bits(1.0f);
        case D3DRS_FOGDENSITY:             return d3d8_f32_bits(1.0f);
        case D3DRS_STENCILFAIL:
        case D3DRS_STENCILZFAIL:
        case D3DRS_STENCILPASS:            return D3DSTENCILOP_KEEP;
        case D3DRS_STENCILFUNC:            return D3DCMP_ALWAYS;
        case D3DRS_STENCILMASK:
        case D3DRS_STENCILWRITEMASK:       return 0xFFFFFFFFu;
        case D3DRS_TEXTUREFACTOR:          return 0xFFFFFFFFu;
        case D3DRS_CLIPPING:               return 1u;
        case D3DRS_LIGHTING:               return 1u;
        case D3DRS_AMBIENT:                return 0x00000000u;
        case D3DRS_COLORVERTEX:            return 1u;
        case D3DRS_LOCALVIEWER:            return 1u;
        case D3DRS_DIFFUSEMATERIALSOURCE:  return 1u;
        case D3DRS_SPECULARMATERIALSOURCE: return 2u;
        case D3DRS_AMBIENTMATERIALSOURCE:  return 0u;
        case D3DRS_EMISSIVEMATERIALSOURCE: return 0u;
        case D3DRS_POINTSIZE:              return d3d8_f32_bits(1.0f);
        case D3DRS_POINTSIZE_MIN:          return d3d8_f32_bits(1.0f);
        case D3DRS_POINTSCALE_A:           return d3d8_f32_bits(1.0f);
        case D3DRS_POINTSCALE_B:           return d3d8_f32_bits(0.0f);
        case D3DRS_POINTSCALE_C:           return d3d8_f32_bits(0.0f);
        case D3DRS_MULTISAMPLEANTIALIAS:   return 1u;
        case D3DRS_MULTISAMPLEMASK:        return 0xFFFFFFFFu;
        case D3DRS_PATCHSEGMENTS:          return d3d8_f32_bits(1.0f);
        case D3DRS_POINTSIZE_MAX:          return d3d8_f32_bits(64.0f);
        case D3DRS_COLORWRITEENABLE:       return 0xFu;
        case D3DRS_TWEENFACTOR:            return d3d8_f32_bits(0.0f);
        case D3DRS_BLENDOP:                return D3DBLENDOP_ADD;
        case D3DRS_POSITIONORDER:
        case D3DRS_NORMALORDER:            return 3u; /* D3DORDER_CUBIC */
        default:                           return 0u;
    }
}

WASM_EXPORT uint32_t d3d8_is_valid_tss(uint32_t type) {
    return (type >= D3DTSS_COLOROP && type <= D3DTSS_RESULTARG && type != 12u) ? 1u : 0u;
}

WASM_EXPORT uint32_t d3d8_validate_tss_value(uint32_t type, uint32_t value) {
    if (!d3d8_is_valid_tss(type)) {
        return 0u;
    }
    switch (type) {
        case D3DTSS_COLOROP:
        case D3DTSS_ALPHAOP:
            return (value >= D3DTOP_DISABLE && value <= D3DTOP_LERP) ? 1u : 0u;
        case D3DTSS_ADDRESSU:
        case D3DTSS_ADDRESSV:
        case D3DTSS_ADDRESSW:
            return (value >= D3DTADDRESS_WRAP && value <= D3DTADDRESS_MIRRORONCE) ? 1u : 0u;
        case D3DTSS_MAGFILTER:
        case D3DTSS_MINFILTER:
        case D3DTSS_MIPFILTER:
            return value <= D3DTEXF_GAUSSIANCUBIC ? 1u : 0u;
        case D3DTSS_MAXANISOTROPY:
            return (value >= 1u && value <= 16u) ? 1u : 0u;
        case D3DTSS_COLORARG0:
        case D3DTSS_COLORARG1:
        case D3DTSS_COLORARG2:
        case D3DTSS_ALPHAARG0:
        case D3DTSS_ALPHAARG1:
        case D3DTSS_ALPHAARG2:
            return (value & D3DTA_SELECTMASK) <= D3DTA_TEMP ? 1u : 0u;
        case D3DTSS_RESULTARG:
            return (value == D3DTA_CURRENT || value == D3DTA_TEMP) ? 1u : 0u;
        default:
            return 1u;
    }
}

WASM_EXPORT uint32_t d3d8_default_tss(uint32_t stage, uint32_t type) {
    switch (type) {
        case D3DTSS_COLOROP:      return stage == 0u ? D3DTOP_MODULATE : D3DTOP_DISABLE;
        case D3DTSS_COLORARG1:    return D3DTA_TEXTURE;
        case D3DTSS_COLORARG2:    return D3DTA_CURRENT;
        case D3DTSS_ALPHAOP:      return stage == 0u ? D3DTOP_SELECTARG1 : D3DTOP_DISABLE;
        case D3DTSS_ALPHAARG1:    return D3DTA_TEXTURE;
        case D3DTSS_ALPHAARG2:    return D3DTA_CURRENT;
        case D3DTSS_TEXCOORDINDEX:return stage;
        case D3DTSS_ADDRESSU:
        case D3DTSS_ADDRESSV:
        case D3DTSS_ADDRESSW:     return D3DTADDRESS_WRAP;
        case D3DTSS_MAGFILTER:
        case D3DTSS_MINFILTER:    return D3DTEXF_POINT;
        case D3DTSS_MIPFILTER:    return D3DTEXF_NONE;
        case D3DTSS_MAXANISOTROPY:return 1u;
        case D3DTSS_COLORARG0:
        case D3DTSS_ALPHAARG0:
        case D3DTSS_RESULTARG:    return D3DTA_CURRENT;
        default:                  return 0u;
    }
}

/* ---- Adapter, format checks & D3DCAPS8 ---- */

WASM_EXPORT uint32_t d3d8_get_adapter_count(void) {
    return 1u;
}

WASM_EXPORT uint32_t d3d8_get_adapter_display_mode(uint32_t adapter, uintptr_t out_ptr, uint32_t out_bytes) {
    uint32_t *out = (uint32_t *)out_ptr;
    if (adapter != 0u) {
        return D3DERR_INVALIDCALL;
    }
    if (out_ptr == 0u || out_bytes < 16u) {
        return E_INVALIDARG;
    }
    out[0] = 1024u;
    out[1] = 768u;
    out[2] = 60u;
    out[3] = D3DFMT_X8R8G8B8;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_check_device_type(
    uint32_t adapter, uint32_t dev_type, uint32_t display_fmt,
    uint32_t back_fmt, uint32_t windowed) {
    if (adapter != 0u) {
        return D3DERR_INVALIDCALL;
    }
    if (dev_type != D3DDEVTYPE_HAL && dev_type != D3DDEVTYPE_REF && dev_type != D3DDEVTYPE_SW) {
        return D3DERR_INVALIDCALL;
    }
    if (display_fmt != D3DFMT_X8R8G8B8 && display_fmt != D3DFMT_R5G6B5 &&
        display_fmt != D3DFMT_X1R5G5B5) {
        return D3DERR_NOTAVAILABLE;
    }
    if (back_fmt == D3DFMT_A8R8G8B8 || back_fmt == D3DFMT_X8R8G8B8 ||
        back_fmt == D3DFMT_R5G6B5 || back_fmt == D3DFMT_X1R5G5B5 ||
        back_fmt == D3DFMT_A1R5G5B5) {
        if (!windowed && back_fmt != display_fmt &&
            !(display_fmt == D3DFMT_X8R8G8B8 && back_fmt == D3DFMT_A8R8G8B8)) {
            return D3DERR_NOTAVAILABLE;
        }
        return S_OK;
    }
    return D3DERR_NOTAVAILABLE;
}

WASM_EXPORT uint32_t d3d8_check_device_format(
    uint32_t adapter, uint32_t dev_type, uint32_t adapter_fmt,
    uint32_t usage, uint32_t res_type, uint32_t check_fmt) {
    if (adapter != 0u || (dev_type < D3DDEVTYPE_HAL || dev_type > D3DDEVTYPE_SW)) {
        return D3DERR_INVALIDCALL;
    }
    if (!d3d8_format_is_valid(adapter_fmt) || !d3d8_format_is_valid(check_fmt)) {
        return D3DERR_NOTAVAILABLE;
    }
    if ((usage & D3DUSAGE_DEPTHSTENCIL) != 0u) {
        return d3d8_format_is_depth_stencil(check_fmt) ? S_OK : D3DERR_NOTAVAILABLE;
    }
    if ((usage & D3DUSAGE_RENDERTARGET) != 0u) {
        if (check_fmt == D3DFMT_A8R8G8B8 || check_fmt == D3DFMT_X8R8G8B8 ||
            check_fmt == D3DFMT_R5G6B5 || check_fmt == D3DFMT_X1R5G5B5 ||
            check_fmt == D3DFMT_A1R5G5B5) {
            return S_OK;
        }
        return D3DERR_NOTAVAILABLE;
    }
    if (res_type == D3DRTYPE_INDEXBUFFER) {
        return (check_fmt == D3DFMT_INDEX16 || check_fmt == D3DFMT_INDEX32)
                   ? S_OK
                   : D3DERR_NOTAVAILABLE;
    }
    if (res_type == D3DRTYPE_VERTEXBUFFER) {
        return check_fmt == D3DFMT_VERTEXDATA ? S_OK : D3DERR_NOTAVAILABLE;
    }
    if (res_type == D3DRTYPE_TEXTURE || res_type == D3DRTYPE_CUBETEXTURE ||
        res_type == D3DRTYPE_VOLUMETEXTURE || res_type == D3DRTYPE_SURFACE) {
        if (d3d8_format_is_depth_stencil(check_fmt) ||
            check_fmt == D3DFMT_INDEX16 || check_fmt == D3DFMT_INDEX32 ||
            check_fmt == D3DFMT_VERTEXDATA) {
            return D3DERR_NOTAVAILABLE;
        }
        return S_OK;
    }
    return D3DERR_INVALIDCALL;
}

WASM_EXPORT uint32_t d3d8_check_depth_stencil_match(
    uint32_t adapter, uint32_t dev_type, uint32_t adapter_fmt,
    uint32_t rt_fmt, uint32_t ds_fmt) {
    if (adapter != 0u || (dev_type < D3DDEVTYPE_HAL || dev_type > D3DDEVTYPE_SW)) {
        return D3DERR_INVALIDCALL;
    }
    if (!d3d8_format_is_valid(adapter_fmt) || !d3d8_format_is_valid(rt_fmt)) {
        return D3DERR_NOTAVAILABLE;
    }
    if (!d3d8_format_is_depth_stencil(ds_fmt)) {
        return D3DERR_NOTAVAILABLE;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_check_device_multisample_type(
    uint32_t adapter, uint32_t dev_type, uint32_t surface_fmt,
    uint32_t windowed, uint32_t ms_type) {
    (void)windowed;
    if (adapter != 0u || (dev_type < D3DDEVTYPE_HAL || dev_type > D3DDEVTYPE_SW)) {
        return D3DERR_INVALIDCALL;
    }
    if (!d3d8_format_is_valid(surface_fmt)) {
        return D3DERR_NOTAVAILABLE;
    }
    /* Support NONE (0), 2x (2), 4x (4) matching common DX8 hardware caps. */
    if (ms_type == 0u || ms_type == 2u || ms_type == 4u) {
        return S_OK;
    }
    return D3DERR_NOTAVAILABLE;
}

/* Writes a 40-word (160-byte) D3DCAPS8 summary record. */
WASM_EXPORT uint32_t d3d8_get_device_caps(
    uint32_t adapter, uint32_t dev_type, uintptr_t out_ptr, uint32_t out_bytes) {
    uint32_t *out = (uint32_t *)out_ptr;
    if (adapter != 0u) {
        return D3DERR_INVALIDCALL;
    }
    if (dev_type != D3DDEVTYPE_HAL && dev_type != D3DDEVTYPE_REF && dev_type != D3DDEVTYPE_SW) {
        return D3DERR_INVALIDCALL;
    }
    if (out_ptr == 0u || out_bytes < 160u) {
        return E_INVALIDARG;
    }
    d3d8_memzero(out, 160u);
    out[0]  = dev_type;                 /* DeviceType */
    out[1]  = adapter;                  /* AdapterOrdinal */
    out[2]  = 0x00020000u;              /* Caps: D3DCAPS_READ_SCANLINE */
    out[3]  = 0x20020000u;              /* Caps2: FULLSCREENGAMMA | DYNAMICTEXTURES */
    out[4]  = 0x00000000u;              /* Caps3 */
    out[5]  = 0x8000000Fu;              /* PresentationIntervals: IMMEDIATE | ONE..FOUR */
    out[6]  = 0x00000001u;              /* CursorCaps: COLOR */
    out[7]  = 0x001BBEF0u;              /* DevCaps: HWTRANSFORMANDLIGHT | PUREDEVICE | DRAWPRIMITIVES2EX */
    out[8]  = 0x000003F2u;              /* PrimitiveMiscCaps */
    out[9]  = 0x000311F3u;              /* RasterCaps */
    out[10] = 0x000000FFu;              /* ZCmpCaps: all 8 compare funcs */
    out[11] = 0x00001FFFu;              /* SrcBlendCaps */
    out[12] = 0x00001FFFu;              /* DestBlendCaps */
    out[13] = 0x000000FFu;              /* AlphaCmpCaps */
    out[14] = 0x00084208u;              /* ShadeCaps */
    out[15] = 0x0001FFFFu;              /* TextureCaps: perspective, pow2, alpha, cube, volume, mip */
    out[16] = 0x00070700u;              /* TextureFilterCaps */
    out[17] = 0x00070700u;              /* CubeTextureFilterCaps */
    out[18] = 0x00070700u;              /* VolumeTextureFilterCaps */
    out[19] = 0x0000003Fu;              /* TextureAddressCaps */
    out[20] = 0x0000003Fu;              /* VolumeTextureAddressCaps */
    out[21] = 0x0000001Fu;              /* LineCaps */
    out[22] = D3D8_MAX_TEXTURE_DIM;     /* MaxTextureWidth */
    out[23] = D3D8_MAX_TEXTURE_DIM;     /* MaxTextureHeight */
    out[24] = D3D8_MAX_VOLUME_DIM;      /* MaxVolumeExtent */
    out[25] = 8192u;                    /* MaxTextureRepeat */
    out[26] = D3D8_MAX_TEXTURE_DIM;     /* MaxTextureAspectRatio */
    out[27] = 16u;                      /* MaxAnisotropy */
    out[28] = d3d8_f32_bits(1e10f);     /* MaxVertexW */
    out[29] = D3D8_MAX_ACTIVE_LIGHTS;   /* MaxActiveLights */
    out[30] = 6u;                       /* MaxUserClipPlanes */
    out[31] = 4u;                       /* MaxVertexBlendMatrices */
    out[32] = 0u;                       /* MaxVertexBlendMatrixIndex */
    out[33] = D3D8_MAX_PRIMITIVE_COUNT; /* MaxPrimitiveCount */
    out[34] = D3D8_MAX_VERTEX_INDEX;    /* MaxVertexIndex */
    out[35] = D3D8_MAX_STREAMS;         /* MaxStreams */
    out[36] = 256u;                     /* MaxStreamStride */
    out[37] = D3DVS_VERSION(1u, 1u);    /* VertexShaderVersion: vs_1_1 */
    out[38] = 96u;                      /* MaxVertexShaderConst */
    out[39] = D3DPS_VERSION(1u, 4u);    /* PixelShaderVersion: ps_1_4 */
    return S_OK;
}

/* ---- 4x4 row-major Matrix & Viewport math ---- */

WASM_EXPORT uint32_t d3d8_mat4_identity(uintptr_t out_ptr) {
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity((float *)out_ptr);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_translation(float tx, float ty, float tz, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity(out);
    out[12] = tx;
    out[13] = ty;
    out[14] = tz;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_scaling(float sx, float sy, float sz, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity(out);
    out[0] = sx;
    out[5] = sy;
    out[10] = sz;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_rotation_x(float radians, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    float s = d3d8_sinf(radians);
    float c = d3d8_cosf(radians);
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity(out);
    out[5] = c;
    out[6] = s;
    out[9] = -s;
    out[10] = c;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_rotation_y(float radians, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    float s = d3d8_sinf(radians);
    float c = d3d8_cosf(radians);
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity(out);
    out[0] = c;
    out[2] = -s;
    out[8] = s;
    out[10] = c;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_rotation_z(float radians, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    float s = d3d8_sinf(radians);
    float c = d3d8_cosf(radians);
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_set_identity(out);
    out[0] = c;
    out[1] = s;
    out[4] = -s;
    out[5] = c;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_mul(uintptr_t a_ptr, uintptr_t b_ptr, uintptr_t out_ptr) {
    if (a_ptr == 0u || b_ptr == 0u || out_ptr == 0u) {
        return E_POINTER;
    }
    mat4_mul_internal((const float *)a_ptr, (const float *)b_ptr, (float *)out_ptr);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_transpose(uintptr_t a_ptr, uintptr_t out_ptr) {
    const float *a = (const float *)a_ptr;
    float *out = (float *)out_ptr;
    float tmp[16];
    uint32_t r;
    uint32_t c;
    if (a_ptr == 0u || out_ptr == 0u) {
        return E_POINTER;
    }
    for (r = 0u; r < 4u; r++) {
        for (c = 0u; c < 4u; c++) {
            tmp[c * 4u + r] = a[r * 4u + c];
        }
    }
    d3d8_memcpy_f32(out, tmp, 16u);
    return S_OK;
}

WASM_EXPORT float d3d8_mat4_determinant(uintptr_t m_ptr) {
    const float *m = (const float *)m_ptr;
    float s0, s1, s2, s3, s4, s5;
    float c5, c4, c3, c2, c1, c0;
    if (m_ptr == 0u) {
        return 0.0f;
    }
    s0 = m[0] * m[5] - m[4] * m[1];
    s1 = m[0] * m[6] - m[4] * m[2];
    s2 = m[0] * m[7] - m[4] * m[3];
    s3 = m[1] * m[6] - m[5] * m[2];
    s4 = m[1] * m[7] - m[5] * m[3];
    s5 = m[2] * m[7] - m[6] * m[3];

    c5 = m[10] * m[15] - m[14] * m[11];
    c4 = m[9] * m[15] - m[13] * m[11];
    c3 = m[9] * m[14] - m[13] * m[10];
    c2 = m[8] * m[15] - m[12] * m[11];
    c1 = m[8] * m[14] - m[12] * m[10];
    c0 = m[8] * m[13] - m[12] * m[9];

    return s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
}

WASM_EXPORT uint32_t d3d8_mat4_inverse(uintptr_t m_ptr, uintptr_t out_ptr) {
    const float *m = (const float *)m_ptr;
    float *out = (float *)out_ptr;
    float s0, s1, s2, s3, s4, s5;
    float c5, c4, c3, c2, c1, c0;
    float det;
    float invdet;
    float tmp[16];
    if (m_ptr == 0u || out_ptr == 0u) {
        return E_POINTER;
    }
    s0 = m[0] * m[5] - m[4] * m[1];
    s1 = m[0] * m[6] - m[4] * m[2];
    s2 = m[0] * m[7] - m[4] * m[3];
    s3 = m[1] * m[6] - m[5] * m[2];
    s4 = m[1] * m[7] - m[5] * m[3];
    s5 = m[2] * m[7] - m[6] * m[3];

    c5 = m[10] * m[15] - m[14] * m[11];
    c4 = m[9] * m[15] - m[13] * m[11];
    c3 = m[9] * m[14] - m[13] * m[10];
    c2 = m[8] * m[15] - m[12] * m[11];
    c1 = m[8] * m[14] - m[12] * m[10];
    c0 = m[8] * m[13] - m[12] * m[9];

    det = s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
    if (d3d8_absf(det) < 1e-12f) {
        return E_FAIL;
    }
    invdet = 1.0f / det;

    tmp[0]  = ( m[5]  * c5 - m[6]  * c4 + m[7]  * c3) * invdet;
    tmp[1]  = (-m[1]  * c5 + m[2]  * c4 - m[3]  * c3) * invdet;
    tmp[2]  = ( m[13] * s5 - m[14] * s4 + m[15] * s3) * invdet;
    tmp[3]  = (-m[9]  * s5 + m[10] * s4 - m[11] * s3) * invdet;

    tmp[4]  = (-m[4]  * c5 + m[6]  * c2 - m[7]  * c1) * invdet;
    tmp[5]  = ( m[0]  * c5 - m[2]  * c2 + m[3]  * c1) * invdet;
    tmp[6]  = (-m[12] * s5 + m[14] * s2 - m[15] * s1) * invdet;
    tmp[7]  = ( m[8]  * s5 - m[10] * s2 + m[11] * s1) * invdet;

    tmp[8]  = ( m[4]  * c4 - m[5]  * c2 + m[7]  * c0) * invdet;
    tmp[9]  = (-m[0]  * c4 + m[1]  * c2 - m[3]  * c0) * invdet;
    tmp[10] = ( m[12] * s4 - m[13] * s2 + m[15] * s0) * invdet;
    tmp[11] = (-m[8]  * s4 + m[9]  * s2 - m[11] * s0) * invdet;

    tmp[12] = (-m[4]  * c3 + m[5]  * c1 - m[6]  * c0) * invdet;
    tmp[13] = ( m[0]  * c3 - m[1]  * c1 + m[2]  * c0) * invdet;
    tmp[14] = (-m[12] * s3 + m[13] * s1 - m[14] * s0) * invdet;
    tmp[15] = ( m[8]  * s3 - m[9]  * s1 + m[10] * s0) * invdet;

    d3d8_memcpy_f32(out, tmp, 16u);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_perspective_fov_lh(
    float fov_y_rad, float aspect, float zn, float zf, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    float t;
    float y_scale;
    float x_scale;
    float q;
    if (out_ptr == 0u || aspect <= 0.0f || zf <= zn || fov_y_rad <= 0.0f) {
        return E_INVALIDARG;
    }
    t = d3d8_tanf(fov_y_rad * 0.5f);
    if (d3d8_absf(t) < 1e-7f) {
        return E_INVALIDARG;
    }
    y_scale = 1.0f / t;
    x_scale = y_scale / aspect;
    q = zf / (zf - zn);
    d3d8_memzero(out, 64u);
    out[0] = x_scale;
    out[5] = y_scale;
    out[10] = q;
    out[11] = 1.0f;
    out[14] = -zn * q;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_ortho_lh(
    float w, float h, float zn, float zf, uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    if (out_ptr == 0u || w == 0.0f || h == 0.0f || zf == zn) {
        return E_INVALIDARG;
    }
    d3d8_memzero(out, 64u);
    out[0] = 2.0f / w;
    out[5] = 2.0f / h;
    out[10] = 1.0f / (zf - zn);
    out[14] = -zn / (zf - zn);
    out[15] = 1.0f;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_look_at_lh(
    float eye_x, float eye_y, float eye_z,
    float at_x, float at_y, float at_z,
    float up_x, float up_y, float up_z,
    uintptr_t out_ptr) {
    float *out = (float *)out_ptr;
    float eye[3];
    float diff[3];
    float up[3];
    float zaxis[3];
    float cx[3];
    float xaxis[3];
    float yaxis[3];
    if (out_ptr == 0u) {
        return E_POINTER;
    }
    eye[0] = eye_x; eye[1] = eye_y; eye[2] = eye_z;
    diff[0] = at_x - eye_x; diff[1] = at_y - eye_y; diff[2] = at_z - eye_z;
    up[0] = up_x; up[1] = up_y; up[2] = up_z;
    normalize3(diff, zaxis);
    cross3(up, zaxis, cx);
    normalize3(cx, xaxis);
    cross3(zaxis, xaxis, yaxis);

    out[0] = xaxis[0]; out[1] = yaxis[0]; out[2] = zaxis[0];  out[3] = 0.0f;
    out[4] = xaxis[1]; out[5] = yaxis[1]; out[6] = zaxis[1];  out[7] = 0.0f;
    out[8] = xaxis[2]; out[9] = yaxis[2]; out[10] = zaxis[2]; out[11] = 0.0f;
    out[12] = -dot3(xaxis, eye);
    out[13] = -dot3(yaxis, eye);
    out[14] = -dot3(zaxis, eye);
    out[15] = 1.0f;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_mat4_transform_vec4(
    uintptr_t m_ptr, float x, float y, float z, float w, uintptr_t out_ptr) {
    const float *m = (const float *)m_ptr;
    float *out = (float *)out_ptr;
    uint32_t c;
    if (m_ptr == 0u || out_ptr == 0u) {
        return E_POINTER;
    }
    for (c = 0u; c < 4u; c++) {
        out[c] = x * m[c] + y * m[4u + c] + z * m[8u + c] + w * m[12u + c];
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_viewport_validate(
    uint32_t x, uint32_t y, uint32_t width, uint32_t height,
    float min_z, float max_z, uint32_t rt_width, uint32_t rt_height) {
    if (width == 0u || height == 0u) {
        return 0u;
    }
    if (x >= rt_width || y >= rt_height) {
        return 0u;
    }
    if (x + width > rt_width || y + height > rt_height) {
        return 0u;
    }
    if (min_z < 0.0f || max_z > 1.0f || min_z > max_z) {
        return 0u;
    }
    return 1u;
}

/* Transforms local position (x,y,z,1) by wvp matrix into viewport coordinates [sx, sy, sz, rhw]. */
WASM_EXPORT uint32_t d3d8_viewport_project_point(
    uintptr_t wvp_ptr,
    uint32_t vp_x, uint32_t vp_y, uint32_t vp_w, uint32_t vp_h,
    float min_z, float max_z,
    float x, float y, float z,
    uintptr_t out_ptr) {
    float clip[4];
    float *out = (float *)out_ptr;
    float rhw;
    float ndc_x;
    float ndc_y;
    float ndc_z;
    if (wvp_ptr == 0u || out_ptr == 0u || vp_w == 0u || vp_h == 0u) {
        return E_INVALIDARG;
    }
    d3d8_mat4_transform_vec4(wvp_ptr, x, y, z, 1.0f, (uintptr_t)&clip[0]);
    if (d3d8_absf(clip[3]) < 1e-12f) {
        return E_FAIL;
    }
    rhw = 1.0f / clip[3];
    ndc_x = clip[0] * rhw;
    ndc_y = clip[1] * rhw;
    ndc_z = clip[2] * rhw;
    out[0] = (float)vp_x + (ndc_x * 0.5f + 0.5f) * (float)vp_w;
    out[1] = (float)vp_y + (0.5f - ndc_y * 0.5f) * (float)vp_h;
    out[2] = min_z + ndc_z * (max_z - min_z);
    out[3] = rhw;
    return S_OK;
}

/* ---- Device pool lifecycle ---- */

static void init_device_defaults(D3D8DeviceEntry *dev) {
    uint32_t i;
    uint32_t s;
    for (i = 0u; i < D3DRS_MAX_STORAGE; i++) {
        dev->render_states[i] = d3d8_default_render_state(i);
    }
    for (s = 0u; s < D3D8_TEXTURE_STAGES; s++) {
        for (i = 0u; i < D3DTSS_MAX_STORAGE; i++) {
            dev->tss[s][i] = d3d8_default_tss(s, i);
        }
        dev->textures[s] = 0u;
    }
    for (i = 0u; i < TS_SLOT_COUNT; i++) {
        dev->matrix_top[i] = 0u;
        mat4_set_identity(dev->matrices[i][0]);
    }
    dev->viewport.x = 0u;
    dev->viewport.y = 0u;
    dev->viewport.width = dev->back_width;
    dev->viewport.height = dev->back_height;
    dev->viewport.min_z = 0.0f;
    dev->viewport.max_z = 1.0f;
}

WASM_EXPORT uint32_t d3d8_device_create(
    uint32_t adapter, uint32_t dev_type, uint32_t behavior_flags,
    uint32_t width, uint32_t height, uint32_t back_format) {
    uint32_t i;
    if (adapter != 0u || width == 0u || height == 0u) {
        return 0u;
    }
    if (dev_type != D3DDEVTYPE_HAL && dev_type != D3DDEVTYPE_REF && dev_type != D3DDEVTYPE_SW) {
        return 0u;
    }
    if (!d3d8_format_is_valid(back_format)) {
        return 0u;
    }
    for (i = 0u; i < MAX_DEVICES; i++) {
        if (!g_devices[i].active) {
            D3D8DeviceEntry *dev = &g_devices[i];
            d3d8_memzero(dev, (uint32_t)sizeof(*dev));
            dev->active = 1u;
            dev->ref_count = 1u;
            dev->adapter = adapter;
            dev->dev_type = dev_type;
            dev->behavior_flags = behavior_flags;
            dev->back_width = width;
            dev->back_height = height;
            dev->back_format = back_format;
            init_device_defaults(dev);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_device_add_ref(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return 0u;
    }
    return ++dev->ref_count;
}

WASM_EXPORT uint32_t d3d8_device_release(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return 0u;
    }
    if (dev->ref_count > 0u) {
        dev->ref_count--;
    }
    if (dev->ref_count == 0u) {
        d3d8_memzero(dev, (uint32_t)sizeof(*dev));
        return 0u;
    }
    return dev->ref_count;
}

WASM_EXPORT uint32_t d3d8_device_reset(
    uint32_t dev_id, uint32_t width, uint32_t height, uint32_t back_format) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || width == 0u || height == 0u || !d3d8_format_is_valid(back_format)) {
        return D3DERR_INVALIDCALL;
    }
    dev->back_width = width;
    dev->back_height = height;
    dev->back_format = back_format;
    dev->in_scene = 0u;
    dev->device_lost = 0u;
    dev->recording_sb = 0u;
    init_device_defaults(dev);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_begin_scene(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->device_lost) {
        return D3DERR_DEVICELOST;
    }
    if (dev->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    dev->in_scene = 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_end_scene(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || !dev->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    dev->in_scene = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_clear(
    uint32_t dev_id, uint32_t flags, uint32_t color, float z, uint32_t stencil) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return D3DERR_INVALIDCALL;
    }
    if ((flags & (D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER | D3DCLEAR_STENCIL)) == 0u) {
        return D3DERR_INVALIDCALL;
    }
    if ((flags & D3DCLEAR_TARGET) != 0u) {
        dev->last_clear_color = color;
    }
    if ((flags & D3DCLEAR_ZBUFFER) != 0u) {
        dev->last_clear_z = z;
    }
    if ((flags & D3DCLEAR_STENCIL) != 0u) {
        dev->last_clear_stencil = stencil;
    }
    dev->clear_count++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_present(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->device_lost) {
        return D3DERR_DEVICELOST;
    }
    if (dev->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    dev->present_count++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_viewport(
    uint32_t dev_id, uint32_t x, uint32_t y, uint32_t w, uint32_t h,
    float min_z, float max_z) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return D3DERR_INVALIDCALL;
    }
    if (!d3d8_viewport_validate(x, y, w, h, min_z, max_z, dev->back_width, dev->back_height)) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->recording_sb != 0u) {
        D3D8StateBlockEntry *sb = get_stateblock(dev->recording_sb);
        if (sb) {
            sb->viewport_valid = 1u;
            sb->viewport.x = x;
            sb->viewport.y = y;
            sb->viewport.width = w;
            sb->viewport.height = h;
            sb->viewport.min_z = min_z;
            sb->viewport.max_z = max_z;
            return S_OK;
        }
    }
    dev->viewport.x = x;
    dev->viewport.y = y;
    dev->viewport.width = w;
    dev->viewport.height = h;
    dev->viewport.min_z = min_z;
    dev->viewport.max_z = max_z;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_viewport(uint32_t dev_id, uintptr_t out_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8Viewport *out = (D3D8Viewport *)out_ptr;
    if (!dev || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    *out = dev->viewport;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_transform(uint32_t dev_id, uint32_t state, uintptr_t m_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    int32_t slot = find_transform_slot(state);
    if (!dev || slot < 0 || m_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    d3d8_memcpy_f32(dev->matrices[slot][dev->matrix_top[slot]], (const float *)m_ptr, 16u);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_transform(uint32_t dev_id, uint32_t state, uintptr_t out_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    int32_t slot = find_transform_slot(state);
    if (!dev || slot < 0 || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    d3d8_memcpy_f32((float *)out_ptr, dev->matrices[slot][dev->matrix_top[slot]], 16u);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_multiply_transform(uint32_t dev_id, uint32_t state, uintptr_t m_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    int32_t slot = find_transform_slot(state);
    float *cur;
    if (!dev || slot < 0 || m_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    cur = dev->matrices[slot][dev->matrix_top[slot]];
    mat4_mul_internal((const float *)m_ptr, cur, cur);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_push_transform(uint32_t dev_id, uint32_t state) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    int32_t slot = find_transform_slot(state);
    uint32_t top;
    if (!dev || slot < 0) {
        return D3DERR_INVALIDCALL;
    }
    top = dev->matrix_top[slot];
    if (top + 1u >= MATRIX_STACK_DEPTH) {
        return E_OUTOFMEMORY;
    }
    d3d8_memcpy_f32(dev->matrices[slot][top + 1u], dev->matrices[slot][top], 16u);
    dev->matrix_top[slot] = top + 1u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_pop_transform(uint32_t dev_id, uint32_t state) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    int32_t slot = find_transform_slot(state);
    if (!dev || slot < 0) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->matrix_top[slot] == 0u) {
        return D3DERR_INVALIDCALL;
    }
    dev->matrix_top[slot]--;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_render_state(uint32_t dev_id, uint32_t state, uint32_t value) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || state >= D3DRS_MAX_STORAGE || !d3d8_validate_render_state_value(state, value)) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->recording_sb != 0u) {
        D3D8StateBlockEntry *sb = get_stateblock(dev->recording_sb);
        if (sb) {
            sb_mark_rs(sb, state);
            sb->render_states[state] = value;
            return S_OK;
        }
    }
    dev->render_states[state] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_render_state(uint32_t dev_id, uint32_t state, uintptr_t out_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || state >= D3DRS_MAX_STORAGE || !d3d8_is_valid_render_state(state) || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    *(uint32_t *)out_ptr = dev->render_states[state];
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_tss(
    uint32_t dev_id, uint32_t stage, uint32_t type, uint32_t value) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || stage >= D3D8_TEXTURE_STAGES || type >= D3DTSS_MAX_STORAGE ||
        !d3d8_validate_tss_value(type, value)) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->recording_sb != 0u) {
        D3D8StateBlockEntry *sb = get_stateblock(dev->recording_sb);
        if (sb) {
            sb->tss_valid[stage] |= (1u << type);
            sb->tss[stage][type] = value;
            return S_OK;
        }
    }
    dev->tss[stage][type] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_tss(
    uint32_t dev_id, uint32_t stage, uint32_t type, uintptr_t out_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || stage >= D3D8_TEXTURE_STAGES || type >= D3DTSS_MAX_STORAGE ||
        !d3d8_is_valid_tss(type) || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    *(uint32_t *)out_ptr = dev->tss[stage][type];
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_vertex_shader_fvf(uint32_t dev_id, uint32_t fvf) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || (fvf != 0u && !d3d8_fvf_validate(fvf))) {
        return D3DERR_INVALIDCALL;
    }
    if (dev->recording_sb != 0u) {
        D3D8StateBlockEntry *sb = get_stateblock(dev->recording_sb);
        if (sb) {
            sb->fvf_valid = 1u;
            sb->fvf = fvf;
            return S_OK;
        }
    }
    dev->active_fvf = fvf;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_vertex_shader_fvf(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    return dev ? dev->active_fvf : 0u;
}

WASM_EXPORT uint32_t d3d8_device_set_stream_source(
    uint32_t dev_id, uint32_t stream_num, uint32_t vb_id, uint32_t stride) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || stream_num >= D3D8_MAX_STREAMS) {
        return D3DERR_INVALIDCALL;
    }
    if (vb_id != 0u) {
        D3D8VertexBufferEntry *vb = get_vb(vb_id);
        if (!vb || vb->dev_id != dev_id || stride == 0u) {
            return D3DERR_INVALIDCALL;
        }
    }
    dev->streams[stream_num].vb_id = vb_id;
    dev->streams[stream_num].stride = vb_id != 0u ? stride : 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_indices(
    uint32_t dev_id, uint32_t ib_id, int32_t base_vertex_index) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev) {
        return D3DERR_INVALIDCALL;
    }
    if (ib_id != 0u) {
        D3D8IndexBufferEntry *ib = get_ib(ib_id);
        if (!ib || ib->dev_id != dev_id) {
            return D3DERR_INVALIDCALL;
        }
    }
    dev->active_ib = ib_id;
    dev->base_vertex_index = base_vertex_index;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_set_texture(uint32_t dev_id, uint32_t stage, uint32_t tex_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    if (!dev || stage >= D3D8_TEXTURE_STAGES) {
        return D3DERR_INVALIDCALL;
    }
    if (tex_id != 0u) {
        D3D8TextureEntry *tex = get_texture(tex_id);
        if (!tex || tex->dev_id != dev_id) {
            return D3DERR_INVALIDCALL;
        }
    }
    dev->textures[stage] = tex_id;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_draw_primitive(
    uint32_t dev_id, uint32_t prim_type, uint32_t start_vertex, uint32_t prim_count) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8VertexBufferEntry *vb;
    uint32_t vert_count;
    uint32_t stride;
    uint32_t end_byte;
    if (!dev || !dev->in_scene) {
        return D3DERR_INVALIDCALL;
    }
    vert_count = d3d8_prim_vertex_count(prim_type, prim_count);
    if (vert_count == 0u) {
        return D3DERR_INVALIDCALL;
    }
    vb = get_vb(dev->streams[0].vb_id);
    stride = dev->streams[0].stride;
    if (!vb || stride == 0u) {
        return D3DERR_INVALIDCALL;
    }
    if (start_vertex > 0xFFFFFFFFu - vert_count) {
        return D3DERR_INVALIDCALL;
    }
    if (d3d8_mul_overflow_u32(start_vertex + vert_count, stride, &end_byte)) {
        return D3DERR_INVALIDCALL;
    }
    if (end_byte > vb->length) {
        return D3DERR_INVALIDCALL;
    }
    dev->draw_calls++;
    dev->total_primitives += prim_count;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_draw_indexed_primitive(
    uint32_t dev_id, uint32_t prim_type, uint32_t min_index,
    uint32_t num_vertices, uint32_t start_index, uint32_t prim_count) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8VertexBufferEntry *vb;
    D3D8IndexBufferEntry *ib;
    uint32_t idx_count;
    uint32_t idx_bytes;
    uint32_t end_idx_byte;
    uint32_t stride;
    uint32_t end_vb_byte;
    if (!dev || !dev->in_scene || num_vertices == 0u) {
        return D3DERR_INVALIDCALL;
    }
    idx_count = d3d8_prim_vertex_count(prim_type, prim_count);
    if (idx_count == 0u) {
        return D3DERR_INVALIDCALL;
    }
    vb = get_vb(dev->streams[0].vb_id);
    ib = get_ib(dev->active_ib);
    stride = dev->streams[0].stride;
    if (!vb || !ib || stride == 0u) {
        return D3DERR_INVALIDCALL;
    }
    idx_bytes = ib->format == D3DFMT_INDEX32 ? 4u : 2u;
    if (start_index > 0xFFFFFFFFu - idx_count ||
        d3d8_mul_overflow_u32(start_index + idx_count, idx_bytes, &end_idx_byte) ||
        end_idx_byte > ib->length) {
        return D3DERR_INVALIDCALL;
    }
    if (min_index > 0xFFFFFFFFu - num_vertices ||
        d3d8_mul_overflow_u32(min_index + num_vertices, stride, &end_vb_byte) ||
        end_vb_byte > vb->length) {
        return D3DERR_INVALIDCALL;
    }
    dev->draw_calls++;
    dev->total_primitives += prim_count;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_device_get_draw_calls(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    return dev ? dev->draw_calls : 0u;
}

WASM_EXPORT uint32_t d3d8_device_get_total_primitives(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    return dev ? dev->total_primitives : 0u;
}

WASM_EXPORT uint32_t d3d8_device_get_present_count(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    return dev ? dev->present_count : 0u;
}

WASM_EXPORT uint32_t d3d8_device_get_clear_count(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    return dev ? dev->clear_count : 0u;
}

/* ---- SwapChain pool ---- */

WASM_EXPORT uint32_t d3d8_swapchain_create(
    uint32_t dev_id, uint32_t width, uint32_t height,
    uint32_t format, uint32_t back_buffer_count, uint32_t swap_effect) {
    uint32_t i;
    if (!get_device(dev_id) || width == 0u || height == 0u ||
        !d3d8_format_is_valid(format) || back_buffer_count == 0u || back_buffer_count > 3u) {
        return 0u;
    }
    for (i = 0u; i < MAX_SWAPCHAINS; i++) {
        if (!g_swapchains[i].active) {
            D3D8SwapChainEntry *sc = &g_swapchains[i];
            d3d8_memzero(sc, (uint32_t)sizeof(*sc));
            sc->active = 1u;
            sc->ref_count = 1u;
            sc->dev_id = dev_id;
            sc->width = width;
            sc->height = height;
            sc->format = format;
            sc->back_buffer_count = back_buffer_count;
            sc->swap_effect = swap_effect;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_swapchain_release(uint32_t sc_id) {
    D3D8SwapChainEntry *sc = get_swapchain(sc_id);
    if (!sc) {
        return 0u;
    }
    if (sc->ref_count > 0u) {
        sc->ref_count--;
    }
    if (sc->ref_count == 0u) {
        d3d8_memzero(sc, (uint32_t)sizeof(*sc));
        return 0u;
    }
    return sc->ref_count;
}

WASM_EXPORT uint32_t d3d8_swapchain_present(uint32_t sc_id) {
    D3D8SwapChainEntry *sc = get_swapchain(sc_id);
    if (!sc) {
        return D3DERR_INVALIDCALL;
    }
    sc->present_count++;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_swapchain_get_present_count(uint32_t sc_id) {
    D3D8SwapChainEntry *sc = get_swapchain(sc_id);
    return sc ? sc->present_count : 0u;
}

/* ---- VertexBuffer pool ---- */

WASM_EXPORT uint32_t d3d8_vb_create(
    uint32_t dev_id, uint32_t length, uint32_t usage, uint32_t fvf, uint32_t pool) {
    uint32_t i;
    if (!get_device(dev_id) || length == 0u || pool > D3DPOOL_SCRATCH) {
        return 0u;
    }
    if ((usage & ~D3DUSAGE_VALID_MASK) != 0u) {
        return 0u;
    }
    if (fvf != 0u && !d3d8_fvf_validate(fvf)) {
        return 0u;
    }
    for (i = 0u; i < MAX_VERTEX_BUFFERS; i++) {
        if (!g_vbs[i].active) {
            D3D8VertexBufferEntry *vb = &g_vbs[i];
            d3d8_memzero(vb, (uint32_t)sizeof(*vb));
            vb->active = 1u;
            vb->ref_count = 1u;
            vb->dev_id = dev_id;
            vb->length = length;
            vb->usage = usage;
            vb->fvf = fvf;
            vb->pool = pool;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_vb_release(uint32_t vb_id) {
    D3D8VertexBufferEntry *vb = get_vb(vb_id);
    if (!vb) {
        return 0u;
    }
    if (vb->ref_count > 0u) {
        vb->ref_count--;
    }
    if (vb->ref_count == 0u) {
        d3d8_memzero(vb, (uint32_t)sizeof(*vb));
        return 0u;
    }
    return vb->ref_count;
}

WASM_EXPORT uint32_t d3d8_vb_lock(
    uint32_t vb_id, uint32_t offset, uint32_t size, uint32_t flags) {
    D3D8VertexBufferEntry *vb = get_vb(vb_id);
    uint32_t eff_size;
    if (!vb || vb->locked) {
        return D3DERR_INVALIDCALL;
    }
    if (offset >= vb->length && size > 0u) {
        return D3DERR_INVALIDCALL;
    }
    eff_size = size == 0u ? (vb->length - offset) : size;
    if (offset > vb->length || eff_size > vb->length - offset) {
        return D3DERR_INVALIDCALL;
    }
    vb->locked = 1u;
    vb->lock_offset = offset;
    vb->lock_size = eff_size;
    vb->lock_flags = flags;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_vb_unlock(uint32_t vb_id) {
    D3D8VertexBufferEntry *vb = get_vb(vb_id);
    if (!vb || !vb->locked) {
        return D3DERR_INVALIDCALL;
    }
    vb->locked = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_vb_get_desc(uint32_t vb_id, uintptr_t out_ptr) {
    D3D8VertexBufferEntry *vb = get_vb(vb_id);
    uint32_t *out = (uint32_t *)out_ptr;
    if (!vb || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    out[0] = D3DFMT_VERTEXDATA;
    out[1] = D3DRTYPE_VERTEXBUFFER;
    out[2] = vb->usage;
    out[3] = vb->pool;
    out[4] = vb->length;
    out[5] = vb->fvf;
    return S_OK;
}

/* ---- IndexBuffer pool ---- */

WASM_EXPORT uint32_t d3d8_ib_create(
    uint32_t dev_id, uint32_t length, uint32_t usage, uint32_t format, uint32_t pool) {
    uint32_t i;
    if (!get_device(dev_id) || length == 0u || pool > D3DPOOL_SCRATCH) {
        return 0u;
    }
    if ((usage & ~D3DUSAGE_VALID_MASK) != 0u) {
        return 0u;
    }
    if (format != D3DFMT_INDEX16 && format != D3DFMT_INDEX32) {
        return 0u;
    }
    for (i = 0u; i < MAX_INDEX_BUFFERS; i++) {
        if (!g_ibs[i].active) {
            D3D8IndexBufferEntry *ib = &g_ibs[i];
            d3d8_memzero(ib, (uint32_t)sizeof(*ib));
            ib->active = 1u;
            ib->ref_count = 1u;
            ib->dev_id = dev_id;
            ib->length = length;
            ib->usage = usage;
            ib->format = format;
            ib->pool = pool;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_ib_release(uint32_t ib_id) {
    D3D8IndexBufferEntry *ib = get_ib(ib_id);
    if (!ib) {
        return 0u;
    }
    if (ib->ref_count > 0u) {
        ib->ref_count--;
    }
    if (ib->ref_count == 0u) {
        d3d8_memzero(ib, (uint32_t)sizeof(*ib));
        return 0u;
    }
    return ib->ref_count;
}

WASM_EXPORT uint32_t d3d8_ib_lock(
    uint32_t ib_id, uint32_t offset, uint32_t size, uint32_t flags) {
    D3D8IndexBufferEntry *ib = get_ib(ib_id);
    uint32_t eff_size;
    if (!ib || ib->locked) {
        return D3DERR_INVALIDCALL;
    }
    eff_size = size == 0u ? (ib->length - offset) : size;
    if (offset > ib->length || eff_size > ib->length - offset) {
        return D3DERR_INVALIDCALL;
    }
    ib->locked = 1u;
    ib->lock_offset = offset;
    ib->lock_size = eff_size;
    ib->lock_flags = flags;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_ib_unlock(uint32_t ib_id) {
    D3D8IndexBufferEntry *ib = get_ib(ib_id);
    if (!ib || !ib->locked) {
        return D3DERR_INVALIDCALL;
    }
    ib->locked = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_ib_get_desc(uint32_t ib_id, uintptr_t out_ptr) {
    D3D8IndexBufferEntry *ib = get_ib(ib_id);
    uint32_t *out = (uint32_t *)out_ptr;
    if (!ib || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    out[0] = ib->format;
    out[1] = D3DRTYPE_INDEXBUFFER;
    out[2] = ib->usage;
    out[3] = ib->pool;
    out[4] = ib->length;
    return S_OK;
}

/* ---- Texture pool (2D, Cube, Volume) ---- */

static uint32_t texture_create_common(
    uint32_t dev_id, uint32_t res_type, uint32_t width, uint32_t height,
    uint32_t depth, uint32_t levels, uint32_t usage, uint32_t format, uint32_t pool) {
    uint32_t max_levels;
    uint32_t eff_levels;
    uint32_t total_bytes;
    uint32_t i;
    if (!get_device(dev_id) || width == 0u || height == 0u || depth == 0u ||
        pool > D3DPOOL_SCRATCH || !d3d8_format_is_valid(format)) {
        return 0u;
    }
    if (width > D3D8_MAX_TEXTURE_DIM || height > D3D8_MAX_TEXTURE_DIM ||
        depth > D3D8_MAX_VOLUME_DIM) {
        return 0u;
    }
    if (res_type == D3DRTYPE_CUBETEXTURE && width != height) {
        return 0u;
    }
    max_levels = d3d8_calc_mip_levels(width, height, depth);
    eff_levels = levels == 0u ? max_levels : levels;
    if (eff_levels > max_levels || eff_levels > 32u) {
        return 0u;
    }
    if (res_type == D3DRTYPE_VOLUMETEXTURE) {
        total_bytes = d3d8_format_volume_size(format, width, height, depth, eff_levels);
    } else {
        uint32_t face = d3d8_format_mip_chain_size(format, width, height, eff_levels);
        if (res_type == D3DRTYPE_CUBETEXTURE) {
            if (d3d8_mul_overflow_u32(face, 6u, &total_bytes)) {
                return 0u;
            }
        } else {
            total_bytes = face;
        }
    }
    if (total_bytes == 0u) {
        return 0u;
    }
    for (i = 0u; i < MAX_TEXTURES; i++) {
        if (!g_textures[i].active) {
            D3D8TextureEntry *tex = &g_textures[i];
            d3d8_memzero(tex, (uint32_t)sizeof(*tex));
            tex->active = 1u;
            tex->ref_count = 1u;
            tex->dev_id = dev_id;
            tex->res_type = res_type;
            tex->width = width;
            tex->height = height;
            tex->depth = depth;
            tex->levels = eff_levels;
            tex->usage = usage;
            tex->format = format;
            tex->pool = pool;
            tex->total_bytes = total_bytes;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_texture_create(
    uint32_t dev_id, uint32_t width, uint32_t height,
    uint32_t levels, uint32_t usage, uint32_t format, uint32_t pool) {
    return texture_create_common(dev_id, D3DRTYPE_TEXTURE, width, height, 1u,
                                 levels, usage, format, pool);
}

WASM_EXPORT uint32_t d3d8_cube_texture_create(
    uint32_t dev_id, uint32_t edge_length,
    uint32_t levels, uint32_t usage, uint32_t format, uint32_t pool) {
    return texture_create_common(dev_id, D3DRTYPE_CUBETEXTURE, edge_length, edge_length, 1u,
                                 levels, usage, format, pool);
}

WASM_EXPORT uint32_t d3d8_volume_texture_create(
    uint32_t dev_id, uint32_t width, uint32_t height, uint32_t depth,
    uint32_t levels, uint32_t usage, uint32_t format, uint32_t pool) {
    return texture_create_common(dev_id, D3DRTYPE_VOLUMETEXTURE, width, height, depth,
                                 levels, usage, format, pool);
}

WASM_EXPORT uint32_t d3d8_texture_release(uint32_t tex_id) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    if (!tex) {
        return 0u;
    }
    if (tex->ref_count > 0u) {
        tex->ref_count--;
    }
    if (tex->ref_count == 0u) {
        d3d8_memzero(tex, (uint32_t)sizeof(*tex));
        return 0u;
    }
    return tex->ref_count;
}

WASM_EXPORT uint32_t d3d8_texture_get_level_count(uint32_t tex_id) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    return tex ? tex->levels : 0u;
}

WASM_EXPORT uint32_t d3d8_texture_get_total_bytes(uint32_t tex_id) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    return tex ? tex->total_bytes : 0u;
}

/* Writes 7 x uint32_t D3DSURFACE_DESC summary:
 * [format, res_type, usage, pool, size_bytes, width, height]
 */
WASM_EXPORT uint32_t d3d8_texture_get_level_desc(uint32_t tex_id, uint32_t level, uintptr_t out_ptr) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    uint32_t *out = (uint32_t *)out_ptr;
    uint32_t w;
    uint32_t h;
    if (!tex || level >= tex->levels || out_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    w = tex->width >> level;
    h = tex->height >> level;
    if (w == 0u) { w = 1u; }
    if (h == 0u) { h = 1u; }
    out[0] = tex->format;
    out[1] = tex->res_type;
    out[2] = tex->usage;
    out[3] = tex->pool;
    out[4] = d3d8_format_surface_size(tex->format, w, h);
    out[5] = w;
    out[6] = h;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_texture_lock_rect(uint32_t tex_id, uint32_t level, uintptr_t out_pitch_ptr) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    uint32_t w;
    uint32_t bit;
    if (!tex || level >= tex->levels) {
        return D3DERR_INVALIDCALL;
    }
    bit = 1u << level;
    if ((tex->locked_mask & bit) != 0u) {
        return D3DERR_INVALIDCALL;
    }
    w = tex->width >> level;
    if (w == 0u) { w = 1u; }
    tex->locked_mask |= bit;
    if (out_pitch_ptr != 0u) {
        *(uint32_t *)out_pitch_ptr = d3d8_format_row_pitch(tex->format, w);
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_texture_unlock_rect(uint32_t tex_id, uint32_t level) {
    D3D8TextureEntry *tex = get_texture(tex_id);
    uint32_t bit;
    if (!tex || level >= tex->levels) {
        return D3DERR_INVALIDCALL;
    }
    bit = 1u << level;
    if ((tex->locked_mask & bit) == 0u) {
        return D3DERR_INVALIDCALL;
    }
    tex->locked_mask &= ~bit;
    return S_OK;
}

/* ---- StateBlock pool ---- */

static void capture_stateblock_from_device(D3D8StateBlockEntry *sb, const D3D8DeviceEntry *dev) {
    uint32_t i;
    uint32_t s;
    for (i = 0u; i < D3DRS_MAX_STORAGE; i++) {
        if (sb_has_rs(sb, i)) {
            sb->render_states[i] = dev->render_states[i];
        }
    }
    for (s = 0u; s < D3D8_TEXTURE_STAGES; s++) {
        for (i = 0u; i < D3DTSS_MAX_STORAGE; i++) {
            if (((sb->tss_valid[s] >> i) & 1u) != 0u) {
                sb->tss[s][i] = dev->tss[s][i];
            }
        }
    }
    if (sb->fvf_valid) {
        sb->fvf = dev->active_fvf;
    }
    if (sb->viewport_valid) {
        sb->viewport = dev->viewport;
    }
}

static void populate_stateblock_type(D3D8StateBlockEntry *sb, uint32_t sb_type) {
    uint32_t i;
    uint32_t s;
    if (sb_type == D3DSBT_ALL || sb_type == D3DSBT_PIXELSTATE) {
        static const uint32_t pixel_rs[] = {
            D3DRS_ZENABLE, D3DRS_FILLMODE, D3DRS_SHADEMODE, D3DRS_ZWRITEENABLE,
            D3DRS_ALPHATESTENABLE, D3DRS_SRCBLEND, D3DRS_DESTBLEND, D3DRS_CULLMODE,
            D3DRS_ZFUNC, D3DRS_ALPHAREF, D3DRS_ALPHAFUNC, D3DRS_DITHERENABLE,
            D3DRS_ALPHABLENDENABLE, D3DRS_FOGENABLE, D3DRS_SPECULARENABLE,
            D3DRS_FOGCOLOR, D3DRS_FOGTABLEMODE, D3DRS_FOGSTART, D3DRS_FOGEND,
            D3DRS_FOGDENSITY, D3DRS_ZBIAS, D3DRS_STENCILENABLE, D3DRS_STENCILFAIL,
            D3DRS_STENCILZFAIL, D3DRS_STENCILPASS, D3DRS_STENCILFUNC,
            D3DRS_STENCILREF, D3DRS_STENCILMASK, D3DRS_STENCILWRITEMASK,
            D3DRS_TEXTUREFACTOR, D3DRS_COLORWRITEENABLE, D3DRS_BLENDOP
        };
        for (i = 0u; i < (uint32_t)(sizeof(pixel_rs) / sizeof(pixel_rs[0])); i++) {
            sb_mark_rs(sb, pixel_rs[i]);
        }
        for (s = 0u; s < D3D8_TEXTURE_STAGES; s++) {
            for (i = D3DTSS_COLOROP; i <= D3DTSS_RESULTARG; i++) {
                if (i != 12u) {
                    sb->tss_valid[s] |= (1u << i);
                }
            }
        }
    }
    if (sb_type == D3DSBT_ALL || sb_type == D3DSBT_VERTEXSTATE) {
        static const uint32_t vertex_rs[] = {
            D3DRS_CLIPPING, D3DRS_LIGHTING, D3DRS_AMBIENT, D3DRS_FOGVERTEXMODE,
            D3DRS_COLORVERTEX, D3DRS_LOCALVIEWER, D3DRS_NORMALIZENORMALS,
            D3DRS_DIFFUSEMATERIALSOURCE, D3DRS_SPECULARMATERIALSOURCE,
            D3DRS_AMBIENTMATERIALSOURCE, D3DRS_EMISSIVEMATERIALSOURCE,
            D3DRS_VERTEXBLEND, D3DRS_CLIPPLANEENABLE, D3DRS_POINTSIZE,
            D3DRS_POINTSIZE_MIN, D3DRS_POINTSPRITEENABLE, D3DRS_POINTSCALEENABLE,
            D3DRS_POINTSCALE_A, D3DRS_POINTSCALE_B, D3DRS_POINTSCALE_C,
            D3DRS_POINTSIZE_MAX, D3DRS_INDEXEDVERTEXBLENDENABLE, D3DRS_TWEENFACTOR
        };
        for (i = 0u; i < (uint32_t)(sizeof(vertex_rs) / sizeof(vertex_rs[0])); i++) {
            sb_mark_rs(sb, vertex_rs[i]);
        }
        sb->fvf_valid = 1u;
    }
    if (sb_type == D3DSBT_ALL) {
        sb->viewport_valid = 1u;
    }
}

WASM_EXPORT uint32_t d3d8_create_state_block(uint32_t dev_id, uint32_t sb_type) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    uint32_t i;
    if (!dev || (sb_type != D3DSBT_ALL && sb_type != D3DSBT_PIXELSTATE &&
                 sb_type != D3DSBT_VERTEXSTATE)) {
        return 0u;
    }
    for (i = 0u; i < MAX_STATEBLOCKS; i++) {
        if (!g_stateblocks[i].active) {
            D3D8StateBlockEntry *sb = &g_stateblocks[i];
            d3d8_memzero(sb, (uint32_t)sizeof(*sb));
            sb->active = 1u;
            sb->dev_id = dev_id;
            sb->sb_type = sb_type;
            populate_stateblock_type(sb, sb_type);
            capture_stateblock_from_device(sb, dev);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t d3d8_begin_state_block(uint32_t dev_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    uint32_t i;
    if (!dev || dev->recording_sb != 0u) {
        return D3DERR_INVALIDCALL;
    }
    for (i = 0u; i < MAX_STATEBLOCKS; i++) {
        if (!g_stateblocks[i].active) {
            D3D8StateBlockEntry *sb = &g_stateblocks[i];
            d3d8_memzero(sb, (uint32_t)sizeof(*sb));
            sb->active = 1u;
            sb->dev_id = dev_id;
            sb->sb_type = 0u;
            dev->recording_sb = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t d3d8_end_state_block(uint32_t dev_id, uintptr_t out_sb_ptr) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    uint32_t sb_id;
    if (!dev || dev->recording_sb == 0u || out_sb_ptr == 0u) {
        return D3DERR_INVALIDCALL;
    }
    sb_id = dev->recording_sb;
    dev->recording_sb = 0u;
    *(uint32_t *)out_sb_ptr = sb_id;
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_apply_state_block(uint32_t dev_id, uint32_t sb_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8StateBlockEntry *sb = get_stateblock(sb_id);
    uint32_t i;
    uint32_t s;
    if (!dev || !sb || sb->dev_id != dev_id || dev->recording_sb != 0u) {
        return D3DERR_INVALIDCALL;
    }
    for (i = 0u; i < D3DRS_MAX_STORAGE; i++) {
        if (sb_has_rs(sb, i)) {
            dev->render_states[i] = sb->render_states[i];
        }
    }
    for (s = 0u; s < D3D8_TEXTURE_STAGES; s++) {
        for (i = 0u; i < D3DTSS_MAX_STORAGE; i++) {
            if (((sb->tss_valid[s] >> i) & 1u) != 0u) {
                dev->tss[s][i] = sb->tss[s][i];
            }
        }
    }
    if (sb->fvf_valid) {
        dev->active_fvf = sb->fvf;
    }
    if (sb->viewport_valid) {
        dev->viewport = sb->viewport;
    }
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_capture_state_block(uint32_t dev_id, uint32_t sb_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8StateBlockEntry *sb = get_stateblock(sb_id);
    if (!dev || !sb || sb->dev_id != dev_id || dev->recording_sb != 0u) {
        return D3DERR_INVALIDCALL;
    }
    capture_stateblock_from_device(sb, dev);
    return S_OK;
}

WASM_EXPORT uint32_t d3d8_delete_state_block(uint32_t dev_id, uint32_t sb_id) {
    D3D8DeviceEntry *dev = get_device(dev_id);
    D3D8StateBlockEntry *sb = get_stateblock(sb_id);
    if (!dev || !sb || sb->dev_id != dev_id || dev->recording_sb == sb_id) {
        return D3DERR_INVALIDCALL;
    }
    d3d8_memzero(sb, (uint32_t)sizeof(*sb));
    return S_OK;
}

/* Unused helper silence prevention: keep d3d8_memcpy_u32 available for future bulk copy */
WASM_EXPORT uint32_t d3d8_copy_words(uintptr_t dst_ptr, uintptr_t src_ptr, uint32_t count) {
    if (dst_ptr == 0u || src_ptr == 0u) {
        return E_POINTER;
    }
    d3d8_memcpy_u32((uint32_t *)dst_ptr, (const uint32_t *)src_ptr, count);
    return S_OK;
}
