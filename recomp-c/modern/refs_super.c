/*
 * Standalone freestanding wasm32 Microsoft ReFS (v1/v3) Volume Boot Record,
 * superblock, checkpoint, metablock page header codec, and CRC-64/ECMA-182
 * + CRC-32C (Castagnoli) checksum helpers.
 *
 * Implements (little-endian on-disk format):
 *   1. ReFS Volume Boot Record (512 bytes): jmp (3B), oem_id "ReFS\0\0\0\0"
 *      (8B), fsrs identifier "FSRS" (at 0x10), num_bytes (sector/VBR size),
 *      num_sectors (lo/hi), bytes_per_sector, sectors_per_cluster,
 *      major_ver, minor_ver, serial_number (8B), CRC-32C checksum at 0x1FC,
 *      and 16-bit FSRS header checksum helper at 0x16.
 *   2. ReFS v1/v3 Superblock header (80 bytes): signature "SUPB" (v3; v1
 *      permits zero or "SUPB"), version, block_number (lo/hi),
 *      sequence_number (lo/hi), guid (16B), primary/secondary checkpoint
 *      block pointers (lo/hi), self_descriptor_offset,
 *      self_descriptor_length, page_size, checksum_type, checksum (lo/hi).
 *   3. ReFS Checkpoint header (64 bytes): signature "CHKP", major/minor
 *      version, self_descriptor_offset/length, sequence_number (lo/hi),
 *      virtual_clock (lo/hi), block_numbers array count, table references
 *      (root, allocator, object), and bounds-checked block number table
 *      read/write helpers.
 *   4. ReFS v3 Metablock / metadata page descriptor (48 bytes): signature,
 *      flags, virtual_clock (lo/hi), tree_id (lo/hi), page_number (lo/hi),
 *      checksum_type (NONE/CRC32C/CRC64-ECMA), checksum_offset, checksum
 *      (lo/hi), plus page stamp and validate helpers.
 *   5. CRC-64/ECMA-182 (non-reflected, poly 0x42F0E1EBA9EA3693) and
 *      CRC-32C/Castagnoli (reflected, poly 0x82F63B78) helpers using pure
 *      shift-XOR table generation (no __multi3).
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

typedef uint8_t  u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
typedef int32_t  i32;

#define REFS_MODULE_VERSION         0x00010000u

/* ---- Status / error codes ---- */

#define REFS_OK                     0
#define REFS_ERR_NULL               (-1)
#define REFS_ERR_SIZE               (-2)
#define REFS_ERR_MAGIC              (-3)
#define REFS_ERR_VERSION            (-4)
#define REFS_ERR_CSUM               (-5)
#define REFS_ERR_CSUM_TYPE          (-6)
#define REFS_ERR_BOUNDS             (-7)
#define REFS_ERR_PARAM              (-8)
#define REFS_ERR_INDEX              (-9)
#define REFS_ERR_GEOMETRY           (-10)

/* ---- On-disk structure sizes & offsets ---- */

#define REFS_VBR_SIZE               512u
#define REFS_VBR_JMP_OFF            0x00u
#define REFS_VBR_OEM_OFF            0x03u
#define REFS_VBR_OEM_LEN            8u
#define REFS_VBR_FSRS_OFF           0x10u
#define REFS_VBR_NUM_BYTES_OFF      0x14u
#define REFS_VBR_FSRS_CSUM_OFF      0x16u
#define REFS_VBR_NUM_SECTORS_OFF    0x18u
#define REFS_VBR_BPS_OFF            0x20u
#define REFS_VBR_SPC_OFF            0x24u
#define REFS_VBR_MAJOR_VER_OFF      0x28u
#define REFS_VBR_MINOR_VER_OFF      0x29u
#define REFS_VBR_SERIAL_OFF         0x30u
#define REFS_VBR_CHECKSUM_OFF       0x1FCu

#define REFS_SUPER_SIZE             80u
#define REFS_SUPER_SIG_OFF          0x00u
#define REFS_SUPER_VER_OFF          0x04u
#define REFS_SUPER_BLOCK_NO_OFF     0x08u
#define REFS_SUPER_SEQ_NO_OFF       0x10u
#define REFS_SUPER_GUID_OFF         0x18u
#define REFS_SUPER_GUID_LEN         16u
#define REFS_SUPER_PRIM_CHKP_OFF    0x28u
#define REFS_SUPER_SEC_CHKP_OFF     0x30u
#define REFS_SUPER_SELF_OFF_OFF     0x38u
#define REFS_SUPER_SELF_LEN_OFF     0x3Cu
#define REFS_SUPER_PAGE_SIZE_OFF    0x40u
#define REFS_SUPER_CSUM_TYPE_OFF    0x44u
#define REFS_SUPER_CSUM_OFF         0x48u

#define REFS_CHKP_SIZE              64u
#define REFS_CHKP_SIG_OFF           0x00u
#define REFS_CHKP_MAJOR_OFF         0x04u
#define REFS_CHKP_MINOR_OFF         0x06u
#define REFS_CHKP_SELF_OFF_OFF      0x08u
#define REFS_CHKP_SELF_LEN_OFF      0x0Cu
#define REFS_CHKP_SEQ_NO_OFF        0x10u
#define REFS_CHKP_VCLOCK_OFF        0x18u
#define REFS_CHKP_BLK_COUNT_OFF     0x20u
#define REFS_CHKP_TBL_COUNT_OFF     0x24u
#define REFS_CHKP_ROOT_TBL_OFF      0x28u
#define REFS_CHKP_ALLOC_TBL_OFF     0x30u
#define REFS_CHKP_OBJ_TBL_OFF       0x38u

#define REFS_META_HDR_SIZE          48u
#define REFS_META_SIG_OFF           0x00u
#define REFS_META_FLAGS_OFF         0x04u
#define REFS_META_VCLOCK_OFF        0x08u
#define REFS_META_TREE_ID_OFF       0x10u
#define REFS_META_PAGE_NO_OFF       0x18u
#define REFS_META_CSUM_TYPE_OFF     0x20u
#define REFS_META_CSUM_OFF_OFF      0x24u
#define REFS_META_CSUM_OFF          0x28u

/* ---- Signatures (little-endian) ---- */

#define REFS_SIG_FSRS               0x53525346u /* "FSRS" */
#define REFS_SIG_SUPB               0x42505553u /* "SUPB" */
#define REFS_SIG_CHKP               0x504B4843u /* "CHKP" */
#define REFS_SIG_MSB_PLUS           0x2B42534Du /* "MSB+" */
#define REFS_SIG_NODE               0x45444F4Eu /* "NODE" */
#define REFS_SIG_TREE               0x45455254u /* "TREE" */

/* ---- Checksum types ---- */

#define REFS_CSUM_NONE              0u
#define REFS_CSUM_CRC32C            1u
#define REFS_CSUM_CRC64_ECMA        2u

/* ---- Limits ---- */

#define REFS_SCRATCH_SIZE           16384u
#define REFS_MAX_CHKP_BLOCKS        128u
#define REFS_DEFAULT_BPS            512u
#define REFS_DEFAULT_SPC            8u
#define REFS_DEFAULT_PAGE_SIZE      4096u

/* ---- Static state (avoids wasm32 stack pressure and malloc imports) ---- */

static u8  g_scratch[REFS_SCRATCH_SIZE];
static u32 g_crc32c_table[256];
static u32 g_crc64_hi[256];
static u32 g_crc64_lo[256];
static u32 g_crc_ready = 0u;

static u32 g_last_crc64_lo = 0u;
static u32 g_last_crc64_hi = 0u;
static u32 g_last_val_lo   = 0u;
static u32 g_last_val_hi   = 0u;

/* Decoded VBR cache (flat fields, no struct copy) */
typedef struct {
    u8  jmp[3];
    u8  oem_id[8];
    u32 fsrs_sig;
    u32 num_bytes;
    u32 fsrs_checksum;
    u32 num_sectors_lo;
    u32 num_sectors_hi;
    u32 bytes_per_sector;
    u32 sectors_per_cluster;
    u32 major_ver;
    u32 minor_ver;
    u32 serial_lo;
    u32 serial_hi;
    u32 checksum;
} refs_vbr_t;

typedef struct {
    u32 signature;
    u32 version;
    u32 block_no_lo;
    u32 block_no_hi;
    u32 seq_no_lo;
    u32 seq_no_hi;
    u8  guid[16];
    u32 prim_chkp_lo;
    u32 prim_chkp_hi;
    u32 sec_chkp_lo;
    u32 sec_chkp_hi;
    u32 self_off;
    u32 self_len;
    u32 page_size;
    u32 checksum_type;
    u32 checksum_lo;
    u32 checksum_hi;
} refs_super_t;

typedef struct {
    u32 signature;
    u32 major_ver;
    u32 minor_ver;
    u32 self_off;
    u32 self_len;
    u32 seq_no_lo;
    u32 seq_no_hi;
    u32 vclock_lo;
    u32 vclock_hi;
    u32 block_count;
    u32 table_count;
    u32 root_tbl_lo;
    u32 root_tbl_hi;
    u32 alloc_tbl_lo;
    u32 alloc_tbl_hi;
    u32 obj_tbl_lo;
    u32 obj_tbl_hi;
} refs_chkp_t;

typedef struct {
    u32 signature;
    u32 flags;
    u32 vclock_lo;
    u32 vclock_hi;
    u32 tree_id_lo;
    u32 tree_id_hi;
    u32 page_no_lo;
    u32 page_no_hi;
    u32 checksum_type;
    u32 checksum_offset;
    u32 checksum_lo;
    u32 checksum_hi;
} refs_meta_hdr_t;

static refs_vbr_t      g_vbr;
static refs_super_t    g_super;
static refs_chkp_t     g_chkp;
static refs_meta_hdr_t g_meta;

/* ---- Volatile byte helpers (prevent libc memcpy/memset/memcmp) ---- */

INTERNAL void refs_mem_zero(u8 *dst, u32 len) {
    volatile u8 *p = (volatile u8 *)dst;
    for (u32 i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void refs_mem_copy(u8 *dst, const u8 *src, u32 len) {
    volatile u8 *d = (volatile u8 *)dst;
    for (u32 i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL u32 refs_mem_eq(const u8 *a, const u8 *b, u32 len) {
    for (u32 i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

/* ---- Little-endian load/store helpers ---- */

INTERNAL u16 rd_le16(const u8 *p) {
    return (u16)((u16)p[0] | ((u16)p[1] << 8));
}

INTERNAL void wr_le16(u8 *p, u16 v) {
    p[0] = (u8)(v & 0xFFu);
    p[1] = (u8)((v >> 8) & 0xFFu);
}

INTERNAL u32 rd_le32(const u8 *p) {
    return (u32)p[0]
        | ((u32)p[1] << 8)
        | ((u32)p[2] << 16)
        | ((u32)p[3] << 24);
}

INTERNAL void wr_le32(u8 *p, u32 v) {
    p[0] = (u8)(v & 0xFFu);
    p[1] = (u8)((v >> 8) & 0xFFu);
    p[2] = (u8)((v >> 16) & 0xFFu);
    p[3] = (u8)((v >> 24) & 0xFFu);
}

INTERNAL u32 is_pow2(u32 v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- CRC initialization (pure 32-bit shift/XOR, no __multi3) ---- */

INTERNAL void refs_crc_init(void) {
    if (g_crc_ready != 0u) {
        return;
    }

    /* CRC-32C (Castagnoli) reflected polynomial 0x82F63B78 */
    for (u32 i = 0u; i < 256u; i++) {
        u32 c = i;
        for (u32 b = 0u; b < 8u; b++) {
            if ((c & 1u) != 0u) {
                c = (c >> 1) ^ 0x82F63B78u;
            } else {
                c = (c >> 1);
            }
        }
        g_crc32c_table[i] = c;
    }

    /* CRC-64/ECMA-182 normal polynomial 0x42F0E1EBA9EA3693 */
    for (u32 i = 0u; i < 256u; i++) {
        u32 hi = i << 24;
        u32 lo = 0u;
        for (u32 b = 0u; b < 8u; b++) {
            u32 msb = hi & 0x80000000u;
            hi = (hi << 1) | (lo >> 31);
            lo = (lo << 1);
            if (msb != 0u) {
                hi ^= 0x42F0E1EBu;
                lo ^= 0xA9EA3693u;
            }
        }
        g_crc64_hi[i] = hi;
        g_crc64_lo[i] = lo;
    }

    g_crc_ready = 1u;
}

INTERNAL u32 refs_crc32c_update(u32 crc, const u8 *buf, u32 len) {
    refs_crc_init();
    for (u32 i = 0u; i < len; i++) {
        u32 idx = (crc ^ (u32)buf[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

INTERNAL void refs_crc64_update(u32 *hi_io, u32 *lo_io, const u8 *buf, u32 len) {
    u32 hi = *hi_io;
    u32 lo = *lo_io;
    refs_crc_init();
    for (u32 i = 0u; i < len; i++) {
        u32 idx = ((hi >> 24) ^ (u32)buf[i]) & 0xFFu;
        u32 next_hi = (hi << 8) | (lo >> 24);
        u32 next_lo = (lo << 8);
        hi = next_hi ^ g_crc64_hi[idx];
        lo = next_lo ^ g_crc64_lo[idx];
    }
    *hi_io = hi;
    *lo_io = lo;
}

/* ReFS FSRS 16-bit checksum over the VBR (excluding 0x16..0x17) */
INTERNAL u16 refs_fsrs_checksum16(const u8 *buf, u32 len) {
    u16 sum = 0u;
    for (u32 i = 0u; i < len; i++) {
        if (i == REFS_VBR_FSRS_CSUM_OFF || i == (REFS_VBR_FSRS_CSUM_OFF + 1u)) {
            continue;
        }
        sum = (u16)(((u16)(sum >> 1) | (u16)(sum << 15)) + (u16)buf[i]);
    }
    return sum;
}

/* ---- Signature validation ---- */

INTERNAL u32 refs_is_known_meta_sig(u32 sig) {
    return (sig == REFS_SIG_MSB_PLUS)
        || (sig == REFS_SIG_CHKP)
        || (sig == REFS_SIG_SUPB)
        || (sig == REFS_SIG_NODE)
        || (sig == REFS_SIG_TREE);
}

/* ---- Exported utilities & scratch buffer ---- */

WASM_EXPORT u32 refs_module_version(void) {
    return REFS_MODULE_VERSION;
}

WASM_EXPORT u32 refs_scratch_ptr(void) {
    return (u32)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT u32 refs_scratch_size(void) {
    return REFS_SCRATCH_SIZE;
}

WASM_EXPORT u32 refs_last_hi(void) {
    return g_last_val_hi;
}

WASM_EXPORT u32 refs_last_lo(void) {
    return g_last_val_lo;
}

/* ---- Exported CRC helpers ---- */

WASM_EXPORT u32 refs_crc32c(const u8 *buf, u32 len) {
    if (buf == NULL) {
        return 0u;
    }
    return refs_crc32c_update(0xFFFFFFFFu, buf, len) ^ 0xFFFFFFFFu;
}

WASM_EXPORT u32 refs_crc64_ecma_lo(const u8 *buf, u32 len) {
    u32 hi = 0u;
    u32 lo = 0u;
    if (buf == NULL) {
        g_last_crc64_hi = 0u;
        g_last_crc64_lo = 0u;
        return 0u;
    }
    refs_crc64_update(&hi, &lo, buf, len);
    g_last_crc64_hi = hi;
    g_last_crc64_lo = lo;
    return lo;
}

WASM_EXPORT u32 refs_crc64_ecma_hi(void) {
    return g_last_crc64_hi;
}

WASM_EXPORT u32 refs_crc64_ecma_step_lo(u32 init_hi, u32 init_lo, const u8 *buf, u32 len) {
    u32 hi = init_hi;
    u32 lo = init_lo;
    if (buf == NULL) {
        g_last_crc64_hi = hi;
        g_last_crc64_lo = lo;
        return lo;
    }
    refs_crc64_update(&hi, &lo, buf, len);
    g_last_crc64_hi = hi;
    g_last_crc64_lo = lo;
    return lo;
}

/* Compute CRC over a buffer while treating a byte range [zero_off, zero_off+zero_len) as zero */
INTERNAL u32 refs_crc32c_with_hole(const u8 *buf, u32 len, u32 hole_off, u32 hole_len) {
    u32 crc = 0xFFFFFFFFu;
    u8 zeros[8];
    refs_mem_zero(zeros, 8u);
    if (hole_off > len || hole_len > (len - hole_off) || hole_len > 8u) {
        return 0u;
    }
    if (hole_off > 0u) {
        crc = refs_crc32c_update(crc, buf, hole_off);
    }
    crc = refs_crc32c_update(crc, zeros, hole_len);
    u32 tail_off = hole_off + hole_len;
    if (tail_off < len) {
        crc = refs_crc32c_update(crc, buf + tail_off, len - tail_off);
    }
    return crc ^ 0xFFFFFFFFu;
}

INTERNAL void refs_crc64_with_hole(const u8 *buf, u32 len, u32 hole_off, u32 hole_len, u32 *out_hi, u32 *out_lo) {
    u32 hi = 0u;
    u32 lo = 0u;
    u8 zeros[8];
    refs_mem_zero(zeros, 8u);
    if (hole_off > len || hole_len > (len - hole_off) || hole_len > 8u) {
        *out_hi = 0u;
        *out_lo = 0u;
        return;
    }
    if (hole_off > 0u) {
        refs_crc64_update(&hi, &lo, buf, hole_off);
    }
    refs_crc64_update(&hi, &lo, zeros, hole_len);
    u32 tail_off = hole_off + hole_len;
    if (tail_off < len) {
        refs_crc64_update(&hi, &lo, buf + tail_off, len - tail_off);
    }
    *out_hi = hi;
    *out_lo = lo;
}

/* ---- VBR (512 bytes) codec ---- */

WASM_EXPORT i32 refs_vbr_reset(void) {
    refs_mem_zero((u8 *)&g_vbr, (u32)sizeof(g_vbr));
    g_vbr.jmp[0] = 0xEBu;
    g_vbr.jmp[1] = 0x52u;
    g_vbr.jmp[2] = 0x90u;
    g_vbr.oem_id[0] = (u8)'R';
    g_vbr.oem_id[1] = (u8)'e';
    g_vbr.oem_id[2] = (u8)'F';
    g_vbr.oem_id[3] = (u8)'S';
    g_vbr.fsrs_sig = REFS_SIG_FSRS;
    g_vbr.num_bytes = REFS_VBR_SIZE;
    g_vbr.bytes_per_sector = REFS_DEFAULT_BPS;
    g_vbr.sectors_per_cluster = REFS_DEFAULT_SPC;
    g_vbr.major_ver = 3u;
    g_vbr.minor_ver = 4u;
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_set_geometry(u32 num_sectors_lo, u32 num_sectors_hi, u32 bytes_per_sector, u32 sectors_per_cluster) {
    if (!is_pow2(bytes_per_sector) || bytes_per_sector < 512u || bytes_per_sector > 4096u) {
        return REFS_ERR_GEOMETRY;
    }
    if (!is_pow2(sectors_per_cluster) || sectors_per_cluster > 128u) {
        return REFS_ERR_GEOMETRY;
    }
    g_vbr.num_sectors_lo = num_sectors_lo;
    g_vbr.num_sectors_hi = num_sectors_hi;
    g_vbr.bytes_per_sector = bytes_per_sector;
    g_vbr.sectors_per_cluster = sectors_per_cluster;
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_set_version(u32 major_ver, u32 minor_ver) {
    if (major_ver != 1u && major_ver != 3u) {
        return REFS_ERR_VERSION;
    }
    if (minor_ver > 255u) {
        return REFS_ERR_PARAM;
    }
    g_vbr.major_ver = major_ver;
    g_vbr.minor_ver = minor_ver;
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_set_serial(u32 serial_lo, u32 serial_hi) {
    g_vbr.serial_lo = serial_lo;
    g_vbr.serial_hi = serial_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_set_num_bytes(u32 num_bytes) {
    if (num_bytes < REFS_VBR_SIZE || num_bytes > 65535u) {
        return REFS_ERR_SIZE;
    }
    g_vbr.num_bytes = num_bytes;
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_encode(u8 *out, u32 out_len) {
    if (out == NULL) {
        return REFS_ERR_NULL;
    }
    if (out_len < REFS_VBR_SIZE) {
        return REFS_ERR_SIZE;
    }
    refs_mem_zero(out, REFS_VBR_SIZE);
    refs_mem_copy(out + REFS_VBR_JMP_OFF, g_vbr.jmp, 3u);
    refs_mem_copy(out + REFS_VBR_OEM_OFF, g_vbr.oem_id, REFS_VBR_OEM_LEN);
    wr_le32(out + REFS_VBR_FSRS_OFF, REFS_SIG_FSRS);
    wr_le16(out + REFS_VBR_NUM_BYTES_OFF, (u16)(g_vbr.num_bytes & 0xFFFFu));
    wr_le32(out + REFS_VBR_NUM_SECTORS_OFF, g_vbr.num_sectors_lo);
    wr_le32(out + REFS_VBR_NUM_SECTORS_OFF + 4u, g_vbr.num_sectors_hi);
    wr_le32(out + REFS_VBR_BPS_OFF, g_vbr.bytes_per_sector);
    wr_le32(out + REFS_VBR_SPC_OFF, g_vbr.sectors_per_cluster);
    out[REFS_VBR_MAJOR_VER_OFF] = (u8)(g_vbr.major_ver & 0xFFu);
    out[REFS_VBR_MINOR_VER_OFF] = (u8)(g_vbr.minor_ver & 0xFFu);
    wr_le32(out + REFS_VBR_SERIAL_OFF, g_vbr.serial_lo);
    wr_le32(out + REFS_VBR_SERIAL_OFF + 4u, g_vbr.serial_hi);

    u16 fsrs_csum = refs_fsrs_checksum16(out, REFS_VBR_SIZE);
    wr_le16(out + REFS_VBR_FSRS_CSUM_OFF, fsrs_csum);
    g_vbr.fsrs_checksum = (u32)fsrs_csum;

    u32 csum = refs_crc32c_update(0xFFFFFFFFu, out, REFS_VBR_CHECKSUM_OFF) ^ 0xFFFFFFFFu;
    wr_le32(out + REFS_VBR_CHECKSUM_OFF, csum);
    g_vbr.checksum = csum;
    return REFS_OK;
}

WASM_EXPORT u32 refs_vbr_compute_checksum(const u8 *buf, u32 len) {
    if (buf == NULL || len < REFS_VBR_SIZE) {
        return 0u;
    }
    return refs_crc32c_update(0xFFFFFFFFu, buf, REFS_VBR_CHECKSUM_OFF) ^ 0xFFFFFFFFu;
}

WASM_EXPORT i32 refs_vbr_validate(const u8 *buf, u32 len) {
    static const u8 expected_oem[8] = { 'R', 'e', 'F', 'S', 0, 0, 0, 0 };
    if (buf == NULL) {
        return REFS_ERR_NULL;
    }
    if (len < REFS_VBR_SIZE) {
        return REFS_ERR_SIZE;
    }
    if (!refs_mem_eq(buf + REFS_VBR_OEM_OFF, expected_oem, REFS_VBR_OEM_LEN)) {
        return REFS_ERR_MAGIC;
    }
    if (rd_le32(buf + REFS_VBR_FSRS_OFF) != REFS_SIG_FSRS) {
        return REFS_ERR_MAGIC;
    }
    u32 bps = rd_le32(buf + REFS_VBR_BPS_OFF);
    u32 spc = rd_le32(buf + REFS_VBR_SPC_OFF);
    if (!is_pow2(bps) || bps < 512u || bps > 4096u) {
        return REFS_ERR_GEOMETRY;
    }
    if (!is_pow2(spc) || spc > 128u) {
        return REFS_ERR_GEOMETRY;
    }
    u32 major = (u32)buf[REFS_VBR_MAJOR_VER_OFF];
    if (major != 1u && major != 3u) {
        return REFS_ERR_VERSION;
    }
    u32 stored = rd_le32(buf + REFS_VBR_CHECKSUM_OFF);
    u32 calc = refs_crc32c_update(0xFFFFFFFFu, buf, REFS_VBR_CHECKSUM_OFF) ^ 0xFFFFFFFFu;
    if (stored != calc) {
        return REFS_ERR_CSUM;
    }
    return REFS_OK;
}

WASM_EXPORT i32 refs_vbr_decode(const u8 *buf, u32 len) {
    i32 rc = refs_vbr_validate(buf, len);
    if (rc != REFS_OK) {
        return rc;
    }
    refs_mem_copy(g_vbr.jmp, buf + REFS_VBR_JMP_OFF, 3u);
    refs_mem_copy(g_vbr.oem_id, buf + REFS_VBR_OEM_OFF, REFS_VBR_OEM_LEN);
    g_vbr.fsrs_sig = rd_le32(buf + REFS_VBR_FSRS_OFF);
    g_vbr.num_bytes = (u32)rd_le16(buf + REFS_VBR_NUM_BYTES_OFF);
    g_vbr.fsrs_checksum = (u32)rd_le16(buf + REFS_VBR_FSRS_CSUM_OFF);
    g_vbr.num_sectors_lo = rd_le32(buf + REFS_VBR_NUM_SECTORS_OFF);
    g_vbr.num_sectors_hi = rd_le32(buf + REFS_VBR_NUM_SECTORS_OFF + 4u);
    g_vbr.bytes_per_sector = rd_le32(buf + REFS_VBR_BPS_OFF);
    g_vbr.sectors_per_cluster = rd_le32(buf + REFS_VBR_SPC_OFF);
    g_vbr.major_ver = (u32)buf[REFS_VBR_MAJOR_VER_OFF];
    g_vbr.minor_ver = (u32)buf[REFS_VBR_MINOR_VER_OFF];
    g_vbr.serial_lo = rd_le32(buf + REFS_VBR_SERIAL_OFF);
    g_vbr.serial_hi = rd_le32(buf + REFS_VBR_SERIAL_OFF + 4u);
    g_vbr.checksum = rd_le32(buf + REFS_VBR_CHECKSUM_OFF);
    return REFS_OK;
}

WASM_EXPORT u32 refs_vbr_get_field(u32 field_id) {
    switch (field_id) {
        case 0u:  return g_vbr.fsrs_sig;
        case 1u:  return g_vbr.num_bytes;
        case 2u:  return g_vbr.fsrs_checksum;
        case 3u:  return g_vbr.num_sectors_lo;
        case 4u:  return g_vbr.num_sectors_hi;
        case 5u:  return g_vbr.bytes_per_sector;
        case 6u:  return g_vbr.sectors_per_cluster;
        case 7u:  return g_vbr.major_ver;
        case 8u:  return g_vbr.minor_ver;
        case 9u:  return g_vbr.serial_lo;
        case 10u: return g_vbr.serial_hi;
        case 11u: return g_vbr.checksum;
        default:  return 0u;
    }
}

/* ---- Superblock (v1/v3, 80 bytes) codec ---- */

WASM_EXPORT i32 refs_super_reset(u32 version) {
    if (version != 1u && version != 3u) {
        return REFS_ERR_VERSION;
    }
    refs_mem_zero((u8 *)&g_super, (u32)sizeof(g_super));
    g_super.signature = REFS_SIG_SUPB;
    g_super.version = version;
    g_super.self_off = 0u;
    g_super.self_len = REFS_SUPER_SIZE;
    g_super.page_size = REFS_DEFAULT_PAGE_SIZE;
    g_super.checksum_type = (version == 3u) ? REFS_CSUM_CRC64_ECMA : REFS_CSUM_CRC32C;
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_set_block_seq(u32 blk_lo, u32 blk_hi, u32 seq_lo, u32 seq_hi) {
    g_super.block_no_lo = blk_lo;
    g_super.block_no_hi = blk_hi;
    g_super.seq_no_lo = seq_lo;
    g_super.seq_no_hi = seq_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_set_guid(const u8 *guid, u32 guid_len) {
    if (guid == NULL) {
        return REFS_ERR_NULL;
    }
    if (guid_len < REFS_SUPER_GUID_LEN) {
        return REFS_ERR_SIZE;
    }
    refs_mem_copy(g_super.guid, guid, REFS_SUPER_GUID_LEN);
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_set_checkpoints(u32 prim_lo, u32 prim_hi, u32 sec_lo, u32 sec_hi) {
    g_super.prim_chkp_lo = prim_lo;
    g_super.prim_chkp_hi = prim_hi;
    g_super.sec_chkp_lo = sec_lo;
    g_super.sec_chkp_hi = sec_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_set_self_desc(u32 self_off, u32 self_len, u32 page_size, u32 csum_type) {
    if (self_len < REFS_SUPER_SIZE) {
        return REFS_ERR_SIZE;
    }
    if (!is_pow2(page_size) || page_size < 4096u || page_size > 65536u) {
        return REFS_ERR_GEOMETRY;
    }
    if (csum_type > REFS_CSUM_CRC64_ECMA) {
        return REFS_ERR_CSUM_TYPE;
    }
    g_super.self_off = self_off;
    g_super.self_len = self_len;
    g_super.page_size = page_size;
    g_super.checksum_type = csum_type;
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_encode(u8 *out, u32 out_len) {
    if (out == NULL) {
        return REFS_ERR_NULL;
    }
    if (out_len < REFS_SUPER_SIZE) {
        return REFS_ERR_SIZE;
    }
    refs_mem_zero(out, REFS_SUPER_SIZE);
    wr_le32(out + REFS_SUPER_SIG_OFF, (g_super.version == 3u) ? REFS_SIG_SUPB : g_super.signature);
    wr_le32(out + REFS_SUPER_VER_OFF, g_super.version);
    wr_le32(out + REFS_SUPER_BLOCK_NO_OFF, g_super.block_no_lo);
    wr_le32(out + REFS_SUPER_BLOCK_NO_OFF + 4u, g_super.block_no_hi);
    wr_le32(out + REFS_SUPER_SEQ_NO_OFF, g_super.seq_no_lo);
    wr_le32(out + REFS_SUPER_SEQ_NO_OFF + 4u, g_super.seq_no_hi);
    refs_mem_copy(out + REFS_SUPER_GUID_OFF, g_super.guid, REFS_SUPER_GUID_LEN);
    wr_le32(out + REFS_SUPER_PRIM_CHKP_OFF, g_super.prim_chkp_lo);
    wr_le32(out + REFS_SUPER_PRIM_CHKP_OFF + 4u, g_super.prim_chkp_hi);
    wr_le32(out + REFS_SUPER_SEC_CHKP_OFF, g_super.sec_chkp_lo);
    wr_le32(out + REFS_SUPER_SEC_CHKP_OFF + 4u, g_super.sec_chkp_hi);
    wr_le32(out + REFS_SUPER_SELF_OFF_OFF, g_super.self_off);
    wr_le32(out + REFS_SUPER_SELF_LEN_OFF, g_super.self_len);
    wr_le32(out + REFS_SUPER_PAGE_SIZE_OFF, g_super.page_size);
    wr_le32(out + REFS_SUPER_CSUM_TYPE_OFF, g_super.checksum_type);

    u32 c_hi = 0u;
    u32 c_lo = 0u;
    if (g_super.checksum_type == REFS_CSUM_CRC32C) {
        c_lo = refs_crc32c_with_hole(out, REFS_SUPER_SIZE, REFS_SUPER_CSUM_OFF, 8u);
    } else if (g_super.checksum_type == REFS_CSUM_CRC64_ECMA) {
        refs_crc64_with_hole(out, REFS_SUPER_SIZE, REFS_SUPER_CSUM_OFF, 8u, &c_hi, &c_lo);
    }
    wr_le32(out + REFS_SUPER_CSUM_OFF, c_lo);
    wr_le32(out + REFS_SUPER_CSUM_OFF + 4u, c_hi);
    g_super.checksum_lo = c_lo;
    g_super.checksum_hi = c_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_validate(const u8 *buf, u32 len) {
    if (buf == NULL) {
        return REFS_ERR_NULL;
    }
    if (len < REFS_SUPER_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 sig = rd_le32(buf + REFS_SUPER_SIG_OFF);
    u32 ver = rd_le32(buf + REFS_SUPER_VER_OFF);
    if (ver != 1u && ver != 3u) {
        return REFS_ERR_VERSION;
    }
    if (ver == 3u && sig != REFS_SIG_SUPB) {
        return REFS_ERR_MAGIC;
    }
    if (ver == 1u && sig != REFS_SIG_SUPB && sig != 0u) {
        return REFS_ERR_MAGIC;
    }
    u32 self_len = rd_le32(buf + REFS_SUPER_SELF_LEN_OFF);
    if (self_len < REFS_SUPER_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 page_size = rd_le32(buf + REFS_SUPER_PAGE_SIZE_OFF);
    if (!is_pow2(page_size) || page_size < 4096u || page_size > 65536u) {
        return REFS_ERR_GEOMETRY;
    }
    u32 ctype = rd_le32(buf + REFS_SUPER_CSUM_TYPE_OFF);
    if (ctype > REFS_CSUM_CRC64_ECMA) {
        return REFS_ERR_CSUM_TYPE;
    }
    u32 stored_lo = rd_le32(buf + REFS_SUPER_CSUM_OFF);
    u32 stored_hi = rd_le32(buf + REFS_SUPER_CSUM_OFF + 4u);
    if (ctype == REFS_CSUM_CRC32C) {
        u32 calc_lo = refs_crc32c_with_hole(buf, REFS_SUPER_SIZE, REFS_SUPER_CSUM_OFF, 8u);
        if (stored_lo != calc_lo || stored_hi != 0u) {
            return REFS_ERR_CSUM;
        }
    } else if (ctype == REFS_CSUM_CRC64_ECMA) {
        u32 calc_hi = 0u;
        u32 calc_lo = 0u;
        refs_crc64_with_hole(buf, REFS_SUPER_SIZE, REFS_SUPER_CSUM_OFF, 8u, &calc_hi, &calc_lo);
        if (stored_lo != calc_lo || stored_hi != calc_hi) {
            return REFS_ERR_CSUM;
        }
    }
    return REFS_OK;
}

WASM_EXPORT i32 refs_super_decode(const u8 *buf, u32 len) {
    i32 rc = refs_super_validate(buf, len);
    if (rc != REFS_OK) {
        return rc;
    }
    g_super.signature = rd_le32(buf + REFS_SUPER_SIG_OFF);
    g_super.version = rd_le32(buf + REFS_SUPER_VER_OFF);
    g_super.block_no_lo = rd_le32(buf + REFS_SUPER_BLOCK_NO_OFF);
    g_super.block_no_hi = rd_le32(buf + REFS_SUPER_BLOCK_NO_OFF + 4u);
    g_super.seq_no_lo = rd_le32(buf + REFS_SUPER_SEQ_NO_OFF);
    g_super.seq_no_hi = rd_le32(buf + REFS_SUPER_SEQ_NO_OFF + 4u);
    refs_mem_copy(g_super.guid, buf + REFS_SUPER_GUID_OFF, REFS_SUPER_GUID_LEN);
    g_super.prim_chkp_lo = rd_le32(buf + REFS_SUPER_PRIM_CHKP_OFF);
    g_super.prim_chkp_hi = rd_le32(buf + REFS_SUPER_PRIM_CHKP_OFF + 4u);
    g_super.sec_chkp_lo = rd_le32(buf + REFS_SUPER_SEC_CHKP_OFF);
    g_super.sec_chkp_hi = rd_le32(buf + REFS_SUPER_SEC_CHKP_OFF + 4u);
    g_super.self_off = rd_le32(buf + REFS_SUPER_SELF_OFF_OFF);
    g_super.self_len = rd_le32(buf + REFS_SUPER_SELF_LEN_OFF);
    g_super.page_size = rd_le32(buf + REFS_SUPER_PAGE_SIZE_OFF);
    g_super.checksum_type = rd_le32(buf + REFS_SUPER_CSUM_TYPE_OFF);
    g_super.checksum_lo = rd_le32(buf + REFS_SUPER_CSUM_OFF);
    g_super.checksum_hi = rd_le32(buf + REFS_SUPER_CSUM_OFF + 4u);
    return REFS_OK;
}

WASM_EXPORT u32 refs_super_get_field(u32 field_id) {
    switch (field_id) {
        case 0u:  return g_super.signature;
        case 1u:  return g_super.version;
        case 2u:  return g_super.block_no_lo;
        case 3u:  return g_super.block_no_hi;
        case 4u:  return g_super.seq_no_lo;
        case 5u:  return g_super.seq_no_hi;
        case 6u:  return g_super.prim_chkp_lo;
        case 7u:  return g_super.prim_chkp_hi;
        case 8u:  return g_super.sec_chkp_lo;
        case 9u:  return g_super.sec_chkp_hi;
        case 10u: return g_super.self_off;
        case 11u: return g_super.self_len;
        case 12u: return g_super.page_size;
        case 13u: return g_super.checksum_type;
        case 14u: return g_super.checksum_lo;
        case 15u: return g_super.checksum_hi;
        default:  return 0u;
    }
}

WASM_EXPORT i32 refs_super_get_guid(u8 *out, u32 out_len) {
    if (out == NULL) {
        return REFS_ERR_NULL;
    }
    if (out_len < REFS_SUPER_GUID_LEN) {
        return REFS_ERR_SIZE;
    }
    refs_mem_copy(out, g_super.guid, REFS_SUPER_GUID_LEN);
    return REFS_OK;
}

/* ---- Checkpoint header (64 bytes + optional block_numbers array) ---- */

WASM_EXPORT i32 refs_chkp_reset(u32 major_ver, u32 minor_ver) {
    if (major_ver != 1u && major_ver != 3u) {
        return REFS_ERR_VERSION;
    }
    refs_mem_zero((u8 *)&g_chkp, (u32)sizeof(g_chkp));
    g_chkp.signature = REFS_SIG_CHKP;
    g_chkp.major_ver = major_ver;
    g_chkp.minor_ver = minor_ver;
    g_chkp.self_off = 0u;
    g_chkp.self_len = REFS_CHKP_SIZE;
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_set_seq_clock(u32 seq_lo, u32 seq_hi, u32 vclk_lo, u32 vclk_hi) {
    g_chkp.seq_no_lo = seq_lo;
    g_chkp.seq_no_hi = seq_hi;
    g_chkp.vclock_lo = vclk_lo;
    g_chkp.vclock_hi = vclk_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_set_tables(u32 table_count, u32 root_lo, u32 root_hi, u32 alloc_lo, u32 alloc_hi, u32 obj_lo, u32 obj_hi) {
    g_chkp.table_count = table_count;
    g_chkp.root_tbl_lo = root_lo;
    g_chkp.root_tbl_hi = root_hi;
    g_chkp.alloc_tbl_lo = alloc_lo;
    g_chkp.alloc_tbl_hi = alloc_hi;
    g_chkp.obj_tbl_lo = obj_lo;
    g_chkp.obj_tbl_hi = obj_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_encode(u8 *out, u32 out_len, u32 block_count) {
    if (out == NULL) {
        return REFS_ERR_NULL;
    }
    if (block_count > REFS_MAX_CHKP_BLOCKS) {
        return REFS_ERR_PARAM;
    }
    u32 needed = REFS_CHKP_SIZE + (block_count * 8u);
    if (out_len < needed) {
        return REFS_ERR_SIZE;
    }
    g_chkp.block_count = block_count;
    g_chkp.self_len = needed;
    refs_mem_zero(out, needed);
    wr_le32(out + REFS_CHKP_SIG_OFF, REFS_SIG_CHKP);
    wr_le16(out + REFS_CHKP_MAJOR_OFF, (u16)(g_chkp.major_ver & 0xFFFFu));
    wr_le16(out + REFS_CHKP_MINOR_OFF, (u16)(g_chkp.minor_ver & 0xFFFFu));
    wr_le32(out + REFS_CHKP_SELF_OFF_OFF, g_chkp.self_off);
    wr_le32(out + REFS_CHKP_SELF_LEN_OFF, g_chkp.self_len);
    wr_le32(out + REFS_CHKP_SEQ_NO_OFF, g_chkp.seq_no_lo);
    wr_le32(out + REFS_CHKP_SEQ_NO_OFF + 4u, g_chkp.seq_no_hi);
    wr_le32(out + REFS_CHKP_VCLOCK_OFF, g_chkp.vclock_lo);
    wr_le32(out + REFS_CHKP_VCLOCK_OFF + 4u, g_chkp.vclock_hi);
    wr_le32(out + REFS_CHKP_BLK_COUNT_OFF, g_chkp.block_count);
    wr_le32(out + REFS_CHKP_TBL_COUNT_OFF, g_chkp.table_count);
    wr_le32(out + REFS_CHKP_ROOT_TBL_OFF, g_chkp.root_tbl_lo);
    wr_le32(out + REFS_CHKP_ROOT_TBL_OFF + 4u, g_chkp.root_tbl_hi);
    wr_le32(out + REFS_CHKP_ALLOC_TBL_OFF, g_chkp.alloc_tbl_lo);
    wr_le32(out + REFS_CHKP_ALLOC_TBL_OFF + 4u, g_chkp.alloc_tbl_hi);
    wr_le32(out + REFS_CHKP_OBJ_TBL_OFF, g_chkp.obj_tbl_lo);
    wr_le32(out + REFS_CHKP_OBJ_TBL_OFF + 4u, g_chkp.obj_tbl_hi);
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_set_block_num(u8 *buf, u32 buf_len, u32 index, u32 blk_lo, u32 blk_hi) {
    if (buf == NULL) {
        return REFS_ERR_NULL;
    }
    if (buf_len < REFS_CHKP_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 count = rd_le32(buf + REFS_CHKP_BLK_COUNT_OFF);
    if (index >= count) {
        return REFS_ERR_INDEX;
    }
    u32 off = REFS_CHKP_SIZE + (index * 8u);
    if (off + 8u > buf_len) {
        return REFS_ERR_BOUNDS;
    }
    wr_le32(buf + off, blk_lo);
    wr_le32(buf + off + 4u, blk_hi);
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_get_block_num(const u8 *buf, u32 buf_len, u32 index) {
    if (buf == NULL) {
        return REFS_ERR_NULL;
    }
    if (buf_len < REFS_CHKP_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 count = rd_le32(buf + REFS_CHKP_BLK_COUNT_OFF);
    if (index >= count) {
        return REFS_ERR_INDEX;
    }
    u32 off = REFS_CHKP_SIZE + (index * 8u);
    if (off + 8u > buf_len) {
        return REFS_ERR_BOUNDS;
    }
    g_last_val_lo = rd_le32(buf + off);
    g_last_val_hi = rd_le32(buf + off + 4u);
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_validate(const u8 *buf, u32 len) {
    if (buf == NULL) {
        return REFS_ERR_NULL;
    }
    if (len < REFS_CHKP_SIZE) {
        return REFS_ERR_SIZE;
    }
    if (rd_le32(buf + REFS_CHKP_SIG_OFF) != REFS_SIG_CHKP) {
        return REFS_ERR_MAGIC;
    }
    u32 major = (u32)rd_le16(buf + REFS_CHKP_MAJOR_OFF);
    if (major != 1u && major != 3u) {
        return REFS_ERR_VERSION;
    }
    u32 self_len = rd_le32(buf + REFS_CHKP_SELF_LEN_OFF);
    if (self_len < REFS_CHKP_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 blk_count = rd_le32(buf + REFS_CHKP_BLK_COUNT_OFF);
    if (blk_count > REFS_MAX_CHKP_BLOCKS) {
        return REFS_ERR_BOUNDS;
    }
    u32 needed = REFS_CHKP_SIZE + (blk_count * 8u);
    if (len < needed) {
        return REFS_ERR_BOUNDS;
    }
    return REFS_OK;
}

WASM_EXPORT i32 refs_chkp_decode(const u8 *buf, u32 len) {
    i32 rc = refs_chkp_validate(buf, len);
    if (rc != REFS_OK) {
        return rc;
    }
    g_chkp.signature = rd_le32(buf + REFS_CHKP_SIG_OFF);
    g_chkp.major_ver = (u32)rd_le16(buf + REFS_CHKP_MAJOR_OFF);
    g_chkp.minor_ver = (u32)rd_le16(buf + REFS_CHKP_MINOR_OFF);
    g_chkp.self_off = rd_le32(buf + REFS_CHKP_SELF_OFF_OFF);
    g_chkp.self_len = rd_le32(buf + REFS_CHKP_SELF_LEN_OFF);
    g_chkp.seq_no_lo = rd_le32(buf + REFS_CHKP_SEQ_NO_OFF);
    g_chkp.seq_no_hi = rd_le32(buf + REFS_CHKP_SEQ_NO_OFF + 4u);
    g_chkp.vclock_lo = rd_le32(buf + REFS_CHKP_VCLOCK_OFF);
    g_chkp.vclock_hi = rd_le32(buf + REFS_CHKP_VCLOCK_OFF + 4u);
    g_chkp.block_count = rd_le32(buf + REFS_CHKP_BLK_COUNT_OFF);
    g_chkp.table_count = rd_le32(buf + REFS_CHKP_TBL_COUNT_OFF);
    g_chkp.root_tbl_lo = rd_le32(buf + REFS_CHKP_ROOT_TBL_OFF);
    g_chkp.root_tbl_hi = rd_le32(buf + REFS_CHKP_ROOT_TBL_OFF + 4u);
    g_chkp.alloc_tbl_lo = rd_le32(buf + REFS_CHKP_ALLOC_TBL_OFF);
    g_chkp.alloc_tbl_hi = rd_le32(buf + REFS_CHKP_ALLOC_TBL_OFF + 4u);
    g_chkp.obj_tbl_lo = rd_le32(buf + REFS_CHKP_OBJ_TBL_OFF);
    g_chkp.obj_tbl_hi = rd_le32(buf + REFS_CHKP_OBJ_TBL_OFF + 4u);
    return REFS_OK;
}

WASM_EXPORT u32 refs_chkp_get_field(u32 field_id) {
    switch (field_id) {
        case 0u:  return g_chkp.signature;
        case 1u:  return g_chkp.major_ver;
        case 2u:  return g_chkp.minor_ver;
        case 3u:  return g_chkp.self_off;
        case 4u:  return g_chkp.self_len;
        case 5u:  return g_chkp.seq_no_lo;
        case 6u:  return g_chkp.seq_no_hi;
        case 7u:  return g_chkp.vclock_lo;
        case 8u:  return g_chkp.vclock_hi;
        case 9u:  return g_chkp.block_count;
        case 10u: return g_chkp.table_count;
        case 11u: return g_chkp.root_tbl_lo;
        case 12u: return g_chkp.root_tbl_hi;
        case 13u: return g_chkp.alloc_tbl_lo;
        case 14u: return g_chkp.alloc_tbl_hi;
        case 15u: return g_chkp.obj_tbl_lo;
        case 16u: return g_chkp.obj_tbl_hi;
        default:  return 0u;
    }
}

/* ---- Metablock / v3 48-byte metadata page header codec ---- */

WASM_EXPORT i32 refs_meta_reset(u32 signature, u32 checksum_type) {
    if (!refs_is_known_meta_sig(signature)) {
        return REFS_ERR_MAGIC;
    }
    if (checksum_type > REFS_CSUM_CRC64_ECMA) {
        return REFS_ERR_CSUM_TYPE;
    }
    refs_mem_zero((u8 *)&g_meta, (u32)sizeof(g_meta));
    g_meta.signature = signature;
    g_meta.checksum_type = checksum_type;
    g_meta.checksum_offset = REFS_META_CSUM_OFF;
    return REFS_OK;
}

WASM_EXPORT i32 refs_meta_set_fields(u32 flags, u32 vclk_lo, u32 vclk_hi, u32 tree_lo, u32 tree_hi, u32 page_lo, u32 page_hi) {
    g_meta.flags = flags;
    g_meta.vclock_lo = vclk_lo;
    g_meta.vclock_hi = vclk_hi;
    g_meta.tree_id_lo = tree_lo;
    g_meta.tree_id_hi = tree_hi;
    g_meta.page_no_lo = page_lo;
    g_meta.page_no_hi = page_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_meta_encode_page(u8 *page, u32 page_len) {
    if (page == NULL) {
        return REFS_ERR_NULL;
    }
    if (page_len < REFS_META_HDR_SIZE) {
        return REFS_ERR_SIZE;
    }
    wr_le32(page + REFS_META_SIG_OFF, g_meta.signature);
    wr_le32(page + REFS_META_FLAGS_OFF, g_meta.flags);
    wr_le32(page + REFS_META_VCLOCK_OFF, g_meta.vclock_lo);
    wr_le32(page + REFS_META_VCLOCK_OFF + 4u, g_meta.vclock_hi);
    wr_le32(page + REFS_META_TREE_ID_OFF, g_meta.tree_id_lo);
    wr_le32(page + REFS_META_TREE_ID_OFF + 4u, g_meta.tree_id_hi);
    wr_le32(page + REFS_META_PAGE_NO_OFF, g_meta.page_no_lo);
    wr_le32(page + REFS_META_PAGE_NO_OFF + 4u, g_meta.page_no_hi);
    wr_le32(page + REFS_META_CSUM_TYPE_OFF, g_meta.checksum_type);
    wr_le32(page + REFS_META_CSUM_OFF_OFF, REFS_META_CSUM_OFF);
    wr_le32(page + REFS_META_CSUM_OFF, 0u);
    wr_le32(page + REFS_META_CSUM_OFF + 4u, 0u);

    u32 c_hi = 0u;
    u32 c_lo = 0u;
    if (g_meta.checksum_type == REFS_CSUM_CRC32C) {
        c_lo = refs_crc32c_with_hole(page, page_len, REFS_META_CSUM_OFF, 8u);
    } else if (g_meta.checksum_type == REFS_CSUM_CRC64_ECMA) {
        refs_crc64_with_hole(page, page_len, REFS_META_CSUM_OFF, 8u, &c_hi, &c_lo);
    }
    wr_le32(page + REFS_META_CSUM_OFF, c_lo);
    wr_le32(page + REFS_META_CSUM_OFF + 4u, c_hi);
    g_meta.checksum_lo = c_lo;
    g_meta.checksum_hi = c_hi;
    return REFS_OK;
}

WASM_EXPORT i32 refs_meta_validate_page(const u8 *page, u32 page_len) {
    if (page == NULL) {
        return REFS_ERR_NULL;
    }
    if (page_len < REFS_META_HDR_SIZE) {
        return REFS_ERR_SIZE;
    }
    u32 sig = rd_le32(page + REFS_META_SIG_OFF);
    if (!refs_is_known_meta_sig(sig)) {
        return REFS_ERR_MAGIC;
    }
    u32 ctype = rd_le32(page + REFS_META_CSUM_TYPE_OFF);
    if (ctype > REFS_CSUM_CRC64_ECMA) {
        return REFS_ERR_CSUM_TYPE;
    }
    u32 c_off = rd_le32(page + REFS_META_CSUM_OFF_OFF);
    if (c_off != REFS_META_CSUM_OFF) {
        return REFS_ERR_BOUNDS;
    }
    u32 stored_lo = rd_le32(page + REFS_META_CSUM_OFF);
    u32 stored_hi = rd_le32(page + REFS_META_CSUM_OFF + 4u);
    if (ctype == REFS_CSUM_CRC32C) {
        u32 calc_lo = refs_crc32c_with_hole(page, page_len, REFS_META_CSUM_OFF, 8u);
        if (stored_lo != calc_lo || stored_hi != 0u) {
            return REFS_ERR_CSUM;
        }
    } else if (ctype == REFS_CSUM_CRC64_ECMA) {
        u32 calc_hi = 0u;
        u32 calc_lo = 0u;
        refs_crc64_with_hole(page, page_len, REFS_META_CSUM_OFF, 8u, &calc_hi, &calc_lo);
        if (stored_lo != calc_lo || stored_hi != calc_hi) {
            return REFS_ERR_CSUM;
        }
    }
    return REFS_OK;
}

WASM_EXPORT i32 refs_meta_decode_page(const u8 *page, u32 page_len) {
    i32 rc = refs_meta_validate_page(page, page_len);
    if (rc != REFS_OK) {
        return rc;
    }
    g_meta.signature = rd_le32(page + REFS_META_SIG_OFF);
    g_meta.flags = rd_le32(page + REFS_META_FLAGS_OFF);
    g_meta.vclock_lo = rd_le32(page + REFS_META_VCLOCK_OFF);
    g_meta.vclock_hi = rd_le32(page + REFS_META_VCLOCK_OFF + 4u);
    g_meta.tree_id_lo = rd_le32(page + REFS_META_TREE_ID_OFF);
    g_meta.tree_id_hi = rd_le32(page + REFS_META_TREE_ID_OFF + 4u);
    g_meta.page_no_lo = rd_le32(page + REFS_META_PAGE_NO_OFF);
    g_meta.page_no_hi = rd_le32(page + REFS_META_PAGE_NO_OFF + 4u);
    g_meta.checksum_type = rd_le32(page + REFS_META_CSUM_TYPE_OFF);
    g_meta.checksum_offset = rd_le32(page + REFS_META_CSUM_OFF_OFF);
    g_meta.checksum_lo = rd_le32(page + REFS_META_CSUM_OFF);
    g_meta.checksum_hi = rd_le32(page + REFS_META_CSUM_OFF + 4u);
    return REFS_OK;
}

WASM_EXPORT u32 refs_meta_get_field(u32 field_id) {
    switch (field_id) {
        case 0u:  return g_meta.signature;
        case 1u:  return g_meta.flags;
        case 2u:  return g_meta.vclock_lo;
        case 3u:  return g_meta.vclock_hi;
        case 4u:  return g_meta.tree_id_lo;
        case 5u:  return g_meta.tree_id_hi;
        case 6u:  return g_meta.page_no_lo;
        case 7u:  return g_meta.page_no_hi;
        case 8u:  return g_meta.checksum_type;
        case 9u:  return g_meta.checksum_offset;
        case 10u: return g_meta.checksum_lo;
        case 11u: return g_meta.checksum_hi;
        default:  return 0u;
    }
}
