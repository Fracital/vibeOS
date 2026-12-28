/*
 * Standalone freestanding wasm32 Microsoft PE/COFF executable image parser
 * and validator.
 *
 * Backing libraries:
 *   - imagehlp.dll (ImageNtHeader, ImageDirectoryEntryToData, ImageRvaToVa,
 *                   ImageRvaToSection, CheckSumMappedFile, MapFileAndCheckSum)
 *   - dbghelp.dll  (ImageNtHeader, ImageRvaToVa, ImageDirectoryEntryToDataEx)
 *   - ntdll.dll    (RtlImageNtHeader, RtlImageNtHeaderEx, RtlImageRvaToVa,
 *                   RtlImageDirectoryEntryToData, Ldr PE validation)
 *
 * Specification origins:
 *   - Microsoft PE Format Specification (PE32 magic 0x010B, PE32+ magic 0x020B)
 *   - IMAGE_DOS_HEADER (MZ signature 0x5A4D, e_lfanew)
 *   - IMAGE_NT_HEADERS (PE\0\0 signature 0x00004550)
 *   - IMAGE_FILE_HEADER (20 bytes)
 *   - IMAGE_OPTIONAL_HEADER32 (96 bytes fixed + DataDirectory[16])
 *   - IMAGE_OPTIONAL_HEADER64 (112 bytes fixed + DataDirectory[16])
 *   - IMAGE_SECTION_HEADER (40 bytes)
 *   - IMAGE_EXPORT_DIRECTORY (40 bytes, ordinal/name/forwarder)
 *   - IMAGE_IMPORT_DESCRIPTOR (20 bytes, INT/ILT/IAT, ordinal vs name hint)
 *   - PE CheckSum (16-bit one's complement folding skipping CheckSum field
 *                  + 32-bit file length)
 *   - Attribute Certificate Table (IMAGE_DIRECTORY_ENTRY_SECURITY, file offset,
 *     8-byte aligned WIN_CERTIFICATE records)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (unsigned BYTE for 8-bit JS wasm ABI safety) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Version and constants ---- */

#define PE_MODULE_VERSION         0x00010000u

#define PE_DOS_SIGNATURE          0x5A4Du      /* "MZ" */
#define PE_NT_SIGNATURE           0x00004550u  /* "PE\0\0" */
#define PE_OPT_MAGIC_PE32         0x010Bu
#define PE_OPT_MAGIC_PE32PLUS     0x020Bu

#define PE_DOS_HEADER_MIN_SIZE    64u
#define PE_FILE_HEADER_SIZE       20u
#define PE_OPT32_FIXED_SIZE       96u
#define PE_OPT64_FIXED_SIZE       112u
#define PE_DATA_DIR_ENTRY_SIZE    8u
#define PE_NUM_DATA_DIRS          16u
#define PE_SECTION_HEADER_SIZE    40u
#define PE_EXPORT_DIR_SIZE        40u
#define PE_IMPORT_DESC_SIZE       20u
#define PE_WIN_CERT_HDR_SIZE      8u
#define PE_CHECKSUM_FIELD_OFFSET  64u

#define PE_ORDINAL_FLAG32         0x80000000u
#define PE_ORDINAL_FLAG64         0x8000000000000000ULL

#define PE_MAX_SECTIONS           96u
#define PE_MAX_IMPORT_DESCS       256u
#define PE_MAX_IMPORT_THUNKS      4096u
#define PE_MAX_EXPORTS            8192u
#define PE_MAX_CERTS              64u

/* ---- Data directory indices ---- */

#define PE_DIR_EXPORT             0u
#define PE_DIR_IMPORT             1u
#define PE_DIR_RESOURCE           2u
#define PE_DIR_EXCEPTION          3u
#define PE_DIR_SECURITY           4u
#define PE_DIR_BASERELOC          5u
#define PE_DIR_DEBUG              6u
#define PE_DIR_ARCHITECTURE       7u
#define PE_DIR_GLOBALPTR          8u
#define PE_DIR_TLS                9u
#define PE_DIR_LOAD_CONFIG        10u
#define PE_DIR_BOUND_IMPORT       11u
#define PE_DIR_IAT                12u
#define PE_DIR_DELAY_IMPORT       13u
#define PE_DIR_COM_DESCRIPTOR     14u
#define PE_DIR_RESERVED           15u

/* ---- Machine types ---- */

#define PE_MACHINE_UNKNOWN        0x0000u
#define PE_MACHINE_I386           0x014Cu
#define PE_MACHINE_ARM            0x01C0u
#define PE_MACHINE_ARMNT          0x01C4u
#define PE_MACHINE_IA64           0x0200u
#define PE_MACHINE_AMD64          0x8664u
#define PE_MACHINE_ARM64          0xAA64u

/* ---- Error / status codes ---- */

#define PE_OK                     0
#define PE_ERR_PARAM             (-1)
#define PE_ERR_NOT_PARSED        (-2)
#define PE_ERR_TRUNCATED         (-3)
#define PE_ERR_BAD_DOS_SIG       (-4)
#define PE_ERR_BAD_LFANEW        (-5)
#define PE_ERR_BAD_PE_SIG        (-6)
#define PE_ERR_BAD_OPT_SIZE      (-7)
#define PE_ERR_BAD_OPT_MAGIC     (-8)
#define PE_ERR_BAD_SECTIONS      (-9)
#define PE_ERR_BAD_ALIGNMENT     (-10)
#define PE_ERR_BAD_SIZE_OF_HDRS  (-11)
#define PE_ERR_SECTION_OOB       (-12)
#define PE_ERR_DIR_OOB           (-13)
#define PE_ERR_NOT_FOUND         (-14)
#define PE_ERR_NO_DIR            (-15)
#define PE_ERR_BAD_INDEX         (-16)
#define PE_ERR_BAD_RVA           (-17)
#define PE_ERR_BAD_OFFSET        (-18)
#define PE_ERR_BAD_CERT          (-19)
#define PE_ERR_BUF_SMALL         (-20)
#define PE_ERR_BAD_EXPORT        (-21)
#define PE_ERR_BAD_IMPORT        (-22)
#define PE_ERR_CHECKSUM_MISMATCH (-23)

/* ---- Static buffers (keep large buffers off 64 KiB wasm32 stack) ---- */

#define PE_IMAGE_BUF_CAP          262144u   /* 256 KiB */
#define PE_OUT_BUF_CAP            4096u     /* 4 KiB */

static BYTE g_image_buf[PE_IMAGE_BUF_CAP];
static BYTE g_out_buf[PE_OUT_BUF_CAP];
static DWORD g_image_size = 0u;

/* ---- Parsed image state ---- */

typedef struct {
    DWORD virtual_address;
    DWORD size;
} PeDataDir;

typedef struct {
    BYTE  name[9];
    DWORD virtual_size;
    DWORD virtual_address;
    DWORD size_of_raw_data;
    DWORD pointer_to_raw_data;
    DWORD pointer_to_relocations;
    DWORD pointer_to_linenumbers;
    WORD  number_of_relocations;
    WORD  number_of_linenumbers;
    DWORD characteristics;
} PeSection;

typedef struct {
    int   valid;
    DWORD file_size;
    DWORD e_lfanew;
    DWORD pe_offset;
    DWORD file_hdr_offset;
    DWORD opt_hdr_offset;
    DWORD section_table_offset;

    /* IMAGE_FILE_HEADER */
    WORD  machine;
    WORD  number_of_sections;
    DWORD time_date_stamp;
    DWORD pointer_to_symbol_table;
    DWORD number_of_symbols;
    WORD  size_of_optional_header;
    WORD  characteristics;

    /* IMAGE_OPTIONAL_HEADER32 / 64 */
    WORD  opt_magic;
    int   is_pe64;
    BYTE  major_linker_version;
    BYTE  minor_linker_version;
    DWORD size_of_code;
    DWORD size_of_initialized_data;
    DWORD size_of_uninitialized_data;
    DWORD address_of_entry_point;
    DWORD base_of_code;
    DWORD base_of_data; /* PE32 only; 0 for PE32+ */
    QWORD image_base;
    DWORD section_alignment;
    DWORD file_alignment;
    WORD  major_os_version;
    WORD  minor_os_version;
    WORD  major_image_version;
    WORD  minor_image_version;
    WORD  major_subsystem_version;
    WORD  minor_subsystem_version;
    DWORD win32_version_value;
    DWORD size_of_image;
    DWORD size_of_headers;
    DWORD checksum_header;
    DWORD checksum_computed;
    WORD  subsystem;
    WORD  dll_characteristics;
    QWORD size_of_stack_reserve;
    QWORD size_of_stack_commit;
    QWORD size_of_heap_reserve;
    QWORD size_of_heap_commit;
    DWORD loader_flags;
    DWORD number_of_rva_and_sizes;
    DWORD data_dir_count; /* min(number_of_rva_and_sizes, 16) that fit */

    PeDataDir data_dirs[PE_NUM_DATA_DIRS];
    PeSection sections[PE_MAX_SECTIONS];

    /* Export directory cache */
    int   has_exports;
    DWORD export_dir_rva;
    DWORD export_dir_size;
    DWORD export_characteristics;
    DWORD export_timestamp;
    WORD  export_major_version;
    WORD  export_minor_version;
    DWORD export_name_rva;
    DWORD export_base;
    DWORD export_num_functions;
    DWORD export_num_names;
    DWORD export_addr_functions_rva;
    DWORD export_addr_names_rva;
    DWORD export_addr_ordinals_rva;

    /* Import directory cache */
    int   has_imports;
    DWORD import_dir_rva;
    DWORD import_dir_size;
    DWORD import_desc_count;
} PeState;

static PeState g_pe;

/* ---- Low-level freestanding helpers (no libc imports) ---- */

INTERNAL void pe_zero_bytes(void *ptr, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void pe_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL WORD rd_u16(const BYTE *buf, DWORD off) {
    return (WORD)((WORD)buf[off] | ((WORD)buf[off + 1u] << 8));
}

INTERNAL DWORD rd_u32(const BYTE *buf, DWORD off) {
    return ((DWORD)buf[off]) |
           ((DWORD)buf[off + 1u] << 8) |
           ((DWORD)buf[off + 2u] << 16) |
           ((DWORD)buf[off + 3u] << 24);
}

INTERNAL QWORD rd_u64(const BYTE *buf, DWORD off) {
    QWORD lo = (QWORD)rd_u32(buf, off);
    QWORD hi = (QWORD)rd_u32(buf, off + 4u);
    return lo | (hi << 32);
}

INTERNAL void wr_u32(BYTE *buf, DWORD off, DWORD val) {
    buf[off]      = (BYTE)(val & 0xFFu);
    buf[off + 1u] = (BYTE)((val >> 8) & 0xFFu);
    buf[off + 2u] = (BYTE)((val >> 16) & 0xFFu);
    buf[off + 3u] = (BYTE)((val >> 24) & 0xFFu);
}

INTERNAL void wr_u64(BYTE *buf, DWORD off, QWORD val) {
    wr_u32(buf, off, (DWORD)(val & 0xFFFFFFFFu));
    wr_u32(buf, off + 4u, (DWORD)(val >> 32));
}

INTERNAL int range_ok(DWORD base, DWORD len, DWORD total) {
    if (base > total) {
        return 0;
    }
    if (len > total - base) {
        return 0;
    }
    return 1;
}

INTERNAL int is_power_of_two(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

INTERNAL BYTE ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL DWORD copy_cstr_bounded(const BYTE *src, DWORD file_size, DWORD off,
                                 BYTE *dst, DWORD dst_cap) {
    DWORD i = 0u;
    if (dst_cap == 0u || off >= file_size) {
        if (dst_cap > 0u) {
            dst[0] = 0u;
        }
        return 0u;
    }
    while (off + i < file_size && i + 1u < dst_cap) {
        BYTE c = src[off + i];
        if (c == 0u) {
            break;
        }
        dst[i] = c;
        i++;
    }
    dst[i] = 0u;
    return i;
}

INTERNAL int cstr_len_bounded(const BYTE *src, DWORD file_size, DWORD off,
                              DWORD *out_len) {
    DWORD i = 0u;
    if (off >= file_size) {
        return 0;
    }
    while (off + i < file_size) {
        if (src[off + i] == 0u) {
            *out_len = i;
            return 1;
        }
        i++;
        if (i >= PE_OUT_BUF_CAP) {
            return 0;
        }
    }
    return 0;
}

INTERNAL int bytes_eq_exact(const BYTE *a, DWORD a_len,
                            const BYTE *b, DWORD b_len) {
    DWORD i;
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

INTERNAL int bytes_eq_ci(const BYTE *a, DWORD a_len,
                         const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0;
        }
    }
    return 1;
}

/* ---- Internal PE checksum computation ---- */

/*
 * Standard Microsoft PE CheckSum algorithm:
 *   1. Sum all 16-bit little-endian words in the image, skipping the 4-byte
 *      CheckSum field at skip_off (when skip_len == 4 and aligned).
 *   2. Handle an odd trailing byte as a zero-padded low byte of a 16-bit word.
 *   3. Fold 32-bit carry bits into the lower 16 bits.
 *   4. Add the 32-bit file size.
 */
INTERNAL DWORD compute_pe_checksum(const BYTE *buf, DWORD size,
                                   DWORD skip_off, int do_skip) {
    DWORD sum = 0u;
    DWORD i = 0u;
    DWORD skip_end = skip_off + 4u;

    while (i + 1u < size) {
        if (do_skip && i >= skip_off && i < skip_end) {
            i += 2u;
            continue;
        }
        WORD w = (WORD)((WORD)buf[i] | ((WORD)buf[i + 1u] << 8));
        sum += (DWORD)w;
        sum = (sum & 0xFFFFu) + (sum >> 16);
        i += 2u;
    }
    if (i < size) {
        if (!(do_skip && i >= skip_off && i < skip_end)) {
            sum += (DWORD)buf[i];
            sum = (sum & 0xFFFFu) + (sum >> 16);
        }
    }
    sum = (sum & 0xFFFFu) + (sum >> 16);
    sum = (sum & 0xFFFFu) + size;
    return sum;
}

/* ---- Internal RVA / file offset translation ---- */

INTERNAL int find_section_for_rva_internal(DWORD rva) {
    WORD i;
    for (i = 0u; i < g_pe.number_of_sections; i++) {
        const PeSection *s = &g_pe.sections[i];
        DWORD span = s->virtual_size;
        if (s->size_of_raw_data > span) {
            span = s->size_of_raw_data;
        }
        if (span == 0u) {
            continue;
        }
        if (rva >= s->virtual_address) {
            DWORD delta = rva - s->virtual_address;
            if (delta < span) {
                return (int)i;
            }
        }
    }
    return -1;
}

INTERNAL int rva_to_offset_internal(DWORD rva, DWORD *out_off) {
    int idx;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (rva >= g_pe.size_of_image) {
        return PE_ERR_BAD_RVA;
    }
    if (rva < g_pe.size_of_headers) {
        if (rva >= g_pe.file_size) {
            return PE_ERR_BAD_RVA;
        }
        *out_off = rva;
        return PE_OK;
    }
    idx = find_section_for_rva_internal(rva);
    if (idx < 0) {
        return PE_ERR_BAD_RVA;
    }
    {
        const PeSection *s = &g_pe.sections[idx];
        DWORD delta = rva - s->virtual_address;
        if (delta >= s->size_of_raw_data) {
            return PE_ERR_BAD_RVA;
        }
        if (!range_ok(s->pointer_to_raw_data, delta + 1u, g_pe.file_size)) {
            return PE_ERR_BAD_RVA;
        }
        *out_off = s->pointer_to_raw_data + delta;
        return PE_OK;
    }
}

INTERNAL int offset_to_rva_internal(DWORD file_off, DWORD *out_rva) {
    WORD i;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (file_off >= g_pe.file_size) {
        return PE_ERR_BAD_OFFSET;
    }
    if (file_off < g_pe.size_of_headers) {
        *out_rva = file_off;
        return PE_OK;
    }
    for (i = 0u; i < g_pe.number_of_sections; i++) {
        const PeSection *s = &g_pe.sections[i];
        if (s->size_of_raw_data == 0u) {
            continue;
        }
        if (file_off >= s->pointer_to_raw_data) {
            DWORD delta = file_off - s->pointer_to_raw_data;
            if (delta < s->size_of_raw_data) {
                DWORD rva = s->virtual_address + delta;
                if (rva < s->virtual_address || rva >= g_pe.size_of_image) {
                    return PE_ERR_BAD_OFFSET;
                }
                *out_rva = rva;
                return PE_OK;
            }
        }
    }
    return PE_ERR_BAD_OFFSET;
}

/* ---- Internal export/import metadata loaders ---- */

INTERNAL void load_export_header(void) {
    DWORD rva = g_pe.data_dirs[PE_DIR_EXPORT].virtual_address;
    DWORD sz  = g_pe.data_dirs[PE_DIR_EXPORT].size;
    DWORD off = 0u;

    g_pe.has_exports = 0;
    if (rva == 0u || sz == 0u) {
        return;
    }
    if (sz < PE_EXPORT_DIR_SIZE) {
        return;
    }
    if (rva_to_offset_internal(rva, &off) != PE_OK) {
        return;
    }
    if (!range_ok(off, PE_EXPORT_DIR_SIZE, g_pe.file_size)) {
        return;
    }

    g_pe.has_exports              = 1;
    g_pe.export_dir_rva           = rva;
    g_pe.export_dir_size          = sz;
    g_pe.export_characteristics   = rd_u32(g_image_buf, off + 0u);
    g_pe.export_timestamp         = rd_u32(g_image_buf, off + 4u);
    g_pe.export_major_version     = rd_u16(g_image_buf, off + 8u);
    g_pe.export_minor_version     = rd_u16(g_image_buf, off + 10u);
    g_pe.export_name_rva          = rd_u32(g_image_buf, off + 12u);
    g_pe.export_base              = rd_u32(g_image_buf, off + 16u);
    g_pe.export_num_functions     = rd_u32(g_image_buf, off + 20u);
    g_pe.export_num_names         = rd_u32(g_image_buf, off + 24u);
    g_pe.export_addr_functions_rva = rd_u32(g_image_buf, off + 28u);
    g_pe.export_addr_names_rva    = rd_u32(g_image_buf, off + 32u);
    g_pe.export_addr_ordinals_rva = rd_u32(g_image_buf, off + 36u);

    if (g_pe.export_num_functions > PE_MAX_EXPORTS ||
        g_pe.export_num_names > PE_MAX_EXPORTS) {
        g_pe.has_exports = 0;
    }
}

INTERNAL int is_import_desc_zero(DWORD off) {
    DWORD i;
    for (i = 0u; i < PE_IMPORT_DESC_SIZE; i++) {
        if (g_image_buf[off + i] != 0u) {
            return 0;
        }
    }
    return 1;
}

INTERNAL void load_import_header(void) {
    DWORD rva = g_pe.data_dirs[PE_DIR_IMPORT].virtual_address;
    DWORD sz  = g_pe.data_dirs[PE_DIR_IMPORT].size;
    DWORD off = 0u;
    DWORD count = 0u;

    g_pe.has_imports = 0;
    g_pe.import_desc_count = 0u;
    if (rva == 0u || sz == 0u) {
        return;
    }
    if (sz < PE_IMPORT_DESC_SIZE) {
        return;
    }
    if (rva_to_offset_internal(rva, &off) != PE_OK) {
        return;
    }

    g_pe.has_imports     = 1;
    g_pe.import_dir_rva  = rva;
    g_pe.import_dir_size = sz;

    while (count < PE_MAX_IMPORT_DESCS) {
        DWORD d_off = off + count * PE_IMPORT_DESC_SIZE;
        if (!range_ok(d_off, PE_IMPORT_DESC_SIZE, g_pe.file_size)) {
            break;
        }
        if ((count + 1u) * PE_IMPORT_DESC_SIZE > sz) {
            break;
        }
        if (is_import_desc_zero(d_off)) {
            break;
        }
        count++;
    }
    g_pe.import_desc_count = count;
}

/* ---- Exported buffer and metadata functions ---- */

WASM_EXPORT DWORD pe_version(void) {
    return PE_MODULE_VERSION;
}

WASM_EXPORT DWORD pe_get_image_buf_ptr(void) {
    return (DWORD)(uintptr_t)g_image_buf;
}

WASM_EXPORT DWORD pe_get_image_buf_cap(void) {
    return PE_IMAGE_BUF_CAP;
}

WASM_EXPORT DWORD pe_get_out_buf_ptr(void) {
    return (DWORD)(uintptr_t)g_out_buf;
}

WASM_EXPORT DWORD pe_get_out_buf_cap(void) {
    return PE_OUT_BUF_CAP;
}

WASM_EXPORT void pe_reset(void) {
    pe_zero_bytes(&g_pe, (DWORD)sizeof(g_pe));
    g_image_size = 0u;
}

WASM_EXPORT INT32 pe_set_image_size(DWORD size) {
    if (size > PE_IMAGE_BUF_CAP) {
        return PE_ERR_BUF_SMALL;
    }
    g_image_size = size;
    return PE_OK;
}

WASM_EXPORT DWORD pe_get_image_size(void) {
    return g_image_size;
}

/* ---- Core parser and validator ---- */

WASM_EXPORT INT32 pe_parse(DWORD size) {
    DWORD e_lfanew;
    DWORD file_hdr_off;
    DWORD opt_hdr_off;
    DWORD opt_min_fixed;
    DWORD opt_dir_off;
    DWORD sec_table_off;
    WORD  opt_magic;
    WORD  num_sections;
    WORD  opt_size;
    DWORD num_rva_sizes;
    DWORD max_dirs_fit;
    DWORD dirs_to_read;
    DWORD i;

    pe_zero_bytes(&g_pe, (DWORD)sizeof(g_pe));

    if (size > PE_IMAGE_BUF_CAP) {
        return PE_ERR_BUF_SMALL;
    }
    g_image_size = size;

    if (size < PE_DOS_HEADER_MIN_SIZE) {
        return PE_ERR_TRUNCATED;
    }

    /* 1. DOS MZ header validation */
    if (rd_u16(g_image_buf, 0u) != PE_DOS_SIGNATURE) {
        return PE_ERR_BAD_DOS_SIG;
    }

    e_lfanew = rd_u32(g_image_buf, 0x3Cu);
    if (e_lfanew < PE_DOS_HEADER_MIN_SIZE ||
        !range_ok(e_lfanew, 4u + PE_FILE_HEADER_SIZE, size)) {
        return PE_ERR_BAD_LFANEW;
    }

    /* 2. PE\0\0 signature */
    if (rd_u32(g_image_buf, e_lfanew) != PE_NT_SIGNATURE) {
        return PE_ERR_BAD_PE_SIG;
    }

    file_hdr_off = e_lfanew + 4u;
    opt_hdr_off  = file_hdr_off + PE_FILE_HEADER_SIZE;

    /* 3. IMAGE_FILE_HEADER */
    num_sections = rd_u16(g_image_buf, file_hdr_off + 2u);
    opt_size     = rd_u16(g_image_buf, file_hdr_off + 16u);

    if (num_sections > PE_MAX_SECTIONS) {
        return PE_ERR_BAD_SECTIONS;
    }
    if (opt_size < 2u || !range_ok(opt_hdr_off, opt_size, size)) {
        return PE_ERR_BAD_OPT_SIZE;
    }

    /* 4. IMAGE_OPTIONAL_HEADER32 / 64 */
    opt_magic = rd_u16(g_image_buf, opt_hdr_off);
    if (opt_magic == PE_OPT_MAGIC_PE32) {
        opt_min_fixed = PE_OPT32_FIXED_SIZE;
        g_pe.is_pe64 = 0;
    } else if (opt_magic == PE_OPT_MAGIC_PE32PLUS) {
        opt_min_fixed = PE_OPT64_FIXED_SIZE;
        g_pe.is_pe64 = 1;
    } else {
        return PE_ERR_BAD_OPT_MAGIC;
    }

    if (opt_size < opt_min_fixed) {
        return PE_ERR_BAD_OPT_SIZE;
    }

    g_pe.file_size               = size;
    g_pe.e_lfanew                = e_lfanew;
    g_pe.pe_offset               = e_lfanew;
    g_pe.file_hdr_offset         = file_hdr_off;
    g_pe.opt_hdr_offset          = opt_hdr_off;
    g_pe.machine                 = rd_u16(g_image_buf, file_hdr_off + 0u);
    g_pe.number_of_sections      = num_sections;
    g_pe.time_date_stamp         = rd_u32(g_image_buf, file_hdr_off + 4u);
    g_pe.pointer_to_symbol_table = rd_u32(g_image_buf, file_hdr_off + 8u);
    g_pe.number_of_symbols       = rd_u32(g_image_buf, file_hdr_off + 12u);
    g_pe.size_of_optional_header = opt_size;
    g_pe.characteristics         = rd_u16(g_image_buf, file_hdr_off + 18u);

    g_pe.opt_magic                    = opt_magic;
    g_pe.major_linker_version         = g_image_buf[opt_hdr_off + 2u];
    g_pe.minor_linker_version         = g_image_buf[opt_hdr_off + 3u];
    g_pe.size_of_code                 = rd_u32(g_image_buf, opt_hdr_off + 4u);
    g_pe.size_of_initialized_data     = rd_u32(g_image_buf, opt_hdr_off + 8u);
    g_pe.size_of_uninitialized_data   = rd_u32(g_image_buf, opt_hdr_off + 12u);
    g_pe.address_of_entry_point       = rd_u32(g_image_buf, opt_hdr_off + 16u);
    g_pe.base_of_code                 = rd_u32(g_image_buf, opt_hdr_off + 20u);

    if (!g_pe.is_pe64) {
        g_pe.base_of_data            = rd_u32(g_image_buf, opt_hdr_off + 24u);
        g_pe.image_base              = (QWORD)rd_u32(g_image_buf, opt_hdr_off + 28u);
        g_pe.size_of_stack_reserve   = (QWORD)rd_u32(g_image_buf, opt_hdr_off + 72u);
        g_pe.size_of_stack_commit    = (QWORD)rd_u32(g_image_buf, opt_hdr_off + 76u);
        g_pe.size_of_heap_reserve    = (QWORD)rd_u32(g_image_buf, opt_hdr_off + 80u);
        g_pe.size_of_heap_commit     = (QWORD)rd_u32(g_image_buf, opt_hdr_off + 84u);
        g_pe.loader_flags            = rd_u32(g_image_buf, opt_hdr_off + 88u);
        num_rva_sizes                = rd_u32(g_image_buf, opt_hdr_off + 92u);
        opt_dir_off                  = opt_hdr_off + PE_OPT32_FIXED_SIZE;
    } else {
        g_pe.base_of_data            = 0u;
        g_pe.image_base              = rd_u64(g_image_buf, opt_hdr_off + 24u);
        g_pe.size_of_stack_reserve   = rd_u64(g_image_buf, opt_hdr_off + 72u);
        g_pe.size_of_stack_commit    = rd_u64(g_image_buf, opt_hdr_off + 80u);
        g_pe.size_of_heap_reserve    = rd_u64(g_image_buf, opt_hdr_off + 88u);
        g_pe.size_of_heap_commit     = rd_u64(g_image_buf, opt_hdr_off + 96u);
        g_pe.loader_flags            = rd_u32(g_image_buf, opt_hdr_off + 104u);
        num_rva_sizes                = rd_u32(g_image_buf, opt_hdr_off + 108u);
        opt_dir_off                  = opt_hdr_off + PE_OPT64_FIXED_SIZE;
    }

    /* Common Windows-specific fields (identical offsets in PE32 and PE32+) */
    g_pe.section_alignment       = rd_u32(g_image_buf, opt_hdr_off + 32u);
    g_pe.file_alignment          = rd_u32(g_image_buf, opt_hdr_off + 36u);
    g_pe.major_os_version        = rd_u16(g_image_buf, opt_hdr_off + 40u);
    g_pe.minor_os_version        = rd_u16(g_image_buf, opt_hdr_off + 42u);
    g_pe.major_image_version     = rd_u16(g_image_buf, opt_hdr_off + 44u);
    g_pe.minor_image_version     = rd_u16(g_image_buf, opt_hdr_off + 46u);
    g_pe.major_subsystem_version = rd_u16(g_image_buf, opt_hdr_off + 48u);
    g_pe.minor_subsystem_version = rd_u16(g_image_buf, opt_hdr_off + 50u);
    g_pe.win32_version_value     = rd_u32(g_image_buf, opt_hdr_off + 52u);
    g_pe.size_of_image           = rd_u32(g_image_buf, opt_hdr_off + 56u);
    g_pe.size_of_headers         = rd_u32(g_image_buf, opt_hdr_off + 60u);
    g_pe.checksum_header         = rd_u32(g_image_buf, opt_hdr_off + PE_CHECKSUM_FIELD_OFFSET);
    g_pe.subsystem               = rd_u16(g_image_buf, opt_hdr_off + 68u);
    g_pe.dll_characteristics     = rd_u16(g_image_buf, opt_hdr_off + 70u);
    g_pe.number_of_rva_and_sizes = num_rva_sizes;

    if (g_pe.section_alignment == 0u || !is_power_of_two(g_pe.section_alignment)) {
        return PE_ERR_BAD_ALIGNMENT;
    }
    if (g_pe.file_alignment == 0u || !is_power_of_two(g_pe.file_alignment)) {
        return PE_ERR_BAD_ALIGNMENT;
    }
    if (g_pe.file_alignment > g_pe.section_alignment) {
        return PE_ERR_BAD_ALIGNMENT;
    }
    if (g_pe.size_of_headers == 0u || g_pe.size_of_headers > size ||
        g_pe.size_of_headers > g_pe.size_of_image) {
        return PE_ERR_BAD_SIZE_OF_HDRS;
    }

    /* 5. DataDirectory entries (up to 16) */
    max_dirs_fit = ((DWORD)opt_size - opt_min_fixed) / PE_DATA_DIR_ENTRY_SIZE;
    dirs_to_read = num_rva_sizes;
    if (dirs_to_read > PE_NUM_DATA_DIRS) {
        dirs_to_read = PE_NUM_DATA_DIRS;
    }
    if (dirs_to_read > max_dirs_fit) {
        dirs_to_read = max_dirs_fit;
    }
    g_pe.data_dir_count = dirs_to_read;

    for (i = 0u; i < dirs_to_read; i++) {
        DWORD d_off = opt_dir_off + i * PE_DATA_DIR_ENTRY_SIZE;
        g_pe.data_dirs[i].virtual_address = rd_u32(g_image_buf, d_off);
        g_pe.data_dirs[i].size            = rd_u32(g_image_buf, d_off + 4u);
    }

    /* 6. IMAGE_SECTION_HEADER table */
    sec_table_off = opt_hdr_off + (DWORD)opt_size;
    g_pe.section_table_offset = sec_table_off;
    if (!range_ok(sec_table_off,
                  (DWORD)num_sections * PE_SECTION_HEADER_SIZE,
                  size)) {
        return PE_ERR_BAD_SECTIONS;
    }
    if (sec_table_off + (DWORD)num_sections * PE_SECTION_HEADER_SIZE >
        g_pe.size_of_headers) {
        return PE_ERR_BAD_SIZE_OF_HDRS;
    }

    for (i = 0u; i < (DWORD)num_sections; i++) {
        DWORD s_off = sec_table_off + i * PE_SECTION_HEADER_SIZE;
        PeSection *s = &g_pe.sections[i];
        DWORD j;
        for (j = 0u; j < 8u; j++) {
            s->name[j] = g_image_buf[s_off + j];
        }
        s->name[8] = 0u;
        s->virtual_size           = rd_u32(g_image_buf, s_off + 8u);
        s->virtual_address        = rd_u32(g_image_buf, s_off + 12u);
        s->size_of_raw_data       = rd_u32(g_image_buf, s_off + 16u);
        s->pointer_to_raw_data    = rd_u32(g_image_buf, s_off + 20u);
        s->pointer_to_relocations = rd_u32(g_image_buf, s_off + 24u);
        s->pointer_to_linenumbers = rd_u32(g_image_buf, s_off + 28u);
        s->number_of_relocations  = rd_u16(g_image_buf, s_off + 32u);
        s->number_of_linenumbers  = rd_u16(g_image_buf, s_off + 34u);
        s->characteristics        = rd_u32(g_image_buf, s_off + 36u);

        if (s->size_of_raw_data > 0u) {
            if (!range_ok(s->pointer_to_raw_data, s->size_of_raw_data, size)) {
                return PE_ERR_SECTION_OOB;
            }
        }
    }

    /* 7. PE checksum (skipping 4-byte CheckSum field at opt_hdr_off + 64) */
    g_pe.checksum_computed = compute_pe_checksum(
        g_image_buf,
        size,
        opt_hdr_off + PE_CHECKSUM_FIELD_OFFSET,
        1
    );

    g_pe.valid = 1;

    /* 8. Pre-load export and import directory headers if present */
    load_export_header();
    load_import_header();

    return PE_OK;
}

/* ---- Header getters ---- */

WASM_EXPORT INT32 pe_is_valid(void) {
    return g_pe.valid;
}

WASM_EXPORT INT32 pe_is_pe64(void) {
    return g_pe.valid ? g_pe.is_pe64 : PE_ERR_NOT_PARSED;
}

WASM_EXPORT DWORD pe_get_lfanew(void) {
    return g_pe.valid ? g_pe.e_lfanew : 0u;
}

WASM_EXPORT DWORD pe_get_machine(void) {
    return g_pe.valid ? (DWORD)g_pe.machine : 0u;
}

WASM_EXPORT DWORD pe_get_section_count(void) {
    return g_pe.valid ? (DWORD)g_pe.number_of_sections : 0u;
}

WASM_EXPORT DWORD pe_get_timestamp(void) {
    return g_pe.valid ? g_pe.time_date_stamp : 0u;
}

WASM_EXPORT DWORD pe_get_opt_header_size(void) {
    return g_pe.valid ? (DWORD)g_pe.size_of_optional_header : 0u;
}

WASM_EXPORT DWORD pe_get_characteristics(void) {
    return g_pe.valid ? (DWORD)g_pe.characteristics : 0u;
}

WASM_EXPORT DWORD pe_get_opt_magic(void) {
    return g_pe.valid ? (DWORD)g_pe.opt_magic : 0u;
}

WASM_EXPORT DWORD pe_get_entry_point(void) {
    return g_pe.valid ? g_pe.address_of_entry_point : 0u;
}

WASM_EXPORT DWORD pe_get_base_of_code(void) {
    return g_pe.valid ? g_pe.base_of_code : 0u;
}

WASM_EXPORT DWORD pe_get_image_base_lo(void) {
    return g_pe.valid ? (DWORD)(g_pe.image_base & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD pe_get_image_base_hi(void) {
    return g_pe.valid ? (DWORD)(g_pe.image_base >> 32) : 0u;
}

WASM_EXPORT DWORD pe_get_section_alignment(void) {
    return g_pe.valid ? g_pe.section_alignment : 0u;
}

WASM_EXPORT DWORD pe_get_file_alignment(void) {
    return g_pe.valid ? g_pe.file_alignment : 0u;
}

WASM_EXPORT DWORD pe_get_size_of_image(void) {
    return g_pe.valid ? g_pe.size_of_image : 0u;
}

WASM_EXPORT DWORD pe_get_size_of_headers(void) {
    return g_pe.valid ? g_pe.size_of_headers : 0u;
}

WASM_EXPORT DWORD pe_get_subsystem(void) {
    return g_pe.valid ? (DWORD)g_pe.subsystem : 0u;
}

WASM_EXPORT DWORD pe_get_dll_characteristics(void) {
    return g_pe.valid ? (DWORD)g_pe.dll_characteristics : 0u;
}

WASM_EXPORT DWORD pe_get_num_rva_and_sizes(void) {
    return g_pe.valid ? g_pe.number_of_rva_and_sizes : 0u;
}

WASM_EXPORT DWORD pe_get_data_dir_count(void) {
    return g_pe.valid ? g_pe.data_dir_count : 0u;
}

/*
 * Pack header summary into g_out_buf (little-endian):
 *   [0]  u32 machine
 *   [4]  u32 number_of_sections
 *   [8]  u32 time_date_stamp
 *   [12] u32 characteristics
 *   [16] u32 opt_magic
 *   [20] u32 address_of_entry_point
 *   [24] u64 image_base
 *   [32] u32 section_alignment
 *   [36] u32 file_alignment
 *   [40] u32 size_of_image
 *   [44] u32 size_of_headers
 *   [48] u32 checksum_header
 *   [52] u32 checksum_computed
 *   [56] u32 subsystem
 *   [60] u32 dll_characteristics
 *   [64] u32 number_of_rva_and_sizes
 *   [68] u32 data_dir_count
 */
WASM_EXPORT INT32 pe_get_header_summary(void) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    pe_zero_bytes(g_out_buf, 72u);
    wr_u32(g_out_buf, 0u,  (DWORD)g_pe.machine);
    wr_u32(g_out_buf, 4u,  (DWORD)g_pe.number_of_sections);
    wr_u32(g_out_buf, 8u,  g_pe.time_date_stamp);
    wr_u32(g_out_buf, 12u, (DWORD)g_pe.characteristics);
    wr_u32(g_out_buf, 16u, (DWORD)g_pe.opt_magic);
    wr_u32(g_out_buf, 20u, g_pe.address_of_entry_point);
    wr_u64(g_out_buf, 24u, g_pe.image_base);
    wr_u32(g_out_buf, 32u, g_pe.section_alignment);
    wr_u32(g_out_buf, 36u, g_pe.file_alignment);
    wr_u32(g_out_buf, 40u, g_pe.size_of_image);
    wr_u32(g_out_buf, 44u, g_pe.size_of_headers);
    wr_u32(g_out_buf, 48u, g_pe.checksum_header);
    wr_u32(g_out_buf, 52u, g_pe.checksum_computed);
    wr_u32(g_out_buf, 56u, (DWORD)g_pe.subsystem);
    wr_u32(g_out_buf, 60u, (DWORD)g_pe.dll_characteristics);
    wr_u32(g_out_buf, 64u, g_pe.number_of_rva_and_sizes);
    wr_u32(g_out_buf, 68u, g_pe.data_dir_count);
    return 72;
}

/* ---- Data directory accessors ---- */

WASM_EXPORT INT32 pe_get_data_dir_rva(DWORD index) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (index >= PE_NUM_DATA_DIRS) {
        return PE_ERR_BAD_INDEX;
    }
    return (INT32)g_pe.data_dirs[index].virtual_address;
}

WASM_EXPORT INT32 pe_get_data_dir_size(DWORD index) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (index >= PE_NUM_DATA_DIRS) {
        return PE_ERR_BAD_INDEX;
    }
    return (INT32)g_pe.data_dirs[index].size;
}

WASM_EXPORT INT32 pe_get_data_dir(DWORD index) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (index >= PE_NUM_DATA_DIRS) {
        return PE_ERR_BAD_INDEX;
    }
    wr_u32(g_out_buf, 0u, g_pe.data_dirs[index].virtual_address);
    wr_u32(g_out_buf, 4u, g_pe.data_dirs[index].size);
    return 8;
}

WASM_EXPORT INT32 pe_validate_data_dir(DWORD index) {
    DWORD addr;
    DWORD sz;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (index >= PE_NUM_DATA_DIRS) {
        return PE_ERR_BAD_INDEX;
    }
    addr = g_pe.data_dirs[index].virtual_address;
    sz   = g_pe.data_dirs[index].size;
    if (addr == 0u && sz == 0u) {
        return PE_OK;
    }
    if (index == PE_DIR_SECURITY) {
        /* Security directory VirtualAddress is a raw file offset. */
        if (addr < g_pe.size_of_headers || !range_ok(addr, sz, g_pe.file_size)) {
            return PE_ERR_BAD_CERT;
        }
        return PE_OK;
    }
    if (!range_ok(addr, sz, g_pe.size_of_image)) {
        return PE_ERR_DIR_OOB;
    }
    return PE_OK;
}

/* ---- Section table walker ---- */

/*
 * Pack section header into g_out_buf:
 *   [0..7]   8-byte raw name (zero-padded)
 *   [8]      u32 virtual_size
 *   [12]     u32 virtual_address
 *   [16]     u32 size_of_raw_data
 *   [20]     u32 pointer_to_raw_data
 *   [24]     u32 pointer_to_relocations
 *   [28]     u32 pointer_to_linenumbers
 *   [32]     u32 number_of_relocations
 *   [36]     u32 number_of_linenumbers
 *   [40]     u32 characteristics
 */
WASM_EXPORT INT32 pe_get_section(DWORD index) {
    const PeSection *s;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (index >= (DWORD)g_pe.number_of_sections) {
        return PE_ERR_BAD_INDEX;
    }
    s = &g_pe.sections[index];
    pe_zero_bytes(g_out_buf, 44u);
    pe_copy_bytes(g_out_buf, s->name, 8u);
    wr_u32(g_out_buf, 8u,  s->virtual_size);
    wr_u32(g_out_buf, 12u, s->virtual_address);
    wr_u32(g_out_buf, 16u, s->size_of_raw_data);
    wr_u32(g_out_buf, 20u, s->pointer_to_raw_data);
    wr_u32(g_out_buf, 24u, s->pointer_to_relocations);
    wr_u32(g_out_buf, 28u, s->pointer_to_linenumbers);
    wr_u32(g_out_buf, 32u, (DWORD)s->number_of_relocations);
    wr_u32(g_out_buf, 36u, (DWORD)s->number_of_linenumbers);
    wr_u32(g_out_buf, 40u, s->characteristics);
    return 44;
}

WASM_EXPORT INT32 pe_find_section_by_rva(DWORD rva) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    return find_section_for_rva_internal(rva);
}

WASM_EXPORT INT32 pe_find_section_by_name(DWORD name_ptr, DWORD name_len) {
    WORD i;
    const BYTE *target;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (name_len == 0u || name_len > 8u) {
        return PE_ERR_PARAM;
    }
    target = (const BYTE *)(uintptr_t)name_ptr;
    for (i = 0u; i < g_pe.number_of_sections; i++) {
        DWORD slen = 0u;
        while (slen < 8u && g_pe.sections[i].name[slen] != 0u) {
            slen++;
        }
        if (bytes_eq_exact(g_pe.sections[i].name, slen, target, name_len)) {
            return (INT32)i;
        }
    }
    return PE_ERR_NOT_FOUND;
}

/* ---- RVA <-> file offset translation ---- */

WASM_EXPORT INT32 pe_rva_to_offset(DWORD rva) {
    DWORD off = 0u;
    INT32 rc = rva_to_offset_internal(rva, &off);
    if (rc != PE_OK) {
        return rc;
    }
    return (INT32)off;
}

WASM_EXPORT INT32 pe_offset_to_rva(DWORD file_off) {
    DWORD rva = 0u;
    INT32 rc = offset_to_rva_internal(file_off, &rva);
    if (rc != PE_OK) {
        return rc;
    }
    return (INT32)rva;
}

/* ---- Export directory walker ---- */

WASM_EXPORT INT32 pe_export_get_info(void) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_exports) {
        return PE_ERR_NO_DIR;
    }
    pe_zero_bytes(g_out_buf, 40u);
    wr_u32(g_out_buf, 0u,  g_pe.export_characteristics);
    wr_u32(g_out_buf, 4u,  g_pe.export_timestamp);
    wr_u32(g_out_buf, 8u,  (DWORD)g_pe.export_major_version);
    wr_u32(g_out_buf, 12u, (DWORD)g_pe.export_minor_version);
    wr_u32(g_out_buf, 16u, g_pe.export_name_rva);
    wr_u32(g_out_buf, 20u, g_pe.export_base);
    wr_u32(g_out_buf, 24u, g_pe.export_num_functions);
    wr_u32(g_out_buf, 28u, g_pe.export_num_names);
    wr_u32(g_out_buf, 32u, g_pe.export_addr_functions_rva);
    wr_u32(g_out_buf, 36u, g_pe.export_addr_names_rva);
    return 40;
}

WASM_EXPORT INT32 pe_export_get_module_name(void) {
    DWORD off = 0u;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_exports) {
        return PE_ERR_NO_DIR;
    }
    if (rva_to_offset_internal(g_pe.export_name_rva, &off) != PE_OK) {
        return PE_ERR_BAD_EXPORT;
    }
    return (INT32)copy_cstr_bounded(g_image_buf, g_pe.file_size, off,
                                    g_out_buf, PE_OUT_BUF_CAP);
}

WASM_EXPORT DWORD pe_export_get_function_count(void) {
    return (g_pe.valid && g_pe.has_exports) ? g_pe.export_num_functions : 0u;
}

WASM_EXPORT DWORD pe_export_get_name_count(void) {
    return (g_pe.valid && g_pe.has_exports) ? g_pe.export_num_names : 0u;
}

WASM_EXPORT DWORD pe_export_get_base(void) {
    return (g_pe.valid && g_pe.has_exports) ? g_pe.export_base : 0u;
}

INTERNAL int is_forwarder_rva(DWORD rva) {
    if (!g_pe.has_exports || rva == 0u) {
        return 0;
    }
    if (rva >= g_pe.export_dir_rva) {
        DWORD delta = rva - g_pe.export_dir_rva;
        if (delta < g_pe.export_dir_size) {
            return 1;
        }
    }
    return 0;
}

/*
 * Write export entry metadata into g_out_buf for function table index:
 *   [0]  u32 ordinal (base + func_idx)
 *   [4]  u32 func_rva
 *   [8]  u32 is_forwarder (0 or 1)
 *   [12] u32 name_len (0 if unnamed)
 *   [16] u32 fwd_len (0 if not forwarder)
 *   [20..] NUL-terminated name string, followed by NUL-terminated forwarder string
 */
INTERNAL INT32 write_export_entry(DWORD func_idx) {
    DWORD funcs_off = 0u;
    DWORD names_off = 0u;
    DWORD ords_off  = 0u;
    DWORD func_rva;
    DWORD name_rva = 0u;
    DWORD name_len = 0u;
    DWORD fwd_len  = 0u;
    int   is_fwd;
    DWORD i;
    DWORD cursor = 20u;

    if (func_idx >= g_pe.export_num_functions) {
        return PE_ERR_BAD_INDEX;
    }
    if (rva_to_offset_internal(g_pe.export_addr_functions_rva, &funcs_off) != PE_OK) {
        return PE_ERR_BAD_EXPORT;
    }
    if (!range_ok(funcs_off, func_idx * 4u + 4u, g_pe.file_size)) {
        return PE_ERR_BAD_EXPORT;
    }
    func_rva = rd_u32(g_image_buf, funcs_off + func_idx * 4u);
    if (func_rva == 0u) {
        return PE_ERR_NOT_FOUND;
    }

    is_fwd = is_forwarder_rva(func_rva);

    /* Find matching name entry, if any. */
    if (g_pe.export_num_names > 0u &&
        rva_to_offset_internal(g_pe.export_addr_names_rva, &names_off) == PE_OK &&
        rva_to_offset_internal(g_pe.export_addr_ordinals_rva, &ords_off) == PE_OK) {
        for (i = 0u; i < g_pe.export_num_names; i++) {
            if (!range_ok(ords_off, i * 2u + 2u, g_pe.file_size) ||
                !range_ok(names_off, i * 4u + 4u, g_pe.file_size)) {
                break;
            }
            if ((DWORD)rd_u16(g_image_buf, ords_off + i * 2u) == func_idx) {
                name_rva = rd_u32(g_image_buf, names_off + i * 4u);
                break;
            }
        }
    }

    pe_zero_bytes(g_out_buf, cursor);

    if (name_rva != 0u) {
        DWORD n_off = 0u;
        if (rva_to_offset_internal(name_rva, &n_off) == PE_OK) {
            name_len = copy_cstr_bounded(g_image_buf, g_pe.file_size, n_off,
                                         g_out_buf + cursor,
                                         PE_OUT_BUF_CAP - cursor);
            cursor += name_len + 1u;
        }
    }

    if (is_fwd && cursor < PE_OUT_BUF_CAP) {
        DWORD f_off = 0u;
        if (rva_to_offset_internal(func_rva, &f_off) == PE_OK) {
            fwd_len = copy_cstr_bounded(g_image_buf, g_pe.file_size, f_off,
                                        g_out_buf + cursor,
                                        PE_OUT_BUF_CAP - cursor);
            cursor += fwd_len + 1u;
        }
    }

    wr_u32(g_out_buf, 0u,  g_pe.export_base + func_idx);
    wr_u32(g_out_buf, 4u,  func_rva);
    wr_u32(g_out_buf, 8u,  (DWORD)is_fwd);
    wr_u32(g_out_buf, 12u, name_len);
    wr_u32(g_out_buf, 16u, fwd_len);
    return (INT32)cursor;
}

WASM_EXPORT INT32 pe_export_get_by_index(DWORD func_idx) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_exports) {
        return PE_ERR_NO_DIR;
    }
    return write_export_entry(func_idx);
}

WASM_EXPORT INT32 pe_export_find_by_ordinal(DWORD ordinal) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_exports) {
        return PE_ERR_NO_DIR;
    }
    if (ordinal < g_pe.export_base) {
        return PE_ERR_NOT_FOUND;
    }
    return write_export_entry(ordinal - g_pe.export_base);
}

WASM_EXPORT INT32 pe_export_find_by_name(DWORD name_ptr, DWORD name_len) {
    DWORD names_off = 0u;
    DWORD ords_off  = 0u;
    DWORD i;
    const BYTE *target;

    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_exports) {
        return PE_ERR_NO_DIR;
    }
    if (name_len == 0u || name_len >= PE_OUT_BUF_CAP) {
        return PE_ERR_PARAM;
    }
    if (rva_to_offset_internal(g_pe.export_addr_names_rva, &names_off) != PE_OK ||
        rva_to_offset_internal(g_pe.export_addr_ordinals_rva, &ords_off) != PE_OK) {
        return PE_ERR_BAD_EXPORT;
    }

    target = (const BYTE *)(uintptr_t)name_ptr;
    for (i = 0u; i < g_pe.export_num_names; i++) {
        DWORD n_rva;
        DWORD n_off = 0u;
        DWORD slen = 0u;
        if (!range_ok(names_off, i * 4u + 4u, g_pe.file_size) ||
            !range_ok(ords_off, i * 2u + 2u, g_pe.file_size)) {
            return PE_ERR_BAD_EXPORT;
        }
        n_rva = rd_u32(g_image_buf, names_off + i * 4u);
        if (rva_to_offset_internal(n_rva, &n_off) != PE_OK) {
            continue;
        }
        if (!cstr_len_bounded(g_image_buf, g_pe.file_size, n_off, &slen)) {
            continue;
        }
        if (bytes_eq_exact(g_image_buf + n_off, slen, target, name_len)) {
            DWORD func_idx = (DWORD)rd_u16(g_image_buf, ords_off + i * 2u);
            return write_export_entry(func_idx);
        }
    }
    return PE_ERR_NOT_FOUND;
}

/* ---- Import directory walker ---- */

WASM_EXPORT DWORD pe_import_get_desc_count(void) {
    return (g_pe.valid && g_pe.has_imports) ? g_pe.import_desc_count : 0u;
}

INTERNAL int get_import_desc_offset(DWORD desc_idx, DWORD *out_off) {
    DWORD base_off = 0u;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_imports) {
        return PE_ERR_NO_DIR;
    }
    if (desc_idx >= g_pe.import_desc_count) {
        return PE_ERR_BAD_INDEX;
    }
    if (rva_to_offset_internal(g_pe.import_dir_rva, &base_off) != PE_OK) {
        return PE_ERR_BAD_IMPORT;
    }
    if (!range_ok(base_off, desc_idx * PE_IMPORT_DESC_SIZE + PE_IMPORT_DESC_SIZE,
                  g_pe.file_size)) {
        return PE_ERR_BAD_IMPORT;
    }
    *out_off = base_off + desc_idx * PE_IMPORT_DESC_SIZE;
    return PE_OK;
}

/*
 * Pack import descriptor into g_out_buf:
 *   [0]  u32 original_first_thunk (INT/ILT RVA)
 *   [4]  u32 time_date_stamp
 *   [8]  u32 forwarder_chain
 *   [12] u32 name_rva
 *   [16] u32 first_thunk (IAT RVA)
 *   [20] u32 dll_name_len
 *   [24..] NUL-terminated DLL name
 */
WASM_EXPORT INT32 pe_import_get_desc(DWORD desc_idx) {
    DWORD d_off = 0u;
    DWORD oft, tds, fwd, name_rva, ft;
    DWORD name_len = 0u;
    INT32 rc = get_import_desc_offset(desc_idx, &d_off);
    if (rc != PE_OK) {
        return rc;
    }

    oft      = rd_u32(g_image_buf, d_off + 0u);
    tds      = rd_u32(g_image_buf, d_off + 4u);
    fwd      = rd_u32(g_image_buf, d_off + 8u);
    name_rva = rd_u32(g_image_buf, d_off + 12u);
    ft       = rd_u32(g_image_buf, d_off + 16u);

    pe_zero_bytes(g_out_buf, 24u);
    if (name_rva != 0u) {
        DWORD n_off = 0u;
        if (rva_to_offset_internal(name_rva, &n_off) == PE_OK) {
            name_len = copy_cstr_bounded(g_image_buf, g_pe.file_size, n_off,
                                         g_out_buf + 24u,
                                         PE_OUT_BUF_CAP - 24u);
        }
    }

    wr_u32(g_out_buf, 0u,  oft);
    wr_u32(g_out_buf, 4u,  tds);
    wr_u32(g_out_buf, 8u,  fwd);
    wr_u32(g_out_buf, 12u, name_rva);
    wr_u32(g_out_buf, 16u, ft);
    wr_u32(g_out_buf, 20u, name_len);
    return (INT32)(24u + name_len + 1u);
}

WASM_EXPORT INT32 pe_import_find_desc_by_dll(DWORD name_ptr, DWORD name_len) {
    DWORD i;
    const BYTE *target;
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    if (!g_pe.has_imports) {
        return PE_ERR_NO_DIR;
    }
    if (name_len == 0u || name_len >= PE_OUT_BUF_CAP) {
        return PE_ERR_PARAM;
    }
    target = (const BYTE *)(uintptr_t)name_ptr;
    for (i = 0u; i < g_pe.import_desc_count; i++) {
        DWORD d_off = 0u;
        DWORD n_rva;
        DWORD n_off = 0u;
        DWORD slen = 0u;
        if (get_import_desc_offset(i, &d_off) != PE_OK) {
            break;
        }
        n_rva = rd_u32(g_image_buf, d_off + 12u);
        if (rva_to_offset_internal(n_rva, &n_off) != PE_OK) {
            continue;
        }
        if (!cstr_len_bounded(g_image_buf, g_pe.file_size, n_off, &slen)) {
            continue;
        }
        if (bytes_eq_ci(g_image_buf + n_off, slen, target, name_len)) {
            return (INT32)i;
        }
    }
    return PE_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 pe_import_get_thunk_count(DWORD desc_idx) {
    DWORD d_off = 0u;
    DWORD table_rva;
    DWORD table_off = 0u;
    DWORD stride;
    DWORD count = 0u;
    INT32 rc = get_import_desc_offset(desc_idx, &d_off);
    if (rc != PE_OK) {
        return rc;
    }

    table_rva = rd_u32(g_image_buf, d_off + 0u);
    if (table_rva == 0u) {
        table_rva = rd_u32(g_image_buf, d_off + 16u);
    }
    if (table_rva == 0u) {
        return 0;
    }
    if (rva_to_offset_internal(table_rva, &table_off) != PE_OK) {
        return PE_ERR_BAD_IMPORT;
    }

    stride = g_pe.is_pe64 ? 8u : 4u;
    while (count < PE_MAX_IMPORT_THUNKS) {
        DWORD t_off = table_off + count * stride;
        if (!range_ok(t_off, stride, g_pe.file_size)) {
            return PE_ERR_BAD_IMPORT;
        }
        if (g_pe.is_pe64) {
            if (rd_u64(g_image_buf, t_off) == 0u) {
                break;
            }
        } else {
            if (rd_u32(g_image_buf, t_off) == 0u) {
                break;
            }
        }
        count++;
    }
    return (INT32)count;
}

/*
 * Pack import thunk entry into g_out_buf:
 *   [0]  u32 is_ordinal (1 if ordinal import, 0 if name hint import)
 *   [4]  u32 ordinal (when is_ordinal == 1)
 *   [8]  u32 hint (when is_ordinal == 0)
 *   [12] u32 name_len (when is_ordinal == 0)
 *   [16] u64 raw_thunk_value
 *   [24..] NUL-terminated import function name (when is_ordinal == 0)
 */
WASM_EXPORT INT32 pe_import_get_thunk(DWORD desc_idx, DWORD thunk_idx) {
    DWORD d_off = 0u;
    DWORD table_rva;
    DWORD table_off = 0u;
    DWORD stride;
    DWORD t_off;
    QWORD raw_val;
    int   is_ord;
    DWORD ordinal = 0u;
    DWORD hint = 0u;
    DWORD name_len = 0u;
    INT32 rc = get_import_desc_offset(desc_idx, &d_off);
    if (rc != PE_OK) {
        return rc;
    }

    table_rva = rd_u32(g_image_buf, d_off + 0u);
    if (table_rva == 0u) {
        table_rva = rd_u32(g_image_buf, d_off + 16u);
    }
    if (table_rva == 0u) {
        return PE_ERR_BAD_INDEX;
    }
    if (rva_to_offset_internal(table_rva, &table_off) != PE_OK) {
        return PE_ERR_BAD_IMPORT;
    }

    stride = g_pe.is_pe64 ? 8u : 4u;
    t_off = table_off + thunk_idx * stride;
    if (thunk_idx >= PE_MAX_IMPORT_THUNKS ||
        !range_ok(t_off, stride, g_pe.file_size)) {
        return PE_ERR_BAD_INDEX;
    }

    if (g_pe.is_pe64) {
        raw_val = rd_u64(g_image_buf, t_off);
        if (raw_val == 0u) {
            return PE_ERR_NOT_FOUND;
        }
        is_ord = (raw_val & PE_ORDINAL_FLAG64) != 0u;
    } else {
        DWORD v32 = rd_u32(g_image_buf, t_off);
        if (v32 == 0u) {
            return PE_ERR_NOT_FOUND;
        }
        raw_val = (QWORD)v32;
        is_ord = (v32 & PE_ORDINAL_FLAG32) != 0u;
    }

    pe_zero_bytes(g_out_buf, 24u);
    if (is_ord) {
        ordinal = (DWORD)(raw_val & 0xFFFFu);
    } else {
        DWORD ibn_rva = (DWORD)(raw_val & 0x7FFFFFFFu);
        DWORD ibn_off = 0u;
        if (rva_to_offset_internal(ibn_rva, &ibn_off) != PE_OK) {
            return PE_ERR_BAD_IMPORT;
        }
        if (!range_ok(ibn_off, 2u, g_pe.file_size)) {
            return PE_ERR_BAD_IMPORT;
        }
        hint = (DWORD)rd_u16(g_image_buf, ibn_off);
        name_len = copy_cstr_bounded(g_image_buf, g_pe.file_size, ibn_off + 2u,
                                     g_out_buf + 24u,
                                     PE_OUT_BUF_CAP - 24u);
    }

    wr_u32(g_out_buf, 0u,  (DWORD)is_ord);
    wr_u32(g_out_buf, 4u,  ordinal);
    wr_u32(g_out_buf, 8u,  hint);
    wr_u32(g_out_buf, 12u, name_len);
    wr_u64(g_out_buf, 16u, raw_val);
    return (INT32)(24u + (is_ord ? 0u : (name_len + 1u)));
}

/* ---- PE CheckSum functions ---- */

WASM_EXPORT DWORD pe_get_header_checksum(void) {
    return g_pe.valid ? g_pe.checksum_header : 0u;
}

WASM_EXPORT DWORD pe_get_computed_checksum(void) {
    return g_pe.valid ? g_pe.checksum_computed : 0u;
}

WASM_EXPORT INT32 pe_verify_checksum(void) {
    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    return (g_pe.checksum_header == g_pe.checksum_computed) ? 1 : 0;
}

WASM_EXPORT DWORD pe_checksum_raw(DWORD size, DWORD skip_off, DWORD do_skip) {
    if (size > PE_IMAGE_BUF_CAP) {
        return 0u;
    }
    return compute_pe_checksum(g_image_buf, size, skip_off, do_skip != 0u);
}

/* ---- Security / Attribute Certificate Table validation ---- */

/*
 * Validate IMAGE_DIRECTORY_ENTRY_SECURITY (index 4).
 * Unlike other directories, its VirtualAddress is a raw file offset.
 * Each WIN_CERTIFICATE entry is:
 *   u32 dwLength          (includes 8-byte header)
 *   u16 wRevision
 *   u16 wCertificateType
 *   BYTE bCertificate[]
 * Next entry starts at an 8-byte aligned offset.
 *
 * Returns:
 *   > 0  : number of valid WIN_CERTIFICATE records found
 *     0  : directory absent (addr == 0 && size == 0)
 *   < 0  : PE_ERR_* validation error
 *
 * Also writes summary into g_out_buf (16 bytes):
 *   [0]  u32 file_offset
 *   [4]  u32 dir_size
 *   [8]  u32 cert_count
 *   [12] u32 first_cert_type
 */
WASM_EXPORT INT32 pe_validate_security_dir(void) {
    DWORD addr;
    DWORD sz;
    DWORD pos;
    DWORD end;
    DWORD count = 0u;
    DWORD first_type = 0u;

    if (!g_pe.valid) {
        return PE_ERR_NOT_PARSED;
    }
    addr = g_pe.data_dirs[PE_DIR_SECURITY].virtual_address;
    sz   = g_pe.data_dirs[PE_DIR_SECURITY].size;

    pe_zero_bytes(g_out_buf, 16u);
    if (addr == 0u && sz == 0u) {
        return 0;
    }
    if (addr < g_pe.size_of_headers || !range_ok(addr, sz, g_pe.file_size)) {
        return PE_ERR_BAD_CERT;
    }
    if (sz < PE_WIN_CERT_HDR_SIZE) {
        return PE_ERR_BAD_CERT;
    }

    pos = addr;
    end = addr + sz;
    while (pos < end) {
        DWORD dw_len;
        WORD  w_type;
        DWORD aligned;

        if (count >= PE_MAX_CERTS) {
            return PE_ERR_BAD_CERT;
        }
        if (!range_ok(pos, PE_WIN_CERT_HDR_SIZE, end)) {
            return PE_ERR_BAD_CERT;
        }
        dw_len = rd_u32(g_image_buf, pos);
        w_type = rd_u16(g_image_buf, pos + 6u);
        if (dw_len < PE_WIN_CERT_HDR_SIZE || !range_ok(pos, dw_len, end)) {
            return PE_ERR_BAD_CERT;
        }
        if (count == 0u) {
            first_type = (DWORD)w_type;
        }
        count++;

        /* Advance to 8-byte aligned offset. */
        aligned = (dw_len + 7u) & ~7u;
        if (aligned < dw_len) {
            return PE_ERR_BAD_CERT;
        }
        if (aligned > end - pos) {
            /* Last certificate may omit trailing alignment padding. */
            if (pos + dw_len == end) {
                pos = end;
            } else {
                return PE_ERR_BAD_CERT;
            }
        } else {
            pos += aligned;
        }
    }

    wr_u32(g_out_buf, 0u,  addr);
    wr_u32(g_out_buf, 4u,  sz);
    wr_u32(g_out_buf, 8u,  count);
    wr_u32(g_out_buf, 12u, first_type);
    return (INT32)count;
}
