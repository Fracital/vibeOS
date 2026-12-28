/*
 * Standalone freestanding C/WASM port of NT 5.1 format.com parser,
 * floppy media geometry table, cluster-size validator, and format plan engine.
 *
 * Sources referenced from /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/fs/utils/format/parse.hxx
 *   base/fs/utils/format/parse.cxx
 *   base/fs/utils/format/format.cxx
 *   base/fs/utils/ulib/inc/ifsentry.hxx  (FORMAT_QUICK, FORMAT_BACKWARD_COMPATIBLE,
 *                                          FORMAT_FORCE, FORMAT_YES, FORMATEX_FN_PARAM)
 *   public/sdk/inc/ntdddisk.h            (MEDIA_TYPE enum)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* NT 5.1 MEDIA_TYPE enum values from public/sdk/inc/ntdddisk.h */
#define FMT_MEDIA_UNKNOWN       0u
#define FMT_MEDIA_F5_1PT2_512   1u
#define FMT_MEDIA_F3_1PT44_512  2u
#define FMT_MEDIA_F3_2PT88_512  3u
#define FMT_MEDIA_F3_20PT8_512  4u
#define FMT_MEDIA_F3_720_512    5u
#define FMT_MEDIA_F5_360_512    6u
#define FMT_MEDIA_F5_320_512    7u
#define FMT_MEDIA_F5_320_1024   8u
#define FMT_MEDIA_F5_180_512    9u
#define FMT_MEDIA_F5_160_512    10u
#define FMT_MEDIA_REMOVABLE     11u
#define FMT_MEDIA_FIXED         12u
#define FMT_MEDIA_F3_120M_512   13u
#define FMT_MEDIA_F3_640_512    14u
#define FMT_MEDIA_F5_640_512    15u
#define FMT_MEDIA_F5_720_512    16u
#define FMT_MEDIA_F3_1PT2_512   17u
#define FMT_MEDIA_F3_1PT23_1024 18u
#define FMT_MEDIA_F5_1PT23_1024 19u
#define FMT_MEDIA_F3_128MB_512  20u
#define FMT_MEDIA_F3_230MB_512  21u
#define FMT_MEDIA_F8_256_128    22u
#define FMT_MEDIA_F3_200MB_512  23u
#define FMT_MEDIA_F3_240M_512   24u
#define FMT_MEDIA_F3_32M_512    25u

/* FORMATEX_FN_PARAM flags from base/fs/utils/ulib/inc/ifsentry.hxx */
#define FORMAT_QUICK               0x00000001u
#define FORMAT_BACKWARD_COMPATIBLE 0x00000002u
#define FORMAT_FORCE               0x00000004u
#define FORMAT_YES                 0x80000000u

/* FORMATEX_FN_PARAM version from format.cxx main() */
#define FORMAT_PARAM_MAJOR 1u
#define FORMAT_PARAM_MINOR 0u

/* format.com exit codes from format.cxx main() */
#define FMT_EXIT_OK     0u
#define FMT_EXIT_FAIL   1u
#define FMT_EXIT_FATAL  4u
#define FMT_EXIT_ABORT  5u

/* DRIVE_TYPE values matching format.cxx switch (drive_type) */
#define FMT_DRIVE_UNKNOWN   0u
#define FMT_DRIVE_REMOVABLE 1u
#define FMT_DRIVE_FIXED     2u
#define FMT_DRIVE_REMOTE    3u
#define FMT_DRIVE_CDROM     4u
#define FMT_DRIVE_RAMDISK   5u

/* Internal filesystem IDs */
#define FMT_FS_NONE   0u
#define FMT_FS_RAW    1u
#define FMT_FS_FAT    2u
#define FMT_FS_FAT12  3u
#define FMT_FS_FAT16  4u
#define FMT_FS_FAT32  5u
#define FMT_FS_NTFS   6u
#define FMT_FS_HPFS   7u
#define FMT_FS_OTHER  8u

/* Symbolic message IDs corresponding to format.cxx / parse.cxx MSG_* sites */
#define FMT_MSG_NONE                           0u
#define FMT_MSG_FORMAT_INFO                    1u
#define FMT_MSG_INVALID_PARAMETER              2u
#define FMT_MSG_REQUIRED_PARAMETER             3u
#define FMT_MSG_FMT_INVALID_DRIVE_SPEC         4u
#define FMT_MSG_INCOMPATIBLE_PARAMETERS        5u
#define FMT_MSG_NO_LABEL_WITH_8                6u
#define FMT_MSG_NEED_BOTH_T_AND_N              7u
#define FMT_MSG_HPFS_NO_FORMAT                 8u
#define FMT_MSG_NONEXISTENT_DRIVE              9u
#define FMT_MSG_FORMAT_NO_NETWORK              10u
#define FMT_MSG_FORMAT_NO_RAMDISK              11u
#define FMT_MSG_INCOMPATIBLE_PARAMS_FOR_FIXED  12u
#define FMT_MSG_FMT_NO_NTFS_ALLOWED            13u
#define FMT_MSG_FMT_NTFS_NOT_SUPPORTED         14u
#define FMT_MSG_FMT_INVALID_SLASH_F_OPTION     15u
#define FMT_MSG_FMT_NO_FAT32_ALLOWED           16u
#define FMT_MSG_SONY_MEM_STICK_FLOPPY          17u
#define FMT_MSG_COMPRESSION_NOT_AVAILABLE      18u
#define FMT_MSG_CANNOT_COMPRESS_HUGE_CLUSTERS  19u
#define FMT_MSG_FORMAT_PLEASE_USE_FS_SWITCH    20u
#define FMT_MSG_FS_NOT_SUPPORTED               21u
#define FMT_MSG_INVALID_CLUSTER_SIZE           22u
#define FMT_MSG_CLUSTER_SIZE_OUT_OF_RANGE      23u
#define FMT_MSG_VOLUME_TOO_LARGE_FOR_FS        24u
#define FMT_MSG_VOLUME_TOO_SMALL_FOR_FS        25u

/* DetermineMediaType() request bitmask bits */
#define FMT_REQ_160    (1u << 0)
#define FMT_REQ_180    (1u << 1)
#define FMT_REQ_320    (1u << 2)
#define FMT_REQ_360    (1u << 3)
#define FMT_REQ_720    (1u << 4)
#define FMT_REQ_1200   (1u << 5)
#define FMT_REQ_1440   (1u << 6)
#define FMT_REQ_2880   (1u << 7)
#define FMT_REQ_20800  (1u << 8)
#define FMT_REQ_256    (1u << 9)
#define FMT_REQ_640    (1u << 10)
#define FMT_REQ_1232   (1u << 11)

/* Geometry lookup field selectors */
#define FMT_GEO_TRACKS        0u
#define FMT_GEO_HEADS         1u
#define FMT_GEO_SPT           2u
#define FMT_GEO_SECTOR_BYTES  3u
#define FMT_GEO_TOTAL_SECTORS 4u
#define FMT_GEO_KB            5u

/* Flag selectors for fmt_get_flag() */
#define FMT_FLAG_QUICK          0u
#define FMT_FLAG_COMPRESS       1u
#define FMT_FLAG_FORCE_MODE     2u
#define FMT_FLAG_FORCE_DISMOUNT 3u
#define FMT_FLAG_NO_PROMPTS     4u
#define FMT_FLAG_YES            5u
#define FMT_FLAG_LABEL_SPECED   6u
#define FMT_FLAG_HELP           7u
#define FMT_FLAG_ONE            8u
#define FMT_FLAG_FOUR           9u
#define FMT_FLAG_EIGHT          10u
#define FMT_FLAG_OLD_FS         11u
#define FMT_FLAG_DUMMY_V        12u
#define FMT_FLAG_DUMMY_U        13u

/* Stat selectors for fmt_get_stat() */
#define FMT_STAT_EXIT_CODE      0u
#define FMT_STAT_LAST_MSG       1u
#define FMT_STAT_MEDIA_TYPE     2u
#define FMT_STAT_CLUSTER_SIZE   3u
#define FMT_STAT_FS_ID          4u
#define FMT_STAT_LIB_FS_ID      5u
#define FMT_STAT_PARAM_FLAGS    6u
#define FMT_STAT_TRACKS         7u
#define FMT_STAT_SPT            8u
#define FMT_STAT_DRIVE_LEN      9u
#define FMT_STAT_LABEL_LEN      10u
#define FMT_STAT_FS_LEN         11u
#define FMT_STAT_LIB_LEN        12u
#define FMT_STAT_SWITCH_COUNT   13u
#define FMT_STAT_PARSE_CALLS    14u
#define FMT_STAT_PLAN_CALLS     15u

#define FMT_CMD_CAP    512u
#define FMT_DRIVE_CAP  64u
#define FMT_LABEL_CAP  64u
#define FMT_FS_CAP     32u
#define FMT_LIB_CAP    32u

typedef struct {
    uint32_t media_type;
    uint32_t tracks;
    uint32_t heads;
    uint32_t spt;
    uint32_t sector_bytes;
    uint32_t total_sectors;
    uint32_t kb;
} fmt_geometry_t;

/*
 * Standard floppy geometry table matching NT 5.1 MEDIA_TYPE entries referenced
 * in format.cxx (DetermineMediaType, main display switches) and parse.cxx (/T, /N).
 */
static const fmt_geometry_t g_geometry[] = {
    { FMT_MEDIA_F5_160_512,    40u, 1u,  8u,  512u,   320u,   160u },
    { FMT_MEDIA_F5_180_512,    40u, 1u,  9u,  512u,   360u,   180u },
    { FMT_MEDIA_F5_320_512,    40u, 2u,  8u,  512u,   640u,   320u },
    { FMT_MEDIA_F5_360_512,    40u, 2u,  9u,  512u,   720u,   360u },
    { FMT_MEDIA_F5_640_512,    80u, 2u,  8u,  512u,  1280u,   640u },
    { FMT_MEDIA_F3_640_512,    80u, 2u,  8u,  512u,  1280u,   640u },
    { FMT_MEDIA_F3_720_512,    80u, 2u,  9u,  512u,  1440u,   720u },
    { FMT_MEDIA_F5_720_512,    80u, 2u,  9u,  512u,  1440u,   720u },
    { FMT_MEDIA_F5_1PT2_512,   80u, 2u, 15u,  512u,  2400u,  1200u },
    { FMT_MEDIA_F3_1PT2_512,   80u, 2u, 15u,  512u,  2400u,  1200u },
    { FMT_MEDIA_F5_1PT23_1024, 77u, 2u,  8u, 1024u,  1232u,  1232u },
    { FMT_MEDIA_F3_1PT23_1024, 77u, 2u,  8u, 1024u,  1232u,  1232u },
    { FMT_MEDIA_F3_1PT44_512,  80u, 2u, 18u,  512u,  2880u,  1440u },
    { FMT_MEDIA_F3_2PT88_512,  80u, 2u, 36u,  512u,  5760u,  2880u },
    { FMT_MEDIA_F8_256_128,    77u, 1u, 26u,  128u,  2002u,   250u },
    { FMT_MEDIA_F3_20PT8_512, 263u, 2u, 81u,  512u, 42606u, 21303u }
};

#define FMT_GEO_COUNT (sizeof(g_geometry) / sizeof(g_geometry[0]))

static uint8_t g_cmd_buf[FMT_CMD_CAP];
static uint8_t g_drive_buf[FMT_DRIVE_CAP];
static uint8_t g_label_buf[FMT_LABEL_CAP];
static uint8_t g_fs_buf[FMT_FS_CAP];
static uint8_t g_lib_buf[FMT_LIB_CAP];

static uint32_t g_drive_len;
static uint32_t g_label_len;
static uint32_t g_fs_len;
static uint32_t g_lib_len;

static uint32_t g_quick;
static uint32_t g_compress;
static uint32_t g_force_mode;
static uint32_t g_force_dismount;
static uint32_t g_no_prompts;
static uint32_t g_yes;
static uint32_t g_label_speced;
static uint32_t g_help;
static uint32_t g_one;
static uint32_t g_four;
static uint32_t g_eight;
static uint32_t g_old_fs;
static uint32_t g_dummy_v;
static uint32_t g_dummy_u;

static uint32_t g_has_t;
static uint32_t g_has_n;
static uint32_t g_tracks;
static uint32_t g_spt;
static uint32_t g_cluster_size;
static uint32_t g_cluster_count_flags;
static uint32_t g_media_type;
static uint32_t g_fs_id;
static uint32_t g_lib_fs_id;
static uint32_t g_param_flags;
static uint32_t g_exit_code;
static uint32_t g_last_msg;
static uint32_t g_switch_count;
static uint32_t g_parse_calls;
static uint32_t g_plan_calls;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t to_upper(uint32_t c) {
    if (c >= (uint32_t)'a' && c <= (uint32_t)'z') {
        return c - 32u;
    }
    return c;
}

static uint32_t is_space(uint32_t c) {
    return (c == (uint32_t)' ' || c == (uint32_t)'\t' ||
            c == (uint32_t)'\r' || c == (uint32_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint32_t c) {
    return (c >= (uint32_t)'0' && c <= (uint32_t)'9') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen, const char *b) {
    uint32_t i = 0u;
    while (i < alen && b[i] != '\0') {
        if (to_upper((uint32_t)a[i]) != to_upper((uint32_t)(uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen && b[i] == '\0') ? 1u : 0u;
}

static uint32_t starts_with_ci(const uint8_t *a, uint32_t alen, const char *prefix) {
    uint32_t i = 0u;
    while (prefix[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (to_upper((uint32_t)a[i]) != to_upper((uint32_t)(uint8_t)prefix[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t cap, const char *src) {
    uint32_t i = 0u;
    while (src[i] != '\0' && (i + 1u) < cap) {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    if (cap > 0u) {
        dst[i] = 0u;
    }
    return i;
}

static uint32_t parse_u32_decimal(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t d;
        if (!is_digit((uint32_t)s[i])) {
            return 0u;
        }
        d = (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out = val;
    return 1u;
}

static void reset_state_keep_cmd(void) {
    zero_bytes(g_drive_buf, FMT_DRIVE_CAP);
    zero_bytes(g_label_buf, FMT_LABEL_CAP);
    zero_bytes(g_fs_buf, FMT_FS_CAP);
    zero_bytes(g_lib_buf, FMT_LIB_CAP);

    g_drive_len = 0u;
    g_label_len = 0u;
    g_fs_len = 0u;
    g_lib_len = 0u;

    g_quick = 0u;
    g_compress = 0u;
    g_force_mode = 0u;
    g_force_dismount = 0u;
    g_no_prompts = 0u;
    g_yes = 0u;
    g_label_speced = 0u;
    g_help = 0u;
    g_one = 0u;
    g_four = 0u;
    g_eight = 0u;
    g_old_fs = 1u;
    g_dummy_v = 0u;
    g_dummy_u = 0u;

    g_has_t = 0u;
    g_has_n = 0u;
    g_tracks = 0u;
    g_spt = 0u;
    g_cluster_size = 0u;
    g_cluster_count_flags = 0u;
    g_media_type = FMT_MEDIA_UNKNOWN;
    g_fs_id = FMT_FS_NONE;
    g_lib_fs_id = FMT_FS_NONE;
    g_param_flags = 0u;
    g_exit_code = FMT_EXIT_OK;
    g_last_msg = FMT_MSG_NONE;
    g_switch_count = 0u;
}

WASM_EXPORT void fmt_reset(void) {
    zero_bytes(g_cmd_buf, FMT_CMD_CAP);
    reset_state_keep_cmd();
    g_parse_calls = 0u;
    g_plan_calls = 0u;
}

WASM_EXPORT uint32_t fmt_get_version(void) {
    return (FORMAT_PARAM_MAJOR << 16) | FORMAT_PARAM_MINOR;
}

WASM_EXPORT uint32_t fmt_get_cmdline_buf(void) {
    return (uint32_t)(uintptr_t)&g_cmd_buf[0];
}

WASM_EXPORT uint32_t fmt_get_drive_buf(void) {
    return (uint32_t)(uintptr_t)&g_drive_buf[0];
}

WASM_EXPORT uint32_t fmt_get_label_buf(void) {
    return (uint32_t)(uintptr_t)&g_label_buf[0];
}

WASM_EXPORT uint32_t fmt_get_fs_buf(void) {
    return (uint32_t)(uintptr_t)&g_fs_buf[0];
}

WASM_EXPORT uint32_t fmt_get_lib_buf(void) {
    return (uint32_t)(uintptr_t)&g_lib_buf[0];
}

/* Classify filesystem name in g_fs_buf (case-insensitive) */
WASM_EXPORT uint32_t fmt_classify_fs(uint32_t len) {
    if (len > FMT_FS_CAP - 1u) {
        len = FMT_FS_CAP - 1u;
    }
    if (len == 0u) {
        return FMT_FS_NONE;
    }
    if (str_eq_ci(g_fs_buf, len, "RAW")) {
        return FMT_FS_RAW;
    }
    if (str_eq_ci(g_fs_buf, len, "FAT")) {
        return FMT_FS_FAT;
    }
    if (str_eq_ci(g_fs_buf, len, "FAT12")) {
        return FMT_FS_FAT12;
    }
    if (str_eq_ci(g_fs_buf, len, "FAT16")) {
        return FMT_FS_FAT16;
    }
    if (str_eq_ci(g_fs_buf, len, "FAT32")) {
        return FMT_FS_FAT32;
    }
    if (str_eq_ci(g_fs_buf, len, "NTFS")) {
        return FMT_FS_NTFS;
    }
    if (str_eq_ci(g_fs_buf, len, "HPFS")) {
        return FMT_FS_HPFS;
    }
    return FMT_FS_OTHER;
}

/*
 * Check whether cluster_size is one of the /A: values accepted by parse.cxx:
 * 512, 1024, 2048, 4096, 8192, 16K, 32K, 64K, 128K, 256K.
 */
WASM_EXPORT uint32_t fmt_is_valid_cluster_size(uint32_t size) {
    switch (size) {
        case 512u:
        case 1024u:
        case 2048u:
        case 4096u:
        case 8192u:
        case 16384u:
        case 32768u:
        case 65536u:
        case 131072u:
        case 262144u:
            return 1u;
        default:
            return 0u;
    }
}

/*
 * Default NT 5.1 cluster sizes in bytes by filesystem and volume size in MiB.
 * Pass 0 for volume_mb to query the base default for that filesystem.
 */
WASM_EXPORT uint32_t fmt_default_cluster_size(uint32_t fs_id, uint32_t volume_mb) {
    if (fs_id == FMT_FS_FAT12) {
        if (volume_mb <= 1u) {
            return 512u;
        }
        if (volume_mb <= 4u) {
            return 1024u;
        }
        if (volume_mb <= 8u) {
            return 2048u;
        }
        return 4096u;
    }
    if (fs_id == FMT_FS_FAT16 || fs_id == FMT_FS_FAT) {
        if (volume_mb <= 16u) {
            return 2048u;
        }
        if (volume_mb <= 128u) {
            return 2048u;
        }
        if (volume_mb <= 256u) {
            return 4096u;
        }
        if (volume_mb <= 512u) {
            return 8192u;
        }
        if (volume_mb <= 1024u) {
            return 16384u;
        }
        if (volume_mb <= 2048u) {
            return 32768u;
        }
        return 65536u;
    }
    if (fs_id == FMT_FS_FAT32) {
        if (volume_mb <= 260u) {
            return 512u;
        }
        if (volume_mb <= 8192u) {
            return 4096u;
        }
        if (volume_mb <= 16384u) {
            return 8192u;
        }
        if (volume_mb <= 32768u) {
            return 16384u;
        }
        return 32768u;
    }
    if (fs_id == FMT_FS_NTFS) {
        if (volume_mb <= 512u) {
            return 512u;
        }
        if (volume_mb <= 1024u) {
            return 1024u;
        }
        if (volume_mb <= 2048u) {
            return 2048u;
        }
        return 4096u;
    }
    return 0u;
}

/*
 * Validate cluster size against NT 5.1 filesystem limits.
 * Returns 0 if valid, or a FMT_MSG_* code on failure.
 */
WASM_EXPORT uint32_t fmt_validate_cluster_size(uint32_t fs_id, uint32_t cluster_size, uint32_t volume_mb) {
    if (cluster_size != 0u && !fmt_is_valid_cluster_size(cluster_size)) {
        return FMT_MSG_INVALID_CLUSTER_SIZE;
    }

    if (fs_id == FMT_FS_FAT12) {
        if (volume_mb > 32u) {
            return FMT_MSG_VOLUME_TOO_LARGE_FOR_FS;
        }
        if (cluster_size > 4096u) {
            return FMT_MSG_CLUSTER_SIZE_OUT_OF_RANGE;
        }
        return 0u;
    }

    if (fs_id == FMT_FS_FAT16 || fs_id == FMT_FS_FAT) {
        if (volume_mb > 4096u) {
            return FMT_MSG_VOLUME_TOO_LARGE_FOR_FS;
        }
        if (cluster_size > 65536u) {
            return FMT_MSG_CLUSTER_SIZE_OUT_OF_RANGE;
        }
        return 0u;
    }

    if (fs_id == FMT_FS_FAT32) {
        if (volume_mb != 0u && volume_mb < 32u) {
            return FMT_MSG_VOLUME_TOO_SMALL_FOR_FS;
        }
        if (cluster_size > 65536u) {
            return FMT_MSG_CLUSTER_SIZE_OUT_OF_RANGE;
        }
        return 0u;
    }

    if (fs_id == FMT_FS_NTFS) {
        if (cluster_size > 65536u) {
            return FMT_MSG_CLUSTER_SIZE_OUT_OF_RANGE;
        }
        return 0u;
    }

    if (fs_id == FMT_FS_HPFS) {
        return FMT_MSG_HPFS_NO_FORMAT;
    }

    return FMT_MSG_FS_NOT_SUPPORTED;
}

/*
 * Direct port of DetermineMediaType() from format.cxx.
 * req_mask uses FMT_REQ_* bits.
 * Returns MEDIA_TYPE (0 if none set) or 0xFFFFFFFFu when > 1 flag is set.
 */
WASM_EXPORT uint32_t fmt_determine_media_type(uint32_t req_mask) {
    uint32_t media = FMT_MEDIA_UNKNOWN;
    uint32_t sum = 0u;

    if ((req_mask & FMT_REQ_160) != 0u)   { media = FMT_MEDIA_F5_160_512;    sum++; }
    if ((req_mask & FMT_REQ_180) != 0u)   { media = FMT_MEDIA_F5_180_512;    sum++; }
    if ((req_mask & FMT_REQ_256) != 0u)   { media = FMT_MEDIA_F8_256_128;    sum++; }
    if ((req_mask & FMT_REQ_320) != 0u)   { media = FMT_MEDIA_F5_320_512;    sum++; }
    if ((req_mask & FMT_REQ_360) != 0u)   { media = FMT_MEDIA_F5_360_512;    sum++; }
    if ((req_mask & FMT_REQ_640) != 0u)   { media = FMT_MEDIA_F5_640_512;    sum++; }
    if ((req_mask & FMT_REQ_720) != 0u)   { media = FMT_MEDIA_F3_720_512;    sum++; }
    if ((req_mask & FMT_REQ_1200) != 0u)  { media = FMT_MEDIA_F5_1PT2_512;   sum++; }
    if ((req_mask & FMT_REQ_1232) != 0u)  { media = FMT_MEDIA_F5_1PT23_1024; sum++; }
    if ((req_mask & FMT_REQ_1440) != 0u)  { media = FMT_MEDIA_F3_1PT44_512;  sum++; }
    if ((req_mask & FMT_REQ_2880) != 0u)  { media = FMT_MEDIA_F3_2PT88_512;  sum++; }
    if ((req_mask & FMT_REQ_20800) != 0u) { media = FMT_MEDIA_F3_20PT8_512;  sum++; }

    if (sum > 1u) {
        return 0xFFFFFFFFu;
    }
    if (sum == 0u) {
        return FMT_MEDIA_UNKNOWN;
    }
    return media;
}

/*
 * Direct port of /T: and /N: resolution from parse.cxx.
 * Returns FMT_REQ_* bitmask, or 0xFFFFFFFFu if incompatible.
 */
WASM_EXPORT uint32_t fmt_resolve_tn(uint32_t tracks, uint32_t spt) {
    if (spt == 8u) {
        if (tracks == 40u) {
            return FMT_REQ_320;
        }
        if (tracks == 77u) {
            return FMT_REQ_1232;
        }
        if (tracks == 80u) {
            return FMT_REQ_640;
        }
        return 0xFFFFFFFFu;
    }
    if (spt == 9u) {
        if (tracks == 40u) {
            return FMT_REQ_360;
        }
        if (tracks == 80u) {
            return FMT_REQ_720;
        }
        return 0xFFFFFFFFu;
    }
    if (spt == 15u && tracks == 80u) {
        return FMT_REQ_1200;
    }
    if (spt == 18u && tracks == 80u) {
        return FMT_REQ_1440;
    }
    if (spt == 36u && tracks == 80u) {
        return FMT_REQ_2880;
    }
    if (spt == 26u && tracks == 77u) {
        return FMT_REQ_256;
    }
    return 0xFFFFFFFFu;
}

/*
 * Direct port of /1, /4, /8 resolution from parse.cxx.
 * Returns FMT_REQ_* bitmask (0 if none), or 0xFFFFFFFFu if incompatible.
 */
WASM_EXPORT uint32_t fmt_resolve_148(uint32_t has_1, uint32_t has_4, uint32_t has_8) {
    uint32_t o = (has_1 != 0u) ? 1u : 0u;
    uint32_t f = (has_4 != 0u) ? 1u : 0u;
    uint32_t e = (has_8 != 0u) ? 1u : 0u;

    if (o && f && !e) {
        return FMT_REQ_180;
    }
    if (o && !f && e) {
        return FMT_REQ_160;
    }
    if (!o && f && !e) {
        return FMT_REQ_360;
    }
    if (!o && !f && e) {
        return FMT_REQ_320;
    }
    if (!o && !f && !e) {
        return 0u;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t fmt_lookup_geometry(uint32_t media_type, uint32_t field) {
    uint32_t i;
    for (i = 0u; i < (uint32_t)FMT_GEO_COUNT; i++) {
        if (g_geometry[i].media_type == media_type) {
            switch (field) {
                case FMT_GEO_TRACKS:        return g_geometry[i].tracks;
                case FMT_GEO_HEADS:         return g_geometry[i].heads;
                case FMT_GEO_SPT:           return g_geometry[i].spt;
                case FMT_GEO_SECTOR_BYTES:  return g_geometry[i].sector_bytes;
                case FMT_GEO_TOTAL_SECTORS: return g_geometry[i].total_sectors;
                case FMT_GEO_KB:            return g_geometry[i].kb;
                default:                    return 0u;
            }
        }
    }
    return 0u;
}

static uint32_t parse_f_switch(const uint8_t *val, uint32_t vlen) {
    if (str_eq_ci(val, vlen, "160") || str_eq_ci(val, vlen, "160K") || str_eq_ci(val, vlen, "160KB")) {
        return FMT_REQ_160;
    }
    if (str_eq_ci(val, vlen, "180") || str_eq_ci(val, vlen, "180K") || str_eq_ci(val, vlen, "180KB")) {
        return FMT_REQ_180;
    }
    if (str_eq_ci(val, vlen, "256") || str_eq_ci(val, vlen, "256K") || str_eq_ci(val, vlen, "256KB")) {
        return FMT_REQ_256;
    }
    if (str_eq_ci(val, vlen, "320") || str_eq_ci(val, vlen, "320K") || str_eq_ci(val, vlen, "320KB")) {
        return FMT_REQ_320;
    }
    if (str_eq_ci(val, vlen, "360") || str_eq_ci(val, vlen, "360K") || str_eq_ci(val, vlen, "360KB")) {
        return FMT_REQ_360;
    }
    if (str_eq_ci(val, vlen, "640") || str_eq_ci(val, vlen, "640K") || str_eq_ci(val, vlen, "640KB")) {
        return FMT_REQ_640;
    }
    if (str_eq_ci(val, vlen, "720") || str_eq_ci(val, vlen, "720K") || str_eq_ci(val, vlen, "720KB")) {
        return FMT_REQ_720;
    }
    if (str_eq_ci(val, vlen, "1200") || str_eq_ci(val, vlen, "1200K") || str_eq_ci(val, vlen, "1200KB") ||
        str_eq_ci(val, vlen, "1.2") || str_eq_ci(val, vlen, "1.2M") || str_eq_ci(val, vlen, "1.2MB")) {
        return FMT_REQ_1200;
    }
    if (str_eq_ci(val, vlen, "1232") || str_eq_ci(val, vlen, "1232K") || str_eq_ci(val, vlen, "1232KB") ||
        str_eq_ci(val, vlen, "1.23") || str_eq_ci(val, vlen, "1.23M") || str_eq_ci(val, vlen, "1.23MB") ||
        str_eq_ci(val, vlen, "1250") || str_eq_ci(val, vlen, "1250K") || str_eq_ci(val, vlen, "1250KB") ||
        str_eq_ci(val, vlen, "1.25") || str_eq_ci(val, vlen, "1.25M") || str_eq_ci(val, vlen, "1.25MB") ||
        str_eq_ci(val, vlen, "1") || str_eq_ci(val, vlen, "1M") || str_eq_ci(val, vlen, "1MB")) {
        return FMT_REQ_1232;
    }
    if (str_eq_ci(val, vlen, "1440") || str_eq_ci(val, vlen, "1440K") || str_eq_ci(val, vlen, "1440KB") ||
        str_eq_ci(val, vlen, "1.44") || str_eq_ci(val, vlen, "1.44M") || str_eq_ci(val, vlen, "1.44MB")) {
        return FMT_REQ_1440;
    }
    if (str_eq_ci(val, vlen, "2880") || str_eq_ci(val, vlen, "2880K") || str_eq_ci(val, vlen, "2880KB") ||
        str_eq_ci(val, vlen, "2.88") || str_eq_ci(val, vlen, "2.88M") || str_eq_ci(val, vlen, "2.88MB")) {
        return FMT_REQ_2880;
    }
    if (str_eq_ci(val, vlen, "20.8") || str_eq_ci(val, vlen, "20.8M") || str_eq_ci(val, vlen, "20.8MB")) {
        return FMT_REQ_20800;
    }
    return 0u;
}

static uint32_t parse_a_switch(const uint8_t *val, uint32_t vlen) {
    if (str_eq_ci(val, vlen, "512"))  { return 512u; }
    if (str_eq_ci(val, vlen, "1024")) { return 1024u; }
    if (str_eq_ci(val, vlen, "2048")) { return 2048u; }
    if (str_eq_ci(val, vlen, "4096")) { return 4096u; }
    if (str_eq_ci(val, vlen, "8192")) { return 8192u; }
    if (str_eq_ci(val, vlen, "16K"))  { return 16384u; }
    if (str_eq_ci(val, vlen, "32K"))  { return 32768u; }
    if (str_eq_ci(val, vlen, "64K"))  { return 65536u; }
    if (str_eq_ci(val, vlen, "128K")) { return 131072u; }
    if (str_eq_ci(val, vlen, "256K")) { return 262144u; }
    return 0u;
}

/*
 * Check simple drive spec accepted by format.com (for example "C:", "a:").
 * Uppercases drive letter into g_drive_buf.
 */
static uint32_t is_valid_drive_spec(const uint8_t *tok, uint32_t tlen) {
    if (tlen == 2u) {
        uint32_t c0 = to_upper((uint32_t)tok[0]);
        if (c0 >= (uint32_t)'A' && c0 <= (uint32_t)'Z' && tok[1] == (uint8_t)':') {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Parse command line stored in g_cmd_buf[0..len-1].
 * Mirrors ParseArguments() in base/fs/utils/format/parse.cxx.
 * Does not require a leading program name; skips the first token only if it
 * looks like "format" or "format.com".
 * Returns exit code (0 = valid, 1 or 4 = error). Help sets exit_code=0 and help=1.
 */
WASM_EXPORT uint32_t fmt_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t req_mask = 0u;
    uint32_t first_tok = 1u;
    uint32_t label_value_set = 0u;
    uint32_t null_label_set = 0u;

    if (len > FMT_CMD_CAP - 1u) {
        len = FMT_CMD_CAP - 1u;
    }

    reset_state_keep_cmd();
    g_parse_calls++;

    while (pos < len) {
        uint32_t start;
        uint32_t tlen;
        const uint8_t *tok;

        while (pos < len && is_space((uint32_t)g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        start = pos;
        {
            uint32_t in_quote = 0u;
            while (pos < len) {
                uint8_t ch = g_cmd_buf[pos];
                if (ch == (uint8_t)'"') {
                    in_quote = (in_quote == 0u) ? 1u : 0u;
                } else if (in_quote == 0u && is_space((uint32_t)ch)) {
                    break;
                }
                pos++;
            }
        }
        tlen = pos - start;
        tok = &g_cmd_buf[start];

        if (first_tok != 0u) {
            first_tok = 0u;
            if (str_eq_ci(tok, tlen, "format") || str_eq_ci(tok, tlen, "format.com")) {
                continue;
            }
        }

        if (tlen >= 2u && tok[0] == (uint8_t)'/') {
            g_switch_count++;

            if (str_eq_ci(tok, tlen, "/?")) {
                g_help = 1u;
                g_last_msg = FMT_MSG_FORMAT_INFO;
                g_exit_code = FMT_EXIT_OK;
                return FMT_EXIT_OK;
            }
            if (str_eq_ci(tok, tlen, "/Q")) {
                g_quick = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/C")) {
                g_compress = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/X")) {
                g_force_dismount = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/FORCE")) {
                g_force_mode = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/BACKUP")) {
                g_no_prompts = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/Y")) {
                g_yes = 1u;
                g_no_prompts = 1u;
                g_force_mode = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/U")) {
                g_dummy_u = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/V")) {
                g_dummy_v = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/V:\"\"")) {
                null_label_set = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/1")) {
                g_one = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/4")) {
                g_four = 1u;
                continue;
            }
            if (str_eq_ci(tok, tlen, "/8")) {
                g_eight = 1u;
                continue;
            }

            if (starts_with_ci(tok, tlen, "/FS:")) {
                const uint8_t *val = tok + 4u;
                uint32_t vlen = tlen - 4u;
                uint32_t i;
                if (vlen == 0u) {
                    g_last_msg = FMT_MSG_INVALID_PARAMETER;
                    g_exit_code = FMT_EXIT_FATAL;
                    return FMT_EXIT_FATAL;
                }
                if (vlen > FMT_FS_CAP - 1u) {
                    vlen = FMT_FS_CAP - 1u;
                }
                for (i = 0u; i < vlen; i++) {
                    g_fs_buf[i] = (uint8_t)to_upper((uint32_t)val[i]);
                }
                g_fs_buf[vlen] = 0u;
                g_fs_len = vlen;
                g_fs_id = fmt_classify_fs(vlen);
                continue;
            }

            if (starts_with_ci(tok, tlen, "/V:")) {
                const uint8_t *val = tok + 3u;
                uint32_t vlen = tlen - 3u;
                uint32_t i;
                uint32_t out = 0u;
                if (vlen == 2u && val[0] == (uint8_t)'"' && val[1] == (uint8_t)'"') {
                    null_label_set = 1u;
                    continue;
                }
                if (vlen >= 2u && val[0] == (uint8_t)'"' && val[vlen - 1u] == (uint8_t)'"') {
                    val++;
                    vlen -= 2u;
                }
                for (i = 0u; i < vlen && out < (FMT_LABEL_CAP - 1u); i++) {
                    g_label_buf[out++] = val[i];
                }
                g_label_buf[out] = 0u;
                g_label_len = out;
                label_value_set = 1u;
                continue;
            }

            if (starts_with_ci(tok, tlen, "/A:")) {
                uint32_t cs = parse_a_switch(tok + 3u, tlen - 3u);
                if (cs == 0u) {
                    g_last_msg = FMT_MSG_INVALID_PARAMETER;
                    g_exit_code = FMT_EXIT_FATAL;
                    return FMT_EXIT_FATAL;
                }
                g_cluster_size = cs;
                g_cluster_count_flags++;
                continue;
            }

            if (starts_with_ci(tok, tlen, "/F:")) {
                uint32_t bit = parse_f_switch(tok + 3u, tlen - 3u);
                if (bit == 0u) {
                    g_last_msg = FMT_MSG_INVALID_PARAMETER;
                    g_exit_code = FMT_EXIT_FATAL;
                    return FMT_EXIT_FATAL;
                }
                req_mask |= bit;
                continue;
            }

            if (starts_with_ci(tok, tlen, "/T:")) {
                uint32_t val = 0u;
                if (!parse_u32_decimal(tok + 3u, tlen - 3u, &val)) {
                    g_last_msg = FMT_MSG_INVALID_PARAMETER;
                    g_exit_code = FMT_EXIT_FATAL;
                    return FMT_EXIT_FATAL;
                }
                g_has_t = 1u;
                g_tracks = val;
                continue;
            }

            if (starts_with_ci(tok, tlen, "/N:")) {
                uint32_t val = 0u;
                if (!parse_u32_decimal(tok + 3u, tlen - 3u, &val)) {
                    g_last_msg = FMT_MSG_INVALID_PARAMETER;
                    g_exit_code = FMT_EXIT_FATAL;
                    return FMT_EXIT_FATAL;
                }
                g_has_n = 1u;
                g_spt = val;
                continue;
            }

            g_last_msg = FMT_MSG_INVALID_PARAMETER;
            g_exit_code = FMT_EXIT_FATAL;
            return FMT_EXIT_FATAL;
        }

        if (g_drive_len == 0u) {
            uint32_t i;
            if (!is_valid_drive_spec(tok, tlen)) {
                g_last_msg = FMT_MSG_FMT_INVALID_DRIVE_SPEC;
                g_exit_code = FMT_EXIT_FAIL;
                return FMT_EXIT_FAIL;
            }
            for (i = 0u; i < tlen; i++) {
                g_drive_buf[i] = (uint8_t)to_upper((uint32_t)tok[i]);
            }
            g_drive_buf[tlen] = 0u;
            g_drive_len = tlen;
        } else {
            g_last_msg = FMT_MSG_INVALID_PARAMETER;
            g_exit_code = FMT_EXIT_FATAL;
            return FMT_EXIT_FATAL;
        }
    }

    if (g_drive_len == 0u) {
        g_last_msg = FMT_MSG_REQUIRED_PARAMETER;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if (label_value_set != 0u && null_label_set != 0u) {
        g_last_msg = FMT_MSG_INVALID_PARAMETER;
        g_exit_code = FMT_EXIT_FATAL;
        return FMT_EXIT_FATAL;
    }

    g_label_speced = (label_value_set != 0u || null_label_set != 0u) ? 1u : 0u;

    if (label_value_set != 0u && g_eight != 0u) {
        g_last_msg = FMT_MSG_NO_LABEL_WITH_8;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if (g_cluster_count_flags > 1u) {
        g_last_msg = FMT_MSG_INCOMPATIBLE_PARAMETERS;
        g_exit_code = FMT_EXIT_FATAL;
        return FMT_EXIT_FATAL;
    }

    {
        uint32_t m148 = fmt_resolve_148(g_one, g_four, g_eight);
        if (m148 == 0xFFFFFFFFu) {
            g_last_msg = FMT_MSG_INCOMPATIBLE_PARAMETERS;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        req_mask |= m148;
    }

    if (g_has_t != 0u && g_has_n != 0u) {
        uint32_t mtn = fmt_resolve_tn(g_tracks, g_spt);
        if (mtn == 0xFFFFFFFFu) {
            g_last_msg = FMT_MSG_INCOMPATIBLE_PARAMETERS;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        req_mask |= mtn;
    } else if (g_has_t != 0u || g_has_n != 0u) {
        g_last_msg = FMT_MSG_NEED_BOTH_T_AND_N;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    {
        uint32_t mt = fmt_determine_media_type(req_mask);
        if (mt == 0xFFFFFFFFu) {
            g_last_msg = FMT_MSG_INCOMPATIBLE_PARAMETERS;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        g_media_type = mt;
    }

    if (g_force_mode != 0u) {
        g_force_dismount = 1u;
        if (g_label_speced == 0u) {
            g_label_buf[0] = 0u;
            g_label_len = 0u;
            g_label_speced = 1u;
        }
    }

    g_exit_code = FMT_EXIT_OK;
    g_last_msg = FMT_MSG_NONE;
    return FMT_EXIT_OK;
}

/*
 * Run format.cxx main() policy validation on parsed arguments plus host drive info.
 * Builds g_lib_buf ("UFAT", "UNTFS", etc.) and FORMATEX_FN_PARAM.Flags.
 * Returns exit code (0 = ready to call FormatEx, 1 = error).
 */
WASM_EXPORT uint32_t fmt_validate_plan(
    uint32_t drive_type,
    uint32_t current_fs,
    uint32_t is_floppy,
    uint32_t is_sony_ms,
    uint32_t ntfs_not_supported
) {
    uint32_t eff_fs;
    uint32_t lib_fs;

    g_plan_calls++;
    g_lib_buf[0] = 0u;
    g_lib_len = 0u;
    g_old_fs = 1u;
    g_param_flags = 0u;

    if (g_fs_id == FMT_FS_HPFS) {
        g_last_msg = FMT_MSG_HPFS_NO_FORMAT;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if (drive_type == FMT_DRIVE_UNKNOWN) {
        g_last_msg = FMT_MSG_NONEXISTENT_DRIVE;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }
    if (drive_type == FMT_DRIVE_REMOTE) {
        g_last_msg = FMT_MSG_FORMAT_NO_NETWORK;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }
    if (drive_type == FMT_DRIVE_RAMDISK) {
        g_last_msg = FMT_MSG_FORMAT_NO_RAMDISK;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if (drive_type == FMT_DRIVE_FIXED && g_media_type != FMT_MEDIA_UNKNOWN) {
        g_last_msg = FMT_MSG_INCOMPATIBLE_PARAMS_FOR_FIXED;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    eff_fs = (g_fs_id != FMT_FS_NONE) ? g_fs_id : current_fs;

    if (drive_type == FMT_DRIVE_CDROM && eff_fs == FMT_FS_NTFS) {
        g_last_msg = FMT_MSG_FMT_NO_NTFS_ALLOWED;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if ((is_sony_ms != 0u || ntfs_not_supported != 0u) && eff_fs == FMT_FS_NTFS) {
        g_last_msg = (is_sony_ms != 0u) ? FMT_MSG_FMT_NO_NTFS_ALLOWED : FMT_MSG_FMT_NTFS_NOT_SUPPORTED;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    if (is_sony_ms != 0u) {
        if (g_media_type == FMT_MEDIA_F3_1PT44_512) {
            g_last_msg = FMT_MSG_FMT_INVALID_SLASH_F_OPTION;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        if (eff_fs == FMT_FS_FAT32) {
            g_last_msg = FMT_MSG_FMT_NO_FAT32_ALLOWED;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        if (is_floppy != 0u) {
            g_last_msg = FMT_MSG_SONY_MEM_STICK_FLOPPY;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
    }

    if (g_compress != 0u) {
        if (eff_fs != FMT_FS_NTFS) {
            g_last_msg = FMT_MSG_COMPRESSION_NOT_AVAILABLE;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
        if (g_cluster_size > 4096u) {
            g_last_msg = FMT_MSG_CANNOT_COMPRESS_HUGE_CLUSTERS;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
    }

    lib_fs = eff_fs;

    if (lib_fs == FMT_FS_NTFS) {
        g_old_fs = 0u;
    }

    if (current_fs == eff_fs && current_fs == FMT_FS_RAW) {
        if (is_floppy != 0u) {
            lib_fs = FMT_FS_FAT;
        } else {
            g_last_msg = FMT_MSG_FORMAT_PLEASE_USE_FS_SWITCH;
            g_exit_code = FMT_EXIT_FAIL;
            return FMT_EXIT_FAIL;
        }
    }

    if (lib_fs == FMT_FS_FAT32) {
        lib_fs = FMT_FS_FAT;
        g_old_fs = 0u;
    } else if (lib_fs == FMT_FS_FAT12 || lib_fs == FMT_FS_FAT16) {
        lib_fs = FMT_FS_FAT;
    }

    g_lib_fs_id = lib_fs;
    if (lib_fs == FMT_FS_FAT) {
        g_lib_len = copy_cstr(g_lib_buf, FMT_LIB_CAP, "UFAT");
    } else if (lib_fs == FMT_FS_NTFS) {
        g_lib_len = copy_cstr(g_lib_buf, FMT_LIB_CAP, "UNTFS");
    } else {
        g_last_msg = FMT_MSG_FS_NOT_SUPPORTED;
        g_exit_code = FMT_EXIT_FAIL;
        return FMT_EXIT_FAIL;
    }

    g_param_flags =
        ((g_quick != 0u) ? FORMAT_QUICK : 0u) |
        ((g_old_fs != 0u) ? FORMAT_BACKWARD_COMPATIBLE : 0u) |
        ((g_force_dismount != 0u) ? FORMAT_FORCE : 0u) |
        ((g_force_mode != 0u) ? FORMAT_YES : 0u);

    g_exit_code = FMT_EXIT_OK;
    g_last_msg = FMT_MSG_NONE;
    return FMT_EXIT_OK;
}

WASM_EXPORT uint32_t fmt_get_flag(uint32_t which) {
    switch (which) {
        case FMT_FLAG_QUICK:          return g_quick;
        case FMT_FLAG_COMPRESS:       return g_compress;
        case FMT_FLAG_FORCE_MODE:     return g_force_mode;
        case FMT_FLAG_FORCE_DISMOUNT: return g_force_dismount;
        case FMT_FLAG_NO_PROMPTS:     return g_no_prompts;
        case FMT_FLAG_YES:            return g_yes;
        case FMT_FLAG_LABEL_SPECED:   return g_label_speced;
        case FMT_FLAG_HELP:           return g_help;
        case FMT_FLAG_ONE:            return g_one;
        case FMT_FLAG_FOUR:           return g_four;
        case FMT_FLAG_EIGHT:          return g_eight;
        case FMT_FLAG_OLD_FS:         return g_old_fs;
        case FMT_FLAG_DUMMY_V:        return g_dummy_v;
        case FMT_FLAG_DUMMY_U:        return g_dummy_u;
        default:                      return 0u;
    }
}

WASM_EXPORT uint32_t fmt_get_stat(uint32_t which) {
    switch (which) {
        case FMT_STAT_EXIT_CODE:    return g_exit_code;
        case FMT_STAT_LAST_MSG:     return g_last_msg;
        case FMT_STAT_MEDIA_TYPE:   return g_media_type;
        case FMT_STAT_CLUSTER_SIZE: return g_cluster_size;
        case FMT_STAT_FS_ID:        return g_fs_id;
        case FMT_STAT_LIB_FS_ID:    return g_lib_fs_id;
        case FMT_STAT_PARAM_FLAGS:  return g_param_flags;
        case FMT_STAT_TRACKS:       return g_tracks;
        case FMT_STAT_SPT:          return g_spt;
        case FMT_STAT_DRIVE_LEN:    return g_drive_len;
        case FMT_STAT_LABEL_LEN:    return g_label_len;
        case FMT_STAT_FS_LEN:       return g_fs_len;
        case FMT_STAT_LIB_LEN:      return g_lib_len;
        case FMT_STAT_SWITCH_COUNT: return g_switch_count;
        case FMT_STAT_PARSE_CALLS:  return g_parse_calls;
        case FMT_STAT_PLAN_CALLS:   return g_plan_calls;
        default:                    return 0u;
    }
}

WASM_EXPORT uint32_t fmt_get_exit_code(void) {
    return g_exit_code;
}

WASM_EXPORT uint32_t fmt_get_last_msg(void) {
    return g_last_msg;
}

WASM_EXPORT uint32_t fmt_get_param_flags(void) {
    return g_param_flags;
}
