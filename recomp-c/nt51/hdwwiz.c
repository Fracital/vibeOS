/*
 * NT 5.1 Add Hardware Wizard (hdwwiz.cpl) - standalone freestanding C -> WASM port.
 *
 * Ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/pnp/hdwwiz/:
 *   - hdwwiz.h    (SEARCH_* thread commands, HARDWAREWIZ, DEVICEDETECTION, CLASSDEVINFO)
 *   - resource.h  (IDD_ADDDEVICE_* and IDD_WIZARDEXT_* dialog IDs, NUMPROPPAGES)
 *   - hdwwiz.c    (InitHdwIntroDlgProc font height calc, HdwIntroDlgProc transitions)
 *   - detect.c    (BuildMissingAndNew, DetectProgressNotify, SortClassGuidListForDetection,
 *                  DestroyDeviceDetection, BuildDeviceDetection)
 *   - pnpenum.c   (HdwAskDetectDlgProc, HdwPnpEnumDlgProc, InsertDeviceNodeListView,
 *                  AnyNewPnPDevicesFound)
 *   - analyze.c   (InstallNewDeviceDlgProc, CompareInfIdToHardwareIds, HdwAnalyzeDlgProc)
 *   - install.c   (InstallSilentChildSiblings)
 *   - miscutil.c  (Use256Color, CreateDIBPalette)
 *
 * SDK/DDK constants from:
 *   - public/sdk/inc/cfgmgr32.h (CR_SUCCESS, CR_FAILURE, CM_DEVCAP_SILENTINSTALL)
 *   - public/ddk/inc/cfg.h      (DN_*, CM_PROB_*)
 *   - public/sdk/inc/setupapi.h (DIF_*, DI_NEEDRESTART, DI_NEEDREBOOT)
 *   - public/sdk/inc/regstr.h   (CONFIGFLAG_FINISH_INSTALL)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- hdwwiz.h: Search thread function codes ---- */
#define SEARCH_NULL     0u
#define SEARCH_EXIT     1u
#define SEARCH_DRIVERS  2u
#define SEARCH_DELAY    3u
#define SEARCH_DETECT   4u
#define SEARCH_PNPENUM  5u

/* ---- hdwwiz.h: Property sheet page count ---- */
#define NUMPROPPAGES    22u

/* ---- resource.h: Wizard dialog resource IDs ---- */
#define IDD_ADDDEVICE_WELCOME           200u
#define IDD_ADDDEVICE_PNPENUM           204u
#define IDD_ADDDEVICE_PNPFINISH         205u
#define IDD_ADDDEVICE_CONNECTED         206u
#define IDD_ADDDEVICE_CONNECTED_FINISH  207u
#define IDD_ADDDEVICE_PROBLIST          208u
#define IDD_ADDDEVICE_PROBLIST_FINISH   209u
#define IDD_ADDDEVICE_ASKDETECT         210u
#define IDD_ADDDEVICE_DETECTION         211u
#define IDD_ADDDEVICE_DETECTINSTALL     212u
#define IDD_ADDDEVICE_DETECTREBOOT      213u
#define IDD_ADDDEVICE_SELECTCLASS       214u
#define IDD_ADDDEVICE_SELECTDEVICE      215u
#define IDD_ADDDEVICE_ANALYZEDEV        216u
#define IDD_ADDDEVICE_INSTALLDEV        217u
#define IDD_ADDDEVICE_FINISH            218u
#define IDD_WIZARDEXT_PRESELECT         250u
#define IDD_WIZARDEXT_PREANALYZE_END    251u
#define IDD_WIZARDEXT_POSTANALYZE       252u
#define IDD_WIZARDEXT_POSTANALYZE_END   253u
#define IDD_WIZARDEXT_FINISHINSTALL     254u
#define IDD_WIZARDEXT_FINISHINSTALL_END 255u
#define IDD_INSTALLNEWDEVICE            258u

/* ---- prsht.h: Property sheet wizard button flags ---- */
#define PSWIZB_BACK             0x00000001u
#define PSWIZB_NEXT             0x00000002u
#define PSWIZB_FINISH           0x00000004u
#define PSWIZB_DISABLEDFINISH   0x00000008u

/* ---- cfgmgr32.h / cfg.h: PnP config & devnode constants ---- */
#define CR_SUCCESS              0x00000000u
#define CR_FAILURE              0x00000013u

#define DN_ROOT_ENUMERATED      0x00000001u
#define DN_STARTED              0x00000008u
#define DN_MANUAL               0x00000010u
#define DN_HAS_PROBLEM          0x00000400u
#define DN_DISABLEABLE          0x00002000u
#define DN_REMOVABLE            0x00004000u

#define CM_PROB_NOT_CONFIGURED  0x00000001u
#define CM_PROB_NEED_RESTART    0x0000000Eu
#define CM_PROB_REINSTALL       0x00000012u
#define CM_PROB_DISABLED        0x00000016u
#define CM_PROB_FAILED_INSTALL  0x0000001Cu

#define CM_DEVCAP_SILENTINSTALL 0x00000020u

/* ---- regstr.h: Device config flags ---- */
#define CONFIGFLAG_FINISH_INSTALL 0x00000400u

/* ---- setupapi.h: DIF / DI / DYNAWIZ flags ---- */
#define DIF_REMOVE              0x00000005u
#define DIF_DETECT              0x0000000Fu
#define DIF_REGISTERDEVICE      0x00000019u
#define DIF_DETECTCANCEL        0x00000021u

#define DI_NEEDRESTART          0x00000080u
#define DI_NEEDREBOOT           0x00000100u

#define DYNAWIZ_FLAG_PAGESADDED             0x00000001u
#define DYNAWIZ_FLAG_ANALYZE_HANDLECONFLICT 0x00000002u

/* ---- winerror.h ---- */
#define ERROR_SUCCESS           0u
#define ERROR_ALREADY_EXISTS    183u
#define ERROR_DUPLICATE_FOUND   ERROR_ALREADY_EXISTS

/* ---- HARDWAREWIZ boolean flag bit positions ---- */
#define HWZ_FLAG_REGISTERED         (1u << 0)
#define HWZ_FLAG_INSTALLED          (1u << 1)
#define HWZ_FLAG_INSTALL_PENDING    (1u << 2)
#define HWZ_FLAG_CANCELLED          (1u << 3)
#define HWZ_FLAG_PNP_DEVICE         (1u << 4)
#define HWZ_FLAG_FOUND_PNP_DEVICES  (1u << 5)
#define HWZ_FLAG_EXIT_DETECT        (1u << 6)
#define HWZ_FLAG_PROMPT_REBOOT      (1u << 7)
#define HWZ_FLAG_RUN_TROUBLESHOOTER (1u << 8)
#define HWZ_FLAG_SHUTDOWN           (1u << 9)
#define HWZ_FLAG_CLASS_SELECTED     (1u << 10)
#define HWZ_FLAG_DETECT_INSTALLED   (1u << 11)

/* ---- Devnode classification result bits ---- */
#define HDW_OVL_NONE            0u
#define HDW_OVL_PROBLEM         1u
#define HDW_OVL_DISABLED        2u
#define HDW_STAT_STARTED        (1u << 8)
#define HDW_STAT_ROOT_ENUM      (1u << 9)
#define HDW_STAT_MANUAL         (1u << 10)
#define HDW_STAT_HAS_PROBLEM    (1u << 11)
#define HDW_STAT_LIVE_PRESENT   (1u << 12)
#define HDW_STAT_DISABLEABLE    (1u << 13)
#define HDW_STAT_REMOVABLE      (1u << 14)

/* ---- Analyze result bits ---- */
#define HDW_AN_SHOW_ERROR_BULLETS   (1u << 0)
#define HDW_AN_DUPLICATE_FOUND      (1u << 1)
#define HDW_AN_USE_STD_CONFIG       (1u << 2)
#define HDW_AN_JUMP_NEXT_DYNA       (1u << 3)
#define HDW_AN_NEED_RESOURCE_PICKER (1u << 4)

/* ---- Static capacity limits (no heap) ---- */
#define MAX_DETECT_CLASSES      16u
#define MAX_CLASS_DEVNODES      32u
#define MAX_PNP_DEVNODES        64u
#define MAX_STR_BUF_BYTES       1024u

typedef struct _HdwDevEntry {
    uint32_t dev_inst;
    uint32_t status;
    uint32_t problem;
    uint8_t  present;
    uint8_t  pad[3];
} HdwDevEntry;

typedef struct _HdwDetectClass {
    uint32_t class_id;
    uint32_t order_rank;
    uint32_t missing_count;
    uint32_t detected_count;
    uint8_t  active;
    uint8_t  pad[3];
    HdwDevEntry missing[MAX_CLASS_DEVNODES];
    HdwDevEntry detected[MAX_CLASS_DEVNODES];
} HdwDetectClass;

typedef struct _HdwWizState {
    uint32_t current_page;
    uint32_t prev_page;
    uint32_t enter_from;
    uint32_t enter_into;
    uint32_t flags;
    uint32_t reboot;
    uint32_t last_error;
    uint32_t analyze_result;
    uint32_t search_function;
    uint32_t class_guid_num;
    uint32_t class_guid_selected;
    uint32_t pnp_old_count;
    uint32_t pnp_new_count;
    uint32_t pnp_old[MAX_PNP_DEVNODES];
    uint32_t pnp_new[MAX_PNP_DEVNODES];
    uint8_t  class_progress;
    uint8_t  total_progress;
    uint8_t  detect_reboot;
    uint8_t  missing_or_new;
    uint32_t detect_class_count;
    HdwDetectClass detect_classes[MAX_DETECT_CLASSES];
    uint8_t  str_buf[MAX_STR_BUF_BYTES];
} HdwWizState;

static HdwWizState g_hdw;

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static void reset_dev_entry(HdwDevEntry *e) {
    e->dev_inst = 0u;
    e->status = 0u;
    e->problem = 0u;
    e->present = 0u;
    e->pad[0] = 0u;
    e->pad[1] = 0u;
    e->pad[2] = 0u;
}

static void copy_detect_class(HdwDetectClass *dst, const HdwDetectClass *src) {
    uint32_t i;
    dst->class_id = src->class_id;
    dst->order_rank = src->order_rank;
    dst->missing_count = src->missing_count;
    dst->detected_count = src->detected_count;
    dst->active = src->active;
    dst->pad[0] = 0u;
    dst->pad[1] = 0u;
    dst->pad[2] = 0u;
    for (i = 0; i < MAX_CLASS_DEVNODES; i++) {
        dst->missing[i].dev_inst = src->missing[i].dev_inst;
        dst->missing[i].status = src->missing[i].status;
        dst->missing[i].problem = src->missing[i].problem;
        dst->missing[i].present = src->missing[i].present;
        dst->detected[i].dev_inst = src->detected[i].dev_inst;
        dst->detected[i].status = src->detected[i].status;
        dst->detected[i].problem = src->detected[i].problem;
        dst->detected[i].present = src->detected[i].present;
    }
}

static void set_page_internal(uint32_t next_page) {
    g_hdw.prev_page = g_hdw.current_page;
    g_hdw.current_page = next_page;
}

/* ---- Core lifecycle & state exports ---- */

WASM_EXPORT void hdwwiz_init(void) {
    zero_bytes((uint8_t *)&g_hdw, (uint32_t)sizeof(g_hdw));
    g_hdw.current_page = IDD_ADDDEVICE_WELCOME;
    g_hdw.prev_page = IDD_ADDDEVICE_WELCOME;
    g_hdw.enter_from = 0u;
    g_hdw.enter_into = 0u;
    g_hdw.search_function = SEARCH_NULL;
}

WASM_EXPORT void hdwwiz_reset(void) {
    hdwwiz_init();
}

WASM_EXPORT uint32_t hdwwiz_get_state_ptr(void) {
    return (uint32_t)(uintptr_t)&g_hdw;
}

WASM_EXPORT uint32_t hdwwiz_get_state_size(void) {
    return (uint32_t)sizeof(g_hdw);
}

WASM_EXPORT uint32_t hdwwiz_get_str_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_hdw.str_buf[0];
}

WASM_EXPORT uint32_t hdwwiz_get_str_buf_size(void) {
    return MAX_STR_BUF_BYTES;
}

WASM_EXPORT uint32_t hdwwiz_get_current_page(void) {
    return g_hdw.current_page;
}

WASM_EXPORT uint32_t hdwwiz_get_prev_page(void) {
    return g_hdw.prev_page;
}

WASM_EXPORT uint32_t hdwwiz_get_enter_from(void) {
    return g_hdw.enter_from;
}

WASM_EXPORT uint32_t hdwwiz_get_enter_into(void) {
    return g_hdw.enter_into;
}

WASM_EXPORT void hdwwiz_set_page(uint32_t page_id) {
    set_page_internal(page_id);
}

WASM_EXPORT void hdwwiz_set_flag(uint32_t flag_mask, uint32_t value) {
    if (value != 0u) {
        g_hdw.flags |= flag_mask;
    } else {
        g_hdw.flags &= ~flag_mask;
    }
}

WASM_EXPORT uint32_t hdwwiz_get_flags(void) {
    return g_hdw.flags;
}

WASM_EXPORT void hdwwiz_set_reboot(uint32_t bits) {
    g_hdw.reboot |= bits;
}

WASM_EXPORT void hdwwiz_clear_reboot(void) {
    g_hdw.reboot = 0u;
}

WASM_EXPORT uint32_t hdwwiz_get_reboot(void) {
    return g_hdw.reboot;
}

WASM_EXPORT void hdwwiz_set_last_error(uint32_t err) {
    g_hdw.last_error = err;
}

WASM_EXPORT uint32_t hdwwiz_get_last_error(void) {
    return g_hdw.last_error;
}

WASM_EXPORT void hdwwiz_set_search_function(uint32_t fn) {
    if (fn <= SEARCH_PNPENUM) {
        g_hdw.search_function = fn;
    }
}

WASM_EXPORT uint32_t hdwwiz_get_search_function(void) {
    return g_hdw.search_function;
}

/*
 * InitHdwIntroDlgProc (hdwwiz.c):
 *   FontSize = 12;
 *   LogFont.lfHeight = 0 - (PtsPixels * FontSize / 72);
 */
WASM_EXPORT int32_t hdwwiz_calc_big_bold_height(uint32_t log_pixels_y) {
    uint32_t mag = (log_pixels_y * 12u) / 72u;
    return -(int32_t)mag;
}

/*
 * Returns PSWIZB_* button mask for the given NT 5.1 wizard page.
 */
WASM_EXPORT uint32_t hdwwiz_get_wiz_buttons(uint32_t page_id) {
    switch (page_id) {
    case IDD_ADDDEVICE_WELCOME:
        return PSWIZB_NEXT;
    case IDD_ADDDEVICE_PNPENUM:
        return (g_hdw.flags & HWZ_FLAG_INSTALL_PENDING) ? 0u : (PSWIZB_BACK | PSWIZB_NEXT);
    case IDD_ADDDEVICE_CONNECTED:
    case IDD_ADDDEVICE_PROBLIST:
    case IDD_ADDDEVICE_ASKDETECT:
    case IDD_ADDDEVICE_DETECTINSTALL:
    case IDD_ADDDEVICE_SELECTCLASS:
    case IDD_ADDDEVICE_SELECTDEVICE:
    case IDD_ADDDEVICE_ANALYZEDEV:
        return PSWIZB_BACK | PSWIZB_NEXT;
    case IDD_ADDDEVICE_DETECTION:
    case IDD_ADDDEVICE_INSTALLDEV:
        return 0u;
    case IDD_ADDDEVICE_PNPFINISH:
    case IDD_ADDDEVICE_CONNECTED_FINISH:
    case IDD_ADDDEVICE_PROBLIST_FINISH:
    case IDD_ADDDEVICE_DETECTREBOOT:
    case IDD_ADDDEVICE_FINISH:
        return PSWIZB_BACK | PSWIZB_FINISH;
    default:
        return 0u;
    }
}

/*
 * Mirrors PSN_WIZNEXT routing across hdwwiz.c, pnpenum.c, getdev.c,
 * detect.c, selclass.c, analyze.c, and finish.c.
 */
WASM_EXPORT uint32_t hdwwiz_step_next(uint32_t choice) {
    uint32_t cur = g_hdw.current_page;
    uint32_t next = cur;

    switch (cur) {
    case IDD_ADDDEVICE_WELCOME:
        /* HdwIntroDlgProc: EnterFrom = IDD_ADDDEVICE_WELCOME */
        g_hdw.enter_from = IDD_ADDDEVICE_WELCOME;
        next = IDD_ADDDEVICE_PNPENUM;
        break;

    case IDD_ADDDEVICE_PNPENUM:
        /* HdwPnpEnumDlgProc PSN_WIZNEXT */
        if ((g_hdw.flags & HWZ_FLAG_FOUND_PNP_DEVICES) != 0u) {
            next = IDD_ADDDEVICE_PNPFINISH;
        } else {
            next = IDD_ADDDEVICE_CONNECTED;
        }
        break;

    case IDD_ADDDEVICE_CONNECTED:
        /* HdwConnectedDlgProc: Yes -> ProbList, No -> ConnectedFinish */
        next = (choice != 0u) ? IDD_ADDDEVICE_PROBLIST : IDD_ADDDEVICE_CONNECTED_FINISH;
        break;

    case IDD_ADDDEVICE_PROBLIST:
        /* HdwProbListDlgProc: Add new device -> AskDetect, else -> ProbListFinish */
        next = (choice != 0u) ? IDD_ADDDEVICE_ASKDETECT : IDD_ADDDEVICE_PROBLIST_FINISH;
        break;

    case IDD_ADDDEVICE_ASKDETECT:
        /* HdwAskDetectDlgProc: auto-detect -> Detection, specific -> SelectClass */
        next = (choice != 0u) ? IDD_ADDDEVICE_DETECTION : IDD_ADDDEVICE_SELECTCLASS;
        break;

    case IDD_ADDDEVICE_DETECTION:
        if (g_hdw.detect_reboot != 0u || g_hdw.reboot != 0u) {
            next = IDD_ADDDEVICE_DETECTREBOOT;
        } else {
            next = IDD_ADDDEVICE_DETECTINSTALL;
        }
        break;

    case IDD_ADDDEVICE_DETECTINSTALL:
        if ((g_hdw.flags & HWZ_FLAG_DETECT_INSTALLED) != 0u || choice != 0u) {
            next = IDD_ADDDEVICE_FINISH;
        } else {
            next = IDD_ADDDEVICE_SELECTCLASS;
        }
        break;

    case IDD_INSTALLNEWDEVICE:
        /* InstallNewDeviceDlgProc (analyze.c) */
        g_hdw.enter_from = IDD_INSTALLNEWDEVICE;
        if ((g_hdw.flags & HWZ_FLAG_CLASS_SELECTED) != 0u || choice != 0u) {
            g_hdw.enter_into = IDD_ADDDEVICE_SELECTDEVICE;
            next = IDD_ADDDEVICE_SELECTDEVICE;
        } else {
            g_hdw.enter_into = IDD_ADDDEVICE_SELECTCLASS;
            next = IDD_ADDDEVICE_SELECTCLASS;
        }
        break;

    case IDD_ADDDEVICE_SELECTCLASS:
        next = IDD_ADDDEVICE_SELECTDEVICE;
        break;

    case IDD_ADDDEVICE_SELECTDEVICE:
        next = IDD_ADDDEVICE_ANALYZEDEV;
        break;

    case IDD_ADDDEVICE_ANALYZEDEV:
        /* HdwAnalyzeDlgProc: must be registered before install */
        if ((g_hdw.flags & HWZ_FLAG_REGISTERED) != 0u || choice != 0u) {
            g_hdw.flags |= HWZ_FLAG_REGISTERED;
            next = IDD_ADDDEVICE_INSTALLDEV;
        } else {
            next = IDD_ADDDEVICE_ANALYZEDEV;
        }
        break;

    case IDD_ADDDEVICE_INSTALLDEV:
        next = IDD_ADDDEVICE_FINISH;
        break;

    default:
        break;
    }

    set_page_internal(next);
    return next;
}

/*
 * Mirrors PSN_WIZBACK routing across hdwwiz wizard pages.
 */
WASM_EXPORT uint32_t hdwwiz_step_back(void) {
    uint32_t cur = g_hdw.current_page;
    uint32_t target = cur;

    switch (cur) {
    case IDD_ADDDEVICE_PNPENUM:
        target = IDD_ADDDEVICE_WELCOME;
        break;
    case IDD_ADDDEVICE_PNPFINISH:
    case IDD_ADDDEVICE_CONNECTED:
        target = IDD_ADDDEVICE_WELCOME;
        break;
    case IDD_ADDDEVICE_CONNECTED_FINISH:
        target = IDD_ADDDEVICE_CONNECTED;
        break;
    case IDD_ADDDEVICE_PROBLIST:
        target = IDD_ADDDEVICE_CONNECTED;
        break;
    case IDD_ADDDEVICE_PROBLIST_FINISH:
        target = IDD_ADDDEVICE_PROBLIST;
        break;
    case IDD_ADDDEVICE_ASKDETECT:
        /* HdwAskDetectDlgProc PSN_WIZBACK -> IDD_ADDDEVICE_PROBLIST */
        target = IDD_ADDDEVICE_PROBLIST;
        break;
    case IDD_ADDDEVICE_DETECTINSTALL:
        target = IDD_ADDDEVICE_ASKDETECT;
        break;
    case IDD_ADDDEVICE_SELECTCLASS:
        /* selclass.c PSN_WIZBACK */
        target = (g_hdw.enter_from == IDD_INSTALLNEWDEVICE)
                     ? IDD_INSTALLNEWDEVICE
                     : IDD_ADDDEVICE_ASKDETECT;
        break;
    case IDD_ADDDEVICE_SELECTDEVICE:
        target = IDD_ADDDEVICE_SELECTCLASS;
        break;
    case IDD_ADDDEVICE_ANALYZEDEV:
        /* HdwAnalyzeDlgProc PSN_WIZBACK clears Registered */
        g_hdw.flags &= ~HWZ_FLAG_REGISTERED;
        target = IDD_ADDDEVICE_SELECTDEVICE;
        break;
    default:
        break;
    }

    set_page_internal(target);
    return target;
}

/* ---- detect.c: Legacy detection progress & missing/new diff tracking ---- */

WASM_EXPORT void hdwwiz_detect_reset(void) {
    uint32_t i, j;
    g_hdw.class_progress = 0u;
    g_hdw.total_progress = 0u;
    g_hdw.detect_reboot = 0u;
    g_hdw.missing_or_new = 0u;
    g_hdw.detect_class_count = 0u;
    for (i = 0; i < MAX_DETECT_CLASSES; i++) {
        g_hdw.detect_classes[i].class_id = 0u;
        g_hdw.detect_classes[i].order_rank = 0u;
        g_hdw.detect_classes[i].missing_count = 0u;
        g_hdw.detect_classes[i].detected_count = 0u;
        g_hdw.detect_classes[i].active = 0u;
        for (j = 0; j < MAX_CLASS_DEVNODES; j++) {
            reset_dev_entry(&g_hdw.detect_classes[i].missing[j]);
            reset_dev_entry(&g_hdw.detect_classes[i].detected[j]);
        }
    }
}

WASM_EXPORT uint32_t hdwwiz_detect_add_class(uint32_t class_id, uint32_t order_rank) {
    uint32_t idx;
    if (g_hdw.detect_class_count >= MAX_DETECT_CLASSES) {
        return 0xFFFFFFFFu;
    }
    idx = g_hdw.detect_class_count++;
    g_hdw.detect_classes[idx].class_id = class_id;
    g_hdw.detect_classes[idx].order_rank = order_rank;
    g_hdw.detect_classes[idx].missing_count = 0u;
    g_hdw.detect_classes[idx].detected_count = 0u;
    g_hdw.detect_classes[idx].active = 1u;
    return idx;
}

/*
 * Mirrors SortClassGuidListForDetection (detect.c):
 * stable insertion sort by ascending order_rank (lower rank = detected earlier).
 */
static HdwDetectClass g_sort_tmp;

WASM_EXPORT void hdwwiz_detect_sort_classes(void) {
    uint32_t i, j;
    uint32_t n = g_hdw.detect_class_count;
    for (i = 1; i < n; i++) {
        copy_detect_class(&g_sort_tmp, &g_hdw.detect_classes[i]);
        j = i;
        while (j > 0u && g_hdw.detect_classes[j - 1u].order_rank > g_sort_tmp.order_rank) {
            copy_detect_class(&g_hdw.detect_classes[j], &g_hdw.detect_classes[j - 1u]);
            j--;
        }
        copy_detect_class(&g_hdw.detect_classes[j], &g_sort_tmp);
    }
}

WASM_EXPORT uint32_t hdwwiz_detect_get_class_id(uint32_t class_idx) {
    if (class_idx >= g_hdw.detect_class_count) {
        return 0u;
    }
    return g_hdw.detect_classes[class_idx].class_id;
}

WASM_EXPORT uint32_t hdwwiz_detect_add_missing(uint32_t class_idx, uint32_t dev_inst, uint32_t status, uint32_t problem) {
    uint32_t i;
    if (class_idx >= g_hdw.detect_class_count) {
        return 0u;
    }
    for (i = 0; i < MAX_CLASS_DEVNODES; i++) {
        if (g_hdw.detect_classes[class_idx].missing[i].present == 0u) {
            g_hdw.detect_classes[class_idx].missing[i].dev_inst = dev_inst;
            g_hdw.detect_classes[class_idx].missing[i].status = status;
            g_hdw.detect_classes[class_idx].missing[i].problem = problem;
            g_hdw.detect_classes[class_idx].missing[i].present = 1u;
            g_hdw.detect_classes[class_idx].missing_count++;
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t hdwwiz_detect_add_detected(uint32_t class_idx, uint32_t dev_inst) {
    uint32_t i;
    if (class_idx >= g_hdw.detect_class_count) {
        return 0u;
    }
    for (i = 0; i < MAX_CLASS_DEVNODES; i++) {
        if (g_hdw.detect_classes[class_idx].detected[i].present == 0u) {
            g_hdw.detect_classes[class_idx].detected[i].dev_inst = dev_inst;
            g_hdw.detect_classes[class_idx].detected[i].status = 0u;
            g_hdw.detect_classes[class_idx].detected[i].problem = 0u;
            g_hdw.detect_classes[class_idx].detected[i].present = 1u;
            g_hdw.detect_classes[class_idx].detected_count++;
            return 1u;
        }
    }
    return 0u;
}

/*
 * Mirrors BuildMissingAndNew (detect.c):
 *   1. Any dev_inst in both Missing and Detected is removed from both.
 *   2. Any Missing entry that is live/running, non-root-enumerated, or manually
 *      installed is removed from Missing:
 *        ((status & DN_STARTED) && !(status & DN_HAS_PROBLEM)) ||
 *        !(status & DN_ROOT_ENUMERATED) ||
 *        (status & DN_MANUAL)
 * Returns (remaining_missing << 16) | remaining_detected.
 */
WASM_EXPORT uint32_t hdwwiz_detect_build_missing_and_new(uint32_t class_idx) {
    uint32_t im, id;
    uint32_t rem_missing = 0u;
    uint32_t rem_detected = 0u;
    HdwDetectClass *c;

    if (class_idx >= g_hdw.detect_class_count) {
        return 0u;
    }
    c = &g_hdw.detect_classes[class_idx];

    /* Pass 1: cancel matching dev_insts present in both lists. */
    for (im = 0; im < MAX_CLASS_DEVNODES; im++) {
        if (c->missing[im].present == 0u) {
            continue;
        }
        for (id = 0; id < MAX_CLASS_DEVNODES; id++) {
            if (c->detected[id].present == 0u) {
                continue;
            }
            if (c->detected[id].dev_inst == c->missing[im].dev_inst) {
                c->missing[im].present = 0u;
                c->detected[id].present = 0u;
                break;
            }
        }
    }

    /* Pass 2: remove live, non-root-enumerated, or manually installed from Missing. */
    for (im = 0; im < MAX_CLASS_DEVNODES; im++) {
        uint32_t st;
        if (c->missing[im].present == 0u) {
            continue;
        }
        st = c->missing[im].status;
        if ((((st & DN_STARTED) != 0u) && ((st & DN_HAS_PROBLEM) == 0u)) ||
            ((st & DN_ROOT_ENUMERATED) == 0u) ||
            ((st & DN_MANUAL) != 0u)) {
            c->missing[im].present = 0u;
        }
    }

    /* Pass 3: tally remaining missing and newly detected. */
    for (im = 0; im < MAX_CLASS_DEVNODES; im++) {
        if (c->missing[im].present != 0u) {
            rem_missing++;
        }
    }
    for (id = 0; id < MAX_CLASS_DEVNODES; id++) {
        if (c->detected[id].present != 0u) {
            rem_detected++;
        }
    }

    c->missing_count = rem_missing;
    c->detected_count = rem_detected;
    if (rem_missing > 0u || rem_detected > 0u) {
        g_hdw.missing_or_new = 1u;
    }

    return (rem_missing << 16) | (rem_detected & 0xFFFFu);
}

/*
 * Mirrors DetectProgressNotify (detect.c):
 *   ClassProgress += (UCHAR)DetectComplete;
 *   total bar position = TotalProgress + DetectComplete / 100;
 * Returns 1 if ExitDetect is set (caller should stop), else 0.
 */
WASM_EXPORT uint32_t hdwwiz_detect_progress_notify(uint32_t detect_complete) {
    uint32_t next_class = (uint32_t)g_hdw.class_progress + (detect_complete & 0xFFu);
    uint32_t next_total = (uint32_t)g_hdw.total_progress + (detect_complete / 100u);
    g_hdw.class_progress = (uint8_t)(next_class & 0xFFu);
    if (next_total > 100u) {
        next_total = 100u;
    }
    g_hdw.total_progress = (uint8_t)next_total;
    return ((g_hdw.flags & HWZ_FLAG_EXIT_DETECT) != 0u) ? 1u : 0u;
}

/*
 * Mirrors end-of-class step in BuildDeviceDetection (detect.c):
 *   TotalProgress += 10; ClassProgress = 0;
 */
WASM_EXPORT uint32_t hdwwiz_detect_advance_class(uint32_t install_flags) {
    uint32_t next_total = (uint32_t)g_hdw.total_progress + 10u;
    if (next_total > 100u) {
        next_total = 100u;
    }
    g_hdw.total_progress = (uint8_t)next_total;
    g_hdw.class_progress = 0u;
    if ((install_flags & (DI_NEEDRESTART | DI_NEEDREBOOT)) != 0u) {
        g_hdw.detect_reboot = 1u;
        g_hdw.reboot |= (install_flags & (DI_NEEDRESTART | DI_NEEDREBOOT));
    }
    return next_total;
}

WASM_EXPORT uint32_t hdwwiz_detect_get_class_progress(void) {
    return (uint32_t)g_hdw.class_progress;
}

WASM_EXPORT uint32_t hdwwiz_detect_get_total_progress(void) {
    return (uint32_t)g_hdw.total_progress;
}

WASM_EXPORT uint32_t hdwwiz_detect_has_missing_or_new(void) {
    return (uint32_t)g_hdw.missing_or_new;
}

/*
 * Mirrors DestroyDeviceDetection(..., TRUE) (detect.c):
 * clears detected devices and resets Reboot flag when cancelled.
 */
WASM_EXPORT void hdwwiz_detect_cancel(void) {
    uint32_t i, j;
    g_hdw.flags |= HWZ_FLAG_EXIT_DETECT;
    for (i = 0; i < MAX_DETECT_CLASSES; i++) {
        g_hdw.detect_classes[i].detected_count = 0u;
        for (j = 0; j < MAX_CLASS_DEVNODES; j++) {
            reset_dev_entry(&g_hdw.detect_classes[i].detected[j]);
        }
    }
    g_hdw.detect_reboot = 0u;
    g_hdw.reboot = 0u;
    g_hdw.missing_or_new = 0u;
}

/* ---- pnpenum.c: Devnode classification & PnP enumeration diff ---- */

/*
 * Mirrors InsertDeviceNodeListView (pnpenum.c) overlay selection and
 * BuildMissingAndNew (detect.c) live-present classification.
 */
WASM_EXPORT uint32_t hdwwiz_classify_devnode(uint32_t status, uint32_t problem) {
    uint32_t out = HDW_OVL_NONE;

    if (problem != 0u) {
        out = (problem == CM_PROB_DISABLED) ? HDW_OVL_DISABLED : HDW_OVL_PROBLEM;
    }
    if ((status & DN_STARTED) != 0u) {
        out |= HDW_STAT_STARTED;
    }
    if ((status & DN_ROOT_ENUMERATED) != 0u) {
        out |= HDW_STAT_ROOT_ENUM;
    }
    if ((status & DN_MANUAL) != 0u) {
        out |= HDW_STAT_MANUAL;
    }
    if ((status & DN_HAS_PROBLEM) != 0u) {
        out |= HDW_STAT_HAS_PROBLEM;
    }
    if ((status & DN_DISABLEABLE) != 0u) {
        out |= HDW_STAT_DISABLEABLE;
    }
    if ((status & DN_REMOVABLE) != 0u) {
        out |= HDW_STAT_REMOVABLE;
    }
    if ((((status & DN_STARTED) != 0u) && ((status & DN_HAS_PROBLEM) == 0u)) ||
        ((status & DN_ROOT_ENUMERATED) == 0u) ||
        ((status & DN_MANUAL) != 0u)) {
        out |= HDW_STAT_LIVE_PRESENT;
    }

    return out;
}

WASM_EXPORT void hdwwiz_pnpenum_reset(void) {
    uint32_t i;
    g_hdw.pnp_old_count = 0u;
    g_hdw.pnp_new_count = 0u;
    g_hdw.flags &= ~HWZ_FLAG_FOUND_PNP_DEVICES;
    for (i = 0; i < MAX_PNP_DEVNODES; i++) {
        g_hdw.pnp_old[i] = 0u;
        g_hdw.pnp_new[i] = 0u;
    }
}

WASM_EXPORT uint32_t hdwwiz_pnpenum_record_old(uint32_t dev_inst) {
    if (g_hdw.pnp_old_count >= MAX_PNP_DEVNODES) {
        return 0u;
    }
    g_hdw.pnp_old[g_hdw.pnp_old_count++] = dev_inst;
    return 1u;
}

WASM_EXPORT uint32_t hdwwiz_pnpenum_record_new(uint32_t dev_inst) {
    if (g_hdw.pnp_new_count >= MAX_PNP_DEVNODES) {
        return 0u;
    }
    g_hdw.pnp_new[g_hdw.pnp_new_count++] = dev_inst;
    return 1u;
}

/*
 * Mirrors AnyNewPnPDevicesFound (pnpenum.c).
 */
WASM_EXPORT uint32_t hdwwiz_pnpenum_any_new(void) {
    uint32_t inew, iold;
    uint32_t found = 0u;

    for (inew = 0; inew < g_hdw.pnp_new_count; inew++) {
        uint32_t exists = 0u;
        for (iold = 0; iold < g_hdw.pnp_old_count; iold++) {
            if (g_hdw.pnp_new[inew] == g_hdw.pnp_old[iold]) {
                exists = 1u;
                break;
            }
        }
        if (exists == 0u) {
            found = 1u;
            break;
        }
    }

    if (found != 0u) {
        g_hdw.flags |= HWZ_FLAG_FOUND_PNP_DEVICES;
    } else {
        g_hdw.flags &= ~HWZ_FLAG_FOUND_PNP_DEVICES;
    }
    return found;
}

/* ---- analyze.c: Conflict analysis & INF ID matching ---- */

/*
 * Mirrors HdwAnalyzeDlgProc PSN_SETACTIVE decision tree (analyze.c).
 */
WASM_EXPORT uint32_t hdwwiz_analyze_device(
    uint32_t register_error,
    uint32_t is_pnp_device,
    uint32_t has_resources,
    uint32_t has_forced_config,
    uint32_t dyna_flags
) {
    uint32_t res = 0u;

    if (register_error != ERROR_SUCCESS) {
        res |= HDW_AN_SHOW_ERROR_BULLETS;
        if (register_error == ERROR_DUPLICATE_FOUND) {
            res |= HDW_AN_DUPLICATE_FOUND;
        }
    } else {
        res |= HDW_AN_USE_STD_CONFIG;
    }

    if ((dyna_flags & DYNAWIZ_FLAG_PAGESADDED) != 0u) {
        if (register_error == ERROR_SUCCESS ||
            (dyna_flags & DYNAWIZ_FLAG_ANALYZE_HANDLECONFLICT) == 0u) {
            res |= HDW_AN_JUMP_NEXT_DYNA;
        }
    }

    if (register_error == ERROR_SUCCESS &&
        is_pnp_device == 0u &&
        has_resources != 0u &&
        has_forced_config == 0u) {
        res |= HDW_AN_NEED_RESOURCE_PICKER;
    }

    g_hdw.analyze_result = res;
    if (is_pnp_device != 0u) {
        g_hdw.flags |= HWZ_FLAG_PNP_DEVICE;
    } else {
        g_hdw.flags &= ~HWZ_FLAG_PNP_DEVICE;
    }
    return res;
}

/*
 * Mirrors CompareInfIdToHardwareIds (analyze.c) over a NUL-separated
 * double-NUL-terminated ASCII multi-sz list placed in g_hdw.str_buf.
 */
WASM_EXPORT uint32_t hdwwiz_compare_inf_id_multi_sz(uint32_t hw_list_off, uint32_t inf_id_off) {
    uint32_t p = hw_list_off;
    if (hw_list_off >= MAX_STR_BUF_BYTES || inf_id_off >= MAX_STR_BUF_BYTES) {
        return 0u;
    }

    while (p < MAX_STR_BUF_BYTES && g_hdw.str_buf[p] != 0u) {
        uint32_t a = p;
        uint32_t b = inf_id_off;
        while (a < MAX_STR_BUF_BYTES && b < MAX_STR_BUF_BYTES) {
            uint8_t ca = to_lower_ascii(g_hdw.str_buf[a]);
            uint8_t cb = to_lower_ascii(g_hdw.str_buf[b]);
            if (ca != cb) {
                break;
            }
            if (ca == 0u) {
                return 1u;
            }
            a++;
            b++;
        }
        while (p < MAX_STR_BUF_BYTES && g_hdw.str_buf[p] != 0u) {
            p++;
        }
        if (p < MAX_STR_BUF_BYTES) {
            p++;
        }
    }
    return 0u;
}

/* ---- install.c: Silent install & reboot evaluation ---- */

/*
 * Mirrors InstallSilentChildSiblings (install.c):
 *   is_silent = reinstall_all || (dev_caps & CM_DEVCAP_SILENTINSTALL)
 *   needs_install = is_silent && ((config_flags & CONFIGFLAG_FINISH_INSTALL) ||
 *                                 problem == CM_PROB_REINSTALL ||
 *                                 problem == CM_PROB_NOT_CONFIGURED)
 */
WASM_EXPORT uint32_t hdwwiz_needs_silent_install(
    uint32_t dev_caps,
    uint32_t config_flags,
    uint32_t problem,
    uint32_t reinstall_all
) {
    uint32_t is_silent = (reinstall_all != 0u) || ((dev_caps & CM_DEVCAP_SILENTINSTALL) != 0u);
    if (!is_silent) {
        return 0u;
    }
    if ((config_flags & CONFIGFLAG_FINISH_INSTALL) != 0u) {
        return 1u;
    }
    if (problem == CM_PROB_REINSTALL || problem == CM_PROB_NOT_CONFIGURED) {
        return 1u;
    }
    return 0u;
}

/*
 * Evaluates SetupAPI reboot requirement flags (DI_NEEDRESTART | DI_NEEDREBOOT).
 */
WASM_EXPORT uint32_t hdwwiz_eval_reboot_flags(uint32_t install_flags) {
    uint32_t masked = install_flags & (DI_NEEDRESTART | DI_NEEDREBOOT);
    if (masked != 0u) {
        g_hdw.reboot |= masked;
        g_hdw.flags |= HWZ_FLAG_PROMPT_REBOOT;
    }
    return masked;
}

/* ---- miscutil.c helpers ---- */

/*
 * Mirrors Use256Color (miscutil.c): returns 1 if bpp >= 8.
 */
WASM_EXPORT uint32_t hdwwiz_use_256_color(uint32_t bpp) {
    return (bpp >= 8u) ? 1u : 0u;
}

/*
 * Mirrors CreateDIBPalette (miscutil.c): number of palette entries for bit_count.
 */
WASM_EXPORT uint32_t hdwwiz_dib_palette_colors(uint32_t bit_count) {
    if (bit_count <= 8u) {
        return 1u << bit_count;
    }
    return 0u;
}
