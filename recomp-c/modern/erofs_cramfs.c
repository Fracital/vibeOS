/*
 * Standalone freestanding wasm32 Linux EROFS & CramFS superblock codec.
 *
 * Implements:
 *   1. Castagnoli CRC-32C (reflected poly 0x82F63B78) for EROFS superblocks.
 *   2. IEEE 802.3 CRC-32 (reflected poly 0xEDB88320) for CramFS images.
 *   3. EROFS superblock (128 bytes at offset 1024): encode, decode, validate,
 *      and checksum compute/verify (over sb length or 4096-1024).
 *   4. EROFS inode header (compact 32B vs extended 64B) & data layout
 *      classifier (FLAT_PLAIN, COMPRESSION_FULL, FLAT_INLINE,
 *      COMPRESSION_COMPACT, CHUNK_BASED), plus encode/decode helpers.
 *   5. CramFS superblock (76 bytes at offset 0 or 512): encode, decode,
 *      validate, flag inspection, and CRC-32 verifier.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - No 64-bit multiplication patterns that emit __multi3.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

#define EC_MODULE_VERSION               0x00010000u

/* ---- Status / error codes ---- */

#define EC_OK                           0
#define EC_ERR_NULL                     (-1)
#define EC_ERR_SIZE                     (-2)
#define EC_ERR_MAGIC                    (-3)
#define EC_ERR_CSUM                     (-4)
#define EC_ERR_BOUNDS                   (-5)
#define EC_ERR_FORMAT                   (-6)
#define EC_ERR_SIGNATURE                (-7)
#define EC_ERR_BLKSZ                    (-8)
#define EC_ERR_VERSION                  (-9)
#define EC_ERR_LAYOUT                   (-10)

/* ---- Static scratch buffer for JS interop (no malloc) ---- */

#define EC_SCRATCH_SIZE                 16384u
static BYTE g_scratch[EC_SCRATCH_SIZE];

/* ---- EROFS constants (Linux include/uapi/linux/erofs_fs.h) ---- */

#define EROFS_SUPER_OFFSET              1024u
#define EROFS_SUPER_SIZE                128u
#define EROFS_SUPER_MAGIC_V1            0xE0F5E1E2u
#define EROFS_DEFAULT_BLKSZ             4096u
#define EROFS_CSUM_DEFAULT_LEN          (EROFS_DEFAULT_BLKSZ - EROFS_SUPER_OFFSET)
#define EROFS_UUID_SIZE                 16u
#define EROFS_VOLUME_NAME_SIZE          16u
#define EROFS_INODE_COMPACT_SIZE        32u
#define EROFS_INODE_EXTENDED_SIZE       64u

/* EROFS superblock field offsets */
#define EROFS_SB_OFF_MAGIC              0x00u
#define EROFS_SB_OFF_CHECKSUM           0x04u
#define EROFS_SB_OFF_FEATURE_COMPAT     0x08u
#define EROFS_SB_OFF_BLKSZBITS          0x0Cu
#define EROFS_SB_OFF_SB_EXTSLOTS        0x0Du
#define EROFS_SB_OFF_ROOT_NID           0x0Eu
#define EROFS_SB_OFF_INOS_LO            0x10u
#define EROFS_SB_OFF_INOS_HI            0x14u
#define EROFS_SB_OFF_BUILD_TIME_LO      0x18u
#define EROFS_SB_OFF_BUILD_TIME_HI      0x1Cu
#define EROFS_SB_OFF_BUILD_TIME_NSEC    0x20u
#define EROFS_SB_OFF_BLOCKS             0x24u
#define EROFS_SB_OFF_META_BLKADDR       0x28u
#define EROFS_SB_OFF_XATTR_BLKADDR      0x2Cu
#define EROFS_SB_OFF_UUID               0x30u
#define EROFS_SB_OFF_VOLUME_NAME        0x40u
#define EROFS_SB_OFF_FEATURE_INCOMPAT   0x50u
#define EROFS_SB_OFF_COMPR_ALGS         0x54u
#define EROFS_SB_OFF_EXTRA_DEVICES      0x56u
#define EROFS_SB_OFF_DEVT_SLOTOFF       0x58u
#define EROFS_SB_OFF_DIRBLKBITS         0x5Au
#define EROFS_SB_OFF_XATTR_PREFIX_CNT   0x5Bu
#define EROFS_SB_OFF_XATTR_PREFIX_START 0x5Cu
#define EROFS_SB_OFF_PACKED_NID_LO      0x60u
#define EROFS_SB_OFF_PACKED_NID_HI      0x64u
#define EROFS_SB_OFF_XATTR_FILTER_RESV  0x68u
#define EROFS_SB_OFF_RESERVED           0x69u

/* EROFS feature flags */
#define EROFS_FEATURE_COMPAT_SB_CHKSUM      0x00000001u
#define EROFS_FEATURE_COMPAT_MTIME          0x00000002u
#define EROFS_FEATURE_COMPAT_XATTR_FILTER   0x00000004u

#define EROFS_FEATURE_INCOMPAT_ZERO_PADDING     0x00000001u
#define EROFS_FEATURE_INCOMPAT_COMPR_CFGS       0x00000002u
#define EROFS_FEATURE_INCOMPAT_BIG_PCLUSTER     0x00000002u
#define EROFS_FEATURE_INCOMPAT_CHUNKED_FILE     0x00000004u
#define EROFS_FEATURE_INCOMPAT_DEVICE_TABLE     0x00000008u
#define EROFS_FEATURE_INCOMPAT_COMPR_HEAD2      0x00000008u
#define EROFS_FEATURE_INCOMPAT_ZTAILPACKING     0x00000010u
#define EROFS_FEATURE_INCOMPAT_FRAGMENTS        0x00000020u
#define EROFS_FEATURE_INCOMPAT_DEDUPE           0x00000020u
#define EROFS_FEATURE_INCOMPAT_XATTR_PREFIXES   0x00000040u

/* EROFS compression algorithm bits */
#define EROFS_COMPR_ALG_LZ4             (1u << 0)
#define EROFS_COMPR_ALG_LZMA            (1u << 1)
#define EROFS_COMPR_ALG_DEFLATE         (1u << 2)
#define EROFS_COMPR_ALG_ZSTD            (1u << 3)

/* EROFS inode format bitfields */
#define EROFS_I_VERSION_BIT             0u
#define EROFS_I_VERSION_BITS            1u
#define EROFS_I_VERSION_MASK            0x0001u
#define EROFS_I_DATALAYOUT_BIT          1u
#define EROFS_I_DATALAYOUT_BITS         3u
#define EROFS_I_DATALAYOUT_MASK         0x0007u

#define EROFS_INODE_LAYOUT_COMPACT      0u
#define EROFS_INODE_LAYOUT_EXTENDED     1u

/* EROFS inode data layouts */
#define EROFS_INODE_FLAT_PLAIN          0u
#define EROFS_INODE_COMPRESSION_FULL    1u
#define EROFS_INODE_FLAT_INLINE         2u
#define EROFS_INODE_COMPRESSION_COMPACT 3u
#define EROFS_INODE_CHUNK_BASED         4u
#define EROFS_INODE_DATALAYOUT_MAX      5u

/* EROFS compact inode offsets (32 bytes) */
#define EROFS_IC_OFF_FORMAT             0x00u
#define EROFS_IC_OFF_XATTR_ICOUNT       0x02u
#define EROFS_IC_OFF_MODE               0x04u
#define EROFS_IC_OFF_NLINK              0x06u
#define EROFS_IC_OFF_SIZE               0x08u
#define EROFS_IC_OFF_RESERVED           0x0Cu
#define EROFS_IC_OFF_U                  0x10u
#define EROFS_IC_OFF_INO                0x14u
#define EROFS_IC_OFF_UID                0x18u
#define EROFS_IC_OFF_GID                0x1Au
#define EROFS_IC_OFF_RESERVED2          0x1Cu

/* EROFS extended inode offsets (64 bytes) */
#define EROFS_IE_OFF_FORMAT             0x00u
#define EROFS_IE_OFF_XATTR_ICOUNT       0x02u
#define EROFS_IE_OFF_MODE               0x04u
#define EROFS_IE_OFF_RESERVED           0x06u
#define EROFS_IE_OFF_SIZE_LO            0x08u
#define EROFS_IE_OFF_SIZE_HI            0x0Cu
#define EROFS_IE_OFF_U                  0x10u
#define EROFS_IE_OFF_INO                0x14u
#define EROFS_IE_OFF_UID                0x18u
#define EROFS_IE_OFF_GID                0x1Cu
#define EROFS_IE_OFF_MTIME_LO           0x20u
#define EROFS_IE_OFF_MTIME_HI           0x24u
#define EROFS_IE_OFF_MTIME_NSEC         0x28u
#define EROFS_IE_OFF_NLINK              0x2Cu
#define EROFS_IE_OFF_RESERVED2          0x30u

/* ---- CramFS constants (Linux include/uapi/linux/cramfs_fs.h) ---- */

#define CRAMFS_MAGIC                    0x28CD3D45u
#define CRAMFS_SUPER_SIZE               76u
#define CRAMFS_SUPER_OFFSET_PRIMARY     0u
#define CRAMFS_SUPER_OFFSET_ALT         512u
#define CRAMFS_SIGNATURE_LEN            16u
#define CRAMFS_NAME_LEN                 16u
#define CRAMFS_ROOT_INODE_LEN           12u

/* CramFS flags */
#define CRAMFS_FLAG_FSID_VERSION_2      0x00000001u
#define CRAMFS_FLAG_SORTED_DIRS         0x00000002u
#define CRAMFS_FLAG_HOLES               0x00000100u
#define CRAMFS_FLAG_WRONG_SIGNATURE     0x00000200u
#define CRAMFS_FLAG_SHIFTED_ROOT_OFFSET 0x00000400u
#define CRAMFS_FLAG_EXT_BLOCK_POINTERS  0x00000800u
#define CRAMFS_SUPPORTED_FLAGS          0x00000F03u

/* CramFS superblock field offsets */
#define CRAMFS_SB_OFF_MAGIC             0x00u
#define CRAMFS_SB_OFF_SIZE              0x04u
#define CRAMFS_SB_OFF_FLAGS             0x08u
#define CRAMFS_SB_OFF_FUTURE            0x0Cu
#define CRAMFS_SB_OFF_SIGNATURE         0x10u
#define CRAMFS_SB_OFF_FSID_CRC          0x20u
#define CRAMFS_SB_OFF_FSID_EDITION      0x24u
#define CRAMFS_SB_OFF_FSID_BLOCKS       0x28u
#define CRAMFS_SB_OFF_FSID_FILES        0x2Cu
#define CRAMFS_SB_OFF_NAME              0x30u
#define CRAMFS_SB_OFF_ROOT              0x40u

static const BYTE g_cramfs_signature[16] = {
    'C', 'o', 'm', 'p', 'r', 'e', 's', 's',
    'e', 'd', ' ', 'R', 'O', 'M', 'F', 'S'
};

/* ---- Decoded structs (all 32-bit fields, no 64-bit math) ---- */

typedef struct {
    DWORD magic;
    DWORD checksum;
    DWORD feature_compat;
    BYTE  blkszbits;
    BYTE  sb_extslots;
    WORD  root_nid;
    DWORD inos_lo;
    DWORD inos_hi;
    DWORD build_time_lo;
    DWORD build_time_hi;
    DWORD build_time_nsec;
    DWORD blocks;
    DWORD meta_blkaddr;
    DWORD xattr_blkaddr;
    BYTE  uuid[EROFS_UUID_SIZE];
    BYTE  volume_name[EROFS_VOLUME_NAME_SIZE];
    DWORD feature_incompat;
    WORD  compr_algs;
    WORD  extra_devices;
    WORD  devt_slotoff;
    BYTE  dirblkbits;
    BYTE  xattr_prefix_count;
    DWORD xattr_prefix_start;
    DWORD packed_nid_lo;
    DWORD packed_nid_hi;
} ErofsSuperblock;

typedef struct {
    DWORD version;
    DWORD datalayout;
    WORD  i_format;
    WORD  i_xattr_icount;
    WORD  i_mode;
    DWORD i_nlink;
    DWORD i_size_lo;
    DWORD i_size_hi;
    DWORD i_u;
    DWORD i_ino;
    DWORD i_uid;
    DWORD i_gid;
    DWORD i_mtime_lo;
    DWORD i_mtime_hi;
    DWORD i_mtime_nsec;
} ErofsInodeInfo;

typedef struct {
    DWORD magic;
    DWORD size;
    DWORD flags;
    DWORD future;
    BYTE  signature[CRAMFS_SIGNATURE_LEN];
    DWORD fsid_crc;
    DWORD fsid_edition;
    DWORD fsid_blocks;
    DWORD fsid_files;
    BYTE  name[CRAMFS_NAME_LEN];
    BYTE  root[CRAMFS_ROOT_INODE_LEN];
} CramfsSuperblock;

/* ---- Volatile byte helpers (prevent clang from emitting memcpy/memset) ---- */

INTERNAL void ec_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *v = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL void ec_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *vd = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        vd[i] = src[i];
    }
}

INTERNAL INT32 ec_cmp_bytes(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return (INT32)a[i] - (INT32)b[i];
        }
    }
    return 0;
}

/* ---- Little-endian load / store helpers ---- */

INTERNAL WORD ec_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD ec_read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void ec_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void ec_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- CRC-32C (Castagnoli, reflected poly 0x82F63B78) ---- */

#define CRC32C_POLY_REFLECTED 0x82F63B78u

static DWORD g_crc32c_table[256];
static BYTE  g_crc32c_ready = 0u;

INTERNAL void ec_init_crc32c(void) {
    DWORD i;
    if (g_crc32c_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD crc = i;
        DWORD j;
        for (j = 0u; j < 8u; j++) {
            if ((crc & 1u) != 0u) {
                crc = (crc >> 1) ^ CRC32C_POLY_REFLECTED;
            } else {
                crc >>= 1;
            }
        }
        g_crc32c_table[i] = crc;
    }
    g_crc32c_ready = 1u;
}

INTERNAL DWORD ec_crc32c_update(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    ec_init_crc32c();
    for (i = 0u; i < len; i++) {
        BYTE idx = (BYTE)((crc ^ (DWORD)data[i]) & 0xFFu);
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

INTERNAL DWORD ec_crc32c_calc(const BYTE *data, DWORD len) {
    return ec_crc32c_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/* ---- CRC-32 (IEEE 802.3, reflected poly 0xEDB88320) ---- */

#define CRC32_IEEE_POLY_REFLECTED 0xEDB88320u

static DWORD g_crc32_table[256];
static BYTE  g_crc32_ready = 0u;

INTERNAL void ec_init_crc32(void) {
    DWORD i;
    if (g_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD crc = i;
        DWORD j;
        for (j = 0u; j < 8u; j++) {
            if ((crc & 1u) != 0u) {
                crc = (crc >> 1) ^ CRC32_IEEE_POLY_REFLECTED;
            } else {
                crc >>= 1;
            }
        }
        g_crc32_table[i] = crc;
    }
    g_crc32_ready = 1u;
}

INTERNAL DWORD ec_crc32_update(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    ec_init_crc32();
    for (i = 0u; i < len; i++) {
        BYTE idx = (BYTE)((crc ^ (DWORD)data[i]) & 0xFFu);
        crc = (crc >> 8) ^ g_crc32_table[idx];
    }
    return crc;
}

INTERNAL DWORD ec_crc32_calc(const BYTE *data, DWORD len) {
    return ec_crc32_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/* ---- General exports ---- */

WASM_EXPORT DWORD erofs_cramfs_version(void) {
    return EC_MODULE_VERSION;
}

WASM_EXPORT DWORD erofs_cramfs_scratch_ptr(void) {
    return (DWORD)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT DWORD erofs_cramfs_scratch_size(void) {
    return EC_SCRATCH_SIZE;
}

WASM_EXPORT DWORD erofs_crc32c(const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return 0u;
    }
    return ec_crc32c_calc(data, len);
}

WASM_EXPORT DWORD erofs_crc32c_step(DWORD crc_in, const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return crc_in;
    }
    return ec_crc32c_update(crc_in, data, len);
}

WASM_EXPORT DWORD cramfs_crc32(const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return 0u;
    }
    return ec_crc32_calc(data, len);
}

WASM_EXPORT DWORD cramfs_crc32_step(DWORD crc_in, const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return crc_in;
    }
    return ec_crc32_update(crc_in, data, len);
}

/* ---- EROFS superblock codec ---- */

/*
 * Computes CRC-32C over buf[0..len) with the 4-byte checksum field at
 * EROFS_SB_OFF_CHECKSUM (offset 4) treated as zero.
 * Typical len is EROFS_SUPER_SIZE (128) or EROFS_CSUM_DEFAULT_LEN (3072).
 */
WASM_EXPORT DWORD erofs_sb_compute_checksum(const BYTE *buf, DWORD len) {
    static const BYTE zeros[4] = { 0u, 0u, 0u, 0u };
    DWORD crc;
    if (buf == NULL || len < EROFS_SUPER_SIZE) {
        return 0u;
    }
    crc = 0xFFFFFFFFu;
    crc = ec_crc32c_update(crc, buf, EROFS_SB_OFF_CHECKSUM);
    crc = ec_crc32c_update(crc, zeros, 4u);
    crc = ec_crc32c_update(crc, buf + EROFS_SB_OFF_CHECKSUM + 4u,
                           len - (EROFS_SB_OFF_CHECKSUM + 4u));
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT INT32 erofs_sb_verify_checksum(const BYTE *buf, DWORD len) {
    DWORD stored;
    DWORD computed;
    if (buf == NULL) {
        return EC_ERR_NULL;
    }
    if (len < EROFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    stored = ec_read_le32(buf + EROFS_SB_OFF_CHECKSUM);
    computed = erofs_sb_compute_checksum(buf, len);
    if (stored != computed) {
        return EC_ERR_CSUM;
    }
    return EC_OK;
}

WASM_EXPORT INT32 erofs_sb_decode(const BYTE *buf, DWORD len, ErofsSuperblock *out) {
    DWORD magic;
    BYTE blkszbits;
    if (buf == NULL || out == NULL) {
        return EC_ERR_NULL;
    }
    if (len < EROFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    magic = ec_read_le32(buf + EROFS_SB_OFF_MAGIC);
    if (magic != EROFS_SUPER_MAGIC_V1) {
        return EC_ERR_MAGIC;
    }
    blkszbits = buf[EROFS_SB_OFF_BLKSZBITS];
    if (blkszbits < 9u || blkszbits > 20u) {
        return EC_ERR_BLKSZ;
    }

    ec_zero_bytes((BYTE *)out, (DWORD)sizeof(ErofsSuperblock));
    out->magic = magic;
    out->checksum = ec_read_le32(buf + EROFS_SB_OFF_CHECKSUM);
    out->feature_compat = ec_read_le32(buf + EROFS_SB_OFF_FEATURE_COMPAT);
    out->blkszbits = blkszbits;
    out->sb_extslots = buf[EROFS_SB_OFF_SB_EXTSLOTS];
    out->root_nid = ec_read_le16(buf + EROFS_SB_OFF_ROOT_NID);
    out->inos_lo = ec_read_le32(buf + EROFS_SB_OFF_INOS_LO);
    out->inos_hi = ec_read_le32(buf + EROFS_SB_OFF_INOS_HI);
    out->build_time_lo = ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_LO);
    out->build_time_hi = ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_HI);
    out->build_time_nsec = ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_NSEC);
    out->blocks = ec_read_le32(buf + EROFS_SB_OFF_BLOCKS);
    out->meta_blkaddr = ec_read_le32(buf + EROFS_SB_OFF_META_BLKADDR);
    out->xattr_blkaddr = ec_read_le32(buf + EROFS_SB_OFF_XATTR_BLKADDR);
    ec_copy_bytes(out->uuid, buf + EROFS_SB_OFF_UUID, EROFS_UUID_SIZE);
    ec_copy_bytes(out->volume_name, buf + EROFS_SB_OFF_VOLUME_NAME, EROFS_VOLUME_NAME_SIZE);
    out->feature_incompat = ec_read_le32(buf + EROFS_SB_OFF_FEATURE_INCOMPAT);
    out->compr_algs = ec_read_le16(buf + EROFS_SB_OFF_COMPR_ALGS);
    out->extra_devices = ec_read_le16(buf + EROFS_SB_OFF_EXTRA_DEVICES);
    out->devt_slotoff = ec_read_le16(buf + EROFS_SB_OFF_DEVT_SLOTOFF);
    out->dirblkbits = buf[EROFS_SB_OFF_DIRBLKBITS];
    out->xattr_prefix_count = buf[EROFS_SB_OFF_XATTR_PREFIX_CNT];
    out->xattr_prefix_start = ec_read_le32(buf + EROFS_SB_OFF_XATTR_PREFIX_START);
    out->packed_nid_lo = ec_read_le32(buf + EROFS_SB_OFF_PACKED_NID_LO);
    out->packed_nid_hi = ec_read_le32(buf + EROFS_SB_OFF_PACKED_NID_HI);
    return EC_OK;
}

WASM_EXPORT INT32 erofs_sb_encode(const ErofsSuperblock *sb, BYTE *out, DWORD out_len) {
    DWORD csum;
    if (sb == NULL || out == NULL) {
        return EC_ERR_NULL;
    }
    if (out_len < EROFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    if (sb->blkszbits < 9u || sb->blkszbits > 20u) {
        return EC_ERR_BLKSZ;
    }

    ec_zero_bytes(out, out_len);
    ec_write_le32(out + EROFS_SB_OFF_MAGIC, EROFS_SUPER_MAGIC_V1);
    ec_write_le32(out + EROFS_SB_OFF_CHECKSUM, 0u);
    ec_write_le32(out + EROFS_SB_OFF_FEATURE_COMPAT, sb->feature_compat);
    out[EROFS_SB_OFF_BLKSZBITS] = sb->blkszbits;
    out[EROFS_SB_OFF_SB_EXTSLOTS] = sb->sb_extslots;
    ec_write_le16(out + EROFS_SB_OFF_ROOT_NID, sb->root_nid);
    ec_write_le32(out + EROFS_SB_OFF_INOS_LO, sb->inos_lo);
    ec_write_le32(out + EROFS_SB_OFF_INOS_HI, sb->inos_hi);
    ec_write_le32(out + EROFS_SB_OFF_BUILD_TIME_LO, sb->build_time_lo);
    ec_write_le32(out + EROFS_SB_OFF_BUILD_TIME_HI, sb->build_time_hi);
    ec_write_le32(out + EROFS_SB_OFF_BUILD_TIME_NSEC, sb->build_time_nsec);
    ec_write_le32(out + EROFS_SB_OFF_BLOCKS, sb->blocks);
    ec_write_le32(out + EROFS_SB_OFF_META_BLKADDR, sb->meta_blkaddr);
    ec_write_le32(out + EROFS_SB_OFF_XATTR_BLKADDR, sb->xattr_blkaddr);
    ec_copy_bytes(out + EROFS_SB_OFF_UUID, sb->uuid, EROFS_UUID_SIZE);
    ec_copy_bytes(out + EROFS_SB_OFF_VOLUME_NAME, sb->volume_name, EROFS_VOLUME_NAME_SIZE);
    ec_write_le32(out + EROFS_SB_OFF_FEATURE_INCOMPAT, sb->feature_incompat);
    ec_write_le16(out + EROFS_SB_OFF_COMPR_ALGS, sb->compr_algs);
    ec_write_le16(out + EROFS_SB_OFF_EXTRA_DEVICES, sb->extra_devices);
    ec_write_le16(out + EROFS_SB_OFF_DEVT_SLOTOFF, sb->devt_slotoff);
    out[EROFS_SB_OFF_DIRBLKBITS] = sb->dirblkbits;
    out[EROFS_SB_OFF_XATTR_PREFIX_CNT] = sb->xattr_prefix_count;
    ec_write_le32(out + EROFS_SB_OFF_XATTR_PREFIX_START, sb->xattr_prefix_start);
    ec_write_le32(out + EROFS_SB_OFF_PACKED_NID_LO, sb->packed_nid_lo);
    ec_write_le32(out + EROFS_SB_OFF_PACKED_NID_HI, sb->packed_nid_hi);

    if ((sb->feature_compat & EROFS_FEATURE_COMPAT_SB_CHKSUM) != 0u) {
        csum = erofs_sb_compute_checksum(out, out_len);
    } else {
        csum = sb->checksum;
    }
    ec_write_le32(out + EROFS_SB_OFF_CHECKSUM, csum);
    return (INT32)EROFS_SUPER_SIZE;
}

WASM_EXPORT INT32 erofs_sb_validate(const BYTE *buf, DWORD len, DWORD csum_len) {
    DWORD magic;
    BYTE blkszbits;
    DWORD feat_compat;
    if (buf == NULL) {
        return EC_ERR_NULL;
    }
    if (len < EROFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    magic = ec_read_le32(buf + EROFS_SB_OFF_MAGIC);
    if (magic != EROFS_SUPER_MAGIC_V1) {
        return EC_ERR_MAGIC;
    }
    blkszbits = buf[EROFS_SB_OFF_BLKSZBITS];
    if (blkszbits < 9u || blkszbits > 20u) {
        return EC_ERR_BLKSZ;
    }
    feat_compat = ec_read_le32(buf + EROFS_SB_OFF_FEATURE_COMPAT);
    if ((feat_compat & EROFS_FEATURE_COMPAT_SB_CHKSUM) != 0u) {
        DWORD check_len = (csum_len == 0u) ? EROFS_SUPER_SIZE : csum_len;
        if (check_len < EROFS_SUPER_SIZE || check_len > len) {
            return EC_ERR_BOUNDS;
        }
        return erofs_sb_verify_checksum(buf, check_len);
    }
    return EC_OK;
}

WASM_EXPORT DWORD erofs_sb_block_size(BYTE blkszbits) {
    if (blkszbits < 9u || blkszbits > 20u) {
        return 0u;
    }
    return 1u << (DWORD)blkszbits;
}

/* ---- Direct field readers for EROFS superblock ---- */

WASM_EXPORT DWORD erofs_sb_get_magic(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_MAGIC);
}

WASM_EXPORT DWORD erofs_sb_get_checksum(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_CHECKSUM);
}

WASM_EXPORT DWORD erofs_sb_get_feature_compat(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_FEATURE_COMPAT);
}

WASM_EXPORT DWORD erofs_sb_get_blkszbits(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)buf[EROFS_SB_OFF_BLKSZBITS];
}

WASM_EXPORT DWORD erofs_sb_get_sb_extslots(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)buf[EROFS_SB_OFF_SB_EXTSLOTS];
}

WASM_EXPORT DWORD erofs_sb_get_root_nid(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)ec_read_le16(buf + EROFS_SB_OFF_ROOT_NID);
}

WASM_EXPORT DWORD erofs_sb_get_inos_lo(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_INOS_LO);
}

WASM_EXPORT DWORD erofs_sb_get_inos_hi(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_INOS_HI);
}

WASM_EXPORT DWORD erofs_sb_get_build_time_lo(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_LO);
}

WASM_EXPORT DWORD erofs_sb_get_build_time_hi(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_HI);
}

WASM_EXPORT DWORD erofs_sb_get_build_time_nsec(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_BUILD_TIME_NSEC);
}

WASM_EXPORT DWORD erofs_sb_get_blocks(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_BLOCKS);
}

WASM_EXPORT DWORD erofs_sb_get_meta_blkaddr(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_META_BLKADDR);
}

WASM_EXPORT DWORD erofs_sb_get_xattr_blkaddr(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_XATTR_BLKADDR);
}

WASM_EXPORT DWORD erofs_sb_get_feature_incompat(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + EROFS_SB_OFF_FEATURE_INCOMPAT);
}

WASM_EXPORT DWORD erofs_sb_get_compr_algs(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)ec_read_le16(buf + EROFS_SB_OFF_COMPR_ALGS);
}

WASM_EXPORT DWORD erofs_sb_get_extra_devices(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)ec_read_le16(buf + EROFS_SB_OFF_EXTRA_DEVICES);
}

WASM_EXPORT DWORD erofs_sb_get_devt_slotoff(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < EROFS_SUPER_SIZE) return 0u;
    return (DWORD)ec_read_le16(buf + EROFS_SB_OFF_DEVT_SLOTOFF);
}

/* ---- EROFS inode header & data layout classifier ---- */

WASM_EXPORT DWORD erofs_inode_make_format(DWORD version, DWORD datalayout) {
    DWORD v = version & EROFS_I_VERSION_MASK;
    DWORD d = datalayout & EROFS_I_DATALAYOUT_MASK;
    return v | (d << EROFS_I_DATALAYOUT_BIT);
}

WASM_EXPORT DWORD erofs_inode_version(DWORD i_format) {
    return (i_format >> EROFS_I_VERSION_BIT) & EROFS_I_VERSION_MASK;
}

WASM_EXPORT DWORD erofs_inode_datalayout(DWORD i_format) {
    return (i_format >> EROFS_I_DATALAYOUT_BIT) & EROFS_I_DATALAYOUT_MASK;
}

WASM_EXPORT DWORD erofs_inode_header_size(DWORD i_format) {
    return (erofs_inode_version(i_format) == EROFS_INODE_LAYOUT_EXTENDED)
           ? EROFS_INODE_EXTENDED_SIZE
           : EROFS_INODE_COMPACT_SIZE;
}

WASM_EXPORT DWORD erofs_inode_is_valid_datalayout(DWORD datalayout) {
    return (datalayout < EROFS_INODE_DATALAYOUT_MAX) ? 1u : 0u;
}

WASM_EXPORT DWORD erofs_inode_is_compressed(DWORD i_format) {
    DWORD layout = erofs_inode_datalayout(i_format);
    return (layout == EROFS_INODE_COMPRESSION_FULL ||
            layout == EROFS_INODE_COMPRESSION_COMPACT) ? 1u : 0u;
}

WASM_EXPORT DWORD erofs_inode_is_inline(DWORD i_format) {
    return (erofs_inode_datalayout(i_format) == EROFS_INODE_FLAT_INLINE) ? 1u : 0u;
}

WASM_EXPORT DWORD erofs_inode_is_chunk_based(DWORD i_format) {
    return (erofs_inode_datalayout(i_format) == EROFS_INODE_CHUNK_BASED) ? 1u : 0u;
}

WASM_EXPORT DWORD erofs_inode_xattr_ibody_size(DWORD i_xattr_icount) {
    if (i_xattr_icount == 0u) {
        return 0u;
    }
    /* Linux EROFS formula: 12 + 4 * (i_xattr_icount - 1) */
    return 12u + ((i_xattr_icount - 1u) << 2);
}

WASM_EXPORT INT32 erofs_inode_decode(const BYTE *buf, DWORD len, ErofsInodeInfo *out) {
    WORD fmt;
    DWORD version;
    DWORD layout;
    if (buf == NULL || out == NULL) {
        return EC_ERR_NULL;
    }
    if (len < EROFS_INODE_COMPACT_SIZE) {
        return EC_ERR_SIZE;
    }
    fmt = ec_read_le16(buf + EROFS_IC_OFF_FORMAT);
    version = erofs_inode_version((DWORD)fmt);
    layout = erofs_inode_datalayout((DWORD)fmt);
    if (layout >= EROFS_INODE_DATALAYOUT_MAX) {
        return EC_ERR_LAYOUT;
    }

    ec_zero_bytes((BYTE *)out, (DWORD)sizeof(ErofsInodeInfo));
    out->version = version;
    out->datalayout = layout;
    out->i_format = fmt;
    out->i_xattr_icount = ec_read_le16(buf + EROFS_IC_OFF_XATTR_ICOUNT);
    out->i_mode = ec_read_le16(buf + EROFS_IC_OFF_MODE);

    if (version == EROFS_INODE_LAYOUT_COMPACT) {
        out->i_nlink = (DWORD)ec_read_le16(buf + EROFS_IC_OFF_NLINK);
        out->i_size_lo = ec_read_le32(buf + EROFS_IC_OFF_SIZE);
        out->i_size_hi = 0u;
        out->i_u = ec_read_le32(buf + EROFS_IC_OFF_U);
        out->i_ino = ec_read_le32(buf + EROFS_IC_OFF_INO);
        out->i_uid = (DWORD)ec_read_le16(buf + EROFS_IC_OFF_UID);
        out->i_gid = (DWORD)ec_read_le16(buf + EROFS_IC_OFF_GID);
        return (INT32)EROFS_INODE_COMPACT_SIZE;
    }

    if (len < EROFS_INODE_EXTENDED_SIZE) {
        return EC_ERR_SIZE;
    }
    out->i_size_lo = ec_read_le32(buf + EROFS_IE_OFF_SIZE_LO);
    out->i_size_hi = ec_read_le32(buf + EROFS_IE_OFF_SIZE_HI);
    out->i_u = ec_read_le32(buf + EROFS_IE_OFF_U);
    out->i_ino = ec_read_le32(buf + EROFS_IE_OFF_INO);
    out->i_uid = ec_read_le32(buf + EROFS_IE_OFF_UID);
    out->i_gid = ec_read_le32(buf + EROFS_IE_OFF_GID);
    out->i_mtime_lo = ec_read_le32(buf + EROFS_IE_OFF_MTIME_LO);
    out->i_mtime_hi = ec_read_le32(buf + EROFS_IE_OFF_MTIME_HI);
    out->i_mtime_nsec = ec_read_le32(buf + EROFS_IE_OFF_MTIME_NSEC);
    out->i_nlink = ec_read_le32(buf + EROFS_IE_OFF_NLINK);
    return (INT32)EROFS_INODE_EXTENDED_SIZE;
}

WASM_EXPORT INT32 erofs_inode_encode_compact(
    DWORD datalayout,
    DWORD xattr_icount,
    DWORD mode,
    DWORD nlink,
    DWORD size_lo,
    DWORD i_u,
    DWORD ino,
    DWORD uid,
    DWORD gid,
    BYTE *out,
    DWORD out_len
) {
    WORD fmt;
    if (out == NULL) {
        return EC_ERR_NULL;
    }
    if (out_len < EROFS_INODE_COMPACT_SIZE) {
        return EC_ERR_SIZE;
    }
    if (datalayout >= EROFS_INODE_DATALAYOUT_MAX) {
        return EC_ERR_LAYOUT;
    }
    ec_zero_bytes(out, EROFS_INODE_COMPACT_SIZE);
    fmt = (WORD)erofs_inode_make_format(EROFS_INODE_LAYOUT_COMPACT, datalayout);
    ec_write_le16(out + EROFS_IC_OFF_FORMAT, fmt);
    ec_write_le16(out + EROFS_IC_OFF_XATTR_ICOUNT, (WORD)(xattr_icount & 0xFFFFu));
    ec_write_le16(out + EROFS_IC_OFF_MODE, (WORD)(mode & 0xFFFFu));
    ec_write_le16(out + EROFS_IC_OFF_NLINK, (WORD)(nlink & 0xFFFFu));
    ec_write_le32(out + EROFS_IC_OFF_SIZE, size_lo);
    ec_write_le32(out + EROFS_IC_OFF_U, i_u);
    ec_write_le32(out + EROFS_IC_OFF_INO, ino);
    ec_write_le16(out + EROFS_IC_OFF_UID, (WORD)(uid & 0xFFFFu));
    ec_write_le16(out + EROFS_IC_OFF_GID, (WORD)(gid & 0xFFFFu));
    return (INT32)EROFS_INODE_COMPACT_SIZE;
}

WASM_EXPORT INT32 erofs_inode_encode_extended(
    DWORD datalayout,
    DWORD xattr_icount,
    DWORD mode,
    DWORD nlink,
    DWORD size_lo,
    DWORD size_hi,
    DWORD i_u,
    DWORD ino,
    DWORD uid,
    DWORD gid,
    DWORD mtime_lo,
    DWORD mtime_hi,
    DWORD mtime_nsec,
    BYTE *out,
    DWORD out_len
) {
    WORD fmt;
    if (out == NULL) {
        return EC_ERR_NULL;
    }
    if (out_len < EROFS_INODE_EXTENDED_SIZE) {
        return EC_ERR_SIZE;
    }
    if (datalayout >= EROFS_INODE_DATALAYOUT_MAX) {
        return EC_ERR_LAYOUT;
    }
    ec_zero_bytes(out, EROFS_INODE_EXTENDED_SIZE);
    fmt = (WORD)erofs_inode_make_format(EROFS_INODE_LAYOUT_EXTENDED, datalayout);
    ec_write_le16(out + EROFS_IE_OFF_FORMAT, fmt);
    ec_write_le16(out + EROFS_IE_OFF_XATTR_ICOUNT, (WORD)(xattr_icount & 0xFFFFu));
    ec_write_le16(out + EROFS_IE_OFF_MODE, (WORD)(mode & 0xFFFFu));
    ec_write_le32(out + EROFS_IE_OFF_SIZE_LO, size_lo);
    ec_write_le32(out + EROFS_IE_OFF_SIZE_HI, size_hi);
    ec_write_le32(out + EROFS_IE_OFF_U, i_u);
    ec_write_le32(out + EROFS_IE_OFF_INO, ino);
    ec_write_le32(out + EROFS_IE_OFF_UID, uid);
    ec_write_le32(out + EROFS_IE_OFF_GID, gid);
    ec_write_le32(out + EROFS_IE_OFF_MTIME_LO, mtime_lo);
    ec_write_le32(out + EROFS_IE_OFF_MTIME_HI, mtime_hi);
    ec_write_le32(out + EROFS_IE_OFF_MTIME_NSEC, mtime_nsec);
    ec_write_le32(out + EROFS_IE_OFF_NLINK, nlink);
    return (INT32)EROFS_INODE_EXTENDED_SIZE;
}

/* ---- CramFS superblock codec & CRC-32 verifier ---- */

WASM_EXPORT INT32 cramfs_sb_detect_offset(const BYTE *image, DWORD len) {
    if (image == NULL) {
        return EC_ERR_NULL;
    }
    if (len >= CRAMFS_SUPER_OFFSET_PRIMARY + CRAMFS_SUPER_SIZE) {
        if (ec_read_le32(image + CRAMFS_SUPER_OFFSET_PRIMARY) == CRAMFS_MAGIC) {
            return (INT32)CRAMFS_SUPER_OFFSET_PRIMARY;
        }
    }
    if (len >= CRAMFS_SUPER_OFFSET_ALT + CRAMFS_SUPER_SIZE) {
        if (ec_read_le32(image + CRAMFS_SUPER_OFFSET_ALT) == CRAMFS_MAGIC) {
            return (INT32)CRAMFS_SUPER_OFFSET_ALT;
        }
    }
    return EC_ERR_MAGIC;
}

WASM_EXPORT INT32 cramfs_sb_validate(const BYTE *buf, DWORD len) {
    DWORD magic;
    DWORD flags;
    if (buf == NULL) {
        return EC_ERR_NULL;
    }
    if (len < CRAMFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    magic = ec_read_le32(buf + CRAMFS_SB_OFF_MAGIC);
    if (magic != CRAMFS_MAGIC) {
        return EC_ERR_MAGIC;
    }
    flags = ec_read_le32(buf + CRAMFS_SB_OFF_FLAGS);
    if ((flags & CRAMFS_FLAG_WRONG_SIGNATURE) == 0u) {
        if (ec_cmp_bytes(buf + CRAMFS_SB_OFF_SIGNATURE,
                         g_cramfs_signature,
                         CRAMFS_SIGNATURE_LEN) != 0) {
            return EC_ERR_SIGNATURE;
        }
    }
    if (ec_read_le32(buf + CRAMFS_SB_OFF_SIZE) < CRAMFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    return EC_OK;
}

WASM_EXPORT INT32 cramfs_sb_decode(const BYTE *buf, DWORD len, CramfsSuperblock *out) {
    INT32 v;
    if (buf == NULL || out == NULL) {
        return EC_ERR_NULL;
    }
    v = cramfs_sb_validate(buf, len);
    if (v != EC_OK) {
        return v;
    }
    ec_zero_bytes((BYTE *)out, (DWORD)sizeof(CramfsSuperblock));
    out->magic = ec_read_le32(buf + CRAMFS_SB_OFF_MAGIC);
    out->size = ec_read_le32(buf + CRAMFS_SB_OFF_SIZE);
    out->flags = ec_read_le32(buf + CRAMFS_SB_OFF_FLAGS);
    out->future = ec_read_le32(buf + CRAMFS_SB_OFF_FUTURE);
    ec_copy_bytes(out->signature, buf + CRAMFS_SB_OFF_SIGNATURE, CRAMFS_SIGNATURE_LEN);
    out->fsid_crc = ec_read_le32(buf + CRAMFS_SB_OFF_FSID_CRC);
    out->fsid_edition = ec_read_le32(buf + CRAMFS_SB_OFF_FSID_EDITION);
    out->fsid_blocks = ec_read_le32(buf + CRAMFS_SB_OFF_FSID_BLOCKS);
    out->fsid_files = ec_read_le32(buf + CRAMFS_SB_OFF_FSID_FILES);
    ec_copy_bytes(out->name, buf + CRAMFS_SB_OFF_NAME, CRAMFS_NAME_LEN);
    ec_copy_bytes(out->root, buf + CRAMFS_SB_OFF_ROOT, CRAMFS_ROOT_INODE_LEN);
    return EC_OK;
}

WASM_EXPORT INT32 cramfs_sb_encode(const CramfsSuperblock *sb, BYTE *out, DWORD out_len) {
    if (sb == NULL || out == NULL) {
        return EC_ERR_NULL;
    }
    if (out_len < CRAMFS_SUPER_SIZE) {
        return EC_ERR_SIZE;
    }
    ec_zero_bytes(out, CRAMFS_SUPER_SIZE);
    ec_write_le32(out + CRAMFS_SB_OFF_MAGIC, CRAMFS_MAGIC);
    ec_write_le32(out + CRAMFS_SB_OFF_SIZE, sb->size);
    ec_write_le32(out + CRAMFS_SB_OFF_FLAGS, sb->flags);
    ec_write_le32(out + CRAMFS_SB_OFF_FUTURE, sb->future);
    ec_copy_bytes(out + CRAMFS_SB_OFF_SIGNATURE, g_cramfs_signature, CRAMFS_SIGNATURE_LEN);
    ec_write_le32(out + CRAMFS_SB_OFF_FSID_CRC, sb->fsid_crc);
    ec_write_le32(out + CRAMFS_SB_OFF_FSID_EDITION, sb->fsid_edition);
    ec_write_le32(out + CRAMFS_SB_OFF_FSID_BLOCKS, sb->fsid_blocks);
    ec_write_le32(out + CRAMFS_SB_OFF_FSID_FILES, sb->fsid_files);
    ec_copy_bytes(out + CRAMFS_SB_OFF_NAME, sb->name, CRAMFS_NAME_LEN);
    ec_copy_bytes(out + CRAMFS_SB_OFF_ROOT, sb->root, CRAMFS_ROOT_INODE_LEN);
    return (INT32)CRAMFS_SUPER_SIZE;
}

/*
 * Computes IEEE CRC-32 over a CramFS image with the 4-byte fsid.crc field
 * at (sb_offset + CRAMFS_SB_OFF_FSID_CRC) treated as zero.
 */
WASM_EXPORT DWORD cramfs_image_compute_crc32(const BYTE *image, DWORD len, DWORD sb_offset) {
    static const BYTE zeros[4] = { 0u, 0u, 0u, 0u };
    DWORD crc_off;
    DWORD crc;
    if (image == NULL || len < CRAMFS_SUPER_SIZE) {
        return 0u;
    }
    if (sb_offset > len - CRAMFS_SUPER_SIZE) {
        return 0u;
    }
    crc_off = sb_offset + CRAMFS_SB_OFF_FSID_CRC;
    crc = 0xFFFFFFFFu;
    if (crc_off > 0u) {
        crc = ec_crc32_update(crc, image, crc_off);
    }
    crc = ec_crc32_update(crc, zeros, 4u);
    if (crc_off + 4u < len) {
        crc = ec_crc32_update(crc, image + crc_off + 4u, len - (crc_off + 4u));
    }
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT INT32 cramfs_image_verify_crc32(const BYTE *image, DWORD len, DWORD sb_offset) {
    DWORD stored;
    DWORD computed;
    if (image == NULL) {
        return EC_ERR_NULL;
    }
    if (len < CRAMFS_SUPER_SIZE || sb_offset > len - CRAMFS_SUPER_SIZE) {
        return EC_ERR_BOUNDS;
    }
    stored = ec_read_le32(image + sb_offset + CRAMFS_SB_OFF_FSID_CRC);
    computed = cramfs_image_compute_crc32(image, len, sb_offset);
    if (stored != computed) {
        return EC_ERR_CSUM;
    }
    return EC_OK;
}

/* ---- Direct field readers for CramFS superblock ---- */

WASM_EXPORT DWORD cramfs_sb_get_magic(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_MAGIC);
}

WASM_EXPORT DWORD cramfs_sb_get_size(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_SIZE);
}

WASM_EXPORT DWORD cramfs_sb_get_flags(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FLAGS);
}

WASM_EXPORT DWORD cramfs_sb_get_future(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FUTURE);
}

WASM_EXPORT DWORD cramfs_sb_get_fsid_crc(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FSID_CRC);
}

WASM_EXPORT DWORD cramfs_sb_get_fsid_edition(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FSID_EDITION);
}

WASM_EXPORT DWORD cramfs_sb_get_fsid_blocks(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FSID_BLOCKS);
}

WASM_EXPORT DWORD cramfs_sb_get_fsid_files(const BYTE *buf, DWORD len) {
    if (buf == NULL || len < CRAMFS_SUPER_SIZE) return 0u;
    return ec_read_le32(buf + CRAMFS_SB_OFF_FSID_FILES);
}

WASM_EXPORT DWORD cramfs_sb_has_flag(DWORD flags, DWORD flag_bit) {
    return ((flags & flag_bit) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD cramfs_sb_has_unknown_flags(DWORD flags) {
    return ((flags & ~CRAMFS_SUPPORTED_FLAGS) != 0u) ? 1u : 0u;
}
