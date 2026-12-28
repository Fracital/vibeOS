/*
 * Standalone freestanding wasm32 Linux SquashFS v4.0 on-disk parser and writer.
 *
 * Implements:
 *   1. SquashFS v4.0 96-byte superblock parser, validator, and writer
 *      (magic 0x73717368 "hsqs", inode_count, mod_time, block_size power-of-2
 *      4096..1048576, frag_entry_count, compression_id 1..6, block_log, flags,
 *      id_count, version 4.0, root_inode_ref, bytes_used, table offsets).
 *   2. Compression ID table and name lookup (gzip, lzma, lzo, xz, lz4, zstd)
 *      plus inode type name lookup (1..14).
 *   3. Inode reference (block_offset << 16 | inner_offset) encoder/decoder.
 *   4. Metadata block header (2-byte LE: size bits 0..14, uncompressed bit 15)
 *      and data block list word helpers (size bits 0..23, uncompressed bit 24).
 *   5. Base (16B), basic dir (32B), extended dir (40B), basic regular file
 *      (32B), and extended regular file (56B) inode header parsers.
 *   6. Directory header (12B) and directory entry (8B + name) parser/walker.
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
typedef int16_t  INT16;
typedef int32_t  INT32;

#define SQUASHFS_MODULE_VERSION         0x00010000u

/* ---- Status / error codes ---- */

#define SQUASHFS_OK                     0
#define SQUASHFS_ERR_NULL               (-1)
#define SQUASHFS_ERR_SIZE               (-2)
#define SQUASHFS_ERR_MAGIC              (-3)
#define SQUASHFS_ERR_VERSION            (-4)
#define SQUASHFS_ERR_BLOCK_SIZE         (-5)
#define SQUASHFS_ERR_BLOCK_LOG          (-6)
#define SQUASHFS_ERR_COMP               (-7)
#define SQUASHFS_ERR_BOUNDS             (-8)
#define SQUASHFS_ERR_FORMAT             (-9)
#define SQUASHFS_ERR_INODE_TYPE         (-10)
#define SQUASHFS_ERR_CAPACITY           (-11)

/* ---- On-disk constants (Linux fs/squashfs/squashfs_fs.h) ---- */

#define SQUASHFS_MAGIC                  0x73717368u /* "hsqs" in little-endian */
#define SQUASHFS_MAJOR                  4u
#define SQUASHFS_MINOR                  0u
#define SQUASHFS_SUPER_SIZE             96u

#define SQUASHFS_MIN_BLOCK_SIZE         4096u
#define SQUASHFS_MAX_BLOCK_SIZE         1048576u
#define SQUASHFS_MIN_BLOCK_LOG          12u
#define SQUASHFS_MAX_BLOCK_LOG          20u

#define SQUASHFS_METADATA_SIZE          8192u
#define SQUASHFS_METADATA_HDR_SIZE      2u
#define SQUASHFS_COMPRESSED_BIT         (1u << 15)
#define SQUASHFS_COMPRESSED_SIZE_MASK   0x7FFFu

#define SQUASHFS_COMPRESSED_BIT_BLOCK   (1u << 24)
#define SQUASHFS_DATA_SIZE_MASK         0x00FFFFFFu

#define SQUASHFS_INVALID_FRAG           0xFFFFFFFFu
#define SQUASHFS_INVALID_XATTR          0xFFFFFFFFu
#define SQUASHFS_INVALID_BLK            0xFFFFFFFFFFFFFFFFULL

#define SQUASHFS_MAX_DIR_ENTRIES        256u
#define SQUASHFS_NAME_LEN               256u

/* Compression IDs */
#define SQUASHFS_COMP_ZLIB              1u
#define SQUASHFS_COMP_LZMA              2u
#define SQUASHFS_COMP_LZO               3u
#define SQUASHFS_COMP_XZ                4u
#define SQUASHFS_COMP_LZ4               5u
#define SQUASHFS_COMP_ZSTD              6u

/* Superblock flags */
#define SQUASHFS_FLAG_NOI               0x0001u
#define SQUASHFS_FLAG_NOD               0x0002u
#define SQUASHFS_FLAG_CHECK             0x0004u
#define SQUASHFS_FLAG_NOF               0x0008u
#define SQUASHFS_FLAG_NO_FRAG           0x0010u
#define SQUASHFS_FLAG_ALWAYS_FRAG       0x0020u
#define SQUASHFS_FLAG_DUPLICATE         0x0040u
#define SQUASHFS_FLAG_EXPORT            0x0080u
#define SQUASHFS_FLAG_NOX               0x0100u
#define SQUASHFS_FLAG_NO_XATTR          0x0200u
#define SQUASHFS_FLAG_COMP_OPT          0x0400u
#define SQUASHFS_FLAG_NOID              0x0800u

/* Inode types */
#define SQUASHFS_DIR_TYPE               1u
#define SQUASHFS_REG_TYPE               2u
#define SQUASHFS_SYMLINK_TYPE           3u
#define SQUASHFS_BLKDEV_TYPE            4u
#define SQUASHFS_CHRDEV_TYPE            5u
#define SQUASHFS_FIFO_TYPE              6u
#define SQUASHFS_SOCKET_TYPE            7u
#define SQUASHFS_LDIR_TYPE              8u
#define SQUASHFS_LREG_TYPE              9u
#define SQUASHFS_LSYMLINK_TYPE          10u
#define SQUASHFS_LBLKDEV_TYPE           11u
#define SQUASHFS_LCHRDEV_TYPE           12u
#define SQUASHFS_LFIFO_TYPE             13u
#define SQUASHFS_LSOCKET_TYPE           14u

/* Fixed on-disk header sizes */
#define SQUASHFS_BASE_INODE_SIZE        16u
#define SQUASHFS_DIR_INODE_SIZE         32u
#define SQUASHFS_LDIR_INODE_SIZE        40u
#define SQUASHFS_REG_INODE_SIZE         32u
#define SQUASHFS_LREG_INODE_SIZE        56u
#define SQUASHFS_DIR_HEADER_SIZE        12u
#define SQUASHFS_DIR_ENTRY_SIZE         8u

/* Superblock field offsets */
#define SB_OFF_MAGIC                    0x00u
#define SB_OFF_INODES                   0x04u
#define SB_OFF_MKFS_TIME                0x08u
#define SB_OFF_BLOCK_SIZE               0x0Cu
#define SB_OFF_FRAGMENTS                0x10u
#define SB_OFF_COMPRESSION              0x14u
#define SB_OFF_BLOCK_LOG                0x16u
#define SB_OFF_FLAGS                    0x18u
#define SB_OFF_NO_IDS                   0x1Au
#define SB_OFF_MAJOR                    0x1Cu
#define SB_OFF_MINOR                    0x1Eu
#define SB_OFF_ROOT_INODE               0x20u
#define SB_OFF_BYTES_USED               0x28u
#define SB_OFF_ID_TABLE_START           0x30u
#define SB_OFF_XATTR_ID_TABLE_START     0x38u
#define SB_OFF_INODE_TABLE_START        0x40u
#define SB_OFF_DIRECTORY_TABLE_START    0x48u
#define SB_OFF_FRAGMENT_TABLE_START     0x50u
#define SB_OFF_LOOKUP_TABLE_START       0x58u

/* ---- Parsed structures (explicitly padded, natural alignment) ---- */

typedef struct {
    DWORD s_magic;
    DWORD inode_count;
    DWORD mod_time;
    DWORD block_size;
    DWORD frag_entry_count;
    WORD  compression_id;
    WORD  block_log;
    WORD  flags;
    WORD  id_count;
    WORD  s_major;
    WORD  s_minor;
    DWORD reserved_pad;
    QWORD root_inode_ref;
    QWORD bytes_used;
    QWORD id_table_start;
    QWORD xattr_id_table_start;
    QWORD inode_table_start;
    QWORD directory_table_start;
    QWORD fragment_table_start;
    QWORD lookup_table_start;
} SquashFsSuper;

typedef struct {
    WORD  inode_type;
    WORD  mode;
    WORD  uid;
    WORD  guid;
    DWORD mtime;
    DWORD inode_number;
} SquashFsBaseInode;

typedef struct {
    SquashFsBaseInode base;
    DWORD start_block;
    DWORD nlink;
    WORD  file_size;
    WORD  offset;
    DWORD parent_inode;
} SquashFsDirInode;

typedef struct {
    SquashFsBaseInode base;
    DWORD nlink;
    DWORD file_size;
    DWORD start_block;
    DWORD parent_inode;
    WORD  i_count;
    WORD  offset;
    DWORD xattr;
} SquashFsLDirInode;

typedef struct {
    SquashFsBaseInode base;
    DWORD start_block;
    DWORD fragment;
    DWORD offset;
    DWORD file_size;
    DWORD block_count;
} SquashFsRegInode;

typedef struct {
    SquashFsBaseInode base;
    QWORD start_block;
    QWORD file_size;
    QWORD sparse;
    DWORD nlink;
    DWORD fragment;
    DWORD offset;
    DWORD xattr;
    DWORD block_count;
    DWORD reserved_pad;
} SquashFsLRegInode;

typedef struct {
    DWORD count;
    DWORD start_block;
    DWORD inode_number;
} SquashFsDirHeader;

typedef struct {
    WORD  offset;
    INT16 inode_delta;
    WORD  type;
    WORD  name_len;
    DWORD inode_number;
    DWORD reserved_pad;
    QWORD inode_ref;
} SquashFsDirEntry;

typedef struct {
    DWORD inode_number;
    DWORD type;
    DWORD name_len;
    DWORD name_offset;
    QWORD inode_ref;
} SquashFsDirWalkEntry;

/* Static scratch buffer for JS/host callers (avoids wasm32 stack growth). */
#define SQUASHFS_STATIC_BUF_SIZE        16384u
static BYTE g_static_buf[SQUASHFS_STATIC_BUF_SIZE];

/* ---- Freestanding helpers ---- */

INTERNAL void sq_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0; i < len; i++) {
        p[i] = 0;
    }
}

INTERNAL void sq_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD sq_read_le16(const BYTE *p) {
    return (WORD)((DWORD)p[0] | ((DWORD)p[1] << 8));
}

INTERNAL DWORD sq_read_le32(const BYTE *p) {
    return (DWORD)p[0]
        | ((DWORD)p[1] << 8)
        | ((DWORD)p[2] << 16)
        | ((DWORD)p[3] << 24);
}

INTERNAL QWORD sq_read_le64(const BYTE *p) {
    return (QWORD)sq_read_le32(p) | ((QWORD)sq_read_le32(p + 4) << 32);
}

INTERNAL void sq_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void sq_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void sq_write_le64(BYTE *p, QWORD v) {
    sq_write_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    sq_write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFULL));
}

INTERNAL DWORD sq_str_len(const BYTE *s) {
    DWORD n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

INTERNAL const BYTE *sq_comp_name_ptr(DWORD comp_id) {
    switch (comp_id) {
        case SQUASHFS_COMP_ZLIB: return (const BYTE *)"gzip";
        case SQUASHFS_COMP_LZMA: return (const BYTE *)"lzma";
        case SQUASHFS_COMP_LZO:  return (const BYTE *)"lzo";
        case SQUASHFS_COMP_XZ:   return (const BYTE *)"xz";
        case SQUASHFS_COMP_LZ4:  return (const BYTE *)"lz4";
        case SQUASHFS_COMP_ZSTD: return (const BYTE *)"zstd";
        default:                 return NULL;
    }
}

INTERNAL const BYTE *sq_inode_type_name_ptr(DWORD inode_type) {
    switch (inode_type) {
        case SQUASHFS_DIR_TYPE:      return (const BYTE *)"dir";
        case SQUASHFS_REG_TYPE:      return (const BYTE *)"file";
        case SQUASHFS_SYMLINK_TYPE:  return (const BYTE *)"symlink";
        case SQUASHFS_BLKDEV_TYPE:   return (const BYTE *)"blkdev";
        case SQUASHFS_CHRDEV_TYPE:   return (const BYTE *)"chrdev";
        case SQUASHFS_FIFO_TYPE:     return (const BYTE *)"fifo";
        case SQUASHFS_SOCKET_TYPE:   return (const BYTE *)"socket";
        case SQUASHFS_LDIR_TYPE:     return (const BYTE *)"ldir";
        case SQUASHFS_LREG_TYPE:     return (const BYTE *)"lfile";
        case SQUASHFS_LSYMLINK_TYPE: return (const BYTE *)"lsymlink";
        case SQUASHFS_LBLKDEV_TYPE:  return (const BYTE *)"lblkdev";
        case SQUASHFS_LCHRDEV_TYPE:  return (const BYTE *)"lchrdev";
        case SQUASHFS_LFIFO_TYPE:    return (const BYTE *)"lfifo";
        case SQUASHFS_LSOCKET_TYPE:  return (const BYTE *)"lsocket";
        default:                     return NULL;
    }
}

INTERNAL DWORD sq_is_power_of_two(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

INTERNAL DWORD sq_log2_pow2(DWORD v) {
    DWORD shift = 0u;
    while (v > 1u) {
        v >>= 1;
        shift++;
    }
    return shift;
}

INTERNAL INT32 sq_validate_block_params(DWORD block_size, DWORD block_log) {
    if (block_size < SQUASHFS_MIN_BLOCK_SIZE ||
        block_size > SQUASHFS_MAX_BLOCK_SIZE ||
        !sq_is_power_of_two(block_size)) {
        return SQUASHFS_ERR_BLOCK_SIZE;
    }
    if (block_log < SQUASHFS_MIN_BLOCK_LOG ||
        block_log > SQUASHFS_MAX_BLOCK_LOG ||
        (1u << block_log) != block_size) {
        return SQUASHFS_ERR_BLOCK_LOG;
    }
    return SQUASHFS_OK;
}

INTERNAL DWORD sq_calc_file_blocks(QWORD file_size, DWORD block_size, DWORD fragment) {
    if (block_size == 0u) {
        return 0u;
    }
    if (file_size == 0ULL) {
        return 0u;
    }
    QWORD q_bs = (QWORD)block_size;
    if (fragment != SQUASHFS_INVALID_FRAG) {
        return (DWORD)(file_size / q_bs);
    }
    return (DWORD)((file_size + q_bs - 1ULL) / q_bs);
}

/* ---- Exported utilities ---- */

WASM_EXPORT DWORD squashfs_module_version(void) {
    return SQUASHFS_MODULE_VERSION;
}

WASM_EXPORT BYTE *squashfs_static_buf(void) {
    return g_static_buf;
}

WASM_EXPORT DWORD squashfs_static_buf_size(void) {
    return SQUASHFS_STATIC_BUF_SIZE;
}

/* Returns exact sizeof() for exported C structs so JS callers never guess layout. */
WASM_EXPORT DWORD squashfs_struct_size(DWORD which) {
    switch (which) {
        case 0u: return (DWORD)sizeof(SquashFsSuper);
        case 1u: return (DWORD)sizeof(SquashFsBaseInode);
        case 2u: return (DWORD)sizeof(SquashFsDirInode);
        case 3u: return (DWORD)sizeof(SquashFsLDirInode);
        case 4u: return (DWORD)sizeof(SquashFsRegInode);
        case 5u: return (DWORD)sizeof(SquashFsLRegInode);
        case 6u: return (DWORD)sizeof(SquashFsDirHeader);
        case 7u: return (DWORD)sizeof(SquashFsDirEntry);
        case 8u: return (DWORD)sizeof(SquashFsDirWalkEntry);
        default: return 0u;
    }
}

/* ---- Compression table and inode type names ---- */

WASM_EXPORT DWORD squashfs_compression_is_valid(DWORD comp_id) {
    return sq_comp_name_ptr(comp_id) != NULL ? 1u : 0u;
}

WASM_EXPORT DWORD squashfs_compression_name_len(DWORD comp_id) {
    const BYTE *name = sq_comp_name_ptr(comp_id);
    if (name == NULL) {
        return 0u;
    }
    return sq_str_len(name);
}

WASM_EXPORT INT32 squashfs_compression_name(DWORD comp_id, BYTE *out, DWORD out_cap) {
    const BYTE *name = sq_comp_name_ptr(comp_id);
    if (name == NULL) {
        return SQUASHFS_ERR_COMP;
    }
    if (out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    DWORD len = sq_str_len(name);
    if (out_cap < len + 1u) {
        return SQUASHFS_ERR_CAPACITY;
    }
    sq_copy(out, name, len);
    out[len] = 0;
    return (INT32)len;
}

WASM_EXPORT DWORD squashfs_inode_type_is_valid(DWORD inode_type) {
    return sq_inode_type_name_ptr(inode_type) != NULL ? 1u : 0u;
}

WASM_EXPORT INT32 squashfs_inode_type_name(DWORD inode_type, BYTE *out, DWORD out_cap) {
    const BYTE *name = sq_inode_type_name_ptr(inode_type);
    if (name == NULL) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    if (out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    DWORD len = sq_str_len(name);
    if (out_cap < len + 1u) {
        return SQUASHFS_ERR_CAPACITY;
    }
    sq_copy(out, name, len);
    out[len] = 0;
    return (INT32)len;
}

/* ---- Superblock parse / validate / write ---- */

WASM_EXPORT INT32 squashfs_sb_parse(const BYTE *buf, DWORD len, SquashFsSuper *out) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_SUPER_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }

    DWORD magic = sq_read_le32(buf + SB_OFF_MAGIC);
    if (magic != SQUASHFS_MAGIC) {
        return SQUASHFS_ERR_MAGIC;
    }

    WORD major = sq_read_le16(buf + SB_OFF_MAJOR);
    WORD minor = sq_read_le16(buf + SB_OFF_MINOR);
    if (major != SQUASHFS_MAJOR || minor != SQUASHFS_MINOR) {
        return SQUASHFS_ERR_VERSION;
    }

    DWORD block_size = sq_read_le32(buf + SB_OFF_BLOCK_SIZE);
    WORD block_log = sq_read_le16(buf + SB_OFF_BLOCK_LOG);
    INT32 blk_rc = sq_validate_block_params(block_size, (DWORD)block_log);
    if (blk_rc != SQUASHFS_OK) {
        return blk_rc;
    }

    WORD comp_id = sq_read_le16(buf + SB_OFF_COMPRESSION);
    if (sq_comp_name_ptr((DWORD)comp_id) == NULL) {
        return SQUASHFS_ERR_COMP;
    }

    QWORD bytes_used = sq_read_le64(buf + SB_OFF_BYTES_USED);
    if (bytes_used < (QWORD)SQUASHFS_SUPER_SIZE) {
        return SQUASHFS_ERR_FORMAT;
    }

    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsSuper));
    out->s_magic = magic;
    out->inode_count = sq_read_le32(buf + SB_OFF_INODES);
    out->mod_time = sq_read_le32(buf + SB_OFF_MKFS_TIME);
    out->block_size = block_size;
    out->frag_entry_count = sq_read_le32(buf + SB_OFF_FRAGMENTS);
    out->compression_id = comp_id;
    out->block_log = block_log;
    out->flags = sq_read_le16(buf + SB_OFF_FLAGS);
    out->id_count = sq_read_le16(buf + SB_OFF_NO_IDS);
    out->s_major = major;
    out->s_minor = minor;
    out->root_inode_ref = sq_read_le64(buf + SB_OFF_ROOT_INODE);
    out->bytes_used = bytes_used;
    out->id_table_start = sq_read_le64(buf + SB_OFF_ID_TABLE_START);
    out->xattr_id_table_start = sq_read_le64(buf + SB_OFF_XATTR_ID_TABLE_START);
    out->inode_table_start = sq_read_le64(buf + SB_OFF_INODE_TABLE_START);
    out->directory_table_start = sq_read_le64(buf + SB_OFF_DIRECTORY_TABLE_START);
    out->fragment_table_start = sq_read_le64(buf + SB_OFF_FRAGMENT_TABLE_START);
    out->lookup_table_start = sq_read_le64(buf + SB_OFF_LOOKUP_TABLE_START);
    return SQUASHFS_OK;
}

WASM_EXPORT INT32 squashfs_sb_validate(const BYTE *buf, DWORD len) {
    SquashFsSuper sb;
    return squashfs_sb_parse(buf, len, &sb);
}

WASM_EXPORT INT32 squashfs_sb_write(const SquashFsSuper *sb, BYTE *out, DWORD out_cap) {
    if (sb == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (out_cap < SQUASHFS_SUPER_SIZE) {
        return SQUASHFS_ERR_CAPACITY;
    }

    DWORD magic = sb->s_magic == 0u ? SQUASHFS_MAGIC : sb->s_magic;
    if (magic != SQUASHFS_MAGIC) {
        return SQUASHFS_ERR_MAGIC;
    }

    WORD major = sb->s_major == 0u ? (WORD)SQUASHFS_MAJOR : sb->s_major;
    WORD minor = sb->s_minor;
    if (major != SQUASHFS_MAJOR || minor != SQUASHFS_MINOR) {
        return SQUASHFS_ERR_VERSION;
    }

    DWORD block_size = sb->block_size;
    DWORD block_log = sb->block_log == 0u && sq_is_power_of_two(block_size)
        ? sq_log2_pow2(block_size)
        : (DWORD)sb->block_log;
    INT32 blk_rc = sq_validate_block_params(block_size, block_log);
    if (blk_rc != SQUASHFS_OK) {
        return blk_rc;
    }

    if (sq_comp_name_ptr((DWORD)sb->compression_id) == NULL) {
        return SQUASHFS_ERR_COMP;
    }

    if (sb->bytes_used < (QWORD)SQUASHFS_SUPER_SIZE) {
        return SQUASHFS_ERR_FORMAT;
    }

    sq_zero(out, SQUASHFS_SUPER_SIZE);
    sq_write_le32(out + SB_OFF_MAGIC, magic);
    sq_write_le32(out + SB_OFF_INODES, sb->inode_count);
    sq_write_le32(out + SB_OFF_MKFS_TIME, sb->mod_time);
    sq_write_le32(out + SB_OFF_BLOCK_SIZE, block_size);
    sq_write_le32(out + SB_OFF_FRAGMENTS, sb->frag_entry_count);
    sq_write_le16(out + SB_OFF_COMPRESSION, sb->compression_id);
    sq_write_le16(out + SB_OFF_BLOCK_LOG, (WORD)block_log);
    sq_write_le16(out + SB_OFF_FLAGS, sb->flags);
    sq_write_le16(out + SB_OFF_NO_IDS, sb->id_count);
    sq_write_le16(out + SB_OFF_MAJOR, major);
    sq_write_le16(out + SB_OFF_MINOR, minor);
    sq_write_le64(out + SB_OFF_ROOT_INODE, sb->root_inode_ref);
    sq_write_le64(out + SB_OFF_BYTES_USED, sb->bytes_used);
    sq_write_le64(out + SB_OFF_ID_TABLE_START, sb->id_table_start);
    sq_write_le64(out + SB_OFF_XATTR_ID_TABLE_START, sb->xattr_id_table_start);
    sq_write_le64(out + SB_OFF_INODE_TABLE_START, sb->inode_table_start);
    sq_write_le64(out + SB_OFF_DIRECTORY_TABLE_START, sb->directory_table_start);
    sq_write_le64(out + SB_OFF_FRAGMENT_TABLE_START, sb->fragment_table_start);
    sq_write_le64(out + SB_OFF_LOOKUP_TABLE_START, sb->lookup_table_start);
    return (INT32)SQUASHFS_SUPER_SIZE;
}

WASM_EXPORT DWORD squashfs_sb_flag_has(DWORD flags, DWORD mask) {
    return (flags & mask) != 0u ? 1u : 0u;
}

/* Raw-buffer superblock getters for zero-struct-overhead JS queries. */

WASM_EXPORT DWORD squashfs_sb_get_magic(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? sq_read_le32(buf + SB_OFF_MAGIC) : 0u;
}

WASM_EXPORT DWORD squashfs_sb_get_inode_count(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? sq_read_le32(buf + SB_OFF_INODES) : 0u;
}

WASM_EXPORT DWORD squashfs_sb_get_block_size(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? sq_read_le32(buf + SB_OFF_BLOCK_SIZE) : 0u;
}

WASM_EXPORT DWORD squashfs_sb_get_compression(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? (DWORD)sq_read_le16(buf + SB_OFF_COMPRESSION) : 0u;
}

WASM_EXPORT DWORD squashfs_sb_get_block_log(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? (DWORD)sq_read_le16(buf + SB_OFF_BLOCK_LOG) : 0u;
}

WASM_EXPORT DWORD squashfs_sb_get_flags(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? (DWORD)sq_read_le16(buf + SB_OFF_FLAGS) : 0u;
}

WASM_EXPORT QWORD squashfs_sb_get_root_inode_ref(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? sq_read_le64(buf + SB_OFF_ROOT_INODE) : 0ULL;
}

WASM_EXPORT QWORD squashfs_sb_get_bytes_used(const BYTE *buf, DWORD len) {
    return (buf != NULL && len >= SQUASHFS_SUPER_SIZE) ? sq_read_le64(buf + SB_OFF_BYTES_USED) : 0ULL;
}

/* ---- Inode reference encoder / decoder ---- */

WASM_EXPORT QWORD squashfs_inode_ref_block(QWORD ref) {
    return ref >> 16;
}

WASM_EXPORT DWORD squashfs_inode_ref_offset(QWORD ref) {
    return (DWORD)(ref & 0xFFFFULL);
}

WASM_EXPORT QWORD squashfs_inode_ref_make(QWORD block_offset, DWORD inner_offset) {
    return (block_offset << 16) | ((QWORD)inner_offset & 0xFFFFULL);
}

WASM_EXPORT DWORD squashfs_inode_ref_is_valid(QWORD ref) {
    return (ref & 0xFFFFULL) < (QWORD)SQUASHFS_METADATA_SIZE ? 1u : 0u;
}

/* ---- Metadata block header and data block word helpers ---- */

WASM_EXPORT DWORD squashfs_meta_hdr_size(DWORD raw_le16) {
    return raw_le16 & SQUASHFS_COMPRESSED_SIZE_MASK;
}

WASM_EXPORT DWORD squashfs_meta_hdr_is_uncompressed(DWORD raw_le16) {
    return (raw_le16 & SQUASHFS_COMPRESSED_BIT) != 0u ? 1u : 0u;
}

WASM_EXPORT INT32 squashfs_meta_hdr_parse(
    const BYTE *buf,
    DWORD len,
    DWORD *out_size,
    DWORD *out_uncompressed
) {
    if (buf == NULL || out_size == NULL || out_uncompressed == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_METADATA_HDR_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    WORD raw = sq_read_le16(buf);
    DWORD size = (DWORD)raw & SQUASHFS_COMPRESSED_SIZE_MASK;
    DWORD uncompressed = ((DWORD)raw & SQUASHFS_COMPRESSED_BIT) != 0u ? 1u : 0u;
    if (size == 0u || size > SQUASHFS_METADATA_SIZE) {
        return SQUASHFS_ERR_FORMAT;
    }
    *out_size = size;
    *out_uncompressed = uncompressed;
    return SQUASHFS_OK;
}

WASM_EXPORT INT32 squashfs_meta_hdr_write(
    DWORD size,
    DWORD uncompressed,
    BYTE *out,
    DWORD out_cap
) {
    if (out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (out_cap < SQUASHFS_METADATA_HDR_SIZE) {
        return SQUASHFS_ERR_CAPACITY;
    }
    if (size == 0u || size > SQUASHFS_METADATA_SIZE) {
        return SQUASHFS_ERR_FORMAT;
    }
    WORD raw = (WORD)((size & SQUASHFS_COMPRESSED_SIZE_MASK)
        | (uncompressed != 0u ? SQUASHFS_COMPRESSED_BIT : 0u));
    sq_write_le16(out, raw);
    return (INT32)SQUASHFS_METADATA_HDR_SIZE;
}

WASM_EXPORT DWORD squashfs_data_blk_size(DWORD raw_le32) {
    return raw_le32 & SQUASHFS_DATA_SIZE_MASK;
}

WASM_EXPORT DWORD squashfs_data_blk_is_uncompressed(DWORD raw_le32) {
    return (raw_le32 & SQUASHFS_COMPRESSED_BIT_BLOCK) != 0u ? 1u : 0u;
}

WASM_EXPORT DWORD squashfs_data_blk_is_sparse(DWORD raw_le32) {
    return raw_le32 == 0u ? 1u : 0u;
}

WASM_EXPORT DWORD squashfs_file_block_count(QWORD file_size, DWORD block_size, DWORD fragment) {
    return sq_calc_file_blocks(file_size, block_size, fragment);
}

/* ---- Inode header parsers ---- */

WASM_EXPORT INT32 squashfs_inode_base_parse(
    const BYTE *buf,
    DWORD len,
    SquashFsBaseInode *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_BASE_INODE_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    WORD itype = sq_read_le16(buf + 0x00u);
    if (sq_inode_type_name_ptr((DWORD)itype) == NULL) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    out->inode_type = itype;
    out->mode = sq_read_le16(buf + 0x02u);
    out->uid = sq_read_le16(buf + 0x04u);
    out->guid = sq_read_le16(buf + 0x06u);
    out->mtime = sq_read_le32(buf + 0x08u);
    out->inode_number = sq_read_le32(buf + 0x0Cu);
    return (INT32)SQUASHFS_BASE_INODE_SIZE;
}

WASM_EXPORT INT32 squashfs_inode_dir_parse(
    const BYTE *buf,
    DWORD len,
    SquashFsDirInode *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_DIR_INODE_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsDirInode));
    INT32 rc = squashfs_inode_base_parse(buf, len, &out->base);
    if (rc < 0) {
        return rc;
    }
    if (out->base.inode_type != SQUASHFS_DIR_TYPE) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    out->start_block = sq_read_le32(buf + 0x10u);
    out->nlink = sq_read_le32(buf + 0x14u);
    out->file_size = sq_read_le16(buf + 0x18u);
    out->offset = sq_read_le16(buf + 0x1Au);
    out->parent_inode = sq_read_le32(buf + 0x1Cu);
    return (INT32)SQUASHFS_DIR_INODE_SIZE;
}

WASM_EXPORT INT32 squashfs_inode_ldir_parse(
    const BYTE *buf,
    DWORD len,
    SquashFsLDirInode *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_LDIR_INODE_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsLDirInode));
    INT32 rc = squashfs_inode_base_parse(buf, len, &out->base);
    if (rc < 0) {
        return rc;
    }
    if (out->base.inode_type != SQUASHFS_LDIR_TYPE) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    out->nlink = sq_read_le32(buf + 0x10u);
    out->file_size = sq_read_le32(buf + 0x14u);
    out->start_block = sq_read_le32(buf + 0x18u);
    out->parent_inode = sq_read_le32(buf + 0x1Cu);
    out->i_count = sq_read_le16(buf + 0x20u);
    out->offset = sq_read_le16(buf + 0x22u);
    out->xattr = sq_read_le32(buf + 0x24u);
    return (INT32)SQUASHFS_LDIR_INODE_SIZE;
}

WASM_EXPORT INT32 squashfs_inode_reg_parse(
    const BYTE *buf,
    DWORD len,
    DWORD block_size,
    SquashFsRegInode *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_REG_INODE_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsRegInode));
    INT32 rc = squashfs_inode_base_parse(buf, len, &out->base);
    if (rc < 0) {
        return rc;
    }
    if (out->base.inode_type != SQUASHFS_REG_TYPE) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    out->start_block = sq_read_le32(buf + 0x10u);
    out->fragment = sq_read_le32(buf + 0x14u);
    out->offset = sq_read_le32(buf + 0x18u);
    out->file_size = sq_read_le32(buf + 0x1Cu);
    out->block_count = sq_calc_file_blocks((QWORD)out->file_size, block_size, out->fragment);
    return (INT32)SQUASHFS_REG_INODE_SIZE;
}

WASM_EXPORT INT32 squashfs_inode_lreg_parse(
    const BYTE *buf,
    DWORD len,
    DWORD block_size,
    SquashFsLRegInode *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_LREG_INODE_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsLRegInode));
    INT32 rc = squashfs_inode_base_parse(buf, len, &out->base);
    if (rc < 0) {
        return rc;
    }
    if (out->base.inode_type != SQUASHFS_LREG_TYPE) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    out->start_block = sq_read_le64(buf + 0x10u);
    out->file_size = sq_read_le64(buf + 0x18u);
    out->sparse = sq_read_le64(buf + 0x20u);
    out->nlink = sq_read_le32(buf + 0x28u);
    out->fragment = sq_read_le32(buf + 0x2Cu);
    out->offset = sq_read_le32(buf + 0x30u);
    out->xattr = sq_read_le32(buf + 0x34u);
    out->block_count = sq_calc_file_blocks(out->file_size, block_size, out->fragment);
    return (INT32)SQUASHFS_LREG_INODE_SIZE;
}

/* ---- Directory header and entry parser / walker ---- */

WASM_EXPORT INT32 squashfs_dir_header_parse(
    const BYTE *buf,
    DWORD len,
    SquashFsDirHeader *out
) {
    if (buf == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_DIR_HEADER_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    DWORD raw_count = sq_read_le32(buf + 0x00u);
    if (raw_count >= SQUASHFS_MAX_DIR_ENTRIES) {
        return SQUASHFS_ERR_FORMAT;
    }
    out->count = raw_count + 1u;
    out->start_block = sq_read_le32(buf + 0x04u);
    out->inode_number = sq_read_le32(buf + 0x08u);
    return (INT32)SQUASHFS_DIR_HEADER_SIZE;
}

WASM_EXPORT INT32 squashfs_dir_entry_parse(
    const BYTE *buf,
    DWORD len,
    const SquashFsDirHeader *hdr,
    SquashFsDirEntry *out,
    BYTE *name_out,
    DWORD name_cap
) {
    if (buf == NULL || hdr == NULL || out == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (len < SQUASHFS_DIR_ENTRY_SIZE) {
        return SQUASHFS_ERR_SIZE;
    }
    WORD offset = sq_read_le16(buf + 0x00u);
    INT16 delta = (INT16)sq_read_le16(buf + 0x02u);
    WORD type = sq_read_le16(buf + 0x04u);
    WORD raw_size = sq_read_le16(buf + 0x06u);
    DWORD name_len = (DWORD)raw_size + 1u;

    if (offset >= SQUASHFS_METADATA_SIZE) {
        return SQUASHFS_ERR_FORMAT;
    }
    if (name_len > SQUASHFS_NAME_LEN) {
        return SQUASHFS_ERR_FORMAT;
    }
    if (sq_inode_type_name_ptr((DWORD)type) == NULL) {
        return SQUASHFS_ERR_INODE_TYPE;
    }
    DWORD total = SQUASHFS_DIR_ENTRY_SIZE + name_len;
    if (len < total) {
        return SQUASHFS_ERR_BOUNDS;
    }
    if (name_out != NULL) {
        if (name_cap < name_len + 1u) {
            return SQUASHFS_ERR_CAPACITY;
        }
        sq_copy(name_out, buf + SQUASHFS_DIR_ENTRY_SIZE, name_len);
        name_out[name_len] = 0;
    }

    sq_zero((BYTE *)out, (DWORD)sizeof(SquashFsDirEntry));
    out->offset = offset;
    out->inode_delta = delta;
    out->type = type;
    out->name_len = (WORD)name_len;
    out->inode_number = (DWORD)((INT32)hdr->inode_number + (INT32)delta);
    out->inode_ref = ((QWORD)hdr->start_block << 16) | (QWORD)offset;
    return (INT32)total;
}

/* Walks sequential directory header + entry records in an uncompressed dir buffer. */
WASM_EXPORT INT32 squashfs_dir_walk(
    const BYTE *buf,
    DWORD len,
    DWORD max_entries,
    SquashFsDirWalkEntry *out_entries
) {
    if (buf == NULL) {
        return SQUASHFS_ERR_NULL;
    }
    if (max_entries > 0u && out_entries == NULL) {
        return SQUASHFS_ERR_NULL;
    }

    DWORD pos = 0u;
    DWORD total_entries = 0u;

    while (pos < len) {
        SquashFsDirHeader hdr;
        INT32 hrc = squashfs_dir_header_parse(buf + pos, len - pos, &hdr);
        if (hrc < 0) {
            return hrc;
        }
        pos += (DWORD)hrc;

        for (DWORD i = 0u; i < hdr.count; i++) {
            SquashFsDirEntry ent;
            INT32 erc = squashfs_dir_entry_parse(
                buf + pos,
                len - pos,
                &hdr,
                &ent,
                NULL,
                0u
            );
            if (erc < 0) {
                return erc;
            }
            if (out_entries != NULL && total_entries < max_entries) {
                SquashFsDirWalkEntry *dst = &out_entries[total_entries];
                dst->inode_number = ent.inode_number;
                dst->type = (DWORD)ent.type;
                dst->name_len = (DWORD)ent.name_len;
                dst->name_offset = pos + SQUASHFS_DIR_ENTRY_SIZE;
                dst->inode_ref = ent.inode_ref;
            }
            pos += (DWORD)erc;
            total_entries++;
        }
    }

    return (INT32)total_entries;
}

WASM_EXPORT INT32 squashfs_dir_count_entries(const BYTE *buf, DWORD len) {
    return squashfs_dir_walk(buf, len, 0u, NULL);
}
