/*
 * Standalone freestanding C -> WASM port of NT 5.1 fmifs.dll
 * (File System Installable Utility Support) packet classification,
 * media type mapping/geometry lookup, filesystem DLL name resolution,
 * format/chkdsk parameter validation, and FMIFS_MESSAGE dispatch state.
 *
 * Source references (NT 5.1 XPSP1):
 *   termsrv/clcreator/fmifs.h
 *   base/fs/utils/fmifs/src/fmifs.def
 *   base/fs/utils/fmifs/src/fmifs.cxx
 *   base/fs/utils/fmifs/src/fmifsmsg.cxx
 *   base/fs/utils/fmifs/inc/fmifsmsg.hxx
 *   base/fs/utils/fmifs/src/format.cxx
 *   base/fs/utils/fmifs/src/chkdsk.cxx
 *   base/fs/utils/fmifs/src/chkmsg.cxx
 *   base/fs/utils/fmifs/src/extend.cxx
 *   public/ddk/inc/ntdddisk.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* FMIFS_PACKET_TYPE enum from termsrv/clcreator/fmifs.h */
#define FMIFS_PKT_PERCENT_COMPLETED        0u
#define FMIFS_PKT_FORMAT_REPORT            1u
#define FMIFS_PKT_INSERT_DISK              2u
#define FMIFS_PKT_INCOMPATIBLE_FS          3u
#define FMIFS_PKT_FORMATTING_DESTINATION   4u
#define FMIFS_PKT_INCOMPATIBLE_MEDIA       5u
#define FMIFS_PKT_ACCESS_DENIED            6u
#define FMIFS_PKT_MEDIA_WRITE_PROTECTED    7u
#define FMIFS_PKT_CANT_LOCK                8u
#define FMIFS_PKT_CANT_QUICK_FORMAT        9u
#define FMIFS_PKT_IO_ERROR                 10u
#define FMIFS_PKT_FINISHED                 11u
#define FMIFS_PKT_BAD_LABEL                12u
#define FMIFS_PKT_COUNT                    13u

/* Packet category returned by fmifs_classify_packet() */
#define FMIFS_CAT_UNKNOWN                  0u
#define FMIFS_CAT_PROGRESS                 1u
#define FMIFS_CAT_REPORT                   2u
#define FMIFS_CAT_PROMPT                   3u
#define FMIFS_CAT_ERROR                    4u
#define FMIFS_CAT_TERMINAL                 5u

/* DISK_TYPE_* constants from termsrv/clcreator/fmifs.h */
#define FMIFS_DISK_TYPE_GENERIC            0u
#define FMIFS_DISK_TYPE_SOURCE             1u
#define FMIFS_DISK_TYPE_TARGET             2u
#define FMIFS_DISK_TYPE_SOURCE_AND_TARGET  3u

/* FMIFS_MEDIA_TYPE enum from termsrv/clcreator/fmifs.h */
#define FMIFS_MEDIA_UNKNOWN                0u
#define FMIFS_MEDIA_F5_160_512             1u
#define FMIFS_MEDIA_F5_180_512             2u
#define FMIFS_MEDIA_F5_320_512             3u
#define FMIFS_MEDIA_F5_320_1024            4u
#define FMIFS_MEDIA_F5_360_512             5u
#define FMIFS_MEDIA_F3_720_512             6u
#define FMIFS_MEDIA_F5_1PT2_512            7u
#define FMIFS_MEDIA_F3_1PT44_512           8u
#define FMIFS_MEDIA_F3_2PT88_512           9u
#define FMIFS_MEDIA_F3_20PT8_512           10u
#define FMIFS_MEDIA_REMOVABLE              11u
#define FMIFS_MEDIA_FIXED                  12u
#define FMIFS_MEDIA_COUNT                  13u

/* MEDIA_TYPE enum values from public/ddk/inc/ntdddisk.h */
#define NT_MEDIA_UNKNOWN                   0u
#define NT_MEDIA_F5_1PT2_512               1u
#define NT_MEDIA_F3_1PT44_512              2u
#define NT_MEDIA_F3_2PT88_512              3u
#define NT_MEDIA_F3_20PT8_512              4u
#define NT_MEDIA_F3_720_512                5u
#define NT_MEDIA_F5_360_512                6u
#define NT_MEDIA_F5_320_512                7u
#define NT_MEDIA_F5_320_1024               8u
#define NT_MEDIA_F5_180_512                9u
#define NT_MEDIA_F5_160_512                10u
#define NT_MEDIA_REMOVABLE                 11u
#define NT_MEDIA_FIXED                     12u

/* Media attribute flags returned by fmifs_get_media_flags() */
#define FMIFS_MEDIA_FLAG_FLOPPY            0x00000001u
#define FMIFS_MEDIA_FLAG_REMOVABLE         0x00000002u
#define FMIFS_MEDIA_FLAG_FIXED             0x00000004u
#define FMIFS_MEDIA_FLAG_525_INCH          0x00000008u
#define FMIFS_MEDIA_FLAG_350_INCH          0x00000010u

/* Unit flags used in FMIFS_MESSAGE::_values_in_mb (fmifsmsg.cxx) */
#define FMIFS_TOTAL_DISK_SPACE_IN_MB       0x00000001u
#define FMIFS_BYTES_AVAILABLE_IN_MB        0x00000002u

/* ChkdskEx algorithm constants from base/fs/utils/fmifs/src/chkdsk.cxx */
#define IFMIFS_CHKDSK_ALGORITHM_SPECIFIED  0x00000800u
#define IFMIFS_CHKDSK_MAX_ALGORITHM_VALUE  50u

/* Format operation selector for fmifs_resolve_fs_dll() */
#define FMIFS_OP_FORMAT                    0u
#define FMIFS_OP_FORMATEX                  1u
#define FMIFS_OP_FORMATEX2                 2u
#define FMIFS_OP_CHKDSK                    3u
#define FMIFS_OP_CHKDSKEX                  4u
#define FMIFS_OP_EXTEND                    5u

/* Dispatch message ids mapped by FMIFS_MESSAGE::DisplayV (fmifsmsg.cxx) */
#define FMIFS_MSG_PERCENT_COMPLETE         1u
#define FMIFS_MSG_TOTAL_DISK_SPACE         2u
#define FMIFS_MSG_AVAILABLE_DISK_SPACE     3u
#define FMIFS_MSG_TOTAL_KILOBYTES          4u
#define FMIFS_MSG_AVAILABLE_KILOBYTES      5u
#define FMIFS_MSG_TOTAL_MEGABYTES          6u
#define FMIFS_MSG_AVAILABLE_MEGABYTES      7u
#define FMIFS_MSG_DCOPY_INSERT_SOURCE      8u
#define FMIFS_MSG_DCOPY_INSERT_TARGET      9u
#define FMIFS_MSG_DCOPY_INSERT_BOTH        10u
#define FMIFS_MSG_DCOPY_FORMATTING         11u
#define FMIFS_MSG_DCOPY_BAD_DEST           12u
#define FMIFS_MSG_DCOPY_NON_COMPAT         13u
#define FMIFS_MSG_DCOPY_READ_ERROR         14u
#define FMIFS_MSG_DCOPY_WRITE_ERROR        15u
#define FMIFS_MSG_CANT_LOCK_DRIVE          16u
#define FMIFS_MSG_DASD_ACCESS_DENIED       17u
#define FMIFS_MSG_CANT_QUICKFMT            18u
#define FMIFS_MSG_MEDIA_WRITE_PROTECTED    19u
#define FMIFS_MSG_INVALID_LABEL            20u
#define FMIFS_MSG_FINISHED                 21u

/* Static buffers to stay well under the 64 KiB wasm stack */
#define FMIFS_INPUT_CAP                    128u
#define FMIFS_OUTPUT_CAP                   128u

static uint8_t g_input_buf[FMIFS_INPUT_CAP];
static uint8_t g_output_buf[FMIFS_OUTPUT_CAP];
static uint32_t g_output_len;

/* FMIFS_MESSAGE state modeled after base/fs/utils/fmifs/inc/fmifsmsg.hxx */
static uint32_t g_kb_total;
static uint32_t g_kb_available;
static uint32_t g_values_in_mb;
static uint32_t g_percent_completed;
static uint32_t g_finished;
static uint32_t g_last_success;
static uint32_t g_last_packet_type;
static uint32_t g_last_packet_len;
static uint32_t g_last_insert_disk_type;
static uint32_t g_last_io_disk_type;
static uint32_t g_last_io_head;
static uint32_t g_last_io_track;
static uint32_t g_last_backward_compat;
static uint32_t g_attach_count;

/* Dispatch statistics */
static uint32_t g_stat_packets_total;
static uint32_t g_stat_progress_packets;
static uint32_t g_stat_report_packets;
static uint32_t g_stat_prompt_packets;
static uint32_t g_stat_error_packets;
static uint32_t g_stat_terminal_packets;
static uint32_t g_stat_fs_queries;
static uint32_t g_stat_dll_resolves;
static uint32_t g_stat_media_lookups;

/* fsFormatAvailable[] table from base/fs/utils/fmifs/src/format.cxx */
#define FMIFS_FS_AVAILABLE_COUNT           4u

struct fs_format_entry {
    const char *name;
    uint32_t name_len;
    uint32_t major_version;
    uint32_t minor_version;
    uint32_t latest;
};

static const struct fs_format_entry g_fs_available[FMIFS_FS_AVAILABLE_COUNT] = {
    { "FAT",   3u, 0u, 0u, 1u },
    { "FAT32", 5u, 0u, 0u, 1u },
    { "NTFS",  4u, 4u, 0u, 0u },
    { "NTFS",  4u, 5u, 0u, 1u }
};

struct media_geometry_entry {
    uint32_t nt_media_type;
    uint32_t bytes_per_sector;
    uint32_t capacity_kb;
    uint32_t flags;
};

/* Geometry table matching comments in fmifs.h and ntdddisk.h */
static const struct media_geometry_entry g_media_table[FMIFS_MEDIA_COUNT] = {
    /* FmMediaUnknown      */ { NT_MEDIA_UNKNOWN,      0u,     0u,     0u },
    /* FmMediaF5_160_512   */ { NT_MEDIA_F5_160_512,   512u,   160u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF5_180_512   */ { NT_MEDIA_F5_180_512,   512u,   180u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF5_320_512   */ { NT_MEDIA_F5_320_512,   512u,   320u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF5_320_1024  */ { NT_MEDIA_F5_320_1024,  1024u,  320u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF5_360_512   */ { NT_MEDIA_F5_360_512,   512u,   360u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF3_720_512   */ { NT_MEDIA_F3_720_512,   512u,   720u,   FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_350_INCH },
    /* FmMediaF5_1Pt2_512  */ { NT_MEDIA_F5_1PT2_512,  512u,   1200u,  FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_525_INCH },
    /* FmMediaF3_1Pt44_512 */ { NT_MEDIA_F3_1PT44_512, 512u,   1440u,  FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_350_INCH },
    /* FmMediaF3_2Pt88_512 */ { NT_MEDIA_F3_2PT88_512, 512u,   2880u,  FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_350_INCH },
    /* FmMediaF3_20Pt8_512 */ { NT_MEDIA_F3_20PT8_512, 512u,   21299u, FMIFS_MEDIA_FLAG_FLOPPY | FMIFS_MEDIA_FLAG_REMOVABLE | FMIFS_MEDIA_FLAG_350_INCH },
    /* FmMediaRemovable    */ { NT_MEDIA_REMOVABLE,    512u,   0u,     FMIFS_MEDIA_FLAG_REMOVABLE },
    /* FmMediaFixed        */ { NT_MEDIA_FIXED,        512u,   0u,     FMIFS_MEDIA_FLAG_FIXED }
};

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t ch) {
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        return (uint8_t)(ch - 32u);
    }
    return ch;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t a_len, const char *lit, uint32_t lit_len) {
    uint32_t i;
    if (a_len != lit_len) {
        return 0u;
    }
    for (i = 0u; i < lit_len; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void set_output_cstr(const char *lit, uint32_t len) {
    uint32_t n = len;
    if (n >= FMIFS_OUTPUT_CAP) {
        n = FMIFS_OUTPUT_CAP - 1u;
    }
    copy_bytes(g_output_buf, (const uint8_t *)lit, n);
    g_output_buf[n] = 0u;
    g_output_len = n;
}

WASM_EXPORT uint32_t fmifs_classify_packet(uint32_t packet_type);

static void record_packet_stats(uint32_t packet_type, uint32_t packet_len) {
    uint32_t cat = fmifs_classify_packet(packet_type);
    g_last_packet_type = packet_type;
    g_last_packet_len = packet_len;
    g_stat_packets_total++;
    switch (cat) {
        case FMIFS_CAT_PROGRESS:
            g_stat_progress_packets++;
            break;
        case FMIFS_CAT_REPORT:
            g_stat_report_packets++;
            break;
        case FMIFS_CAT_PROMPT:
            g_stat_prompt_packets++;
            break;
        case FMIFS_CAT_ERROR:
            g_stat_error_packets++;
            break;
        case FMIFS_CAT_TERMINAL:
            g_stat_terminal_packets++;
            break;
        default:
            break;
    }
}

/* Lifecycle helpers mirroring InitializeFmIfs in fmifs.cxx */
WASM_EXPORT void fmifs_reset_state(void) {
    zero_bytes(g_input_buf, FMIFS_INPUT_CAP);
    zero_bytes(g_output_buf, FMIFS_OUTPUT_CAP);
    g_output_len = 0u;
    g_kb_total = 0u;
    g_kb_available = 0u;
    g_values_in_mb = 0u;
    g_percent_completed = 0u;
    g_finished = 0u;
    g_last_success = 0u;
    g_last_packet_type = 0u;
    g_last_packet_len = 0u;
    g_last_insert_disk_type = FMIFS_DISK_TYPE_GENERIC;
    g_last_io_disk_type = FMIFS_DISK_TYPE_GENERIC;
    g_last_io_head = 0u;
    g_last_io_track = 0u;
    g_last_backward_compat = 0u;
    g_attach_count = 0u;
    g_stat_packets_total = 0u;
    g_stat_progress_packets = 0u;
    g_stat_report_packets = 0u;
    g_stat_prompt_packets = 0u;
    g_stat_error_packets = 0u;
    g_stat_terminal_packets = 0u;
    g_stat_fs_queries = 0u;
    g_stat_dll_resolves = 0u;
    g_stat_media_lookups = 0u;
}

WASM_EXPORT uint32_t fmifs_initialize(uint32_t reason) {
    /* DLL_PROCESS_ATTACH=1, DLL_THREAD_ATTACH=2, DLL_PROCESS_DETACH=0, DLL_THREAD_DETACH=3 */
    if (reason == 1u || reason == 2u) {
        g_attach_count++;
        return 1u;
    }
    if (reason == 0u || reason == 3u) {
        if (g_attach_count > 0u) {
            g_attach_count--;
        }
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t fmifs_get_attach_count(void) {
    return g_attach_count;
}

/* Buffer accessors for host JS callers */
WASM_EXPORT uint8_t *fmifs_get_input_ptr(void) {
    return g_input_buf;
}

WASM_EXPORT uint32_t fmifs_get_input_cap(void) {
    return FMIFS_INPUT_CAP;
}

WASM_EXPORT uint8_t *fmifs_get_output_ptr(void) {
    return g_output_buf;
}

WASM_EXPORT uint32_t fmifs_get_output_len(void) {
    return g_output_len;
}

/* Classify FMIFS_PACKET_TYPE from termsrv/clcreator/fmifs.h */
WASM_EXPORT uint32_t fmifs_classify_packet(uint32_t packet_type) {
    switch (packet_type) {
        case FMIFS_PKT_PERCENT_COMPLETED:
        case FMIFS_PKT_FORMATTING_DESTINATION:
            return FMIFS_CAT_PROGRESS;
        case FMIFS_PKT_FORMAT_REPORT:
            return FMIFS_CAT_REPORT;
        case FMIFS_PKT_INSERT_DISK:
            return FMIFS_CAT_PROMPT;
        case FMIFS_PKT_INCOMPATIBLE_FS:
        case FMIFS_PKT_INCOMPATIBLE_MEDIA:
        case FMIFS_PKT_ACCESS_DENIED:
        case FMIFS_PKT_MEDIA_WRITE_PROTECTED:
        case FMIFS_PKT_CANT_LOCK:
        case FMIFS_PKT_CANT_QUICK_FORMAT:
        case FMIFS_PKT_IO_ERROR:
        case FMIFS_PKT_BAD_LABEL:
            return FMIFS_CAT_ERROR;
        case FMIFS_PKT_FINISHED:
            return FMIFS_CAT_TERMINAL;
        default:
            return FMIFS_CAT_UNKNOWN;
    }
}

/* Expected packet payload length in bytes from termsrv/clcreator/fmifs.h */
WASM_EXPORT uint32_t fmifs_packet_payload_size(uint32_t packet_type) {
    switch (packet_type) {
        case FMIFS_PKT_PERCENT_COMPLETED:
            return 4u;  /* sizeof(FMIFS_PERCENT_COMPLETE_INFORMATION) */
        case FMIFS_PKT_FORMAT_REPORT:
            return 8u;  /* sizeof(FMIFS_FORMAT_REPORT_INFORMATION) */
        case FMIFS_PKT_INSERT_DISK:
            return 4u;  /* sizeof(FMIFS_INSERT_DISK_INFORMATION) */
        case FMIFS_PKT_IO_ERROR:
            return 12u; /* sizeof(FMIFS_IO_ERROR_INFORMATION) */
        case FMIFS_PKT_FINISHED:
            return 1u;  /* sizeof(FMIFS_FINISHED_INFORMATION) */
        case FMIFS_PKT_INCOMPATIBLE_FS:
        case FMIFS_PKT_FORMATTING_DESTINATION:
        case FMIFS_PKT_INCOMPATIBLE_MEDIA:
        case FMIFS_PKT_ACCESS_DENIED:
        case FMIFS_PKT_MEDIA_WRITE_PROTECTED:
        case FMIFS_PKT_CANT_LOCK:
        case FMIFS_PKT_CANT_QUICK_FORMAT:
        case FMIFS_PKT_BAD_LABEL:
            return 0u;
        default:
            return 0u;
    }
}

/* Media conversion & geometry helpers from format.cxx / ntdddisk.h */
WASM_EXPORT uint32_t fmifs_compute_nt_media_type(uint32_t fm_media_type) {
    g_stat_media_lookups++;
    if (fm_media_type >= FMIFS_MEDIA_COUNT) {
        return NT_MEDIA_UNKNOWN;
    }
    return g_media_table[fm_media_type].nt_media_type;
}

WASM_EXPORT uint32_t fmifs_compute_fm_media_type(uint32_t nt_media_type) {
    uint32_t i;
    g_stat_media_lookups++;
    for (i = 0u; i < FMIFS_MEDIA_COUNT; i++) {
        if (g_media_table[i].nt_media_type == nt_media_type) {
            return i;
        }
    }
    return FMIFS_MEDIA_UNKNOWN;
}

WASM_EXPORT uint32_t fmifs_get_media_sector_size(uint32_t fm_media_type) {
    g_stat_media_lookups++;
    if (fm_media_type >= FMIFS_MEDIA_COUNT) {
        return 0u;
    }
    return g_media_table[fm_media_type].bytes_per_sector;
}

WASM_EXPORT uint32_t fmifs_get_media_capacity_kb(uint32_t fm_media_type) {
    g_stat_media_lookups++;
    if (fm_media_type >= FMIFS_MEDIA_COUNT) {
        return 0u;
    }
    return g_media_table[fm_media_type].capacity_kb;
}

WASM_EXPORT uint32_t fmifs_get_media_flags(uint32_t fm_media_type) {
    g_stat_media_lookups++;
    if (fm_media_type >= FMIFS_MEDIA_COUNT) {
        return 0u;
    }
    return g_media_table[fm_media_type].flags;
}

/* QueryAvailableFileSystemFormat from base/fs/utils/fmifs/src/format.cxx */
WASM_EXPORT uint32_t fmifs_get_available_fs_count(void) {
    return FMIFS_FS_AVAILABLE_COUNT;
}

/*
 * Populates g_output_buf with the filesystem name for index.
 * Returns packed (major << 16) | (minor << 8) | (latest & 1), or 0xFFFFFFFFu if invalid.
 */
WASM_EXPORT uint32_t fmifs_query_available_fs(uint32_t index) {
    const struct fs_format_entry *e;
    g_stat_fs_queries++;
    if (index >= FMIFS_FS_AVAILABLE_COUNT) {
        g_output_len = 0u;
        g_output_buf[0] = 0u;
        return 0xFFFFFFFFu;
    }
    e = &g_fs_available[index];
    set_output_cstr(e->name, e->name_len);
    return (e->major_version << 16u) | (e->minor_version << 8u) | (e->latest & 1u);
}

/*
 * QueryLatestFileSystemVersion from base/fs/utils/fmifs/src/format.cxx.
 * Reads FS name (length name_len) from g_input_buf.
 * Returns packed (major << 8) | minor, or 0xFFFFFFFFu if not found.
 */
WASM_EXPORT uint32_t fmifs_query_latest_fs_version(uint32_t name_len) {
    uint32_t i;
    g_stat_fs_queries++;
    if (name_len > FMIFS_INPUT_CAP) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < FMIFS_FS_AVAILABLE_COUNT; i++) {
        const struct fs_format_entry *e = &g_fs_available[i];
        if (e->latest && str_eq_ci(g_input_buf, name_len, e->name, e->name_len)) {
            return (e->major_version << 8u) | e->minor_version;
        }
    }
    return 0xFFFFFFFFu;
}

/*
 * Resolves filesystem name in g_input_buf (length name_len) to the NT 5.1
 * helper DLL name ("UFAT" or "UNTFS") written to g_output_buf.
 * Mirrors Format / FormatEx / FormatEx2 / Chkdsk / ChkdskEx / Extend rules
 * in format.cxx, chkdsk.cxx, and extend.cxx.
 * Returns 1 on success, 0 if unsupported. Sets g_last_backward_compat.
 */
WASM_EXPORT uint32_t fmifs_resolve_fs_dll(uint32_t op, uint32_t name_len) {
    uint32_t backward = 0u;
    g_stat_dll_resolves++;
    g_last_backward_compat = 0u;
    g_output_len = 0u;
    g_output_buf[0] = 0u;

    if (op == FMIFS_OP_EXTEND) {
        /* extend.cxx always loads UNTFS */
        set_output_cstr("UNTFS", 5u);
        return 1u;
    }

    if (name_len == 0u || name_len > FMIFS_INPUT_CAP) {
        return 0u;
    }

    if (op == FMIFS_OP_CHKDSK || op == FMIFS_OP_CHKDSKEX) {
        /* chkdsk.cxx maps FAT and FAT32 to UFAT, NTFS to UNTFS */
        if (str_eq_ci(g_input_buf, name_len, "FAT", 3u) ||
            str_eq_ci(g_input_buf, name_len, "FAT32", 5u)) {
            set_output_cstr("UFAT", 4u);
            return 1u;
        }
        if (str_eq_ci(g_input_buf, name_len, "NTFS", 4u)) {
            set_output_cstr("UNTFS", 5u);
            return 1u;
        }
        return 0u;
    }

    if (op == FMIFS_OP_FORMAT || op == FMIFS_OP_FORMATEX || op == FMIFS_OP_FORMATEX2) {
        if (str_eq_ci(g_input_buf, name_len, "NTFS", 4u) ||
            str_eq_ci(g_input_buf, name_len, "NTFS 5.0", 8u)) {
            set_output_cstr("UNTFS", 5u);
            backward = 0u;
        } else if (str_eq_ci(g_input_buf, name_len, "NTFS-", 5u) ||
                   str_eq_ci(g_input_buf, name_len, "NTFS 4.0", 8u)) {
            if (op == FMIFS_OP_FORMATEX2) {
                /* FormatEx2 sets rst = FALSE for NTFS- and NTFS 4.0 */
                return 0u;
            }
            set_output_cstr("UNTFS", 5u);
            backward = 1u;
        } else if (str_eq_ci(g_input_buf, name_len, "FAT", 3u)) {
            set_output_cstr("UFAT", 4u);
            backward = 1u;
        } else if (str_eq_ci(g_input_buf, name_len, "FAT32", 5u) ||
                   str_eq_ci(g_input_buf, name_len, "FAT32 0.0", 9u)) {
            set_output_cstr("UFAT", 4u);
            backward = 0u;
        } else {
            return 0u;
        }
        g_last_backward_compat = backward;
        return 1u;
    }

    return 0u;
}

WASM_EXPORT uint32_t fmifs_get_last_backward_compat(void) {
    return g_last_backward_compat;
}

/*
 * Validates FMIFS_CHKDSKEX_PARAM version and algorithm fields from chkdsk.cxx.
 * Returns 1 if valid, 0 if rejected.
 */
WASM_EXPORT uint32_t fmifs_validate_chkdskex_param(
    uint32_t major,
    uint32_t minor,
    uint32_t flags,
    uint32_t algorithm
) {
    if (major != 1u) {
        return 0u;
    }
    if (minor != 0u && minor != 1u) {
        return 0u;
    }
    if (minor == 1u && (flags & IFMIFS_CHKDSK_ALGORITHM_SPECIFIED) != 0u) {
        if (algorithm > IFMIFS_CHKDSK_MAX_ALGORITHM_VALUE) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Simulates FMIFS_MESSAGE::DisplayV() state transitions (fmifsmsg.cxx).
 * Returns the resulting FMIFS_PACKET_TYPE, or 0xFFFFFFFFu if no callback fires.
 */
WASM_EXPORT uint32_t fmifs_dispatch_message(uint32_t msg_id, uint32_t arg0, uint32_t arg1) {
    uint32_t pkt = 0xFFFFFFFFu;
    switch (msg_id) {
        case FMIFS_MSG_PERCENT_COMPLETE:
            g_percent_completed = (arg0 > 100u) ? 100u : arg0;
            pkt = FMIFS_PKT_PERCENT_COMPLETED;
            break;
        case FMIFS_MSG_TOTAL_DISK_SPACE:
            g_kb_total = arg0 >> 10u;
            g_values_in_mb = 0u;
            return 0xFFFFFFFFu;
        case FMIFS_MSG_AVAILABLE_DISK_SPACE:
            g_kb_available = arg0 >> 10u;
            pkt = FMIFS_PKT_FORMAT_REPORT;
            break;
        case FMIFS_MSG_TOTAL_MEGABYTES:
            g_values_in_mb = FMIFS_TOTAL_DISK_SPACE_IN_MB;
            g_kb_total = arg0;
            return 0xFFFFFFFFu;
        case FMIFS_MSG_TOTAL_KILOBYTES:
            g_values_in_mb = 0u;
            g_kb_total = arg0;
            return 0xFFFFFFFFu;
        case FMIFS_MSG_AVAILABLE_MEGABYTES:
            g_values_in_mb |= FMIFS_BYTES_AVAILABLE_IN_MB;
            g_kb_available = arg0;
            pkt = FMIFS_PKT_FORMAT_REPORT;
            break;
        case FMIFS_MSG_AVAILABLE_KILOBYTES:
            g_kb_available = arg0;
            pkt = FMIFS_PKT_FORMAT_REPORT;
            break;
        case FMIFS_MSG_DCOPY_INSERT_SOURCE:
            g_last_insert_disk_type = FMIFS_DISK_TYPE_SOURCE;
            pkt = FMIFS_PKT_INSERT_DISK;
            break;
        case FMIFS_MSG_DCOPY_INSERT_TARGET:
            g_last_insert_disk_type = FMIFS_DISK_TYPE_TARGET;
            pkt = FMIFS_PKT_INSERT_DISK;
            break;
        case FMIFS_MSG_DCOPY_INSERT_BOTH:
            g_last_insert_disk_type = FMIFS_DISK_TYPE_SOURCE_AND_TARGET;
            pkt = FMIFS_PKT_INSERT_DISK;
            break;
        case FMIFS_MSG_DCOPY_FORMATTING:
            pkt = FMIFS_PKT_FORMATTING_DESTINATION;
            break;
        case FMIFS_MSG_DCOPY_BAD_DEST:
        case FMIFS_MSG_DCOPY_NON_COMPAT:
            pkt = FMIFS_PKT_INCOMPATIBLE_MEDIA;
            break;
        case FMIFS_MSG_DCOPY_READ_ERROR:
            g_last_io_disk_type = FMIFS_DISK_TYPE_SOURCE;
            g_last_io_head = arg0;
            g_last_io_track = arg1;
            pkt = FMIFS_PKT_IO_ERROR;
            break;
        case FMIFS_MSG_DCOPY_WRITE_ERROR:
            g_last_io_disk_type = FMIFS_DISK_TYPE_TARGET;
            g_last_io_head = arg0;
            g_last_io_track = arg1;
            pkt = FMIFS_PKT_IO_ERROR;
            break;
        case FMIFS_MSG_CANT_LOCK_DRIVE:
            pkt = FMIFS_PKT_CANT_LOCK;
            break;
        case FMIFS_MSG_DASD_ACCESS_DENIED:
            pkt = FMIFS_PKT_ACCESS_DENIED;
            break;
        case FMIFS_MSG_CANT_QUICKFMT:
            pkt = FMIFS_PKT_CANT_QUICK_FORMAT;
            break;
        case FMIFS_MSG_MEDIA_WRITE_PROTECTED:
            pkt = FMIFS_PKT_MEDIA_WRITE_PROTECTED;
            break;
        case FMIFS_MSG_INVALID_LABEL:
            pkt = FMIFS_PKT_BAD_LABEL;
            break;
        case FMIFS_MSG_FINISHED:
            g_finished = 1u;
            g_last_success = arg0 ? 1u : 0u;
            pkt = FMIFS_PKT_FINISHED;
            break;
        default:
            return 0xFFFFFFFFu;
    }

    record_packet_stats(pkt, fmifs_packet_payload_size(pkt));
    return pkt;
}

/* State getters */
WASM_EXPORT uint32_t fmifs_get_percent_completed(void) { return g_percent_completed; }
WASM_EXPORT uint32_t fmifs_get_kb_total(void) { return g_kb_total; }
WASM_EXPORT uint32_t fmifs_get_kb_available(void) { return g_kb_available; }
WASM_EXPORT uint32_t fmifs_get_values_in_mb(void) { return g_values_in_mb; }
WASM_EXPORT uint32_t fmifs_is_finished(void) { return g_finished; }
WASM_EXPORT uint32_t fmifs_get_last_success(void) { return g_last_success; }
WASM_EXPORT uint32_t fmifs_get_last_packet_type(void) { return g_last_packet_type; }
WASM_EXPORT uint32_t fmifs_get_last_packet_len(void) { return g_last_packet_len; }
WASM_EXPORT uint32_t fmifs_get_last_insert_disk_type(void) { return g_last_insert_disk_type; }
WASM_EXPORT uint32_t fmifs_get_last_io_disk_type(void) { return g_last_io_disk_type; }
WASM_EXPORT uint32_t fmifs_get_last_io_head(void) { return g_last_io_head; }
WASM_EXPORT uint32_t fmifs_get_last_io_track(void) { return g_last_io_track; }

/* Stats getter: 0=total, 1=progress, 2=report, 3=prompt, 4=error, 5=terminal, 6=fs_queries, 7=dll_resolves, 8=media_lookups */
WASM_EXPORT uint32_t fmifs_get_stat(uint32_t which) {
    switch (which) {
        case 0u: return g_stat_packets_total;
        case 1u: return g_stat_progress_packets;
        case 2u: return g_stat_report_packets;
        case 3u: return g_stat_prompt_packets;
        case 4u: return g_stat_error_packets;
        case 5u: return g_stat_terminal_packets;
        case 6u: return g_stat_fs_queries;
        case 7u: return g_stat_dll_resolves;
        case 8u: return g_stat_media_lookups;
        default: return 0u;
    }
}
