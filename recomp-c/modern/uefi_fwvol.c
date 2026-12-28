/*
 * Standalone freestanding wasm32 UEFI PI Firmware Volume ("_FVH"),
 * FFS file header, FFS section walker, and EFI Device Path node parser.
 *
 * Specifications:
 *   - UEFI Platform Initialization (PI) Specification 1.8, Volume 3:
 *       Section 3.2.1: EFI_FIRMWARE_VOLUME_HEADER ("_FVH", block map,
 *                      16-bit LE checksum, optional extended header)
 *       Section 3.2.3: EFI_FFS_FILE_HEADER / EFI_FFS_FILE_HEADER2
 *                      (GUID, Header/File integrity checksums, Type,
 *                      Attributes, 24-bit Size & LARGE_FILE 64-bit size, State)
 *       Section 3.2.4: EFI_COMMON_SECTION_HEADER / HEADER2
 *                      (COMPRESSION 0x01, GUID_DEFINED 0x02, PE32 0x10,
 *                      VERSION 0x14, USER_INTERFACE 0x15, RAW 0x19, etc.)
 *   - UEFI Specification 2.10, Chapter 10:
 *       EFI_DEVICE_PATH_PROTOCOL node walker (Type/SubType/Length,
 *       Hardware 0x01, ACPI 0x02, Messaging 0x03, Media 0x04,
 *       BBS 0x05, End 0x7F).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - All 8-bit ABI parameters callable from JS wasm use BYTE (uint8_t).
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

#define UEFI_FWVOL_ABI_VERSION      0x00010800u /* PI 1.8 */

/* ---- Error / status codes ---- */

#define UEFI_OK                     0
#define UEFI_ERR_NULL               (-1)
#define UEFI_ERR_SIZE               (-2)
#define UEFI_ERR_SIGNATURE          (-3)
#define UEFI_ERR_CHECKSUM           (-4)
#define UEFI_ERR_REVISION           (-5)
#define UEFI_ERR_HEADER_LEN         (-6)
#define UEFI_ERR_BLOCK_MAP          (-7)
#define UEFI_ERR_EXT_HEADER         (-8)
#define UEFI_ERR_OVERFLOW           (-9)
#define UEFI_ERR_INDEX              (-10)
#define UEFI_ERR_END                (-11)
#define UEFI_ERR_TYPE               (-12)
#define UEFI_ERR_CAPACITY           (-13)
#define UEFI_ERR_ALIGN              (-14)

/* ---- Firmware Volume constants ---- */

#define EFI_FVH_SIGNATURE           0x4856465Fu /* "_FVH" LE */
#define EFI_FVH_MIN_HEADER_LEN      64u         /* 56 B + terminator {0,0} */
#define EFI_FVH_EXT_HEADER_MIN_LEN  20u         /* 16 B GUID + 4 B size */
#define EFI_FVH_REVISION_1          1u
#define EFI_FVH_REVISION_2          2u

/* Known FS GUID kinds */
#define EFI_FS_GUID_UNKNOWN         0u
#define EFI_FS_GUID_FFS2            1u
#define EFI_FS_GUID_FFS3            2u

/* ---- FFS file header constants ---- */

#define EFI_FFS_HEADER_SIZE         24u
#define EFI_FFS_HEADER2_SIZE        32u
#define EFI_FFS_FIXED_CHECKSUM      0xAAu

/* FFS file types */
#define EFI_FV_FILETYPE_ALL                   0x00u
#define EFI_FV_FILETYPE_RAW                   0x01u
#define EFI_FV_FILETYPE_FREEFORM              0x02u
#define EFI_FV_FILETYPE_SECURITY_CORE         0x03u
#define EFI_FV_FILETYPE_PEI_CORE              0x04u
#define EFI_FV_FILETYPE_DXE_CORE              0x05u
#define EFI_FV_FILETYPE_PEIM                  0x06u
#define EFI_FV_FILETYPE_DRIVER                0x07u
#define EFI_FV_FILETYPE_COMBINED_PEIM_DRIVER  0x08u
#define EFI_FV_FILETYPE_APPLICATION           0x09u
#define EFI_FV_FILETYPE_MM                    0x0Au
#define EFI_FV_FILETYPE_FIRMWARE_VOLUME_IMAGE 0x0Bu
#define EFI_FV_FILETYPE_COMBINED_MM_DXE       0x0Cu
#define EFI_FV_FILETYPE_MM_CORE               0x0Du
#define EFI_FV_FILETYPE_MM_STANDALONE         0x0Eu
#define EFI_FV_FILETYPE_MM_CORE_STANDALONE    0x0Fu
#define EFI_FV_FILETYPE_FFS_PAD               0xF0u

/* FFS attributes */
#define FFS_ATTRIB_LARGE_FILE       0x01u
#define FFS_ATTRIB_DATA_ALIGNMENT_2 0x02u
#define FFS_ATTRIB_FIXED            0x04u
#define FFS_ATTRIB_DATA_ALIGN_MASK  0x38u
#define FFS_ATTRIB_CHECKSUM         0x40u

/* FFS state bits (in erased-1 flash polarity) */
#define EFI_FILE_HEADER_CONSTRUCTION  0x01u
#define EFI_FILE_HEADER_VALID         0x02u
#define EFI_FILE_DATA_VALID           0x04u
#define EFI_FILE_MARKED_FOR_UPDATE    0x08u
#define EFI_FILE_DELETED              0x10u
#define EFI_FILE_HEADER_INVALID       0x20u

/* ---- FFS section constants ---- */

#define EFI_SECTION_HDR_SIZE        4u
#define EFI_SECTION_HDR2_SIZE       8u
#define EFI_SECTION_EXT_SENTINEL    0xFFFFFFu

#define EFI_SECTION_COMPRESSION              0x01u
#define EFI_SECTION_GUID_DEFINED             0x02u
#define EFI_SECTION_DISPOSABLE               0x03u
#define EFI_SECTION_PE32                     0x10u
#define EFI_SECTION_PIC                      0x11u
#define EFI_SECTION_TE                       0x12u
#define EFI_SECTION_DXE_DEPEX                0x13u
#define EFI_SECTION_VERSION                  0x14u
#define EFI_SECTION_USER_INTERFACE           0x15u
#define EFI_SECTION_COMPATIBILITY16          0x16u
#define EFI_SECTION_FIRMWARE_VOLUME_IMAGE    0x17u
#define EFI_SECTION_FREEFORM_SUBTYPE_GUID    0x18u
#define EFI_SECTION_RAW                      0x19u
#define EFI_SECTION_PEI_DEPEX                0x1Bu
#define EFI_SECTION_MM_DEPEX                 0x1Cu

/* EFI_GUID_DEFINED_SECTION attributes */
#define EFI_GUIDED_SECTION_PROCESSING_REQUIRED  0x0001u
#define EFI_GUIDED_SECTION_AUTH_STATUS_VALID    0x0002u

/* EFI_COMPRESSION_SECTION types */
#define EFI_NOT_COMPRESSED          0x00u
#define EFI_STANDARD_COMPRESSION    0x01u

/* ---- EFI Device Path constants ---- */

#define EFI_DP_HDR_SIZE             4u

#define HARDWARE_DEVICE_PATH        0x01u
#define ACPI_DEVICE_PATH            0x02u
#define MESSAGING_DEVICE_PATH       0x03u
#define MEDIA_DEVICE_PATH           0x04u
#define BBS_DEVICE_PATH             0x05u
#define END_DEVICE_PATH_TYPE        0x7Fu

#define END_INSTANCE_DEVICE_PATH_SUBTYPE  0x01u
#define END_ENTIRE_DEVICE_PATH_SUBTYPE    0xFFu

/* Hardware subtypes */
#define HW_PCI_DP                   0x01u
#define HW_PCCARD_DP                0x02u
#define HW_MEMMAP_DP                0x03u
#define HW_VENDOR_DP                0x04u
#define HW_CONTROLLER_DP            0x05u
#define HW_BMC_DP                   0x06u

/* ACPI subtypes */
#define ACPI_DP                     0x01u
#define ACPI_EXTENDED_DP            0x02u
#define ACPI_ADR_DP                 0x03u
#define ACPI_NVDIMM_DP              0x04u

/* Messaging subtypes */
#define MSG_ATAPI_DP                0x01u
#define MSG_SCSI_DP                 0x02u
#define MSG_FIBRECHANNEL_DP         0x03u
#define MSG_USB_DP                  0x05u
#define MSG_MAC_ADDR_DP             0x0Bu
#define MSG_IPv4_DP                 0x0Cu
#define MSG_IPv6_DP                 0x0Du
#define MSG_UART_DP                 0x0Eu
#define MSG_USB_CLASS_DP            0x0Fu
#define MSG_SATA_DP                 0x12u
#define MSG_NVME_NAMESPACE_DP       0x17u

/* Media subtypes */
#define MEDIA_HARDDRIVE_DP          0x01u
#define MEDIA_CDROM_DP              0x02u
#define MEDIA_VENDOR_DP             0x03u
#define MEDIA_FILEPATH_DP           0x04u
#define MEDIA_PROTOCOL_DP           0x05u
#define MEDIA_PIWG_FW_FILE_DP       0x06u
#define MEDIA_PIWG_FW_VOL_DP        0x07u
#define MEDIA_RAM_DISK_DP           0x09u

/* ---- Static scratch and parsed state ---- */

#define UEFI_SCRATCH_SIZE           65536u
#define UEFI_TEXT_BUF_SIZE          1024u
#define UEFI_MAX_BLOCK_MAP          64u
#define UEFI_MAX_FFS_FILES          256u
#define UEFI_MAX_SECTIONS           256u
#define UEFI_MAX_DP_NODES           256u

static BYTE g_uefi_buf[UEFI_SCRATCH_SIZE];
static BYTE g_uefi_text[UEFI_TEXT_BUF_SIZE];
static BYTE g_uefi_guid_str[40];

/* Parsed FV header state */
typedef struct {
    BYTE  valid;
    BYTE  revision;
    BYTE  fs_guid_kind;
    BYTE  checksum_ok;
    BYTE  fs_guid[16];
    BYTE  ext_fv_name[16];
    QWORD fv_length;
    QWORD block_map_total_bytes;
    DWORD signature;
    DWORD attributes;
    WORD  header_length;
    WORD  checksum;
    WORD  ext_header_offset;
    DWORD ext_header_size;
    DWORD block_map_count;
    DWORD block_map_num[UEFI_MAX_BLOCK_MAP];
    DWORD block_map_len[UEFI_MAX_BLOCK_MAP];
} uefi_fv_info_t;

/* Parsed FFS file info */
typedef struct {
    BYTE  name_guid[16];
    BYTE  header_checksum;
    BYTE  file_checksum;
    BYTE  type;
    BYTE  attributes;
    BYTE  state;
    BYTE  is_large_file;
    BYTE  hdr_checksum_ok;
    BYTE  data_checksum_ok;
    BYTE  is_pad;
    BYTE  reserved[3];
    DWORD offset;
    DWORD header_size;
    QWORD file_size;
    QWORD data_size;
} uefi_ffs_info_t;

/* Parsed FFS section info */
typedef struct {
    BYTE  type;
    BYTE  is_extended;
    BYTE  compression_type;
    BYTE  reserved;
    DWORD offset;
    DWORD header_size;
    DWORD section_size;
    DWORD payload_offset;
    DWORD payload_size;
    DWORD uncompressed_length;
    WORD  version_build;
    WORD  guid_data_offset;
    WORD  guid_attributes;
    WORD  reserved2;
    BYTE  section_guid[16];
} uefi_sec_info_t;

/* Parsed Device Path node info */
typedef struct {
    BYTE  type;
    BYTE  subtype;
    WORD  length;
    DWORD offset;
    DWORD payload_offset;
    DWORD payload_size;
    /* Convenience extracted fields per major type */
    BYTE  pci_func;
    BYTE  pci_dev;
    BYTE  sata_port_mul;
    BYTE  reserved;
    DWORD acpi_hid;
    DWORD acpi_uid;
    DWORD part_number;
    QWORD part_start_lba;
    QWORD part_size_lba;
    BYTE  part_sig[16];
    BYTE  part_format;
    BYTE  part_sig_type;
    WORD  bbs_device_type;
    WORD  bbs_status_flag;
    WORD  sata_hba_port;
    DWORD nvme_nsid;
} uefi_dp_node_t;

static uefi_fv_info_t  g_fv;
static uefi_ffs_info_t g_ffs_cur;
static uefi_sec_info_t g_sec_cur;
static uefi_dp_node_t  g_dp_cur;

/* Summary arrays for walker queries */
static DWORD g_ffs_offsets[UEFI_MAX_FFS_FILES];
static DWORD g_ffs_count;
static DWORD g_sec_offsets[UEFI_MAX_SECTIONS];
static DWORD g_sec_count;
static DWORD g_dp_offsets[UEFI_MAX_DP_NODES];
static DWORD g_dp_count;
static BYTE  g_dp_terminated;

/* Known GUIDs (UEFI PI 1.8) */
static const BYTE k_ffs2_guid[16] = {
    0x78, 0xE5, 0x8C, 0x8C, 0x3D, 0x8A, 0x1C, 0x4F,
    0x99, 0x35, 0x89, 0x61, 0x85, 0xC3, 0x2D, 0xD3
};

static const BYTE k_ffs3_guid[16] = {
    0x7A, 0xC0, 0x73, 0x54, 0xCB, 0x3D, 0xCA, 0x4D,
    0xBD, 0x6F, 0x1E, 0x96, 0x89, 0xE7, 0x34, 0x9A
};

/* ---- Low-level volatile memory & LE helpers (no libc imports) ---- */

INTERNAL void uefi_zero(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void uefi_copy(void *dst, const void *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL INT32 uefi_eq16(const BYTE *a, const BYTE *b) {
    BYTE diff = 0u;
    for (DWORD i = 0; i < 16u; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1 : 0;
}

INTERNAL WORD rd_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_u24_le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16);
}

INTERNAL DWORD rd_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL QWORD rd_u64_le(const BYTE *p) {
    return (QWORD)rd_u32_le(p) | ((QWORD)rd_u32_le(p + 4u) << 32);
}

INTERNAL void wr_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u24_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
}

INTERNAL void wr_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_u64_le(BYTE *p, QWORD v) {
    wr_u32_le(p, (DWORD)(v & 0xFFFFFFFFu));
    wr_u32_le(p + 4u, (DWORD)(v >> 32));
}

INTERNAL DWORD align_up4(DWORD x) {
    return (x + 3u) & ~3u;
}

INTERNAL DWORD align_up8(DWORD x) {
    return (x + 7u) & ~7u;
}

INTERNAL BYTE hex_digit(BYTE v) {
    v &= 0x0Fu;
    return (BYTE)(v < 10u ? ('0' + v) : ('a' + (v - 10u)));
}

INTERNAL void put_hex_byte(BYTE *out, DWORD *pos, BYTE b) {
    out[(*pos)++] = hex_digit((BYTE)(b >> 4));
    out[(*pos)++] = hex_digit(b);
}

INTERNAL void format_guid_buf(const BYTE *guid, BYTE *out) {
    DWORD p = 0u;
    /* Data1 (u32 LE): bytes 3,2,1,0 */
    put_hex_byte(out, &p, guid[3]);
    put_hex_byte(out, &p, guid[2]);
    put_hex_byte(out, &p, guid[1]);
    put_hex_byte(out, &p, guid[0]);
    out[p++] = '-';
    /* Data2 (u16 LE): bytes 5,4 */
    put_hex_byte(out, &p, guid[5]);
    put_hex_byte(out, &p, guid[4]);
    out[p++] = '-';
    /* Data3 (u16 LE): bytes 7,6 */
    put_hex_byte(out, &p, guid[7]);
    put_hex_byte(out, &p, guid[6]);
    out[p++] = '-';
    /* Data4[0..1] */
    put_hex_byte(out, &p, guid[8]);
    put_hex_byte(out, &p, guid[9]);
    out[p++] = '-';
    /* Data4[2..7] */
    for (DWORD i = 10u; i < 16u; i++) {
        put_hex_byte(out, &p, guid[i]);
    }
    out[p] = 0u;
}

INTERNAL BYTE classify_fs_guid(const BYTE *guid) {
    if (uefi_eq16(guid, k_ffs2_guid)) {
        return EFI_FS_GUID_FFS2;
    }
    if (uefi_eq16(guid, k_ffs3_guid)) {
        return EFI_FS_GUID_FFS3;
    }
    return EFI_FS_GUID_UNKNOWN;
}

/* Extract UTF-16LE string to ASCII scratch buffer; returns char count. */
INTERNAL DWORD decode_utf16le_ascii(const BYTE *src, DWORD byte_len, BYTE *dst, DWORD dst_cap) {
    if (dst_cap == 0u) {
        return 0u;
    }
    DWORD pairs = byte_len / 2u;
    DWORD out = 0u;
    for (DWORD i = 0u; i < pairs && out + 1u < dst_cap; i++) {
        WORD ch = rd_u16_le(src + i * 2u);
        if (ch == 0u) {
            break;
        }
        dst[out++] = (ch >= 0x20u && ch <= 0x7Eu) ? (BYTE)ch : (BYTE)'?';
    }
    dst[out] = 0u;
    return out;
}

/* ---- Module exports: metadata & scratch buffers ---- */

WASM_EXPORT DWORD uefi_fwvol_version(void) {
    return UEFI_FWVOL_ABI_VERSION;
}

WASM_EXPORT BYTE *uefi_fwvol_buf_ptr(void) {
    return g_uefi_buf;
}

WASM_EXPORT DWORD uefi_fwvol_buf_cap(void) {
    return UEFI_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *uefi_fwvol_text_ptr(void) {
    return g_uefi_text;
}

WASM_EXPORT DWORD uefi_fwvol_text_cap(void) {
    return UEFI_TEXT_BUF_SIZE;
}

WASM_EXPORT BYTE *uefi_fwvol_guid_str_ptr(void) {
    return g_uefi_guid_str;
}

WASM_EXPORT INT32 uefi_fwvol_format_guid(const BYTE *guid_ptr) {
    if (!guid_ptr) {
        return UEFI_ERR_NULL;
    }
    format_guid_buf(guid_ptr, g_uefi_guid_str);
    return 36;
}

WASM_EXPORT INT32 uefi_fwvol_guid_equal(const BYTE *a, const BYTE *b) {
    if (!a || !b) {
        return UEFI_ERR_NULL;
    }
    return uefi_eq16(a, b);
}

/* ---- Checksum helpers ---- */

WASM_EXPORT WORD uefi_fwvol_checksum16(const BYTE *buf, DWORD len) {
    if (!buf || (len & 1u) != 0u) {
        return 0xFFFFu;
    }
    DWORD sum = 0u;
    for (DWORD i = 0u; i < len; i += 2u) {
        sum += (DWORD)rd_u16_le(buf + i);
    }
    return (WORD)(sum & 0xFFFFu);
}

WASM_EXPORT WORD uefi_fwvol_calc_fv_checksum(const BYTE *buf, DWORD header_len) {
    if (!buf || header_len < EFI_FVH_MIN_HEADER_LEN || (header_len & 1u) != 0u) {
        return 0xFFFFu;
    }
    DWORD sum = 0u;
    for (DWORD i = 0u; i < header_len; i += 2u) {
        if (i == 0x32u) {
            continue;
        }
        sum += (DWORD)rd_u16_le(buf + i);
    }
    return (WORD)((0u - sum) & 0xFFFFu);
}

WASM_EXPORT BYTE uefi_fwvol_sum8(const BYTE *buf, DWORD len) {
    if (!buf) {
        return 0u;
    }
    DWORD sum = 0u;
    for (DWORD i = 0u; i < len; i++) {
        sum += (DWORD)buf[i];
    }
    return (BYTE)(sum & 0xFFu);
}

INTERNAL BYTE ffs_calc_header_sum(const BYTE *hdr, DWORD hdr_size) {
    DWORD sum = 0u;
    for (DWORD i = 0u; i < hdr_size; i++) {
        /* Exclude IntegrityCheck.Checksum.File (0x11) and State (0x17). */
        if (i == 0x11u || i == 0x17u) {
            continue;
        }
        sum += (DWORD)hdr[i];
    }
    return (BYTE)(sum & 0xFFu);
}

INTERNAL BYTE ffs_calc_data_sum(const BYTE *file_buf, DWORD hdr_size, DWORD file_size) {
    DWORD sum = 0u;
    for (DWORD i = hdr_size; i < file_size; i++) {
        sum += (DWORD)file_buf[i];
    }
    return (BYTE)(sum & 0xFFu);
}

/* ---- Firmware Volume Header parser / verifier ---- */

WASM_EXPORT INT32 uefi_fv_parse(const BYTE *buf, DWORD buf_len) {
    uefi_zero(&g_fv, (DWORD)sizeof(g_fv));
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (buf_len < EFI_FVH_MIN_HEADER_LEN) {
        return UEFI_ERR_SIZE;
    }

    DWORD sig = rd_u32_le(buf + 0x28u);
    if (sig != EFI_FVH_SIGNATURE) {
        return UEFI_ERR_SIGNATURE;
    }

    WORD hdr_len = rd_u16_le(buf + 0x30u);
    if (hdr_len < EFI_FVH_MIN_HEADER_LEN || (hdr_len & 1u) != 0u || hdr_len > buf_len) {
        return UEFI_ERR_HEADER_LEN;
    }

    QWORD fv_len = rd_u64_le(buf + 0x20u);
    if (fv_len < (QWORD)hdr_len) {
        return UEFI_ERR_SIZE;
    }

    BYTE rev = buf[0x37u];
    if (rev != EFI_FVH_REVISION_1 && rev != EFI_FVH_REVISION_2) {
        return UEFI_ERR_REVISION;
    }

    WORD cksum_sum = uefi_fwvol_checksum16(buf, (DWORD)hdr_len);
    g_fv.checksum_ok = (cksum_sum == 0u) ? 1u : 0u;

    /* Parse BlockMap starting at offset 0x38, terminated by {0, 0}. */
    DWORD off = 0x38u;
    DWORD count = 0u;
    QWORD total_bytes = 0u;
    BYTE terminated = 0u;
    while (off + 8u <= (DWORD)hdr_len) {
        DWORD num_blocks = rd_u32_le(buf + off);
        DWORD block_len = rd_u32_le(buf + off + 4u);
        off += 8u;
        if (num_blocks == 0u && block_len == 0u) {
            terminated = 1u;
            break;
        }
        if (num_blocks == 0u || block_len == 0u) {
            return UEFI_ERR_BLOCK_MAP;
        }
        if (count < UEFI_MAX_BLOCK_MAP) {
            g_fv.block_map_num[count] = num_blocks;
            g_fv.block_map_len[count] = block_len;
        }
        count++;
        QWORD span = (QWORD)num_blocks * (QWORD)block_len;
        if (total_bytes + span < total_bytes) {
            return UEFI_ERR_OVERFLOW;
        }
        total_bytes += span;
    }
    if (!terminated) {
        return UEFI_ERR_BLOCK_MAP;
    }

    uefi_copy(g_fv.fs_guid, buf + 0x10u, 16u);
    g_fv.fs_guid_kind = classify_fs_guid(g_fv.fs_guid);
    g_fv.fv_length = fv_len;
    g_fv.signature = sig;
    g_fv.attributes = rd_u32_le(buf + 0x2Cu);
    g_fv.header_length = hdr_len;
    g_fv.checksum = rd_u16_le(buf + 0x32u);
    g_fv.ext_header_offset = rd_u16_le(buf + 0x34u);
    g_fv.revision = rev;
    g_fv.block_map_count = count;
    g_fv.block_map_total_bytes = total_bytes;

    /* Optional Extended Header. */
    if (g_fv.ext_header_offset != 0u) {
        DWORD ext_off = (DWORD)g_fv.ext_header_offset;
        if (ext_off < (DWORD)hdr_len || ext_off + EFI_FVH_EXT_HEADER_MIN_LEN > buf_len) {
            return UEFI_ERR_EXT_HEADER;
        }
        DWORD ext_size = rd_u32_le(buf + ext_off + 16u);
        if (ext_size < EFI_FVH_EXT_HEADER_MIN_LEN || ext_off + ext_size > buf_len) {
            return UEFI_ERR_EXT_HEADER;
        }
        uefi_copy(g_fv.ext_fv_name, buf + ext_off, 16u);
        g_fv.ext_header_size = ext_size;
    }

    if (!g_fv.checksum_ok) {
        return UEFI_ERR_CHECKSUM;
    }

    g_fv.valid = 1u;
    return UEFI_OK;
}

WASM_EXPORT BYTE  uefi_fv_is_valid(void)           { return g_fv.valid; }
WASM_EXPORT BYTE  uefi_fv_revision(void)           { return g_fv.revision; }
WASM_EXPORT BYTE  uefi_fv_fs_guid_kind(void)       { return g_fv.fs_guid_kind; }
WASM_EXPORT BYTE  uefi_fv_checksum_ok(void)        { return g_fv.checksum_ok; }
WASM_EXPORT BYTE *uefi_fv_fs_guid_ptr(void)        { return g_fv.fs_guid; }
WASM_EXPORT BYTE *uefi_fv_ext_name_ptr(void)       { return g_fv.ext_fv_name; }
WASM_EXPORT QWORD uefi_fv_length(void)             { return g_fv.fv_length; }
WASM_EXPORT QWORD uefi_fv_block_map_bytes(void)    { return g_fv.block_map_total_bytes; }
WASM_EXPORT DWORD uefi_fv_signature(void)          { return g_fv.signature; }
WASM_EXPORT DWORD uefi_fv_attributes(void)         { return g_fv.attributes; }
WASM_EXPORT WORD  uefi_fv_header_length(void)      { return g_fv.header_length; }
WASM_EXPORT WORD  uefi_fv_checksum(void)           { return g_fv.checksum; }
WASM_EXPORT WORD  uefi_fv_ext_header_offset(void)  { return g_fv.ext_header_offset; }
WASM_EXPORT DWORD uefi_fv_ext_header_size(void)    { return g_fv.ext_header_size; }
WASM_EXPORT DWORD uefi_fv_block_map_count(void)    { return g_fv.block_map_count; }

WASM_EXPORT DWORD uefi_fv_block_map_num(DWORD idx) {
    if (idx >= g_fv.block_map_count || idx >= UEFI_MAX_BLOCK_MAP) {
        return 0u;
    }
    return g_fv.block_map_num[idx];
}

WASM_EXPORT DWORD uefi_fv_block_map_len(DWORD idx) {
    if (idx >= g_fv.block_map_count || idx >= UEFI_MAX_BLOCK_MAP) {
        return 0u;
    }
    return g_fv.block_map_len[idx];
}

WASM_EXPORT INT32 uefi_fv_fs_guid_str(void) {
    format_guid_buf(g_fv.fs_guid, g_uefi_guid_str);
    return 36;
}

/* Compute offset where the first FFS file starts after FV header (+ optional ext header). */
WASM_EXPORT DWORD uefi_fv_first_ffs_offset(void) {
    if (!g_fv.valid) {
        return 0u;
    }
    if (g_fv.ext_header_offset != 0u && g_fv.ext_header_size != 0u) {
        return align_up8((DWORD)g_fv.ext_header_offset + g_fv.ext_header_size);
    }
    return align_up8((DWORD)g_fv.header_length);
}

/* ---- FFS file header parser and walker ---- */

INTERNAL INT32 parse_ffs_at(const BYTE *buf, DWORD buf_len, DWORD offset, uefi_ffs_info_t *out) {
    uefi_zero(out, (DWORD)sizeof(*out));
    if (offset >= buf_len || buf_len - offset < EFI_FFS_HEADER_SIZE) {
        return UEFI_ERR_SIZE;
    }
    const BYTE *p = buf + offset;

    /* Detect erased free space (all 0xFF header). */
    BYTE all_ff = 1u;
    for (DWORD i = 0u; i < EFI_FFS_HEADER_SIZE; i++) {
        if (p[i] != 0xFFu) {
            all_ff = 0u;
            break;
        }
    }
    if (all_ff) {
        return UEFI_ERR_END;
    }

    BYTE attrs = p[0x13u];
    DWORD size24 = rd_u24_le(p + 0x14u);
    BYTE is_large = 0u;
    DWORD hdr_size = EFI_FFS_HEADER_SIZE;
    QWORD file_size = (QWORD)size24;

    if ((attrs & FFS_ATTRIB_LARGE_FILE) != 0u && size24 == 0u) {
        if (buf_len - offset < EFI_FFS_HEADER2_SIZE) {
            return UEFI_ERR_SIZE;
        }
        is_large = 1u;
        hdr_size = EFI_FFS_HEADER2_SIZE;
        file_size = rd_u64_le(p + 0x18u);
    }

    if (file_size < (QWORD)hdr_size || file_size > (QWORD)(buf_len - offset)) {
        return UEFI_ERR_SIZE;
    }

    BYTE hdr_sum = ffs_calc_header_sum(p, hdr_size);
    BYTE hdr_ok = (hdr_sum == 0u) ? 1u : 0u;

    BYTE file_cksum = p[0x11u];
    BYTE data_ok = 0u;
    if ((attrs & FFS_ATTRIB_CHECKSUM) != 0u) {
        BYTE data_sum = ffs_calc_data_sum(p, hdr_size, (DWORD)file_size);
        data_ok = (((DWORD)data_sum + (DWORD)file_cksum) & 0xFFu) == 0u ? 1u : 0u;
    } else {
        data_ok = (file_cksum == EFI_FFS_FIXED_CHECKSUM) ? 1u : 0u;
    }

    uefi_copy(out->name_guid, p, 16u);
    out->header_checksum = p[0x10u];
    out->file_checksum = file_cksum;
    out->type = p[0x12u];
    out->attributes = attrs;
    out->state = p[0x17u];
    out->is_large_file = is_large;
    out->hdr_checksum_ok = hdr_ok;
    out->data_checksum_ok = data_ok;
    out->is_pad = (out->type == EFI_FV_FILETYPE_FFS_PAD) ? 1u : 0u;
    out->offset = offset;
    out->header_size = hdr_size;
    out->file_size = file_size;
    out->data_size = file_size - (QWORD)hdr_size;
    return UEFI_OK;
}

WASM_EXPORT INT32 uefi_ffs_parse(const BYTE *buf, DWORD buf_len, DWORD offset) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    return parse_ffs_at(buf, buf_len, offset, &g_ffs_cur);
}

WASM_EXPORT INT32 uefi_ffs_walk(const BYTE *buf, DWORD buf_len, DWORD start_offset) {
    g_ffs_count = 0u;
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    DWORD off = align_up8(start_offset);
    while (off < buf_len) {
        uefi_ffs_info_t info;
        INT32 rc = parse_ffs_at(buf, buf_len, off, &info);
        if (rc == UEFI_ERR_END) {
            break;
        }
        if (rc != UEFI_OK) {
            return rc;
        }
        if (g_ffs_count < UEFI_MAX_FFS_FILES) {
            g_ffs_offsets[g_ffs_count] = off;
        }
        g_ffs_count++;
        DWORD next_off = align_up8(off + (DWORD)info.file_size);
        if (next_off <= off) {
            return UEFI_ERR_OVERFLOW;
        }
        off = next_off;
    }
    return (INT32)g_ffs_count;
}

WASM_EXPORT DWORD uefi_ffs_count(void) {
    return g_ffs_count;
}

WASM_EXPORT INT32 uefi_ffs_select(const BYTE *buf, DWORD buf_len, DWORD idx) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (idx >= g_ffs_count || idx >= UEFI_MAX_FFS_FILES) {
        return UEFI_ERR_INDEX;
    }
    return parse_ffs_at(buf, buf_len, g_ffs_offsets[idx], &g_ffs_cur);
}

WASM_EXPORT BYTE *uefi_ffs_guid_ptr(void)        { return g_ffs_cur.name_guid; }
WASM_EXPORT BYTE  uefi_ffs_hdr_checksum(void)    { return g_ffs_cur.header_checksum; }
WASM_EXPORT BYTE  uefi_ffs_file_checksum(void)   { return g_ffs_cur.file_checksum; }
WASM_EXPORT BYTE  uefi_ffs_type(void)            { return g_ffs_cur.type; }
WASM_EXPORT BYTE  uefi_ffs_attributes(void)      { return g_ffs_cur.attributes; }
WASM_EXPORT BYTE  uefi_ffs_state(void)           { return g_ffs_cur.state; }
WASM_EXPORT BYTE  uefi_ffs_is_large_file(void)   { return g_ffs_cur.is_large_file; }
WASM_EXPORT BYTE  uefi_ffs_hdr_checksum_ok(void) { return g_ffs_cur.hdr_checksum_ok; }
WASM_EXPORT BYTE  uefi_ffs_data_checksum_ok(void){ return g_ffs_cur.data_checksum_ok; }
WASM_EXPORT BYTE  uefi_ffs_is_pad(void)          { return g_ffs_cur.is_pad; }
WASM_EXPORT DWORD uefi_ffs_offset(void)          { return g_ffs_cur.offset; }
WASM_EXPORT DWORD uefi_ffs_header_size(void)     { return g_ffs_cur.header_size; }
WASM_EXPORT QWORD uefi_ffs_file_size(void)       { return g_ffs_cur.file_size; }
WASM_EXPORT QWORD uefi_ffs_data_size(void)       { return g_ffs_cur.data_size; }
WASM_EXPORT DWORD uefi_ffs_data_offset(void)     { return g_ffs_cur.offset + g_ffs_cur.header_size; }

WASM_EXPORT INT32 uefi_ffs_guid_str(void) {
    format_guid_buf(g_ffs_cur.name_guid, g_uefi_guid_str);
    return 36;
}

/* ---- FFS Section Header parser and walker ---- */

INTERNAL INT32 parse_section_at(const BYTE *buf, DWORD buf_len, DWORD offset, uefi_sec_info_t *out) {
    uefi_zero(out, (DWORD)sizeof(*out));
    if (offset >= buf_len || buf_len - offset < EFI_SECTION_HDR_SIZE) {
        return UEFI_ERR_SIZE;
    }
    const BYTE *p = buf + offset;
    DWORD size24 = rd_u24_le(p);
    BYTE type = p[3];
    BYTE is_ext = 0u;
    DWORD hdr_size = EFI_SECTION_HDR_SIZE;
    DWORD sec_size = size24;

    if (size24 == EFI_SECTION_EXT_SENTINEL) {
        if (buf_len - offset < EFI_SECTION_HDR2_SIZE) {
            return UEFI_ERR_SIZE;
        }
        is_ext = 1u;
        hdr_size = EFI_SECTION_HDR2_SIZE;
        sec_size = rd_u32_le(p + 4u);
    }

    if (sec_size < hdr_size || sec_size > buf_len - offset) {
        return UEFI_ERR_SIZE;
    }

    DWORD payload_off = offset + hdr_size;
    DWORD payload_sz = sec_size - hdr_size;

    out->type = type;
    out->is_extended = is_ext;
    out->offset = offset;
    out->header_size = hdr_size;
    out->section_size = sec_size;
    out->payload_offset = payload_off;
    out->payload_size = payload_sz;

    switch (type) {
    case EFI_SECTION_COMPRESSION:
        if (payload_sz < 5u) {
            return UEFI_ERR_SIZE;
        }
        out->uncompressed_length = rd_u32_le(buf + payload_off);
        out->compression_type = buf[payload_off + 4u];
        out->payload_offset = payload_off + 5u;
        out->payload_size = payload_sz - 5u;
        break;

    case EFI_SECTION_GUID_DEFINED:
        if (payload_sz < 20u) {
            return UEFI_ERR_SIZE;
        }
        uefi_copy(out->section_guid, buf + payload_off, 16u);
        out->guid_data_offset = rd_u16_le(buf + payload_off + 16u);
        out->guid_attributes = rd_u16_le(buf + payload_off + 18u);
        if (out->guid_data_offset < hdr_size + 20u || out->guid_data_offset > sec_size) {
            return UEFI_ERR_HEADER_LEN;
        }
        out->payload_offset = offset + (DWORD)out->guid_data_offset;
        out->payload_size = sec_size - (DWORD)out->guid_data_offset;
        break;

    case EFI_SECTION_FREEFORM_SUBTYPE_GUID:
        if (payload_sz < 16u) {
            return UEFI_ERR_SIZE;
        }
        uefi_copy(out->section_guid, buf + payload_off, 16u);
        out->payload_offset = payload_off + 16u;
        out->payload_size = payload_sz - 16u;
        break;

    case EFI_SECTION_VERSION:
        if (payload_sz < 2u) {
            return UEFI_ERR_SIZE;
        }
        out->version_build = rd_u16_le(buf + payload_off);
        out->payload_offset = payload_off + 2u;
        out->payload_size = payload_sz - 2u;
        break;

    case EFI_SECTION_USER_INTERFACE:
    case EFI_SECTION_PE32:
    case EFI_SECTION_RAW:
    default:
        break;
    }

    return UEFI_OK;
}

WASM_EXPORT INT32 uefi_sec_parse(const BYTE *buf, DWORD buf_len, DWORD offset) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    return parse_section_at(buf, buf_len, offset, &g_sec_cur);
}

WASM_EXPORT INT32 uefi_sec_walk(const BYTE *buf, DWORD buf_len, DWORD start_offset, DWORD end_offset) {
    g_sec_count = 0u;
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (end_offset > buf_len || start_offset > end_offset) {
        return UEFI_ERR_SIZE;
    }
    DWORD off = start_offset;
    while (off < end_offset) {
        /* Sections are 4-byte aligned relative to start_offset. */
        DWORD rel = off - start_offset;
        DWORD aligned_rel = align_up4(rel);
        off = start_offset + aligned_rel;
        if (off >= end_offset) {
            break;
        }
        if (end_offset - off < EFI_SECTION_HDR_SIZE) {
            break;
        }
        uefi_sec_info_t info;
        INT32 rc = parse_section_at(buf, end_offset, off, &info);
        if (rc != UEFI_OK) {
            return rc;
        }
        if (g_sec_count < UEFI_MAX_SECTIONS) {
            g_sec_offsets[g_sec_count] = off;
        }
        g_sec_count++;
        DWORD next_off = off + info.section_size;
        if (next_off <= off) {
            return UEFI_ERR_OVERFLOW;
        }
        off = next_off;
    }
    return (INT32)g_sec_count;
}

WASM_EXPORT DWORD uefi_sec_count(void) {
    return g_sec_count;
}

WASM_EXPORT INT32 uefi_sec_select(const BYTE *buf, DWORD buf_len, DWORD idx) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (idx >= g_sec_count || idx >= UEFI_MAX_SECTIONS) {
        return UEFI_ERR_INDEX;
    }
    return parse_section_at(buf, buf_len, g_sec_offsets[idx], &g_sec_cur);
}

WASM_EXPORT BYTE  uefi_sec_type(void)                { return g_sec_cur.type; }
WASM_EXPORT BYTE  uefi_sec_is_extended(void)         { return g_sec_cur.is_extended; }
WASM_EXPORT BYTE  uefi_sec_compression_type(void)    { return g_sec_cur.compression_type; }
WASM_EXPORT DWORD uefi_sec_offset(void)              { return g_sec_cur.offset; }
WASM_EXPORT DWORD uefi_sec_header_size(void)         { return g_sec_cur.header_size; }
WASM_EXPORT DWORD uefi_sec_size(void)                { return g_sec_cur.section_size; }
WASM_EXPORT DWORD uefi_sec_payload_offset(void)      { return g_sec_cur.payload_offset; }
WASM_EXPORT DWORD uefi_sec_payload_size(void)        { return g_sec_cur.payload_size; }
WASM_EXPORT DWORD uefi_sec_uncompressed_len(void)    { return g_sec_cur.uncompressed_length; }
WASM_EXPORT WORD  uefi_sec_version_build(void)       { return g_sec_cur.version_build; }
WASM_EXPORT WORD  uefi_sec_guid_data_offset(void)    { return g_sec_cur.guid_data_offset; }
WASM_EXPORT WORD  uefi_sec_guid_attributes(void)     { return g_sec_cur.guid_attributes; }
WASM_EXPORT BYTE *uefi_sec_guid_ptr(void)            { return g_sec_cur.section_guid; }

WASM_EXPORT INT32 uefi_sec_decode_text(const BYTE *buf, DWORD buf_len) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (g_sec_cur.type != EFI_SECTION_USER_INTERFACE && g_sec_cur.type != EFI_SECTION_VERSION) {
        return UEFI_ERR_TYPE;
    }
    if (g_sec_cur.payload_offset > buf_len || g_sec_cur.payload_size > buf_len - g_sec_cur.payload_offset) {
        return UEFI_ERR_SIZE;
    }
    return (INT32)decode_utf16le_ascii(
        buf + g_sec_cur.payload_offset,
        g_sec_cur.payload_size,
        g_uefi_text,
        UEFI_TEXT_BUF_SIZE);
}

/* ---- EFI Device Path node walker ---- */

INTERNAL INT32 parse_dp_node_at(const BYTE *buf, DWORD buf_len, DWORD offset, uefi_dp_node_t *out) {
    uefi_zero(out, (DWORD)sizeof(*out));
    if (offset >= buf_len || buf_len - offset < EFI_DP_HDR_SIZE) {
        return UEFI_ERR_SIZE;
    }
    const BYTE *p = buf + offset;
    BYTE type = p[0];
    BYTE subtype = p[1];
    WORD len = rd_u16_le(p + 2u);
    if (len < EFI_DP_HDR_SIZE || (DWORD)len > buf_len - offset) {
        return UEFI_ERR_SIZE;
    }

    out->type = type;
    out->subtype = subtype;
    out->length = len;
    out->offset = offset;
    out->payload_offset = offset + EFI_DP_HDR_SIZE;
    out->payload_size = (DWORD)len - EFI_DP_HDR_SIZE;

    const BYTE *pl = p + EFI_DP_HDR_SIZE;
    DWORD psz = out->payload_size;

    switch (type) {
    case HARDWARE_DEVICE_PATH:
        if (subtype == HW_PCI_DP && psz >= 2u) {
            out->pci_func = pl[0];
            out->pci_dev = pl[1];
        }
        break;

    case ACPI_DEVICE_PATH:
        if (subtype == ACPI_DP && psz >= 8u) {
            out->acpi_hid = rd_u32_le(pl);
            out->acpi_uid = rd_u32_le(pl + 4u);
        } else if (subtype == ACPI_EXTENDED_DP && psz >= 12u) {
            out->acpi_hid = rd_u32_le(pl);
            out->acpi_uid = rd_u32_le(pl + 4u);
        }
        break;

    case MESSAGING_DEVICE_PATH:
        if (subtype == MSG_SATA_DP && psz >= 4u) {
            out->sata_hba_port = rd_u16_le(pl);
            out->sata_port_mul = pl[2];
        } else if (subtype == MSG_NVME_NAMESPACE_DP && psz >= 4u) {
            out->nvme_nsid = rd_u32_le(pl);
        }
        break;

    case MEDIA_DEVICE_PATH:
        if (subtype == MEDIA_HARDDRIVE_DP && psz >= 38u) {
            out->part_number = rd_u32_le(pl);
            out->part_start_lba = rd_u64_le(pl + 4u);
            out->part_size_lba = rd_u64_le(pl + 12u);
            uefi_copy(out->part_sig, pl + 20u, 16u);
            out->part_format = pl[36];
            out->part_sig_type = pl[37];
        } else if ((subtype == MEDIA_PIWG_FW_FILE_DP || subtype == MEDIA_PIWG_FW_VOL_DP) && psz >= 16u) {
            uefi_copy(out->part_sig, pl, 16u);
        }
        break;

    case BBS_DEVICE_PATH:
        if (subtype == 0x01u && psz >= 4u) {
            out->bbs_device_type = rd_u16_le(pl);
            out->bbs_status_flag = rd_u16_le(pl + 2u);
        }
        break;

    case END_DEVICE_PATH_TYPE:
        break;

    default:
        break;
    }

    return UEFI_OK;
}

WASM_EXPORT INT32 uefi_dp_walk(const BYTE *buf, DWORD buf_len, DWORD start_offset) {
    g_dp_count = 0u;
    g_dp_terminated = 0u;
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    DWORD off = start_offset;
    while (off < buf_len) {
        uefi_dp_node_t node;
        INT32 rc = parse_dp_node_at(buf, buf_len, off, &node);
        if (rc != UEFI_OK) {
            return rc;
        }
        if (g_dp_count < UEFI_MAX_DP_NODES) {
            g_dp_offsets[g_dp_count] = off;
        }
        g_dp_count++;
        if (node.type == END_DEVICE_PATH_TYPE && node.subtype == END_ENTIRE_DEVICE_PATH_SUBTYPE) {
            g_dp_terminated = 1u;
            break;
        }
        off += (DWORD)node.length;
    }
    return (INT32)g_dp_count;
}

WASM_EXPORT DWORD uefi_dp_count(void) {
    return g_dp_count;
}

WASM_EXPORT BYTE uefi_dp_is_terminated(void) {
    return g_dp_terminated;
}

WASM_EXPORT INT32 uefi_dp_select(const BYTE *buf, DWORD buf_len, DWORD idx) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (idx >= g_dp_count || idx >= UEFI_MAX_DP_NODES) {
        return UEFI_ERR_INDEX;
    }
    return parse_dp_node_at(buf, buf_len, g_dp_offsets[idx], &g_dp_cur);
}

WASM_EXPORT BYTE  uefi_dp_type(void)            { return g_dp_cur.type; }
WASM_EXPORT BYTE  uefi_dp_subtype(void)         { return g_dp_cur.subtype; }
WASM_EXPORT WORD  uefi_dp_length(void)          { return g_dp_cur.length; }
WASM_EXPORT DWORD uefi_dp_offset(void)          { return g_dp_cur.offset; }
WASM_EXPORT DWORD uefi_dp_payload_offset(void)  { return g_dp_cur.payload_offset; }
WASM_EXPORT DWORD uefi_dp_payload_size(void)    { return g_dp_cur.payload_size; }
WASM_EXPORT BYTE  uefi_dp_pci_func(void)        { return g_dp_cur.pci_func; }
WASM_EXPORT BYTE  uefi_dp_pci_dev(void)         { return g_dp_cur.pci_dev; }
WASM_EXPORT DWORD uefi_dp_acpi_hid(void)        { return g_dp_cur.acpi_hid; }
WASM_EXPORT DWORD uefi_dp_acpi_uid(void)        { return g_dp_cur.acpi_uid; }
WASM_EXPORT WORD  uefi_dp_sata_hba_port(void)   { return g_dp_cur.sata_hba_port; }
WASM_EXPORT DWORD uefi_dp_nvme_nsid(void)       { return g_dp_cur.nvme_nsid; }
WASM_EXPORT DWORD uefi_dp_part_number(void)     { return g_dp_cur.part_number; }
WASM_EXPORT QWORD uefi_dp_part_start_lba(void)  { return g_dp_cur.part_start_lba; }
WASM_EXPORT QWORD uefi_dp_part_size_lba(void)   { return g_dp_cur.part_size_lba; }
WASM_EXPORT BYTE  uefi_dp_part_format(void)     { return g_dp_cur.part_format; }
WASM_EXPORT BYTE  uefi_dp_part_sig_type(void)   { return g_dp_cur.part_sig_type; }
WASM_EXPORT BYTE *uefi_dp_part_sig_ptr(void)    { return g_dp_cur.part_sig; }
WASM_EXPORT WORD  uefi_dp_bbs_device_type(void) { return g_dp_cur.bbs_device_type; }
WASM_EXPORT WORD  uefi_dp_bbs_status_flag(void) { return g_dp_cur.bbs_status_flag; }

WASM_EXPORT INT32 uefi_dp_decode_filepath(const BYTE *buf, DWORD buf_len) {
    if (!buf) {
        return UEFI_ERR_NULL;
    }
    if (g_dp_cur.type != MEDIA_DEVICE_PATH || g_dp_cur.subtype != MEDIA_FILEPATH_DP) {
        return UEFI_ERR_TYPE;
    }
    if (g_dp_cur.payload_offset > buf_len || g_dp_cur.payload_size > buf_len - g_dp_cur.payload_offset) {
        return UEFI_ERR_SIZE;
    }
    return (INT32)decode_utf16le_ascii(
        buf + g_dp_cur.payload_offset,
        g_dp_cur.payload_size,
        g_uefi_text,
        UEFI_TEXT_BUF_SIZE);
}

/* ---- Builders for constructing valid UEFI FV / FFS / Section images ---- */

WASM_EXPORT INT32 uefi_fv_build_header(
    BYTE *out,
    DWORD out_cap,
    DWORD num_blocks,
    DWORD block_len,
    DWORD attributes,
    BYTE  fs_kind)
{
    if (!out) {
        return UEFI_ERR_NULL;
    }
    DWORD hdr_len = 72u; /* 56 B + 1 BlockMap entry (8 B) + terminator (8 B) */
    if (out_cap < hdr_len) {
        return UEFI_ERR_CAPACITY;
    }
    uefi_zero(out, hdr_len);
    const BYTE *fs_guid = (fs_kind == EFI_FS_GUID_FFS3) ? k_ffs3_guid : k_ffs2_guid;
    uefi_copy(out + 0x10u, fs_guid, 16u);
    QWORD fv_len = (QWORD)num_blocks * (QWORD)block_len;
    wr_u64_le(out + 0x20u, fv_len);
    wr_u32_le(out + 0x28u, EFI_FVH_SIGNATURE);
    wr_u32_le(out + 0x2Cu, attributes);
    wr_u16_le(out + 0x30u, (WORD)hdr_len);
    wr_u16_le(out + 0x32u, 0u);
    wr_u16_le(out + 0x34u, 0u);
    out[0x36u] = 0u;
    out[0x37u] = EFI_FVH_REVISION_2;
    wr_u32_le(out + 0x38u, num_blocks);
    wr_u32_le(out + 0x3Cu, block_len);
    /* Terminator {0, 0} already zeroed at 0x40..0x47. */
    WORD cksum = uefi_fwvol_calc_fv_checksum(out, hdr_len);
    wr_u16_le(out + 0x32u, cksum);
    return (INT32)hdr_len;
}

WASM_EXPORT INT32 uefi_ffs_finalize_header(BYTE *file_buf, DWORD file_size, BYTE state) {
    if (!file_buf) {
        return UEFI_ERR_NULL;
    }
    if (file_size < EFI_FFS_HEADER_SIZE) {
        return UEFI_ERR_SIZE;
    }
    BYTE attrs = file_buf[0x13u];
    DWORD size24 = rd_u24_le(file_buf + 0x14u);
    DWORD hdr_size = EFI_FFS_HEADER_SIZE;
    if ((attrs & FFS_ATTRIB_LARGE_FILE) != 0u && size24 == 0u) {
        if (file_size < EFI_FFS_HEADER2_SIZE) {
            return UEFI_ERR_SIZE;
        }
        hdr_size = EFI_FFS_HEADER2_SIZE;
        wr_u64_le(file_buf + 0x18u, (QWORD)file_size);
    } else {
        if (file_size > 0xFFFFFFu) {
            return UEFI_ERR_OVERFLOW;
        }
        wr_u24_le(file_buf + 0x14u, file_size);
    }
    file_buf[0x10u] = 0u;
    file_buf[0x17u] = state;
    BYTE hsum = ffs_calc_header_sum(file_buf, hdr_size);
    file_buf[0x10u] = (BYTE)((0u - (DWORD)hsum) & 0xFFu);

    if ((attrs & FFS_ATTRIB_CHECKSUM) != 0u) {
        BYTE dsum = ffs_calc_data_sum(file_buf, hdr_size, file_size);
        file_buf[0x11u] = (BYTE)((0u - (DWORD)dsum) & 0xFFu);
    } else {
        file_buf[0x11u] = EFI_FFS_FIXED_CHECKSUM;
    }
    return (INT32)hdr_size;
}
