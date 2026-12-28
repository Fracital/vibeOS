/*
 * Standalone freestanding C -> WASM port of NT 5.1 wipedisk.exe ASR disk-wipe
 * helper routines.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/utils/asrtools/wipedisk/wipedisk.cpp
 *   base/fs/utils/asrtools/wipedisk/sources
 *   public/ddk/inc/ntdddisk.h
 *
 * ABI notes:
 *   - Exported scalar parameters use uint32_t (no signext i8).
 *   - Large buffers (including the 64 KiB BUFFER_SIZE_BYTES zero buffer that
 *     wipedisk.cpp puts on the stack) are static globals to respect the
 *     64 KiB wasm stack.
 *   - Byte loops are used instead of memcpy/memset/struct copies.
 *   - Only 32-bit arithmetic is used (no __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* wipedisk.cpp: #define BUFFER_SIZE_BYTES (64 * 1024) */
#define WD_BUFFER_SIZE_BYTES       65536u
#define WD_CHUNKS_PER_MB           16u
#define WD_SECTOR_SIZE             512u
#define WD_SECTORS_PER_MB          2048u
#define WD_MAX_MB_U32_SECTORS      0x001FFFFFu

/* wipedisk.cpp wmain defaults: ulInitialMB = 1, ulFinalMB = 4 */
#define WD_DEFAULT_FIRST_MB        1u
#define WD_DEFAULT_LAST_MB         4u

/* wipedisk.cpp stack buffer lengths */
#define WD_MAX_NAME_LEN            100u
#define WD_MAX_INPUT_LEN           10u

/* Freestanding I/O buffer capacities */
#define WD_IN_CAP                  4096u
#define WD_OUT_CAP                 4096u

/* Win32 error codes used in wipedisk.cpp */
#define WD_ERROR_SUCCESS             0u
#define WD_ERROR_NOT_ENOUGH_MEMORY   8u
#define WD_ERROR_INVALID_PARAMETER   87u
#define WD_ERROR_INSUFFICIENT_BUFFER 122u
#define WD_ERROR_MORE_DATA           234u
#define WD_ERROR_CAN_NOT_COMPLETE    1003u
#define WD_ERROR_CANCELLED           1223u

/* CreateFile flags used in pSetSignature and pWipeDisk */
#define WD_GENERIC_READ              0x80000000u
#define WD_GENERIC_WRITE             0x40000000u
#define WD_FILE_SHARE_READ           0x00000001u
#define WD_OPEN_EXISTING             3u
#define WD_FILE_FLAG_WRITE_THROUGH   0x80000000u
#define WD_FILE_FLAG_NO_BUFFERING    0x20000000u

/*
 * ntdddisk.h IOCTL codes used in wipedisk.cpp:
 *   CTL_CODE(FILE_DEVICE_DISK=0x07, Function, METHOD_BUFFERED=0, Access)
 */
#define WD_IOCTL_GET_PARTITION_INFO_EX 0x00070048u /* func 0x12, FILE_ANY_ACCESS */
#define WD_IOCTL_GET_DRIVE_LAYOUT_EX   0x00070050u /* func 0x14, FILE_ANY_ACCESS */
#define WD_IOCTL_SET_DRIVE_LAYOUT_EX   0x0007C054u /* func 0x15, READ|WRITE */
#define WD_IOCTL_DELETE_DRIVE_LAYOUT   0x0007C100u /* func 0x40, READ|WRITE */

/*
 * NT 5.1 32-bit structure sizes used in pSetSignature buffer growth:
 *   dwBufferSize = sizeof(DRIVE_LAYOUT_INFORMATION_EX) +
 *                  (sizeof(PARTITION_INFORMATION_EX) * 3);
 *   dwBufferSize += sizeof(PARTITION_INFORMATION_EX) * 4;
 */
#define WD_SIZEOF_DRIVE_LAYOUT_EX    192u
#define WD_SIZEOF_PART_INFO_EX       144u
#define WD_LAYOUT_INIT_EXTRA_PARTS   3u
#define WD_LAYOUT_GROW_PARTS         4u

/* PARTITION_STYLE enum from ntdddisk.h */
#define WD_PARTITION_STYLE_MBR       0u
#define WD_PARTITION_STYLE_GPT       1u
#define WD_PARTITION_STYLE_RAW       2u

/* GPT header (LBA 1) + default 128-entry partition array (32 sectors) */
#define WD_GPT_HEADER_SECTORS        1u
#define WD_GPT_ARRAY_SECTORS_DEFAULT 32u
#define WD_GPT_META_SECTORS          33u

/* Command modes from wipedisk.cpp wmain */
#define WD_MODE_WIPE                 0u
#define WD_MODE_SET_SIGNATURE        1u

/* Plan flags returned by wd_get_plan_flags */
#define WD_PLAN_FLAG_OVERLAP         (1u << 0)
#define WD_PLAN_FLAG_COVERS_MBR      (1u << 1)
#define WD_PLAN_FLAG_COVERS_GPT_PRI  (1u << 2)
#define WD_PLAN_FLAG_COVERS_GPT_BAK  (1u << 3)
#define WD_PLAN_FLAG_RESET_SIG       (1u << 4)
#define WD_PLAN_FLAG_DELETE_LAYOUT   (1u << 5)

/* Static buffers */
static uint8_t g_in_buf[WD_IN_CAP];
static uint8_t g_out_buf[WD_OUT_CAP];
/* Replaces stack BYTE Buffer[BUFFER_SIZE_BYTES] in wipedisk.cpp pWipeDisk */
static uint8_t g_wipe_buf[WD_BUFFER_SIZE_BYTES];

/* Module state mirroring wipedisk.cpp globals and parsed wmain locals */
static uint32_t g_prompt_enabled;
static uint32_t g_last_error;

static uint32_t g_cmd_mode;
static uint32_t g_cmd_force;
static uint32_t g_cmd_disk;
static uint32_t g_cmd_first_mb;
static uint32_t g_cmd_last_mb;
static uint32_t g_cmd_signature;

/* Last computed wipe plan */
static uint32_t g_plan_disk;
static uint32_t g_plan_start_sectors;
static uint32_t g_plan_end_lba_lo;
static uint32_t g_plan_end_lba_hi;
static uint32_t g_plan_end_sectors;
static uint32_t g_plan_start_chunks;
static uint32_t g_plan_end_chunks;
static uint32_t g_plan_flags;

/* Statistics */
static uint32_t g_stats_plans;
static uint32_t g_stats_rejected;
static uint32_t g_stats_total_chunks;

/* Exact prefixes used in pSetSignature and pWipeDisk wsprintf calls */
static const char g_friendly_prefix[] = "Disk ";
static const char g_disk_path_prefix[] = "\\\\.\\PhysicalDrive";

#define WD_FRIENDLY_PREFIX_LEN   5u
#define WD_DISK_PATH_PREFIX_LEN  17u

static void wd_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t wd_ascii_lower(uint32_t c) {
    if (c >= (uint32_t)'A' && c <= (uint32_t)'Z') {
        return c + 32u;
    }
    return c;
}

static uint32_t wd_is_space(uint32_t c) {
    return (c == (uint32_t)' ' || c == (uint32_t)'\t' ||
            c == (uint32_t)'\r' || c == (uint32_t)'\n') ? 1u : 0u;
}

static uint32_t wd_append_bytes(uint8_t *dst, uint32_t pos, uint32_t cap,
                                const char *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len && pos < cap; i++) {
        dst[pos++] = (uint8_t)src[i];
    }
    return pos;
}

static uint32_t wd_append_u32(uint8_t *dst, uint32_t pos, uint32_t cap,
                              uint32_t value) {
    uint8_t tmp[10];
    uint32_t n = 0u;
    if (value == 0u) {
        if (pos < cap) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }
    while (value > 0u && n < 10u) {
        tmp[n++] = (uint8_t)('0' + (value % 10u));
        value /= 10u;
    }
    while (n > 0u && pos < cap) {
        dst[pos++] = tmp[--n];
    }
    return pos;
}

/* Parse unsigned 32-bit decimal from g_in_buf[offset..offset+len).
 * Returns 0xFFFFFFFFu on empty, non-digit, or overflow. */
WASM_EXPORT
uint32_t wd_parse_ul_decimal(uint32_t offset, uint32_t len) {
    uint32_t i;
    uint32_t val = 0u;
    uint32_t d;

    if (len == 0u || offset > WD_IN_CAP || len > (WD_IN_CAP - offset)) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }

    for (i = 0u; i < len; i++) {
        uint8_t ch = g_in_buf[offset + i];
        if (ch < (uint8_t)'0' || ch > (uint8_t)'9') {
            g_last_error = WD_ERROR_INVALID_PARAMETER;
            return 0xFFFFFFFFu;
        }
        d = (uint32_t)(ch - (uint8_t)'0');
        /* Check overflow before val * 10 + d */
        if (val > 429496729u || (val == 429496729u && d > 4u)) {
            g_last_error = WD_ERROR_INVALID_PARAMETER;
            return 0xFFFFFFFFu;
        }
        val = val * 10u + d;
    }

    g_last_error = WD_ERROR_SUCCESS;
    return val;
}

WASM_EXPORT
void wd_reset(void) {
    wd_zero_bytes(g_in_buf, WD_IN_CAP);
    wd_zero_bytes(g_out_buf, WD_OUT_CAP);
    /* g_wipe_buf is static zero-initialized by wasm data segment rules;
     * zero it explicitly on reset only in case caller modified it. */
    wd_zero_bytes(g_wipe_buf, WD_BUFFER_SIZE_BYTES);

    g_prompt_enabled = 1u; /* wipedisk.cpp: BOOL g_bPrompt = TRUE; */
    g_last_error = WD_ERROR_SUCCESS;

    g_cmd_mode = WD_MODE_WIPE;
    g_cmd_force = 0u;
    g_cmd_disk = 0u;
    g_cmd_first_mb = WD_DEFAULT_FIRST_MB;
    g_cmd_last_mb = WD_DEFAULT_LAST_MB;
    g_cmd_signature = 0u;

    g_plan_disk = 0u;
    g_plan_start_sectors = 0u;
    g_plan_end_lba_lo = 0u;
    g_plan_end_lba_hi = 0u;
    g_plan_end_sectors = 0u;
    g_plan_start_chunks = 0u;
    g_plan_end_chunks = 0u;
    g_plan_flags = 0u;

    g_stats_plans = 0u;
    g_stats_rejected = 0u;
    g_stats_total_chunks = 0u;
}

WASM_EXPORT uint32_t wd_get_in_buf(void) { return (uint32_t)(uintptr_t)g_in_buf; }
WASM_EXPORT uint32_t wd_get_in_cap(void) { return WD_IN_CAP; }
WASM_EXPORT uint32_t wd_get_out_buf(void) { return (uint32_t)(uintptr_t)g_out_buf; }
WASM_EXPORT uint32_t wd_get_out_cap(void) { return WD_OUT_CAP; }
WASM_EXPORT uint32_t wd_get_wipe_buf(void) { return (uint32_t)(uintptr_t)g_wipe_buf; }
WASM_EXPORT uint32_t wd_get_wipe_buf_size(void) { return WD_BUFFER_SIZE_BYTES; }

WASM_EXPORT uint32_t wd_get_last_error(void) { return g_last_error; }
WASM_EXPORT void wd_set_last_error(uint32_t err) { g_last_error = err; }

WASM_EXPORT uint32_t wd_is_prompt_enabled(void) { return g_prompt_enabled; }
WASM_EXPORT void wd_set_prompt_enabled(uint32_t enabled) {
    g_prompt_enabled = (enabled != 0u) ? 1u : 0u;
}

/* Mirrors pConfirmWipe in wipedisk.cpp: accepts 'Y' or 'y'. */
WASM_EXPORT
uint32_t wd_confirm_wipe(uint32_t ch) {
    if (ch == (uint32_t)'Y' || ch == (uint32_t)'y') {
        g_last_error = WD_ERROR_SUCCESS;
        return 1u;
    }
    g_last_error = WD_ERROR_CANCELLED;
    return 0u;
}

/* Mirrors wsprintf(szFriendlyName, L"Disk %lu", ulDiskNumber) into g_out_buf. */
WASM_EXPORT
uint32_t wd_build_friendly_name(uint32_t disk_number) {
    uint32_t pos = 0u;
    uint32_t max_chars = WD_MAX_NAME_LEN - 1u;
    pos = wd_append_bytes(g_out_buf, pos, max_chars,
                          g_friendly_prefix, WD_FRIENDLY_PREFIX_LEN);
    pos = wd_append_u32(g_out_buf, pos, max_chars, disk_number);
    g_out_buf[pos] = 0u;
    g_last_error = WD_ERROR_SUCCESS;
    return pos;
}

/* Mirrors wsprintf(szDiskPath, L"\\.\PhysicalDrive%lu", ulDiskNumber). */
WASM_EXPORT
uint32_t wd_build_disk_path(uint32_t disk_number) {
    uint32_t pos = 0u;
    uint32_t max_chars = WD_MAX_NAME_LEN - 1u;
    pos = wd_append_bytes(g_out_buf, pos, max_chars,
                          g_disk_path_prefix, WD_DISK_PATH_PREFIX_LEN);
    pos = wd_append_u32(g_out_buf, pos, max_chars, disk_number);
    g_out_buf[pos] = 0u;
    g_last_error = WD_ERROR_SUCCESS;
    return pos;
}

/*
 * Parse a disk number or "\\.\PhysicalDrive<N>" path from g_in_buf[0..len).
 * Returns disk number, or 0xFFFFFFFFu on invalid input.
 */
WASM_EXPORT
uint32_t wd_parse_disk_path(uint32_t len) {
    uint32_t start = 0u;
    uint32_t i;
    uint32_t matched = 1u;

    if (len == 0u || len > WD_IN_CAP) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }

    /* Check case-insensitive "\\.\PhysicalDrive" prefix */
    if (len > WD_DISK_PATH_PREFIX_LEN) {
        for (i = 0u; i < WD_DISK_PATH_PREFIX_LEN; i++) {
            if (wd_ascii_lower((uint32_t)g_in_buf[i]) !=
                wd_ascii_lower((uint32_t)g_disk_path_prefix[i])) {
                matched = 0u;
                break;
            }
        }
        if (matched != 0u) {
            start = WD_DISK_PATH_PREFIX_LEN;
        }
    }

    return wd_parse_ul_decimal(start, len - start);
}

/*
 * Parse wipedisk.exe arguments from g_in_buf[0..len), matching wmain:
 *   [/f | -f] disk-number [mb-at-start [mb-at-end]]
 *   [/s | -s] new-signature disk-number
 *
 * Returns WD_ERROR_SUCCESS (0) or WD_ERROR_INVALID_PARAMETER (87).
 */
WASM_EXPORT
uint32_t wd_parse_cmdline(uint32_t len) {
    uint32_t tok_off[6];
    uint32_t tok_len[6];
    uint32_t ntok = 0u;
    uint32_t pos = 0u;
    uint32_t shift = 0u;
    uint32_t val;

    if (len > WD_IN_CAP) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    while (pos < len && ntok < 6u) {
        uint32_t start;
        while (pos < len && wd_is_space((uint32_t)g_in_buf[pos]) != 0u) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        start = pos;
        while (pos < len && wd_is_space((uint32_t)g_in_buf[pos]) == 0u) {
            pos++;
        }
        tok_off[ntok] = start;
        tok_len[ntok] = pos - start;
        ntok++;
    }

    g_cmd_mode = WD_MODE_WIPE;
    g_cmd_force = 0u;
    g_cmd_disk = 0u;
    g_cmd_first_mb = WD_DEFAULT_FIRST_MB;
    g_cmd_last_mb = WD_DEFAULT_LAST_MB;
    g_cmd_signature = 0u;
    g_prompt_enabled = 1u;

    if (ntok == 0u) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    /* Check optional /f, -f, /s, -s switch in first token */
    if (tok_len[0] == 2u &&
        (g_in_buf[tok_off[0]] == (uint8_t)'/' ||
         g_in_buf[tok_off[0]] == (uint8_t)'-')) {
        uint32_t sw = wd_ascii_lower((uint32_t)g_in_buf[tok_off[0] + 1u]);
        if (sw == (uint32_t)'f') {
            g_cmd_force = 1u;
            g_prompt_enabled = 0u;
            shift = 1u;
        } else if (sw == (uint32_t)'s') {
            g_cmd_mode = WD_MODE_SET_SIGNATURE;
            shift = 2u;
        } else {
            g_last_error = WD_ERROR_INVALID_PARAMETER;
            return WD_ERROR_INVALID_PARAMETER;
        }
    }

    /* Require disk-number at index shift (matches argv[shift + 1] with argv[0]) */
    if (ntok < shift + 1u) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    val = wd_parse_ul_decimal(tok_off[shift], tok_len[shift]);
    if (val == 0xFFFFFFFFu) {
        return WD_ERROR_INVALID_PARAMETER;
    }
    g_cmd_disk = val;

    if (g_cmd_mode == WD_MODE_SET_SIGNATURE) {
        val = wd_parse_ul_decimal(tok_off[1], tok_len[1]);
        if (val == 0xFFFFFFFFu) {
            return WD_ERROR_INVALID_PARAMETER;
        }
        g_cmd_signature = val;
    } else {
        if (ntok >= shift + 2u) {
            val = wd_parse_ul_decimal(tok_off[shift + 1u], tok_len[shift + 1u]);
            if (val == 0xFFFFFFFFu) {
                return WD_ERROR_INVALID_PARAMETER;
            }
            g_cmd_first_mb = val;
        }
        if (ntok >= shift + 3u) {
            val = wd_parse_ul_decimal(tok_off[shift + 2u], tok_len[shift + 2u]);
            if (val == 0xFFFFFFFFu) {
                return WD_ERROR_INVALID_PARAMETER;
            }
            g_cmd_last_mb = val;
        }
    }

    g_last_error = WD_ERROR_SUCCESS;
    return WD_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t wd_get_cmd_mode(void) { return g_cmd_mode; }
WASM_EXPORT uint32_t wd_get_cmd_force(void) { return g_cmd_force; }
WASM_EXPORT uint32_t wd_get_cmd_disk(void) { return g_cmd_disk; }
WASM_EXPORT uint32_t wd_get_cmd_first_mb(void) { return g_cmd_first_mb; }
WASM_EXPORT uint32_t wd_get_cmd_last_mb(void) { return g_cmd_last_mb; }
WASM_EXPORT uint32_t wd_get_cmd_signature(void) { return g_cmd_signature; }

/*
 * Mirrors pSetSignature buffer allocation and retry sizing:
 *   initial = sizeof(DRIVE_LAYOUT_INFORMATION_EX) + 3 * sizeof(PARTITION_INFORMATION_EX)
 *   each retry adds 4 * sizeof(PARTITION_INFORMATION_EX)
 */
WASM_EXPORT
uint32_t wd_calc_layout_buf_size(uint32_t grow_steps) {
    uint32_t base = WD_SIZEOF_DRIVE_LAYOUT_EX +
                    (WD_SIZEOF_PART_INFO_EX * WD_LAYOUT_INIT_EXTRA_PARTS);
    uint32_t inc = WD_SIZEOF_PART_INFO_EX * WD_LAYOUT_GROW_PARTS;
    if (grow_steps > (0xFFFFFFFFu - base) / inc) {
        g_last_error = WD_ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }
    g_last_error = WD_ERROR_SUCCESS;
    return base + (grow_steps * inc);
}

/* Matches retry condition in pSetSignature: ERROR_MORE_DATA || ERROR_INSUFFICIENT_BUFFER */
WASM_EXPORT
uint32_t wd_is_layout_retry_error(uint32_t err) {
    return (err == WD_ERROR_MORE_DATA ||
            err == WD_ERROR_INSUFFICIENT_BUFFER) ? 1u : 0u;
}

/*
 * Mirrors loopTimes = (ulMB * 1024 * 1024 / BUFFER_SIZE_BYTES) in pWipeDisk.
 * With 64 KiB chunks this is exactly ulMB * 16, guarded against uint32 overflow.
 */
WASM_EXPORT
uint32_t wd_calc_wipe_chunks(uint32_t mb) {
    if (mb > (0xFFFFFFFFu / WD_CHUNKS_PER_MB)) {
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    g_last_error = WD_ERROR_SUCCESS;
    return mb * WD_CHUNKS_PER_MB;
}

/*
 * Compute a safe MBR/GPT wipe range plan in 512-byte sectors using 32-bit math.
 *
 * Note on real NT 5.1 wipedisk.cpp:
 *   pWipeDisk unconditionally executes "bResult = TRUE;" after
 *   IOCTL_DISK_DELETE_DRIVE_LAYOUT, masking any ioctl error, and multiplies
 *   (ulLastMB * 1024 * 1024) in 32-bit before subtracting from QuadPart.
 *   Here we compute the exact 64-bit sector end offset with borrow and report
 *   range errors explicitly.
 *
 * Returns WD_ERROR_SUCCESS (0) or WD_ERROR_INVALID_PARAMETER (87).
 */
WASM_EXPORT
uint32_t wd_plan_wipe(uint32_t disk_number,
                      uint32_t first_mb,
                      uint32_t last_mb,
                      uint32_t disk_sectors_lo,
                      uint32_t disk_sectors_hi,
                      uint32_t partition_style) {
    uint32_t start_sectors = 0u;
    uint32_t end_sectors = 0u;
    uint32_t end_lba_lo = 0u;
    uint32_t end_lba_hi = 0u;
    uint32_t start_chunks = 0u;
    uint32_t end_chunks = 0u;
    uint32_t flags = WD_PLAN_FLAG_RESET_SIG | WD_PLAN_FLAG_DELETE_LAYOUT;

    if (partition_style > WD_PARTITION_STYLE_RAW) {
        g_stats_rejected++;
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    if (first_mb > WD_MAX_MB_U32_SECTORS || last_mb > WD_MAX_MB_U32_SECTORS) {
        g_stats_rejected++;
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    start_sectors = first_mb * WD_SECTORS_PER_MB;
    end_sectors = last_mb * WD_SECTORS_PER_MB;

    /* Disk must be large enough to hold the requested start range */
    if (disk_sectors_hi == 0u && disk_sectors_lo < start_sectors) {
        g_stats_rejected++;
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    /* Disk must be large enough to hold the requested end range */
    if (disk_sectors_hi == 0u && disk_sectors_lo < end_sectors) {
        g_stats_rejected++;
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return WD_ERROR_INVALID_PARAMETER;
    }

    /* Compute end_lba = disk_sectors - end_sectors with 32-bit borrow */
    if (end_sectors > 0u) {
        uint32_t borrow = (disk_sectors_lo < end_sectors) ? 1u : 0u;
        end_lba_lo = disk_sectors_lo - end_sectors;
        end_lba_hi = disk_sectors_hi - borrow;
    } else {
        end_lba_lo = disk_sectors_lo;
        end_lba_hi = disk_sectors_hi;
    }

    /* Detect overlap between [0, start_sectors) and [end_lba, disk_sectors) */
    if (start_sectors > 0u && end_sectors > 0u &&
        end_lba_hi == 0u && end_lba_lo < start_sectors) {
        flags |= WD_PLAN_FLAG_OVERLAP;
    }

    /* Check MBR / GPT metadata coverage */
    if (start_sectors >= 1u) {
        flags |= WD_PLAN_FLAG_COVERS_MBR;
    }
    if (partition_style == WD_PARTITION_STYLE_GPT) {
        /* Primary GPT header + 128 entries: LBA 1..33 (requires >= 34 sectors) */
        if (start_sectors >= (1u + WD_GPT_META_SECTORS)) {
            flags |= WD_PLAN_FLAG_COVERS_GPT_PRI;
        }
        /* Backup GPT header + 128 entries: last 33 sectors */
        if (end_sectors >= WD_GPT_META_SECTORS) {
            flags |= WD_PLAN_FLAG_COVERS_GPT_BAK;
        }
    }

    start_chunks = first_mb * WD_CHUNKS_PER_MB;
    end_chunks = last_mb * WD_CHUNKS_PER_MB;

    g_plan_disk = disk_number;
    g_plan_start_sectors = start_sectors;
    g_plan_end_lba_lo = end_lba_lo;
    g_plan_end_lba_hi = end_lba_hi;
    g_plan_end_sectors = end_sectors;
    g_plan_start_chunks = start_chunks;
    g_plan_end_chunks = end_chunks;
    g_plan_flags = flags;

    g_stats_plans++;
    g_stats_total_chunks += start_chunks + end_chunks;
    g_last_error = WD_ERROR_SUCCESS;
    return WD_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t wd_get_plan_disk(void) { return g_plan_disk; }
WASM_EXPORT uint32_t wd_get_plan_start_sectors(void) { return g_plan_start_sectors; }
WASM_EXPORT uint32_t wd_get_plan_end_lba_lo(void) { return g_plan_end_lba_lo; }
WASM_EXPORT uint32_t wd_get_plan_end_lba_hi(void) { return g_plan_end_lba_hi; }
WASM_EXPORT uint32_t wd_get_plan_end_sectors(void) { return g_plan_end_sectors; }
WASM_EXPORT uint32_t wd_get_plan_start_chunks(void) { return g_plan_start_chunks; }
WASM_EXPORT uint32_t wd_get_plan_end_chunks(void) { return g_plan_end_chunks; }
WASM_EXPORT uint32_t wd_get_plan_flags(void) { return g_plan_flags; }

WASM_EXPORT
uint32_t wd_get_ioctl_code(uint32_t which) {
    switch (which) {
    case 0u: return WD_IOCTL_GET_PARTITION_INFO_EX;
    case 1u: return WD_IOCTL_GET_DRIVE_LAYOUT_EX;
    case 2u: return WD_IOCTL_SET_DRIVE_LAYOUT_EX;
    case 3u: return WD_IOCTL_DELETE_DRIVE_LAYOUT;
    default:
        g_last_error = WD_ERROR_INVALID_PARAMETER;
        return 0u;
    }
}

WASM_EXPORT
uint32_t wd_get_constant(uint32_t id) {
    switch (id) {
    case 0u: return WD_BUFFER_SIZE_BYTES;
    case 1u: return WD_DEFAULT_FIRST_MB;
    case 2u: return WD_DEFAULT_LAST_MB;
    case 3u: return WD_MAX_NAME_LEN;
    case 4u: return WD_SIZEOF_DRIVE_LAYOUT_EX;
    case 5u: return WD_SIZEOF_PART_INFO_EX;
    case 6u: return WD_FILE_FLAG_WRITE_THROUGH | WD_FILE_FLAG_NO_BUFFERING;
    case 7u: return WD_GENERIC_READ | WD_GENERIC_WRITE;
    case 8u: return WD_SECTOR_SIZE;
    case 9u: return WD_GPT_META_SECTORS;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t wd_get_stats_plans(void) { return g_stats_plans; }
WASM_EXPORT uint32_t wd_get_stats_rejected(void) { return g_stats_rejected; }
WASM_EXPORT uint32_t wd_get_stats_total_chunks(void) { return g_stats_total_chunks; }
