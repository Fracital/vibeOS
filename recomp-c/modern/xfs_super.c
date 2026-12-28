/*
 * Standalone freestanding wasm32 Linux XFS v5 superblock, AGF/AGI header,
 * and CRC-32C codec (backing WSL/Linux disk image inspection).
 *
 * On-disk structures implemented (big-endian, Linux fs/xfs/libxfs/xfs_format.h):
 * - Castagnoli CRC-32C (reflected polynomial 0x82F63B78):
 *     * Standard RFC 3720 CRC-32C (init 0xFFFFFFFF, final ^ 0xFFFFFFFF)
 *     * XFS v5 header verifier/writer (zeroes 4-byte CRC field at crc_off
 *       before hashing, compares/stores big-endian u32)
 * - XFS v5 Superblock (magic "XFSB" 0x58465342, sb_crc at offset 0xE0):
 *     * blocksize, dblocks, rblocks, rextents, uuid (16B), logstart, rootino,
 *       rbmino, rsumino, rextsize, agblocks, agcount, rbmblocks, logblocks,
 *       versionnum, sectsize, inodesize, inopblock, fname (12B),
 *       log2 fields, icount/ifree/fdblocks/frextents, quota inodes,
 *       features_compat, features_ro_compat, features_incompat,
 *       features_incompat_log, crc, spino_align, pquotino, lsn, meta_uuid
 * - XFS v5 AGF (Allocation Group Free Space, magic "XAGF" 0x58414746,
 *   agf_crc at offset 0xD8):
 *     * versionnum, seqno, length, bnoroot/cntroot/rmaproot/refcntroot,
 *       levels, flfirst/fllast/flcount, freeblks, longest, btreeblks, uuid,
 *       rmap_blocks, refcount_blocks, lsn, crc
 * - XFS v5 AGI (Allocation Group Inode, magic "XAGI" 0x58414749,
 *   agi_crc at offset 0x138):
 *     * versionnum, seqno, length, count, root, level, freecount,
 *       newino, dirino, unlinked[64], uuid, crc, lsn,
 *       free_root, free_level, iblocks, fblocks
 *
 * Build constraints:
 * - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 * - Exported parameters use uint32_t / pointers (no signed/narrow char ABI).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- ABI, magic numbers, and format constants ---- */

#define XFS_ABI_VERSION          0x00010000u

#define XFS_SB_MAGIC             0x58465342u  /* "XFSB" */
#define XFS_AGF_MAGIC            0x58414746u  /* "XAGF" */
#define XFS_AGI_MAGIC            0x58414749u  /* "XAGI" */

#define XFS_SB_VERSION_5         5u
#define XFS_SB_VERSION_NUMBITS   0x000Fu
#define XFS_SB_VERSION_ATTRBIT   0x0010u
#define XFS_SB_VERSION_NLINKBIT  0x0020u
#define XFS_SB_VERSION_QUOTABIT  0x0040u
#define XFS_SB_VERSION_ALIGNBIT  0x0080u
#define XFS_SB_VERSION_DALIGNBIT 0x0100u
#define XFS_SB_VERSION_SHAREDBIT 0x0200u
#define XFS_SB_VERSION_LOGV2BIT  0x0400u
#define XFS_SB_VERSION_SECTORBIT 0x0800u
#define XFS_SB_VERSION_EXTFLGBIT 0x1000u
#define XFS_SB_VERSION_DIRV2BIT  0x2000u
#define XFS_SB_VERSION_MOREBITS  0x8000u

#define XFS_AGF_VERSION          1u
#define XFS_AGI_VERSION          1u
#define XFS_AGI_UNLINKED_BUCKETS 64u
#define XFS_NULLAGINO            0xFFFFFFFFu

#define XFS_UUID_LEN             16u
#define XFS_FNAME_LEN            12u

/* On-disk field offsets */
#define XFS_SB_OFF_MAGIC         0x00u
#define XFS_SB_OFF_BLOCKSIZE     0x04u
#define XFS_SB_OFF_DBLOCKS       0x08u
#define XFS_SB_OFF_RBLOCKS       0x10u
#define XFS_SB_OFF_REXTENTS      0x18u
#define XFS_SB_OFF_UUID          0x20u
#define XFS_SB_OFF_LOGSTART      0x30u
#define XFS_SB_OFF_ROOTINO       0x38u
#define XFS_SB_OFF_RBMINO        0x40u
#define XFS_SB_OFF_RSUMINO       0x48u
#define XFS_SB_OFF_REXTSIZE      0x50u
#define XFS_SB_OFF_AGBLOCKS      0x54u
#define XFS_SB_OFF_AGCOUNT       0x58u
#define XFS_SB_OFF_RBMBLOCKS     0x5Cu
#define XFS_SB_OFF_LOGBLOCKS     0x60u
#define XFS_SB_OFF_VERSIONNUM    0x64u
#define XFS_SB_OFF_SECTSIZE      0x66u
#define XFS_SB_OFF_INODESIZE     0x68u
#define XFS_SB_OFF_INOPBLOCK     0x6Au
#define XFS_SB_OFF_FNAME         0x6Cu
#define XFS_SB_OFF_BLOCKLOG      0x78u
#define XFS_SB_OFF_SECTLOG       0x79u
#define XFS_SB_OFF_INODELOG      0x7Au
#define XFS_SB_OFF_INOPBLOG      0x7Bu
#define XFS_SB_OFF_AGBLKLOG      0x7Cu
#define XFS_SB_OFF_REXTSLOG      0x7Du
#define XFS_SB_OFF_INPROGRESS    0x7Eu
#define XFS_SB_OFF_IMAX_PCT      0x7Fu
#define XFS_SB_OFF_ICOUNT        0x80u
#define XFS_SB_OFF_IFREE         0x88u
#define XFS_SB_OFF_FDBLOCKS      0x90u
#define XFS_SB_OFF_FREXTENTS     0x98u
#define XFS_SB_OFF_UQUOTINO      0xA0u
#define XFS_SB_OFF_GQUOTINO      0xA8u
#define XFS_SB_OFF_QFLAGS        0xB0u
#define XFS_SB_OFF_FLAGS         0xB2u
#define XFS_SB_OFF_SHARED_VN     0xB3u
#define XFS_SB_OFF_INOALIGNMT    0xB4u
#define XFS_SB_OFF_UNIT          0xB8u
#define XFS_SB_OFF_WIDTH         0xBCu
#define XFS_SB_OFF_DIRBLKLOG     0xC0u
#define XFS_SB_OFF_LOGSECTLOG    0xC1u
#define XFS_SB_OFF_LOGSECTSIZE   0xC2u
#define XFS_SB_OFF_LOGSUNIT      0xC4u
#define XFS_SB_OFF_FEATURES2     0xC8u
#define XFS_SB_OFF_BAD_FEATURES2 0xCCu
#define XFS_SB_OFF_FEAT_COMPAT   0xD0u
#define XFS_SB_OFF_FEAT_RO_COMP  0xD4u
#define XFS_SB_OFF_FEAT_INCOMP   0xD8u
#define XFS_SB_OFF_FEAT_LOG_INC  0xDCu
#define XFS_SB_OFF_CRC           0xE0u
#define XFS_SB_OFF_SPINO_ALIGN   0xE4u
#define XFS_SB_OFF_PQUOTINO      0xE8u
#define XFS_SB_OFF_LSN           0xF0u
#define XFS_SB_OFF_META_UUID     0xF8u
#define XFS_SB_MIN_SIZE          0x108u  /* 264 bytes through meta_uuid */
#define XFS_SB_DEFAULT_SECTSIZE  512u

#define XFS_AGF_OFF_MAGIC        0x00u
#define XFS_AGF_OFF_VERSIONNUM   0x04u
#define XFS_AGF_OFF_SEQNO        0x08u
#define XFS_AGF_OFF_LENGTH       0x0Cu
#define XFS_AGF_OFF_BNOROOT      0x10u
#define XFS_AGF_OFF_CNTROOT      0x14u
#define XFS_AGF_OFF_RMAPROOT     0x18u
#define XFS_AGF_OFF_BNOLEVEL     0x1Cu
#define XFS_AGF_OFF_CNTLEVEL     0x20u
#define XFS_AGF_OFF_RMAPLEVEL    0x24u
#define XFS_AGF_OFF_FLFIRST      0x28u
#define XFS_AGF_OFF_FLLAST       0x2Cu
#define XFS_AGF_OFF_FLCOUNT      0x30u
#define XFS_AGF_OFF_FREEBLKS     0x34u
#define XFS_AGF_OFF_LONGEST      0x38u
#define XFS_AGF_OFF_BTREEBLKS    0x3Cu
#define XFS_AGF_OFF_UUID         0x40u
#define XFS_AGF_OFF_RMAP_BLOCKS  0x50u
#define XFS_AGF_OFF_REFCNT_BLKS  0x54u
#define XFS_AGF_OFF_REFCNT_ROOT  0x58u
#define XFS_AGF_OFF_REFCNT_LEVEL 0x5Cu
#define XFS_AGF_OFF_LSN          0xD0u
#define XFS_AGF_OFF_CRC          0xD8u
#define XFS_AGF_OFF_SPARE2       0xDCu
#define XFS_AGF_MIN_SIZE         0xE0u   /* 224 bytes */

#define XFS_AGI_OFF_MAGIC        0x00u
#define XFS_AGI_OFF_VERSIONNUM   0x04u
#define XFS_AGI_OFF_SEQNO        0x08u
#define XFS_AGI_OFF_LENGTH       0x0Cu
#define XFS_AGI_OFF_COUNT        0x10u
#define XFS_AGI_OFF_ROOT         0x14u
#define XFS_AGI_OFF_LEVEL        0x18u
#define XFS_AGI_OFF_FREECOUNT    0x1Cu
#define XFS_AGI_OFF_NEWINO       0x20u
#define XFS_AGI_OFF_DIRINO       0x24u
#define XFS_AGI_OFF_UNLINKED     0x28u
#define XFS_AGI_OFF_UUID         0x128u
#define XFS_AGI_OFF_CRC          0x138u
#define XFS_AGI_OFF_PAD32        0x13Cu
#define XFS_AGI_OFF_LSN          0x140u
#define XFS_AGI_OFF_FREE_ROOT    0x148u
#define XFS_AGI_OFF_FREE_LEVEL   0x14Cu
#define XFS_AGI_OFF_IBLOCKS      0x150u
#define XFS_AGI_OFF_FBLOCKS      0x154u
#define XFS_AGI_MIN_SIZE         0x158u  /* 344 bytes */

#define XFS_CRC32C_POLY          0x82F63B78u

#define XFS_IO_BUF_CAP           65536u

/* Error codes */
#define XFS_OK                   0
#define XFS_ERR_NULL             (-1)
#define XFS_ERR_SHORT            (-2)
#define XFS_ERR_BAD_MAGIC        (-3)
#define XFS_ERR_BAD_VERSION      (-4)
#define XFS_ERR_BAD_GEOMETRY     (-5)

/* Feature flags (subset commonly inspected) */
#define XFS_SB_FEAT_RO_COMPAT_FINOBT    0x0001u
#define XFS_SB_FEAT_RO_COMPAT_RMAPBT    0x0002u
#define XFS_SB_FEAT_RO_COMPAT_REFLINK   0x0004u
#define XFS_SB_FEAT_INCOMPAT_FTYPE      0x0001u
#define XFS_SB_FEAT_INCOMPAT_SPINODES   0x0002u
#define XFS_SB_FEAT_INCOMPAT_META_UUID  0x0004u

/* ---- Freestanding memory helpers (volatile to prevent memset/memcpy) ---- */

INTERNAL void xfs_zero_bytes(void *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void xfs_copy_bytes(void *dst, const void *src, uint32_t len) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const volatile uint8_t *s = (const volatile uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint16_t xfs_be16_read(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL void xfs_be16_write(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t xfs_be32_read(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void xfs_be32_write(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL void xfs_be64_read(const uint8_t *p, uint32_t *hi, uint32_t *lo) {
    *hi = xfs_be32_read(p);
    *lo = xfs_be32_read(p + 4u);
}

INTERNAL void xfs_be64_write(uint8_t *p, uint32_t hi, uint32_t lo) {
    xfs_be32_write(p, hi);
    xfs_be32_write(p + 4u, lo);
}

INTERNAL uint32_t xfs_log2_u32(uint32_t v) {
    uint32_t r = 0u;
    if (v == 0u) {
        return 0u;
    }
    while ((v >> 1) != 0u) {
        v >>= 1;
        r++;
    }
    return r;
}

INTERNAL uint32_t xfs_is_pow2(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- CRC-32C (Castagnoli, reflected polynomial 0x82F63B78) ---- */

static uint32_t g_crc32c_table[256];
static uint32_t g_crc32c_ready = 0u;

INTERNAL void xfs_crc32c_build_table(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc32c_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = XFS_CRC32C_POLY ^ (c >> 1);
            } else {
                c = c >> 1;
            }
        }
        g_crc32c_table[i] = c;
    }
    g_crc32c_ready = 1u;
}

WASM_EXPORT uint32_t xfs_crc32c_init(void) {
    xfs_crc32c_build_table();
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xfs_crc32c_update(uint32_t crc, const uint8_t *data, uint32_t len) {
    uint32_t i;
    if (data == NULL || len == 0u) {
        return crc;
    }
    xfs_crc32c_build_table();
    for (i = 0u; i < len; i++) {
        crc = g_crc32c_table[(crc ^ (uint32_t)data[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

WASM_EXPORT uint32_t xfs_crc32c_final(uint32_t crc) {
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xfs_crc32c_compute(const uint8_t *data, uint32_t len) {
    uint32_t crc = xfs_crc32c_init();
    crc = xfs_crc32c_update(crc, data, len);
    return xfs_crc32c_final(crc);
}

WASM_EXPORT uint32_t xfs_crc32c_compute_zeroed(const uint8_t *data, uint32_t len, uint32_t crc_off) {
    uint32_t crc;
    uint32_t i;
    if (data == NULL || len < 4u || crc_off > len - 4u) {
        return 0u;
    }
    xfs_crc32c_build_table();
    crc = 0xFFFFFFFFu;
    for (i = 0u; i < len; i++) {
        uint32_t b = (i >= crc_off && i < crc_off + 4u) ? 0u : (uint32_t)data[i];
        crc = g_crc32c_table[(crc ^ b) & 0xFFu] ^ (crc >> 8);
    }
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xfs_crc32c_verify_at(const uint8_t *data, uint32_t len, uint32_t crc_off) {
    uint32_t stored;
    uint32_t computed;
    if (data == NULL || len < 4u || crc_off > len - 4u) {
        return 0u;
    }
    stored = xfs_be32_read(data + crc_off);
    computed = xfs_crc32c_compute_zeroed(data, len, crc_off);
    return (stored == computed) ? 1u : 0u;
}

WASM_EXPORT uint32_t xfs_crc32c_write_at(uint8_t *data, uint32_t len, uint32_t crc_off) {
    uint32_t crc;
    if (data == NULL || len < 4u || crc_off > len - 4u) {
        return 0u;
    }
    crc = xfs_crc32c_compute_zeroed(data, len, crc_off);
    xfs_be32_write(data + crc_off, crc);
    return crc;
}

/* ---- Static state and IO scratch buffer ---- */

typedef struct {
    uint32_t magicnum;
    uint32_t blocksize;
    uint32_t dblocks_hi;
    uint32_t dblocks_lo;
    uint32_t rblocks_hi;
    uint32_t rblocks_lo;
    uint32_t rextents_hi;
    uint32_t rextents_lo;
    uint8_t  uuid[XFS_UUID_LEN];
    uint32_t logstart_hi;
    uint32_t logstart_lo;
    uint32_t rootino_hi;
    uint32_t rootino_lo;
    uint32_t rbmino_hi;
    uint32_t rbmino_lo;
    uint32_t rsumino_hi;
    uint32_t rsumino_lo;
    uint32_t rextsize;
    uint32_t agblocks;
    uint32_t agcount;
    uint32_t rbmblocks;
    uint32_t logblocks;
    uint32_t versionnum;
    uint32_t sectsize;
    uint32_t inodesize;
    uint32_t inopblock;
    uint8_t  fname[XFS_FNAME_LEN];
    uint32_t blocklog;
    uint32_t sectlog;
    uint32_t inodelog;
    uint32_t inopblog;
    uint32_t agblklog;
    uint32_t rextslog;
    uint32_t inprogress;
    uint32_t imax_pct;
    uint32_t icount_hi;
    uint32_t icount_lo;
    uint32_t ifree_hi;
    uint32_t ifree_lo;
    uint32_t fdblocks_hi;
    uint32_t fdblocks_lo;
    uint32_t frextents_hi;
    uint32_t frextents_lo;
    uint32_t uquotino_hi;
    uint32_t uquotino_lo;
    uint32_t gquotino_hi;
    uint32_t gquotino_lo;
    uint32_t qflags;
    uint32_t flags;
    uint32_t shared_vn;
    uint32_t inoalignmt;
    uint32_t unit;
    uint32_t width;
    uint32_t dirblklog;
    uint32_t logsectlog;
    uint32_t logsectsize;
    uint32_t logsunit;
    uint32_t features2;
    uint32_t bad_features2;
    uint32_t features_compat;
    uint32_t features_ro_compat;
    uint32_t features_incompat;
    uint32_t features_incompat_log;
    uint32_t crc;
    uint32_t spino_align;
    uint32_t pquotino_hi;
    uint32_t pquotino_lo;
    uint32_t lsn_hi;
    uint32_t lsn_lo;
    uint8_t  meta_uuid[XFS_UUID_LEN];
    uint32_t crc_valid;
} XfsSuperblock;

typedef struct {
    uint32_t magicnum;
    uint32_t versionnum;
    uint32_t seqno;
    uint32_t length;
    uint32_t bnoroot;
    uint32_t cntroot;
    uint32_t rmaproot;
    uint32_t bnolevel;
    uint32_t cntlevel;
    uint32_t rmaplevel;
    uint32_t flfirst;
    uint32_t fllast;
    uint32_t flcount;
    uint32_t freeblks;
    uint32_t longest;
    uint32_t btreeblks;
    uint8_t  uuid[XFS_UUID_LEN];
    uint32_t rmap_blocks;
    uint32_t refcount_blocks;
    uint32_t refcount_root;
    uint32_t refcount_level;
    uint32_t lsn_hi;
    uint32_t lsn_lo;
    uint32_t crc;
    uint32_t spare2;
    uint32_t crc_valid;
} XfsAgf;

typedef struct {
    uint32_t magicnum;
    uint32_t versionnum;
    uint32_t seqno;
    uint32_t length;
    uint32_t count;
    uint32_t root;
    uint32_t level;
    uint32_t freecount;
    uint32_t newino;
    uint32_t dirino;
    uint32_t unlinked[XFS_AGI_UNLINKED_BUCKETS];
    uint8_t  uuid[XFS_UUID_LEN];
    uint32_t crc;
    uint32_t pad32;
    uint32_t lsn_hi;
    uint32_t lsn_lo;
    uint32_t free_root;
    uint32_t free_level;
    uint32_t iblocks;
    uint32_t fblocks;
    uint32_t crc_valid;
} XfsAgi;

static uint8_t       g_io_buf[XFS_IO_BUF_CAP];
static XfsSuperblock g_sb;
static XfsAgf        g_agf;
static XfsAgi        g_agi;

/* ---- Module metadata and buffer accessors ---- */

WASM_EXPORT uint32_t xfs_abi_version(void) {
    return XFS_ABI_VERSION;
}

WASM_EXPORT uint8_t *xfs_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t xfs_get_io_buf_cap(void) {
    return XFS_IO_BUF_CAP;
}

WASM_EXPORT uint32_t xfs_get_sb_crc_offset(void) {
    return XFS_SB_OFF_CRC;
}

WASM_EXPORT uint32_t xfs_get_agf_crc_offset(void) {
    return XFS_AGF_OFF_CRC;
}

WASM_EXPORT uint32_t xfs_get_agi_crc_offset(void) {
    return XFS_AGI_OFF_CRC;
}

WASM_EXPORT uint32_t xfs_get_sb_min_size(void) {
    return XFS_SB_MIN_SIZE;
}

WASM_EXPORT uint32_t xfs_get_agf_min_size(void) {
    return XFS_AGF_MIN_SIZE;
}

WASM_EXPORT uint32_t xfs_get_agi_min_size(void) {
    return XFS_AGI_MIN_SIZE;
}

WASM_EXPORT uint32_t xfs_uuid_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    uint32_t diff = 0u;
    if (a == NULL || b == NULL) {
        return 0u;
    }
    for (i = 0u; i < XFS_UUID_LEN; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

/* ---- XFS v5 Superblock ---- */

WASM_EXPORT int32_t xfs_sb_init_defaults(
    uint32_t blocksize,
    uint32_t agblocks,
    uint32_t agcount,
    uint32_t sectsize,
    uint32_t inodesize
) {
    if (!xfs_is_pow2(blocksize) || blocksize < 512u || blocksize > 65536u) {
        return XFS_ERR_BAD_GEOMETRY;
    }
    if (!xfs_is_pow2(sectsize) || sectsize < 512u || sectsize > 32768u) {
        return XFS_ERR_BAD_GEOMETRY;
    }
    if (!xfs_is_pow2(inodesize) || inodesize < 256u || inodesize > 2048u) {
        return XFS_ERR_BAD_GEOMETRY;
    }
    if (agblocks == 0u || agcount == 0u) {
        return XFS_ERR_BAD_GEOMETRY;
    }

    xfs_zero_bytes(&g_sb, (uint32_t)sizeof(g_sb));
    g_sb.magicnum = XFS_SB_MAGIC;
    g_sb.blocksize = blocksize;
    g_sb.agblocks = agblocks;
    g_sb.agcount = agcount;
    g_sb.sectsize = sectsize;
    g_sb.inodesize = inodesize;
    g_sb.inopblock = (inodesize <= blocksize) ? (blocksize / inodesize) : 1u;
    g_sb.blocklog = xfs_log2_u32(blocksize);
    g_sb.sectlog = xfs_log2_u32(sectsize);
    g_sb.inodelog = xfs_log2_u32(inodesize);
    g_sb.inopblog = (g_sb.blocklog >= g_sb.inodelog) ? (g_sb.blocklog - g_sb.inodelog) : 0u;
    g_sb.agblklog = xfs_log2_u32(agblocks);
    if ((1u << g_sb.agblklog) < agblocks) {
        g_sb.agblklog++;
    }
    g_sb.rextsize = 1u;
    g_sb.versionnum = XFS_SB_VERSION_5 |
                      XFS_SB_VERSION_ATTRBIT |
                      XFS_SB_VERSION_NLINKBIT |
                      XFS_SB_VERSION_LOGV2BIT |
                      XFS_SB_VERSION_SECTORBIT |
                      XFS_SB_VERSION_EXTFLGBIT |
                      XFS_SB_VERSION_DIRV2BIT |
                      XFS_SB_VERSION_MOREBITS;
    g_sb.features_incompat = XFS_SB_FEAT_INCOMPAT_FTYPE;
    g_sb.features_ro_compat = XFS_SB_FEAT_RO_COMPAT_FINOBT;
    g_sb.uquotino_hi = 0xFFFFFFFFu;
    g_sb.uquotino_lo = 0xFFFFFFFFu;
    g_sb.gquotino_hi = 0xFFFFFFFFu;
    g_sb.gquotino_lo = 0xFFFFFFFFu;
    g_sb.pquotino_hi = 0xFFFFFFFFu;
    g_sb.pquotino_lo = 0xFFFFFFFFu;
    return XFS_OK;
}

WASM_EXPORT void xfs_sb_set_dblocks(uint32_t lo, uint32_t hi) {
    g_sb.dblocks_lo = lo;
    g_sb.dblocks_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rblocks(uint32_t lo, uint32_t hi) {
    g_sb.rblocks_lo = lo;
    g_sb.rblocks_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rextents(uint32_t lo, uint32_t hi) {
    g_sb.rextents_lo = lo;
    g_sb.rextents_hi = hi;
}

WASM_EXPORT void xfs_sb_set_uuid(const uint8_t *uuid16) {
    if (uuid16 != NULL) {
        xfs_copy_bytes(g_sb.uuid, uuid16, XFS_UUID_LEN);
    }
}

WASM_EXPORT void xfs_sb_set_meta_uuid(const uint8_t *uuid16) {
    if (uuid16 != NULL) {
        xfs_copy_bytes(g_sb.meta_uuid, uuid16, XFS_UUID_LEN);
    }
}

WASM_EXPORT void xfs_sb_set_fname(const uint8_t *name, uint32_t len) {
    uint32_t n = (len > XFS_FNAME_LEN) ? XFS_FNAME_LEN : len;
    xfs_zero_bytes(g_sb.fname, XFS_FNAME_LEN);
    if (name != NULL && n > 0u) {
        xfs_copy_bytes(g_sb.fname, name, n);
    }
}

WASM_EXPORT void xfs_sb_set_logstart(uint32_t lo, uint32_t hi) {
    g_sb.logstart_lo = lo;
    g_sb.logstart_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rootino(uint32_t lo, uint32_t hi) {
    g_sb.rootino_lo = lo;
    g_sb.rootino_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rbmino(uint32_t lo, uint32_t hi) {
    g_sb.rbmino_lo = lo;
    g_sb.rbmino_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rsumino(uint32_t lo, uint32_t hi) {
    g_sb.rsumino_lo = lo;
    g_sb.rsumino_hi = hi;
}

WASM_EXPORT void xfs_sb_set_rextsize(uint32_t rextsize) {
    g_sb.rextsize = rextsize;
}

WASM_EXPORT void xfs_sb_set_rbmblocks(uint32_t rbmblocks) {
    g_sb.rbmblocks = rbmblocks;
}

WASM_EXPORT void xfs_sb_set_logblocks(uint32_t logblocks) {
    g_sb.logblocks = logblocks;
}

WASM_EXPORT void xfs_sb_set_versionnum(uint32_t versionnum) {
    g_sb.versionnum = versionnum & 0xFFFFu;
}

WASM_EXPORT void xfs_sb_set_features(
    uint32_t compat,
    uint32_t ro_compat,
    uint32_t incompat,
    uint32_t incompat_log
) {
    g_sb.features_compat = compat;
    g_sb.features_ro_compat = ro_compat;
    g_sb.features_incompat = incompat;
    g_sb.features_incompat_log = incompat_log;
}

WASM_EXPORT void xfs_sb_set_lsn(uint32_t lo, uint32_t hi) {
    g_sb.lsn_lo = lo;
    g_sb.lsn_hi = hi;
}

WASM_EXPORT uint32_t xfs_sb_verify_crc(const uint8_t *data, uint32_t len) {
    if (data == NULL || len < XFS_SB_MIN_SIZE) {
        return 0u;
    }
    return xfs_crc32c_verify_at(data, len, XFS_SB_OFF_CRC);
}

WASM_EXPORT int32_t xfs_sb_encode(uint8_t *out, uint32_t out_len) {
    if (out == NULL) {
        return XFS_ERR_NULL;
    }
    if (out_len < XFS_SB_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    xfs_zero_bytes(out, out_len);

    xfs_be32_write(out + XFS_SB_OFF_MAGIC, g_sb.magicnum ? g_sb.magicnum : XFS_SB_MAGIC);
    xfs_be32_write(out + XFS_SB_OFF_BLOCKSIZE, g_sb.blocksize);
    xfs_be64_write(out + XFS_SB_OFF_DBLOCKS, g_sb.dblocks_hi, g_sb.dblocks_lo);
    xfs_be64_write(out + XFS_SB_OFF_RBLOCKS, g_sb.rblocks_hi, g_sb.rblocks_lo);
    xfs_be64_write(out + XFS_SB_OFF_REXTENTS, g_sb.rextents_hi, g_sb.rextents_lo);
    xfs_copy_bytes(out + XFS_SB_OFF_UUID, g_sb.uuid, XFS_UUID_LEN);
    xfs_be64_write(out + XFS_SB_OFF_LOGSTART, g_sb.logstart_hi, g_sb.logstart_lo);
    xfs_be64_write(out + XFS_SB_OFF_ROOTINO, g_sb.rootino_hi, g_sb.rootino_lo);
    xfs_be64_write(out + XFS_SB_OFF_RBMINO, g_sb.rbmino_hi, g_sb.rbmino_lo);
    xfs_be64_write(out + XFS_SB_OFF_RSUMINO, g_sb.rsumino_hi, g_sb.rsumino_lo);
    xfs_be32_write(out + XFS_SB_OFF_REXTSIZE, g_sb.rextsize);
    xfs_be32_write(out + XFS_SB_OFF_AGBLOCKS, g_sb.agblocks);
    xfs_be32_write(out + XFS_SB_OFF_AGCOUNT, g_sb.agcount);
    xfs_be32_write(out + XFS_SB_OFF_RBMBLOCKS, g_sb.rbmblocks);
    xfs_be32_write(out + XFS_SB_OFF_LOGBLOCKS, g_sb.logblocks);
    xfs_be16_write(out + XFS_SB_OFF_VERSIONNUM, (uint16_t)(g_sb.versionnum & 0xFFFFu));
    xfs_be16_write(out + XFS_SB_OFF_SECTSIZE, (uint16_t)(g_sb.sectsize & 0xFFFFu));
    xfs_be16_write(out + XFS_SB_OFF_INODESIZE, (uint16_t)(g_sb.inodesize & 0xFFFFu));
    xfs_be16_write(out + XFS_SB_OFF_INOPBLOCK, (uint16_t)(g_sb.inopblock & 0xFFFFu));
    xfs_copy_bytes(out + XFS_SB_OFF_FNAME, g_sb.fname, XFS_FNAME_LEN);
    out[XFS_SB_OFF_BLOCKLOG] = (uint8_t)(g_sb.blocklog & 0xFFu);
    out[XFS_SB_OFF_SECTLOG] = (uint8_t)(g_sb.sectlog & 0xFFu);
    out[XFS_SB_OFF_INODELOG] = (uint8_t)(g_sb.inodelog & 0xFFu);
    out[XFS_SB_OFF_INOPBLOG] = (uint8_t)(g_sb.inopblog & 0xFFu);
    out[XFS_SB_OFF_AGBLKLOG] = (uint8_t)(g_sb.agblklog & 0xFFu);
    out[XFS_SB_OFF_REXTSLOG] = (uint8_t)(g_sb.rextslog & 0xFFu);
    out[XFS_SB_OFF_INPROGRESS] = (uint8_t)(g_sb.inprogress & 0xFFu);
    out[XFS_SB_OFF_IMAX_PCT] = (uint8_t)(g_sb.imax_pct & 0xFFu);
    xfs_be64_write(out + XFS_SB_OFF_ICOUNT, g_sb.icount_hi, g_sb.icount_lo);
    xfs_be64_write(out + XFS_SB_OFF_IFREE, g_sb.ifree_hi, g_sb.ifree_lo);
    xfs_be64_write(out + XFS_SB_OFF_FDBLOCKS, g_sb.fdblocks_hi, g_sb.fdblocks_lo);
    xfs_be64_write(out + XFS_SB_OFF_FREXTENTS, g_sb.frextents_hi, g_sb.frextents_lo);
    xfs_be64_write(out + XFS_SB_OFF_UQUOTINO, g_sb.uquotino_hi, g_sb.uquotino_lo);
    xfs_be64_write(out + XFS_SB_OFF_GQUOTINO, g_sb.gquotino_hi, g_sb.gquotino_lo);
    xfs_be16_write(out + XFS_SB_OFF_QFLAGS, (uint16_t)(g_sb.qflags & 0xFFFFu));
    out[XFS_SB_OFF_FLAGS] = (uint8_t)(g_sb.flags & 0xFFu);
    out[XFS_SB_OFF_SHARED_VN] = (uint8_t)(g_sb.shared_vn & 0xFFu);
    xfs_be32_write(out + XFS_SB_OFF_INOALIGNMT, g_sb.inoalignmt);
    xfs_be32_write(out + XFS_SB_OFF_UNIT, g_sb.unit);
    xfs_be32_write(out + XFS_SB_OFF_WIDTH, g_sb.width);
    out[XFS_SB_OFF_DIRBLKLOG] = (uint8_t)(g_sb.dirblklog & 0xFFu);
    out[XFS_SB_OFF_LOGSECTLOG] = (uint8_t)(g_sb.logsectlog & 0xFFu);
    xfs_be16_write(out + XFS_SB_OFF_LOGSECTSIZE, (uint16_t)(g_sb.logsectsize & 0xFFFFu));
    xfs_be32_write(out + XFS_SB_OFF_LOGSUNIT, g_sb.logsunit);
    xfs_be32_write(out + XFS_SB_OFF_FEATURES2, g_sb.features2);
    xfs_be32_write(out + XFS_SB_OFF_BAD_FEATURES2, g_sb.bad_features2);
    xfs_be32_write(out + XFS_SB_OFF_FEAT_COMPAT, g_sb.features_compat);
    xfs_be32_write(out + XFS_SB_OFF_FEAT_RO_COMP, g_sb.features_ro_compat);
    xfs_be32_write(out + XFS_SB_OFF_FEAT_INCOMP, g_sb.features_incompat);
    xfs_be32_write(out + XFS_SB_OFF_FEAT_LOG_INC, g_sb.features_incompat_log);
    xfs_be32_write(out + XFS_SB_OFF_SPINO_ALIGN, g_sb.spino_align);
    xfs_be64_write(out + XFS_SB_OFF_PQUOTINO, g_sb.pquotino_hi, g_sb.pquotino_lo);
    xfs_be64_write(out + XFS_SB_OFF_LSN, g_sb.lsn_hi, g_sb.lsn_lo);
    xfs_copy_bytes(out + XFS_SB_OFF_META_UUID, g_sb.meta_uuid, XFS_UUID_LEN);

    g_sb.crc = xfs_crc32c_write_at(out, out_len, XFS_SB_OFF_CRC);
    g_sb.crc_valid = 1u;
    return XFS_OK;
}

WASM_EXPORT int32_t xfs_sb_parse(const uint8_t *data, uint32_t len) {
    uint32_t magic;
    if (data == NULL) {
        return XFS_ERR_NULL;
    }
    if (len < XFS_SB_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    magic = xfs_be32_read(data + XFS_SB_OFF_MAGIC);
    if (magic != XFS_SB_MAGIC) {
        return XFS_ERR_BAD_MAGIC;
    }

    xfs_zero_bytes(&g_sb, (uint32_t)sizeof(g_sb));
    g_sb.magicnum = magic;
    g_sb.blocksize = xfs_be32_read(data + XFS_SB_OFF_BLOCKSIZE);
    xfs_be64_read(data + XFS_SB_OFF_DBLOCKS, &g_sb.dblocks_hi, &g_sb.dblocks_lo);
    xfs_be64_read(data + XFS_SB_OFF_RBLOCKS, &g_sb.rblocks_hi, &g_sb.rblocks_lo);
    xfs_be64_read(data + XFS_SB_OFF_REXTENTS, &g_sb.rextents_hi, &g_sb.rextents_lo);
    xfs_copy_bytes(g_sb.uuid, data + XFS_SB_OFF_UUID, XFS_UUID_LEN);
    xfs_be64_read(data + XFS_SB_OFF_LOGSTART, &g_sb.logstart_hi, &g_sb.logstart_lo);
    xfs_be64_read(data + XFS_SB_OFF_ROOTINO, &g_sb.rootino_hi, &g_sb.rootino_lo);
    xfs_be64_read(data + XFS_SB_OFF_RBMINO, &g_sb.rbmino_hi, &g_sb.rbmino_lo);
    xfs_be64_read(data + XFS_SB_OFF_RSUMINO, &g_sb.rsumino_hi, &g_sb.rsumino_lo);
    g_sb.rextsize = xfs_be32_read(data + XFS_SB_OFF_REXTSIZE);
    g_sb.agblocks = xfs_be32_read(data + XFS_SB_OFF_AGBLOCKS);
    g_sb.agcount = xfs_be32_read(data + XFS_SB_OFF_AGCOUNT);
    g_sb.rbmblocks = xfs_be32_read(data + XFS_SB_OFF_RBMBLOCKS);
    g_sb.logblocks = xfs_be32_read(data + XFS_SB_OFF_LOGBLOCKS);
    g_sb.versionnum = xfs_be16_read(data + XFS_SB_OFF_VERSIONNUM);
    g_sb.sectsize = xfs_be16_read(data + XFS_SB_OFF_SECTSIZE);
    g_sb.inodesize = xfs_be16_read(data + XFS_SB_OFF_INODESIZE);
    g_sb.inopblock = xfs_be16_read(data + XFS_SB_OFF_INOPBLOCK);
    xfs_copy_bytes(g_sb.fname, data + XFS_SB_OFF_FNAME, XFS_FNAME_LEN);
    g_sb.blocklog = data[XFS_SB_OFF_BLOCKLOG];
    g_sb.sectlog = data[XFS_SB_OFF_SECTLOG];
    g_sb.inodelog = data[XFS_SB_OFF_INODELOG];
    g_sb.inopblog = data[XFS_SB_OFF_INOPBLOG];
    g_sb.agblklog = data[XFS_SB_OFF_AGBLKLOG];
    g_sb.rextslog = data[XFS_SB_OFF_REXTSLOG];
    g_sb.inprogress = data[XFS_SB_OFF_INPROGRESS];
    g_sb.imax_pct = data[XFS_SB_OFF_IMAX_PCT];
    xfs_be64_read(data + XFS_SB_OFF_ICOUNT, &g_sb.icount_hi, &g_sb.icount_lo);
    xfs_be64_read(data + XFS_SB_OFF_IFREE, &g_sb.ifree_hi, &g_sb.ifree_lo);
    xfs_be64_read(data + XFS_SB_OFF_FDBLOCKS, &g_sb.fdblocks_hi, &g_sb.fdblocks_lo);
    xfs_be64_read(data + XFS_SB_OFF_FREXTENTS, &g_sb.frextents_hi, &g_sb.frextents_lo);
    xfs_be64_read(data + XFS_SB_OFF_UQUOTINO, &g_sb.uquotino_hi, &g_sb.uquotino_lo);
    xfs_be64_read(data + XFS_SB_OFF_GQUOTINO, &g_sb.gquotino_hi, &g_sb.gquotino_lo);
    g_sb.qflags = xfs_be16_read(data + XFS_SB_OFF_QFLAGS);
    g_sb.flags = data[XFS_SB_OFF_FLAGS];
    g_sb.shared_vn = data[XFS_SB_OFF_SHARED_VN];
    g_sb.inoalignmt = xfs_be32_read(data + XFS_SB_OFF_INOALIGNMT);
    g_sb.unit = xfs_be32_read(data + XFS_SB_OFF_UNIT);
    g_sb.width = xfs_be32_read(data + XFS_SB_OFF_WIDTH);
    g_sb.dirblklog = data[XFS_SB_OFF_DIRBLKLOG];
    g_sb.logsectlog = data[XFS_SB_OFF_LOGSECTLOG];
    g_sb.logsectsize = xfs_be16_read(data + XFS_SB_OFF_LOGSECTSIZE);
    g_sb.logsunit = xfs_be32_read(data + XFS_SB_OFF_LOGSUNIT);
    g_sb.features2 = xfs_be32_read(data + XFS_SB_OFF_FEATURES2);
    g_sb.bad_features2 = xfs_be32_read(data + XFS_SB_OFF_BAD_FEATURES2);
    g_sb.features_compat = xfs_be32_read(data + XFS_SB_OFF_FEAT_COMPAT);
    g_sb.features_ro_compat = xfs_be32_read(data + XFS_SB_OFF_FEAT_RO_COMP);
    g_sb.features_incompat = xfs_be32_read(data + XFS_SB_OFF_FEAT_INCOMP);
    g_sb.features_incompat_log = xfs_be32_read(data + XFS_SB_OFF_FEAT_LOG_INC);
    g_sb.crc = xfs_be32_read(data + XFS_SB_OFF_CRC);
    g_sb.spino_align = xfs_be32_read(data + XFS_SB_OFF_SPINO_ALIGN);
    xfs_be64_read(data + XFS_SB_OFF_PQUOTINO, &g_sb.pquotino_hi, &g_sb.pquotino_lo);
    xfs_be64_read(data + XFS_SB_OFF_LSN, &g_sb.lsn_hi, &g_sb.lsn_lo);
    xfs_copy_bytes(g_sb.meta_uuid, data + XFS_SB_OFF_META_UUID, XFS_UUID_LEN);

    g_sb.crc_valid = xfs_crc32c_verify_at(data, len, XFS_SB_OFF_CRC);
    return XFS_OK;
}

WASM_EXPORT uint32_t xfs_sb_is_v5(void) {
    return ((g_sb.versionnum & XFS_SB_VERSION_NUMBITS) == XFS_SB_VERSION_5) ? 1u : 0u;
}

WASM_EXPORT uint32_t xfs_sb_get_magic(void)                 { return g_sb.magicnum; }
WASM_EXPORT uint32_t xfs_sb_get_blocksize(void)             { return g_sb.blocksize; }
WASM_EXPORT uint32_t xfs_sb_get_dblocks_lo(void)            { return g_sb.dblocks_lo; }
WASM_EXPORT uint32_t xfs_sb_get_dblocks_hi(void)            { return g_sb.dblocks_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rblocks_lo(void)            { return g_sb.rblocks_lo; }
WASM_EXPORT uint32_t xfs_sb_get_rblocks_hi(void)            { return g_sb.rblocks_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rextents_lo(void)           { return g_sb.rextents_lo; }
WASM_EXPORT uint32_t xfs_sb_get_rextents_hi(void)           { return g_sb.rextents_hi; }
WASM_EXPORT const uint8_t *xfs_sb_get_uuid_ptr(void)        { return g_sb.uuid; }
WASM_EXPORT const uint8_t *xfs_sb_get_meta_uuid_ptr(void)   { return g_sb.meta_uuid; }
WASM_EXPORT uint32_t xfs_sb_get_logstart_lo(void)           { return g_sb.logstart_lo; }
WASM_EXPORT uint32_t xfs_sb_get_logstart_hi(void)           { return g_sb.logstart_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rootino_lo(void)            { return g_sb.rootino_lo; }
WASM_EXPORT uint32_t xfs_sb_get_rootino_hi(void)            { return g_sb.rootino_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rbmino_lo(void)             { return g_sb.rbmino_lo; }
WASM_EXPORT uint32_t xfs_sb_get_rbmino_hi(void)             { return g_sb.rbmino_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rsumino_lo(void)            { return g_sb.rsumino_lo; }
WASM_EXPORT uint32_t xfs_sb_get_rsumino_hi(void)            { return g_sb.rsumino_hi; }
WASM_EXPORT uint32_t xfs_sb_get_rextsize(void)              { return g_sb.rextsize; }
WASM_EXPORT uint32_t xfs_sb_get_agblocks(void)              { return g_sb.agblocks; }
WASM_EXPORT uint32_t xfs_sb_get_agcount(void)               { return g_sb.agcount; }
WASM_EXPORT uint32_t xfs_sb_get_rbmblocks(void)             { return g_sb.rbmblocks; }
WASM_EXPORT uint32_t xfs_sb_get_logblocks(void)             { return g_sb.logblocks; }
WASM_EXPORT uint32_t xfs_sb_get_versionnum(void)            { return g_sb.versionnum; }
WASM_EXPORT uint32_t xfs_sb_get_sectsize(void)              { return g_sb.sectsize; }
WASM_EXPORT uint32_t xfs_sb_get_inodesize(void)             { return g_sb.inodesize; }
WASM_EXPORT uint32_t xfs_sb_get_inopblock(void)             { return g_sb.inopblock; }
WASM_EXPORT const uint8_t *xfs_sb_get_fname_ptr(void)       { return g_sb.fname; }
WASM_EXPORT uint32_t xfs_sb_get_blocklog(void)              { return g_sb.blocklog; }
WASM_EXPORT uint32_t xfs_sb_get_sectlog(void)               { return g_sb.sectlog; }
WASM_EXPORT uint32_t xfs_sb_get_inodelog(void)              { return g_sb.inodelog; }
WASM_EXPORT uint32_t xfs_sb_get_inopblog(void)              { return g_sb.inopblog; }
WASM_EXPORT uint32_t xfs_sb_get_agblklog(void)              { return g_sb.agblklog; }
WASM_EXPORT uint32_t xfs_sb_get_features_compat(void)       { return g_sb.features_compat; }
WASM_EXPORT uint32_t xfs_sb_get_features_ro_compat(void)    { return g_sb.features_ro_compat; }
WASM_EXPORT uint32_t xfs_sb_get_features_incompat(void)     { return g_sb.features_incompat; }
WASM_EXPORT uint32_t xfs_sb_get_features_incompat_log(void) { return g_sb.features_incompat_log; }
WASM_EXPORT uint32_t xfs_sb_get_crc(void)                   { return g_sb.crc; }
WASM_EXPORT uint32_t xfs_sb_get_lsn_lo(void)                { return g_sb.lsn_lo; }
WASM_EXPORT uint32_t xfs_sb_get_lsn_hi(void)                { return g_sb.lsn_hi; }
WASM_EXPORT uint32_t xfs_sb_get_crc_valid(void)             { return g_sb.crc_valid; }

/* ---- XFS v5 AGF (Allocation Group Free Space) ---- */

WASM_EXPORT int32_t xfs_agf_init_defaults(uint32_t seqno, uint32_t length) {
    if (length == 0u) {
        return XFS_ERR_BAD_GEOMETRY;
    }
    xfs_zero_bytes(&g_agf, (uint32_t)sizeof(g_agf));
    g_agf.magicnum = XFS_AGF_MAGIC;
    g_agf.versionnum = XFS_AGF_VERSION;
    g_agf.seqno = seqno;
    g_agf.length = length;
    g_agf.bnoroot = 1u;
    g_agf.cntroot = 2u;
    g_agf.bnolevel = 1u;
    g_agf.cntlevel = 1u;
    return XFS_OK;
}

WASM_EXPORT void xfs_agf_set_roots(
    uint32_t bnoroot,
    uint32_t cntroot,
    uint32_t rmaproot,
    uint32_t refcntroot
) {
    g_agf.bnoroot = bnoroot;
    g_agf.cntroot = cntroot;
    g_agf.rmaproot = rmaproot;
    g_agf.refcount_root = refcntroot;
}

WASM_EXPORT void xfs_agf_set_levels(
    uint32_t bnolevel,
    uint32_t cntlevel,
    uint32_t rmaplevel,
    uint32_t refcntlevel
) {
    g_agf.bnolevel = bnolevel;
    g_agf.cntlevel = cntlevel;
    g_agf.rmaplevel = rmaplevel;
    g_agf.refcount_level = refcntlevel;
}

WASM_EXPORT void xfs_agf_set_freelist(uint32_t flfirst, uint32_t fllast, uint32_t flcount) {
    g_agf.flfirst = flfirst;
    g_agf.fllast = fllast;
    g_agf.flcount = flcount;
}

WASM_EXPORT void xfs_agf_set_free_stats(uint32_t freeblks, uint32_t longest, uint32_t btreeblks) {
    g_agf.freeblks = freeblks;
    g_agf.longest = longest;
    g_agf.btreeblks = btreeblks;
}

WASM_EXPORT void xfs_agf_set_blocks(uint32_t rmap_blocks, uint32_t refcount_blocks) {
    g_agf.rmap_blocks = rmap_blocks;
    g_agf.refcount_blocks = refcount_blocks;
}

WASM_EXPORT void xfs_agf_set_uuid(const uint8_t *uuid16) {
    if (uuid16 != NULL) {
        xfs_copy_bytes(g_agf.uuid, uuid16, XFS_UUID_LEN);
    }
}

WASM_EXPORT void xfs_agf_set_lsn(uint32_t lo, uint32_t hi) {
    g_agf.lsn_lo = lo;
    g_agf.lsn_hi = hi;
}

WASM_EXPORT uint32_t xfs_agf_verify_crc(const uint8_t *data, uint32_t len) {
    if (data == NULL || len < XFS_AGF_MIN_SIZE) {
        return 0u;
    }
    return xfs_crc32c_verify_at(data, len, XFS_AGF_OFF_CRC);
}

WASM_EXPORT int32_t xfs_agf_encode(uint8_t *out, uint32_t out_len) {
    if (out == NULL) {
        return XFS_ERR_NULL;
    }
    if (out_len < XFS_AGF_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    xfs_zero_bytes(out, out_len);

    xfs_be32_write(out + XFS_AGF_OFF_MAGIC, g_agf.magicnum ? g_agf.magicnum : XFS_AGF_MAGIC);
    xfs_be32_write(out + XFS_AGF_OFF_VERSIONNUM, g_agf.versionnum ? g_agf.versionnum : XFS_AGF_VERSION);
    xfs_be32_write(out + XFS_AGF_OFF_SEQNO, g_agf.seqno);
    xfs_be32_write(out + XFS_AGF_OFF_LENGTH, g_agf.length);
    xfs_be32_write(out + XFS_AGF_OFF_BNOROOT, g_agf.bnoroot);
    xfs_be32_write(out + XFS_AGF_OFF_CNTROOT, g_agf.cntroot);
    xfs_be32_write(out + XFS_AGF_OFF_RMAPROOT, g_agf.rmaproot);
    xfs_be32_write(out + XFS_AGF_OFF_BNOLEVEL, g_agf.bnolevel);
    xfs_be32_write(out + XFS_AGF_OFF_CNTLEVEL, g_agf.cntlevel);
    xfs_be32_write(out + XFS_AGF_OFF_RMAPLEVEL, g_agf.rmaplevel);
    xfs_be32_write(out + XFS_AGF_OFF_FLFIRST, g_agf.flfirst);
    xfs_be32_write(out + XFS_AGF_OFF_FLLAST, g_agf.fllast);
    xfs_be32_write(out + XFS_AGF_OFF_FLCOUNT, g_agf.flcount);
    xfs_be32_write(out + XFS_AGF_OFF_FREEBLKS, g_agf.freeblks);
    xfs_be32_write(out + XFS_AGF_OFF_LONGEST, g_agf.longest);
    xfs_be32_write(out + XFS_AGF_OFF_BTREEBLKS, g_agf.btreeblks);
    xfs_copy_bytes(out + XFS_AGF_OFF_UUID, g_agf.uuid, XFS_UUID_LEN);
    xfs_be32_write(out + XFS_AGF_OFF_RMAP_BLOCKS, g_agf.rmap_blocks);
    xfs_be32_write(out + XFS_AGF_OFF_REFCNT_BLKS, g_agf.refcount_blocks);
    xfs_be32_write(out + XFS_AGF_OFF_REFCNT_ROOT, g_agf.refcount_root);
    xfs_be32_write(out + XFS_AGF_OFF_REFCNT_LEVEL, g_agf.refcount_level);
    xfs_be64_write(out + XFS_AGF_OFF_LSN, g_agf.lsn_hi, g_agf.lsn_lo);
    xfs_be32_write(out + XFS_AGF_OFF_SPARE2, g_agf.spare2);

    g_agf.crc = xfs_crc32c_write_at(out, out_len, XFS_AGF_OFF_CRC);
    g_agf.crc_valid = 1u;
    return XFS_OK;
}

WASM_EXPORT int32_t xfs_agf_parse(const uint8_t *data, uint32_t len) {
    uint32_t magic;
    if (data == NULL) {
        return XFS_ERR_NULL;
    }
    if (len < XFS_AGF_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    magic = xfs_be32_read(data + XFS_AGF_OFF_MAGIC);
    if (magic != XFS_AGF_MAGIC) {
        return XFS_ERR_BAD_MAGIC;
    }

    xfs_zero_bytes(&g_agf, (uint32_t)sizeof(g_agf));
    g_agf.magicnum = magic;
    g_agf.versionnum = xfs_be32_read(data + XFS_AGF_OFF_VERSIONNUM);
    if (g_agf.versionnum != XFS_AGF_VERSION) {
        return XFS_ERR_BAD_VERSION;
    }
    g_agf.seqno = xfs_be32_read(data + XFS_AGF_OFF_SEQNO);
    g_agf.length = xfs_be32_read(data + XFS_AGF_OFF_LENGTH);
    g_agf.bnoroot = xfs_be32_read(data + XFS_AGF_OFF_BNOROOT);
    g_agf.cntroot = xfs_be32_read(data + XFS_AGF_OFF_CNTROOT);
    g_agf.rmaproot = xfs_be32_read(data + XFS_AGF_OFF_RMAPROOT);
    g_agf.bnolevel = xfs_be32_read(data + XFS_AGF_OFF_BNOLEVEL);
    g_agf.cntlevel = xfs_be32_read(data + XFS_AGF_OFF_CNTLEVEL);
    g_agf.rmaplevel = xfs_be32_read(data + XFS_AGF_OFF_RMAPLEVEL);
    g_agf.flfirst = xfs_be32_read(data + XFS_AGF_OFF_FLFIRST);
    g_agf.fllast = xfs_be32_read(data + XFS_AGF_OFF_FLLAST);
    g_agf.flcount = xfs_be32_read(data + XFS_AGF_OFF_FLCOUNT);
    g_agf.freeblks = xfs_be32_read(data + XFS_AGF_OFF_FREEBLKS);
    g_agf.longest = xfs_be32_read(data + XFS_AGF_OFF_LONGEST);
    g_agf.btreeblks = xfs_be32_read(data + XFS_AGF_OFF_BTREEBLKS);
    xfs_copy_bytes(g_agf.uuid, data + XFS_AGF_OFF_UUID, XFS_UUID_LEN);
    g_agf.rmap_blocks = xfs_be32_read(data + XFS_AGF_OFF_RMAP_BLOCKS);
    g_agf.refcount_blocks = xfs_be32_read(data + XFS_AGF_OFF_REFCNT_BLKS);
    g_agf.refcount_root = xfs_be32_read(data + XFS_AGF_OFF_REFCNT_ROOT);
    g_agf.refcount_level = xfs_be32_read(data + XFS_AGF_OFF_REFCNT_LEVEL);
    xfs_be64_read(data + XFS_AGF_OFF_LSN, &g_agf.lsn_hi, &g_agf.lsn_lo);
    g_agf.crc = xfs_be32_read(data + XFS_AGF_OFF_CRC);
    g_agf.spare2 = xfs_be32_read(data + XFS_AGF_OFF_SPARE2);

    g_agf.crc_valid = xfs_crc32c_verify_at(data, len, XFS_AGF_OFF_CRC);
    return XFS_OK;
}

WASM_EXPORT uint32_t xfs_agf_get_magic(void)            { return g_agf.magicnum; }
WASM_EXPORT uint32_t xfs_agf_get_versionnum(void)       { return g_agf.versionnum; }
WASM_EXPORT uint32_t xfs_agf_get_seqno(void)            { return g_agf.seqno; }
WASM_EXPORT uint32_t xfs_agf_get_length(void)           { return g_agf.length; }
WASM_EXPORT uint32_t xfs_agf_get_bnoroot(void)          { return g_agf.bnoroot; }
WASM_EXPORT uint32_t xfs_agf_get_cntroot(void)          { return g_agf.cntroot; }
WASM_EXPORT uint32_t xfs_agf_get_rmaproot(void)         { return g_agf.rmaproot; }
WASM_EXPORT uint32_t xfs_agf_get_refcntroot(void)       { return g_agf.refcount_root; }
WASM_EXPORT uint32_t xfs_agf_get_bnolevel(void)         { return g_agf.bnolevel; }
WASM_EXPORT uint32_t xfs_agf_get_cntlevel(void)         { return g_agf.cntlevel; }
WASM_EXPORT uint32_t xfs_agf_get_rmaplevel(void)        { return g_agf.rmaplevel; }
WASM_EXPORT uint32_t xfs_agf_get_refcntlevel(void)      { return g_agf.refcount_level; }
WASM_EXPORT uint32_t xfs_agf_get_flfirst(void)          { return g_agf.flfirst; }
WASM_EXPORT uint32_t xfs_agf_get_fllast(void)           { return g_agf.fllast; }
WASM_EXPORT uint32_t xfs_agf_get_flcount(void)          { return g_agf.flcount; }
WASM_EXPORT uint32_t xfs_agf_get_freeblks(void)         { return g_agf.freeblks; }
WASM_EXPORT uint32_t xfs_agf_get_longest(void)          { return g_agf.longest; }
WASM_EXPORT uint32_t xfs_agf_get_btreeblks(void)        { return g_agf.btreeblks; }
WASM_EXPORT uint32_t xfs_agf_get_rmap_blocks(void)      { return g_agf.rmap_blocks; }
WASM_EXPORT uint32_t xfs_agf_get_refcount_blocks(void)  { return g_agf.refcount_blocks; }
WASM_EXPORT const uint8_t *xfs_agf_get_uuid_ptr(void)   { return g_agf.uuid; }
WASM_EXPORT uint32_t xfs_agf_get_lsn_lo(void)           { return g_agf.lsn_lo; }
WASM_EXPORT uint32_t xfs_agf_get_lsn_hi(void)           { return g_agf.lsn_hi; }
WASM_EXPORT uint32_t xfs_agf_get_crc(void)              { return g_agf.crc; }
WASM_EXPORT uint32_t xfs_agf_get_crc_valid(void)        { return g_agf.crc_valid; }

/* ---- XFS v5 AGI (Allocation Group Inode) ---- */

WASM_EXPORT int32_t xfs_agi_init_defaults(uint32_t seqno, uint32_t length) {
    uint32_t i;
    if (length == 0u) {
        return XFS_ERR_BAD_GEOMETRY;
    }
    xfs_zero_bytes(&g_agi, (uint32_t)sizeof(g_agi));
    g_agi.magicnum = XFS_AGI_MAGIC;
    g_agi.versionnum = XFS_AGI_VERSION;
    g_agi.seqno = seqno;
    g_agi.length = length;
    g_agi.root = 3u;
    g_agi.level = 1u;
    g_agi.newino = XFS_NULLAGINO;
    g_agi.dirino = XFS_NULLAGINO;
    for (i = 0u; i < XFS_AGI_UNLINKED_BUCKETS; i++) {
        g_agi.unlinked[i] = XFS_NULLAGINO;
    }
    return XFS_OK;
}

WASM_EXPORT void xfs_agi_set_stats(uint32_t count, uint32_t root, uint32_t level, uint32_t freecount) {
    g_agi.count = count;
    g_agi.root = root;
    g_agi.level = level;
    g_agi.freecount = freecount;
}

WASM_EXPORT void xfs_agi_set_hints(uint32_t newino, uint32_t dirino) {
    g_agi.newino = newino;
    g_agi.dirino = dirino;
}

WASM_EXPORT void xfs_agi_set_free_btree(
    uint32_t free_root,
    uint32_t free_level,
    uint32_t iblocks,
    uint32_t fblocks
) {
    g_agi.free_root = free_root;
    g_agi.free_level = free_level;
    g_agi.iblocks = iblocks;
    g_agi.fblocks = fblocks;
}

WASM_EXPORT void xfs_agi_set_unlinked(uint32_t index, uint32_t agino) {
    if (index < XFS_AGI_UNLINKED_BUCKETS) {
        g_agi.unlinked[index] = agino;
    }
}

WASM_EXPORT void xfs_agi_set_uuid(const uint8_t *uuid16) {
    if (uuid16 != NULL) {
        xfs_copy_bytes(g_agi.uuid, uuid16, XFS_UUID_LEN);
    }
}

WASM_EXPORT void xfs_agi_set_lsn(uint32_t lo, uint32_t hi) {
    g_agi.lsn_lo = lo;
    g_agi.lsn_hi = hi;
}

WASM_EXPORT uint32_t xfs_agi_verify_crc(const uint8_t *data, uint32_t len) {
    if (data == NULL || len < XFS_AGI_MIN_SIZE) {
        return 0u;
    }
    return xfs_crc32c_verify_at(data, len, XFS_AGI_OFF_CRC);
}

WASM_EXPORT int32_t xfs_agi_encode(uint8_t *out, uint32_t out_len) {
    uint32_t i;
    if (out == NULL) {
        return XFS_ERR_NULL;
    }
    if (out_len < XFS_AGI_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    xfs_zero_bytes(out, out_len);

    xfs_be32_write(out + XFS_AGI_OFF_MAGIC, g_agi.magicnum ? g_agi.magicnum : XFS_AGI_MAGIC);
    xfs_be32_write(out + XFS_AGI_OFF_VERSIONNUM, g_agi.versionnum ? g_agi.versionnum : XFS_AGI_VERSION);
    xfs_be32_write(out + XFS_AGI_OFF_SEQNO, g_agi.seqno);
    xfs_be32_write(out + XFS_AGI_OFF_LENGTH, g_agi.length);
    xfs_be32_write(out + XFS_AGI_OFF_COUNT, g_agi.count);
    xfs_be32_write(out + XFS_AGI_OFF_ROOT, g_agi.root);
    xfs_be32_write(out + XFS_AGI_OFF_LEVEL, g_agi.level);
    xfs_be32_write(out + XFS_AGI_OFF_FREECOUNT, g_agi.freecount);
    xfs_be32_write(out + XFS_AGI_OFF_NEWINO, g_agi.newino);
    xfs_be32_write(out + XFS_AGI_OFF_DIRINO, g_agi.dirino);
    for (i = 0u; i < XFS_AGI_UNLINKED_BUCKETS; i++) {
        xfs_be32_write(out + XFS_AGI_OFF_UNLINKED + (i * 4u), g_agi.unlinked[i]);
    }
    xfs_copy_bytes(out + XFS_AGI_OFF_UUID, g_agi.uuid, XFS_UUID_LEN);
    xfs_be32_write(out + XFS_AGI_OFF_PAD32, g_agi.pad32);
    xfs_be64_write(out + XFS_AGI_OFF_LSN, g_agi.lsn_hi, g_agi.lsn_lo);
    xfs_be32_write(out + XFS_AGI_OFF_FREE_ROOT, g_agi.free_root);
    xfs_be32_write(out + XFS_AGI_OFF_FREE_LEVEL, g_agi.free_level);
    xfs_be32_write(out + XFS_AGI_OFF_IBLOCKS, g_agi.iblocks);
    xfs_be32_write(out + XFS_AGI_OFF_FBLOCKS, g_agi.fblocks);

    g_agi.crc = xfs_crc32c_write_at(out, out_len, XFS_AGI_OFF_CRC);
    g_agi.crc_valid = 1u;
    return XFS_OK;
}

WASM_EXPORT int32_t xfs_agi_parse(const uint8_t *data, uint32_t len) {
    uint32_t magic;
    uint32_t i;
    if (data == NULL) {
        return XFS_ERR_NULL;
    }
    if (len < XFS_AGI_MIN_SIZE) {
        return XFS_ERR_SHORT;
    }
    magic = xfs_be32_read(data + XFS_AGI_OFF_MAGIC);
    if (magic != XFS_AGI_MAGIC) {
        return XFS_ERR_BAD_MAGIC;
    }

    xfs_zero_bytes(&g_agi, (uint32_t)sizeof(g_agi));
    g_agi.magicnum = magic;
    g_agi.versionnum = xfs_be32_read(data + XFS_AGI_OFF_VERSIONNUM);
    if (g_agi.versionnum != XFS_AGI_VERSION) {
        return XFS_ERR_BAD_VERSION;
    }
    g_agi.seqno = xfs_be32_read(data + XFS_AGI_OFF_SEQNO);
    g_agi.length = xfs_be32_read(data + XFS_AGI_OFF_LENGTH);
    g_agi.count = xfs_be32_read(data + XFS_AGI_OFF_COUNT);
    g_agi.root = xfs_be32_read(data + XFS_AGI_OFF_ROOT);
    g_agi.level = xfs_be32_read(data + XFS_AGI_OFF_LEVEL);
    g_agi.freecount = xfs_be32_read(data + XFS_AGI_OFF_FREECOUNT);
    g_agi.newino = xfs_be32_read(data + XFS_AGI_OFF_NEWINO);
    g_agi.dirino = xfs_be32_read(data + XFS_AGI_OFF_DIRINO);
    for (i = 0u; i < XFS_AGI_UNLINKED_BUCKETS; i++) {
        g_agi.unlinked[i] = xfs_be32_read(data + XFS_AGI_OFF_UNLINKED + (i * 4u));
    }
    xfs_copy_bytes(g_agi.uuid, data + XFS_AGI_OFF_UUID, XFS_UUID_LEN);
    g_agi.crc = xfs_be32_read(data + XFS_AGI_OFF_CRC);
    g_agi.pad32 = xfs_be32_read(data + XFS_AGI_OFF_PAD32);
    xfs_be64_read(data + XFS_AGI_OFF_LSN, &g_agi.lsn_hi, &g_agi.lsn_lo);
    g_agi.free_root = xfs_be32_read(data + XFS_AGI_OFF_FREE_ROOT);
    g_agi.free_level = xfs_be32_read(data + XFS_AGI_OFF_FREE_LEVEL);
    g_agi.iblocks = xfs_be32_read(data + XFS_AGI_OFF_IBLOCKS);
    g_agi.fblocks = xfs_be32_read(data + XFS_AGI_OFF_FBLOCKS);

    g_agi.crc_valid = xfs_crc32c_verify_at(data, len, XFS_AGI_OFF_CRC);
    return XFS_OK;
}

WASM_EXPORT uint32_t xfs_agi_get_magic(void)            { return g_agi.magicnum; }
WASM_EXPORT uint32_t xfs_agi_get_versionnum(void)       { return g_agi.versionnum; }
WASM_EXPORT uint32_t xfs_agi_get_seqno(void)            { return g_agi.seqno; }
WASM_EXPORT uint32_t xfs_agi_get_length(void)           { return g_agi.length; }
WASM_EXPORT uint32_t xfs_agi_get_count(void)            { return g_agi.count; }
WASM_EXPORT uint32_t xfs_agi_get_root(void)             { return g_agi.root; }
WASM_EXPORT uint32_t xfs_agi_get_level(void)            { return g_agi.level; }
WASM_EXPORT uint32_t xfs_agi_get_freecount(void)        { return g_agi.freecount; }
WASM_EXPORT uint32_t xfs_agi_get_newino(void)           { return g_agi.newino; }
WASM_EXPORT uint32_t xfs_agi_get_dirino(void)           { return g_agi.dirino; }
WASM_EXPORT uint32_t xfs_agi_get_unlinked(uint32_t idx) {
    return (idx < XFS_AGI_UNLINKED_BUCKETS) ? g_agi.unlinked[idx] : XFS_NULLAGINO;
}
WASM_EXPORT const uint8_t *xfs_agi_get_uuid_ptr(void)   { return g_agi.uuid; }
WASM_EXPORT uint32_t xfs_agi_get_crc(void)              { return g_agi.crc; }
WASM_EXPORT uint32_t xfs_agi_get_lsn_lo(void)           { return g_agi.lsn_lo; }
WASM_EXPORT uint32_t xfs_agi_get_lsn_hi(void)           { return g_agi.lsn_hi; }
WASM_EXPORT uint32_t xfs_agi_get_free_root(void)        { return g_agi.free_root; }
WASM_EXPORT uint32_t xfs_agi_get_free_level(void)       { return g_agi.free_level; }
WASM_EXPORT uint32_t xfs_agi_get_iblocks(void)          { return g_agi.iblocks; }
WASM_EXPORT uint32_t xfs_agi_get_fblocks(void)          { return g_agi.fblocks; }
WASM_EXPORT uint32_t xfs_agi_get_crc_valid(void)        { return g_agi.crc_valid; }
