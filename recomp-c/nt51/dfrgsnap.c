/*
 * Standalone freestanding C -> WASM port of NT 5.1 Disk Defragmenter MMC snap-in
 * (dfrgsnap) command routing, menu/button enablement matrix, notify status
 * classifier, remote machine name check, and volume entry state helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/dfrg/dfrgsnap/dfrgsnapin.h
 *   base/fs/utils/dfrg/dfrgsnap/dfrgsnapin.cpp
 *   base/fs/utils/dfrg/dfrgsnap/dfrgsnaphelp.h
 *   base/fs/utils/dfrg/dfrgsnap/resource.h
 *   base/fs/utils/dfrg/inc/dfrgcmn.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ABI version for dfrgsnap WASM helpers */
#define DFRGSNAP_ABI_VERSION                1u

/* Menu / toolbar command identifiers (dfrgsnapin.h) */
#define IDM_NOTHING                         0u
#define IDM_ANALYZE                         1u
#define IDM_DEFRAG                          2u
#define IDM_CONTINUE                        3u
#define IDM_PAUSE                           4u
#define IDM_STOP                            5u
#define IDM_REFRESH                         6u
#define IDM_REPORT                          7u

/* CUSTOM_VIEW_ID (dfrgsnapin.h) */
#define VIEW_DEFAULT_LV                     0u
#define VIEW_DEFRAG_OCX                     1u

#define NUM_DEFRAG_BUTTONS                  6u

/* Session state property indices used by GetSessionState() (dfrgsnapin.h) */
#define IS_ENGINE_PAUSED                    0u
#define IS_ENGINE_RUNNING                   1u
#define IS_DEFRAG_IN_PROCESS                2u
#define IS_VOLLIST_LOCKED                   3u
#define IS_REPORT_AVAILABLE                 4u
#define IS_OK_TO_RUN                        5u
#define DFRG_INTERFACE_COUNT                6u

/* Column max lengths in CDfrgSnapinData (dfrgsnapin.h) */
#define DFRGSNAP_COL_NAME_MAX               50u
#define DFRGSNAP_COL_TYPE_MAX               50u
#define DFRGSNAP_COL_DESC_MAX               100u

/* Resource IDs (resource.h) */
#define IDS_PROJNAME                        100u
#define IDB_DFRGSNAPIN_16                   101u
#define IDB_DFRGSNAPIN_32                   102u
#define IDS_DFRGSNAPIN_DESC                 103u
#define IDS_DFRGSNAPIN_PROVIDER             104u
#define IDS_DFRGSNAPIN_VERSION              105u
#define IDR_DFRGSNAPIN                      106u

/* Engine states (inc/dfrgcmn.h) */
#define ENGINE_STATE_NULL                   0u
#define ENGINE_STATE_IDLE                   1u
#define ENGINE_STATE_RUNNING                2u

/* Defrag modes (inc/dfrgcmn.h) */
#define DFRG_MODE_NONE                      0u
#define DFRG_MODE_ANALYZE                   1u
#define DFRG_MODE_DEFRAG                    2u
#define DEFRAG_FAILED                       0x10000000u

/* DefragState() values (inc/dfrgcmn.h) */
#define DEFRAG_STATE_NONE                   0u
#define DEFRAG_STATE_USER_STOPPED           1u
#define DEFRAG_STATE_ANALYZING              2u
#define DEFRAG_STATE_ANALYZED               3u
#define DEFRAG_STATE_REANALYZING            4u
#define DEFRAG_STATE_DEFRAGMENTING          5u
#define DEFRAG_STATE_DEFRAGMENTED           6u
#define DEFRAG_STATE_ENGINE_DEAD            7u
#define DEFRAG_STATE_BOOT_OPTIMIZING        8u

/* Engine/UI WM_COMMAND IDs (inc/dfrgcmn.h) */
#define ID_ANALYZE                          8100u
#define ID_DEFRAG                           8101u
#define ID_STOP                             8102u
#define ID_PAUSE                            8103u
#define ID_CONTINUE                         8104u
#define ID_ABORT                            8105u
#define ID_INITIALIZE_DRIVE                 8106u
#define ID_SETDISPDIMENSIONS                8107u
#define ID_INIT_VOLUME_COMM                 8108u
#define ID_PAUSE_ON_SNAPSHOT                8109u
#define ID_ABORT_ON_SNAPSHOT                8110u

#define ID_REPORT                           8500u
#define ID_REFRESH                          8501u
#define ID_HELP_CONTENTS                    8502u
#define ID_ABORTANDSTART                    8503u

/* Win32 / COM HRESULT constants returned by dfrgsnapin.cpp */
#define HR_S_OK                             0x00000000u
#define HR_S_FALSE                          0x00000001u
#define HR_E_NOTIMPL                        0x80004001u
#define HR_E_FAIL                           0x80004005u
#define HR_E_UNEXPECTED                     0x8000FFFFu
#define HR_E_OUTOFMEMORY                    0x8007000Eu
#define HR_E_INVALIDARG                     0x80070057u
#define HR_DV_E_CLIPFORMAT                  0x8004006Au

/* MMC_NOTIFY_TYPE subset handled in dfrgsnapin.cpp */
#define MMCN_ACTIVATE                       0x8001u
#define MMCN_ADD_IMAGES                     0x8002u
#define MMCN_BTN_CLICK                      0x8003u
#define MMCN_CLICK                          0x8004u
#define MMCN_CONTEXTHELP                    0x8007u
#define MMCN_DBLCLICK                       0x8008u
#define MMCN_EXPAND                         0x800Au
#define MMCN_INITOCX                        0x800Cu
#define MMCN_PROPERTY_CHANGE                0x800Eu
#define MMCN_REMOVE_CHILDREN                0x8012u
#define MMCN_RESTORE_VIEW                   0x8014u
#define MMCN_SELECT                         0x8015u
#define MMCN_SHOW                           0x8016u
#define MMCN_VIEW_CHANGE                    0x8017u

/* Context menu insertion flags and item states (mmc.h / winuser.h) */
#define CCM_INSERTIONALLOWED_TOP            0x00000001u
#define CCM_INSERTIONALLOWED_VIEW           0x00000008u
#define MMC_VIEW_OPTIONS_NOLISTVIEWS        0x00000001u

/* Menu enablement bitmask returned by dfrgsnap_eval_menu_state */
#define MENU_BTN_ANALYZE                    0x00000001u
#define MENU_BTN_DEFRAG                     0x00000002u
#define MENU_BTN_PAUSE_OR_RESUME            0x00000004u
#define MENU_BTN_STOP                       0x00000008u
#define MENU_BTN_REPORT                     0x00000010u
#define MENU_BTN_REFRESH                    0x00000020u
#define MENU_BTN_USE_RESUME                 0x00000100u
#define MENU_POPULATED                      0x00000200u

/* View kind returned by dfrgsnap_get_result_view_kind */
#define RESULT_VIEW_NONE                    0u
#define RESULT_VIEW_LOCAL_OCX               1u
#define RESULT_VIEW_REMOTED_HTML            2u

/* Snap-in node role flags */
#define NODE_SCOPE_PRIMARY                  0u
#define NODE_SCOPE_EXTENSION                1u

/* Volume state bit flags for static volume table */
#define VOL_FLAG_USED                       0x01u
#define VOL_FLAG_LOCKED                     0x02u
#define VOL_FLAG_REPORT_READY               0x04u
#define VOL_FLAG_PAUSED                     0x08u
#define VOL_FLAG_FAILED                     0x10u

/* DNS_MAX_NAME_LENGTH from dfrgsnapin.cpp */
#define DFRGSNAP_MAX_MACHINE_NAME           255u
#define DFRGSNAP_MAX_VOLUMES                32u

struct dfrgsnap_volume {
    uint8_t flags;
    uint8_t engine_state;
    uint8_t defrag_state;
    uint8_t defrag_mode;
    uint8_t drive_letter;
    uint8_t pad0;
    uint8_t pad1;
    uint8_t pad2;
};

struct dfrgsnap_state {
    uint32_t initialized;
    uint32_t view_id;
    uint32_t is_remoted;
    uint32_t is_scope_item;
    uint32_t is_ok_to_run;
    uint32_t is_vollist_locked;
    uint32_t selected_volume;
    uint32_t volume_count;
    uint32_t stat_commands;
    uint32_t stat_menu_evals;
    uint32_t stat_notifies;
    uint32_t stat_remote_checks;
    struct dfrgsnap_volume volumes[DFRGSNAP_MAX_VOLUMES];
};

static struct dfrgsnap_state g_state;
static uint8_t g_name_buf_a[DFRGSNAP_MAX_MACHINE_NAME + 1u];
static uint8_t g_name_buf_b[DFRGSNAP_MAX_MACHINE_NAME + 1u];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t copy_machine_name(uint8_t *dst, const uint8_t *src, uint32_t max_len) {
    uint32_t i = 0u;
    if (max_len > DFRGSNAP_MAX_MACHINE_NAME) {
        max_len = DFRGSNAP_MAX_MACHINE_NAME;
    }
    while (i < max_len) {
        uint8_t c = src[i];
        if (c == 0u) {
            break;
        }
        dst[i] = to_upper_ascii(c);
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint32_t is_engine_running_on_volume(const struct dfrgsnap_volume *vol) {
    return (vol->engine_state == ENGINE_STATE_RUNNING) ? 1u : 0u;
}

static uint32_t is_any_volume_running(void) {
    uint32_t i;
    for (i = 0u; i < DFRGSNAP_MAX_VOLUMES; i++) {
        if ((g_state.volumes[i].flags & VOL_FLAG_USED) != 0u &&
            g_state.volumes[i].engine_state == ENGINE_STATE_RUNNING) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dfrgsnap_abi_version(void) {
    return DFRGSNAP_ABI_VERSION;
}

WASM_EXPORT uint32_t dfrgsnap_reset(void) {
    zero_bytes((uint8_t *)&g_state, (uint32_t)sizeof(g_state));
    zero_bytes(g_name_buf_a, (uint32_t)sizeof(g_name_buf_a));
    zero_bytes(g_name_buf_b, (uint32_t)sizeof(g_name_buf_b));
    g_state.initialized = 1u;
    g_state.view_id = VIEW_DEFRAG_OCX;
    g_state.is_ok_to_run = 1u;
    g_state.is_scope_item = 1u;
    g_state.selected_volume = DFRGSNAP_MAX_VOLUMES;
    return HR_S_OK;
}

WASM_EXPORT uint32_t dfrgsnap_get_name_buf_a_ptr(void) {
    return (uint32_t)(unsigned long)g_name_buf_a;
}

WASM_EXPORT uint32_t dfrgsnap_get_name_buf_b_ptr(void) {
    return (uint32_t)(unsigned long)g_name_buf_b;
}

/*
 * Mirrors CDfrgSnapinData::Command() in dfrgsnapin.cpp:
 * maps MMC menu IDM_* command identifiers to engine/UI ID_* messages.
 * Returns 0 if the command is not recognized.
 */
WASM_EXPORT uint32_t dfrgsnap_map_command(uint32_t idm_cmd) {
    g_state.stat_commands++;
    switch (idm_cmd) {
    case IDM_ANALYZE:
        return ID_ANALYZE;
    case IDM_DEFRAG:
        return ID_DEFRAG;
    case IDM_CONTINUE:
        return ID_CONTINUE;
    case IDM_PAUSE:
        return ID_PAUSE;
    case IDM_STOP:
        return ID_STOP;
    case IDM_REPORT:
        return ID_REPORT;
    case IDM_REFRESH:
        return ID_REFRESH;
    default:
        return 0u;
    }
}

/*
 * Classifies an engine or UI command ID from inc/dfrgcmn.h:
 *   1 = GUI -> Engine command (8100..8110)
 *   2 = Engine -> GUI notification (8200..8209)
 *   3 = Bidirectional ping (8300)
 *   4 = Engine internal (8400)
 *   5 = UI internal (8500..8503)
 *   0 = unknown
 */
WASM_EXPORT uint32_t dfrgsnap_classify_dfrg_msg(uint32_t msg_id) {
    if (msg_id >= ID_ANALYZE && msg_id <= ID_ABORT_ON_SNAPSHOT) {
        return 1u;
    }
    if (msg_id >= 8200u && msg_id <= 8209u) {
        return 2u;
    }
    if (msg_id == 8300u) {
        return 3u;
    }
    if (msg_id == 8400u) {
        return 4u;
    }
    if (msg_id >= ID_REPORT && msg_id <= ID_ABORTANDSTART) {
        return 5u;
    }
    return 0u;
}

/*
 * Mirrors CDfrgSnapinData::AddMenuItems() enablement matrix (dfrgsnapin.cpp).
 * session_bits packs IS_* flags at bit positions 0..5:
 *   bit 0: IS_ENGINE_PAUSED
 *   bit 1: IS_ENGINE_RUNNING
 *   bit 2: IS_DEFRAG_IN_PROCESS
 *   bit 3: IS_VOLLIST_LOCKED
 *   bit 4: IS_REPORT_AVAILABLE
 *   bit 5: IS_OK_TO_RUN
 * Returns MENU_BTN_* enablement bitmask.
 */
WASM_EXPORT uint32_t dfrgsnap_eval_menu_state(
    uint32_t insertion_allowed,
    uint32_t is_scope_item,
    uint32_t session_bits
) {
    uint32_t is_paused = (session_bits >> IS_ENGINE_PAUSED) & 1u;
    uint32_t is_running = (session_bits >> IS_ENGINE_RUNNING) & 1u;
    uint32_t is_locked = (session_bits >> IS_VOLLIST_LOCKED) & 1u;
    uint32_t is_report = (session_bits >> IS_REPORT_AVAILABLE) & 1u;
    uint32_t is_ok_to_run = (session_bits >> IS_OK_TO_RUN) & 1u;
    uint32_t mask = 0u;

    g_state.stat_menu_evals++;

    if ((insertion_allowed & CCM_INSERTIONALLOWED_TOP) == 0u) {
        return 0u;
    }
    if (is_ok_to_run == 0u || is_scope_item == 0u) {
        return 0u;
    }

    mask |= MENU_POPULATED | MENU_BTN_REFRESH;
    if (is_paused != 0u) {
        mask |= MENU_BTN_USE_RESUME;
    }

    if (is_locked != 0u) {
        return mask;
    }

    if (is_running != 0u) {
        mask |= MENU_BTN_PAUSE_OR_RESUME | MENU_BTN_STOP;
        return mask;
    }

    mask |= MENU_BTN_ANALYZE | MENU_BTN_DEFRAG;
    if (is_report != 0u) {
        mask |= MENU_BTN_REPORT;
    }
    return mask;
}

/*
 * Returns the exact command ID placed on the Pause/Resume slot in AddMenuItems().
 */
WASM_EXPORT uint32_t dfrgsnap_pause_slot_command(uint32_t is_engine_paused) {
    return (is_engine_paused != 0u) ? IDM_CONTINUE : IDM_PAUSE;
}

/*
 * Mirrors CDfrgSnapinData::Notify() and CDfrgSnapinExtData::Notify() HRESULT
 * returns in dfrgsnapin.cpp.
 * node_role: NODE_SCOPE_PRIMARY (0) or NODE_SCOPE_EXTENSION (1).
 */
WASM_EXPORT uint32_t dfrgsnap_notify_hr(
    uint32_t node_role,
    uint32_t mmc_event,
    uint32_t has_component_or_data,
    uint32_t has_valid_images
) {
    g_state.stat_notifies++;

    if (has_component_or_data == 0u) {
        return HR_E_UNEXPECTED;
    }

    if (node_role == NODE_SCOPE_EXTENSION) {
        switch (mmc_event) {
        case MMCN_SHOW:
        case MMCN_EXPAND:
        case MMCN_REMOVE_CHILDREN:
            return HR_S_OK;
        case MMCN_ADD_IMAGES:
            return (has_valid_images != 0u) ? HR_S_OK : HR_E_FAIL;
        default:
            return HR_E_NOTIMPL;
        }
    }

    switch (mmc_event) {
    case MMCN_SELECT:
    case MMCN_RESTORE_VIEW:
    case MMCN_CONTEXTHELP:
    case MMCN_INITOCX:
    case MMCN_SHOW:
    case MMCN_EXPAND:
        return HR_S_OK;
    case MMCN_DBLCLICK:
        return HR_S_FALSE;
    case MMCN_ADD_IMAGES:
        return (has_valid_images != 0u) ? HR_S_OK : HR_E_FAIL;
    default:
        return HR_E_NOTIMPL;
    }
}

/*
 * Mirrors CDfrgSnapinData::GetResultViewType() in dfrgsnapin.cpp.
 */
WASM_EXPORT uint32_t dfrgsnap_get_result_view_kind(uint32_t view_id, uint32_t is_remoted) {
    if (view_id != VIEW_DEFRAG_OCX) {
        return RESULT_VIEW_NONE;
    }
    return (is_remoted != 0u) ? RESULT_VIEW_REMOTED_HTML : RESULT_VIEW_LOCAL_OCX;
}

WASM_EXPORT uint32_t dfrgsnap_get_result_view_options(void) {
    return MMC_VIEW_OPTIONS_NOLISTVIEWS;
}

/*
 * Mirrors CDfrgSnapin::IsDataObjectRemoted() (dfrgsnapin.cpp):
 * compares machine name in g_name_buf_a (strips leading '\\') against
 * local computer name in g_name_buf_b using ASCII uppercase compare.
 * Returns 1 if remote, 0 if local or empty.
 */
WASM_EXPORT uint32_t dfrgsnap_check_remoted_names(uint32_t len_a, uint32_t len_b) {
    uint32_t start = 0u;
    uint32_t i = 0u;
    uint32_t la;
    uint32_t lb;

    g_state.stat_remote_checks++;

    if (len_a > DFRGSNAP_MAX_MACHINE_NAME) {
        len_a = DFRGSNAP_MAX_MACHINE_NAME;
    }
    if (len_b > DFRGSNAP_MAX_MACHINE_NAME) {
        len_b = DFRGSNAP_MAX_MACHINE_NAME;
    }

    g_name_buf_a[len_a] = 0u;
    g_name_buf_b[len_b] = 0u;

    while (start < len_a && g_name_buf_a[start] == (uint8_t)'\\') {
        start++;
    }
    if (start >= len_a || g_name_buf_a[start] == 0u) {
        g_state.is_remoted = 0u;
        return 0u;
    }

    la = copy_machine_name(g_name_buf_a, &g_name_buf_a[start], len_a - start);
    lb = copy_machine_name(g_name_buf_b, g_name_buf_b, len_b);

    if (la != lb) {
        g_state.is_remoted = 1u;
        return 1u;
    }
    for (i = 0u; i < la; i++) {
        if (g_name_buf_a[i] != g_name_buf_b[i]) {
            g_state.is_remoted = 1u;
            return 1u;
        }
    }
    g_state.is_remoted = 0u;
    return 0u;
}

/*
 * Returns the column width cap in CDfrgSnapinData::GetResultPaneColInfo().
 */
WASM_EXPORT uint32_t dfrgsnap_get_column_max_chars(uint32_t col_index) {
    switch (col_index) {
    case 0u:
        return DFRGSNAP_COL_NAME_MAX;
    case 1u:
        return DFRGSNAP_COL_TYPE_MAX;
    case 2u:
        return DFRGSNAP_COL_DESC_MAX;
    default:
        return 0u;
    }
}

/*
 * Classifies standard HRESULT values encountered in dfrgsnapin.cpp:
 *   0 = success (S_OK)
 *   1 = non-fatal false (S_FALSE)
 *   2 = not implemented (E_NOTIMPL)
 *   3 = out of memory (E_OUTOFMEMORY)
 *   4 = invalid arg (E_INVALIDARG)
 *   5 = bad clipboard format (DV_E_CLIPFORMAT)
 *   6 = unexpected (E_UNEXPECTED)
 *   7 = generic failure (E_FAIL)
 *   8 = other failure (bit 31 set)
 *   9 = other success
 */
WASM_EXPORT uint32_t dfrgsnap_classify_hresult(uint32_t hr) {
    switch (hr) {
    case HR_S_OK:
        return 0u;
    case HR_S_FALSE:
        return 1u;
    case HR_E_NOTIMPL:
        return 2u;
    case HR_E_OUTOFMEMORY:
        return 3u;
    case HR_E_INVALIDARG:
        return 4u;
    case HR_DV_E_CLIPFORMAT:
        return 5u;
    case HR_E_UNEXPECTED:
        return 6u;
    case HR_E_FAIL:
        return 7u;
    default:
        return ((hr & 0x80000000u) != 0u) ? 8u : 9u;
    }
}

/*
 * Volume list entry helpers backing snap-in button state queries.
 */
WASM_EXPORT uint32_t dfrgsnap_add_volume(uint32_t drive_letter, uint32_t flags) {
    uint32_t idx;
    if (g_state.initialized == 0u) {
        dfrgsnap_reset();
    }
    if (g_state.volume_count >= DFRGSNAP_MAX_VOLUMES) {
        return HR_E_OUTOFMEMORY;
    }
    idx = g_state.volume_count;
    g_state.volumes[idx].flags = (uint8_t)((flags & 0xFEu) | VOL_FLAG_USED);
    g_state.volumes[idx].engine_state = ENGINE_STATE_NULL;
    g_state.volumes[idx].defrag_state = DEFRAG_STATE_NONE;
    g_state.volumes[idx].defrag_mode = DFRG_MODE_NONE;
    g_state.volumes[idx].drive_letter = to_upper_ascii((uint8_t)(drive_letter & 0xFFu));
    g_state.volumes[idx].pad0 = 0u;
    g_state.volumes[idx].pad1 = 0u;
    g_state.volumes[idx].pad2 = 0u;
    g_state.volume_count++;
    if (g_state.selected_volume >= DFRGSNAP_MAX_VOLUMES) {
        g_state.selected_volume = idx;
    }
    return idx;
}

WASM_EXPORT uint32_t dfrgsnap_select_volume(uint32_t index) {
    if (index >= g_state.volume_count) {
        return HR_E_INVALIDARG;
    }
    g_state.selected_volume = index;
    return HR_S_OK;
}

WASM_EXPORT uint32_t dfrgsnap_set_volume_state(
    uint32_t index,
    uint32_t engine_state,
    uint32_t defrag_state,
    uint32_t defrag_mode,
    uint32_t flags
) {
    struct dfrgsnap_volume *vol;
    if (index >= g_state.volume_count) {
        return HR_E_INVALIDARG;
    }
    if (engine_state > ENGINE_STATE_RUNNING ||
        defrag_state > DEFRAG_STATE_BOOT_OPTIMIZING ||
        defrag_mode > DFRG_MODE_DEFRAG) {
        return HR_E_INVALIDARG;
    }
    vol = &g_state.volumes[index];
    vol->engine_state = (uint8_t)engine_state;
    vol->defrag_state = (uint8_t)defrag_state;
    vol->defrag_mode = (uint8_t)defrag_mode;
    vol->flags = (uint8_t)((flags & 0xFEu) | VOL_FLAG_USED);
    return HR_S_OK;
}

WASM_EXPORT uint32_t dfrgsnap_get_session_bits(uint32_t index) {
    const struct dfrgsnap_volume *vol;
    uint32_t bits = 0u;

    if (g_state.is_ok_to_run != 0u) {
        bits |= (1u << IS_OK_TO_RUN);
    }
    if (g_state.is_vollist_locked != 0u) {
        bits |= (1u << IS_VOLLIST_LOCKED);
    }
    if (index >= g_state.volume_count) {
        return bits;
    }

    vol = &g_state.volumes[index];
    if ((vol->flags & VOL_FLAG_PAUSED) != 0u) {
        bits |= (1u << IS_ENGINE_PAUSED);
    }
    if (is_engine_running_on_volume(vol) != 0u) {
        bits |= (1u << IS_ENGINE_RUNNING);
    }
    if (is_any_volume_running() != 0u && vol->defrag_mode == DFRG_MODE_DEFRAG) {
        bits |= (1u << IS_DEFRAG_IN_PROCESS);
    }
    if ((vol->flags & VOL_FLAG_LOCKED) != 0u) {
        bits |= (1u << IS_VOLLIST_LOCKED);
    }
    if ((vol->flags & VOL_FLAG_REPORT_READY) != 0u) {
        bits |= (1u << IS_REPORT_AVAILABLE);
    }
    return bits;
}

WASM_EXPORT uint32_t dfrgsnap_set_global_flags(
    uint32_t is_ok_to_run,
    uint32_t is_vollist_locked,
    uint32_t is_scope_item
) {
    g_state.is_ok_to_run = (is_ok_to_run != 0u) ? 1u : 0u;
    g_state.is_vollist_locked = (is_vollist_locked != 0u) ? 1u : 0u;
    g_state.is_scope_item = (is_scope_item != 0u) ? 1u : 0u;
    return HR_S_OK;
}

/*
 * Returns packed counters for quick snap-in inspection:
 *   which=0: volume_count
 *   which=1: selected_volume
 *   which=2: stat_commands
 *   which=3: stat_menu_evals
 *   which=4: stat_notifies
 *   which=5: stat_remote_checks
 *   which=6: is_remoted
 *   which=7: view_id
 */
WASM_EXPORT uint32_t dfrgsnap_get_stat(uint32_t which) {
    switch (which) {
    case 0u:
        return g_state.volume_count;
    case 1u:
        return g_state.selected_volume;
    case 2u:
        return g_state.stat_commands;
    case 3u:
        return g_state.stat_menu_evals;
    case 4u:
        return g_state.stat_notifies;
    case 5u:
        return g_state.stat_remote_checks;
    case 6u:
        return g_state.is_remoted;
    case 7u:
        return g_state.view_id;
    default:
        return 0u;
    }
}
