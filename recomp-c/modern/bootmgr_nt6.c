/*
 * Standalone freestanding wasm32 NT6/Vista/7/8/10/11 bootloader parser
 * and loader (bootmgr, BCD hive reader, PE32/PE32+ winload mapper,
 * E820 / LOADER_PARAMETER_BLOCK builder).
 *
 * Components:
 *   1. MBR (446B bootstrap + 4x16B partition table + 0xAA55) parser and
 *      active/protective-MBR detector.
 *   2. GPT header and partition entry validator (IEEE 802.3 CRC32 for
 *      header and entry array, EFI System Partition GUID lookup).
 *   3. NTFS and FAT32 VBR (Volume Boot Record) reader (OEM ID, bytes per
 *      sector, sectors per cluster, hidden sectors, MFT cluster / FAT32
 *      root cluster, volume size, partition type).
 *   4. BCD (Boot Configuration Data) registry hive parser: regf header
 *      validation and XOR-32 checksum, hbin traversal, nk/vk/lf/lh/li/ri
 *      cell navigation, GUID object lookup ({bootmgr}, {default},
 *      {current}, and arbitrary GUIDs), and element reading for:
 *        0x11000001  BcdLibraryDevice_ApplicationDevice
 *        0x12000002  BcdLibraryString_ApplicationPath
 *        0x12000004  BcdLibraryString_Description
 *        0x12000005  BcdLibraryString_PreferredLocale
 *        0x22000002  BcdOSLoaderString_SystemRoot
 *        0x23000003  BcdBootMgrObject_DefaultObject
 *        0x24000001  BcdBootMgrObjectList_DisplayOrder
 *        0x25000004  BcdBootMgrInteger_Timeout
 *   5. PE32/PE32+ winload.exe / winload.efi header validator, section
 *      mapper, base relocation processor (ABSOLUTE, HIGHLOW, DIR64),
 *      and E820 / LOADER_PARAMETER_BLOCK memory descriptor builder.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#define BOOTMGR_MODULE_VERSION      0x00010000u

/* ---- Status / error codes ---- */

#define BM_OK                       0
#define BM_ERR_NULL                 (-1)
#define BM_ERR_SIZE                 (-2)
#define BM_ERR_SIGNATURE            (-3)
#define BM_ERR_CRC                  (-4)
#define BM_ERR_NOT_FOUND            (-5)
#define BM_ERR_FORMAT               (-6)
#define BM_ERR_BOUNDS               (-7)
#define BM_ERR_OVERFLOW             (-8)
#define BM_ERR_UNSUPPORTED          (-9)
#define BM_ERR_CAPACITY             (-10)

/* ---- MBR constants ---- */

#define MBR_SECTOR_SIZE             512u
#define MBR_CODE_SIZE               446u
#define MBR_PART_OFFSET             446u
#define MBR_PART_ENTRY_SIZE         16u
#define MBR_PART_COUNT              4u
#define MBR_SIG_OFFSET              510u
#define MBR_SIGNATURE               0xAA55u

#define MBR_TYPE_EMPTY              0x00u
#define MBR_TYPE_NTFS               0x07u
#define MBR_TYPE_FAT32_CHS          0x0Bu
#define MBR_TYPE_FAT32_LBA          0x0Cu
#define MBR_TYPE_EFI_SYSTEM         0xEFu
#define MBR_TYPE_GPT_PROTECTIVE     0xEEu

/* ---- GPT constants ---- */

#define GPT_SIG_LO                  0x20494645u /* "EFI " */
#define GPT_SIG_HI                  0x54524150u /* "PART" */
#define GPT_HEADER_MIN_SIZE         92u
#define GPT_ENTRY_MIN_SIZE          128u
#define GPT_MAX_ENTRIES             128u

/* ---- VBR constants ---- */

#define VBR_MIN_SIZE                512u
#define VBR_FS_UNKNOWN              0u
#define VBR_FS_FAT32                1u
#define VBR_FS_NTFS                 2u

/* ---- BCD / Registry hive constants ---- */

#define REGF_SIGNATURE              0x66676572u /* "regf" */
#define HBIN_SIGNATURE              0x6E696268u /* "hbin" */
#define REGF_HEADER_SIZE            4096u
#define REGF_CHECKSUM_OFFSET        508u
#define REGF_ROOT_CELL_OFFSET       36u
#define REGF_BINS_SIZE_OFFSET       40u

#define HIVE_CELL_NK                0x6B6Eu /* "nk" */
#define HIVE_CELL_VK                0x6B76u /* "vk" */
#define HIVE_CELL_LF                0x666Cu /* "lf" */
#define HIVE_CELL_LH                0x686Cu /* "lh" */
#define HIVE_CELL_LI                0x696Cu /* "li" */
#define HIVE_CELL_RI                0x6972u /* "ri" */
#define HIVE_INVALID_OFFSET         0xFFFFFFFFu
#define HIVE_MAX_DEPTH              16u
#define HIVE_MAX_NAME               256u
#define HIVE_GUID_STR_LEN           38u /* "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}" */

/* BCD element type constants */
#define BCD_ELEM_APP_DEVICE         0x11000001u
#define BCD_ELEM_APP_PATH           0x12000002u
#define BCD_ELEM_DESCRIPTION        0x12000004u
#define BCD_ELEM_PREFERRED_LOCALE   0x12000005u
#define BCD_ELEM_OS_SYSTEM_ROOT     0x22000002u
#define BCD_ELEM_BOOTMGR_DEFAULT    0x23000003u
#define BCD_ELEM_BOOTMGR_ORDER      0x24000001u
#define BCD_ELEM_BOOTMGR_TIMEOUT    0x25000004u

/* ---- PE32 / PE32+ constants ---- */

#define PE_DOS_SIGNATURE            0x5A4Du
#define PE_NT_SIGNATURE             0x00004550u
#define PE_OPT_MAGIC_PE32           0x010Bu
#define PE_OPT_MAGIC_PE32PLUS       0x020Bu
#define PE_MACHINE_X86              0x014Cu
#define PE_MACHINE_X64              0x8664u
#define PE_MACHINE_ARM64            0xAA64u
#define PE_SUBSYS_NATIVE            1u
#define PE_SUBSYS_EFI_APP           10u
#define PE_SUBSYS_EFI_BOOT_DRV      11u
#define PE_SUBSYS_EFI_RUNTIME_DRV   12u
#define PE_DIR_BASERELOC            5u
#define PE_REL_ABSOLUTE             0u
#define PE_REL_HIGHLOW              3u
#define PE_REL_DIR64                10u
#define PE_MAX_SECTIONS             64u
#define PE_SECTION_HEADER_SIZE      40u
#define PE_OPT32_FIXED_SIZE         96u
#define PE_OPT64_FIXED_SIZE         112u

/* ---- E820 / LOADER_PARAMETER_BLOCK constants ---- */

#define E820_ENTRY_SIZE             24u
#define E820_MAX_ENTRIES            64u
#define E820_TYPE_USABLE            1u
#define E820_TYPE_RESERVED          2u
#define E820_TYPE_ACPI_RECLAIM      3u
#define E820_TYPE_ACPI_NVS          4u
#define E820_TYPE_BAD               5u

#define NT_MEM_EXCEPTION_BLOCK      0u
#define NT_MEM_SYSTEM_BLOCK         1u
#define NT_MEM_FREE                 2u
#define NT_MEM_BAD                  3u
#define NT_MEM_LOADED_PROGRAM       4u
#define NT_MEM_FIRMWARE_TEMP        5u
#define NT_MEM_FIRMWARE_PERM        6u
#define NT_MEM_OSLOADER_HEAP        7u
#define NT_MEM_OSLOADER_STACK       8u
#define NT_MEM_SPECIAL_MEMORY       12u
#define NT_MEM_MAXIMUM              20u

#define LPB_SIGNATURE               0x42504C4Eu /* "NLPB" */
#define LPB_VERSION_NT6             0x00060000u
#define LPB_MAX_DESC                96u

#define ARENA_SIZE                  (256u * 1024u)

/* ---- Internal struct definitions ---- */

typedef struct {
    BYTE  status;
    BYTE  type;
    WORD  pad;
    DWORD lba_start;
    DWORD sector_count;
} MbrPartInfo;

typedef struct {
    DWORD valid;
    DWORD is_protective_gpt;
    INT32 active_index;
    DWORD active_lba_start;
    DWORD active_sector_count;
    DWORD disk_signature;
    MbrPartInfo parts[MBR_PART_COUNT];
} MbrInfo;

typedef struct {
    BYTE  type_guid[16];
    BYTE  unique_guid[16];
    QWORD first_lba;
    QWORD last_lba;
    QWORD attributes;
    DWORD is_efi_system;
    DWORD is_ms_basic_data;
} GptEntryInfo;

typedef struct {
    DWORD valid;
    DWORD revision;
    DWORD header_size;
    DWORD header_crc_ok;
    DWORD entries_crc_ok;
    QWORD current_lba;
    QWORD backup_lba;
    QWORD first_usable_lba;
    QWORD last_usable_lba;
    BYTE  disk_guid[16];
    QWORD part_entries_lba;
    DWORD num_part_entries;
    DWORD size_part_entry;
    INT32 efi_system_index;
    INT32 basic_data_index;
} GptInfo;

typedef struct {
    DWORD fs_type;          /* VBR_FS_* */
    BYTE  oem_id[9];        /* NUL-terminated 8-byte OEM ID */
    BYTE  pad[3];
    DWORD bytes_per_sector;
    DWORD sectors_per_cluster;
    DWORD reserved_sectors;
    DWORD hidden_sectors;
    DWORD fat_count;
    DWORD fat32_sectors_per_fat;
    DWORD fat32_root_cluster;
    QWORD total_sectors;
    QWORD ntfs_mft_cluster;
    QWORD ntfs_mft_mirror_cluster;
    QWORD volume_serial;
} VbrInfo;

typedef struct {
    DWORD valid;
    DWORD is_pe32_plus;
    DWORD machine;
    DWORD subsystem;
    DWORD num_sections;
    DWORD section_align;
    DWORD file_align;
    DWORD size_of_headers;
    DWORD size_of_image;
    DWORD entry_rva;
    DWORD reloc_rva;
    DWORD reloc_size;
    DWORD checksum;
    QWORD image_base;
} PeInfo;

typedef struct {
    QWORD base;
    QWORD length;
    DWORD type;
    DWORD attrs;
} E820Entry;

typedef struct {
    DWORD memory_type;
    DWORD pad;
    QWORD base_page;
    QWORD page_count;
} NtMemDesc;

typedef struct {
    DWORD signature;
    DWORD version;
    DWORD machine;
    DWORD is_pe32_plus;
    QWORD winload_base;
    QWORD winload_entry;
    DWORD winload_size;
    DWORD boot_partition;
    QWORD bcd_base;
    DWORD bcd_size;
    DWORD mem_desc_count;
    QWORD total_usable_bytes;
    DWORD reloc_applied;
    DWORD flags;
    BYTE  app_path[128];
    BYTE  system_root[128];
    BYTE  preferred_locale[32];
    BYTE  boot_guid[40];
} LoaderParamBlock;

/* ---- Static state (avoids wasm32 64 KiB stack overflow) ---- */

static MbrInfo          g_mbr;
static GptInfo          g_gpt;
static GptEntryInfo     g_gpt_entries[GPT_MAX_ENTRIES];
static VbrInfo          g_vbr;
static PeInfo           g_pe;
static E820Entry        g_e820[E820_MAX_ENTRIES];
static DWORD            g_e820_count = 0;
static NtMemDesc        g_nt_desc[LPB_MAX_DESC];
static DWORD            g_nt_desc_count = 0;
static LoaderParamBlock g_lpb;
static DWORD            g_crc32_table[256];
static DWORD            g_crc32_ready = 0;
static BYTE             g_name_buf[HIVE_MAX_NAME];
static BYTE             g_elem_buf[512];
static BYTE             g_guid_buf[64];
static BYTE             g_arena[ARENA_SIZE];

/* Known GPT partition type GUIDs (mixed-endian on-disk byte order) */
/* EFI System Partition: C12A7328-F81F-11D2-BA4B-00A0C93EC93B */
static const BYTE k_gpt_efi_system[16] = {
    0x28, 0x73, 0x2A, 0xC1, 0x1F, 0xF8, 0xD2, 0x11,
    0xBA, 0x4B, 0x00, 0xA0, 0xC9, 0x3E, 0xC9, 0x3B
};
/* Microsoft Basic Data Partition: EBD0A0A2-B9E5-4433-87C0-68B6B72699C7 */
static const BYTE k_gpt_ms_basic_data[16] = {
    0xA2, 0xA0, 0xD0, 0xEB, 0xE5, 0xB9, 0x33, 0x44,
    0x87, 0xC0, 0x68, 0xB6, 0xB7, 0x26, 0x99, 0xC7
};

/* Well-known BCD object GUIDs (lowercase ASCII) */
static const BYTE k_guid_bootmgr[] = "{9dea862c-5cdd-4e70-acc1-f32b344d4795}";
static const BYTE k_guid_fwbootmgr[] = "{a5a30fa2-3d06-44dc-981a-c3437d7de341}";

/* ---- Low-level freestanding helpers (no libc imports) ---- */

INTERNAL void bm_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void bm_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int bm_eq(const BYTE *a, const BYTE *b, size_t n) {
    size_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) return 0;
    }
    return 1;
}

INTERNAL BYTE bm_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return (BYTE)(c + 32u);
    return c;
}

INTERNAL int bm_eq_ci(const BYTE *a, const BYTE *b, size_t n) {
    size_t i;
    for (i = 0; i < n; i++) {
        if (bm_lower(a[i]) != bm_lower(b[i])) return 0;
    }
    return 1;
}

INTERNAL size_t bm_strlen(const BYTE *s, size_t max_len) {
    size_t i = 0;
    while (i < max_len && s[i] != 0u) i++;
    return i;
}

INTERNAL WORD rd16le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd32le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL INT32 rdi32le(const BYTE *p) {
    return (INT32)rd32le(p);
}

INTERNAL QWORD rd64le(const BYTE *p) {
    return (QWORD)rd32le(p) | ((QWORD)rd32le(p + 4) << 32);
}

INTERNAL void wr32le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr64le(BYTE *p, QWORD v) {
    wr32le(p, (DWORD)(v & 0xFFFFFFFFULL));
    wr32le(p + 4, (DWORD)(v >> 32));
}

INTERNAL void bm_init_crc32(void) {
    DWORD i, j, c;
    if (g_crc32_ready) return;
    for (i = 0; i < 256u; i++) {
        c = i;
        for (j = 0; j < 8u; j++) {
            if (c & 1u) c = 0xEDB88320u ^ (c >> 1);
            else c >>= 1;
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

INTERNAL DWORD bm_crc32_update(DWORD crc, const BYTE *buf, size_t len) {
    size_t i;
    bm_init_crc32();
    for (i = 0; i < len; i++) {
        crc = g_crc32_table[(crc ^ buf[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

INTERNAL DWORD bm_crc32(const BYTE *buf, size_t len) {
    return bm_crc32_update(0xFFFFFFFFu, buf, len) ^ 0xFFFFFFFFu;
}

INTERNAL DWORD bm_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (DWORD)(c - (BYTE)'0');
    if (c >= (BYTE)'a' && c <= (BYTE)'f') return (DWORD)(c - (BYTE)'a' + 10u);
    if (c >= (BYTE)'A' && c <= (BYTE)'F') return (DWORD)(c - (BYTE)'A' + 10u);
    return 0xFFFFFFFFu;
}

INTERNAL void bm_format_hex8(DWORD val, BYTE out[8]) {
    static const BYTE hex[] = "0123456789abcdef";
    int i;
    for (i = 7; i >= 0; i--) {
        out[i] = hex[val & 0xFu];
        val >>= 4;
    }
}

INTERNAL int bm_utf16le_to_ascii(const BYTE *src, DWORD src_bytes,
                                 BYTE *dst, DWORD dst_cap, DWORD *out_len) {
    DWORD chars = src_bytes / 2u;
    DWORD i, n = 0;
    if (dst_cap == 0u) return BM_ERR_CAPACITY;
    for (i = 0; i < chars && n + 1u < dst_cap; i++) {
        WORD ch = rd16le(src + i * 2u);
        if (ch == 0u) break;
        dst[n++] = (ch < 128u) ? (BYTE)ch : (BYTE)'?';
    }
    dst[n] = 0u;
    if (out_len) *out_len = n;
    return BM_OK;
}

/* ---- Module metadata and scratch arena exports ---- */

WASM_EXPORT DWORD bootmgr_get_version(void) {
    return BOOTMGR_MODULE_VERSION;
}

WASM_EXPORT DWORD bootmgr_get_arena_ptr(void) {
    return (DWORD)(uintptr_t)g_arena;
}

WASM_EXPORT DWORD bootmgr_get_arena_size(void) {
    return ARENA_SIZE;
}

WASM_EXPORT DWORD bootmgr_crc32(const BYTE *buf, DWORD len) {
    if (!buf && len > 0u) return 0u;
    return bm_crc32(buf, (size_t)len);
}

/* ============================================================================
 * 1. MBR parser (446B code + 4x16B partition entries + 0xAA55 signature)
 * ============================================================================ */

WASM_EXPORT INT32 bootmgr_parse_mbr(const BYTE *sector, DWORD len) {
    DWORD i;
    bm_zero(&g_mbr, sizeof(g_mbr));
    g_mbr.active_index = -1;
    if (!sector) return BM_ERR_NULL;
    if (len < MBR_SECTOR_SIZE) return BM_ERR_SIZE;
    if (rd16le(sector + MBR_SIG_OFFSET) != MBR_SIGNATURE) {
        return BM_ERR_SIGNATURE;
    }

    g_mbr.valid = 1u;
    g_mbr.disk_signature = rd32le(sector + 440u);

    for (i = 0; i < MBR_PART_COUNT; i++) {
        const BYTE *e = sector + MBR_PART_OFFSET + i * MBR_PART_ENTRY_SIZE;
        BYTE status = e[0];
        BYTE ptype  = e[4];
        DWORD lba   = rd32le(e + 8);
        DWORD cnt   = rd32le(e + 12);

        g_mbr.parts[i].status = status;
        g_mbr.parts[i].type = ptype;
        g_mbr.parts[i].lba_start = lba;
        g_mbr.parts[i].sector_count = cnt;

        if (ptype == MBR_TYPE_GPT_PROTECTIVE) {
            g_mbr.is_protective_gpt = 1u;
        }
        if (status == 0x80u && ptype != MBR_TYPE_EMPTY && cnt > 0u &&
            g_mbr.active_index < 0) {
            g_mbr.active_index = (INT32)i;
            g_mbr.active_lba_start = lba;
            g_mbr.active_sector_count = cnt;
        }
    }
    return BM_OK;
}

WASM_EXPORT INT32 bootmgr_mbr_get_active_index(void) {
    return g_mbr.valid ? g_mbr.active_index : -1;
}

WASM_EXPORT DWORD bootmgr_mbr_is_gpt_protective(void) {
    return g_mbr.valid ? g_mbr.is_protective_gpt : 0u;
}

WASM_EXPORT DWORD bootmgr_mbr_get_disk_sig(void) {
    return g_mbr.valid ? g_mbr.disk_signature : 0u;
}

WASM_EXPORT DWORD bootmgr_mbr_get_part_type(DWORD idx) {
    if (!g_mbr.valid || idx >= MBR_PART_COUNT) return 0u;
    return (DWORD)g_mbr.parts[idx].type;
}

WASM_EXPORT DWORD bootmgr_mbr_get_part_lba(DWORD idx) {
    if (!g_mbr.valid || idx >= MBR_PART_COUNT) return 0u;
    return g_mbr.parts[idx].lba_start;
}

WASM_EXPORT DWORD bootmgr_mbr_get_part_sectors(DWORD idx) {
    if (!g_mbr.valid || idx >= MBR_PART_COUNT) return 0u;
    return g_mbr.parts[idx].sector_count;
}

WASM_EXPORT DWORD bootmgr_mbr_get_part_status(DWORD idx) {
    if (!g_mbr.valid || idx >= MBR_PART_COUNT) return 0u;
    return (DWORD)g_mbr.parts[idx].status;
}

/* ============================================================================
 * 2. GPT header and partition entry validator
 * ============================================================================ */

WASM_EXPORT INT32 bootmgr_parse_gpt(const BYTE *header, DWORD header_len,
                                    const BYTE *entries, DWORD entries_len) {
    DWORD hdr_size, stored_crc, calc_crc, num_entries, entry_size;
    DWORD stored_entries_crc, calc_entries_crc, i;
    DWORD zero_bytes;

    bm_zero(&g_gpt, sizeof(g_gpt));
    bm_zero(g_gpt_entries, sizeof(g_gpt_entries));
    g_gpt.efi_system_index = -1;
    g_gpt.basic_data_index = -1;

    if (!header) return BM_ERR_NULL;
    if (header_len < GPT_HEADER_MIN_SIZE) return BM_ERR_SIZE;

    if (rd32le(header + 0u) != GPT_SIG_LO ||
        rd32le(header + 4u) != GPT_SIG_HI) {
        return BM_ERR_SIGNATURE;
    }

    hdr_size = rd32le(header + 12u);
    if (hdr_size < GPT_HEADER_MIN_SIZE || hdr_size > header_len) {
        return BM_ERR_SIZE;
    }

    stored_crc = rd32le(header + 16u);
    /* Compute CRC32 with header CRC field (bytes 16..19) treated as zero */
    calc_crc = 0xFFFFFFFFu;
    calc_crc = bm_crc32_update(calc_crc, header, 16u);
    zero_bytes = 0u;
    calc_crc = bm_crc32_update(calc_crc, (const BYTE *)&zero_bytes, 4u);
    if (hdr_size > 20u) {
        calc_crc = bm_crc32_update(calc_crc, header + 20u, (size_t)(hdr_size - 20u));
    }
    calc_crc ^= 0xFFFFFFFFu;

    g_gpt.revision = rd32le(header + 8u);
    g_gpt.header_size = hdr_size;
    g_gpt.header_crc_ok = (calc_crc == stored_crc) ? 1u : 0u;
    g_gpt.current_lba = rd64le(header + 24u);
    g_gpt.backup_lba = rd64le(header + 32u);
    g_gpt.first_usable_lba = rd64le(header + 40u);
    g_gpt.last_usable_lba = rd64le(header + 48u);
    bm_copy(g_gpt.disk_guid, header + 56u, 16u);
    g_gpt.part_entries_lba = rd64le(header + 72u);
    num_entries = rd32le(header + 80u);
    entry_size = rd32le(header + 84u);
    stored_entries_crc = rd32le(header + 88u);

    if (!g_gpt.header_crc_ok) return BM_ERR_CRC;
    if (entry_size < GPT_ENTRY_MIN_SIZE || (entry_size & 7u) != 0u) {
        return BM_ERR_FORMAT;
    }

    g_gpt.num_part_entries = num_entries;
    g_gpt.size_part_entry = entry_size;

    if (entries && num_entries > 0u) {
        QWORD total_needed = (QWORD)num_entries * (QWORD)entry_size;
        if (total_needed > (QWORD)entries_len) return BM_ERR_SIZE;

        calc_entries_crc = bm_crc32(entries, (size_t)total_needed);
        g_gpt.entries_crc_ok = (calc_entries_crc == stored_entries_crc) ? 1u : 0u;
        if (!g_gpt.entries_crc_ok) return BM_ERR_CRC;

        for (i = 0; i < num_entries && i < GPT_MAX_ENTRIES; i++) {
            const BYTE *e = entries + (size_t)i * (size_t)entry_size;
            GptEntryInfo *dst = &g_gpt_entries[i];
            DWORD k, all_zero = 1u;

            for (k = 0; k < 16u; k++) {
                if (e[k] != 0u) {
                    all_zero = 0u;
                    break;
                }
            }
            if (all_zero) continue;

            bm_copy(dst->type_guid, e, 16u);
            bm_copy(dst->unique_guid, e + 16u, 16u);
            dst->first_lba = rd64le(e + 32u);
            dst->last_lba = rd64le(e + 40u);
            dst->attributes = rd64le(e + 48u);

            if (bm_eq(e, k_gpt_efi_system, 16u)) {
                dst->is_efi_system = 1u;
                if (g_gpt.efi_system_index < 0) {
                    g_gpt.efi_system_index = (INT32)i;
                }
            }
            if (bm_eq(e, k_gpt_ms_basic_data, 16u)) {
                dst->is_ms_basic_data = 1u;
                if (g_gpt.basic_data_index < 0) {
                    g_gpt.basic_data_index = (INT32)i;
                }
            }
        }
    }

    g_gpt.valid = 1u;
    return BM_OK;
}

WASM_EXPORT INT32 bootmgr_gpt_get_efi_index(void) {
    return g_gpt.valid ? g_gpt.efi_system_index : -1;
}

WASM_EXPORT INT32 bootmgr_gpt_get_basic_data_index(void) {
    return g_gpt.valid ? g_gpt.basic_data_index : -1;
}

WASM_EXPORT QWORD bootmgr_gpt_get_entry_first_lba(DWORD idx) {
    if (!g_gpt.valid || idx >= GPT_MAX_ENTRIES) return 0ULL;
    return g_gpt_entries[idx].first_lba;
}

WASM_EXPORT QWORD bootmgr_gpt_get_entry_last_lba(DWORD idx) {
    if (!g_gpt.valid || idx >= GPT_MAX_ENTRIES) return 0ULL;
    return g_gpt_entries[idx].last_lba;
}

WASM_EXPORT DWORD bootmgr_gpt_get_num_entries(void) {
    return g_gpt.valid ? g_gpt.num_part_entries : 0u;
}

WASM_EXPORT DWORD bootmgr_gpt_header_crc_ok(void) {
    return g_gpt.header_crc_ok;
}

WASM_EXPORT DWORD bootmgr_gpt_entries_crc_ok(void) {
    return g_gpt.entries_crc_ok;
}

/* ============================================================================
 * 3. NTFS / FAT32 VBR (Volume Boot Record) reader
 * ============================================================================ */

WASM_EXPORT INT32 bootmgr_parse_vbr(const BYTE *sector, DWORD len) {
    DWORD bps, spc, tot16, tot32;
    bm_zero(&g_vbr, sizeof(g_vbr));
    if (!sector) return BM_ERR_NULL;
    if (len < VBR_MIN_SIZE) return BM_ERR_SIZE;
    if (rd16le(sector + MBR_SIG_OFFSET) != MBR_SIGNATURE) {
        return BM_ERR_SIGNATURE;
    }

    bm_copy(g_vbr.oem_id, sector + 3u, 8u);
    g_vbr.oem_id[8] = 0u;

    bps = (DWORD)rd16le(sector + 11u);
    spc = (DWORD)sector[13u];
    if (bps != 512u && bps != 1024u && bps != 2048u && bps != 4096u) {
        return BM_ERR_FORMAT;
    }
    if (spc == 0u || (spc & (spc - 1u)) != 0u) {
        return BM_ERR_FORMAT;
    }

    g_vbr.bytes_per_sector = bps;
    g_vbr.sectors_per_cluster = spc;
    g_vbr.reserved_sectors = (DWORD)rd16le(sector + 14u);
    g_vbr.fat_count = (DWORD)sector[16u];
    g_vbr.hidden_sectors = rd32le(sector + 28u);

    if (bm_eq(sector + 3u, (const BYTE *)"NTFS    ", 8u)) {
        g_vbr.fs_type = VBR_FS_NTFS;
        g_vbr.total_sectors = rd64le(sector + 40u);
        g_vbr.ntfs_mft_cluster = rd64le(sector + 48u);
        g_vbr.ntfs_mft_mirror_cluster = rd64le(sector + 56u);
        g_vbr.volume_serial = rd64le(sector + 72u);
        return BM_OK;
    }

    /* Check FAT32 signature ("FAT32   " at offset 82, root entries == 0, fat16 == 0) */
    if (rd16le(sector + 17u) == 0u && rd16le(sector + 22u) == 0u &&
        bm_eq(sector + 82u, (const BYTE *)"FAT32   ", 8u)) {
        g_vbr.fs_type = VBR_FS_FAT32;
        tot16 = (DWORD)rd16le(sector + 19u);
        tot32 = rd32le(sector + 32u);
        g_vbr.total_sectors = (tot16 != 0u) ? (QWORD)tot16 : (QWORD)tot32;
        g_vbr.fat32_sectors_per_fat = rd32le(sector + 36u);
        g_vbr.fat32_root_cluster = rd32le(sector + 44u);
        g_vbr.volume_serial = (QWORD)rd32le(sector + 67u);
        return BM_OK;
    }

    return BM_ERR_UNSUPPORTED;
}

WASM_EXPORT DWORD bootmgr_vbr_get_fs_type(void)        { return g_vbr.fs_type; }
WASM_EXPORT DWORD bootmgr_vbr_get_bps(void)            { return g_vbr.bytes_per_sector; }
WASM_EXPORT DWORD bootmgr_vbr_get_spc(void)            { return g_vbr.sectors_per_cluster; }
WASM_EXPORT DWORD bootmgr_vbr_get_hidden_sectors(void) { return g_vbr.hidden_sectors; }
WASM_EXPORT DWORD bootmgr_vbr_get_reserved(void)       { return g_vbr.reserved_sectors; }
WASM_EXPORT DWORD bootmgr_vbr_get_fat32_root(void)     { return g_vbr.fat32_root_cluster; }
WASM_EXPORT DWORD bootmgr_vbr_get_fat32_spf(void)      { return g_vbr.fat32_sectors_per_fat; }
WASM_EXPORT QWORD bootmgr_vbr_get_ntfs_mft(void)       { return g_vbr.ntfs_mft_cluster; }
WASM_EXPORT QWORD bootmgr_vbr_get_total_sectors(void)  { return g_vbr.total_sectors; }
WASM_EXPORT QWORD bootmgr_vbr_get_serial(void)         { return g_vbr.volume_serial; }

WASM_EXPORT DWORD bootmgr_vbr_copy_oem(BYTE *out, DWORD cap) {
    DWORD i = 0;
    if (!out || cap == 0u) return 0u;
    while (i < 8u && i + 1u < cap) {
        out[i] = g_vbr.oem_id[i];
        i++;
    }
    out[i] = 0u;
    return i;
}

/* ============================================================================
 * 4. BCD Registry Hive Parser (regf / hbin / nk / vk / lf / lh / li / ri)
 * ============================================================================ */

INTERNAL DWORD hive_regf_checksum(const BYTE *hive) {
    DWORD sum = 0u, i;
    for (i = 0; i < 127u; i++) {
        sum ^= rd32le(hive + i * 4u);
    }
    if (sum == 0xFFFFFFFFu) return 0xFFFFFFFEu;
    if (sum == 0u) return 1u;
    return sum;
}

WASM_EXPORT INT32 bootmgr_bcd_validate_hive(const BYTE *hive, DWORD len) {
    DWORD seq1, seq2, bins_size, root_off, stored_sum, calc_sum;
    DWORD pos;
    if (!hive) return BM_ERR_NULL;
    if (len < REGF_HEADER_SIZE + 32u) return BM_ERR_SIZE;
    if (rd32le(hive + 0u) != REGF_SIGNATURE) return BM_ERR_SIGNATURE;

    seq1 = rd32le(hive + 4u);
    seq2 = rd32le(hive + 8u);
    if (seq1 != seq2) return BM_ERR_FORMAT;

    stored_sum = rd32le(hive + REGF_CHECKSUM_OFFSET);
    calc_sum = hive_regf_checksum(hive);
    if (stored_sum != calc_sum) return BM_ERR_CRC;

    root_off = rd32le(hive + REGF_ROOT_CELL_OFFSET);
    bins_size = rd32le(hive + REGF_BINS_SIZE_OFFSET);
    if (bins_size == 0u || REGF_HEADER_SIZE + bins_size > len) {
        return BM_ERR_BOUNDS;
    }
    if (root_off >= bins_size) return BM_ERR_BOUNDS;

    /* Verify at least the first hbin block header */
    pos = REGF_HEADER_SIZE;
    if (rd32le(hive + pos) != HBIN_SIGNATURE) return BM_ERR_SIGNATURE;
    return BM_OK;
}

INTERNAL const BYTE *hive_cell_payload(const BYTE *hive, DWORD hive_len,
                                       DWORD rel_off, DWORD *out_payload_len) {
    QWORD abs_off;
    INT32 raw_size;
    DWORD cell_size;
    if (rel_off == HIVE_INVALID_OFFSET) return NULL;
    abs_off = (QWORD)REGF_HEADER_SIZE + (QWORD)rel_off;
    if (abs_off + 8ULL > (QWORD)hive_len) return NULL;
    raw_size = rdi32le(hive + (size_t)abs_off);
    if (raw_size >= 0) return NULL; /* free or zero-size cell */
    if (raw_size == (-2147483647 - 1)) return NULL;
    cell_size = (DWORD)(-raw_size);
    if (cell_size < 8u || abs_off + (QWORD)cell_size > (QWORD)hive_len) {
        return NULL;
    }
    if (out_payload_len) *out_payload_len = cell_size - 4u;
    return hive + (size_t)abs_off + 4u;
}

INTERNAL int hive_nk_name_matches(const BYTE *nk, DWORD nk_len,
                                  const BYTE *target, DWORD target_len) {
    WORD flags, name_len;
    if (nk_len < 76u) return 0;
    if (rd16le(nk) != HIVE_CELL_NK) return 0;
    flags = rd16le(nk + 2u);
    name_len = rd16le(nk + 72u);
    if (76u + (DWORD)name_len > nk_len) return 0;

    if (flags & 0x0020u) {
        /* Compressed ASCII name */
        if ((DWORD)name_len != target_len) return 0;
        return bm_eq_ci(nk + 76u, target, (size_t)target_len);
    } else {
        /* UTF-16LE name */
        DWORD chars = (DWORD)name_len / 2u;
        DWORD i;
        if (chars != target_len) return 0;
        for (i = 0; i < chars; i++) {
            WORD ch = rd16le(nk + 76u + i * 2u);
            if (ch >= 128u) return 0;
            if (bm_lower((BYTE)ch) != bm_lower(target[i])) return 0;
        }
        return 1;
    }
}

INTERNAL DWORD hive_find_subkey_in_list(const BYTE *hive, DWORD hive_len,
                                        DWORD list_off, const BYTE *name,
                                        DWORD name_len, DWORD depth) {
    DWORD list_len = 0, count, i;
    const BYTE *lst;
    WORD sig;

    if (depth > HIVE_MAX_DEPTH) return HIVE_INVALID_OFFSET;
    lst = hive_cell_payload(hive, hive_len, list_off, &list_len);
    if (!lst || list_len < 4u) return HIVE_INVALID_OFFSET;

    sig = rd16le(lst);
    count = (DWORD)rd16le(lst + 2u);

    if (sig == HIVE_CELL_LF || sig == HIVE_CELL_LH) {
        if (4u + (QWORD)count * 8ULL > (QWORD)list_len) return HIVE_INVALID_OFFSET;
        for (i = 0; i < count; i++) {
            DWORD nk_off = rd32le(lst + 4u + i * 8u);
            DWORD nk_len = 0;
            const BYTE *nk = hive_cell_payload(hive, hive_len, nk_off, &nk_len);
            if (nk && hive_nk_name_matches(nk, nk_len, name, name_len)) {
                return nk_off;
            }
        }
        return HIVE_INVALID_OFFSET;
    }

    if (sig == HIVE_CELL_LI) {
        if (4u + (QWORD)count * 4ULL > (QWORD)list_len) return HIVE_INVALID_OFFSET;
        for (i = 0; i < count; i++) {
            DWORD nk_off = rd32le(lst + 4u + i * 4u);
            DWORD nk_len = 0;
            const BYTE *nk = hive_cell_payload(hive, hive_len, nk_off, &nk_len);
            if (nk && hive_nk_name_matches(nk, nk_len, name, name_len)) {
                return nk_off;
            }
        }
        return HIVE_INVALID_OFFSET;
    }

    if (sig == HIVE_CELL_RI) {
        if (4u + (QWORD)count * 4ULL > (QWORD)list_len) return HIVE_INVALID_OFFSET;
        for (i = 0; i < count; i++) {
            DWORD sub_list = rd32le(lst + 4u + i * 4u);
            DWORD found = hive_find_subkey_in_list(hive, hive_len, sub_list,
                                                   name, name_len, depth + 1u);
            if (found != HIVE_INVALID_OFFSET) return found;
        }
        return HIVE_INVALID_OFFSET;
    }

    return HIVE_INVALID_OFFSET;
}

INTERNAL DWORD hive_find_subkey(const BYTE *hive, DWORD hive_len,
                                DWORD parent_nk_off, const BYTE *name,
                                DWORD name_len) {
    DWORD nk_len = 0, sub_count, sub_list_off;
    const BYTE *nk = hive_cell_payload(hive, hive_len, parent_nk_off, &nk_len);
    if (!nk || nk_len < 76u || rd16le(nk) != HIVE_CELL_NK) {
        return HIVE_INVALID_OFFSET;
    }
    sub_count = rd32le(nk + 20u);
    sub_list_off = rd32le(nk + 28u);
    if (sub_count == 0u || sub_list_off == HIVE_INVALID_OFFSET) {
        return HIVE_INVALID_OFFSET;
    }
    return hive_find_subkey_in_list(hive, hive_len, sub_list_off,
                                    name, name_len, 0u);
}

INTERNAL int hive_read_value(const BYTE *hive, DWORD hive_len,
                             DWORD nk_off, const BYTE *val_name,
                             DWORD val_name_len, BYTE *out, DWORD out_cap,
                             DWORD *out_len, DWORD *out_type) {
    DWORD nk_len = 0, val_count, val_list_off, vl_len = 0, i;
    const BYTE *nk, *vl;

    nk = hive_cell_payload(hive, hive_len, nk_off, &nk_len);
    if (!nk || nk_len < 76u || rd16le(nk) != HIVE_CELL_NK) {
        return BM_ERR_FORMAT;
    }
    val_count = rd32le(nk + 36u);
    val_list_off = rd32le(nk + 40u);
    if (val_count == 0u || val_list_off == HIVE_INVALID_OFFSET) {
        return BM_ERR_NOT_FOUND;
    }
    vl = hive_cell_payload(hive, hive_len, val_list_off, &vl_len);
    if (!vl || (QWORD)val_count * 4ULL > (QWORD)vl_len) {
        return BM_ERR_BOUNDS;
    }

    for (i = 0; i < val_count; i++) {
        DWORD vk_off = rd32le(vl + i * 4u);
        DWORD vk_len = 0;
        const BYTE *vk = hive_cell_payload(hive, hive_len, vk_off, &vk_len);
        WORD nlen, flags;
        DWORD dlen, doff, dtype;
        int matched = 0;

        if (!vk || vk_len < 20u || rd16le(vk) != HIVE_CELL_VK) continue;
        nlen = rd16le(vk + 2u);
        dlen = rd32le(vk + 4u);
        doff = rd32le(vk + 8u);
        dtype = rd32le(vk + 12u);
        flags = rd16le(vk + 16u);
        if (20u + (DWORD)nlen > vk_len) continue;

        if (nlen == 0u && val_name_len == 0u) {
            matched = 1;
        } else if (flags & 0x0001u) {
            if ((DWORD)nlen == val_name_len &&
                bm_eq_ci(vk + 20u, val_name, (size_t)val_name_len)) {
                matched = 1;
            }
        } else if ((DWORD)nlen / 2u == val_name_len) {
            DWORD k;
            matched = 1;
            for (k = 0; k < val_name_len; k++) {
                WORD ch = rd16le(vk + 20u + k * 2u);
                if (ch >= 128u || bm_lower((BYTE)ch) != bm_lower(val_name[k])) {
                    matched = 0;
                    break;
                }
            }
        }

        if (!matched) continue;

        if (dlen & 0x80000000u) {
            /* Inline resident data (up to 4 bytes) */
            DWORD rlen = dlen & 0x7FFFFFFFu;
            if (rlen > 4u) rlen = 4u;
            if (out && out_cap > 0u) {
                DWORD copy_n = (rlen < out_cap) ? rlen : out_cap;
                bm_copy(out, vk + 8u, (size_t)copy_n);
            }
            if (out_len) *out_len = rlen;
            if (out_type) *out_type = dtype;
            return BM_OK;
        } else {
            DWORD data_cell_len = 0;
            const BYTE *data = hive_cell_payload(hive, hive_len, doff, &data_cell_len);
            if (!data || dlen > data_cell_len) return BM_ERR_BOUNDS;
            if (out && out_cap > 0u) {
                DWORD copy_n = (dlen < out_cap) ? dlen : out_cap;
                bm_copy(out, data, (size_t)copy_n);
            }
            if (out_len) *out_len = dlen;
            if (out_type) *out_type = dtype;
            return BM_OK;
        }
    }
    return BM_ERR_NOT_FOUND;
}

INTERNAL DWORD bcd_find_object_nk(const BYTE *hive, DWORD hive_len,
                                  const BYTE *guid_str, DWORD guid_len) {
    DWORD root_off, objects_off;
    if (bootmgr_bcd_validate_hive(hive, hive_len) != BM_OK) {
        return HIVE_INVALID_OFFSET;
    }
    root_off = rd32le(hive + REGF_ROOT_CELL_OFFSET);
    objects_off = hive_find_subkey(hive, hive_len, root_off,
                                   (const BYTE *)"Objects", 7u);
    if (objects_off == HIVE_INVALID_OFFSET) return HIVE_INVALID_OFFSET;
    return hive_find_subkey(hive, hive_len, objects_off, guid_str, guid_len);
}

INTERNAL INT32 bcd_read_element_raw(const BYTE *hive, DWORD hive_len,
                                    const BYTE *guid_str, DWORD guid_len,
                                    DWORD elem_type, BYTE *out, DWORD out_cap,
                                    DWORD *out_len, DWORD *out_type) {
    DWORD obj_off, elems_off, elem_off;
    BYTE elem_name[8];

    obj_off = bcd_find_object_nk(hive, hive_len, guid_str, guid_len);
    if (obj_off == HIVE_INVALID_OFFSET) return BM_ERR_NOT_FOUND;

    elems_off = hive_find_subkey(hive, hive_len, obj_off,
                                 (const BYTE *)"Elements", 8u);
    if (elems_off == HIVE_INVALID_OFFSET) return BM_ERR_NOT_FOUND;

    bm_format_hex8(elem_type, elem_name);
    elem_off = hive_find_subkey(hive, hive_len, elems_off, elem_name, 8u);
    if (elem_off == HIVE_INVALID_OFFSET) return BM_ERR_NOT_FOUND;

    return hive_read_value(hive, hive_len, elem_off,
                           (const BYTE *)"Element", 7u,
                           out, out_cap, out_len, out_type);
}

INTERNAL INT32 bcd_resolve_alias(const BYTE *hive, DWORD hive_len,
                                 const BYTE *alias, DWORD alias_len,
                                 BYTE *out_guid, DWORD out_cap, DWORD *out_len) {
    if (alias_len == 9u && bm_eq_ci(alias, (const BYTE *)"{bootmgr}", 9u)) {
        DWORD n = (DWORD)(sizeof(k_guid_bootmgr) - 1u);
        if (n + 1u > out_cap) return BM_ERR_CAPACITY;
        bm_copy(out_guid, k_guid_bootmgr, (size_t)n);
        out_guid[n] = 0u;
        if (out_len) *out_len = n;
        return BM_OK;
    }
    if (alias_len == 11u && bm_eq_ci(alias, (const BYTE *)"{fwbootmgr}", 11u)) {
        DWORD n = (DWORD)(sizeof(k_guid_fwbootmgr) - 1u);
        if (n + 1u > out_cap) return BM_ERR_CAPACITY;
        bm_copy(out_guid, k_guid_fwbootmgr, (size_t)n);
        out_guid[n] = 0u;
        if (out_len) *out_len = n;
        return BM_OK;
    }
    if ((alias_len == 9u && bm_eq_ci(alias, (const BYTE *)"{default}", 9u)) ||
        (alias_len == 9u && bm_eq_ci(alias, (const BYTE *)"{current}", 9u))) {
        DWORD raw_len = 0, dtype = 0, ascii_len = 0;
        INT32 rc = bcd_read_element_raw(
            hive, hive_len,
            k_guid_bootmgr, (DWORD)(sizeof(k_guid_bootmgr) - 1u),
            BCD_ELEM_BOOTMGR_DEFAULT,
            g_elem_buf, (DWORD)sizeof(g_elem_buf), &raw_len, &dtype);
        if (rc != BM_OK) return rc;
        rc = bm_utf16le_to_ascii(g_elem_buf, raw_len, out_guid, out_cap, &ascii_len);
        if (rc != BM_OK) return rc;
        if (out_len) *out_len = ascii_len;
        return BM_OK;
    }
    if (alias_len + 1u > out_cap) return BM_ERR_CAPACITY;
    bm_copy(out_guid, alias, (size_t)alias_len);
    out_guid[alias_len] = 0u;
    if (out_len) *out_len = alias_len;
    return BM_OK;
}

WASM_EXPORT INT32 bootmgr_bcd_find_object(const BYTE *hive, DWORD hive_len,
                                          const BYTE *guid_or_alias,
                                          DWORD guid_len) {
    DWORD resolved_len = 0;
    INT32 rc;
    DWORD nk_off;
    if (!hive || !guid_or_alias || guid_len == 0u) return BM_ERR_NULL;
    rc = bcd_resolve_alias(hive, hive_len, guid_or_alias, guid_len,
                           g_guid_buf, (DWORD)sizeof(g_guid_buf), &resolved_len);
    if (rc != BM_OK) return rc;
    nk_off = bcd_find_object_nk(hive, hive_len, g_guid_buf, resolved_len);
    if (nk_off == HIVE_INVALID_OFFSET) return BM_ERR_NOT_FOUND;
    return (INT32)nk_off;
}

WASM_EXPORT INT32 bootmgr_bcd_read_element(const BYTE *hive, DWORD hive_len,
                                           const BYTE *guid_or_alias,
                                           DWORD guid_len,
                                           DWORD elem_type,
                                           BYTE *out_buf, DWORD out_cap) {
    DWORD resolved_len = 0, raw_len = 0, dtype = 0;
    INT32 rc;
    if (!hive || !guid_or_alias || guid_len == 0u) return BM_ERR_NULL;
    rc = bcd_resolve_alias(hive, hive_len, guid_or_alias, guid_len,
                           g_guid_buf, (DWORD)sizeof(g_guid_buf), &resolved_len);
    if (rc != BM_OK) return rc;
    rc = bcd_read_element_raw(hive, hive_len, g_guid_buf, resolved_len,
                              elem_type, out_buf, out_cap, &raw_len, &dtype);
    if (rc != BM_OK) return rc;
    return (INT32)raw_len;
}

WASM_EXPORT INT32 bootmgr_bcd_read_string(const BYTE *hive, DWORD hive_len,
                                          const BYTE *guid_or_alias,
                                          DWORD guid_len,
                                          DWORD elem_type,
                                          BYTE *out_ascii, DWORD out_cap) {
    DWORD resolved_len = 0, raw_len = 0, dtype = 0, ascii_len = 0;
    INT32 rc;
    if (!hive || !guid_or_alias || !out_ascii || guid_len == 0u || out_cap == 0u) {
        return BM_ERR_NULL;
    }
    rc = bcd_resolve_alias(hive, hive_len, guid_or_alias, guid_len,
                           g_guid_buf, (DWORD)sizeof(g_guid_buf), &resolved_len);
    if (rc != BM_OK) return rc;
    rc = bcd_read_element_raw(hive, hive_len, g_guid_buf, resolved_len,
                              elem_type, g_elem_buf, (DWORD)sizeof(g_elem_buf),
                              &raw_len, &dtype);
    if (rc != BM_OK) return rc;
    rc = bm_utf16le_to_ascii(g_elem_buf, raw_len, out_ascii, out_cap, &ascii_len);
    if (rc != BM_OK) return rc;
    return (INT32)ascii_len;
}

WASM_EXPORT INT32 bootmgr_bcd_get_timeout(const BYTE *hive, DWORD hive_len) {
    DWORD raw_len = 0, dtype = 0;
    INT32 rc;
    if (!hive) return BM_ERR_NULL;
    rc = bcd_read_element_raw(
        hive, hive_len,
        k_guid_bootmgr, (DWORD)(sizeof(k_guid_bootmgr) - 1u),
        BCD_ELEM_BOOTMGR_TIMEOUT,
        g_elem_buf, (DWORD)sizeof(g_elem_buf), &raw_len, &dtype);
    if (rc != BM_OK) return rc;
    if (raw_len < 4u) return BM_ERR_SIZE;
    return (INT32)rd32le(g_elem_buf);
}

/* ============================================================================
 * 5. PE32/PE32+ winload.exe / winload.efi validator, mapper, and relocator
 * ============================================================================ */

WASM_EXPORT INT32 bootmgr_pe_validate(const BYTE *img, DWORD img_len) {
    DWORD e_lfanew, fh_off, opt_off, sec_off;
    WORD machine, num_sec, opt_size, magic, subsys;
    DWORD num_rva;
    bm_zero(&g_pe, sizeof(g_pe));

    if (!img) return BM_ERR_NULL;
    if (img_len < 64u) return BM_ERR_SIZE;
    if (rd16le(img) != PE_DOS_SIGNATURE) return BM_ERR_SIGNATURE;

    e_lfanew = rd32le(img + 60u);
    if (e_lfanew < 64u || (QWORD)e_lfanew + 24ULL > (QWORD)img_len) {
        return BM_ERR_BOUNDS;
    }
    if (rd32le(img + e_lfanew) != PE_NT_SIGNATURE) return BM_ERR_SIGNATURE;

    fh_off = e_lfanew + 4u;
    machine = rd16le(img + fh_off);
    num_sec = rd16le(img + fh_off + 2u);
    opt_size = rd16le(img + fh_off + 16u);
    if (num_sec == 0u || num_sec > PE_MAX_SECTIONS) return BM_ERR_FORMAT;

    opt_off = fh_off + 20u;
    if ((QWORD)opt_off + (QWORD)opt_size > (QWORD)img_len) return BM_ERR_BOUNDS;
    if (opt_size < PE_OPT32_FIXED_SIZE) return BM_ERR_SIZE;

    magic = rd16le(img + opt_off);
    if (magic == PE_OPT_MAGIC_PE32) {
        g_pe.is_pe32_plus = 0u;
        g_pe.entry_rva = rd32le(img + opt_off + 16u);
        g_pe.image_base = (QWORD)rd32le(img + opt_off + 28u);
        g_pe.section_align = rd32le(img + opt_off + 32u);
        g_pe.file_align = rd32le(img + opt_off + 36u);
        g_pe.size_of_image = rd32le(img + opt_off + 56u);
        g_pe.size_of_headers = rd32le(img + opt_off + 60u);
        g_pe.checksum = rd32le(img + opt_off + 64u);
        subsys = rd16le(img + opt_off + 68u);
        num_rva = rd32le(img + opt_off + 92u);
        if (num_rva > PE_DIR_BASERELOC &&
            (DWORD)opt_size >= PE_OPT32_FIXED_SIZE + (PE_DIR_BASERELOC + 1u) * 8u) {
            DWORD dd = opt_off + PE_OPT32_FIXED_SIZE + PE_DIR_BASERELOC * 8u;
            g_pe.reloc_rva = rd32le(img + dd);
            g_pe.reloc_size = rd32le(img + dd + 4u);
        }
    } else if (magic == PE_OPT_MAGIC_PE32PLUS) {
        if (opt_size < PE_OPT64_FIXED_SIZE) return BM_ERR_SIZE;
        g_pe.is_pe32_plus = 1u;
        g_pe.entry_rva = rd32le(img + opt_off + 16u);
        g_pe.image_base = rd64le(img + opt_off + 24u);
        g_pe.section_align = rd32le(img + opt_off + 32u);
        g_pe.file_align = rd32le(img + opt_off + 36u);
        g_pe.size_of_image = rd32le(img + opt_off + 56u);
        g_pe.size_of_headers = rd32le(img + opt_off + 60u);
        g_pe.checksum = rd32le(img + opt_off + 64u);
        subsys = rd16le(img + opt_off + 68u);
        num_rva = rd32le(img + opt_off + 108u);
        if (num_rva > PE_DIR_BASERELOC &&
            (DWORD)opt_size >= PE_OPT64_FIXED_SIZE + (PE_DIR_BASERELOC + 1u) * 8u) {
            DWORD dd = opt_off + PE_OPT64_FIXED_SIZE + PE_DIR_BASERELOC * 8u;
            g_pe.reloc_rva = rd32le(img + dd);
            g_pe.reloc_size = rd32le(img + dd + 4u);
        }
    } else {
        return BM_ERR_FORMAT;
    }

    sec_off = opt_off + (DWORD)opt_size;
    if ((QWORD)sec_off + (QWORD)num_sec * PE_SECTION_HEADER_SIZE > (QWORD)img_len) {
        return BM_ERR_BOUNDS;
    }
    if (g_pe.size_of_image == 0u || g_pe.size_of_headers > g_pe.size_of_image) {
        return BM_ERR_FORMAT;
    }

    g_pe.machine = (DWORD)machine;
    g_pe.subsystem = (DWORD)subsys;
    g_pe.num_sections = (DWORD)num_sec;
    g_pe.valid = 1u;
    return BM_OK;
}

WASM_EXPORT DWORD bootmgr_pe_is_pe32_plus(void)    { return g_pe.is_pe32_plus; }
WASM_EXPORT DWORD bootmgr_pe_get_machine(void)     { return g_pe.machine; }
WASM_EXPORT DWORD bootmgr_pe_get_subsystem(void)   { return g_pe.subsystem; }
WASM_EXPORT DWORD bootmgr_pe_get_sections(void)    { return g_pe.num_sections; }
WASM_EXPORT DWORD bootmgr_pe_get_image_size(void)  { return g_pe.size_of_image; }
WASM_EXPORT DWORD bootmgr_pe_get_entry_rva(void)   { return g_pe.entry_rva; }
WASM_EXPORT QWORD bootmgr_pe_get_image_base(void)  { return g_pe.image_base; }
WASM_EXPORT DWORD bootmgr_pe_get_reloc_rva(void)   { return g_pe.reloc_rva; }
WASM_EXPORT DWORD bootmgr_pe_get_reloc_size(void)  { return g_pe.reloc_size; }

WASM_EXPORT INT32 bootmgr_pe_map_and_reloc(const BYTE *src, DWORD src_len,
                                           BYTE *dst, DWORD dst_cap,
                                           QWORD load_base,
                                           DWORD *out_relocs_applied) {
    DWORD e_lfanew, fh_off, opt_off, sec_off, i;
    WORD opt_size, num_sec;
    DWORD hdr_copy, reloc_applied = 0u;
    INT32 rc;

    rc = bootmgr_pe_validate(src, src_len);
    if (rc != BM_OK) return rc;
    if (!dst) return BM_ERR_NULL;
    if (dst_cap < g_pe.size_of_image) return BM_ERR_CAPACITY;

    bm_zero(dst, (size_t)g_pe.size_of_image);

    /* Copy PE headers */
    hdr_copy = g_pe.size_of_headers;
    if (hdr_copy > src_len) hdr_copy = src_len;
    if (hdr_copy > g_pe.size_of_image) hdr_copy = g_pe.size_of_image;
    bm_copy(dst, src, (size_t)hdr_copy);

    e_lfanew = rd32le(src + 60u);
    fh_off = e_lfanew + 4u;
    num_sec = rd16le(src + fh_off + 2u);
    opt_size = rd16le(src + fh_off + 16u);
    opt_off = fh_off + 20u;
    sec_off = opt_off + (DWORD)opt_size;

    /* Map each section from PointerToRawData to VirtualAddress */
    for (i = 0; i < (DWORD)num_sec; i++) {
        const BYTE *sh = src + sec_off + i * PE_SECTION_HEADER_SIZE;
        DWORD virt_size = rd32le(sh + 8u);
        DWORD virt_addr = rd32le(sh + 12u);
        DWORD raw_size  = rd32le(sh + 16u);
        DWORD raw_ptr   = rd32le(sh + 20u);
        DWORD copy_size = raw_size;

        if (raw_size == 0u) continue;
        if (virt_size > 0u && copy_size > virt_size) copy_size = virt_size;
        if ((QWORD)raw_ptr + (QWORD)copy_size > (QWORD)src_len) {
            return BM_ERR_BOUNDS;
        }
        if ((QWORD)virt_addr + (QWORD)copy_size > (QWORD)g_pe.size_of_image) {
            return BM_ERR_BOUNDS;
        }
        bm_copy(dst + virt_addr, src + raw_ptr, (size_t)copy_size);
    }

    /* Apply base relocations if load_base differs from preferred ImageBase */
    if (load_base != g_pe.image_base &&
        g_pe.reloc_rva != 0u && g_pe.reloc_size >= 8u) {
        QWORD delta = load_base - g_pe.image_base;
        DWORD pos = g_pe.reloc_rva;
        DWORD end;
        if ((QWORD)pos + (QWORD)g_pe.reloc_size > (QWORD)g_pe.size_of_image) {
            return BM_ERR_BOUNDS;
        }
        end = pos + g_pe.reloc_size;
        while (pos + 8u <= end) {
            DWORD page_rva = rd32le(dst + pos);
            DWORD blk_size = rd32le(dst + pos + 4u);
            DWORD entry_count, j;
            if (blk_size < 8u || pos + blk_size > end) break;
            if (page_rva == 0u && blk_size == 8u) break;
            entry_count = (blk_size - 8u) / 2u;
            for (j = 0; j < entry_count; j++) {
                WORD entry = rd16le(dst + pos + 8u + j * 2u);
                WORD rtype = (WORD)(entry >> 12);
                DWORD roff = (DWORD)(entry & 0x0FFFu);
                DWORD target = page_rva + roff;
                if (rtype == PE_REL_ABSOLUTE) {
                    continue;
                } else if (rtype == PE_REL_HIGHLOW) {
                    DWORD v;
                    if ((QWORD)target + 4ULL > (QWORD)g_pe.size_of_image) {
                        return BM_ERR_BOUNDS;
                    }
                    v = rd32le(dst + target);
                    wr32le(dst + target, (DWORD)((QWORD)v + delta));
                    reloc_applied++;
                } else if (rtype == PE_REL_DIR64) {
                    QWORD v;
                    if ((QWORD)target + 8ULL > (QWORD)g_pe.size_of_image) {
                        return BM_ERR_BOUNDS;
                    }
                    v = rd64le(dst + target);
                    wr64le(dst + target, v + delta);
                    reloc_applied++;
                } else {
                    return BM_ERR_UNSUPPORTED;
                }
            }
            pos += blk_size;
        }
    }

    if (out_relocs_applied) *out_relocs_applied = reloc_applied;
    g_lpb.reloc_applied = reloc_applied;
    return BM_OK;
}

/* ============================================================================
 * 6. E820 Memory Map and NT6 LOADER_PARAMETER_BLOCK builder
 * ============================================================================ */

WASM_EXPORT void bootmgr_e820_reset(void) {
    bm_zero(g_e820, sizeof(g_e820));
    bm_zero(g_nt_desc, sizeof(g_nt_desc));
    g_e820_count = 0u;
    g_nt_desc_count = 0u;
}

WASM_EXPORT INT32 bootmgr_e820_add(QWORD base, QWORD length,
                                   DWORD type, DWORD attrs) {
    if (length == 0ULL) return BM_ERR_FORMAT;
    if (base + length < base) return BM_ERR_OVERFLOW;
    if (g_e820_count >= E820_MAX_ENTRIES) return BM_ERR_CAPACITY;
    g_e820[g_e820_count].base = base;
    g_e820[g_e820_count].length = length;
    g_e820[g_e820_count].type = type;
    g_e820[g_e820_count].attrs = attrs;
    g_e820_count++;
    return (INT32)g_e820_count;
}

WASM_EXPORT INT32 bootmgr_e820_load_raw(const BYTE *buf, DWORD len) {
    DWORD count = len / E820_ENTRY_SIZE;
    DWORD i;
    if (!buf) return BM_ERR_NULL;
    if (len < E820_ENTRY_SIZE) return BM_ERR_SIZE;
    bootmgr_e820_reset();
    for (i = 0; i < count && i < E820_MAX_ENTRIES; i++) {
        const BYTE *e = buf + i * E820_ENTRY_SIZE;
        QWORD base = rd64le(e);
        QWORD size = rd64le(e + 8u);
        DWORD type = rd32le(e + 16u);
        DWORD attr = rd32le(e + 20u);
        if (size == 0ULL) continue;
        bootmgr_e820_add(base, size, type, attr);
    }
    return (INT32)g_e820_count;
}

INTERNAL DWORD e820_to_nt_mem_type(DWORD e820_type) {
    switch (e820_type) {
        case E820_TYPE_USABLE:       return NT_MEM_FREE;
        case E820_TYPE_RESERVED:     return NT_MEM_FIRMWARE_PERM;
        case E820_TYPE_ACPI_RECLAIM: return NT_MEM_FIRMWARE_TEMP;
        case E820_TYPE_ACPI_NVS:     return NT_MEM_SPECIAL_MEMORY;
        case E820_TYPE_BAD:          return NT_MEM_BAD;
        default:                     return NT_MEM_FIRMWARE_PERM;
    }
}

INTERNAL void e820_sort_by_base(void) {
    DWORD i, j;
    for (i = 1u; i < g_e820_count; i++) {
        E820Entry key = g_e820[i];
        j = i;
        while (j > 0u && g_e820[j - 1u].base > key.base) {
            g_e820[j] = g_e820[j - 1u];
            j--;
        }
        g_e820[j] = key;
    }
}

WASM_EXPORT INT32 bootmgr_build_lpb(QWORD winload_base, DWORD boot_partition,
                                    QWORD bcd_base, DWORD bcd_size) {
    DWORD i;
    QWORD usable = 0ULL;
    bm_zero(&g_lpb, sizeof(g_lpb));
    bm_zero(g_nt_desc, sizeof(g_nt_desc));
    g_nt_desc_count = 0u;

    e820_sort_by_base();

    for (i = 0u; i < g_e820_count && g_nt_desc_count < LPB_MAX_DESC; i++) {
        QWORD base = g_e820[i].base;
        QWORD end  = base + g_e820[i].length;
        QWORD base_page = base >> 12;
        QWORD end_page  = (end + 4095ULL) >> 12;
        DWORD nt_type   = e820_to_nt_mem_type(g_e820[i].type);

        if (g_e820[i].type == E820_TYPE_USABLE) {
            usable += g_e820[i].length;
        }
        if (end_page > base_page) {
            g_nt_desc[g_nt_desc_count].memory_type = nt_type;
            g_nt_desc[g_nt_desc_count].base_page = base_page;
            g_nt_desc[g_nt_desc_count].page_count = end_page - base_page;
            g_nt_desc_count++;
        }
    }

    /* Record loaded winload image descriptor if validated */
    if (g_pe.valid && g_nt_desc_count < LPB_MAX_DESC) {
        g_nt_desc[g_nt_desc_count].memory_type = NT_MEM_LOADED_PROGRAM;
        g_nt_desc[g_nt_desc_count].base_page = winload_base >> 12;
        g_nt_desc[g_nt_desc_count].page_count =
            ((QWORD)g_pe.size_of_image + 4095ULL) >> 12;
        g_nt_desc_count++;
    }

    /* Record BCD hive memory descriptor */
    if (bcd_size > 0u && g_nt_desc_count < LPB_MAX_DESC) {
        g_nt_desc[g_nt_desc_count].memory_type = NT_MEM_OSLOADER_HEAP;
        g_nt_desc[g_nt_desc_count].base_page = bcd_base >> 12;
        g_nt_desc[g_nt_desc_count].page_count = ((QWORD)bcd_size + 4095ULL) >> 12;
        g_nt_desc_count++;
    }

    g_lpb.signature = LPB_SIGNATURE;
    g_lpb.version = LPB_VERSION_NT6;
    g_lpb.machine = g_pe.machine;
    g_lpb.is_pe32_plus = g_pe.is_pe32_plus;
    g_lpb.winload_base = winload_base;
    g_lpb.winload_entry = winload_base + (QWORD)g_pe.entry_rva;
    g_lpb.winload_size = g_pe.size_of_image;
    g_lpb.boot_partition = boot_partition;
    g_lpb.bcd_base = bcd_base;
    g_lpb.bcd_size = bcd_size;
    g_lpb.mem_desc_count = g_nt_desc_count;
    g_lpb.total_usable_bytes = usable;
    g_lpb.flags = (g_mbr.valid ? 1u : 0u) |
                  (g_gpt.valid ? 2u : 0u) |
                  (g_vbr.fs_type == VBR_FS_NTFS ? 4u : 0u) |
                  (g_vbr.fs_type == VBR_FS_FAT32 ? 8u : 0u);
    return (INT32)g_nt_desc_count;
}

WASM_EXPORT INT32 bootmgr_lpb_populate_from_bcd(const BYTE *hive, DWORD hive_len,
                                                const BYTE *guid_or_alias,
                                                DWORD guid_len) {
    DWORD resolved_len = 0;
    INT32 rc;
    if (!hive || !guid_or_alias || guid_len == 0u) return BM_ERR_NULL;
    rc = bcd_resolve_alias(hive, hive_len, guid_or_alias, guid_len,
                           g_lpb.boot_guid, (DWORD)sizeof(g_lpb.boot_guid),
                           &resolved_len);
    if (rc != BM_OK) return rc;

    (void)bootmgr_bcd_read_string(hive, hive_len, g_lpb.boot_guid, resolved_len,
                                  BCD_ELEM_APP_PATH,
                                  g_lpb.app_path, (DWORD)sizeof(g_lpb.app_path));
    (void)bootmgr_bcd_read_string(hive, hive_len, g_lpb.boot_guid, resolved_len,
                                  BCD_ELEM_OS_SYSTEM_ROOT,
                                  g_lpb.system_root, (DWORD)sizeof(g_lpb.system_root));
    (void)bootmgr_bcd_read_string(hive, hive_len, g_lpb.boot_guid, resolved_len,
                                  BCD_ELEM_PREFERRED_LOCALE,
                                  g_lpb.preferred_locale,
                                  (DWORD)sizeof(g_lpb.preferred_locale));
    return BM_OK;
}

WASM_EXPORT DWORD bootmgr_lpb_get_signature(void)    { return g_lpb.signature; }
WASM_EXPORT DWORD bootmgr_lpb_get_version(void)      { return g_lpb.version; }
WASM_EXPORT DWORD bootmgr_lpb_get_desc_count(void)   { return g_lpb.mem_desc_count; }
WASM_EXPORT QWORD bootmgr_lpb_get_usable_bytes(void) { return g_lpb.total_usable_bytes; }
WASM_EXPORT QWORD bootmgr_lpb_get_entry_va(void)     { return g_lpb.winload_entry; }
WASM_EXPORT DWORD bootmgr_lpb_get_flags(void)        { return g_lpb.flags; }

WASM_EXPORT DWORD bootmgr_lpb_get_desc_type(DWORD idx) {
    if (idx >= g_nt_desc_count) return 0u;
    return g_nt_desc[idx].memory_type;
}

WASM_EXPORT QWORD bootmgr_lpb_get_desc_base_page(DWORD idx) {
    if (idx >= g_nt_desc_count) return 0ULL;
    return g_nt_desc[idx].base_page;
}

WASM_EXPORT QWORD bootmgr_lpb_get_desc_page_count(DWORD idx) {
    if (idx >= g_nt_desc_count) return 0ULL;
    return g_nt_desc[idx].page_count;
}

WASM_EXPORT DWORD bootmgr_lpb_copy_app_path(BYTE *out, DWORD cap) {
    DWORD n;
    if (!out || cap == 0u) return 0u;
    n = (DWORD)bm_strlen(g_lpb.app_path, sizeof(g_lpb.app_path));
    if (n + 1u > cap) n = cap - 1u;
    bm_copy(out, g_lpb.app_path, (size_t)n);
    out[n] = 0u;
    return n;
}

WASM_EXPORT DWORD bootmgr_lpb_copy_system_root(BYTE *out, DWORD cap) {
    DWORD n;
    if (!out || cap == 0u) return 0u;
    n = (DWORD)bm_strlen(g_lpb.system_root, sizeof(g_lpb.system_root));
    if (n + 1u > cap) n = cap - 1u;
    bm_copy(out, g_lpb.system_root, (size_t)n);
    out[n] = 0u;
    return n;
}

WASM_EXPORT DWORD bootmgr_lpb_copy_locale(BYTE *out, DWORD cap) {
    DWORD n;
    if (!out || cap == 0u) return 0u;
    n = (DWORD)bm_strlen(g_lpb.preferred_locale, sizeof(g_lpb.preferred_locale));
    if (n + 1u > cap) n = cap - 1u;
    bm_copy(out, g_lpb.preferred_locale, (size_t)n);
    out[n] = 0u;
    return n;
}

WASM_EXPORT DWORD bootmgr_bcd_copy_last_name(BYTE *out, DWORD cap) {
    DWORD n;
    if (!out || cap == 0u) return 0u;
    n = (DWORD)bm_strlen(g_name_buf, sizeof(g_name_buf));
    if (n + 1u > cap) n = cap - 1u;
    bm_copy(out, g_name_buf, (size_t)n);
    out[n] = 0u;
    return n;
}
