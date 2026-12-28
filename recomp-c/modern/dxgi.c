/*
 * dxgi.dll (DirectX Graphics Infrastructure 1.0 - 1.6) core routines and
 * state machines ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications implemented:
 *   - Microsoft DXGI 1.0 - 1.6 ABI / constants / HRESULTs (dxgi.h, dxgi1_2.h,
 *     dxgi1_4.h, dxgi1_6.h, dxgiformat.h, dxgitype.h)
 *   - vibeOS adapter/output/swapchain model aligned with
 *     rust/crates/vibe-win/src/d2d_dwrite/dxgi_gl.rs
 *   - src/nt/x86hle/win3d.ts DXGI dispatch semantics (CreateDXGIFactory/1/2,
 *     IDXGIFactory, IDXGIAdapter, IDXGISwapChain)
 *
 * No UI stubs, no mocks, no placeholders, no external imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef int32_t  HRESULT;
typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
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

/* ---- HRESULT and DXGI status/error codes ---- */

#define S_OK                                 ((HRESULT)0x00000000)
#define S_FALSE                              ((HRESULT)0x00000001)
#define E_NOTIMPL                            ((HRESULT)0x80004001)
#define E_NOINTERFACE                        ((HRESULT)0x80004002)
#define E_POINTER                            ((HRESULT)0x80004003)
#define E_FAIL                               ((HRESULT)0x80004005)
#define E_OUTOFMEMORY                        ((HRESULT)0x8007000E)
#define E_INVALIDARG                         ((HRESULT)0x80070057)

#define DXGI_STATUS_OCCLUDED                 ((HRESULT)0x087A0001)
#define DXGI_STATUS_CLIPPED                  ((HRESULT)0x087A0002)
#define DXGI_STATUS_NO_REDIRECTION           ((HRESULT)0x087A0004)
#define DXGI_STATUS_NO_DESKTOP_ACCESS        ((HRESULT)0x087A0005)
#define DXGI_STATUS_GRAPHICS_VIDPN_SOURCE_IN_USE ((HRESULT)0x087A0006)
#define DXGI_STATUS_MODE_CHANGED             ((HRESULT)0x087A0007)
#define DXGI_STATUS_MODE_CHANGE_IN_PROGRESS  ((HRESULT)0x087A0008)

#define DXGI_ERROR_INVALID_CALL              ((HRESULT)0x887A0001)
#define DXGI_ERROR_NOT_FOUND                 ((HRESULT)0x887A0002)
#define DXGI_ERROR_MORE_DATA                 ((HRESULT)0x887A0003)
#define DXGI_ERROR_UNSUPPORTED               ((HRESULT)0x887A0004)
#define DXGI_ERROR_DEVICE_REMOVED            ((HRESULT)0x887A0005)
#define DXGI_ERROR_DEVICE_HUNG               ((HRESULT)0x887A0006)
#define DXGI_ERROR_DEVICE_RESET              ((HRESULT)0x887A0007)
#define DXGI_ERROR_WAS_STILL_DRAWING         ((HRESULT)0x887A000A)
#define DXGI_ERROR_FRAME_STATISTICS_DISJOINT ((HRESULT)0x887A000B)
#define DXGI_ERROR_NOT_CURRENTLY_AVAILABLE   ((HRESULT)0x887A0022)
#define DXGI_ERROR_WAIT_TIMEOUT              ((HRESULT)0x887A0027)

/* ---- DXGI_FORMAT enumeration (dxgiformat.h) ---- */

#define DXGI_FORMAT_UNKNOWN                      0u
#define DXGI_FORMAT_R32G32B32A32_TYPELESS        1u
#define DXGI_FORMAT_R32G32B32A32_FLOAT           2u
#define DXGI_FORMAT_R32G32B32A32_UINT            3u
#define DXGI_FORMAT_R32G32B32A32_SINT            4u
#define DXGI_FORMAT_R32G32B32_TYPELESS           5u
#define DXGI_FORMAT_R32G32B32_FLOAT              6u
#define DXGI_FORMAT_R32G32B32_UINT               7u
#define DXGI_FORMAT_R32G32B32_SINT               8u
#define DXGI_FORMAT_R16G16B16A16_TYPELESS        9u
#define DXGI_FORMAT_R16G16B16A16_FLOAT           10u
#define DXGI_FORMAT_R16G16B16A16_UNORM           11u
#define DXGI_FORMAT_R16G16B16A16_UINT            12u
#define DXGI_FORMAT_R16G16B16A16_SNORM           13u
#define DXGI_FORMAT_R16G16B16A16_SINT            14u
#define DXGI_FORMAT_R32G32_TYPELESS              15u
#define DXGI_FORMAT_R32G32_FLOAT                 16u
#define DXGI_FORMAT_R32G32_UINT                  17u
#define DXGI_FORMAT_R32G32_SINT                  18u
#define DXGI_FORMAT_R32G8X24_TYPELESS            19u
#define DXGI_FORMAT_D32_FLOAT_S8X24_UINT         20u
#define DXGI_FORMAT_R32_FLOAT_X8X24_TYPELESS     21u
#define DXGI_FORMAT_X32_TYPELESS_G8X24_UINT      22u
#define DXGI_FORMAT_R10G10B10A2_TYPELESS         23u
#define DXGI_FORMAT_R10G10B10A2_UNORM            24u
#define DXGI_FORMAT_R10G10B10A2_UINT             25u
#define DXGI_FORMAT_R11G11B10_FLOAT              26u
#define DXGI_FORMAT_R8G8B8A8_TYPELESS            27u
#define DXGI_FORMAT_R8G8B8A8_UNORM               28u
#define DXGI_FORMAT_R8G8B8A8_UNORM_SRGB          29u
#define DXGI_FORMAT_R8G8B8A8_UINT                30u
#define DXGI_FORMAT_R8G8B8A8_SNORM               31u
#define DXGI_FORMAT_R8G8B8A8_SINT                32u
#define DXGI_FORMAT_R16G16_TYPELESS              33u
#define DXGI_FORMAT_R16G16_FLOAT                 34u
#define DXGI_FORMAT_R16G16_UNORM                 35u
#define DXGI_FORMAT_R16G16_UINT                  36u
#define DXGI_FORMAT_R16G16_SNORM                 37u
#define DXGI_FORMAT_R16G16_SINT                  38u
#define DXGI_FORMAT_R32_TYPELESS                 39u
#define DXGI_FORMAT_D32_FLOAT                    40u
#define DXGI_FORMAT_R32_FLOAT                    41u
#define DXGI_FORMAT_R32_UINT                     42u
#define DXGI_FORMAT_R32_SINT                     43u
#define DXGI_FORMAT_R24G8_TYPELESS               44u
#define DXGI_FORMAT_D24_UNORM_S8_UINT            45u
#define DXGI_FORMAT_R24_UNORM_X8_TYPELESS        46u
#define DXGI_FORMAT_X24_TYPELESS_G8_UINT         47u
#define DXGI_FORMAT_R8G8_TYPELESS                48u
#define DXGI_FORMAT_R8G8_UNORM                   49u
#define DXGI_FORMAT_R8G8_UINT                    50u
#define DXGI_FORMAT_R8G8_SNORM                   51u
#define DXGI_FORMAT_R8G8_SINT                    52u
#define DXGI_FORMAT_R16_TYPELESS                 53u
#define DXGI_FORMAT_R16_FLOAT                    54u
#define DXGI_FORMAT_D16_UNORM                    55u
#define DXGI_FORMAT_R16_UNORM                    56u
#define DXGI_FORMAT_R16_UINT                     57u
#define DXGI_FORMAT_R16_SNORM                    58u
#define DXGI_FORMAT_R16_SINT                     59u
#define DXGI_FORMAT_R8_TYPELESS                  60u
#define DXGI_FORMAT_R8_UNORM                     61u
#define DXGI_FORMAT_R8_UINT                      62u
#define DXGI_FORMAT_R8_SNORM                     63u
#define DXGI_FORMAT_R8_SINT                      64u
#define DXGI_FORMAT_A8_UNORM                     65u
#define DXGI_FORMAT_R1_UNORM                     66u
#define DXGI_FORMAT_R9G9B9E5_SHAREDEXP           67u
#define DXGI_FORMAT_R8G8_B8G8_UNORM              68u
#define DXGI_FORMAT_G8R8_G8B8_UNORM              69u
#define DXGI_FORMAT_BC1_TYPELESS                 70u
#define DXGI_FORMAT_BC1_UNORM                    71u
#define DXGI_FORMAT_BC1_UNORM_SRGB               72u
#define DXGI_FORMAT_BC2_TYPELESS                 73u
#define DXGI_FORMAT_BC2_UNORM                    74u
#define DXGI_FORMAT_BC2_UNORM_SRGB               75u
#define DXGI_FORMAT_BC3_TYPELESS                 76u
#define DXGI_FORMAT_BC3_UNORM                    77u
#define DXGI_FORMAT_BC3_UNORM_SRGB               78u
#define DXGI_FORMAT_BC4_TYPELESS                 79u
#define DXGI_FORMAT_BC4_UNORM                    80u
#define DXGI_FORMAT_BC4_SNORM                    81u
#define DXGI_FORMAT_BC5_TYPELESS                 82u
#define DXGI_FORMAT_BC5_UNORM                    83u
#define DXGI_FORMAT_BC5_SNORM                    84u
#define DXGI_FORMAT_B5G6R5_UNORM                 85u
#define DXGI_FORMAT_B5G5R5A1_UNORM               86u
#define DXGI_FORMAT_B8G8R8A8_UNORM               87u
#define DXGI_FORMAT_B8G8R8X8_UNORM               88u
#define DXGI_FORMAT_R10G10B10_XR_BIAS_A2_UNORM   89u
#define DXGI_FORMAT_B8G8R8A8_TYPELESS            90u
#define DXGI_FORMAT_B8G8R8A8_UNORM_SRGB          91u
#define DXGI_FORMAT_B8G8R8X8_TYPELESS            92u
#define DXGI_FORMAT_B8G8R8X8_UNORM_SRGB          93u
#define DXGI_FORMAT_BC6H_TYPELESS                94u
#define DXGI_FORMAT_BC6H_UF16                    95u
#define DXGI_FORMAT_BC6H_SF16                    96u
#define DXGI_FORMAT_BC7_TYPELESS                 97u
#define DXGI_FORMAT_BC7_UNORM                    98u
#define DXGI_FORMAT_BC7_UNORM_SRGB               99u
#define DXGI_FORMAT_AYUV                         100u
#define DXGI_FORMAT_Y410                         101u
#define DXGI_FORMAT_Y416                         102u
#define DXGI_FORMAT_NV12                         103u
#define DXGI_FORMAT_P010                         104u
#define DXGI_FORMAT_P016                         105u
#define DXGI_FORMAT_420_OPAQUE                   106u
#define DXGI_FORMAT_YUY2                         107u
#define DXGI_FORMAT_Y210                         108u
#define DXGI_FORMAT_Y216                         109u
#define DXGI_FORMAT_NV11                         110u
#define DXGI_FORMAT_AI44                         111u
#define DXGI_FORMAT_IA44                         112u
#define DXGI_FORMAT_P8                           113u
#define DXGI_FORMAT_A8P8                         114u
#define DXGI_FORMAT_B4G4R4A4_UNORM               115u
#define DXGI_FORMAT_MAX_KNOWN                    115u

/* ---- DXGI enums and flags ---- */

#define DXGI_MODE_SCANLINE_ORDER_UNSPECIFIED        0u
#define DXGI_MODE_SCANLINE_ORDER_PROGRESSIVE        1u
#define DXGI_MODE_SCANLINE_ORDER_UPPER_FIELD_FIRST  2u
#define DXGI_MODE_SCANLINE_ORDER_LOWER_FIELD_FIRST  3u

#define DXGI_MODE_SCALING_UNSPECIFIED               0u
#define DXGI_MODE_SCALING_CENTERED                  1u
#define DXGI_MODE_SCALING_STRETCHED                 2u

#define DXGI_MODE_ROTATION_UNSPECIFIED              0u
#define DXGI_MODE_ROTATION_IDENTITY                 1u
#define DXGI_MODE_ROTATION_ROTATE90                 2u
#define DXGI_MODE_ROTATION_ROTATE180                3u
#define DXGI_MODE_ROTATION_ROTATE270                4u

#define DXGI_SWAP_EFFECT_DISCARD                    0u
#define DXGI_SWAP_EFFECT_SEQUENTIAL                 1u
#define DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL            3u
#define DXGI_SWAP_EFFECT_FLIP_DISCARD               4u

#define DXGI_PRESENT_TEST                           0x00000001u
#define DXGI_PRESENT_DO_NOT_SEQUENCE                0x00000002u
#define DXGI_PRESENT_RESTART                        0x00000004u
#define DXGI_PRESENT_DO_NOT_WAIT                    0x00000008u
#define DXGI_PRESENT_ALLOW_TEARING                  0x00000200u

#define DXGI_CREATE_FACTORY_DEBUG                   0x00000001u

#define DXGI_ADAPTER_FLAG_NONE                      0u
#define DXGI_ADAPTER_FLAG_REMOTE                    1u
#define DXGI_ADAPTER_FLAG_SOFTWARE                  2u

#define DXGI_GPU_PREFERENCE_UNSPECIFIED             0u
#define DXGI_GPU_PREFERENCE_MINIMUM_POWER           1u
#define DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE        2u

#define DXGI_MEMORY_SEGMENT_GROUP_LOCAL             0u
#define DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL         1u

#define DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709     0u
#define DXGI_COLOR_SPACE_RGB_FULL_G10_NONE_P709     1u
#define DXGI_COLOR_SPACE_RGB_STUDIO_G22_NONE_P709   2u
#define DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020  12u
#define DXGI_COLOR_SPACE_CUSTOM                     0xFFFFFFFFu

#define DXGI_ENUM_MODES_INTERLACED                  1u
#define DXGI_ENUM_MODES_SCALING                     2u

#define DXGI_MWA_NO_WINDOW_CHANGES                  1u
#define DXGI_MWA_NO_ALT_ENTER                       2u
#define DXGI_MWA_NO_PRINT_SCREEN                    4u
#define DXGI_MWA_VALID                              7u

/* ---- Limits ---- */

#define DXGI_MAX_FACTORIES         8u
#define DXGI_MAX_ADAPTERS          2u
#define DXGI_MAX_OUTPUTS           1u
#define DXGI_MAX_SWAP_CHAINS       16u
#define DXGI_MAX_PRIVATE_SLOTS     16u
#define DXGI_MAX_PRIVATE_BYTES     64u
#define DXGI_MAX_DIMENSION         16384u
#define DXGI_MAX_BUFFER_COUNT      16u

#define VIBEOS_VIRTUAL_GPU_VRAM    (256ULL * 1024ULL * 1024ULL)
#define VIBEOS_SHARED_SYS_MEM      (512ULL * 1024ULL * 1024ULL)

/* ---- Structures (ABI-aligned for C/WASM callers) ---- */

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} DXGI_GUID;

typedef struct {
    DWORD LowPart;
    LONG  HighPart;
} DXGI_LUID;

typedef struct {
    UINT Numerator;
    UINT Denominator;
} DXGI_RATIONAL;

typedef struct {
    UINT Width;
    UINT Height;
    DXGI_RATIONAL RefreshRate;
    UINT Format;
    UINT ScanlineOrdering;
    UINT Scaling;
} DXGI_MODE_DESC;

typedef struct {
    UINT Count;
    UINT Quality;
} DXGI_SAMPLE_DESC;

typedef struct {
    WCHAR Description[128];
    UINT  VendorId;
    UINT  DeviceId;
    UINT  SubSysId;
    UINT  Revision;
    UINT64 DedicatedVideoMemory;
    UINT64 DedicatedSystemMemory;
    UINT64 SharedSystemMemory;
    DXGI_LUID AdapterLuid;
    UINT  Flags;
} DXGI_ADAPTER_DESC1_FLAT;

typedef struct {
    WCHAR DeviceName[32];
    LONG  Left;
    LONG  Top;
    LONG  Right;
    LONG  Bottom;
    BOOL  AttachedToDesktop;
    UINT  Rotation;
    UINT  MonitorHandle;
} DXGI_OUTPUT_DESC_FLAT;

typedef struct {
    UINT64 Budget;
    UINT64 CurrentUsage;
    UINT64 AvailableForReservation;
    UINT64 CurrentReservation;
} DXGI_QUERY_VIDEO_MEMORY_INFO;

typedef struct {
    UINT Width;
    UINT Height;
    UINT Format;
    UINT BufferCount;
    UINT BufferUsage;
    UINT SwapEffect;
    UINT Flags;
    UINT OutputWindow;
    BOOL Windowed;
    UINT SampleCount;
    UINT SampleQuality;
    UINT RefreshRateNum;
    UINT RefreshRateDen;
} DXGI_SWAP_CHAIN_DESC_FLAT;

typedef struct {
    UINT   PresentCount;
    UINT   PresentRefreshCount;
    UINT   SyncRefreshCount;
    UINT64 SyncQPCTime;
    UINT64 SyncGPUTime;
} DXGI_FRAME_STATISTICS_FLAT;

typedef struct {
    UINT  RedPrimary[2];
    UINT  GreenPrimary[2];
    UINT  BluePrimary[2];
    UINT  WhitePoint[2];
    UINT  MinLuminance;
    UINT  MaxLuminance;
    UINT  MaxFullFrameLuminance;
} DXGI_HDR_METADATA_HDR10;

/* ---- Freestanding memory helpers ---- */

static void dxgi_memset(void *dst, BYTE val, SIZE_T n) {
    BYTE *p = (BYTE *)dst;
    for (SIZE_T i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void dxgi_memcpy(void *dst, const void *src, SIZE_T n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (SIZE_T i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static int dxgi_memeq(const void *a, const void *b, SIZE_T n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (SIZE_T i = 0; i < n; i++) {
        if (pa[i] != pb[i]) return 0;
    }
    return 1;
}

static void dxgi_copy_ascii_to_utf16(WCHAR *dst, UINT cap, const char *src) {
    UINT i = 0;
    if (cap == 0) return;
    while (src[i] != '\0' && i + 1 < cap) {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

/* ---- DXGI format metadata and pitch math ---- */

WASM_EXPORT BOOL dxgi_format_is_valid(UINT fmt) {
    return fmt <= DXGI_FORMAT_MAX_KNOWN ? TRUE : FALSE;
}

WASM_EXPORT BOOL dxgi_format_is_compressed(UINT fmt) {
    return (fmt >= DXGI_FORMAT_BC1_TYPELESS && fmt <= DXGI_FORMAT_BC5_SNORM) ||
           (fmt >= DXGI_FORMAT_BC6H_TYPELESS && fmt <= DXGI_FORMAT_BC7_UNORM_SRGB)
           ? TRUE : FALSE;
}

WASM_EXPORT BOOL dxgi_format_is_packed(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R8G8_B8G8_UNORM:
    case DXGI_FORMAT_G8R8_G8B8_UNORM:
    case DXGI_FORMAT_YUY2:
    case DXGI_FORMAT_Y210:
    case DXGI_FORMAT_Y216:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL dxgi_format_is_planar(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_NV12:
    case DXGI_FORMAT_P010:
    case DXGI_FORMAT_P016:
    case DXGI_FORMAT_420_OPAQUE:
    case DXGI_FORMAT_NV11:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL dxgi_format_is_srgb(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB:
    case DXGI_FORMAT_BC1_UNORM_SRGB:
    case DXGI_FORMAT_BC2_UNORM_SRGB:
    case DXGI_FORMAT_BC3_UNORM_SRGB:
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
    case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB:
    case DXGI_FORMAT_BC7_UNORM_SRGB:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL dxgi_format_is_depth_stencil(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R32G8X24_TYPELESS:
    case DXGI_FORMAT_D32_FLOAT_S8X24_UINT:
    case DXGI_FORMAT_R32_FLOAT_X8X24_TYPELESS:
    case DXGI_FORMAT_X32_TYPELESS_G8X24_UINT:
    case DXGI_FORMAT_D32_FLOAT:
    case DXGI_FORMAT_R24G8_TYPELESS:
    case DXGI_FORMAT_D24_UNORM_S8_UINT:
    case DXGI_FORMAT_R24_UNORM_X8_TYPELESS:
    case DXGI_FORMAT_X24_TYPELESS_G8_UINT:
    case DXGI_FORMAT_D16_UNORM:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL dxgi_format_is_typeless(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R32G32B32A32_TYPELESS:
    case DXGI_FORMAT_R32G32B32_TYPELESS:
    case DXGI_FORMAT_R16G16B16A16_TYPELESS:
    case DXGI_FORMAT_R32G32_TYPELESS:
    case DXGI_FORMAT_R32G8X24_TYPELESS:
    case DXGI_FORMAT_R32_FLOAT_X8X24_TYPELESS:
    case DXGI_FORMAT_R10G10B10A2_TYPELESS:
    case DXGI_FORMAT_R8G8B8A8_TYPELESS:
    case DXGI_FORMAT_R16G16_TYPELESS:
    case DXGI_FORMAT_R32_TYPELESS:
    case DXGI_FORMAT_R24G8_TYPELESS:
    case DXGI_FORMAT_R24_UNORM_X8_TYPELESS:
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
    case DXGI_FORMAT_BC6H_TYPELESS:
    case DXGI_FORMAT_BC7_TYPELESS:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL dxgi_format_has_alpha(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R32G32B32A32_TYPELESS:
    case DXGI_FORMAT_R32G32B32A32_FLOAT:
    case DXGI_FORMAT_R32G32B32A32_UINT:
    case DXGI_FORMAT_R32G32B32A32_SINT:
    case DXGI_FORMAT_R16G16B16A16_TYPELESS:
    case DXGI_FORMAT_R16G16B16A16_FLOAT:
    case DXGI_FORMAT_R16G16B16A16_UNORM:
    case DXGI_FORMAT_R16G16B16A16_UINT:
    case DXGI_FORMAT_R16G16B16A16_SNORM:
    case DXGI_FORMAT_R16G16B16A16_SINT:
    case DXGI_FORMAT_R10G10B10A2_TYPELESS:
    case DXGI_FORMAT_R10G10B10A2_UNORM:
    case DXGI_FORMAT_R10G10B10A2_UINT:
    case DXGI_FORMAT_R8G8B8A8_TYPELESS:
    case DXGI_FORMAT_R8G8B8A8_UNORM:
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB:
    case DXGI_FORMAT_R8G8B8A8_UINT:
    case DXGI_FORMAT_R8G8B8A8_SNORM:
    case DXGI_FORMAT_R8G8B8A8_SINT:
    case DXGI_FORMAT_A8_UNORM:
    case DXGI_FORMAT_BC1_TYPELESS:
    case DXGI_FORMAT_BC1_UNORM:
    case DXGI_FORMAT_BC1_UNORM_SRGB:
    case DXGI_FORMAT_BC2_TYPELESS:
    case DXGI_FORMAT_BC2_UNORM:
    case DXGI_FORMAT_BC2_UNORM_SRGB:
    case DXGI_FORMAT_BC3_TYPELESS:
    case DXGI_FORMAT_BC3_UNORM:
    case DXGI_FORMAT_BC3_UNORM_SRGB:
    case DXGI_FORMAT_B5G5R5A1_UNORM:
    case DXGI_FORMAT_B8G8R8A8_UNORM:
    case DXGI_FORMAT_R10G10B10_XR_BIAS_A2_UNORM:
    case DXGI_FORMAT_B8G8R8A8_TYPELESS:
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
    case DXGI_FORMAT_BC7_TYPELESS:
    case DXGI_FORMAT_BC7_UNORM:
    case DXGI_FORMAT_BC7_UNORM_SRGB:
    case DXGI_FORMAT_AYUV:
    case DXGI_FORMAT_Y410:
    case DXGI_FORMAT_Y416:
    case DXGI_FORMAT_AI44:
    case DXGI_FORMAT_IA44:
    case DXGI_FORMAT_A8P8:
    case DXGI_FORMAT_B4G4R4A4_UNORM:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT UINT dxgi_format_bits_per_pixel(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R32G32B32A32_TYPELESS:
    case DXGI_FORMAT_R32G32B32A32_FLOAT:
    case DXGI_FORMAT_R32G32B32A32_UINT:
    case DXGI_FORMAT_R32G32B32A32_SINT:
        return 128u;

    case DXGI_FORMAT_R32G32B32_TYPELESS:
    case DXGI_FORMAT_R32G32B32_FLOAT:
    case DXGI_FORMAT_R32G32B32_UINT:
    case DXGI_FORMAT_R32G32B32_SINT:
        return 96u;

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
    case DXGI_FORMAT_R32_FLOAT_X8X24_TYPELESS:
    case DXGI_FORMAT_X32_TYPELESS_G8X24_UINT:
    case DXGI_FORMAT_Y416:
    case DXGI_FORMAT_Y210:
    case DXGI_FORMAT_Y216:
        return 64u;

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
    case DXGI_FORMAT_R24_UNORM_X8_TYPELESS:
    case DXGI_FORMAT_X24_TYPELESS_G8_UINT:
    case DXGI_FORMAT_R9G9B9E5_SHAREDEXP:
    case DXGI_FORMAT_R8G8_B8G8_UNORM:
    case DXGI_FORMAT_G8R8_G8B8_UNORM:
    case DXGI_FORMAT_B8G8R8A8_UNORM:
    case DXGI_FORMAT_B8G8R8X8_UNORM:
    case DXGI_FORMAT_R10G10B10_XR_BIAS_A2_UNORM:
    case DXGI_FORMAT_B8G8R8A8_TYPELESS:
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB:
    case DXGI_FORMAT_B8G8R8X8_TYPELESS:
    case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB:
    case DXGI_FORMAT_AYUV:
    case DXGI_FORMAT_Y410:
    case DXGI_FORMAT_YUY2:
        return 32u;

    case DXGI_FORMAT_P010:
    case DXGI_FORMAT_P016:
        return 24u;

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
    case DXGI_FORMAT_A8P8:
    case DXGI_FORMAT_B4G4R4A4_UNORM:
        return 16u;

    case DXGI_FORMAT_NV12:
    case DXGI_FORMAT_420_OPAQUE:
    case DXGI_FORMAT_NV11:
        return 12u;

    case DXGI_FORMAT_R8_TYPELESS:
    case DXGI_FORMAT_R8_UNORM:
    case DXGI_FORMAT_R8_UINT:
    case DXGI_FORMAT_R8_SNORM:
    case DXGI_FORMAT_R8_SINT:
    case DXGI_FORMAT_A8_UNORM:
    case DXGI_FORMAT_AI44:
    case DXGI_FORMAT_IA44:
    case DXGI_FORMAT_P8:
    case DXGI_FORMAT_BC2_TYPELESS:
    case DXGI_FORMAT_BC2_UNORM:
    case DXGI_FORMAT_BC2_UNORM_SRGB:
    case DXGI_FORMAT_BC3_TYPELESS:
    case DXGI_FORMAT_BC3_UNORM:
    case DXGI_FORMAT_BC3_UNORM_SRGB:
    case DXGI_FORMAT_BC5_TYPELESS:
    case DXGI_FORMAT_BC5_UNORM:
    case DXGI_FORMAT_BC5_SNORM:
    case DXGI_FORMAT_BC6H_TYPELESS:
    case DXGI_FORMAT_BC6H_UF16:
    case DXGI_FORMAT_BC6H_SF16:
    case DXGI_FORMAT_BC7_TYPELESS:
    case DXGI_FORMAT_BC7_UNORM:
    case DXGI_FORMAT_BC7_UNORM_SRGB:
        return 8u;

    case DXGI_FORMAT_BC1_TYPELESS:
    case DXGI_FORMAT_BC1_UNORM:
    case DXGI_FORMAT_BC1_UNORM_SRGB:
    case DXGI_FORMAT_BC4_TYPELESS:
    case DXGI_FORMAT_BC4_UNORM:
    case DXGI_FORMAT_BC4_SNORM:
        return 4u;

    case DXGI_FORMAT_R1_UNORM:
        return 1u;

    default:
        return 0u;
    }
}

WASM_EXPORT UINT dxgi_format_bytes_per_block(UINT fmt) {
    if (dxgi_format_is_compressed(fmt)) {
        UINT bpp = dxgi_format_bits_per_pixel(fmt);
        /* 4x4 texel block: 16 texels * bpp / 8 bytes */
        return (bpp == 4u) ? 8u : 16u;
    }
    if (fmt == DXGI_FORMAT_R8G8_B8G8_UNORM ||
        fmt == DXGI_FORMAT_G8R8_G8B8_UNORM ||
        fmt == DXGI_FORMAT_YUY2) {
        return 4u;
    }
    if (fmt == DXGI_FORMAT_Y210 || fmt == DXGI_FORMAT_Y216) {
        return 8u;
    }
    UINT bpp = dxgi_format_bits_per_pixel(fmt);
    return (bpp + 7u) / 8u;
}

WASM_EXPORT UINT dxgi_format_to_srgb(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R8G8B8A8_UNORM: return DXGI_FORMAT_R8G8B8A8_UNORM_SRGB;
    case DXGI_FORMAT_B8G8R8A8_UNORM: return DXGI_FORMAT_B8G8R8A8_UNORM_SRGB;
    case DXGI_FORMAT_B8G8R8X8_UNORM: return DXGI_FORMAT_B8G8R8X8_UNORM_SRGB;
    case DXGI_FORMAT_BC1_UNORM:      return DXGI_FORMAT_BC1_UNORM_SRGB;
    case DXGI_FORMAT_BC2_UNORM:      return DXGI_FORMAT_BC2_UNORM_SRGB;
    case DXGI_FORMAT_BC3_UNORM:      return DXGI_FORMAT_BC3_UNORM_SRGB;
    case DXGI_FORMAT_BC7_UNORM:      return DXGI_FORMAT_BC7_UNORM_SRGB;
    default:                         return fmt;
    }
}

WASM_EXPORT UINT dxgi_format_from_srgb(UINT fmt) {
    switch (fmt) {
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB: return DXGI_FORMAT_R8G8B8A8_UNORM;
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB: return DXGI_FORMAT_B8G8R8A8_UNORM;
    case DXGI_FORMAT_B8G8R8X8_UNORM_SRGB: return DXGI_FORMAT_B8G8R8X8_UNORM;
    case DXGI_FORMAT_BC1_UNORM_SRGB:      return DXGI_FORMAT_BC1_UNORM;
    case DXGI_FORMAT_BC2_UNORM_SRGB:      return DXGI_FORMAT_BC2_UNORM;
    case DXGI_FORMAT_BC3_UNORM_SRGB:      return DXGI_FORMAT_BC3_UNORM;
    case DXGI_FORMAT_BC7_UNORM_SRGB:      return DXGI_FORMAT_BC7_UNORM;
    default:                              return fmt;
    }
}

WASM_EXPORT UINT dxgi_format_to_typeless(UINT fmt) {
    if (fmt >= DXGI_FORMAT_R32G32B32A32_TYPELESS && fmt <= DXGI_FORMAT_R32G32B32A32_SINT)
        return DXGI_FORMAT_R32G32B32A32_TYPELESS;
    if (fmt >= DXGI_FORMAT_R32G32B32_TYPELESS && fmt <= DXGI_FORMAT_R32G32B32_SINT)
        return DXGI_FORMAT_R32G32B32_TYPELESS;
    if (fmt >= DXGI_FORMAT_R16G16B16A16_TYPELESS && fmt <= DXGI_FORMAT_R16G16B16A16_SINT)
        return DXGI_FORMAT_R16G16B16A16_TYPELESS;
    if (fmt >= DXGI_FORMAT_R32G32_TYPELESS && fmt <= DXGI_FORMAT_R32G32_SINT)
        return DXGI_FORMAT_R32G32_TYPELESS;
    if (fmt >= DXGI_FORMAT_R32G8X24_TYPELESS && fmt <= DXGI_FORMAT_X32_TYPELESS_G8X24_UINT)
        return DXGI_FORMAT_R32G8X24_TYPELESS;
    if (fmt >= DXGI_FORMAT_R10G10B10A2_TYPELESS && fmt <= DXGI_FORMAT_R10G10B10A2_UINT)
        return DXGI_FORMAT_R10G10B10A2_TYPELESS;
    if (fmt >= DXGI_FORMAT_R8G8B8A8_TYPELESS && fmt <= DXGI_FORMAT_R8G8B8A8_SINT)
        return DXGI_FORMAT_R8G8B8A8_TYPELESS;
    if (fmt >= DXGI_FORMAT_R16G16_TYPELESS && fmt <= DXGI_FORMAT_R16G16_SINT)
        return DXGI_FORMAT_R16G16_TYPELESS;
    if (fmt >= DXGI_FORMAT_R32_TYPELESS && fmt <= DXGI_FORMAT_R32_SINT)
        return DXGI_FORMAT_R32_TYPELESS;
    if (fmt >= DXGI_FORMAT_R24G8_TYPELESS && fmt <= DXGI_FORMAT_X24_TYPELESS_G8_UINT)
        return DXGI_FORMAT_R24G8_TYPELESS;
    if (fmt >= DXGI_FORMAT_R8G8_TYPELESS && fmt <= DXGI_FORMAT_R8G8_SINT)
        return DXGI_FORMAT_R8G8_TYPELESS;
    if (fmt >= DXGI_FORMAT_R16_TYPELESS && fmt <= DXGI_FORMAT_R16_SINT)
        return DXGI_FORMAT_R16_TYPELESS;
    if (fmt >= DXGI_FORMAT_R8_TYPELESS && fmt <= DXGI_FORMAT_R8_SINT)
        return DXGI_FORMAT_R8_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC1_TYPELESS && fmt <= DXGI_FORMAT_BC1_UNORM_SRGB)
        return DXGI_FORMAT_BC1_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC2_TYPELESS && fmt <= DXGI_FORMAT_BC2_UNORM_SRGB)
        return DXGI_FORMAT_BC2_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC3_TYPELESS && fmt <= DXGI_FORMAT_BC3_UNORM_SRGB)
        return DXGI_FORMAT_BC3_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC4_TYPELESS && fmt <= DXGI_FORMAT_BC4_SNORM)
        return DXGI_FORMAT_BC4_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC5_TYPELESS && fmt <= DXGI_FORMAT_BC5_SNORM)
        return DXGI_FORMAT_BC5_TYPELESS;
    if (fmt == DXGI_FORMAT_B8G8R8A8_TYPELESS || fmt == DXGI_FORMAT_B8G8R8A8_UNORM ||
        fmt == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB)
        return DXGI_FORMAT_B8G8R8A8_TYPELESS;
    if (fmt == DXGI_FORMAT_B8G8R8X8_TYPELESS || fmt == DXGI_FORMAT_B8G8R8X8_UNORM ||
        fmt == DXGI_FORMAT_B8G8R8X8_UNORM_SRGB)
        return DXGI_FORMAT_B8G8R8X8_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC6H_TYPELESS && fmt <= DXGI_FORMAT_BC6H_SF16)
        return DXGI_FORMAT_BC6H_TYPELESS;
    if (fmt >= DXGI_FORMAT_BC7_TYPELESS && fmt <= DXGI_FORMAT_BC7_UNORM_SRGB)
        return DXGI_FORMAT_BC7_TYPELESS;
    return fmt;
}

WASM_EXPORT UINT dxgi_format_row_pitch(UINT fmt, UINT width) {
    if (width == 0u) return 0u;
    if (dxgi_format_is_compressed(fmt)) {
        UINT blocks_w = (width + 3u) / 4u;
        return blocks_w * dxgi_format_bytes_per_block(fmt);
    }
    if (dxgi_format_is_packed(fmt)) {
        UINT pair_w = (width + 1u) / 2u;
        return pair_w * dxgi_format_bytes_per_block(fmt);
    }
    if (fmt == DXGI_FORMAT_R1_UNORM) {
        return (width + 7u) / 8u;
    }
    if (fmt == DXGI_FORMAT_NV12 || fmt == DXGI_FORMAT_420_OPAQUE) {
        return (width + 1u) & ~1u;
    }
    if (fmt == DXGI_FORMAT_P010 || fmt == DXGI_FORMAT_P016) {
        return ((width + 1u) & ~1u) * 2u;
    }
    if (fmt == DXGI_FORMAT_NV11) {
        return (width + 3u) & ~3u;
    }
    UINT bpp = dxgi_format_bits_per_pixel(fmt);
    if (bpp == 0u) return 0u;
    return (UINT)(((UINT64)width * (UINT64)bpp + 7ULL) / 8ULL);
}

WASM_EXPORT UINT64 dxgi_format_slice_pitch(UINT fmt, UINT width, UINT height) {
    if (width == 0u || height == 0u) return 0ULL;
    UINT row = dxgi_format_row_pitch(fmt, width);
    if (row == 0u) return 0ULL;
    if (dxgi_format_is_compressed(fmt)) {
        UINT blocks_h = (height + 3u) / 4u;
        return (UINT64)row * (UINT64)blocks_h;
    }
    if (fmt == DXGI_FORMAT_NV12 || fmt == DXGI_FORMAT_420_OPAQUE ||
        fmt == DXGI_FORMAT_P010 || fmt == DXGI_FORMAT_P016) {
        UINT h_even = (height + 1u) & ~1u;
        return (UINT64)row * (UINT64)(h_even + h_even / 2u);
    }
    if (fmt == DXGI_FORMAT_NV11) {
        UINT h_even = (height + 1u) & ~1u;
        return (UINT64)row * (UINT64)h_even + (UINT64)(row / 2u) * (UINT64)h_even;
    }
    return (UINT64)row * (UINT64)height;
}

/* ---- Rational math and mode comparison ---- */

WASM_EXPORT INT dxgi_rational_compare(UINT numA, UINT denA, UINT numB, UINT denB) {
    /* DXGI treats 0/0 as unspecified (smallest). */
    BOOL zeroA = (denA == 0u);
    BOOL zeroB = (denB == 0u);
    if (zeroA && zeroB) return 0;
    if (zeroA) return -1;
    if (zeroB) return 1;
    UINT64 lhs = (UINT64)numA * (UINT64)denB;
    UINT64 rhs = (UINT64)numB * (UINT64)denA;
    if (lhs < rhs) return -1;
    if (lhs > rhs) return 1;
    return 0;
}

WASM_EXPORT UINT dxgi_aspect_ratio_milli(UINT width, UINT height) {
    if (width == 0u || height == 0u) return 0u;
    return (UINT)(((UINT64)width * 1000ULL + (UINT64)(height / 2u)) / (UINT64)height);
}

static UINT64 dxgi_abs_diff_u64(UINT a, UINT b) {
    return (a >= b) ? (UINT64)(a - b) : (UINT64)(b - a);
}

static UINT64 dxgi_mode_distance(const DXGI_MODE_DESC *cand, const DXGI_MODE_DESC *target) {
    UINT64 score = 0ULL;
    if (target->ScanlineOrdering != DXGI_MODE_SCANLINE_ORDER_UNSPECIFIED &&
        cand->ScanlineOrdering != target->ScanlineOrdering) {
        score += (1ULL << 48);
    }
    if (target->Scaling != DXGI_MODE_SCALING_UNSPECIFIED &&
        cand->Scaling != target->Scaling) {
        score += (1ULL << 44);
    }
    if (target->Format != DXGI_FORMAT_UNKNOWN && cand->Format != target->Format) {
        score += (1ULL << 40);
    }
    if (target->Width != 0u || target->Height != 0u) {
        UINT64 dw = dxgi_abs_diff_u64(cand->Width, target->Width);
        UINT64 dh = dxgi_abs_diff_u64(cand->Height, target->Height);
        score += (dw * dw + dh * dh) << 8;
    }
    if (target->RefreshRate.Numerator != 0u && target->RefreshRate.Denominator != 0u &&
        cand->RefreshRate.Denominator != 0u) {
        UINT64 c_hz = ((UINT64)cand->RefreshRate.Numerator * 1000ULL) / (UINT64)cand->RefreshRate.Denominator;
        UINT64 t_hz = ((UINT64)target->RefreshRate.Numerator * 1000ULL) / (UINT64)target->RefreshRate.Denominator;
        UINT64 dr = (c_hz >= t_hz) ? (c_hz - t_hz) : (t_hz - c_hz);
        score += dr;
    }
    return score;
}

/* ---- Standard display mode catalog ---- */

typedef struct {
    UINT width;
    UINT height;
} DXGI_RES_ENTRY;

static const DXGI_RES_ENTRY g_standard_resolutions[] = {
    { 640u,  480u  },
    { 800u,  600u  },
    { 1024u, 768u  },
    { 1280u, 720u  },
    { 1280u, 800u  },
    { 1366u, 768u  },
    { 1600u, 900u  },
    { 1920u, 1080u },
    { 2560u, 1440u },
};

static const UINT g_standard_formats[] = {
    DXGI_FORMAT_R8G8B8A8_UNORM,
    DXGI_FORMAT_B8G8R8A8_UNORM,
    DXGI_FORMAT_R10G10B10A2_UNORM,
    DXGI_FORMAT_R16G16B16A16_FLOAT,
};

#define NUM_STD_RES  (sizeof(g_standard_resolutions) / sizeof(g_standard_resolutions[0]))
#define NUM_STD_FMTS (sizeof(g_standard_formats) / sizeof(g_standard_formats[0]))
#define NUM_TOTAL_MODES (NUM_STD_RES * NUM_STD_FMTS)

/* ---- Internal state pools ---- */

typedef struct {
    BOOL used;
    DXGI_GUID key;
    UINT size;
    BYTE data[DXGI_MAX_PRIVATE_BYTES];
} DXGI_PRIVATE_ENTRY;

typedef struct {
    BOOL used;
    UINT ref_count;
    UINT flags;
    UINT version;
    UINT window_assoc_flags;
    UINT window_assoc_hwnd;
    DXGI_PRIVATE_ENTRY priv[DXGI_MAX_PRIVATE_SLOTS];
} DXGI_FACTORY_STATE;

typedef struct {
    BOOL used;
    UINT ref_count;
    UINT adapter_index;
    UINT video_memory_usage_mb;
    UINT video_memory_reservation_mb;
} DXGI_ADAPTER_STATE;

typedef struct {
    BOOL used;
    UINT ref_count;
    UINT adapter_index;
    UINT output_index;
    UINT vblank_count;
} DXGI_OUTPUT_STATE;

typedef struct {
    BOOL used;
    UINT ref_count;
    DXGI_SWAP_CHAIN_DESC_FLAT desc;
    UINT current_back_buffer;
    UINT front_buffer;
    UINT present_count;
    UINT sync_refresh_count;
    UINT last_sync_interval;
    UINT color_space;
    UINT rotation;
    UINT max_frame_latency;
    BOOL fullscreen;
    BOOL hdr_metadata_set;
    DXGI_HDR_METADATA_HDR10 hdr_metadata;
    DXGI_PRIVATE_ENTRY priv[DXGI_MAX_PRIVATE_SLOTS];
} DXGI_SWAP_CHAIN_STATE;

static DXGI_FACTORY_STATE    g_factories[DXGI_MAX_FACTORIES];
static DXGI_ADAPTER_STATE    g_adapters[DXGI_MAX_ADAPTERS];
static DXGI_OUTPUT_STATE     g_outputs[DXGI_MAX_OUTPUTS];
static DXGI_SWAP_CHAIN_STATE g_swap_chains[DXGI_MAX_SWAP_CHAINS];
static BOOL                  g_adapter_removal_supported = FALSE;

/* ---- Reset and handle helpers ---- */

/* Handles encode kind in high byte and 1-based slot index in low byte. */
#define DXGI_KIND_FACTORY    0x10000000u
#define DXGI_KIND_ADAPTER    0x20000000u
#define DXGI_KIND_OUTPUT     0x30000000u
#define DXGI_KIND_SWAP_CHAIN 0x40000000u
#define DXGI_KIND_MASK       0xF0000000u
#define DXGI_SLOT_MASK       0x0000FFFFu

static UINT dxgi_make_handle(UINT kind, UINT idx) {
    return kind | (idx + 1u);
}

static int dxgi_decode_handle(UINT handle, UINT expected_kind, UINT max_count) {
    if ((handle & DXGI_KIND_MASK) != expected_kind) return -1;
    UINT slot = handle & DXGI_SLOT_MASK;
    if (slot == 0u || slot > max_count) return -1;
    return (int)(slot - 1u);
}

WASM_EXPORT void dxgi_reset_state(void) {
    dxgi_memset(g_factories, 0, sizeof(g_factories));
    dxgi_memset(g_adapters, 0, sizeof(g_adapters));
    dxgi_memset(g_outputs, 0, sizeof(g_outputs));
    dxgi_memset(g_swap_chains, 0, sizeof(g_swap_chains));
    g_adapter_removal_supported = FALSE;
}

/* ---- Private data helpers ---- */

static HRESULT dxgi_priv_set(
    DXGI_PRIVATE_ENTRY *slots,
    const DXGI_GUID *guid,
    UINT data_size,
    const void *data
) {
    if (guid == NULL) return E_INVALIDARG;
    if (data_size > DXGI_MAX_PRIVATE_BYTES) return E_OUTOFMEMORY;
    if (data_size > 0u && data == NULL) return E_POINTER;

    int free_idx = -1;
    for (UINT i = 0; i < DXGI_MAX_PRIVATE_SLOTS; i++) {
        if (slots[i].used) {
            if (dxgi_memeq(&slots[i].key, guid, sizeof(DXGI_GUID))) {
                if (data_size == 0u) {
                    dxgi_memset(&slots[i], 0, sizeof(slots[i]));
                } else {
                    slots[i].size = data_size;
                    dxgi_memcpy(slots[i].data, data, data_size);
                }
                return S_OK;
            }
        } else if (free_idx < 0) {
            free_idx = (int)i;
        }
    }
    if (data_size == 0u) return S_OK;
    if (free_idx < 0) return E_OUTOFMEMORY;

    slots[free_idx].used = TRUE;
    dxgi_memcpy(&slots[free_idx].key, guid, sizeof(DXGI_GUID));
    slots[free_idx].size = data_size;
    dxgi_memcpy(slots[free_idx].data, data, data_size);
    return S_OK;
}

static HRESULT dxgi_priv_get(
    const DXGI_PRIVATE_ENTRY *slots,
    const DXGI_GUID *guid,
    UINT *data_size,
    void *data
) {
    if (guid == NULL || data_size == NULL) return E_INVALIDARG;
    for (UINT i = 0; i < DXGI_MAX_PRIVATE_SLOTS; i++) {
        if (slots[i].used && dxgi_memeq(&slots[i].key, guid, sizeof(DXGI_GUID))) {
            UINT required = slots[i].size;
            if (data == NULL) {
                *data_size = required;
                return S_OK;
            }
            if (*data_size < required) {
                *data_size = required;
                return DXGI_ERROR_MORE_DATA;
            }
            dxgi_memcpy(data, slots[i].data, required);
            *data_size = required;
            return S_OK;
        }
    }
    *data_size = 0u;
    return DXGI_ERROR_NOT_FOUND;
}

/* ---- Standard adapter metadata ---- */

static void dxgi_fill_adapter_desc1(UINT adapter_index, DXGI_ADAPTER_DESC1_FLAT *out) {
    dxgi_memset(out, 0, sizeof(*out));
    if (adapter_index == 0u) {
        dxgi_copy_ascii_to_utf16(out->Description, 128u, "vibeOS Virtual GPU");
        out->VendorId = 0x1B36u;
        out->DeviceId = 0x0100u;
        out->SubSysId = 0x11001AF4u;
        out->Revision = 1u;
        out->DedicatedVideoMemory = VIBEOS_VIRTUAL_GPU_VRAM;
        out->DedicatedSystemMemory = 0ULL;
        out->SharedSystemMemory = VIBEOS_SHARED_SYS_MEM;
        out->AdapterLuid.LowPart = 0x0000BEEFu;
        out->AdapterLuid.HighPart = 0;
        out->Flags = DXGI_ADAPTER_FLAG_NONE;
    } else {
        dxgi_copy_ascii_to_utf16(out->Description, 128u, "Microsoft Basic Render Driver");
        out->VendorId = 0x1414u;
        out->DeviceId = 0x008Cu;
        out->SubSysId = 0u;
        out->Revision = 0u;
        out->DedicatedVideoMemory = 0ULL;
        out->DedicatedSystemMemory = 0ULL;
        out->SharedSystemMemory = VIBEOS_SHARED_SYS_MEM;
        out->AdapterLuid.LowPart = 0x0000008Cu;
        out->AdapterLuid.HighPart = 0;
        out->Flags = DXGI_ADAPTER_FLAG_SOFTWARE;
    }
}

/* ---- Factory creation and methods ---- */

static HRESULT dxgi_create_factory_internal(UINT version, UINT flags, UINT *pp_factory) {
    if (pp_factory == NULL) return E_POINTER;
    if ((flags & ~DXGI_CREATE_FACTORY_DEBUG) != 0u) return E_INVALIDARG;

    for (UINT i = 0; i < DXGI_MAX_FACTORIES; i++) {
        if (!g_factories[i].used) {
            dxgi_memset(&g_factories[i], 0, sizeof(g_factories[i]));
            g_factories[i].used = TRUE;
            g_factories[i].ref_count = 1u;
            g_factories[i].flags = flags;
            g_factories[i].version = version;
            *pp_factory = dxgi_make_handle(DXGI_KIND_FACTORY, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT CreateDXGIFactory(const DXGI_GUID *riid, UINT *pp_factory) {
    (void)riid;
    return dxgi_create_factory_internal(0u, 0u, pp_factory);
}

WASM_EXPORT HRESULT CreateDXGIFactory1(const DXGI_GUID *riid, UINT *pp_factory) {
    (void)riid;
    return dxgi_create_factory_internal(1u, 0u, pp_factory);
}

WASM_EXPORT HRESULT CreateDXGIFactory2(UINT flags, const DXGI_GUID *riid, UINT *pp_factory) {
    (void)riid;
    return dxgi_create_factory_internal(2u, flags, pp_factory);
}

WASM_EXPORT ULONG dxgi_factory_addref(UINT factory) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return 0u;
    g_factories[idx].ref_count++;
    return g_factories[idx].ref_count;
}

WASM_EXPORT ULONG dxgi_factory_release(UINT factory) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return 0u;
    if (g_factories[idx].ref_count > 1u) {
        g_factories[idx].ref_count--;
        return g_factories[idx].ref_count;
    }
    dxgi_memset(&g_factories[idx], 0, sizeof(g_factories[idx]));
    return 0u;
}

WASM_EXPORT UINT dxgi_factory_get_flags(UINT factory) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return 0u;
    return g_factories[idx].flags;
}

WASM_EXPORT BOOL dxgi_factory_is_current(UINT factory) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return FALSE;
    return TRUE;
}

WASM_EXPORT HRESULT dxgi_factory_make_window_association(UINT factory, UINT hwnd, UINT flags) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    if ((flags & ~DXGI_MWA_VALID) != 0u) return DXGI_ERROR_INVALID_CALL;
    g_factories[idx].window_assoc_hwnd = hwnd;
    g_factories[idx].window_assoc_flags = flags;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_factory_get_window_association(UINT factory, UINT *out_hwnd) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_hwnd == NULL) return E_POINTER;
    *out_hwnd = g_factories[idx].window_assoc_hwnd;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_factory_set_private_data(
    UINT factory,
    const DXGI_GUID *guid,
    UINT data_size,
    const void *data
) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    return dxgi_priv_set(g_factories[idx].priv, guid, data_size, data);
}

WASM_EXPORT HRESULT dxgi_factory_get_private_data(
    UINT factory,
    const DXGI_GUID *guid,
    UINT *data_size,
    void *data
) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    return dxgi_priv_get(g_factories[idx].priv, guid, data_size, data);
}

/* ---- Adapter enumeration and methods ---- */

static UINT dxgi_acquire_adapter(UINT adapter_index) {
    if (!g_adapters[adapter_index].used) {
        dxgi_memset(&g_adapters[adapter_index], 0, sizeof(g_adapters[adapter_index]));
        g_adapters[adapter_index].used = TRUE;
        g_adapters[adapter_index].adapter_index = adapter_index;
        g_adapters[adapter_index].ref_count = 1u;
    } else {
        g_adapters[adapter_index].ref_count++;
    }
    return dxgi_make_handle(DXGI_KIND_ADAPTER, adapter_index);
}

WASM_EXPORT HRESULT dxgi_factory_enum_adapters(UINT factory, UINT adapter_idx, UINT *pp_adapter) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (pp_adapter == NULL) return E_POINTER;
    if (adapter_idx >= DXGI_MAX_ADAPTERS) {
        *pp_adapter = 0u;
        return DXGI_ERROR_NOT_FOUND;
    }
    *pp_adapter = dxgi_acquire_adapter(adapter_idx);
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_factory_enum_adapters1(UINT factory, UINT adapter_idx, UINT *pp_adapter) {
    return dxgi_factory_enum_adapters(factory, adapter_idx, pp_adapter);
}

WASM_EXPORT HRESULT dxgi_factory_enum_adapter_by_luid(
    UINT factory,
    DWORD low_part,
    LONG high_part,
    UINT *pp_adapter
) {
    int idx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (idx < 0 || !g_factories[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (pp_adapter == NULL) return E_POINTER;
    for (UINT i = 0; i < DXGI_MAX_ADAPTERS; i++) {
        DXGI_ADAPTER_DESC1_FLAT d;
        dxgi_fill_adapter_desc1(i, &d);
        if (d.AdapterLuid.LowPart == low_part && d.AdapterLuid.HighPart == high_part) {
            *pp_adapter = dxgi_acquire_adapter(i);
            return S_OK;
        }
    }
    *pp_adapter = 0u;
    return DXGI_ERROR_NOT_FOUND;
}

WASM_EXPORT HRESULT dxgi_factory_enum_adapter_by_gpu_preference(
    UINT factory,
    UINT adapter_idx,
    UINT gpu_preference,
    UINT *pp_adapter
) {
    (void)gpu_preference;
    /* Hardware adapter 0 is preferred for both high-perf and min-power here. */
    return dxgi_factory_enum_adapters1(factory, adapter_idx, pp_adapter);
}

WASM_EXPORT ULONG dxgi_adapter_addref(UINT adapter) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return 0u;
    g_adapters[idx].ref_count++;
    return g_adapters[idx].ref_count;
}

WASM_EXPORT ULONG dxgi_adapter_release(UINT adapter) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return 0u;
    if (g_adapters[idx].ref_count > 1u) {
        g_adapters[idx].ref_count--;
        return g_adapters[idx].ref_count;
    }
    dxgi_memset(&g_adapters[idx], 0, sizeof(g_adapters[idx]));
    return 0u;
}

WASM_EXPORT HRESULT dxgi_adapter_get_desc1(UINT adapter, DXGI_ADAPTER_DESC1_FLAT *out_desc) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_desc == NULL) return E_POINTER;
    dxgi_fill_adapter_desc1((UINT)idx, out_desc);
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_adapter_query_video_memory_info(
    UINT adapter,
    UINT node_index,
    UINT memory_segment_group,
    DXGI_QUERY_VIDEO_MEMORY_INFO *out_info
) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_info == NULL) return E_POINTER;
    if (node_index != 0u) return E_INVALIDARG;

    DXGI_ADAPTER_DESC1_FLAT d;
    dxgi_fill_adapter_desc1((UINT)idx, &d);

    dxgi_memset(out_info, 0, sizeof(*out_info));
    if (memory_segment_group == DXGI_MEMORY_SEGMENT_GROUP_LOCAL) {
        UINT64 budget = d.DedicatedVideoMemory;
        UINT64 usage = (UINT64)g_adapters[idx].video_memory_usage_mb * 1024ULL * 1024ULL;
        if (usage > budget) usage = budget;
        out_info->Budget = budget;
        out_info->CurrentUsage = usage;
        out_info->AvailableForReservation = budget / 2ULL;
        out_info->CurrentReservation =
            (UINT64)g_adapters[idx].video_memory_reservation_mb * 1024ULL * 1024ULL;
        return S_OK;
    }
    if (memory_segment_group == DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL) {
        out_info->Budget = d.SharedSystemMemory;
        out_info->CurrentUsage = 0ULL;
        out_info->AvailableForReservation = d.SharedSystemMemory / 2ULL;
        out_info->CurrentReservation = 0ULL;
        return S_OK;
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT dxgi_adapter_set_video_memory_reservation(
    UINT adapter,
    UINT node_index,
    UINT memory_segment_group,
    UINT64 reservation_bytes
) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (node_index != 0u || memory_segment_group != DXGI_MEMORY_SEGMENT_GROUP_LOCAL) {
        return E_INVALIDARG;
    }
    DXGI_ADAPTER_DESC1_FLAT d;
    dxgi_fill_adapter_desc1((UINT)idx, &d);
    if (reservation_bytes > d.DedicatedVideoMemory / 2ULL) {
        return E_INVALIDARG;
    }
    g_adapters[idx].video_memory_reservation_mb = (UINT)(reservation_bytes / (1024ULL * 1024ULL));
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_adapter_enum_outputs(UINT adapter, UINT output_idx, UINT *pp_output) {
    int idx = dxgi_decode_handle(adapter, DXGI_KIND_ADAPTER, DXGI_MAX_ADAPTERS);
    if (idx < 0 || !g_adapters[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (pp_output == NULL) return E_POINTER;
    /* Only primary hardware adapter exposes physical output DISPLAY1. */
    if (idx != 0 || output_idx >= DXGI_MAX_OUTPUTS) {
        *pp_output = 0u;
        return DXGI_ERROR_NOT_FOUND;
    }
    if (!g_outputs[output_idx].used) {
        dxgi_memset(&g_outputs[output_idx], 0, sizeof(g_outputs[output_idx]));
        g_outputs[output_idx].used = TRUE;
        g_outputs[output_idx].adapter_index = (UINT)idx;
        g_outputs[output_idx].output_index = output_idx;
        g_outputs[output_idx].ref_count = 1u;
    } else {
        g_outputs[output_idx].ref_count++;
    }
    *pp_output = dxgi_make_handle(DXGI_KIND_OUTPUT, output_idx);
    return S_OK;
}

/* ---- Output methods ---- */

WASM_EXPORT ULONG dxgi_output_addref(UINT output) {
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return 0u;
    g_outputs[idx].ref_count++;
    return g_outputs[idx].ref_count;
}

WASM_EXPORT ULONG dxgi_output_release(UINT output) {
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return 0u;
    if (g_outputs[idx].ref_count > 1u) {
        g_outputs[idx].ref_count--;
        return g_outputs[idx].ref_count;
    }
    dxgi_memset(&g_outputs[idx], 0, sizeof(g_outputs[idx]));
    return 0u;
}

WASM_EXPORT HRESULT dxgi_output_get_desc(UINT output, DXGI_OUTPUT_DESC_FLAT *out_desc) {
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_desc == NULL) return E_POINTER;
    dxgi_memset(out_desc, 0, sizeof(*out_desc));
    dxgi_copy_ascii_to_utf16(out_desc->DeviceName, 32u, "\\\\.\\DISPLAY1");
    out_desc->Left = 0;
    out_desc->Top = 0;
    out_desc->Right = 1920;
    out_desc->Bottom = 1080;
    out_desc->AttachedToDesktop = TRUE;
    out_desc->Rotation = DXGI_MODE_ROTATION_IDENTITY;
    out_desc->MonitorHandle = 0x00010001u;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_output_get_display_mode_list(
    UINT output,
    UINT enum_format,
    UINT flags,
    UINT *num_modes,
    DXGI_MODE_DESC *out_modes
) {
    (void)flags;
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (num_modes == NULL) return E_POINTER;

    UINT total = 0u;
    for (UINT f = 0; f < NUM_STD_FMTS; f++) {
        if (enum_format != DXGI_FORMAT_UNKNOWN && g_standard_formats[f] != enum_format) {
            continue;
        }
        total += (UINT)NUM_STD_RES;
    }

    if (out_modes == NULL) {
        *num_modes = total;
        return S_OK;
    }

    UINT cap = *num_modes;
    UINT written = 0u;
    for (UINT f = 0; f < NUM_STD_FMTS; f++) {
        if (enum_format != DXGI_FORMAT_UNKNOWN && g_standard_formats[f] != enum_format) {
            continue;
        }
        for (UINT r = 0; r < NUM_STD_RES; r++) {
            if (written < cap) {
                out_modes[written].Width = g_standard_resolutions[r].width;
                out_modes[written].Height = g_standard_resolutions[r].height;
                out_modes[written].RefreshRate.Numerator = 60u;
                out_modes[written].RefreshRate.Denominator = 1u;
                out_modes[written].Format = g_standard_formats[f];
                out_modes[written].ScanlineOrdering = DXGI_MODE_SCANLINE_ORDER_PROGRESSIVE;
                out_modes[written].Scaling = DXGI_MODE_SCALING_UNSPECIFIED;
                written++;
            }
        }
    }
    *num_modes = written;
    return (written < total) ? DXGI_ERROR_MORE_DATA : S_OK;
}

WASM_EXPORT HRESULT dxgi_output_find_closest_matching_mode(
    UINT output,
    const DXGI_MODE_DESC *mode_to_match,
    DXGI_MODE_DESC *closest_match
) {
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (mode_to_match == NULL || closest_match == NULL) return E_POINTER;

    BOOL found = FALSE;
    UINT64 best_score = ~0ULL;
    DXGI_MODE_DESC best;
    dxgi_memset(&best, 0, sizeof(best));

    for (UINT f = 0; f < NUM_STD_FMTS; f++) {
        for (UINT r = 0; r < NUM_STD_RES; r++) {
            DXGI_MODE_DESC cand;
            cand.Width = g_standard_resolutions[r].width;
            cand.Height = g_standard_resolutions[r].height;
            cand.RefreshRate.Numerator = 60u;
            cand.RefreshRate.Denominator = 1u;
            cand.Format = g_standard_formats[f];
            cand.ScanlineOrdering = DXGI_MODE_SCANLINE_ORDER_PROGRESSIVE;
            cand.Scaling = DXGI_MODE_SCALING_UNSPECIFIED;

            UINT64 score = dxgi_mode_distance(&cand, mode_to_match);
            if (!found || score < best_score) {
                found = TRUE;
                best_score = score;
                best = cand;
            }
        }
    }
    if (!found) return DXGI_ERROR_NOT_FOUND;
    *closest_match = best;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_output_wait_for_vblank(UINT output) {
    int idx = dxgi_decode_handle(output, DXGI_KIND_OUTPUT, DXGI_MAX_OUTPUTS);
    if (idx < 0 || !g_outputs[idx].used) return DXGI_ERROR_INVALID_CALL;
    g_outputs[idx].vblank_count++;
    return S_OK;
}

/* ---- Swap chain creation and state machine ---- */

static BOOL dxgi_is_valid_swap_effect(UINT effect) {
    return effect == DXGI_SWAP_EFFECT_DISCARD ||
           effect == DXGI_SWAP_EFFECT_SEQUENTIAL ||
           effect == DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL ||
           effect == DXGI_SWAP_EFFECT_FLIP_DISCARD;
}

static BOOL dxgi_is_flip_model(UINT effect) {
    return effect == DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL ||
           effect == DXGI_SWAP_EFFECT_FLIP_DISCARD;
}

WASM_EXPORT HRESULT dxgi_create_swap_chain(
    UINT factory,
    const DXGI_SWAP_CHAIN_DESC_FLAT *desc,
    UINT *pp_swap_chain
) {
    int fidx = dxgi_decode_handle(factory, DXGI_KIND_FACTORY, DXGI_MAX_FACTORIES);
    if (fidx < 0 || !g_factories[fidx].used) return DXGI_ERROR_INVALID_CALL;
    if (desc == NULL || pp_swap_chain == NULL) return E_POINTER;

    if (desc->Width == 0u || desc->Height == 0u ||
        desc->Width > DXGI_MAX_DIMENSION || desc->Height > DXGI_MAX_DIMENSION) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (!dxgi_is_valid_swap_effect(desc->SwapEffect)) {
        return DXGI_ERROR_INVALID_CALL;
    }
    UINT min_buffers = dxgi_is_flip_model(desc->SwapEffect) ? 2u : 1u;
    if (desc->BufferCount < min_buffers || desc->BufferCount > DXGI_MAX_BUFFER_COUNT) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (desc->Format == DXGI_FORMAT_UNKNOWN || !dxgi_format_is_valid(desc->Format)) {
        return DXGI_ERROR_INVALID_CALL;
    }

    for (UINT i = 0; i < DXGI_MAX_SWAP_CHAINS; i++) {
        if (!g_swap_chains[i].used) {
            DXGI_SWAP_CHAIN_STATE *sc = &g_swap_chains[i];
            dxgi_memset(sc, 0, sizeof(*sc));
            sc->used = TRUE;
            sc->ref_count = 1u;
            sc->desc = *desc;
            if (sc->desc.SampleCount == 0u) sc->desc.SampleCount = 1u;
            if (sc->desc.RefreshRateDen == 0u) {
                sc->desc.RefreshRateNum = 60u;
                sc->desc.RefreshRateDen = 1u;
            }
            sc->current_back_buffer = 0u;
            sc->front_buffer = desc->BufferCount - 1u;
            sc->present_count = 0u;
            sc->sync_refresh_count = 0u;
            sc->last_sync_interval = 0u;
            sc->color_space = DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709;
            sc->rotation = DXGI_MODE_ROTATION_IDENTITY;
            sc->max_frame_latency = 3u;
            sc->fullscreen = desc->Windowed ? FALSE : TRUE;
            *pp_swap_chain = dxgi_make_handle(DXGI_KIND_SWAP_CHAIN, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT ULONG dxgi_swap_chain_addref(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    g_swap_chains[idx].ref_count++;
    return g_swap_chains[idx].ref_count;
}

WASM_EXPORT ULONG dxgi_swap_chain_release(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    if (g_swap_chains[idx].ref_count > 1u) {
        g_swap_chains[idx].ref_count--;
        return g_swap_chains[idx].ref_count;
    }
    dxgi_memset(&g_swap_chains[idx], 0, sizeof(g_swap_chains[idx]));
    return 0u;
}

WASM_EXPORT HRESULT dxgi_swap_chain_present(UINT swap_chain, UINT sync_interval, UINT flags) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (sync_interval > 4u) return DXGI_ERROR_INVALID_CALL;

    if ((flags & DXGI_PRESENT_TEST) != 0u) {
        return S_OK;
    }

    DXGI_SWAP_CHAIN_STATE *sc = &g_swap_chains[idx];
    if ((flags & DXGI_PRESENT_DO_NOT_SEQUENCE) == 0u) {
        sc->front_buffer = sc->current_back_buffer;
        sc->current_back_buffer = (sc->current_back_buffer + 1u) % sc->desc.BufferCount;
        sc->present_count++;
    }
    sc->sync_refresh_count += (sync_interval == 0u) ? 1u : sync_interval;
    sc->last_sync_interval = sync_interval;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_resize_buffers(
    UINT swap_chain,
    UINT buffer_count,
    UINT width,
    UINT height,
    UINT new_format,
    UINT swap_chain_flags
) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;

    DXGI_SWAP_CHAIN_STATE *sc = &g_swap_chains[idx];
    UINT count = (buffer_count == 0u) ? sc->desc.BufferCount : buffer_count;
    UINT fmt = (new_format == DXGI_FORMAT_UNKNOWN) ? sc->desc.Format : new_format;
    UINT min_buffers = dxgi_is_flip_model(sc->desc.SwapEffect) ? 2u : 1u;

    if (width == 0u || height == 0u ||
        width > DXGI_MAX_DIMENSION || height > DXGI_MAX_DIMENSION) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (count < min_buffers || count > DXGI_MAX_BUFFER_COUNT) {
        return DXGI_ERROR_INVALID_CALL;
    }
    if (!dxgi_format_is_valid(fmt)) {
        return DXGI_ERROR_INVALID_CALL;
    }

    sc->desc.BufferCount = count;
    sc->desc.Width = width;
    sc->desc.Height = height;
    sc->desc.Format = fmt;
    sc->desc.Flags = swap_chain_flags;
    sc->current_back_buffer = 0u;
    sc->front_buffer = count - 1u;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_desc(UINT swap_chain, DXGI_SWAP_CHAIN_DESC_FLAT *out_desc) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_desc == NULL) return E_POINTER;
    *out_desc = g_swap_chains[idx].desc;
    return S_OK;
}

WASM_EXPORT UINT dxgi_swap_chain_get_current_back_buffer_index(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    return g_swap_chains[idx].current_back_buffer;
}

WASM_EXPORT UINT dxgi_swap_chain_get_front_buffer_index(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    return g_swap_chains[idx].front_buffer;
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_last_present_count(UINT swap_chain, UINT *out_count) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_count == NULL) return E_POINTER;
    *out_count = g_swap_chains[idx].present_count;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_frame_statistics(
    UINT swap_chain,
    DXGI_FRAME_STATISTICS_FLAT *out_stats
) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_stats == NULL) return E_POINTER;
    const DXGI_SWAP_CHAIN_STATE *sc = &g_swap_chains[idx];
    out_stats->PresentCount = sc->present_count;
    out_stats->PresentRefreshCount = sc->sync_refresh_count;
    out_stats->SyncRefreshCount = sc->sync_refresh_count;
    out_stats->SyncQPCTime = (UINT64)sc->sync_refresh_count * 166667ULL;
    out_stats->SyncGPUTime = out_stats->SyncQPCTime;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_fullscreen_state(UINT swap_chain, BOOL fullscreen) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    g_swap_chains[idx].fullscreen = fullscreen ? TRUE : FALSE;
    g_swap_chains[idx].desc.Windowed = fullscreen ? FALSE : TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_fullscreen_state(UINT swap_chain, BOOL *out_fullscreen) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_fullscreen == NULL) return E_POINTER;
    *out_fullscreen = g_swap_chains[idx].fullscreen;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_color_space1(UINT swap_chain, UINT color_space) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (color_space > 24u && color_space != DXGI_COLOR_SPACE_CUSTOM) {
        return E_INVALIDARG;
    }
    g_swap_chains[idx].color_space = color_space;
    return S_OK;
}

WASM_EXPORT UINT dxgi_swap_chain_get_color_space1(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    return g_swap_chains[idx].color_space;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_rotation(UINT swap_chain, UINT rotation) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (rotation < DXGI_MODE_ROTATION_IDENTITY || rotation > DXGI_MODE_ROTATION_ROTATE270) {
        return E_INVALIDARG;
    }
    g_swap_chains[idx].rotation = rotation;
    return S_OK;
}

WASM_EXPORT UINT dxgi_swap_chain_get_rotation(UINT swap_chain) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return 0u;
    return g_swap_chains[idx].rotation;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_max_frame_latency(UINT swap_chain, UINT max_latency) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (max_latency == 0u || max_latency > 16u) return E_INVALIDARG;
    g_swap_chains[idx].max_frame_latency = max_latency;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_max_frame_latency(UINT swap_chain, UINT *out_max_latency) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (out_max_latency == NULL) return E_POINTER;
    *out_max_latency = g_swap_chains[idx].max_frame_latency;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_hdr_metadata(
    UINT swap_chain,
    const DXGI_HDR_METADATA_HDR10 *meta
) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    if (meta == NULL) {
        g_swap_chains[idx].hdr_metadata_set = FALSE;
        dxgi_memset(&g_swap_chains[idx].hdr_metadata, 0, sizeof(g_swap_chains[idx].hdr_metadata));
        return S_OK;
    }
    g_swap_chains[idx].hdr_metadata = *meta;
    g_swap_chains[idx].hdr_metadata_set = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT dxgi_swap_chain_set_private_data(
    UINT swap_chain,
    const DXGI_GUID *guid,
    UINT data_size,
    const void *data
) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    return dxgi_priv_set(g_swap_chains[idx].priv, guid, data_size, data);
}

WASM_EXPORT HRESULT dxgi_swap_chain_get_private_data(
    UINT swap_chain,
    const DXGI_GUID *guid,
    UINT *data_size,
    void *data
) {
    int idx = dxgi_decode_handle(swap_chain, DXGI_KIND_SWAP_CHAIN, DXGI_MAX_SWAP_CHAINS);
    if (idx < 0 || !g_swap_chains[idx].used) return DXGI_ERROR_INVALID_CALL;
    return dxgi_priv_get(g_swap_chains[idx].priv, guid, data_size, data);
}

/* ---- Module-level dxgi.dll exports ---- */

WASM_EXPORT HRESULT DXGIDeclareAdapterRemovalSupport(void) {
    g_adapter_removal_supported = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT DXGIGetDebugInterface1(UINT flags, const DXGI_GUID *riid, UINT *pp_debug) {
    (void)flags;
    (void)riid;
    if (pp_debug != NULL) *pp_debug = 0u;
    return E_NOINTERFACE;
}
