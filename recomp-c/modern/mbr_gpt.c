/*
 * Standalone freestanding wasm32 MBR and UEFI GPT disk partition table
 * parser, builder, validator, and IEEE CRC-32 verifier.
 *
 * Backing subsystems:
 *   - virtdisk.dll / diskpart.exe partition table inspection and creation
 *   - 512-byte Master Boot Record (MBR) and Protective MBR (type 0xEE)
 *   - UEFI GPT Header ("EFI PART", revision 0x00010000) parser and builder
 *   - 128-byte GPT partition entry parser and builder (UTF-16LE name codec)
 *   - IEEE 802.3 CRC-32 verification for header and partition entry array
 *   - Known GPT partition type GUID classifier and mixed-endian GUID codec
 *
 * Specification origins:
 *   - IBM PC / BIOS Master Boot Record layout (offset 446, sig 0x55AA)
 *   - UEFI Specification, Chapter 5: GUID Partition Table (GPT) Disk Layout
 *   - IEEE 802.3 / ISO 3309 CRC-32 (reflected polynomial 0xEDB88320)
 *   - Microsoft / RFC 4122 mixed-endian GUID binary representation
 *   - Unicode UTF-16LE / UTF-8 encoding (RFC 3629)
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

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module constants & static buffer capacities ---- */

#define MBRGPT_MODULE_VERSION       0x00010000u

#define MBRGPT_IN_BUF_CAP           (256u * 1024u)
#define MBRGPT_OUT_BUF_CAP          (64u * 1024u)
#define MBRGPT_AUX_BUF_CAP          (16u * 1024u)

#define MBR_SECTOR_SIZE             512u
#define MBR_BOOTSTRAP_SIZE          440u
#define MBR_DISK_SIG_OFFSET         440u
#define MBR_COPY_PROTECT_OFFSET     444u
#define MBR_PART_TABLE_OFFSET       446u
#define MBR_PART_ENTRY_SIZE         16u
#define MBR_PART_COUNT              4u
#define MBR_SIGNATURE_OFFSET        510u
#define MBR_SIGNATURE               0xAA55u

#define MBR_STATUS_INACTIVE         0x00u
#define MBR_STATUS_ACTIVE           0x80u

#define MBR_TYPE_EMPTY              0x00u
#define MBR_TYPE_EXTENDED_CHS       0x05u
#define MBR_TYPE_NTFS_EXFAT         0x07u
#define MBR_TYPE_FAT32_CHS          0x0Bu
#define MBR_TYPE_FAT32_LBA          0x0Cu
#define MBR_TYPE_EXTENDED_LBA       0x0Fu
#define MBR_TYPE_LINUX_SWAP         0x82u
#define MBR_TYPE_LINUX_FS           0x83u
#define MBR_TYPE_GPT_PROTECTIVE     0xEEu
#define MBR_TYPE_EFI_SYSTEM         0xEFu

#define GPT_SIG_LO                  0x20494645u /* "EFI " */
#define GPT_SIG_HI                  0x54524150u /* "PART" */
#define GPT_REVISION_1_0            0x00010000u
#define GPT_HEADER_MIN_SIZE         92u
#define GPT_ENTRY_MIN_SIZE          128u
#define GPT_ENTRY_NAME_OFFSET       56u
#define GPT_ENTRY_NAME_BYTES        72u
#define GPT_ENTRY_NAME_UNITS        36u
#define GPT_GUID_SIZE               16u
#define GPT_GUID_STR_LEN            36u
#define GPT_MAX_PARSED_ENTRIES      128u

/* ---- Protective MBR classification ---- */

#define MBR_PROTECTIVE_NONE         0u
#define MBR_PROTECTIVE_VALID        1u
#define MBR_PROTECTIVE_HYBRID       2u

/* ---- GPT partition type GUID classification IDs ---- */

#define GPT_PART_TYPE_UNKNOWN       0u
#define GPT_PART_TYPE_UNUSED        1u
#define GPT_PART_TYPE_EFI_SYSTEM    2u
#define GPT_PART_TYPE_MSR           3u
#define GPT_PART_TYPE_BASIC_DATA    4u
#define GPT_PART_TYPE_WIN_RECOVERY  5u
#define GPT_PART_TYPE_LINUX_FS      6u
#define GPT_PART_TYPE_LINUX_SWAP    7u
#define GPT_PART_TYPE_BIOS_BOOT     8u
#define GPT_PART_TYPE_LINUX_LVM     9u
#define GPT_PART_TYPE_APPLE_APFS    10u

/* ---- GPT attribute bits ---- */

#define GPT_ATTR_PLATFORM_REQUIRED  (1ULL << 0)
#define GPT_ATTR_EFI_IGNORE         (1ULL << 1)
#define GPT_ATTR_LEGACY_BOOTABLE    (1ULL << 2)
#define GPT_ATTR_READ_ONLY          (1ULL << 60)
#define GPT_ATTR_HIDDEN             (1ULL << 62)
#define GPT_ATTR_NO_DRIVE_LETTER    (1ULL << 63)

/* ---- Status / error codes ---- */

#define MBRGPT_OK                   0
#define MBRGPT_ERR_INVALID          -1
#define MBRGPT_ERR_TRUNCATED        -2
#define MBRGPT_ERR_BAD_SIGNATURE    -3
#define MBRGPT_ERR_BAD_REVISION     -4
#define MBRGPT_ERR_BAD_HEADER_SIZE  -5
#define MBRGPT_ERR_BAD_HEADER_CRC   -6
#define MBRGPT_ERR_BAD_ARRAY_CRC    -7
#define MBRGPT_ERR_BAD_ENTRY_SIZE   -8
#define MBRGPT_ERR_BAD_RANGE        -9
#define MBRGPT_ERR_BUFFER_SMALL     -10
#define MBRGPT_ERR_BAD_GUID         -11
#define MBRGPT_ERR_BAD_INDEX        -12
#define MBRGPT_ERR_OVERFLOW         -13
#define MBRGPT_ERR_RESERVED_NONZERO -14

/* ---- Freestanding memory helpers (volatile to prevent builtin lowering) ---- */

INTERNAL void mem_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = dst;
    for (DWORD i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = dst;
    for (DWORD i = 0; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL int mem_eq(const BYTE *a, const BYTE *b, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL DWORD cstr_len(const BYTE *s) {
    DWORD n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL DWORD read_le16(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8);
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD read_le64(const BYTE *p) {
    return (QWORD)read_le32(p) | ((QWORD)read_le32(p + 4) << 32);
}

INTERNAL void write_le16(BYTE *p, DWORD v) {
    volatile BYTE *d = p;
    d[0] = (BYTE)(v & 0xFFu);
    d[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    volatile BYTE *d = p;
    d[0] = (BYTE)(v & 0xFFu);
    d[1] = (BYTE)((v >> 8) & 0xFFu);
    d[2] = (BYTE)((v >> 16) & 0xFFu);
    d[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_le64(BYTE *p, QWORD v) {
    write_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFULL));
}

/* ---- Parsed state structures ---- */

typedef struct {
    BYTE  status;
    BYTE  bootable;
    BYTE  type;
    BYTE  chs_start_head;
    BYTE  chs_start_sector;
    WORD  chs_start_cyl;
    BYTE  chs_end_head;
    BYTE  chs_end_sector;
    WORD  chs_end_cyl;
    DWORD lba_start;
    DWORD lba_count;
} MbrPartEntry;

typedef struct {
    WORD         signature;
    DWORD        disk_signature;
    WORD         copy_protect;
    BYTE         valid;
    BYTE         protective_kind;
    BYTE         active_count;
    BYTE         used_count;
    MbrPartEntry entries[MBR_PART_COUNT];
} MbrState;

typedef struct {
    BYTE  valid;
    DWORD revision;
    DWORD header_size;
    DWORD header_crc_stored;
    DWORD header_crc_computed;
    DWORD reserved;
    QWORD current_lba;
    QWORD backup_lba;
    QWORD first_usable_lba;
    QWORD last_usable_lba;
    BYTE  disk_guid[GPT_GUID_SIZE];
    QWORD entry_lba;
    DWORD num_entries;
    DWORD entry_size;
    DWORD array_crc_stored;
    DWORD array_crc_computed;
    BYTE  array_crc_checked;
} GptHeaderState;

typedef struct {
    BYTE  in_use;
    BYTE  type_guid[GPT_GUID_SIZE];
    BYTE  unique_guid[GPT_GUID_SIZE];
    DWORD type_id;
    QWORD first_lba;
    QWORD last_lba;
    QWORD sector_count;
    QWORD attributes;
    BYTE  name_ascii[GPT_ENTRY_NAME_UNITS + 1u];
    DWORD name_ascii_len;
    BYTE  name_utf8[GPT_ENTRY_NAME_UNITS * 4u + 1u];
    DWORD name_utf8_len;
} GptEntryState;

/* ---- Static buffers and parsed state (kept off 64 KiB wasm stack) ---- */

static BYTE           g_in_buf[MBRGPT_IN_BUF_CAP];
static BYTE           g_out_buf[MBRGPT_OUT_BUF_CAP];
static BYTE           g_aux_buf[MBRGPT_AUX_BUF_CAP];

static MbrState       g_mbr;
static GptHeaderState g_gpt_hdr;
static GptEntryState  g_gpt_entry;

static DWORD          g_crc_state;
static BYTE           g_crc_table_ready = 0u;
static DWORD          g_crc_table[256];

/* ---- IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320) ---- */

INTERNAL void crc32_init_table(void) {
    if (g_crc_table_ready != 0u) {
        return;
    }
    for (DWORD i = 0u; i < 256u; i++) {
        DWORD c = i;
        for (DWORD b = 0u; b < 8u; b++) {
            if ((c & 1u) != 0u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc_table[i] = c;
    }
    g_crc_table_ready = 1u;
}

INTERNAL DWORD crc32_update_raw(DWORD crc, const BYTE *data, DWORD len) {
    crc32_init_table();
    for (DWORD i = 0u; i < len; i++) {
        crc = g_crc_table[(crc ^ (DWORD)data[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

INTERNAL DWORD crc32_compute_raw(const BYTE *data, DWORD len) {
    return crc32_update_raw(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

INTERNAL DWORD gpt_header_crc32_raw(const BYTE *hdr, DWORD hdr_size) {
    crc32_init_table();
    DWORD crc = 0xFFFFFFFFu;
    for (DWORD i = 0u; i < hdr_size; i++) {
        BYTE b = (i >= 16u && i < 20u) ? 0u : hdr[i];
        crc = g_crc_table[(crc ^ (DWORD)b) & 0xFFu] ^ (crc >> 8);
    }
    return crc ^ 0xFFFFFFFFu;
}

/* ---- Known GPT partition type GUIDs (UEFI mixed-endian binary order) ---- */

static const BYTE GUID_UNUSED[16] = {
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
};

/* C12A7328-F81F-11D2-BA4B-00A0C93EC93B */
static const BYTE GUID_EFI_SYSTEM[16] = {
    0x28, 0x73, 0x2A, 0xC1, 0x1F, 0xF8, 0xD2, 0x11,
    0xBA, 0x4B, 0x00, 0xA0, 0xC9, 0x3E, 0xC9, 0x3B
};

/* E3C9E316-0B5C-4DB8-817D-F92DF00215AE */
static const BYTE GUID_MSR[16] = {
    0x16, 0xE3, 0xC9, 0xE3, 0x5C, 0x0B, 0xB8, 0x4D,
    0x81, 0x7D, 0xF9, 0x2D, 0xF0, 0x02, 0x15, 0xAE
};

/* EBD0A0A2-B9E5-4433-87C0-68B6B72699C7 */
static const BYTE GUID_BASIC_DATA[16] = {
    0xA2, 0xA0, 0xD0, 0xEB, 0xE5, 0xB9, 0x33, 0x44,
    0x87, 0xC0, 0x68, 0xB6, 0xB7, 0x26, 0x99, 0xC7
};

/* DE94BBA4-06D1-4D40-A16A-BFD50179D6AC */
static const BYTE GUID_WIN_RECOVERY[16] = {
    0xA4, 0xBB, 0x94, 0xDE, 0xD1, 0x06, 0x40, 0x4D,
    0xA1, 0x6A, 0xBF, 0xD5, 0x01, 0x79, 0xD6, 0xAC
};

/* 0FC63DAF-8483-4772-8E79-3D69D8477DE4 */
static const BYTE GUID_LINUX_FS[16] = {
    0xAF, 0x3D, 0xC6, 0x0F, 0x83, 0x84, 0x72, 0x47,
    0x8E, 0x79, 0x3D, 0x69, 0xD8, 0x47, 0x7D, 0xE4
};

/* 0657FD6D-A4AB-43C4-84E5-0933C84B4F4F */
static const BYTE GUID_LINUX_SWAP[16] = {
    0x6D, 0xFD, 0x57, 0x06, 0xAB, 0xA4, 0xC4, 0x43,
    0x84, 0xE5, 0x09, 0x33, 0xC8, 0x4B, 0x4F, 0x4F
};

/* 21686148-6449-6E6F-744E-656564454649 */
static const BYTE GUID_BIOS_BOOT[16] = {
    0x48, 0x61, 0x68, 0x21, 0x49, 0x64, 0x6F, 0x6E,
    0x74, 0x4E, 0x65, 0x65, 0x64, 0x45, 0x46, 0x49
};

/* E6D6D379-F507-44C2-A23C-238F2A3DF928 */
static const BYTE GUID_LINUX_LVM[16] = {
    0x79, 0xD3, 0xD6, 0xE6, 0x07, 0xF5, 0xC2, 0x44,
    0xA2, 0x3C, 0x23, 0x8F, 0x2A, 0x3D, 0xF9, 0x28
};

/* 7C3457EF-0000-11AA-AA11-00306543ECAC */
static const BYTE GUID_APPLE_APFS[16] = {
    0xEF, 0x57, 0x34, 0x7C, 0x00, 0x00, 0xAA, 0x11,
    0xAA, 0x11, 0x00, 0x30, 0x65, 0x43, 0xEC, 0xAC
};

INTERNAL DWORD classify_guid_raw(const BYTE *guid) {
    if (mem_eq(guid, GUID_UNUSED, 16u))       return GPT_PART_TYPE_UNUSED;
    if (mem_eq(guid, GUID_EFI_SYSTEM, 16u))   return GPT_PART_TYPE_EFI_SYSTEM;
    if (mem_eq(guid, GUID_MSR, 16u))          return GPT_PART_TYPE_MSR;
    if (mem_eq(guid, GUID_BASIC_DATA, 16u))   return GPT_PART_TYPE_BASIC_DATA;
    if (mem_eq(guid, GUID_WIN_RECOVERY, 16u)) return GPT_PART_TYPE_WIN_RECOVERY;
    if (mem_eq(guid, GUID_LINUX_FS, 16u))     return GPT_PART_TYPE_LINUX_FS;
    if (mem_eq(guid, GUID_LINUX_SWAP, 16u))   return GPT_PART_TYPE_LINUX_SWAP;
    if (mem_eq(guid, GUID_BIOS_BOOT, 16u))    return GPT_PART_TYPE_BIOS_BOOT;
    if (mem_eq(guid, GUID_LINUX_LVM, 16u))    return GPT_PART_TYPE_LINUX_LVM;
    if (mem_eq(guid, GUID_APPLE_APFS, 16u))   return GPT_PART_TYPE_APPLE_APFS;
    return GPT_PART_TYPE_UNKNOWN;
}

INTERNAL const BYTE *type_id_guid_ptr(DWORD type_id) {
    switch (type_id) {
        case GPT_PART_TYPE_UNUSED:       return GUID_UNUSED;
        case GPT_PART_TYPE_EFI_SYSTEM:   return GUID_EFI_SYSTEM;
        case GPT_PART_TYPE_MSR:          return GUID_MSR;
        case GPT_PART_TYPE_BASIC_DATA:   return GUID_BASIC_DATA;
        case GPT_PART_TYPE_WIN_RECOVERY: return GUID_WIN_RECOVERY;
        case GPT_PART_TYPE_LINUX_FS:     return GUID_LINUX_FS;
        case GPT_PART_TYPE_LINUX_SWAP:   return GUID_LINUX_SWAP;
        case GPT_PART_TYPE_BIOS_BOOT:    return GUID_BIOS_BOOT;
        case GPT_PART_TYPE_LINUX_LVM:    return GUID_LINUX_LVM;
        case GPT_PART_TYPE_APPLE_APFS:   return GUID_APPLE_APFS;
        default:                         return NULL;
    }
}

INTERNAL const BYTE *type_id_name_ptr(DWORD type_id) {
    switch (type_id) {
        case GPT_PART_TYPE_UNUSED:       return (const BYTE *)"Unused";
        case GPT_PART_TYPE_EFI_SYSTEM:   return (const BYTE *)"EFI System Partition";
        case GPT_PART_TYPE_MSR:          return (const BYTE *)"Microsoft Reserved (MSR)";
        case GPT_PART_TYPE_BASIC_DATA:   return (const BYTE *)"Microsoft Basic Data";
        case GPT_PART_TYPE_WIN_RECOVERY: return (const BYTE *)"Windows Recovery Environment";
        case GPT_PART_TYPE_LINUX_FS:     return (const BYTE *)"Linux Filesystem";
        case GPT_PART_TYPE_LINUX_SWAP:   return (const BYTE *)"Linux Swap";
        case GPT_PART_TYPE_BIOS_BOOT:    return (const BYTE *)"BIOS Boot Partition";
        case GPT_PART_TYPE_LINUX_LVM:    return (const BYTE *)"Linux LVM";
        case GPT_PART_TYPE_APPLE_APFS:   return (const BYTE *)"Apple APFS";
        default:                         return (const BYTE *)"Unknown";
    }
}

/* ---- Hex and GUID codec helpers ---- */

INTERNAL int hex_nibble(BYTE ch) {
    if (ch >= (BYTE)'0' && ch <= (BYTE)'9') return (int)(ch - (BYTE)'0');
    if (ch >= (BYTE)'a' && ch <= (BYTE)'f') return (int)(ch - (BYTE)'a' + 10);
    if (ch >= (BYTE)'A' && ch <= (BYTE)'F') return (int)(ch - (BYTE)'A' + 10);
    return -1;
}

INTERNAL BYTE nibble_hex(BYTE v) {
    static const BYTE DIGITS[16] = "0123456789ABCDEF";
    return DIGITS[v & 0x0Fu];
}

INTERNAL void emit_hex_byte(BYTE *dst, DWORD *pos, BYTE v) {
    dst[(*pos)++] = nibble_hex((BYTE)(v >> 4));
    dst[(*pos)++] = nibble_hex((BYTE)(v & 0x0Fu));
}

INTERNAL int parse_hex_byte(const BYTE *src, BYTE *out) {
    int hi = hex_nibble(src[0]);
    int lo = hex_nibble(src[1]);
    if (hi < 0 || lo < 0) {
        return -1;
    }
    *out = (BYTE)((hi << 4) | lo);
    return 0;
}

/* Mixed-endian UEFI GUID string indices:
 * Data1 (LE32): bytes 3,2,1,0
 * Data2 (LE16): bytes 5,4
 * Data3 (LE16): bytes 7,6
 * Data4 (raw):  bytes 8,9  and  10,11,12,13,14,15
 */
INTERNAL void guid_format_raw(const BYTE *guid, BYTE *out) {
    DWORD p = 0u;
    emit_hex_byte(out, &p, guid[3]);
    emit_hex_byte(out, &p, guid[2]);
    emit_hex_byte(out, &p, guid[1]);
    emit_hex_byte(out, &p, guid[0]);
    out[p++] = (BYTE)'-';
    emit_hex_byte(out, &p, guid[5]);
    emit_hex_byte(out, &p, guid[4]);
    out[p++] = (BYTE)'-';
    emit_hex_byte(out, &p, guid[7]);
    emit_hex_byte(out, &p, guid[6]);
    out[p++] = (BYTE)'-';
    emit_hex_byte(out, &p, guid[8]);
    emit_hex_byte(out, &p, guid[9]);
    out[p++] = (BYTE)'-';
    emit_hex_byte(out, &p, guid[10]);
    emit_hex_byte(out, &p, guid[11]);
    emit_hex_byte(out, &p, guid[12]);
    emit_hex_byte(out, &p, guid[13]);
    emit_hex_byte(out, &p, guid[14]);
    emit_hex_byte(out, &p, guid[15]);
    out[p] = 0u;
}

INTERNAL int guid_parse_raw(const BYTE *str, DWORD len, BYTE *out) {
    if (len != GPT_GUID_STR_LEN) {
        return MBRGPT_ERR_BAD_GUID;
    }
    if (str[8] != (BYTE)'-' || str[13] != (BYTE)'-' ||
        str[18] != (BYTE)'-' || str[23] != (BYTE)'-') {
        return MBRGPT_ERR_BAD_GUID;
    }
    if (parse_hex_byte(str + 0,  &out[3]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 2,  &out[2]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 4,  &out[1]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 6,  &out[0]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 9,  &out[5]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 11, &out[4]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 14, &out[7]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 16, &out[6]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 19, &out[8]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 21, &out[9]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 24, &out[10]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 26, &out[11]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 28, &out[12]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 30, &out[13]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 32, &out[14]) != 0) return MBRGPT_ERR_BAD_GUID;
    if (parse_hex_byte(str + 34, &out[15]) != 0) return MBRGPT_ERR_BAD_GUID;
    return MBRGPT_OK;
}

/* ---- UTF-16LE <-> ASCII / UTF-8 helpers for GPT partition names ---- */

INTERNAL DWORD utf16le_to_ascii_raw(const BYTE *src, DWORD byte_len, BYTE *dst, DWORD dst_cap) {
    DWORD units = byte_len / 2u;
    DWORD out = 0u;
    for (DWORD i = 0u; i < units; i++) {
        DWORD cp = read_le16(src + i * 2u);
        if (cp == 0u) {
            break;
        }
        /* Skip low surrogate when preceded by high surrogate */
        if (cp >= 0xD800u && cp <= 0xDBFFu && (i + 1u) < units) {
            DWORD lo = read_le16(src + (i + 1u) * 2u);
            if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                i++;
            }
            cp = (DWORD)'?';
        } else if (cp < 0x20u || cp > 0x7Eu) {
            if (cp > 0x7Fu) {
                cp = (DWORD)'?';
            }
        }
        if (out + 1u >= dst_cap) {
            break;
        }
        dst[out++] = (BYTE)cp;
    }
    if (dst_cap > 0u) {
        dst[out] = 0u;
    }
    return out;
}

INTERNAL DWORD utf16le_to_utf8_raw(const BYTE *src, DWORD byte_len, BYTE *dst, DWORD dst_cap) {
    DWORD units = byte_len / 2u;
    DWORD out = 0u;
    for (DWORD i = 0u; i < units; i++) {
        DWORD cp = read_le16(src + i * 2u);
        if (cp == 0u) {
            break;
        }
        if (cp >= 0xD800u && cp <= 0xDBFFu) {
            if ((i + 1u) < units) {
                DWORD lo = read_le16(src + (i + 1u) * 2u);
                if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                    cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
                    i++;
                } else {
                    cp = 0xFFFDu;
                }
            } else {
                cp = 0xFFFDu;
            }
        } else if (cp >= 0xDC00u && cp <= 0xDFFFu) {
            cp = 0xFFFDu;
        }

        if (cp <= 0x7Fu) {
            if (out + 2u > dst_cap) break;
            dst[out++] = (BYTE)cp;
        } else if (cp <= 0x7FFu) {
            if (out + 3u > dst_cap) break;
            dst[out++] = (BYTE)(0xC0u | (cp >> 6));
            dst[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else if (cp <= 0xFFFFu) {
            if (out + 4u > dst_cap) break;
            dst[out++] = (BYTE)(0xE0u | (cp >> 12));
            dst[out++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            dst[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else {
            if (out + 5u > dst_cap) break;
            dst[out++] = (BYTE)(0xF0u | (cp >> 18));
            dst[out++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
            dst[out++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            dst[out++] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
    }
    if (dst_cap > 0u) {
        dst[out] = 0u;
    }
    return out;
}

INTERNAL DWORD utf8_to_utf16le_raw(const BYTE *src, DWORD src_len, BYTE *dst, DWORD max_units) {
    DWORD i = 0u;
    DWORD u = 0u;
    mem_zero(dst, max_units * 2u);
    while (i < src_len && u < max_units) {
        BYTE b0 = src[i];
        DWORD cp;
        if (b0 == 0u) {
            break;
        }
        if ((b0 & 0x80u) == 0u) {
            cp = b0;
            i += 1u;
        } else if ((b0 & 0xE0u) == 0xC0u && i + 1u < src_len) {
            cp = (((DWORD)b0 & 0x1Fu) << 6) | ((DWORD)src[i + 1u] & 0x3Fu);
            i += 2u;
        } else if ((b0 & 0xF0u) == 0xE0u && i + 2u < src_len) {
            cp = (((DWORD)b0 & 0x0Fu) << 12)
               | (((DWORD)src[i + 1u] & 0x3Fu) << 6)
               | ((DWORD)src[i + 2u] & 0x3Fu);
            i += 3u;
        } else if ((b0 & 0xF8u) == 0xF0u && i + 3u < src_len) {
            cp = (((DWORD)b0 & 0x07u) << 18)
               | (((DWORD)src[i + 1u] & 0x3Fu) << 12)
               | (((DWORD)src[i + 2u] & 0x3Fu) << 6)
               | ((DWORD)src[i + 3u] & 0x3Fu);
            i += 4u;
        } else {
            cp = 0xFFFDu;
            i += 1u;
        }

        if (cp <= 0xFFFFu) {
            write_le16(dst + u * 2u, cp);
            u++;
        } else if (u + 1u < max_units) {
            cp -= 0x10000u;
            write_le16(dst + u * 2u, 0xD800u | (cp >> 10));
            write_le16(dst + (u + 1u) * 2u, 0xDC00u | (cp & 0x3FFu));
            u += 2u;
        } else {
            break;
        }
    }
    return u;
}

/* ---- Exported module info and static buffer accessors ---- */

WASM_EXPORT DWORD mbrgpt_get_version(void) {
    return MBRGPT_MODULE_VERSION;
}

WASM_EXPORT BYTE *mbrgpt_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD mbrgpt_get_in_buf_cap(void) {
    return MBRGPT_IN_BUF_CAP;
}

WASM_EXPORT BYTE *mbrgpt_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD mbrgpt_get_out_buf_cap(void) {
    return MBRGPT_OUT_BUF_CAP;
}

WASM_EXPORT BYTE *mbrgpt_get_aux_buf(void) {
    return g_aux_buf;
}

WASM_EXPORT DWORD mbrgpt_get_aux_buf_cap(void) {
    return MBRGPT_AUX_BUF_CAP;
}

/* ---- Exported IEEE CRC-32 API ---- */

WASM_EXPORT void mbrgpt_crc32_init(void) {
    crc32_init_table();
    g_crc_state = 0xFFFFFFFFu;
}

WASM_EXPORT void mbrgpt_crc32_update(const BYTE *data, DWORD len) {
    if (data == NULL || len == 0u) {
        return;
    }
    g_crc_state = crc32_update_raw(g_crc_state, data, len);
}

WASM_EXPORT DWORD mbrgpt_crc32_final(void) {
    return g_crc_state ^ 0xFFFFFFFFu;
}

WASM_EXPORT DWORD mbrgpt_crc32(const BYTE *data, DWORD len) {
    if (data == NULL) {
        return 0u;
    }
    return crc32_compute_raw(data, len);
}

/* ---- Exported MBR parser and builder API ---- */

WASM_EXPORT INT32 mbr_parse(const BYTE *sector, DWORD len) {
    mem_zero((BYTE *)&g_mbr, (DWORD)sizeof(g_mbr));
    if (sector == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (len < MBR_SECTOR_SIZE) {
        return MBRGPT_ERR_TRUNCATED;
    }

    WORD sig = (WORD)read_le16(sector + MBR_SIGNATURE_OFFSET);
    g_mbr.signature = sig;
    if (sig != MBR_SIGNATURE) {
        return MBRGPT_ERR_BAD_SIGNATURE;
    }

    g_mbr.disk_signature = read_le32(sector + MBR_DISK_SIG_OFFSET);
    g_mbr.copy_protect = (WORD)read_le16(sector + MBR_COPY_PROTECT_OFFSET);

    DWORD ee_count = 0u;
    DWORD used = 0u;
    DWORD active = 0u;
    DWORD other_used = 0u;

    for (DWORD i = 0u; i < MBR_PART_COUNT; i++) {
        const BYTE *e = sector + MBR_PART_TABLE_OFFSET + i * MBR_PART_ENTRY_SIZE;
        MbrPartEntry *dst = &g_mbr.entries[i];

        dst->status = e[0];
        dst->bootable = (e[0] == MBR_STATUS_ACTIVE) ? 1u : 0u;
        dst->chs_start_head = e[1];
        dst->chs_start_sector = (BYTE)(e[2] & 0x3Fu);
        dst->chs_start_cyl = (WORD)(((DWORD)(e[2] & 0xC0u) << 2) | (DWORD)e[3]);
        dst->type = e[4];
        dst->chs_end_head = e[5];
        dst->chs_end_sector = (BYTE)(e[6] & 0x3Fu);
        dst->chs_end_cyl = (WORD)(((DWORD)(e[6] & 0xC0u) << 2) | (DWORD)e[7]);
        dst->lba_start = read_le32(e + 8);
        dst->lba_count = read_le32(e + 12);

        if (dst->bootable != 0u) {
            active++;
        }
        if (dst->type != MBR_TYPE_EMPTY) {
            used++;
            if (dst->type == MBR_TYPE_GPT_PROTECTIVE) {
                ee_count++;
            } else {
                other_used++;
            }
        }
    }

    g_mbr.used_count = (BYTE)used;
    g_mbr.active_count = (BYTE)active;
    if (ee_count == 1u && other_used == 0u) {
        g_mbr.protective_kind = MBR_PROTECTIVE_VALID;
    } else if (ee_count >= 1u && other_used > 0u) {
        g_mbr.protective_kind = MBR_PROTECTIVE_HYBRID;
    } else {
        g_mbr.protective_kind = MBR_PROTECTIVE_NONE;
    }
    g_mbr.valid = 1u;
    return MBRGPT_OK;
}

WASM_EXPORT INT32 mbr_parse_in_buf(DWORD len) {
    if (len > MBRGPT_IN_BUF_CAP) {
        return MBRGPT_ERR_INVALID;
    }
    return mbr_parse(g_in_buf, len);
}

WASM_EXPORT DWORD mbr_is_valid(void) {
    return (DWORD)g_mbr.valid;
}

WASM_EXPORT DWORD mbr_get_signature(void) {
    return (DWORD)g_mbr.signature;
}

WASM_EXPORT DWORD mbr_get_disk_signature(void) {
    return g_mbr.disk_signature;
}

WASM_EXPORT DWORD mbr_get_copy_protect(void) {
    return (DWORD)g_mbr.copy_protect;
}

WASM_EXPORT DWORD mbr_is_protective(void) {
    return (g_mbr.protective_kind != MBR_PROTECTIVE_NONE) ? 1u : 0u;
}

WASM_EXPORT DWORD mbr_get_protective_kind(void) {
    return (DWORD)g_mbr.protective_kind;
}

WASM_EXPORT DWORD mbr_get_used_count(void) {
    return (DWORD)g_mbr.used_count;
}

WASM_EXPORT DWORD mbr_get_active_count(void) {
    return (DWORD)g_mbr.active_count;
}

WASM_EXPORT DWORD mbr_entry_get_status(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].status : 0u;
}

WASM_EXPORT DWORD mbr_entry_is_bootable(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].bootable : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_type(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].type : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_start_head(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_start_head : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_start_sector(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_start_sector : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_start_cyl(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_start_cyl : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_end_head(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_end_head : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_end_sector(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_end_sector : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_chs_end_cyl(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? (DWORD)g_mbr.entries[idx].chs_end_cyl : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_lba_start(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? g_mbr.entries[idx].lba_start : 0u;
}

WASM_EXPORT DWORD mbr_entry_get_lba_count(DWORD idx) {
    return (idx < MBR_PART_COUNT) ? g_mbr.entries[idx].lba_count : 0u;
}

WASM_EXPORT INT32 mbr_init_sector(BYTE *out, DWORD out_len, DWORD disk_signature) {
    if (out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (out_len < MBR_SECTOR_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    mem_zero(out, MBR_SECTOR_SIZE);
    write_le32(out + MBR_DISK_SIG_OFFSET, disk_signature);
    write_le16(out + MBR_SIGNATURE_OFFSET, MBR_SIGNATURE);
    return MBRGPT_OK;
}

WASM_EXPORT INT32 mbr_set_entry(
    BYTE *sector,
    DWORD sector_len,
    DWORD idx,
    BYTE  status,
    BYTE  type,
    DWORD chs_start_cyl,
    BYTE  chs_start_head,
    BYTE  chs_start_sec,
    DWORD chs_end_cyl,
    BYTE  chs_end_head,
    BYTE  chs_end_sec,
    DWORD lba_start,
    DWORD lba_count
) {
    if (sector == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (sector_len < MBR_SECTOR_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    if (idx >= MBR_PART_COUNT) {
        return MBRGPT_ERR_BAD_INDEX;
    }
    BYTE *e = sector + MBR_PART_TABLE_OFFSET + idx * MBR_PART_ENTRY_SIZE;
    e[0] = status;
    e[1] = chs_start_head;
    e[2] = (BYTE)(((chs_start_cyl >> 2) & 0xC0u) | (chs_start_sec & 0x3Fu));
    e[3] = (BYTE)(chs_start_cyl & 0xFFu);
    e[4] = type;
    e[5] = chs_end_head;
    e[6] = (BYTE)(((chs_end_cyl >> 2) & 0xC0u) | (chs_end_sec & 0x3Fu));
    e[7] = (BYTE)(chs_end_cyl & 0xFFu);
    write_le32(e + 8, lba_start);
    write_le32(e + 12, lba_count);
    return MBRGPT_OK;
}

/* Build a standard UEFI Protective MBR (type 0xEE starting at LBA 1). */
WASM_EXPORT INT32 mbr_build_protective(BYTE *out, DWORD out_len, QWORD total_sectors) {
    if (out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (out_len < MBR_SECTOR_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    if (total_sectors < 2ULL) {
        return MBRGPT_ERR_BAD_RANGE;
    }
    QWORD span = total_sectors - 1ULL;
    DWORD lba_count = (span > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)span;
    mbr_init_sector(out, out_len, 0u);
    return mbr_set_entry(
        out, out_len, 0u,
        MBR_STATUS_INACTIVE,
        MBR_TYPE_GPT_PROTECTIVE,
        0u, 0u, 2u,
        1023u, 255u, 63u,
        1u,
        lba_count
    );
}

/* ---- Exported GPT Header parser, validator, and builder API ---- */

WASM_EXPORT INT32 gpt_header_parse(const BYTE *hdr, DWORD len) {
    mem_zero((BYTE *)&g_gpt_hdr, (DWORD)sizeof(g_gpt_hdr));
    if (hdr == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (len < GPT_HEADER_MIN_SIZE) {
        return MBRGPT_ERR_TRUNCATED;
    }

    if (read_le32(hdr + 0) != GPT_SIG_LO || read_le32(hdr + 4) != GPT_SIG_HI) {
        return MBRGPT_ERR_BAD_SIGNATURE;
    }

    DWORD rev = read_le32(hdr + 8);
    DWORD hdr_size = read_le32(hdr + 12);
    DWORD stored_crc = read_le32(hdr + 16);
    DWORD reserved = read_le32(hdr + 20);

    g_gpt_hdr.revision = rev;
    g_gpt_hdr.header_size = hdr_size;
    g_gpt_hdr.header_crc_stored = stored_crc;
    g_gpt_hdr.reserved = reserved;

    if (hdr_size < GPT_HEADER_MIN_SIZE || hdr_size > len) {
        return MBRGPT_ERR_BAD_HEADER_SIZE;
    }

    DWORD computed_crc = gpt_header_crc32_raw(hdr, hdr_size);
    g_gpt_hdr.header_crc_computed = computed_crc;

    g_gpt_hdr.current_lba = read_le64(hdr + 24);
    g_gpt_hdr.backup_lba = read_le64(hdr + 32);
    g_gpt_hdr.first_usable_lba = read_le64(hdr + 40);
    g_gpt_hdr.last_usable_lba = read_le64(hdr + 48);
    mem_copy(g_gpt_hdr.disk_guid, hdr + 56, GPT_GUID_SIZE);
    g_gpt_hdr.entry_lba = read_le64(hdr + 72);
    g_gpt_hdr.num_entries = read_le32(hdr + 80);
    g_gpt_hdr.entry_size = read_le32(hdr + 84);
    g_gpt_hdr.array_crc_stored = read_le32(hdr + 88);

    if (rev != GPT_REVISION_1_0) {
        return MBRGPT_ERR_BAD_REVISION;
    }
    if (computed_crc != stored_crc) {
        return MBRGPT_ERR_BAD_HEADER_CRC;
    }
    if (reserved != 0u) {
        return MBRGPT_ERR_RESERVED_NONZERO;
    }
    if (g_gpt_hdr.entry_size < GPT_ENTRY_MIN_SIZE || (g_gpt_hdr.entry_size & 7u) != 0u) {
        return MBRGPT_ERR_BAD_ENTRY_SIZE;
    }
    if (g_gpt_hdr.first_usable_lba > g_gpt_hdr.last_usable_lba) {
        return MBRGPT_ERR_BAD_RANGE;
    }

    g_gpt_hdr.valid = 1u;
    return MBRGPT_OK;
}

WASM_EXPORT INT32 gpt_header_parse_in_buf(DWORD len) {
    if (len > MBRGPT_IN_BUF_CAP) {
        return MBRGPT_ERR_INVALID;
    }
    return gpt_header_parse(g_in_buf, len);
}

WASM_EXPORT INT32 gpt_verify_entry_array_crc(const BYTE *entries, DWORD len) {
    if (g_gpt_hdr.valid == 0u) {
        return MBRGPT_ERR_INVALID;
    }
    if (entries == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    QWORD total = (QWORD)g_gpt_hdr.num_entries * (QWORD)g_gpt_hdr.entry_size;
    if (total > 0xFFFFFFFFULL) {
        return MBRGPT_ERR_OVERFLOW;
    }
    DWORD need = (DWORD)total;
    if (len < need) {
        return MBRGPT_ERR_TRUNCATED;
    }
    DWORD crc = crc32_compute_raw(entries, need);
    g_gpt_hdr.array_crc_computed = crc;
    g_gpt_hdr.array_crc_checked = 1u;
    if (crc != g_gpt_hdr.array_crc_stored) {
        return MBRGPT_ERR_BAD_ARRAY_CRC;
    }
    return MBRGPT_OK;
}

/* Compute header CRC-32 with bytes [16..19] zeroed, without mutating input. */
WASM_EXPORT DWORD gpt_header_compute_crc(const BYTE *hdr, DWORD hdr_size) {
    if (hdr == NULL || hdr_size < GPT_HEADER_MIN_SIZE) {
        return 0u;
    }
    return gpt_header_crc32_raw(hdr, hdr_size);
}

WASM_EXPORT INT32 gpt_header_build(
    BYTE  *out,
    DWORD  out_len,
    DWORD  header_size,
    QWORD  current_lba,
    QWORD  backup_lba,
    QWORD  first_usable_lba,
    QWORD  last_usable_lba,
    const BYTE *disk_guid,
    QWORD  entry_lba,
    DWORD  num_entries,
    DWORD  entry_size,
    DWORD  array_crc
) {
    if (out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (header_size < GPT_HEADER_MIN_SIZE) {
        return MBRGPT_ERR_BAD_HEADER_SIZE;
    }
    if (header_size > out_len) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    if (entry_size < GPT_ENTRY_MIN_SIZE || (entry_size & 7u) != 0u) {
        return MBRGPT_ERR_BAD_ENTRY_SIZE;
    }
    if (first_usable_lba > last_usable_lba) {
        return MBRGPT_ERR_BAD_RANGE;
    }

    mem_zero(out, header_size);
    write_le32(out + 0, GPT_SIG_LO);
    write_le32(out + 4, GPT_SIG_HI);
    write_le32(out + 8, GPT_REVISION_1_0);
    write_le32(out + 12, header_size);
    write_le32(out + 16, 0u); /* CRC placeholder */
    write_le32(out + 20, 0u); /* reserved */
    write_le64(out + 24, current_lba);
    write_le64(out + 32, backup_lba);
    write_le64(out + 40, first_usable_lba);
    write_le64(out + 48, last_usable_lba);
    if (disk_guid != NULL) {
        mem_copy(out + 56, disk_guid, GPT_GUID_SIZE);
    }
    write_le64(out + 72, entry_lba);
    write_le32(out + 80, num_entries);
    write_le32(out + 84, entry_size);
    write_le32(out + 88, array_crc);

    DWORD crc = gpt_header_crc32_raw(out, header_size);
    write_le32(out + 16, crc);
    return MBRGPT_OK;
}

/* Convenience: build a GPT header and compute array CRC from the entry buffer. */
WASM_EXPORT INT32 gpt_header_build_with_array(
    BYTE  *out,
    DWORD  out_len,
    DWORD  header_size,
    QWORD  current_lba,
    QWORD  backup_lba,
    QWORD  first_usable_lba,
    QWORD  last_usable_lba,
    const BYTE *disk_guid,
    QWORD  entry_lba,
    DWORD  num_entries,
    DWORD  entry_size,
    const BYTE *entry_array,
    DWORD  entry_array_len
) {
    if (entry_array == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    QWORD total = (QWORD)num_entries * (QWORD)entry_size;
    if (total > 0xFFFFFFFFULL) {
        return MBRGPT_ERR_OVERFLOW;
    }
    DWORD need = (DWORD)total;
    if (entry_array_len < need) {
        return MBRGPT_ERR_TRUNCATED;
    }
    DWORD crc = crc32_compute_raw(entry_array, need);
    return gpt_header_build(
        out, out_len, header_size,
        current_lba, backup_lba,
        first_usable_lba, last_usable_lba,
        disk_guid, entry_lba,
        num_entries, entry_size, crc
    );
}

/* GPT header getters */
WASM_EXPORT DWORD gpt_header_is_valid(void) { return (DWORD)g_gpt_hdr.valid; }
WASM_EXPORT DWORD gpt_header_get_revision(void) { return g_gpt_hdr.revision; }
WASM_EXPORT DWORD gpt_header_get_size(void) { return g_gpt_hdr.header_size; }
WASM_EXPORT DWORD gpt_header_get_crc_stored(void) { return g_gpt_hdr.header_crc_stored; }
WASM_EXPORT DWORD gpt_header_get_crc_computed(void) { return g_gpt_hdr.header_crc_computed; }
WASM_EXPORT DWORD gpt_header_get_reserved(void) { return g_gpt_hdr.reserved; }
WASM_EXPORT QWORD gpt_header_get_current_lba(void) { return g_gpt_hdr.current_lba; }
WASM_EXPORT QWORD gpt_header_get_backup_lba(void) { return g_gpt_hdr.backup_lba; }
WASM_EXPORT QWORD gpt_header_get_first_usable_lba(void) { return g_gpt_hdr.first_usable_lba; }
WASM_EXPORT QWORD gpt_header_get_last_usable_lba(void) { return g_gpt_hdr.last_usable_lba; }
WASM_EXPORT QWORD gpt_header_get_entry_lba(void) { return g_gpt_hdr.entry_lba; }
WASM_EXPORT DWORD gpt_header_get_num_entries(void) { return g_gpt_hdr.num_entries; }
WASM_EXPORT DWORD gpt_header_get_entry_size(void) { return g_gpt_hdr.entry_size; }
WASM_EXPORT DWORD gpt_header_get_array_crc_stored(void) { return g_gpt_hdr.array_crc_stored; }
WASM_EXPORT DWORD gpt_header_get_array_crc_computed(void) { return g_gpt_hdr.array_crc_computed; }
WASM_EXPORT DWORD gpt_header_get_array_crc_checked(void) { return (DWORD)g_gpt_hdr.array_crc_checked; }

WASM_EXPORT const BYTE *gpt_header_get_disk_guid(void) {
    return g_gpt_hdr.disk_guid;
}

WASM_EXPORT INT32 gpt_header_format_disk_guid(BYTE *out, DWORD out_cap) {
    if (out == NULL) return MBRGPT_ERR_INVALID;
    if (out_cap < GPT_GUID_STR_LEN + 1u) return MBRGPT_ERR_BUFFER_SMALL;
    guid_format_raw(g_gpt_hdr.disk_guid, out);
    return (INT32)GPT_GUID_STR_LEN;
}

/* ---- Exported 128-byte GPT partition entry parser and builder API ---- */

WASM_EXPORT INT32 gpt_entry_parse(const BYTE *entry, DWORD len) {
    mem_zero((BYTE *)&g_gpt_entry, (DWORD)sizeof(g_gpt_entry));
    if (entry == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (len < GPT_ENTRY_MIN_SIZE) {
        return MBRGPT_ERR_TRUNCATED;
    }

    mem_copy(g_gpt_entry.type_guid, entry + 0, GPT_GUID_SIZE);
    mem_copy(g_gpt_entry.unique_guid, entry + 16, GPT_GUID_SIZE);
    g_gpt_entry.type_id = classify_guid_raw(g_gpt_entry.type_guid);
    g_gpt_entry.in_use = (g_gpt_entry.type_id != GPT_PART_TYPE_UNUSED) ? 1u : 0u;
    g_gpt_entry.first_lba = read_le64(entry + 32);
    g_gpt_entry.last_lba = read_le64(entry + 40);
    if (g_gpt_entry.in_use != 0u && g_gpt_entry.last_lba >= g_gpt_entry.first_lba) {
        g_gpt_entry.sector_count = (g_gpt_entry.last_lba - g_gpt_entry.first_lba) + 1ULL;
    } else {
        g_gpt_entry.sector_count = 0ULL;
    }
    g_gpt_entry.attributes = read_le64(entry + 48);

    g_gpt_entry.name_ascii_len = utf16le_to_ascii_raw(
        entry + GPT_ENTRY_NAME_OFFSET,
        GPT_ENTRY_NAME_BYTES,
        g_gpt_entry.name_ascii,
        (DWORD)sizeof(g_gpt_entry.name_ascii)
    );
    g_gpt_entry.name_utf8_len = utf16le_to_utf8_raw(
        entry + GPT_ENTRY_NAME_OFFSET,
        GPT_ENTRY_NAME_BYTES,
        g_gpt_entry.name_utf8,
        (DWORD)sizeof(g_gpt_entry.name_utf8)
    );

    return MBRGPT_OK;
}

WASM_EXPORT INT32 gpt_entry_parse_at(const BYTE *array, DWORD array_len, DWORD entry_size, DWORD idx) {
    if (array == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (entry_size < GPT_ENTRY_MIN_SIZE) {
        return MBRGPT_ERR_BAD_ENTRY_SIZE;
    }
    QWORD off = (QWORD)idx * (QWORD)entry_size;
    if (off + (QWORD)entry_size > (QWORD)array_len) {
        return MBRGPT_ERR_TRUNCATED;
    }
    return gpt_entry_parse(array + (DWORD)off, entry_size);
}

WASM_EXPORT INT32 gpt_entry_build(
    BYTE  *out,
    DWORD  out_len,
    const BYTE *type_guid,
    const BYTE *unique_guid,
    QWORD  first_lba,
    QWORD  last_lba,
    QWORD  attributes,
    const BYTE *name_utf8,
    DWORD  name_utf8_len
) {
    if (out == NULL || type_guid == NULL || unique_guid == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (out_len < GPT_ENTRY_MIN_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    if (last_lba < first_lba) {
        return MBRGPT_ERR_BAD_RANGE;
    }

    mem_zero(out, GPT_ENTRY_MIN_SIZE);
    mem_copy(out + 0, type_guid, GPT_GUID_SIZE);
    mem_copy(out + 16, unique_guid, GPT_GUID_SIZE);
    write_le64(out + 32, first_lba);
    write_le64(out + 40, last_lba);
    write_le64(out + 48, attributes);
    if (name_utf8 != NULL && name_utf8_len > 0u) {
        utf8_to_utf16le_raw(name_utf8, name_utf8_len, out + GPT_ENTRY_NAME_OFFSET, GPT_ENTRY_NAME_UNITS);
    }
    return MBRGPT_OK;
}

/* GPT entry getters */
WASM_EXPORT DWORD gpt_entry_is_in_use(void) { return (DWORD)g_gpt_entry.in_use; }
WASM_EXPORT DWORD gpt_entry_get_type_id(void) { return g_gpt_entry.type_id; }
WASM_EXPORT QWORD gpt_entry_get_first_lba(void) { return g_gpt_entry.first_lba; }
WASM_EXPORT QWORD gpt_entry_get_last_lba(void) { return g_gpt_entry.last_lba; }
WASM_EXPORT QWORD gpt_entry_get_sector_count(void) { return g_gpt_entry.sector_count; }
WASM_EXPORT QWORD gpt_entry_get_attributes(void) { return g_gpt_entry.attributes; }
WASM_EXPORT const BYTE *gpt_entry_get_type_guid(void) { return g_gpt_entry.type_guid; }
WASM_EXPORT const BYTE *gpt_entry_get_unique_guid(void) { return g_gpt_entry.unique_guid; }
WASM_EXPORT const BYTE *gpt_entry_get_name_ascii(void) { return g_gpt_entry.name_ascii; }
WASM_EXPORT DWORD gpt_entry_get_name_ascii_len(void) { return g_gpt_entry.name_ascii_len; }
WASM_EXPORT const BYTE *gpt_entry_get_name_utf8(void) { return g_gpt_entry.name_utf8; }
WASM_EXPORT DWORD gpt_entry_get_name_utf8_len(void) { return g_gpt_entry.name_utf8_len; }

/* ---- Exported GUID classification and codec API ---- */

WASM_EXPORT DWORD gpt_classify_type_guid(const BYTE *guid, DWORD len) {
    if (guid == NULL || len < GPT_GUID_SIZE) {
        return GPT_PART_TYPE_UNKNOWN;
    }
    return classify_guid_raw(guid);
}

WASM_EXPORT const BYTE *gpt_type_id_name(DWORD type_id) {
    return type_id_name_ptr(type_id);
}

WASM_EXPORT DWORD gpt_type_id_name_len(DWORD type_id) {
    return cstr_len(type_id_name_ptr(type_id));
}

WASM_EXPORT INT32 gpt_get_known_type_guid(DWORD type_id, BYTE *out, DWORD out_len) {
    const BYTE *src = type_id_guid_ptr(type_id);
    if (src == NULL || out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (out_len < GPT_GUID_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    mem_copy(out, src, GPT_GUID_SIZE);
    return MBRGPT_OK;
}

WASM_EXPORT INT32 gpt_guid_format(const BYTE *guid, DWORD guid_len, BYTE *out, DWORD out_cap) {
    if (guid == NULL || out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (guid_len < GPT_GUID_SIZE) {
        return MBRGPT_ERR_TRUNCATED;
    }
    if (out_cap < GPT_GUID_STR_LEN + 1u) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    guid_format_raw(guid, out);
    return (INT32)GPT_GUID_STR_LEN;
}

WASM_EXPORT INT32 gpt_guid_parse(const BYTE *str, DWORD len, BYTE *out, DWORD out_cap) {
    if (str == NULL || out == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (out_cap < GPT_GUID_SIZE) {
        return MBRGPT_ERR_BUFFER_SMALL;
    }
    return guid_parse_raw(str, len, out);
}

/* ---- Exported UTF-16LE helpers ---- */

WASM_EXPORT INT32 mbrgpt_utf16le_to_ascii(const BYTE *src, DWORD byte_len, BYTE *dst, DWORD dst_cap) {
    if (src == NULL || dst == NULL || dst_cap == 0u) {
        return MBRGPT_ERR_INVALID;
    }
    return (INT32)utf16le_to_ascii_raw(src, byte_len, dst, dst_cap);
}

WASM_EXPORT INT32 mbrgpt_utf16le_to_utf8(const BYTE *src, DWORD byte_len, BYTE *dst, DWORD dst_cap) {
    if (src == NULL || dst == NULL || dst_cap == 0u) {
        return MBRGPT_ERR_INVALID;
    }
    return (INT32)utf16le_to_utf8_raw(src, byte_len, dst, dst_cap);
}

/* ---- Full disk probe helper (MBR at LBA 0, GPT header at LBA 1, entries at LBA 2) ---- */

WASM_EXPORT INT32 gpt_count_used_entries(const BYTE *array, DWORD array_len, DWORD num_entries, DWORD entry_size) {
    if (array == NULL) {
        return MBRGPT_ERR_INVALID;
    }
    if (entry_size < GPT_ENTRY_MIN_SIZE) {
        return MBRGPT_ERR_BAD_ENTRY_SIZE;
    }
    if (num_entries > GPT_MAX_PARSED_ENTRIES) {
        num_entries = GPT_MAX_PARSED_ENTRIES;
    }
    DWORD used = 0u;
    for (DWORD i = 0u; i < num_entries; i++) {
        QWORD off = (QWORD)i * (QWORD)entry_size;
        if (off + GPT_GUID_SIZE > (QWORD)array_len) {
            return MBRGPT_ERR_TRUNCATED;
        }
        if (!mem_eq(array + (DWORD)off, GUID_UNUSED, GPT_GUID_SIZE)) {
            used++;
        }
    }
    return (INT32)used;
}

WASM_EXPORT INT32 gpt_validate_disk(const BYTE *disk, DWORD disk_len, DWORD sector_size) {
    if (disk == NULL || (sector_size != 512u && sector_size != 4096u)) {
        return MBRGPT_ERR_INVALID;
    }
    if (disk_len < sector_size * 2u) {
        return MBRGPT_ERR_TRUNCATED;
    }

    INT32 rc = mbr_parse(disk, sector_size);
    if (rc != MBRGPT_OK) {
        return rc;
    }
    if (g_mbr.protective_kind == MBR_PROTECTIVE_NONE) {
        return MBRGPT_ERR_BAD_SIGNATURE;
    }

    rc = gpt_header_parse(disk + sector_size, sector_size);
    if (rc != MBRGPT_OK) {
        return rc;
    }

    QWORD entry_byte_off = g_gpt_hdr.entry_lba * (QWORD)sector_size;
    QWORD entry_byte_len = (QWORD)g_gpt_hdr.num_entries * (QWORD)g_gpt_hdr.entry_size;
    if (entry_byte_off + entry_byte_len > (QWORD)disk_len) {
        return MBRGPT_ERR_TRUNCATED;
    }
    rc = gpt_verify_entry_array_crc(disk + (DWORD)entry_byte_off, (DWORD)entry_byte_len);
    if (rc != MBRGPT_OK) {
        return rc;
    }

    return gpt_count_used_entries(
        disk + (DWORD)entry_byte_off,
        (DWORD)entry_byte_len,
        g_gpt_hdr.num_entries,
        g_gpt_hdr.entry_size
    );
}
