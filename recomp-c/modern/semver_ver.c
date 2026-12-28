/*
 * Standalone freestanding wasm32 SemVer 2.0.0 and Windows 4-part
 * VS_FIXEDFILEINFO version parser, comparator, formatter, and range matcher.
 *
 * Backing libraries:
 *   - version.dll (VS_FIXEDFILEINFO GetFileVersionInfo / VerQueryValue core)
 *   - msi.dll     (4-part Windows Installer product/file version comparison)
 *
 * Specifications:
 *   - Semantic Versioning 2.0.0 (https://semver.org/spec/v2.0.0.html)
 *     - Major.minor.patch core with numeric identifiers (no leading zeros)
 *     - Dot-separated prerelease identifiers [0-9A-Za-z-]+ (no leading zeros
 *       on purely numeric identifiers)
 *     - Dot-separated build metadata identifiers [0-9A-Za-z-]+ (leading zeros
 *       permitted)
 *     - Section 11 precedence comparison (arbitrary-length numeric compare,
 *       ASCII lexical compare for alphanumeric, numeric < non-numeric,
 *       shorter prerelease < longer prerelease, build metadata ignored)
 *   - SemVer range / constraint matcher:
 *     - Operators: =, ==, !=, >, >=, <, <=, ^, ~
 *     - Wildcards: *, x, X (full and partial versions)
 *     - Hyphen ranges: A - B
 *     - Space-separated AND comparators and || OR groups
 *     - Standard prerelease gating with optional SV_MATCH_INCLUDE_PRERELEASE
 *   - Windows 4-part VS_FIXEDFILEINFO (dwFileVersionMS / dwFileVersionLS,
 *     packed 64-bit major.minor.build.revision with 16-bit WORD components)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit character parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;

/* ---- Status / error codes ---- */

#define SV_OK                   0
#define SV_ERR_INVALID         -1
#define SV_ERR_BUFFER_SMALL    -2
#define SV_ERR_BAD_FORMAT      -3
#define SV_ERR_OVERFLOW        -4
#define SV_ERR_BAD_RANGE       -5
#define SV_ERR_OUT_OF_RANGE    -6

#define SV_CMP_ERROR           -2

/* ---- Flags ---- */

#define SV_PARSE_STRICT             0x00u
#define SV_PARSE_ALLOW_V            0x01u
#define SV_PARSE_ALLOW_WHITESPACE   0x02u

#define SV_FMT_DEFAULT              0x00u
#define SV_FMT_PREFIX_V             0x01u
#define SV_FMT_NO_BUILD             0x02u

#define SV_MATCH_DEFAULT            0x00u
#define SV_MATCH_INCLUDE_PRERELEASE 0x01u

#define SV_WINPARSE_STRICT          0x00u
#define SV_WINPARSE_ALLOW_PARTIAL   0x01u
#define SV_WINPARSE_ALLOW_COMMA     0x02u
#define SV_WINPARSE_ALLOW_WS        0x04u

#define SV_WIN_TO_SEMVER_PLAIN      0x00u
#define SV_WIN_TO_SEMVER_REV_BUILD  0x01u

/* ---- Diff classification ---- */

#define SV_DIFF_EQUAL               0
#define SV_DIFF_MAJOR               1
#define SV_DIFF_MINOR               2
#define SV_DIFF_PATCH               3
#define SV_DIFF_PRERELEASE          4
#define SV_DIFF_BUILD               5

/* ---- Limits ---- */

#define SV_MAX_PRE_LEN              128u
#define SV_MAX_BUILD_LEN            128u
#define SV_SCRATCH_SIZE             65536u
#define SV_MAX_RANGE_COMPS          16u

/* ---- Windows VS_FIXEDFILEINFO constants ---- */

#define SV_VS_FFI_SIGNATURE         0xFEEF04BDu
#define SV_VS_FFI_STRUCVERSION      0x00010000u
#define SV_VOS_NT_WINDOWS32         0x00040004u

/* ---- Public ABI structs (no internal pointers) ---- */

typedef struct {
    DWORD major;
    DWORD minor;
    DWORD patch;
    DWORD has_pre;
    DWORD has_build;
    DWORD pre_len;
    DWORD build_len;
    BYTE  pre[SV_MAX_PRE_LEN + 1u];
    BYTE  build[SV_MAX_BUILD_LEN + 1u];
} SV_SEMVER;

typedef struct {
    DWORD dwSignature;
    DWORD dwStrucVersion;
    DWORD dwFileVersionMS;
    DWORD dwFileVersionLS;
    DWORD dwProductVersionMS;
    DWORD dwProductVersionLS;
    DWORD dwFileFlagsMask;
    DWORD dwFileFlags;
    DWORD dwFileOS;
    DWORD dwFileType;
    DWORD dwFileSubtype;
    DWORD dwFileDateMS;
    DWORD dwFileDateLS;
} SV_VS_FIXEDFILEINFO;

/* ---- Static scratch and working storage (64 KiB wasm stack safety) ---- */

static BYTE      g_scratch[SV_SCRATCH_SIZE];
static SV_SEMVER g_work_a;
static SV_SEMVER g_work_b;
static SV_SEMVER g_work_min;
static SV_SEMVER g_work_max;
static SV_SEMVER g_work_lo;
static SV_SEMVER g_work_hi;
static SV_SEMVER g_work_neg;

/* ---- Internal freestanding memory and character helpers ---- */

INTERNAL void sv_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void sv_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int sv_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1 : 0;
}

INTERNAL int sv_is_alpha(BYTE c) {
    return ((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'a' && c <= (BYTE)'z')) ? 1 : 0;
}

INTERNAL int sv_is_ident_char(BYTE c) {
    return (sv_is_digit(c) || sv_is_alpha(c) || c == (BYTE)'-') ? 1 : 0;
}

INTERNAL int sv_is_space(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' ||
            c == (BYTE)'\r' || c == (BYTE)'\n') ? 1 : 0;
}

INTERNAL int sv_is_wildcard_char(BYTE c) {
    return (c == (BYTE)'*' || c == (BYTE)'x' || c == (BYTE)'X') ? 1 : 0;
}

INTERNAL uint32_t sv_write_u32(DWORD val, BYTE *dst, uint32_t cap) {
    BYTE tmp[16];
    uint32_t n = 0u;
    uint32_t i;
    if (val == 0u) {
        if (cap == 0u) {
            return 0u;
        }
        dst[0] = (BYTE)'0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = (BYTE)((BYTE)'0' + (BYTE)(val % 10u));
        val /= 10u;
    }
    if (n > cap) {
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = tmp[n - 1u - i];
    }
    return n;
}

INTERNAL uint32_t sv_u32_decimal_len(DWORD val) {
    uint32_t n = 1u;
    while (val >= 10u) {
        val /= 10u;
        n++;
    }
    return n;
}

INTERNAL void sv_copy_semver(SV_SEMVER *dst, const SV_SEMVER *src) {
    sv_memcpy(dst, src, sizeof(SV_SEMVER));
}

INTERNAL void sv_clear_semver(SV_SEMVER *v) {
    sv_memzero(v, sizeof(SV_SEMVER));
}

INTERNAL void sv_set_pre_zero(SV_SEMVER *v) {
    v->has_pre = 1u;
    v->pre_len = 1u;
    v->pre[0] = (BYTE)'0';
    v->pre[1] = 0u;
}

/* Parse a strict SemVer numeric identifier: "0" or [1-9][0-9]* into DWORD. */
INTERNAL int sv_parse_u32_strict(const BYTE *src, uint32_t len, uint32_t *pos, DWORD *out) {
    uint32_t p = *pos;
    DWORD acc = 0u;
    DWORD d;

    if (p >= len || !sv_is_digit(src[p])) {
        return SV_ERR_BAD_FORMAT;
    }
    if (src[p] == (BYTE)'0') {
        p++;
        if (p < len && sv_is_digit(src[p])) {
            return SV_ERR_BAD_FORMAT;
        }
        *pos = p;
        *out = 0u;
        return SV_OK;
    }
    while (p < len && sv_is_digit(src[p])) {
        d = (DWORD)(src[p] - (BYTE)'0');
        if (acc > (0xFFFFFFFFu - d) / 10u) {
            return SV_ERR_OVERFLOW;
        }
        acc = acc * 10u + d;
        p++;
    }
    *pos = p;
    *out = acc;
    return SV_OK;
}

/* Validate dot-separated identifiers. reject_numeric_leading_zero=1 for prerelease. */
INTERNAL int sv_validate_ident_list(const BYTE *src, uint32_t len, int reject_numeric_leading_zero) {
    uint32_t i = 0u;
    if (len == 0u) {
        return SV_ERR_BAD_FORMAT;
    }
    while (i < len) {
        uint32_t start = i;
        int all_digits = 1;
        while (i < len && src[i] != (BYTE)'.') {
            if (!sv_is_ident_char(src[i])) {
                return SV_ERR_BAD_FORMAT;
            }
            if (!sv_is_digit(src[i])) {
                all_digits = 0;
            }
            i++;
        }
        if (i == start) {
            return SV_ERR_BAD_FORMAT;
        }
        if (reject_numeric_leading_zero && all_digits && (i - start) > 1u && src[start] == (BYTE)'0') {
            return SV_ERR_BAD_FORMAT;
        }
        if (i < len) {
            /* src[i] == '.' */
            i++;
            if (i == len) {
                /* trailing dot */
                return SV_ERR_BAD_FORMAT;
            }
        }
    }
    return SV_OK;
}

/* Compare two prerelease identifier slices per SemVer 2.0.0 Section 11.4. */
INTERNAL int sv_compare_pre_ident(const BYTE *a, uint32_t alen, const BYTE *b, uint32_t blen) {
    int a_num = 1;
    int b_num = 1;
    uint32_t i;

    for (i = 0u; i < alen; i++) {
        if (!sv_is_digit(a[i])) {
            a_num = 0;
            break;
        }
    }
    for (i = 0u; i < blen; i++) {
        if (!sv_is_digit(b[i])) {
            b_num = 0;
            break;
        }
    }

    if (a_num && b_num) {
        /* Arbitrary-length numeric compare (skip any hypothetical leading zeros). */
        uint32_t ai = 0u;
        uint32_t bi = 0u;
        uint32_t ar;
        uint32_t br;
        while (ai + 1u < alen && a[ai] == (BYTE)'0') {
            ai++;
        }
        while (bi + 1u < blen && b[bi] == (BYTE)'0') {
            bi++;
        }
        ar = alen - ai;
        br = blen - bi;
        if (ar < br) {
            return -1;
        }
        if (ar > br) {
            return 1;
        }
        for (i = 0u; i < ar; i++) {
            if (a[ai + i] < b[bi + i]) {
                return -1;
            }
            if (a[ai + i] > b[bi + i]) {
                return 1;
            }
        }
        return 0;
    }

    /* Section 11.4.3: numeric identifiers always have lower precedence than non-numeric. */
    if (a_num && !b_num) {
        return -1;
    }
    if (!a_num && b_num) {
        return 1;
    }

    /* Section 11.4.2: ASCII sort order. */
    {
        uint32_t m = (alen < blen) ? alen : blen;
        for (i = 0u; i < m; i++) {
            if (a[i] < b[i]) {
                return -1;
            }
            if (a[i] > b[i]) {
                return 1;
            }
        }
        if (alen < blen) {
            return -1;
        }
        if (alen > blen) {
            return 1;
        }
        return 0;
    }
}

/* Compare two prerelease strings per SemVer 2.0.0 Section 11.3 & 11.4. */
INTERNAL int sv_compare_prerelease(const SV_SEMVER *a, const SV_SEMVER *b) {
    uint32_t pa = 0u;
    uint32_t pb = 0u;

    if (!a->has_pre && !b->has_pre) {
        return 0;
    }
    if (a->has_pre && !b->has_pre) {
        return -1;
    }
    if (!a->has_pre && b->has_pre) {
        return 1;
    }

    while (pa < a->pre_len && pb < b->pre_len) {
        uint32_t sa = pa;
        uint32_t sb = pb;
        int cmp;
        while (pa < a->pre_len && a->pre[pa] != (BYTE)'.') {
            pa++;
        }
        while (pb < b->pre_len && b->pre[pb] != (BYTE)'.') {
            pb++;
        }
        cmp = sv_compare_pre_ident(a->pre + sa, pa - sa, b->pre + sb, pb - sb);
        if (cmp != 0) {
            return cmp;
        }
        if (pa < a->pre_len && a->pre[pa] == (BYTE)'.') {
            pa++;
        }
        if (pb < b->pre_len && b->pre[pb] == (BYTE)'.') {
            pb++;
        }
    }

    if (pa < a->pre_len) {
        return 1;
    }
    if (pb < b->pre_len) {
        return -1;
    }
    return 0;
}

INTERNAL int sv_bytes_equal(const BYTE *a, uint32_t alen, const BYTE *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0u; i < alen; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int sv_same_core(const SV_SEMVER *a, const SV_SEMVER *b) {
    return (a->major == b->major && a->minor == b->minor && a->patch == b->patch) ? 1 : 0;
}

/* ---- Exported scratch helpers ---- */

WASM_EXPORT BYTE *sv_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD sv_scratch_size(void) {
    return (DWORD)SV_SCRATCH_SIZE;
}

WASM_EXPORT DWORD sv_semver_struct_size(void) {
    return (DWORD)sizeof(SV_SEMVER);
}

WASM_EXPORT DWORD sv_ffi_struct_size(void) {
    return (DWORD)sizeof(SV_VS_FIXEDFILEINFO);
}

/* ---- SemVer 2.0.0 parse / validate / format ---- */

WASM_EXPORT int sv_parse_semver_flags(const BYTE *src, uint32_t len, DWORD flags, SV_SEMVER *out) {
    uint32_t start = 0u;
    uint32_t end = len;
    uint32_t pos = 0u;
    int rc;
    SV_SEMVER tmp;

    if (src == NULL || out == NULL) {
        return SV_ERR_INVALID;
    }

    if ((flags & SV_PARSE_ALLOW_WHITESPACE) != 0u) {
        while (start < end && sv_is_space(src[start])) {
            start++;
        }
        while (end > start && sv_is_space(src[end - 1u])) {
            end--;
        }
    }

    if (start >= end) {
        return SV_ERR_BAD_FORMAT;
    }

    src += start;
    len = end - start;

    if ((flags & SV_PARSE_ALLOW_V) != 0u) {
        if (src[0] == (BYTE)'v' || src[0] == (BYTE)'V') {
            pos = 1u;
        }
    }

    sv_clear_semver(&tmp);

    rc = sv_parse_u32_strict(src, len, &pos, &tmp.major);
    if (rc != SV_OK) {
        return rc;
    }
    if (pos >= len || src[pos] != (BYTE)'.') {
        return SV_ERR_BAD_FORMAT;
    }
    pos++;

    rc = sv_parse_u32_strict(src, len, &pos, &tmp.minor);
    if (rc != SV_OK) {
        return rc;
    }
    if (pos >= len || src[pos] != (BYTE)'.') {
        return SV_ERR_BAD_FORMAT;
    }
    pos++;

    rc = sv_parse_u32_strict(src, len, &pos, &tmp.patch);
    if (rc != SV_OK) {
        return rc;
    }

    if (pos < len && src[pos] == (BYTE)'-') {
        uint32_t pre_start = pos + 1u;
        uint32_t pre_end = pre_start;
        uint32_t pre_len;
        while (pre_end < len && src[pre_end] != (BYTE)'+') {
            pre_end++;
        }
        pre_len = pre_end - pre_start;
        if (pre_len > SV_MAX_PRE_LEN) {
            return SV_ERR_OVERFLOW;
        }
        rc = sv_validate_ident_list(src + pre_start, pre_len, 1);
        if (rc != SV_OK) {
            return rc;
        }
        tmp.has_pre = 1u;
        tmp.pre_len = pre_len;
        sv_memcpy(tmp.pre, src + pre_start, pre_len);
        tmp.pre[pre_len] = 0u;
        pos = pre_end;
    }

    if (pos < len && src[pos] == (BYTE)'+') {
        uint32_t b_start = pos + 1u;
        uint32_t b_len = len - b_start;
        if (b_len > SV_MAX_BUILD_LEN) {
            return SV_ERR_OVERFLOW;
        }
        rc = sv_validate_ident_list(src + b_start, b_len, 0);
        if (rc != SV_OK) {
            return rc;
        }
        tmp.has_build = 1u;
        tmp.build_len = b_len;
        sv_memcpy(tmp.build, src + b_start, b_len);
        tmp.build[b_len] = 0u;
        pos = len;
    }

    if (pos != len) {
        return SV_ERR_BAD_FORMAT;
    }

    sv_copy_semver(out, &tmp);
    return SV_OK;
}

WASM_EXPORT int sv_parse_semver(const BYTE *src, uint32_t len, SV_SEMVER *out) {
    return sv_parse_semver_flags(src, len, SV_PARSE_STRICT, out);
}

WASM_EXPORT int sv_is_valid_semver(const BYTE *src, uint32_t len) {
    return (sv_parse_semver_flags(src, len, SV_PARSE_STRICT, &g_work_a) == SV_OK) ? 1 : 0;
}

WASM_EXPORT int sv_format_semver(const SV_SEMVER *ver, BYTE *dst, uint32_t cap, DWORD flags) {
    uint32_t need;
    uint32_t pos = 0u;
    int include_build;

    if (ver == NULL || dst == NULL) {
        return SV_ERR_INVALID;
    }
    if (ver->pre_len > SV_MAX_PRE_LEN || ver->build_len > SV_MAX_BUILD_LEN) {
        return SV_ERR_INVALID;
    }

    include_build = (ver->has_build && ver->build_len > 0u && (flags & SV_FMT_NO_BUILD) == 0u) ? 1 : 0;

    need = ((flags & SV_FMT_PREFIX_V) != 0u ? 1u : 0u)
         + sv_u32_decimal_len(ver->major) + 1u
         + sv_u32_decimal_len(ver->minor) + 1u
         + sv_u32_decimal_len(ver->patch)
         + ((ver->has_pre && ver->pre_len > 0u) ? (1u + ver->pre_len) : 0u)
         + (include_build ? (1u + ver->build_len) : 0u);

    if (need > cap) {
        return SV_ERR_BUFFER_SMALL;
    }

    if ((flags & SV_FMT_PREFIX_V) != 0u) {
        dst[pos++] = (BYTE)'v';
    }
    pos += sv_write_u32(ver->major, dst + pos, cap - pos);
    dst[pos++] = (BYTE)'.';
    pos += sv_write_u32(ver->minor, dst + pos, cap - pos);
    dst[pos++] = (BYTE)'.';
    pos += sv_write_u32(ver->patch, dst + pos, cap - pos);

    if (ver->has_pre && ver->pre_len > 0u) {
        dst[pos++] = (BYTE)'-';
        sv_memcpy(dst + pos, ver->pre, ver->pre_len);
        pos += ver->pre_len;
    }
    if (include_build) {
        dst[pos++] = (BYTE)'+';
        sv_memcpy(dst + pos, ver->build, ver->build_len);
        pos += ver->build_len;
    }
    if (pos < cap) {
        dst[pos] = 0u;
    }
    return (int)pos;
}

WASM_EXPORT int sv_format_semver_parts(
    DWORD major,
    DWORD minor,
    DWORD patch,
    const BYTE *pre,
    uint32_t pre_len,
    const BYTE *build,
    uint32_t build_len,
    BYTE *dst,
    uint32_t cap
) {
    SV_SEMVER v;
    int rc;

    if (dst == NULL) {
        return SV_ERR_INVALID;
    }
    if (pre_len > SV_MAX_PRE_LEN || build_len > SV_MAX_BUILD_LEN) {
        return SV_ERR_OVERFLOW;
    }
    sv_clear_semver(&v);
    v.major = major;
    v.minor = minor;
    v.patch = patch;
    if (pre != NULL && pre_len > 0u) {
        rc = sv_validate_ident_list(pre, pre_len, 1);
        if (rc != SV_OK) {
            return rc;
        }
        v.has_pre = 1u;
        v.pre_len = pre_len;
        sv_memcpy(v.pre, pre, pre_len);
        v.pre[pre_len] = 0u;
    }
    if (build != NULL && build_len > 0u) {
        rc = sv_validate_ident_list(build, build_len, 0);
        if (rc != SV_OK) {
            return rc;
        }
        v.has_build = 1u;
        v.build_len = build_len;
        sv_memcpy(v.build, build, build_len);
        v.build[build_len] = 0u;
    }
    return sv_format_semver(&v, dst, cap, SV_FMT_DEFAULT);
}

/* ---- SemVer 2.0.0 Section 11 comparison ---- */

WASM_EXPORT int sv_compare_semver(const SV_SEMVER *a, const SV_SEMVER *b) {
    if (a == NULL || b == NULL) {
        return SV_CMP_ERROR;
    }
    if (a->major < b->major) {
        return -1;
    }
    if (a->major > b->major) {
        return 1;
    }
    if (a->minor < b->minor) {
        return -1;
    }
    if (a->minor > b->minor) {
        return 1;
    }
    if (a->patch < b->patch) {
        return -1;
    }
    if (a->patch > b->patch) {
        return 1;
    }
    return sv_compare_prerelease(a, b);
}

WASM_EXPORT int sv_compare_semver_str(const BYTE *a, uint32_t a_len, const BYTE *b, uint32_t b_len) {
    if (sv_parse_semver(a, a_len, &g_work_a) != SV_OK) {
        return SV_CMP_ERROR;
    }
    if (sv_parse_semver(b, b_len, &g_work_b) != SV_OK) {
        return SV_CMP_ERROR;
    }
    return sv_compare_semver(&g_work_a, &g_work_b);
}

WASM_EXPORT int sv_equal_semver_exact(const SV_SEMVER *a, const SV_SEMVER *b) {
    if (a == NULL || b == NULL) {
        return 0;
    }
    if (sv_compare_semver(a, b) != 0) {
        return 0;
    }
    if (a->has_build != b->has_build) {
        return 0;
    }
    if (a->has_build) {
        return sv_bytes_equal(a->build, a->build_len, b->build, b->build_len);
    }
    return 1;
}

WASM_EXPORT int sv_semver_diff(const SV_SEMVER *a, const SV_SEMVER *b) {
    if (a == NULL || b == NULL) {
        return SV_ERR_INVALID;
    }
    if (a->major != b->major) {
        return SV_DIFF_MAJOR;
    }
    if (a->minor != b->minor) {
        return SV_DIFF_MINOR;
    }
    if (a->patch != b->patch) {
        return SV_DIFF_PATCH;
    }
    if (sv_compare_prerelease(a, b) != 0) {
        return SV_DIFF_PRERELEASE;
    }
    if (a->has_build != b->has_build ||
        (a->has_build && !sv_bytes_equal(a->build, a->build_len, b->build, b->build_len))) {
        return SV_DIFF_BUILD;
    }
    return SV_DIFF_EQUAL;
}

/* ---- Range / constraint matcher ---- */

typedef enum {
    SV_OP_EQ = 0,
    SV_OP_NEQ,
    SV_OP_GT,
    SV_OP_GTE,
    SV_OP_LT,
    SV_OP_LTE
} SV_COMP_OP;

typedef struct {
    SV_COMP_OP op;
    SV_SEMVER  ver;
} SV_COMP;

typedef struct {
    SV_COMP  comps[SV_MAX_RANGE_COMPS];
    uint32_t count;
    int      has_neg_range;
    SV_SEMVER neg_lo;
    SV_SEMVER neg_hi;
} SV_COMP_SET;

/* Static range comparator set (avoid stack usage). */
static SV_COMP_SET g_comp_set;

/* Parsed partial version for ranges: missing/wildcard components have has_* = 0. */
typedef struct {
    int       has_major;
    int       has_minor;
    int       has_patch;
    DWORD     major;
    DWORD     minor;
    DWORD     patch;
    DWORD     has_pre;
    DWORD     pre_len;
    BYTE      pre[SV_MAX_PRE_LEN + 1u];
} SV_PARTIAL;

static SV_PARTIAL g_partial_a;
static SV_PARTIAL g_partial_b;

INTERNAL int sv_parse_partial_part(const BYTE *src, uint32_t len, uint32_t *pos, int *has_val, DWORD *out) {
    uint32_t p = *pos;
    if (p >= len) {
        return SV_ERR_BAD_RANGE;
    }
    if (sv_is_wildcard_char(src[p])) {
        p++;
        if (p < len && src[p] != (BYTE)'.') {
            return SV_ERR_BAD_RANGE;
        }
        *pos = p;
        *has_val = 0;
        *out = 0u;
        return SV_OK;
    }
    if (sv_parse_u32_strict(src, len, &p, out) != SV_OK) {
        return SV_ERR_BAD_RANGE;
    }
    *pos = p;
    *has_val = 1;
    return SV_OK;
}

/* Parse partial version: [vV]? (M|*) (.(m|*) (.(p|*))?)? (-pre)? (+build)? */
INTERNAL int sv_parse_partial(const BYTE *src, uint32_t len, SV_PARTIAL *out) {
    uint32_t pos = 0u;
    sv_memzero(out, sizeof(SV_PARTIAL));

    if (len == 0u) {
        return SV_ERR_BAD_RANGE;
    }
    if (src[0] == (BYTE)'v' || src[0] == (BYTE)'V') {
        pos = 1u;
        if (pos >= len) {
            return SV_ERR_BAD_RANGE;
        }
    }

    if (sv_parse_partial_part(src, len, &pos, &out->has_major, &out->major) != SV_OK) {
        return SV_ERR_BAD_RANGE;
    }
    if (pos < len && src[pos] == (BYTE)'.') {
        pos++;
        if (sv_parse_partial_part(src, len, &pos, &out->has_minor, &out->minor) != SV_OK) {
            return SV_ERR_BAD_RANGE;
        }
        if (pos < len && src[pos] == (BYTE)'.') {
            pos++;
            if (sv_parse_partial_part(src, len, &pos, &out->has_patch, &out->patch) != SV_OK) {
                return SV_ERR_BAD_RANGE;
            }
        }
    }

    /* If an earlier component is wildcard, lower components are also ignored as wildcard. */
    if (!out->has_major) {
        out->has_minor = 0;
        out->has_patch = 0;
        out->minor = 0u;
        out->patch = 0u;
    } else if (!out->has_minor) {
        out->has_patch = 0;
        out->patch = 0u;
    }

    if (pos < len && src[pos] == (BYTE)'-') {
        uint32_t pre_start = pos + 1u;
        uint32_t pre_end = pre_start;
        uint32_t pre_len;
        if (!out->has_major || !out->has_minor || !out->has_patch) {
            /* Prerelease on a wildcard tuple is invalid in strict range syntax. */
            return SV_ERR_BAD_RANGE;
        }
        while (pre_end < len && src[pre_end] != (BYTE)'+') {
            pre_end++;
        }
        pre_len = pre_end - pre_start;
        if (pre_len > SV_MAX_PRE_LEN) {
            return SV_ERR_BAD_RANGE;
        }
        if (sv_validate_ident_list(src + pre_start, pre_len, 1) != SV_OK) {
            return SV_ERR_BAD_RANGE;
        }
        out->has_pre = 1u;
        out->pre_len = pre_len;
        sv_memcpy(out->pre, src + pre_start, pre_len);
        out->pre[pre_len] = 0u;
        pos = pre_end;
    }

    if (pos < len && src[pos] == (BYTE)'+') {
        uint32_t b_start = pos + 1u;
        uint32_t b_len = len - b_start;
        if (b_len > SV_MAX_BUILD_LEN) {
            return SV_ERR_BAD_RANGE;
        }
        if (sv_validate_ident_list(src + b_start, b_len, 0) != SV_OK) {
            return SV_ERR_BAD_RANGE;
        }
        pos = len;
    }

    if (pos != len) {
        return SV_ERR_BAD_RANGE;
    }
    return SV_OK;
}

INTERNAL void sv_partial_to_semver(const SV_PARTIAL *p, SV_SEMVER *out) {
    sv_clear_semver(out);
    out->major = p->has_major ? p->major : 0u;
    out->minor = p->has_minor ? p->minor : 0u;
    out->patch = p->has_patch ? p->patch : 0u;
    if (p->has_pre && p->pre_len > 0u) {
        out->has_pre = 1u;
        out->pre_len = p->pre_len;
        sv_memcpy(out->pre, p->pre, p->pre_len);
        out->pre[p->pre_len] = 0u;
    }
}

INTERNAL int sv_add_comp(SV_COMP_SET *set, SV_COMP_OP op, const SV_SEMVER *ver) {
    if (set->count >= SV_MAX_RANGE_COMPS) {
        return SV_ERR_OVERFLOW;
    }
    set->comps[set->count].op = op;
    sv_copy_semver(&set->comps[set->count].ver, ver);
    set->count++;
    return SV_OK;
}

INTERNAL int sv_add_upper_from_partial(SV_COMP_SET *set, const SV_PARTIAL *p) {
    sv_clear_semver(&g_work_hi);
    if (!p->has_major) {
        return SV_OK;
    }
    if (!p->has_minor) {
        if (p->major == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = p->major + 1u;
        sv_set_pre_zero(&g_work_hi);
        return sv_add_comp(set, SV_OP_LT, &g_work_hi);
    }
    if (!p->has_patch) {
        if (p->minor == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = p->major;
        g_work_hi.minor = p->minor + 1u;
        sv_set_pre_zero(&g_work_hi);
        return sv_add_comp(set, SV_OP_LT, &g_work_hi);
    }
    sv_partial_to_semver(p, &g_work_hi);
    return sv_add_comp(set, SV_OP_LTE, &g_work_hi);
}

INTERNAL int sv_emit_caret(SV_COMP_SET *set, const SV_PARTIAL *p) {
    int rc;
    sv_partial_to_semver(p, &g_work_lo);
    if (!p->has_major) {
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    }
    rc = sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    if (rc != SV_OK) {
        return rc;
    }
    sv_clear_semver(&g_work_hi);
    if (p->major > 0u) {
        if (p->major == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = p->major + 1u;
    } else if (!p->has_minor) {
        g_work_hi.major = 1u;
    } else if (p->minor > 0u) {
        if (p->minor == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = 0u;
        g_work_hi.minor = p->minor + 1u;
    } else if (!p->has_patch) {
        g_work_hi.major = 0u;
        g_work_hi.minor = 1u;
    } else {
        if (p->patch == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = 0u;
        g_work_hi.minor = 0u;
        g_work_hi.patch = p->patch + 1u;
    }
    sv_set_pre_zero(&g_work_hi);
    return sv_add_comp(set, SV_OP_LT, &g_work_hi);
}

INTERNAL int sv_emit_tilde(SV_COMP_SET *set, const SV_PARTIAL *p) {
    int rc;
    sv_partial_to_semver(p, &g_work_lo);
    if (!p->has_major) {
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    }
    rc = sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    if (rc != SV_OK) {
        return rc;
    }
    sv_clear_semver(&g_work_hi);
    if (!p->has_minor) {
        if (p->major == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = p->major + 1u;
    } else {
        if (p->minor == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        g_work_hi.major = p->major;
        g_work_hi.minor = p->minor + 1u;
    }
    sv_set_pre_zero(&g_work_hi);
    return sv_add_comp(set, SV_OP_LT, &g_work_hi);
}

INTERNAL int sv_emit_plain_or_eq(SV_COMP_SET *set, const SV_PARTIAL *p) {
    int rc;
    if (!p->has_major) {
        sv_clear_semver(&g_work_lo);
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    }
    if (p->has_major && p->has_minor && p->has_patch) {
        sv_partial_to_semver(p, &g_work_lo);
        return sv_add_comp(set, SV_OP_EQ, &g_work_lo);
    }
    sv_partial_to_semver(p, &g_work_lo);
    rc = sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    if (rc != SV_OK) {
        return rc;
    }
    return sv_add_upper_from_partial(set, p);
}

INTERNAL int sv_emit_neq(SV_COMP_SET *set, const SV_PARTIAL *p) {
    if (!p->has_major) {
        /* != * matches nothing: represent as <0.0.0-0 */
        sv_clear_semver(&g_work_lo);
        sv_set_pre_zero(&g_work_lo);
        return sv_add_comp(set, SV_OP_LT, &g_work_lo);
    }
    if (p->has_major && p->has_minor && p->has_patch) {
        sv_partial_to_semver(p, &g_work_lo);
        return sv_add_comp(set, SV_OP_NEQ, &g_work_lo);
    }
    /* Partial != (e.g. !=1.2.x): version must be < 1.2.0-0 OR >= 1.3.0-0 */
    if (set->has_neg_range) {
        return SV_ERR_BAD_RANGE;
    }
    set->has_neg_range = 1;
    sv_clear_semver(&set->neg_lo);
    set->neg_lo.major = p->major;
    set->neg_lo.minor = p->has_minor ? p->minor : 0u;
    set->neg_lo.patch = 0u;
    sv_set_pre_zero(&set->neg_lo);

    sv_clear_semver(&set->neg_hi);
    if (!p->has_minor) {
        if (p->major == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        set->neg_hi.major = p->major + 1u;
    } else {
        if (p->minor == 0xFFFFFFFFu) {
            return SV_ERR_OVERFLOW;
        }
        set->neg_hi.major = p->major;
        set->neg_hi.minor = p->minor + 1u;
    }
    sv_set_pre_zero(&set->neg_hi);
    return SV_OK;
}

INTERNAL int sv_emit_single_comp(SV_COMP_SET *set, int op_kind, const SV_PARTIAL *p) {
    /* op_kind: 0=plain/=, 1=!=, 2=>, 3=>=, 4=<, 5=<=, 6=^, 7=~ */
    switch (op_kind) {
    case 0:
        return sv_emit_plain_or_eq(set, p);
    case 1:
        return sv_emit_neq(set, p);
    case 2: /* > */
        if (!p->has_major) {
            sv_clear_semver(&g_work_lo);
            sv_set_pre_zero(&g_work_lo);
            return sv_add_comp(set, SV_OP_LT, &g_work_lo);
        }
        if (p->has_major && p->has_minor && p->has_patch) {
            sv_partial_to_semver(p, &g_work_lo);
            return sv_add_comp(set, SV_OP_GT, &g_work_lo);
        }
        sv_clear_semver(&g_work_lo);
        if (!p->has_minor) {
            if (p->major == 0xFFFFFFFFu) {
                return SV_ERR_OVERFLOW;
            }
            g_work_lo.major = p->major + 1u;
        } else {
            if (p->minor == 0xFFFFFFFFu) {
                return SV_ERR_OVERFLOW;
            }
            g_work_lo.major = p->major;
            g_work_lo.minor = p->minor + 1u;
        }
        sv_set_pre_zero(&g_work_lo);
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    case 3: /* >= */
        sv_partial_to_semver(p, &g_work_lo);
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    case 4: /* < */
        if (!p->has_major) {
            sv_clear_semver(&g_work_hi);
            sv_set_pre_zero(&g_work_hi);
            return sv_add_comp(set, SV_OP_LT, &g_work_hi);
        }
        if (p->has_major && p->has_minor && p->has_patch) {
            sv_partial_to_semver(p, &g_work_hi);
            return sv_add_comp(set, SV_OP_LT, &g_work_hi);
        }
        sv_clear_semver(&g_work_hi);
        g_work_hi.major = p->major;
        g_work_hi.minor = p->has_minor ? p->minor : 0u;
        g_work_hi.patch = 0u;
        sv_set_pre_zero(&g_work_hi);
        return sv_add_comp(set, SV_OP_LT, &g_work_hi);
    case 5: /* <= */
        if (!p->has_major) {
            sv_clear_semver(&g_work_lo);
            return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
        }
        return sv_add_upper_from_partial(set, p);
    case 6: /* ^ */
        return sv_emit_caret(set, p);
    case 7: /* ~ */
        return sv_emit_tilde(set, p);
    default:
        return SV_ERR_BAD_RANGE;
    }
}

/* Read next whitespace-delimited token from s[pos..len). Returns token length. */
INTERNAL uint32_t sv_next_token(const BYTE *s, uint32_t len, uint32_t *pos, uint32_t *tok_start) {
    uint32_t p = *pos;
    uint32_t start;
    while (p < len && sv_is_space(s[p])) {
        p++;
    }
    start = p;
    while (p < len && !sv_is_space(s[p])) {
        p++;
    }
    *tok_start = start;
    *pos = p;
    return p - start;
}

INTERNAL int sv_is_operator_only(const BYTE *tok, uint32_t len, int *op_kind) {
    if (len == 1u) {
        if (tok[0] == (BYTE)'=') { *op_kind = 0; return 1; }
        if (tok[0] == (BYTE)'>') { *op_kind = 2; return 1; }
        if (tok[0] == (BYTE)'<') { *op_kind = 4; return 1; }
        if (tok[0] == (BYTE)'^') { *op_kind = 6; return 1; }
        if (tok[0] == (BYTE)'~') { *op_kind = 7; return 1; }
    } else if (len == 2u) {
        if (tok[0] == (BYTE)'=' && tok[1] == (BYTE)'=') { *op_kind = 0; return 1; }
        if (tok[0] == (BYTE)'!' && tok[1] == (BYTE)'=') { *op_kind = 1; return 1; }
        if (tok[0] == (BYTE)'>' && tok[1] == (BYTE)'=') { *op_kind = 3; return 1; }
        if (tok[0] == (BYTE)'<' && tok[1] == (BYTE)'=') { *op_kind = 5; return 1; }
    }
    return 0;
}

INTERNAL uint32_t sv_consume_op_prefix(const BYTE *tok, uint32_t len, int *op_kind) {
    if (len >= 2u) {
        if (tok[0] == (BYTE)'=' && tok[1] == (BYTE)'=') { *op_kind = 0; return 2u; }
        if (tok[0] == (BYTE)'!' && tok[1] == (BYTE)'=') { *op_kind = 1; return 2u; }
        if (tok[0] == (BYTE)'>' && tok[1] == (BYTE)'=') { *op_kind = 3; return 2u; }
        if (tok[0] == (BYTE)'<' && tok[1] == (BYTE)'=') { *op_kind = 5; return 2u; }
    }
    if (len >= 1u) {
        if (tok[0] == (BYTE)'=') { *op_kind = 0; return 1u; }
        if (tok[0] == (BYTE)'>') { *op_kind = 2; return 1u; }
        if (tok[0] == (BYTE)'<') { *op_kind = 4; return 1u; }
        if (tok[0] == (BYTE)'^') { *op_kind = 6; return 1u; }
        if (tok[0] == (BYTE)'~') { *op_kind = 7; return 1u; }
    }
    *op_kind = 0;
    return 0u;
}

INTERNAL int sv_parse_comp_set(const BYTE *s, uint32_t len, SV_COMP_SET *set) {
    uint32_t pos = 0u;
    int rc;

    sv_memzero(set, sizeof(SV_COMP_SET));

    while (pos < len && sv_is_space(s[pos])) {
        pos++;
    }
    if (pos == len) {
        /* Empty OR branch matches everything non-prerelease (>=0.0.0). */
        sv_clear_semver(&g_work_lo);
        return sv_add_comp(set, SV_OP_GTE, &g_work_lo);
    }

    while (pos < len) {
        uint32_t t1_start = 0u;
        uint32_t t1_len = sv_next_token(s, len, &pos, &t1_start);
        int op_kind = 0;
        uint32_t op_len;

        if (t1_len == 0u) {
            break;
        }

        /* Check for hyphen range: <partial1> - <partial2> */
        {
            uint32_t save_pos = pos;
            uint32_t t2_start = 0u;
            uint32_t t2_len = sv_next_token(s, len, &save_pos, &t2_start);
            if (t2_len == 1u && s[t2_start] == (BYTE)'-') {
                uint32_t t3_start = 0u;
                uint32_t t3_len = sv_next_token(s, len, &save_pos, &t3_start);
                if (t3_len == 0u) {
                    return SV_ERR_BAD_RANGE;
                }
                if (sv_parse_partial(s + t1_start, t1_len, &g_partial_a) != SV_OK) {
                    return SV_ERR_BAD_RANGE;
                }
                if (sv_parse_partial(s + t3_start, t3_len, &g_partial_b) != SV_OK) {
                    return SV_ERR_BAD_RANGE;
                }
                sv_partial_to_semver(&g_partial_a, &g_work_lo);
                rc = sv_add_comp(set, SV_OP_GTE, &g_work_lo);
                if (rc != SV_OK) {
                    return rc;
                }
                rc = sv_add_upper_from_partial(set, &g_partial_b);
                if (rc != SV_OK) {
                    return rc;
                }
                pos = save_pos;
                continue;
            }
        }

        if (sv_is_operator_only(s + t1_start, t1_len, &op_kind)) {
            uint32_t v_start = 0u;
            uint32_t v_len = sv_next_token(s, len, &pos, &v_start);
            if (v_len == 0u) {
                return SV_ERR_BAD_RANGE;
            }
            if (sv_parse_partial(s + v_start, v_len, &g_partial_a) != SV_OK) {
                return SV_ERR_BAD_RANGE;
            }
            rc = sv_emit_single_comp(set, op_kind, &g_partial_a);
            if (rc != SV_OK) {
                return rc;
            }
        } else {
            op_len = sv_consume_op_prefix(s + t1_start, t1_len, &op_kind);
            if (op_len >= t1_len) {
                return SV_ERR_BAD_RANGE;
            }
            if (sv_parse_partial(s + t1_start + op_len, t1_len - op_len, &g_partial_a) != SV_OK) {
                return SV_ERR_BAD_RANGE;
            }
            rc = sv_emit_single_comp(set, op_kind, &g_partial_a);
            if (rc != SV_OK) {
                return rc;
            }
        }
    }

    return SV_OK;
}

INTERNAL int sv_eval_comp_set(const SV_SEMVER *ver, const SV_COMP_SET *set, DWORD flags) {
    uint32_t i;
    int include_pre = ((flags & SV_MATCH_INCLUDE_PRERELEASE) != 0u) ? 1 : 0;

    for (i = 0u; i < set->count; i++) {
        int cmp = sv_compare_semver(ver, &set->comps[i].ver);
        int ok = 0;
        switch (set->comps[i].op) {
        case SV_OP_EQ:  ok = (cmp == 0); break;
        case SV_OP_NEQ: ok = (cmp != 0); break;
        case SV_OP_GT:  ok = (cmp > 0);  break;
        case SV_OP_GTE: ok = (cmp >= 0); break;
        case SV_OP_LT:  ok = (cmp < 0);  break;
        case SV_OP_LTE: ok = (cmp <= 0); break;
        }
        if (!ok) {
            return 0;
        }
    }

    if (set->has_neg_range) {
        if (sv_compare_semver(ver, &set->neg_lo) >= 0 &&
            sv_compare_semver(ver, &set->neg_hi) < 0) {
            return 0;
        }
    }

    /* Standard SemVer range prerelease gating (same rule as node-semver). */
    if (ver->has_pre && !include_pre) {
        int allowed = 0;
        for (i = 0u; i < set->count; i++) {
            const SV_SEMVER *cv = &set->comps[i].ver;
            if (cv->has_pre && sv_same_core(ver, cv)) {
                /* Do not treat synthetic -0 upper bounds (pre=="0") as prerelease opt-in. */
                if (!(set->comps[i].op == SV_OP_LT && cv->pre_len == 1u && cv->pre[0] == (BYTE)'0')) {
                    allowed = 1;
                    break;
                }
            }
        }
        if (!allowed) {
            return 0;
        }
    }

    return 1;
}

WASM_EXPORT int sv_range_valid(const BYTE *range, uint32_t range_len) {
    uint32_t pos = 0u;

    if (range == NULL && range_len > 0u) {
        return 0;
    }

    while (pos <= range_len) {
        uint32_t start = pos;
        while (pos < range_len) {
            if (range[pos] == (BYTE)'|' && pos + 1u < range_len && range[pos + 1u] == (BYTE)'|') {
                break;
            }
            pos++;
        }
        if (sv_parse_comp_set(range + start, pos - start, &g_comp_set) != SV_OK) {
            return 0;
        }
        if (pos >= range_len) {
            break;
        }
        pos += 2u;
    }
    return 1;
}

WASM_EXPORT int sv_satisfies(const SV_SEMVER *ver, const BYTE *range, uint32_t range_len, DWORD flags) {
    uint32_t pos = 0u;
    int matched = 0;

    if (ver == NULL || (range == NULL && range_len > 0u)) {
        return SV_ERR_INVALID;
    }

    while (pos <= range_len) {
        uint32_t start = pos;
        int rc;
        while (pos < range_len) {
            if (range[pos] == (BYTE)'|' && pos + 1u < range_len && range[pos + 1u] == (BYTE)'|') {
                break;
            }
            pos++;
        }
        rc = sv_parse_comp_set(range + start, pos - start, &g_comp_set);
        if (rc != SV_OK) {
            return rc;
        }
        if (!matched && sv_eval_comp_set(ver, &g_comp_set, flags)) {
            matched = 1;
        }
        if (pos >= range_len) {
            break;
        }
        pos += 2u;
    }
    return matched;
}

WASM_EXPORT int sv_satisfies_str(
    const BYTE *ver_str,
    uint32_t ver_len,
    const BYTE *range,
    uint32_t range_len,
    DWORD flags
) {
    int rc = sv_parse_semver_flags(ver_str, ver_len, SV_PARSE_ALLOW_V | SV_PARSE_ALLOW_WHITESPACE, &g_work_neg);
    if (rc != SV_OK) {
        return rc;
    }
    return sv_satisfies(&g_work_neg, range, range_len, flags);
}

WASM_EXPORT int sv_max_satisfying(
    const SV_SEMVER *vers,
    uint32_t count,
    const BYTE *range,
    uint32_t range_len,
    DWORD flags
) {
    uint32_t i;
    int best = -1;

    if (vers == NULL && count > 0u) {
        return SV_ERR_INVALID;
    }
    if (!sv_range_valid(range, range_len)) {
        return SV_ERR_BAD_RANGE;
    }
    for (i = 0u; i < count; i++) {
        int m = sv_satisfies(&vers[i], range, range_len, flags);
        if (m < 0) {
            return m;
        }
        if (m == 1) {
            if (best < 0 || sv_compare_semver(&vers[i], &g_work_max) > 0) {
                best = (int)i;
                sv_copy_semver(&g_work_max, &vers[i]);
            }
        }
    }
    return best;
}

WASM_EXPORT int sv_min_satisfying(
    const SV_SEMVER *vers,
    uint32_t count,
    const BYTE *range,
    uint32_t range_len,
    DWORD flags
) {
    uint32_t i;
    int best = -1;

    if (vers == NULL && count > 0u) {
        return SV_ERR_INVALID;
    }
    if (!sv_range_valid(range, range_len)) {
        return SV_ERR_BAD_RANGE;
    }
    for (i = 0u; i < count; i++) {
        int m = sv_satisfies(&vers[i], range, range_len, flags);
        if (m < 0) {
            return m;
        }
        if (m == 1) {
            if (best < 0 || sv_compare_semver(&vers[i], &g_work_min) < 0) {
                best = (int)i;
                sv_copy_semver(&g_work_min, &vers[i]);
            }
        }
    }
    return best;
}

/* ---- Windows 4-part VS_FIXEDFILEINFO version helpers ---- */

WASM_EXPORT DWORD sv_winver_pack_ms(DWORD major, DWORD minor) {
    return ((major & 0xFFFFu) << 16) | (minor & 0xFFFFu);
}

WASM_EXPORT DWORD sv_winver_pack_ls(DWORD build, DWORD revision) {
    return ((build & 0xFFFFu) << 16) | (revision & 0xFFFFu);
}

WASM_EXPORT ULONGLONG sv_winver_pack64(DWORD major, DWORD minor, DWORD build, DWORD revision) {
    ULONGLONG ms = (ULONGLONG)sv_winver_pack_ms(major, minor);
    ULONGLONG ls = (ULONGLONG)sv_winver_pack_ls(build, revision);
    return (ms << 32) | ls;
}

WASM_EXPORT DWORD sv_winver_major(DWORD ms) {
    return (ms >> 16) & 0xFFFFu;
}

WASM_EXPORT DWORD sv_winver_minor(DWORD ms) {
    return ms & 0xFFFFu;
}

WASM_EXPORT DWORD sv_winver_build(DWORD ls) {
    return (ls >> 16) & 0xFFFFu;
}

WASM_EXPORT DWORD sv_winver_revision(DWORD ls) {
    return ls & 0xFFFFu;
}

INTERNAL int sv_parse_u16_component(const BYTE *src, uint32_t len, uint32_t *pos, DWORD *out) {
    uint32_t p = *pos;
    DWORD acc = 0u;
    uint32_t digits = 0u;

    while (p < len && sv_is_digit(src[p])) {
        acc = acc * 10u + (DWORD)(src[p] - (BYTE)'0');
        if (acc > 65535u) {
            return SV_ERR_OUT_OF_RANGE;
        }
        digits++;
        p++;
    }
    if (digits == 0u) {
        return SV_ERR_BAD_FORMAT;
    }
    *pos = p;
    *out = acc;
    return SV_OK;
}

WASM_EXPORT int sv_winver_parse_flex(const BYTE *src, uint32_t len, DWORD flags, DWORD *out_ms, DWORD *out_ls) {
    uint32_t start = 0u;
    uint32_t end = len;
    uint32_t pos = 0u;
    DWORD parts[4] = { 0u, 0u, 0u, 0u };
    uint32_t count = 0u;
    int allow_partial = ((flags & SV_WINPARSE_ALLOW_PARTIAL) != 0u) ? 1 : 0;
    int allow_comma = ((flags & SV_WINPARSE_ALLOW_COMMA) != 0u) ? 1 : 0;
    int allow_ws = ((flags & SV_WINPARSE_ALLOW_WS) != 0u) ? 1 : 0;
    int rc;

    if (src == NULL || out_ms == NULL || out_ls == NULL) {
        return SV_ERR_INVALID;
    }

    if (allow_ws) {
        while (start < end && sv_is_space(src[start])) {
            start++;
        }
        while (end > start && sv_is_space(src[end - 1u])) {
            end--;
        }
    }
    if (start >= end) {
        return SV_ERR_BAD_FORMAT;
    }
    src += start;
    len = end - start;

    while (count < 4u) {
        if (allow_ws && count > 0u) {
            while (pos < len && sv_is_space(src[pos])) {
                pos++;
            }
        }
        rc = sv_parse_u16_component(src, len, &pos, &parts[count]);
        if (rc != SV_OK) {
            return rc;
        }
        count++;
        if (pos == len) {
            break;
        }
        if (allow_ws) {
            while (pos < len && sv_is_space(src[pos])) {
                pos++;
            }
        }
        if (count < 4u && pos < len &&
            (src[pos] == (BYTE)'.' || (allow_comma && src[pos] == (BYTE)','))) {
            pos++;
            if (pos == len) {
                return SV_ERR_BAD_FORMAT;
            }
        } else {
            return SV_ERR_BAD_FORMAT;
        }
    }

    if (pos != len) {
        return SV_ERR_BAD_FORMAT;
    }
    if (!allow_partial && count != 4u) {
        return SV_ERR_BAD_FORMAT;
    }

    *out_ms = sv_winver_pack_ms(parts[0], parts[1]);
    *out_ls = sv_winver_pack_ls(parts[2], parts[3]);
    return SV_OK;
}

WASM_EXPORT int sv_winver_parse(const BYTE *src, uint32_t len, DWORD *out_ms, DWORD *out_ls) {
    return sv_winver_parse_flex(src, len, SV_WINPARSE_STRICT, out_ms, out_ls);
}

WASM_EXPORT int sv_winver_compare(DWORD ms1, DWORD ls1, DWORD ms2, DWORD ls2) {
    if (ms1 < ms2) {
        return -1;
    }
    if (ms1 > ms2) {
        return 1;
    }
    if (ls1 < ls2) {
        return -1;
    }
    if (ls1 > ls2) {
        return 1;
    }
    return 0;
}

WASM_EXPORT int sv_winver_compare64(ULONGLONG v1, ULONGLONG v2) {
    if (v1 < v2) {
        return -1;
    }
    if (v1 > v2) {
        return 1;
    }
    return 0;
}

WASM_EXPORT int sv_winver_compare_str(const BYTE *a, uint32_t a_len, const BYTE *b, uint32_t b_len) {
    DWORD ms1 = 0u, ls1 = 0u, ms2 = 0u, ls2 = 0u;
    if (sv_winver_parse_flex(a, a_len, SV_WINPARSE_ALLOW_PARTIAL | SV_WINPARSE_ALLOW_WS, &ms1, &ls1) != SV_OK) {
        return SV_CMP_ERROR;
    }
    if (sv_winver_parse_flex(b, b_len, SV_WINPARSE_ALLOW_PARTIAL | SV_WINPARSE_ALLOW_WS, &ms2, &ls2) != SV_OK) {
        return SV_CMP_ERROR;
    }
    return sv_winver_compare(ms1, ls1, ms2, ls2);
}

WASM_EXPORT int sv_winver_format_parts(
    DWORD major,
    DWORD minor,
    DWORD build,
    DWORD revision,
    BYTE *dst,
    uint32_t cap
) {
    uint32_t need;
    uint32_t pos = 0u;

    if (dst == NULL) {
        return SV_ERR_INVALID;
    }
    if (major > 65535u || minor > 65535u || build > 65535u || revision > 65535u) {
        return SV_ERR_OUT_OF_RANGE;
    }

    need = sv_u32_decimal_len(major) + 1u
         + sv_u32_decimal_len(minor) + 1u
         + sv_u32_decimal_len(build) + 1u
         + sv_u32_decimal_len(revision);

    if (need > cap) {
        return SV_ERR_BUFFER_SMALL;
    }

    pos += sv_write_u32(major, dst + pos, cap - pos);
    dst[pos++] = (BYTE)'.';
    pos += sv_write_u32(minor, dst + pos, cap - pos);
    dst[pos++] = (BYTE)'.';
    pos += sv_write_u32(build, dst + pos, cap - pos);
    dst[pos++] = (BYTE)'.';
    pos += sv_write_u32(revision, dst + pos, cap - pos);
    if (pos < cap) {
        dst[pos] = 0u;
    }
    return (int)pos;
}

WASM_EXPORT int sv_winver_format(DWORD ms, DWORD ls, BYTE *dst, uint32_t cap) {
    return sv_winver_format_parts(
        sv_winver_major(ms),
        sv_winver_minor(ms),
        sv_winver_build(ls),
        sv_winver_revision(ls),
        dst,
        cap
    );
}

WASM_EXPORT int sv_winver_format64(ULONGLONG v, BYTE *dst, uint32_t cap) {
    return sv_winver_format((DWORD)(v >> 32), (DWORD)(v & 0xFFFFFFFFu), dst, cap);
}

WASM_EXPORT int sv_winver_to_semver(DWORD ms, DWORD ls, DWORD flags, SV_SEMVER *out) {
    DWORD rev = sv_winver_revision(ls);
    if (out == NULL) {
        return SV_ERR_INVALID;
    }
    sv_clear_semver(out);
    out->major = sv_winver_major(ms);
    out->minor = sv_winver_minor(ms);
    out->patch = sv_winver_build(ls);
    if ((flags & SV_WIN_TO_SEMVER_REV_BUILD) != 0u && rev != 0u) {
        out->has_build = 1u;
        out->build_len = sv_write_u32(rev, out->build, SV_MAX_BUILD_LEN);
        out->build[out->build_len] = 0u;
    }
    return SV_OK;
}

WASM_EXPORT int sv_semver_to_winver(const SV_SEMVER *ver, DWORD *out_ms, DWORD *out_ls) {
    if (ver == NULL || out_ms == NULL || out_ls == NULL) {
        return SV_ERR_INVALID;
    }
    if (ver->major > 65535u || ver->minor > 65535u || ver->patch > 65535u) {
        return SV_ERR_OUT_OF_RANGE;
    }
    *out_ms = sv_winver_pack_ms(ver->major, ver->minor);
    *out_ls = sv_winver_pack_ls(ver->patch, 0u);
    return SV_OK;
}

/* ---- VS_FIXEDFILEINFO binary struct helpers ---- */

WASM_EXPORT int sv_ffi_init(
    SV_VS_FIXEDFILEINFO *ffi,
    DWORD file_ms,
    DWORD file_ls,
    DWORD prod_ms,
    DWORD prod_ls,
    DWORD file_flags,
    DWORD file_type,
    DWORD file_subtype
) {
    if (ffi == NULL) {
        return SV_ERR_INVALID;
    }
    sv_memzero(ffi, sizeof(SV_VS_FIXEDFILEINFO));
    ffi->dwSignature = SV_VS_FFI_SIGNATURE;
    ffi->dwStrucVersion = SV_VS_FFI_STRUCVERSION;
    ffi->dwFileVersionMS = file_ms;
    ffi->dwFileVersionLS = file_ls;
    ffi->dwProductVersionMS = prod_ms;
    ffi->dwProductVersionLS = prod_ls;
    ffi->dwFileFlagsMask = 0x3Fu;
    ffi->dwFileFlags = file_flags;
    ffi->dwFileOS = SV_VOS_NT_WINDOWS32;
    ffi->dwFileType = file_type;
    ffi->dwFileSubtype = file_subtype;
    return SV_OK;
}

WASM_EXPORT int sv_ffi_validate(const SV_VS_FIXEDFILEINFO *ffi, uint32_t byte_len) {
    if (ffi == NULL || byte_len < (uint32_t)sizeof(SV_VS_FIXEDFILEINFO)) {
        return 0;
    }
    return (ffi->dwSignature == SV_VS_FFI_SIGNATURE) ? 1 : 0;
}

WASM_EXPORT int sv_ffi_compare_file_ver(const SV_VS_FIXEDFILEINFO *a, const SV_VS_FIXEDFILEINFO *b) {
    if (!sv_ffi_validate(a, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO)) ||
        !sv_ffi_validate(b, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO))) {
        return SV_CMP_ERROR;
    }
    return sv_winver_compare(a->dwFileVersionMS, a->dwFileVersionLS, b->dwFileVersionMS, b->dwFileVersionLS);
}

WASM_EXPORT int sv_ffi_compare_product_ver(const SV_VS_FIXEDFILEINFO *a, const SV_VS_FIXEDFILEINFO *b) {
    if (!sv_ffi_validate(a, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO)) ||
        !sv_ffi_validate(b, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO))) {
        return SV_CMP_ERROR;
    }
    return sv_winver_compare(a->dwProductVersionMS, a->dwProductVersionLS, b->dwProductVersionMS, b->dwProductVersionLS);
}

WASM_EXPORT int sv_ffi_format_file_ver(const SV_VS_FIXEDFILEINFO *ffi, BYTE *dst, uint32_t cap) {
    if (!sv_ffi_validate(ffi, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO))) {
        return SV_ERR_INVALID;
    }
    return sv_winver_format(ffi->dwFileVersionMS, ffi->dwFileVersionLS, dst, cap);
}

WASM_EXPORT int sv_ffi_format_product_ver(const SV_VS_FIXEDFILEINFO *ffi, BYTE *dst, uint32_t cap) {
    if (!sv_ffi_validate(ffi, (uint32_t)sizeof(SV_VS_FIXEDFILEINFO))) {
        return SV_ERR_INVALID;
    }
    return sv_winver_format(ffi->dwProductVersionMS, ffi->dwProductVersionLS, dst, cap);
}
