/*
 * Standalone freestanding wasm32 BSD UFS1/UFS2 FFS & Minix v1/v2/v3
 * superblock wire codec and pure C filesystem helpers.
 *
 * Implements:
 *   - Minix v1 (14/30 char), v2 (14/30 char), and v3 superblock (at offset
 *     1024): magic classification, decode, encode, and validation.
 *   - BSD UFS1 (magic 0x00011954 at SBLOCK_UFS1 = 8192) and UFS2 (magic
 *     0x19540119 at SBLOCK_UFS2 = 65536) superblock core fields: decode,
 *     encode, validate, fsmnt mount path, and volname helpers.
 *   - UFS cylinder group (CG_MAGIC 0x090255) summary header decode helper.
 *   - UFS/FFS block-to-byte, frag-to-block, and fsb-to-disk-sector offset
 *     conversion helpers.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + byte loops).
 *   - Avoid 64-bit patterns that emit __multi3.
 *   - Exported parameters use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;

/* ---- Module constants ---- */

#define MINIX_UFS_MODULE_VERSION  0x00010000u

/* Minix superblock location and magics */
#define MINIX_SB_OFFSET           1024u
#define MINIX_SB_V1_SIZE          20u
#define MINIX_SB_V2_SIZE          24u
#define MINIX_SB_V3_SIZE          32u

#define MINIX_MAGIC_V1_14         0x137Fu
#define MINIX_MAGIC_V1_30         0x138Fu
#define MINIX_MAGIC_V2_14         0x2468u
#define MINIX_MAGIC_V2_30         0x2478u
#define MINIX_MAGIC_V3            0x4D5Au

#define MINIX_CLASS_UNKNOWN       0u
#define MINIX_CLASS_V1_14         1u
#define MINIX_CLASS_V1_30         2u
#define MINIX_CLASS_V2_14         3u
#define MINIX_CLASS_V2_30         4u
#define MINIX_CLASS_V3            5u

#define MINIX_STATE_VALID         0x0001u
#define MINIX_STATE_ERROR         0x0002u

/* BSD UFS1 / UFS2 superblock locations and magics */
#define UFS_SBLOCK_UFS1           8192u
#define UFS_SBLOCK_UFS2           65536u
#define UFS_SBLOCK_SIZE           8192u
#define UFS_SB_MIN_SIZE           1376u /* offset 0x55C + 4 */

#define UFS1_MAGIC                0x00011954u
#define UFS2_MAGIC                0x19540119u
#define UFS1_MAGIC_BE             0x54190100u
#define UFS2_MAGIC_BE             0x19015419u

#define UFS_CG_MAGIC              0x090255u
#define UFS_CG_MAGIC_BE           0x55020900u
#define UFS_CG_HDR_SIZE           0x80u /* 128 bytes */

#define UFS_CLASS_UNKNOWN         0u
#define UFS_CLASS_UFS1            1u
#define UFS_CLASS_UFS2            2u

/* BSD struct fs field offsets */
#define UFS_OFF_FIRSTFIELD        0x0000u
#define UFS_OFF_SBLKNO            0x0008u
#define UFS_OFF_CBLKNO            0x000Cu
#define UFS_OFF_IBLKNO            0x0010u
#define UFS_OFF_DBLKNO            0x0014u
#define UFS_OFF_OLD_SIZE          0x0024u
#define UFS_OFF_OLD_DSIZE         0x0028u
#define UFS_OFF_NCG               0x002Cu
#define UFS_OFF_BSIZE             0x0030u
#define UFS_OFF_FSIZE             0x0034u
#define UFS_OFF_FRAG              0x0038u
#define UFS_OFF_MINFREE           0x003Cu
#define UFS_OFF_BMASK             0x0048u
#define UFS_OFF_FMASK             0x004Cu
#define UFS_OFF_BSHIFT            0x0050u
#define UFS_OFF_FSHIFT            0x0054u
#define UFS_OFF_FRAGSHIFT         0x0060u
#define UFS_OFF_FSBTODB           0x0064u
#define UFS_OFF_SBSIZE            0x0068u
#define UFS_OFF_OLD_CSADDR        0x0098u
#define UFS_OFF_CSSIZE            0x009Cu
#define UFS_OFF_CGSIZE            0x00A0u
#define UFS_OFF_FMOD              0x00D0u
#define UFS_OFF_CLEAN             0x00D1u
#define UFS_OFF_RONLY             0x00D2u
#define UFS_OFF_FSMNT             0x00D4u
#define UFS_FSMNT_LEN             468u
#define UFS_OFF_VOLNAME           0x02A8u
#define UFS_VOLNAME_LEN           32u
#define UFS_OFF_SBLOCKLOC         0x0430u
#define UFS_OFF_TIME              0x0468u
#define UFS_OFF_SIZE              0x0470u
#define UFS_OFF_DSIZE             0x0478u
#define UFS_OFF_CSADDR            0x0480u
#define UFS_OFF_MAGIC             0x055Cu

/* BSD struct cg field offsets */
#define CG_OFF_FIRSTFIELD         0x00u
#define CG_OFF_MAGIC              0x04u
#define CG_OFF_OLD_TIME           0x08u
#define CG_OFF_CGX                0x0Cu
#define CG_OFF_OLD_NCYL           0x10u
#define CG_OFF_OLD_NIBLK          0x12u
#define CG_OFF_NDBLK              0x14u
#define CG_OFF_CS_NDIR            0x18u
#define CG_OFF_CS_NBFREE          0x1Cu
#define CG_OFF_CS_NIFREE          0x20u
#define CG_OFF_CS_NFFREE          0x24u
#define CG_OFF_ROTOR              0x28u
#define CG_OFF_FROTOR             0x2Cu
#define CG_OFF_IROTOR             0x30u
#define CG_OFF_FRSUM              0x34u
#define CG_OFF_IUSEDOFF           0x5Cu
#define CG_OFF_FREEOFF            0x60u
#define CG_OFF_NEXTFREEOFF        0x64u
#define CG_OFF_CLUSTERSUMOFF      0x68u
#define CG_OFF_CLUSTEROFF         0x6Cu
#define CG_OFF_NCLUSTERBLKS       0x70u
#define CG_OFF_NIBLK              0x74u
#define CG_OFF_INITEDIBLK         0x78u
#define CG_OFF_UNREFS             0x7Cu

/* Static error codes */
#define ERR_OK                    0u
#define ERR_NULL                  1u
#define ERR_SHORT_BUF             2u
#define ERR_BAD_MAGIC             3u
#define ERR_INVALID_FIELD         4u
#define ERR_BAD_VERSION           5u

/* ---- Static state & IO scratch buffer ---- */

#define IO_BUF_SIZE               8192u

static BYTE g_io_buf[IO_BUF_SIZE];

typedef struct {
    DWORD ninodes;
    DWORD nzones;
    DWORD zones;
    DWORD imap_blocks;
    DWORD zmap_blocks;
    DWORD firstdatazone;
    DWORD log_zone_size;
    DWORD max_size;
    DWORD magic;
    DWORD state;
    DWORD blocksize;
    DWORD disk_version;
    DWORD version_class;
    DWORD valid;
} MinixSbState;

typedef struct {
    DWORD sblkno;
    DWORD cblkno;
    DWORD iblkno;
    DWORD dblkno;
    DWORD ncg;
    DWORD bsize;
    DWORD fsize;
    DWORD frag;
    DWORD bshift;
    DWORD fshift;
    DWORD fragshift;
    DWORD fsbtodb;
    DWORD sbsize;
    DWORD csaddr_lo;
    DWORD csaddr_hi;
    DWORD cssize;
    DWORD cgsize;
    DWORD size_lo;
    DWORD size_hi;
    DWORD dsize_lo;
    DWORD dsize_hi;
    DWORD sblockloc_lo;
    DWORD sblockloc_hi;
    DWORD magic;
    DWORD clean;
    DWORD fmod;
    DWORD ronly;
    DWORD minfree;
    DWORD ufs_class;
    DWORD big_endian;
    DWORD valid;
    BYTE  fsmnt[UFS_FSMNT_LEN];
    BYTE  volname[UFS_VOLNAME_LEN];
} UfsSbState;

typedef struct {
    DWORD magic;
    DWORD cgx;
    DWORD ndblk;
    DWORD cs_ndir;
    DWORD cs_nbfree;
    DWORD cs_nifree;
    DWORD cs_nffree;
    DWORD rotor;
    DWORD frotor;
    DWORD irotor;
    DWORD frsum[8];
    DWORD iusedoff;
    DWORD freeoff;
    DWORD nextfreeoff;
    DWORD clustersumoff;
    DWORD clusteroff;
    DWORD nclusterblks;
    DWORD niblk;
    DWORD initediblk;
    DWORD unrefs;
    DWORD big_endian;
    DWORD valid;
} UfsCgState;

static MinixSbState g_minix;
static UfsSbState   g_ufs;
static UfsCgState   g_cg;

/* ---- Internal pure C memory & endian helpers ---- */

INTERNAL void mem_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy_bounded(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
        | ((DWORD)p[1] << 8)
        | ((DWORD)p[2] << 16)
        | ((DWORD)p[3] << 24);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24)
        | ((DWORD)p[1] << 16)
        | ((DWORD)p[2] << 8)
        | (DWORD)p[3];
}

INTERNAL DWORD read_u32_dir(const BYTE *p, DWORD be) {
    return be ? read_be32(p) : read_le32(p);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_u32_dir(BYTE *p, DWORD v, DWORD be) {
    if (be) {
        write_be32(p, v);
    } else {
        write_le32(p, v);
    }
}

INTERNAL DWORD is_pow2(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

INTERNAL DWORD cstr_len_bounded(const BYTE *s, DWORD max_len) {
    DWORD i;
    for (i = 0u; i < max_len; i++) {
        if (s[i] == 0u) {
            return i;
        }
    }
    return max_len;
}

INTERNAL void minix_clear_state(void) {
    mem_zero((BYTE *)&g_minix, (DWORD)sizeof(g_minix));
}

INTERNAL void ufs_clear_state(void) {
    mem_zero((BYTE *)&g_ufs, (DWORD)sizeof(g_ufs));
}

INTERNAL void cg_clear_state(void) {
    mem_zero((BYTE *)&g_cg, (DWORD)sizeof(g_cg));
}

/* ---- Module info & scratch buffer exports ---- */

WASM_EXPORT DWORD minix_ufs_version(void) {
    return MINIX_UFS_MODULE_VERSION;
}

WASM_EXPORT BYTE *minix_ufs_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD minix_ufs_io_buf_size(void) {
    return IO_BUF_SIZE;
}

WASM_EXPORT DWORD minix_sb_offset(void) {
    return MINIX_SB_OFFSET;
}

WASM_EXPORT DWORD ufs_sblock_offset(DWORD ufs_class) {
    if (ufs_class == UFS_CLASS_UFS1) {
        return UFS_SBLOCK_UFS1;
    }
    if (ufs_class == UFS_CLASS_UFS2) {
        return UFS_SBLOCK_UFS2;
    }
    return 0u;
}

/* ---- Minix v1 / v2 / v3 superblock codec ---- */

WASM_EXPORT DWORD minix_classify_magic(DWORD magic) {
    switch (magic & 0xFFFFu) {
    case MINIX_MAGIC_V1_14:
        return MINIX_CLASS_V1_14;
    case MINIX_MAGIC_V1_30:
        return MINIX_CLASS_V1_30;
    case MINIX_MAGIC_V2_14:
        return MINIX_CLASS_V2_14;
    case MINIX_MAGIC_V2_30:
        return MINIX_CLASS_V2_30;
    case MINIX_MAGIC_V3:
        return MINIX_CLASS_V3;
    default:
        return MINIX_CLASS_UNKNOWN;
    }
}

WASM_EXPORT DWORD minix_magic_name_len(DWORD magic) {
    DWORD cls = minix_classify_magic(magic);
    if (cls == MINIX_CLASS_V1_14 || cls == MINIX_CLASS_V2_14) {
        return 14u;
    }
    if (cls == MINIX_CLASS_V1_30 || cls == MINIX_CLASS_V2_30) {
        return 30u;
    }
    if (cls == MINIX_CLASS_V3) {
        return 60u;
    }
    return 0u;
}

WASM_EXPORT void minix_reset(void) {
    minix_clear_state();
}

WASM_EXPORT DWORD minix_decode_sb(const BYTE *buf, DWORD len) {
    DWORD magic_v12;
    DWORD magic_v3;
    DWORD cls;

    if (buf == (const BYTE *)0) {
        return ERR_NULL;
    }
    minix_clear_state();
    if (len < MINIX_SB_V1_SIZE) {
        return ERR_SHORT_BUF;
    }

    /* Try v3 first if buffer is large enough (magic at offset 24). */
    if (len >= MINIX_SB_V3_SIZE) {
        magic_v3 = (DWORD)read_le16(buf + 24u);
        if (magic_v3 == MINIX_MAGIC_V3) {
            g_minix.ninodes       = read_le32(buf + 0u);
            g_minix.imap_blocks   = (DWORD)read_le16(buf + 6u);
            g_minix.zmap_blocks   = (DWORD)read_le16(buf + 8u);
            g_minix.firstdatazone = (DWORD)read_le16(buf + 10u);
            g_minix.log_zone_size = (DWORD)read_le16(buf + 12u);
            g_minix.max_size      = read_le32(buf + 16u);
            g_minix.zones         = read_le32(buf + 20u);
            g_minix.nzones        = g_minix.zones;
            g_minix.magic         = magic_v3;
            g_minix.blocksize     = (DWORD)read_le16(buf + 28u);
            g_minix.disk_version  = (DWORD)buf[30u];
            g_minix.state         = MINIX_STATE_VALID;
            g_minix.version_class = MINIX_CLASS_V3;
            g_minix.valid         = 1u;
            return ERR_OK;
        }
    }

    /* Otherwise decode v1/v2 (magic at offset 16). */
    magic_v12 = (DWORD)read_le16(buf + 16u);
    cls = minix_classify_magic(magic_v12);
    if (cls == MINIX_CLASS_UNKNOWN || cls == MINIX_CLASS_V3) {
        return ERR_BAD_MAGIC;
    }

    g_minix.ninodes       = (DWORD)read_le16(buf + 0u);
    g_minix.nzones        = (DWORD)read_le16(buf + 2u);
    g_minix.imap_blocks   = (DWORD)read_le16(buf + 4u);
    g_minix.zmap_blocks   = (DWORD)read_le16(buf + 6u);
    g_minix.firstdatazone = (DWORD)read_le16(buf + 8u);
    g_minix.log_zone_size = (DWORD)read_le16(buf + 10u);
    g_minix.max_size      = read_le32(buf + 12u);
    g_minix.magic         = magic_v12;
    g_minix.state         = (DWORD)read_le16(buf + 18u);
    g_minix.blocksize     = 1024u;
    g_minix.disk_version  = 0u;
    g_minix.version_class = cls;

    if (cls == MINIX_CLASS_V2_14 || cls == MINIX_CLASS_V2_30) {
        if (len < MINIX_SB_V2_SIZE) {
            minix_clear_state();
            return ERR_SHORT_BUF;
        }
        g_minix.zones = read_le32(buf + 20u);
    } else {
        g_minix.zones = g_minix.nzones;
    }

    g_minix.valid = 1u;
    return ERR_OK;
}

WASM_EXPORT DWORD minix_decode_io_buf(DWORD len) {
    if (len > IO_BUF_SIZE) {
        len = IO_BUF_SIZE;
    }
    return minix_decode_sb(g_io_buf, len);
}

WASM_EXPORT DWORD minix_validate(void) {
    if (!g_minix.valid) {
        return ERR_BAD_MAGIC;
    }
    if (g_minix.ninodes == 0u || g_minix.zones == 0u) {
        return ERR_INVALID_FIELD;
    }
    if (g_minix.imap_blocks == 0u || g_minix.zmap_blocks == 0u) {
        return ERR_INVALID_FIELD;
    }
    if (g_minix.firstdatazone >= g_minix.zones) {
        return ERR_INVALID_FIELD;
    }
    if (g_minix.log_zone_size > 16u) {
        return ERR_INVALID_FIELD;
    }
    if (g_minix.version_class == MINIX_CLASS_V3) {
        if (!is_pow2(g_minix.blocksize) || g_minix.blocksize < 512u || g_minix.blocksize > 65536u) {
            return ERR_INVALID_FIELD;
        }
    }
    return ERR_OK;
}

WASM_EXPORT DWORD minix_encode_sb(BYTE *out, DWORD max_len) {
    DWORD cls;

    if (out == (BYTE *)0) {
        return 0u;
    }
    if (!g_minix.valid) {
        return 0u;
    }

    cls = minix_classify_magic(g_minix.magic);
    if (cls == MINIX_CLASS_V3) {
        if (max_len < MINIX_SB_V3_SIZE) {
            return 0u;
        }
        mem_zero(out, MINIX_SB_V3_SIZE);
        write_le32(out + 0u, g_minix.ninodes);
        write_le16(out + 4u, 0u);
        write_le16(out + 6u, (WORD)g_minix.imap_blocks);
        write_le16(out + 8u, (WORD)g_minix.zmap_blocks);
        write_le16(out + 10u, (WORD)g_minix.firstdatazone);
        write_le16(out + 12u, (WORD)g_minix.log_zone_size);
        write_le16(out + 14u, 0u);
        write_le32(out + 16u, g_minix.max_size);
        write_le32(out + 20u, g_minix.zones);
        write_le16(out + 24u, (WORD)MINIX_MAGIC_V3);
        write_le16(out + 26u, 0u);
        write_le16(out + 28u, (WORD)g_minix.blocksize);
        out[30u] = (BYTE)(g_minix.disk_version & 0xFFu);
        out[31u] = 0u;
        return MINIX_SB_V3_SIZE;
    }

    if (cls == MINIX_CLASS_V2_14 || cls == MINIX_CLASS_V2_30) {
        if (max_len < MINIX_SB_V2_SIZE) {
            return 0u;
        }
        mem_zero(out, MINIX_SB_V2_SIZE);
        write_le16(out + 0u, (WORD)g_minix.ninodes);
        write_le16(out + 2u, (WORD)g_minix.nzones);
        write_le16(out + 4u, (WORD)g_minix.imap_blocks);
        write_le16(out + 6u, (WORD)g_minix.zmap_blocks);
        write_le16(out + 8u, (WORD)g_minix.firstdatazone);
        write_le16(out + 10u, (WORD)g_minix.log_zone_size);
        write_le32(out + 12u, g_minix.max_size);
        write_le16(out + 16u, (WORD)g_minix.magic);
        write_le16(out + 18u, (WORD)g_minix.state);
        write_le32(out + 20u, g_minix.zones);
        return MINIX_SB_V2_SIZE;
    }

    if (cls == MINIX_CLASS_V1_14 || cls == MINIX_CLASS_V1_30) {
        if (max_len < MINIX_SB_V1_SIZE) {
            return 0u;
        }
        mem_zero(out, MINIX_SB_V1_SIZE);
        write_le16(out + 0u, (WORD)g_minix.ninodes);
        write_le16(out + 2u, (WORD)g_minix.nzones);
        write_le16(out + 4u, (WORD)g_minix.imap_blocks);
        write_le16(out + 6u, (WORD)g_minix.zmap_blocks);
        write_le16(out + 8u, (WORD)g_minix.firstdatazone);
        write_le16(out + 10u, (WORD)g_minix.log_zone_size);
        write_le32(out + 12u, g_minix.max_size);
        write_le16(out + 16u, (WORD)g_minix.magic);
        write_le16(out + 18u, (WORD)g_minix.state);
        return MINIX_SB_V1_SIZE;
    }

    return 0u;
}

WASM_EXPORT DWORD minix_encode_io_buf(void) {
    return minix_encode_sb(g_io_buf, IO_BUF_SIZE);
}

/* Minix state setters & getters */
WASM_EXPORT DWORD minix_set_fields(
    DWORD magic,
    DWORD ninodes,
    DWORD nzones,
    DWORD zones,
    DWORD imap_blocks,
    DWORD zmap_blocks,
    DWORD firstdatazone,
    DWORD log_zone_size,
    DWORD max_size,
    DWORD blocksize,
    DWORD disk_version,
    DWORD state
) {
    DWORD cls = minix_classify_magic(magic);
    if (cls == MINIX_CLASS_UNKNOWN) {
        return ERR_BAD_MAGIC;
    }
    minix_clear_state();
    g_minix.magic         = magic & 0xFFFFu;
    g_minix.version_class = cls;
    g_minix.ninodes       = ninodes;
    g_minix.nzones        = nzones;
    g_minix.zones         = zones;
    g_minix.imap_blocks   = imap_blocks;
    g_minix.zmap_blocks   = zmap_blocks;
    g_minix.firstdatazone = firstdatazone;
    g_minix.log_zone_size = log_zone_size;
    g_minix.max_size      = max_size;
    g_minix.blocksize     = (cls == MINIX_CLASS_V3) ? blocksize : 1024u;
    g_minix.disk_version  = (cls == MINIX_CLASS_V3) ? (disk_version & 0xFFu) : 0u;
    g_minix.state         = state & 0xFFFFu;
    g_minix.valid         = 1u;
    return ERR_OK;
}

WASM_EXPORT DWORD minix_get_ninodes(void)       { return g_minix.ninodes; }
WASM_EXPORT DWORD minix_get_nzones(void)        { return g_minix.nzones; }
WASM_EXPORT DWORD minix_get_zones(void)         { return g_minix.zones; }
WASM_EXPORT DWORD minix_get_imap_blocks(void)   { return g_minix.imap_blocks; }
WASM_EXPORT DWORD minix_get_zmap_blocks(void)   { return g_minix.zmap_blocks; }
WASM_EXPORT DWORD minix_get_firstdatazone(void) { return g_minix.firstdatazone; }
WASM_EXPORT DWORD minix_get_log_zone_size(void) { return g_minix.log_zone_size; }
WASM_EXPORT DWORD minix_get_max_size(void)      { return g_minix.max_size; }
WASM_EXPORT DWORD minix_get_magic(void)         { return g_minix.magic; }
WASM_EXPORT DWORD minix_get_state(void)         { return g_minix.state; }
WASM_EXPORT DWORD minix_get_blocksize(void)     { return g_minix.blocksize; }
WASM_EXPORT DWORD minix_get_disk_version(void)  { return g_minix.disk_version; }
WASM_EXPORT DWORD minix_get_version_class(void) { return g_minix.version_class; }

/* ---- BSD UFS1 / UFS2 superblock codec ---- */

WASM_EXPORT DWORD ufs_classify_magic(DWORD magic) {
    if (magic == UFS1_MAGIC || magic == UFS1_MAGIC_BE) {
        return UFS_CLASS_UFS1;
    }
    if (magic == UFS2_MAGIC || magic == UFS2_MAGIC_BE) {
        return UFS_CLASS_UFS2;
    }
    return UFS_CLASS_UNKNOWN;
}

WASM_EXPORT void ufs_reset(void) {
    ufs_clear_state();
}

WASM_EXPORT DWORD ufs_decode_sb(const BYTE *buf, DWORD len) {
    DWORD raw_magic;
    DWORD be = 0u;
    DWORD cls = UFS_CLASS_UNKNOWN;

    if (buf == (const BYTE *)0) {
        return ERR_NULL;
    }
    ufs_clear_state();
    if (len < UFS_SB_MIN_SIZE) {
        return ERR_SHORT_BUF;
    }

    raw_magic = read_le32(buf + UFS_OFF_MAGIC);
    if (raw_magic == UFS1_MAGIC) {
        cls = UFS_CLASS_UFS1;
        be = 0u;
    } else if (raw_magic == UFS2_MAGIC) {
        cls = UFS_CLASS_UFS2;
        be = 0u;
    } else if (raw_magic == UFS1_MAGIC_BE) {
        cls = UFS_CLASS_UFS1;
        be = 1u;
    } else if (raw_magic == UFS2_MAGIC_BE) {
        cls = UFS_CLASS_UFS2;
        be = 1u;
    } else {
        return ERR_BAD_MAGIC;
    }

    g_ufs.ufs_class  = cls;
    g_ufs.big_endian = be;
    g_ufs.magic      = read_u32_dir(buf + UFS_OFF_MAGIC, be);
    g_ufs.sblkno     = read_u32_dir(buf + UFS_OFF_SBLKNO, be);
    g_ufs.cblkno     = read_u32_dir(buf + UFS_OFF_CBLKNO, be);
    g_ufs.iblkno     = read_u32_dir(buf + UFS_OFF_IBLKNO, be);
    g_ufs.dblkno     = read_u32_dir(buf + UFS_OFF_DBLKNO, be);
    g_ufs.ncg        = read_u32_dir(buf + UFS_OFF_NCG, be);
    g_ufs.bsize      = read_u32_dir(buf + UFS_OFF_BSIZE, be);
    g_ufs.fsize      = read_u32_dir(buf + UFS_OFF_FSIZE, be);
    g_ufs.frag       = read_u32_dir(buf + UFS_OFF_FRAG, be);
    g_ufs.minfree    = read_u32_dir(buf + UFS_OFF_MINFREE, be);
    g_ufs.bshift     = read_u32_dir(buf + UFS_OFF_BSHIFT, be);
    g_ufs.fshift     = read_u32_dir(buf + UFS_OFF_FSHIFT, be);
    g_ufs.fragshift  = read_u32_dir(buf + UFS_OFF_FRAGSHIFT, be);
    g_ufs.fsbtodb    = read_u32_dir(buf + UFS_OFF_FSBTODB, be);
    g_ufs.sbsize     = read_u32_dir(buf + UFS_OFF_SBSIZE, be);
    g_ufs.cssize     = read_u32_dir(buf + UFS_OFF_CSSIZE, be);
    g_ufs.cgsize     = read_u32_dir(buf + UFS_OFF_CGSIZE, be);
    g_ufs.fmod       = (DWORD)buf[UFS_OFF_FMOD];
    g_ufs.clean      = (DWORD)buf[UFS_OFF_CLEAN];
    g_ufs.ronly      = (DWORD)buf[UFS_OFF_RONLY];

    if (cls == UFS_CLASS_UFS1) {
        g_ufs.size_lo      = read_u32_dir(buf + UFS_OFF_OLD_SIZE, be);
        g_ufs.size_hi      = 0u;
        g_ufs.dsize_lo     = read_u32_dir(buf + UFS_OFF_OLD_DSIZE, be);
        g_ufs.dsize_hi     = 0u;
        g_ufs.csaddr_lo    = read_u32_dir(buf + UFS_OFF_OLD_CSADDR, be);
        g_ufs.csaddr_hi    = 0u;
        g_ufs.sblockloc_lo = UFS_SBLOCK_UFS1;
        g_ufs.sblockloc_hi = 0u;
    } else {
        if (be) {
            g_ufs.sblockloc_hi = read_be32(buf + UFS_OFF_SBLOCKLOC);
            g_ufs.sblockloc_lo = read_be32(buf + UFS_OFF_SBLOCKLOC + 4u);
            g_ufs.size_hi      = read_be32(buf + UFS_OFF_SIZE);
            g_ufs.size_lo      = read_be32(buf + UFS_OFF_SIZE + 4u);
            g_ufs.dsize_hi     = read_be32(buf + UFS_OFF_DSIZE);
            g_ufs.dsize_lo     = read_be32(buf + UFS_OFF_DSIZE + 4u);
            g_ufs.csaddr_hi    = read_be32(buf + UFS_OFF_CSADDR);
            g_ufs.csaddr_lo    = read_be32(buf + UFS_OFF_CSADDR + 4u);
        } else {
            g_ufs.sblockloc_lo = read_le32(buf + UFS_OFF_SBLOCKLOC);
            g_ufs.sblockloc_hi = read_le32(buf + UFS_OFF_SBLOCKLOC + 4u);
            g_ufs.size_lo      = read_le32(buf + UFS_OFF_SIZE);
            g_ufs.size_hi      = read_le32(buf + UFS_OFF_SIZE + 4u);
            g_ufs.dsize_lo     = read_le32(buf + UFS_OFF_DSIZE);
            g_ufs.dsize_hi     = read_le32(buf + UFS_OFF_DSIZE + 4u);
            g_ufs.csaddr_lo    = read_le32(buf + UFS_OFF_CSADDR);
            g_ufs.csaddr_hi    = read_le32(buf + UFS_OFF_CSADDR + 4u);
        }
    }

    mem_copy_bounded(g_ufs.fsmnt, buf + UFS_OFF_FSMNT, UFS_FSMNT_LEN);
    g_ufs.fsmnt[UFS_FSMNT_LEN - 1u] = 0u;

    mem_copy_bounded(g_ufs.volname, buf + UFS_OFF_VOLNAME, UFS_VOLNAME_LEN);
    g_ufs.volname[UFS_VOLNAME_LEN - 1u] = 0u;

    g_ufs.valid = 1u;
    return ERR_OK;
}

WASM_EXPORT DWORD ufs_decode_io_buf(DWORD len) {
    if (len > IO_BUF_SIZE) {
        len = IO_BUF_SIZE;
    }
    return ufs_decode_sb(g_io_buf, len);
}

WASM_EXPORT DWORD ufs_validate(void) {
    DWORD expected_bsize;
    DWORD expected_fsize;

    if (!g_ufs.valid) {
        return ERR_BAD_MAGIC;
    }
    if (g_ufs.ufs_class != UFS_CLASS_UFS1 && g_ufs.ufs_class != UFS_CLASS_UFS2) {
        return ERR_BAD_MAGIC;
    }
    if (!is_pow2(g_ufs.bsize) || g_ufs.bsize < 4096u || g_ufs.bsize > 65536u) {
        return ERR_INVALID_FIELD;
    }
    if (!is_pow2(g_ufs.fsize) || g_ufs.fsize < 512u || g_ufs.fsize > g_ufs.bsize) {
        return ERR_INVALID_FIELD;
    }
    if (g_ufs.frag == 0u || !is_pow2(g_ufs.frag) || g_ufs.frag > 8u) {
        return ERR_INVALID_FIELD;
    }
    if ((g_ufs.fsize << g_ufs.fragshift) != g_ufs.bsize) {
        return ERR_INVALID_FIELD;
    }
    if (g_ufs.bshift >= 31u || g_ufs.fshift >= 31u) {
        return ERR_INVALID_FIELD;
    }
    expected_bsize = 1u << g_ufs.bshift;
    expected_fsize = 1u << g_ufs.fshift;
    if (expected_bsize != g_ufs.bsize || expected_fsize != g_ufs.fsize) {
        return ERR_INVALID_FIELD;
    }
    if (g_ufs.ncg == 0u) {
        return ERR_INVALID_FIELD;
    }
    if (g_ufs.sbsize < UFS_SB_MIN_SIZE || g_ufs.sbsize > UFS_SBLOCK_SIZE) {
        return ERR_INVALID_FIELD;
    }
    if (g_ufs.size_hi == 0u && g_ufs.size_lo == 0u) {
        return ERR_INVALID_FIELD;
    }
    return ERR_OK;
}

WASM_EXPORT DWORD ufs_encode_sb(BYTE *out, DWORD max_len) {
    DWORD be;

    if (out == (BYTE *)0 || !g_ufs.valid) {
        return 0u;
    }
    if (max_len < UFS_SB_MIN_SIZE) {
        return 0u;
    }

    be = g_ufs.big_endian;
    mem_zero(out, UFS_SB_MIN_SIZE);

    write_u32_dir(out + UFS_OFF_SBLKNO, g_ufs.sblkno, be);
    write_u32_dir(out + UFS_OFF_CBLKNO, g_ufs.cblkno, be);
    write_u32_dir(out + UFS_OFF_IBLKNO, g_ufs.iblkno, be);
    write_u32_dir(out + UFS_OFF_DBLKNO, g_ufs.dblkno, be);
    write_u32_dir(out + UFS_OFF_NCG, g_ufs.ncg, be);
    write_u32_dir(out + UFS_OFF_BSIZE, g_ufs.bsize, be);
    write_u32_dir(out + UFS_OFF_FSIZE, g_ufs.fsize, be);
    write_u32_dir(out + UFS_OFF_FRAG, g_ufs.frag, be);
    write_u32_dir(out + UFS_OFF_MINFREE, g_ufs.minfree, be);
    write_u32_dir(out + UFS_OFF_BMASK, (DWORD)(~(g_ufs.bsize - 1u)), be);
    write_u32_dir(out + UFS_OFF_FMASK, (DWORD)(~(g_ufs.fsize - 1u)), be);
    write_u32_dir(out + UFS_OFF_BSHIFT, g_ufs.bshift, be);
    write_u32_dir(out + UFS_OFF_FSHIFT, g_ufs.fshift, be);
    write_u32_dir(out + UFS_OFF_FRAGSHIFT, g_ufs.fragshift, be);
    write_u32_dir(out + UFS_OFF_FSBTODB, g_ufs.fsbtodb, be);
    write_u32_dir(out + UFS_OFF_SBSIZE, g_ufs.sbsize, be);
    write_u32_dir(out + UFS_OFF_CSSIZE, g_ufs.cssize, be);
    write_u32_dir(out + UFS_OFF_CGSIZE, g_ufs.cgsize, be);

    out[UFS_OFF_FMOD]  = (BYTE)(g_ufs.fmod & 0xFFu);
    out[UFS_OFF_CLEAN] = (BYTE)(g_ufs.clean & 0xFFu);
    out[UFS_OFF_RONLY] = (BYTE)(g_ufs.ronly & 0xFFu);

    mem_copy_bounded(out + UFS_OFF_FSMNT, g_ufs.fsmnt, UFS_FSMNT_LEN);
    mem_copy_bounded(out + UFS_OFF_VOLNAME, g_ufs.volname, UFS_VOLNAME_LEN);

    if (g_ufs.ufs_class == UFS_CLASS_UFS1) {
        write_u32_dir(out + UFS_OFF_OLD_SIZE, g_ufs.size_lo, be);
        write_u32_dir(out + UFS_OFF_OLD_DSIZE, g_ufs.dsize_lo, be);
        write_u32_dir(out + UFS_OFF_OLD_CSADDR, g_ufs.csaddr_lo, be);
        write_u32_dir(out + UFS_OFF_MAGIC, UFS1_MAGIC, be);
    } else {
        if (be) {
            write_be32(out + UFS_OFF_SBLOCKLOC, g_ufs.sblockloc_hi);
            write_be32(out + UFS_OFF_SBLOCKLOC + 4u, g_ufs.sblockloc_lo);
            write_be32(out + UFS_OFF_SIZE, g_ufs.size_hi);
            write_be32(out + UFS_OFF_SIZE + 4u, g_ufs.size_lo);
            write_be32(out + UFS_OFF_DSIZE, g_ufs.dsize_hi);
            write_be32(out + UFS_OFF_DSIZE + 4u, g_ufs.dsize_lo);
            write_be32(out + UFS_OFF_CSADDR, g_ufs.csaddr_hi);
            write_be32(out + UFS_OFF_CSADDR + 4u, g_ufs.csaddr_lo);
        } else {
            write_le32(out + UFS_OFF_SBLOCKLOC, g_ufs.sblockloc_lo);
            write_le32(out + UFS_OFF_SBLOCKLOC + 4u, g_ufs.sblockloc_hi);
            write_le32(out + UFS_OFF_SIZE, g_ufs.size_lo);
            write_le32(out + UFS_OFF_SIZE + 4u, g_ufs.size_hi);
            write_le32(out + UFS_OFF_DSIZE, g_ufs.dsize_lo);
            write_le32(out + UFS_OFF_DSIZE + 4u, g_ufs.dsize_hi);
            write_le32(out + UFS_OFF_CSADDR, g_ufs.csaddr_lo);
            write_le32(out + UFS_OFF_CSADDR + 4u, g_ufs.csaddr_hi);
        }
        write_u32_dir(out + UFS_OFF_MAGIC, UFS2_MAGIC, be);
    }

    return UFS_SB_MIN_SIZE;
}

WASM_EXPORT DWORD ufs_encode_io_buf(void) {
    return ufs_encode_sb(g_io_buf, IO_BUF_SIZE);
}

WASM_EXPORT DWORD ufs_set_core(
    DWORD ufs_class,
    DWORD big_endian,
    DWORD sblkno,
    DWORD cblkno,
    DWORD iblkno,
    DWORD dblkno,
    DWORD ncg,
    DWORD bsize,
    DWORD fsize,
    DWORD frag,
    DWORD bshift,
    DWORD fshift,
    DWORD fragshift,
    DWORD fsbtodb,
    DWORD sbsize,
    DWORD cssize,
    DWORD cgsize,
    DWORD clean,
    DWORD fmod,
    DWORD ronly,
    DWORD minfree
) {
    if (ufs_class != UFS_CLASS_UFS1 && ufs_class != UFS_CLASS_UFS2) {
        return ERR_BAD_VERSION;
    }
    ufs_clear_state();
    g_ufs.ufs_class  = ufs_class;
    g_ufs.big_endian = big_endian ? 1u : 0u;
    g_ufs.magic      = (ufs_class == UFS_CLASS_UFS1) ? UFS1_MAGIC : UFS2_MAGIC;
    g_ufs.sblkno     = sblkno;
    g_ufs.cblkno     = cblkno;
    g_ufs.iblkno     = iblkno;
    g_ufs.dblkno     = dblkno;
    g_ufs.ncg        = ncg;
    g_ufs.bsize      = bsize;
    g_ufs.fsize      = fsize;
    g_ufs.frag       = frag;
    g_ufs.bshift     = bshift;
    g_ufs.fshift     = fshift;
    g_ufs.fragshift  = fragshift;
    g_ufs.fsbtodb    = fsbtodb;
    g_ufs.sbsize     = sbsize;
    g_ufs.cssize     = cssize;
    g_ufs.cgsize     = cgsize;
    g_ufs.clean      = clean & 0xFFu;
    g_ufs.fmod       = fmod & 0xFFu;
    g_ufs.ronly      = ronly & 0xFFu;
    g_ufs.minfree    = minfree;
    g_ufs.sblockloc_lo = (ufs_class == UFS_CLASS_UFS1) ? UFS_SBLOCK_UFS1 : UFS_SBLOCK_UFS2;
    g_ufs.sblockloc_hi = 0u;
    g_ufs.valid      = 1u;
    return ERR_OK;
}

WASM_EXPORT void ufs_set_sizes(
    DWORD size_lo,
    DWORD size_hi,
    DWORD dsize_lo,
    DWORD dsize_hi,
    DWORD csaddr_lo,
    DWORD csaddr_hi
) {
    g_ufs.size_lo   = size_lo;
    g_ufs.size_hi   = size_hi;
    g_ufs.dsize_lo  = dsize_lo;
    g_ufs.dsize_hi  = dsize_hi;
    g_ufs.csaddr_lo = csaddr_lo;
    g_ufs.csaddr_hi = csaddr_hi;
}

WASM_EXPORT void ufs_set_fsmnt(const BYTE *str, DWORD len) {
    DWORD copy_len = len;
    mem_zero(g_ufs.fsmnt, UFS_FSMNT_LEN);
    if (str == (const BYTE *)0 || len == 0u) {
        return;
    }
    if (copy_len >= UFS_FSMNT_LEN) {
        copy_len = UFS_FSMNT_LEN - 1u;
    }
    mem_copy_bounded(g_ufs.fsmnt, str, copy_len);
    g_ufs.fsmnt[copy_len] = 0u;
}

WASM_EXPORT void ufs_set_volname(const BYTE *str, DWORD len) {
    DWORD copy_len = len;
    mem_zero(g_ufs.volname, UFS_VOLNAME_LEN);
    if (str == (const BYTE *)0 || len == 0u) {
        return;
    }
    if (copy_len >= UFS_VOLNAME_LEN) {
        copy_len = UFS_VOLNAME_LEN - 1u;
    }
    mem_copy_bounded(g_ufs.volname, str, copy_len);
    g_ufs.volname[copy_len] = 0u;
}

WASM_EXPORT DWORD ufs_get_fsmnt_len(void) {
    return cstr_len_bounded(g_ufs.fsmnt, UFS_FSMNT_LEN);
}

WASM_EXPORT BYTE *ufs_get_fsmnt_ptr(void) {
    return g_ufs.fsmnt;
}

WASM_EXPORT DWORD ufs_get_volname_len(void) {
    return cstr_len_bounded(g_ufs.volname, UFS_VOLNAME_LEN);
}

WASM_EXPORT BYTE *ufs_get_volname_ptr(void) {
    return g_ufs.volname;
}

/* UFS superblock getters */
WASM_EXPORT DWORD ufs_get_sblkno(void)       { return g_ufs.sblkno; }
WASM_EXPORT DWORD ufs_get_cblkno(void)       { return g_ufs.cblkno; }
WASM_EXPORT DWORD ufs_get_iblkno(void)       { return g_ufs.iblkno; }
WASM_EXPORT DWORD ufs_get_dblkno(void)       { return g_ufs.dblkno; }
WASM_EXPORT DWORD ufs_get_ncg(void)          { return g_ufs.ncg; }
WASM_EXPORT DWORD ufs_get_bsize(void)        { return g_ufs.bsize; }
WASM_EXPORT DWORD ufs_get_fsize(void)        { return g_ufs.fsize; }
WASM_EXPORT DWORD ufs_get_frag(void)         { return g_ufs.frag; }
WASM_EXPORT DWORD ufs_get_bshift(void)       { return g_ufs.bshift; }
WASM_EXPORT DWORD ufs_get_fshift(void)       { return g_ufs.fshift; }
WASM_EXPORT DWORD ufs_get_fragshift(void)    { return g_ufs.fragshift; }
WASM_EXPORT DWORD ufs_get_fsbtodb(void)      { return g_ufs.fsbtodb; }
WASM_EXPORT DWORD ufs_get_sbsize(void)       { return g_ufs.sbsize; }
WASM_EXPORT DWORD ufs_get_csaddr_lo(void)    { return g_ufs.csaddr_lo; }
WASM_EXPORT DWORD ufs_get_csaddr_hi(void)    { return g_ufs.csaddr_hi; }
WASM_EXPORT DWORD ufs_get_cssize(void)       { return g_ufs.cssize; }
WASM_EXPORT DWORD ufs_get_cgsize(void)       { return g_ufs.cgsize; }
WASM_EXPORT DWORD ufs_get_size_lo(void)      { return g_ufs.size_lo; }
WASM_EXPORT DWORD ufs_get_size_hi(void)      { return g_ufs.size_hi; }
WASM_EXPORT DWORD ufs_get_dsize_lo(void)     { return g_ufs.dsize_lo; }
WASM_EXPORT DWORD ufs_get_dsize_hi(void)     { return g_ufs.dsize_hi; }
WASM_EXPORT DWORD ufs_get_sblockloc_lo(void) { return g_ufs.sblockloc_lo; }
WASM_EXPORT DWORD ufs_get_sblockloc_hi(void) { return g_ufs.sblockloc_hi; }
WASM_EXPORT DWORD ufs_get_magic(void)        { return g_ufs.magic; }
WASM_EXPORT DWORD ufs_get_clean(void)        { return g_ufs.clean; }
WASM_EXPORT DWORD ufs_get_fmod(void)         { return g_ufs.fmod; }
WASM_EXPORT DWORD ufs_get_ronly(void)        { return g_ufs.ronly; }
WASM_EXPORT DWORD ufs_get_minfree(void)      { return g_ufs.minfree; }
WASM_EXPORT DWORD ufs_get_class(void)        { return g_ufs.ufs_class; }
WASM_EXPORT DWORD ufs_get_big_endian(void)   { return g_ufs.big_endian; }

/* ---- UFS cylinder group (CG_MAGIC 0x090255) summary header decode ---- */

WASM_EXPORT void ufs_cg_reset(void) {
    cg_clear_state();
}

WASM_EXPORT DWORD ufs_cg_decode(const BYTE *buf, DWORD len) {
    DWORD raw_magic;
    DWORD be = 0u;
    DWORD i;

    if (buf == (const BYTE *)0) {
        return ERR_NULL;
    }
    cg_clear_state();
    if (len < UFS_CG_HDR_SIZE) {
        return ERR_SHORT_BUF;
    }

    raw_magic = read_le32(buf + CG_OFF_MAGIC);
    if (raw_magic == UFS_CG_MAGIC) {
        be = 0u;
    } else if (raw_magic == UFS_CG_MAGIC_BE) {
        be = 1u;
    } else {
        return ERR_BAD_MAGIC;
    }

    g_cg.big_endian    = be;
    g_cg.magic         = read_u32_dir(buf + CG_OFF_MAGIC, be);
    g_cg.cgx           = read_u32_dir(buf + CG_OFF_CGX, be);
    g_cg.ndblk         = read_u32_dir(buf + CG_OFF_NDBLK, be);
    g_cg.cs_ndir       = read_u32_dir(buf + CG_OFF_CS_NDIR, be);
    g_cg.cs_nbfree     = read_u32_dir(buf + CG_OFF_CS_NBFREE, be);
    g_cg.cs_nifree     = read_u32_dir(buf + CG_OFF_CS_NIFREE, be);
    g_cg.cs_nffree     = read_u32_dir(buf + CG_OFF_CS_NFFREE, be);
    g_cg.rotor         = read_u32_dir(buf + CG_OFF_ROTOR, be);
    g_cg.frotor        = read_u32_dir(buf + CG_OFF_FROTOR, be);
    g_cg.irotor        = read_u32_dir(buf + CG_OFF_IROTOR, be);
    for (i = 0u; i < 8u; i++) {
        g_cg.frsum[i] = read_u32_dir(buf + CG_OFF_FRSUM + (i << 2), be);
    }
    g_cg.iusedoff      = read_u32_dir(buf + CG_OFF_IUSEDOFF, be);
    g_cg.freeoff       = read_u32_dir(buf + CG_OFF_FREEOFF, be);
    g_cg.nextfreeoff   = read_u32_dir(buf + CG_OFF_NEXTFREEOFF, be);
    g_cg.clustersumoff = read_u32_dir(buf + CG_OFF_CLUSTERSUMOFF, be);
    g_cg.clusteroff    = read_u32_dir(buf + CG_OFF_CLUSTEROFF, be);
    g_cg.nclusterblks  = read_u32_dir(buf + CG_OFF_NCLUSTERBLKS, be);
    g_cg.niblk         = read_u32_dir(buf + CG_OFF_NIBLK, be);
    g_cg.initediblk    = read_u32_dir(buf + CG_OFF_INITEDIBLK, be);
    g_cg.unrefs        = read_u32_dir(buf + CG_OFF_UNREFS, be);
    g_cg.valid         = 1u;
    return ERR_OK;
}

WASM_EXPORT DWORD ufs_cg_decode_io_buf(DWORD len) {
    if (len > IO_BUF_SIZE) {
        len = IO_BUF_SIZE;
    }
    return ufs_cg_decode(g_io_buf, len);
}

WASM_EXPORT DWORD ufs_cg_get_magic(void)        { return g_cg.magic; }
WASM_EXPORT DWORD ufs_cg_get_cgx(void)          { return g_cg.cgx; }
WASM_EXPORT DWORD ufs_cg_get_ndblk(void)        { return g_cg.ndblk; }
WASM_EXPORT DWORD ufs_cg_get_cs_ndir(void)      { return g_cg.cs_ndir; }
WASM_EXPORT DWORD ufs_cg_get_cs_nbfree(void)    { return g_cg.cs_nbfree; }
WASM_EXPORT DWORD ufs_cg_get_cs_nifree(void)    { return g_cg.cs_nifree; }
WASM_EXPORT DWORD ufs_cg_get_cs_nffree(void)    { return g_cg.cs_nffree; }
WASM_EXPORT DWORD ufs_cg_get_rotor(void)        { return g_cg.rotor; }
WASM_EXPORT DWORD ufs_cg_get_frotor(void)       { return g_cg.frotor; }
WASM_EXPORT DWORD ufs_cg_get_irotor(void)       { return g_cg.irotor; }
WASM_EXPORT DWORD ufs_cg_get_iusedoff(void)     { return g_cg.iusedoff; }
WASM_EXPORT DWORD ufs_cg_get_freeoff(void)      { return g_cg.freeoff; }
WASM_EXPORT DWORD ufs_cg_get_nextfreeoff(void)  { return g_cg.nextfreeoff; }
WASM_EXPORT DWORD ufs_cg_get_clustersumoff(void){ return g_cg.clustersumoff; }
WASM_EXPORT DWORD ufs_cg_get_clusteroff(void)   { return g_cg.clusteroff; }
WASM_EXPORT DWORD ufs_cg_get_nclusterblks(void) { return g_cg.nclusterblks; }
WASM_EXPORT DWORD ufs_cg_get_niblk(void)        { return g_cg.niblk; }
WASM_EXPORT DWORD ufs_cg_get_initediblk(void)   { return g_cg.initediblk; }
WASM_EXPORT DWORD ufs_cg_get_unrefs(void)       { return g_cg.unrefs; }
WASM_EXPORT DWORD ufs_cg_get_big_endian(void)   { return g_cg.big_endian; }
WASM_EXPORT DWORD ufs_cg_get_frsum(DWORD idx) {
    if (idx >= 8u) {
        return 0u;
    }
    return g_cg.frsum[idx];
}

/* ---- UFS/FFS block-to-byte and frag-to-block offset helpers ---- */

INTERNAL QWORD shl_u64(DWORD lo, DWORD hi, DWORD shift) {
    QWORD v = (QWORD)lo | ((QWORD)hi << 32);
    if (shift >= 64u) {
        return 0u;
    }
    return v << shift;
}

WASM_EXPORT DWORD ufs_frag_to_blk(DWORD frag_num, DWORD fragshift) {
    if (fragshift >= 32u) {
        return 0u;
    }
    return frag_num >> fragshift;
}

WASM_EXPORT DWORD ufs_blk_to_frag(DWORD blk_num, DWORD fragshift) {
    if (fragshift >= 32u) {
        return 0u;
    }
    return blk_num << fragshift;
}

WASM_EXPORT DWORD ufs_frag_offset_in_blk(DWORD frag_num, DWORD fragshift) {
    DWORD mask;
    if (fragshift >= 32u) {
        return 0u;
    }
    mask = (1u << fragshift) - 1u;
    return frag_num & mask;
}

WASM_EXPORT DWORD ufs_blk_to_byte_lo(DWORD blk_lo, DWORD blk_hi, DWORD bshift) {
    return (DWORD)(shl_u64(blk_lo, blk_hi, bshift) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_blk_to_byte_hi(DWORD blk_lo, DWORD blk_hi, DWORD bshift) {
    return (DWORD)((shl_u64(blk_lo, blk_hi, bshift) >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_frag_to_byte_lo(DWORD frag_lo, DWORD frag_hi, DWORD fshift) {
    return (DWORD)(shl_u64(frag_lo, frag_hi, fshift) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_frag_to_byte_hi(DWORD frag_lo, DWORD frag_hi, DWORD fshift) {
    return (DWORD)((shl_u64(frag_lo, frag_hi, fshift) >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_fsb_to_db_lo(DWORD fsb_lo, DWORD fsb_hi, DWORD fsbtodb) {
    return (DWORD)(shl_u64(fsb_lo, fsb_hi, fsbtodb) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_fsb_to_db_hi(DWORD fsb_lo, DWORD fsb_hi, DWORD fsbtodb) {
    return (DWORD)((shl_u64(fsb_lo, fsb_hi, fsbtodb) >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD ufs_numfrags_for_bytes(DWORD bytes, DWORD fsize, DWORD fshift) {
    if (fsize == 0u || fshift >= 32u) {
        return 0u;
    }
    return (bytes + fsize - 1u) >> fshift;
}
