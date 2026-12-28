/*
 * Standalone freestanding wasm32 OpenZFS uberblock, blkptr_t/DVA, and
 * Fletcher-4 checksum codec.
 *
 * Implements OpenZFS on-disk structures (little-endian):
 *   1. Fletcher-4 checksum (four 64-bit accumulators a, b, c, d over
 *      32-bit little-endian words; zero multiplies, no __multi3).
 *   2. zio_eck_t embedded verifier tail (8-byte magic 0x0210da7ab10c7a11
 *      plus 32-byte checksum[4]) encode and verify helpers.
 *   3. DVA (16-byte Data Virtual Address: vdev, grid, asize, gang, offset)
 *      encode and decode.
 *   4. blkptr_t (128-byte block pointer: 3 DVAs, packed props
 *      lsize/psize/comp/embed/cksum/type/lvl/encrypt/dedup/endian, pad,
 *      phys_birth, birth txg, fill, cksum[4]) encode and decode.
 *   5. uberblock_t (128B+ base / 1024B standard slot: magic 0x00bab10c,
 *      version, txg, guid_sum, timestamp, 128B rootbp, software_version,
 *      mmp_magic, mmp_delay, mmp_config, checkpoint_txg, optional
 *      zio_eck_t tail) encode and decode.
 *   6. Active uberblock ring selector (scans slots for highest valid txg
 *      with matching magic and optional Fletcher-4 zio_eck_t verification).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - Exported parameters use BYTE (uint8_t) or DWORD (uint32_t) only; no
 *     signed char signext i8 ABI hazards.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module version & status codes ---- */

#define ZFS_MODULE_VERSION              0x00010000u

#define ZFS_OK                          0
#define ZFS_ERR_NULL                    (-1)
#define ZFS_ERR_SIZE                    (-2)
#define ZFS_ERR_ALIGN                   (-3)
#define ZFS_ERR_MAGIC                   (-4)
#define ZFS_ERR_CKSUM                   (-5)
#define ZFS_ERR_INDEX                   (-6)
#define ZFS_ERR_BOUNDS                  (-7)
#define ZFS_ERR_NOT_FOUND               (-8)

/* ---- On-disk constants ---- */

#define ZFS_UB_MAGIC                    0x0000000000BAB10CULL
#define ZFS_ZEC_MAGIC                   0x0210DA7AB10C7A11ULL
#define ZFS_MMP_MAGIC                   0x00000000004D4D50ULL

#define ZFS_DVA_SIZE                    16u
#define ZFS_BLKPTR_SIZE                 128u
#define ZFS_BLKPTR_DVAS                 3u
#define ZFS_CKSUM_WORDS                 4u
#define ZFS_CKSUM_SIZE                  32u
#define ZFS_ZEC_SIZE                    40u
#define ZFS_UB_SLOT_DEFAULT             1024u
#define ZFS_UB_BASE_SIZE                216u /* up through checkpoint_txg */
#define ZFS_UB_MIN_SIZE                 128u
#define ZFS_UB_MAX_SLOT_SIZE            16384u

/* Uberblock field offsets (OpenZFS spa_uberblock_t) */
#define UB_OFF_MAGIC                    0x00u
#define UB_OFF_VERSION                  0x08u
#define UB_OFF_TXG                      0x10u
#define UB_OFF_GUID_SUM                 0x18u
#define UB_OFF_TIMESTAMP                0x20u
#define UB_OFF_ROOTBP                   0x28u
#define UB_OFF_SOFTWARE_VERSION         0xA8u
#define UB_OFF_MMP_MAGIC                0xB0u
#define UB_OFF_MMP_DELAY                0xB8u
#define UB_OFF_MMP_CONFIG               0xC0u
#define UB_OFF_CHECKPOINT_TXG           0xC8u
#define UB_OFF_RAIDZ_REFLOW_INFO        0xD0u

/* blkptr_t field offsets */
#define BP_OFF_DVA0                     0x00u
#define BP_OFF_DVA1                     0x10u
#define BP_OFF_DVA2                     0x20u
#define BP_OFF_PROP                     0x30u
#define BP_OFF_PAD0                     0x38u
#define BP_OFF_PAD1                     0x40u
#define BP_OFF_PHYS_BIRTH               0x48u
#define BP_OFF_BIRTH                    0x50u
#define BP_OFF_FILL                     0x58u
#define BP_OFF_CKSUM                    0x60u

/* Static scratch capacities */
#define ZFS_SCRATCH_CAP                 65536u
#define ZFS_OUT_CAP                     16384u

/* ---- Internal state types ---- */

typedef struct {
    DWORD vdev;
    DWORD grid;
    DWORD asize;
    DWORD gang;
    QWORD offset;
} zfs_dva_t;

typedef struct {
    zfs_dva_t dva[ZFS_BLKPTR_DVAS];
    DWORD     lsize_raw;
    DWORD     psize_raw;
    BYTE      comp;
    BYTE      embed;
    BYTE      cksum_type;
    BYTE      type;
    BYTE      lvl;
    BYTE      encrypt;
    BYTE      dedup;
    BYTE      endian;
    QWORD     pad[2];
    QWORD     phys_birth;
    QWORD     birth;
    QWORD     fill;
    QWORD     cksum[ZFS_CKSUM_WORDS];
} zfs_blkptr_t;

typedef struct {
    QWORD        magic;
    QWORD        version;
    QWORD        txg;
    QWORD        guid_sum;
    QWORD        timestamp;
    BYTE         rootbp_raw[ZFS_BLKPTR_SIZE];
    QWORD        software_version;
    QWORD        mmp_magic;
    QWORD        mmp_delay;
    QWORD        mmp_config;
    QWORD        checkpoint_txg;
    QWORD        raidz_reflow_info;
    DWORD        eck_valid;
} zfs_uberblock_t;

/* ---- Static module buffers & state ---- */

static BYTE            g_scratch[ZFS_SCRATCH_CAP];
static BYTE            g_out[ZFS_OUT_CAP];
static BYTE            g_cksum_buf[ZFS_CKSUM_SIZE];
static zfs_dva_t       g_dva;
static zfs_blkptr_t    g_bp;
static zfs_uberblock_t g_ub;
static INT32           g_last_err = ZFS_OK;

/* ---- Freestanding byte/endian helpers ---- */

INTERNAL void zfs_zero(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void zfs_copy(void *dst, const void *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    DWORD i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL QWORD rd_le64(const BYTE *p) {
    QWORD lo = (QWORD)rd_le32(p);
    QWORD hi = (QWORD)rd_le32(p + 4u);
    return lo | (hi << 32);
}

INTERNAL void wr_le64(BYTE *p, QWORD v) {
    wr_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    wr_le32(p + 4u, (DWORD)((v >> 32) & 0xFFFFFFFFULL));
}

INTERNAL QWORD make_u64(DWORD lo, DWORD hi) {
    return ((QWORD)lo) | (((QWORD)hi) << 32);
}

INTERNAL DWORD u64_lo(QWORD v) {
    return (DWORD)(v & 0xFFFFFFFFULL);
}

INTERNAL DWORD u64_hi(QWORD v) {
    return (DWORD)((v >> 32) & 0xFFFFFFFFULL);
}

/* ---- Internal Fletcher-4 ---- */

INTERNAL void fletcher4_words(const BYTE *data, DWORD len, QWORD out_words[4]) {
    QWORD a = 0ULL;
    QWORD b = 0ULL;
    QWORD c = 0ULL;
    QWORD d = 0ULL;
    DWORD i;
    DWORD nwords = len >> 2;

    for (i = 0; i < nwords; i++) {
        DWORD w = rd_le32(data + (i << 2));
        a += (QWORD)w;
        b += a;
        c += b;
        d += c;
    }

    out_words[0] = a;
    out_words[1] = b;
    out_words[2] = c;
    out_words[3] = d;
}

/*
 * Computes Fletcher-4 over a buffer containing a trailing zio_eck_t while
 * substituting the 32-byte zec_cksum field with {offset, 0, 0, 0}, matching
 * OpenZFS self-checksummed block verification (uberblocks, vdev labels).
 */
INTERNAL void fletcher4_with_eck_offset(
    const BYTE *data,
    DWORD len,
    QWORD offset,
    QWORD out_words[4]
) {
    QWORD a = 0ULL;
    QWORD b = 0ULL;
    QWORD c = 0ULL;
    QWORD d = 0ULL;
    DWORD cksum_word_start = (len - ZFS_CKSUM_SIZE) >> 2;
    DWORD nwords = len >> 2;
    DWORD off_lo = u64_lo(offset);
    DWORD off_hi = u64_hi(offset);
    DWORD i;

    for (i = 0; i < nwords; i++) {
        DWORD w;
        if (i < cksum_word_start) {
            w = rd_le32(data + (i << 2));
        } else if (i == cksum_word_start) {
            w = off_lo;
        } else if (i == cksum_word_start + 1u) {
            w = off_hi;
        } else {
            w = 0u;
        }
        a += (QWORD)w;
        b += a;
        c += b;
        d += c;
    }

    out_words[0] = a;
    out_words[1] = b;
    out_words[2] = c;
    out_words[3] = d;
}

/* ---- Internal DVA helpers ---- */

INTERNAL void dva_encode_one(BYTE *out, const zfs_dva_t *d) {
    QWORD w0 = (((QWORD)(d->vdev & 0xFFFFFFFFu)) << 32)
             | (((QWORD)(d->grid & 0xFFu)) << 24)
             | ((QWORD)(d->asize & 0xFFFFFFu));
    QWORD w1 = (d->offset & 0x7FFFFFFFFFFFFFFFULL)
             | (d->gang ? (1ULL << 63) : 0ULL);
    wr_le64(out, w0);
    wr_le64(out + 8u, w1);
}

INTERNAL void dva_decode_one(const BYTE *in, zfs_dva_t *d) {
    QWORD w0 = rd_le64(in);
    QWORD w1 = rd_le64(in + 8u);
    d->vdev   = (DWORD)((w0 >> 32) & 0xFFFFFFFFULL);
    d->grid   = (DWORD)((w0 >> 24) & 0xFFULL);
    d->asize  = (DWORD)(w0 & 0xFFFFFFULL);
    d->gang   = (DWORD)((w1 >> 63) & 1ULL);
    d->offset = w1 & 0x7FFFFFFFFFFFFFFFULL;
}

/* ---- Internal blkptr_t helpers ---- */

INTERNAL void blkptr_encode_one(BYTE *out, const zfs_blkptr_t *bp) {
    QWORD prop;
    DWORD i;

    for (i = 0; i < ZFS_BLKPTR_DVAS; i++) {
        dva_encode_one(out + (i * ZFS_DVA_SIZE), &bp->dva[i]);
    }

    prop = ((QWORD)(bp->lsize_raw & 0xFFFFu))
         | (((QWORD)(bp->psize_raw & 0xFFFFu)) << 16)
         | (((QWORD)(bp->comp & 0x7Fu)) << 32)
         | (((QWORD)(bp->embed & 0x1u)) << 39)
         | (((QWORD)(bp->cksum_type & 0xFFu)) << 40)
         | (((QWORD)(bp->type & 0xFFu)) << 48)
         | (((QWORD)(bp->lvl & 0x1Fu)) << 56)
         | (((QWORD)(bp->encrypt & 0x1u)) << 61)
         | (((QWORD)(bp->dedup & 0x1u)) << 62)
         | (((QWORD)(bp->endian & 0x1u)) << 63);

    wr_le64(out + BP_OFF_PROP, prop);
    wr_le64(out + BP_OFF_PAD0, bp->pad[0]);
    wr_le64(out + BP_OFF_PAD1, bp->pad[1]);
    wr_le64(out + BP_OFF_PHYS_BIRTH, bp->phys_birth);
    wr_le64(out + BP_OFF_BIRTH, bp->birth);
    wr_le64(out + BP_OFF_FILL, bp->fill);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        wr_le64(out + BP_OFF_CKSUM + (i * 8u), bp->cksum[i]);
    }
}

INTERNAL void blkptr_decode_one(const BYTE *in, zfs_blkptr_t *bp) {
    QWORD prop;
    DWORD i;

    for (i = 0; i < ZFS_BLKPTR_DVAS; i++) {
        dva_decode_one(in + (i * ZFS_DVA_SIZE), &bp->dva[i]);
    }

    prop = rd_le64(in + BP_OFF_PROP);
    bp->lsize_raw  = (DWORD)(prop & 0xFFFFULL);
    bp->psize_raw  = (DWORD)((prop >> 16) & 0xFFFFULL);
    bp->comp       = (BYTE)((prop >> 32) & 0x7FULL);
    bp->embed      = (BYTE)((prop >> 39) & 0x1ULL);
    bp->cksum_type = (BYTE)((prop >> 40) & 0xFFULL);
    bp->type       = (BYTE)((prop >> 48) & 0xFFULL);
    bp->lvl        = (BYTE)((prop >> 56) & 0x1FULL);
    bp->encrypt    = (BYTE)((prop >> 61) & 0x1ULL);
    bp->dedup      = (BYTE)((prop >> 62) & 0x1ULL);
    bp->endian     = (BYTE)((prop >> 63) & 0x1ULL);

    bp->pad[0]     = rd_le64(in + BP_OFF_PAD0);
    bp->pad[1]     = rd_le64(in + BP_OFF_PAD1);
    bp->phys_birth = rd_le64(in + BP_OFF_PHYS_BIRTH);
    bp->birth      = rd_le64(in + BP_OFF_BIRTH);
    bp->fill       = rd_le64(in + BP_OFF_FILL);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        bp->cksum[i] = rd_le64(in + BP_OFF_CKSUM + (i * 8u));
    }
}

/* ---- Internal zio_eck_t helpers ---- */

INTERNAL INT32 eck_write_buf(BYTE *buf, DWORD len, QWORD offset) {
    QWORD calc[4];
    DWORD eck_off;
    DWORD i;

    if (buf == (BYTE *)0) {
        return ZFS_ERR_NULL;
    }
    if (len < ZFS_ZEC_SIZE) {
        return ZFS_ERR_SIZE;
    }
    if ((len & 3u) != 0u) {
        return ZFS_ERR_ALIGN;
    }

    eck_off = len - ZFS_ZEC_SIZE;
    wr_le64(buf + eck_off, ZFS_ZEC_MAGIC);
    fletcher4_with_eck_offset(buf, len, offset, calc);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        wr_le64(buf + eck_off + 8u + (i * 8u), calc[i]);
    }
    return ZFS_OK;
}

INTERNAL INT32 eck_verify_buf(const BYTE *buf, DWORD len, QWORD offset) {
    QWORD magic;
    QWORD calc[4];
    DWORD eck_off;
    DWORD i;

    if (buf == (const BYTE *)0) {
        return ZFS_ERR_NULL;
    }
    if (len < ZFS_ZEC_SIZE) {
        return ZFS_ERR_SIZE;
    }
    if ((len & 3u) != 0u) {
        return ZFS_ERR_ALIGN;
    }

    eck_off = len - ZFS_ZEC_SIZE;
    magic = rd_le64(buf + eck_off);
    if (magic != ZFS_ZEC_MAGIC) {
        return ZFS_ERR_MAGIC;
    }

    fletcher4_with_eck_offset(buf, len, offset, calc);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        QWORD stored = rd_le64(buf + eck_off + 8u + (i * 8u));
        if (stored != calc[i]) {
            return ZFS_ERR_CKSUM;
        }
    }
    return ZFS_OK;
}

/* ---- Internal uberblock decode helper ---- */

INTERNAL INT32 ub_decode_buf(
    const BYTE *in,
    DWORD slot_size,
    DWORD verify_eck,
    QWORD offset,
    zfs_uberblock_t *ub
) {
    QWORD magic;

    if (in == (const BYTE *)0 || ub == (zfs_uberblock_t *)0) {
        return ZFS_ERR_NULL;
    }
    if (slot_size < ZFS_UB_MIN_SIZE || slot_size > ZFS_UB_MAX_SLOT_SIZE) {
        return ZFS_ERR_SIZE;
    }
    if (verify_eck != 0u) {
        if (slot_size < ZFS_UB_BASE_SIZE + ZFS_ZEC_SIZE || (slot_size & 3u) != 0u) {
            return ZFS_ERR_SIZE;
        }
    }

    magic = rd_le64(in + UB_OFF_MAGIC);
    if (magic != ZFS_UB_MAGIC) {
        return ZFS_ERR_MAGIC;
    }

    if (verify_eck != 0u) {
        INT32 rc = eck_verify_buf(in, slot_size, offset);
        if (rc != ZFS_OK) {
            return rc;
        }
    }

    zfs_zero(ub, (DWORD)sizeof(zfs_uberblock_t));
    ub->magic     = magic;
    ub->version   = rd_le64(in + UB_OFF_VERSION);
    ub->txg       = rd_le64(in + UB_OFF_TXG);
    ub->guid_sum  = rd_le64(in + UB_OFF_GUID_SUM);
    ub->timestamp = rd_le64(in + UB_OFF_TIMESTAMP);

    if (slot_size >= UB_OFF_ROOTBP + ZFS_BLKPTR_SIZE) {
        zfs_copy(ub->rootbp_raw, in + UB_OFF_ROOTBP, ZFS_BLKPTR_SIZE);
    }
    if (slot_size >= UB_OFF_SOFTWARE_VERSION + 8u) {
        ub->software_version = rd_le64(in + UB_OFF_SOFTWARE_VERSION);
    }
    if (slot_size >= UB_OFF_MMP_MAGIC + 8u) {
        ub->mmp_magic = rd_le64(in + UB_OFF_MMP_MAGIC);
    }
    if (slot_size >= UB_OFF_MMP_DELAY + 8u) {
        ub->mmp_delay = rd_le64(in + UB_OFF_MMP_DELAY);
    }
    if (slot_size >= UB_OFF_MMP_CONFIG + 8u) {
        ub->mmp_config = rd_le64(in + UB_OFF_MMP_CONFIG);
    }
    if (slot_size >= UB_OFF_CHECKPOINT_TXG + 8u) {
        ub->checkpoint_txg = rd_le64(in + UB_OFF_CHECKPOINT_TXG);
    }
    if (slot_size >= UB_OFF_RAIDZ_REFLOW_INFO + 8u) {
        ub->raidz_reflow_info = rd_le64(in + UB_OFF_RAIDZ_REFLOW_INFO);
    }

    ub->eck_valid = (verify_eck != 0u) ? 1u : 0u;
    return ZFS_OK;
}

/* ---- Exported utility & buffer accessors ---- */

WASM_EXPORT DWORD zfs_get_module_version(void) {
    return ZFS_MODULE_VERSION;
}

WASM_EXPORT INT32 zfs_get_last_error(void) {
    return g_last_err;
}

WASM_EXPORT DWORD zfs_get_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD zfs_get_scratch_size(void) {
    return ZFS_SCRATCH_CAP;
}

WASM_EXPORT DWORD zfs_get_out_ptr(void) {
    return (DWORD)(uintptr_t)g_out;
}

WASM_EXPORT DWORD zfs_get_out_size(void) {
    return ZFS_OUT_CAP;
}

WASM_EXPORT DWORD zfs_get_cksum_ptr(void) {
    return (DWORD)(uintptr_t)g_cksum_buf;
}

/* ---- Exported Fletcher-4 API ---- */

WASM_EXPORT INT32 zfs_fletcher4_compute(DWORD data_ptr, DWORD len, DWORD out_cksum_ptr) {
    const BYTE *data = (const BYTE *)(uintptr_t)data_ptr;
    BYTE *out = (BYTE *)(uintptr_t)out_cksum_ptr;
    QWORD words[4];
    DWORD i;

    if (data == (const BYTE *)0 || out == (BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    if ((len & 3u) != 0u) {
        g_last_err = ZFS_ERR_ALIGN;
        return ZFS_ERR_ALIGN;
    }

    fletcher4_words(data, len, words);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        wr_le64(out + (i * 8u), words[i]);
    }
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT INT32 zfs_fletcher4_verify(DWORD data_ptr, DWORD len, DWORD expected_ptr) {
    const BYTE *data = (const BYTE *)(uintptr_t)data_ptr;
    const BYTE *expected = (const BYTE *)(uintptr_t)expected_ptr;
    QWORD words[4];
    DWORD i;

    if (data == (const BYTE *)0 || expected == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    if ((len & 3u) != 0u) {
        g_last_err = ZFS_ERR_ALIGN;
        return ZFS_ERR_ALIGN;
    }

    fletcher4_words(data, len, words);
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        if (rd_le64(expected + (i * 8u)) != words[i]) {
            g_last_err = ZFS_ERR_CKSUM;
            return 0;
        }
    }
    g_last_err = ZFS_OK;
    return 1;
}

/* ---- Exported zio_eck_t API ---- */

WASM_EXPORT INT32 zfs_eck_write(DWORD buf_ptr, DWORD len, DWORD off_lo, DWORD off_hi) {
    INT32 rc = eck_write_buf((BYTE *)(uintptr_t)buf_ptr, len, make_u64(off_lo, off_hi));
    g_last_err = rc;
    return rc;
}

WASM_EXPORT INT32 zfs_eck_verify_offset(DWORD buf_ptr, DWORD len, DWORD off_lo, DWORD off_hi) {
    INT32 rc = eck_verify_buf((const BYTE *)(uintptr_t)buf_ptr, len, make_u64(off_lo, off_hi));
    g_last_err = rc;
    return (rc == ZFS_OK) ? 1 : 0;
}

WASM_EXPORT INT32 zfs_eck_verify(DWORD buf_ptr, DWORD len) {
    return zfs_eck_verify_offset(buf_ptr, len, 0u, 0u);
}

WASM_EXPORT DWORD zfs_eck_get_magic_lo(DWORD buf_ptr, DWORD len) {
    const BYTE *buf = (const BYTE *)(uintptr_t)buf_ptr;
    if (buf == (const BYTE *)0 || len < ZFS_ZEC_SIZE) {
        g_last_err = ZFS_ERR_SIZE;
        return 0u;
    }
    return u64_lo(rd_le64(buf + (len - ZFS_ZEC_SIZE)));
}

WASM_EXPORT DWORD zfs_eck_get_magic_hi(DWORD buf_ptr, DWORD len) {
    const BYTE *buf = (const BYTE *)(uintptr_t)buf_ptr;
    if (buf == (const BYTE *)0 || len < ZFS_ZEC_SIZE) {
        g_last_err = ZFS_ERR_SIZE;
        return 0u;
    }
    return u64_hi(rd_le64(buf + (len - ZFS_ZEC_SIZE)));
}

/* ---- Exported DVA API ---- */

WASM_EXPORT INT32 zfs_dva_encode(
    DWORD out_ptr,
    DWORD vdev,
    DWORD grid,
    DWORD asize,
    DWORD gang,
    DWORD off_lo,
    DWORD off_hi
) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    zfs_dva_t d;

    if (out == (BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    d.vdev   = vdev;
    d.grid   = grid & 0xFFu;
    d.asize  = asize & 0xFFFFFFu;
    d.gang   = gang ? 1u : 0u;
    d.offset = make_u64(off_lo, off_hi) & 0x7FFFFFFFFFFFFFFFULL;
    dva_encode_one(out, &d);
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT INT32 zfs_dva_decode(DWORD in_ptr) {
    const BYTE *in = (const BYTE *)(uintptr_t)in_ptr;
    if (in == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    dva_decode_one(in, &g_dva);
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT DWORD zfs_dva_get_vdev(void)      { return g_dva.vdev; }
WASM_EXPORT DWORD zfs_dva_get_grid(void)      { return g_dva.grid; }
WASM_EXPORT DWORD zfs_dva_get_asize(void)     { return g_dva.asize; }
WASM_EXPORT DWORD zfs_dva_get_gang(void)      { return g_dva.gang; }
WASM_EXPORT DWORD zfs_dva_get_offset_lo(void) { return u64_lo(g_dva.offset); }
WASM_EXPORT DWORD zfs_dva_get_offset_hi(void) { return u64_hi(g_dva.offset); }

/* ---- Exported blkptr_t API ---- */

WASM_EXPORT void zfs_blkptr_reset(void) {
    zfs_zero(&g_bp, (DWORD)sizeof(zfs_blkptr_t));
    g_bp.endian = 1u;
    g_last_err = ZFS_OK;
}

WASM_EXPORT INT32 zfs_blkptr_set_dva(
    DWORD idx,
    DWORD vdev,
    DWORD grid,
    DWORD asize,
    DWORD gang,
    DWORD off_lo,
    DWORD off_hi
) {
    if (idx >= ZFS_BLKPTR_DVAS) {
        g_last_err = ZFS_ERR_INDEX;
        return ZFS_ERR_INDEX;
    }
    g_bp.dva[idx].vdev   = vdev;
    g_bp.dva[idx].grid   = grid & 0xFFu;
    g_bp.dva[idx].asize  = asize & 0xFFFFFFu;
    g_bp.dva[idx].gang   = gang ? 1u : 0u;
    g_bp.dva[idx].offset = make_u64(off_lo, off_hi) & 0x7FFFFFFFFFFFFFFFULL;
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT void zfs_blkptr_set_props(
    DWORD lsize_raw,
    DWORD psize_raw,
    BYTE comp,
    BYTE cksum_type,
    BYTE type,
    BYTE lvl,
    BYTE endian
) {
    g_bp.lsize_raw  = lsize_raw & 0xFFFFu;
    g_bp.psize_raw  = psize_raw & 0xFFFFu;
    g_bp.comp       = (BYTE)(comp & 0x7Fu);
    g_bp.cksum_type = cksum_type;
    g_bp.type       = type;
    g_bp.lvl        = (BYTE)(lvl & 0x1Fu);
    g_bp.endian     = (BYTE)(endian ? 1u : 0u);
    g_last_err = ZFS_OK;
}

WASM_EXPORT void zfs_blkptr_set_flags(BYTE embed, BYTE encrypt, BYTE dedup) {
    g_bp.embed   = (BYTE)(embed ? 1u : 0u);
    g_bp.encrypt = (BYTE)(encrypt ? 1u : 0u);
    g_bp.dedup   = (BYTE)(dedup ? 1u : 0u);
    g_last_err = ZFS_OK;
}

WASM_EXPORT void zfs_blkptr_set_birth(
    DWORD birth_lo,
    DWORD birth_hi,
    DWORD phys_birth_lo,
    DWORD phys_birth_hi
) {
    g_bp.birth      = make_u64(birth_lo, birth_hi);
    g_bp.phys_birth = make_u64(phys_birth_lo, phys_birth_hi);
    g_last_err = ZFS_OK;
}

WASM_EXPORT void zfs_blkptr_set_fill(DWORD fill_lo, DWORD fill_hi) {
    g_bp.fill = make_u64(fill_lo, fill_hi);
    g_last_err = ZFS_OK;
}

WASM_EXPORT INT32 zfs_blkptr_set_cksum(DWORD cksum_ptr) {
    const BYTE *src = (const BYTE *)(uintptr_t)cksum_ptr;
    DWORD i;
    if (src == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    for (i = 0; i < ZFS_CKSUM_WORDS; i++) {
        g_bp.cksum[i] = rd_le64(src + (i * 8u));
    }
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT INT32 zfs_blkptr_encode(DWORD out_ptr) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    if (out == (BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    blkptr_encode_one(out, &g_bp);
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT INT32 zfs_blkptr_decode(DWORD in_ptr) {
    const BYTE *in = (const BYTE *)(uintptr_t)in_ptr;
    if (in == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    blkptr_decode_one(in, &g_bp);
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT DWORD zfs_blkptr_get_dva_vdev(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? g_bp.dva[idx].vdev : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_dva_grid(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? g_bp.dva[idx].grid : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_dva_asize(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? g_bp.dva[idx].asize : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_dva_gang(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? g_bp.dva[idx].gang : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_dva_offset_lo(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? u64_lo(g_bp.dva[idx].offset) : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_dva_offset_hi(DWORD idx) {
    return (idx < ZFS_BLKPTR_DVAS) ? u64_hi(g_bp.dva[idx].offset) : 0u;
}

WASM_EXPORT DWORD zfs_blkptr_get_lsize_raw(void)   { return g_bp.lsize_raw; }
WASM_EXPORT DWORD zfs_blkptr_get_psize_raw(void)   { return g_bp.psize_raw; }
WASM_EXPORT DWORD zfs_blkptr_get_lsize_bytes(void) { return (g_bp.lsize_raw + 1u) << 9; }
WASM_EXPORT DWORD zfs_blkptr_get_psize_bytes(void) { return (g_bp.psize_raw + 1u) << 9; }
WASM_EXPORT DWORD zfs_blkptr_get_comp(void)        { return (DWORD)g_bp.comp; }
WASM_EXPORT DWORD zfs_blkptr_get_embed(void)       { return (DWORD)g_bp.embed; }
WASM_EXPORT DWORD zfs_blkptr_get_cksum_type(void)  { return (DWORD)g_bp.cksum_type; }
WASM_EXPORT DWORD zfs_blkptr_get_type(void)        { return (DWORD)g_bp.type; }
WASM_EXPORT DWORD zfs_blkptr_get_lvl(void)         { return (DWORD)g_bp.lvl; }
WASM_EXPORT DWORD zfs_blkptr_get_encrypt(void)     { return (DWORD)g_bp.encrypt; }
WASM_EXPORT DWORD zfs_blkptr_get_dedup(void)       { return (DWORD)g_bp.dedup; }
WASM_EXPORT DWORD zfs_blkptr_get_endian(void)      { return (DWORD)g_bp.endian; }
WASM_EXPORT DWORD zfs_blkptr_get_birth_lo(void)    { return u64_lo(g_bp.birth); }
WASM_EXPORT DWORD zfs_blkptr_get_birth_hi(void)    { return u64_hi(g_bp.birth); }
WASM_EXPORT DWORD zfs_blkptr_get_phys_birth_lo(void) { return u64_lo(g_bp.phys_birth); }
WASM_EXPORT DWORD zfs_blkptr_get_phys_birth_hi(void) { return u64_hi(g_bp.phys_birth); }
WASM_EXPORT DWORD zfs_blkptr_get_fill_lo(void)     { return u64_lo(g_bp.fill); }
WASM_EXPORT DWORD zfs_blkptr_get_fill_hi(void)     { return u64_hi(g_bp.fill); }
WASM_EXPORT DWORD zfs_blkptr_get_cksum_lo(DWORD idx) {
    return (idx < ZFS_CKSUM_WORDS) ? u64_lo(g_bp.cksum[idx]) : 0u;
}
WASM_EXPORT DWORD zfs_blkptr_get_cksum_hi(DWORD idx) {
    return (idx < ZFS_CKSUM_WORDS) ? u64_hi(g_bp.cksum[idx]) : 0u;
}

/* ---- Exported uberblock_t API ---- */

WASM_EXPORT void zfs_ub_reset(void) {
    zfs_zero(&g_ub, (DWORD)sizeof(zfs_uberblock_t));
    g_ub.magic = ZFS_UB_MAGIC;
    g_last_err = ZFS_OK;
}

WASM_EXPORT void zfs_ub_set_version(DWORD lo, DWORD hi) {
    g_ub.version = make_u64(lo, hi);
}

WASM_EXPORT void zfs_ub_set_txg(DWORD lo, DWORD hi) {
    g_ub.txg = make_u64(lo, hi);
}

WASM_EXPORT void zfs_ub_set_guid_sum(DWORD lo, DWORD hi) {
    g_ub.guid_sum = make_u64(lo, hi);
}

WASM_EXPORT void zfs_ub_set_timestamp(DWORD lo, DWORD hi) {
    g_ub.timestamp = make_u64(lo, hi);
}

WASM_EXPORT INT32 zfs_ub_set_rootbp(DWORD bp_ptr) {
    const BYTE *src = (const BYTE *)(uintptr_t)bp_ptr;
    if (src == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    zfs_copy(g_ub.rootbp_raw, src, ZFS_BLKPTR_SIZE);
    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT void zfs_ub_set_software_version(DWORD lo, DWORD hi) {
    g_ub.software_version = make_u64(lo, hi);
}

WASM_EXPORT void zfs_ub_set_mmp(
    DWORD magic_lo,
    DWORD magic_hi,
    DWORD delay_lo,
    DWORD delay_hi,
    DWORD config_lo,
    DWORD config_hi
) {
    g_ub.mmp_magic  = make_u64(magic_lo, magic_hi);
    g_ub.mmp_delay  = make_u64(delay_lo, delay_hi);
    g_ub.mmp_config = make_u64(config_lo, config_hi);
}

WASM_EXPORT void zfs_ub_set_checkpoint_txg(DWORD lo, DWORD hi) {
    g_ub.checkpoint_txg = make_u64(lo, hi);
}

WASM_EXPORT INT32 zfs_ub_encode(
    DWORD out_ptr,
    DWORD slot_size,
    DWORD write_eck,
    DWORD off_lo,
    DWORD off_hi
) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    INT32 rc;

    if (out == (BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    if (slot_size < ZFS_UB_MIN_SIZE || slot_size > ZFS_UB_MAX_SLOT_SIZE) {
        g_last_err = ZFS_ERR_SIZE;
        return ZFS_ERR_SIZE;
    }
    if (write_eck != 0u) {
        if (slot_size < ZFS_UB_BASE_SIZE + ZFS_ZEC_SIZE || (slot_size & 3u) != 0u) {
            g_last_err = ZFS_ERR_SIZE;
            return ZFS_ERR_SIZE;
        }
    }

    zfs_zero(out, slot_size);
    wr_le64(out + UB_OFF_MAGIC, ZFS_UB_MAGIC);
    wr_le64(out + UB_OFF_VERSION, g_ub.version);
    wr_le64(out + UB_OFF_TXG, g_ub.txg);
    wr_le64(out + UB_OFF_GUID_SUM, g_ub.guid_sum);
    wr_le64(out + UB_OFF_TIMESTAMP, g_ub.timestamp);

    if (slot_size >= UB_OFF_ROOTBP + ZFS_BLKPTR_SIZE) {
        zfs_copy(out + UB_OFF_ROOTBP, g_ub.rootbp_raw, ZFS_BLKPTR_SIZE);
    }
    if (slot_size >= UB_OFF_SOFTWARE_VERSION + 8u) {
        wr_le64(out + UB_OFF_SOFTWARE_VERSION, g_ub.software_version);
    }
    if (slot_size >= UB_OFF_MMP_MAGIC + 8u) {
        wr_le64(out + UB_OFF_MMP_MAGIC, g_ub.mmp_magic);
    }
    if (slot_size >= UB_OFF_MMP_DELAY + 8u) {
        wr_le64(out + UB_OFF_MMP_DELAY, g_ub.mmp_delay);
    }
    if (slot_size >= UB_OFF_MMP_CONFIG + 8u) {
        wr_le64(out + UB_OFF_MMP_CONFIG, g_ub.mmp_config);
    }
    if (slot_size >= UB_OFF_CHECKPOINT_TXG + 8u) {
        wr_le64(out + UB_OFF_CHECKPOINT_TXG, g_ub.checkpoint_txg);
    }
    if (slot_size >= UB_OFF_RAIDZ_REFLOW_INFO + 8u) {
        wr_le64(out + UB_OFF_RAIDZ_REFLOW_INFO, g_ub.raidz_reflow_info);
    }

    if (write_eck != 0u) {
        rc = eck_write_buf(out, slot_size, make_u64(off_lo, off_hi));
        if (rc != ZFS_OK) {
            g_last_err = rc;
            return rc;
        }
        g_ub.eck_valid = 1u;
    } else {
        g_ub.eck_valid = 0u;
    }

    g_last_err = ZFS_OK;
    return ZFS_OK;
}

WASM_EXPORT INT32 zfs_ub_decode(
    DWORD in_ptr,
    DWORD slot_size,
    DWORD verify_eck,
    DWORD off_lo,
    DWORD off_hi
) {
    INT32 rc = ub_decode_buf(
        (const BYTE *)(uintptr_t)in_ptr,
        slot_size,
        verify_eck,
        make_u64(off_lo, off_hi),
        &g_ub
    );
    g_last_err = rc;
    if (rc == ZFS_OK && slot_size >= UB_OFF_ROOTBP + ZFS_BLKPTR_SIZE) {
        blkptr_decode_one(g_ub.rootbp_raw, &g_bp);
    }
    return rc;
}

WASM_EXPORT DWORD zfs_ub_get_magic_lo(void)            { return u64_lo(g_ub.magic); }
WASM_EXPORT DWORD zfs_ub_get_magic_hi(void)            { return u64_hi(g_ub.magic); }
WASM_EXPORT DWORD zfs_ub_get_version_lo(void)          { return u64_lo(g_ub.version); }
WASM_EXPORT DWORD zfs_ub_get_version_hi(void)          { return u64_hi(g_ub.version); }
WASM_EXPORT DWORD zfs_ub_get_txg_lo(void)              { return u64_lo(g_ub.txg); }
WASM_EXPORT DWORD zfs_ub_get_txg_hi(void)              { return u64_hi(g_ub.txg); }
WASM_EXPORT DWORD zfs_ub_get_guid_sum_lo(void)         { return u64_lo(g_ub.guid_sum); }
WASM_EXPORT DWORD zfs_ub_get_guid_sum_hi(void)         { return u64_hi(g_ub.guid_sum); }
WASM_EXPORT DWORD zfs_ub_get_timestamp_lo(void)        { return u64_lo(g_ub.timestamp); }
WASM_EXPORT DWORD zfs_ub_get_timestamp_hi(void)        { return u64_hi(g_ub.timestamp); }
WASM_EXPORT DWORD zfs_ub_get_rootbp_ptr(void)          { return (DWORD)(uintptr_t)g_ub.rootbp_raw; }
WASM_EXPORT DWORD zfs_ub_get_software_version_lo(void) { return u64_lo(g_ub.software_version); }
WASM_EXPORT DWORD zfs_ub_get_software_version_hi(void) { return u64_hi(g_ub.software_version); }
WASM_EXPORT DWORD zfs_ub_get_mmp_magic_lo(void)        { return u64_lo(g_ub.mmp_magic); }
WASM_EXPORT DWORD zfs_ub_get_mmp_magic_hi(void)        { return u64_hi(g_ub.mmp_magic); }
WASM_EXPORT DWORD zfs_ub_get_mmp_delay_lo(void)        { return u64_lo(g_ub.mmp_delay); }
WASM_EXPORT DWORD zfs_ub_get_mmp_delay_hi(void)        { return u64_hi(g_ub.mmp_delay); }
WASM_EXPORT DWORD zfs_ub_get_mmp_config_lo(void)       { return u64_lo(g_ub.mmp_config); }
WASM_EXPORT DWORD zfs_ub_get_mmp_config_hi(void)       { return u64_hi(g_ub.mmp_config); }
WASM_EXPORT DWORD zfs_ub_get_checkpoint_txg_lo(void)   { return u64_lo(g_ub.checkpoint_txg); }
WASM_EXPORT DWORD zfs_ub_get_checkpoint_txg_hi(void)   { return u64_hi(g_ub.checkpoint_txg); }
WASM_EXPORT DWORD zfs_ub_get_eck_valid(void)           { return g_ub.eck_valid; }

/* ---- Active uberblock ring selector ---- */

WASM_EXPORT INT32 zfs_ub_select_active(
    DWORD ring_ptr,
    DWORD slot_count,
    DWORD slot_size,
    DWORD verify_eck,
    DWORD base_off_lo,
    DWORD base_off_hi
) {
    const BYTE *ring = (const BYTE *)(uintptr_t)ring_ptr;
    QWORD base_off = make_u64(base_off_lo, base_off_hi);
    zfs_uberblock_t cand;
    zfs_uberblock_t best;
    INT32 best_idx = -1;
    DWORD i;

    if (ring == (const BYTE *)0) {
        g_last_err = ZFS_ERR_NULL;
        return ZFS_ERR_NULL;
    }
    if (slot_count == 0u) {
        g_last_err = ZFS_ERR_NOT_FOUND;
        return ZFS_ERR_NOT_FOUND;
    }
    if (slot_size < ZFS_UB_MIN_SIZE || slot_size > ZFS_UB_MAX_SLOT_SIZE) {
        g_last_err = ZFS_ERR_SIZE;
        return ZFS_ERR_SIZE;
    }
    if (verify_eck != 0u) {
        if (slot_size < ZFS_UB_BASE_SIZE + ZFS_ZEC_SIZE || (slot_size & 3u) != 0u) {
            g_last_err = ZFS_ERR_SIZE;
            return ZFS_ERR_SIZE;
        }
    }

    zfs_zero(&best, (DWORD)sizeof(zfs_uberblock_t));

    for (i = 0; i < slot_count; i++) {
        const BYTE *slot = ring + (i * slot_size);
        QWORD slot_off = base_off + ((QWORD)i * (QWORD)slot_size);
        INT32 rc = ub_decode_buf(slot, slot_size, verify_eck, slot_off, &cand);
        if (rc != ZFS_OK) {
            continue;
        }
        if (best_idx < 0
            || cand.txg > best.txg
            || (cand.txg == best.txg && cand.timestamp > best.timestamp)) {
            zfs_copy(&best, &cand, (DWORD)sizeof(zfs_uberblock_t));
            best_idx = (INT32)i;
        }
    }

    if (best_idx < 0) {
        g_last_err = ZFS_ERR_NOT_FOUND;
        return ZFS_ERR_NOT_FOUND;
    }

    zfs_copy(&g_ub, &best, (DWORD)sizeof(zfs_uberblock_t));
    if (slot_size >= UB_OFF_ROOTBP + ZFS_BLKPTR_SIZE) {
        blkptr_decode_one(g_ub.rootbp_raw, &g_bp);
    }
    g_last_err = ZFS_OK;
    return best_idx;
}
