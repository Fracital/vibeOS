/*
 * Standalone freestanding wasm32 PE/COFF Base Relocation (.reloc) block walker
 * and applier, plus COFF object header, section table, symbol table, string
 * table parser, and relocation type name table.
 *
 * Specification origins:
 *   - Microsoft PE/COFF Format Specification:
 *     - Section 5.6: The .reloc Section (IMAGE_BASE_RELOCATION, 8-byte header
 *       + 16-bit type/offset entries: ABSOLUTE 0, HIGH 1, LOW 2, HIGHLOW 3,
 *       HIGHADJ 4, DIR64 10).
 *     - Section 3.3: COFF File Header (20 bytes).
 *     - Section 4: Section Table (40-byte IMAGE_SECTION_HEADER entries).
 *     - Section 5.2: COFF Relocations (10-byte IMAGE_RELOCATION entries).
 *     - Section 5.4: COFF Symbol Table (18-byte IMAGE_SYMBOL entries with
 *       auxiliary symbol counts and long-name string table offsets).
 *     - Section 5.6 / 5.7: COFF String Table (4-byte inclusive length + NUL
 *       terminated UTF-8/ASCII strings).
 *     - COFF Relocation Type constants for I386 (0x014C), AMD64 (0x8664),
 *       ARMNT (0x01C4), and ARM64 (0xAA64).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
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
typedef int16_t  INT16;
typedef int32_t  INT32;
typedef int64_t  INT64;

/* ---- Version and constants ---- */

#define COFF_RELOC_MODULE_VERSION     0x00010000u

/* Base relocation header and entry bitfields */
#define IMAGE_BASE_RELOC_HDR_SIZE     8u
#define IMAGE_RELOC_TYPE_SHIFT        12u
#define IMAGE_RELOC_OFFSET_MASK       0x0FFFu

/* PE base relocation types (IMAGE_REL_BASED_*) */
#define IMAGE_REL_BASED_ABSOLUTE      0u
#define IMAGE_REL_BASED_HIGH          1u
#define IMAGE_REL_BASED_LOW           2u
#define IMAGE_REL_BASED_HIGHLOW       3u
#define IMAGE_REL_BASED_HIGHADJ       4u
#define IMAGE_REL_BASED_MIPS_JMPADDR  5u
#define IMAGE_REL_BASED_SECTION       6u
#define IMAGE_REL_BASED_REL32         7u
#define IMAGE_REL_BASED_MIPS_JMPADDR16 9u
#define IMAGE_REL_BASED_DIR64         10u

/* COFF structure sizes */
#define COFF_HEADER_SIZE              20u
#define COFF_SECTION_HEADER_SIZE      40u
#define COFF_RELOC_ENTRY_SIZE         10u
#define COFF_SYMBOL_SIZE              18u
#define COFF_STRTAB_MIN_SIZE          4u

/* COFF machine types */
#define IMAGE_FILE_MACHINE_UNKNOWN    0x0000u
#define IMAGE_FILE_MACHINE_I386       0x014Cu
#define IMAGE_FILE_MACHINE_ARMNT      0x01C4u
#define IMAGE_FILE_MACHINE_AMD64      0x8664u
#define IMAGE_FILE_MACHINE_ARM64      0xAA64u

/* Static capacity limits */
#define MAX_RELOC_BUF_SIZE            262144u   /* 256 KiB */
#define MAX_IMAGE_BUF_SIZE            1048576u  /* 1 MiB */
#define MAX_COFF_BUF_SIZE             524288u   /* 512 KiB */
#define MAX_SCRATCH_BUF_SIZE          1024u

#define MAX_RELOC_BLOCKS              4096u
#define MAX_RELOC_ENTRIES             65536u
#define MAX_COFF_SECTIONS             128u
#define MAX_COFF_SYMBOLS              8192u

/* Status / error codes */
#define CR_OK                         0
#define CR_ERR_PARAM                 (-1)
#define CR_ERR_NOT_PARSED            (-2)
#define CR_ERR_TRUNCATED             (-3)
#define CR_ERR_BAD_BLOCK             (-4)
#define CR_ERR_OVERFLOW              (-5)
#define CR_ERR_BOUNDS                (-6)
#define CR_ERR_BAD_INDEX             (-7)
#define CR_ERR_BAD_HEADER            (-8)
#define CR_ERR_BAD_STRTAB            (-9)
#define CR_ERR_BAD_SYMTAB            (-10)

/* ---- Internal structures ---- */

typedef struct {
    DWORD file_offset;
    DWORD virtual_address;
    DWORD size_of_block;
    DWORD first_entry_idx;
    DWORD entry_count;
} RelocBlock;

typedef struct {
    DWORD block_idx;
    DWORD rva;
    WORD  offset;
    WORD  raw_entry;
    WORD  highadj_param;
    BYTE  type;
    BYTE  has_highadj_param;
} RelocEntry;

typedef struct {
    DWORD applied_count;
    DWORD abs_count;
    DWORD unsupported_count;
    DWORD oob_count;
    QWORD last_delta;
} RelocApplyStats;

typedef struct {
    BYTE  raw_name[8];
    DWORD virtual_size;
    DWORD virtual_address;
    DWORD size_of_raw_data;
    DWORD ptr_to_raw_data;
    DWORD ptr_to_relocs;
    DWORD ptr_to_linenums;
    WORD  num_relocs;
    WORD  num_linenums;
    DWORD characteristics;
} CoffSection;

typedef struct {
    DWORD raw_index;
    BYTE  short_name[8];
    DWORD strtab_offset;
    BYTE  uses_strtab;
    BYTE  storage_class;
    BYTE  aux_count;
    BYTE  reserved;
    DWORD value;
    INT16 section_number;
    WORD  type;
} CoffSymbol;

/* ---- Static module state (keeps wasm32 stack usage tiny) ---- */

static BYTE            g_reloc_buf[MAX_RELOC_BUF_SIZE];
static BYTE            g_image_buf[MAX_IMAGE_BUF_SIZE];
static BYTE            g_coff_buf[MAX_COFF_BUF_SIZE];
static BYTE            g_scratch_buf[MAX_SCRATCH_BUF_SIZE];

static RelocBlock      g_reloc_blocks[MAX_RELOC_BLOCKS];
static RelocEntry      g_reloc_entries[MAX_RELOC_ENTRIES];
static DWORD           g_reloc_type_counts[16];
static DWORD           g_reloc_block_count = 0u;
static DWORD           g_reloc_entry_count = 0u;
static DWORD           g_reloc_parsed_len  = 0u;
static BYTE            g_reloc_parsed      = 0u;
static RelocApplyStats g_apply_stats;

static WORD            g_coff_machine      = 0u;
static WORD            g_coff_num_sections = 0u;
static DWORD           g_coff_timestamp    = 0u;
static DWORD           g_coff_symtab_off   = 0u;
static DWORD           g_coff_raw_symcount = 0u;
static WORD            g_coff_opt_hdr_size = 0u;
static WORD            g_coff_chars        = 0u;
static DWORD           g_coff_strtab_off   = 0u;
static DWORD           g_coff_strtab_size  = 0u;
static DWORD           g_coff_file_len     = 0u;
static DWORD           g_coff_primary_syms = 0u;
static BYTE            g_coff_parsed       = 0u;
static const BYTE     *g_coff_active_ptr   = NULL;

static CoffSection     g_coff_sections[MAX_COFF_SECTIONS];
static CoffSymbol      g_coff_symbols[MAX_COFF_SYMBOLS];

/* ---- Freestanding byte/memory helpers ---- */

INTERNAL void mem_zero_vol(volatile BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void mem_copy_vol(volatile BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL WORD rd_u16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_u32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD rd_u64(const BYTE *p) {
    return (QWORD)rd_u32(p) | ((QWORD)rd_u32(p + 4u) << 32);
}

INTERNAL void wr_u16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_u64(BYTE *p, QWORD v) {
    wr_u32(p, (DWORD)(v & 0xFFFFFFFFu));
    wr_u32(p + 4u, (DWORD)(v >> 32));
}

INTERNAL DWORD str_len_ascii(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL DWORD copy_cstr(BYTE *out, DWORD cap, const char *s) {
    DWORD i = 0u;
    if (!out || cap == 0u || !s) {
        return 0u;
    }
    while (s[i] != '\0' && i + 1u < cap) {
        out[i] = (BYTE)s[i];
        i++;
    }
    out[i] = 0u;
    return i;
}

INTERNAL INT32 parse_decimal_u32(const BYTE *p, DWORD max_len, DWORD *out_val) {
    DWORD i = 0u;
    QWORD acc = 0u;
    DWORD digits = 0u;
    while (i < max_len && p[i] != 0u) {
        BYTE c = p[i];
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return CR_ERR_BAD_STRTAB;
        }
        acc = acc * 10u + (QWORD)(c - (BYTE)'0');
        if (acc > 0xFFFFFFFFULL) {
            return CR_ERR_OVERFLOW;
        }
        digits++;
        i++;
    }
    if (digits == 0u) {
        return CR_ERR_BAD_STRTAB;
    }
    *out_val = (DWORD)acc;
    return CR_OK;
}

INTERNAL INT32 bytes_equal(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- Internal name table helpers ---- */

INTERNAL const char *base_reloc_type_cstr(DWORD type) {
    switch (type) {
        case IMAGE_REL_BASED_ABSOLUTE:       return "ABSOLUTE";
        case IMAGE_REL_BASED_HIGH:           return "HIGH";
        case IMAGE_REL_BASED_LOW:            return "LOW";
        case IMAGE_REL_BASED_HIGHLOW:        return "HIGHLOW";
        case IMAGE_REL_BASED_HIGHADJ:        return "HIGHADJ";
        case IMAGE_REL_BASED_MIPS_JMPADDR:   return "MIPS_JMPADDR";
        case IMAGE_REL_BASED_SECTION:        return "SECTION";
        case IMAGE_REL_BASED_REL32:          return "REL32";
        case IMAGE_REL_BASED_MIPS_JMPADDR16: return "MIPS_JMPADDR16";
        case IMAGE_REL_BASED_DIR64:          return "DIR64";
        default:                             return "UNKNOWN";
    }
}

INTERNAL const char *coff_reloc_i386_cstr(DWORD type) {
    switch (type) {
        case 0x0000u: return "IMAGE_REL_I386_ABSOLUTE";
        case 0x0001u: return "IMAGE_REL_I386_DIR16";
        case 0x0002u: return "IMAGE_REL_I386_REL16";
        case 0x0006u: return "IMAGE_REL_I386_DIR32";
        case 0x0007u: return "IMAGE_REL_I386_DIR32NB";
        case 0x0009u: return "IMAGE_REL_I386_SEG12";
        case 0x000Au: return "IMAGE_REL_I386_SECTION";
        case 0x000Bu: return "IMAGE_REL_I386_SECREL";
        case 0x000Cu: return "IMAGE_REL_I386_TOKEN";
        case 0x000Du: return "IMAGE_REL_I386_SECREL7";
        case 0x0014u: return "IMAGE_REL_I386_REL32";
        default:      return "IMAGE_REL_I386_UNKNOWN";
    }
}

INTERNAL const char *coff_reloc_amd64_cstr(DWORD type) {
    switch (type) {
        case 0x0000u: return "IMAGE_REL_AMD64_ABSOLUTE";
        case 0x0001u: return "IMAGE_REL_AMD64_ADDR64";
        case 0x0002u: return "IMAGE_REL_AMD64_ADDR32";
        case 0x0003u: return "IMAGE_REL_AMD64_ADDR32NB";
        case 0x0004u: return "IMAGE_REL_AMD64_REL32";
        case 0x0005u: return "IMAGE_REL_AMD64_REL32_1";
        case 0x0006u: return "IMAGE_REL_AMD64_REL32_2";
        case 0x0007u: return "IMAGE_REL_AMD64_REL32_3";
        case 0x0008u: return "IMAGE_REL_AMD64_REL32_4";
        case 0x0009u: return "IMAGE_REL_AMD64_REL32_5";
        case 0x000Au: return "IMAGE_REL_AMD64_SECTION";
        case 0x000Bu: return "IMAGE_REL_AMD64_SECREL";
        case 0x000Cu: return "IMAGE_REL_AMD64_SECREL7";
        case 0x000Du: return "IMAGE_REL_AMD64_TOKEN";
        case 0x000Eu: return "IMAGE_REL_AMD64_SREL32";
        case 0x000Fu: return "IMAGE_REL_AMD64_PAIR";
        case 0x0010u: return "IMAGE_REL_AMD64_SSPAN32";
        default:      return "IMAGE_REL_AMD64_UNKNOWN";
    }
}

INTERNAL const char *coff_reloc_armnt_cstr(DWORD type) {
    switch (type) {
        case 0x0000u: return "IMAGE_REL_ARM_ABSOLUTE";
        case 0x0001u: return "IMAGE_REL_ARM_ADDR32";
        case 0x0002u: return "IMAGE_REL_ARM_ADDR32NB";
        case 0x0003u: return "IMAGE_REL_ARM_BRANCH24";
        case 0x0004u: return "IMAGE_REL_ARM_BRANCH11";
        case 0x000Au: return "IMAGE_REL_ARM_REL32";
        case 0x000Eu: return "IMAGE_REL_ARM_SECTION";
        case 0x000Fu: return "IMAGE_REL_ARM_SECREL";
        case 0x0010u: return "IMAGE_REL_ARM_MOV32";
        case 0x0011u: return "IMAGE_REL_ARM_MOV32T";
        case 0x0012u: return "IMAGE_REL_ARM_BRANCH20T";
        case 0x0014u: return "IMAGE_REL_ARM_BRANCH24T";
        case 0x0015u: return "IMAGE_REL_ARM_BLX23T";
        case 0x0016u: return "IMAGE_REL_ARM_PAIR";
        default:      return "IMAGE_REL_ARM_UNKNOWN";
    }
}

INTERNAL const char *coff_reloc_arm64_cstr(DWORD type) {
    switch (type) {
        case 0x0000u: return "IMAGE_REL_ARM64_ABSOLUTE";
        case 0x0001u: return "IMAGE_REL_ARM64_ADDR32";
        case 0x0002u: return "IMAGE_REL_ARM64_ADDR32NB";
        case 0x0003u: return "IMAGE_REL_ARM64_BRANCH26";
        case 0x0004u: return "IMAGE_REL_ARM64_PAGEBASE_REL21";
        case 0x0005u: return "IMAGE_REL_ARM64_REL21";
        case 0x0006u: return "IMAGE_REL_ARM64_PAGEOFFSET_12A";
        case 0x0007u: return "IMAGE_REL_ARM64_PAGEOFFSET_12L";
        case 0x0008u: return "IMAGE_REL_ARM64_SECREL";
        case 0x0009u: return "IMAGE_REL_ARM64_SECREL_LOW12A";
        case 0x000Au: return "IMAGE_REL_ARM64_SECREL_HIGH12A";
        case 0x000Bu: return "IMAGE_REL_ARM64_SECREL_LOW12L";
        case 0x000Cu: return "IMAGE_REL_ARM64_TOKEN";
        case 0x000Du: return "IMAGE_REL_ARM64_SECTION";
        case 0x000Eu: return "IMAGE_REL_ARM64_ADDR64";
        case 0x000Fu: return "IMAGE_REL_ARM64_BRANCH19";
        case 0x0010u: return "IMAGE_REL_ARM64_BRANCH14";
        case 0x0011u: return "IMAGE_REL_ARM64_REL32";
        default:      return "IMAGE_REL_ARM64_UNKNOWN";
    }
}

INTERNAL const char *coff_reloc_cstr(DWORD machine, DWORD type) {
    switch (machine) {
        case IMAGE_FILE_MACHINE_I386:  return coff_reloc_i386_cstr(type);
        case IMAGE_FILE_MACHINE_AMD64: return coff_reloc_amd64_cstr(type);
        case IMAGE_FILE_MACHINE_ARMNT: return coff_reloc_armnt_cstr(type);
        case IMAGE_FILE_MACHINE_ARM64: return coff_reloc_arm64_cstr(type);
        default:                       return "IMAGE_REL_UNKNOWN_MACHINE";
    }
}

/* ---- Internal COFF string lookup helper ---- */

INTERNAL INT32 strtab_read_internal(DWORD offset, BYTE *out, DWORD cap, DWORD *out_len) {
    DWORD abs_off;
    DWORD i = 0u;
    if (!g_coff_parsed || !g_coff_active_ptr) {
        return CR_ERR_NOT_PARSED;
    }
    if (!out || cap == 0u) {
        return CR_ERR_PARAM;
    }
    if (g_coff_strtab_size < COFF_STRTAB_MIN_SIZE) {
        return CR_ERR_BAD_STRTAB;
    }
    if (offset < COFF_STRTAB_MIN_SIZE || offset >= g_coff_strtab_size) {
        return CR_ERR_BAD_STRTAB;
    }
    abs_off = g_coff_strtab_off + offset;
    if (abs_off < g_coff_strtab_off || abs_off >= g_coff_file_len) {
        return CR_ERR_BAD_STRTAB;
    }
    while (offset + i < g_coff_strtab_size) {
        BYTE c = g_coff_active_ptr[g_coff_strtab_off + offset + i];
        if (c == 0u) {
            break;
        }
        if (i + 1u < cap) {
            out[i] = c;
        }
        i++;
    }
    if (i < cap) {
        out[i] = 0u;
    } else {
        out[cap - 1u] = 0u;
    }
    if (out_len) {
        *out_len = (i + 1u < cap) ? i : (cap - 1u);
    }
    return CR_OK;
}

INTERNAL INT32 copy_short_name8(const BYTE *name8, BYTE *out, DWORD cap, DWORD *out_len) {
    DWORD i = 0u;
    if (!out || cap == 0u) {
        return CR_ERR_PARAM;
    }
    while (i < 8u && name8[i] != 0u && i + 1u < cap) {
        out[i] = name8[i];
        i++;
    }
    out[i] = 0u;
    if (out_len) {
        *out_len = i;
    }
    return CR_OK;
}

/* ---- Module lifecycle and buffer accessors ---- */

WASM_EXPORT DWORD coff_reloc_version(void) {
    return COFF_RELOC_MODULE_VERSION;
}

WASM_EXPORT void coff_reloc_reset(void) {
    DWORD i;
    g_reloc_block_count = 0u;
    g_reloc_entry_count = 0u;
    g_reloc_parsed_len  = 0u;
    g_reloc_parsed      = 0u;
    for (i = 0u; i < 16u; i++) {
        g_reloc_type_counts[i] = 0u;
    }
    mem_zero_vol((volatile BYTE *)&g_apply_stats, (DWORD)sizeof(g_apply_stats));

    g_coff_machine      = 0u;
    g_coff_num_sections = 0u;
    g_coff_timestamp    = 0u;
    g_coff_symtab_off   = 0u;
    g_coff_raw_symcount = 0u;
    g_coff_opt_hdr_size = 0u;
    g_coff_chars        = 0u;
    g_coff_strtab_off   = 0u;
    g_coff_strtab_size  = 0u;
    g_coff_file_len     = 0u;
    g_coff_primary_syms = 0u;
    g_coff_parsed       = 0u;
    g_coff_active_ptr   = NULL;
}

WASM_EXPORT BYTE *coff_reloc_get_reloc_buf(void) {
    return g_reloc_buf;
}

WASM_EXPORT DWORD coff_reloc_get_reloc_buf_cap(void) {
    return MAX_RELOC_BUF_SIZE;
}

WASM_EXPORT BYTE *coff_reloc_get_image_buf(void) {
    return g_image_buf;
}

WASM_EXPORT DWORD coff_reloc_get_image_buf_cap(void) {
    return MAX_IMAGE_BUF_SIZE;
}

WASM_EXPORT BYTE *coff_reloc_get_coff_buf(void) {
    return g_coff_buf;
}

WASM_EXPORT DWORD coff_reloc_get_coff_buf_cap(void) {
    return MAX_COFF_BUF_SIZE;
}

WASM_EXPORT BYTE *coff_reloc_get_scratch_buf(void) {
    return g_scratch_buf;
}

WASM_EXPORT DWORD coff_reloc_get_scratch_buf_cap(void) {
    return MAX_SCRATCH_BUF_SIZE;
}

/* ---- PE .reloc IMAGE_BASE_RELOCATION walker ---- */

WASM_EXPORT INT32 reloc_parse_ptr(const BYTE *buf, DWORD len) {
    DWORD pos = 0u;
    DWORD i;

    g_reloc_block_count = 0u;
    g_reloc_entry_count = 0u;
    g_reloc_parsed_len  = 0u;
    g_reloc_parsed      = 0u;
    for (i = 0u; i < 16u; i++) {
        g_reloc_type_counts[i] = 0u;
    }

    if (!buf || len == 0u) {
        return CR_ERR_PARAM;
    }

    while (pos < len) {
        DWORD block_va;
        DWORD block_size;
        DWORD block_end;
        DWORD entry_pos;
        DWORD block_idx;
        DWORD first_entry;
        DWORD block_entries = 0u;

        if (len - pos < IMAGE_BASE_RELOC_HDR_SIZE) {
            return CR_ERR_TRUNCATED;
        }

        block_va   = rd_u32(buf + pos);
        block_size = rd_u32(buf + pos + 4u);

        /* Zero terminator block marks end of relocation stream. */
        if (block_va == 0u && block_size == 0u) {
            break;
        }

        if (block_size < IMAGE_BASE_RELOC_HDR_SIZE || (block_size & 1u) != 0u) {
            return CR_ERR_BAD_BLOCK;
        }
        if (block_size > len - pos) {
            return CR_ERR_TRUNCATED;
        }
        if (g_reloc_block_count >= MAX_RELOC_BLOCKS) {
            return CR_ERR_OVERFLOW;
        }

        block_idx   = g_reloc_block_count;
        first_entry = g_reloc_entry_count;
        block_end   = pos + block_size;
        entry_pos   = pos + IMAGE_BASE_RELOC_HDR_SIZE;

        while (entry_pos < block_end) {
            WORD raw = rd_u16(buf + entry_pos);
            BYTE type = (BYTE)(raw >> IMAGE_RELOC_TYPE_SHIFT);
            WORD off  = (WORD)(raw & IMAGE_RELOC_OFFSET_MASK);
            WORD adj_param = 0u;
            BYTE has_adj = 0u;
            DWORD rva;

            if (block_va > 0xFFFFFFFFu - (DWORD)off) {
                return CR_ERR_OVERFLOW;
            }
            rva = block_va + (DWORD)off;

            entry_pos += 2u;
            if (type == IMAGE_REL_BASED_HIGHADJ) {
                if (entry_pos + 2u > block_end) {
                    return CR_ERR_TRUNCATED;
                }
                adj_param = rd_u16(buf + entry_pos);
                has_adj = 1u;
                entry_pos += 2u;
            }

            if (g_reloc_entry_count >= MAX_RELOC_ENTRIES) {
                return CR_ERR_OVERFLOW;
            }

            g_reloc_entries[g_reloc_entry_count].block_idx         = block_idx;
            g_reloc_entries[g_reloc_entry_count].rva               = rva;
            g_reloc_entries[g_reloc_entry_count].offset            = off;
            g_reloc_entries[g_reloc_entry_count].raw_entry         = raw;
            g_reloc_entries[g_reloc_entry_count].highadj_param     = adj_param;
            g_reloc_entries[g_reloc_entry_count].type              = type;
            g_reloc_entries[g_reloc_entry_count].has_highadj_param = has_adj;

            g_reloc_type_counts[type & 0x0Fu]++;
            g_reloc_entry_count++;
            block_entries++;
        }

        g_reloc_blocks[block_idx].file_offset     = pos;
        g_reloc_blocks[block_idx].virtual_address = block_va;
        g_reloc_blocks[block_idx].size_of_block   = block_size;
        g_reloc_blocks[block_idx].first_entry_idx = first_entry;
        g_reloc_blocks[block_idx].entry_count     = block_entries;
        g_reloc_block_count++;

        pos = block_end;
    }

    g_reloc_parsed_len = len;
    g_reloc_parsed     = 1u;
    return (INT32)g_reloc_entry_count;
}

WASM_EXPORT INT32 reloc_parse(DWORD len) {
    if (len == 0u || len > MAX_RELOC_BUF_SIZE) {
        return CR_ERR_PARAM;
    }
    return reloc_parse_ptr(g_reloc_buf, len);
}

WASM_EXPORT DWORD reloc_get_block_count(void) {
    return g_reloc_parsed ? g_reloc_block_count : 0u;
}

WASM_EXPORT DWORD reloc_get_entry_count(void) {
    return g_reloc_parsed ? g_reloc_entry_count : 0u;
}

WASM_EXPORT DWORD reloc_get_parsed_len(void) {
    return g_reloc_parsed ? g_reloc_parsed_len : 0u;
}

WASM_EXPORT DWORD reloc_get_block_offset(DWORD block_idx) {
    if (!g_reloc_parsed || block_idx >= g_reloc_block_count) {
        return 0u;
    }
    return g_reloc_blocks[block_idx].file_offset;
}

WASM_EXPORT DWORD reloc_get_block_va(DWORD block_idx) {
    if (!g_reloc_parsed || block_idx >= g_reloc_block_count) {
        return 0u;
    }
    return g_reloc_blocks[block_idx].virtual_address;
}

WASM_EXPORT DWORD reloc_get_block_size(DWORD block_idx) {
    if (!g_reloc_parsed || block_idx >= g_reloc_block_count) {
        return 0u;
    }
    return g_reloc_blocks[block_idx].size_of_block;
}

WASM_EXPORT DWORD reloc_get_block_first_entry(DWORD block_idx) {
    if (!g_reloc_parsed || block_idx >= g_reloc_block_count) {
        return 0u;
    }
    return g_reloc_blocks[block_idx].first_entry_idx;
}

WASM_EXPORT DWORD reloc_get_block_entry_count(DWORD block_idx) {
    if (!g_reloc_parsed || block_idx >= g_reloc_block_count) {
        return 0u;
    }
    return g_reloc_blocks[block_idx].entry_count;
}

WASM_EXPORT DWORD reloc_get_entry_block(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return g_reloc_entries[entry_idx].block_idx;
}

WASM_EXPORT DWORD reloc_get_entry_type(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return (DWORD)g_reloc_entries[entry_idx].type;
}

WASM_EXPORT DWORD reloc_get_entry_offset(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return (DWORD)g_reloc_entries[entry_idx].offset;
}

WASM_EXPORT DWORD reloc_get_entry_rva(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return g_reloc_entries[entry_idx].rva;
}

WASM_EXPORT DWORD reloc_get_entry_raw(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return (DWORD)g_reloc_entries[entry_idx].raw_entry;
}

WASM_EXPORT DWORD reloc_get_entry_highadj_param(DWORD entry_idx) {
    if (!g_reloc_parsed || entry_idx >= g_reloc_entry_count) {
        return 0u;
    }
    return (DWORD)g_reloc_entries[entry_idx].highadj_param;
}

WASM_EXPORT DWORD reloc_get_type_count(DWORD type) {
    if (!g_reloc_parsed || type >= 16u) {
        return 0u;
    }
    return g_reloc_type_counts[type];
}

WASM_EXPORT const BYTE *reloc_base_type_name(DWORD type) {
    return (const BYTE *)base_reloc_type_cstr(type);
}

WASM_EXPORT DWORD reloc_base_type_name_copy(DWORD type, BYTE *out, DWORD cap) {
    return copy_cstr(out, cap, base_reloc_type_cstr(type));
}

/* ---- In-place PE base relocation applier ---- */

WASM_EXPORT INT32 reloc_apply_ptr(BYTE *image, DWORD image_size,
                                  QWORD image_base, QWORD new_base) {
    QWORD udelta;
    DWORD i;
    DWORD delta_lo;
    DWORD delta_hi;

    mem_zero_vol((volatile BYTE *)&g_apply_stats, (DWORD)sizeof(g_apply_stats));

    if (!g_reloc_parsed) {
        return CR_ERR_NOT_PARSED;
    }
    if (!image || image_size == 0u) {
        return CR_ERR_PARAM;
    }

    /* Two's complement unsigned subtraction avoids signed overflow UB. */
    udelta   = new_base - image_base;
    delta_lo = (DWORD)(udelta & 0xFFFFFFFFu);
    delta_hi = (DWORD)((udelta >> 16) & 0xFFFFu);
    g_apply_stats.last_delta = udelta;

    for (i = 0u; i < g_reloc_entry_count; i++) {
        const RelocEntry *e = &g_reloc_entries[i];
        DWORD rva = e->rva;

        switch (e->type) {
            case IMAGE_REL_BASED_ABSOLUTE:
                g_apply_stats.abs_count++;
                break;

            case IMAGE_REL_BASED_HIGH: {
                WORD v;
                if (rva > image_size || image_size - rva < 2u) {
                    g_apply_stats.oob_count++;
                    return CR_ERR_BOUNDS;
                }
                v = rd_u16(image + rva);
                v = (WORD)(v + (WORD)delta_hi);
                wr_u16(image + rva, v);
                g_apply_stats.applied_count++;
                break;
            }

            case IMAGE_REL_BASED_LOW: {
                WORD v;
                if (rva > image_size || image_size - rva < 2u) {
                    g_apply_stats.oob_count++;
                    return CR_ERR_BOUNDS;
                }
                v = rd_u16(image + rva);
                v = (WORD)(v + (WORD)(delta_lo & 0xFFFFu));
                wr_u16(image + rva, v);
                g_apply_stats.applied_count++;
                break;
            }

            case IMAGE_REL_BASED_HIGHLOW: {
                DWORD v;
                if (rva > image_size || image_size - rva < 4u) {
                    g_apply_stats.oob_count++;
                    return CR_ERR_BOUNDS;
                }
                v = rd_u32(image + rva);
                v = v + delta_lo;
                wr_u32(image + rva, v);
                g_apply_stats.applied_count++;
                break;
            }

            case IMAGE_REL_BASED_HIGHADJ: {
                WORD v;
                INT32 adj;
                DWORD tmp;
                WORD res;
                if (rva > image_size || image_size - rva < 2u) {
                    g_apply_stats.oob_count++;
                    return CR_ERR_BOUNDS;
                }
                v   = rd_u16(image + rva);
                adj = (INT32)(INT16)e->highadj_param;
                tmp = ((DWORD)v << 16) + (DWORD)adj + delta_lo;
                res = (WORD)((tmp + 0x8000u) >> 16);
                wr_u16(image + rva, res);
                g_apply_stats.applied_count++;
                break;
            }

            case IMAGE_REL_BASED_DIR64: {
                QWORD v;
                if (rva > image_size || image_size - rva < 8u) {
                    g_apply_stats.oob_count++;
                    return CR_ERR_BOUNDS;
                }
                v = rd_u64(image + rva);
                v = v + udelta;
                wr_u64(image + rva, v);
                g_apply_stats.applied_count++;
                break;
            }

            default:
                g_apply_stats.unsupported_count++;
                break;
        }
    }

    return CR_OK;
}

WASM_EXPORT INT32 reloc_apply_image(DWORD image_size,
                                    QWORD image_base, QWORD new_base) {
    if (image_size == 0u || image_size > MAX_IMAGE_BUF_SIZE) {
        return CR_ERR_PARAM;
    }
    return reloc_apply_ptr(g_image_buf, image_size, image_base, new_base);
}

WASM_EXPORT INT32 reloc_apply_image_delta32(DWORD image_size, INT32 delta) {
    QWORD base = 0x10000000ULL;
    QWORD target = (QWORD)((INT64)base + (INT64)delta);
    return reloc_apply_image(image_size, base, target);
}

WASM_EXPORT DWORD reloc_apply_get_applied_count(void) {
    return g_apply_stats.applied_count;
}

WASM_EXPORT DWORD reloc_apply_get_abs_count(void) {
    return g_apply_stats.abs_count;
}

WASM_EXPORT DWORD reloc_apply_get_unsupported_count(void) {
    return g_apply_stats.unsupported_count;
}

WASM_EXPORT DWORD reloc_apply_get_oob_count(void) {
    return g_apply_stats.oob_count;
}

WASM_EXPORT DWORD reloc_apply_get_last_delta_lo(void) {
    return (DWORD)(g_apply_stats.last_delta & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD reloc_apply_get_last_delta_hi(void) {
    return (DWORD)(g_apply_stats.last_delta >> 32);
}

/* ---- COFF object header + section + symbol + string table parser ---- */

WASM_EXPORT INT32 coff_parse_ptr(const BYTE *buf, DWORD len) {
    DWORD sec_table_off;
    DWORD sec_table_bytes;
    DWORD i;

    g_coff_machine      = 0u;
    g_coff_num_sections = 0u;
    g_coff_timestamp    = 0u;
    g_coff_symtab_off   = 0u;
    g_coff_raw_symcount = 0u;
    g_coff_opt_hdr_size = 0u;
    g_coff_chars        = 0u;
    g_coff_strtab_off   = 0u;
    g_coff_strtab_size  = 0u;
    g_coff_file_len     = 0u;
    g_coff_primary_syms = 0u;
    g_coff_parsed       = 0u;
    g_coff_active_ptr   = NULL;

    if (!buf || len < COFF_HEADER_SIZE) {
        return CR_ERR_TRUNCATED;
    }

    g_coff_machine      = rd_u16(buf + 0u);
    g_coff_num_sections = rd_u16(buf + 2u);
    g_coff_timestamp    = rd_u32(buf + 4u);
    g_coff_symtab_off   = rd_u32(buf + 8u);
    g_coff_raw_symcount = rd_u32(buf + 12u);
    g_coff_opt_hdr_size = rd_u16(buf + 16u);
    g_coff_chars        = rd_u16(buf + 18u);

    if (g_coff_num_sections > MAX_COFF_SECTIONS) {
        return CR_ERR_OVERFLOW;
    }

    sec_table_off = COFF_HEADER_SIZE + (DWORD)g_coff_opt_hdr_size;
    if (sec_table_off < COFF_HEADER_SIZE || sec_table_off > len) {
        return CR_ERR_BAD_HEADER;
    }
    sec_table_bytes = (DWORD)g_coff_num_sections * COFF_SECTION_HEADER_SIZE;
    if (sec_table_bytes > len - sec_table_off) {
        return CR_ERR_TRUNCATED;
    }

    for (i = 0u; i < (DWORD)g_coff_num_sections; i++) {
        const BYTE *sh = buf + sec_table_off + i * COFF_SECTION_HEADER_SIZE;
        CoffSection *s = &g_coff_sections[i];
        mem_copy_vol((volatile BYTE *)s->raw_name, sh, 8u);
        s->virtual_size    = rd_u32(sh + 8u);
        s->virtual_address = rd_u32(sh + 12u);
        s->size_of_raw_data = rd_u32(sh + 16u);
        s->ptr_to_raw_data = rd_u32(sh + 20u);
        s->ptr_to_relocs   = rd_u32(sh + 24u);
        s->ptr_to_linenums = rd_u32(sh + 28u);
        s->num_relocs      = rd_u16(sh + 32u);
        s->num_linenums    = rd_u16(sh + 34u);
        s->characteristics = rd_u32(sh + 36u);
    }

    if (g_coff_symtab_off != 0u) {
        QWORD symtab_bytes = (QWORD)g_coff_raw_symcount * (QWORD)COFF_SYMBOL_SIZE;
        DWORD sym_idx = 0u;
        DWORD strtab_off;

        if (g_coff_symtab_off > len || symtab_bytes > (QWORD)(len - g_coff_symtab_off)) {
            return CR_ERR_BAD_SYMTAB;
        }

        while (sym_idx < g_coff_raw_symcount) {
            const BYTE *sy = buf + g_coff_symtab_off + sym_idx * COFF_SYMBOL_SIZE;
            CoffSymbol *out;
            DWORD zeroes;
            BYTE aux;

            if (g_coff_primary_syms >= MAX_COFF_SYMBOLS) {
                return CR_ERR_OVERFLOW;
            }
            out = &g_coff_symbols[g_coff_primary_syms];
            out->raw_index = sym_idx;
            zeroes = rd_u32(sy + 0u);
            if (zeroes == 0u) {
                mem_zero_vol((volatile BYTE *)out->short_name, 8u);
                out->strtab_offset = rd_u32(sy + 4u);
                out->uses_strtab   = 1u;
            } else {
                mem_copy_vol((volatile BYTE *)out->short_name, sy, 8u);
                out->strtab_offset = 0u;
                out->uses_strtab   = 0u;
            }
            out->value          = rd_u32(sy + 8u);
            out->section_number = (INT16)rd_u16(sy + 12u);
            out->type           = rd_u16(sy + 14u);
            out->storage_class  = sy[16];
            aux                 = sy[17];
            out->aux_count      = aux;
            out->reserved       = 0u;

            g_coff_primary_syms++;

            if ((DWORD)aux > g_coff_raw_symcount - (sym_idx + 1u)) {
                return CR_ERR_BAD_SYMTAB;
            }
            sym_idx += 1u + (DWORD)aux;
        }

        strtab_off = g_coff_symtab_off + (DWORD)symtab_bytes;
        if (strtab_off < len) {
            DWORD strtab_size;
            if (len - strtab_off < COFF_STRTAB_MIN_SIZE) {
                return CR_ERR_BAD_STRTAB;
            }
            strtab_size = rd_u32(buf + strtab_off);
            if (strtab_size < COFF_STRTAB_MIN_SIZE || strtab_size > len - strtab_off) {
                return CR_ERR_BAD_STRTAB;
            }
            g_coff_strtab_off  = strtab_off;
            g_coff_strtab_size = strtab_size;
        }
    }

    g_coff_file_len   = len;
    g_coff_active_ptr = buf;
    g_coff_parsed     = 1u;
    return CR_OK;
}

WASM_EXPORT INT32 coff_parse(DWORD len) {
    if (len < COFF_HEADER_SIZE || len > MAX_COFF_BUF_SIZE) {
        return CR_ERR_PARAM;
    }
    return coff_parse_ptr(g_coff_buf, len);
}

/* ---- COFF header getters ---- */

WASM_EXPORT DWORD coff_get_machine(void) {
    return g_coff_parsed ? (DWORD)g_coff_machine : 0u;
}

WASM_EXPORT DWORD coff_get_section_count(void) {
    return g_coff_parsed ? (DWORD)g_coff_num_sections : 0u;
}

WASM_EXPORT DWORD coff_get_timestamp(void) {
    return g_coff_parsed ? g_coff_timestamp : 0u;
}

WASM_EXPORT DWORD coff_get_symtab_offset(void) {
    return g_coff_parsed ? g_coff_symtab_off : 0u;
}

WASM_EXPORT DWORD coff_get_raw_symbol_count(void) {
    return g_coff_parsed ? g_coff_raw_symcount : 0u;
}

WASM_EXPORT DWORD coff_get_primary_symbol_count(void) {
    return g_coff_parsed ? g_coff_primary_syms : 0u;
}

WASM_EXPORT DWORD coff_get_opt_header_size(void) {
    return g_coff_parsed ? (DWORD)g_coff_opt_hdr_size : 0u;
}

WASM_EXPORT DWORD coff_get_characteristics(void) {
    return g_coff_parsed ? (DWORD)g_coff_chars : 0u;
}

WASM_EXPORT DWORD coff_get_strtab_offset(void) {
    return g_coff_parsed ? g_coff_strtab_off : 0u;
}

WASM_EXPORT DWORD coff_get_strtab_size(void) {
    return g_coff_parsed ? g_coff_strtab_size : 0u;
}

/* ---- COFF section getters ---- */

WASM_EXPORT INT32 coff_sec_copy_name(DWORD sec_idx, BYTE *out, DWORD cap) {
    const CoffSection *s;
    DWORD len = 0u;
    if (!g_coff_parsed) {
        return CR_ERR_NOT_PARSED;
    }
    if (sec_idx >= (DWORD)g_coff_num_sections) {
        return CR_ERR_BAD_INDEX;
    }
    if (!out || cap == 0u) {
        return CR_ERR_PARAM;
    }
    s = &g_coff_sections[sec_idx];
    if (s->raw_name[0] == (BYTE)'/') {
        DWORD off = 0u;
        INT32 rc = parse_decimal_u32(s->raw_name + 1u, 7u, &off);
        if (rc != CR_OK) {
            return rc;
        }
        rc = strtab_read_internal(off, out, cap, &len);
        return (rc == CR_OK) ? (INT32)len : rc;
    }
    copy_short_name8(s->raw_name, out, cap, &len);
    return (INT32)len;
}

WASM_EXPORT const BYTE *coff_sec_get_name_ptr(DWORD sec_idx) {
    g_scratch_buf[0] = 0u;
    if (coff_sec_copy_name(sec_idx, g_scratch_buf, MAX_SCRATCH_BUF_SIZE) < 0) {
        return g_scratch_buf;
    }
    return g_scratch_buf;
}

WASM_EXPORT DWORD coff_sec_get_vsize(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].virtual_size;
}

WASM_EXPORT DWORD coff_sec_get_vaddr(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].virtual_address;
}

WASM_EXPORT DWORD coff_sec_get_raw_size(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].size_of_raw_data;
}

WASM_EXPORT DWORD coff_sec_get_raw_ptr(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].ptr_to_raw_data;
}

WASM_EXPORT DWORD coff_sec_get_reloc_ptr(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].ptr_to_relocs;
}

WASM_EXPORT DWORD coff_sec_get_reloc_count(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return (DWORD)g_coff_sections[sec_idx].num_relocs;
}

WASM_EXPORT DWORD coff_sec_get_characteristics(DWORD sec_idx) {
    if (!g_coff_parsed || sec_idx >= (DWORD)g_coff_num_sections) {
        return 0u;
    }
    return g_coff_sections[sec_idx].characteristics;
}

INTERNAL const BYTE *coff_sec_reloc_ptr_checked(DWORD sec_idx, DWORD rel_idx) {
    const CoffSection *s;
    DWORD off;
    if (!g_coff_parsed || !g_coff_active_ptr) {
        return NULL;
    }
    if (sec_idx >= (DWORD)g_coff_num_sections) {
        return NULL;
    }
    s = &g_coff_sections[sec_idx];
    if (rel_idx >= (DWORD)s->num_relocs || s->ptr_to_relocs == 0u) {
        return NULL;
    }
    off = s->ptr_to_relocs + rel_idx * COFF_RELOC_ENTRY_SIZE;
    if (off < s->ptr_to_relocs || off > g_coff_file_len ||
        g_coff_file_len - off < COFF_RELOC_ENTRY_SIZE) {
        return NULL;
    }
    return g_coff_active_ptr + off;
}

WASM_EXPORT DWORD coff_sec_reloc_get_va(DWORD sec_idx, DWORD rel_idx) {
    const BYTE *r = coff_sec_reloc_ptr_checked(sec_idx, rel_idx);
    return r ? rd_u32(r + 0u) : 0u;
}

WASM_EXPORT DWORD coff_sec_reloc_get_sym_idx(DWORD sec_idx, DWORD rel_idx) {
    const BYTE *r = coff_sec_reloc_ptr_checked(sec_idx, rel_idx);
    return r ? rd_u32(r + 4u) : 0u;
}

WASM_EXPORT DWORD coff_sec_reloc_get_type(DWORD sec_idx, DWORD rel_idx) {
    const BYTE *r = coff_sec_reloc_ptr_checked(sec_idx, rel_idx);
    return r ? (DWORD)rd_u16(r + 8u) : 0u;
}

/* ---- COFF symbol & string table getters ---- */

WASM_EXPORT INT32 coff_strtab_copy(DWORD offset, BYTE *out, DWORD cap) {
    DWORD len = 0u;
    INT32 rc = strtab_read_internal(offset, out, cap, &len);
    return (rc == CR_OK) ? (INT32)len : rc;
}

WASM_EXPORT const BYTE *coff_strtab_get_ptr(DWORD offset) {
    g_scratch_buf[0] = 0u;
    if (strtab_read_internal(offset, g_scratch_buf, MAX_SCRATCH_BUF_SIZE, NULL) != CR_OK) {
        g_scratch_buf[0] = 0u;
    }
    return g_scratch_buf;
}

WASM_EXPORT INT32 coff_sym_copy_name(DWORD primary_idx, BYTE *out, DWORD cap) {
    const CoffSymbol *sym;
    DWORD len = 0u;
    if (!g_coff_parsed) {
        return CR_ERR_NOT_PARSED;
    }
    if (primary_idx >= g_coff_primary_syms) {
        return CR_ERR_BAD_INDEX;
    }
    if (!out || cap == 0u) {
        return CR_ERR_PARAM;
    }
    sym = &g_coff_symbols[primary_idx];
    if (sym->uses_strtab) {
        INT32 rc = strtab_read_internal(sym->strtab_offset, out, cap, &len);
        return (rc == CR_OK) ? (INT32)len : rc;
    }
    copy_short_name8(sym->short_name, out, cap, &len);
    return (INT32)len;
}

WASM_EXPORT const BYTE *coff_sym_get_name_ptr(DWORD primary_idx) {
    g_scratch_buf[0] = 0u;
    if (coff_sym_copy_name(primary_idx, g_scratch_buf, MAX_SCRATCH_BUF_SIZE) < 0) {
        g_scratch_buf[0] = 0u;
    }
    return g_scratch_buf;
}

WASM_EXPORT DWORD coff_sym_get_raw_index(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return g_coff_symbols[primary_idx].raw_index;
}

WASM_EXPORT DWORD coff_sym_get_value(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return g_coff_symbols[primary_idx].value;
}

WASM_EXPORT INT32 coff_sym_get_section_number(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0;
    }
    return (INT32)g_coff_symbols[primary_idx].section_number;
}

WASM_EXPORT DWORD coff_sym_get_type(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return (DWORD)g_coff_symbols[primary_idx].type;
}

WASM_EXPORT DWORD coff_sym_get_storage_class(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return (DWORD)g_coff_symbols[primary_idx].storage_class;
}

WASM_EXPORT DWORD coff_sym_get_aux_count(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return (DWORD)g_coff_symbols[primary_idx].aux_count;
}

WASM_EXPORT DWORD coff_sym_get_strtab_offset(DWORD primary_idx) {
    if (!g_coff_parsed || primary_idx >= g_coff_primary_syms) {
        return 0u;
    }
    return g_coff_symbols[primary_idx].uses_strtab
         ? g_coff_symbols[primary_idx].strtab_offset
         : 0u;
}

WASM_EXPORT INT32 coff_sym_find_by_name(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (!g_coff_parsed) {
        return CR_ERR_NOT_PARSED;
    }
    if (!name || name_len == 0u || name_len >= MAX_SCRATCH_BUF_SIZE) {
        return CR_ERR_PARAM;
    }
    for (i = 0u; i < g_coff_primary_syms; i++) {
        INT32 n = coff_sym_copy_name(i, g_scratch_buf, MAX_SCRATCH_BUF_SIZE);
        if (n >= 0 && (DWORD)n == name_len &&
            bytes_equal(g_scratch_buf, name, name_len)) {
            return (INT32)i;
        }
    }
    return CR_ERR_BAD_INDEX;
}

/* ---- COFF relocation type name table exports ---- */

WASM_EXPORT const BYTE *coff_reloc_type_name(DWORD machine, DWORD type) {
    return (const BYTE *)coff_reloc_cstr(machine, type);
}

WASM_EXPORT DWORD coff_reloc_type_name_copy(DWORD machine, DWORD type,
                                            BYTE *out, DWORD cap) {
    const char *s = coff_reloc_cstr(machine, type);
    return copy_cstr(out, cap, s);
}

WASM_EXPORT DWORD coff_reloc_type_name_len(DWORD machine, DWORD type) {
    return str_len_ascii(coff_reloc_cstr(machine, type));
}
