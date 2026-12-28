/*
 * NT 5.1 (Windows XP) GDI Halftone Engine (windows/core/ntgdi/halftone)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - windows/core/ntgdi/inc/ht.h:             BMF_*, HTPAT_SIZE_*, ILLUMINANT_*
 *   - windows/core/ntgdi/halftone/ht/htapi.h:  INTENSITY_R/G/B, MIN/MAX_RGB_GAMMA,
 *                                              HT_CIE_SRGB, DefaultSolidDyesInfo
 *   - windows/core/ntgdi/halftone/ht/htapi.c:  HT_ComputeRGBGammaTable,
 *                                              HT_Get8BPPFormatPalette,
 *                                              HT_GammaCorrectPalette,
 *                                              HT_ConvertColorTable flags
 *   - windows/core/ntgdi/halftone/ht/htpat.c:  Cluster2x2..Cluster16x16,
 *                                              RotateHTPat45, RotateHTPatXY,
 *                                              ExpandHTPatX, ComputeHTCell
 *   - windows/core/ntgdi/halftone/ht/htmapclr.c: SinNumber, TintAngle,
 *                                              PRIM_CONTRAST, PRIM_BRIGHTNESS,
 *                                              PRIM_COLORFULNESS, PRIM_TINT
 *   - windows/core/ntgdi/halftone/ht/htmath.h: FD6 fixed-point definitions
 *   - windows/core/ntgdi/halftone/ht/htmath.c: MulFD6, DivFD6, U64DivU32RoundUp
 *   - windows/core/ntgdi/halftone/ht/htrender.c: ComputeBytesPerScanLine,
 *                                              ComputeByteOffset, IntersectRECTL
 *
 * Zero imports, static pools, no libc, no stubs, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UDECI4;
typedef int32_t  FD6;
typedef uint8_t  BOOL;

#define TRUE  ((BOOL)1)
#define FALSE ((BOOL)0)

/* ---- FD6 fixed-point constants (ht/htmath.h) ---- */

#define FD6_0       ((FD6)0)
#define FD6_1       ((FD6)1000000)
#define FD6_MAX     ((FD6)2147483647)
#define FD6_MIN     ((FD6)(-2147483647 - 1))
#define UDECI4_1    ((UDECI4)10000)

#define UDECI4ToFD6(x) ((FD6)((int64_t)(uint32_t)(x) * 100))

/* ---- Halftone API constants (ht/htapi.h, inc/ht.h) ---- */

#define MIN_RGB_GAMMA  100U
#define MAX_RGB_GAMMA  65500U
#define HT_DEF_GAMMA   22000U

#define INTENSITY_R    ((FD6)212674)
#define INTENSITY_G    ((FD6)715151)
#define INTENSITY_B    ((FD6)72175)

#define VGA256_R_IDX_MAX   5U
#define VGA256_G_IDX_MAX   5U
#define VGA256_B_IDX_MAX   5U
#define VGA256_CUBE_SIZE   216U

#define HTPAT_SIZE_2x2      0U
#define HTPAT_SIZE_2x2_M    1U
#define HTPAT_SIZE_4x4      2U
#define HTPAT_SIZE_4x4_M    3U
#define HTPAT_SIZE_6x6      4U
#define HTPAT_SIZE_6x6_M    5U
#define HTPAT_SIZE_8x8      6U
#define HTPAT_SIZE_8x8_M    7U
#define HTPAT_SIZE_10x10    8U
#define HTPAT_SIZE_10x10_M  9U
#define HTPAT_SIZE_12x12    10U
#define HTPAT_SIZE_12x12_M  11U
#define HTPAT_SIZE_14x14    12U
#define HTPAT_SIZE_14x14_M  13U
#define HTPAT_SIZE_16x16    14U
#define HTPAT_SIZE_16x16_M  15U
#define HTPAT_SIZE_STD_CNT  16U

#define MAX_BGR_IDX         0xFFFU
#define COUNT_PER_PAT       3U
#define SIZE_PER_PAT        (sizeof(WORD) * COUNT_PER_PAT)

#define BMF_1BPP            1U
#define BMF_4BPP            2U
#define BMF_8BPP            3U
#define BMF_16BPP           4U
#define BMF_24BPP           5U
#define BMF_32BPP           6U
#define BMF_4BPP_VGA16      255U
#define BMF_8BPP_VGA256     254U
#define BMF_16BPP_555       253U
#define BMF_16BPP_565       252U
#define BMF_HT_LAST         BMF_16BPP_565
#define BMF_8BPP_MONO       (BMF_HT_LAST - 1U)
#define BMF_8BPP_B332       (BMF_HT_LAST - 2U)
#define BMF_8BPP_L555       (BMF_HT_LAST - 3U)
#define BMF_8BPP_L666       (BMF_HT_LAST - 4U)
#define BMF_8BPP_K_B332     (BMF_HT_LAST - 5U)
#define BMF_8BPP_K_L555     (BMF_HT_LAST - 6U)
#define BMF_8BPP_K_L666     (BMF_HT_LAST - 7U)

#define CCTF_BW_ONLY        0x01U
#define CCTF_NEGATIVE       0x02U

/* ---- Static pools ---- */

#define HT_SCRATCH_SIZE     65536U
static BYTE g_ht_scratch[HT_SCRATCH_SIZE];

/* Cache of expanded 2D ordered dither cells (up to 16x16 bytes each) */
static BYTE g_cell_cache[HTPAT_SIZE_STD_CNT][16 * 16];
static BYTE g_cell_dim[HTPAT_SIZE_STD_CNT];
static BYTE g_cell_ready[HTPAT_SIZE_STD_CNT];

/* Temporary WORD matrix for RotateHTPat45 / RotateHTPatXY (16x16x3 WORDs) */
static WORD g_tmp_pat_a[16 * 16 * COUNT_PER_PAT];
static WORD g_tmp_pat_b[16 * 16 * COUNT_PER_PAT];

/* ---- Sin lookup table (ht/htmapclr.c) ---- */

static const FD6 g_sin_table[91] = {
          0,  17452,  34899,  52336,  69756,
      87156, 104528, 121869, 139173, 156434,
     173648, 190809, 207912, 224951, 241922,
     258819, 275637, 292372, 309017, 325568,
     342020, 358368, 374607, 390731, 406737,
     422618, 438371, 453990, 469472, 484810,
     500000, 515038, 529919, 544639, 559193,
     573576, 587785, 601815, 615661, 629320,
     642788, 656059, 669131, 681998, 694658,
     707107, 719340, 731354, 743145, 754710,
     766044, 777146, 788011, 798636, 809017,
     819152, 829038, 838671, 848048, 857167,
     866025, 874620, 882948, 891007, 898794,
     906308, 913545, 920505, 927184, 933580,
     939693, 945519, 951057, 956305, 961262,
     965926, 970296, 974370, 978148, 981627,
     984808, 987688, 990268, 992546, 994522,
     996195, 997564, 998630, 999391, 999848,
    1000000
};

/* ---- Standard clustered halftone matrices (ht/htpat.c) ---- */

static const BYTE g_cluster_2x2[2] = { 1, 2 };

static const BYTE g_cluster_4x4[8] = {
     7,  1,  2,  5,
     6,  3,  4,  8
};

static const BYTE g_cluster_6x6[18] = {
    12,  9,  6,  7, 10, 14,
    17,  5,  1,  2, 15, 18,
    11,  8,  3,  4, 13, 16
};

static const BYTE g_cluster_8x8[32] = {
    28, 18, 14,  5,  9, 16, 19, 21,
    29, 27,  1,  2,  6, 10, 22, 32,
    30, 26,  3,  4,  7, 11, 23, 31,
    25, 20, 13,  8, 12, 15, 17, 24
};

static const BYTE g_cluster_10x10[50] = {
    36, 28, 25, 21, 10, 11, 22, 26, 30, 38,
    45, 37, 20,  9,  1,  2, 12, 31, 42, 46,
    50, 41, 19,  8,  3,  4,  5, 40, 47, 49,
    43, 35, 18, 16,  7,  6, 13, 33, 44, 48,
    34, 27, 24, 17, 15, 14, 23, 29, 32, 39
};

static const BYTE g_cluster_12x12[72] = {
    50, 48, 39, 36, 32, 24, 13, 25, 33, 37, 41, 49,
    67, 59, 47, 31, 23, 12,  5, 14, 26, 42, 57, 61,
    70, 68, 53, 22, 11,  1,  2,  6, 15, 56, 62, 69,
    71, 64, 54, 21, 10,  3,  4,  7, 16, 55, 65, 72,
    63, 58, 44, 30, 20,  9,  8, 17, 27, 45, 60, 66,
    52, 43, 40, 35, 29, 19, 18, 28, 34, 38, 46, 51
};

static const BYTE g_cluster_14x14[98] = {
    76, 68, 58, 53, 48, 38, 23, 22, 37, 43, 47, 50, 54, 62,
    88, 82, 73, 59, 39, 24, 15, 14, 21, 36, 42, 55, 70, 78,
    94, 92, 83, 69, 25, 16, 12,  5, 13, 20, 35, 63, 79, 90,
    98, 97, 86, 74, 26, 11,  1,  2,  6, 19, 34, 75, 87, 95,
    96, 91, 81, 64, 27, 10,  3,  4,  7, 18, 33, 66, 84, 93,
    89, 80, 72, 56, 44, 28,  9,  8, 17, 32, 41, 60, 71, 85,
    77, 65, 57, 52, 49, 45, 29, 30, 31, 40, 46, 51, 61, 67
};

static const BYTE g_cluster_16x16[128] = {
     93,  82,  74,  67,  64,  60,  52,  33,  34,  35,  53,  61,  65,  69,  77,  94,
    110, 102,  87,  73,  59,  51,  32,  24,  13,  25,  36,  54,  70,  85,  97, 105,
    122, 115, 101,  81,  50,  31,  23,  12,   5,  14,  26,  37,  78,  98, 113, 117,
    127, 121, 109,  91,  49,  22,  11,   1,   2,   6,  15,  38,  89, 106, 118, 125,
    128, 119, 107,  92,  48,  21,  10,   3,   4,   7,  16,  39,  90, 111, 123, 126,
    120, 114,  99,  79,  47,  30,  20,   9,   8,  17,  27,  40,  83, 103, 116, 124,
    108, 100,  86,  71,  58,  46,  29,  19,  18,  28,  41,  55,  75,  88, 104, 112,
     95,  80,  72,  66,  63,  57,  45,  44,  43,  42,  56,  62,  68,  76,  84,  96
};

typedef struct _STDHTPAT {
    BYTE        dim;
    WORD        cb_src;
    const BYTE *pb_src;
} STDHTPAT;

static const STDHTPAT g_def_std_pat[8] = {
    {  2, (WORD)sizeof(g_cluster_2x2),   g_cluster_2x2   },
    {  4, (WORD)sizeof(g_cluster_4x4),   g_cluster_4x4   },
    {  6, (WORD)sizeof(g_cluster_6x6),   g_cluster_6x6   },
    {  8, (WORD)sizeof(g_cluster_8x8),   g_cluster_8x8   },
    { 10, (WORD)sizeof(g_cluster_10x10), g_cluster_10x10 },
    { 12, (WORD)sizeof(g_cluster_12x12), g_cluster_12x12 },
    { 14, (WORD)sizeof(g_cluster_14x14), g_cluster_14x14 },
    { 16, (WORD)sizeof(g_cluster_16x16), g_cluster_16x16 }
};

/* Standard 16-color VGA palette (RGB triplets, RGBI order) */
static const BYTE g_vga16_rgb[16][3] = {
    {   0,   0,   0 }, /*  0 black */
    { 128,   0,   0 }, /*  1 dark red */
    {   0, 128,   0 }, /*  2 dark green */
    { 128, 128,   0 }, /*  3 dark yellow */
    {   0,   0, 128 }, /*  4 dark blue */
    { 128,   0, 128 }, /*  5 dark magenta */
    {   0, 128, 128 }, /*  6 dark cyan */
    { 192, 192, 192 }, /*  7 light gray */
    { 128, 128, 128 }, /*  8 dark gray */
    { 255,   0,   0 }, /*  9 red */
    {   0, 255,   0 }, /* 10 green */
    { 255, 255,   0 }, /* 11 yellow */
    {   0,   0, 255 }, /* 12 blue */
    { 255,   0, 255 }, /* 13 magenta */
    {   0, 255, 255 }, /* 14 cyan */
    { 255, 255, 255 }  /* 15 white */
};

/* ---- Internal helpers ---- */

static void ht_memcpy(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void ht_memset(BYTE *dst, BYTE val, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = val;
    }
}

static FD6 clamp_fd6_01(FD6 x) {
    if (x < FD6_0) {
        return FD6_0;
    }
    if (x > FD6_1) {
        return FD6_1;
    }
    return x;
}

static BYTE rgb_8bpp_from_fd6(FD6 x) {
    int64_t v;
    x = clamp_fd6_01(x);
    v = ((int64_t)x * 255 + 500000) / 1000000;
    if (v < 0) {
        return 0;
    }
    if (v > 255) {
        return 255;
    }
    return (BYTE)v;
}

/* ---- FD6 fixed-point math (ht/htmath.c) ---- */

WASM_EXPORT
FD6 ht_mul_fd6(FD6 a, FD6 b) {
    int64_t prod = (int64_t)a * (int64_t)b;
    if (prod >= 0) {
        prod = (prod + 500000) / 1000000;
    } else {
        prod = (prod - 500000) / 1000000;
    }
    if (prod > (int64_t)FD6_MAX) {
        return FD6_MAX;
    }
    if (prod < (int64_t)FD6_MIN) {
        return FD6_MIN;
    }
    return (FD6)prod;
}

WASM_EXPORT
FD6 ht_div_fd6(FD6 dividend, FD6 divisor) {
    int64_t num;
    int64_t q;
    int64_t abs_div;
    int neg;

    if (divisor == 0) {
        return (dividend < 0) ? FD6_MAX : FD6_MIN;
    }
    if (dividend == 0) {
        return FD6_0;
    }
    if (divisor == FD6_1) {
        return dividend;
    }
    if (dividend == divisor) {
        return FD6_1;
    }

    neg = ((dividend < 0) != (divisor < 0));
    num = (dividend < 0) ? -(int64_t)dividend : (int64_t)dividend;
    abs_div = (divisor < 0) ? -(int64_t)divisor : (int64_t)divisor;
    num = num * 1000000;
    q = (num + (abs_div >> 1)) / abs_div;
    if (q > (int64_t)FD6_MAX) {
        q = (int64_t)FD6_MAX;
    }
    return neg ? (FD6)(-q) : (FD6)q;
}

/*
 * Natural logarithm ln(x) for x in FD6 (x > 0), returned in FD6.
 * Uses range reduction to [1, 2) via powers of 2 and the atanh series:
 *   ln(m) = 2 * (y + y^3/3 + y^5/5 + ...), y = (m - 1) / (m + 1)
 */
#define Q30_LN2   744261118LL  /* ln(2) * 2^30 */
#define Q30_ONE   (1LL << 30)

WASM_EXPORT
FD6 ht_log_fd6(FD6 x) {
    int64_t m;
    int64_t y;
    int64_t y2;
    int64_t term;
    int64_t sum;
    int64_t res;
    int k = 0;
    int i;

    if (x <= 0) {
        return FD6_MIN;
    }
    if (x == FD6_1) {
        return FD6_0;
    }

    /* Convert FD6 to Q30: m = x * 2^30 / 10^6 */
    m = ((int64_t)x * Q30_ONE) / 1000000LL;
    while (m >= (2LL * Q30_ONE)) {
        m >>= 1;
        k++;
    }
    while (m < Q30_ONE) {
        m <<= 1;
        k--;
    }

    /* y = (m - 1) / (m + 1) in Q30 */
    y = ((m - Q30_ONE) * Q30_ONE) / (m + Q30_ONE);
    y2 = (y * y) >> 30;
    term = y;
    sum = y;

    for (i = 3; i <= 25; i += 2) {
        term = (term * y2) >> 30;
        sum += term / i;
        if (term == 0) {
            break;
        }
    }

    res = (sum << 1) + ((int64_t)k * Q30_LN2);
    /* Convert Q30 back to FD6 */
    if (res >= 0) {
        res = (res * 1000000LL + (Q30_ONE >> 1)) / Q30_ONE;
    } else {
        res = -((-res * 1000000LL + (Q30_ONE >> 1)) / Q30_ONE);
    }
    if (res > (int64_t)FD6_MAX) {
        return FD6_MAX;
    }
    if (res < (int64_t)FD6_MIN) {
        return FD6_MIN;
    }
    return (FD6)res;
}

/*
 * Exponential exp(x) for x in FD6, returned in FD6.
 * Uses range reduction x = k*ln(2) + r, |r| <= ln(2)/2, and Taylor series.
 */
WASM_EXPORT
FD6 ht_exp_fd6(FD6 x) {
    int64_t xq;
    int64_t k;
    int64_t r;
    int64_t term;
    int64_t sum;
    int64_t res;
    int i;

    if (x == 0) {
        return FD6_1;
    }
    if (x > 7600000) {
        return FD6_MAX;
    }
    if (x < -15000000) {
        return FD6_0;
    }

    xq = ((int64_t)x * Q30_ONE) / 1000000LL;
    if (xq >= 0) {
        k = (xq + (Q30_LN2 >> 1)) / Q30_LN2;
    } else {
        k = -((-xq + (Q30_LN2 >> 1)) / Q30_LN2);
    }
    r = xq - k * Q30_LN2;

    term = Q30_ONE;
    sum = Q30_ONE;
    for (i = 1; i <= 20; i++) {
        term = (term * r) / ((int64_t)i * Q30_ONE);
        sum += term;
        if (term == 0) {
            break;
        }
    }

    if (k >= 0) {
        if (k > 11) {
            return FD6_MAX;
        }
        res = sum << k;
    } else {
        if (-k > 31) {
            return FD6_0;
        }
        res = sum >> (-k);
    }

    res = (res * 1000000LL + (Q30_ONE >> 1)) / Q30_ONE;
    if (res > (int64_t)FD6_MAX) {
        return FD6_MAX;
    }
    return (FD6)res;
}

/* Compute base^exp in FD6 for base >= 0 */
WASM_EXPORT
FD6 ht_pow_fd6(FD6 base, FD6 exp_val) {
    FD6 l;
    if (base <= 0) {
        return (exp_val == 0) ? FD6_1 : FD6_0;
    }
    if (base == FD6_1 || exp_val == 0) {
        return FD6_1;
    }
    if (exp_val == FD6_1) {
        return base;
    }
    l = ht_log_fd6(base);
    return ht_exp_fd6(ht_mul_fd6(l, exp_val));
}

/* Compute val^(1/gamma) in FD6, matching NT 5.1 Radical() used in gamma LUTs */
WASM_EXPORT
FD6 ht_radical_fd6(FD6 val, FD6 gamma) {
    FD6 inv_gamma;
    if (val <= 0) {
        return FD6_0;
    }
    if (val >= FD6_1) {
        return FD6_1;
    }
    if (gamma <= 0 || gamma == FD6_1) {
        return val;
    }
    inv_gamma = ht_div_fd6(FD6_1, gamma);
    return ht_pow_fd6(val, inv_gamma);
}

/* Exact port of TintAngle from ht/htmapclr.c */
WASM_EXPORT
void ht_tint_angle(LONG tint_adjust, LONG angle_step, FD6 *p_sin, FD6 *p_cos) {
    LONG major;
    LONG minor;
    BOOL pos_sin;
    BOOL pos_cos = TRUE;
    FD6 s;
    FD6 c;

    pos_sin = (tint_adjust <= 0) ? TRUE : FALSE;
    if (pos_sin) {
        tint_adjust = -tint_adjust;
        if (tint_adjust == 0) {
            if (p_sin) {
                *p_sin = FD6_0;
            }
            if (p_cos) {
                *p_cos = FD6_1;
            }
            return;
        }
    }

    if (tint_adjust > 100) {
        tint_adjust = 100;
    }
    if (angle_step < 1 || angle_step > 10) {
        angle_step = 10;
    }

    tint_adjust *= angle_step;
    if (tint_adjust >= 900) {
        tint_adjust = 1800L - tint_adjust;
        pos_cos = FALSE;
    }

    major = tint_adjust / 10L;
    minor = tint_adjust % 10L;

    s = g_sin_table[major];
    if (minor != 0 && major < 90) {
        s += (FD6)((((LONG)(g_sin_table[major + 1] - s) * minor) + 5L) / 10L);
    }
    if (p_sin) {
        *p_sin = pos_sin ? s : -s;
    }

    if (minor != 0) {
        minor = 10 - minor;
        major++;
    }
    major = 90 - major;
    if (major < 0) {
        major = 0;
    }
    if (major > 90) {
        major = 90;
    }

    c = g_sin_table[major];
    if (minor != 0 && major < 90) {
        c += (FD6)((((LONG)(g_sin_table[major + 1] - c) * minor) + 5L) / 10L);
    }
    if (p_cos) {
        *p_cos = pos_cos ? c : -c;
    }
}

/* Luminance using NT 5.1 INTENSITY_R/G/B weights (ht/htapi.h) */
WASM_EXPORT
FD6 ht_luminance_fd6(BYTE r, BYTE g, BYTE b) {
    int64_t lum = (int64_t)r * INTENSITY_R
                + (int64_t)g * INTENSITY_G
                + (int64_t)b * INTENSITY_B;
    return (FD6)((lum + 127) / 255);
}

WASM_EXPORT
BYTE ht_luminance_u8(BYTE r, BYTE g, BYTE b) {
    int64_t lum = (int64_t)r * INTENSITY_R
                + (int64_t)g * INTENSITY_G
                + (int64_t)b * INTENSITY_B;
    int64_t v = (lum + 500000) / 1000000;
    if (v < 0) {
        return 0;
    }
    if (v > 255) {
        return 255;
    }
    return (BYTE)v;
}

/* ---- Halftone pattern rotation & cell builders (ht/htpat.c) ---- */

WASM_EXPORT
void ht_rotate_pat_xy(
    const WORD *p_pat_src,
    WORD *p_pat_dst,
    UINT cx,
    UINT cy,
    UINT cy_next,
    UINT x,
    UINT y
) {
    UINT c_cx;
    UINT c_cy;
    UINT stride = cy_next * COUNT_PER_PAT;
    UINT row_words = cx * COUNT_PER_PAT;
    const WORD *src;
    WORD *dst;

    if (!p_pat_src || !p_pat_dst || cx == 0 || cy == 0) {
        return;
    }

    x %= cx;
    y %= cy;
    src = p_pat_src + (y * cy_next + x) * COUNT_PER_PAT;
    dst = p_pat_dst;
    c_cy = cy;

    while (c_cy--) {
        const WORD *pw_s = src;
        WORD *pw_d = dst;
        src += stride;
        dst += stride;

        c_cx = cx - x;
        while (c_cx--) {
            *pw_d = *pw_s;
            pw_s += COUNT_PER_PAT;
            pw_d += COUNT_PER_PAT;
        }

        pw_s -= row_words;
        c_cx = x;
        while (c_cx--) {
            *pw_d = *pw_s;
            pw_s += COUNT_PER_PAT;
            pw_d += COUNT_PER_PAT;
        }

        y++;
        if (y == cy) {
            y = 0;
            src -= cy * stride;
        }
    }
}

WASM_EXPORT
void ht_rotate_pat_45(
    const BYTE *p_pat_src,
    WORD *p_pat_dst,
    UINT cx,
    UINT cy,
    UINT c_max,
    UINT cy_next,
    UINT split_threshold
) {
    UINT y_loop;
    UINT x_loop;
    UINT cx_half;
    UINT c_add;
    UINT c_max2;
    UINT stride_words;
    UINT row_words;
    UINT dst2_off_words;

    if (!p_pat_src || !p_pat_dst || cx == 0 || cy == 0 || c_max == 0) {
        return;
    }
    if ((cx & 1U) || (cy & 1U)) {
        return;
    }

    c_add = c_max;
    c_max2 = c_max << 1;
    y_loop = cy >> 1;
    cx_half = cx >> 1;
    stride_words = cy_next * COUNT_PER_PAT;
    row_words = cx * COUNT_PER_PAT;
    dst2_off_words = (y_loop * cy_next + cx_half) * COUNT_PER_PAT;

    while (y_loop--) {
        WORD *pw1 = p_pat_dst;
        WORD *pw2 = p_pat_dst + dst2_off_words;
        p_pat_dst += stride_words;
        x_loop = cx;

        while (x_loop--) {
            UINT pat_src = ((((UINT)(*p_pat_src++) << 1) * MAX_BGR_IDX) + c_add);
            WORD w_pat = (WORD)(pat_src / c_max2);
            *pw1 = w_pat;
            *pw2 = (WORD)(split_threshold
                          ? ((pat_src - MAX_BGR_IDX) / c_max2)
                          : w_pat);
            pw1 += COUNT_PER_PAT;
            pw2 += COUNT_PER_PAT;

            if (x_loop == cx_half) {
                pw2 -= row_words;
            }
        }
    }
}

WASM_EXPORT
void ht_expand_pat_x(WORD *pw_src, UINT cx, UINT cy, UINT cx_exp) {
    UINT cb_cx;
    UINT cb_exp;

    if (!pw_src || cx == 0 || cy == 0 || cx_exp <= cx) {
        return;
    }

    cb_cx = cx * (UINT)SIZE_PER_PAT;
    cb_exp = cx_exp * (UINT)SIZE_PER_PAT;

    while (cy--) {
        BYTE *dst = ((BYTE *)pw_src) + cb_cx;
        UINT cb_rem = cb_exp - cb_cx;
        while (cb_rem > 0) {
            UINT cb_copy = (cb_rem > cb_cx) ? cb_cx : cb_rem;
            ht_memcpy(dst, (const BYTE *)pw_src, cb_copy);
            dst += cb_copy;
            cb_rem -= cb_copy;
        }
        pw_src = (WORD *)(((BYTE *)pw_src) + cb_exp);
    }
}

static UINT build_cached_cluster_cell(UINT ht_pat_idx) {
    const STDHTPAT *p_std;
    UINT dim;
    UINT x;
    UINT y;
    UINT rot_x;
    BYTE *dst;

    if (ht_pat_idx >= HTPAT_SIZE_STD_CNT) {
        return 0;
    }
    if (g_cell_ready[ht_pat_idx]) {
        return g_cell_dim[ht_pat_idx];
    }

    p_std = &g_def_std_pat[ht_pat_idx >> 1];
    dim = (UINT)p_std->dim;

    ht_memset((BYTE *)g_tmp_pat_a, 0, (UINT)(dim * dim * SIZE_PER_PAT));
    ht_memset((BYTE *)g_tmp_pat_b, 0, (UINT)(dim * dim * SIZE_PER_PAT));

    ht_rotate_pat_45(
        p_std->pb_src,
        g_tmp_pat_a,
        dim,
        dim,
        (UINT)p_std->cb_src,
        dim,
        (ht_pat_idx & 1U) ? 1U : 0U
    );

    rot_x = (ht_pat_idx & 1U) ? (dim >> 1) : 0U;
    ht_rotate_pat_xy(g_tmp_pat_a, g_tmp_pat_b, dim, dim, dim, rot_x, 0U);

    dst = g_cell_cache[ht_pat_idx];
    for (y = 0; y < dim; y++) {
        for (x = 0; x < dim; x++) {
            WORD w = g_tmp_pat_b[(y * dim + x) * COUNT_PER_PAT];
            UINT v = ((UINT)w * 255U + (MAX_BGR_IDX >> 1)) / MAX_BGR_IDX;
            dst[y * dim + x] = (BYTE)(v > 255U ? 255U : v);
        }
    }

    g_cell_dim[ht_pat_idx] = (BYTE)dim;
    g_cell_ready[ht_pat_idx] = 1U;
    return dim;
}

WASM_EXPORT
UINT ht_get_cell_dim(UINT ht_pat_idx) {
    if (ht_pat_idx >= HTPAT_SIZE_STD_CNT) {
        return 0;
    }
    return build_cached_cluster_cell(ht_pat_idx);
}

WASM_EXPORT
BYTE ht_get_cell_threshold(UINT ht_pat_idx, UINT x, UINT y) {
    UINT dim = build_cached_cluster_cell(ht_pat_idx);
    if (dim == 0) {
        return 128U;
    }
    return g_cell_cache[ht_pat_idx][(y % dim) * dim + (x % dim)];
}

WASM_EXPORT
UINT ht_build_cluster_cell(UINT ht_pat_idx, BYTE *out_thresholds, UINT out_cap) {
    UINT dim = build_cached_cluster_cell(ht_pat_idx);
    UINT count;
    if (dim == 0 || !out_thresholds) {
        return 0;
    }
    count = dim * dim;
    if (out_cap < count) {
        return 0;
    }
    ht_memcpy(out_thresholds, g_cell_cache[ht_pat_idx], count);
    return dim;
}

/* Recursive Bayer ordered dither matrix builder for size 2, 4, 8, or 16 */
WASM_EXPORT
UINT ht_build_bayer_cell(UINT size, BYTE *out_thresholds) {
    UINT cur;
    UINT x;
    UINT y;
    BYTE tmp[16 * 16];

    if (!out_thresholds) {
        return 0;
    }
    if (size != 2U && size != 4U && size != 8U && size != 16U) {
        return 0;
    }

    tmp[0] = 0;
    cur = 1U;
    while (cur < size) {
        UINT next = cur << 1;
        for (y = 0; y < cur; y++) {
            for (x = 0; x < cur; x++) {
                UINT v = (UINT)tmp[y * cur + x] << 2;
                out_thresholds[y * next + x] = (BYTE)v;
                out_thresholds[y * next + (x + cur)] = (BYTE)(v + 2U);
                out_thresholds[(y + cur) * next + x] = (BYTE)(v + 3U);
                out_thresholds[(y + cur) * next + (x + cur)] = (BYTE)(v + 1U);
            }
        }
        if (next < size) {
            ht_memcpy(tmp, out_thresholds, next * next);
        }
        cur = next;
    }

    {
        UINT total = size * size;
        UINT i;
        for (i = 0; i < total; i++) {
            UINT v = ((UINT)out_thresholds[i] * 255U + (total - 1U) / 2U) / (total - 1U);
            out_thresholds[i] = (BYTE)(v > 255U ? 255U : v);
        }
    }
    return size;
}

/* ---- Gamma LUT and palette functions (ht/htapi.c) ---- */

WASM_EXPORT
LONG ht_compute_rgb_gamma_table(
    UINT entries,
    UINT table_type,
    UDECI4 red_gamma,
    UDECI4 green_gamma,
    UDECI4 blue_gamma,
    BYTE *out_table
) {
    BYTE *p_r;
    BYTE *p_g;
    BYTE *p_b;
    FD6 step_inc;
    FD6 lightness;
    FD6 rg;
    FD6 gg;
    FD6 bg;
    UINT next_entry;
    UINT rem;

    if (!out_table || entries < 2U || entries > 256U) {
        return 0;
    }

    if (red_gamma < MIN_RGB_GAMMA) {
        red_gamma = MIN_RGB_GAMMA;
    } else if (red_gamma > MAX_RGB_GAMMA) {
        red_gamma = MAX_RGB_GAMMA;
    }
    if (green_gamma < MIN_RGB_GAMMA) {
        green_gamma = MIN_RGB_GAMMA;
    } else if (green_gamma > MAX_RGB_GAMMA) {
        green_gamma = MAX_RGB_GAMMA;
    }
    if (blue_gamma < MIN_RGB_GAMMA) {
        blue_gamma = MIN_RGB_GAMMA;
    } else if (blue_gamma > MAX_RGB_GAMMA) {
        blue_gamma = MAX_RGB_GAMMA;
    }

    lightness = FD6_0;
    step_inc = ht_div_fd6(FD6_1, (FD6)(entries - 1U) * FD6_1);
    rg = UDECI4ToFD6(red_gamma);
    gg = UDECI4ToFD6(green_gamma);
    bg = UDECI4ToFD6(blue_gamma);

    p_r = out_table;
    if (table_type == 1U) {
        p_g = p_r + entries;
        p_b = p_g + entries;
        next_entry = 1U;
    } else {
        p_g = p_r + 1;
        p_b = p_g + 1;
        next_entry = 3U;
    }

    rem = entries - 1U;
    while (rem--) {
        *p_r = rgb_8bpp_from_fd6(ht_radical_fd6(lightness, rg));
        *p_g = rgb_8bpp_from_fd6(ht_radical_fd6(lightness, gg));
        *p_b = rgb_8bpp_from_fd6(ht_radical_fd6(lightness, bg));
        p_r += next_entry;
        p_g += next_entry;
        p_b += next_entry;
        lightness += step_inc;
    }

    *p_r = 255U;
    *p_g = 255U;
    *p_b = 255U;
    return (LONG)entries;
}

/* Exact port of HT_Get8BPPFormatPalette (ht/htapi.c) */
WASM_EXPORT
LONG ht_get_8bpp_palette(
    BYTE *out_rgba,
    UDECI4 red_gamma,
    UDECI4 green_gamma,
    UDECI4 blue_gamma
) {
    UINT r_idx = 0;
    UINT g_idx = 0;
    UINT b_idx = 0;
    UINT i;
    (void)red_gamma;
    (void)green_gamma;
    (void)blue_gamma;

    if (out_rgba) {
        for (i = 0; i < VGA256_CUBE_SIZE; i++) {
            FD6 yr = ht_div_fd6((FD6)r_idx, (FD6)VGA256_R_IDX_MAX);
            FD6 yg = ht_div_fd6((FD6)g_idx, (FD6)VGA256_G_IDX_MAX);
            FD6 yb = ht_div_fd6((FD6)b_idx, (FD6)VGA256_B_IDX_MAX);

            out_rgba[i * 4U + 0U] = rgb_8bpp_from_fd6(yr);
            out_rgba[i * 4U + 1U] = rgb_8bpp_from_fd6(yg);
            out_rgba[i * 4U + 2U] = rgb_8bpp_from_fd6(yb);
            out_rgba[i * 4U + 3U] = 0U;

            if (++r_idx > VGA256_R_IDX_MAX) {
                r_idx = 0;
                if (++g_idx > VGA256_G_IDX_MAX) {
                    g_idx = 0;
                    b_idx++;
                }
            }
        }
    }
    return (LONG)VGA256_CUBE_SIZE;
}

/* Port of HT_GammaCorrectPalette (ht/htapi.c) applying RGB gamma */
WASM_EXPORT
LONG ht_gamma_correct_palette(
    BYTE *rgba,
    LONG count,
    UDECI4 red_gamma,
    UDECI4 green_gamma,
    UDECI4 blue_gamma
) {
    FD6 rg;
    FD6 gg;
    FD6 bg;
    LONG i;

    if (!rgba || count <= 0) {
        return count;
    }

    rg = UDECI4ToFD6(red_gamma);
    gg = UDECI4ToFD6(green_gamma);
    bg = UDECI4ToFD6(blue_gamma);

    for (i = 0; i < count; i++) {
        BYTE *p = rgba + (UINT)i * 4U;
        FD6 yr = ht_div_fd6((FD6)p[0], 255);
        FD6 yg = ht_div_fd6((FD6)p[1], 255);
        FD6 yb = ht_div_fd6((FD6)p[2], 255);

        p[0] = rgb_8bpp_from_fd6(ht_radical_fd6(yr, rg));
        p[1] = rgb_8bpp_from_fd6(ht_radical_fd6(yg, gg));
        p[2] = rgb_8bpp_from_fd6(ht_radical_fd6(yb, bg));
        p[3] = 0U;
    }
    return count;
}

/* ---- RGB <-> CMY <-> CMYK & ink limiting ---- */

WASM_EXPORT
void ht_rgb_to_cmy(BYTE r, BYTE g, BYTE b, BYTE *out_cmy) {
    if (!out_cmy) {
        return;
    }
    out_cmy[0] = (BYTE)(255U - r);
    out_cmy[1] = (BYTE)(255U - g);
    out_cmy[2] = (BYTE)(255U - b);
}

WASM_EXPORT
void ht_cmy_to_rgb(BYTE c, BYTE m, BYTE y, BYTE *out_rgb) {
    if (!out_rgb) {
        return;
    }
    out_rgb[0] = (BYTE)(255U - c);
    out_rgb[1] = (BYTE)(255U - m);
    out_rgb[2] = (BYTE)(255U - y);
}

WASM_EXPORT
void ht_apply_ink_limit(BYTE *cmyk, UINT ink_limit_pct) {
    UINT limit_sum;
    UINT c;
    UINT m;
    UINT y;
    UINT k;
    UINT total;

    if (!cmyk) {
        return;
    }
    if (ink_limit_pct == 0U || ink_limit_pct >= 400U) {
        return;
    }
    limit_sum = (ink_limit_pct * 255U) / 100U;
    if (limit_sum < 255U) {
        limit_sum = 255U;
    }

    c = cmyk[0];
    m = cmyk[1];
    y = cmyk[2];
    k = cmyk[3];
    total = c + m + y + k;
    if (total <= limit_sum || total == 0U) {
        return;
    }

    if (k >= limit_sum) {
        cmyk[0] = 0U;
        cmyk[1] = 0U;
        cmyk[2] = 0U;
        cmyk[3] = (BYTE)(limit_sum > 255U ? 255U : limit_sum);
        return;
    }

    {
        UINT cmy_sum = c + m + y;
        UINT cmy_budget = limit_sum - k;
        if (cmy_sum > 0U) {
            cmyk[0] = (BYTE)((c * cmy_budget + (cmy_sum >> 1)) / cmy_sum);
            cmyk[1] = (BYTE)((m * cmy_budget + (cmy_sum >> 1)) / cmy_sum);
            cmyk[2] = (BYTE)((y * cmy_budget + (cmy_sum >> 1)) / cmy_sum);
        }
    }
}

WASM_EXPORT
void ht_rgb_to_cmyk(
    BYTE r,
    BYTE g,
    BYTE b,
    BYTE ucr_pct,
    BYTE gcr_pct,
    UINT ink_limit_pct,
    BYTE *out_cmyk
) {
    UINT c;
    UINT m;
    UINT y;
    UINT k_min;
    UINT k;
    UINT sub;

    if (!out_cmyk) {
        return;
    }

    c = 255U - (UINT)r;
    m = 255U - (UINT)g;
    y = 255U - (UINT)b;

    k_min = c;
    if (m < k_min) {
        k_min = m;
    }
    if (y < k_min) {
        k_min = y;
    }

    if (gcr_pct > 100U) {
        gcr_pct = 100U;
    }
    if (ucr_pct > 100U) {
        ucr_pct = 100U;
    }

    k = (k_min * (UINT)gcr_pct + 50U) / 100U;
    sub = (k * (UINT)ucr_pct + 50U) / 100U;

    if (k >= 255U && ucr_pct == 100U) {
        c = 0U;
        m = 0U;
        y = 0U;
    } else if (ucr_pct == 100U && gcr_pct == 100U) {
        UINT inv_k = 255U - k;
        c = (c > sub) ? (((c - sub) * 255U + (inv_k >> 1)) / inv_k) : 0U;
        m = (m > sub) ? (((m - sub) * 255U + (inv_k >> 1)) / inv_k) : 0U;
        y = (y > sub) ? (((y - sub) * 255U + (inv_k >> 1)) / inv_k) : 0U;
    } else {
        c = (c > sub) ? (c - sub) : 0U;
        m = (m > sub) ? (m - sub) : 0U;
        y = (y > sub) ? (y - sub) : 0U;
    }
    if (c > 255U) {
        c = 255U;
    }
    if (m > 255U) {
        m = 255U;
    }
    if (y > 255U) {
        y = 255U;
    }

    out_cmyk[0] = (BYTE)c;
    out_cmyk[1] = (BYTE)m;
    out_cmyk[2] = (BYTE)y;
    out_cmyk[3] = (BYTE)k;

    if (ink_limit_pct > 0U) {
        ht_apply_ink_limit(out_cmyk, ink_limit_pct);
    }
}

WASM_EXPORT
void ht_cmyk_to_rgb(BYTE c, BYTE m, BYTE y, BYTE k, BYTE *out_rgb) {
    UINT r;
    UINT g;
    UINT b;
    UINT inv_k;

    if (!out_rgb) {
        return;
    }

    inv_k = 255U - (UINT)k;
    r = ((255U - (UINT)c) * inv_k + 127U) / 255U;
    g = ((255U - (UINT)m) * inv_k + 127U) / 255U;
    b = ((255U - (UINT)y) * inv_k + 127U) / 255U;

    out_rgb[0] = (BYTE)(r > 255U ? 255U : r);
    out_rgb[1] = (BYTE)(g > 255U ? 255U : g);
    out_rgb[2] = (BYTE)(b > 255U ? 255U : b);
}

/* ---- Brightness / Contrast / Colorfulness / Tint adjustment (ht/htmapclr.c) ---- */

WASM_EXPORT
void ht_adjust_rgb(
    BYTE r,
    BYTE g,
    BYTE b,
    LONG contrast,
    LONG brightness,
    LONG colorfulness,
    LONG tint,
    UINT flags,
    BYTE *out_rgb
) {
    FD6 rf;
    FD6 gf;
    FD6 bf;
    FD6 c_mul;
    FD6 b_add;
    FD6 col_mul;
    FD6 sin_t;
    FD6 cos_t;
    FD6 lum;
    FD6 i_ch;
    FD6 q_ch;
    FD6 ti;

    if (!out_rgb) {
        return;
    }

    rf = ht_div_fd6((FD6)r, 255);
    gf = ht_div_fd6((FD6)g, 255);
    bf = ht_div_fd6((FD6)b, 255);

    if (contrast < -100) {
        contrast = -100;
    } else if (contrast > 100) {
        contrast = 100;
    }
    if (brightness < -100) {
        brightness = -100;
    } else if (brightness > 100) {
        brightness = 100;
    }
    if (colorfulness < -100) {
        colorfulness = -100;
    } else if (colorfulness > 100) {
        colorfulness = 100;
    }

    /* PRIM_CONTRAST around midpoint 0.5 */
    c_mul = FD6_1 + (contrast * 10000);
    rf = ht_mul_fd6(rf - 500000, c_mul) + 500000;
    gf = ht_mul_fd6(gf - 500000, c_mul) + 500000;
    bf = ht_mul_fd6(bf - 500000, c_mul) + 500000;

    /* PRIM_BRIGHTNESS additive shift */
    b_add = brightness * 5000;
    rf += b_add;
    gf += b_add;
    bf += b_add;

    /* Opponent chroma space (Y, Cr, Cb-like) for PRIM_COLORFULNESS and PRIM_TINT */
    lum = ht_mul_fd6(rf, INTENSITY_R)
        + ht_mul_fd6(gf, INTENSITY_G)
        + ht_mul_fd6(bf, INTENSITY_B);

    i_ch = rf - lum;
    q_ch = bf - lum;

    col_mul = FD6_1 + (colorfulness * 10000);
    i_ch = ht_mul_fd6(i_ch, col_mul);
    q_ch = ht_mul_fd6(q_ch, col_mul);

    if (tint != 0) {
        ht_tint_angle(tint, 5, &sin_t, &cos_t);
        ti = i_ch;
        i_ch = ht_mul_fd6(i_ch, cos_t) - ht_mul_fd6(q_ch, sin_t);
        q_ch = ht_mul_fd6(ti, sin_t) + ht_mul_fd6(q_ch, cos_t);
    }

    if (flags & CCTF_BW_ONLY) {
        rf = lum;
        gf = lum;
        bf = lum;
    } else {
        rf = lum + i_ch;
        bf = lum + q_ch;
        /* Recover G preserving luminance */
        gf = ht_div_fd6(lum - ht_mul_fd6(rf, INTENSITY_R) - ht_mul_fd6(bf, INTENSITY_B),
                        INTENSITY_G);
    }

    rf = clamp_fd6_01(rf);
    gf = clamp_fd6_01(gf);
    bf = clamp_fd6_01(bf);

    if (flags & CCTF_NEGATIVE) {
        rf = FD6_1 - rf;
        gf = FD6_1 - gf;
        bf = FD6_1 - bf;
    }

    out_rgb[0] = rgb_8bpp_from_fd6(rf);
    out_rgb[1] = rgb_8bpp_from_fd6(gf);
    out_rgb[2] = rgb_8bpp_from_fd6(bf);
}

/* ---- Scanline geometry helpers (ht/htrender.c) ---- */

WASM_EXPORT
LONG ht_compute_bytes_per_scanline(UINT surface_format, UINT align_bytes, DWORD width_in_pel) {
    DWORD bytes_per_scan;
    DWORD overhang;

    if (width_in_pel == 0U) {
        return 0;
    }

    switch (surface_format) {
    case BMF_1BPP:
        bytes_per_scan = (width_in_pel + 7U) >> 3;
        break;
    case BMF_4BPP_VGA16:
    case BMF_4BPP:
        bytes_per_scan = (width_in_pel + 1U) >> 1;
        break;
    case BMF_8BPP:
    case BMF_8BPP_VGA256:
    case BMF_8BPP_MONO:
    case BMF_8BPP_B332:
    case BMF_8BPP_L555:
    case BMF_8BPP_L666:
    case BMF_8BPP_K_B332:
    case BMF_8BPP_K_L555:
    case BMF_8BPP_K_L666:
        bytes_per_scan = width_in_pel;
        break;
    case BMF_16BPP:
    case BMF_16BPP_555:
    case BMF_16BPP_565:
        bytes_per_scan = width_in_pel << 1;
        break;
    case BMF_24BPP:
        bytes_per_scan = width_in_pel + (width_in_pel << 1);
        break;
    case BMF_32BPP:
        bytes_per_scan = width_in_pel << 2;
        break;
    default:
        return 0;
    }

    if (align_bytes <= 1U) {
        return (LONG)bytes_per_scan;
    }
    overhang = bytes_per_scan % align_bytes;
    if (overhang == 0U) {
        return (LONG)bytes_per_scan;
    }
    return (LONG)(bytes_per_scan + align_bytes - overhang);
}

WASM_EXPORT
LONG ht_compute_byte_offset(UINT surface_format, LONG x_left, BYTE *out_bit_skip) {
    BYTE bit_off = 0U;

    switch (surface_format) {
    case BMF_1BPP:
        bit_off = (BYTE)(x_left & 0x07);
        x_left >>= 3;
        break;
    case BMF_4BPP_VGA16:
    case BMF_4BPP:
        bit_off = (BYTE)(x_left & 0x01);
        x_left >>= 1;
        break;
    case BMF_8BPP:
    case BMF_8BPP_VGA256:
    case BMF_8BPP_MONO:
    case BMF_8BPP_B332:
    case BMF_8BPP_L555:
    case BMF_8BPP_L666:
    case BMF_8BPP_K_B332:
    case BMF_8BPP_K_L555:
    case BMF_8BPP_K_L666:
        break;
    case BMF_16BPP:
    case BMF_16BPP_555:
    case BMF_16BPP_565:
        x_left <<= 1;
        break;
    case BMF_24BPP:
        x_left += (x_left << 1);
        break;
    case BMF_32BPP:
        x_left <<= 2;
        break;
    default:
        return 0;
    }

    if (out_bit_skip) {
        *out_bit_skip = bit_off;
    }
    return x_left;
}

WASM_EXPORT
BOOL ht_intersect_rect(LONG *rect_a, const LONG *rect_b) {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;

    if (!rect_a || !rect_b) {
        return FALSE;
    }

    left = (rect_a[0] < rect_b[0]) ? rect_b[0] : rect_a[0];
    top = (rect_a[1] < rect_b[1]) ? rect_b[1] : rect_a[1];
    right = (rect_a[2] > rect_b[2]) ? rect_b[2] : rect_a[2];
    bottom = (rect_a[3] > rect_b[3]) ? rect_b[3] : rect_a[3];

    rect_a[0] = left;
    rect_a[1] = top;
    rect_a[2] = right;
    rect_a[3] = bottom;

    return ((right > left) && (bottom > top)) ? TRUE : FALSE;
}

/* ---- Software ordered dither blits over scanlines ---- */

WASM_EXPORT
UINT ht_dither_rgb_to_1bpp(
    const BYTE *src_rgb,
    UINT width,
    UINT height,
    UINT src_stride,
    UINT ht_pat_idx,
    BYTE *dst_1bpp,
    UINT dst_stride
) {
    UINT dim;
    const BYTE *cell;
    UINT x;
    UINT y;

    if (!src_rgb || !dst_1bpp || width == 0U || height == 0U) {
        return 0;
    }
    dim = build_cached_cluster_cell(ht_pat_idx);
    if (dim == 0U) {
        return 0;
    }
    cell = g_cell_cache[ht_pat_idx];

    for (y = 0; y < height; y++) {
        const BYTE *src_row = src_rgb + y * src_stride;
        BYTE *dst_row = dst_1bpp + y * dst_stride;
        const BYTE *pat_row = cell + (y % dim) * dim;
        BYTE acc = 0U;
        UINT bit = 0U;

        ht_memset(dst_row, 0, dst_stride);
        for (x = 0; x < width; x++) {
            BYTE lum = ht_luminance_u8(src_row[x * 3U], src_row[x * 3U + 1U], src_row[x * 3U + 2U]);
            BYTE thr = pat_row[x % dim];
            acc = (BYTE)(acc << 1);
            if (lum > thr) {
                acc |= 1U;
            }
            bit++;
            if (bit == 8U) {
                dst_row[x >> 3] = acc;
                acc = 0U;
                bit = 0U;
            }
        }
        if (bit != 0U) {
            dst_row[(width - 1U) >> 3] = (BYTE)(acc << (8U - bit));
        }
    }
    return height;
}

static BYTE pick_vga16_dithered(BYTE r, BYTE g, BYTE b, BYTE thr) {
    BYTE ri = (r > thr) ? 1U : 0U;
    BYTE gi = (g > thr) ? 1U : 0U;
    BYTE bi = (b > thr) ? 1U : 0U;
    BYTE hi = 0U;
    BYTE lum = ht_luminance_u8(r, g, b);

    if (lum > 160U || (ri + gi + bi) == 3U) {
        hi = 8U;
    }
    return (BYTE)(ri | (gi << 1) | (bi << 2) | hi);
}

WASM_EXPORT
UINT ht_dither_rgb_to_4bpp(
    const BYTE *src_rgb,
    UINT width,
    UINT height,
    UINT src_stride,
    UINT ht_pat_idx,
    BYTE *dst_4bpp,
    UINT dst_stride
) {
    UINT dim;
    const BYTE *cell;
    UINT x;
    UINT y;

    if (!src_rgb || !dst_4bpp || width == 0U || height == 0U) {
        return 0;
    }
    dim = build_cached_cluster_cell(ht_pat_idx);
    if (dim == 0U) {
        return 0;
    }
    cell = g_cell_cache[ht_pat_idx];

    for (y = 0; y < height; y++) {
        const BYTE *src_row = src_rgb + y * src_stride;
        BYTE *dst_row = dst_4bpp + y * dst_stride;
        const BYTE *pat_row = cell + (y % dim) * dim;

        ht_memset(dst_row, 0, dst_stride);
        for (x = 0; x < width; x++) {
            BYTE thr = pat_row[x % dim];
            BYTE idx = pick_vga16_dithered(
                src_row[x * 3U],
                src_row[x * 3U + 1U],
                src_row[x * 3U + 2U],
                thr
            );
            if ((x & 1U) == 0U) {
                dst_row[x >> 1] = (BYTE)(idx << 4);
            } else {
                dst_row[x >> 1] |= (BYTE)(idx & 0x0FU);
            }
        }
    }
    return height;
}

WASM_EXPORT
void ht_get_vga16_rgb(BYTE idx, BYTE *out_rgb) {
    if (!out_rgb) {
        return;
    }
    idx &= 0x0FU;
    out_rgb[0] = g_vga16_rgb[idx][0];
    out_rgb[1] = g_vga16_rgb[idx][1];
    out_rgb[2] = g_vga16_rgb[idx][2];
}

/* Ordered dither into NT 5.1 6x6x6 halftone cube (r + 6*g + 36*b) */
WASM_EXPORT
UINT ht_dither_rgb_to_8bpp(
    const BYTE *src_rgb,
    UINT width,
    UINT height,
    UINT src_stride,
    UINT ht_pat_idx,
    BYTE *dst_8bpp,
    UINT dst_stride
) {
    UINT dim;
    const BYTE *cell;
    UINT x;
    UINT y;

    if (!src_rgb || !dst_8bpp || width == 0U || height == 0U) {
        return 0;
    }
    dim = build_cached_cluster_cell(ht_pat_idx);
    if (dim == 0U) {
        return 0;
    }
    cell = g_cell_cache[ht_pat_idx];

    for (y = 0; y < height; y++) {
        const BYTE *src_row = src_rgb + y * src_stride;
        BYTE *dst_row = dst_8bpp + y * dst_stride;
        const BYTE *pat_row = cell + (y % dim) * dim;

        for (x = 0; x < width; x++) {
            UINT thr = (UINT)pat_row[x % dim];
            UINT r_s = (UINT)src_row[x * 3U] * 5U;
            UINT g_s = (UINT)src_row[x * 3U + 1U] * 5U;
            UINT b_s = (UINT)src_row[x * 3U + 2U] * 5U;
            UINT ri = r_s / 255U + ((r_s % 255U) > thr ? 1U : 0U);
            UINT gi = g_s / 255U + ((g_s % 255U) > thr ? 1U : 0U);
            UINT bi = b_s / 255U + ((b_s % 255U) > thr ? 1U : 0U);

            if (ri > 5U) {
                ri = 5U;
            }
            if (gi > 5U) {
                gi = 5U;
            }
            if (bi > 5U) {
                bi = 5U;
            }
            dst_row[x] = (BYTE)(ri + gi * 6U + bi * 36U);
        }
    }
    return height;
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT
BYTE *ht_get_scratch_ptr(void) {
    return g_ht_scratch;
}

WASM_EXPORT
UINT ht_get_scratch_size(void) {
    return HT_SCRATCH_SIZE;
}
