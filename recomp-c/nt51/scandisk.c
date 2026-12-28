/*
 * Standalone freestanding C -> WASM port of NT 5.1 scandisk.exe (ChkDskW)
 * command-line parser, drive selection filter, Sage settings store,
 * FMIFS progress/result state machine, and status/summary formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/scandisk/main.h
 *   base/fs/utils/scandisk/main.c
 *   base/fs/utils/scandisk/chkdsk.c
 *   base/fs/utils/scandisk/fmifs.h
 *   base/fs/utils/scandisk/misc.c
 *   base/fs/utils/scandisk/jcohen.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Flags from base/fs/utils/scandisk/main.h */
#define SCANDISK_SCANNING       0x00000001u
#define SCANDISK_CANCELSCAN     0x00000002u
#define SCANDISK_SAGERUN        0x00000004u
#define SCANDISK_SAGESET        0x00000008u

/* Drive types from Win32 used in Dlg_OnInitDialog (main.c) */
#define DRIVE_UNKNOWN           0u
#define DRIVE_NO_ROOT_DIR       1u
#define DRIVE_REMOVABLE         2u
#define DRIVE_FIXED             3u
#define DRIVE_REMOTE            4u
#define DRIVE_CDROM             5u
#define DRIVE_RAMDISK           6u

/* Default boot drive bitmask (1 << ('C' - 'A')) from main.c line 125 */
#define SCANDISK_DEFAULT_DRIVE  0x00000004u
#define SCANDISK_MAX_DRIVES     26u

/* FMIFS_PACKET_TYPE enum from base/fs/utils/scandisk/fmifs.h (no DBLSPACE_ENABLED) */
#define FmIfsPercentCompleted       0u
#define FmIfsFormatReport           1u
#define FmIfsInsertDisk             2u
#define FmIfsIncompatibleFileSystem 3u
#define FmIfsFormattingDestination  4u
#define FmIfsIncompatibleMedia      5u
#define FmIfsAccessDenied           6u
#define FmIfsMediaWriteProtected    7u
#define FmIfsCantLock               8u
#define FmIfsCantQuickFormat        9u
#define FmIfsIoError                10u
#define FmIfsFinished               11u
#define FmIfsBadLabel               12u
#define FmIfsCheckOnReboot          13u
#define FmIfsTextMessage            14u
#define FmIfsHiddenStatus           15u
#define FmIfsClusterSizeTooSmall    16u
#define FmIfsClusterSizeTooBig      17u
#define FmIfsVolumeTooSmall         18u
#define FmIfsVolumeTooBig           19u
#define FmIfsNoMediaInDevice        20u

/* FMIFS_CHKDSK_* flags from base/fs/utils/scandisk/fmifs.h */
#define FMIFS_CHKDSK_VERBOSE            0x00000001u
#define FMIFS_CHKDSK_RECOVER_FREE_SPACE 0x00000002u
#define FMIFS_CHKDSK_RECOVER_ALLOC_SPACE 0x00000004u
#define FMIFS_CHKDSK_RECOVER            0x00000006u
#define FMIFS_CHKDSK_EXTEND             0x00000008u
#define FMIFS_CHKDSK_CHECK_IF_DIRTY     0x00000080u
#define FMIFS_CHKDSK_FORCE              0x00000100u

/* Status / exit codes returned by this helper engine */
#define SD_STATUS_OK                    0u
#define SD_STATUS_UNKNOWN_OPTION        1u
#define SD_STATUS_SAGE_CONFLICT         2u
#define SD_STATUS_NO_DRIVES             3u
#define SD_STATUS_CANCELLED             4u
#define SD_STATUS_ERRORS_FOUND          5u
#define SD_STATUS_ACCESS_DENIED         6u
#define SD_STATUS_CANT_LOCK             7u
#define SD_STATUS_IO_ERROR              8u
#define SD_STATUS_NO_MEDIA              9u
#define SD_STATUS_WRITE_PROTECTED       10u
#define SD_STATUS_INCOMPATIBLE_FS       11u
#define SD_STATUS_INCOMPATIBLE_MEDIA    12u
#define SD_STATUS_REBOOT_REQUIRED       13u
#define SD_STATUS_BAD_DRIVE             14u
#define SD_STATUS_BAD_ARGUMENT          15u

/* Scan state machine phases */
#define SD_PHASE_IDLE                   0u
#define SD_PHASE_SCANNING_CHECK         1u
#define SD_PHASE_SCANNING_FIX           2u
#define SD_PHASE_COMPLETE               3u
#define SD_PHASE_CANCELLED              4u

/* Static buffer capacities (well below 64 KiB wasm stack) */
#define SD_INPUT_CAP            1024u
#define SD_OUTPUT_CAP           1024u
#define SD_SUMMARY_MAX_ENTRIES  16u
#define SD_SUMMARY_ENTRY_CAP    64u
#define SD_SAGE_MAX_SLOTS       16u

/* Static buffers */
static uint8_t g_input_buf[SD_INPUT_CAP];
static uint8_t g_output_buf[SD_OUTPUT_CAP];
static uint8_t g_summary_buf[SD_SUMMARY_MAX_ENTRIES][SD_SUMMARY_ENTRY_CAP];
static uint32_t g_summary_len[SD_SUMMARY_MAX_ENTRIES];
static uint32_t g_summary_count;

/* Static Sage profile slots (SCANDISK_REGKEY_SAGE\<id>) */
static uint8_t g_sage_used[SD_SAGE_MAX_SLOTS];
static uint8_t g_sage_id_char[SD_SAGE_MAX_SLOTS];
static uint32_t g_sage_drives[SD_SAGE_MAX_SLOTS];
static uint8_t g_sage_autofix[SD_SAGE_MAX_SLOTS];
static uint8_t g_sage_surface[SD_SAGE_MAX_SLOTS];

/* Global state matching main.c / chkdsk.c */
static uint32_t g_flags;
static uint32_t g_available_drives;
static uint32_t g_selected_drives;
static uint32_t g_sage_id;
static uint32_t g_autofix;
static uint32_t g_surface;
static uint32_t g_schedule_reboot;
static uint32_t g_force_dismount;
static uint32_t g_verbose;
static uint32_t g_check_if_dirty;

/* Active scan session state (chkdsk.c) */
static uint32_t g_phase;
static uint32_t g_current_drive;
static uint32_t g_scan_pass;
static uint32_t g_percent;
static uint32_t g_anim_frame;
static uint32_t g_scan_clean;
static uint32_t g_all_happy;
static uint32_t g_reboot_requested;
static uint32_t g_last_packet;
static uint32_t g_last_status;
static uint32_t g_last_error;
static uint32_t g_output_len;

/* Session statistics */
static uint32_t g_stat_packets;
static uint32_t g_stat_drives_scanned;
static uint32_t g_stat_drives_clean;
static uint32_t g_stat_drives_errors;
static uint32_t g_stat_fix_passes;
static uint32_t g_stat_io_errors;
static uint32_t g_stat_reboot_queries;

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

/* Macros matching base/fs/utils/scandisk/jcohen.h */
static uint32_t is_num_ch(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

static uint8_t upper_ch(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - 'a' + 'A');
    }
    return c;
}

static uint32_t is_space_ch(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t str_len_limited(const uint8_t *s, uint32_t cap) {
    uint32_t n = 0;
    while (n < cap && s[n] != 0) {
        n++;
    }
    return n;
}

static uint32_t match_prefix_ci(const uint8_t *s, uint32_t slen, const char *lit, uint32_t llen) {
    uint32_t i;
    if (slen < llen) {
        return 0u;
    }
    for (i = 0; i < llen; i++) {
        if (upper_ch(s[i]) != upper_ch((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t append_lit(uint32_t pos, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != 0 && pos < (SD_OUTPUT_CAP - 1u)) {
        g_output_buf[pos++] = (uint8_t)lit[i++];
    }
    g_output_buf[pos] = 0;
    return pos;
}

static void clear_summary(void) {
    uint32_t i;
    for (i = 0; i < SD_SUMMARY_MAX_ENTRIES; i++) {
        g_summary_len[i] = 0;
        g_summary_buf[i][0] = 0;
    }
    g_summary_count = 0;
}

static void store_summary_token(const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (g_summary_count >= SD_SUMMARY_MAX_ENTRIES) {
        return;
    }
    if (len >= SD_SUMMARY_ENTRY_CAP) {
        len = SD_SUMMARY_ENTRY_CAP - 1u;
    }
    for (i = 0; i < len; i++) {
        g_summary_buf[g_summary_count][i] = src[i];
    }
    g_summary_buf[g_summary_count][len] = 0;
    g_summary_len[g_summary_count] = len;
    g_summary_count++;
}

static uint32_t find_sage_slot(uint8_t id_ch, uint32_t create) {
    uint32_t i;
    uint32_t free_slot = SD_SAGE_MAX_SLOTS;
    for (i = 0; i < SD_SAGE_MAX_SLOTS; i++) {
        if (g_sage_used[i] && g_sage_id_char[i] == id_ch) {
            return i;
        }
        if (!g_sage_used[i] && free_slot == SD_SAGE_MAX_SLOTS) {
            free_slot = i;
        }
    }
    if (create && free_slot < SD_SAGE_MAX_SLOTS) {
        return free_slot;
    }
    return SD_SAGE_MAX_SLOTS;
}

static void clear_stats(void) {
    g_stat_packets = 0;
    g_stat_drives_scanned = 0;
    g_stat_drives_clean = 0;
    g_stat_drives_errors = 0;
    g_stat_fix_passes = 0;
    g_stat_io_errors = 0;
    g_stat_reboot_queries = 0;
}

/* Exported buffer accessors */
WASM_EXPORT uint32_t sd_input_ptr(void) {
    return (uint32_t)(unsigned long)&g_input_buf[0];
}

WASM_EXPORT uint32_t sd_input_cap(void) {
    return SD_INPUT_CAP;
}

WASM_EXPORT uint32_t sd_output_ptr(void) {
    return (uint32_t)(unsigned long)&g_output_buf[0];
}

WASM_EXPORT uint32_t sd_output_cap(void) {
    return SD_OUTPUT_CAP;
}

WASM_EXPORT uint32_t sd_get_output_len(void) {
    return g_output_len;
}

WASM_EXPORT void sd_reset(void) {
    uint32_t i;
    zero_bytes(g_input_buf, SD_INPUT_CAP);
    zero_bytes(g_output_buf, SD_OUTPUT_CAP);
    clear_summary();
    for (i = 0; i < SD_SAGE_MAX_SLOTS; i++) {
        g_sage_used[i] = 0;
        g_sage_id_char[i] = 0;
        g_sage_drives[i] = 0;
        g_sage_autofix[i] = 0;
        g_sage_surface[i] = 0;
    }
    g_flags = 0;
    g_available_drives = SCANDISK_DEFAULT_DRIVE;
    g_selected_drives = 0;
    g_sage_id = 0;
    g_autofix = 0;
    g_surface = 0;
    g_schedule_reboot = 0;
    g_force_dismount = 0;
    g_verbose = 0;
    g_check_if_dirty = 0;
    g_phase = SD_PHASE_IDLE;
    g_current_drive = 0;
    g_scan_pass = 0;
    g_percent = 0;
    g_anim_frame = 0;
    g_scan_clean = 0;
    g_all_happy = 1u;
    g_reboot_requested = 0;
    g_last_packet = 0;
    g_last_status = SD_STATUS_OK;
    g_last_error = SD_STATUS_OK;
    g_output_len = 0;
    clear_stats();
}

/*
 * Drive type validator matching Dlg_OnInitDialog (main.c line 148):
 * only DRIVE_FIXED and DRIVE_REMOVABLE are added to IDC_DRIVES.
 */
WASM_EXPORT uint32_t sd_is_valid_drive_type(uint32_t drive_type) {
    return (drive_type == DRIVE_FIXED || drive_type == DRIVE_REMOVABLE) ? 1u : 0u;
}

WASM_EXPORT uint32_t sd_drive_bit(uint32_t drive_letter_ascii) {
    uint8_t u = upper_ch((uint8_t)(drive_letter_ascii & 0xFFu));
    if (u >= 'A' && u <= 'Z') {
        return 1u << (uint32_t)(u - 'A');
    }
    return 0u;
}

WASM_EXPORT uint32_t sd_filter_drives(uint32_t logical_mask, uint32_t fixed_mask, uint32_t removable_mask) {
    uint32_t valid_bits = logical_mask & (fixed_mask | removable_mask) & 0x03FFFFFFu;
    g_available_drives = valid_bits;
    return valid_bits;
}

WASM_EXPORT uint32_t sd_select_drives(uint32_t requested_mask) {
    uint32_t mask = requested_mask & g_available_drives & 0x03FFFFFFu;
    if (mask == 0u && (g_available_drives & SCANDISK_DEFAULT_DRIVE) != 0u) {
        mask = SCANDISK_DEFAULT_DRIVE;
    }
    g_selected_drives = mask;
    return mask;
}

WASM_EXPORT uint32_t sd_format_drive_root(uint32_t drive_index) {
    if (drive_index >= SCANDISK_MAX_DRIVES) {
        g_output_buf[0] = 0;
        g_output_len = 0;
        g_last_status = SD_STATUS_BAD_DRIVE;
        return 0u;
    }
    g_output_buf[0] = (uint8_t)('A' + drive_index);
    g_output_buf[1] = ':';
    g_output_buf[2] = '\\';
    g_output_buf[3] = 0;
    g_output_len = 3u;
    g_last_status = SD_STATUS_OK;
    return 3u;
}

/*
 * Translate one argument following TanslateCommandLine in main.c (lines 410-467).
 * Recognizes /SAGESET:<c>, /SAGERUN:<c>, and drive letters (X or X:).
 */
static uint32_t translate_arg(const uint8_t *arg, uint32_t len) {
    if (len == 0u) {
        return SD_STATUS_OK;
    }
    if (arg[0] == '/') {
        const uint8_t *opt = arg + 1;
        uint32_t opt_len = len - 1u;
        if (match_prefix_ci(opt, opt_len, "SAGESET:", 8u)) {
            if ((g_flags & (SCANDISK_SAGESET | SCANDISK_SAGERUN)) != 0u) {
                return SD_STATUS_SAGE_CONFLICT;
            }
            if (opt_len < 9u) {
                return SD_STATUS_BAD_ARGUMENT;
            }
            g_flags |= SCANDISK_SAGESET;
            g_sage_id = (uint32_t)opt[8];
            return SD_STATUS_OK;
        }
        if (match_prefix_ci(opt, opt_len, "SAGERUN:", 8u)) {
            if ((g_flags & (SCANDISK_SAGESET | SCANDISK_SAGERUN)) != 0u) {
                return SD_STATUS_SAGE_CONFLICT;
            }
            if (opt_len < 9u) {
                return SD_STATUS_BAD_ARGUMENT;
            }
            g_flags |= SCANDISK_SAGERUN;
            g_sage_id = (uint32_t)opt[8];
            return SD_STATUS_OK;
        }
        return SD_STATUS_UNKNOWN_OPTION;
    }
    if (upper_ch(arg[0]) >= 'A' && upper_ch(arg[0]) <= 'Z' &&
        (len == 1u || (len > 1u && arg[1] == ':'))) {
        g_selected_drives |= 1u << (uint32_t)(upper_ch(arg[0]) - 'A');
        return SD_STATUS_OK;
    }
    return SD_STATUS_UNKNOWN_OPTION;
}

/*
 * Parse command line stored in g_input_buf[0..len).
 * Follows GetCommandLineOptions quote/space parsing from main.c (lines 483-568).
 */
WASM_EXPORT uint32_t sd_parse_cmdline(uint32_t len) {
    uint32_t pos = 0;
    uint32_t rc = SD_STATUS_OK;
    uint32_t arg_index = 0;
    if (len >= SD_INPUT_CAP) {
        len = SD_INPUT_CAP - 1u;
    }
    g_input_buf[len] = 0;
    g_flags &= ~(SCANDISK_SAGESET | SCANDISK_SAGERUN);
    g_sage_id = 0;
    g_selected_drives = 0;

    while (pos < len) {
        uint8_t sep;
        uint32_t start;
        uint32_t end;
        while (pos < len && g_input_buf[pos] == ' ') {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (g_input_buf[pos] == '"') {
            sep = '"';
            pos++;
        } else {
            sep = ' ';
        }
        start = pos;
        while (pos < len && g_input_buf[pos] != sep) {
            if (g_input_buf[pos] == '"') {
                sep = ' ';
            }
            pos++;
        }
        end = pos;
        if (end > start && g_input_buf[end - 1u] == '"') {
            end--;
        }
        if (pos < len) {
            pos++;
        }
        if (arg_index > 0u) {
            uint32_t status = translate_arg(&g_input_buf[start], end - start);
            if (status != SD_STATUS_OK && rc == SD_STATUS_OK) {
                rc = status;
            }
        }
        arg_index++;
    }
    g_last_status = rc;
    return rc;
}

/* Scan option controls corresponding to IDC_AUTOFIX, IDC_SURFACE, reboot policy */
WASM_EXPORT void sd_set_options(uint32_t autofix, uint32_t surface, uint32_t schedule_reboot) {
    g_autofix = autofix ? 1u : 0u;
    g_surface = surface ? 1u : 0u;
    g_schedule_reboot = schedule_reboot ? 1u : 0u;
}

WASM_EXPORT void sd_set_ex_options(uint32_t verbose, uint32_t force_dismount, uint32_t check_if_dirty) {
    g_verbose = verbose ? 1u : 0u;
    g_force_dismount = force_dismount ? 1u : 0u;
    g_check_if_dirty = check_if_dirty ? 1u : 0u;
}

/* Build FMIFS_CHKDSKEX_PARAM.Flags bitmask (fmifs.h) */
WASM_EXPORT uint32_t sd_get_chkdskex_flags(void) {
    uint32_t flags = 0;
    if (g_verbose) {
        flags |= FMIFS_CHKDSK_VERBOSE;
    }
    if (g_surface) {
        flags |= FMIFS_CHKDSK_RECOVER;
    }
    if (g_check_if_dirty) {
        flags |= FMIFS_CHKDSK_CHECK_IF_DIRTY;
    }
    if (g_force_dismount) {
        flags |= FMIFS_CHKDSK_FORCE;
    }
    return flags;
}

/* Sage registry profile save/load matching SetSageSettings/RunSageSettings (main.c) */
WASM_EXPORT uint32_t sd_sage_save(uint32_t sage_id) {
    uint8_t id_ch = (uint8_t)(sage_id & 0xFFu);
    uint32_t slot;
    if (id_ch == 0u) {
        g_last_status = SD_STATUS_BAD_ARGUMENT;
        return 0u;
    }
    slot = find_sage_slot(id_ch, 1u);
    if (slot >= SD_SAGE_MAX_SLOTS) {
        g_last_status = SD_STATUS_BAD_ARGUMENT;
        return 0u;
    }
    g_sage_used[slot] = 1u;
    g_sage_id_char[slot] = id_ch;
    g_sage_drives[slot] = g_selected_drives;
    g_sage_autofix[slot] = (uint8_t)(g_autofix ? 1u : 0u);
    g_sage_surface[slot] = (uint8_t)(g_surface ? 1u : 0u);
    g_last_status = SD_STATUS_OK;
    return 1u;
}

WASM_EXPORT uint32_t sd_sage_load(uint32_t sage_id) {
    uint8_t id_ch = (uint8_t)(sage_id & 0xFFu);
    uint32_t slot = find_sage_slot(id_ch, 0u);
    if (slot >= SD_SAGE_MAX_SLOTS) {
        g_last_status = SD_STATUS_BAD_ARGUMENT;
        return 0u;
    }
    g_selected_drives = g_sage_drives[slot];
    g_autofix = (uint32_t)g_sage_autofix[slot];
    g_surface = (uint32_t)g_sage_surface[slot];
    g_sage_id = (uint32_t)id_ch;
    g_last_status = SD_STATUS_OK;
    return 1u;
}

/* Format SCANDISK_REGKEY_SAGE\<id> into g_output_buf */
WASM_EXPORT uint32_t sd_reg_key_sage(uint32_t sage_id) {
    uint32_t pos = 0;
    pos = append_lit(pos, "Software\\Microsoft\\Windows\\CurrentVersion\\Applets\\Scandisk\\Sage\\");
    if (pos < (SD_OUTPUT_CAP - 1u)) {
        g_output_buf[pos++] = (uint8_t)(sage_id & 0xFFu);
        g_output_buf[pos] = 0;
    }
    g_output_len = pos;
    return pos;
}

/* Error classification helpers for FMIFS_PACKET_TYPE (fmifs.h) */
WASM_EXPORT uint32_t sd_status_from_packet(uint32_t packet_type) {
    switch (packet_type) {
        case FmIfsAccessDenied:
            return SD_STATUS_ACCESS_DENIED;
        case FmIfsCantLock:
            return SD_STATUS_CANT_LOCK;
        case FmIfsIoError:
            return SD_STATUS_IO_ERROR;
        case FmIfsNoMediaInDevice:
            return SD_STATUS_NO_MEDIA;
        case FmIfsMediaWriteProtected:
            return SD_STATUS_WRITE_PROTECTED;
        case FmIfsIncompatibleFileSystem:
            return SD_STATUS_INCOMPATIBLE_FS;
        case FmIfsIncompatibleMedia:
            return SD_STATUS_INCOMPATIBLE_MEDIA;
        case FmIfsCheckOnReboot:
            return SD_STATUS_REBOOT_REQUIRED;
        default:
            return SD_STATUS_OK;
    }
}

WASM_EXPORT uint32_t sd_packet_is_error(uint32_t packet_type) {
    return (sd_status_from_packet(packet_type) != SD_STATUS_OK) ? 1u : 0u;
}

/*
 * Begin scan session matching SpawnChkdsk (chkdsk.c lines 42-63).
 */
WASM_EXPORT uint32_t sd_scan_begin(void) {
    clear_summary();
    clear_stats();
    g_percent = 0;
    g_anim_frame = 0;
    g_scan_clean = 0;
    g_reboot_requested = 0;
    g_last_packet = 0;
    g_last_error = SD_STATUS_OK;
    g_current_drive = 0;
    g_scan_pass = 0;
    g_all_happy = 1u;

    if ((g_selected_drives & 0x03FFFFFFu) == 0u) {
        g_phase = SD_PHASE_IDLE;
        g_flags &= ~SCANDISK_SCANNING;
        g_last_status = SD_STATUS_NO_DRIVES;
        return SD_STATUS_NO_DRIVES;
    }

    g_flags |= SCANDISK_SCANNING;
    g_flags &= ~SCANDISK_CANCELSCAN;
    g_phase = SD_PHASE_SCANNING_CHECK;
    g_last_status = SD_STATUS_OK;
    return SD_STATUS_OK;
}

/*
 * Select next drive bit in g_selected_drives (ThreadChkdsk loop, chkdsk.c).
 * Returns drive index 0..25, or 26 when scan ends.
 */
WASM_EXPORT uint32_t sd_scan_next_drive(void) {
    uint32_t idx;
    if ((g_flags & SCANDISK_SCANNING) == 0u) {
        return SCANDISK_MAX_DRIVES;
    }
    if ((g_flags & SCANDISK_CANCELSCAN) != 0u) {
        g_flags &= ~SCANDISK_SCANNING;
        g_phase = SD_PHASE_CANCELLED;
        g_last_status = SD_STATUS_CANCELLED;
        return SCANDISK_MAX_DRIVES;
    }
    for (idx = g_current_drive; idx < SCANDISK_MAX_DRIVES; idx++) {
        if ((g_selected_drives & (1u << idx)) != 0u) {
            g_current_drive = idx;
            g_scan_pass = 1u;
            g_percent = 0;
            g_anim_frame = 0;
            g_scan_clean = 0;
            g_reboot_requested = 0;
            g_last_error = SD_STATUS_OK;
            g_phase = SD_PHASE_SCANNING_CHECK;
            clear_summary();
            return idx;
        }
    }
    g_flags &= ~SCANDISK_SCANNING;
    g_phase = SD_PHASE_COMPLETE;
    g_last_status = g_all_happy ? SD_STATUS_OK : SD_STATUS_ERRORS_FOUND;
    return SCANDISK_MAX_DRIVES;
}

WASM_EXPORT void sd_scan_cancel(void) {
    if ((g_flags & SCANDISK_SCANNING) != 0u) {
        g_flags |= SCANDISK_CANCELSCAN;
        g_last_status = SD_STATUS_CANCELLED;
    }
}

/*
 * Process one FMIFS callback packet matching FmifsCallback (chkdsk.c lines 267-391).
 * Returns 1 to continue, 0 if SCANDISK_CANCELSCAN is set.
 * Note on FmIfsFinished (chkdsk.c line 378): NT 5.1 stores
 *   g_bSuccess = !((PFMIFS_FINISHED_INFORMATION)PacketData)->Success;
 * Here param0 is the raw Finished.Success value (0 = clean, non-zero = error flag).
 */
WASM_EXPORT uint32_t sd_fmifs_packet(uint32_t packet_type, uint32_t param0, uint32_t param1) {
    uint32_t pkt_status;
    (void)param1;
    g_last_packet = packet_type;
    g_stat_packets++;

    pkt_status = sd_status_from_packet(packet_type);
    if (pkt_status != SD_STATUS_OK) {
        g_last_error = pkt_status;
    }

    switch (packet_type) {
        case FmIfsPercentCompleted:
            g_percent = (param0 > 100u) ? 100u : param0;
            g_anim_frame = g_percent % 3u;
            break;

        case FmIfsFinished:
            g_scan_clean = (param0 == 0u) ? 1u : 0u;
            if (!g_scan_clean) {
                g_last_error = SD_STATUS_ERRORS_FOUND;
            }
            break;

        case FmIfsCheckOnReboot:
            g_stat_reboot_queries++;
            g_reboot_requested = g_schedule_reboot ? 1u : 0u;
            break;

        case FmIfsIoError:
            g_stat_io_errors++;
            g_scan_clean = 0u;
            break;

        case FmIfsAccessDenied:
        case FmIfsCantLock:
        case FmIfsNoMediaInDevice:
        case FmIfsMediaWriteProtected:
        case FmIfsIncompatibleFileSystem:
        case FmIfsIncompatibleMedia:
            g_scan_clean = 0u;
            break;

        default:
            break;
    }

    return ((g_flags & SCANDISK_CANCELSCAN) == 0u) ? 1u : 0u;
}

/*
 * Complete current drive pass implementing ThreadChkdsk two-pass /F logic (chkdsk.c lines 173-209).
 * Returns:
 *   0 = drive finished with errors
 *   1 = drive finished clean
 *   2 = rerun same drive on pass 2 with fix enabled (/F)
 */
WASM_EXPORT uint32_t sd_scan_complete_drive(void) {
    if ((g_flags & SCANDISK_CANCELSCAN) != 0u) {
        g_flags &= ~SCANDISK_SCANNING;
        g_phase = SD_PHASE_CANCELLED;
        g_last_status = SD_STATUS_CANCELLED;
        return 0u;
    }
    if (!g_scan_clean && g_autofix && g_scan_pass == 1u) {
        g_all_happy = 0u;
        g_scan_pass = 2u;
        g_percent = 0;
        g_anim_frame = 0;
        g_scan_clean = 0;
        g_stat_fix_passes++;
        g_phase = SD_PHASE_SCANNING_FIX;
        return 2u;
    }

    g_stat_drives_scanned++;
    if (g_scan_clean) {
        g_stat_drives_clean++;
        g_last_status = SD_STATUS_OK;
    } else {
        g_all_happy = 0u;
        g_stat_drives_errors++;
        g_last_status = (g_last_error != SD_STATUS_OK) ? g_last_error : SD_STATUS_ERRORS_FOUND;
    }
    g_current_drive++;
    return g_scan_clean ? 1u : 0u;
}

/*
 * Process FMIFS text message in g_input_buf[0..len) following UpdateStatus
 * and SummaryDialog (chkdsk.c lines 394-550).
 * Returns:
 *   1 = routed numeric summary line to SummaryDialog buffer
 *   2 = formatted status text into g_output_buf (CHKDSK -> ScanDisk)
 *   0 = empty/whitespace line
 */
WASM_EXPORT uint32_t sd_update_status(uint32_t len) {
    uint32_t pos = 0;
    if (len >= SD_INPUT_CAP) {
        len = SD_INPUT_CAP - 1u;
    }
    g_input_buf[len] = 0;

    while (pos < len && is_space_ch(g_input_buf[pos])) {
        pos++;
    }
    if (pos >= len) {
        g_output_buf[0] = 0;
        g_output_len = 0;
        return 0u;
    }

    if (is_num_ch(g_input_buf[pos])) {
        uint32_t num_start = pos;
        uint32_t num_end;
        uint32_t desc_start;
        uint32_t desc_end;
        while (pos < len && g_input_buf[pos] != ' ' &&
               g_input_buf[pos] != '\r' && g_input_buf[pos] != '\n') {
            pos++;
        }
        num_end = pos;
        store_summary_token(&g_input_buf[num_start], num_end - num_start);
        if (pos < len && g_input_buf[pos] == ' ') {
            pos++;
        }
        desc_start = pos;
        while (pos < len && g_input_buf[pos] != '\r' && g_input_buf[pos] != '\n') {
            pos++;
        }
        desc_end = pos;
        store_summary_token(&g_input_buf[desc_start], desc_end - desc_start);
        g_output_len = 0;
        g_output_buf[0] = 0;
        return 1u;
    }

    {
        uint32_t out = 0;
        while (pos < len && g_input_buf[pos] != '\r' && g_input_buf[pos] != '\n' &&
               out < (SD_OUTPUT_CAP - 1u)) {
            if (match_prefix_ci(&g_input_buf[pos], len - pos, "CHKDSK", 6u)) {
                out = append_lit(out, "ScanDisk");
                pos += 6u;
            } else {
                g_output_buf[out++] = g_input_buf[pos++];
            }
        }
        g_output_buf[out] = 0;
        g_output_len = out;
    }
    return 2u;
}

WASM_EXPORT uint32_t sd_get_summary_count(void) {
    return g_summary_count;
}

WASM_EXPORT uint32_t sd_get_summary_entry(uint32_t idx) {
    uint32_t i;
    uint32_t n;
    if (idx >= g_summary_count) {
        g_output_buf[0] = 0;
        g_output_len = 0;
        return 0u;
    }
    n = g_summary_len[idx];
    for (i = 0; i < n; i++) {
        g_output_buf[i] = g_summary_buf[idx][i];
    }
    g_output_buf[n] = 0;
    g_output_len = n;
    return n;
}

/* State and statistics getters */
WASM_EXPORT uint32_t sd_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t sd_get_available_drives(void) { return g_available_drives; }
WASM_EXPORT uint32_t sd_get_selected_drives(void) { return g_selected_drives; }
WASM_EXPORT uint32_t sd_get_sage_id(void) { return g_sage_id; }
WASM_EXPORT uint32_t sd_get_autofix(void) { return g_autofix; }
WASM_EXPORT uint32_t sd_get_surface(void) { return g_surface; }
WASM_EXPORT uint32_t sd_get_schedule_reboot(void) { return g_schedule_reboot; }
WASM_EXPORT uint32_t sd_get_reboot_requested(void) { return g_reboot_requested; }
WASM_EXPORT uint32_t sd_get_phase(void) { return g_phase; }
WASM_EXPORT uint32_t sd_get_current_drive(void) { return g_current_drive; }
WASM_EXPORT uint32_t sd_get_pass(void) { return g_scan_pass; }
WASM_EXPORT uint32_t sd_get_percent(void) { return g_percent; }
WASM_EXPORT uint32_t sd_get_anim_frame(void) { return g_anim_frame; }
WASM_EXPORT uint32_t sd_get_scan_clean(void) { return g_scan_clean; }
WASM_EXPORT uint32_t sd_get_all_happy(void) { return g_all_happy; }
WASM_EXPORT uint32_t sd_get_last_packet(void) { return g_last_packet; }
WASM_EXPORT uint32_t sd_get_last_status(void) { return g_last_status; }
WASM_EXPORT uint32_t sd_get_last_error(void) { return g_last_error; }
WASM_EXPORT uint32_t sd_get_stat_packets(void) { return g_stat_packets; }
WASM_EXPORT uint32_t sd_get_stat_drives_scanned(void) { return g_stat_drives_scanned; }
WASM_EXPORT uint32_t sd_get_stat_drives_clean(void) { return g_stat_drives_clean; }
WASM_EXPORT uint32_t sd_get_stat_drives_errors(void) { return g_stat_drives_errors; }
WASM_EXPORT uint32_t sd_get_stat_fix_passes(void) { return g_stat_fix_passes; }
WASM_EXPORT uint32_t sd_get_stat_io_errors(void) { return g_stat_io_errors; }
WASM_EXPORT uint32_t sd_get_stat_reboot_queries(void) { return g_stat_reboot_queries; }

/* Unused helper check placeholder kept out; ensure static str_len_limited isn't unused */
WASM_EXPORT uint32_t sd_output_strlen(void) {
    return str_len_limited(g_output_buf, SD_OUTPUT_CAP);
}
