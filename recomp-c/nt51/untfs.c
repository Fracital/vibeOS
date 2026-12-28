/*
 * Standalone freestanding C->WASM port of NT 5.1 untfs.dll NTFS utility helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/untfs/inc/untfs.hxx
 *   base/fs/utils/untfs/src/ntfssa.cxx
 *   base/fs/utils/untfs/src/attrdef.cxx
 *   base/fs/utils/ifsutil/inc/untfs2.hxx
 *
 * ABI notes:
 *   - Exported parameters use uint32_t / uint8_t only (no signext i8).
 *   - Scratch buffer is static (4096 bytes) to stay off the 64 KiB wasm stack.
 *   - No 64-bit multiplies or struct copies (zero libc imports).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/untfs/inc/untfs.hxx and ifsutil/inc/untfs2.hxx */
#define UNTFS_REFLECTED_MFT_SEGMENTS        4u
#define UNTFS_BYTES_IN_BOOT_AREA            0x2000u
#define UNTFS_CHUNK_SIZE                    0x1000u
#define UNTFS_CLUSTERS_PER_COMPRESSION      4u
#define UNTFS_SMALL_FRS_SIZE                1024u
#define UNTFS_SMALL_INDEX_BUFFER_SIZE       4096u
#define UNTFS_SEQUENCE_NUMBER_STRIDE        512u
#define UNTFS_ATTRIBUTE_INSTANCE_THRESHOLD  0xF000u

/* Multi-sector fixup return codes (adapted from NTFS_SA::PostReadMultiSectorFixup) */
#define UNTFS_USA_INVALID_HEADER            0u
#define UNTFS_USA_CHECK_OK                  1u
#define UNTFS_USA_MINOR_ERROR               2u
#define UNTFS_USA_BAD_CHECK_VALUE           3u

/* Attribute type codes from base/fs/utils/ifsutil/inc/untfs2.hxx */
#define UNTFS_ATTR_UNUSED                   0x00u
#define UNTFS_ATTR_STANDARD_INFORMATION     0x10u
#define UNTFS_ATTR_ATTRIBUTE_LIST           0x20u
#define UNTFS_ATTR_FILE_NAME                0x30u
#define UNTFS_ATTR_VOLUME_VERSION           0x40u
#define UNTFS_ATTR_OBJECT_ID                0x40u
#define UNTFS_ATTR_SECURITY_DESCRIPTOR      0x50u
#define UNTFS_ATTR_VOLUME_NAME              0x60u
#define UNTFS_ATTR_VOLUME_INFORMATION       0x70u
#define UNTFS_ATTR_DATA                     0x80u
#define UNTFS_ATTR_INDEX_ROOT               0x90u
#define UNTFS_ATTR_INDEX_ALLOCATION         0xA0u
#define UNTFS_ATTR_BITMAP                   0xB0u
#define UNTFS_ATTR_SYMBOLIC_LINK            0xC0u
#define UNTFS_ATTR_REPARSE_POINT            0xC0u
#define UNTFS_ATTR_EA_INFORMATION           0xD0u
#define UNTFS_ATTR_EA_DATA                  0xE0u
#define UNTFS_ATTR_PROPERTY_SET             0xF0u
#define UNTFS_ATTR_LOGGED_UTILITY_STREAM    0x100u
#define UNTFS_ATTR_FIRST_USER_DEFINED       0x1000u
#define UNTFS_ATTR_END                      0xFFFFFFFFu

/* Attribute form codes and header sizes from ifsutil/inc/untfs2.hxx */
#define UNTFS_RESIDENT_FORM                 0x00u
#define UNTFS_NONRESIDENT_FORM              0x01u
#define UNTFS_SIZE_OF_RESIDENT_HEADER       24u
#define UNTFS_SIZE_OF_NONRESIDENT_HEADER    64u

/* Attribute header validation result codes */
#define UNTFS_ATTR_HDR_INVALID              0u
#define UNTFS_ATTR_HDR_RESIDENT_OK          1u
#define UNTFS_ATTR_HDR_NONRESIDENT_OK       2u
#define UNTFS_ATTR_HDR_END_MARKER           3u

/* FRS header sizes (V0 = 42 bytes before USA, V1 = 48 bytes before USA) */
#define UNTFS_FRS_HEADER_V0_MIN             42u
#define UNTFS_FRS_HEADER_V1_MIN             48u

/* FRS validation flags */
#define UNTFS_FRS_VALID_SIGNATURE           0x01u
#define UNTFS_FRS_VALID_USA                 0x02u
#define UNTFS_FRS_VALID_ATTR_OFFSET         0x04u
#define UNTFS_FRS_VALID_SIZES               0x08u
#define UNTFS_FRS_ALL_VALID                 0x0Fu

/* PACKED_BOOT_SECTOR offsets from ifsutil/inc/untfs2.hxx */
#define UNTFS_BPB_OEM_OFFSET                0x03u
#define UNTFS_BPB_BYTES_PER_SECTOR_OFFSET   0x0Bu
#define UNTFS_BPB_SECS_PER_CLUSTER_OFFSET   0x0Du
#define UNTFS_BPB_RESERVED_SECS_OFFSET      0x0Eu
#define UNTFS_BPB_FATS_OFFSET               0x10u
#define UNTFS_BPB_ROOT_ENTRIES_OFFSET       0x11u
#define UNTFS_BPB_SECTORS_OFFSET            0x13u
#define UNTFS_BPB_SECS_PER_FAT_OFFSET       0x16u
#define UNTFS_BPB_LARGE_SECTORS_OFFSET      0x20u
#define UNTFS_BPB_CHECKSUM_OFFSET           0x50u
#define UNTFS_BOOT_SECTOR_SIZE              512u
#define UNTFS_BOOT_SIG_OFFSET               0x1FEu

#define UNTFS_BUF_CAPACITY                  4096u

static uint8_t g_sector_buf[UNTFS_BUF_CAPACITY];

static uint16_t read_u16_le(uint32_t offset) {
    return (uint16_t)((uint32_t)g_sector_buf[offset] |
                      ((uint32_t)g_sector_buf[offset + 1u] << 8));
}

static uint32_t read_u32_le(uint32_t offset) {
    return (uint32_t)g_sector_buf[offset] |
           ((uint32_t)g_sector_buf[offset + 1u] << 8) |
           ((uint32_t)g_sector_buf[offset + 2u] << 16) |
           ((uint32_t)g_sector_buf[offset + 3u] << 24);
}

static void write_u16_le(uint32_t offset, uint16_t val) {
    g_sector_buf[offset] = (uint8_t)(val & 0xFFu);
    g_sector_buf[offset + 1u] = (uint8_t)((val >> 8) & 0xFFu);
}

static uint32_t quad_align(uint32_t n) {
    return (n + 7u) & ~7u;
}

static uint32_t is_power_of_two(uint32_t n) {
    return (n != 0u) && ((n & (n - 1u)) == 0u);
}

WASM_EXPORT
uint32_t nt51_untfs_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_sector_buf;
}

WASM_EXPORT
uint32_t nt51_untfs_buf_size(void) {
    return UNTFS_BUF_CAPACITY;
}

WASM_EXPORT
void nt51_untfs_buf_clear(void) {
    uint32_t i;
    for (i = 0u; i < UNTFS_BUF_CAPACITY; i++) {
        g_sector_buf[i] = 0u;
    }
}

/*
 * NTFS_SA::QueryDefaultClusterFactor from base/fs/utils/untfs/src/ntfssa.cxx.
 * Uses 32-bit shift logic instead of 64-bit multiplication to avoid __multi3.
 * Thresholds:
 *   > 2 GiB (0x80000000) -> 4096-byte cluster
 *   > 1 GiB (0x40000000) -> 2048-byte cluster
 *   > 512 MiB (0x20000000) -> 1024-byte cluster
 *   otherwise -> 512-byte cluster
 */
WASM_EXPORT
uint32_t nt51_untfs_default_cluster_factor(uint32_t sectors_lo,
                                           uint32_t sectors_hi,
                                           uint32_t sector_size) {
    uint32_t sec_shift = 0u;
    uint32_t tmp;
    uint32_t size_lo;
    uint32_t size_hi;
    uint32_t cluster_size;
    uint32_t factor;

    if (sector_size == 0u || !is_power_of_two(sector_size)) {
        return 0u;
    }

    tmp = sector_size;
    while (tmp > 1u) {
        sec_shift++;
        tmp >>= 1;
    }

    if (sec_shift >= 32u) {
        return 1u;
    }

    if (sec_shift == 0u) {
        size_hi = sectors_hi;
        size_lo = sectors_lo;
    } else {
        size_hi = (sectors_hi << sec_shift) | (sectors_lo >> (32u - sec_shift));
        size_lo = sectors_lo << sec_shift;
    }

    if (size_hi > 0u || size_lo > 0x80000000u) {
        cluster_size = 4096u;
    } else if (size_lo > 0x40000000u) {
        cluster_size = 2048u;
    } else if (size_lo > 0x20000000u) {
        cluster_size = 1024u;
    } else {
        cluster_size = 512u;
    }

    factor = cluster_size / sector_size;
    if (factor == 0u) {
        factor = 1u;
    }
    return factor;
}

/*
 * NTFS_SA::QueryDefaultClustersPerIndexBuffer from base/fs/utils/untfs/src/ntfssa.cxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_default_clusters_per_index_buffer(uint32_t sector_size,
                                                      uint32_t cluster_factor) {
    uint32_t cluster_size;

    if (sector_size == 0u) {
        return 0u;
    }

    cluster_size = cluster_factor ? (sector_size * cluster_factor) : sector_size;
    if (cluster_size == 0u || cluster_size > UNTFS_SMALL_INDEX_BUFFER_SIZE) {
        return 0u;
    }

    return (UNTFS_SMALL_INDEX_BUFFER_SIZE + cluster_size - 1u) / cluster_size;
}

/*
 * Decode signed byte ClustersPerFileRecordSegment or
 * DefaultClustersPerIndexAllocationBuffer from PACKED_BOOT_SECTOR.
 * Positive values multiply cluster_size; negative values mean 2^(-val) bytes.
 */
WASM_EXPORT
uint32_t nt51_untfs_decode_clusters_per_record(uint8_t raw_byte,
                                               uint32_t cluster_size) {
    if (raw_byte == 0u) {
        return 0u;
    }
    if ((raw_byte & 0x80u) != 0u) {
        uint32_t shift = (uint32_t)(256u - (uint32_t)raw_byte);
        if (shift >= 31u) {
            return 0u;
        }
        return 1u << shift;
    }
    return (uint32_t)raw_byte * cluster_size;
}

/*
 * NtfsMaximumAttributeSize macro from base/fs/utils/untfs/inc/untfs.hxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_max_attribute_size(uint32_t frs_size) {
    uint32_t hdr_size = quad_align(UNTFS_FRS_HEADER_V1_MIN);
    uint32_t usa_bytes = quad_align((frs_size / UNTFS_SEQUENCE_NUMBER_STRIDE) * 2u);
    uint32_t end_bytes = quad_align(4u);
    uint32_t overhead = hdr_size + usa_bytes + end_bytes;

    if (frs_size <= overhead) {
        return 0u;
    }
    return frs_size - overhead;
}

/*
 * Mapping pair count-byte helpers from base/fs/utils/untfs/inc/untfs.hxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_mapping_pair_vcn_bytes(uint8_t count_byte) {
    return (uint32_t)(count_byte & 0x0Fu);
}

WASM_EXPORT
uint32_t nt51_untfs_mapping_pair_lcn_bytes(uint8_t count_byte) {
    return (uint32_t)((count_byte >> 4) & 0x0Fu);
}

/*
 * NTFS_SA::PostReadMultiSectorFixup from base/fs/utils/untfs/src/ntfssa.cxx.
 * Validates Update Sequence Array in g_sector_buf[0..buf_size) and restores
 * the trailing 16-bit word of each 512-byte SEQUENCE_NUMBER_STRIDE block.
 * On mismatch within valid_size, stamps 'BAAD' into Signature and returns 3.
 */
WASM_EXPORT
uint32_t nt51_untfs_post_read_fixup(uint32_t buf_size, uint32_t valid_size) {
    uint32_t usa_offset;
    uint32_t usa_size;
    uint32_t expected_usa;
    uint16_t check_val;
    uint32_t i;
    uint32_t ret = UNTFS_USA_CHECK_OK;

    if (buf_size == 0u || buf_size > UNTFS_BUF_CAPACITY) {
        return UNTFS_USA_INVALID_HEADER;
    }
    if ((buf_size % UNTFS_SEQUENCE_NUMBER_STRIDE) != 0u) {
        return UNTFS_USA_INVALID_HEADER;
    }

    usa_offset = (uint32_t)read_u16_le(4u);
    usa_size = (uint32_t)read_u16_le(6u);
    expected_usa = (buf_size / UNTFS_SEQUENCE_NUMBER_STRIDE) + 1u;

    if ((usa_offset & 1u) != 0u ||
        usa_size != expected_usa ||
        usa_offset + usa_size * 2u > buf_size) {
        return UNTFS_USA_INVALID_HEADER;
    }

    check_val = read_u16_le(usa_offset);

    for (i = 1u; i < usa_size; i++) {
        uint32_t tail_off = i * UNTFS_SEQUENCE_NUMBER_STRIDE - 2u;
        uint16_t actual = read_u16_le(tail_off);
        uint16_t saved = read_u16_le(usa_offset + i * 2u);

        if (actual != check_val) {
            if (valid_size > 0u) {
                g_sector_buf[0] = (uint8_t)'B';
                g_sector_buf[1] = (uint8_t)'A';
                g_sector_buf[2] = (uint8_t)'A';
                g_sector_buf[3] = (uint8_t)'D';
                return UNTFS_USA_BAD_CHECK_VALUE;
            }
            ret = UNTFS_USA_MINOR_ERROR;
        }

        write_u16_le(tail_off, saved);

        if (valid_size >= UNTFS_SEQUENCE_NUMBER_STRIDE) {
            valid_size -= UNTFS_SEQUENCE_NUMBER_STRIDE;
        } else {
            valid_size = 0u;
        }
    }

    return ret;
}

/*
 * NTFS_SA::PreWriteMultiSectorFixup from base/fs/utils/untfs/src/ntfssa.cxx.
 * Increments USA[0] (skipping 0 and 0xFFFF), saves each stride's trailing word
 * into USA[i], and writes USA[0] into each trailing word.
 */
WASM_EXPORT
uint32_t nt51_untfs_pre_write_fixup(uint32_t buf_size) {
    uint32_t usa_offset;
    uint32_t usa_size;
    uint32_t expected_usa;
    uint16_t check_val;
    uint32_t i;

    if (buf_size == 0u || buf_size > UNTFS_BUF_CAPACITY) {
        return UNTFS_USA_INVALID_HEADER;
    }
    if ((buf_size % UNTFS_SEQUENCE_NUMBER_STRIDE) != 0u) {
        return UNTFS_USA_INVALID_HEADER;
    }

    usa_offset = (uint32_t)read_u16_le(4u);
    usa_size = (uint32_t)read_u16_le(6u);
    expected_usa = (buf_size / UNTFS_SEQUENCE_NUMBER_STRIDE) + 1u;

    if ((usa_offset & 1u) != 0u ||
        usa_size != expected_usa ||
        usa_offset + usa_size * 2u > buf_size) {
        return UNTFS_USA_INVALID_HEADER;
    }

    check_val = read_u16_le(usa_offset);
    do {
        check_val = (uint16_t)(check_val + 1u);
    } while (check_val == 0u || check_val == 0xFFFFu);
    write_u16_le(usa_offset, check_val);

    for (i = 1u; i < usa_size; i++) {
        uint32_t tail_off = i * UNTFS_SEQUENCE_NUMBER_STRIDE - 2u;
        uint16_t orig = read_u16_le(tail_off);
        write_u16_le(usa_offset + i * 2u, orig);
        write_u16_le(tail_off, check_val);
    }

    return UNTFS_USA_CHECK_OK;
}

/*
 * Validate FILE_RECORD_SEGMENT_HEADER fields in g_sector_buf[0..buf_size).
 * Checks signature ('FILE'), USA offset/count, FirstAttributeOffset, and sizes.
 * Returns bitmask of UNTFS_FRS_VALID_* flags.
 */
WASM_EXPORT
uint32_t nt51_untfs_validate_frs_header(uint32_t buf_size) {
    uint32_t flags = 0u;
    uint32_t usa_offset;
    uint32_t usa_size;
    uint32_t first_attr;
    uint32_t first_free;
    uint32_t bytes_avail;

    if (buf_size < UNTFS_SEQUENCE_NUMBER_STRIDE ||
        buf_size > UNTFS_BUF_CAPACITY ||
        (buf_size % UNTFS_SEQUENCE_NUMBER_STRIDE) != 0u) {
        return 0u;
    }

    if (g_sector_buf[0] == (uint8_t)'F' &&
        g_sector_buf[1] == (uint8_t)'I' &&
        g_sector_buf[2] == (uint8_t)'L' &&
        g_sector_buf[3] == (uint8_t)'E') {
        flags |= UNTFS_FRS_VALID_SIGNATURE;
    }

    usa_offset = (uint32_t)read_u16_le(4u);
    usa_size = (uint32_t)read_u16_le(6u);
    if (usa_offset >= UNTFS_FRS_HEADER_V0_MIN &&
        (usa_offset & 1u) == 0u &&
        usa_size == (buf_size / UNTFS_SEQUENCE_NUMBER_STRIDE) + 1u &&
        usa_offset + usa_size * 2u <= UNTFS_SEQUENCE_NUMBER_STRIDE - 2u) {
        flags |= UNTFS_FRS_VALID_USA;
    }

    first_attr = (uint32_t)read_u16_le(20u);
    if ((first_attr & 7u) == 0u &&
        first_attr >= usa_offset + usa_size * 2u &&
        first_attr + 4u <= buf_size) {
        flags |= UNTFS_FRS_VALID_ATTR_OFFSET;
    }

    first_free = read_u32_le(24u);
    bytes_avail = read_u32_le(28u);
    if (bytes_avail == buf_size &&
        first_free >= first_attr &&
        first_free <= bytes_avail &&
        (first_free & 7u) == 0u) {
        flags |= UNTFS_FRS_VALID_SIZES;
    }

    return flags;
}

/*
 * Attribute type code classifiers based on ifsutil/inc/untfs2.hxx and
 * base/fs/utils/untfs/src/attrdef.cxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_is_valid_attr_type(uint32_t type_code) {
    if (type_code == UNTFS_ATTR_END) {
        return 1u;
    }
    if (type_code >= UNTFS_ATTR_FIRST_USER_DEFINED) {
        return 1u;
    }
    if (type_code == UNTFS_ATTR_LOGGED_UTILITY_STREAM) {
        return 1u;
    }
    if (type_code >= UNTFS_ATTR_STANDARD_INFORMATION &&
        type_code <= UNTFS_ATTR_PROPERTY_SET &&
        (type_code & 0x0Fu) == 0u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t nt51_untfs_attr_must_be_resident(uint32_t type_code) {
    switch (type_code) {
        case UNTFS_ATTR_STANDARD_INFORMATION:
        case UNTFS_ATTR_FILE_NAME:
        case UNTFS_ATTR_VOLUME_VERSION:
        case UNTFS_ATTR_VOLUME_NAME:
        case UNTFS_ATTR_VOLUME_INFORMATION:
        case UNTFS_ATTR_INDEX_ROOT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT
uint32_t nt51_untfs_attr_is_indexable(uint32_t type_code) {
    return (type_code == UNTFS_ATTR_FILE_NAME) ? 1u : 0u;
}

/*
 * Validate an ATTRIBUTE_RECORD_HEADER at g_sector_buf[offset] within max_len.
 * Returns:
 *   0 = invalid
 *   1 = valid resident attribute header
 *   2 = valid nonresident attribute header
 *   3 = $END terminator
 */
WASM_EXPORT
uint32_t nt51_untfs_validate_attr_header(uint32_t offset, uint32_t max_len) {
    uint32_t type_code;
    uint32_t rec_len;
    uint8_t form_code;
    uint8_t name_len;
    uint16_t name_off;

    if (max_len > UNTFS_BUF_CAPACITY || offset > max_len || (offset & 7u) != 0u) {
        return UNTFS_ATTR_HDR_INVALID;
    }
    if (max_len - offset < 4u) {
        return UNTFS_ATTR_HDR_INVALID;
    }

    type_code = read_u32_le(offset);
    if (type_code == UNTFS_ATTR_END) {
        return UNTFS_ATTR_HDR_END_MARKER;
    }
    if (!nt51_untfs_is_valid_attr_type(type_code)) {
        return UNTFS_ATTR_HDR_INVALID;
    }
    if (max_len - offset < UNTFS_SIZE_OF_RESIDENT_HEADER) {
        return UNTFS_ATTR_HDR_INVALID;
    }

    rec_len = read_u32_le(offset + 4u);
    if (rec_len < UNTFS_SIZE_OF_RESIDENT_HEADER ||
        (rec_len & 7u) != 0u ||
        rec_len > max_len - offset) {
        return UNTFS_ATTR_HDR_INVALID;
    }

    form_code = g_sector_buf[offset + 8u];
    name_len = g_sector_buf[offset + 9u];
    name_off = read_u16_le(offset + 10u);

    if (name_len != 0u) {
        uint32_t name_bytes = (uint32_t)name_len * 2u;
        if ((uint32_t)name_off + name_bytes > rec_len) {
            return UNTFS_ATTR_HDR_INVALID;
        }
    }

    if (form_code == UNTFS_RESIDENT_FORM) {
        uint32_t val_len = read_u32_le(offset + 16u);
        uint32_t val_off = (uint32_t)read_u16_le(offset + 20u);
        if (val_off < UNTFS_SIZE_OF_RESIDENT_HEADER ||
            val_off > rec_len ||
            val_len > rec_len - val_off) {
            return UNTFS_ATTR_HDR_INVALID;
        }
        return UNTFS_ATTR_HDR_RESIDENT_OK;
    }

    if (form_code == UNTFS_NONRESIDENT_FORM) {
        uint32_t mp_off;
        uint8_t comp_unit;
        if (rec_len < UNTFS_SIZE_OF_NONRESIDENT_HEADER) {
            return UNTFS_ATTR_HDR_INVALID;
        }
        mp_off = (uint32_t)read_u16_le(offset + 32u);
        comp_unit = g_sector_buf[offset + 34u];
        if (mp_off < UNTFS_SIZE_OF_NONRESIDENT_HEADER || mp_off >= rec_len) {
            return UNTFS_ATTR_HDR_INVALID;
        }
        if (comp_unit != 0u && comp_unit > 8u) {
            return UNTFS_ATTR_HDR_INVALID;
        }
        return UNTFS_ATTR_HDR_NONRESIDENT_OK;
    }

    return UNTFS_ATTR_HDR_INVALID;
}

/*
 * PACKED_BOOT_SECTOR helpers from base/fs/utils/ifsutil/inc/untfs2.hxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_boot_sector_bytes_per_sector(void) {
    return (uint32_t)read_u16_le(UNTFS_BPB_BYTES_PER_SECTOR_OFFSET);
}

WASM_EXPORT
uint32_t nt51_untfs_boot_sector_sectors_per_cluster(void) {
    return (uint32_t)g_sector_buf[UNTFS_BPB_SECS_PER_CLUSTER_OFFSET];
}

WASM_EXPORT
uint32_t nt51_untfs_boot_sector_cluster_size(void) {
    uint32_t bps = nt51_untfs_boot_sector_bytes_per_sector();
    uint32_t spc = nt51_untfs_boot_sector_sectors_per_cluster();
    if (!is_power_of_two(bps) || bps < 512u || bps > 4096u) {
        return 0u;
    }
    if (spc == 0u || !is_power_of_two(spc) || spc > 128u) {
        return 0u;
    }
    return bps * spc;
}

WASM_EXPORT
uint32_t nt51_untfs_boot_sector_checksum(void) {
    uint32_t sum = 0u;
    uint32_t off;
    for (off = 0u; off < UNTFS_BPB_CHECKSUM_OFFSET; off += 4u) {
        sum += read_u32_le(off);
    }
    return sum;
}

WASM_EXPORT
uint32_t nt51_untfs_validate_boot_sector(void) {
    static const char oem[8] = { 'N', 'T', 'F', 'S', ' ', ' ', ' ', ' ' };
    uint32_t i;
    uint32_t bps;
    uint32_t spc;

    for (i = 0u; i < 8u; i++) {
        if (g_sector_buf[UNTFS_BPB_OEM_OFFSET + i] != (uint8_t)oem[i]) {
            return 0u;
        }
    }

    bps = nt51_untfs_boot_sector_bytes_per_sector();
    if (!is_power_of_two(bps) || bps < 512u || bps > 4096u) {
        return 0u;
    }

    spc = nt51_untfs_boot_sector_sectors_per_cluster();
    if (spc == 0u || !is_power_of_two(spc) || spc > 128u) {
        return 0u;
    }

    if (read_u16_le(UNTFS_BPB_RESERVED_SECS_OFFSET) != 0u) {
        return 0u;
    }
    if (g_sector_buf[UNTFS_BPB_FATS_OFFSET] != 0u) {
        return 0u;
    }
    if (read_u16_le(UNTFS_BPB_ROOT_ENTRIES_OFFSET) != 0u) {
        return 0u;
    }
    if (read_u16_le(UNTFS_BPB_SECTORS_OFFSET) != 0u) {
        return 0u;
    }
    if (read_u16_le(UNTFS_BPB_SECS_PER_FAT_OFFSET) != 0u) {
        return 0u;
    }
    if (read_u32_le(UNTFS_BPB_LARGE_SECTORS_OFFSET) != 0u) {
        return 0u;
    }
    if (g_sector_buf[UNTFS_BOOT_SIG_OFFSET] != 0x55u ||
        g_sector_buf[UNTFS_BOOT_SIG_OFFSET + 1u] != 0xAAu) {
        return 0u;
    }

    return 1u;
}

/*
 * NTFS_SA::IsValidLabel rules from base/fs/utils/untfs/src/ntfssa.cxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_is_valid_label_ascii(uint32_t offset, uint32_t len) {
    uint32_t i;
    if (offset > UNTFS_BUF_CAPACITY || len > UNTFS_BUF_CAPACITY - offset) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = g_sector_buf[offset + i];
        if (c < 32u) {
            return 0u;
        }
        switch (c) {
            case '*':
            case '?':
            case '/':
            case '\\':
            case '|':
            case '<':
            case '>':
            case '"':
                return 0u;
            default:
                break;
        }
    }
    return 1u;
}

/*
 * NTFS_SA::IsDosName rules from base/fs/utils/untfs/src/ntfssa.cxx.
 */
WASM_EXPORT
uint32_t nt51_untfs_is_dos_name_ascii(uint32_t offset, uint32_t len) {
    uint32_t i;
    uint32_t name_len = len;
    uint32_t ext_len = 0u;
    uint32_t dot_yet = 0u;

    if (offset > UNTFS_BUF_CAPACITY || len > UNTFS_BUF_CAPACITY - offset) {
        return 0u;
    }
    if (len > 12u) {
        return 0u;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = g_sector_buf[offset + i];
        if (c < 32u) {
            return 0u;
        }
        switch (c) {
            case '*':
            case '?':
            case '/':
            case '\\':
            case '|':
            case ',':
            case ';':
            case ':':
            case '+':
            case '=':
            case '<':
            case '>':
            case '[':
            case ']':
            case '"':
                return 0u;
            case '.':
                if (dot_yet) {
                    return 0u;
                }
                dot_yet = 1u;
                name_len = i;
                ext_len = len - i - 1u;
                break;
            default:
                break;
        }
    }

    if (name_len == 0u) {
        return (dot_yet && len == 1u) ? 1u : 0u;
    }
    if (name_len > 8u || g_sector_buf[offset + name_len - 1u] == ' ') {
        return 0u;
    }
    if (ext_len == 0u) {
        return dot_yet ? 0u : 1u;
    }
    if (ext_len > 3u || g_sector_buf[offset + name_len + ext_len] == ' ') {
        return 0u;
    }

    return 1u;
}
