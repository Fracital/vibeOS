/*
 * Windows XP Task Manager (taskmgr.exe, NT 5.1)
 * C11 reference decompilation for 1:1 Rust port.
 *
 * Covers:
 * - Exact NT 5.1 Win32 dialog, menu, control, command, and message IDs
 * - CProcPage process table, filtering, priority/affinity, End Process Tree,
 *   and deterministic multi-column sorting (CompareProcInfo parity)
 * - CPerfPage CPU/Kernel/Commit ring-buffer history, NT 100ns tick delta math,
 *   scrolling graph coordinate projection, and segmented LED bar-gauge math
 * - CTaskPage window list, Switch To / Bring To Front / tile / cascade,
 *   Go To Process, and two-phase EndTask (WM_CLOSE grace timeout -> force kill)
 * - CSysTray 12-level CPU usage tray icon meter, 16x16 RGBA32 icon rasterizer,
 *   tooltip formatting, and tray click/restore state machine
 * - Top-level TaskMgrApp WndProc dispatch, tiny-footprint mode, and status bar
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Win32 message and notification constants                                  */
/* ------------------------------------------------------------------------- */

#define TM_WM_CREATE          0x0001u
#define TM_WM_DESTROY         0x0002u
#define TM_WM_SIZE            0x0005u
#define TM_WM_CLOSE           0x0010u
#define TM_WM_SYSCOLORCHANGE  0x0015u
#define TM_WM_NOTIFY          0x004Eu
#define TM_WM_INITDIALOG      0x0110u
#define TM_WM_COMMAND         0x0111u
#define TM_WM_TIMER           0x0113u
#define TM_WM_LBUTTONDBLCLK   0x0203u
#define TM_WM_RBUTTONUP       0x0205u
#define TM_WM_USER            0x0400u
#define TM_WM_TRAYICON        (TM_WM_USER + 11u)

#define TM_TCN_SELCHANGE      0xFFFFFDD9u /* (TCN_FIRST - 1) = (-550 - 1) */
#define TM_LVN_COLUMNCLICK    0xFFFFFF94u /* (LVN_FIRST - 8) = (-100 - 8) */
#define TM_NM_DBLCLK          0xFFFFFFFDu /* (NM_FIRST - 3)               */

#define TM_TIMER_UPDATE       1u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 taskmgr.exe RT_DIALOG resource IDs                       */
/* ------------------------------------------------------------------------- */

#define IDD_MAINWND           105u
#define IDD_PERFPAGE          108u
#define IDD_NETPAGE           109u
#define IDD_PROCPAGE          110u
#define IDD_TASKPAGE          112u
#define IDD_CREATEDESKTOP     116u
#define IDD_SELECTPROCCOLS    121u
#define IDD_AFFINITY          124u
#define IDD_SELECTUSERCOLS    129u
#define IDD_USERSPAGE         3000u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 taskmgr.exe RT_MENU / RT_ACCELERATOR resource IDs        */
/* ------------------------------------------------------------------------- */

#define IDR_MAINMENU_TASK     106u
#define IDR_TASK_CONTEXT      111u
#define IDR_PROC_CONTEXT      117u
#define IDR_TRAYMENU          119u
#define IDR_MAINMENU_PROC     120u
#define IDR_MAINMENU_PERF     121u
#define IDR_PERF_CONTEXT      128u
#define IDR_MAINMENU_NET      2400u
#define IDR_MAINMENU_USER     3200u
#define IDR_USER_CONTEXT      3201u
#define IDR_SHUTDOWN          4001u
#define IDR_ACCELERATORS      120u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 taskmgr.exe control IDs                                  */
/* ------------------------------------------------------------------------- */

#define IDC_TABS              1000u
#define IDC_CPUGRAPH          1004u
#define IDC_MEMGRAPH          1005u
#define IDC_MEMHIST           1006u
#define IDC_SHOWALL           1008u
#define IDC_PROCLIST          1009u
#define IDC_ENDPROCESS        1010u
#define IDC_TOTAL_PHYSICAL    1012u
#define IDC_AVAIL_PHYSICAL    1013u
#define IDC_COMMIT_TOTAL      1014u
#define IDC_FILE_CACHE        1015u
#define IDC_COMMIT_LIMIT      1017u
#define IDC_COMMIT_PEAK       1018u
#define IDC_KERNEL_TOTAL      1019u
#define IDC_KERNEL_PAGED      1026u
#define IDC_TOTAL_HANDLES     1034u
#define IDC_TOTAL_THREADS     1036u
#define IDC_TOTAL_PROCESSES   1038u
#define IDC_KERNEL_NONPAGED   1040u
#define IDC_SWITCHTO          1048u
#define IDC_BRINGTOFRONT      1049u
#define IDC_TERMINATE         1050u
#define IDC_TASKLIST          1053u
#define IDC_CPUHIST_0         1075u
#define IDC_NICTREE           2600u
#define IDC_NOADAPTERS        2603u
#define IDC_GRAPHSCROLL       2606u
#define IDC_USERLIST          3002u

/* ------------------------------------------------------------------------- */
/* Authentic NT 5.1 taskmgr.exe menu / command IDs                           */
/* ------------------------------------------------------------------------- */

#define IDM_RUN                  40001u
#define IDM_EXIT                 40002u
#define IDM_ALWAYSONTOP          40006u
#define IDM_MINIMIZEONUSE        40007u
#define IDM_LARGEICONS           40015u
#define IDM_SMALLICONS           40016u
#define IDM_DETAILS              40017u
#define IDM_ALLCPUS              40018u
#define IDM_MULTIGRAPH           40019u
#define IDM_ABOUT                40021u
#define IDM_HIGH                 40022u
#define IDM_NORMAL               40023u
#define IDM_LOW                  40024u
#define IDM_PAUSED               40025u
#define IDM_PROC_TERMINATE       40028u
#define IDM_PROC_REALTIME        40029u
#define IDM_PROC_HIGH            40030u
#define IDM_PROC_NORMAL          40031u
#define IDM_PROC_LOW             40032u
#define IDM_PROC_ABOVENORMAL     40033u
#define IDM_PROC_BELOWNORMAL     40034u
#define IDM_PROC_DEBUG           40035u
#define IDM_PROC_AFFINITY        40036u
#define IDM_TASK_SWITCHTO        40044u
#define IDM_TASK_BRINGTOFRONT    40045u
#define IDM_TASK_ENDTASK         40046u
#define IDM_TASK_MINIMIZE        40047u
#define IDM_TASK_MAXIMIZE        40048u
#define IDM_HELP                 40049u
#define IDM_TASK_CASCADE         40050u
#define IDM_TASK_TILEHORZ        40051u
#define IDM_TASK_TILEVERT        40052u
#define IDM_REFRESH              40053u
#define IDM_KERNELTIMES          40056u
#define IDM_HIDE                 40063u
#define IDM_HIDEWHENMIN          40065u
#define IDM_SHOW16BIT            40098u
#define IDM_NEXTTAB              40100u
#define IDM_PREVTAB              40101u
#define IDM_PROC_TERMINATETREE   40105u
#define IDM_TASK_FINDPROCESS     40106u
#define IDM_RESTORETASKMAN       40107u

/* ------------------------------------------------------------------------- */
/* Priority classes, update speeds, and capacities                           */
/* ------------------------------------------------------------------------- */

#define TM_PRIORITY_IDLE          0x00000040u
#define TM_PRIORITY_BELOW_NORMAL  0x00004000u
#define TM_PRIORITY_NORMAL        0x00000020u
#define TM_PRIORITY_ABOVE_NORMAL  0x00008000u
#define TM_PRIORITY_HIGH          0x00000080u
#define TM_PRIORITY_REALTIME      0x00000100u

#define TM_UPDATE_HIGH_MS         500u
#define TM_UPDATE_NORMAL_MS       1000u
#define TM_UPDATE_LOW_MS          4000u
#define TM_UPDATE_PAUSED_MS       0u

#define TM_MAX_PROCS              128u
#define TM_MAX_TASKS              64u
#define TM_NAME_LEN               64u
#define TM_TITLE_LEN              128u

#define TM_PERF_HIST_SIZE         2000u
#define TM_PERF_MAX_CPUS          32u
#define TM_GRAPH_GRID_STEP_PX     12u
#define TM_GRAPH_SCROLL_STEP_PX   2u
#define TM_GRAPH_PX_PER_SAMPLE    2u

#define TM_ENDTASK_TIMEOUT_MS     5000u

#define TM_TRAY_ICON_SIZE         16u
#define TM_TRAY_ICON_LEVELS       12u
#define TM_TRAY_PIXELS            (TM_TRAY_ICON_SIZE * TM_TRAY_ICON_SIZE)

/* Classic NT 5.1 graph and tray RGBA32 colors (0xAARRGGBB) */
#define TM_COLOR_BLACK            0xFF000000u
#define TM_COLOR_DARK_GREEN       0xFF004000u
#define TM_COLOR_BRIGHT_GREEN     0xFF00FF00u
#define TM_COLOR_BRIGHT_RED       0xFFFF0000u
#define TM_COLOR_YELLOW           0xFFFFFF00u
#define TM_COLOR_BORDER_GRAY      0xFF808080u

/* ------------------------------------------------------------------------- */
/* Enumerations                                                              */
/* ------------------------------------------------------------------------- */

typedef enum TmTab {
    TM_TAB_APPLICATIONS = 0,
    TM_TAB_PROCESSES    = 1,
    TM_TAB_PERFORMANCE  = 2,
    TM_TAB_NETWORKING   = 3,
    TM_TAB_USERS        = 4,
    TM_TAB_COUNT        = 5
} TmTab;

typedef enum TmUpdateSpeed {
    TM_SPEED_HIGH   = 0,
    TM_SPEED_NORMAL = 1,
    TM_SPEED_LOW    = 2,
    TM_SPEED_PAUSED = 3
} TmUpdateSpeed;

typedef enum TmCpuGraphMode {
    TM_CPU_GRAPH_ALL_ONE     = 0,
    TM_CPU_GRAPH_ONE_PER_CPU = 1
} TmCpuGraphMode;

typedef enum TmProcColumn {
    COL_IMAGENAME       = 0,
    COL_PID             = 1,
    COL_USERNAME        = 2,
    COL_SESSIONID       = 3,
    COL_CPU             = 4,
    COL_CPUTIME         = 5,
    COL_MEMUSAGE        = 6,
    COL_MEMUSAGEDIFF    = 7,
    COL_PAGEFAULTS      = 8,
    COL_PAGEFAULTSDIFF  = 9,
    COL_COMMITCHARGE    = 10,
    COL_PAGEDPOOL       = 11,
    COL_NONPAGEDPOOL    = 12,
    COL_BASEPRIORITY    = 13,
    COL_HANDLECOUNT     = 14,
    COL_THREADCOUNT     = 15,
    COL_USEROBJECTS     = 16,
    COL_GDIOBJECTS      = 17,
    COL_READOPERATIONS  = 18,
    COL_WRITEOPERATIONS = 19,
    COL_OTHEROPERATIONS = 20,
    COL_READXFER        = 21,
    COL_WRITEXFER       = 22,
    COL_OTHERXFER       = 23,
    COL_MAX             = 24
} TmProcColumn;

typedef enum TmProcTerminateResult {
    TM_PROC_TERM_OK            = 0,
    TM_PROC_TERM_NOT_FOUND     = 1,
    TM_PROC_TERM_ACCESS_DENIED = 2
} TmProcTerminateResult;

typedef enum TmTaskStatus {
    TM_TASK_RUNNING        = 0,
    TM_TASK_NOT_RESPONDING = 1
} TmTaskStatus;

typedef enum TmTaskViewMode {
    TM_TASK_VIEW_LARGE_ICONS = 0,
    TM_TASK_VIEW_SMALL_ICONS = 1,
    TM_TASK_VIEW_DETAILS     = 2
} TmTaskViewMode;

typedef enum TmEndTaskPhase {
    TM_ENDTASK_IDLE       = 0,
    TM_ENDTASK_WM_CLOSE   = 1,
    TM_ENDTASK_WAIT_FORCE = 2
} TmEndTaskPhase;

typedef enum TmEndTaskResult {
    TM_ENDTASK_NONE          = 0,
    TM_ENDTASK_NOT_FOUND     = 1,
    TM_ENDTASK_SENT_WM_CLOSE = 2,
    TM_ENDTASK_NEEDS_FORCE   = 3,
    TM_ENDTASK_CLOSED        = 4,
    TM_ENDTASK_FORCED        = 5
} TmEndTaskResult;

typedef enum TmWindowArrange {
    TM_ARRANGE_NONE      = 0,
    TM_ARRANGE_CASCADE   = 1,
    TM_ARRANGE_TILE_HORZ = 2,
    TM_ARRANGE_TILE_VERT = 3,
    TM_ARRANGE_MINIMIZE  = 4,
    TM_ARRANGE_MAXIMIZE  = 5
} TmWindowArrange;

typedef enum TmTrayAction {
    TM_TRAY_NIM_NONE   = 0,
    TM_TRAY_NIM_ADD    = 1,
    TM_TRAY_NIM_MODIFY = 2,
    TM_TRAY_NIM_DELETE = 3
} TmTrayAction;

/* ------------------------------------------------------------------------- */
/* Data structures                                                           */
/* ------------------------------------------------------------------------- */

typedef struct TmProcInfo {
    uint32_t pid;
    uint32_t parent_pid;
    uint32_t session_id;
    char     image_name[TM_NAME_LEN];
    char     user_name[TM_NAME_LEN];
    uint8_t  cpu_percent;
    uint64_t cpu_time_100ns;
    uint64_t working_set_kb;
    int64_t  working_set_diff_kb;
    uint64_t page_faults;
    int64_t  page_faults_diff;
    uint64_t commit_charge_kb;
    uint64_t paged_pool_kb;
    uint64_t nonpaged_pool_kb;
    int32_t  base_priority;
    uint32_t priority_class;
    uint32_t affinity_mask;
    uint32_t handle_count;
    uint32_t thread_count;
    uint32_t user_objects;
    uint32_t gdi_objects;
    uint64_t io_read_ops;
    uint64_t io_write_ops;
    uint64_t io_other_ops;
    uint64_t io_read_bytes;
    uint64_t io_write_bytes;
    uint64_t io_other_bytes;
    bool     is_16bit;
    bool     is_critical;
    uint32_t pass_count;
} TmProcInfo;

typedef struct CProcPage {
    TmProcInfo procs[TM_MAX_PROCS];
    uint32_t   proc_count;
    TmProcColumn sort_column;
    int32_t    sort_direction; /* +1 ascending, -1 descending */
    uint32_t   selected_pid;
    uint32_t   current_session_id;
    uint32_t   system_affinity_mask;
    bool       show_all_users;
    bool       show_16bit;
    uint32_t   column_mask;
    uint32_t   pass_count;
} CProcPage;

typedef struct TmCpuTickSample {
    uint64_t idle_100ns;
    uint64_t kernel_100ns; /* Includes idle_100ns, matching NT kernel */
    uint64_t user_100ns;
} TmCpuTickSample;

typedef struct TmMemCounters {
    uint64_t physical_total_kb;
    uint64_t physical_avail_kb;
    uint64_t file_cache_kb;
    uint64_t commit_total_kb;
    uint64_t commit_limit_kb;
    uint64_t commit_peak_kb;
    uint64_t kernel_total_kb;
    uint64_t kernel_paged_kb;
    uint64_t kernel_nonpaged_kb;
    uint32_t handle_count;
    uint32_t thread_count;
    uint32_t process_count;
} TmMemCounters;

typedef struct TmGraphPoint {
    int32_t x;
    int32_t y;
} TmGraphPoint;

typedef struct TmMeterBars {
    uint32_t total_bars;
    uint32_t lit_total;
    uint32_t lit_kernel;
} TmMeterBars;

typedef struct CPerfPage {
    uint32_t        cpu_count;
    TmCpuGraphMode  cpu_graph_mode;
    bool            show_kernel_times;
    uint32_t        hist_head;   /* Index of newest sample in ring buffer */
    uint32_t        hist_count;  /* Number of valid samples (0..TM_PERF_HIST_SIZE) */
    uint32_t        grid_scroll_px;
    bool            has_prev_ticks;
    TmCpuTickSample prev_ticks[TM_PERF_MAX_CPUS];
    uint8_t         cpu_history[TM_PERF_MAX_CPUS][TM_PERF_HIST_SIZE];
    uint8_t         kernel_history[TM_PERF_MAX_CPUS][TM_PERF_HIST_SIZE];
    uint8_t         total_cpu_history[TM_PERF_HIST_SIZE];
    uint8_t         total_kernel_history[TM_PERF_HIST_SIZE];
    uint64_t        commit_history_kb[TM_PERF_HIST_SIZE];
    uint8_t         current_cpu_pct;
    uint8_t         current_kernel_pct;
    uint8_t         current_commit_pct;
    TmMemCounters   mem;
} CPerfPage;

typedef struct TmTaskInfo {
    uint32_t     hwnd;
    uint32_t     pid;
    char         title[TM_TITLE_LEN];
    TmTaskStatus status;
    bool         is_minimized;
    bool         is_maximized;
    uint32_t     z_order;
    bool         selected;
    uint32_t     pass_count;
} TmTaskInfo;

typedef struct TmEndTaskState {
    TmEndTaskPhase phase;
    uint32_t       target_hwnd;
    uint32_t       target_pid;
    uint32_t       elapsed_ms;
} TmEndTaskState;

typedef struct CTaskPage {
    TmTaskInfo      tasks[TM_MAX_TASKS];
    uint32_t        task_count;
    TmTaskViewMode  view_mode;
    uint32_t        active_hwnd;
    TmWindowArrange last_arrange;
    TmEndTaskState  end_task;
    uint32_t        pass_count;
} CTaskPage;

typedef struct CSysTray {
    bool         icon_installed;
    uint8_t      last_cpu_pct;
    uint8_t      last_kernel_pct;
    bool         show_kernel_times;
    uint8_t      icon_index; /* 0..11 */
    TmTrayAction last_action;
    uint32_t     update_count;
    char         tooltip[64];
    uint32_t     icon_pixels[TM_TRAY_PIXELS];
} CSysTray;

typedef struct TaskMgrApp {
    TmTab          active_tab;
    TmUpdateSpeed  update_speed;
    bool           always_on_top;
    bool           minimize_on_use;
    bool           hide_when_minimized;
    bool           tiny_footprint;
    bool           is_minimized;
    bool           is_hidden;
    bool           is_running;
    bool           tray_menu_requested;
    uint32_t       timer_interval_ms;
    uint32_t       refresh_count;
    CProcPage      proc_page;
    CPerfPage      perf_page;
    CTaskPage      task_page;
    CSysTray       sys_tray;
} TaskMgrApp;

/* ------------------------------------------------------------------------- */
/* Internal helpers                                                          */
/* ------------------------------------------------------------------------- */

static void tm_copy_str(char *dst, size_t cap, const char *src) {
    if (cap == 0u) {
        return;
    }
    if (src == NULL) {
        dst[0] = '\0';
        return;
    }
    size_t i = 0u;
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static unsigned char tm_ascii_lower(unsigned char c) {
    if (c >= (unsigned char)'A' && c <= (unsigned char)'Z') {
        return (unsigned char)(c + ((unsigned char)'a' - (unsigned char)'A'));
    }
    return c;
}

static int32_t tm_stricmp_ascii(const char *a, const char *b) {
    size_t i = 0u;
    for (;;) {
        unsigned char ca = tm_ascii_lower((unsigned char)a[i]);
        unsigned char cb = tm_ascii_lower((unsigned char)b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0u) {
            return 0;
        }
        i++;
    }
}

static int32_t tm_cmp_u32(uint32_t a, uint32_t b) {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

static int32_t tm_cmp_i32(int32_t a, int32_t b) {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

static int32_t tm_cmp_u64(uint64_t a, uint64_t b) {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

static int32_t tm_cmp_i64(int64_t a, int64_t b) {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

/* ------------------------------------------------------------------------- */
/* CProcPage implementation                                                  */
/* ------------------------------------------------------------------------- */

int32_t tm_proc_default_sort_direction(TmProcColumn col) {
    switch (col) {
        case COL_IMAGENAME:
        case COL_PID:
        case COL_USERNAME:
        case COL_SESSIONID:
            return 1; /* Ascending */
        default:
            return -1; /* Descending for numeric resource counters */
    }
}

void tm_proc_page_init(CProcPage *page, uint32_t current_session_id, uint32_t cpu_count) {
    memset(page, 0, sizeof(*page));
    page->sort_column = COL_IMAGENAME;
    page->sort_direction = 1;
    page->selected_pid = 0xFFFFFFFFu;
    page->current_session_id = current_session_id;
    if (cpu_count == 0u) {
        cpu_count = 1u;
    }
    if (cpu_count >= 32u) {
        page->system_affinity_mask = 0xFFFFFFFFu;
    } else {
        page->system_affinity_mask = (1u << cpu_count) - 1u;
    }
    page->show_all_users = true;
    page->show_16bit = true;
    /* Default NT 5.1 columns: Image Name, User Name, CPU, Mem Usage */
    page->column_mask =
        (1u << COL_IMAGENAME) |
        (1u << COL_USERNAME) |
        (1u << COL_CPU) |
        (1u << COL_MEMUSAGE);
}

bool tm_proc_page_upsert(CProcPage *page, const TmProcInfo *info) {
    for (uint32_t i = 0u; i < page->proc_count; i++) {
        if (page->procs[i].pid == info->pid) {
            uint64_t prev_ws = page->procs[i].working_set_kb;
            uint64_t prev_pf = page->procs[i].page_faults;
            page->procs[i] = *info;
            page->procs[i].working_set_diff_kb =
                (int64_t)info->working_set_kb - (int64_t)prev_ws;
            page->procs[i].page_faults_diff =
                (int64_t)info->page_faults - (int64_t)prev_pf;
            page->procs[i].pass_count = page->pass_count;
            return true;
        }
    }
    if (page->proc_count >= TM_MAX_PROCS) {
        return false;
    }
    page->procs[page->proc_count] = *info;
    page->procs[page->proc_count].pass_count = page->pass_count;
    page->proc_count++;
    return true;
}

int32_t tm_proc_compare(
    const TmProcInfo *a,
    const TmProcInfo *b,
    TmProcColumn col,
    int32_t sort_direction
) {
    int32_t cmp = 0;
    switch (col) {
        case COL_IMAGENAME:
            cmp = tm_stricmp_ascii(a->image_name, b->image_name);
            break;
        case COL_PID:
            cmp = tm_cmp_u32(a->pid, b->pid);
            break;
        case COL_USERNAME:
            cmp = tm_stricmp_ascii(a->user_name, b->user_name);
            break;
        case COL_SESSIONID:
            cmp = tm_cmp_u32(a->session_id, b->session_id);
            break;
        case COL_CPU:
            cmp = tm_cmp_u32((uint32_t)a->cpu_percent, (uint32_t)b->cpu_percent);
            break;
        case COL_CPUTIME:
            cmp = tm_cmp_u64(a->cpu_time_100ns, b->cpu_time_100ns);
            break;
        case COL_MEMUSAGE:
            cmp = tm_cmp_u64(a->working_set_kb, b->working_set_kb);
            break;
        case COL_MEMUSAGEDIFF:
            cmp = tm_cmp_i64(a->working_set_diff_kb, b->working_set_diff_kb);
            break;
        case COL_PAGEFAULTS:
            cmp = tm_cmp_u64(a->page_faults, b->page_faults);
            break;
        case COL_PAGEFAULTSDIFF:
            cmp = tm_cmp_i64(a->page_faults_diff, b->page_faults_diff);
            break;
        case COL_COMMITCHARGE:
            cmp = tm_cmp_u64(a->commit_charge_kb, b->commit_charge_kb);
            break;
        case COL_PAGEDPOOL:
            cmp = tm_cmp_u64(a->paged_pool_kb, b->paged_pool_kb);
            break;
        case COL_NONPAGEDPOOL:
            cmp = tm_cmp_u64(a->nonpaged_pool_kb, b->nonpaged_pool_kb);
            break;
        case COL_BASEPRIORITY:
            cmp = tm_cmp_i32(a->base_priority, b->base_priority);
            break;
        case COL_HANDLECOUNT:
            cmp = tm_cmp_u32(a->handle_count, b->handle_count);
            break;
        case COL_THREADCOUNT:
            cmp = tm_cmp_u32(a->thread_count, b->thread_count);
            break;
        case COL_USEROBJECTS:
            cmp = tm_cmp_u32(a->user_objects, b->user_objects);
            break;
        case COL_GDIOBJECTS:
            cmp = tm_cmp_u32(a->gdi_objects, b->gdi_objects);
            break;
        case COL_READOPERATIONS:
            cmp = tm_cmp_u64(a->io_read_ops, b->io_read_ops);
            break;
        case COL_WRITEOPERATIONS:
            cmp = tm_cmp_u64(a->io_write_ops, b->io_write_ops);
            break;
        case COL_OTHEROPERATIONS:
            cmp = tm_cmp_u64(a->io_other_ops, b->io_other_ops);
            break;
        case COL_READXFER:
            cmp = tm_cmp_u64(a->io_read_bytes, b->io_read_bytes);
            break;
        case COL_WRITEXFER:
            cmp = tm_cmp_u64(a->io_write_bytes, b->io_write_bytes);
            break;
        case COL_OTHERXFER:
            cmp = tm_cmp_u64(a->io_other_bytes, b->io_other_bytes);
            break;
        case COL_MAX:
        default:
            cmp = 0;
            break;
    }

    if (cmp != 0) {
        return (sort_direction < 0) ? -cmp : cmp;
    }

    /* Deterministic NT 5.1 tie-breaker: image_name asc, then pid asc */
    cmp = tm_stricmp_ascii(a->image_name, b->image_name);
    if (cmp != 0) {
        return cmp;
    }
    return tm_cmp_u32(a->pid, b->pid);
}

void tm_proc_page_sort(CProcPage *page) {
    /* Stable insertion sort using exact tm_proc_compare ordering */
    for (uint32_t i = 1u; i < page->proc_count; i++) {
        TmProcInfo key = page->procs[i];
        uint32_t j = i;
        while (j > 0u &&
               tm_proc_compare(
                   &page->procs[j - 1u],
                   &key,
                   page->sort_column,
                   page->sort_direction
               ) > 0) {
            page->procs[j] = page->procs[j - 1u];
            j--;
        }
        page->procs[j] = key;
    }
}

void tm_proc_page_click_column(CProcPage *page, TmProcColumn col) {
    if (col >= COL_MAX) {
        return;
    }
    if (page->sort_column == col) {
        page->sort_direction = -page->sort_direction;
    } else {
        page->sort_column = col;
        page->sort_direction = tm_proc_default_sort_direction(col);
    }
    tm_proc_page_sort(page);
}

bool tm_proc_page_is_visible(const CProcPage *page, const TmProcInfo *info) {
    if (!page->show_all_users && info->session_id != page->current_session_id) {
        return false;
    }
    if (!page->show_16bit && info->is_16bit) {
        return false;
    }
    return true;
}

uint32_t tm_proc_page_visible_indices(
    const CProcPage *page,
    uint32_t *out_indices,
    uint32_t max_out
) {
    uint32_t written = 0u;
    for (uint32_t i = 0u; i < page->proc_count && written < max_out; i++) {
        if (tm_proc_page_is_visible(page, &page->procs[i])) {
            out_indices[written++] = i;
        }
    }
    return written;
}

TmProcTerminateResult tm_proc_page_terminate(CProcPage *page, uint32_t pid) {
    for (uint32_t i = 0u; i < page->proc_count; i++) {
        if (page->procs[i].pid == pid) {
            /* Idle (0), System (4), and critical processes cannot be killed */
            if (pid == 0u || pid == 4u || page->procs[i].is_critical) {
                return TM_PROC_TERM_ACCESS_DENIED;
            }
            for (uint32_t j = i; j + 1u < page->proc_count; j++) {
                page->procs[j] = page->procs[j + 1u];
            }
            page->proc_count--;
            if (page->selected_pid == pid) {
                page->selected_pid = 0xFFFFFFFFu;
            }
            return TM_PROC_TERM_OK;
        }
    }
    return TM_PROC_TERM_NOT_FOUND;
}

uint32_t tm_proc_page_terminate_tree(CProcPage *page, uint32_t root_pid) {
    uint32_t queue[TM_MAX_PROCS];
    uint32_t q_head = 0u;
    uint32_t q_tail = 0u;

    /* Verify root exists and is terminable */
    bool found = false;
    for (uint32_t i = 0u; i < page->proc_count; i++) {
        if (page->procs[i].pid == root_pid) {
            if (root_pid == 0u || root_pid == 4u || page->procs[i].is_critical) {
                return 0u;
            }
            found = true;
            break;
        }
    }
    if (!found) {
        return 0u;
    }

    queue[q_tail++] = root_pid;
    while (q_head < q_tail) {
        uint32_t cur = queue[q_head++];
        for (uint32_t i = 0u; i < page->proc_count; i++) {
            if (page->procs[i].parent_pid == cur && page->procs[i].pid != cur) {
                bool seen = false;
                for (uint32_t k = 0u; k < q_tail; k++) {
                    if (queue[k] == page->procs[i].pid) {
                        seen = true;
                        break;
                    }
                }
                if (!seen && q_tail < TM_MAX_PROCS) {
                    queue[q_tail++] = page->procs[i].pid;
                }
            }
        }
    }

    uint32_t killed = 0u;
    for (uint32_t i = 0u; i < q_tail; i++) {
        if (tm_proc_page_terminate(page, queue[i]) == TM_PROC_TERM_OK) {
            killed++;
        }
    }
    return killed;
}

bool tm_proc_page_set_priority(CProcPage *page, uint32_t pid, uint32_t priority_class) {
    int32_t base_prio = 8;
    switch (priority_class) {
        case TM_PRIORITY_IDLE:         base_prio = 4;  break;
        case TM_PRIORITY_BELOW_NORMAL: base_prio = 6;  break;
        case TM_PRIORITY_NORMAL:       base_prio = 8;  break;
        case TM_PRIORITY_ABOVE_NORMAL: base_prio = 10; break;
        case TM_PRIORITY_HIGH:         base_prio = 13; break;
        case TM_PRIORITY_REALTIME:     base_prio = 24; break;
        default:                       return false;
    }
    for (uint32_t i = 0u; i < page->proc_count; i++) {
        if (page->procs[i].pid == pid) {
            if (pid == 0u || pid == 4u) {
                return false;
            }
            page->procs[i].priority_class = priority_class;
            page->procs[i].base_priority = base_prio;
            return true;
        }
    }
    return false;
}

bool tm_proc_page_set_affinity(CProcPage *page, uint32_t pid, uint32_t affinity_mask) {
    uint32_t masked = affinity_mask & page->system_affinity_mask;
    if (masked == 0u) {
        return false;
    }
    for (uint32_t i = 0u; i < page->proc_count; i++) {
        if (page->procs[i].pid == pid) {
            if (pid == 0u || pid == 4u) {
                return false;
            }
            page->procs[i].affinity_mask = masked;
            return true;
        }
    }
    return false;
}

/* ------------------------------------------------------------------------- */
/* CPerfPage ring-buffer & graph math implementation                         */
/* ------------------------------------------------------------------------- */

void tm_perf_page_init(CPerfPage *page, uint32_t cpu_count) {
    memset(page, 0, sizeof(*page));
    if (cpu_count == 0u) {
        cpu_count = 1u;
    }
    if (cpu_count > TM_PERF_MAX_CPUS) {
        cpu_count = TM_PERF_MAX_CPUS;
    }
    page->cpu_count = cpu_count;
    page->cpu_graph_mode = (cpu_count > 1u) ? TM_CPU_GRAPH_ONE_PER_CPU : TM_CPU_GRAPH_ALL_ONE;
    page->show_kernel_times = false;
    page->hist_head = 0u;
    page->hist_count = 0u;
    page->grid_scroll_px = 0u;
    page->has_prev_ticks = false;
}

static uint32_t tm_perf_ring_index(const CPerfPage *page, uint32_t age) {
    return (page->hist_head + TM_PERF_HIST_SIZE - (age % TM_PERF_HIST_SIZE)) % TM_PERF_HIST_SIZE;
}

void tm_perf_page_push_sample(
    CPerfPage *page,
    const TmCpuTickSample *ticks,
    uint32_t tick_count,
    const TmMemCounters *mem
) {
    uint32_t n_cpus = page->cpu_count;
    if (tick_count < n_cpus) {
        n_cpus = tick_count;
    }
    if (n_cpus == 0u) {
        return;
    }

    if (page->hist_count > 0u) {
        page->hist_head = (page->hist_head + 1u) % TM_PERF_HIST_SIZE;
    }
    if (page->hist_count < TM_PERF_HIST_SIZE) {
        page->hist_count++;
    }

    uint32_t slot = page->hist_head;
    uint32_t sum_cpu = 0u;
    uint32_t sum_kernel = 0u;

    for (uint32_t c = 0u; c < n_cpus; c++) {
        uint8_t cpu_pct = 0u;
        uint8_t kern_pct = 0u;
        if (page->has_prev_ticks) {
            uint64_t d_idle = ticks[c].idle_100ns - page->prev_ticks[c].idle_100ns;
            uint64_t d_kern = ticks[c].kernel_100ns - page->prev_ticks[c].kernel_100ns;
            uint64_t d_user = ticks[c].user_100ns - page->prev_ticks[c].user_100ns;
            uint64_t d_total = d_kern + d_user;

            if (d_total > 0u) {
                uint64_t busy = (d_total > d_idle) ? (d_total - d_idle) : 0u;
                uint64_t kern_busy = (d_kern > d_idle) ? (d_kern - d_idle) : 0u;
                uint64_t pct = (busy * 100u + (d_total / 2u)) / d_total;
                uint64_t kpct = (kern_busy * 100u + (d_total / 2u)) / d_total;
                if (pct > 100u) {
                    pct = 100u;
                }
                if (kpct > pct) {
                    kpct = pct;
                }
                cpu_pct = (uint8_t)pct;
                kern_pct = (uint8_t)kpct;
            }
        }
        page->prev_ticks[c] = ticks[c];
        page->cpu_history[c][slot] = cpu_pct;
        page->kernel_history[c][slot] = kern_pct;
        sum_cpu += (uint32_t)cpu_pct;
        sum_kernel += (uint32_t)kern_pct;
    }

    page->has_prev_ticks = true;
    page->current_cpu_pct = (uint8_t)(sum_cpu / n_cpus);
    page->current_kernel_pct = (uint8_t)(sum_kernel / n_cpus);
    if (page->current_kernel_pct > page->current_cpu_pct) {
        page->current_kernel_pct = page->current_cpu_pct;
    }
    page->total_cpu_history[slot] = page->current_cpu_pct;
    page->total_kernel_history[slot] = page->current_kernel_pct;

    if (mem != NULL) {
        uint64_t prev_peak = page->mem.commit_peak_kb;
        page->mem = *mem;
        if (prev_peak > page->mem.commit_peak_kb) {
            page->mem.commit_peak_kb = prev_peak;
        }
        if (page->mem.commit_total_kb > page->mem.commit_peak_kb) {
            page->mem.commit_peak_kb = page->mem.commit_total_kb;
        }
    }

    page->commit_history_kb[slot] = page->mem.commit_total_kb;
    if (page->mem.commit_limit_kb > 0u) {
        uint64_t cpct =
            (page->mem.commit_total_kb * 100u + (page->mem.commit_limit_kb / 2u)) /
            page->mem.commit_limit_kb;
        if (cpct > 100u) {
            cpct = 100u;
        }
        page->current_commit_pct = (uint8_t)cpct;
    } else {
        page->current_commit_pct = 0u;
    }

    page->grid_scroll_px =
        (page->grid_scroll_px + TM_GRAPH_SCROLL_STEP_PX) % TM_GRAPH_GRID_STEP_PX;
}

uint8_t tm_perf_get_total_cpu_sample(const CPerfPage *page, uint32_t age) {
    if (age >= page->hist_count) {
        return 0u;
    }
    return page->total_cpu_history[tm_perf_ring_index(page, age)];
}

uint8_t tm_perf_get_total_kernel_sample(const CPerfPage *page, uint32_t age) {
    if (age >= page->hist_count) {
        return 0u;
    }
    return page->total_kernel_history[tm_perf_ring_index(page, age)];
}

uint8_t tm_perf_get_cpu_sample(const CPerfPage *page, uint32_t cpu_idx, uint32_t age) {
    if (cpu_idx >= page->cpu_count || age >= page->hist_count) {
        return 0u;
    }
    return page->cpu_history[cpu_idx][tm_perf_ring_index(page, age)];
}

uint8_t tm_perf_get_kernel_sample(const CPerfPage *page, uint32_t cpu_idx, uint32_t age) {
    if (cpu_idx >= page->cpu_count || age >= page->hist_count) {
        return 0u;
    }
    return page->kernel_history[cpu_idx][tm_perf_ring_index(page, age)];
}

uint64_t tm_perf_get_commit_sample_kb(const CPerfPage *page, uint32_t age) {
    if (age >= page->hist_count) {
        return 0u;
    }
    return page->commit_history_kb[tm_perf_ring_index(page, age)];
}

int32_t tm_perf_pct_to_graph_y(uint8_t pct, int32_t top, int32_t bottom) {
    if (bottom <= top + 1) {
        return top;
    }
    uint32_t clamped = (pct > 100u) ? 100u : (uint32_t)pct;
    uint32_t span = (uint32_t)(bottom - top - 1);
    uint32_t offset = (clamped * span) / 100u;
    return bottom - 1 - (int32_t)offset;
}

int32_t tm_perf_commit_to_graph_y(
    uint64_t commit_kb,
    uint64_t limit_kb,
    int32_t top,
    int32_t bottom
) {
    if (bottom <= top + 1) {
        return top;
    }
    if (limit_kb == 0u) {
        return bottom - 1;
    }
    uint64_t clamped = (commit_kb > limit_kb) ? limit_kb : commit_kb;
    uint64_t span = (uint64_t)(bottom - top - 1);
    uint64_t offset = (clamped * span) / limit_kb;
    return bottom - 1 - (int32_t)offset;
}

uint32_t tm_perf_build_cpu_polyline(
    const CPerfPage *page,
    int32_t cpu_idx, /* -1 for aggregate total CPU, 0..cpu_count-1 for per-CPU */
    bool kernel_line,
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom,
    TmGraphPoint *out_points,
    uint32_t max_points
) {
    if (right <= left || bottom <= top || page->hist_count == 0u || max_points == 0u) {
        return 0u;
    }
    uint32_t width = (uint32_t)(right - left);
    uint32_t max_visible = (width / TM_GRAPH_PX_PER_SAMPLE) + 1u;
    uint32_t count = page->hist_count;
    if (count > max_visible) {
        count = max_visible;
    }
    if (count > max_points) {
        count = max_points;
    }

    for (uint32_t age = 0u; age < count; age++) {
        int32_t x = right - 1 - (int32_t)(age * TM_GRAPH_PX_PER_SAMPLE);
        if (x < left) {
            x = left;
        }
        uint8_t pct = 0u;
        if (cpu_idx < 0) {
            pct = kernel_line
                ? tm_perf_get_total_kernel_sample(page, age)
                : tm_perf_get_total_cpu_sample(page, age);
        } else {
            pct = kernel_line
                ? tm_perf_get_kernel_sample(page, (uint32_t)cpu_idx, age)
                : tm_perf_get_cpu_sample(page, (uint32_t)cpu_idx, age);
        }
        out_points[age].x = x;
        out_points[age].y = tm_perf_pct_to_graph_y(pct, top, bottom);
    }
    return count;
}

TmMeterBars tm_perf_calc_meter_bars(
    uint8_t total_pct,
    uint8_t kernel_pct,
    bool show_kernel_times,
    uint32_t bar_area_height_px
) {
    TmMeterBars out;
    /* NT 5.1 LED meter: 2px lit bar + 1px black gap = 3px pitch */
    out.total_bars = bar_area_height_px / 3u;
    if (out.total_bars == 0u) {
        out.lit_total = 0u;
        out.lit_kernel = 0u;
        return out;
    }
    uint32_t tp = (total_pct > 100u) ? 100u : (uint32_t)total_pct;
    uint32_t kp = (kernel_pct > tp) ? tp : (uint32_t)kernel_pct;
    out.lit_total = (tp * out.total_bars + 50u) / 100u;
    if (out.lit_total > out.total_bars) {
        out.lit_total = out.total_bars;
    }
    if (show_kernel_times) {
        out.lit_kernel = (kp * out.total_bars + 50u) / 100u;
        if (out.lit_kernel > out.lit_total) {
            out.lit_kernel = out.lit_total;
        }
    } else {
        out.lit_kernel = 0u;
    }
    return out;
}

/* ------------------------------------------------------------------------- */
/* CTaskPage implementation                                                  */
/* ------------------------------------------------------------------------- */

void tm_task_page_init(CTaskPage *page) {
    memset(page, 0, sizeof(*page));
    page->view_mode = TM_TASK_VIEW_DETAILS;
    page->last_arrange = TM_ARRANGE_NONE;
    page->end_task.phase = TM_ENDTASK_IDLE;
}

bool tm_task_page_upsert(CTaskPage *page, const TmTaskInfo *info) {
    for (uint32_t i = 0u; i < page->task_count; i++) {
        if (page->tasks[i].hwnd == info->hwnd) {
            bool was_selected = page->tasks[i].selected;
            page->tasks[i] = *info;
            page->tasks[i].selected = was_selected || info->selected;
            page->tasks[i].pass_count = page->pass_count;
            return true;
        }
    }
    if (page->task_count >= TM_MAX_TASKS) {
        return false;
    }
    page->tasks[page->task_count] = *info;
    page->tasks[page->task_count].pass_count = page->pass_count;
    page->task_count++;
    return true;
}

bool tm_task_page_remove(CTaskPage *page, uint32_t hwnd) {
    for (uint32_t i = 0u; i < page->task_count; i++) {
        if (page->tasks[i].hwnd == hwnd) {
            for (uint32_t j = i; j + 1u < page->task_count; j++) {
                page->tasks[j] = page->tasks[j + 1u];
            }
            page->task_count--;
            if (page->active_hwnd == hwnd) {
                page->active_hwnd = 0u;
            }
            if (page->end_task.target_hwnd == hwnd) {
                page->end_task.phase = TM_ENDTASK_IDLE;
                page->end_task.target_hwnd = 0u;
                page->end_task.target_pid = 0u;
                page->end_task.elapsed_ms = 0u;
            }
            return true;
        }
    }
    return false;
}

void tm_task_page_select(CTaskPage *page, uint32_t hwnd, bool multi) {
    for (uint32_t i = 0u; i < page->task_count; i++) {
        if (page->tasks[i].hwnd == hwnd) {
            page->tasks[i].selected = true;
        } else if (!multi) {
            page->tasks[i].selected = false;
        }
    }
}

bool tm_task_page_switch_to(CTaskPage *page, uint32_t hwnd) {
    uint32_t max_z = 0u;
    int32_t idx = -1;
    for (uint32_t i = 0u; i < page->task_count; i++) {
        if (page->tasks[i].z_order > max_z) {
            max_z = page->tasks[i].z_order;
        }
        if (page->tasks[i].hwnd == hwnd) {
            idx = (int32_t)i;
        }
    }
    if (idx < 0) {
        return false;
    }
    page->tasks[idx].is_minimized = false;
    page->tasks[idx].z_order = max_z + 1u;
    page->active_hwnd = hwnd;
    return true;
}

TmEndTaskResult tm_task_page_begin_end_task(CTaskPage *page, uint32_t hwnd) {
    for (uint32_t i = 0u; i < page->task_count; i++) {
        if (page->tasks[i].hwnd == hwnd) {
            page->end_task.target_hwnd = hwnd;
            page->end_task.target_pid = page->tasks[i].pid;
            page->end_task.elapsed_ms = 0u;
            if (page->tasks[i].status == TM_TASK_NOT_RESPONDING) {
                /* Hung apps jump directly to the End Program force prompt */
                page->end_task.phase = TM_ENDTASK_WAIT_FORCE;
                return TM_ENDTASK_NEEDS_FORCE;
            }
            page->end_task.phase = TM_ENDTASK_WM_CLOSE;
            return TM_ENDTASK_SENT_WM_CLOSE;
        }
    }
    return TM_ENDTASK_NOT_FOUND;
}

TmEndTaskResult tm_task_page_poll_end_task(
    CTaskPage *page,
    uint32_t delta_ms,
    bool window_closed,
    bool user_confirmed_force
) {
    if (page->end_task.phase == TM_ENDTASK_IDLE) {
        return TM_ENDTASK_NONE;
    }
    if (window_closed) {
        uint32_t hwnd = page->end_task.target_hwnd;
        tm_task_page_remove(page, hwnd);
        return TM_ENDTASK_CLOSED;
    }
    if (page->end_task.phase == TM_ENDTASK_WM_CLOSE) {
        page->end_task.elapsed_ms += delta_ms;
        if (page->end_task.elapsed_ms >= TM_ENDTASK_TIMEOUT_MS) {
            page->end_task.phase = TM_ENDTASK_WAIT_FORCE;
            return TM_ENDTASK_NEEDS_FORCE;
        }
        return TM_ENDTASK_SENT_WM_CLOSE;
    }
    if (page->end_task.phase == TM_ENDTASK_WAIT_FORCE && user_confirmed_force) {
        uint32_t hwnd = page->end_task.target_hwnd;
        tm_task_page_remove(page, hwnd);
        return TM_ENDTASK_FORCED;
    }
    return TM_ENDTASK_NEEDS_FORCE;
}

/* ------------------------------------------------------------------------- */
/* CSysTray CPU meter implementation                                         */
/* ------------------------------------------------------------------------- */

uint8_t tm_systray_calc_icon_index(uint8_t cpu_pct) {
    if (cpu_pct == 0u) {
        return 0u;
    }
    uint32_t clamped = (cpu_pct > 100u) ? 100u : (uint32_t)cpu_pct;
    uint32_t idx = (clamped * (TM_TRAY_ICON_LEVELS - 1u) + 99u) / 100u;
    if (idx >= TM_TRAY_ICON_LEVELS) {
        idx = TM_TRAY_ICON_LEVELS - 1u;
    }
    return (uint8_t)idx;
}

void tm_systray_render_icon(CSysTray *tray) {
    /*
     * 16x16 NT 5.1 tray CPU meter:
     * - Outer 1px border (x=0,15 or y=0,15): black
     * - Inner 1px padding (x=1,14 or y=1,14): black
     * - Inner 12x12 meter region (x=2..13, y=2..13):
     *   12 rows from bottom (y=13) to top (y=2).
     *   Active rows = lit_total (0..12), kernel rows = lit_kernel (0..lit_total).
     */
    for (uint32_t y = 0u; y < TM_TRAY_ICON_SIZE; y++) {
        for (uint32_t x = 0u; x < TM_TRAY_ICON_SIZE; x++) {
            tray->icon_pixels[y * TM_TRAY_ICON_SIZE + x] = TM_COLOR_BLACK;
        }
    }

    uint32_t lit_total = 0u;
    if (tray->last_cpu_pct > 0u) {
        uint32_t clamped = (tray->last_cpu_pct > 100u) ? 100u : (uint32_t)tray->last_cpu_pct;
        lit_total = (clamped * 12u + 99u) / 100u;
        if (lit_total > 12u) {
            lit_total = 12u;
        }
    }

    uint32_t lit_kernel = 0u;
    if (tray->show_kernel_times && tray->last_kernel_pct > 0u) {
        uint32_t clamped_k = (tray->last_kernel_pct > tray->last_cpu_pct)
            ? (uint32_t)tray->last_cpu_pct
            : (uint32_t)tray->last_kernel_pct;
        lit_kernel = (clamped_k * 12u + 99u) / 100u;
        if (lit_kernel > lit_total) {
            lit_kernel = lit_total;
        }
    }

    for (uint32_t row = 0u; row < 12u; row++) {
        /* row 0 is bottom (y=13), row 11 is top (y=2) */
        uint32_t y = 13u - row;
        uint32_t color = TM_COLOR_DARK_GREEN;
        if (row < lit_kernel) {
            color = TM_COLOR_BRIGHT_RED;
        } else if (row < lit_total) {
            color = TM_COLOR_BRIGHT_GREEN;
        }
        for (uint32_t x = 2u; x <= 13u; x++) {
            /* NT 5.1 tray icon splits the bar into two 5px columns with a 2px black divider */
            if (x == 7u || x == 8u) {
                tray->icon_pixels[y * TM_TRAY_ICON_SIZE + x] = TM_COLOR_BLACK;
            } else {
                tray->icon_pixels[y * TM_TRAY_ICON_SIZE + x] = color;
            }
        }
    }
}

void tm_systray_init(CSysTray *tray) {
    memset(tray, 0, sizeof(*tray));
    tray->icon_installed = true;
    tray->last_action = TM_TRAY_NIM_ADD;
    snprintf(tray->tooltip, sizeof(tray->tooltip), "CPU Usage: 0%%");
    tm_systray_render_icon(tray);
}

void tm_systray_update(CSysTray *tray, uint8_t cpu_pct, uint8_t kernel_pct, bool show_kernel_times) {
    if (cpu_pct > 100u) {
        cpu_pct = 100u;
    }
    if (kernel_pct > cpu_pct) {
        kernel_pct = cpu_pct;
    }
    tray->last_cpu_pct = cpu_pct;
    tray->last_kernel_pct = kernel_pct;
    tray->show_kernel_times = show_kernel_times;
    tray->icon_index = tm_systray_calc_icon_index(cpu_pct);
    tray->last_action = tray->icon_installed ? TM_TRAY_NIM_MODIFY : TM_TRAY_NIM_ADD;
    tray->icon_installed = true;
    tray->update_count++;
    snprintf(tray->tooltip, sizeof(tray->tooltip), "CPU Usage: %u%%", (unsigned)cpu_pct);
    tm_systray_render_icon(tray);
}

void tm_systray_remove(CSysTray *tray) {
    tray->icon_installed = false;
    tray->last_action = TM_TRAY_NIM_DELETE;
}

/* ------------------------------------------------------------------------- */
/* Top-level TaskMgrApp state machine & WndProc dispatch                     */
/* ------------------------------------------------------------------------- */

uint32_t tm_update_speed_to_ms(TmUpdateSpeed speed) {
    switch (speed) {
        case TM_SPEED_HIGH:   return TM_UPDATE_HIGH_MS;
        case TM_SPEED_NORMAL: return TM_UPDATE_NORMAL_MS;
        case TM_SPEED_LOW:    return TM_UPDATE_LOW_MS;
        case TM_SPEED_PAUSED: return TM_UPDATE_PAUSED_MS;
        default:              return TM_UPDATE_NORMAL_MS;
    }
}

void tm_app_init(TaskMgrApp *app, uint32_t cpu_count, uint32_t current_session_id) {
    memset(app, 0, sizeof(*app));
    app->active_tab = TM_TAB_APPLICATIONS;
    app->update_speed = TM_SPEED_NORMAL;
    app->always_on_top = false;
    app->minimize_on_use = true;
    app->hide_when_minimized = false;
    app->tiny_footprint = false;
    app->is_minimized = false;
    app->is_hidden = false;
    app->is_running = true;
    app->timer_interval_ms = tm_update_speed_to_ms(app->update_speed);
    tm_proc_page_init(&app->proc_page, current_session_id, cpu_count);
    tm_perf_page_init(&app->perf_page, cpu_count);
    tm_task_page_init(&app->task_page);
    tm_systray_init(&app->sys_tray);
}

void tm_app_format_status_bar(
    const TaskMgrApp *app,
    char *out_procs,
    size_t out_procs_cap,
    char *out_cpu,
    size_t out_cpu_cap,
    char *out_commit,
    size_t out_commit_cap
) {
    snprintf(out_procs, out_procs_cap, "Processes: %u", (unsigned)app->proc_page.proc_count);
    snprintf(out_cpu, out_cpu_cap, "CPU Usage: %u%%", (unsigned)app->perf_page.current_cpu_pct);
    snprintf(
        out_commit,
        out_commit_cap,
        "Commit Charge: %lluK / %lluK",
        (unsigned long long)app->perf_page.mem.commit_total_kb,
        (unsigned long long)app->perf_page.mem.commit_limit_kb
    );
}

int32_t tm_app_wndproc(TaskMgrApp *app, uint32_t msg, uint32_t wparam, uint32_t lparam) {
    switch (msg) {
        case TM_WM_CLOSE:
            app->is_running = false;
            tm_systray_remove(&app->sys_tray);
            return 0;

        case TM_WM_SIZE:
            /* SIZE_MINIMIZED == 1 */
            if (wparam == 1u) {
                app->is_minimized = true;
                if (app->hide_when_minimized) {
                    app->is_hidden = true;
                }
            } else {
                app->is_minimized = false;
                app->is_hidden = false;
            }
            return 0;

        case TM_WM_TIMER:
            if (wparam == TM_TIMER_UPDATE && app->update_speed != TM_SPEED_PAUSED) {
                app->refresh_count++;
                tm_systray_update(
                    &app->sys_tray,
                    app->perf_page.current_cpu_pct,
                    app->perf_page.current_kernel_pct,
                    app->perf_page.show_kernel_times
                );
            }
            return 0;

        case TM_WM_TRAYICON:
            if (lparam == TM_WM_LBUTTONDBLCLK) {
                app->is_minimized = false;
                app->is_hidden = false;
            } else if (lparam == TM_WM_RBUTTONUP) {
                app->tray_menu_requested = true;
            }
            return 0;

        case TM_WM_NOTIFY:
            if (wparam == IDC_TABS && lparam < (uint32_t)TM_TAB_COUNT) {
                app->active_tab = (TmTab)lparam;
                return 0;
            }
            if (wparam == IDC_PROCLIST && lparam < (uint32_t)COL_MAX) {
                tm_proc_page_click_column(&app->proc_page, (TmProcColumn)lparam);
                return 0;
            }
            if ((wparam == IDC_CPUHIST_0 || wparam == IDC_MEMHIST) && lparam == TM_NM_DBLCLK) {
                app->tiny_footprint = !app->tiny_footprint;
                return 0;
            }
            return 0;

        case TM_WM_COMMAND: {
            uint32_t cmd = wparam & 0xFFFFu;
            switch (cmd) {
                case IDM_EXIT:
                    app->is_running = false;
                    tm_systray_remove(&app->sys_tray);
                    return 0;
                case IDM_ALWAYSONTOP:
                    app->always_on_top = !app->always_on_top;
                    return 0;
                case IDM_MINIMIZEONUSE:
                    app->minimize_on_use = !app->minimize_on_use;
                    return 0;
                case IDM_HIDEWHENMIN:
                    app->hide_when_minimized = !app->hide_when_minimized;
                    return 0;
                case IDM_SHOW16BIT:
                    app->proc_page.show_16bit = !app->proc_page.show_16bit;
                    return 0;
                case IDC_SHOWALL:
                    app->proc_page.show_all_users = !app->proc_page.show_all_users;
                    return 0;
                case IDM_HIGH:
                    app->update_speed = TM_SPEED_HIGH;
                    app->timer_interval_ms = tm_update_speed_to_ms(TM_SPEED_HIGH);
                    return 0;
                case IDM_NORMAL:
                    app->update_speed = TM_SPEED_NORMAL;
                    app->timer_interval_ms = tm_update_speed_to_ms(TM_SPEED_NORMAL);
                    return 0;
                case IDM_LOW:
                    app->update_speed = TM_SPEED_LOW;
                    app->timer_interval_ms = tm_update_speed_to_ms(TM_SPEED_LOW);
                    return 0;
                case IDM_PAUSED:
                    app->update_speed = TM_SPEED_PAUSED;
                    app->timer_interval_ms = tm_update_speed_to_ms(TM_SPEED_PAUSED);
                    return 0;
                case IDM_REFRESH:
                    app->refresh_count++;
                    tm_systray_update(
                        &app->sys_tray,
                        app->perf_page.current_cpu_pct,
                        app->perf_page.current_kernel_pct,
                        app->perf_page.show_kernel_times
                    );
                    return 0;
                case IDM_KERNELTIMES:
                    app->perf_page.show_kernel_times = !app->perf_page.show_kernel_times;
                    tm_systray_update(
                        &app->sys_tray,
                        app->perf_page.current_cpu_pct,
                        app->perf_page.current_kernel_pct,
                        app->perf_page.show_kernel_times
                    );
                    return 0;
                case IDM_ALLCPUS:
                    app->perf_page.cpu_graph_mode = TM_CPU_GRAPH_ALL_ONE;
                    return 0;
                case IDM_MULTIGRAPH:
                    app->perf_page.cpu_graph_mode = TM_CPU_GRAPH_ONE_PER_CPU;
                    return 0;
                case IDM_LARGEICONS:
                    app->task_page.view_mode = TM_TASK_VIEW_LARGE_ICONS;
                    return 0;
                case IDM_SMALLICONS:
                    app->task_page.view_mode = TM_TASK_VIEW_SMALL_ICONS;
                    return 0;
                case IDM_DETAILS:
                    app->task_page.view_mode = TM_TASK_VIEW_DETAILS;
                    return 0;
                case IDM_NEXTTAB:
                    app->active_tab = (TmTab)(((uint32_t)app->active_tab + 1u) % (uint32_t)TM_TAB_COUNT);
                    return 0;
                case IDM_PREVTAB:
                    app->active_tab = (TmTab)(((uint32_t)app->active_tab + (uint32_t)TM_TAB_COUNT - 1u) % (uint32_t)TM_TAB_COUNT);
                    return 0;
                case IDM_RESTORETASKMAN:
                    app->is_minimized = false;
                    app->is_hidden = false;
                    app->tray_menu_requested = false;
                    return 0;
                case IDM_HIDE:
                    app->is_minimized = true;
                    if (app->hide_when_minimized) {
                        app->is_hidden = true;
                    }
                    return 0;
                case IDC_SWITCHTO:
                case IDM_TASK_SWITCHTO:
                    if (tm_task_page_switch_to(&app->task_page, lparam)) {
                        if (app->minimize_on_use) {
                            app->is_minimized = true;
                            if (app->hide_when_minimized) {
                                app->is_hidden = true;
                            }
                        }
                    }
                    return 0;
                case IDC_BRINGTOFRONT:
                case IDM_TASK_BRINGTOFRONT:
                    (void)tm_task_page_switch_to(&app->task_page, lparam);
                    return 0;
                case IDC_TERMINATE:
                case IDM_TASK_ENDTASK:
                    (void)tm_task_page_begin_end_task(&app->task_page, lparam);
                    return 0;
                case IDM_TASK_FINDPROCESS:
                    for (uint32_t i = 0u; i < app->task_page.task_count; i++) {
                        if (app->task_page.tasks[i].hwnd == lparam) {
                            app->proc_page.selected_pid = app->task_page.tasks[i].pid;
                            app->active_tab = TM_TAB_PROCESSES;
                            break;
                        }
                    }
                    return 0;
                case IDM_TASK_CASCADE:
                    app->task_page.last_arrange = TM_ARRANGE_CASCADE;
                    return 0;
                case IDM_TASK_TILEHORZ:
                    app->task_page.last_arrange = TM_ARRANGE_TILE_HORZ;
                    return 0;
                case IDM_TASK_TILEVERT:
                    app->task_page.last_arrange = TM_ARRANGE_TILE_VERT;
                    return 0;
                case IDM_TASK_MINIMIZE:
                    app->task_page.last_arrange = TM_ARRANGE_MINIMIZE;
                    for (uint32_t i = 0u; i < app->task_page.task_count; i++) {
                        if (app->task_page.tasks[i].selected) {
                            app->task_page.tasks[i].is_minimized = true;
                            app->task_page.tasks[i].is_maximized = false;
                        }
                    }
                    return 0;
                case IDM_TASK_MAXIMIZE:
                    app->task_page.last_arrange = TM_ARRANGE_MAXIMIZE;
                    for (uint32_t i = 0u; i < app->task_page.task_count; i++) {
                        if (app->task_page.tasks[i].selected) {
                            app->task_page.tasks[i].is_minimized = false;
                            app->task_page.tasks[i].is_maximized = true;
                        }
                    }
                    return 0;
                case IDC_ENDPROCESS:
                case IDM_PROC_TERMINATE:
                    (void)tm_proc_page_terminate(&app->proc_page, app->proc_page.selected_pid);
                    return 0;
                case IDM_PROC_TERMINATETREE:
                    (void)tm_proc_page_terminate_tree(&app->proc_page, app->proc_page.selected_pid);
                    return 0;
                case IDM_PROC_REALTIME:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_REALTIME);
                    return 0;
                case IDM_PROC_HIGH:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_HIGH);
                    return 0;
                case IDM_PROC_ABOVENORMAL:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_ABOVE_NORMAL);
                    return 0;
                case IDM_PROC_NORMAL:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_NORMAL);
                    return 0;
                case IDM_PROC_BELOWNORMAL:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_BELOW_NORMAL);
                    return 0;
                case IDM_PROC_LOW:
                    (void)tm_proc_page_set_priority(&app->proc_page, app->proc_page.selected_pid, TM_PRIORITY_IDLE);
                    return 0;
                default:
                    return 0;
            }
        }

        default:
            return 0;
    }
}

void tm_proc_info_init_name(TmProcInfo *info, const char *image_name, const char *user_name) {
    tm_copy_str(info->image_name, sizeof(info->image_name), image_name);
    tm_copy_str(info->user_name, sizeof(info->user_name), user_name);
}

void tm_task_info_init_title(TmTaskInfo *info, const char *title) {
    tm_copy_str(info->title, sizeof(info->title), title);
}
