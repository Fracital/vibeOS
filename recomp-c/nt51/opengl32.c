/*
 * NT 5.1 (Windows XP) opengl32.dll core matrix, math, state, pixel format,
 * clipping, and software raster helpers ported to standalone wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - multimedia/opengl/server/generic/pixelfmt.c:
 *       gaulConvert, aabPixelBits, abPixelType, wglChoosePixelFormat
 *       (PFD_*_SCORE weights and z16 tie-breaker), InternalDescribePixelFormat
 *   - multimedia/opengl/server/soft/so_math.c:
 *       __glMakeIdentity, __glMultMatrix, __glNormalize,
 *       __glInvertTransposeMatrix, __glTranspose3x3
 *   - multimedia/opengl/server/soft/so_xform.c:
 *       __glim_MatrixMode, __glim_LoadIdentity, __glim_LoadMatrixf,
 *       __glim_MultMatrixf, __glim_Rotatef, __glim_Scalef, __glim_Translatef,
 *       __glim_PushMatrix, __glim_PopMatrix, __glim_Frustum, __glim_Ortho,
 *       __glim_Viewport, __glim_DepthRange, __glim_Scissor
 *   - multimedia/opengl/server/soft/so_clip.c:
 *       __GL_CLIP_POS/COLOR interpolation and homogeneous frustum clipping
 *   - multimedia/opengl/server/soft/so_blend.c:
 *       __glDoBlendSource* and __glDoBlendDest* factor evaluation
 *   - multimedia/opengl/server/soft/so_zfunc.c:
 *       __glDT_NEVER, __glDT_LESS, __glDT_EQUAL, __glDT_LEQUAL,
 *       __glDT_GREATER, __glDT_NOTEQUAL, __glDT_GEQUAL, __glDT_ALWAYS
 *   - multimedia/opengl/server/soft/so_get.c:
 *       __glim_GetError (sticky error reset-on-read + begin/end guard)
 *
 * Standalone freestanding wasm32: zero imports, static pools only.
 * Plain ASCII only. No UI stubs, no mocks, no coexec bridges.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / OpenGL base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef uint32_t HDC;

typedef uint32_t GLenum;
typedef uint8_t  GLboolean;
typedef uint32_t GLbitfield;
typedef int32_t  GLint;
typedef uint32_t GLuint;
typedef int32_t  GLsizei;
typedef float    GLfloat;
typedef float    GLclampf;
typedef double   GLdouble;
typedef double   GLclampd;

#define TRUE   1
#define FALSE  0
#define GL_TRUE  1u
#define GL_FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- OpenGL 1.1 constants (public/sdk/inc/gl/gl.h) ---- */

/* Error codes */
#define GL_NO_ERROR                       0x0000u
#define GL_INVALID_ENUM                   0x0500u
#define GL_INVALID_VALUE                  0x0501u
#define GL_INVALID_OPERATION              0x0502u
#define GL_STACK_OVERFLOW                 0x0503u
#define GL_STACK_UNDERFLOW                0x0504u
#define GL_OUT_OF_MEMORY                  0x0505u

/* Matrix modes */
#define GL_MODELVIEW                      0x1700u
#define GL_PROJECTION                     0x1701u
#define GL_TEXTURE                        0x1702u

/* Comparison functions (Depth / Alpha / Stencil) */
#define GL_NEVER                          0x0200u
#define GL_LESS                           0x0201u
#define GL_EQUAL                          0x0202u
#define GL_LEQUAL                         0x0203u
#define GL_GREATER                        0x0204u
#define GL_NOTEQUAL                       0x0205u
#define GL_GEQUAL                         0x0206u
#define GL_ALWAYS                         0x0207u

/* Blending factors */
#define GL_ZERO                           0x0000u
#define GL_ONE                            0x0001u
#define GL_SRC_COLOR                      0x0300u
#define GL_ONE_MINUS_SRC_COLOR            0x0301u
#define GL_SRC_ALPHA                      0x0302u
#define GL_ONE_MINUS_SRC_ALPHA            0x0303u
#define GL_DST_ALPHA                      0x0304u
#define GL_ONE_MINUS_DST_ALPHA            0x0305u
#define GL_DST_COLOR                      0x0306u
#define GL_ONE_MINUS_DST_COLOR            0x0307u
#define GL_SRC_ALPHA_SATURATE             0x0308u

/* Face / winding */
#define GL_FRONT                          0x0404u
#define GL_BACK                           0x0405u
#define GL_FRONT_AND_BACK                 0x0408u
#define GL_CW                             0x0900u
#define GL_CCW                            0x0901u

/* Enable/Disable capabilities */
#define GL_CULL_FACE                      0x0B44u
#define GL_LIGHTING                       0x0B50u
#define GL_FOG                            0x0B60u
#define GL_DEPTH_TEST                     0x0B71u
#define GL_STENCIL_TEST                   0x0B90u
#define GL_NORMALIZE                      0x0BA1u
#define GL_ALPHA_TEST                     0x0BC0u
#define GL_DITHER                         0x0BD0u
#define GL_BLEND                          0x0BE2u
#define GL_SCISSOR_TEST                   0x0C11u

/* Get queries */
#define GL_MATRIX_MODE                    0x0BA0u
#define GL_VIEWPORT                       0x0BA2u
#define GL_MODELVIEW_STACK_DEPTH          0x0BA3u
#define GL_PROJECTION_STACK_DEPTH         0x0BA4u
#define GL_TEXTURE_STACK_DEPTH            0x0BA5u
#define GL_MODELVIEW_MATRIX               0x0BA6u
#define GL_PROJECTION_MATRIX              0x0BA7u
#define GL_TEXTURE_MATRIX                 0x0BA8u
#define GL_CULL_FACE_MODE                 0x0B45u
#define GL_FRONT_FACE                     0x0B46u
#define GL_DEPTH_RANGE                    0x0B70u
#define GL_DEPTH_WRITEMASK                0x0B72u
#define GL_DEPTH_CLEAR_VALUE              0x0B73u
#define GL_DEPTH_FUNC                     0x0B74u
#define GL_BLEND_DST                      0x0BE0u
#define GL_BLEND_SRC                      0x0BE1u
#define GL_SCISSOR_BOX                    0x0C10u
#define GL_COLOR_CLEAR_VALUE              0x0C22u

/* Clip code bits (matching SGI OpenGL clip plane order) */
#define GL_CLIP_NEG_X                     0x01u
#define GL_CLIP_POS_X                     0x02u
#define GL_CLIP_NEG_Y                     0x04u
#define GL_CLIP_POS_Y                     0x08u
#define GL_CLIP_NEG_Z                     0x10u
#define GL_CLIP_POS_Z                     0x20u

/* Pixel format descriptor constants (wingdi.h) */
#define PFD_TYPE_RGBA                     0u
#define PFD_TYPE_COLORINDEX               1u
#define PFD_MAIN_PLANE                    0u

#define PFD_DOUBLEBUFFER                  0x00000001u
#define PFD_STEREO                        0x00000002u
#define PFD_DRAW_TO_WINDOW                0x00000004u
#define PFD_DRAW_TO_BITMAP                0x00000008u
#define PFD_SUPPORT_GDI                   0x00000010u
#define PFD_SUPPORT_OPENGL                0x00000020u
#define PFD_GENERIC_FORMAT                0x00000040u
#define PFD_NEED_PALETTE                  0x00000080u
#define PFD_NEED_SYSTEM_PALETTE           0x00000100u
#define PFD_SWAP_EXCHANGE                 0x00000200u
#define PFD_SWAP_COPY                     0x00000400u
#define PFD_SWAP_LAYER_BUFFERS            0x00000800u
#define PFD_GENERIC_ACCELERATED           0x00001000u
#define PFD_SUPPORT_DIRECTDRAW            0x00002000u
#define PFD_DEPTH_DONTCARE                0x20000000u
#define PFD_DOUBLEBUFFER_DONTCARE         0x40000000u
#define PFD_STEREO_DONTCARE               0x80000000u

/* Exact NT 5.1 scoring weights from server/generic/pixelfmt.c */
#define PFD_DRAW_TO_WINDOW_SCORE          0x10000
#define PFD_DRAW_TO_BITMAP_SCORE          0x01000
#define PFD_PIXEL_TYPE_SCORE              0x01000
#define PFD_SUPPORT_SCORE                 0x01000
#define PFD_DOUBLEBUFFER_SCORE1           0x01000
#define PFD_DOUBLEBUFFER_SCORE2           0x00001
#define PFD_STEREO_SCORE1                 0x01000
#define PFD_STEREO_SCORE2                 0x00001
#define PFD_BUFFER_SCORE1                 0x01010
#define PFD_BUFFER_SCORE2                 0x01001
#define PFD_BUFFER_SCORE3                 0x01000
#define PFD_DEVICE_FORMAT_SCORE           0x00100
#define PFD_ACCEL_FORMAT_SCORE            0x00010
#define PFD_SUPPORT_DDRAW_SCORE           0x10000

#define MIN_GENERIC_PFD                   1
#define MAX_GENERIC_PFD                   36
#define MAX_NATIVE_GENERIC_PFD            12
#define NON_NATIVE_PFD_GROUP              6

#define BMF_4BPP                          2u
#define BMF_8BPP                          3u
#define BMF_16BPP                         4u
#define BMF_24BPP                         5u
#define BMF_32BPP                         6u
#define BMF_COUNT                         7u

/* Matrix stack depths (GL 1.1 limits) */
#define MAX_MODELVIEW_STACK_DEPTH         32u
#define MAX_PROJECTION_STACK_DEPTH        4u
#define MAX_TEXTURE_STACK_DEPTH           4u
#define MAX_ERROR_LOG_DEPTH               16u
#define MAX_CLIP_VERTS                    16u

#define GL_DEG_TO_RAD                     0.017453292519943295769f
#define GL_PI                             3.14159265358979323846
#define GL_TWO_PI                         6.28318530717958647692
#define GL_HALF_PI                        1.57079632679489661923
#define GL_MATRIX_UNITY_SCALE_EPSILON     1.0e-5f

/* ---- ABI structures ---- */

typedef struct {
    WORD  nSize;
    WORD  nVersion;
    DWORD dwFlags;
    BYTE  iPixelType;
    BYTE  cColorBits;
    BYTE  cRedBits;
    BYTE  cRedShift;
    BYTE  cGreenBits;
    BYTE  cGreenShift;
    BYTE  cBlueBits;
    BYTE  cBlueShift;
    BYTE  cAlphaBits;
    BYTE  cAlphaShift;
    BYTE  cAccumBits;
    BYTE  cAccumRedBits;
    BYTE  cAccumGreenBits;
    BYTE  cAccumBlueBits;
    BYTE  cAccumAlphaBits;
    BYTE  cDepthBits;
    BYTE  cStencilBits;
    BYTE  cAuxBuffers;
    BYTE  iLayerType;
    BYTE  bReserved;
    DWORD dwLayerMask;
    DWORD dwVisibleMask;
    DWORD dwDamageMask;
} PIXELFORMATDESCRIPTOR;

typedef struct {
    GLfloat matrix[4][4];
    GLuint  matrixType;
    GLboolean nonScaling;
} GLmatrix;

/* Matrix type flags from server/inc/xform.h */
#define GL_MT_GENERAL                     0u
#define GL_MT_W0001                       1u
#define GL_MT_IS2D                        2u
#define GL_MT_IS2DNR                      3u
#define GL_MT_IDENTITY                    4u
#define GL_MT_IS2DNRSC                    5u

typedef struct {
    GLfloat x, y, z, w;
    GLfloat r, g, b, a;
} GLclipVertex;

/* ---- Freestanding math & memory helpers (zero imports) ---- */

static void gl_memset_zero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static GLfloat gl_clampf(GLfloat v, GLfloat lo, GLfloat hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/* Pure IEEE-754 float sqrt via bit-level initial guess + 3 Newton steps */
static GLfloat gl_sqrtf(GLfloat x) {
    union { GLfloat f; uint32_t u; } v;
    GLfloat g;
    if (x <= 0.0f) return 0.0f;
    v.f = x;
    v.u = 0x5f3759dfu - (v.u >> 1);
    g = v.f;
    g = g * (1.5f - 0.5f * x * g * g);
    g = g * (1.5f - 0.5f * x * g * g);
    g = g * (1.5f - 0.5f * x * g * g);
    return x * g;
}

/* Cody-Waite style reduction into [-pi/2, pi/2] + minimax polynomial */
static GLdouble gl_reduce_pi(GLdouble x, int32_t *quad) {
    GLdouble k = x * (1.0 / GL_PI);
    int32_t n = (k >= 0.0) ? (int32_t)(k + 0.5) : (int32_t)(k - 0.5);
    *quad = n;
    return x - (GLdouble)n * GL_PI;
}

static GLfloat gl_sinf(GLfloat rad) {
    int32_t n = 0;
    GLdouble r = gl_reduce_pi((GLdouble)rad, &n);
    GLdouble r2 = r * r;
    GLdouble s = r * (1.0 + r2 * (-1.0 / 6.0 + r2 * (1.0 / 120.0 +
                 r2 * (-1.0 / 5040.0 + r2 * (1.0 / 362880.0 -
                 r2 / 39916800.0)))));
    return (GLfloat)((n & 1) ? -s : s);
}

static GLfloat gl_cosf(GLfloat rad) {
    int32_t n = 0;
    GLdouble r = gl_reduce_pi((GLdouble)rad, &n);
    GLdouble r2 = r * r;
    GLdouble c = 1.0 + r2 * (-0.5 + r2 * (1.0 / 24.0 +
                 r2 * (-1.0 / 720.0 + r2 * (1.0 / 40320.0 +
                 r2 * (-1.0 / 3628800.0 + r2 / 479001600.0)))));
    return (GLfloat)((n & 1) ? -c : c);
}

/* ---- Global static OpenGL context state ---- */

typedef struct {
    GLenum    error;
    GLenum    errorLog[MAX_ERROR_LOG_DEPTH];
    GLuint    errorLogHead;
    GLuint    errorLogCount;
    GLboolean inBegin;

    GLenum    matrixMode;
    GLmatrix  modelview[MAX_MODELVIEW_STACK_DEPTH];
    GLuint    modelviewTop;
    GLmatrix  projection[MAX_PROJECTION_STACK_DEPTH];
    GLuint    projectionTop;
    GLmatrix  texture[MAX_TEXTURE_STACK_DEPTH];
    GLuint    textureTop;

    /* Enable flags */
    GLboolean blendEnabled;
    GLboolean depthTestEnabled;
    GLboolean cullFaceEnabled;
    GLboolean scissorTestEnabled;
    GLboolean alphaTestEnabled;
    GLboolean stencilTestEnabled;
    GLboolean fogEnabled;
    GLboolean lightingEnabled;
    GLboolean normalizeEnabled;
    GLboolean ditherEnabled;

    /* Render state */
    GLenum    blendSrc;
    GLenum    blendDst;
    GLenum    depthFunc;
    GLboolean depthMask;
    GLenum    cullFaceMode;
    GLenum    frontFace;

    /* Viewport / DepthRange / Scissor */
    GLint     vpX, vpY;
    GLsizei   vpW, vpH;
    GLfloat   depthNear, depthFar;
    GLint     scX, scY;
    GLsizei   scW, scH;

    /* Clear state */
    GLfloat   clearColor[4];
    GLfloat   clearDepth;

    /* Pixel format selection */
    GLint     currentPixelFormat;
    BYTE      displayBpp;
} GLcontextState;

static GLcontextState g_ctx;
static GLboolean g_ctx_inited = GL_FALSE;

/* Scratch buffers for homogeneous clipping (static pool, no malloc) */
static GLclipVertex g_clipBufA[MAX_CLIP_VERTS];
static GLclipVertex g_clipBufB[MAX_CLIP_VERTS];

/* ---- Matrix & vector core (so_math.c) ---- */

static void mat4_identity_internal(GLmatrix *m) {
    m->matrix[0][0] = 1.0f; m->matrix[0][1] = 0.0f; m->matrix[0][2] = 0.0f; m->matrix[0][3] = 0.0f;
    m->matrix[1][0] = 0.0f; m->matrix[1][1] = 1.0f; m->matrix[1][2] = 0.0f; m->matrix[1][3] = 0.0f;
    m->matrix[2][0] = 0.0f; m->matrix[2][1] = 0.0f; m->matrix[2][2] = 1.0f; m->matrix[2][3] = 0.0f;
    m->matrix[3][0] = 0.0f; m->matrix[3][1] = 0.0f; m->matrix[3][2] = 0.0f; m->matrix[3][3] = 1.0f;
    m->matrixType = GL_MT_IDENTITY;
    m->nonScaling = GL_TRUE;
}

static void mat4_copy_internal(GLmatrix *dst, const GLmatrix *src) {
    int i, j;
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            dst->matrix[i][j] = src->matrix[i][j];
        }
    }
    dst->matrixType = src->matrixType;
    dst->nonScaling = src->nonScaling;
}

/* Compute r = a * b where r may alias a or b (matches __glMultMatrix). */
static void mat4_mult_internal(GLmatrix *r, const GLmatrix *a, const GLmatrix *b) {
    GLfloat b00 = b->matrix[0][0], b01 = b->matrix[0][1], b02 = b->matrix[0][2], b03 = b->matrix[0][3];
    GLfloat b10 = b->matrix[1][0], b11 = b->matrix[1][1], b12 = b->matrix[1][2], b13 = b->matrix[1][3];
    GLfloat b20 = b->matrix[2][0], b21 = b->matrix[2][1], b22 = b->matrix[2][2], b23 = b->matrix[2][3];
    GLfloat b30 = b->matrix[3][0], b31 = b->matrix[3][1], b32 = b->matrix[3][2], b33 = b->matrix[3][3];
    int i;
    for (i = 0; i < 4; i++) {
        GLfloat a0 = a->matrix[i][0];
        GLfloat a1 = a->matrix[i][1];
        GLfloat a2 = a->matrix[i][2];
        GLfloat a3 = a->matrix[i][3];
        r->matrix[i][0] = a0 * b00 + a1 * b10 + a2 * b20 + a3 * b30;
        r->matrix[i][1] = a0 * b01 + a1 * b11 + a2 * b21 + a3 * b31;
        r->matrix[i][2] = a0 * b02 + a1 * b12 + a2 * b22 + a3 * b32;
        r->matrix[i][3] = a0 * b03 + a1 * b13 + a2 * b23 + a3 * b33;
    }
    r->matrixType = GL_MT_GENERAL;
    r->nonScaling = GL_FALSE;
}

static void vec3_normalize_internal(GLfloat vout[3], const GLfloat v[3]) {
    GLfloat len = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if (len <= 0.0f) {
        vout[0] = 0.0f;
        vout[1] = 0.0f;
        vout[2] = 0.0f;
    } else if (len == 1.0f) {
        vout[0] = v[0];
        vout[1] = v[1];
        vout[2] = v[2];
    } else {
        GLfloat inv = 1.0f / gl_sqrtf(len);
        vout[0] = v[0] * inv;
        vout[1] = v[1] * inv;
        vout[2] = v[2] * inv;
    }
}

/*
 * General 4x4 matrix inverse (matches NT5.1 __glInvertTransposeMatrix
 * cofactor formulation from server/soft/so_math.c, without the final transpose
 * so callers get M^-1 directly). Returns TRUE if invertible.
 */
static BOOL mat4_invert_internal(GLfloat inv[16], const GLfloat src[16]) {
    GLfloat x00 = src[0],  x01 = src[1],  x02 = src[2],  x03 = src[3];
    GLfloat x10 = src[4],  x11 = src[5],  x12 = src[6],  x13 = src[7];
    GLfloat x20 = src[8],  x21 = src[9],  x22 = src[10], x23 = src[11];
    GLfloat x30 = src[12], x31 = src[13], x32 = src[14], x33 = src[15];

    if (x03 == 0.0f && x13 == 0.0f && x23 == 0.0f && x33 == 1.0f) {
        /* Affine fast path (matches so_math.c) */
        GLfloat z00 = x11 * x22 - x21 * x12;
        GLfloat z10 = x21 * x02 - x01 * x22;
        GLfloat z20 = x01 * x12 - x11 * x02;
        GLfloat det = x00 * z00 + x10 * z10 + x20 * z20;
        GLfloat rcp;
        GLfloat z01, z02, z11, z12, z21, z22;
        GLfloat tx, ty, tz;
        if (det == 0.0f) return FALSE;
        rcp = 1.0f / det;

        z01 = x20 * x12 - x10 * x22;
        z02 = x10 * x21 - x20 * x11;
        z11 = x00 * x22 - x20 * x02;
        z12 = x20 * x01 - x00 * x21;
        z21 = x10 * x02 - x00 * x12;
        z22 = x00 * x11 - x10 * x01;

        inv[0]  = z00 * rcp; inv[4]  = z01 * rcp; inv[8]  = z02 * rcp;
        inv[1]  = z10 * rcp; inv[5]  = z11 * rcp; inv[9]  = z12 * rcp;
        inv[2]  = z20 * rcp; inv[6]  = z21 * rcp; inv[10] = z22 * rcp;
        inv[3]  = 0.0f;      inv[7]  = 0.0f;      inv[11] = 0.0f;

        tx = -x30; ty = -x31; tz = -x32;
        inv[12] = inv[0] * tx + inv[4] * ty + inv[8]  * tz;
        inv[13] = inv[1] * tx + inv[5] * ty + inv[9]  * tz;
        inv[14] = inv[2] * tx + inv[6] * ty + inv[10] * tz;
        inv[15] = 1.0f;
        return TRUE;
    }

    {
        GLfloat y01 = x00 * x11 - x10 * x01;
        GLfloat y02 = x00 * x21 - x20 * x01;
        GLfloat y03 = x00 * x31 - x30 * x01;
        GLfloat y12 = x10 * x21 - x20 * x11;
        GLfloat y13 = x10 * x31 - x30 * x11;
        GLfloat y23 = x20 * x31 - x30 * x21;

        GLfloat z33 = x02 * y12 - x12 * y02 + x22 * y01;
        GLfloat z23 = x12 * y03 - x32 * y01 - x02 * y13;
        GLfloat z13 = x02 * y23 - x22 * y03 + x32 * y02;
        GLfloat z03 = x22 * y13 - x32 * y12 - x12 * y23;
        GLfloat z32 = x13 * y02 - x23 * y01 - x03 * y12;
        GLfloat z22 = x03 * y13 - x13 * y03 + x33 * y01;
        GLfloat z12 = x23 * y03 - x33 * y02 - x03 * y23;
        GLfloat z02 = x13 * y23 - x23 * y13 + x33 * y12;

        GLfloat w01 = x02 * x13 - x12 * x03;
        GLfloat w02 = x02 * x23 - x22 * x03;
        GLfloat w03 = x02 * x33 - x32 * x03;
        GLfloat w12 = x12 * x23 - x22 * x13;
        GLfloat w13 = x12 * x33 - x32 * x13;
        GLfloat w23 = x22 * x33 - x32 * x23;

        GLfloat z30 = x11 * w02 - x21 * w01 - x01 * w12;
        GLfloat z20 = x01 * w13 - x11 * w03 + x31 * w01;
        GLfloat z10 = x21 * w03 - x31 * w02 - x01 * w23;
        GLfloat z00 = x11 * w23 - x21 * w13 + x31 * w12;

        GLfloat det = x30 * z30 + x20 * z20 + x10 * z10 + x00 * z00;
        GLfloat rcp;
        GLfloat z31, z21, z11, z01;
        if (det == 0.0f) return FALSE;
        rcp = 1.0f / det;

        z31 = x00 * w12 - x10 * w02 + x20 * w01;
        z21 = x10 * w03 - x30 * w01 - x00 * w13;
        z11 = x00 * w23 - x20 * w03 + x30 * w02;
        z01 = x20 * w13 - x30 * w12 - x10 * w23;

        inv[0]  = z00 * rcp; inv[4]  = z01 * rcp; inv[8]  = z02 * rcp; inv[12] = z03 * rcp;
        inv[1]  = z10 * rcp; inv[5]  = z11 * rcp; inv[9]  = z12 * rcp; inv[13] = z13 * rcp;
        inv[2]  = z20 * rcp; inv[6]  = z21 * rcp; inv[10] = z22 * rcp; inv[14] = z23 * rcp;
        inv[3]  = z30 * rcp; inv[7]  = z31 * rcp; inv[11] = z32 * rcp; inv[15] = z33 * rcp;
        return TRUE;
    }
}

/* ---- Context initialization & error stack (so_get.c) ---- */

static void set_error_internal(GLenum err) {
    /* GL 1.1 sticky error flag: record only if no error is currently set. */
    if (g_ctx.error == GL_NO_ERROR) {
        g_ctx.error = err;
    }
    /* Keep ring buffer of recent errors for debugging/inspection. */
    g_ctx.errorLog[g_ctx.errorLogHead] = err;
    g_ctx.errorLogHead = (g_ctx.errorLogHead + 1u) % MAX_ERROR_LOG_DEPTH;
    if (g_ctx.errorLogCount < MAX_ERROR_LOG_DEPTH) {
        g_ctx.errorLogCount++;
    }
}

static void ensure_init(void) {
    if (g_ctx_inited) return;
    g_ctx_inited = GL_TRUE;
    gl_memset_zero(&g_ctx, sizeof(g_ctx));

    g_ctx.error = GL_NO_ERROR;
    g_ctx.matrixMode = GL_MODELVIEW;
    mat4_identity_internal(&g_ctx.modelview[0]);
    mat4_identity_internal(&g_ctx.projection[0]);
    mat4_identity_internal(&g_ctx.texture[0]);

    g_ctx.ditherEnabled = GL_TRUE;
    g_ctx.blendSrc = GL_ONE;
    g_ctx.blendDst = GL_ZERO;
    g_ctx.depthFunc = GL_LESS;
    g_ctx.depthMask = GL_TRUE;
    g_ctx.cullFaceMode = GL_BACK;
    g_ctx.frontFace = GL_CCW;

    g_ctx.vpX = 0;
    g_ctx.vpY = 0;
    g_ctx.vpW = 640;
    g_ctx.vpH = 480;
    g_ctx.depthNear = 0.0f;
    g_ctx.depthFar = 1.0f;
    g_ctx.scX = 0;
    g_ctx.scY = 0;
    g_ctx.scW = 640;
    g_ctx.scH = 480;

    g_ctx.clearDepth = 1.0f;
    g_ctx.currentPixelFormat = 0;
    g_ctx.displayBpp = 32;
}

static GLmatrix *current_matrix(void) {
    switch (g_ctx.matrixMode) {
        case GL_PROJECTION: return &g_ctx.projection[g_ctx.projectionTop];
        case GL_TEXTURE:    return &g_ctx.texture[g_ctx.textureTop];
        default:            return &g_ctx.modelview[g_ctx.modelviewTop];
    }
}

WASM_EXPORT void glResetContext(void) {
    g_ctx_inited = GL_FALSE;
    ensure_init();
}

WASM_EXPORT GLenum glGetError(void) {
    GLenum err;
    ensure_init();
    /* Matches NT5.1 __glim_GetError behavior inside glBegin/glEnd. */
    if (g_ctx.inBegin) {
        g_ctx.error = GL_INVALID_OPERATION;
        return GL_NO_ERROR;
    }
    err = g_ctx.error;
    g_ctx.error = GL_NO_ERROR;
    return err;
}

WASM_EXPORT void glSetError(GLenum err) {
    ensure_init();
    set_error_internal(err);
}

WASM_EXPORT GLuint glGetErrorLogCount(void) {
    ensure_init();
    return g_ctx.errorLogCount;
}

WASM_EXPORT void glClearErrorLog(void) {
    ensure_init();
    g_ctx.errorLogHead = 0;
    g_ctx.errorLogCount = 0;
}

WASM_EXPORT void glBeginGuard(GLboolean inside) {
    ensure_init();
    g_ctx.inBegin = inside ? GL_TRUE : GL_FALSE;
}

/* ---- Exported matrix math helpers (so_math.c) ---- */

WASM_EXPORT void gl_mat4_identity(GLfloat out[16]) {
    GLmatrix m;
    int i, j;
    mat4_identity_internal(&m);
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            out[i * 4 + j] = m.matrix[i][j];
        }
    }
}

WASM_EXPORT void gl_mat4_mult(GLfloat out[16], const GLfloat a[16], const GLfloat b[16]) {
    GLmatrix ma, mb, mr;
    int i, j;
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            ma.matrix[i][j] = a[i * 4 + j];
            mb.matrix[i][j] = b[i * 4 + j];
        }
    }
    mat4_mult_internal(&mr, &ma, &mb);
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            out[i * 4 + j] = mr.matrix[i][j];
        }
    }
}

WASM_EXPORT BOOL gl_mat4_invert(GLfloat out[16], const GLfloat src[16]) {
    return mat4_invert_internal(out, src);
}

WASM_EXPORT void gl_mat4_transpose3x3(GLfloat out[16], const GLfloat src[16]) {
    int i, j;
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            out[i * 4 + j] = (i == j) ? 1.0f : 0.0f;
        }
    }
    for (i = 0; i < 3; i++) {
        for (j = 0; j < 3; j++) {
            out[i * 4 + j] = src[j * 4 + i];
        }
    }
}

WASM_EXPORT void gl_vec3_normalize(GLfloat vout[3], const GLfloat v[3]) {
    vec3_normalize_internal(vout, v);
}

WASM_EXPORT GLfloat gl_vec3_dot(const GLfloat a[3], const GLfloat b[3]) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

WASM_EXPORT void gl_vec3_cross(GLfloat out[3], const GLfloat a[3], const GLfloat b[3]) {
    GLfloat x = a[1] * b[2] - a[2] * b[1];
    GLfloat y = a[2] * b[0] - a[0] * b[2];
    GLfloat z = a[0] * b[1] - a[1] * b[0];
    out[0] = x;
    out[1] = y;
    out[2] = z;
}

/* ---- Matrix stack API (so_xform.c) ---- */

WASM_EXPORT void glMatrixMode(GLenum mode) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    switch (mode) {
        case GL_MODELVIEW:
        case GL_PROJECTION:
        case GL_TEXTURE:
            g_ctx.matrixMode = mode;
            break;
        default:
            set_error_internal(GL_INVALID_ENUM);
            break;
    }
}

WASM_EXPORT void glLoadIdentity(void) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    mat4_identity_internal(current_matrix());
}

WASM_EXPORT void glLoadMatrixf(const GLfloat m[16]) {
    GLmatrix *cur;
    int i, j;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (!m) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    cur = current_matrix();
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            cur->matrix[i][j] = m[i * 4 + j];
        }
    }
    cur->matrixType = GL_MT_GENERAL;
    cur->nonScaling = GL_FALSE;
}

WASM_EXPORT void glMultMatrixf(const GLfloat m[16]) {
    GLmatrix mb;
    GLmatrix *cur;
    int i, j;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (!m) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            mb.matrix[i][j] = m[i * 4 + j];
        }
    }
    cur = current_matrix();
    /* OpenGL post-multiplies: C = M * C (in row-vector storage). */
    mat4_mult_internal(cur, &mb, cur);
}

WASM_EXPORT void glPushMatrix(void) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    switch (g_ctx.matrixMode) {
        case GL_MODELVIEW:
            if (g_ctx.modelviewTop + 1u >= MAX_MODELVIEW_STACK_DEPTH) {
                set_error_internal(GL_STACK_OVERFLOW);
                return;
            }
            mat4_copy_internal(&g_ctx.modelview[g_ctx.modelviewTop + 1u],
                               &g_ctx.modelview[g_ctx.modelviewTop]);
            g_ctx.modelviewTop++;
            break;
        case GL_PROJECTION:
            if (g_ctx.projectionTop + 1u >= MAX_PROJECTION_STACK_DEPTH) {
                set_error_internal(GL_STACK_OVERFLOW);
                return;
            }
            mat4_copy_internal(&g_ctx.projection[g_ctx.projectionTop + 1u],
                               &g_ctx.projection[g_ctx.projectionTop]);
            g_ctx.projectionTop++;
            break;
        case GL_TEXTURE:
            if (g_ctx.textureTop + 1u >= MAX_TEXTURE_STACK_DEPTH) {
                set_error_internal(GL_STACK_OVERFLOW);
                return;
            }
            mat4_copy_internal(&g_ctx.texture[g_ctx.textureTop + 1u],
                               &g_ctx.texture[g_ctx.textureTop]);
            g_ctx.textureTop++;
            break;
    }
}

WASM_EXPORT void glPopMatrix(void) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    switch (g_ctx.matrixMode) {
        case GL_MODELVIEW:
            if (g_ctx.modelviewTop == 0u) {
                set_error_internal(GL_STACK_UNDERFLOW);
                return;
            }
            g_ctx.modelviewTop--;
            break;
        case GL_PROJECTION:
            if (g_ctx.projectionTop == 0u) {
                set_error_internal(GL_STACK_UNDERFLOW);
                return;
            }
            g_ctx.projectionTop--;
            break;
        case GL_TEXTURE:
            if (g_ctx.textureTop == 0u) {
                set_error_internal(GL_STACK_UNDERFLOW);
                return;
            }
            g_ctx.textureTop--;
            break;
    }
}

WASM_EXPORT void glTranslatef(GLfloat x, GLfloat y, GLfloat z) {
    GLmatrix *cur;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    cur = current_matrix();
    cur->matrix[3][0] += cur->matrix[0][0] * x + cur->matrix[1][0] * y + cur->matrix[2][0] * z;
    cur->matrix[3][1] += cur->matrix[0][1] * x + cur->matrix[1][1] * y + cur->matrix[2][1] * z;
    cur->matrix[3][2] += cur->matrix[0][2] * x + cur->matrix[1][2] * y + cur->matrix[2][2] * z;
    cur->matrix[3][3] += cur->matrix[0][3] * x + cur->matrix[1][3] * y + cur->matrix[2][3] * z;
    if (cur->matrixType == GL_MT_IDENTITY) {
        cur->matrixType = GL_MT_IS2DNR;
    }
}

WASM_EXPORT void glScalef(GLfloat x, GLfloat y, GLfloat z) {
    GLmatrix *cur;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    cur = current_matrix();
    cur->matrix[0][0] *= x; cur->matrix[0][1] *= x; cur->matrix[0][2] *= x; cur->matrix[0][3] *= x;
    cur->matrix[1][0] *= y; cur->matrix[1][1] *= y; cur->matrix[1][2] *= y; cur->matrix[1][3] *= y;
    cur->matrix[2][0] *= z; cur->matrix[2][1] *= z; cur->matrix[2][2] *= z; cur->matrix[2][3] *= z;
    cur->matrixType = GL_MT_GENERAL;
    cur->nonScaling = GL_FALSE;
}

WASM_EXPORT void glRotatef(GLfloat angle, GLfloat ax, GLfloat ay, GLfloat az) {
    GLmatrix m;
    GLfloat av[3], axis[3];
    GLfloat radians, sine, cosine, ab, bc, ca, t;
    GLmatrix *cur;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }

    av[0] = ax;
    av[1] = ay;
    av[2] = az;
    vec3_normalize_internal(axis, av);

    radians = angle * GL_DEG_TO_RAD;
    sine = gl_sinf(radians);
    cosine = gl_cosf(radians);
    ab = axis[0] * axis[1] * (1.0f - cosine);
    bc = axis[1] * axis[2] * (1.0f - cosine);
    ca = axis[2] * axis[0] * (1.0f - cosine);

    m.matrix[0][3] = 0.0f;
    m.matrix[1][3] = 0.0f;
    m.matrix[2][3] = 0.0f;
    m.matrix[3][0] = 0.0f;
    m.matrix[3][1] = 0.0f;
    m.matrix[3][2] = 0.0f;
    m.matrix[3][3] = 1.0f;

    t = axis[0] * axis[0];
    m.matrix[0][0] = t + cosine * (1.0f - t);
    m.matrix[2][1] = bc - axis[0] * sine;
    m.matrix[1][2] = bc + axis[0] * sine;

    t = axis[1] * axis[1];
    m.matrix[1][1] = t + cosine * (1.0f - t);
    m.matrix[2][0] = ca + axis[1] * sine;
    m.matrix[0][2] = ca - axis[1] * sine;

    t = axis[2] * axis[2];
    m.matrix[2][2] = t + cosine * (1.0f - t);
    m.matrix[1][0] = ab - axis[2] * sine;
    m.matrix[0][1] = ab + axis[2] * sine;

    cur = current_matrix();
    mat4_mult_internal(cur, &m, cur);
}

WASM_EXPORT void glFrustum(GLdouble left, GLdouble right,
                           GLdouble bottom, GLdouble top,
                           GLdouble zNear, GLdouble zFar) {
    GLmatrix m;
    GLdouble deltaX, deltaY, deltaZ;
    GLmatrix *cur;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    deltaX = right - left;
    deltaY = top - bottom;
    deltaZ = zFar - zNear;
    if (zNear <= 0.0 || zFar <= 0.0 ||
        deltaX == 0.0 || deltaY == 0.0 || deltaZ == 0.0) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }

    mat4_identity_internal(&m);
    m.matrix[0][0] = (GLfloat)(zNear * 2.0 / deltaX);
    m.matrix[1][1] = (GLfloat)(zNear * 2.0 / deltaY);
    m.matrix[2][0] = (GLfloat)((right + left) / deltaX);
    m.matrix[2][1] = (GLfloat)((top + bottom) / deltaY);
    m.matrix[2][2] = (GLfloat)(-(zFar + zNear) / deltaZ);
    m.matrix[2][3] = -1.0f;
    m.matrix[3][2] = (GLfloat)(-2.0 * zNear * zFar / deltaZ);
    m.matrix[3][3] = 0.0f;

    cur = current_matrix();
    mat4_mult_internal(cur, &m, cur);
}

WASM_EXPORT void glOrtho(GLdouble left, GLdouble right,
                         GLdouble bottom, GLdouble top,
                         GLdouble zNear, GLdouble zFar) {
    GLmatrix m;
    GLdouble deltaX, deltaY, deltaZ;
    GLmatrix *cur;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    deltaX = right - left;
    deltaY = top - bottom;
    deltaZ = zFar - zNear;
    if (deltaX == 0.0 || deltaY == 0.0 || deltaZ == 0.0) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }

    mat4_identity_internal(&m);
    m.matrix[0][0] = (GLfloat)(2.0 / deltaX);
    m.matrix[3][0] = (GLfloat)(-(right + left) / deltaX);
    m.matrix[1][1] = (GLfloat)(2.0 / deltaY);
    m.matrix[3][1] = (GLfloat)(-(top + bottom) / deltaY);
    m.matrix[2][2] = (GLfloat)(-2.0 / deltaZ);
    m.matrix[3][2] = (GLfloat)(-(zFar + zNear) / deltaZ);

    cur = current_matrix();
    mat4_mult_internal(cur, &m, cur);
}

WASM_EXPORT void glGetMatrixf(GLenum which, GLfloat out[16]) {
    const GLmatrix *src;
    int i, j;
    ensure_init();
    if (!out) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    switch (which) {
        case GL_MODELVIEW_MATRIX:  src = &g_ctx.modelview[g_ctx.modelviewTop]; break;
        case GL_PROJECTION_MATRIX: src = &g_ctx.projection[g_ctx.projectionTop]; break;
        case GL_TEXTURE_MATRIX:    src = &g_ctx.texture[g_ctx.textureTop]; break;
        default:
            set_error_internal(GL_INVALID_ENUM);
            return;
    }
    for (i = 0; i < 4; i++) {
        for (j = 0; j < 4; j++) {
            out[i * 4 + j] = src->matrix[i][j];
        }
    }
}

/* ---- GL state machine (so_attri.c, so_xform.c, so_get.c) ---- */

static GLboolean *cap_ptr(GLenum cap) {
    switch (cap) {
        case GL_BLEND:        return &g_ctx.blendEnabled;
        case GL_DEPTH_TEST:   return &g_ctx.depthTestEnabled;
        case GL_CULL_FACE:    return &g_ctx.cullFaceEnabled;
        case GL_SCISSOR_TEST: return &g_ctx.scissorTestEnabled;
        case GL_ALPHA_TEST:   return &g_ctx.alphaTestEnabled;
        case GL_STENCIL_TEST: return &g_ctx.stencilTestEnabled;
        case GL_FOG:          return &g_ctx.fogEnabled;
        case GL_LIGHTING:     return &g_ctx.lightingEnabled;
        case GL_NORMALIZE:    return &g_ctx.normalizeEnabled;
        case GL_DITHER:       return &g_ctx.ditherEnabled;
        default:              return NULL;
    }
}

WASM_EXPORT void glEnable(GLenum cap) {
    GLboolean *p;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    p = cap_ptr(cap);
    if (!p) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    *p = GL_TRUE;
}

WASM_EXPORT void glDisable(GLenum cap) {
    GLboolean *p;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    p = cap_ptr(cap);
    if (!p) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    *p = GL_FALSE;
}

WASM_EXPORT GLboolean glIsEnabled(GLenum cap) {
    GLboolean *p;
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return GL_FALSE;
    }
    p = cap_ptr(cap);
    if (!p) {
        set_error_internal(GL_INVALID_ENUM);
        return GL_FALSE;
    }
    return *p;
}

static BOOL is_valid_blend_src(GLenum sfactor) {
    switch (sfactor) {
        case GL_ZERO:
        case GL_ONE:
        case GL_DST_COLOR:
        case GL_ONE_MINUS_DST_COLOR:
        case GL_SRC_ALPHA:
        case GL_ONE_MINUS_SRC_ALPHA:
        case GL_DST_ALPHA:
        case GL_ONE_MINUS_DST_ALPHA:
        case GL_SRC_ALPHA_SATURATE:
            return TRUE;
        default:
            return FALSE;
    }
}

static BOOL is_valid_blend_dst(GLenum dfactor) {
    switch (dfactor) {
        case GL_ZERO:
        case GL_ONE:
        case GL_SRC_COLOR:
        case GL_ONE_MINUS_SRC_COLOR:
        case GL_SRC_ALPHA:
        case GL_ONE_MINUS_SRC_ALPHA:
        case GL_DST_ALPHA:
        case GL_ONE_MINUS_DST_ALPHA:
            return TRUE;
        default:
            return FALSE;
    }
}

static BOOL is_valid_cmp_func(GLenum func) {
    return (func >= GL_NEVER && func <= GL_ALWAYS);
}

WASM_EXPORT void glBlendFunc(GLenum sfactor, GLenum dfactor) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (!is_valid_blend_src(sfactor) || !is_valid_blend_dst(dfactor)) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    g_ctx.blendSrc = sfactor;
    g_ctx.blendDst = dfactor;
}

WASM_EXPORT void glDepthFunc(GLenum func) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (!is_valid_cmp_func(func)) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    g_ctx.depthFunc = func;
}

WASM_EXPORT void glDepthMask(GLboolean flag) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    g_ctx.depthMask = flag ? GL_TRUE : GL_FALSE;
}

WASM_EXPORT void glCullFace(GLenum mode) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (mode != GL_FRONT && mode != GL_BACK && mode != GL_FRONT_AND_BACK) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    g_ctx.cullFaceMode = mode;
}

WASM_EXPORT void glFrontFace(GLenum mode) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (mode != GL_CW && mode != GL_CCW) {
        set_error_internal(GL_INVALID_ENUM);
        return;
    }
    g_ctx.frontFace = mode;
}

WASM_EXPORT void glViewport(GLint x, GLint y, GLsizei width, GLsizei height) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (width < 0 || height < 0) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    g_ctx.vpX = x;
    g_ctx.vpY = y;
    g_ctx.vpW = width;
    g_ctx.vpH = height;
}

WASM_EXPORT void glDepthRange(GLclampd zNear, GLclampd zFar) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    g_ctx.depthNear = gl_clampf((GLfloat)zNear, 0.0f, 1.0f);
    g_ctx.depthFar = gl_clampf((GLfloat)zFar, 0.0f, 1.0f);
}

WASM_EXPORT void glScissor(GLint x, GLint y, GLsizei width, GLsizei height) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    if (width < 0 || height < 0) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    g_ctx.scX = x;
    g_ctx.scY = y;
    g_ctx.scW = width;
    g_ctx.scH = height;
}

WASM_EXPORT void glClearColor(GLclampf red, GLclampf green, GLclampf blue, GLclampf alpha) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    g_ctx.clearColor[0] = gl_clampf(red, 0.0f, 1.0f);
    g_ctx.clearColor[1] = gl_clampf(green, 0.0f, 1.0f);
    g_ctx.clearColor[2] = gl_clampf(blue, 0.0f, 1.0f);
    g_ctx.clearColor[3] = gl_clampf(alpha, 0.0f, 1.0f);
}

WASM_EXPORT void glClearDepth(GLclampd depth) {
    ensure_init();
    if (g_ctx.inBegin) {
        set_error_internal(GL_INVALID_OPERATION);
        return;
    }
    g_ctx.clearDepth = gl_clampf((GLfloat)depth, 0.0f, 1.0f);
}

WASM_EXPORT void glGetIntegerv(GLenum pname, GLint *params) {
    ensure_init();
    if (!params) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    switch (pname) {
        case GL_MATRIX_MODE:            params[0] = (GLint)g_ctx.matrixMode; break;
        case GL_MODELVIEW_STACK_DEPTH:  params[0] = (GLint)(g_ctx.modelviewTop + 1u); break;
        case GL_PROJECTION_STACK_DEPTH: params[0] = (GLint)(g_ctx.projectionTop + 1u); break;
        case GL_TEXTURE_STACK_DEPTH:    params[0] = (GLint)(g_ctx.textureTop + 1u); break;
        case GL_BLEND_SRC:              params[0] = (GLint)g_ctx.blendSrc; break;
        case GL_BLEND_DST:              params[0] = (GLint)g_ctx.blendDst; break;
        case GL_DEPTH_FUNC:             params[0] = (GLint)g_ctx.depthFunc; break;
        case GL_CULL_FACE_MODE:         params[0] = (GLint)g_ctx.cullFaceMode; break;
        case GL_FRONT_FACE:             params[0] = (GLint)g_ctx.frontFace; break;
        case GL_DEPTH_WRITEMASK:        params[0] = (GLint)g_ctx.depthMask; break;
        case GL_VIEWPORT:
            params[0] = g_ctx.vpX; params[1] = g_ctx.vpY;
            params[2] = g_ctx.vpW; params[3] = g_ctx.vpH;
            break;
        case GL_SCISSOR_BOX:
            params[0] = g_ctx.scX; params[1] = g_ctx.scY;
            params[2] = g_ctx.scW; params[3] = g_ctx.scH;
            break;
        default:
            set_error_internal(GL_INVALID_ENUM);
            break;
    }
}

WASM_EXPORT void glGetFloatv(GLenum pname, GLfloat *params) {
    ensure_init();
    if (!params) {
        set_error_internal(GL_INVALID_VALUE);
        return;
    }
    switch (pname) {
        case GL_MODELVIEW_MATRIX:
        case GL_PROJECTION_MATRIX:
        case GL_TEXTURE_MATRIX:
            glGetMatrixf(pname, params);
            break;
        case GL_COLOR_CLEAR_VALUE:
            params[0] = g_ctx.clearColor[0];
            params[1] = g_ctx.clearColor[1];
            params[2] = g_ctx.clearColor[2];
            params[3] = g_ctx.clearColor[3];
            break;
        case GL_DEPTH_CLEAR_VALUE:
            params[0] = g_ctx.clearDepth;
            break;
        case GL_DEPTH_RANGE:
            params[0] = g_ctx.depthNear;
            params[1] = g_ctx.depthFar;
            break;
        default:
            set_error_internal(GL_INVALID_ENUM);
            break;
    }
}

/* ---- Vertex transform & homogeneous clipping (so_xform.c, so_clip.c) ---- */

static void transform_vec4(GLfloat out[4], const GLmatrix *m, const GLfloat v[4]) {
    GLfloat x = v[0], y = v[1], z = v[2], w = v[3];
    out[0] = x * m->matrix[0][0] + y * m->matrix[1][0] + z * m->matrix[2][0] + w * m->matrix[3][0];
    out[1] = x * m->matrix[0][1] + y * m->matrix[1][1] + z * m->matrix[2][1] + w * m->matrix[3][1];
    out[2] = x * m->matrix[0][2] + y * m->matrix[1][2] + z * m->matrix[2][2] + w * m->matrix[3][2];
    out[3] = x * m->matrix[0][3] + y * m->matrix[1][3] + z * m->matrix[2][3] + w * m->matrix[3][3];
}

WASM_EXPORT void gl_transform_point4(GLfloat out[4], const GLfloat mat[16], const GLfloat v[4]) {
    GLfloat x = v[0], y = v[1], z = v[2], w = v[3];
    out[0] = x * mat[0] + y * mat[4] + z * mat[8]  + w * mat[12];
    out[1] = x * mat[1] + y * mat[5] + z * mat[9]  + w * mat[13];
    out[2] = x * mat[2] + y * mat[6] + z * mat[10] + w * mat[14];
    out[3] = x * mat[3] + y * mat[7] + z * mat[11] + w * mat[15];
}

WASM_EXPORT GLuint gl_clip_code(GLfloat x, GLfloat y, GLfloat z, GLfloat w) {
    GLuint code = 0u;
    if (x < -w) code |= GL_CLIP_NEG_X;
    if (x >  w) code |= GL_CLIP_POS_X;
    if (y < -w) code |= GL_CLIP_NEG_Y;
    if (y >  w) code |= GL_CLIP_POS_Y;
    if (z < -w) code |= GL_CLIP_NEG_Z;
    if (z >  w) code |= GL_CLIP_POS_Z;
    return code;
}

/*
 * Transform object-space (x, y, z, w) through modelview, projection,
 * perspective divide, viewport, and depthRange.
 * Writes clip[4] and win[3] (if non-null). Returns clip code mask.
 */
WASM_EXPORT GLuint gl_project_vertex(GLfloat x, GLfloat y, GLfloat z, GLfloat w,
                                     GLfloat clipOut[4], GLfloat winOut[3]) {
    GLfloat obj[4], eye[4], clip[4];
    GLuint code;
    ensure_init();
    obj[0] = x; obj[1] = y; obj[2] = z; obj[3] = w;
    transform_vec4(eye, &g_ctx.modelview[g_ctx.modelviewTop], obj);
    transform_vec4(clip, &g_ctx.projection[g_ctx.projectionTop], eye);
    if (clipOut) {
        clipOut[0] = clip[0];
        clipOut[1] = clip[1];
        clipOut[2] = clip[2];
        clipOut[3] = clip[3];
    }
    code = gl_clip_code(clip[0], clip[1], clip[2], clip[3]);
    if (winOut) {
        GLfloat invW = (clip[3] != 0.0f) ? (1.0f / clip[3]) : 0.0f;
        GLfloat ndcX = clip[0] * invW;
        GLfloat ndcY = clip[1] * invW;
        GLfloat ndcZ = clip[2] * invW;
        winOut[0] = (GLfloat)g_ctx.vpX + (ndcX * 0.5f + 0.5f) * (GLfloat)g_ctx.vpW;
        winOut[1] = (GLfloat)g_ctx.vpY + (ndcY * 0.5f + 0.5f) * (GLfloat)g_ctx.vpH;
        winOut[2] = g_ctx.depthNear + (ndcZ * 0.5f + 0.5f) * (g_ctx.depthFar - g_ctx.depthNear);
    }
    return code;
}

static GLfloat plane_dist(const GLclipVertex *v, GLuint plane) {
    switch (plane) {
        case 0: return v->w + v->x;  /* x >= -w */
        case 1: return v->w - v->x;  /* x <=  w */
        case 2: return v->w + v->y;  /* y >= -w */
        case 3: return v->w - v->y;  /* y <=  w */
        case 4: return v->w + v->z;  /* z >= -w */
        default: return v->w - v->z; /* z <=  w */
    }
}

static void clip_lerp(GLclipVertex *dst, const GLclipVertex *a,
                      const GLclipVertex *b, GLfloat t) {
    dst->x = t * (a->x - b->x) + b->x;
    dst->y = t * (a->y - b->y) + b->y;
    dst->z = t * (a->z - b->z) + b->z;
    dst->w = t * (a->w - b->w) + b->w;
    dst->r = t * (a->r - b->r) + b->r;
    dst->g = t * (a->g - b->g) + b->g;
    dst->b = t * (a->b - b->b) + b->b;
    dst->a = t * (a->a - b->a) + b->a;
}

/*
 * Homogeneous Sutherland-Hodgman clip against all 6 frustum planes.
 * Each vertex has 8 floats: x, y, z, w, r, g, b, a.
 * Returns clipped vertex count (0 if completely culled).
 */
WASM_EXPORT GLint gl_clip_polygon_clipspace(const GLfloat *inVerts8, GLint inCount,
                                            GLfloat *outVerts8, GLint maxOut) {
    GLclipVertex *src = g_clipBufA;
    GLclipVertex *dst = g_clipBufB;
    GLint count = inCount;
    GLint i;
    GLuint plane;

    if (!inVerts8 || !outVerts8 || inCount < 3 || maxOut <= 0) return 0;
    if (count > (GLint)MAX_CLIP_VERTS) count = (GLint)MAX_CLIP_VERTS;

    for (i = 0; i < count; i++) {
        src[i].x = inVerts8[i * 8 + 0];
        src[i].y = inVerts8[i * 8 + 1];
        src[i].z = inVerts8[i * 8 + 2];
        src[i].w = inVerts8[i * 8 + 3];
        src[i].r = inVerts8[i * 8 + 4];
        src[i].g = inVerts8[i * 8 + 5];
        src[i].b = inVerts8[i * 8 + 6];
        src[i].a = inVerts8[i * 8 + 7];
    }

    for (plane = 0; plane < 6u; plane++) {
        GLint outCount = 0;
        const GLclipVertex *prev;
        GLfloat prevD;
        if (count == 0) return 0;
        prev = &src[count - 1];
        prevD = plane_dist(prev, plane);

        for (i = 0; i < count; i++) {
            const GLclipVertex *curr = &src[i];
            GLfloat currD = plane_dist(curr, plane);
            BOOL prevIn = (prevD >= 0.0f);
            BOOL currIn = (currD >= 0.0f);

            if (currIn) {
                if (!prevIn && outCount < (GLint)MAX_CLIP_VERTS) {
                    GLfloat denom = prevD - currD;
                    GLfloat t = (denom != 0.0f) ? (prevD / denom) : 0.0f;
                    clip_lerp(&dst[outCount++], curr, prev, t);
                }
                if (outCount < (GLint)MAX_CLIP_VERTS) {
                    dst[outCount++] = *curr;
                }
            } else if (prevIn && outCount < (GLint)MAX_CLIP_VERTS) {
                GLfloat denom = prevD - currD;
                GLfloat t = (denom != 0.0f) ? (prevD / denom) : 0.0f;
                clip_lerp(&dst[outCount++], curr, prev, t);
            }

            prev = curr;
            prevD = currD;
        }

        {
            GLclipVertex *tmp = src;
            src = dst;
            dst = tmp;
        }
        count = outCount;
    }

    if (count > maxOut) count = maxOut;
    for (i = 0; i < count; i++) {
        outVerts8[i * 8 + 0] = src[i].x;
        outVerts8[i * 8 + 1] = src[i].y;
        outVerts8[i * 8 + 2] = src[i].z;
        outVerts8[i * 8 + 3] = src[i].w;
        outVerts8[i * 8 + 4] = src[i].r;
        outVerts8[i * 8 + 5] = src[i].g;
        outVerts8[i * 8 + 6] = src[i].b;
        outVerts8[i * 8 + 7] = src[i].a;
    }
    return count;
}

/* Homogeneous line clipping against the 6 frustum planes. Returns TRUE if visible. */
WASM_EXPORT BOOL gl_clip_line_clipspace(GLfloat p0[4], GLfloat p1[4]) {
    GLfloat t0 = 0.0f, t1 = 1.0f;
    GLfloat dx = p1[0] - p0[0];
    GLfloat dy = p1[1] - p0[1];
    GLfloat dz = p1[2] - p0[2];
    GLfloat dw = p1[3] - p0[3];
    GLuint plane;

    for (plane = 0; plane < 6u; plane++) {
        GLfloat num, den;
        switch (plane) {
            case 0: num = p0[3] + p0[0]; den = -(dw + dx); break;
            case 1: num = p0[3] - p0[0]; den = -(dw - dx); break;
            case 2: num = p0[3] + p0[1]; den = -(dw + dy); break;
            case 3: num = p0[3] - p0[1]; den = -(dw - dy); break;
            case 4: num = p0[3] + p0[2]; den = -(dw + dz); break;
            default: num = p0[3] - p0[2]; den = -(dw - dz); break;
        }
        if (den == 0.0f) {
            if (num < 0.0f) return FALSE;
        } else {
            GLfloat t = num / den;
            if (den > 0.0f) {
                if (t < t0) return FALSE;
                if (t < t1) t1 = t;
            } else {
                if (t > t1) return FALSE;
                if (t > t0) t0 = t;
            }
        }
    }

    if (t1 < t0) return FALSE;
    {
        GLfloat q0x = p0[0] + t0 * dx, q0y = p0[1] + t0 * dy, q0z = p0[2] + t0 * dz, q0w = p0[3] + t0 * dw;
        GLfloat q1x = p0[0] + t1 * dx, q1y = p0[1] + t1 * dy, q1z = p0[2] + t1 * dz, q1w = p0[3] + t1 * dw;
        p0[0] = q0x; p0[1] = q0y; p0[2] = q0z; p0[3] = q0w;
        p1[0] = q1x; p1[1] = q1y; p1[2] = q1z; p1[3] = q1w;
    }
    return TRUE;
}

/* ---- Software raster edge, cull, scissor, depth, and blend helpers ---- */

/* Exact NT 5.1 depth test semantics from server/soft/so_zfunc.c */
WASM_EXPORT GLboolean gl_depth_test_u32(GLuint z, GLuint *zfb, GLenum func, GLboolean writeMask) {
    GLboolean pass = GL_FALSE;
    if (!zfb) return GL_FALSE;
    switch (func) {
        case GL_NEVER:    pass = GL_FALSE; break;
        case GL_LESS:     pass = (z <  *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_EQUAL:    pass = (z == *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_LEQUAL:   pass = (z <= *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_GREATER:  pass = (z >  *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_NOTEQUAL: pass = (z != *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_GEQUAL:   pass = (z >= *zfb) ? GL_TRUE : GL_FALSE; break;
        case GL_ALWAYS:   pass = GL_TRUE; break;
        default:          pass = GL_FALSE; break;
    }
    if (pass && writeMask) {
        *zfb = z;
    }
    return pass;
}

/* Exact NT 5.1 blend factor evaluation from server/soft/so_blend.c */
static void eval_blend_factor(GLfloat out[4], GLenum factor,
                              const GLfloat src[4], const GLfloat dst[4]) {
    GLfloat f;
    switch (factor) {
        case GL_ZERO:
            out[0] = 0.0f; out[1] = 0.0f; out[2] = 0.0f; out[3] = 0.0f;
            break;
        case GL_ONE:
            out[0] = 1.0f; out[1] = 1.0f; out[2] = 1.0f; out[3] = 1.0f;
            break;
        case GL_SRC_COLOR:
            out[0] = src[0]; out[1] = src[1]; out[2] = src[2]; out[3] = src[3];
            break;
        case GL_ONE_MINUS_SRC_COLOR:
            out[0] = 1.0f - src[0]; out[1] = 1.0f - src[1];
            out[2] = 1.0f - src[2]; out[3] = 1.0f - src[3];
            break;
        case GL_DST_COLOR:
            out[0] = dst[0]; out[1] = dst[1]; out[2] = dst[2]; out[3] = dst[3];
            break;
        case GL_ONE_MINUS_DST_COLOR:
            out[0] = 1.0f - dst[0]; out[1] = 1.0f - dst[1];
            out[2] = 1.0f - dst[2]; out[3] = 1.0f - dst[3];
            break;
        case GL_SRC_ALPHA:
            out[0] = src[3]; out[1] = src[3]; out[2] = src[3]; out[3] = src[3];
            break;
        case GL_ONE_MINUS_SRC_ALPHA:
            f = 1.0f - src[3];
            out[0] = f; out[1] = f; out[2] = f; out[3] = f;
            break;
        case GL_DST_ALPHA:
            out[0] = dst[3]; out[1] = dst[3]; out[2] = dst[3]; out[3] = dst[3];
            break;
        case GL_ONE_MINUS_DST_ALPHA:
            f = 1.0f - dst[3];
            out[0] = f; out[1] = f; out[2] = f; out[3] = f;
            break;
        case GL_SRC_ALPHA_SATURATE:
            f = (src[3] < (1.0f - dst[3])) ? src[3] : (1.0f - dst[3]);
            out[0] = f; out[1] = f; out[2] = f; out[3] = 1.0f;
            break;
        default:
            out[0] = 0.0f; out[1] = 0.0f; out[2] = 0.0f; out[3] = 0.0f;
            break;
    }
}

WASM_EXPORT void gl_blend_rgba(GLfloat out[4], const GLfloat src[4], const GLfloat dst[4],
                               GLenum sfactor, GLenum dfactor) {
    GLfloat sf[4], df[4];
    int i;
    eval_blend_factor(sf, sfactor, src, dst);
    eval_blend_factor(df, dfactor, src, dst);
    for (i = 0; i < 4; i++) {
        out[i] = gl_clampf(src[i] * sf[i] + dst[i] * df[i], 0.0f, 1.0f);
    }
}

WASM_EXPORT GLfloat gl_edge_function(GLfloat ax, GLfloat ay,
                                     GLfloat bx, GLfloat by,
                                     GLfloat px, GLfloat py) {
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

WASM_EXPORT GLboolean gl_is_front_facing(GLfloat x0, GLfloat y0,
                                         GLfloat x1, GLfloat y1,
                                         GLfloat x2, GLfloat y2) {
    GLfloat area2;
    ensure_init();
    area2 = gl_edge_function(x0, y0, x1, y1, x2, y2);
    if (g_ctx.frontFace == GL_CCW) {
        return (area2 >= 0.0f) ? GL_TRUE : GL_FALSE;
    }
    return (area2 <= 0.0f) ? GL_TRUE : GL_FALSE;
}

WASM_EXPORT GLboolean gl_should_cull_triangle(GLfloat x0, GLfloat y0,
                                              GLfloat x1, GLfloat y1,
                                              GLfloat x2, GLfloat y2) {
    GLboolean front;
    ensure_init();
    if (!g_ctx.cullFaceEnabled) return GL_FALSE;
    if (g_ctx.cullFaceMode == GL_FRONT_AND_BACK) return GL_TRUE;
    front = gl_is_front_facing(x0, y0, x1, y1, x2, y2);
    if (g_ctx.cullFaceMode == GL_FRONT) return front;
    return front ? GL_FALSE : GL_TRUE;
}

WASM_EXPORT GLboolean gl_scissor_test_pixel(GLint x, GLint y) {
    ensure_init();
    if (x < g_ctx.vpX || y < g_ctx.vpY ||
        x >= g_ctx.vpX + g_ctx.vpW || y >= g_ctx.vpY + g_ctx.vpH) {
        return GL_FALSE;
    }
    if (!g_ctx.scissorTestEnabled) return GL_TRUE;
    if (x < g_ctx.scX || y < g_ctx.scY ||
        x >= g_ctx.scX + g_ctx.scW || y >= g_ctx.scY + g_ctx.scH) {
        return GL_FALSE;
    }
    return GL_TRUE;
}

/* Pack 8-bit channels as 0xAARRGGBB (BYTE params avoid wasm32 signext). */
WASM_EXPORT DWORD gl_pack_argb8(BYTE r, BYTE g, BYTE b, BYTE a) {
    return ((DWORD)a << 24) | ((DWORD)r << 16) | ((DWORD)g << 8) | (DWORD)b;
}

/* ---- Pixel format tables & selection (server/generic/pixelfmt.c) ---- */

static const BYTE g_aabPixelBits[BMF_COUNT][4] = {
    {24, 32, 16, 8}, /* error */
    {24, 32, 16, 8}, /* 1 bpp */
    {24, 32, 16, 8}, /* 4 bpp */
    {24, 32, 16, 4}, /* 8 bpp */
    {24, 32,  8, 4}, /* 16 bpp */
    {32, 16,  8, 4}, /* 24 bpp */
    {24, 16,  8, 4}  /* 32 bpp */
};

static const BYTE g_abPixelType[MAX_GENERIC_PFD] = {
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX,
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX,
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX,
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX,
    PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA, PFD_TYPE_RGBA,
    PFD_TYPE_COLORINDEX, PFD_TYPE_COLORINDEX
};

static UINT bpp_to_bmf(BYTE bpp) {
    switch (bpp) {
        case 4:  return BMF_4BPP;
        case 8:  return BMF_8BPP;
        case 16: return BMF_16BPP;
        case 24: return BMF_24BPP;
        case 32: return BMF_32BPP;
        default: return BMF_32BPP;
    }
}

static void fill_rgb_shifts(PIXELFORMATDESCRIPTOR *ppfd, BYTE bpp) {
    switch (bpp) {
        case 4:
            ppfd->cRedBits = 1; ppfd->cRedShift = 0;
            ppfd->cGreenBits = 1; ppfd->cGreenShift = 1;
            ppfd->cBlueBits = 1; ppfd->cBlueShift = 2;
            break;
        case 8:
            ppfd->cRedBits = 3; ppfd->cRedShift = 0;
            ppfd->cGreenBits = 3; ppfd->cGreenShift = 3;
            ppfd->cBlueBits = 2; ppfd->cBlueShift = 6;
            break;
        case 16:
            ppfd->cRedBits = 5; ppfd->cRedShift = 10;
            ppfd->cGreenBits = 5; ppfd->cGreenShift = 5;
            ppfd->cBlueBits = 5; ppfd->cBlueShift = 0;
            break;
        case 24:
        case 32:
        default:
            ppfd->cRedBits = 8; ppfd->cRedShift = 16;
            ppfd->cGreenBits = 8; ppfd->cGreenShift = 8;
            ppfd->cBlueBits = 8; ppfd->cBlueShift = 0;
            break;
    }
}

WASM_EXPORT void wglSetDisplayBpp(BYTE bpp) {
    ensure_init();
    g_ctx.displayBpp = bpp;
}

WASM_EXPORT INT wglDescribePixelFormat(HDC hdc, INT ipfd, UINT cjpfd,
                                       PIXELFORMATDESCRIPTOR *ppfd) {
    BYTE nativeBpp;
    UINT bmf;
    BYTE colorBits;
    BOOL isNative;
    INT sub;
    (void)hdc;

    ensure_init();
    if (cjpfd == 0 || ppfd == NULL) {
        return MAX_GENERIC_PFD;
    }
    if (cjpfd < sizeof(PIXELFORMATDESCRIPTOR)) {
        return 0;
    }
    if (ipfd < MIN_GENERIC_PFD || ipfd > MAX_GENERIC_PFD) {
        return 0;
    }

    gl_memset_zero(ppfd, sizeof(PIXELFORMATDESCRIPTOR));
    ppfd->nSize = sizeof(PIXELFORMATDESCRIPTOR);
    ppfd->nVersion = 1;
    ppfd->iLayerType = PFD_MAIN_PLANE;
    ppfd->iPixelType = g_abPixelType[ipfd - 1];

    nativeBpp = g_ctx.displayBpp;
    bmf = bpp_to_bmf(nativeBpp);

    if (ipfd <= MAX_NATIVE_GENERIC_PFD) {
        isNative = TRUE;
        colorBits = nativeBpp;
        sub = ipfd - 1;
        ppfd->dwFlags = PFD_DRAW_TO_WINDOW | PFD_DRAW_TO_BITMAP |
                        PFD_SUPPORT_OPENGL | PFD_GENERIC_FORMAT;
        if ((sub == 2 || sub == 3 || sub == 6 || sub == 7 || sub == 10 || sub == 11)) {
            ppfd->dwFlags |= PFD_DOUBLEBUFFER;
        } else {
            ppfd->dwFlags |= PFD_SUPPORT_GDI;
        }
        ppfd->cDepthBits = (sub & 1) ? 16 : 32;
        if (ppfd->iPixelType == PFD_TYPE_RGBA && sub >= 4 && sub <= 7) {
            ppfd->cAlphaBits = 8;
        }
    } else {
        INT nonNativeIdx = ipfd - MAX_NATIVE_GENERIC_PFD - 1;
        INT group = nonNativeIdx / NON_NATIVE_PFD_GROUP;
        isNative = FALSE;
        sub = nonNativeIdx % NON_NATIVE_PFD_GROUP;
        colorBits = g_aabPixelBits[bmf][group];
        ppfd->dwFlags = PFD_DRAW_TO_BITMAP | PFD_SUPPORT_GDI |
                        PFD_SUPPORT_OPENGL | PFD_GENERIC_FORMAT;
        ppfd->cDepthBits = (sub & 1) ? 16 : 32;
        if (ppfd->iPixelType == PFD_TYPE_RGBA && sub >= 2 && sub <= 3) {
            ppfd->cAlphaBits = 8;
        }
    }

    (void)isNative;
    ppfd->cColorBits = colorBits;
    if (colorBits <= 8) {
        ppfd->dwFlags |= PFD_NEED_PALETTE;
    }
    if (ppfd->iPixelType == PFD_TYPE_RGBA) {
        fill_rgb_shifts(ppfd, colorBits);
        if (ppfd->cAlphaBits) {
            ppfd->cAlphaShift = (colorBits == 32) ? 24 : 0;
        }
        ppfd->cAccumBits = 64;
        ppfd->cAccumRedBits = 16;
        ppfd->cAccumGreenBits = 16;
        ppfd->cAccumBlueBits = 16;
        ppfd->cAccumAlphaBits = 16;
    }
    ppfd->cStencilBits = 8;
    return MAX_GENERIC_PFD;
}

/* Exact NT 5.1 scoring from wglChoosePixelFormat (pixelfmt.c:2022-2150). */
WASM_EXPORT INT wglScorePixelFormat(const PIXELFORMATDESCRIPTOR *pfdIn,
                                    const PIXELFORMATDESCRIPTOR *pfdCurrent) {
    INT iScore = 0;
    if (!pfdIn || !pfdCurrent) return -1;

    if (pfdIn->iPixelType == pfdCurrent->iPixelType)
        iScore += PFD_PIXEL_TYPE_SCORE;

    if ((pfdIn->cColorBits == 0) || (pfdIn->cColorBits == pfdCurrent->cColorBits))
        iScore += PFD_BUFFER_SCORE1;
    else if (pfdIn->cColorBits < pfdCurrent->cColorBits)
        iScore += PFD_BUFFER_SCORE2;
    else if (pfdCurrent->cColorBits != 0)
        iScore += PFD_BUFFER_SCORE3;

    if (!(pfdIn->dwFlags & PFD_DRAW_TO_WINDOW) || (pfdCurrent->dwFlags & PFD_DRAW_TO_WINDOW))
        iScore += PFD_DRAW_TO_WINDOW_SCORE;

    if (!(pfdIn->dwFlags & PFD_DRAW_TO_BITMAP) || (pfdCurrent->dwFlags & PFD_DRAW_TO_BITMAP))
        iScore += PFD_DRAW_TO_BITMAP_SCORE;

    if (!(pfdIn->dwFlags & PFD_SUPPORT_GDI) || (pfdCurrent->dwFlags & PFD_SUPPORT_GDI))
        iScore += PFD_SUPPORT_SCORE;

    if (!(pfdIn->dwFlags & PFD_SUPPORT_OPENGL) || (pfdCurrent->dwFlags & PFD_SUPPORT_OPENGL))
        iScore += PFD_SUPPORT_SCORE;

    if ((pfdIn->dwFlags & PFD_SUPPORT_DIRECTDRAW) == 0 ||
        (pfdCurrent->dwFlags & PFD_SUPPORT_DIRECTDRAW)) {
        iScore += PFD_SUPPORT_DDRAW_SCORE;
    }

    if (pfdCurrent->dwFlags & PFD_GENERIC_ACCELERATED)
        iScore += PFD_ACCEL_FORMAT_SCORE;
    else if (!(pfdCurrent->dwFlags & PFD_GENERIC_FORMAT))
        iScore += PFD_DEVICE_FORMAT_SCORE;

    if ((pfdIn->dwFlags & PFD_DOUBLEBUFFER_DONTCARE) ||
        ((pfdIn->dwFlags & PFD_DOUBLEBUFFER) == (pfdCurrent->dwFlags & PFD_DOUBLEBUFFER)))
        iScore += PFD_DOUBLEBUFFER_SCORE1;
    else if (pfdCurrent->dwFlags & PFD_DOUBLEBUFFER)
        iScore += PFD_DOUBLEBUFFER_SCORE2;

    if ((pfdIn->dwFlags & PFD_STEREO_DONTCARE) ||
        ((pfdIn->dwFlags & PFD_STEREO) == (pfdCurrent->dwFlags & PFD_STEREO)))
        iScore += PFD_STEREO_SCORE1;
    else if (pfdCurrent->dwFlags & PFD_STEREO)
        iScore += PFD_STEREO_SCORE2;

    if ((pfdIn->cAlphaBits == 0) || (pfdIn->cAlphaBits == pfdCurrent->cAlphaBits))
        iScore += PFD_BUFFER_SCORE1;
    else if (pfdIn->cAlphaBits < pfdCurrent->cAlphaBits)
        iScore += PFD_BUFFER_SCORE2;
    else if (pfdCurrent->cAlphaBits != 0)
        iScore += PFD_BUFFER_SCORE3;

    if ((pfdIn->cAccumBits == 0) || (pfdIn->cAccumBits == pfdCurrent->cAccumBits))
        iScore += PFD_BUFFER_SCORE1;
    else if (pfdIn->cAccumBits < pfdCurrent->cAccumBits)
        iScore += PFD_BUFFER_SCORE2;
    else if (pfdCurrent->cAccumBits != 0)
        iScore += PFD_BUFFER_SCORE3;

    if (pfdIn->dwFlags & PFD_DEPTH_DONTCARE) {
        if (pfdCurrent->cDepthBits == 0)
            iScore += PFD_BUFFER_SCORE1;
        else
            iScore += PFD_BUFFER_SCORE2;
    } else if (pfdCurrent->cDepthBits != 0) {
        if ((pfdIn->cDepthBits == 0) || (pfdIn->cDepthBits == pfdCurrent->cDepthBits))
            iScore += PFD_BUFFER_SCORE1;
        else if (pfdIn->cDepthBits < pfdCurrent->cDepthBits)
            iScore += PFD_BUFFER_SCORE2;
        else if (pfdCurrent->cDepthBits != 0)
            iScore += PFD_BUFFER_SCORE3;
    }

    if ((pfdIn->cStencilBits == 0) || (pfdIn->cStencilBits == pfdCurrent->cStencilBits))
        iScore += PFD_BUFFER_SCORE1;
    else if (pfdIn->cStencilBits < pfdCurrent->cStencilBits)
        iScore += PFD_BUFFER_SCORE2;
    else if (pfdCurrent->cStencilBits != 0)
        iScore += PFD_BUFFER_SCORE3;

    if ((pfdIn->cAuxBuffers == 0) || (pfdIn->cAuxBuffers == pfdCurrent->cAuxBuffers))
        iScore += PFD_BUFFER_SCORE1;
    else if (pfdIn->cAuxBuffers < pfdCurrent->cAuxBuffers)
        iScore += PFD_BUFFER_SCORE2;
    else if (pfdCurrent->cAuxBuffers != 0)
        iScore += PFD_BUFFER_SCORE3;

    return iScore;
}

WASM_EXPORT INT wglChoosePixelFormat(HDC hdc, const PIXELFORMATDESCRIPTOR *ppfd) {
    PIXELFORMATDESCRIPTOR pfdCurrent;
    INT ipfdBest = 1;
    INT iScoreBest = -1;
    INT ipfdMax;
    INT ipfd = 1;

    ensure_init();
    if (!ppfd) return 0;

    do {
        INT iScore;
        ipfdMax = wglDescribePixelFormat(hdc, ipfd, sizeof(PIXELFORMATDESCRIPTOR), &pfdCurrent);
        if (ipfdMax == 0) return 0;

        iScore = wglScorePixelFormat(ppfd, &pfdCurrent);
        if (iScore > iScoreBest) {
            iScoreBest = iScore;
            ipfdBest = ipfd;
        } else if (iScore == iScoreBest) {
            /* NT 5.1 z16 tie-breaker when caller asks for < 16 depth bits. */
            if ((pfdCurrent.dwFlags & PFD_GENERIC_FORMAT) &&
                (ppfd->cDepthBits < 16 || (ppfd->dwFlags & PFD_DEPTH_DONTCARE)) &&
                (pfdCurrent.cDepthBits == 16) &&
                (ipfd == ipfdBest + 1)) {
                ipfdBest = ipfd;
            }
        }
        ipfd++;
    } while (ipfd <= ipfdMax);

    return ipfdBest;
}

WASM_EXPORT BOOL wglSetPixelFormat(HDC hdc, INT ipfd, const PIXELFORMATDESCRIPTOR *ppfd) {
    PIXELFORMATDESCRIPTOR pfdCheck;
    (void)hdc;
    (void)ppfd;
    ensure_init();
    if (ipfd < MIN_GENERIC_PFD || ipfd > MAX_GENERIC_PFD) return FALSE;
    if (wglDescribePixelFormat(hdc, ipfd, sizeof(pfdCheck), &pfdCheck) == 0) return FALSE;
    g_ctx.currentPixelFormat = ipfd;
    return TRUE;
}

WASM_EXPORT INT wglGetPixelFormat(HDC hdc) {
    (void)hdc;
    ensure_init();
    return g_ctx.currentPixelFormat;
}

/* Scratch arena pointer helper so JS callers can stage structs/arrays cleanly. */
static uint8_t g_ioArena[4096];

WASM_EXPORT uint32_t gl_get_io_arena(void) {
    return (uint32_t)(uintptr_t)g_ioArena;
}
