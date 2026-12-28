/*
 * Eugene Myers O(ND) line-diff algorithm and unified diff generator/parser
 * ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Eugene W. Myers, "An O(ND) Difference Algorithm and Its Variations",
 *     Algorithmica 1(2):251-266, 1986.
 *   - POSIX / GNU diffutils unified diff format:
 *     "--- old\n+++ new\n@@ -old_start,old_count +new_start,new_count @@\n"
 *     with ' ' context, '-' delete, and '+' insert line prefixes.
 *   - FNV-1a 64-bit hash (offset basis 0xcbf29ce484222325, prime
 *     0x100000001b3) with exact byte-for-byte tie-breaking on hash matches.
 *
 * Notes on standalone behavior:
 *   - Static buffers only (zero malloc, zero libc calls, zero imports).
 *   - Parity-indexed int16_t trace table for O(ND) shortest edit script
 *     backtracking up to MD_MAX_LINES = 512 and MD_MAX_D = 512.
 *   - Handles both LF and CRLF line endings cleanly.
 *   - All 8-bit character/byte ABI parameters use uint8_t to avoid wasm32
 *     signed char sign-extension bugs when called from JS.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Limits ---- */

#define MD_VERSION         0x00010000u
#define MD_MAX_LINES       512u
#define MD_MAX_D           512u
#define MD_MAX_OPS         (MD_MAX_LINES * 2u)
#define MD_MAX_HUNKS       256u
#define MD_SCRATCH_SIZE    65536u
#define MD_TRACE_ENTRIES   (((MD_MAX_D + 1u) * (MD_MAX_D + 2u)) / 2u)

#define MD_OP_EQUAL        0u
#define MD_OP_DELETE       1u
#define MD_OP_INSERT       2u

#define MD_ERR_OK          0
#define MD_ERR_INVALID    (-1)
#define MD_ERR_TOO_MANY   (-2)
#define MD_ERR_MAX_D      (-3)
#define MD_ERR_OVERFLOW   (-4)

#define MD_FNV64_OFFSET    0xcbf29ce484222325ULL
#define MD_FNV64_PRIME     0x100000001b3ULL

/* ---- Structures ---- */

typedef struct {
    uint32_t offset;
    uint32_t len;
    uint64_t hash;
    uint8_t  has_eol;
    uint8_t  is_crlf;
    uint8_t  pad[2];
} md_line_t;

typedef struct {
    uint8_t  op;
    uint8_t  pad;
    uint16_t a_idx;
    uint16_t b_idx;
    uint16_t pad2;
} md_edit_t;

typedef struct {
    uint32_t old_start;
    uint32_t old_count;
    uint32_t new_start;
    uint32_t new_count;
    uint32_t del_count;
    uint32_t ins_count;
    uint32_t ctx_count;
} md_hunk_t;

/* ---- Static state (zero malloc, fits safely off the 64 KiB wasm stack) ---- */

static md_line_t g_lines_a[MD_MAX_LINES];
static md_line_t g_lines_b[MD_MAX_LINES];
static uint32_t  g_count_a = 0;
static uint32_t  g_count_b = 0;
static const uint8_t *g_last_a = NULL;
static uint32_t  g_last_a_len = 0;
static const uint8_t *g_last_b = NULL;
static uint32_t  g_last_b_len = 0;

static int32_t   g_v[2u * MD_MAX_D + 1u];
static int16_t   g_trace[MD_TRACE_ENTRIES];

static md_edit_t g_ops[MD_MAX_OPS];
static uint32_t  g_op_count = 0;
static uint32_t  g_edit_distance = 0;
static uint32_t  g_lcs_length = 0;
static uint32_t  g_delete_count = 0;
static uint32_t  g_insert_count = 0;

static md_hunk_t g_hunks[MD_MAX_HUNKS];
static uint32_t  g_hunk_count = 0;

static uint8_t   g_scratch[MD_SCRATCH_SIZE];

/* ---- Internal helpers (freestanding, no libc) ---- */

INTERNAL uint64_t md_fnv1a64_impl(const uint8_t *data, uint32_t len) {
    uint64_t h = MD_FNV64_OFFSET;
    uint32_t i;
    for (i = 0; i < len; i++) {
        h ^= (uint64_t)data[i];
        h *= MD_FNV64_PRIME;
    }
    return h;
}

INTERNAL int md_bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int md_lines_equal(uint32_t ai, uint32_t bi) {
    const md_line_t *la = &g_lines_a[ai];
    const md_line_t *lb = &g_lines_b[bi];
    if (la->len != lb->len || la->hash != lb->hash) {
        return 0;
    }
    if (la->len == 0) {
        return 1;
    }
    return md_bytes_equal(g_last_a + la->offset, g_last_b + lb->offset, la->len);
}

INTERNAL uint32_t md_trace_row_offset(uint32_t d) {
    return (d * (d + 1u)) >> 1;
}

INTERNAL void md_trace_set(uint32_t d, int32_t k, int32_t val) {
    uint32_t row = md_trace_row_offset(d);
    uint32_t idx = (uint32_t)((k + (int32_t)d) >> 1);
    g_trace[row + idx] = (int16_t)val;
}

INTERNAL int32_t md_trace_get(uint32_t d, int32_t k) {
    uint32_t row = md_trace_row_offset(d);
    uint32_t idx = (uint32_t)((k + (int32_t)d) >> 1);
    return (int32_t)g_trace[row + idx];
}

INTERNAL uint32_t md_split_internal(const uint8_t *buf, uint32_t len,
                                    md_line_t *out, uint32_t max_lines) {
    uint32_t count = 0;
    uint32_t i = 0;
    uint32_t line_start = 0;

    if (len == 0) {
        return 0;
    }
    if (buf == NULL) {
        return 0xFFFFFFFFu;
    }

    while (i < len) {
        if (buf[i] == (uint8_t)'\n') {
            uint32_t end = i;
            uint8_t is_crlf = 0;
            if (end > line_start && buf[end - 1u] == (uint8_t)'\r') {
                end--;
                is_crlf = 1;
            }
            if (count >= max_lines) {
                return 0xFFFFFFFFu;
            }
            out[count].offset = line_start;
            out[count].len = end - line_start;
            out[count].hash = md_fnv1a64_impl(buf + line_start, end - line_start);
            out[count].has_eol = 1;
            out[count].is_crlf = is_crlf;
            out[count].pad[0] = 0;
            out[count].pad[1] = 0;
            count++;
            line_start = i + 1u;
        }
        i++;
    }

    /* Final line without trailing newline. */
    if (line_start < len) {
        uint32_t end = len;
        if (count >= max_lines) {
            return 0xFFFFFFFFu;
        }
        out[count].offset = line_start;
        out[count].len = end - line_start;
        out[count].hash = md_fnv1a64_impl(buf + line_start, end - line_start);
        out[count].has_eol = 0;
        out[count].is_crlf = 0;
        out[count].pad[0] = 0;
        out[count].pad[1] = 0;
        count++;
    }

    return count;
}

INTERNAL int md_push_op(uint8_t op, uint32_t ai, uint32_t bi) {
    if (g_op_count >= MD_MAX_OPS) {
        return MD_ERR_OVERFLOW;
    }
    g_ops[g_op_count].op = op;
    g_ops[g_op_count].pad = 0;
    g_ops[g_op_count].a_idx = (uint16_t)ai;
    g_ops[g_op_count].b_idx = (uint16_t)bi;
    g_ops[g_op_count].pad2 = 0;
    g_op_count++;
    return MD_ERR_OK;
}

INTERNAL void md_reverse_ops(void) {
    uint32_t lo = 0;
    uint32_t hi = g_op_count;
    while (lo + 1u < hi) {
        md_edit_t tmp = g_ops[lo];
        hi--;
        g_ops[lo] = g_ops[hi];
        g_ops[hi] = tmp;
        lo++;
    }
}

INTERNAL int md_write_byte(uint8_t *out, uint32_t cap, uint32_t *pos, uint8_t b) {
    if (*pos >= cap) {
        return MD_ERR_OVERFLOW;
    }
    out[*pos] = b;
    (*pos)++;
    return MD_ERR_OK;
}

INTERNAL int md_write_bytes(uint8_t *out, uint32_t cap, uint32_t *pos,
                            const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (*pos > cap || len > cap - *pos) {
        return MD_ERR_OVERFLOW;
    }
    for (i = 0; i < len; i++) {
        out[*pos + i] = src[i];
    }
    *pos += len;
    return MD_ERR_OK;
}

INTERNAL int md_write_cstr(uint8_t *out, uint32_t cap, uint32_t *pos,
                           const char *s) {
    while (*s != '\0') {
        int rc = md_write_byte(out, cap, pos, (uint8_t)*s);
        if (rc != MD_ERR_OK) {
            return rc;
        }
        s++;
    }
    return MD_ERR_OK;
}

INTERNAL int md_write_u32(uint8_t *out, uint32_t cap, uint32_t *pos,
                          uint32_t val) {
    uint8_t tmp[10];
    uint32_t n = 0;
    if (val == 0) {
        return md_write_byte(out, cap, pos, (uint8_t)'0');
    }
    while (val > 0) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0) {
        int rc = md_write_byte(out, cap, pos, tmp[--n]);
        if (rc != MD_ERR_OK) {
            return rc;
        }
    }
    return MD_ERR_OK;
}

INTERNAL int md_parse_u32(const uint8_t *buf, uint32_t len, uint32_t *pos,
                          uint32_t *out_val) {
    uint32_t start = *pos;
    uint32_t val = 0;
    while (*pos < len) {
        uint8_t c = buf[*pos];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            break;
        }
        if (val > 429496729u) {
            return MD_ERR_INVALID;
        }
        {
            uint32_t digit = (uint32_t)(c - (uint8_t)'0');
            if (val == 429496729u && digit > 5u) {
                return MD_ERR_INVALID;
            }
            val = val * 10u + digit;
        }
        (*pos)++;
    }
    if (*pos == start) {
        return MD_ERR_INVALID;
    }
    *out_val = val;
    return MD_ERR_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t md_version(void) {
    return MD_VERSION;
}

WASM_EXPORT uint32_t md_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t md_get_scratch_size(void) {
    return MD_SCRATCH_SIZE;
}

WASM_EXPORT void md_reset(void) {
    g_count_a = 0;
    g_count_b = 0;
    g_last_a = NULL;
    g_last_a_len = 0;
    g_last_b = NULL;
    g_last_b_len = 0;
    g_op_count = 0;
    g_edit_distance = 0;
    g_lcs_length = 0;
    g_delete_count = 0;
    g_insert_count = 0;
    g_hunk_count = 0;
}

WASM_EXPORT uint64_t md_fnv1a64_line(const uint8_t *data, uint32_t len) {
    if (data == NULL && len > 0) {
        return 0;
    }
    return md_fnv1a64_impl(data, len);
}

WASM_EXPORT uint32_t md_split_lines(const uint8_t *buf, uint32_t len,
                                    md_line_t *out_lines, uint32_t max_lines) {
    if (out_lines == NULL && max_lines > 0) {
        return 0xFFFFFFFFu;
    }
    return md_split_internal(buf, len, out_lines, max_lines);
}

WASM_EXPORT int32_t md_diff_buffers(const uint8_t *a_buf, uint32_t a_len,
                                    const uint8_t *b_buf, uint32_t b_len) {
    uint32_t n;
    uint32_t m;
    uint32_t max_d;
    int32_t offset = (int32_t)MD_MAX_D;
    uint32_t d;
    uint32_t found_d = 0;
    int found = 0;
    uint32_t i;

    if ((a_buf == NULL && a_len > 0) || (b_buf == NULL && b_len > 0)) {
        return MD_ERR_INVALID;
    }

    g_op_count = 0;
    g_edit_distance = 0;
    g_lcs_length = 0;
    g_delete_count = 0;
    g_insert_count = 0;
    g_last_a = a_buf;
    g_last_a_len = a_len;
    g_last_b = b_buf;
    g_last_b_len = b_len;

    n = md_split_internal(a_buf, a_len, g_lines_a, MD_MAX_LINES);
    if (n == 0xFFFFFFFFu) {
        g_count_a = 0;
        g_count_b = 0;
        return MD_ERR_TOO_MANY;
    }
    m = md_split_internal(b_buf, b_len, g_lines_b, MD_MAX_LINES);
    if (m == 0xFFFFFFFFu) {
        g_count_a = 0;
        g_count_b = 0;
        return MD_ERR_TOO_MANY;
    }

    g_count_a = n;
    g_count_b = m;

    if (n == 0 && m == 0) {
        return MD_ERR_OK;
    }
    if (n == 0) {
        for (i = 0; i < m; i++) {
            int rc = md_push_op(MD_OP_INSERT, 0, i);
            if (rc != MD_ERR_OK) {
                return rc;
            }
        }
        g_edit_distance = m;
        g_insert_count = m;
        return MD_ERR_OK;
    }
    if (m == 0) {
        for (i = 0; i < n; i++) {
            int rc = md_push_op(MD_OP_DELETE, i, 0);
            if (rc != MD_ERR_OK) {
                return rc;
            }
        }
        g_edit_distance = n;
        g_delete_count = n;
        return MD_ERR_OK;
    }

    max_d = n + m;
    if (max_d > MD_MAX_D) {
        max_d = MD_MAX_D;
    }

    /* Standard Myers forward pass: seed V[1] = 0 so (d=0, k=0) starts at (0,0). */
    g_v[offset + 1] = 0;

    for (d = 0; d <= max_d; d++) {
        int32_t sd = (int32_t)d;
        int32_t k;
        for (k = -sd; k <= sd; k += 2) {
            int32_t x;
            int32_t y;
            if (k == -sd || (k != sd && g_v[offset + k - 1] < g_v[offset + k + 1])) {
                x = g_v[offset + k + 1];
            } else {
                x = g_v[offset + k - 1] + 1;
            }
            y = x - k;
            while (x < (int32_t)n && y < (int32_t)m &&
                   md_lines_equal((uint32_t)x, (uint32_t)y)) {
                x++;
                y++;
            }
            g_v[offset + k] = x;
            md_trace_set(d, k, x);
            if (x >= (int32_t)n && y >= (int32_t)m) {
                found_d = d;
                found = 1;
                break;
            }
        }
        if (found) {
            break;
        }
    }

    if (!found) {
        return MD_ERR_MAX_D;
    }

    /* Backtrack from (n, m) through saved parity-indexed V snapshots. */
    {
        int32_t x = (int32_t)n;
        int32_t y = (int32_t)m;
        int32_t bd = (int32_t)found_d;

        while (bd >= 0) {
            if (bd == 0) {
                while (x > 0 && y > 0) {
                    x--;
                    y--;
                    if (md_push_op(MD_OP_EQUAL, (uint32_t)x, (uint32_t)y) != MD_ERR_OK) {
                        return MD_ERR_OVERFLOW;
                    }
                    g_lcs_length++;
                }
                break;
            }
            {
                int32_t k = x - y;
                int32_t prev_k;
                int32_t prev_x;
                int32_t prev_y;
                uint32_t pd = (uint32_t)(bd - 1);

                if (k == -bd || (k != bd && md_trace_get(pd, k - 1) < md_trace_get(pd, k + 1))) {
                    prev_k = k + 1;
                } else {
                    prev_k = k - 1;
                }
                prev_x = md_trace_get(pd, prev_k);
                prev_y = prev_x - prev_k;

                while (x > prev_x && y > prev_y) {
                    x--;
                    y--;
                    if (md_push_op(MD_OP_EQUAL, (uint32_t)x, (uint32_t)y) != MD_ERR_OK) {
                        return MD_ERR_OVERFLOW;
                    }
                    g_lcs_length++;
                }

                if (x == prev_x) {
                    y--;
                    if (md_push_op(MD_OP_INSERT, (uint32_t)x, (uint32_t)y) != MD_ERR_OK) {
                        return MD_ERR_OVERFLOW;
                    }
                    g_insert_count++;
                } else {
                    x--;
                    if (md_push_op(MD_OP_DELETE, (uint32_t)x, (uint32_t)y) != MD_ERR_OK) {
                        return MD_ERR_OVERFLOW;
                    }
                    g_delete_count++;
                }
            }
            bd--;
        }
    }

    md_reverse_ops();
    g_edit_distance = found_d;
    return MD_ERR_OK;
}

WASM_EXPORT uint32_t md_get_line_count_a(void) {
    return g_count_a;
}

WASM_EXPORT uint32_t md_get_line_count_b(void) {
    return g_count_b;
}

WASM_EXPORT uint32_t md_get_edit_distance(void) {
    return g_edit_distance;
}

WASM_EXPORT uint32_t md_get_lcs_length(void) {
    return g_lcs_length;
}

WASM_EXPORT uint32_t md_get_delete_count(void) {
    return g_delete_count;
}

WASM_EXPORT uint32_t md_get_insert_count(void) {
    return g_insert_count;
}

WASM_EXPORT uint32_t md_get_op_count(void) {
    return g_op_count;
}

WASM_EXPORT int32_t md_get_op(uint32_t idx, uint32_t *out_op,
                                uint32_t *out_a_idx, uint32_t *out_b_idx) {
    if (idx >= g_op_count) {
        return MD_ERR_INVALID;
    }
    if (out_op != NULL) {
        *out_op = g_ops[idx].op;
    }
    if (out_a_idx != NULL) {
        *out_a_idx = g_ops[idx].a_idx;
    }
    if (out_b_idx != NULL) {
        *out_b_idx = g_ops[idx].b_idx;
    }
    return MD_ERR_OK;
}

WASM_EXPORT int32_t md_format_unified(const uint8_t *old_label, uint32_t old_label_len,
                                      const uint8_t *new_label, uint32_t new_label_len,
                                      uint32_t context_lines,
                                      uint8_t *out_buf, uint32_t out_cap) {
    uint32_t pos = 0;
    uint32_t i = 0;
    int wrote_header = 0;

    if (out_buf == NULL) {
        return MD_ERR_INVALID;
    }
    if (g_delete_count == 0 && g_insert_count == 0) {
        return 0;
    }

    while (i < g_op_count) {
        uint32_t first_change;
        uint32_t last_change;
        uint32_t h_start;
        uint32_t h_end;
        uint32_t old_count = 0;
        uint32_t new_count = 0;
        uint32_t old_start = 0;
        uint32_t new_start = 0;
        int have_old = 0;
        int have_new = 0;
        uint32_t k;

        /* Skip leading EQUAL ops. */
        while (i < g_op_count && g_ops[i].op == MD_OP_EQUAL) {
            i++;
        }
        if (i >= g_op_count) {
            break;
        }

        first_change = i;
        last_change = i;
        i++;

        /* Group nearby changes separated by <= 2 * context_lines EQUAL ops. */
        while (i < g_op_count) {
            if (g_ops[i].op != MD_OP_EQUAL) {
                last_change = i;
                i++;
            } else {
                uint32_t eq_start = i;
                while (i < g_op_count && g_ops[i].op == MD_OP_EQUAL) {
                    i++;
                }
                if (i < g_op_count && (i - eq_start) <= context_lines * 2u) {
                    last_change = i;
                    i++;
                } else {
                    break;
                }
            }
        }

        /* Expand hunk bounds by context_lines on each side. */
        h_start = (first_change > context_lines) ? (first_change - context_lines) : 0u;
        h_end = last_change + context_lines;
        if (h_end >= g_op_count) {
            h_end = g_op_count - 1u;
        }

        /* Emit --- / +++ headers once before the first hunk. */
        if (!wrote_header) {
            if (md_write_cstr(out_buf, out_cap, &pos, "--- ") != MD_ERR_OK) {
                return MD_ERR_OVERFLOW;
            }
            if (old_label != NULL && old_label_len > 0) {
                if (md_write_bytes(out_buf, out_cap, &pos, old_label, old_label_len) != MD_ERR_OK) {
                    return MD_ERR_OVERFLOW;
                }
            } else {
                if (md_write_byte(out_buf, out_cap, &pos, (uint8_t)'a') != MD_ERR_OK) {
                    return MD_ERR_OVERFLOW;
                }
            }
            if (md_write_byte(out_buf, out_cap, &pos, (uint8_t)'\n') != MD_ERR_OK) {
                return MD_ERR_OVERFLOW;
            }
            if (md_write_cstr(out_buf, out_cap, &pos, "+++ ") != MD_ERR_OK) {
                return MD_ERR_OVERFLOW;
            }
            if (new_label != NULL && new_label_len > 0) {
                if (md_write_bytes(out_buf, out_cap, &pos, new_label, new_label_len) != MD_ERR_OK) {
                    return MD_ERR_OVERFLOW;
                }
            } else {
                if (md_write_byte(out_buf, out_cap, &pos, (uint8_t)'b') != MD_ERR_OK) {
                    return MD_ERR_OVERFLOW;
                }
            }
            if (md_write_byte(out_buf, out_cap, &pos, (uint8_t)'\n') != MD_ERR_OK) {
                return MD_ERR_OVERFLOW;
            }
            wrote_header = 1;
        }

        /* Compute hunk old/new ranges. */
        for (k = h_start; k <= h_end; k++) {
            const md_edit_t *e = &g_ops[k];
            if (e->op == MD_OP_EQUAL) {
                if (!have_old) {
                    old_start = (uint32_t)e->a_idx + 1u;
                    have_old = 1;
                }
                if (!have_new) {
                    new_start = (uint32_t)e->b_idx + 1u;
                    have_new = 1;
                }
                old_count++;
                new_count++;
            } else if (e->op == MD_OP_DELETE) {
                if (!have_old) {
                    old_start = (uint32_t)e->a_idx + 1u;
                    have_old = 1;
                }
                old_count++;
            } else {
                if (!have_new) {
                    new_start = (uint32_t)e->b_idx + 1u;
                    have_new = 1;
                }
                new_count++;
            }
        }

        /* For pure insertions/deletions, unified diff uses 0-based preceding line. */
        if (old_count == 0) {
            old_start = (h_start > 0) ? ((uint32_t)g_ops[h_start - 1u].a_idx + 1u) : 0u;
        }
        if (new_count == 0) {
            new_start = (h_start > 0) ? ((uint32_t)g_ops[h_start - 1u].b_idx + 1u) : 0u;
        }

        if (md_write_cstr(out_buf, out_cap, &pos, "@@ -") != MD_ERR_OK ||
            md_write_u32(out_buf, out_cap, &pos, old_start) != MD_ERR_OK ||
            md_write_byte(out_buf, out_cap, &pos, (uint8_t)',') != MD_ERR_OK ||
            md_write_u32(out_buf, out_cap, &pos, old_count) != MD_ERR_OK ||
            md_write_cstr(out_buf, out_cap, &pos, " +") != MD_ERR_OK ||
            md_write_u32(out_buf, out_cap, &pos, new_start) != MD_ERR_OK ||
            md_write_byte(out_buf, out_cap, &pos, (uint8_t)',') != MD_ERR_OK ||
            md_write_u32(out_buf, out_cap, &pos, new_count) != MD_ERR_OK ||
            md_write_cstr(out_buf, out_cap, &pos, " @@\n") != MD_ERR_OK) {
            return MD_ERR_OVERFLOW;
        }

        for (k = h_start; k <= h_end; k++) {
            const md_edit_t *e = &g_ops[k];
            uint8_t prefix;
            const uint8_t *line_ptr;
            uint32_t line_len;

            if (e->op == MD_OP_EQUAL) {
                prefix = (uint8_t)' ';
                line_ptr = g_last_a + g_lines_a[e->a_idx].offset;
                line_len = g_lines_a[e->a_idx].len;
            } else if (e->op == MD_OP_DELETE) {
                prefix = (uint8_t)'-';
                line_ptr = g_last_a + g_lines_a[e->a_idx].offset;
                line_len = g_lines_a[e->a_idx].len;
            } else {
                prefix = (uint8_t)'+';
                line_ptr = g_last_b + g_lines_b[e->b_idx].offset;
                line_len = g_lines_b[e->b_idx].len;
            }

            if (md_write_byte(out_buf, out_cap, &pos, prefix) != MD_ERR_OK ||
                md_write_bytes(out_buf, out_cap, &pos, line_ptr, line_len) != MD_ERR_OK ||
                md_write_byte(out_buf, out_cap, &pos, (uint8_t)'\n') != MD_ERR_OK) {
                return MD_ERR_OVERFLOW;
            }
        }
    }

    return (int32_t)pos;
}

WASM_EXPORT int32_t md_diff_unified(const uint8_t *a_buf, uint32_t a_len,
                                    const uint8_t *b_buf, uint32_t b_len,
                                    const uint8_t *old_label, uint32_t old_label_len,
                                    const uint8_t *new_label, uint32_t new_label_len,
                                    uint32_t context_lines,
                                    uint8_t *out_buf, uint32_t out_cap) {
    int32_t rc = md_diff_buffers(a_buf, a_len, b_buf, b_len);
    if (rc != MD_ERR_OK) {
        return rc;
    }
    return md_format_unified(old_label, old_label_len,
                             new_label, new_label_len,
                             context_lines, out_buf, out_cap);
}

WASM_EXPORT int32_t md_parse_hunk_header(const uint8_t *line, uint32_t len,
                                         uint32_t *out_old_start, uint32_t *out_old_count,
                                         uint32_t *out_new_start, uint32_t *out_new_count) {
    uint32_t pos = 0;
    uint32_t old_start = 0;
    uint32_t old_count = 1u;
    uint32_t new_start = 0;
    uint32_t new_count = 1u;

    if (line == NULL || len < 9u) {
        return MD_ERR_INVALID;
    }
    if (line[0] != (uint8_t)'@' || line[1] != (uint8_t)'@' ||
        line[2] != (uint8_t)' ' || line[3] != (uint8_t)'-') {
        return MD_ERR_INVALID;
    }
    pos = 4u;
    if (md_parse_u32(line, len, &pos, &old_start) != MD_ERR_OK) {
        return MD_ERR_INVALID;
    }
    if (pos < len && line[pos] == (uint8_t)',') {
        pos++;
        if (md_parse_u32(line, len, &pos, &old_count) != MD_ERR_OK) {
            return MD_ERR_INVALID;
        }
    }
    if (pos + 2u > len || line[pos] != (uint8_t)' ' || line[pos + 1u] != (uint8_t)'+') {
        return MD_ERR_INVALID;
    }
    pos += 2u;
    if (md_parse_u32(line, len, &pos, &new_start) != MD_ERR_OK) {
        return MD_ERR_INVALID;
    }
    if (pos < len && line[pos] == (uint8_t)',') {
        pos++;
        if (md_parse_u32(line, len, &pos, &new_count) != MD_ERR_OK) {
            return MD_ERR_INVALID;
        }
    }
    if (pos + 3u > len || line[pos] != (uint8_t)' ' ||
        line[pos + 1u] != (uint8_t)'@' || line[pos + 2u] != (uint8_t)'@') {
        return MD_ERR_INVALID;
    }

    if (out_old_start != NULL) {
        *out_old_start = old_start;
    }
    if (out_old_count != NULL) {
        *out_old_count = old_count;
    }
    if (out_new_start != NULL) {
        *out_new_start = new_start;
    }
    if (out_new_count != NULL) {
        *out_new_count = new_count;
    }
    return MD_ERR_OK;
}

WASM_EXPORT int32_t md_parse_unified_stats(const uint8_t *diff_buf, uint32_t diff_len,
                                           uint32_t *out_hunks, uint32_t *out_deletes,
                                           uint32_t *out_inserts, uint32_t *out_context) {
    uint32_t i = 0;
    uint32_t hunks = 0;
    uint32_t dels = 0;
    uint32_t inss = 0;
    uint32_t ctxs = 0;
    int in_hunk = 0;

    if (diff_buf == NULL && diff_len > 0) {
        return MD_ERR_INVALID;
    }

    g_hunk_count = 0;

    while (i < diff_len) {
        uint32_t line_start = i;
        uint32_t line_end;
        uint32_t line_len;

        while (i < diff_len && diff_buf[i] != (uint8_t)'\n') {
            i++;
        }
        line_end = i;
        if (line_end > line_start && diff_buf[line_end - 1u] == (uint8_t)'\r') {
            line_end--;
        }
        line_len = line_end - line_start;
        if (i < diff_len && diff_buf[i] == (uint8_t)'\n') {
            i++;
        }

        if (line_len >= 2u &&
            diff_buf[line_start] == (uint8_t)'@' &&
            diff_buf[line_start + 1u] == (uint8_t)'@') {
            uint32_t os = 0, oc = 0, ns = 0, nc = 0;
            if (md_parse_hunk_header(diff_buf + line_start, line_len,
                                     &os, &oc, &ns, &nc) != MD_ERR_OK) {
                return MD_ERR_INVALID;
            }
            if (hunks < MD_MAX_HUNKS) {
                g_hunks[hunks].old_start = os;
                g_hunks[hunks].old_count = oc;
                g_hunks[hunks].new_start = ns;
                g_hunks[hunks].new_count = nc;
                g_hunks[hunks].del_count = 0;
                g_hunks[hunks].ins_count = 0;
                g_hunks[hunks].ctx_count = 0;
            }
            hunks++;
            in_hunk = 1;
            continue;
        }

        if (!in_hunk || line_len == 0) {
            continue;
        }

        {
            uint8_t ch = diff_buf[line_start];
            if (ch == (uint8_t)'-') {
                dels++;
                if (hunks > 0 && hunks <= MD_MAX_HUNKS) {
                    g_hunks[hunks - 1u].del_count++;
                }
            } else if (ch == (uint8_t)'+') {
                inss++;
                if (hunks > 0 && hunks <= MD_MAX_HUNKS) {
                    g_hunks[hunks - 1u].ins_count++;
                }
            } else if (ch == (uint8_t)' ') {
                ctxs++;
                if (hunks > 0 && hunks <= MD_MAX_HUNKS) {
                    g_hunks[hunks - 1u].ctx_count++;
                }
            }
        }
    }

    g_hunk_count = (hunks < MD_MAX_HUNKS) ? hunks : MD_MAX_HUNKS;
    if (out_hunks != NULL) {
        *out_hunks = hunks;
    }
    if (out_deletes != NULL) {
        *out_deletes = dels;
    }
    if (out_inserts != NULL) {
        *out_inserts = inss;
    }
    if (out_context != NULL) {
        *out_context = ctxs;
    }
    return MD_ERR_OK;
}

WASM_EXPORT uint32_t md_get_hunk_count(void) {
    return g_hunk_count;
}

WASM_EXPORT int32_t md_get_hunk_info(uint32_t idx,
                                     uint32_t *out_old_start, uint32_t *out_old_count,
                                     uint32_t *out_new_start, uint32_t *out_new_count,
                                     uint32_t *out_del, uint32_t *out_ins, uint32_t *out_ctx) {
    if (idx >= g_hunk_count) {
        return MD_ERR_INVALID;
    }
    if (out_old_start != NULL) {
        *out_old_start = g_hunks[idx].old_start;
    }
    if (out_old_count != NULL) {
        *out_old_count = g_hunks[idx].old_count;
    }
    if (out_new_start != NULL) {
        *out_new_start = g_hunks[idx].new_start;
    }
    if (out_new_count != NULL) {
        *out_new_count = g_hunks[idx].new_count;
    }
    if (out_del != NULL) {
        *out_del = g_hunks[idx].del_count;
    }
    if (out_ins != NULL) {
        *out_ins = g_hunks[idx].ins_count;
    }
    if (out_ctx != NULL) {
        *out_ctx = g_hunks[idx].ctx_count;
    }
    return MD_ERR_OK;
}
