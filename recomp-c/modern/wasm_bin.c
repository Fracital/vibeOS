/*
 * Standalone wasm32 WebAssembly Core 2.0 binary format parser and
 * section/import/export inspector.
 *
 * Specifications implemented:
 * - WebAssembly Core Specification, Release 2.0, Section 5 (Binary Format):
 *     - Section 5.1.3: Integers (unsigned u32/u64 and signed s32/s33/s64 LEB128
 *       with strict canonical byte-count and unused-bit overflow checks)
 *     - Section 5.2.4: Names (strict RFC 3629 UTF-8 byte sequence validation)
 *     - Section 5.3: Types (numtype, vectype, reftype, functype, limits,
 *       memtype, tabletype, globaltype)
 *     - Section 5.4: Constant expression skipping (for global/elem/data)
 *     - Section 5.5: All sections 0..12 (Custom, Type, Import, Function, Table,
 *       Memory, Global, Export, Start, Element, Code, Data, DataCount) with
 *       canonical ordering enforcement (DataCount(12) before Code(10))
 *     - Import/export index space accounting, duplicate export detection,
 *       start function bounds check, code/function count match,
 *       data/datacount match, and memory/table limit validation.
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports emitted (-fno-builtin).
 * - No signed char ABI parameters (uint8_t / BYTE, uint32_t, int32_t only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

/* ---- ABI version and status codes ---- */

#define WB_ABI_VERSION          0x00010000u

#define WB_OK                   0
#define WB_ERR_BOUNDS           (-1)
#define WB_ERR_MAGIC            (-2)
#define WB_ERR_VERSION          (-3)
#define WB_ERR_LEB_OVERFLOW     (-4)
#define WB_ERR_LEB_TRUNC        (-5)
#define WB_ERR_SECTION_ID       (-6)
#define WB_ERR_SECTION_ORDER    (-7)
#define WB_ERR_SECTION_DUP      (-8)
#define WB_ERR_SECTION_SIZE     (-9)
#define WB_ERR_UTF8             (-10)
#define WB_ERR_TYPE             (-11)
#define WB_ERR_KIND             (-12)
#define WB_ERR_LIMITS           (-13)
#define WB_ERR_INDEX            (-14)
#define WB_ERR_DUP_EXPORT       (-15)
#define WB_ERR_COUNT_MISMATCH   (-16)
#define WB_ERR_MUTABILITY       (-17)
#define WB_ERR_EXPR             (-18)
#define WB_ERR_CAPACITY         (-19)
#define WB_ERR_MULTI_MEM        (-20)
#define WB_ERR_ARG              (-21)
#define WB_ERR_NOT_FOUND        (-22)

/* ---- Limits and static buffer sizes ---- */

#define WB_INPUT_BUF_SIZE       262144u
#define WB_NAME_BUF_SIZE        4096u
#define WB_LEB_BUF_SIZE         32u

#define WB_MAX_SECTIONS         128u
#define WB_MAX_TYPES            512u
#define WB_MAX_IMPORTS          512u
#define WB_MAX_FUNCS            2048u
#define WB_MAX_TABLES           64u
#define WB_MAX_MEMS             16u
#define WB_MAX_GLOBALS          512u
#define WB_MAX_EXPORTS          1024u
#define WB_MAX_CODE_BODIES      2048u
#define WB_MAX_DATA_SEGS        512u
#define WB_MAX_MEM_PAGES        65536u

/* ---- Section IDs (Core 2.0 Section 5.5.2) ---- */

#define WB_SEC_CUSTOM           0u
#define WB_SEC_TYPE             1u
#define WB_SEC_IMPORT           2u
#define WB_SEC_FUNCTION         3u
#define WB_SEC_TABLE            4u
#define WB_SEC_MEMORY           5u
#define WB_SEC_GLOBAL           6u
#define WB_SEC_EXPORT           7u
#define WB_SEC_START            8u
#define WB_SEC_ELEMENT          9u
#define WB_SEC_CODE             10u
#define WB_SEC_DATA             11u
#define WB_SEC_DATACOUNT        12u

/* ---- Export / Import descriptor kinds ---- */

#define WB_KIND_FUNC            0u
#define WB_KIND_TABLE           1u
#define WB_KIND_MEM             2u
#define WB_KIND_GLOBAL          3u
#define WB_KIND_ANY             0xFFu

/* ---- Value types (Core 2.0 Section 5.3.1 - 5.3.4) ---- */

#define WB_VAL_I32              0x7Fu
#define WB_VAL_I64              0x7Eu
#define WB_VAL_F32              0x7Du
#define WB_VAL_F64              0x7Cu
#define WB_VAL_V128             0x7Bu
#define WB_VAL_FUNCREF          0x70u
#define WB_VAL_EXTERNREF        0x6Fu
#define WB_FUNCTYPE_TAG         0x60u

/* ---- Parsed record structs ---- */

typedef struct {
    uint32_t id;
    uint32_t payload_off;
    uint32_t payload_len;
    uint32_t name_off;   /* valid for custom section (id == 0) */
    uint32_t name_len;
} wb_section_t;

typedef struct {
    uint32_t param_count;
    uint32_t result_count;
    uint32_t params_off;
    uint32_t results_off;
} wb_type_t;

typedef struct {
    uint32_t mod_off;
    uint32_t mod_len;
    uint32_t name_off;
    uint32_t name_len;
    uint32_t kind;       /* WB_KIND_* */
    uint32_t type_idx;   /* func: typeidx; table: reftype; global: valtype */
    uint32_t flags;      /* table/mem: limit flags; global: mutability */
    uint32_t min_val;    /* table/mem: min */
    uint32_t max_val;    /* table/mem: max (if flags & 1) */
} wb_import_t;

typedef struct {
    uint32_t reftype;
    uint32_t flags;
    uint32_t min_val;
    uint32_t max_val;
} wb_table_t;

typedef struct {
    uint32_t flags;
    uint32_t min_val;
    uint32_t max_val;
} wb_mem_t;

typedef struct {
    uint32_t valtype;
    uint32_t mutability;
    uint32_t expr_off;
    uint32_t expr_len;
} wb_global_t;

typedef struct {
    uint32_t name_off;
    uint32_t name_len;
    uint32_t kind;
    uint32_t index;
} wb_export_t;

typedef struct {
    uint32_t size;
    uint32_t body_off;
    uint32_t local_decl_count;
    uint32_t local_total;
} wb_code_t;

typedef struct {
    uint32_t mode;       /* 0 = active mem 0, 1 = passive, 2 = active memidx */
    uint32_t mem_idx;
    uint32_t data_off;
    uint32_t data_len;
} wb_data_t;

typedef struct {
    uint32_t valid;
    uint32_t input_len;
    int32_t  last_error;
    uint32_t error_pos;

    uint32_t version;
    uint32_t section_mask;

    uint32_t section_count;
    uint32_t custom_section_count;

    uint32_t type_count;
    uint32_t import_count;
    uint32_t imported_func_count;
    uint32_t imported_table_count;
    uint32_t imported_mem_count;
    uint32_t imported_global_count;

    uint32_t func_count;      /* defined in Function section */
    uint32_t table_count;     /* defined in Table section */
    uint32_t mem_count;       /* defined in Memory section */
    uint32_t global_count;    /* defined in Global section */
    uint32_t export_count;

    uint32_t has_start;
    uint32_t start_func;

    uint32_t elem_count;

    uint32_t has_datacount;
    uint32_t datacount;

    uint32_t code_count;
    uint32_t data_count;
    uint32_t total_code_bytes;
    uint32_t total_data_bytes;
} wb_state_t;

/* ---- Static module storage (never on wasm32 stack) ---- */

static BYTE         g_input[WB_INPUT_BUF_SIZE];
static BYTE         g_query_mod[WB_NAME_BUF_SIZE];
static BYTE         g_query_name[WB_NAME_BUF_SIZE];
static BYTE         g_leb_buf[WB_LEB_BUF_SIZE];

static wb_section_t g_sections[WB_MAX_SECTIONS];
static wb_type_t    g_types[WB_MAX_TYPES];
static wb_import_t  g_imports[WB_MAX_IMPORTS];
static uint32_t     g_func_types[WB_MAX_FUNCS];
static wb_table_t   g_tables[WB_MAX_TABLES];
static wb_mem_t     g_mems[WB_MAX_MEMS];
static wb_global_t  g_globals[WB_MAX_GLOBALS];
static wb_export_t  g_exports[WB_MAX_EXPORTS];
static wb_code_t    g_code[WB_MAX_CODE_BODIES];
static wb_data_t    g_data[WB_MAX_DATA_SEGS];

static wb_state_t   g_state;
static uint32_t     g_leb_u32_out;
static int32_t      g_leb_s32_out;
static uint32_t     g_leb_u64_lo;
static uint32_t     g_leb_u64_hi;
static uint32_t     g_leb_s64_lo;
static uint32_t     g_leb_s64_hi;
static uint32_t     g_leb_consumed;

/* ---- Low-level freestanding helpers (no libc calls) ---- */

static void wb_zero_u8(BYTE *dst, uint32_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void wb_reset_state(void) {
    wb_zero_u8((BYTE *)&g_state, (uint32_t)sizeof(g_state));
}

static int32_t wb_fail(int32_t err, uint32_t pos) {
    g_state.valid = 0u;
    g_state.last_error = err;
    g_state.error_pos = pos;
    return err;
}

static int wb_bytes_eq(const BYTE *a, uint32_t a_len, const BYTE *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static uint32_t wb_read_u32_le(const BYTE *buf, uint32_t pos) {
    return (uint32_t)buf[pos]
         | ((uint32_t)buf[pos + 1u] << 8)
         | ((uint32_t)buf[pos + 2u] << 16)
         | ((uint32_t)buf[pos + 3u] << 24);
}

/* ---- Strict RFC 3629 UTF-8 validator ---- */

static int wb_validate_utf8(const BYTE *s, uint32_t len) {
    uint32_t i = 0u;
    while (i < len) {
        BYTE b0 = s[i];
        if (b0 <= 0x7Fu) {
            i++;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (i + 1u >= len) {
                return 0;
            }
            if ((s[i + 1u] & 0xC0u) != 0x80u) {
                return 0;
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            BYTE b1, b2;
            if (i + 2u >= len) {
                return 0;
            }
            b1 = s[i + 1u];
            b2 = s[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return 0;
            }
            /* Reject overlong encodings */
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return 0;
            }
            /* Reject UTF-16 surrogates U+D800..U+DFFF */
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return 0;
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            BYTE b1, b2, b3;
            if (i + 3u >= len) {
                return 0;
            }
            b1 = s[i + 1u];
            b2 = s[i + 2u];
            b3 = s[i + 3u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return 0;
            }
            /* Reject overlong encodings */
            if (b0 == 0xF0u && b1 < 0x90u) {
                return 0;
            }
            /* Reject codepoints above U+10FFFF */
            if (b0 == 0xF4u && b1 >= 0x90u) {
                return 0;
            }
            i += 4u;
        } else {
            return 0;
        }
    }
    return 1;
}

/* ---- Strict LEB128 decoders ---- */

static int32_t wb_read_u32_leb(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    uint32_t *out
) {
    uint32_t result = 0u;
    uint32_t shift = 0u;
    uint32_t count = 0u;
    uint32_t p = *pos;

    while (1) {
        BYTE b;
        if (p >= end) {
            return WB_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;
        if (count == 5u) {
            /* 5th byte of u32 may only carry bits 0..3; bit 7 must be 0 */
            if ((b & 0xF0u) != 0u) {
                return WB_ERR_LEB_OVERFLOW;
            }
            result |= ((uint32_t)(b & 0x0Fu)) << 28;
            *pos = p;
            *out = result;
            return WB_OK;
        }
        result |= ((uint32_t)(b & 0x7Fu)) << shift;
        if ((b & 0x80u) == 0u) {
            *pos = p;
            *out = result;
            return WB_OK;
        }
        shift += 7u;
    }
}

static int32_t wb_read_s32_leb(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    int32_t *out
) {
    uint32_t result = 0u;
    uint32_t shift = 0u;
    uint32_t count = 0u;
    uint32_t p = *pos;

    while (1) {
        BYTE b;
        if (p >= end) {
            return WB_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;
        if (count == 5u) {
            /* Bit 7 must be 0, and unused bits 6..4 must sign-extend bit 3. */
            if ((b & 0x80u) != 0u) {
                return WB_ERR_LEB_OVERFLOW;
            }
            if ((b & 0x08u) != 0u) {
                if ((b & 0x70u) != 0x70u) {
                    return WB_ERR_LEB_OVERFLOW;
                }
            } else {
                if ((b & 0x70u) != 0x00u) {
                    return WB_ERR_LEB_OVERFLOW;
                }
            }
            result |= ((uint32_t)(b & 0x0Fu)) << 28;
            *pos = p;
            *out = (int32_t)result;
            return WB_OK;
        }
        result |= ((uint32_t)(b & 0x7Fu)) << shift;
        shift += 7u;
        if ((b & 0x80u) == 0u) {
            if ((b & 0x40u) != 0u) {
                result |= (~0u) << shift;
            }
            *pos = p;
            *out = (int32_t)result;
            return WB_OK;
        }
    }
}

static int32_t wb_read_u64_leb(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    uint64_t *out
) {
    uint64_t result = 0u;
    uint32_t shift = 0u;
    uint32_t count = 0u;
    uint32_t p = *pos;

    while (1) {
        BYTE b;
        if (p >= end) {
            return WB_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;
        if (count == 10u) {
            if ((b & 0xFEu) != 0u) {
                return WB_ERR_LEB_OVERFLOW;
            }
            result |= ((uint64_t)(b & 0x01u)) << 63;
            *pos = p;
            *out = result;
            return WB_OK;
        }
        result |= ((uint64_t)(b & 0x7Fu)) << shift;
        if ((b & 0x80u) == 0u) {
            *pos = p;
            *out = result;
            return WB_OK;
        }
        shift += 7u;
    }
}

static int32_t wb_read_s64_leb(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    int64_t *out
) {
    uint64_t result = 0u;
    uint32_t shift = 0u;
    uint32_t count = 0u;
    uint32_t p = *pos;

    while (1) {
        BYTE b;
        if (p >= end) {
            return WB_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;
        if (count == 10u) {
            if ((b & 0x80u) != 0u) {
                return WB_ERR_LEB_OVERFLOW;
            }
            if ((b & 0x01u) != 0u) {
                if ((b & 0x7Eu) != 0x7Eu) {
                    return WB_ERR_LEB_OVERFLOW;
                }
            } else {
                if ((b & 0x7Eu) != 0x00u) {
                    return WB_ERR_LEB_OVERFLOW;
                }
            }
            result |= ((uint64_t)(b & 0x01u)) << 63;
            *pos = p;
            *out = (int64_t)result;
            return WB_OK;
        }
        result |= ((uint64_t)(b & 0x7Fu)) << shift;
        shift += 7u;
        if ((b & 0x80u) == 0u) {
            if ((b & 0x40u) != 0u) {
                result |= (~(uint64_t)0u) << shift;
            }
            *pos = p;
            *out = (int64_t)result;
            return WB_OK;
        }
    }
}

static int32_t wb_read_byte(const BYTE *buf, uint32_t end, uint32_t *pos, BYTE *out) {
    if (*pos >= end) {
        return WB_ERR_BOUNDS;
    }
    *out = buf[*pos];
    (*pos)++;
    return WB_OK;
}

static int32_t wb_read_name(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    uint32_t *out_off,
    uint32_t *out_len
) {
    uint32_t len = 0u;
    int32_t rc = wb_read_u32_leb(buf, end, pos, &len);
    if (rc != WB_OK) {
        return rc;
    }
    if (len > end - *pos) {
        return WB_ERR_BOUNDS;
    }
    if (!wb_validate_utf8(buf + *pos, len)) {
        return WB_ERR_UTF8;
    }
    *out_off = *pos;
    *out_len = len;
    *pos += len;
    return WB_OK;
}

/* ---- Type and limit helpers ---- */

static int wb_is_valtype(BYTE t) {
    return t == WB_VAL_I32
        || t == WB_VAL_I64
        || t == WB_VAL_F32
        || t == WB_VAL_F64
        || t == WB_VAL_V128
        || t == WB_VAL_FUNCREF
        || t == WB_VAL_EXTERNREF;
}

static int wb_is_reftype(BYTE t) {
    return t == WB_VAL_FUNCREF || t == WB_VAL_EXTERNREF;
}

static int32_t wb_check_mem_limits(uint32_t flags, uint32_t min_val, uint32_t max_val) {
    if (flags > 1u) {
        return WB_ERR_LIMITS;
    }
    if (min_val > WB_MAX_MEM_PAGES) {
        return WB_ERR_LIMITS;
    }
    if (flags == 1u) {
        if (max_val > WB_MAX_MEM_PAGES || max_val < min_val) {
            return WB_ERR_LIMITS;
        }
    }
    return WB_OK;
}

static int32_t wb_check_table_limits(uint32_t flags, uint32_t min_val, uint32_t max_val) {
    if (flags > 1u) {
        return WB_ERR_LIMITS;
    }
    if (flags == 1u && max_val < min_val) {
        return WB_ERR_LIMITS;
    }
    return WB_OK;
}

static int32_t wb_read_limits(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    int is_memory,
    uint32_t *out_flags,
    uint32_t *out_min,
    uint32_t *out_max
) {
    BYTE flags_b = 0u;
    uint32_t min_val = 0u;
    uint32_t max_val = 0u;
    int32_t rc;

    rc = wb_read_byte(buf, end, pos, &flags_b);
    if (rc != WB_OK) {
        return rc;
    }
    if (flags_b > 1u) {
        return WB_ERR_LIMITS;
    }
    rc = wb_read_u32_leb(buf, end, pos, &min_val);
    if (rc != WB_OK) {
        return rc;
    }
    if (flags_b == 1u) {
        rc = wb_read_u32_leb(buf, end, pos, &max_val);
        if (rc != WB_OK) {
            return rc;
        }
    }
    if (is_memory) {
        rc = wb_check_mem_limits((uint32_t)flags_b, min_val, max_val);
    } else {
        rc = wb_check_table_limits((uint32_t)flags_b, min_val, max_val);
    }
    if (rc != WB_OK) {
        return rc;
    }
    *out_flags = (uint32_t)flags_b;
    *out_min = min_val;
    *out_max = max_val;
    return WB_OK;
}

/* ---- Constant expression skipper (Core 2.0 Section 3.3.10 / 5.4) ---- */

static int32_t wb_skip_const_expr(
    const BYTE *buf,
    uint32_t end,
    uint32_t *pos,
    uint32_t *out_off,
    uint32_t *out_len
) {
    uint32_t start = *pos;
    uint32_t steps = 0u;

    while (1) {
        BYTE op = 0u;
        int32_t rc;
        if (steps++ > 1024u) {
            return WB_ERR_EXPR;
        }
        rc = wb_read_byte(buf, end, pos, &op);
        if (rc != WB_OK) {
            return rc;
        }
        switch (op) {
            case 0x0Bu: /* end */
                *out_off = start;
                *out_len = *pos - start;
                return WB_OK;
            case 0x41u: { /* i32.const */
                int32_t v = 0;
                rc = wb_read_s32_leb(buf, end, pos, &v);
                if (rc != WB_OK) return rc;
                break;
            }
            case 0x42u: { /* i64.const */
                int64_t v = 0;
                rc = wb_read_s64_leb(buf, end, pos, &v);
                if (rc != WB_OK) return rc;
                break;
            }
            case 0x43u: /* f32.const */
                if (4u > end - *pos) return WB_ERR_BOUNDS;
                *pos += 4u;
                break;
            case 0x44u: /* f64.const */
                if (8u > end - *pos) return WB_ERR_BOUNDS;
                *pos += 8u;
                break;
            case 0x23u: { /* global.get */
                uint32_t gidx = 0u;
                rc = wb_read_u32_leb(buf, end, pos, &gidx);
                if (rc != WB_OK) return rc;
                break;
            }
            case 0xD0u: { /* ref.null reftype */
                BYTE rt = 0u;
                rc = wb_read_byte(buf, end, pos, &rt);
                if (rc != WB_OK) return rc;
                if (!wb_is_reftype(rt)) return WB_ERR_TYPE;
                break;
            }
            case 0xD2u: { /* ref.func funcidx */
                uint32_t fidx = 0u;
                rc = wb_read_u32_leb(buf, end, pos, &fidx);
                if (rc != WB_OK) return rc;
                break;
            }
            case 0xFDu: { /* SIMD prefix: allow v128.const (subopcode 12) */
                uint32_t sub = 0u;
                rc = wb_read_u32_leb(buf, end, pos, &sub);
                if (rc != WB_OK) return rc;
                if (sub != 12u) return WB_ERR_EXPR;
                if (16u > end - *pos) return WB_ERR_BOUNDS;
                *pos += 16u;
                break;
            }
            default:
                return WB_ERR_EXPR;
        }
    }
}

/* ---- Canonical section order rank (Core 2.0 Section 5.5.16) ---- */

static uint32_t wb_section_order_rank(uint32_t sec_id) {
    switch (sec_id) {
        case WB_SEC_TYPE:      return 1u;
        case WB_SEC_IMPORT:    return 2u;
        case WB_SEC_FUNCTION:  return 3u;
        case WB_SEC_TABLE:     return 4u;
        case WB_SEC_MEMORY:    return 5u;
        case WB_SEC_GLOBAL:    return 6u;
        case WB_SEC_EXPORT:    return 7u;
        case WB_SEC_START:     return 8u;
        case WB_SEC_ELEMENT:   return 9u;
        case WB_SEC_DATACOUNT: return 10u; /* ID 12 precedes Code(10) and Data(11) */
        case WB_SEC_CODE:      return 11u;
        case WB_SEC_DATA:      return 12u;
        default:               return 0u;
    }
}

/* ---- Section parsers ---- */

static int32_t wb_parse_type_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_TYPES) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        BYTE tag = 0u;
        uint32_t nparams = 0u, nresults = 0u, j;
        uint32_t params_off, results_off;

        rc = wb_read_byte(buf, end, &pos, &tag);
        if (rc != WB_OK) return rc;
        if (tag != WB_FUNCTYPE_TAG) return WB_ERR_TYPE;

        rc = wb_read_u32_leb(buf, end, &pos, &nparams);
        if (rc != WB_OK) return rc;
        if (nparams > end - pos) return WB_ERR_BOUNDS;
        params_off = pos;
        for (j = 0u; j < nparams; j++) {
            if (!wb_is_valtype(buf[pos++])) return WB_ERR_TYPE;
        }

        rc = wb_read_u32_leb(buf, end, &pos, &nresults);
        if (rc != WB_OK) return rc;
        if (nresults > end - pos) return WB_ERR_BOUNDS;
        results_off = pos;
        for (j = 0u; j < nresults; j++) {
            if (!wb_is_valtype(buf[pos++])) return WB_ERR_TYPE;
        }

        g_types[i].param_count = nparams;
        g_types[i].result_count = nresults;
        g_types[i].params_off = params_off;
        g_types[i].results_off = results_off;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.type_count = count;
    return WB_OK;
}

static int32_t wb_parse_import_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_IMPORTS) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        uint32_t mod_off = 0u, mod_len = 0u;
        uint32_t nm_off = 0u, nm_len = 0u;
        BYTE kind_b = 0u;
        wb_import_t *imp = &g_imports[i];

        rc = wb_read_name(buf, end, &pos, &mod_off, &mod_len);
        if (rc != WB_OK) return rc;
        rc = wb_read_name(buf, end, &pos, &nm_off, &nm_len);
        if (rc != WB_OK) return rc;
        rc = wb_read_byte(buf, end, &pos, &kind_b);
        if (rc != WB_OK) return rc;

        imp->mod_off = mod_off;
        imp->mod_len = mod_len;
        imp->name_off = nm_off;
        imp->name_len = nm_len;
        imp->kind = (uint32_t)kind_b;
        imp->type_idx = 0u;
        imp->flags = 0u;
        imp->min_val = 0u;
        imp->max_val = 0u;

        switch (kind_b) {
            case WB_KIND_FUNC: {
                uint32_t tidx = 0u;
                rc = wb_read_u32_leb(buf, end, &pos, &tidx);
                if (rc != WB_OK) return rc;
                if (tidx >= g_state.type_count) return WB_ERR_INDEX;
                imp->type_idx = tidx;
                g_state.imported_func_count++;
                break;
            }
            case WB_KIND_TABLE: {
                BYTE rt = 0u;
                rc = wb_read_byte(buf, end, &pos, &rt);
                if (rc != WB_OK) return rc;
                if (!wb_is_reftype(rt)) return WB_ERR_TYPE;
                imp->type_idx = (uint32_t)rt;
                rc = wb_read_limits(buf, end, &pos, 0, &imp->flags, &imp->min_val, &imp->max_val);
                if (rc != WB_OK) return rc;
                g_state.imported_table_count++;
                break;
            }
            case WB_KIND_MEM: {
                rc = wb_read_limits(buf, end, &pos, 1, &imp->flags, &imp->min_val, &imp->max_val);
                if (rc != WB_OK) return rc;
                g_state.imported_mem_count++;
                if (g_state.imported_mem_count > 1u) return WB_ERR_MULTI_MEM;
                break;
            }
            case WB_KIND_GLOBAL: {
                BYTE vt = 0u, mut_b = 0u;
                rc = wb_read_byte(buf, end, &pos, &vt);
                if (rc != WB_OK) return rc;
                if (!wb_is_valtype(vt)) return WB_ERR_TYPE;
                rc = wb_read_byte(buf, end, &pos, &mut_b);
                if (rc != WB_OK) return rc;
                if (mut_b > 1u) return WB_ERR_MUTABILITY;
                imp->type_idx = (uint32_t)vt;
                imp->flags = (uint32_t)mut_b;
                g_state.imported_global_count++;
                break;
            }
            default:
                return WB_ERR_KIND;
        }
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.import_count = count;
    return WB_OK;
}

static int32_t wb_parse_function_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_FUNCS) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        uint32_t tidx = 0u;
        rc = wb_read_u32_leb(buf, end, &pos, &tidx);
        if (rc != WB_OK) return rc;
        if (tidx >= g_state.type_count) return WB_ERR_INDEX;
        g_func_types[i] = tidx;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.func_count = count;
    return WB_OK;
}

static int32_t wb_parse_table_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_TABLES) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        BYTE rt = 0u;
        rc = wb_read_byte(buf, end, &pos, &rt);
        if (rc != WB_OK) return rc;
        if (!wb_is_reftype(rt)) return WB_ERR_TYPE;
        g_tables[i].reftype = (uint32_t)rt;
        rc = wb_read_limits(buf, end, &pos, 0,
                            &g_tables[i].flags, &g_tables[i].min_val, &g_tables[i].max_val);
        if (rc != WB_OK) return rc;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.table_count = count;
    return WB_OK;
}

static int32_t wb_parse_memory_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_MEMS) return WB_ERR_CAPACITY;
    if (g_state.imported_mem_count + count > 1u) return WB_ERR_MULTI_MEM;

    for (i = 0u; i < count; i++) {
        rc = wb_read_limits(buf, end, &pos, 1,
                            &g_mems[i].flags, &g_mems[i].min_val, &g_mems[i].max_val);
        if (rc != WB_OK) return rc;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.mem_count = count;
    return WB_OK;
}

static int32_t wb_parse_global_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_GLOBALS) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        BYTE vt = 0u, mut_b = 0u;
        uint32_t expr_off = 0u, expr_len = 0u;

        rc = wb_read_byte(buf, end, &pos, &vt);
        if (rc != WB_OK) return rc;
        if (!wb_is_valtype(vt)) return WB_ERR_TYPE;
        rc = wb_read_byte(buf, end, &pos, &mut_b);
        if (rc != WB_OK) return rc;
        if (mut_b > 1u) return WB_ERR_MUTABILITY;
        rc = wb_skip_const_expr(buf, end, &pos, &expr_off, &expr_len);
        if (rc != WB_OK) return rc;

        g_globals[i].valtype = (uint32_t)vt;
        g_globals[i].mutability = (uint32_t)mut_b;
        g_globals[i].expr_off = expr_off;
        g_globals[i].expr_len = expr_len;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.global_count = count;
    return WB_OK;
}

static int32_t wb_parse_export_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i, j;
    uint32_t total_funcs = g_state.imported_func_count + g_state.func_count;
    uint32_t total_tables = g_state.imported_table_count + g_state.table_count;
    uint32_t total_mems = g_state.imported_mem_count + g_state.mem_count;
    uint32_t total_globals = g_state.imported_global_count + g_state.global_count;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count > WB_MAX_EXPORTS) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        uint32_t nm_off = 0u, nm_len = 0u;
        BYTE kind_b = 0u;
        uint32_t idx = 0u;

        rc = wb_read_name(buf, end, &pos, &nm_off, &nm_len);
        if (rc != WB_OK) return rc;
        for (j = 0u; j < i; j++) {
            if (wb_bytes_eq(buf + nm_off, nm_len,
                            buf + g_exports[j].name_off, g_exports[j].name_len)) {
                return WB_ERR_DUP_EXPORT;
            }
        }
        rc = wb_read_byte(buf, end, &pos, &kind_b);
        if (rc != WB_OK) return rc;
        rc = wb_read_u32_leb(buf, end, &pos, &idx);
        if (rc != WB_OK) return rc;

        switch (kind_b) {
            case WB_KIND_FUNC:
                if (idx >= total_funcs) return WB_ERR_INDEX;
                break;
            case WB_KIND_TABLE:
                if (idx >= total_tables) return WB_ERR_INDEX;
                break;
            case WB_KIND_MEM:
                if (idx >= total_mems) return WB_ERR_INDEX;
                break;
            case WB_KIND_GLOBAL:
                if (idx >= total_globals) return WB_ERR_INDEX;
                break;
            default:
                return WB_ERR_KIND;
        }

        g_exports[i].name_off = nm_off;
        g_exports[i].name_len = nm_len;
        g_exports[i].kind = (uint32_t)kind_b;
        g_exports[i].index = idx;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.export_count = count;
    return WB_OK;
}

static int32_t wb_parse_start_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t fidx = 0u;
    uint32_t total_funcs = g_state.imported_func_count + g_state.func_count;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &fidx);
    if (rc != WB_OK) return rc;
    if (fidx >= total_funcs) return WB_ERR_INDEX;
    if (pos != end) return WB_ERR_SECTION_SIZE;

    g_state.has_start = 1u;
    g_state.start_func = fidx;
    return WB_OK;
}

static int32_t wb_parse_element_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t i, j, n;
    uint32_t total_funcs = g_state.imported_func_count + g_state.func_count;
    uint32_t total_tables = g_state.imported_table_count + g_state.table_count;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;

    for (i = 0u; i < count; i++) {
        uint32_t tag = 0u;
        uint32_t off_dummy = 0u, len_dummy = 0u;

        rc = wb_read_u32_leb(buf, end, &pos, &tag);
        if (rc != WB_OK) return rc;
        if (tag > 7u) return WB_ERR_KIND;

        switch (tag) {
            case 0u: {
                if (total_tables == 0u) return WB_ERR_INDEX;
                rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                if (rc != WB_OK) return rc;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    uint32_t fidx = 0u;
                    rc = wb_read_u32_leb(buf, end, &pos, &fidx);
                    if (rc != WB_OK) return rc;
                    if (fidx >= total_funcs) return WB_ERR_INDEX;
                }
                break;
            }
            case 1u:
            case 3u: {
                BYTE ek = 0u;
                rc = wb_read_byte(buf, end, &pos, &ek);
                if (rc != WB_OK) return rc;
                if (ek != 0x00u) return WB_ERR_KIND;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    uint32_t fidx = 0u;
                    rc = wb_read_u32_leb(buf, end, &pos, &fidx);
                    if (rc != WB_OK) return rc;
                    if (fidx >= total_funcs) return WB_ERR_INDEX;
                }
                break;
            }
            case 2u: {
                uint32_t tidx = 0u;
                BYTE ek = 0u;
                rc = wb_read_u32_leb(buf, end, &pos, &tidx);
                if (rc != WB_OK) return rc;
                if (tidx >= total_tables) return WB_ERR_INDEX;
                rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                if (rc != WB_OK) return rc;
                rc = wb_read_byte(buf, end, &pos, &ek);
                if (rc != WB_OK) return rc;
                if (ek != 0x00u) return WB_ERR_KIND;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    uint32_t fidx = 0u;
                    rc = wb_read_u32_leb(buf, end, &pos, &fidx);
                    if (rc != WB_OK) return rc;
                    if (fidx >= total_funcs) return WB_ERR_INDEX;
                }
                break;
            }
            case 4u: {
                if (total_tables == 0u) return WB_ERR_INDEX;
                rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                if (rc != WB_OK) return rc;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                    if (rc != WB_OK) return rc;
                }
                break;
            }
            case 5u:
            case 7u: {
                BYTE rt = 0u;
                rc = wb_read_byte(buf, end, &pos, &rt);
                if (rc != WB_OK) return rc;
                if (!wb_is_reftype(rt)) return WB_ERR_TYPE;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                    if (rc != WB_OK) return rc;
                }
                break;
            }
            case 6u: {
                uint32_t tidx = 0u;
                BYTE rt = 0u;
                rc = wb_read_u32_leb(buf, end, &pos, &tidx);
                if (rc != WB_OK) return rc;
                if (tidx >= total_tables) return WB_ERR_INDEX;
                rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                if (rc != WB_OK) return rc;
                rc = wb_read_byte(buf, end, &pos, &rt);
                if (rc != WB_OK) return rc;
                if (!wb_is_reftype(rt)) return WB_ERR_TYPE;
                rc = wb_read_u32_leb(buf, end, &pos, &n);
                if (rc != WB_OK) return rc;
                for (j = 0u; j < n; j++) {
                    rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
                    if (rc != WB_OK) return rc;
                }
                break;
            }
            default:
                return WB_ERR_KIND;
        }
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.elem_count = count;
    return WB_OK;
}

static int32_t wb_parse_datacount_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (pos != end) return WB_ERR_SECTION_SIZE;

    g_state.has_datacount = 1u;
    g_state.datacount = count;
    return WB_OK;
}

static int32_t wb_parse_code_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t total_bytes = 0u;
    uint32_t i, j;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (count != g_state.func_count) return WB_ERR_COUNT_MISMATCH;
    if (count > WB_MAX_CODE_BODIES) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        uint32_t body_size = 0u;
        uint32_t body_start, body_end;
        uint32_t decl_count = 0u;
        uint32_t local_total = 0u;

        rc = wb_read_u32_leb(buf, end, &pos, &body_size);
        if (rc != WB_OK) return rc;
        if (body_size == 0u || body_size > end - pos) return WB_ERR_BOUNDS;

        body_start = pos;
        body_end = pos + body_size;

        rc = wb_read_u32_leb(buf, body_end, &pos, &decl_count);
        if (rc != WB_OK) return rc;
        for (j = 0u; j < decl_count; j++) {
            uint32_t n = 0u;
            BYTE vt = 0u;
            rc = wb_read_u32_leb(buf, body_end, &pos, &n);
            if (rc != WB_OK) return rc;
            rc = wb_read_byte(buf, body_end, &pos, &vt);
            if (rc != WB_OK) return rc;
            if (!wb_is_valtype(vt)) return WB_ERR_TYPE;
            if (n > 0xFFFFFFFFu - local_total) return WB_ERR_LIMITS;
            local_total += n;
        }
        /* Must have at least the terminating end (0x0B) opcode */
        if (pos >= body_end || buf[body_end - 1u] != 0x0Bu) {
            return WB_ERR_EXPR;
        }

        g_code[i].size = body_size;
        g_code[i].body_off = body_start;
        g_code[i].local_decl_count = decl_count;
        g_code[i].local_total = local_total;
        total_bytes += body_size;
        pos = body_end;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.code_count = count;
    g_state.total_code_bytes = total_bytes;
    return WB_OK;
}

static int32_t wb_parse_data_section(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t pos = start;
    uint32_t count = 0u;
    uint32_t total_bytes = 0u;
    uint32_t total_mems = g_state.imported_mem_count + g_state.mem_count;
    uint32_t i;
    int32_t rc;

    rc = wb_read_u32_leb(buf, end, &pos, &count);
    if (rc != WB_OK) return rc;
    if (g_state.has_datacount && count != g_state.datacount) {
        return WB_ERR_COUNT_MISMATCH;
    }
    if (count > WB_MAX_DATA_SEGS) return WB_ERR_CAPACITY;

    for (i = 0u; i < count; i++) {
        uint32_t mode = 0u;
        uint32_t mem_idx = 0u;
        uint32_t dlen = 0u;
        uint32_t off_dummy = 0u, len_dummy = 0u;

        rc = wb_read_u32_leb(buf, end, &pos, &mode);
        if (rc != WB_OK) return rc;
        if (mode == 0u) {
            if (total_mems == 0u) return WB_ERR_INDEX;
            mem_idx = 0u;
            rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
            if (rc != WB_OK) return rc;
        } else if (mode == 1u) {
            mem_idx = 0u;
        } else if (mode == 2u) {
            rc = wb_read_u32_leb(buf, end, &pos, &mem_idx);
            if (rc != WB_OK) return rc;
            if (mem_idx >= total_mems) return WB_ERR_INDEX;
            rc = wb_skip_const_expr(buf, end, &pos, &off_dummy, &len_dummy);
            if (rc != WB_OK) return rc;
        } else {
            return WB_ERR_KIND;
        }

        rc = wb_read_u32_leb(buf, end, &pos, &dlen);
        if (rc != WB_OK) return rc;
        if (dlen > end - pos) return WB_ERR_BOUNDS;

        g_data[i].mode = mode;
        g_data[i].mem_idx = mem_idx;
        g_data[i].data_off = pos;
        g_data[i].data_len = dlen;
        total_bytes += dlen;
        pos += dlen;
    }

    if (pos != end) return WB_ERR_SECTION_SIZE;
    g_state.data_count = count;
    g_state.total_data_bytes = total_bytes;
    return WB_OK;
}

/* ---- Main module parser ---- */

static int32_t wb_parse_internal(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t last_rank = 0u;
    int32_t rc;

    wb_reset_state();
    g_state.input_len = len;

    if (len < 8u) {
        return wb_fail(WB_ERR_MAGIC, 0u);
    }
    if (g_input[0] != 0x00u || g_input[1] != 0x61u || g_input[2] != 0x73u || g_input[3] != 0x6Du) {
        return wb_fail(WB_ERR_MAGIC, 0u);
    }
    g_state.version = wb_read_u32_le(g_input, 4u);
    if (g_state.version != 1u) {
        return wb_fail(WB_ERR_VERSION, 4u);
    }
    pos = 8u;

    while (pos < len) {
        uint32_t sec_pos = pos;
        BYTE sec_id = 0u;
        uint32_t sec_size = 0u;
        uint32_t payload_start, payload_end;
        wb_section_t *sec;

        rc = wb_read_byte(g_input, len, &pos, &sec_id);
        if (rc != WB_OK) return wb_fail(rc, sec_pos);
        if (sec_id > WB_SEC_DATACOUNT) {
            return wb_fail(WB_ERR_SECTION_ID, sec_pos);
        }

        rc = wb_read_u32_leb(g_input, len, &pos, &sec_size);
        if (rc != WB_OK) return wb_fail(rc, pos);
        if (sec_size > len - pos) {
            return wb_fail(WB_ERR_SECTION_SIZE, pos);
        }

        payload_start = pos;
        payload_end = pos + sec_size;

        if (g_state.section_count >= WB_MAX_SECTIONS) {
            return wb_fail(WB_ERR_CAPACITY, sec_pos);
        }
        sec = &g_sections[g_state.section_count];
        sec->id = (uint32_t)sec_id;
        sec->payload_off = payload_start;
        sec->payload_len = sec_size;
        sec->name_off = 0u;
        sec->name_len = 0u;

        if (sec_id == WB_SEC_CUSTOM) {
            uint32_t name_pos = payload_start;
            rc = wb_read_name(g_input, payload_end, &name_pos, &sec->name_off, &sec->name_len);
            if (rc != WB_OK) return wb_fail(rc, name_pos);
            g_state.custom_section_count++;
        } else {
            uint32_t rank = wb_section_order_rank((uint32_t)sec_id);
            uint32_t bit = 1u << sec_id;
            if ((g_state.section_mask & bit) != 0u) {
                return wb_fail(WB_ERR_SECTION_DUP, sec_pos);
            }
            if (rank <= last_rank) {
                return wb_fail(WB_ERR_SECTION_ORDER, sec_pos);
            }
            last_rank = rank;
            g_state.section_mask |= bit;

            switch (sec_id) {
                case WB_SEC_TYPE:
                    rc = wb_parse_type_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_IMPORT:
                    rc = wb_parse_import_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_FUNCTION:
                    rc = wb_parse_function_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_TABLE:
                    rc = wb_parse_table_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_MEMORY:
                    rc = wb_parse_memory_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_GLOBAL:
                    rc = wb_parse_global_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_EXPORT:
                    rc = wb_parse_export_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_START:
                    rc = wb_parse_start_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_ELEMENT:
                    rc = wb_parse_element_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_DATACOUNT:
                    rc = wb_parse_datacount_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_CODE:
                    rc = wb_parse_code_section(g_input, payload_start, payload_end);
                    break;
                case WB_SEC_DATA:
                    rc = wb_parse_data_section(g_input, payload_start, payload_end);
                    break;
                default:
                    rc = WB_ERR_SECTION_ID;
                    break;
            }
            if (rc != WB_OK) {
                return wb_fail(rc, payload_start);
            }
        }

        g_state.section_count++;
        pos = payload_end;
    }

    /* Function and Code sections must match counts even if one is omitted */
    if (g_state.func_count != g_state.code_count) {
        return wb_fail(WB_ERR_COUNT_MISMATCH, len);
    }
    if (g_state.has_datacount && g_state.data_count != g_state.datacount) {
        return wb_fail(WB_ERR_COUNT_MISMATCH, len);
    }

    g_state.valid = 1u;
    g_state.last_error = WB_OK;
    g_state.error_pos = 0u;
    return WB_OK;
}

/* ---- Exported WASM API ---- */

WASM_EXPORT uint32_t wb_abi_version(void) {
    return WB_ABI_VERSION;
}

WASM_EXPORT uint32_t wb_input_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_input;
}

WASM_EXPORT uint32_t wb_input_buf_size(void) {
    return WB_INPUT_BUF_SIZE;
}

WASM_EXPORT uint32_t wb_query_mod_ptr(void) {
    return (uint32_t)(uintptr_t)g_query_mod;
}

WASM_EXPORT uint32_t wb_query_name_ptr(void) {
    return (uint32_t)(uintptr_t)g_query_name;
}

WASM_EXPORT uint32_t wb_query_buf_size(void) {
    return WB_NAME_BUF_SIZE;
}

WASM_EXPORT uint32_t wb_leb_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_leb_buf;
}

WASM_EXPORT uint32_t wb_leb_buf_size(void) {
    return WB_LEB_BUF_SIZE;
}

WASM_EXPORT int32_t wb_parse(uint32_t len) {
    if (len > WB_INPUT_BUF_SIZE) {
        return wb_fail(WB_ERR_CAPACITY, 0u);
    }
    return wb_parse_internal(len);
}

WASM_EXPORT uint32_t wb_is_valid(void) { return g_state.valid; }
WASM_EXPORT int32_t  wb_last_error(void) { return g_state.last_error; }
WASM_EXPORT uint32_t wb_error_pos(void) { return g_state.error_pos; }
WASM_EXPORT uint32_t wb_module_version(void) { return g_state.version; }
WASM_EXPORT uint32_t wb_section_mask(void) { return g_state.section_mask; }

WASM_EXPORT uint32_t wb_section_count(void) { return g_state.section_count; }
WASM_EXPORT uint32_t wb_custom_section_count(void) { return g_state.custom_section_count; }
WASM_EXPORT uint32_t wb_type_count(void) { return g_state.type_count; }
WASM_EXPORT uint32_t wb_import_count(void) { return g_state.import_count; }
WASM_EXPORT uint32_t wb_imported_func_count(void) { return g_state.imported_func_count; }
WASM_EXPORT uint32_t wb_imported_table_count(void) { return g_state.imported_table_count; }
WASM_EXPORT uint32_t wb_imported_mem_count(void) { return g_state.imported_mem_count; }
WASM_EXPORT uint32_t wb_imported_global_count(void) { return g_state.imported_global_count; }
WASM_EXPORT uint32_t wb_func_count(void) { return g_state.func_count; }
WASM_EXPORT uint32_t wb_table_count(void) { return g_state.table_count; }
WASM_EXPORT uint32_t wb_mem_count(void) { return g_state.mem_count; }
WASM_EXPORT uint32_t wb_global_count(void) { return g_state.global_count; }
WASM_EXPORT uint32_t wb_export_count(void) { return g_state.export_count; }
WASM_EXPORT uint32_t wb_has_start(void) { return g_state.has_start; }
WASM_EXPORT uint32_t wb_start_func(void) { return g_state.start_func; }
WASM_EXPORT uint32_t wb_elem_count(void) { return g_state.elem_count; }
WASM_EXPORT uint32_t wb_has_datacount(void) { return g_state.has_datacount; }
WASM_EXPORT uint32_t wb_datacount(void) { return g_state.datacount; }
WASM_EXPORT uint32_t wb_code_count(void) { return g_state.code_count; }
WASM_EXPORT uint32_t wb_data_count(void) { return g_state.data_count; }
WASM_EXPORT uint32_t wb_total_code_bytes(void) { return g_state.total_code_bytes; }
WASM_EXPORT uint32_t wb_total_data_bytes(void) { return g_state.total_data_bytes; }

/* ---- Section inspection exports ---- */

WASM_EXPORT int32_t wb_section_id(uint32_t idx) {
    if (idx >= g_state.section_count) return WB_ERR_INDEX;
    return (int32_t)g_sections[idx].id;
}

WASM_EXPORT uint32_t wb_section_payload_off(uint32_t idx) {
    if (idx >= g_state.section_count) return 0u;
    return g_sections[idx].payload_off;
}

WASM_EXPORT uint32_t wb_section_payload_len(uint32_t idx) {
    if (idx >= g_state.section_count) return 0u;
    return g_sections[idx].payload_len;
}

WASM_EXPORT uint32_t wb_section_name_off(uint32_t idx) {
    if (idx >= g_state.section_count) return 0u;
    return g_sections[idx].name_off;
}

WASM_EXPORT uint32_t wb_section_name_len(uint32_t idx) {
    if (idx >= g_state.section_count) return 0u;
    return g_sections[idx].name_len;
}

/* ---- Type inspection exports ---- */

WASM_EXPORT uint32_t wb_type_param_count(uint32_t idx) {
    if (idx >= g_state.type_count) return 0u;
    return g_types[idx].param_count;
}

WASM_EXPORT uint32_t wb_type_result_count(uint32_t idx) {
    if (idx >= g_state.type_count) return 0u;
    return g_types[idx].result_count;
}

WASM_EXPORT uint32_t wb_type_params_off(uint32_t idx) {
    if (idx >= g_state.type_count) return 0u;
    return g_types[idx].params_off;
}

WASM_EXPORT uint32_t wb_type_results_off(uint32_t idx) {
    if (idx >= g_state.type_count) return 0u;
    return g_types[idx].results_off;
}

/* ---- Function/Table/Memory/Global inspection exports ---- */

WASM_EXPORT int32_t wb_func_type_idx(uint32_t idx) {
    if (idx >= g_state.func_count) return WB_ERR_INDEX;
    return (int32_t)g_func_types[idx];
}

WASM_EXPORT uint32_t wb_table_reftype(uint32_t idx) {
    if (idx >= g_state.table_count) return 0u;
    return g_tables[idx].reftype;
}

WASM_EXPORT uint32_t wb_table_flags(uint32_t idx) {
    if (idx >= g_state.table_count) return 0u;
    return g_tables[idx].flags;
}

WASM_EXPORT uint32_t wb_table_min(uint32_t idx) {
    if (idx >= g_state.table_count) return 0u;
    return g_tables[idx].min_val;
}

WASM_EXPORT uint32_t wb_table_max(uint32_t idx) {
    if (idx >= g_state.table_count) return 0u;
    return g_tables[idx].max_val;
}

WASM_EXPORT uint32_t wb_mem_flags(uint32_t idx) {
    if (idx >= g_state.mem_count) return 0u;
    return g_mems[idx].flags;
}

WASM_EXPORT uint32_t wb_mem_min(uint32_t idx) {
    if (idx >= g_state.mem_count) return 0u;
    return g_mems[idx].min_val;
}

WASM_EXPORT uint32_t wb_mem_max(uint32_t idx) {
    if (idx >= g_state.mem_count) return 0u;
    return g_mems[idx].max_val;
}

WASM_EXPORT uint32_t wb_global_valtype(uint32_t idx) {
    if (idx >= g_state.global_count) return 0u;
    return g_globals[idx].valtype;
}

WASM_EXPORT uint32_t wb_global_mutability(uint32_t idx) {
    if (idx >= g_state.global_count) return 0u;
    return g_globals[idx].mutability;
}

/* ---- Import / Export lookup exports ---- */

WASM_EXPORT int32_t wb_import_kind(uint32_t idx) {
    if (idx >= g_state.import_count) return WB_ERR_INDEX;
    return (int32_t)g_imports[idx].kind;
}

WASM_EXPORT uint32_t wb_import_mod_off(uint32_t idx) {
    if (idx >= g_state.import_count) return 0u;
    return g_imports[idx].mod_off;
}

WASM_EXPORT uint32_t wb_import_mod_len(uint32_t idx) {
    if (idx >= g_state.import_count) return 0u;
    return g_imports[idx].mod_len;
}

WASM_EXPORT uint32_t wb_import_name_off(uint32_t idx) {
    if (idx >= g_state.import_count) return 0u;
    return g_imports[idx].name_off;
}

WASM_EXPORT uint32_t wb_import_name_len(uint32_t idx) {
    if (idx >= g_state.import_count) return 0u;
    return g_imports[idx].name_len;
}

WASM_EXPORT uint32_t wb_import_type_idx(uint32_t idx) {
    if (idx >= g_state.import_count) return 0u;
    return g_imports[idx].type_idx;
}

WASM_EXPORT int32_t wb_find_import(uint32_t mod_len, uint32_t name_len, uint32_t expected_kind) {
    uint32_t i;
    if (mod_len > WB_NAME_BUF_SIZE || name_len > WB_NAME_BUF_SIZE) {
        return WB_ERR_ARG;
    }
    for (i = 0u; i < g_state.import_count; i++) {
        if (expected_kind != WB_KIND_ANY && g_imports[i].kind != expected_kind) {
            continue;
        }
        if (wb_bytes_eq(g_query_mod, mod_len, g_input + g_imports[i].mod_off, g_imports[i].mod_len)
            && wb_bytes_eq(g_query_name, name_len, g_input + g_imports[i].name_off, g_imports[i].name_len)) {
            return (int32_t)i;
        }
    }
    return WB_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t wb_export_kind(uint32_t idx) {
    if (idx >= g_state.export_count) return WB_ERR_INDEX;
    return (int32_t)g_exports[idx].kind;
}

WASM_EXPORT uint32_t wb_export_index(uint32_t idx) {
    if (idx >= g_state.export_count) return 0u;
    return g_exports[idx].index;
}

WASM_EXPORT uint32_t wb_export_name_off(uint32_t idx) {
    if (idx >= g_state.export_count) return 0u;
    return g_exports[idx].name_off;
}

WASM_EXPORT uint32_t wb_export_name_len(uint32_t idx) {
    if (idx >= g_state.export_count) return 0u;
    return g_exports[idx].name_len;
}

WASM_EXPORT int32_t wb_find_export(uint32_t name_len, uint32_t expected_kind) {
    uint32_t i;
    if (name_len > WB_NAME_BUF_SIZE) {
        return WB_ERR_ARG;
    }
    for (i = 0u; i < g_state.export_count; i++) {
        if (expected_kind != WB_KIND_ANY && g_exports[i].kind != expected_kind) {
            continue;
        }
        if (wb_bytes_eq(g_query_name, name_len,
                        g_input + g_exports[i].name_off, g_exports[i].name_len)) {
            return (int32_t)i;
        }
    }
    return WB_ERR_NOT_FOUND;
}

/* ---- Standalone LEB128 and limit validator exports ---- */

WASM_EXPORT int32_t wb_decode_u32_leb(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t val = 0u;
    int32_t rc;
    if (len > WB_LEB_BUF_SIZE) return WB_ERR_ARG;
    rc = wb_read_u32_leb(g_leb_buf, len, &pos, &val);
    g_leb_consumed = pos;
    if (rc == WB_OK) {
        g_leb_u32_out = val;
    }
    return rc;
}

WASM_EXPORT int32_t wb_decode_s32_leb(uint32_t len) {
    uint32_t pos = 0u;
    int32_t val = 0;
    int32_t rc;
    if (len > WB_LEB_BUF_SIZE) return WB_ERR_ARG;
    rc = wb_read_s32_leb(g_leb_buf, len, &pos, &val);
    g_leb_consumed = pos;
    if (rc == WB_OK) {
        g_leb_s32_out = val;
    }
    return rc;
}

WASM_EXPORT int32_t wb_decode_u64_leb(uint32_t len) {
    uint32_t pos = 0u;
    uint64_t val = 0u;
    int32_t rc;
    if (len > WB_LEB_BUF_SIZE) return WB_ERR_ARG;
    rc = wb_read_u64_leb(g_leb_buf, len, &pos, &val);
    g_leb_consumed = pos;
    if (rc == WB_OK) {
        g_leb_u64_lo = (uint32_t)(val & 0xFFFFFFFFu);
        g_leb_u64_hi = (uint32_t)(val >> 32);
    }
    return rc;
}

WASM_EXPORT int32_t wb_decode_s64_leb(uint32_t len) {
    uint32_t pos = 0u;
    int64_t val = 0;
    int32_t rc;
    if (len > WB_LEB_BUF_SIZE) return WB_ERR_ARG;
    rc = wb_read_s64_leb(g_leb_buf, len, &pos, &val);
    g_leb_consumed = pos;
    if (rc == WB_OK) {
        uint64_t u = (uint64_t)val;
        g_leb_s64_lo = (uint32_t)(u & 0xFFFFFFFFu);
        g_leb_s64_hi = (uint32_t)(u >> 32);
    }
    return rc;
}

WASM_EXPORT uint32_t wb_leb_u32_value(void) { return g_leb_u32_out; }
WASM_EXPORT int32_t  wb_leb_s32_value(void) { return g_leb_s32_out; }
WASM_EXPORT uint32_t wb_leb_u64_lo(void) { return g_leb_u64_lo; }
WASM_EXPORT uint32_t wb_leb_u64_hi(void) { return g_leb_u64_hi; }
WASM_EXPORT uint32_t wb_leb_s64_lo(void) { return g_leb_s64_lo; }
WASM_EXPORT uint32_t wb_leb_s64_hi(void) { return g_leb_s64_hi; }
WASM_EXPORT uint32_t wb_leb_consumed(void) { return g_leb_consumed; }

WASM_EXPORT int32_t wb_validate_mem_limits(uint32_t flags, uint32_t min_pages, uint32_t max_pages) {
    return wb_check_mem_limits(flags, min_pages, max_pages);
}

WASM_EXPORT int32_t wb_validate_table_limits(uint32_t flags, uint32_t min_elems, uint32_t max_elems) {
    return wb_check_table_limits(flags, min_elems, max_elems);
}

WASM_EXPORT int32_t wb_validate_utf8_query(uint32_t len) {
    if (len > WB_NAME_BUF_SIZE) return WB_ERR_ARG;
    return wb_validate_utf8(g_query_name, len) ? WB_OK : WB_ERR_UTF8;
}
