/*
 * Standalone freestanding wasm32 Apple APFS container superblock (NXSB),
 * volume superblock (APSB), obj_phys_t, and Fletcher-64 codec.
 *
 * Implements (Apple File System Reference, little-endian on-disk format):
 *   1. APFS Fletcher-64 checksum compute, stamp, and verify over 32-bit LE
 *      words starting at byte offset 8, mod (2^32 - 1), packed as 64-bit
 *      (check2 << 32) | check1 at offset 0..7.
 *   2. obj_phys_t (32-byte object header): o_cksum, o_oid, o_xid, o_type
 *      (type + storage flags), o_subtype encode/decode.
 *   3. nx_superblock_t (magic "NXSB" 0x4253584E) encode/decode and
 *      validation (header, magic, block geometry, features, uuid, next_oid,
 *      next_xid, xp_desc/data ring fields, spaceman/omap/reaper oids,
 *      max_file_systems, fs_oid table).
 *   4. apfs_superblock_t (magic "APSB" 0x42535041) core header
 *      encode/decode (fs_index, features, extentref_tree_oid, omap_oid,
 *      root_tree_oid, snap_meta_tree_oid, vol_uuid, volname offset helper).
 *   5. Active checkpoint NXSB selector over a descriptor ring buffer
 *      (selects highest valid o_xid with valid magic, object type, block
 *      size, and Fletcher-64 checksum).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - No 64-bit patterns that trigger __multi3.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - uint8_t/uint32_t exported params to avoid signext i8 ABI issues.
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

#define APFS_NX_MODULE_VERSION          0x00010000u

/* ---- Status / error codes ---- */

#define APFS_OK                         0
#define APFS_ERR_NULL                   (-1)
#define APFS_ERR_SIZE                   (-2)
#define APFS_ERR_ALIGN                  (-3)
#define APFS_ERR_MAGIC                  (-4)
#define APFS_ERR_TYPE                   (-5)
#define APFS_ERR_CSUM                   (-6)
#define APFS_ERR_BOUNDS                 (-7)
#define APFS_ERR_PARAM                  (-8)
#define APFS_ERR_NOT_FOUND              (-9)
#define APFS_ERR_BLOCK_SIZE             (-10)

/* ---- On-disk constants ---- */

#define APFS_FLETCHER_MOD               0xFFFFFFFFULL
#define APFS_FLETCHER_OFFSET            8u

#define APFS_OBJ_PHYS_SIZE              32u
#define APFS_UUID_SIZE                  16u

#define APFS_NX_MAGIC                   0x4253584Eu /* "NXSB" LE */
#define APFS_SB_MAGIC                   0x42535041u /* "APSB" LE */

#define APFS_NX_DEFAULT_BLOCK_SIZE      4096u
#define APFS_NX_MIN_BLOCK_SIZE          4096u
#define APFS_NX_MAX_BLOCK_SIZE          65536u
#define APFS_NX_MAX_FILE_SYSTEMS        100u

/* Object type and storage flags (obj_phys_t.o_type) */
#define APFS_OBJ_TYPE_MASK              0x0000FFFFu
#define APFS_OBJ_TYPE_FLAGS_MASK        0xFFFF0000u
#define APFS_OBJ_STORAGETYPE_MASK       0xC0000000u

#define APFS_OBJ_VIRTUAL                0x00000000u
#define APFS_OBJ_PHYSICAL               0x40000000u
#define APFS_OBJ_EPHEMERAL              0x80000000u
#define APFS_OBJ_NOHEADER               0x20000000u
#define APFS_OBJ_ENCRYPTED              0x10000000u
#define APFS_OBJ_NONPERSISTENT          0x08000000u

#define APFS_OBJECT_TYPE_NX_SUPERBLOCK  0x00000001u
#define APFS_OBJECT_TYPE_BTREE          0x00000002u
#define APFS_OBJECT_TYPE_BTREE_NODE     0x00000003u
#define APFS_OBJECT_TYPE_SPACEMAN       0x00000005u
#define APFS_OBJECT_TYPE_OMAP           0x0000000Bu
#define APFS_OBJECT_TYPE_CHECKPOINT_MAP 0x0000000Cu
#define APFS_OBJECT_TYPE_FS             0x0000000Du
#define APFS_OBJECT_TYPE_NX_REAPER      0x00000011u

/* obj_phys_t offsets */
#define OBJ_OFF_CKSUM                   0x00u
#define OBJ_OFF_OID                     0x08u
#define OBJ_OFF_XID                     0x10u
#define OBJ_OFF_TYPE                    0x18u
#define OBJ_OFF_SUBTYPE                 0x1Cu

/* nx_superblock_t offsets */
#define NX_OFF_HEADER                   0x000u
#define NX_OFF_MAGIC                    0x020u
#define NX_OFF_BLOCK_SIZE               0x024u
#define NX_OFF_BLOCK_COUNT              0x028u
#define NX_OFF_FEATURES                 0x030u
#define NX_OFF_RO_COMPAT_FEATURES       0x038u
#define NX_OFF_INCOMPAT_FEATURES        0x040u
#define NX_OFF_UUID                     0x048u
#define NX_OFF_NEXT_OID                 0x058u
#define NX_OFF_NEXT_XID                 0x060u
#define NX_OFF_XP_DESC_BLOCKS           0x068u
#define NX_OFF_XP_DATA_BLOCKS           0x06Cu
#define NX_OFF_XP_DESC_BASE             0x070u
#define NX_OFF_XP_DATA_BASE             0x078u
#define NX_OFF_XP_DESC_NEXT             0x080u
#define NX_OFF_XP_DATA_NEXT             0x084u
#define NX_OFF_XP_DESC_INDEX            0x088u
#define NX_OFF_XP_DESC_LEN              0x08Cu
#define NX_OFF_XP_DATA_INDEX            0x090u
#define NX_OFF_XP_DATA_LEN              0x094u
#define NX_OFF_SPACEMAN_OID             0x098u
#define NX_OFF_OMAP_OID                 0x0A0u
#define NX_OFF_REAPER_OID               0x0A8u
#define NX_OFF_TEST_TYPE                0x0B0u
#define NX_OFF_MAX_FILE_SYSTEMS         0x0B4u
#define NX_OFF_FS_OID                   0x0B8u
#define NX_MIN_HEADER_SIZE              0x0B8u
#define NX_FS_TABLE_END                 (NX_OFF_FS_OID + (APFS_NX_MAX_FILE_SYSTEMS * 8u))

/* apfs_superblock_t offsets */
#define APSB_OFF_HEADER                 0x000u
#define APSB_OFF_MAGIC                  0x020u
#define APSB_OFF_FS_INDEX               0x024u
#define APSB_OFF_FEATURES               0x028u
#define APSB_OFF_RO_COMPAT_FEATURES     0x030u
#define APSB_OFF_INCOMPAT_FEATURES      0x038u
#define APSB_OFF_UNMOUNT_TIME           0x040u
#define APSB_OFF_RESERVE_BLOCK_COUNT    0x048u
#define APSB_OFF_QUOTA_BLOCK_COUNT      0x050u
#define APSB_OFF_ALLOC_COUNT            0x058u
#define APSB_OFF_META_CRYPTO            0x060u
#define APSB_OFF_ROOT_TREE_TYPE         0x074u
#define APSB_OFF_EXTENTREF_TREE_TYPE    0x078u
#define APSB_OFF_SNAP_META_TREE_TYPE    0x07Cu
#define APSB_OFF_OMAP_OID               0x080u
#define APSB_OFF_ROOT_TREE_OID          0x088u
#define APSB_OFF_EXTENTREF_TREE_OID     0x090u
#define APSB_OFF_SNAP_META_TREE_OID     0x098u
#define APSB_OFF_REVERT_TO_XID          0x0A0u
#define APSB_OFF_REVERT_TO_SBLOCK_OID   0x0A8u
#define APSB_OFF_NEXT_OBJ_ID            0x0B0u
#define APSB_OFF_NUM_FILES              0x0B8u
#define APSB_OFF_NUM_DIRECTORIES        0x0C0u
#define APSB_OFF_NUM_SYMLINKS           0x0C8u
#define APSB_OFF_NUM_OTHER_FSOBJECTS    0x0D0u
#define APSB_OFF_NUM_SNAPSHOTS          0x0D8u
#define APSB_OFF_TOTAL_BLOCKS_ALLOCED   0x0E0u
#define APSB_OFF_TOTAL_BLOCKS_FREED     0x0E8u
#define APSB_OFF_VOL_UUID               0x0F0u
#define APSB_OFF_LAST_MOD_TIME          0x100u
#define APSB_OFF_FS_FLAGS               0x108u
#define APSB_OFF_FORMATTED_BY           0x110u
#define APSB_OFF_MODIFIED_BY            0x140u
#define APSB_OFF_VOLNAME                0x2C0u
#define APSB_VOLNAME_LEN                256u
#define APSB_OFF_NEXT_DOC_ID            0x3C0u
#define APSB_OFF_ROLE                   0x3C4u
#define APSB_OFF_RESERVED               0x3C6u
#define APSB_OFF_ROOT_TO_XID            0x3C8u
#define APSB_OFF_ER_STATE_OID           0x3D0u
#define APSB_CORE_MIN_SIZE              0x110u
#define APSB_FULL_MIN_SIZE              0x3D8u

/* ---- Decoded structs (packed/written via explicit LE serialization) ---- */

typedef struct apfs_obj_phys {
    DWORD cksum_lo;
    DWORD cksum_hi;
    DWORD oid_lo;
    DWORD oid_hi;
    DWORD xid_lo;
    DWORD xid_hi;
    DWORD type;
    DWORD subtype;
} apfs_obj_phys_t;

/* Compact decoded NXSB summary written to caller buffer (160 bytes, 40 x u32 LE) */
#define APFS_NX_SUMMARY_SIZE            160u
/* Compact decoded APSB summary written to caller buffer (112 bytes, 28 x u32 LE) */
#define APFS_SB_SUMMARY_SIZE            112u
/* Compact checkpoint select result written to caller buffer (24 bytes, 6 x u32 LE) */
#define APFS_CP_RESULT_SIZE             24u

/* Static scratch buffer for optional internal staging (no large stack frames). */
static BYTE g_scratch[4096];

/* ---- Freestanding byte and LE helpers (no libc builtins) ---- */

INTERNAL void zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)(((DWORD)p[0]) | ((DWORD)p[1] << 8));
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL QWORD read_le64(const BYTE *p) {
    QWORD lo = (QWORD)read_le32(p);
    QWORD hi = (QWORD)read_le32(p + 4);
    return lo | (hi << 32);
}

INTERNAL void write_le64(BYTE *p, QWORD v) {
    write_le32(p, (DWORD)(v & 0xFFFFFFFFULL));
    write_le32(p + 4, (DWORD)(v >> 32));
}

INTERNAL INT32 is_power_of_two(DWORD v) {
    return (v != 0u && (v & (v - 1u)) == 0u) ? 1 : 0;
}

INTERNAL INT32 is_valid_block_size(DWORD block_size) {
    if (block_size < APFS_NX_MIN_BLOCK_SIZE || block_size > APFS_NX_MAX_BLOCK_SIZE) {
        return 0;
    }
    return is_power_of_two(block_size);
}

/* ---- 1. APFS Fletcher-64 ---- */

/*
 * Computes APFS Fletcher-64 over buf[8..len).
 * Uses subtract-reduction mod (2^32 - 1) so no 64-bit division or __multi3
 * helpers are generated.
 */
INTERNAL QWORD fletcher64_calc(const BYTE *buf, DWORD len) {
    QWORD sum1 = 0ULL;
    QWORD sum2 = 0ULL;
    DWORD off;
    QWORD t1;
    QWORD t2;
    QWORD check1;
    QWORD check2;

    for (off = APFS_FLETCHER_OFFSET; off < len; off += 4u) {
        QWORD w = (QWORD)read_le32(buf + off);
        sum1 += w;
        if (sum1 >= APFS_FLETCHER_MOD) {
            sum1 -= APFS_FLETCHER_MOD;
        }
        sum2 += sum1;
        if (sum2 >= APFS_FLETCHER_MOD) {
            sum2 -= APFS_FLETCHER_MOD;
        }
    }

    t1 = sum1 + sum2;
    if (t1 >= APFS_FLETCHER_MOD) {
        t1 -= APFS_FLETCHER_MOD;
    }
    check1 = APFS_FLETCHER_MOD - t1;

    t2 = sum1 + check1;
    if (t2 >= APFS_FLETCHER_MOD) {
        t2 -= APFS_FLETCHER_MOD;
    }
    check2 = APFS_FLETCHER_MOD - t2;

    return (check2 << 32) | check1;
}

/* Returns module version (0x00010000). */
WASM_EXPORT DWORD apfs_nx_version(void) {
    return APFS_NX_MODULE_VERSION;
}

/* Returns pointer to internal 4096-byte scratch buffer for JS convenience. */
WASM_EXPORT BYTE *apfs_nx_scratch_ptr(void) {
    return g_scratch;
}

/* Returns size of internal scratch buffer in bytes. */
WASM_EXPORT DWORD apfs_nx_scratch_size(void) {
    return (DWORD)sizeof(g_scratch);
}

/*
 * Computes APFS Fletcher-64 over buf[8..len) and writes 8-byte LE result to out8.
 * len must be >= 12 and a multiple of 4.
 */
WASM_EXPORT INT32 apfs_fletcher64_compute(const BYTE *buf, DWORD len, BYTE *out8) {
    QWORD cksum;
    if (buf == NULL || out8 == NULL) {
        return APFS_ERR_NULL;
    }
    if (len < 12u) {
        return APFS_ERR_SIZE;
    }
    if ((len & 3u) != 0u) {
        return APFS_ERR_ALIGN;
    }
    cksum = fletcher64_calc(buf, len);
    write_le64(out8, cksum);
    return APFS_OK;
}

/* Computes APFS Fletcher-64 over buf[8..len) and stamps it at buf[0..7]. */
WASM_EXPORT INT32 apfs_fletcher64_stamp(BYTE *buf, DWORD len) {
    QWORD cksum;
    if (buf == NULL) {
        return APFS_ERR_NULL;
    }
    if (len < 12u) {
        return APFS_ERR_SIZE;
    }
    if ((len & 3u) != 0u) {
        return APFS_ERR_ALIGN;
    }
    cksum = fletcher64_calc(buf, len);
    write_le64(buf, cksum);
    return APFS_OK;
}

/*
 * Verifies buf[0..7] matches the computed APFS Fletcher-64 over buf[8..len).
 * Returns APFS_OK (0) on match, APFS_ERR_CSUM (-6) on mismatch.
 */
WASM_EXPORT INT32 apfs_fletcher64_verify(const BYTE *buf, DWORD len) {
    QWORD stored;
    QWORD expected;
    if (buf == NULL) {
        return APFS_ERR_NULL;
    }
    if (len < 12u) {
        return APFS_ERR_SIZE;
    }
    if ((len & 3u) != 0u) {
        return APFS_ERR_ALIGN;
    }
    stored = read_le64(buf);
    expected = fletcher64_calc(buf, len);
    return (stored == expected) ? APFS_OK : APFS_ERR_CSUM;
}

/* ---- 2. obj_phys_t (32-byte object header) ---- */

/*
 * Encodes obj_phys_t fields into dst (at least 32 bytes).
 */
WASM_EXPORT INT32 apfs_obj_phys_encode(
    BYTE *dst,
    DWORD dst_len,
    DWORD cksum_lo,
    DWORD cksum_hi,
    DWORD oid_lo,
    DWORD oid_hi,
    DWORD xid_lo,
    DWORD xid_hi,
    DWORD o_type,
    DWORD o_subtype
) {
    if (dst == NULL) {
        return APFS_ERR_NULL;
    }
    if (dst_len < APFS_OBJ_PHYS_SIZE) {
        return APFS_ERR_SIZE;
    }
    write_le32(dst + OBJ_OFF_CKSUM, cksum_lo);
    write_le32(dst + OBJ_OFF_CKSUM + 4u, cksum_hi);
    write_le32(dst + OBJ_OFF_OID, oid_lo);
    write_le32(dst + OBJ_OFF_OID + 4u, oid_hi);
    write_le32(dst + OBJ_OFF_XID, xid_lo);
    write_le32(dst + OBJ_OFF_XID + 4u, xid_hi);
    write_le32(dst + OBJ_OFF_TYPE, o_type);
    write_le32(dst + OBJ_OFF_SUBTYPE, o_subtype);
    return APFS_OK;
}

/*
 * Decodes obj_phys_t from src (at least 32 bytes) into out32 (32 bytes, 8 x u32 LE):
 *   [0] cksum_lo, [1] cksum_hi, [2] oid_lo, [3] oid_hi,
 *   [4] xid_lo,   [5] xid_hi,   [6] o_type, [7] o_subtype
 */
WASM_EXPORT INT32 apfs_obj_phys_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *out32,
    DWORD out_len
) {
    DWORD i;
    if (src == NULL || out32 == NULL) {
        return APFS_ERR_NULL;
    }
    if (src_len < APFS_OBJ_PHYS_SIZE || out_len < APFS_OBJ_PHYS_SIZE) {
        return APFS_ERR_SIZE;
    }
    for (i = 0; i < 8u; i++) {
        DWORD v = read_le32(src + i * 4u);
        write_le32(out32 + i * 4u, v);
    }
    return APFS_OK;
}

WASM_EXPORT DWORD apfs_obj_type_id(DWORD o_type) {
    return o_type & APFS_OBJ_TYPE_MASK;
}

WASM_EXPORT DWORD apfs_obj_type_flags(DWORD o_type) {
    return o_type & APFS_OBJ_TYPE_FLAGS_MASK;
}

WASM_EXPORT DWORD apfs_obj_storage_type(DWORD o_type) {
    return o_type & APFS_OBJ_STORAGETYPE_MASK;
}

/* ---- 3. nx_superblock_t (magic "NXSB" 0x4253584E) ---- */

/*
 * Validates an NXSB block: checks size, block_size validity, magic,
 * obj_phys_t type, and Fletcher-64 checksum over block_size bytes.
 */
WASM_EXPORT INT32 apfs_nx_sb_validate(const BYTE *buf, DWORD len) {
    DWORD magic;
    DWORD o_type;
    DWORD block_size;
    if (buf == NULL) {
        return APFS_ERR_NULL;
    }
    if (len < NX_MIN_HEADER_SIZE) {
        return APFS_ERR_SIZE;
    }
    magic = read_le32(buf + NX_OFF_MAGIC);
    if (magic != APFS_NX_MAGIC) {
        return APFS_ERR_MAGIC;
    }
    o_type = read_le32(buf + OBJ_OFF_TYPE);
    if ((o_type & APFS_OBJ_TYPE_MASK) != APFS_OBJECT_TYPE_NX_SUPERBLOCK) {
        return APFS_ERR_TYPE;
    }
    block_size = read_le32(buf + NX_OFF_BLOCK_SIZE);
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    if (len < block_size) {
        return APFS_ERR_SIZE;
    }
    return apfs_fletcher64_verify(buf, block_size);
}

/*
 * Encodes a minimal valid NXSB container superblock into dst (block_size bytes)
 * and stamps its Fletcher-64 checksum.
 *
 * Caller supplies:
 *   oid_lo/hi, xid_lo/hi, o_type (pass 0 to default to EPHEMERAL|NX_SUPERBLOCK),
 *   block_size (e.g. 4096), block_count_lo/hi,
 *   uuid16 (optional 16-byte pointer; zeroed if NULL),
 *   next_oid_lo/hi, next_xid_lo/hi,
 *   xp_desc_blocks, xp_data_blocks, xp_desc_base_lo/hi, xp_data_base_lo/hi,
 *   spaceman_oid_lo/hi, omap_oid_lo/hi, reaper_oid_lo/hi,
 *   max_file_systems (clamped/validated <= 100).
 */
WASM_EXPORT INT32 apfs_nx_sb_encode(
    BYTE *dst,
    DWORD dst_len,
    DWORD block_size,
    DWORD oid_lo,
    DWORD oid_hi,
    DWORD xid_lo,
    DWORD xid_hi,
    DWORD o_type,
    DWORD block_count_lo,
    DWORD block_count_hi,
    const BYTE *uuid16,
    DWORD next_oid_lo,
    DWORD next_oid_hi,
    DWORD next_xid_lo,
    DWORD next_xid_hi,
    DWORD xp_desc_blocks,
    DWORD xp_data_blocks,
    DWORD xp_desc_base_lo,
    DWORD xp_desc_base_hi,
    DWORD xp_data_base_lo,
    DWORD xp_data_base_hi,
    DWORD spaceman_oid_lo,
    DWORD spaceman_oid_hi,
    DWORD omap_oid_lo,
    DWORD omap_oid_hi,
    DWORD reaper_oid_lo,
    DWORD reaper_oid_hi,
    DWORD max_file_systems
) {
    DWORD effective_type;
    if (dst == NULL) {
        return APFS_ERR_NULL;
    }
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    if (dst_len < block_size) {
        return APFS_ERR_SIZE;
    }
    if (max_file_systems > APFS_NX_MAX_FILE_SYSTEMS) {
        return APFS_ERR_PARAM;
    }

    zero_bytes(dst, block_size);

    effective_type = (o_type == 0u)
        ? (APFS_OBJ_EPHEMERAL | APFS_OBJECT_TYPE_NX_SUPERBLOCK)
        : o_type;

    write_le32(dst + OBJ_OFF_OID, oid_lo);
    write_le32(dst + OBJ_OFF_OID + 4u, oid_hi);
    write_le32(dst + OBJ_OFF_XID, xid_lo);
    write_le32(dst + OBJ_OFF_XID + 4u, xid_hi);
    write_le32(dst + OBJ_OFF_TYPE, effective_type);
    write_le32(dst + OBJ_OFF_SUBTYPE, 0u);

    write_le32(dst + NX_OFF_MAGIC, APFS_NX_MAGIC);
    write_le32(dst + NX_OFF_BLOCK_SIZE, block_size);
    write_le32(dst + NX_OFF_BLOCK_COUNT, block_count_lo);
    write_le32(dst + NX_OFF_BLOCK_COUNT + 4u, block_count_hi);

    if (uuid16 != NULL) {
        copy_bytes(dst + NX_OFF_UUID, uuid16, APFS_UUID_SIZE);
    }

    write_le32(dst + NX_OFF_NEXT_OID, next_oid_lo);
    write_le32(dst + NX_OFF_NEXT_OID + 4u, next_oid_hi);
    write_le32(dst + NX_OFF_NEXT_XID, next_xid_lo);
    write_le32(dst + NX_OFF_NEXT_XID + 4u, next_xid_hi);

    write_le32(dst + NX_OFF_XP_DESC_BLOCKS, xp_desc_blocks);
    write_le32(dst + NX_OFF_XP_DATA_BLOCKS, xp_data_blocks);
    write_le32(dst + NX_OFF_XP_DESC_BASE, xp_desc_base_lo);
    write_le32(dst + NX_OFF_XP_DESC_BASE + 4u, xp_desc_base_hi);
    write_le32(dst + NX_OFF_XP_DATA_BASE, xp_data_base_lo);
    write_le32(dst + NX_OFF_XP_DATA_BASE + 4u, xp_data_base_hi);

    write_le32(dst + NX_OFF_SPACEMAN_OID, spaceman_oid_lo);
    write_le32(dst + NX_OFF_SPACEMAN_OID + 4u, spaceman_oid_hi);
    write_le32(dst + NX_OFF_OMAP_OID, omap_oid_lo);
    write_le32(dst + NX_OFF_OMAP_OID + 4u, omap_oid_hi);
    write_le32(dst + NX_OFF_REAPER_OID, reaper_oid_lo);
    write_le32(dst + NX_OFF_REAPER_OID + 4u, reaper_oid_hi);
    write_le32(dst + NX_OFF_MAX_FILE_SYSTEMS, max_file_systems);

    return apfs_fletcher64_stamp(dst, block_size);
}

/* Sets nx_features, nx_readonly_compatible_features, nx_incompatible_features and re-stamps. */
WASM_EXPORT INT32 apfs_nx_sb_set_features(
    BYTE *buf,
    DWORD len,
    DWORD features_lo,
    DWORD features_hi,
    DWORD ro_compat_lo,
    DWORD ro_compat_hi,
    DWORD incompat_lo,
    DWORD incompat_hi
) {
    DWORD block_size;
    if (buf == NULL) {
        return APFS_ERR_NULL;
    }
    if (len < NX_MIN_HEADER_SIZE) {
        return APFS_ERR_SIZE;
    }
    block_size = read_le32(buf + NX_OFF_BLOCK_SIZE);
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    if (len < block_size) {
        return APFS_ERR_SIZE;
    }
    write_le32(buf + NX_OFF_FEATURES, features_lo);
    write_le32(buf + NX_OFF_FEATURES + 4u, features_hi);
    write_le32(buf + NX_OFF_RO_COMPAT_FEATURES, ro_compat_lo);
    write_le32(buf + NX_OFF_RO_COMPAT_FEATURES + 4u, ro_compat_hi);
    write_le32(buf + NX_OFF_INCOMPAT_FEATURES, incompat_lo);
    write_le32(buf + NX_OFF_INCOMPAT_FEATURES + 4u, incompat_hi);
    return apfs_fletcher64_stamp(buf, block_size);
}

/* Sets nx_fs_oid[index] and re-stamps Fletcher-64. */
WASM_EXPORT INT32 apfs_nx_sb_set_fs_oid(
    BYTE *buf,
    DWORD len,
    DWORD index,
    DWORD fs_oid_lo,
    DWORD fs_oid_hi
) {
    DWORD block_size;
    DWORD off;
    if (buf == NULL) {
        return APFS_ERR_NULL;
    }
    if (index >= APFS_NX_MAX_FILE_SYSTEMS) {
        return APFS_ERR_BOUNDS;
    }
    if (len < NX_MIN_HEADER_SIZE) {
        return APFS_ERR_SIZE;
    }
    block_size = read_le32(buf + NX_OFF_BLOCK_SIZE);
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    off = NX_OFF_FS_OID + index * 8u;
    if (len < block_size || off + 8u > block_size) {
        return APFS_ERR_SIZE;
    }
    write_le32(buf + off, fs_oid_lo);
    write_le32(buf + off + 4u, fs_oid_hi);
    return apfs_fletcher64_stamp(buf, block_size);
}

/* Reads nx_fs_oid[index] into out8 (8-byte LE). */
WASM_EXPORT INT32 apfs_nx_sb_get_fs_oid(
    const BYTE *buf,
    DWORD len,
    DWORD index,
    BYTE *out8
) {
    DWORD off;
    if (buf == NULL || out8 == NULL) {
        return APFS_ERR_NULL;
    }
    if (index >= APFS_NX_MAX_FILE_SYSTEMS) {
        return APFS_ERR_BOUNDS;
    }
    off = NX_OFF_FS_OID + index * 8u;
    if (len < off + 8u) {
        return APFS_ERR_SIZE;
    }
    copy_bytes(out8, buf + off, 8u);
    return APFS_OK;
}

/*
 * Decodes an NXSB block into out (at least 160 bytes = 40 x u32 LE):
 *   [0]  cksum_lo            [1]  cksum_hi
 *   [2]  oid_lo              [3]  oid_hi
 *   [4]  xid_lo              [5]  xid_hi
 *   [6]  o_type              [7]  o_subtype
 *   [8]  nx_magic            [9]  nx_block_size
 *   [10] nx_block_count_lo   [11] nx_block_count_hi
 *   [12] nx_features_lo      [13] nx_features_hi
 *   [14] nx_ro_compat_lo     [15] nx_ro_compat_hi
 *   [16] nx_incompat_lo      [17] nx_incompat_hi
 *   [18] nx_uuid[0..3]       [19] nx_uuid[4..7]
 *   [20] nx_uuid[8..11]      [21] nx_uuid[12..15]
 *   [22] nx_next_oid_lo      [23] nx_next_oid_hi
 *   [24] nx_next_xid_lo      [25] nx_next_xid_hi
 *   [26] nx_xp_desc_blocks   [27] nx_xp_data_blocks
 *   [28] nx_xp_desc_base_lo  [29] nx_xp_desc_base_hi
 *   [30] nx_xp_data_base_lo  [31] nx_xp_data_base_hi
 *   [32] nx_spaceman_oid_lo  [33] nx_spaceman_oid_hi
 *   [34] nx_omap_oid_lo      [35] nx_omap_oid_hi
 *   [36] nx_reaper_oid_lo    [37] nx_reaper_oid_hi
 *   [38] nx_max_file_systems [39] fs_oid_0_lo (0 if len < NX_OFF_FS_OID + 8)
 *
 * When verify_cksum != 0, validates Fletcher-64 over nx_block_size bytes.
 */
WASM_EXPORT INT32 apfs_nx_sb_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *out,
    DWORD out_len,
    DWORD verify_cksum
) {
    INT32 rc;
    DWORD block_size;
    DWORD i;

    if (src == NULL || out == NULL) {
        return APFS_ERR_NULL;
    }
    if (src_len < NX_MIN_HEADER_SIZE || out_len < APFS_NX_SUMMARY_SIZE) {
        return APFS_ERR_SIZE;
    }
    if (read_le32(src + NX_OFF_MAGIC) != APFS_NX_MAGIC) {
        return APFS_ERR_MAGIC;
    }
    if ((read_le32(src + OBJ_OFF_TYPE) & APFS_OBJ_TYPE_MASK) != APFS_OBJECT_TYPE_NX_SUPERBLOCK) {
        return APFS_ERR_TYPE;
    }
    block_size = read_le32(src + NX_OFF_BLOCK_SIZE);
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    if (verify_cksum != 0u) {
        if (src_len < block_size) {
            return APFS_ERR_SIZE;
        }
        rc = apfs_fletcher64_verify(src, block_size);
        if (rc != APFS_OK) {
            return rc;
        }
    }

    zero_bytes(out, APFS_NX_SUMMARY_SIZE);

    for (i = 0; i < 8u; i++) {
        write_le32(out + i * 4u, read_le32(src + i * 4u));
    }
    write_le32(out + 8u * 4u,  read_le32(src + NX_OFF_MAGIC));
    write_le32(out + 9u * 4u,  block_size);
    write_le32(out + 10u * 4u, read_le32(src + NX_OFF_BLOCK_COUNT));
    write_le32(out + 11u * 4u, read_le32(src + NX_OFF_BLOCK_COUNT + 4u));
    write_le32(out + 12u * 4u, read_le32(src + NX_OFF_FEATURES));
    write_le32(out + 13u * 4u, read_le32(src + NX_OFF_FEATURES + 4u));
    write_le32(out + 14u * 4u, read_le32(src + NX_OFF_RO_COMPAT_FEATURES));
    write_le32(out + 15u * 4u, read_le32(src + NX_OFF_RO_COMPAT_FEATURES + 4u));
    write_le32(out + 16u * 4u, read_le32(src + NX_OFF_INCOMPAT_FEATURES));
    write_le32(out + 17u * 4u, read_le32(src + NX_OFF_INCOMPAT_FEATURES + 4u));
    copy_bytes(out + 18u * 4u, src + NX_OFF_UUID, APFS_UUID_SIZE);
    write_le32(out + 22u * 4u, read_le32(src + NX_OFF_NEXT_OID));
    write_le32(out + 23u * 4u, read_le32(src + NX_OFF_NEXT_OID + 4u));
    write_le32(out + 24u * 4u, read_le32(src + NX_OFF_NEXT_XID));
    write_le32(out + 25u * 4u, read_le32(src + NX_OFF_NEXT_XID + 4u));
    write_le32(out + 26u * 4u, read_le32(src + NX_OFF_XP_DESC_BLOCKS));
    write_le32(out + 27u * 4u, read_le32(src + NX_OFF_XP_DATA_BLOCKS));
    write_le32(out + 28u * 4u, read_le32(src + NX_OFF_XP_DESC_BASE));
    write_le32(out + 29u * 4u, read_le32(src + NX_OFF_XP_DESC_BASE + 4u));
    write_le32(out + 30u * 4u, read_le32(src + NX_OFF_XP_DATA_BASE));
    write_le32(out + 31u * 4u, read_le32(src + NX_OFF_XP_DATA_BASE + 4u));
    write_le32(out + 32u * 4u, read_le32(src + NX_OFF_SPACEMAN_OID));
    write_le32(out + 33u * 4u, read_le32(src + NX_OFF_SPACEMAN_OID + 4u));
    write_le32(out + 34u * 4u, read_le32(src + NX_OFF_OMAP_OID));
    write_le32(out + 35u * 4u, read_le32(src + NX_OFF_OMAP_OID + 4u));
    write_le32(out + 36u * 4u, read_le32(src + NX_OFF_REAPER_OID));
    write_le32(out + 37u * 4u, read_le32(src + NX_OFF_REAPER_OID + 4u));
    write_le32(out + 38u * 4u, read_le32(src + NX_OFF_MAX_FILE_SYSTEMS));
    if (src_len >= NX_OFF_FS_OID + 8u) {
        write_le32(out + 39u * 4u, read_le32(src + NX_OFF_FS_OID));
    }
    return APFS_OK;
}

/* ---- 4. apfs_superblock_t (magic "APSB" 0x42535041) ---- */

WASM_EXPORT DWORD apfs_sb_volname_offset(void) {
    return APSB_OFF_VOLNAME;
}

WASM_EXPORT DWORD apfs_sb_volname_max_len(void) {
    return APSB_VOLNAME_LEN;
}

/*
 * Encodes a core APSB volume superblock into dst (dst_len bytes, >= 4096 when
 * stamping a full block, or >= APSB_FULL_MIN_SIZE for header + volname).
 * Stamps Fletcher-64 over dst_len bytes (must be multiple of 4).
 */
WASM_EXPORT INT32 apfs_sb_encode(
    BYTE *dst,
    DWORD dst_len,
    DWORD oid_lo,
    DWORD oid_hi,
    DWORD xid_lo,
    DWORD xid_hi,
    DWORD fs_index,
    DWORD features_lo,
    DWORD features_hi,
    DWORD omap_oid_lo,
    DWORD omap_oid_hi,
    DWORD root_tree_oid_lo,
    DWORD root_tree_oid_hi,
    DWORD extentref_tree_oid_lo,
    DWORD extentref_tree_oid_hi,
    DWORD snap_meta_tree_oid_lo,
    DWORD snap_meta_tree_oid_hi,
    const BYTE *vol_uuid16,
    const BYTE *vol_name,
    DWORD vol_name_len
) {
    DWORD copy_len;
    if (dst == NULL) {
        return APFS_ERR_NULL;
    }
    if (dst_len < APSB_FULL_MIN_SIZE) {
        return APFS_ERR_SIZE;
    }
    if ((dst_len & 3u) != 0u) {
        return APFS_ERR_ALIGN;
    }

    zero_bytes(dst, dst_len);

    write_le32(dst + OBJ_OFF_OID, oid_lo);
    write_le32(dst + OBJ_OFF_OID + 4u, oid_hi);
    write_le32(dst + OBJ_OFF_XID, xid_lo);
    write_le32(dst + OBJ_OFF_XID + 4u, xid_hi);
    write_le32(dst + OBJ_OFF_TYPE, APFS_OBJ_VIRTUAL | APFS_OBJECT_TYPE_FS);
    write_le32(dst + OBJ_OFF_SUBTYPE, 0u);

    write_le32(dst + APSB_OFF_MAGIC, APFS_SB_MAGIC);
    write_le32(dst + APSB_OFF_FS_INDEX, fs_index);
    write_le32(dst + APSB_OFF_FEATURES, features_lo);
    write_le32(dst + APSB_OFF_FEATURES + 4u, features_hi);

    write_le32(dst + APSB_OFF_OMAP_OID, omap_oid_lo);
    write_le32(dst + APSB_OFF_OMAP_OID + 4u, omap_oid_hi);
    write_le32(dst + APSB_OFF_ROOT_TREE_OID, root_tree_oid_lo);
    write_le32(dst + APSB_OFF_ROOT_TREE_OID + 4u, root_tree_oid_hi);
    write_le32(dst + APSB_OFF_EXTENTREF_TREE_OID, extentref_tree_oid_lo);
    write_le32(dst + APSB_OFF_EXTENTREF_TREE_OID + 4u, extentref_tree_oid_hi);
    write_le32(dst + APSB_OFF_SNAP_META_TREE_OID, snap_meta_tree_oid_lo);
    write_le32(dst + APSB_OFF_SNAP_META_TREE_OID + 4u, snap_meta_tree_oid_hi);

    if (vol_uuid16 != NULL) {
        copy_bytes(dst + APSB_OFF_VOL_UUID, vol_uuid16, APFS_UUID_SIZE);
    }

    if (vol_name != NULL && vol_name_len > 0u) {
        copy_len = (vol_name_len < (APSB_VOLNAME_LEN - 1u))
            ? vol_name_len
            : (APSB_VOLNAME_LEN - 1u);
        copy_bytes(dst + APSB_OFF_VOLNAME, vol_name, copy_len);
        dst[APSB_OFF_VOLNAME + copy_len] = 0u;
    }

    return apfs_fletcher64_stamp(dst, dst_len);
}

/*
 * Decodes core APSB fields into out (at least 112 bytes = 28 x u32 LE):
 *   [0]  cksum_lo               [1]  cksum_hi
 *   [2]  oid_lo                 [3]  oid_hi
 *   [4]  xid_lo                 [5]  xid_hi
 *   [6]  o_type                 [7]  o_subtype
 *   [8]  apfs_magic             [9]  apfs_fs_index
 *   [10] apfs_features_lo       [11] apfs_features_hi
 *   [12] apfs_ro_compat_lo      [13] apfs_ro_compat_hi
 *   [14] apfs_incompat_lo       [15] apfs_incompat_hi
 *   [16] apfs_omap_oid_lo       [17] apfs_omap_oid_hi
 *   [18] apfs_root_tree_oid_lo  [19] apfs_root_tree_oid_hi
 *   [20] apfs_extentref_oid_lo  [21] apfs_extentref_oid_hi
 *   [22] apfs_snap_meta_oid_lo  [23] apfs_snap_meta_oid_hi
 *   [24] apfs_vol_uuid[0..3]    [25] apfs_vol_uuid[4..7]
 *   [26] apfs_vol_uuid[8..11]   [27] apfs_vol_uuid[12..15]
 */
WASM_EXPORT INT32 apfs_sb_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *out,
    DWORD out_len,
    DWORD verify_cksum
) {
    INT32 rc;
    DWORD i;
    if (src == NULL || out == NULL) {
        return APFS_ERR_NULL;
    }
    if (src_len < APSB_CORE_MIN_SIZE || out_len < APFS_SB_SUMMARY_SIZE) {
        return APFS_ERR_SIZE;
    }
    if (read_le32(src + APSB_OFF_MAGIC) != APFS_SB_MAGIC) {
        return APFS_ERR_MAGIC;
    }
    if ((read_le32(src + OBJ_OFF_TYPE) & APFS_OBJ_TYPE_MASK) != APFS_OBJECT_TYPE_FS) {
        return APFS_ERR_TYPE;
    }
    if (verify_cksum != 0u) {
        rc = apfs_fletcher64_verify(src, src_len);
        if (rc != APFS_OK) {
            return rc;
        }
    }

    zero_bytes(out, APFS_SB_SUMMARY_SIZE);

    for (i = 0; i < 8u; i++) {
        write_le32(out + i * 4u, read_le32(src + i * 4u));
    }
    write_le32(out + 8u * 4u,  read_le32(src + APSB_OFF_MAGIC));
    write_le32(out + 9u * 4u,  read_le32(src + APSB_OFF_FS_INDEX));
    write_le32(out + 10u * 4u, read_le32(src + APSB_OFF_FEATURES));
    write_le32(out + 11u * 4u, read_le32(src + APSB_OFF_FEATURES + 4u));
    write_le32(out + 12u * 4u, read_le32(src + APSB_OFF_RO_COMPAT_FEATURES));
    write_le32(out + 13u * 4u, read_le32(src + APSB_OFF_RO_COMPAT_FEATURES + 4u));
    write_le32(out + 14u * 4u, read_le32(src + APSB_OFF_INCOMPAT_FEATURES));
    write_le32(out + 15u * 4u, read_le32(src + APSB_OFF_INCOMPAT_FEATURES + 4u));
    write_le32(out + 16u * 4u, read_le32(src + APSB_OFF_OMAP_OID));
    write_le32(out + 17u * 4u, read_le32(src + APSB_OFF_OMAP_OID + 4u));
    write_le32(out + 18u * 4u, read_le32(src + APSB_OFF_ROOT_TREE_OID));
    write_le32(out + 19u * 4u, read_le32(src + APSB_OFF_ROOT_TREE_OID + 4u));
    write_le32(out + 20u * 4u, read_le32(src + APSB_OFF_EXTENTREF_TREE_OID));
    write_le32(out + 21u * 4u, read_le32(src + APSB_OFF_EXTENTREF_TREE_OID + 4u));
    write_le32(out + 22u * 4u, read_le32(src + APSB_OFF_SNAP_META_TREE_OID));
    write_le32(out + 23u * 4u, read_le32(src + APSB_OFF_SNAP_META_TREE_OID + 4u));
    copy_bytes(out + 24u * 4u, src + APSB_OFF_VOL_UUID, APFS_UUID_SIZE);
    return APFS_OK;
}

/* ---- 5. Active checkpoint NXSB selector over descriptor ring ---- */

/*
 * Scans `ring` containing `block_count` consecutive blocks of `block_size` bytes.
 * Selects the NXSB block with the highest valid o_xid that passes:
 *   - nx_magic == APFS_NX_MAGIC ("NXSB")
 *   - (o_type & APFS_OBJ_TYPE_MASK) == APFS_OBJECT_TYPE_NX_SUPERBLOCK
 *   - nx_block_size == block_size
 *   - Fletcher-64 checksum verification over block_size bytes
 *
 * Writes 24 bytes (6 x u32 LE) to out24 when out24 != NULL:
 *   [0] best_index
 *   [1] best_offset (bytes from start of ring)
 *   [2] best_xid_lo
 *   [3] best_xid_hi
 *   [4] valid_count (number of valid NXSB blocks seen)
 *   [5] status (APFS_OK)
 *
 * Returns best_index (>= 0) on success, or negative APFS_ERR_* on failure.
 */
WASM_EXPORT INT32 apfs_nx_select_checkpoint(
    const BYTE *ring,
    DWORD ring_len,
    DWORD block_size,
    DWORD block_count,
    BYTE *out24
) {
    DWORD i;
    DWORD valid_count = 0u;
    DWORD best_index = 0u;
    DWORD best_offset = 0u;
    QWORD best_xid = 0ULL;

    if (ring == NULL) {
        return APFS_ERR_NULL;
    }
    if (!is_valid_block_size(block_size)) {
        return APFS_ERR_BLOCK_SIZE;
    }
    if (block_count == 0u) {
        return APFS_ERR_PARAM;
    }
    if (ring_len / block_size < block_count) {
        return APFS_ERR_SIZE;
    }

    for (i = 0; i < block_count; i++) {
        DWORD off = i * block_size;
        const BYTE *blk = ring + off;
        DWORD magic;
        DWORD o_type;
        DWORD blk_sz;
        QWORD xid;

        magic = read_le32(blk + NX_OFF_MAGIC);
        if (magic != APFS_NX_MAGIC) {
            continue;
        }
        o_type = read_le32(blk + OBJ_OFF_TYPE);
        if ((o_type & APFS_OBJ_TYPE_MASK) != APFS_OBJECT_TYPE_NX_SUPERBLOCK) {
            continue;
        }
        blk_sz = read_le32(blk + NX_OFF_BLOCK_SIZE);
        if (blk_sz != block_size) {
            continue;
        }
        if (apfs_fletcher64_verify(blk, block_size) != APFS_OK) {
            continue;
        }

        xid = read_le64(blk + OBJ_OFF_XID);
        if (valid_count == 0u || xid > best_xid) {
            best_index = i;
            best_offset = off;
            best_xid = xid;
        }
        valid_count++;
    }

    if (valid_count == 0u) {
        return APFS_ERR_NOT_FOUND;
    }

    if (out24 != NULL) {
        write_le32(out24 + 0u,  best_index);
        write_le32(out24 + 4u,  best_offset);
        write_le32(out24 + 8u,  (DWORD)(best_xid & 0xFFFFFFFFULL));
        write_le32(out24 + 12u, (DWORD)(best_xid >> 32));
        write_le32(out24 + 16u, valid_count);
        write_le32(out24 + 20u, (DWORD)APFS_OK);
    }
    return (INT32)best_index;
}
