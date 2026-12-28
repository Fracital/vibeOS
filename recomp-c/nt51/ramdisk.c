/*
 * NT 5.1 (Windows XP SP1) RAM Disk Driver (ramdisk.sys /
 * drivers/storage/ramdisk) core virtual disk option validation, sliding
 * view-window LRU cache tracker, synthesized DISK_GEOMETRY calculator,
 * FSCTL/IOCTL and option classifiers, and sector-aligned read/write bounds
 * validator ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntddramd.h:
 *       RAMDISK_TYPE_FILE_BACKED_DISK (1), RAMDISK_TYPE_FILE_BACKED_VOLUME (2),
 *       RAMDISK_TYPE_BOOT_DISK (3), RAMDISK_TYPE_VIRTUAL_FLOPPY (4),
 *       RAMDISK_IS_FILE_BACKED(_type), RAMDISK_CREATE_OPTIONS bitfields
 *       (Readonly, Fixed, NoDriveLetter, NoDosDevice, Hidden),
 *       FSCTL_CREATE_RAM_DISK, FSCTL_MARK_RAM_DISK_FOR_DELETION,
 *       FSCTL_QUERY_RAM_DISK.
 *   - public/sdk/inc/devioctl.h:
 *       FILE_DEVICE_DISK (0x00000007), FILE_DEVICE_VIRTUAL_DISK (0x00000024).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS (0x00000000), STATUS_INVALID_PARAMETER (0xC000000D),
 *       STATUS_INVALID_DEVICE_REQUEST (0xC0000010),
 *       STATUS_NONEXISTENT_SECTOR (0xC0000015),
 *       STATUS_INSUFFICIENT_RESOURCES (0xC000009A),
 *       STATUS_MEDIA_WRITE_PROTECTED (0xC00000A2).
 *   - drivers/storage/ramdisk/ramdisk.h:
 *       MINIMUM_MINIMUM_VIEW_COUNT (2), DEFAULT_DEFAULT_VIEW_COUNT (16),
 *       DEFAULT_MAXIMUM_VIEW_COUNT (64), MAXIMUM_MAXIMUM_VIEW_COUNT (256),
 *       MINIMUM_MINIMUM_VIEW_LENGTH (64 KiB),
 *       DEFAULT_DEFAULT_VIEW_LENGTH (1 MiB),
 *       DEFAULT_MAXIMUM_VIEW_LENGTH (256 MiB),
 *       MAXIMUM_MAXIMUM_VIEW_LENGTH (1 GiB),
 *       MINIMUM_MAXIMUM_PER_DISK_VIEW_LENGTH (16 MiB),
 *       DEFAULT_MAXIMUM_PER_DISK_VIEW_LENGTH (256 MiB),
 *       VIEW descriptor fields (Offset, Length, ReferenceCount, Permanent).
 *   - drivers/storage/ramdisk/ioctl.c:
 *       RamdiskCreateDiskDevice() option normalization, view clamping and
 *       halving loop, and default geometry calculation (512 B/sector,
 *       128 sectors/track, 16 tracks/cylinder, ceiling cylinder count).
 *   - drivers/storage/ramdisk/utils.c:
 *       RamdiskMapPages() / RamdiskUnmapPages() sliding view window LRU logic.
 *   - drivers/storage/ramdisk/readwrite.c:
 *       RamdiskReadWrite() sector alignment, overflow, bounds, and write
 *       protection checks.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no __multi3, static buffers only, plain ASCII only.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 status codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                 0x00000000U
#define STATUS_INVALID_PARAMETER       0xC000000DU
#define STATUS_INVALID_DEVICE_REQUEST  0xC0000010U
#define STATUS_NONEXISTENT_SECTOR      0xC0000015U
#define STATUS_INSUFFICIENT_RESOURCES  0xC000009AU
#define STATUS_MEDIA_WRITE_PROTECTED   0xC00000A2U

/* ---- Device types and FSCTL codes (devioctl.h, ntddramd.h) ---- */

#define FILE_DEVICE_DISK               0x00000007U
#define FILE_DEVICE_VIRTUAL_DISK       0x00000024U

#define CTL_CODE(dev, fn, method, access) \
    (((dev) << 16) | ((access) << 14) | ((fn) << 2) | (method))

#define FSCTL_CREATE_RAM_DISK \
    CTL_CODE(FILE_DEVICE_VIRTUAL_DISK, 0U, 0U, 0U)  /* 0x00240000 */
#define FSCTL_MARK_RAM_DISK_FOR_DELETION \
    CTL_CODE(FILE_DEVICE_VIRTUAL_DISK, 1U, 0U, 0U)  /* 0x00240004 */
#define FSCTL_QUERY_RAM_DISK \
    CTL_CODE(FILE_DEVICE_VIRTUAL_DISK, 2U, 0U, 0U)  /* 0x00240008 */

/* ---- RAM disk types (public/sdk/inc/ntddramd.h) ---- */

#define RAMDISK_TYPE_FILE_BACKED_DISK    1U
#define RAMDISK_TYPE_FILE_BACKED_VOLUME  2U
#define RAMDISK_TYPE_BOOT_DISK           3U
#define RAMDISK_TYPE_VIRTUAL_FLOPPY      4U

/* ---- RAMDISK_CREATE_OPTIONS bits (ntddramd.h + extended flags) ---- */

#define RAMDISK_OPT_READONLY             0x00000001U  /* Readonly */
#define RAMDISK_OPT_FIXED                0x00000002U  /* Fixed */
#define RAMDISK_OPT_NO_DRIVE_LETTER      0x00000004U  /* NoDriveLetter */
#define RAMDISK_OPT_NO_DOS_DEVICE        0x00000008U  /* NoDosDevice */
#define RAMDISK_OPT_HIDDEN               0x00000010U  /* Hidden */
/* Extended export flags (paired with Win2k3+/ramdisk helper semantics) */
#define RAMDISK_OPT_EXPORT_AS_REMOVABLE  0x00000020U
#define RAMDISK_OPT_EXPORT_AS_CDROM      0x00000040U

#define RAMDISK_OPT_NT51_MASK            0x0000001FU
#define RAMDISK_OPT_KNOWN_MASK           0x0000007FU

/* ---- View window limits (drivers/storage/ramdisk/ramdisk.h) ---- */

#define MINIMUM_MINIMUM_VIEW_COUNT            2U
#define DEFAULT_DEFAULT_VIEW_COUNT            16U
#define DEFAULT_MAXIMUM_VIEW_COUNT            64U
#define MAXIMUM_MAXIMUM_VIEW_COUNT            256U

#define MINIMUM_MINIMUM_VIEW_LENGTH           (64U * 1024U)
#define DEFAULT_DEFAULT_VIEW_LENGTH           (1U * 1024U * 1024U)
#define DEFAULT_MAXIMUM_VIEW_LENGTH           (256U * 1024U * 1024U)
#define MAXIMUM_MAXIMUM_VIEW_LENGTH           (1024U * 1024U * 1024U)

#define MINIMUM_MAXIMUM_PER_DISK_VIEW_LENGTH  (16U * 1024U * 1024U)
#define DEFAULT_MAXIMUM_PER_DISK_VIEW_LENGTH  (256U * 1024U * 1024U)

/* ---- Media types (public/ddk/inc/ntdddisk.h) ---- */

#define MEDIA_TYPE_UNKNOWN      0x00U
#define MEDIA_TYPE_F3_1PT44_512 0x02U
#define MEDIA_TYPE_F3_2PT88_512 0x03U
#define MEDIA_TYPE_REMOVABLE    0x0BU
#define MEDIA_TYPE_FIXED        0x0CU

/* ---- View slot flags ---- */

#define VIEW_FLAG_MAPPED     0x01U
#define VIEW_FLAG_PERMANENT  0x02U
#define VIEW_FLAG_DIRTY      0x04U

#define VIEW_INVALID_SLOT    0xFFFFFFFFU

/* ---- Static module state (keeps wasm32 stack minimal) ---- */

typedef struct {
    uint32_t offset_lo;
    uint32_t offset_hi;
    uint32_t length;
    uint32_t ref_count;
    uint32_t last_use_tick;
    uint8_t  flags;
    uint8_t  pad[3];
} ramdisk_view_t;

static ramdisk_view_t g_views[MAXIMUM_MAXIMUM_VIEW_COUNT];
static uint32_t g_view_count = 0U;
static uint32_t g_view_length = 0U;
static uint32_t g_disk_offset = 0U;
static uint32_t g_file_end_lo = 0U;
static uint32_t g_file_end_hi = 0U;
static uint32_t g_tick = 0U;

static uint32_t g_last_hit = 0U;
static uint32_t g_last_evicted = 0U;
static uint32_t g_last_actual_length = 0U;
static uint32_t g_hit_count = 0U;
static uint32_t g_miss_count = 0U;
static uint32_t g_evict_count = 0U;

/* Validated create options state */
static uint32_t g_val_view_count = 0U;
static uint32_t g_val_view_length = 0U;
static uint32_t g_val_options = 0U;

/* Synthesized geometry state */
static uint32_t g_geom_cyl_lo = 0U;
static uint32_t g_geom_cyl_hi = 0U;
static uint32_t g_geom_tracks = 0U;
static uint32_t g_geom_sectors = 0U;
static uint32_t g_geom_bytes_per_sector = 0U;
static uint32_t g_geom_bytes_per_cyl = 0U;
static uint32_t g_geom_media_type = 0U;

/* ---- Internal helpers (no libc, no __multi3) ---- */

static void zero_bytes(void *ptr, uint32_t count) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0U; i < count; i++) {
        p[i] = 0U;
    }
}

static uint8_t u64_add_overflow(
    uint32_t a_lo, uint32_t a_hi,
    uint32_t b_lo, uint32_t b_hi,
    uint32_t *out_lo, uint32_t *out_hi
) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1U : 0U;
    uint32_t hi = a_hi + b_hi + carry;
    uint8_t overflow = 0U;
    if (hi < a_hi || (carry != 0U && hi == a_hi)) {
        overflow = 1U;
    }
    *out_lo = lo;
    *out_hi = hi;
    return overflow;
}

static int u64_gt(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi > b_hi;
    }
    return a_lo > b_lo;
}

static int u64_ge(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi > b_hi;
    }
    return a_lo >= b_lo;
}

static int u64_lt(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi < b_hi;
    }
    return a_lo < b_lo;
}

static void u64_sub(
    uint32_t a_lo, uint32_t a_hi,
    uint32_t b_lo, uint32_t b_hi,
    uint32_t *out_lo, uint32_t *out_hi
) {
    uint32_t borrow = (a_lo < b_lo) ? 1U : 0U;
    *out_lo = a_lo - b_lo;
    *out_hi = a_hi - b_hi - borrow;
}

static uint8_t is_power_of_two(uint32_t v) {
    return (v != 0U && (v & (v - 1U)) == 0U) ? 1U : 0U;
}

/*
 * Check whether (count * length) > limit without 64-bit multiplication.
 * Both count and length are uint32_t, limit is uint32_t.
 */
static uint8_t view_budget_exceeded(uint32_t count, uint32_t length, uint32_t limit) {
    if (count == 0U || length == 0U) {
        return 0U;
    }
    return (count > (limit / length)) ? 1U : 0U;
}

static uint32_t normalize_options_internal(uint32_t disk_type, uint32_t options) {
    uint32_t out = options & RAMDISK_OPT_KNOWN_MASK;

    if (disk_type == RAMDISK_TYPE_BOOT_DISK) {
        /* ioctl.c: For a boot disk, Fixed=TRUE and all NT5.1 options=FALSE. */
        out = RAMDISK_OPT_FIXED;
    } else if (disk_type == RAMDISK_TYPE_VIRTUAL_FLOPPY) {
        /* ioctl.c: For a virtual floppy, Fixed=TRUE, NoDriveLetter=TRUE. */
        out = RAMDISK_OPT_FIXED | RAMDISK_OPT_NO_DRIVE_LETTER;
    } else {
        if (out & RAMDISK_OPT_EXPORT_AS_CDROM) {
            /* CD-ROM exports are read-only and removable. */
            out |= RAMDISK_OPT_READONLY | RAMDISK_OPT_EXPORT_AS_REMOVABLE;
            out &= ~RAMDISK_OPT_FIXED;
        }
        if (out & RAMDISK_OPT_EXPORT_AS_REMOVABLE) {
            out &= ~RAMDISK_OPT_FIXED;
        }
    }

    return out;
}

/* ---- Option and create-input validators ---- */

WASM_EXPORT uint32_t nt51_ramdisk_is_file_backed(uint32_t disk_type) {
    /* ntddramd.h: RAMDISK_IS_FILE_BACKED(_type), rejecting type 0. */
    return (disk_type == RAMDISK_TYPE_FILE_BACKED_DISK ||
            disk_type == RAMDISK_TYPE_FILE_BACKED_VOLUME) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_normalize_options(uint32_t disk_type, uint32_t options) {
    return normalize_options_internal(disk_type, options);
}

WASM_EXPORT uint32_t nt51_ramdisk_clamp_view_config(
    uint32_t view_count,
    uint32_t view_length,
    uint32_t max_per_disk_view_length
) {
    uint32_t vc = view_count;
    uint32_t vl = view_length;
    uint32_t max_total = max_per_disk_view_length;

    if (max_total < MINIMUM_MAXIMUM_PER_DISK_VIEW_LENGTH) {
        max_total = DEFAULT_MAXIMUM_PER_DISK_VIEW_LENGTH;
    }

    /* ioctl.c lines 1559-1575 */
    if (vc == 0U) {
        vc = DEFAULT_DEFAULT_VIEW_COUNT;
    } else if (vc < MINIMUM_MINIMUM_VIEW_COUNT) {
        vc = MINIMUM_MINIMUM_VIEW_COUNT;
    } else if (vc > DEFAULT_MAXIMUM_VIEW_COUNT) {
        vc = DEFAULT_MAXIMUM_VIEW_COUNT;
    }

    if (vl == 0U) {
        vl = DEFAULT_DEFAULT_VIEW_LENGTH;
    } else if (vl < MINIMUM_MINIMUM_VIEW_LENGTH) {
        vl = MINIMUM_MINIMUM_VIEW_LENGTH;
    } else if (vl > DEFAULT_MAXIMUM_VIEW_LENGTH) {
        vl = DEFAULT_MAXIMUM_VIEW_LENGTH;
    }

    /* ioctl.c lines 1595-1653: halve view count, then view length. */
    while (view_budget_exceeded(vc, vl, max_total) != 0U) {
        if (vc > MINIMUM_MINIMUM_VIEW_COUNT) {
            vc >>= 1;
            if (vc < MINIMUM_MINIMUM_VIEW_COUNT) {
                vc = MINIMUM_MINIMUM_VIEW_COUNT;
            }
        } else if (vl > MINIMUM_MINIMUM_VIEW_LENGTH) {
            vl >>= 1;
            if (vl < MINIMUM_MINIMUM_VIEW_LENGTH) {
                vl = MINIMUM_MINIMUM_VIEW_LENGTH;
            }
        } else {
            vc = DEFAULT_DEFAULT_VIEW_COUNT;
            vl = DEFAULT_DEFAULT_VIEW_LENGTH;
            break;
        }
    }

    g_val_view_count = vc;
    g_val_view_length = vl;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_validate_create_options(
    uint32_t disk_type,
    uint32_t base_page,
    uint32_t disk_length_lo,
    uint32_t disk_length_hi,
    uint32_t view_count,
    uint32_t view_length,
    uint32_t options
) {
    if (disk_length_lo == 0U && disk_length_hi == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    if (disk_type == RAMDISK_TYPE_FILE_BACKED_DISK ||
        disk_type == RAMDISK_TYPE_FILE_BACKED_VOLUME) {
        nt51_ramdisk_clamp_view_config(
            view_count,
            view_length,
            DEFAULT_MAXIMUM_PER_DISK_VIEW_LENGTH
        );
    } else if (disk_type == RAMDISK_TYPE_BOOT_DISK) {
        /* ioctl.c: Base page for boot disk must be non-zero. */
        if (base_page == 0U) {
            return STATUS_INVALID_PARAMETER;
        }
        g_val_view_count = 0U;
        g_val_view_length = 0U;
    } else if (disk_type == RAMDISK_TYPE_VIRTUAL_FLOPPY) {
        g_val_view_count = 0U;
        g_val_view_length = 0U;
    } else {
        return STATUS_INVALID_PARAMETER;
    }

    g_val_options = normalize_options_internal(disk_type, options);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_validate_create_input(
    uint32_t version,
    uint32_t expected_version,
    uint32_t disk_type,
    uint32_t base_page,
    uint32_t disk_length_lo,
    uint32_t disk_length_hi,
    uint32_t disk_offset,
    uint32_t backing_size_lo,
    uint32_t backing_size_hi,
    uint32_t view_count,
    uint32_t view_length,
    uint32_t options
) {
    uint32_t status;
    uint32_t end_lo;
    uint32_t end_hi;

    /* ioctl.c: createInput->Version must match sizeof(RAMDISK_CREATE_INPUT). */
    if (expected_version != 0U && version != expected_version) {
        return STATUS_INVALID_PARAMETER;
    }

    status = nt51_ramdisk_validate_create_options(
        disk_type,
        base_page,
        disk_length_lo,
        disk_length_hi,
        view_count,
        view_length,
        options
    );
    if (status != STATUS_SUCCESS) {
        return status;
    }

    /* Check DiskOffset + DiskLength overflow and backing file bounds. */
    if (u64_add_overflow(disk_length_lo, disk_length_hi, disk_offset, 0U, &end_lo, &end_hi) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    if (nt51_ramdisk_is_file_backed(disk_type) != 0U) {
        if (u64_gt(end_lo, end_hi, backing_size_lo, backing_size_hi)) {
            return STATUS_INVALID_PARAMETER;
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_validated_view_count(void) {
    return g_val_view_count;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_validated_view_length(void) {
    return g_val_view_length;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_validated_options(void) {
    return g_val_options;
}

/* ---- Sliding view-window LRU cache tracker (utils.c) ---- */

WASM_EXPORT uint32_t nt51_ramdisk_view_cache_init(
    uint32_t view_count,
    uint32_t view_length,
    uint32_t disk_offset,
    uint32_t disk_length_lo,
    uint32_t disk_length_hi
) {
    uint32_t end_lo;
    uint32_t end_hi;

    if (view_count < MINIMUM_MINIMUM_VIEW_COUNT ||
        view_count > MAXIMUM_MAXIMUM_VIEW_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    if (is_power_of_two(view_length) == 0U ||
        view_length < MINIMUM_MINIMUM_VIEW_LENGTH ||
        view_length > MAXIMUM_MAXIMUM_VIEW_LENGTH) {
        return STATUS_INVALID_PARAMETER;
    }
    if (u64_add_overflow(disk_length_lo, disk_length_hi, disk_offset, 0U, &end_lo, &end_hi) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    zero_bytes(g_views, (uint32_t)sizeof(g_views));
    g_view_count = view_count;
    g_view_length = view_length;
    g_disk_offset = disk_offset;
    g_file_end_lo = end_lo;
    g_file_end_hi = end_hi;
    g_tick = 0U;
    g_last_hit = 0U;
    g_last_evicted = 0U;
    g_last_actual_length = 0U;
    g_hit_count = 0U;
    g_miss_count = 0U;
    g_evict_count = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_map(
    uint32_t offset_lo,
    uint32_t offset_hi,
    uint32_t req_length
) {
    uint32_t file_off_lo;
    uint32_t file_off_hi;
    uint32_t i;
    uint32_t victim;
    uint32_t oldest_tick;
    uint32_t aligned_lo;
    uint32_t aligned_hi;
    uint32_t map_len;
    uint32_t rem_lo;
    uint32_t rem_hi;
    uint32_t view_rel;
    uint32_t avail;

    if (g_view_count == 0U || g_view_length == 0U) {
        return VIEW_INVALID_SLOT;
    }

    if (u64_add_overflow(offset_lo, offset_hi, g_disk_offset, 0U, &file_off_lo, &file_off_hi) != 0U) {
        return VIEW_INVALID_SLOT;
    }

    if (u64_ge(file_off_lo, file_off_hi, g_file_end_lo, g_file_end_hi)) {
        return VIEW_INVALID_SLOT;
    }

    g_tick++;

    /* Pass 1: search mapped views for a hit covering file_off. */
    for (i = 0U; i < g_view_count; i++) {
        ramdisk_view_t *v = &g_views[i];
        uint32_t v_end_lo;
        uint32_t v_end_hi;

        if ((v->flags & VIEW_FLAG_MAPPED) == 0U) {
            continue;
        }
        if (u64_add_overflow(v->offset_lo, v->offset_hi, v->length, 0U, &v_end_lo, &v_end_hi) != 0U) {
            continue;
        }
        if (u64_ge(file_off_lo, file_off_hi, v->offset_lo, v->offset_hi) &&
            u64_lt(file_off_lo, file_off_hi, v_end_lo, v_end_hi)) {
            if ((v->flags & VIEW_FLAG_PERMANENT) == 0U) {
                v->ref_count++;
            }
            v->last_use_tick = g_tick;

            view_rel = file_off_lo - v->offset_lo;
            avail = v->length - view_rel;
            if (req_length != 0U && avail > req_length) {
                avail = req_length;
            }

            g_last_hit = 1U;
            g_last_evicted = 0U;
            g_last_actual_length = avail;
            g_hit_count++;
            return i;
        }
    }

    /* Pass 2: miss. Prefer an unmapped slot, else evict LRU unpinned slot. */
    victim = VIEW_INVALID_SLOT;
    oldest_tick = 0xFFFFFFFFU;

    for (i = 0U; i < g_view_count; i++) {
        if ((g_views[i].flags & VIEW_FLAG_MAPPED) == 0U) {
            victim = i;
            break;
        }
    }

    if (victim == VIEW_INVALID_SLOT) {
        for (i = 0U; i < g_view_count; i++) {
            ramdisk_view_t *v = &g_views[i];
            if ((v->flags & VIEW_FLAG_PERMANENT) != 0U || v->ref_count != 0U) {
                continue;
            }
            if (victim == VIEW_INVALID_SLOT || v->last_use_tick < oldest_tick) {
                victim = i;
                oldest_tick = v->last_use_tick;
            }
        }
    }

    if (victim == VIEW_INVALID_SLOT) {
        /* All views are pinned or actively referenced. */
        g_last_hit = 0U;
        g_last_evicted = 0U;
        g_last_actual_length = 0U;
        g_miss_count++;
        return VIEW_INVALID_SLOT;
    }

    g_last_evicted = ((g_views[victim].flags & VIEW_FLAG_MAPPED) != 0U) ? 1U : 0U;
    if (g_last_evicted != 0U) {
        g_evict_count++;
    }

    /* Align down to ViewLength boundary (guaranteed power of two). */
    aligned_lo = file_off_lo & ~(g_view_length - 1U);
    aligned_hi = file_off_hi;

    u64_sub(g_file_end_lo, g_file_end_hi, aligned_lo, aligned_hi, &rem_lo, &rem_hi);
    map_len = g_view_length;
    if (rem_hi == 0U && rem_lo < map_len) {
        map_len = rem_lo;
    }

    g_views[victim].offset_lo = aligned_lo;
    g_views[victim].offset_hi = aligned_hi;
    g_views[victim].length = map_len;
    g_views[victim].ref_count = 1U;
    g_views[victim].last_use_tick = g_tick;
    g_views[victim].flags = VIEW_FLAG_MAPPED;

    view_rel = file_off_lo - aligned_lo;
    avail = map_len - view_rel;
    if (req_length != 0U && avail > req_length) {
        avail = req_length;
    }

    g_last_hit = 0U;
    g_last_actual_length = avail;
    g_miss_count++;
    return victim;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_unmap(uint32_t slot) {
    if (slot >= g_view_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((g_views[slot].flags & VIEW_FLAG_MAPPED) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((g_views[slot].flags & VIEW_FLAG_PERMANENT) == 0U && g_views[slot].ref_count > 0U) {
        g_views[slot].ref_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_pin(uint32_t slot, uint8_t pinned) {
    if (slot >= g_view_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((g_views[slot].flags & VIEW_FLAG_MAPPED) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (pinned != 0U) {
        g_views[slot].flags |= VIEW_FLAG_PERMANENT;
    } else {
        g_views[slot].flags &= (uint8_t)~VIEW_FLAG_PERMANENT;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_mark_dirty(uint32_t slot, uint8_t dirty) {
    if (slot >= g_view_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((g_views[slot].flags & VIEW_FLAG_MAPPED) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (dirty != 0U) {
        g_views[slot].flags |= VIEW_FLAG_DIRTY;
    } else {
        g_views[slot].flags &= (uint8_t)~VIEW_FLAG_DIRTY;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_flush_dirty_count(void) {
    uint32_t i;
    uint32_t flushed = 0U;
    for (i = 0U; i < g_view_count; i++) {
        if ((g_views[i].flags & (VIEW_FLAG_MAPPED | VIEW_FLAG_DIRTY)) ==
            (VIEW_FLAG_MAPPED | VIEW_FLAG_DIRTY)) {
            g_views[i].flags &= (uint8_t)~VIEW_FLAG_DIRTY;
            flushed++;
        }
    }
    return flushed;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_slot_offset_lo(uint32_t slot) {
    return (slot < g_view_count) ? g_views[slot].offset_lo : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_slot_offset_hi(uint32_t slot) {
    return (slot < g_view_count) ? g_views[slot].offset_hi : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_slot_length(uint32_t slot) {
    return (slot < g_view_count) ? g_views[slot].length : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_slot_refcount(uint32_t slot) {
    return (slot < g_view_count) ? g_views[slot].ref_count : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_slot_flags(uint32_t slot) {
    return (slot < g_view_count) ? (uint32_t)g_views[slot].flags : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_last_hit(void) {
    return g_last_hit;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_last_evicted(void) {
    return g_last_evicted;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_last_actual_length(void) {
    return g_last_actual_length;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_hit_count(void) {
    return g_hit_count;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_miss_count(void) {
    return g_miss_count;
}

WASM_EXPORT uint32_t nt51_ramdisk_view_get_evict_count(void) {
    return g_evict_count;
}

/* ---- Synthesized DISK_GEOMETRY calculator (ioctl.c lines 2040-2110) ---- */

WASM_EXPORT uint32_t nt51_ramdisk_calc_geometry(
    uint32_t disk_type,
    uint32_t disk_length_lo,
    uint32_t disk_length_hi,
    uint32_t options
) {
    uint32_t norm_opts;
    uint32_t shift;
    uint32_t mask;
    uint32_t cyl_lo;
    uint32_t cyl_hi;

    if (disk_length_lo == 0U && disk_length_hi == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    norm_opts = normalize_options_internal(disk_type, options);

    if ((norm_opts & RAMDISK_OPT_EXPORT_AS_CDROM) != 0U) {
        /* Standard CD-ROM 2048 B sector geometry (4 MiB cylinders). */
        g_geom_bytes_per_sector = 2048U;
        g_geom_sectors = 32U;
        g_geom_tracks = 64U;
        g_geom_bytes_per_cyl = 2048U * 32U * 64U; /* 4 MiB = 1 << 22 */
        g_geom_media_type = MEDIA_TYPE_REMOVABLE;
        shift = 22U;
    } else if (disk_length_hi == 0U && disk_length_lo == 1474560U) {
        /* Standard 3.5" 1.44 MB floppy (80/2/18/512). */
        g_geom_cyl_lo = 80U;
        g_geom_cyl_hi = 0U;
        g_geom_tracks = 2U;
        g_geom_sectors = 18U;
        g_geom_bytes_per_sector = 512U;
        g_geom_bytes_per_cyl = 512U * 18U * 2U;
        g_geom_media_type = MEDIA_TYPE_F3_1PT44_512;
        return STATUS_SUCCESS;
    } else if (disk_length_hi == 0U && disk_length_lo == 2949120U) {
        /* Standard 3.5" 2.88 MB floppy (80/2/36/512). */
        g_geom_cyl_lo = 80U;
        g_geom_cyl_hi = 0U;
        g_geom_tracks = 2U;
        g_geom_sectors = 36U;
        g_geom_bytes_per_sector = 512U;
        g_geom_bytes_per_cyl = 512U * 36U * 2U;
        g_geom_media_type = MEDIA_TYPE_F3_2PT88_512;
        return STATUS_SUCCESS;
    } else {
        /* NT 5.1 ioctl.c default: 512 B/sector, 0x80 spt, 0x10 heads (1 MiB cyl). */
        g_geom_bytes_per_sector = 0x200U;
        g_geom_sectors = 0x80U;
        g_geom_tracks = 0x10U;
        g_geom_bytes_per_cyl = 0x200U * 0x80U * 0x10U; /* 1 MiB = 1 << 20 */
        g_geom_media_type = ((norm_opts & RAMDISK_OPT_FIXED) != 0U)
            ? MEDIA_TYPE_FIXED
            : MEDIA_TYPE_REMOVABLE;
        shift = 20U;
    }

    /* ceil(disk_length / (1 << shift)) using 32-bit lo/hi shifts. */
    mask = (1U << shift) - 1U;
    cyl_lo = (disk_length_lo >> shift) | (disk_length_hi << (32U - shift));
    cyl_hi = disk_length_hi >> shift;
    if ((disk_length_lo & mask) != 0U) {
        uint32_t next_lo = cyl_lo + 1U;
        if (next_lo == 0U) {
            cyl_hi++;
        }
        cyl_lo = next_lo;
    }

    g_geom_cyl_lo = cyl_lo;
    g_geom_cyl_hi = cyl_hi;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_cylinders_lo(void) {
    return g_geom_cyl_lo;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_cylinders_hi(void) {
    return g_geom_cyl_hi;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_tracks_per_cylinder(void) {
    return g_geom_tracks;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_sectors_per_track(void) {
    return g_geom_sectors;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_bytes_per_sector(void) {
    return g_geom_bytes_per_sector;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_bytes_per_cylinder(void) {
    return g_geom_bytes_per_cyl;
}

WASM_EXPORT uint32_t nt51_ramdisk_get_media_type(void) {
    return g_geom_media_type;
}

/* ---- IOCTL_RAMDISK_* & RAMDISK_OPTIONS classifiers ---- */

WASM_EXPORT uint32_t nt51_ramdisk_classify_ioctl(uint32_t ioctl_code) {
    if (ioctl_code == FSCTL_CREATE_RAM_DISK) {
        return 1U;
    }
    if (ioctl_code == FSCTL_MARK_RAM_DISK_FOR_DELETION) {
        return 2U;
    }
    if (ioctl_code == FSCTL_QUERY_RAM_DISK) {
        return 3U;
    }
    return 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_ioctl_device_type(uint32_t ioctl_code) {
    return (ioctl_code >> 16) & 0xFFFFU;
}

WASM_EXPORT uint32_t nt51_ramdisk_ioctl_function(uint32_t ioctl_code) {
    return (ioctl_code >> 2) & 0x0FFFU;
}

WASM_EXPORT uint32_t nt51_ramdisk_ioctl_method(uint32_t ioctl_code) {
    return ioctl_code & 0x03U;
}

WASM_EXPORT uint32_t nt51_ramdisk_ioctl_access(uint32_t ioctl_code) {
    return (ioctl_code >> 14) & 0x03U;
}

WASM_EXPORT uint32_t nt51_ramdisk_classify_options(uint32_t options) {
    return options & RAMDISK_OPT_KNOWN_MASK;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_is_readonly(uint32_t options) {
    return ((options & RAMDISK_OPT_READONLY) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_is_fixed(uint32_t options) {
    return ((options & RAMDISK_OPT_FIXED) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_is_removable(uint32_t options) {
    return ((options & RAMDISK_OPT_EXPORT_AS_REMOVABLE) != 0U ||
            (options & RAMDISK_OPT_FIXED) == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_is_cdrom(uint32_t options) {
    return ((options & RAMDISK_OPT_EXPORT_AS_CDROM) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_has_drive_letter(uint32_t options) {
    return ((options & RAMDISK_OPT_NO_DRIVE_LETTER) == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t nt51_ramdisk_options_is_hidden(uint32_t options) {
    return ((options & RAMDISK_OPT_HIDDEN) != 0U) ? 1U : 0U;
}

/* ---- Sector-aligned read/write bounds validator (readwrite.c) ---- */

WASM_EXPORT uint32_t nt51_ramdisk_validate_rw(
    uint32_t offset_lo,
    uint32_t offset_hi,
    uint32_t length,
    uint32_t bytes_per_sector,
    uint32_t disk_length_lo,
    uint32_t disk_length_hi,
    uint32_t options,
    uint8_t is_write
) {
    uint32_t end_lo;
    uint32_t end_hi;
    uint32_t sector_mask;

    if (is_power_of_two(bytes_per_sector) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    /* readwrite.c: Zero-length I/O succeeds immediately. */
    if (length == 0U) {
        return STATUS_SUCCESS;
    }

    sector_mask = bytes_per_sector - 1U;

    /* Transfer offset and length must be sector aligned. */
    if (((offset_lo | length) & sector_mask) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    /* Reject 64-bit offset + length wrap. */
    if (u64_add_overflow(offset_lo, offset_hi, length, 0U, &end_lo, &end_hi) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    /* Transfer cannot extend past DiskLength. */
    if (u64_gt(end_lo, end_hi, disk_length_lo, disk_length_hi)) {
        return STATUS_NONEXISTENT_SECTOR;
    }

    /* Reject writes on read-only disks (or CD-ROM exports). */
    if (is_write != 0U &&
        ((options & (RAMDISK_OPT_READONLY | RAMDISK_OPT_EXPORT_AS_CDROM)) != 0U)) {
        return STATUS_MEDIA_WRITE_PROTECTED;
    }

    return STATUS_SUCCESS;
}
