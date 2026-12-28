/*
 * Standalone freestanding C -> WASM port of NT 5.1 diskcopy.com parser,
 * drive/media compatibility validator, track/sector buffer planner, DMF and
 * boot-sector checker, progress/status engine, and exit-code mapper.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/diskcopy/diskcopy.cxx
 *   base/fs/utils/diskcopy/diskcopy.rc
 *   base/fs/utils/ifsutil/src/mldcopy.cxx
 *   public/ddk/inc/ntdddisk.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes returned by main() in diskcopy.cxx and DiskCopyMainLoop() */
#define DCOPY_EXIT_OK              0u  /* Copy was successful. */
#define DCOPY_EXIT_IO_ERROR        1u  /* Nonfatal read/write error occurred. */
#define DCOPY_EXIT_FATAL           3u  /* Fatal hard error. */
#define DCOPY_EXIT_INIT_ERROR      4u  /* Initialization error. */

/* Constants from base/fs/utils/ifsutil/src/mldcopy.cxx */
#define DCOPY_JIMS_BIG_NUMBER      718315u
#define DCOPY_MAX_DISK_SIZE_MB     3u
#define DCOPY_MAX_DISK_SIZE_BYTES  (DCOPY_MAX_DISK_SIZE_MB * 1024u * 1024u)
#define DCOPY_DMF_VERSION_MASK     0x3FFFFFFFu
#define DCOPY_DMF_SECTORS_PER_TRK  21u
#define DCOPY_STD_144_SEC_PER_TRK  18u
#define DCOPY_BOOT_OEM_OFFSET      3u
#define DCOPY_BOOT_EXTSIG_OFFSET   0x26u
#define DCOPY_BOOT_VOLID_OFFSET    0x27u
#define DCOPY_BOOT_EXTSIG_28       0x28u
#define DCOPY_BOOT_EXTSIG_29       0x29u
#define DCOPY_DMF_PLACEHOLDER_CHAR ((uint8_t)'X')

/* Switch bitmask matching FLAG_ARGUMENT instances in diskcopy.cxx */
#define DCOPY_FLAG_VERIFY          0x00000001u  /* /v */
#define DCOPY_FLAG_HELP            0x00000002u  /* /? */
#define DCOPY_FLAG_MACHINETOKEN    0x00000004u  /* /machinetoken */
#define DCOPY_FLAG_SRC_SET         0x00000008u  /* drive_arg1 */
#define DCOPY_FLAG_DST_SET         0x00000010u  /* drive_arg2 */
#define DCOPY_FLAG_ONE_DRIVE       0x00000020u  /* *SrcDosDriveName == *DstDosDriveName */
#define DCOPY_FLAG_DMF             0x00000040u  /* MSDMF3.2 detected */

/* DRIVE_TYPE subset used by SYSTEM::QueryDriveType() in diskcopy.cxx */
#define DCOPY_DRIVE_UNKNOWN        0u
#define DCOPY_DRIVE_REMOVABLE      2u
#define DCOPY_DRIVE_FIXED          3u
#define DCOPY_DRIVE_REMOTE         4u
#define DCOPY_DRIVE_CDROM          5u
#define DCOPY_DRIVE_RAMDISK        6u

/* MEDIA_TYPE values from public/ddk/inc/ntdddisk.h */
#define MEDIA_UNKNOWN              0u
#define MEDIA_F5_1PT2_512          1u
#define MEDIA_F3_1PT44_512         2u
#define MEDIA_F3_2PT88_512         3u
#define MEDIA_F3_20PT8_512         4u
#define MEDIA_F3_720_512           5u
#define MEDIA_F5_360_512           6u
#define MEDIA_F5_320_512           7u
#define MEDIA_F5_320_1024          8u
#define MEDIA_F5_180_512           9u
#define MEDIA_F5_160_512           10u
#define MEDIA_REMOVABLE_MEDIA      11u
#define MEDIA_FIXED_MEDIA          12u
#define MEDIA_F3_120M_512          13u
#define MEDIA_F3_640_512           14u
#define MEDIA_F5_640_512           15u
#define MEDIA_F5_720_512           16u
#define MEDIA_F3_1PT2_512          17u
#define MEDIA_F3_1PT23_1024        18u
#define MEDIA_F5_1PT23_1024        19u
#define MEDIA_F3_128MB_512         20u
#define MEDIA_F3_230MB_512         21u
#define MEDIA_F8_256_128           22u
#define MEDIA_F3_200MB_512         23u
#define MEDIA_F3_240M_512          24u
#define MEDIA_F3_32M_512           25u

/* NTSTATUS values inspected in DiskCopyMainLoop() (mldcopy.cxx) */
#define STATUS_SUCCESS                 0x00000000u
#define STATUS_NO_MEDIA_IN_DEVICE      0xC0000013u
#define STATUS_UNRECOGNIZED_MEDIA      0xC0000014u
#define STATUS_ACCESS_DENIED           0xC0000022u
#define STATUS_MEDIA_WRITE_PROTECTED   0xC00000A2u

/* Message / status IDs matching MSG_* in diskcopy.cxx and mldcopy.cxx */
#define DCOPY_MSG_OK                        0u
#define DCOPY_MSG_INVALID_PARAMETER         1u
#define DCOPY_MSG_INFO_HELP                 2u
#define DCOPY_MSG_MACHINETOKEN              3u
#define DCOPY_MSG_INVALID_DRIVE             4u
#define DCOPY_MSG_CANT_LOCK_CURRENT_DRIVE   5u
#define DCOPY_MSG_CANT_LOCK_THE_DRIVE       6u
#define DCOPY_MSG_CANT_UNLOCK_THE_DRIVE     7u
#define DCOPY_MSG_DASD_ACCESS_DENIED        8u
#define DCOPY_MSG_BAD_SOURCE                9u
#define DCOPY_MSG_BAD_DEST                  10u
#define DCOPY_MSG_UNRECOGNIZED_FORMAT       11u
#define DCOPY_MSG_NOT_ADMINISTRATOR         12u
#define DCOPY_MSG_DMF_NOT_ON_288            13u
#define DCOPY_MSG_DISK_TOO_LARGE            14u
#define DCOPY_MSG_NO_MEMORY                 15u
#define DCOPY_MSG_NO_MEDIA_IN_DEVICE        16u
#define DCOPY_MSG_UNRECOGNIZED_MEDIA        17u
#define DCOPY_MSG_MEDIA_WRITE_PROTECTED     18u
#define DCOPY_MSG_NON_COMPAT_DISKS          19u
#define DCOPY_MSG_FORMATTING_WHILE_COPYING  20u
#define DCOPY_MSG_READ_ERROR                21u
#define DCOPY_MSG_WRITE_ERROR               22u
#define DCOPY_MSG_ENDED                     23u
#define DCOPY_MSG_ANOTHER                   24u
#define DCOPY_MSG_VOLUME_SERIAL_NUMBER      25u

/* Static buffers keep stack usage tiny on the 64 KiB wasm stack. */
#define DCOPY_INPUT_CAP   1024u
#define DCOPY_INVALID_CAP 128u
#define DCOPY_BOOT_CAP    512u
#define DCOPY_NTNAME_CAP  16u

static uint8_t g_input_buf[DCOPY_INPUT_CAP];
static uint8_t g_invalid_buf[DCOPY_INVALID_CAP];
static uint8_t g_boot_buf[DCOPY_BOOT_CAP];
static uint8_t g_src_nt_buf[DCOPY_NTNAME_CAP];
static uint8_t g_dst_nt_buf[DCOPY_NTNAME_CAP];

static uint32_t g_flags;
static uint32_t g_src_drive;      /* ASCII uppercase 'A'..'Z' */
static uint32_t g_dst_drive;      /* ASCII uppercase 'A'..'Z' */
static uint32_t g_current_drive;  /* ASCII uppercase 'A'..'Z' */
static uint32_t g_exit_code;
static uint32_t g_last_msg;
static uint32_t g_invalid_len;
static uint32_t g_src_vol_id;
static uint32_t g_dmf_saved_byte;

/* Geometry and transfer plan state */
static uint32_t g_media_type;
static uint32_t g_alt_media_type;
static uint32_t g_cylinders;
static uint32_t g_heads;
static uint32_t g_sec_per_track;
static uint32_t g_sector_size;
static uint32_t g_total_tracks;
static uint32_t g_total_bytes;
static uint32_t g_track_bytes;
static uint32_t g_grab_tracks;
static uint32_t g_grab_bytes;
static uint32_t g_passes;

/* Copy simulation / statistics */
static uint32_t g_stat_tracks_read;
static uint32_t g_stat_tracks_written;
static uint32_t g_stat_tracks_verified;
static uint32_t g_stat_read_errors;
static uint32_t g_stat_write_errors;
static uint32_t g_stat_verify_errors;
static uint32_t g_stat_percent;
static uint32_t g_stat_io_error;

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t eq_ci_slice(const uint8_t *a, uint32_t alen, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen) ? 1u : 0u;
}

static void set_invalid(const uint8_t *s, uint32_t len) {
    uint32_t n = (len >= DCOPY_INVALID_CAP) ? (DCOPY_INVALID_CAP - 1u) : len;
    if (n > 0u) {
        copy_bytes(g_invalid_buf, s, n);
    }
    g_invalid_buf[n] = 0;
    g_invalid_len = n;
}

static void format_nt_drive_name(uint8_t *out, uint32_t drive_letter) {
    /* "\??\X:" matches IFS_SYSTEM::DosDriveNameToNtDriveName for DOS drives. */
    out[0] = (uint8_t)'\\';
    out[1] = (uint8_t)'?';
    out[2] = (uint8_t)'?';
    out[3] = (uint8_t)'\\';
    out[4] = (uint8_t)drive_letter;
    out[5] = (uint8_t)':';
    out[6] = 0;
}

static uint32_t media_alt_type(uint32_t media_type) {
    /* FE_SB alternate media pairing from DiskCopyMainLoop (mldcopy.cxx). */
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

static uint32_t is_floppy_media(uint32_t media_type) {
    switch (media_type) {
        case MEDIA_F5_1PT2_512:
        case MEDIA_F3_1PT44_512:
        case MEDIA_F3_2PT88_512:
        case MEDIA_F3_20PT8_512:
        case MEDIA_F3_720_512:
        case MEDIA_F5_360_512:
        case MEDIA_F5_320_512:
        case MEDIA_F5_320_1024:
        case MEDIA_F5_180_512:
        case MEDIA_F5_160_512:
        case MEDIA_F3_120M_512:
        case MEDIA_F3_640_512:
        case MEDIA_F5_640_512:
        case MEDIA_F5_720_512:
        case MEDIA_F3_1PT2_512:
        case MEDIA_F3_1PT23_1024:
        case MEDIA_F5_1PT23_1024:
        case MEDIA_F8_256_128:
        case MEDIA_F3_200MB_512:
        case MEDIA_F3_240M_512:
        case MEDIA_F3_32M_512:
            return 1u;
        default:
            return 0u;
    }
}

/* Exported buffer accessors for zero-copy host interop */
WASM_EXPORT uint32_t diskcopy_input_ptr(void) { return (uint32_t)(unsigned long)g_input_buf; }
WASM_EXPORT uint32_t diskcopy_input_cap(void) { return DCOPY_INPUT_CAP; }
WASM_EXPORT uint32_t diskcopy_invalid_ptr(void) { return (uint32_t)(unsigned long)g_invalid_buf; }
WASM_EXPORT uint32_t diskcopy_invalid_len(void) { return g_invalid_len; }
WASM_EXPORT uint32_t diskcopy_boot_ptr(void) { return (uint32_t)(unsigned long)g_boot_buf; }
WASM_EXPORT uint32_t diskcopy_boot_cap(void) { return DCOPY_BOOT_CAP; }
WASM_EXPORT uint32_t diskcopy_src_nt_ptr(void) { return (uint32_t)(unsigned long)g_src_nt_buf; }
WASM_EXPORT uint32_t diskcopy_dst_nt_ptr(void) { return (uint32_t)(unsigned long)g_dst_nt_buf; }

/* Reset all parser, geometry, and statistics state. */
WASM_EXPORT void diskcopy_reset(void) {
    zero_bytes(g_input_buf, DCOPY_INPUT_CAP);
    zero_bytes(g_invalid_buf, DCOPY_INVALID_CAP);
    zero_bytes(g_boot_buf, DCOPY_BOOT_CAP);
    zero_bytes(g_src_nt_buf, DCOPY_NTNAME_CAP);
    zero_bytes(g_dst_nt_buf, DCOPY_NTNAME_CAP);
    g_flags = 0u;
    g_src_drive = (uint32_t)'A';
    g_dst_drive = (uint32_t)'A';
    g_current_drive = (uint32_t)'C';
    g_exit_code = DCOPY_EXIT_OK;
    g_last_msg = DCOPY_MSG_OK;
    g_invalid_len = 0u;
    g_src_vol_id = 0u;
    g_dmf_saved_byte = 0u;
    g_media_type = MEDIA_UNKNOWN;
    g_alt_media_type = MEDIA_UNKNOWN;
    g_cylinders = 0u;
    g_heads = 0u;
    g_sec_per_track = 0u;
    g_sector_size = 0u;
    g_total_tracks = 0u;
    g_total_bytes = 0u;
    g_track_bytes = 0u;
    g_grab_tracks = 0u;
    g_grab_bytes = 0u;
    g_passes = 0u;
    g_stat_tracks_read = 0u;
    g_stat_tracks_written = 0u;
    g_stat_tracks_verified = 0u;
    g_stat_read_errors = 0u;
    g_stat_write_errors = 0u;
    g_stat_verify_errors = 0u;
    g_stat_percent = 0u;
    g_stat_io_error = 0u;
}

/*
 * Parse an NT 5.1 diskcopy.com command line written into g_input_buf.
 * Matches ARGUMENT_LEXEMIZER setup in base/fs/utils/diskcopy/diskcopy.cxx:
 *   progname="*", drive_arg1="*:", drive_arg2="*:",
 *   slashv="/v", helparg="/?", genvalue="/machinetoken".
 * Case-insensitive. Legacy MS-DOS switches /1 and /M are not registered in
 * NT 5.1 diskcopy.cxx and therefore fail with DCOPY_MSG_INVALID_PARAMETER (4).
 */
WASM_EXPORT uint32_t diskcopy_parse_cmdline(uint32_t len, uint32_t current_drive_ch) {
    uint32_t cur = to_upper_ascii((uint8_t)current_drive_ch);
    uint32_t n = (len > DCOPY_INPUT_CAP) ? DCOPY_INPUT_CAP : len;
    uint32_t pos = 0u;
    uint32_t token_index = 0u;
    uint32_t drive_count = 0u;

    g_flags = 0u;
    g_invalid_len = 0u;
    g_invalid_buf[0] = 0;
    g_exit_code = DCOPY_EXIT_OK;
    g_last_msg = DCOPY_MSG_OK;

    if (!is_alpha_ascii((uint8_t)cur)) {
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        g_last_msg = DCOPY_MSG_INVALID_DRIVE;
        return DCOPY_EXIT_INIT_ERROR;
    }

    g_current_drive = cur;
    g_src_drive = cur;
    g_dst_drive = cur;

    while (pos < n) {
        uint32_t start;
        uint32_t tlen;
        const uint8_t *tok;

        while (pos < n && is_space(g_input_buf[pos])) {
            pos++;
        }
        if (pos >= n) {
            break;
        }

        start = pos;
        if (g_input_buf[pos] == (uint8_t)'"') {
            pos++;
            start = pos;
            while (pos < n && g_input_buf[pos] != (uint8_t)'"') {
                pos++;
            }
            tlen = pos - start;
            if (pos < n) {
                pos++;
            }
        } else {
            while (pos < n && !is_space(g_input_buf[pos])) {
                pos++;
            }
            tlen = pos - start;
        }

        tok = &g_input_buf[start];

        if (token_index == 0u) {
            /* progname ("*") */
            token_index++;
            continue;
        }
        token_index++;

        if (tlen >= 1u && tok[0] == (uint8_t)'/') {
            if (eq_ci_slice(tok, tlen, "/v")) {
                g_flags |= DCOPY_FLAG_VERIFY;
            } else if (eq_ci_slice(tok, tlen, "/?")) {
                g_flags |= DCOPY_FLAG_HELP;
            } else if (eq_ci_slice(tok, tlen, "/machinetoken")) {
                g_flags |= DCOPY_FLAG_MACHINETOKEN;
            } else {
                set_invalid(tok, tlen);
                g_exit_code = DCOPY_EXIT_INIT_ERROR;
                g_last_msg = DCOPY_MSG_INVALID_PARAMETER;
                return DCOPY_EXIT_INIT_ERROR;
            }
            continue;
        }

        /* drive_arg1 or drive_arg2 matching "*:" */
        if (tlen == 2u && is_alpha_ascii(tok[0]) && tok[1] == (uint8_t)':') {
            uint32_t drv = (uint32_t)to_upper_ascii(tok[0]);
            if (drive_count == 0u) {
                g_src_drive = drv;
                g_flags |= DCOPY_FLAG_SRC_SET;
                drive_count++;
            } else if (drive_count == 1u) {
                g_dst_drive = drv;
                g_flags |= DCOPY_FLAG_DST_SET;
                drive_count++;
            } else {
                set_invalid(tok, tlen);
                g_exit_code = DCOPY_EXIT_INIT_ERROR;
                g_last_msg = DCOPY_MSG_INVALID_PARAMETER;
                return DCOPY_EXIT_INIT_ERROR;
            }
            continue;
        }

        set_invalid(tok, tlen);
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        g_last_msg = DCOPY_MSG_INVALID_PARAMETER;
        return DCOPY_EXIT_INIT_ERROR;
    }

    if (g_flags & DCOPY_FLAG_MACHINETOKEN) {
        g_last_msg = DCOPY_MSG_MACHINETOKEN;
        g_exit_code = DCOPY_EXIT_OK;
        return DCOPY_EXIT_OK;
    }

    if (g_flags & DCOPY_FLAG_HELP) {
        g_last_msg = DCOPY_MSG_INFO_HELP;
        g_exit_code = DCOPY_EXIT_OK;
        return DCOPY_EXIT_OK;
    }

    if (g_src_drive == g_dst_drive) {
        g_flags |= DCOPY_FLAG_ONE_DRIVE;
    }

    format_nt_drive_name(g_src_nt_buf, g_src_drive);
    format_nt_drive_name(g_dst_nt_buf, g_dst_drive);
    return DCOPY_EXIT_OK;
}

/*
 * Drive type and current-drive lock check matching main() in diskcopy.cxx.
 */
WASM_EXPORT uint32_t diskcopy_validate_drives(uint32_t src_drive_type,
                                              uint32_t dst_drive_type) {
    if (src_drive_type != DCOPY_DRIVE_REMOVABLE) {
        g_last_msg = DCOPY_MSG_INVALID_DRIVE;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }
    if (dst_drive_type != DCOPY_DRIVE_REMOVABLE) {
        g_last_msg = DCOPY_MSG_INVALID_DRIVE;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }
    if (g_dst_drive == g_current_drive) {
        g_last_msg = DCOPY_MSG_CANT_LOCK_CURRENT_DRIVE;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }
    g_last_msg = DCOPY_MSG_OK;
    g_exit_code = DCOPY_EXIT_OK;
    return DCOPY_EXIT_OK;
}

/* Returns FE_SB alternate media type (F5 <-> F3) from mldcopy.cxx. */
WASM_EXPORT uint32_t diskcopy_alt_media_type(uint32_t media_type) {
    return media_alt_type(media_type);
}

WASM_EXPORT uint32_t diskcopy_is_floppy_media(uint32_t media_type) {
    return is_floppy_media(media_type);
}

/*
 * Check target media compatibility and whether target requires formatting.
 * Return codes:
 *   0 = compatible as-is (no format needed)
 *   1 = target must be formatted while copying (MSG_DCOPY_FORMATTING_WHILE_COPYING)
 *   3 = incompatible / unsupported destination (MSG_DCOPY_BAD_DEST or non-compat)
 */
WASM_EXPORT uint32_t diskcopy_check_media_compat(uint32_t src_media,
                                                 uint32_t src_sectors,
                                                 uint32_t dst_media,
                                                 uint32_t dst_sectors,
                                                 uint32_t dst_supports_src,
                                                 uint32_t dst_supports_alt,
                                                 uint32_t is_dmf,
                                                 uint32_t fe_sb_mode) {
    uint32_t alt = media_alt_type(src_media);
    uint32_t need_format = 0u;
    uint32_t supported;

    if (!is_floppy_media(src_media)) {
        g_last_msg = DCOPY_MSG_INVALID_DRIVE;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }

    if (fe_sb_mode) {
        if (dst_media == MEDIA_UNKNOWN) {
            need_format = 1u;
        } else if (dst_media == src_media && (is_dmf || dst_sectors != src_sectors)) {
            need_format = 1u;
        } else if (alt == MEDIA_F3_1PT44_512 &&
                   (dst_media == MEDIA_F3_1PT2_512 || dst_media == MEDIA_F3_1PT23_1024)) {
            need_format = 1u;
        } else if (alt == MEDIA_F3_1PT2_512 &&
                   (dst_media == MEDIA_F3_1PT44_512 || dst_media == MEDIA_F3_1PT23_1024)) {
            need_format = 1u;
        } else if (alt == MEDIA_F3_1PT23_1024 &&
                   (dst_media == MEDIA_F3_1PT44_512 || dst_media == MEDIA_F3_1PT2_512)) {
            need_format = 1u;
        } else if ((alt == MEDIA_F3_720_512 && dst_media == MEDIA_F3_640_512) ||
                   (alt == MEDIA_F3_640_512 && dst_media == MEDIA_F3_720_512) ||
                   (alt == MEDIA_F5_1PT2_512 && dst_media == MEDIA_F5_1PT23_1024) ||
                   (alt == MEDIA_F5_1PT23_1024 && dst_media == MEDIA_F5_1PT2_512) ||
                   (alt == MEDIA_F5_720_512 && dst_media == MEDIA_F5_640_512) ||
                   (alt == MEDIA_F5_640_512 && dst_media == MEDIA_F5_720_512)) {
            need_format = 1u;
        }
        supported = (dst_supports_src || dst_supports_alt) ? 1u : 0u;
    } else {
        if (dst_media == MEDIA_UNKNOWN ||
            (dst_media == src_media && (is_dmf || dst_sectors != src_sectors))) {
            need_format = 1u;
        }
        supported = dst_supports_src ? 1u : 0u;
    }

    if (need_format) {
        if (!supported) {
            g_last_msg = DCOPY_MSG_BAD_DEST;
            g_exit_code = DCOPY_EXIT_INIT_ERROR;
            return DCOPY_EXIT_INIT_ERROR;
        }
        g_last_msg = DCOPY_MSG_FORMATTING_WHILE_COPYING;
        g_exit_code = DCOPY_EXIT_OK;
        return 1u;
    }

    if (fe_sb_mode ? (dst_media != alt && dst_media != src_media) : (dst_media != src_media)) {
        g_last_msg = DCOPY_MSG_NON_COMPAT_DISKS;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }

    g_last_msg = DCOPY_MSG_OK;
    g_exit_code = DCOPY_EXIT_OK;
    return 0u;
}

/*
 * Check boot sector in g_boot_buf for DMF ("MSDMF3.2") and extended BPB
 * volume serial number (0x26 == 0x28/0x29, DWORD at 0x27).
 * Matches DiskCopyMainLoop() in mldcopy.cxx.
 */
WASM_EXPORT uint32_t diskcopy_inspect_boot_sector(uint32_t media_type,
                                                  uint32_t sec_per_track,
                                                  uint32_t is_admin,
                                                  uint32_t supports_288) {
    uint32_t sig_ok = 0u;

    g_flags &= ~DCOPY_FLAG_DMF;
    g_src_vol_id = 0u;
    g_dmf_saved_byte = 0u;

    if (g_boot_buf[DCOPY_BOOT_EXTSIG_OFFSET] == DCOPY_BOOT_EXTSIG_28 ||
        g_boot_buf[DCOPY_BOOT_EXTSIG_OFFSET] == DCOPY_BOOT_EXTSIG_29) {
        g_src_vol_id =
            ((uint32_t)g_boot_buf[DCOPY_BOOT_VOLID_OFFSET + 0u]) |
            ((uint32_t)g_boot_buf[DCOPY_BOOT_VOLID_OFFSET + 1u] << 8) |
            ((uint32_t)g_boot_buf[DCOPY_BOOT_VOLID_OFFSET + 2u] << 16) |
            ((uint32_t)g_boot_buf[DCOPY_BOOT_VOLID_OFFSET + 3u] << 24);
    }

    if (media_type == MEDIA_F3_1PT44_512 && sec_per_track != DCOPY_STD_144_SEC_PER_TRK) {
        if (sec_per_track == DCOPY_DMF_SECTORS_PER_TRK &&
            eq_ci_slice(&g_boot_buf[DCOPY_BOOT_OEM_OFFSET], 8u, "MSDMF3.2")) {
            sig_ok = 1u;
        }
        if (!sig_ok) {
            g_last_msg = DCOPY_MSG_UNRECOGNIZED_FORMAT;
            g_exit_code = DCOPY_EXIT_FATAL;
            return DCOPY_EXIT_FATAL;
        }
        if (!is_admin) {
            g_last_msg = DCOPY_MSG_NOT_ADMINISTRATOR;
            g_exit_code = DCOPY_EXIT_FATAL;
            return DCOPY_EXIT_FATAL;
        }
        if (supports_288) {
            g_last_msg = DCOPY_MSG_DMF_NOT_ON_288;
            g_exit_code = DCOPY_EXIT_FATAL;
            return DCOPY_EXIT_FATAL;
        }

        g_flags |= DCOPY_FLAG_DMF | DCOPY_FLAG_VERIFY;
        g_dmf_saved_byte = (uint32_t)g_boot_buf[DCOPY_BOOT_OEM_OFFSET];
    }

    g_last_msg = DCOPY_MSG_OK;
    g_exit_code = DCOPY_EXIT_OK;
    return DCOPY_EXIT_OK;
}

/*
 * Plan track/sector buffer sizing matching DiskCopyMainLoop() in mldcopy.cxx.
 * Enforces MAX_DISK_SIZE_ALLOWED (3 MiB) and simulates the grab /= 2 loop
 * against max_mem_bytes using pure 32-bit arithmetic (no __multi3).
 */
WASM_EXPORT uint32_t diskcopy_plan_geometry(uint32_t media_type,
                                            uint32_t cylinders,
                                            uint32_t heads,
                                            uint32_t sec_per_track,
                                            uint32_t sector_size,
                                            uint32_t max_mem_bytes) {
    uint32_t total_tracks;
    uint32_t track_bytes;
    uint32_t total_bytes;
    uint32_t grab;
    uint32_t budget;

    if (media_type == MEDIA_UNKNOWN || sec_per_track == 0u ||
        heads == 0u || cylinders == 0u || sector_size == 0u) {
        g_last_msg = DCOPY_MSG_BAD_SOURCE;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }

    /* Guard against 32-bit overflow before multiplying. */
    if (cylinders > 0xFFFFFFFFu / heads) {
        g_last_msg = DCOPY_MSG_DISK_TOO_LARGE;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    total_tracks = cylinders * heads;

    if (sec_per_track > 0xFFFFFFFFu / sector_size) {
        g_last_msg = DCOPY_MSG_DISK_TOO_LARGE;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    track_bytes = sec_per_track * sector_size;

    if (track_bytes > DCOPY_MAX_DISK_SIZE_BYTES / total_tracks) {
        g_last_msg = DCOPY_MSG_DISK_TOO_LARGE;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    total_bytes = total_tracks * track_bytes;

    budget = (max_mem_bytes == 0u) ? DCOPY_MAX_DISK_SIZE_BYTES : max_mem_bytes;
    grab = total_tracks;
    while (grab > 0u && grab > budget / track_bytes) {
        grab /= 2u;
    }
    if (grab == 0u) {
        g_last_msg = DCOPY_MSG_NO_MEMORY;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }

    g_media_type = media_type;
    g_alt_media_type = media_alt_type(media_type);
    g_cylinders = cylinders;
    g_heads = heads;
    g_sec_per_track = sec_per_track;
    g_sector_size = sector_size;
    g_total_tracks = total_tracks;
    g_track_bytes = track_bytes;
    g_total_bytes = total_bytes;
    g_grab_tracks = grab;
    g_grab_bytes = grab * track_bytes;
    g_passes = (total_tracks + grab - 1u) / grab;

    g_last_msg = DCOPY_MSG_OK;
    g_exit_code = DCOPY_EXIT_OK;
    return DCOPY_EXIT_OK;
}

/*
 * Map NTSTATUS values checked in DiskCopyMainLoop() to exit code and msg ID.
 * Returns the exit code (1, 3, or 4); updates g_last_msg and g_exit_code.
 */
WASM_EXPORT uint32_t diskcopy_map_ntstatus(uint32_t ntstatus, uint32_t is_write_phase) {
    if (ntstatus == STATUS_SUCCESS) {
        g_last_msg = DCOPY_MSG_OK;
        g_exit_code = DCOPY_EXIT_OK;
        return DCOPY_EXIT_OK;
    }
    if (ntstatus == STATUS_ACCESS_DENIED) {
        g_last_msg = DCOPY_MSG_DASD_ACCESS_DENIED;
        g_exit_code = DCOPY_EXIT_INIT_ERROR;
        return DCOPY_EXIT_INIT_ERROR;
    }
    if (ntstatus == STATUS_NO_MEDIA_IN_DEVICE) {
        g_last_msg = DCOPY_MSG_NO_MEDIA_IN_DEVICE;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    if (ntstatus == STATUS_UNRECOGNIZED_MEDIA) {
        g_last_msg = DCOPY_MSG_UNRECOGNIZED_MEDIA;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    if (ntstatus == STATUS_MEDIA_WRITE_PROTECTED) {
        g_last_msg = DCOPY_MSG_MEDIA_WRITE_PROTECTED;
        g_exit_code = DCOPY_EXIT_FATAL;
        return DCOPY_EXIT_FATAL;
    }
    g_last_msg = is_write_phase ? DCOPY_MSG_WRITE_ERROR : DCOPY_MSG_READ_ERROR;
    g_exit_code = DCOPY_EXIT_IO_ERROR;
    return DCOPY_EXIT_IO_ERROR;
}

/* Record track progress and compute percent complete matching mldcopy.cxx. */
WASM_EXPORT void diskcopy_stats_reset(void) {
    g_stat_tracks_read = 0u;
    g_stat_tracks_written = 0u;
    g_stat_tracks_verified = 0u;
    g_stat_read_errors = 0u;
    g_stat_write_errors = 0u;
    g_stat_verify_errors = 0u;
    g_stat_percent = 0u;
    g_stat_io_error = 0u;
}

WASM_EXPORT uint32_t diskcopy_record_track(uint32_t is_write,
                                           uint32_t read_ok,
                                           uint32_t write_ok,
                                           uint32_t verify_ok) {
    if (!is_write) {
        g_stat_tracks_read++;
        if (!read_ok) {
            g_stat_read_errors++;
            g_stat_io_error = 1u;
            g_last_msg = DCOPY_MSG_READ_ERROR;
        }
    } else {
        g_stat_tracks_written++;
        if (!write_ok) {
            g_stat_write_errors++;
            g_stat_io_error = 1u;
            g_last_msg = DCOPY_MSG_WRITE_ERROR;
        } else if (g_flags & DCOPY_FLAG_VERIFY) {
            g_stat_tracks_verified++;
            if (!verify_ok) {
                g_stat_verify_errors++;
                g_stat_io_error = 1u;
                g_last_msg = DCOPY_MSG_WRITE_ERROR;
            }
        }
    }

    if (g_total_tracks > 0u) {
        uint32_t done = g_stat_tracks_read + g_stat_tracks_written;
        uint32_t denom = 2u * g_total_tracks;
        uint32_t pct = (done * 100u) / denom;
        if (pct > 100u) {
            pct = 100u;
        }
        g_stat_percent = pct;
    }

    g_exit_code = g_stat_io_error ? DCOPY_EXIT_IO_ERROR : DCOPY_EXIT_OK;
    return g_stat_percent;
}

/* Finalize DMF version mask (reserved upper 2 bits cleared, mldcopy.cxx). */
WASM_EXPORT uint32_t diskcopy_mask_dmf_token(uint32_t xor_digest) {
    return xor_digest & DCOPY_DMF_VERSION_MASK;
}

/* Accessors for state and stats */
WASM_EXPORT uint32_t diskcopy_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t diskcopy_get_src_drive(void) { return g_src_drive; }
WASM_EXPORT uint32_t diskcopy_get_dst_drive(void) { return g_dst_drive; }
WASM_EXPORT uint32_t diskcopy_get_exit_code(void) { return g_exit_code; }
WASM_EXPORT uint32_t diskcopy_get_last_msg(void) { return g_last_msg; }
WASM_EXPORT uint32_t diskcopy_get_src_vol_id(void) { return g_src_vol_id; }
WASM_EXPORT uint32_t diskcopy_get_dmf_saved_byte(void) { return g_dmf_saved_byte; }
WASM_EXPORT uint32_t diskcopy_get_total_tracks(void) { return g_total_tracks; }
WASM_EXPORT uint32_t diskcopy_get_track_bytes(void) { return g_track_bytes; }
WASM_EXPORT uint32_t diskcopy_get_total_bytes(void) { return g_total_bytes; }
WASM_EXPORT uint32_t diskcopy_get_grab_tracks(void) { return g_grab_tracks; }
WASM_EXPORT uint32_t diskcopy_get_grab_bytes(void) { return g_grab_bytes; }
WASM_EXPORT uint32_t diskcopy_get_passes(void) { return g_passes; }
WASM_EXPORT uint32_t diskcopy_get_media_type(void) { return g_media_type; }
WASM_EXPORT uint32_t diskcopy_get_alt_media_type(void) { return g_alt_media_type; }
WASM_EXPORT uint32_t diskcopy_get_percent(void) { return g_stat_percent; }
WASM_EXPORT uint32_t diskcopy_get_tracks_read(void) { return g_stat_tracks_read; }
WASM_EXPORT uint32_t diskcopy_get_tracks_written(void) { return g_stat_tracks_written; }
WASM_EXPORT uint32_t diskcopy_get_tracks_verified(void) { return g_stat_tracks_verified; }
WASM_EXPORT uint32_t diskcopy_get_io_errors(void) {
    return g_stat_read_errors + g_stat_write_errors + g_stat_verify_errors;
}
WASM_EXPORT uint32_t diskcopy_get_jims_big_number(void) { return DCOPY_JIMS_BIG_NUMBER; }
WASM_EXPORT uint32_t diskcopy_get_max_disk_bytes(void) { return DCOPY_MAX_DISK_SIZE_BYTES; }
