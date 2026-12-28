/*
 * Standalone freestanding wasm32 Linux ext2/ext3/ext4 metadata parser and
 * CRC-32C verifier (backing WSL/Linux disk image inspection).
 *
 * On-disk structures implemented (little-endian, Linux fs/ext4/ext4.h):
 * - Castagnoli CRC-32C (reflected polynomial 0x82F63B78):
 *     * Standard RFC 3720 CRC-32C (init ~0, final ^ ~0)
 *     * Raw Linux/e2fsprogs ext2fs_crc32c_le (no init/final invert)
 *     * Metadata checksum helpers for superblock, group desc, and inode
 * - ext4_super_block (1024 bytes at byte offset 1024):
 *     * Magic 0xEF53, block size 1024 << s_log_block_size
 *     * 64-bit block counts, inode count, block group count
 *     * compat / incompat / ro_compat feature flags
 *     * 16-byte UUID, 16-byte volume name, 64-byte last mounted path
 *     * s_checksum_seed and s_checksum (offset 0x3FC) verification
 * - ext4_group_desc (32-byte and 64-byte descriptors)
 * - ext4_inode (128-byte and 256-byte+ inodes):
 *     * mode, file type, 32-bit uid/gid, 64-bit size, links, blocks
 *     * atime/ctime/mtime/dtime/crtime timestamps, flags (EXT4_EXTENTS_FL)
 *     * inline i_block[60] access and checksum verification
 * - ext4 extent tree:
 *     * ext4_extent_header (magic 0xF30A, entries, max, depth, generation)
 *     * Leaf ext4_extent entries (logical block, len, unwritten flag, 48-bit phys)
 *     * Internal ext4_extent_idx entries (logical block, 48-bit child block)
 * - ext4_dir_entry_2 block walker (handles unused entries and 0xDE csum tail)
 *
 * Build constraints:
 * - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 * - No signed char ABI parameters (BYTE / uint8_t only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- ABI and capacity limits ---- */

#define EXT4_ABI_VERSION        0x00010000u

#define EXT4_SUPERBLOCK_OFFSET  1024u
#define EXT4_SUPERBLOCK_SIZE    1024u
#define EXT4_SUPER_MAGIC        0xEF53u
#define EXT4_EXTENT_MAGIC       0xF30Au

#define EXT4_MAX_LOG_BLOCK_SIZE 6u      /* 1024 << 6 = 65536 */
#define EXT4_MIN_DESC_SIZE      32u
#define EXT4_DESC_SIZE_64       64u
#define EXT4_MIN_INODE_SIZE     128u
#define EXT4_INODE_SIZE_256     256u
#define EXT4_INODE_IBLOCK_OFF   0x28u
#define EXT4_INODE_IBLOCK_LEN   60u

#define EXT4_EXT_HDR_SIZE       12u
#define EXT4_EXT_ENTRY_SIZE     12u
#define EXT4_EXT_MAX_ENTRIES    256u

#define EXT4_DIR_HDR_SIZE       8u
#define EXT4_DIR_NAME_MAX       255u
#define EXT4_DIR_FT_UNKNOWN     0u
#define EXT4_DIR_FT_REG_FILE    1u
#define EXT4_DIR_FT_DIR         2u
#define EXT4_DIR_FT_CHRDEV      3u
#define EXT4_DIR_FT_BLKDEV      4u
#define EXT4_DIR_FT_FIFO        5u
#define EXT4_DIR_FT_SOCK        6u
#define EXT4_DIR_FT_SYMLINK     7u
#define EXT4_DIR_FT_DIR_CSUM    0xDEu

#define EXT4_DIR_MAX_ENTRIES    256u
#define EXT4_DIR_NAMES_CAP      16384u

#define EXT4_IO_BUF_CAP         65536u
#define EXT4_NAME_BUF_CAP       256u

#define EXT4_CRC32C_POLY        0x82F63B78u

/* ---- Feature flags ---- */

#define EXT4_FEATURE_COMPAT_DIR_PREALLOC    0x0001u
#define EXT4_FEATURE_COMPAT_HAS_JOURNAL     0x0004u
#define EXT4_FEATURE_COMPAT_EXT_ATTR        0x0008u
#define EXT4_FEATURE_COMPAT_RESIZE_INODE    0x0010u
#define EXT4_FEATURE_COMPAT_DIR_INDEX       0x0020u
#define EXT4_FEATURE_COMPAT_SPARSE_SUPER2   0x0200u

#define EXT4_FEATURE_INCOMPAT_COMPRESSION   0x0001u
#define EXT4_FEATURE_INCOMPAT_FILETYPE      0x0002u
#define EXT4_FEATURE_INCOMPAT_RECOVER       0x0004u
#define EXT4_FEATURE_INCOMPAT_JOURNAL_DEV   0x0008u
#define EXT4_FEATURE_INCOMPAT_META_BG       0x0010u
#define EXT4_FEATURE_INCOMPAT_EXTENTS       0x0040u
#define EXT4_FEATURE_INCOMPAT_64BIT         0x0080u
#define EXT4_FEATURE_INCOMPAT_MMP           0x0100u
#define EXT4_FEATURE_INCOMPAT_FLEX_BG       0x0200u
#define EXT4_FEATURE_INCOMPAT_CSUM_SEED     0x2000u
#define EXT4_FEATURE_INCOMPAT_INLINE_DATA   0x8000u
#define EXT4_FEATURE_INCOMPAT_ENCRYPT       0x10000u

#define EXT4_FEATURE_RO_COMPAT_SPARSE_SUPER 0x0001u
#define EXT4_FEATURE_RO_COMPAT_LARGE_FILE   0x0002u
#define EXT4_FEATURE_RO_COMPAT_BTREE_DIR    0x0004u
#define EXT4_FEATURE_RO_COMPAT_HUGE_FILE    0x0008u
#define EXT4_FEATURE_RO_COMPAT_GDT_CSUM     0x0010u
#define EXT4_FEATURE_RO_COMPAT_DIR_NLINK    0x0020u
#define EXT4_FEATURE_RO_COMPAT_EXTRA_ISIZE  0x0040u
#define EXT4_FEATURE_RO_COMPAT_METADATA_CSUM 0x0400u

/* ---- Inode mode and flags ---- */

#define EXT4_S_IFMT     0xF000u
#define EXT4_S_IFSOCK   0xC000u
#define EXT4_S_IFLNK    0xA000u
#define EXT4_S_IFREG    0x8000u
#define EXT4_S_IFBLK    0x6000u
#define EXT4_S_IFDIR    0x4000u
#define EXT4_S_IFCHR    0x2000u
#define EXT4_S_IFIFO    0x1000u

#define EXT4_EXTENTS_FL 0x00080000u

/* ---- Error codes ---- */

#define EXT4_OK                 0
#define EXT4_ERR_NULL          -1
#define EXT4_ERR_TRUNCATED     -2
#define EXT4_ERR_BAD_MAGIC     -3
#define EXT4_ERR_BAD_BLOCKSIZE -4
#define EXT4_ERR_BAD_GEOMETRY  -5
#define EXT4_ERR_BAD_CSUM      -6
#define EXT4_ERR_BAD_DESC_SIZE -7
#define EXT4_ERR_BAD_INODE_SZ  -8
#define EXT4_ERR_BAD_EXTENT    -9
#define EXT4_ERR_BAD_DIRENT    -10
#define EXT4_ERR_BAD_INDEX     -11
#define EXT4_ERR_NOT_PARSED    -12
#define EXT4_ERR_OVERFLOW      -13
#define EXT4_ERR_TABLE_FULL    -14

/* ---- Parsed state structs ---- */

typedef struct {
    DWORD valid;
    DWORD inodes_count;
    QWORD blocks_count;
    QWORD r_blocks_count;
    QWORD free_blocks_count;
    DWORD free_inodes_count;
    DWORD first_data_block;
    DWORD log_block_size;
    DWORD block_size;
    DWORD log_cluster_size;
    DWORD blocks_per_group;
    DWORD clusters_per_group;
    DWORD inodes_per_group;
    DWORD groups_count;
    DWORD mtime;
    DWORD wtime;
    DWORD mnt_count;
    DWORD max_mnt_count;
    DWORD magic;
    DWORD state;
    DWORD errors;
    DWORD minor_rev_level;
    DWORD lastcheck;
    DWORD checkinterval;
    DWORD creator_os;
    DWORD rev_level;
    DWORD def_resuid;
    DWORD def_resgid;
    DWORD first_ino;
    DWORD inode_size;
    DWORD block_group_nr;
    DWORD feature_compat;
    DWORD feature_incompat;
    DWORD feature_ro_compat;
    BYTE  uuid[16];
    BYTE  volume_name[16];
    BYTE  last_mounted[64];
    DWORD desc_size;
    DWORD default_mount_opts;
    DWORD first_meta_bg;
    DWORD mkfs_time;
    DWORD min_extra_isize;
    DWORD want_extra_isize;
    DWORD flags;
    DWORD log_groups_per_flex;
    DWORD checksum_type;
    DWORD checksum_seed;
    DWORD stored_checksum;
    DWORD computed_checksum;
    DWORD checksum_valid;
} Ext4Superblock;

typedef struct {
    DWORD valid;
    DWORD desc_size;
    QWORD block_bitmap;
    QWORD inode_bitmap;
    QWORD inode_table;
    DWORD free_blocks_count;
    DWORD free_inodes_count;
    DWORD used_dirs_count;
    DWORD flags;
    QWORD exclude_bitmap;
    DWORD block_bitmap_csum;
    DWORD inode_bitmap_csum;
    DWORD itable_unused;
    DWORD checksum;
} Ext4GroupDesc;

typedef struct {
    DWORD valid;
    DWORD inode_size;
    DWORD mode;
    DWORD file_type;
    DWORD uid;
    DWORD gid;
    QWORD size;
    DWORD atime;
    DWORD ctime;
    DWORD mtime;
    DWORD dtime;
    DWORD crtime;
    DWORD links_count;
    QWORD blocks_512;
    DWORD flags;
    DWORD has_extents;
    DWORD generation;
    QWORD file_acl;
    DWORD checksum;
    DWORD extra_isize;
    DWORD atime_extra;
    DWORD ctime_extra;
    DWORD mtime_extra;
    DWORD crtime_extra;
    DWORD version_hi;
    DWORD projid;
    BYTE  i_block[EXT4_INODE_IBLOCK_LEN];
} Ext4Inode;

typedef struct {
    DWORD ee_block;
    DWORD ee_len;          /* actual block count (1..32768) */
    DWORD ee_unwritten;    /* 1 if raw ee_len > 32768 */
    QWORD ee_start;        /* 48-bit physical block number */
} Ext4ExtentLeaf;

typedef struct {
    DWORD ei_block;
    QWORD ei_leaf;         /* 48-bit physical block of child node */
} Ext4ExtentIdx;

typedef struct {
    DWORD valid;
    DWORD magic;
    DWORD entries;
    DWORD max_entries;
    DWORD depth;
    DWORD generation;
    Ext4ExtentLeaf leaves[EXT4_EXT_MAX_ENTRIES];
    Ext4ExtentIdx  indices[EXT4_EXT_MAX_ENTRIES];
} Ext4ExtentTree;

typedef struct {
    DWORD inode;
    DWORD rec_len;
    DWORD name_len;
    DWORD file_type;
    DWORD offset;          /* byte offset inside directory block */
    DWORD name_off;        /* offset inside g_dir_names */
} Ext4DirEntry;

/* ---- Static state (avoid 64 KiB wasm32 stack limit) ---- */

static BYTE g_io_buf[EXT4_IO_BUF_CAP];
static BYTE g_name_buf[EXT4_NAME_BUF_CAP];
static DWORD g_crc32c_table[256];
static DWORD g_crc32c_ready = 0u;

static Ext4Superblock g_sb;
static Ext4GroupDesc  g_bgd;
static Ext4Inode      g_inode;
static Ext4ExtentTree g_ext;

static Ext4DirEntry g_dir_entries[EXT4_DIR_MAX_ENTRIES];
static BYTE         g_dir_names[EXT4_DIR_NAMES_CAP];
static DWORD        g_dir_count = 0u;
static DWORD        g_dir_names_used = 0u;
static DWORD        g_dir_has_csum_tail = 0u;
static DWORD        g_dir_tail_csum = 0u;

/* ---- Volatile memory helpers (prevent clang emitting memset/memcpy) ---- */

INTERNAL void ext4_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void ext4_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD ext4_le16(const BYTE *p) {
    return (WORD)(((WORD)p[0]) | ((WORD)p[1] << 8));
}

INTERNAL DWORD ext4_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void ext4_crc32c_init(void) {
    DWORD i;
    DWORD j;
    if (g_crc32c_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = (c >> 1) ^ EXT4_CRC32C_POLY;
            } else {
                c >>= 1;
            }
        }
        g_crc32c_table[i] = c;
    }
    g_crc32c_ready = 1u;
}

INTERNAL DWORD ext4_crc32c_update(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    ext4_crc32c_init();
    for (i = 0u; i < len; i++) {
        DWORD idx = (crc ^ (DWORD)data[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

INTERNAL DWORD ext4_crc32c_le32_update(DWORD crc, DWORD val) {
    BYTE b[4];
    b[0] = (BYTE)(val & 0xFFu);
    b[1] = (BYTE)((val >> 8) & 0xFFu);
    b[2] = (BYTE)((val >> 16) & 0xFFu);
    b[3] = (BYTE)((val >> 24) & 0xFFu);
    return ext4_crc32c_update(crc, b, 4u);
}

INTERNAL DWORD ext4_mode_to_ft(DWORD mode) {
    switch (mode & EXT4_S_IFMT) {
        case EXT4_S_IFREG:  return EXT4_DIR_FT_REG_FILE;
        case EXT4_S_IFDIR:  return EXT4_DIR_FT_DIR;
        case EXT4_S_IFCHR:  return EXT4_DIR_FT_CHRDEV;
        case EXT4_S_IFBLK:  return EXT4_DIR_FT_BLKDEV;
        case EXT4_S_IFIFO:  return EXT4_DIR_FT_FIFO;
        case EXT4_S_IFSOCK: return EXT4_DIR_FT_SOCK;
        case EXT4_S_IFLNK:  return EXT4_DIR_FT_SYMLINK;
        default:            return EXT4_DIR_FT_UNKNOWN;
    }
}

INTERNAL DWORD ext4_copy_cstr_padded(BYTE *dst, DWORD dst_cap, const BYTE *src, DWORD src_len) {
    DWORD i;
    DWORD out_len = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < src_len && i < dst_cap - 1u; i++) {
        if (src[i] == 0u) {
            break;
        }
        dst[i] = src[i];
        out_len++;
    }
    dst[out_len] = 0u;
    return out_len;
}

/* ---- Version and static buffer accessors ---- */

WASM_EXPORT DWORD ext4_abi_version(void) {
    return EXT4_ABI_VERSION;
}

WASM_EXPORT BYTE *ext4_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD ext4_get_io_buf_cap(void) {
    return EXT4_IO_BUF_CAP;
}

WASM_EXPORT BYTE *ext4_get_name_buf(void) {
    return g_name_buf;
}

WASM_EXPORT DWORD ext4_get_name_buf_cap(void) {
    return EXT4_NAME_BUF_CAP;
}

WASM_EXPORT void ext4_reset(void) {
    ext4_memzero(&g_sb, sizeof(g_sb));
    ext4_memzero(&g_bgd, sizeof(g_bgd));
    ext4_memzero(&g_inode, sizeof(g_inode));
    ext4_memzero(&g_ext, sizeof(g_ext));
    ext4_memzero(g_dir_entries, sizeof(g_dir_entries));
    ext4_memzero(g_dir_names, sizeof(g_dir_names));
    g_dir_count = 0u;
    g_dir_names_used = 0u;
    g_dir_has_csum_tail = 0u;
    g_dir_tail_csum = 0u;
}

/* ---- Castagnoli CRC-32C (0x82F63B78) ---- */

/* Raw Linux/e2fsprogs ext2fs_crc32c_le: no init or final inversion. */
WASM_EXPORT DWORD ext4_crc32c_raw(DWORD seed, const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return seed;
    }
    if (len == 0u) {
        return seed;
    }
    return ext4_crc32c_update(seed, data, len);
}

/* Standard RFC 3720 Castagnoli CRC-32C ("123456789" -> 0xE3069283). */
WASM_EXPORT DWORD ext4_crc32c(const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return 0u;
    }
    if (len == 0u) {
        return 0u;
    }
    return ext4_crc32c_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/* Linux ext4 checksum seed from 16-byte superblock UUID. */
WASM_EXPORT DWORD ext4_csum_seed(const BYTE *uuid) {
    if (uuid == NULL) {
        return 0u;
    }
    return ext4_crc32c_update(0xFFFFFFFFu, uuid, 16u);
}

/* Superblock s_checksum (offset 0x3FC) is raw CRC-32C over bytes [0, 0x3FC). */
WASM_EXPORT DWORD ext4_super_compute_csum(const BYTE *sb) {
    if (sb == NULL) {
        return 0u;
    }
    return ext4_crc32c_update(0xFFFFFFFFu, sb, 0x3FCu);
}

WASM_EXPORT LONG ext4_super_verify_csum(const BYTE *sb, DWORD len) {
    DWORD stored;
    DWORD computed;
    if (sb == NULL) {
        return EXT4_ERR_NULL;
    }
    if (len < EXT4_SUPERBLOCK_SIZE) {
        return EXT4_ERR_TRUNCATED;
    }
    stored = ext4_le32(sb + 0x3FCu);
    computed = ext4_crc32c_update(0xFFFFFFFFu, sb, 0x3FCu);
    return (stored == computed) ? EXT4_OK : EXT4_ERR_BAD_CSUM;
}

/* Group descriptor metadata_csum: 16-bit low half of CRC-32C(seed, group, desc with bg_checksum=0). */
WASM_EXPORT DWORD ext4_bgd_compute_csum(DWORD csum_seed, DWORD group_num, const BYTE *bgd, DWORD desc_size) {
    DWORD crc;
    BYTE zero2[2];
    if (bgd == NULL || desc_size < EXT4_MIN_DESC_SIZE) {
        return 0u;
    }
    zero2[0] = 0u;
    zero2[1] = 0u;
    crc = ext4_crc32c_le32_update(csum_seed, group_num);
    crc = ext4_crc32c_update(crc, bgd, 0x1Eu);
    crc = ext4_crc32c_update(crc, zero2, 2u);
    if (desc_size > 0x20u) {
        crc = ext4_crc32c_update(crc, bgd + 0x20u, desc_size - 0x20u);
    }
    return crc & 0xFFFFu;
}

WASM_EXPORT LONG ext4_bgd_verify_csum(DWORD csum_seed, DWORD group_num, const BYTE *bgd, DWORD desc_size) {
    DWORD stored;
    DWORD computed;
    if (bgd == NULL) {
        return EXT4_ERR_NULL;
    }
    if (desc_size < EXT4_MIN_DESC_SIZE) {
        return EXT4_ERR_BAD_DESC_SIZE;
    }
    stored = (DWORD)ext4_le16(bgd + 0x1Eu);
    computed = ext4_bgd_compute_csum(csum_seed, group_num, bgd, desc_size);
    return (stored == computed) ? EXT4_OK : EXT4_ERR_BAD_CSUM;
}

/* Inode metadata_csum: 32-bit CRC-32C(seed, ino, generation, inode with checksum fields zeroed). */
WASM_EXPORT DWORD ext4_inode_compute_csum(DWORD csum_seed, DWORD ino_num, const BYTE *ino, DWORD inode_size) {
    DWORD crc;
    DWORD generation;
    DWORD extra_isize = 0u;
    BYTE zero2[2];
    if (ino == NULL || inode_size < EXT4_MIN_INODE_SIZE) {
        return 0u;
    }
    zero2[0] = 0u;
    zero2[1] = 0u;
    generation = ext4_le32(ino + 0x64u);
    crc = ext4_crc32c_le32_update(csum_seed, ino_num);
    crc = ext4_crc32c_le32_update(crc, generation);
    crc = ext4_crc32c_update(crc, ino, 0x7Cu);
    crc = ext4_crc32c_update(crc, zero2, 2u);
    crc = ext4_crc32c_update(crc, ino + 0x7Eu, 2u);
    if (inode_size > EXT4_MIN_INODE_SIZE) {
        extra_isize = (DWORD)ext4_le16(ino + 0x80u);
        if (inode_size >= 0x84u && extra_isize >= 4u) {
            crc = ext4_crc32c_update(crc, ino + 0x80u, 2u);
            crc = ext4_crc32c_update(crc, zero2, 2u);
            if (inode_size > 0x84u) {
                crc = ext4_crc32c_update(crc, ino + 0x84u, inode_size - 0x84u);
            }
        } else {
            crc = ext4_crc32c_update(crc, ino + EXT4_MIN_INODE_SIZE, inode_size - EXT4_MIN_INODE_SIZE);
        }
    }
    return crc;
}

WASM_EXPORT LONG ext4_inode_verify_csum(DWORD csum_seed, DWORD ino_num, const BYTE *ino, DWORD inode_size) {
    DWORD stored;
    DWORD computed;
    if (ino == NULL) {
        return EXT4_ERR_NULL;
    }
    if (inode_size < EXT4_MIN_INODE_SIZE) {
        return EXT4_ERR_BAD_INODE_SZ;
    }
    stored = (DWORD)ext4_le16(ino + 0x7Cu);
    computed = ext4_inode_compute_csum(csum_seed, ino_num, ino, inode_size);
    if (inode_size >= 0x84u && ext4_le16(ino + 0x80u) >= 4u) {
        stored |= ((DWORD)ext4_le16(ino + 0x82u)) << 16;
        return (stored == computed) ? EXT4_OK : EXT4_ERR_BAD_CSUM;
    }
    return (stored == (computed & 0xFFFFu)) ? EXT4_OK : EXT4_ERR_BAD_CSUM;
}

/* ---- Superblock parser ---- */

WASM_EXPORT LONG ext4_super_parse_at(const BYTE *buf, DWORD len, DWORD offset) {
    const BYTE *sb;
    DWORD magic;
    DWORD log_bs;
    DWORD bpg;
    QWORD blocks_count;
    QWORD r_blocks_count;
    QWORD free_blocks_count;
    QWORD usable;
    QWORD groups;
    DWORD rev;
    DWORD incompat;
    DWORD ro_compat;
    DWORD desc_size;
    DWORD inode_size;
    DWORD has_64bit;

    ext4_memzero(&g_sb, sizeof(g_sb));

    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }
    if (offset > len || (len - offset) < EXT4_SUPERBLOCK_SIZE) {
        return EXT4_ERR_TRUNCATED;
    }

    sb = buf + offset;
    magic = (DWORD)ext4_le16(sb + 0x38u);
    if (magic != EXT4_SUPER_MAGIC) {
        return EXT4_ERR_BAD_MAGIC;
    }

    log_bs = ext4_le32(sb + 0x18u);
    if (log_bs > EXT4_MAX_LOG_BLOCK_SIZE) {
        return EXT4_ERR_BAD_BLOCKSIZE;
    }

    bpg = ext4_le32(sb + 0x20u);
    if (bpg == 0u) {
        return EXT4_ERR_BAD_GEOMETRY;
    }

    rev = ext4_le32(sb + 0x4Cu);
    incompat = (rev >= 1u) ? ext4_le32(sb + 0x60u) : 0u;
    ro_compat = (rev >= 1u) ? ext4_le32(sb + 0x64u) : 0u;
    has_64bit = ((incompat & EXT4_FEATURE_INCOMPAT_64BIT) != 0u) ? 1u : 0u;

    blocks_count = (QWORD)ext4_le32(sb + 0x04u);
    r_blocks_count = (QWORD)ext4_le32(sb + 0x08u);
    free_blocks_count = (QWORD)ext4_le32(sb + 0x0Cu);
    if (has_64bit != 0u) {
        blocks_count |= ((QWORD)ext4_le32(sb + 0x150u)) << 32;
        r_blocks_count |= ((QWORD)ext4_le32(sb + 0x154u)) << 32;
        free_blocks_count |= ((QWORD)ext4_le32(sb + 0x158u)) << 32;
    }

    g_sb.first_data_block = ext4_le32(sb + 0x14u);
    if (blocks_count < (QWORD)g_sb.first_data_block) {
        return EXT4_ERR_BAD_GEOMETRY;
    }
    usable = blocks_count - (QWORD)g_sb.first_data_block;
    if (usable == 0u) {
        groups = 0u;
    } else {
        groups = (usable + (QWORD)bpg - 1u) / (QWORD)bpg;
        if (groups > 0xFFFFFFFFull) {
            return EXT4_ERR_OVERFLOW;
        }
    }

    if (rev >= 1u) {
        inode_size = (DWORD)ext4_le16(sb + 0x58u);
        if (inode_size == 0u) {
            inode_size = EXT4_MIN_INODE_SIZE;
        }
        g_sb.first_ino = ext4_le32(sb + 0x54u);
        g_sb.block_group_nr = (DWORD)ext4_le16(sb + 0x5Au);
        g_sb.feature_compat = ext4_le32(sb + 0x5Cu);
        g_sb.feature_incompat = incompat;
        g_sb.feature_ro_compat = ro_compat;
        ext4_memcpy(g_sb.uuid, sb + 0x68u, 16u);
        ext4_memcpy(g_sb.volume_name, sb + 0x78u, 16u);
        ext4_memcpy(g_sb.last_mounted, sb + 0x88u, 64u);
        desc_size = (DWORD)ext4_le16(sb + 0xFEu);
        if (has_64bit == 0u || desc_size < EXT4_MIN_DESC_SIZE) {
            desc_size = has_64bit ? EXT4_DESC_SIZE_64 : EXT4_MIN_DESC_SIZE;
        }
        g_sb.default_mount_opts = ext4_le32(sb + 0x100u);
        g_sb.first_meta_bg = ext4_le32(sb + 0x104u);
        g_sb.mkfs_time = ext4_le32(sb + 0x108u);
        g_sb.min_extra_isize = (DWORD)ext4_le16(sb + 0x15Cu);
        g_sb.want_extra_isize = (DWORD)ext4_le16(sb + 0x15Eu);
        g_sb.flags = ext4_le32(sb + 0x160u);
        g_sb.log_groups_per_flex = (DWORD)sb[0x174u];
        g_sb.checksum_type = (DWORD)sb[0x175u];
    } else {
        inode_size = EXT4_MIN_INODE_SIZE;
        g_sb.first_ino = 11u;
        desc_size = EXT4_MIN_DESC_SIZE;
    }

    g_sb.inodes_count = ext4_le32(sb + 0x00u);
    g_sb.blocks_count = blocks_count;
    g_sb.r_blocks_count = r_blocks_count;
    g_sb.free_blocks_count = free_blocks_count;
    g_sb.free_inodes_count = ext4_le32(sb + 0x10u);
    g_sb.log_block_size = log_bs;
    g_sb.block_size = 1024u << log_bs;
    g_sb.log_cluster_size = ext4_le32(sb + 0x1Cu);
    g_sb.blocks_per_group = bpg;
    g_sb.clusters_per_group = ext4_le32(sb + 0x24u);
    g_sb.inodes_per_group = ext4_le32(sb + 0x28u);
    g_sb.groups_count = (DWORD)groups;
    g_sb.mtime = ext4_le32(sb + 0x2Cu);
    g_sb.wtime = ext4_le32(sb + 0x30u);
    g_sb.mnt_count = (DWORD)ext4_le16(sb + 0x34u);
    g_sb.max_mnt_count = (DWORD)ext4_le16(sb + 0x36u);
    g_sb.magic = magic;
    g_sb.state = (DWORD)ext4_le16(sb + 0x3Au);
    g_sb.errors = (DWORD)ext4_le16(sb + 0x3Cu);
    g_sb.minor_rev_level = (DWORD)ext4_le16(sb + 0x3Eu);
    g_sb.lastcheck = ext4_le32(sb + 0x40u);
    g_sb.checkinterval = ext4_le32(sb + 0x44u);
    g_sb.creator_os = ext4_le32(sb + 0x48u);
    g_sb.rev_level = rev;
    g_sb.def_resuid = (DWORD)ext4_le16(sb + 0x50u);
    g_sb.def_resgid = (DWORD)ext4_le16(sb + 0x52u);
    g_sb.inode_size = inode_size;
    g_sb.desc_size = desc_size;

    if ((incompat & EXT4_FEATURE_INCOMPAT_CSUM_SEED) != 0u) {
        g_sb.checksum_seed = ext4_le32(sb + 0x270u);
    } else {
        g_sb.checksum_seed = ext4_crc32c_update(0xFFFFFFFFu, g_sb.uuid, 16u);
    }

    g_sb.stored_checksum = ext4_le32(sb + 0x3FCu);
    g_sb.computed_checksum = ext4_crc32c_update(0xFFFFFFFFu, sb, 0x3FCu);
    if ((ro_compat & EXT4_FEATURE_RO_COMPAT_METADATA_CSUM) != 0u) {
        g_sb.checksum_valid = (g_sb.stored_checksum == g_sb.computed_checksum) ? 1u : 0u;
    } else {
        g_sb.checksum_valid = 1u;
    }

    g_sb.valid = 1u;
    return EXT4_OK;
}

/* Parse superblock from a full disk/filesystem image (at standard offset 1024). */
WASM_EXPORT LONG ext4_super_parse(const BYTE *buf, DWORD len) {
    return ext4_super_parse_at(buf, len, EXT4_SUPERBLOCK_OFFSET);
}

/* Parse superblock from a standalone 1024-byte buffer (offset 0). */
WASM_EXPORT LONG ext4_super_parse_raw(const BYTE *sb, DWORD len) {
    return ext4_super_parse_at(sb, len, 0u);
}

WASM_EXPORT DWORD ext4_super_is_valid(void) { return g_sb.valid; }
WASM_EXPORT DWORD ext4_super_magic(void) { return g_sb.magic; }
WASM_EXPORT DWORD ext4_super_block_size(void) { return g_sb.block_size; }
WASM_EXPORT DWORD ext4_super_log_block_size(void) { return g_sb.log_block_size; }
WASM_EXPORT DWORD ext4_super_inodes_count(void) { return g_sb.inodes_count; }
WASM_EXPORT DWORD ext4_super_blocks_count_lo(void) { return (DWORD)(g_sb.blocks_count & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_super_blocks_count_hi(void) { return (DWORD)(g_sb.blocks_count >> 32); }
WASM_EXPORT DWORD ext4_super_free_blocks_lo(void) { return (DWORD)(g_sb.free_blocks_count & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_super_free_blocks_hi(void) { return (DWORD)(g_sb.free_blocks_count >> 32); }
WASM_EXPORT DWORD ext4_super_free_inodes_count(void) { return g_sb.free_inodes_count; }
WASM_EXPORT DWORD ext4_super_first_data_block(void) { return g_sb.first_data_block; }
WASM_EXPORT DWORD ext4_super_blocks_per_group(void) { return g_sb.blocks_per_group; }
WASM_EXPORT DWORD ext4_super_inodes_per_group(void) { return g_sb.inodes_per_group; }
WASM_EXPORT DWORD ext4_super_groups_count(void) { return g_sb.groups_count; }
WASM_EXPORT DWORD ext4_super_rev_level(void) { return g_sb.rev_level; }
WASM_EXPORT DWORD ext4_super_inode_size(void) { return g_sb.inode_size; }
WASM_EXPORT DWORD ext4_super_desc_size(void) { return g_sb.desc_size; }
WASM_EXPORT DWORD ext4_super_feature_compat(void) { return g_sb.feature_compat; }
WASM_EXPORT DWORD ext4_super_feature_incompat(void) { return g_sb.feature_incompat; }
WASM_EXPORT DWORD ext4_super_feature_ro_compat(void) { return g_sb.feature_ro_compat; }
WASM_EXPORT DWORD ext4_super_state(void) { return g_sb.state; }
WASM_EXPORT DWORD ext4_super_creator_os(void) { return g_sb.creator_os; }
WASM_EXPORT DWORD ext4_super_mtime(void) { return g_sb.mtime; }
WASM_EXPORT DWORD ext4_super_wtime(void) { return g_sb.wtime; }
WASM_EXPORT DWORD ext4_super_mkfs_time(void) { return g_sb.mkfs_time; }
WASM_EXPORT DWORD ext4_super_checksum_type(void) { return g_sb.checksum_type; }
WASM_EXPORT DWORD ext4_super_checksum_seed(void) { return g_sb.checksum_seed; }
WASM_EXPORT DWORD ext4_super_stored_checksum(void) { return g_sb.stored_checksum; }
WASM_EXPORT DWORD ext4_super_computed_checksum(void) { return g_sb.computed_checksum; }
WASM_EXPORT DWORD ext4_super_checksum_valid(void) { return g_sb.checksum_valid; }
WASM_EXPORT DWORD ext4_super_has_extents(void) {
    return ((g_sb.feature_incompat & EXT4_FEATURE_INCOMPAT_EXTENTS) != 0u) ? 1u : 0u;
}
WASM_EXPORT DWORD ext4_super_is_64bit(void) {
    return ((g_sb.feature_incompat & EXT4_FEATURE_INCOMPAT_64BIT) != 0u) ? 1u : 0u;
}
WASM_EXPORT DWORD ext4_super_has_metadata_csum(void) {
    return ((g_sb.feature_ro_compat & EXT4_FEATURE_RO_COMPAT_METADATA_CSUM) != 0u) ? 1u : 0u;
}

WASM_EXPORT LONG ext4_super_get_uuid(BYTE *out, DWORD cap) {
    if (g_sb.valid == 0u) {
        return EXT4_ERR_NOT_PARSED;
    }
    if (out == NULL) {
        return EXT4_ERR_NULL;
    }
    if (cap < 16u) {
        return EXT4_ERR_TRUNCATED;
    }
    ext4_memcpy(out, g_sb.uuid, 16u);
    return 16;
}

WASM_EXPORT LONG ext4_super_get_volume_name(BYTE *out, DWORD cap) {
    if (g_sb.valid == 0u) {
        return EXT4_ERR_NOT_PARSED;
    }
    if (out == NULL) {
        return EXT4_ERR_NULL;
    }
    return (LONG)ext4_copy_cstr_padded(out, cap, g_sb.volume_name, 16u);
}

WASM_EXPORT LONG ext4_super_get_last_mounted(BYTE *out, DWORD cap) {
    if (g_sb.valid == 0u) {
        return EXT4_ERR_NOT_PARSED;
    }
    if (out == NULL) {
        return EXT4_ERR_NULL;
    }
    return (LONG)ext4_copy_cstr_padded(out, cap, g_sb.last_mounted, 64u);
}

/* ---- Block group descriptor parser (32-byte and 64-byte) ---- */

WASM_EXPORT LONG ext4_bgd_parse(const BYTE *buf, DWORD len, DWORD desc_size) {
    ext4_memzero(&g_bgd, sizeof(g_bgd));

    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }
    if (desc_size != EXT4_MIN_DESC_SIZE && desc_size != EXT4_DESC_SIZE_64) {
        if (desc_size < EXT4_MIN_DESC_SIZE) {
            return EXT4_ERR_BAD_DESC_SIZE;
        }
    }
    if (len < desc_size) {
        return EXT4_ERR_TRUNCATED;
    }

    g_bgd.desc_size = desc_size;
    g_bgd.block_bitmap = (QWORD)ext4_le32(buf + 0x00u);
    g_bgd.inode_bitmap = (QWORD)ext4_le32(buf + 0x04u);
    g_bgd.inode_table = (QWORD)ext4_le32(buf + 0x08u);
    g_bgd.free_blocks_count = (DWORD)ext4_le16(buf + 0x0Cu);
    g_bgd.free_inodes_count = (DWORD)ext4_le16(buf + 0x0Eu);
    g_bgd.used_dirs_count = (DWORD)ext4_le16(buf + 0x10u);
    g_bgd.flags = (DWORD)ext4_le16(buf + 0x12u);
    g_bgd.exclude_bitmap = (QWORD)ext4_le32(buf + 0x14u);
    g_bgd.block_bitmap_csum = (DWORD)ext4_le16(buf + 0x18u);
    g_bgd.inode_bitmap_csum = (DWORD)ext4_le16(buf + 0x1Au);
    g_bgd.itable_unused = (DWORD)ext4_le16(buf + 0x1Cu);
    g_bgd.checksum = (DWORD)ext4_le16(buf + 0x1Eu);

    if (desc_size >= EXT4_DESC_SIZE_64) {
        g_bgd.block_bitmap |= ((QWORD)ext4_le32(buf + 0x20u)) << 32;
        g_bgd.inode_bitmap |= ((QWORD)ext4_le32(buf + 0x24u)) << 32;
        g_bgd.inode_table |= ((QWORD)ext4_le32(buf + 0x28u)) << 32;
        g_bgd.free_blocks_count |= ((DWORD)ext4_le16(buf + 0x2Cu)) << 16;
        g_bgd.free_inodes_count |= ((DWORD)ext4_le16(buf + 0x2Eu)) << 16;
        g_bgd.used_dirs_count |= ((DWORD)ext4_le16(buf + 0x30u)) << 16;
        g_bgd.itable_unused |= ((DWORD)ext4_le16(buf + 0x32u)) << 16;
        g_bgd.exclude_bitmap |= ((QWORD)ext4_le32(buf + 0x34u)) << 32;
        g_bgd.block_bitmap_csum |= ((DWORD)ext4_le16(buf + 0x38u)) << 16;
        g_bgd.inode_bitmap_csum |= ((DWORD)ext4_le16(buf + 0x3Au)) << 16;
    }

    g_bgd.valid = 1u;
    return EXT4_OK;
}

WASM_EXPORT LONG ext4_bgd_parse_at(const BYTE *buf, DWORD len, DWORD desc_size, DWORD index) {
    DWORD off;
    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }
    if (desc_size < EXT4_MIN_DESC_SIZE) {
        return EXT4_ERR_BAD_DESC_SIZE;
    }
    if (index > len / desc_size) {
        return EXT4_ERR_TRUNCATED;
    }
    off = index * desc_size;
    if (off > len || (len - off) < desc_size) {
        return EXT4_ERR_TRUNCATED;
    }
    return ext4_bgd_parse(buf + off, len - off, desc_size);
}

WASM_EXPORT DWORD ext4_bgd_is_valid(void) { return g_bgd.valid; }
WASM_EXPORT DWORD ext4_bgd_block_bitmap_lo(void) { return (DWORD)(g_bgd.block_bitmap & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_bgd_block_bitmap_hi(void) { return (DWORD)(g_bgd.block_bitmap >> 32); }
WASM_EXPORT DWORD ext4_bgd_inode_bitmap_lo(void) { return (DWORD)(g_bgd.inode_bitmap & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_bgd_inode_bitmap_hi(void) { return (DWORD)(g_bgd.inode_bitmap >> 32); }
WASM_EXPORT DWORD ext4_bgd_inode_table_lo(void) { return (DWORD)(g_bgd.inode_table & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_bgd_inode_table_hi(void) { return (DWORD)(g_bgd.inode_table >> 32); }
WASM_EXPORT DWORD ext4_bgd_free_blocks_count(void) { return g_bgd.free_blocks_count; }
WASM_EXPORT DWORD ext4_bgd_free_inodes_count(void) { return g_bgd.free_inodes_count; }
WASM_EXPORT DWORD ext4_bgd_used_dirs_count(void) { return g_bgd.used_dirs_count; }
WASM_EXPORT DWORD ext4_bgd_flags(void) { return g_bgd.flags; }
WASM_EXPORT DWORD ext4_bgd_itable_unused(void) { return g_bgd.itable_unused; }
WASM_EXPORT DWORD ext4_bgd_checksum(void) { return g_bgd.checksum; }

/* ---- Inode parser (128-byte and 256-byte+) ---- */

WASM_EXPORT LONG ext4_inode_parse(const BYTE *buf, DWORD len, DWORD inode_size) {
    DWORD size_lo;
    DWORD size_hi;
    DWORD mode;
    DWORD uid_lo;
    DWORD uid_hi;
    DWORD gid_lo;
    DWORD gid_hi;
    DWORD blocks_lo;
    DWORD blocks_hi;
    DWORD acl_lo;
    DWORD acl_hi;

    ext4_memzero(&g_inode, sizeof(g_inode));

    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }
    if (inode_size < EXT4_MIN_INODE_SIZE) {
        return EXT4_ERR_BAD_INODE_SZ;
    }
    if (len < inode_size) {
        return EXT4_ERR_TRUNCATED;
    }

    mode = (DWORD)ext4_le16(buf + 0x00u);
    uid_lo = (DWORD)ext4_le16(buf + 0x02u);
    size_lo = ext4_le32(buf + 0x04u);
    g_inode.atime = ext4_le32(buf + 0x08u);
    g_inode.ctime = ext4_le32(buf + 0x0Cu);
    g_inode.mtime = ext4_le32(buf + 0x10u);
    g_inode.dtime = ext4_le32(buf + 0x14u);
    gid_lo = (DWORD)ext4_le16(buf + 0x18u);
    g_inode.links_count = (DWORD)ext4_le16(buf + 0x1Au);
    blocks_lo = ext4_le32(buf + 0x1Cu);
    g_inode.flags = ext4_le32(buf + 0x20u);
    ext4_memcpy(g_inode.i_block, buf + EXT4_INODE_IBLOCK_OFF, EXT4_INODE_IBLOCK_LEN);
    g_inode.generation = ext4_le32(buf + 0x64u);
    acl_lo = ext4_le32(buf + 0x68u);
    size_hi = ext4_le32(buf + 0x6Cu);
    blocks_hi = (DWORD)ext4_le16(buf + 0x74u);
    acl_hi = (DWORD)ext4_le16(buf + 0x76u);
    uid_hi = (DWORD)ext4_le16(buf + 0x78u);
    gid_hi = (DWORD)ext4_le16(buf + 0x7Au);
    g_inode.checksum = (DWORD)ext4_le16(buf + 0x7Cu);

    g_inode.mode = mode;
    g_inode.file_type = ext4_mode_to_ft(mode);
    g_inode.uid = uid_lo | (uid_hi << 16);
    g_inode.gid = gid_lo | (gid_hi << 16);
    g_inode.size = (QWORD)size_lo;
    if ((mode & EXT4_S_IFMT) == EXT4_S_IFREG) {
        g_inode.size |= ((QWORD)size_hi) << 32;
    }
    g_inode.blocks_512 = (QWORD)blocks_lo | (((QWORD)blocks_hi) << 32);
    g_inode.file_acl = (QWORD)acl_lo | (((QWORD)acl_hi) << 32);
    g_inode.has_extents = ((g_inode.flags & EXT4_EXTENTS_FL) != 0u) ? 1u : 0u;
    g_inode.inode_size = inode_size;

    if (inode_size >= 0x84u) {
        g_inode.extra_isize = (DWORD)ext4_le16(buf + 0x80u);
        if (g_inode.extra_isize >= 4u) {
            g_inode.checksum |= ((DWORD)ext4_le16(buf + 0x82u)) << 16;
        }
    }
    if (inode_size >= 0x94u && g_inode.extra_isize >= 20u) {
        g_inode.ctime_extra = ext4_le32(buf + 0x84u);
        g_inode.mtime_extra = ext4_le32(buf + 0x88u);
        g_inode.atime_extra = ext4_le32(buf + 0x8Cu);
        g_inode.crtime = ext4_le32(buf + 0x90u);
    }
    if (inode_size >= 0x98u && g_inode.extra_isize >= 24u) {
        g_inode.crtime_extra = ext4_le32(buf + 0x94u);
    }
    if (inode_size >= 0xA0u && g_inode.extra_isize >= 32u) {
        g_inode.version_hi = ext4_le32(buf + 0x98u);
        g_inode.projid = ext4_le32(buf + 0x9Cu);
    }

    g_inode.valid = 1u;
    return EXT4_OK;
}

WASM_EXPORT DWORD ext4_inode_is_valid(void) { return g_inode.valid; }
WASM_EXPORT DWORD ext4_inode_mode(void) { return g_inode.mode; }
WASM_EXPORT DWORD ext4_inode_file_type(void) { return g_inode.file_type; }
WASM_EXPORT DWORD ext4_inode_uid(void) { return g_inode.uid; }
WASM_EXPORT DWORD ext4_inode_gid(void) { return g_inode.gid; }
WASM_EXPORT DWORD ext4_inode_size_lo(void) { return (DWORD)(g_inode.size & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_inode_size_hi(void) { return (DWORD)(g_inode.size >> 32); }
WASM_EXPORT DWORD ext4_inode_atime(void) { return g_inode.atime; }
WASM_EXPORT DWORD ext4_inode_ctime(void) { return g_inode.ctime; }
WASM_EXPORT DWORD ext4_inode_mtime(void) { return g_inode.mtime; }
WASM_EXPORT DWORD ext4_inode_dtime(void) { return g_inode.dtime; }
WASM_EXPORT DWORD ext4_inode_crtime(void) { return g_inode.crtime; }
WASM_EXPORT DWORD ext4_inode_links_count(void) { return g_inode.links_count; }
WASM_EXPORT DWORD ext4_inode_blocks_lo(void) { return (DWORD)(g_inode.blocks_512 & 0xFFFFFFFFull); }
WASM_EXPORT DWORD ext4_inode_blocks_hi(void) { return (DWORD)(g_inode.blocks_512 >> 32); }
WASM_EXPORT DWORD ext4_inode_flags(void) { return g_inode.flags; }
WASM_EXPORT DWORD ext4_inode_has_extents(void) { return g_inode.has_extents; }
WASM_EXPORT DWORD ext4_inode_generation(void) { return g_inode.generation; }
WASM_EXPORT DWORD ext4_inode_checksum(void) { return g_inode.checksum; }
WASM_EXPORT DWORD ext4_inode_extra_isize(void) { return g_inode.extra_isize; }
WASM_EXPORT DWORD ext4_inode_projid(void) { return g_inode.projid; }
WASM_EXPORT const BYTE *ext4_inode_iblock_ptr(void) { return g_inode.i_block; }

/* ---- Extent tree header (0xF30A) + leaf/index parser ---- */

WASM_EXPORT LONG ext4_extent_parse(const BYTE *buf, DWORD len) {
    DWORD magic;
    DWORD entries;
    DWORD max_entries;
    DWORD depth;
    DWORD i;
    DWORD needed;

    ext4_memzero(&g_ext, sizeof(g_ext));

    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }
    if (len < EXT4_EXT_HDR_SIZE) {
        return EXT4_ERR_TRUNCATED;
    }

    magic = (DWORD)ext4_le16(buf + 0x00u);
    if (magic != EXT4_EXTENT_MAGIC) {
        return EXT4_ERR_BAD_MAGIC;
    }

    entries = (DWORD)ext4_le16(buf + 0x02u);
    max_entries = (DWORD)ext4_le16(buf + 0x04u);
    depth = (DWORD)ext4_le16(buf + 0x06u);

    if (entries > max_entries || entries > EXT4_EXT_MAX_ENTRIES) {
        return EXT4_ERR_BAD_EXTENT;
    }

    needed = EXT4_EXT_HDR_SIZE + entries * EXT4_EXT_ENTRY_SIZE;
    if (len < needed) {
        return EXT4_ERR_TRUNCATED;
    }

    g_ext.magic = magic;
    g_ext.entries = entries;
    g_ext.max_entries = max_entries;
    g_ext.depth = depth;
    g_ext.generation = ext4_le32(buf + 0x08u);

    for (i = 0u; i < entries; i++) {
        const BYTE *e = buf + EXT4_EXT_HDR_SIZE + i * EXT4_EXT_ENTRY_SIZE;
        if (depth == 0u) {
            DWORD raw_len = (DWORD)ext4_le16(e + 0x04u);
            DWORD start_hi = (DWORD)ext4_le16(e + 0x06u);
            DWORD start_lo = ext4_le32(e + 0x08u);
            g_ext.leaves[i].ee_block = ext4_le32(e + 0x00u);
            if (raw_len > 32768u) {
                g_ext.leaves[i].ee_unwritten = 1u;
                g_ext.leaves[i].ee_len = raw_len - 32768u;
            } else {
                g_ext.leaves[i].ee_unwritten = 0u;
                g_ext.leaves[i].ee_len = raw_len;
            }
            g_ext.leaves[i].ee_start = ((QWORD)start_hi << 32) | (QWORD)start_lo;
        } else {
            DWORD leaf_lo = ext4_le32(e + 0x04u);
            DWORD leaf_hi = (DWORD)ext4_le16(e + 0x08u);
            g_ext.indices[i].ei_block = ext4_le32(e + 0x00u);
            g_ext.indices[i].ei_leaf = ((QWORD)leaf_hi << 32) | (QWORD)leaf_lo;
        }
    }

    g_ext.valid = 1u;
    return (LONG)entries;
}

/* Convenience: parse extent tree directly from the currently parsed inode's i_block[60]. */
WASM_EXPORT LONG ext4_extent_parse_inode(void) {
    if (g_inode.valid == 0u) {
        return EXT4_ERR_NOT_PARSED;
    }
    if (g_inode.has_extents == 0u) {
        return EXT4_ERR_BAD_EXTENT;
    }
    return ext4_extent_parse(g_inode.i_block, EXT4_INODE_IBLOCK_LEN);
}

WASM_EXPORT DWORD ext4_extent_is_valid(void) { return g_ext.valid; }
WASM_EXPORT DWORD ext4_extent_magic(void) { return g_ext.magic; }
WASM_EXPORT DWORD ext4_extent_entries(void) { return g_ext.entries; }
WASM_EXPORT DWORD ext4_extent_max(void) { return g_ext.max_entries; }
WASM_EXPORT DWORD ext4_extent_depth(void) { return g_ext.depth; }
WASM_EXPORT DWORD ext4_extent_generation(void) { return g_ext.generation; }

WASM_EXPORT DWORD ext4_extent_leaf_block(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth != 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return g_ext.leaves[idx].ee_block;
}

WASM_EXPORT DWORD ext4_extent_leaf_len(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth != 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return g_ext.leaves[idx].ee_len;
}

WASM_EXPORT DWORD ext4_extent_leaf_unwritten(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth != 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return g_ext.leaves[idx].ee_unwritten;
}

WASM_EXPORT DWORD ext4_extent_leaf_start_lo(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth != 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return (DWORD)(g_ext.leaves[idx].ee_start & 0xFFFFFFFFull);
}

WASM_EXPORT DWORD ext4_extent_leaf_start_hi(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth != 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return (DWORD)(g_ext.leaves[idx].ee_start >> 32);
}

WASM_EXPORT DWORD ext4_extent_idx_block(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth == 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return g_ext.indices[idx].ei_block;
}

WASM_EXPORT DWORD ext4_extent_idx_leaf_lo(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth == 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return (DWORD)(g_ext.indices[idx].ei_leaf & 0xFFFFFFFFull);
}

WASM_EXPORT DWORD ext4_extent_idx_leaf_hi(DWORD idx) {
    if (g_ext.valid == 0u || g_ext.depth == 0u || idx >= g_ext.entries) {
        return 0u;
    }
    return (DWORD)(g_ext.indices[idx].ei_leaf >> 32);
}

/* ---- ext4_dir_entry_2 block walker ---- */

WASM_EXPORT LONG ext4_dir_parse(const BYTE *buf, DWORD len) {
    DWORD off = 0u;

    ext4_memzero(g_dir_entries, sizeof(g_dir_entries));
    ext4_memzero(g_dir_names, sizeof(g_dir_names));
    g_dir_count = 0u;
    g_dir_names_used = 0u;
    g_dir_has_csum_tail = 0u;
    g_dir_tail_csum = 0u;

    if (buf == NULL) {
        return EXT4_ERR_NULL;
    }

    while (off < len) {
        const BYTE *de;
        DWORD ino;
        DWORD rec_len;
        DWORD name_len;
        DWORD file_type;

        if ((len - off) < EXT4_DIR_HDR_SIZE) {
            return EXT4_ERR_BAD_DIRENT;
        }

        de = buf + off;
        ino = ext4_le32(de + 0x00u);
        rec_len = (DWORD)ext4_le16(de + 0x04u);
        name_len = (DWORD)de[0x06u];
        file_type = (DWORD)de[0x07u];

        if (rec_len < EXT4_DIR_HDR_SIZE || (rec_len & 3u) != 0u || rec_len > (len - off)) {
            return EXT4_ERR_BAD_DIRENT;
        }

        /* Metadata checksum tail record in ext4 directory blocks. */
        if (ino == 0u && rec_len == 12u && name_len == 0u && file_type == EXT4_DIR_FT_DIR_CSUM) {
            g_dir_has_csum_tail = 1u;
            g_dir_tail_csum = ext4_le32(de + 0x08u);
            off += rec_len;
            continue;
        }

        if (ino != 0u) {
            if (name_len > (rec_len - EXT4_DIR_HDR_SIZE)) {
                return EXT4_ERR_BAD_DIRENT;
            }
            if (g_dir_count >= EXT4_DIR_MAX_ENTRIES) {
                return EXT4_ERR_TABLE_FULL;
            }
            if ((g_dir_names_used + name_len + 1u) > EXT4_DIR_NAMES_CAP) {
                return EXT4_ERR_TABLE_FULL;
            }

            g_dir_entries[g_dir_count].inode = ino;
            g_dir_entries[g_dir_count].rec_len = rec_len;
            g_dir_entries[g_dir_count].name_len = name_len;
            g_dir_entries[g_dir_count].file_type = file_type;
            g_dir_entries[g_dir_count].offset = off;
            g_dir_entries[g_dir_count].name_off = g_dir_names_used;
            if (name_len > 0u) {
                ext4_memcpy(g_dir_names + g_dir_names_used, de + EXT4_DIR_HDR_SIZE, name_len);
            }
            g_dir_names[g_dir_names_used + name_len] = 0u;
            g_dir_names_used += name_len + 1u;
            g_dir_count++;
        }

        off += rec_len;
    }

    return (LONG)g_dir_count;
}

WASM_EXPORT DWORD ext4_dir_count(void) { return g_dir_count; }
WASM_EXPORT DWORD ext4_dir_has_csum_tail(void) { return g_dir_has_csum_tail; }
WASM_EXPORT DWORD ext4_dir_tail_csum(void) { return g_dir_tail_csum; }

WASM_EXPORT DWORD ext4_dir_entry_inode(DWORD idx) {
    if (idx >= g_dir_count) {
        return 0u;
    }
    return g_dir_entries[idx].inode;
}

WASM_EXPORT DWORD ext4_dir_entry_rec_len(DWORD idx) {
    if (idx >= g_dir_count) {
        return 0u;
    }
    return g_dir_entries[idx].rec_len;
}

WASM_EXPORT DWORD ext4_dir_entry_name_len(DWORD idx) {
    if (idx >= g_dir_count) {
        return 0u;
    }
    return g_dir_entries[idx].name_len;
}

WASM_EXPORT DWORD ext4_dir_entry_file_type(DWORD idx) {
    if (idx >= g_dir_count) {
        return 0u;
    }
    return g_dir_entries[idx].file_type;
}

WASM_EXPORT DWORD ext4_dir_entry_offset(DWORD idx) {
    if (idx >= g_dir_count) {
        return 0u;
    }
    return g_dir_entries[idx].offset;
}

WASM_EXPORT LONG ext4_dir_entry_name(DWORD idx, BYTE *out, DWORD cap) {
    DWORD nlen;
    DWORD noff;
    if (idx >= g_dir_count) {
        return EXT4_ERR_BAD_INDEX;
    }
    if (out == NULL) {
        return EXT4_ERR_NULL;
    }
    if (cap == 0u) {
        return EXT4_ERR_TRUNCATED;
    }
    nlen = g_dir_entries[idx].name_len;
    noff = g_dir_entries[idx].name_off;
    if (nlen >= cap) {
        nlen = cap - 1u;
    }
    if (nlen > 0u) {
        ext4_memcpy(out, g_dir_names + noff, nlen);
    }
    out[nlen] = 0u;
    return (LONG)nlen;
}
