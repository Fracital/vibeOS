/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 fdisk /
 * Disk Administrator (windisk) partition table, CHS/LBA, alignment,
 * commit letter queue, and CD-ROM descriptor helpers.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/fdconst.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/fdtypes.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/fdengine.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/fd_nt.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/commit.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/fdisk/cdrom.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/ddk/inc/ntdddisk.h
 */

#include <stdint.h>

#ifdef __wasm__
#define FDISK_EXPORT __attribute__((used, visibility("default")))
#else
#define FDISK_EXPORT
#endif

/* Constants from fdconst.h */
#define FDISK_SYSID_FT              0x80u
#define FDISK_MBOOT_CODE_SIZE       0x1b8u
#define FDISK_MBOOT_SIG_OFFSET      0x1feu
#define FDISK_MBOOT_SIG1            0x55u
#define FDISK_MBOOT_SIG2            0xaau
#define FDISK_NO_DRIVE_LETTER_YET   ((uint8_t)'#')
#define FDISK_NO_DRIVE_LETTER_EVER  ((uint8_t)'%')

/* Constants from fdtypes.h */
#define FDISK_ENTRIES_PER_BOOTSECTOR 4u
#define FDISK_REGION_PRIMARY         0u
#define FDISK_REGION_EXTENDED        1u
#define FDISK_REGION_LOGICAL         2u
#define FDISK_ONE_MEG                (1024u * 1024u)

/* MBR layout offsets */
#define FDISK_MBR_SIZE               512u
#define FDISK_MBR_TABLE_OFFSET       0x1beu
#define FDISK_MBR_ENTRY_SIZE         16u

/* Partition type IDs from public/ddk/inc/ntdddisk.h */
#define FDISK_PART_UNUSED            0x00u
#define FDISK_PART_FAT_12            0x01u
#define FDISK_PART_XENIX_1           0x02u
#define FDISK_PART_XENIX_2           0x03u
#define FDISK_PART_FAT_16            0x04u
#define FDISK_PART_EXTENDED          0x05u
#define FDISK_PART_HUGE              0x06u /* SYSID_BIGFAT in fdtypes.h */
#define FDISK_PART_IFS               0x07u /* NTFS / HPFS / IFS */
#define FDISK_PART_OS2BOOTMGR        0x0au
#define FDISK_PART_FAT32             0x0bu
#define FDISK_PART_FAT32_XINT13      0x0cu
#define FDISK_PART_XINT13            0x0eu
#define FDISK_PART_XINT13_EXTENDED   0x0fu
#define FDISK_PART_PREP              0x41u
#define FDISK_PART_LDM               0x42u
#define FDISK_PART_UNIX              0x63u
#define FDISK_PART_VALID_NTFT        0xc0u

/* Classifier return codes */
#define FDISK_CLASS_UNUSED           0u
#define FDISK_CLASS_FAT12            1u
#define FDISK_CLASS_FAT16            2u
#define FDISK_CLASS_FAT32            3u
#define FDISK_CLASS_NTFS             4u
#define FDISK_CLASS_EXTENDED         5u
#define FDISK_CLASS_DYNAMIC          6u
#define FDISK_CLASS_OTHER_KNOWN      7u
#define FDISK_CLASS_UNKNOWN          8u

/* Error / status codes */
#define FDISK_OK                     0u
#define FDISK_ERR_INVALID_SLOT       1u
#define FDISK_ERR_INVALID_GEOM       2u
#define FDISK_ERR_OUT_OF_BOUNDS      3u
#define FDISK_ERR_OVERLAP            4u
#define FDISK_ERR_TABLE_FULL         5u
#define FDISK_ERR_EXTENDED_EXISTS    6u
#define FDISK_ERR_NO_EXTENDED        7u
#define FDISK_ERR_INVALID_SYSID      8u
#define FDISK_ERR_INVALID_LETTER     9u
#define FDISK_ERR_ZERO_SIZE          10u
#define FDISK_ERR_QUEUE_FULL         11u
#define FDISK_ERR_NOT_FOUND          12u

/* Static table capacities */
#define FDISK_MAX_PRIMARY            FDISK_ENTRIES_PER_BOOTSECTOR
#define FDISK_MAX_LOGICAL            16u
#define FDISK_MAX_SLOTS              (FDISK_MAX_PRIMARY + FDISK_MAX_LOGICAL)
#define FDISK_MAX_ASSIGN_QUEUE       16u
#define FDISK_MAX_CDROMS             8u

typedef struct {
    uint32_t start_lba;
    uint32_t sector_count;
    uint32_t disk_number;
    uint32_t partition_number;
    uint8_t  sysid;
    uint8_t  region_type;
    uint8_t  active;
    uint8_t  recognized;
    uint8_t  drive_letter;
    uint8_t  used;
    uint8_t  reserved0;
    uint8_t  reserved1;
} fdisk_slot_t;

typedef struct {
    uint32_t slot_index;
    uint8_t  orig_letter;
    uint8_t  new_letter;
    uint8_t  move_flag;
    uint8_t  used;
} fdisk_assign_entry_t;

typedef struct {
    uint32_t device_number;
    uint8_t  drive_letter;
    uint8_t  new_drive_letter;
    uint8_t  used;
    uint8_t  reserved;
} fdisk_cdrom_entry_t;

/* Static storage so the 64 KiB wasm stack stays unused for tables/buffers */
static uint8_t g_mbr[FDISK_MBR_SIZE];
static fdisk_slot_t g_slots[FDISK_MAX_SLOTS];
static fdisk_assign_entry_t g_assign_queue[FDISK_MAX_ASSIGN_QUEUE];
static fdisk_cdrom_entry_t g_cdroms[FDISK_MAX_CDROMS];

static uint32_t g_total_sectors;
static uint32_t g_heads;
static uint32_t g_spt;
static uint32_t g_bps;
static uint32_t g_assign_count;
static uint32_t g_cdrom_count;

/* Freestanding byte zero helper to avoid libc memset emission */
static void fdisk_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t fdisk_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void fdisk_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static uint32_t fdisk_is_valid_letter(uint32_t ch) {
    if (ch == FDISK_NO_DRIVE_LETTER_YET || ch == FDISK_NO_DRIVE_LETTER_EVER) {
        return 1u;
    }
    if ((ch >= (uint32_t)'A' && ch <= (uint32_t)'Z') ||
        (ch >= (uint32_t)'a' && ch <= (uint32_t)'z')) {
        return 1u;
    }
    return 0u;
}

static uint8_t fdisk_upper_letter(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return (uint8_t)(ch - 32u);
    }
    return (uint8_t)(ch & 0xffu);
}

/* Strip NTFT high bit (SYSID_FT = 0x80) when inspecting base filesystem type */
FDISK_EXPORT uint32_t fdisk_base_sysid(uint32_t sysid) {
    uint32_t s = sysid & 0xffu;
    if ((s & FDISK_SYSID_FT) != 0u && s != 0x82u && s != 0x83u && s != 0x8eu) {
        return s & ~FDISK_SYSID_FT;
    }
    return s;
}

FDISK_EXPORT uint32_t fdisk_is_ntft(uint32_t sysid) {
    uint32_t s = sysid & 0xffu;
    if ((s & FDISK_SYSID_FT) != 0u) {
        uint32_t base = s & ~FDISK_SYSID_FT;
        if (base == FDISK_PART_FAT_12 ||
            base == FDISK_PART_FAT_16 ||
            base == FDISK_PART_HUGE ||
            base == FDISK_PART_IFS ||
            base == FDISK_PART_FAT32 ||
            base == FDISK_PART_FAT32_XINT13 ||
            base == FDISK_PART_XINT13) {
            return 1u;
        }
    }
    return 0u;
}

/* Mirrors IsExtended() in fdengine.c plus XINT13 extended (0x0F) */
FDISK_EXPORT uint32_t fdisk_is_extended(uint32_t sysid) {
    uint32_t s = sysid & 0xffu;
    return (s == FDISK_PART_EXTENDED || s == FDISK_PART_XINT13_EXTENDED) ? 1u : 0u;
}

/* Mirrors IsRecognizedPartition() in public/ddk/inc/ntdddisk.h */
FDISK_EXPORT uint32_t fdisk_is_recognized(uint32_t sysid) {
    uint32_t base = fdisk_base_sysid(sysid);
    if (base == FDISK_PART_FAT_12 ||
        base == FDISK_PART_FAT_16 ||
        base == FDISK_PART_HUGE ||
        base == FDISK_PART_IFS ||
        base == FDISK_PART_FAT32 ||
        base == FDISK_PART_FAT32_XINT13 ||
        base == FDISK_PART_XINT13 ||
        base == FDISK_PART_LDM) {
        return 1u;
    }
    return 0u;
}

FDISK_EXPORT uint32_t fdisk_classify_sysid(uint32_t sysid) {
    uint32_t s = sysid & 0xffu;
    uint32_t base;

    if (s == FDISK_PART_UNUSED) {
        return FDISK_CLASS_UNUSED;
    }
    if (fdisk_is_extended(s)) {
        return FDISK_CLASS_EXTENDED;
    }
    base = fdisk_base_sysid(s);
    switch (base) {
    case FDISK_PART_FAT_12:
        return FDISK_CLASS_FAT12;
    case FDISK_PART_FAT_16:
    case FDISK_PART_HUGE:
    case FDISK_PART_XINT13:
        return FDISK_CLASS_FAT16;
    case FDISK_PART_FAT32:
    case FDISK_PART_FAT32_XINT13:
        return FDISK_CLASS_FAT32;
    case FDISK_PART_IFS:
        return FDISK_CLASS_NTFS;
    case FDISK_PART_LDM:
        return FDISK_CLASS_DYNAMIC;
    case FDISK_PART_XENIX_1:
    case FDISK_PART_XENIX_2:
    case FDISK_PART_OS2BOOTMGR:
    case FDISK_PART_PREP:
    case FDISK_PART_UNIX:
        return FDISK_CLASS_OTHER_KNOWN;
    default:
        return FDISK_CLASS_UNKNOWN;
    }
}

/* Pack MBR CHS triple into 24 bits: byte0=head, byte1=sec|((cyl>>2)&0xc0), byte2=cyl&0xff */
FDISK_EXPORT uint32_t fdisk_pack_chs_bytes(uint32_t cyl, uint32_t head, uint32_t sector) {
    uint32_t b0, b1, b2;
    if (cyl > 1023u) {
        cyl = 1023u;
        head = 254u;
        sector = 63u;
    }
    if (sector < 1u) {
        sector = 1u;
    }
    if (sector > 63u) {
        sector = 63u;
    }
    b0 = head & 0xffu;
    b1 = (sector & 0x3fu) | ((cyl >> 2) & 0xc0u);
    b2 = cyl & 0xffu;
    return b0 | (b1 << 8) | (b2 << 16);
}

FDISK_EXPORT uint32_t fdisk_unpack_chs_head(uint32_t packed) {
    return packed & 0xffu;
}

FDISK_EXPORT uint32_t fdisk_unpack_chs_sector(uint32_t packed) {
    return (packed >> 8) & 0x3fu;
}

FDISK_EXPORT uint32_t fdisk_unpack_chs_cyl(uint32_t packed) {
    uint32_t b1 = (packed >> 8) & 0xffu;
    uint32_t b2 = (packed >> 16) & 0xffu;
    return ((b1 & 0xc0u) << 2) | b2;
}

/* Returns packed (cyl << 16) | (head << 8) | sector, clamped at cyl=1023 */
FDISK_EXPORT uint32_t fdisk_lba_to_chs(uint32_t lba, uint32_t heads, uint32_t spt) {
    uint32_t spc;
    uint32_t cyl;
    uint32_t rem;
    uint32_t head;
    uint32_t sector;

    if (heads == 0u || spt == 0u || heads > 255u || spt > 63u) {
        return 0u;
    }
    spc = heads * spt;
    cyl = lba / spc;
    if (cyl > 1023u) {
        return (1023u << 16) | (254u << 8) | 63u;
    }
    rem = lba % spc;
    head = rem / spt;
    sector = (rem % spt) + 1u;
    return (cyl << 16) | (head << 8) | sector;
}

FDISK_EXPORT uint32_t fdisk_chs_to_lba(uint32_t cyl, uint32_t head, uint32_t sector,
                                       uint32_t heads, uint32_t spt) {
    if (heads == 0u || spt == 0u || sector == 0u || head >= heads || sector > spt) {
        return 0xffffffffu;
    }
    return ((cyl * heads) + head) * spt + (sector - 1u);
}

/* Mirrors AlignTowardsDiskStart() in fdengine.c */
FDISK_EXPORT uint32_t fdisk_align_start(uint32_t offset, uint32_t align) {
    if (align == 0u) {
        return offset;
    }
    return offset - (offset % align);
}

/* Mirrors AlignTowardsDiskEnd() in fdengine.c (saturating on 32-bit overflow) */
FDISK_EXPORT uint32_t fdisk_align_end(uint32_t offset, uint32_t align) {
    uint32_t rem;
    uint32_t add;
    if (align == 0u) {
        return offset;
    }
    rem = offset % align;
    if (rem == 0u) {
        return offset;
    }
    add = align - rem;
    if (offset > 0xffffffffu - add) {
        return 0xffffffffu;
    }
    return offset + add;
}

/*
 * Mirrors SIZEMB() in fdengine.c using pure 32-bit math (no __multi3 / u64 div).
 * Properly rounds to the nearest MiB.
 */
FDISK_EXPORT uint32_t fdisk_size_mb_from_sectors(uint32_t sectors, uint32_t bytes_per_sector) {
    uint32_t spm;
    uint32_t mb;
    uint32_t rem;
    if (bytes_per_sector == 0u || bytes_per_sector > FDISK_ONE_MEG) {
        return 0u;
    }
    spm = FDISK_ONE_MEG / bytes_per_sector;
    if (spm == 0u) {
        return 0u;
    }
    mb = sectors / spm;
    rem = sectors % spm;
    if (rem >= (spm / 2u)) {
        mb++;
    }
    return mb;
}

/* Overflow-safe half-open interval overlap check [start, start + len) */
FDISK_EXPORT uint32_t fdisk_regions_overlap(uint32_t start_a, uint32_t len_a,
                                            uint32_t start_b, uint32_t len_b) {
    uint32_t end_a;
    uint32_t end_b;
    if (len_a == 0u || len_b == 0u) {
        return 0u;
    }
    end_a = (start_a > 0xffffffffu - len_a) ? 0xffffffffu : (start_a + len_a);
    end_b = (start_b > 0xffffffffu - len_b) ? 0xffffffffu : (start_b + len_b);
    return (start_a < end_b && start_b < end_a) ? 1u : 0u;
}

FDISK_EXPORT uint32_t fdisk_mbr_ptr(void) {
    return (uint32_t)(uintptr_t)&g_mbr[0];
}

FDISK_EXPORT void fdisk_mbr_reset(void) {
    fdisk_zero_bytes(g_mbr, FDISK_MBR_SIZE);
    g_mbr[FDISK_MBOOT_SIG_OFFSET] = FDISK_MBOOT_SIG1;
    g_mbr[FDISK_MBOOT_SIG_OFFSET + 1u] = FDISK_MBOOT_SIG2;
}

FDISK_EXPORT uint32_t fdisk_mbr_validate_sig(void) {
    return (g_mbr[FDISK_MBOOT_SIG_OFFSET] == FDISK_MBOOT_SIG1 &&
            g_mbr[FDISK_MBOOT_SIG_OFFSET + 1u] == FDISK_MBOOT_SIG2) ? 1u : 0u;
}

FDISK_EXPORT void fdisk_mbr_set_signature(uint32_t disk_sig) {
    fdisk_write_le32(&g_mbr[FDISK_MBOOT_CODE_SIZE], disk_sig);
}

FDISK_EXPORT uint32_t fdisk_mbr_get_signature(void) {
    return fdisk_read_le32(&g_mbr[FDISK_MBOOT_CODE_SIZE]);
}

static void fdisk_sync_mbr_slot(uint32_t slot_index) {
    uint8_t *e;
    fdisk_slot_t *s;
    uint32_t start_chs;
    uint32_t end_chs;
    uint32_t end_lba;
    uint32_t packed_start;
    uint32_t packed_end;

    if (slot_index >= FDISK_MAX_PRIMARY) {
        return;
    }
    e = &g_mbr[FDISK_MBR_TABLE_OFFSET + (slot_index * FDISK_MBR_ENTRY_SIZE)];
    s = &g_slots[slot_index];
    fdisk_zero_bytes(e, FDISK_MBR_ENTRY_SIZE);
    if (!s->used) {
        return;
    }
    start_chs = fdisk_lba_to_chs(s->start_lba, g_heads, g_spt);
    end_lba = (s->sector_count > 0u) ? (s->start_lba + s->sector_count - 1u) : s->start_lba;
    end_chs = fdisk_lba_to_chs(end_lba, g_heads, g_spt);
    packed_start = fdisk_pack_chs_bytes((start_chs >> 16) & 0x3ffu,
                                        (start_chs >> 8) & 0xffu,
                                        start_chs & 0x3fu);
    packed_end = fdisk_pack_chs_bytes((end_chs >> 16) & 0x3ffu,
                                      (end_chs >> 8) & 0xffu,
                                      end_chs & 0x3fu);

    e[0] = s->active ? 0x80u : 0x00u;
    e[1] = (uint8_t)(packed_start & 0xffu);
    e[2] = (uint8_t)((packed_start >> 8) & 0xffu);
    e[3] = (uint8_t)((packed_start >> 16) & 0xffu);
    e[4] = s->sysid;
    e[5] = (uint8_t)(packed_end & 0xffu);
    e[6] = (uint8_t)((packed_end >> 8) & 0xffu);
    e[7] = (uint8_t)((packed_end >> 16) & 0xffu);
    fdisk_write_le32(&e[8], s->start_lba);
    fdisk_write_le32(&e[12], s->sector_count);
}

static int32_t fdisk_find_extended_slot(void) {
    uint32_t i;
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        if (g_slots[i].used && fdisk_is_extended(g_slots[i].sysid)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static void fdisk_renumber_partitions(void) {
    uint32_t i;
    uint32_t next_num = 1u;
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        if (g_slots[i].used && !fdisk_is_extended(g_slots[i].sysid)) {
            g_slots[i].partition_number = next_num++;
        } else {
            g_slots[i].partition_number = 0u;
        }
    }
    for (i = FDISK_MAX_PRIMARY; i < FDISK_MAX_SLOTS; i++) {
        if (g_slots[i].used) {
            g_slots[i].partition_number = next_num++;
        } else {
            g_slots[i].partition_number = 0u;
        }
    }
}

FDISK_EXPORT uint32_t fdisk_table_reset(uint32_t total_sectors, uint32_t heads,
                                        uint32_t spt, uint32_t bps) {
    if (heads == 0u || spt == 0u || heads > 255u || spt > 63u || bps == 0u) {
        return FDISK_ERR_INVALID_GEOM;
    }
    fdisk_zero_bytes((uint8_t *)g_slots, (uint32_t)sizeof(g_slots));
    fdisk_zero_bytes((uint8_t *)g_assign_queue, (uint32_t)sizeof(g_assign_queue));
    fdisk_zero_bytes((uint8_t *)g_cdroms, (uint32_t)sizeof(g_cdroms));
    fdisk_mbr_reset();
    g_total_sectors = total_sectors;
    g_heads = heads;
    g_spt = spt;
    g_bps = bps;
    g_assign_count = 0u;
    g_cdrom_count = 0u;
    return FDISK_OK;
}

FDISK_EXPORT uint32_t fdisk_slot_add(uint32_t start_lba, uint32_t sector_count,
                                     uint32_t sysid, uint32_t active,
                                     uint32_t region_type) {
    uint32_t i;
    uint32_t s = sysid & 0xffu;
    uint32_t first_slot;
    uint32_t end_slot;
    int32_t ext_idx;

    if (g_heads == 0u || g_spt == 0u) {
        return FDISK_ERR_INVALID_GEOM;
    }
    if (sector_count == 0u) {
        return FDISK_ERR_ZERO_SIZE;
    }
    if (s == FDISK_PART_UNUSED) {
        return FDISK_ERR_INVALID_SYSID;
    }
    if (start_lba > g_total_sectors || sector_count > (g_total_sectors - start_lba)) {
        return FDISK_ERR_OUT_OF_BOUNDS;
    }

    if (region_type == FDISK_REGION_LOGICAL) {
        ext_idx = fdisk_find_extended_slot();
        if (ext_idx < 0) {
            return FDISK_ERR_NO_EXTENDED;
        }
        if (fdisk_is_extended(s)) {
            return FDISK_ERR_INVALID_SYSID;
        }
        if (start_lba < g_slots[ext_idx].start_lba ||
            (start_lba - g_slots[ext_idx].start_lba) > g_slots[ext_idx].sector_count ||
            sector_count > (g_slots[ext_idx].sector_count - (start_lba - g_slots[ext_idx].start_lba))) {
            return FDISK_ERR_OUT_OF_BOUNDS;
        }
        first_slot = FDISK_MAX_PRIMARY;
        end_slot = FDISK_MAX_SLOTS;
    } else {
        if (region_type == FDISK_REGION_EXTENDED) {
            if (!fdisk_is_extended(s)) {
                s = FDISK_PART_EXTENDED;
            }
            if (fdisk_find_extended_slot() >= 0) {
                return FDISK_ERR_EXTENDED_EXISTS;
            }
        } else if (fdisk_is_extended(s)) {
            return FDISK_ERR_INVALID_SYSID;
        }
        first_slot = 0u;
        end_slot = FDISK_MAX_PRIMARY;
    }

    for (i = first_slot; i < end_slot; i++) {
        if (g_slots[i].used &&
            fdisk_regions_overlap(start_lba, sector_count,
                                  g_slots[i].start_lba, g_slots[i].sector_count)) {
            return FDISK_ERR_OVERLAP;
        }
    }

    for (i = first_slot; i < end_slot; i++) {
        if (!g_slots[i].used) {
            if (active && region_type == FDISK_REGION_PRIMARY) {
                uint32_t j;
                for (j = 0u; j < FDISK_MAX_PRIMARY; j++) {
                    g_slots[j].active = 0u;
                    if (g_slots[j].used) {
                        fdisk_sync_mbr_slot(j);
                    }
                }
            }
            g_slots[i].start_lba = start_lba;
            g_slots[i].sector_count = sector_count;
            g_slots[i].disk_number = 0u;
            g_slots[i].sysid = (uint8_t)s;
            g_slots[i].region_type = (uint8_t)region_type;
            g_slots[i].active = (active && region_type == FDISK_REGION_PRIMARY) ? 1u : 0u;
            g_slots[i].recognized = (uint8_t)fdisk_is_recognized(s);
            g_slots[i].drive_letter = FDISK_NO_DRIVE_LETTER_YET;
            g_slots[i].used = 1u;
            fdisk_renumber_partitions();
            if (i < FDISK_MAX_PRIMARY) {
                fdisk_sync_mbr_slot(i);
            }
            return FDISK_OK;
        }
    }
    return FDISK_ERR_TABLE_FULL;
}

FDISK_EXPORT uint32_t fdisk_slot_delete(uint32_t slot_index) {
    uint32_t j;
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return FDISK_ERR_INVALID_SLOT;
    }
    /* Deleting the extended container also removes all logical partitions inside it */
    if (slot_index < FDISK_MAX_PRIMARY && fdisk_is_extended(g_slots[slot_index].sysid)) {
        for (j = FDISK_MAX_PRIMARY; j < FDISK_MAX_SLOTS; j++) {
            fdisk_zero_bytes((uint8_t *)&g_slots[j], (uint32_t)sizeof(fdisk_slot_t));
        }
    }
    fdisk_zero_bytes((uint8_t *)&g_slots[slot_index], (uint32_t)sizeof(fdisk_slot_t));
    fdisk_renumber_partitions();
    if (slot_index < FDISK_MAX_PRIMARY) {
        fdisk_sync_mbr_slot(slot_index);
    }
    return FDISK_OK;
}

FDISK_EXPORT uint32_t fdisk_slot_set_active(uint32_t slot_index) {
    uint32_t i;
    if (slot_index >= FDISK_MAX_PRIMARY || !g_slots[slot_index].used) {
        return FDISK_ERR_INVALID_SLOT;
    }
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        g_slots[i].active = (i == slot_index) ? 1u : 0u;
        if (g_slots[i].used) {
            fdisk_sync_mbr_slot(i);
        }
    }
    return FDISK_OK;
}

FDISK_EXPORT uint32_t fdisk_slot_set_letter(uint32_t slot_index, uint32_t letter) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return FDISK_ERR_INVALID_SLOT;
    }
    if (!fdisk_is_valid_letter(letter)) {
        return FDISK_ERR_INVALID_LETTER;
    }
    g_slots[slot_index].drive_letter = fdisk_upper_letter(letter);
    return FDISK_OK;
}

FDISK_EXPORT uint32_t fdisk_slot_get_sysid(uint32_t slot_index) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return 0u;
    }
    return g_slots[slot_index].sysid;
}

FDISK_EXPORT uint32_t fdisk_slot_get_start(uint32_t slot_index) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return 0u;
    }
    return g_slots[slot_index].start_lba;
}

FDISK_EXPORT uint32_t fdisk_slot_get_count(uint32_t slot_index) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return 0u;
    }
    return g_slots[slot_index].sector_count;
}

FDISK_EXPORT uint32_t fdisk_slot_get_letter(uint32_t slot_index) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return 0u;
    }
    return g_slots[slot_index].drive_letter;
}

FDISK_EXPORT uint32_t fdisk_slot_get_active(uint32_t slot_index) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return 0u;
    }
    return g_slots[slot_index].active;
}

FDISK_EXPORT uint32_t fdisk_primary_count(void) {
    uint32_t i, n = 0u;
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        if (g_slots[i].used) {
            n++;
        }
    }
    return n;
}

FDISK_EXPORT uint32_t fdisk_logical_count(void) {
    uint32_t i, n = 0u;
    for (i = FDISK_MAX_PRIMARY; i < FDISK_MAX_SLOTS; i++) {
        if (g_slots[i].used) {
            n++;
        }
    }
    return n;
}

FDISK_EXPORT uint32_t fdisk_slot_count(void) {
    return fdisk_primary_count() + fdisk_logical_count();
}

FDISK_EXPORT uint32_t fdisk_used_sectors(void) {
    uint32_t i, sum = 0u;
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        if (g_slots[i].used) {
            sum += g_slots[i].sector_count;
        }
    }
    return sum;
}

FDISK_EXPORT uint32_t fdisk_free_sectors(void) {
    uint32_t used = fdisk_used_sectors();
    return (used <= g_total_sectors) ? (g_total_sectors - used) : 0u;
}

FDISK_EXPORT uint32_t fdisk_table_validate(void) {
    uint32_t i, j;
    uint32_t active_count = 0u;
    uint32_t ext_count = 0u;

    if (!fdisk_mbr_validate_sig()) {
        return FDISK_ERR_INVALID_SYSID;
    }
    for (i = 0u; i < FDISK_MAX_PRIMARY; i++) {
        if (!g_slots[i].used) {
            continue;
        }
        if (g_slots[i].active) {
            active_count++;
        }
        if (fdisk_is_extended(g_slots[i].sysid)) {
            ext_count++;
        }
        for (j = i + 1u; j < FDISK_MAX_PRIMARY; j++) {
            if (g_slots[j].used &&
                fdisk_regions_overlap(g_slots[i].start_lba, g_slots[i].sector_count,
                                      g_slots[j].start_lba, g_slots[j].sector_count)) {
                return FDISK_ERR_OVERLAP;
            }
        }
    }
    if (active_count > 1u) {
        return FDISK_ERR_INVALID_SLOT;
    }
    if (ext_count > 1u) {
        return FDISK_ERR_EXTENDED_EXISTS;
    }
    return FDISK_OK;
}

/* Mirrors CommitToAssignLetterList() in commit.c */
FDISK_EXPORT uint32_t fdisk_commit_queue_letter(uint32_t slot_index, uint32_t orig_letter,
                                                uint32_t new_letter, uint32_t move_flag) {
    if (slot_index >= FDISK_MAX_SLOTS || !g_slots[slot_index].used) {
        return FDISK_ERR_INVALID_SLOT;
    }
    if (!fdisk_is_valid_letter(new_letter)) {
        return FDISK_ERR_INVALID_LETTER;
    }
    if (g_assign_count >= FDISK_MAX_ASSIGN_QUEUE) {
        return FDISK_ERR_QUEUE_FULL;
    }
    g_assign_queue[g_assign_count].slot_index = slot_index;
    g_assign_queue[g_assign_count].orig_letter = fdisk_upper_letter(orig_letter);
    g_assign_queue[g_assign_count].new_letter = fdisk_upper_letter(new_letter);
    g_assign_queue[g_assign_count].move_flag = move_flag ? 1u : 0u;
    g_assign_queue[g_assign_count].used = 1u;
    g_assign_count++;
    return FDISK_OK;
}

/* Mirrors CommitAssignLetterList() in commit.c */
FDISK_EXPORT uint32_t fdisk_commit_apply_letters(void) {
    uint32_t i;
    uint32_t applied = 0u;
    for (i = 0u; i < g_assign_count; i++) {
        fdisk_assign_entry_t *e = &g_assign_queue[i];
        if (!e->used) {
            continue;
        }
        if (e->new_letter != FDISK_NO_DRIVE_LETTER_YET &&
            e->new_letter != FDISK_NO_DRIVE_LETTER_EVER &&
            e->slot_index < FDISK_MAX_SLOTS &&
            g_slots[e->slot_index].used) {
            if (e->move_flag) {
                uint32_t j;
                for (j = 0u; j < FDISK_MAX_SLOTS; j++) {
                    if (g_slots[j].used && g_slots[j].drive_letter == e->orig_letter) {
                        g_slots[j].drive_letter = FDISK_NO_DRIVE_LETTER_YET;
                    }
                }
            }
            g_slots[e->slot_index].drive_letter = e->new_letter;
            applied++;
        }
        e->used = 0u;
    }
    g_assign_count = 0u;
    return applied;
}

/* Mirrors CDROM_DESCRIPTOR management in cdrom.c */
FDISK_EXPORT uint32_t fdisk_cdrom_register(uint32_t dev_num, uint32_t drive_letter) {
    if (!fdisk_is_valid_letter(drive_letter)) {
        return FDISK_ERR_INVALID_LETTER;
    }
    if (g_cdrom_count >= FDISK_MAX_CDROMS) {
        return FDISK_ERR_TABLE_FULL;
    }
    g_cdroms[g_cdrom_count].device_number = dev_num;
    g_cdroms[g_cdrom_count].drive_letter = fdisk_upper_letter(drive_letter);
    g_cdroms[g_cdrom_count].new_drive_letter = 0u;
    g_cdroms[g_cdrom_count].used = 1u;
    g_cdrom_count++;
    return FDISK_OK;
}

FDISK_EXPORT uint32_t fdisk_cdrom_set_letter(uint32_t dev_num, uint32_t new_letter) {
    uint32_t i;
    if (!fdisk_is_valid_letter(new_letter)) {
        return FDISK_ERR_INVALID_LETTER;
    }
    for (i = 0u; i < g_cdrom_count; i++) {
        if (g_cdroms[i].used && g_cdroms[i].device_number == dev_num) {
            g_cdroms[i].new_drive_letter = fdisk_upper_letter(new_letter);
            g_cdroms[i].drive_letter = g_cdroms[i].new_drive_letter;
            return FDISK_OK;
        }
    }
    return FDISK_ERR_NOT_FOUND;
}

FDISK_EXPORT uint32_t fdisk_cdrom_get_letter(uint32_t dev_num) {
    uint32_t i;
    for (i = 0u; i < g_cdrom_count; i++) {
        if (g_cdroms[i].used && g_cdroms[i].device_number == dev_num) {
            return g_cdroms[i].drive_letter;
        }
    }
    return 0u;
}

/* Deterministic self-test returning bitmask (0 = all checks passed) */
FDISK_EXPORT uint32_t fdisk_self_test(void) {
    uint32_t fail = 0u;
    uint32_t chs;
    uint32_t lba;

    if (fdisk_classify_sysid(FDISK_PART_FAT_12) != FDISK_CLASS_FAT12) fail |= (1u << 0);
    if (fdisk_classify_sysid(FDISK_PART_HUGE) != FDISK_CLASS_FAT16) fail |= (1u << 1);
    if (fdisk_classify_sysid(FDISK_PART_FAT32_XINT13) != FDISK_CLASS_FAT32) fail |= (1u << 2);
    if (fdisk_classify_sysid(FDISK_PART_IFS) != FDISK_CLASS_NTFS) fail |= (1u << 3);
    if (fdisk_classify_sysid(FDISK_PART_IFS | FDISK_SYSID_FT) != FDISK_CLASS_NTFS) fail |= (1u << 4);
    if (fdisk_classify_sysid(FDISK_PART_EXTENDED) != FDISK_CLASS_EXTENDED) fail |= (1u << 5);
    if (fdisk_classify_sysid(FDISK_PART_LDM) != FDISK_CLASS_DYNAMIC) fail |= (1u << 6);

    chs = fdisk_lba_to_chs(63u, 255u, 63u);
    lba = fdisk_chs_to_lba((chs >> 16) & 0x3ffu, (chs >> 8) & 0xffu, chs & 0x3fu, 255u, 63u);
    if (lba != 63u) fail |= (1u << 7);

    if (fdisk_align_start(1000u, 256u) != 768u) fail |= (1u << 8);
    if (fdisk_align_end(1000u, 256u) != 1024u) fail |= (1u << 9);
    if (fdisk_size_mb_from_sectors(2048u, 512u) != 1u) fail |= (1u << 10);
    if (fdisk_regions_overlap(10u, 20u, 29u, 5u) != 1u) fail |= (1u << 11);
    if (fdisk_regions_overlap(10u, 20u, 30u, 5u) != 0u) fail |= (1u << 12);

    if (fdisk_table_reset(204800u, 255u, 63u, 512u) != FDISK_OK) fail |= (1u << 13);
    fdisk_mbr_set_signature(0x12345678u);
    if (fdisk_mbr_get_signature() != 0x12345678u) fail |= (1u << 14);
    if (fdisk_slot_add(63u, 100000u, FDISK_PART_IFS, 1u, FDISK_REGION_PRIMARY) != FDISK_OK) fail |= (1u << 15);
    if (fdisk_slot_add(100063u, 100000u, FDISK_PART_EXTENDED, 0u, FDISK_REGION_EXTENDED) != FDISK_OK) fail |= (1u << 16);
    if (fdisk_slot_add(100126u, 50000u, FDISK_PART_FAT32_XINT13, 0u, FDISK_REGION_LOGICAL) != FDISK_OK) fail |= (1u << 17);
    if (fdisk_table_validate() != FDISK_OK) fail |= (1u << 18);
    if (fdisk_primary_count() != 2u || fdisk_logical_count() != 1u) fail |= (1u << 19);
    if (fdisk_commit_queue_letter(0u, 'C', 'C', 0u) != FDISK_OK) fail |= (1u << 20);
    if (fdisk_commit_apply_letters() != 1u) fail |= (1u << 21);
    if (fdisk_slot_get_letter(0u) != 'C') fail |= (1u << 22);
    if (fdisk_cdrom_register(0u, 'd') != FDISK_OK) fail |= (1u << 23);
    if (fdisk_cdrom_get_letter(0u) != 'D') fail |= (1u << 24);
    if (fdisk_cdrom_set_letter(0u, 'E') != FDISK_OK) fail |= (1u << 25);
    if (fdisk_cdrom_get_letter(0u) != 'E') fail |= (1u << 26);

    return fail;
}
