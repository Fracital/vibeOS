/*
 * Standalone freestanding C -> WASM port of NT 5.1 diskcomp.com
 * command-line parser, media compatibility validator, geometry engine,
 * track/sector comparator, mismatch recorder, and exit-code mapper.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/diskcomp/diskcomp.cxx
 *   base/fs/utils/diskcomp/diskcomp.rc
 *   public/sdk/inc/ntdddisk.h (MEDIA_TYPE)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes returned by DiskComp() and main() in diskcomp.cxx */
#define DCOMP_EXIT_SAME         0u
#define DCOMP_EXIT_DIFFERENT    1u
#define DCOMP_EXIT_HARD_ERROR   3u
#define DCOMP_EXIT_INIT_ERROR   4u

/* Message / status IDs matching MSG_* in diskcomp.cxx */
#define DCOMP_MSG_OK                    0u
#define DCOMP_MSG_INSERT_FIRST          1u
#define DCOMP_MSG_INSERT_SECOND         2u
#define DCOMP_MSG_COMPARING             3u
#define DCOMP_MSG_COMPARE_ERROR         4u
#define DCOMP_MSG_READ_ERROR            5u
#define DCOMP_MSG_FIRST_DISK_BAD        6u
#define DCOMP_MSG_SECOND_DISK_BAD       7u
#define DCOMP_MSG_INVALID_DRIVE         8u
#define DCOMP_MSG_NOT_COMPATIBLE        9u
#define DCOMP_MSG_ACCESS_DENIED         10u
#define DCOMP_MSG_NO_MEMORY             11u
#define DCOMP_MSG_INVALID_PARAMETER     12u
#define DCOMP_MSG_USAGE                 13u
#define DCOMP_MSG_ENDED                 14u
#define DCOMP_MSG_ANOTHER               15u

/* NTSTATUS values checked in DiskComp() (diskcomp.cxx) */
#define NT_STATUS_SUCCESS               0x00000000u
#define NT_STATUS_NO_MEDIA_IN_DEVICE    0xC0000013u
#define NT_STATUS_UNRECOGNIZED_MEDIA    0xC0000014u
#define NT_STATUS_ACCESS_DENIED         0xC0000022u

/* MEDIA_TYPE enum values from public/sdk/inc/ntdddisk.h */
#define MEDIA_UNKNOWN           0u
#define MEDIA_F5_1PT2_512       1u
#define MEDIA_F3_1PT44_512      2u
#define MEDIA_F3_2PT88_512      3u
#define MEDIA_F3_20PT8_512      4u
#define MEDIA_F3_720_512        5u
#define MEDIA_F5_360_512        6u
#define MEDIA_F5_320_512        7u
#define MEDIA_F5_320_1024       8u
#define MEDIA_F5_180_512        9u
#define MEDIA_F5_160_512        10u
#define MEDIA_REMOVABLE         11u
#define MEDIA_FIXED             12u
#define MEDIA_F3_120M_512       13u
#define MEDIA_F3_640_512        14u
#define MEDIA_F5_640_512        15u
#define MEDIA_F5_720_512        16u
#define MEDIA_F3_1PT2_512       17u
#define MEDIA_F3_1PT23_1024     18u
#define MEDIA_F5_1PT23_1024     19u
#define MEDIA_F3_128MB_512      20u
#define MEDIA_F3_230MB_512      21u
#define MEDIA_F8_256_128        22u
#define MEDIA_F3_200MB_512      23u
#define MEDIA_F3_240M_512       24u
#define MEDIA_F3_32M_512        25u

/* Drive type classification matching SYSTEM::QueryDriveType in main() */
#define DCOMP_DRV_UNKNOWN       0u
#define DCOMP_DRV_REMOVABLE     1u
#define DCOMP_DRV_FIXED         2u
#define DCOMP_DRV_REMOTE        3u
#define DCOMP_DRV_CDROM         4u
#define DCOMP_DRV_RAM           5u

/* Boot sector extended signature and serial offset (diskcomp.cxx:269-274) */
#define DCOMP_EXT_BOOT_SIG_OFF      0x26u
#define DCOMP_EXT_BOOT_SIG_28       0x28u
#define DCOMP_EXT_BOOT_SIG_29       0x29u
#define DCOMP_VOL_SERIAL_OFF        0x27u
#define DCOMP_VOL_SERIAL_LEN        4u

/* Mismatch record kinds */
#define DCOMP_ERR_COMPARE       1u
#define DCOMP_ERR_SRC_READ      2u
#define DCOMP_ERR_DST_READ      3u

/* Static buffer capacities (kept well under the 64 KiB wasm stack) */
#define DCOMP_CMD_CAP           512u
#define DCOMP_TRACK_CAP         24576u
#define DCOMP_MAX_MISMATCHES    64u
#define DCOMP_INVALID_CAP       128u

/* Packed mismatch entry: 4 x uint32_t = 16 bytes */
struct dcomp_mismatch {
    uint32_t track;
    uint32_t cylinder;
    uint32_t side;
    uint32_t kind_and_byte; /* bits 0-1: kind, bits 2-17: first diff offset, bits 18-25: src, 26-31: dst>>2 */
    uint32_t first_offset;
    uint32_t src_byte;
    uint32_t dst_byte;
};

static uint8_t g_cmd_buf[DCOMP_CMD_CAP];
static uint8_t g_invalid_buf[DCOMP_INVALID_CAP];
static uint8_t g_src_track_buf[DCOMP_TRACK_CAP];
static uint8_t g_dst_track_buf[DCOMP_TRACK_CAP];
static struct dcomp_mismatch g_mismatches[DCOMP_MAX_MISMATCHES];

/* Parsed argument state (main() in diskcomp.cxx) */
static uint32_t g_src_drive;        /* uppercase ASCII 'A'-'Z' */
static uint32_t g_dst_drive;        /* uppercase ASCII 'A'-'Z' */
static uint32_t g_src_explicit;
static uint32_t g_dst_explicit;
static uint32_t g_help_flag;
static uint32_t g_one_drive;
static uint32_t g_invalid_len;

/* Session geometry and stats state (DiskComp() in diskcomp.cxx) */
static uint32_t g_media_type;
static uint32_t g_cylinders;
static uint32_t g_heads;
static uint32_t g_sec_per_track;
static uint32_t g_sector_size;
static uint32_t g_total_tracks;
static uint32_t g_track_bytes;
static uint32_t g_the_same;
static uint32_t g_tracks_compared;
static uint32_t g_tracks_matched;
static uint32_t g_compare_errors;
static uint32_t g_src_read_errors;
static uint32_t g_dst_read_errors;
static uint32_t g_mismatch_count;
static uint32_t g_last_msg;
static uint32_t g_last_exit;
static uint32_t g_fe_sb_mode;

static uint8_t dcomp_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t dcomp_is_alpha(uint8_t c) {
    uint8_t u = dcomp_to_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t dcomp_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static void dcomp_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void dcomp_set_invalid(const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (len > DCOMP_INVALID_CAP) {
        len = DCOMP_INVALID_CAP;
    }
    for (i = 0u; i < len; i++) {
        g_invalid_buf[i] = src[i];
    }
    g_invalid_len = len;
}

static void dcomp_record_mismatch(
    uint32_t track,
    uint32_t kind,
    uint32_t first_offset,
    uint32_t src_byte,
    uint32_t dst_byte
) {
    uint32_t heads = g_heads ? g_heads : 1u;
    uint32_t side = track % heads;
    uint32_t cyl = track / heads;
    if (g_mismatch_count < DCOMP_MAX_MISMATCHES) {
        struct dcomp_mismatch *m = &g_mismatches[g_mismatch_count];
        m->track = track;
        m->cylinder = cyl;
        m->side = side;
        m->kind_and_byte = kind & 3u;
        m->first_offset = first_offset;
        m->src_byte = src_byte & 0xFFu;
        m->dst_byte = dst_byte & 0xFFu;
    }
    g_mismatch_count++;
    g_the_same = 0u;
}

/*
 * Check whether a MEDIA_TYPE represents a floppy format eligible for
 * diskcomp.com (excludes Unknown, RemovableMedia, FixedMedia).
 */
WASM_EXPORT uint32_t diskcomp_is_floppy_media(uint32_t media_type) {
    if (media_type == MEDIA_UNKNOWN ||
        media_type == MEDIA_REMOVABLE ||
        media_type == MEDIA_FIXED ||
        media_type > MEDIA_F3_32M_512) {
        return 0u;
    }
    return 1u;
}

/*
 * Return the FE_SB / _X86_ alternate compatible media type from
 * DiskComp() in base/fs/utils/diskcomp/diskcomp.cxx.
 */
WASM_EXPORT uint32_t diskcomp_alt_media_type(uint32_t media_type) {
    switch (media_type) {
        case MEDIA_F5_1PT23_1024: return MEDIA_F3_1PT23_1024;
        case MEDIA_F3_1PT23_1024: return MEDIA_F5_1PT23_1024;
        case MEDIA_F5_1PT2_512:   return MEDIA_F3_1PT2_512;
        case MEDIA_F3_1PT2_512:   return MEDIA_F5_1PT2_512;
        case MEDIA_F3_720_512:    return MEDIA_F5_720_512;
        case MEDIA_F5_720_512:    return MEDIA_F3_720_512;
        case MEDIA_F5_640_512:    return MEDIA_F3_640_512;
        case MEDIA_F3_640_512:    return MEDIA_F5_640_512;
        default:                  return media_type;
    }
}

/*
 * Validate whether source and destination floppy media types are compatible.
 * When fe_sb_compat != 0, applies the FE_SB/_X86_ alternate pair rules from
 * diskcomp.cxx. Returns 1 if compatible, 0 otherwise.
 */
WASM_EXPORT uint32_t diskcomp_media_compatible(
    uint32_t src_media,
    uint32_t dst_media,
    uint32_t fe_sb_compat
) {
    if (!diskcomp_is_floppy_media(src_media)) {
        return 0u;
    }
    if (dst_media == src_media) {
        return 1u;
    }
    if (fe_sb_compat != 0u) {
        uint32_t alt = diskcomp_alt_media_type(src_media);
        if (dst_media == alt) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Compute track count for a standard floppy MEDIA_TYPE.
 * Packed return: (cylinders << 16) | (heads << 8) | sec_per_track.
 * Returns 0 for unknown or non-standard/non-floppy types.
 */
WASM_EXPORT uint32_t diskcomp_media_geometry(uint32_t media_type) {
    switch (media_type) {
        case MEDIA_F5_160_512:    return (40u << 16) | (1u << 8) | 8u;
        case MEDIA_F5_180_512:    return (40u << 16) | (1u << 8) | 9u;
        case MEDIA_F5_320_512:    return (40u << 16) | (2u << 8) | 8u;
        case MEDIA_F5_320_1024:   return (40u << 16) | (2u << 8) | 4u;
        case MEDIA_F5_360_512:    return (40u << 16) | (2u << 8) | 9u;
        case MEDIA_F3_640_512:
        case MEDIA_F5_640_512:    return (80u << 16) | (2u << 8) | 8u;
        case MEDIA_F3_720_512:
        case MEDIA_F5_720_512:    return (80u << 16) | (2u << 8) | 9u;
        case MEDIA_F5_1PT2_512:
        case MEDIA_F3_1PT2_512:   return (80u << 16) | (2u << 8) | 15u;
        case MEDIA_F3_1PT23_1024:
        case MEDIA_F5_1PT23_1024: return (77u << 16) | (2u << 8) | 8u;
        case MEDIA_F3_1PT44_512:  return (80u << 16) | (2u << 8) | 18u;
        case MEDIA_F3_2PT88_512:  return (80u << 16) | (2u << 8) | 36u;
        default:                  return 0u;
    }
}

/*
 * Return sector size in bytes for a standard floppy MEDIA_TYPE.
 */
WASM_EXPORT uint32_t diskcomp_media_sector_size(uint32_t media_type) {
    switch (media_type) {
        case MEDIA_F8_256_128:
            return 128u;
        case MEDIA_F5_320_1024:
        case MEDIA_F3_1PT23_1024:
        case MEDIA_F5_1PT23_1024:
            return 1024u;
        default:
            return diskcomp_is_floppy_media(media_type) ? 512u : 0u;
    }
}

/*
 * Reset parser and compare session state.
 */
WASM_EXPORT void diskcomp_reset(void) {
    g_src_drive = 0u;
    g_dst_drive = 0u;
    g_src_explicit = 0u;
    g_dst_explicit = 0u;
    g_help_flag = 0u;
    g_one_drive = 0u;
    g_invalid_len = 0u;

    g_media_type = MEDIA_UNKNOWN;
    g_cylinders = 0u;
    g_heads = 0u;
    g_sec_per_track = 0u;
    g_sector_size = 0u;
    g_total_tracks = 0u;
    g_track_bytes = 0u;
    g_the_same = 1u;
    g_tracks_compared = 0u;
    g_tracks_matched = 0u;
    g_compare_errors = 0u;
    g_src_read_errors = 0u;
    g_dst_read_errors = 0u;
    g_mismatch_count = 0u;
    g_last_msg = DCOMP_MSG_OK;
    g_last_exit = DCOMP_EXIT_SAME;
    g_fe_sb_mode = 0u;

    dcomp_zero_bytes(g_cmd_buf, DCOMP_CMD_CAP);
    dcomp_zero_bytes(g_invalid_buf, DCOMP_INVALID_CAP);
}

/* Buffer pointer exports for host JS/WASM callers */
WASM_EXPORT uint32_t diskcomp_cmd_buf_ptr(void) {
    return (uint32_t)(unsigned long)&g_cmd_buf[0];
}

WASM_EXPORT uint32_t diskcomp_cmd_buf_cap(void) {
    return DCOMP_CMD_CAP;
}

WASM_EXPORT uint32_t diskcomp_src_track_buf_ptr(void) {
    return (uint32_t)(unsigned long)&g_src_track_buf[0];
}

WASM_EXPORT uint32_t diskcomp_dst_track_buf_ptr(void) {
    return (uint32_t)(unsigned long)&g_dst_track_buf[0];
}

WASM_EXPORT uint32_t diskcomp_track_buf_cap(void) {
    return DCOMP_TRACK_CAP;
}

WASM_EXPORT uint32_t diskcomp_invalid_buf_ptr(void) {
    return (uint32_t)(unsigned long)&g_invalid_buf[0];
}

WASM_EXPORT uint32_t diskcomp_invalid_len(void) {
    return g_invalid_len;
}

/*
 * Parse command line matching main() in base/fs/utils/diskcomp/diskcomp.cxx:
 *   diskcomp [drive1: [drive2:]] [/?]
 *
 * Case-insensitive arguments:
 *   progname  = "*"
 *   drive_arg1 = "*:"
 *   drive_arg2 = "*:"
 *   helparg    = "/?"
 *
 * current_drive is uppercase ASCII ('A'-'Z') used when drive_arg1 or
 * drive_arg2 is omitted (SYSTEM::QueryCurrentDosDriveName).
 *
 * Returns exit code:
 *   0 = parsed OK (or /? help requested)
 *   4 = initialization error (MSG_INVALID_PARAMETER or MSG_DCOPY_INVALID_DRIVE)
 */
WASM_EXPORT uint32_t diskcomp_parse_cmdline(uint32_t cmd_len, uint32_t current_drive) {
    uint32_t pos = 0u;
    uint32_t drive_count = 0u;
    uint32_t cur = dcomp_to_upper((uint8_t)current_drive);

    if (cmd_len > DCOMP_CMD_CAP) {
        cmd_len = DCOMP_CMD_CAP;
    }

    g_src_drive = 0u;
    g_dst_drive = 0u;
    g_src_explicit = 0u;
    g_dst_explicit = 0u;
    g_help_flag = 0u;
    g_one_drive = 0u;
    g_invalid_len = 0u;
    g_last_msg = DCOMP_MSG_OK;
    g_last_exit = DCOMP_EXIT_SAME;

    /* Skip leading whitespace */
    while (pos < cmd_len && dcomp_is_space(g_cmd_buf[pos])) {
        pos++;
    }

    /* Skip optional program token (arg_array[0] = progname "*") */
    if (pos < cmd_len) {
        uint32_t start = pos;
        uint32_t in_quote = 0u;
        while (pos < cmd_len) {
            uint8_t c = g_cmd_buf[pos];
            if (c == (uint8_t)'"') {
                in_quote ^= 1u;
            } else if (!in_quote && dcomp_is_space(c)) {
                break;
            }
            pos++;
        }
        (void)start;
    }

    /* Parse remaining arguments */
    while (pos < cmd_len) {
        uint32_t start;
        uint32_t tlen;

        while (pos < cmd_len && dcomp_is_space(g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= cmd_len) {
            break;
        }

        start = pos;
        while (pos < cmd_len && !dcomp_is_space(g_cmd_buf[pos])) {
            pos++;
        }
        tlen = pos - start;

        /* /? help switch */
        if (tlen == 2u && g_cmd_buf[start] == (uint8_t)'/' &&
            g_cmd_buf[start + 1u] == (uint8_t)'?') {
            g_help_flag = 1u;
            continue;
        }

        /* Drive specifier: "<letter>:" */
        if (tlen == 2u && dcomp_is_alpha(g_cmd_buf[start]) &&
            g_cmd_buf[start + 1u] == (uint8_t)':') {
            uint32_t drv = (uint32_t)dcomp_to_upper(g_cmd_buf[start]);
            if (drive_count == 0u) {
                g_src_drive = drv;
                g_src_explicit = 1u;
                drive_count = 1u;
            } else if (drive_count == 1u) {
                g_dst_drive = drv;
                g_dst_explicit = 1u;
                drive_count = 2u;
            } else {
                dcomp_set_invalid(&g_cmd_buf[start], tlen);
                g_last_msg = DCOMP_MSG_INVALID_PARAMETER;
                g_last_exit = DCOMP_EXIT_INIT_ERROR;
                return DCOMP_EXIT_INIT_ERROR;
            }
            continue;
        }

        /* Anything else fails arglex.DoParsing(&arg_array) */
        dcomp_set_invalid(&g_cmd_buf[start], tlen);
        g_last_msg = DCOMP_MSG_INVALID_PARAMETER;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }

    if (g_help_flag != 0u) {
        g_last_msg = DCOMP_MSG_USAGE;
        g_last_exit = DCOMP_EXIT_SAME;
        return DCOMP_EXIT_SAME;
    }

    if (g_src_explicit == 0u) {
        g_src_drive = cur;
    }
    if (g_dst_explicit == 0u) {
        g_dst_drive = cur;
    }

    if (!dcomp_is_alpha((uint8_t)g_src_drive) ||
        !dcomp_is_alpha((uint8_t)g_dst_drive)) {
        g_last_msg = DCOMP_MSG_INVALID_DRIVE;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }

    g_one_drive = (g_src_drive == g_dst_drive) ? 1u : 0u;
    g_last_msg = DCOMP_MSG_OK;
    g_last_exit = DCOMP_EXIT_SAME;
    return DCOMP_EXIT_SAME;
}

/*
 * Validate source and destination drive types (SYSTEM::QueryDriveType).
 * Both must be DCOMP_DRV_REMOVABLE (diskcomp.cxx main()).
 */
WASM_EXPORT uint32_t diskcomp_validate_drives(
    uint32_t src_drive_type,
    uint32_t dst_drive_type
) {
    if (src_drive_type != DCOMP_DRV_REMOVABLE ||
        dst_drive_type != DCOMP_DRV_REMOVABLE) {
        g_last_msg = DCOMP_MSG_INVALID_DRIVE;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    g_last_msg = DCOMP_MSG_OK;
    g_last_exit = DCOMP_EXIT_SAME;
    return DCOMP_EXIT_SAME;
}

/*
 * Map NTSTATUS from drive Initialize() to diskcomp exit code and message ID.
 * is_src != 0 selects source drive messages, 0 selects destination drive.
 */
WASM_EXPORT uint32_t diskcomp_map_open_status(uint32_t nt_status, uint32_t is_src) {
    if (nt_status == NT_STATUS_SUCCESS) {
        g_last_msg = DCOMP_MSG_OK;
        g_last_exit = DCOMP_EXIT_SAME;
        return DCOMP_EXIT_SAME;
    }
    if (nt_status == NT_STATUS_ACCESS_DENIED) {
        g_last_msg = DCOMP_MSG_ACCESS_DENIED;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    g_last_msg = is_src ? DCOMP_MSG_FIRST_DISK_BAD : DCOMP_MSG_SECOND_DISK_BAD;
    g_last_exit = DCOMP_EXIT_HARD_ERROR;
    return DCOMP_EXIT_HARD_ERROR;
}

/*
 * Map NTSTATUS from SECRUN::Read() to diskcomp handling:
 *   0 = continue (soft read error recorded as mismatch, the_same = FALSE)
 *   3 = abort immediately (STATUS_NO_MEDIA_IN_DEVICE or STATUS_UNRECOGNIZED_MEDIA)
 */
WASM_EXPORT uint32_t diskcomp_map_read_status(
    uint32_t track,
    uint32_t nt_status,
    uint32_t is_src
) {
    if (nt_status == NT_STATUS_SUCCESS) {
        return 0u;
    }
    if (nt_status == NT_STATUS_NO_MEDIA_IN_DEVICE ||
        nt_status == NT_STATUS_UNRECOGNIZED_MEDIA) {
        g_last_msg = is_src ? DCOMP_MSG_FIRST_DISK_BAD : DCOMP_MSG_SECOND_DISK_BAD;
        g_last_exit = DCOMP_EXIT_HARD_ERROR;
        return DCOMP_EXIT_HARD_ERROR;
    }
    if (is_src) {
        g_src_read_errors++;
        dcomp_record_mismatch(track, DCOMP_ERR_SRC_READ, 0u, 0u, 0u);
    } else {
        g_dst_read_errors++;
        dcomp_record_mismatch(track, DCOMP_ERR_DST_READ, 0u, 0u, 0u);
    }
    g_last_msg = DCOMP_MSG_READ_ERROR;
    return 0u;
}

/*
 * Simulate the grab backoff allocator loop from DiskComp() (diskcomp.cxx:149-160).
 * Starts at remaining_tracks and halves until grab * track_bytes <= budget_bytes.
 * Returns grab count, or 0 if grab drops below 2 (MSG_CHK_NO_MEMORY, exit 4).
 */
WASM_EXPORT uint32_t diskcomp_compute_grab(
    uint32_t remaining_tracks,
    uint32_t track_bytes,
    uint32_t budget_bytes
) {
    uint32_t grab = remaining_tracks;
    if (track_bytes == 0u || remaining_tracks == 0u) {
        g_last_msg = DCOMP_MSG_NO_MEMORY;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return 0u;
    }
    while (grab > 0u) {
        uint32_t max_tracks = budget_bytes / track_bytes;
        if (grab <= max_tracks) {
            return grab;
        }
        if (grab < 2u) {
            break;
        }
        grab >>= 1;
    }
    g_last_msg = DCOMP_MSG_NO_MEMORY;
    g_last_exit = DCOMP_EXIT_INIT_ERROR;
    return 0u;
}

/*
 * Initialize a comparison session for the specified floppy geometry.
 * Returns 0 on success, 3 if source media is Unknown, 4 if incompatible/invalid.
 */
WASM_EXPORT uint32_t diskcomp_begin_session(
    uint32_t src_media,
    uint32_t dst_media,
    uint32_t cylinders,
    uint32_t heads,
    uint32_t sec_per_track,
    uint32_t sector_size,
    uint32_t fe_sb_compat
) {
    uint32_t total_tracks;
    uint32_t track_bytes;

    if (src_media == MEDIA_UNKNOWN) {
        g_last_msg = DCOMP_MSG_FIRST_DISK_BAD;
        g_last_exit = DCOMP_EXIT_HARD_ERROR;
        return DCOMP_EXIT_HARD_ERROR;
    }
    if (!diskcomp_is_floppy_media(src_media)) {
        g_last_msg = DCOMP_MSG_INVALID_DRIVE;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    if (!diskcomp_media_compatible(src_media, dst_media, fe_sb_compat)) {
        g_last_msg = DCOMP_MSG_NOT_COMPATIBLE;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    if (cylinders == 0u || heads == 0u || sec_per_track == 0u || sector_size == 0u) {
        g_last_msg = DCOMP_MSG_FIRST_DISK_BAD;
        g_last_exit = DCOMP_EXIT_HARD_ERROR;
        return DCOMP_EXIT_HARD_ERROR;
    }
    /* Guard 32-bit overflow without 64-bit multiplication (__multi3) */
    if (sec_per_track > (0xFFFFFFFFu / sector_size)) {
        g_last_msg = DCOMP_MSG_NO_MEMORY;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    track_bytes = sec_per_track * sector_size;
    if (track_bytes > DCOMP_TRACK_CAP) {
        g_last_msg = DCOMP_MSG_NO_MEMORY;
        g_last_exit = DCOMP_EXIT_INIT_ERROR;
        return DCOMP_EXIT_INIT_ERROR;
    }
    if (cylinders > (0xFFFFFFFFu / heads)) {
        g_last_msg = DCOMP_MSG_FIRST_DISK_BAD;
        g_last_exit = DCOMP_EXIT_HARD_ERROR;
        return DCOMP_EXIT_HARD_ERROR;
    }
    total_tracks = cylinders * heads;

    g_media_type = src_media;
    g_cylinders = cylinders;
    g_heads = heads;
    g_sec_per_track = sec_per_track;
    g_sector_size = sector_size;
    g_total_tracks = total_tracks;
    g_track_bytes = track_bytes;
    g_fe_sb_mode = fe_sb_compat ? 1u : 0u;

    g_the_same = 1u;
    g_tracks_compared = 0u;
    g_tracks_matched = 0u;
    g_compare_errors = 0u;
    g_src_read_errors = 0u;
    g_dst_read_errors = 0u;
    g_mismatch_count = 0u;
    g_last_msg = DCOMP_MSG_COMPARING;
    g_last_exit = DCOMP_EXIT_SAME;
    return DCOMP_EXIT_SAME;
}

/*
 * Compare a single track held in g_src_track_buf and g_dst_track_buf.
 * Mirrors DiskComp() in diskcomp.cxx lines 266-282:
 *   On track 0, if both boot sectors have extended boot signature 0x28 or
 *   0x29 at offset 0x26, the 4-byte volume serial number at 0x27..0x2A is
 *   ignored during comparison.
 *
 * Returns 0 if track matches, 1 if track differs (records mismatch).
 */
WASM_EXPORT uint32_t diskcomp_compare_track(uint32_t track, uint32_t len) {
    uint32_t ignore_serial = 0u;
    uint32_t i;

    if (len > DCOMP_TRACK_CAP) {
        len = DCOMP_TRACK_CAP;
    }

    if (track == 0u && len > (DCOMP_VOL_SERIAL_OFF + DCOMP_VOL_SERIAL_LEN)) {
        uint8_t s_sig = g_src_track_buf[DCOMP_EXT_BOOT_SIG_OFF];
        uint8_t d_sig = g_dst_track_buf[DCOMP_EXT_BOOT_SIG_OFF];
        if ((s_sig == DCOMP_EXT_BOOT_SIG_28 || s_sig == DCOMP_EXT_BOOT_SIG_29) &&
            (d_sig == DCOMP_EXT_BOOT_SIG_28 || d_sig == DCOMP_EXT_BOOT_SIG_29)) {
            ignore_serial = 1u;
        }
    }

    g_tracks_compared++;

    for (i = 0u; i < len; i++) {
        if (ignore_serial != 0u &&
            i >= DCOMP_VOL_SERIAL_OFF &&
            i < (DCOMP_VOL_SERIAL_OFF + DCOMP_VOL_SERIAL_LEN)) {
            continue;
        }
        if (g_src_track_buf[i] != g_dst_track_buf[i]) {
            g_compare_errors++;
            dcomp_record_mismatch(
                track,
                DCOMP_ERR_COMPARE,
                i,
                (uint32_t)g_src_track_buf[i],
                (uint32_t)g_dst_track_buf[i]
            );
            g_last_msg = DCOMP_MSG_COMPARE_ERROR;
            return 1u;
        }
    }

    g_tracks_matched++;
    return 0u;
}

/*
 * Finalize session and return diskcomp.com exit code (0 = same, 1 = different).
 */
WASM_EXPORT uint32_t diskcomp_finish_session(void) {
    if (g_the_same != 0u) {
        g_last_msg = DCOMP_MSG_OK;
        g_last_exit = DCOMP_EXIT_SAME;
        return DCOMP_EXIT_SAME;
    }
    g_last_exit = DCOMP_EXIT_DIFFERENT;
    return DCOMP_EXIT_DIFFERENT;
}

/* Query getters for parsed args, geometry, stats, and mismatch table */
WASM_EXPORT uint32_t diskcomp_get_src_drive(void) { return g_src_drive; }
WASM_EXPORT uint32_t diskcomp_get_dst_drive(void) { return g_dst_drive; }
WASM_EXPORT uint32_t diskcomp_get_one_drive(void) { return g_one_drive; }
WASM_EXPORT uint32_t diskcomp_get_help_flag(void) { return g_help_flag; }
WASM_EXPORT uint32_t diskcomp_get_last_msg(void) { return g_last_msg; }
WASM_EXPORT uint32_t diskcomp_get_last_exit(void) { return g_last_exit; }
WASM_EXPORT uint32_t diskcomp_get_total_tracks(void) { return g_total_tracks; }
WASM_EXPORT uint32_t diskcomp_get_track_bytes(void) { return g_track_bytes; }
WASM_EXPORT uint32_t diskcomp_get_tracks_compared(void) { return g_tracks_compared; }
WASM_EXPORT uint32_t diskcomp_get_tracks_matched(void) { return g_tracks_matched; }
WASM_EXPORT uint32_t diskcomp_get_compare_errors(void) { return g_compare_errors; }
WASM_EXPORT uint32_t diskcomp_get_src_read_errors(void) { return g_src_read_errors; }
WASM_EXPORT uint32_t diskcomp_get_dst_read_errors(void) { return g_dst_read_errors; }
WASM_EXPORT uint32_t diskcomp_get_mismatch_count(void) { return g_mismatch_count; }
WASM_EXPORT uint32_t diskcomp_get_media_type(void) { return g_media_type; }
WASM_EXPORT uint32_t diskcomp_get_fe_sb_mode(void) { return g_fe_sb_mode; }

/* Track -> (cylinder, side) helpers matching diskcomp.cxx lines 183 and 279 */
WASM_EXPORT uint32_t diskcomp_track_cylinder(uint32_t track, uint32_t heads) {
    return heads ? (track / heads) : 0u;
}

WASM_EXPORT uint32_t diskcomp_track_side(uint32_t track, uint32_t heads) {
    return heads ? (track % heads) : 0u;
}

/* Mismatch record accessors */
WASM_EXPORT uint32_t diskcomp_mismatch_track(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].track : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_cylinder(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].cylinder : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_side(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].side : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_kind(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].kind_and_byte : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_offset(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].first_offset : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_src_byte(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].src_byte : 0u;
}

WASM_EXPORT uint32_t diskcomp_mismatch_dst_byte(uint32_t idx) {
    return (idx < g_mismatch_count && idx < DCOMP_MAX_MISMATCHES) ? g_mismatches[idx].dst_byte : 0u;
}
