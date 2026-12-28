/*
 * Modern Windows d2d1effects.dll (Direct2D 1.1+ software image effects) core
 * ported to standalone C for wasm32-freestanding.
 *
 * Specification origins (Windows Direct2D Effects SDK headers):
 *   - d2d1effects.h:
 *       CLSID_D2D1* built-in effect class IDs, D2D1_BLEND_MODE,
 *       D2D1_BORDER_MODE, D2D1_COLORMATRIX_ALPHA_MODE,
 *       D2D1_GAUSSIANBLUR_OPTIMIZATION, D2D1_CONVOLVEMATRIX_SCALE_MODE,
 *       D2D1_CHANNEL_SELECTOR, D2D1_COMPOSITE_MODE, and effect property
 *       indices for GaussianBlur, ColorMatrix, Brightness, Contrast,
 *       Saturation, HueRotation, Grayscale, Invert, Exposure, ConvolveMatrix,
 *       Crop, Shadow, Blend, Flood, Premultiply, and UnPremultiply.
 *   - d2d1effectauthor.h:
 *       ID2D1EffectImpl / ID2D1EffectContext property binding and software
 *       effect graph dispatch contracts.
 *   - d2d1_1.h / d2derr.h:
 *       D2D1_MATRIX_5X4_F, D2D1_RECT_F, D2D1_COLOR_F, D2D1_VECTOR_2F, and
 *       D2DERR_* HRESULT status codes.
 *
 * Repository reference for Gaussian blur scratch discipline:
 *   - rust/crates/vibe-win/src/dwm_exact/win7_udwm_exact.rs
 *     (GaussianBlurScratch separable horizontal/vertical blur layout).
 *
 * Zero imports, static pools, freestanding math, no stubs, no mocks,
 * plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef uint32_t HRESULT;

/* ---- Standard and Direct2D HRESULT codes (d2derr.h) ---- */

#define S_OK                                 0x00000000u
#define S_FALSE                              0x00000001u
#define E_FAIL                               0x80004005u
#define E_INVALIDARG                         0x80070057u
#define E_OUTOFMEMORY                        0x8007000Eu
#define E_POINTER                            0x80004003u
#define E_NOINTERFACE                        0x80004002u
#define E_HANDLE                             0x80070006u

#define D2DERR_WRONG_STATE                   0x88990001u
#define D2DERR_UNSUPPORTED_OPERATION         0x88990003u
#define D2DERR_INVALID_CALL                  0x8899000Au
#define D2DERR_BAD_NUMBER                    0x88990011u
#define D2DERR_EXCEEDS_MAX_BITMAP_SIZE       0x8899002Du

/* ---- Direct2D Effect enumerations (d2d1effects.h) ---- */

#define D2D1_BORDER_MODE_SOFT                0u
#define D2D1_BORDER_MODE_HARD                1u

#define D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED 1u
#define D2D1_COLORMATRIX_ALPHA_MODE_STRAIGHT      2u

#define D2D1_GAUSSIANBLUR_OPT_SPEED          0u
#define D2D1_GAUSSIANBLUR_OPT_BALANCED       1u
#define D2D1_GAUSSIANBLUR_OPT_QUALITY        2u

#define D2D1_BLEND_MODE_MULTIPLY             0u
#define D2D1_BLEND_MODE_SCREEN               1u
#define D2D1_BLEND_MODE_DARKEN               2u
#define D2D1_BLEND_MODE_LIGHTEN              3u
#define D2D1_BLEND_MODE_DISSOLVE             4u
#define D2D1_BLEND_MODE_COLOR_BURN           5u
#define D2D1_BLEND_MODE_LINEAR_BURN          6u
#define D2D1_BLEND_MODE_DARKER_COLOR         7u
#define D2D1_BLEND_MODE_LIGHTER_COLOR        8u
#define D2D1_BLEND_MODE_COLOR_DODGE          9u
#define D2D1_BLEND_MODE_LINEAR_DODGE         10u
#define D2D1_BLEND_MODE_OVERLAY              11u
#define D2D1_BLEND_MODE_SOFT_LIGHT           12u
#define D2D1_BLEND_MODE_HARD_LIGHT           13u
#define D2D1_BLEND_MODE_VIVID_LIGHT          14u
#define D2D1_BLEND_MODE_LINEAR_LIGHT         15u
#define D2D1_BLEND_MODE_PIN_LIGHT            16u
#define D2D1_BLEND_MODE_HARD_MIX             17u
#define D2D1_BLEND_MODE_DIFFERENCE           18u
#define D2D1_BLEND_MODE_EXCLUSION            19u
#define D2D1_BLEND_MODE_COUNT                20u

#define D2D1_EDGE_DETECT_SOBEL               0u
#define D2D1_EDGE_DETECT_LAPLACIAN           1u

/* ---- Canonical effect IDs (registry index order) ---- */

#define D2D1_EFFECT_UNKNOWN                  0u
#define D2D1_EFFECT_GAUSSIAN_BLUR            1u
#define D2D1_EFFECT_COLOR_MATRIX             2u
#define D2D1_EFFECT_BRIGHTNESS               3u
#define D2D1_EFFECT_CONTRAST                 4u
#define D2D1_EFFECT_SATURATION               5u
#define D2D1_EFFECT_HUE_ROTATION             6u
#define D2D1_EFFECT_GRAYSCALE                7u
#define D2D1_EFFECT_INVERT                   8u
#define D2D1_EFFECT_EXPOSURE                 9u
#define D2D1_EFFECT_CONVOLVE_MATRIX          10u
#define D2D1_EFFECT_SHARPEN                  11u
#define D2D1_EFFECT_EDGE_DETECT              12u
#define D2D1_EFFECT_CROP                     13u
#define D2D1_EFFECT_FLIP                     14u
#define D2D1_EFFECT_PREMULTIPLY              15u
#define D2D1_EFFECT_UNPREMULTIPLY            16u
#define D2D1_EFFECT_SHADOW                   17u
#define D2D1_EFFECT_BLEND                    18u
#define D2D1_EFFECT_FLOOD                    19u
#define D2D1_EFFECT_BOX_BLUR                 20u
#define D2D1_EFFECT_2D_AFFINE_TRANSFORM      21u
#define D2D1_EFFECT_3D_PERSPECTIVE_TRANSFORM 22u
#define D2D1_EFFECT_3D_TRANSFORM             23u
#define D2D1_EFFECT_ARITHMETIC_COMPOSITE     24u
#define D2D1_EFFECT_ATLAS                    25u
#define D2D1_EFFECT_BITMAP_SOURCE            26u
#define D2D1_EFFECT_BORDER                   27u
#define D2D1_EFFECT_COLOR_MANAGEMENT         28u
#define D2D1_EFFECT_COMPOSITE                29u
#define D2D1_EFFECT_DIRECTIONAL_BLUR         30u
#define D2D1_EFFECT_DISCRETE_TRANSFER        31u
#define D2D1_EFFECT_DISPLACEMENT_MAP         32u
#define D2D1_EFFECT_DISTANT_DIFFUSE          33u
#define D2D1_EFFECT_DISTANT_SPECULAR         34u
#define D2D1_EFFECT_DPI_COMPENSATION         35u
#define D2D1_EFFECT_GAMMA_TRANSFER           36u
#define D2D1_EFFECT_HISTOGRAM                37u
#define D2D1_EFFECT_LINEAR_TRANSFER          38u
#define D2D1_EFFECT_LUMINANCE_TO_ALPHA       39u
#define D2D1_EFFECT_MORPHOLOGY               40u
#define D2D1_EFFECT_OPACITY_METADATA         41u
#define D2D1_EFFECT_POINT_DIFFUSE            42u
#define D2D1_EFFECT_POINT_SPECULAR           43u
#define D2D1_EFFECT_SCALE                    44u
#define D2D1_EFFECT_SPOT_DIFFUSE             45u
#define D2D1_EFFECT_SPOT_SPECULAR            46u
#define D2D1_EFFECT_TABLE_TRANSFER           47u
#define D2D1_EFFECT_TILE                     48u
#define D2D1_EFFECT_TURBULENCE               49u

/* ---- Static pool limits ---- */

#define D2D1_MAX_SURFACES        8u
#define D2D1_MAX_SURFACE_DIM     256u
#define D2D1_MAX_SURFACE_PIXELS  (D2D1_MAX_SURFACE_DIM * D2D1_MAX_SURFACE_DIM)
#define D2D1_MAX_SURFACE_BYTES   (D2D1_MAX_SURFACE_PIXELS * 4u)
#define D2D1_MAX_BLUR_RADIUS     64
#define D2D1_MAX_KERNEL_SIZE     (D2D1_MAX_BLUR_RADIUS * 2 + 1)
#define D2D1_MAX_EFFECTS         32u
#define D2D1_MAX_EFFECT_INPUTS   2u
#define D2D1_MAX_EFFECT_FPROPS   24u
#define D2D1_MAX_EFFECT_UPROPS   8u

#define D2D1_PI                  3.14159265358979323846f
#define D2D1_TWO_PI              6.28318530717958647692f
#define D2D1_LN2                 0.69314718055994530942f

/* ---- Freestanding memory and math helpers (zero imports) ---- */

static void d2d_memcpy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (uint32_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void d2d_memset(void *dst, BYTE val, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    for (uint32_t i = 0; i < n; i++) {
        d[i] = val;
    }
}

static int d2d_memcmp(const void *a, const void *b, uint32_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (uint32_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static uint32_t d2d_strlen(const char *s) {
    uint32_t len = 0;
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

static inline float d2d_fabsf(float x) {
    return x < 0.0f ? -x : x;
}

static inline float d2d_minf(float a, float b) {
    return a < b ? a : b;
}

static inline float d2d_maxf(float a, float b) {
    return a > b ? a : b;
}

static inline float d2d_clampf(float x, float lo, float hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static inline int32_t d2d_clampi(int32_t x, int32_t lo, int32_t hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static inline int d2d_isnanf(float x) {
    return x != x;
}

static inline int d2d_isinff(float x) {
    return x > 3.402823466e38f || x < -3.402823466e38f;
}

static inline float d2d_floorf(float x) {
    int32_t i = (int32_t)x;
    return (float)i - ((float)i > x ? 1.0f : 0.0f);
}

static inline float d2d_ceilf(float x) {
    int32_t i = (int32_t)x;
    return (float)i + ((float)i < x ? 1.0f : 0.0f);
}

static inline BYTE d2d_float_to_byte(float x) {
    if (d2d_isnanf(x) || x <= 0.0f) return 0u;
    if (x >= 1.0f) return 255u;
    return (BYTE)(x * 255.0f + 0.5f);
}

static inline float d2d_byte_to_float(BYTE b) {
    return (float)b * (1.0f / 255.0f);
}

static float d2d_sqrtf(float x) {
    if (x <= 0.0f) return 0.0f;
    float r = x;
    if (r > 1.0f) r = x * 0.5f;
    for (int i = 0; i < 12; i++) {
        float next = 0.5f * (r + x / r);
        if (d2d_fabsf(next - r) < 1e-6f * (r + 1e-6f)) {
            return next;
        }
        r = next;
    }
    return r;
}

static float d2d_expf(float x) {
    if (x > 88.0f) return 3.4e38f;
    if (x < -88.0f) return 0.0f;
    /* Reduce x = k * ln(2) + r with |r| <= ln(2)/2 */
    float kf = d2d_floorf(x * (1.0f / D2D1_LN2) + 0.5f);
    int32_t k = (int32_t)kf;
    float r = x - kf * D2D1_LN2;
    /* Degree-7 Taylor polynomial on [-0.35, 0.35] */
    float r2 = r * r;
    float p = 1.0f + r + r2 * (0.5f + r * (1.0f / 6.0f +
              r * (1.0f / 24.0f + r * (1.0f / 120.0f +
              r * (1.0f / 720.0f + r * (1.0f / 5040.0f))))));
    /* Scale by 2^k via IEEE-754 exponent adjustment */
    int32_t ek = k + 127;
    if (ek <= 0) return 0.0f;
    if (ek >= 255) return 3.4e38f;
    union { uint32_t u; float f; } scale;
    scale.u = ((uint32_t)ek) << 23;
    return p * scale.f;
}

static float d2d_pow2f(float x) {
    return d2d_expf(x * D2D1_LN2);
}

static float d2d_sinf(float x) {
    /* Range reduce into [-pi, pi] */
    float turns = d2d_floorf((x + D2D1_PI) / D2D1_TWO_PI);
    x -= turns * D2D1_TWO_PI;
    if (x > D2D1_PI * 0.5f) {
        x = D2D1_PI - x;
    } else if (x < -D2D1_PI * 0.5f) {
        x = -D2D1_PI - x;
    }
    float x2 = x * x;
    return x * (1.0f + x2 * (-1.0f / 6.0f +
                x2 * (1.0f / 120.0f +
                x2 * (-1.0f / 5040.0f +
                x2 * (1.0f / 362880.0f)))));
}

static float d2d_cosf(float x) {
    return d2d_sinf(x + D2D1_PI * 0.5f);
}

/* ---- CLSID_D2D1* effect registry (d2d1effects.h) ---- */

typedef struct {
    uint32_t effect_id;
    BYTE clsid[16];
    const char *name;
} D2D1EffectRegistryEntry;

/* Little-endian Windows GUID byte encoding macro */
#define GUID_LE(d1, d2, d3, b0, b1, b2, b3, b4, b5, b6, b7) { \
    (BYTE)((d1) & 0xFFu), (BYTE)(((d1) >> 8) & 0xFFu),        \
    (BYTE)(((d1) >> 16) & 0xFFu), (BYTE)(((d1) >> 24) & 0xFFu),\
    (BYTE)((d2) & 0xFFu), (BYTE)(((d2) >> 8) & 0xFFu),        \
    (BYTE)((d3) & 0xFFu), (BYTE)(((d3) >> 8) & 0xFFu),        \
    (BYTE)(b0), (BYTE)(b1), (BYTE)(b2), (BYTE)(b3),           \
    (BYTE)(b4), (BYTE)(b5), (BYTE)(b6), (BYTE)(b7)            \
}

static const D2D1EffectRegistryEntry g_effect_registry[] = {
    { D2D1_EFFECT_GAUSSIAN_BLUR,            GUID_LE(0x1feb6d69u, 0x2fe6u, 0x4ac9u, 0x8c,0x58,0x1d,0x7f,0x93,0xe7,0xa6,0xa5), "GaussianBlur" },
    { D2D1_EFFECT_COLOR_MATRIX,             GUID_LE(0x921f03d6u, 0x641cu, 0x47dfu, 0x85,0x2d,0xb4,0xbb,0x61,0x53,0xae,0x11), "ColorMatrix" },
    { D2D1_EFFECT_BRIGHTNESS,               GUID_LE(0x8cea8d1eu, 0x77b0u, 0x4986u, 0xb3,0xb9,0x2f,0x0c,0x0e,0xae,0x78,0x87), "Brightness" },
    { D2D1_EFFECT_CONTRAST,                 GUID_LE(0xb648a78au, 0x0ed5u, 0x4f80u, 0xa9,0x4a,0x8e,0x82,0x5a,0xca,0x6b,0x77), "Contrast" },
    { D2D1_EFFECT_SATURATION,               GUID_LE(0x5cb2d9cfu, 0x327du, 0x459fu, 0xa0,0xce,0x40,0xc0,0xb2,0x08,0x6b,0xf7), "Saturation" },
    { D2D1_EFFECT_HUE_ROTATION,             GUID_LE(0x0f4458ecu, 0x4b32u, 0x491bu, 0x9e,0x85,0xbd,0x73,0xf4,0x4d,0x3e,0xb6), "HueRotation" },
    { D2D1_EFFECT_GRAYSCALE,                GUID_LE(0x36dde0ebu, 0x3725u, 0x42e0u, 0x83,0x6d,0x52,0xfb,0x20,0xae,0xe6,0x44), "Grayscale" },
    { D2D1_EFFECT_INVERT,                   GUID_LE(0xe0c3784du, 0xcb39u, 0x4e84u, 0xb6,0xfd,0x6b,0x72,0xf0,0x81,0x02,0x63), "Invert" },
    { D2D1_EFFECT_EXPOSURE,                 GUID_LE(0xb56c8c33u, 0xf246u, 0x4a0eu, 0xa6,0x31,0x42,0xb3,0x71,0xe9,0x20,0x1f), "Exposure" },
    { D2D1_EFFECT_CONVOLVE_MATRIX,          GUID_LE(0x407f8c08u, 0x5533u, 0x4331u, 0xa3,0x41,0x23,0xcc,0x38,0x77,0x84,0x3e), "ConvolveMatrix" },
    { D2D1_EFFECT_SHARPEN,                  GUID_LE(0xc9b887cbu, 0xc5ffu, 0x4dc5u, 0x97,0x79,0x27,0x3d,0xcf,0x41,0x7c,0x7d), "Sharpen" },
    { D2D1_EFFECT_EDGE_DETECT,              GUID_LE(0xeffb5805u, 0x688cu, 0x4b0eu, 0xa5,0x2f,0xf8,0x93,0x4f,0x6e,0x54,0x43), "EdgeDetection" },
    { D2D1_EFFECT_CROP,                     GUID_LE(0xe23f7110u, 0x0e9au, 0x4324u, 0xaf,0x47,0x6a,0x2c,0x0c,0x46,0xf3,0x5b), "Crop" },
    { D2D1_EFFECT_FLIP,                     GUID_LE(0xd8a8b1a1u, 0x5c27u, 0x4c10u, 0x9a,0x02,0x1e,0x41,0x3b,0x25,0x01,0x9f), "Flip" },
    { D2D1_EFFECT_PREMULTIPLY,              GUID_LE(0x06eab419u, 0xdeedu, 0x4018u, 0x80,0xd2,0x3e,0x1d,0x47,0x1a,0xde,0xb2), "Premultiply" },
    { D2D1_EFFECT_UNPREMULTIPLY,            GUID_LE(0xfb9ac489u, 0xad8du, 0x41edu, 0x99,0x99,0xbb,0x63,0x47,0xd1,0x10,0xf7), "UnPremultiply" },
    { D2D1_EFFECT_SHADOW,                   GUID_LE(0xc67ea361u, 0x1863u, 0x4e69u, 0x89,0xdb,0x69,0x5d,0x3e,0x9a,0x5b,0x6b), "Shadow" },
    { D2D1_EFFECT_BLEND,                    GUID_LE(0x81c5b77bu, 0x13f8u, 0x4cddu, 0xad,0x20,0xc8,0x90,0x54,0x7a,0xc6,0x5d), "Blend" },
    { D2D1_EFFECT_FLOOD,                    GUID_LE(0x61c23c20u, 0xae69u, 0x4d8eu, 0x94,0xcf,0x50,0x07,0x8d,0xf6,0x38,0xf2), "Flood" },
    { D2D1_EFFECT_2D_AFFINE_TRANSFORM,      GUID_LE(0x6aa97485u, 0x6354u, 0x4cfcu, 0x90,0x8c,0xe4,0xa7,0x4f,0x62,0xc9,0x6c), "2DAffineTransform" },
    { D2D1_EFFECT_3D_PERSPECTIVE_TRANSFORM, GUID_LE(0xc2844d0bu, 0x3d86u, 0x46e7u, 0x85,0xba,0x52,0x6c,0x92,0x40,0xf3,0xfb), "3DPerspectiveTransform" },
    { D2D1_EFFECT_3D_TRANSFORM,             GUID_LE(0xe8467b04u, 0xec61u, 0x4b8au, 0xb5,0xde,0xd4,0xd7,0x3d,0xeb,0xea,0x5a), "3DTransform" },
    { D2D1_EFFECT_ARITHMETIC_COMPOSITE,     GUID_LE(0xfc151437u, 0x049au, 0x4784u, 0xa2,0x4a,0xf1,0xc4,0xda,0xf2,0x09,0x87), "ArithmeticComposite" },
    { D2D1_EFFECT_ATLAS,                    GUID_LE(0x913e2be4u, 0xfdcfu, 0x4fe7u, 0xa5,0xf0,0x24,0x54,0xf1,0x4f,0xf4,0x08), "Atlas" },
    { D2D1_EFFECT_BITMAP_SOURCE,            GUID_LE(0x5fb6c24du, 0xc6ddu, 0x4231u, 0x94,0x04,0x50,0xf4,0xd5,0xc3,0x25,0x2d), "BitmapSource" },
    { D2D1_EFFECT_BORDER,                   GUID_LE(0x2a2d49c0u, 0x4acfu, 0x43c7u, 0x8c,0x6a,0x7c,0x4a,0x27,0x87,0x4d,0x27), "Border" },
    { D2D1_EFFECT_COLOR_MANAGEMENT,         GUID_LE(0x1a28524cu, 0xfdd6u, 0x4aa4u, 0xae,0x8f,0x83,0x7e,0xb8,0x26,0x7b,0x37), "ColorManagement" },
    { D2D1_EFFECT_COMPOSITE,                GUID_LE(0x48fc9f51u, 0xf6acu, 0x48f1u, 0x8b,0x58,0x3b,0x28,0xac,0x46,0xf7,0x6d), "Composite" },
    { D2D1_EFFECT_DIRECTIONAL_BLUR,         GUID_LE(0x174319a6u, 0x58e9u, 0x49b2u, 0xbb,0x63,0xca,0xf2,0xc8,0x11,0xa3,0xdb), "DirectionalBlur" },
    { D2D1_EFFECT_DISCRETE_TRANSFER,        GUID_LE(0x90866fcdu, 0x488eu, 0x454bu, 0xaf,0x06,0xe5,0x04,0x1b,0x66,0xc3,0x6c), "DiscreteTransfer" },
    { D2D1_EFFECT_DISPLACEMENT_MAP,         GUID_LE(0xedc48364u, 0x0417u, 0x4111u, 0x94,0x50,0x43,0x84,0x5f,0xa9,0xf8,0x90), "DisplacementMap" },
    { D2D1_EFFECT_DISTANT_DIFFUSE,          GUID_LE(0x3e7efd62u, 0xa32du, 0x46d4u, 0xa8,0x3c,0x52,0x78,0x88,0x9a,0xc9,0x54), "DistantDiffuse" },
    { D2D1_EFFECT_DISTANT_SPECULAR,         GUID_LE(0x428c1ee5u, 0x77b8u, 0x4450u, 0x8a,0xb5,0x72,0x21,0x9c,0x21,0xab,0xda), "DistantSpecular" },
    { D2D1_EFFECT_DPI_COMPENSATION,         GUID_LE(0x6c26c5c7u, 0x34e0u, 0x46fcu, 0x9c,0xfd,0xe5,0x82,0x37,0x06,0xe2,0x28), "DpiCompensation" },
    { D2D1_EFFECT_GAMMA_TRANSFER,           GUID_LE(0x409444c4u, 0xc419u, 0x41a0u, 0xb0,0xc1,0x8c,0xd0,0xc0,0xa1,0x8e,0x42), "GammaTransfer" },
    { D2D1_EFFECT_HISTOGRAM,                GUID_LE(0x881db7d0u, 0xf7eeu, 0x4d4du, 0xa6,0xd2,0x46,0x97,0xac,0xc6,0x6e,0xe8), "Histogram" },
    { D2D1_EFFECT_LINEAR_TRANSFER,          GUID_LE(0xad47c8fdu, 0x63efu, 0x4accu, 0x9b,0x51,0x67,0x97,0x9c,0x03,0x6c,0x06), "LinearTransfer" },
    { D2D1_EFFECT_LUMINANCE_TO_ALPHA,       GUID_LE(0x41251ab7u, 0x0bebu, 0x46f8u, 0x9d,0xa7,0x59,0xe9,0x3f,0xcc,0xd5,0x87), "LuminanceToAlpha" },
    { D2D1_EFFECT_MORPHOLOGY,               GUID_LE(0xeae6c40du, 0x626au, 0x4c2du, 0xbf,0xcb,0x39,0x10,0x01,0xab,0xe2,0x02), "Morphology" },
    { D2D1_EFFECT_OPACITY_METADATA,         GUID_LE(0x6c53006au, 0x4450u, 0x4199u, 0xaa,0x5b,0xad,0x16,0x56,0xfe,0xce,0x5e), "OpacityMetadata" },
    { D2D1_EFFECT_POINT_DIFFUSE,            GUID_LE(0xb9e303c3u, 0xc08cu, 0x4f91u, 0x8b,0xa0,0x0c,0x16,0xfb,0x3e,0x0f,0x20), "PointDiffuse" },
    { D2D1_EFFECT_POINT_SPECULAR,           GUID_LE(0x09c3ca26u, 0x3ae2u, 0x4f09u, 0x9e,0xbc,0xed,0x38,0x65,0xd5,0x3f,0x22), "PointSpecular" },
    { D2D1_EFFECT_SCALE,                    GUID_LE(0x9daf9369u, 0x3846u, 0x4d0eu, 0xa4,0x4e,0x0c,0x60,0x79,0x34,0xa5,0xd7), "Scale" },
    { D2D1_EFFECT_SPOT_DIFFUSE,             GUID_LE(0x818a1105u, 0x7932u, 0x44f4u, 0xaa,0x86,0x08,0xae,0x7b,0x2f,0x2c,0x93), "SpotDiffuse" },
    { D2D1_EFFECT_SPOT_SPECULAR,            GUID_LE(0xedae421eu, 0x7654u, 0x4a37u, 0x9d,0xb8,0x71,0xac,0xc1,0xbe,0xb3,0xc1), "SpotSpecular" },
    { D2D1_EFFECT_TABLE_TRANSFER,           GUID_LE(0x5bf818c3u, 0x5e43u, 0x48cbu, 0xb6,0x31,0x86,0x83,0x96,0xd6,0xa1,0xd4), "TableTransfer" },
    { D2D1_EFFECT_TILE,                     GUID_LE(0xb0784138u, 0x3b76u, 0x4bc5u, 0xb1,0x3b,0x0f,0xa2,0xad,0x02,0x65,0x9f), "Tile" },
    { D2D1_EFFECT_TURBULENCE,               GUID_LE(0xcf2bb6aeu, 0x889au, 0x4ad7u, 0xba,0x29,0xa2,0xfd,0x73,0x2c,0x9f,0xc9), "Turbulence" }
};

#define D2D1_REGISTRY_COUNT (sizeof(g_effect_registry) / sizeof(g_effect_registry[0]))

/* ---- Static surface pool and separable blur scratch ---- */

typedef struct {
    BYTE     in_use;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    BYTE     pixels[D2D1_MAX_SURFACE_BYTES];
} D2D1SurfaceSlot;

static D2D1SurfaceSlot g_surfaces[D2D1_MAX_SURFACES];
static float g_blur_tmp[D2D1_MAX_SURFACE_PIXELS * 4u];
static float g_blur_kernel[D2D1_MAX_KERNEL_SIZE];
static BYTE  g_scratch_bgra[D2D1_MAX_SURFACE_BYTES];
static float g_matrix_scratch[20];
static BYTE  g_clsid_scratch[16];
static char  g_name_scratch[64];

/* ---- Static effect instance pool ---- */

typedef struct {
    BYTE     in_use;
    uint32_t effect_id;
    uint32_t inputs[D2D1_MAX_EFFECT_INPUTS];
    float    fprops[D2D1_MAX_EFFECT_FPROPS];
    uint32_t uprops[D2D1_MAX_EFFECT_UPROPS];
} D2D1EffectSlot;

static D2D1EffectSlot g_effects[D2D1_MAX_EFFECTS];

/* ---- Surface pool management ---- */

WASM_EXPORT uint32_t d2d1_surface_alloc(uint32_t width, uint32_t height) {
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return 0u;
    }
    for (uint32_t i = 0; i < D2D1_MAX_SURFACES; i++) {
        if (!g_surfaces[i].in_use) {
            g_surfaces[i].in_use = 1u;
            g_surfaces[i].width = width;
            g_surfaces[i].height = height;
            g_surfaces[i].stride = width * 4u;
            d2d_memset(g_surfaces[i].pixels, 0u, width * height * 4u);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT HRESULT d2d1_surface_free(uint32_t handle) {
    if (handle == 0u || handle > D2D1_MAX_SURFACES) {
        return E_HANDLE;
    }
    uint32_t idx = handle - 1u;
    if (!g_surfaces[idx].in_use) {
        return E_HANDLE;
    }
    g_surfaces[idx].in_use = 0u;
    g_surfaces[idx].width = 0u;
    g_surfaces[idx].height = 0u;
    g_surfaces[idx].stride = 0u;
    return S_OK;
}

static D2D1SurfaceSlot *d2d_get_surface(uint32_t handle) {
    if (handle == 0u || handle > D2D1_MAX_SURFACES) return (D2D1SurfaceSlot *)0;
    D2D1SurfaceSlot *s = &g_surfaces[handle - 1u];
    return s->in_use ? s : (D2D1SurfaceSlot *)0;
}

WASM_EXPORT uint32_t d2d1_surface_get_ptr(uint32_t handle) {
    D2D1SurfaceSlot *s = d2d_get_surface(handle);
    return s ? (uint32_t)(uintptr_t)s->pixels : 0u;
}

WASM_EXPORT uint32_t d2d1_surface_get_width(uint32_t handle) {
    D2D1SurfaceSlot *s = d2d_get_surface(handle);
    return s ? s->width : 0u;
}

WASM_EXPORT uint32_t d2d1_surface_get_height(uint32_t handle) {
    D2D1SurfaceSlot *s = d2d_get_surface(handle);
    return s ? s->height : 0u;
}

WASM_EXPORT HRESULT d2d1_surface_set_pixel(uint32_t handle, uint32_t x, uint32_t y,
                                           BYTE b, BYTE g, BYTE r, BYTE a) {
    D2D1SurfaceSlot *s = d2d_get_surface(handle);
    if (!s) return E_HANDLE;
    if (x >= s->width || y >= s->height) return E_INVALIDARG;
    uint32_t off = (y * s->width + x) * 4u;
    s->pixels[off + 0u] = b;
    s->pixels[off + 1u] = g;
    s->pixels[off + 2u] = r;
    s->pixels[off + 3u] = a;
    return S_OK;
}

WASM_EXPORT uint32_t d2d1_surface_get_pixel(uint32_t handle, uint32_t x, uint32_t y) {
    D2D1SurfaceSlot *s = d2d_get_surface(handle);
    if (!s || x >= s->width || y >= s->height) return 0u;
    uint32_t off = (y * s->width + x) * 4u;
    return ((uint32_t)s->pixels[off + 0u]) |
           ((uint32_t)s->pixels[off + 1u] << 8) |
           ((uint32_t)s->pixels[off + 2u] << 16) |
           ((uint32_t)s->pixels[off + 3u] << 24);
}

/* ---- Scratch buffer accessors for JS interop ---- */

WASM_EXPORT uint32_t d2d1_get_matrix_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_matrix_scratch;
}

WASM_EXPORT uint32_t d2d1_get_clsid_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_clsid_scratch;
}

WASM_EXPORT uint32_t d2d1_get_name_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_name_scratch;
}

/* ---- Registry queries ---- */

WASM_EXPORT uint32_t d2d1_registry_count(void) {
    return (uint32_t)D2D1_REGISTRY_COUNT;
}

WASM_EXPORT uint32_t d2d1_registry_get_id(uint32_t index) {
    if (index >= D2D1_REGISTRY_COUNT) return D2D1_EFFECT_UNKNOWN;
    return g_effect_registry[index].effect_id;
}

WASM_EXPORT HRESULT d2d1_registry_get_clsid(uint32_t index, BYTE *out_guid16) {
    if (index >= D2D1_REGISTRY_COUNT) return E_INVALIDARG;
    if (!out_guid16) return E_POINTER;
    d2d_memcpy(out_guid16, g_effect_registry[index].clsid, 16u);
    return S_OK;
}

WASM_EXPORT uint32_t d2d1_registry_find_by_clsid(const BYTE *guid16) {
    if (!guid16) return D2D1_EFFECT_UNKNOWN;
    for (uint32_t i = 0; i < D2D1_REGISTRY_COUNT; i++) {
        if (d2d_memcmp(guid16, g_effect_registry[i].clsid, 16u) == 0) {
            return g_effect_registry[i].effect_id;
        }
    }
    return D2D1_EFFECT_UNKNOWN;
}

WASM_EXPORT uint32_t d2d1_registry_get_name(uint32_t effect_id, char *out_buf, uint32_t cap) {
    if (!out_buf || cap == 0u) return 0u;
    for (uint32_t i = 0; i < D2D1_REGISTRY_COUNT; i++) {
        if (g_effect_registry[i].effect_id == effect_id) {
            uint32_t len = d2d_strlen(g_effect_registry[i].name);
            uint32_t copy = len < cap - 1u ? len : cap - 1u;
            d2d_memcpy(out_buf, g_effect_registry[i].name, copy);
            out_buf[copy] = '\0';
            return copy;
        }
    }
    out_buf[0] = '\0';
    return 0u;
}

/* ---- Core pixel helpers ---- */

static inline void d2d_sample_bgra(const BYTE *src, int32_t w, int32_t h,
                                   int32_t x, int32_t y, uint32_t border_mode,
                                   float *b, float *g, float *r, float *a) {
    if (x < 0 || y < 0 || x >= w || y >= h) {
        if (border_mode == D2D1_BORDER_MODE_HARD) {
            x = d2d_clampi(x, 0, w - 1);
            y = d2d_clampi(y, 0, h - 1);
        } else {
            *b = 0.0f; *g = 0.0f; *r = 0.0f; *a = 0.0f;
            return;
        }
    }
    uint32_t off = (uint32_t)((y * w + x) * 4);
    *b = d2d_byte_to_float(src[off + 0u]);
    *g = d2d_byte_to_float(src[off + 1u]);
    *r = d2d_byte_to_float(src[off + 2u]);
    *a = d2d_byte_to_float(src[off + 3u]);
}

/* ---- 1D Gaussian kernel builder ---- */

WASM_EXPORT int32_t d2d1_gaussian_kernel_1d(float std_dev, float *out_kernel, int32_t max_len) {
    if (d2d_isnanf(std_dev) || std_dev <= 0.0f) {
        if (out_kernel && max_len >= 1) out_kernel[0] = 1.0f;
        return 0;
    }
    int32_t radius = (int32_t)d2d_ceilf(std_dev * 3.0f);
    if (radius < 1) radius = 1;
    if (radius > D2D1_MAX_BLUR_RADIUS) radius = D2D1_MAX_BLUR_RADIUS;
    int32_t klen = radius * 2 + 1;
    if (!out_kernel || max_len < klen) {
        return -1;
    }
    float inv_two_sigma2 = 1.0f / (2.0f * std_dev * std_dev);
    float sum = 0.0f;
    for (int32_t i = -radius; i <= radius; i++) {
        float w = d2d_expf(-(float)(i * i) * inv_two_sigma2);
        out_kernel[i + radius] = w;
        sum += w;
    }
    if (sum > 0.0f) {
        float inv_sum = 1.0f / sum;
        for (int32_t i = 0; i < klen; i++) {
            out_kernel[i] *= inv_sum;
        }
    }
    return radius;
}

/* ---- Separable Gaussian Blur (BGRA32) ---- */

WASM_EXPORT HRESULT d2d1_effect_gaussian_blur_bgra(const BYTE *src, BYTE *dst,
                                                   uint32_t width, uint32_t height,
                                                   float std_dev, uint32_t border_mode) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    if (d2d_isnanf(std_dev) || d2d_isinff(std_dev) || std_dev < 0.0f) {
        return D2DERR_BAD_NUMBER;
    }
    if (std_dev <= 0.0001f) {
        if (src != dst) {
            d2d_memcpy(dst, src, width * height * 4u);
        }
        return S_OK;
    }
    int32_t radius = d2d1_gaussian_kernel_1d(std_dev, g_blur_kernel, D2D1_MAX_KERNEL_SIZE);
    if (radius <= 0) {
        if (src != dst) d2d_memcpy(dst, src, width * height * 4u);
        return S_OK;
    }
    int32_t w = (int32_t)width;
    int32_t h = (int32_t)height;

    /* Horizontal pass: src (BYTE BGRA) -> g_blur_tmp (float BGRA) */
    for (int32_t y = 0; y < h; y++) {
        for (int32_t x = 0; x < w; x++) {
            float sb = 0.0f, sg = 0.0f, sr = 0.0f, sa = 0.0f;
            for (int32_t k = -radius; k <= radius; k++) {
                float wt = g_blur_kernel[k + radius];
                float pb, pg, pr, pa;
                d2d_sample_bgra(src, w, h, x + k, y, border_mode, &pb, &pg, &pr, &pa);
                sb += pb * wt;
                sg += pg * wt;
                sr += pr * wt;
                sa += pa * wt;
            }
            uint32_t idx = (uint32_t)((y * w + x) * 4);
            g_blur_tmp[idx + 0u] = sb;
            g_blur_tmp[idx + 1u] = sg;
            g_blur_tmp[idx + 2u] = sr;
            g_blur_tmp[idx + 3u] = sa;
        }
    }

    /* Vertical pass: g_blur_tmp (float BGRA) -> dst (BYTE BGRA) */
    for (int32_t y = 0; y < h; y++) {
        for (int32_t x = 0; x < w; x++) {
            float sb = 0.0f, sg = 0.0f, sr = 0.0f, sa = 0.0f;
            for (int32_t k = -radius; k <= radius; k++) {
                int32_t sy = y + k;
                if (sy < 0 || sy >= h) {
                    if (border_mode == D2D1_BORDER_MODE_HARD) {
                        sy = d2d_clampi(sy, 0, h - 1);
                    } else {
                        continue;
                    }
                }
                float wt = g_blur_kernel[k + radius];
                uint32_t sidx = (uint32_t)((sy * w + x) * 4);
                sb += g_blur_tmp[sidx + 0u] * wt;
                sg += g_blur_tmp[sidx + 1u] * wt;
                sr += g_blur_tmp[sidx + 2u] * wt;
                sa += g_blur_tmp[sidx + 3u] * wt;
            }
            uint32_t didx = (uint32_t)((y * w + x) * 4);
            dst[didx + 0u] = d2d_float_to_byte(sb);
            dst[didx + 1u] = d2d_float_to_byte(sg);
            dst[didx + 2u] = d2d_float_to_byte(sr);
            dst[didx + 3u] = d2d_float_to_byte(sa);
        }
    }
    return S_OK;
}

/* ---- Separable Box Blur (BGRA32, multi-pass) ---- */

WASM_EXPORT HRESULT d2d1_effect_box_blur_bgra(const BYTE *src, BYTE *dst,
                                              uint32_t width, uint32_t height,
                                              uint32_t radius_u, uint32_t passes,
                                              uint32_t border_mode) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    if (radius_u == 0u || passes == 0u) {
        if (src != dst) d2d_memcpy(dst, src, width * height * 4u);
        return S_OK;
    }
    int32_t radius = (int32_t)(radius_u > D2D1_MAX_BLUR_RADIUS ? D2D1_MAX_BLUR_RADIUS : radius_u);
    int32_t w = (int32_t)width;
    int32_t h = (int32_t)height;
    float inv_span = 1.0f / (float)(radius * 2 + 1);
    const BYTE *cur_src = src;

    for (uint32_t p = 0; p < passes; p++) {
        for (int32_t y = 0; y < h; y++) {
            for (int32_t x = 0; x < w; x++) {
                float sb = 0.0f, sg = 0.0f, sr = 0.0f, sa = 0.0f;
                for (int32_t k = -radius; k <= radius; k++) {
                    float pb, pg, pr, pa;
                    d2d_sample_bgra(cur_src, w, h, x + k, y, border_mode, &pb, &pg, &pr, &pa);
                    sb += pb; sg += pg; sr += pr; sa += pa;
                }
                uint32_t idx = (uint32_t)((y * w + x) * 4);
                g_blur_tmp[idx + 0u] = sb * inv_span;
                g_blur_tmp[idx + 1u] = sg * inv_span;
                g_blur_tmp[idx + 2u] = sr * inv_span;
                g_blur_tmp[idx + 3u] = sa * inv_span;
            }
        }
        for (int32_t y = 0; y < h; y++) {
            for (int32_t x = 0; x < w; x++) {
                float sb = 0.0f, sg = 0.0f, sr = 0.0f, sa = 0.0f;
                for (int32_t k = -radius; k <= radius; k++) {
                    int32_t sy = y + k;
                    if (sy < 0 || sy >= h) {
                        if (border_mode == D2D1_BORDER_MODE_HARD) {
                            sy = d2d_clampi(sy, 0, h - 1);
                        } else {
                            continue;
                        }
                    }
                    uint32_t sidx = (uint32_t)((sy * w + x) * 4);
                    sb += g_blur_tmp[sidx + 0u];
                    sg += g_blur_tmp[sidx + 1u];
                    sr += g_blur_tmp[sidx + 2u];
                    sa += g_blur_tmp[sidx + 3u];
                }
                uint32_t didx = (uint32_t)((y * w + x) * 4);
                dst[didx + 0u] = d2d_float_to_byte(sb * inv_span);
                dst[didx + 1u] = d2d_float_to_byte(sg * inv_span);
                dst[didx + 2u] = d2d_float_to_byte(sr * inv_span);
                dst[didx + 3u] = d2d_float_to_byte(sa * inv_span);
            }
        }
        cur_src = dst;
    }
    return S_OK;
}

/* ---- 5x4 ColorMatrix (D2D1_MATRIX_5X4_F, row-vector) ---- */

WASM_EXPORT HRESULT d2d1_effect_color_matrix_bgra(const BYTE *src, BYTE *dst,
                                                  uint32_t width, uint32_t height,
                                                  const float *m20,
                                                  uint32_t alpha_mode,
                                                  uint32_t clamp_output) {
    if (!src || !dst || !m20) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    uint32_t count = width * height;
    int straight = (alpha_mode == D2D1_COLORMATRIX_ALPHA_MODE_STRAIGHT);
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        float b = d2d_byte_to_float(src[off + 0u]);
        float g = d2d_byte_to_float(src[off + 1u]);
        float r = d2d_byte_to_float(src[off + 2u]);
        float a = d2d_byte_to_float(src[off + 3u]);
        if (straight && a > 0.0001f) {
            float inv_a = 1.0f / a;
            r *= inv_a; g *= inv_a; b *= inv_a;
        }
        float nr = r * m20[0] + g * m20[4] + b * m20[8]  + a * m20[12] + m20[16];
        float ng = r * m20[1] + g * m20[5] + b * m20[9]  + a * m20[13] + m20[17];
        float nb = r * m20[2] + g * m20[6] + b * m20[10] + a * m20[14] + m20[18];
        float na = r * m20[3] + g * m20[7] + b * m20[11] + a * m20[15] + m20[19];
        if (clamp_output) {
            nr = d2d_clampf(nr, 0.0f, 1.0f);
            ng = d2d_clampf(ng, 0.0f, 1.0f);
            nb = d2d_clampf(nb, 0.0f, 1.0f);
            na = d2d_clampf(na, 0.0f, 1.0f);
        }
        if (straight) {
            nr *= na; ng *= na; nb *= na;
        }
        dst[off + 0u] = d2d_float_to_byte(nb);
        dst[off + 1u] = d2d_float_to_byte(ng);
        dst[off + 2u] = d2d_float_to_byte(nr);
        dst[off + 3u] = d2d_float_to_byte(na);
    }
    return S_OK;
}

/* ---- Matrix builders for Direct2D color effects ---- */

static void d2d_build_saturation_matrix(float s, float *m20) {
    /* Rec.709 luminance weights matching Direct2D Saturation effect */
    const float lr = 0.2126f;
    const float lg = 0.7152f;
    const float lb = 0.0722f;
    float inv = 1.0f - s;
    d2d_memset(m20, 0u, 20u * sizeof(float));
    m20[0]  = lr * inv + s; m20[1]  = lr * inv;     m20[2]  = lr * inv;
    m20[4]  = lg * inv;     m20[5]  = lg * inv + s; m20[6]  = lg * inv;
    m20[8]  = lb * inv;     m20[9]  = lb * inv;     m20[10] = lb * inv + s;
    m20[15] = 1.0f;
}

static void d2d_build_hue_rotation_matrix(float angle_deg, float *m20) {
    float rad = angle_deg * (D2D1_PI / 180.0f);
    float c = d2d_cosf(rad);
    float s = d2d_sinf(rad);
    d2d_memset(m20, 0u, 20u * sizeof(float));
    /* W3C / Direct2D luminance-preserving hue rotation matrix */
    m20[0]  = 0.213f + c * 0.787f - s * 0.213f;
    m20[1]  = 0.213f - c * 0.213f + s * 0.143f;
    m20[2]  = 0.213f - c * 0.213f - s * 0.787f;
    m20[4]  = 0.715f - c * 0.715f - s * 0.715f;
    m20[5]  = 0.715f + c * 0.285f + s * 0.140f;
    m20[6]  = 0.715f - c * 0.715f + s * 0.715f;
    m20[8]  = 0.072f - c * 0.072f + s * 0.928f;
    m20[9]  = 0.072f - c * 0.072f - s * 0.283f;
    m20[10] = 0.072f + c * 0.928f + s * 0.072f;
    m20[15] = 1.0f;
}

WASM_EXPORT HRESULT d2d1_effect_saturation_bgra(const BYTE *src, BYTE *dst,
                                                uint32_t width, uint32_t height,
                                                float saturation) {
    if (d2d_isnanf(saturation) || d2d_isinff(saturation)) return D2DERR_BAD_NUMBER;
    float s = d2d_clampf(saturation, 0.0f, 10.0f);
    float m[20];
    d2d_build_saturation_matrix(s, m);
    return d2d1_effect_color_matrix_bgra(src, dst, width, height, m,
                                         D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED, 1u);
}

WASM_EXPORT HRESULT d2d1_effect_hue_rotation_bgra(const BYTE *src, BYTE *dst,
                                                  uint32_t width, uint32_t height,
                                                  float angle_deg) {
    if (d2d_isnanf(angle_deg) || d2d_isinff(angle_deg)) return D2DERR_BAD_NUMBER;
    float m[20];
    d2d_build_hue_rotation_matrix(angle_deg, m);
    return d2d1_effect_color_matrix_bgra(src, dst, width, height, m,
                                         D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED, 1u);
}

WASM_EXPORT HRESULT d2d1_effect_grayscale_bgra(const BYTE *src, BYTE *dst,
                                               uint32_t width, uint32_t height) {
    float m[20];
    d2d_build_saturation_matrix(0.0f, m);
    return d2d1_effect_color_matrix_bgra(src, dst, width, height, m,
                                         D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED, 1u);
}

WASM_EXPORT HRESULT d2d1_effect_invert_bgra(const BYTE *src, BYTE *dst,
                                            uint32_t width, uint32_t height) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        BYTE a = src[off + 3u];
        dst[off + 0u] = (BYTE)(a >= src[off + 0u] ? a - src[off + 0u] : 0u);
        dst[off + 1u] = (BYTE)(a >= src[off + 1u] ? a - src[off + 1u] : 0u);
        dst[off + 2u] = (BYTE)(a >= src[off + 2u] ? a - src[off + 2u] : 0u);
        dst[off + 3u] = a;
    }
    return S_OK;
}

static inline float d2d_brightness_transfer(float c, float bx, float by, float wx, float wy) {
    float dx = wx - bx;
    if (d2d_fabsf(dx) < 1e-5f) {
        return c >= wx ? wy : by;
    }
    float t = (c - bx) / dx;
    return d2d_clampf(by + t * (wy - by), 0.0f, 1.0f);
}

WASM_EXPORT HRESULT d2d1_effect_brightness_bgra(const BYTE *src, BYTE *dst,
                                                uint32_t width, uint32_t height,
                                                float black_x, float black_y,
                                                float white_x, float white_y) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    float bx = d2d_clampf(black_x, 0.0f, 1.0f);
    float by = d2d_clampf(black_y, 0.0f, 1.0f);
    float wx = d2d_clampf(white_x, 0.0f, 1.0f);
    float wy = d2d_clampf(white_y, 0.0f, 1.0f);
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        float b = d2d_byte_to_float(src[off + 0u]);
        float g = d2d_byte_to_float(src[off + 1u]);
        float r = d2d_byte_to_float(src[off + 2u]);
        float a = d2d_byte_to_float(src[off + 3u]);
        dst[off + 0u] = d2d_float_to_byte(d2d_brightness_transfer(b, bx, by, wx, wy));
        dst[off + 1u] = d2d_float_to_byte(d2d_brightness_transfer(g, bx, by, wx, wy));
        dst[off + 2u] = d2d_float_to_byte(d2d_brightness_transfer(r, bx, by, wx, wy));
        dst[off + 3u] = d2d_float_to_byte(a);
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_contrast_bgra(const BYTE *src, BYTE *dst,
                                              uint32_t width, uint32_t height,
                                              float contrast) {
    if (!src || !dst) return E_POINTER;
    if (d2d_isnanf(contrast) || d2d_isinff(contrast)) return D2DERR_BAD_NUMBER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    float k = d2d_clampf(contrast, -1.0f, 1.0f) + 1.0f;
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        float b = (d2d_byte_to_float(src[off + 0u]) - 0.5f) * k + 0.5f;
        float g = (d2d_byte_to_float(src[off + 1u]) - 0.5f) * k + 0.5f;
        float r = (d2d_byte_to_float(src[off + 2u]) - 0.5f) * k + 0.5f;
        dst[off + 0u] = d2d_float_to_byte(b);
        dst[off + 1u] = d2d_float_to_byte(g);
        dst[off + 2u] = d2d_float_to_byte(r);
        dst[off + 3u] = src[off + 3u];
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_exposure_bgra(const BYTE *src, BYTE *dst,
                                              uint32_t width, uint32_t height,
                                              float exposure_ev) {
    if (!src || !dst) return E_POINTER;
    if (d2d_isnanf(exposure_ev) || d2d_isinff(exposure_ev)) return D2DERR_BAD_NUMBER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    float gain = d2d_pow2f(d2d_clampf(exposure_ev, -2.0f, 2.0f));
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        dst[off + 0u] = d2d_float_to_byte(d2d_byte_to_float(src[off + 0u]) * gain);
        dst[off + 1u] = d2d_float_to_byte(d2d_byte_to_float(src[off + 1u]) * gain);
        dst[off + 2u] = d2d_float_to_byte(d2d_byte_to_float(src[off + 2u]) * gain);
        dst[off + 3u] = src[off + 3u];
    }
    return S_OK;
}

/* ---- 3x3 Convolution / Sharpen / EdgeDetect ---- */

WASM_EXPORT HRESULT d2d1_effect_convolve3x3_bgra(const BYTE *src, BYTE *dst,
                                                uint32_t width, uint32_t height,
                                                const float *k9,
                                                float divisor, float bias,
                                                uint32_t preserve_alpha,
                                                uint32_t border_mode) {
    if (!src || !dst || !k9) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    float inv_div = d2d_fabsf(divisor) > 1e-6f ? (1.0f / divisor) : 1.0f;
    const BYTE *read_buf = src;
    if (src == dst) {
        d2d_memcpy(g_scratch_bgra, src, width * height * 4u);
        read_buf = g_scratch_bgra;
    }
    int32_t w = (int32_t)width;
    int32_t h = (int32_t)height;
    for (int32_t y = 0; y < h; y++) {
        for (int32_t x = 0; x < w; x++) {
            float sb = 0.0f, sg = 0.0f, sr = 0.0f, sa = 0.0f;
            for (int32_t ky = -1; ky <= 1; ky++) {
                for (int32_t kx = -1; kx <= 1; kx++) {
                    float wt = k9[(ky + 1) * 3 + (kx + 1)];
                    float pb, pg, pr, pa;
                    d2d_sample_bgra(read_buf, w, h, x + kx, y + ky, border_mode, &pb, &pg, &pr, &pa);
                    sb += pb * wt;
                    sg += pg * wt;
                    sr += pr * wt;
                    sa += pa * wt;
                }
            }
            uint32_t off = (uint32_t)((y * w + x) * 4);
            dst[off + 0u] = d2d_float_to_byte(sb * inv_div + bias);
            dst[off + 1u] = d2d_float_to_byte(sg * inv_div + bias);
            dst[off + 2u] = d2d_float_to_byte(sr * inv_div + bias);
            dst[off + 3u] = preserve_alpha ? read_buf[off + 3u]
                                           : d2d_float_to_byte(sa * inv_div + bias);
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_sharpen_bgra(const BYTE *src, BYTE *dst,
                                             uint32_t width, uint32_t height,
                                             float amount, uint32_t border_mode) {
    if (d2d_isnanf(amount) || d2d_isinff(amount)) return D2DERR_BAD_NUMBER;
    float a = d2d_clampf(amount, 0.0f, 10.0f);
    float k9[9] = {
         0.0f, -a,          0.0f,
        -a,     1.0f + 4.0f * a, -a,
         0.0f, -a,          0.0f
    };
    return d2d1_effect_convolve3x3_bgra(src, dst, width, height, k9, 1.0f, 0.0f, 1u, border_mode);
}

WASM_EXPORT HRESULT d2d1_effect_edge_detect_bgra(const BYTE *src, BYTE *dst,
                                                 uint32_t width, uint32_t height,
                                                 uint32_t mode, float strength,
                                                 uint32_t border_mode) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    float st = d2d_clampf(strength, 0.0f, 10.0f);
    if (mode == D2D1_EDGE_DETECT_LAPLACIAN) {
        float k9[9] = {
             0.0f, -st,       0.0f,
            -st,    4.0f * st, -st,
             0.0f, -st,       0.0f
        };
        return d2d1_effect_convolve3x3_bgra(src, dst, width, height, k9, 1.0f, 0.0f, 1u, border_mode);
    }
    const BYTE *read_buf = src;
    if (src == dst) {
        d2d_memcpy(g_scratch_bgra, src, width * height * 4u);
        read_buf = g_scratch_bgra;
    }
    static const float gx_k[9] = { -1.0f, 0.0f, 1.0f, -2.0f, 0.0f, 2.0f, -1.0f, 0.0f, 1.0f };
    static const float gy_k[9] = { -1.0f,-2.0f,-1.0f,  0.0f, 0.0f, 0.0f,  1.0f, 2.0f, 1.0f };
    int32_t w = (int32_t)width;
    int32_t h = (int32_t)height;
    for (int32_t y = 0; y < h; y++) {
        for (int32_t x = 0; x < w; x++) {
            float gxb = 0.0f, gxg = 0.0f, gxr = 0.0f;
            float gyb = 0.0f, gyg = 0.0f, gyr = 0.0f;
            for (int32_t ky = -1; ky <= 1; ky++) {
                for (int32_t kx = -1; kx <= 1; kx++) {
                    int32_t ki = (ky + 1) * 3 + (kx + 1);
                    float pb, pg, pr, pa;
                    d2d_sample_bgra(read_buf, w, h, x + kx, y + ky, border_mode, &pb, &pg, &pr, &pa);
                    gxb += pb * gx_k[ki]; gxg += pg * gx_k[ki]; gxr += pr * gx_k[ki];
                    gyb += pb * gy_k[ki]; gyg += pg * gy_k[ki]; gyr += pr * gy_k[ki];
                }
            }
            uint32_t off = (uint32_t)((y * w + x) * 4);
            dst[off + 0u] = d2d_float_to_byte(d2d_sqrtf(gxb * gxb + gyb * gyb) * st);
            dst[off + 1u] = d2d_float_to_byte(d2d_sqrtf(gxg * gxg + gyg * gyg) * st);
            dst[off + 2u] = d2d_float_to_byte(d2d_sqrtf(gxr * gxr + gyr * gyr) * st);
            dst[off + 3u] = read_buf[off + 3u];
        }
    }
    return S_OK;
}

/* ---- Crop / Flip / Premultiply / Unpremultiply / Flood ---- */

WASM_EXPORT HRESULT d2d1_effect_crop_bgra(const BYTE *src, uint32_t src_w, uint32_t src_h,
                                          int32_t crop_x, int32_t crop_y,
                                          uint32_t crop_w, uint32_t crop_h,
                                          BYTE *dst) {
    if (!src || !dst) return E_POINTER;
    if (src_w == 0u || src_h == 0u || crop_w == 0u || crop_h == 0u ||
        src_w > D2D1_MAX_SURFACE_DIM || src_h > D2D1_MAX_SURFACE_DIM ||
        crop_w > D2D1_MAX_SURFACE_DIM || crop_h > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    const BYTE *read_buf = src;
    if (src == dst) {
        d2d_memcpy(g_scratch_bgra, src, src_w * src_h * 4u);
        read_buf = g_scratch_bgra;
    }
    for (uint32_t dy = 0; dy < crop_h; dy++) {
        int32_t sy = crop_y + (int32_t)dy;
        for (uint32_t dx = 0; dx < crop_w; dx++) {
            int32_t sx = crop_x + (int32_t)dx;
            uint32_t doff = (dy * crop_w + dx) * 4u;
            if (sx < 0 || sy < 0 || sx >= (int32_t)src_w || sy >= (int32_t)src_h) {
                dst[doff + 0u] = 0u;
                dst[doff + 1u] = 0u;
                dst[doff + 2u] = 0u;
                dst[doff + 3u] = 0u;
            } else {
                uint32_t soff = ((uint32_t)sy * src_w + (uint32_t)sx) * 4u;
                dst[doff + 0u] = read_buf[soff + 0u];
                dst[doff + 1u] = read_buf[soff + 1u];
                dst[doff + 2u] = read_buf[soff + 2u];
                dst[doff + 3u] = read_buf[soff + 3u];
            }
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_flip_bgra(const BYTE *src, BYTE *dst,
                                          uint32_t width, uint32_t height,
                                          uint32_t flip_x, uint32_t flip_y) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    const BYTE *read_buf = src;
    if (src == dst) {
        d2d_memcpy(g_scratch_bgra, src, width * height * 4u);
        read_buf = g_scratch_bgra;
    }
    for (uint32_t y = 0; y < height; y++) {
        uint32_t sy = flip_y ? (height - 1u - y) : y;
        for (uint32_t x = 0; x < width; x++) {
            uint32_t sx = flip_x ? (width - 1u - x) : x;
            uint32_t soff = (sy * width + sx) * 4u;
            uint32_t doff = (y * width + x) * 4u;
            dst[doff + 0u] = read_buf[soff + 0u];
            dst[doff + 1u] = read_buf[soff + 1u];
            dst[doff + 2u] = read_buf[soff + 2u];
            dst[doff + 3u] = read_buf[soff + 3u];
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_premultiply_bgra(const BYTE *src, BYTE *dst,
                                                 uint32_t width, uint32_t height) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        uint32_t a = src[off + 3u];
        dst[off + 0u] = (BYTE)((src[off + 0u] * a + 127u) / 255u);
        dst[off + 1u] = (BYTE)((src[off + 1u] * a + 127u) / 255u);
        dst[off + 2u] = (BYTE)((src[off + 2u] * a + 127u) / 255u);
        dst[off + 3u] = (BYTE)a;
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_unpremultiply_bgra(const BYTE *src, BYTE *dst,
                                                   uint32_t width, uint32_t height) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        uint32_t a = src[off + 3u];
        if (a == 0u) {
            dst[off + 0u] = 0u;
            dst[off + 1u] = 0u;
            dst[off + 2u] = 0u;
            dst[off + 3u] = 0u;
        } else {
            uint32_t b = (src[off + 0u] * 255u + (a >> 1)) / a;
            uint32_t g = (src[off + 1u] * 255u + (a >> 1)) / a;
            uint32_t r = (src[off + 2u] * 255u + (a >> 1)) / a;
            dst[off + 0u] = (BYTE)(b > 255u ? 255u : b);
            dst[off + 1u] = (BYTE)(g > 255u ? 255u : g);
            dst[off + 2u] = (BYTE)(r > 255u ? 255u : r);
            dst[off + 3u] = (BYTE)a;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT d2d1_effect_flood_bgra(BYTE *dst, uint32_t width, uint32_t height,
                                           BYTE b, BYTE g, BYTE r, BYTE a) {
    if (!dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        dst[off + 0u] = b;
        dst[off + 1u] = g;
        dst[off + 2u] = r;
        dst[off + 3u] = a;
    }
    return S_OK;
}

/* ---- Shadow (alpha blur tinted by shadow color with offset) ---- */

WASM_EXPORT HRESULT d2d1_effect_shadow_bgra(const BYTE *src, BYTE *dst,
                                            uint32_t width, uint32_t height,
                                            float blur_std_dev,
                                            BYTE shadow_b, BYTE shadow_g,
                                            BYTE shadow_r, BYTE shadow_a,
                                            int32_t offset_x, int32_t offset_y) {
    if (!src || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    /* Copy alpha mask shifted by offset into g_scratch_bgra */
    d2d_memset(g_scratch_bgra, 0u, width * height * 4u);
    int32_t w = (int32_t)width;
    int32_t h = (int32_t)height;
    for (int32_t y = 0; y < h; y++) {
        int32_t sy = y - offset_y;
        if (sy < 0 || sy >= h) continue;
        for (int32_t x = 0; x < w; x++) {
            int32_t sx = x - offset_x;
            if (sx < 0 || sx >= w) continue;
            uint32_t soff = (uint32_t)((sy * w + sx) * 4);
            uint32_t doff = (uint32_t)((y * w + x) * 4);
            g_scratch_bgra[doff + 3u] = src[soff + 3u];
        }
    }
    HRESULT hr = d2d1_effect_gaussian_blur_bgra(g_scratch_bgra, dst, width, height,
                                                blur_std_dev, D2D1_BORDER_MODE_SOFT);
    if (hr != S_OK) return hr;
    float sf_b = d2d_byte_to_float(shadow_b);
    float sf_g = d2d_byte_to_float(shadow_g);
    float sf_r = d2d_byte_to_float(shadow_r);
    float sf_a = d2d_byte_to_float(shadow_a);
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        float alpha = d2d_byte_to_float(dst[off + 3u]) * sf_a;
        dst[off + 0u] = d2d_float_to_byte(sf_b * alpha);
        dst[off + 1u] = d2d_float_to_byte(sf_g * alpha);
        dst[off + 2u] = d2d_float_to_byte(sf_r * alpha);
        dst[off + 3u] = d2d_float_to_byte(alpha);
    }
    return S_OK;
}

/* ---- D2D1_BLEND_MODE (d2d1effects.h) ---- */

WASM_EXPORT float d2d1_blend_channel(float s, float d, uint32_t mode) {
    switch (mode) {
    case D2D1_BLEND_MODE_MULTIPLY:
        return s * d;
    case D2D1_BLEND_MODE_SCREEN:
        return s + d - s * d;
    case D2D1_BLEND_MODE_DARKEN:
        return d2d_minf(s, d);
    case D2D1_BLEND_MODE_LIGHTEN:
        return d2d_maxf(s, d);
    case D2D1_BLEND_MODE_COLOR_BURN:
        if (s <= 0.0f) return 0.0f;
        return 1.0f - d2d_minf(1.0f, (1.0f - d) / s);
    case D2D1_BLEND_MODE_LINEAR_BURN:
        return d2d_maxf(0.0f, s + d - 1.0f);
    case D2D1_BLEND_MODE_COLOR_DODGE:
        if (s >= 1.0f) return 1.0f;
        return d2d_minf(1.0f, d / (1.0f - s));
    case D2D1_BLEND_MODE_LINEAR_DODGE:
        return d2d_minf(1.0f, s + d);
    case D2D1_BLEND_MODE_OVERLAY:
        return d <= 0.5f ? (2.0f * s * d) : (1.0f - 2.0f * (1.0f - s) * (1.0f - d));
    case D2D1_BLEND_MODE_SOFT_LIGHT: {
        if (s <= 0.5f) {
            return d - (1.0f - 2.0f * s) * d * (1.0f - d);
        }
        float w = d <= 0.25f ? (((16.0f * d - 12.0f) * d + 4.0f) * d) : d2d_sqrtf(d);
        return d + (2.0f * s - 1.0f) * (w - d);
    }
    case D2D1_BLEND_MODE_HARD_LIGHT:
        return s <= 0.5f ? (2.0f * s * d) : (1.0f - 2.0f * (1.0f - s) * (1.0f - d));
    case D2D1_BLEND_MODE_VIVID_LIGHT:
        if (s <= 0.5f) {
            float s2 = 2.0f * s;
            return s2 <= 0.0f ? 0.0f : (1.0f - d2d_minf(1.0f, (1.0f - d) / s2));
        } else {
            float s2 = 2.0f * (s - 0.5f);
            return s2 >= 1.0f ? 1.0f : d2d_minf(1.0f, d / (1.0f - s2));
        }
    case D2D1_BLEND_MODE_LINEAR_LIGHT:
        return d2d_clampf(d + 2.0f * s - 1.0f, 0.0f, 1.0f);
    case D2D1_BLEND_MODE_PIN_LIGHT:
        if (s <= 0.5f) return d2d_minf(d, 2.0f * s);
        return d2d_maxf(d, 2.0f * (s - 0.5f));
    case D2D1_BLEND_MODE_HARD_MIX:
        return (s + d) >= 1.0f ? 1.0f : 0.0f;
    case D2D1_BLEND_MODE_DIFFERENCE:
        return d2d_fabsf(d - s);
    case D2D1_BLEND_MODE_EXCLUSION:
        return s + d - 2.0f * s * d;
    default:
        return s;
    }
}

WASM_EXPORT HRESULT d2d1_effect_blend_bgra(const BYTE *src_fg, const BYTE *src_bg,
                                           BYTE *dst, uint32_t width, uint32_t height,
                                           uint32_t blend_mode) {
    if (!src_fg || !src_bg || !dst) return E_POINTER;
    if (width == 0u || height == 0u ||
        width > D2D1_MAX_SURFACE_DIM || height > D2D1_MAX_SURFACE_DIM) {
        return D2DERR_EXCEEDS_MAX_BITMAP_SIZE;
    }
    if (blend_mode >= D2D1_BLEND_MODE_COUNT) return E_INVALIDARG;
    uint32_t count = width * height;
    for (uint32_t i = 0; i < count; i++) {
        uint32_t off = i * 4u;
        float sb = d2d_byte_to_float(src_fg[off + 0u]);
        float sg = d2d_byte_to_float(src_fg[off + 1u]);
        float sr = d2d_byte_to_float(src_fg[off + 2u]);
        float sa = d2d_byte_to_float(src_fg[off + 3u]);
        float db = d2d_byte_to_float(src_bg[off + 0u]);
        float dg = d2d_byte_to_float(src_bg[off + 1u]);
        float dr = d2d_byte_to_float(src_bg[off + 2u]);
        float da = d2d_byte_to_float(src_bg[off + 3u]);

        float oa = sa + da * (1.0f - sa);
        float fb, fg, fr;
        if (blend_mode == D2D1_BLEND_MODE_DARKER_COLOR) {
            float ls = 0.2126f * sr + 0.7152f * sg + 0.0722f * sb;
            float ld = 0.2126f * dr + 0.7152f * dg + 0.0722f * db;
            if (ls < ld) { fb = sb; fg = sg; fr = sr; }
            else { fb = db; fg = dg; fr = dr; }
        } else if (blend_mode == D2D1_BLEND_MODE_LIGHTER_COLOR) {
            float ls = 0.2126f * sr + 0.7152f * sg + 0.0722f * sb;
            float ld = 0.2126f * dr + 0.7152f * dg + 0.0722f * db;
            if (ls > ld) { fb = sb; fg = sg; fr = sr; }
            else { fb = db; fg = dg; fr = dr; }
        } else if (blend_mode == D2D1_BLEND_MODE_DISSOLVE) {
            uint32_t hash = (i * 2654435761u) ^ (i >> 7);
            float t = (float)(hash & 0xFFu) * (1.0f / 255.0f);
            if (t < sa) { fb = sb; fg = sg; fr = sr; }
            else { fb = db; fg = dg; fr = dr; }
        } else {
            fb = d2d1_blend_channel(sb, db, blend_mode);
            fg = d2d1_blend_channel(sg, dg, blend_mode);
            fr = d2d1_blend_channel(sr, dr, blend_mode);
        }

        /* Porter-Duff blend compositing */
        float ob = sb * (1.0f - da) + db * (1.0f - sa) + sa * da * fb;
        float og = sg * (1.0f - da) + dg * (1.0f - sa) + sa * da * fg;
        float or_ = sr * (1.0f - da) + dr * (1.0f - sa) + sa * da * fr;

        dst[off + 0u] = d2d_float_to_byte(ob);
        dst[off + 1u] = d2d_float_to_byte(og);
        dst[off + 2u] = d2d_float_to_byte(or_);
        dst[off + 3u] = d2d_float_to_byte(oa);
    }
    return S_OK;
}

/* ---- Effect instance handle API ---- */

WASM_EXPORT uint32_t d2d1_effect_create(uint32_t effect_id) {
    if (effect_id == D2D1_EFFECT_UNKNOWN) return 0u;
    for (uint32_t i = 0; i < D2D1_MAX_EFFECTS; i++) {
        if (!g_effects[i].in_use) {
            d2d_memset(&g_effects[i], 0u, sizeof(D2D1EffectSlot));
            g_effects[i].in_use = 1u;
            g_effects[i].effect_id = effect_id;
            /* Sensible defaults per Direct2D SDK */
            if (effect_id == D2D1_EFFECT_GAUSSIAN_BLUR) {
                g_effects[i].fprops[0] = 3.0f;
            } else if (effect_id == D2D1_EFFECT_COLOR_MATRIX) {
                g_effects[i].fprops[0] = 1.0f;
                g_effects[i].fprops[5] = 1.0f;
                g_effects[i].fprops[10] = 1.0f;
                g_effects[i].fprops[15] = 1.0f;
                g_effects[i].uprops[0] = D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED;
                g_effects[i].uprops[1] = 1u;
            } else if (effect_id == D2D1_EFFECT_SATURATION) {
                g_effects[i].fprops[0] = 0.5f;
            } else if (effect_id == D2D1_EFFECT_BRIGHTNESS) {
                g_effects[i].fprops[0] = 0.0f;
                g_effects[i].fprops[1] = 0.0f;
                g_effects[i].fprops[2] = 1.0f;
                g_effects[i].fprops[3] = 1.0f;
            } else if (effect_id == D2D1_EFFECT_SHARPEN) {
                g_effects[i].fprops[0] = 1.0f;
            } else if (effect_id == D2D1_EFFECT_EDGE_DETECT) {
                g_effects[i].fprops[0] = 1.0f;
            } else if (effect_id == D2D1_EFFECT_SHADOW) {
                g_effects[i].fprops[0] = 3.0f;
                g_effects[i].fprops[4] = 1.0f;
            }
            return i + 1u;
        }
    }
    return 0u;
}

static D2D1EffectSlot *d2d_get_effect(uint32_t handle) {
    if (handle == 0u || handle > D2D1_MAX_EFFECTS) return (D2D1EffectSlot *)0;
    D2D1EffectSlot *e = &g_effects[handle - 1u];
    return e->in_use ? e : (D2D1EffectSlot *)0;
}

WASM_EXPORT HRESULT d2d1_effect_release(uint32_t handle) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e) return E_HANDLE;
    e->in_use = 0u;
    return S_OK;
}

WASM_EXPORT uint32_t d2d1_effect_get_type(uint32_t handle) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    return e ? e->effect_id : D2D1_EFFECT_UNKNOWN;
}

WASM_EXPORT HRESULT d2d1_effect_set_input(uint32_t handle, uint32_t index, uint32_t surface_handle) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e) return E_HANDLE;
    if (index >= D2D1_MAX_EFFECT_INPUTS) return E_INVALIDARG;
    e->inputs[index] = surface_handle;
    return S_OK;
}

WASM_EXPORT uint32_t d2d1_effect_get_input(uint32_t handle, uint32_t index) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e || index >= D2D1_MAX_EFFECT_INPUTS) return 0u;
    return e->inputs[index];
}

WASM_EXPORT HRESULT d2d1_effect_set_float(uint32_t handle, uint32_t prop_index, float value) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e) return E_HANDLE;
    if (prop_index >= D2D1_MAX_EFFECT_FPROPS) return E_INVALIDARG;
    e->fprops[prop_index] = value;
    return S_OK;
}

WASM_EXPORT float d2d1_effect_get_float(uint32_t handle, uint32_t prop_index) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e || prop_index >= D2D1_MAX_EFFECT_FPROPS) return 0.0f;
    return e->fprops[prop_index];
}

WASM_EXPORT HRESULT d2d1_effect_set_u32(uint32_t handle, uint32_t prop_index, uint32_t value) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e) return E_HANDLE;
    if (prop_index >= D2D1_MAX_EFFECT_UPROPS) return E_INVALIDARG;
    e->uprops[prop_index] = value;
    return S_OK;
}

WASM_EXPORT uint32_t d2d1_effect_get_u32(uint32_t handle, uint32_t prop_index) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e || prop_index >= D2D1_MAX_EFFECT_UPROPS) return 0u;
    return e->uprops[prop_index];
}

WASM_EXPORT HRESULT d2d1_effect_render(uint32_t handle, uint32_t dst_handle) {
    D2D1EffectSlot *e = d2d_get_effect(handle);
    if (!e) return E_HANDLE;
    D2D1SurfaceSlot *dst = d2d_get_surface(dst_handle);
    if (!dst) return E_HANDLE;

    if (e->effect_id == D2D1_EFFECT_FLOOD) {
        return d2d1_effect_flood_bgra(
            dst->pixels, dst->width, dst->height,
            d2d_float_to_byte(e->fprops[0]),
            d2d_float_to_byte(e->fprops[1]),
            d2d_float_to_byte(e->fprops[2]),
            d2d_float_to_byte(e->fprops[3]));
    }

    D2D1SurfaceSlot *src0 = d2d_get_surface(e->inputs[0]);
    if (!src0) return D2DERR_INVALID_CALL;

    switch (e->effect_id) {
    case D2D1_EFFECT_GAUSSIAN_BLUR:
        return d2d1_effect_gaussian_blur_bgra(src0->pixels, dst->pixels,
                                              src0->width, src0->height,
                                              e->fprops[0], e->uprops[0]);
    case D2D1_EFFECT_BOX_BLUR:
        return d2d1_effect_box_blur_bgra(src0->pixels, dst->pixels,
                                         src0->width, src0->height,
                                         e->uprops[0] ? e->uprops[0] : 1u,
                                         e->uprops[1] ? e->uprops[1] : 3u,
                                         e->uprops[2]);
    case D2D1_EFFECT_COLOR_MATRIX:
        return d2d1_effect_color_matrix_bgra(src0->pixels, dst->pixels,
                                             src0->width, src0->height,
                                             e->fprops, e->uprops[0], e->uprops[1]);
    case D2D1_EFFECT_BRIGHTNESS:
        return d2d1_effect_brightness_bgra(src0->pixels, dst->pixels,
                                           src0->width, src0->height,
                                           e->fprops[0], e->fprops[1],
                                           e->fprops[2], e->fprops[3]);
    case D2D1_EFFECT_CONTRAST:
        return d2d1_effect_contrast_bgra(src0->pixels, dst->pixels,
                                         src0->width, src0->height,
                                         e->fprops[0]);
    case D2D1_EFFECT_SATURATION:
        return d2d1_effect_saturation_bgra(src0->pixels, dst->pixels,
                                           src0->width, src0->height,
                                           e->fprops[0]);
    case D2D1_EFFECT_HUE_ROTATION:
        return d2d1_effect_hue_rotation_bgra(src0->pixels, dst->pixels,
                                             src0->width, src0->height,
                                             e->fprops[0]);
    case D2D1_EFFECT_GRAYSCALE:
        return d2d1_effect_grayscale_bgra(src0->pixels, dst->pixels,
                                          src0->width, src0->height);
    case D2D1_EFFECT_INVERT:
        return d2d1_effect_invert_bgra(src0->pixels, dst->pixels,
                                       src0->width, src0->height);
    case D2D1_EFFECT_EXPOSURE:
        return d2d1_effect_exposure_bgra(src0->pixels, dst->pixels,
                                         src0->width, src0->height,
                                         e->fprops[0]);
    case D2D1_EFFECT_CONVOLVE_MATRIX:
        return d2d1_effect_convolve3x3_bgra(src0->pixels, dst->pixels,
                                            src0->width, src0->height,
                                            e->fprops,
                                            e->fprops[9] != 0.0f ? e->fprops[9] : 1.0f,
                                            e->fprops[10], e->uprops[0], e->uprops[1]);
    case D2D1_EFFECT_SHARPEN:
        return d2d1_effect_sharpen_bgra(src0->pixels, dst->pixels,
                                        src0->width, src0->height,
                                        e->fprops[0], e->uprops[0]);
    case D2D1_EFFECT_EDGE_DETECT:
        return d2d1_effect_edge_detect_bgra(src0->pixels, dst->pixels,
                                            src0->width, src0->height,
                                            e->uprops[0], e->fprops[0], e->uprops[1]);
    case D2D1_EFFECT_CROP:
        return d2d1_effect_crop_bgra(src0->pixels, src0->width, src0->height,
                                     (int32_t)e->fprops[0], (int32_t)e->fprops[1],
                                     dst->width, dst->height, dst->pixels);
    case D2D1_EFFECT_FLIP:
        return d2d1_effect_flip_bgra(src0->pixels, dst->pixels,
                                     src0->width, src0->height,
                                     e->uprops[0], e->uprops[1]);
    case D2D1_EFFECT_PREMULTIPLY:
        return d2d1_effect_premultiply_bgra(src0->pixels, dst->pixels,
                                            src0->width, src0->height);
    case D2D1_EFFECT_UNPREMULTIPLY:
        return d2d1_effect_unpremultiply_bgra(src0->pixels, dst->pixels,
                                              src0->width, src0->height);
    case D2D1_EFFECT_SHADOW:
        return d2d1_effect_shadow_bgra(src0->pixels, dst->pixels,
                                       src0->width, src0->height,
                                       e->fprops[0],
                                       d2d_float_to_byte(e->fprops[1]),
                                       d2d_float_to_byte(e->fprops[2]),
                                       d2d_float_to_byte(e->fprops[3]),
                                       d2d_float_to_byte(e->fprops[4]),
                                       (int32_t)e->uprops[0], (int32_t)e->uprops[1]);
    case D2D1_EFFECT_BLEND: {
        D2D1SurfaceSlot *src1 = d2d_get_surface(e->inputs[1]);
        if (!src1) return D2DERR_INVALID_CALL;
        return d2d1_effect_blend_bgra(src0->pixels, src1->pixels, dst->pixels,
                                      src0->width, src0->height, e->uprops[0]);
    }
    default:
        return D2DERR_UNSUPPORTED_OPERATION;
    }
}

/* ---- Built-in self-test ---- */

WASM_EXPORT uint32_t d2d1_self_test(void) {
    uint32_t s1 = d2d1_surface_alloc(8u, 8u);
    uint32_t s2 = d2d1_surface_alloc(8u, 8u);
    if (!s1 || !s2) return 1u;

    /* Fill s1 with pure red (BGRA: 0, 0, 255, 255) */
    if (d2d1_effect_flood_bgra(g_surfaces[s1 - 1u].pixels, 8u, 8u, 0u, 0u, 255u, 255u) != S_OK) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 2u;
    }
    /* Grayscale red -> ~54 (0.2126 * 255) across RGB */
    if (d2d1_effect_grayscale_bgra(g_surfaces[s1 - 1u].pixels, g_surfaces[s2 - 1u].pixels, 8u, 8u) != S_OK) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 3u;
    }
    BYTE gr = g_surfaces[s2 - 1u].pixels[2];
    if (gr < 50u || gr > 58u) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 4u;
    }
    /* Invert red -> cyan (B=255, G=255, R=0, A=255) */
    if (d2d1_effect_invert_bgra(g_surfaces[s1 - 1u].pixels, g_surfaces[s2 - 1u].pixels, 8u, 8u) != S_OK) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 5u;
    }
    if (g_surfaces[s2 - 1u].pixels[0] != 255u || g_surfaces[s2 - 1u].pixels[2] != 0u) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 6u;
    }
    /* Gaussian blur center impulse */
    d2d1_effect_flood_bgra(g_surfaces[s1 - 1u].pixels, 8u, 8u, 0u, 0u, 0u, 255u);
    d2d1_surface_set_pixel(s1, 4u, 4u, 255u, 255u, 255u, 255u);
    if (d2d1_effect_gaussian_blur_bgra(g_surfaces[s1 - 1u].pixels, g_surfaces[s2 - 1u].pixels,
                                       8u, 8u, 1.0f, D2D1_BORDER_MODE_HARD) != S_OK) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 7u;
    }
    uint32_t center_b = g_surfaces[s2 - 1u].pixels[(4u * 8u + 4u) * 4u];
    uint32_t nbr_b = g_surfaces[s2 - 1u].pixels[(4u * 8u + 5u) * 4u];
    if (center_b == 0u || nbr_b == 0u || center_b <= nbr_b) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 8u;
    }
    /* Blend mode sanity: multiply(0.5, 0.5) == 0.25 */
    float mul = d2d1_blend_channel(0.5f, 0.5f, D2D1_BLEND_MODE_MULTIPLY);
    if (d2d_fabsf(mul - 0.25f) > 1e-5f) {
        d2d1_surface_free(s1); d2d1_surface_free(s2);
        return 9u;
    }
    d2d1_surface_free(s1);
    d2d1_surface_free(s2);
    return 0u;
}
