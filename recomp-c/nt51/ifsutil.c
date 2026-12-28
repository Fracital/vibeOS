/*
 * NT 5.1 (Windows XP SP1) ifsutil.dll (Installable File System Utility)
 * freestanding C->WASM port of bitmap, NUMBER_SET, BIG_INT compression,
 * DP_DRIVE media geometry, BPB helpers, and cluster/sector alignment routines.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ifsutil/:
 *   - inc/numset.hxx, src/numset.cxx:
 *       NUMBER_SET sorted disjoint extent set (NUMBER_EXTENT Start/Length),
 *       Add (with neighbor coalescing), Remove (with split/shrink),
 *       DoesIntersectSet, QueryCardinality, QueryNumber,
 *       QueryNumDisjointRanges, QueryDisjointRange, QueryContainingRange.
 *   - src/bigint.cxx:
 *       BIG_INT::Set and BIG_INT::QueryCompressedInteger (little-endian signed
 *       variable-length integer compression, 1..8 bytes, sign-extension aware).
 *   - inc/drive.hxx, src/drive.cxx:
 *       HostedDriveMediaType (FixedMedia), HostedDriveSectorSize (512),
 *       HostedDriveSectorsPerTrack (0x11), HostedDriveHeads (6).
 *       DP_DRIVE::QueryMediaByte() switch table (0xF9, 0xF0, 0xFD, 0xFF, 0xFC,
 *       0xFE, 0xF8, 0).
 *   - public/ddk/inc/ntdddisk.h:
 *       MEDIA_TYPE enum (Unknown=0 .. F3_32M_512=25).
 *   - inc/bpb.hxx:
 *       PACKED_BIOS_PARAMETER_BLOCK / BIOS_PARAMETER_BLOCK field layout
 *       (BytesPerSector +0x00, SectorsPerCluster +0x02, ReservedSectors +0x03,
 *       Fats +0x05, RootEntries +0x06, Sectors +0x08, Media +0x0A,
 *       SectorsPerFat +0x0B, SectorsPerTrack +0x0D, Heads +0x0F,
 *       HiddenSectors +0x11, LargeSectors +0x15, BigSectorsPerFat +0x19,
 *       ExtFlags +0x1D, FS_Version +0x1F, RootDirStrtClus +0x21,
 *       FSInfoSec +0x25, BkUpBootSec +0x27).
 *   - inc/spaset.hxx:
 *       SPA_SET_HASH_TABLE_SIZE (256), SPA_SET_HASH_ELEMENT_INC (50).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------- */
/* Constants from NT 5.1 ntdddisk.h, drive.hxx, spaset.hxx, bpb.hxx           */
/* -------------------------------------------------------------------------- */

enum {
    IFS_MEDIA_UNKNOWN       = 0,   /* Unknown */
    IFS_MEDIA_F5_1PT2_512   = 1,   /* 5.25", 1.2MB, 512 bytes/sector */
    IFS_MEDIA_F3_1PT44_512  = 2,   /* 3.5", 1.44MB, 512 bytes/sector */
    IFS_MEDIA_F3_2PT88_512  = 3,   /* 3.5", 2.88MB, 512 bytes/sector */
    IFS_MEDIA_F3_20PT8_512  = 4,   /* 3.5", 20.8MB, 512 bytes/sector */
    IFS_MEDIA_F3_720_512    = 5,   /* 3.5", 720KB, 512 bytes/sector */
    IFS_MEDIA_F5_360_512    = 6,   /* 5.25", 360KB, 512 bytes/sector */
    IFS_MEDIA_F5_320_512    = 7,   /* 5.25", 320KB, 512 bytes/sector */
    IFS_MEDIA_F5_320_1024   = 8,   /* 5.25", 320KB, 1024 bytes/sector */
    IFS_MEDIA_F5_180_512    = 9,   /* 5.25", 180KB, 512 bytes/sector */
    IFS_MEDIA_F5_160_512    = 10,  /* 5.25", 160KB, 512 bytes/sector */
    IFS_MEDIA_REMOVABLE     = 11,  /* RemovableMedia */
    IFS_MEDIA_FIXED         = 12,  /* FixedMedia */
    IFS_MEDIA_F3_120M_512   = 13,  /* 3.5", 120M Floppy */
    IFS_MEDIA_F3_640_512    = 14,  /* 3.5", 640KB, 512 bytes/sector */
    IFS_MEDIA_F5_640_512    = 15,  /* 5.25", 640KB, 512 bytes/sector */
    IFS_MEDIA_F5_720_512    = 16,  /* 5.25", 720KB, 512 bytes/sector */
    IFS_MEDIA_F3_1PT2_512   = 17,  /* 3.5", 1.2MB, 512 bytes/sector */
    IFS_MEDIA_F3_1PT23_1024 = 18,  /* 3.5", 1.23MB, 1024 bytes/sector */
    IFS_MEDIA_F5_1PT23_1024 = 19,  /* 5.25", 1.23MB, 1024 bytes/sector */
    IFS_MEDIA_F3_128MB_512  = 20,  /* 3.5" MO 128MB, 512 bytes/sector */
    IFS_MEDIA_F3_230MB_512  = 21,  /* 3.5" MO 230MB, 512 bytes/sector */
    IFS_MEDIA_F8_256_128    = 22,  /* 8", 256KB, 128 bytes/sector */
    IFS_MEDIA_F3_200MB_512  = 23,  /* 3.5", 200M Floppy (HiFD) */
    IFS_MEDIA_F3_240M_512   = 24,  /* 3.5", 240M Floppy (HiFD) */
    IFS_MEDIA_F3_32M_512    = 25   /* 3.5", 32M Floppy */
};

/* HostedDrive constants from inc/drive.hxx */
#define HOSTED_DRIVE_SECTOR_SIZE       512U
#define HOSTED_DRIVE_SECTORS_PER_TRACK 0x11U
#define HOSTED_DRIVE_HEADS             6U

/* Constants from inc/spaset.hxx */
#define SPA_SET_HASH_TABLE_SIZE        256U
#define SPA_SET_HASH_ELEMENT_INC       50U

/* Static buffer limits (kept off the 64 KiB wasm stack) */
#define BITMAP_MAX_WORDS               2048U   /* 65536 bits = 8192 bytes */
#define BITMAP_MAX_BITS                (BITMAP_MAX_WORDS * 32U)
#define NUMSET_MAX_EXTENTS             256U
#define BPB_PACKED_SIZE                53U     /* sizeof(PACKED_BIOS_PARAMETER_BLOCK) */
#define BPB_SCRATCH_SIZE               64U
#define INVALID_INDEX                  0xFFFFFFFFU

/* -------------------------------------------------------------------------- */
/* Static state                                                               */
/* -------------------------------------------------------------------------- */

static uint32_t g_bitmap[BITMAP_MAX_WORDS];
static uint32_t g_bitmap_bits = 0U;

typedef struct {
    uint32_t start;
    uint32_t length;
} NumExtent;

static NumExtent g_numset[NUMSET_MAX_EXTENTS];
static uint32_t  g_numset_count = 0U;
static uint32_t  g_numset_card = 0U;

static uint8_t   g_bigint_buf[8];

static uint8_t   g_bpb_buf[BPB_SCRATCH_SIZE];

static uint32_t  g_stat_bitmap_ops = 0U;
static uint32_t  g_stat_numset_ops = 0U;
static uint32_t  g_stat_geom_ops = 0U;
static uint32_t  g_stat_bigint_ops = 0U;
static uint32_t  g_stat_bpb_ops = 0U;

/* -------------------------------------------------------------------------- */
/* Internal helpers (no libc, no 64-bit math)                                 */
/* -------------------------------------------------------------------------- */

static uint32_t popcount32(uint32_t x) {
    x = x - ((x >> 1) & 0x55555555U);
    x = (x & 0x33333333U) + ((x >> 2) & 0x33333333U);
    x = (x + (x >> 4)) & 0x0F0F0F0FU;
    return (x * 0x01010101U) >> 24;
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void zero_u8(uint8_t *p, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        p[i] = 0U;
    }
}

/* -------------------------------------------------------------------------- */
/* Bit-vector bitmap helpers (ifsutil cluster/sector allocation bitmaps)      */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t ifsutil_bitmap_init(uint32_t total_bits, uint8_t init_set) {
    uint32_t words;
    uint32_t fill;
    uint32_t rem;
    uint32_t i;

    g_stat_bitmap_ops++;
    if (total_bits > BITMAP_MAX_BITS) {
        total_bits = BITMAP_MAX_BITS;
    }
    g_bitmap_bits = total_bits;
    words = (total_bits + 31U) >> 5;
    fill = init_set ? 0xFFFFFFFFU : 0U;

    for (i = 0U; i < BITMAP_MAX_WORDS; i++) {
        g_bitmap[i] = (i < words) ? fill : 0U;
    }

    rem = total_bits & 31U;
    if (init_set && rem != 0U && words > 0U) {
        g_bitmap[words - 1U] = (1U << rem) - 1U;
    }
    return g_bitmap_bits;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_size(void) {
    return g_bitmap_bits;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_test(uint32_t bit_index) {
    g_stat_bitmap_ops++;
    if (bit_index >= g_bitmap_bits) {
        return 0U;
    }
    return (g_bitmap[bit_index >> 5] >> (bit_index & 31U)) & 1U;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_set(uint32_t bit_index) {
    uint32_t w;
    uint32_t mask;

    g_stat_bitmap_ops++;
    if (bit_index >= g_bitmap_bits) {
        return 0U;
    }
    w = bit_index >> 5;
    mask = 1U << (bit_index & 31U);
    if (g_bitmap[w] & mask) {
        return 0U;
    }
    g_bitmap[w] |= mask;
    return 1U;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_clear(uint32_t bit_index) {
    uint32_t w;
    uint32_t mask;

    g_stat_bitmap_ops++;
    if (bit_index >= g_bitmap_bits) {
        return 0U;
    }
    w = bit_index >> 5;
    mask = 1U << (bit_index & 31U);
    if ((g_bitmap[w] & mask) == 0U) {
        return 0U;
    }
    g_bitmap[w] &= ~mask;
    return 1U;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_set_range(uint32_t start, uint32_t length) {
    uint32_t end;
    uint32_t i;
    uint32_t changed = 0U;

    g_stat_bitmap_ops++;
    if (start >= g_bitmap_bits || length == 0U) {
        return 0U;
    }
    end = start + length;
    if (end < start || end > g_bitmap_bits) {
        end = g_bitmap_bits;
    }
    for (i = start; i < end; i++) {
        uint32_t w = i >> 5;
        uint32_t mask = 1U << (i & 31U);
        if ((g_bitmap[w] & mask) == 0U) {
            g_bitmap[w] |= mask;
            changed++;
        }
    }
    return changed;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_clear_range(uint32_t start, uint32_t length) {
    uint32_t end;
    uint32_t i;
    uint32_t changed = 0U;

    g_stat_bitmap_ops++;
    if (start >= g_bitmap_bits || length == 0U) {
        return 0U;
    }
    end = start + length;
    if (end < start || end > g_bitmap_bits) {
        end = g_bitmap_bits;
    }
    for (i = start; i < end; i++) {
        uint32_t w = i >> 5;
        uint32_t mask = 1U << (i & 31U);
        if (g_bitmap[w] & mask) {
            g_bitmap[w] &= ~mask;
            changed++;
        }
    }
    return changed;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_count_used(void) {
    uint32_t words;
    uint32_t count = 0U;
    uint32_t i;

    g_stat_bitmap_ops++;
    words = (g_bitmap_bits + 31U) >> 5;
    for (i = 0U; i < words; i++) {
        count += popcount32(g_bitmap[i]);
    }
    return count;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_count_free(void) {
    uint32_t used = ifsutil_bitmap_count_used();
    return (used <= g_bitmap_bits) ? (g_bitmap_bits - used) : 0U;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_find_free_run(uint32_t min_len, uint32_t hint) {
    uint32_t pass;
    uint32_t start;
    uint32_t limit;

    g_stat_bitmap_ops++;
    if (min_len == 0U || min_len > g_bitmap_bits) {
        return INVALID_INDEX;
    }
    if (hint >= g_bitmap_bits) {
        hint = 0U;
    }

    for (pass = 0U; pass < 2U; pass++) {
        uint32_t run_start = 0U;
        uint32_t run_len = 0U;
        uint32_t i;

        if (pass == 0U) {
            start = hint;
            limit = g_bitmap_bits;
        } else {
            if (hint == 0U) {
                break;
            }
            start = 0U;
            limit = hint + min_len;
            if (limit > g_bitmap_bits || limit < hint) {
                limit = g_bitmap_bits;
            }
        }

        for (i = start; i < limit; i++) {
            uint32_t bit = (g_bitmap[i >> 5] >> (i & 31U)) & 1U;
            if (bit == 0U) {
                if (run_len == 0U) {
                    run_start = i;
                }
                run_len++;
                if (run_len >= min_len) {
                    return run_start;
                }
            } else {
                run_len = 0U;
            }
        }
    }
    return INVALID_INDEX;
}

WASM_EXPORT
uint32_t ifsutil_bitmap_find_used_from(uint32_t start_from) {
    uint32_t i;

    g_stat_bitmap_ops++;
    for (i = start_from; i < g_bitmap_bits; i++) {
        if ((g_bitmap[i >> 5] >> (i & 31U)) & 1U) {
            return i;
        }
    }
    return INVALID_INDEX;
}

/* -------------------------------------------------------------------------- */
/* NUMBER_SET (base/fs/utils/ifsutil/src/numset.cxx)                          */
/* Sorted disjoint extent list with neighbor coalescing and split-on-remove.  */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
void ifsutil_numset_reset(void) {
    uint32_t i;
    g_stat_numset_ops++;
    for (i = 0U; i < NUMSET_MAX_EXTENTS; i++) {
        g_numset[i].start = 0U;
        g_numset[i].length = 0U;
    }
    g_numset_count = 0U;
    g_numset_card = 0U;
}

WASM_EXPORT
uint32_t ifsutil_numset_add_range(uint32_t start, uint32_t length) {
    uint32_t end;
    uint32_t pos = 0U;
    uint32_t merge_start;
    uint32_t merge_end;
    uint32_t removed_card = 0U;
    uint32_t merge_idx;
    uint32_t i;

    g_stat_numset_ops++;
    if (length == 0U) {
        return 1U;
    }
    end = start + length;
    if (end < start) {
        return 0U;
    }

    /* Find first extent that is not strictly before start - 1 */
    while (pos < g_numset_count) {
        uint32_t e_end = g_numset[pos].start + g_numset[pos].length;
        if (e_end < start) {
            pos++;
        } else {
            break;
        }
    }

    merge_start = start;
    merge_end = end;
    merge_idx = pos;

    while (pos < g_numset_count && g_numset[pos].start <= merge_end) {
        uint32_t e_start = g_numset[pos].start;
        uint32_t e_end = e_start + g_numset[pos].length;
        removed_card += g_numset[pos].length;
        if (e_start < merge_start) {
            merge_start = e_start;
        }
        if (e_end > merge_end) {
            merge_end = e_end;
        }
        pos++;
    }

    if (pos == merge_idx) {
        /* Disjoint insertion at merge_idx */
        if (g_numset_count >= NUMSET_MAX_EXTENTS) {
            return 0U;
        }
        for (i = g_numset_count; i > merge_idx; i--) {
            g_numset[i].start = g_numset[i - 1U].start;
            g_numset[i].length = g_numset[i - 1U].length;
        }
        g_numset[merge_idx].start = merge_start;
        g_numset[merge_idx].length = merge_end - merge_start;
        g_numset_count++;
        g_numset_card += g_numset[merge_idx].length;
        return 1U;
    }

    /* Replace [merge_idx, pos) with the single merged extent */
    g_numset[merge_idx].start = merge_start;
    g_numset[merge_idx].length = merge_end - merge_start;

    if (pos > merge_idx + 1U) {
        uint32_t shift = pos - (merge_idx + 1U);
        for (i = merge_idx + 1U; i + shift < g_numset_count; i++) {
            g_numset[i].start = g_numset[i + shift].start;
            g_numset[i].length = g_numset[i + shift].length;
        }
        g_numset_count -= shift;
    }

    g_numset_card = (g_numset_card - removed_card) + (merge_end - merge_start);
    return 1U;
}

WASM_EXPORT
uint32_t ifsutil_numset_add(uint32_t number) {
    return ifsutil_numset_add_range(number, 1U);
}

WASM_EXPORT
uint32_t ifsutil_numset_remove(uint32_t number) {
    uint32_t i;

    g_stat_numset_ops++;
    for (i = 0U; i < g_numset_count; i++) {
        uint32_t s = g_numset[i].start;
        uint32_t len = g_numset[i].length;
        uint32_t e = s + len;

        if (number < s) {
            return 0U;
        }
        if (number < e) {
            if (len == 1U) {
                uint32_t j;
                for (j = i; j + 1U < g_numset_count; j++) {
                    g_numset[j].start = g_numset[j + 1U].start;
                    g_numset[j].length = g_numset[j + 1U].length;
                }
                g_numset_count--;
            } else if (number == s) {
                g_numset[i].start = s + 1U;
                g_numset[i].length = len - 1U;
            } else if (number + 1U == e) {
                g_numset[i].length = len - 1U;
            } else {
                /* Split into [s, number) and [number+1, e) */
                uint32_t j;
                if (g_numset_count >= NUMSET_MAX_EXTENTS) {
                    return 0U;
                }
                for (j = g_numset_count; j > i + 1U; j--) {
                    g_numset[j].start = g_numset[j - 1U].start;
                    g_numset[j].length = g_numset[j - 1U].length;
                }
                g_numset[i].length = number - s;
                g_numset[i + 1U].start = number + 1U;
                g_numset[i + 1U].length = e - (number + 1U);
                g_numset_count++;
            }
            g_numset_card--;
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT
uint32_t ifsutil_numset_contains(uint32_t number) {
    uint32_t i;

    g_stat_numset_ops++;
    for (i = 0U; i < g_numset_count; i++) {
        uint32_t s = g_numset[i].start;
        if (number < s) {
            return 0U;
        }
        if (number < s + g_numset[i].length) {
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT
uint32_t ifsutil_numset_intersects(uint32_t start, uint32_t length) {
    uint32_t end;
    uint32_t i;

    g_stat_numset_ops++;
    if (length == 0U) {
        return 0U;
    }
    end = start + length;
    if (end < start) {
        end = 0xFFFFFFFFU;
    }
    for (i = 0U; i < g_numset_count; i++) {
        uint32_t s = g_numset[i].start;
        uint32_t e = s + g_numset[i].length;
        if (s >= end) {
            return 0U;
        }
        if (e > start) {
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT
uint32_t ifsutil_numset_cardinality(void) {
    return g_numset_card;
}

WASM_EXPORT
uint32_t ifsutil_numset_num_ranges(void) {
    return g_numset_count;
}

WASM_EXPORT
uint32_t ifsutil_numset_range_start(uint32_t index) {
    if (index >= g_numset_count) {
        return INVALID_INDEX;
    }
    return g_numset[index].start;
}

WASM_EXPORT
uint32_t ifsutil_numset_range_length(uint32_t index) {
    if (index >= g_numset_count) {
        return 0U;
    }
    return g_numset[index].length;
}

WASM_EXPORT
uint32_t ifsutil_numset_query_number(uint32_t index) {
    uint32_t i;

    g_stat_numset_ops++;
    for (i = 0U; i < g_numset_count; i++) {
        if (index < g_numset[i].length) {
            return g_numset[i].start + index;
        }
        index -= g_numset[i].length;
    }
    return INVALID_INDEX;
}

WASM_EXPORT
uint32_t ifsutil_numset_containing_range_start(uint32_t number) {
    uint32_t i;

    g_stat_numset_ops++;
    for (i = 0U; i < g_numset_count; i++) {
        uint32_t s = g_numset[i].start;
        if (number < s) {
            return INVALID_INDEX;
        }
        if (number < s + g_numset[i].length) {
            return s;
        }
    }
    return INVALID_INDEX;
}

WASM_EXPORT
uint32_t ifsutil_numset_containing_range_length(uint32_t number) {
    uint32_t i;

    g_stat_numset_ops++;
    for (i = 0U; i < g_numset_count; i++) {
        uint32_t s = g_numset[i].start;
        if (number < s) {
            return 0U;
        }
        if (number < s + g_numset[i].length) {
            return g_numset[i].length;
        }
    }
    return 0U;
}

/* -------------------------------------------------------------------------- */
/* BIG_INT compressed integer codec (base/fs/utils/ifsutil/src/bigint.cxx)    */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t ifsutil_bigint_compress(uint32_t lo, uint32_t hi) {
    int32_t i;

    g_stat_bigint_ops++;
    g_bigint_buf[0] = (uint8_t)(lo & 0xFFU);
    g_bigint_buf[1] = (uint8_t)((lo >> 8) & 0xFFU);
    g_bigint_buf[2] = (uint8_t)((lo >> 16) & 0xFFU);
    g_bigint_buf[3] = (uint8_t)((lo >> 24) & 0xFFU);
    g_bigint_buf[4] = (uint8_t)(hi & 0xFFU);
    g_bigint_buf[5] = (uint8_t)((hi >> 8) & 0xFFU);
    g_bigint_buf[6] = (uint8_t)((hi >> 16) & 0xFFU);
    g_bigint_buf[7] = (uint8_t)((hi >> 24) & 0xFFU);

    if (g_bigint_buf[7] >= 0x80U) {
        for (i = 7; i >= 0 && g_bigint_buf[i] == 0xFFU; i--) {
        }
        if (i < 0) {
            return 1U;
        }
        if (g_bigint_buf[i] < 0x80U) {
            i++;
        }
    } else {
        for (i = 7; i >= 0 && g_bigint_buf[i] == 0U; i--) {
        }
        if (i < 0) {
            return 1U;
        }
        if (g_bigint_buf[i] >= 0x80U) {
            i++;
        }
    }
    return (uint32_t)(i + 1);
}

WASM_EXPORT
uint32_t ifsutil_bigint_compressed_byte(uint32_t index) {
    if (index >= 8U) {
        return 0U;
    }
    return (uint32_t)g_bigint_buf[index];
}

WASM_EXPORT
void ifsutil_bigint_set_byte(uint32_t index, uint8_t value) {
    if (index < 8U) {
        g_bigint_buf[index] = value;
    }
}

WASM_EXPORT
uint32_t ifsutil_bigint_decompress_lo(uint8_t byte_count) {
    uint8_t tmp[8];
    uint8_t fill;
    uint32_t i;

    g_stat_bigint_ops++;
    if (byte_count == 0U) {
        return 0U;
    }
    if (byte_count > 8U) {
        byte_count = 8U;
    }
    fill = (g_bigint_buf[byte_count - 1U] >= 0x80U) ? 0xFFU : 0U;
    for (i = 0U; i < 8U; i++) {
        tmp[i] = (i < byte_count) ? g_bigint_buf[i] : fill;
    }
    return read_le32(tmp);
}

WASM_EXPORT
uint32_t ifsutil_bigint_decompress_hi(uint8_t byte_count) {
    uint8_t tmp[8];
    uint8_t fill;
    uint32_t i;

    if (byte_count == 0U) {
        return 0U;
    }
    if (byte_count > 8U) {
        byte_count = 8U;
    }
    fill = (g_bigint_buf[byte_count - 1U] >= 0x80U) ? 0xFFU : 0U;
    for (i = 0U; i < 8U; i++) {
        tmp[i] = (i < byte_count) ? g_bigint_buf[i] : fill;
    }
    return read_le32(tmp + 4);
}

/* -------------------------------------------------------------------------- */
/* DP_DRIVE media-type geometry table and alignment helpers                   */
/* (base/fs/utils/ifsutil/src/drive.cxx, inc/drive.hxx, ntdddisk.h)           */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t ifsutil_query_media_byte(uint32_t media_type) {
    g_stat_geom_ops++;
    switch (media_type) {
        case IFS_MEDIA_F5_1PT2_512:
            return 0xF9U;
        case IFS_MEDIA_F3_1PT44_512:
        case IFS_MEDIA_F3_2PT88_512:
        case IFS_MEDIA_F3_120M_512:
        case IFS_MEDIA_F3_200MB_512:
        case IFS_MEDIA_F3_240M_512:
            return 0xF0U;
        case IFS_MEDIA_F3_20PT8_512:
        case IFS_MEDIA_F3_720_512:
            return 0xF9U;
        case IFS_MEDIA_F5_360_512:
            return 0xFDU;
        case IFS_MEDIA_F5_320_512:
            return 0xFFU;
        case IFS_MEDIA_F5_180_512:
            return 0xFCU;
        case IFS_MEDIA_F5_160_512:
            return 0xFEU;
        case IFS_MEDIA_REMOVABLE:
        case IFS_MEDIA_FIXED:
            return 0xF8U;
        default:
            return 0U;
    }
}

typedef struct {
    uint16_t bytes_per_sector;
    uint16_t sectors_per_track;
    uint16_t heads;
    uint16_t cylinders;
} MediaGeom;

static int get_media_geom(uint32_t media_type, MediaGeom *out) {
    switch (media_type) {
        case IFS_MEDIA_F5_1PT2_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 15U;
            out->heads = 2U;
            out->cylinders = 80U;
            return 1;
        case IFS_MEDIA_F3_1PT44_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 18U;
            out->heads = 2U;
            out->cylinders = 80U;
            return 1;
        case IFS_MEDIA_F3_2PT88_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 36U;
            out->heads = 2U;
            out->cylinders = 80U;
            return 1;
        case IFS_MEDIA_F3_720_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 9U;
            out->heads = 2U;
            out->cylinders = 80U;
            return 1;
        case IFS_MEDIA_F5_360_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 9U;
            out->heads = 2U;
            out->cylinders = 40U;
            return 1;
        case IFS_MEDIA_F5_320_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 8U;
            out->heads = 2U;
            out->cylinders = 40U;
            return 1;
        case IFS_MEDIA_F5_320_1024:
            out->bytes_per_sector = 1024U;
            out->sectors_per_track = 4U;
            out->heads = 2U;
            out->cylinders = 40U;
            return 1;
        case IFS_MEDIA_F5_180_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 9U;
            out->heads = 1U;
            out->cylinders = 40U;
            return 1;
        case IFS_MEDIA_F5_160_512:
            out->bytes_per_sector = 512U;
            out->sectors_per_track = 8U;
            out->heads = 1U;
            out->cylinders = 40U;
            return 1;
        case IFS_MEDIA_FIXED:
            out->bytes_per_sector = HOSTED_DRIVE_SECTOR_SIZE;
            out->sectors_per_track = HOSTED_DRIVE_SECTORS_PER_TRACK;
            out->heads = HOSTED_DRIVE_HEADS;
            out->cylinders = 0U;
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT
uint32_t ifsutil_media_geometry_field(uint32_t media_type, uint32_t field) {
    MediaGeom g;

    g_stat_geom_ops++;
    if (!get_media_geom(media_type, &g)) {
        return 0U;
    }
    switch (field) {
        case 0U: return (uint32_t)g.bytes_per_sector;
        case 1U: return (uint32_t)g.sectors_per_track;
        case 2U: return (uint32_t)g.heads;
        case 3U: return (uint32_t)g.cylinders;
        case 4U: return (uint32_t)g.sectors_per_track * (uint32_t)g.heads * (uint32_t)g.cylinders;
        default: return 0U;
    }
}

WASM_EXPORT
uint32_t ifsutil_media_is_floppy(uint32_t media_type) {
    return (media_type != IFS_MEDIA_UNKNOWN
         && media_type != IFS_MEDIA_FIXED
         && media_type != IFS_MEDIA_REMOVABLE
         && media_type <= IFS_MEDIA_F3_32M_512) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ifsutil_media_is_removable(uint32_t media_type) {
    return (media_type != IFS_MEDIA_FIXED) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ifsutil_is_power_of_two(uint32_t value) {
    return (value != 0U && (value & (value - 1U)) == 0U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t ifsutil_align_down(uint32_t value, uint32_t alignment) {
    g_stat_geom_ops++;
    if (alignment == 0U) {
        return value;
    }
    if ((alignment & (alignment - 1U)) == 0U) {
        return value & ~(alignment - 1U);
    }
    return (value / alignment) * alignment;
}

WASM_EXPORT
uint32_t ifsutil_align_up(uint32_t value, uint32_t alignment) {
    uint32_t rem;

    g_stat_geom_ops++;
    if (alignment == 0U) {
        return value;
    }
    if ((alignment & (alignment - 1U)) == 0U) {
        uint32_t mask = alignment - 1U;
        uint32_t rounded = (value + mask) & ~mask;
        return (rounded < value) ? value : rounded;
    }
    rem = value % alignment;
    if (rem == 0U) {
        return value;
    }
    return value + (alignment - rem);
}

WASM_EXPORT
uint32_t ifsutil_bytes_to_sectors(uint32_t bytes, uint32_t bytes_per_sector) {
    uint32_t q;
    uint32_t r;

    g_stat_geom_ops++;
    if (bytes_per_sector == 0U) {
        return 0U;
    }
    q = bytes / bytes_per_sector;
    r = bytes % bytes_per_sector;
    return q + ((r != 0U) ? 1U : 0U);
}

WASM_EXPORT
uint32_t ifsutil_sectors_to_clusters(uint32_t sectors, uint32_t sectors_per_cluster, uint8_t round_up) {
    uint32_t q;
    uint32_t r;

    g_stat_geom_ops++;
    if (sectors_per_cluster == 0U) {
        return 0U;
    }
    q = sectors / sectors_per_cluster;
    r = sectors % sectors_per_cluster;
    return q + ((round_up && r != 0U) ? 1U : 0U);
}

/* -------------------------------------------------------------------------- */
/* Packed BPB helpers (base/fs/utils/ifsutil/inc/bpb.hxx)                     */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
void ifsutil_bpb_reset(void) {
    g_stat_bpb_ops++;
    zero_u8(g_bpb_buf, BPB_SCRATCH_SIZE);
}

WASM_EXPORT
void ifsutil_bpb_set_byte(uint32_t offset, uint8_t value) {
    if (offset < BPB_SCRATCH_SIZE) {
        g_bpb_buf[offset] = value;
    }
}

WASM_EXPORT
uint32_t ifsutil_bpb_get_byte(uint32_t offset) {
    if (offset >= BPB_SCRATCH_SIZE) {
        return 0U;
    }
    return (uint32_t)g_bpb_buf[offset];
}

WASM_EXPORT
uint32_t ifsutil_bpb_query_field(uint32_t field_id) {
    g_stat_bpb_ops++;
    switch (field_id) {
        case 0U:  return (uint32_t)read_le16(g_bpb_buf + 0x00U); /* BytesPerSector */
        case 1U:  return (uint32_t)g_bpb_buf[0x02U];             /* SectorsPerCluster */
        case 2U:  return (uint32_t)read_le16(g_bpb_buf + 0x03U); /* ReservedSectors */
        case 3U:  return (uint32_t)g_bpb_buf[0x05U];             /* Fats */
        case 4U:  return (uint32_t)read_le16(g_bpb_buf + 0x06U); /* RootEntries */
        case 5U:  return (uint32_t)read_le16(g_bpb_buf + 0x08U); /* Sectors */
        case 6U:  return (uint32_t)g_bpb_buf[0x0AU];             /* Media */
        case 7U:  return (uint32_t)read_le16(g_bpb_buf + 0x0BU); /* SectorsPerFat */
        case 8U:  return (uint32_t)read_le16(g_bpb_buf + 0x0DU); /* SectorsPerTrack */
        case 9U:  return (uint32_t)read_le16(g_bpb_buf + 0x0FU); /* Heads */
        case 10U: return read_le32(g_bpb_buf + 0x11U);           /* HiddenSectors */
        case 11U: return read_le32(g_bpb_buf + 0x15U);           /* LargeSectors */
        case 12U: return read_le32(g_bpb_buf + 0x19U);           /* BigSectorsPerFat */
        default:  return 0U;
    }
}

WASM_EXPORT
uint32_t ifsutil_bpb_validate(void) {
    uint32_t bps;
    uint32_t spc;
    uint32_t fats;
    uint32_t spt;
    uint32_t heads;
    uint32_t total_sec;

    g_stat_bpb_ops++;
    bps = (uint32_t)read_le16(g_bpb_buf + 0x00U);
    if (bps < 128U || bps > 4096U || (bps & (bps - 1U)) != 0U) {
        return 0U;
    }
    spc = (uint32_t)g_bpb_buf[0x02U];
    if (spc == 0U || spc > 128U || (spc & (spc - 1U)) != 0U) {
        return 0U;
    }
    fats = (uint32_t)g_bpb_buf[0x05U];
    if (fats == 0U || fats > 2U) {
        return 0U;
    }
    spt = (uint32_t)read_le16(g_bpb_buf + 0x0DU);
    heads = (uint32_t)read_le16(g_bpb_buf + 0x0FU);
    if (spt == 0U || heads == 0U) {
        return 0U;
    }
    total_sec = (uint32_t)read_le16(g_bpb_buf + 0x08U);
    if (total_sec == 0U) {
        total_sec = read_le32(g_bpb_buf + 0x15U);
    }
    return (total_sec != 0U) ? 1U : 0U;
}

/* -------------------------------------------------------------------------- */
/* Stats and module constants                                                 */
/* -------------------------------------------------------------------------- */

WASM_EXPORT
uint32_t ifsutil_const_query(uint32_t which) {
    switch (which) {
        case 0U: return BITMAP_MAX_BITS;
        case 1U: return NUMSET_MAX_EXTENTS;
        case 2U: return BPB_PACKED_SIZE;
        case 3U: return SPA_SET_HASH_TABLE_SIZE;
        case 4U: return SPA_SET_HASH_ELEMENT_INC;
        case 5U: return HOSTED_DRIVE_SECTOR_SIZE;
        case 6U: return HOSTED_DRIVE_SECTORS_PER_TRACK;
        case 7U: return HOSTED_DRIVE_HEADS;
        default: return 0U;
    }
}

WASM_EXPORT
void ifsutil_stats_reset(void) {
    g_stat_bitmap_ops = 0U;
    g_stat_numset_ops = 0U;
    g_stat_geom_ops = 0U;
    g_stat_bigint_ops = 0U;
    g_stat_bpb_ops = 0U;
}

WASM_EXPORT
uint32_t ifsutil_stats_get(uint32_t which) {
    switch (which) {
        case 0U: return g_stat_bitmap_ops;
        case 1U: return g_stat_numset_ops;
        case 2U: return g_stat_geom_ops;
        case 3U: return g_stat_bigint_ops;
        case 4U: return g_stat_bpb_ops;
        default: return 0U;
    }
}
