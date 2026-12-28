/*
 * Modern glu32.dll (GLU 1.3) core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - OpenGL Utility Library (GLU 1.3) SDK contract:
 *       NT5.1 /public/sdk/inc/gl/glu.h and /public/sdk/inc/gl/gl.h
 *       (GL/GLU error codes, string names, pixel formats/types,
 *        gluPerspective, gluOrtho2D, gluLookAt, gluPickMatrix,
 *        gluProject, gluUnProject, gluUnProject4, gluErrorString,
 *        gluErrorUnicodeStringEXT, gluGetString, gluCheckExtension,
 *        gluScaleImage, gluBuild2DMipmaps sizing).
 *   - NT5.1 GLU32 source overlap:
 *       /home/dev/src/NT5.1/Source/XPSP1/NT/multimedia/opengl/glu/
 *       libutil/project.c, libutil/error.c, libutil/registry.c,
 *       glu32/glu32.def, glu32/glu32.rc.
 *   - Repo overlapping contract:
 *       rust/crates/vibe-win/src/directx_legacy/d3d8_d3d10_glu.rs
 *       (Glu32::glu_perspective, glu_look_at, glu_ortho_2d,
 *        glu_project, glu_un_project, glu_build_2d_mipmaps).
 *
 * Zero imports, freestanding double math, no libm, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use uint8_t (BYTE).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  GLboolean;
typedef uint32_t GLenum;
typedef int32_t  GLint;
typedef int32_t  GLsizei;
typedef uint8_t  GLubyte;
typedef uint16_t GLushort;
typedef uint32_t GLuint;
typedef float    GLfloat;
typedef double   GLdouble;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- GL / GLU constants (NT5.1 gl.h / glu.h + GLU 1.3) ---- */

#define GL_FALSE                0u
#define GL_TRUE                 1u

#define GL_BYTE                 0x1400u
#define GL_UNSIGNED_BYTE        0x1401u
#define GL_SHORT                0x1402u
#define GL_UNSIGNED_SHORT       0x1403u
#define GL_INT                  0x1404u
#define GL_UNSIGNED_INT         0x1405u
#define GL_FLOAT                0x1406u

#define GL_NO_ERROR             0u
#define GL_INVALID_ENUM         0x0500u
#define GL_INVALID_VALUE        0x0501u
#define GL_INVALID_OPERATION    0x0502u
#define GL_STACK_OVERFLOW       0x0503u
#define GL_STACK_UNDERFLOW      0x0504u
#define GL_OUT_OF_MEMORY        0x0505u
#define GL_TABLE_TOO_LARGE      0x8031u

#define GL_COLOR_INDEX          0x1900u
#define GL_STENCIL_INDEX        0x1901u
#define GL_DEPTH_COMPONENT      0x1902u
#define GL_RED                  0x1903u
#define GL_GREEN                0x1904u
#define GL_BLUE                 0x1905u
#define GL_ALPHA                0x1906u
#define GL_RGB                  0x1907u
#define GL_RGBA                 0x1908u
#define GL_LUMINANCE            0x1909u
#define GL_LUMINANCE_ALPHA      0x190Au
#define GL_BGR_EXT              0x80E0u
#define GL_BGRA_EXT             0x80E1u

#define GLU_VERSION             100800u
#define GLU_EXTENSIONS          100801u

#define GLU_INVALID_ENUM        100900u
#define GLU_INVALID_VALUE       100901u
#define GLU_OUT_OF_MEMORY       100902u
#define GLU_INCOMPATIBLE_GL_VERSION 100903u

#define GLU_TESS_ERROR1         100151u
#define GLU_TESS_ERROR8         100158u
#define GLU_NURBS_ERROR1        100251u
#define GLU_NURBS_ERROR37       100287u

#define GLU_PI                  3.14159265358979323846
#define GLU_HALF_PI             1.57079632679489661923
#define GLU_TWO_PI              6.28318530717958647692
#define GLU_DEG_TO_RAD          0.0174532925199432957692369

/* Cody-Waite split of PI/2 for accurate trig range reduction. */
#define GLU_PI_2_HI             1.57079632673412561417
#define GLU_PI_2_MID            6.07710050630396597660e-11
#define GLU_PI_2_LO             2.02226624879595063154e-21

/* ---- Freestanding double math ---- */

static uint64_t glu_double_to_bits(double x)
{
    union {
        double d;
        uint64_t u;
    } v;
    v.d = x;
    return v.u;
}

static double glu_bits_to_double(uint64_t u)
{
    union {
        double d;
        uint64_t u;
    } v;
    v.u = u;
    return v.d;
}

static int glu_is_nan(double x)
{
    uint64_t b = glu_double_to_bits(x);
    return ((b & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL) &&
           ((b & 0x000FFFFFFFFFFFFFULL) != 0ULL);
}

static int glu_is_inf(double x)
{
    uint64_t b = glu_double_to_bits(x);
    return (b & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL;
}

static double glu_fabs(double x)
{
    return glu_bits_to_double(glu_double_to_bits(x) & 0x7FFFFFFFFFFFFFFFULL);
}

static double glu_floor(double x)
{
    if (glu_is_nan(x) || glu_is_inf(x) || x == 0.0) {
        return x;
    }
    if (x >= 4503599627370496.0 || x <= -4503599627370496.0) {
        return x;
    }
    int64_t i = (int64_t)x;
    double d = (double)i;
    if (d > x) {
        d -= 1.0;
    }
    return d;
}

static double glu_sqrt(double x)
{
    if (x < 0.0) {
        return glu_bits_to_double(0x7FF8000000000000ULL);
    }
    if (x == 0.0 || glu_is_nan(x) || glu_is_inf(x)) {
        return x;
    }

    uint64_t b = glu_double_to_bits(x);
    /* Initial estimate by halving the biased exponent. */
    uint64_t exp = (b >> 52) & 0x7FFULL;
    uint64_t mant = b & 0x000FFFFFFFFFFFFFULL;
    if (exp == 0ULL) {
        /* Subnormal: normalize by scaling up by 2^52. */
        double scaled = x * 4503599627370496.0;
        return glu_sqrt(scaled) * (1.0 / 67108864.0);
    }
    int64_t e = (int64_t)exp - 1023;
    int64_t half_e = e >= 0 ? (e / 2) : ((e - 1) / 2);
    double g = glu_bits_to_double(((uint64_t)(half_e + 1023) << 52) | (mant >> 1));

    /* 6 Newton-Raphson iterations achieve full 53-bit precision. */
    for (int i = 0; i < 6; i++) {
        g = 0.5 * (g + x / g);
    }
    return g;
}

static double glu_sin_poly(double r)
{
    double r2 = r * r;
    double p = 1.0 / 6227020800.0;              /* 1/13! */
    p = (-1.0 / 39916800.0) + r2 * p;           /* -1/11! */
    p = (1.0 / 362880.0) + r2 * p;              /* 1/9! */
    p = (-1.0 / 5040.0) + r2 * p;               /* -1/7! */
    p = (1.0 / 120.0) + r2 * p;                 /* 1/5! */
    p = (-1.0 / 6.0) + r2 * p;                  /* -1/3! */
    return r + r * r2 * p;
}

static double glu_cos_poly(double r)
{
    double r2 = r * r;
    double p = 1.0 / 479001600.0;               /* 1/12! */
    p = (-1.0 / 3628800.0) + r2 * p;            /* -1/10! */
    p = (1.0 / 40320.0) + r2 * p;               /* 1/8! */
    p = (-1.0 / 720.0) + r2 * p;                /* -1/6! */
    p = (1.0 / 24.0) + r2 * p;                  /* 1/4! */
    p = -0.5 + r2 * p;                          /* -1/2! */
    return 1.0 + r2 * p;
}

static void glu_sincos(double x, double *out_sin, double *out_cos)
{
    if (glu_is_nan(x) || glu_is_inf(x)) {
        double nan = glu_bits_to_double(0x7FF8000000000000ULL);
        *out_sin = nan;
        *out_cos = nan;
        return;
    }

    double k_real = glu_floor(x / GLU_HALF_PI + 0.5);
    double r = (x - k_real * GLU_PI_2_HI)
               - k_real * GLU_PI_2_MID
               - k_real * GLU_PI_2_LO;

    int quad = ((int)((int64_t)k_real)) & 3;
    double s = glu_sin_poly(r);
    double c = glu_cos_poly(r);

    switch (quad) {
        case 0: *out_sin =  s; *out_cos =  c; break;
        case 1: *out_sin =  c; *out_cos = -s; break;
        case 2: *out_sin = -s; *out_cos = -c; break;
        default: *out_sin = -c; *out_cos =  s; break;
    }
}

/* ---- Column-major 4x4 matrix helpers (m[col * 4 + row]) ---- */

static void glu_make_identity_d(double m[16])
{
    for (int i = 0; i < 16; i++) {
        m[i] = 0.0;
    }
    m[0] = 1.0;
    m[5] = 1.0;
    m[10] = 1.0;
    m[15] = 1.0;
}

static void glu_copy_mat_d(double dst[16], const double src[16])
{
    for (int i = 0; i < 16; i++) {
        dst[i] = src[i];
    }
}

/* r = a * b in standard OpenGL column-major order. */
WASM_EXPORT void gluMultMatricesd(const double a[16], const double b[16], double r[16])
{
    double tmp[16];
    for (int col = 0; col < 4; col++) {
        for (int row = 0; row < 4; row++) {
            double sum = 0.0;
            for (int k = 0; k < 4; k++) {
                sum += a[k * 4 + row] * b[col * 4 + k];
            }
            tmp[col * 4 + row] = sum;
        }
    }
    glu_copy_mat_d(r, tmp);
}

WASM_EXPORT void gluMultMatrixVecd(const double m[16], const double in[4], double out[4])
{
    double t[4];
    for (int row = 0; row < 4; row++) {
        t[row] = m[0 * 4 + row] * in[0]
               + m[1 * 4 + row] * in[1]
               + m[2 * 4 + row] * in[2]
               + m[3 * 4 + row] * in[3];
    }
    out[0] = t[0];
    out[1] = t[1];
    out[2] = t[2];
    out[3] = t[3];
}

/*
 * Full 4x4 cofactor/adjugate inverse for column-major matrices.
 * Returns GL_TRUE (1) on success or GL_FALSE (0) if singular.
 */
WASM_EXPORT GLint gluInvertMatrixd(const double src[16], double inverse[16])
{
    double inv[16];

    inv[0] = src[5]  * src[10] * src[15] -
             src[5]  * src[11] * src[14] -
             src[9]  * src[6]  * src[15] +
             src[9]  * src[7]  * src[14] +
             src[13] * src[6]  * src[11] -
             src[13] * src[7]  * src[10];

    inv[4] = -src[4]  * src[10] * src[15] +
              src[4]  * src[11] * src[14] +
              src[8]  * src[6]  * src[15] -
              src[8]  * src[7]  * src[14] -
              src[12] * src[6]  * src[11] +
              src[12] * src[7]  * src[10];

    inv[8] = src[4]  * src[9] * src[15] -
             src[4]  * src[11] * src[13] -
             src[8]  * src[5] * src[15] +
             src[8]  * src[7] * src[13] +
             src[12] * src[5] * src[11] -
             src[12] * src[7] * src[9];

    inv[12] = -src[4]  * src[9] * src[14] +
               src[4]  * src[10] * src[13] +
               src[8]  * src[5] * src[14] -
               src[8]  * src[6] * src[13] -
               src[12] * src[5] * src[10] +
               src[12] * src[6] * src[9];

    inv[1] = -src[1]  * src[10] * src[15] +
              src[1]  * src[11] * src[14] +
              src[9]  * src[2]  * src[15] -
              src[9]  * src[3]  * src[14] -
              src[13] * src[2]  * src[11] +
              src[13] * src[3]  * src[10];

    inv[5] = src[0]  * src[10] * src[15] -
             src[0]  * src[11] * src[14] -
             src[8]  * src[2]  * src[15] +
             src[8]  * src[3]  * src[14] +
             src[12] * src[2]  * src[11] -
             src[12] * src[3]  * src[10];

    inv[9] = -src[0]  * src[9] * src[15] +
              src[0]  * src[11] * src[13] +
              src[8]  * src[1] * src[15] -
              src[8]  * src[3] * src[13] -
              src[12] * src[1] * src[11] +
              src[12] * src[3] * src[9];

    inv[13] = src[0]  * src[9] * src[14] -
              src[0]  * src[10] * src[13] -
              src[8]  * src[1] * src[14] +
              src[8]  * src[2] * src[13] +
              src[12] * src[1] * src[10] -
              src[12] * src[2] * src[9];

    inv[2] = src[1]  * src[6] * src[15] -
             src[1]  * src[7] * src[14] -
             src[5]  * src[2] * src[15] +
             src[5]  * src[3] * src[14] +
             src[13] * src[2] * src[7] -
             src[13] * src[3] * src[6];

    inv[6] = -src[0]  * src[6] * src[15] +
              src[0]  * src[7] * src[14] +
              src[4]  * src[2] * src[15] -
              src[4]  * src[3] * src[14] -
              src[12] * src[2] * src[7] +
              src[12] * src[3] * src[6];

    inv[10] = src[0]  * src[5] * src[15] -
              src[0]  * src[7] * src[13] -
              src[4]  * src[1] * src[15] +
              src[4]  * src[3] * src[13] +
              src[12] * src[1] * src[7] -
              src[12] * src[3] * src[5];

    inv[14] = -src[0]  * src[5] * src[14] +
               src[0]  * src[6] * src[13] +
               src[4]  * src[1] * src[14] -
               src[4]  * src[2] * src[13] -
               src[12] * src[1] * src[6] +
               src[12] * src[2] * src[5];

    inv[3] = -src[1] * src[6] * src[11] +
              src[1] * src[7] * src[10] +
              src[5] * src[2] * src[11] -
              src[5] * src[3] * src[10] -
              src[9] * src[2] * src[7] +
              src[9] * src[3] * src[6];

    inv[7] = src[0] * src[6] * src[11] -
             src[0] * src[7] * src[10] -
             src[4] * src[2] * src[11] +
             src[4] * src[3] * src[10] +
             src[8] * src[2] * src[7] -
             src[8] * src[3] * src[6];

    inv[11] = -src[0] * src[5] * src[11] +
               src[0] * src[7] * src[9] +
               src[4] * src[1] * src[11] -
               src[4] * src[3] * src[9] -
               src[8] * src[1] * src[7] +
               src[8] * src[3] * src[5];

    inv[15] = src[0] * src[5] * src[10] -
              src[0] * src[6] * src[9] -
              src[4] * src[1] * src[10] +
              src[4] * src[2] * src[9] +
              src[8] * src[1] * src[6] -
              src[8] * src[2] * src[5];

    double det = src[0] * inv[0] + src[1] * inv[4] + src[2] * inv[8] + src[3] * inv[12];
    if (glu_fabs(det) < 1e-15) {
        return (GLint)GL_FALSE;
    }

    double inv_det = 1.0 / det;
    for (int i = 0; i < 16; i++) {
        inverse[i] = inv[i] * inv_det;
    }
    return (GLint)GL_TRUE;
}

/* ---- Internal active matrix (standalone substitute for glMultMatrixd) ---- */

static double g_current_matrix[16] = {
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0
};

WASM_EXPORT void gluLoadIdentity(void)
{
    glu_make_identity_d(g_current_matrix);
}

WASM_EXPORT void gluGetCurrentMatrix(double out[16])
{
    if (!out) {
        return;
    }
    glu_copy_mat_d(out, g_current_matrix);
}

/* ---- Stateless matrix builders ---- */

WASM_EXPORT GLint gluPerspectiveMatrix(
    double fovy, double aspect, double zNear, double zFar, double out[16])
{
    if (!out) {
        return (GLint)GL_FALSE;
    }
    double deltaZ = zFar - zNear;
    if (fovy <= 0.0 || fovy >= 180.0 || aspect == 0.0 || deltaZ == 0.0) {
        return (GLint)GL_FALSE;
    }
    double radians = fovy * 0.5 * GLU_DEG_TO_RAD;
    double sine = 0.0, cosine = 1.0;
    glu_sincos(radians, &sine, &cosine);
    if (sine == 0.0) {
        return (GLint)GL_FALSE;
    }
    double cotangent = cosine / sine;

    glu_make_identity_d(out);
    out[0] = cotangent / aspect;
    out[5] = cotangent;
    out[10] = -(zFar + zNear) / deltaZ;
    out[11] = -1.0;
    out[14] = -2.0 * zNear * zFar / deltaZ;
    out[15] = 0.0;
    return (GLint)GL_TRUE;
}

WASM_EXPORT GLint gluOrtho2DMatrix(
    double left, double right, double bottom, double top, double out[16])
{
    if (!out) {
        return (GLint)GL_FALSE;
    }
    double dx = right - left;
    double dy = top - bottom;
    if (glu_fabs(dx) < 1e-15 || glu_fabs(dy) < 1e-15) {
        return (GLint)GL_FALSE;
    }
    glu_make_identity_d(out);
    out[0] = 2.0 / dx;
    out[5] = 2.0 / dy;
    out[10] = -1.0;
    out[12] = -(right + left) / dx;
    out[13] = -(top + bottom) / dy;
    return (GLint)GL_TRUE;
}

static int glu_normalize3(double v[3])
{
    double len = glu_sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (len < 1e-15) {
        return 0;
    }
    v[0] /= len;
    v[1] /= len;
    v[2] /= len;
    return 1;
}

static void glu_cross3(const double a[3], const double b[3], double r[3])
{
    r[0] = a[1] * b[2] - a[2] * b[1];
    r[1] = a[2] * b[0] - a[0] * b[2];
    r[2] = a[0] * b[1] - a[1] * b[0];
}

static double glu_dot3(const double a[3], const double b[3])
{
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

WASM_EXPORT GLint gluLookAtMatrix(
    double eyex, double eyey, double eyez,
    double centerx, double centery, double centerz,
    double upx, double upy, double upz,
    double out[16])
{
    if (!out) {
        return (GLint)GL_FALSE;
    }
    double forward[3] = { centerx - eyex, centery - eyey, centerz - eyez };
    double up[3] = { upx, upy, upz };
    double side[3];
    double eye[3] = { eyex, eyey, eyez };

    if (!glu_normalize3(forward)) {
        return (GLint)GL_FALSE;
    }
    glu_cross3(forward, up, side);
    if (!glu_normalize3(side)) {
        return (GLint)GL_FALSE;
    }
    glu_cross3(side, forward, up);

    /* Column-major: row 0 = side, row 1 = up, row 2 = -forward. */
    out[0]  = side[0];     out[1]  = up[0];     out[2]  = -forward[0]; out[3]  = 0.0;
    out[4]  = side[1];     out[5]  = up[1];     out[6]  = -forward[1]; out[7]  = 0.0;
    out[8]  = side[2];     out[9]  = up[2];     out[10] = -forward[2]; out[11] = 0.0;
    out[12] = -glu_dot3(side, eye);
    out[13] = -glu_dot3(up, eye);
    out[14] =  glu_dot3(forward, eye);
    out[15] = 1.0;
    return (GLint)GL_TRUE;
}

WASM_EXPORT GLint gluPickMatrixEx(
    double x, double y, double deltax, double deltay,
    const GLint viewport[4], double out[16])
{
    if (!out || !viewport || deltax <= 0.0 || deltay <= 0.0) {
        return (GLint)GL_FALSE;
    }
    double sx = (double)viewport[2] / deltax;
    double sy = (double)viewport[3] / deltay;
    double tx = ((double)viewport[2] - 2.0 * (x - (double)viewport[0])) / deltax;
    double ty = ((double)viewport[3] - 2.0 * (y - (double)viewport[1])) / deltay;

    glu_make_identity_d(out);
    out[0] = sx;
    out[5] = sy;
    out[12] = tx;
    out[13] = ty;
    return (GLint)GL_TRUE;
}

/* ---- Standard GLU matrix APIs (post-multiply g_current_matrix) ---- */

WASM_EXPORT void gluOrtho2D(double left, double right, double bottom, double top)
{
    double m[16];
    if (gluOrtho2DMatrix(left, right, bottom, top, m)) {
        gluMultMatricesd(g_current_matrix, m, g_current_matrix);
    }
}

WASM_EXPORT void gluPerspective(double fovy, double aspect, double zNear, double zFar)
{
    double m[16];
    if (gluPerspectiveMatrix(fovy, aspect, zNear, zFar, m)) {
        gluMultMatricesd(g_current_matrix, m, g_current_matrix);
    }
}

WASM_EXPORT void gluLookAt(
    double eyex, double eyey, double eyez,
    double centerx, double centery, double centerz,
    double upx, double upy, double upz)
{
    double m[16];
    if (gluLookAtMatrix(eyex, eyey, eyez, centerx, centery, centerz, upx, upy, upz, m)) {
        gluMultMatricesd(g_current_matrix, m, g_current_matrix);
    }
}

WASM_EXPORT void gluPickMatrix(
    double x, double y, double deltax, double deltay, const GLint viewport[4])
{
    double m[16];
    if (gluPickMatrixEx(x, y, deltax, deltay, viewport, m)) {
        gluMultMatricesd(g_current_matrix, m, g_current_matrix);
    }
}

/* ---- Projection / unprojection ---- */

WASM_EXPORT GLint gluProject(
    double objx, double objy, double objz,
    const double modelMatrix[16],
    const double projMatrix[16],
    const GLint viewport[4],
    double *winx, double *winy, double *winz)
{
    if (!modelMatrix || !projMatrix || !viewport || !winx || !winy || !winz) {
        return (GLint)GL_FALSE;
    }
    if (viewport[2] <= 0 || viewport[3] <= 0) {
        return (GLint)GL_FALSE;
    }

    double in[4] = { objx, objy, objz, 1.0 };
    double eye[4];
    double clip[4];

    gluMultMatrixVecd(modelMatrix, in, eye);
    gluMultMatrixVecd(projMatrix, eye, clip);
    if (glu_fabs(clip[3]) < 1e-15) {
        return (GLint)GL_FALSE;
    }

    double ndc_x = clip[0] / clip[3];
    double ndc_y = clip[1] / clip[3];
    double ndc_z = clip[2] / clip[3];

    *winx = (ndc_x * 0.5 + 0.5) * (double)viewport[2] + (double)viewport[0];
    *winy = (ndc_y * 0.5 + 0.5) * (double)viewport[3] + (double)viewport[1];
    *winz = ndc_z * 0.5 + 0.5;
    return (GLint)GL_TRUE;
}

WASM_EXPORT GLint gluUnProject(
    double winx, double winy, double winz,
    const double modelMatrix[16],
    const double projMatrix[16],
    const GLint viewport[4],
    double *objx, double *objy, double *objz)
{
    if (!modelMatrix || !projMatrix || !viewport || !objx || !objy || !objz) {
        return (GLint)GL_FALSE;
    }
    if (viewport[2] <= 0 || viewport[3] <= 0) {
        return (GLint)GL_FALSE;
    }

    double mvp[16];
    double inv[16];
    gluMultMatricesd(projMatrix, modelMatrix, mvp);
    if (!gluInvertMatrixd(mvp, inv)) {
        return (GLint)GL_FALSE;
    }

    double in[4];
    in[0] = (winx - (double)viewport[0]) * 2.0 / (double)viewport[2] - 1.0;
    in[1] = (winy - (double)viewport[1]) * 2.0 / (double)viewport[3] - 1.0;
    in[2] = winz * 2.0 - 1.0;
    in[3] = 1.0;

    double out[4];
    gluMultMatrixVecd(inv, in, out);
    if (glu_fabs(out[3]) < 1e-15) {
        return (GLint)GL_FALSE;
    }

    *objx = out[0] / out[3];
    *objy = out[1] / out[3];
    *objz = out[2] / out[3];
    return (GLint)GL_TRUE;
}

WASM_EXPORT GLint gluUnProject4(
    double winx, double winy, double winz, double clipw,
    const double modelMatrix[16],
    const double projMatrix[16],
    const GLint viewport[4],
    double nearVal, double farVal,
    double *objx, double *objy, double *objz, double *objw)
{
    if (!modelMatrix || !projMatrix || !viewport || !objx || !objy || !objz || !objw) {
        return (GLint)GL_FALSE;
    }
    if (viewport[2] <= 0 || viewport[3] <= 0 || glu_fabs(farVal - nearVal) < 1e-15) {
        return (GLint)GL_FALSE;
    }

    double mvp[16];
    double inv[16];
    gluMultMatricesd(projMatrix, modelMatrix, mvp);
    if (!gluInvertMatrixd(mvp, inv)) {
        return (GLint)GL_FALSE;
    }

    double in[4];
    in[0] = (winx - (double)viewport[0]) * 2.0 / (double)viewport[2] - 1.0;
    in[1] = (winy - (double)viewport[1]) * 2.0 / (double)viewport[3] - 1.0;
    in[2] = (winz - nearVal) * 2.0 / (farVal - nearVal) - 1.0;
    in[3] = clipw;

    double out[4];
    gluMultMatrixVecd(inv, in, out);
    if (glu_fabs(out[3]) < 1e-15) {
        return (GLint)GL_FALSE;
    }

    *objx = out[0];
    *objy = out[1];
    *objz = out[2];
    *objw = out[3];
    return (GLint)GL_TRUE;
}

/* ---- Error and version strings ---- */

static const char *const g_gl_errors[] = {
    "invalid enumerant",
    "invalid value",
    "invalid operation",
    "stack overflow",
    "stack underflow",
    "out of memory"
};

static const char *const g_glu_errors[] = {
    "invalid enumerant",
    "invalid value",
    "out of memory",
    "incompatible gl version"
};

static const char *const g_tess_errors[] = {
    "missing gluTessBeginPolygon",
    "missing gluTessBeginContour",
    "missing gluTessEndPolygon",
    "missing gluTessEndContour",
    "tessellation coordinate too large",
    "need combine callback",
    "",
    ""
};

static const char *const g_nurbs_errors[] = {
    "spline order un-supported",
    "too few knots",
    "valid knot range is empty",
    "decreasing knot sequence knot",
    "knot multiplicity greater than order of spline",
    "endcurve() must follow bgncurve()",
    "bgncurve() must precede endcurve()",
    "missing or extra geometric data",
    "can't draw pwlcurves",
    "missing or extra domain data",
    "missing or extra domain data",
    "endtrim() must precede endsurface()",
    "bgnsurface() must precede endsurface()",
    "curve of improper type passed as trim curve",
    "bgnsurface() must precede bgntrim()",
    "endtrim() must follow bgntrim()",
    "bgntrim() must precede endtrim()",
    "invalid or missing trim curve",
    "bgntrim() must precede pwlcurve()",
    "pwlcurve referenced twice",
    "pwlcurve and nurbscurve mixed",
    "improper usage of trim data type",
    "nurbscurve referenced twice",
    "nurbscurve and pwlcurve mixed",
    "nurbssurface referenced twice",
    "invalid property",
    "endsurface() must follow bgnsurface()",
    "intersecting or misoriented trim curves",
    "intersecting trim curves",
    "UNUSED",
    "unconnected trim curves",
    "unknown knot error",
    "negative vertex count encountered",
    "negative byte-stride encountered",
    "unknown type descriptor",
    "null control point reference",
    "duplicate point on pwlcurve"
};

static uint16_t g_unicode_error_buf[128];

WASM_EXPORT const GLubyte *gluErrorString(GLenum errorCode)
{
    if (errorCode == GL_NO_ERROR) {
        return (const GLubyte *)"no error";
    }
    if (errorCode >= GL_INVALID_ENUM && errorCode <= GL_OUT_OF_MEMORY) {
        return (const GLubyte *)g_gl_errors[errorCode - GL_INVALID_ENUM];
    }
    if (errorCode == GL_TABLE_TOO_LARGE) {
        return (const GLubyte *)"table too large";
    }
    if (errorCode >= GLU_INVALID_ENUM && errorCode <= GLU_INCOMPATIBLE_GL_VERSION) {
        return (const GLubyte *)g_glu_errors[errorCode - GLU_INVALID_ENUM];
    }
    if (errorCode >= GLU_TESS_ERROR1 && errorCode <= GLU_TESS_ERROR8) {
        return (const GLubyte *)g_tess_errors[errorCode - GLU_TESS_ERROR1];
    }
    if (errorCode >= GLU_NURBS_ERROR1 && errorCode <= GLU_NURBS_ERROR37) {
        return (const GLubyte *)g_nurbs_errors[errorCode - GLU_NURBS_ERROR1];
    }
    return NULL;
}

WASM_EXPORT const GLushort *gluErrorUnicodeStringEXT(GLenum errorCode)
{
    const GLubyte *ascii = gluErrorString(errorCode);
    if (!ascii) {
        return NULL;
    }
    size_t i = 0;
    while (ascii[i] != 0 && i < (sizeof(g_unicode_error_buf) / sizeof(g_unicode_error_buf[0]) - 1)) {
        g_unicode_error_buf[i] = (GLushort)ascii[i];
        i++;
    }
    g_unicode_error_buf[i] = 0;
    return g_unicode_error_buf;
}

WASM_EXPORT const GLubyte *gluGetString(GLenum name)
{
    if (name == GLU_VERSION) {
        return (const GLubyte *)"1.3";
    }
    if (name == GLU_EXTENSIONS) {
        return (const GLubyte *)"GLU_EXT_nurbs_tessellator GLU_EXT_object_space_tess";
    }
    return NULL;
}

/*
 * Exact GLU 1.3 token matching against a space-delimited extension string.
 * Returns GL_TRUE (1) if extName appears as a complete token in extString.
 */
WASM_EXPORT BYTE gluCheckExtension(const GLubyte *extName, const GLubyte *extString)
{
    if (!extName || !extString || extName[0] == 0) {
        return (BYTE)GL_FALSE;
    }
    size_t name_len = 0;
    while (extName[name_len] != 0) {
        if (extName[name_len] == ' ') {
            return (BYTE)GL_FALSE;
        }
        name_len++;
    }

    const GLubyte *p = extString;
    while (*p != 0) {
        while (*p == ' ') {
            p++;
        }
        if (*p == 0) {
            break;
        }
        const GLubyte *start = p;
        while (*p != 0 && *p != ' ') {
            p++;
        }
        size_t tok_len = (size_t)(p - start);
        if (tok_len == name_len) {
            int match = 1;
            for (size_t i = 0; i < name_len; i++) {
                if (start[i] != extName[i]) {
                    match = 0;
                    break;
                }
            }
            if (match) {
                return (BYTE)GL_TRUE;
            }
        }
    }
    return (BYTE)GL_FALSE;
}

/* ---- Image format helpers, scaling, and mipmap sizing ---- */

WASM_EXPORT GLint gluComponentsForFormat(GLenum format)
{
    switch (format) {
        case GL_COLOR_INDEX:
        case GL_STENCIL_INDEX:
        case GL_DEPTH_COMPONENT:
        case GL_RED:
        case GL_GREEN:
        case GL_BLUE:
        case GL_ALPHA:
        case GL_LUMINANCE:
            return 1;
        case GL_LUMINANCE_ALPHA:
            return 2;
        case GL_RGB:
        case GL_BGR_EXT:
            return 3;
        case GL_RGBA:
        case GL_BGRA_EXT:
            return 4;
        default:
            return -1;
    }
}

WASM_EXPORT GLint gluBytesForType(GLenum type)
{
    switch (type) {
        case GL_BYTE:
        case GL_UNSIGNED_BYTE:
            return 1;
        case GL_SHORT:
        case GL_UNSIGNED_SHORT:
            return 2;
        case GL_INT:
        case GL_UNSIGNED_INT:
        case GL_FLOAT:
            return 4;
        default:
            return -1;
    }
}

WASM_EXPORT uint32_t gluImageSizeBytes(GLenum format, GLenum type, GLint width, GLint height)
{
    if (width <= 0 || height <= 0) {
        return 0u;
    }
    GLint comps = gluComponentsForFormat(format);
    GLint bpc = gluBytesForType(type);
    if (comps <= 0 || bpc <= 0) {
        return 0u;
    }
    uint64_t total = (uint64_t)(uint32_t)width *
                     (uint64_t)(uint32_t)height *
                     (uint64_t)(uint32_t)comps *
                     (uint64_t)(uint32_t)bpc;
    if (total > 0xFFFFFFFFULL) {
        return 0u;
    }
    return (uint32_t)total;
}

static GLint glu_nearest_pow2_clamped(GLint n)
{
    if (n <= 1) {
        return 1;
    }
    uint32_t v = (uint32_t)n;
    uint32_t lo = 1u;
    while ((lo << 1) <= v && lo < 0x40000000u) {
        lo <<= 1;
    }
    if (lo == v || lo >= 0x40000000u) {
        return (GLint)lo;
    }
    uint32_t hi = lo << 1;
    return ((v - lo) < (hi - v)) ? (GLint)lo : (GLint)hi;
}

WASM_EXPORT GLint gluMipmapLevelCount(GLint width, GLint height)
{
    if (width <= 0 || height <= 0) {
        return 0;
    }
    GLint levels = 1;
    while (width > 1 || height > 1) {
        width = width > 1 ? width / 2 : 1;
        height = height > 1 ? height / 2 : 1;
        levels++;
    }
    return levels;
}

WASM_EXPORT GLint gluMipmapLevelSize(
    GLint baseWidth, GLint baseHeight, GLint level,
    GLint *outWidth, GLint *outHeight)
{
    if (baseWidth <= 0 || baseHeight <= 0 || level < 0 || !outWidth || !outHeight) {
        return (GLint)GL_FALSE;
    }
    GLint w = baseWidth;
    GLint h = baseHeight;
    for (GLint i = 0; i < level; i++) {
        w = w > 1 ? w / 2 : 1;
        h = h > 1 ? h / 2 : 1;
    }
    *outWidth = w;
    *outHeight = h;
    return (GLint)GL_TRUE;
}

WASM_EXPORT uint32_t gluBuild2DMipmapsSizing(
    GLenum format, GLenum type, GLint width, GLint height,
    GLint *outLevels, GLint *outBaseWidth, GLint *outBaseHeight,
    uint32_t *outTotalBytes)
{
    if (gluComponentsForFormat(format) < 0 || gluBytesForType(type) < 0) {
        return GLU_INVALID_ENUM;
    }
    if (width <= 0 || height <= 0) {
        return GLU_INVALID_VALUE;
    }
    GLint bw = glu_nearest_pow2_clamped(width);
    GLint bh = glu_nearest_pow2_clamped(height);
    GLint levels = gluMipmapLevelCount(bw, bh);
    uint64_t total = 0u;
    GLint w = bw;
    GLint h = bh;
    GLint comps = gluComponentsForFormat(format);
    GLint bpc = gluBytesForType(type);

    for (GLint i = 0; i < levels; i++) {
        total += (uint64_t)(uint32_t)w * (uint64_t)(uint32_t)h *
                 (uint64_t)(uint32_t)comps * (uint64_t)(uint32_t)bpc;
        if (total > 0xFFFFFFFFULL) {
            return GLU_OUT_OF_MEMORY;
        }
        w = w > 1 ? w / 2 : 1;
        h = h > 1 ? h / 2 : 1;
    }

    if (outLevels) *outLevels = levels;
    if (outBaseWidth) *outBaseWidth = bw;
    if (outBaseHeight) *outBaseHeight = bh;
    if (outTotalBytes) *outTotalBytes = (uint32_t)total;
    return 0u;
}

static double glu_read_sample(const uint8_t *base, GLenum type, size_t index)
{
    switch (type) {
        case GL_UNSIGNED_BYTE:
            return (double)base[index] / 255.0;
        case GL_BYTE:
            return (double)((int8_t)base[index]) / 127.0;
        case GL_UNSIGNED_SHORT: {
            const uint16_t *p = (const uint16_t *)base;
            return (double)p[index] / 65535.0;
        }
        case GL_SHORT: {
            const int16_t *p = (const int16_t *)base;
            return (double)p[index] / 32767.0;
        }
        case GL_UNSIGNED_INT: {
            const uint32_t *p = (const uint32_t *)base;
            return (double)p[index] / 4294967295.0;
        }
        case GL_INT: {
            const int32_t *p = (const int32_t *)base;
            return (double)p[index] / 2147483647.0;
        }
        case GL_FLOAT: {
            const float *p = (const float *)base;
            return (double)p[index];
        }
        default:
            return 0.0;
    }
}

static double glu_clamp(double v, double lo, double hi)
{
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static void glu_write_sample(uint8_t *base, GLenum type, size_t index, double v)
{
    switch (type) {
        case GL_UNSIGNED_BYTE:
            base[index] = (uint8_t)(glu_clamp(v, 0.0, 1.0) * 255.0 + 0.5);
            break;
        case GL_BYTE: {
            double s = glu_clamp(v, -1.0, 1.0) * 127.0;
            base[index] = (uint8_t)(int8_t)(s >= 0.0 ? s + 0.5 : s - 0.5);
            break;
        }
        case GL_UNSIGNED_SHORT: {
            uint16_t *p = (uint16_t *)base;
            p[index] = (uint16_t)(glu_clamp(v, 0.0, 1.0) * 65535.0 + 0.5);
            break;
        }
        case GL_SHORT: {
            int16_t *p = (int16_t *)base;
            double s = glu_clamp(v, -1.0, 1.0) * 32767.0;
            p[index] = (int16_t)(s >= 0.0 ? s + 0.5 : s - 0.5);
            break;
        }
        case GL_UNSIGNED_INT: {
            uint32_t *p = (uint32_t *)base;
            p[index] = (uint32_t)(glu_clamp(v, 0.0, 1.0) * 4294967295.0 + 0.5);
            break;
        }
        case GL_INT: {
            int32_t *p = (int32_t *)base;
            double s = glu_clamp(v, -1.0, 1.0) * 2147483647.0;
            p[index] = (int32_t)(s >= 0.0 ? s + 0.5 : s - 0.5);
            break;
        }
        case GL_FLOAT: {
            float *p = (float *)base;
            p[index] = (float)v;
            break;
        }
        default:
            break;
    }
}

/*
 * Resamples a 2D image using box averaging when downscaling an axis and
 * bilinear interpolation when upscaling or keeping size.
 * Returns 0 on success or a GLU error code.
 */
WASM_EXPORT GLint gluScaleImage(
    GLenum format,
    GLsizei widthin, GLsizei heightin, GLenum typein, const void *datain,
    GLsizei widthout, GLsizei heightout, GLenum typeout, void *dataout)
{
    GLint comps = gluComponentsForFormat(format);
    if (comps < 0 || gluBytesForType(typein) < 0 || gluBytesForType(typeout) < 0) {
        return (GLint)GLU_INVALID_ENUM;
    }
    if (widthin <= 0 || heightin <= 0 || widthout <= 0 || heightout <= 0 ||
        !datain || !dataout) {
        return (GLint)GLU_INVALID_VALUE;
    }

    const uint8_t *src = (const uint8_t *)datain;
    uint8_t *dst = (uint8_t *)dataout;
    int box_x = (widthout < widthin);
    int box_y = (heightout < heightin);
    double scale_x = (double)widthin / (double)widthout;
    double scale_y = (double)heightin / (double)heightout;

    for (GLint dy = 0; dy < heightout; dy++) {
        for (GLint dx = 0; dx < widthout; dx++) {
            size_t dst_px = ((size_t)dy * (size_t)widthout + (size_t)dx) * (size_t)comps;

            if (box_x || box_y) {
                /* Box filter over the mapped source footprint. */
                GLint x0 = (GLint)glu_floor((double)dx * scale_x);
                GLint x1 = (GLint)glu_floor((double)(dx + 1) * scale_x);
                GLint y0 = (GLint)glu_floor((double)dy * scale_y);
                GLint y1 = (GLint)glu_floor((double)(dy + 1) * scale_y);
                if (x0 < 0) x0 = 0;
                if (y0 < 0) y0 = 0;
                if (x1 <= x0) x1 = x0 + 1;
                if (y1 <= y0) y1 = y0 + 1;
                if (x1 > widthin) x1 = widthin;
                if (y1 > heightin) y1 = heightin;

                double count = (double)((x1 - x0) * (y1 - y0));
                for (GLint c = 0; c < comps; c++) {
                    double sum = 0.0;
                    for (GLint sy = y0; sy < y1; sy++) {
                        for (GLint sx = x0; sx < x1; sx++) {
                            size_t s_idx = ((size_t)sy * (size_t)widthin + (size_t)sx) *
                                           (size_t)comps + (size_t)c;
                            sum += glu_read_sample(src, typein, s_idx);
                        }
                    }
                    glu_write_sample(dst, typeout, dst_px + (size_t)c, sum / count);
                }
            } else {
                /* Bilinear filter for upscaling or 1:1 type conversion. */
                double fx = ((double)dx + 0.5) * scale_x - 0.5;
                double fy = ((double)dy + 0.5) * scale_y - 0.5;
                if (fx < 0.0) fx = 0.0;
                if (fy < 0.0) fy = 0.0;
                GLint x0 = (GLint)glu_floor(fx);
                GLint y0 = (GLint)glu_floor(fy);
                GLint x1 = x0 + 1;
                GLint y1 = y0 + 1;
                if (x0 >= widthin) x0 = widthin - 1;
                if (y0 >= heightin) y0 = heightin - 1;
                if (x1 >= widthin) x1 = widthin - 1;
                if (y1 >= heightin) y1 = heightin - 1;
                double tx = fx - glu_floor(fx);
                double ty = fy - glu_floor(fy);
                if (x0 == x1) tx = 0.0;
                if (y0 == y1) ty = 0.0;

                for (GLint c = 0; c < comps; c++) {
                    size_t p00 = ((size_t)y0 * (size_t)widthin + (size_t)x0) * (size_t)comps + (size_t)c;
                    size_t p10 = ((size_t)y0 * (size_t)widthin + (size_t)x1) * (size_t)comps + (size_t)c;
                    size_t p01 = ((size_t)y1 * (size_t)widthin + (size_t)x0) * (size_t)comps + (size_t)c;
                    size_t p11 = ((size_t)y1 * (size_t)widthin + (size_t)x1) * (size_t)comps + (size_t)c;
                    double v00 = glu_read_sample(src, typein, p00);
                    double v10 = glu_read_sample(src, typein, p10);
                    double v01 = glu_read_sample(src, typein, p01);
                    double v11 = glu_read_sample(src, typein, p11);
                    double top = v00 + (v10 - v00) * tx;
                    double bot = v01 + (v11 - v01) * tx;
                    glu_write_sample(dst, typeout, dst_px + (size_t)c, top + (bot - top) * ty);
                }
            }
        }
    }
    return 0;
}

/*
 * Single 2x2 box-filter mipmap downsample step matching Rust
 * Glu32::glu_build_2d_mipmaps ((sum + 2) / 4 with edge clamping).
 */
WASM_EXPORT GLint gluBuild2DMipmapLevelBox(
    GLint srcW, GLint srcH, GLint channels,
    const BYTE *src, GLint *outW, GLint *outH, BYTE *dst)
{
    if (srcW <= 0 || srcH <= 0 || channels <= 0 || channels > 4 ||
        !src || !dst || !outW || !outH) {
        return (GLint)GLU_INVALID_VALUE;
    }
    GLint nextW = srcW > 1 ? srcW / 2 : 1;
    GLint nextH = srcH > 1 ? srcH / 2 : 1;
    size_t ch = (size_t)channels;

    for (GLint y = 0; y < nextH; y++) {
        GLint sy0 = y * 2;
        GLint sy1 = sy0 + 1;
        if (sy0 >= srcH) sy0 = srcH - 1;
        if (sy1 >= srcH) sy1 = srcH - 1;
        for (GLint x = 0; x < nextW; x++) {
            GLint sx0 = x * 2;
            GLint sx1 = sx0 + 1;
            if (sx0 >= srcW) sx0 = srcW - 1;
            if (sx1 >= srcW) sx1 = srcW - 1;
            size_t p00 = ((size_t)sy0 * (size_t)srcW + (size_t)sx0) * ch;
            size_t p10 = ((size_t)sy0 * (size_t)srcW + (size_t)sx1) * ch;
            size_t p01 = ((size_t)sy1 * (size_t)srcW + (size_t)sx0) * ch;
            size_t p11 = ((size_t)sy1 * (size_t)srcW + (size_t)sx1) * ch;
            size_t d = ((size_t)y * (size_t)nextW + (size_t)x) * ch;
            for (size_t c = 0; c < ch; c++) {
                uint32_t sum = (uint32_t)src[p00 + c] + (uint32_t)src[p10 + c] +
                               (uint32_t)src[p01 + c] + (uint32_t)src[p11 + c];
                dst[d + c] = (BYTE)((sum + 2u) / 4u);
            }
        }
    }

    *outW = nextW;
    *outH = nextH;
    return 0;
}
