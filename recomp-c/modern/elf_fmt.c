/*
 * Standalone freestanding wasm32 ELF32 / ELF64 binary parser and validator.
 *
 * Backing subsystems:
 *   - Linux / WSL binary inspection and loader tooling (ELF32 and ELF64)
 *   - Endian-aware header, segment, section, symbol, and dynamic table parsing
 *   - Virtual address to file offset translation across PT_LOAD segments
 *
 * Specification origins:
 *   - System V Application Binary Interface (gABI), Edition 4.1+
 *   - ELF-64 Object File Format, Version 1.5 Draft 2
 *   - Linux elf(5) and GNU ELF extensions (PT_GNU_RELRO, PT_GNU_STACK,
 *     PT_TLS, DT_RUNPATH, DT_FLAGS_1, PN_XNUM, SHN_XINDEX)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters and buffers use BYTE (uint8_t).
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
typedef int64_t  INT64;

/* ---- Module version and limits ---- */

#define ELF_MODULE_VERSION      0x00010000u

#define ELF_IN_BUF_CAP          (4u * 1024u * 1024u)
#define ELF_OUT_BUF_CAP         4096u

#define ELF_MAX_PHDRS           64u
#define ELF_MAX_SHDRS           256u
#define ELF_MAX_DYN             256u
#define ELF_MAX_SYMS_SCAN       65536u
#define ELF_MAX_STR_LEN         1024u

/* ---- ELF identification (e_ident) constants ---- */

#define EI_MAG0                 0u
#define EI_MAG1                 1u
#define EI_MAG2                 2u
#define EI_MAG3                 3u
#define EI_CLASS                4u
#define EI_DATA                 5u
#define EI_VERSION              6u
#define EI_OSABI                7u
#define EI_ABIVERSION           8u
#define EI_NIDENT               16u

#define ELFMAG0                 0x7Fu
#define ELFMAG1                 0x45u /* 'E' */
#define ELFMAG2                 0x4Cu /* 'L' */
#define ELFMAG3                 0x46u /* 'F' */

#define ELFCLASSNONE            0u
#define ELFCLASS32              1u
#define ELFCLASS64              2u

#define ELFDATANONE             0u
#define ELFDATA2LSB             1u
#define ELFDATA2MSB             2u

#define EV_NONE                 0u
#define EV_CURRENT              1u

/* ---- ELF header sizes ---- */

#define ELF32_EHDR_SIZE         52u
#define ELF64_EHDR_SIZE         64u
#define ELF32_PHDR_SIZE         32u
#define ELF64_PHDR_SIZE         56u
#define ELF32_SHDR_SIZE         40u
#define ELF64_SHDR_SIZE         64u
#define ELF32_SYM_SIZE          16u
#define ELF64_SYM_SIZE          24u
#define ELF32_DYN_SIZE          8u
#define ELF64_DYN_SIZE          16u

/* ---- Special header counts / section indices ---- */

#define PN_XNUM                 0xFFFFu
#define SHN_UNDEF               0u
#define SHN_LORESERVE           0xFF00u
#define SHN_ABS                 0xFFF1u
#define SHN_COMMON              0xFFF2u
#define SHN_XINDEX              0xFFFFu

/* ---- e_type ---- */

#define ET_NONE                 0u
#define ET_REL                  1u
#define ET_EXEC                 2u
#define ET_DYN                  3u
#define ET_CORE                 4u

/* ---- e_machine (common subset) ---- */

#define EM_NONE                 0u
#define EM_386                  3u
#define EM_MIPS                 8u
#define EM_PPC                  20u
#define EM_PPC64                21u
#define EM_ARM                  40u
#define EM_X86_64               62u
#define EM_AARCH64              183u
#define EM_RISCV                243u

/* ---- Program header types (p_type) ---- */

#define PT_NULL                 0u
#define PT_LOAD                 1u
#define PT_DYNAMIC              2u
#define PT_INTERP               3u
#define PT_NOTE                 4u
#define PT_SHLIB                5u
#define PT_PHDR                 6u
#define PT_TLS                  7u
#define PT_GNU_EH_FRAME         0x6474E550u
#define PT_GNU_STACK            0x6474E551u
#define PT_GNU_RELRO            0x6474E552u

/* ---- Program header flags (p_flags) ---- */

#define PF_X                    0x1u
#define PF_W                    0x2u
#define PF_R                    0x4u

/* ---- Section header types (sh_type) ---- */

#define SHT_NULL                0u
#define SHT_PROGBITS            1u
#define SHT_SYMTAB              2u
#define SHT_STRTAB              3u
#define SHT_RELA                4u
#define SHT_HASH                5u
#define SHT_DYNAMIC             6u
#define SHT_NOTE                7u
#define SHT_NOBITS              8u
#define SHT_REL                 9u
#define SHT_SHLIB               10u
#define SHT_DYNSYM              11u
#define SHT_INIT_ARRAY          14u
#define SHT_FINI_ARRAY          15u
#define SHT_PREINIT_ARRAY       16u
#define SHT_GROUP               17u
#define SHT_SYMTAB_SHNDX        18u
#define SHT_GNU_HASH            0x6FFFFFF6u

/* ---- Dynamic table tags (d_tag) ---- */

#define DT_NULL                 0u
#define DT_NEEDED               1u
#define DT_PLTRELSZ             2u
#define DT_PLTGOT               3u
#define DT_HASH                 4u
#define DT_STRTAB               5u
#define DT_SYMTAB               6u
#define DT_RELA                 7u
#define DT_RELASZ               8u
#define DT_RELAENT              9u
#define DT_STRSZ                10u
#define DT_SYMENT               11u
#define DT_INIT                 12u
#define DT_FINI                 13u
#define DT_SONAME               14u
#define DT_RPATH                15u
#define DT_SYMBOLIC             16u
#define DT_REL                  17u
#define DT_RELSZ                18u
#define DT_RELENT               19u
#define DT_PLTREL               20u
#define DT_DEBUG                21u
#define DT_TEXTREL              22u
#define DT_JMPREL               23u
#define DT_BIND_NOW             24u
#define DT_INIT_ARRAY           25u
#define DT_FINI_ARRAY           26u
#define DT_INIT_ARRAYSZ         27u
#define DT_FINI_ARRAYSZ         28u
#define DT_RUNPATH              29u
#define DT_FLAGS                30u
#define DT_GNU_HASH             0x6FFFFEF5u
#define DT_FLAGS_1              0x6FFFFFFBu

/* ---- Symbol binding / type / visibility ---- */

#define ELF_ST_BIND(info)       (((BYTE)(info)) >> 4)
#define ELF_ST_TYPE(info)       (((BYTE)(info)) & 0x0Fu)
#define ELF_ST_VIS(other)       (((BYTE)(other)) & 0x03u)

#define STB_LOCAL               0u
#define STB_GLOBAL              1u
#define STB_WEAK                2u

#define STT_NOTYPE              0u
#define STT_OBJECT              1u
#define STT_FUNC                2u
#define STT_SECTION             3u
#define STT_FILE                4u
#define STT_COMMON              5u
#define STT_TLS                 6u

/* ---- Error codes ---- */

#define ELF_OK                  0
#define ELF_ERR_PARAM           (-1)
#define ELF_ERR_NOT_PARSED      (-2)
#define ELF_ERR_TRUNCATED       (-3)
#define ELF_ERR_BAD_MAGIC       (-4)
#define ELF_ERR_BAD_CLASS       (-5)
#define ELF_ERR_BAD_DATA        (-6)
#define ELF_ERR_BAD_VERSION     (-7)
#define ELF_ERR_BAD_EHSIZE      (-8)
#define ELF_ERR_BAD_PHENTSIZE   (-9)
#define ELF_ERR_BAD_SHENTSIZE   (-10)
#define ELF_ERR_BAD_PHDR_RANGE  (-11)
#define ELF_ERR_BAD_SHDR_RANGE  (-12)
#define ELF_ERR_BAD_SHSTRNDX    (-13)
#define ELF_ERR_NOT_FOUND       (-14)
#define ELF_ERR_OVERFLOW        (-15)
#define ELF_ERR_NO_TABLE        (-16)
#define ELF_ERR_BAD_OFFSET      (-17)

/* ---- Internal parsed structures ---- */

typedef struct {
    DWORD p_type;
    DWORD p_flags;
    QWORD p_offset;
    QWORD p_vaddr;
    QWORD p_paddr;
    QWORD p_filesz;
    QWORD p_memsz;
    QWORD p_align;
} ElfPhdr;

typedef struct {
    DWORD sh_name;
    DWORD sh_type;
    QWORD sh_flags;
    QWORD sh_addr;
    QWORD sh_offset;
    QWORD sh_size;
    DWORD sh_link;
    DWORD sh_info;
    QWORD sh_addralign;
    QWORD sh_entsize;
} ElfShdr;

typedef struct {
    QWORD d_tag;
    QWORD d_val;
} ElfDyn;

typedef struct {
    DWORD st_name;
    BYTE  st_info;
    BYTE  st_other;
    WORD  st_shndx;
    QWORD st_value;
    QWORD st_size;
} ElfSym;

typedef struct {
    int   valid;
    const BYTE *base;
    DWORD file_size;

    /* e_ident */
    BYTE  ei_class;
    BYTE  ei_data;
    BYTE  ei_version;
    BYTE  ei_osabi;
    BYTE  ei_abiversion;

    /* ELF header */
    WORD  e_type;
    WORD  e_machine;
    DWORD e_version;
    QWORD e_entry;
    QWORD e_phoff;
    QWORD e_shoff;
    DWORD e_flags;
    WORD  e_ehsize;
    WORD  e_phentsize;
    DWORD e_phnum;
    WORD  e_shentsize;
    DWORD e_shnum;
    DWORD e_shstrndx;

    /* Parsed tables */
    DWORD phdr_count;
    DWORD phdr_truncated;
    ElfPhdr phdrs[ELF_MAX_PHDRS];

    DWORD shdr_count;
    DWORD shdr_truncated;
    ElfShdr shdrs[ELF_MAX_SHDRS];

    /* shstrtab bounds */
    int   has_shstrtab;
    QWORD shstrtab_off;
    QWORD shstrtab_size;

    /* Symbol table locations (indices into shdrs[], or -1) */
    INT32 symtab_sh_idx;
    INT32 symtab_str_idx;
    DWORD symtab_count;

    INT32 dynsym_sh_idx;
    INT32 dynsym_str_idx;
    DWORD dynsym_count;

    /* Dynamic table */
    int   has_dynamic;
    QWORD dyn_off;
    QWORD dyn_size;
    DWORD dyn_count;
    DWORD dyn_truncated;
    ElfDyn dyns[ELF_MAX_DYN];

    /* Dynamic string table resolved file offset */
    int   has_dynstr;
    QWORD dynstr_off;
    QWORD dynstr_size;

    /* Last error code */
    INT32 last_error;
} ElfState;

/* ---- Static arena (zero large stack usage) ---- */

static BYTE     g_in_buf[ELF_IN_BUF_CAP];
static BYTE     g_out_buf[ELF_OUT_BUF_CAP];
static ElfState g_elf;
static ElfSym   g_cur_sym;

/* ---- Low-level freestanding helpers (no libc imports) ---- */

INTERNAL void elf_zero_bytes(void *ptr, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL int range_ok_u64(QWORD base, QWORD len, QWORD total) {
    if (base > total) {
        return 0;
    }
    if (len > total - base) {
        return 0;
    }
    return 1;
}

INTERNAL int range_ok_u32(DWORD base, DWORD len, DWORD total) {
    if (base > total) {
        return 0;
    }
    if (len > total - base) {
        return 0;
    }
    return 1;
}

/* ---- Endian-aware readers ---- */

INTERNAL WORD rd_u16(const BYTE *buf, DWORD off, BYTE data_enc) {
    if (data_enc == ELFDATA2MSB) {
        return (WORD)(((WORD)buf[off] << 8) | (WORD)buf[off + 1u]);
    }
    return (WORD)((WORD)buf[off] | ((WORD)buf[off + 1u] << 8));
}

INTERNAL DWORD rd_u32(const BYTE *buf, DWORD off, BYTE data_enc) {
    if (data_enc == ELFDATA2MSB) {
        return ((DWORD)buf[off] << 24) |
               ((DWORD)buf[off + 1u] << 16) |
               ((DWORD)buf[off + 2u] << 8) |
               ((DWORD)buf[off + 3u]);
    }
    return ((DWORD)buf[off]) |
           ((DWORD)buf[off + 1u] << 8) |
           ((DWORD)buf[off + 2u] << 16) |
           ((DWORD)buf[off + 3u] << 24);
}

INTERNAL QWORD rd_u64(const BYTE *buf, DWORD off, BYTE data_enc) {
    if (data_enc == ELFDATA2MSB) {
        QWORD hi = (QWORD)rd_u32(buf, off, data_enc);
        QWORD lo = (QWORD)rd_u32(buf, off + 4u, data_enc);
        return (hi << 32) | lo;
    }
    {
        QWORD lo = (QWORD)rd_u32(buf, off, data_enc);
        QWORD hi = (QWORD)rd_u32(buf, off + 4u, data_enc);
        return (hi << 32) | lo;
    }
}

INTERNAL QWORD rd_addr(const BYTE *buf, DWORD off, BYTE cls, BYTE data_enc) {
    if (cls == ELFCLASS64) {
        return rd_u64(buf, off, data_enc);
    }
    return (QWORD)rd_u32(buf, off, data_enc);
}

/* ---- Bounded C-string helpers ---- */

INTERNAL DWORD copy_str_from_table(const BYTE *base, DWORD file_size,
                                   QWORD tbl_off, QWORD tbl_size,
                                   QWORD str_idx,
                                   BYTE *dst, DWORD dst_cap) {
    QWORD pos;
    DWORD out_len = 0u;

    if (dst_cap == 0u) {
        return 0u;
    }
    dst[0] = 0u;
    if (base == NULL || !range_ok_u64(tbl_off, tbl_size, (QWORD)file_size)) {
        return 0u;
    }
    if (str_idx >= tbl_size) {
        return 0u;
    }
    pos = tbl_off + str_idx;
    while (pos < tbl_off + tbl_size && out_len + 1u < dst_cap) {
        BYTE c = base[(DWORD)pos];
        if (c == 0u) {
            break;
        }
        dst[out_len] = c;
        out_len++;
        pos++;
    }
    dst[out_len] = 0u;
    return out_len;
}

INTERNAL int str_eq_bounded(const BYTE *a, DWORD a_len,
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

INTERNAL DWORD cstr_len_cap(const BYTE *s, DWORD cap) {
    DWORD i = 0u;
    while (i < cap && s[i] != 0u) {
        i++;
    }
    return i;
}

/* ---- Internal vaddr <-> file offset translation ---- */

INTERNAL INT32 vaddr_to_seg_internal(QWORD vaddr) {
    DWORD i;
    for (i = 0u; i < g_elf.phdr_count; i++) {
        const ElfPhdr *ph = &g_elf.phdrs[i];
        if (ph->p_type != PT_LOAD) {
            continue;
        }
        if (ph->p_memsz == 0u) {
            continue;
        }
        if (vaddr >= ph->p_vaddr && (vaddr - ph->p_vaddr) < ph->p_memsz) {
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

INTERNAL INT32 vaddr_to_offset_internal(QWORD vaddr, QWORD *out_off) {
    DWORD i;
    for (i = 0u; i < g_elf.phdr_count; i++) {
        const ElfPhdr *ph = &g_elf.phdrs[i];
        QWORD delta;
        if (ph->p_type != PT_LOAD) {
            continue;
        }
        if (ph->p_filesz == 0u) {
            continue;
        }
        if (vaddr >= ph->p_vaddr) {
            delta = vaddr - ph->p_vaddr;
            if (delta < ph->p_filesz) {
                QWORD off = ph->p_offset + delta;
                if (off < ph->p_offset || off >= (QWORD)g_elf.file_size) {
                    return ELF_ERR_BAD_OFFSET;
                }
                *out_off = off;
                return ELF_OK;
            }
        }
    }
    return ELF_ERR_NOT_FOUND;
}

INTERNAL INT32 offset_to_vaddr_internal(QWORD off, QWORD *out_vaddr) {
    DWORD i;
    for (i = 0u; i < g_elf.phdr_count; i++) {
        const ElfPhdr *ph = &g_elf.phdrs[i];
        QWORD delta;
        if (ph->p_type != PT_LOAD) {
            continue;
        }
        if (ph->p_filesz == 0u) {
            continue;
        }
        if (off >= ph->p_offset) {
            delta = off - ph->p_offset;
            if (delta < ph->p_filesz) {
                *out_vaddr = ph->p_vaddr + delta;
                return ELF_OK;
            }
        }
    }
    return ELF_ERR_NOT_FOUND;
}

/* ---- Internal table parsers ---- */

INTERNAL INT32 parse_phdrs(const BYTE *buf, DWORD size) {
    DWORD entry_sz = (DWORD)g_elf.e_phentsize;
    DWORD min_sz = (g_elf.ei_class == ELFCLASS64) ? ELF64_PHDR_SIZE : ELF32_PHDR_SIZE;
    DWORD count;
    DWORD i;

    if (g_elf.e_phnum == 0u) {
        return ELF_OK;
    }
    if (entry_sz < min_sz) {
        return ELF_ERR_BAD_PHENTSIZE;
    }
    if (g_elf.e_phoff > (QWORD)size) {
        return ELF_ERR_BAD_PHDR_RANGE;
    }
    if ((QWORD)g_elf.e_phnum > ((QWORD)size - g_elf.e_phoff) / (QWORD)entry_sz) {
        return ELF_ERR_BAD_PHDR_RANGE;
    }

    count = g_elf.e_phnum;
    if (count > ELF_MAX_PHDRS) {
        count = ELF_MAX_PHDRS;
        g_elf.phdr_truncated = 1u;
    }

    for (i = 0u; i < count; i++) {
        DWORD off = (DWORD)(g_elf.e_phoff + (QWORD)i * (QWORD)entry_sz);
        ElfPhdr *ph = &g_elf.phdrs[i];
        BYTE enc = g_elf.ei_data;

        if (g_elf.ei_class == ELFCLASS64) {
            ph->p_type   = rd_u32(buf, off + 0u,  enc);
            ph->p_flags  = rd_u32(buf, off + 4u,  enc);
            ph->p_offset = rd_u64(buf, off + 8u,  enc);
            ph->p_vaddr  = rd_u64(buf, off + 16u, enc);
            ph->p_paddr  = rd_u64(buf, off + 24u, enc);
            ph->p_filesz = rd_u64(buf, off + 32u, enc);
            ph->p_memsz  = rd_u64(buf, off + 40u, enc);
            ph->p_align  = rd_u64(buf, off + 48u, enc);
        } else {
            ph->p_type   = rd_u32(buf, off + 0u,  enc);
            ph->p_offset = (QWORD)rd_u32(buf, off + 4u,  enc);
            ph->p_vaddr  = (QWORD)rd_u32(buf, off + 8u,  enc);
            ph->p_paddr  = (QWORD)rd_u32(buf, off + 12u, enc);
            ph->p_filesz = (QWORD)rd_u32(buf, off + 16u, enc);
            ph->p_memsz  = (QWORD)rd_u32(buf, off + 20u, enc);
            ph->p_flags  = rd_u32(buf, off + 24u, enc);
            ph->p_align  = (QWORD)rd_u32(buf, off + 28u, enc);
        }
    }
    g_elf.phdr_count = count;
    return ELF_OK;
}

INTERNAL INT32 parse_shdrs(const BYTE *buf, DWORD size) {
    DWORD entry_sz = (DWORD)g_elf.e_shentsize;
    DWORD min_sz = (g_elf.ei_class == ELFCLASS64) ? ELF64_SHDR_SIZE : ELF32_SHDR_SIZE;
    DWORD count;
    DWORD i;
    BYTE enc = g_elf.ei_data;

    if (g_elf.e_shoff == 0u && g_elf.e_shnum == 0u) {
        return ELF_OK;
    }
    if (entry_sz < min_sz) {
        return ELF_ERR_BAD_SHENTSIZE;
    }
    if (g_elf.e_shoff > (QWORD)size) {
        return ELF_ERR_BAD_SHDR_RANGE;
    }
    if (g_elf.e_shnum == 0u) {
        /* Extended section numbering: sh[0].sh_size holds the count */
        QWORD sh0_size;
        if (!range_ok_u64(g_elf.e_shoff, (QWORD)min_sz, (QWORD)size)) {
            return ELF_ERR_BAD_SHDR_RANGE;
        }
        if (g_elf.ei_class == ELFCLASS64) {
            sh0_size = rd_u64(buf, (DWORD)g_elf.e_shoff + 32u, enc);
        } else {
            sh0_size = (QWORD)rd_u32(buf, (DWORD)g_elf.e_shoff + 20u, enc);
        }
        if (sh0_size > 0xFFFFFFFFu) {
            return ELF_ERR_OVERFLOW;
        }
        g_elf.e_shnum = (DWORD)sh0_size;
    }
    if (g_elf.e_shnum == 0u) {
        return ELF_OK;
    }
    if ((QWORD)g_elf.e_shnum > ((QWORD)size - g_elf.e_shoff) / (QWORD)entry_sz) {
        return ELF_ERR_BAD_SHDR_RANGE;
    }

    /* Check extended shstrndx / phnum from sh[0] */
    if (g_elf.e_shstrndx == SHN_XINDEX) {
        DWORD sh0_link;
        if (g_elf.ei_class == ELFCLASS64) {
            sh0_link = rd_u32(buf, (DWORD)g_elf.e_shoff + 40u, enc);
        } else {
            sh0_link = rd_u32(buf, (DWORD)g_elf.e_shoff + 24u, enc);
        }
        g_elf.e_shstrndx = sh0_link;
    }
    if (g_elf.e_phnum == PN_XNUM) {
        DWORD sh0_info;
        if (g_elf.ei_class == ELFCLASS64) {
            sh0_info = rd_u32(buf, (DWORD)g_elf.e_shoff + 44u, enc);
        } else {
            sh0_info = rd_u32(buf, (DWORD)g_elf.e_shoff + 28u, enc);
        }
        g_elf.e_phnum = sh0_info;
    }

    count = g_elf.e_shnum;
    if (count > ELF_MAX_SHDRS) {
        count = ELF_MAX_SHDRS;
        g_elf.shdr_truncated = 1u;
    }

    for (i = 0u; i < count; i++) {
        DWORD off = (DWORD)(g_elf.e_shoff + (QWORD)i * (QWORD)entry_sz);
        ElfShdr *sh = &g_elf.shdrs[i];

        if (g_elf.ei_class == ELFCLASS64) {
            sh->sh_name      = rd_u32(buf, off + 0u,  enc);
            sh->sh_type      = rd_u32(buf, off + 4u,  enc);
            sh->sh_flags     = rd_u64(buf, off + 8u,  enc);
            sh->sh_addr      = rd_u64(buf, off + 16u, enc);
            sh->sh_offset    = rd_u64(buf, off + 24u, enc);
            sh->sh_size      = rd_u64(buf, off + 32u, enc);
            sh->sh_link      = rd_u32(buf, off + 40u, enc);
            sh->sh_info      = rd_u32(buf, off + 44u, enc);
            sh->sh_addralign = rd_u64(buf, off + 48u, enc);
            sh->sh_entsize   = rd_u64(buf, off + 56u, enc);
        } else {
            sh->sh_name      = rd_u32(buf, off + 0u,  enc);
            sh->sh_type      = rd_u32(buf, off + 4u,  enc);
            sh->sh_flags     = (QWORD)rd_u32(buf, off + 8u,  enc);
            sh->sh_addr      = (QWORD)rd_u32(buf, off + 12u, enc);
            sh->sh_offset    = (QWORD)rd_u32(buf, off + 16u, enc);
            sh->sh_size      = (QWORD)rd_u32(buf, off + 20u, enc);
            sh->sh_link      = rd_u32(buf, off + 24u, enc);
            sh->sh_info      = rd_u32(buf, off + 28u, enc);
            sh->sh_addralign = (QWORD)rd_u32(buf, off + 32u, enc);
            sh->sh_entsize   = (QWORD)rd_u32(buf, off + 36u, enc);
        }

        if (sh->sh_type == SHT_SYMTAB && g_elf.symtab_sh_idx < 0) {
            QWORD es = (sh->sh_entsize != 0u) ? sh->sh_entsize :
                       ((g_elf.ei_class == ELFCLASS64) ? ELF64_SYM_SIZE : ELF32_SYM_SIZE);
            g_elf.symtab_sh_idx = (INT32)i;
            g_elf.symtab_str_idx = (INT32)sh->sh_link;
            if (es > 0u) {
                QWORD n = sh->sh_size / es;
                g_elf.symtab_count = (n > 0xFFFFFFFFu) ? 0xFFFFFFFFu : (DWORD)n;
            }
        } else if (sh->sh_type == SHT_DYNSYM && g_elf.dynsym_sh_idx < 0) {
            QWORD es = (sh->sh_entsize != 0u) ? sh->sh_entsize :
                       ((g_elf.ei_class == ELFCLASS64) ? ELF64_SYM_SIZE : ELF32_SYM_SIZE);
            g_elf.dynsym_sh_idx = (INT32)i;
            g_elf.dynsym_str_idx = (INT32)sh->sh_link;
            if (es > 0u) {
                QWORD n = sh->sh_size / es;
                g_elf.dynsym_count = (n > 0xFFFFFFFFu) ? 0xFFFFFFFFu : (DWORD)n;
            }
        }
    }
    g_elf.shdr_count = count;

    if (g_elf.e_shstrndx != SHN_UNDEF && g_elf.e_shstrndx < g_elf.shdr_count) {
        const ElfShdr *ss = &g_elf.shdrs[g_elf.e_shstrndx];
        if (ss->sh_type == SHT_STRTAB &&
            range_ok_u64(ss->sh_offset, ss->sh_size, (QWORD)size)) {
            g_elf.has_shstrtab = 1;
            g_elf.shstrtab_off = ss->sh_offset;
            g_elf.shstrtab_size = ss->sh_size;
        } else {
            return ELF_ERR_BAD_SHSTRNDX;
        }
    }
    return ELF_OK;
}

INTERNAL void parse_dynamic(const BYTE *buf, DWORD size) {
    QWORD dyn_off = 0u;
    QWORD dyn_size = 0u;
    INT32 dyn_sh_idx = -1;
    QWORD entry_sz = (g_elf.ei_class == ELFCLASS64) ? ELF64_DYN_SIZE : ELF32_DYN_SIZE;
    QWORD dt_strtab_va = 0u;
    QWORD dt_strsz = 0u;
    int has_strtab_va = 0;
    int has_strsz = 0;
    DWORD i;
    DWORD max_entries;
    BYTE enc = g_elf.ei_data;

    /* Prefer PT_DYNAMIC program header */
    for (i = 0u; i < g_elf.phdr_count; i++) {
        if (g_elf.phdrs[i].p_type == PT_DYNAMIC && g_elf.phdrs[i].p_filesz > 0u) {
            dyn_off = g_elf.phdrs[i].p_offset;
            dyn_size = g_elf.phdrs[i].p_filesz;
            break;
        }
    }
    /* Find SHT_DYNAMIC for fallback and linked strtab */
    for (i = 0u; i < g_elf.shdr_count; i++) {
        if (g_elf.shdrs[i].sh_type == SHT_DYNAMIC) {
            dyn_sh_idx = (INT32)i;
            if (dyn_size == 0u && g_elf.shdrs[i].sh_size > 0u) {
                dyn_off = g_elf.shdrs[i].sh_offset;
                dyn_size = g_elf.shdrs[i].sh_size;
            }
            break;
        }
    }

    if (dyn_size == 0u || !range_ok_u64(dyn_off, dyn_size, (QWORD)size)) {
        return;
    }

    g_elf.has_dynamic = 1;
    g_elf.dyn_off = dyn_off;
    g_elf.dyn_size = dyn_size;

    max_entries = (DWORD)(dyn_size / entry_sz);
    for (i = 0u; i < max_entries; i++) {
        DWORD off = (DWORD)(dyn_off + (QWORD)i * entry_sz);
        QWORD tag;
        QWORD val;

        if (g_elf.ei_class == ELFCLASS64) {
            tag = rd_u64(buf, off, enc);
            val = rd_u64(buf, off + 8u, enc);
        } else {
            tag = (QWORD)rd_u32(buf, off, enc);
            val = (QWORD)rd_u32(buf, off + 4u, enc);
        }

        if (tag == DT_NULL) {
            break;
        }
        if (g_elf.dyn_count < ELF_MAX_DYN) {
            g_elf.dyns[g_elf.dyn_count].d_tag = tag;
            g_elf.dyns[g_elf.dyn_count].d_val = val;
            g_elf.dyn_count++;
        } else {
            g_elf.dyn_truncated = 1u;
        }

        if (tag == DT_STRTAB) {
            dt_strtab_va = val;
            has_strtab_va = 1;
        } else if (tag == DT_STRSZ) {
            dt_strsz = val;
            has_strsz = 1;
        }
    }

    /* Resolve dynamic string table: prefer SHT_DYNAMIC.sh_link */
    if (dyn_sh_idx >= 0) {
        DWORD link = g_elf.shdrs[dyn_sh_idx].sh_link;
        if (link < g_elf.shdr_count && g_elf.shdrs[link].sh_type == SHT_STRTAB) {
            const ElfShdr *ds = &g_elf.shdrs[link];
            if (range_ok_u64(ds->sh_offset, ds->sh_size, (QWORD)size)) {
                g_elf.has_dynstr = 1;
                g_elf.dynstr_off = ds->sh_offset;
                g_elf.dynstr_size = ds->sh_size;
                return;
            }
        }
    }
    /* Fallback: translate DT_STRTAB virtual address via PT_LOAD */
    if (has_strtab_va) {
        QWORD off = 0u;
        if (vaddr_to_offset_internal(dt_strtab_va, &off) == ELF_OK) {
            QWORD avail = (QWORD)size - off;
            QWORD sz = (has_strsz && dt_strsz <= avail) ? dt_strsz : avail;
            g_elf.has_dynstr = 1;
            g_elf.dynstr_off = off;
            g_elf.dynstr_size = sz;
        }
    }
}

INTERNAL INT32 parse_elf_internal(const BYTE *buf, DWORD size) {
    BYTE cls;
    BYTE enc;
    BYTE ver;
    WORD ehsize;
    DWORD min_eh;
    INT32 rc;

    elf_zero_bytes(&g_elf, (DWORD)sizeof(g_elf));
    g_elf.symtab_sh_idx = -1;
    g_elf.symtab_str_idx = -1;
    g_elf.dynsym_sh_idx = -1;
    g_elf.dynsym_str_idx = -1;

    if (buf == NULL || size < EI_NIDENT) {
        g_elf.last_error = ELF_ERR_TRUNCATED;
        return ELF_ERR_TRUNCATED;
    }

    if (buf[EI_MAG0] != ELFMAG0 ||
        buf[EI_MAG1] != ELFMAG1 ||
        buf[EI_MAG2] != ELFMAG2 ||
        buf[EI_MAG3] != ELFMAG3) {
        g_elf.last_error = ELF_ERR_BAD_MAGIC;
        return ELF_ERR_BAD_MAGIC;
    }

    cls = buf[EI_CLASS];
    if (cls != ELFCLASS32 && cls != ELFCLASS64) {
        g_elf.last_error = ELF_ERR_BAD_CLASS;
        return ELF_ERR_BAD_CLASS;
    }

    enc = buf[EI_DATA];
    if (enc != ELFDATA2LSB && enc != ELFDATA2MSB) {
        g_elf.last_error = ELF_ERR_BAD_DATA;
        return ELF_ERR_BAD_DATA;
    }

    ver = buf[EI_VERSION];
    if (ver != EV_CURRENT) {
        g_elf.last_error = ELF_ERR_BAD_VERSION;
        return ELF_ERR_BAD_VERSION;
    }

    min_eh = (cls == ELFCLASS64) ? ELF64_EHDR_SIZE : ELF32_EHDR_SIZE;
    if (size < min_eh) {
        g_elf.last_error = ELF_ERR_TRUNCATED;
        return ELF_ERR_TRUNCATED;
    }

    g_elf.base = buf;
    g_elf.file_size = size;
    g_elf.ei_class = cls;
    g_elf.ei_data = enc;
    g_elf.ei_version = ver;
    g_elf.ei_osabi = buf[EI_OSABI];
    g_elf.ei_abiversion = buf[EI_ABIVERSION];

    g_elf.e_type    = rd_u16(buf, 16u, enc);
    g_elf.e_machine = rd_u16(buf, 18u, enc);
    g_elf.e_version = rd_u32(buf, 20u, enc);
    if (g_elf.e_version != EV_CURRENT) {
        g_elf.last_error = ELF_ERR_BAD_VERSION;
        return ELF_ERR_BAD_VERSION;
    }

    if (cls == ELFCLASS64) {
        g_elf.e_entry     = rd_u64(buf, 24u, enc);
        g_elf.e_phoff     = rd_u64(buf, 32u, enc);
        g_elf.e_shoff     = rd_u64(buf, 40u, enc);
        g_elf.e_flags     = rd_u32(buf, 48u, enc);
        g_elf.e_ehsize    = rd_u16(buf, 52u, enc);
        g_elf.e_phentsize = rd_u16(buf, 54u, enc);
        g_elf.e_phnum     = (DWORD)rd_u16(buf, 56u, enc);
        g_elf.e_shentsize = rd_u16(buf, 58u, enc);
        g_elf.e_shnum     = (DWORD)rd_u16(buf, 60u, enc);
        g_elf.e_shstrndx  = (DWORD)rd_u16(buf, 62u, enc);
    } else {
        g_elf.e_entry     = (QWORD)rd_u32(buf, 24u, enc);
        g_elf.e_phoff     = (QWORD)rd_u32(buf, 28u, enc);
        g_elf.e_shoff     = (QWORD)rd_u32(buf, 32u, enc);
        g_elf.e_flags     = rd_u32(buf, 36u, enc);
        g_elf.e_ehsize    = rd_u16(buf, 40u, enc);
        g_elf.e_phentsize = rd_u16(buf, 42u, enc);
        g_elf.e_phnum     = (DWORD)rd_u16(buf, 44u, enc);
        g_elf.e_shentsize = rd_u16(buf, 46u, enc);
        g_elf.e_shnum     = (DWORD)rd_u16(buf, 48u, enc);
        g_elf.e_shstrndx  = (DWORD)rd_u16(buf, 50u, enc);
    }

    ehsize = g_elf.e_ehsize;
    if (ehsize < (WORD)min_eh) {
        g_elf.last_error = ELF_ERR_BAD_EHSIZE;
        return ELF_ERR_BAD_EHSIZE;
    }

    /* Parse section headers first so PN_XNUM / SHN_XINDEX resolve cleanly */
    rc = parse_shdrs(buf, size);
    if (rc != ELF_OK) {
        g_elf.last_error = rc;
        return rc;
    }

    rc = parse_phdrs(buf, size);
    if (rc != ELF_OK) {
        g_elf.last_error = rc;
        return rc;
    }

    parse_dynamic(buf, size);

    g_elf.valid = 1;
    g_elf.last_error = ELF_OK;
    return ELF_OK;
}

/* ---- Symbol reading helper ---- */

INTERNAL INT32 read_sym_internal(INT32 table_kind, DWORD index, ElfSym *out) {
    INT32 sh_idx;
    const ElfShdr *sh;
    QWORD es;
    QWORD sym_off;
    BYTE enc;

    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    sh_idx = (table_kind == 1) ? g_elf.dynsym_sh_idx : g_elf.symtab_sh_idx;
    if (sh_idx < 0) {
        return ELF_ERR_NO_TABLE;
    }
    sh = &g_elf.shdrs[sh_idx];
    es = (sh->sh_entsize != 0u) ? sh->sh_entsize :
         ((g_elf.ei_class == ELFCLASS64) ? ELF64_SYM_SIZE : ELF32_SYM_SIZE);
    if (es == 0u || (QWORD)index >= (sh->sh_size / es)) {
        return ELF_ERR_NOT_FOUND;
    }
    sym_off = sh->sh_offset + (QWORD)index * es;
    if (!range_ok_u64(sym_off, es, (QWORD)g_elf.file_size)) {
        return ELF_ERR_TRUNCATED;
    }

    enc = g_elf.ei_data;
    if (g_elf.ei_class == ELFCLASS64) {
        out->st_name  = rd_u32(g_elf.base, (DWORD)sym_off + 0u,  enc);
        out->st_info  = g_elf.base[(DWORD)sym_off + 4u];
        out->st_other = g_elf.base[(DWORD)sym_off + 5u];
        out->st_shndx = rd_u16(g_elf.base, (DWORD)sym_off + 6u,  enc);
        out->st_value = rd_u64(g_elf.base, (DWORD)sym_off + 8u,  enc);
        out->st_size  = rd_u64(g_elf.base, (DWORD)sym_off + 16u, enc);
    } else {
        out->st_name  = rd_u32(g_elf.base, (DWORD)sym_off + 0u,  enc);
        out->st_value = (QWORD)rd_u32(g_elf.base, (DWORD)sym_off + 4u,  enc);
        out->st_size  = (QWORD)rd_u32(g_elf.base, (DWORD)sym_off + 8u,  enc);
        out->st_info  = g_elf.base[(DWORD)sym_off + 12u];
        out->st_other = g_elf.base[(DWORD)sym_off + 13u];
        out->st_shndx = rd_u16(g_elf.base, (DWORD)sym_off + 14u, enc);
    }
    return ELF_OK;
}

INTERNAL DWORD copy_sym_name_internal(INT32 table_kind, DWORD st_name,
                                      BYTE *dst, DWORD dst_cap) {
    INT32 str_idx = (table_kind == 1) ? g_elf.dynsym_str_idx : g_elf.symtab_str_idx;
    if (str_idx < 0 || (DWORD)str_idx >= g_elf.shdr_count) {
        if (dst_cap > 0u) {
            dst[0] = 0u;
        }
        return 0u;
    }
    {
        const ElfShdr *st = &g_elf.shdrs[str_idx];
        if (st->sh_type != SHT_STRTAB) {
            if (dst_cap > 0u) {
                dst[0] = 0u;
            }
            return 0u;
        }
        return copy_str_from_table(g_elf.base, g_elf.file_size,
                                   st->sh_offset, st->sh_size,
                                   (QWORD)st_name, dst, dst_cap);
    }
}

/* ========================================================================
 * Public WASM exports
 * ======================================================================== */

WASM_EXPORT DWORD elf_version(void) {
    return ELF_MODULE_VERSION;
}

WASM_EXPORT BYTE *elf_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD elf_get_in_buf_cap(void) {
    return ELF_IN_BUF_CAP;
}

WASM_EXPORT BYTE *elf_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD elf_get_out_buf_cap(void) {
    return ELF_OUT_BUF_CAP;
}

WASM_EXPORT void elf_reset(void) {
    elf_zero_bytes(&g_elf, (DWORD)sizeof(g_elf));
    elf_zero_bytes(&g_cur_sym, (DWORD)sizeof(g_cur_sym));
    g_elf.symtab_sh_idx = -1;
    g_elf.symtab_str_idx = -1;
    g_elf.dynsym_sh_idx = -1;
    g_elf.dynsym_str_idx = -1;
}

/* Parse ELF from the internal input buffer (g_in_buf[0..size)). */
WASM_EXPORT INT32 elf_parse_in_buf(DWORD size) {
    if (size > ELF_IN_BUF_CAP) {
        g_elf.last_error = ELF_ERR_PARAM;
        return ELF_ERR_PARAM;
    }
    return parse_elf_internal(g_in_buf, size);
}

/* Parse ELF from an arbitrary caller-supplied linear memory pointer. */
WASM_EXPORT INT32 elf_parse(const BYTE *buf, DWORD size) {
    return parse_elf_internal(buf, size);
}

/* Fast magic + e_ident probe without modifying global state. */
WASM_EXPORT INT32 elf_probe(const BYTE *buf, DWORD size) {
    if (buf == NULL || size < EI_NIDENT) {
        return ELF_ERR_TRUNCATED;
    }
    if (buf[EI_MAG0] != ELFMAG0 || buf[EI_MAG1] != ELFMAG1 ||
        buf[EI_MAG2] != ELFMAG2 || buf[EI_MAG3] != ELFMAG3) {
        return ELF_ERR_BAD_MAGIC;
    }
    if (buf[EI_CLASS] != ELFCLASS32 && buf[EI_CLASS] != ELFCLASS64) {
        return ELF_ERR_BAD_CLASS;
    }
    if (buf[EI_DATA] != ELFDATA2LSB && buf[EI_DATA] != ELFDATA2MSB) {
        return ELF_ERR_BAD_DATA;
    }
    if (buf[EI_VERSION] != EV_CURRENT) {
        return ELF_ERR_BAD_VERSION;
    }
    return ELF_OK;
}

WASM_EXPORT INT32 elf_is_valid(void) {
    return g_elf.valid;
}

WASM_EXPORT INT32 elf_last_error(void) {
    return g_elf.last_error;
}

/* ---- e_ident & ELF header getters ---- */

WASM_EXPORT DWORD elf_get_class(void) {
    return g_elf.valid ? (DWORD)g_elf.ei_class : 0u;
}

WASM_EXPORT DWORD elf_get_data_encoding(void) {
    return g_elf.valid ? (DWORD)g_elf.ei_data : 0u;
}

WASM_EXPORT DWORD elf_get_osabi(void) {
    return g_elf.valid ? (DWORD)g_elf.ei_osabi : 0u;
}

WASM_EXPORT DWORD elf_get_abi_version(void) {
    return g_elf.valid ? (DWORD)g_elf.ei_abiversion : 0u;
}

WASM_EXPORT DWORD elf_get_type(void) {
    return g_elf.valid ? (DWORD)g_elf.e_type : 0u;
}

WASM_EXPORT DWORD elf_get_machine(void) {
    return g_elf.valid ? (DWORD)g_elf.e_machine : 0u;
}

WASM_EXPORT DWORD elf_get_version(void) {
    return g_elf.valid ? g_elf.e_version : 0u;
}

WASM_EXPORT QWORD elf_get_entry(void) {
    return g_elf.valid ? g_elf.e_entry : 0u;
}

WASM_EXPORT QWORD elf_get_phoff(void) {
    return g_elf.valid ? g_elf.e_phoff : 0u;
}

WASM_EXPORT QWORD elf_get_shoff(void) {
    return g_elf.valid ? g_elf.e_shoff : 0u;
}

WASM_EXPORT DWORD elf_get_flags(void) {
    return g_elf.valid ? g_elf.e_flags : 0u;
}

WASM_EXPORT DWORD elf_get_ehsize(void) {
    return g_elf.valid ? (DWORD)g_elf.e_ehsize : 0u;
}

WASM_EXPORT DWORD elf_get_phentsize(void) {
    return g_elf.valid ? (DWORD)g_elf.e_phentsize : 0u;
}

WASM_EXPORT DWORD elf_get_phnum(void) {
    return g_elf.valid ? g_elf.e_phnum : 0u;
}

WASM_EXPORT DWORD elf_get_shentsize(void) {
    return g_elf.valid ? (DWORD)g_elf.e_shentsize : 0u;
}

WASM_EXPORT DWORD elf_get_shnum(void) {
    return g_elf.valid ? g_elf.e_shnum : 0u;
}

WASM_EXPORT DWORD elf_get_shstrndx(void) {
    return g_elf.valid ? g_elf.e_shstrndx : 0u;
}

/* ---- Program header (PHDR) walker ---- */

WASM_EXPORT DWORD elf_phdr_count(void) {
    return g_elf.valid ? g_elf.phdr_count : 0u;
}

WASM_EXPORT DWORD elf_phdr_truncated(void) {
    return g_elf.valid ? g_elf.phdr_truncated : 0u;
}

WASM_EXPORT DWORD elf_phdr_type(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_type;
}

WASM_EXPORT DWORD elf_phdr_flags(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_flags;
}

WASM_EXPORT QWORD elf_phdr_offset(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_offset;
}

WASM_EXPORT QWORD elf_phdr_vaddr(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_vaddr;
}

WASM_EXPORT QWORD elf_phdr_paddr(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_paddr;
}

WASM_EXPORT QWORD elf_phdr_filesz(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_filesz;
}

WASM_EXPORT QWORD elf_phdr_memsz(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_memsz;
}

WASM_EXPORT QWORD elf_phdr_align(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.phdr_count) {
        return 0u;
    }
    return g_elf.phdrs[idx].p_align;
}

WASM_EXPORT INT32 elf_phdr_find_type(DWORD p_type, DWORD start_idx) {
    DWORD i;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_elf.phdr_count; i++) {
        if (g_elf.phdrs[i].p_type == p_type) {
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

WASM_EXPORT DWORD elf_phdr_count_type(DWORD p_type) {
    DWORD i;
    DWORD n = 0u;
    if (!g_elf.valid) {
        return 0u;
    }
    for (i = 0u; i < g_elf.phdr_count; i++) {
        if (g_elf.phdrs[i].p_type == p_type) {
            n++;
        }
    }
    return n;
}

/* Write PT_INTERP string into g_out_buf, returning its length (or < 0 on error). */
WASM_EXPORT INT32 elf_get_interp(void) {
    INT32 idx;
    const ElfPhdr *ph;
    DWORD len;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    idx = elf_phdr_find_type(PT_INTERP, 0u);
    if (idx < 0) {
        return ELF_ERR_NOT_FOUND;
    }
    ph = &g_elf.phdrs[idx];
    if (!range_ok_u64(ph->p_offset, ph->p_filesz, (QWORD)g_elf.file_size)) {
        return ELF_ERR_TRUNCATED;
    }
    len = copy_str_from_table(g_elf.base, g_elf.file_size,
                              ph->p_offset, ph->p_filesz, 0u,
                              g_out_buf, ELF_OUT_BUF_CAP);
    return (INT32)len;
}

/* ---- vaddr <-> file offset translation ---- */

WASM_EXPORT INT32 elf_vaddr_to_segment(QWORD vaddr) {
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    return vaddr_to_seg_internal(vaddr);
}

/*
 * Returns ELF_OK (0) on success and writes the 64-bit file offset to *out_off.
 * Returns ELF_ERR_NOT_FOUND if vaddr is not backed by file bytes in any PT_LOAD.
 */
WASM_EXPORT INT32 elf_vaddr_to_offset(QWORD vaddr, QWORD *out_off) {
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (out_off == NULL) {
        return ELF_ERR_PARAM;
    }
    return vaddr_to_offset_internal(vaddr, out_off);
}

/* Convenience wrapper returning file offset directly (or 0xFFFFFFFFFFFFFFFFULL on error). */
WASM_EXPORT QWORD elf_vaddr_to_offset_direct(QWORD vaddr) {
    QWORD off = 0u;
    if (!g_elf.valid) {
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    if (vaddr_to_offset_internal(vaddr, &off) != ELF_OK) {
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    return off;
}

WASM_EXPORT INT32 elf_offset_to_vaddr(QWORD file_off, QWORD *out_vaddr) {
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (out_vaddr == NULL) {
        return ELF_ERR_PARAM;
    }
    return offset_to_vaddr_internal(file_off, out_vaddr);
}

/* ---- Section header (SHDR) walker ---- */

WASM_EXPORT DWORD elf_shdr_count(void) {
    return g_elf.valid ? g_elf.shdr_count : 0u;
}

WASM_EXPORT DWORD elf_shdr_truncated(void) {
    return g_elf.valid ? g_elf.shdr_truncated : 0u;
}

WASM_EXPORT DWORD elf_shdr_name_off(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_name;
}

WASM_EXPORT DWORD elf_shdr_type(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_type;
}

WASM_EXPORT QWORD elf_shdr_flags(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_flags;
}

WASM_EXPORT QWORD elf_shdr_addr(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_addr;
}

WASM_EXPORT QWORD elf_shdr_offset(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_offset;
}

WASM_EXPORT QWORD elf_shdr_size(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_size;
}

WASM_EXPORT DWORD elf_shdr_link(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_link;
}

WASM_EXPORT DWORD elf_shdr_info(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_info;
}

WASM_EXPORT QWORD elf_shdr_addralign(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_addralign;
}

WASM_EXPORT QWORD elf_shdr_entsize(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.shdr_count) {
        return 0u;
    }
    return g_elf.shdrs[idx].sh_entsize;
}

/* Copy section name from shstrtab into g_out_buf, returning length. */
WASM_EXPORT INT32 elf_shdr_name(DWORD idx) {
    DWORD len;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (!g_elf.has_shstrtab) {
        return ELF_ERR_NO_TABLE;
    }
    if (idx >= g_elf.shdr_count) {
        return ELF_ERR_NOT_FOUND;
    }
    len = copy_str_from_table(g_elf.base, g_elf.file_size,
                              g_elf.shstrtab_off, g_elf.shstrtab_size,
                              (QWORD)g_elf.shdrs[idx].sh_name,
                              g_out_buf, ELF_OUT_BUF_CAP);
    return (INT32)len;
}

/* Find section index by exact ASCII name. */
WASM_EXPORT INT32 elf_shdr_find_name(const BYTE *name, DWORD name_len) {
    BYTE tmp[ELF_MAX_STR_LEN];
    DWORD i;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (!g_elf.has_shstrtab) {
        return ELF_ERR_NO_TABLE;
    }
    if (name == NULL || name_len >= ELF_MAX_STR_LEN) {
        return ELF_ERR_PARAM;
    }
    for (i = 0u; i < g_elf.shdr_count; i++) {
        DWORD len = copy_str_from_table(g_elf.base, g_elf.file_size,
                                        g_elf.shstrtab_off, g_elf.shstrtab_size,
                                        (QWORD)g_elf.shdrs[i].sh_name,
                                        tmp, ELF_MAX_STR_LEN);
        if (str_eq_bounded(tmp, len, name, name_len)) {
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 elf_shdr_find_type(DWORD sh_type, DWORD start_idx) {
    DWORD i;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_elf.shdr_count; i++) {
        if (g_elf.shdrs[i].sh_type == sh_type) {
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

/* ---- Symbol table walker (table_kind: 0 = .symtab, 1 = .dynsym) ---- */

WASM_EXPORT DWORD elf_sym_count(INT32 table_kind) {
    if (!g_elf.valid) {
        return 0u;
    }
    return (table_kind == 1) ? g_elf.dynsym_count : g_elf.symtab_count;
}

WASM_EXPORT INT32 elf_sym_section_index(INT32 table_kind) {
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    return (table_kind == 1) ? g_elf.dynsym_sh_idx : g_elf.symtab_sh_idx;
}

/* Load symbol at index into internal cursor g_cur_sym and copy name into g_out_buf. */
WASM_EXPORT INT32 elf_sym_load(INT32 table_kind, DWORD index) {
    INT32 rc = read_sym_internal(table_kind, index, &g_cur_sym);
    if (rc != ELF_OK) {
        return rc;
    }
    return (INT32)copy_sym_name_internal(table_kind, g_cur_sym.st_name,
                                         g_out_buf, ELF_OUT_BUF_CAP);
}

WASM_EXPORT DWORD elf_sym_name_off(void) {
    return g_cur_sym.st_name;
}

WASM_EXPORT DWORD elf_sym_info(void) {
    return (DWORD)g_cur_sym.st_info;
}

WASM_EXPORT DWORD elf_sym_bind(void) {
    return (DWORD)ELF_ST_BIND(g_cur_sym.st_info);
}

WASM_EXPORT DWORD elf_sym_type(void) {
    return (DWORD)ELF_ST_TYPE(g_cur_sym.st_info);
}

WASM_EXPORT DWORD elf_sym_other(void) {
    return (DWORD)g_cur_sym.st_other;
}

WASM_EXPORT DWORD elf_sym_visibility(void) {
    return (DWORD)ELF_ST_VIS(g_cur_sym.st_other);
}

WASM_EXPORT DWORD elf_sym_shndx(void) {
    return (DWORD)g_cur_sym.st_shndx;
}

WASM_EXPORT QWORD elf_sym_value(void) {
    return g_cur_sym.st_value;
}

WASM_EXPORT QWORD elf_sym_size(void) {
    return g_cur_sym.st_size;
}

/* Search symbol table by exact ASCII name. Loads matching symbol into cursor. */
WASM_EXPORT INT32 elf_sym_find_name(INT32 table_kind, const BYTE *name, DWORD name_len) {
    BYTE tmp[ELF_MAX_STR_LEN];
    ElfSym sym;
    DWORD count;
    DWORD i;

    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (name == NULL || name_len >= ELF_MAX_STR_LEN) {
        return ELF_ERR_PARAM;
    }
    count = (table_kind == 1) ? g_elf.dynsym_count : g_elf.symtab_count;
    if (count == 0u) {
        return ELF_ERR_NO_TABLE;
    }
    if (count > ELF_MAX_SYMS_SCAN) {
        count = ELF_MAX_SYMS_SCAN;
    }
    for (i = 0u; i < count; i++) {
        DWORD len;
        if (read_sym_internal(table_kind, i, &sym) != ELF_OK) {
            break;
        }
        len = copy_sym_name_internal(table_kind, sym.st_name, tmp, ELF_MAX_STR_LEN);
        if (str_eq_bounded(tmp, len, name, name_len)) {
            g_cur_sym = sym;
            (void)copy_sym_name_internal(table_kind, sym.st_name,
                                         g_out_buf, ELF_OUT_BUF_CAP);
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

/* ---- Dynamic table walker ---- */

WASM_EXPORT INT32 elf_has_dynamic(void) {
    return g_elf.valid ? g_elf.has_dynamic : 0;
}

WASM_EXPORT DWORD elf_dyn_count(void) {
    return g_elf.valid ? g_elf.dyn_count : 0u;
}

WASM_EXPORT DWORD elf_dyn_truncated(void) {
    return g_elf.valid ? g_elf.dyn_truncated : 0u;
}

WASM_EXPORT QWORD elf_dyn_tag(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.dyn_count) {
        return 0u;
    }
    return g_elf.dyns[idx].d_tag;
}

WASM_EXPORT QWORD elf_dyn_val(DWORD idx) {
    if (!g_elf.valid || idx >= g_elf.dyn_count) {
        return 0u;
    }
    return g_elf.dyns[idx].d_val;
}

WASM_EXPORT INT32 elf_dyn_find_tag(QWORD tag, DWORD start_idx) {
    DWORD i;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_elf.dyn_count; i++) {
        if (g_elf.dyns[i].d_tag == tag) {
            return (INT32)i;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 elf_dyn_str(QWORD str_off) {
    DWORD len;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (!g_elf.has_dynstr) {
        return ELF_ERR_NO_TABLE;
    }
    if (str_off >= g_elf.dynstr_size) {
        return ELF_ERR_NOT_FOUND;
    }
    len = copy_str_from_table(g_elf.base, g_elf.file_size,
                              g_elf.dynstr_off, g_elf.dynstr_size,
                              str_off, g_out_buf, ELF_OUT_BUF_CAP);
    return (INT32)len;
}

WASM_EXPORT DWORD elf_dyn_needed_count(void) {
    DWORD i;
    DWORD n = 0u;
    if (!g_elf.valid) {
        return 0u;
    }
    for (i = 0u; i < g_elf.dyn_count; i++) {
        if (g_elf.dyns[i].d_tag == DT_NEEDED) {
            n++;
        }
    }
    return n;
}

/* Copy the n-th DT_NEEDED library name into g_out_buf, returning its length. */
WASM_EXPORT INT32 elf_dyn_needed_get(DWORD n) {
    DWORD i;
    DWORD seen = 0u;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (!g_elf.has_dynstr) {
        return ELF_ERR_NO_TABLE;
    }
    for (i = 0u; i < g_elf.dyn_count; i++) {
        if (g_elf.dyns[i].d_tag == DT_NEEDED) {
            if (seen == n) {
                return elf_dyn_str(g_elf.dyns[i].d_val);
            }
            seen++;
        }
    }
    return ELF_ERR_NOT_FOUND;
}

INTERNAL INT32 get_dyn_tag_str(QWORD tag) {
    INT32 idx;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (!g_elf.has_dynstr) {
        return ELF_ERR_NO_TABLE;
    }
    idx = elf_dyn_find_tag(tag, 0u);
    if (idx < 0) {
        return ELF_ERR_NOT_FOUND;
    }
    return elf_dyn_str(g_elf.dyns[idx].d_val);
}

WASM_EXPORT INT32 elf_dyn_soname(void) {
    return get_dyn_tag_str(DT_SONAME);
}

WASM_EXPORT INT32 elf_dyn_rpath(void) {
    return get_dyn_tag_str(DT_RPATH);
}

WASM_EXPORT INT32 elf_dyn_runpath(void) {
    return get_dyn_tag_str(DT_RUNPATH);
}

WASM_EXPORT INT32 elf_dyn_get_tag_val(QWORD tag, QWORD *out_val) {
    INT32 idx;
    if (!g_elf.valid) {
        return ELF_ERR_NOT_PARSED;
    }
    if (out_val == NULL) {
        return ELF_ERR_PARAM;
    }
    idx = elf_dyn_find_tag(tag, 0u);
    if (idx < 0) {
        return ELF_ERR_NOT_FOUND;
    }
    *out_val = g_elf.dyns[idx].d_val;
    return ELF_OK;
}

WASM_EXPORT INT32 elf_has_dynstr(void) {
    return g_elf.valid ? g_elf.has_dynstr : 0;
}

/* Helper to read a NUL-terminated string length from g_out_buf. */
WASM_EXPORT DWORD elf_out_buf_strlen(void) {
    return cstr_len_cap(g_out_buf, ELF_OUT_BUF_CAP);
}
