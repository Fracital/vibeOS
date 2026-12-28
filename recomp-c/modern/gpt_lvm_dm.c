/*
 * Standalone freestanding wasm32 Linux storage metadata wire codec:
 * - LVM2 LABEL_HEADER (32B at sector 0..3), PV_HEADER (UUID, device size,
 *   data_areas and metadata_areas lists), and MDA_HEADER (512B + raw_locns)
 *   with LVM2 CRC-32 (reflected poly 0xEDB88320, init 0xF597A6CF, no final XOR)
 * - Linux mdadm RAID superblock 1.2 (magic 0xA92B4EFC, major_version=1,
 *   feature_map, pad0, set_uuid, set_name, ctime, level, layout, size,
 *   chunksize, raid_disks, dev_number, device_uuid, dev_roles, sb_csum)
 * - LUKS2 binary header (primary "LUKS\xba\xbe" / secondary "SKUL\xba\xbe",
 *   big-endian version=2, hdr_size, seqid, label, csum_alg, salt, subsystem,
 *   hdr_offset, zero padding, uuid, csum) with optional SHA-256 checksum
 *
 * Build constraints:
 * - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports (-fno-builtin + volatile loops).
 * - Use uint8_t / uint32_t for exported ABI parameters (avoid signext i8).
 * - Avoid 64-bit arithmetic that could trigger __multi3.
 * - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- ABI and format constants ---- */

#define GPT_LVM_DM_ABI_VERSION  0x00010000u

#define SECTOR_SIZE             512u
#define LVM2_LABEL_SCAN_SECTORS 4u
#define LVM2_LABEL_SCAN_SIZE    (SECTOR_SIZE * LVM2_LABEL_SCAN_SECTORS)
#define LVM2_LABEL_HDR_SIZE     32u
#define LVM2_LABEL_CRC_OFFSET   20u
#define LVM2_LABEL_CRC_INIT     0xF597A6CFu
#define LVM2_ID_LEN             32u
#define LVM2_TYPE_LEN           8u
#define LVM2_MAX_AREAS          16u
#define LVM2_MDA_HDR_SIZE       512u
#define LVM2_MDA_MAGIC_LEN      16u
#define LVM2_MDA_VERSION        1u
#define LVM2_MDA_RAW_LOCN_OFF   40u
#define LVM2_MDA_RAW_LOCN_SIZE  24u
#define LVM2_MAX_RAW_LOCNS      16u

#define MD_SB_MAGIC             0xA92B4EFCu
#define MD_SB_MAJOR_1           1u
#define MD_SB_FIXED_SIZE        256u
#define MD_SB_CSUM_OFFSET       0xD8u
#define MD_SB_UUID_LEN          16u
#define MD_SB_NAME_LEN          32u
#define MD_SB_MAX_DISKS         64u
#define MD_SB_BUF_SIZE          (MD_SB_FIXED_SIZE + MD_SB_MAX_DISKS * 2u)

#define LUKS2_HDR_SIZE_BIN      4096u
#define LUKS2_MAGIC_LEN         6u
#define LUKS2_VERSION           2u
#define LUKS2_LABEL_LEN         48u
#define LUKS2_CSUM_ALG_LEN      32u
#define LUKS2_SALT_LEN          64u
#define LUKS2_SUBSYSTEM_LEN     48u
#define LUKS2_PAD1_OFFSET       0xE0u
#define LUKS2_PAD1_LEN          184u
#define LUKS2_UUID_OFFSET       0x198u
#define LUKS2_UUID_LEN          40u
#define LUKS2_CSUM_OFFSET       0x1C0u
#define LUKS2_CSUM_LEN          64u
#define LUKS2_PAD2_OFFSET       0x200u
#define LUKS2_PAD2_LEN          3584u

/* Status / error codes */
#define ST_OK                   0u
#define ST_ERR_NULL             1u
#define ST_ERR_TOO_SHORT        2u
#define ST_ERR_BAD_MAGIC        3u
#define ST_ERR_BAD_VERSION      4u
#define ST_ERR_BAD_CRC          5u
#define ST_ERR_BAD_OFFSET       6u
#define ST_ERR_BAD_SIZE         7u
#define ST_ERR_BAD_PADDING      8u
#define ST_ERR_OVERFLOW         9u
#define ST_ERR_NOT_FOUND        10u
#define ST_ERR_UNSUPPORTED      11u

/* ---- Low-level freestanding byte and endian helpers ---- */

INTERNAL void zero_bytes(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL uint32_t bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL uint32_t bytes_all_zero(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (buf[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           ((uint32_t)p[3]);
}

INTERNAL void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

INTERNAL void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint32_t cstr_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

/* ---- Shared static scratch / parsed state buffers ---- */

static uint8_t g_work_buf[4096];

/* LVM2 parsed state */
typedef struct {
    uint32_t sector_lo;
    uint32_t sector_hi;
    uint32_t crc_xl;
    uint32_t computed_crc;
    uint32_t offset_xl;
    uint8_t  id[LVM2_TYPE_LEN];
    uint8_t  type[LVM2_TYPE_LEN];
    uint32_t sector_index;
} lvm2_label_state_t;

typedef struct {
    uint32_t off_lo;
    uint32_t off_hi;
    uint32_t size_lo;
    uint32_t size_hi;
} lvm2_disk_locn_t;

typedef struct {
    uint8_t          pv_uuid[LVM2_ID_LEN];
    uint32_t         device_size_lo;
    uint32_t         device_size_hi;
    uint32_t         data_area_count;
    lvm2_disk_locn_t data_areas[LVM2_MAX_AREAS];
    uint32_t         mda_area_count;
    lvm2_disk_locn_t mda_areas[LVM2_MAX_AREAS];
} lvm2_pv_state_t;

typedef struct {
    uint32_t off_lo;
    uint32_t off_hi;
    uint32_t size_lo;
    uint32_t size_hi;
    uint32_t checksum;
    uint32_t flags;
} lvm2_raw_locn_t;

typedef struct {
    uint32_t        checksum_xl;
    uint32_t        computed_crc;
    uint32_t        version;
    uint32_t        start_lo;
    uint32_t        start_hi;
    uint32_t        size_lo;
    uint32_t        size_hi;
    uint32_t        raw_locn_count;
    lvm2_raw_locn_t raw_locns[LVM2_MAX_RAW_LOCNS];
} lvm2_mda_state_t;

/* mdadm 1.2 parsed state */
typedef struct {
    uint32_t magic;
    uint32_t major_version;
    uint32_t feature_map;
    uint32_t pad0;
    uint8_t  set_uuid[MD_SB_UUID_LEN];
    uint8_t  set_name[MD_SB_NAME_LEN];
    uint32_t ctime_lo;
    uint32_t ctime_hi;
    uint32_t level;
    uint32_t layout;
    uint32_t size_lo;
    uint32_t size_hi;
    uint32_t chunksize;
    uint32_t raid_disks;
    uint32_t bitmap_offset;
    uint32_t new_level;
    uint32_t reshape_pos_lo;
    uint32_t reshape_pos_hi;
    uint32_t delta_disks;
    uint32_t new_layout;
    uint32_t new_chunk;
    uint32_t new_offset;
    uint32_t data_offset_lo;
    uint32_t data_offset_hi;
    uint32_t data_size_lo;
    uint32_t data_size_hi;
    uint32_t super_offset_lo;
    uint32_t super_offset_hi;
    uint32_t recovery_offset_lo;
    uint32_t recovery_offset_hi;
    uint32_t dev_number;
    uint32_t cnt_corrected_read;
    uint8_t  device_uuid[MD_SB_UUID_LEN];
    uint8_t  devflags;
    uint8_t  bblog_shift;
    uint16_t bblog_size;
    uint32_t bblog_offset;
    uint32_t utime_lo;
    uint32_t utime_hi;
    uint32_t events_lo;
    uint32_t events_hi;
    uint32_t resync_offset_lo;
    uint32_t resync_offset_hi;
    uint32_t sb_csum;
    uint32_t computed_csum;
    uint32_t max_dev;
    uint16_t dev_roles[MD_SB_MAX_DISKS];
} md_sb1_state_t;

/* LUKS2 parsed state */
typedef struct {
    uint8_t  magic[LUKS2_MAGIC_LEN];
    uint32_t is_secondary;
    uint32_t version;
    uint32_t hdr_size_hi;
    uint32_t hdr_size_lo;
    uint32_t seqid_hi;
    uint32_t seqid_lo;
    uint8_t  label[LUKS2_LABEL_LEN];
    uint8_t  csum_alg[LUKS2_CSUM_ALG_LEN];
    uint8_t  salt[LUKS2_SALT_LEN];
    uint8_t  subsystem[LUKS2_SUBSYSTEM_LEN];
    uint32_t hdr_offset_hi;
    uint32_t hdr_offset_lo;
    uint8_t  uuid[LUKS2_UUID_LEN];
    uint8_t  csum[LUKS2_CSUM_LEN];
} luks2_hdr_state_t;

static lvm2_label_state_t g_lvm_label;
static lvm2_pv_state_t    g_lvm_pv;
static lvm2_mda_state_t   g_lvm_mda;
static md_sb1_state_t     g_md_sb;
static luks2_hdr_state_t  g_luks2;

static const uint8_t g_lvm2_label_id[LVM2_TYPE_LEN] = {
    'L', 'A', 'B', 'E', 'L', 'O', 'N', 'E'
};
static const uint8_t g_lvm2_label_type[LVM2_TYPE_LEN] = {
    'L', 'V', 'M', '2', ' ', '0', '0', '1'
};
static const uint8_t g_lvm2_mda_magic[LVM2_MDA_MAGIC_LEN] = {
    0x20u, 0x4Cu, 0x56u, 0x4Du, 0x32u, 0x20u, 0x78u, 0x5Bu,
    0x35u, 0x41u, 0x25u, 0x72u, 0x30u, 0x4Eu, 0x2Au, 0x3Eu
};
static const uint8_t g_luks2_magic_primary[LUKS2_MAGIC_LEN] = {
    'L', 'U', 'K', 'S', 0xBAu, 0xBEu
};
static const uint8_t g_luks2_magic_secondary[LUKS2_MAGIC_LEN] = {
    'S', 'K', 'U', 'L', 0xBAu, 0xBEu
};

/* ---- LVM2 CRC-32 (reflected poly 0xEDB88320, nibble table, no final XOR) ---- */

static const uint32_t g_lvm_crctab[16] = {
    0x00000000u, 0x1DB71064u, 0x3B6E20C8u, 0x26D930ACu,
    0x76DC4190u, 0x6B6B51F4u, 0x4DB26158u, 0x5005713Cu,
    0xEDB88320u, 0xF00F9344u, 0xD6D6A3E8u, 0xCB61B38Cu,
    0x9B64C2B0u, 0x86D3D2D4u, 0xA00AE278u, 0xBDBDF21Cu
};

WASM_EXPORT uint32_t gpt_lvm_dm_abi_version(void) {
    return GPT_LVM_DM_ABI_VERSION;
}

WASM_EXPORT uint32_t gpt_lvm_dm_get_work_buf(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT uint32_t gpt_lvm_dm_work_buf_size(void) {
    return (uint32_t)sizeof(g_work_buf);
}

WASM_EXPORT uint32_t lvm2_calc_crc(uint32_t initial, const uint8_t *buf, uint32_t len) {
    uint32_t crc = initial;
    uint32_t i;
    if (buf == NULL) {
        return initial;
    }
    for (i = 0u; i < len; i++) {
        crc ^= (uint32_t)buf[i];
        crc = (crc >> 4) ^ g_lvm_crctab[crc & 0x0Fu];
        crc = (crc >> 4) ^ g_lvm_crctab[crc & 0x0Fu];
    }
    return crc;
}

/* ---- LVM2 LABEL_HEADER encode / decode / verify / scan ---- */

WASM_EXPORT uint32_t lvm2_label_encode(
    uint8_t *sector_buf,
    uint32_t sector_len,
    uint32_t sector_lo,
    uint32_t sector_hi,
    uint32_t offset_xl
) {
    uint32_t crc;
    if (sector_buf == NULL) {
        return ST_ERR_NULL;
    }
    if (sector_len < SECTOR_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    if (offset_xl < LVM2_LABEL_HDR_SIZE || offset_xl >= sector_len) {
        return ST_ERR_BAD_OFFSET;
    }
    copy_bytes(sector_buf + 0, g_lvm2_label_id, LVM2_TYPE_LEN);
    write_le32(sector_buf + 8, sector_lo);
    write_le32(sector_buf + 12, sector_hi);
    write_le32(sector_buf + 16, 0u);
    write_le32(sector_buf + 20, offset_xl);
    copy_bytes(sector_buf + 24, g_lvm2_label_type, LVM2_TYPE_LEN);
    crc = lvm2_calc_crc(LVM2_LABEL_CRC_INIT,
                        sector_buf + LVM2_LABEL_CRC_OFFSET,
                        SECTOR_SIZE - LVM2_LABEL_CRC_OFFSET);
    write_le32(sector_buf + 16, crc);
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_label_decode(const uint8_t *sector_buf, uint32_t sector_len) {
    uint32_t crc;
    if (sector_buf == NULL) {
        return ST_ERR_NULL;
    }
    if (sector_len < SECTOR_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes((uint8_t *)&g_lvm_label, (uint32_t)sizeof(g_lvm_label));
    if (!bytes_equal(sector_buf + 0, g_lvm2_label_id, LVM2_TYPE_LEN)) {
        return ST_ERR_BAD_MAGIC;
    }
    if (!bytes_equal(sector_buf + 24, g_lvm2_label_type, LVM2_TYPE_LEN)) {
        return ST_ERR_BAD_VERSION;
    }
    copy_bytes(g_lvm_label.id, sector_buf + 0, LVM2_TYPE_LEN);
    g_lvm_label.sector_lo = read_le32(sector_buf + 8);
    g_lvm_label.sector_hi = read_le32(sector_buf + 12);
    g_lvm_label.crc_xl    = read_le32(sector_buf + 16);
    g_lvm_label.offset_xl = read_le32(sector_buf + 20);
    copy_bytes(g_lvm_label.type, sector_buf + 24, LVM2_TYPE_LEN);

    crc = lvm2_calc_crc(LVM2_LABEL_CRC_INIT,
                        sector_buf + LVM2_LABEL_CRC_OFFSET,
                        SECTOR_SIZE - LVM2_LABEL_CRC_OFFSET);
    g_lvm_label.computed_crc = crc;
    if (g_lvm_label.crc_xl != crc) {
        return ST_ERR_BAD_CRC;
    }
    if (g_lvm_label.offset_xl < LVM2_LABEL_HDR_SIZE || g_lvm_label.offset_xl >= SECTOR_SIZE) {
        return ST_ERR_BAD_OFFSET;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_label_verify(const uint8_t *sector_buf, uint32_t sector_len) {
    return lvm2_label_decode(sector_buf, sector_len);
}

WASM_EXPORT uint32_t lvm2_label_scan(const uint8_t *buf, uint32_t len) {
    uint32_t s;
    if (buf == NULL) {
        return ST_ERR_NULL;
    }
    if (len < SECTOR_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    for (s = 0u; s < LVM2_LABEL_SCAN_SECTORS; s++) {
        uint32_t off = s * SECTOR_SIZE;
        if (off + SECTOR_SIZE > len) {
            break;
        }
        if (lvm2_label_decode(buf + off, SECTOR_SIZE) == ST_OK) {
            g_lvm_label.sector_index = s;
            return ST_OK;
        }
    }
    return ST_ERR_NOT_FOUND;
}

WASM_EXPORT uint32_t lvm2_label_get_sector_lo(void)    { return g_lvm_label.sector_lo; }
WASM_EXPORT uint32_t lvm2_label_get_sector_hi(void)    { return g_lvm_label.sector_hi; }
WASM_EXPORT uint32_t lvm2_label_get_crc(void)          { return g_lvm_label.crc_xl; }
WASM_EXPORT uint32_t lvm2_label_get_computed_crc(void) { return g_lvm_label.computed_crc; }
WASM_EXPORT uint32_t lvm2_label_get_offset(void)       { return g_lvm_label.offset_xl; }
WASM_EXPORT uint32_t lvm2_label_get_sector_index(void) { return g_lvm_label.sector_index; }

/* ---- LVM2 PV_HEADER encode / decode ---- */

WASM_EXPORT uint32_t lvm2_pv_reset(void) {
    zero_bytes((uint8_t *)&g_lvm_pv, (uint32_t)sizeof(g_lvm_pv));
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_set_uuid(const uint8_t *uuid32, uint32_t len) {
    if (uuid32 == NULL) {
        return ST_ERR_NULL;
    }
    if (len > LVM2_ID_LEN) {
        len = LVM2_ID_LEN;
    }
    zero_bytes(g_lvm_pv.pv_uuid, LVM2_ID_LEN);
    copy_bytes(g_lvm_pv.pv_uuid, uuid32, len);
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_set_device_size(uint32_t lo, uint32_t hi) {
    g_lvm_pv.device_size_lo = lo;
    g_lvm_pv.device_size_hi = hi;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_add_data_area(uint32_t off_lo, uint32_t off_hi, uint32_t size_lo, uint32_t size_hi) {
    uint32_t idx = g_lvm_pv.data_area_count;
    if (idx >= LVM2_MAX_AREAS) {
        return ST_ERR_OVERFLOW;
    }
    g_lvm_pv.data_areas[idx].off_lo  = off_lo;
    g_lvm_pv.data_areas[idx].off_hi  = off_hi;
    g_lvm_pv.data_areas[idx].size_lo = size_lo;
    g_lvm_pv.data_areas[idx].size_hi = size_hi;
    g_lvm_pv.data_area_count = idx + 1u;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_add_mda_area(uint32_t off_lo, uint32_t off_hi, uint32_t size_lo, uint32_t size_hi) {
    uint32_t idx = g_lvm_pv.mda_area_count;
    if (idx >= LVM2_MAX_AREAS) {
        return ST_ERR_OVERFLOW;
    }
    g_lvm_pv.mda_areas[idx].off_lo  = off_lo;
    g_lvm_pv.mda_areas[idx].off_hi  = off_hi;
    g_lvm_pv.mda_areas[idx].size_lo = size_lo;
    g_lvm_pv.mda_areas[idx].size_hi = size_hi;
    g_lvm_pv.mda_area_count = idx + 1u;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_encode(uint8_t *out, uint32_t max_len, uint32_t *out_written) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t needed;
    if (out == NULL) {
        return ST_ERR_NULL;
    }
    needed = LVM2_ID_LEN + 8u +
             (g_lvm_pv.data_area_count + 1u) * 16u +
             (g_lvm_pv.mda_area_count + 1u) * 16u;
    if (max_len < needed) {
        return ST_ERR_TOO_SHORT;
    }
    copy_bytes(out + pos, g_lvm_pv.pv_uuid, LVM2_ID_LEN);
    pos += LVM2_ID_LEN;
    write_le32(out + pos, g_lvm_pv.device_size_lo);
    pos += 4u;
    write_le32(out + pos, g_lvm_pv.device_size_hi);
    pos += 4u;
    for (i = 0u; i < g_lvm_pv.data_area_count; i++) {
        write_le32(out + pos + 0, g_lvm_pv.data_areas[i].off_lo);
        write_le32(out + pos + 4, g_lvm_pv.data_areas[i].off_hi);
        write_le32(out + pos + 8, g_lvm_pv.data_areas[i].size_lo);
        write_le32(out + pos + 12, g_lvm_pv.data_areas[i].size_hi);
        pos += 16u;
    }
    zero_bytes(out + pos, 16u);
    pos += 16u;
    for (i = 0u; i < g_lvm_pv.mda_area_count; i++) {
        write_le32(out + pos + 0, g_lvm_pv.mda_areas[i].off_lo);
        write_le32(out + pos + 4, g_lvm_pv.mda_areas[i].off_hi);
        write_le32(out + pos + 8, g_lvm_pv.mda_areas[i].size_lo);
        write_le32(out + pos + 12, g_lvm_pv.mda_areas[i].size_hi);
        pos += 16u;
    }
    zero_bytes(out + pos, 16u);
    pos += 16u;
    if (out_written != NULL) {
        *out_written = pos;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_decode(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t terminated = 0u;
    if (buf == NULL) {
        return ST_ERR_NULL;
    }
    if (len < LVM2_ID_LEN + 8u + 32u) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes((uint8_t *)&g_lvm_pv, (uint32_t)sizeof(g_lvm_pv));
    copy_bytes(g_lvm_pv.pv_uuid, buf, LVM2_ID_LEN);
    pos += LVM2_ID_LEN;
    g_lvm_pv.device_size_lo = read_le32(buf + pos);
    pos += 4u;
    g_lvm_pv.device_size_hi = read_le32(buf + pos);
    pos += 4u;

    /* data_areas list */
    while (pos + 16u <= len) {
        uint32_t olo = read_le32(buf + pos + 0);
        uint32_t ohi = read_le32(buf + pos + 4);
        uint32_t slo = read_le32(buf + pos + 8);
        uint32_t shi = read_le32(buf + pos + 12);
        pos += 16u;
        if (olo == 0u && ohi == 0u && slo == 0u && shi == 0u) {
            terminated = 1u;
            break;
        }
        if (g_lvm_pv.data_area_count < LVM2_MAX_AREAS) {
            uint32_t idx = g_lvm_pv.data_area_count;
            g_lvm_pv.data_areas[idx].off_lo  = olo;
            g_lvm_pv.data_areas[idx].off_hi  = ohi;
            g_lvm_pv.data_areas[idx].size_lo = slo;
            g_lvm_pv.data_areas[idx].size_hi = shi;
            g_lvm_pv.data_area_count = idx + 1u;
        }
    }
    if (!terminated) {
        return ST_ERR_TOO_SHORT;
    }

    /* metadata_areas list */
    terminated = 0u;
    while (pos + 16u <= len) {
        uint32_t olo = read_le32(buf + pos + 0);
        uint32_t ohi = read_le32(buf + pos + 4);
        uint32_t slo = read_le32(buf + pos + 8);
        uint32_t shi = read_le32(buf + pos + 12);
        pos += 16u;
        if (olo == 0u && ohi == 0u && slo == 0u && shi == 0u) {
            terminated = 1u;
            break;
        }
        if (g_lvm_pv.mda_area_count < LVM2_MAX_AREAS) {
            uint32_t idx = g_lvm_pv.mda_area_count;
            g_lvm_pv.mda_areas[idx].off_lo  = olo;
            g_lvm_pv.mda_areas[idx].off_hi  = ohi;
            g_lvm_pv.mda_areas[idx].size_lo = slo;
            g_lvm_pv.mda_areas[idx].size_hi = shi;
            g_lvm_pv.mda_area_count = idx + 1u;
        }
    }
    if (!terminated) {
        return ST_ERR_TOO_SHORT;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_pv_get_uuid(uint8_t *out, uint32_t max_len) {
    uint32_t n = (max_len < LVM2_ID_LEN) ? max_len : LVM2_ID_LEN;
    if (out == NULL) {
        return 0u;
    }
    copy_bytes(out, g_lvm_pv.pv_uuid, n);
    return n;
}
WASM_EXPORT uint32_t lvm2_pv_get_device_size_lo(void) { return g_lvm_pv.device_size_lo; }
WASM_EXPORT uint32_t lvm2_pv_get_device_size_hi(void) { return g_lvm_pv.device_size_hi; }
WASM_EXPORT uint32_t lvm2_pv_get_data_area_count(void) { return g_lvm_pv.data_area_count; }
WASM_EXPORT uint32_t lvm2_pv_get_mda_area_count(void)  { return g_lvm_pv.mda_area_count; }

WASM_EXPORT uint32_t lvm2_pv_get_data_area_field(uint32_t idx, uint32_t field) {
    if (idx >= g_lvm_pv.data_area_count) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_lvm_pv.data_areas[idx].off_lo;
        case 1u: return g_lvm_pv.data_areas[idx].off_hi;
        case 2u: return g_lvm_pv.data_areas[idx].size_lo;
        case 3u: return g_lvm_pv.data_areas[idx].size_hi;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t lvm2_pv_get_mda_area_field(uint32_t idx, uint32_t field) {
    if (idx >= g_lvm_pv.mda_area_count) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_lvm_pv.mda_areas[idx].off_lo;
        case 1u: return g_lvm_pv.mda_areas[idx].off_hi;
        case 2u: return g_lvm_pv.mda_areas[idx].size_lo;
        case 3u: return g_lvm_pv.mda_areas[idx].size_hi;
        default: return 0u;
    }
}

/* ---- LVM2 MDA_HEADER encode / decode / verify ---- */

WASM_EXPORT uint32_t lvm2_mda_reset(void) {
    zero_bytes((uint8_t *)&g_lvm_mda, (uint32_t)sizeof(g_lvm_mda));
    g_lvm_mda.version = LVM2_MDA_VERSION;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_mda_set_geometry(uint32_t start_lo, uint32_t start_hi, uint32_t size_lo, uint32_t size_hi) {
    g_lvm_mda.start_lo = start_lo;
    g_lvm_mda.start_hi = start_hi;
    g_lvm_mda.size_lo  = size_lo;
    g_lvm_mda.size_hi  = size_hi;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_mda_add_raw_locn(
    uint32_t off_lo,
    uint32_t off_hi,
    uint32_t size_lo,
    uint32_t size_hi,
    uint32_t checksum,
    uint32_t flags
) {
    uint32_t idx = g_lvm_mda.raw_locn_count;
    if (idx >= LVM2_MAX_RAW_LOCNS) {
        return ST_ERR_OVERFLOW;
    }
    g_lvm_mda.raw_locns[idx].off_lo   = off_lo;
    g_lvm_mda.raw_locns[idx].off_hi   = off_hi;
    g_lvm_mda.raw_locns[idx].size_lo  = size_lo;
    g_lvm_mda.raw_locns[idx].size_hi  = size_hi;
    g_lvm_mda.raw_locns[idx].checksum = checksum;
    g_lvm_mda.raw_locns[idx].flags    = flags;
    g_lvm_mda.raw_locn_count = idx + 1u;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_mda_encode(uint8_t *out, uint32_t max_len) {
    uint32_t pos = LVM2_MDA_RAW_LOCN_OFF;
    uint32_t i;
    uint32_t crc;
    if (out == NULL) {
        return ST_ERR_NULL;
    }
    if (max_len < LVM2_MDA_HDR_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes(out, LVM2_MDA_HDR_SIZE);
    copy_bytes(out + 4, g_lvm2_mda_magic, LVM2_MDA_MAGIC_LEN);
    write_le32(out + 20, LVM2_MDA_VERSION);
    write_le32(out + 24, g_lvm_mda.start_lo);
    write_le32(out + 28, g_lvm_mda.start_hi);
    write_le32(out + 32, g_lvm_mda.size_lo);
    write_le32(out + 36, g_lvm_mda.size_hi);
    for (i = 0u; i < g_lvm_mda.raw_locn_count; i++) {
        if (pos + LVM2_MDA_RAW_LOCN_SIZE > LVM2_MDA_HDR_SIZE) {
            return ST_ERR_OVERFLOW;
        }
        write_le32(out + pos + 0, g_lvm_mda.raw_locns[i].off_lo);
        write_le32(out + pos + 4, g_lvm_mda.raw_locns[i].off_hi);
        write_le32(out + pos + 8, g_lvm_mda.raw_locns[i].size_lo);
        write_le32(out + pos + 12, g_lvm_mda.raw_locns[i].size_hi);
        write_le32(out + pos + 16, g_lvm_mda.raw_locns[i].checksum);
        write_le32(out + pos + 20, g_lvm_mda.raw_locns[i].flags);
        pos += LVM2_MDA_RAW_LOCN_SIZE;
    }
    crc = lvm2_calc_crc(LVM2_LABEL_CRC_INIT, out + 4, LVM2_MDA_HDR_SIZE - 4u);
    write_le32(out + 0, crc);
    g_lvm_mda.checksum_xl = crc;
    g_lvm_mda.computed_crc = crc;
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_mda_decode(const uint8_t *buf, uint32_t len) {
    uint32_t pos = LVM2_MDA_RAW_LOCN_OFF;
    uint32_t crc;
    if (buf == NULL) {
        return ST_ERR_NULL;
    }
    if (len < LVM2_MDA_HDR_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes((uint8_t *)&g_lvm_mda, (uint32_t)sizeof(g_lvm_mda));
    if (!bytes_equal(buf + 4, g_lvm2_mda_magic, LVM2_MDA_MAGIC_LEN)) {
        return ST_ERR_BAD_MAGIC;
    }
    g_lvm_mda.checksum_xl = read_le32(buf + 0);
    g_lvm_mda.version     = read_le32(buf + 20);
    g_lvm_mda.start_lo    = read_le32(buf + 24);
    g_lvm_mda.start_hi    = read_le32(buf + 28);
    g_lvm_mda.size_lo     = read_le32(buf + 32);
    g_lvm_mda.size_hi     = read_le32(buf + 36);
    crc = lvm2_calc_crc(LVM2_LABEL_CRC_INIT, buf + 4, LVM2_MDA_HDR_SIZE - 4u);
    g_lvm_mda.computed_crc = crc;
    if (g_lvm_mda.checksum_xl != crc) {
        return ST_ERR_BAD_CRC;
    }
    if (g_lvm_mda.version != LVM2_MDA_VERSION) {
        return ST_ERR_BAD_VERSION;
    }
    while (pos + LVM2_MDA_RAW_LOCN_SIZE <= LVM2_MDA_HDR_SIZE) {
        uint32_t olo = read_le32(buf + pos + 0);
        uint32_t ohi = read_le32(buf + pos + 4);
        uint32_t slo = read_le32(buf + pos + 8);
        uint32_t shi = read_le32(buf + pos + 12);
        uint32_t cs  = read_le32(buf + pos + 16);
        uint32_t fl  = read_le32(buf + pos + 20);
        pos += LVM2_MDA_RAW_LOCN_SIZE;
        if (olo == 0u && ohi == 0u && slo == 0u && shi == 0u) {
            break;
        }
        if (g_lvm_mda.raw_locn_count < LVM2_MAX_RAW_LOCNS) {
            uint32_t idx = g_lvm_mda.raw_locn_count;
            g_lvm_mda.raw_locns[idx].off_lo   = olo;
            g_lvm_mda.raw_locns[idx].off_hi   = ohi;
            g_lvm_mda.raw_locns[idx].size_lo  = slo;
            g_lvm_mda.raw_locns[idx].size_hi  = shi;
            g_lvm_mda.raw_locns[idx].checksum = cs;
            g_lvm_mda.raw_locns[idx].flags    = fl;
            g_lvm_mda.raw_locn_count = idx + 1u;
        }
    }
    return ST_OK;
}

WASM_EXPORT uint32_t lvm2_mda_get_checksum(void)        { return g_lvm_mda.checksum_xl; }
WASM_EXPORT uint32_t lvm2_mda_get_computed_crc(void)    { return g_lvm_mda.computed_crc; }
WASM_EXPORT uint32_t lvm2_mda_get_version(void)         { return g_lvm_mda.version; }
WASM_EXPORT uint32_t lvm2_mda_get_start_lo(void)        { return g_lvm_mda.start_lo; }
WASM_EXPORT uint32_t lvm2_mda_get_start_hi(void)        { return g_lvm_mda.start_hi; }
WASM_EXPORT uint32_t lvm2_mda_get_size_lo(void)         { return g_lvm_mda.size_lo; }
WASM_EXPORT uint32_t lvm2_mda_get_size_hi(void)         { return g_lvm_mda.size_hi; }
WASM_EXPORT uint32_t lvm2_mda_get_raw_locn_count(void)  { return g_lvm_mda.raw_locn_count; }

WASM_EXPORT uint32_t lvm2_mda_get_raw_locn_field(uint32_t idx, uint32_t field) {
    if (idx >= g_lvm_mda.raw_locn_count) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_lvm_mda.raw_locns[idx].off_lo;
        case 1u: return g_lvm_mda.raw_locns[idx].off_hi;
        case 2u: return g_lvm_mda.raw_locns[idx].size_lo;
        case 3u: return g_lvm_mda.raw_locns[idx].size_hi;
        case 4u: return g_lvm_mda.raw_locns[idx].checksum;
        case 5u: return g_lvm_mda.raw_locns[idx].flags;
        default: return 0u;
    }
}

/* ---- Linux mdadm RAID superblock 1.2 codec & checksum ---- */

WASM_EXPORT uint32_t md_sb1_calc_csum(const uint8_t *buf, uint32_t len) {
    uint32_t max_dev;
    uint32_t sb_size;
    uint32_t sum_lo = 0u;
    uint32_t sum_hi = 0u;
    uint32_t i;
    if (buf == NULL || len < MD_SB_FIXED_SIZE) {
        return 0u;
    }
    max_dev = read_le32(buf + 0xDC);
    sb_size = MD_SB_FIXED_SIZE + max_dev * 2u;
    if (sb_size > len) {
        sb_size = len;
    }
    for (i = 0u; i + 4u <= sb_size; i += 4u) {
        uint32_t w = (i == MD_SB_CSUM_OFFSET) ? 0u : read_le32(buf + i);
        uint32_t prev = sum_lo;
        sum_lo += w;
        if (sum_lo < prev) {
            sum_hi++;
        }
    }
    if ((sb_size & 3u) >= 2u) {
        uint32_t w = (uint32_t)read_le16(buf + (sb_size & ~3u));
        uint32_t prev = sum_lo;
        sum_lo += w;
        if (sum_lo < prev) {
            sum_hi++;
        }
    }
    /* Match Linux calc_sb_1_csum: single fold of high 32 into low 32 */
    return sum_lo + sum_hi;
}

WASM_EXPORT uint32_t md_sb1_reset(void) {
    uint32_t i;
    zero_bytes((uint8_t *)&g_md_sb, (uint32_t)sizeof(g_md_sb));
    g_md_sb.magic         = MD_SB_MAGIC;
    g_md_sb.major_version = MD_SB_MAJOR_1;
    g_md_sb.super_offset_lo = 8u; /* 1.2 default: sector 8 = 4096 bytes */
    for (i = 0u; i < MD_SB_MAX_DISKS; i++) {
        g_md_sb.dev_roles[i] = 0xFFFFu; /* spare / unused */
    }
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_set_field(uint32_t field, uint32_t value) {
    switch (field) {
        case 0u:  g_md_sb.feature_map = value; break;
        case 1u:  g_md_sb.ctime_lo = value; break;
        case 2u:  g_md_sb.ctime_hi = value; break;
        case 3u:  g_md_sb.level = value; break;
        case 4u:  g_md_sb.layout = value; break;
        case 5u:  g_md_sb.size_lo = value; break;
        case 6u:  g_md_sb.size_hi = value; break;
        case 7u:  g_md_sb.chunksize = value; break;
        case 8u:  g_md_sb.raid_disks = value; break;
        case 9u:  g_md_sb.data_offset_lo = value; break;
        case 10u: g_md_sb.data_offset_hi = value; break;
        case 11u: g_md_sb.data_size_lo = value; break;
        case 12u: g_md_sb.data_size_hi = value; break;
        case 13u: g_md_sb.super_offset_lo = value; break;
        case 14u: g_md_sb.super_offset_hi = value; break;
        case 15u: g_md_sb.dev_number = value; break;
        case 16u: g_md_sb.utime_lo = value; break;
        case 17u: g_md_sb.utime_hi = value; break;
        case 18u: g_md_sb.events_lo = value; break;
        case 19u: g_md_sb.events_hi = value; break;
        case 20u:
            if (value > MD_SB_MAX_DISKS) {
                return ST_ERR_OVERFLOW;
            }
            g_md_sb.max_dev = value;
            break;
        default:
            return ST_ERR_UNSUPPORTED;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_set_set_uuid(const uint8_t *uuid16, uint32_t len) {
    if (uuid16 == NULL) {
        return ST_ERR_NULL;
    }
    if (len > MD_SB_UUID_LEN) {
        len = MD_SB_UUID_LEN;
    }
    zero_bytes(g_md_sb.set_uuid, MD_SB_UUID_LEN);
    copy_bytes(g_md_sb.set_uuid, uuid16, len);
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_set_device_uuid(const uint8_t *uuid16, uint32_t len) {
    if (uuid16 == NULL) {
        return ST_ERR_NULL;
    }
    if (len > MD_SB_UUID_LEN) {
        len = MD_SB_UUID_LEN;
    }
    zero_bytes(g_md_sb.device_uuid, MD_SB_UUID_LEN);
    copy_bytes(g_md_sb.device_uuid, uuid16, len);
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_set_name(const uint8_t *name, uint32_t len) {
    if (name == NULL) {
        return ST_ERR_NULL;
    }
    if (len > MD_SB_NAME_LEN) {
        len = MD_SB_NAME_LEN;
    }
    zero_bytes(g_md_sb.set_name, MD_SB_NAME_LEN);
    copy_bytes(g_md_sb.set_name, name, len);
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_set_dev_role(uint32_t idx, uint32_t role) {
    if (idx >= MD_SB_MAX_DISKS) {
        return ST_ERR_OVERFLOW;
    }
    g_md_sb.dev_roles[idx] = (uint16_t)(role & 0xFFFFu);
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_encode(uint8_t *out, uint32_t max_len, uint32_t *out_written) {
    uint32_t max_dev = g_md_sb.max_dev;
    uint32_t sb_size;
    uint32_t i;
    uint32_t csum;
    if (out == NULL) {
        return ST_ERR_NULL;
    }
    if (max_dev > MD_SB_MAX_DISKS) {
        return ST_ERR_OVERFLOW;
    }
    sb_size = MD_SB_FIXED_SIZE + max_dev * 2u;
    if (max_len < sb_size) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes(out, sb_size);
    write_le32(out + 0x00, MD_SB_MAGIC);
    write_le32(out + 0x04, MD_SB_MAJOR_1);
    write_le32(out + 0x08, g_md_sb.feature_map);
    write_le32(out + 0x0C, 0u);
    copy_bytes(out + 0x10, g_md_sb.set_uuid, MD_SB_UUID_LEN);
    copy_bytes(out + 0x20, g_md_sb.set_name, MD_SB_NAME_LEN);
    write_le32(out + 0x40, g_md_sb.ctime_lo);
    write_le32(out + 0x44, g_md_sb.ctime_hi);
    write_le32(out + 0x48, g_md_sb.level);
    write_le32(out + 0x4C, g_md_sb.layout);
    write_le32(out + 0x50, g_md_sb.size_lo);
    write_le32(out + 0x54, g_md_sb.size_hi);
    write_le32(out + 0x58, g_md_sb.chunksize);
    write_le32(out + 0x5C, g_md_sb.raid_disks);
    write_le32(out + 0x60, g_md_sb.bitmap_offset);
    write_le32(out + 0x64, g_md_sb.new_level);
    write_le32(out + 0x68, g_md_sb.reshape_pos_lo);
    write_le32(out + 0x6C, g_md_sb.reshape_pos_hi);
    write_le32(out + 0x70, g_md_sb.delta_disks);
    write_le32(out + 0x74, g_md_sb.new_layout);
    write_le32(out + 0x78, g_md_sb.new_chunk);
    write_le32(out + 0x7C, g_md_sb.new_offset);
    write_le32(out + 0x80, g_md_sb.data_offset_lo);
    write_le32(out + 0x84, g_md_sb.data_offset_hi);
    write_le32(out + 0x88, g_md_sb.data_size_lo);
    write_le32(out + 0x8C, g_md_sb.data_size_hi);
    write_le32(out + 0x90, g_md_sb.super_offset_lo);
    write_le32(out + 0x94, g_md_sb.super_offset_hi);
    write_le32(out + 0x98, g_md_sb.recovery_offset_lo);
    write_le32(out + 0x9C, g_md_sb.recovery_offset_hi);
    write_le32(out + 0xA0, g_md_sb.dev_number);
    write_le32(out + 0xA4, g_md_sb.cnt_corrected_read);
    copy_bytes(out + 0xA8, g_md_sb.device_uuid, MD_SB_UUID_LEN);
    out[0xB8] = g_md_sb.devflags;
    out[0xB9] = g_md_sb.bblog_shift;
    write_le16(out + 0xBA, g_md_sb.bblog_size);
    write_le32(out + 0xBC, g_md_sb.bblog_offset);
    write_le32(out + 0xC0, g_md_sb.utime_lo);
    write_le32(out + 0xC4, g_md_sb.utime_hi);
    write_le32(out + 0xC8, g_md_sb.events_lo);
    write_le32(out + 0xCC, g_md_sb.events_hi);
    write_le32(out + 0xD0, g_md_sb.resync_offset_lo);
    write_le32(out + 0xD4, g_md_sb.resync_offset_hi);
    write_le32(out + 0xD8, 0u);
    write_le32(out + 0xDC, max_dev);
    for (i = 0u; i < max_dev; i++) {
        write_le16(out + MD_SB_FIXED_SIZE + i * 2u, g_md_sb.dev_roles[i]);
    }
    csum = md_sb1_calc_csum(out, sb_size);
    write_le32(out + MD_SB_CSUM_OFFSET, csum);
    g_md_sb.sb_csum = csum;
    g_md_sb.computed_csum = csum;
    if (out_written != NULL) {
        *out_written = sb_size;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_decode(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t csum;
    uint32_t sb_size;
    if (buf == NULL) {
        return ST_ERR_NULL;
    }
    if (len < MD_SB_FIXED_SIZE) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes((uint8_t *)&g_md_sb, (uint32_t)sizeof(g_md_sb));
    g_md_sb.magic         = read_le32(buf + 0x00);
    g_md_sb.major_version = read_le32(buf + 0x04);
    if (g_md_sb.magic != MD_SB_MAGIC) {
        return ST_ERR_BAD_MAGIC;
    }
    if (g_md_sb.major_version != MD_SB_MAJOR_1) {
        return ST_ERR_BAD_VERSION;
    }
    g_md_sb.feature_map = read_le32(buf + 0x08);
    g_md_sb.pad0        = read_le32(buf + 0x0C);
    if (g_md_sb.pad0 != 0u) {
        return ST_ERR_BAD_PADDING;
    }
    copy_bytes(g_md_sb.set_uuid, buf + 0x10, MD_SB_UUID_LEN);
    copy_bytes(g_md_sb.set_name, buf + 0x20, MD_SB_NAME_LEN);
    g_md_sb.ctime_lo           = read_le32(buf + 0x40);
    g_md_sb.ctime_hi           = read_le32(buf + 0x44);
    g_md_sb.level              = read_le32(buf + 0x48);
    g_md_sb.layout             = read_le32(buf + 0x4C);
    g_md_sb.size_lo            = read_le32(buf + 0x50);
    g_md_sb.size_hi            = read_le32(buf + 0x54);
    g_md_sb.chunksize          = read_le32(buf + 0x58);
    g_md_sb.raid_disks         = read_le32(buf + 0x5C);
    g_md_sb.bitmap_offset      = read_le32(buf + 0x60);
    g_md_sb.new_level          = read_le32(buf + 0x64);
    g_md_sb.reshape_pos_lo     = read_le32(buf + 0x68);
    g_md_sb.reshape_pos_hi     = read_le32(buf + 0x6C);
    g_md_sb.delta_disks        = read_le32(buf + 0x70);
    g_md_sb.new_layout         = read_le32(buf + 0x74);
    g_md_sb.new_chunk          = read_le32(buf + 0x78);
    g_md_sb.new_offset         = read_le32(buf + 0x7C);
    g_md_sb.data_offset_lo     = read_le32(buf + 0x80);
    g_md_sb.data_offset_hi     = read_le32(buf + 0x84);
    g_md_sb.data_size_lo       = read_le32(buf + 0x88);
    g_md_sb.data_size_hi       = read_le32(buf + 0x8C);
    g_md_sb.super_offset_lo    = read_le32(buf + 0x90);
    g_md_sb.super_offset_hi    = read_le32(buf + 0x94);
    g_md_sb.recovery_offset_lo = read_le32(buf + 0x98);
    g_md_sb.recovery_offset_hi = read_le32(buf + 0x9C);
    g_md_sb.dev_number         = read_le32(buf + 0xA0);
    g_md_sb.cnt_corrected_read = read_le32(buf + 0xA4);
    copy_bytes(g_md_sb.device_uuid, buf + 0xA8, MD_SB_UUID_LEN);
    g_md_sb.devflags           = buf[0xB8];
    g_md_sb.bblog_shift        = buf[0xB9];
    g_md_sb.bblog_size         = read_le16(buf + 0xBA);
    g_md_sb.bblog_offset       = read_le32(buf + 0xBC);
    g_md_sb.utime_lo           = read_le32(buf + 0xC0);
    g_md_sb.utime_hi           = read_le32(buf + 0xC4);
    g_md_sb.events_lo          = read_le32(buf + 0xC8);
    g_md_sb.events_hi          = read_le32(buf + 0xCC);
    g_md_sb.resync_offset_lo   = read_le32(buf + 0xD0);
    g_md_sb.resync_offset_hi   = read_le32(buf + 0xD4);
    g_md_sb.sb_csum            = read_le32(buf + 0xD8);
    g_md_sb.max_dev            = read_le32(buf + 0xDC);

    if (g_md_sb.max_dev > MD_SB_MAX_DISKS) {
        return ST_ERR_OVERFLOW;
    }
    sb_size = MD_SB_FIXED_SIZE + g_md_sb.max_dev * 2u;
    if (len < sb_size) {
        return ST_ERR_TOO_SHORT;
    }
    for (i = 0u; i < g_md_sb.max_dev; i++) {
        g_md_sb.dev_roles[i] = read_le16(buf + MD_SB_FIXED_SIZE + i * 2u);
    }
    csum = md_sb1_calc_csum(buf, sb_size);
    g_md_sb.computed_csum = csum;
    if (g_md_sb.sb_csum != csum) {
        return ST_ERR_BAD_CRC;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t md_sb1_get_field(uint32_t field) {
    switch (field) {
        case 0u:  return g_md_sb.magic;
        case 1u:  return g_md_sb.major_version;
        case 2u:  return g_md_sb.feature_map;
        case 3u:  return g_md_sb.ctime_lo;
        case 4u:  return g_md_sb.ctime_hi;
        case 5u:  return g_md_sb.level;
        case 6u:  return g_md_sb.layout;
        case 7u:  return g_md_sb.size_lo;
        case 8u:  return g_md_sb.size_hi;
        case 9u:  return g_md_sb.chunksize;
        case 10u: return g_md_sb.raid_disks;
        case 11u: return g_md_sb.dev_number;
        case 12u: return g_md_sb.sb_csum;
        case 13u: return g_md_sb.computed_csum;
        case 14u: return g_md_sb.max_dev;
        case 15u: return g_md_sb.super_offset_lo;
        case 16u: return g_md_sb.data_offset_lo;
        case 17u: return g_md_sb.events_lo;
        default:  return 0u;
    }
}

WASM_EXPORT uint32_t md_sb1_get_name(uint8_t *out, uint32_t max_len) {
    uint32_t n = cstr_len_bounded(g_md_sb.set_name, MD_SB_NAME_LEN);
    if (out == NULL) {
        return 0u;
    }
    if (n > max_len) {
        n = max_len;
    }
    copy_bytes(out, g_md_sb.set_name, n);
    return n;
}

WASM_EXPORT uint32_t md_sb1_get_set_uuid(uint8_t *out, uint32_t max_len) {
    uint32_t n = (max_len < MD_SB_UUID_LEN) ? max_len : MD_SB_UUID_LEN;
    if (out == NULL) {
        return 0u;
    }
    copy_bytes(out, g_md_sb.set_uuid, n);
    return n;
}

WASM_EXPORT uint32_t md_sb1_get_dev_role(uint32_t idx) {
    if (idx >= g_md_sb.max_dev) {
        return 0xFFFFu;
    }
    return (uint32_t)g_md_sb.dev_roles[idx];
}

/* ---- Internal SHA-256 for LUKS2 binary header checksum ---- */

static const uint32_t g_sha256_k[64] = {
    0x428A2F98u, 0x71374491u, 0xB5C0FBCFu, 0xE9B5DBA5u,
    0x3956C25Bu, 0x59F111F1u, 0x923F82A4u, 0xAB1C5ED5u,
    0xD807AA98u, 0x12835B01u, 0x243185BEu, 0x550C7DC3u,
    0x72BE5D74u, 0x80DEB1FEu, 0x9BDC06A7u, 0xC19BF174u,
    0xE49B69C1u, 0xEFBE4786u, 0x0FC19DC6u, 0x240CA1CCu,
    0x2DE92C6Fu, 0x4A7484AAu, 0x5CB0A9DCu, 0x76F988DAu,
    0x983E5152u, 0xA831C66Du, 0xB00327C8u, 0xBF597FC7u,
    0xC6E00BF3u, 0xD5A79147u, 0x06CA6351u, 0x14292967u,
    0x27B70A85u, 0x2E1B2138u, 0x4D2C6DFCu, 0x53380D13u,
    0x650A7354u, 0x766A0ABBu, 0x81C2C92Eu, 0x92722C85u,
    0xA2BFE8A1u, 0xA81A664Bu, 0xC24B8B70u, 0xC76C51A3u,
    0xD192E819u, 0xD6990624u, 0xF40E3585u, 0x106AA070u,
    0x19A4C116u, 0x1E376C08u, 0x2748774Cu, 0x34B0BCB5u,
    0x391C0CB3u, 0x4ED8AA4Au, 0x5B9CCA4Fu, 0x682E6FF3u,
    0x748F82EEu, 0x78A5636Fu, 0x84C87814u, 0x8CC70208u,
    0x90BEFFFAu, 0xA4506CEBu, 0xBEF9A3F7u, 0xC67178F2u
};

static uint32_t g_sha_w[64];
static uint8_t  g_sha_blk[64];

INTERNAL uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL void sha256_compress(uint32_t st[8], const uint8_t block[64]) {
    uint32_t i, a, b, c, d, e, f, g, h;
    for (i = 0u; i < 16u; i++) {
        g_sha_w[i] = read_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; i++) {
        uint32_t s0 = rotr32(g_sha_w[i - 15u], 7u) ^ rotr32(g_sha_w[i - 15u], 18u) ^ (g_sha_w[i - 15u] >> 3);
        uint32_t s1 = rotr32(g_sha_w[i - 2u], 17u) ^ rotr32(g_sha_w[i - 2u], 19u) ^ (g_sha_w[i - 2u] >> 10);
        g_sha_w[i] = g_sha_w[i - 16u] + s0 + g_sha_w[i - 7u] + s1;
    }
    a = st[0]; b = st[1]; c = st[2]; d = st[3];
    e = st[4]; f = st[5]; g = st[6]; h = st[7];
    for (i = 0u; i < 64u; i++) {
        uint32_t S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + g_sha256_k[i] + g_sha_w[i];
        uint32_t S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    st[0] += a; st[1] += b; st[2] += c; st[3] += d;
    st[4] += e; st[5] += f; st[6] += g; st[7] += h;
}

typedef struct {
    uint32_t state[8];
    uint32_t bitlen_lo;
    uint32_t bitlen_hi;
    uint32_t buf_len;
} sha256_ctx_t;

static sha256_ctx_t g_sha_ctx;

INTERNAL void sha256_init(void) {
    g_sha_ctx.state[0] = 0x6A09E667u;
    g_sha_ctx.state[1] = 0xBB67AE85u;
    g_sha_ctx.state[2] = 0x3C6EF372u;
    g_sha_ctx.state[3] = 0xA54FF53Au;
    g_sha_ctx.state[4] = 0x510E527Fu;
    g_sha_ctx.state[5] = 0x9B05688Cu;
    g_sha_ctx.state[6] = 0x1F83D9ABu;
    g_sha_ctx.state[7] = 0x5BE0CD19u;
    g_sha_ctx.bitlen_lo = 0u;
    g_sha_ctx.bitlen_hi = 0u;
    g_sha_ctx.buf_len = 0u;
}

INTERNAL void sha256_update(const uint8_t *data, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        g_sha_blk[g_sha_ctx.buf_len++] = data[i];
        if (g_sha_ctx.buf_len == 64u) {
            uint32_t prev = g_sha_ctx.bitlen_lo;
            sha256_compress(g_sha_ctx.state, g_sha_blk);
            g_sha_ctx.bitlen_lo += 512u;
            if (g_sha_ctx.bitlen_lo < prev) {
                g_sha_ctx.bitlen_hi++;
            }
            g_sha_ctx.buf_len = 0u;
        }
    }
}

INTERNAL void sha256_final(uint8_t out[32]) {
    uint32_t i = g_sha_ctx.buf_len;
    uint32_t rem_bits = i << 3;
    uint32_t prev = g_sha_ctx.bitlen_lo;
    g_sha_ctx.bitlen_lo += rem_bits;
    if (g_sha_ctx.bitlen_lo < prev) {
        g_sha_ctx.bitlen_hi++;
    }
    g_sha_blk[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            g_sha_blk[i++] = 0u;
        }
        sha256_compress(g_sha_ctx.state, g_sha_blk);
        i = 0u;
    }
    while (i < 56u) {
        g_sha_blk[i++] = 0u;
    }
    write_be32(g_sha_blk + 56, g_sha_ctx.bitlen_hi);
    write_be32(g_sha_blk + 60, g_sha_ctx.bitlen_lo);
    sha256_compress(g_sha_ctx.state, g_sha_blk);
    for (i = 0u; i < 8u; i++) {
        write_be32(out + i * 4u, g_sha_ctx.state[i]);
    }
}

/* ---- LUKS2 binary header encode / decode / validate ---- */

INTERNAL uint32_t luks2_is_valid_hdr_size(uint32_t hi, uint32_t lo) {
    /* Valid LUKS2 hdr_size: 16 KiB .. 4 MiB, power of two */
    static const uint32_t valid[9] = {
        16384u, 32768u, 65536u, 131072u, 262144u,
        524288u, 1048576u, 2097152u, 4194304u
    };
    uint32_t i;
    if (hi != 0u) {
        return 0u;
    }
    for (i = 0u; i < 9u; i++) {
        if (lo == valid[i]) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t luks2_reset(void) {
    zero_bytes((uint8_t *)&g_luks2, (uint32_t)sizeof(g_luks2));
    copy_bytes(g_luks2.magic, g_luks2_magic_primary, LUKS2_MAGIC_LEN);
    g_luks2.version = LUKS2_VERSION;
    g_luks2.hdr_size_lo = 16384u;
    g_luks2.seqid_lo = 1u;
    g_luks2.csum_alg[0] = 's';
    g_luks2.csum_alg[1] = 'h';
    g_luks2.csum_alg[2] = 'a';
    g_luks2.csum_alg[3] = '2';
    g_luks2.csum_alg[4] = '5';
    g_luks2.csum_alg[5] = '6';
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_set_secondary(uint32_t is_secondary) {
    g_luks2.is_secondary = is_secondary ? 1u : 0u;
    if (g_luks2.is_secondary) {
        copy_bytes(g_luks2.magic, g_luks2_magic_secondary, LUKS2_MAGIC_LEN);
    } else {
        copy_bytes(g_luks2.magic, g_luks2_magic_primary, LUKS2_MAGIC_LEN);
    }
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_set_field(uint32_t field, uint32_t value) {
    switch (field) {
        case 0u: g_luks2.hdr_size_lo = value; break;
        case 1u: g_luks2.hdr_size_hi = value; break;
        case 2u: g_luks2.seqid_lo = value; break;
        case 3u: g_luks2.seqid_hi = value; break;
        case 4u: g_luks2.hdr_offset_lo = value; break;
        case 5u: g_luks2.hdr_offset_hi = value; break;
        default: return ST_ERR_UNSUPPORTED;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_set_bytes(uint32_t field, const uint8_t *src, uint32_t len) {
    if (src == NULL) {
        return ST_ERR_NULL;
    }
    switch (field) {
        case 0u:
            if (len > LUKS2_LABEL_LEN) len = LUKS2_LABEL_LEN;
            zero_bytes(g_luks2.label, LUKS2_LABEL_LEN);
            copy_bytes(g_luks2.label, src, len);
            break;
        case 1u:
            if (len > LUKS2_CSUM_ALG_LEN) len = LUKS2_CSUM_ALG_LEN;
            zero_bytes(g_luks2.csum_alg, LUKS2_CSUM_ALG_LEN);
            copy_bytes(g_luks2.csum_alg, src, len);
            break;
        case 2u:
            if (len > LUKS2_SALT_LEN) len = LUKS2_SALT_LEN;
            zero_bytes(g_luks2.salt, LUKS2_SALT_LEN);
            copy_bytes(g_luks2.salt, src, len);
            break;
        case 3u:
            if (len > LUKS2_SUBSYSTEM_LEN) len = LUKS2_SUBSYSTEM_LEN;
            zero_bytes(g_luks2.subsystem, LUKS2_SUBSYSTEM_LEN);
            copy_bytes(g_luks2.subsystem, src, len);
            break;
        case 4u:
            if (len > LUKS2_UUID_LEN) len = LUKS2_UUID_LEN;
            zero_bytes(g_luks2.uuid, LUKS2_UUID_LEN);
            copy_bytes(g_luks2.uuid, src, len);
            break;
        case 5u:
            if (len > LUKS2_CSUM_LEN) len = LUKS2_CSUM_LEN;
            zero_bytes(g_luks2.csum, LUKS2_CSUM_LEN);
            copy_bytes(g_luks2.csum, src, len);
            break;
        default:
            return ST_ERR_UNSUPPORTED;
    }
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_encode(uint8_t *out, uint32_t max_len) {
    if (out == NULL) {
        return ST_ERR_NULL;
    }
    if (max_len < LUKS2_HDR_SIZE_BIN) {
        return ST_ERR_TOO_SHORT;
    }
    if (!luks2_is_valid_hdr_size(g_luks2.hdr_size_hi, g_luks2.hdr_size_lo)) {
        return ST_ERR_BAD_SIZE;
    }
    zero_bytes(out, LUKS2_HDR_SIZE_BIN);
    copy_bytes(out + 0x000, g_luks2.is_secondary ? g_luks2_magic_secondary : g_luks2_magic_primary, LUKS2_MAGIC_LEN);
    write_be16(out + 0x006, (uint16_t)LUKS2_VERSION);
    write_be32(out + 0x008, g_luks2.hdr_size_hi);
    write_be32(out + 0x00C, g_luks2.hdr_size_lo);
    write_be32(out + 0x010, g_luks2.seqid_hi);
    write_be32(out + 0x014, g_luks2.seqid_lo);
    copy_bytes(out + 0x018, g_luks2.label, LUKS2_LABEL_LEN);
    copy_bytes(out + 0x048, g_luks2.csum_alg, LUKS2_CSUM_ALG_LEN);
    copy_bytes(out + 0x068, g_luks2.salt, LUKS2_SALT_LEN);
    copy_bytes(out + 0x0A8, g_luks2.subsystem, LUKS2_SUBSYSTEM_LEN);
    write_be32(out + 0x0D8, g_luks2.hdr_offset_hi);
    write_be32(out + 0x0DC, g_luks2.hdr_offset_lo);
    /* 0x0E0..0x197 left zero */
    copy_bytes(out + LUKS2_UUID_OFFSET, g_luks2.uuid, LUKS2_UUID_LEN);
    copy_bytes(out + LUKS2_CSUM_OFFSET, g_luks2.csum, LUKS2_CSUM_LEN);
    /* 0x200..0xFFF left zero */
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_decode(const uint8_t *buf, uint32_t len) {
    uint32_t is_pri, is_sec;
    if (buf == NULL) {
        return ST_ERR_NULL;
    }
    if (len < LUKS2_HDR_SIZE_BIN) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes((uint8_t *)&g_luks2, (uint32_t)sizeof(g_luks2));
    is_pri = bytes_equal(buf, g_luks2_magic_primary, LUKS2_MAGIC_LEN);
    is_sec = bytes_equal(buf, g_luks2_magic_secondary, LUKS2_MAGIC_LEN);
    if (!is_pri && !is_sec) {
        return ST_ERR_BAD_MAGIC;
    }
    copy_bytes(g_luks2.magic, buf, LUKS2_MAGIC_LEN);
    g_luks2.is_secondary = is_sec ? 1u : 0u;
    g_luks2.version = (uint32_t)read_be16(buf + 0x006);
    if (g_luks2.version != LUKS2_VERSION) {
        return ST_ERR_BAD_VERSION;
    }
    g_luks2.hdr_size_hi = read_be32(buf + 0x008);
    g_luks2.hdr_size_lo = read_be32(buf + 0x00C);
    if (!luks2_is_valid_hdr_size(g_luks2.hdr_size_hi, g_luks2.hdr_size_lo)) {
        return ST_ERR_BAD_SIZE;
    }
    g_luks2.seqid_hi = read_be32(buf + 0x010);
    g_luks2.seqid_lo = read_be32(buf + 0x014);
    copy_bytes(g_luks2.label, buf + 0x018, LUKS2_LABEL_LEN);
    copy_bytes(g_luks2.csum_alg, buf + 0x048, LUKS2_CSUM_ALG_LEN);
    copy_bytes(g_luks2.salt, buf + 0x068, LUKS2_SALT_LEN);
    copy_bytes(g_luks2.subsystem, buf + 0x0A8, LUKS2_SUBSYSTEM_LEN);
    g_luks2.hdr_offset_hi = read_be32(buf + 0x0D8);
    g_luks2.hdr_offset_lo = read_be32(buf + 0x0DC);
    if (!bytes_all_zero(buf + LUKS2_PAD1_OFFSET, LUKS2_PAD1_LEN)) {
        return ST_ERR_BAD_PADDING;
    }
    copy_bytes(g_luks2.uuid, buf + LUKS2_UUID_OFFSET, LUKS2_UUID_LEN);
    copy_bytes(g_luks2.csum, buf + LUKS2_CSUM_OFFSET, LUKS2_CSUM_LEN);
    if (!bytes_all_zero(buf + LUKS2_PAD2_OFFSET, LUKS2_PAD2_LEN)) {
        return ST_ERR_BAD_PADDING;
    }
    /* Secondary header offset must match hdr_size; primary must be 0 */
    if (!g_luks2.is_secondary) {
        if (g_luks2.hdr_offset_hi != 0u || g_luks2.hdr_offset_lo != 0u) {
            return ST_ERR_BAD_OFFSET;
        }
    } else {
        if (g_luks2.hdr_offset_hi != g_luks2.hdr_size_hi ||
            g_luks2.hdr_offset_lo != g_luks2.hdr_size_lo) {
            return ST_ERR_BAD_OFFSET;
        }
    }
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_compute_sha256_csum(const uint8_t *hdr_buf, uint32_t total_len, uint8_t *out32) {
    uint8_t zero_csum[LUKS2_CSUM_LEN];
    if (hdr_buf == NULL || out32 == NULL) {
        return ST_ERR_NULL;
    }
    if (total_len < LUKS2_HDR_SIZE_BIN) {
        return ST_ERR_TOO_SHORT;
    }
    zero_bytes(zero_csum, LUKS2_CSUM_LEN);
    sha256_init();
    sha256_update(hdr_buf, LUKS2_CSUM_OFFSET);
    sha256_update(zero_csum, LUKS2_CSUM_LEN);
    sha256_update(hdr_buf + LUKS2_PAD2_OFFSET, total_len - LUKS2_PAD2_OFFSET);
    sha256_final(out32);
    return ST_OK;
}

WASM_EXPORT uint32_t luks2_get_field(uint32_t field) {
    switch (field) {
        case 0u: return g_luks2.is_secondary;
        case 1u: return g_luks2.version;
        case 2u: return g_luks2.hdr_size_lo;
        case 3u: return g_luks2.hdr_size_hi;
        case 4u: return g_luks2.seqid_lo;
        case 5u: return g_luks2.seqid_hi;
        case 6u: return g_luks2.hdr_offset_lo;
        case 7u: return g_luks2.hdr_offset_hi;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t luks2_get_bytes(uint32_t field, uint8_t *out, uint32_t max_len) {
    const uint8_t *src = NULL;
    uint32_t src_len = 0u;
    if (out == NULL) {
        return 0u;
    }
    switch (field) {
        case 0u: src = g_luks2.label;     src_len = cstr_len_bounded(g_luks2.label, LUKS2_LABEL_LEN); break;
        case 1u: src = g_luks2.csum_alg;  src_len = cstr_len_bounded(g_luks2.csum_alg, LUKS2_CSUM_ALG_LEN); break;
        case 2u: src = g_luks2.salt;      src_len = LUKS2_SALT_LEN; break;
        case 3u: src = g_luks2.subsystem; src_len = cstr_len_bounded(g_luks2.subsystem, LUKS2_SUBSYSTEM_LEN); break;
        case 4u: src = g_luks2.uuid;      src_len = cstr_len_bounded(g_luks2.uuid, LUKS2_UUID_LEN); break;
        case 5u: src = g_luks2.csum;      src_len = LUKS2_CSUM_LEN; break;
        default: return 0u;
    }
    if (src_len > max_len) {
        src_len = max_len;
    }
    copy_bytes(out, src, src_len);
    return src_len;
}
