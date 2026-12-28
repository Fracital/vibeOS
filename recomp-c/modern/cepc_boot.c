/*
 * Standalone freestanding wasm32 Windows CE / Embedded Compact CEPC bootloader
 * parser and handoff builder (loadcepc / eboot / ROMIMAGE B000FF BIN format).
 *
 * Source references in local Windows CE Platform Builder trees:
 *   - WINCE600/PRIVATE/WINCEOS/COREOS/NK/TOOLS/ROMIMAGE/ROMIMAGE/bin.cpp
 *     (B000FF\n header, ROM_SIGNATURE, pTOC, toc_offset layout)
 *   - WINCE600/PRIVATE/WINCEOS/COREOS/NK/TOOLS/ROMIMAGE/VIEWBIN/viewbin.c
 *     (BIN record walker, additive byte checksum, ROMHDR, COPYentry,
 *      TOCentry, FILESentry, e32_rom, o32_rom inspection)
 *   - WINCE600/PRIVATE/WINCEOS/COREOS/NK/TOOLS/ROMIMAGE/DIFFBIN/imgdata.cpp
 *     (ROM_SIGNATURE_OFFSET = 0x40, ROM_SIGNATURE = 0x43454345 lookup)
 *   - WINCE600/PRIVATE/WINCEOS/COREOS/NK/TOOLS/ROMIMAGE/readme.txt
 *     (BinFile, Record, Image header, XIPCHAIN_ENTRY format notes)
 *   - wince300/PRIVATE/WINCEOS/COREOS/NK/KERNEL/RESOURCE.C
 *     (TOCentry and FILESentry table layout immediately after ROMHDR)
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
typedef int32_t  INT32;

/* ---- Module version and format constants ---- */

#define CEPC_MODULE_VERSION        0x00010000u

/* B000FF\n BIN file format */
#define CEPC_BIN_MAGIC_LEN         7u
#define CEPC_BIN_HEADER_LEN        15u /* 7 magic + 4 start + 4 length */
#define CEPC_BIN_REC_HEADER_LEN    12u /* 4 addr + 4 len + 4 checksum */

/* ROM signature (from ROMIMAGE/readme.txt and DIFFBIN/imgdata.cpp) */
#define CEPC_ROM_SIGNATURE_OFFSET  0x40u
#define CEPC_ROM_SIGNATURE         0x43454345u /* "CECE" in LE */

/* Struct sizes (matching WinCE romldr.h and viewbin.c) */
#define CEPC_ROMHDR_SIZE           84u
#define CEPC_TOCENTRY_SIZE         32u
#define CEPC_FILESENTRY_SIZE       28u
#define CEPC_COPYENTRY_SIZE        16u

/* File attribute flags (Win32 / WinCE) */
#define CEPC_FILE_ATTR_READONLY    0x00000001u
#define CEPC_FILE_ATTR_HIDDEN      0x00000002u
#define CEPC_FILE_ATTR_SYSTEM      0x00000004u
#define CEPC_FILE_ATTR_ARCHIVE     0x00000020u
#define CEPC_FILE_ATTR_INROM       0x00000040u
#define CEPC_FILE_ATTR_COMPRESS    0x00000800u
#define CEPC_FILE_ATTR_ROMMODULE   0x00002000u
#define CEPC_FILE_ATTR_ROMSTATICREF 0x00001000u

/* Custom XIP flag reported by TOC/FILES iterator */
#define CEPC_FLAG_XIP              0x00000001u
#define CEPC_FLAG_COMPRESSED       0x00000002u
#define CEPC_FLAG_MODULE           0x00000004u
#define CEPC_FLAG_FILE             0x00000008u

/* CPU machine types from IMAGE_FILE_MACHINE_* (viewbin.c) */
#define CEPC_CPU_UNKNOWN           0x0000u
#define CEPC_CPU_I386              0x014Cu
#define CEPC_CPU_R4000             0x0166u
#define CEPC_CPU_MIPS16            0x0266u
#define CEPC_CPU_SH3               0x01A2u
#define CEPC_CPU_SH3DSP            0x01A3u
#define CEPC_CPU_SH3E              0x01A4u
#define CEPC_CPU_SH4               0x01A6u
#define CEPC_CPU_ARM               0x01C0u
#define CEPC_CPU_THUMB             0x01C2u
#define CEPC_CPU_POWERPC           0x01F0u
#define CEPC_CPU_MIPSFPU           0x0366u
#define CEPC_CPU_MIPSFPU16         0x0466u

/* x86 CEPC BOOT_ARGS constants */
#define CEPC_BOOT_ARGS_SIG         0x544F4F42u /* "BOOT" */
#define CEPC_BOOT_ARGS_VER_SIG     0x00010000u /* v1.0 */
#define CEPC_BOOT_ARGS_DEFAULT_VA  0x801FF000u
#define CEPC_BOOT_ARGS_DEFAULT_PA  0x001FF000u
#define CEPC_BOOT_ARGS_SIZE        96u

/* BOOT_ARGS loader and EDBG flags */
#define CEPC_LDRFL_USE_EDBG        0x01u
#define CEPC_LDRFL_ADDR_VALID      0x02u
#define CEPC_LDRFL_JUMPIMG         0x04u
#define CEPC_LDRFL_KITL_ENABLE     0x08u

#define CEPC_EDBG_FL_ENABLE        0x01u
#define CEPC_EDBG_FL_NO_CLEAN      0x02u
#define CEPC_EDBG_FL_PASSIVE       0x04u
#define CEPC_EDBG_FL_DHCP          0x08u

/* Handoff descriptor constants */
#define CEPC_HANDOFF_MAGIC         0x43455043u /* "CEPC" */
#define CEPC_HANDOFF_SIZE          64u

/* Status / error codes */
#define CEPC_OK                     0
#define CEPC_ERR_NULL              -1
#define CEPC_ERR_TOO_SMALL         -2
#define CEPC_ERR_BAD_MAGIC         -3
#define CEPC_ERR_TRUNCATED         -4
#define CEPC_ERR_BAD_CHECKSUM      -5
#define CEPC_ERR_TOO_MANY_RECORDS  -6
#define CEPC_ERR_NO_EOF            -7
#define CEPC_ERR_NO_SIGNATURE      -8
#define CEPC_ERR_NO_ROMHDR         -9
#define CEPC_ERR_BAD_ROMHDR        -10
#define CEPC_ERR_OUT_OF_RANGE      -11
#define CEPC_ERR_BAD_PARAM         -12

/* Static scratch limits (kept static for 64 KiB wasm32 stack limit) */
#define CEPC_MAX_RECORDS           2048u
#define CEPC_MAX_NAME_LEN          64u
#define CEPC_SCRATCH_BIN_SIZE      (256u * 1024u)

/* ---- Internal structures ---- */

typedef struct {
    DWORD addr;
    DWORD len;
    DWORD checksum;
    DWORD data_offset; /* offset in BIN buffer where payload bytes start */
    DWORD valid;       /* 1 if additive byte checksum matched */
} CEPC_RECORD;

typedef struct {
    DWORD dllfirst;
    DWORD dlllast;
    DWORD physfirst;
    DWORD physlast;
    DWORD nummods;
    DWORD ulRAMStart;
    DWORD ulRAMFree;
    DWORD ulRAMEnd;
    DWORD ulCopyEntries;
    DWORD ulCopyOffset;
    DWORD ulProfileLen;
    DWORD ulProfileOffset;
    DWORD numfiles;
    DWORD ulKernelFlags;
    DWORD ulFSRamPercent;
    DWORD ulDrivglobStart;
    DWORD ulDrivglobLen;
    WORD  usCPUType;
    WORD  usMiscFlags;
    DWORD pExtensions;
    DWORD ulTrackingStart;
    DWORD ulTrackingLen;
} CEPC_ROMHDR;

typedef struct {
    DWORD dwFileAttributes;
    DWORD ftTimeLow;
    DWORD ftTimeHigh;
    DWORD nFileSize;
    DWORD lpszFileName;
    DWORD ulE32Offset;
    DWORD ulO32Offset;
    DWORD ulLoadOffset;
} CEPC_TOCENTRY;

typedef struct {
    DWORD dwFileAttributes;
    DWORD ftTimeLow;
    DWORD ftTimeHigh;
    DWORD nRealFileSize;
    DWORD nCompFileSize;
    DWORD lpszFileName;
    DWORD ulLoadOffset;
} CEPC_FILESENTRY;

typedef struct {
    DWORD ulSource;
    DWORD ulDest;
    DWORD ulCopyLen;
    DWORD ulDestLen;
} CEPC_COPYENTRY;

typedef struct {
    DWORD dwSig;              /* 0x00: "BOOT" (0x544F4F42) */
    DWORD dwLen;              /* 0x04: sizeof(BOOT_ARGS) = 96 */
    DWORD dwVersionSig;       /* 0x08: 0x00010000 */
    BYTE  ucLoaderFlags;      /* 0x0C */
    BYTE  ucEshellFlags;      /* 0x0D */
    BYTE  ucEdbgAdapterType;  /* 0x0E */
    BYTE  ucEdbgIRQ;          /* 0x0F */
    DWORD dwEdbgBaseAddr;     /* 0x10 */
    DWORD dwEdbgDebugZone;    /* 0x14 */
    DWORD dwEdbgIP;           /* 0x18 */
    WORD  wEdbgPort;          /* 0x1C */
    WORD  wReserved0;         /* 0x1E */
    BYTE  ucEdbgMAC[6];       /* 0x20 */
    BYTE  ucPad0[2];          /* 0x26 */
    DWORD cxDisplayScreen;    /* 0x28 */
    DWORD cyDisplayScreen;    /* 0x2C */
    DWORD bppScreen;          /* 0x30 */
    DWORD cbScanLineLength;   /* 0x34 (pitch in bytes) */
    DWORD pvFlatFrameBuffer;  /* 0x38 (VRAM base physical address) */
    DWORD cxPhysicalScreen;   /* 0x3C */
    DWORD cyPhysicalScreen;   /* 0x40 */
    DWORD dwRAMBase;          /* 0x44 */
    DWORD dwRAMSize;          /* 0x48 */
    DWORD dwEntryPoint;       /* 0x4C */
    DWORD dwTOCAddr;          /* 0x50 */
    DWORD dwFlags;            /* 0x54 */
    DWORD dwReserved1;        /* 0x58 */
    DWORD dwChecksum;         /* 0x5C: additive checksum of bytes [0..0x5B] */
} CEPC_BOOT_ARGS;

typedef struct {
    DWORD magic;              /* 0x00: "CEPC" (0x43455043) */
    DWORD version;            /* 0x04: CEPC_MODULE_VERSION */
    DWORD entry_point;        /* 0x08 */
    DWORD image_start;        /* 0x0C */
    DWORD image_length;       /* 0x10 */
    DWORD rom_offset;         /* 0x14 */
    DWORD toc_addr;           /* 0x18 */
    DWORD boot_args_addr;     /* 0x1C */
    DWORD ram_start;          /* 0x20 */
    DWORD ram_free;           /* 0x24 */
    DWORD ram_end;            /* 0x28 */
    DWORD num_mods;           /* 0x2C */
    DWORD num_files;          /* 0x30 */
    WORD  cpu_type;           /* 0x34 */
    WORD  misc_flags;         /* 0x36 */
    DWORD handoff_flags;      /* 0x38 */
    DWORD checksum;           /* 0x3C: additive checksum of bytes [0..0x3B] */
} CEPC_HANDOFF;

/* ---- Static state (avoids wasm32 64 KiB stack overflow) ---- */

static BYTE g_scratch_bin[CEPC_SCRATCH_BIN_SIZE];
static BYTE g_boot_args_buf[CEPC_BOOT_ARGS_SIZE];
static BYTE g_handoff_buf[CEPC_HANDOFF_SIZE];
static BYTE g_name_buf[CEPC_MAX_NAME_LEN];

static CEPC_RECORD g_records[CEPC_MAX_RECORDS];
static DWORD g_num_records = 0;
static DWORD g_image_start = 0;
static DWORD g_image_length = 0;
static DWORD g_entry_point = 0;
static DWORD g_bad_checksum_count = 0;
static DWORD g_has_eof = 0;

static const BYTE *g_bound_buf = NULL;
static DWORD g_bound_len = 0;

static DWORD g_rom_sig_addr = 0;
static DWORD g_toc_addr = 0;
static DWORD g_toc_offset = 0;
static DWORD g_rom_offset = 0;
static DWORD g_has_romhdr = 0;
static CEPC_ROMHDR g_romhdr;

static CEPC_BOOT_ARGS g_boot_args;
static CEPC_HANDOFF g_handoff;

/* ---- Freestanding helpers (no libc imports) ---- */

INTERNAL void cepc_zero(BYTE *dst, DWORD n) {
    volatile BYTE *v = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        v[i] = 0;
    }
}

INTERNAL void cepc_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *vd = (volatile BYTE *)dst;
    const volatile BYTE *vs = (const volatile BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        vd[i] = vs[i];
    }
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD sum_bytes(const BYTE *p, DWORD len) {
    DWORD sum = 0;
    DWORD i;
    for (i = 0; i < len; i++) {
        sum += (DWORD)p[i];
    }
    return sum;
}

/* Read bytes from parsed BIN records by virtual/physical address. */
INTERNAL INT32 read_image_bytes(DWORD addr, BYTE *dst, DWORD len, DWORD rom_offset) {
    DWORD target = addr + rom_offset;
    DWORD i;
    if (!g_bound_buf || (!dst && len > 0)) {
        return CEPC_ERR_NULL;
    }
    for (i = 0; i < g_num_records; i++) {
        const CEPC_RECORD *r = &g_records[i];
        DWORD rec_end;
        DWORD req_end;
        DWORD off;
        if (r->addr == 0 && r->checksum == 0) {
            continue;
        }
        if (target < r->addr) {
            continue;
        }
        rec_end = r->addr + r->len;
        if (rec_end < r->addr) {
            continue;
        }
        if (target >= rec_end) {
            continue;
        }
        req_end = target + len;
        if (req_end < target || req_end > rec_end) {
            continue;
        }
        off = r->data_offset + (target - r->addr);
        if (off + len < off || off + len > g_bound_len) {
            return CEPC_ERR_TRUNCATED;
        }
        cepc_copy(dst, g_bound_buf + off, len);
        return CEPC_OK;
    }
    return CEPC_ERR_OUT_OF_RANGE;
}

/* Read a NUL-terminated ASCII string from parsed BIN records. */
INTERNAL INT32 read_image_cstr(DWORD addr, BYTE *dst, DWORD cap, DWORD rom_offset) {
    DWORD target = addr + rom_offset;
    DWORD i;
    if (!g_bound_buf || !dst || cap == 0) {
        return CEPC_ERR_NULL;
    }
    for (i = 0; i < g_num_records; i++) {
        const CEPC_RECORD *r = &g_records[i];
        DWORD rec_end;
        DWORD off;
        DWORD avail;
        DWORD j;
        if (r->addr == 0 && r->checksum == 0) {
            continue;
        }
        rec_end = r->addr + r->len;
        if (rec_end < r->addr) {
            continue;
        }
        if (target < r->addr || target >= rec_end) {
            continue;
        }
        off = r->data_offset + (target - r->addr);
        if (off >= g_bound_len) {
            continue;
        }
        avail = rec_end - target;
        if (off + avail > g_bound_len) {
            avail = g_bound_len - off;
        }
        for (j = 0; j < avail && j + 1u < cap; j++) {
            BYTE ch = g_bound_buf[off + j];
            dst[j] = ch;
            if (ch == 0) {
                return (INT32)j;
            }
        }
        dst[j] = 0;
        return (INT32)j;
    }
    dst[0] = 0;
    return CEPC_ERR_OUT_OF_RANGE;
}

INTERNAL void decode_romhdr(const BYTE *buf, CEPC_ROMHDR *h) {
    h->dllfirst        = read_le32(buf + 0x00u);
    h->dlllast         = read_le32(buf + 0x04u);
    h->physfirst       = read_le32(buf + 0x08u);
    h->physlast        = read_le32(buf + 0x0Cu);
    h->nummods         = read_le32(buf + 0x10u);
    h->ulRAMStart      = read_le32(buf + 0x14u);
    h->ulRAMFree       = read_le32(buf + 0x18u);
    h->ulRAMEnd        = read_le32(buf + 0x1Cu);
    h->ulCopyEntries   = read_le32(buf + 0x20u);
    h->ulCopyOffset    = read_le32(buf + 0x24u);
    h->ulProfileLen    = read_le32(buf + 0x28u);
    h->ulProfileOffset = read_le32(buf + 0x2Cu);
    h->numfiles        = read_le32(buf + 0x30u);
    h->ulKernelFlags   = read_le32(buf + 0x34u);
    h->ulFSRamPercent  = read_le32(buf + 0x38u);
    h->ulDrivglobStart = read_le32(buf + 0x3Cu);
    h->ulDrivglobLen   = read_le32(buf + 0x40u);
    h->usCPUType       = read_le16(buf + 0x44u);
    h->usMiscFlags     = read_le16(buf + 0x46u);
    h->pExtensions     = read_le32(buf + 0x48u);
    h->ulTrackingStart = read_le32(buf + 0x4Cu);
    h->ulTrackingLen   = read_le32(buf + 0x50u);
}

INTERNAL void reset_state(void) {
    g_num_records = 0;
    g_image_start = 0;
    g_image_length = 0;
    g_entry_point = 0;
    g_bad_checksum_count = 0;
    g_has_eof = 0;
    g_bound_buf = NULL;
    g_bound_len = 0;
    g_rom_sig_addr = 0;
    g_toc_addr = 0;
    g_toc_offset = 0;
    g_rom_offset = 0;
    g_has_romhdr = 0;
    cepc_zero((BYTE *)&g_romhdr, (DWORD)sizeof(g_romhdr));
}

/* ---- Exported buffer accessors for JS/WASM hosts ---- */

WASM_EXPORT DWORD cepc_get_version(void) {
    return CEPC_MODULE_VERSION;
}

WASM_EXPORT BYTE *cepc_get_scratch_ptr(void) {
    return g_scratch_bin;
}

WASM_EXPORT DWORD cepc_get_scratch_size(void) {
    return CEPC_SCRATCH_BIN_SIZE;
}

WASM_EXPORT BYTE *cepc_get_boot_args_ptr(void) {
    return g_boot_args_buf;
}

WASM_EXPORT BYTE *cepc_get_handoff_ptr(void) {
    return g_handoff_buf;
}

WASM_EXPORT BYTE *cepc_get_name_ptr(void) {
    return g_name_buf;
}

WASM_EXPORT void cepc_reset(void) {
    reset_state();
}

/* ---- B000FF\n magic & header parser ---- */

WASM_EXPORT INT32 cepc_validate_magic(const BYTE *buf, DWORD len) {
    static const BYTE kMagic[CEPC_BIN_MAGIC_LEN] = {
        'B', '0', '0', '0', 'F', 'F', '\n'
    };
    DWORD i;
    if (!buf) {
        return CEPC_ERR_NULL;
    }
    if (len < CEPC_BIN_MAGIC_LEN) {
        return CEPC_ERR_TOO_SMALL;
    }
    for (i = 0; i < CEPC_BIN_MAGIC_LEN; i++) {
        if (buf[i] != kMagic[i]) {
            return CEPC_ERR_BAD_MAGIC;
        }
    }
    return CEPC_OK;
}

WASM_EXPORT INT32 cepc_parse_header(const BYTE *buf, DWORD len,
                                    DWORD *out_start, DWORD *out_length) {
    INT32 rc = cepc_validate_magic(buf, len);
    if (rc != CEPC_OK) {
        return rc;
    }
    if (len < CEPC_BIN_HEADER_LEN) {
        return CEPC_ERR_TOO_SMALL;
    }
    if (out_start) {
        *out_start = read_le32(buf + 7u);
    }
    if (out_length) {
        *out_length = read_le32(buf + 11u);
    }
    return CEPC_OK;
}

/* ---- Checksum helper ---- */

WASM_EXPORT DWORD cepc_calc_checksum(const BYTE *buf, DWORD len) {
    if (!buf || len == 0) {
        return 0;
    }
    return sum_bytes(buf, len);
}

/* ---- Record walker + full BIN image parser ---- */

WASM_EXPORT INT32 cepc_parse_bin(const BYTE *buf, DWORD len) {
    DWORD pos;
    INT32 rc;

    reset_state();
    rc = cepc_parse_header(buf, len, &g_image_start, &g_image_length);
    if (rc != CEPC_OK) {
        return rc;
    }

    g_bound_buf = buf;
    g_bound_len = len;
    pos = CEPC_BIN_HEADER_LEN;

    while (pos < len) {
        DWORD rec_addr;
        DWORD rec_len;
        DWORD rec_chk;
        DWORD calc_chk;
        CEPC_RECORD *r;

        if (len - pos < CEPC_BIN_REC_HEADER_LEN) {
            return CEPC_ERR_TRUNCATED;
        }
        rec_addr = read_le32(buf + pos);
        rec_len  = read_le32(buf + pos + 4u);
        rec_chk  = read_le32(buf + pos + 8u);
        pos += CEPC_BIN_REC_HEADER_LEN;

        if (g_num_records >= CEPC_MAX_RECORDS) {
            return CEPC_ERR_TOO_MANY_RECORDS;
        }

        r = &g_records[g_num_records];
        r->addr = rec_addr;
        r->len = rec_len;
        r->checksum = rec_chk;
        r->data_offset = pos;

        /* EOF record: addr == 0 && chksum == 0, entry point is in rec_len */
        if (rec_addr == 0 && rec_chk == 0) {
            r->valid = 1;
            g_entry_point = rec_len;
            g_has_eof = 1;
            g_num_records++;
            return CEPC_OK;
        }

        if (len - pos < rec_len) {
            return CEPC_ERR_TRUNCATED;
        }

        calc_chk = sum_bytes(buf + pos, rec_len);
        if (calc_chk == rec_chk) {
            r->valid = 1;
        } else {
            r->valid = 0;
            g_bad_checksum_count++;
        }

        pos += rec_len;
        g_num_records++;
    }

    return CEPC_ERR_NO_EOF;
}

WASM_EXPORT DWORD cepc_get_image_start(void) {
    return g_image_start;
}

WASM_EXPORT DWORD cepc_get_image_length(void) {
    return g_image_length;
}

WASM_EXPORT DWORD cepc_get_entry_point(void) {
    return g_entry_point;
}

WASM_EXPORT DWORD cepc_get_has_eof(void) {
    return g_has_eof;
}

WASM_EXPORT DWORD cepc_get_record_count(void) {
    return g_num_records;
}

WASM_EXPORT DWORD cepc_get_bad_checksum_count(void) {
    return g_bad_checksum_count;
}

WASM_EXPORT INT32 cepc_get_record_info(DWORD index,
                                       DWORD *out_addr,
                                       DWORD *out_len,
                                       DWORD *out_checksum,
                                       DWORD *out_valid,
                                       DWORD *out_offset) {
    const CEPC_RECORD *r;
    if (index >= g_num_records) {
        return CEPC_ERR_OUT_OF_RANGE;
    }
    r = &g_records[index];
    if (out_addr)     { *out_addr = r->addr; }
    if (out_len)      { *out_len = r->len; }
    if (out_checksum) { *out_checksum = r->checksum; }
    if (out_valid)    { *out_valid = r->valid; }
    if (out_offset)   { *out_offset = r->data_offset; }
    return CEPC_OK;
}

WASM_EXPORT DWORD cepc_get_record_addr(DWORD index) {
    return (index < g_num_records) ? g_records[index].addr : 0;
}

WASM_EXPORT DWORD cepc_get_record_len(DWORD index) {
    return (index < g_num_records) ? g_records[index].len : 0;
}

WASM_EXPORT DWORD cepc_get_record_checksum(DWORD index) {
    return (index < g_num_records) ? g_records[index].checksum : 0;
}

WASM_EXPORT DWORD cepc_get_record_valid(DWORD index) {
    return (index < g_num_records) ? g_records[index].valid : 0;
}

/* ---- CECE ROM signature lookup and ROMHDR parser ---- */

WASM_EXPORT INT32 cepc_find_romhdr(void) {
    BYTE sig_buf[8];
    BYTE hdr_buf[CEPC_ROMHDR_SIZE];
    DWORD i;
    DWORD j;

    g_has_romhdr = 0;
    g_rom_sig_addr = 0;
    g_toc_addr = 0;
    g_toc_offset = 0;
    g_rom_offset = 0;
    cepc_zero((BYTE *)&g_romhdr, (DWORD)sizeof(g_romhdr));

    if (!g_bound_buf || g_num_records == 0) {
        return CEPC_ERR_NULL;
    }

    for (i = 0; i < g_num_records; i++) {
        DWORD cand_sig;
        DWORD cand_toc;
        DWORD sig_addr = g_records[i].addr;

        if (g_records[i].addr == 0 && g_records[i].checksum == 0) {
            continue;
        }
        /* Match viewbin.c: standalone 8-byte (or 12-byte) signature record */
        if (g_records[i].len == 8u || g_records[i].len == 12u) {
            if (read_image_bytes(sig_addr, sig_buf, 8u, 0) != CEPC_OK) {
                continue;
            }
            cand_sig = read_le32(sig_buf);
            cand_toc = read_le32(sig_buf + 4u);
            if (cand_sig != CEPC_ROM_SIGNATURE) {
                continue;
            }
        } else if (sig_addr == g_image_start + CEPC_ROM_SIGNATURE_OFFSET &&
                   g_records[i].len >= 8u) {
            if (read_image_bytes(sig_addr, sig_buf, 8u, 0) != CEPC_OK) {
                continue;
            }
            cand_sig = read_le32(sig_buf);
            cand_toc = read_le32(sig_buf + 4u);
            if (cand_sig != CEPC_ROM_SIGNATURE) {
                continue;
            }
        } else if (sig_addr <= g_image_start + CEPC_ROM_SIGNATURE_OFFSET &&
                   sig_addr + g_records[i].len >= g_image_start + CEPC_ROM_SIGNATURE_OFFSET + 8u) {
            sig_addr = g_image_start + CEPC_ROM_SIGNATURE_OFFSET;
            if (read_image_bytes(sig_addr, sig_buf, 8u, 0) != CEPC_OK) {
                continue;
            }
            cand_sig = read_le32(sig_buf);
            cand_toc = read_le32(sig_buf + 4u);
            if (cand_sig != CEPC_ROM_SIGNATURE) {
                continue;
            }
        } else {
            continue;
        }

        /* Search for the ROMHDR record matching cand_toc (allowing ROM offset). */
        for (j = 0; j < g_num_records; j++) {
            CEPC_ROMHDR tmp;
            DWORD rec_addr = g_records[j].addr;
            DWORD rom_off;
            DWORD adj_start;

            if (g_records[j].addr == 0 && g_records[j].checksum == 0) {
                continue;
            }
            if (g_records[j].len < CEPC_ROMHDR_SIZE) {
                continue;
            }

            if (g_records[j].len == CEPC_ROMHDR_SIZE) {
                rom_off = rec_addr - cand_toc;
                if (read_image_bytes(rec_addr, hdr_buf, CEPC_ROMHDR_SIZE, 0) != CEPC_OK) {
                    continue;
                }
            } else if (cand_toc >= rec_addr &&
                       cand_toc + CEPC_ROMHDR_SIZE <= rec_addr + g_records[j].len) {
                rom_off = 0;
                if (read_image_bytes(cand_toc, hdr_buf, CEPC_ROMHDR_SIZE, 0) != CEPC_OK) {
                    continue;
                }
            } else {
                continue;
            }

            decode_romhdr(hdr_buf, &tmp);

            if (tmp.physfirst > cand_toc || tmp.physlast < cand_toc) {
                continue;
            }
            adj_start = g_image_start - rom_off;
            if (tmp.physfirst < adj_start || tmp.physlast > adj_start + g_image_length) {
                continue;
            }
            if ((tmp.dllfirst >> 16) > (tmp.dlllast >> 16) ||
                (tmp.dllfirst & 0xFFFFu) > (tmp.dlllast & 0xFFFFu)) {
                continue;
            }

            g_rom_sig_addr = sig_addr;
            g_toc_addr = cand_toc;
            g_rom_offset = rom_off;
            g_toc_offset = cand_toc - tmp.physfirst;
            g_romhdr = tmp;
            g_has_romhdr = 1;
            return CEPC_OK;
        }
    }

    return CEPC_ERR_NO_ROMHDR;
}

WASM_EXPORT DWORD cepc_has_romhdr(void) { return g_has_romhdr; }
WASM_EXPORT DWORD cepc_get_rom_sig_addr(void) { return g_rom_sig_addr; }
WASM_EXPORT DWORD cepc_get_toc_addr(void) { return g_toc_addr; }
WASM_EXPORT DWORD cepc_get_toc_offset(void) { return g_toc_offset; }
WASM_EXPORT DWORD cepc_get_rom_offset(void) { return g_rom_offset; }

WASM_EXPORT DWORD cepc_romhdr_physfirst(void) { return g_romhdr.physfirst; }
WASM_EXPORT DWORD cepc_romhdr_physlast(void) { return g_romhdr.physlast; }
WASM_EXPORT DWORD cepc_romhdr_dllfirst(void) { return g_romhdr.dllfirst; }
WASM_EXPORT DWORD cepc_romhdr_dlllast(void) { return g_romhdr.dlllast; }
WASM_EXPORT DWORD cepc_romhdr_ram_start(void) { return g_romhdr.ulRAMStart; }
WASM_EXPORT DWORD cepc_romhdr_ram_free(void) { return g_romhdr.ulRAMFree; }
WASM_EXPORT DWORD cepc_romhdr_ram_end(void) { return g_romhdr.ulRAMEnd; }
WASM_EXPORT DWORD cepc_romhdr_nummods(void) { return g_romhdr.nummods; }
WASM_EXPORT DWORD cepc_romhdr_numfiles(void) { return g_romhdr.numfiles; }
WASM_EXPORT DWORD cepc_romhdr_copy_entries(void) { return g_romhdr.ulCopyEntries; }
WASM_EXPORT DWORD cepc_romhdr_copy_offset(void) { return g_romhdr.ulCopyOffset; }
WASM_EXPORT DWORD cepc_romhdr_kernel_flags(void) { return g_romhdr.ulKernelFlags; }
WASM_EXPORT DWORD cepc_romhdr_cpu_type(void) { return (DWORD)g_romhdr.usCPUType; }
WASM_EXPORT DWORD cepc_romhdr_misc_flags(void) { return (DWORD)g_romhdr.usMiscFlags; }
WASM_EXPORT DWORD cepc_romhdr_extensions(void) { return g_romhdr.pExtensions; }

/* ---- TOCentry (modules) and FILESentry (files) iterators ---- */

INTERNAL DWORD compute_entry_flags(DWORD attrs, DWORD is_module) {
    DWORD flags = is_module ? CEPC_FLAG_MODULE : CEPC_FLAG_FILE;
    if (attrs & CEPC_FILE_ATTR_INROM) {
        flags |= CEPC_FLAG_XIP;
    }
    if (attrs & CEPC_FILE_ATTR_COMPRESS) {
        flags |= CEPC_FLAG_COMPRESSED;
    }
    return flags;
}

WASM_EXPORT INT32 cepc_get_module_entry(DWORD index,
                                        DWORD *out_attrs,
                                        DWORD *out_file_size,
                                        DWORD *out_load_addr,
                                        DWORD *out_e32_offset,
                                        DWORD *out_o32_offset,
                                        DWORD *out_flags) {
    BYTE raw[CEPC_TOCENTRY_SIZE];
    DWORD addr;
    DWORD attrs;
    DWORD name_ptr;

    if (!g_has_romhdr) {
        return CEPC_ERR_NO_ROMHDR;
    }
    if (index >= g_romhdr.nummods) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    addr = g_toc_addr + CEPC_ROMHDR_SIZE + (index * CEPC_TOCENTRY_SIZE);
    if (read_image_bytes(addr, raw, CEPC_TOCENTRY_SIZE, g_rom_offset) != CEPC_OK) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    attrs = read_le32(raw + 0x00u);
    name_ptr = read_le32(raw + 0x10u);

    if (out_attrs)      { *out_attrs = attrs; }
    if (out_file_size)  { *out_file_size = read_le32(raw + 0x0Cu); }
    if (out_e32_offset) { *out_e32_offset = read_le32(raw + 0x14u); }
    if (out_o32_offset) { *out_o32_offset = read_le32(raw + 0x18u); }
    if (out_load_addr)  { *out_load_addr = read_le32(raw + 0x1Cu); }
    if (out_flags)      { *out_flags = compute_entry_flags(attrs, 1u); }

    g_name_buf[0] = 0;
    if (name_ptr != 0) {
        (void)read_image_cstr(name_ptr, g_name_buf, CEPC_MAX_NAME_LEN, g_rom_offset);
    }
    return CEPC_OK;
}

WASM_EXPORT INT32 cepc_get_file_entry(DWORD index,
                                      DWORD *out_attrs,
                                      DWORD *out_real_size,
                                      DWORD *out_comp_size,
                                      DWORD *out_load_addr,
                                      DWORD *out_flags) {
    BYTE raw[CEPC_FILESENTRY_SIZE];
    DWORD addr;
    DWORD attrs;
    DWORD name_ptr;

    if (!g_has_romhdr) {
        return CEPC_ERR_NO_ROMHDR;
    }
    if (index >= g_romhdr.numfiles) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    addr = g_toc_addr + CEPC_ROMHDR_SIZE
         + (g_romhdr.nummods * CEPC_TOCENTRY_SIZE)
         + (index * CEPC_FILESENTRY_SIZE);
    if (read_image_bytes(addr, raw, CEPC_FILESENTRY_SIZE, g_rom_offset) != CEPC_OK) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    attrs = read_le32(raw + 0x00u);
    name_ptr = read_le32(raw + 0x14u);

    if (out_attrs)     { *out_attrs = attrs; }
    if (out_real_size) { *out_real_size = read_le32(raw + 0x0Cu); }
    if (out_comp_size) { *out_comp_size = read_le32(raw + 0x10u); }
    if (out_load_addr) { *out_load_addr = read_le32(raw + 0x18u); }
    if (out_flags)     { *out_flags = compute_entry_flags(attrs, 0u); }

    g_name_buf[0] = 0;
    if (name_ptr != 0) {
        (void)read_image_cstr(name_ptr, g_name_buf, CEPC_MAX_NAME_LEN, g_rom_offset);
    }
    return CEPC_OK;
}

WASM_EXPORT INT32 cepc_get_copy_entry(DWORD index,
                                      DWORD *out_src,
                                      DWORD *out_dst,
                                      DWORD *out_copy_len,
                                      DWORD *out_dest_len) {
    BYTE raw[CEPC_COPYENTRY_SIZE];
    DWORD addr;

    if (!g_has_romhdr) {
        return CEPC_ERR_NO_ROMHDR;
    }
    if (index >= g_romhdr.ulCopyEntries) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    addr = g_romhdr.ulCopyOffset + (index * CEPC_COPYENTRY_SIZE);
    if (read_image_bytes(addr, raw, CEPC_COPYENTRY_SIZE, g_rom_offset) != CEPC_OK) {
        return CEPC_ERR_OUT_OF_RANGE;
    }

    if (out_src)      { *out_src = read_le32(raw + 0x00u); }
    if (out_dst)      { *out_dst = read_le32(raw + 0x04u); }
    if (out_copy_len) { *out_copy_len = read_le32(raw + 0x08u); }
    if (out_dest_len) { *out_dest_len = read_le32(raw + 0x0Cu); }
    return CEPC_OK;
}

/* ---- x86 CEPC BOOT_ARGS builder ---- */

WASM_EXPORT INT32 cepc_build_boot_args(DWORD ram_base,
                                       DWORD ram_size,
                                       DWORD width,
                                       DWORD height,
                                       DWORD bpp,
                                       DWORD pitch,
                                       DWORD vram_base,
                                       BYTE loader_flags,
                                       BYTE edbg_flags,
                                       DWORD edbg_ip,
                                       WORD edbg_port,
                                       DWORD entry_point,
                                       DWORD toc_addr) {
    BYTE *b = g_boot_args_buf;
    DWORD chk;
    DWORD computed_pitch;

    if (width == 0 || height == 0 || bpp == 0) {
        return CEPC_ERR_BAD_PARAM;
    }
    computed_pitch = pitch ? pitch : (width * ((bpp + 7u) / 8u));

    cepc_zero((BYTE *)&g_boot_args, (DWORD)sizeof(g_boot_args));
    cepc_zero(b, CEPC_BOOT_ARGS_SIZE);

    g_boot_args.dwSig             = CEPC_BOOT_ARGS_SIG;
    g_boot_args.dwLen             = CEPC_BOOT_ARGS_SIZE;
    g_boot_args.dwVersionSig      = CEPC_BOOT_ARGS_VER_SIG;
    g_boot_args.ucLoaderFlags     = loader_flags;
    g_boot_args.ucEshellFlags     = edbg_flags;
    g_boot_args.ucEdbgAdapterType = 0;
    g_boot_args.ucEdbgIRQ         = 0;
    g_boot_args.dwEdbgBaseAddr    = 0;
    g_boot_args.dwEdbgDebugZone   = 0;
    g_boot_args.dwEdbgIP          = edbg_ip;
    g_boot_args.wEdbgPort         = edbg_port;
    g_boot_args.cxDisplayScreen   = width;
    g_boot_args.cyDisplayScreen   = height;
    g_boot_args.bppScreen         = bpp;
    g_boot_args.cbScanLineLength  = computed_pitch;
    g_boot_args.pvFlatFrameBuffer = vram_base;
    g_boot_args.cxPhysicalScreen  = width;
    g_boot_args.cyPhysicalScreen  = height;
    g_boot_args.dwRAMBase         = ram_base;
    g_boot_args.dwRAMSize         = ram_size;
    g_boot_args.dwEntryPoint      = entry_point;
    g_boot_args.dwTOCAddr         = toc_addr;
    g_boot_args.dwFlags           = 0;

    write_le32(b + 0x00u, g_boot_args.dwSig);
    write_le32(b + 0x04u, g_boot_args.dwLen);
    write_le32(b + 0x08u, g_boot_args.dwVersionSig);
    b[0x0Cu] = g_boot_args.ucLoaderFlags;
    b[0x0Du] = g_boot_args.ucEshellFlags;
    b[0x0Eu] = g_boot_args.ucEdbgAdapterType;
    b[0x0Fu] = g_boot_args.ucEdbgIRQ;
    write_le32(b + 0x10u, g_boot_args.dwEdbgBaseAddr);
    write_le32(b + 0x14u, g_boot_args.dwEdbgDebugZone);
    write_le32(b + 0x18u, g_boot_args.dwEdbgIP);
    write_le16(b + 0x1Cu, g_boot_args.wEdbgPort);
    write_le32(b + 0x28u, g_boot_args.cxDisplayScreen);
    write_le32(b + 0x2Cu, g_boot_args.cyDisplayScreen);
    write_le32(b + 0x30u, g_boot_args.bppScreen);
    write_le32(b + 0x34u, g_boot_args.cbScanLineLength);
    write_le32(b + 0x38u, g_boot_args.pvFlatFrameBuffer);
    write_le32(b + 0x3Cu, g_boot_args.cxPhysicalScreen);
    write_le32(b + 0x40u, g_boot_args.cyPhysicalScreen);
    write_le32(b + 0x44u, g_boot_args.dwRAMBase);
    write_le32(b + 0x48u, g_boot_args.dwRAMSize);
    write_le32(b + 0x4Cu, g_boot_args.dwEntryPoint);
    write_le32(b + 0x50u, g_boot_args.dwTOCAddr);
    write_le32(b + 0x54u, g_boot_args.dwFlags);
    write_le32(b + 0x58u, g_boot_args.dwReserved1);

    chk = sum_bytes(b, 0x5Cu);
    g_boot_args.dwChecksum = chk;
    write_le32(b + 0x5Cu, chk);
    return CEPC_BOOT_ARGS_SIZE;
}

WASM_EXPORT INT32 cepc_verify_boot_args(const BYTE *buf, DWORD len) {
    DWORD sig;
    DWORD declared_len;
    DWORD stored_chk;
    DWORD calc_chk;

    if (!buf) {
        return CEPC_ERR_NULL;
    }
    if (len < CEPC_BOOT_ARGS_SIZE) {
        return CEPC_ERR_TOO_SMALL;
    }
    sig = read_le32(buf + 0x00u);
    declared_len = read_le32(buf + 0x04u);
    if (sig != CEPC_BOOT_ARGS_SIG) {
        return CEPC_ERR_BAD_MAGIC;
    }
    if (declared_len != CEPC_BOOT_ARGS_SIZE) {
        return CEPC_ERR_BAD_PARAM;
    }
    stored_chk = read_le32(buf + 0x5Cu);
    calc_chk = sum_bytes(buf, 0x5Cu);
    if (stored_chk != calc_chk) {
        return CEPC_ERR_BAD_CHECKSUM;
    }
    return CEPC_OK;
}

/* ---- Jump-to-kernel handoff descriptor builder ---- */

WASM_EXPORT INT32 cepc_build_handoff(DWORD boot_args_addr, DWORD handoff_flags) {
    BYTE *h = g_handoff_buf;
    DWORD chk;

    if (!g_has_eof || g_entry_point == 0) {
        return CEPC_ERR_NO_EOF;
    }

    cepc_zero((BYTE *)&g_handoff, (DWORD)sizeof(g_handoff));
    cepc_zero(h, CEPC_HANDOFF_SIZE);

    g_handoff.magic          = CEPC_HANDOFF_MAGIC;
    g_handoff.version        = CEPC_MODULE_VERSION;
    g_handoff.entry_point    = g_entry_point;
    g_handoff.image_start    = g_image_start;
    g_handoff.image_length   = g_image_length;
    g_handoff.rom_offset     = g_rom_offset;
    g_handoff.toc_addr       = g_toc_addr;
    g_handoff.boot_args_addr = boot_args_addr ? boot_args_addr : CEPC_BOOT_ARGS_DEFAULT_VA;
    g_handoff.ram_start      = g_romhdr.ulRAMStart;
    g_handoff.ram_free       = g_romhdr.ulRAMFree;
    g_handoff.ram_end        = g_romhdr.ulRAMEnd;
    g_handoff.num_mods       = g_romhdr.nummods;
    g_handoff.num_files      = g_romhdr.numfiles;
    g_handoff.cpu_type       = g_romhdr.usCPUType;
    g_handoff.misc_flags     = g_romhdr.usMiscFlags;
    g_handoff.handoff_flags  = handoff_flags;

    write_le32(h + 0x00u, g_handoff.magic);
    write_le32(h + 0x04u, g_handoff.version);
    write_le32(h + 0x08u, g_handoff.entry_point);
    write_le32(h + 0x0Cu, g_handoff.image_start);
    write_le32(h + 0x10u, g_handoff.image_length);
    write_le32(h + 0x14u, g_handoff.rom_offset);
    write_le32(h + 0x18u, g_handoff.toc_addr);
    write_le32(h + 0x1Cu, g_handoff.boot_args_addr);
    write_le32(h + 0x20u, g_handoff.ram_start);
    write_le32(h + 0x24u, g_handoff.ram_free);
    write_le32(h + 0x28u, g_handoff.ram_end);
    write_le32(h + 0x2Cu, g_handoff.num_mods);
    write_le32(h + 0x30u, g_handoff.num_files);
    write_le16(h + 0x34u, g_handoff.cpu_type);
    write_le16(h + 0x36u, g_handoff.misc_flags);
    write_le32(h + 0x38u, g_handoff.handoff_flags);

    chk = sum_bytes(h, 0x3Cu);
    g_handoff.checksum = chk;
    write_le32(h + 0x3Cu, chk);
    return CEPC_HANDOFF_SIZE;
}
