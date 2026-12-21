/*
 * Freestanding zero-import C core for parsing Windows NT binary registry hives (regf).
 * Ported from src/nt/regfParser.ts so header validation, hbin cell decoding,
 * nk key reading, lf/lh/li/ri subkey list traversal, vk value extraction
 * (inline, normal, and db big-data segments), and integer value decoding run
 * in native WebAssembly.
 *
 * Build: tooling/build-regf-wasm.sh -> public/vibedos-wasm/vibe-regf.wasm
 */

#include <stdint.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define REGF_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define REGF_EXPORT
#endif

#define REGF_SIGNATURE      0x66676572u /* 'regf' LE */
#define HIVE_BINS_OFFSET    0x1000u
#define INVALID_CELL_OFFSET 0xffffffffu

#define SIG_NK 0x6b6eu /* 'nk' */
#define SIG_VK 0x6b76u /* 'vk' */
#define SIG_LF 0x666cu /* 'lf' */
#define SIG_LH 0x686cu /* 'lh' */
#define SIG_LI 0x696cu /* 'li' */
#define SIG_RI 0x6972u /* 'ri' */
#define SIG_DB 0x6264u /* 'db' */

#define NK_FLAG_COMP_NAME   0x0020u
#define VK_FLAG_COMP_NAME   0x0001u
#define VK_DATA_INLINE_MASK 0x80000000u
#define DB_SEGMENT_MAX      16344u

#define REGF_BUF_CAP     (2u * 1024u * 1024u) /* 2 MiB max input hive buffer */
#define REGF_OFFSETS_CAP 8192u                /* max collected subkey/value offsets */
#define REGF_DATA_CAP    (256u * 1024u)       /* 256 KiB max extracted vk payload */

static uint8_t  g_buf[REGF_BUF_CAP];
static uint32_t g_buf_len = 0;
static uint32_t g_offsets[REGF_OFFSETS_CAP];
static uint8_t  g_data[REGF_DATA_CAP];

/* Structured output registers for header / cell / nk / vk queries */
typedef struct {
    uint32_t primary_seq;
    uint32_t secondary_seq;
    uint32_t filetime_lo;
    uint32_t filetime_hi;
    uint32_t major_version;
    uint32_t minor_version;
    uint32_t file_type;
    uint32_t file_format;
    uint32_t root_cell_offset;
    uint32_t hive_bins_data_size;
    uint32_t clustering_factor;
    uint32_t file_name_off;
    uint32_t file_name_max_bytes;
} RegfHeaderOut;

typedef struct {
    uint32_t payload_offset;
    uint32_t payload_length;
} RegfCellOut;

typedef struct {
    uint32_t flags;
    uint32_t filetime_lo;
    uint32_t filetime_hi;
    uint32_t subkeys_count;
    uint32_t subkeys_list_offset;
    uint32_t values_count;
    uint32_t values_list_offset;
    uint32_t name_offset;
    uint32_t name_length;
    uint32_t name_is_ascii;
} RegfNkOut;

typedef struct {
    uint32_t raw_type;
    uint32_t flags;
    uint32_t name_offset;
    uint32_t name_length;
    uint32_t name_is_ascii;
    uint32_t data_length;
    uint32_t data_in_scratch; /* 1 if copied into g_data, 0 if empty */
    uint32_t skipped;         /* 1 if cell/data lookup failed */
} RegfVkOut;

static RegfHeaderOut g_header;
static RegfCellOut   g_cell;
static RegfNkOut     g_nk;
static RegfVkOut     g_vk;
static uint32_t      g_skipped_cells = 0;

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static int32_t read_i32_le(const uint8_t *p) {
    return (int32_t)read_u32_le(p);
}

static uint32_t read_u32_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24)
         | ((uint32_t)p[1] << 16)
         | ((uint32_t)p[2] << 8)
         | (uint32_t)p[3];
}

static void copy_u8(uint8_t *dst, const uint8_t *src, uint32_t n) {
    for (uint32_t i = 0; i < n; ++i) {
        dst[i] = src[i];
    }
}

static int get_cell_payload_internal(uint32_t cell_offset, uint32_t *out_off, uint32_t *out_len) {
    if (cell_offset == INVALID_CELL_OFFSET || cell_offset > 0x7fffffffu) return 0;
    if (cell_offset > UINT32_MAX - HIVE_BINS_OFFSET) return 0;
    uint32_t file_offset = HIVE_BINS_OFFSET + cell_offset;
    if (file_offset < HIVE_BINS_OFFSET || file_offset > g_buf_len || (g_buf_len - file_offset) < 4u) {
        return 0;
    }
    int32_t raw_size = read_i32_le(g_buf + file_offset);
    /* Allocated cells store negative sizes; positive or zero sizes mark free/invalid cells. */
    if (raw_size >= 0) return 0;
    uint32_t total_size = (uint32_t)(-(int64_t)raw_size);
    if (total_size < 4u || total_size > (g_buf_len - file_offset)) return 0;
    *out_off = file_offset + 4u;
    *out_len = total_size - 4u;
    return 1;
}

static uint32_t collect_subkey_offsets_internal(uint32_t list_cell_offset, uint32_t depth, uint32_t count_so_far) {
    if (depth > 8u) return count_so_far;
    uint32_t cell_off = 0, cell_len = 0;
    if (!get_cell_payload_internal(list_cell_offset, &cell_off, &cell_len) || cell_len < 4u) {
        g_skipped_cells++;
        return count_so_far;
    }
    uint16_t sig = read_u16_le(g_buf + cell_off);
    uint16_t entry_count = read_u16_le(g_buf + cell_off + 2u);

    if (sig == SIG_LF || sig == SIG_LH) {
        uint32_t max_entries = (cell_len - 4u) / 8u;
        if (entry_count < max_entries) max_entries = entry_count;
        for (uint32_t i = 0; i < max_entries && count_so_far < REGF_OFFSETS_CAP; ++i) {
            g_offsets[count_so_far++] = read_u32_le(g_buf + cell_off + 4u + i * 8u);
        }
    } else if (sig == SIG_LI) {
        uint32_t max_entries = (cell_len - 4u) / 4u;
        if (entry_count < max_entries) max_entries = entry_count;
        for (uint32_t i = 0; i < max_entries && count_so_far < REGF_OFFSETS_CAP; ++i) {
            g_offsets[count_so_far++] = read_u32_le(g_buf + cell_off + 4u + i * 4u);
        }
    } else if (sig == SIG_RI) {
        uint32_t max_entries = (cell_len - 4u) / 4u;
        if (entry_count < max_entries) max_entries = entry_count;
        for (uint32_t i = 0; i < max_entries && count_so_far < REGF_OFFSETS_CAP; ++i) {
            uint32_t child_list = read_u32_le(g_buf + cell_off + 4u + i * 4u);
            count_so_far = collect_subkey_offsets_internal(child_list, depth + 1u, count_so_far);
        }
    } else {
        g_skipped_cells++;
    }
    return count_so_far;
}

static uint32_t read_big_data_internal(uint32_t db_off, uint32_t db_len, uint32_t expected_size) {
    if (db_len < 8u) return 0;
    if (read_u16_le(g_buf + db_off) != SIG_DB) return 0;
    uint16_t seg_count = read_u16_le(g_buf + db_off + 2u);
    uint32_t seg_list_off = read_u32_le(g_buf + db_off + 4u);
    uint32_t list_off = 0, list_len = 0;
    if (!get_cell_payload_internal(seg_list_off, &list_off, &list_len)) return 0;
    if (list_len < (uint32_t)seg_count * 4u) return 0;

    uint32_t cap = expected_size;
    if (cap > REGF_DATA_CAP) cap = REGF_DATA_CAP;
    uint32_t written = 0;
    for (uint32_t i = 0; i < seg_count && written < cap; ++i) {
        uint32_t chunk_cell_off = read_u32_le(g_buf + list_off + i * 4u);
        uint32_t c_off = 0, c_len = 0;
        if (!get_cell_payload_internal(chunk_cell_off, &c_off, &c_len)) break;
        uint32_t copy_len = DB_SEGMENT_MAX;
        if (c_len < copy_len) copy_len = c_len;
        if ((cap - written) < copy_len) copy_len = cap - written;
        copy_u8(g_data + written, g_buf + c_off, copy_len);
        written += copy_len;
    }
    return written;
}

/* Public ABI */

REGF_EXPORT uint32_t regf_get_version(void) {
    return 0x00010000u;
}

REGF_EXPORT uint32_t regf_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_buf;
}

REGF_EXPORT uint32_t regf_buf_cap(void) {
    return REGF_BUF_CAP;
}

REGF_EXPORT uint32_t regf_set_buf_len(uint32_t len) {
    g_buf_len = (len <= REGF_BUF_CAP) ? len : REGF_BUF_CAP;
    g_skipped_cells = 0;
    return g_buf_len;
}

REGF_EXPORT uint32_t regf_offsets_ptr(void) {
    return (uint32_t)(uintptr_t)g_offsets;
}

REGF_EXPORT uint32_t regf_data_ptr(void) {
    return (uint32_t)(uintptr_t)g_data;
}

REGF_EXPORT uint32_t regf_header_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_header;
}

REGF_EXPORT uint32_t regf_cell_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cell;
}

REGF_EXPORT uint32_t regf_nk_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_nk;
}

REGF_EXPORT uint32_t regf_vk_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_vk;
}

REGF_EXPORT uint32_t regf_get_skipped_cells(void) {
    return g_skipped_cells;
}

REGF_EXPORT uint32_t regf_is_hive(void) {
    if (g_buf_len < HIVE_BINS_OFFSET) return 0;
    return read_u32_le(g_buf) == REGF_SIGNATURE ? 1u : 0u;
}

REGF_EXPORT uint32_t regf_parse_header(void) {
    if (!regf_is_hive()) return 0;
    g_header.primary_seq = read_u32_le(g_buf + 0x04u);
    g_header.secondary_seq = read_u32_le(g_buf + 0x08u);
    g_header.filetime_lo = read_u32_le(g_buf + 0x0cu);
    g_header.filetime_hi = read_u32_le(g_buf + 0x10u);
    g_header.major_version = read_u32_le(g_buf + 0x14u);
    g_header.minor_version = read_u32_le(g_buf + 0x18u);
    g_header.file_type = read_u32_le(g_buf + 0x1cu);
    g_header.file_format = read_u32_le(g_buf + 0x20u);
    g_header.root_cell_offset = read_u32_le(g_buf + 0x24u);
    g_header.hive_bins_data_size = read_u32_le(g_buf + 0x28u);
    g_header.clustering_factor = read_u32_le(g_buf + 0x2cu);
    g_header.file_name_off = 0x30u;
    g_header.file_name_max_bytes = 64u;
    return 1u;
}

REGF_EXPORT uint32_t regf_get_cell_payload(uint32_t cell_offset) {
    uint32_t off = 0, len = 0;
    if (!get_cell_payload_internal(cell_offset, &off, &len)) return 0;
    g_cell.payload_offset = off;
    g_cell.payload_length = len;
    return 1u;
}

REGF_EXPORT uint32_t regf_read_nk(uint32_t cell_offset) {
    uint32_t off = 0, len = 0;
    if (!get_cell_payload_internal(cell_offset, &off, &len) || len < 0x4cu) return 0;
    if (read_u16_le(g_buf + off) != SIG_NK) return 0;
    uint16_t flags = read_u16_le(g_buf + off + 0x02u);
    uint16_t name_len = read_u16_le(g_buf + off + 0x48u);

    g_nk.flags = flags;
    g_nk.filetime_lo = read_u32_le(g_buf + off + 0x04u);
    g_nk.filetime_hi = read_u32_le(g_buf + off + 0x08u);
    g_nk.subkeys_count = read_u32_le(g_buf + off + 0x14u);
    g_nk.subkeys_list_offset = read_u32_le(g_buf + off + 0x1cu);
    g_nk.values_count = read_u32_le(g_buf + off + 0x24u);
    g_nk.values_list_offset = read_u32_le(g_buf + off + 0x28u);
    g_nk.name_is_ascii = (flags & NK_FLAG_COMP_NAME) ? 1u : 0u;
    if (name_len > 0u && 0x4cu + (uint32_t)name_len <= len) {
        g_nk.name_offset = off + 0x4cu;
        g_nk.name_length = name_len;
    } else {
        g_nk.name_offset = 0u;
        g_nk.name_length = 0u;
    }
    return 1u;
}

REGF_EXPORT uint32_t regf_collect_subkey_offsets(uint32_t list_cell_offset) {
    return collect_subkey_offsets_internal(list_cell_offset, 0u, 0u);
}

REGF_EXPORT uint32_t regf_read_vk(uint32_t cell_offset) {
    uint32_t off = 0, len = 0;
    g_vk.raw_type = 0;
    g_vk.flags = 0;
    g_vk.name_offset = 0;
    g_vk.name_length = 0;
    g_vk.name_is_ascii = 0;
    g_vk.data_length = 0;
    g_vk.data_in_scratch = 0;
    g_vk.skipped = 0;

    if (!get_cell_payload_internal(cell_offset, &off, &len) || len < 20u) {
        g_vk.skipped = 1;
        g_skipped_cells++;
        return 0;
    }
    if (read_u16_le(g_buf + off) != SIG_VK) {
        g_vk.skipped = 1;
        g_skipped_cells++;
        return 0;
    }

    uint16_t name_len = read_u16_le(g_buf + off + 0x02u);
    uint32_t raw_data_size = read_u32_le(g_buf + off + 0x04u);
    uint32_t data_offset = read_u32_le(g_buf + off + 0x08u);
    uint32_t raw_type = read_u32_le(g_buf + off + 0x0cu);
    uint16_t flags = read_u16_le(g_buf + off + 0x10u);

    g_vk.raw_type = raw_type;
    g_vk.flags = flags;
    g_vk.name_is_ascii = (flags & VK_FLAG_COMP_NAME) ? 1u : 0u;
    if (name_len > 0u && 0x14u + (uint32_t)name_len <= len) {
        g_vk.name_offset = off + 0x14u;
        g_vk.name_length = name_len;
    }

    uint32_t is_inline = (raw_data_size & VK_DATA_INLINE_MASK) != 0u;
    uint32_t data_size = raw_data_size & 0x7fffffffu;

    if (data_size == 0u) {
        g_vk.data_length = 0u;
        g_vk.data_in_scratch = 0u;
        return 1u;
    }

    if (is_inline) {
        uint32_t inline_len = data_size < 4u ? data_size : 4u;
        copy_u8(g_data, g_buf + off + 0x08u, inline_len);
        g_vk.data_length = inline_len;
        g_vk.data_in_scratch = 1u;
        return 1u;
    }

    uint32_t d_off = 0, d_len = 0;
    if (!get_cell_payload_internal(data_offset, &d_off, &d_len)) {
        g_vk.skipped = 1;
        g_skipped_cells++;
        g_vk.data_length = 0u;
        g_vk.data_in_scratch = 0u;
        return 1u;
    }

    if (data_size > DB_SEGMENT_MAX && d_len >= 8u && read_u16_le(g_buf + d_off) == SIG_DB) {
        uint32_t written = read_big_data_internal(d_off, d_len, data_size);
        g_vk.data_length = written;
        g_vk.data_in_scratch = written > 0u ? 1u : 0u;
        return 1u;
    }

    uint32_t copy_len = data_size;
    if (d_len < copy_len) copy_len = d_len;
    if (REGF_DATA_CAP < copy_len) copy_len = REGF_DATA_CAP;
    copy_u8(g_data, g_buf + d_off, copy_len);
    g_vk.data_length = copy_len;
    g_vk.data_in_scratch = 1u;
    return 1u;
}

REGF_EXPORT uint32_t regf_decode_dword_le(uint32_t data_len) {
    if (data_len < 4u) return 0u;
    return read_u32_le(g_data);
}

REGF_EXPORT uint32_t regf_decode_dword_be(uint32_t data_len) {
    if (data_len < 4u) return 0u;
    return read_u32_be(g_data);
}
