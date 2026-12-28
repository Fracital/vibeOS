/*
 * Modern Windows .reg file parser and serializer ported to standalone
 * wasm32 C.
 *
 * Backs regedit.exe / advapi32.dll registry import and export:
 *   - Header detection: REGEDIT4 (ANSI) vs Windows Registry Editor Version 5.00
 *     (UTF-16LE with BOM or UTF-8 with/without BOM)
 *   - Semicolon (;) full-line comments
 *   - Section headers [HKEY_...] and delete section headers [-HKEY_...]
 *   - Hive classifier: HKLM, HKCU, HKCR, HKU, HKCC (full and short names)
 *   - Default value (@) and quoted value names with backslash escapes
 *   - Value types: REG_SZ, REG_DWORD (dword:XXXXXXXX), REG_BINARY (hex:),
 *     REG_EXPAND_SZ (hex(2):), REG_MULTI_SZ (hex(7):), REG_QWORD (hex(b):),
 *     generic hex(N):, and delete value (-)
 *   - Multiline backslash (\) continuation on hex values
 *   - .reg serializer for both UTF-8/ANSI and UTF-16LE (with BOM) output,
 *     wrapping long hex lines with ",\\" matching regedit.exe
 *
 * Verified specification origins:
 *   - Microsoft Windows .reg file format documentation
 *     (REGEDIT4 and Windows Registry Editor Version 5.00)
 *   - Win32 winnt.h registry value type constants
 *     (REG_NONE=0, REG_SZ=1, REG_EXPAND_SZ=2, REG_BINARY=3, REG_DWORD=4,
 *      REG_DWORD_BIG_ENDIAN=5, REG_LINK=6, REG_MULTI_SZ=7, REG_QWORD=11)
 *   - Win32 predefined root key hive names
 *     (HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
 *      HKEY_USERS, HKEY_CURRENT_CONFIG)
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
typedef uint64_t QWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Status codes ---- */

#define REG_OK              0
#define REG_ERR_PARAM       (-1)
#define REG_ERR_FULL        (-2)
#define REG_ERR_NOT_FOUND   (-3)
#define REG_ERR_BUF_SMALL   (-4)
#define REG_ERR_FORMAT      (-5)
#define REG_ERR_HEADER      (-6)

/* ---- Header versions ---- */

#define REG_VER_NONE        0u
#define REG_VER_4           4u
#define REG_VER_5           5u

/* ---- Detected input encodings ---- */

#define REG_ENC_ANSI_UTF8   0u
#define REG_ENC_UTF8_BOM    1u
#define REG_ENC_UTF16LE     2u
#define REG_ENC_UTF16BE     3u

/* ---- Hive identifiers ---- */

#define REG_HIVE_UNKNOWN    0u
#define REG_HIVE_HKCR       1u
#define REG_HIVE_HKCU       2u
#define REG_HIVE_HKLM       3u
#define REG_HIVE_HKU        4u
#define REG_HIVE_HKCC       5u

/* ---- Win32 registry value types (winnt.h) ---- */

#define REG_NONE                 0u
#define REG_SZ                   1u
#define REG_EXPAND_SZ            2u
#define REG_BINARY               3u
#define REG_DWORD                4u
#define REG_DWORD_BIG_ENDIAN     5u
#define REG_LINK                 6u
#define REG_MULTI_SZ             7u
#define REG_RESOURCE_LIST        8u
#define REG_QWORD                11u
#define REG_DELETE_VALUE         0xFFFFFFFFu

/* ---- Static memory pool limits (no malloc, no large stack buffers) ---- */

#define REG_SRC_ARENA_SIZE   65536u
#define REG_TEXT_ARENA_SIZE  65536u
#define REG_DATA_ARENA_SIZE  65536u
#define REG_SCRATCH_SIZE     65536u
#define REG_MAX_SECTIONS     256u
#define REG_MAX_VALUES       1024u
#define REG_MAX_COMMENTS     256u
#define REG_HEX_WRAP_COL     76u

/* ---- Internal records ---- */

typedef struct {
    DWORD hive;         /* REG_HIVE_* */
    DWORD key_off;      /* Full key path offset in g_text_arena */
    DWORD key_len;      /* Full key path length */
    DWORD sub_off;      /* Subkey path offset after first '\\' */
    DWORD sub_len;      /* Subkey path length */
    DWORD first_val;    /* First value index (0xFFFFFFFF if none) */
    DWORD val_count;    /* Number of values owned by this section */
    DWORD line_no;      /* 1-based source line number */
    BYTE  is_delete;    /* 1 for [-HKEY_...] */
    BYTE  pad[3];
} RegSection;

typedef struct {
    DWORD sec_idx;      /* Owning section index */
    DWORD type;         /* REG_* or REG_DELETE_VALUE */
    DWORD name_off;     /* Unescaped UTF-8 value name offset in g_text_arena */
    DWORD name_len;     /* Unescaped value name length (0 for @) */
    DWORD data_off;     /* Payload offset in g_data_arena */
    DWORD data_len;     /* Payload byte length */
    DWORD dword_val;    /* Cached 32-bit value for REG_DWORD */
    DWORD line_no;      /* 1-based source line number */
    BYTE  is_default;   /* 1 for @ value */
    BYTE  is_delete;    /* 1 for value=- */
    BYTE  pad[2];
} RegValue;

typedef struct {
    DWORD sec_idx;      /* Preceding section index, or 0xFFFFFFFF if header */
    DWORD text_off;     /* Comment text offset in g_text_arena (without ';') */
    DWORD text_len;     /* Comment text length */
    DWORD line_no;      /* 1-based source line number */
} RegComment;

/* ---- Static state ---- */

static BYTE g_src_arena[REG_SRC_ARENA_SIZE];
static DWORD g_src_len = 0u;

static BYTE g_text_arena[REG_TEXT_ARENA_SIZE];
static DWORD g_text_used = 0u;

static BYTE g_data_arena[REG_DATA_ARENA_SIZE];
static DWORD g_data_used = 0u;

static BYTE g_scratch[REG_SCRATCH_SIZE];
static BYTE g_ser_tmp[REG_SCRATCH_SIZE];

static RegSection g_sections[REG_MAX_SECTIONS];
static DWORD g_section_count = 0u;

static RegValue g_values[REG_MAX_VALUES];
static DWORD g_value_count = 0u;

static RegComment g_comments[REG_MAX_COMMENTS];
static DWORD g_comment_count = 0u;

static DWORD g_version = REG_VER_NONE;
static DWORD g_encoding = REG_ENC_ANSI_UTF8;
static DWORD g_error_count = 0u;
static DWORD g_first_error_line = 0u;
static INT   g_last_status = REG_OK;

/* ---- Freestanding byte/memory helpers ---- */

INTERNAL void reg_zero(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0u;
    }
}

INTERNAL void reg_copy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL BYTE reg_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BOOL reg_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? TRUE : FALSE;
}

INTERNAL INT reg_hex_digit(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (INT)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (INT)(c - (BYTE)'a' + 10u);
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (INT)(c - (BYTE)'A' + 10u);
    }
    return -1;
}

INTERNAL BYTE reg_hex_char(DWORD nibble) {
    static const BYTE k_hex[16] = {
        '0','1','2','3','4','5','6','7',
        '8','9','a','b','c','d','e','f'
    };
    return k_hex[nibble & 0xFu];
}

INTERNAL BOOL reg_eq_ascii_ci(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= a_len) {
            return FALSE;
        }
        if (reg_tolower(a[i]) != reg_tolower((BYTE)lit[i])) {
            return FALSE;
        }
        ++i;
    }
    return (i == a_len) ? TRUE : FALSE;
}

INTERNAL BOOL reg_eq_ascii_exact(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= a_len || a[i] != (BYTE)lit[i]) {
            return FALSE;
        }
        ++i;
    }
    return (i == a_len) ? TRUE : FALSE;
}

INTERNAL DWORD reg_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        ++n;
    }
    return n;
}

/* ---- UTF-8 / UTF-16LE transcoding helpers ---- */

INTERNAL DWORD reg_utf8_encode_cp(DWORD cp, BYTE *out, DWORD avail) {
    if (cp <= 0x7Fu) {
        if (avail < 1u) {
            return 0u;
        }
        out[0] = (BYTE)cp;
        return 1u;
    }
    if (cp <= 0x7FFu) {
        if (avail < 2u) {
            return 0u;
        }
        out[0] = (BYTE)(0xC0u | (cp >> 6));
        out[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 2u;
    }
    if (cp <= 0xFFFFu) {
        if (avail < 3u) {
            return 0u;
        }
        out[0] = (BYTE)(0xE0u | (cp >> 12));
        out[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 3u;
    }
    if (cp <= 0x10FFFFu) {
        if (avail < 4u) {
            return 0u;
        }
        out[0] = (BYTE)(0xF0u | (cp >> 18));
        out[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[3] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 4u;
    }
    return 0u;
}

INTERNAL DWORD reg_utf8_decode_cp(const BYTE *src, DWORD len, DWORD *pos, DWORD *out_cp) {
    DWORD i = *pos;
    BYTE b0;
    if (i >= len) {
        return 0u;
    }
    b0 = src[i];
    if (b0 < 0x80u) {
        *out_cp = (DWORD)b0;
        *pos = i + 1u;
        return 1u;
    }
    if ((b0 & 0xE0u) == 0xC0u && i + 1u < len) {
        BYTE b1 = src[i + 1u];
        if ((b1 & 0xC0u) == 0x80u) {
            *out_cp = (((DWORD)(b0 & 0x1Fu)) << 6) | (DWORD)(b1 & 0x3Fu);
            *pos = i + 2u;
            return 2u;
        }
    } else if ((b0 & 0xF0u) == 0xE0u && i + 2u < len) {
        BYTE b1 = src[i + 1u];
        BYTE b2 = src[i + 2u];
        if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u) {
            *out_cp = (((DWORD)(b0 & 0x0Fu)) << 12) |
                      (((DWORD)(b1 & 0x3Fu)) << 6) |
                      (DWORD)(b2 & 0x3Fu);
            *pos = i + 3u;
            return 3u;
        }
    } else if ((b0 & 0xF8u) == 0xF0u && i + 3u < len) {
        BYTE b1 = src[i + 1u];
        BYTE b2 = src[i + 2u];
        BYTE b3 = src[i + 3u];
        if ((b1 & 0xC0u) == 0x80u && (b2 & 0xC0u) == 0x80u && (b3 & 0xC0u) == 0x80u) {
            *out_cp = (((DWORD)(b0 & 0x07u)) << 18) |
                      (((DWORD)(b1 & 0x3Fu)) << 12) |
                      (((DWORD)(b2 & 0x3Fu)) << 6) |
                      (DWORD)(b3 & 0x3Fu);
            *pos = i + 4u;
            return 4u;
        }
    }
    /* Invalid sequence: emit replacement byte as U+FFFD */
    *out_cp = 0xFFFDu;
    *pos = i + 1u;
    return 1u;
}

INTERNAL DWORD reg_utf16_to_utf8(const BYTE *src, DWORD len, BOOL big_endian,
                                 BYTE *dst, DWORD dst_cap) {
    DWORD i = 0u;
    DWORD out = 0u;
    while (i + 1u < len) {
        WORD u0;
        DWORD cp;
        if (big_endian) {
            u0 = (WORD)(((WORD)src[i] << 8) | (WORD)src[i + 1u]);
        } else {
            u0 = (WORD)((WORD)src[i] | ((WORD)src[i + 1u] << 8));
        }
        i += 2u;
        cp = (DWORD)u0;
        if (u0 >= 0xD800u && u0 <= 0xDBFFu && i + 1u < len) {
            WORD u1;
            if (big_endian) {
                u1 = (WORD)(((WORD)src[i] << 8) | (WORD)src[i + 1u]);
            } else {
                u1 = (WORD)((WORD)src[i] | ((WORD)src[i + 1u] << 8));
            }
            if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
                i += 2u;
                cp = 0x10000u + ((((DWORD)(u0 - 0xD800u)) << 10) | (DWORD)(u1 - 0xDC00u));
            }
        }
        {
            DWORD w = reg_utf8_encode_cp(cp, dst + out, dst_cap - out);
            if (w == 0u) {
                break;
            }
            out += w;
        }
    }
    return out;
}

INTERNAL DWORD reg_utf8_to_utf16le(const BYTE *src, DWORD len, BYTE *dst, DWORD dst_cap) {
    DWORD pos = 0u;
    DWORD out = 0u;
    while (pos < len) {
        DWORD cp = 0u;
        if (reg_utf8_decode_cp(src, len, &pos, &cp) == 0u) {
            break;
        }
        if (cp <= 0xFFFFu) {
            if (out + 2u > dst_cap) {
                return REG_SRC_ARENA_SIZE + 1u; /* overflow sentinel */
            }
            dst[out] = (BYTE)(cp & 0xFFu);
            dst[out + 1u] = (BYTE)((cp >> 8) & 0xFFu);
            out += 2u;
        } else if (cp <= 0x10FFFFu) {
            DWORD v = cp - 0x10000u;
            WORD hi = (WORD)(0xD800u | (v >> 10));
            WORD lo = (WORD)(0xDC00u | (v & 0x3FFu));
            if (out + 4u > dst_cap) {
                return REG_SRC_ARENA_SIZE + 1u;
            }
            dst[out] = (BYTE)(hi & 0xFFu);
            dst[out + 1u] = (BYTE)((hi >> 8) & 0xFFu);
            dst[out + 2u] = (BYTE)(lo & 0xFFu);
            dst[out + 3u] = (BYTE)((lo >> 8) & 0xFFu);
            out += 4u;
        }
    }
    return out;
}

/* ---- Arena allocators ---- */

INTERNAL BOOL reg_text_alloc(const BYTE *src, DWORD len, DWORD *out_off) {
    if (len > REG_TEXT_ARENA_SIZE - g_text_used) {
        return FALSE;
    }
    *out_off = g_text_used;
    if (len > 0u && src != NULL) {
        reg_copy(g_text_arena + g_text_used, src, len);
    }
    g_text_used += len;
    return TRUE;
}

INTERNAL BOOL reg_data_alloc(const BYTE *src, DWORD len, DWORD *out_off) {
    if (len > REG_DATA_ARENA_SIZE - g_data_used) {
        return FALSE;
    }
    *out_off = g_data_used;
    if (len > 0u && src != NULL) {
        reg_copy(g_data_arena + g_data_used, src, len);
    }
    g_data_used += len;
    return TRUE;
}

INTERNAL void reg_record_error(DWORD line_no) {
    if (g_error_count == 0u) {
        g_first_error_line = line_no;
    }
    g_error_count += 1u;
}

/* ---- Hive classifier ---- */

WASM_EXPORT DWORD reg_classify_hive(const BYTE *key_ptr, DWORD key_len) {
    DWORD i = 0u;
    DWORD prefix_len;
    if (key_ptr == NULL || key_len == 0u) {
        return REG_HIVE_UNKNOWN;
    }
    while (i < key_len && reg_is_ws(key_ptr[i])) {
        ++i;
    }
    key_ptr += i;
    key_len -= i;
    prefix_len = 0u;
    while (prefix_len < key_len && key_ptr[prefix_len] != (BYTE)'\\') {
        ++prefix_len;
    }
    if (reg_eq_ascii_ci(key_ptr, prefix_len, "HKEY_CLASSES_ROOT") ||
        reg_eq_ascii_ci(key_ptr, prefix_len, "HKCR")) {
        return REG_HIVE_HKCR;
    }
    if (reg_eq_ascii_ci(key_ptr, prefix_len, "HKEY_CURRENT_USER") ||
        reg_eq_ascii_ci(key_ptr, prefix_len, "HKCU")) {
        return REG_HIVE_HKCU;
    }
    if (reg_eq_ascii_ci(key_ptr, prefix_len, "HKEY_LOCAL_MACHINE") ||
        reg_eq_ascii_ci(key_ptr, prefix_len, "HKLM")) {
        return REG_HIVE_HKLM;
    }
    if (reg_eq_ascii_ci(key_ptr, prefix_len, "HKEY_USERS") ||
        reg_eq_ascii_ci(key_ptr, prefix_len, "HKU")) {
        return REG_HIVE_HKU;
    }
    if (reg_eq_ascii_ci(key_ptr, prefix_len, "HKEY_CURRENT_CONFIG") ||
        reg_eq_ascii_ci(key_ptr, prefix_len, "HKCC")) {
        return REG_HIVE_HKCC;
    }
    return REG_HIVE_UNKNOWN;
}

/* ---- Encoding and header detection ---- */

INTERNAL DWORD reg_detect_encoding(const BYTE *buf, DWORD len, DWORD *bom_len) {
    if (len >= 2u && buf[0] == 0xFFu && buf[1] == 0xFEu) {
        *bom_len = 2u;
        return REG_ENC_UTF16LE;
    }
    if (len >= 2u && buf[0] == 0xFEu && buf[1] == 0xFFu) {
        *bom_len = 2u;
        return REG_ENC_UTF16BE;
    }
    if (len >= 3u && buf[0] == 0xEFu && buf[1] == 0xBBu && buf[2] == 0xBFu) {
        *bom_len = 3u;
        return REG_ENC_UTF8_BOM;
    }
    *bom_len = 0u;
    return REG_ENC_ANSI_UTF8;
}

INTERNAL DWORD reg_detect_header_line(const BYTE *line, DWORD len) {
    DWORD start = 0u;
    DWORD end = len;
    while (start < end && reg_is_ws(line[start])) {
        ++start;
    }
    while (end > start && reg_is_ws(line[end - 1u])) {
        --end;
    }
    if (reg_eq_ascii_exact(line + start, end - start, "REGEDIT4")) {
        return REG_VER_4;
    }
    if (reg_eq_ascii_exact(line + start, end - start, "Windows Registry Editor Version 5.00")) {
        return REG_VER_5;
    }
    return REG_VER_NONE;
}

/* Exported standalone header detector:
 * returns version (4, 5, or 0) and writes detected encoding if out_encoding != NULL.
 */
WASM_EXPORT DWORD reg_detect_header(const BYTE *buf, DWORD len, DWORD *out_encoding) {
    DWORD bom_len = 0u;
    DWORD enc;
    const BYTE *text;
    DWORD text_len;
    DWORD pos = 0u;
    DWORD line_start;
    DWORD line_end;
    if (buf == NULL || len == 0u) {
        if (out_encoding != NULL) {
            *out_encoding = REG_ENC_ANSI_UTF8;
        }
        return REG_VER_NONE;
    }
    enc = reg_detect_encoding(buf, len, &bom_len);
    if (out_encoding != NULL) {
        *out_encoding = enc;
    }
    if (enc == REG_ENC_UTF16LE || enc == REG_ENC_UTF16BE) {
        BYTE tmp[128];
        DWORD sample = len - bom_len;
        if (sample > 256u) {
            sample = 256u;
        }
        text_len = reg_utf16_to_utf8(buf + bom_len, sample,
                                     (enc == REG_ENC_UTF16BE) ? TRUE : FALSE,
                                     tmp, (DWORD)sizeof(tmp));
        text = tmp;
    } else {
        text = buf + bom_len;
        text_len = len - bom_len;
    }
    /* Find first non-empty line */
    while (pos < text_len) {
        line_start = pos;
        while (pos < text_len && text[pos] != (BYTE)'\n' && text[pos] != (BYTE)'\r') {
            ++pos;
        }
        line_end = pos;
        if (pos < text_len && text[pos] == (BYTE)'\r') {
            ++pos;
            if (pos < text_len && text[pos] == (BYTE)'\n') {
                ++pos;
            }
        } else if (pos < text_len && text[pos] == (BYTE)'\n') {
            ++pos;
        }
        /* Skip blank lines */
        {
            DWORD s = line_start;
            while (s < line_end && reg_is_ws(text[s])) {
                ++s;
            }
            if (s < line_end) {
                return reg_detect_header_line(text + line_start, line_end - line_start);
            }
        }
    }
    return REG_VER_NONE;
}

/* ---- Reset ---- */

WASM_EXPORT void reg_reset(void) {
    g_src_len = 0u;
    g_text_used = 0u;
    g_data_used = 0u;
    g_section_count = 0u;
    g_value_count = 0u;
    g_comment_count = 0u;
    g_version = REG_VER_NONE;
    g_encoding = REG_ENC_ANSI_UTF8;
    g_error_count = 0u;
    g_first_error_line = 0u;
    g_last_status = REG_OK;
}

/* ---- Quoted string unescape helper ---- */

INTERNAL BOOL reg_parse_quoted(const BYTE *line, DWORD len, DWORD start_pos,
                               DWORD *out_end_pos, BYTE *dst, DWORD dst_cap,
                               DWORD *out_len) {
    DWORD i = start_pos;
    DWORD w = 0u;
    if (i >= len || line[i] != (BYTE)'"') {
        return FALSE;
    }
    ++i;
    while (i < len) {
        BYTE c = line[i];
        if (c == (BYTE)'\\') {
            if (i + 1u >= len) {
                return FALSE;
            }
            ++i;
            c = line[i];
            if (c == (BYTE)'n') {
                c = (BYTE)'\n';
            } else if (c == (BYTE)'r') {
                c = (BYTE)'\r';
            } else if (c == (BYTE)'t') {
                c = (BYTE)'\t';
            }
            if (w >= dst_cap) {
                return FALSE;
            }
            dst[w++] = c;
            ++i;
        } else if (c == (BYTE)'"') {
            *out_end_pos = i + 1u;
            *out_len = w;
            return TRUE;
        } else {
            if (w >= dst_cap) {
                return FALSE;
            }
            dst[w++] = c;
            ++i;
        }
    }
    return FALSE;
}

/* ---- Line reader over g_src_arena ---- */

INTERNAL BOOL reg_next_line(DWORD *io_pos, DWORD *io_line_no,
                            DWORD *out_start, DWORD *out_end) {
    DWORD pos = *io_pos;
    DWORD start;
    DWORD end;
    if (pos >= g_src_len) {
        return FALSE;
    }
    start = pos;
    while (pos < g_src_len && g_src_arena[pos] != (BYTE)'\n' && g_src_arena[pos] != (BYTE)'\r') {
        ++pos;
    }
    end = pos;
    if (pos < g_src_len && g_src_arena[pos] == (BYTE)'\r') {
        ++pos;
        if (pos < g_src_len && g_src_arena[pos] == (BYTE)'\n') {
            ++pos;
        }
    } else if (pos < g_src_len && g_src_arena[pos] == (BYTE)'\n') {
        ++pos;
    }
    *io_pos = pos;
    *io_line_no += 1u;
    *out_start = start;
    *out_end = end;
    return TRUE;
}

/* ---- Hex byte parser with multiline backslash continuation ---- */

INTERNAL BOOL reg_parse_hex_bytes(const BYTE *first_slice, DWORD first_len,
                                  DWORD *io_pos, DWORD *io_line_no,
                                  DWORD *out_data_off, DWORD *out_data_len) {
    DWORD start_off = g_data_used;
    const BYTE *cur = first_slice;
    DWORD cur_len = first_len;
    BOOL cont = FALSE;

    for (;;) {
        DWORD i = 0u;
        DWORD end = cur_len;
        cont = FALSE;

        /* Trim trailing whitespace and check for trailing backslash continuation */
        while (end > 0u && reg_is_ws(cur[end - 1u])) {
            --end;
        }
        if (end > 0u && cur[end - 1u] == (BYTE)'\\') {
            cont = TRUE;
            --end;
        }

        while (i < end) {
            INT hi;
            INT lo;
            BYTE b;
            while (i < end && (reg_is_ws(cur[i]) || cur[i] == (BYTE)',')) {
                ++i;
            }
            if (i >= end) {
                break;
            }
            hi = reg_hex_digit(cur[i]);
            if (hi < 0) {
                g_data_used = start_off;
                return FALSE;
            }
            ++i;
            if (i < end && cur[i] != (BYTE)',' && !reg_is_ws(cur[i])) {
                lo = reg_hex_digit(cur[i]);
                if (lo < 0) {
                    g_data_used = start_off;
                    return FALSE;
                }
                ++i;
                b = (BYTE)(((DWORD)hi << 4) | (DWORD)lo);
            } else {
                b = (BYTE)hi;
            }
            if (g_data_used >= REG_DATA_ARENA_SIZE) {
                g_data_used = start_off;
                return FALSE;
            }
            g_data_arena[g_data_used++] = b;
        }

        if (!cont) {
            break;
        }
        {
            DWORD ls = 0u;
            DWORD le = 0u;
            if (!reg_next_line(io_pos, io_line_no, &ls, &le)) {
                break;
            }
            while (ls < le && reg_is_ws(g_src_arena[ls])) {
                ++ls;
            }
            cur = g_src_arena + ls;
            cur_len = le - ls;
        }
    }

    *out_data_off = start_off;
    *out_data_len = g_data_used - start_off;
    return TRUE;
}

/* ---- Main parser ---- */

WASM_EXPORT INT reg_parse(const BYTE *buf, DWORD len) {
    DWORD bom_len = 0u;
    DWORD pos = 0u;
    DWORD line_no = 0u;
    DWORD cur_sec = 0xFFFFFFFFu;
    BOOL header_seen = FALSE;

    reg_reset();
    if (buf == NULL || len == 0u) {
        g_last_status = REG_ERR_PARAM;
        return REG_ERR_PARAM;
    }

    g_encoding = reg_detect_encoding(buf, len, &bom_len);
    if (g_encoding == REG_ENC_UTF16LE || g_encoding == REG_ENC_UTF16BE) {
        g_src_len = reg_utf16_to_utf8(buf + bom_len, len - bom_len,
                                      (g_encoding == REG_ENC_UTF16BE) ? TRUE : FALSE,
                                      g_src_arena, REG_SRC_ARENA_SIZE);
    } else {
        DWORD copy_len = len - bom_len;
        if (copy_len > REG_SRC_ARENA_SIZE) {
            g_last_status = REG_ERR_FULL;
            return REG_ERR_FULL;
        }
        reg_copy(g_src_arena, buf + bom_len, copy_len);
        g_src_len = copy_len;
    }

    for (;;) {
        DWORD ls = 0u;
        DWORD le = 0u;
        DWORD start;
        DWORD end;
        if (!reg_next_line(&pos, &line_no, &ls, &le)) {
            break;
        }
        start = ls;
        end = le;
        while (start < end && reg_is_ws(g_src_arena[start])) {
            ++start;
        }
        while (end > start && reg_is_ws(g_src_arena[end - 1u])) {
            --end;
        }
        if (start == end) {
            continue;
        }

        /* Header line */
        if (!header_seen) {
            DWORD ver = reg_detect_header_line(g_src_arena + start, end - start);
            if (ver == REG_VER_NONE) {
                reg_record_error(line_no);
                g_last_status = REG_ERR_HEADER;
                return REG_ERR_HEADER;
            }
            g_version = ver;
            header_seen = TRUE;
            continue;
        }

        /* Comment line */
        if (g_src_arena[start] == (BYTE)';') {
            if (g_comment_count < REG_MAX_COMMENTS) {
                DWORD coff = 0u;
                DWORD clen = end - (start + 1u);
                if (reg_text_alloc(g_src_arena + start + 1u, clen, &coff)) {
                    RegComment *cm = &g_comments[g_comment_count++];
                    cm->sec_idx = cur_sec;
                    cm->text_off = coff;
                    cm->text_len = clen;
                    cm->line_no = line_no;
                }
            }
            continue;
        }

        /* Section header: [HKEY_...] or [-HKEY_...] */
        if (g_src_arena[start] == (BYTE)'[') {
            DWORD close = start + 1u;
            DWORD kstart;
            DWORD kend;
            BOOL is_del = FALSE;
            DWORD klen;
            DWORD koff = 0u;
            DWORD sub_off = 0u;
            DWORD sub_len = 0u;
            DWORD slash;
            while (close < end && g_src_arena[close] != (BYTE)']') {
                ++close;
            }
            if (close >= end) {
                reg_record_error(line_no);
                continue;
            }
            kstart = start + 1u;
            kend = close;
            while (kstart < kend && reg_is_ws(g_src_arena[kstart])) {
                ++kstart;
            }
            while (kend > kstart && reg_is_ws(g_src_arena[kend - 1u])) {
                --kend;
            }
            if (kstart < kend && g_src_arena[kstart] == (BYTE)'-') {
                is_del = TRUE;
                ++kstart;
                while (kstart < kend && reg_is_ws(g_src_arena[kstart])) {
                    ++kstart;
                }
            }
            klen = kend - kstart;
            if (klen == 0u) {
                reg_record_error(line_no);
                continue;
            }
            if (g_section_count >= REG_MAX_SECTIONS) {
                g_last_status = REG_ERR_FULL;
                return REG_ERR_FULL;
            }
            if (!reg_text_alloc(g_src_arena + kstart, klen, &koff)) {
                g_last_status = REG_ERR_FULL;
                return REG_ERR_FULL;
            }
            slash = 0u;
            while (slash < klen && g_text_arena[koff + slash] != (BYTE)'\\') {
                ++slash;
            }
            if (slash < klen) {
                sub_off = koff + slash + 1u;
                sub_len = klen - slash - 1u;
            } else {
                sub_off = koff + klen;
                sub_len = 0u;
            }
            cur_sec = g_section_count++;
            {
                RegSection *sec = &g_sections[cur_sec];
                sec->hive = reg_classify_hive(g_text_arena + koff, klen);
                sec->key_off = koff;
                sec->key_len = klen;
                sec->sub_off = sub_off;
                sec->sub_len = sub_len;
                sec->first_val = 0xFFFFFFFFu;
                sec->val_count = 0u;
                sec->line_no = line_no;
                sec->is_delete = is_del ? 1u : 0u;
            }
            continue;
        }

        /* Value assignment: @=... or "name"=... */
        if (cur_sec == 0xFFFFFFFFu) {
            reg_record_error(line_no);
            continue;
        }
        {
            BOOL is_default = FALSE;
            DWORD name_len = 0u;
            DWORD name_off = 0u;
            DWORD p = start;
            DWORD val_line_no = line_no;
            BYTE tmp_name[1024];

            if (g_src_arena[p] == (BYTE)'@') {
                is_default = TRUE;
                name_len = 0u;
                ++p;
            } else if (g_src_arena[p] == (BYTE)'"') {
                DWORD end_q = p;
                if (!reg_parse_quoted(g_src_arena, end, p, &end_q,
                                      tmp_name, (DWORD)sizeof(tmp_name), &name_len)) {
                    reg_record_error(val_line_no);
                    continue;
                }
                p = end_q;
            } else {
                reg_record_error(val_line_no);
                continue;
            }

            while (p < end && reg_is_ws(g_src_arena[p])) {
                ++p;
            }
            if (p >= end || g_src_arena[p] != (BYTE)'=') {
                reg_record_error(val_line_no);
                continue;
            }
            ++p;
            while (p < end && reg_is_ws(g_src_arena[p])) {
                ++p;
            }
            if (p >= end) {
                reg_record_error(val_line_no);
                continue;
            }

            if (g_value_count >= REG_MAX_VALUES) {
                g_last_status = REG_ERR_FULL;
                return REG_ERR_FULL;
            }
            if (!is_default && name_len > 0u) {
                if (!reg_text_alloc(tmp_name, name_len, &name_off)) {
                    g_last_status = REG_ERR_FULL;
                    return REG_ERR_FULL;
                }
            } else {
                name_off = g_text_used;
            }

            /* Dispatch RHS value syntax */
            {
                DWORD vtype = REG_NONE;
                DWORD data_off = g_data_used;
                DWORD data_len = 0u;
                DWORD dword_val = 0u;
                BOOL is_delete = FALSE;
                const BYTE *rhs = g_src_arena + p;
                DWORD rhs_len = end - p;

                if (rhs_len == 1u && rhs[0] == (BYTE)'-') {
                    is_delete = TRUE;
                    vtype = REG_DELETE_VALUE;
                } else if (rhs[0] == (BYTE)'"') {
                    /* REG_SZ */
                    DWORD end_q = p;
                    BYTE *dst = g_data_arena + g_data_used;
                    DWORD avail = REG_DATA_ARENA_SIZE - g_data_used;
                    DWORD slen = 0u;
                    if (!reg_parse_quoted(g_src_arena, end, p, &end_q, dst, avail, &slen)) {
                        reg_record_error(val_line_no);
                        continue;
                    }
                    vtype = REG_SZ;
                    data_off = g_data_used;
                    data_len = slen;
                    g_data_used += slen;
                } else if (rhs_len >= 6u &&
                           reg_eq_ascii_ci(rhs, 6u, "dword:")) {
                    DWORD i = 6u;
                    DWORD digits = 0u;
                    while (i < rhs_len && reg_is_ws(rhs[i])) {
                        ++i;
                    }
                    while (i < rhs_len && digits < 8u) {
                        INT d = reg_hex_digit(rhs[i]);
                        if (d < 0) {
                            break;
                        }
                        dword_val = (dword_val << 4) | (DWORD)d;
                        ++digits;
                        ++i;
                    }
                    if (digits == 0u || g_data_used + 4u > REG_DATA_ARENA_SIZE) {
                        reg_record_error(val_line_no);
                        continue;
                    }
                    vtype = REG_DWORD;
                    data_off = g_data_used;
                    data_len = 4u;
                    g_data_arena[g_data_used + 0u] = (BYTE)(dword_val & 0xFFu);
                    g_data_arena[g_data_used + 1u] = (BYTE)((dword_val >> 8) & 0xFFu);
                    g_data_arena[g_data_used + 2u] = (BYTE)((dword_val >> 16) & 0xFFu);
                    g_data_arena[g_data_used + 3u] = (BYTE)((dword_val >> 24) & 0xFFu);
                    g_data_used += 4u;
                } else if (rhs_len >= 4u && reg_eq_ascii_ci(rhs, 4u, "hex:")) {
                    vtype = REG_BINARY;
                    if (!reg_parse_hex_bytes(rhs + 4u, rhs_len - 4u,
                                             &pos, &line_no, &data_off, &data_len)) {
                        reg_record_error(val_line_no);
                        continue;
                    }
                } else if (rhs_len >= 6u && reg_eq_ascii_ci(rhs, 4u, "hex(")) {
                    DWORD i = 4u;
                    DWORD parsed_type = 0u;
                    DWORD tdigits = 0u;
                    while (i < rhs_len && rhs[i] != (BYTE)')') {
                        INT d = reg_hex_digit(rhs[i]);
                        if (d < 0) {
                            tdigits = 0u;
                            break;
                        }
                        parsed_type = (parsed_type << 4) | (DWORD)d;
                        ++tdigits;
                        ++i;
                    }
                    if (tdigits == 0u || i + 1u >= rhs_len ||
                        rhs[i] != (BYTE)')' || rhs[i + 1u] != (BYTE)':') {
                        reg_record_error(val_line_no);
                        continue;
                    }
                    i += 2u;
                    vtype = parsed_type;
                    if (!reg_parse_hex_bytes(rhs + i, rhs_len - i,
                                             &pos, &line_no, &data_off, &data_len)) {
                        reg_record_error(val_line_no);
                        continue;
                    }
                    if (vtype == REG_DWORD && data_len >= 4u) {
                        const BYTE *bp = g_data_arena + data_off;
                        dword_val = (DWORD)bp[0] |
                                    ((DWORD)bp[1] << 8) |
                                    ((DWORD)bp[2] << 16) |
                                    ((DWORD)bp[3] << 24);
                    }
                } else {
                    reg_record_error(val_line_no);
                    continue;
                }

                {
                    DWORD vidx = g_value_count++;
                    RegValue *rv = &g_values[vidx];
                    RegSection *sec = &g_sections[cur_sec];
                    rv->sec_idx = cur_sec;
                    rv->type = vtype;
                    rv->name_off = name_off;
                    rv->name_len = name_len;
                    rv->data_off = data_off;
                    rv->data_len = data_len;
                    rv->dword_val = dword_val;
                    rv->line_no = val_line_no;
                    rv->is_default = is_default ? 1u : 0u;
                    rv->is_delete = is_delete ? 1u : 0u;
                    if (sec->first_val == 0xFFFFFFFFu) {
                        sec->first_val = vidx;
                    }
                    sec->val_count += 1u;
                }
            }
        }
    }

    if (!header_seen) {
        g_last_status = REG_ERR_HEADER;
        return REG_ERR_HEADER;
    }
    g_last_status = REG_OK;
    return REG_OK;
}

/* ---- Builder API for constructing .reg documents programmatically ---- */

WASM_EXPORT void reg_builder_reset(DWORD version) {
    reg_reset();
    g_version = (version == REG_VER_4) ? REG_VER_4 : REG_VER_5;
    g_encoding = (g_version == REG_VER_4) ? REG_ENC_ANSI_UTF8 : REG_ENC_UTF16LE;
}

WASM_EXPORT INT reg_add_comment(const BYTE *text, DWORD len) {
    DWORD coff = 0u;
    RegComment *cm;
    if (g_comment_count >= REG_MAX_COMMENTS) {
        return REG_ERR_FULL;
    }
    if (len > 0u && text == NULL) {
        return REG_ERR_PARAM;
    }
    if (!reg_text_alloc(text, len, &coff)) {
        return REG_ERR_FULL;
    }
    cm = &g_comments[g_comment_count++];
    cm->sec_idx = (g_section_count > 0u) ? (g_section_count - 1u) : 0xFFFFFFFFu;
    cm->text_off = coff;
    cm->text_len = len;
    cm->line_no = 0u;
    return (INT)(g_comment_count - 1u);
}

WASM_EXPORT INT reg_add_section(const BYTE *key_path, DWORD key_len, DWORD is_delete) {
    DWORD koff = 0u;
    DWORD slash = 0u;
    DWORD idx;
    RegSection *sec;
    if (key_path == NULL || key_len == 0u) {
        return REG_ERR_PARAM;
    }
    if (g_section_count >= REG_MAX_SECTIONS) {
        return REG_ERR_FULL;
    }
    if (!reg_text_alloc(key_path, key_len, &koff)) {
        return REG_ERR_FULL;
    }
    while (slash < key_len && g_text_arena[koff + slash] != (BYTE)'\\') {
        ++slash;
    }
    idx = g_section_count++;
    sec = &g_sections[idx];
    sec->hive = reg_classify_hive(g_text_arena + koff, key_len);
    sec->key_off = koff;
    sec->key_len = key_len;
    if (slash < key_len) {
        sec->sub_off = koff + slash + 1u;
        sec->sub_len = key_len - slash - 1u;
    } else {
        sec->sub_off = koff + key_len;
        sec->sub_len = 0u;
    }
    sec->first_val = 0xFFFFFFFFu;
    sec->val_count = 0u;
    sec->line_no = 0u;
    sec->is_delete = is_delete ? 1u : 0u;
    return (INT)idx;
}

INTERNAL INT reg_add_value_raw(DWORD sec_idx, const BYTE *name, DWORD name_len,
                               DWORD is_default, DWORD type,
                               const BYTE *data, DWORD data_len,
                               DWORD dword_val, DWORD is_delete) {
    DWORD noff = g_text_used;
    DWORD doff = g_data_used;
    DWORD vidx;
    RegValue *rv;
    RegSection *sec;

    if (sec_idx >= g_section_count) {
        return REG_ERR_PARAM;
    }
    if (g_value_count >= REG_MAX_VALUES) {
        return REG_ERR_FULL;
    }
    if (!is_default && name_len > 0u) {
        if (name == NULL || !reg_text_alloc(name, name_len, &noff)) {
            return REG_ERR_FULL;
        }
    }
    if (data_len > 0u) {
        if (data == NULL || !reg_data_alloc(data, data_len, &doff)) {
            return REG_ERR_FULL;
        }
    }
    vidx = g_value_count++;
    rv = &g_values[vidx];
    rv->sec_idx = sec_idx;
    rv->type = type;
    rv->name_off = noff;
    rv->name_len = is_default ? 0u : name_len;
    rv->data_off = doff;
    rv->data_len = data_len;
    rv->dword_val = dword_val;
    rv->line_no = 0u;
    rv->is_default = is_default ? 1u : 0u;
    rv->is_delete = is_delete ? 1u : 0u;

    sec = &g_sections[sec_idx];
    if (sec->first_val == 0xFFFFFFFFu) {
        sec->first_val = vidx;
    }
    sec->val_count += 1u;
    return (INT)vidx;
}

WASM_EXPORT INT reg_add_sz(DWORD sec_idx, const BYTE *name, DWORD name_len,
                           DWORD is_default, const BYTE *val, DWORD val_len) {
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_SZ, val, val_len, 0u, 0u);
}

WASM_EXPORT INT reg_add_dword(DWORD sec_idx, const BYTE *name, DWORD name_len,
                              DWORD is_default, DWORD value) {
    BYTE b[4];
    b[0] = (BYTE)(value & 0xFFu);
    b[1] = (BYTE)((value >> 8) & 0xFFu);
    b[2] = (BYTE)((value >> 16) & 0xFFu);
    b[3] = (BYTE)((value >> 24) & 0xFFu);
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_DWORD, b, 4u, value, 0u);
}

WASM_EXPORT INT reg_add_qword(DWORD sec_idx, const BYTE *name, DWORD name_len,
                              DWORD is_default, DWORD lo, DWORD hi) {
    BYTE b[8];
    b[0] = (BYTE)(lo & 0xFFu);
    b[1] = (BYTE)((lo >> 8) & 0xFFu);
    b[2] = (BYTE)((lo >> 16) & 0xFFu);
    b[3] = (BYTE)((lo >> 24) & 0xFFu);
    b[4] = (BYTE)(hi & 0xFFu);
    b[5] = (BYTE)((hi >> 8) & 0xFFu);
    b[6] = (BYTE)((hi >> 16) & 0xFFu);
    b[7] = (BYTE)((hi >> 24) & 0xFFu);
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_QWORD, b, 8u, lo, 0u);
}

WASM_EXPORT INT reg_add_hex(DWORD sec_idx, const BYTE *name, DWORD name_len,
                            DWORD is_default, DWORD type,
                            const BYTE *bytes, DWORD byte_len) {
    DWORD dw = 0u;
    if (type == REG_DWORD && byte_len >= 4u && bytes != NULL) {
        dw = (DWORD)bytes[0] | ((DWORD)bytes[1] << 8) |
             ((DWORD)bytes[2] << 16) | ((DWORD)bytes[3] << 24);
    }
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             type, bytes, byte_len, dw, 0u);
}

WASM_EXPORT INT reg_add_expand_sz_utf8(DWORD sec_idx, const BYTE *name, DWORD name_len,
                                       DWORD is_default, const BYTE *val, DWORD val_len) {
    DWORD encoded_len = 0u;
    if (g_version == REG_VER_4) {
        if (val_len + 1u > REG_SCRATCH_SIZE) {
            return REG_ERR_FULL;
        }
        if (val_len > 0u && val != NULL) {
            reg_copy(g_scratch, val, val_len);
        }
        g_scratch[val_len] = 0u;
        encoded_len = val_len + 1u;
    } else {
        encoded_len = reg_utf8_to_utf16le(val, val_len, g_scratch, REG_SCRATCH_SIZE - 2u);
        if (encoded_len > REG_SCRATCH_SIZE - 2u) {
            return REG_ERR_FULL;
        }
        g_scratch[encoded_len++] = 0u;
        g_scratch[encoded_len++] = 0u;
    }
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_EXPAND_SZ, g_scratch, encoded_len, 0u, 0u);
}

/* Input `multi` is NUL-separated strings terminated by double-NUL (or multi_len). */
WASM_EXPORT INT reg_add_multi_sz_utf8(DWORD sec_idx, const BYTE *name, DWORD name_len,
                                      DWORD is_default, const BYTE *multi, DWORD multi_len) {
    DWORD encoded_len = 0u;
    if (g_version == REG_VER_4) {
        if (multi_len + 2u > REG_SCRATCH_SIZE) {
            return REG_ERR_FULL;
        }
        if (multi_len > 0u && multi != NULL) {
            reg_copy(g_scratch, multi, multi_len);
        }
        encoded_len = multi_len;
        if (encoded_len == 0u || g_scratch[encoded_len - 1u] != 0u) {
            g_scratch[encoded_len++] = 0u;
        }
        if (encoded_len < 2u || g_scratch[encoded_len - 2u] != 0u) {
            g_scratch[encoded_len++] = 0u;
        }
    } else {
        encoded_len = reg_utf8_to_utf16le(multi, multi_len, g_scratch, REG_SCRATCH_SIZE - 4u);
        if (encoded_len > REG_SCRATCH_SIZE - 4u) {
            return REG_ERR_FULL;
        }
        if (encoded_len < 2u || g_scratch[encoded_len - 1u] != 0u || g_scratch[encoded_len - 2u] != 0u) {
            g_scratch[encoded_len++] = 0u;
            g_scratch[encoded_len++] = 0u;
        }
        if (encoded_len < 4u || g_scratch[encoded_len - 3u] != 0u || g_scratch[encoded_len - 4u] != 0u) {
            g_scratch[encoded_len++] = 0u;
            g_scratch[encoded_len++] = 0u;
        }
    }
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_MULTI_SZ, g_scratch, encoded_len, 0u, 0u);
}

WASM_EXPORT INT reg_add_delete_value(DWORD sec_idx, const BYTE *name, DWORD name_len,
                                     DWORD is_default) {
    return reg_add_value_raw(sec_idx, name, name_len, is_default,
                             REG_DELETE_VALUE, NULL, 0u, 0u, 1u);
}

/* ---- Serializer helpers ---- */

typedef struct {
    BYTE *buf;
    DWORD cap;
    DWORD len;
    BOOL  overflow;
} RegWriter;

INTERNAL void rw_putc(RegWriter *w, BYTE c) {
    if (w->len < w->cap) {
        w->buf[w->len] = c;
    } else {
        w->overflow = TRUE;
    }
    w->len += 1u;
}

INTERNAL void rw_puts(RegWriter *w, const BYTE *s, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; ++i) {
        rw_putc(w, s[i]);
    }
}

INTERNAL void rw_cstr(RegWriter *w, const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        rw_putc(w, (BYTE)s[i]);
        ++i;
    }
}

INTERNAL void rw_crlf(RegWriter *w) {
    rw_putc(w, (BYTE)'\r');
    rw_putc(w, (BYTE)'\n');
}

INTERNAL void rw_quoted(RegWriter *w, const BYTE *s, DWORD n) {
    DWORD i;
    rw_putc(w, (BYTE)'"');
    for (i = 0u; i < n; ++i) {
        BYTE c = s[i];
        if (c == (BYTE)'"' || c == (BYTE)'\\') {
            rw_putc(w, (BYTE)'\\');
            rw_putc(w, c);
        } else if (c == (BYTE)'\r') {
            rw_putc(w, (BYTE)'\\');
            rw_putc(w, (BYTE)'r');
        } else if (c == (BYTE)'\n') {
            rw_putc(w, (BYTE)'\\');
            rw_putc(w, (BYTE)'n');
        } else if (c == (BYTE)'\t') {
            rw_putc(w, (BYTE)'\\');
            rw_putc(w, (BYTE)'t');
        } else {
            rw_putc(w, c);
        }
    }
    rw_putc(w, (BYTE)'"');
}

INTERNAL void rw_hex_u32_fixed8(RegWriter *w, DWORD v) {
    INT shift;
    for (shift = 28; shift >= 0; shift -= 4) {
        rw_putc(w, reg_hex_char((v >> (DWORD)shift) & 0xFu));
    }
}

INTERNAL void rw_hex_type_id(RegWriter *w, DWORD type) {
    BYTE tmp[8];
    DWORD n = 0u;
    DWORD v = type;
    if (v == 0u) {
        rw_putc(w, (BYTE)'0');
        return;
    }
    while (v != 0u && n < 8u) {
        tmp[n++] = reg_hex_char(v & 0xFu);
        v >>= 4;
    }
    while (n > 0u) {
        rw_putc(w, tmp[--n]);
    }
}

INTERNAL void rw_hex_bytes_wrapped(RegWriter *w, const BYTE *data, DWORD len, DWORD start_col) {
    DWORD i;
    DWORD col = start_col;
    for (i = 0u; i < len; ++i) {
        if (i > 0u) {
            rw_putc(w, (BYTE)',');
            col += 1u;
            if (col + 2u > REG_HEX_WRAP_COL) {
                rw_putc(w, (BYTE)'\\');
                rw_crlf(w);
                rw_cstr(w, "  ");
                col = 2u;
            }
        }
        rw_putc(w, reg_hex_char((DWORD)(data[i] >> 4)));
        rw_putc(w, reg_hex_char((DWORD)(data[i] & 0xFu)));
        col += 2u;
    }
}

/* Serialize parsed or built store to UTF-8/ASCII .reg format.
 * Returns total byte length required (may exceed out_cap if truncated).
 */
WASM_EXPORT INT reg_serialize_utf8(DWORD version, BYTE *out_buf, DWORD out_cap) {
    RegWriter w;
    DWORD ver = (version == REG_VER_4 || version == REG_VER_5)
                ? version
                : ((g_version == REG_VER_4) ? REG_VER_4 : REG_VER_5);
    DWORD s;
    DWORD c;
    w.buf = out_buf;
    w.cap = (out_buf != NULL) ? out_cap : 0u;
    w.len = 0u;
    w.overflow = FALSE;

    if (ver == REG_VER_4) {
        rw_cstr(&w, "REGEDIT4");
    } else {
        rw_cstr(&w, "Windows Registry Editor Version 5.00");
    }
    rw_crlf(&w);

    /* Header comments */
    for (c = 0u; c < g_comment_count; ++c) {
        if (g_comments[c].sec_idx == 0xFFFFFFFFu) {
            rw_putc(&w, (BYTE)';');
            rw_puts(&w, g_text_arena + g_comments[c].text_off, g_comments[c].text_len);
            rw_crlf(&w);
        }
    }

    for (s = 0u; s < g_section_count; ++s) {
        const RegSection *sec = &g_sections[s];
        DWORD v;
        rw_crlf(&w);
        rw_putc(&w, (BYTE)'[');
        if (sec->is_delete) {
            rw_putc(&w, (BYTE)'-');
        }
        rw_puts(&w, g_text_arena + sec->key_off, sec->key_len);
        rw_putc(&w, (BYTE)']');
        rw_crlf(&w);

        for (v = 0u; v < g_value_count; ++v) {
            const RegValue *rv = &g_values[v];
            DWORD line_start;
            if (rv->sec_idx != s) {
                continue;
            }
            line_start = w.len;
            if (rv->is_default) {
                rw_putc(&w, (BYTE)'@');
            } else {
                rw_quoted(&w, g_text_arena + rv->name_off, rv->name_len);
            }
            rw_putc(&w, (BYTE)'=');

            if (rv->is_delete || rv->type == REG_DELETE_VALUE) {
                rw_putc(&w, (BYTE)'-');
            } else if (rv->type == REG_SZ) {
                rw_quoted(&w, g_data_arena + rv->data_off, rv->data_len);
            } else if (rv->type == REG_DWORD) {
                rw_cstr(&w, "dword:");
                rw_hex_u32_fixed8(&w, rv->dword_val);
            } else if (rv->type == REG_BINARY) {
                rw_cstr(&w, "hex:");
                rw_hex_bytes_wrapped(&w, g_data_arena + rv->data_off,
                                     rv->data_len, w.len - line_start);
            } else {
                rw_cstr(&w, "hex(");
                rw_hex_type_id(&w, rv->type);
                rw_cstr(&w, "):");
                rw_hex_bytes_wrapped(&w, g_data_arena + rv->data_off,
                                     rv->data_len, w.len - line_start);
            }
            rw_crlf(&w);
        }

        for (c = 0u; c < g_comment_count; ++c) {
            if (g_comments[c].sec_idx == s) {
                rw_putc(&w, (BYTE)';');
                rw_puts(&w, g_text_arena + g_comments[c].text_off, g_comments[c].text_len);
                rw_crlf(&w);
            }
        }
    }

    rw_crlf(&w);
    if (w.overflow) {
        return REG_ERR_BUF_SMALL;
    }
    return (INT)w.len;
}

/* Serialize parsed or built store to UTF-16LE with BOM (Windows regedit.exe format). */
WASM_EXPORT INT reg_serialize_utf16le(DWORD version, BYTE *out_buf, DWORD out_cap) {
    INT utf8_len = reg_serialize_utf8(version, g_ser_tmp, REG_SCRATCH_SIZE);
    DWORD enc_len;
    if (utf8_len < 0) {
        return utf8_len;
    }
    if (out_buf == NULL || out_cap < 2u) {
        return REG_ERR_BUF_SMALL;
    }
    out_buf[0] = 0xFFu;
    out_buf[1] = 0xFEu;
    enc_len = reg_utf8_to_utf16le(g_ser_tmp, (DWORD)utf8_len, out_buf + 2u, out_cap - 2u);
    if (enc_len > out_cap - 2u) {
        return REG_ERR_BUF_SMALL;
    }
    return (INT)(enc_len + 2u);
}

/* ---- Query and accessor exports ---- */

WASM_EXPORT BYTE *reg_scratch_ptr(void) { return g_scratch; }
WASM_EXPORT DWORD reg_scratch_size(void) { return REG_SCRATCH_SIZE; }
WASM_EXPORT BYTE *reg_text_arena_ptr(void) { return g_text_arena; }
WASM_EXPORT BYTE *reg_data_arena_ptr(void) { return g_data_arena; }

WASM_EXPORT DWORD reg_get_version(void) { return g_version; }
WASM_EXPORT DWORD reg_get_encoding(void) { return g_encoding; }
WASM_EXPORT DWORD reg_get_section_count(void) { return g_section_count; }
WASM_EXPORT DWORD reg_get_value_count(void) { return g_value_count; }
WASM_EXPORT DWORD reg_get_comment_count(void) { return g_comment_count; }
WASM_EXPORT DWORD reg_get_error_count(void) { return g_error_count; }
WASM_EXPORT DWORD reg_get_first_error_line(void) { return g_first_error_line; }
WASM_EXPORT INT   reg_get_last_status(void) { return g_last_status; }

WASM_EXPORT DWORD reg_section_get_hive(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return REG_HIVE_UNKNOWN; }
    return g_sections[sec_idx].hive;
}

WASM_EXPORT DWORD reg_section_is_delete(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return (DWORD)g_sections[sec_idx].is_delete;
}

WASM_EXPORT DWORD reg_section_get_key_off(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].key_off;
}

WASM_EXPORT DWORD reg_section_get_key_len(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].key_len;
}

WASM_EXPORT DWORD reg_section_get_subkey_off(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].sub_off;
}

WASM_EXPORT DWORD reg_section_get_subkey_len(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].sub_len;
}

WASM_EXPORT DWORD reg_section_get_value_count(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].val_count;
}

WASM_EXPORT DWORD reg_section_get_line_no(DWORD sec_idx) {
    if (sec_idx >= g_section_count) { return 0u; }
    return g_sections[sec_idx].line_no;
}

WASM_EXPORT DWORD reg_value_get_section(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0xFFFFFFFFu; }
    return g_values[val_idx].sec_idx;
}

WASM_EXPORT DWORD reg_value_get_type(DWORD val_idx) {
    if (val_idx >= g_value_count) { return REG_NONE; }
    return g_values[val_idx].type;
}

WASM_EXPORT DWORD reg_value_is_default(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return (DWORD)g_values[val_idx].is_default;
}

WASM_EXPORT DWORD reg_value_is_delete(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return (DWORD)g_values[val_idx].is_delete;
}

WASM_EXPORT DWORD reg_value_get_name_off(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].name_off;
}

WASM_EXPORT DWORD reg_value_get_name_len(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].name_len;
}

WASM_EXPORT DWORD reg_value_get_data_off(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].data_off;
}

WASM_EXPORT DWORD reg_value_get_data_len(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].data_len;
}

WASM_EXPORT DWORD reg_value_get_dword(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].dword_val;
}

WASM_EXPORT DWORD reg_value_get_line_no(DWORD val_idx) {
    if (val_idx >= g_value_count) { return 0u; }
    return g_values[val_idx].line_no;
}

WASM_EXPORT DWORD reg_comment_get_text_off(DWORD idx) {
    if (idx >= g_comment_count) { return 0u; }
    return g_comments[idx].text_off;
}

WASM_EXPORT DWORD reg_comment_get_text_len(DWORD idx) {
    if (idx >= g_comment_count) { return 0u; }
    return g_comments[idx].text_len;
}

/* Decode REG_EXPAND_SZ / REG_MULTI_SZ payload bytes into UTF-8 in out_buf.
 * For Version 5.00, decodes UTF-16LE bytes; for REGEDIT4, copies single-byte text.
 */
WASM_EXPORT INT reg_value_decode_text_utf8(DWORD val_idx, BYTE *out_buf, DWORD out_cap) {
    const RegValue *rv;
    DWORD n;
    if (val_idx >= g_value_count || out_buf == NULL) {
        return REG_ERR_PARAM;
    }
    rv = &g_values[val_idx];
    if (rv->type == REG_SZ) {
        if (rv->data_len > out_cap) {
            return REG_ERR_BUF_SMALL;
        }
        if (rv->data_len > 0u) {
            reg_copy(out_buf, g_data_arena + rv->data_off, rv->data_len);
        }
        return (INT)rv->data_len;
    }
    if (g_version == REG_VER_4) {
        if (rv->data_len > out_cap) {
            return REG_ERR_BUF_SMALL;
        }
        if (rv->data_len > 0u) {
            reg_copy(out_buf, g_data_arena + rv->data_off, rv->data_len);
        }
        return (INT)rv->data_len;
    }
    n = reg_utf16_to_utf8(g_data_arena + rv->data_off, rv->data_len, FALSE, out_buf, out_cap);
    return (INT)n;
}

/* Find section index by case-insensitive full key path; returns -1 if not found. */
WASM_EXPORT INT reg_find_section(const BYTE *key_ptr, DWORD key_len) {
    DWORD s;
    if (key_ptr == NULL || key_len == 0u) {
        return REG_ERR_NOT_FOUND;
    }
    for (s = 0u; s < g_section_count; ++s) {
        const RegSection *sec = &g_sections[s];
        DWORD i;
        if (sec->key_len != key_len) {
            continue;
        }
        for (i = 0u; i < key_len; ++i) {
            if (reg_tolower(g_text_arena[sec->key_off + i]) != reg_tolower(key_ptr[i])) {
                break;
            }
        }
        if (i == key_len) {
            return (INT)s;
        }
    }
    return REG_ERR_NOT_FOUND;
}

/* Find value index inside sec_idx by name (or is_default=1 for @); -1 if not found. */
WASM_EXPORT INT reg_find_value(DWORD sec_idx, const BYTE *name_ptr, DWORD name_len,
                               DWORD is_default) {
    DWORD v;
    if (sec_idx >= g_section_count) {
        return REG_ERR_NOT_FOUND;
    }
    for (v = 0u; v < g_value_count; ++v) {
        const RegValue *rv = &g_values[v];
        DWORD i;
        if (rv->sec_idx != sec_idx) {
            continue;
        }
        if (is_default) {
            if (rv->is_default) {
                return (INT)v;
            }
            continue;
        }
        if (rv->is_default || rv->name_len != name_len) {
            continue;
        }
        for (i = 0u; i < name_len; ++i) {
            if (reg_tolower(g_text_arena[rv->name_off + i]) != reg_tolower(name_ptr[i])) {
                break;
            }
        }
        if (i == name_len) {
            return (INT)v;
        }
    }
    return REG_ERR_NOT_FOUND;
}

/* Helper to read a QWORD's low or high 32-bit word. */
WASM_EXPORT DWORD reg_value_get_qword_lo(DWORD val_idx) {
    const BYTE *bp;
    if (val_idx >= g_value_count || g_values[val_idx].data_len < 4u) {
        return 0u;
    }
    bp = g_data_arena + g_values[val_idx].data_off;
    return (DWORD)bp[0] | ((DWORD)bp[1] << 8) | ((DWORD)bp[2] << 16) | ((DWORD)bp[3] << 24);
}

WASM_EXPORT DWORD reg_value_get_qword_hi(DWORD val_idx) {
    const BYTE *bp;
    if (val_idx >= g_value_count || g_values[val_idx].data_len < 8u) {
        return 0u;
    }
    bp = g_data_arena + g_values[val_idx].data_off + 4u;
    return (DWORD)bp[0] | ((DWORD)bp[1] << 8) | ((DWORD)bp[2] << 16) | ((DWORD)bp[3] << 24);
}

/* Convenience helper returning string length of a NUL-terminated buffer. */
WASM_EXPORT DWORD reg_strlen_bytes(const BYTE *s) {
    return reg_cstr_len(s);
}
