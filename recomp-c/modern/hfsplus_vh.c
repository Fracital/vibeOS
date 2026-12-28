/*
 * Standalone freestanding wasm32 Apple HFS+ / HFSX (TN1150) Volume Header,
 * ForkData, ExtentDescriptor, Mac epoch timestamp, and B-Tree Node/Header
 * on-disk big-endian codec.
 *
 * Specification:
 *   - Apple Technical Note TN1150: HFS Plus Volume Format
 *     - HFSPlusExtentDescriptor (8 bytes)
 *     - HFSPlusForkData (80 bytes)
 *     - HFSPlusVolumeHeader (512 bytes, signatures "H+" 0x482B / "HX" 0x4858)
 *     - Mac HFS epoch (1904-01-01 00:00:00 UTC) <-> Unix epoch (1970-01-01)
 *     - BTNodeDescriptor (14 bytes)
 *     - BTHeaderRec (106 bytes)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or __multi3 emitted.
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define HFSPLUS_MODULE_VERSION      0x00010001u

/* ---- Volume Header constants (TN1150) ---- */

#define HFSPLUS_VH_SIZE             512u
#define HFSPLUS_SIG_HFSPLUS         0x482Bu /* "H+" */
#define HFSPLUS_SIG_HFSX            0x4858u /* "HX" */
#define HFSPLUS_VERSION             4u
#define HFSX_VERSION                5u

/* Volume attribute bits */
#define HFSPLUS_ATTR_UNMOUNTED      (1u << 8)
#define HFSPLUS_ATTR_SPARED_BLOCKS  (1u << 9)
#define HFSPLUS_ATTR_NO_CACHE       (1u << 10)
#define HFSPLUS_ATTR_INCONSISTENT   (1u << 11)
#define HFSPLUS_ATTR_CNID_REUSED    (1u << 12)
#define HFSPLUS_ATTR_JOURNALED      (1u << 13)
#define HFSPLUS_ATTR_SW_LOCKED      (1u << 15)

/* Well-known volume header offsets */
#define HFSPLUS_VH_OFF_SIG          0u
#define HFSPLUS_VH_OFF_VERSION      2u
#define HFSPLUS_VH_OFF_ATTR         4u
#define HFSPLUS_VH_OFF_LAST_MOUNT   8u
#define HFSPLUS_VH_OFF_JOURNAL_BLK  12u
#define HFSPLUS_VH_OFF_CREATE_DATE  16u
#define HFSPLUS_VH_OFF_MODIFY_DATE  20u
#define HFSPLUS_VH_OFF_BACKUP_DATE  24u
#define HFSPLUS_VH_OFF_CHECKED_DATE 28u
#define HFSPLUS_VH_OFF_FILE_COUNT   32u
#define HFSPLUS_VH_OFF_FOLDER_COUNT 36u
#define HFSPLUS_VH_OFF_BLOCK_SIZE   40u
#define HFSPLUS_VH_OFF_TOTAL_BLOCKS 44u
#define HFSPLUS_VH_OFF_FREE_BLOCKS  48u
#define HFSPLUS_VH_OFF_NEXT_ALLOC   52u
#define HFSPLUS_VH_OFF_RSRC_CLUMP   56u
#define HFSPLUS_VH_OFF_DATA_CLUMP   60u
#define HFSPLUS_VH_OFF_NEXT_CNID    64u
#define HFSPLUS_VH_OFF_WRITE_COUNT  68u
#define HFSPLUS_VH_OFF_ENC_BITMAP   72u
#define HFSPLUS_VH_OFF_FINDER_INFO  80u
#define HFSPLUS_VH_OFF_ALLOC_FILE   112u
#define HFSPLUS_VH_OFF_EXTENTS_FILE 192u
#define HFSPLUS_VH_OFF_CATALOG_FILE 272u
#define HFSPLUS_VH_OFF_ATTRS_FILE   352u
#define HFSPLUS_VH_OFF_STARTUP_FILE 432u

/* ForkData / ExtentDescriptor constants */
#define HFSPLUS_FORK_SIZE           80u
#define HFSPLUS_EXTENT_SIZE         8u
#define HFSPLUS_EXTENT_COUNT        8u

/* Fork indices */
#define HFSPLUS_FORK_ALLOCATION     0u
#define HFSPLUS_FORK_EXTENTS        1u
#define HFSPLUS_FORK_CATALOG        2u
#define HFSPLUS_FORK_ATTRIBUTES     3u
#define HFSPLUS_FORK_STARTUP        4u

/* Mac epoch (1904-01-01) to Unix epoch (1970-01-01) in seconds */
#define HFSPLUS_EPOCH_OFFSET        2082844800u

/* ---- B-Tree Node Descriptor & Header Record constants ---- */

#define HFSPLUS_BT_NODE_DESC_SIZE   14u
#define HFSPLUS_BT_HEADER_REC_SIZE  106u
#define HFSPLUS_BT_HEADER_MIN_SIZE  120u

/* BTNodeDescriptor.kind values (stored as signed 8-bit on disk) */
#define HFSPLUS_BT_NODE_LEAF        0xFFu /* -1 */
#define HFSPLUS_BT_NODE_INDEX       0x00u /*  0 */
#define HFSPLUS_BT_NODE_HEADER      0x01u /*  1 */
#define HFSPLUS_BT_NODE_MAP         0x02u /*  2 */

/* BTHeaderRec.btreeType values */
#define HFSPLUS_BT_TYPE_HFS         0u
#define HFSPLUS_BT_TYPE_USER        128u
#define HFSPLUS_BT_TYPE_RESERVED    255u

/* BTHeaderRec.keyCompareType values */
#define HFSPLUS_BT_KEY_CASEFOLDING  0xCFu
#define HFSPLUS_BT_KEY_BINARY       0xBCu

/* BTHeaderRec.attributes bits */
#define HFSPLUS_BT_ATTR_BAD_CLOSE   (1u << 0)
#define HFSPLUS_BT_ATTR_BIG_KEYS    (1u << 1)
#define HFSPLUS_BT_ATTR_VAR_INDEX   (1u << 2)

/* Error / status codes */
#define HFSPLUS_OK                  0u
#define HFSPLUS_ERR_NULL            1u
#define HFSPLUS_ERR_BOUNDS          2u
#define HFSPLUS_ERR_SIGNATURE       3u
#define HFSPLUS_ERR_VERSION         4u
#define HFSPLUS_ERR_BLOCK_SIZE      5u
#define HFSPLUS_ERR_OVERFLOW        6u
#define HFSPLUS_ERR_UNDERFLOW       7u
#define HFSPLUS_ERR_NODE_KIND       8u
#define HFSPLUS_ERR_NODE_SIZE       9u

/* ---- In-memory decoded structures ---- */

typedef struct {
    uint32_t start_block;
    uint32_t block_count;
} hfsplus_extent_t;

typedef struct {
    uint32_t logical_size_hi;
    uint32_t logical_size_lo;
    uint32_t clump_size;
    uint32_t total_blocks;
    hfsplus_extent_t extents[HFSPLUS_EXTENT_COUNT];
} hfsplus_fork_t;

typedef struct {
    uint32_t signature;
    uint32_t version;
    uint32_t attributes;
    uint32_t last_mounted_version;
    uint32_t journal_info_block;
    uint32_t create_date;
    uint32_t modify_date;
    uint32_t backup_date;
    uint32_t checked_date;
    uint32_t file_count;
    uint32_t folder_count;
    uint32_t block_size;
    uint32_t total_blocks;
    uint32_t free_blocks;
    uint32_t next_allocation;
    uint32_t rsrc_clump_size;
    uint32_t data_clump_size;
    uint32_t next_catalog_id;
    uint32_t write_count;
    uint32_t encodings_bitmap_hi;
    uint32_t encodings_bitmap_lo;
    uint32_t finder_info[8];
    hfsplus_fork_t allocation_file;
    hfsplus_fork_t extents_file;
    hfsplus_fork_t catalog_file;
    hfsplus_fork_t attributes_file;
    hfsplus_fork_t startup_file;
} hfsplus_vh_t;

typedef struct {
    uint32_t f_link;
    uint32_t b_link;
    uint32_t kind;
    uint32_t height;
    uint32_t num_records;
    uint32_t reserved;
} hfsplus_bt_node_desc_t;

typedef struct {
    uint32_t tree_depth;
    uint32_t root_node;
    uint32_t leaf_records;
    uint32_t first_leaf_node;
    uint32_t last_leaf_node;
    uint32_t node_size;
    uint32_t max_key_length;
    uint32_t total_nodes;
    uint32_t free_nodes;
    uint32_t reserved1;
    uint32_t clump_size;
    uint32_t btree_type;
    uint32_t key_compare_type;
    uint32_t attributes;
    uint32_t reserved3[16];
} hfsplus_bt_header_t;

/* ---- Static state & scratch buffers (64 KiB wasm32 stack limit) ---- */

static uint8_t g_vh_buf[HFSPLUS_VH_SIZE];
static uint8_t g_fork_buf[HFSPLUS_FORK_SIZE];
static uint8_t g_bt_buf[128];
static uint8_t g_work_buf[4096];

static hfsplus_vh_t g_vh;
static hfsplus_fork_t g_fork;
static hfsplus_bt_node_desc_t g_bt_desc;
static hfsplus_bt_header_t g_bt_hdr;

/* ---- Freestanding byte helpers (no libc memcpy/memset) ---- */

INTERNAL void hfsp_zero(void *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void hfsp_copy(void *dst, const void *src, uint32_t len) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

INTERNAL uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

INTERNAL void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t is_power_of_two(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- Internal ForkData codec ---- */

INTERNAL void decode_fork_internal(const uint8_t *src, hfsplus_fork_t *out) {
    uint32_t i;
    out->logical_size_hi = read_be32(src + 0u);
    out->logical_size_lo = read_be32(src + 4u);
    out->clump_size      = read_be32(src + 8u);
    out->total_blocks    = read_be32(src + 12u);
    for (i = 0u; i < HFSPLUS_EXTENT_COUNT; i++) {
        uint32_t off = 16u + (i * HFSPLUS_EXTENT_SIZE);
        out->extents[i].start_block = read_be32(src + off);
        out->extents[i].block_count = read_be32(src + off + 4u);
    }
}

INTERNAL void encode_fork_internal(const hfsplus_fork_t *in, uint8_t *dst) {
    uint32_t i;
    write_be32(dst + 0u,  in->logical_size_hi);
    write_be32(dst + 4u,  in->logical_size_lo);
    write_be32(dst + 8u,  in->clump_size);
    write_be32(dst + 12u, in->total_blocks);
    for (i = 0u; i < HFSPLUS_EXTENT_COUNT; i++) {
        uint32_t off = 16u + (i * HFSPLUS_EXTENT_SIZE);
        write_be32(dst + off,      in->extents[i].start_block);
        write_be32(dst + off + 4u, in->extents[i].block_count);
    }
}

INTERNAL uint32_t fork_extent_blocks_internal(const hfsplus_fork_t *fork) {
    uint32_t i;
    uint32_t sum = 0u;
    for (i = 0u; i < HFSPLUS_EXTENT_COUNT; i++) {
        uint32_t cnt = fork->extents[i].block_count;
        if (cnt == 0u) {
            continue;
        }
        if (sum > (0xFFFFFFFFu - cnt)) {
            return 0xFFFFFFFFu;
        }
        sum += cnt;
    }
    return sum;
}

INTERNAL hfsplus_fork_t *select_vh_fork(uint32_t fork_idx) {
    switch (fork_idx) {
        case HFSPLUS_FORK_ALLOCATION: return &g_vh.allocation_file;
        case HFSPLUS_FORK_EXTENTS:    return &g_vh.extents_file;
        case HFSPLUS_FORK_CATALOG:    return &g_vh.catalog_file;
        case HFSPLUS_FORK_ATTRIBUTES: return &g_vh.attributes_file;
        case HFSPLUS_FORK_STARTUP:    return &g_vh.startup_file;
        default:                      return (hfsplus_fork_t *)0;
    }
}

INTERNAL uint32_t fork_offset_in_vh(uint32_t fork_idx) {
    switch (fork_idx) {
        case HFSPLUS_FORK_ALLOCATION: return HFSPLUS_VH_OFF_ALLOC_FILE;
        case HFSPLUS_FORK_EXTENTS:    return HFSPLUS_VH_OFF_EXTENTS_FILE;
        case HFSPLUS_FORK_CATALOG:    return HFSPLUS_VH_OFF_CATALOG_FILE;
        case HFSPLUS_FORK_ATTRIBUTES: return HFSPLUS_VH_OFF_ATTRS_FILE;
        case HFSPLUS_FORK_STARTUP:    return HFSPLUS_VH_OFF_STARTUP_FILE;
        default:                      return 0u;
    }
}

/* ---- Module info & static buffer getters ---- */

WASM_EXPORT uint32_t hfsplus_module_version(void) {
    return HFSPLUS_MODULE_VERSION;
}

WASM_EXPORT uint32_t hfsplus_epoch_offset(void) {
    return HFSPLUS_EPOCH_OFFSET;
}

WASM_EXPORT uint8_t *hfsplus_vh_buf_ptr(void) {
    return g_vh_buf;
}

WASM_EXPORT uint32_t hfsplus_vh_buf_size(void) {
    return HFSPLUS_VH_SIZE;
}

WASM_EXPORT uint8_t *hfsplus_fork_buf_ptr(void) {
    return g_fork_buf;
}

WASM_EXPORT uint32_t hfsplus_fork_buf_size(void) {
    return HFSPLUS_FORK_SIZE;
}

WASM_EXPORT uint8_t *hfsplus_bt_buf_ptr(void) {
    return g_bt_buf;
}

WASM_EXPORT uint32_t hfsplus_bt_buf_size(void) {
    return (uint32_t)sizeof(g_bt_buf);
}

WASM_EXPORT uint8_t *hfsplus_work_buf_ptr(void) {
    return g_work_buf;
}

WASM_EXPORT uint32_t hfsplus_work_buf_size(void) {
    return (uint32_t)sizeof(g_work_buf);
}

WASM_EXPORT void hfsplus_reset(void) {
    hfsp_zero(g_vh_buf, sizeof(g_vh_buf));
    hfsp_zero(g_fork_buf, sizeof(g_fork_buf));
    hfsp_zero(g_bt_buf, sizeof(g_bt_buf));
    hfsp_zero(&g_vh, sizeof(g_vh));
    hfsp_zero(&g_fork, sizeof(g_fork));
    hfsp_zero(&g_bt_desc, sizeof(g_bt_desc));
    hfsp_zero(&g_bt_hdr, sizeof(g_bt_hdr));
}

/* ---- Mac epoch (1904-01-01) <-> Unix epoch (1970-01-01) ---- */

WASM_EXPORT uint32_t hfsplus_mac_to_unix(uint32_t mac_sec, uint32_t *out_unix) {
    if (!out_unix) {
        return HFSPLUS_ERR_NULL;
    }
    if (mac_sec < HFSPLUS_EPOCH_OFFSET) {
        *out_unix = 0u;
        return HFSPLUS_ERR_UNDERFLOW;
    }
    *out_unix = mac_sec - HFSPLUS_EPOCH_OFFSET;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_unix_to_mac(uint32_t unix_sec, uint32_t *out_mac) {
    if (!out_mac) {
        return HFSPLUS_ERR_NULL;
    }
    if (unix_sec > (0xFFFFFFFFu - HFSPLUS_EPOCH_OFFSET)) {
        *out_mac = 0xFFFFFFFFu;
        return HFSPLUS_ERR_OVERFLOW;
    }
    *out_mac = unix_sec + HFSPLUS_EPOCH_OFFSET;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_mac_to_unix_u32(uint32_t mac_sec) {
    if (mac_sec < HFSPLUS_EPOCH_OFFSET) {
        return 0u;
    }
    return mac_sec - HFSPLUS_EPOCH_OFFSET;
}

WASM_EXPORT uint32_t hfsplus_unix_to_mac_u32(uint32_t unix_sec) {
    if (unix_sec > (0xFFFFFFFFu - HFSPLUS_EPOCH_OFFSET)) {
        return 0xFFFFFFFFu;
    }
    return unix_sec + HFSPLUS_EPOCH_OFFSET;
}

/* ---- ForkData (80 bytes) codec & helpers ---- */

WASM_EXPORT uint32_t hfsplus_fork_decode(const uint8_t *buf, uint32_t len) {
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_FORK_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    decode_fork_internal(buf, &g_fork);
    if (buf != g_fork_buf) {
        hfsp_copy(g_fork_buf, buf, HFSPLUS_FORK_SIZE);
    }
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_fork_encode(uint8_t *buf, uint32_t len) {
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_FORK_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    encode_fork_internal(&g_fork, buf);
    return HFSPLUS_OK;
}

WASM_EXPORT void hfsplus_fork_init(uint32_t logical_hi, uint32_t logical_lo,
                                   uint32_t clump_size, uint32_t total_blocks) {
    hfsp_zero(&g_fork, sizeof(g_fork));
    g_fork.logical_size_hi = logical_hi;
    g_fork.logical_size_lo = logical_lo;
    g_fork.clump_size      = clump_size;
    g_fork.total_blocks    = total_blocks;
}

WASM_EXPORT uint32_t hfsplus_fork_set_extent(uint32_t idx, uint32_t start_block,
                                             uint32_t block_count) {
    if (idx >= HFSPLUS_EXTENT_COUNT) {
        return HFSPLUS_ERR_BOUNDS;
    }
    g_fork.extents[idx].start_block = start_block;
    g_fork.extents[idx].block_count = block_count;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_fork_get_logical_hi(void) {
    return g_fork.logical_size_hi;
}

WASM_EXPORT uint32_t hfsplus_fork_get_logical_lo(void) {
    return g_fork.logical_size_lo;
}

WASM_EXPORT uint32_t hfsplus_fork_get_clump_size(void) {
    return g_fork.clump_size;
}

WASM_EXPORT uint32_t hfsplus_fork_get_total_blocks(void) {
    return g_fork.total_blocks;
}

WASM_EXPORT uint32_t hfsplus_fork_get_extent_start(uint32_t idx) {
    if (idx >= HFSPLUS_EXTENT_COUNT) {
        return 0u;
    }
    return g_fork.extents[idx].start_block;
}

WASM_EXPORT uint32_t hfsplus_fork_get_extent_count(uint32_t idx) {
    if (idx >= HFSPLUS_EXTENT_COUNT) {
        return 0u;
    }
    return g_fork.extents[idx].block_count;
}

WASM_EXPORT uint32_t hfsplus_fork_extent_blocks(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t sum = 0u;
    if (!buf || len < HFSPLUS_FORK_SIZE) {
        return 0u;
    }
    for (i = 0u; i < HFSPLUS_EXTENT_COUNT; i++) {
        uint32_t cnt = read_be32(buf + 16u + (i * HFSPLUS_EXTENT_SIZE) + 4u);
        if (cnt == 0u) {
            continue;
        }
        if (sum > (0xFFFFFFFFu - cnt)) {
            return 0xFFFFFFFFu;
        }
        sum += cnt;
    }
    return sum;
}

WASM_EXPORT uint32_t hfsplus_fork_sum_extents(void) {
    return fork_extent_blocks_internal(&g_fork);
}

/* ---- Volume Header (512 bytes) codec & validation ---- */

WASM_EXPORT uint32_t hfsplus_vh_validate(const uint8_t *buf, uint32_t len) {
    uint32_t sig;
    uint32_t ver;
    uint32_t block_size;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_VH_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    sig = read_be16(buf + HFSPLUS_VH_OFF_SIG);
    ver = read_be16(buf + HFSPLUS_VH_OFF_VERSION);
    if (sig == HFSPLUS_SIG_HFSPLUS) {
        if (ver != HFSPLUS_VERSION) {
            return HFSPLUS_ERR_VERSION;
        }
    } else if (sig == HFSPLUS_SIG_HFSX) {
        if (ver != HFSX_VERSION) {
            return HFSPLUS_ERR_VERSION;
        }
    } else {
        return HFSPLUS_ERR_SIGNATURE;
    }
    block_size = read_be32(buf + HFSPLUS_VH_OFF_BLOCK_SIZE);
    if (block_size < 512u || !is_power_of_two(block_size)) {
        return HFSPLUS_ERR_BLOCK_SIZE;
    }
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_vh_decode(const uint8_t *buf, uint32_t len) {
    uint32_t err;
    uint32_t i;
    err = hfsplus_vh_validate(buf, len);
    if (err != HFSPLUS_OK) {
        return err;
    }
    if (buf != g_vh_buf) {
        hfsp_copy(g_vh_buf, buf, HFSPLUS_VH_SIZE);
    }
    g_vh.signature            = read_be16(buf + HFSPLUS_VH_OFF_SIG);
    g_vh.version              = read_be16(buf + HFSPLUS_VH_OFF_VERSION);
    g_vh.attributes           = read_be32(buf + HFSPLUS_VH_OFF_ATTR);
    g_vh.last_mounted_version = read_be32(buf + HFSPLUS_VH_OFF_LAST_MOUNT);
    g_vh.journal_info_block   = read_be32(buf + HFSPLUS_VH_OFF_JOURNAL_BLK);
    g_vh.create_date          = read_be32(buf + HFSPLUS_VH_OFF_CREATE_DATE);
    g_vh.modify_date          = read_be32(buf + HFSPLUS_VH_OFF_MODIFY_DATE);
    g_vh.backup_date          = read_be32(buf + HFSPLUS_VH_OFF_BACKUP_DATE);
    g_vh.checked_date         = read_be32(buf + HFSPLUS_VH_OFF_CHECKED_DATE);
    g_vh.file_count           = read_be32(buf + HFSPLUS_VH_OFF_FILE_COUNT);
    g_vh.folder_count         = read_be32(buf + HFSPLUS_VH_OFF_FOLDER_COUNT);
    g_vh.block_size           = read_be32(buf + HFSPLUS_VH_OFF_BLOCK_SIZE);
    g_vh.total_blocks         = read_be32(buf + HFSPLUS_VH_OFF_TOTAL_BLOCKS);
    g_vh.free_blocks          = read_be32(buf + HFSPLUS_VH_OFF_FREE_BLOCKS);
    g_vh.next_allocation      = read_be32(buf + HFSPLUS_VH_OFF_NEXT_ALLOC);
    g_vh.rsrc_clump_size      = read_be32(buf + HFSPLUS_VH_OFF_RSRC_CLUMP);
    g_vh.data_clump_size      = read_be32(buf + HFSPLUS_VH_OFF_DATA_CLUMP);
    g_vh.next_catalog_id      = read_be32(buf + HFSPLUS_VH_OFF_NEXT_CNID);
    g_vh.write_count          = read_be32(buf + HFSPLUS_VH_OFF_WRITE_COUNT);
    g_vh.encodings_bitmap_hi  = read_be32(buf + HFSPLUS_VH_OFF_ENC_BITMAP);
    g_vh.encodings_bitmap_lo  = read_be32(buf + HFSPLUS_VH_OFF_ENC_BITMAP + 4u);
    for (i = 0u; i < 8u; i++) {
        g_vh.finder_info[i] = read_be32(buf + HFSPLUS_VH_OFF_FINDER_INFO + (i * 4u));
    }
    decode_fork_internal(buf + HFSPLUS_VH_OFF_ALLOC_FILE,   &g_vh.allocation_file);
    decode_fork_internal(buf + HFSPLUS_VH_OFF_EXTENTS_FILE, &g_vh.extents_file);
    decode_fork_internal(buf + HFSPLUS_VH_OFF_CATALOG_FILE, &g_vh.catalog_file);
    decode_fork_internal(buf + HFSPLUS_VH_OFF_ATTRS_FILE,   &g_vh.attributes_file);
    decode_fork_internal(buf + HFSPLUS_VH_OFF_STARTUP_FILE, &g_vh.startup_file);
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_vh_encode(uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_VH_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    hfsp_zero(buf, HFSPLUS_VH_SIZE);
    write_be16(buf + HFSPLUS_VH_OFF_SIG,          g_vh.signature);
    write_be16(buf + HFSPLUS_VH_OFF_VERSION,      g_vh.version);
    write_be32(buf + HFSPLUS_VH_OFF_ATTR,         g_vh.attributes);
    write_be32(buf + HFSPLUS_VH_OFF_LAST_MOUNT,   g_vh.last_mounted_version);
    write_be32(buf + HFSPLUS_VH_OFF_JOURNAL_BLK,  g_vh.journal_info_block);
    write_be32(buf + HFSPLUS_VH_OFF_CREATE_DATE,  g_vh.create_date);
    write_be32(buf + HFSPLUS_VH_OFF_MODIFY_DATE,  g_vh.modify_date);
    write_be32(buf + HFSPLUS_VH_OFF_BACKUP_DATE,  g_vh.backup_date);
    write_be32(buf + HFSPLUS_VH_OFF_CHECKED_DATE, g_vh.checked_date);
    write_be32(buf + HFSPLUS_VH_OFF_FILE_COUNT,   g_vh.file_count);
    write_be32(buf + HFSPLUS_VH_OFF_FOLDER_COUNT, g_vh.folder_count);
    write_be32(buf + HFSPLUS_VH_OFF_BLOCK_SIZE,   g_vh.block_size);
    write_be32(buf + HFSPLUS_VH_OFF_TOTAL_BLOCKS, g_vh.total_blocks);
    write_be32(buf + HFSPLUS_VH_OFF_FREE_BLOCKS,  g_vh.free_blocks);
    write_be32(buf + HFSPLUS_VH_OFF_NEXT_ALLOC,   g_vh.next_allocation);
    write_be32(buf + HFSPLUS_VH_OFF_RSRC_CLUMP,   g_vh.rsrc_clump_size);
    write_be32(buf + HFSPLUS_VH_OFF_DATA_CLUMP,   g_vh.data_clump_size);
    write_be32(buf + HFSPLUS_VH_OFF_NEXT_CNID,    g_vh.next_catalog_id);
    write_be32(buf + HFSPLUS_VH_OFF_WRITE_COUNT,  g_vh.write_count);
    write_be32(buf + HFSPLUS_VH_OFF_ENC_BITMAP,      g_vh.encodings_bitmap_hi);
    write_be32(buf + HFSPLUS_VH_OFF_ENC_BITMAP + 4u, g_vh.encodings_bitmap_lo);
    for (i = 0u; i < 8u; i++) {
        write_be32(buf + HFSPLUS_VH_OFF_FINDER_INFO + (i * 4u), g_vh.finder_info[i]);
    }
    encode_fork_internal(&g_vh.allocation_file, buf + HFSPLUS_VH_OFF_ALLOC_FILE);
    encode_fork_internal(&g_vh.extents_file,    buf + HFSPLUS_VH_OFF_EXTENTS_FILE);
    encode_fork_internal(&g_vh.catalog_file,    buf + HFSPLUS_VH_OFF_CATALOG_FILE);
    encode_fork_internal(&g_vh.attributes_file, buf + HFSPLUS_VH_OFF_ATTRS_FILE);
    encode_fork_internal(&g_vh.startup_file,    buf + HFSPLUS_VH_OFF_STARTUP_FILE);
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_vh_init_default(uint32_t is_hfsx, uint32_t block_size,
                                             uint32_t total_blocks, uint32_t mac_now) {
    if (block_size < 512u || !is_power_of_two(block_size)) {
        return HFSPLUS_ERR_BLOCK_SIZE;
    }
    hfsp_zero(&g_vh, sizeof(g_vh));
    g_vh.signature            = is_hfsx ? HFSPLUS_SIG_HFSX : HFSPLUS_SIG_HFSPLUS;
    g_vh.version              = is_hfsx ? HFSX_VERSION : HFSPLUS_VERSION;
    g_vh.attributes           = HFSPLUS_ATTR_UNMOUNTED;
    g_vh.last_mounted_version = 0x31302E30u; /* "10.0" */
    g_vh.create_date          = mac_now;
    g_vh.modify_date          = mac_now;
    g_vh.checked_date         = mac_now;
    g_vh.block_size           = block_size;
    g_vh.total_blocks         = total_blocks;
    g_vh.free_blocks          = total_blocks;
    g_vh.next_allocation      = 0u;
    g_vh.rsrc_clump_size      = block_size * 4u;
    g_vh.data_clump_size      = block_size * 4u;
    g_vh.next_catalog_id      = 16u; /* kHFSFirstUserCatalogNodeID */
    g_vh.write_count          = 1u;
    g_vh.encodings_bitmap_lo  = 1u; /* MacRoman bit 0 */
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_vh_set_fork(uint32_t fork_idx, uint32_t logical_hi,
                                         uint32_t logical_lo, uint32_t clump_size,
                                         uint32_t total_blocks, uint32_t start_block,
                                         uint32_t block_count) {
    hfsplus_fork_t *f = select_vh_fork(fork_idx);
    if (!f) {
        return HFSPLUS_ERR_BOUNDS;
    }
    hfsp_zero(f, sizeof(*f));
    f->logical_size_hi        = logical_hi;
    f->logical_size_lo        = logical_lo;
    f->clump_size             = clump_size;
    f->total_blocks           = total_blocks;
    f->extents[0].start_block = start_block;
    f->extents[0].block_count = block_count;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_vh_get_fork_offset(uint32_t fork_idx) {
    return fork_offset_in_vh(fork_idx);
}

WASM_EXPORT uint32_t hfsplus_vh_get_fork_logical_hi(uint32_t fork_idx) {
    hfsplus_fork_t *f = select_vh_fork(fork_idx);
    return f ? f->logical_size_hi : 0u;
}

WASM_EXPORT uint32_t hfsplus_vh_get_fork_logical_lo(uint32_t fork_idx) {
    hfsplus_fork_t *f = select_vh_fork(fork_idx);
    return f ? f->logical_size_lo : 0u;
}

WASM_EXPORT uint32_t hfsplus_vh_get_fork_total_blocks(uint32_t fork_idx) {
    hfsplus_fork_t *f = select_vh_fork(fork_idx);
    return f ? f->total_blocks : 0u;
}

WASM_EXPORT uint32_t hfsplus_vh_get_fork_extent_blocks(uint32_t fork_idx) {
    hfsplus_fork_t *f = select_vh_fork(fork_idx);
    return f ? fork_extent_blocks_internal(f) : 0u;
}

WASM_EXPORT uint32_t hfsplus_vh_get_signature(void)       { return g_vh.signature; }
WASM_EXPORT uint32_t hfsplus_vh_get_version(void)         { return g_vh.version; }
WASM_EXPORT uint32_t hfsplus_vh_get_attributes(void)      { return g_vh.attributes; }
WASM_EXPORT uint32_t hfsplus_vh_get_last_mounted(void)    { return g_vh.last_mounted_version; }
WASM_EXPORT uint32_t hfsplus_vh_get_journal_block(void)   { return g_vh.journal_info_block; }
WASM_EXPORT uint32_t hfsplus_vh_get_create_date(void)     { return g_vh.create_date; }
WASM_EXPORT uint32_t hfsplus_vh_get_modify_date(void)     { return g_vh.modify_date; }
WASM_EXPORT uint32_t hfsplus_vh_get_backup_date(void)     { return g_vh.backup_date; }
WASM_EXPORT uint32_t hfsplus_vh_get_checked_date(void)    { return g_vh.checked_date; }
WASM_EXPORT uint32_t hfsplus_vh_get_file_count(void)      { return g_vh.file_count; }
WASM_EXPORT uint32_t hfsplus_vh_get_folder_count(void)    { return g_vh.folder_count; }
WASM_EXPORT uint32_t hfsplus_vh_get_block_size(void)      { return g_vh.block_size; }
WASM_EXPORT uint32_t hfsplus_vh_get_total_blocks(void)    { return g_vh.total_blocks; }
WASM_EXPORT uint32_t hfsplus_vh_get_free_blocks(void)     { return g_vh.free_blocks; }
WASM_EXPORT uint32_t hfsplus_vh_get_next_allocation(void) { return g_vh.next_allocation; }
WASM_EXPORT uint32_t hfsplus_vh_get_rsrc_clump(void)      { return g_vh.rsrc_clump_size; }
WASM_EXPORT uint32_t hfsplus_vh_get_data_clump(void)      { return g_vh.data_clump_size; }
WASM_EXPORT uint32_t hfsplus_vh_get_next_cnid(void)       { return g_vh.next_catalog_id; }
WASM_EXPORT uint32_t hfsplus_vh_get_write_count(void)     { return g_vh.write_count; }
WASM_EXPORT uint32_t hfsplus_vh_get_enc_bitmap_hi(void)   { return g_vh.encodings_bitmap_hi; }
WASM_EXPORT uint32_t hfsplus_vh_get_enc_bitmap_lo(void)   { return g_vh.encodings_bitmap_lo; }
WASM_EXPORT uint32_t hfsplus_vh_is_hfsx(void)             { return (g_vh.signature == HFSPLUS_SIG_HFSX) ? 1u : 0u; }
WASM_EXPORT uint32_t hfsplus_vh_is_journaled(void)        { return (g_vh.attributes & HFSPLUS_ATTR_JOURNALED) ? 1u : 0u; }

/* ---- B-Tree Node Descriptor (14 bytes) codec ---- */

INTERNAL uint32_t is_valid_bt_node_kind(uint32_t kind) {
    return (kind == HFSPLUS_BT_NODE_LEAF)   ||
           (kind == HFSPLUS_BT_NODE_INDEX)  ||
           (kind == HFSPLUS_BT_NODE_HEADER) ||
           (kind == HFSPLUS_BT_NODE_MAP);
}

WASM_EXPORT uint32_t hfsplus_bt_node_desc_decode(const uint8_t *buf, uint32_t len) {
    uint32_t kind;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_NODE_DESC_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    kind = (uint32_t)buf[8];
    if (!is_valid_bt_node_kind(kind)) {
        return HFSPLUS_ERR_NODE_KIND;
    }
    g_bt_desc.f_link      = read_be32(buf + 0u);
    g_bt_desc.b_link      = read_be32(buf + 4u);
    g_bt_desc.kind        = kind;
    g_bt_desc.height      = (uint32_t)buf[9];
    g_bt_desc.num_records = read_be16(buf + 10u);
    g_bt_desc.reserved    = read_be16(buf + 12u);
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_node_desc_encode(uint8_t *buf, uint32_t len) {
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_NODE_DESC_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    if (!is_valid_bt_node_kind(g_bt_desc.kind)) {
        return HFSPLUS_ERR_NODE_KIND;
    }
    write_be32(buf + 0u,  g_bt_desc.f_link);
    write_be32(buf + 4u,  g_bt_desc.b_link);
    buf[8] = (uint8_t)(g_bt_desc.kind & 0xFFu);
    buf[9] = (uint8_t)(g_bt_desc.height & 0xFFu);
    write_be16(buf + 10u, g_bt_desc.num_records);
    write_be16(buf + 12u, g_bt_desc.reserved);
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_node_desc_set(uint32_t f_link, uint32_t b_link,
                                              uint8_t kind, uint8_t height,
                                              uint32_t num_records, uint32_t reserved) {
    if (!is_valid_bt_node_kind((uint32_t)kind)) {
        return HFSPLUS_ERR_NODE_KIND;
    }
    g_bt_desc.f_link      = f_link;
    g_bt_desc.b_link      = b_link;
    g_bt_desc.kind        = (uint32_t)kind;
    g_bt_desc.height      = (uint32_t)height;
    g_bt_desc.num_records = num_records & 0xFFFFu;
    g_bt_desc.reserved    = reserved & 0xFFFFu;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_desc_get_flink(void)       { return g_bt_desc.f_link; }
WASM_EXPORT uint32_t hfsplus_bt_desc_get_blink(void)       { return g_bt_desc.b_link; }
WASM_EXPORT uint32_t hfsplus_bt_desc_get_kind(void)        { return g_bt_desc.kind; }
WASM_EXPORT uint32_t hfsplus_bt_desc_get_height(void)      { return g_bt_desc.height; }
WASM_EXPORT uint32_t hfsplus_bt_desc_get_num_records(void) { return g_bt_desc.num_records; }
WASM_EXPORT uint32_t hfsplus_bt_desc_get_reserved(void)    { return g_bt_desc.reserved; }

/* ---- B-Tree Header Record (106 bytes) codec ---- */

WASM_EXPORT uint32_t hfsplus_bt_header_decode(const uint8_t *buf, uint32_t len) {
    uint32_t node_size;
    uint32_t i;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_HEADER_REC_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    node_size = read_be16(buf + 18u);
    if (node_size < 512u || !is_power_of_two(node_size)) {
        return HFSPLUS_ERR_NODE_SIZE;
    }
    g_bt_hdr.tree_depth       = read_be16(buf + 0u);
    g_bt_hdr.root_node        = read_be32(buf + 2u);
    g_bt_hdr.leaf_records     = read_be32(buf + 6u);
    g_bt_hdr.first_leaf_node  = read_be32(buf + 10u);
    g_bt_hdr.last_leaf_node   = read_be32(buf + 14u);
    g_bt_hdr.node_size        = node_size;
    g_bt_hdr.max_key_length   = read_be16(buf + 20u);
    g_bt_hdr.total_nodes      = read_be32(buf + 22u);
    g_bt_hdr.free_nodes       = read_be32(buf + 26u);
    g_bt_hdr.reserved1        = read_be16(buf + 30u);
    g_bt_hdr.clump_size       = read_be32(buf + 32u);
    g_bt_hdr.btree_type       = (uint32_t)buf[36];
    g_bt_hdr.key_compare_type = (uint32_t)buf[37];
    g_bt_hdr.attributes       = read_be32(buf + 38u);
    for (i = 0u; i < 16u; i++) {
        g_bt_hdr.reserved3[i] = read_be32(buf + 42u + (i * 4u));
    }
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_header_encode(uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_HEADER_REC_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    if (g_bt_hdr.node_size < 512u || !is_power_of_two(g_bt_hdr.node_size)) {
        return HFSPLUS_ERR_NODE_SIZE;
    }
    hfsp_zero(buf, HFSPLUS_BT_HEADER_REC_SIZE);
    write_be16(buf + 0u,  g_bt_hdr.tree_depth);
    write_be32(buf + 2u,  g_bt_hdr.root_node);
    write_be32(buf + 6u,  g_bt_hdr.leaf_records);
    write_be32(buf + 10u, g_bt_hdr.first_leaf_node);
    write_be32(buf + 14u, g_bt_hdr.last_leaf_node);
    write_be16(buf + 18u, g_bt_hdr.node_size);
    write_be16(buf + 20u, g_bt_hdr.max_key_length);
    write_be32(buf + 22u, g_bt_hdr.total_nodes);
    write_be32(buf + 26u, g_bt_hdr.free_nodes);
    write_be16(buf + 30u, g_bt_hdr.reserved1);
    write_be32(buf + 32u, g_bt_hdr.clump_size);
    buf[36] = (uint8_t)(g_bt_hdr.btree_type & 0xFFu);
    buf[37] = (uint8_t)(g_bt_hdr.key_compare_type & 0xFFu);
    write_be32(buf + 38u, g_bt_hdr.attributes);
    for (i = 0u; i < 16u; i++) {
        write_be32(buf + 42u + (i * 4u), g_bt_hdr.reserved3[i]);
    }
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_header_set(uint32_t tree_depth, uint32_t root_node,
                                           uint32_t leaf_records, uint32_t first_leaf,
                                           uint32_t last_leaf, uint32_t node_size,
                                           uint32_t max_key_len, uint32_t total_nodes,
                                           uint32_t free_nodes, uint32_t clump_size,
                                           uint8_t btree_type, uint8_t key_cmp_type,
                                           uint32_t attributes) {
    if (node_size < 512u || !is_power_of_two(node_size)) {
        return HFSPLUS_ERR_NODE_SIZE;
    }
    hfsp_zero(&g_bt_hdr, sizeof(g_bt_hdr));
    g_bt_hdr.tree_depth       = tree_depth & 0xFFFFu;
    g_bt_hdr.root_node        = root_node;
    g_bt_hdr.leaf_records     = leaf_records;
    g_bt_hdr.first_leaf_node  = first_leaf;
    g_bt_hdr.last_leaf_node   = last_leaf;
    g_bt_hdr.node_size        = node_size;
    g_bt_hdr.max_key_length   = max_key_len & 0xFFFFu;
    g_bt_hdr.total_nodes      = total_nodes;
    g_bt_hdr.free_nodes       = free_nodes;
    g_bt_hdr.clump_size       = clump_size;
    g_bt_hdr.btree_type       = (uint32_t)btree_type;
    g_bt_hdr.key_compare_type = (uint32_t)key_cmp_type;
    g_bt_hdr.attributes       = attributes;
    return HFSPLUS_OK;
}

WASM_EXPORT uint32_t hfsplus_bt_hdr_get_tree_depth(void)     { return g_bt_hdr.tree_depth; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_root_node(void)      { return g_bt_hdr.root_node; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_leaf_records(void)   { return g_bt_hdr.leaf_records; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_first_leaf(void)     { return g_bt_hdr.first_leaf_node; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_last_leaf(void)      { return g_bt_hdr.last_leaf_node; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_node_size(void)      { return g_bt_hdr.node_size; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_max_key_len(void)    { return g_bt_hdr.max_key_length; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_total_nodes(void)    { return g_bt_hdr.total_nodes; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_free_nodes(void)     { return g_bt_hdr.free_nodes; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_clump_size(void)     { return g_bt_hdr.clump_size; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_btree_type(void)     { return g_bt_hdr.btree_type; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_key_cmp_type(void)   { return g_bt_hdr.key_compare_type; }
WASM_EXPORT uint32_t hfsplus_bt_hdr_get_attributes(void)     { return g_bt_hdr.attributes; }

/* Combined header node helper: descriptor (14 B) + header record (106 B) = 120 B */
WASM_EXPORT uint32_t hfsplus_bt_header_node_decode(const uint8_t *buf, uint32_t len) {
    uint32_t err;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_HEADER_MIN_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    err = hfsplus_bt_node_desc_decode(buf, HFSPLUS_BT_NODE_DESC_SIZE);
    if (err != HFSPLUS_OK) {
        return err;
    }
    if (g_bt_desc.kind != HFSPLUS_BT_NODE_HEADER) {
        return HFSPLUS_ERR_NODE_KIND;
    }
    return hfsplus_bt_header_decode(buf + HFSPLUS_BT_NODE_DESC_SIZE,
                                    HFSPLUS_BT_HEADER_REC_SIZE);
}

WASM_EXPORT uint32_t hfsplus_bt_header_node_encode(uint8_t *buf, uint32_t len) {
    uint32_t err;
    if (!buf) {
        return HFSPLUS_ERR_NULL;
    }
    if (len < HFSPLUS_BT_HEADER_MIN_SIZE) {
        return HFSPLUS_ERR_BOUNDS;
    }
    if (g_bt_desc.kind != HFSPLUS_BT_NODE_HEADER) {
        return HFSPLUS_ERR_NODE_KIND;
    }
    err = hfsplus_bt_node_desc_encode(buf, HFSPLUS_BT_NODE_DESC_SIZE);
    if (err != HFSPLUS_OK) {
        return err;
    }
    return hfsplus_bt_header_encode(buf + HFSPLUS_BT_NODE_DESC_SIZE,
                                    HFSPLUS_BT_HEADER_REC_SIZE);
}
