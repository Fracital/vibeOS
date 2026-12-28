/*
 * Standalone freestanding wasm32 path normalizer and glob/fnmatch matcher.
 *
 * Backing libraries / origins:
 *   - pathcch.dll / shlwapi.dll (Win32 path classification, normalization,
 *     split, join, common prefix, relative path, reserved device names)
 *   - POSIX libgen.h / fnmatch.h (dirname, basename, wildcard matching)
 *
 * Features:
 *   - Win32 and POSIX path prefix classifier (relative, rooted, drive-relative,
 *     drive-absolute, UNC \\server\share, extended-length \\?\ and \\?\UNC\,
 *     device \\.\)
 *   - Separator and dot-segment normalizer resolving . and .. without escaping
 *     root, drive, UNC share, extended, or device prefixes
 *   - dirname, basename, extension, stem, split, change_ext
 *   - path join, common prefix (segment-aligned), is_subpath, relative
 *   - Linear-time O(N * T) NFA glob/fnmatch matcher (no exponential backtracking)
 *     supporting *, ?, ** pathstar, [abc]/[a-z]/[!...]/[^...], POSIX classes
 *     [:alpha:] etc., escaping, PERIOD, and case-insensitive NT mode
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers and tables are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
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

/* ---- Version and status codes ---- */

#define GP_VERSION 0x00010000u

#define GP_OK             0
#define GP_ERR_BAD_ARG   (-1)
#define GP_ERR_TOO_SMALL (-2)
#define GP_ERR_SYNTAX    (-3)

/* ---- Path kinds ---- */

#define GP_KIND_EMPTY          0u
#define GP_KIND_RELATIVE       1u
#define GP_KIND_ROOTED         2u
#define GP_KIND_DRIVE_RELATIVE 3u
#define GP_KIND_DRIVE_ABS      4u
#define GP_KIND_UNC            5u
#define GP_KIND_EXTENDED       6u
#define GP_KIND_DEVICE         7u
#define GP_KIND_POSIX_ABS      8u

/* ---- Path flags ---- */

#define GP_FLAG_POSIX            (1u << 0)
#define GP_FLAG_TRAILING_SEP     (1u << 1)
#define GP_FLAG_LOWERCASE        (1u << 2)
#define GP_FLAG_FORCE_BSLASH     (1u << 3)
#define GP_FLAG_NO_DOTDOT_ESCAPE (1u << 4)
#define GP_FLAG_RAW_EXTENDED     (1u << 5)
#define GP_FLAG_CASE_INSENSITIVE (1u << 6)

/* ---- Glob flags ---- */

#define GP_GLOB_CASE_INSENSITIVE (1u << 0)
#define GP_GLOB_NO_ESCAPE        (1u << 1)
#define GP_GLOB_WIN32            (1u << 2)
#define GP_GLOB_NO_PATHNAME      (1u << 3)
#define GP_GLOB_PERIOD           (1u << 4)

/* ---- Static buffers (64 KiB wasm32 stack limit) ---- */

#define GP_SCRATCH_CAP   65536u
#define GP_OUT_CAP       65536u
#define GP_PAT_CAP       16384u
#define GP_STAGE_CAP     8192u
#define GP_MAX_SEGS      512u
#define GP_MAX_TOKENS    512u
#define GP_MAX_CLASSES   256u

static BYTE g_scratch[GP_SCRATCH_CAP];
static BYTE g_out[GP_OUT_CAP];
static BYTE g_pat_buf[GP_PAT_CAP];

static BYTE g_stage_a[GP_STAGE_CAP];
static BYTE g_stage_b[GP_STAGE_CAP];
static BYTE g_stage_c[GP_STAGE_CAP];
static BYTE g_stage_d[GP_STAGE_CAP];

static DWORD g_seg_off[GP_MAX_SEGS];
static DWORD g_seg_len[GP_MAX_SEGS];
static DWORD g_seg_off_b[GP_MAX_SEGS];
static DWORD g_seg_len_b[GP_MAX_SEGS];

static LONG g_last_error = GP_OK;

/* ---- Volatile memory helpers (avoid clang emitting memcpy/memset) ---- */

INTERNAL void gp_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void gp_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

/* ---- Character helpers ---- */

INTERNAL int gp_is_ascii_alpha(BYTE c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

INTERNAL int gp_is_ascii_digit(BYTE c) {
    return c >= '0' && c <= '9';
}

INTERNAL int gp_is_ascii_alnum(BYTE c) {
    return gp_is_ascii_alpha(c) || gp_is_ascii_digit(c);
}

INTERNAL BYTE gp_ascii_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL BYTE gp_ascii_upper(BYTE c) {
    if (c >= 'a' && c <= 'z') {
        return (BYTE)(c - ('a' - 'A'));
    }
    return c;
}

INTERNAL int gp_is_sep(BYTE c, DWORD flags) {
    if (flags & GP_FLAG_POSIX) {
        return c == '/';
    }
    return c == '\\' || c == '/';
}

INTERNAL int gp_glob_is_sep(BYTE c, DWORD flags) {
    if (flags & GP_GLOB_WIN32) {
        return c == '\\' || c == '/';
    }
    return c == '/';
}

INTERNAL BYTE gp_preferred_sep(DWORD flags) {
    if (flags & GP_FLAG_POSIX) {
        return '/';
    }
    return '\\';
}

INTERNAL int gp_char_eq(BYTE a, BYTE b, int ci) {
    if (ci) {
        return gp_ascii_lower(a) == gp_ascii_lower(b);
    }
    return a == b;
}

INTERNAL int gp_is_ci_path(DWORD flags) {
    if (flags & GP_FLAG_CASE_INSENSITIVE) {
        return 1;
    }
    if (flags & GP_FLAG_POSIX) {
        return 0;
    }
    return 1;
}

/* ---- Internal path prefix parser ---- */

typedef struct {
    DWORD kind;
    DWORD prefix_len;
    DWORD is_abs;
    DWORD is_raw_extended;
    BYTE  drive;
} gp_prefix_info_t;

INTERNAL int gp_match_ci_ascii(const BYTE *s, DWORD len, DWORD pos, const char *lit, DWORD lit_len) {
    DWORD i;
    if (pos + lit_len > len) {
        return 0;
    }
    for (i = 0; i < lit_len; i++) {
        if (gp_ascii_lower(s[pos + i]) != gp_ascii_lower((BYTE)lit[i])) {
            return 0;
        }
    }
    return 1;
}

INTERNAL DWORD gp_skip_unc_server_share(const BYTE *path, DWORD len, DWORD pos) {
    DWORD p = pos;
    /* Skip server component */
    while (p < len && path[p] != '\\' && path[p] != '/') {
        p++;
    }
    if (p == pos) {
        return pos;
    }
    /* Skip separator(s) between server and share */
    if (p >= len) {
        return p;
    }
    while (p < len && (path[p] == '\\' || path[p] == '/')) {
        p++;
    }
    if (p >= len) {
        return p;
    }
    /* Skip share component */
    while (p < len && path[p] != '\\' && path[p] != '/') {
        p++;
    }
    /* Include one trailing separator if present */
    if (p < len && (path[p] == '\\' || path[p] == '/')) {
        p++;
    }
    return p;
}

INTERNAL void gp_parse_prefix(const BYTE *path, DWORD len, DWORD flags, gp_prefix_info_t *info) {
    info->kind = GP_KIND_EMPTY;
    info->prefix_len = 0;
    info->is_abs = 0;
    info->is_raw_extended = 0;
    info->drive = 0;

    if (!path || len == 0) {
        return;
    }

    if (flags & GP_FLAG_POSIX) {
        if (path[0] == '/') {
            info->kind = GP_KIND_POSIX_ABS;
            info->prefix_len = 1;
            info->is_abs = 1;
        } else {
            info->kind = GP_KIND_RELATIVE;
            info->prefix_len = 0;
            info->is_abs = 0;
        }
        return;
    }

    /* Extended-length \\?\ or device \\.\ */
    if (len >= 4 &&
        (path[0] == '\\' || path[0] == '/') &&
        (path[1] == '\\' || path[1] == '/') &&
        (path[2] == '?' || path[2] == '.') &&
        (path[3] == '\\' || path[3] == '/')) {
        if (path[2] == '?') {
            info->kind = GP_KIND_EXTENDED;
            info->is_abs = 1;
            info->is_raw_extended = 1;
            /* \\?\UNC\server\share\ */
            if (len >= 8 && gp_match_ci_ascii(path, len, 4, "UNC", 3) &&
                (path[7] == '\\' || path[7] == '/')) {
                DWORD p = 8;
                while (p < len && (path[p] == '\\' || path[p] == '/')) {
                    p++;
                }
                info->prefix_len = gp_skip_unc_server_share(path, len, p);
                return;
            }
            /* \\?\C:\ or \\?\C: */
            if (len >= 6 && gp_is_ascii_alpha(path[4]) && path[5] == ':') {
                info->drive = gp_ascii_upper(path[4]);
                if (len >= 7 && (path[6] == '\\' || path[6] == '/')) {
                    info->prefix_len = 7;
                } else {
                    info->prefix_len = 6;
                }
                return;
            }
            /* \\?\Volume{...}\ or other \\?\<root>\ */
            {
                DWORD p = 4;
                while (p < len && path[p] != '\\' && path[p] != '/') {
                    p++;
                }
                if (p < len && (path[p] == '\\' || path[p] == '/')) {
                    p++;
                }
                info->prefix_len = p;
                return;
            }
        } else {
            info->kind = GP_KIND_DEVICE;
            info->prefix_len = 4;
            info->is_abs = 1;
            return;
        }
    }

    /* UNC \\server\share\ */
    if (len >= 2 &&
        (path[0] == '\\' || path[0] == '/') &&
        (path[1] == '\\' || path[1] == '/')) {
        DWORD p = 2;
        while (p < len && (path[p] == '\\' || path[p] == '/')) {
            p++;
        }
        if (p == len) {
            /* Just "\\" or "//" */
            info->kind = GP_KIND_ROOTED;
            info->prefix_len = 1;
            info->is_abs = 0;
            return;
        }
        info->kind = GP_KIND_UNC;
        info->prefix_len = gp_skip_unc_server_share(path, len, p);
        info->is_abs = 1;
        return;
    }

    /* Drive C:\ or C: */
    if (len >= 2 && gp_is_ascii_alpha(path[0]) && path[1] == ':') {
        info->drive = gp_ascii_upper(path[0]);
        if (len >= 3 && (path[2] == '\\' || path[2] == '/')) {
            info->kind = GP_KIND_DRIVE_ABS;
            info->prefix_len = 3;
            info->is_abs = 1;
        } else {
            info->kind = GP_KIND_DRIVE_RELATIVE;
            info->prefix_len = 2;
            info->is_abs = 0;
        }
        return;
    }

    /* Rooted \foo or /foo */
    if (path[0] == '\\' || path[0] == '/') {
        info->kind = GP_KIND_ROOTED;
        info->prefix_len = 1;
        info->is_abs = 0;
        return;
    }

    /* Relative */
    info->kind = GP_KIND_RELATIVE;
    info->prefix_len = 0;
    info->is_abs = 0;
}

/* ---- Internal copy helper ---- */

INTERNAL LONG gp_copy_out(const BYTE *src, DWORD src_len, BYTE *out, DWORD out_cap) {
    if (!out && out_cap > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (src_len > out_cap) {
        g_last_error = GP_ERR_TOO_SMALL;
        return GP_ERR_TOO_SMALL;
    }
    if (src_len > 0 && src != out) {
        gp_memcpy(out, src, src_len);
    }
    if (src_len < out_cap) {
        out[src_len] = 0;
    }
    g_last_error = GP_OK;
    return (LONG)src_len;
}

/* ---- Internal segment splitter (on already-normalized or raw tail) ---- */

INTERNAL DWORD gp_split_segs(
    const BYTE *s,
    DWORD start,
    DWORD end,
    DWORD flags,
    DWORD *offs,
    DWORD *lens,
    DWORD max_segs
) {
    DWORD count = 0;
    DWORD p = start;
    while (p < end) {
        DWORD seg_start;
        DWORD seg_len;
        while (p < end && gp_is_sep(s[p], flags)) {
            p++;
        }
        if (p >= end) {
            break;
        }
        seg_start = p;
        while (p < end && !gp_is_sep(s[p], flags)) {
            p++;
        }
        seg_len = p - seg_start;
        if (seg_len > 0 && count < max_segs) {
            offs[count] = seg_start;
            lens[count] = seg_len;
            count++;
        }
    }
    return count;
}

/* ---- Internal normalizer into a provided buffer ---- */

INTERNAL LONG gp_normalize_internal(
    const BYTE *in,
    DWORD in_len,
    BYTE *out,
    DWORD out_cap,
    DWORD flags,
    BYTE *scratch
) {
    gp_prefix_info_t pinfo;
    BYTE sep = gp_preferred_sep(flags);
    DWORD i;
    DWORD out_pos = 0;
    DWORD had_trailing = 0;
    DWORD raw_n = 0;
    DWORD seg_count = 0;
    DWORD can_escape = 0;
    int lowercase = (flags & GP_FLAG_LOWERCASE) != 0;

    if (!in && in_len > 0) {
        return GP_ERR_BAD_ARG;
    }
    if (in_len > GP_STAGE_CAP) {
        return GP_ERR_TOO_SMALL;
    }

    if (in_len == 0) {
        return 0;
    }

    /* Copy input to scratch so in == out works safely */
    gp_memcpy(scratch, in, in_len);

    gp_parse_prefix(scratch, in_len, flags, &pinfo);

    /* Literal \\?\ path when GP_FLAG_RAW_EXTENDED is requested */
    if (pinfo.is_raw_extended && (flags & GP_FLAG_RAW_EXTENDED)) {
        if (in_len > out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        for (i = 0; i < in_len; i++) {
            BYTE c = scratch[i];
            if (lowercase) {
                c = gp_ascii_lower(c);
            }
            out[i] = c;
        }
        if (in_len < out_cap) {
            out[in_len] = 0;
        }
        return (LONG)in_len;
    }

    had_trailing = (in_len > pinfo.prefix_len && gp_is_sep(scratch[in_len - 1], flags)) ? 1u : 0u;

    /* Emit normalized prefix */
    if (pinfo.kind == GP_KIND_POSIX_ABS) {
        if (out_pos >= out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = '/';
    } else if (pinfo.kind == GP_KIND_ROOTED) {
        if (out_pos >= out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = sep;
    } else if (pinfo.kind == GP_KIND_DRIVE_ABS) {
        if (out_pos + 3 > out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = lowercase ? gp_ascii_lower(pinfo.drive) : pinfo.drive;
        out[out_pos++] = ':';
        out[out_pos++] = sep;
    } else if (pinfo.kind == GP_KIND_DRIVE_RELATIVE) {
        if (out_pos + 2 > out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = lowercase ? gp_ascii_lower(pinfo.drive) : pinfo.drive;
        out[out_pos++] = ':';
    } else if (pinfo.kind == GP_KIND_UNC || pinfo.kind == GP_KIND_EXTENDED || pinfo.kind == GP_KIND_DEVICE) {
        DWORD prev_sep = 0;
        for (i = 0; i < pinfo.prefix_len; i++) {
            BYTE c = scratch[i];
            if (gp_is_sep(c, flags)) {
                /* Preserve the leading \\ for UNC, extended, device */
                if (i >= 2 && prev_sep) {
                    continue;
                }
                c = sep;
                prev_sep = 1;
            } else {
                prev_sep = 0;
                if (lowercase) {
                    c = gp_ascii_lower(c);
                }
            }
            if (out_pos >= out_cap) {
                return GP_ERR_TOO_SMALL;
            }
            out[out_pos++] = c;
        }
        /* Ensure \\?\C:\ and \\server\share\ keep trailing sep if input had body */
        if (in_len > pinfo.prefix_len && out_pos > 0 && out[out_pos - 1] != sep) {
            if (out_pos >= out_cap) {
                return GP_ERR_TOO_SMALL;
            }
            out[out_pos++] = sep;
        }
    }

    /* Relative and drive-relative paths may keep leading .. segments */
    can_escape = (pinfo.kind == GP_KIND_RELATIVE || pinfo.kind == GP_KIND_DRIVE_RELATIVE) ? 1u : 0u;
    if (flags & GP_FLAG_NO_DOTDOT_ESCAPE) {
        can_escape = 0;
    }

    /* Split tail into raw segments and resolve . / .. */
    raw_n = gp_split_segs(scratch, pinfo.prefix_len, in_len, flags, g_seg_off, g_seg_len, GP_MAX_SEGS);
    for (i = 0; i < raw_n; i++) {
        DWORD so = g_seg_off[i];
        DWORD sl = g_seg_len[i];
        if (sl == 1 && scratch[so] == '.') {
            continue;
        }
        if (sl == 2 && scratch[so] == '.' && scratch[so + 1] == '.') {
            if (seg_count > 0) {
                DWORD po = g_seg_off_b[seg_count - 1];
                DWORD pl = g_seg_len_b[seg_count - 1];
                if (!(pl == 2 && scratch[po] == '.' && scratch[po + 1] == '.')) {
                    seg_count--;
                    continue;
                }
            }
            if (!can_escape) {
                continue;
            }
        }
        g_seg_off_b[seg_count] = so;
        g_seg_len_b[seg_count] = sl;
        seg_count++;
    }

    /* Emit resolved segments */
    for (i = 0; i < seg_count; i++) {
        DWORD j;
        DWORD so = g_seg_off_b[i];
        DWORD sl = g_seg_len_b[i];
        if (i > 0) {
            if (out_pos >= out_cap) {
                return GP_ERR_TOO_SMALL;
            }
            out[out_pos++] = sep;
        }
        if (out_pos + sl > out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        for (j = 0; j < sl; j++) {
            BYTE c = scratch[so + j];
            out[out_pos++] = lowercase ? gp_ascii_lower(c) : c;
        }
    }

    /* Empty relative path normalizes to "." */
    if (seg_count == 0 && pinfo.kind == GP_KIND_RELATIVE) {
        if (out_pos >= out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = '.';
    }

    /* Optional trailing separator */
    if ((flags & GP_FLAG_TRAILING_SEP) && had_trailing && out_pos > 0 && out[out_pos - 1] != sep) {
        if (out_pos >= out_cap) {
            return GP_ERR_TOO_SMALL;
        }
        out[out_pos++] = sep;
    }

    if (out_pos < out_cap) {
        out[out_pos] = 0;
    }
    return (LONG)out_pos;
}

/* ---- Internal split into [dir_off, dir_len, base_off, base_len, stem_off, stem_len, ext_off, ext_len] ---- */

INTERNAL void gp_split_internal(const BYTE *path, DWORD len, DWORD flags, DWORD parts[8]) {
    gp_prefix_info_t pinfo;
    DWORD eff_len = len;
    DWORD last_sep = 0;
    int has_sep = 0;
    DWORD i;
    DWORD base_off, base_len;
    DWORD dot_pos = 0;
    int has_dot = 0;

    for (i = 0; i < 8; i++) {
        parts[i] = 0;
    }
    if (!path || len == 0) {
        return;
    }

    gp_parse_prefix(path, len, flags, &pinfo);

    /* Strip trailing separators beyond prefix */
    while (eff_len > pinfo.prefix_len && gp_is_sep(path[eff_len - 1], flags)) {
        eff_len--;
    }

    /* Entire path is just a root/prefix */
    if (eff_len <= pinfo.prefix_len) {
        parts[0] = 0;
        parts[1] = len;
        return;
    }

    /* Find last separator after prefix */
    for (i = pinfo.prefix_len; i < eff_len; i++) {
        if (gp_is_sep(path[i], flags)) {
            last_sep = i;
            has_sep = 1;
        }
    }

    if (has_sep) {
        parts[0] = 0;
        parts[1] = last_sep;
        base_off = last_sep + 1;
    } else if (pinfo.prefix_len > 0) {
        parts[0] = 0;
        parts[1] = pinfo.prefix_len;
        base_off = pinfo.prefix_len;
    } else {
        parts[0] = 0;
        parts[1] = 0;
        base_off = 0;
    }

    base_len = eff_len - base_off;
    parts[2] = base_off;
    parts[3] = base_len;

    /* Find last '.' in basename, ignoring a leading dot (e.g. .bashrc) */
    for (i = 1; i < base_len; i++) {
        if (path[base_off + i] == '.') {
            dot_pos = i;
            has_dot = 1;
        }
    }

    if (has_dot) {
        parts[4] = base_off;
        parts[5] = dot_pos;
        parts[6] = base_off + dot_pos;
        parts[7] = base_len - dot_pos;
    } else {
        parts[4] = base_off;
        parts[5] = base_len;
        parts[6] = eff_len;
        parts[7] = 0;
    }
}

/* ---- Linear-time glob/fnmatch token compiler & NFA engine ---- */

#define TOK_LIT          0u
#define TOK_ANY          1u
#define TOK_STAR         2u
#define TOK_PATHSTAR_SEG 3u
#define TOK_PATHSTAR_ANY 4u
#define TOK_CLASS        5u

typedef struct {
    BYTE kind;
    BYTE ch;
    WORD class_idx;
} gp_tok_t;

static gp_tok_t g_toks[GP_MAX_TOKENS];
static DWORD    g_ntoks = 0;
static BYTE     g_class_maps[GP_MAX_CLASSES][32];
static DWORD    g_nclasses = 0;
static DWORD    g_compiled_flags = 0;

/* Two state arrays per token: primary state and secondary (inside segment) for PATHSTAR_SEG */
static BYTE g_cur_a[GP_MAX_TOKENS + 1];
static BYTE g_cur_b[GP_MAX_TOKENS + 1];
static BYTE g_nxt_a[GP_MAX_TOKENS + 1];
static BYTE g_nxt_b[GP_MAX_TOKENS + 1];

INTERNAL void gp_bm_set(BYTE bm[32], BYTE c) {
    bm[c >> 3] |= (BYTE)(1u << (c & 7u));
}

INTERNAL int gp_bm_test(const BYTE bm[32], BYTE c) {
    return (bm[c >> 3] >> (c & 7u)) & 1;
}

INTERNAL void gp_bm_set_ci(BYTE bm[32], BYTE c, int ci) {
    gp_bm_set(bm, c);
    if (ci) {
        gp_bm_set(bm, gp_ascii_lower(c));
        gp_bm_set(bm, gp_ascii_upper(c));
    }
}

INTERNAL int gp_is_posix_class(const BYTE *pat, DWORD len, DWORD pos, DWORD *end_pos, BYTE bm[32], int ci) {
    const char *names[9] = {
        "alpha", "digit", "alnum", "lower", "upper",
        "space", "xdigit", "punct", "blank"
    };
    const DWORD nlens[9] = { 5, 5, 5, 5, 5, 5, 6, 5, 5 };
    DWORD k, j;
    if (pos + 4 >= len || pat[pos] != '[' || pat[pos + 1] != ':') {
        return 0;
    }
    for (k = 0; k < 9; k++) {
        DWORD nl = nlens[k];
        if (pos + 2 + nl + 2 <= len &&
            pat[pos + 2 + nl] == ':' &&
            pat[pos + 2 + nl + 1] == ']') {
            int match = 1;
            for (j = 0; j < nl; j++) {
                if (pat[pos + 2 + j] != (BYTE)names[k][j]) {
                    match = 0;
                    break;
                }
            }
            if (match) {
                DWORD c;
                for (c = 0; c < 128; c++) {
                    BYTE ch = (BYTE)c;
                    int hit = 0;
                    switch (k) {
                        case 0: hit = gp_is_ascii_alpha(ch); break;
                        case 1: hit = gp_is_ascii_digit(ch); break;
                        case 2: hit = gp_is_ascii_alnum(ch); break;
                        case 3: hit = (ch >= 'a' && ch <= 'z') || (ci && ch >= 'A' && ch <= 'Z'); break;
                        case 4: hit = (ch >= 'A' && ch <= 'Z') || (ci && ch >= 'a' && ch <= 'z'); break;
                        case 5: hit = (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\f' || ch == '\v'); break;
                        case 6: hit = gp_is_ascii_digit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'); break;
                        case 7: hit = (ch >= 0x21 && ch <= 0x7E && !gp_is_ascii_alnum(ch)); break;
                        case 8: hit = (ch == ' ' || ch == '\t'); break;
                        default: break;
                    }
                    if (hit) {
                        gp_bm_set(bm, ch);
                    }
                }
                *end_pos = pos + 2 + nl + 2;
                return 1;
            }
        }
    }
    return 0;
}

INTERNAL int gp_parse_char_class(
    const BYTE *pat,
    DWORD pat_len,
    DWORD start,
    DWORD flags,
    DWORD *out_next,
    WORD *out_class_idx
) {
    BYTE bm[32];
    DWORD p = start + 1;
    int negate = 0;
    int ci = (flags & GP_GLOB_CASE_INSENSITIVE) != 0;
    int no_esc = (flags & GP_GLOB_NO_ESCAPE) != 0;
    DWORD first = 1;
    DWORD i;

    if (p >= pat_len || g_nclasses >= GP_MAX_CLASSES) {
        return 0;
    }

    gp_memzero(bm, sizeof(bm));

    if (pat[p] == '!' || pat[p] == '^') {
        negate = 1;
        p++;
    }

    while (p < pat_len) {
        DWORD end_pos = 0;
        BYTE c;

        if (!first && pat[p] == ']') {
            if (negate) {
                for (i = 0; i < 32; i++) {
                    bm[i] = (BYTE)~bm[i];
                }
                if (!(flags & GP_GLOB_NO_PATHNAME)) {
                    bm['/' >> 3] &= (BYTE)~(1u << ('/' & 7u));
                    if (flags & GP_GLOB_WIN32) {
                        bm['\\' >> 3] &= (BYTE)~(1u << ('\\' & 7u));
                    }
                }
            }
            gp_memcpy(g_class_maps[g_nclasses], bm, 32);
            *out_class_idx = (WORD)g_nclasses;
            g_nclasses++;
            *out_next = p + 1;
            return 1;
        }
        first = 0;

        if (gp_is_posix_class(pat, pat_len, p, &end_pos, bm, ci)) {
            p = end_pos;
            continue;
        }

        if (!no_esc && pat[p] == '\\' && p + 1 < pat_len) {
            p++;
        }
        c = pat[p++];

        /* Range a-z */
        if (p + 1 < pat_len && pat[p] == '-' && pat[p + 1] != ']') {
            BYTE end_c;
            p++; /* skip '-' */
            if (!no_esc && pat[p] == '\\' && p + 1 < pat_len) {
                p++;
            }
            end_c = pat[p++];
            if (c <= end_c) {
                DWORD rc;
                for (rc = (DWORD)c; rc <= (DWORD)end_c; rc++) {
                    gp_bm_set_ci(bm, (BYTE)rc, ci);
                }
            }
        } else {
            gp_bm_set_ci(bm, c, ci);
        }
    }

    /* Unclosed '[' */
    return 0;
}

INTERNAL LONG gp_compile_glob(const BYTE *pat, DWORD pat_len, DWORD flags) {
    DWORD p = 0;
    int no_esc = (flags & GP_GLOB_NO_ESCAPE) != 0;
    int ci = (flags & GP_GLOB_CASE_INSENSITIVE) != 0;
    int no_path = (flags & GP_GLOB_NO_PATHNAME) != 0;

    g_ntoks = 0;
    g_nclasses = 0;
    g_compiled_flags = flags;

    while (p < pat_len) {
        BYTE c = pat[p];

        if (g_ntoks >= GP_MAX_TOKENS) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }

        if (!no_esc && c == '\\' && p + 1 < pat_len) {
            BYTE lit = pat[p + 1];
            g_toks[g_ntoks].kind = TOK_LIT;
            g_toks[g_ntoks].ch = ci ? gp_ascii_lower(lit) : lit;
            g_toks[g_ntoks].class_idx = 0;
            g_ntoks++;
            p += 2;
            continue;
        }

        if (c == '*') {
            DWORD star_start = p;
            DWORD star_count = 0;
            int at_seg_start = (star_start == 0) || gp_glob_is_sep(pat[star_start - 1], flags);
            int at_seg_end;
            while (p < pat_len && pat[p] == '*') {
                star_count++;
                p++;
            }
            at_seg_end = (p == pat_len) || gp_glob_is_sep(pat[p], flags);

            if (!no_path && star_count >= 2 && at_seg_start && at_seg_end) {
                if (p < pat_len && gp_glob_is_sep(pat[p], flags)) {
                    /* pathstar-slash or a/<pathstar>/b: matches 0 or more complete segments ending with sep */
                    g_toks[g_ntoks].kind = TOK_PATHSTAR_SEG;
                    g_toks[g_ntoks].ch = 0;
                    g_toks[g_ntoks].class_idx = 0;
                    g_ntoks++;
                    p++; /* consume trailing separator */
                } else {
                    /* Trailing ** at end of pattern: matches anything remaining */
                    g_toks[g_ntoks].kind = TOK_PATHSTAR_ANY;
                    g_toks[g_ntoks].ch = 0;
                    g_toks[g_ntoks].class_idx = 0;
                    g_ntoks++;
                }
            } else {
                /* Collapse consecutive stars */
                if (g_ntoks == 0 || g_toks[g_ntoks - 1].kind != (no_path ? TOK_PATHSTAR_ANY : TOK_STAR)) {
                    g_toks[g_ntoks].kind = no_path ? TOK_PATHSTAR_ANY : TOK_STAR;
                    g_toks[g_ntoks].ch = 0;
                    g_toks[g_ntoks].class_idx = 0;
                    g_ntoks++;
                }
            }
            continue;
        }

        if (c == '?') {
            g_toks[g_ntoks].kind = TOK_ANY;
            g_toks[g_ntoks].ch = 0;
            g_toks[g_ntoks].class_idx = 0;
            g_ntoks++;
            p++;
            continue;
        }

        if (c == '[') {
            DWORD next_p = 0;
            WORD cls_idx = 0;
            if (gp_parse_char_class(pat, pat_len, p, flags, &next_p, &cls_idx)) {
                g_toks[g_ntoks].kind = TOK_CLASS;
                g_toks[g_ntoks].ch = 0;
                g_toks[g_ntoks].class_idx = cls_idx;
                g_ntoks++;
                p = next_p;
                continue;
            }
        }

        g_toks[g_ntoks].kind = TOK_LIT;
        g_toks[g_ntoks].ch = ci ? gp_ascii_lower(c) : c;
        g_toks[g_ntoks].class_idx = 0;
        g_ntoks++;
        p++;
    }

    g_last_error = GP_OK;
    return (LONG)g_ntoks;
}

INTERNAL void gp_epsilon_closure(BYTE *sa, const BYTE *sb, DWORD ntoks) {
    DWORD j;
    (void)sb;
    for (j = 0; j < ntoks; j++) {
        if (!sa[j]) {
            continue;
        }
        if (g_toks[j].kind == TOK_STAR ||
            g_toks[j].kind == TOK_PATHSTAR_SEG ||
            g_toks[j].kind == TOK_PATHSTAR_ANY) {
            sa[j + 1] = 1;
        }
    }
}

INTERNAL LONG gp_match_compiled_internal(const BYTE *text, DWORD text_len, DWORD flags) {
    DWORD n = g_ntoks;
    DWORD i, j;
    int ci = (flags & GP_GLOB_CASE_INSENSITIVE) != 0;
    int no_path = (flags & GP_GLOB_NO_PATHNAME) != 0;
    int period = (flags & GP_GLOB_PERIOD) != 0;
    int win32 = (flags & GP_GLOB_WIN32) != 0;
    int seg_start = 1;

    gp_memzero(g_cur_a, n + 1);
    gp_memzero(g_cur_b, n + 1);
    g_cur_a[0] = 1;
    gp_epsilon_closure(g_cur_a, g_cur_b, n);

    for (i = 0; i < text_len; i++) {
        BYTE raw_c = text[i];
        BYTE fold_c = ci ? gp_ascii_lower(raw_c) : raw_c;
        int is_sep = gp_glob_is_sep(raw_c, flags);
        int block_period = period && seg_start && raw_c == '.';
        int any_active = 0;

        gp_memzero(g_nxt_a, n + 1);
        gp_memzero(g_nxt_b, n + 1);

        for (j = 0; j < n; j++) {
            BYTE kind = g_toks[j].kind;
            int sa = g_cur_a[j];
            int sb = g_cur_b[j];
            if (!sa && !sb) {
                continue;
            }

            switch (kind) {
                case TOK_LIT:
                    if (sa) {
                        BYTE tc = g_toks[j].ch;
                        if (win32 && (tc == '/' || tc == '\\') && is_sep) {
                            g_nxt_a[j + 1] = 1;
                            any_active = 1;
                        } else if (fold_c == tc) {
                            g_nxt_a[j + 1] = 1;
                            any_active = 1;
                        }
                    }
                    break;

                case TOK_ANY:
                    if (sa && !block_period && (no_path || !is_sep)) {
                        g_nxt_a[j + 1] = 1;
                        any_active = 1;
                    }
                    break;

                case TOK_CLASS:
                    if (sa && !block_period && (no_path || !is_sep)) {
                        if (gp_bm_test(g_class_maps[g_toks[j].class_idx], raw_c)) {
                            g_nxt_a[j + 1] = 1;
                            any_active = 1;
                        }
                    }
                    break;

                case TOK_STAR:
                    if (sa && !block_period && !is_sep) {
                        g_nxt_a[j] = 1;
                        any_active = 1;
                    }
                    break;

                case TOK_PATHSTAR_ANY:
                    if (sa && !(block_period && is_sep == 0 && i == 0)) {
                        if (block_period) {
                            /* Leading '.' in a segment not matched by wildcard when GP_GLOB_PERIOD */
                            break;
                        }
                        g_nxt_a[j] = 1;
                        any_active = 1;
                    }
                    break;

                case TOK_PATHSTAR_SEG:
                    /* State A = at segment start (can match 0 segments via epsilon).
                     * State B = inside a segment (must see a separator to return to A). */
                    if (sa) {
                        if (is_sep) {
                            g_nxt_a[j] = 1;
                            any_active = 1;
                        } else if (!(period && raw_c == '.')) {
                            g_nxt_b[j] = 1;
                            any_active = 1;
                        }
                    }
                    if (sb) {
                        if (is_sep) {
                            g_nxt_a[j] = 1;
                            any_active = 1;
                        } else {
                            g_nxt_b[j] = 1;
                            any_active = 1;
                        }
                    }
                    break;

                default:
                    break;
            }
        }

        if (!any_active) {
            return 0;
        }

        gp_epsilon_closure(g_nxt_a, g_nxt_b, n);
        gp_memcpy(g_cur_a, g_nxt_a, n + 1);
        gp_memcpy(g_cur_b, g_nxt_b, n + 1);
        seg_start = is_sep ? 1 : 0;
    }

    return g_cur_a[n] ? 1 : 0;
}

/* ============================================================================
 * Exported wasm32 API
 * ============================================================================ */

WASM_EXPORT DWORD gp_version(void) {
    return GP_VERSION;
}

WASM_EXPORT LONG gp_last_error(void) {
    return g_last_error;
}

WASM_EXPORT BYTE *gp_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD gp_scratch_cap(void) {
    return GP_SCRATCH_CAP;
}

WASM_EXPORT BYTE *gp_out_ptr(void) {
    return g_out;
}

WASM_EXPORT DWORD gp_out_cap(void) {
    return GP_OUT_CAP;
}

WASM_EXPORT BYTE *gp_pat_ptr(void) {
    return g_pat_buf;
}

WASM_EXPORT DWORD gp_pat_cap(void) {
    return GP_PAT_CAP;
}

/* ---- Classification ---- */

WASM_EXPORT DWORD gp_classify(const BYTE *path, DWORD len, DWORD flags) {
    gp_prefix_info_t info;
    gp_parse_prefix(path, len, flags, &info);
    return info.kind;
}

WASM_EXPORT DWORD gp_prefix_len(const BYTE *path, DWORD len, DWORD flags) {
    gp_prefix_info_t info;
    gp_parse_prefix(path, len, flags, &info);
    return info.prefix_len;
}

WASM_EXPORT DWORD gp_is_absolute(const BYTE *path, DWORD len, DWORD flags) {
    gp_prefix_info_t info;
    gp_parse_prefix(path, len, flags, &info);
    return info.is_abs;
}

WASM_EXPORT DWORD gp_drive_letter(const BYTE *path, DWORD len) {
    gp_prefix_info_t info;
    gp_parse_prefix(path, len, 0, &info);
    return (DWORD)info.drive;
}

WASM_EXPORT DWORD gp_is_reserved_name(const BYTE *name, DWORD len) {
    DWORD stem_len = len;
    DWORD i;
    BYTE u[4];

    if (!name || len == 0) {
        return 0;
    }

    /* Trim trailing dots and spaces */
    while (stem_len > 0 && (name[stem_len - 1] == ' ' || name[stem_len - 1] == '.')) {
        stem_len--;
    }
    /* Ignore extension starting at first '.' */
    for (i = 0; i < stem_len; i++) {
        if (name[i] == '.') {
            stem_len = i;
            break;
        }
    }
    while (stem_len > 0 && name[stem_len - 1] == ' ') {
        stem_len--;
    }

    if (stem_len != 3 && stem_len != 4) {
        return 0;
    }
    for (i = 0; i < stem_len; i++) {
        u[i] = gp_ascii_upper(name[i]);
    }

    if (stem_len == 3) {
        if (u[0] == 'C' && u[1] == 'O' && u[2] == 'N') return 1;
        if (u[0] == 'P' && u[1] == 'R' && u[2] == 'N') return 1;
        if (u[0] == 'A' && u[1] == 'U' && u[2] == 'X') return 1;
        if (u[0] == 'N' && u[1] == 'U' && u[2] == 'L') return 1;
    } else {
        if (u[0] == 'C' && u[1] == 'O' && u[2] == 'M' && u[3] >= '1' && u[3] <= '9') return 1;
        if (u[0] == 'L' && u[1] == 'P' && u[2] == 'T' && u[3] >= '1' && u[3] <= '9') return 1;
    }
    return 0;
}

/* ---- Normalization & separators ---- */

WASM_EXPORT LONG gp_normalize(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    LONG rc = gp_normalize_internal(in, in_len, out, out_cap, flags, g_stage_a);
    g_last_error = (rc < 0) ? rc : GP_OK;
    return rc;
}

WASM_EXPORT DWORD gp_strip_trailing_sep(BYTE *path, DWORD len, DWORD flags) {
    gp_prefix_info_t pinfo;
    DWORD eff = len;
    if (!path || len == 0) {
        return 0;
    }
    gp_parse_prefix(path, len, flags, &pinfo);
    while (eff > pinfo.prefix_len && gp_is_sep(path[eff - 1], flags)) {
        eff--;
    }
    return eff;
}

WASM_EXPORT LONG gp_add_trailing_sep(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    BYTE sep = gp_preferred_sep(flags);
    LONG rc;
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(in, 0, out, out_cap);
    }
    rc = gp_copy_out(in, in_len, out, out_cap);
    if (rc < 0) {
        return rc;
    }
    if (!gp_is_sep(out[in_len - 1], flags)) {
        if (in_len >= out_cap) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }
        out[in_len] = sep;
        if (in_len + 1 < out_cap) {
            out[in_len + 1] = 0;
        }
        return (LONG)(in_len + 1);
    }
    return (LONG)in_len;
}

/* ---- Split / dirname / basename / extension / stem / change_ext ---- */

WASM_EXPORT LONG gp_split(const BYTE *in, DWORD in_len, DWORD flags, DWORD *out_parts) {
    if (!out_parts) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    gp_split_internal(in, in_len, flags, out_parts);
    g_last_error = GP_OK;
    return GP_OK;
}

WASM_EXPORT LONG gp_dirname(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    DWORD parts[8];
    BYTE dot = '.';
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(&dot, 1, out, out_cap);
    }
    gp_split_internal(in, in_len, flags, parts);
    if (parts[1] == 0) {
        return gp_copy_out(&dot, 1, out, out_cap);
    }
    return gp_copy_out(in + parts[0], parts[1], out, out_cap);
}

WASM_EXPORT LONG gp_basename(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    DWORD parts[8];
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(in, 0, out, out_cap);
    }
    gp_split_internal(in, in_len, flags, parts);
    return gp_copy_out(in + parts[2], parts[3], out, out_cap);
}

WASM_EXPORT LONG gp_extension(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    DWORD parts[8];
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(in, 0, out, out_cap);
    }
    gp_split_internal(in, in_len, flags, parts);
    return gp_copy_out(in + parts[6], parts[7], out, out_cap);
}

WASM_EXPORT LONG gp_stem(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap, DWORD flags) {
    DWORD parts[8];
    if (!in && in_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(in, 0, out, out_cap);
    }
    gp_split_internal(in, in_len, flags, parts);
    return gp_copy_out(in + parts[4], parts[5], out, out_cap);
}

WASM_EXPORT LONG gp_change_ext(
    const BYTE *in,
    DWORD in_len,
    const BYTE *new_ext,
    DWORD new_ext_len,
    BYTE *out,
    DWORD out_cap,
    DWORD flags
) {
    DWORD parts[8];
    DWORD prefix_end;
    DWORD need_dot = 0;
    DWORD total;

    if ((!in && in_len > 0) || (!new_ext && new_ext_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    if (in_len == 0) {
        return gp_copy_out(in, 0, out, out_cap);
    }
    gp_split_internal(in, in_len, flags, parts);
    if (parts[3] == 0) {
        return gp_copy_out(in, in_len, out, out_cap);
    }
    prefix_end = parts[4] + parts[5];
    if (new_ext_len > 0 && new_ext[0] != '.') {
        need_dot = 1;
    }
    total = prefix_end + need_dot + new_ext_len;
    if (total > out_cap || total > GP_STAGE_CAP) {
        g_last_error = GP_ERR_TOO_SMALL;
        return GP_ERR_TOO_SMALL;
    }
    gp_memcpy(g_stage_a, in, prefix_end);
    if (need_dot) {
        g_stage_a[prefix_end] = '.';
    }
    if (new_ext_len > 0) {
        gp_memcpy(g_stage_a + prefix_end + need_dot, new_ext, new_ext_len);
    }
    return gp_copy_out(g_stage_a, total, out, out_cap);
}

/* ---- Join / common prefix / subpath / relative ---- */

WASM_EXPORT LONG gp_join(
    const BYTE *base,
    DWORD base_len,
    const BYTE *rel,
    DWORD rel_len,
    BYTE *out,
    DWORD out_cap,
    DWORD flags
) {
    gp_prefix_info_t binfo, rinfo;
    BYTE sep = gp_preferred_sep(flags);
    DWORD pos = 0;
    LONG rc;

    if ((!base && base_len > 0) || (!rel && rel_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }

    if (rel_len == 0) {
        rc = gp_normalize_internal(base, base_len, out, out_cap, flags, g_stage_a);
        g_last_error = (rc < 0) ? rc : GP_OK;
        return rc;
    }
    if (base_len == 0) {
        rc = gp_normalize_internal(rel, rel_len, out, out_cap, flags, g_stage_a);
        g_last_error = (rc < 0) ? rc : GP_OK;
        return rc;
    }

    gp_parse_prefix(base, base_len, flags, &binfo);
    gp_parse_prefix(rel, rel_len, flags, &rinfo);

    if (rinfo.is_abs) {
        rc = gp_normalize_internal(rel, rel_len, out, out_cap, flags, g_stage_a);
        g_last_error = (rc < 0) ? rc : GP_OK;
        return rc;
    }

    if (rinfo.kind == GP_KIND_ROOTED && binfo.is_abs) {
        /* Keep root of base (e.g. C:\ or \\server\share\) + rooted rel */
        DWORD root_len = binfo.prefix_len;
        if (root_len + rel_len > GP_STAGE_CAP) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }
        gp_memcpy(g_stage_b, base, root_len);
        gp_memcpy(g_stage_b + root_len, rel, rel_len);
        rc = gp_normalize_internal(g_stage_b, root_len + rel_len, out, out_cap, flags, g_stage_a);
        g_last_error = (rc < 0) ? rc : GP_OK;
        return rc;
    }

    if (rinfo.kind == GP_KIND_DRIVE_RELATIVE) {
        if (binfo.drive != 0 && binfo.drive == rinfo.drive) {
            /* Same drive: append rel after drive prefix */
            DWORD r_tail_len = rel_len - rinfo.prefix_len;
            if (base_len + 1 + r_tail_len > GP_STAGE_CAP) {
                g_last_error = GP_ERR_TOO_SMALL;
                return GP_ERR_TOO_SMALL;
            }
            gp_memcpy(g_stage_b, base, base_len);
            pos = base_len;
            if (!gp_is_sep(g_stage_b[pos - 1], flags)) {
                g_stage_b[pos++] = sep;
            }
            gp_memcpy(g_stage_b + pos, rel + rinfo.prefix_len, r_tail_len);
            pos += r_tail_len;
            rc = gp_normalize_internal(g_stage_b, pos, out, out_cap, flags, g_stage_a);
        } else {
            rc = gp_normalize_internal(rel, rel_len, out, out_cap, flags, g_stage_a);
        }
        g_last_error = (rc < 0) ? rc : GP_OK;
        return rc;
    }

    if (base_len + 1 + rel_len > GP_STAGE_CAP) {
        g_last_error = GP_ERR_TOO_SMALL;
        return GP_ERR_TOO_SMALL;
    }
    gp_memcpy(g_stage_b, base, base_len);
    pos = base_len;
    if (!gp_is_sep(g_stage_b[pos - 1], flags) && !gp_is_sep(rel[0], flags)) {
        g_stage_b[pos++] = sep;
    }
    gp_memcpy(g_stage_b + pos, rel, rel_len);
    pos += rel_len;
    rc = gp_normalize_internal(g_stage_b, pos, out, out_cap, flags, g_stage_a);
    g_last_error = (rc < 0) ? rc : GP_OK;
    return rc;
}

INTERNAL int gp_roots_equal(
    const BYTE *a, DWORD a_len, const gp_prefix_info_t *ai,
    const BYTE *b, DWORD b_len, const gp_prefix_info_t *bi,
    DWORD flags
) {
    DWORD i;
    int ci = gp_is_ci_path(flags);
    (void)a_len;
    (void)b_len;
    if (ai->kind != bi->kind) {
        return 0;
    }
    if (ai->prefix_len != bi->prefix_len) {
        return 0;
    }
    for (i = 0; i < ai->prefix_len; i++) {
        if (!gp_char_eq(a[i], b[i], ci)) {
            return 0;
        }
    }
    return 1;
}

WASM_EXPORT LONG gp_common_prefix(
    const BYTE *a,
    DWORD a_len,
    const BYTE *b,
    DWORD b_len,
    BYTE *out,
    DWORD out_cap,
    DWORD flags
) {
    LONG la, lb;
    gp_prefix_info_t ai, bi;
    DWORD na, nb, nmin, i, j;
    DWORD common_segs = 0;
    DWORD pos = 0;
    BYTE sep = gp_preferred_sep(flags);
    int ci = gp_is_ci_path(flags);

    if ((!a && a_len > 0) || (!b && b_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }

    la = gp_normalize_internal(a, a_len, g_stage_b, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (la < 0) {
        g_last_error = la;
        return la;
    }
    lb = gp_normalize_internal(b, b_len, g_stage_c, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (lb < 0) {
        g_last_error = lb;
        return lb;
    }

    gp_parse_prefix(g_stage_b, (DWORD)la, flags, &ai);
    gp_parse_prefix(g_stage_c, (DWORD)lb, flags, &bi);

    if (!gp_roots_equal(g_stage_b, (DWORD)la, &ai, g_stage_c, (DWORD)lb, &bi, flags)) {
        return gp_copy_out(g_stage_b, 0, out, out_cap);
    }

    na = gp_split_segs(g_stage_b, ai.prefix_len, (DWORD)la, flags, g_seg_off, g_seg_len, GP_MAX_SEGS);
    nb = gp_split_segs(g_stage_c, bi.prefix_len, (DWORD)lb, flags, g_seg_off_b, g_seg_len_b, GP_MAX_SEGS);
    nmin = (na < nb) ? na : nb;

    for (i = 0; i < nmin; i++) {
        if (g_seg_len[i] != g_seg_len_b[i]) {
            break;
        }
        for (j = 0; j < g_seg_len[i]; j++) {
            if (!gp_char_eq(g_stage_b[g_seg_off[i] + j], g_stage_c[g_seg_off_b[i] + j], ci)) {
                break;
            }
        }
        if (j != g_seg_len[i]) {
            break;
        }
        common_segs++;
    }

    if (common_segs == 0 && ai.prefix_len == 0) {
        return gp_copy_out(g_stage_b, 0, out, out_cap);
    }

    if (ai.prefix_len > GP_STAGE_CAP) {
        g_last_error = GP_ERR_TOO_SMALL;
        return GP_ERR_TOO_SMALL;
    }
    gp_memcpy(g_stage_d, g_stage_b, ai.prefix_len);
    pos = ai.prefix_len;

    for (i = 0; i < common_segs; i++) {
        if (i > 0) {
            if (pos >= GP_STAGE_CAP) {
                g_last_error = GP_ERR_TOO_SMALL;
                return GP_ERR_TOO_SMALL;
            }
            g_stage_d[pos++] = sep;
        }
        if (pos + g_seg_len[i] > GP_STAGE_CAP) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }
        gp_memcpy(g_stage_d + pos, g_stage_b + g_seg_off[i], g_seg_len[i]);
        pos += g_seg_len[i];
    }

    return gp_copy_out(g_stage_d, pos, out, out_cap);
}

WASM_EXPORT DWORD gp_common_prefix_len(
    const BYTE *a,
    DWORD a_len,
    const BYTE *b,
    DWORD b_len,
    DWORD flags
) {
    LONG rc = gp_common_prefix(a, a_len, b, b_len, g_stage_d, GP_STAGE_CAP, flags);
    if (rc <= 0) {
        return 0;
    }
    return (DWORD)rc;
}

WASM_EXPORT LONG gp_is_subpath(
    const BYTE *parent,
    DWORD parent_len,
    const BYTE *child,
    DWORD child_len,
    DWORD flags
) {
    LONG lp, lc;
    gp_prefix_info_t pi, ci_info;
    DWORD np, nc, i, j;
    int ci = gp_is_ci_path(flags);

    if ((!parent && parent_len > 0) || (!child && child_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }

    lp = gp_normalize_internal(parent, parent_len, g_stage_b, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (lp < 0) {
        g_last_error = lp;
        return lp;
    }
    lc = gp_normalize_internal(child, child_len, g_stage_c, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (lc < 0) {
        g_last_error = lc;
        return lc;
    }

    gp_parse_prefix(g_stage_b, (DWORD)lp, flags, &pi);
    gp_parse_prefix(g_stage_c, (DWORD)lc, flags, &ci_info);

    if (!gp_roots_equal(g_stage_b, (DWORD)lp, &pi, g_stage_c, (DWORD)lc, &ci_info, flags)) {
        return 0;
    }

    np = gp_split_segs(g_stage_b, pi.prefix_len, (DWORD)lp, flags, g_seg_off, g_seg_len, GP_MAX_SEGS);
    nc = gp_split_segs(g_stage_c, ci_info.prefix_len, (DWORD)lc, flags, g_seg_off_b, g_seg_len_b, GP_MAX_SEGS);

    if (np > nc) {
        return 0;
    }
    for (i = 0; i < np; i++) {
        if (g_seg_len[i] != g_seg_len_b[i]) {
            return 0;
        }
        for (j = 0; j < g_seg_len[i]; j++) {
            if (!gp_char_eq(g_stage_b[g_seg_off[i] + j], g_stage_c[g_seg_off_b[i] + j], ci)) {
                return 0;
            }
        }
    }
    return 1;
}

WASM_EXPORT LONG gp_relative(
    const BYTE *from,
    DWORD from_len,
    const BYTE *to,
    DWORD to_len,
    BYTE *out,
    DWORD out_cap,
    DWORD flags
) {
    LONG lf, lt;
    gp_prefix_info_t fi, ti;
    DWORD nf, nt, nmin, i, j;
    DWORD common = 0;
    DWORD pos = 0;
    BYTE sep = gp_preferred_sep(flags);
    int ci = gp_is_ci_path(flags);

    if ((!from && from_len > 0) || (!to && to_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }

    lf = gp_normalize_internal(from, from_len, g_stage_b, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (lf < 0) {
        g_last_error = lf;
        return lf;
    }
    lt = gp_normalize_internal(to, to_len, g_stage_c, GP_STAGE_CAP, flags & ~GP_FLAG_TRAILING_SEP, g_stage_a);
    if (lt < 0) {
        g_last_error = lt;
        return lt;
    }

    gp_parse_prefix(g_stage_b, (DWORD)lf, flags, &fi);
    gp_parse_prefix(g_stage_c, (DWORD)lt, flags, &ti);

    if (!gp_roots_equal(g_stage_b, (DWORD)lf, &fi, g_stage_c, (DWORD)lt, &ti, flags)) {
        return gp_copy_out(g_stage_c, (DWORD)lt, out, out_cap);
    }

    nf = gp_split_segs(g_stage_b, fi.prefix_len, (DWORD)lf, flags, g_seg_off, g_seg_len, GP_MAX_SEGS);
    nt = gp_split_segs(g_stage_c, ti.prefix_len, (DWORD)lt, flags, g_seg_off_b, g_seg_len_b, GP_MAX_SEGS);

    /* Ignore single "." segment for relative paths */
    if (nf == 1 && g_seg_len[0] == 1 && g_stage_b[g_seg_off[0]] == '.') {
        nf = 0;
    }
    if (nt == 1 && g_seg_len_b[0] == 1 && g_stage_c[g_seg_off_b[0]] == '.') {
        nt = 0;
    }

    nmin = (nf < nt) ? nf : nt;
    for (i = 0; i < nmin; i++) {
        if (g_seg_len[i] != g_seg_len_b[i]) {
            break;
        }
        for (j = 0; j < g_seg_len[i]; j++) {
            if (!gp_char_eq(g_stage_b[g_seg_off[i] + j], g_stage_c[g_seg_off_b[i] + j], ci)) {
                break;
            }
        }
        if (j != g_seg_len[i]) {
            break;
        }
        common++;
    }

    /* Emit ".." for each remaining segment in from */
    for (i = common; i < nf; i++) {
        if (pos > 0) {
            if (pos >= GP_STAGE_CAP) {
                g_last_error = GP_ERR_TOO_SMALL;
                return GP_ERR_TOO_SMALL;
            }
            g_stage_d[pos++] = sep;
        }
        if (pos + 2 > GP_STAGE_CAP) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }
        g_stage_d[pos++] = '.';
        g_stage_d[pos++] = '.';
    }

    /* Emit remaining segments in to */
    for (i = common; i < nt; i++) {
        if (pos > 0) {
            if (pos >= GP_STAGE_CAP) {
                g_last_error = GP_ERR_TOO_SMALL;
                return GP_ERR_TOO_SMALL;
            }
            g_stage_d[pos++] = sep;
        }
        if (pos + g_seg_len_b[i] > GP_STAGE_CAP) {
            g_last_error = GP_ERR_TOO_SMALL;
            return GP_ERR_TOO_SMALL;
        }
        gp_memcpy(g_stage_d + pos, g_stage_c + g_seg_off_b[i], g_seg_len_b[i]);
        pos += g_seg_len_b[i];
    }

    if (pos == 0) {
        g_stage_d[pos++] = '.';
    }

    return gp_copy_out(g_stage_d, pos, out, out_cap);
}

/* ---- Glob / fnmatch ---- */

WASM_EXPORT DWORD gp_glob_has_magic(const BYTE *pat, DWORD pat_len, DWORD flags) {
    DWORD p = 0;
    int no_esc = (flags & GP_GLOB_NO_ESCAPE) != 0;
    if (!pat) {
        return 0;
    }
    while (p < pat_len) {
        BYTE c = pat[p];
        if (!no_esc && c == '\\' && p + 1 < pat_len) {
            p += 2;
            continue;
        }
        if (c == '*' || c == '?' || c == '[') {
            return 1;
        }
        p++;
    }
    return 0;
}

WASM_EXPORT LONG gp_glob_compile(const BYTE *pat, DWORD pat_len, DWORD flags) {
    if (!pat && pat_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    return gp_compile_glob(pat, pat_len, flags);
}

WASM_EXPORT LONG gp_glob_match_compiled(const BYTE *text, DWORD text_len, DWORD flags) {
    DWORD eff_flags = flags ? flags : g_compiled_flags;
    if (!text && text_len > 0) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    g_last_error = GP_OK;
    return gp_match_compiled_internal(text, text_len, eff_flags);
}

WASM_EXPORT LONG gp_glob_match(
    const BYTE *pat,
    DWORD pat_len,
    const BYTE *text,
    DWORD text_len,
    DWORD flags
) {
    LONG rc;
    if ((!pat && pat_len > 0) || (!text && text_len > 0)) {
        g_last_error = GP_ERR_BAD_ARG;
        return GP_ERR_BAD_ARG;
    }
    rc = gp_compile_glob(pat, pat_len, flags);
    if (rc < 0) {
        return rc;
    }
    return gp_match_compiled_internal(text, text_len, flags);
}
