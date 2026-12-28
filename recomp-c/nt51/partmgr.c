/*
 * NT 5.1 (Windows XP SP1) Partition Manager Driver (partmgr.sys /
 * drivers/storage/partmgr) core partition table, MBR/GPT type classifier,
 * disk signature tracking, volume notification flags, and overflow-safe
 * volume/LBA/byte-offset translation helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/storage/partmgr/partmgr.h:
 *       DO_EXTENSION (SignatureTable, GuidTable, PastReinit, BootDiskSig),
 *       DEVICE_EXTENSION (RemoveProcessed, SignaturesNotChecked,
 *       IsRedundantPath, IsStarted, DiskSignature, DiskNumber),
 *       PARTMGR_TAG_* pool tags.
 *   - drivers/storage/partmgr/partmgr.c:
 *       PmAddSignatures() (MBR/RAW/super-floppy checks, duplicate signature
 *       and redundant path detection, GUID XOR-squash signature generation),
 *       PmNotifyPartitions(), PmVolumeManagerNotification(),
 *       PmFindPartition(), PmRemoveDevice(), PmPowerNotify().
 *   - public/ddk/inc/ntdddisk.h:
 *       PARTITION_STYLE_MBR (0), PARTITION_STYLE_GPT (1),
 *       PARTITION_STYLE_RAW (2), PARTITION_* type codes,
 *       IsRecognizedPartition(), IsContainerPartition(), IsFTPartition().
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS, STATUS_INVALID_PARAMETER, STATUS_NO_SUCH_DEVICE,
 *       STATUS_INVALID_DEVICE_REQUEST, STATUS_INTEGER_OVERFLOW,
 *       STATUS_END_OF_MEDIA, STATUS_DUPLICATE_OBJECTID,
 *       STATUS_CONFLICTING_ADDRESSES.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants ---- */

#define PARTMGR_MAX_PARTITIONS          32U
#define PARTMGR_MAX_SIGNATURES          16U
#define PARTMGR_DEFAULT_SECTOR_SIZE     512U

/* PARTITION_STYLE (public/ddk/inc/ntdddisk.h) */
#define PARTITION_STYLE_MBR             0U
#define PARTITION_STYLE_GPT             1U
#define PARTITION_STYLE_RAW             2U

/* MBR partition types (public/ddk/inc/ntdddisk.h) */
#define PARTITION_ENTRY_UNUSED          0x00U
#define PARTITION_FAT_12                0x01U
#define PARTITION_XENIX_1               0x02U
#define PARTITION_XENIX_2               0x03U
#define PARTITION_FAT_16                0x04U
#define PARTITION_EXTENDED              0x05U
#define PARTITION_HUGE                  0x06U
#define PARTITION_IFS                   0x07U
#define PARTITION_OS2BOOTMGR            0x0AU
#define PARTITION_FAT32                 0x0BU
#define PARTITION_FAT32_XINT13          0x0CU
#define PARTITION_XINT13                0x0EU
#define PARTITION_XINT13_EXTENDED       0x0FU
#define PARTITION_PREP                  0x41U
#define PARTITION_LDM                   0x42U
#define PARTITION_UNIX                  0x63U
#define PARTITION_NTFT                  0x80U
#define VALID_NTFT                      0xC0U

/* Additional standard MBR partition types classified by partmgr */
#define PARTITION_LINUX_SWAP            0x82U
#define PARTITION_LINUX_NATIVE          0x83U
#define PARTITION_GPT_PROTECTIVE        0xEEU
#define PARTITION_EFI_SYSTEM            0xEFU

/* Category codes returned by partmgr_classify_mbr_type() */
#define PM_TYPE_UNUSED                  0U
#define PM_TYPE_FAT12                   1U
#define PM_TYPE_FAT16                   2U
#define PM_TYPE_FAT32                   3U
#define PM_TYPE_NTFS_IFS                4U
#define PM_TYPE_EXTENDED                5U
#define PM_TYPE_DYNAMIC_LDM             6U
#define PM_TYPE_LINUX_SWAP              7U
#define PM_TYPE_LINUX_NATIVE            8U
#define PM_TYPE_GPT_PROTECTIVE          9U
#define PM_TYPE_EFI_SYSTEM              10U
#define PM_TYPE_OTHER                   11U

/* Volume manager / disk state notification flags (PM_NOTIFY_*) */
#define PM_NOTIFY_NONE                  0x00000000U
#define PM_NOTIFY_VOLUME_ARRIVAL        0x00000001U
#define PM_NOTIFY_VOLUME_REMOVAL        0x00000002U
#define PM_NOTIFY_SIGNATURE_CHANGE      0x00000004U
#define PM_NOTIFY_LAYOUT_CHANGE         0x00000008U
#define PM_NOTIFY_DUPLICATE_SIG         0x00000010U
#define PM_NOTIFY_DUPLICATE_PATH        0x00000020U
#define PM_NOTIFY_REWRITE_PENDING       0x00000040U
#define PM_NOTIFY_DISK_REMOVE           0x00000080U
#define PM_NOTIFY_POWER_CHANGE          0x00000100U

/* NTSTATUS codes (public/sdk/inc/ntstatus.h) */
#define STATUS_SUCCESS                  0x00000000U
#define STATUS_INVALID_PARAMETER        0xC000000DU
#define STATUS_NO_SUCH_DEVICE           0xC000000EU
#define STATUS_INVALID_DEVICE_REQUEST   0xC0000010U
#define STATUS_END_OF_MEDIA             0x8000001EU
#define STATUS_CONFLICTING_ADDRESSES    0xC0000018U
#define STATUS_INTEGER_OVERFLOW         0xC0000095U
#define STATUS_DUPLICATE_OBJECTID       0xC000022AU
#define STATUS_DISK_FULL                0xC000007FU

/* Layout validation flags returned by partmgr_validate_layout() */
#define PM_VALID_OK                     0x00000000U
#define PM_VALID_OVERFLOW               0x00000001U
#define PM_VALID_ZERO_LENGTH            0x00000002U
#define PM_VALID_OUT_OF_DISK            0x00000004U
#define PM_VALID_OVERLAP                0x00000008U
#define PM_VALID_BAD_STYLE              0x00000010U

/* ---- Static freestanding memory helpers ---- */

static void pm_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = 0U;
    }
}

static void pm_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = src[i];
    }
}

/* ---- Overflow-safe 64-bit arithmetic (no __multi3) ---- */

static uint32_t pm_u64_add(
    uint32_t a_lo, uint32_t a_hi,
    uint32_t b_lo, uint32_t b_hi,
    uint32_t *out_lo, uint32_t *out_hi
) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1U : 0U;
    uint32_t hi = a_hi + b_hi + carry;
    uint32_t hi_carry = 0U;

    if (hi < a_hi || (carry != 0U && hi == a_hi)) {
        hi_carry = 1U;
    }
    *out_lo = lo;
    *out_hi = hi;
    return hi_carry;
}

static int32_t pm_u64_cmp(
    uint32_t a_lo, uint32_t a_hi,
    uint32_t b_lo, uint32_t b_hi
) {
    if (a_hi < b_hi) {
        return -1;
    }
    if (a_hi > b_hi) {
        return 1;
    }
    if (a_lo < b_lo) {
        return -1;
    }
    if (a_lo > b_lo) {
        return 1;
    }
    return 0;
}

/*
 * Widening 32x32 -> 64-bit unsigned multiply using 16-bit limbs so clang
 * never emits a libcall to __multi3.
 */
static void pm_u32_mul_u32(
    uint32_t a, uint32_t b,
    uint32_t *out_lo, uint32_t *out_hi
) {
    uint32_t a0 = a & 0xFFFFU;
    uint32_t a1 = a >> 16;
    uint32_t b0 = b & 0xFFFFU;
    uint32_t b1 = b >> 16;

    uint32_t p00 = a0 * b0;
    uint32_t p01 = a0 * b1;
    uint32_t p10 = a1 * b0;
    uint32_t p11 = a1 * b1;

    uint32_t mid = (p00 >> 16) + (p01 & 0xFFFFU) + (p10 & 0xFFFFU);
    uint32_t lo = (p00 & 0xFFFFU) | (mid << 16);
    uint32_t hi = p11 + (p01 >> 16) + (p10 >> 16) + (mid >> 16);

    *out_lo = lo;
    *out_hi = hi;
}

/* Multiply 64-bit (a_lo, a_hi) by 32-bit b. Returns 1 on 64-bit overflow. */
static uint32_t pm_u64_mul_u32(
    uint32_t a_lo, uint32_t a_hi,
    uint32_t b,
    uint32_t *out_lo, uint32_t *out_hi
) {
    uint32_t lo_lo, lo_hi;
    uint32_t hi_lo, hi_hi;
    uint32_t res_hi;

    pm_u32_mul_u32(a_lo, b, &lo_lo, &lo_hi);
    pm_u32_mul_u32(a_hi, b, &hi_lo, &hi_hi);

    if (hi_hi != 0U) {
        *out_lo = 0U;
        *out_hi = 0U;
        return 1U;
    }

    res_hi = lo_hi + hi_lo;
    if (res_hi < lo_hi) {
        *out_lo = 0U;
        *out_hi = 0U;
        return 1U;
    }

    *out_lo = lo_lo;
    *out_hi = res_hi;
    return 0U;
}

/* ---- Partition table & disk state ---- */

typedef struct _PM_PARTITION_ENTRY {
    uint8_t  in_use;
    uint8_t  partition_style;
    uint8_t  partition_type;
    uint8_t  boot_indicator;
    uint8_t  recognized_partition;
    uint8_t  rewrite_partition;
    uint8_t  reserved[2];
    uint32_t partition_number;
    uint32_t starting_offset_lo;
    uint32_t starting_offset_hi;
    uint32_t partition_length_lo;
    uint32_t partition_length_hi;
    uint32_t hidden_sectors;
    uint8_t  guid[16];
} PM_PARTITION_ENTRY;

typedef struct _PM_SIGNATURE_SLOT {
    uint8_t  in_use;
    uint8_t  reserved[3];
    uint32_t disk_number;
    uint32_t signature;
} PM_SIGNATURE_SLOT;

static PM_PARTITION_ENTRY g_partitions[PARTMGR_MAX_PARTITIONS];
static PM_SIGNATURE_SLOT  g_sig_table[PARTMGR_MAX_SIGNATURES];

static uint32_t g_partition_count = 0U;
static uint8_t  g_disk_style = PARTITION_STYLE_MBR;
static uint8_t  g_is_redundant_path = 0U;
static uint8_t  g_signatures_not_checked = 1U;
static uint8_t  g_past_reinit = 0U;
static uint32_t g_disk_number = 0U;
static uint32_t g_disk_signature = 0U;
static uint32_t g_boot_disk_sig = 0U;
static uint32_t g_sector_size = PARTMGR_DEFAULT_SECTOR_SIZE;
static uint32_t g_disk_size_lo = 0U;
static uint32_t g_disk_size_hi = 0U;
static uint8_t  g_disk_guid[16];
static uint32_t g_notify_flags = PM_NOTIFY_NONE;

/* Scratch outputs for 64-bit return values across wasm32 boundary */
static uint32_t g_last_offset_lo = 0U;
static uint32_t g_last_offset_hi = 0U;
static uint32_t g_last_error_idx_a = 0U;
static uint32_t g_last_error_idx_b = 0U;

/* ---- MBR partition type classifiers (ntdddisk.h) ---- */

WASM_EXPORT uint32_t partmgr_is_recognized_partition(uint8_t part_type) {
    uint8_t base = (uint8_t)(part_type & (uint8_t)(~VALID_NTFT));

    if ((part_type & PARTITION_NTFT) != 0U) {
        if (base == PARTITION_FAT_12 ||
            base == PARTITION_IFS ||
            base == PARTITION_HUGE ||
            base == PARTITION_FAT32 ||
            base == PARTITION_FAT32_XINT13 ||
            base == PARTITION_XINT13) {
            return 1U;
        }
    }

    if (part_type == PARTITION_FAT_12 ||
        part_type == PARTITION_FAT_16 ||
        part_type == PARTITION_IFS ||
        part_type == PARTITION_HUGE ||
        part_type == PARTITION_FAT32 ||
        part_type == PARTITION_FAT32_XINT13 ||
        part_type == PARTITION_XINT13) {
        return 1U;
    }

    return 0U;
}

WASM_EXPORT uint32_t partmgr_is_container_partition(uint8_t part_type) {
    if (part_type == PARTITION_EXTENDED ||
        part_type == PARTITION_XINT13_EXTENDED) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t partmgr_is_ft_partition(uint8_t part_type) {
    if ((part_type & PARTITION_NTFT) != 0U &&
        partmgr_is_recognized_partition(part_type) != 0U) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t partmgr_classify_mbr_type(uint8_t part_type) {
    switch (part_type) {
    case PARTITION_ENTRY_UNUSED:
        return PM_TYPE_UNUSED;
    case PARTITION_FAT_12:
        return PM_TYPE_FAT12;
    case PARTITION_FAT_16:
    case PARTITION_HUGE:
    case PARTITION_XINT13:
        return PM_TYPE_FAT16;
    case PARTITION_FAT32:
    case PARTITION_FAT32_XINT13:
        return PM_TYPE_FAT32;
    case PARTITION_IFS:
        return PM_TYPE_NTFS_IFS;
    case PARTITION_EXTENDED:
    case PARTITION_XINT13_EXTENDED:
        return PM_TYPE_EXTENDED;
    case PARTITION_LDM:
        return PM_TYPE_DYNAMIC_LDM;
    case PARTITION_LINUX_SWAP:
        return PM_TYPE_LINUX_SWAP;
    case PARTITION_LINUX_NATIVE:
        return PM_TYPE_LINUX_NATIVE;
    case PARTITION_GPT_PROTECTIVE:
        return PM_TYPE_GPT_PROTECTIVE;
    case PARTITION_EFI_SYSTEM:
        return PM_TYPE_EFI_SYSTEM;
    default:
        return PM_TYPE_OTHER;
    }
}

/* ---- Reset & disk configuration ---- */

WASM_EXPORT void partmgr_reset(void) {
    pm_zero_bytes((uint8_t *)g_partitions, (uint32_t)sizeof(g_partitions));
    pm_zero_bytes((uint8_t *)g_sig_table, (uint32_t)sizeof(g_sig_table));
    pm_zero_bytes(g_disk_guid, (uint32_t)sizeof(g_disk_guid));

    g_partition_count = 0U;
    g_disk_style = PARTITION_STYLE_MBR;
    g_is_redundant_path = 0U;
    g_signatures_not_checked = 1U;
    g_past_reinit = 0U;
    g_disk_number = 0U;
    g_disk_signature = 0U;
    g_boot_disk_sig = 0U;
    g_sector_size = PARTMGR_DEFAULT_SECTOR_SIZE;
    g_disk_size_lo = 0U;
    g_disk_size_hi = 0U;
    g_notify_flags = PM_NOTIFY_NONE;
    g_last_offset_lo = 0U;
    g_last_offset_hi = 0U;
    g_last_error_idx_a = 0U;
    g_last_error_idx_b = 0U;
}

WASM_EXPORT uint32_t partmgr_configure_disk(
    uint32_t disk_number,
    uint8_t  disk_style,
    uint32_t disk_signature,
    uint32_t sector_size,
    uint32_t disk_size_lo,
    uint32_t disk_size_hi
) {
    if (disk_style > PARTITION_STYLE_RAW) {
        return STATUS_INVALID_PARAMETER;
    }
    if (sector_size == 0U || (sector_size & (sector_size - 1U)) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    g_disk_number = disk_number;
    g_disk_style = disk_style;
    g_disk_signature = disk_signature;
    g_sector_size = sector_size;
    g_disk_size_lo = disk_size_lo;
    g_disk_size_hi = disk_size_hi;
    g_signatures_not_checked = 1U;
    g_notify_flags |= PM_NOTIFY_VOLUME_ARRIVAL | PM_NOTIFY_LAYOUT_CHANGE;
    return STATUS_SUCCESS;
}

WASM_EXPORT void partmgr_set_past_reinit(uint8_t flag) {
    g_past_reinit = (flag != 0U) ? 1U : 0U;
}

WASM_EXPORT void partmgr_set_boot_disk_sig(uint32_t boot_sig) {
    g_boot_disk_sig = boot_sig;
}

WASM_EXPORT uint32_t partmgr_get_disk_style(void) {
    return (uint32_t)g_disk_style;
}

WASM_EXPORT uint32_t partmgr_get_disk_signature(void) {
    return g_disk_signature;
}

WASM_EXPORT uint32_t partmgr_get_sector_size(void) {
    return g_sector_size;
}

WASM_EXPORT uint32_t partmgr_get_partition_count(void) {
    return g_partition_count;
}

WASM_EXPORT uint32_t partmgr_is_redundant_path(void) {
    return (uint32_t)g_is_redundant_path;
}

/* ---- Partition table management (DRIVE_LAYOUT_INFORMATION_EX style) ---- */

WASM_EXPORT uint32_t partmgr_set_partition(
    uint32_t index,
    uint8_t  style,
    uint32_t partition_number,
    uint8_t  partition_type,
    uint8_t  boot_indicator,
    uint8_t  rewrite_partition,
    uint32_t start_lo,
    uint32_t start_hi,
    uint32_t len_lo,
    uint32_t len_hi,
    uint32_t hidden_sectors
) {
    PM_PARTITION_ENTRY *e;
    uint8_t was_in_use;

    if (index >= PARTMGR_MAX_PARTITIONS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (style > PARTITION_STYLE_RAW) {
        return STATUS_INVALID_PARAMETER;
    }

    e = &g_partitions[index];
    was_in_use = e->in_use;

    pm_zero_bytes((uint8_t *)e, (uint32_t)sizeof(*e));
    e->in_use = 1U;
    e->partition_style = style;
    e->partition_type = partition_type;
    e->boot_indicator = (boot_indicator != 0U) ? 1U : 0U;
    e->rewrite_partition = (rewrite_partition != 0U) ? 1U : 0U;
    e->partition_number = partition_number;
    e->starting_offset_lo = start_lo;
    e->starting_offset_hi = start_hi;
    e->partition_length_lo = len_lo;
    e->partition_length_hi = len_hi;
    e->hidden_sectors = hidden_sectors;

    if (style == PARTITION_STYLE_MBR) {
        e->recognized_partition =
            (uint8_t)partmgr_is_recognized_partition(partition_type);
    } else if (style == PARTITION_STYLE_GPT) {
        e->recognized_partition = (len_lo != 0U || len_hi != 0U) ? 1U : 0U;
    } else {
        e->recognized_partition = 0U;
    }

    if (was_in_use == 0U) {
        g_partition_count++;
        g_notify_flags |= PM_NOTIFY_VOLUME_ARRIVAL;
    }
    g_notify_flags |= PM_NOTIFY_LAYOUT_CHANGE;
    if (e->rewrite_partition != 0U) {
        g_notify_flags |= PM_NOTIFY_REWRITE_PENDING;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t partmgr_remove_partition(uint32_t index) {
    if (index >= PARTMGR_MAX_PARTITIONS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_partitions[index].in_use == 0U) {
        return STATUS_NO_SUCH_DEVICE;
    }

    pm_zero_bytes((uint8_t *)&g_partitions[index],
                  (uint32_t)sizeof(g_partitions[index]));
    if (g_partition_count > 0U) {
        g_partition_count--;
    }
    g_notify_flags |= PM_NOTIFY_VOLUME_REMOVAL | PM_NOTIFY_LAYOUT_CHANGE;
    return STATUS_SUCCESS;
}

/* Field selectors for partmgr_get_partition_field() */
#define PM_FIELD_IN_USE         0U
#define PM_FIELD_STYLE          1U
#define PM_FIELD_TYPE           2U
#define PM_FIELD_BOOT           3U
#define PM_FIELD_RECOGNIZED     4U
#define PM_FIELD_REWRITE        5U
#define PM_FIELD_NUMBER         6U
#define PM_FIELD_START_LO       7U
#define PM_FIELD_START_HI       8U
#define PM_FIELD_LEN_LO         9U
#define PM_FIELD_LEN_HI         10U
#define PM_FIELD_HIDDEN_SECTORS 11U

WASM_EXPORT uint32_t partmgr_get_partition_field(uint32_t index, uint32_t field) {
    const PM_PARTITION_ENTRY *e;

    if (index >= PARTMGR_MAX_PARTITIONS) {
        return 0U;
    }
    e = &g_partitions[index];

    switch (field) {
    case PM_FIELD_IN_USE:         return (uint32_t)e->in_use;
    case PM_FIELD_STYLE:          return (uint32_t)e->partition_style;
    case PM_FIELD_TYPE:           return (uint32_t)e->partition_type;
    case PM_FIELD_BOOT:           return (uint32_t)e->boot_indicator;
    case PM_FIELD_RECOGNIZED:     return (uint32_t)e->recognized_partition;
    case PM_FIELD_REWRITE:        return (uint32_t)e->rewrite_partition;
    case PM_FIELD_NUMBER:         return e->partition_number;
    case PM_FIELD_START_LO:       return e->starting_offset_lo;
    case PM_FIELD_START_HI:       return e->starting_offset_hi;
    case PM_FIELD_LEN_LO:         return e->partition_length_lo;
    case PM_FIELD_LEN_HI:         return e->partition_length_hi;
    case PM_FIELD_HIDDEN_SECTORS: return e->hidden_sectors;
    default:                      return 0U;
    }
}

WASM_EXPORT uint32_t partmgr_find_partition_index(uint32_t partition_number) {
    uint32_t i;
    for (i = 0U; i < PARTMGR_MAX_PARTITIONS; i++) {
        if (g_partitions[i].in_use != 0U &&
            g_partitions[i].partition_number == partition_number) {
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

/* ---- GPT / disk GUID & signature tracking (PmAddSignatures) ---- */

WASM_EXPORT void partmgr_set_disk_guid_u32(
    uint32_t d0, uint32_t d1, uint32_t d2, uint32_t d3
) {
    uint32_t words[4];
    words[0] = d0;
    words[1] = d1;
    words[2] = d2;
    words[3] = d3;
    pm_copy_bytes(g_disk_guid, (const uint8_t *)words, 16U);
}

/*
 * Matches partmgr.c PmAddSignatures() GUID-to-ULONG squash:
 *   p = (PULONG)&uuid;
 *   Signature = p[0] ^ p[1] ^ p[2] ^ p[3];
 */
WASM_EXPORT uint32_t partmgr_squash_disk_guid(void) {
    uint32_t words[4];
    pm_copy_bytes((uint8_t *)words, g_disk_guid, 16U);
    return words[0] ^ words[1] ^ words[2] ^ words[3];
}

/*
 * Matches partmgr.c PmAddSignatures() lines 1805-1812:
 * super floppy has at least one partition with Length > 0 and Start == 0.
 */
WASM_EXPORT uint32_t partmgr_is_super_floppy(void) {
    if (g_disk_style == PARTITION_STYLE_MBR &&
        g_partitions[0].in_use != 0U &&
        g_partitions[0].starting_offset_lo == 0U &&
        g_partitions[0].starting_offset_hi == 0U &&
        (g_partitions[0].partition_length_lo != 0U ||
         g_partitions[0].partition_length_hi != 0U)) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t partmgr_register_signature(
    uint32_t disk_number,
    uint32_t signature,
    uint8_t  same_device_identity
) {
    uint32_t i;
    uint32_t free_slot = PARTMGR_MAX_SIGNATURES;

    if (signature == 0U) {
        g_notify_flags |= PM_NOTIFY_SIGNATURE_CHANGE;
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0U; i < PARTMGR_MAX_SIGNATURES; i++) {
        if (g_sig_table[i].in_use != 0U) {
            if (g_sig_table[i].signature == signature &&
                g_sig_table[i].disk_number != disk_number) {
                if (same_device_identity != 0U) {
                    g_is_redundant_path = 1U;
                    g_notify_flags |= PM_NOTIFY_DUPLICATE_PATH;
                    return STATUS_CONFLICTING_ADDRESSES;
                }
                g_notify_flags |=
                    PM_NOTIFY_DUPLICATE_SIG | PM_NOTIFY_SIGNATURE_CHANGE;
                if (g_past_reinit != 0U) {
                    g_notify_flags |= PM_NOTIFY_REWRITE_PENDING;
                }
                return STATUS_DUPLICATE_OBJECTID;
            }
            if (g_sig_table[i].disk_number == disk_number) {
                g_sig_table[i].signature = signature;
                g_signatures_not_checked = 0U;
                return STATUS_SUCCESS;
            }
        } else if (free_slot == PARTMGR_MAX_SIGNATURES) {
            free_slot = i;
        }
    }

    if (free_slot == PARTMGR_MAX_SIGNATURES) {
        return STATUS_DISK_FULL;
    }

    g_sig_table[free_slot].in_use = 1U;
    g_sig_table[free_slot].disk_number = disk_number;
    g_sig_table[free_slot].signature = signature;
    g_signatures_not_checked = 0U;

    if (disk_number == g_disk_number) {
        if (g_boot_disk_sig != 0U) {
            g_disk_signature = g_boot_disk_sig;
            g_sig_table[free_slot].signature = g_boot_disk_sig;
            g_boot_disk_sig = 0U;
            g_notify_flags |= PM_NOTIFY_SIGNATURE_CHANGE;
        } else {
            g_disk_signature = signature;
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t partmgr_get_signatures_not_checked(void) {
    return (uint32_t)g_signatures_not_checked;
}

/* ---- Overlap & layout bounds validation ---- */

WASM_EXPORT uint32_t partmgr_check_overlap(uint32_t idx_a, uint32_t idx_b) {
    const PM_PARTITION_ENTRY *a;
    const PM_PARTITION_ENTRY *b;
    uint32_t a_end_lo, a_end_hi;
    uint32_t b_end_lo, b_end_hi;

    if (idx_a >= PARTMGR_MAX_PARTITIONS || idx_b >= PARTMGR_MAX_PARTITIONS) {
        return 0U;
    }
    if (idx_a == idx_b) {
        return 0U;
    }

    a = &g_partitions[idx_a];
    b = &g_partitions[idx_b];
    if (a->in_use == 0U || b->in_use == 0U) {
        return 0U;
    }
    if ((a->partition_length_lo == 0U && a->partition_length_hi == 0U) ||
        (b->partition_length_lo == 0U && b->partition_length_hi == 0U)) {
        return 0U;
    }

    if (pm_u64_add(a->starting_offset_lo, a->starting_offset_hi,
                   a->partition_length_lo, a->partition_length_hi,
                   &a_end_lo, &a_end_hi) != 0U) {
        return 1U;
    }
    if (pm_u64_add(b->starting_offset_lo, b->starting_offset_hi,
                   b->partition_length_lo, b->partition_length_hi,
                   &b_end_lo, &b_end_hi) != 0U) {
        return 1U;
    }

    /* Overlap iff a.start < b.end && b.start < a.end */
    if (pm_u64_cmp(a->starting_offset_lo, a->starting_offset_hi,
                   b_end_lo, b_end_hi) < 0 &&
        pm_u64_cmp(b->starting_offset_lo, b->starting_offset_hi,
                   a_end_lo, a_end_hi) < 0) {
        return 1U;
    }

    return 0U;
}

WASM_EXPORT uint32_t partmgr_validate_layout(void) {
    uint32_t flags = PM_VALID_OK;
    uint32_t has_disk_size =
        (g_disk_size_lo != 0U || g_disk_size_hi != 0U) ? 1U : 0U;
    uint32_t i, j;

    g_last_error_idx_a = 0xFFFFFFFFU;
    g_last_error_idx_b = 0xFFFFFFFFU;

    if (g_disk_style > PARTITION_STYLE_RAW) {
        return PM_VALID_BAD_STYLE;
    }

    for (i = 0U; i < PARTMGR_MAX_PARTITIONS; i++) {
        const PM_PARTITION_ENTRY *a = &g_partitions[i];
        uint32_t a_end_lo, a_end_hi;

        if (a->in_use == 0U) {
            continue;
        }
        if (a->partition_length_lo == 0U && a->partition_length_hi == 0U) {
            flags |= PM_VALID_ZERO_LENGTH;
            if (g_last_error_idx_a == 0xFFFFFFFFU) {
                g_last_error_idx_a = i;
            }
            continue;
        }
        if (pm_u64_add(a->starting_offset_lo, a->starting_offset_hi,
                       a->partition_length_lo, a->partition_length_hi,
                       &a_end_lo, &a_end_hi) != 0U) {
            flags |= PM_VALID_OVERFLOW;
            if (g_last_error_idx_a == 0xFFFFFFFFU) {
                g_last_error_idx_a = i;
            }
            continue;
        }
        if (has_disk_size != 0U &&
            pm_u64_cmp(a_end_lo, a_end_hi,
                       g_disk_size_lo, g_disk_size_hi) > 0) {
            flags |= PM_VALID_OUT_OF_DISK;
            if (g_last_error_idx_a == 0xFFFFFFFFU) {
                g_last_error_idx_a = i;
            }
        }
    }

    for (i = 0U; i < PARTMGR_MAX_PARTITIONS; i++) {
        const PM_PARTITION_ENTRY *a = &g_partitions[i];
        if (a->in_use == 0U) {
            continue;
        }
        /* Extended MBR containers legitimately enclose logical partitions. */
        if (a->partition_style == PARTITION_STYLE_MBR &&
            partmgr_is_container_partition(a->partition_type) != 0U) {
            continue;
        }
        for (j = i + 1U; j < PARTMGR_MAX_PARTITIONS; j++) {
            const PM_PARTITION_ENTRY *b = &g_partitions[j];
            if (b->in_use == 0U) {
                continue;
            }
            if (b->partition_style == PARTITION_STYLE_MBR &&
                partmgr_is_container_partition(b->partition_type) != 0U) {
                continue;
            }
            if (partmgr_check_overlap(i, j) != 0U) {
                flags |= PM_VALID_OVERLAP;
                if (g_last_error_idx_a == 0xFFFFFFFFU) {
                    g_last_error_idx_a = i;
                    g_last_error_idx_b = j;
                }
            }
        }
    }

    return flags;
}

WASM_EXPORT uint32_t partmgr_get_last_error_idx_a(void) {
    return g_last_error_idx_a;
}

WASM_EXPORT uint32_t partmgr_get_last_error_idx_b(void) {
    return g_last_error_idx_b;
}

/* ---- Volume offset & LBA translation ---- */

WASM_EXPORT uint32_t partmgr_translate_offset(
    uint32_t partition_number,
    uint32_t rel_lo,
    uint32_t rel_hi,
    uint32_t len_lo,
    uint32_t len_hi
) {
    uint32_t idx;
    const PM_PARTITION_ENTRY *e;
    uint32_t end_lo, end_hi;
    uint32_t abs_lo, abs_hi;

    g_last_offset_lo = 0U;
    g_last_offset_hi = 0U;

    idx = partmgr_find_partition_index(partition_number);
    if (idx == 0xFFFFFFFFU) {
        return STATUS_NO_SUCH_DEVICE;
    }

    e = &g_partitions[idx];

    /* Check [rel, rel + len) does not overflow 64-bit */
    if (pm_u64_add(rel_lo, rel_hi, len_lo, len_hi, &end_lo, &end_hi) != 0U) {
        return STATUS_INTEGER_OVERFLOW;
    }

    /* Check [rel, rel + len) stays inside partition bounds */
    if (pm_u64_cmp(end_lo, end_hi,
                   e->partition_length_lo, e->partition_length_hi) > 0) {
        return STATUS_END_OF_MEDIA;
    }

    /* Translate to disk-absolute byte offset */
    if (pm_u64_add(e->starting_offset_lo, e->starting_offset_hi,
                   rel_lo, rel_hi, &abs_lo, &abs_hi) != 0U) {
        return STATUS_INTEGER_OVERFLOW;
    }

    g_last_offset_lo = abs_lo;
    g_last_offset_hi = abs_hi;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t partmgr_lba_to_bytes(
    uint32_t lba_lo,
    uint32_t lba_hi,
    uint32_t sector_size
) {
    uint32_t out_lo, out_hi;

    g_last_offset_lo = 0U;
    g_last_offset_hi = 0U;

    if (sector_size == 0U || (sector_size & (sector_size - 1U)) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (pm_u64_mul_u32(lba_lo, lba_hi, sector_size, &out_lo, &out_hi) != 0U) {
        return STATUS_INTEGER_OVERFLOW;
    }

    g_last_offset_lo = out_lo;
    g_last_offset_hi = out_hi;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t partmgr_translate_lba(
    uint32_t partition_number,
    uint32_t rel_lba_lo,
    uint32_t rel_lba_hi,
    uint32_t sector_count
) {
    uint32_t rel_lo, rel_hi;
    uint32_t len_lo, len_hi;

    g_last_offset_lo = 0U;
    g_last_offset_hi = 0U;

    if (pm_u64_mul_u32(rel_lba_lo, rel_lba_hi, g_sector_size,
                       &rel_lo, &rel_hi) != 0U) {
        return STATUS_INTEGER_OVERFLOW;
    }
    if (pm_u64_mul_u32(sector_count, 0U, g_sector_size,
                       &len_lo, &len_hi) != 0U) {
        return STATUS_INTEGER_OVERFLOW;
    }

    return partmgr_translate_offset(partition_number, rel_lo, rel_hi,
                                    len_lo, len_hi);
}

WASM_EXPORT uint32_t partmgr_find_partition_for_offset(
    uint32_t disk_lo,
    uint32_t disk_hi
) {
    uint32_t i;
    for (i = 0U; i < PARTMGR_MAX_PARTITIONS; i++) {
        const PM_PARTITION_ENTRY *e = &g_partitions[i];
        uint32_t end_lo, end_hi;

        if (e->in_use == 0U) {
            continue;
        }
        if (e->partition_style == PARTITION_STYLE_MBR &&
            partmgr_is_container_partition(e->partition_type) != 0U) {
            continue;
        }
        if (pm_u64_add(e->starting_offset_lo, e->starting_offset_hi,
                       e->partition_length_lo, e->partition_length_hi,
                       &end_lo, &end_hi) != 0U) {
            continue;
        }
        if (pm_u64_cmp(disk_lo, disk_hi,
                       e->starting_offset_lo, e->starting_offset_hi) >= 0 &&
            pm_u64_cmp(disk_lo, disk_hi, end_lo, end_hi) < 0) {
            return e->partition_number;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t partmgr_get_last_offset_lo(void) {
    return g_last_offset_lo;
}

WASM_EXPORT uint32_t partmgr_get_last_offset_hi(void) {
    return g_last_offset_hi;
}

/* ---- Volume manager notification flags ---- */

WASM_EXPORT uint32_t partmgr_get_notify_flags(void) {
    return g_notify_flags;
}

WASM_EXPORT uint32_t partmgr_set_notify_flags(uint32_t flags) {
    g_notify_flags |= flags;
    return g_notify_flags;
}

WASM_EXPORT uint32_t partmgr_clear_notify_flags(uint32_t mask) {
    uint32_t prev = g_notify_flags;
    g_notify_flags &= ~mask;
    return prev;
}

WASM_EXPORT uint32_t partmgr_notify_disk_removal(void) {
    g_notify_flags |= PM_NOTIFY_DISK_REMOVE | PM_NOTIFY_VOLUME_REMOVAL;
    return g_notify_flags;
}
