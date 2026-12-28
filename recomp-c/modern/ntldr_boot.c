/*
 * Standalone freestanding wasm32 legacy BIOS MBR / VBR / FAT12-16-32 / NTFS /
 * boot.ini / NTLDR + MS-DOS boot-sector loader.
 *
 * Components:
 *   1. MBR parser (446B bootstrap code, 4x16B partition entries, 0xAA55
 *      signature, active 0x80 lookup, CHS <-> LBA conversion).
 *   2. FAT12 / FAT16 / FAT32 BPB parser, NTFS VBR parser, cluster-chain
 *      walker, and 8.3 directory entry lookup (IO.SYS, MSDOS.SYS,
 *      COMMAND.COM, NTLDR, NTDETECT.COM, BOOT.INI).
 *   3. boot.ini parser ([boot loader] timeout/default, [operating systems]
 *      ARC paths multi/scsi/signature with partition(N), description, and
 *      switches such as /fastdetect, /noexecute=..., /pae, /debug, /sos,
 *      /noguiboot, /safeboot:..., /baudrate=..., /debugport=..., /maxmem=...,
 *      /numproc=...).
 *   4. E820 memory map builder and validator (20-byte / 24-byte descriptors).
 *   5. INT 13h AH=42h/43h Disk Address Packet (16-byte DAP) builder and
 *      validator.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (volatile byte loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only. No fake stubs or placeholders.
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

#define NTLDR_BOOT_VERSION          0x00010000u

/* ---- Status / error codes ---- */

#define NB_OK                       0
#define NB_ERR_NULL                 (-1)
#define NB_ERR_SIZE                 (-2)
#define NB_ERR_SIGNATURE            (-3)
#define NB_ERR_FORMAT               (-4)
#define NB_ERR_NOT_FOUND            (-5)
#define NB_ERR_BOUNDS               (-6)
#define NB_ERR_OVERFLOW             (-7)
#define NB_ERR_UNSUPPORTED          (-8)
#define NB_ERR_CAPACITY             (-9)
#define NB_ERR_INVALID              (-10)
#define NB_ERR_CORRUPT_CHAIN        (-11)

/* ---- MBR constants ---- */

#define MBR_SECTOR_SIZE             512u
#define MBR_CODE_SIZE               446u
#define MBR_DISK_SIG_OFFSET         440u
#define MBR_PART_OFFSET             446u
#define MBR_PART_ENTRY_SIZE         16u
#define MBR_PART_COUNT              4u
#define MBR_SIG_OFFSET              510u
#define MBR_SIGNATURE               0xAA55u
#define MBR_STATUS_ACTIVE           0x80u
#define MBR_STATUS_INACTIVE         0x00u

#define MBR_TYPE_EMPTY              0x00u
#define MBR_TYPE_FAT12              0x01u
#define MBR_TYPE_FAT16_SMALL        0x04u
#define MBR_TYPE_EXTENDED_CHS       0x05u
#define MBR_TYPE_FAT16              0x06u
#define MBR_TYPE_NTFS               0x07u
#define MBR_TYPE_FAT32_CHS          0x0Bu
#define MBR_TYPE_FAT32_LBA          0x0Cu
#define MBR_TYPE_FAT16_LBA          0x0Eu
#define MBR_TYPE_EXTENDED_LBA       0x0Fu
#define MBR_TYPE_EFI_SYSTEM         0xEFu
#define MBR_TYPE_GPT_PROTECTIVE     0xEEu

#define CHS_DEFAULT_HPC             255u
#define CHS_DEFAULT_SPT             63u

/* ---- Filesystem / VBR constants ---- */

#define FS_UNKNOWN                  0u
#define FS_FAT12                    1u
#define FS_FAT16                    2u
#define FS_FAT32                    3u
#define FS_NTFS                     4u

#define FAT12_MAX_CLUSTERS          4084u
#define FAT16_MAX_CLUSTERS          65524u

#define FAT12_EOC_MIN               0x0FF8u
#define FAT12_BAD_CLUSTER           0x0FF7u
#define FAT16_EOC_MIN               0xFFF8u
#define FAT16_BAD_CLUSTER           0xFFF7u
#define FAT32_EOC_MIN               0x0FFFFFF8u
#define FAT32_BAD_CLUSTER           0x0FFFFFF7u
#define FAT32_MASK                  0x0FFFFFFFu

#define DIR_ENTRY_SIZE              32u
#define DIR_ATTR_READ_ONLY          0x01u
#define DIR_ATTR_HIDDEN             0x02u
#define DIR_ATTR_SYSTEM             0x04u
#define DIR_ATTR_VOLUME_ID          0x08u
#define DIR_ATTR_DIRECTORY          0x10u
#define DIR_ATTR_ARCHIVE            0x20u
#define DIR_ATTR_LFN                0x0Fu

#define BOOT_FILE_IO_SYS            (1u << 0)
#define BOOT_FILE_MSDOS_SYS         (1u << 1)
#define BOOT_FILE_COMMAND_COM       (1u << 2)
#define BOOT_FILE_NTLDR             (1u << 3)
#define BOOT_FILE_NTDETECT_COM      (1u << 4)
#define BOOT_FILE_BOOT_INI          (1u << 5)

#define FAT_MAX_CHAIN_STEPS         4096u

/* ---- boot.ini constants ---- */

#define BOOTINI_MAX_ENTRIES         16u
#define BOOTINI_MAX_ARC             160u
#define BOOTINI_MAX_SYSROOT         96u
#define BOOTINI_MAX_DESC            128u
#define BOOTINI_MAX_OPTS            160u
#define BOOTINI_MAX_DEFAULT         160u

#define ARC_BUS_UNKNOWN             0u
#define ARC_BUS_MULTI               1u
#define ARC_BUS_SCSI                2u
#define ARC_BUS_SIGNATURE           3u

#define BOOTOPT_FASTDETECT          (1u << 0)
#define BOOTOPT_NOEXECUTE           (1u << 1)
#define BOOTOPT_PAE                 (1u << 2)
#define BOOTOPT_NOPAE               (1u << 3)
#define BOOTOPT_DEBUG               (1u << 4)
#define BOOTOPT_NODEBUG             (1u << 5)
#define BOOTOPT_SOS                 (1u << 6)
#define BOOTOPT_NOGUIBOOT           (1u << 7)
#define BOOTOPT_BOOTLOG             (1u << 8)
#define BOOTOPT_SAFEBOOT            (1u << 9)
#define BOOTOPT_BASEVIDEO           (1u << 10)
#define BOOTOPT_ONECPU              (1u << 11)
#define BOOTOPT_DETECTHAL           (1u << 12)
#define BOOTOPT_CRASHDEBUG          (1u << 13)
#define BOOTOPT_BAUDRATE            (1u << 14)
#define BOOTOPT_DEBUGPORT           (1u << 15)
#define BOOTOPT_MAXMEM              (1u << 16)
#define BOOTOPT_NUMPROC             (1u << 17)

#define NOEXEC_UNSPECIFIED          0u
#define NOEXEC_OPTIN                1u
#define NOEXEC_OPTOUT               2u
#define NOEXEC_ALWAYSON             3u
#define NOEXEC_ALWAYSOFF            4u

#define SAFEBOOT_NONE               0u
#define SAFEBOOT_MINIMAL            1u
#define SAFEBOOT_NETWORK            2u
#define SAFEBOOT_DSREPAIR           3u

/* ---- E820 constants ---- */

#define E820_MAX_ENTRIES            64u
#define E820_ENTRY_SIZE             20u
#define E820_ENTRY_EXT_SIZE         24u

#define E820_TYPE_USABLE            1u
#define E820_TYPE_RESERVED          2u
#define E820_TYPE_ACPI_RECLAIM      3u
#define E820_TYPE_ACPI_NVS          4u
#define E820_TYPE_BAD               5u

/* ---- INT 13h DAP constants ---- */

#define DAP_SIZE                    16u
#define DAP_MAX_SECTORS             127u

/* ---- Static buffer sizes ---- */

#define SCRATCH_BUF_SIZE            65536u
#define OUT_BUF_SIZE                65536u
#define STR_BUF_SIZE                512u

/* ---- Internal structures ---- */

typedef struct {
    BYTE  status;
    BYTE  chs_start_head;
    BYTE  chs_start_sector;
    WORD  chs_start_cyl;
    BYTE  part_type;
    BYTE  chs_end_head;
    BYTE  chs_end_sector;
    WORD  chs_end_cyl;
    DWORD lba_start;
    DWORD sector_count;
} MbrPartEntry;

typedef struct {
    WORD         signature;
    DWORD        disk_signature;
    INT32        active_index;
    BYTE         valid;
    BYTE         code_nonzero_bytes;
    WORD         code_checksum;
    MbrPartEntry parts[MBR_PART_COUNT];
} MbrState;

typedef struct {
    BYTE  fs_type;
    BYTE  valid;
    BYTE  oem[9];
    WORD  bytes_per_sector;
    BYTE  sectors_per_cluster;
    WORD  reserved_sectors;
    BYTE  num_fats;
    WORD  root_entry_count;
    DWORD total_sectors;
    QWORD total_sectors_64;
    BYTE  media_descriptor;
    DWORD fat_size_sectors;
    WORD  sectors_per_track;
    WORD  num_heads;
    DWORD hidden_sectors;
    DWORD root_cluster;
    WORD  fs_info_sector;
    WORD  backup_boot_sector;
    BYTE  drive_number;
    BYTE  boot_sig;
    DWORD volume_id;
    BYTE  volume_label[12];
    BYTE  fs_label[9];
    /* Computed layout */
    DWORD fat_start_lba;
    DWORD root_dir_lba;
    DWORD root_dir_sectors;
    DWORD data_start_lba;
    DWORD total_clusters;
    DWORD bytes_per_cluster;
    /* NTFS specific */
    QWORD mft_cluster;
    QWORD mft_mirror_cluster;
    QWORD mft_lba;
    DWORD mft_record_size;
    DWORD index_buffer_size;
    QWORD ntfs_serial;
} BpbState;

typedef struct {
    BYTE  found;
    BYTE  name11[11];
    BYTE  attr;
    DWORD first_cluster;
    DWORD file_size;
    DWORD entry_offset;
    WORD  wrt_time;
    WORD  wrt_date;
} DirEntryState;

typedef struct {
    BYTE  arc_bus;
    DWORD arc_bus_num;
    DWORD arc_disk;
    DWORD arc_rdisk;
    DWORD arc_partition;
    BYTE  arc_path[BOOTINI_MAX_ARC];
    BYTE  sys_root[BOOTINI_MAX_SYSROOT];
    BYTE  desc[BOOTINI_MAX_DESC];
    BYTE  opts[BOOTINI_MAX_OPTS];
    DWORD opt_flags;
    BYTE  noexecute_mode;
    BYTE  safeboot_mode;
    DWORD baudrate;
    DWORD debugport;
    DWORD maxmem_mb;
    DWORD numproc;
    DWORD fastdetect_com;
} BootIniEntry;

typedef struct {
    BYTE         valid;
    INT32        timeout;
    BYTE         default_path[BOOTINI_MAX_DEFAULT];
    DWORD        entry_count;
    INT32        default_index;
    BootIniEntry entries[BOOTINI_MAX_ENTRIES];
} BootIniState;

typedef struct {
    QWORD base;
    QWORD length;
    DWORD type;
    DWORD acpi_attr;
} E820Entry;

typedef struct {
    DWORD     count;
    E820Entry entries[E820_MAX_ENTRIES];
} E820Map;

/* ---- Global static state ---- */

static MbrState      g_mbr;
static BpbState      g_bpb;
static DirEntryState g_dir_entry;
static BootIniState  g_bootini;
static E820Map       g_e820;

static BYTE g_scratch[SCRATCH_BUF_SIZE];
static BYTE g_out[OUT_BUF_SIZE];
static BYTE g_str[STR_BUF_SIZE];

/* ---- Freestanding memory and string helpers (no libc imports) ---- */

INTERNAL void nb_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void nb_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL INT32 nb_memeq(const BYTE *a, const BYTE *b, size_t n) {
    size_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL BYTE nb_toupper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

INTERNAL INT32 nb_isspace(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' ||
            c == (BYTE)'\r' || c == (BYTE)'\n');
}

INTERNAL INT32 nb_isdigit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9');
}

INTERNAL INT32 nb_ishex(BYTE c) {
    BYTE u = nb_toupper(c);
    return nb_isdigit(c) || (u >= (BYTE)'A' && u <= (BYTE)'F');
}

INTERNAL DWORD nb_hexval(BYTE c) {
    BYTE u = nb_toupper(c);
    if (u >= (BYTE)'0' && u <= (BYTE)'9') {
        return (DWORD)(u - (BYTE)'0');
    }
    if (u >= (BYTE)'A' && u <= (BYTE)'F') {
        return (DWORD)(u - (BYTE)'A' + 10u);
    }
    return 0u;
}

INTERNAL size_t nb_strnlen(const BYTE *s, size_t max_len) {
    size_t i = 0;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL void nb_copy_cstr(BYTE *dst, size_t cap, const BYTE *src, size_t src_len) {
    size_t n;
    size_t i;
    if (cap == 0u) {
        return;
    }
    n = src_len;
    if (n >= cap) {
        n = cap - 1u;
    }
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
}

INTERNAL INT32 nb_strieq_n(const BYTE *a, size_t a_len, const char *lit) {
    size_t i = 0;
    while (lit[i] != '\0') {
        if (i >= a_len) {
            return 0;
        }
        if (nb_toupper(a[i]) != nb_toupper((BYTE)lit[i])) {
            return 0;
        }
        i++;
    }
    return (i == a_len) ? 1 : 0;
}

INTERNAL INT32 nb_str_starts_ci(const BYTE *a, size_t a_len, const char *prefix) {
    size_t i = 0;
    while (prefix[i] != '\0') {
        if (i >= a_len) {
            return 0;
        }
        if (nb_toupper(a[i]) != nb_toupper((BYTE)prefix[i])) {
            return 0;
        }
        i++;
    }
    return 1;
}

INTERNAL INT32 nb_strieq_cstr(const BYTE *a, const BYTE *b) {
    size_t i = 0;
    for (;;) {
        BYTE ca = nb_toupper(a[i]);
        BYTE cb = nb_toupper(b[i]);
        if (ca != cb) {
            return 0;
        }
        if (ca == 0u) {
            return 1;
        }
        i++;
    }
}

INTERNAL INT32 nb_is_pow2_u32(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- Unaligned little-endian readers / writers ---- */

INTERNAL WORD rd_u16le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_u32le(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL QWORD rd_u64le(const BYTE *p) {
    return (QWORD)rd_u32le(p) | ((QWORD)rd_u32le(p + 4) << 32);
}

INTERNAL void wr_u16le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_u64le(BYTE *p, QWORD v) {
    wr_u32le(p, (DWORD)(v & 0xFFFFFFFFu));
    wr_u32le(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

/* ---- Public utility exports ---- */

WASM_EXPORT DWORD ntldr_boot_get_version(void) {
    return NTLDR_BOOT_VERSION;
}

WASM_EXPORT BYTE *ntldr_boot_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ntldr_boot_get_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT BYTE *ntldr_boot_get_out_ptr(void) {
    return g_out;
}

WASM_EXPORT DWORD ntldr_boot_get_out_size(void) {
    return OUT_BUF_SIZE;
}

WASM_EXPORT void ntldr_boot_reset(void) {
    nb_zero(&g_mbr, sizeof(g_mbr));
    nb_zero(&g_bpb, sizeof(g_bpb));
    nb_zero(&g_dir_entry, sizeof(g_dir_entry));
    nb_zero(&g_bootini, sizeof(g_bootini));
    nb_zero(&g_e820, sizeof(g_e820));
    nb_zero(g_str, sizeof(g_str));
    g_mbr.active_index = -1;
    g_bootini.timeout = 30;
    g_bootini.default_index = -1;
}

/* ============================================================================
 * 1. Legacy BIOS MBR parser and CHS <-> LBA converter
 * ============================================================================ */

WASM_EXPORT DWORD mbr_chs_to_lba(DWORD cyl, DWORD head, DWORD sector,
                                 DWORD hpc, DWORD spt) {
    if (hpc == 0u) {
        hpc = CHS_DEFAULT_HPC;
    }
    if (spt == 0u) {
        spt = CHS_DEFAULT_SPT;
    }
    if (sector == 0u) {
        return 0u;
    }
    return ((cyl * hpc + head) * spt) + (sector - 1u);
}

WASM_EXPORT INT32 mbr_lba_to_chs(DWORD lba, DWORD hpc, DWORD spt,
                                 BYTE *out_bytes) {
    DWORD temp;
    DWORD cyl;
    DWORD head;
    DWORD sec;
    if (out_bytes == NULL) {
        return NB_ERR_NULL;
    }
    if (hpc == 0u) {
        hpc = CHS_DEFAULT_HPC;
    }
    if (spt == 0u) {
        spt = CHS_DEFAULT_SPT;
    }
    temp = lba / spt;
    sec  = (lba % spt) + 1u;
    head = temp % hpc;
    cyl  = temp / hpc;
    /* Standard BIOS/EDD saturation when cylinder exceeds 10 bits */
    if (cyl > 1023u) {
        out_bytes[0] = 0xFEu;
        out_bytes[1] = 0xFFu;
        out_bytes[2] = 0xFFu;
        return NB_OK;
    }
    out_bytes[0] = (BYTE)(head & 0xFFu);
    out_bytes[1] = (BYTE)((sec & 0x3Fu) | ((cyl >> 2) & 0xC0u));
    out_bytes[2] = (BYTE)(cyl & 0xFFu);
    return NB_OK;
}

WASM_EXPORT INT32 mbr_parse(const BYTE *buf, DWORD len) {
    DWORD i;
    WORD sig;
    DWORD sum = 0u;
    BYTE nz = 0u;

    nb_zero(&g_mbr, sizeof(g_mbr));
    g_mbr.active_index = -1;

    if (buf == NULL) {
        return NB_ERR_NULL;
    }
    if (len < MBR_SECTOR_SIZE) {
        return NB_ERR_SIZE;
    }
    sig = rd_u16le(buf + MBR_SIG_OFFSET);
    g_mbr.signature = sig;
    if (sig != MBR_SIGNATURE) {
        return NB_ERR_SIGNATURE;
    }

    for (i = 0; i < MBR_CODE_SIZE; i++) {
        BYTE b = buf[i];
        sum += b;
        if (b != 0u && nz < 255u) {
            nz++;
        }
    }
    g_mbr.code_checksum = (WORD)(sum & 0xFFFFu);
    g_mbr.code_nonzero_bytes = nz;
    g_mbr.disk_signature = rd_u32le(buf + MBR_DISK_SIG_OFFSET);

    for (i = 0; i < MBR_PART_COUNT; i++) {
        const BYTE *e = buf + MBR_PART_OFFSET + i * MBR_PART_ENTRY_SIZE;
        MbrPartEntry *dst = &g_mbr.parts[i];
        BYTE s_sec = e[2];
        BYTE e_sec = e[6];

        dst->status = e[0];
        dst->chs_start_head = e[1];
        dst->chs_start_sector = (BYTE)(s_sec & 0x3Fu);
        dst->chs_start_cyl = (WORD)(((WORD)(s_sec & 0xC0u) << 2) | (WORD)e[3]);
        dst->part_type = e[4];
        dst->chs_end_head = e[5];
        dst->chs_end_sector = (BYTE)(e_sec & 0x3Fu);
        dst->chs_end_cyl = (WORD)(((WORD)(e_sec & 0xC0u) << 2) | (WORD)e[7]);
        dst->lba_start = rd_u32le(e + 8);
        dst->sector_count = rd_u32le(e + 12);

        if (dst->status != MBR_STATUS_INACTIVE && dst->status != MBR_STATUS_ACTIVE) {
            return NB_ERR_FORMAT;
        }
        if (dst->status == MBR_STATUS_ACTIVE && g_mbr.active_index < 0) {
            g_mbr.active_index = (INT32)i;
        }
    }

    g_mbr.valid = 1u;
    return NB_OK;
}

WASM_EXPORT INT32 mbr_is_valid(void) {
    return (INT32)g_mbr.valid;
}

WASM_EXPORT WORD mbr_get_signature(void) {
    return g_mbr.signature;
}

WASM_EXPORT DWORD mbr_get_disk_signature(void) {
    return g_mbr.disk_signature;
}

WASM_EXPORT INT32 mbr_get_active_index(void) {
    return g_mbr.active_index;
}

WASM_EXPORT INT32 mbr_is_extended_type(BYTE part_type) {
    return (part_type == MBR_TYPE_EXTENDED_CHS ||
            part_type == MBR_TYPE_EXTENDED_LBA) ? 1 : 0;
}

WASM_EXPORT INT32 mbr_is_gpt_protective(void) {
    DWORD i;
    if (!g_mbr.valid) {
        return 0;
    }
    for (i = 0; i < MBR_PART_COUNT; i++) {
        if (g_mbr.parts[i].part_type == MBR_TYPE_GPT_PROTECTIVE) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT DWORD mbr_get_part_status(DWORD index) {
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    return g_mbr.parts[index].status;
}

WASM_EXPORT DWORD mbr_get_part_type(DWORD index) {
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    return g_mbr.parts[index].part_type;
}

WASM_EXPORT DWORD mbr_get_part_lba_start(DWORD index) {
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    return g_mbr.parts[index].lba_start;
}

WASM_EXPORT DWORD mbr_get_part_sector_count(DWORD index) {
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    return g_mbr.parts[index].sector_count;
}

WASM_EXPORT DWORD mbr_get_part_chs_start_packed(DWORD index) {
    const MbrPartEntry *p;
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    p = &g_mbr.parts[index];
    return ((DWORD)p->chs_start_cyl << 16) |
           ((DWORD)p->chs_start_head << 8) |
           ((DWORD)p->chs_start_sector);
}

WASM_EXPORT DWORD mbr_get_part_chs_end_packed(DWORD index) {
    const MbrPartEntry *p;
    if (!g_mbr.valid || index >= MBR_PART_COUNT) {
        return 0u;
    }
    p = &g_mbr.parts[index];
    return ((DWORD)p->chs_end_cyl << 16) |
           ((DWORD)p->chs_end_head << 8) |
           ((DWORD)p->chs_end_sector);
}

/* ============================================================================
 * 2. FAT12 / FAT16 / FAT32 BPB + NTFS VBR + cluster chain + 8.3 lookup
 * ============================================================================ */

WASM_EXPORT INT32 bpb_parse(const BYTE *buf, DWORD len) {
    WORD sig;
    WORD bps;
    BYTE spc;
    WORD reserved;
    BYTE num_fats;
    WORD root_entries;
    WORD tot16;
    DWORD tot32;
    WORD fatsz16;
    DWORD fatsz32;
    DWORD root_dir_sectors;
    DWORD first_data_sector;
    DWORD data_sectors;
    DWORD count_of_clusters;
    DWORD i;

    nb_zero(&g_bpb, sizeof(g_bpb));

    if (buf == NULL) {
        return NB_ERR_NULL;
    }
    if (len < MBR_SECTOR_SIZE) {
        return NB_ERR_SIZE;
    }
    sig = rd_u16le(buf + MBR_SIG_OFFSET);
    if (sig != MBR_SIGNATURE) {
        return NB_ERR_SIGNATURE;
    }

    for (i = 0; i < 8u; i++) {
        g_bpb.oem[i] = buf[3u + i];
    }
    g_bpb.oem[8] = 0u;

    bps = rd_u16le(buf + 11u);
    spc = buf[13u];
    if (bps < 512u || bps > 4096u || !nb_is_pow2_u32(bps)) {
        return NB_ERR_FORMAT;
    }
    if (spc == 0u || spc > 128u || !nb_is_pow2_u32(spc)) {
        return NB_ERR_FORMAT;
    }

    g_bpb.bytes_per_sector = bps;
    g_bpb.sectors_per_cluster = spc;
    g_bpb.bytes_per_cluster = (DWORD)bps * (DWORD)spc;
    g_bpb.media_descriptor = buf[21u];
    g_bpb.sectors_per_track = rd_u16le(buf + 24u);
    g_bpb.num_heads = rd_u16le(buf + 26u);
    g_bpb.hidden_sectors = rd_u32le(buf + 28u);

    /* NTFS VBR check: OEM ID "NTFS    " */
    if (nb_memeq(buf + 3u, (const BYTE *)"NTFS    ", 8u)) {
        INT32 raw_cpr = (INT32)(int8_t)buf[64u];
        INT32 raw_cpi = (INT32)(int8_t)buf[68u];
        g_bpb.fs_type = FS_NTFS;
        g_bpb.total_sectors_64 = rd_u64le(buf + 40u);
        if (g_bpb.total_sectors_64 <= 0xFFFFFFFFu) {
            g_bpb.total_sectors = (DWORD)g_bpb.total_sectors_64;
        }
        g_bpb.mft_cluster = rd_u64le(buf + 48u);
        g_bpb.mft_mirror_cluster = rd_u64le(buf + 56u);
        g_bpb.mft_lba = g_bpb.mft_cluster * (QWORD)spc;
        if (raw_cpr < 0) {
            DWORD shift = (DWORD)(-raw_cpr);
            g_bpb.mft_record_size = (shift < 24u) ? (1u << shift) : 1024u;
        } else {
            g_bpb.mft_record_size = (DWORD)raw_cpr * g_bpb.bytes_per_cluster;
        }
        if (raw_cpi < 0) {
            DWORD shift = (DWORD)(-raw_cpi);
            g_bpb.index_buffer_size = (shift < 24u) ? (1u << shift) : 4096u;
        } else {
            g_bpb.index_buffer_size = (DWORD)raw_cpi * g_bpb.bytes_per_cluster;
        }
        g_bpb.ntfs_serial = rd_u64le(buf + 72u);
        nb_copy_cstr(g_bpb.fs_label, sizeof(g_bpb.fs_label),
                     (const BYTE *)"NTFS", 4u);
        g_bpb.valid = 1u;
        return NB_OK;
    }

    reserved = rd_u16le(buf + 14u);
    num_fats = buf[16u];
    root_entries = rd_u16le(buf + 17u);
    tot16 = rd_u16le(buf + 19u);
    fatsz16 = rd_u16le(buf + 22u);
    tot32 = rd_u32le(buf + 32u);
    fatsz32 = rd_u32le(buf + 36u);

    if (reserved == 0u || num_fats == 0u) {
        return NB_ERR_FORMAT;
    }

    g_bpb.reserved_sectors = reserved;
    g_bpb.num_fats = num_fats;
    g_bpb.root_entry_count = root_entries;
    g_bpb.fat_size_sectors = (fatsz16 != 0u) ? (DWORD)fatsz16 : fatsz32;
    g_bpb.total_sectors = (tot16 != 0u) ? (DWORD)tot16 : tot32;
    g_bpb.total_sectors_64 = (QWORD)g_bpb.total_sectors;

    if (g_bpb.fat_size_sectors == 0u || g_bpb.total_sectors == 0u) {
        return NB_ERR_FORMAT;
    }

    /* Compute layout per Microsoft FAT32 File System Specification */
    root_dir_sectors = (((DWORD)root_entries * DIR_ENTRY_SIZE) + (DWORD)(bps - 1u)) / (DWORD)bps;
    first_data_sector = (DWORD)reserved + ((DWORD)num_fats * g_bpb.fat_size_sectors) + root_dir_sectors;

    if (first_data_sector >= g_bpb.total_sectors) {
        return NB_ERR_BOUNDS;
    }

    data_sectors = g_bpb.total_sectors - first_data_sector;
    count_of_clusters = data_sectors / (DWORD)spc;

    g_bpb.fat_start_lba = (DWORD)reserved;
    g_bpb.root_dir_sectors = root_dir_sectors;
    g_bpb.root_dir_lba = (DWORD)reserved + ((DWORD)num_fats * g_bpb.fat_size_sectors);
    g_bpb.data_start_lba = first_data_sector;
    g_bpb.total_clusters = count_of_clusters;

    if (count_of_clusters <= FAT12_MAX_CLUSTERS) {
        g_bpb.fs_type = FS_FAT12;
    } else if (count_of_clusters <= FAT16_MAX_CLUSTERS) {
        g_bpb.fs_type = FS_FAT16;
    } else {
        g_bpb.fs_type = FS_FAT32;
    }

    if (g_bpb.fs_type == FS_FAT32) {
        g_bpb.root_cluster = rd_u32le(buf + 44u);
        g_bpb.fs_info_sector = rd_u16le(buf + 48u);
        g_bpb.backup_boot_sector = rd_u16le(buf + 50u);
        g_bpb.drive_number = buf[64u];
        g_bpb.boot_sig = buf[66u];
        if (g_bpb.boot_sig == 0x29u) {
            g_bpb.volume_id = rd_u32le(buf + 67u);
            nb_copy(g_bpb.volume_label, buf + 71u, 11u);
            g_bpb.volume_label[11] = 0u;
            nb_copy(g_bpb.fs_label, buf + 82u, 8u);
            g_bpb.fs_label[8] = 0u;
        }
    } else {
        g_bpb.drive_number = buf[36u];
        g_bpb.boot_sig = buf[38u];
        if (g_bpb.boot_sig == 0x29u) {
            g_bpb.volume_id = rd_u32le(buf + 39u);
            nb_copy(g_bpb.volume_label, buf + 43u, 11u);
            g_bpb.volume_label[11] = 0u;
            nb_copy(g_bpb.fs_label, buf + 54u, 8u);
            g_bpb.fs_label[8] = 0u;
        }
    }

    g_bpb.valid = 1u;
    return NB_OK;
}

WASM_EXPORT DWORD bpb_get_fs_type(void) { return g_bpb.fs_type; }
WASM_EXPORT DWORD bpb_get_bytes_per_sector(void) { return g_bpb.bytes_per_sector; }
WASM_EXPORT DWORD bpb_get_sectors_per_cluster(void) { return g_bpb.sectors_per_cluster; }
WASM_EXPORT DWORD bpb_get_bytes_per_cluster(void) { return g_bpb.bytes_per_cluster; }
WASM_EXPORT DWORD bpb_get_reserved_sectors(void) { return g_bpb.reserved_sectors; }
WASM_EXPORT DWORD bpb_get_num_fats(void) { return g_bpb.num_fats; }
WASM_EXPORT DWORD bpb_get_root_entry_count(void) { return g_bpb.root_entry_count; }
WASM_EXPORT DWORD bpb_get_fat_size_sectors(void) { return g_bpb.fat_size_sectors; }
WASM_EXPORT DWORD bpb_get_total_sectors(void) { return g_bpb.total_sectors; }
WASM_EXPORT DWORD bpb_get_fat_start_lba(void) { return g_bpb.fat_start_lba; }
WASM_EXPORT DWORD bpb_get_root_dir_lba(void) { return g_bpb.root_dir_lba; }
WASM_EXPORT DWORD bpb_get_root_dir_sectors(void) { return g_bpb.root_dir_sectors; }
WASM_EXPORT DWORD bpb_get_data_start_lba(void) { return g_bpb.data_start_lba; }
WASM_EXPORT DWORD bpb_get_total_clusters(void) { return g_bpb.total_clusters; }
WASM_EXPORT DWORD bpb_get_root_cluster(void) { return g_bpb.root_cluster; }
WASM_EXPORT DWORD bpb_get_volume_id(void) { return g_bpb.volume_id; }
WASM_EXPORT DWORD bpb_get_hidden_sectors(void) { return g_bpb.hidden_sectors; }
WASM_EXPORT DWORD bpb_get_ntfs_mft_lba_lo(void) { return (DWORD)(g_bpb.mft_lba & 0xFFFFFFFFu); }
WASM_EXPORT DWORD bpb_get_ntfs_mft_lba_hi(void) { return (DWORD)(g_bpb.mft_lba >> 32); }
WASM_EXPORT DWORD bpb_get_ntfs_mft_record_size(void) { return g_bpb.mft_record_size; }
WASM_EXPORT DWORD bpb_get_ntfs_index_buf_size(void) { return g_bpb.index_buffer_size; }
WASM_EXPORT DWORD bpb_get_ntfs_serial_lo(void) { return (DWORD)(g_bpb.ntfs_serial & 0xFFFFFFFFu); }
WASM_EXPORT DWORD bpb_get_ntfs_serial_hi(void) { return (DWORD)(g_bpb.ntfs_serial >> 32); }

WASM_EXPORT const BYTE *bpb_get_oem_ptr(void) { return g_bpb.oem; }
WASM_EXPORT const BYTE *bpb_get_volume_label_ptr(void) { return g_bpb.volume_label; }
WASM_EXPORT const BYTE *bpb_get_fs_label_ptr(void) { return g_bpb.fs_label; }

WASM_EXPORT DWORD fat_cluster_to_lba(DWORD cluster) {
    if (!g_bpb.valid || cluster < 2u ||
        g_bpb.fs_type == FS_UNKNOWN || g_bpb.fs_type == FS_NTFS) {
        return 0u;
    }
    return g_bpb.data_start_lba + (cluster - 2u) * (DWORD)g_bpb.sectors_per_cluster;
}

WASM_EXPORT INT32 fat_is_eoc(DWORD fs_type, DWORD cluster) {
    if (fs_type == FS_FAT12) {
        return (cluster >= FAT12_EOC_MIN) ? 1 : 0;
    }
    if (fs_type == FS_FAT16) {
        return (cluster >= FAT16_EOC_MIN) ? 1 : 0;
    }
    if (fs_type == FS_FAT32) {
        return ((cluster & FAT32_MASK) >= FAT32_EOC_MIN) ? 1 : 0;
    }
    return 1;
}

WASM_EXPORT INT32 fat_is_bad(DWORD fs_type, DWORD cluster) {
    if (fs_type == FS_FAT12) {
        return (cluster == FAT12_BAD_CLUSTER) ? 1 : 0;
    }
    if (fs_type == FS_FAT16) {
        return (cluster == FAT16_BAD_CLUSTER) ? 1 : 0;
    }
    if (fs_type == FS_FAT32) {
        return ((cluster & FAT32_MASK) == FAT32_BAD_CLUSTER) ? 1 : 0;
    }
    return 0;
}

WASM_EXPORT DWORD fat_get_next_cluster(const BYTE *fat_buf, DWORD fat_size,
                                       DWORD fs_type, DWORD cluster) {
    if (fat_buf == NULL || cluster < 2u) {
        return FAT32_EOC_MIN;
    }
    if (fs_type == FS_FAT12) {
        DWORD off = cluster + (cluster / 2u);
        WORD val;
        if (off + 2u > fat_size) {
            return FAT12_EOC_MIN;
        }
        val = rd_u16le(fat_buf + off);
        if ((cluster & 1u) != 0u) {
            return (DWORD)(val >> 4);
        }
        return (DWORD)(val & 0x0FFFu);
    }
    if (fs_type == FS_FAT16) {
        DWORD off = cluster * 2u;
        if (off + 2u > fat_size) {
            return FAT16_EOC_MIN;
        }
        return (DWORD)rd_u16le(fat_buf + off);
    }
    if (fs_type == FS_FAT32) {
        DWORD off = cluster * 4u;
        if (off + 4u > fat_size) {
            return FAT32_EOC_MIN;
        }
        return rd_u32le(fat_buf + off) & FAT32_MASK;
    }
    return FAT32_EOC_MIN;
}

WASM_EXPORT INT32 fat_walk_chain(const BYTE *fat_buf, DWORD fat_size,
                                 DWORD fs_type, DWORD start_cluster,
                                 DWORD *out_clusters, DWORD max_clusters) {
    DWORD cur = start_cluster;
    DWORD count = 0u;
    DWORD limit;
    if (fat_buf == NULL || out_clusters == NULL) {
        return NB_ERR_NULL;
    }
    if (max_clusters == 0u || start_cluster < 2u) {
        return 0;
    }
    limit = (max_clusters < FAT_MAX_CHAIN_STEPS) ? max_clusters : FAT_MAX_CHAIN_STEPS;
    while (cur >= 2u && count < limit) {
        DWORD next;
        DWORD j;
        /* Simple cycle detection for bounded chains */
        for (j = 0; j < count; j++) {
            if (out_clusters[j] == cur) {
                return NB_ERR_CORRUPT_CHAIN;
            }
        }
        if (fat_is_bad(fs_type, cur)) {
            return NB_ERR_CORRUPT_CHAIN;
        }
        out_clusters[count++] = cur;
        next = fat_get_next_cluster(fat_buf, fat_size, fs_type, cur);
        if (fat_is_eoc(fs_type, next) || next < 2u) {
            break;
        }
        cur = next;
    }
    return (INT32)count;
}

WASM_EXPORT INT32 fat_format_83_name(const BYTE *name_in, DWORD name_len,
                                     BYTE *out_11) {
    DWORD i = 0u;
    DWORD o = 0u;
    if (name_in == NULL || out_11 == NULL) {
        return NB_ERR_NULL;
    }
    for (i = 0u; i < 11u; i++) {
        out_11[i] = (BYTE)' ';
    }
    i = 0u;
    while (i < name_len && name_in[i] != 0u && name_in[i] != (BYTE)'.') {
        if (o < 8u) {
            out_11[o++] = nb_toupper(name_in[i]);
        }
        i++;
    }
    if (i < name_len && name_in[i] == (BYTE)'.') {
        i++;
        o = 8u;
        while (i < name_len && name_in[i] != 0u) {
            if (o < 11u) {
                out_11[o++] = nb_toupper(name_in[i]);
            }
            i++;
        }
    }
    return NB_OK;
}

WASM_EXPORT INT32 fat_find_dir_entry(const BYTE *dir_buf, DWORD dir_size,
                                     const BYTE *name_in, DWORD name_len) {
    BYTE target[11];
    DWORD off;

    nb_zero(&g_dir_entry, sizeof(g_dir_entry));

    if (dir_buf == NULL || name_in == NULL) {
        return NB_ERR_NULL;
    }
    fat_format_83_name(name_in, name_len, target);

    for (off = 0u; off + DIR_ENTRY_SIZE <= dir_size; off += DIR_ENTRY_SIZE) {
        const BYTE *e = dir_buf + off;
        BYTE first = e[0];
        BYTE attr = e[11];
        if (first == 0x00u) {
            break;
        }
        if (first == 0xE5u) {
            continue;
        }
        if (attr == DIR_ATTR_LFN) {
            continue;
        }
        if ((attr & DIR_ATTR_VOLUME_ID) != 0u) {
            continue;
        }
        if (nb_memeq(e, target, 11u)) {
            WORD hi = rd_u16le(e + 20u);
            WORD lo = rd_u16le(e + 26u);
            g_dir_entry.found = 1u;
            nb_copy(g_dir_entry.name11, e, 11u);
            g_dir_entry.attr = attr;
            g_dir_entry.wrt_time = rd_u16le(e + 22u);
            g_dir_entry.wrt_date = rd_u16le(e + 24u);
            g_dir_entry.first_cluster = ((DWORD)hi << 16) | (DWORD)lo;
            g_dir_entry.file_size = rd_u32le(e + 28u);
            g_dir_entry.entry_offset = off;
            return (INT32)(off / DIR_ENTRY_SIZE);
        }
    }
    return NB_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 fat_dir_found(void) { return (INT32)g_dir_entry.found; }
WASM_EXPORT DWORD fat_dir_get_attr(void) { return g_dir_entry.attr; }
WASM_EXPORT DWORD fat_dir_get_first_cluster(void) { return g_dir_entry.first_cluster; }
WASM_EXPORT DWORD fat_dir_get_file_size(void) { return g_dir_entry.file_size; }
WASM_EXPORT DWORD fat_dir_get_entry_offset(void) { return g_dir_entry.entry_offset; }
WASM_EXPORT const BYTE *fat_dir_get_name11_ptr(void) { return g_dir_entry.name11; }

WASM_EXPORT INT32 fat_find_in_image(const BYTE *img, DWORD img_size,
                                    const BYTE *name_in, DWORD name_len) {
    DWORD bps;
    DWORD fat_off;
    DWORD fat_bytes;
    DWORD bpc;
    DWORD cur;
    DWORD steps = 0u;
    INT32 rc;

    if (img == NULL || name_in == NULL) {
        return NB_ERR_NULL;
    }
    if (!g_bpb.valid || g_bpb.fs_type == FS_UNKNOWN || g_bpb.fs_type == FS_NTFS) {
        return NB_ERR_UNSUPPORTED;
    }
    bps = g_bpb.bytes_per_sector;

    if (g_bpb.fs_type == FS_FAT12 || g_bpb.fs_type == FS_FAT16) {
        DWORD root_off = g_bpb.root_dir_lba * bps;
        DWORD root_bytes = g_bpb.root_dir_sectors * bps;
        if (root_off >= img_size) {
            return NB_ERR_BOUNDS;
        }
        if (root_off + root_bytes > img_size) {
            root_bytes = img_size - root_off;
        }
        return fat_find_dir_entry(img + root_off, root_bytes, name_in, name_len);
    }

    /* FAT32: walk root cluster chain */
    fat_off = g_bpb.fat_start_lba * bps;
    fat_bytes = g_bpb.fat_size_sectors * bps;
    if (fat_off >= img_size) {
        return NB_ERR_BOUNDS;
    }
    if (fat_off + fat_bytes > img_size) {
        fat_bytes = img_size - fat_off;
    }
    bpc = g_bpb.bytes_per_cluster;
    cur = g_bpb.root_cluster;

    while (cur >= 2u && !fat_is_eoc(FS_FAT32, cur) && steps < FAT_MAX_CHAIN_STEPS) {
        DWORD lba = fat_cluster_to_lba(cur);
        DWORD off = lba * bps;
        if (off >= img_size) {
            return NB_ERR_BOUNDS;
        }
        if (off + bpc > img_size) {
            return NB_ERR_BOUNDS;
        }
        rc = fat_find_dir_entry(img + off, bpc, name_in, name_len);
        if (rc >= 0) {
            return rc;
        }
        cur = fat_get_next_cluster(img + fat_off, fat_bytes, FS_FAT32, cur);
        steps++;
    }
    return NB_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 fat_read_file_from_image(const BYTE *img, DWORD img_size,
                                           DWORD first_cluster, DWORD file_size,
                                           BYTE *out_buf, DWORD out_cap) {
    DWORD bps;
    DWORD bpc;
    DWORD fat_off;
    DWORD fat_bytes;
    DWORD cur;
    DWORD written = 0u;
    DWORD remaining;
    DWORD steps = 0u;

    if (img == NULL || out_buf == NULL) {
        return NB_ERR_NULL;
    }
    if (!g_bpb.valid || g_bpb.fs_type == FS_UNKNOWN || g_bpb.fs_type == FS_NTFS) {
        return NB_ERR_UNSUPPORTED;
    }
    if (file_size == 0u) {
        return 0;
    }
    bps = g_bpb.bytes_per_sector;
    bpc = g_bpb.bytes_per_cluster;
    fat_off = g_bpb.fat_start_lba * bps;
    fat_bytes = g_bpb.fat_size_sectors * bps;
    if (fat_off >= img_size) {
        return NB_ERR_BOUNDS;
    }
    if (fat_off + fat_bytes > img_size) {
        fat_bytes = img_size - fat_off;
    }
    remaining = (file_size < out_cap) ? file_size : out_cap;
    cur = first_cluster;

    while (remaining > 0u && cur >= 2u &&
           !fat_is_eoc(g_bpb.fs_type, cur) && steps < FAT_MAX_CHAIN_STEPS) {
        DWORD lba = fat_cluster_to_lba(cur);
        DWORD off = lba * bps;
        DWORD chunk = (remaining < bpc) ? remaining : bpc;
        if (off >= img_size || off + chunk > img_size) {
            return NB_ERR_BOUNDS;
        }
        if (fat_is_bad(g_bpb.fs_type, cur)) {
            return NB_ERR_CORRUPT_CHAIN;
        }
        nb_copy(out_buf + written, img + off, chunk);
        written += chunk;
        remaining -= chunk;
        cur = fat_get_next_cluster(img + fat_off, fat_bytes, g_bpb.fs_type, cur);
        steps++;
    }
    return (INT32)written;
}

WASM_EXPORT DWORD ntldr_probe_boot_files(const BYTE *img, DWORD img_size) {
    static const char *const k_names[6] = {
        "IO.SYS",
        "MSDOS.SYS",
        "COMMAND.COM",
        "NTLDR",
        "NTDETECT.COM",
        "BOOT.INI"
    };
    DWORD mask = 0u;
    DWORD i;
    if (img == NULL || !g_bpb.valid) {
        return 0u;
    }
    if (g_bpb.fs_type == FS_UNKNOWN || g_bpb.fs_type == FS_NTFS) {
        return 0u;
    }
    for (i = 0u; i < 6u; i++) {
        DWORD len = (DWORD)nb_strnlen((const BYTE *)k_names[i], 16u);
        if (fat_find_in_image(img, img_size, (const BYTE *)k_names[i], len) >= 0) {
            mask |= (1u << i);
        }
    }
    return mask;
}

/* ============================================================================
 * 3. boot.ini parser (ARC paths, timeout, default, options/switches)
 * ============================================================================ */

INTERNAL INT32 parse_uint_dec(const BYTE *s, size_t len, DWORD *out_val) {
    size_t i = 0u;
    DWORD val = 0u;
    if (len == 0u) {
        return 0;
    }
    while (i < len && nb_isdigit(s[i])) {
        DWORD d = (DWORD)(s[i] - (BYTE)'0');
        if (val > (0xFFFFFFFFu - d) / 10u) {
            return 0;
        }
        val = val * 10u + d;
        i++;
    }
    if (i == 0u) {
        return 0;
    }
    *out_val = val;
    return (INT32)i;
}

INTERNAL INT32 parse_signed_dec(const BYTE *s, size_t len, INT32 *out_val) {
    size_t i = 0u;
    INT32 neg = 0;
    DWORD u = 0u;
    INT32 consumed;
    if (len == 0u) {
        return 0;
    }
    if (s[i] == (BYTE)'-') {
        neg = 1;
        i++;
    } else if (s[i] == (BYTE)'+') {
        i++;
    }
    consumed = parse_uint_dec(s + i, len - i, &u);
    if (consumed <= 0) {
        return 0;
    }
    *out_val = neg ? -(INT32)u : (INT32)u;
    return (INT32)(i + (size_t)consumed);
}

INTERNAL INT32 parse_arc_func_num(const BYTE *s, size_t len, const char *kw,
                                  size_t *pos, DWORD *out_val, INT32 is_hex) {
    size_t i = *pos;
    size_t kw_len = 0u;
    DWORD val = 0u;
    size_t digits = 0u;

    while (kw[kw_len] != '\0') {
        kw_len++;
    }
    if (i + kw_len + 2u > len) {
        return 0;
    }
    if (!nb_str_starts_ci(s + i, len - i, kw)) {
        return 0;
    }
    i += kw_len;
    if (s[i] != (BYTE)'(') {
        return 0;
    }
    i++;
    while (i < len && s[i] != (BYTE)')') {
        if (is_hex) {
            if (!nb_ishex(s[i])) {
                return 0;
            }
            val = (val << 4) | nb_hexval(s[i]);
        } else {
            if (!nb_isdigit(s[i])) {
                return 0;
            }
            val = val * 10u + (DWORD)(s[i] - (BYTE)'0');
        }
        digits++;
        i++;
    }
    if (digits == 0u || i >= len || s[i] != (BYTE)')') {
        return 0;
    }
    *pos = i + 1u;
    *out_val = val;
    return 1;
}

INTERNAL void parse_arc_path(const BYTE *arc, size_t arc_len, BootIniEntry *e) {
    size_t pos = 0u;
    e->arc_bus = ARC_BUS_UNKNOWN;

    if (parse_arc_func_num(arc, arc_len, "multi", &pos, &e->arc_bus_num, 0)) {
        e->arc_bus = ARC_BUS_MULTI;
    } else if (parse_arc_func_num(arc, arc_len, "scsi", &pos, &e->arc_bus_num, 0)) {
        e->arc_bus = ARC_BUS_SCSI;
    } else if (parse_arc_func_num(arc, arc_len, "signature", &pos, &e->arc_bus_num, 1)) {
        e->arc_bus = ARC_BUS_SIGNATURE;
    } else {
        return;
    }

    (void)parse_arc_func_num(arc, arc_len, "disk", &pos, &e->arc_disk, 0);
    (void)parse_arc_func_num(arc, arc_len, "rdisk", &pos, &e->arc_rdisk, 0);
    (void)parse_arc_func_num(arc, arc_len, "partition", &pos, &e->arc_partition, 0);

    if (pos < arc_len) {
        nb_copy_cstr(e->sys_root, sizeof(e->sys_root), arc + pos, arc_len - pos);
    }
}

INTERNAL void parse_boot_option_token(const BYTE *tok, size_t len, BootIniEntry *e) {
    if (len == 0u || tok[0] != (BYTE)'/') {
        return;
    }
    tok++;
    len--;

    if (nb_strieq_n(tok, len, "fastdetect")) {
        e->opt_flags |= BOOTOPT_FASTDETECT;
    } else if (nb_str_starts_ci(tok, len, "fastdetect=")) {
        e->opt_flags |= BOOTOPT_FASTDETECT;
        if (len > 14u && nb_str_starts_ci(tok + 11u, len - 11u, "COM")) {
            (void)parse_uint_dec(tok + 14u, len - 14u, &e->fastdetect_com);
        }
    } else if (nb_str_starts_ci(tok, len, "noexecute=")) {
        const BYTE *v = tok + 10u;
        size_t vl = len - 10u;
        e->opt_flags |= BOOTOPT_NOEXECUTE;
        if (nb_strieq_n(v, vl, "optin")) {
            e->noexecute_mode = NOEXEC_OPTIN;
        } else if (nb_strieq_n(v, vl, "optout")) {
            e->noexecute_mode = NOEXEC_OPTOUT;
        } else if (nb_strieq_n(v, vl, "alwayson")) {
            e->noexecute_mode = NOEXEC_ALWAYSON;
        } else if (nb_strieq_n(v, vl, "alwaysoff")) {
            e->noexecute_mode = NOEXEC_ALWAYSOFF;
        }
    } else if (nb_strieq_n(tok, len, "pae")) {
        e->opt_flags |= BOOTOPT_PAE;
    } else if (nb_strieq_n(tok, len, "nopae")) {
        e->opt_flags |= BOOTOPT_NOPAE;
    } else if (nb_strieq_n(tok, len, "debug")) {
        e->opt_flags |= BOOTOPT_DEBUG;
    } else if (nb_strieq_n(tok, len, "nodebug")) {
        e->opt_flags |= BOOTOPT_NODEBUG;
    } else if (nb_strieq_n(tok, len, "sos")) {
        e->opt_flags |= BOOTOPT_SOS;
    } else if (nb_strieq_n(tok, len, "noguiboot")) {
        e->opt_flags |= BOOTOPT_NOGUIBOOT;
    } else if (nb_strieq_n(tok, len, "bootlog")) {
        e->opt_flags |= BOOTOPT_BOOTLOG;
    } else if (nb_strieq_n(tok, len, "basevideo")) {
        e->opt_flags |= BOOTOPT_BASEVIDEO;
    } else if (nb_strieq_n(tok, len, "onecpu")) {
        e->opt_flags |= BOOTOPT_ONECPU;
    } else if (nb_strieq_n(tok, len, "detecthal")) {
        e->opt_flags |= BOOTOPT_DETECTHAL;
    } else if (nb_strieq_n(tok, len, "crashdebug")) {
        e->opt_flags |= BOOTOPT_CRASHDEBUG;
    } else if (nb_str_starts_ci(tok, len, "safeboot:")) {
        const BYTE *v = tok + 9u;
        size_t vl = len - 9u;
        e->opt_flags |= BOOTOPT_SAFEBOOT;
        if (nb_strieq_n(v, vl, "minimal")) {
            e->safeboot_mode = SAFEBOOT_MINIMAL;
        } else if (nb_strieq_n(v, vl, "network")) {
            e->safeboot_mode = SAFEBOOT_NETWORK;
        } else if (nb_strieq_n(v, vl, "dsrepair")) {
            e->safeboot_mode = SAFEBOOT_DSREPAIR;
        }
    } else if (nb_str_starts_ci(tok, len, "baudrate=")) {
        e->opt_flags |= BOOTOPT_BAUDRATE;
        (void)parse_uint_dec(tok + 9u, len - 9u, &e->baudrate);
    } else if (nb_str_starts_ci(tok, len, "debugport=")) {
        const BYTE *v = tok + 10u;
        size_t vl = len - 10u;
        e->opt_flags |= BOOTOPT_DEBUGPORT;
        if (vl > 3u && nb_str_starts_ci(v, vl, "COM")) {
            (void)parse_uint_dec(v + 3u, vl - 3u, &e->debugport);
        }
    } else if (nb_str_starts_ci(tok, len, "maxmem=")) {
        e->opt_flags |= BOOTOPT_MAXMEM;
        (void)parse_uint_dec(tok + 7u, len - 7u, &e->maxmem_mb);
    } else if (nb_str_starts_ci(tok, len, "numproc=")) {
        e->opt_flags |= BOOTOPT_NUMPROC;
        (void)parse_uint_dec(tok + 8u, len - 8u, &e->numproc);
    }
}

INTERNAL void parse_boot_options(const BYTE *opts, size_t len, BootIniEntry *e) {
    size_t i = 0u;
    nb_copy_cstr(e->opts, sizeof(e->opts), opts, len);
    while (i < len) {
        size_t start;
        while (i < len && nb_isspace(opts[i])) {
            i++;
        }
        start = i;
        while (i < len && !nb_isspace(opts[i])) {
            i++;
        }
        if (i > start) {
            parse_boot_option_token(opts + start, i - start, e);
        }
    }
}

WASM_EXPORT INT32 bootini_parse(const BYTE *text, DWORD len) {
    DWORD pos = 0u;
    INT32 section = 0; /* 0=none, 1=boot loader, 2=operating systems */
    DWORD i;

    nb_zero(&g_bootini, sizeof(g_bootini));
    g_bootini.timeout = 30;
    g_bootini.default_index = -1;

    if (text == NULL) {
        return NB_ERR_NULL;
    }

    while (pos < len) {
        DWORD line_start = pos;
        DWORD line_end;
        const BYTE *l;
        size_t ll;

        while (pos < len && text[pos] != (BYTE)'\n' && text[pos] != (BYTE)'\r') {
            pos++;
        }
        line_end = pos;
        while (pos < len && (text[pos] == (BYTE)'\n' || text[pos] == (BYTE)'\r')) {
            pos++;
        }

        l = text + line_start;
        ll = (size_t)(line_end - line_start);

        while (ll > 0u && nb_isspace(l[0])) {
            l++;
            ll--;
        }
        while (ll > 0u && nb_isspace(l[ll - 1u])) {
            ll--;
        }
        if (ll == 0u || l[0] == (BYTE)';' || l[0] == (BYTE)'#') {
            continue;
        }

        if (l[0] == (BYTE)'[' && l[ll - 1u] == (BYTE)']') {
            const BYTE *sn = l + 1u;
            size_t sl = ll - 2u;
            while (sl > 0u && nb_isspace(sn[0])) {
                sn++;
                sl--;
            }
            while (sl > 0u && nb_isspace(sn[sl - 1u])) {
                sl--;
            }
            if (nb_strieq_n(sn, sl, "boot loader")) {
                section = 1;
            } else if (nb_strieq_n(sn, sl, "operating systems")) {
                section = 2;
            } else {
                section = 0;
            }
            continue;
        }

        if (section == 1) {
            size_t eq = 0u;
            while (eq < ll && l[eq] != (BYTE)'=') {
                eq++;
            }
            if (eq >= ll) {
                continue;
            }
            {
                const BYTE *k = l;
                size_t kl = eq;
                const BYTE *v = l + eq + 1u;
                size_t vl = ll - eq - 1u;
                while (kl > 0u && nb_isspace(k[kl - 1u])) {
                    kl--;
                }
                while (vl > 0u && nb_isspace(v[0])) {
                    v++;
                    vl--;
                }
                if (nb_strieq_n(k, kl, "timeout")) {
                    INT32 tval = 30;
                    if (parse_signed_dec(v, vl, &tval) > 0) {
                        g_bootini.timeout = tval;
                    }
                } else if (nb_strieq_n(k, kl, "default")) {
                    nb_copy_cstr(g_bootini.default_path,
                                 sizeof(g_bootini.default_path), v, vl);
                }
            }
        } else if (section == 2 && g_bootini.entry_count < BOOTINI_MAX_ENTRIES) {
            size_t eq = 0u;
            BootIniEntry *e;
            const BYTE *k;
            size_t kl;
            const BYTE *v;
            size_t vl;

            while (eq < ll && l[eq] != (BYTE)'=') {
                eq++;
            }
            if (eq >= ll) {
                continue;
            }
            k = l;
            kl = eq;
            v = l + eq + 1u;
            vl = ll - eq - 1u;
            while (kl > 0u && nb_isspace(k[kl - 1u])) {
                kl--;
            }
            while (vl > 0u && nb_isspace(v[0])) {
                v++;
                vl--;
            }
            if (kl == 0u) {
                continue;
            }

            e = &g_bootini.entries[g_bootini.entry_count];
            nb_zero(e, sizeof(*e));
            nb_copy_cstr(e->arc_path, sizeof(e->arc_path), k, kl);
            parse_arc_path(k, kl, e);

            if (vl > 0u && (v[0] == (BYTE)'"' || v[0] == (BYTE)'\'')) {
                BYTE q = v[0];
                size_t close_q = 1u;
                while (close_q < vl && v[close_q] != q) {
                    close_q++;
                }
                nb_copy_cstr(e->desc, sizeof(e->desc), v + 1u, close_q - 1u);
                if (close_q + 1u < vl) {
                    size_t opt_start = close_q + 1u;
                    while (opt_start < vl && nb_isspace(v[opt_start])) {
                        opt_start++;
                    }
                    if (opt_start < vl) {
                        parse_boot_options(v + opt_start, vl - opt_start, e);
                    }
                }
            } else {
                nb_copy_cstr(e->desc, sizeof(e->desc), v, vl);
            }
            g_bootini.entry_count++;
        }
    }

    for (i = 0u; i < g_bootini.entry_count; i++) {
        if (nb_strieq_cstr(g_bootini.entries[i].arc_path, g_bootini.default_path)) {
            g_bootini.default_index = (INT32)i;
            break;
        }
    }

    g_bootini.valid = 1u;
    return (INT32)g_bootini.entry_count;
}

WASM_EXPORT INT32 bootini_get_timeout(void) { return g_bootini.timeout; }
WASM_EXPORT DWORD bootini_get_entry_count(void) { return g_bootini.entry_count; }
WASM_EXPORT INT32 bootini_get_default_index(void) { return g_bootini.default_index; }
WASM_EXPORT const BYTE *bootini_get_default_ptr(void) { return g_bootini.default_path; }

WASM_EXPORT DWORD bootini_get_entry_arc_bus(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_bus : ARC_BUS_UNKNOWN;
}
WASM_EXPORT DWORD bootini_get_entry_bus_num(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_bus_num : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_disk(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_disk : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_rdisk(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_rdisk : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_partition(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_partition : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_opt_flags(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].opt_flags : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_noexecute(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].noexecute_mode : NOEXEC_UNSPECIFIED;
}
WASM_EXPORT DWORD bootini_get_entry_safeboot(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].safeboot_mode : SAFEBOOT_NONE;
}
WASM_EXPORT DWORD bootini_get_entry_baudrate(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].baudrate : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_debugport(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].debugport : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_maxmem_mb(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].maxmem_mb : 0u;
}
WASM_EXPORT DWORD bootini_get_entry_numproc(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].numproc : 0u;
}
WASM_EXPORT const BYTE *bootini_get_entry_arc_ptr(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].arc_path : g_str;
}
WASM_EXPORT const BYTE *bootini_get_entry_sysroot_ptr(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].sys_root : g_str;
}
WASM_EXPORT const BYTE *bootini_get_entry_desc_ptr(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].desc : g_str;
}
WASM_EXPORT const BYTE *bootini_get_entry_opts_ptr(DWORD idx) {
    return (idx < g_bootini.entry_count) ? g_bootini.entries[idx].opts : g_str;
}

/* ============================================================================
 * 4. E820 memory map builder and validator
 * ============================================================================ */

WASM_EXPORT void e820_reset(void) {
    nb_zero(&g_e820, sizeof(g_e820));
}

WASM_EXPORT INT32 e820_add(DWORD base_lo, DWORD base_hi,
                           DWORD len_lo, DWORD len_hi,
                           DWORD type, DWORD acpi_attr) {
    QWORD base = (QWORD)base_lo | ((QWORD)base_hi << 32);
    QWORD length = (QWORD)len_lo | ((QWORD)len_hi << 32);
    E820Entry *e;

    if (g_e820.count >= E820_MAX_ENTRIES) {
        return NB_ERR_CAPACITY;
    }
    if (length == 0u) {
        return NB_ERR_INVALID;
    }
    if (base + length < base) {
        return NB_ERR_OVERFLOW;
    }
    if (type < E820_TYPE_USABLE || type > E820_TYPE_BAD) {
        return NB_ERR_INVALID;
    }

    e = &g_e820.entries[g_e820.count++];
    e->base = base;
    e->length = length;
    e->type = type;
    e->acpi_attr = (acpi_attr == 0u) ? 1u : acpi_attr;
    return (INT32)(g_e820.count - 1u);
}

WASM_EXPORT INT32 e820_build_default_pc_map(DWORD ram_mb) {
    QWORD total_bytes;
    if (ram_mb < 2u) {
        return NB_ERR_INVALID;
    }
    e820_reset();
    total_bytes = (QWORD)ram_mb * 1024u * 1024u;
    /* 0x00000 - 0x9FC00: 639 KiB conventional usable RAM */
    e820_add(0x00000000u, 0u, 0x0009FC00u, 0u, E820_TYPE_USABLE, 1u);
    /* 0x9FC00 - 0xA0000: 1 KiB EBDA reserved */
    e820_add(0x0009FC00u, 0u, 0x00000400u, 0u, E820_TYPE_RESERVED, 1u);
    /* 0xF0000 - 0x100000: 64 KiB system BIOS ROM reserved */
    e820_add(0x000F0000u, 0u, 0x00010000u, 0u, E820_TYPE_RESERVED, 1u);
    /* 0x100000 - end of RAM (capped below 4 GiB PCI hole for legacy E820) */
    if (total_bytes > 0x00100000u) {
        QWORD ext_end = (total_bytes > 0xE0000000u) ? 0xE0000000u : total_bytes;
        QWORD ext_len = ext_end - 0x00100000u;
        e820_add(0x00100000u, 0u, (DWORD)ext_len, (DWORD)(ext_len >> 32),
                 E820_TYPE_USABLE, 1u);
        if (total_bytes > 0xE0000000u) {
            QWORD hi_len = total_bytes - 0xE0000000u;
            e820_add(0x00000000u, 1u, (DWORD)hi_len, (DWORD)(hi_len >> 32),
                     E820_TYPE_USABLE, 1u);
        }
    }
    return (INT32)g_e820.count;
}

WASM_EXPORT INT32 e820_serialize(BYTE *out_buf, DWORD out_cap, INT32 include_acpi) {
    DWORD esize = include_acpi ? E820_ENTRY_EXT_SIZE : E820_ENTRY_SIZE;
    DWORD needed = g_e820.count * esize;
    DWORD i;
    if (out_buf == NULL) {
        return NB_ERR_NULL;
    }
    if (out_cap < needed) {
        return NB_ERR_CAPACITY;
    }
    for (i = 0u; i < g_e820.count; i++) {
        BYTE *p = out_buf + i * esize;
        wr_u64le(p, g_e820.entries[i].base);
        wr_u64le(p + 8, g_e820.entries[i].length);
        wr_u32le(p + 16, g_e820.entries[i].type);
        if (include_acpi) {
            wr_u32le(p + 20, g_e820.entries[i].acpi_attr);
        }
    }
    return (INT32)needed;
}

WASM_EXPORT INT32 e820_validate_raw(const BYTE *buf, DWORD len, DWORD entry_size) {
    DWORD count;
    DWORD i;
    DWORD j;
    if (buf == NULL) {
        return NB_ERR_NULL;
    }
    if (entry_size != E820_ENTRY_SIZE && entry_size != E820_ENTRY_EXT_SIZE) {
        return NB_ERR_INVALID;
    }
    if (len == 0u || (len % entry_size) != 0u) {
        return NB_ERR_SIZE;
    }
    count = len / entry_size;
    for (i = 0u; i < count; i++) {
        const BYTE *p = buf + i * entry_size;
        QWORD base = rd_u64le(p);
        QWORD size = rd_u64le(p + 8);
        DWORD type = rd_u32le(p + 16);
        QWORD end;
        if (size == 0u || type < E820_TYPE_USABLE || type > E820_TYPE_BAD) {
            return NB_ERR_INVALID;
        }
        end = base + size;
        if (end < base) {
            return NB_ERR_OVERFLOW;
        }
        for (j = i + 1u; j < count; j++) {
            const BYTE *q = buf + j * entry_size;
            QWORD qbase = rd_u64le(q);
            QWORD qsize = rd_u64le(q + 8);
            QWORD qend = qbase + qsize;
            if (base < qend && qbase < end) {
                return NB_ERR_FORMAT;
            }
        }
    }
    return (INT32)count;
}

WASM_EXPORT DWORD e820_get_count(void) { return g_e820.count; }
WASM_EXPORT DWORD e820_get_base_lo(DWORD idx) {
    return (idx < g_e820.count) ? (DWORD)g_e820.entries[idx].base : 0u;
}
WASM_EXPORT DWORD e820_get_base_hi(DWORD idx) {
    return (idx < g_e820.count) ? (DWORD)(g_e820.entries[idx].base >> 32) : 0u;
}
WASM_EXPORT DWORD e820_get_len_lo(DWORD idx) {
    return (idx < g_e820.count) ? (DWORD)g_e820.entries[idx].length : 0u;
}
WASM_EXPORT DWORD e820_get_len_hi(DWORD idx) {
    return (idx < g_e820.count) ? (DWORD)(g_e820.entries[idx].length >> 32) : 0u;
}
WASM_EXPORT DWORD e820_get_type(DWORD idx) {
    return (idx < g_e820.count) ? g_e820.entries[idx].type : 0u;
}

INTERNAL QWORD e820_sum_usable(void) {
    QWORD total = 0u;
    DWORD i;
    for (i = 0u; i < g_e820.count; i++) {
        if (g_e820.entries[i].type == E820_TYPE_USABLE) {
            total += g_e820.entries[i].length;
        }
    }
    return total;
}

WASM_EXPORT DWORD e820_get_usable_bytes_lo(void) {
    return (DWORD)(e820_sum_usable() & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD e820_get_usable_bytes_hi(void) {
    return (DWORD)(e820_sum_usable() >> 32);
}

/* ============================================================================
 * 5. INT 13h Extended Read/Write Disk Address Packet (16-byte DAP)
 * ============================================================================ */

WASM_EXPORT DWORD int13_segoff_to_linear(WORD seg, WORD off) {
    return ((DWORD)seg << 4) + (DWORD)off;
}

WASM_EXPORT INT32 int13_dap_build(BYTE *out_dap, WORD sector_count,
                                  WORD buf_seg, WORD buf_off,
                                  DWORD lba_lo, DWORD lba_hi) {
    DWORD linear;
    DWORD transfer_bytes;
    QWORD lba;

    if (out_dap == NULL) {
        return NB_ERR_NULL;
    }
    if (sector_count == 0u || sector_count > DAP_MAX_SECTORS) {
        return NB_ERR_INVALID;
    }
    linear = int13_segoff_to_linear(buf_seg, buf_off);
    transfer_bytes = (DWORD)sector_count * MBR_SECTOR_SIZE;
    if (linear + transfer_bytes > 0x100000u) {
        return NB_ERR_BOUNDS;
    }
    lba = (QWORD)lba_lo | ((QWORD)lba_hi << 32);

    out_dap[0] = (BYTE)DAP_SIZE;
    out_dap[1] = 0u;
    wr_u16le(out_dap + 2, sector_count);
    wr_u16le(out_dap + 4, buf_off);
    wr_u16le(out_dap + 6, buf_seg);
    wr_u64le(out_dap + 8, lba);
    return NB_OK;
}

WASM_EXPORT INT32 int13_dap_validate(const BYTE *dap, DWORD len) {
    BYTE size;
    BYTE reserved;
    WORD count;
    WORD off;
    WORD seg;
    DWORD linear;
    DWORD transfer_bytes;

    if (dap == NULL) {
        return NB_ERR_NULL;
    }
    if (len < DAP_SIZE) {
        return NB_ERR_SIZE;
    }
    size = dap[0];
    reserved = dap[1];
    count = rd_u16le(dap + 2);
    off = rd_u16le(dap + 4);
    seg = rd_u16le(dap + 6);

    if (size != DAP_SIZE || reserved != 0u) {
        return NB_ERR_FORMAT;
    }
    if (count == 0u || count > DAP_MAX_SECTORS) {
        return NB_ERR_INVALID;
    }
    linear = int13_segoff_to_linear(seg, off);
    transfer_bytes = (DWORD)count * MBR_SECTOR_SIZE;
    if (linear + transfer_bytes > 0x100000u) {
        return NB_ERR_BOUNDS;
    }
    return NB_OK;
}

WASM_EXPORT DWORD int13_dap_get_sector_count(const BYTE *dap) {
    if (dap == NULL) {
        return 0u;
    }
    return (DWORD)rd_u16le(dap + 2);
}

WASM_EXPORT DWORD int13_dap_get_linear_addr(const BYTE *dap) {
    if (dap == NULL) {
        return 0u;
    }
    return int13_segoff_to_linear(rd_u16le(dap + 6), rd_u16le(dap + 4));
}

WASM_EXPORT DWORD int13_dap_get_lba_lo(const BYTE *dap) {
    if (dap == NULL) {
        return 0u;
    }
    return rd_u32le(dap + 8);
}

WASM_EXPORT DWORD int13_dap_get_lba_hi(const BYTE *dap) {
    if (dap == NULL) {
        return 0u;
    }
    return rd_u32le(dap + 12);
}
