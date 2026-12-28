/*
 * Standalone freestanding C -> WASM port of NT 5.1 Cluster Resource Utilities
 * DLL (resutils.dll) property list encoding, decoding, validation, sizing,
 * and property table verification logic.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/resdll/resutils/resutils.c
 *   base/cluster/resdll/resutils/resprop.c
 *   base/cluster/clusrtl/rtlprop.cpp
 *   public/sdk/inc/clusapi.h
 *   public/sdk/inc/resapi.h
 *   public/sdk/inc/winerror.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                             0u
#define ERROR_FILE_NOT_FOUND                      2u
#define ERROR_NOT_ENOUGH_MEMORY                   8u
#define ERROR_INVALID_DATA                        13u
#define ERROR_INVALID_PARAMETER                   87u
#define ERROR_BAD_ARGUMENTS                       160u
#define ERROR_MORE_DATA                           234u
#define ERROR_RESOURCE_PROPERTIES_STORED          5024u
#define ERROR_CLUSTER_PROPERTY_DATA_TYPE_MISMATCH 5895u

/* Registry value types (winnt.h) */
#define REG_NONE       0u
#define REG_SZ         1u
#define REG_EXPAND_SZ  2u
#define REG_BINARY     3u
#define REG_DWORD      4u
#define REG_MULTI_SZ   7u
#define REG_QWORD      11u

/* CLUSTER_PROPERTY_TYPE from public/sdk/inc/clusapi.h */
#define CLUSPROP_TYPE_UNKNOWN           0xFFFFFFFFu
#define CLUSPROP_TYPE_ENDMARK           0u
#define CLUSPROP_TYPE_LIST_VALUE        1u
#define CLUSPROP_TYPE_RESCLASS          2u
#define CLUSPROP_TYPE_RESERVED1         3u
#define CLUSPROP_TYPE_NAME              4u
#define CLUSPROP_TYPE_SIGNATURE         5u
#define CLUSPROP_TYPE_SCSI_ADDRESS      6u
#define CLUSPROP_TYPE_DISK_NUMBER       7u
#define CLUSPROP_TYPE_PARTITION_INFO    8u
#define CLUSPROP_TYPE_FTSET_INFO        9u
#define CLUSPROP_TYPE_DISK_SERIALNUMBER 10u
#define CLUSPROP_TYPE_USER              32768u

/* CLUSTER_PROPERTY_FORMAT from public/sdk/inc/clusapi.h */
#define CLUSPROP_FORMAT_UNKNOWN             0u
#define CLUSPROP_FORMAT_BINARY              1u
#define CLUSPROP_FORMAT_DWORD               2u
#define CLUSPROP_FORMAT_SZ                  3u
#define CLUSPROP_FORMAT_EXPAND_SZ           4u
#define CLUSPROP_FORMAT_MULTI_SZ            5u
#define CLUSPROP_FORMAT_ULARGE_INTEGER      6u
#define CLUSPROP_FORMAT_LONG                7u
#define CLUSPROP_FORMAT_EXPANDED_SZ         8u
#define CLUSPROP_FORMAT_SECURITY_DESCRIPTOR 9u
#define CLUSPROP_FORMAT_LARGE_INTEGER       10u
#define CLUSPROP_FORMAT_WORD                11u
#define CLUSPROP_FORMAT_USER                32768u

/* CLUSPROP_SYNTAX_VALUE & ALIGN_CLUSPROP from public/sdk/inc/clusapi.h */
#define CLUSPROP_SYNTAX_VALUE(type, format) \
    (((uint32_t)(type) << 16) | ((uint32_t)(format) & 0xFFFFu))

#define CLUSPROP_SYNTAX_ENDMARK              CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_ENDMARK, CLUSPROP_FORMAT_UNKNOWN)
#define CLUSPROP_SYNTAX_NAME                 CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_NAME, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_RESCLASS             CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_RESCLASS, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_LIST_VALUE_SZ        CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_EXPAND_SZ CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_EXPAND_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_DWORD     CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_LIST_VALUE_BINARY    CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_BINARY)
#define CLUSPROP_SYNTAX_LIST_VALUE_MULTI_SZ  CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_MULTI_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_LONG      CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_LONG)
#define CLUSPROP_SYNTAX_LIST_VALUE_EXPANDED_SZ CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_EXPANDED_SZ)

#define ALIGN_CLUSPROP(count) (((count) + 3u) & ~3u)

/* RESUTIL_PROPITEM_* flags from public/sdk/inc/resapi.h */
#define RESUTIL_PROPITEM_READ_ONLY  0x00000001u
#define RESUTIL_PROPITEM_REQUIRED   0x00000002u
#define RESUTIL_PROPITEM_SIGNED     0x00000004u

/* Static buffer capacities (no heap, stay well under 64 KiB wasm stack) */
#define RESUTILS_LIST_CAP   4096u
#define RESUTILS_OUT_CAP    1024u
#define RESUTILS_NAME_CAP   128u
#define RESUTILS_VAL_CAP    512u
#define RESUTILS_TABLE_CAP  16u

/* Wire header size: sizeof(CLUSPROP_VALUE) = sizeof(Syntax) + sizeof(cbLength) */
#define CLUSPROP_HDR_SIZE   8u

typedef struct {
    uint8_t  name[RESUTILS_NAME_CAP];
    uint32_t name_len;
    uint32_t format;
    uint32_t flags;
    uint32_t default_val;
    uint32_t min_val;
    uint32_t max_val;
    uint32_t seen;
} PropTableItem;

static uint8_t  g_list_buf[RESUTILS_LIST_CAP];
static uint32_t g_list_size;

static uint8_t  g_out_buf[RESUTILS_OUT_CAP];
static uint32_t g_out_len;

static uint8_t  g_name_buf[RESUTILS_NAME_CAP];
static uint8_t  g_val_buf[RESUTILS_VAL_CAP];

static PropTableItem g_table[RESUTILS_TABLE_CAP];
static uint32_t g_table_count;

static uint32_t g_last_error;
static uint32_t g_last_dword;
static int32_t  g_last_long;
static uint32_t g_last_val_size;
static uint32_t g_last_syntax;
static uint32_t g_prop_count;

static uint32_t g_matched_count;
static uint32_t g_unknown_count;
static uint32_t g_default_count;
static uint32_t g_missing_required_count;

/* Manual byte loops prevent compiler emission of memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0]) | ((uint32_t)p[1] << 8));
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

/* Case-insensitive compare of UTF-16LE name in list vs ASCII buffer (like lstrcmpiW). */
static uint32_t name_eq_ci_utf16(const uint8_t *utf16, uint32_t cb_len, const uint8_t *ascii, uint32_t ascii_len) {
    uint32_t nchars;
    uint32_t i;
    if ((cb_len & 1u) != 0u || cb_len < 2u) {
        return 0u;
    }
    nchars = (cb_len >> 1) - 1u;
    if (read_u16_le(utf16 + (nchars << 1)) != 0u) {
        return 0u;
    }
    if (nchars != ascii_len) {
        return 0u;
    }
    for (i = 0; i < nchars; i++) {
        uint16_t wc = read_u16_le(utf16 + (i << 1));
        if (wc > 0x7Fu) {
            return 0u;
        }
        if (ascii_lower((uint8_t)wc) != ascii_lower(ascii[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t safe_aligned_span(uint32_t offset, uint32_t cb_len, uint32_t total_size, uint32_t *out_next) {
    uint32_t aligned;
    if (offset > total_size || total_size - offset < CLUSPROP_HDR_SIZE) {
        return 0u;
    }
    if (cb_len > total_size - CLUSPROP_HDR_SIZE - offset) {
        return 0u;
    }
    aligned = ALIGN_CLUSPROP(cb_len);
    if (aligned < cb_len) {
        return 0u;
    }
    if (aligned > total_size - CLUSPROP_HDR_SIZE - offset) {
        return 0u;
    }
    *out_next = offset + CLUSPROP_HDR_SIZE + aligned;
    return 1u;
}

static uint32_t append_name_entry(const uint8_t *name, uint32_t name_len) {
    uint32_t cb_len;
    uint32_t aligned;
    uint32_t i;
    if (name_len >= RESUTILS_NAME_CAP) {
        return ERROR_INVALID_PARAMETER;
    }
    cb_len = (name_len + 1u) << 1;
    aligned = ALIGN_CLUSPROP(cb_len);
    if (g_list_size > RESUTILS_LIST_CAP || RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + aligned) {
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_NAME);
    write_u32_le(g_list_buf + g_list_size + 4u, cb_len);
    zero_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, aligned);
    for (i = 0; i < name_len; i++) {
        write_u16_le(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE + (i << 1), (uint16_t)name[i]);
    }
    g_list_size += CLUSPROP_HDR_SIZE + aligned;
    return ERROR_SUCCESS;
}

static uint32_t append_endmark(void) {
    if (g_list_size > RESUTILS_LIST_CAP || RESUTILS_LIST_CAP - g_list_size < 4u) {
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_ENDMARK);
    g_list_size += 4u;
    return ERROR_SUCCESS;
}

static void bump_list_count(void) {
    uint32_t c = read_u32_le(g_list_buf);
    write_u32_le(g_list_buf, c + 1u);
    g_prop_count = c + 1u;
}

/* --- Exported state / buffer accessors --- */

WASM_EXPORT void resutils_reset(void) {
    zero_bytes(g_list_buf, RESUTILS_LIST_CAP);
    zero_bytes(g_out_buf, RESUTILS_OUT_CAP);
    zero_bytes(g_name_buf, RESUTILS_NAME_CAP);
    zero_bytes(g_val_buf, RESUTILS_VAL_CAP);
    g_list_size = 0u;
    g_out_len = 0u;
    g_table_count = 0u;
    g_last_error = ERROR_SUCCESS;
    g_last_dword = 0u;
    g_last_long = 0;
    g_last_val_size = 0u;
    g_last_syntax = 0u;
    g_prop_count = 0u;
    g_matched_count = 0u;
    g_unknown_count = 0u;
    g_default_count = 0u;
    g_missing_required_count = 0u;
}

WASM_EXPORT uint32_t resutils_get_list_ptr(void) { return (uint32_t)g_list_buf; }
WASM_EXPORT uint32_t resutils_get_list_cap(void) { return RESUTILS_LIST_CAP; }
WASM_EXPORT uint32_t resutils_get_list_size(void) { return g_list_size; }
WASM_EXPORT uint32_t resutils_get_out_ptr(void) { return (uint32_t)g_out_buf; }
WASM_EXPORT uint32_t resutils_get_out_cap(void) { return RESUTILS_OUT_CAP; }
WASM_EXPORT uint32_t resutils_get_out_len(void) { return g_out_len; }
WASM_EXPORT uint32_t resutils_get_name_ptr(void) { return (uint32_t)g_name_buf; }
WASM_EXPORT uint32_t resutils_get_name_cap(void) { return RESUTILS_NAME_CAP; }
WASM_EXPORT uint32_t resutils_get_val_ptr(void) { return (uint32_t)g_val_buf; }
WASM_EXPORT uint32_t resutils_get_val_cap(void) { return RESUTILS_VAL_CAP; }
WASM_EXPORT uint32_t resutils_get_stat_count(void) { return g_prop_count; }
WASM_EXPORT uint32_t resutils_get_last_error(void) { return g_last_error; }
WASM_EXPORT uint32_t resutils_get_last_dword(void) { return g_last_dword; }
WASM_EXPORT int32_t  resutils_get_last_long(void) { return g_last_long; }
WASM_EXPORT uint32_t resutils_get_last_val_size(void) { return g_last_val_size; }
WASM_EXPORT uint32_t resutils_get_last_syntax(void) { return g_last_syntax; }
WASM_EXPORT uint32_t resutils_get_matched_count(void) { return g_matched_count; }
WASM_EXPORT uint32_t resutils_get_unknown_count(void) { return g_unknown_count; }
WASM_EXPORT uint32_t resutils_get_default_count(void) { return g_default_count; }
WASM_EXPORT uint32_t resutils_get_required_missing_count(void) { return g_missing_required_count; }

/* --- Alignment and syntax helpers (public/sdk/inc/clusapi.h, rtlprop.cpp) --- */

WASM_EXPORT uint32_t resutils_align_clusprop(uint32_t count) {
    return ALIGN_CLUSPROP(count);
}

WASM_EXPORT uint32_t resutils_syntax_value(uint32_t type, uint32_t format) {
    return CLUSPROP_SYNTAX_VALUE(type, format);
}

WASM_EXPORT uint32_t resutils_syntax_type(uint32_t syntax) {
    return syntax >> 16;
}

WASM_EXPORT uint32_t resutils_syntax_format(uint32_t syntax) {
    return syntax & 0xFFFFu;
}

WASM_EXPORT uint32_t resutils_format_to_reg_type(uint32_t format) {
    switch (format) {
        case CLUSPROP_FORMAT_BINARY:
        case CLUSPROP_FORMAT_SECURITY_DESCRIPTOR:
            return REG_BINARY;
        case CLUSPROP_FORMAT_DWORD:
        case CLUSPROP_FORMAT_LONG:
            return REG_DWORD;
        case CLUSPROP_FORMAT_SZ:
        case CLUSPROP_FORMAT_EXPANDED_SZ:
            return REG_SZ;
        case CLUSPROP_FORMAT_EXPAND_SZ:
            return REG_EXPAND_SZ;
        case CLUSPROP_FORMAT_MULTI_SZ:
            return REG_MULTI_SZ;
        case CLUSPROP_FORMAT_ULARGE_INTEGER:
        case CLUSPROP_FORMAT_LARGE_INTEGER:
            return REG_QWORD;
        default:
            return REG_NONE;
    }
}

WASM_EXPORT uint32_t resutils_reg_type_to_format(uint32_t reg_type) {
    switch (reg_type) {
        case REG_BINARY:    return CLUSPROP_FORMAT_BINARY;
        case REG_DWORD:     return CLUSPROP_FORMAT_DWORD;
        case REG_SZ:        return CLUSPROP_FORMAT_SZ;
        case REG_EXPAND_SZ: return CLUSPROP_FORMAT_EXPAND_SZ;
        case REG_MULTI_SZ:  return CLUSPROP_FORMAT_MULTI_SZ;
        case REG_QWORD:     return CLUSPROP_FORMAT_ULARGE_INTEGER;
        default:            return CLUSPROP_FORMAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t resutils_check_syntax_match(uint32_t syntax, uint32_t expected_type, uint32_t expected_format) {
    if ((syntax >> 16) != (expected_type & 0xFFFFu)) {
        return 0u;
    }
    if ((syntax & 0xFFFFu) != (expected_format & 0xFFFFu)) {
        return 0u;
    }
    return 1u;
}

/* --- Property list encoding (CLUSPROP_LIST wire format) --- */

WASM_EXPORT uint32_t resutils_list_begin(void) {
    zero_bytes(g_list_buf, 16u);
    write_u32_le(g_list_buf, 0u);
    g_list_size = 4u;
    g_prop_count = 0u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_list_add_dword(uint32_t name_len, uint32_t val) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    if (g_list_size < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + 4u + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_LIST_VALUE_DWORD);
    write_u32_le(g_list_buf + g_list_size + 4u, 4u);
    write_u32_le(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, val);
    g_list_size += CLUSPROP_HDR_SIZE + 4u;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_list_add_long(uint32_t name_len, int32_t val) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    if (g_list_size < 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + 4u + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_LIST_VALUE_LONG);
    write_u32_le(g_list_buf + g_list_size + 4u, 4u);
    write_u32_le(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, (uint32_t)val);
    g_list_size += CLUSPROP_HDR_SIZE + 4u;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_list_add_sz(uint32_t name_len, uint32_t val_len, uint32_t is_expand) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    uint32_t cb_len;
    uint32_t aligned;
    uint32_t syntax;
    uint32_t i;
    if (g_list_size < 4u || val_len >= RESUTILS_VAL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    cb_len = (val_len + 1u) << 1;
    aligned = ALIGN_CLUSPROP(cb_len);
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + aligned + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    syntax = is_expand ? CLUSPROP_SYNTAX_LIST_VALUE_EXPAND_SZ : CLUSPROP_SYNTAX_LIST_VALUE_SZ;
    write_u32_le(g_list_buf + g_list_size, syntax);
    write_u32_le(g_list_buf + g_list_size + 4u, cb_len);
    zero_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, aligned);
    for (i = 0; i < val_len; i++) {
        write_u16_le(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE + (i << 1), (uint16_t)g_val_buf[i]);
    }
    g_list_size += CLUSPROP_HDR_SIZE + aligned;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_list_add_binary(uint32_t name_len, uint32_t val_len) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    uint32_t aligned;
    if (g_list_size < 4u || val_len > RESUTILS_VAL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    aligned = ALIGN_CLUSPROP(val_len);
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + aligned + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_LIST_VALUE_BINARY);
    write_u32_le(g_list_buf + g_list_size + 4u, val_len);
    zero_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, aligned);
    copy_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, g_val_buf, val_len);
    g_list_size += CLUSPROP_HDR_SIZE + aligned;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Input in g_val_buf: raw_len bytes of NUL-separated ASCII strings (with trailing double-NUL). */
WASM_EXPORT uint32_t resutils_list_add_multi_sz(uint32_t name_len, uint32_t raw_len) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    uint32_t cb_len;
    uint32_t aligned;
    uint32_t i;
    if (g_list_size < 4u || raw_len < 2u || raw_len > RESUTILS_VAL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    cb_len = raw_len << 1;
    aligned = ALIGN_CLUSPROP(cb_len);
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + aligned + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, CLUSPROP_SYNTAX_LIST_VALUE_MULTI_SZ);
    write_u32_le(g_list_buf + g_list_size + 4u, cb_len);
    zero_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, aligned);
    for (i = 0; i < raw_len; i++) {
        write_u16_le(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE + (i << 1), (uint16_t)g_val_buf[i]);
    }
    g_list_size += CLUSPROP_HDR_SIZE + aligned;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_list_add_raw_entry(uint32_t name_len, uint32_t syntax, uint32_t val_len) {
    uint32_t saved_size = g_list_size;
    uint32_t err;
    uint32_t aligned;
    if (g_list_size < 4u || val_len > RESUTILS_VAL_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = append_name_entry(g_name_buf, name_len);
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    aligned = ALIGN_CLUSPROP(val_len);
    if (RESUTILS_LIST_CAP - g_list_size < CLUSPROP_HDR_SIZE + aligned + 4u) {
        g_list_size = saved_size;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    write_u32_le(g_list_buf + g_list_size, syntax);
    write_u32_le(g_list_buf + g_list_size + 4u, val_len);
    zero_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, aligned);
    copy_bytes(g_list_buf + g_list_size + CLUSPROP_HDR_SIZE, g_val_buf, val_len);
    g_list_size += CLUSPROP_HDR_SIZE + aligned;
    err = append_endmark();
    if (err != ERROR_SUCCESS) {
        g_list_size = saved_size;
        g_last_error = err;
        return err;
    }
    bump_list_count();
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* --- Property list validation & sizing (ClRtlGetPropertySize, ClRtlFind*) --- */

WASM_EXPORT uint32_t resutils_validate_list(uint32_t cb_size) {
    uint32_t count;
    uint32_t off;
    uint32_t i;
    if (cb_size > RESUTILS_LIST_CAP || cb_size < 4u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    count = read_u32_le(g_list_buf);
    off = 4u;
    for (i = 0; i < count; i++) {
        uint32_t syntax;
        uint32_t cb_len;
        uint32_t next_off;
        uint32_t saw_endmark = 0u;
        if (cb_size - off < CLUSPROP_HDR_SIZE) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        syntax = read_u32_le(g_list_buf + off);
        cb_len = read_u32_le(g_list_buf + off + 4u);
        if (syntax != CLUSPROP_SYNTAX_NAME) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if ((cb_len & 1u) != 0u || cb_len < 2u) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (!safe_aligned_span(off, cb_len, cb_size, &next_off)) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        off = next_off;
        while (cb_size - off >= 4u) {
            uint32_t vsyn = read_u32_le(g_list_buf + off);
            uint32_t vlen;
            if (vsyn == CLUSPROP_SYNTAX_ENDMARK) {
                off += 4u;
                saw_endmark = 1u;
                break;
            }
            if (cb_size - off < CLUSPROP_HDR_SIZE) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            vlen = read_u32_le(g_list_buf + off + 4u);
            if (!safe_aligned_span(off, vlen, cb_size, &next_off)) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            off = next_off;
        }
        if (!saw_endmark) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
    }
    g_prop_count = count;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_count_properties(uint32_t cb_size) {
    if (resutils_validate_list(cb_size) != ERROR_SUCCESS) {
        return 0u;
    }
    return read_u32_le(g_list_buf);
}

/* Mirrors ClRtlGetPropertySize in base/cluster/clusrtl/rtlprop.cpp */
WASM_EXPORT uint32_t resutils_calc_property_size(uint32_t name_len_chars, uint32_t format, uint32_t value_bytes) {
    uint32_t name_cb = (name_len_chars + 1u) << 1;
    uint32_t total = CLUSPROP_HDR_SIZE + ALIGN_CLUSPROP(name_cb);
    switch (format) {
        case CLUSPROP_FORMAT_DWORD:
        case CLUSPROP_FORMAT_LONG:
            total += CLUSPROP_HDR_SIZE + 4u;
            break;
        case CLUSPROP_FORMAT_ULARGE_INTEGER:
        case CLUSPROP_FORMAT_LARGE_INTEGER:
            total += CLUSPROP_HDR_SIZE + 8u;
            break;
        case CLUSPROP_FORMAT_SZ:
        case CLUSPROP_FORMAT_EXPAND_SZ:
        case CLUSPROP_FORMAT_EXPANDED_SZ:
            total += CLUSPROP_HDR_SIZE + ALIGN_CLUSPROP(value_bytes ? value_bytes : 2u);
            break;
        case CLUSPROP_FORMAT_MULTI_SZ:
            total += CLUSPROP_HDR_SIZE + ALIGN_CLUSPROP(value_bytes ? value_bytes : 4u);
            break;
        case CLUSPROP_FORMAT_BINARY:
        case CLUSPROP_FORMAT_SECURITY_DESCRIPTOR:
            total += CLUSPROP_HDR_SIZE + ALIGN_CLUSPROP(value_bytes);
            break;
        default:
            return 0u;
    }
    /* Trailing CLUSPROP_SYNTAX_ENDMARK */
    total += 4u;
    return total;
}

/* Shared finder matching ClRtlFind*Property in base/cluster/clusrtl/rtlprop.cpp */
static uint32_t find_property_value_offset(uint32_t cb_size, uint32_t name_len, uint32_t *out_val_off) {
    uint32_t count;
    uint32_t off;
    uint32_t i;
    if (cb_size > RESUTILS_LIST_CAP || cb_size < 4u || name_len >= RESUTILS_NAME_CAP) {
        return ERROR_INVALID_DATA;
    }
    count = read_u32_le(g_list_buf);
    off = 4u;
    for (i = 0; i < count; i++) {
        uint32_t syntax;
        uint32_t cb_len;
        uint32_t next_off;
        if (cb_size - off < CLUSPROP_HDR_SIZE) {
            return ERROR_INVALID_DATA;
        }
        syntax = read_u32_le(g_list_buf + off);
        cb_len = read_u32_le(g_list_buf + off + 4u);
        if (!safe_aligned_span(off, cb_len, cb_size, &next_off)) {
            return ERROR_INVALID_DATA;
        }
        if (syntax == CLUSPROP_SYNTAX_NAME &&
            name_eq_ci_utf16(g_list_buf + off + CLUSPROP_HDR_SIZE, cb_len, g_name_buf, name_len)) {
            *out_val_off = next_off;
            return ERROR_SUCCESS;
        }
        off = next_off;
        while (cb_size - off >= 4u) {
            uint32_t vsyn = read_u32_le(g_list_buf + off);
            uint32_t vlen;
            if (vsyn == CLUSPROP_SYNTAX_ENDMARK) {
                off += 4u;
                break;
            }
            if (cb_size - off < CLUSPROP_HDR_SIZE) {
                return ERROR_INVALID_DATA;
            }
            vlen = read_u32_le(g_list_buf + off + 4u);
            if (!safe_aligned_span(off, vlen, cb_size, &next_off)) {
                return ERROR_INVALID_DATA;
            }
            off = next_off;
        }
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT uint32_t resutils_find_dword_property(uint32_t cb_size, uint32_t name_len) {
    uint32_t voff = 0u;
    uint32_t err = find_property_value_offset(cb_size, name_len, &voff);
    uint32_t vsyn;
    uint32_t vlen;
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (cb_size - voff < CLUSPROP_HDR_SIZE + 4u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    vsyn = read_u32_le(g_list_buf + voff);
    vlen = read_u32_le(g_list_buf + voff + 4u);
    g_last_syntax = vsyn;
    if (vsyn != CLUSPROP_SYNTAX_LIST_VALUE_DWORD || vlen != 4u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    g_last_dword = read_u32_le(g_list_buf + voff + CLUSPROP_HDR_SIZE);
    g_last_val_size = 4u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_find_long_property(uint32_t cb_size, uint32_t name_len) {
    uint32_t voff = 0u;
    uint32_t err = find_property_value_offset(cb_size, name_len, &voff);
    uint32_t vsyn;
    uint32_t vlen;
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (cb_size - voff < CLUSPROP_HDR_SIZE + 4u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    vsyn = read_u32_le(g_list_buf + voff);
    vlen = read_u32_le(g_list_buf + voff + 4u);
    g_last_syntax = vsyn;
    if (vsyn != CLUSPROP_SYNTAX_LIST_VALUE_LONG || vlen != 4u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    g_last_long = (int32_t)read_u32_le(g_list_buf + voff + CLUSPROP_HDR_SIZE);
    g_last_val_size = 4u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_find_sz_property(uint32_t cb_size, uint32_t name_len, uint32_t allow_expand) {
    uint32_t voff = 0u;
    uint32_t err = find_property_value_offset(cb_size, name_len, &voff);
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t next_off;
    uint32_t nchars;
    uint32_t i;
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (cb_size - voff < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    vsyn = read_u32_le(g_list_buf + voff);
    vlen = read_u32_le(g_list_buf + voff + 4u);
    g_last_syntax = vsyn;
    if (vsyn != CLUSPROP_SYNTAX_LIST_VALUE_SZ &&
        !(allow_expand && vsyn == CLUSPROP_SYNTAX_LIST_VALUE_EXPAND_SZ)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if ((vlen & 1u) != 0u || vlen < 2u || !safe_aligned_span(voff, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    nchars = (vlen >> 1) - 1u;
    if (nchars >= RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    for (i = 0; i < nchars; i++) {
        uint16_t wc = read_u16_le(g_list_buf + voff + CLUSPROP_HDR_SIZE + (i << 1));
        g_out_buf[i] = (wc <= 0x7Fu) ? (uint8_t)wc : (uint8_t)'?';
    }
    g_out_buf[nchars] = 0u;
    g_out_len = nchars;
    g_last_val_size = vlen;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_find_binary_property(uint32_t cb_size, uint32_t name_len) {
    uint32_t voff = 0u;
    uint32_t err = find_property_value_offset(cb_size, name_len, &voff);
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t next_off;
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (cb_size - voff < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    vsyn = read_u32_le(g_list_buf + voff);
    vlen = read_u32_le(g_list_buf + voff + 4u);
    g_last_syntax = vsyn;
    if (vsyn != CLUSPROP_SYNTAX_LIST_VALUE_BINARY || !safe_aligned_span(voff, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (vlen > RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    copy_bytes(g_out_buf, g_list_buf + voff + CLUSPROP_HDR_SIZE, vlen);
    g_out_len = vlen;
    g_last_val_size = vlen;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_find_multi_sz_property(uint32_t cb_size, uint32_t name_len) {
    uint32_t voff = 0u;
    uint32_t err = find_property_value_offset(cb_size, name_len, &voff);
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t next_off;
    uint32_t nchars;
    uint32_t i;
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }
    if (cb_size - voff < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    vsyn = read_u32_le(g_list_buf + voff);
    vlen = read_u32_le(g_list_buf + voff + 4u);
    g_last_syntax = vsyn;
    if (vsyn != CLUSPROP_SYNTAX_LIST_VALUE_MULTI_SZ ||
        (vlen & 1u) != 0u || vlen < 4u ||
        !safe_aligned_span(voff, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    nchars = vlen >> 1;
    if (nchars > RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    for (i = 0; i < nchars; i++) {
        uint16_t wc = read_u16_le(g_list_buf + voff + CLUSPROP_HDR_SIZE + (i << 1));
        g_out_buf[i] = (wc <= 0x7Fu) ? (uint8_t)wc : (uint8_t)'?';
    }
    g_out_len = nchars;
    g_last_val_size = vlen;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* --- Direct ResUtilGet*Property helpers (base/cluster/resdll/resutils/resutils.c) --- */

WASM_EXPORT uint32_t resutils_get_dword_property(uint32_t offset, uint32_t cb_size, uint32_t min_val, uint32_t max_val) {
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t val;
    if (cb_size > RESUTILS_LIST_CAP || offset > cb_size || cb_size - offset < CLUSPROP_HDR_SIZE + 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    vsyn = read_u32_le(g_list_buf + offset);
    vlen = read_u32_le(g_list_buf + offset + 4u);
    if ((vsyn & 0xFFFFu) != CLUSPROP_FORMAT_DWORD || vlen != 4u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    val = read_u32_le(g_list_buf + offset + CLUSPROP_HDR_SIZE);
    /* Exact rule from ResUtilGetDwordProperty (resutils.c): if both min and max are 0, skip range check. */
    if (min_val != 0u && max_val != 0u) {
        if (val < min_val || val > max_val) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
    }
    g_last_dword = val;
    g_last_syntax = vsyn;
    g_last_val_size = offset + CLUSPROP_HDR_SIZE + 4u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Mirrors ResUtilGetSzProperty (resutils.c lines 1705-1706).
 * Note: NT 5.1 source had a bug using || instead of && when rejecting
 * formats != SZ and != EXPAND_SZ; this port accepts both SZ and EXPAND_SZ.
 */
WASM_EXPORT uint32_t resutils_get_sz_property(uint32_t offset, uint32_t cb_size) {
    uint32_t vsyn;
    uint32_t fmt;
    uint32_t vlen;
    uint32_t next_off;
    uint32_t nchars;
    uint32_t i;
    if (cb_size > RESUTILS_LIST_CAP || offset > cb_size || cb_size - offset < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    vsyn = read_u32_le(g_list_buf + offset);
    fmt = vsyn & 0xFFFFu;
    vlen = read_u32_le(g_list_buf + offset + 4u);
    if ((fmt != CLUSPROP_FORMAT_SZ && fmt != CLUSPROP_FORMAT_EXPAND_SZ) ||
        (vlen & 1u) != 0u || vlen < 2u ||
        !safe_aligned_span(offset, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    nchars = (vlen >> 1) - 1u;
    if (nchars >= RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    for (i = 0; i < nchars; i++) {
        uint16_t wc = read_u16_le(g_list_buf + offset + CLUSPROP_HDR_SIZE + (i << 1));
        g_out_buf[i] = (wc <= 0x7Fu) ? (uint8_t)wc : (uint8_t)'?';
    }
    g_out_buf[nchars] = 0u;
    g_out_len = nchars;
    g_last_syntax = vsyn;
    g_last_val_size = next_off;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_get_binary_property(uint32_t offset, uint32_t cb_size) {
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t next_off;
    if (cb_size > RESUTILS_LIST_CAP || offset > cb_size || cb_size - offset < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    vsyn = read_u32_le(g_list_buf + offset);
    vlen = read_u32_le(g_list_buf + offset + 4u);
    if ((vsyn & 0xFFFFu) != CLUSPROP_FORMAT_BINARY ||
        !safe_aligned_span(offset, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (vlen > RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    copy_bytes(g_out_buf, g_list_buf + offset + CLUSPROP_HDR_SIZE, vlen);
    g_out_len = vlen;
    g_last_syntax = vsyn;
    g_last_val_size = next_off;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_get_multi_sz_property(uint32_t offset, uint32_t cb_size) {
    uint32_t vsyn;
    uint32_t vlen;
    uint32_t next_off;
    uint32_t nchars;
    uint32_t i;
    if (cb_size > RESUTILS_LIST_CAP || offset > cb_size || cb_size - offset < CLUSPROP_HDR_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    vsyn = read_u32_le(g_list_buf + offset);
    vlen = read_u32_le(g_list_buf + offset + 4u);
    if ((vsyn & 0xFFFFu) != CLUSPROP_FORMAT_MULTI_SZ ||
        (vlen & 1u) != 0u || vlen < 4u ||
        !safe_aligned_span(offset, vlen, cb_size, &next_off)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    nchars = vlen >> 1;
    if (nchars > RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    for (i = 0; i < nchars; i++) {
        uint16_t wc = read_u16_le(g_list_buf + offset + CLUSPROP_HDR_SIZE + (i << 1));
        g_out_buf[i] = (wc <= 0x7Fu) ? (uint8_t)wc : (uint8_t)'?';
    }
    g_out_len = nchars;
    g_last_syntax = vsyn;
    g_last_val_size = next_off;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* --- Property table checking (RESUTIL_PROPERTY_ITEM, resprop.c, rtlprop.cpp) --- */

WASM_EXPORT void resutils_table_reset(void) {
    uint32_t i;
    for (i = 0; i < RESUTILS_TABLE_CAP; i++) {
        zero_bytes(g_table[i].name, RESUTILS_NAME_CAP);
        g_table[i].name_len = 0u;
        g_table[i].format = 0u;
        g_table[i].flags = 0u;
        g_table[i].default_val = 0u;
        g_table[i].min_val = 0u;
        g_table[i].max_val = 0u;
        g_table[i].seen = 0u;
    }
    g_table_count = 0u;
    g_matched_count = 0u;
    g_unknown_count = 0u;
    g_default_count = 0u;
    g_missing_required_count = 0u;
}

WASM_EXPORT uint32_t resutils_table_add(
    uint32_t name_len,
    uint32_t format,
    uint32_t flags,
    uint32_t default_val,
    uint32_t min_val,
    uint32_t max_val
) {
    PropTableItem *it;
    if (g_table_count >= RESUTILS_TABLE_CAP || name_len == 0u || name_len >= RESUTILS_NAME_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    it = &g_table[g_table_count];
    copy_bytes(it->name, g_name_buf, name_len);
    it->name[name_len] = 0u;
    it->name_len = name_len;
    it->format = format;
    it->flags = flags;
    it->default_val = default_val;
    it->min_val = min_val;
    it->max_val = max_val;
    it->seen = 0u;
    g_table_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resutils_table_verify_list(uint32_t cb_size, uint32_t reject_unknown) {
    uint32_t err;
    uint32_t count;
    uint32_t off;
    uint32_t i;
    uint32_t t;
    uint32_t first_err = ERROR_SUCCESS;

    g_matched_count = 0u;
    g_unknown_count = 0u;
    g_default_count = 0u;
    g_missing_required_count = 0u;
    for (t = 0; t < g_table_count; t++) {
        g_table[t].seen = 0u;
    }

    err = resutils_validate_list(cb_size);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return err;
    }

    count = read_u32_le(g_list_buf);
    off = 4u;
    for (i = 0; i < count; i++) {
        uint32_t name_cb = read_u32_le(g_list_buf + off + 4u);
        uint32_t val_off = 0u;
        uint32_t found_idx = RESUTILS_TABLE_CAP;
        const uint8_t *name_utf16 = g_list_buf + off + CLUSPROP_HDR_SIZE;
        uint32_t vsyn;
        uint32_t vlen;
        uint32_t vfmt;
        uint32_t next_off;

        (void)safe_aligned_span(off, name_cb, cb_size, &val_off);

        for (t = 0; t < g_table_count; t++) {
            if (name_eq_ci_utf16(name_utf16, name_cb, g_table[t].name, g_table[t].name_len)) {
                found_idx = t;
                break;
            }
        }

        if (found_idx == RESUTILS_TABLE_CAP) {
            g_unknown_count++;
            if (reject_unknown && first_err == ERROR_SUCCESS) {
                first_err = ERROR_INVALID_PARAMETER;
            }
        } else {
            PropTableItem *it = &g_table[found_idx];
            it->seen = 1u;
            g_matched_count++;
            vsyn = read_u32_le(g_list_buf + val_off);
            if (vsyn == CLUSPROP_SYNTAX_ENDMARK) {
                if (first_err == ERROR_SUCCESS) {
                    first_err = ERROR_INVALID_DATA;
                }
            } else {
                vlen = read_u32_le(g_list_buf + val_off + 4u);
                vfmt = vsyn & 0xFFFFu;
                if (it->flags & RESUTIL_PROPITEM_READ_ONLY) {
                    if (first_err == ERROR_SUCCESS) {
                        first_err = ERROR_INVALID_PARAMETER;
                    }
                } else if (vfmt != it->format) {
                    if (first_err == ERROR_SUCCESS) {
                        first_err = ERROR_CLUSTER_PROPERTY_DATA_TYPE_MISMATCH;
                    }
                } else if (it->format == CLUSPROP_FORMAT_DWORD) {
                    uint32_t v = read_u32_le(g_list_buf + val_off + CLUSPROP_HDR_SIZE);
                    if (vlen != 4u) {
                        if (first_err == ERROR_SUCCESS) {
                            first_err = ERROR_INVALID_DATA;
                        }
                    } else if (it->min_val != 0u || it->max_val != 0u) {
                        if (v < it->min_val || v > it->max_val) {
                            if (first_err == ERROR_SUCCESS) {
                                first_err = ERROR_INVALID_PARAMETER;
                            }
                        }
                    }
                } else if (it->format == CLUSPROP_FORMAT_LONG) {
                    int32_t sv = (int32_t)read_u32_le(g_list_buf + val_off + CLUSPROP_HDR_SIZE);
                    int32_t smin = (int32_t)it->min_val;
                    int32_t smax = (int32_t)it->max_val;
                    if (vlen != 4u) {
                        if (first_err == ERROR_SUCCESS) {
                            first_err = ERROR_INVALID_DATA;
                        }
                    } else if (it->min_val != 0u || it->max_val != 0u) {
                        if (sv < smin || sv > smax) {
                            if (first_err == ERROR_SUCCESS) {
                                first_err = ERROR_INVALID_PARAMETER;
                            }
                        }
                    }
                }
            }
        }

        off = val_off;
        while (cb_size - off >= 4u) {
            vsyn = read_u32_le(g_list_buf + off);
            if (vsyn == CLUSPROP_SYNTAX_ENDMARK) {
                off += 4u;
                break;
            }
            vlen = read_u32_le(g_list_buf + off + 4u);
            (void)safe_aligned_span(off, vlen, cb_size, &next_off);
            off = next_off;
        }
    }

    for (t = 0; t < g_table_count; t++) {
        if (!g_table[t].seen) {
            if (g_table[t].flags & RESUTIL_PROPITEM_REQUIRED) {
                g_missing_required_count++;
                if (first_err == ERROR_SUCCESS) {
                    first_err = ERROR_INVALID_DATA;
                }
            } else {
                g_default_count++;
            }
        }
    }

    g_last_error = first_err;
    return first_err;
}

/* Mirrors ResUtilEnumProperties: emits NUL-separated property names with double-NUL end. */
WASM_EXPORT uint32_t resutils_table_get_enum_names(void) {
    uint32_t pos = 0u;
    uint32_t t;
    for (t = 0; t < g_table_count; t++) {
        uint32_t len = g_table[t].name_len;
        if (pos + len + 2u > RESUTILS_OUT_CAP) {
            g_last_error = ERROR_MORE_DATA;
            return ERROR_MORE_DATA;
        }
        copy_bytes(g_out_buf + pos, g_table[t].name, len);
        pos += len;
        g_out_buf[pos++] = 0u;
    }
    if (pos + 1u > RESUTILS_OUT_CAP) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    g_out_buf[pos++] = 0u;
    g_out_len = pos;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}
