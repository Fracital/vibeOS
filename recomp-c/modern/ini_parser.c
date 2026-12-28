/*
 * Modern Windows INI / private profile store core ported to standalone
 * wasm32 C.
 *
 * Backs kernel32.dll:
 *   - GetPrivateProfileStringA / GetPrivateProfileStringW (UTF-8 core)
 *   - WritePrivateProfileStringA / WritePrivateProfileStringW (UTF-8 core)
 *   - GetPrivateProfileIntA / GetPrivateProfileIntW (UTF-8 core)
 *   - GetPrivateProfileSectionA / GetPrivateProfileSectionW (UTF-8 core)
 *   - GetPrivateProfileSectionNamesA / GetPrivateProfileSectionNamesW
 *   - WritePrivateProfileSectionA (UTF-8 core)
 *
 * Verified specification origins:
 *   - Microsoft Win32 kernel32.dll Private Profile API contract
 *       (GetPrivateProfileString, WritePrivateProfileString,
 *        GetPrivateProfileInt, GetPrivateProfileSection,
 *        GetPrivateProfileSectionNames, WritePrivateProfileSection)
 *   - UTF-8 BOM handling (0xEF 0xBB 0xBF, Unicode Standard / RFC 3629)
 *   - Semicolon (;) and hash (#) full-line comments
 *   - Matching outer quote stripping ('...' and "...") preserving
 *     internal whitespace on value lookup
 *   - ASCII case-insensitive section and key matching
 *   - Double-NUL terminated Win32 multi-string list formatting
 *     (nSize - 2 truncation return for section/key/name enumerations,
 *      nSize - 1 truncation return for single string values)
 *   - Decimal and hexadecimal (0x / 0X) signed/unsigned integer parsing
 *   - Order-preserving and comment-preserving in-memory edits
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit character/byte parameters use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Status codes ---- */

#define INI_OK              0
#define INI_ERR_PARAM       (-1)
#define INI_ERR_FULL        (-2)
#define INI_ERR_NOT_FOUND   (-3)
#define INI_ERR_BUF_SMALL   (-4)

/* ---- Store capacity limits (static memory, no malloc) ---- */

#define INI_MAX_LINES       1024u
#define INI_TEXT_ARENA_SIZE 65536u
#define INI_SCRATCH_SIZE    16384u
#define INI_MAX_VALUE_TEMP  4096u

/* ---- Line kinds ---- */

#define INI_LINE_BLANK      0u
#define INI_LINE_COMMENT    1u
#define INI_LINE_SECTION    2u
#define INI_LINE_KV         3u
#define INI_LINE_OTHER      4u

/* ---- Parsed line record ----
 *
 * Offsets point into g_text_arena. Keeping raw line text in the arena lets
 * serialize() reproduce untouched comments, blank lines, indentation, quotes,
 * and line endings verbatim.
 */
typedef struct {
    DWORD kind;         /* INI_LINE_* */
    DWORD raw_off;      /* Offset of full raw line (without line ending) */
    DWORD raw_len;      /* Length of raw line */
    DWORD name_off;     /* Section name (SECTION) or key name (KV) */
    DWORD name_len;     /* Length of section or key name */
    DWORD val_off;      /* Raw value slice after '=' (KV, trimmed outer ws) */
    DWORD val_len;      /* Length of raw value slice */
    DWORD sec_idx;      /* 0 for global/pre-section, 1..N for section index */
    BYTE  eol_crlf;     /* 1 if line ended with CRLF, 0 if LF or EOF */
    BYTE  active;       /* 1 if present, 0 if deleted */
    BYTE  pad[2];
} IniLine;

/* ---- Static state ---- */

static BYTE    g_text_arena[INI_TEXT_ARENA_SIZE];
static DWORD   g_text_used = 0u;

static IniLine g_lines[INI_MAX_LINES];
static DWORD   g_line_count = 0u;

static BYTE    g_has_bom = 0u;
static BYTE    g_default_crlf = 1u;
static DWORD   g_next_sec_idx = 1u;
static DWORD   g_last_error = 0u;
static DWORD   g_dirty = 0u;

/* Exported scratch buffers for JS callers */
static BYTE    g_input_buf[INI_SCRATCH_SIZE];
static BYTE    g_output_buf[INI_SCRATCH_SIZE];
static BYTE    g_sec_buf[256];
static BYTE    g_key_buf[256];
static BYTE    g_val_buf[INI_MAX_VALUE_TEMP];

/* ---- Freestanding byte helpers (avoid clang libc memcpy/memset) ---- */

INTERNAL void ini_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void ini_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD ini_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL BYTE ini_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' || c == (BYTE)'\n') ? 1u : 0u;
}

INTERNAL BYTE ini_is_hws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? 1u : 0u;
}

INTERNAL BYTE ini_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BOOL ini_eq_ci(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0u; i < alen; i++) {
        if (ini_ascii_lower(a[i]) != ini_ascii_lower(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL void ini_trim_span(const BYTE *buf, DWORD *off, DWORD *len) {
    DWORD start = *off;
    DWORD end = start + *len;
    while (start < end && ini_is_hws(buf[start])) {
        start++;
    }
    while (end > start && ini_is_hws(buf[end - 1u])) {
        end--;
    }
    *off = start;
    *len = end - start;
}

/* Strip matching outer single or double quotes, preserving internal spaces. */
INTERNAL void ini_strip_quotes(const BYTE *buf, DWORD *off, DWORD *len) {
    DWORD start = *off;
    DWORD l = *len;
    if (l >= 2u) {
        BYTE first = buf[start];
        BYTE last = buf[start + l - 1u];
        if ((first == (BYTE)'"' && last == (BYTE)'"') ||
            (first == (BYTE)'\'' && last == (BYTE)'\'')) {
            *off = start + 1u;
            *len = l - 2u;
        }
    }
}

INTERNAL DWORD ini_arena_alloc(const BYTE *src, DWORD len) {
    DWORD off;
    if (g_text_used + len > INI_TEXT_ARENA_SIZE) {
        return 0xFFFFFFFFu;
    }
    off = g_text_used;
    if (len > 0u && src != NULL) {
        ini_copy_bytes(&g_text_arena[off], src, len);
    }
    g_text_used += len;
    return off;
}

/* Append a raw formatted byte slice from a small local builder. */
INTERNAL DWORD ini_arena_alloc_kv(const BYTE *key, DWORD key_len,
                                  const BYTE *val, DWORD val_len) {
    DWORD total = key_len + 1u + val_len;
    DWORD off;
    if (g_text_used + total > INI_TEXT_ARENA_SIZE) {
        return 0xFFFFFFFFu;
    }
    off = g_text_used;
    if (key_len > 0u) {
        ini_copy_bytes(&g_text_arena[off], key, key_len);
    }
    g_text_arena[off + key_len] = (BYTE)'=';
    if (val_len > 0u) {
        ini_copy_bytes(&g_text_arena[off + key_len + 1u], val, val_len);
    }
    g_text_used += total;
    return off;
}

INTERNAL DWORD ini_arena_alloc_section(const BYTE *name, DWORD name_len) {
    DWORD total = name_len + 2u;
    DWORD off;
    if (g_text_used + total > INI_TEXT_ARENA_SIZE) {
        return 0xFFFFFFFFu;
    }
    off = g_text_used;
    g_text_arena[off] = (BYTE)'[';
    if (name_len > 0u) {
        ini_copy_bytes(&g_text_arena[off + 1u], name, name_len);
    }
    g_text_arena[off + 1u + name_len] = (BYTE)']';
    g_text_used += total;
    return off;
}

/* Insert an uninitialized line slot at index `idx`, shifting tail right. */
INTERNAL BOOL ini_insert_slot(DWORD idx) {
    DWORD i;
    if (g_line_count >= INI_MAX_LINES || idx > g_line_count) {
        return FALSE;
    }
    for (i = g_line_count; i > idx; i--) {
        BYTE *dst = (BYTE *)&g_lines[i];
        const BYTE *src = (const BYTE *)&g_lines[i - 1u];
        ini_copy_bytes(dst, src, (DWORD)sizeof(IniLine));
    }
    ini_zero_bytes((BYTE *)&g_lines[idx], (DWORD)sizeof(IniLine));
    g_line_count++;
    return TRUE;
}

/* Compact arena using a static buffer to avoid exceeding wasm32 stack limits. */
static BYTE g_compact_buf[INI_TEXT_ARENA_SIZE];

INTERNAL void ini_compact_static(void) {
    DWORD i;
    DWORD new_used = 0u;
    DWORD new_count = 0u;

    for (i = 0u; i < g_line_count; i++) {
        IniLine *ln = &g_lines[i];
        DWORD rel_name = 0u;
        DWORD rel_val = 0u;
        DWORD raw_off;

        if (!ln->active) {
            continue;
        }
        if (new_used + ln->raw_len > INI_TEXT_ARENA_SIZE) {
            break;
        }
        raw_off = new_used;
        if (ln->raw_len > 0u) {
            ini_copy_bytes(&g_compact_buf[raw_off],
                           &g_text_arena[ln->raw_off], ln->raw_len);
        }
        new_used += ln->raw_len;

        if (ln->kind == INI_LINE_SECTION || ln->kind == INI_LINE_KV) {
            rel_name = ln->name_off - ln->raw_off;
        }
        if (ln->kind == INI_LINE_KV) {
            rel_val = ln->val_off - ln->raw_off;
        }

        g_lines[new_count].kind = ln->kind;
        g_lines[new_count].raw_off = raw_off;
        g_lines[new_count].raw_len = ln->raw_len;
        g_lines[new_count].name_off = (ln->kind == INI_LINE_SECTION || ln->kind == INI_LINE_KV)
                                      ? (raw_off + rel_name) : 0u;
        g_lines[new_count].name_len = ln->name_len;
        g_lines[new_count].val_off = (ln->kind == INI_LINE_KV) ? (raw_off + rel_val) : 0u;
        g_lines[new_count].val_len = ln->val_len;
        g_lines[new_count].sec_idx = ln->sec_idx;
        g_lines[new_count].eol_crlf = ln->eol_crlf;
        g_lines[new_count].active = 1u;
        g_lines[new_count].pad[0] = 0u;
        g_lines[new_count].pad[1] = 0u;
        new_count++;
    }

    ini_copy_bytes(g_text_arena, g_compact_buf, new_used);
    g_text_used = new_used;
    g_line_count = new_count;
}

INTERNAL BOOL ini_ensure_space(DWORD bytes_needed, DWORD slots_needed) {
    if (g_text_used + bytes_needed > INI_TEXT_ARENA_SIZE ||
        g_line_count + slots_needed > INI_MAX_LINES) {
        ini_compact_static();
    }
    if (g_text_used + bytes_needed > INI_TEXT_ARENA_SIZE ||
        g_line_count + slots_needed > INI_MAX_LINES) {
        g_last_error = (DWORD)(-INI_ERR_FULL);
        return FALSE;
    }
    return TRUE;
}

/* ---- Integer parsing helper ---- */

INTERNAL BOOL ini_hex_digit(BYTE c, DWORD *out) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        *out = (DWORD)(c - (BYTE)'0');
        return TRUE;
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        *out = (DWORD)(c - (BYTE)'a' + 10u);
        return TRUE;
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        *out = (DWORD)(c - (BYTE)'A' + 10u);
        return TRUE;
    }
    return FALSE;
}

INTERNAL BOOL ini_parse_int_slice(const BYTE *buf, DWORD len, DWORD *out_val) {
    DWORD i = 0u;
    DWORD neg = 0u;
    DWORD acc = 0u;
    DWORD digits = 0u;

    while (i < len && ini_is_ws(buf[i])) {
        i++;
    }
    if (i >= len) {
        return FALSE;
    }
    if (buf[i] == (BYTE)'-') {
        neg = 1u;
        i++;
    } else if (buf[i] == (BYTE)'+') {
        i++;
    }
    if (i >= len) {
        return FALSE;
    }

    if (i + 1u < len && buf[i] == (BYTE)'0' &&
        (buf[i + 1u] == (BYTE)'x' || buf[i + 1u] == (BYTE)'X')) {
        i += 2u;
        while (i < len) {
            DWORD d = 0u;
            if (!ini_hex_digit(buf[i], &d)) {
                break;
            }
            acc = (acc << 4u) | d;
            digits++;
            i++;
        }
    } else {
        while (i < len && buf[i] >= (BYTE)'0' && buf[i] <= (BYTE)'9') {
            acc = acc * 10u + (DWORD)(buf[i] - (BYTE)'0');
            digits++;
            i++;
        }
    }

    if (digits == 0u) {
        return FALSE;
    }
    if (neg) {
        acc = (DWORD)(0u - acc);
    }
    *out_val = acc;
    return TRUE;
}

/* ---- Lookup helpers ---- */

INTERNAL BOOL ini_find_section(const BYTE *name, DWORD name_len,
                               DWORD *out_hdr_idx, DWORD *out_sec_idx) {
    DWORD i;
    DWORD t_off = 0u;
    DWORD t_len = name_len;
    if (!name) {
        return FALSE;
    }
    ini_trim_span(name, &t_off, &t_len);
    for (i = 0u; i < g_line_count; i++) {
        IniLine *ln = &g_lines[i];
        if (!ln->active || ln->kind != INI_LINE_SECTION) {
            continue;
        }
        if (ini_eq_ci(&g_text_arena[ln->name_off], ln->name_len,
                      &name[t_off], t_len)) {
            if (out_hdr_idx) {
                *out_hdr_idx = i;
            }
            if (out_sec_idx) {
                *out_sec_idx = ln->sec_idx;
            }
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL DWORD ini_find_section_end(DWORD hdr_idx) {
    DWORD i;
    for (i = hdr_idx + 1u; i < g_line_count; i++) {
        if (g_lines[i].active && g_lines[i].kind == INI_LINE_SECTION) {
            return i;
        }
    }
    return g_line_count;
}

INTERNAL BOOL ini_find_key_in_section(DWORD hdr_idx, DWORD sec_end,
                                      const BYTE *key, DWORD key_len,
                                      DWORD *out_idx) {
    DWORD i;
    DWORD t_off = 0u;
    DWORD t_len = key_len;
    if (!key) {
        return FALSE;
    }
    ini_trim_span(key, &t_off, &t_len);
    for (i = hdr_idx + 1u; i < sec_end; i++) {
        IniLine *ln = &g_lines[i];
        if (!ln->active || ln->kind != INI_LINE_KV) {
            continue;
        }
        if (ini_eq_ci(&g_text_arena[ln->name_off], ln->name_len,
                      &key[t_off], t_len)) {
            if (out_idx) {
                *out_idx = i;
            }
            return TRUE;
        }
    }
    return FALSE;
}

/* Copy a single string value into `out_buf` (max `out_size` bytes, NUL-terminated).
 * Returns characters copied excluding the terminating NUL.
 */
INTERNAL DWORD ini_copy_single(const BYTE *src, DWORD src_len,
                               BYTE *out_buf, DWORD out_size) {
    DWORD n;
    if (!out_buf || out_size == 0u) {
        return 0u;
    }
    n = src_len;
    if (n >= out_size) {
        n = out_size - 1u;
    }
    if (n > 0u && src != NULL) {
        ini_copy_bytes(out_buf, src, n);
    }
    out_buf[n] = 0u;
    return n;
}

/* ---- Exported scratch buffer accessors ---- */

WASM_EXPORT BYTE *ini_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT BYTE *ini_get_output_buf(void) {
    return g_output_buf;
}

WASM_EXPORT BYTE *ini_get_sec_buf(void) {
    return g_sec_buf;
}

WASM_EXPORT BYTE *ini_get_key_buf(void) {
    return g_key_buf;
}

WASM_EXPORT BYTE *ini_get_val_buf(void) {
    return g_val_buf;
}

WASM_EXPORT DWORD ini_get_scratch_size(void) {
    return INI_SCRATCH_SIZE;
}

WASM_EXPORT DWORD ini_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD ini_is_dirty(void) {
    return (DWORD)g_dirty;
}

WASM_EXPORT DWORD ini_has_bom(void) {
    return (DWORD)g_has_bom;
}

WASM_EXPORT DWORD ini_get_line_count(void) {
    DWORD i;
    DWORD n = 0u;
    for (i = 0u; i < g_line_count; i++) {
        if (g_lines[i].active) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT DWORD ini_get_section_count(void) {
    DWORD i;
    DWORD n = 0u;
    for (i = 0u; i < g_line_count; i++) {
        if (g_lines[i].active && g_lines[i].kind == INI_LINE_SECTION) {
            n++;
        }
    }
    return n;
}

/* ---- Core store reset & parser ---- */

WASM_EXPORT void ini_store_reset(void) {
    g_text_used = 0u;
    g_line_count = 0u;
    g_has_bom = 0u;
    g_default_crlf = 1u;
    g_next_sec_idx = 1u;
    g_last_error = 0u;
    g_dirty = 0u;
}

WASM_EXPORT INT ini_store_load(const BYTE *data, DWORD len) {
    DWORD pos = 0u;
    DWORD cur_sec_idx = 0u;
    DWORD crlf_seen = 0u;
    DWORD lf_seen = 0u;

    ini_store_reset();

    if (!data && len > 0u) {
        g_last_error = (DWORD)(-INI_ERR_PARAM);
        return INI_ERR_PARAM;
    }
    if (len == 0u) {
        return INI_OK;
    }

    /* Skip UTF-8 BOM if present. */
    if (len >= 3u && data[0] == 0xEFu && data[1] == 0xBBu && data[2] == 0xBFu) {
        g_has_bom = 1u;
        pos = 3u;
    }

    while (pos < len) {
        DWORD line_start = pos;
        DWORD line_end;
        DWORD raw_len;
        BYTE eol_crlf = 0u;
        DWORD raw_off;
        DWORD t_off;
        DWORD t_len;
        IniLine *ln;

        if (g_line_count >= INI_MAX_LINES) {
            g_last_error = (DWORD)(-INI_ERR_FULL);
            return INI_ERR_FULL;
        }

        while (pos < len && data[pos] != (BYTE)'\n' && data[pos] != (BYTE)'\r') {
            pos++;
        }
        line_end = pos;
        raw_len = line_end - line_start;

        if (pos < len) {
            if (data[pos] == (BYTE)'\r') {
                pos++;
                if (pos < len && data[pos] == (BYTE)'\n') {
                    pos++;
                    eol_crlf = 1u;
                    crlf_seen++;
                } else {
                    lf_seen++;
                }
            } else {
                pos++;
                lf_seen++;
            }
        }

        raw_off = ini_arena_alloc(&data[line_start], raw_len);
        if (raw_off == 0xFFFFFFFFu) {
            g_last_error = (DWORD)(-INI_ERR_FULL);
            return INI_ERR_FULL;
        }

        ln = &g_lines[g_line_count++];
        ln->raw_off = raw_off;
        ln->raw_len = raw_len;
        ln->name_off = 0u;
        ln->name_len = 0u;
        ln->val_off = 0u;
        ln->val_len = 0u;
        ln->sec_idx = cur_sec_idx;
        ln->eol_crlf = eol_crlf;
        ln->active = 1u;
        ln->pad[0] = 0u;
        ln->pad[1] = 0u;

        t_off = raw_off;
        t_len = raw_len;
        ini_trim_span(g_text_arena, &t_off, &t_len);

        if (t_len == 0u) {
            ln->kind = INI_LINE_BLANK;
        } else if (g_text_arena[t_off] == (BYTE)';' || g_text_arena[t_off] == (BYTE)'#') {
            ln->kind = INI_LINE_COMMENT;
        } else if (g_text_arena[t_off] == (BYTE)'[') {
            DWORD close_pos = t_off + 1u;
            DWORD end_pos = t_off + t_len;
            while (close_pos < end_pos && g_text_arena[close_pos] != (BYTE)']') {
                close_pos++;
            }
            if (close_pos < end_pos && g_text_arena[close_pos] == (BYTE)']') {
                DWORD n_off = t_off + 1u;
                DWORD n_len = close_pos - (t_off + 1u);
                ini_trim_span(g_text_arena, &n_off, &n_len);
                cur_sec_idx = g_next_sec_idx++;
                ln->kind = INI_LINE_SECTION;
                ln->name_off = n_off;
                ln->name_len = n_len;
                ln->sec_idx = cur_sec_idx;
            } else {
                ln->kind = INI_LINE_OTHER;
            }
        } else {
            DWORD eq_pos = t_off;
            DWORD end_pos = t_off + t_len;
            while (eq_pos < end_pos && g_text_arena[eq_pos] != (BYTE)'=') {
                eq_pos++;
            }
            if (eq_pos < end_pos && g_text_arena[eq_pos] == (BYTE)'=') {
                DWORD k_off = t_off;
                DWORD k_len = eq_pos - t_off;
                DWORD v_off = eq_pos + 1u;
                DWORD v_len = end_pos - (eq_pos + 1u);
                ini_trim_span(g_text_arena, &k_off, &k_len);
                ini_trim_span(g_text_arena, &v_off, &v_len);
                if (k_len > 0u) {
                    ln->kind = INI_LINE_KV;
                    ln->name_off = k_off;
                    ln->name_len = k_len;
                    ln->val_off = v_off;
                    ln->val_len = v_len;
                } else {
                    ln->kind = INI_LINE_OTHER;
                }
            } else {
                ln->kind = INI_LINE_OTHER;
            }
        }
    }

    if (lf_seen > crlf_seen) {
        g_default_crlf = 0u;
    } else {
        g_default_crlf = 1u;
    }

    return INI_OK;
}

/* ---- Serializer ---- */

/* Write serialized INI text into `out_buf` (max `out_size` bytes).
 * Returns total bytes needed (excluding optional NUL). Writes as many full
 * bytes as fit and NUL-terminates if `out_size > 0`.
 */
WASM_EXPORT DWORD ini_store_serialize(BYTE *out_buf, DWORD out_size) {
    DWORD i;
    DWORD needed = 0u;
    DWORD written = 0u;
    DWORD last_active = 0xFFFFFFFFu;
    DWORD out_cap = (out_size > 0u) ? (out_size - 1u) : 0u;

    for (i = 0u; i < g_line_count; i++) {
        if (g_lines[i].active) {
            last_active = i;
        }
    }

    if (g_has_bom) {
        const BYTE bom[3] = { 0xEFu, 0xBBu, 0xBFu };
        DWORD b;
        for (b = 0u; b < 3u; b++) {
            if (out_buf && written < out_cap) {
                out_buf[written++] = bom[b];
            }
            needed++;
        }
    }

    for (i = 0u; i < g_line_count; i++) {
        IniLine *ln = &g_lines[i];
        DWORD j;
        if (!ln->active) {
            continue;
        }
        for (j = 0u; j < ln->raw_len; j++) {
            if (out_buf && written < out_cap) {
                out_buf[written++] = g_text_arena[ln->raw_off + j];
            }
            needed++;
        }
        /* Emit line ending if the original had one or if another line follows. */
        if (i != last_active || ln->eol_crlf) {
            if (ln->eol_crlf) {
                if (out_buf && written < out_cap) {
                    out_buf[written++] = (BYTE)'\r';
                }
                needed++;
                if (out_buf && written < out_cap) {
                    out_buf[written++] = (BYTE)'\n';
                }
                needed++;
            } else if (i != last_active) {
                if (g_default_crlf) {
                    if (out_buf && written < out_cap) {
                        out_buf[written++] = (BYTE)'\r';
                    }
                    needed++;
                }
                if (out_buf && written < out_cap) {
                    out_buf[written++] = (BYTE)'\n';
                }
                needed++;
            }
        }
    }

    if (out_buf && out_size > 0u) {
        out_buf[written] = 0u;
    }
    return needed;
}

/* ---- Win32 GetPrivateProfileSectionNames ---- */

WASM_EXPORT DWORD ini_get_section_names(BYTE *out_buf, DWORD out_size) {
    DWORD i;
    DWORD pos = 0u;
    DWORD limit;

    if (!out_buf || out_size == 0u) {
        return 0u;
    }
    if (out_size == 1u) {
        out_buf[0] = 0u;
        return 0u;
    }
    if (out_size == 2u) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }

    limit = out_size - 2u;

    for (i = 0u; i < g_line_count; i++) {
        IniLine *ln = &g_lines[i];
        DWORD j;
        if (!ln->active || ln->kind != INI_LINE_SECTION) {
            continue;
        }
        /* Check if name + NUL fits within `limit`. */
        if (pos + ln->name_len + 1u > limit) {
            /* Copy as much as fits and return nSize - 2 per Win32 spec. */
            DWORD avail = (pos < limit) ? (limit - pos) : 0u;
            for (j = 0u; j < avail; j++) {
                out_buf[pos + j] = g_text_arena[ln->name_off + j];
            }
            out_buf[limit] = 0u;
            out_buf[limit + 1u] = 0u;
            return limit;
        }
        for (j = 0u; j < ln->name_len; j++) {
            out_buf[pos++] = g_text_arena[ln->name_off + j];
        }
        out_buf[pos++] = 0u;
    }

    out_buf[pos] = 0u;
    out_buf[pos + 1u] = 0u;
    return pos;
}

/* ---- Win32 GetPrivateProfileSection ---- */

WASM_EXPORT DWORD ini_get_section(const BYTE *section, BYTE *out_buf, DWORD out_size) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD sec_end;
    DWORD i;
    DWORD pos = 0u;
    DWORD limit;

    if (!out_buf || out_size == 0u) {
        return 0u;
    }
    if (out_size == 1u) {
        out_buf[0] = 0u;
        return 0u;
    }
    if (out_size == 2u) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }
    if (!section) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }

    if (!ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }

    limit = out_size - 2u;
    sec_end = ini_find_section_end(hdr_idx);

    for (i = hdr_idx + 1u; i < sec_end; i++) {
        IniLine *ln = &g_lines[i];
        DWORD entry_len;
        DWORD j;
        if (!ln->active || ln->kind != INI_LINE_KV) {
            continue;
        }
        entry_len = ln->name_len + 1u + ln->val_len;
        if (pos + entry_len + 1u > limit) {
            DWORD written = 0u;
            DWORD avail = (pos < limit) ? (limit - pos) : 0u;
            for (j = 0u; j < ln->name_len && written < avail; j++) {
                out_buf[pos + written++] = g_text_arena[ln->name_off + j];
            }
            if (written < avail) {
                out_buf[pos + written++] = (BYTE)'=';
            }
            for (j = 0u; j < ln->val_len && written < avail; j++) {
                out_buf[pos + written++] = g_text_arena[ln->val_off + j];
            }
            out_buf[limit] = 0u;
            out_buf[limit + 1u] = 0u;
            return limit;
        }
        for (j = 0u; j < ln->name_len; j++) {
            out_buf[pos++] = g_text_arena[ln->name_off + j];
        }
        out_buf[pos++] = (BYTE)'=';
        for (j = 0u; j < ln->val_len; j++) {
            out_buf[pos++] = g_text_arena[ln->val_off + j];
        }
        out_buf[pos++] = 0u;
    }

    out_buf[pos] = 0u;
    out_buf[pos + 1u] = 0u;
    return pos;
}

/* ---- Helper: enumerate keys in a section (double-NUL terminated) ---- */

INTERNAL DWORD ini_get_section_keys(const BYTE *section, BYTE *out_buf, DWORD out_size) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD sec_end;
    DWORD i;
    DWORD pos = 0u;
    DWORD limit;

    if (!out_buf || out_size == 0u) {
        return 0u;
    }
    if (out_size == 1u) {
        out_buf[0] = 0u;
        return 0u;
    }
    if (out_size == 2u) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }

    if (!ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        out_buf[0] = 0u;
        out_buf[1] = 0u;
        return 0u;
    }

    limit = out_size - 2u;
    sec_end = ini_find_section_end(hdr_idx);

    for (i = hdr_idx + 1u; i < sec_end; i++) {
        IniLine *ln = &g_lines[i];
        DWORD j;
        if (!ln->active || ln->kind != INI_LINE_KV) {
            continue;
        }
        if (pos + ln->name_len + 1u > limit) {
            DWORD avail = (pos < limit) ? (limit - pos) : 0u;
            for (j = 0u; j < avail; j++) {
                out_buf[pos + j] = g_text_arena[ln->name_off + j];
            }
            out_buf[limit] = 0u;
            out_buf[limit + 1u] = 0u;
            return limit;
        }
        for (j = 0u; j < ln->name_len; j++) {
            out_buf[pos++] = g_text_arena[ln->name_off + j];
        }
        out_buf[pos++] = 0u;
    }

    out_buf[pos] = 0u;
    out_buf[pos + 1u] = 0u;
    return pos;
}

/* ---- Win32 GetPrivateProfileString ---- */

WASM_EXPORT DWORD ini_get_string(const BYTE *section, const BYTE *key,
                                 const BYTE *default_val,
                                 BYTE *out_buf, DWORD out_size) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD sec_end;
    DWORD key_idx = 0u;

    if (!out_buf || out_size == 0u) {
        return 0u;
    }

    /* Win32: section == NULL enumerates all section names. */
    if (!section) {
        return ini_get_section_names(out_buf, out_size);
    }

    /* Win32: key == NULL enumerates all key names in the section. */
    if (!key) {
        return ini_get_section_keys(section, out_buf, out_size);
    }

    if (ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        sec_end = ini_find_section_end(hdr_idx);
        if (ini_find_key_in_section(hdr_idx, sec_end, key, ini_cstr_len(key), &key_idx)) {
            IniLine *ln = &g_lines[key_idx];
            DWORD v_off = ln->val_off;
            DWORD v_len = ln->val_len;
            ini_strip_quotes(g_text_arena, &v_off, &v_len);
            return ini_copy_single(&g_text_arena[v_off], v_len, out_buf, out_size);
        }
    }

    /* Missing section or key: return trimmed-right default string. */
    if (default_val) {
        DWORD dlen = ini_cstr_len(default_val);
        while (dlen > 0u && default_val[dlen - 1u] == (BYTE)' ') {
            dlen--;
        }
        return ini_copy_single(default_val, dlen, out_buf, out_size);
    }

    out_buf[0] = 0u;
    return 0u;
}

/* ---- Win32 GetPrivateProfileInt ---- */

WASM_EXPORT DWORD ini_get_int(const BYTE *section, const BYTE *key,
                              INT default_val) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD sec_end;
    DWORD key_idx = 0u;
    DWORD parsed = 0u;

    if (!section || !key) {
        return (DWORD)default_val;
    }

    if (!ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        return (DWORD)default_val;
    }
    sec_end = ini_find_section_end(hdr_idx);
    if (!ini_find_key_in_section(hdr_idx, sec_end, key, ini_cstr_len(key), &key_idx)) {
        return (DWORD)default_val;
    }

    {
        IniLine *ln = &g_lines[key_idx];
        DWORD v_off = ln->val_off;
        DWORD v_len = ln->val_len;
        ini_strip_quotes(g_text_arena, &v_off, &v_len);
        if (ini_parse_int_slice(&g_text_arena[v_off], v_len, &parsed)) {
            return parsed;
        }
    }

    return (DWORD)default_val;
}

/* Standalone integer parser helper (decimal and 0x/0X hex). */
WASM_EXPORT INT ini_parse_int(const BYTE *str, DWORD len, INT *out_val) {
    DWORD parsed = 0u;
    if (!str || !out_val) {
        return INI_ERR_PARAM;
    }
    if (!ini_parse_int_slice(str, len, &parsed)) {
        return INI_ERR_NOT_FOUND;
    }
    *out_val = (INT)parsed;
    return INI_OK;
}

/* ---- Win32 WritePrivateProfileString ---- */

WASM_EXPORT BOOL ini_write_string(const BYTE *section, const BYTE *key,
                                  const BYTE *val) {
    DWORD sec_len;
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    BOOL sec_found;

    if (!section) {
        g_last_error = (DWORD)(-INI_ERR_PARAM);
        return FALSE;
    }

    {
        DWORD s_off = 0u;
        sec_len = ini_cstr_len(section);
        ini_trim_span(section, &s_off, &sec_len);
        section = &section[s_off];
    }
    if (sec_len == 0u) {
        g_last_error = (DWORD)(-INI_ERR_PARAM);
        return FALSE;
    }

    sec_found = ini_find_section(section, sec_len, &hdr_idx, &sec_idx);

    /* Case 1: key == NULL -> delete entire section (preserving other sections). */
    if (!key) {
        DWORD sec_end;
        DWORD i;
        if (!sec_found) {
            return TRUE;
        }
        sec_end = ini_find_section_end(hdr_idx);
        for (i = hdr_idx; i < sec_end; i++) {
            g_lines[i].active = 0u;
        }
        g_dirty = 1u;
        return TRUE;
    }

    {
        DWORD k_off = 0u;
        DWORD key_len = ini_cstr_len(key);
        DWORD val_len;
        ini_trim_span(key, &k_off, &key_len);
        key = &key[k_off];
        if (key_len == 0u) {
            g_last_error = (DWORD)(-INI_ERR_PARAM);
            return FALSE;
        }

        /* Case 2: val == NULL -> delete key if present. */
        if (!val) {
            DWORD sec_end;
            DWORD key_idx = 0u;
            if (!sec_found) {
                return TRUE;
            }
            sec_end = ini_find_section_end(hdr_idx);
            if (ini_find_key_in_section(hdr_idx, sec_end, key, key_len, &key_idx)) {
                g_lines[key_idx].active = 0u;
                g_dirty = 1u;
            }
            return TRUE;
        }

        val_len = ini_cstr_len(val);

        /* Case 3: section exists -> update existing key or append to section. */
        if (sec_found) {
            DWORD sec_end = ini_find_section_end(hdr_idx);
            DWORD key_idx = 0u;
            DWORD needed = key_len + 1u + val_len;

            if (ini_find_key_in_section(hdr_idx, sec_end, key, key_len, &key_idx)) {
                DWORD new_raw_off;
                if (!ini_ensure_space(needed, 0u)) {
                    return FALSE;
                }
                new_raw_off = ini_arena_alloc_kv(
                    &g_text_arena[g_lines[key_idx].name_off],
                    g_lines[key_idx].name_len,
                    val, val_len);
                if (new_raw_off == 0xFFFFFFFFu) {
                    g_last_error = (DWORD)(-INI_ERR_FULL);
                    return FALSE;
                }
                g_lines[key_idx].raw_off = new_raw_off;
                g_lines[key_idx].raw_len = g_lines[key_idx].name_len + 1u + val_len;
                g_lines[key_idx].name_off = new_raw_off;
                g_lines[key_idx].val_off = new_raw_off + g_lines[key_idx].name_len + 1u;
                g_lines[key_idx].val_len = val_len;
                g_dirty = 1u;
                return TRUE;
            }

            /* Insert before trailing blank lines of the section to preserve spacing. */
            {
                DWORD insert_at = sec_end;
                DWORD new_raw_off;
                IniLine *ln;

                while (insert_at > hdr_idx + 1u &&
                       (!g_lines[insert_at - 1u].active ||
                        g_lines[insert_at - 1u].kind == INI_LINE_BLANK)) {
                    insert_at--;
                }

                if (!ini_ensure_space(needed, 1u)) {
                    return FALSE;
                }
                new_raw_off = ini_arena_alloc_kv(key, key_len, val, val_len);
                if (new_raw_off == 0xFFFFFFFFu) {
                    g_last_error = (DWORD)(-INI_ERR_FULL);
                    return FALSE;
                }
                if (!ini_insert_slot(insert_at)) {
                    g_last_error = (DWORD)(-INI_ERR_FULL);
                    return FALSE;
                }
                ln = &g_lines[insert_at];
                ln->kind = INI_LINE_KV;
                ln->raw_off = new_raw_off;
                ln->raw_len = needed;
                ln->name_off = new_raw_off;
                ln->name_len = key_len;
                ln->val_off = new_raw_off + key_len + 1u;
                ln->val_len = val_len;
                ln->sec_idx = sec_idx;
                ln->eol_crlf = g_default_crlf;
                ln->active = 1u;
                g_dirty = 1u;
                return TRUE;
            }
        }

        /* Case 4: section does not exist -> append [section] and key=val. */
        {
            DWORD sec_bytes = sec_len + 2u;
            DWORD kv_bytes = key_len + 1u + val_len;
            DWORD sec_raw_off;
            DWORD kv_raw_off;
            DWORD new_sec_id;
            IniLine *sln;
            IniLine *kln;

            if (!ini_ensure_space(sec_bytes + kv_bytes, 2u)) {
                return FALSE;
            }

            new_sec_id = g_next_sec_idx++;
            sec_raw_off = ini_arena_alloc_section(section, sec_len);
            kv_raw_off = ini_arena_alloc_kv(key, key_len, val, val_len);
            if (sec_raw_off == 0xFFFFFFFFu || kv_raw_off == 0xFFFFFFFFu) {
                g_last_error = (DWORD)(-INI_ERR_FULL);
                return FALSE;
            }

            sln = &g_lines[g_line_count++];
            sln->kind = INI_LINE_SECTION;
            sln->raw_off = sec_raw_off;
            sln->raw_len = sec_bytes;
            sln->name_off = sec_raw_off + 1u;
            sln->name_len = sec_len;
            sln->val_off = 0u;
            sln->val_len = 0u;
            sln->sec_idx = new_sec_id;
            sln->eol_crlf = g_default_crlf;
            sln->active = 1u;
            sln->pad[0] = 0u;
            sln->pad[1] = 0u;

            kln = &g_lines[g_line_count++];
            kln->kind = INI_LINE_KV;
            kln->raw_off = kv_raw_off;
            kln->raw_len = kv_bytes;
            kln->name_off = kv_raw_off;
            kln->name_len = key_len;
            kln->val_off = kv_raw_off + key_len + 1u;
            kln->val_len = val_len;
            kln->sec_idx = new_sec_id;
            kln->eol_crlf = g_default_crlf;
            kln->active = 1u;
            kln->pad[0] = 0u;
            kln->pad[1] = 0u;

            g_dirty = 1u;
            return TRUE;
        }
    }
}

/* ---- Win32 WritePrivateProfileSection ----
 *
 * Replaces all key=value entries in `section` with the double-NUL terminated
 * string list in `entries` (or deletes the section if `entries == NULL`).
 */
WASM_EXPORT BOOL ini_write_section(const BYTE *section, const BYTE *entries) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD pos = 0u;

    if (!section) {
        g_last_error = (DWORD)(-INI_ERR_PARAM);
        return FALSE;
    }

    if (ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        DWORD sec_end = ini_find_section_end(hdr_idx);
        DWORD i;
        for (i = hdr_idx + 1u; i < sec_end; i++) {
            g_lines[i].active = 0u;
        }
        if (!entries) {
            g_lines[hdr_idx].active = 0u;
            g_dirty = 1u;
            return TRUE;
        }
    } else if (!entries) {
        return TRUE;
    } else {
        DWORD s_off = 0u;
        DWORD sec_len = ini_cstr_len(section);
        DWORD sec_bytes;
        DWORD sec_raw_off;
        DWORD new_sec_id;
        IniLine *sln;

        ini_trim_span(section, &s_off, &sec_len);
        if (sec_len == 0u) {
            g_last_error = (DWORD)(-INI_ERR_PARAM);
            return FALSE;
        }
        sec_bytes = sec_len + 2u;
        if (!ini_ensure_space(sec_bytes, 1u)) {
            return FALSE;
        }
        new_sec_id = g_next_sec_idx++;
        sec_raw_off = ini_arena_alloc_section(&section[s_off], sec_len);
        if (sec_raw_off == 0xFFFFFFFFu) {
            g_last_error = (DWORD)(-INI_ERR_FULL);
            return FALSE;
        }
        sln = &g_lines[g_line_count++];
        sln->kind = INI_LINE_SECTION;
        sln->raw_off = sec_raw_off;
        sln->raw_len = sec_bytes;
        sln->name_off = sec_raw_off + 1u;
        sln->name_len = sec_len;
        sln->val_off = 0u;
        sln->val_len = 0u;
        sln->sec_idx = new_sec_id;
        sln->eol_crlf = g_default_crlf;
        sln->active = 1u;
        sln->pad[0] = 0u;
        sln->pad[1] = 0u;
    }

    while (entries[pos] != 0u) {
        DWORD start = pos;
        DWORD len;
        DWORD eq;
        while (entries[pos] != 0u) {
            pos++;
        }
        len = pos - start;
        eq = 0u;
        while (eq < len && entries[start + eq] != (BYTE)'=') {
            eq++;
        }
        if (eq > 0u && eq < len) {
            DWORD klen = eq;
            DWORD vlen = len - eq - 1u;
            if (klen < sizeof(g_key_buf) && vlen < sizeof(g_val_buf)) {
                ini_copy_bytes(g_key_buf, &entries[start], klen);
                g_key_buf[klen] = 0u;
                ini_copy_bytes(g_val_buf, &entries[start + eq + 1u], vlen);
                g_val_buf[vlen] = 0u;
                if (!ini_write_string(section, g_key_buf, g_val_buf)) {
                    return FALSE;
                }
            }
        }
        pos++;
    }

    g_dirty = 1u;
    return TRUE;
}

/* ---- Utility: check whether a key exists in a section ---- */

WASM_EXPORT BOOL ini_has_section(const BYTE *section) {
    if (!section) {
        return FALSE;
    }
    return ini_find_section(section, ini_cstr_len(section), NULL, NULL);
}

WASM_EXPORT BOOL ini_has_key(const BYTE *section, const BYTE *key) {
    DWORD hdr_idx = 0u;
    DWORD sec_idx = 0u;
    DWORD sec_end;
    if (!section || !key) {
        return FALSE;
    }
    if (!ini_find_section(section, ini_cstr_len(section), &hdr_idx, &sec_idx)) {
        return FALSE;
    }
    sec_end = ini_find_section_end(hdr_idx);
    return ini_find_key_in_section(hdr_idx, sec_end, key, ini_cstr_len(key), NULL);
}
