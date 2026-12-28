/*
 * Modern Windows d3dx9_43.dll math core ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows DirectX 9 SDK D3DX9 Math contract (d3dx9math.h, d3dx9math.inl):
 *       D3DXVECTOR2, D3DXVECTOR3, D3DXVECTOR4, D3DXMATRIX, D3DXQUATERNION,
 *       D3DXPLANE, D3DXCOLOR, D3DVIEWPORT9;
 *       row-vector / row-major 4x4 matrix convention with [0, 1] clip depth;
 *       D3DXVec2* (Length, LengthSq, Dot, CCW, Add, Subtract, Minimize,
 *         Maximize, Scale, Lerp, Normalize, Hermite, CatmullRom, BaryCentric,
 *         Transform, TransformCoord, TransformNormal);
 *       D3DXVec3* (Length, LengthSq, Dot, Cross, Add, Subtract, Minimize,
 *         Maximize, Scale, Lerp, Normalize, Hermite, CatmullRom, BaryCentric,
 *         Transform, TransformCoord, TransformNormal, Project, Unproject);
 *       D3DXVec4* (Length, LengthSq, Dot, Cross, Add, Subtract, Minimize,
 *         Maximize, Scale, Lerp, Normalize, Hermite, CatmullRom, BaryCentric,
 *         Transform);
 *       D3DXMatrix* (Identity, IsIdentity, Determinant, Transpose, Multiply,
 *         MultiplyTranspose, Inverse, Scaling, Translation, RotationX/Y/Z,
 *         RotationYawPitchRoll, RotationQuaternion, RotationAxis,
 *         LookAtLH/RH, PerspectiveLH/RH, PerspectiveFovLH/RH,
 *         PerspectiveOffCenterLH/RH, OrthoLH/RH, OrthoOffCenterLH/RH,
 *         Shadow, Reflect, Transformation, AffineTransformation, Decompose);
 *       D3DXQuaternion* (Identity, IsIdentity, Length, LengthSq, Dot,
 *         Conjugate, Inverse, Normalize, Multiply, RotationAxis,
 *         RotationYawPitchRoll, RotationMatrix, ToAxisAngle, Slerp,
 *         Ln, Exp, BaryCentric, Squad);
 *       D3DXPlane* (Dot, DotCoord, DotNormal, Scale, Normalize,
 *         FromPointNormal, FromPoints, IntersectLine, Transform);
 *       D3DXColor* (Negative, Add, Subtract, Scale, Modulate, Lerp,
 *         AdjustSaturation, AdjustContrast).
 *   - Freestanding IEEE-754 float math (zero libm imports):
 *       Cody-Waite range reduction for sin/cos/tan; minimax/Taylor
 *       polynomials in IEEE-754 double cast to float; native wasm f32.sqrt
 *       and f32.abs intrinsics.
 *
 * Zero imports, static scratch buffer arena, no stubs/mocks/placeholders,
 * plain ASCII only. All 8-bit parameters callable from JS wasm use BYTE.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef float    FLOAT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- D3DX9 Math structures (d3dx9math.h) ---- */

typedef struct D3DXVECTOR2 {
    FLOAT x;
    FLOAT y;
} D3DXVECTOR2;

typedef struct D3DXVECTOR3 {
    FLOAT x;
    FLOAT y;
    FLOAT z;
} D3DXVECTOR3;

typedef struct D3DXVECTOR4 {
    FLOAT x;
    FLOAT y;
    FLOAT z;
    FLOAT w;
} D3DXVECTOR4;

typedef struct D3DXMATRIX {
    FLOAT m[4][4];
} D3DXMATRIX;

typedef struct D3DXQUATERNION {
    FLOAT x;
    FLOAT y;
    FLOAT z;
    FLOAT w;
} D3DXQUATERNION;

typedef struct D3DXPLANE {
    FLOAT a;
    FLOAT b;
    FLOAT c;
    FLOAT d;
} D3DXPLANE;

typedef struct D3DXCOLOR {
    FLOAT r;
    FLOAT g;
    FLOAT b;
    FLOAT a;
} D3DXCOLOR;

typedef struct D3DVIEWPORT9 {
    DWORD X;
    DWORD Y;
    DWORD Width;
    DWORD Height;
    FLOAT MinZ;
    FLOAT MaxZ;
} D3DVIEWPORT9;

/* ---- Static scratch buffer arena (16 KiB, 16-byte aligned) ---- */

#define D3DX9_SCRATCH_SIZE 16384u

static uint8_t g_scratch[D3DX9_SCRATCH_SIZE] __attribute__((aligned(16)));
static uint32_t g_scratch_offset = 0u;

WASM_EXPORT void *d3dx9_get_scratch_ptr(void) {
    return (void *)g_scratch;
}

WASM_EXPORT uint32_t d3dx9_get_scratch_size(void) {
    return D3DX9_SCRATCH_SIZE;
}

WASM_EXPORT void d3dx9_reset_scratch(void) {
    g_scratch_offset = 0u;
}

WASM_EXPORT void *d3dx9_scratch_alloc(uint32_t bytes, uint32_t align) {
    uint32_t a = (align == 0u) ? 4u : align;
    uint32_t mask = a - 1u;
    uint32_t off;
    if ((a & mask) != 0u) {
        a = 16u;
        mask = 15u;
    }
    off = (g_scratch_offset + mask) & ~mask;
    if (bytes > D3DX9_SCRATCH_SIZE || off > D3DX9_SCRATCH_SIZE - bytes) {
        return NULL;
    }
    g_scratch_offset = off + bytes;
    return (void *)(g_scratch + off);
}

/* ---- Freestanding IEEE-754 float math (zero libm imports) ---- */

#define D3DX_PI_D       3.14159265358979323846
#define D3DX_HALF_PI_D  1.57079632679489661923
#define D3DX_TWO_PI_D   6.28318530717958647692
#define D3DX_INV_PI2_D  0.63661977236758134308
#define D3DX_EPSILON_F  1.1920929e-7f
#define D3DX_ZERO_TOL   1e-6f

static inline FLOAT f_abs(FLOAT x) {
    return __builtin_fabsf(x);
}

static inline double d_abs(double x) {
    return __builtin_fabs(x);
}

static inline FLOAT f_sqrt(FLOAT x) {
    return (x <= 0.0f) ? 0.0f : __builtin_sqrtf(x);
}

static inline double d_sqrt(double x) {
    return (x <= 0.0) ? 0.0 : __builtin_sqrt(x);
}

static inline FLOAT f_min(FLOAT a, FLOAT b) {
    return (a < b) ? a : b;
}

static inline FLOAT f_max(FLOAT a, FLOAT b) {
    return (a > b) ? a : b;
}

static inline FLOAT f_clamp(FLOAT x, FLOAT lo, FLOAT hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static int f_isnan(FLOAT x) {
    return x != x;
}

static int f_isinf(FLOAT x) {
    union { FLOAT f; uint32_t u; } v;
    v.f = x;
    return (v.u & 0x7FFFFFFFu) == 0x7F800000u;
}

static int d_isfinite(double x) {
    union { double d; uint64_t u; } v;
    v.d = x;
    return (v.u & 0x7FF0000000000000ULL) != 0x7FF0000000000000ULL;
}

/* Round double to nearest integer (ties away from zero for small values). */
static double d_rint_nearest(double x) {
    return (x >= 0.0) ? (double)(int64_t)(x + 0.5) : (double)(int64_t)(x - 0.5);
}

/* Floor double to integer for moderate ranges. */
static double d_floor_int(double x) {
    int64_t i = (int64_t)x;
    return ((double)i > x) ? (double)(i - 1) : (double)i;
}

/*
 * Range-reduced sin/cos on double using Cody-Waite split of PI/2.
 * Accurate to < 1e-14 on normal angles, giving full f32 precision.
 */
static void d_sincos_kernel(double r, double *s_out, double *c_out) {
    double r2 = r * r;
    /* Taylor series through r^13 / 13! and r^12 / 12! on |r| <= PI/4. */
    double s = r * (1.0 + r2 * (-1.0 / 6.0
                  + r2 * (1.0 / 120.0
                  + r2 * (-1.0 / 5040.0
                  + r2 * (1.0 / 362880.0
                  + r2 * (-1.0 / 39916800.0
                  + r2 * (1.0 / 6227020800.0)))))));
    double c = 1.0 + r2 * (-0.5
                  + r2 * (1.0 / 24.0
                  + r2 * (-1.0 / 720.0
                  + r2 * (1.0 / 40320.0
                  + r2 * (-1.0 / 3628800.0
                  + r2 * (1.0 / 479001600.0
                  + r2 * (-1.0 / 87178291200.0)))))));
    *s_out = s;
    *c_out = c;
}

static void f_sincos(FLOAT angle, FLOAT *s_out, FLOAT *c_out) {
    static const double PI2_HI = 1.57079632673412561417;
    static const double PI2_LO = 6.07710050650619224932e-11;
    double x = (double)angle;
    if (!d_isfinite(x)) {
        *s_out = 0.0f;
        *c_out = 0.0f;
        return;
    }
    /* Reduce large magnitudes modulo 2*PI before quadrant selection. */
    if (d_abs(x) > 1e9) {
        double k = d_floor_int(x / D3DX_TWO_PI_D);
        x -= k * D3DX_TWO_PI_D;
    }
    double fn = d_rint_nearest(x * D3DX_INV_PI2_D);
    int64_t q = (int64_t)fn;
    double r = (x - fn * PI2_HI) - fn * PI2_LO;
    double s, c;
    d_sincos_kernel(r, &s, &c);
    switch (q & 3) {
        case 0:  *s_out = (FLOAT)s;  *c_out = (FLOAT)c;  break;
        case 1:  *s_out = (FLOAT)c;  *c_out = (FLOAT)(-s); break;
        case 2:  *s_out = (FLOAT)(-s); *c_out = (FLOAT)(-c); break;
        default: *s_out = (FLOAT)(-c); *c_out = (FLOAT)s;  break;
    }
}

static FLOAT f_sin(FLOAT x) {
    FLOAT s, c;
    f_sincos(x, &s, &c);
    return s;
}

static FLOAT f_cos(FLOAT x) {
    FLOAT s, c;
    f_sincos(x, &s, &c);
    return c;
}

static FLOAT f_tan(FLOAT x) {
    FLOAT s, c;
    f_sincos(x, &s, &c);
    return s / c;
}

/* atan(x) for double via argument reduction to |x| <= tan(PI/12) and series. */
static double d_atan(double x) {
    static const double TAN_PI_6  = 0.57735026918962576451;
    static const double TAN_PI_12 = 0.26794919243112270647;
    static const double PI_6      = 0.52359877559829887308;
    int neg = 0;
    int inv = 0;
    int shift = 0;
    double a = x;
    if (a < 0.0) {
        neg = 1;
        a = -a;
    }
    if (a > 1.0) {
        inv = 1;
        a = 1.0 / a;
    }
    if (a > TAN_PI_12) {
        a = (a - TAN_PI_6) / (1.0 + TAN_PI_6 * a);
        shift = 1;
    }
    double a2 = a * a;
    /* Taylor series on |a| <= 0.268 converges to < 1e-15 at a^19/19. */
    double poly = 1.0 / 21.0;
    poly = 1.0 / 19.0 - a2 * poly;
    poly = 1.0 / 17.0 - a2 * poly;
    poly = 1.0 / 15.0 - a2 * poly;
    poly = 1.0 / 13.0 - a2 * poly;
    poly = 1.0 / 11.0 - a2 * poly;
    poly = 1.0 / 9.0  - a2 * poly;
    poly = 1.0 / 7.0  - a2 * poly;
    poly = 1.0 / 5.0  - a2 * poly;
    poly = 1.0 / 3.0  - a2 * poly;
    double res = a * (1.0 - a2 * poly);
    if (shift) res += PI_6;
    if (inv)   res = D3DX_HALF_PI_D - res;
    if (neg)   res = -res;
    return res;
}

static FLOAT f_acos(FLOAT x) {
    double d = (double)x;
    if (d >= 1.0) return 0.0f;
    if (d <= -1.0) return (FLOAT)D3DX_PI_D;
    if (d == 0.0) return (FLOAT)D3DX_HALF_PI_D;
    double root = d_sqrt(1.0 - d * d);
    double res = d_atan(root / d);
    if (d < 0.0) res += D3DX_PI_D;
    return (FLOAT)res;
}

static FLOAT f_asin(FLOAT x) {
    double d = (double)x;
    if (d >= 1.0) return (FLOAT)D3DX_HALF_PI_D;
    if (d <= -1.0) return (FLOAT)(-D3DX_HALF_PI_D);
    return (FLOAT)d_atan(d / d_sqrt(1.0 - d * d));
}

static void mat4_copy(D3DXMATRIX *dst, const D3DXMATRIX *src) {
    for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
            dst->m[r][c] = src->m[r][c];
        }
    }
}

static void mat4_zero(D3DXMATRIX *dst) {
    for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
            dst->m[r][c] = 0.0f;
        }
    }
}

/* Exposed sanity query for floating-point edge tests. */
WASM_EXPORT FLOAT d3dx9_sin(FLOAT x) { return f_sin(x); }
WASM_EXPORT FLOAT d3dx9_cos(FLOAT x) { return f_cos(x); }
WASM_EXPORT FLOAT d3dx9_tan(FLOAT x) { return f_tan(x); }
WASM_EXPORT FLOAT d3dx9_asin(FLOAT x) { return f_asin(x); }
WASM_EXPORT FLOAT d3dx9_acos(FLOAT x) { return f_acos(x); }
WASM_EXPORT FLOAT d3dx9_sqrt(FLOAT x) { return f_sqrt(x); }
WASM_EXPORT int32_t d3dx9_is_finite(FLOAT x) {
    return (!f_isnan(x) && !f_isinf(x)) ? 1 : 0;
}

/* ---- D3DXVec2 ---- */

WASM_EXPORT FLOAT D3DXVec2LengthSq(const D3DXVECTOR2 *pV) {
    return pV->x * pV->x + pV->y * pV->y;
}

WASM_EXPORT FLOAT D3DXVec2Length(const D3DXVECTOR2 *pV) {
    return f_sqrt(D3DXVec2LengthSq(pV));
}

WASM_EXPORT FLOAT D3DXVec2Dot(const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    return pV1->x * pV2->x + pV1->y * pV2->y;
}

WASM_EXPORT FLOAT D3DXVec2CCW(const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    return pV1->x * pV2->y - pV1->y * pV2->x;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Add(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    pOut->x = pV1->x + pV2->x;
    pOut->y = pV1->y + pV2->y;
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Subtract(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    pOut->x = pV1->x - pV2->x;
    pOut->y = pV1->y - pV2->y;
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Minimize(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    pOut->x = f_min(pV1->x, pV2->x);
    pOut->y = f_min(pV1->y, pV2->y);
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Maximize(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2) {
    pOut->x = f_max(pV1->x, pV2->x);
    pOut->y = f_max(pV1->y, pV2->y);
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Scale(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV, FLOAT s) {
    pOut->x = pV->x * s;
    pOut->y = pV->y * s;
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Lerp(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2, FLOAT s) {
    pOut->x = pV1->x + s * (pV2->x - pV1->x);
    pOut->y = pV1->y + s * (pV2->y - pV1->y);
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Normalize(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV) {
    FLOAT norm = D3DXVec2Length(pV);
    if (norm == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
    } else {
        FLOAT inv = 1.0f / norm;
        pOut->x = pV->x * inv;
        pOut->y = pV->y * inv;
    }
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2Hermite(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pT1,
                                         const D3DXVECTOR2 *pV2, const D3DXVECTOR2 *pT2, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT h1 = 2.0f * s3 - 3.0f * s2 + 1.0f;
    FLOAT h2 = s3 - 2.0f * s2 + s;
    FLOAT h3 = -2.0f * s3 + 3.0f * s2;
    FLOAT h4 = s3 - s2;
    pOut->x = h1 * pV1->x + h2 * pT1->x + h3 * pV2->x + h4 * pT2->x;
    pOut->y = h1 * pV1->y + h2 * pT1->y + h3 * pV2->y + h4 * pT2->y;
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2CatmullRom(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV0, const D3DXVECTOR2 *pV1,
                                            const D3DXVECTOR2 *pV2, const D3DXVECTOR2 *pV3, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT c0 = -0.5f * s3 + s2 - 0.5f * s;
    FLOAT c1 =  1.5f * s3 - 2.5f * s2 + 1.0f;
    FLOAT c2 = -1.5f * s3 + 2.0f * s2 + 0.5f * s;
    FLOAT c3 =  0.5f * s3 - 0.5f * s2;
    pOut->x = c0 * pV0->x + c1 * pV1->x + c2 * pV2->x + c3 * pV3->x;
    pOut->y = c0 * pV0->y + c1 * pV1->y + c2 * pV2->y + c3 * pV3->y;
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2BaryCentric(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV1, const D3DXVECTOR2 *pV2,
                                             const D3DXVECTOR2 *pV3, FLOAT f, FLOAT g) {
    pOut->x = pV1->x + f * (pV2->x - pV1->x) + g * (pV3->x - pV1->x);
    pOut->y = pV1->y + f * (pV2->y - pV1->y) + g * (pV3->y - pV1->y);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec2Transform(D3DXVECTOR4 *pOut, const D3DXVECTOR2 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y;
    pOut->x = x * pM->m[0][0] + y * pM->m[1][0] + pM->m[3][0];
    pOut->y = x * pM->m[0][1] + y * pM->m[1][1] + pM->m[3][1];
    pOut->z = x * pM->m[0][2] + y * pM->m[1][2] + pM->m[3][2];
    pOut->w = x * pM->m[0][3] + y * pM->m[1][3] + pM->m[3][3];
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2TransformCoord(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y;
    FLOAT norm = x * pM->m[0][3] + y * pM->m[1][3] + pM->m[3][3];
    FLOAT ox = x * pM->m[0][0] + y * pM->m[1][0] + pM->m[3][0];
    FLOAT oy = x * pM->m[0][1] + y * pM->m[1][1] + pM->m[3][1];
    if (norm != 0.0f) {
        FLOAT inv = 1.0f / norm;
        pOut->x = ox * inv;
        pOut->y = oy * inv;
    } else {
        pOut->x = ox;
        pOut->y = oy;
    }
    return pOut;
}

WASM_EXPORT D3DXVECTOR2 *D3DXVec2TransformNormal(D3DXVECTOR2 *pOut, const D3DXVECTOR2 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y;
    pOut->x = x * pM->m[0][0] + y * pM->m[1][0];
    pOut->y = x * pM->m[0][1] + y * pM->m[1][1];
    return pOut;
}

/* ---- D3DXVec3 ---- */

WASM_EXPORT FLOAT D3DXVec3LengthSq(const D3DXVECTOR3 *pV) {
    return pV->x * pV->x + pV->y * pV->y + pV->z * pV->z;
}

WASM_EXPORT FLOAT D3DXVec3Length(const D3DXVECTOR3 *pV) {
    return f_sqrt(D3DXVec3LengthSq(pV));
}

WASM_EXPORT FLOAT D3DXVec3Dot(const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    return pV1->x * pV2->x + pV1->y * pV2->y + pV1->z * pV2->z;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Cross(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    FLOAT x = pV1->y * pV2->z - pV1->z * pV2->y;
    FLOAT y = pV1->z * pV2->x - pV1->x * pV2->z;
    FLOAT z = pV1->x * pV2->y - pV1->y * pV2->x;
    pOut->x = x;
    pOut->y = y;
    pOut->z = z;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Add(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    pOut->x = pV1->x + pV2->x;
    pOut->y = pV1->y + pV2->y;
    pOut->z = pV1->z + pV2->z;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Subtract(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    pOut->x = pV1->x - pV2->x;
    pOut->y = pV1->y - pV2->y;
    pOut->z = pV1->z - pV2->z;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Minimize(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    pOut->x = f_min(pV1->x, pV2->x);
    pOut->y = f_min(pV1->y, pV2->y);
    pOut->z = f_min(pV1->z, pV2->z);
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Maximize(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    pOut->x = f_max(pV1->x, pV2->x);
    pOut->y = f_max(pV1->y, pV2->y);
    pOut->z = f_max(pV1->z, pV2->z);
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Scale(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV, FLOAT s) {
    pOut->x = pV->x * s;
    pOut->y = pV->y * s;
    pOut->z = pV->z * s;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Lerp(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2, FLOAT s) {
    pOut->x = pV1->x + s * (pV2->x - pV1->x);
    pOut->y = pV1->y + s * (pV2->y - pV1->y);
    pOut->z = pV1->z + s * (pV2->z - pV1->z);
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Normalize(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV) {
    FLOAT norm = D3DXVec3Length(pV);
    if (norm == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
    } else {
        FLOAT inv = 1.0f / norm;
        pOut->x = pV->x * inv;
        pOut->y = pV->y * inv;
        pOut->z = pV->z * inv;
    }
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Hermite(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pT1,
                                         const D3DXVECTOR3 *pV2, const D3DXVECTOR3 *pT2, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT h1 = 2.0f * s3 - 3.0f * s2 + 1.0f;
    FLOAT h2 = s3 - 2.0f * s2 + s;
    FLOAT h3 = -2.0f * s3 + 3.0f * s2;
    FLOAT h4 = s3 - s2;
    pOut->x = h1 * pV1->x + h2 * pT1->x + h3 * pV2->x + h4 * pT2->x;
    pOut->y = h1 * pV1->y + h2 * pT1->y + h3 * pV2->y + h4 * pT2->y;
    pOut->z = h1 * pV1->z + h2 * pT1->z + h3 * pV2->z + h4 * pT2->z;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3CatmullRom(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV0, const D3DXVECTOR3 *pV1,
                                            const D3DXVECTOR3 *pV2, const D3DXVECTOR3 *pV3, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT c0 = -0.5f * s3 + s2 - 0.5f * s;
    FLOAT c1 =  1.5f * s3 - 2.5f * s2 + 1.0f;
    FLOAT c2 = -1.5f * s3 + 2.0f * s2 + 0.5f * s;
    FLOAT c3 =  0.5f * s3 - 0.5f * s2;
    pOut->x = c0 * pV0->x + c1 * pV1->x + c2 * pV2->x + c3 * pV3->x;
    pOut->y = c0 * pV0->y + c1 * pV1->y + c2 * pV2->y + c3 * pV3->y;
    pOut->z = c0 * pV0->z + c1 * pV1->z + c2 * pV2->z + c3 * pV3->z;
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3BaryCentric(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2,
                                             const D3DXVECTOR3 *pV3, FLOAT f, FLOAT g) {
    pOut->x = pV1->x + f * (pV2->x - pV1->x) + g * (pV3->x - pV1->x);
    pOut->y = pV1->y + f * (pV2->y - pV1->y) + g * (pV3->y - pV1->y);
    pOut->z = pV1->z + f * (pV2->z - pV1->z) + g * (pV3->z - pV1->z);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec3Transform(D3DXVECTOR4 *pOut, const D3DXVECTOR3 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y, z = pV->z;
    pOut->x = x * pM->m[0][0] + y * pM->m[1][0] + z * pM->m[2][0] + pM->m[3][0];
    pOut->y = x * pM->m[0][1] + y * pM->m[1][1] + z * pM->m[2][1] + pM->m[3][1];
    pOut->z = x * pM->m[0][2] + y * pM->m[1][2] + z * pM->m[2][2] + pM->m[3][2];
    pOut->w = x * pM->m[0][3] + y * pM->m[1][3] + z * pM->m[2][3] + pM->m[3][3];
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3TransformCoord(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y, z = pV->z;
    FLOAT norm = x * pM->m[0][3] + y * pM->m[1][3] + z * pM->m[2][3] + pM->m[3][3];
    FLOAT ox = x * pM->m[0][0] + y * pM->m[1][0] + z * pM->m[2][0] + pM->m[3][0];
    FLOAT oy = x * pM->m[0][1] + y * pM->m[1][1] + z * pM->m[2][1] + pM->m[3][1];
    FLOAT oz = x * pM->m[0][2] + y * pM->m[1][2] + z * pM->m[2][2] + pM->m[3][2];
    if (norm != 0.0f) {
        FLOAT inv = 1.0f / norm;
        pOut->x = ox * inv;
        pOut->y = oy * inv;
        pOut->z = oz * inv;
    } else {
        pOut->x = ox;
        pOut->y = oy;
        pOut->z = oz;
    }
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3TransformNormal(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y, z = pV->z;
    pOut->x = x * pM->m[0][0] + y * pM->m[1][0] + z * pM->m[2][0];
    pOut->y = x * pM->m[0][1] + y * pM->m[1][1] + z * pM->m[2][1];
    pOut->z = x * pM->m[0][2] + y * pM->m[1][2] + z * pM->m[2][2];
    return pOut;
}

/* ---- D3DXVec4 ---- */

WASM_EXPORT FLOAT D3DXVec4LengthSq(const D3DXVECTOR4 *pV) {
    return pV->x * pV->x + pV->y * pV->y + pV->z * pV->z + pV->w * pV->w;
}

WASM_EXPORT FLOAT D3DXVec4Length(const D3DXVECTOR4 *pV) {
    return f_sqrt(D3DXVec4LengthSq(pV));
}

WASM_EXPORT FLOAT D3DXVec4Dot(const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2) {
    return pV1->x * pV2->x + pV1->y * pV2->y + pV1->z * pV2->z + pV1->w * pV2->w;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Cross(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1,
                                        const D3DXVECTOR4 *pV2, const D3DXVECTOR4 *pV3) {
    FLOAT a = pV2->x * pV3->y - pV2->y * pV3->x;
    FLOAT b = pV2->x * pV3->z - pV2->z * pV3->x;
    FLOAT c = pV2->x * pV3->w - pV2->w * pV3->x;
    FLOAT d = pV2->y * pV3->z - pV2->z * pV3->y;
    FLOAT e = pV2->y * pV3->w - pV2->w * pV3->y;
    FLOAT f = pV2->z * pV3->w - pV2->w * pV3->z;
    FLOAT ox =  pV1->y * f - pV1->z * e + pV1->w * d;
    FLOAT oy = -pV1->x * f + pV1->z * c - pV1->w * b;
    FLOAT oz =  pV1->x * e - pV1->y * c + pV1->w * a;
    FLOAT ow = -pV1->x * d + pV1->y * b - pV1->z * a;
    pOut->x = ox;
    pOut->y = oy;
    pOut->z = oz;
    pOut->w = ow;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Add(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2) {
    pOut->x = pV1->x + pV2->x;
    pOut->y = pV1->y + pV2->y;
    pOut->z = pV1->z + pV2->z;
    pOut->w = pV1->w + pV2->w;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Subtract(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2) {
    pOut->x = pV1->x - pV2->x;
    pOut->y = pV1->y - pV2->y;
    pOut->z = pV1->z - pV2->z;
    pOut->w = pV1->w - pV2->w;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Minimize(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2) {
    pOut->x = f_min(pV1->x, pV2->x);
    pOut->y = f_min(pV1->y, pV2->y);
    pOut->z = f_min(pV1->z, pV2->z);
    pOut->w = f_min(pV1->w, pV2->w);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Maximize(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2) {
    pOut->x = f_max(pV1->x, pV2->x);
    pOut->y = f_max(pV1->y, pV2->y);
    pOut->z = f_max(pV1->z, pV2->z);
    pOut->w = f_max(pV1->w, pV2->w);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Scale(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV, FLOAT s) {
    pOut->x = pV->x * s;
    pOut->y = pV->y * s;
    pOut->z = pV->z * s;
    pOut->w = pV->w * s;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Lerp(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2, FLOAT s) {
    pOut->x = pV1->x + s * (pV2->x - pV1->x);
    pOut->y = pV1->y + s * (pV2->y - pV1->y);
    pOut->z = pV1->z + s * (pV2->z - pV1->z);
    pOut->w = pV1->w + s * (pV2->w - pV1->w);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Normalize(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV) {
    FLOAT norm = D3DXVec4Length(pV);
    if (norm == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        pOut->w = 0.0f;
    } else {
        FLOAT inv = 1.0f / norm;
        pOut->x = pV->x * inv;
        pOut->y = pV->y * inv;
        pOut->z = pV->z * inv;
        pOut->w = pV->w * inv;
    }
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Hermite(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pT1,
                                         const D3DXVECTOR4 *pV2, const D3DXVECTOR4 *pT2, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT h1 = 2.0f * s3 - 3.0f * s2 + 1.0f;
    FLOAT h2 = s3 - 2.0f * s2 + s;
    FLOAT h3 = -2.0f * s3 + 3.0f * s2;
    FLOAT h4 = s3 - s2;
    pOut->x = h1 * pV1->x + h2 * pT1->x + h3 * pV2->x + h4 * pT2->x;
    pOut->y = h1 * pV1->y + h2 * pT1->y + h3 * pV2->y + h4 * pT2->y;
    pOut->z = h1 * pV1->z + h2 * pT1->z + h3 * pV2->z + h4 * pT2->z;
    pOut->w = h1 * pV1->w + h2 * pT1->w + h3 * pV2->w + h4 * pT2->w;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4CatmullRom(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV0, const D3DXVECTOR4 *pV1,
                                            const D3DXVECTOR4 *pV2, const D3DXVECTOR4 *pV3, FLOAT s) {
    FLOAT s2 = s * s;
    FLOAT s3 = s2 * s;
    FLOAT c0 = -0.5f * s3 + s2 - 0.5f * s;
    FLOAT c1 =  1.5f * s3 - 2.5f * s2 + 1.0f;
    FLOAT c2 = -1.5f * s3 + 2.0f * s2 + 0.5f * s;
    FLOAT c3 =  0.5f * s3 - 0.5f * s2;
    pOut->x = c0 * pV0->x + c1 * pV1->x + c2 * pV2->x + c3 * pV3->x;
    pOut->y = c0 * pV0->y + c1 * pV1->y + c2 * pV2->y + c3 * pV3->y;
    pOut->z = c0 * pV0->z + c1 * pV1->z + c2 * pV2->z + c3 * pV3->z;
    pOut->w = c0 * pV0->w + c1 * pV1->w + c2 * pV2->w + c3 * pV3->w;
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4BaryCentric(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV1, const D3DXVECTOR4 *pV2,
                                             const D3DXVECTOR4 *pV3, FLOAT f, FLOAT g) {
    pOut->x = pV1->x + f * (pV2->x - pV1->x) + g * (pV3->x - pV1->x);
    pOut->y = pV1->y + f * (pV2->y - pV1->y) + g * (pV3->y - pV1->y);
    pOut->z = pV1->z + f * (pV2->z - pV1->z) + g * (pV3->z - pV1->z);
    pOut->w = pV1->w + f * (pV2->w - pV1->w) + g * (pV3->w - pV1->w);
    return pOut;
}

WASM_EXPORT D3DXVECTOR4 *D3DXVec4Transform(D3DXVECTOR4 *pOut, const D3DXVECTOR4 *pV, const D3DXMATRIX *pM) {
    FLOAT x = pV->x, y = pV->y, z = pV->z, w = pV->w;
    pOut->x = x * pM->m[0][0] + y * pM->m[1][0] + z * pM->m[2][0] + w * pM->m[3][0];
    pOut->y = x * pM->m[0][1] + y * pM->m[1][1] + z * pM->m[2][1] + w * pM->m[3][1];
    pOut->z = x * pM->m[0][2] + y * pM->m[1][2] + z * pM->m[2][2] + w * pM->m[3][2];
    pOut->w = x * pM->m[0][3] + y * pM->m[1][3] + z * pM->m[2][3] + w * pM->m[3][3];
    return pOut;
}

/* ---- D3DXMatrix ---- */

WASM_EXPORT D3DXMATRIX *D3DXMatrixIdentity(D3DXMATRIX *pOut) {
    mat4_zero(pOut);
    pOut->m[0][0] = 1.0f;
    pOut->m[1][1] = 1.0f;
    pOut->m[2][2] = 1.0f;
    pOut->m[3][3] = 1.0f;
    return pOut;
}

WASM_EXPORT BOOL D3DXMatrixIsIdentity(const D3DXMATRIX *pM) {
    for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
            FLOAT expected = (r == c) ? 1.0f : 0.0f;
            if (pM->m[r][c] != expected) return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixMultiply(D3DXMATRIX *pOut, const D3DXMATRIX *pM1, const D3DXMATRIX *pM2) {
    D3DXMATRIX tmp;
    for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
            tmp.m[r][c] = pM1->m[r][0] * pM2->m[0][c]
                        + pM1->m[r][1] * pM2->m[1][c]
                        + pM1->m[r][2] * pM2->m[2][c]
                        + pM1->m[r][3] * pM2->m[3][c];
        }
    }
    mat4_copy(pOut, &tmp);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixTranspose(D3DXMATRIX *pOut, const D3DXMATRIX *pM) {
    D3DXMATRIX tmp;
    for (int r = 0; r < 4; r++) {
        for (int c = 0; c < 4; c++) {
            tmp.m[r][c] = pM->m[c][r];
        }
    }
    mat4_copy(pOut, &tmp);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixMultiplyTranspose(D3DXMATRIX *pOut, const D3DXMATRIX *pM1, const D3DXMATRIX *pM2) {
    D3DXMATRIX tmp;
    D3DXMatrixMultiply(&tmp, pM1, pM2);
    return D3DXMatrixTranspose(pOut, &tmp);
}

static FLOAT mat3_det(FLOAT a00, FLOAT a01, FLOAT a02,
                      FLOAT a10, FLOAT a11, FLOAT a12,
                      FLOAT a20, FLOAT a21, FLOAT a22) {
    return a00 * (a11 * a22 - a12 * a21)
         - a01 * (a10 * a22 - a12 * a20)
         + a02 * (a10 * a21 - a11 * a20);
}

WASM_EXPORT FLOAT D3DXMatrixDeterminant(const D3DXMATRIX *pM) {
    FLOAT m00 = pM->m[0][0], m01 = pM->m[0][1], m02 = pM->m[0][2], m03 = pM->m[0][3];
    FLOAT m10 = pM->m[1][0], m11 = pM->m[1][1], m12 = pM->m[1][2], m13 = pM->m[1][3];
    FLOAT m20 = pM->m[2][0], m21 = pM->m[2][1], m22 = pM->m[2][2], m23 = pM->m[2][3];
    FLOAT m30 = pM->m[3][0], m31 = pM->m[3][1], m32 = pM->m[3][2], m33 = pM->m[3][3];
    return m00 * mat3_det(m11, m12, m13, m21, m22, m23, m31, m32, m33)
         - m01 * mat3_det(m10, m12, m13, m20, m22, m23, m30, m32, m33)
         + m02 * mat3_det(m10, m11, m13, m20, m21, m23, m30, m31, m33)
         - m03 * mat3_det(m10, m11, m12, m20, m21, m22, m30, m31, m32);
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixInverse(D3DXMATRIX *pOut, FLOAT *pDeterminant, const D3DXMATRIX *pM) {
    FLOAT a0 = pM->m[0][0] * pM->m[1][1] - pM->m[0][1] * pM->m[1][0];
    FLOAT a1 = pM->m[0][0] * pM->m[1][2] - pM->m[0][2] * pM->m[1][0];
    FLOAT a2 = pM->m[0][0] * pM->m[1][3] - pM->m[0][3] * pM->m[1][0];
    FLOAT a3 = pM->m[0][1] * pM->m[1][2] - pM->m[0][2] * pM->m[1][1];
    FLOAT a4 = pM->m[0][1] * pM->m[1][3] - pM->m[0][3] * pM->m[1][1];
    FLOAT a5 = pM->m[0][2] * pM->m[1][3] - pM->m[0][3] * pM->m[1][2];

    FLOAT b0 = pM->m[2][0] * pM->m[3][1] - pM->m[2][1] * pM->m[3][0];
    FLOAT b1 = pM->m[2][0] * pM->m[3][2] - pM->m[2][2] * pM->m[3][0];
    FLOAT b2 = pM->m[2][0] * pM->m[3][3] - pM->m[2][3] * pM->m[3][0];
    FLOAT b3 = pM->m[2][1] * pM->m[3][2] - pM->m[2][2] * pM->m[3][1];
    FLOAT b4 = pM->m[2][1] * pM->m[3][3] - pM->m[2][3] * pM->m[3][1];
    FLOAT b5 = pM->m[2][2] * pM->m[3][3] - pM->m[2][3] * pM->m[3][2];

    FLOAT det = a0 * b5 - a1 * b4 + a2 * b3 + a3 * b2 - a4 * b1 + a5 * b0;
    if (pDeterminant != NULL) {
        *pDeterminant = det;
    }
    if (f_abs(det) <= 0.0f) {
        return NULL;
    }

    FLOAT inv = 1.0f / det;
    D3DXMATRIX tmp;
    tmp.m[0][0] = ( pM->m[1][1] * b5 - pM->m[1][2] * b4 + pM->m[1][3] * b3) * inv;
    tmp.m[0][1] = (-pM->m[0][1] * b5 + pM->m[0][2] * b4 - pM->m[0][3] * b3) * inv;
    tmp.m[0][2] = ( pM->m[3][1] * a5 - pM->m[3][2] * a4 + pM->m[3][3] * a3) * inv;
    tmp.m[0][3] = (-pM->m[2][1] * a5 + pM->m[2][2] * a4 - pM->m[2][3] * a3) * inv;

    tmp.m[1][0] = (-pM->m[1][0] * b5 + pM->m[1][2] * b2 - pM->m[1][3] * b1) * inv;
    tmp.m[1][1] = ( pM->m[0][0] * b5 - pM->m[0][2] * b2 + pM->m[0][3] * b1) * inv;
    tmp.m[1][2] = (-pM->m[3][0] * a5 + pM->m[3][2] * a2 - pM->m[3][3] * a1) * inv;
    tmp.m[1][3] = ( pM->m[2][0] * a5 - pM->m[2][2] * a2 + pM->m[2][3] * a1) * inv;

    tmp.m[2][0] = ( pM->m[1][0] * b4 - pM->m[1][1] * b2 + pM->m[1][3] * b0) * inv;
    tmp.m[2][1] = (-pM->m[0][0] * b4 + pM->m[0][1] * b2 - pM->m[0][3] * b0) * inv;
    tmp.m[2][2] = ( pM->m[3][0] * a4 - pM->m[3][1] * a2 + pM->m[3][3] * a0) * inv;
    tmp.m[2][3] = (-pM->m[2][0] * a4 + pM->m[2][1] * a2 - pM->m[2][3] * a0) * inv;

    tmp.m[3][0] = (-pM->m[1][0] * b3 + pM->m[1][1] * b1 - pM->m[1][2] * b0) * inv;
    tmp.m[3][1] = ( pM->m[0][0] * b3 - pM->m[0][1] * b1 + pM->m[0][2] * b0) * inv;
    tmp.m[3][2] = (-pM->m[3][0] * a3 + pM->m[3][1] * a1 - pM->m[3][2] * a0) * inv;
    tmp.m[3][3] = ( pM->m[2][0] * a3 - pM->m[2][1] * a1 + pM->m[2][2] * a0) * inv;

    mat4_copy(pOut, &tmp);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixScaling(D3DXMATRIX *pOut, FLOAT sx, FLOAT sy, FLOAT sz) {
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = sx;
    pOut->m[1][1] = sy;
    pOut->m[2][2] = sz;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixTranslation(D3DXMATRIX *pOut, FLOAT x, FLOAT y, FLOAT z) {
    D3DXMatrixIdentity(pOut);
    pOut->m[3][0] = x;
    pOut->m[3][1] = y;
    pOut->m[3][2] = z;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationX(D3DXMATRIX *pOut, FLOAT angle) {
    FLOAT s, c;
    f_sincos(angle, &s, &c);
    D3DXMatrixIdentity(pOut);
    pOut->m[1][1] =  c;
    pOut->m[1][2] =  s;
    pOut->m[2][1] = -s;
    pOut->m[2][2] =  c;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationY(D3DXMATRIX *pOut, FLOAT angle) {
    FLOAT s, c;
    f_sincos(angle, &s, &c);
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] =  c;
    pOut->m[0][2] = -s;
    pOut->m[2][0] =  s;
    pOut->m[2][2] =  c;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationZ(D3DXMATRIX *pOut, FLOAT angle) {
    FLOAT s, c;
    f_sincos(angle, &s, &c);
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] =  c;
    pOut->m[0][1] =  s;
    pOut->m[1][0] = -s;
    pOut->m[1][1] =  c;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationAxis(D3DXMATRIX *pOut, const D3DXVECTOR3 *pV, FLOAT angle) {
    D3DXVECTOR3 v;
    D3DXVec3Normalize(&v, pV);
    FLOAT s, c;
    f_sincos(angle, &s, &c);
    FLOAT t = 1.0f - c;
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = t * v.x * v.x + c;
    pOut->m[0][1] = t * v.x * v.y + s * v.z;
    pOut->m[0][2] = t * v.x * v.z - s * v.y;
    pOut->m[1][0] = t * v.x * v.y - s * v.z;
    pOut->m[1][1] = t * v.y * v.y + c;
    pOut->m[1][2] = t * v.y * v.z + s * v.x;
    pOut->m[2][0] = t * v.x * v.z + s * v.y;
    pOut->m[2][1] = t * v.y * v.z - s * v.x;
    pOut->m[2][2] = t * v.z * v.z + c;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationQuaternion(D3DXMATRIX *pOut, const D3DXQUATERNION *pQ) {
    FLOAT x = pQ->x, y = pQ->y, z = pQ->z, w = pQ->w;
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = 1.0f - 2.0f * (y * y + z * z);
    pOut->m[0][1] = 2.0f * (x * y + z * w);
    pOut->m[0][2] = 2.0f * (x * z - y * w);
    pOut->m[1][0] = 2.0f * (x * y - z * w);
    pOut->m[1][1] = 1.0f - 2.0f * (x * x + z * z);
    pOut->m[1][2] = 2.0f * (y * z + x * w);
    pOut->m[2][0] = 2.0f * (x * z + y * w);
    pOut->m[2][1] = 2.0f * (y * z - x * w);
    pOut->m[2][2] = 1.0f - 2.0f * (x * x + y * y);
    return pOut;
}

/* Order in D3DX9 row-vector convention: Rz(roll) * Rx(pitch) * Ry(yaw). */
WASM_EXPORT D3DXMATRIX *D3DXMatrixRotationYawPitchRoll(D3DXMATRIX *pOut, FLOAT yaw, FLOAT pitch, FLOAT roll) {
    D3DXMATRIX mz, mx, my, tmp;
    D3DXMatrixRotationZ(&mz, roll);
    D3DXMatrixRotationX(&mx, pitch);
    D3DXMatrixRotationY(&my, yaw);
    D3DXMatrixMultiply(&tmp, &mz, &mx);
    return D3DXMatrixMultiply(pOut, &tmp, &my);
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixLookAtLH(D3DXMATRIX *pOut, const D3DXVECTOR3 *pEye,
                                           const D3DXVECTOR3 *pAt, const D3DXVECTOR3 *pUp) {
    D3DXVECTOR3 zaxis, xaxis, yaxis, diff;
    D3DXVec3Subtract(&diff, pAt, pEye);
    D3DXVec3Normalize(&zaxis, &diff);
    D3DXVec3Cross(&xaxis, pUp, &zaxis);
    D3DXVec3Normalize(&xaxis, &xaxis);
    D3DXVec3Cross(&yaxis, &zaxis, &xaxis);

    pOut->m[0][0] = xaxis.x; pOut->m[0][1] = yaxis.x; pOut->m[0][2] = zaxis.x; pOut->m[0][3] = 0.0f;
    pOut->m[1][0] = xaxis.y; pOut->m[1][1] = yaxis.y; pOut->m[1][2] = zaxis.y; pOut->m[1][3] = 0.0f;
    pOut->m[2][0] = xaxis.z; pOut->m[2][1] = yaxis.z; pOut->m[2][2] = zaxis.z; pOut->m[2][3] = 0.0f;
    pOut->m[3][0] = -D3DXVec3Dot(&xaxis, pEye);
    pOut->m[3][1] = -D3DXVec3Dot(&yaxis, pEye);
    pOut->m[3][2] = -D3DXVec3Dot(&zaxis, pEye);
    pOut->m[3][3] = 1.0f;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixLookAtRH(D3DXMATRIX *pOut, const D3DXVECTOR3 *pEye,
                                           const D3DXVECTOR3 *pAt, const D3DXVECTOR3 *pUp) {
    D3DXVECTOR3 zaxis, xaxis, yaxis, diff;
    D3DXVec3Subtract(&diff, pEye, pAt);
    D3DXVec3Normalize(&zaxis, &diff);
    D3DXVec3Cross(&xaxis, pUp, &zaxis);
    D3DXVec3Normalize(&xaxis, &xaxis);
    D3DXVec3Cross(&yaxis, &zaxis, &xaxis);

    pOut->m[0][0] = xaxis.x; pOut->m[0][1] = yaxis.x; pOut->m[0][2] = zaxis.x; pOut->m[0][3] = 0.0f;
    pOut->m[1][0] = xaxis.y; pOut->m[1][1] = yaxis.y; pOut->m[1][2] = zaxis.y; pOut->m[1][3] = 0.0f;
    pOut->m[2][0] = xaxis.z; pOut->m[2][1] = yaxis.z; pOut->m[2][2] = zaxis.z; pOut->m[2][3] = 0.0f;
    pOut->m[3][0] = -D3DXVec3Dot(&xaxis, pEye);
    pOut->m[3][1] = -D3DXVec3Dot(&yaxis, pEye);
    pOut->m[3][2] = -D3DXVec3Dot(&zaxis, pEye);
    pOut->m[3][3] = 1.0f;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveFovLH(D3DXMATRIX *pOut, FLOAT fovy, FLOAT aspect, FLOAT zn, FLOAT zf) {
    FLOAT yScale = 1.0f / f_tan(fovy * 0.5f);
    FLOAT xScale = yScale / aspect;
    mat4_zero(pOut);
    pOut->m[0][0] = xScale;
    pOut->m[1][1] = yScale;
    pOut->m[2][2] = zf / (zf - zn);
    pOut->m[2][3] = 1.0f;
    pOut->m[3][2] = -zn * zf / (zf - zn);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveFovRH(D3DXMATRIX *pOut, FLOAT fovy, FLOAT aspect, FLOAT zn, FLOAT zf) {
    FLOAT yScale = 1.0f / f_tan(fovy * 0.5f);
    FLOAT xScale = yScale / aspect;
    mat4_zero(pOut);
    pOut->m[0][0] = xScale;
    pOut->m[1][1] = yScale;
    pOut->m[2][2] = zf / (zn - zf);
    pOut->m[2][3] = -1.0f;
    pOut->m[3][2] = zn * zf / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveLH(D3DXMATRIX *pOut, FLOAT w, FLOAT h, FLOAT zn, FLOAT zf) {
    mat4_zero(pOut);
    pOut->m[0][0] = 2.0f * zn / w;
    pOut->m[1][1] = 2.0f * zn / h;
    pOut->m[2][2] = zf / (zf - zn);
    pOut->m[2][3] = 1.0f;
    pOut->m[3][2] = zn * zf / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveRH(D3DXMATRIX *pOut, FLOAT w, FLOAT h, FLOAT zn, FLOAT zf) {
    mat4_zero(pOut);
    pOut->m[0][0] = 2.0f * zn / w;
    pOut->m[1][1] = 2.0f * zn / h;
    pOut->m[2][2] = zf / (zn - zf);
    pOut->m[2][3] = -1.0f;
    pOut->m[3][2] = zn * zf / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveOffCenterLH(D3DXMATRIX *pOut, FLOAT l, FLOAT r,
                                                        FLOAT b, FLOAT t, FLOAT zn, FLOAT zf) {
    mat4_zero(pOut);
    pOut->m[0][0] = 2.0f * zn / (r - l);
    pOut->m[1][1] = 2.0f * zn / (t - b);
    pOut->m[2][0] = (l + r) / (l - r);
    pOut->m[2][1] = (t + b) / (b - t);
    pOut->m[2][2] = zf / (zf - zn);
    pOut->m[2][3] = 1.0f;
    pOut->m[3][2] = zn * zf / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixPerspectiveOffCenterRH(D3DXMATRIX *pOut, FLOAT l, FLOAT r,
                                                        FLOAT b, FLOAT t, FLOAT zn, FLOAT zf) {
    mat4_zero(pOut);
    pOut->m[0][0] = 2.0f * zn / (r - l);
    pOut->m[1][1] = 2.0f * zn / (t - b);
    pOut->m[2][0] = (l + r) / (r - l);
    pOut->m[2][1] = (t + b) / (t - b);
    pOut->m[2][2] = zf / (zn - zf);
    pOut->m[2][3] = -1.0f;
    pOut->m[3][2] = zn * zf / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixOrthoLH(D3DXMATRIX *pOut, FLOAT w, FLOAT h, FLOAT zn, FLOAT zf) {
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = 2.0f / w;
    pOut->m[1][1] = 2.0f / h;
    pOut->m[2][2] = 1.0f / (zf - zn);
    pOut->m[3][2] = zn / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixOrthoRH(D3DXMATRIX *pOut, FLOAT w, FLOAT h, FLOAT zn, FLOAT zf) {
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = 2.0f / w;
    pOut->m[1][1] = 2.0f / h;
    pOut->m[2][2] = 1.0f / (zn - zf);
    pOut->m[3][2] = zn / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixOrthoOffCenterLH(D3DXMATRIX *pOut, FLOAT l, FLOAT r,
                                                    FLOAT b, FLOAT t, FLOAT zn, FLOAT zf) {
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = 2.0f / (r - l);
    pOut->m[1][1] = 2.0f / (t - b);
    pOut->m[2][2] = 1.0f / (zf - zn);
    pOut->m[3][0] = (l + r) / (l - r);
    pOut->m[3][1] = (t + b) / (b - t);
    pOut->m[3][2] = zn / (zn - zf);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixOrthoOffCenterRH(D3DXMATRIX *pOut, FLOAT l, FLOAT r,
                                                    FLOAT b, FLOAT t, FLOAT zn, FLOAT zf) {
    D3DXMatrixIdentity(pOut);
    pOut->m[0][0] = 2.0f / (r - l);
    pOut->m[1][1] = 2.0f / (t - b);
    pOut->m[2][2] = 1.0f / (zn - zf);
    pOut->m[3][0] = (l + r) / (l - r);
    pOut->m[3][1] = (t + b) / (b - t);
    pOut->m[3][2] = zn / (zn - zf);
    return pOut;
}

/* ---- D3DXPlane ---- */

WASM_EXPORT FLOAT D3DXPlaneDot(const D3DXPLANE *pP, const D3DXVECTOR4 *pV) {
    return pP->a * pV->x + pP->b * pV->y + pP->c * pV->z + pP->d * pV->w;
}

WASM_EXPORT FLOAT D3DXPlaneDotCoord(const D3DXPLANE *pP, const D3DXVECTOR3 *pV) {
    return pP->a * pV->x + pP->b * pV->y + pP->c * pV->z + pP->d;
}

WASM_EXPORT FLOAT D3DXPlaneDotNormal(const D3DXPLANE *pP, const D3DXVECTOR3 *pV) {
    return pP->a * pV->x + pP->b * pV->y + pP->c * pV->z;
}

WASM_EXPORT D3DXPLANE *D3DXPlaneScale(D3DXPLANE *pOut, const D3DXPLANE *pP, FLOAT s) {
    pOut->a = pP->a * s;
    pOut->b = pP->b * s;
    pOut->c = pP->c * s;
    pOut->d = pP->d * s;
    return pOut;
}

WASM_EXPORT D3DXPLANE *D3DXPlaneNormalize(D3DXPLANE *pOut, const D3DXPLANE *pP) {
    FLOAT norm = f_sqrt(pP->a * pP->a + pP->b * pP->b + pP->c * pP->c);
    if (norm == 0.0f) {
        pOut->a = 0.0f;
        pOut->b = 0.0f;
        pOut->c = 0.0f;
        pOut->d = 0.0f;
    } else {
        FLOAT inv = 1.0f / norm;
        pOut->a = pP->a * inv;
        pOut->b = pP->b * inv;
        pOut->c = pP->c * inv;
        pOut->d = pP->d * inv;
    }
    return pOut;
}

WASM_EXPORT D3DXPLANE *D3DXPlaneFromPointNormal(D3DXPLANE *pOut, const D3DXVECTOR3 *pPoint,
                                                const D3DXVECTOR3 *pNormal) {
    pOut->a = pNormal->x;
    pOut->b = pNormal->y;
    pOut->c = pNormal->z;
    pOut->d = -D3DXVec3Dot(pPoint, pNormal);
    return pOut;
}

WASM_EXPORT D3DXPLANE *D3DXPlaneFromPoints(D3DXPLANE *pOut, const D3DXVECTOR3 *pV1,
                                           const D3DXVECTOR3 *pV2, const D3DXVECTOR3 *pV3) {
    D3DXVECTOR3 e1, e2, n;
    D3DXVec3Subtract(&e1, pV2, pV1);
    D3DXVec3Subtract(&e2, pV3, pV1);
    D3DXVec3Cross(&n, &e1, &e2);
    D3DXVec3Normalize(&n, &n);
    return D3DXPlaneFromPointNormal(pOut, pV1, &n);
}

WASM_EXPORT D3DXVECTOR3 *D3DXPlaneIntersectLine(D3DXVECTOR3 *pOut, const D3DXPLANE *pP,
                                                const D3DXVECTOR3 *pV1, const D3DXVECTOR3 *pV2) {
    D3DXVECTOR3 dir, n;
    n.x = pP->a;
    n.y = pP->b;
    n.z = pP->c;
    D3DXVec3Subtract(&dir, pV2, pV1);
    FLOAT denom = D3DXVec3Dot(&n, &dir);
    if (denom == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        return NULL;
    }
    FLOAT t = -(D3DXVec3Dot(&n, pV1) + pP->d) / denom;
    pOut->x = pV1->x + t * dir.x;
    pOut->y = pV1->y + t * dir.y;
    pOut->z = pV1->z + t * dir.z;
    return pOut;
}

/* Note: D3DX9 expects pM to be the inverse-transpose of the transform matrix. */
WASM_EXPORT D3DXPLANE *D3DXPlaneTransform(D3DXPLANE *pOut, const D3DXPLANE *pP, const D3DXMATRIX *pM) {
    FLOAT a = pP->a, b = pP->b, c = pP->c, d = pP->d;
    pOut->a = a * pM->m[0][0] + b * pM->m[1][0] + c * pM->m[2][0] + d * pM->m[3][0];
    pOut->b = a * pM->m[0][1] + b * pM->m[1][1] + c * pM->m[2][1] + d * pM->m[3][1];
    pOut->c = a * pM->m[0][2] + b * pM->m[1][2] + c * pM->m[2][2] + d * pM->m[3][2];
    pOut->d = a * pM->m[0][3] + b * pM->m[1][3] + c * pM->m[2][3] + d * pM->m[3][3];
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixShadow(D3DXMATRIX *pOut, const D3DXVECTOR4 *pLight, const D3DXPLANE *pPlane) {
    D3DXPLANE p;
    D3DXPlaneNormalize(&p, pPlane);
    FLOAT dot = D3DXPlaneDot(&p, pLight);
    pOut->m[0][0] = dot - p.a * pLight->x;
    pOut->m[0][1] =     - p.a * pLight->y;
    pOut->m[0][2] =     - p.a * pLight->z;
    pOut->m[0][3] =     - p.a * pLight->w;

    pOut->m[1][0] =     - p.b * pLight->x;
    pOut->m[1][1] = dot - p.b * pLight->y;
    pOut->m[1][2] =     - p.b * pLight->z;
    pOut->m[1][3] =     - p.b * pLight->w;

    pOut->m[2][0] =     - p.c * pLight->x;
    pOut->m[2][1] =     - p.c * pLight->y;
    pOut->m[2][2] = dot - p.c * pLight->z;
    pOut->m[2][3] =     - p.c * pLight->w;

    pOut->m[3][0] =     - p.d * pLight->x;
    pOut->m[3][1] =     - p.d * pLight->y;
    pOut->m[3][2] =     - p.d * pLight->z;
    pOut->m[3][3] = dot - p.d * pLight->w;
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixReflect(D3DXMATRIX *pOut, const D3DXPLANE *pPlane) {
    D3DXPLANE p;
    D3DXPlaneNormalize(&p, pPlane);
    pOut->m[0][0] = -2.0f * p.a * p.a + 1.0f;
    pOut->m[0][1] = -2.0f * p.a * p.b;
    pOut->m[0][2] = -2.0f * p.a * p.c;
    pOut->m[0][3] = 0.0f;

    pOut->m[1][0] = -2.0f * p.b * p.a;
    pOut->m[1][1] = -2.0f * p.b * p.b + 1.0f;
    pOut->m[1][2] = -2.0f * p.b * p.c;
    pOut->m[1][3] = 0.0f;

    pOut->m[2][0] = -2.0f * p.c * p.a;
    pOut->m[2][1] = -2.0f * p.c * p.b;
    pOut->m[2][2] = -2.0f * p.c * p.c + 1.0f;
    pOut->m[2][3] = 0.0f;

    pOut->m[3][0] = -2.0f * p.d * p.a;
    pOut->m[3][1] = -2.0f * p.d * p.b;
    pOut->m[3][2] = -2.0f * p.d * p.c;
    pOut->m[3][3] = 1.0f;
    return pOut;
}

/* ---- D3DXQuaternion ---- */

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionIdentity(D3DXQUATERNION *pOut) {
    pOut->x = 0.0f;
    pOut->y = 0.0f;
    pOut->z = 0.0f;
    pOut->w = 1.0f;
    return pOut;
}

WASM_EXPORT BOOL D3DXQuaternionIsIdentity(const D3DXQUATERNION *pQ) {
    return (pQ->x == 0.0f && pQ->y == 0.0f && pQ->z == 0.0f && pQ->w == 1.0f) ? TRUE : FALSE;
}

WASM_EXPORT FLOAT D3DXQuaternionLengthSq(const D3DXQUATERNION *pQ) {
    return pQ->x * pQ->x + pQ->y * pQ->y + pQ->z * pQ->z + pQ->w * pQ->w;
}

WASM_EXPORT FLOAT D3DXQuaternionLength(const D3DXQUATERNION *pQ) {
    return f_sqrt(D3DXQuaternionLengthSq(pQ));
}

WASM_EXPORT FLOAT D3DXQuaternionDot(const D3DXQUATERNION *pQ1, const D3DXQUATERNION *pQ2) {
    return pQ1->x * pQ2->x + pQ1->y * pQ2->y + pQ1->z * pQ2->z + pQ1->w * pQ2->w;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionConjugate(D3DXQUATERNION *pOut, const D3DXQUATERNION *pQ) {
    pOut->x = -pQ->x;
    pOut->y = -pQ->y;
    pOut->z = -pQ->z;
    pOut->w =  pQ->w;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionNormalize(D3DXQUATERNION *pOut, const D3DXQUATERNION *pQ) {
    FLOAT norm = D3DXQuaternionLength(pQ);
    if (norm == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        pOut->w = 0.0f;
    } else {
        FLOAT inv = 1.0f / norm;
        pOut->x = pQ->x * inv;
        pOut->y = pQ->y * inv;
        pOut->z = pQ->z * inv;
        pOut->w = pQ->w * inv;
    }
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionInverse(D3DXQUATERNION *pOut, const D3DXQUATERNION *pQ) {
    FLOAT normSq = D3DXQuaternionLengthSq(pQ);
    if (normSq == 0.0f) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        pOut->w = 0.0f;
    } else {
        FLOAT inv = 1.0f / normSq;
        pOut->x = -pQ->x * inv;
        pOut->y = -pQ->y * inv;
        pOut->z = -pQ->z * inv;
        pOut->w =  pQ->w * inv;
    }
    return pOut;
}

/*
 * D3DX9 quaternion multiplication matches row-vector matrix composition:
 *   Matrix(Multiply(Q1, Q2)) == Matrix(Q1) * Matrix(Q2)
 * representing rotation Q1 followed by Q2.
 */
WASM_EXPORT D3DXQUATERNION *D3DXQuaternionMultiply(D3DXQUATERNION *pOut,
                                                   const D3DXQUATERNION *pQ1,
                                                   const D3DXQUATERNION *pQ2) {
    FLOAT x = pQ2->w * pQ1->x + pQ2->x * pQ1->w + pQ2->y * pQ1->z - pQ2->z * pQ1->y;
    FLOAT y = pQ2->w * pQ1->y - pQ2->x * pQ1->z + pQ2->y * pQ1->w + pQ2->z * pQ1->x;
    FLOAT z = pQ2->w * pQ1->z + pQ2->x * pQ1->y - pQ2->y * pQ1->x + pQ2->z * pQ1->w;
    FLOAT w = pQ2->w * pQ1->w - pQ2->x * pQ1->x - pQ2->y * pQ1->y - pQ2->z * pQ1->z;
    pOut->x = x;
    pOut->y = y;
    pOut->z = z;
    pOut->w = w;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionRotationAxis(D3DXQUATERNION *pOut,
                                                       const D3DXVECTOR3 *pV, FLOAT angle) {
    D3DXVECTOR3 v;
    D3DXVec3Normalize(&v, pV);
    FLOAT s, c;
    f_sincos(angle * 0.5f, &s, &c);
    pOut->x = v.x * s;
    pOut->y = v.y * s;
    pOut->z = v.z * s;
    pOut->w = c;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionRotationYawPitchRoll(D3DXQUATERNION *pOut,
                                                               FLOAT yaw, FLOAT pitch, FLOAT roll) {
    FLOAT sy, cy, sp, cp, sr, cr;
    f_sincos(yaw * 0.5f, &sy, &cy);
    f_sincos(pitch * 0.5f, &sp, &cp);
    f_sincos(roll * 0.5f, &sr, &cr);
    /* Matches D3DXMatrixRotationYawPitchRoll = Rz(roll) * Rx(pitch) * Ry(yaw). */
    pOut->x = cy * sp * cr + sy * cp * sr;
    pOut->y = sy * cp * cr - cy * sp * sr;
    pOut->z = cy * cp * sr - sy * sp * cr;
    pOut->w = cy * cp * cr + sy * sp * sr;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionRotationMatrix(D3DXQUATERNION *pOut, const D3DXMATRIX *pM) {
    FLOAT trace = pM->m[0][0] + pM->m[1][1] + pM->m[2][2];
    if (trace > 0.0f) {
        FLOAT s = f_sqrt(trace + 1.0f);
        FLOAT inv = 0.5f / s;
        pOut->w = 0.5f * s;
        pOut->x = (pM->m[1][2] - pM->m[2][1]) * inv;
        pOut->y = (pM->m[2][0] - pM->m[0][2]) * inv;
        pOut->z = (pM->m[0][1] - pM->m[1][0]) * inv;
    } else if (pM->m[0][0] > pM->m[1][1] && pM->m[0][0] > pM->m[2][2]) {
        FLOAT s = f_sqrt(1.0f + pM->m[0][0] - pM->m[1][1] - pM->m[2][2]);
        FLOAT inv = 0.5f / s;
        pOut->x = 0.5f * s;
        pOut->y = (pM->m[0][1] + pM->m[1][0]) * inv;
        pOut->z = (pM->m[0][2] + pM->m[2][0]) * inv;
        pOut->w = (pM->m[1][2] - pM->m[2][1]) * inv;
    } else if (pM->m[1][1] > pM->m[2][2]) {
        FLOAT s = f_sqrt(1.0f + pM->m[1][1] - pM->m[0][0] - pM->m[2][2]);
        FLOAT inv = 0.5f / s;
        pOut->y = 0.5f * s;
        pOut->x = (pM->m[0][1] + pM->m[1][0]) * inv;
        pOut->z = (pM->m[1][2] + pM->m[2][1]) * inv;
        pOut->w = (pM->m[2][0] - pM->m[0][2]) * inv;
    } else {
        FLOAT s = f_sqrt(1.0f + pM->m[2][2] - pM->m[0][0] - pM->m[1][1]);
        FLOAT inv = 0.5f / s;
        pOut->z = 0.5f * s;
        pOut->x = (pM->m[0][2] + pM->m[2][0]) * inv;
        pOut->y = (pM->m[1][2] + pM->m[2][1]) * inv;
        pOut->w = (pM->m[0][1] - pM->m[1][0]) * inv;
    }
    return pOut;
}

WASM_EXPORT void D3DXQuaternionToAxisAngle(const D3DXQUATERNION *pQ, D3DXVECTOR3 *pAxis, FLOAT *pAngle) {
    FLOAT norm = D3DXQuaternionLength(pQ);
    FLOAT w = (norm > 0.0f) ? f_clamp(pQ->w / norm, -1.0f, 1.0f) : 1.0f;
    if (pAxis != NULL) {
        pAxis->x = pQ->x;
        pAxis->y = pQ->y;
        pAxis->z = pQ->z;
    }
    if (pAngle != NULL) {
        *pAngle = 2.0f * f_acos(w);
    }
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionSlerp(D3DXQUATERNION *pOut,
                                                const D3DXQUATERNION *pQ1,
                                                const D3DXQUATERNION *pQ2, FLOAT t) {
    FLOAT dot = D3DXQuaternionDot(pQ1, pQ2);
    FLOAT sign = 1.0f;
    if (dot < 0.0f) {
        dot = -dot;
        sign = -1.0f;
    }
    FLOAT s1, s2;
    if (dot > 0.9995f) {
        s1 = 1.0f - t;
        s2 = t * sign;
    } else {
        FLOAT theta = f_acos(f_clamp(dot, -1.0f, 1.0f));
        FLOAT sinTheta = f_sin(theta);
        if (f_abs(sinTheta) < D3DX_ZERO_TOL) {
            s1 = 1.0f - t;
            s2 = t * sign;
        } else {
            FLOAT inv = 1.0f / sinTheta;
            s1 = f_sin((1.0f - t) * theta) * inv;
            s2 = f_sin(t * theta) * inv * sign;
        }
    }
    pOut->x = s1 * pQ1->x + s2 * pQ2->x;
    pOut->y = s1 * pQ1->y + s2 * pQ2->y;
    pOut->z = s1 * pQ1->z + s2 * pQ2->z;
    pOut->w = s1 * pQ1->w + s2 * pQ2->w;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionLn(D3DXQUATERNION *pOut, const D3DXQUATERNION *pQ) {
    D3DXQUATERNION q;
    D3DXQuaternionNormalize(&q, pQ);
    FLOAT vnorm = f_sqrt(q.x * q.x + q.y * q.y + q.z * q.z);
    if (vnorm < D3DX_ZERO_TOL) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        pOut->w = 0.0f;
        return pOut;
    }
    FLOAT theta = f_acos(f_clamp(q.w, -1.0f, 1.0f));
    FLOAT scale = theta / vnorm;
    pOut->x = q.x * scale;
    pOut->y = q.y * scale;
    pOut->z = q.z * scale;
    pOut->w = 0.0f;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionExp(D3DXQUATERNION *pOut, const D3DXQUATERNION *pQ) {
    FLOAT norm = f_sqrt(pQ->x * pQ->x + pQ->y * pQ->y + pQ->z * pQ->z);
    if (norm < D3DX_ZERO_TOL) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        pOut->w = 1.0f;
        return pOut;
    }
    FLOAT s, c;
    f_sincos(norm, &s, &c);
    FLOAT scale = s / norm;
    pOut->x = pQ->x * scale;
    pOut->y = pQ->y * scale;
    pOut->z = pQ->z * scale;
    pOut->w = c;
    return pOut;
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionBaryCentric(D3DXQUATERNION *pOut,
                                                      const D3DXQUATERNION *pQ1,
                                                      const D3DXQUATERNION *pQ2,
                                                      const D3DXQUATERNION *pQ3,
                                                      FLOAT f, FLOAT g) {
    D3DXQUATERNION t1, t2;
    FLOAT sum = f + g;
    if (sum == 0.0f) {
        *pOut = *pQ1;
        return pOut;
    }
    D3DXQuaternionSlerp(&t1, pQ1, pQ2, sum);
    D3DXQuaternionSlerp(&t2, pQ1, pQ3, sum);
    return D3DXQuaternionSlerp(pOut, &t1, &t2, g / sum);
}

WASM_EXPORT D3DXQUATERNION *D3DXQuaternionSquad(D3DXQUATERNION *pOut,
                                                const D3DXQUATERNION *pQ1,
                                                const D3DXQUATERNION *pA,
                                                const D3DXQUATERNION *pB,
                                                const D3DXQUATERNION *pC,
                                                FLOAT t) {
    D3DXQUATERNION t1, t2;
    D3DXQuaternionSlerp(&t1, pQ1, pC, t);
    D3DXQuaternionSlerp(&t2, pA, pB, t);
    return D3DXQuaternionSlerp(pOut, &t1, &t2, 2.0f * t * (1.0f - t));
}

/* ---- D3DXMatrix composite transforms ---- */

WASM_EXPORT D3DXMATRIX *D3DXMatrixAffineTransformation(D3DXMATRIX *pOut,
                                                       FLOAT scaling,
                                                       const D3DXVECTOR3 *pRotationCenter,
                                                       const D3DXQUATERNION *pRotation,
                                                       const D3DXVECTOR3 *pTranslation) {
    D3DXMATRIX m, ms, mr, mt;
    D3DXMatrixScaling(&ms, scaling, scaling, scaling);
    D3DXMatrixIdentity(&m);
    if (pRotationCenter != NULL) {
        D3DXMatrixTranslation(&mt, -pRotationCenter->x, -pRotationCenter->y, -pRotationCenter->z);
        D3DXMatrixMultiply(&m, &ms, &mt);
    } else {
        mat4_copy(&m, &ms);
    }
    if (pRotation != NULL) {
        D3DXMatrixRotationQuaternion(&mr, pRotation);
        D3DXMatrixMultiply(&m, &m, &mr);
    }
    if (pRotationCenter != NULL) {
        D3DXMatrixTranslation(&mt, pRotationCenter->x, pRotationCenter->y, pRotationCenter->z);
        D3DXMatrixMultiply(&m, &m, &mt);
    }
    if (pTranslation != NULL) {
        m.m[3][0] += pTranslation->x;
        m.m[3][1] += pTranslation->y;
        m.m[3][2] += pTranslation->z;
    }
    mat4_copy(pOut, &m);
    return pOut;
}

WASM_EXPORT D3DXMATRIX *D3DXMatrixTransformation(D3DXMATRIX *pOut,
                                                 const D3DXVECTOR3 *pScalingCenter,
                                                 const D3DXQUATERNION *pScalingRotation,
                                                 const D3DXVECTOR3 *pScaling,
                                                 const D3DXVECTOR3 *pRotationCenter,
                                                 const D3DXQUATERNION *pRotation,
                                                 const D3DXVECTOR3 *pTranslation) {
    D3DXMATRIX m, t, sr, sri, sc, r;
    D3DXMatrixIdentity(&m);
    if (pScalingCenter != NULL) {
        D3DXMatrixTranslation(&t, -pScalingCenter->x, -pScalingCenter->y, -pScalingCenter->z);
        D3DXMatrixMultiply(&m, &m, &t);
    }
    if (pScalingRotation != NULL) {
        D3DXMatrixRotationQuaternion(&sr, pScalingRotation);
        D3DXMatrixTranspose(&sri, &sr);
        D3DXMatrixMultiply(&m, &m, &sri);
    }
    if (pScaling != NULL) {
        D3DXMatrixScaling(&sc, pScaling->x, pScaling->y, pScaling->z);
        D3DXMatrixMultiply(&m, &m, &sc);
    }
    if (pScalingRotation != NULL) {
        D3DXMatrixMultiply(&m, &m, &sr);
    }
    if (pScalingCenter != NULL) {
        D3DXMatrixTranslation(&t, pScalingCenter->x, pScalingCenter->y, pScalingCenter->z);
        D3DXMatrixMultiply(&m, &m, &t);
    }
    if (pRotationCenter != NULL) {
        D3DXMatrixTranslation(&t, -pRotationCenter->x, -pRotationCenter->y, -pRotationCenter->z);
        D3DXMatrixMultiply(&m, &m, &t);
    }
    if (pRotation != NULL) {
        D3DXMatrixRotationQuaternion(&r, pRotation);
        D3DXMatrixMultiply(&m, &m, &r);
    }
    if (pRotationCenter != NULL) {
        D3DXMatrixTranslation(&t, pRotationCenter->x, pRotationCenter->y, pRotationCenter->z);
        D3DXMatrixMultiply(&m, &m, &t);
    }
    if (pTranslation != NULL) {
        m.m[3][0] += pTranslation->x;
        m.m[3][1] += pTranslation->y;
        m.m[3][2] += pTranslation->z;
    }
    mat4_copy(pOut, &m);
    return pOut;
}

WASM_EXPORT BOOL D3DXMatrixDecompose(D3DXVECTOR3 *pOutScale, D3DXQUATERNION *pOutRotation,
                                     D3DXVECTOR3 *pOutTranslation, const D3DXMATRIX *pM) {
    D3DXVECTOR3 r0, r1, r2;
    r0.x = pM->m[0][0]; r0.y = pM->m[0][1]; r0.z = pM->m[0][2];
    r1.x = pM->m[1][0]; r1.y = pM->m[1][1]; r1.z = pM->m[1][2];
    r2.x = pM->m[2][0]; r2.y = pM->m[2][1]; r2.z = pM->m[2][2];

    FLOAT sx = D3DXVec3Length(&r0);
    FLOAT sy = D3DXVec3Length(&r1);
    FLOAT sz = D3DXVec3Length(&r2);
    if (sx < D3DX_EPSILON_F || sy < D3DX_EPSILON_F || sz < D3DX_EPSILON_F) {
        return FALSE;
    }

    if (pOutTranslation != NULL) {
        pOutTranslation->x = pM->m[3][0];
        pOutTranslation->y = pM->m[3][1];
        pOutTranslation->z = pM->m[3][2];
    }

    D3DXMATRIX rot;
    D3DXMatrixIdentity(&rot);
    rot.m[0][0] = r0.x / sx; rot.m[0][1] = r0.y / sx; rot.m[0][2] = r0.z / sx;
    rot.m[1][0] = r1.x / sy; rot.m[1][1] = r1.y / sy; rot.m[1][2] = r1.z / sy;
    rot.m[2][0] = r2.x / sz; rot.m[2][1] = r2.y / sz; rot.m[2][2] = r2.z / sz;

    if (D3DXMatrixDeterminant(&rot) < 0.0f) {
        sx = -sx;
        rot.m[0][0] = -rot.m[0][0];
        rot.m[0][1] = -rot.m[0][1];
        rot.m[0][2] = -rot.m[0][2];
    }

    if (pOutScale != NULL) {
        pOutScale->x = sx;
        pOutScale->y = sy;
        pOutScale->z = sz;
    }
    if (pOutRotation != NULL) {
        D3DXQuaternionRotationMatrix(pOutRotation, &rot);
    }
    return TRUE;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Project(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV,
                                         const D3DVIEWPORT9 *pViewport,
                                         const D3DXMATRIX *pProjection,
                                         const D3DXMATRIX *pView,
                                         const D3DXMATRIX *pWorld) {
    D3DXMATRIX wvp;
    D3DXMatrixIdentity(&wvp);
    if (pWorld != NULL)      D3DXMatrixMultiply(&wvp, &wvp, pWorld);
    if (pView != NULL)       D3DXMatrixMultiply(&wvp, &wvp, pView);
    if (pProjection != NULL) D3DXMatrixMultiply(&wvp, &wvp, pProjection);

    D3DXVECTOR3 ndc;
    D3DXVec3TransformCoord(&ndc, pV, &wvp);
    pOut->x = (FLOAT)pViewport->X + (1.0f + ndc.x) * (FLOAT)pViewport->Width * 0.5f;
    pOut->y = (FLOAT)pViewport->Y + (1.0f - ndc.y) * (FLOAT)pViewport->Height * 0.5f;
    pOut->z = pViewport->MinZ + ndc.z * (pViewport->MaxZ - pViewport->MinZ);
    return pOut;
}

WASM_EXPORT D3DXVECTOR3 *D3DXVec3Unproject(D3DXVECTOR3 *pOut, const D3DXVECTOR3 *pV,
                                           const D3DVIEWPORT9 *pViewport,
                                           const D3DXMATRIX *pProjection,
                                           const D3DXMATRIX *pView,
                                           const D3DXMATRIX *pWorld) {
    D3DXMATRIX wvp, inv;
    D3DXMatrixIdentity(&wvp);
    if (pWorld != NULL)      D3DXMatrixMultiply(&wvp, &wvp, pWorld);
    if (pView != NULL)       D3DXMatrixMultiply(&wvp, &wvp, pView);
    if (pProjection != NULL) D3DXMatrixMultiply(&wvp, &wvp, pProjection);
    if (D3DXMatrixInverse(&inv, NULL, &wvp) == NULL) {
        pOut->x = 0.0f;
        pOut->y = 0.0f;
        pOut->z = 0.0f;
        return pOut;
    }

    D3DXVECTOR3 ndc;
    ndc.x = (pV->x - (FLOAT)pViewport->X) / (FLOAT)pViewport->Width * 2.0f - 1.0f;
    ndc.y = 1.0f - (pV->y - (FLOAT)pViewport->Y) / (FLOAT)pViewport->Height * 2.0f;
    ndc.z = (pV->z - pViewport->MinZ) / (pViewport->MaxZ - pViewport->MinZ);
    return D3DXVec3TransformCoord(pOut, &ndc, &inv);
}

/* ---- D3DXColor ---- */

WASM_EXPORT D3DXCOLOR *D3DXColorNegative(D3DXCOLOR *pOut, const D3DXCOLOR *pC) {
    pOut->r = 1.0f - pC->r;
    pOut->g = 1.0f - pC->g;
    pOut->b = 1.0f - pC->b;
    pOut->a = pC->a;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorAdd(D3DXCOLOR *pOut, const D3DXCOLOR *pC1, const D3DXCOLOR *pC2) {
    pOut->r = pC1->r + pC2->r;
    pOut->g = pC1->g + pC2->g;
    pOut->b = pC1->b + pC2->b;
    pOut->a = pC1->a + pC2->a;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorSubtract(D3DXCOLOR *pOut, const D3DXCOLOR *pC1, const D3DXCOLOR *pC2) {
    pOut->r = pC1->r - pC2->r;
    pOut->g = pC1->g - pC2->g;
    pOut->b = pC1->b - pC2->b;
    pOut->a = pC1->a - pC2->a;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorScale(D3DXCOLOR *pOut, const D3DXCOLOR *pC, FLOAT s) {
    pOut->r = pC->r * s;
    pOut->g = pC->g * s;
    pOut->b = pC->b * s;
    pOut->a = pC->a * s;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorModulate(D3DXCOLOR *pOut, const D3DXCOLOR *pC1, const D3DXCOLOR *pC2) {
    pOut->r = pC1->r * pC2->r;
    pOut->g = pC1->g * pC2->g;
    pOut->b = pC1->b * pC2->b;
    pOut->a = pC1->a * pC2->a;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorLerp(D3DXCOLOR *pOut, const D3DXCOLOR *pC1, const D3DXCOLOR *pC2, FLOAT s) {
    pOut->r = pC1->r + s * (pC2->r - pC1->r);
    pOut->g = pC1->g + s * (pC2->g - pC1->g);
    pOut->b = pC1->b + s * (pC2->b - pC1->b);
    pOut->a = pC1->a + s * (pC2->a - pC1->a);
    return pOut;
}

/* Standard D3DX9 NTSC luminance weights: 0.2125*R + 0.7154*G + 0.0721*B. */
WASM_EXPORT D3DXCOLOR *D3DXColorAdjustSaturation(D3DXCOLOR *pOut, const D3DXCOLOR *pC, FLOAT s) {
    FLOAT grey = pC->r * 0.2125f + pC->g * 0.7154f + pC->b * 0.0721f;
    pOut->r = grey + s * (pC->r - grey);
    pOut->g = grey + s * (pC->g - grey);
    pOut->b = grey + s * (pC->b - grey);
    pOut->a = pC->a;
    return pOut;
}

WASM_EXPORT D3DXCOLOR *D3DXColorAdjustContrast(D3DXCOLOR *pOut, const D3DXCOLOR *pC, FLOAT c) {
    pOut->r = 0.5f + c * (pC->r - 0.5f);
    pOut->g = 0.5f + c * (pC->g - 0.5f);
    pOut->b = 0.5f + c * (pC->b - 0.5f);
    pOut->a = pC->a;
    return pOut;
}

/* Pack/unpack D3DCOLOR (ARGB 0xAARRGGBB) using BYTE parameters for wasm32 ABI safety. */
WASM_EXPORT DWORD d3dx9_color_pack_argb(BYTE a, BYTE r, BYTE g, BYTE b) {
    return ((DWORD)a << 24) | ((DWORD)r << 16) | ((DWORD)g << 8) | (DWORD)b;
}

WASM_EXPORT D3DXCOLOR *d3dx9_color_from_argb(D3DXCOLOR *pOut, DWORD argb) {
    const FLOAT inv = 1.0f / 255.0f;
    pOut->a = (FLOAT)((argb >> 24) & 0xFFu) * inv;
    pOut->r = (FLOAT)((argb >> 16) & 0xFFu) * inv;
    pOut->g = (FLOAT)((argb >>  8) & 0xFFu) * inv;
    pOut->b = (FLOAT)( argb        & 0xFFu) * inv;
    return pOut;
}

WASM_EXPORT DWORD d3dx9_color_to_argb(const D3DXCOLOR *pC) {
    BYTE a = (BYTE)(f_clamp(pC->a, 0.0f, 1.0f) * 255.0f + 0.5f);
    BYTE r = (BYTE)(f_clamp(pC->r, 0.0f, 1.0f) * 255.0f + 0.5f);
    BYTE g = (BYTE)(f_clamp(pC->g, 0.0f, 1.0f) * 255.0f + 0.5f);
    BYTE b = (BYTE)(f_clamp(pC->b, 0.0f, 1.0f) * 255.0f + 0.5f);
    return d3dx9_color_pack_argb(a, r, g, b);
}
