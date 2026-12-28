/*
 * Standalone wasm32 DWARF v4/v5 .debug_line parser and line-number program VM.
 *
 * Specifications implemented:
 * - DWARF Debugging Information Format, Version 4 (Section 6.2, Line Number Information)
 * - DWARF Debugging Information Format, Version 5 (Section 6.2, Line Number Information)
 * - Section 7.6: Variable Length Data (overflow-safe ULEB128 and SLEB128)
 * - Header parsing: 32-bit and 64-bit initial length, version (v2/v3/v4/v5),
 *   address_size, segment_selector_size (v5), header_length, min_inst_len,
 *   max_ops_per_inst, default_is_stmt, line_base, line_range, opcode_base,
 *   standard_opcode_lengths, include_directories and file_names tables.
 * - Line-number program state machine VM: standard opcodes 1..12, extended opcodes
 *   (END_SEQUENCE, SET_ADDRESS, DEFINE_FILE, SET_DISCRIMINATOR), unknown opcode
 *   skipping, and special opcodes.
 * - Address resolution: resolves a 64-bit target address to (file, line, column,
 *   is_stmt, isa, discriminator, op_index, flags) and formats file/dir paths.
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

#define DL_ABI_VERSION          0x00010000u

#define DL_OK                   0
#define DL_ERR_BOUNDS           (-1)
#define DL_ERR_ARG              (-2)
#define DL_ERR_LEB_TRUNC        (-3)
#define DL_ERR_LEB_OVERFLOW     (-4)
#define DL_ERR_RESERVED_LEN     (-5)
#define DL_ERR_VERSION          (-6)
#define DL_ERR_ADDR_SIZE        (-7)
#define DL_ERR_HEADER_LEN       (-8)
#define DL_ERR_OPCODE_BASE      (-9)
#define DL_ERR_MIN_INST_LEN     (-10)
#define DL_ERR_MAX_OPS          (-11)
#define DL_ERR_LINE_RANGE       (-12)
#define DL_ERR_FORM             (-13)
#define DL_ERR_CAPACITY         (-14)
#define DL_ERR_NOT_PARSED       (-15)
#define DL_ERR_NOT_FOUND        (-16)
#define DL_ERR_EXT_OP_LEN       (-17)
#define DL_ERR_STRING_TERM      (-18)
#define DL_ERR_DIR_INDEX        (-19)
#define DL_ERR_FILE_INDEX       (-20)
#define DL_ERR_STEP_LIMIT       (-21)

/* ---- Limits and static buffer sizes ---- */

#define DL_INPUT_BUF_SIZE       262144u
#define DL_LINE_STR_BUF_SIZE    65536u
#define DL_STR_BUF_SIZE         16384u
#define DL_OUT_BUF_SIZE         4096u

#define DL_MAX_DIRS             256u
#define DL_MAX_FILES            512u
#define DL_MAX_FMT_ENTRIES      16u
#define DL_MAX_ROWS             4096u
#define DL_MAX_VM_STEPS         262144u

/* ---- DWARF string source tags ---- */

#define DL_SRC_NONE             0u
#define DL_SRC_INLINE           1u
#define DL_SRC_LINE_STR         2u
#define DL_SRC_STR              3u

/* ---- DWARF line number standard opcodes ---- */

#define DW_LNS_copy             1u
#define DW_LNS_advance_pc       2u
#define DW_LNS_advance_line     3u
#define DW_LNS_set_file         4u
#define DW_LNS_set_column       5u
#define DW_LNS_negate_stmt      6u
#define DW_LNS_set_basic_block  7u
#define DW_LNS_const_add_pc     8u
#define DW_LNS_fixed_advance_pc 9u
#define DW_LNS_set_prologue_end 10u
#define DW_LNS_set_epilogue_begin 11u
#define DW_LNS_set_isa          12u

/* ---- DWARF line number extended opcodes ---- */

#define DW_LNE_end_sequence     1u
#define DW_LNE_set_address      2u
#define DW_LNE_define_file      3u
#define DW_LNE_set_discriminator 4u

/* ---- DWARF v5 line number header entry content types ---- */

#define DW_LNCT_path            0x01u
#define DW_LNCT_directory_index 0x02u
#define DW_LNCT_timestamp       0x03u
#define DW_LNCT_size            0x04u
#define DW_LNCT_MD5             0x05u

/* ---- DWARF attribute forms used in .debug_line v5 headers ---- */

#define DW_FORM_block2          0x03u
#define DW_FORM_block4          0x04u
#define DW_FORM_data2           0x05u
#define DW_FORM_data4           0x06u
#define DW_FORM_data8           0x07u
#define DW_FORM_string          0x08u
#define DW_FORM_block           0x09u
#define DW_FORM_block1          0x0Au
#define DW_FORM_data1           0x0Bu
#define DW_FORM_flag            0x0Cu
#define DW_FORM_sdata           0x0Du
#define DW_FORM_strp            0x0Eu
#define DW_FORM_udata           0x0Fu
#define DW_FORM_sec_offset      0x17u
#define DW_FORM_strx            0x1Au
#define DW_FORM_strp_sup        0x1Du
#define DW_FORM_data16          0x1Eu
#define DW_FORM_line_strp       0x1Fu
#define DW_FORM_implicit_const  0x21u
#define DW_FORM_strx1           0x25u
#define DW_FORM_strx2           0x26u
#define DW_FORM_strx3           0x27u
#define DW_FORM_strx4           0x28u

/* ---- Row flags bitmask ---- */

#define DL_FLAG_IS_STMT         0x01u
#define DL_FLAG_BASIC_BLOCK     0x02u
#define DL_FLAG_END_SEQUENCE    0x04u
#define DL_FLAG_PROLOGUE_END    0x08u
#define DL_FLAG_EPILOGUE_BEGIN  0x10u

/* ---- Structs ---- */

typedef struct {
    uint32_t off;
    uint32_t len;
    uint8_t src;
    uint8_t pad[3];
} dl_dir_entry_t;

typedef struct {
    uint32_t name_off;
    uint32_t name_len;
    uint8_t name_src;
    uint8_t has_md5;
    uint8_t pad[2];
    uint32_t dir_idx;
    uint64_t mtime;
    uint64_t size;
    uint8_t md5[16];
} dl_file_entry_t;

typedef struct {
    uint64_t content_type;
    uint64_t form;
} dl_fmt_entry_t;

typedef struct {
    uint8_t valid;
    uint8_t is_64bit;
    uint16_t version;
    uint8_t address_size;
    uint8_t segment_selector_size;
    uint8_t min_inst_len;
    uint8_t max_ops_per_inst;
    uint8_t default_is_stmt;
    uint8_t line_range;
    uint8_t opcode_base;
    uint8_t pad;
    int32_t line_base;
    uint64_t unit_length;
    uint64_t header_length;
    uint32_t unit_start;
    uint32_t unit_end;
    uint32_t program_start;
    uint32_t dir_format_count;
    uint32_t file_format_count;
    uint32_t dir_count;
    uint32_t file_count;
    uint8_t std_opcode_lengths[256];
} dl_header_t;

typedef struct {
    uint64_t address;
    uint32_t op_index;
    uint32_t file;
    uint32_t line;
    uint32_t column;
    uint32_t isa;
    uint32_t discriminator;
    uint8_t is_stmt;
    uint8_t basic_block;
    uint8_t end_sequence;
    uint8_t prologue_end;
    uint8_t epilogue_begin;
    uint8_t pad[3];
} dl_state_t;

typedef struct {
    uint64_t address;
    uint32_t op_index;
    uint32_t file;
    uint32_t line;
    uint32_t column;
    uint32_t isa;
    uint32_t discriminator;
    uint8_t flags;
    uint8_t pad[3];
} dl_row_t;

/* ---- Static module state ---- */

static uint8_t g_input_buf[DL_INPUT_BUF_SIZE];
static uint32_t g_input_len = 0u;

static uint8_t g_line_str_buf[DL_LINE_STR_BUF_SIZE];
static uint32_t g_line_str_len = 0u;

static uint8_t g_str_buf[DL_STR_BUF_SIZE];
static uint32_t g_str_len = 0u;

static uint8_t g_out_buf[DL_OUT_BUF_SIZE];
static uint32_t g_out_len = 0u;

static uint8_t g_default_addr_size = 4u;

static dl_header_t g_hdr;
static dl_dir_entry_t g_dirs[DL_MAX_DIRS];
static dl_file_entry_t g_files[DL_MAX_FILES];
static dl_fmt_entry_t g_dir_fmts[DL_MAX_FMT_ENTRIES];
static dl_fmt_entry_t g_file_fmts[DL_MAX_FMT_ENTRIES];

static dl_row_t g_rows[DL_MAX_ROWS];
static uint32_t g_row_count = 0u;
static uint32_t g_vm_steps = 0u;
static dl_row_t g_resolved;
static uint8_t g_resolved_valid = 0u;

static uint64_t g_last_leb_u = 0u;
static int64_t g_last_leb_s = 0;
static uint32_t g_last_leb_bytes = 0u;
static int32_t g_last_err = DL_OK;

/* ---- Freestanding memory helpers (no libc imports) ---- */

static void dl_memzero(void *dst, uint32_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void dl_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = src[i];
    }
}

static void dl_reset_all_state(void) {
    dl_memzero(&g_hdr, (uint32_t)sizeof(g_hdr));
    g_hdr.dir_count = 0u;
    g_hdr.file_count = 0u;
    g_row_count = 0u;
    g_vm_steps = 0u;
    g_resolved_valid = 0u;
    dl_memzero(&g_resolved, (uint32_t)sizeof(g_resolved));
    g_out_len = 0u;
    g_last_err = DL_OK;
}

/* ---- Little-endian integer readers ---- */

static int32_t dl_read_u8(const uint8_t *buf, uint32_t len, uint32_t *pos, uint8_t *out) {
    if (*pos >= len) {
        return DL_ERR_BOUNDS;
    }
    *out = buf[*pos];
    *pos += 1u;
    return DL_OK;
}

static int32_t dl_read_u16(const uint8_t *buf, uint32_t len, uint32_t *pos, uint16_t *out) {
    uint32_t p = *pos;
    if (len - p < 2u) {
        return DL_ERR_BOUNDS;
    }
    *out = (uint16_t)((uint16_t)buf[p] | ((uint16_t)buf[p + 1u] << 8));
    *pos = p + 2u;
    return DL_OK;
}

static int32_t dl_read_u32(const uint8_t *buf, uint32_t len, uint32_t *pos, uint32_t *out) {
    uint32_t p = *pos;
    if (len - p < 4u) {
        return DL_ERR_BOUNDS;
    }
    *out = ((uint32_t)buf[p]) |
           ((uint32_t)buf[p + 1u] << 8) |
           ((uint32_t)buf[p + 2u] << 16) |
           ((uint32_t)buf[p + 3u] << 24);
    *pos = p + 4u;
    return DL_OK;
}

static int32_t dl_read_u64(const uint8_t *buf, uint32_t len, uint32_t *pos, uint64_t *out) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    int32_t rc;
    rc = dl_read_u32(buf, len, pos, &lo);
    if (rc != DL_OK) {
        return rc;
    }
    rc = dl_read_u32(buf, len, pos, &hi);
    if (rc != DL_OK) {
        return rc;
    }
    *out = ((uint64_t)hi << 32) | (uint64_t)lo;
    return DL_OK;
}

static int32_t dl_read_offset(const uint8_t *buf, uint32_t len, uint32_t *pos, uint8_t is_64bit, uint64_t *out) {
    if (is_64bit) {
        return dl_read_u64(buf, len, pos, out);
    } else {
        uint32_t v = 0u;
        int32_t rc = dl_read_u32(buf, len, pos, &v);
        if (rc == DL_OK) {
            *out = (uint64_t)v;
        }
        return rc;
    }
}

/* ---- Overflow-safe ULEB128 and SLEB128 decoders ---- */

static int32_t dl_read_uleb128(const uint8_t *buf, uint32_t len, uint32_t *pos, uint64_t *out) {
    uint64_t result = 0u;
    uint32_t shift = 0u;
    uint32_t p = *pos;
    uint32_t count = 0u;

    for (;;) {
        uint8_t b;
        if (p >= len) {
            return DL_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;

        if (count == 10u) {
            /* 10th byte contributes only bit 63; bits 1..6 and continuation bit must be 0. */
            if ((b & 0xFEu) != 0u) {
                return DL_ERR_LEB_OVERFLOW;
            }
            result |= ((uint64_t)(b & 0x01u) << 63);
            *pos = p;
            *out = result;
            g_last_leb_bytes = count;
            return DL_OK;
        }

        result |= ((uint64_t)(b & 0x7Fu) << shift);
        if ((b & 0x80u) == 0u) {
            *pos = p;
            *out = result;
            g_last_leb_bytes = count;
            return DL_OK;
        }
        shift += 7u;
    }
}

static int32_t dl_read_sleb128(const uint8_t *buf, uint32_t len, uint32_t *pos, int64_t *out) {
    uint64_t result = 0u;
    uint32_t shift = 0u;
    uint32_t p = *pos;
    uint32_t count = 0u;

    for (;;) {
        uint8_t b;
        if (p >= len) {
            return DL_ERR_LEB_TRUNC;
        }
        b = buf[p++];
        count++;

        if (count == 10u) {
            /* 10th byte must have continuation clear and bits 0..6 all 0 or all 1. */
            if (b != 0x00u && b != 0x7Fu) {
                return DL_ERR_LEB_OVERFLOW;
            }
            result |= ((uint64_t)(b & 0x01u) << 63);
            *pos = p;
            *out = (int64_t)result;
            g_last_leb_bytes = count;
            return DL_OK;
        }

        result |= ((uint64_t)(b & 0x7Fu) << shift);
        shift += 7u;

        if ((b & 0x80u) == 0u) {
            if (shift < 64u && (b & 0x40u) != 0u) {
                result |= (~(uint64_t)0u) << shift;
            }
            *pos = p;
            *out = (int64_t)result;
            g_last_leb_bytes = count;
            return DL_OK;
        }
    }
}

static int32_t dl_read_cstr(const uint8_t *buf, uint32_t len, uint32_t *pos, uint32_t *out_off, uint32_t *out_len) {
    uint32_t start = *pos;
    uint32_t p = start;
    while (p < len) {
        if (buf[p] == 0u) {
            *out_off = start;
            *out_len = p - start;
            *pos = p + 1u;
            return DL_OK;
        }
        p++;
    }
    return DL_ERR_STRING_TERM;
}

static uint32_t dl_str_table_len(const uint8_t *buf, uint32_t buf_len, uint32_t off) {
    uint32_t p = off;
    if (off >= buf_len) {
        return 0u;
    }
    while (p < buf_len && buf[p] != 0u) {
        p++;
    }
    return p - off;
}

/* ---- DWARF v5 form reader ---- */

static int32_t dl_read_v5_str_form(
    const uint8_t *buf, uint32_t len, uint32_t *pos,
    uint64_t form, uint8_t is_64bit,
    uint32_t *out_off, uint32_t *out_len, uint8_t *out_src
) {
    int32_t rc;
    uint64_t off64 = 0u;

    if (form == DW_FORM_string) {
        rc = dl_read_cstr(buf, len, pos, out_off, out_len);
        if (rc != DL_OK) {
            return rc;
        }
        *out_src = DL_SRC_INLINE;
        return DL_OK;
    }
    if (form == DW_FORM_line_strp) {
        rc = dl_read_offset(buf, len, pos, is_64bit, &off64);
        if (rc != DL_OK) {
            return rc;
        }
        if (off64 >= (uint64_t)g_line_str_len) {
            *out_off = 0u;
            *out_len = 0u;
            *out_src = DL_SRC_LINE_STR;
            return DL_OK;
        }
        *out_off = (uint32_t)off64;
        *out_len = dl_str_table_len(g_line_str_buf, g_line_str_len, (uint32_t)off64);
        *out_src = DL_SRC_LINE_STR;
        return DL_OK;
    }
    if (form == DW_FORM_strp) {
        rc = dl_read_offset(buf, len, pos, is_64bit, &off64);
        if (rc != DL_OK) {
            return rc;
        }
        if (off64 >= (uint64_t)g_str_len) {
            *out_off = 0u;
            *out_len = 0u;
            *out_src = DL_SRC_STR;
            return DL_OK;
        }
        *out_off = (uint32_t)off64;
        *out_len = dl_str_table_len(g_str_buf, g_str_len, (uint32_t)off64);
        *out_src = DL_SRC_STR;
        return DL_OK;
    }
    if (form == DW_FORM_strp_sup) {
        rc = dl_read_offset(buf, len, pos, is_64bit, &off64);
        if (rc != DL_OK) {
            return rc;
        }
        *out_off = 0u;
        *out_len = 0u;
        *out_src = DL_SRC_NONE;
        return DL_OK;
    }
    return DL_ERR_FORM;
}

static int32_t dl_read_v5_udata_form(
    const uint8_t *buf, uint32_t len, uint32_t *pos,
    uint64_t form, uint64_t *out
) {
    uint8_t u8 = 0u;
    uint16_t u16 = 0u;
    uint32_t u32 = 0u;
    uint64_t u64 = 0u;
    int64_t s64 = 0;
    int32_t rc;

    switch ((uint32_t)form) {
    case DW_FORM_data1:
    case DW_FORM_flag:
        rc = dl_read_u8(buf, len, pos, &u8);
        if (rc == DL_OK) *out = (uint64_t)u8;
        return rc;
    case DW_FORM_data2:
        rc = dl_read_u16(buf, len, pos, &u16);
        if (rc == DL_OK) *out = (uint64_t)u16;
        return rc;
    case DW_FORM_data4:
        rc = dl_read_u32(buf, len, pos, &u32);
        if (rc == DL_OK) *out = (uint64_t)u32;
        return rc;
    case DW_FORM_data8:
        rc = dl_read_u64(buf, len, pos, &u64);
        if (rc == DL_OK) *out = u64;
        return rc;
    case DW_FORM_udata:
        return dl_read_uleb128(buf, len, pos, out);
    case DW_FORM_sdata:
        rc = dl_read_sleb128(buf, len, pos, &s64);
        if (rc == DL_OK) *out = (uint64_t)s64;
        return rc;
    case DW_FORM_implicit_const:
        *out = 0u;
        return DL_OK;
    default:
        return DL_ERR_FORM;
    }
}

static int32_t dl_skip_v5_form(
    const uint8_t *buf, uint32_t len, uint32_t *pos,
    uint64_t form, uint8_t is_64bit
) {
    uint64_t tmp = 0u;
    int64_t stmp = 0;
    uint32_t skip = 0u;
    uint8_t u8 = 0u;
    uint16_t u16 = 0u;
    uint32_t u32 = 0u;
    uint32_t dummy_off = 0u;
    uint32_t dummy_len = 0u;
    int32_t rc;

    switch ((uint32_t)form) {
    case DW_FORM_string:
        return dl_read_cstr(buf, len, pos, &dummy_off, &dummy_len);
    case DW_FORM_strp:
    case DW_FORM_line_strp:
    case DW_FORM_strp_sup:
    case DW_FORM_sec_offset:
        return dl_read_offset(buf, len, pos, is_64bit, &tmp);
    case DW_FORM_data1:
    case DW_FORM_flag:
    case DW_FORM_strx1:
        skip = 1u;
        break;
    case DW_FORM_data2:
    case DW_FORM_strx2:
        skip = 2u;
        break;
    case DW_FORM_strx3:
        skip = 3u;
        break;
    case DW_FORM_data4:
    case DW_FORM_strx4:
        skip = 4u;
        break;
    case DW_FORM_data8:
        skip = 8u;
        break;
    case DW_FORM_data16:
        skip = 16u;
        break;
    case DW_FORM_udata:
    case DW_FORM_strx:
        return dl_read_uleb128(buf, len, pos, &tmp);
    case DW_FORM_sdata:
        return dl_read_sleb128(buf, len, pos, &stmp);
    case DW_FORM_block1:
        rc = dl_read_u8(buf, len, pos, &u8);
        if (rc != DL_OK) return rc;
        skip = (uint32_t)u8;
        break;
    case DW_FORM_block2:
        rc = dl_read_u16(buf, len, pos, &u16);
        if (rc != DL_OK) return rc;
        skip = (uint32_t)u16;
        break;
    case DW_FORM_block4:
        rc = dl_read_u32(buf, len, pos, &u32);
        if (rc != DL_OK) return rc;
        skip = u32;
        break;
    case DW_FORM_block:
        rc = dl_read_uleb128(buf, len, pos, &tmp);
        if (rc != DL_OK) return rc;
        if (tmp > (uint64_t)(len - *pos)) return DL_ERR_BOUNDS;
        *pos += (uint32_t)tmp;
        return DL_OK;
    case DW_FORM_implicit_const:
        return DL_OK;
    default:
        return DL_ERR_FORM;
    }

    if (len - *pos < skip) {
        return DL_ERR_BOUNDS;
    }
    *pos += skip;
    return DL_OK;
}

/* ---- Header parser (DWARF v2/v3/v4 and v5) ---- */

static int32_t dl_parse_header_internal(uint32_t start_off) {
    const uint8_t *buf = g_input_buf;
    uint32_t len = g_input_len;
    uint32_t pos = start_off;
    uint32_t init_len32 = 0u;
    uint64_t unit_len = 0u;
    uint32_t unit_len_end = 0u;
    uint16_t version = 0u;
    uint64_t hdr_len = 0u;
    uint32_t hdr_end = 0u;
    uint32_t i;
    int32_t rc;

    dl_reset_all_state();

    if (start_off >= len) {
        return DL_ERR_BOUNDS;
    }

    rc = dl_read_u32(buf, len, &pos, &init_len32);
    if (rc != DL_OK) {
        return rc;
    }

    if (init_len32 == 0xFFFFFFFFu) {
        g_hdr.is_64bit = 1u;
        rc = dl_read_u64(buf, len, &pos, &unit_len);
        if (rc != DL_OK) {
            return rc;
        }
    } else if (init_len32 >= 0xFFFFFFF0u) {
        return DL_ERR_RESERVED_LEN;
    } else {
        g_hdr.is_64bit = 0u;
        unit_len = (uint64_t)init_len32;
    }

    if (unit_len > (uint64_t)(len - pos)) {
        return DL_ERR_BOUNDS;
    }
    unit_len_end = pos + (uint32_t)unit_len;

    rc = dl_read_u16(buf, unit_len_end, &pos, &version);
    if (rc != DL_OK) {
        return rc;
    }
    if (version < 2u || version > 5u) {
        return DL_ERR_VERSION;
    }

    g_hdr.unit_start = start_off;
    g_hdr.unit_end = unit_len_end;
    g_hdr.unit_length = unit_len;
    g_hdr.version = version;

    if (version >= 5u) {
        uint8_t addr_sz = 0u;
        uint8_t seg_sz = 0u;
        rc = dl_read_u8(buf, unit_len_end, &pos, &addr_sz);
        if (rc != DL_OK) return rc;
        rc = dl_read_u8(buf, unit_len_end, &pos, &seg_sz);
        if (rc != DL_OK) return rc;
        if (addr_sz != 4u && addr_sz != 8u) {
            return DL_ERR_ADDR_SIZE;
        }
        g_hdr.address_size = addr_sz;
        g_hdr.segment_selector_size = seg_sz;
    } else {
        g_hdr.address_size = g_default_addr_size;
        g_hdr.segment_selector_size = 0u;
    }

    rc = dl_read_offset(buf, unit_len_end, &pos, g_hdr.is_64bit, &hdr_len);
    if (rc != DL_OK) {
        return rc;
    }
    if (hdr_len > (uint64_t)(unit_len_end - pos)) {
        return DL_ERR_HEADER_LEN;
    }
    hdr_end = pos + (uint32_t)hdr_len;
    g_hdr.header_length = hdr_len;
    g_hdr.program_start = hdr_end;

    rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.min_inst_len);
    if (rc != DL_OK) return rc;
    if (g_hdr.min_inst_len == 0u) {
        return DL_ERR_MIN_INST_LEN;
    }

    if (version >= 4u) {
        rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.max_ops_per_inst);
        if (rc != DL_OK) return rc;
        if (g_hdr.max_ops_per_inst == 0u) {
            return DL_ERR_MAX_OPS;
        }
    } else {
        g_hdr.max_ops_per_inst = 1u;
    }

    rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.default_is_stmt);
    if (rc != DL_OK) return rc;
    g_hdr.default_is_stmt = g_hdr.default_is_stmt ? 1u : 0u;

    {
        uint8_t lb_raw = 0u;
        rc = dl_read_u8(buf, hdr_end, &pos, &lb_raw);
        if (rc != DL_OK) return rc;
        /* Convert raw byte to signed two's complement range [-128, 127]. */
        g_hdr.line_base = (lb_raw >= 128u) ? ((int32_t)lb_raw - 256) : (int32_t)lb_raw;
    }

    rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.line_range);
    if (rc != DL_OK) return rc;

    rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.opcode_base);
    if (rc != DL_OK) return rc;
    if (g_hdr.opcode_base == 0u) {
        return DL_ERR_OPCODE_BASE;
    }

    g_hdr.std_opcode_lengths[0] = 0u;
    for (i = 1u; i < (uint32_t)g_hdr.opcode_base; i++) {
        rc = dl_read_u8(buf, hdr_end, &pos, &g_hdr.std_opcode_lengths[i]);
        if (rc != DL_OK) return rc;
    }

    if (version >= 5u) {
        uint8_t dir_fmt_cnt = 0u;
        uint8_t file_fmt_cnt = 0u;
        uint64_t dirs_cnt = 0u;
        uint64_t files_cnt = 0u;
        uint32_t j;

        rc = dl_read_u8(buf, hdr_end, &pos, &dir_fmt_cnt);
        if (rc != DL_OK) return rc;
        if (dir_fmt_cnt > DL_MAX_FMT_ENTRIES) {
            return DL_ERR_CAPACITY;
        }
        g_hdr.dir_format_count = dir_fmt_cnt;
        for (i = 0u; i < (uint32_t)dir_fmt_cnt; i++) {
            rc = dl_read_uleb128(buf, hdr_end, &pos, &g_dir_fmts[i].content_type);
            if (rc != DL_OK) return rc;
            rc = dl_read_uleb128(buf, hdr_end, &pos, &g_dir_fmts[i].form);
            if (rc != DL_OK) return rc;
        }

        rc = dl_read_uleb128(buf, hdr_end, &pos, &dirs_cnt);
        if (rc != DL_OK) return rc;
        for (i = 0u; i < dirs_cnt; i++) {
            dl_dir_entry_t entry;
            dl_memzero(&entry, (uint32_t)sizeof(entry));
            for (j = 0u; j < (uint32_t)dir_fmt_cnt; j++) {
                uint64_t ct = g_dir_fmts[j].content_type;
                uint64_t fm = g_dir_fmts[j].form;
                if (ct == DW_LNCT_path) {
                    rc = dl_read_v5_str_form(buf, hdr_end, &pos, fm, g_hdr.is_64bit,
                                             &entry.off, &entry.len, &entry.src);
                    if (rc != DL_OK) return rc;
                } else {
                    rc = dl_skip_v5_form(buf, hdr_end, &pos, fm, g_hdr.is_64bit);
                    if (rc != DL_OK) return rc;
                }
            }
            if (g_hdr.dir_count < DL_MAX_DIRS) {
                g_dirs[g_hdr.dir_count++] = entry;
            }
        }

        rc = dl_read_u8(buf, hdr_end, &pos, &file_fmt_cnt);
        if (rc != DL_OK) return rc;
        if (file_fmt_cnt > DL_MAX_FMT_ENTRIES) {
            return DL_ERR_CAPACITY;
        }
        g_hdr.file_format_count = file_fmt_cnt;
        for (i = 0u; i < (uint32_t)file_fmt_cnt; i++) {
            rc = dl_read_uleb128(buf, hdr_end, &pos, &g_file_fmts[i].content_type);
            if (rc != DL_OK) return rc;
            rc = dl_read_uleb128(buf, hdr_end, &pos, &g_file_fmts[i].form);
            if (rc != DL_OK) return rc;
        }

        rc = dl_read_uleb128(buf, hdr_end, &pos, &files_cnt);
        if (rc != DL_OK) return rc;
        for (i = 0u; i < files_cnt; i++) {
            dl_file_entry_t fentry;
            dl_memzero(&fentry, (uint32_t)sizeof(fentry));
            for (j = 0u; j < (uint32_t)file_fmt_cnt; j++) {
                uint64_t ct = g_file_fmts[j].content_type;
                uint64_t fm = g_file_fmts[j].form;
                uint64_t val = 0u;
                if (ct == DW_LNCT_path) {
                    rc = dl_read_v5_str_form(buf, hdr_end, &pos, fm, g_hdr.is_64bit,
                                             &fentry.name_off, &fentry.name_len, &fentry.name_src);
                    if (rc != DL_OK) return rc;
                } else if (ct == DW_LNCT_directory_index) {
                    rc = dl_read_v5_udata_form(buf, hdr_end, &pos, fm, &val);
                    if (rc != DL_OK) return rc;
                    fentry.dir_idx = (uint32_t)val;
                } else if (ct == DW_LNCT_timestamp) {
                    rc = dl_read_v5_udata_form(buf, hdr_end, &pos, fm, &val);
                    if (rc != DL_OK) return rc;
                    fentry.mtime = val;
                } else if (ct == DW_LNCT_size) {
                    rc = dl_read_v5_udata_form(buf, hdr_end, &pos, fm, &val);
                    if (rc != DL_OK) return rc;
                    fentry.size = val;
                } else if (ct == DW_LNCT_MD5 && fm == DW_FORM_data16) {
                    if (hdr_end - pos < 16u) {
                        return DL_ERR_BOUNDS;
                    }
                    dl_copy_bytes(fentry.md5, buf + pos, 16u);
                    fentry.has_md5 = 1u;
                    pos += 16u;
                } else {
                    rc = dl_skip_v5_form(buf, hdr_end, &pos, fm, g_hdr.is_64bit);
                    if (rc != DL_OK) return rc;
                }
            }
            if (g_hdr.file_count < DL_MAX_FILES) {
                g_files[g_hdr.file_count++] = fentry;
            }
        }
    } else {
        /* DWARF v2/v3/v4 include_directories table */
        for (;;) {
            uint32_t off = 0u;
            uint32_t slen = 0u;
            if (pos >= hdr_end) {
                return DL_ERR_STRING_TERM;
            }
            if (buf[pos] == 0u) {
                pos += 1u;
                break;
            }
            rc = dl_read_cstr(buf, hdr_end, &pos, &off, &slen);
            if (rc != DL_OK) return rc;
            if (g_hdr.dir_count < DL_MAX_DIRS) {
                dl_dir_entry_t entry;
                entry.off = off;
                entry.len = slen;
                entry.src = DL_SRC_INLINE;
                entry.pad[0] = entry.pad[1] = entry.pad[2] = 0u;
                g_dirs[g_hdr.dir_count++] = entry;
            }
        }

        /* DWARF v2/v3/v4 file_names table */
        for (;;) {
            uint32_t off = 0u;
            uint32_t slen = 0u;
            uint64_t dir_idx = 0u;
            uint64_t mtime = 0u;
            uint64_t fsize = 0u;
            if (pos >= hdr_end) {
                return DL_ERR_STRING_TERM;
            }
            if (buf[pos] == 0u) {
                pos += 1u;
                break;
            }
            rc = dl_read_cstr(buf, hdr_end, &pos, &off, &slen);
            if (rc != DL_OK) return rc;
            rc = dl_read_uleb128(buf, hdr_end, &pos, &dir_idx);
            if (rc != DL_OK) return rc;
            rc = dl_read_uleb128(buf, hdr_end, &pos, &mtime);
            if (rc != DL_OK) return rc;
            rc = dl_read_uleb128(buf, hdr_end, &pos, &fsize);
            if (rc != DL_OK) return rc;

            if (g_hdr.file_count < DL_MAX_FILES) {
                dl_file_entry_t fentry;
                dl_memzero(&fentry, (uint32_t)sizeof(fentry));
                fentry.name_off = off;
                fentry.name_len = slen;
                fentry.name_src = DL_SRC_INLINE;
                fentry.dir_idx = (uint32_t)dir_idx;
                fentry.mtime = mtime;
                fentry.size = fsize;
                g_files[g_hdr.file_count++] = fentry;
            }
        }
    }

    g_hdr.valid = 1u;
    return DL_OK;
}

/* ---- Line-number program state machine VM ---- */

static void dl_state_reset(dl_state_t *st) {
    st->address = 0u;
    st->op_index = 0u;
    st->file = 1u;
    st->line = 1u;
    st->column = 0u;
    st->is_stmt = g_hdr.default_is_stmt;
    st->basic_block = 0u;
    st->end_sequence = 0u;
    st->prologue_end = 0u;
    st->epilogue_begin = 0u;
    st->isa = 0u;
    st->discriminator = 0u;
}

static uint8_t dl_state_flags(const dl_state_t *st) {
    uint8_t f = 0u;
    if (st->is_stmt) f |= DL_FLAG_IS_STMT;
    if (st->basic_block) f |= DL_FLAG_BASIC_BLOCK;
    if (st->end_sequence) f |= DL_FLAG_END_SEQUENCE;
    if (st->prologue_end) f |= DL_FLAG_PROLOGUE_END;
    if (st->epilogue_begin) f |= DL_FLAG_EPILOGUE_BEGIN;
    return f;
}

static void dl_advance_pc(dl_state_t *st, uint64_t op_advance) {
    uint64_t max_ops = (uint64_t)g_hdr.max_ops_per_inst;
    uint64_t min_len = (uint64_t)g_hdr.min_inst_len;
    if (max_ops == 1u) {
        st->address += op_advance * min_len;
        st->op_index = 0u;
    } else {
        uint64_t total = (uint64_t)st->op_index + op_advance;
        st->address += min_len * (total / max_ops);
        st->op_index = (uint32_t)(total % max_ops);
    }
}

static void dl_make_row(const dl_state_t *st, dl_row_t *row) {
    row->address = st->address;
    row->op_index = st->op_index;
    row->file = st->file;
    row->line = st->line;
    row->column = st->column;
    row->isa = st->isa;
    row->discriminator = st->discriminator;
    row->flags = dl_state_flags(st);
    row->pad[0] = row->pad[1] = row->pad[2] = 0u;
}

/*
 * Executes the line-number program.
 * If collect_rows != 0, stores emitted rows in g_rows[] up to DL_MAX_ROWS.
 * If match_mode != 0, resolves target_addr to g_resolved using sequence ranges:
 *   prev.address <= target_addr && target_addr < curr.address (with !prev.end_sequence).
 */
static int32_t dl_exec_vm(uint8_t collect_rows, uint8_t match_mode, uint64_t target_addr) {
    const uint8_t *buf = g_input_buf;
    uint32_t pos = g_hdr.program_start;
    uint32_t end = g_hdr.unit_end;
    dl_state_t st;
    dl_row_t prev_row;
    uint8_t have_prev = 0u;
    uint8_t found = 0u;
    uint32_t steps = 0u;
    int32_t rc;

    if (!g_hdr.valid) {
        return DL_ERR_NOT_PARSED;
    }

    if (collect_rows) {
        g_row_count = 0u;
    }
    if (match_mode) {
        g_resolved_valid = 0u;
        dl_memzero(&g_resolved, (uint32_t)sizeof(g_resolved));
    }

    dl_memzero(&prev_row, (uint32_t)sizeof(prev_row));
    dl_state_reset(&st);

    while (pos < end) {
        uint8_t opcode = 0u;
        uint8_t emit = 0u;
        uint8_t is_end_seq = 0u;

        if (steps >= DL_MAX_VM_STEPS) {
            return DL_ERR_STEP_LIMIT;
        }
        steps++;

        opcode = buf[pos++];

        if (opcode == 0u) {
            /* Extended opcode */
            uint64_t ext_len = 0u;
            uint32_t ext_end = 0u;
            uint8_t sub_op = 0u;

            rc = dl_read_uleb128(buf, end, &pos, &ext_len);
            if (rc != DL_OK) return rc;
            if (ext_len == 0u || ext_len > (uint64_t)(end - pos)) {
                return DL_ERR_EXT_OP_LEN;
            }
            ext_end = pos + (uint32_t)ext_len;
            sub_op = buf[pos++];

            if (sub_op == DW_LNE_end_sequence) {
                st.end_sequence = 1u;
                emit = 1u;
                is_end_seq = 1u;
            } else if (sub_op == DW_LNE_set_address) {
                if (g_hdr.address_size == 8u) {
                    uint64_t addr64 = 0u;
                    rc = dl_read_u64(buf, ext_end, &pos, &addr64);
                    if (rc != DL_OK) return rc;
                    st.address = addr64;
                } else {
                    uint32_t addr32 = 0u;
                    rc = dl_read_u32(buf, ext_end, &pos, &addr32);
                    if (rc != DL_OK) return rc;
                    st.address = (uint64_t)addr32;
                }
                st.op_index = 0u;
            } else if (sub_op == DW_LNE_define_file) {
                uint32_t off = 0u;
                uint32_t slen = 0u;
                uint64_t dir_idx = 0u;
                uint64_t mtime = 0u;
                uint64_t fsize = 0u;
                rc = dl_read_cstr(buf, ext_end, &pos, &off, &slen);
                if (rc != DL_OK) return rc;
                rc = dl_read_uleb128(buf, ext_end, &pos, &dir_idx);
                if (rc != DL_OK) return rc;
                rc = dl_read_uleb128(buf, ext_end, &pos, &mtime);
                if (rc != DL_OK) return rc;
                rc = dl_read_uleb128(buf, ext_end, &pos, &fsize);
                if (rc != DL_OK) return rc;
                if (g_hdr.file_count < DL_MAX_FILES) {
                    dl_file_entry_t fentry;
                    dl_memzero(&fentry, (uint32_t)sizeof(fentry));
                    fentry.name_off = off;
                    fentry.name_len = slen;
                    fentry.name_src = DL_SRC_INLINE;
                    fentry.dir_idx = (uint32_t)dir_idx;
                    fentry.mtime = mtime;
                    fentry.size = fsize;
                    g_files[g_hdr.file_count++] = fentry;
                }
            } else if (sub_op == DW_LNE_set_discriminator) {
                uint64_t disc = 0u;
                rc = dl_read_uleb128(buf, ext_end, &pos, &disc);
                if (rc != DL_OK) return rc;
                st.discriminator = (uint32_t)disc;
            }
            pos = ext_end;
        } else if (opcode < g_hdr.opcode_base) {
            /* Standard opcode */
            uint64_t uval = 0u;
            int64_t sval = 0;
            uint16_t u16 = 0u;

            switch (opcode) {
            case DW_LNS_copy:
                emit = 1u;
                break;
            case DW_LNS_advance_pc:
                rc = dl_read_uleb128(buf, end, &pos, &uval);
                if (rc != DL_OK) return rc;
                dl_advance_pc(&st, uval);
                break;
            case DW_LNS_advance_line:
                rc = dl_read_sleb128(buf, end, &pos, &sval);
                if (rc != DL_OK) return rc;
                st.line = (uint32_t)((int64_t)st.line + sval);
                break;
            case DW_LNS_set_file:
                rc = dl_read_uleb128(buf, end, &pos, &uval);
                if (rc != DL_OK) return rc;
                st.file = (uint32_t)uval;
                break;
            case DW_LNS_set_column:
                rc = dl_read_uleb128(buf, end, &pos, &uval);
                if (rc != DL_OK) return rc;
                st.column = (uint32_t)uval;
                break;
            case DW_LNS_negate_stmt:
                st.is_stmt = st.is_stmt ? 0u : 1u;
                break;
            case DW_LNS_set_basic_block:
                st.basic_block = 1u;
                break;
            case DW_LNS_const_add_pc: {
                uint32_t adj = (uint32_t)(255u - g_hdr.opcode_base);
                if (g_hdr.line_range == 0u) {
                    return DL_ERR_LINE_RANGE;
                }
                dl_advance_pc(&st, (uint64_t)(adj / (uint32_t)g_hdr.line_range));
                break;
            }
            case DW_LNS_fixed_advance_pc:
                rc = dl_read_u16(buf, end, &pos, &u16);
                if (rc != DL_OK) return rc;
                st.address += (uint64_t)u16;
                st.op_index = 0u;
                break;
            case DW_LNS_set_prologue_end:
                st.prologue_end = 1u;
                break;
            case DW_LNS_set_epilogue_begin:
                st.epilogue_begin = 1u;
                break;
            case DW_LNS_set_isa:
                rc = dl_read_uleb128(buf, end, &pos, &uval);
                if (rc != DL_OK) return rc;
                st.isa = (uint32_t)uval;
                break;
            default: {
                /* Unknown standard opcode: skip declared ULEB128 operands. */
                uint32_t op_cnt = (uint32_t)g_hdr.std_opcode_lengths[opcode];
                uint32_t k;
                for (k = 0u; k < op_cnt; k++) {
                    rc = dl_read_uleb128(buf, end, &pos, &uval);
                    if (rc != DL_OK) return rc;
                }
                break;
            }
            }
        } else {
            /* Special opcode */
            uint32_t adj = (uint32_t)(opcode - g_hdr.opcode_base);
            uint32_t op_adv;
            int32_t line_inc;

            if (g_hdr.line_range == 0u) {
                return DL_ERR_LINE_RANGE;
            }
            op_adv = adj / (uint32_t)g_hdr.line_range;
            line_inc = g_hdr.line_base + (int32_t)(adj % (uint32_t)g_hdr.line_range);

            dl_advance_pc(&st, (uint64_t)op_adv);
            st.line = (uint32_t)((int32_t)st.line + line_inc);
            emit = 1u;
        }

        if (emit) {
            dl_row_t curr;
            dl_make_row(&st, &curr);

            if (collect_rows && g_row_count < DL_MAX_ROWS) {
                g_rows[g_row_count++] = curr;
            }

            if (match_mode && !found) {
                if (have_prev && !(prev_row.flags & DL_FLAG_END_SEQUENCE)) {
                    if (prev_row.address <= target_addr && target_addr < curr.address) {
                        g_resolved = prev_row;
                        g_resolved_valid = 1u;
                        found = 1u;
                    }
                }
                if (is_end_seq) {
                    have_prev = 0u;
                } else {
                    prev_row = curr;
                    have_prev = 1u;
                }
            }

            if (is_end_seq) {
                dl_state_reset(&st);
            } else {
                st.basic_block = 0u;
                st.prologue_end = 0u;
                st.epilogue_begin = 0u;
                st.discriminator = 0u;
            }
        }
    }

    g_vm_steps = steps;
    if (match_mode) {
        return found ? DL_OK : DL_ERR_NOT_FOUND;
    }
    return DL_OK;
}

/* ---- String retrieval helper ---- */

static const uint8_t *dl_get_src_ptr(uint8_t src, uint32_t off, uint32_t len, uint32_t *out_len) {
    if (src == DL_SRC_INLINE) {
        if (off > g_input_len || len > g_input_len - off) {
            *out_len = 0u;
            return NULL;
        }
        *out_len = len;
        return g_input_buf + off;
    }
    if (src == DL_SRC_LINE_STR) {
        if (off > g_line_str_len || len > g_line_str_len - off) {
            *out_len = 0u;
            return NULL;
        }
        *out_len = len;
        return g_line_str_buf + off;
    }
    if (src == DL_SRC_STR) {
        if (off > g_str_len || len > g_str_len - off) {
            *out_len = 0u;
            return NULL;
        }
        *out_len = len;
        return g_str_buf + off;
    }
    *out_len = 0u;
    return NULL;
}

static uint8_t dl_is_abs_path(const uint8_t *s, uint32_t len) {
    if (len >= 1u && (s[0] == '/' || s[0] == '\\')) {
        return 1u;
    }
    if (len >= 3u && s[1] == ':' && (s[2] == '/' || s[2] == '\\')) {
        return 1u;
    }
    return 0u;
}

static int32_t dl_lookup_file_slot(uint32_t dwarf_file_index, uint32_t *out_slot) {
    if (!g_hdr.valid) {
        return DL_ERR_NOT_PARSED;
    }
    if (g_hdr.version >= 5u) {
        if (dwarf_file_index >= g_hdr.file_count) {
            return DL_ERR_FILE_INDEX;
        }
        *out_slot = dwarf_file_index;
        return DL_OK;
    }
    /* DWARF v2/v3/v4: 1-based file index */
    if (dwarf_file_index == 0u || dwarf_file_index > g_hdr.file_count) {
        return DL_ERR_FILE_INDEX;
    }
    *out_slot = dwarf_file_index - 1u;
    return DL_OK;
}

/* ---- Exported wasm32 ABI ---- */

WASM_EXPORT uint32_t dl_abi_version(void) {
    return DL_ABI_VERSION;
}

WASM_EXPORT uint32_t dl_input_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_input_buf;
}

WASM_EXPORT uint32_t dl_input_buf_cap(void) {
    return DL_INPUT_BUF_SIZE;
}

WASM_EXPORT uint32_t dl_line_str_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_line_str_buf;
}

WASM_EXPORT uint32_t dl_line_str_buf_cap(void) {
    return DL_LINE_STR_BUF_SIZE;
}

WASM_EXPORT uint32_t dl_str_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_str_buf;
}

WASM_EXPORT uint32_t dl_str_buf_cap(void) {
    return DL_STR_BUF_SIZE;
}

WASM_EXPORT uint32_t dl_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t dl_out_buf_len(void) {
    return g_out_len;
}

WASM_EXPORT int32_t dl_set_input_len(uint32_t len) {
    if (len > DL_INPUT_BUF_SIZE) {
        return DL_ERR_CAPACITY;
    }
    g_input_len = len;
    return DL_OK;
}

WASM_EXPORT int32_t dl_set_line_str_len(uint32_t len) {
    if (len > DL_LINE_STR_BUF_SIZE) {
        return DL_ERR_CAPACITY;
    }
    g_line_str_len = len;
    return DL_OK;
}

WASM_EXPORT int32_t dl_set_str_len(uint32_t len) {
    if (len > DL_STR_BUF_SIZE) {
        return DL_ERR_CAPACITY;
    }
    g_str_len = len;
    return DL_OK;
}

WASM_EXPORT int32_t dl_set_default_addr_size(uint32_t addr_size) {
    if (addr_size != 4u && addr_size != 8u) {
        return DL_ERR_ADDR_SIZE;
    }
    g_default_addr_size = (uint8_t)addr_size;
    return DL_OK;
}

WASM_EXPORT void dl_reset(void) {
    dl_reset_all_state();
}

WASM_EXPORT int32_t dl_get_last_err(void) {
    return g_last_err;
}

/* Standalone LEB128 decoder exports */

WASM_EXPORT int32_t dl_decode_uleb128(uint32_t offset, uint32_t max_len) {
    uint32_t pos = offset;
    uint32_t bound = g_input_len;
    int32_t rc;
    if (max_len > 0u && offset + max_len < bound && offset + max_len >= offset) {
        bound = offset + max_len;
    }
    g_last_leb_u = 0u;
    g_last_leb_bytes = 0u;
    rc = dl_read_uleb128(g_input_buf, bound, &pos, &g_last_leb_u);
    g_last_err = rc;
    return rc;
}

WASM_EXPORT int32_t dl_decode_sleb128(uint32_t offset, uint32_t max_len) {
    uint32_t pos = offset;
    uint32_t bound = g_input_len;
    int32_t rc;
    if (max_len > 0u && offset + max_len < bound && offset + max_len >= offset) {
        bound = offset + max_len;
    }
    g_last_leb_s = 0;
    g_last_leb_bytes = 0u;
    rc = dl_read_sleb128(g_input_buf, bound, &pos, &g_last_leb_s);
    g_last_err = rc;
    return rc;
}

WASM_EXPORT uint32_t dl_get_leb_u64_lo(void) {
    return (uint32_t)(g_last_leb_u & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_leb_u64_hi(void) {
    return (uint32_t)(g_last_leb_u >> 32);
}

WASM_EXPORT uint32_t dl_get_leb_s64_lo(void) {
    return (uint32_t)((uint64_t)g_last_leb_s & 0xFFFFFFFFu);
}

WASM_EXPORT int32_t dl_get_leb_s64_hi(void) {
    return (int32_t)((uint64_t)g_last_leb_s >> 32);
}

WASM_EXPORT uint32_t dl_get_leb_bytes_read(void) {
    return g_last_leb_bytes;
}

/* Header parsing and inspection exports */

WASM_EXPORT int32_t dl_parse_header(uint32_t start_off) {
    int32_t rc = dl_parse_header_internal(start_off);
    g_last_err = rc;
    return rc;
}

WASM_EXPORT uint32_t dl_get_version(void) {
    return (uint32_t)g_hdr.version;
}

WASM_EXPORT uint32_t dl_get_is_64bit(void) {
    return (uint32_t)g_hdr.is_64bit;
}

WASM_EXPORT uint32_t dl_get_unit_length_lo(void) {
    return (uint32_t)(g_hdr.unit_length & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_unit_length_hi(void) {
    return (uint32_t)(g_hdr.unit_length >> 32);
}

WASM_EXPORT uint32_t dl_get_addr_size(void) {
    return (uint32_t)g_hdr.address_size;
}

WASM_EXPORT uint32_t dl_get_seg_selector_size(void) {
    return (uint32_t)g_hdr.segment_selector_size;
}

WASM_EXPORT uint32_t dl_get_header_length_lo(void) {
    return (uint32_t)(g_hdr.header_length & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_header_length_hi(void) {
    return (uint32_t)(g_hdr.header_length >> 32);
}

WASM_EXPORT uint32_t dl_get_program_start(void) {
    return g_hdr.program_start;
}

WASM_EXPORT uint32_t dl_get_unit_end(void) {
    return g_hdr.unit_end;
}

WASM_EXPORT uint32_t dl_get_min_inst_len(void) {
    return (uint32_t)g_hdr.min_inst_len;
}

WASM_EXPORT uint32_t dl_get_max_ops_per_inst(void) {
    return (uint32_t)g_hdr.max_ops_per_inst;
}

WASM_EXPORT uint32_t dl_get_default_is_stmt(void) {
    return (uint32_t)g_hdr.default_is_stmt;
}

WASM_EXPORT int32_t dl_get_line_base(void) {
    return g_hdr.line_base;
}

WASM_EXPORT uint32_t dl_get_line_range(void) {
    return (uint32_t)g_hdr.line_range;
}

WASM_EXPORT uint32_t dl_get_opcode_base(void) {
    return (uint32_t)g_hdr.opcode_base;
}

WASM_EXPORT uint32_t dl_get_std_opcode_length(uint32_t opcode) {
    if (opcode >= g_hdr.opcode_base) {
        return 0u;
    }
    return (uint32_t)g_hdr.std_opcode_lengths[opcode];
}

WASM_EXPORT uint32_t dl_get_dir_count(void) {
    return g_hdr.dir_count;
}

WASM_EXPORT uint32_t dl_get_file_count(void) {
    return g_hdr.file_count;
}

WASM_EXPORT int32_t dl_get_dir_entry(uint32_t index) {
    uint32_t slen = 0u;
    const uint8_t *p;
    if (!g_hdr.valid) {
        return DL_ERR_NOT_PARSED;
    }
    if (index >= g_hdr.dir_count) {
        return DL_ERR_DIR_INDEX;
    }
    p = dl_get_src_ptr(g_dirs[index].src, g_dirs[index].off, g_dirs[index].len, &slen);
    if (!p && slen > 0u) {
        return DL_ERR_BOUNDS;
    }
    if (slen >= DL_OUT_BUF_SIZE) {
        slen = DL_OUT_BUF_SIZE - 1u;
    }
    if (slen > 0u) {
        dl_copy_bytes(g_out_buf, p, slen);
    }
    g_out_buf[slen] = 0u;
    g_out_len = slen;
    return (int32_t)slen;
}

WASM_EXPORT uint32_t dl_get_file_dir_idx(uint32_t dwarf_file_index) {
    uint32_t slot = 0u;
    if (dl_lookup_file_slot(dwarf_file_index, &slot) != DL_OK) {
        return 0xFFFFFFFFu;
    }
    return g_files[slot].dir_idx;
}

WASM_EXPORT uint32_t dl_get_file_mtime_lo(uint32_t dwarf_file_index) {
    uint32_t slot = 0u;
    if (dl_lookup_file_slot(dwarf_file_index, &slot) != DL_OK) {
        return 0u;
    }
    return (uint32_t)(g_files[slot].mtime & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_file_size_lo(uint32_t dwarf_file_index) {
    uint32_t slot = 0u;
    if (dl_lookup_file_slot(dwarf_file_index, &slot) != DL_OK) {
        return 0u;
    }
    return (uint32_t)(g_files[slot].size & 0xFFFFFFFFu);
}

WASM_EXPORT int32_t dl_format_file_path(uint32_t dwarf_file_index) {
    uint32_t slot = 0u;
    const dl_file_entry_t *fe;
    const uint8_t *name_p;
    uint32_t name_len = 0u;
    const uint8_t *dir_p = NULL;
    uint32_t dir_len = 0u;
    uint32_t out_pos = 0u;
    int32_t rc;

    rc = dl_lookup_file_slot(dwarf_file_index, &slot);
    if (rc != DL_OK) {
        g_last_err = rc;
        return rc;
    }

    fe = &g_files[slot];
    name_p = dl_get_src_ptr(fe->name_src, fe->name_off, fe->name_len, &name_len);
    if (!name_p && name_len > 0u) {
        return DL_ERR_BOUNDS;
    }

    if (name_p && !dl_is_abs_path(name_p, name_len)) {
        if (g_hdr.version >= 5u) {
            if (fe->dir_idx < g_hdr.dir_count) {
                dir_p = dl_get_src_ptr(g_dirs[fe->dir_idx].src,
                                       g_dirs[fe->dir_idx].off,
                                       g_dirs[fe->dir_idx].len, &dir_len);
            }
        } else {
            if (fe->dir_idx > 0u && fe->dir_idx <= g_hdr.dir_count) {
                uint32_t dslot = fe->dir_idx - 1u;
                dir_p = dl_get_src_ptr(g_dirs[dslot].src,
                                       g_dirs[dslot].off,
                                       g_dirs[dslot].len, &dir_len);
            }
        }
    }

    if (dir_p && dir_len > 0u) {
        uint32_t copy = dir_len;
        if (copy >= DL_OUT_BUF_SIZE) {
            copy = DL_OUT_BUF_SIZE - 1u;
        }
        dl_copy_bytes(g_out_buf, dir_p, copy);
        out_pos = copy;
        if (out_pos < DL_OUT_BUF_SIZE - 1u &&
            g_out_buf[out_pos - 1u] != '/' &&
            g_out_buf[out_pos - 1u] != '\\') {
            g_out_buf[out_pos++] = '/';
        }
    }

    if (name_p && name_len > 0u) {
        uint32_t avail = (DL_OUT_BUF_SIZE - 1u) - out_pos;
        uint32_t copy = (name_len < avail) ? name_len : avail;
        dl_copy_bytes(g_out_buf + out_pos, name_p, copy);
        out_pos += copy;
    }

    g_out_buf[out_pos] = 0u;
    g_out_len = out_pos;
    g_last_err = DL_OK;
    return (int32_t)out_pos;
}

/* VM execution and address resolution exports */

WASM_EXPORT int32_t dl_run_program(void) {
    int32_t rc = dl_exec_vm(1u, 0u, 0u);
    g_last_err = rc;
    return rc;
}

WASM_EXPORT uint32_t dl_get_vm_steps(void) {
    return g_vm_steps;
}

WASM_EXPORT uint32_t dl_get_row_count(void) {
    return g_row_count;
}

WASM_EXPORT uint32_t dl_get_row_addr_lo(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return (uint32_t)(g_rows[idx].address & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_row_addr_hi(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return (uint32_t)(g_rows[idx].address >> 32);
}

WASM_EXPORT uint32_t dl_get_row_file(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return g_rows[idx].file;
}

WASM_EXPORT uint32_t dl_get_row_line(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return g_rows[idx].line;
}

WASM_EXPORT uint32_t dl_get_row_col(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return g_rows[idx].column;
}

WASM_EXPORT uint32_t dl_get_row_flags(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return (uint32_t)g_rows[idx].flags;
}

WASM_EXPORT uint32_t dl_get_row_discriminator(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return g_rows[idx].discriminator;
}

WASM_EXPORT uint32_t dl_get_row_isa(uint32_t idx) {
    if (idx >= g_row_count) return 0u;
    return g_rows[idx].isa;
}

WASM_EXPORT int32_t dl_resolve_addr(uint32_t addr_lo, uint32_t addr_hi) {
    uint64_t target = ((uint64_t)addr_hi << 32) | (uint64_t)addr_lo;
    int32_t rc = dl_exec_vm(0u, 1u, target);
    g_last_err = rc;
    return rc;
}

WASM_EXPORT uint32_t dl_get_resolved_addr_lo(void) {
    return (uint32_t)(g_resolved.address & 0xFFFFFFFFu);
}

WASM_EXPORT uint32_t dl_get_resolved_addr_hi(void) {
    return (uint32_t)(g_resolved.address >> 32);
}

WASM_EXPORT uint32_t dl_get_resolved_file(void) {
    return g_resolved.file;
}

WASM_EXPORT uint32_t dl_get_resolved_line(void) {
    return g_resolved.line;
}

WASM_EXPORT uint32_t dl_get_resolved_col(void) {
    return g_resolved.column;
}

WASM_EXPORT uint32_t dl_get_resolved_is_stmt(void) {
    return (g_resolved.flags & DL_FLAG_IS_STMT) ? 1u : 0u;
}

WASM_EXPORT uint32_t dl_get_resolved_flags(void) {
    return (uint32_t)g_resolved.flags;
}

WASM_EXPORT uint32_t dl_get_resolved_isa(void) {
    return g_resolved.isa;
}

WASM_EXPORT uint32_t dl_get_resolved_discriminator(void) {
    return g_resolved.discriminator;
}

WASM_EXPORT uint32_t dl_get_resolved_op_index(void) {
    return g_resolved.op_index;
}
