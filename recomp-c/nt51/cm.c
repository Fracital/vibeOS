/*
 * NT 5.1 (Windows XP SP1) Configuration Manager (Cm* / Hv*) registry
 * hive, bin, cell, node, value, index, and name hash helpers.
 * Freestanding C compiled to wasm32-unknown-unknown with zero imports.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/hivedata.h:
 *       HBASE_BLOCK (4096B, "regf"), HBIN (32B, "hbin"), HCELL (signed
 *       int32 Size), HCELL_INDEX bitfields, HBLOCK_SIZE (0x1000),
 *       HSECTOR_SIZE (0x200), HBASE_NAME_ALLOC (64), HBASE_FORMAT_MEMORY (1),
 *       HSYS_MAJOR (1), HSYS_MINOR (3), HSYS_WHISTLER_BETA1 (4),
 *       HSYS_WHISTLER (5), HSANE_CELL_MAX (1024*1024).
 *   - base/ntos/config/hivesum.c:
 *       HvpHeaderCheckSum (XOR-32 over first 127 ULONGs / 508 bytes,
 *       with 0 -> 1 and 0xFFFFFFFF -> 0xFFFFFFFE adjustments).
 *   - base/ntos/inc/cmdata.h:
 *       CM_KEY_NODE ("nk" 0x6B6E, KEY_* flags),
 *       CM_KEY_VALUE ("vk" 0x6B76, CM_KEY_VALUE_SPECIAL_SIZE 0x80000000,
 *       CM_KEY_VALUE_SMALL 4, VALUE_COMP_NAME 0x0001),
 *       CM_KEY_INDEX / CM_KEY_FAST_INDEX ("lf" 0x666C, "lh" 0x686C,
 *       "li" 0x696C, "ri" 0x6972), CM_INDEX.
 *   - base/ntos/config/cmindex.c:
 *       CmpComputeHashKey (UTF-16LE base-37 uppercase hash),
 *       CmpComputeHashKeyForCompressedName (ASCII/compressed base-37 hash).
 *   - base/ntos/config/cmname.c:
 *       CmpCompressedNameSize, CmpCopyCompressedName.
 *
 * All exported 8-bit parameters use uint8_t (never signed char) to avoid
 * wasm32 signext i8 ABI mismatches. No libc, no memcpy/memset/64-bit mul.
 * All scratch buffers are static to stay well under the 64 KiB wasm stack.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (base/ntos/inc/hivedata.h) ---- */

#define NT51_HBLOCK_SIZE            0x1000U
#define NT51_HSECTOR_SIZE           0x200U
#define NT51_HSANE_CELL_MAX         0x100000U

#define NT51_HBASE_BLOCK_SIGNATURE  0x66676572U /* "regf" */
#define NT51_HBASE_CHECKSUM_WORDS   127U        /* 127 * 4 = 508 bytes */
#define NT51_HBASE_CHECKSUM_OFFSET  0x1FCU
#define NT51_HBASE_NAME_OFFSET      0x030U
#define NT51_HBASE_NAME_ALLOC       64U
#define NT51_HBASE_FORMAT_MEMORY    1U
#define NT51_HSYS_MAJOR             1U
#define NT51_HSYS_MINOR             3U
#define NT51_HSYS_WHISTLER_BETA1    4U
#define NT51_HSYS_WHISTLER          5U

#define NT51_HBIN_SIGNATURE         0x6E696268U /* "hbin" */
#define NT51_HBIN_HEADER_SIZE       32U

#define NT51_HCELL_NIL              0xFFFFFFFFU
#define NT51_HCELL_TYPE_MASK        0x80000000U
#define NT51_HCELL_TYPE_SHIFT       31U
#define NT51_HCELL_TABLE_MASK       0x7FE00000U
#define NT51_HCELL_TABLE_SHIFT      21U
#define NT51_HCELL_BLOCK_MASK       0x001FF000U
#define NT51_HCELL_BLOCK_SHIFT      12U
#define NT51_HCELL_OFFSET_MASK      0x00000FFFU
#define NT51_HCELL_ALIGN            8U

/* ---- NT 5.1 constants (base/ntos/inc/cmdata.h) ---- */

#define NT51_CM_KEY_NODE_SIGNATURE  0x6B6EU /* "nk" */
#define NT51_CM_KEY_NODE_HDR_SIZE   76U     /* 0x4C bytes before Name[] */

#define NT51_KEY_VOLATILE           0x0001U
#define NT51_KEY_HIVE_EXIT          0x0002U
#define NT51_KEY_HIVE_ENTRY         0x0004U
#define NT51_KEY_NO_DELETE          0x0008U
#define NT51_KEY_SYM_LINK           0x0010U
#define NT51_KEY_COMP_NAME          0x0020U
#define NT51_KEY_PREDEF_HANDLE      0x0040U
#define NT51_KEY_BREAK_ON_OPEN      0x8000U

#define NT51_CM_KEY_VALUE_SIGNATURE 0x6B76U /* "vk" */
#define NT51_CM_KEY_VALUE_HDR_SIZE  20U     /* 0x14 bytes before Name[] */
#define NT51_CM_KEY_VALUE_SPECIAL   0x80000000U
#define NT51_CM_KEY_VALUE_SMALL     4U
#define NT51_VALUE_COMP_NAME        0x0001U

#define NT51_CM_KEY_INDEX_ROOT      0x6972U /* "ri" */
#define NT51_CM_KEY_INDEX_LEAF      0x696CU /* "li" */
#define NT51_CM_KEY_FAST_LEAF       0x666CU /* "lf" */
#define NT51_CM_KEY_HASH_LEAF       0x686CU /* "lh" */
#define NT51_CM_KEY_INDEX_HDR_SIZE  4U
#define NT51_CM_INDEX_ENTRY_SIZE    8U      /* HCELL_INDEX + NameHint/HashKey */
#define NT51_CM_LEAF_ENTRY_SIZE     4U      /* HCELL_INDEX */

/* ---- Static status codes ---- */

#define NT51_CM_OK                  0U
#define NT51_CM_ERR_PARAM           1U
#define NT51_CM_ERR_SIG             2U
#define NT51_CM_ERR_SIZE            3U
#define NT51_CM_ERR_ALIGN           4U
#define NT51_CM_ERR_CHECKSUM        5U
#define NT51_CM_ERR_SEQ             6U
#define NT51_CM_ERR_VERSION         7U
#define NT51_CM_ERR_FORMAT          8U

/* ---- Static buffers in wasm linear memory ---- */

#define NT51_CM_BUF_SIZE            16384U
#define NT51_CM_SCRATCH_SIZE        1024U

static uint8_t g_cm_buf[NT51_CM_BUF_SIZE];
static uint8_t g_cm_scratch[NT51_CM_SCRATCH_SIZE];

/* Decoded field staging array (avoids struct returns and stack pressure). */
#define NT51_CM_FIELDS_COUNT        24U
static uint32_t g_cm_fields[NT51_CM_FIELDS_COUNT];

/* ---- Freestanding byte/endian helpers (no memcpy/memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint16_t upcase_char(uint16_t ch) {
    if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
        return (uint16_t)(ch - 32U);
    }
    return ch;
}

static uint32_t valid_index_sig(uint16_t sig) {
    return (sig == NT51_CM_KEY_FAST_LEAF ||
            sig == NT51_CM_KEY_HASH_LEAF ||
            sig == NT51_CM_KEY_INDEX_LEAF ||
            sig == NT51_CM_KEY_INDEX_ROOT) ? 1U : 0U;
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t nt51_cm_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cm_buf[0];
}

WASM_EXPORT uint32_t nt51_cm_buf_size(void) {
    return NT51_CM_BUF_SIZE;
}

WASM_EXPORT uint32_t nt51_cm_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cm_scratch[0];
}

WASM_EXPORT uint32_t nt51_cm_scratch_size(void) {
    return NT51_CM_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t nt51_cm_fields_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cm_fields[0];
}

WASM_EXPORT uint32_t nt51_cm_fields_count(void) {
    return NT51_CM_FIELDS_COUNT;
}

WASM_EXPORT uint32_t nt51_cm_get_field(uint32_t idx) {
    if (idx >= NT51_CM_FIELDS_COUNT) {
        return 0U;
    }
    return g_cm_fields[idx];
}

/* ---- HCELL_INDEX bit encoder/decoder (base/ntos/inc/hivedata.h) ---- */

WASM_EXPORT uint32_t nt51_hcell_index_type(uint32_t cell) {
    return (cell & NT51_HCELL_TYPE_MASK) >> NT51_HCELL_TYPE_SHIFT;
}

WASM_EXPORT uint32_t nt51_hcell_index_table(uint32_t cell) {
    return (cell & NT51_HCELL_TABLE_MASK) >> NT51_HCELL_TABLE_SHIFT;
}

WASM_EXPORT uint32_t nt51_hcell_index_block(uint32_t cell) {
    return (cell & NT51_HCELL_BLOCK_MASK) >> NT51_HCELL_BLOCK_SHIFT;
}

WASM_EXPORT uint32_t nt51_hcell_index_offset(uint32_t cell) {
    return cell & NT51_HCELL_OFFSET_MASK;
}

WASM_EXPORT uint32_t nt51_hcell_index_encode(
    uint32_t type,
    uint32_t table,
    uint32_t block,
    uint32_t offset
) {
    return ((type & 0x1U) << NT51_HCELL_TYPE_SHIFT) |
           ((table & 0x3FFU) << NT51_HCELL_TABLE_SHIFT) |
           ((block & 0x1FFU) << NT51_HCELL_BLOCK_SHIFT) |
           (offset & NT51_HCELL_OFFSET_MASK);
}

WASM_EXPORT uint32_t nt51_hcell_index_decode(uint32_t cell) {
    g_cm_fields[0] = nt51_hcell_index_type(cell);
    g_cm_fields[1] = nt51_hcell_index_table(cell);
    g_cm_fields[2] = nt51_hcell_index_block(cell);
    g_cm_fields[3] = nt51_hcell_index_offset(cell);
    g_cm_fields[4] = (cell == NT51_HCELL_NIL) ? 1U : 0U;
    return NT51_CM_OK;
}

/* ---- HBASE_BLOCK checksum (base/ntos/config/hivesum.c:HvpHeaderCheckSum) ---- */

WASM_EXPORT uint32_t nt51_hbase_checksum(uint32_t ptr) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t sum = 0U;
    uint32_t i;

    for (i = 0U; i < NT51_HBASE_CHECKSUM_WORDS; i++) {
        sum ^= read_u32_le(p + (i * 4U));
    }
    if (sum == 0xFFFFFFFFU) {
        sum = 0xFFFFFFFEU;
    }
    if (sum == 0U) {
        sum = 1U;
    }
    return sum;
}

/*
 * Encode a 4096-byte HBASE_BLOCK at dst_ptr.
 * name_ptr/name_len (bytes) copied into FileName[64] (truncated to 64).
 * Computes and stores the XOR-32 CheckSum at offset 0x1FC.
 */
WASM_EXPORT uint32_t nt51_hbase_encode(
    uint32_t dst_ptr,
    uint32_t seq1,
    uint32_t seq2,
    uint32_t ts_lo,
    uint32_t ts_hi,
    uint32_t major,
    uint32_t minor,
    uint32_t type,
    uint32_t format,
    uint32_t root_cell,
    uint32_t length,
    uint32_t cluster,
    uint32_t name_ptr,
    uint32_t name_len
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t copy_len;
    uint32_t checksum;

    zero_bytes(dst, NT51_HBLOCK_SIZE);
    write_u32_le(dst + 0x000U, NT51_HBASE_BLOCK_SIGNATURE);
    write_u32_le(dst + 0x004U, seq1);
    write_u32_le(dst + 0x008U, seq2);
    write_u32_le(dst + 0x00CU, ts_lo);
    write_u32_le(dst + 0x010U, ts_hi);
    write_u32_le(dst + 0x014U, major);
    write_u32_le(dst + 0x018U, minor);
    write_u32_le(dst + 0x01CU, type);
    write_u32_le(dst + 0x020U, format);
    write_u32_le(dst + 0x024U, root_cell);
    write_u32_le(dst + 0x028U, length);
    write_u32_le(dst + 0x02CU, cluster);

    if (name_ptr != 0U && name_len > 0U) {
        copy_len = (name_len > NT51_HBASE_NAME_ALLOC) ? NT51_HBASE_NAME_ALLOC : name_len;
        copy_bytes(dst + NT51_HBASE_NAME_OFFSET, (const uint8_t *)(uintptr_t)name_ptr, copy_len);
    }

    checksum = nt51_hbase_checksum(dst_ptr);
    write_u32_le(dst + NT51_HBASE_CHECKSUM_OFFSET, checksum);
    return checksum;
}

/*
 * Decode a 4096-byte HBASE_BLOCK at src_ptr into g_cm_fields[0..14]:
 *   0: Signature       1: Sequence1       2: Sequence2
 *   3: TimeStamp.Lo    4: TimeStamp.Hi    5: Major
 *   6: Minor           7: Type            8: Format
 *   9: RootCell       10: Length         11: Cluster
 *  12: CheckSum       13: ComputedSum    14: BootType
 *  15: BootRecover
 */
WASM_EXPORT uint32_t nt51_hbase_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t stored_sum;
    uint32_t calc_sum;

    if (src_len < NT51_HBLOCK_SIZE) {
        return NT51_CM_ERR_SIZE;
    }

    stored_sum = read_u32_le(src + NT51_HBASE_CHECKSUM_OFFSET);
    calc_sum = nt51_hbase_checksum(src_ptr);

    g_cm_fields[0]  = read_u32_le(src + 0x000U);
    g_cm_fields[1]  = read_u32_le(src + 0x004U);
    g_cm_fields[2]  = read_u32_le(src + 0x008U);
    g_cm_fields[3]  = read_u32_le(src + 0x00CU);
    g_cm_fields[4]  = read_u32_le(src + 0x010U);
    g_cm_fields[5]  = read_u32_le(src + 0x014U);
    g_cm_fields[6]  = read_u32_le(src + 0x018U);
    g_cm_fields[7]  = read_u32_le(src + 0x01CU);
    g_cm_fields[8]  = read_u32_le(src + 0x020U);
    g_cm_fields[9]  = read_u32_le(src + 0x024U);
    g_cm_fields[10] = read_u32_le(src + 0x028U);
    g_cm_fields[11] = read_u32_le(src + 0x02CU);
    g_cm_fields[12] = stored_sum;
    g_cm_fields[13] = calc_sum;
    g_cm_fields[14] = read_u32_le(src + 0xFF8U);
    g_cm_fields[15] = read_u32_le(src + 0xFFCU);

    if (g_cm_fields[0] != NT51_HBASE_BLOCK_SIGNATURE) {
        return NT51_CM_ERR_SIG;
    }
    return NT51_CM_OK;
}

WASM_EXPORT uint32_t nt51_hbase_verify(uint32_t src_ptr, uint32_t src_len) {
    uint32_t status = nt51_hbase_decode(src_ptr, src_len);
    if (status != NT51_CM_OK) {
        return status;
    }
    if (g_cm_fields[1] != g_cm_fields[2]) {
        return NT51_CM_ERR_SEQ;
    }
    if (g_cm_fields[5] != NT51_HSYS_MAJOR ||
        g_cm_fields[6] < NT51_HSYS_MINOR ||
        g_cm_fields[6] > NT51_HSYS_WHISTLER) {
        return NT51_CM_ERR_VERSION;
    }
    if (g_cm_fields[8] != NT51_HBASE_FORMAT_MEMORY) {
        return NT51_CM_ERR_FORMAT;
    }
    if (g_cm_fields[12] != g_cm_fields[13]) {
        return NT51_CM_ERR_CHECKSUM;
    }
    return NT51_CM_OK;
}

/* ---- HBIN header (32 bytes, base/ntos/inc/hivedata.h) ---- */

WASM_EXPORT uint32_t nt51_hbin_encode(
    uint32_t dst_ptr,
    uint32_t file_offset,
    uint32_t size,
    uint32_t reserved0,
    uint32_t reserved1,
    uint32_t ts_lo,
    uint32_t ts_hi,
    uint32_t spare
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;

    if (size < NT51_HBLOCK_SIZE || (size & (NT51_HBLOCK_SIZE - 1U)) != 0U) {
        return NT51_CM_ERR_ALIGN;
    }
    write_u32_le(dst + 0x00U, NT51_HBIN_SIGNATURE);
    write_u32_le(dst + 0x04U, file_offset);
    write_u32_le(dst + 0x08U, size);
    write_u32_le(dst + 0x0CU, reserved0);
    write_u32_le(dst + 0x10U, reserved1);
    write_u32_le(dst + 0x14U, ts_lo);
    write_u32_le(dst + 0x18U, ts_hi);
    write_u32_le(dst + 0x1CU, spare);
    return NT51_CM_OK;
}

/*
 * Decode 32-byte HBIN header into g_cm_fields[0..7]:
 *   0: Signature  1: FileOffset  2: Size  3: Reserved0
 *   4: Reserved1  5: TimeStamp.Lo  6: TimeStamp.Hi  7: Spare
 */
WASM_EXPORT uint32_t nt51_hbin_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;

    if (src_len < NT51_HBIN_HEADER_SIZE) {
        return NT51_CM_ERR_SIZE;
    }
    g_cm_fields[0] = read_u32_le(src + 0x00U);
    g_cm_fields[1] = read_u32_le(src + 0x04U);
    g_cm_fields[2] = read_u32_le(src + 0x08U);
    g_cm_fields[3] = read_u32_le(src + 0x0CU);
    g_cm_fields[4] = read_u32_le(src + 0x10U);
    g_cm_fields[5] = read_u32_le(src + 0x14U);
    g_cm_fields[6] = read_u32_le(src + 0x18U);
    g_cm_fields[7] = read_u32_le(src + 0x1CU);

    if (g_cm_fields[0] != NT51_HBIN_SIGNATURE) {
        return NT51_CM_ERR_SIG;
    }
    if (g_cm_fields[2] < NT51_HBLOCK_SIZE ||
        (g_cm_fields[2] & (NT51_HBLOCK_SIZE - 1U)) != 0U) {
        return NT51_CM_ERR_ALIGN;
    }
    return NT51_CM_OK;
}

/* ---- HCELL header (signed int32 Size, base/ntos/inc/hivedata.h) ---- */

WASM_EXPORT uint32_t nt51_hcell_encode(uint32_t dst_ptr, uint32_t abs_size, uint32_t allocated) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t raw;

    if (abs_size < NT51_HCELL_ALIGN ||
        abs_size > NT51_HSANE_CELL_MAX ||
        (abs_size & (NT51_HCELL_ALIGN - 1U)) != 0U) {
        return NT51_CM_ERR_ALIGN;
    }
    raw = (allocated != 0U) ? (0U - abs_size) : abs_size;
    write_u32_le(dst, raw);
    return NT51_CM_OK;
}

/*
 * Decode 4-byte HCELL header into g_cm_fields[0..2]:
 *   0: raw int32 size (as uint32)
 *   1: abs size (bytes, including 4-byte header)
 *   2: allocated flag (1 = negative/allocated, 0 = positive/free)
 */
WASM_EXPORT uint32_t nt51_hcell_decode(uint32_t src_ptr, uint32_t max_bytes) {
    uint32_t raw = read_u32_le((const uint8_t *)(uintptr_t)src_ptr);
    uint32_t allocated = (raw & 0x80000000U) ? 1U : 0U;
    uint32_t abs_size = allocated ? (0U - raw) : raw;

    g_cm_fields[0] = raw;
    g_cm_fields[1] = abs_size;
    g_cm_fields[2] = allocated;

    if (abs_size < NT51_HCELL_ALIGN || abs_size > NT51_HSANE_CELL_MAX) {
        return NT51_CM_ERR_SIZE;
    }
    if ((abs_size & (NT51_HCELL_ALIGN - 1U)) != 0U) {
        return NT51_CM_ERR_ALIGN;
    }
    if (max_bytes != 0U && abs_size > max_bytes) {
        return NT51_CM_ERR_SIZE;
    }
    return NT51_CM_OK;
}

WASM_EXPORT uint32_t nt51_hcell_validate(uint32_t raw_size, uint32_t remaining_in_bin) {
    uint32_t allocated = (raw_size & 0x80000000U) ? 1U : 0U;
    uint32_t abs_size = allocated ? (0U - raw_size) : raw_size;

    if (abs_size < NT51_HCELL_ALIGN || abs_size > NT51_HSANE_CELL_MAX) {
        return 0U;
    }
    if ((abs_size & (NT51_HCELL_ALIGN - 1U)) != 0U) {
        return 0U;
    }
    if (remaining_in_bin != 0U && abs_size > remaining_in_bin) {
        return 0U;
    }
    return 1U;
}

/* ---- CM_KEY_NODE ("nk" 0x6B6E, base/ntos/inc/cmdata.h) ---- */

WASM_EXPORT uint32_t nt51_nk_encode(
    uint32_t dst_ptr,
    uint32_t flags,
    uint32_t lwt_lo,
    uint32_t lwt_hi,
    uint32_t parent,
    uint32_t subkey_cnt_stable,
    uint32_t subkey_cnt_volatile,
    uint32_t subkey_list_stable,
    uint32_t subkey_list_volatile,
    uint32_t value_count,
    uint32_t value_list,
    uint32_t security,
    uint32_t class_cell,
    uint32_t max_name_len,
    uint32_t name_ptr,
    uint32_t name_len
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;

    if (name_len > 0xFFFFU) {
        return NT51_CM_ERR_SIZE;
    }
    zero_bytes(dst, NT51_CM_KEY_NODE_HDR_SIZE);
    write_u16_le(dst + 0x00U, NT51_CM_KEY_NODE_SIGNATURE);
    write_u16_le(dst + 0x02U, (uint16_t)(flags & 0xFFFFU));
    write_u32_le(dst + 0x04U, lwt_lo);
    write_u32_le(dst + 0x08U, lwt_hi);
    write_u32_le(dst + 0x0CU, 0U); /* Spare */
    write_u32_le(dst + 0x10U, parent);
    write_u32_le(dst + 0x14U, subkey_cnt_stable);
    write_u32_le(dst + 0x18U, subkey_cnt_volatile);
    write_u32_le(dst + 0x1CU, subkey_list_stable);
    write_u32_le(dst + 0x20U, subkey_list_volatile);
    write_u32_le(dst + 0x24U, value_count);
    write_u32_le(dst + 0x28U, value_list);
    write_u32_le(dst + 0x2CU, security);
    write_u32_le(dst + 0x30U, class_cell);
    write_u32_le(dst + 0x34U, max_name_len);
    write_u16_le(dst + 0x48U, (uint16_t)name_len);
    write_u16_le(dst + 0x4AU, 0U); /* ClassLength */

    if (name_ptr != 0U && name_len > 0U) {
        copy_bytes(dst + NT51_CM_KEY_NODE_HDR_SIZE, (const uint8_t *)(uintptr_t)name_ptr, name_len);
    }
    return NT51_CM_KEY_NODE_HDR_SIZE + name_len;
}

/*
 * Decode CM_KEY_NODE header into g_cm_fields[0..19]:
 *   0: Signature           1: Flags               2: LastWriteTime.Lo
 *   3: LastWriteTime.Hi    4: Parent              5: SubKeyCounts[0] (Stable)
 *   6: SubKeyCounts[1]     7: SubKeyLists[0]      8: SubKeyLists[1]
 *   9: ValueList.Count    10: ValueList.List     11: Security
 *  12: Class              13: MaxNameLen         14: MaxClassLen
 *  15: MaxValueNameLen    16: MaxValueDataLen    17: WorkVar
 *  18: NameLength         19: ClassLength
 */
WASM_EXPORT uint32_t nt51_nk_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;

    if (src_len < NT51_CM_KEY_NODE_HDR_SIZE) {
        return NT51_CM_ERR_SIZE;
    }
    g_cm_fields[0]  = read_u16_le(src + 0x00U);
    g_cm_fields[1]  = read_u16_le(src + 0x02U);
    g_cm_fields[2]  = read_u32_le(src + 0x04U);
    g_cm_fields[3]  = read_u32_le(src + 0x08U);
    g_cm_fields[4]  = read_u32_le(src + 0x10U);
    g_cm_fields[5]  = read_u32_le(src + 0x14U);
    g_cm_fields[6]  = read_u32_le(src + 0x18U);
    g_cm_fields[7]  = read_u32_le(src + 0x1CU);
    g_cm_fields[8]  = read_u32_le(src + 0x20U);
    g_cm_fields[9]  = read_u32_le(src + 0x24U);
    g_cm_fields[10] = read_u32_le(src + 0x28U);
    g_cm_fields[11] = read_u32_le(src + 0x2CU);
    g_cm_fields[12] = read_u32_le(src + 0x30U);
    g_cm_fields[13] = read_u32_le(src + 0x34U);
    g_cm_fields[14] = read_u32_le(src + 0x38U);
    g_cm_fields[15] = read_u32_le(src + 0x3CU);
    g_cm_fields[16] = read_u32_le(src + 0x40U);
    g_cm_fields[17] = read_u32_le(src + 0x44U);
    g_cm_fields[18] = read_u16_le(src + 0x48U);
    g_cm_fields[19] = read_u16_le(src + 0x4AU);

    if (g_cm_fields[0] != NT51_CM_KEY_NODE_SIGNATURE) {
        return NT51_CM_ERR_SIG;
    }
    if (NT51_CM_KEY_NODE_HDR_SIZE + g_cm_fields[18] > src_len) {
        return NT51_CM_ERR_SIZE;
    }
    return NT51_CM_OK;
}

/* ---- CM_KEY_VALUE ("vk" 0x6B76, base/ntos/inc/cmdata.h) ---- */

WASM_EXPORT uint32_t nt51_vk_encode(
    uint32_t dst_ptr,
    uint32_t name_len,
    uint32_t data_length,
    uint32_t data_inline_flag,
    uint32_t data_cell_or_inline,
    uint32_t value_type,
    uint32_t flags,
    uint32_t name_ptr
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t raw_len;

    if (name_len > 0xFFFFU) {
        return NT51_CM_ERR_SIZE;
    }
    if (data_inline_flag != 0U && data_length > NT51_CM_KEY_VALUE_SMALL) {
        return NT51_CM_ERR_PARAM;
    }
    raw_len = (data_inline_flag != 0U)
        ? (NT51_CM_KEY_VALUE_SPECIAL | data_length)
        : (data_length & ~NT51_CM_KEY_VALUE_SPECIAL);

    zero_bytes(dst, NT51_CM_KEY_VALUE_HDR_SIZE);
    write_u16_le(dst + 0x00U, NT51_CM_KEY_VALUE_SIGNATURE);
    write_u16_le(dst + 0x02U, (uint16_t)name_len);
    write_u32_le(dst + 0x04U, raw_len);
    write_u32_le(dst + 0x08U, data_cell_or_inline);
    write_u32_le(dst + 0x0CU, value_type);
    write_u16_le(dst + 0x10U, (uint16_t)(flags & 0xFFFFU));
    write_u16_le(dst + 0x12U, 0U); /* Spare */

    if (name_ptr != 0U && name_len > 0U) {
        copy_bytes(dst + NT51_CM_KEY_VALUE_HDR_SIZE, (const uint8_t *)(uintptr_t)name_ptr, name_len);
    }
    return NT51_CM_KEY_VALUE_HDR_SIZE + name_len;
}

/*
 * Decode CM_KEY_VALUE header into g_cm_fields[0..8]:
 *   0: Signature    1: NameLength     2: RawDataLength
 *   3: RealDataLen  4: IsInlineData   5: Data (cell or inline bytes)
 *   6: Type         7: Flags          8: Spare
 */
WASM_EXPORT uint32_t nt51_vk_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t raw_len;
    uint32_t is_small;

    if (src_len < NT51_CM_KEY_VALUE_HDR_SIZE) {
        return NT51_CM_ERR_SIZE;
    }
    raw_len = read_u32_le(src + 0x04U);
    is_small = (raw_len >= NT51_CM_KEY_VALUE_SPECIAL) ? 1U : 0U;

    g_cm_fields[0] = read_u16_le(src + 0x00U);
    g_cm_fields[1] = read_u16_le(src + 0x02U);
    g_cm_fields[2] = raw_len;
    g_cm_fields[3] = is_small ? (raw_len - NT51_CM_KEY_VALUE_SPECIAL) : raw_len;
    g_cm_fields[4] = is_small;
    g_cm_fields[5] = read_u32_le(src + 0x08U);
    g_cm_fields[6] = read_u32_le(src + 0x0CU);
    g_cm_fields[7] = read_u16_le(src + 0x10U);
    g_cm_fields[8] = read_u16_le(src + 0x12U);

    if (g_cm_fields[0] != NT51_CM_KEY_VALUE_SIGNATURE) {
        return NT51_CM_ERR_SIG;
    }
    if (NT51_CM_KEY_VALUE_HDR_SIZE + g_cm_fields[1] > src_len) {
        return NT51_CM_ERR_SIZE;
    }
    return NT51_CM_OK;
}

/* ---- CM_KEY_INDEX / CM_KEY_FAST_INDEX ("lf"/"lh"/"li"/"ri") ---- */

WASM_EXPORT uint32_t nt51_index_header_encode(
    uint32_t dst_ptr,
    uint32_t signature,
    uint32_t count
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint16_t sig = (uint16_t)(signature & 0xFFFFU);

    if (!valid_index_sig(sig) || count > 0xFFFFU) {
        return NT51_CM_ERR_PARAM;
    }
    write_u16_le(dst + 0x00U, sig);
    write_u16_le(dst + 0x02U, (uint16_t)count);
    return NT51_CM_OK;
}

/*
 * Decode CM_KEY_INDEX header into g_cm_fields[0..3]:
 *   0: Signature  1: Count  2: EntrySize (4 for li/ri, 8 for lf/lh)  3: IsFast
 */
WASM_EXPORT uint32_t nt51_index_header_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint16_t sig;
    uint16_t count;
    uint32_t is_fast;
    uint32_t entry_size;

    if (src_len < NT51_CM_KEY_INDEX_HDR_SIZE) {
        return NT51_CM_ERR_SIZE;
    }
    sig = read_u16_le(src + 0x00U);
    count = read_u16_le(src + 0x02U);
    if (!valid_index_sig(sig)) {
        return NT51_CM_ERR_SIG;
    }
    is_fast = (sig == NT51_CM_KEY_FAST_LEAF || sig == NT51_CM_KEY_HASH_LEAF) ? 1U : 0U;
    entry_size = is_fast ? NT51_CM_INDEX_ENTRY_SIZE : NT51_CM_LEAF_ENTRY_SIZE;

    g_cm_fields[0] = sig;
    g_cm_fields[1] = count;
    g_cm_fields[2] = entry_size;
    g_cm_fields[3] = is_fast;

    if (NT51_CM_KEY_INDEX_HDR_SIZE + ((uint32_t)count * entry_size) > src_len) {
        return NT51_CM_ERR_SIZE;
    }
    return NT51_CM_OK;
}

/* ---- CmpHashKeyName (base/ntos/config/cmindex.c) ---- */

/*
 * Matches CmpComputeHashKeyForCompressedName:
 *   ConvKey = 37 * ConvKey + upcase(byte)
 */
WASM_EXPORT uint32_t nt51_cm_hash_key_ascii(uint32_t name_ptr, uint32_t byte_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t hash = 0U;
    uint32_t i;

    for (i = 0U; i < byte_len; i++) {
        hash = (hash * 37U) + (uint32_t)upcase_char((uint16_t)src[i]);
    }
    return hash;
}

/*
 * Matches CmpComputeHashKey (UTF-16LE input, byte_len in bytes):
 *   ConvKey = 37 * ConvKey + upcase(wchar)
 */
WASM_EXPORT uint32_t nt51_cm_hash_key_utf16(uint32_t name_ptr, uint32_t byte_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t hash = 0U;
    uint32_t i;

    for (i = 0U; (i + 1U) < byte_len; i += 2U) {
        uint16_t ch = read_u16_le(src + i);
        hash = (hash * 37U) + (uint32_t)upcase_char(ch);
    }
    return hash;
}

/* Compute 4-byte upcased NameHint for "lf" (CM_KEY_FAST_LEAF) entries. */
WASM_EXPORT uint32_t nt51_cm_name_hint_ascii(uint32_t name_ptr, uint32_t byte_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t hint = 0U;
    uint32_t count = (byte_len < 4U) ? byte_len : 4U;
    uint32_t i;

    for (i = 0U; i < count; i++) {
        uint32_t ch = (uint32_t)upcase_char((uint16_t)src[i]);
        hint |= (ch & 0xFFU) << (i * 8U);
    }
    return hint;
}

/* ---- Compressed name helpers (base/ntos/config/cmname.c) ---- */

WASM_EXPORT uint32_t nt51_cm_compressed_name_size(uint32_t comp_len) {
    return comp_len * 2U;
}

WASM_EXPORT uint32_t nt51_cm_expand_compressed_name(
    uint32_t dst_utf16_ptr,
    uint32_t dst_bytes,
    uint32_t src_ptr,
    uint32_t src_len
) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_utf16_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t max_chars = dst_bytes / 2U;
    uint32_t chars = (max_chars < src_len) ? max_chars : src_len;
    uint32_t i;

    for (i = 0U; i < chars; i++) {
        write_u16_le(dst + (i * 2U), (uint16_t)src[i]);
    }
    return chars * 2U;
}

WASM_EXPORT uint8_t nt51_cm_upcase_ascii(uint8_t ch) {
    return (uint8_t)upcase_char((uint16_t)ch);
}
