/*
 * Standalone freestanding C -> WASM port of NT 5.1 autochk.exe boot-time
 * filesystem check parser, exclusion filter, countdown state machine, and
 * volume check dispatcher.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/autochk/autochk.cxx
 *   base/fs/utils/ifsutil/inc/supera.hxx
 *   base/fs/utils/ifsutil/inc/volume.hxx
 *   base/fs/utils/ulib/inc/ifsentry.hxx
 *   base/fs/utils/ulib/inc/ifsserv.hxx
 *   base/fs/utils/ulib/inc/wstring.hxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* CHKDSK_* control flags from ulib/inc/ifsentry.hxx and ulib/inc/ifsserv.hxx */
#define CHKDSK_RECOVER_FREE_SPACE       0x00000002u
#define CHKDSK_RECOVER_ALLOC_SPACE      0x00000004u
#define CHKDSK_RESIZE_LOGFILE           0x00000040u
#define CHKDSK_CHECK_IF_DIRTY           0x00000080u
#define CHKDSK_SKIP_INDEX_SCAN          0x00000200u
#define CHKDSK_SKIP_CYCLE_SCAN          0x00000400u
#define CHKDSK_ALGORITHM_SPECIFIED      0x00000800u
#define CHKDSK_MAX_ALGORITHM_VALUE      50u

/* CHKDSK_EXIT_* codes from ifsutil/inc/supera.hxx */
#define CHKDSK_EXIT_SUCCESS             0u
#define CHKDSK_EXIT_ERRS_FIXED          1u
#define CHKDSK_EXIT_MINOR_ERRS          2u
#define CHKDSK_EXIT_CLEANUP_WORK        2u
#define CHKDSK_EXIT_COULD_NOT_CHK       3u
#define CHKDSK_EXIT_ERRS_NOT_FIXED      3u
#define CHKDSK_EXIT_COULD_NOT_FIX       3u

/* AUTOCHK_TIMEOUT and limits from ifsutil/inc/volume.hxx */
#define AUTOCHK_TIMEOUT_DEFAULT         10u
#define MAX_AUTOCHK_TIMEOUT_VALUE       (3u * 24u * 3600u)
#define BYTES_PER_BOOT_SECTOR           512u
#define FAT_READ_CACHE_BLOCKS           75u

/* FIX_LEVEL enum from ifsutil/inc/volume.hxx */
#define FIX_LEVEL_CHECK_ONLY            0u
#define FIX_LEVEL_TOTAL_FIX             1u
#define FIX_LEVEL_SETUP_SPECIAL         2u

/* InvokeAutoChk return codes from base/fs/utils/autochk/autochk.cxx */
#define INVOKE_RET_SUCCESS              0u
#define INVOKE_RET_FATAL                1u
#define INVOKE_RET_VOLUME_ERROR         2u

/* Parsed switch option bits (internal state mirroring main() booleans) */
#define AUTOCHK_OPT_SETUP_TEXT          0x00000001u /* /t */
#define AUTOCHK_OPT_SETUP_OUTPUT        0x00000002u /* /s */
#define AUTOCHK_OPT_FORCE_CHECK         0x00000004u /* /p (onlyifdirty = FALSE) */
#define AUTOCHK_OPT_RECOVER             0x00000008u /* /r (implies /p) */
#define AUTOCHK_OPT_EXTEND              0x00000010u /* /x (obsolete in NT 5.0) */
#define AUTOCHK_OPT_RESIZE_LOGFILE      0x00000020u /* /l:<kb> */
#define AUTOCHK_OPT_EXCLUDE             0x00000040u /* /k:<drives|guid> */
#define AUTOCHK_OPT_REMOVE_REG          0x00000080u /* /m */
#define AUTOCHK_OPT_SKIP_INDEX          0x00000100u /* /i */
#define AUTOCHK_OPT_SKIP_CYCLE          0x00000200u /* /c */
#define AUTOCHK_OPT_ALGORITHM           0x00000400u /* /i:<chunks> */
#define AUTOCHK_OPT_QUICK               0x00000800u /* /q (tracked; not in XP autochk.cxx) */
#define AUTOCHK_OPT_ALL_DRIVES          0x00001000u /* * target */

/* Parser and validation status codes */
#define AUTOCHK_OK                      0u
#define AUTOCHK_ERR_NO_ARGS             1u
#define AUTOCHK_ERR_BAD_LOGFILE_SIZE    2u
#define AUTOCHK_ERR_BAD_ALGORITHM       3u
#define AUTOCHK_ERR_INDEX_CONFLICT      4u
#define AUTOCHK_ERR_EXTEND_UNSUPPORTED  5u
#define AUTOCHK_ERR_ALL_DRIVES_CONFLICT 6u
#define AUTOCHK_ERR_BAD_EXTEND_ARG      7u
#define AUTOCHK_ERR_SKIP_LIST_FULL      8u
#define AUTOCHK_ERR_EMPTY_TARGET        9u
#define AUTOCHK_ERR_ILLEGAL_RTNCODE     10u

/* Target format classification from autochk.cxx and wstring.hxx */
#define TARGET_NONE                     0u
#define TARGET_ALL_DRIVES               1u
#define TARGET_NT_DRIVE_LETTER          2u /* \??\X: */
#define TARGET_NT_GUID_VOLUME           3u /* \??\Volume{...} */
#define TARGET_OTHER_VOLUME             4u

/* Filesystem type codes matching InvokeAutoChk fsname checks */
#define FS_UNKNOWN                      0u
#define FS_FAT                          1u
#define FS_FAT32                        2u
#define FS_NTFS                         3u
#define FS_UNSUPPORTED                  4u

/* Boot-time countdown and execution phase state machine */
#define PHASE_IDLE                      0u
#define PHASE_PARSE                     1u
#define PHASE_COUNTDOWN                 2u
#define PHASE_SKIPPED_USER              3u
#define PHASE_ENUM_DRIVES               4u
#define PHASE_CHECK_VOLUME              5u
#define PHASE_LOG_BOOTEX                6u
#define PHASE_DEREGISTER                7u
#define PHASE_COMPLETE                  8u
#define PHASE_FAILED                    9u

/* Static buffer capacities (kept well under the 64 KiB wasm stack) */
#define AUTOCHK_INPUT_CAP               1024u
#define AUTOCHK_TARGET_CAP              128u
#define AUTOCHK_MAX_GUID_SKIPS          8u
#define AUTOCHK_GUID_CAP                64u
#define AUTOCHK_MAX_TOKENS              32u
#define AUTOCHK_MAX_LOGFILE_KB          0x003FFFFFu /* avoids 32-bit overflow on * 1024 */

static uint8_t g_input_buf[AUTOCHK_INPUT_CAP];
static uint8_t g_target_buf[AUTOCHK_TARGET_CAP];
static uint32_t g_target_len;
static uint8_t g_target_drive_letter; /* 'A'-'Z' or 0 */
static uint32_t g_target_kind;

static uint8_t g_guid_skips[AUTOCHK_MAX_GUID_SKIPS][AUTOCHK_GUID_CAP];
static uint32_t g_guid_skip_lens[AUTOCHK_MAX_GUID_SKIPS];
static uint32_t g_guid_skip_count;

static uint32_t g_tok_start[AUTOCHK_MAX_TOKENS];
static uint32_t g_tok_len[AUTOCHK_MAX_TOKENS];
static uint32_t g_tok_count;

/* Parsed options and derived state */
static uint32_t g_opt_bits;
static uint32_t g_chkdsk_flags;
static uint32_t g_skip_drive_mask; /* bit 0 = A: .. bit 25 = Z: */
static uint32_t g_logfile_size_bytes;
static uint32_t g_algorithm;
static uint32_t g_suppress_output;
static uint32_t g_sos_option;
static uint32_t g_last_status;
static uint32_t g_last_exit_status;
static uint32_t g_last_invoke_ret;
static uint32_t g_last_process_exit;
static uint32_t g_last_fix_level;
static uint32_t g_last_log_bootex;
static uint32_t g_last_deregister;

/* Countdown and phase state machine */
static uint32_t g_phase;
static uint32_t g_timeout_total_sec;
static uint32_t g_timeout_remaining_sec;

/* Statistics counters */
static uint32_t g_stat_parses;
static uint32_t g_stat_parse_errors;
static uint32_t g_stat_volumes_checked;
static uint32_t g_stat_volumes_skipped_clean;
static uint32_t g_stat_volumes_skipped_k;
static uint32_t g_stat_volumes_failed;
static uint32_t g_stat_bootex_logs;
static uint32_t g_stat_deregisters;
static uint32_t g_stat_countdown_cancels;
static uint32_t g_stat_phase_transitions;

/* Manual byte loops prevent LLVM from emitting memcpy/memset imports. */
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

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t ascii_is_alpha(uint8_t c) {
    uint8_t u = ascii_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t ascii_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t ascii_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t prefix_eq_ci(const uint8_t *s, uint32_t slen,
                             const char *pfx, uint32_t plen) {
    uint32_t i;
    if (slen < plen) {
        return 0u;
    }
    for (i = 0u; i < plen; i++) {
        if (ascii_upper(s[i]) != ascii_upper((uint8_t)pfx[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_upper(a[i]) != ascii_upper(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void set_phase(uint32_t next_phase) {
    if (g_phase != next_phase) {
        g_phase = next_phase;
        g_stat_phase_transitions++;
    }
}

/* Parse unsigned decimal integer; rejects empty strings, signs, and overflow. */
static uint32_t parse_u32_strict(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (!ascii_is_digit(c)) {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out = val;
    return 1u;
}

/* Split command line into whitespace-delimited tokens. */
static uint32_t tokenize(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    g_tok_count = 0u;

    while (pos < len && g_tok_count < AUTOCHK_MAX_TOKENS) {
        uint32_t start;
        while (pos < len && ascii_is_space(buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        start = pos;
        while (pos < len && !ascii_is_space(buf[pos])) {
            pos++;
        }
        g_tok_start[g_tok_count] = start;
        g_tok_len[g_tok_count] = pos - start;
        g_tok_count++;
    }
    return g_tok_count;
}

/* Matches IsGuidVolName() in autochk.cxx using NT_NAME_PREFIX and GUID_VOLNAME_PREFIX. */
static uint32_t is_guid_vol_name_internal(const uint8_t *s, uint32_t len) {
    /* "\??\" (4 chars) + "Volume{" (7 chars) */
    if (len <= 4u) {
        return 0u;
    }
    if (!prefix_eq_ci(s, len, "\\??\\", 4u)) {
        return 0u;
    }
    return prefix_eq_ci(s + 4u, len - 4u, "Volume{", 7u);
}

static uint32_t is_dos_guid_prefix(const uint8_t *s, uint32_t len) {
    /* DOS_GUIDNAME_PREFIX = "\\?\" (4 chars) */
    return prefix_eq_ci(s, len, "\\\\?\\", 4u);
}

static uint32_t add_guid_skip(const uint8_t *s, uint32_t len) {
    uint32_t idx;
    if (g_guid_skip_count >= AUTOCHK_MAX_GUID_SKIPS) {
        return 0u;
    }
    if (len >= AUTOCHK_GUID_CAP) {
        len = AUTOCHK_GUID_CAP - 1u;
    }
    idx = g_guid_skip_count;
    zero_bytes(g_guid_skips[idx], AUTOCHK_GUID_CAP);
    copy_bytes(g_guid_skips[idx], s, len);
    g_guid_skip_lens[idx] = len;
    g_guid_skip_count++;
    return 1u;
}

static void clear_parsed_state(void) {
    uint32_t i;
    g_opt_bits = 0u;
    g_chkdsk_flags = 0u;
    g_skip_drive_mask = 0u;
    g_logfile_size_bytes = 0u;
    g_algorithm = 0u;
    g_suppress_output = 1u;
    g_last_status = AUTOCHK_OK;
    g_last_exit_status = CHKDSK_EXIT_SUCCESS;
    g_last_invoke_ret = INVOKE_RET_SUCCESS;
    g_last_process_exit = 0u;
    g_last_fix_level = FIX_LEVEL_TOTAL_FIX;
    g_last_log_bootex = 0u;
    g_last_deregister = 0u;
    g_target_len = 0u;
    g_target_drive_letter = 0u;
    g_target_kind = TARGET_NONE;
    zero_bytes(g_target_buf, AUTOCHK_TARGET_CAP);
    for (i = 0u; i < AUTOCHK_MAX_GUID_SKIPS; i++) {
        zero_bytes(g_guid_skips[i], AUTOCHK_GUID_CAP);
        g_guid_skip_lens[i] = 0u;
    }
    g_guid_skip_count = 0u;
}

/* Recompute chkdsk_flags exactly as main() in autochk.cxx lines 697-703. */
static uint32_t compute_chkdsk_flags(uint32_t opt_bits) {
    uint32_t flags = 0u;
    uint32_t onlyifdirty = ((opt_bits & AUTOCHK_OPT_FORCE_CHECK) != 0u) ? 0u : 1u;
    uint32_t recover = ((opt_bits & AUTOCHK_OPT_RECOVER) != 0u) ? 1u : 0u;
    uint32_t extend = ((opt_bits & AUTOCHK_OPT_EXTEND) != 0u) ? 1u : 0u;

    if (onlyifdirty != 0u) {
        flags |= CHKDSK_CHECK_IF_DIRTY;
    }
    if (recover != 0u || extend != 0u) {
        flags |= CHKDSK_RECOVER_FREE_SPACE;
    }
    if (recover != 0u) {
        flags |= CHKDSK_RECOVER_ALLOC_SPACE;
    }
    if ((opt_bits & AUTOCHK_OPT_RESIZE_LOGFILE) != 0u) {
        flags |= CHKDSK_RESIZE_LOGFILE;
    }
    if ((opt_bits & AUTOCHK_OPT_SKIP_INDEX) != 0u) {
        flags |= CHKDSK_SKIP_INDEX_SCAN;
    }
    if ((opt_bits & AUTOCHK_OPT_SKIP_CYCLE) != 0u) {
        flags |= CHKDSK_SKIP_CYCLE_SCAN;
    }
    if ((opt_bits & AUTOCHK_OPT_ALGORITHM) != 0u) {
        flags |= CHKDSK_ALGORITHM_SPECIFIED;
    }
    return flags;
}

/* Matches DeregisterAutochk trigger condition in autochk.cxx lines 1003-1011. */
static uint32_t should_deregister(uint32_t chkdsk_flags, uint32_t remove_registry) {
    uint32_t forcing_bits = CHKDSK_RECOVER_ALLOC_SPACE |
                            CHKDSK_RESIZE_LOGFILE |
                            CHKDSK_ALGORITHM_SPECIFIED |
                            CHKDSK_SKIP_INDEX_SCAN |
                            CHKDSK_SKIP_CYCLE_SCAN;
    if ((chkdsk_flags & forcing_bits) != 0u) {
        return 1u;
    }
    if ((chkdsk_flags & CHKDSK_CHECK_IF_DIRTY) == 0u) {
        return 1u;
    }
    if (remove_registry != 0u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t autochk_input_ptr(void) {
    return (uint32_t)(uintptr_t)g_input_buf;
}

WASM_EXPORT uint32_t autochk_input_cap(void) {
    return AUTOCHK_INPUT_CAP;
}

WASM_EXPORT void autochk_reset(void) {
    zero_bytes(g_input_buf, AUTOCHK_INPUT_CAP);
    clear_parsed_state();
    g_sos_option = 0u;
    g_phase = PHASE_IDLE;
    g_timeout_total_sec = AUTOCHK_TIMEOUT_DEFAULT;
    g_timeout_remaining_sec = AUTOCHK_TIMEOUT_DEFAULT;
    g_stat_parses = 0u;
    g_stat_parse_errors = 0u;
    g_stat_volumes_checked = 0u;
    g_stat_volumes_skipped_clean = 0u;
    g_stat_volumes_skipped_k = 0u;
    g_stat_volumes_failed = 0u;
    g_stat_bootex_logs = 0u;
    g_stat_deregisters = 0u;
    g_stat_countdown_cancels = 0u;
    g_stat_phase_transitions = 0u;
}

WASM_EXPORT void autochk_set_sos_option(uint8_t enabled) {
    g_sos_option = (enabled != 0u) ? 1u : 0u;
}

/* Clamps AutoChkTimeOut to [0, MAX_AUTOCHK_TIMEOUT_VALUE] (volume.hxx). */
WASM_EXPORT uint32_t autochk_clamp_timeout(uint32_t seconds) {
    if (seconds > MAX_AUTOCHK_TIMEOUT_VALUE) {
        return MAX_AUTOCHK_TIMEOUT_VALUE;
    }
    return seconds;
}

WASM_EXPORT uint32_t autochk_countdown_start(uint32_t timeout_sec) {
    uint32_t clamped = autochk_clamp_timeout(timeout_sec);
    g_timeout_total_sec = clamped;
    g_timeout_remaining_sec = clamped;
    if (clamped == 0u) {
        set_phase(PHASE_ENUM_DRIVES);
    } else {
        set_phase(PHASE_COUNTDOWN);
    }
    return g_phase;
}

/* Advance countdown timer; non-zero key_pressed cancels to PHASE_SKIPPED_USER. */
WASM_EXPORT uint32_t autochk_countdown_tick(uint32_t elapsed_sec, uint8_t key_pressed) {
    if (g_phase != PHASE_COUNTDOWN) {
        return g_phase;
    }
    if (key_pressed != 0u) {
        g_timeout_remaining_sec = 0u;
        g_stat_countdown_cancels++;
        set_phase(PHASE_SKIPPED_USER);
        return g_phase;
    }
    if (elapsed_sec >= g_timeout_remaining_sec) {
        g_timeout_remaining_sec = 0u;
        set_phase(PHASE_ENUM_DRIVES);
    } else {
        g_timeout_remaining_sec -= elapsed_sec;
    }
    return g_phase;
}

WASM_EXPORT uint32_t autochk_is_drive_excluded(uint8_t letter) {
    uint8_t u = ascii_upper(letter);
    if (u < (uint8_t)'A' || u > (uint8_t)'Z') {
        return 0u;
    }
    return ((g_skip_drive_mask & (1u << (uint32_t)(u - (uint8_t)'A'))) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t autochk_is_guid_vol_name(uint32_t len) {
    if (len > AUTOCHK_INPUT_CAP) {
        len = AUTOCHK_INPUT_CAP;
    }
    return is_guid_vol_name_internal(g_input_buf, len);
}

/*
 * Parse command line stored in g_input_buf[0..len).
 * Matches argv[0] = program name followed by switches and target volume.
 * Returns AUTOCHK_OK (0) or AUTOCHK_ERR_* status code.
 */
WASM_EXPORT uint32_t autochk_parse_cmdline(uint32_t len) {
    uint32_t arg_idx;
    uint32_t target_idx;
    uint32_t all_drives = 0u;

    if (len > AUTOCHK_INPUT_CAP) {
        len = AUTOCHK_INPUT_CAP;
    }

    clear_parsed_state();
    g_stat_parses++;
    set_phase(PHASE_PARSE);

    tokenize(g_input_buf, len);
    if (g_tok_count < 2u) {
        g_last_status = AUTOCHK_ERR_NO_ARGS;
        g_last_process_exit = 1u;
        g_stat_parse_errors++;
        set_phase(PHASE_FAILED);
        return g_last_status;
    }

    for (arg_idx = 1u; arg_idx < g_tok_count; arg_idx++) {
        const uint8_t *tok = g_input_buf + g_tok_start[arg_idx];
        uint32_t tlen = g_tok_len[arg_idx];
        uint8_t sw;

        if (tlen == 0u || (tok[0] != (uint8_t)'/' && tok[0] != (uint8_t)'-')) {
            break;
        }
        if (tlen < 2u) {
            continue;
        }

        sw = ascii_upper(tok[1]);

        if (sw == (uint8_t)'T' && tlen == 2u) {
            g_opt_bits |= AUTOCHK_OPT_SETUP_TEXT;
            continue;
        }
        if (sw == (uint8_t)'S' && tlen == 2u) {
            g_opt_bits |= AUTOCHK_OPT_SETUP_OUTPUT;
            continue;
        }
        if (sw == (uint8_t)'P' && tlen == 2u) {
            g_opt_bits |= AUTOCHK_OPT_FORCE_CHECK;
            continue;
        }
        if (sw == (uint8_t)'R' && tlen == 2u) {
            /* /r implies /p in autochk.cxx */
            g_opt_bits |= (AUTOCHK_OPT_RECOVER | AUTOCHK_OPT_FORCE_CHECK);
            continue;
        }
        if (sw == (uint8_t)'X' && tlen == 2u) {
            /* /x consumes next argument as DOS drive name (obsolete in NT 5.0) */
            g_opt_bits |= (AUTOCHK_OPT_EXTEND | AUTOCHK_OPT_FORCE_CHECK);
            if (arg_idx + 1u >= g_tok_count) {
                g_last_status = AUTOCHK_ERR_BAD_EXTEND_ARG;
                g_last_process_exit = 1u;
                g_stat_parse_errors++;
                set_phase(PHASE_FAILED);
                return g_last_status;
            }
            arg_idx++;
            continue;
        }
        if (sw == (uint8_t)'L') {
            uint32_t kb = 0u;
            g_opt_bits |= AUTOCHK_OPT_RESIZE_LOGFILE;
            if (tlen <= 3u || tok[2] != (uint8_t)':' ||
                !parse_u32_strict(tok + 3u, tlen - 3u, &kb) ||
                kb > AUTOCHK_MAX_LOGFILE_KB) {
                g_last_status = AUTOCHK_ERR_BAD_LOGFILE_SIZE;
                g_last_process_exit = 1u;
                g_stat_parse_errors++;
                set_phase(PHASE_FAILED);
                return g_last_status;
            }
            g_logfile_size_bytes = kb * 1024u;
            continue;
        }
        if (sw == (uint8_t)'K') {
            const uint8_t *val;
            uint32_t vlen;
            uint32_t k;
            g_opt_bits |= AUTOCHK_OPT_EXCLUDE;
            if (tlen <= 3u || tok[2] != (uint8_t)':') {
                continue;
            }
            val = tok + 3u;
            vlen = tlen - 3u;
            if (is_dos_guid_prefix(val, vlen)) {
                if (!add_guid_skip(val, vlen)) {
                    g_last_status = AUTOCHK_ERR_SKIP_LIST_FULL;
                    g_last_process_exit = 1u;
                    g_stat_parse_errors++;
                    set_phase(PHASE_FAILED);
                    return g_last_status;
                }
                continue;
            }
            /* Individual drive letters in /k:CDE... map into a 26-bit mask. */
            for (k = 0u; k < vlen; k++) {
                uint8_t u = ascii_upper(val[k]);
                if (u >= (uint8_t)'A' && u <= (uint8_t)'Z') {
                    g_skip_drive_mask |= (1u << (uint32_t)(u - (uint8_t)'A'));
                }
            }
            continue;
        }
        if (sw == (uint8_t)'M') {
            g_opt_bits |= AUTOCHK_OPT_REMOVE_REG;
            continue;
        }
        if (sw == (uint8_t)'I') {
            if (tlen >= 3u && tok[2] == (uint8_t)':') {
                uint32_t alg = 0u;
                if ((g_opt_bits & AUTOCHK_OPT_SKIP_INDEX) != 0u ||
                    (g_opt_bits & AUTOCHK_OPT_ALGORITHM) != 0u ||
                    !parse_u32_strict(tok + 3u, tlen - 3u, &alg) ||
                    alg > CHKDSK_MAX_ALGORITHM_VALUE) {
                    g_last_status = ((g_opt_bits & (AUTOCHK_OPT_SKIP_INDEX | AUTOCHK_OPT_ALGORITHM)) != 0u)
                                        ? AUTOCHK_ERR_INDEX_CONFLICT
                                        : AUTOCHK_ERR_BAD_ALGORITHM;
                    g_last_process_exit = 1u;
                    g_stat_parse_errors++;
                    set_phase(PHASE_FAILED);
                    return g_last_status;
                }
                g_algorithm = alg;
                g_opt_bits |= (AUTOCHK_OPT_ALGORITHM | AUTOCHK_OPT_FORCE_CHECK);
            } else if ((g_opt_bits & AUTOCHK_OPT_ALGORITHM) != 0u) {
                g_last_status = AUTOCHK_ERR_INDEX_CONFLICT;
                g_last_process_exit = 1u;
                g_stat_parse_errors++;
                set_phase(PHASE_FAILED);
                return g_last_status;
            } else {
                g_opt_bits |= (AUTOCHK_OPT_SKIP_INDEX | AUTOCHK_OPT_FORCE_CHECK);
            }
            continue;
        }
        if (sw == (uint8_t)'C') {
            g_opt_bits |= (AUTOCHK_OPT_SKIP_CYCLE | AUTOCHK_OPT_FORCE_CHECK);
            continue;
        }
        if (sw == (uint8_t)'Q' && tlen == 2u) {
            /* Tracked for callers checking /q; NT 5.1 autochk.cxx does not map it to a flag. */
            g_opt_bits |= AUTOCHK_OPT_QUICK;
            continue;
        }
    }

    target_idx = arg_idx;
    if (target_idx < g_tok_count) {
        const uint8_t *t = g_input_buf + g_tok_start[target_idx];
        uint32_t tlen = g_tok_len[target_idx];
        uint32_t copy_len = (tlen < (AUTOCHK_TARGET_CAP - 1u)) ? tlen : (AUTOCHK_TARGET_CAP - 1u);

        copy_bytes(g_target_buf, t, copy_len);
        g_target_len = copy_len;

        if (tlen >= 1u && t[0] == (uint8_t)'*') {
            all_drives = 1u;
            g_opt_bits |= AUTOCHK_OPT_ALL_DRIVES;
            g_target_kind = TARGET_ALL_DRIVES;
        } else if (tlen == 6u && prefix_eq_ci(t, tlen, "\\??\\", 4u) &&
                   ascii_is_alpha(t[4]) && t[5] == (uint8_t)':') {
            g_target_kind = TARGET_NT_DRIVE_LETTER;
            g_target_drive_letter = ascii_upper(t[4]);
        } else if (is_guid_vol_name_internal(t, tlen)) {
            g_target_kind = TARGET_NT_GUID_VOLUME;
        } else {
            g_target_kind = TARGET_OTHER_VOLUME;
            if (tlen == 2u && ascii_is_alpha(t[0]) && t[1] == (uint8_t)':') {
                g_target_drive_letter = ascii_upper(t[0]);
            }
        }
    }

    /* Output suppression logic from autochk.cxx lines 470-496. */
    g_suppress_output = (g_sos_option != 0u) ? 0u : 1u;
    if ((g_opt_bits & (AUTOCHK_OPT_RECOVER |
                       AUTOCHK_OPT_RESIZE_LOGFILE |
                       AUTOCHK_OPT_ALGORITHM |
                       AUTOCHK_OPT_SKIP_INDEX |
                       AUTOCHK_OPT_SKIP_CYCLE)) != 0u) {
        g_suppress_output = 0u;
    }

    if ((g_opt_bits & AUTOCHK_OPT_EXTEND) != 0u) {
        g_last_status = AUTOCHK_ERR_EXTEND_UNSUPPORTED;
        g_last_process_exit = 1u;
        g_stat_parse_errors++;
        set_phase(PHASE_FAILED);
        return g_last_status;
    }

    if (all_drives != 0u &&
        (g_opt_bits & (AUTOCHK_OPT_EXTEND |
                       AUTOCHK_OPT_SETUP_TEXT |
                       AUTOCHK_OPT_SETUP_OUTPUT)) != 0u) {
        g_last_status = AUTOCHK_ERR_ALL_DRIVES_CONFLICT;
        g_last_process_exit = 1u;
        g_stat_parse_errors++;
        set_phase(PHASE_FAILED);
        return g_last_status;
    }

    g_chkdsk_flags = compute_chkdsk_flags(g_opt_bits);
    g_last_status = AUTOCHK_OK;
    g_last_process_exit = 0u;
    set_phase(PHASE_ENUM_DRIVES);
    return AUTOCHK_OK;
}

/*
 * Dispatch a single volume using InvokeAutoChk() semantics from autochk.cxx.
 *   drive_letter: 'A'-'Z' (0 if none)
 *   fs_type:      FS_UNKNOWN/FS_FAT/FS_FAT32/FS_NTFS/FS_UNSUPPORTED
 *   is_dirty:     0 = clean, 1 = dirty
 *   chkdsk_ok:    1 if ChkDsk() returned TRUE, 0 if FALSE
 *   chkdsk_exit:  CHKDSK_EXIT_* code reported by ChkDsk()
 * Returns InvokeAutoChk return code (0=success, 1=fatal, 2=volume error).
 */
WASM_EXPORT uint32_t autochk_dispatch_volume(
    uint8_t drive_letter,
    uint8_t fs_type,
    uint8_t is_dirty,
    uint8_t chkdsk_ok,
    uint32_t chkdsk_exit
) {
    uint32_t setup_mode = ((g_opt_bits & (AUTOCHK_OPT_SETUP_TEXT | AUTOCHK_OPT_SETUP_OUTPUT)) != 0u) ? 1u : 0u;
    uint32_t all_drives = ((g_opt_bits & AUTOCHK_OPT_ALL_DRIVES) != 0u) ? 1u : 0u;
    uint32_t skip_autochk = 0u;
    uint32_t logging_enabled = 0u;
    uint32_t fix_level = FIX_LEVEL_TOTAL_FIX;
    uint32_t remove_reg = ((g_opt_bits & AUTOCHK_OPT_REMOVE_REG) != 0u) ? 1u : 0u;

    g_last_exit_status = CHKDSK_EXIT_COULD_NOT_FIX;
    g_last_log_bootex = 0u;
    g_last_deregister = 0u;
    g_last_fix_level = FIX_LEVEL_TOTAL_FIX;
    set_phase(PHASE_CHECK_VOLUME);

    if (autochk_is_drive_excluded(drive_letter) != 0u) {
        g_stat_volumes_skipped_k++;
        g_last_invoke_ret = INVOKE_RET_SUCCESS;
        g_last_exit_status = CHKDSK_EXIT_SUCCESS;
        g_last_process_exit = 0u;
        set_phase(PHASE_COMPLETE);
        return INVOKE_RET_SUCCESS;
    }

    /* Dirty check skip rule from autochk.cxx lines 900-910. */
    if ((g_chkdsk_flags & CHKDSK_CHECK_IF_DIRTY) != 0u &&
        (g_chkdsk_flags & CHKDSK_RESIZE_LOGFILE) == 0u &&
        is_dirty == 0u) {
        g_last_exit_status = CHKDSK_EXIT_SUCCESS;
        skip_autochk = 1u;
    }

    if (skip_autochk == 0u) {
        if (fs_type == FS_UNKNOWN || fs_type == FS_UNSUPPORTED) {
            g_stat_volumes_failed++;
            g_last_invoke_ret = INVOKE_RET_VOLUME_ERROR;
            g_last_process_exit = (all_drives == 0u && setup_mode != 0u)
                                      ? CHKDSK_EXIT_COULD_NOT_FIX
                                      : 0u;
            set_phase(PHASE_COMPLETE);
            return INVOKE_RET_VOLUME_ERROR;
        }
        logging_enabled = 1u;
        if (fs_type == FS_NTFS && setup_mode != 0u) {
            fix_level = FIX_LEVEL_SETUP_SPECIAL;
        }
    } else {
        logging_enabled = 0u;
        g_stat_volumes_skipped_clean++;
    }

    g_last_fix_level = fix_level;

    /* Registry deregistration happens before calling ChkDsk (autochk.cxx lines 1003-1011). */
    if (should_deregister(g_chkdsk_flags, remove_reg) != 0u) {
        g_last_deregister = 1u;
        g_stat_deregisters++;
        set_phase(PHASE_DEREGISTER);
    }

    if (skip_autochk == 0u) {
        if (chkdsk_ok == 0u) {
            g_stat_volumes_failed++;
            g_last_invoke_ret = INVOKE_RET_VOLUME_ERROR;
            g_last_exit_status = CHKDSK_EXIT_COULD_NOT_FIX;
            g_last_process_exit = (all_drives == 0u && setup_mode != 0u)
                                      ? CHKDSK_EXIT_COULD_NOT_FIX
                                      : 0u;
            set_phase(PHASE_FAILED);
            return INVOKE_RET_VOLUME_ERROR;
        }
        g_last_exit_status = chkdsk_exit;
        g_stat_volumes_checked++;
    }

    /* BOOTEX.LOG write condition from autochk.cxx lines 1039-1044. */
    if (logging_enabled != 0u &&
        (setup_mode == 0u ||
         g_last_exit_status == CHKDSK_EXIT_ERRS_FIXED ||
         g_last_exit_status == CHKDSK_EXIT_COULD_NOT_FIX)) {
        g_last_log_bootex = 1u;
        g_stat_bootex_logs++;
        set_phase(PHASE_LOG_BOOTEX);
    }

    g_last_invoke_ret = INVOKE_RET_SUCCESS;
    g_last_process_exit = (all_drives == 0u && setup_mode != 0u)
                              ? g_last_exit_status
                              : 0u;
    set_phase(PHASE_COMPLETE);
    return INVOKE_RET_SUCCESS;
}

/* Map InvokeAutoChk return code + mode to process exit code (autochk.cxx lines 723-779). */
WASM_EXPORT uint32_t autochk_map_process_exit(
    uint32_t invoke_ret,
    uint8_t all_drives,
    uint8_t setup_mode,
    uint32_t chkdsk_exit_status
) {
    if (invoke_ret == INVOKE_RET_FATAL) {
        return (all_drives == 0u && setup_mode != 0u) ? CHKDSK_EXIT_COULD_NOT_FIX : 1u;
    }
    if (invoke_ret == INVOKE_RET_SUCCESS || invoke_ret == INVOKE_RET_VOLUME_ERROR) {
        if (all_drives == 0u && setup_mode != 0u) {
            return chkdsk_exit_status;
        }
        return 0u;
    }
    return (all_drives == 0u && setup_mode != 0u) ? CHKDSK_EXIT_COULD_NOT_FIX : 1u;
}

/* Match a DOS GUID skip entry stored in g_input_buf[0..len) against /k: GUID list. */
WASM_EXPORT uint32_t autochk_is_guid_excluded(uint32_t len) {
    uint32_t i;
    if (len > AUTOCHK_INPUT_CAP) {
        len = AUTOCHK_INPUT_CAP;
    }
    for (i = 0u; i < g_guid_skip_count; i++) {
        if (str_eq_ci(g_guid_skips[i], g_guid_skip_lens[i], g_input_buf, len) != 0u) {
            return 1u;
        }
    }
    return 0u;
}

/* Exported getters for state, flags, constants, and stats. */
WASM_EXPORT uint32_t autochk_get_opt_bits(void) { return g_opt_bits; }
WASM_EXPORT uint32_t autochk_get_chkdsk_flags(void) { return g_chkdsk_flags; }
WASM_EXPORT uint32_t autochk_get_skip_drive_mask(void) { return g_skip_drive_mask; }
WASM_EXPORT uint32_t autochk_get_guid_skip_count(void) { return g_guid_skip_count; }
WASM_EXPORT uint32_t autochk_get_logfile_size_bytes(void) { return g_logfile_size_bytes; }
WASM_EXPORT uint32_t autochk_get_algorithm(void) { return g_algorithm; }
WASM_EXPORT uint32_t autochk_get_suppress_output(void) { return g_suppress_output; }
WASM_EXPORT uint32_t autochk_get_target_kind(void) { return g_target_kind; }
WASM_EXPORT uint32_t autochk_get_target_drive_letter(void) { return (uint32_t)g_target_drive_letter; }
WASM_EXPORT uint32_t autochk_get_target_len(void) { return g_target_len; }
WASM_EXPORT uint32_t autochk_get_last_status(void) { return g_last_status; }
WASM_EXPORT uint32_t autochk_get_last_exit_status(void) { return g_last_exit_status; }
WASM_EXPORT uint32_t autochk_get_last_invoke_ret(void) { return g_last_invoke_ret; }
WASM_EXPORT uint32_t autochk_get_last_process_exit(void) { return g_last_process_exit; }
WASM_EXPORT uint32_t autochk_get_last_fix_level(void) { return g_last_fix_level; }
WASM_EXPORT uint32_t autochk_get_last_log_bootex(void) { return g_last_log_bootex; }
WASM_EXPORT uint32_t autochk_get_last_deregister(void) { return g_last_deregister; }
WASM_EXPORT uint32_t autochk_get_phase(void) { return g_phase; }
WASM_EXPORT uint32_t autochk_get_timeout_total_sec(void) { return g_timeout_total_sec; }
WASM_EXPORT uint32_t autochk_get_timeout_remaining_sec(void) { return g_timeout_remaining_sec; }
WASM_EXPORT uint32_t autochk_get_default_timeout(void) { return AUTOCHK_TIMEOUT_DEFAULT; }
WASM_EXPORT uint32_t autochk_get_max_timeout(void) { return MAX_AUTOCHK_TIMEOUT_VALUE; }
WASM_EXPORT uint32_t autochk_get_max_algorithm(void) { return CHKDSK_MAX_ALGORITHM_VALUE; }
WASM_EXPORT uint32_t autochk_get_sector_size(void) { return BYTES_PER_BOOT_SECTOR; }
WASM_EXPORT uint32_t autochk_get_fat_cache_blocks(void) { return FAT_READ_CACHE_BLOCKS; }

WASM_EXPORT uint32_t autochk_get_stat_parses(void) { return g_stat_parses; }
WASM_EXPORT uint32_t autochk_get_stat_parse_errors(void) { return g_stat_parse_errors; }
WASM_EXPORT uint32_t autochk_get_stat_volumes_checked(void) { return g_stat_volumes_checked; }
WASM_EXPORT uint32_t autochk_get_stat_volumes_skipped_clean(void) { return g_stat_volumes_skipped_clean; }
WASM_EXPORT uint32_t autochk_get_stat_volumes_skipped_k(void) { return g_stat_volumes_skipped_k; }
WASM_EXPORT uint32_t autochk_get_stat_volumes_failed(void) { return g_stat_volumes_failed; }
WASM_EXPORT uint32_t autochk_get_stat_bootex_logs(void) { return g_stat_bootex_logs; }
WASM_EXPORT uint32_t autochk_get_stat_deregisters(void) { return g_stat_deregisters; }
WASM_EXPORT uint32_t autochk_get_stat_countdown_cancels(void) { return g_stat_countdown_cancels; }
WASM_EXPORT uint32_t autochk_get_stat_phase_transitions(void) { return g_stat_phase_transitions; }
