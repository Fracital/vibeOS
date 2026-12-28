/*
 * Standalone freestanding wasm32 Apple Mach-O 32/64-bit and Fat/Universal
 * binary parser and inspector.
 *
 * Backing subsystems:
 *   - Cross-platform executable inspection (macOS / iOS / Darwin binaries)
 *   - Fat/Universal header parser (0xCAFEBABE / 0xCAFEBABF, arch slice table)
 *   - Endian-aware Mach-O 32/64 header parser (MH_MAGIC/CIGAM/MAGIC_64/CIGAM_64)
 *   - Load command walker (LC_SEGMENT, LC_SEGMENT_64, LC_SYMTAB, LC_LOAD_DYLIB,
 *     LC_ID_DYLIB, LC_UUID, LC_CODE_SIGNATURE, LC_MAIN, LC_BUILD_VERSION)
 *   - Segment and section table walker with vaddr-to-offset translation
 *   - Symbol table (nlist / nlist_64) iteration and name lookup
 *
 * Specification origins:
 *   - Apple OS X ABI Mach-O File Format Reference
 *   - XNU / cctools headers: <mach-o/loader.h>, <mach-o/fat.h>, <mach-o/nlist.h>
 *   - LLVM BinaryFormat/MachO.h constants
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

#define MACHO_MODULE_VERSION        0x00010000u

#define MACHO_IN_BUF_CAP            (4u * 1024u * 1024u)
#define MACHO_OUT_BUF_CAP           4096u

#define MACHO_MAX_FAT_ARCH          32u
#define MACHO_MAX_LOAD_CMDS         256u
#define MACHO_MAX_SEGMENTS          64u
#define MACHO_MAX_SECTIONS          256u
#define MACHO_MAX_DYLIBS            128u
#define MACHO_MAX_BUILD_TOOLS       16u
#define MACHO_MAX_SYMS_SCAN         65536u
#define MACHO_MAX_STR_LEN           1024u

/* ---- Magic values ---- */

/* Big-endian numeric values for Fat/Universal headers */
#define FAT_MAGIC                   0xCAFEBABEu
#define FAT_CIGAM                   0xBEBAFECAu
#define FAT_MAGIC_64                0xCAFEBABFu
#define FAT_CIGAM_64                0xBFBAFECAu

/* Mach-O magic values (in file byte order / swapped) */
#define MH_MAGIC                    0xFEEDFACEu
#define MH_CIGAM                    0xCEFAEDFEu
#define MH_MAGIC_64                 0xFEEDFACFu
#define MH_CIGAM_64                 0xCFFAEDFEu

/* ---- Header sizes ---- */

#define FAT_HEADER_SIZE             8u
#define FAT_ARCH_SIZE               20u
#define FAT_ARCH_64_SIZE            32u

#define MACHO_HEADER_32_SIZE        28u
#define MACHO_HEADER_64_SIZE        32u
#define MACHO_LOAD_CMD_HDR_SIZE     8u
#define MACHO_SEG_CMD_32_SIZE       56u
#define MACHO_SEG_CMD_64_SIZE       72u
#define MACHO_SECT_32_SIZE          68u
#define MACHO_SECT_64_SIZE          80u
#define MACHO_SYMTAB_CMD_SIZE       24u
#define MACHO_DYLIB_CMD_MIN_SIZE    24u
#define MACHO_UUID_CMD_SIZE         24u
#define MACHO_LINKEDIT_CMD_SIZE     16u
#define MACHO_MAIN_CMD_SIZE         24u
#define MACHO_BUILD_VER_MIN_SIZE    24u
#define MACHO_BUILD_TOOL_SIZE       8u
#define MACHO_NLIST_32_SIZE         12u
#define MACHO_NLIST_64_SIZE         16u

/* ---- CPU types ---- */

#define CPU_ARCH_MASK               0xFF000000u
#define CPU_ARCH_ABI64              0x01000000u
#define CPU_ARCH_ABI64_32           0x02000000u

#define CPU_TYPE_X86                7u
#define CPU_TYPE_X86_64             (CPU_TYPE_X86 | CPU_ARCH_ABI64)
#define CPU_TYPE_ARM                12u
#define CPU_TYPE_ARM64              (CPU_TYPE_ARM | CPU_ARCH_ABI64)
#define CPU_TYPE_ARM64_32           (CPU_TYPE_ARM | CPU_ARCH_ABI64_32)
#define CPU_TYPE_POWERPC            18u
#define CPU_TYPE_POWERPC64          (CPU_TYPE_POWERPC | CPU_ARCH_ABI64)

/* ---- File types ---- */

#define MH_OBJECT                   0x1u
#define MH_EXECUTE                  0x2u
#define MH_FVMLIB                   0x3u
#define MH_CORE                     0x4u
#define MH_PRELOAD                  0x5u
#define MH_DYLIB                    0x6u
#define MH_DYLINKER                 0x7u
#define MH_BUNDLE                   0x8u
#define MH_DYLIB_STUB               0x9u
#define MH_DSYM                     0xAu
#define MH_KEXT_BUNDLE              0xBu
#define MH_FILESET                  0xCu

/* ---- Load command constants ---- */

#define LC_REQ_DYLD                 0x80000000u

#define LC_SEGMENT                  0x1u
#define LC_SYMTAB                   0x2u
#define LC_SYMSEG                   0x3u
#define LC_THREAD                   0x4u
#define LC_UNIXTHREAD               0x5u
#define LC_DYSYMTAB                 0xBu
#define LC_LOAD_DYLIB               0xCu
#define LC_ID_DYLIB                 0xDu
#define LC_LOAD_DYLINKER            0xEu
#define LC_ID_DYLINKER              0xFu
#define LC_LOAD_WEAK_DYLIB          (0x18u | LC_REQ_DYLD)
#define LC_SEGMENT_64               0x19u
#define LC_UUID                     0x1Bu
#define LC_RPATH                    (0x1Cu | LC_REQ_DYLD)
#define LC_CODE_SIGNATURE           0x1Du
#define LC_SEGMENT_SPLIT_INFO       0x1Eu
#define LC_REEXPORT_DYLIB           (0x1Fu | LC_REQ_DYLD)
#define LC_DYLD_INFO                0x22u
#define LC_DYLD_INFO_ONLY           (0x22u | LC_REQ_DYLD)
#define LC_SOURCE_VERSION           0x2Au
#define LC_MAIN                     (0x28u | LC_REQ_DYLD)
#define LC_BUILD_VERSION            0x32u
#define LC_DYLD_EXPORTS_TRIE        (0x33u | LC_REQ_DYLD)
#define LC_DYLD_CHAINED_FIXUPS      (0x34u | LC_REQ_DYLD)

/* ---- Section flags masks ---- */

#define SECTION_TYPE_MASK           0x000000FFu
#define SECTION_ATTRIBUTES_MASK     0xFFFFFF00u

/* ---- nlist flags ---- */

#define N_STAB                      0xE0u
#define N_PEXT                      0x10u
#define N_TYPE                      0x0Eu
#define N_EXT                       0x01u

#define N_UNDF                      0x0u
#define N_ABS                       0x2u
#define N_SECT                      0xEu
#define N_PBUD                      0xCu
#define N_INDR                      0xAu

/* ---- Error codes ---- */

#define MACHO_OK                    0
#define MACHO_ERR_NULL              (-1)
#define MACHO_ERR_TOO_SMALL         (-2)
#define MACHO_ERR_BAD_MAGIC         (-3)
#define MACHO_ERR_BAD_FAT           (-4)
#define MACHO_ERR_BAD_CMD           (-5)
#define MACHO_ERR_BOUNDS            (-6)
#define MACHO_ERR_OVERFLOW          (-7)
#define MACHO_ERR_INVALID_INDEX     (-8)
#define MACHO_ERR_NO_SYMTAB         (-9)
#define MACHO_ERR_NOT_FOUND         (-10)
#define MACHO_ERR_NO_FAT            (-11)

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void m_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void m_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD m_strnlen(const BYTE *s, DWORD max_len) {
    DWORD i = 0;
    while (i < max_len && s[i] != 0) {
        i++;
    }
    return i;
}

INTERNAL INT32 m_eq_bytes(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL INT32 m_eq_fixed16(const BYTE *fixed16, const BYTE *name, DWORD name_len) {
    DWORD flen = m_strnlen(fixed16, 16u);
    return m_eq_bytes(fixed16, flen, name, name_len);
}

/* ---- Endian-aware integer readers ---- */

INTERNAL WORD rd_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL WORD rd_u16_be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD rd_u32_le(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL DWORD rd_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24)
         | ((DWORD)p[1] << 16)
         | ((DWORD)p[2] << 8)
         | ((DWORD)p[3]);
}

INTERNAL QWORD rd_u64_le(const BYTE *p) {
    return (QWORD)rd_u32_le(p) | ((QWORD)rd_u32_le(p + 4) << 32);
}

INTERNAL QWORD rd_u64_be(const BYTE *p) {
    return ((QWORD)rd_u32_be(p) << 32) | (QWORD)rd_u32_be(p + 4);
}

INTERNAL WORD rd_u16(const BYTE *p, INT32 big_endian) {
    return big_endian ? rd_u16_be(p) : rd_u16_le(p);
}

INTERNAL DWORD rd_u32(const BYTE *p, INT32 big_endian) {
    return big_endian ? rd_u32_be(p) : rd_u32_le(p);
}

INTERNAL QWORD rd_u64(const BYTE *p, INT32 big_endian) {
    return big_endian ? rd_u64_be(p) : rd_u64_le(p);
}

/* ---- Bounds helpers ---- */

INTERNAL INT32 range_ok(QWORD off, QWORD len, QWORD total) {
    if (off > total) {
        return 0;
    }
    if (len > total - off) {
        return 0;
    }
    return 1;
}

/* ---- Parsed data structures ---- */

typedef struct {
    DWORD cputype;
    DWORD cpusubtype;
    QWORD offset;
    QWORD size;
    DWORD align;
} FatArchInfo;

typedef struct {
    DWORD cmd;
    DWORD cmdsize;
    DWORD offset; /* offset relative to active slice start */
} LoadCmdInfo;

typedef struct {
    BYTE  segname[17];
    QWORD vmaddr;
    QWORD vmsize;
    QWORD fileoff;
    QWORD filesize;
    DWORD maxprot;
    DWORD initprot;
    DWORD nsects;
    DWORD flags;
    DWORD first_sect_idx;
} SegmentInfo;

typedef struct {
    BYTE  sectname[17];
    BYTE  segname[17];
    QWORD addr;
    QWORD size;
    DWORD offset;
    DWORD align;
    DWORD reloff;
    DWORD nreloc;
    DWORD flags;
    DWORD reserved1;
    DWORD reserved2;
    DWORD reserved3;
    DWORD seg_idx;
} SectionInfo;

typedef struct {
    DWORD cmd;
    DWORD name_off; /* relative to active slice start */
    DWORD name_len;
    DWORD timestamp;
    DWORD current_version;
    DWORD compatibility_version;
} DylibInfo;

typedef struct {
    DWORD tool;
    DWORD version;
} BuildToolInfo;

typedef struct {
    const BYTE *base;
    DWORD       total_size;
    INT32       valid;
    INT32       last_error;

    /* Fat/Universal header state */
    INT32       is_fat;
    INT32       fat_is_64;
    DWORD       fat_magic;
    DWORD       fat_narch;
    DWORD       fat_arch_count;
    DWORD       fat_truncated;
    INT32       active_fat_idx;
    FatArchInfo fat_arches[MACHO_MAX_FAT_ARCH];

    /* Active Mach-O slice */
    const BYTE *slice;
    DWORD       slice_size;
    DWORD       slice_offset;

    /* Mach-O header */
    DWORD magic;
    INT32 is_64;
    INT32 is_big_endian;
    INT32 is_swapped;
    DWORD header_size;
    DWORD cputype;
    DWORD cpusubtype;
    DWORD filetype;
    DWORD ncmds;
    DWORD sizeofcmds;
    DWORD flags;
    DWORD reserved;

    /* Load commands */
    DWORD       load_cmd_count;
    DWORD       load_cmd_truncated;
    LoadCmdInfo load_cmds[MACHO_MAX_LOAD_CMDS];

    /* Segments and sections */
    DWORD       seg_count;
    DWORD       seg_truncated;
    SegmentInfo segs[MACHO_MAX_SEGMENTS];

    DWORD       sect_count;
    DWORD       sect_truncated;
    SectionInfo sects[MACHO_MAX_SECTIONS];

    /* LC_SYMTAB */
    INT32 has_symtab;
    DWORD symoff;
    DWORD nsyms;
    DWORD stroff;
    DWORD strsize;

    /* LC_LOAD_DYLIB / LC_ID_DYLIB / etc. */
    DWORD     dylib_count;
    DWORD     dylib_truncated;
    DylibInfo dylibs[MACHO_MAX_DYLIBS];
    INT32     id_dylib_idx;

    /* LC_UUID */
    INT32 has_uuid;
    BYTE  uuid[16];

    /* LC_CODE_SIGNATURE */
    INT32 has_code_sig;
    DWORD code_sig_off;
    DWORD code_sig_size;

    /* LC_MAIN */
    INT32 has_main;
    QWORD main_entryoff;
    QWORD main_stacksize;

    /* LC_BUILD_VERSION */
    INT32         has_build_version;
    DWORD         bv_platform;
    DWORD         bv_minos;
    DWORD         bv_sdk;
    DWORD         bv_ntools;
    DWORD         bv_tool_count;
    BuildToolInfo bv_tools[MACHO_MAX_BUILD_TOOLS];
} MachoState;

/* ---- Static module storage (avoid wasm32 stack overflow) ---- */

static BYTE       g_in_buf[MACHO_IN_BUF_CAP];
static BYTE       g_out_buf[MACHO_OUT_BUF_CAP];
static MachoState g_state;

/* ---- Internal state helpers ---- */

INTERNAL void reset_macho_slice_state(void) {
    g_state.valid = 0;
    g_state.slice = NULL;
    g_state.slice_size = 0;
    g_state.slice_offset = 0;

    g_state.magic = 0;
    g_state.is_64 = 0;
    g_state.is_big_endian = 0;
    g_state.is_swapped = 0;
    g_state.header_size = 0;
    g_state.cputype = 0;
    g_state.cpusubtype = 0;
    g_state.filetype = 0;
    g_state.ncmds = 0;
    g_state.sizeofcmds = 0;
    g_state.flags = 0;
    g_state.reserved = 0;

    g_state.load_cmd_count = 0;
    g_state.load_cmd_truncated = 0;
    g_state.seg_count = 0;
    g_state.seg_truncated = 0;
    g_state.sect_count = 0;
    g_state.sect_truncated = 0;

    g_state.has_symtab = 0;
    g_state.symoff = 0;
    g_state.nsyms = 0;
    g_state.stroff = 0;
    g_state.strsize = 0;

    g_state.dylib_count = 0;
    g_state.dylib_truncated = 0;
    g_state.id_dylib_idx = -1;

    g_state.has_uuid = 0;
    m_zero(g_state.uuid, sizeof(g_state.uuid));

    g_state.has_code_sig = 0;
    g_state.code_sig_off = 0;
    g_state.code_sig_size = 0;

    g_state.has_main = 0;
    g_state.main_entryoff = 0;
    g_state.main_stacksize = 0;

    g_state.has_build_version = 0;
    g_state.bv_platform = 0;
    g_state.bv_minos = 0;
    g_state.bv_sdk = 0;
    g_state.bv_ntools = 0;
    g_state.bv_tool_count = 0;
}

INTERNAL void reset_all(void) {
    m_zero(&g_state, (DWORD)sizeof(g_state));
    g_state.active_fat_idx = -1;
    g_state.id_dylib_idx = -1;
}

INTERNAL INT32 write_out_bytes(const BYTE *src, DWORD len) {
    DWORD copy_len = len;
    if (copy_len >= MACHO_OUT_BUF_CAP) {
        copy_len = MACHO_OUT_BUF_CAP - 1u;
    }
    if (copy_len > 0) {
        m_copy(g_out_buf, src, copy_len);
    }
    g_out_buf[copy_len] = 0;
    return (INT32)copy_len;
}

INTERNAL void copy_fixed16(BYTE dst[17], const BYTE *src) {
    DWORD i;
    for (i = 0; i < 16u; i++) {
        dst[i] = src[i];
    }
    dst[16] = 0;
}

/* ---- Magic classification ---- */

INTERNAL INT32 classify_macho_magic(const BYTE *buf, DWORD size,
                                    DWORD *out_magic, INT32 *out_is64,
                                    INT32 *out_be, INT32 *out_swapped) {
    DWORD le;
    if (size < 4u) {
        return 0;
    }
    le = rd_u32_le(buf);
    if (le == MH_MAGIC) {
        *out_magic = MH_MAGIC;
        *out_is64 = 0;
        *out_be = 0;
        *out_swapped = 0;
        return 1;
    }
    if (le == MH_CIGAM) {
        *out_magic = MH_CIGAM;
        *out_is64 = 0;
        *out_be = 1;
        *out_swapped = 1;
        return 1;
    }
    if (le == MH_MAGIC_64) {
        *out_magic = MH_MAGIC_64;
        *out_is64 = 1;
        *out_be = 0;
        *out_swapped = 0;
        return 1;
    }
    if (le == MH_CIGAM_64) {
        *out_magic = MH_CIGAM_64;
        *out_is64 = 1;
        *out_be = 1;
        *out_swapped = 1;
        return 1;
    }
    return 0;
}

/* ---- Fat header parser ---- */

INTERNAL INT32 is_fat_header(const BYTE *buf, DWORD size,
                             DWORD *out_magic, INT32 *out_is64,
                             DWORD *out_narch) {
    DWORD be_magic;
    DWORD narch;
    DWORD entry_sz;
    if (size < FAT_HEADER_SIZE) {
        return 0;
    }
    be_magic = rd_u32_be(buf);
    if (be_magic != FAT_MAGIC && be_magic != FAT_MAGIC_64) {
        return 0;
    }
    narch = rd_u32_be(buf + 4u);
    /* Guard against Java class files (0xCAFEBABE + minor/major version). */
    if (narch == 0 || narch > 64u) {
        return 0;
    }
    entry_sz = (be_magic == FAT_MAGIC_64) ? FAT_ARCH_64_SIZE : FAT_ARCH_SIZE;
    if (!range_ok(FAT_HEADER_SIZE, (QWORD)narch * (QWORD)entry_sz, (QWORD)size)) {
        return 0;
    }
    *out_magic = be_magic;
    *out_is64 = (be_magic == FAT_MAGIC_64) ? 1 : 0;
    *out_narch = narch;
    return 1;
}

INTERNAL INT32 parse_fat_table(const BYTE *buf, DWORD size,
                               DWORD fat_magic, INT32 is64, DWORD narch) {
    DWORD entry_sz = is64 ? FAT_ARCH_64_SIZE : FAT_ARCH_SIZE;
    DWORD i;
    DWORD limit = narch;

    g_state.is_fat = 1;
    g_state.fat_is_64 = is64;
    g_state.fat_magic = fat_magic;
    g_state.fat_narch = narch;
    g_state.fat_arch_count = 0;
    g_state.fat_truncated = 0;

    if (limit > MACHO_MAX_FAT_ARCH) {
        limit = MACHO_MAX_FAT_ARCH;
        g_state.fat_truncated = 1;
    }

    for (i = 0; i < limit; i++) {
        const BYTE *e = buf + FAT_HEADER_SIZE + i * entry_sz;
        FatArchInfo *dst = &g_state.fat_arches[i];
        dst->cputype = rd_u32_be(e + 0u);
        dst->cpusubtype = rd_u32_be(e + 4u);
        if (is64) {
            dst->offset = rd_u64_be(e + 8u);
            dst->size = rd_u64_be(e + 16u);
            dst->align = rd_u32_be(e + 24u);
        } else {
            dst->offset = (QWORD)rd_u32_be(e + 8u);
            dst->size = (QWORD)rd_u32_be(e + 12u);
            dst->align = rd_u32_be(e + 16u);
        }
        if (!range_ok(dst->offset, dst->size, (QWORD)size)) {
            g_state.last_error = MACHO_ERR_BAD_FAT;
            return MACHO_ERR_BAD_FAT;
        }
        g_state.fat_arch_count++;
    }

    return MACHO_OK;
}

/* ---- Load command parsers ---- */

INTERNAL INT32 parse_segment_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize,
                                 DWORD slice_size, INT32 is64, INT32 be) {
    DWORD hdr_sz = is64 ? MACHO_SEG_CMD_64_SIZE : MACHO_SEG_CMD_32_SIZE;
    DWORD sect_sz = is64 ? MACHO_SECT_64_SIZE : MACHO_SECT_32_SIZE;
    const BYTE *p = buf + cmd_off;
    DWORD nsects;
    DWORD seg_idx;
    DWORD i;
    DWORD sects_off;
    SegmentInfo *seg;

    if (cmdsize < hdr_sz) {
        return MACHO_ERR_BAD_CMD;
    }

    nsects = rd_u32(p + (is64 ? 64u : 48u), be);
    sects_off = cmd_off + hdr_sz;

    if ((QWORD)hdr_sz + (QWORD)nsects * (QWORD)sect_sz > (QWORD)cmdsize) {
        return MACHO_ERR_BAD_CMD;
    }
    if (!range_ok(sects_off, (QWORD)nsects * (QWORD)sect_sz, (QWORD)slice_size)) {
        return MACHO_ERR_BOUNDS;
    }

    if (g_state.seg_count >= MACHO_MAX_SEGMENTS) {
        g_state.seg_truncated = 1;
        return MACHO_OK;
    }

    seg_idx = g_state.seg_count++;
    seg = &g_state.segs[seg_idx];
    copy_fixed16(seg->segname, p + 8u);
    if (is64) {
        seg->vmaddr   = rd_u64(p + 24u, be);
        seg->vmsize   = rd_u64(p + 32u, be);
        seg->fileoff  = rd_u64(p + 40u, be);
        seg->filesize = rd_u64(p + 48u, be);
        seg->maxprot  = rd_u32(p + 56u, be);
        seg->initprot = rd_u32(p + 60u, be);
        seg->nsects   = nsects;
        seg->flags    = rd_u32(p + 68u, be);
    } else {
        seg->vmaddr   = (QWORD)rd_u32(p + 24u, be);
        seg->vmsize   = (QWORD)rd_u32(p + 28u, be);
        seg->fileoff  = (QWORD)rd_u32(p + 32u, be);
        seg->filesize = (QWORD)rd_u32(p + 36u, be);
        seg->maxprot  = rd_u32(p + 40u, be);
        seg->initprot = rd_u32(p + 44u, be);
        seg->nsects   = nsects;
        seg->flags    = rd_u32(p + 52u, be);
    }
    seg->first_sect_idx = g_state.sect_count;

    for (i = 0; i < nsects; i++) {
        const BYTE *sp = buf + sects_off + i * sect_sz;
        SectionInfo *sct;
        if (g_state.sect_count >= MACHO_MAX_SECTIONS) {
            g_state.sect_truncated = 1;
            break;
        }
        sct = &g_state.sects[g_state.sect_count++];
        copy_fixed16(sct->sectname, sp + 0u);
        copy_fixed16(sct->segname, sp + 16u);
        if (is64) {
            sct->addr      = rd_u64(sp + 32u, be);
            sct->size      = rd_u64(sp + 40u, be);
            sct->offset    = rd_u32(sp + 48u, be);
            sct->align     = rd_u32(sp + 52u, be);
            sct->reloff    = rd_u32(sp + 56u, be);
            sct->nreloc    = rd_u32(sp + 60u, be);
            sct->flags     = rd_u32(sp + 64u, be);
            sct->reserved1 = rd_u32(sp + 68u, be);
            sct->reserved2 = rd_u32(sp + 72u, be);
            sct->reserved3 = rd_u32(sp + 76u, be);
        } else {
            sct->addr      = (QWORD)rd_u32(sp + 32u, be);
            sct->size      = (QWORD)rd_u32(sp + 36u, be);
            sct->offset    = rd_u32(sp + 40u, be);
            sct->align     = rd_u32(sp + 44u, be);
            sct->reloff    = rd_u32(sp + 48u, be);
            sct->nreloc    = rd_u32(sp + 52u, be);
            sct->flags     = rd_u32(sp + 56u, be);
            sct->reserved1 = rd_u32(sp + 60u, be);
            sct->reserved2 = rd_u32(sp + 64u, be);
            sct->reserved3 = 0u;
        }
        sct->seg_idx = seg_idx;
    }

    return MACHO_OK;
}

INTERNAL INT32 parse_symtab_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize,
                                INT32 be) {
    const BYTE *p = buf + cmd_off;
    if (cmdsize < MACHO_SYMTAB_CMD_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    g_state.has_symtab = 1;
    g_state.symoff  = rd_u32(p + 8u, be);
    g_state.nsyms   = rd_u32(p + 12u, be);
    g_state.stroff  = rd_u32(p + 16u, be);
    g_state.strsize = rd_u32(p + 20u, be);
    return MACHO_OK;
}

INTERNAL INT32 parse_dylib_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize,
                               DWORD cmd, INT32 be) {
    const BYTE *p = buf + cmd_off;
    DWORD name_rel;
    DWORD max_len;
    DWORD name_len;
    DWORD idx;
    DylibInfo *dl;

    if (cmdsize < MACHO_DYLIB_CMD_MIN_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    name_rel = rd_u32(p + 8u, be);
    if (name_rel >= cmdsize) {
        return MACHO_ERR_BAD_CMD;
    }
    max_len = cmdsize - name_rel;
    name_len = m_strnlen(p + name_rel, max_len);

    if (g_state.dylib_count >= MACHO_MAX_DYLIBS) {
        g_state.dylib_truncated = 1;
        return MACHO_OK;
    }
    idx = g_state.dylib_count++;
    dl = &g_state.dylibs[idx];
    dl->cmd = cmd;
    dl->name_off = cmd_off + name_rel;
    dl->name_len = name_len;
    dl->timestamp = rd_u32(p + 12u, be);
    dl->current_version = rd_u32(p + 16u, be);
    dl->compatibility_version = rd_u32(p + 20u, be);

    if (cmd == LC_ID_DYLIB && g_state.id_dylib_idx < 0) {
        g_state.id_dylib_idx = (INT32)idx;
    }
    return MACHO_OK;
}

INTERNAL INT32 parse_uuid_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize) {
    if (cmdsize < MACHO_UUID_CMD_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    g_state.has_uuid = 1;
    m_copy(g_state.uuid, buf + cmd_off + 8u, 16u);
    return MACHO_OK;
}

INTERNAL INT32 parse_code_sig_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize,
                                  INT32 be) {
    const BYTE *p = buf + cmd_off;
    if (cmdsize < MACHO_LINKEDIT_CMD_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    g_state.has_code_sig = 1;
    g_state.code_sig_off = rd_u32(p + 8u, be);
    g_state.code_sig_size = rd_u32(p + 12u, be);
    return MACHO_OK;
}

INTERNAL INT32 parse_main_cmd(const BYTE *buf, DWORD cmd_off, DWORD cmdsize,
                              INT32 be) {
    const BYTE *p = buf + cmd_off;
    if (cmdsize < MACHO_MAIN_CMD_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    g_state.has_main = 1;
    g_state.main_entryoff = rd_u64(p + 8u, be);
    g_state.main_stacksize = rd_u64(p + 16u, be);
    return MACHO_OK;
}

INTERNAL INT32 parse_build_version_cmd(const BYTE *buf, DWORD cmd_off,
                                       DWORD cmdsize, INT32 be) {
    const BYTE *p = buf + cmd_off;
    DWORD ntools;
    DWORD i;
    DWORD limit;

    if (cmdsize < MACHO_BUILD_VER_MIN_SIZE) {
        return MACHO_ERR_BAD_CMD;
    }
    ntools = rd_u32(p + 20u, be);
    if ((QWORD)MACHO_BUILD_VER_MIN_SIZE + (QWORD)ntools * (QWORD)MACHO_BUILD_TOOL_SIZE > (QWORD)cmdsize) {
        return MACHO_ERR_BAD_CMD;
    }

    g_state.has_build_version = 1;
    g_state.bv_platform = rd_u32(p + 8u, be);
    g_state.bv_minos = rd_u32(p + 12u, be);
    g_state.bv_sdk = rd_u32(p + 16u, be);
    g_state.bv_ntools = ntools;
    g_state.bv_tool_count = 0;

    limit = ntools;
    if (limit > MACHO_MAX_BUILD_TOOLS) {
        limit = MACHO_MAX_BUILD_TOOLS;
    }
    for (i = 0; i < limit; i++) {
        const BYTE *tp = p + MACHO_BUILD_VER_MIN_SIZE + i * MACHO_BUILD_TOOL_SIZE;
        g_state.bv_tools[i].tool = rd_u32(tp + 0u, be);
        g_state.bv_tools[i].version = rd_u32(tp + 4u, be);
        g_state.bv_tool_count++;
    }
    return MACHO_OK;
}

/* ---- Core Mach-O slice parser ---- */

INTERNAL INT32 parse_macho_slice(const BYTE *slice, DWORD slice_size,
                                 DWORD slice_offset) {
    DWORD magic = 0;
    INT32 is64 = 0;
    INT32 be = 0;
    INT32 swapped = 0;
    DWORD hdr_sz;
    DWORD pos;
    DWORD cmds_end;
    DWORD i;

    reset_macho_slice_state();

    if (slice == NULL) {
        g_state.last_error = MACHO_ERR_NULL;
        return MACHO_ERR_NULL;
    }
    if (slice_size < MACHO_HEADER_32_SIZE) {
        g_state.last_error = MACHO_ERR_TOO_SMALL;
        return MACHO_ERR_TOO_SMALL;
    }
    if (!classify_macho_magic(slice, slice_size, &magic, &is64, &be, &swapped)) {
        g_state.last_error = MACHO_ERR_BAD_MAGIC;
        return MACHO_ERR_BAD_MAGIC;
    }

    hdr_sz = is64 ? MACHO_HEADER_64_SIZE : MACHO_HEADER_32_SIZE;
    if (slice_size < hdr_sz) {
        g_state.last_error = MACHO_ERR_TOO_SMALL;
        return MACHO_ERR_TOO_SMALL;
    }

    g_state.slice = slice;
    g_state.slice_size = slice_size;
    g_state.slice_offset = slice_offset;
    g_state.magic = magic;
    g_state.is_64 = is64;
    g_state.is_big_endian = be;
    g_state.is_swapped = swapped;
    g_state.header_size = hdr_sz;

    g_state.cputype    = rd_u32(slice + 4u, be);
    g_state.cpusubtype = rd_u32(slice + 8u, be);
    g_state.filetype   = rd_u32(slice + 12u, be);
    g_state.ncmds      = rd_u32(slice + 16u, be);
    g_state.sizeofcmds = rd_u32(slice + 20u, be);
    g_state.flags      = rd_u32(slice + 24u, be);
    g_state.reserved   = is64 ? rd_u32(slice + 28u, be) : 0u;

    if (!range_ok((QWORD)hdr_sz, (QWORD)g_state.sizeofcmds, (QWORD)slice_size)) {
        g_state.last_error = MACHO_ERR_BOUNDS;
        return MACHO_ERR_BOUNDS;
    }

    pos = hdr_sz;
    cmds_end = hdr_sz + g_state.sizeofcmds;

    for (i = 0; i < g_state.ncmds; i++) {
        DWORD cmd;
        DWORD cmdsize;
        INT32 rc = MACHO_OK;

        if (!range_ok((QWORD)pos, (QWORD)MACHO_LOAD_CMD_HDR_SIZE, (QWORD)cmds_end)) {
            g_state.last_error = MACHO_ERR_BAD_CMD;
            return MACHO_ERR_BAD_CMD;
        }
        cmd = rd_u32(slice + pos, be);
        cmdsize = rd_u32(slice + pos + 4u, be);

        if (cmdsize < MACHO_LOAD_CMD_HDR_SIZE ||
            !range_ok((QWORD)pos, (QWORD)cmdsize, (QWORD)cmds_end)) {
            g_state.last_error = MACHO_ERR_BAD_CMD;
            return MACHO_ERR_BAD_CMD;
        }

        if (g_state.load_cmd_count < MACHO_MAX_LOAD_CMDS) {
            LoadCmdInfo *lc = &g_state.load_cmds[g_state.load_cmd_count++];
            lc->cmd = cmd;
            lc->cmdsize = cmdsize;
            lc->offset = pos;
        } else {
            g_state.load_cmd_truncated = 1;
        }

        switch (cmd) {
            case LC_SEGMENT:
                rc = parse_segment_cmd(slice, pos, cmdsize, slice_size, 0, be);
                break;
            case LC_SEGMENT_64:
                rc = parse_segment_cmd(slice, pos, cmdsize, slice_size, 1, be);
                break;
            case LC_SYMTAB:
                rc = parse_symtab_cmd(slice, pos, cmdsize, be);
                break;
            case LC_LOAD_DYLIB:
            case LC_ID_DYLIB:
            case LC_LOAD_WEAK_DYLIB:
            case LC_REEXPORT_DYLIB:
                rc = parse_dylib_cmd(slice, pos, cmdsize, cmd, be);
                break;
            case LC_UUID:
                rc = parse_uuid_cmd(slice, pos, cmdsize);
                break;
            case LC_CODE_SIGNATURE:
                rc = parse_code_sig_cmd(slice, pos, cmdsize, be);
                break;
            case LC_MAIN:
                rc = parse_main_cmd(slice, pos, cmdsize, be);
                break;
            case LC_BUILD_VERSION:
                rc = parse_build_version_cmd(slice, pos, cmdsize, be);
                break;
            default:
                break;
        }

        if (rc != MACHO_OK) {
            g_state.last_error = rc;
            return rc;
        }

        pos += cmdsize;
    }

    g_state.valid = 1;
    g_state.last_error = MACHO_OK;
    return MACHO_OK;
}

/* ---- Symbol table internal helpers ---- */

INTERNAL INT32 sym_entry_ptr(DWORD idx, const BYTE **out_ptr) {
    DWORD ent_sz;
    QWORD off;
    if (!g_state.valid || !g_state.has_symtab) {
        return MACHO_ERR_NO_SYMTAB;
    }
    if (idx >= g_state.nsyms) {
        return MACHO_ERR_INVALID_INDEX;
    }
    ent_sz = g_state.is_64 ? MACHO_NLIST_64_SIZE : MACHO_NLIST_32_SIZE;
    off = (QWORD)g_state.symoff + (QWORD)idx * (QWORD)ent_sz;
    if (!range_ok(off, (QWORD)ent_sz, (QWORD)g_state.slice_size)) {
        return MACHO_ERR_BOUNDS;
    }
    *out_ptr = g_state.slice + (DWORD)off;
    return MACHO_OK;
}

INTERNAL INT32 sym_name_slice(DWORD idx, const BYTE **out_ptr, DWORD *out_len) {
    const BYTE *ent = NULL;
    DWORD strx;
    DWORD max_len;
    INT32 rc;

    rc = sym_entry_ptr(idx, &ent);
    if (rc != MACHO_OK) {
        return rc;
    }
    if (!range_ok((QWORD)g_state.stroff, (QWORD)g_state.strsize, (QWORD)g_state.slice_size)) {
        return MACHO_ERR_BOUNDS;
    }
    strx = rd_u32(ent + 0u, g_state.is_big_endian);
    if (strx >= g_state.strsize) {
        *out_ptr = (const BYTE *)"";
        *out_len = 0;
        return MACHO_OK;
    }
    max_len = g_state.strsize - strx;
    if (max_len > MACHO_MAX_STR_LEN) {
        max_len = MACHO_MAX_STR_LEN;
    }
    *out_ptr = g_state.slice + g_state.stroff + strx;
    *out_len = m_strnlen(*out_ptr, max_len);
    return MACHO_OK;
}

/* ================================================================
 * Exported API
 * ================================================================ */

WASM_EXPORT DWORD macho_version(void) {
    return MACHO_MODULE_VERSION;
}

WASM_EXPORT BYTE *macho_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD macho_get_in_buf_cap(void) {
    return MACHO_IN_BUF_CAP;
}

WASM_EXPORT BYTE *macho_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD macho_get_out_buf_cap(void) {
    return MACHO_OUT_BUF_CAP;
}

WASM_EXPORT void macho_reset(void) {
    reset_all();
    m_zero(g_out_buf, 16u);
}

WASM_EXPORT INT32 macho_probe(const BYTE *buf, DWORD size) {
    DWORD magic = 0;
    INT32 is64 = 0;
    INT32 be = 0;
    INT32 swapped = 0;
    DWORD narch = 0;

    if (buf == NULL) {
        return 0;
    }
    if (is_fat_header(buf, size, &magic, &is64, &narch)) {
        return is64 ? 4 : 3; /* 3 = fat32, 4 = fat64 */
    }
    if (classify_macho_magic(buf, size, &magic, &is64, &be, &swapped)) {
        return is64 ? 2 : 1; /* 1 = macho32, 2 = macho64 */
    }
    return 0;
}

WASM_EXPORT INT32 macho_parse(const BYTE *buf, DWORD size) {
    DWORD fat_magic = 0;
    INT32 fat_is64 = 0;
    DWORD fat_narch = 0;
    INT32 rc;

    reset_all();

    if (buf == NULL) {
        g_state.last_error = MACHO_ERR_NULL;
        return MACHO_ERR_NULL;
    }
    g_state.base = buf;
    g_state.total_size = size;

    if (is_fat_header(buf, size, &fat_magic, &fat_is64, &fat_narch)) {
        rc = parse_fat_table(buf, size, fat_magic, fat_is64, fat_narch);
        if (rc != MACHO_OK) {
            return rc;
        }
        if (g_state.fat_arch_count > 0) {
            const FatArchInfo *a0 = &g_state.fat_arches[0];
            g_state.active_fat_idx = 0;
            if (a0->offset > (QWORD)0xFFFFFFFFu || a0->size > (QWORD)0xFFFFFFFFu) {
                g_state.last_error = MACHO_ERR_OVERFLOW;
                return MACHO_ERR_OVERFLOW;
            }
            return parse_macho_slice(buf + (DWORD)a0->offset,
                                     (DWORD)a0->size,
                                     (DWORD)a0->offset);
        }
        g_state.last_error = MACHO_ERR_BAD_FAT;
        return MACHO_ERR_BAD_FAT;
    }

    return parse_macho_slice(buf, size, 0u);
}

WASM_EXPORT INT32 macho_parse_in_buf(DWORD size) {
    if (size > MACHO_IN_BUF_CAP) {
        reset_all();
        g_state.last_error = MACHO_ERR_BOUNDS;
        return MACHO_ERR_BOUNDS;
    }
    return macho_parse(g_in_buf, size);
}

WASM_EXPORT INT32 macho_is_valid(void) {
    return g_state.valid;
}

WASM_EXPORT INT32 macho_last_error(void) {
    return g_state.last_error;
}

/* ---- Fat / Universal binary exports ---- */

WASM_EXPORT INT32 macho_is_fat(void) {
    return g_state.is_fat;
}

WASM_EXPORT INT32 macho_fat_is_64(void) {
    return g_state.fat_is_64;
}

WASM_EXPORT DWORD macho_fat_magic(void) {
    return g_state.fat_magic;
}

WASM_EXPORT DWORD macho_fat_arch_count(void) {
    return g_state.fat_arch_count;
}

WASM_EXPORT DWORD macho_fat_arch_total(void) {
    return g_state.fat_narch;
}

WASM_EXPORT DWORD macho_fat_truncated(void) {
    return g_state.fat_truncated;
}

WASM_EXPORT INT32 macho_fat_active_arch(void) {
    return g_state.active_fat_idx;
}

WASM_EXPORT DWORD macho_fat_arch_cputype(DWORD idx) {
    if (idx >= g_state.fat_arch_count) {
        return 0;
    }
    return g_state.fat_arches[idx].cputype;
}

WASM_EXPORT DWORD macho_fat_arch_cpusubtype(DWORD idx) {
    if (idx >= g_state.fat_arch_count) {
        return 0;
    }
    return g_state.fat_arches[idx].cpusubtype;
}

WASM_EXPORT QWORD macho_fat_arch_offset(DWORD idx) {
    if (idx >= g_state.fat_arch_count) {
        return 0;
    }
    return g_state.fat_arches[idx].offset;
}

WASM_EXPORT QWORD macho_fat_arch_size(DWORD idx) {
    if (idx >= g_state.fat_arch_count) {
        return 0;
    }
    return g_state.fat_arches[idx].size;
}

WASM_EXPORT DWORD macho_fat_arch_align(DWORD idx) {
    if (idx >= g_state.fat_arch_count) {
        return 0;
    }
    return g_state.fat_arches[idx].align;
}

WASM_EXPORT INT32 macho_fat_find_arch(DWORD cputype, DWORD cpusubtype,
                                      INT32 match_subtype) {
    DWORD i;
    for (i = 0; i < g_state.fat_arch_count; i++) {
        if (g_state.fat_arches[i].cputype == cputype) {
            if (!match_subtype || g_state.fat_arches[i].cpusubtype == cpusubtype) {
                return (INT32)i;
            }
        }
    }
    return -1;
}

WASM_EXPORT INT32 macho_select_fat_arch(DWORD idx) {
    const FatArchInfo *a;
    if (!g_state.is_fat) {
        g_state.last_error = MACHO_ERR_NO_FAT;
        return MACHO_ERR_NO_FAT;
    }
    if (idx >= g_state.fat_arch_count) {
        g_state.last_error = MACHO_ERR_INVALID_INDEX;
        return MACHO_ERR_INVALID_INDEX;
    }
    a = &g_state.fat_arches[idx];
    if (a->offset > (QWORD)0xFFFFFFFFu || a->size > (QWORD)0xFFFFFFFFu) {
        g_state.last_error = MACHO_ERR_OVERFLOW;
        return MACHO_ERR_OVERFLOW;
    }
    if (!range_ok(a->offset, a->size, (QWORD)g_state.total_size)) {
        g_state.last_error = MACHO_ERR_BOUNDS;
        return MACHO_ERR_BOUNDS;
    }
    g_state.active_fat_idx = (INT32)idx;
    return parse_macho_slice(g_state.base + (DWORD)a->offset,
                             (DWORD)a->size,
                             (DWORD)a->offset);
}

/* ---- Mach-O header exports ---- */

WASM_EXPORT DWORD macho_get_magic(void) {
    return g_state.magic;
}

WASM_EXPORT INT32 macho_is_64(void) {
    return g_state.is_64;
}

WASM_EXPORT INT32 macho_is_big_endian(void) {
    return g_state.is_big_endian;
}

WASM_EXPORT INT32 macho_is_swapped(void) {
    return g_state.is_swapped;
}

WASM_EXPORT DWORD macho_get_header_size(void) {
    return g_state.header_size;
}

WASM_EXPORT DWORD macho_get_slice_offset(void) {
    return g_state.slice_offset;
}

WASM_EXPORT DWORD macho_get_slice_size(void) {
    return g_state.slice_size;
}

WASM_EXPORT DWORD macho_get_cputype(void) {
    return g_state.cputype;
}

WASM_EXPORT DWORD macho_get_cpusubtype(void) {
    return g_state.cpusubtype;
}

WASM_EXPORT DWORD macho_get_filetype(void) {
    return g_state.filetype;
}

WASM_EXPORT DWORD macho_get_ncmds(void) {
    return g_state.ncmds;
}

WASM_EXPORT DWORD macho_get_sizeofcmds(void) {
    return g_state.sizeofcmds;
}

WASM_EXPORT DWORD macho_get_flags(void) {
    return g_state.flags;
}

WASM_EXPORT DWORD macho_get_reserved(void) {
    return g_state.reserved;
}

/* ---- Load command exports ---- */

WASM_EXPORT DWORD macho_cmd_count(void) {
    return g_state.load_cmd_count;
}

WASM_EXPORT DWORD macho_cmd_truncated(void) {
    return g_state.load_cmd_truncated;
}

WASM_EXPORT DWORD macho_cmd_type(DWORD idx) {
    if (idx >= g_state.load_cmd_count) {
        return 0;
    }
    return g_state.load_cmds[idx].cmd;
}

WASM_EXPORT DWORD macho_cmd_size(DWORD idx) {
    if (idx >= g_state.load_cmd_count) {
        return 0;
    }
    return g_state.load_cmds[idx].cmdsize;
}

WASM_EXPORT DWORD macho_cmd_offset(DWORD idx) {
    if (idx >= g_state.load_cmd_count) {
        return 0;
    }
    return g_state.load_cmds[idx].offset;
}

WASM_EXPORT INT32 macho_cmd_find(DWORD cmd, DWORD start_idx) {
    DWORD i;
    for (i = start_idx; i < g_state.load_cmd_count; i++) {
        if (g_state.load_cmds[i].cmd == cmd) {
            return (INT32)i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD macho_cmd_count_type(DWORD cmd) {
    DWORD i;
    DWORD n = 0;
    for (i = 0; i < g_state.load_cmd_count; i++) {
        if (g_state.load_cmds[i].cmd == cmd) {
            n++;
        }
    }
    return n;
}

/* ---- Segment exports ---- */

WASM_EXPORT DWORD macho_seg_count(void) {
    return g_state.seg_count;
}

WASM_EXPORT DWORD macho_seg_truncated(void) {
    return g_state.seg_truncated;
}

WASM_EXPORT INT32 macho_seg_name(DWORD idx) {
    DWORD len;
    if (idx >= g_state.seg_count) {
        return MACHO_ERR_INVALID_INDEX;
    }
    len = m_strnlen(g_state.segs[idx].segname, 16u);
    return write_out_bytes(g_state.segs[idx].segname, len);
}

WASM_EXPORT QWORD macho_seg_vmaddr(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].vmaddr;
}

WASM_EXPORT QWORD macho_seg_vmsize(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].vmsize;
}

WASM_EXPORT QWORD macho_seg_fileoff(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].fileoff;
}

WASM_EXPORT QWORD macho_seg_filesize(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].filesize;
}

WASM_EXPORT DWORD macho_seg_maxprot(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].maxprot;
}

WASM_EXPORT DWORD macho_seg_initprot(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].initprot;
}

WASM_EXPORT DWORD macho_seg_nsects(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].nsects;
}

WASM_EXPORT DWORD macho_seg_flags(DWORD idx) {
    if (idx >= g_state.seg_count) {
        return 0;
    }
    return g_state.segs[idx].flags;
}

WASM_EXPORT INT32 macho_seg_find_name(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (name == NULL) {
        return -1;
    }
    for (i = 0; i < g_state.seg_count; i++) {
        if (m_eq_fixed16(g_state.segs[i].segname, name, name_len)) {
            return (INT32)i;
        }
    }
    return -1;
}

WASM_EXPORT INT32 macho_vaddr_to_segment(QWORD vaddr) {
    DWORD i;
    for (i = 0; i < g_state.seg_count; i++) {
        const SegmentInfo *s = &g_state.segs[i];
        if (s->vmsize == 0) {
            continue;
        }
        if (vaddr >= s->vmaddr && (vaddr - s->vmaddr) < s->vmsize) {
            return (INT32)i;
        }
    }
    return -1;
}

WASM_EXPORT INT32 macho_vaddr_to_offset(QWORD vaddr, QWORD *out_off) {
    DWORD i;
    if (out_off == NULL) {
        return MACHO_ERR_NULL;
    }
    for (i = 0; i < g_state.seg_count; i++) {
        const SegmentInfo *s = &g_state.segs[i];
        if (s->filesize == 0) {
            continue;
        }
        if (vaddr >= s->vmaddr && (vaddr - s->vmaddr) < s->filesize) {
            *out_off = s->fileoff + (vaddr - s->vmaddr);
            return MACHO_OK;
        }
    }
    return MACHO_ERR_NOT_FOUND;
}

WASM_EXPORT QWORD macho_vaddr_to_offset_direct(QWORD vaddr) {
    QWORD off = 0;
    if (macho_vaddr_to_offset(vaddr, &off) != MACHO_OK) {
        return ~0ULL;
    }
    return off;
}

/* ---- Section exports ---- */

WASM_EXPORT DWORD macho_sect_count(void) {
    return g_state.sect_count;
}

WASM_EXPORT DWORD macho_sect_truncated(void) {
    return g_state.sect_truncated;
}

WASM_EXPORT INT32 macho_sect_name(DWORD idx) {
    DWORD len;
    if (idx >= g_state.sect_count) {
        return MACHO_ERR_INVALID_INDEX;
    }
    len = m_strnlen(g_state.sects[idx].sectname, 16u);
    return write_out_bytes(g_state.sects[idx].sectname, len);
}

WASM_EXPORT INT32 macho_sect_segname(DWORD idx) {
    DWORD len;
    if (idx >= g_state.sect_count) {
        return MACHO_ERR_INVALID_INDEX;
    }
    len = m_strnlen(g_state.sects[idx].segname, 16u);
    return write_out_bytes(g_state.sects[idx].segname, len);
}

WASM_EXPORT QWORD macho_sect_addr(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].addr;
}

WASM_EXPORT QWORD macho_sect_size(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].size;
}

WASM_EXPORT DWORD macho_sect_offset(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].offset;
}

WASM_EXPORT DWORD macho_sect_align(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].align;
}

WASM_EXPORT DWORD macho_sect_reloff(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].reloff;
}

WASM_EXPORT DWORD macho_sect_nreloc(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].nreloc;
}

WASM_EXPORT DWORD macho_sect_flags(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].flags;
}

WASM_EXPORT DWORD macho_sect_type(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].flags & SECTION_TYPE_MASK;
}

WASM_EXPORT DWORD macho_sect_seg_idx(DWORD idx) {
    if (idx >= g_state.sect_count) {
        return 0;
    }
    return g_state.sects[idx].seg_idx;
}

WASM_EXPORT INT32 macho_sect_find(const BYTE *segname, DWORD seg_len,
                                  const BYTE *sectname, DWORD sect_len) {
    DWORD i;
    if (sectname == NULL) {
        return -1;
    }
    for (i = 0; i < g_state.sect_count; i++) {
        const SectionInfo *s = &g_state.sects[i];
        if (segname != NULL && seg_len > 0) {
            if (!m_eq_fixed16(s->segname, segname, seg_len)) {
                continue;
            }
        }
        if (m_eq_fixed16(s->sectname, sectname, sect_len)) {
            return (INT32)i;
        }
    }
    return -1;
}

/* ---- Dylib exports ---- */

WASM_EXPORT DWORD macho_dylib_count(void) {
    return g_state.dylib_count;
}

WASM_EXPORT DWORD macho_dylib_truncated(void) {
    return g_state.dylib_truncated;
}

WASM_EXPORT INT32 macho_id_dylib_index(void) {
    return g_state.id_dylib_idx;
}

WASM_EXPORT DWORD macho_dylib_cmd(DWORD idx) {
    if (idx >= g_state.dylib_count) {
        return 0;
    }
    return g_state.dylibs[idx].cmd;
}

WASM_EXPORT DWORD macho_dylib_timestamp(DWORD idx) {
    if (idx >= g_state.dylib_count) {
        return 0;
    }
    return g_state.dylibs[idx].timestamp;
}

WASM_EXPORT DWORD macho_dylib_current_version(DWORD idx) {
    if (idx >= g_state.dylib_count) {
        return 0;
    }
    return g_state.dylibs[idx].current_version;
}

WASM_EXPORT DWORD macho_dylib_compat_version(DWORD idx) {
    if (idx >= g_state.dylib_count) {
        return 0;
    }
    return g_state.dylibs[idx].compatibility_version;
}

WASM_EXPORT INT32 macho_dylib_name(DWORD idx) {
    const DylibInfo *dl;
    if (!g_state.valid || idx >= g_state.dylib_count) {
        return MACHO_ERR_INVALID_INDEX;
    }
    dl = &g_state.dylibs[idx];
    if (!range_ok((QWORD)dl->name_off, (QWORD)dl->name_len, (QWORD)g_state.slice_size)) {
        return MACHO_ERR_BOUNDS;
    }
    return write_out_bytes(g_state.slice + dl->name_off, dl->name_len);
}

/* ---- LC_UUID exports ---- */

WASM_EXPORT INT32 macho_has_uuid(void) {
    return g_state.has_uuid;
}

WASM_EXPORT INT32 macho_get_uuid(BYTE *out16) {
    if (!g_state.has_uuid) {
        return MACHO_ERR_NOT_FOUND;
    }
    if (out16 == NULL) {
        return MACHO_ERR_NULL;
    }
    m_copy(out16, g_state.uuid, 16u);
    return MACHO_OK;
}

WASM_EXPORT DWORD macho_get_uuid_byte(DWORD idx) {
    if (!g_state.has_uuid || idx >= 16u) {
        return 0;
    }
    return (DWORD)g_state.uuid[idx];
}

/* ---- LC_CODE_SIGNATURE exports ---- */

WASM_EXPORT INT32 macho_has_code_signature(void) {
    return g_state.has_code_sig;
}

WASM_EXPORT DWORD macho_code_signature_off(void) {
    return g_state.code_sig_off;
}

WASM_EXPORT DWORD macho_code_signature_size(void) {
    return g_state.code_sig_size;
}

/* ---- LC_MAIN exports ---- */

WASM_EXPORT INT32 macho_has_main(void) {
    return g_state.has_main;
}

WASM_EXPORT QWORD macho_main_entryoff(void) {
    return g_state.main_entryoff;
}

WASM_EXPORT QWORD macho_main_stacksize(void) {
    return g_state.main_stacksize;
}

/* ---- LC_BUILD_VERSION exports ---- */

WASM_EXPORT INT32 macho_has_build_version(void) {
    return g_state.has_build_version;
}

WASM_EXPORT DWORD macho_build_platform(void) {
    return g_state.bv_platform;
}

WASM_EXPORT DWORD macho_build_minos(void) {
    return g_state.bv_minos;
}

WASM_EXPORT DWORD macho_build_sdk(void) {
    return g_state.bv_sdk;
}

WASM_EXPORT DWORD macho_build_ntools(void) {
    return g_state.bv_ntools;
}

WASM_EXPORT DWORD macho_build_tool_count(void) {
    return g_state.bv_tool_count;
}

WASM_EXPORT DWORD macho_build_tool_id(DWORD idx) {
    if (idx >= g_state.bv_tool_count) {
        return 0;
    }
    return g_state.bv_tools[idx].tool;
}

WASM_EXPORT DWORD macho_build_tool_version(DWORD idx) {
    if (idx >= g_state.bv_tool_count) {
        return 0;
    }
    return g_state.bv_tools[idx].version;
}

/* ---- Symbol table (LC_SYMTAB / nlist / nlist_64) exports ---- */

WASM_EXPORT INT32 macho_has_symtab(void) {
    return g_state.has_symtab;
}

WASM_EXPORT DWORD macho_symtab_symoff(void) {
    return g_state.symoff;
}

WASM_EXPORT DWORD macho_sym_count(void) {
    return g_state.has_symtab ? g_state.nsyms : 0u;
}

WASM_EXPORT DWORD macho_symtab_stroff(void) {
    return g_state.stroff;
}

WASM_EXPORT DWORD macho_symtab_strsize(void) {
    return g_state.strsize;
}

WASM_EXPORT DWORD macho_sym_strx(DWORD idx) {
    const BYTE *ent = NULL;
    if (sym_entry_ptr(idx, &ent) != MACHO_OK) {
        return 0;
    }
    return rd_u32(ent + 0u, g_state.is_big_endian);
}

WASM_EXPORT DWORD macho_sym_type(DWORD idx) {
    const BYTE *ent = NULL;
    if (sym_entry_ptr(idx, &ent) != MACHO_OK) {
        return 0;
    }
    return (DWORD)ent[4u];
}

WASM_EXPORT DWORD macho_sym_sect(DWORD idx) {
    const BYTE *ent = NULL;
    if (sym_entry_ptr(idx, &ent) != MACHO_OK) {
        return 0;
    }
    return (DWORD)ent[5u];
}

WASM_EXPORT DWORD macho_sym_desc(DWORD idx) {
    const BYTE *ent = NULL;
    if (sym_entry_ptr(idx, &ent) != MACHO_OK) {
        return 0;
    }
    return (DWORD)rd_u16(ent + 6u, g_state.is_big_endian);
}

WASM_EXPORT QWORD macho_sym_value(DWORD idx) {
    const BYTE *ent = NULL;
    if (sym_entry_ptr(idx, &ent) != MACHO_OK) {
        return 0;
    }
    if (g_state.is_64) {
        return rd_u64(ent + 8u, g_state.is_big_endian);
    }
    return (QWORD)rd_u32(ent + 8u, g_state.is_big_endian);
}

WASM_EXPORT INT32 macho_sym_name(DWORD idx) {
    const BYTE *ptr = NULL;
    DWORD len = 0;
    INT32 rc = sym_name_slice(idx, &ptr, &len);
    if (rc != MACHO_OK) {
        return rc;
    }
    return write_out_bytes(ptr, len);
}

WASM_EXPORT INT32 macho_sym_find_name(const BYTE *name, DWORD name_len) {
    DWORD limit;
    DWORD i;
    if (!g_state.valid || !g_state.has_symtab) {
        return MACHO_ERR_NO_SYMTAB;
    }
    if (name == NULL) {
        return MACHO_ERR_NULL;
    }
    limit = g_state.nsyms;
    if (limit > MACHO_MAX_SYMS_SCAN) {
        limit = MACHO_MAX_SYMS_SCAN;
    }
    for (i = 0; i < limit; i++) {
        const BYTE *ptr = NULL;
        DWORD len = 0;
        if (sym_name_slice(i, &ptr, &len) != MACHO_OK) {
            break;
        }
        if (m_eq_bytes(ptr, len, name, name_len)) {
            return (INT32)i;
        }
    }
    return -1;
}

WASM_EXPORT INT32 macho_sym_find_value(const BYTE *name, DWORD name_len,
                                       QWORD *out_val) {
    INT32 idx;
    if (out_val == NULL) {
        return MACHO_ERR_NULL;
    }
    idx = macho_sym_find_name(name, name_len);
    if (idx < 0) {
        return idx;
    }
    *out_val = macho_sym_value((DWORD)idx);
    return MACHO_OK;
}

WASM_EXPORT INT32 macho_sym_find_addr(QWORD addr) {
    DWORD limit;
    DWORD i;
    if (!g_state.valid || !g_state.has_symtab) {
        return MACHO_ERR_NO_SYMTAB;
    }
    limit = g_state.nsyms;
    if (limit > MACHO_MAX_SYMS_SCAN) {
        limit = MACHO_MAX_SYMS_SCAN;
    }
    for (i = 0; i < limit; i++) {
        const BYTE *ent = NULL;
        DWORD n_type;
        QWORD val;
        if (sym_entry_ptr(i, &ent) != MACHO_OK) {
            break;
        }
        n_type = (DWORD)ent[4u];
        if ((n_type & N_STAB) != 0 || (n_type & N_TYPE) == N_UNDF) {
            continue;
        }
        val = g_state.is_64
            ? rd_u64(ent + 8u, g_state.is_big_endian)
            : (QWORD)rd_u32(ent + 8u, g_state.is_big_endian);
        if (val == addr) {
            return (INT32)i;
        }
    }
    return -1;
}
