/*
 * Modern Windows dbghelp.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows NT 5.1 (XPSP1) source tree:
 *       base/ntos/rtl/imagedir.c
 *         (RtlImageNtHeader, RtlSectionTableFromVirtualAddress,
 *          RtlAddressInSectionTable, RtlImageDirectoryEntryToData)
 *       sdktools/debuggers/imagehlp/checksum.c
 *         (ChkSum, CheckSumMappedFile)
 *       sdktools/debuggers/published/minidump.x
 *         (MINIDUMP_SIGNATURE, MINIDUMP_VERSION, MINIDUMP_HEADER,
 *          MINIDUMP_DIRECTORY, MINIDUMP_LOCATION_DESCRIPTOR,
 *          MINIDUMP_STREAM_TYPE)
 *   - Windows SDK contracts:
 *       dbghelp.h  (ImageNtHeader, ImageRvaToSection, ImageRvaToVa,
 *                   ImageDirectoryEntryToData, ImageDirectoryEntryToDataEx,
 *                   MiniDumpReadDumpStream, SYMOPT_*, SymInitialize,
 *                   SymCleanup, SymLoadModuleEx, SymUnloadModule64,
 *                   SymGetModuleBase64, SymAddSymbol, SymDeleteSymbol,
 *                   SymFromAddr, SymFromName, SymGetOptions, SymSetOptions)
 *       winnt.h    (IMAGE_DOS_HEADER, IMAGE_FILE_HEADER,
 *                   IMAGE_OPTIONAL_HEADER32/64, IMAGE_DATA_DIRECTORY,
 *                   IMAGE_SECTION_HEADER, IMAGE_EXPORT_DIRECTORY,
 *                   IMAGE_DOS_SIGNATURE, IMAGE_NT_SIGNATURE,
 *                   IMAGE_NT_OPTIONAL_HDR32_MAGIC,
 *                   IMAGE_NT_OPTIONAL_HDR64_MAGIC,
 *                   IMAGE_NUMBEROF_DIRECTORY_ENTRIES,
 *                   IMAGE_DIRECTORY_ENTRY_EXPORT)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_MOD_NOT_FOUND,
 *                   ERROR_NOT_FOUND, ERROR_BAD_FORMAT,
 *                   ERROR_OUTOFMEMORY, ERROR_INVALID_HANDLE)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/shell_ui_legacy_dlls/dbghelp_mlang_ctf.rs
 *         (CheckSumMappedFile, SYMOPT_* flags, PeChecksumResult)
 *       src/nt/x86hle/coverageSmallDlls.ts & src/nt/x86hle/liberntDlls.ts
 *         (SymInitialize, SymCleanup, SymSetOptions, SymGetOptions)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t DWORD64;
typedef uint32_t ULONG;
typedef int32_t  INT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS              0u
#define ERROR_INVALID_HANDLE       6u
#define ERROR_BAD_FORMAT           11u
#define ERROR_OUTOFMEMORY          14u
#define ERROR_INVALID_PARAMETER    87u
#define ERROR_INSUFFICIENT_BUFFER  122u
#define ERROR_MOD_NOT_FOUND        126u
#define ERROR_ALREADY_EXISTS       183u
#define ERROR_NOT_FOUND            1168u

/* ---- MapFileAndCheckSum return values (imagehlp.h) ---- */

#define CHECKSUM_SUCCESS           0u
#define CHECKSUM_OPEN_FAILURE      1u
#define CHECKSUM_MAP_FAILURE       2u
#define CHECKSUM_MAPVIEW_FAILURE   3u
#define CHECKSUM_UNICODE_FAILURE   4u

/* ---- PE/COFF constants (winnt.h) ---- */

#define IMAGE_DOS_SIGNATURE              0x5A4Du      /* "MZ" */
#define IMAGE_NT_SIGNATURE               0x00004550u  /* "PE\0\0" */
#define IMAGE_NT_OPTIONAL_HDR32_MAGIC    0x010Bu
#define IMAGE_NT_OPTIONAL_HDR64_MAGIC    0x020Bu
#define IMAGE_NUMBEROF_DIRECTORY_ENTRIES 16u
#define IMAGE_DIRECTORY_ENTRY_EXPORT     0u
#define IMAGE_SIZEOF_FILE_HEADER         20u
#define IMAGE_SIZEOF_SECTION_HEADER      40u
#define IMAGE_SIZEOF_SHORT_NAME          8u
#define IMAGE_SIZEOF_EXPORT_DIRECTORY    40u

/* Optional header offsets relative to NT header start (after Signature + FileHeader) */
#define OPT_OFF_MAGIC                    0u
#define OPT_OFF_ENTRY_POINT              16u
#define OPT32_OFF_IMAGE_BASE             28u
#define OPT64_OFF_IMAGE_BASE             24u
#define OPT_OFF_SIZE_OF_IMAGE            56u
#define OPT_OFF_SIZE_OF_HEADERS          60u
#define OPT_OFF_CHECKSUM                 64u
#define OPT_OFF_SUBSYSTEM                68u
#define OPT_OFF_DLL_CHARS                70u
#define OPT32_OFF_NUM_RVA_AND_SIZES      92u
#define OPT32_OFF_DATA_DIRECTORY         96u
#define OPT64_OFF_NUM_RVA_AND_SIZES      108u
#define OPT64_OFF_DATA_DIRECTORY         112u
#define OPT32_MIN_SIZE                   96u
#define OPT64_MIN_SIZE                   112u

/* NT header offset to OptionalHeader */
#define NT_OFF_FILE_HEADER               4u
#define NT_OFF_OPTIONAL_HEADER           24u
#define NT_CHECKSUM_OFFSET               (NT_OFF_OPTIONAL_HEADER + OPT_OFF_CHECKSUM)

/* Invalid file offset sentinel */
#define DH_INVALID_OFFSET                0xFFFFFFFFu

/* ---- MiniDump constants (minidump.x / dbghelp.h) ---- */

#define MINIDUMP_SIGNATURE               0x504D444Du  /* 'PMDM' ("MDMP" LE) */
#define MINIDUMP_VERSION                 42899u       /* 0xA793 */
#define MINIDUMP_HEADER_SIZE             32u
#define MINIDUMP_DIRECTORY_SIZE          12u

#define MINIDUMP_UNUSED_STREAM           0u
#define MINIDUMP_LAST_RESERVED_STREAM    0xFFFFu

/* ---- SymOptions defaults (dbghelp.h) ---- */

#define SYMOPT_CASE_INSENSITIVE          0x00000001u
#define SYMOPT_UNDNAME                   0x00000002u
#define SYMOPT_DEFERRED_LOADS            0x00000004u
#define SYMOPT_LOAD_LINES                0x00000010u

/* ---- Static pool capacities ---- */

#define DH_MAX_MODULES                   16u
#define DH_MAX_SYMBOLS                   256u
#define DH_MAX_MOD_NAME                  64u
#define DH_MAX_SYM_NAME                  128u

/* ---- Internal freestanding helpers ---- */

static DWORD g_last_error = ERROR_SUCCESS;
static DWORD g_sym_options = SYMOPT_CASE_INSENSITIVE | SYMOPT_UNDNAME | SYMOPT_DEFERRED_LOADS;
static BOOL  g_sym_initialized = FALSE;
static DWORD g_sym_process = 0u;

typedef struct DhModule {
    BOOL    used;
    DWORD   hProcess;
    DWORD64 base;
    DWORD   size;
    char    name[DH_MAX_MOD_NAME];
} DhModule;

typedef struct DhSymbol {
    BOOL    used;
    DWORD   hProcess;
    DWORD64 mod_base;
    DWORD64 addr;
    DWORD   size;
    DWORD   flags;
    char    name[DH_MAX_SYM_NAME];
} DhSymbol;

static DhModule g_modules[DH_MAX_MODULES];
static DhSymbol g_symbols[DH_MAX_SYMBOLS];

static uint16_t rd_u16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_u32(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint64_t rd_u64(const BYTE *p) {
    uint64_t lo = (uint64_t)rd_u32(p);
    uint64_t hi = (uint64_t)rd_u32(p + 4);
    return lo | (hi << 32);
}

static void wr_u32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static void wr_u64(BYTE *p, uint64_t v) {
    wr_u32(p, (uint32_t)(v & 0xFFFFFFFFu));
    wr_u32(p + 4, (uint32_t)(v >> 32));
}

static void dh_memset(BYTE *dst, BYTE val, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        dst[i] = val;
    }
}

static void dh_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static DWORD dh_strlen(const char *s) {
    DWORD n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static DWORD dh_strnlen(const char *s, DWORD max_len) {
    DWORD n = 0;
    if (!s) return 0;
    while (n < max_len && s[n] != '\0') n++;
    return n;
}

static BYTE dh_tolower_ascii(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + ('a' - 'A'));
    return c;
}

static INT dh_strcmp(const char *a, const char *b) {
    DWORD i = 0;
    if (a == b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    while (a[i] != '\0' && b[i] != '\0') {
        if ((BYTE)a[i] != (BYTE)b[i]) {
            return (INT)(BYTE)a[i] - (INT)(BYTE)b[i];
        }
        i++;
    }
    return (INT)(BYTE)a[i] - (INT)(BYTE)b[i];
}

static INT dh_stricmp(const char *a, const char *b) {
    DWORD i = 0;
    if (a == b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    while (a[i] != '\0' && b[i] != '\0') {
        BYTE ca = dh_tolower_ascii((BYTE)a[i]);
        BYTE cb = dh_tolower_ascii((BYTE)b[i]);
        if (ca != cb) return (INT)ca - (INT)cb;
        i++;
    }
    return (INT)dh_tolower_ascii((BYTE)a[i]) - (INT)dh_tolower_ascii((BYTE)b[i]);
}

static DWORD dh_strcopy(char *dst, DWORD dst_cap, const char *src) {
    DWORD i = 0;
    if (!dst || dst_cap == 0) return 0;
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (i + 1 < dst_cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static BOOL add_overflow_u32(DWORD a, DWORD b, DWORD *out) {
    if (a > 0xFFFFFFFFu - b) return TRUE;
    *out = a + b;
    return FALSE;
}

/* ---- Internal PE header parsing ---- */

typedef struct PeInfo {
    DWORD    nt_offset;
    DWORD    file_hdr_offset;
    DWORD    opt_offset;
    WORD     magic;
    WORD     machine;
    WORD     num_sections;
    WORD     size_of_opt;
    DWORD    time_date_stamp;
    DWORD    entry_point_rva;
    DWORD64  image_base;
    DWORD    size_of_image;
    DWORD    size_of_headers;
    DWORD    checksum;
    WORD     subsystem;
    WORD     dll_chars;
    DWORD    num_rva_and_sizes;
    DWORD    data_dir_offset;
    DWORD    section_table_offset;
} PeInfo;

/* Parse and bounds-check PE32/PE32+ header. If image_size == 0, skips size bounds. */
static BOOL parse_pe_info(const BYTE *base, DWORD image_size, PeInfo *out) {
    BOOL bounded = (image_size != 0u);
    DWORD e_lfanew;
    DWORD opt_off;
    DWORD sec_off;
    DWORD end;
    WORD magic;
    WORD size_of_opt;
    WORD num_sections;

    if (!base) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (bounded && image_size < 0x40u) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (rd_u16(base) != IMAGE_DOS_SIGNATURE) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    e_lfanew = rd_u32(base + 0x3Cu);
    if (add_overflow_u32(e_lfanew, NT_OFF_OPTIONAL_HEADER + 2u, &end)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (bounded && end > image_size) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (rd_u32(base + e_lfanew) != IMAGE_NT_SIGNATURE) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    opt_off = e_lfanew + NT_OFF_OPTIONAL_HEADER;
    magic = rd_u16(base + opt_off + OPT_OFF_MAGIC);
    if (magic != IMAGE_NT_OPTIONAL_HDR32_MAGIC && magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    DWORD min_opt = (magic == IMAGE_NT_OPTIONAL_HDR32_MAGIC) ? OPT32_MIN_SIZE : OPT64_MIN_SIZE;
    if (add_overflow_u32(opt_off, min_opt, &end)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (bounded && end > image_size) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    size_of_opt = rd_u16(base + e_lfanew + NT_OFF_FILE_HEADER + 16u);
    if (size_of_opt < min_opt) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (add_overflow_u32(opt_off, (DWORD)size_of_opt, &sec_off)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    num_sections = rd_u16(base + e_lfanew + NT_OFF_FILE_HEADER + 2u);
    DWORD sec_bytes = (DWORD)num_sections * IMAGE_SIZEOF_SECTION_HEADER;
    if (add_overflow_u32(sec_off, sec_bytes, &end)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (bounded && end > image_size) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    if (out) {
        out->nt_offset = e_lfanew;
        out->file_hdr_offset = e_lfanew + NT_OFF_FILE_HEADER;
        out->opt_offset = opt_off;
        out->magic = magic;
        out->machine = rd_u16(base + e_lfanew + NT_OFF_FILE_HEADER);
        out->num_sections = num_sections;
        out->size_of_opt = size_of_opt;
        out->time_date_stamp = rd_u32(base + e_lfanew + NT_OFF_FILE_HEADER + 4u);
        out->entry_point_rva = rd_u32(base + opt_off + OPT_OFF_ENTRY_POINT);
        if (magic == IMAGE_NT_OPTIONAL_HDR32_MAGIC) {
            out->image_base = (DWORD64)rd_u32(base + opt_off + OPT32_OFF_IMAGE_BASE);
            out->num_rva_and_sizes = rd_u32(base + opt_off + OPT32_OFF_NUM_RVA_AND_SIZES);
            out->data_dir_offset = opt_off + OPT32_OFF_DATA_DIRECTORY;
        } else {
            out->image_base = rd_u64(base + opt_off + OPT64_OFF_IMAGE_BASE);
            out->num_rva_and_sizes = rd_u32(base + opt_off + OPT64_OFF_NUM_RVA_AND_SIZES);
            out->data_dir_offset = opt_off + OPT64_OFF_DATA_DIRECTORY;
        }
        out->size_of_image = rd_u32(base + opt_off + OPT_OFF_SIZE_OF_IMAGE);
        out->size_of_headers = rd_u32(base + opt_off + OPT_OFF_SIZE_OF_HEADERS);
        out->checksum = rd_u32(base + opt_off + OPT_OFF_CHECKSUM);
        out->subsystem = rd_u16(base + opt_off + OPT_OFF_SUBSYSTEM);
        out->dll_chars = rd_u16(base + opt_off + OPT_OFF_DLL_CHARS);
        out->section_table_offset = sec_off;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static INT find_section_index_for_rva(const BYTE *base, const PeInfo *info, DWORD rva) {
    for (DWORD i = 0; i < (DWORD)info->num_sections; i++) {
        const BYTE *sec = base + info->section_table_offset + i * IMAGE_SIZEOF_SECTION_HEADER;
        DWORD virt_size = rd_u32(sec + 8u);
        DWORD virt_addr = rd_u32(sec + 12u);
        DWORD raw_size  = rd_u32(sec + 16u);
        DWORD span = (raw_size != 0u) ? raw_size : virt_size;
        DWORD end;
        if (add_overflow_u32(virt_addr, span, &end)) {
            continue;
        }
        if (rva >= virt_addr && rva < end) {
            return (INT)i;
        }
    }
    return -1;
}

static DWORD rva_to_file_offset_internal(const BYTE *base, DWORD image_size, const PeInfo *info, DWORD rva) {
    if (rva < info->size_of_headers) {
        if (image_size != 0u && rva >= image_size) {
            return DH_INVALID_OFFSET;
        }
        return rva;
    }

    INT idx = find_section_index_for_rva(base, info, rva);
    if (idx < 0) return DH_INVALID_OFFSET;

    const BYTE *sec = base + info->section_table_offset + (DWORD)idx * IMAGE_SIZEOF_SECTION_HEADER;
    DWORD virt_addr = rd_u32(sec + 12u);
    DWORD raw_size  = rd_u32(sec + 16u);
    DWORD raw_ptr   = rd_u32(sec + 20u);
    DWORD delta     = rva - virt_addr;
    DWORD off;

    if (raw_size != 0u && delta >= raw_size) {
        return DH_INVALID_OFFSET;
    }
    if (add_overflow_u32(raw_ptr, delta, &off)) {
        return DH_INVALID_OFFSET;
    }
    if (image_size != 0u && off >= image_size) {
        return DH_INVALID_OFFSET;
    }
    return off;
}

static const BYTE *rva_to_ptr_internal(const BYTE *base, DWORD image_size, const PeInfo *info,
                                       BYTE mapped_as_image, DWORD rva, DWORD min_bytes) {
    DWORD off;
    DWORD end;
    if (mapped_as_image) {
        off = rva;
        if (image_size != 0u) {
            if (add_overflow_u32(off, min_bytes, &end) || end > image_size) {
                return NULL;
            }
        }
        return base + off;
    }

    off = rva_to_file_offset_internal(base, image_size, info, rva);
    if (off == DH_INVALID_OFFSET) return NULL;
    if (image_size != 0u) {
        if (add_overflow_u32(off, min_bytes, &end) || end > image_size) {
            return NULL;
        }
    }
    return base + off;
}

static BOOL get_data_dir_internal(const BYTE *base, DWORD image_size, const PeInfo *info,
                                  WORD dir_entry, DWORD *out_rva, DWORD *out_size) {
    if (dir_entry >= IMAGE_NUMBEROF_DIRECTORY_ENTRIES) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((DWORD)dir_entry >= info->num_rva_and_sizes) {
        if (out_rva) *out_rva = 0;
        if (out_size) *out_size = 0;
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    DWORD entry_off = info->data_dir_offset + (DWORD)dir_entry * 8u;
    DWORD end;
    if (add_overflow_u32(entry_off, 8u, &end)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (end > info->section_table_offset) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (image_size != 0u && end > image_size) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    DWORD rva = rd_u32(base + entry_off);
    DWORD sz  = rd_u32(base + entry_off + 4u);
    if (out_rva) *out_rva = rva;
    if (out_size) *out_size = sz;
    if (rva == 0u) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* Parse NT headers directly from a caller-provided NtHeaders pointer (no full image size). */
static BOOL parse_nt_headers_ptr(const BYTE *nt, PeInfo *out) {
    if (!nt) return FALSE;
    if (rd_u32(nt) != IMAGE_NT_SIGNATURE) return FALSE;
    WORD magic = rd_u16(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_MAGIC);
    if (magic != IMAGE_NT_OPTIONAL_HDR32_MAGIC && magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC) {
        return FALSE;
    }
    WORD size_of_opt = rd_u16(nt + NT_OFF_FILE_HEADER + 16u);
    WORD min_opt = (magic == IMAGE_NT_OPTIONAL_HDR32_MAGIC) ? OPT32_MIN_SIZE : OPT64_MIN_SIZE;
    if (size_of_opt < min_opt) return FALSE;

    out->nt_offset = 0;
    out->file_hdr_offset = NT_OFF_FILE_HEADER;
    out->opt_offset = NT_OFF_OPTIONAL_HEADER;
    out->magic = magic;
    out->machine = rd_u16(nt + NT_OFF_FILE_HEADER);
    out->num_sections = rd_u16(nt + NT_OFF_FILE_HEADER + 2u);
    out->size_of_opt = size_of_opt;
    out->time_date_stamp = rd_u32(nt + NT_OFF_FILE_HEADER + 4u);
    out->entry_point_rva = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_ENTRY_POINT);
    if (magic == IMAGE_NT_OPTIONAL_HDR32_MAGIC) {
        out->image_base = (DWORD64)rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT32_OFF_IMAGE_BASE);
        out->num_rva_and_sizes = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT32_OFF_NUM_RVA_AND_SIZES);
        out->data_dir_offset = NT_OFF_OPTIONAL_HEADER + OPT32_OFF_DATA_DIRECTORY;
    } else {
        out->image_base = rd_u64(nt + NT_OFF_OPTIONAL_HEADER + OPT64_OFF_IMAGE_BASE);
        out->num_rva_and_sizes = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT64_OFF_NUM_RVA_AND_SIZES);
        out->data_dir_offset = NT_OFF_OPTIONAL_HEADER + OPT64_OFF_DATA_DIRECTORY;
    }
    out->size_of_image = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_SIZE_OF_IMAGE);
    out->size_of_headers = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_SIZE_OF_HEADERS);
    out->checksum = rd_u32(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_CHECKSUM);
    out->subsystem = rd_u16(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_SUBSYSTEM);
    out->dll_chars = rd_u16(nt + NT_OFF_OPTIONAL_HEADER + OPT_OFF_DLL_CHARS);
    out->section_table_offset = NT_OFF_OPTIONAL_HEADER + (DWORD)size_of_opt;
    return TRUE;
}

/* ---- Exported error / options / state management ---- */

WASM_EXPORT
DWORD DbgHelpGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT
void DbgHelpSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT
DWORD SymGetOptions(void) {
    return g_sym_options;
}

WASM_EXPORT
DWORD SymSetOptions(DWORD sym_options) {
    g_sym_options = sym_options;
    return g_sym_options;
}

WASM_EXPORT
void DbgHelpResetState(void) {
    dh_memset((BYTE *)g_modules, 0, (DWORD)sizeof(g_modules));
    dh_memset((BYTE *)g_symbols, 0, (DWORD)sizeof(g_symbols));
    g_last_error = ERROR_SUCCESS;
    g_sym_options = SYMOPT_CASE_INSENSITIVE | SYMOPT_UNDNAME | SYMOPT_DEFERRED_LOADS;
    g_sym_initialized = FALSE;
    g_sym_process = 0u;
}

/* ---- Exported PE/COFF header parser ---- */

WASM_EXPORT
BYTE *ImageNtHeader(BYTE *base) {
    PeInfo info;
    if (!parse_pe_info(base, 0u, &info)) {
        return NULL;
    }
    return base + info.nt_offset;
}

WASM_EXPORT
BOOL ImageNtHeaderEx(DWORD flags, const BYTE *base, DWORD size, DWORD *out_nt_offset) {
    PeInfo info;
    (void)flags;
    if (out_nt_offset) *out_nt_offset = 0u;
    if (!parse_pe_info(base, size, &info)) {
        return FALSE;
    }
    if (out_nt_offset) *out_nt_offset = info.nt_offset;
    return TRUE;
}

WASM_EXPORT
BOOL DbgHelpValidatePeImage(const BYTE *base, DWORD size) {
    PeInfo info;
    if (size == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return parse_pe_info(base, size, &info);
}

WASM_EXPORT
WORD DbgHelpGetPeMagic(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.magic;
}

WASM_EXPORT
WORD DbgHelpGetMachine(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.machine;
}

WASM_EXPORT
WORD DbgHelpGetNumberOfSections(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.num_sections;
}

WASM_EXPORT
DWORD DbgHelpGetTimeDateStamp(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.time_date_stamp;
}

WASM_EXPORT
DWORD GetTimestampForLoadedLibrary(const BYTE *image_base, DWORD image_size) {
    return DbgHelpGetTimeDateStamp(image_base, image_size);
}

WASM_EXPORT
DWORD DbgHelpGetSizeOfImage(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.size_of_image;
}

WASM_EXPORT
DWORD DbgHelpGetSizeOfHeaders(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.size_of_headers;
}

WASM_EXPORT
DWORD DbgHelpGetEntryPointRva(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.entry_point_rva;
}

WASM_EXPORT
DWORD64 DbgHelpGetImageBase(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.image_base;
}

WASM_EXPORT
WORD DbgHelpGetSubsystem(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.subsystem;
}

WASM_EXPORT
WORD DbgHelpGetDllCharacteristics(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.dll_chars;
}

WASM_EXPORT
DWORD DbgHelpGetHeaderCheckSum(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.checksum;
}

WASM_EXPORT
DWORD DbgHelpGetNumberOfRvaAndSizes(const BYTE *base, DWORD size) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return 0u;
    return info.num_rva_and_sizes;
}

WASM_EXPORT
BOOL DbgHelpGetSectionHeader(const BYTE *base, DWORD size, DWORD index, BYTE *out_header40) {
    PeInfo info;
    if (!out_header40) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!parse_pe_info(base, size, &info)) return FALSE;
    if (index >= (DWORD)info.num_sections) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    const BYTE *sec = base + info.section_table_offset + index * IMAGE_SIZEOF_SECTION_HEADER;
    dh_memcpy(out_header40, sec, IMAGE_SIZEOF_SECTION_HEADER);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
INT DbgHelpFindSectionByName(const BYTE *base, DWORD size, const char *name) {
    PeInfo info;
    if (!name || !parse_pe_info(base, size, &info)) return -1;
    DWORD qlen = dh_strnlen(name, IMAGE_SIZEOF_SHORT_NAME + 1u);
    if (qlen == 0u || qlen > IMAGE_SIZEOF_SHORT_NAME) return -1;

    for (DWORD i = 0; i < (DWORD)info.num_sections; i++) {
        const BYTE *sec = base + info.section_table_offset + i * IMAGE_SIZEOF_SECTION_HEADER;
        char sec_name[IMAGE_SIZEOF_SHORT_NAME + 1u];
        dh_memcpy((BYTE *)sec_name, sec, IMAGE_SIZEOF_SHORT_NAME);
        sec_name[IMAGE_SIZEOF_SHORT_NAME] = '\0';
        if (dh_stricmp(sec_name, name) == 0) {
            return (INT)i;
        }
    }
    return -1;
}

/* ---- Exported RVA-to-section / RVA-to-VA / DataDirectory ---- */

WASM_EXPORT
const BYTE *ImageRvaToSection(const BYTE *nt_headers, const BYTE *base, DWORD rva) {
    PeInfo info;
    (void)base;
    if (!parse_nt_headers_ptr(nt_headers, &info)) return NULL;
    INT idx = find_section_index_for_rva(nt_headers, &info, rva);
    if (idx < 0) return NULL;
    return nt_headers + info.section_table_offset + (DWORD)idx * IMAGE_SIZEOF_SECTION_HEADER;
}

WASM_EXPORT
const BYTE *ImageRvaToSectionEx(const BYTE *base, DWORD size, DWORD rva) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return NULL;
    INT idx = find_section_index_for_rva(base, &info, rva);
    if (idx < 0) return NULL;
    return base + info.section_table_offset + (DWORD)idx * IMAGE_SIZEOF_SECTION_HEADER;
}

WASM_EXPORT
INT ImageRvaToSectionIndex(const BYTE *base, DWORD size, DWORD rva) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return -1;
    return find_section_index_for_rva(base, &info, rva);
}

WASM_EXPORT
DWORD ImageRvaToFileOffset(const BYTE *base, DWORD size, DWORD rva) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return DH_INVALID_OFFSET;
    return rva_to_file_offset_internal(base, size, &info, rva);
}

WASM_EXPORT
const BYTE *ImageRvaToVa(const BYTE *nt_headers, const BYTE *base, DWORD rva,
                         const BYTE **last_rva_section) {
    PeInfo info;
    const BYTE *sec = NULL;

    if (!nt_headers || !base) return NULL;
    if (!parse_nt_headers_ptr(nt_headers, &info)) return NULL;

    /* Reuse cached section header if provided and covering rva. */
    if (last_rva_section && *last_rva_section) {
        const BYTE *cached = *last_rva_section;
        DWORD virt_size = rd_u32(cached + 8u);
        DWORD virt_addr = rd_u32(cached + 12u);
        DWORD raw_size  = rd_u32(cached + 16u);
        DWORD span = (raw_size != 0u) ? raw_size : virt_size;
        DWORD end;
        if (!add_overflow_u32(virt_addr, span, &end) && rva >= virt_addr && rva < end) {
            sec = cached;
        }
    }

    if (!sec) {
        INT idx = find_section_index_for_rva(nt_headers, &info, rva);
        if (idx < 0) return NULL;
        sec = nt_headers + info.section_table_offset + (DWORD)idx * IMAGE_SIZEOF_SECTION_HEADER;
    }

    if (last_rva_section) *last_rva_section = sec;

    DWORD virt_addr = rd_u32(sec + 12u);
    DWORD raw_ptr   = rd_u32(sec + 20u);
    return base + (rva - virt_addr) + raw_ptr;
}

WASM_EXPORT
const BYTE *ImageRvaToVaEx(const BYTE *base, DWORD size, DWORD rva, BYTE mapped_as_image) {
    PeInfo info;
    if (!parse_pe_info(base, size, &info)) return NULL;
    return rva_to_ptr_internal(base, size, &info, mapped_as_image, rva, 1u);
}

WASM_EXPORT
BOOL DbgHelpGetDataDirectory(const BYTE *base, DWORD size, WORD dir_entry,
                             DWORD *out_rva, DWORD *out_size) {
    PeInfo info;
    if (out_rva) *out_rva = 0u;
    if (out_size) *out_size = 0u;
    if (!parse_pe_info(base, size, &info)) return FALSE;
    return get_data_dir_internal(base, size, &info, dir_entry, out_rva, out_size);
}

WASM_EXPORT
const BYTE *ImageDirectoryEntryToDataEx(const BYTE *base, BYTE mapped_as_image,
                                        WORD dir_entry, DWORD *out_size,
                                        const BYTE **found_header) {
    PeInfo info;
    DWORD dir_rva = 0u;
    DWORD dir_size = 0u;

    if (out_size) *out_size = 0u;
    if (found_header) *found_header = NULL;

    if (!parse_pe_info(base, 0u, &info)) return NULL;
    if (!get_data_dir_internal(base, 0u, &info, dir_entry, &dir_rva, &dir_size)) {
        return NULL;
    }

    if (out_size) *out_size = dir_size;
    if (mapped_as_image || dir_rva < info.size_of_headers) {
        return base + dir_rva;
    }

    INT idx = find_section_index_for_rva(base, &info, dir_rva);
    if (idx < 0) return NULL;
    const BYTE *sec = base + info.section_table_offset + (DWORD)idx * IMAGE_SIZEOF_SECTION_HEADER;
    if (found_header) *found_header = sec;

    DWORD virt_addr = rd_u32(sec + 12u);
    DWORD raw_ptr   = rd_u32(sec + 20u);
    return base + (dir_rva - virt_addr) + raw_ptr;
}

WASM_EXPORT
const BYTE *ImageDirectoryEntryToData(const BYTE *base, BYTE mapped_as_image,
                                      WORD dir_entry, DWORD *out_size) {
    return ImageDirectoryEntryToDataEx(base, mapped_as_image, dir_entry, out_size, NULL);
}

/* ---- Exported CheckSumMappedFile (exact PE 16-bit end-around carry checksum) ---- */

WASM_EXPORT
WORD ChkSumFold(DWORD partial_sum, const BYTE *source, DWORD byte_length) {
    DWORD sum = partial_sum;
    DWORD i = 0u;
    if (!source) return 0u;

    while (i + 1u < byte_length) {
        sum += (DWORD)rd_u16(source + i);
        sum = (sum & 0xFFFFu) + (sum >> 16);
        i += 2u;
    }
    if (i < byte_length) {
        sum += (DWORD)source[i];
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    sum = (sum & 0xFFFFu) + (sum >> 16);
    return (WORD)(sum & 0xFFFFu);
}

WASM_EXPORT
const BYTE *CheckSumMappedFile(const BYTE *base_address, DWORD file_length,
                               DWORD *header_sum, DWORD *check_sum) {
    PeInfo info;
    BOOL valid_pe = FALSE;
    DWORD csum_off = 0u;
    DWORD sum = 0u;

    if (header_sum) *header_sum = 0u;
    if (check_sum) *check_sum = 0u;
    if (!base_address) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }

    if (parse_pe_info(base_address, file_length, &info)) {
        DWORD end;
        csum_off = info.opt_offset + OPT_OFF_CHECKSUM;
        if (!add_overflow_u32(csum_off, 4u, &end) && end <= file_length) {
            valid_pe = TRUE;
            if (header_sum) *header_sum = info.checksum;
        }
    }

    DWORD i = 0u;
    while (i < file_length) {
        BYTE lo = (valid_pe && i >= csum_off && i < csum_off + 4u) ? 0u : base_address[i];
        BYTE hi = 0u;
        if (i + 1u < file_length) {
            hi = (valid_pe && (i + 1u) >= csum_off && (i + 1u) < csum_off + 4u)
               ? 0u : base_address[i + 1u];
        }
        sum += (DWORD)lo | ((DWORD)hi << 8);
        sum = (sum & 0xFFFFu) + (sum >> 16);
        i += 2u;
    }

    sum = (sum & 0xFFFFu) + (sum >> 16);
    if (check_sum) {
        *check_sum = sum + file_length;
    }

    if (!valid_pe) {
        g_last_error = ERROR_BAD_FORMAT;
        return NULL;
    }
    g_last_error = ERROR_SUCCESS;
    return base_address + info.nt_offset;
}

WASM_EXPORT
BOOL UpdatePeCheckSum(BYTE *base_address, DWORD file_length,
                      DWORD *out_old_sum, DWORD *out_new_sum) {
    DWORD old_sum = 0u;
    DWORD new_sum = 0u;
    const BYTE *nt = CheckSumMappedFile(base_address, file_length, &old_sum, &new_sum);
    if (!nt) return FALSE;

    DWORD csum_off = (DWORD)(nt - base_address) + NT_CHECKSUM_OFFSET;
    wr_u32(base_address + csum_off, new_sum);
    if (out_old_sum) *out_old_sum = old_sum;
    if (out_new_sum) *out_new_sum = new_sum;
    return TRUE;
}

WASM_EXPORT
DWORD MapFileAndCheckSumBytes(const BYTE *base_address, DWORD file_length,
                              DWORD *header_sum, DWORD *check_sum) {
    if (!base_address) return CHECKSUM_MAP_FAILURE;
    CheckSumMappedFile(base_address, file_length, header_sum, check_sum);
    return CHECKSUM_SUCCESS;
}

/* ---- Internal PE Export Directory parser ---- */

typedef struct ExportDirInfo {
    DWORD dir_rva;
    DWORD dir_size;
    DWORD base_ordinal;
    DWORD num_functions;
    DWORD num_names;
    DWORD addr_of_functions_rva;
    DWORD addr_of_names_rva;
    DWORD addr_of_ordinals_rva;
    DWORD dll_name_rva;
} ExportDirInfo;

static BOOL parse_export_dir(const BYTE *base, DWORD size, BYTE mapped_as_image,
                             PeInfo *pe_out, ExportDirInfo *exp_out) {
    if (!parse_pe_info(base, size, pe_out)) return FALSE;
    DWORD dir_rva = 0u, dir_size = 0u;
    if (!get_data_dir_internal(base, size, pe_out, IMAGE_DIRECTORY_ENTRY_EXPORT,
                               &dir_rva, &dir_size)) {
        return FALSE;
    }
    if (dir_size < IMAGE_SIZEOF_EXPORT_DIRECTORY) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    const BYTE *exp = rva_to_ptr_internal(base, size, pe_out, mapped_as_image,
                                          dir_rva, IMAGE_SIZEOF_EXPORT_DIRECTORY);
    if (!exp) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    exp_out->dir_rva = dir_rva;
    exp_out->dir_size = dir_size;
    exp_out->dll_name_rva = rd_u32(exp + 12u);
    exp_out->base_ordinal = rd_u32(exp + 16u);
    exp_out->num_functions = rd_u32(exp + 20u);
    exp_out->num_names = rd_u32(exp + 24u);
    exp_out->addr_of_functions_rva = rd_u32(exp + 28u);
    exp_out->addr_of_names_rva = rd_u32(exp + 32u);
    exp_out->addr_of_ordinals_rva = rd_u32(exp + 36u);
    return TRUE;
}

static BOOL read_pe_cstr(const BYTE *base, DWORD size, const PeInfo *pe,
                         BYTE mapped_as_image, DWORD rva, char *out_buf, DWORD out_cap) {
    if (!out_buf || out_cap == 0u) return FALSE;
    const BYTE *p = rva_to_ptr_internal(base, size, pe, mapped_as_image, rva, 1u);
    if (!p) return FALSE;
    DWORD max_avail = (DWORD)((base + size) - p);
    DWORD i = 0u;
    while (i + 1u < out_cap && i < max_avail) {
        BYTE c = p[i];
        out_buf[i] = (char)c;
        if (c == 0u) return TRUE;
        i++;
    }
    out_buf[i] = '\0';
    return (i < max_avail && p[i] == 0u);
}

static BOOL is_forwarder_rva(const ExportDirInfo *exp, DWORD func_rva) {
    DWORD end;
    if (add_overflow_u32(exp->dir_rva, exp->dir_size, &end)) return FALSE;
    return (func_rva >= exp->dir_rva && func_rva < end);
}

/* ---- Exported PE Export Directory helpers ---- */

WASM_EXPORT
DWORD DbgHelpGetExportCount(const BYTE *base, DWORD size, BYTE mapped_as_image) {
    PeInfo pe;
    ExportDirInfo exp;
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;
    return exp.num_functions;
}

WASM_EXPORT
DWORD DbgHelpGetExportNameCount(const BYTE *base, DWORD size, BYTE mapped_as_image) {
    PeInfo pe;
    ExportDirInfo exp;
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;
    return exp.num_names;
}

WASM_EXPORT
DWORD DbgHelpGetExportBase(const BYTE *base, DWORD size, BYTE mapped_as_image) {
    PeInfo pe;
    ExportDirInfo exp;
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;
    return exp.base_ordinal;
}

WASM_EXPORT
DWORD DbgHelpGetExportDllName(const BYTE *base, DWORD size, BYTE mapped_as_image,
                              char *out_buf, DWORD out_buf_size) {
    PeInfo pe;
    ExportDirInfo exp;
    if (!out_buf || out_buf_size == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    out_buf[0] = '\0';
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;
    if (!read_pe_cstr(base, size, &pe, mapped_as_image, exp.dll_name_rva, out_buf, out_buf_size)) {
        g_last_error = ERROR_BAD_FORMAT;
        return 0u;
    }
    return dh_strlen(out_buf);
}

WASM_EXPORT
DWORD DbgHelpFindExportByOrdinal(const BYTE *base, DWORD size, BYTE mapped_as_image,
                                 DWORD ordinal, DWORD *out_is_forwarder) {
    PeInfo pe;
    ExportDirInfo exp;
    if (out_is_forwarder) *out_is_forwarder = 0u;
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;
    if (ordinal < exp.base_ordinal) {
        g_last_error = ERROR_NOT_FOUND;
        return 0u;
    }
    DWORD idx = ordinal - exp.base_ordinal;
    if (idx >= exp.num_functions) {
        g_last_error = ERROR_NOT_FOUND;
        return 0u;
    }
    DWORD tbl_bytes = exp.num_functions * 4u;
    const BYTE *funcs = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_functions_rva, tbl_bytes);
    if (!funcs) {
        g_last_error = ERROR_BAD_FORMAT;
        return 0u;
    }
    DWORD rva = rd_u32(funcs + idx * 4u);
    if (rva == 0u) {
        g_last_error = ERROR_NOT_FOUND;
        return 0u;
    }
    if (out_is_forwarder) *out_is_forwarder = is_forwarder_rva(&exp, rva) ? 1u : 0u;
    g_last_error = ERROR_SUCCESS;
    return rva;
}

WASM_EXPORT
DWORD DbgHelpFindExportByName(const BYTE *base, DWORD size, BYTE mapped_as_image,
                              const char *name, DWORD *out_ordinal, DWORD *out_is_forwarder) {
    PeInfo pe;
    ExportDirInfo exp;
    if (out_ordinal) *out_ordinal = 0u;
    if (out_is_forwarder) *out_is_forwarder = 0u;
    if (!name || name[0] == '\0') {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return 0u;

    const BYTE *names = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_names_rva, exp.num_names * 4u);
    const BYTE *ords  = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_ordinals_rva, exp.num_names * 2u);
    const BYTE *funcs = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_functions_rva, exp.num_functions * 4u);
    if (!names || !ords || !funcs) {
        g_last_error = ERROR_BAD_FORMAT;
        return 0u;
    }

    char tmp[DH_MAX_SYM_NAME];
    for (DWORD i = 0u; i < exp.num_names; i++) {
        DWORD name_rva = rd_u32(names + i * 4u);
        if (!read_pe_cstr(base, size, &pe, mapped_as_image, name_rva, tmp, DH_MAX_SYM_NAME)) {
            continue;
        }
        if (dh_strcmp(tmp, name) == 0) {
            WORD ord_idx = rd_u16(ords + i * 2u);
            if ((DWORD)ord_idx >= exp.num_functions) {
                g_last_error = ERROR_BAD_FORMAT;
                return 0u;
            }
            DWORD func_rva = rd_u32(funcs + (DWORD)ord_idx * 4u);
            if (out_ordinal) *out_ordinal = exp.base_ordinal + (DWORD)ord_idx;
            if (out_is_forwarder) *out_is_forwarder = is_forwarder_rva(&exp, func_rva) ? 1u : 0u;
            g_last_error = ERROR_SUCCESS;
            return func_rva;
        }
    }

    g_last_error = ERROR_NOT_FOUND;
    return 0u;
}

WASM_EXPORT
BOOL DbgHelpGetExportNameByIndex(const BYTE *base, DWORD size, BYTE mapped_as_image,
                                 DWORD name_index, char *out_name, DWORD out_name_size,
                                 DWORD *out_ordinal, DWORD *out_rva, DWORD *out_is_forwarder) {
    PeInfo pe;
    ExportDirInfo exp;
    if (out_name && out_name_size > 0u) out_name[0] = '\0';
    if (out_ordinal) *out_ordinal = 0u;
    if (out_rva) *out_rva = 0u;
    if (out_is_forwarder) *out_is_forwarder = 0u;

    if (!parse_export_dir(base, size, mapped_as_image, &pe, &exp)) return FALSE;
    if (name_index >= exp.num_names) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }

    const BYTE *names = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_names_rva, exp.num_names * 4u);
    const BYTE *ords  = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_ordinals_rva, exp.num_names * 2u);
    const BYTE *funcs = rva_to_ptr_internal(base, size, &pe, mapped_as_image,
                                            exp.addr_of_functions_rva, exp.num_functions * 4u);
    if (!names || !ords || !funcs) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }

    DWORD name_rva = rd_u32(names + name_index * 4u);
    WORD ord_idx = rd_u16(ords + name_index * 2u);
    if ((DWORD)ord_idx >= exp.num_functions) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    DWORD func_rva = rd_u32(funcs + (DWORD)ord_idx * 4u);

    if (out_name && out_name_size > 0u) {
        if (!read_pe_cstr(base, size, &pe, mapped_as_image, name_rva, out_name, out_name_size)) {
            g_last_error = ERROR_BAD_FORMAT;
            return FALSE;
        }
    }
    if (out_ordinal) *out_ordinal = exp.base_ordinal + (DWORD)ord_idx;
    if (out_rva) *out_rva = func_rva;
    if (out_is_forwarder) *out_is_forwarder = is_forwarder_rva(&exp, func_rva) ? 1u : 0u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
DWORD DbgHelpFindExportForwarder(const BYTE *base, DWORD size, BYTE mapped_as_image,
                                 const char *name, char *out_forwarder, DWORD out_forwarder_size) {
    DWORD is_fwd = 0u;
    DWORD rva;
    PeInfo pe;
    if (!out_forwarder || out_forwarder_size == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    out_forwarder[0] = '\0';
    rva = DbgHelpFindExportByName(base, size, mapped_as_image, name, NULL, &is_fwd);
    if (rva == 0u || !is_fwd) {
        g_last_error = ERROR_NOT_FOUND;
        return 0u;
    }
    if (!parse_pe_info(base, size, &pe)) return 0u;
    if (!read_pe_cstr(base, size, &pe, mapped_as_image, rva, out_forwarder, out_forwarder_size)) {
        g_last_error = ERROR_BAD_FORMAT;
        return 0u;
    }
    return dh_strlen(out_forwarder);
}

/* ---- Exported MiniDump header & stream directory pack/parse/validate ---- */

WASM_EXPORT
DWORD MiniDumpHeaderSize(void) {
    return MINIDUMP_HEADER_SIZE;
}

WASM_EXPORT
DWORD MiniDumpDirectoryEntrySize(void) {
    return MINIDUMP_DIRECTORY_SIZE;
}

WASM_EXPORT
DWORD MiniDumpPackHeader(BYTE *out_buf, DWORD out_buf_size,
                         WORD version, WORD impl_version,
                         DWORD num_streams, DWORD stream_dir_rva,
                         DWORD checksum, DWORD time_date_stamp,
                         DWORD64 flags) {
    if (!out_buf || out_buf_size < MINIDUMP_HEADER_SIZE) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    DWORD ver32 = (DWORD)version | ((DWORD)impl_version << 16);
    wr_u32(out_buf + 0u,  MINIDUMP_SIGNATURE);
    wr_u32(out_buf + 4u,  ver32);
    wr_u32(out_buf + 8u,  num_streams);
    wr_u32(out_buf + 12u, stream_dir_rva);
    wr_u32(out_buf + 16u, checksum);
    wr_u32(out_buf + 20u, time_date_stamp);
    wr_u64(out_buf + 24u, flags);
    g_last_error = ERROR_SUCCESS;
    return MINIDUMP_HEADER_SIZE;
}

WASM_EXPORT
BOOL MiniDumpParseHeader(const BYTE *buf, DWORD buf_size,
                         DWORD *out_signature, DWORD *out_version,
                         DWORD *out_num_streams, DWORD *out_stream_dir_rva,
                         DWORD *out_checksum, DWORD *out_time_date_stamp,
                         DWORD64 *out_flags) {
    if (!buf || buf_size < MINIDUMP_HEADER_SIZE) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    DWORD sig = rd_u32(buf + 0u);
    if (sig != MINIDUMP_SIGNATURE) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (out_signature)       *out_signature = sig;
    if (out_version)         *out_version = rd_u32(buf + 4u);
    if (out_num_streams)     *out_num_streams = rd_u32(buf + 8u);
    if (out_stream_dir_rva)  *out_stream_dir_rva = rd_u32(buf + 12u);
    if (out_checksum)        *out_checksum = rd_u32(buf + 16u);
    if (out_time_date_stamp) *out_time_date_stamp = rd_u32(buf + 20u);
    if (out_flags)           *out_flags = rd_u64(buf + 24u);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL MiniDumpValidate(const BYTE *buf, DWORD buf_size) {
    DWORD sig = 0u, ver = 0u, num_streams = 0u, dir_rva = 0u;
    DWORD dir_bytes;
    DWORD dir_end;

    if (!MiniDumpParseHeader(buf, buf_size, &sig, &ver, &num_streams, &dir_rva,
                             NULL, NULL, NULL)) {
        return FALSE;
    }
    if ((ver & 0xFFFFu) != MINIDUMP_VERSION) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    if (num_streams > (0xFFFFFFFFu / MINIDUMP_DIRECTORY_SIZE)) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    dir_bytes = num_streams * MINIDUMP_DIRECTORY_SIZE;
    if (num_streams > 0u) {
        if (dir_rva < MINIDUMP_HEADER_SIZE) {
            g_last_error = ERROR_BAD_FORMAT;
            return FALSE;
        }
        if (add_overflow_u32(dir_rva, dir_bytes, &dir_end) || dir_end > buf_size) {
            g_last_error = ERROR_BAD_FORMAT;
            return FALSE;
        }
    }

    for (DWORD i = 0u; i < num_streams; i++) {
        const BYTE *ent = buf + dir_rva + i * MINIDUMP_DIRECTORY_SIZE;
        DWORD stream_type = rd_u32(ent + 0u);
        DWORD data_size   = rd_u32(ent + 4u);
        DWORD data_rva    = rd_u32(ent + 8u);
        DWORD end;
        if (stream_type == MINIDUMP_UNUSED_STREAM && data_size == 0u) {
            continue;
        }
        if (data_size > 0u) {
            if (add_overflow_u32(data_rva, data_size, &end) || end > buf_size) {
                g_last_error = ERROR_BAD_FORMAT;
                return FALSE;
            }
        }
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL MiniDumpPackStreamDirectoryEntry(BYTE *out_buf, DWORD out_buf_size,
                                      DWORD index, DWORD stream_dir_rva,
                                      DWORD stream_type, DWORD data_size, DWORD data_rva) {
    if (!out_buf) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD off, end;
    if (index > (0xFFFFFFFFu / MINIDUMP_DIRECTORY_SIZE)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (add_overflow_u32(stream_dir_rva, index * MINIDUMP_DIRECTORY_SIZE, &off) ||
        add_overflow_u32(off, MINIDUMP_DIRECTORY_SIZE, &end) ||
        end > out_buf_size) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    wr_u32(out_buf + off + 0u, stream_type);
    wr_u32(out_buf + off + 4u, data_size);
    wr_u32(out_buf + off + 8u, data_rva);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL MiniDumpGetStreamEntry(const BYTE *buf, DWORD buf_size, DWORD index,
                            DWORD *out_stream_type, DWORD *out_data_size, DWORD *out_data_rva) {
    DWORD num_streams = 0u, dir_rva = 0u;
    if (!MiniDumpParseHeader(buf, buf_size, NULL, NULL, &num_streams, &dir_rva,
                             NULL, NULL, NULL)) {
        return FALSE;
    }
    if (index >= num_streams) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }
    DWORD off, end;
    if (add_overflow_u32(dir_rva, index * MINIDUMP_DIRECTORY_SIZE, &off) ||
        add_overflow_u32(off, MINIDUMP_DIRECTORY_SIZE, &end) ||
        end > buf_size) {
        g_last_error = ERROR_BAD_FORMAT;
        return FALSE;
    }
    const BYTE *ent = buf + off;
    if (out_stream_type) *out_stream_type = rd_u32(ent + 0u);
    if (out_data_size)   *out_data_size = rd_u32(ent + 4u);
    if (out_data_rva)    *out_data_rva = rd_u32(ent + 8u);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL MiniDumpReadDumpStream(const BYTE *dump_buf, DWORD dump_size,
                            DWORD stream_type,
                            const BYTE **out_stream_ptr, DWORD *out_stream_size) {
    DWORD num_streams = 0u, dir_rva = 0u;
    if (out_stream_ptr) *out_stream_ptr = NULL;
    if (out_stream_size) *out_stream_size = 0u;

    if (!MiniDumpParseHeader(dump_buf, dump_size, NULL, NULL, &num_streams, &dir_rva,
                             NULL, NULL, NULL)) {
        return FALSE;
    }
    for (DWORD i = 0u; i < num_streams; i++) {
        DWORD st = 0u, dsz = 0u, drva = 0u;
        if (!MiniDumpGetStreamEntry(dump_buf, dump_size, i, &st, &dsz, &drva)) {
            return FALSE;
        }
        if (st == stream_type) {
            DWORD end;
            if (dsz > 0u && (add_overflow_u32(drva, dsz, &end) || end > dump_size)) {
                g_last_error = ERROR_BAD_FORMAT;
                return FALSE;
            }
            if (out_stream_ptr) *out_stream_ptr = (dsz > 0u) ? (dump_buf + drva) : NULL;
            if (out_stream_size) *out_stream_size = dsz;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT
DWORD MiniDumpBuildMinimal(BYTE *out_buf, DWORD out_buf_size,
                           DWORD time_date_stamp, DWORD64 flags,
                           const DWORD *stream_types, const DWORD *stream_sizes,
                           const BYTE *stream_payloads, DWORD stream_count) {
    if (!out_buf) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (stream_count > 0u && (!stream_types || !stream_sizes)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (stream_count > (0xFFFFFFFFu / MINIDUMP_DIRECTORY_SIZE)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    DWORD dir_rva = MINIDUMP_HEADER_SIZE;
    DWORD payload_cursor = dir_rva;
    DWORD dir_bytes = stream_count * MINIDUMP_DIRECTORY_SIZE;
    if (add_overflow_u32(dir_rva, dir_bytes, &payload_cursor)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    DWORD total_size = payload_cursor;
    for (DWORD i = 0u; i < stream_count; i++) {
        if (add_overflow_u32(total_size, stream_sizes[i], &total_size)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0u;
        }
    }
    if (total_size > out_buf_size) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    MiniDumpPackHeader(out_buf, out_buf_size, MINIDUMP_VERSION, 0u,
                       stream_count, dir_rva, 0u, time_date_stamp, flags);

    DWORD src_off = 0u;
    for (DWORD i = 0u; i < stream_count; i++) {
        DWORD sz = stream_sizes[i];
        DWORD data_rva = (sz > 0u) ? payload_cursor : 0u;
        MiniDumpPackStreamDirectoryEntry(out_buf, out_buf_size, i, dir_rva,
                                         stream_types[i], sz, data_rva);
        if (sz > 0u && stream_payloads) {
            dh_memcpy(out_buf + payload_cursor, stream_payloads + src_off, sz);
            payload_cursor += sz;
            src_off += sz;
        }
    }

    g_last_error = ERROR_SUCCESS;
    return total_size;
}

/* ---- Exported static symbol table pool & closest-address lookup ---- */

static INT sym_name_cmp(const char *a, const char *b) {
    if (g_sym_options & SYMOPT_CASE_INSENSITIVE) {
        return dh_stricmp(a, b);
    }
    return dh_strcmp(a, b);
}

WASM_EXPORT
BOOL SymInitialize(DWORD hProcess, const char *user_search_path, BYTE fInvadeProcess) {
    (void)user_search_path;
    (void)fInvadeProcess;
    g_sym_initialized = TRUE;
    g_sym_process = hProcess;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SymCleanup(DWORD hProcess) {
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (g_modules[i].used && g_modules[i].hProcess == hProcess) {
            dh_memset((BYTE *)&g_modules[i], 0, (DWORD)sizeof(DhModule));
        }
    }
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (g_symbols[i].used && g_symbols[i].hProcess == hProcess) {
            dh_memset((BYTE *)&g_symbols[i], 0, (DWORD)sizeof(DhSymbol));
        }
    }
    if (g_sym_process == hProcess) {
        g_sym_initialized = FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
DWORD64 SymLoadModuleEx(DWORD hProcess, const char *image_name, const char *module_name,
                        DWORD64 base_of_dll, DWORD dll_size) {
    const char *use_name = (module_name && module_name[0] != '\0') ? module_name : image_name;
    if (base_of_dll == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (g_modules[i].used && g_modules[i].hProcess == hProcess &&
            g_modules[i].base == base_of_dll) {
            g_last_error = ERROR_ALREADY_EXISTS;
            return 0u;
        }
    }
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (!g_modules[i].used) {
            g_modules[i].used = TRUE;
            g_modules[i].hProcess = hProcess;
            g_modules[i].base = base_of_dll;
            g_modules[i].size = dll_size;
            dh_strcopy(g_modules[i].name, DH_MAX_MOD_NAME, use_name ? use_name : "");
            g_last_error = ERROR_SUCCESS;
            return base_of_dll;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT
BOOL SymUnloadModule64(DWORD hProcess, DWORD64 base_of_dll) {
    BOOL found = FALSE;
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (g_modules[i].used && g_modules[i].hProcess == hProcess &&
            g_modules[i].base == base_of_dll) {
            dh_memset((BYTE *)&g_modules[i], 0, (DWORD)sizeof(DhModule));
            found = TRUE;
            break;
        }
    }
    if (!found) {
        g_last_error = ERROR_MOD_NOT_FOUND;
        return FALSE;
    }
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (g_symbols[i].used && g_symbols[i].hProcess == hProcess &&
            g_symbols[i].mod_base == base_of_dll) {
            dh_memset((BYTE *)&g_symbols[i], 0, (DWORD)sizeof(DhSymbol));
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
DWORD64 SymGetModuleBase64(DWORD hProcess, DWORD64 qw_addr) {
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (g_modules[i].used && g_modules[i].hProcess == hProcess) {
            DWORD64 start = g_modules[i].base;
            DWORD64 end = start + (DWORD64)g_modules[i].size;
            if (g_modules[i].size == 0u) {
                if (qw_addr == start) return start;
            } else if (qw_addr >= start && qw_addr < end) {
                return start;
            }
        }
    }
    g_last_error = ERROR_MOD_NOT_FOUND;
    return 0u;
}

WASM_EXPORT
BOOL SymAddSymbol(DWORD hProcess, DWORD64 base_of_dll, const char *name,
                  DWORD64 address, DWORD size, DWORD flags) {
    if (!name || name[0] == '\0') {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (!g_symbols[i].used) {
            g_symbols[i].used = TRUE;
            g_symbols[i].hProcess = hProcess;
            g_symbols[i].mod_base = base_of_dll;
            g_symbols[i].addr = address;
            g_symbols[i].size = size;
            g_symbols[i].flags = flags;
            dh_strcopy(g_symbols[i].name, DH_MAX_SYM_NAME, name);
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT
BOOL SymDeleteSymbol(DWORD hProcess, DWORD64 base_of_dll, const char *name,
                     DWORD64 address, DWORD flags) {
    (void)flags;
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (!g_symbols[i].used || g_symbols[i].hProcess != hProcess) continue;
        if (base_of_dll != 0u && g_symbols[i].mod_base != base_of_dll) continue;
        BOOL match = FALSE;
        if (name && name[0] != '\0' && sym_name_cmp(g_symbols[i].name, name) == 0) {
            match = TRUE;
        } else if (address != 0u && g_symbols[i].addr == address) {
            match = TRUE;
        }
        if (match) {
            dh_memset((BYTE *)&g_symbols[i], 0, (DWORD)sizeof(DhSymbol));
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT
BOOL SymFromAddr(DWORD hProcess, DWORD64 address,
                 DWORD64 *out_displacement, DWORD64 *out_sym_addr,
                 DWORD *out_sym_size, DWORD *out_sym_flags,
                 char *out_name, DWORD out_name_size) {
    INT best_idx = -1;
    DWORD64 best_disp = 0xFFFFFFFFFFFFFFFFull;
    DWORD64 mod_base = SymGetModuleBase64(hProcess, address);

    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (!g_symbols[i].used || g_symbols[i].hProcess != hProcess) continue;
        if (mod_base != 0u && g_symbols[i].mod_base != mod_base) continue;
        if (g_symbols[i].addr <= address) {
            DWORD64 disp = address - g_symbols[i].addr;
            if (best_idx < 0 || disp < best_disp) {
                best_idx = (INT)i;
                best_disp = disp;
            }
        }
    }

    if (best_idx < 0) {
        g_last_error = ERROR_NOT_FOUND;
        return FALSE;
    }

    const DhSymbol *s = &g_symbols[best_idx];
    if (out_displacement) *out_displacement = best_disp;
    if (out_sym_addr)     *out_sym_addr = s->addr;
    if (out_sym_size)     *out_sym_size = s->size;
    if (out_sym_flags)    *out_sym_flags = s->flags;
    if (out_name && out_name_size > 0u) {
        dh_strcopy(out_name, out_name_size, s->name);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT
BOOL SymFromName(DWORD hProcess, const char *name,
                 DWORD64 *out_sym_addr, DWORD *out_sym_size,
                 DWORD *out_sym_flags, DWORD64 *out_mod_base) {
    if (!name || name[0] == '\0') {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (g_symbols[i].used && g_symbols[i].hProcess == hProcess &&
            sym_name_cmp(g_symbols[i].name, name) == 0) {
            const DhSymbol *s = &g_symbols[i];
            if (out_sym_addr)  *out_sym_addr = s->addr;
            if (out_sym_size)  *out_sym_size = s->size;
            if (out_sym_flags) *out_sym_flags = s->flags;
            if (out_mod_base)  *out_mod_base = s->mod_base;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_last_error = ERROR_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT
DWORD SymGetModuleCount(DWORD hProcess) {
    DWORD n = 0u;
    for (DWORD i = 0u; i < DH_MAX_MODULES; i++) {
        if (g_modules[i].used && g_modules[i].hProcess == hProcess) n++;
    }
    return n;
}

WASM_EXPORT
DWORD SymGetSymbolCount(DWORD hProcess) {
    DWORD n = 0u;
    for (DWORD i = 0u; i < DH_MAX_SYMBOLS; i++) {
        if (g_symbols[i].used && g_symbols[i].hProcess == hProcess) n++;
    }
    return n;
}

WASM_EXPORT
DWORD SymLoadExportsFromPe(DWORD hProcess, const BYTE *pe_base, DWORD pe_size,
                           BYTE mapped_as_image, DWORD64 load_base, const char *module_name) {
    PeInfo pe;
    ExportDirInfo exp;
    char dll_name[DH_MAX_MOD_NAME];
    char sym_name[DH_MAX_SYM_NAME];

    if (!parse_export_dir(pe_base, pe_size, mapped_as_image, &pe, &exp)) {
        return 0u;
    }
    if (load_base == 0u) load_base = pe.image_base;

    if (!module_name || module_name[0] == '\0') {
        if (!read_pe_cstr(pe_base, pe_size, &pe, mapped_as_image,
                          exp.dll_name_rva, dll_name, DH_MAX_MOD_NAME)) {
            dh_strcopy(dll_name, DH_MAX_MOD_NAME, "module.dll");
        }
        module_name = dll_name;
    }

    SymLoadModuleEx(hProcess, module_name, module_name, load_base, pe.size_of_image);

    DWORD loaded = 0u;
    for (DWORD i = 0u; i < exp.num_names; i++) {
        DWORD ord = 0u, rva = 0u, is_fwd = 0u;
        if (!DbgHelpGetExportNameByIndex(pe_base, pe_size, mapped_as_image, i,
                                         sym_name, DH_MAX_SYM_NAME, &ord, &rva, &is_fwd)) {
            continue;
        }
        if (is_fwd || rva == 0u) continue;
        if (SymAddSymbol(hProcess, load_base, sym_name, load_base + (DWORD64)rva, 0u, 0u)) {
            loaded++;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return loaded;
}
