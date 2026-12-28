/*
 * Standalone freestanding wasm32 Linux Btrfs on-disk parser and verifier.
 *
 * Implements:
 *   1. Castagnoli CRC-32C (reflected poly 0x82F63B78, standard RFC 3720 /
 *      iSCSI and Btrfs checksum/hash helpers).
 *   2. Btrfs superblock parser (primary offset 65536, magic "_BHRfS_M",
 *      CRC-32C verification over bytes [0x20..0x1000), fsid, metadata_uuid,
 *      bytenr, flags, generation, root/chunk_root/log_root, total_bytes,
 *      bytes_used, sectorsize, nodesize, label, compat/compat_ro/incompat
 *      flags, dev_item summary).
 *   3. sys_chunk_array walker (btrfs_disk_key + btrfs_chunk + stripe list)
 *      with logical-to-physical mapping helper.
 *   4. Btrfs tree node header parser (csum, fsid, bytenr, flags,
 *      chunk_tree_uuid, generation, owner, nritems, level) with checksum
 *      verification over bytes [0x20..nodesize).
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

#define BTRFS_MODULE_VERSION            0x00010000u

/* ---- Status / error codes ---- */

#define BTRFS_OK                        0
#define BTRFS_ERR_NULL                  (-1)
#define BTRFS_ERR_SIZE                  (-2)
#define BTRFS_ERR_MAGIC                 (-3)
#define BTRFS_ERR_CSUM                  (-4)
#define BTRFS_ERR_BOUNDS                (-5)
#define BTRFS_ERR_FORMAT                (-6)
#define BTRFS_ERR_CAPACITY              (-7)
#define BTRFS_ERR_NOT_FOUND             (-8)
#define BTRFS_ERR_UNSUPPORTED           (-9)
#define BTRFS_ERR_INDEX                 (-10)

/* ---- On-disk constants ---- */

#define BTRFS_SUPER_INFO_OFFSET         65536ULL
#define BTRFS_SUPER_INFO_SIZE           4096u
#define BTRFS_CSUM_SIZE                 32u
#define BTRFS_FSID_SIZE                 16u
#define BTRFS_UUID_SIZE                 16u
#define BTRFS_LABEL_SIZE                256u
#define BTRFS_SYSTEM_CHUNK_ARRAY_SIZE   2048u
#define BTRFS_CSUM_OFFSET               0x20u

/* "_BHRfS_M" in little-endian u64 */
#define BTRFS_MAGIC                     0x4D5F53665248425FULL

/* Checksum types */
#define BTRFS_CSUM_TYPE_CRC32           0u
#define BTRFS_CSUM_TYPE_XXHASH          1u
#define BTRFS_CSUM_TYPE_SHA256          2u
#define BTRFS_CSUM_TYPE_BLAKE2          3u

/* Superblock field offsets */
#define SB_OFF_CSUM                     0x000u
#define SB_OFF_FSID                     0x020u
#define SB_OFF_BYTENR                   0x030u
#define SB_OFF_FLAGS                    0x038u
#define SB_OFF_MAGIC                    0x040u
#define SB_OFF_GENERATION               0x048u
#define SB_OFF_ROOT                     0x050u
#define SB_OFF_CHUNK_ROOT               0x058u
#define SB_OFF_LOG_ROOT                 0x060u
#define SB_OFF_LOG_ROOT_TRANSID         0x068u
#define SB_OFF_TOTAL_BYTES              0x070u
#define SB_OFF_BYTES_USED               0x078u
#define SB_OFF_ROOT_DIR_OBJECTID        0x080u
#define SB_OFF_NUM_DEVICES              0x088u
#define SB_OFF_SECTORSIZE               0x090u
#define SB_OFF_NODESIZE                 0x094u
#define SB_OFF_LEAFSIZE                 0x098u
#define SB_OFF_STRIPESIZE               0x09Cu
#define SB_OFF_SYS_CHUNK_ARRAY_SIZE     0x0A0u
#define SB_OFF_CHUNK_ROOT_GENERATION    0x0A4u
#define SB_OFF_COMPAT_FLAGS             0x0ACu
#define SB_OFF_COMPAT_RO_FLAGS          0x0B4u
#define SB_OFF_INCOMPAT_FLAGS           0x0BCu
#define SB_OFF_CSUM_TYPE                0x0C4u
#define SB_OFF_ROOT_LEVEL               0x0C6u
#define SB_OFF_CHUNK_ROOT_LEVEL         0x0C7u
#define SB_OFF_LOG_ROOT_LEVEL           0x0C8u
#define SB_OFF_DEV_ITEM                 0x0C9u
#define SB_OFF_LABEL                    0x12Bu
#define SB_OFF_CACHE_GENERATION         0x22Bu
#define SB_OFF_UUID_TREE_GENERATION     0x233u
#define SB_OFF_METADATA_UUID            0x23Bu
#define SB_OFF_SYS_CHUNK_ARRAY          0x32Bu

/* btrfs_dev_item relative offsets (size 98 bytes) */
#define DEV_ITEM_SIZE                   98u
#define DEV_OFF_DEVID                   0x00u
#define DEV_OFF_TOTAL_BYTES             0x08u
#define DEV_OFF_BYTES_USED              0x10u
#define DEV_OFF_IO_ALIGN                0x18u
#define DEV_OFF_IO_WIDTH                0x1Cu
#define DEV_OFF_SECTOR_SIZE             0x20u
#define DEV_OFF_TYPE                    0x24u
#define DEV_OFF_GENERATION              0x2Cu
#define DEV_OFF_START_OFFSET            0x34u
#define DEV_OFF_DEV_GROUP               0x3Cu
#define DEV_OFF_SEEK_SPEED              0x40u
#define DEV_OFF_BANDWIDTH               0x41u
#define DEV_OFF_UUID                    0x42u
#define DEV_OFF_FSID                    0x52u

/* btrfs_disk_key (17 bytes) */
#define BTRFS_DISK_KEY_SIZE             17u
#define KEY_OFF_OBJECTID                0x00u
#define KEY_OFF_TYPE                    0x08u
#define KEY_OFF_OFFSET                  0x09u

/* btrfs_chunk fixed header (48 bytes) */
#define BTRFS_CHUNK_SIZE                48u
#define CHUNK_OFF_LENGTH                0x00u
#define CHUNK_OFF_OWNER                 0x08u
#define CHUNK_OFF_STRIPE_LEN            0x10u
#define CHUNK_OFF_TYPE                  0x18u
#define CHUNK_OFF_IO_ALIGN              0x20u
#define CHUNK_OFF_IO_WIDTH              0x24u
#define CHUNK_OFF_SECTOR_SIZE           0x28u
#define CHUNK_OFF_NUM_STRIPES           0x2Cu
#define CHUNK_OFF_SUB_STRIPES           0x2Eu

/* btrfs_stripe (32 bytes) */
#define BTRFS_STRIPE_SIZE               32u
#define STRIPE_OFF_DEVID                0x00u
#define STRIPE_OFF_OFFSET               0x08u
#define STRIPE_OFF_DEV_UUID             0x10u

/* btrfs_header (101 bytes) */
#define BTRFS_HEADER_SIZE               101u
#define HDR_OFF_CSUM                    0x00u
#define HDR_OFF_FSID                    0x20u
#define HDR_OFF_BYTENR                  0x30u
#define HDR_OFF_FLAGS                   0x38u
#define HDR_OFF_CHUNK_TREE_UUID         0x40u
#define HDR_OFF_GENERATION              0x50u
#define HDR_OFF_OWNER                   0x58u
#define HDR_OFF_NRITEMS                 0x60u
#define HDR_OFF_LEVEL                   0x64u

/* Key types */
#define BTRFS_CHUNK_ITEM_KEY            228u
#define BTRFS_FIRST_CHUNK_TREE_OBJECTID 256ULL

/* Superblock incompat / compat_ro flags */
#define BTRFS_FEATURE_INCOMPAT_MIXED_BACKREF    (1ULL << 0)
#define BTRFS_FEATURE_INCOMPAT_DEFAULT_SUBVOL   (1ULL << 1)
#define BTRFS_FEATURE_INCOMPAT_MIXED_GROUPS     (1ULL << 2)
#define BTRFS_FEATURE_INCOMPAT_COMPRESS_LZO     (1ULL << 3)
#define BTRFS_FEATURE_INCOMPAT_COMPRESS_ZSTD    (1ULL << 4)
#define BTRFS_FEATURE_INCOMPAT_BIG_METADATA     (1ULL << 5)
#define BTRFS_FEATURE_INCOMPAT_EXTENDED_IREF    (1ULL << 6)
#define BTRFS_FEATURE_INCOMPAT_RAID56           (1ULL << 7)
#define BTRFS_FEATURE_INCOMPAT_SKINNY_METADATA  (1ULL << 8)
#define BTRFS_FEATURE_INCOMPAT_NO_HOLES         (1ULL << 9)
#define BTRFS_FEATURE_INCOMPAT_METADATA_UUID    (1ULL << 10)

#define BTRFS_FEATURE_COMPAT_RO_FREE_SPACE_TREE (1ULL << 0)
#define BTRFS_FEATURE_COMPAT_RO_FREE_SPACE_TREE_VALID (1ULL << 1)
#define BTRFS_FEATURE_COMPAT_RO_VERITY          (1ULL << 2)

/* Static parsing limits */
#define BTRFS_MAX_SYS_CHUNKS            32u
#define BTRFS_MAX_STRIPES_PER_CHUNK     16u
#define BTRFS_SCRATCH_SIZE              8192u

/* CRC-32C reflected polynomial (Castagnoli) */
#define CRC32C_POLY_REFLECTED           0x82F63B78u

/* ---- Freestanding byte helpers ---- */

INTERNAL void btrfs_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void btrfs_copy(void *dst, const void *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL INT32 btrfs_eq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL WORD rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD rd_le64(const BYTE *p) {
    return ((QWORD)rd_le32(p))
         | ((QWORD)rd_le32(p + 4) << 32);
}

INTERNAL DWORD btrfs_strnlen_c(const BYTE *s, DWORD max_len) {
    DWORD i = 0;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

/* ---- Static state ---- */

typedef struct {
    BYTE  valid;
    BYTE  csum_valid;
    WORD  csum_type;
    DWORD csum_stored;
    DWORD csum_computed;
    BYTE  csum_raw[BTRFS_CSUM_SIZE];
    BYTE  fsid[BTRFS_FSID_SIZE];
    BYTE  metadata_uuid[BTRFS_FSID_SIZE];
    QWORD bytenr;
    QWORD flags;
    QWORD magic;
    QWORD generation;
    QWORD root;
    QWORD chunk_root;
    QWORD log_root;
    QWORD log_root_transid;
    QWORD total_bytes;
    QWORD bytes_used;
    QWORD root_dir_objectid;
    QWORD num_devices;
    DWORD sectorsize;
    DWORD nodesize;
    DWORD leafsize;
    DWORD stripesize;
    DWORD sys_chunk_array_size;
    QWORD chunk_root_generation;
    QWORD compat_flags;
    QWORD compat_ro_flags;
    QWORD incompat_flags;
    BYTE  root_level;
    BYTE  chunk_root_level;
    BYTE  log_root_level;
    BYTE  label[BTRFS_LABEL_SIZE];
    QWORD cache_generation;
    QWORD uuid_tree_generation;
    /* Primary dev_item */
    QWORD dev_id;
    QWORD dev_total_bytes;
    QWORD dev_bytes_used;
    BYTE  dev_uuid[BTRFS_UUID_SIZE];
} BtrfsSuperState;

typedef struct {
    QWORD devid;
    QWORD offset;
    BYTE  dev_uuid[BTRFS_UUID_SIZE];
} BtrfsStripeInfo;

typedef struct {
    QWORD key_objectid;
    BYTE  key_type;
    QWORD key_offset;
    QWORD length;
    QWORD owner;
    QWORD stripe_len;
    QWORD type;
    DWORD io_align;
    DWORD io_width;
    DWORD sector_size;
    WORD  num_stripes;
    WORD  sub_stripes;
    WORD  stored_stripes;
    BtrfsStripeInfo stripes[BTRFS_MAX_STRIPES_PER_CHUNK];
} BtrfsSysChunkInfo;

typedef struct {
    BYTE  valid;
    BYTE  csum_valid;
    DWORD csum_stored;
    DWORD csum_computed;
    BYTE  csum_raw[BTRFS_CSUM_SIZE];
    BYTE  fsid[BTRFS_FSID_SIZE];
    BYTE  chunk_tree_uuid[BTRFS_UUID_SIZE];
    QWORD bytenr;
    QWORD flags;
    QWORD generation;
    QWORD owner;
    DWORD nritems;
    BYTE  level;
} BtrfsNodeState;

static DWORD             g_crc32c_table[256];
static BYTE              g_crc32c_ready = 0;
static BtrfsSuperState   g_sb;
static BtrfsSysChunkInfo g_chunks[BTRFS_MAX_SYS_CHUNKS];
static DWORD             g_chunk_count = 0;
static BtrfsNodeState    g_node;
static BYTE              g_scratch[BTRFS_SCRATCH_SIZE];

/* ---- Castagnoli CRC-32C ---- */

INTERNAL void ensure_crc32c_table(void) {
    DWORD i, j, c;
    if (g_crc32c_ready) {
        return;
    }
    for (i = 0; i < 256u; i++) {
        c = i;
        for (j = 0; j < 8u; j++) {
            if (c & 1u) {
                c = (c >> 1) ^ CRC32C_POLY_REFLECTED;
            } else {
                c >>= 1;
            }
        }
        g_crc32c_table[i] = c;
    }
    g_crc32c_ready = 1u;
}

WASM_EXPORT DWORD btrfs_module_version(void) {
    return BTRFS_MODULE_VERSION;
}

WASM_EXPORT BYTE *btrfs_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD btrfs_scratch_size(void) {
    return BTRFS_SCRATCH_SIZE;
}

WASM_EXPORT void btrfs_reset_state(void) {
    btrfs_zero(&g_sb, (DWORD)sizeof(g_sb));
    btrfs_zero(g_chunks, (DWORD)sizeof(g_chunks));
    g_chunk_count = 0u;
    btrfs_zero(&g_node, (DWORD)sizeof(g_node));
}

WASM_EXPORT DWORD btrfs_crc32c_raw(DWORD seed, const BYTE *data, DWORD len) {
    DWORD crc = seed;
    DWORD i;
    if (!data && len > 0u) {
        return crc;
    }
    ensure_crc32c_table();
    for (i = 0; i < len; i++) {
        crc = g_crc32c_table[(crc ^ (DWORD)data[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

WASM_EXPORT DWORD btrfs_crc32c_final(DWORD crc) {
    return ~crc;
}

WASM_EXPORT DWORD btrfs_crc32c(const BYTE *data, DWORD len) {
    return ~btrfs_crc32c_raw(0xFFFFFFFFu, data, len);
}

WASM_EXPORT INT32 btrfs_crc32c_verify(const BYTE *data, DWORD len, DWORD expected) {
    if (!data && len > 0u) {
        return BTRFS_ERR_NULL;
    }
    return (btrfs_crc32c(data, len) == expected) ? BTRFS_OK : BTRFS_ERR_CSUM;
}

/* Btrfs directory/xattr name hash uses crc32c seeded with ~1 and no final NOT. */
WASM_EXPORT DWORD btrfs_name_hash(const BYTE *data, DWORD len) {
    return btrfs_crc32c_raw(0xFFFFFFFEu, data, len);
}

/* ---- Superblock mirror offsets ---- */

WASM_EXPORT QWORD btrfs_sb_mirror_offset(DWORD index) {
    if (index == 0u) {
        return 65536ULL;
    }
    if (index == 1u) {
        return 67108864ULL;          /* 64 MiB */
    }
    if (index == 2u) {
        return 274877906944ULL;     /* 256 GiB */
    }
    if (index == 3u) {
        return 1125899906842624ULL; /* 1 PiB */
    }
    return 0ULL;
}

/* ---- Superblock parser ---- */

WASM_EXPORT INT32 btrfs_sb_is_valid_magic(const BYTE *sb_buf, DWORD sb_len) {
    if (!sb_buf) {
        return 0;
    }
    if (sb_len < (SB_OFF_MAGIC + 8u)) {
        return 0;
    }
    return (rd_le64(sb_buf + SB_OFF_MAGIC) == BTRFS_MAGIC) ? 1 : 0;
}

WASM_EXPORT INT32 btrfs_sb_verify_csum(const BYTE *sb_buf, DWORD sb_len) {
    WORD csum_type;
    DWORD stored, computed;
    if (!sb_buf) {
        return BTRFS_ERR_NULL;
    }
    if (sb_len < BTRFS_SUPER_INFO_SIZE) {
        return BTRFS_ERR_SIZE;
    }
    csum_type = rd_le16(sb_buf + SB_OFF_CSUM_TYPE);
    if (csum_type != BTRFS_CSUM_TYPE_CRC32) {
        return BTRFS_ERR_UNSUPPORTED;
    }
    stored = rd_le32(sb_buf + SB_OFF_CSUM);
    computed = btrfs_crc32c(sb_buf + BTRFS_CSUM_OFFSET, BTRFS_SUPER_INFO_SIZE - BTRFS_CSUM_OFFSET);
    return (stored == computed) ? BTRFS_OK : BTRFS_ERR_CSUM;
}

WASM_EXPORT INT32 btrfs_sb_parse(const BYTE *sb_buf, DWORD sb_len) {
    QWORD magic;
    DWORD sys_arr_sz;
    if (!sb_buf) {
        return BTRFS_ERR_NULL;
    }
    if (sb_len < BTRFS_SUPER_INFO_SIZE) {
        return BTRFS_ERR_SIZE;
    }
    magic = rd_le64(sb_buf + SB_OFF_MAGIC);
    if (magic != BTRFS_MAGIC) {
        btrfs_zero(&g_sb, (DWORD)sizeof(g_sb));
        return BTRFS_ERR_MAGIC;
    }

    btrfs_zero(&g_sb, (DWORD)sizeof(g_sb));
    btrfs_copy(g_sb.csum_raw, sb_buf + SB_OFF_CSUM, BTRFS_CSUM_SIZE);
    btrfs_copy(g_sb.fsid, sb_buf + SB_OFF_FSID, BTRFS_FSID_SIZE);
    btrfs_copy(g_sb.metadata_uuid, sb_buf + SB_OFF_METADATA_UUID, BTRFS_FSID_SIZE);

    g_sb.bytenr                = rd_le64(sb_buf + SB_OFF_BYTENR);
    g_sb.flags                 = rd_le64(sb_buf + SB_OFF_FLAGS);
    g_sb.magic                 = magic;
    g_sb.generation            = rd_le64(sb_buf + SB_OFF_GENERATION);
    g_sb.root                  = rd_le64(sb_buf + SB_OFF_ROOT);
    g_sb.chunk_root            = rd_le64(sb_buf + SB_OFF_CHUNK_ROOT);
    g_sb.log_root              = rd_le64(sb_buf + SB_OFF_LOG_ROOT);
    g_sb.log_root_transid      = rd_le64(sb_buf + SB_OFF_LOG_ROOT_TRANSID);
    g_sb.total_bytes           = rd_le64(sb_buf + SB_OFF_TOTAL_BYTES);
    g_sb.bytes_used            = rd_le64(sb_buf + SB_OFF_BYTES_USED);
    g_sb.root_dir_objectid     = rd_le64(sb_buf + SB_OFF_ROOT_DIR_OBJECTID);
    g_sb.num_devices           = rd_le64(sb_buf + SB_OFF_NUM_DEVICES);
    g_sb.sectorsize            = rd_le32(sb_buf + SB_OFF_SECTORSIZE);
    g_sb.nodesize              = rd_le32(sb_buf + SB_OFF_NODESIZE);
    g_sb.leafsize              = rd_le32(sb_buf + SB_OFF_LEAFSIZE);
    g_sb.stripesize            = rd_le32(sb_buf + SB_OFF_STRIPESIZE);
    sys_arr_sz                 = rd_le32(sb_buf + SB_OFF_SYS_CHUNK_ARRAY_SIZE);
    g_sb.sys_chunk_array_size  = sys_arr_sz;
    g_sb.chunk_root_generation = rd_le64(sb_buf + SB_OFF_CHUNK_ROOT_GENERATION);
    g_sb.compat_flags          = rd_le64(sb_buf + SB_OFF_COMPAT_FLAGS);
    g_sb.compat_ro_flags       = rd_le64(sb_buf + SB_OFF_COMPAT_RO_FLAGS);
    g_sb.incompat_flags        = rd_le64(sb_buf + SB_OFF_INCOMPAT_FLAGS);
    g_sb.csum_type             = rd_le16(sb_buf + SB_OFF_CSUM_TYPE);
    g_sb.root_level            = sb_buf[SB_OFF_ROOT_LEVEL];
    g_sb.chunk_root_level      = sb_buf[SB_OFF_CHUNK_ROOT_LEVEL];
    g_sb.log_root_level        = sb_buf[SB_OFF_LOG_ROOT_LEVEL];
    btrfs_copy(g_sb.label, sb_buf + SB_OFF_LABEL, BTRFS_LABEL_SIZE);
    g_sb.cache_generation      = rd_le64(sb_buf + SB_OFF_CACHE_GENERATION);
    g_sb.uuid_tree_generation  = rd_le64(sb_buf + SB_OFF_UUID_TREE_GENERATION);

    g_sb.dev_id          = rd_le64(sb_buf + SB_OFF_DEV_ITEM + DEV_OFF_DEVID);
    g_sb.dev_total_bytes = rd_le64(sb_buf + SB_OFF_DEV_ITEM + DEV_OFF_TOTAL_BYTES);
    g_sb.dev_bytes_used  = rd_le64(sb_buf + SB_OFF_DEV_ITEM + DEV_OFF_BYTES_USED);
    btrfs_copy(g_sb.dev_uuid, sb_buf + SB_OFF_DEV_ITEM + DEV_OFF_UUID, BTRFS_UUID_SIZE);

    g_sb.csum_stored = rd_le32(sb_buf + SB_OFF_CSUM);
    if (g_sb.csum_type == BTRFS_CSUM_TYPE_CRC32) {
        g_sb.csum_computed = btrfs_crc32c(sb_buf + BTRFS_CSUM_OFFSET,
                                          BTRFS_SUPER_INFO_SIZE - BTRFS_CSUM_OFFSET);
        g_sb.csum_valid = (g_sb.csum_stored == g_sb.csum_computed) ? 1u : 0u;
    } else {
        g_sb.csum_computed = 0u;
        g_sb.csum_valid = 0u;
    }

    if (sys_arr_sz > BTRFS_SYSTEM_CHUNK_ARRAY_SIZE) {
        return BTRFS_ERR_BOUNDS;
    }

    g_sb.valid = 1u;
    if (g_sb.csum_type == BTRFS_CSUM_TYPE_CRC32 && !g_sb.csum_valid) {
        return BTRFS_ERR_CSUM;
    }
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_sb_parse_at(const BYTE *disk_buf, DWORD disk_len, QWORD offset) {
    if (!disk_buf) {
        return BTRFS_ERR_NULL;
    }
    if (offset > (QWORD)disk_len || ((QWORD)disk_len - offset) < (QWORD)BTRFS_SUPER_INFO_SIZE) {
        return BTRFS_ERR_BOUNDS;
    }
    return btrfs_sb_parse(disk_buf + (DWORD)offset, disk_len - (DWORD)offset);
}

WASM_EXPORT INT32 btrfs_sb_is_valid(void) { return (INT32)g_sb.valid; }
WASM_EXPORT INT32 btrfs_sb_is_csum_valid(void) { return (INT32)g_sb.csum_valid; }
WASM_EXPORT DWORD btrfs_sb_get_csum_type(void) { return (DWORD)g_sb.csum_type; }
WASM_EXPORT DWORD btrfs_sb_get_csum_stored(void) { return g_sb.csum_stored; }
WASM_EXPORT DWORD btrfs_sb_get_csum_computed(void) { return g_sb.csum_computed; }
WASM_EXPORT QWORD btrfs_sb_get_bytenr(void) { return g_sb.bytenr; }
WASM_EXPORT QWORD btrfs_sb_get_flags(void) { return g_sb.flags; }
WASM_EXPORT QWORD btrfs_sb_get_generation(void) { return g_sb.generation; }
WASM_EXPORT QWORD btrfs_sb_get_root(void) { return g_sb.root; }
WASM_EXPORT QWORD btrfs_sb_get_chunk_root(void) { return g_sb.chunk_root; }
WASM_EXPORT QWORD btrfs_sb_get_log_root(void) { return g_sb.log_root; }
WASM_EXPORT QWORD btrfs_sb_get_log_root_transid(void) { return g_sb.log_root_transid; }
WASM_EXPORT QWORD btrfs_sb_get_total_bytes(void) { return g_sb.total_bytes; }
WASM_EXPORT QWORD btrfs_sb_get_bytes_used(void) { return g_sb.bytes_used; }
WASM_EXPORT QWORD btrfs_sb_get_root_dir_objectid(void) { return g_sb.root_dir_objectid; }
WASM_EXPORT QWORD btrfs_sb_get_num_devices(void) { return g_sb.num_devices; }
WASM_EXPORT DWORD btrfs_sb_get_sectorsize(void) { return g_sb.sectorsize; }
WASM_EXPORT DWORD btrfs_sb_get_nodesize(void) { return g_sb.nodesize; }
WASM_EXPORT DWORD btrfs_sb_get_stripesize(void) { return g_sb.stripesize; }
WASM_EXPORT DWORD btrfs_sb_get_sys_chunk_array_size(void) { return g_sb.sys_chunk_array_size; }
WASM_EXPORT QWORD btrfs_sb_get_chunk_root_generation(void) { return g_sb.chunk_root_generation; }
WASM_EXPORT QWORD btrfs_sb_get_compat_flags(void) { return g_sb.compat_flags; }
WASM_EXPORT QWORD btrfs_sb_get_compat_ro_flags(void) { return g_sb.compat_ro_flags; }
WASM_EXPORT QWORD btrfs_sb_get_incompat_flags(void) { return g_sb.incompat_flags; }
WASM_EXPORT DWORD btrfs_sb_get_root_level(void) { return (DWORD)g_sb.root_level; }
WASM_EXPORT DWORD btrfs_sb_get_chunk_root_level(void) { return (DWORD)g_sb.chunk_root_level; }
WASM_EXPORT DWORD btrfs_sb_get_log_root_level(void) { return (DWORD)g_sb.log_root_level; }
WASM_EXPORT QWORD btrfs_sb_get_cache_generation(void) { return g_sb.cache_generation; }
WASM_EXPORT QWORD btrfs_sb_get_uuid_tree_generation(void) { return g_sb.uuid_tree_generation; }
WASM_EXPORT QWORD btrfs_sb_get_dev_item_devid(void) { return g_sb.dev_id; }
WASM_EXPORT QWORD btrfs_sb_get_dev_item_total_bytes(void) { return g_sb.dev_total_bytes; }
WASM_EXPORT QWORD btrfs_sb_get_dev_item_bytes_used(void) { return g_sb.dev_bytes_used; }

WASM_EXPORT INT32 btrfs_sb_has_incompat(QWORD flag) {
    return ((g_sb.incompat_flags & flag) != 0ULL) ? 1 : 0;
}

WASM_EXPORT INT32 btrfs_sb_has_compat_ro(QWORD flag) {
    return ((g_sb.compat_ro_flags & flag) != 0ULL) ? 1 : 0;
}

WASM_EXPORT INT32 btrfs_sb_get_fsid(BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    btrfs_copy(out16, g_sb.fsid, BTRFS_FSID_SIZE);
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_sb_get_metadata_uuid(BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    if ((g_sb.incompat_flags & BTRFS_FEATURE_INCOMPAT_METADATA_UUID) != 0ULL) {
        btrfs_copy(out16, g_sb.metadata_uuid, BTRFS_FSID_SIZE);
    } else {
        btrfs_copy(out16, g_sb.fsid, BTRFS_FSID_SIZE);
    }
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_sb_get_dev_item_uuid(BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    btrfs_copy(out16, g_sb.dev_uuid, BTRFS_UUID_SIZE);
    return BTRFS_OK;
}

WASM_EXPORT DWORD btrfs_sb_get_label(BYTE *out, DWORD max_len) {
    DWORD len = btrfs_strnlen_c(g_sb.label, BTRFS_LABEL_SIZE);
    if (!out || max_len == 0u) {
        return len;
    }
    if (len >= max_len) {
        len = max_len - 1u;
    }
    btrfs_copy(out, g_sb.label, len);
    out[len] = 0u;
    return len;
}

/* ---- sys_chunk_array walker ---- */

WASM_EXPORT INT32 btrfs_sys_chunks_parse(const BYTE *arr, DWORD arr_len) {
    DWORD pos = 0u;
    btrfs_zero(g_chunks, (DWORD)sizeof(g_chunks));
    g_chunk_count = 0u;

    if (!arr) {
        return BTRFS_ERR_NULL;
    }
    if (arr_len > BTRFS_SYSTEM_CHUNK_ARRAY_SIZE) {
        return BTRFS_ERR_BOUNDS;
    }

    while (pos < arr_len) {
        BtrfsSysChunkInfo *c;
        const BYTE *kp;
        const BYTE *cp;
        DWORD stripes_bytes;
        WORD num_stripes, s;

        if ((arr_len - pos) < (BTRFS_DISK_KEY_SIZE + BTRFS_CHUNK_SIZE)) {
            return BTRFS_ERR_FORMAT;
        }
        if (g_chunk_count >= BTRFS_MAX_SYS_CHUNKS) {
            return BTRFS_ERR_CAPACITY;
        }

        kp = arr + pos;
        cp = kp + BTRFS_DISK_KEY_SIZE;
        num_stripes = rd_le16(cp + CHUNK_OFF_NUM_STRIPES);
        if (num_stripes == 0u) {
            return BTRFS_ERR_FORMAT;
        }

        stripes_bytes = (DWORD)num_stripes * BTRFS_STRIPE_SIZE;
        if ((arr_len - pos) < (BTRFS_DISK_KEY_SIZE + BTRFS_CHUNK_SIZE + stripes_bytes)) {
            return BTRFS_ERR_BOUNDS;
        }

        c = &g_chunks[g_chunk_count];
        c->key_objectid = rd_le64(kp + KEY_OFF_OBJECTID);
        c->key_type     = kp[KEY_OFF_TYPE];
        c->key_offset   = rd_le64(kp + KEY_OFF_OFFSET);

        c->length       = rd_le64(cp + CHUNK_OFF_LENGTH);
        c->owner        = rd_le64(cp + CHUNK_OFF_OWNER);
        c->stripe_len   = rd_le64(cp + CHUNK_OFF_STRIPE_LEN);
        c->type         = rd_le64(cp + CHUNK_OFF_TYPE);
        c->io_align     = rd_le32(cp + CHUNK_OFF_IO_ALIGN);
        c->io_width     = rd_le32(cp + CHUNK_OFF_IO_WIDTH);
        c->sector_size  = rd_le32(cp + CHUNK_OFF_SECTOR_SIZE);
        c->num_stripes  = num_stripes;
        c->sub_stripes  = rd_le16(cp + CHUNK_OFF_SUB_STRIPES);

        c->stored_stripes = (num_stripes <= BTRFS_MAX_STRIPES_PER_CHUNK)
            ? num_stripes : (WORD)BTRFS_MAX_STRIPES_PER_CHUNK;

        for (s = 0u; s < c->stored_stripes; s++) {
            const BYTE *sp = cp + BTRFS_CHUNK_SIZE + ((DWORD)s * BTRFS_STRIPE_SIZE);
            c->stripes[s].devid  = rd_le64(sp + STRIPE_OFF_DEVID);
            c->stripes[s].offset = rd_le64(sp + STRIPE_OFF_OFFSET);
            btrfs_copy(c->stripes[s].dev_uuid, sp + STRIPE_OFF_DEV_UUID, BTRFS_UUID_SIZE);
        }

        pos += BTRFS_DISK_KEY_SIZE + BTRFS_CHUNK_SIZE + stripes_bytes;
        g_chunk_count++;
    }

    return (INT32)g_chunk_count;
}

WASM_EXPORT INT32 btrfs_sys_chunks_parse_from_sb(const BYTE *sb_buf, DWORD sb_len) {
    DWORD arr_len;
    if (!sb_buf) {
        return BTRFS_ERR_NULL;
    }
    if (sb_len < BTRFS_SUPER_INFO_SIZE) {
        return BTRFS_ERR_SIZE;
    }
    arr_len = rd_le32(sb_buf + SB_OFF_SYS_CHUNK_ARRAY_SIZE);
    if (arr_len > BTRFS_SYSTEM_CHUNK_ARRAY_SIZE) {
        return BTRFS_ERR_BOUNDS;
    }
    return btrfs_sys_chunks_parse(sb_buf + SB_OFF_SYS_CHUNK_ARRAY, arr_len);
}

WASM_EXPORT DWORD btrfs_sys_chunk_count(void) { return g_chunk_count; }

WASM_EXPORT QWORD btrfs_sys_chunk_get_key_objectid(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].key_objectid : 0ULL;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_key_type(DWORD idx) {
    return (idx < g_chunk_count) ? (DWORD)g_chunks[idx].key_type : 0u;
}
WASM_EXPORT QWORD btrfs_sys_chunk_get_key_offset(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].key_offset : 0ULL;
}
WASM_EXPORT QWORD btrfs_sys_chunk_get_length(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].length : 0ULL;
}
WASM_EXPORT QWORD btrfs_sys_chunk_get_owner(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].owner : 0ULL;
}
WASM_EXPORT QWORD btrfs_sys_chunk_get_stripe_len(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].stripe_len : 0ULL;
}
WASM_EXPORT QWORD btrfs_sys_chunk_get_type(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].type : 0ULL;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_io_align(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].io_align : 0u;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_io_width(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].io_width : 0u;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_sector_size(DWORD idx) {
    return (idx < g_chunk_count) ? g_chunks[idx].sector_size : 0u;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_num_stripes(DWORD idx) {
    return (idx < g_chunk_count) ? (DWORD)g_chunks[idx].num_stripes : 0u;
}
WASM_EXPORT DWORD btrfs_sys_chunk_get_sub_stripes(DWORD idx) {
    return (idx < g_chunk_count) ? (DWORD)g_chunks[idx].sub_stripes : 0u;
}

WASM_EXPORT QWORD btrfs_sys_chunk_get_stripe_devid(DWORD idx, DWORD stripe_idx) {
    if (idx >= g_chunk_count || stripe_idx >= (DWORD)g_chunks[idx].stored_stripes) {
        return 0ULL;
    }
    return g_chunks[idx].stripes[stripe_idx].devid;
}

WASM_EXPORT QWORD btrfs_sys_chunk_get_stripe_offset(DWORD idx, DWORD stripe_idx) {
    if (idx >= g_chunk_count || stripe_idx >= (DWORD)g_chunks[idx].stored_stripes) {
        return 0ULL;
    }
    return g_chunks[idx].stripes[stripe_idx].offset;
}

WASM_EXPORT INT32 btrfs_sys_chunk_get_stripe_uuid(DWORD idx, DWORD stripe_idx, BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    if (idx >= g_chunk_count || stripe_idx >= (DWORD)g_chunks[idx].stored_stripes) {
        return BTRFS_ERR_INDEX;
    }
    btrfs_copy(out16, g_chunks[idx].stripes[stripe_idx].dev_uuid, BTRFS_UUID_SIZE);
    return BTRFS_OK;
}

/* Map a logical byte address via the parsed sys_chunk_array (stripe 0). */
WASM_EXPORT INT32 btrfs_sys_chunk_map_logical(QWORD logical, DWORD *out_chunk_idx, QWORD *out_physical) {
    DWORD i;
    for (i = 0u; i < g_chunk_count; i++) {
        QWORD start = g_chunks[i].key_offset;
        QWORD len   = g_chunks[i].length;
        if (logical >= start && (logical - start) < len) {
            if (g_chunks[i].stored_stripes == 0u) {
                return BTRFS_ERR_FORMAT;
            }
            if (out_chunk_idx) {
                *out_chunk_idx = i;
            }
            if (out_physical) {
                *out_physical = g_chunks[i].stripes[0].offset + (logical - start);
            }
            return BTRFS_OK;
        }
    }
    return BTRFS_ERR_NOT_FOUND;
}

/* ---- Tree node header parser ---- */

WASM_EXPORT INT32 btrfs_node_verify_csum(const BYTE *node_buf, DWORD node_len) {
    DWORD stored, computed;
    if (!node_buf) {
        return BTRFS_ERR_NULL;
    }
    if (node_len < BTRFS_HEADER_SIZE) {
        return BTRFS_ERR_SIZE;
    }
    stored = rd_le32(node_buf + HDR_OFF_CSUM);
    computed = btrfs_crc32c(node_buf + BTRFS_CSUM_OFFSET, node_len - BTRFS_CSUM_OFFSET);
    return (stored == computed) ? BTRFS_OK : BTRFS_ERR_CSUM;
}

WASM_EXPORT INT32 btrfs_node_parse(const BYTE *node_buf, DWORD node_len, DWORD expected_nodesize) {
    if (!node_buf) {
        return BTRFS_ERR_NULL;
    }
    if (node_len < BTRFS_HEADER_SIZE) {
        btrfs_zero(&g_node, (DWORD)sizeof(g_node));
        return BTRFS_ERR_SIZE;
    }
    if (expected_nodesize != 0u && node_len < expected_nodesize) {
        btrfs_zero(&g_node, (DWORD)sizeof(g_node));
        return BTRFS_ERR_BOUNDS;
    }

    btrfs_zero(&g_node, (DWORD)sizeof(g_node));
    btrfs_copy(g_node.csum_raw, node_buf + HDR_OFF_CSUM, BTRFS_CSUM_SIZE);
    btrfs_copy(g_node.fsid, node_buf + HDR_OFF_FSID, BTRFS_FSID_SIZE);
    g_node.bytenr = rd_le64(node_buf + HDR_OFF_BYTENR);
    g_node.flags  = rd_le64(node_buf + HDR_OFF_FLAGS);
    btrfs_copy(g_node.chunk_tree_uuid, node_buf + HDR_OFF_CHUNK_TREE_UUID, BTRFS_UUID_SIZE);
    g_node.generation = rd_le64(node_buf + HDR_OFF_GENERATION);
    g_node.owner      = rd_le64(node_buf + HDR_OFF_OWNER);
    g_node.nritems    = rd_le32(node_buf + HDR_OFF_NRITEMS);
    g_node.level      = node_buf[HDR_OFF_LEVEL];

    g_node.csum_stored = rd_le32(node_buf + HDR_OFF_CSUM);
    if (expected_nodesize >= BTRFS_HEADER_SIZE) {
        g_node.csum_computed = btrfs_crc32c(node_buf + BTRFS_CSUM_OFFSET,
                                            expected_nodesize - BTRFS_CSUM_OFFSET);
        g_node.csum_valid = (g_node.csum_stored == g_node.csum_computed) ? 1u : 0u;
    } else if (expected_nodesize == 0u && node_len >= BTRFS_HEADER_SIZE) {
        g_node.csum_computed = btrfs_crc32c(node_buf + BTRFS_CSUM_OFFSET,
                                            node_len - BTRFS_CSUM_OFFSET);
        g_node.csum_valid = (g_node.csum_stored == g_node.csum_computed) ? 1u : 0u;
    }

    g_node.valid = 1u;
    if (!g_node.csum_valid) {
        return BTRFS_ERR_CSUM;
    }
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_node_is_valid(void) { return (INT32)g_node.valid; }
WASM_EXPORT INT32 btrfs_node_is_csum_valid(void) { return (INT32)g_node.csum_valid; }
WASM_EXPORT DWORD btrfs_node_get_csum_stored(void) { return g_node.csum_stored; }
WASM_EXPORT DWORD btrfs_node_get_csum_computed(void) { return g_node.csum_computed; }
WASM_EXPORT QWORD btrfs_node_get_bytenr(void) { return g_node.bytenr; }
WASM_EXPORT QWORD btrfs_node_get_flags(void) { return g_node.flags; }
WASM_EXPORT QWORD btrfs_node_get_generation(void) { return g_node.generation; }
WASM_EXPORT QWORD btrfs_node_get_owner(void) { return g_node.owner; }
WASM_EXPORT DWORD btrfs_node_get_nritems(void) { return g_node.nritems; }
WASM_EXPORT DWORD btrfs_node_get_level(void) { return (DWORD)g_node.level; }
WASM_EXPORT INT32 btrfs_node_is_leaf(void) { return (g_node.valid && g_node.level == 0u) ? 1 : 0; }

WASM_EXPORT INT32 btrfs_node_get_fsid(BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    btrfs_copy(out16, g_node.fsid, BTRFS_FSID_SIZE);
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_node_get_chunk_tree_uuid(BYTE *out16) {
    if (!out16) {
        return BTRFS_ERR_NULL;
    }
    btrfs_copy(out16, g_node.chunk_tree_uuid, BTRFS_UUID_SIZE);
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_node_get_csum_bytes(BYTE *out32) {
    if (!out32) {
        return BTRFS_ERR_NULL;
    }
    btrfs_copy(out32, g_node.csum_raw, BTRFS_CSUM_SIZE);
    return BTRFS_OK;
}

WASM_EXPORT INT32 btrfs_node_matches_fsid(const BYTE *fsid16) {
    if (!fsid16 || !g_node.valid) {
        return 0;
    }
    return btrfs_eq(g_node.fsid, fsid16, BTRFS_FSID_SIZE);
}
