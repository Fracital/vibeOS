/*
 * Standalone freestanding C -> WASM port of NT 5.1 Disk Defragmenter (dfrgui)
 * engine state machine, command dispatch, button-enable logic, fragmentation
 * analysis, recommendation threshold, and free-space futility helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/dfrg/inc/dfrgcmn.h
 *   base/fs/utils/dfrg/dfrgui/dfrgctl.h
 *   base/fs/utils/dfrg/dfrgui/dfrgctl.cpp
 *   base/fs/utils/dfrg/dfrgui/vollist.cpp
 *   base/fs/utils/dfrg/dfrgui/dlgrpt.cpp
 *   base/fs/utils/dfrg/fssubs.cpp
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Engine states (base/fs/utils/dfrg/inc/dfrgcmn.h) */
#define ENGINE_STATE_NULL              0u
#define ENGINE_STATE_IDLE              1u
#define ENGINE_STATE_RUNNING           2u

/* Defrag modes (base/fs/utils/dfrg/inc/dfrgcmn.h) */
#define DFRG_MODE_NONE                 0u
#define DFRG_MODE_ANALYZE              1u
#define DFRG_MODE_DEFRAG               2u
#define DEFRAG_FAILED                  0x10000000u

/* Defrag states (base/fs/utils/dfrg/inc/dfrgcmn.h) */
#define DEFRAG_STATE_NONE              0u
#define DEFRAG_STATE_USER_STOPPED      1u
#define DEFRAG_STATE_ANALYZING         2u
#define DEFRAG_STATE_ANALYZED          3u
#define DEFRAG_STATE_REANALYZING       4u
#define DEFRAG_STATE_DEFRAGMENTING     5u
#define DEFRAG_STATE_DEFRAGMENTED      6u
#define DEFRAG_STATE_ENGINE_DEAD       7u
#define DEFRAG_STATE_BOOT_OPTIMIZING   8u

/* Engine/UI command IDs (base/fs/utils/dfrg/inc/dfrgcmn.h) */
#define ID_ANALYZE                     8100u
#define ID_DEFRAG                      8101u
#define ID_STOP                        8102u
#define ID_PAUSE                       8103u
#define ID_CONTINUE                    8104u
#define ID_ABORT                       8105u
#define ID_INITIALIZE_DRIVE            8106u
#define ID_SETDISPDIMENSIONS           8107u
#define ID_INIT_VOLUME_COMM            8108u
#define ID_PAUSE_ON_SNAPSHOT           8109u
#define ID_ABORT_ON_SNAPSHOT           8110u
#define ID_REPORT                      8500u
#define ID_REFRESH                     8501u
#define ID_HELP_CONTENTS               8502u
#define ID_ABORTANDSTART               8503u

/* Engine error codes (base/fs/utils/dfrg/inc/dfrgcmn.h) */
#define ENG_NOERR                      0u
#define ENG_USER_CANCELLED             1u
#define ENGERR_BAD_PARAM               2u
#define ENGERR_UNKNOWN                 3u
#define ENGERR_NOMEM                   4u
#define ENGERR_GENERAL                 5u
#define ENGERR_SYSTEM                  6u
#define ENGERR_LOW_FREESPACE           7u
#define ENGERR_CORRUPT_MFT             8u
#define ENGERR_RETRY                   9u

/* Thresholds from NT 5.1 source */
/* dlgrpt.cpp:663: (PercentDiskFragged + FreeSpaceFragPercent) / 2 > 10 */
#define DFRG_RECOMMEND_FRAG_PERCENT    10u
/* fssubs.cpp:1239: DWORD dwFreeSpaceErrorLevel = 15; */
#define DFRG_FREE_SPACE_ERR_DEFAULT    15u
/* vollist.cpp:1306: > 50 clamped to 50 */
#define DFRG_FREE_SPACE_ERR_MAX        50u
/* vollist.cpp:1274: hard-coded 1 GiB usable free space bypass */
#define DFRG_USABLE_FREE_MIN_MB        1024u

/* Button enable bitmask for CDfrgCtl::SetButtonState (dfrgctl.cpp:1784) */
#define DFRG_BTN_ANALYZE               0x01u
#define DFRG_BTN_DEFRAG                0x02u
#define DFRG_BTN_PAUSE                 0x04u
#define DFRG_BTN_STOP                  0x08u
#define DFRG_BTN_REPORT                0x10u

/* Status code enum matching CVolume::SetStatusString (vollist.cpp:1202) */
#define DFRG_STATUS_NONE               0u
#define DFRG_STATUS_ANALYZING          1u
#define DFRG_STATUS_ANALYZED           2u
#define DFRG_STATUS_REANALYZING        3u
#define DFRG_STATUS_DEFRAGMENTING      4u
#define DFRG_STATUS_DEFRAGMENTED       5u
#define DFRG_STATUS_ENGINE_DEAD        6u
#define DFRG_STATUS_PAUSED             7u
#define DFRG_STATUS_PAUSED_SNAPSHOT    8u
#define DFRG_STATUS_USER_STOPPED       9u

/* Pass phase enum matching CDfrgCtl::PaintGraphicsWindow (dfrgctl.cpp:935) */
#define DFRG_PHASE_NONE                0u
#define DFRG_PHASE_MOVING              1u
#define DFRG_PHASE_COMPACTING          2u

#define DFRG_MAX_VOLUMES               8u
#define DFRG_MAX_PASS                  7u

typedef struct {
    uint32_t engine_state;
    uint32_t defrag_state;
    uint32_t defrag_mode;
    uint32_t paused;
    uint32_t paused_by_snapshot;
    uint32_t stopped_by_user;
    uint32_t percent_done;
    uint32_t pass;
    uint32_t last_error;
    uint32_t total_mb;
    uint32_t free_mb;
    uint32_t usable_free_mb;
    uint32_t total_files;
    uint32_t fragged_files;
    uint32_t excess_frags;
    uint32_t percent_disk_fragged;
    uint32_t free_space_frag_percent;
    uint32_t commands_handled;
    uint32_t state_changes;
} dfrg_vol_t;

static dfrg_vol_t g_vols[DFRG_MAX_VOLUMES];
static uint32_t g_selected_vol;
static uint32_t g_locked;
static uint32_t g_is_ok_to_run = 1u;

static uint32_t clamp_pct(uint32_t val) {
    if (val > 100u) {
        return 100u;
    }
    return val;
}

/* Overflow-safe 32-bit percentage: floor((num * 100) / den), clamped to 100. */
static uint32_t calc_pct_u32(uint32_t num, uint32_t den) {
    uint32_t n = num;
    uint32_t d = den;
    if (d == 0u || n == 0u) {
        return 0u;
    }
    if (n >= d) {
        return 100u;
    }
    while (n > 42949672u) {
        n >>= 1u;
        d >>= 1u;
    }
    if (d == 0u) {
        return 0u;
    }
    return clamp_pct((n * 100u) / d);
}

static void zero_volume(dfrg_vol_t *v) {
    v->engine_state = ENGINE_STATE_NULL;
    v->defrag_state = DEFRAG_STATE_NONE;
    v->defrag_mode = DFRG_MODE_NONE;
    v->paused = 0u;
    v->paused_by_snapshot = 0u;
    v->stopped_by_user = 0u;
    v->percent_done = 0u;
    v->pass = 0u;
    v->last_error = ENG_NOERR;
    v->total_mb = 0u;
    v->free_mb = 0u;
    v->usable_free_mb = 0u;
    v->total_files = 0u;
    v->fragged_files = 0u;
    v->excess_frags = 0u;
    v->percent_disk_fragged = 0u;
    v->free_space_frag_percent = 0u;
    v->commands_handled = 0u;
    v->state_changes = 0u;
}

static dfrg_vol_t *cur_vol(void) {
    if (g_selected_vol >= DFRG_MAX_VOLUMES) {
        return &g_vols[0];
    }
    return &g_vols[g_selected_vol];
}

/* CVolume::DefragState transition rules (vollist.cpp:1174-1193) */
static void set_defrag_state(dfrg_vol_t *v, uint32_t new_state) {
    if (v->defrag_state < DEFRAG_STATE_ANALYZED &&
        new_state == DEFRAG_STATE_REANALYZING) {
        new_state = DEFRAG_STATE_ANALYZING;
    }
    if (new_state == v->defrag_state) {
        return;
    }
    v->defrag_state = new_state;
    v->state_changes += 1u;
}

/* CVolume::StoppedByUser (vollist.cpp:1096-1117) */
static void set_stopped_by_user(dfrg_vol_t *v, uint32_t stopped) {
    uint32_t s = stopped ? 1u : 0u;
    if (s && s == v->stopped_by_user) {
        return;
    }
    v->stopped_by_user = s;
    if (s) {
        set_defrag_state(v, DEFRAG_STATE_USER_STOPPED);
    }
    v->percent_done = 0u;
}

WASM_EXPORT void dfrgui_reset(void) {
    uint32_t i;
    for (i = 0u; i < DFRG_MAX_VOLUMES; i++) {
        zero_volume(&g_vols[i]);
    }
    g_selected_vol = 0u;
    g_locked = 0u;
    g_is_ok_to_run = 1u;
}

WASM_EXPORT uint32_t dfrgui_select_volume(uint32_t vol_idx) {
    if (vol_idx >= DFRG_MAX_VOLUMES) {
        return 0u;
    }
    g_selected_vol = vol_idx;
    return 1u;
}

WASM_EXPORT void dfrgui_set_lock(uint32_t locked) {
    g_locked = locked ? 1u : 0u;
}

WASM_EXPORT void dfrgui_set_ok_to_run(uint32_t ok) {
    g_is_ok_to_run = ok ? 1u : 0u;
}

/* CDfrgCtl::get_EngineState (dfrgctl.cpp:575) */
WASM_EXPORT uint32_t dfrgui_get_engine_state(void) {
    return cur_vol()->engine_state;
}

WASM_EXPORT uint32_t dfrgui_get_defrag_state(void) {
    return cur_vol()->defrag_state;
}

/* CDfrgCtl::get_IsEngineRunning (dfrgctl.cpp:594) */
WASM_EXPORT uint32_t dfrgui_is_engine_running(void) {
    return (cur_vol()->engine_state == ENGINE_STATE_RUNNING) ? 1u : 0u;
}

/* CDfrgCtl::get_IsEnginePaused (dfrgctl.cpp:626) */
WASM_EXPORT uint32_t dfrgui_is_engine_paused(void) {
    return cur_vol()->paused ? 1u : 0u;
}

/* CDfrgCtl::get_IsDefragInProcess (dfrgctl.cpp:645) */
WASM_EXPORT uint32_t dfrgui_is_defrag_in_process(void) {
    uint32_t i;
    for (i = 0u; i < DFRG_MAX_VOLUMES; i++) {
        if (g_vols[i].engine_state == ENGINE_STATE_RUNNING) {
            return 1u;
        }
    }
    return 0u;
}

/* CDfrgCtl::get_IsVolListLocked (dfrgctl.cpp:657) */
WASM_EXPORT uint32_t dfrgui_is_vol_list_locked(void) {
    return g_locked ? 1u : 0u;
}

/* CDfrgCtl::get_IsOkToRun (dfrgctl.cpp:611) */
WASM_EXPORT uint32_t dfrgui_is_ok_to_run(void) {
    return g_is_ok_to_run ? 1u : 0u;
}

/* CVolume::IsReportOKToDisplay (vollist.cpp:1084) */
WASM_EXPORT uint32_t dfrgui_get_report_status(void) {
    dfrg_vol_t *v = cur_vol();
    return (v->engine_state == ENGINE_STATE_IDLE && !v->stopped_by_user) ? 1u : 0u;
}

/* CDfrgCtl::SetButtonState (dfrgctl.cpp:1784) */
WASM_EXPORT uint32_t dfrgui_get_button_mask(void) {
    dfrg_vol_t *v = cur_vol();
    uint32_t mask = 0u;
    if (g_locked || !g_is_ok_to_run) {
        return 0u;
    }
    if (v->engine_state == ENGINE_STATE_RUNNING) {
        mask |= DFRG_BTN_PAUSE | DFRG_BTN_STOP;
    } else {
        mask |= DFRG_BTN_ANALYZE | DFRG_BTN_DEFRAG;
        if (v->engine_state == ENGINE_STATE_IDLE && !v->stopped_by_user) {
            mask |= DFRG_BTN_REPORT;
        }
    }
    return mask;
}

/* CVolume::SetStatusString (vollist.cpp:1202) */
WASM_EXPORT uint32_t dfrgui_get_status_code(void) {
    dfrg_vol_t *v = cur_vol();
    if (v->stopped_by_user) {
        return DFRG_STATUS_USER_STOPPED;
    }
    if (v->paused) {
        if (v->paused_by_snapshot) {
            return DFRG_STATUS_PAUSED_SNAPSHOT;
        }
        return DFRG_STATUS_PAUSED;
    }
    switch (v->defrag_state) {
    case DEFRAG_STATE_ANALYZING:
        return DFRG_STATUS_ANALYZING;
    case DEFRAG_STATE_ANALYZED:
        return DFRG_STATUS_ANALYZED;
    case DEFRAG_STATE_REANALYZING:
        return DFRG_STATUS_REANALYZING;
    case DEFRAG_STATE_BOOT_OPTIMIZING:
    case DEFRAG_STATE_DEFRAGMENTING:
        return DFRG_STATUS_DEFRAGMENTING;
    case DEFRAG_STATE_DEFRAGMENTED:
        return DFRG_STATUS_DEFRAGMENTED;
    case DEFRAG_STATE_ENGINE_DEAD:
        return DFRG_STATUS_ENGINE_DEAD;
    default:
        return DFRG_STATUS_NONE;
    }
}

/* CDfrgCtl::PaintGraphicsWindow pass phase (dfrgctl.cpp:935-947) */
WASM_EXPORT uint32_t dfrgui_get_pass_phase(void) {
    dfrg_vol_t *v = cur_vol();
    if (v->defrag_state == DEFRAG_STATE_BOOT_OPTIMIZING) {
        return DFRG_PHASE_COMPACTING;
    }
    if (v->defrag_state == DEFRAG_STATE_DEFRAGMENTING) {
        if (v->pass == 2u || v->pass == 4u || v->pass == 6u) {
            return DFRG_PHASE_COMPACTING;
        }
        return DFRG_PHASE_MOVING;
    }
    return DFRG_PHASE_NONE;
}

/* CDfrgCtl::put_Command (dfrgctl.cpp:702) */
WASM_EXPORT uint32_t dfrgui_command(uint32_t cmd) {
    dfrg_vol_t *v = cur_vol();

    switch (cmd) {
    case ID_ANALYZE:
        if (g_locked || !g_is_ok_to_run || v->engine_state == ENGINE_STATE_RUNNING) {
            return 0u;
        }
        v->stopped_by_user = 0u;
        v->paused = 0u;
        v->paused_by_snapshot = 0u;
        v->percent_done = 0u;
        v->pass = 0u;
        v->last_error = ENG_NOERR;
        v->defrag_mode = DFRG_MODE_ANALYZE;
        v->engine_state = ENGINE_STATE_RUNNING;
        set_defrag_state(v, DEFRAG_STATE_ANALYZING);
        v->commands_handled += 1u;
        return 1u;

    case ID_DEFRAG:
        if (g_locked || !g_is_ok_to_run || v->engine_state == ENGINE_STATE_RUNNING) {
            return 0u;
        }
        v->stopped_by_user = 0u;
        v->paused = 0u;
        v->paused_by_snapshot = 0u;
        v->percent_done = 0u;
        v->pass = 0u;
        v->last_error = ENG_NOERR;
        v->defrag_mode = DFRG_MODE_DEFRAG;
        v->engine_state = ENGINE_STATE_RUNNING;
        set_defrag_state(v, DEFRAG_STATE_DEFRAGMENTING);
        v->commands_handled += 1u;
        return 1u;

    case ID_PAUSE:
        if (v->engine_state != ENGINE_STATE_RUNNING) {
            return 0u;
        }
        v->paused = 1u;
        v->commands_handled += 1u;
        return 1u;

    case ID_CONTINUE:
        if (v->engine_state != ENGINE_STATE_RUNNING) {
            return 0u;
        }
        v->paused = 0u;
        v->paused_by_snapshot = 0u;
        v->commands_handled += 1u;
        return 1u;

    case ID_STOP:
        if (v->engine_state != ENGINE_STATE_RUNNING) {
            return 0u;
        }
        v->paused = 0u;
        v->paused_by_snapshot = 0u;
        v->engine_state = ENGINE_STATE_IDLE;
        v->last_error = ENG_USER_CANCELLED;
        set_stopped_by_user(v, 1u);
        v->commands_handled += 1u;
        return 1u;

    case ID_ABORT:
        v->paused = 0u;
        v->paused_by_snapshot = 0u;
        v->engine_state = ENGINE_STATE_IDLE;
        v->percent_done = 0u;
        v->last_error = ENG_USER_CANCELLED;
        set_defrag_state(v, DEFRAG_STATE_ENGINE_DEAD);
        v->commands_handled += 1u;
        return 1u;

    case ID_REFRESH:
    case ID_REPORT:
    case ID_HELP_CONTENTS:
        v->commands_handled += 1u;
        return 1u;

    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t dfrgui_set_snapshot_pause(uint32_t paused) {
    dfrg_vol_t *v = cur_vol();
    if (v->engine_state != ENGINE_STATE_RUNNING) {
        return 0u;
    }
    if (paused) {
        v->paused = 1u;
        v->paused_by_snapshot = 1u;
    } else {
        v->paused_by_snapshot = 0u;
        v->paused = 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t dfrgui_set_progress(uint32_t percent_done,
                                         uint32_t pass,
                                         uint32_t defrag_state) {
    dfrg_vol_t *v = cur_vol();
    if (v->engine_state != ENGINE_STATE_RUNNING) {
        return 0u;
    }
    v->percent_done = clamp_pct(percent_done);
    v->pass = (pass > DFRG_MAX_PASS) ? DFRG_MAX_PASS : pass;
    if (defrag_state <= DEFRAG_STATE_BOOT_OPTIMIZING) {
        set_defrag_state(v, defrag_state);
    }
    return 1u;
}

WASM_EXPORT uint32_t dfrgui_complete(uint32_t err_code) {
    dfrg_vol_t *v = cur_vol();
    if (v->engine_state != ENGINE_STATE_RUNNING) {
        return 0u;
    }
    v->paused = 0u;
    v->paused_by_snapshot = 0u;
    v->last_error = err_code;
    v->engine_state = ENGINE_STATE_IDLE;

    if (err_code == ENG_USER_CANCELLED) {
        set_stopped_by_user(v, 1u);
    } else if (err_code != ENG_NOERR) {
        v->defrag_mode |= DEFRAG_FAILED;
        set_defrag_state(v, DEFRAG_STATE_ENGINE_DEAD);
    } else {
        v->percent_done = 100u;
        if ((v->defrag_mode & 0x0Fu) == DFRG_MODE_DEFRAG) {
            set_defrag_state(v, DEFRAG_STATE_DEFRAGMENTED);
        } else {
            set_defrag_state(v, DEFRAG_STATE_ANALYZED);
        }
    }
    return 1u;
}

/* dlgrpt.cpp:663,983: total fragmentation = (PercentDiskFragged + FreeSpaceFragPercent) / 2 */
WASM_EXPORT uint32_t dfrgui_calc_total_frag_percent(uint32_t percent_disk_fragged,
                                                    uint32_t free_space_frag_percent) {
    uint32_t file_frag = clamp_pct(percent_disk_fragged);
    uint32_t free_frag = clamp_pct(free_space_frag_percent);
    return (file_frag + free_frag) / 2u;
}

/* dlgrpt.cpp:663: recommend defrag if average fragmentation exceeds 10% */
WASM_EXPORT uint32_t dfrgui_should_recommend_defrag(uint32_t percent_disk_fragged,
                                                    uint32_t free_space_frag_percent) {
    return (dfrgui_calc_total_frag_percent(percent_disk_fragged,
                                           free_space_frag_percent) > DFRG_RECOMMEND_FRAG_PERCENT)
        ? 1u : 0u;
}

/* vollist.cpp:1306-1311: clamp registry free-space error level to [0, 50] */
WASM_EXPORT uint32_t dfrgui_clamp_free_space_threshold(uint32_t threshold_percent) {
    if (threshold_percent > DFRG_FREE_SPACE_ERR_MAX) {
        return DFRG_FREE_SPACE_ERR_MAX;
    }
    return threshold_percent;
}

/*
 * CVolume::IsDefragFutile (vollist.cpp:1276-1317) and fssubs.cpp:1239.
 * If usable_free_mb >= 1024 (1 GiB), defrag is never considered futile.
 * Passing threshold_percent == 0 uses NT 5.1 default (15%).
 */
WASM_EXPORT uint32_t dfrgui_is_defrag_futile(uint32_t usable_free_mb,
                                             uint32_t total_mb,
                                             uint32_t threshold_percent) {
    uint32_t threshold;
    uint32_t usable_pct;

    if (usable_free_mb >= DFRG_USABLE_FREE_MIN_MB) {
        return 0u;
    }
    if (total_mb == 0u) {
        return 1u;
    }
    threshold = (threshold_percent == 0u)
        ? DFRG_FREE_SPACE_ERR_DEFAULT
        : dfrgui_clamp_free_space_threshold(threshold_percent);
    usable_pct = calc_pct_u32(usable_free_mb, total_mb);
    return (usable_pct < threshold) ? 1u : 0u;
}

/* dlgrpt.cpp:1066: AvgFragsPerFile stored scaled by 100 (e.g. 1.25 -> 125) */
WASM_EXPORT uint32_t dfrgui_calc_avg_frags_per_file_x100(uint32_t total_files,
                                                         uint32_t excess_frags) {
    uint32_t e = excess_frags;
    uint32_t t = total_files;
    if (t == 0u) {
        return 0u;
    }
    while (e > 40000000u) {
        e >>= 1u;
        t >>= 1u;
    }
    if (t == 0u) {
        return 100u;
    }
    return 100u + ((e * 100u) / t);
}

WASM_EXPORT void dfrgui_set_volume_metrics(uint32_t total_mb,
                                           uint32_t free_mb,
                                           uint32_t usable_free_mb,
                                           uint32_t total_files,
                                           uint32_t fragged_files,
                                           uint32_t excess_frags,
                                           uint32_t free_space_frag_percent) {
    dfrg_vol_t *v = cur_vol();
    v->total_mb = total_mb;
    v->free_mb = (free_mb > total_mb) ? total_mb : free_mb;
    v->usable_free_mb = (usable_free_mb > v->free_mb) ? v->free_mb : usable_free_mb;
    v->total_files = total_files;
    v->fragged_files = (fragged_files > total_files) ? total_files : fragged_files;
    v->excess_frags = excess_frags;
    v->percent_disk_fragged = calc_pct_u32(v->fragged_files, v->total_files);
    v->free_space_frag_percent = clamp_pct(free_space_frag_percent);
}

WASM_EXPORT uint32_t dfrgui_get_percent_done(void) {
    return cur_vol()->percent_done;
}

WASM_EXPORT uint32_t dfrgui_get_pass(void) {
    return cur_vol()->pass;
}

WASM_EXPORT uint32_t dfrgui_get_last_error(void) {
    return cur_vol()->last_error;
}

WASM_EXPORT uint32_t dfrgui_get_state_changes(void) {
    return cur_vol()->state_changes;
}

WASM_EXPORT uint32_t dfrgui_get_commands_handled(void) {
    return cur_vol()->commands_handled;
}

WASM_EXPORT uint32_t dfrgui_get_volume_total_frag_percent(void) {
    dfrg_vol_t *v = cur_vol();
    return dfrgui_calc_total_frag_percent(v->percent_disk_fragged,
                                          v->free_space_frag_percent);
}

WASM_EXPORT uint32_t dfrgui_get_volume_recommendation(void) {
    dfrg_vol_t *v = cur_vol();
    return dfrgui_should_recommend_defrag(v->percent_disk_fragged,
                                          v->free_space_frag_percent);
}

WASM_EXPORT uint32_t dfrgui_get_volume_futile(uint32_t threshold_percent) {
    dfrg_vol_t *v = cur_vol();
    return dfrgui_is_defrag_futile(v->usable_free_mb, v->total_mb, threshold_percent);
}
