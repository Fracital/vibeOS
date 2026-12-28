/*
 * Modern Windows windowscodecs.dll (Windows Imaging Component, WIC) core
 * pixel format registry, GUID lookup, container sniffing, BMP/PNG/GIF/ICO/JPEG
 * header parsers, IEEE CRC32 / Adler-32 checksums, pixel format conversion,
 * FlipRotate, rect clip/intersect, stride-safe CopyPixels, and nearest/bilinear
 * scaling ported to standalone C for wasm32-freestanding.
 *
 * Verified repository origins:
 *   - rust/crates/vibe-win/src/d3d12_wic/wic.rs:
 *       WicPixelFormat, WicBitmap, WicFormatConverter, WicBitmapScaler,
 *       WicBitmapClipper, WicBitmapFlipRotator, WicBitmapTransformOptions,
 *       crc32_ieee, adler32, BMP/PNG/ICO parsing rules.
 *   - rust/crates/vibe-win/src/media_imaging_fonts_dlls/wic.rs:
 *       WINCODEC_* HRESULT values, GUID_ContainerFormat*, GUID_WICPixelFormat*,
 *       WicContainerFormat sniffing rules.
 *
 * Specification constants match Windows WIC SDK headers:
 *   - wincodec.h (GUID_WICPixelFormat*, GUID_ContainerFormat*,
 *                 WICBitmapTransformOptions, WICBitmapInterpolationMode)
 *   - wincodecsdk.h
 *   - winerror.h (S_OK, E_INVALIDARG, E_OUTOFMEMORY, E_POINTER, E_HANDLE,
 *                 WINCODEC_ERR_*)
 *   - ISO/IEC 15948 (PNG signature, IHDR, CRC32)
 *   - Microsoft BMP/DIB and ICO/CUR wire format specifications
 *   - GIF87a / GIF89a specification
 *   - ISO/IEC 10918-1 (JPEG SOI/SOF marker scan)
 *
 * Zero imports, static pools, no stubs, no mocks, no placeholders.
 * Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

/* ---- HRESULT / WINCODEC error codes ---- */

#define S_OK                               0x00000000u
#define E_INVALIDARG                       0x80070057u
#define E_OUTOFMEMORY                      0x8007000Eu
#define E_POINTER                          0x80004003u
#define E_HANDLE                           0x80070006u

#define WINCODEC_ERR_GENERIC_ERROR         0x80004005u
#define WINCODEC_ERR_INVALIDPARAMETER      0x80070057u
#define WINCODEC_ERR_PROPERTYNOTFOUND      0x88982F40u
#define WINCODEC_ERR_COMPONENTNOTFOUND     0x88982F50u
#define WINCODEC_ERR_BADIMAGE              0x88982F60u
#define WINCODEC_ERR_BADHEADER             0x88982F61u
#define WINCODEC_ERR_FRAMEMISSING          0x88982F62u
#define WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT 0x88982F80u
#define WINCODEC_ERR_UNSUPPORTEDOPERATION  0x88982F81u

/* ---- Container format IDs ---- */

#define WIC_CONTAINER_UNKNOWN 0u
#define WIC_CONTAINER_BMP     1u
#define WIC_CONTAINER_PNG     2u
#define WIC_CONTAINER_JPEG    3u
#define WIC_CONTAINER_GIF     4u
#define WIC_CONTAINER_TIFF    5u
#define WIC_CONTAINER_ICO     6u

/* ---- Pixel format IDs ---- */

#define WIC_FMT_DONT_CARE     0u
#define WIC_FMT_1BPP_INDEXED  1u
#define WIC_FMT_2BPP_INDEXED  2u
#define WIC_FMT_4BPP_INDEXED  3u
#define WIC_FMT_8BPP_INDEXED  4u
#define WIC_FMT_8BPP_GRAY     5u
#define WIC_FMT_16BPP_BGR555  6u
#define WIC_FMT_16BPP_BGR565  7u
#define WIC_FMT_16BPP_GRAY    8u
#define WIC_FMT_24BPP_BGR     9u
#define WIC_FMT_24BPP_RGB     10u
#define WIC_FMT_32BPP_BGR     11u
#define WIC_FMT_32BPP_BGRA    12u
#define WIC_FMT_32BPP_PBGRA   13u
#define WIC_FMT_32BPP_RGB     14u
#define WIC_FMT_32BPP_RGBA    15u
#define WIC_FMT_32BPP_PRGBA   16u
#define WIC_FMT_32BPP_CMYK    17u
#define WIC_FMT_COUNT         18u

/* ---- WICBitmapTransformOptions (wincodec.h) ---- */

#define WIC_TRANSFORM_ROTATE0          0u
#define WIC_TRANSFORM_ROTATE90         1u
#define WIC_TRANSFORM_ROTATE180        2u
#define WIC_TRANSFORM_ROTATE270        3u
#define WIC_TRANSFORM_FLIP_HORIZONTAL  8u
#define WIC_TRANSFORM_FLIP_VERTICAL    16u

/* ---- WICBitmapInterpolationMode ---- */

#define WIC_INTERP_NEAREST_NEIGHBOR 0u
#define WIC_INTERP_BILINEAR         1u

/* ---- BMP compression constants ---- */

#define BI_RGB       0u
#define BI_RLE8      1u
#define BI_RLE4      2u
#define BI_BITFIELDS 3u

/* ---- Static scratch buffers for wasm32 host/guest interop ---- */

#define WIC_SCRATCH_SIZE 65536u
#define WIC_INFO_WORDS   16u

static BYTE g_scratch_a[WIC_SCRATCH_SIZE];
static BYTE g_scratch_b[WIC_SCRATCH_SIZE];
static uint32_t g_info_buf[WIC_INFO_WORDS];

/* ---- Static generational bitmap descriptor pool ---- */

#define WIC_MAX_BITMAPS 64u

typedef struct {
    uint32_t gen;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    uint32_t format;
    BYTE in_use;
} WicBitmapDesc;

static WicBitmapDesc g_bitmaps[WIC_MAX_BITMAPS];
static uint32_t g_bitmap_next_gen = 1u;
static uint32_t g_bitmap_live = 0u;

/* ---- GUID helper macros (Windows little-endian GUID memory layout) ---- */

#define GUID_LE(d1, d2, d3, b0, b1, b2, b3, b4, b5, b6, b7) \
    { \
        (BYTE)((d1) & 0xFFu), (BYTE)(((d1) >> 8) & 0xFFu), \
        (BYTE)(((d1) >> 16) & 0xFFu), (BYTE)(((d1) >> 24) & 0xFFu), \
        (BYTE)((d2) & 0xFFu), (BYTE)(((d2) >> 8) & 0xFFu), \
        (BYTE)((d3) & 0xFFu), (BYTE)(((d3) >> 8) & 0xFFu), \
        (BYTE)(b0), (BYTE)(b1), (BYTE)(b2), (BYTE)(b3), \
        (BYTE)(b4), (BYTE)(b5), (BYTE)(b6), (BYTE)(b7) \
    }

/* ---- Container GUID table ---- */

typedef struct {
    uint32_t id;
    BYTE guid[16];
} WicContainerEntry;

static const WicContainerEntry g_containers[] = {
    { WIC_CONTAINER_BMP,  GUID_LE(0x0AF1D87Eu, 0xFCFEu, 0x4188u, 0xBD, 0xEB, 0xA7, 0x90, 0x64, 0x71, 0xCB, 0xE3) },
    { WIC_CONTAINER_PNG,  GUID_LE(0x1B7CFAF4u, 0x713Fu, 0x473Cu, 0xBB, 0xCD, 0x61, 0x37, 0x42, 0x5F, 0xAE, 0xAF) },
    { WIC_CONTAINER_JPEG, GUID_LE(0x19E4A5AAu, 0x5662u, 0x4FC5u, 0xA0, 0xC0, 0x17, 0x58, 0x02, 0x8E, 0x10, 0x57) },
    { WIC_CONTAINER_GIF,  GUID_LE(0x1F8A5601u, 0x7D4Du, 0x4CBDu, 0x9C, 0x82, 0x1B, 0xC8, 0xD4, 0xEE, 0xB9, 0xA5) },
    { WIC_CONTAINER_TIFF, GUID_LE(0x163BCC30u, 0xE2E9u, 0x4F0Bu, 0x96, 0x1D, 0xA3, 0xE9, 0xFD, 0xB7, 0x88, 0xA3) },
    { WIC_CONTAINER_ICO,  GUID_LE(0xA3A860C4u, 0x338Fu, 0x4C17u, 0x91, 0x9A, 0xFB, 0xA4, 0xB5, 0x62, 0x8F, 0x21) }
};

#define WIC_CONTAINER_TABLE_LEN ((uint32_t)(sizeof(g_containers) / sizeof(g_containers[0])))

/* ---- Pixel format registry table ---- */

typedef struct {
    uint32_t id;
    BYTE guid[16];
    BYTE bpp;
    BYTE channels;
    BYTE flags;
} WicPixelFormatEntry;

#define WIC_PF_FLAG_ALPHA         0x01u
#define WIC_PF_FLAG_PREMULTIPLIED 0x02u
#define WIC_PF_FLAG_INDEXED       0x04u
#define WIC_PF_FLAG_GRAY          0x08u
#define WIC_PF_FLAG_BGR           0x10u
#define WIC_PF_FLAG_CONVERTIBLE   0x20u

static const WicPixelFormatEntry g_pixel_formats[WIC_FMT_COUNT] = {
    { WIC_FMT_DONT_CARE,    GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x00),  0, 0, 0x00u },
    { WIC_FMT_1BPP_INDEXED, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x01),  1, 1, WIC_PF_FLAG_INDEXED },
    { WIC_FMT_2BPP_INDEXED, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x02),  2, 1, WIC_PF_FLAG_INDEXED },
    { WIC_FMT_4BPP_INDEXED, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x03),  4, 1, WIC_PF_FLAG_INDEXED },
    { WIC_FMT_8BPP_INDEXED, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x04),  8, 1, WIC_PF_FLAG_INDEXED },
    { WIC_FMT_8BPP_GRAY,    GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x08),  8, 1, WIC_PF_FLAG_GRAY | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_16BPP_BGR555, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x09), 16, 3, WIC_PF_FLAG_BGR },
    { WIC_FMT_16BPP_BGR565, GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0A), 16, 3, WIC_PF_FLAG_BGR },
    { WIC_FMT_16BPP_GRAY,   GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0B), 16, 1, WIC_PF_FLAG_GRAY },
    { WIC_FMT_24BPP_BGR,    GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0C), 24, 3, WIC_PF_FLAG_BGR | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_24BPP_RGB,    GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0D), 24, 3, WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_BGR,    GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0E), 32, 3, WIC_PF_FLAG_BGR | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_BGRA,   GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x0F), 32, 4, WIC_PF_FLAG_ALPHA | WIC_PF_FLAG_BGR | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_PBGRA,  GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x10), 32, 4, WIC_PF_FLAG_ALPHA | WIC_PF_FLAG_PREMULTIPLIED | WIC_PF_FLAG_BGR | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_RGB,    GUID_LE(0xD98C6B95u, 0x3EE3u, 0x4895u, 0xA4, 0x8F, 0x62, 0xD2, 0x36, 0x42, 0xA7, 0x03), 32, 3, WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_RGBA,   GUID_LE(0xF5C7AD2Du, 0x6A8Du, 0x43DDu, 0xA7, 0xA8, 0xA2, 0x99, 0x35, 0x26, 0x1A, 0xE9), 32, 4, WIC_PF_FLAG_ALPHA | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_PRGBA,  GUID_LE(0x3CC4A650u, 0xA527u, 0x4D37u, 0xA9, 0x16, 0x31, 0x42, 0xC7, 0xEB, 0xED, 0xBA), 32, 4, WIC_PF_FLAG_ALPHA | WIC_PF_FLAG_PREMULTIPLIED | WIC_PF_FLAG_CONVERTIBLE },
    { WIC_FMT_32BPP_CMYK,   GUID_LE(0x6FDDC324u, 0x4E03u, 0x4BFEu, 0xB1, 0x85, 0x3D, 0x77, 0x76, 0x8D, 0xC9, 0x1C), 32, 4, 0x00u }
};

/* ---- Internal helpers ---- */

static int guid_eq(const BYTE *a, const BYTE *b) {
    for (uint32_t i = 0; i < 16u; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static void guid_copy(BYTE *dst, const BYTE *src) {
    for (uint32_t i = 0; i < 16u; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16_le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static int32_t read_i32_le(const BYTE *p) {
    return (int32_t)read_u32_le(p);
}

static uint16_t read_u16_be(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t read_u32_be(const BYTE *p) {
    return ((uint32_t)p[0] << 24)
         | ((uint32_t)p[1] << 16)
         | ((uint32_t)p[2] << 8)
         | (uint32_t)p[3];
}

static uint32_t align_up_u32(uint32_t v, uint32_t align, int *overflow) {
    if (align <= 1u) {
        return v;
    }
    uint32_t rem = v % align;
    if (rem == 0u) {
        return v;
    }
    uint32_t add = align - rem;
    if (v > 0xFFFFFFFFu - add) {
        *overflow = 1;
        return 0u;
    }
    return v + add;
}

static uint32_t calc_stride_internal(uint32_t width, uint32_t bpp, uint32_t align) {
    if (width == 0u || bpp == 0u) {
        return 0u;
    }
    uint64_t bits = (uint64_t)width * (uint64_t)bpp;
    uint64_t bytes = (bits + 7u) / 8u;
    if (bytes > 0xFFFFFFFFu) {
        return 0u;
    }
    int overflow = 0;
    uint32_t stride = align_up_u32((uint32_t)bytes, align, &overflow);
    if (overflow) {
        return 0u;
    }
    return stride;
}

static BYTE clamp_u8_i32(int32_t v) {
    if (v < 0) return 0u;
    if (v > 255) return 255u;
    return (BYTE)v;
}

static BYTE premul_u8(BYTE c, BYTE a) {
    return (BYTE)(((uint32_t)c * (uint32_t)a + 127u) / 255u);
}

static BYTE unpremul_u8(BYTE c_pre, BYTE a) {
    if (a == 0u) {
        return 0u;
    }
    uint32_t v = ((uint32_t)c_pre * 255u + (uint32_t)(a >> 1)) / (uint32_t)a;
    return (v > 255u) ? 255u : (BYTE)v;
}

static BYTE rgb_to_gray_u8(BYTE r, BYTE g, BYTE b) {
    return (BYTE)((77u * (uint32_t)r + 150u * (uint32_t)g + 29u * (uint32_t)b + 128u) >> 8);
}

static uint32_t fmt_bytes_per_pixel(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    uint32_t bpp = g_pixel_formats[fmt].bpp;
    if (bpp < 8u || (bpp & 7u) != 0u) {
        return 0u;
    }
    return bpp >> 3;
}

static void decode_pixel_rgba(const BYTE *src, uint32_t fmt, BYTE out[4]) {
    switch (fmt) {
        case WIC_FMT_32BPP_RGBA:
            out[0] = src[0];
            out[1] = src[1];
            out[2] = src[2];
            out[3] = src[3];
            break;
        case WIC_FMT_32BPP_BGRA:
            out[0] = src[2];
            out[1] = src[1];
            out[2] = src[0];
            out[3] = src[3];
            break;
        case WIC_FMT_32BPP_RGB:
            out[0] = src[0];
            out[1] = src[1];
            out[2] = src[2];
            out[3] = 255u;
            break;
        case WIC_FMT_32BPP_BGR:
            out[0] = src[2];
            out[1] = src[1];
            out[2] = src[0];
            out[3] = 255u;
            break;
        case WIC_FMT_24BPP_RGB:
            out[0] = src[0];
            out[1] = src[1];
            out[2] = src[2];
            out[3] = 255u;
            break;
        case WIC_FMT_24BPP_BGR:
            out[0] = src[2];
            out[1] = src[1];
            out[2] = src[0];
            out[3] = 255u;
            break;
        case WIC_FMT_8BPP_GRAY:
            out[0] = src[0];
            out[1] = src[0];
            out[2] = src[0];
            out[3] = 255u;
            break;
        case WIC_FMT_32BPP_PBGRA: {
            BYTE a = src[3];
            out[0] = unpremul_u8(src[2], a);
            out[1] = unpremul_u8(src[1], a);
            out[2] = unpremul_u8(src[0], a);
            out[3] = a;
            break;
        }
        case WIC_FMT_32BPP_PRGBA: {
            BYTE a = src[3];
            out[0] = unpremul_u8(src[0], a);
            out[1] = unpremul_u8(src[1], a);
            out[2] = unpremul_u8(src[2], a);
            out[3] = a;
            break;
        }
        default:
            out[0] = 0u;
            out[1] = 0u;
            out[2] = 0u;
            out[3] = 0u;
            break;
    }
}

static void encode_pixel_rgba(const BYTE rgba[4], uint32_t fmt, BYTE *dst) {
    BYTE r = rgba[0];
    BYTE g = rgba[1];
    BYTE b = rgba[2];
    BYTE a = rgba[3];
    switch (fmt) {
        case WIC_FMT_32BPP_RGBA:
            dst[0] = r;
            dst[1] = g;
            dst[2] = b;
            dst[3] = a;
            break;
        case WIC_FMT_32BPP_BGRA:
            dst[0] = b;
            dst[1] = g;
            dst[2] = r;
            dst[3] = a;
            break;
        case WIC_FMT_32BPP_RGB:
            dst[0] = r;
            dst[1] = g;
            dst[2] = b;
            dst[3] = 255u;
            break;
        case WIC_FMT_32BPP_BGR:
            dst[0] = b;
            dst[1] = g;
            dst[2] = r;
            dst[3] = 255u;
            break;
        case WIC_FMT_24BPP_RGB:
            dst[0] = r;
            dst[1] = g;
            dst[2] = b;
            break;
        case WIC_FMT_24BPP_BGR:
            dst[0] = b;
            dst[1] = g;
            dst[2] = r;
            break;
        case WIC_FMT_8BPP_GRAY:
            dst[0] = rgb_to_gray_u8(r, g, b);
            break;
        case WIC_FMT_32BPP_PBGRA:
            dst[0] = premul_u8(b, a);
            dst[1] = premul_u8(g, a);
            dst[2] = premul_u8(r, a);
            dst[3] = a;
            break;
        case WIC_FMT_32BPP_PRGBA:
            dst[0] = premul_u8(r, a);
            dst[1] = premul_u8(g, a);
            dst[2] = premul_u8(b, a);
            dst[3] = a;
            break;
        default:
            break;
    }
}

/* ---- Exported scratch & interop accessors ---- */

WASM_EXPORT uint32_t wic_get_scratch_a(void) {
    return (uint32_t)(uintptr_t)g_scratch_a;
}

WASM_EXPORT uint32_t wic_get_scratch_b(void) {
    return (uint32_t)(uintptr_t)g_scratch_b;
}

WASM_EXPORT uint32_t wic_get_scratch_size(void) {
    return WIC_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t wic_get_info_buf(void) {
    return (uint32_t)(uintptr_t)g_info_buf;
}

/* ---- Exported pixel format registry ---- */

WASM_EXPORT uint32_t wic_pixel_format_count(void) {
    return WIC_FMT_COUNT;
}

WASM_EXPORT uint32_t wic_pixel_format_from_guid(const BYTE *guid16) {
    if (!guid16) {
        return WIC_FMT_DONT_CARE;
    }
    for (uint32_t i = 0; i < WIC_FMT_COUNT; i++) {
        if (guid_eq(guid16, g_pixel_formats[i].guid)) {
            return g_pixel_formats[i].id;
        }
    }
    return WIC_FMT_DONT_CARE;
}

WASM_EXPORT uint32_t wic_pixel_format_get_guid(uint32_t fmt, BYTE *out_guid16) {
    if (!out_guid16) {
        return E_POINTER;
    }
    if (fmt >= WIC_FMT_COUNT) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    guid_copy(out_guid16, g_pixel_formats[fmt].guid);
    return S_OK;
}

WASM_EXPORT uint32_t wic_pixel_format_bpp(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    return (uint32_t)g_pixel_formats[fmt].bpp;
}

WASM_EXPORT uint32_t wic_pixel_format_channels(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    return (uint32_t)g_pixel_formats[fmt].channels;
}

WASM_EXPORT uint32_t wic_pixel_format_has_alpha(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    return (g_pixel_formats[fmt].flags & WIC_PF_FLAG_ALPHA) ? 1u : 0u;
}

WASM_EXPORT uint32_t wic_pixel_format_is_premultiplied(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    return (g_pixel_formats[fmt].flags & WIC_PF_FLAG_PREMULTIPLIED) ? 1u : 0u;
}

WASM_EXPORT uint32_t wic_pixel_format_is_indexed(uint32_t fmt) {
    if (fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    return (g_pixel_formats[fmt].flags & WIC_PF_FLAG_INDEXED) ? 1u : 0u;
}

WASM_EXPORT uint32_t wic_pixel_format_is_convertible(uint32_t src_fmt, uint32_t dst_fmt) {
    if (src_fmt >= WIC_FMT_COUNT || dst_fmt >= WIC_FMT_COUNT) {
        return 0u;
    }
    if (src_fmt == WIC_FMT_DONT_CARE || dst_fmt == WIC_FMT_DONT_CARE) {
        return 0u;
    }
    if (src_fmt == dst_fmt) {
        return 1u;
    }
    if ((g_pixel_formats[src_fmt].flags & WIC_PF_FLAG_CONVERTIBLE) &&
        (g_pixel_formats[dst_fmt].flags & WIC_PF_FLAG_CONVERTIBLE)) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t wic_calc_stride(uint32_t width, uint32_t bpp, uint32_t alignment) {
    return calc_stride_internal(width, bpp, alignment);
}

WASM_EXPORT uint32_t wic_calc_buffer_size(
    uint32_t width,
    uint32_t height,
    uint32_t fmt,
    uint32_t stride_align,
    uint32_t *out_stride,
    uint32_t *out_size
) {
    if (!out_stride || !out_size) {
        return E_POINTER;
    }
    if (width == 0u || height == 0u) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    uint32_t bpp = wic_pixel_format_bpp(fmt);
    if (bpp == 0u) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    uint32_t stride = calc_stride_internal(width, bpp, stride_align);
    if (stride == 0u) {
        return E_OUTOFMEMORY;
    }
    uint64_t total = (uint64_t)stride * (uint64_t)height;
    if (total > 0xFFFFFFFFu) {
        return E_OUTOFMEMORY;
    }
    *out_stride = stride;
    *out_size = (uint32_t)total;
    return S_OK;
}

/* ---- Exported container format registry & sniffing ---- */

WASM_EXPORT uint32_t wic_container_from_guid(const BYTE *guid16) {
    if (!guid16) {
        return WIC_CONTAINER_UNKNOWN;
    }
    for (uint32_t i = 0; i < WIC_CONTAINER_TABLE_LEN; i++) {
        if (guid_eq(guid16, g_containers[i].guid)) {
            return g_containers[i].id;
        }
    }
    return WIC_CONTAINER_UNKNOWN;
}

WASM_EXPORT uint32_t wic_container_get_guid(uint32_t container, BYTE *out_guid16) {
    if (!out_guid16) {
        return E_POINTER;
    }
    for (uint32_t i = 0; i < WIC_CONTAINER_TABLE_LEN; i++) {
        if (g_containers[i].id == container) {
            guid_copy(out_guid16, g_containers[i].guid);
            return S_OK;
        }
    }
    return WINCODEC_ERR_COMPONENTNOTFOUND;
}

WASM_EXPORT uint32_t wic_sniff_container(const BYTE *data, uint32_t len) {
    if (!data || len < 2u) {
        return WIC_CONTAINER_UNKNOWN;
    }
    if (data[0] == 'B' && data[1] == 'M') {
        return WIC_CONTAINER_BMP;
    }
    if (len >= 8u &&
        data[0] == 0x89u && data[1] == 'P' && data[2] == 'N' && data[3] == 'G' &&
        data[4] == 0x0Du && data[5] == 0x0Au && data[6] == 0x1Au && data[7] == 0x0Au) {
        return WIC_CONTAINER_PNG;
    }
    if (len >= 3u && data[0] == 0xFFu && data[1] == 0xD8u && data[2] == 0xFFu) {
        return WIC_CONTAINER_JPEG;
    }
    if (len >= 6u &&
        data[0] == 'G' && data[1] == 'I' && data[2] == 'F' && data[3] == '8' &&
        (data[4] == '7' || data[4] == '9') && data[5] == 'a') {
        return WIC_CONTAINER_GIF;
    }
    if (len >= 4u &&
        ((data[0] == 'I' && data[1] == 'I' && data[2] == 42u && data[3] == 0u) ||
         (data[0] == 'M' && data[1] == 'M' && data[2] == 0u && data[3] == 42u))) {
        return WIC_CONTAINER_TIFF;
    }
    if (len >= 6u &&
        data[0] == 0u && data[1] == 0u && data[2] == 1u && data[3] == 0u) {
        return WIC_CONTAINER_ICO;
    }
    return WIC_CONTAINER_UNKNOWN;
}

/* ---- Exported checksums (PNG CRC32 and zlib Adler-32) ---- */

WASM_EXPORT uint32_t wic_crc32_ieee(const BYTE *data, uint32_t len) {
    if (!data && len > 0u) {
        return 0u;
    }
    uint32_t crc = 0xFFFFFFFFu;
    for (uint32_t i = 0; i < len; i++) {
        crc ^= (uint32_t)data[i];
        for (uint32_t bit = 0; bit < 8u; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return ~crc;
}

WASM_EXPORT uint32_t wic_adler32(const BYTE *data, uint32_t len) {
    if (!data && len > 0u) {
        return 1u;
    }
    uint32_t a = 1u;
    uint32_t b = 0u;
    for (uint32_t i = 0; i < len; i++) {
        a = (a + (uint32_t)data[i]) % 65521u;
        b = (b + a) % 65521u;
    }
    return (b << 16) | a;
}

/* ---- Exported container header parsers ---- */

/*
 * wic_parse_bmp_header:
 *   out_info[0] = width
 *   out_info[1] = height (absolute)
 *   out_info[2] = bpp
 *   out_info[3] = compression (BI_*)
 *   out_info[4] = pixel data offset (bfOffBits)
 *   out_info[5] = top_down (1 if signed height < 0, else 0)
 *   out_info[6] = WIC_FMT_* id
 *   out_info[7] = row stride (4-byte aligned)
 *   out_info[8] = pixel array byte size (stride * height)
 */
WASM_EXPORT uint32_t wic_parse_bmp_header(const BYTE *data, uint32_t len, uint32_t *out_info) {
    if (!data || !out_info) {
        return E_POINTER;
    }
    if (len < 26u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (data[0] != 'B' || data[1] != 'M') {
        return WINCODEC_ERR_BADHEADER;
    }
    uint32_t data_offset = read_u32_le(data + 10);
    uint32_t dib_size = read_u32_le(data + 14);

    uint32_t width = 0u;
    uint32_t height = 0u;
    uint32_t top_down = 0u;
    uint16_t planes = 0u;
    uint16_t bpp = 0u;
    uint32_t compression = BI_RGB;

    if (dib_size == 12u) {
        /* BITMAPCOREHEADER */
        width = (uint32_t)read_u16_le(data + 18);
        height = (uint32_t)read_u16_le(data + 20);
        planes = read_u16_le(data + 22);
        bpp = read_u16_le(data + 24);
    } else if (dib_size >= 40u) {
        /* BITMAPINFOHEADER and V2-V5 extensions */
        if (len < 54u) {
            return WINCODEC_ERR_BADHEADER;
        }
        int32_t sw = read_i32_le(data + 18);
        int32_t sh = read_i32_le(data + 22);
        if (sw <= 0 || sh == 0 || sh == -2147483647 - 1) {
            return WINCODEC_ERR_BADHEADER;
        }
        width = (uint32_t)sw;
        if (sh < 0) {
            top_down = 1u;
            height = (uint32_t)(-sh);
        } else {
            height = (uint32_t)sh;
        }
        planes = read_u16_le(data + 26);
        bpp = read_u16_le(data + 28);
        compression = read_u32_le(data + 30);
    } else {
        return WINCODEC_ERR_BADHEADER;
    }

    if (width == 0u || height == 0u || planes != 1u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (compression > BI_BITFIELDS) {
        return WINCODEC_ERR_UNSUPPORTEDOPERATION;
    }

    uint32_t fmt = WIC_FMT_DONT_CARE;
    switch (bpp) {
        case 1u:  fmt = WIC_FMT_1BPP_INDEXED; break;
        case 4u:  fmt = WIC_FMT_4BPP_INDEXED; break;
        case 8u:  fmt = WIC_FMT_8BPP_INDEXED; break;
        case 16u: fmt = WIC_FMT_16BPP_BGR555; break;
        case 24u: fmt = WIC_FMT_24BPP_BGR;    break;
        case 32u: fmt = WIC_FMT_32BPP_BGRA;   break;
        default:  return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }

    uint32_t stride = calc_stride_internal(width, (uint32_t)bpp, 4u);
    if (stride == 0u) {
        return E_OUTOFMEMORY;
    }
    uint64_t img_size = (uint64_t)stride * (uint64_t)height;
    if (img_size > 0xFFFFFFFFu) {
        return E_OUTOFMEMORY;
    }

    out_info[0] = width;
    out_info[1] = height;
    out_info[2] = (uint32_t)bpp;
    out_info[3] = compression;
    out_info[4] = data_offset;
    out_info[5] = top_down;
    out_info[6] = fmt;
    out_info[7] = stride;
    out_info[8] = (uint32_t)img_size;
    return S_OK;
}

/*
 * wic_parse_png_header:
 *   Validates 8-byte PNG signature and IHDR chunk (length, type, IEEE CRC32).
 *   out_info[0] = width
 *   out_info[1] = height
 *   out_info[2] = bit_depth
 *   out_info[3] = color_type (0=gray, 2=rgb, 3=indexed, 4=gray+a, 6=rgba)
 *   out_info[4] = interlace (0 or 1)
 *   out_info[5] = WIC_FMT_* id
 *   out_info[6] = crc_valid (1 if CRC matches, 0 if mismatch)
 *   out_info[7] = bits per pixel
 *   out_info[8] = unfiltered scanline bytes (excluding 1-byte filter type)
 */
WASM_EXPORT uint32_t wic_parse_png_header(const BYTE *data, uint32_t len, uint32_t *out_info) {
    if (!data || !out_info) {
        return E_POINTER;
    }
    if (len < 33u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (data[0] != 0x89u || data[1] != 'P' || data[2] != 'N' || data[3] != 'G' ||
        data[4] != 0x0Du || data[5] != 0x0Au || data[6] != 0x1Au || data[7] != 0x0Au) {
        return WINCODEC_ERR_BADHEADER;
    }
    uint32_t ihdr_len = read_u32_be(data + 8);
    if (ihdr_len != 13u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (data[12] != 'I' || data[13] != 'H' || data[14] != 'D' || data[15] != 'R') {
        return WINCODEC_ERR_BADHEADER;
    }

    uint32_t expected_crc = read_u32_be(data + 29);
    uint32_t actual_crc = wic_crc32_ieee(data + 12, 17u);
    uint32_t crc_valid = (expected_crc == actual_crc) ? 1u : 0u;

    uint32_t width = read_u32_be(data + 16);
    uint32_t height = read_u32_be(data + 20);
    BYTE bit_depth = data[24];
    BYTE color_type = data[25];
    BYTE compression = data[26];
    BYTE filter = data[27];
    BYTE interlace = data[28];

    if (width == 0u || height == 0u || compression != 0u || filter != 0u || interlace > 1u) {
        return WINCODEC_ERR_BADHEADER;
    }

    uint32_t channels = 0u;
    uint32_t fmt = WIC_FMT_DONT_CARE;
    switch (color_type) {
        case 0u:
            if (bit_depth != 1u && bit_depth != 2u && bit_depth != 4u && bit_depth != 8u && bit_depth != 16u) {
                return WINCODEC_ERR_BADHEADER;
            }
            channels = 1u;
            fmt = (bit_depth == 16u) ? WIC_FMT_16BPP_GRAY : WIC_FMT_8BPP_GRAY;
            break;
        case 2u:
            if (bit_depth != 8u && bit_depth != 16u) {
                return WINCODEC_ERR_BADHEADER;
            }
            channels = 3u;
            fmt = WIC_FMT_24BPP_RGB;
            break;
        case 3u:
            if (bit_depth != 1u && bit_depth != 2u && bit_depth != 4u && bit_depth != 8u) {
                return WINCODEC_ERR_BADHEADER;
            }
            channels = 1u;
            if (bit_depth == 1u) fmt = WIC_FMT_1BPP_INDEXED;
            else if (bit_depth == 2u) fmt = WIC_FMT_2BPP_INDEXED;
            else if (bit_depth == 4u) fmt = WIC_FMT_4BPP_INDEXED;
            else fmt = WIC_FMT_8BPP_INDEXED;
            break;
        case 4u:
            if (bit_depth != 8u && bit_depth != 16u) {
                return WINCODEC_ERR_BADHEADER;
            }
            channels = 2u;
            fmt = WIC_FMT_32BPP_RGBA;
            break;
        case 6u:
            if (bit_depth != 8u && bit_depth != 16u) {
                return WINCODEC_ERR_BADHEADER;
            }
            channels = 4u;
            fmt = WIC_FMT_32BPP_RGBA;
            break;
        default:
            return WINCODEC_ERR_BADHEADER;
    }

    uint32_t bpp = (uint32_t)bit_depth * channels;
    uint32_t scanline = calc_stride_internal(width, bpp, 1u);
    if (scanline == 0u) {
        return E_OUTOFMEMORY;
    }

    out_info[0] = width;
    out_info[1] = height;
    out_info[2] = (uint32_t)bit_depth;
    out_info[3] = (uint32_t)color_type;
    out_info[4] = (uint32_t)interlace;
    out_info[5] = fmt;
    out_info[6] = crc_valid;
    out_info[7] = bpp;
    out_info[8] = scanline;
    if (!crc_valid) {
        return WINCODEC_ERR_BADIMAGE;
    }
    return S_OK;
}

/*
 * wic_parse_gif_header:
 *   out_info[0] = width
 *   out_info[1] = height
 *   out_info[2] = version (87 or 89)
 *   out_info[3] = has_gct (0 or 1)
 *   out_info[4] = gct_entries (0 if no GCT, else 2..256)
 *   out_info[5] = bg_color_index
 *   out_info[6] = color_resolution_bits (1..8)
 *   out_info[7] = pixel_aspect_ratio (raw byte)
 *   out_info[8] = gct_byte_size (gct_entries * 3)
 */
WASM_EXPORT uint32_t wic_parse_gif_header(const BYTE *data, uint32_t len, uint32_t *out_info) {
    if (!data || !out_info) {
        return E_POINTER;
    }
    if (len < 13u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (data[0] != 'G' || data[1] != 'I' || data[2] != 'F' || data[3] != '8' || data[5] != 'a') {
        return WINCODEC_ERR_BADHEADER;
    }
    uint32_t version = 0u;
    if (data[4] == '7') version = 87u;
    else if (data[4] == '9') version = 89u;
    else return WINCODEC_ERR_BADHEADER;

    uint32_t width = (uint32_t)read_u16_le(data + 6);
    uint32_t height = (uint32_t)read_u16_le(data + 8);
    if (width == 0u || height == 0u) {
        return WINCODEC_ERR_BADHEADER;
    }

    BYTE packed = data[10];
    uint32_t has_gct = (packed & 0x80u) ? 1u : 0u;
    uint32_t color_res = (uint32_t)((packed >> 4) & 0x07u) + 1u;
    uint32_t gct_entries = has_gct ? (1u << ((packed & 0x07u) + 1u)) : 0u;
    uint32_t bg_index = (uint32_t)data[11];
    uint32_t pixel_aspect = (uint32_t)data[12];

    out_info[0] = width;
    out_info[1] = height;
    out_info[2] = version;
    out_info[3] = has_gct;
    out_info[4] = gct_entries;
    out_info[5] = bg_index;
    out_info[6] = color_res;
    out_info[7] = pixel_aspect;
    out_info[8] = gct_entries * 3u;
    return S_OK;
}

/*
 * wic_parse_ico_entry:
 *   out_entry[0] = width (0 byte decoded as 256)
 *   out_entry[1] = height (0 byte decoded as 256)
 *   out_entry[2] = color_count
 *   out_entry[3] = planes (ICO) or hotspot_x (CUR)
 *   out_entry[4] = bpp (ICO) or hotspot_y (CUR)
 *   out_entry[5] = bytes_in_res
 *   out_entry[6] = image_offset
 *   out_entry[7] = is_png_payload (1 if payload starts with PNG signature)
 */
WASM_EXPORT uint32_t wic_parse_ico_entry(
    const BYTE *data,
    uint32_t len,
    uint32_t index,
    uint32_t *out_entry
) {
    if (!data || !out_entry) {
        return E_POINTER;
    }
    if (len < 6u) {
        return WINCODEC_ERR_BADHEADER;
    }
    uint16_t reserved = read_u16_le(data + 0);
    uint16_t type = read_u16_le(data + 2);
    uint16_t count = read_u16_le(data + 4);
    if (reserved != 0u || (type != 1u && type != 2u) || count == 0u) {
        return WINCODEC_ERR_BADHEADER;
    }
    if (index >= (uint32_t)count) {
        return WINCODEC_ERR_FRAMEMISSING;
    }
    uint32_t dir_off = 6u + index * 16u;
    if (dir_off > len || (len - dir_off) < 16u) {
        return WINCODEC_ERR_BADHEADER;
    }

    uint32_t w = (uint32_t)data[dir_off + 0];
    uint32_t h = (uint32_t)data[dir_off + 1];
    if (w == 0u) w = 256u;
    if (h == 0u) h = 256u;

    uint32_t color_count = (uint32_t)data[dir_off + 2];
    uint32_t planes = (uint32_t)read_u16_le(data + dir_off + 4);
    uint32_t bpp = (uint32_t)read_u16_le(data + dir_off + 6);
    uint32_t bytes_in_res = read_u32_le(data + dir_off + 8);
    uint32_t image_offset = read_u32_le(data + dir_off + 12);

    uint32_t is_png = 0u;
    if (bytes_in_res >= 8u && image_offset <= len && (len - image_offset) >= 8u) {
        const BYTE *p = data + image_offset;
        if (p[0] == 0x89u && p[1] == 'P' && p[2] == 'N' && p[3] == 'G' &&
            p[4] == 0x0Du && p[5] == 0x0Au && p[6] == 0x1Au && p[7] == 0x0Au) {
            is_png = 1u;
        }
    }

    out_entry[0] = w;
    out_entry[1] = h;
    out_entry[2] = color_count;
    out_entry[3] = planes;
    out_entry[4] = bpp;
    out_entry[5] = bytes_in_res;
    out_entry[6] = image_offset;
    out_entry[7] = is_png;
    return S_OK;
}

/*
 * wic_parse_ico_header:
 *   out_info[0] = type (1=ICO, 2=CUR)
 *   out_info[1] = image count
 *   out_info[2] = first entry width
 *   out_info[3] = first entry height
 *   out_info[4] = first entry color_count
 *   out_info[5] = first entry planes
 *   out_info[6] = first entry bpp
 *   out_info[7] = first entry bytes_in_res
 *   out_info[8] = first entry image_offset
 */
WASM_EXPORT uint32_t wic_parse_ico_header(const BYTE *data, uint32_t len, uint32_t *out_info) {
    if (!data || !out_info) {
        return E_POINTER;
    }
    if (len < 22u) {
        return WINCODEC_ERR_BADHEADER;
    }
    uint16_t reserved = read_u16_le(data + 0);
    uint16_t type = read_u16_le(data + 2);
    uint16_t count = read_u16_le(data + 4);
    if (reserved != 0u || (type != 1u && type != 2u) || count == 0u) {
        return WINCODEC_ERR_BADHEADER;
    }
    uint32_t entry[8];
    uint32_t hr = wic_parse_ico_entry(data, len, 0u, entry);
    if (hr != S_OK) {
        return hr;
    }
    out_info[0] = (uint32_t)type;
    out_info[1] = (uint32_t)count;
    out_info[2] = entry[0];
    out_info[3] = entry[1];
    out_info[4] = entry[2];
    out_info[5] = entry[3];
    out_info[6] = entry[4];
    out_info[7] = entry[5];
    out_info[8] = entry[6];
    return S_OK;
}

/*
 * wic_parse_jpeg_header:
 *   Scans JPEG marker stream starting at SOI (FF D8) for SOF0/SOF1/SOF2.
 *   out_info[0] = width
 *   out_info[1] = height
 *   out_info[2] = sample precision (bits)
 *   out_info[3] = component count
 *   out_info[4] = SOF marker byte (0xC0, 0xC1, 0xC2)
 *   out_info[5] = WIC_FMT_* id
 *   out_info[6] = progressive (1 if SOF2, else 0)
 *   out_info[7] = has_jfif_app0 (1 if APP0 JFIF found)
 *   out_info[8] = SOF segment offset
 */
WASM_EXPORT uint32_t wic_parse_jpeg_header(const BYTE *data, uint32_t len, uint32_t *out_info) {
    if (!data || !out_info) {
        return E_POINTER;
    }
    if (len < 4u || data[0] != 0xFFu || data[1] != 0xD8u) {
        return WINCODEC_ERR_BADHEADER;
    }

    uint32_t pos = 2u;
    uint32_t is_jfif = 0u;

    while (pos < len) {
        if (data[pos] != 0xFFu) {
            return WINCODEC_ERR_BADHEADER;
        }
        while (pos < len && data[pos] == 0xFFu) {
            pos++;
        }
        if (pos >= len) {
            return WINCODEC_ERR_BADHEADER;
        }
        BYTE marker = data[pos++];

        if (marker == 0xD9u || marker == 0xDAu) {
            /* EOI or SOS before SOF */
            return WINCODEC_ERR_BADHEADER;
        }
        if (marker == 0x01u || (marker >= 0xD0u && marker <= 0xD7u)) {
            /* Standalone TEM / RSTn marker */
            continue;
        }
        if (len - pos < 2u) {
            return WINCODEC_ERR_BADHEADER;
        }
        uint32_t seg_len = (uint32_t)read_u16_be(data + pos);
        if (seg_len < 2u || len - pos < seg_len) {
            return WINCODEC_ERR_BADHEADER;
        }

        if (marker == 0xE0u && seg_len >= 7u) {
            if (data[pos + 2] == 'J' && data[pos + 3] == 'F' &&
                data[pos + 4] == 'I' && data[pos + 5] == 'F' && data[pos + 6] == 0u) {
                is_jfif = 1u;
            }
        }

        if (marker == 0xC0u || marker == 0xC1u || marker == 0xC2u) {
            if (seg_len < 8u) {
                return WINCODEC_ERR_BADHEADER;
            }
            BYTE precision = data[pos + 2];
            uint32_t height = (uint32_t)read_u16_be(data + pos + 3);
            uint32_t width = (uint32_t)read_u16_be(data + pos + 5);
            BYTE comps = data[pos + 7];
            if (width == 0u || height == 0u || comps == 0u) {
                return WINCODEC_ERR_BADHEADER;
            }
            uint32_t fmt = WIC_FMT_DONT_CARE;
            if (comps == 1u) fmt = WIC_FMT_8BPP_GRAY;
            else if (comps == 3u) fmt = WIC_FMT_24BPP_RGB;
            else if (comps == 4u) fmt = WIC_FMT_32BPP_CMYK;

            out_info[0] = width;
            out_info[1] = height;
            out_info[2] = (uint32_t)precision;
            out_info[3] = (uint32_t)comps;
            out_info[4] = (uint32_t)marker;
            out_info[5] = fmt;
            out_info[6] = (marker == 0xC2u) ? 1u : 0u;
            out_info[7] = is_jfif;
            out_info[8] = pos - 2u;
            return S_OK;
        }

        pos += seg_len;
    }

    return WINCODEC_ERR_BADHEADER;
}

/* ---- Exported pixel math helpers ---- */

WASM_EXPORT uint32_t wic_premultiply_channel(BYTE c, BYTE a) {
    return (uint32_t)premul_u8(c, a);
}

WASM_EXPORT uint32_t wic_unpremultiply_channel(BYTE c_pre, BYTE a) {
    return (uint32_t)unpremul_u8(c_pre, a);
}

WASM_EXPORT uint32_t wic_rgb_to_gray8(BYTE r, BYTE g, BYTE b) {
    return (uint32_t)rgb_to_gray_u8(r, g, b);
}

/* ---- Exported pixel format converter ---- */

WASM_EXPORT uint32_t wic_convert_pixels(
    const BYTE *src,
    uint32_t src_fmt,
    uint32_t src_stride,
    BYTE *dst,
    uint32_t dst_fmt,
    uint32_t dst_stride,
    uint32_t width,
    uint32_t height
) {
    if (!src || !dst) {
        return E_POINTER;
    }
    if (width == 0u || height == 0u) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    if (!wic_pixel_format_is_convertible(src_fmt, dst_fmt)) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    uint32_t src_bpp = fmt_bytes_per_pixel(src_fmt);
    uint32_t dst_bpp = fmt_bytes_per_pixel(dst_fmt);
    if (src_bpp == 0u || dst_bpp == 0u) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    uint64_t min_src = (uint64_t)width * (uint64_t)src_bpp;
    uint64_t min_dst = (uint64_t)width * (uint64_t)dst_bpp;
    if ((uint64_t)src_stride < min_src || (uint64_t)dst_stride < min_dst) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }

    for (uint32_t y = 0; y < height; y++) {
        const BYTE *srow = src + (uint64_t)y * (uint64_t)src_stride;
        BYTE *drow = dst + (uint64_t)y * (uint64_t)dst_stride;
        if (src_fmt == dst_fmt) {
            uint32_t row_bytes = (uint32_t)min_src;
            for (uint32_t i = 0; i < row_bytes; i++) {
                drow[i] = srow[i];
            }
        } else {
            for (uint32_t x = 0; x < width; x++) {
                BYTE rgba[4];
                decode_pixel_rgba(srow + x * src_bpp, src_fmt, rgba);
                encode_pixel_rgba(rgba, dst_fmt, drow + x * dst_bpp);
            }
        }
    }
    return S_OK;
}

/* ---- Exported rect / clip / CopyPixels helpers ---- */

WASM_EXPORT uint32_t wic_clip_rect_validate(
    uint32_t src_w,
    uint32_t src_h,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h
) {
    if (src_w == 0u || src_h == 0u || w <= 0 || h <= 0) {
        return 0u;
    }
    if (x < 0 || y < 0) {
        return 0u;
    }
    int64_t x2 = (int64_t)x + (int64_t)w;
    int64_t y2 = (int64_t)y + (int64_t)h;
    if (x2 > (int64_t)src_w || y2 > (int64_t)src_h) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t wic_rect_intersect(
    int32_t ax, int32_t ay, int32_t aw, int32_t ah,
    int32_t bx, int32_t by, int32_t bw, int32_t bh,
    int32_t *out_rect
) {
    if (!out_rect) {
        return 0u;
    }
    if (aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) {
        out_rect[0] = 0;
        out_rect[1] = 0;
        out_rect[2] = 0;
        out_rect[3] = 0;
        return 0u;
    }
    int64_t x1 = (ax > bx) ? (int64_t)ax : (int64_t)bx;
    int64_t y1 = (ay > by) ? (int64_t)ay : (int64_t)by;
    int64_t ax2 = (int64_t)ax + (int64_t)aw;
    int64_t ay2 = (int64_t)ay + (int64_t)ah;
    int64_t bx2 = (int64_t)bx + (int64_t)bw;
    int64_t by2 = (int64_t)by + (int64_t)bh;
    int64_t x2 = (ax2 < bx2) ? ax2 : bx2;
    int64_t y2 = (ay2 < by2) ? ay2 : by2;

    if (x2 <= x1 || y2 <= y1) {
        out_rect[0] = 0;
        out_rect[1] = 0;
        out_rect[2] = 0;
        out_rect[3] = 0;
        return 0u;
    }
    out_rect[0] = (int32_t)x1;
    out_rect[1] = (int32_t)y1;
    out_rect[2] = (int32_t)(x2 - x1);
    out_rect[3] = (int32_t)(y2 - y1);
    return 1u;
}

WASM_EXPORT uint32_t wic_copy_pixels(
    const BYTE *src,
    uint32_t src_w,
    uint32_t src_h,
    uint32_t src_stride,
    uint32_t bpp_bytes,
    int32_t rect_x,
    int32_t rect_y,
    int32_t rect_w,
    int32_t rect_h,
    BYTE *dst,
    uint32_t dst_stride,
    uint32_t dst_buf_size
) {
    if (!src || !dst) {
        return E_POINTER;
    }
    if (bpp_bytes == 0u || bpp_bytes > 16u) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    if (!wic_clip_rect_validate(src_w, src_h, rect_x, rect_y, rect_w, rect_h)) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    uint64_t row_bytes = (uint64_t)(uint32_t)rect_w * (uint64_t)bpp_bytes;
    uint64_t min_src_stride = (uint64_t)src_w * (uint64_t)bpp_bytes;
    if ((uint64_t)src_stride < min_src_stride || (uint64_t)dst_stride < row_bytes) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    uint64_t required = (uint64_t)((uint32_t)rect_h - 1u) * (uint64_t)dst_stride + row_bytes;
    if (required > (uint64_t)dst_buf_size) {
        return E_OUTOFMEMORY;
    }

    uint32_t rb = (uint32_t)row_bytes;
    uint32_t rh = (uint32_t)rect_h;
    for (uint32_t r = 0; r < rh; r++) {
        const BYTE *srow = src
            + (uint64_t)((uint32_t)rect_y + r) * (uint64_t)src_stride
            + (uint64_t)(uint32_t)rect_x * (uint64_t)bpp_bytes;
        BYTE *drow = dst + (uint64_t)r * (uint64_t)dst_stride;
        for (uint32_t i = 0; i < rb; i++) {
            drow[i] = srow[i];
        }
    }
    return S_OK;
}

/* ---- Exported FlipRotate transform ---- */

WASM_EXPORT uint32_t wic_flip_rotate(
    const BYTE *src,
    uint32_t src_w,
    uint32_t src_h,
    uint32_t src_stride,
    uint32_t bpp_bytes,
    uint32_t option,
    BYTE *dst,
    uint32_t dst_stride,
    uint32_t *out_w,
    uint32_t *out_h
) {
    if (!src || !dst || !out_w || !out_h) {
        return E_POINTER;
    }
    if (src_w == 0u || src_h == 0u) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    if (bpp_bytes == 0u || bpp_bytes > 16u) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    if (option != WIC_TRANSFORM_ROTATE0 &&
        option != WIC_TRANSFORM_ROTATE90 &&
        option != WIC_TRANSFORM_ROTATE180 &&
        option != WIC_TRANSFORM_ROTATE270 &&
        option != WIC_TRANSFORM_FLIP_HORIZONTAL &&
        option != WIC_TRANSFORM_FLIP_VERTICAL) {
        return WINCODEC_ERR_UNSUPPORTEDOPERATION;
    }

    uint32_t dw = (option == WIC_TRANSFORM_ROTATE90 || option == WIC_TRANSFORM_ROTATE270) ? src_h : src_w;
    uint32_t dh = (option == WIC_TRANSFORM_ROTATE90 || option == WIC_TRANSFORM_ROTATE270) ? src_w : src_h;

    if ((uint64_t)src_stride < (uint64_t)src_w * (uint64_t)bpp_bytes ||
        (uint64_t)dst_stride < (uint64_t)dw * (uint64_t)bpp_bytes) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }

    for (uint32_t y = 0; y < src_h; y++) {
        for (uint32_t x = 0; x < src_w; x++) {
            uint32_t dx = x;
            uint32_t dy = y;
            switch (option) {
                case WIC_TRANSFORM_ROTATE0:
                    dx = x;
                    dy = y;
                    break;
                case WIC_TRANSFORM_ROTATE90:
                    dx = src_h - 1u - y;
                    dy = x;
                    break;
                case WIC_TRANSFORM_ROTATE180:
                    dx = src_w - 1u - x;
                    dy = src_h - 1u - y;
                    break;
                case WIC_TRANSFORM_ROTATE270:
                    dx = y;
                    dy = src_w - 1u - x;
                    break;
                case WIC_TRANSFORM_FLIP_HORIZONTAL:
                    dx = src_w - 1u - x;
                    dy = y;
                    break;
                case WIC_TRANSFORM_FLIP_VERTICAL:
                    dx = x;
                    dy = src_h - 1u - y;
                    break;
            }
            const BYTE *sp = src + (uint64_t)y * (uint64_t)src_stride + (uint64_t)x * (uint64_t)bpp_bytes;
            BYTE *dp = dst + (uint64_t)dy * (uint64_t)dst_stride + (uint64_t)dx * (uint64_t)bpp_bytes;
            for (uint32_t c = 0; c < bpp_bytes; c++) {
                dp[c] = sp[c];
            }
        }
    }

    *out_w = dw;
    *out_h = dh;
    return S_OK;
}

/* ---- Exported Nearest / Bilinear scaler (fixed-point 16.16) ---- */

WASM_EXPORT uint32_t wic_scale_pixels(
    const BYTE *src,
    uint32_t src_w,
    uint32_t src_h,
    uint32_t src_stride,
    uint32_t bpp_bytes,
    BYTE *dst,
    uint32_t dst_w,
    uint32_t dst_h,
    uint32_t dst_stride,
    uint32_t mode
) {
    if (!src || !dst) {
        return E_POINTER;
    }
    if (src_w == 0u || src_h == 0u || dst_w == 0u || dst_h == 0u) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }
    if (bpp_bytes == 0u || bpp_bytes > 16u) {
        return WINCODEC_ERR_UNSUPPORTEDPIXELFORMAT;
    }
    if (mode != WIC_INTERP_NEAREST_NEIGHBOR && mode != WIC_INTERP_BILINEAR) {
        return WINCODEC_ERR_UNSUPPORTEDOPERATION;
    }
    if ((uint64_t)src_stride < (uint64_t)src_w * (uint64_t)bpp_bytes ||
        (uint64_t)dst_stride < (uint64_t)dst_w * (uint64_t)bpp_bytes) {
        return WINCODEC_ERR_INVALIDPARAMETER;
    }

    if (mode == WIC_INTERP_NEAREST_NEIGHBOR) {
        for (uint32_t y = 0; y < dst_h; y++) {
            uint32_t sy = (uint32_t)(((uint64_t)y * (uint64_t)src_h) / (uint64_t)dst_h);
            if (sy >= src_h) sy = src_h - 1u;
            const BYTE *srow = src + (uint64_t)sy * (uint64_t)src_stride;
            BYTE *drow = dst + (uint64_t)y * (uint64_t)dst_stride;
            for (uint32_t x = 0; x < dst_w; x++) {
                uint32_t sx = (uint32_t)(((uint64_t)x * (uint64_t)src_w) / (uint64_t)dst_w);
                if (sx >= src_w) sx = src_w - 1u;
                const BYTE *sp = srow + (uint64_t)sx * (uint64_t)bpp_bytes;
                BYTE *dp = drow + (uint64_t)x * (uint64_t)bpp_bytes;
                for (uint32_t c = 0; c < bpp_bytes; c++) {
                    dp[c] = sp[c];
                }
            }
        }
        return S_OK;
    }

    /* Bilinear using 16.16 fixed-point weights (zero libm dependency) */
    uint64_t step_x = (dst_w > 1u) ? (((uint64_t)(src_w - 1u) << 16) / (uint64_t)(dst_w - 1u)) : 0u;
    uint64_t step_y = (dst_h > 1u) ? (((uint64_t)(src_h - 1u) << 16) / (uint64_t)(dst_h - 1u)) : 0u;

    for (uint32_t y = 0; y < dst_h; y++) {
        uint64_t fy = (uint64_t)y * step_y;
        uint32_t y0 = (uint32_t)(fy >> 16);
        if (y0 >= src_h) y0 = src_h - 1u;
        uint32_t y1 = (y0 + 1u < src_h) ? (y0 + 1u) : y0;
        uint32_t wy = (uint32_t)(fy & 0xFFFFu);
        uint32_t iwy = 65536u - wy;

        const BYTE *row0 = src + (uint64_t)y0 * (uint64_t)src_stride;
        const BYTE *row1 = src + (uint64_t)y1 * (uint64_t)src_stride;
        BYTE *drow = dst + (uint64_t)y * (uint64_t)dst_stride;

        for (uint32_t x = 0; x < dst_w; x++) {
            uint64_t fx = (uint64_t)x * step_x;
            uint32_t x0 = (uint32_t)(fx >> 16);
            if (x0 >= src_w) x0 = src_w - 1u;
            uint32_t x1 = (x0 + 1u < src_w) ? (x0 + 1u) : x0;
            uint32_t wx = (uint32_t)(fx & 0xFFFFu);
            uint32_t iwx = 65536u - wx;

            const BYTE *p00 = row0 + (uint64_t)x0 * (uint64_t)bpp_bytes;
            const BYTE *p10 = row0 + (uint64_t)x1 * (uint64_t)bpp_bytes;
            const BYTE *p01 = row1 + (uint64_t)x0 * (uint64_t)bpp_bytes;
            const BYTE *p11 = row1 + (uint64_t)x1 * (uint64_t)bpp_bytes;
            BYTE *dp = drow + (uint64_t)x * (uint64_t)bpp_bytes;

            for (uint32_t c = 0; c < bpp_bytes; c++) {
                uint64_t top = (uint64_t)p00[c] * (uint64_t)iwx + (uint64_t)p10[c] * (uint64_t)wx;
                uint64_t bot = (uint64_t)p01[c] * (uint64_t)iwx + (uint64_t)p11[c] * (uint64_t)wx;
                uint64_t top_s = (top + 32768u) >> 16;
                uint64_t bot_s = (bot + 32768u) >> 16;
                uint64_t val = (top_s * (uint64_t)iwy + bot_s * (uint64_t)wy + 32768u) >> 16;
                dp[c] = clamp_u8_i32((int32_t)val);
            }
        }
    }
    return S_OK;
}

/* ---- Exported bitmap descriptor handle pool ---- */

static uint32_t pack_handle(uint32_t idx, uint32_t gen) {
    return ((gen & 0xFFFFu) << 16) | (idx + 1u);
}

static int unpack_handle(uint32_t handle, uint32_t *out_idx) {
    uint32_t slot = handle & 0xFFFFu;
    uint32_t gen = handle >> 16;
    if (slot == 0u || slot > WIC_MAX_BITMAPS || gen == 0u) {
        return 0;
    }
    uint32_t idx = slot - 1u;
    if (!g_bitmaps[idx].in_use || g_bitmaps[idx].gen != gen) {
        return 0;
    }
    *out_idx = idx;
    return 1;
}

WASM_EXPORT uint32_t wic_bitmap_create(uint32_t width, uint32_t height, uint32_t fmt) {
    uint32_t stride = 0u;
    uint32_t size = 0u;
    if (wic_calc_buffer_size(width, height, fmt, 1u, &stride, &size) != S_OK) {
        return 0u;
    }
    for (uint32_t i = 0; i < WIC_MAX_BITMAPS; i++) {
        if (!g_bitmaps[i].in_use) {
            uint32_t gen = g_bitmap_next_gen++;
            if (gen == 0u || gen > 0xFFFFu) {
                g_bitmap_next_gen = 1u;
                gen = 1u;
            }
            g_bitmaps[i].gen = gen;
            g_bitmaps[i].width = width;
            g_bitmaps[i].height = height;
            g_bitmaps[i].stride = stride;
            g_bitmaps[i].format = fmt;
            g_bitmaps[i].in_use = 1u;
            g_bitmap_live++;
            return pack_handle(i, gen);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t wic_bitmap_destroy(uint32_t handle) {
    uint32_t idx = 0u;
    if (!unpack_handle(handle, &idx)) {
        return E_HANDLE;
    }
    g_bitmaps[idx].in_use = 0u;
    g_bitmaps[idx].gen = 0u;
    if (g_bitmap_live > 0u) {
        g_bitmap_live--;
    }
    return S_OK;
}

WASM_EXPORT uint32_t wic_bitmap_get_width(uint32_t handle) {
    uint32_t idx = 0u;
    return unpack_handle(handle, &idx) ? g_bitmaps[idx].width : 0u;
}

WASM_EXPORT uint32_t wic_bitmap_get_height(uint32_t handle) {
    uint32_t idx = 0u;
    return unpack_handle(handle, &idx) ? g_bitmaps[idx].height : 0u;
}

WASM_EXPORT uint32_t wic_bitmap_get_stride(uint32_t handle) {
    uint32_t idx = 0u;
    return unpack_handle(handle, &idx) ? g_bitmaps[idx].stride : 0u;
}

WASM_EXPORT uint32_t wic_bitmap_get_format(uint32_t handle) {
    uint32_t idx = 0u;
    return unpack_handle(handle, &idx) ? g_bitmaps[idx].format : WIC_FMT_DONT_CARE;
}

WASM_EXPORT uint32_t wic_bitmap_live_count(void) {
    return g_bitmap_live;
}
