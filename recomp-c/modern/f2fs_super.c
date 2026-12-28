/*
 * Standalone freestanding wasm32 Linux F2FS superblock, checkpoint, and
 * CRC-32 codec.
 *
 * Implements:
 *   1. F2FS CRC-32 (reflected polynomial 0xEDB88320, init 0xF2F52010, no final
 *      XOR) compute and verify helpers.
 *   2. f2fs_super_block (little-endian, offset 1024 inside block 0, size 3072):
 *      magic 0xF2F52010, version, sector/block/segment geometry, checksum_offset,
 *      block_count (lo/hi), section/segment counts, metadata block addresses,
 *      root/node/meta inodes, 16-byte UUID, feature flags, and CRC verification.
 *   3. f2fs_checkpoint (little-endian, 4096 bytes): checkpoint_ver (lo/hi),
 *      user/valid block counts (lo/hi), reserved/overprov/free segment counts,
 *      ckpt_flags, checksum_offset, pack/node/inode counts, and CRC-32 check.
 *   4. Active checkpoint selector comparing cp1 vs cp2 by valid CRC and higher
 *      64-bit checkpoint_ver.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - Exported scalar parameters use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define F2FS_MODULE_VERSION             0x00010000u

/* ---- Status / error codes ---- */

#define F2FS_OK                         0
#define F2FS_ERR_NULL                   (-1)
#define F2FS_ERR_SIZE                   (-2)
#define F2FS_ERR_MAGIC                  (-3)
#define F2FS_ERR_CSUM                   (-4)
#define F2FS_ERR_BOUNDS                 (-5)
#define F2FS_ERR_FORMAT                 (-6)
#define F2FS_ERR_NO_VALID_CP            (-7)

/* ---- On-disk constants ---- */

#define F2FS_SUPER_MAGIC                0xF2F52010u
#define F2FS_SUPER_OFFSET               1024u
#define F2FS_SUPER_SIZE                 3072u
#define F2FS_BLKSIZE                    4096u
#define F2FS_CP_SIZE                    4096u
#define F2FS_UUID_SIZE                  16u
#define F2FS_CRC_POLY                   0xEDB88320u
#define F2FS_CRC_INIT                   F2FS_SUPER_MAGIC

/* f2fs_super_block relative offsets (little-endian) */
#define SB_OFF_MAGIC                    0x000u
#define SB_OFF_MAJOR_VER                0x004u
#define SB_OFF_MINOR_VER                0x006u
#define SB_OFF_LOG_SECTORSIZE           0x008u
#define SB_OFF_LOG_SECTORS_PER_BLOCK    0x00Cu
#define SB_OFF_LOG_BLOCKSIZE            0x010u
#define SB_OFF_LOG_BLOCKS_PER_SEG       0x014u
#define SB_OFF_SEGS_PER_SEC             0x018u
#define SB_OFF_SECS_PER_ZONE            0x01Cu
#define SB_OFF_CHECKSUM_OFFSET          0x020u
#define SB_OFF_BLOCK_COUNT              0x024u
#define SB_OFF_SECTION_COUNT            0x02Cu
#define SB_OFF_SEGMENT_COUNT            0x030u
#define SB_OFF_SEGMENT_COUNT_CKPT       0x034u
#define SB_OFF_SEGMENT_COUNT_SIT        0x038u
#define SB_OFF_SEGMENT_COUNT_NAT        0x03Cu
#define SB_OFF_SEGMENT_COUNT_SSA        0x040u
#define SB_OFF_SEGMENT_COUNT_MAIN       0x044u
#define SB_OFF_SEGMENT0_BLKADDR         0x048u
#define SB_OFF_CP_BLKADDR               0x04Cu
#define SB_OFF_SIT_BLKADDR              0x050u
#define SB_OFF_NAT_BLKADDR              0x054u
#define SB_OFF_SSA_BLKADDR              0x058u
#define SB_OFF_MAIN_BLKADDR             0x05Cu
#define SB_OFF_ROOT_INO                 0x060u
#define SB_OFF_NODE_INO                 0x064u
#define SB_OFF_META_INO                 0x068u
#define SB_OFF_UUID                     0x06Cu
#define SB_OFF_FEATURE                  0x884u
#define SB_OFF_CRC                      0xBFCu
#define SB_MIN_SIZE                     (SB_OFF_FEATURE + 4u)

/* F2FS feature flags */
#define F2FS_FEATURE_ENCRYPT            0x0001u
#define F2FS_FEATURE_BLKZONED           0x0002u
#define F2FS_FEATURE_ATOMIC_WRITE       0x0004u
#define F2FS_FEATURE_EXTRA_ATTR         0x0008u
#define F2FS_FEATURE_PRJQUOTA           0x0010u
#define F2FS_FEATURE_INODE_CHKSUM       0x0020u
#define F2FS_FEATURE_FLEX_INLINE_XATTR  0x0040u
#define F2FS_FEATURE_QUOTA_INO          0x0080u
#define F2FS_FEATURE_INODE_CRTIME       0x0100u
#define F2FS_FEATURE_LOST_FOUND         0x0200u
#define F2FS_FEATURE_VERITY             0x0400u
#define F2FS_FEATURE_SB_CHKSUM          0x0800u
#define F2FS_FEATURE_CASEFOLD           0x1000u
#define F2FS_FEATURE_COMPRESSION        0x2000u
#define F2FS_FEATURE_RO                 0x4000u

/* f2fs_checkpoint offsets (little-endian, 4096 bytes) */
#define CP_OFF_VER                      0x000u
#define CP_OFF_USER_BLOCK_COUNT         0x008u
#define CP_OFF_VALID_BLOCK_COUNT        0x010u
#define CP_OFF_RSVD_SEGMENT_COUNT       0x018u
#define CP_OFF_OVERPROV_SEGMENT_COUNT   0x01Cu
#define CP_OFF_FREE_SEGMENT_COUNT       0x020u
#define CP_OFF_CKPT_FLAGS               0x084u
#define CP_OFF_PACK_TOTAL_BLOCK_COUNT   0x088u
#define CP_OFF_PACK_START_SUM           0x08Cu
#define CP_OFF_VALID_NODE_COUNT         0x090u
#define CP_OFF_VALID_INODE_COUNT        0x094u
#define CP_OFF_NEXT_FREE_NID            0x098u
#define CP_OFF_SIT_VER_BITMAP_SIZE      0x09Cu
#define CP_OFF_NAT_VER_BITMAP_SIZE      0x0A0u
#define CP_OFF_CHECKSUM_OFFSET          0x0A4u
#define CP_OFF_ELAPSED_TIME             0x0A8u
#define CP_MIN_CHECKSUM_OFFSET          0x0B8u
#define CP_DEFAULT_CHECKSUM_OFFSET      0xFFCu

/* F2FS checkpoint flags */
#define CP_UMOUNT_FLAG                  0x00000001u
#define CP_ORPHAN_PRESENT_FLAG          0x00000002u
#define CP_COMPACT_SUM_FLAG             0x00000004u
#define CP_ERROR_FLAG                   0x00000008u
#define CP_FSCK_FLAG                    0x00000010u
#define CP_FASTBOOT_FLAG                0x00000020u
#define CP_CRC_RECOVERY_FLAG            0x00000040u
#define CP_NAT_BITS_FLAG                0x00000080u
#define CP_TRIMMED_FLAG                 0x00000100u
#define CP_NOCRC_RECOVERY_FLAG          0x00000200u
#define CP_LARGE_NAT_BITMAP_FLAG        0x00000400u
#define CP_QUOTA_NEED_FSCK_FLAG         0x00000800u

/* ---- Parsed state structs (static, no stack blowup) ---- */

typedef struct {
    uint32_t valid;
    uint32_t magic;
    uint32_t major_ver;
    uint32_t minor_ver;
    uint32_t log_sectorsize;
    uint32_t log_sectors_per_block;
    uint32_t log_blocksize;
    uint32_t log_blocks_per_seg;
    uint32_t segs_per_sec;
    uint32_t secs_per_zone;
    uint32_t checksum_offset;
    uint32_t block_count_lo;
    uint32_t block_count_hi;
    uint32_t section_count;
    uint32_t segment_count;
    uint32_t segment_count_ckpt;
    uint32_t segment_count_sit;
    uint32_t segment_count_nat;
    uint32_t segment_count_ssa;
    uint32_t segment_count_main;
    uint32_t segment0_blkaddr;
    uint32_t cp_blkaddr;
    uint32_t sit_blkaddr;
    uint32_t nat_blkaddr;
    uint32_t ssa_blkaddr;
    uint32_t main_blkaddr;
    uint32_t root_ino;
    uint32_t node_ino;
    uint32_t meta_ino;
    uint8_t  uuid[F2FS_UUID_SIZE];
    uint32_t feature;
    uint32_t crc_stored;
    uint32_t crc_computed;
    uint32_t crc_valid;
} f2fs_sb_info_t;

typedef struct {
    uint32_t valid;
    uint32_t ver_lo;
    uint32_t ver_hi;
    uint32_t user_block_count_lo;
    uint32_t user_block_count_hi;
    uint32_t valid_block_count_lo;
    uint32_t valid_block_count_hi;
    uint32_t rsvd_segment_count;
    uint32_t overprov_segment_count;
    uint32_t free_segment_count;
    uint32_t ckpt_flags;
    uint32_t pack_total_block_count;
    uint32_t pack_start_sum;
    uint32_t valid_node_count;
    uint32_t valid_inode_count;
    uint32_t next_free_nid;
    uint32_t sit_ver_bitmap_bytesize;
    uint32_t nat_ver_bitmap_bytesize;
    uint32_t checksum_offset;
    uint32_t crc_stored;
    uint32_t crc_computed;
    uint32_t crc_valid;
} f2fs_cp_info_t;

static uint8_t        g_scratch1[F2FS_BLKSIZE];
static uint8_t        g_scratch2[F2FS_BLKSIZE];
static f2fs_sb_info_t g_sb;
static f2fs_cp_info_t g_cp;
static f2fs_cp_info_t g_cp_tmp1;
static f2fs_cp_info_t g_cp_tmp2;

static uint32_t       g_crc_table[256];
static uint32_t       g_crc_table_ready = 0u;

/* ---- Low-level freestanding helpers ---- */

INTERNAL void f2fs_zero_bytes(void *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void f2fs_copy_bytes(void *dst, const void *src, uint32_t len) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const volatile uint8_t *s = (const volatile uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint16_t f2fs_rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t f2fs_rd_le32(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void f2fs_init_crc_table(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc_table_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = F2FS_CRC_POLY ^ (c >> 1);
            } else {
                c = c >> 1;
            }
        }
        g_crc_table[i] = c;
    }
    g_crc_table_ready = 1u;
}

/* ---- CRC-32 exports ---- */

WASM_EXPORT uint32_t f2fs_module_version(void) {
    return F2FS_MODULE_VERSION;
}

WASM_EXPORT uint8_t *f2fs_get_scratch_ptr(void) {
    return g_scratch1;
}

WASM_EXPORT uint8_t *f2fs_get_scratch2_ptr(void) {
    return g_scratch2;
}

WASM_EXPORT uint32_t f2fs_get_scratch_size(void) {
    return F2FS_BLKSIZE;
}

WASM_EXPORT uint32_t f2fs_crc32_raw(uint32_t init, const uint8_t *data, uint32_t len) {
    uint32_t crc = init;
    uint32_t i;
    if (data == NULL && len != 0u) {
        return 0u;
    }
    f2fs_init_crc_table();
    for (i = 0u; i < len; i++) {
        uint32_t idx = (crc ^ (uint32_t)data[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc_table[idx];
    }
    /* F2FS uses no final XOR. */
    return crc;
}

WASM_EXPORT uint32_t f2fs_crc32(const uint8_t *data, uint32_t len) {
    return f2fs_crc32_raw(F2FS_CRC_INIT, data, len);
}

WASM_EXPORT uint32_t f2fs_crc32_verify(const uint8_t *data, uint32_t len, uint32_t expected) {
    if (data == NULL) {
        return 0u;
    }
    return (f2fs_crc32(data, len) == expected) ? 1u : 0u;
}

/* ---- Superblock parser and verifier ---- */

INTERNAL int32_t f2fs_sb_parse_internal(const uint8_t *buf, uint32_t len, uint32_t sb_offset) {
    const uint8_t *sb;
    uint32_t avail;
    uint32_t magic;
    uint32_t csum_off;

    if (buf == NULL) {
        return F2FS_ERR_NULL;
    }
    if (sb_offset > len) {
        return F2FS_ERR_BOUNDS;
    }
    avail = len - sb_offset;
    if (avail < SB_MIN_SIZE) {
        return F2FS_ERR_SIZE;
    }

    sb = buf + sb_offset;
    magic = f2fs_rd_le32(sb + SB_OFF_MAGIC);
    if (magic != F2FS_SUPER_MAGIC) {
        return F2FS_ERR_MAGIC;
    }

    f2fs_zero_bytes(&g_sb, (uint32_t)sizeof(g_sb));

    g_sb.magic                 = magic;
    g_sb.major_ver             = (uint32_t)f2fs_rd_le16(sb + SB_OFF_MAJOR_VER);
    g_sb.minor_ver             = (uint32_t)f2fs_rd_le16(sb + SB_OFF_MINOR_VER);
    g_sb.log_sectorsize        = f2fs_rd_le32(sb + SB_OFF_LOG_SECTORSIZE);
    g_sb.log_sectors_per_block = f2fs_rd_le32(sb + SB_OFF_LOG_SECTORS_PER_BLOCK);
    g_sb.log_blocksize         = f2fs_rd_le32(sb + SB_OFF_LOG_BLOCKSIZE);
    g_sb.log_blocks_per_seg    = f2fs_rd_le32(sb + SB_OFF_LOG_BLOCKS_PER_SEG);
    g_sb.segs_per_sec          = f2fs_rd_le32(sb + SB_OFF_SEGS_PER_SEC);
    g_sb.secs_per_zone         = f2fs_rd_le32(sb + SB_OFF_SECS_PER_ZONE);
    g_sb.checksum_offset       = f2fs_rd_le32(sb + SB_OFF_CHECKSUM_OFFSET);
    g_sb.block_count_lo        = f2fs_rd_le32(sb + SB_OFF_BLOCK_COUNT);
    g_sb.block_count_hi        = f2fs_rd_le32(sb + SB_OFF_BLOCK_COUNT + 4u);
    g_sb.section_count         = f2fs_rd_le32(sb + SB_OFF_SECTION_COUNT);
    g_sb.segment_count         = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT);
    g_sb.segment_count_ckpt    = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT_CKPT);
    g_sb.segment_count_sit     = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT_SIT);
    g_sb.segment_count_nat     = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT_NAT);
    g_sb.segment_count_ssa     = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT_SSA);
    g_sb.segment_count_main    = f2fs_rd_le32(sb + SB_OFF_SEGMENT_COUNT_MAIN);
    g_sb.segment0_blkaddr      = f2fs_rd_le32(sb + SB_OFF_SEGMENT0_BLKADDR);
    g_sb.cp_blkaddr            = f2fs_rd_le32(sb + SB_OFF_CP_BLKADDR);
    g_sb.sit_blkaddr           = f2fs_rd_le32(sb + SB_OFF_SIT_BLKADDR);
    g_sb.nat_blkaddr           = f2fs_rd_le32(sb + SB_OFF_NAT_BLKADDR);
    g_sb.ssa_blkaddr           = f2fs_rd_le32(sb + SB_OFF_SSA_BLKADDR);
    g_sb.main_blkaddr          = f2fs_rd_le32(sb + SB_OFF_MAIN_BLKADDR);
    g_sb.root_ino              = f2fs_rd_le32(sb + SB_OFF_ROOT_INO);
    g_sb.node_ino              = f2fs_rd_le32(sb + SB_OFF_NODE_INO);
    g_sb.meta_ino              = f2fs_rd_le32(sb + SB_OFF_META_INO);
    f2fs_copy_bytes(g_sb.uuid, sb + SB_OFF_UUID, F2FS_UUID_SIZE);
    g_sb.feature               = f2fs_rd_le32(sb + SB_OFF_FEATURE);

    csum_off = g_sb.checksum_offset;
    if (csum_off == 0u && avail >= F2FS_SUPER_SIZE) {
        csum_off = SB_OFF_CRC;
    }
    if (csum_off >= SB_MIN_SIZE && csum_off <= (F2FS_SUPER_SIZE - 4u) && csum_off + 4u <= avail) {
        g_sb.crc_stored   = f2fs_rd_le32(sb + csum_off);
        g_sb.crc_computed = f2fs_crc32(sb, csum_off);
        g_sb.crc_valid    = (g_sb.crc_stored == g_sb.crc_computed) ? 1u : 0u;
    } else {
        g_sb.crc_stored   = 0u;
        g_sb.crc_computed = 0u;
        g_sb.crc_valid    = 0u;
    }

    g_sb.valid = 1u;
    return F2FS_OK;
}

WASM_EXPORT int32_t f2fs_sb_parse_at(const uint8_t *buf, uint32_t len, uint32_t sb_offset) {
    return f2fs_sb_parse_internal(buf, len, sb_offset);
}

WASM_EXPORT int32_t f2fs_sb_parse(const uint8_t *buf, uint32_t len) {
    if (buf == NULL) {
        return F2FS_ERR_NULL;
    }
    if (len >= F2FS_SUPER_OFFSET + 4u && f2fs_rd_le32(buf + F2FS_SUPER_OFFSET) == F2FS_SUPER_MAGIC) {
        return f2fs_sb_parse_internal(buf, len, F2FS_SUPER_OFFSET);
    }
    return f2fs_sb_parse_internal(buf, len, 0u);
}

WASM_EXPORT int32_t f2fs_sb_verify_crc(const uint8_t *buf, uint32_t len, uint32_t sb_offset) {
    const uint8_t *sb;
    uint32_t avail;
    uint32_t csum_off;
    uint32_t stored;
    uint32_t computed;

    if (buf == NULL) {
        return F2FS_ERR_NULL;
    }
    if (sb_offset > len) {
        return F2FS_ERR_BOUNDS;
    }
    avail = len - sb_offset;
    if (avail < F2FS_SUPER_SIZE) {
        return F2FS_ERR_SIZE;
    }
    sb = buf + sb_offset;
    if (f2fs_rd_le32(sb + SB_OFF_MAGIC) != F2FS_SUPER_MAGIC) {
        return F2FS_ERR_MAGIC;
    }
    csum_off = f2fs_rd_le32(sb + SB_OFF_CHECKSUM_OFFSET);
    if (csum_off == 0u) {
        csum_off = SB_OFF_CRC;
    }
    if (csum_off < SB_MIN_SIZE || csum_off > (F2FS_SUPER_SIZE - 4u) || csum_off + 4u > avail) {
        return F2FS_ERR_FORMAT;
    }
    stored   = f2fs_rd_le32(sb + csum_off);
    computed = f2fs_crc32(sb, csum_off);
    return (stored == computed) ? 1 : 0;
}

/* Superblock field getters */
WASM_EXPORT uint32_t f2fs_sb_get_magic(void)                 { return g_sb.magic; }
WASM_EXPORT uint32_t f2fs_sb_get_major_ver(void)             { return g_sb.major_ver; }
WASM_EXPORT uint32_t f2fs_sb_get_minor_ver(void)             { return g_sb.minor_ver; }
WASM_EXPORT uint32_t f2fs_sb_get_log_sectorsize(void)        { return g_sb.log_sectorsize; }
WASM_EXPORT uint32_t f2fs_sb_get_log_sectors_per_block(void) { return g_sb.log_sectors_per_block; }
WASM_EXPORT uint32_t f2fs_sb_get_log_blocksize(void)         { return g_sb.log_blocksize; }
WASM_EXPORT uint32_t f2fs_sb_get_log_blocks_per_seg(void)    { return g_sb.log_blocks_per_seg; }
WASM_EXPORT uint32_t f2fs_sb_get_segs_per_sec(void)          { return g_sb.segs_per_sec; }
WASM_EXPORT uint32_t f2fs_sb_get_secs_per_zone(void)         { return g_sb.secs_per_zone; }
WASM_EXPORT uint32_t f2fs_sb_get_checksum_offset(void)       { return g_sb.checksum_offset; }
WASM_EXPORT uint32_t f2fs_sb_get_block_count_lo(void)        { return g_sb.block_count_lo; }
WASM_EXPORT uint32_t f2fs_sb_get_block_count_hi(void)        { return g_sb.block_count_hi; }
WASM_EXPORT uint32_t f2fs_sb_get_section_count(void)         { return g_sb.section_count; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count(void)         { return g_sb.segment_count; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count_ckpt(void)    { return g_sb.segment_count_ckpt; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count_sit(void)     { return g_sb.segment_count_sit; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count_nat(void)     { return g_sb.segment_count_nat; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count_ssa(void)     { return g_sb.segment_count_ssa; }
WASM_EXPORT uint32_t f2fs_sb_get_segment_count_main(void)    { return g_sb.segment_count_main; }
WASM_EXPORT uint32_t f2fs_sb_get_segment0_blkaddr(void)      { return g_sb.segment0_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_cp_blkaddr(void)            { return g_sb.cp_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_sit_blkaddr(void)           { return g_sb.sit_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_nat_blkaddr(void)           { return g_sb.nat_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_ssa_blkaddr(void)           { return g_sb.ssa_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_main_blkaddr(void)          { return g_sb.main_blkaddr; }
WASM_EXPORT uint32_t f2fs_sb_get_root_ino(void)              { return g_sb.root_ino; }
WASM_EXPORT uint32_t f2fs_sb_get_node_ino(void)              { return g_sb.node_ino; }
WASM_EXPORT uint32_t f2fs_sb_get_meta_ino(void)              { return g_sb.meta_ino; }
WASM_EXPORT uint32_t f2fs_sb_get_feature(void)               { return g_sb.feature; }
WASM_EXPORT uint32_t f2fs_sb_get_crc_stored(void)            { return g_sb.crc_stored; }
WASM_EXPORT uint32_t f2fs_sb_get_crc_computed(void)          { return g_sb.crc_computed; }
WASM_EXPORT uint32_t f2fs_sb_get_crc_valid(void)             { return g_sb.crc_valid; }

WASM_EXPORT uint32_t f2fs_sb_has_feature(uint32_t mask) {
    return ((g_sb.feature & mask) == mask) ? 1u : 0u;
}

WASM_EXPORT uint32_t f2fs_sb_get_uuid_byte(uint8_t index) {
    if ((uint32_t)index >= F2FS_UUID_SIZE) {
        return 0u;
    }
    return (uint32_t)g_sb.uuid[index];
}

WASM_EXPORT int32_t f2fs_sb_copy_uuid(uint8_t *out_ptr) {
    if (out_ptr == NULL) {
        return F2FS_ERR_NULL;
    }
    f2fs_copy_bytes(out_ptr, g_sb.uuid, F2FS_UUID_SIZE);
    return F2FS_OK;
}

WASM_EXPORT uint32_t f2fs_sb_get_sector_size(void) {
    if (g_sb.log_sectorsize >= 32u) {
        return 0u;
    }
    return 1u << g_sb.log_sectorsize;
}

WASM_EXPORT uint32_t f2fs_sb_get_block_size(void) {
    if (g_sb.log_blocksize >= 32u) {
        return 0u;
    }
    return 1u << g_sb.log_blocksize;
}

WASM_EXPORT uint32_t f2fs_sb_get_blocks_per_seg(void) {
    if (g_sb.log_blocks_per_seg >= 32u) {
        return 0u;
    }
    return 1u << g_sb.log_blocks_per_seg;
}

/* ---- Checkpoint parser, verifier, and active selector ---- */

INTERNAL int32_t f2fs_cp_parse_into(f2fs_cp_info_t *out, const uint8_t *cp, uint32_t len) {
    uint32_t csum_off;

    if (out == NULL || cp == NULL) {
        return F2FS_ERR_NULL;
    }
    if (len < F2FS_CP_SIZE) {
        return F2FS_ERR_SIZE;
    }

    f2fs_zero_bytes(out, (uint32_t)sizeof(*out));

    out->ver_lo                  = f2fs_rd_le32(cp + CP_OFF_VER);
    out->ver_hi                  = f2fs_rd_le32(cp + CP_OFF_VER + 4u);
    out->user_block_count_lo     = f2fs_rd_le32(cp + CP_OFF_USER_BLOCK_COUNT);
    out->user_block_count_hi     = f2fs_rd_le32(cp + CP_OFF_USER_BLOCK_COUNT + 4u);
    out->valid_block_count_lo    = f2fs_rd_le32(cp + CP_OFF_VALID_BLOCK_COUNT);
    out->valid_block_count_hi    = f2fs_rd_le32(cp + CP_OFF_VALID_BLOCK_COUNT + 4u);
    out->rsvd_segment_count      = f2fs_rd_le32(cp + CP_OFF_RSVD_SEGMENT_COUNT);
    out->overprov_segment_count  = f2fs_rd_le32(cp + CP_OFF_OVERPROV_SEGMENT_COUNT);
    out->free_segment_count      = f2fs_rd_le32(cp + CP_OFF_FREE_SEGMENT_COUNT);
    out->ckpt_flags              = f2fs_rd_le32(cp + CP_OFF_CKPT_FLAGS);
    out->pack_total_block_count  = f2fs_rd_le32(cp + CP_OFF_PACK_TOTAL_BLOCK_COUNT);
    out->pack_start_sum          = f2fs_rd_le32(cp + CP_OFF_PACK_START_SUM);
    out->valid_node_count        = f2fs_rd_le32(cp + CP_OFF_VALID_NODE_COUNT);
    out->valid_inode_count       = f2fs_rd_le32(cp + CP_OFF_VALID_INODE_COUNT);
    out->next_free_nid           = f2fs_rd_le32(cp + CP_OFF_NEXT_FREE_NID);
    out->sit_ver_bitmap_bytesize = f2fs_rd_le32(cp + CP_OFF_SIT_VER_BITMAP_SIZE);
    out->nat_ver_bitmap_bytesize = f2fs_rd_le32(cp + CP_OFF_NAT_VER_BITMAP_SIZE);
    out->checksum_offset         = f2fs_rd_le32(cp + CP_OFF_CHECKSUM_OFFSET);

    csum_off = out->checksum_offset;
    if (csum_off == 0u) {
        csum_off = CP_DEFAULT_CHECKSUM_OFFSET;
    }
    if (csum_off < CP_MIN_CHECKSUM_OFFSET || csum_off > (F2FS_CP_SIZE - 4u)) {
        return F2FS_ERR_FORMAT;
    }

    out->crc_stored   = f2fs_rd_le32(cp + csum_off);
    out->crc_computed = f2fs_crc32(cp, csum_off);
    out->crc_valid    = (out->crc_stored == out->crc_computed) ? 1u : 0u;
    out->valid        = 1u;
    return F2FS_OK;
}

WASM_EXPORT int32_t f2fs_cp_parse(const uint8_t *cp, uint32_t len) {
    return f2fs_cp_parse_into(&g_cp, cp, len);
}

WASM_EXPORT int32_t f2fs_cp_verify_crc(const uint8_t *cp, uint32_t len) {
    uint32_t csum_off;
    uint32_t stored;
    uint32_t computed;

    if (cp == NULL) {
        return F2FS_ERR_NULL;
    }
    if (len < F2FS_CP_SIZE) {
        return F2FS_ERR_SIZE;
    }
    csum_off = f2fs_rd_le32(cp + CP_OFF_CHECKSUM_OFFSET);
    if (csum_off == 0u) {
        csum_off = CP_DEFAULT_CHECKSUM_OFFSET;
    }
    if (csum_off < CP_MIN_CHECKSUM_OFFSET || csum_off > (F2FS_CP_SIZE - 4u)) {
        return F2FS_ERR_FORMAT;
    }
    stored   = f2fs_rd_le32(cp + csum_off);
    computed = f2fs_crc32(cp, csum_off);
    return (stored == computed) ? 1 : 0;
}

/* Returns 1 if cp1 is active, 2 if cp2 is active, or F2FS_ERR_NO_VALID_CP. */
WASM_EXPORT int32_t f2fs_cp_select_active(const uint8_t *cp1, uint32_t len1,
                                          const uint8_t *cp2, uint32_t len2) {
    int32_t rc1 = f2fs_cp_parse_into(&g_cp_tmp1, cp1, len1);
    int32_t rc2 = f2fs_cp_parse_into(&g_cp_tmp2, cp2, len2);
    uint32_t ok1 = (rc1 == F2FS_OK && g_cp_tmp1.crc_valid == 1u) ? 1u : 0u;
    uint32_t ok2 = (rc2 == F2FS_OK && g_cp_tmp2.crc_valid == 1u) ? 1u : 0u;
    uint32_t pick = 0u;

    if (ok1 == 1u && ok2 == 1u) {
        if (g_cp_tmp2.ver_hi > g_cp_tmp1.ver_hi) {
            pick = 2u;
        } else if (g_cp_tmp2.ver_hi == g_cp_tmp1.ver_hi && g_cp_tmp2.ver_lo > g_cp_tmp1.ver_lo) {
            pick = 2u;
        } else {
            pick = 1u;
        }
    } else if (ok1 == 1u) {
        pick = 1u;
    } else if (ok2 == 1u) {
        pick = 2u;
    } else {
        return F2FS_ERR_NO_VALID_CP;
    }

    if (pick == 1u) {
        f2fs_copy_bytes(&g_cp, &g_cp_tmp1, (uint32_t)sizeof(g_cp));
    } else {
        f2fs_copy_bytes(&g_cp, &g_cp_tmp2, (uint32_t)sizeof(g_cp));
    }
    return (int32_t)pick;
}

/* Checkpoint field getters */
WASM_EXPORT uint32_t f2fs_cp_get_ver_lo(void)                 { return g_cp.ver_lo; }
WASM_EXPORT uint32_t f2fs_cp_get_ver_hi(void)                 { return g_cp.ver_hi; }
WASM_EXPORT uint32_t f2fs_cp_get_user_block_count_lo(void)    { return g_cp.user_block_count_lo; }
WASM_EXPORT uint32_t f2fs_cp_get_user_block_count_hi(void)    { return g_cp.user_block_count_hi; }
WASM_EXPORT uint32_t f2fs_cp_get_valid_block_count_lo(void)   { return g_cp.valid_block_count_lo; }
WASM_EXPORT uint32_t f2fs_cp_get_valid_block_count_hi(void)   { return g_cp.valid_block_count_hi; }
WASM_EXPORT uint32_t f2fs_cp_get_rsvd_segment_count(void)     { return g_cp.rsvd_segment_count; }
WASM_EXPORT uint32_t f2fs_cp_get_overprov_segment_count(void) { return g_cp.overprov_segment_count; }
WASM_EXPORT uint32_t f2fs_cp_get_free_segment_count(void)     { return g_cp.free_segment_count; }
WASM_EXPORT uint32_t f2fs_cp_get_ckpt_flags(void)             { return g_cp.ckpt_flags; }
WASM_EXPORT uint32_t f2fs_cp_get_pack_total_block_count(void) { return g_cp.pack_total_block_count; }
WASM_EXPORT uint32_t f2fs_cp_get_pack_start_sum(void)         { return g_cp.pack_start_sum; }
WASM_EXPORT uint32_t f2fs_cp_get_valid_node_count(void)       { return g_cp.valid_node_count; }
WASM_EXPORT uint32_t f2fs_cp_get_valid_inode_count(void)      { return g_cp.valid_inode_count; }
WASM_EXPORT uint32_t f2fs_cp_get_next_free_nid(void)          { return g_cp.next_free_nid; }
WASM_EXPORT uint32_t f2fs_cp_get_checksum_offset(void)        { return g_cp.checksum_offset; }
WASM_EXPORT uint32_t f2fs_cp_get_crc_stored(void)             { return g_cp.crc_stored; }
WASM_EXPORT uint32_t f2fs_cp_get_crc_computed(void)           { return g_cp.crc_computed; }
WASM_EXPORT uint32_t f2fs_cp_get_crc_valid(void)              { return g_cp.crc_valid; }

WASM_EXPORT uint32_t f2fs_cp_has_flag(uint32_t mask) {
    return ((g_cp.ckpt_flags & mask) == mask) ? 1u : 0u;
}
