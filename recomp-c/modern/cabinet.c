/*
 * Modern Windows cabinet.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Microsoft Cabinet File Format specification (MS-CAB):
 *       CFHEADER ("MSCF" 0x4643534D signature, flags, reserve sizes,
 *       prev/next cabinet & disk strings), CFFOLDER (coffCabStart, cCFData,
 *       typeCompress / tcomp masks), CFFILE (cbFile, uoffFolderStart,
 *       iFolder including continued-folder sentinel values, DOS date/time,
 *       attribs, szName), CFDATA (csum, cbData, cbUncomp, reserve, abData),
 *       CSUMCompute checksum algorithm, MSZIP "CK" (0x4B43) block framing.
 *   - RFC 1951 (DEFLATE):
 *       Uncompressed stored-block header (BFINAL, BTYPE=00, LEN, NLEN) used
 *       inside MSZIP framed blocks.
 *   - Windows SDK contracts:
 *       fdi.h   (FDIERROR_*, tcomp*, FDICABINETINFO, FDICreate, FDIDestroy,
 *                FDIIsCabinet, FDICopy metadata/extraction semantics)
 *       fci.h   (tcomp* compression type and window/level masks)
 *       winerror.h (base Win32 error definitions)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/gdiplus_comdlg_usp/comdlg_version_archive.rs
 *         (MSCF_SIGNATURE, CAB_FLAG_*, CAB_COMPRESS_*, cab_checksum,
 *          parse_mscf_cabinet, build_uncompressed_cab,
 *          Lz32CabinetHost::FDICreate/FDIIsCabinet/FDICopy/FDIDestroy)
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
typedef int32_t  INT;
typedef uint32_t UINT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- MS-CAB format constants ---- */

#define MSCF_SIGNATURE                  0x4643534Du /* "MSCF" little-endian */
#define MSZIP_SIGNATURE                 0x4B43u     /* "CK" little-endian */

#define CFHEADER_SIZE                   36u
#define CFRESERVE_HEADER_SIZE           4u
#define CFFOLDER_SIZE                   8u
#define CFFILE_FIXED_SIZE               16u
#define CFDATA_FIXED_SIZE               8u
#define CAB_MAX_BLOCK_SIZE              32768u

#define CAB_FLAG_PREV_CABINET           0x0001u
#define CAB_FLAG_NEXT_CABINET           0x0002u
#define CAB_FLAG_RESERVE_PRESENT        0x0004u

/* tcomp compression type & parameter masks (fdi.h / fci.h) */
#define TCOMP_TYPE_MASK                 0x000Fu
#define TCOMP_TYPE_NONE                 0x0000u
#define TCOMP_TYPE_MSZIP                0x0001u
#define TCOMP_TYPE_QUANTUM              0x0002u
#define TCOMP_TYPE_LZX                  0x0003u
#define TCOMP_QUANTUM_LEVEL_MASK        0x00F0u
#define TCOMP_QUANTUM_LEVEL_SHIFT       4u
#define TCOMP_QUANTUM_MEM_MASK          0x1F00u
#define TCOMP_QUANTUM_MEM_SHIFT         8u
#define TCOMP_LZX_WINDOW_MASK           0x1F00u
#define TCOMP_LZX_WINDOW_SHIFT          8u

/* Special CFFILE iFolder values (MS-CAB 2.2.4) */
#define IFOLDER_CONTINUED_FROM_PREV     0xFFFDu
#define IFOLDER_CONTINUED_TO_NEXT       0xFFFEu
#define IFOLDER_CONTINUED_PREV_AND_NEXT 0xFFFFu

/* CFFILE attribs bits (MS-CAB 2.2.4) */
#define CAB_ATTR_RDONLY                 0x0001u
#define CAB_ATTR_HIDDEN                 0x0002u
#define CAB_ATTR_SYSTEM                 0x0004u
#define CAB_ATTR_ARCH                   0x0020u
#define CAB_ATTR_EXEC                   0x0040u
#define CAB_ATTR_NAME_IS_UTF            0x0080u

/* FDI error codes (fdi.h FDIERROR enum) */
#define FDIERROR_NONE                   0u
#define FDIERROR_CABINET_NOT_FOUND      1u
#define FDIERROR_NOT_A_CABINET          2u
#define FDIERROR_UNKNOWN_CABINET_VERSION 3u
#define FDIERROR_CORRUPT_CABINET        4u
#define FDIERROR_ALLOC_FAIL             5u
#define FDIERROR_BAD_COMPR_TYPE         6u
#define FDIERROR_MDI_FAIL               7u
#define FDIERROR_TARGET_FILE            8u
#define FDIERROR_RESERVE_MISMATCH       9u
#define FDIERROR_WRONG_CABINET          10u
#define FDIERROR_USER_ABORT             11u
#define FDIERROR_EOF                    12u

/* Static pool capacities */
#define CAB_MAX_FDI_CONTEXTS            16u
#define CAB_MAX_FOLDERS                 64u
#define CAB_MAX_FILES                   256u
#define CAB_MAX_NAME_LEN                256u
#define CAB_SCRATCH_SIZE                131072u /* 128 KiB */

/* ---- Internal structures ---- */

typedef struct {
    DWORD coff_cab_start;
    WORD  c_cfdata;
    WORD  type_compress;
} CabFolderRecord;

typedef struct {
    DWORD cb_file;
    DWORD uoff_folder_start;
    WORD  i_folder;
    WORD  date;
    WORD  time;
    WORD  attribs;
    WORD  name_len;
    BYTE  name[CAB_MAX_NAME_LEN];
} CabFileRecord;

typedef struct {
    BOOL  in_use;
    DWORD handle;
    DWORD last_error;
    DWORD erf_type;

    BOOL  cab_loaded;
    DWORD cb_cabinet;
    DWORD coff_files;
    BYTE  version_major;
    BYTE  version_minor;
    WORD  c_folders;
    WORD  c_files;
    WORD  flags;
    WORD  set_id;
    WORD  i_cabinet;

    DWORD cb_cfheader_reserve;
    DWORD cb_cffolder_reserve;
    DWORD cb_cfdata_reserve;

    BYTE  prev_cab[CAB_MAX_NAME_LEN];
    BYTE  prev_disk[CAB_MAX_NAME_LEN];
    BYTE  next_cab[CAB_MAX_NAME_LEN];
    BYTE  next_disk[CAB_MAX_NAME_LEN];
    WORD  prev_cab_len;
    WORD  prev_disk_len;
    WORD  next_cab_len;
    WORD  next_disk_len;

    DWORD folder_count;
    DWORD file_count;
    CabFolderRecord folders[CAB_MAX_FOLDERS];
    CabFileRecord   files[CAB_MAX_FILES];
} CabFdiContext;

static CabFdiContext g_fdi_pool[CAB_MAX_FDI_CONTEXTS];
static CabFdiContext g_probe_ctx;
static DWORD g_next_fdi_handle = 1u;
static BYTE  g_decomp_block[CAB_MAX_BLOCK_SIZE];
static BYTE  g_scratch[CAB_SCRATCH_SIZE];

/* ---- Freestanding memory/string helpers ---- */

static void cab_memzero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void cab_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static BYTE cab_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static WORD cab_read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static DWORD cab_read_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

static void cab_write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void cab_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static BOOL cab_read_cstr(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *io_pos,
    BYTE *out,
    DWORD out_cap,
    WORD *out_len
) {
    DWORD pos = *io_pos;
    DWORD start = pos;
    DWORD copy_len = 0;
    while (pos < buf_len && buf[pos] != 0) {
        pos++;
    }
    if (pos >= buf_len) {
        return FALSE;
    }
    copy_len = pos - start;
    if (out != NULL && out_cap > 0) {
        DWORD n = (copy_len < out_cap - 1u) ? copy_len : (out_cap - 1u);
        if (n > 0) {
            cab_memcpy(out, buf + start, n);
        }
        out[n] = 0;
        if (out_len != NULL) {
            *out_len = (WORD)n;
        }
    } else if (out_len != NULL) {
        *out_len = 0;
    }
    *io_pos = pos + 1u;
    return TRUE;
}

static DWORD cab_copy_out_str(const BYTE *src, WORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD n;
    if (dst == NULL || dst_cap == 0) {
        return (DWORD)src_len;
    }
    n = ((DWORD)src_len < dst_cap - 1u) ? (DWORD)src_len : (dst_cap - 1u);
    if (n > 0) {
        cab_memcpy(dst, src, n);
    }
    dst[n] = 0;
    return (DWORD)src_len;
}

static CabFdiContext *cab_find_ctx(DWORD hfdi) {
    DWORD i;
    if (hfdi == 0) {
        return NULL;
    }
    for (i = 0; i < CAB_MAX_FDI_CONTEXTS; i++) {
        if (g_fdi_pool[i].in_use && g_fdi_pool[i].handle == hfdi) {
            return &g_fdi_pool[i];
        }
    }
    return NULL;
}

static void cab_clear_parsed(CabFdiContext *ctx) {
    ctx->cab_loaded = FALSE;
    ctx->cb_cabinet = 0;
    ctx->coff_files = 0;
    ctx->version_major = 0;
    ctx->version_minor = 0;
    ctx->c_folders = 0;
    ctx->c_files = 0;
    ctx->flags = 0;
    ctx->set_id = 0;
    ctx->i_cabinet = 0;
    ctx->cb_cfheader_reserve = 0;
    ctx->cb_cffolder_reserve = 0;
    ctx->cb_cfdata_reserve = 0;
    ctx->prev_cab_len = 0;
    ctx->prev_disk_len = 0;
    ctx->next_cab_len = 0;
    ctx->next_disk_len = 0;
    ctx->prev_cab[0] = 0;
    ctx->prev_disk[0] = 0;
    ctx->next_cab[0] = 0;
    ctx->next_disk[0] = 0;
    ctx->folder_count = 0;
    ctx->file_count = 0;
}

static void cab_pack_info_24(const CabFdiContext *ctx, BYTE *out_24) {
    /*
     * Packed 24-byte FDICABINETINFO layout:
     *   0..3   cbCabinet      (u32)
     *   4..5   cFolders       (u16)
     *   6..7   cFiles         (u16)
     *   8..9   setID          (u16)
     *   10..11 iCabinet       (u16)
     *   12..13 fReserve       (u16)
     *   14..15 hasprev        (u16)
     *   16..17 hasnext        (u16)
     *   18     versionMajor   (u8)
     *   19     versionMinor   (u8)
     *   20..21 flags          (u16)
     *   22..23 reserved       (u16)
     */
    cab_write_u32_le(out_24 + 0, ctx->cb_cabinet);
    cab_write_u16_le(out_24 + 4, ctx->c_folders);
    cab_write_u16_le(out_24 + 6, ctx->c_files);
    cab_write_u16_le(out_24 + 8, ctx->set_id);
    cab_write_u16_le(out_24 + 10, ctx->i_cabinet);
    cab_write_u16_le(out_24 + 12, (WORD)((ctx->flags & CAB_FLAG_RESERVE_PRESENT) ? 1u : 0u));
    cab_write_u16_le(out_24 + 14, (WORD)((ctx->flags & CAB_FLAG_PREV_CABINET) ? 1u : 0u));
    cab_write_u16_le(out_24 + 16, (WORD)((ctx->flags & CAB_FLAG_NEXT_CABINET) ? 1u : 0u));
    out_24[18] = ctx->version_major;
    out_24[19] = ctx->version_minor;
    cab_write_u16_le(out_24 + 20, ctx->flags);
    cab_write_u16_le(out_24 + 22, 0u);
}

/* ---- Core MS-CAB checksum (CSUMCompute) ---- */

WASM_EXPORT
DWORD cab_csum_compute(const BYTE *data, DWORD len, DWORD seed) {
    DWORD csum = seed;
    DWORD i = 0;
    DWORD rem;
    DWORD tail = 0;

    if (data == NULL) {
        return seed;
    }

    while (i + 4u <= len) {
        csum ^= cab_read_u32_le(data + i);
        i += 4u;
    }

    rem = len - i;
    if (rem == 3u) {
        tail = ((DWORD)data[i] << 16) | ((DWORD)data[i + 1u] << 8) | (DWORD)data[i + 2u];
    } else if (rem == 2u) {
        tail = ((DWORD)data[i] << 8) | (DWORD)data[i + 1u];
    } else if (rem == 1u) {
        tail = (DWORD)data[i];
    }

    return csum ^ tail;
}

WASM_EXPORT
BOOL cab_verify_cfdata_checksum(
    const BYTE *cfdata_block,
    DWORD avail_len,
    DWORD cb_cfdata_reserve
) {
    DWORD csum;
    DWORD cb_data;
    DWORD payload_off;
    DWORD computed;

    if (cfdata_block == NULL || avail_len < CFDATA_FIXED_SIZE) {
        return FALSE;
    }
    if (cb_cfdata_reserve > avail_len - CFDATA_FIXED_SIZE) {
        return FALSE;
    }
    csum = cab_read_u32_le(cfdata_block);
    cb_data = (DWORD)cab_read_u16_le(cfdata_block + 4u);
    payload_off = CFDATA_FIXED_SIZE + cb_cfdata_reserve;
    if (cb_data > avail_len - payload_off) {
        return FALSE;
    }
    if (csum == 0u) {
        return TRUE;
    }
    computed = cab_csum_compute(cfdata_block + 4u, 4u,
               cab_csum_compute(cfdata_block + payload_off, cb_data, 0u));
    return (computed == csum) ? TRUE : FALSE;
}

/* ---- Pool & scratch buffer accessors ---- */

WASM_EXPORT
void cab_reset_all(void) {
    cab_memzero((BYTE *)g_fdi_pool, (DWORD)sizeof(g_fdi_pool));
    g_next_fdi_handle = 1u;
}

WASM_EXPORT
BYTE *cab_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
DWORD cab_get_scratch_size(void) {
    return CAB_SCRATCH_SIZE;
}

WASM_EXPORT
DWORD cab_get_last_error(DWORD hfdi) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL) {
        return FDIERROR_USER_ABORT;
    }
    return ctx->last_error;
}

/* ---- Compression type (tcomp) helpers ---- */

WASM_EXPORT
WORD cab_tcomp_type(WORD tcomp) {
    return (WORD)(tcomp & TCOMP_TYPE_MASK);
}

WASM_EXPORT
WORD cab_tcomp_quantum_level(WORD tcomp) {
    return (WORD)((tcomp & TCOMP_QUANTUM_LEVEL_MASK) >> TCOMP_QUANTUM_LEVEL_SHIFT);
}

WASM_EXPORT
WORD cab_tcomp_quantum_mem(WORD tcomp) {
    return (WORD)((tcomp & TCOMP_QUANTUM_MEM_MASK) >> TCOMP_QUANTUM_MEM_SHIFT);
}

WASM_EXPORT
WORD cab_tcomp_lzx_window(WORD tcomp) {
    return (WORD)((tcomp & TCOMP_LZX_WINDOW_MASK) >> TCOMP_LZX_WINDOW_SHIFT);
}

WASM_EXPORT
BOOL cab_is_valid_tcomp(WORD tcomp) {
    WORD ctype = (WORD)(tcomp & TCOMP_TYPE_MASK);
    if (ctype == TCOMP_TYPE_NONE || ctype == TCOMP_TYPE_MSZIP) {
        return TRUE;
    }
    if (ctype == TCOMP_TYPE_QUANTUM) {
        WORD level = cab_tcomp_quantum_level(tcomp);
        WORD mem = cab_tcomp_quantum_mem(tcomp);
        return (level >= 1u && level <= 7u && mem >= 10u && mem <= 21u) ? TRUE : FALSE;
    }
    if (ctype == TCOMP_TYPE_LZX) {
        WORD win = cab_tcomp_lzx_window(tcomp);
        return (win >= 15u && win <= 21u) ? TRUE : FALSE;
    }
    return FALSE;
}

/* ---- DOS date/time helpers (MS-CAB 2.2.4) ---- */

WASM_EXPORT
BOOL cab_decode_dos_date(WORD date, WORD *out_year, BYTE *out_month, BYTE *out_day) {
    WORD year = (WORD)(((date >> 9) & 0x7Fu) + 1980u);
    BYTE month = (BYTE)((date >> 5) & 0x0Fu);
    BYTE day = (BYTE)(date & 0x1Fu);
    if (out_year != NULL) {
        *out_year = year;
    }
    if (out_month != NULL) {
        *out_month = month;
    }
    if (out_day != NULL) {
        *out_day = day;
    }
    return (month >= 1u && month <= 12u && day >= 1u && day <= 31u) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL cab_decode_dos_time(WORD time, BYTE *out_hour, BYTE *out_minute, BYTE *out_second) {
    BYTE hour = (BYTE)((time >> 11) & 0x1Fu);
    BYTE minute = (BYTE)((time >> 5) & 0x3Fu);
    BYTE second = (BYTE)((time & 0x1Fu) * 2u);
    if (out_hour != NULL) {
        *out_hour = hour;
    }
    if (out_minute != NULL) {
        *out_minute = minute;
    }
    if (out_second != NULL) {
        *out_second = second;
    }
    return (hour <= 23u && minute <= 59u && second <= 58u) ? TRUE : FALSE;
}

WASM_EXPORT
WORD cab_encode_dos_date(WORD year, BYTE month, BYTE day) {
    WORD y = (year >= 1980u) ? (WORD)(year - 1980u) : 0u;
    if (y > 127u) {
        y = 127u;
    }
    return (WORD)((y << 9) | (((WORD)(month & 0x0Fu)) << 5) | (WORD)(day & 0x1Fu));
}

WASM_EXPORT
WORD cab_encode_dos_time(BYTE hour, BYTE minute, BYTE second) {
    return (WORD)((((WORD)(hour & 0x1Fu)) << 11) |
                  (((WORD)(minute & 0x3Fu)) << 5) |
                  (WORD)((second / 2u) & 0x1Fu));
}

/* ---- FDI context lifecycle ---- */

WASM_EXPORT
DWORD FDICreate(DWORD *out_erf_oper, DWORD *out_erf_type) {
    DWORD i;
    for (i = 0; i < CAB_MAX_FDI_CONTEXTS; i++) {
        if (!g_fdi_pool[i].in_use) {
            CabFdiContext *ctx = &g_fdi_pool[i];
            DWORD h = g_next_fdi_handle++;
            if (g_next_fdi_handle == 0u) {
                g_next_fdi_handle = 1u;
            }
            ctx->in_use = TRUE;
            ctx->handle = h;
            ctx->last_error = FDIERROR_NONE;
            ctx->erf_type = 0u;
            cab_clear_parsed(ctx);
            if (out_erf_oper != NULL) {
                *out_erf_oper = FDIERROR_NONE;
            }
            if (out_erf_type != NULL) {
                *out_erf_type = 0u;
            }
            return h;
        }
    }
    if (out_erf_oper != NULL) {
        *out_erf_oper = FDIERROR_ALLOC_FAIL;
    }
    if (out_erf_type != NULL) {
        *out_erf_type = 0u;
    }
    return 0u;
}

WASM_EXPORT
BOOL FDIDestroy(DWORD hfdi) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL) {
        return FALSE;
    }
    cab_clear_parsed(ctx);
    ctx->in_use = FALSE;
    ctx->handle = 0u;
    ctx->last_error = FDIERROR_NONE;
    ctx->erf_type = 0u;
    return TRUE;
}

WASM_EXPORT
BOOL cab_fdi_is_valid_handle(DWORD hfdi) {
    return (cab_find_ctx(hfdi) != NULL) ? TRUE : FALSE;
}

/* ---- Internal CFHEADER parser ---- */

static DWORD cab_parse_header_internal(
    const BYTE *data,
    DWORD data_len,
    CabFdiContext *out_meta,
    DWORD *out_folders_pos
) {
    DWORD sig;
    DWORD cb_cabinet;
    DWORD coff_files;
    DWORD pos;
    WORD  flags;

    if (data == NULL || data_len < CFHEADER_SIZE) {
        return FDIERROR_NOT_A_CABINET;
    }
    sig = cab_read_u32_le(data + 0);
    if (sig != MSCF_SIGNATURE) {
        return FDIERROR_NOT_A_CABINET;
    }

    cb_cabinet = cab_read_u32_le(data + 8);
    coff_files = cab_read_u32_le(data + 16);
    out_meta->version_minor = data[24];
    out_meta->version_major = data[25];
    if (out_meta->version_major != 1u || out_meta->version_minor != 3u) {
        return FDIERROR_UNKNOWN_CABINET_VERSION;
    }

    out_meta->cb_cabinet = cb_cabinet;
    out_meta->coff_files = coff_files;
    out_meta->c_folders = cab_read_u16_le(data + 26);
    out_meta->c_files = cab_read_u16_le(data + 28);
    flags = cab_read_u16_le(data + 30);
    out_meta->flags = flags;
    out_meta->set_id = cab_read_u16_le(data + 32);
    out_meta->i_cabinet = cab_read_u16_le(data + 34);

    if (cb_cabinet < CFHEADER_SIZE || cb_cabinet > data_len) {
        return FDIERROR_CORRUPT_CABINET;
    }

    pos = CFHEADER_SIZE;
    out_meta->cb_cfheader_reserve = 0u;
    out_meta->cb_cffolder_reserve = 0u;
    out_meta->cb_cfdata_reserve = 0u;

    if ((flags & CAB_FLAG_RESERVE_PRESENT) != 0u) {
        DWORD cb_hdr_res;
        if (pos > data_len || (data_len - pos) < CFRESERVE_HEADER_SIZE) {
            return FDIERROR_CORRUPT_CABINET;
        }
        cb_hdr_res = (DWORD)cab_read_u16_le(data + pos);
        out_meta->cb_cfheader_reserve = cb_hdr_res;
        out_meta->cb_cffolder_reserve = (DWORD)data[pos + 2u];
        out_meta->cb_cfdata_reserve = (DWORD)data[pos + 3u];
        pos += CFRESERVE_HEADER_SIZE;
        if (cb_hdr_res > data_len - pos) {
            return FDIERROR_CORRUPT_CABINET;
        }
        pos += cb_hdr_res;
    }

    if ((flags & CAB_FLAG_PREV_CABINET) != 0u) {
        if (!cab_read_cstr(data, data_len, &pos,
                           out_meta->prev_cab, CAB_MAX_NAME_LEN,
                           &out_meta->prev_cab_len)) {
            return FDIERROR_CORRUPT_CABINET;
        }
        if (!cab_read_cstr(data, data_len, &pos,
                           out_meta->prev_disk, CAB_MAX_NAME_LEN,
                           &out_meta->prev_disk_len)) {
            return FDIERROR_CORRUPT_CABINET;
        }
    }

    if ((flags & CAB_FLAG_NEXT_CABINET) != 0u) {
        if (!cab_read_cstr(data, data_len, &pos,
                           out_meta->next_cab, CAB_MAX_NAME_LEN,
                           &out_meta->next_cab_len)) {
            return FDIERROR_CORRUPT_CABINET;
        }
        if (!cab_read_cstr(data, data_len, &pos,
                           out_meta->next_disk, CAB_MAX_NAME_LEN,
                           &out_meta->next_disk_len)) {
            return FDIERROR_CORRUPT_CABINET;
        }
    }

    if (out_folders_pos != NULL) {
        *out_folders_pos = pos;
    }
    return FDIERROR_NONE;
}

/* ---- FDIIsCabinet & full parser ---- */

WASM_EXPORT
BOOL FDIIsCabinet(DWORD hfdi, const BYTE *data, DWORD data_len, BYTE *out_info_24) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    DWORD err;

    if (ctx == NULL) {
        return FALSE;
    }
    cab_clear_parsed(&g_probe_ctx);
    err = cab_parse_header_internal(data, data_len, &g_probe_ctx, NULL);
    ctx->last_error = err;
    if (err != FDIERROR_NONE) {
        return FALSE;
    }
    if (out_info_24 != NULL) {
        cab_pack_info_24(&g_probe_ctx, out_info_24);
    }
    return TRUE;
}

WASM_EXPORT
DWORD cab_parse_cabinet(DWORD hfdi, const BYTE *data, DWORD data_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    DWORD pos = 0u;
    DWORD err;
    DWORD i;
    DWORD folder_stride;
    DWORD fpos;

    if (ctx == NULL) {
        return FDIERROR_USER_ABORT;
    }
    cab_clear_parsed(ctx);

    err = cab_parse_header_internal(data, data_len, ctx, &pos);
    if (err != FDIERROR_NONE) {
        ctx->last_error = err;
        cab_clear_parsed(ctx);
        return err;
    }

    if ((DWORD)ctx->c_folders > CAB_MAX_FOLDERS || (DWORD)ctx->c_files > CAB_MAX_FILES) {
        ctx->last_error = FDIERROR_ALLOC_FAIL;
        cab_clear_parsed(ctx);
        return FDIERROR_ALLOC_FAIL;
    }

    folder_stride = CFFOLDER_SIZE + ctx->cb_cffolder_reserve;
    for (i = 0; i < (DWORD)ctx->c_folders; i++) {
        CabFolderRecord *fld = &ctx->folders[i];
        if (pos > ctx->cb_cabinet || (ctx->cb_cabinet - pos) < folder_stride) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            cab_clear_parsed(ctx);
            return FDIERROR_CORRUPT_CABINET;
        }
        fld->coff_cab_start = cab_read_u32_le(data + pos);
        fld->c_cfdata = cab_read_u16_le(data + pos + 4u);
        fld->type_compress = cab_read_u16_le(data + pos + 6u);
        if (fld->coff_cab_start > ctx->cb_cabinet) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            cab_clear_parsed(ctx);
            return FDIERROR_CORRUPT_CABINET;
        }
        pos += folder_stride;
    }
    ctx->folder_count = (DWORD)ctx->c_folders;

    if (ctx->coff_files > ctx->cb_cabinet) {
        ctx->last_error = FDIERROR_CORRUPT_CABINET;
        cab_clear_parsed(ctx);
        return FDIERROR_CORRUPT_CABINET;
    }

    fpos = ctx->coff_files;
    for (i = 0; i < (DWORD)ctx->c_files; i++) {
        CabFileRecord *fe = &ctx->files[i];
        if (fpos > ctx->cb_cabinet || (ctx->cb_cabinet - fpos) < CFFILE_FIXED_SIZE) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            cab_clear_parsed(ctx);
            return FDIERROR_CORRUPT_CABINET;
        }
        fe->cb_file = cab_read_u32_le(data + fpos);
        fe->uoff_folder_start = cab_read_u32_le(data + fpos + 4u);
        fe->i_folder = cab_read_u16_le(data + fpos + 8u);
        fe->date = cab_read_u16_le(data + fpos + 10u);
        fe->time = cab_read_u16_le(data + fpos + 12u);
        fe->attribs = cab_read_u16_le(data + fpos + 14u);
        fpos += CFFILE_FIXED_SIZE;

        if (!cab_read_cstr(data, ctx->cb_cabinet, &fpos,
                           fe->name, CAB_MAX_NAME_LEN, &fe->name_len)) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            cab_clear_parsed(ctx);
            return FDIERROR_CORRUPT_CABINET;
        }

        if (fe->i_folder < IFOLDER_CONTINUED_FROM_PREV &&
            (DWORD)fe->i_folder >= ctx->folder_count) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            cab_clear_parsed(ctx);
            return FDIERROR_CORRUPT_CABINET;
        }
    }
    ctx->file_count = (DWORD)ctx->c_files;
    ctx->cab_loaded = TRUE;
    ctx->last_error = FDIERROR_NONE;
    return FDIERROR_NONE;
}

/* ---- Metadata accessors ---- */

WASM_EXPORT
BOOL cab_get_cabinet_info(DWORD hfdi, BYTE *out_info_24) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded || out_info_24 == NULL) {
        return FALSE;
    }
    cab_pack_info_24(ctx, out_info_24);
    return TRUE;
}

WASM_EXPORT
BOOL cab_get_reserve_sizes(
    DWORD hfdi,
    DWORD *out_hdr_res,
    DWORD *out_folder_res,
    DWORD *out_data_res
) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return FALSE;
    }
    if (out_hdr_res != NULL) {
        *out_hdr_res = ctx->cb_cfheader_reserve;
    }
    if (out_folder_res != NULL) {
        *out_folder_res = ctx->cb_cffolder_reserve;
    }
    if (out_data_res != NULL) {
        *out_data_res = ctx->cb_cfdata_reserve;
    }
    return TRUE;
}

WASM_EXPORT
DWORD cab_get_prev_name(DWORD hfdi, BYTE *out_buf, DWORD buf_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return cab_copy_out_str(ctx->prev_cab, ctx->prev_cab_len, out_buf, buf_len);
}

WASM_EXPORT
DWORD cab_get_prev_disk(DWORD hfdi, BYTE *out_buf, DWORD buf_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return cab_copy_out_str(ctx->prev_disk, ctx->prev_disk_len, out_buf, buf_len);
}

WASM_EXPORT
DWORD cab_get_next_name(DWORD hfdi, BYTE *out_buf, DWORD buf_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return cab_copy_out_str(ctx->next_cab, ctx->next_cab_len, out_buf, buf_len);
}

WASM_EXPORT
DWORD cab_get_next_disk(DWORD hfdi, BYTE *out_buf, DWORD buf_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return cab_copy_out_str(ctx->next_disk, ctx->next_disk_len, out_buf, buf_len);
}

WASM_EXPORT
DWORD cab_get_folder_count(DWORD hfdi) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return ctx->folder_count;
}

WASM_EXPORT
BOOL cab_get_folder_info(DWORD hfdi, DWORD folder_idx, BYTE *out_12) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    const CabFolderRecord *fld;
    if (ctx == NULL || !ctx->cab_loaded || out_12 == NULL) {
        return FALSE;
    }
    if (folder_idx >= ctx->folder_count) {
        return FALSE;
    }
    fld = &ctx->folders[folder_idx];
    cab_write_u32_le(out_12 + 0, fld->coff_cab_start);
    cab_write_u16_le(out_12 + 4, fld->c_cfdata);
    cab_write_u16_le(out_12 + 6, fld->type_compress);
    cab_write_u32_le(out_12 + 8, (DWORD)(fld->type_compress & TCOMP_TYPE_MASK));
    return TRUE;
}

WASM_EXPORT
DWORD cab_get_file_count(DWORD hfdi) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    if (ctx == NULL || !ctx->cab_loaded) {
        return 0u;
    }
    return ctx->file_count;
}

WASM_EXPORT
BOOL cab_get_file_info(
    DWORD hfdi,
    DWORD file_idx,
    BYTE *out_20,
    BYTE *out_name,
    DWORD name_buf_len
) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    const CabFileRecord *fe;
    if (ctx == NULL || !ctx->cab_loaded || file_idx >= ctx->file_count) {
        return FALSE;
    }
    fe = &ctx->files[file_idx];
    if (out_20 != NULL) {
        /*
         * Packed 20-byte file entry layout:
         *   0..3   cbFile           (u32)
         *   4..7   uoffFolderStart  (u32)
         *   8..9   iFolder          (u16)
         *   10..11 date             (u16)
         *   12..13 time             (u16)
         *   14..15 attribs          (u16)
         *   16..17 nameLen          (u16)
         *   18..19 reserved         (u16)
         */
        cab_write_u32_le(out_20 + 0, fe->cb_file);
        cab_write_u32_le(out_20 + 4, fe->uoff_folder_start);
        cab_write_u16_le(out_20 + 8, fe->i_folder);
        cab_write_u16_le(out_20 + 10, fe->date);
        cab_write_u16_le(out_20 + 12, fe->time);
        cab_write_u16_le(out_20 + 14, fe->attribs);
        cab_write_u16_le(out_20 + 16, fe->name_len);
        cab_write_u16_le(out_20 + 18, 0u);
    }
    if (out_name != NULL && name_buf_len > 0u) {
        cab_copy_out_str(fe->name, fe->name_len, out_name, name_buf_len);
    }
    return TRUE;
}

WASM_EXPORT
DWORD cab_get_file_name(DWORD hfdi, DWORD file_idx, BYTE *out_name, DWORD buf_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    const CabFileRecord *fe;
    if (ctx == NULL || !ctx->cab_loaded || file_idx >= ctx->file_count) {
        return 0u;
    }
    fe = &ctx->files[file_idx];
    return cab_copy_out_str(fe->name, fe->name_len, out_name, buf_len);
}

WASM_EXPORT
INT cab_find_file_by_name(DWORD hfdi, const BYTE *name, DWORD name_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    DWORD i;
    DWORD j;
    if (ctx == NULL || !ctx->cab_loaded || name == NULL) {
        return -1;
    }
    for (i = 0; i < ctx->file_count; i++) {
        const CabFileRecord *fe = &ctx->files[i];
        BOOL match = TRUE;
        if ((DWORD)fe->name_len != name_len) {
            continue;
        }
        for (j = 0; j < name_len; j++) {
            if (cab_ascii_lower(fe->name[j]) != cab_ascii_lower(name[j])) {
                match = FALSE;
                break;
            }
        }
        if (match) {
            return (INT)i;
        }
    }
    return -1;
}

/* ---- CFDATA traversal & MSZIP / RLE framing ---- */

WASM_EXPORT
BOOL cab_inspect_cfdata_block(
    const BYTE *data,
    DWORD data_len,
    DWORD offset,
    DWORD cb_cfdata_reserve,
    BYTE *out_16
) {
    DWORD csum;
    WORD  cb_data;
    WORD  cb_uncomp;
    DWORD payload_off;
    DWORD next_off;

    if (data == NULL || out_16 == NULL || offset > data_len) {
        return FALSE;
    }
    if (data_len - offset < CFDATA_FIXED_SIZE) {
        return FALSE;
    }
    if (cb_cfdata_reserve > (data_len - offset) - CFDATA_FIXED_SIZE) {
        return FALSE;
    }
    csum = cab_read_u32_le(data + offset);
    cb_data = cab_read_u16_le(data + offset + 4u);
    cb_uncomp = cab_read_u16_le(data + offset + 6u);
    payload_off = offset + CFDATA_FIXED_SIZE + cb_cfdata_reserve;
    if ((DWORD)cb_data > data_len - payload_off) {
        return FALSE;
    }
    next_off = payload_off + (DWORD)cb_data;

    cab_write_u32_le(out_16 + 0, csum);
    cab_write_u16_le(out_16 + 4, cb_data);
    cab_write_u16_le(out_16 + 6, cb_uncomp);
    cab_write_u32_le(out_16 + 8, payload_off);
    cab_write_u32_le(out_16 + 12, next_off);
    return TRUE;
}

WASM_EXPORT
BOOL cab_inspect_mszip_frame(const BYTE *payload, DWORD payload_len, BYTE *out_12) {
    WORD sig;
    BYTE b0;
    WORD bfinal;
    WORD btype;
    WORD stored_len = 0u;
    WORD hdr_ok = 0u;

    if (payload == NULL || out_12 == NULL || payload_len < 3u) {
        return FALSE;
    }
    sig = cab_read_u16_le(payload);
    if (sig != MSZIP_SIGNATURE) {
        return FALSE;
    }
    b0 = payload[2u];
    bfinal = (WORD)(b0 & 1u);
    btype = (WORD)((b0 >> 1) & 3u);
    if (btype == 0u && payload_len >= 7u) {
        WORD len = cab_read_u16_le(payload + 3u);
        WORD nlen = cab_read_u16_le(payload + 5u);
        stored_len = len;
        if ((WORD)(len ^ nlen) == 0xFFFFu && payload_len >= (DWORD)(7u + len)) {
            hdr_ok = 1u;
        }
    } else if (btype == 1u || btype == 2u) {
        hdr_ok = 1u;
    }

    cab_write_u16_le(out_12 + 0, sig);
    cab_write_u16_le(out_12 + 2, bfinal);
    cab_write_u16_le(out_12 + 4, btype);
    cab_write_u16_le(out_12 + 6, stored_len);
    cab_write_u16_le(out_12 + 8, hdr_ok);
    cab_write_u16_le(out_12 + 10, 0u);
    return (hdr_ok != 0u) ? TRUE : FALSE;
}

/*
 * Auxiliary PackBits-style byte-run RLE decoder for framed test streams:
 *   control n in [0..127]   : copy next (n + 1) literal bytes
 *   control n in [129..255] : repeat next byte (257 - n) times
 *   control n == 128        : end-of-frame marker / no-op
 */
WASM_EXPORT
BOOL cab_rle_decode_frame(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_written
) {
    DWORD ip = 0u;
    DWORD op = 0u;

    if (src == NULL || (dst == NULL && dst_cap > 0u)) {
        return FALSE;
    }
    while (ip < src_len) {
        BYTE ctrl = src[ip++];
        if (ctrl == 128u) {
            break;
        } else if (ctrl < 128u) {
            DWORD count = (DWORD)ctrl + 1u;
            if (count > src_len - ip || count > dst_cap - op) {
                return FALSE;
            }
            cab_memcpy(dst + op, src + ip, count);
            ip += count;
            op += count;
        } else {
            DWORD count = 257u - (DWORD)ctrl;
            BYTE val;
            DWORD k;
            if (ip >= src_len || count > dst_cap - op) {
                return FALSE;
            }
            val = src[ip++];
            for (k = 0; k < count; k++) {
                dst[op + k] = val;
            }
            op += count;
        }
    }
    if (out_written != NULL) {
        *out_written = op;
    }
    return TRUE;
}

/* ---- CFDATA folder slice extraction (NONE and MSZIP stored-block) ---- */

static DWORD cab_decode_mszip_stored_block(
    const BYTE *payload,
    DWORD cb_data,
    DWORD cb_uncomp,
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_written
) {
    DWORD pos;
    DWORD total = 0u;

    if (cb_data < 3u) {
        return FDIERROR_CORRUPT_CABINET;
    }
    if (cab_read_u16_le(payload) != MSZIP_SIGNATURE) {
        return FDIERROR_MDI_FAIL;
    }
    pos = 2u;
    while (pos < cb_data) {
        BYTE b0 = payload[pos++];
        WORD bfinal = (WORD)(b0 & 1u);
        WORD btype = (WORD)((b0 >> 1) & 3u);
        WORD len;
        WORD nlen;
        if (btype != 0u) {
            /* Huffman-compressed MSZIP blocks require full DEFLATE tables. */
            return FDIERROR_BAD_COMPR_TYPE;
        }
        if (cb_data - pos < 4u) {
            return FDIERROR_CORRUPT_CABINET;
        }
        len = cab_read_u16_le(payload + pos);
        nlen = cab_read_u16_le(payload + pos + 2u);
        pos += 4u;
        if ((WORD)(len ^ nlen) != 0xFFFFu) {
            return FDIERROR_CORRUPT_CABINET;
        }
        if ((DWORD)len > cb_data - pos || (DWORD)len > dst_cap - total) {
            return FDIERROR_CORRUPT_CABINET;
        }
        cab_memcpy(dst + total, payload + pos, (DWORD)len);
        pos += (DWORD)len;
        total += (DWORD)len;
        if (bfinal != 0u) {
            break;
        }
    }
    if (total != cb_uncomp) {
        return FDIERROR_CORRUPT_CABINET;
    }
    *out_written = total;
    return FDIERROR_NONE;
}

static DWORD cab_extract_folder_slice(
    const CabFdiContext *ctx,
    const BYTE *cab_data,
    DWORD cab_len,
    DWORD folder_idx,
    DWORD slice_start,
    DWORD slice_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_written
) {
    const CabFolderRecord *fld;
    WORD comp_type;
    DWORD pos;
    DWORD b;
    DWORD stream_pos = 0u;
    DWORD copied = 0u;
    DWORD slice_end;

    if (folder_idx >= ctx->folder_count) {
        return FDIERROR_CORRUPT_CABINET;
    }
    if (slice_len > out_cap) {
        return FDIERROR_TARGET_FILE;
    }
    if (slice_start > (0xFFFFFFFFu - slice_len)) {
        return FDIERROR_CORRUPT_CABINET;
    }
    slice_end = slice_start + slice_len;

    fld = &ctx->folders[folder_idx];
    comp_type = (WORD)(fld->type_compress & TCOMP_TYPE_MASK);
    if (comp_type != TCOMP_TYPE_NONE && comp_type != TCOMP_TYPE_MSZIP) {
        return FDIERROR_BAD_COMPR_TYPE;
    }

    pos = fld->coff_cab_start;
    for (b = 0u; b < (DWORD)fld->c_cfdata; b++) {
        DWORD csum;
        WORD  cb_data;
        WORD  cb_uncomp;
        DWORD payload_off;
        const BYTE *payload;
        const BYTE *block_uncomp;
        DWORD uncomp_len = 0u;
        DWORD block_end;

        if (pos > cab_len || (cab_len - pos) < CFDATA_FIXED_SIZE) {
            return FDIERROR_CORRUPT_CABINET;
        }
        if (ctx->cb_cfdata_reserve > (cab_len - pos) - CFDATA_FIXED_SIZE) {
            return FDIERROR_CORRUPT_CABINET;
        }

        csum = cab_read_u32_le(cab_data + pos);
        cb_data = cab_read_u16_le(cab_data + pos + 4u);
        cb_uncomp = cab_read_u16_le(cab_data + pos + 6u);
        payload_off = pos + CFDATA_FIXED_SIZE + ctx->cb_cfdata_reserve;
        if ((DWORD)cb_data > cab_len - payload_off) {
            return FDIERROR_CORRUPT_CABINET;
        }
        if ((DWORD)cb_uncomp > CAB_MAX_BLOCK_SIZE) {
            return FDIERROR_CORRUPT_CABINET;
        }

        payload = cab_data + payload_off;
        if (csum != 0u) {
            DWORD computed = cab_csum_compute(cab_data + pos + 4u, 4u,
                             cab_csum_compute(payload, (DWORD)cb_data, 0u));
            if (computed != csum) {
                return FDIERROR_CORRUPT_CABINET;
            }
        }

        if (comp_type == TCOMP_TYPE_NONE) {
            if (cb_data != cb_uncomp) {
                return FDIERROR_CORRUPT_CABINET;
            }
            block_uncomp = payload;
            uncomp_len = (DWORD)cb_data;
        } else {
            DWORD err = cab_decode_mszip_stored_block(
                payload, (DWORD)cb_data, (DWORD)cb_uncomp,
                g_decomp_block, CAB_MAX_BLOCK_SIZE, &uncomp_len
            );
            if (err != FDIERROR_NONE) {
                return err;
            }
            block_uncomp = g_decomp_block;
        }

        if (stream_pos > (0xFFFFFFFFu - uncomp_len)) {
            return FDIERROR_CORRUPT_CABINET;
        }
        block_end = stream_pos + uncomp_len;

        if (slice_len > 0u && block_end > slice_start && stream_pos < slice_end) {
            DWORD copy_lo = (stream_pos > slice_start) ? stream_pos : slice_start;
            DWORD copy_hi = (block_end < slice_end) ? block_end : slice_end;
            DWORD n = copy_hi - copy_lo;
            DWORD dst_off = copy_lo - slice_start;
            DWORD src_off = copy_lo - stream_pos;
            if (out_buf != NULL) {
                cab_memcpy(out_buf + dst_off, block_uncomp + src_off, n);
            }
            copied += n;
        }

        stream_pos = block_end;
        pos = payload_off + (DWORD)cb_data;
    }

    if (slice_end > stream_pos) {
        return FDIERROR_CORRUPT_CABINET;
    }
    if (out_written != NULL) {
        *out_written = copied;
    }
    return FDIERROR_NONE;
}

/* ---- FDICopy extraction & validation ---- */

WASM_EXPORT
DWORD FDICopy_extract_file(
    DWORD hfdi,
    const BYTE *cab_data,
    DWORD cab_len,
    DWORD file_idx,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_written
) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    const CabFileRecord *fe;
    DWORD err;

    if (ctx == NULL) {
        return FDIERROR_USER_ABORT;
    }
    if (!ctx->cab_loaded || cab_data == NULL || file_idx >= ctx->file_count) {
        ctx->last_error = FDIERROR_CORRUPT_CABINET;
        return FDIERROR_CORRUPT_CABINET;
    }
    fe = &ctx->files[file_idx];
    if (fe->i_folder >= IFOLDER_CONTINUED_FROM_PREV) {
        ctx->last_error = FDIERROR_WRONG_CABINET;
        return FDIERROR_WRONG_CABINET;
    }
    err = cab_extract_folder_slice(
        ctx, cab_data, cab_len,
        (DWORD)fe->i_folder,
        fe->uoff_folder_start,
        fe->cb_file,
        out_buf, out_cap, out_written
    );
    ctx->last_error = err;
    return err;
}

WASM_EXPORT
DWORD FDICopy_extract_by_name(
    DWORD hfdi,
    const BYTE *cab_data,
    DWORD cab_len,
    const BYTE *name,
    DWORD name_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_written
) {
    INT idx = cab_find_file_by_name(hfdi, name, name_len);
    if (idx < 0) {
        CabFdiContext *ctx = cab_find_ctx(hfdi);
        if (ctx != NULL) {
            ctx->last_error = FDIERROR_CABINET_NOT_FOUND;
        }
        return FDIERROR_CABINET_NOT_FOUND;
    }
    return FDICopy_extract_file(
        hfdi, cab_data, cab_len, (DWORD)idx, out_buf, out_cap, out_written
    );
}

WASM_EXPORT
DWORD FDICopy_extract_folder(
    DWORD hfdi,
    const BYTE *cab_data,
    DWORD cab_len,
    DWORD folder_idx,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_written
) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    const CabFolderRecord *fld;
    DWORD total = 0u;
    DWORD pos;
    DWORD b;
    WORD comp_type;

    if (ctx == NULL) {
        return FDIERROR_USER_ABORT;
    }
    if (!ctx->cab_loaded || cab_data == NULL || folder_idx >= ctx->folder_count) {
        ctx->last_error = FDIERROR_CORRUPT_CABINET;
        return FDIERROR_CORRUPT_CABINET;
    }
    fld = &ctx->folders[folder_idx];
    comp_type = (WORD)(fld->type_compress & TCOMP_TYPE_MASK);
    if (comp_type != TCOMP_TYPE_NONE && comp_type != TCOMP_TYPE_MSZIP) {
        ctx->last_error = FDIERROR_BAD_COMPR_TYPE;
        return FDIERROR_BAD_COMPR_TYPE;
    }

    pos = fld->coff_cab_start;
    for (b = 0u; b < (DWORD)fld->c_cfdata; b++) {
        DWORD csum;
        WORD  cb_data;
        WORD  cb_uncomp;
        DWORD payload_off;
        const BYTE *payload;
        DWORD uncomp_len = 0u;

        if (pos > cab_len || (cab_len - pos) < CFDATA_FIXED_SIZE) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            return FDIERROR_CORRUPT_CABINET;
        }
        if (ctx->cb_cfdata_reserve > (cab_len - pos) - CFDATA_FIXED_SIZE) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            return FDIERROR_CORRUPT_CABINET;
        }
        csum = cab_read_u32_le(cab_data + pos);
        cb_data = cab_read_u16_le(cab_data + pos + 4u);
        cb_uncomp = cab_read_u16_le(cab_data + pos + 6u);
        payload_off = pos + CFDATA_FIXED_SIZE + ctx->cb_cfdata_reserve;
        if ((DWORD)cb_data > cab_len - payload_off || (DWORD)cb_uncomp > CAB_MAX_BLOCK_SIZE) {
            ctx->last_error = FDIERROR_CORRUPT_CABINET;
            return FDIERROR_CORRUPT_CABINET;
        }
        payload = cab_data + payload_off;
        if (csum != 0u) {
            DWORD computed = cab_csum_compute(cab_data + pos + 4u, 4u,
                             cab_csum_compute(payload, (DWORD)cb_data, 0u));
            if (computed != csum) {
                ctx->last_error = FDIERROR_CORRUPT_CABINET;
                return FDIERROR_CORRUPT_CABINET;
            }
        }
        if (comp_type == TCOMP_TYPE_NONE) {
            if (cb_data != cb_uncomp || (DWORD)cb_data > out_cap - total) {
                ctx->last_error = (cb_data != cb_uncomp) ? FDIERROR_CORRUPT_CABINET : FDIERROR_TARGET_FILE;
                return ctx->last_error;
            }
            if (out_buf != NULL) {
                cab_memcpy(out_buf + total, payload, (DWORD)cb_data);
            }
            uncomp_len = (DWORD)cb_data;
        } else {
            DWORD err = cab_decode_mszip_stored_block(
                payload, (DWORD)cb_data, (DWORD)cb_uncomp,
                g_decomp_block, CAB_MAX_BLOCK_SIZE, &uncomp_len
            );
            if (err != FDIERROR_NONE) {
                ctx->last_error = err;
                return err;
            }
            if (uncomp_len > out_cap - total) {
                ctx->last_error = FDIERROR_TARGET_FILE;
                return FDIERROR_TARGET_FILE;
            }
            if (out_buf != NULL) {
                cab_memcpy(out_buf + total, g_decomp_block, uncomp_len);
            }
        }
        total += uncomp_len;
        pos = payload_off + (DWORD)cb_data;
    }

    if (out_written != NULL) {
        *out_written = total;
    }
    ctx->last_error = FDIERROR_NONE;
    return FDIERROR_NONE;
}

WASM_EXPORT
INT FDICopy_count_extractable(DWORD hfdi, const BYTE *cab_data, DWORD cab_len) {
    CabFdiContext *ctx = cab_find_ctx(hfdi);
    DWORD folder_sizes[CAB_MAX_FOLDERS];
    BOOL  folder_ok[CAB_MAX_FOLDERS];
    DWORD i;
    INT   count = 0;

    if (ctx == NULL || !ctx->cab_loaded || cab_data == NULL) {
        return -1;
    }
    for (i = 0u; i < ctx->folder_count; i++) {
        const CabFolderRecord *fld = &ctx->folders[i];
        WORD comp_type = (WORD)(fld->type_compress & TCOMP_TYPE_MASK);
        DWORD pos = fld->coff_cab_start;
        DWORD b;
        DWORD total = 0u;
        BOOL ok = (comp_type == TCOMP_TYPE_NONE || comp_type == TCOMP_TYPE_MSZIP) ? TRUE : FALSE;

        for (b = 0u; ok && b < (DWORD)fld->c_cfdata; b++) {
            DWORD csum;
            WORD  cb_data;
            WORD  cb_uncomp;
            DWORD payload_off;
            if (pos > cab_len || (cab_len - pos) < CFDATA_FIXED_SIZE) {
                ok = FALSE;
                break;
            }
            if (ctx->cb_cfdata_reserve > (cab_len - pos) - CFDATA_FIXED_SIZE) {
                ok = FALSE;
                break;
            }
            csum = cab_read_u32_le(cab_data + pos);
            cb_data = cab_read_u16_le(cab_data + pos + 4u);
            cb_uncomp = cab_read_u16_le(cab_data + pos + 6u);
            payload_off = pos + CFDATA_FIXED_SIZE + ctx->cb_cfdata_reserve;
            if ((DWORD)cb_data > cab_len - payload_off || (DWORD)cb_uncomp > CAB_MAX_BLOCK_SIZE) {
                ok = FALSE;
                break;
            }
            if (csum != 0u) {
                DWORD computed = cab_csum_compute(cab_data + pos + 4u, 4u,
                                 cab_csum_compute(cab_data + payload_off, (DWORD)cb_data, 0u));
                if (computed != csum) {
                    ok = FALSE;
                    break;
                }
            }
            if (comp_type == TCOMP_TYPE_NONE && cb_data != cb_uncomp) {
                ok = FALSE;
                break;
            }
            if (comp_type == TCOMP_TYPE_MSZIP) {
                if (cb_data < 3u || cab_read_u16_le(cab_data + payload_off) != MSZIP_SIGNATURE) {
                    ok = FALSE;
                    break;
                }
            }
            total += (DWORD)cb_uncomp;
            pos = payload_off + (DWORD)cb_data;
        }
        folder_ok[i] = ok;
        folder_sizes[i] = total;
    }

    for (i = 0u; i < ctx->file_count; i++) {
        const CabFileRecord *fe = &ctx->files[i];
        if (fe->i_folder < ctx->folder_count && folder_ok[fe->i_folder]) {
            if (fe->uoff_folder_start <= folder_sizes[fe->i_folder] &&
                fe->cb_file <= (folder_sizes[fe->i_folder] - fe->uoff_folder_start)) {
                count++;
            }
        }
    }
    ctx->last_error = FDIERROR_NONE;
    return count;
}
