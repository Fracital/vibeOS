/*
 * NT 5.1 (Windows XP) Task Manager (taskmgr.exe) core logic port to standalone wasm32.
 *
 * Source references (verbatim NT 5.1 tree):
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/taskmgr.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/precomp.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/main.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/procpage.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/perfpage.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/netpage.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/applets/taskmgr/ptrarray.cpp
 *
 * Freestanding C module with no UI stubs and no external host imports.
 */

#include <stdint.h>
#include <stddef.h>

#define TM_EXPORT __attribute__((visibility("default")))

/* Page indices from taskmgr.h */
#define TASK_PAGE 0
#define PROC_PAGE 1
#define PERF_PAGE 2
#define NET_PAGE  3
#define USER_PAGE 4
#define NUM_PAGES 5

/* History and array limits from precomp.h / pages.h */
#define MAX_PROCESSOR   32
#define HIST_SIZE       2000
#define MAX_COLUMN      24
#define NUM_COLUMN      (MAX_COLUMN + 1)
#define NUM_NETCOLUMN   26
#define MAX_ADAPTERS    32

/* netpage.cpp constants */
#define INVALID_VALUE   0xFFFFFFFFu
#define PERCENT_SHIFT   10000000ULL

/* Win32 priority class constants */
#define NORMAL_PRIORITY_CLASS         0x00000020u
#define IDLE_PRIORITY_CLASS           0x00000040u
#define HIGH_PRIORITY_CLASS           0x00000080u
#define REALTIME_PRIORITY_CLASS       0x00000100u
#define BELOW_NORMAL_PRIORITY_CLASS   0x00004000u
#define ABOVE_NORMAL_PRIORITY_CLASS   0x00008000u

/* Process page column IDs from taskmgr.h */
typedef enum TM_COLUMNID {
    COL_IMAGENAME      = 0,
    COL_PID            = 1,
    COL_USERNAME       = 2,
    COL_SESSIONID      = 3,
    COL_CPU            = 4,
    COL_CPUTIME        = 5,
    COL_MEMUSAGE       = 6,
    COL_MEMPEAK        = 7,
    COL_MEMUSAGEDIFF   = 8,
    COL_PAGEFAULTS     = 9,
    COL_PAGEFAULTSDIFF = 10,
    COL_COMMITCHARGE   = 11,
    COL_PAGEDPOOL      = 12,
    COL_NONPAGEDPOOL   = 13,
    COL_BASEPRIORITY   = 14,
    COL_HANDLECOUNT    = 15,
    COL_THREADCOUNT    = 16,
    COL_USEROBJECTS    = 17,
    COL_GDIOBJECTS     = 18,
    COL_READOPERCOUNT  = 19,
    COL_WRITEOPERCOUNT = 20,
    COL_OTHEROPERCOUNT = 21,
    COL_READXFERCOUNT  = 22,
    COL_WRITEXFERCOUNT = 23,
    COL_OTHERXFERCOUNT = 24
} TM_COLUMNID;

/* Network page column IDs from taskmgr.h */
typedef enum TM_NETCOLUMNID {
    COL_ADAPTERNAME              = 0,
    COL_ADAPTERDESC              = 1,
    COL_NETWORKUTIL              = 2,
    COL_LINKSPEED                = 3,
    COL_STATE                    = 4,
    COL_BYTESSENTTHRU            = 5,
    COL_BYTESRECTHRU             = 6,
    COL_BYTESTOTALTHRU           = 7,
    COL_BYTESSENT                = 8,
    COL_BYTESREC                 = 9,
    COL_BYTESTOTAL               = 10,
    COL_BYTESSENTPERINTER        = 11,
    COL_BYTESRECPERINTER         = 12,
    COL_BYTESTOTALPERINTER       = 13,
    COL_UNICASTSSSENT            = 14,
    COL_UNICASTSREC              = 15,
    COL_UNICASTSTOTAL            = 16,
    COL_UNICASTSSENTPERINTER     = 17,
    COL_UNICASTSRECPERINTER      = 18,
    COL_UNICASTSTOTALPERINTER    = 19,
    COL_NONUNICASTSSSENT         = 20,
    COL_NONUNICASTSREC           = 21,
    COL_NONUNICASTSTOTAL         = 22,
    COL_NONUNICASTSSENTPERINTER  = 23,
    COL_NONUNICASTSRECPERINTER   = 24,
    COL_NONUNICASTSTOTALPERINTER = 25
} TM_NETCOLUMNID;

typedef enum TM_VIEWMODE {
    VM_LARGEICON = 0,
    VM_SMALLICON = 1,
    VM_DETAILS   = 2,
    VM_INVALID   = 3
} TM_VIEWMODE;

typedef enum TM_CPUHISTMODE {
    CM_SUM   = 0,
    CM_PANES = 1
} TM_CPUHISTMODE;

typedef enum TM_UPDATESPEED {
    US_HIGH   = 0,
    US_NORMAL = 1,
    US_LOW    = 2,
    US_PAUSED = 3
} TM_UPDATESPEED;

typedef enum TM_ADAPTER_HISTORY {
    BYTES_SENT_UTIL     = 0,
    BYTES_RECEIVED_UTIL = 1
} TM_ADAPTER_HISTORY;

/* Minimal freestanding memory helpers */
static void tm_zero(void *dst, size_t len) {
    uint8_t *p = (uint8_t *)dst;
    while (len--) {
        *p++ = 0;
    }
}

static void tm_fill(void *dst, uint8_t val, size_t len) {
    uint8_t *p = (uint8_t *)dst;
    while (len--) {
        *p++ = val;
    }
}

static void tm_move(void *dst, const void *src, size_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    if (d == s || len == 0) {
        return;
    }
    if (d < s) {
        while (len--) {
            *d++ = *s++;
        }
    } else {
        d += len;
        s += len;
        while (len--) {
            *--d = *--s;
        }
    }
}

static int32_t tm_ascii_lower(int32_t c) {
    if (c >= 'A' && c <= 'Z') {
        return c + ('a' - 'A');
    }
    return c;
}

static int32_t tm_stricmp(const char *a, const char *b) {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    while (*a && *b) {
        int32_t ca = tm_ascii_lower((uint8_t)*a);
        int32_t cb = tm_ascii_lower((uint8_t)*b);
        if (ca != cb) {
            return ca < cb ? -1 : 1;
        }
        a++;
        b++;
    }
    if (*a == *b) return 0;
    return *a ? 1 : -1;
}

/* Data structures matching NT 5.1 taskmgr */

typedef struct TM_RECT {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} TM_RECT;

typedef struct TM_OPTIONS {
    uint32_t cb_size;
    uint32_t timer_interval;
    int32_t  view_mode;
    int32_t  hist_mode;
    int32_t  update_speed;
    TM_RECT  rc_window;
    int32_t  current_page;

    int32_t  active_net_col[NUM_NETCOLUMN + 1];
    int16_t  net_col_widths[NUM_NETCOLUMN + 1];
    int32_t  net_col_positions[NUM_NETCOLUMN + 1];
    int32_t  auto_size;
    int32_t  graph_bytes_sent;
    int32_t  graph_bytes_received;
    int32_t  graph_bytes_total;
    int32_t  net_show_all;
    int32_t  show_scale;
    int32_t  tab_always_active;

    int32_t  active_proc_col[NUM_COLUMN + 1];
    int32_t  col_widths[NUM_COLUMN + 1];
    int32_t  col_positions[NUM_COLUMN + 1];

    uint32_t flags;
    int32_t  show_all_process;
} TM_OPTIONS;

#define TM_OPT_MINIMIZE_ON_USE  (1u << 0)
#define TM_OPT_CONFIRMATIONS    (1u << 1)
#define TM_OPT_ALWAYS_ON_TOP    (1u << 2)
#define TM_OPT_KERNEL_TIMES     (1u << 3)
#define TM_OPT_NO_TITLE         (1u << 4)
#define TM_OPT_HIDE_WHEN_MIN    (1u << 5)
#define TM_OPT_SHOW_16BIT       (1u << 6)
#define TM_OPT_SHOW_DOMAIN      (1u << 7)

typedef struct TM_PROC_INFO {
    uint64_t cpu_time;
    uint64_t mem_usage;
    int64_t  mem_diff;
    uint64_t mem_peak;
    uint64_t page_faults;
    int64_t  page_faults_diff;
    uint64_t commit_charge;
    uint64_t paged_pool;
    uint64_t nonpaged_pool;
    uint64_t io_read_oper;
    uint64_t io_write_oper;
    uint64_t io_other_oper;
    uint64_t io_read_xfer;
    uint64_t io_write_xfer;
    uint64_t io_other_xfer;
    uint32_t pid;
    uint32_t session_id;
    uint32_t pri_class;
    uint32_t handle_count;
    uint32_t thread_count;
    uint32_t user_objects;
    uint32_t gdi_objects;
    uint8_t  cpu;
    uint8_t  display_cpu;
    uint8_t  dirty_cpu;
    uint8_t  is_wow_task;
    const char *image_name;
    const char *user_name;
    const struct TM_PROC_INFO *wow_parent;
} TM_PROC_INFO;

typedef struct TM_IFROW {
    uint32_t speed;
    uint32_t in_octets;
    uint32_t out_octets;
    uint32_t in_ucast_pkts;
    uint32_t out_ucast_pkts;
    uint32_t in_nucast_pkts;
    uint32_t out_nucast_pkts;
} TM_IFROW;

typedef struct TM_ADAPTER_INFO {
    TM_IFROW start_stats;
    TM_IFROW stats[2];
    uint32_t history[2][HIST_SIZE];
    uint64_t link_speed;
    uint64_t tick_count_diff;
    uint32_t scale;
} TM_ADAPTER_INFO;

typedef struct TM_PTR_ARRAY {
    void   **data;
    int32_t  size;
    int32_t  max_size;
    int32_t  grow_by;
} TM_PTR_ARRAY;

/* -------------------------------------------------------------------------
 * procpage.cpp ports
 * ------------------------------------------------------------------------- */

/* Compare64 from procpage.cpp:697 */
TM_EXPORT int32_t tm_compare64(uint64_t first, uint64_t second) {
    if (first < second) return -1;
    if (first > second) return 1;
    return 0;
}

/* GetPriRanking from procpage.cpp:508 */
TM_EXPORT uint32_t tm_get_pri_ranking(uint32_t dw_class) {
    switch (dw_class) {
        case REALTIME_PRIORITY_CLASS:     return 5;
        case HIGH_PRIORITY_CLASS:         return 4;
        case ABOVE_NORMAL_PRIORITY_CLASS: return 3;
        case NORMAL_PRIORITY_CLASS:       return 2;
        case BELOW_NORMAL_PRIORITY_CLASS: return 1;
        default:                          return 0;
    }
}

/* CPU percentage formula from CProcInfo::SetCPU (procpage.cpp:956) */
TM_EXPORT uint32_t tm_proc_calc_cpu(int64_t cpu_time_delta, int64_t total_time) {
    int64_t denom = total_time / 1000;
    if (denom == 0) {
        denom = 1;
    }
    int32_t cpu = (int32_t)((uint8_t)(((cpu_time_delta / denom) + 5) / 10));
    if (cpu > 99) {
        cpu = 99;
    }
    return (uint32_t)cpu;
}

/* CProcInfo::SetCPU from procpage.cpp:956 */
TM_EXPORT void tm_proc_set_cpu(TM_PROC_INFO *proc,
                               int64_t cpu_time_delta,
                               int64_t total_time,
                               int32_t display_only) {
    if (!proc) return;
    uint32_t cpu = tm_proc_calc_cpu(cpu_time_delta, total_time);
    if (proc->display_cpu != (uint8_t)cpu) {
        proc->dirty_cpu = 1;
        proc->display_cpu = (uint8_t)cpu;
        if (!display_only) {
            proc->cpu = (uint8_t)cpu;
        }
    }
}

/* CProcInfo::Compare from procpage.cpp:741 */
TM_EXPORT int32_t tm_proc_compare(const TM_PROC_INFO *self,
                                  const TM_PROC_INFO *other,
                                  int32_t sort_col,
                                  int32_t sort_dir) {
    if (!self || !other || self == other) {
        return 0;
    }

    const TM_PROC_INFO *my_this = (self->is_wow_task && self->wow_parent) ? self->wow_parent : self;
    const TM_PROC_INFO *my_other = (other->is_wow_task && other->wow_parent) ? other->wow_parent : other;
    int32_t ret = 0;

    if (my_this == my_other) {
        if (self->is_wow_task) {
            if (other->is_wow_task) {
                ret = tm_stricmp(self->image_name, other->image_name);
            } else {
                ret = 1;
            }
        } else {
            ret = -1;
        }
    }

    if (ret == 0) {
        switch (sort_col) {
            case COL_CPU:
                ret = tm_compare64(my_this->cpu, my_other->cpu);
                break;
            case COL_CPUTIME:
                ret = tm_compare64(my_this->cpu_time, my_other->cpu_time);
                break;
            case COL_MEMUSAGE:
                ret = tm_compare64(my_this->mem_usage, my_other->mem_usage);
                break;
            case COL_MEMUSAGEDIFF:
                ret = tm_compare64((uint64_t)my_this->mem_diff, (uint64_t)my_other->mem_diff);
                break;
            case COL_MEMPEAK:
                ret = tm_compare64(my_this->mem_peak, my_other->mem_peak);
                break;
            case COL_PAGEFAULTS:
                ret = tm_compare64(my_this->page_faults, my_other->page_faults);
                break;
            case COL_PAGEFAULTSDIFF:
                ret = tm_compare64((uint64_t)my_this->page_faults_diff, (uint64_t)my_other->page_faults_diff);
                break;
            case COL_COMMITCHARGE:
                ret = tm_compare64(my_this->commit_charge, my_other->commit_charge);
                break;
            case COL_PAGEDPOOL:
                ret = tm_compare64(my_this->paged_pool, my_other->paged_pool);
                break;
            case COL_NONPAGEDPOOL:
                ret = tm_compare64(my_this->nonpaged_pool, my_other->nonpaged_pool);
                break;
            case COL_BASEPRIORITY:
                ret = tm_compare64(tm_get_pri_ranking(my_this->pri_class),
                                   tm_get_pri_ranking(my_other->pri_class));
                break;
            case COL_HANDLECOUNT:
                ret = tm_compare64(my_this->handle_count, my_other->handle_count);
                break;
            case COL_THREADCOUNT:
                ret = tm_compare64(my_this->thread_count, my_other->thread_count);
                break;
            case COL_PID:
                ret = tm_compare64(my_this->pid, my_other->pid);
                break;
            case COL_SESSIONID:
                ret = tm_compare64(my_this->session_id, my_other->session_id);
                break;
            case COL_USERNAME:
                ret = tm_stricmp(my_this->user_name, my_other->user_name);
                break;
            case COL_IMAGENAME:
                ret = tm_stricmp(my_this->image_name, my_other->image_name);
                break;
            case COL_USEROBJECTS:
                ret = tm_compare64(my_this->user_objects, my_other->user_objects);
                break;
            case COL_GDIOBJECTS:
                ret = tm_compare64(my_this->gdi_objects, my_other->gdi_objects);
                break;
            case COL_READOPERCOUNT:
                ret = tm_compare64(my_this->io_read_oper, my_other->io_read_oper);
                break;
            case COL_WRITEOPERCOUNT:
                ret = tm_compare64(my_this->io_write_oper, my_other->io_write_oper);
                break;
            case COL_OTHEROPERCOUNT:
                ret = tm_compare64(my_this->io_other_oper, my_other->io_other_oper);
                break;
            case COL_READXFERCOUNT:
                ret = tm_compare64(my_this->io_read_xfer, my_other->io_read_xfer);
                break;
            case COL_WRITEXFERCOUNT:
                ret = tm_compare64(my_this->io_write_xfer, my_other->io_write_xfer);
                break;
            case COL_OTHERXFERCOUNT:
                ret = tm_compare64(my_this->io_other_xfer, my_other->io_other_xfer);
                break;
            default:
                ret = 0;
                break;
        }
        ret *= sort_dir;
    }

    if (ret == 0) {
        ret = tm_compare64(my_this->pid, my_other->pid) * sort_dir;
    }

    return ret;
}

/* -------------------------------------------------------------------------
 * perfpage.cpp ports
 * ------------------------------------------------------------------------- */

static int64_t  g_prev_idle[MAX_PROCESSOR];
static int64_t  g_prev_total[MAX_PROCESSOR];
static int64_t  g_prev_kernel[MAX_PROCESSOR];
static uint8_t  g_cpu_history[MAX_PROCESSOR][HIST_SIZE];
static uint8_t  g_kernel_history[MAX_PROCESSOR][HIST_SIZE];
static uint8_t  g_mem_history[HIST_SIZE];
static uint32_t g_page_size;
static uint32_t g_num_processors;
static uint8_t  g_cpu_usage;
static uint8_t  g_kernel_usage;
static uint64_t g_mem_usage_kb;
static uint64_t g_mem_max_kb;

/* InitPerfInfo state initialization from perfpage.cpp:1532 */
TM_EXPORT uint32_t tm_perf_init(uint32_t num_processors,
                                uint32_t page_size,
                                uint64_t commit_limit) {
    if (num_processors == 0 || num_processors > MAX_PROCESSOR) {
        return 0;
    }
    g_page_size = page_size;
    g_num_processors = num_processors;
    g_cpu_usage = 0;
    g_kernel_usage = 0;
    g_mem_usage_kb = 0;
    g_mem_max_kb = commit_limit * (uint64_t)(page_size / 1024u);

    for (uint32_t i = 0; i < num_processors; i++) {
        g_prev_idle[i] = 0;
        g_prev_total[i] = 0;
        g_prev_kernel[i] = 0;
        tm_zero(g_cpu_history[i], HIST_SIZE);
        tm_zero(g_kernel_history[i], HIST_SIZE);
    }
    tm_zero(g_mem_history, HIST_SIZE);
    return g_num_processors;
}

/* Baseline capture from InitPerfInfo (perfpage.cpp:1597) */
TM_EXPORT int32_t tm_perf_set_baseline(uint32_t cpu_idx,
                                       int64_t idle,
                                       int64_t kernel,
                                       int64_t user) {
    if (cpu_idx >= g_num_processors) {
        return -1;
    }
    g_prev_idle[cpu_idx] = idle;
    g_prev_total[cpu_idx] = user + kernel;
    g_prev_kernel[cpu_idx] = kernel + idle;
    return 0;
}

/* Per-CPU delta and history update from CalcCpuTime (perfpage.cpp:1726) */
TM_EXPORT uint32_t tm_perf_calc_cpu_sample(uint32_t cpu_idx,
                                           int64_t idle,
                                           int64_t kernel,
                                           int64_t user) {
    if (cpu_idx >= g_num_processors) {
        return 0;
    }
    int64_t cpu_kernel = kernel - idle;
    int64_t cpu_total = kernel + user;

    int64_t delta_idle = idle - g_prev_idle[cpu_idx];
    int64_t delta_kernel = cpu_kernel - g_prev_kernel[cpu_idx];
    int64_t delta_total = cpu_total - g_prev_total[cpu_idx];

    uint8_t this_cpu = 0;
    uint8_t this_kernel = 0;
    if (delta_total != 0) {
        this_cpu = (uint8_t)(100 - ((delta_idle * 100) / delta_total));
        this_kernel = (uint8_t)((delta_kernel * 100) / delta_total);
    }

    tm_move(&g_cpu_history[cpu_idx][1], &g_cpu_history[cpu_idx][0], HIST_SIZE - 1);
    g_cpu_history[cpu_idx][0] = this_cpu;

    tm_move(&g_kernel_history[cpu_idx][1], &g_kernel_history[cpu_idx][0], HIST_SIZE - 1);
    g_kernel_history[cpu_idx][0] = this_kernel;

    g_prev_total[cpu_idx] = cpu_total;
    g_prev_idle[cpu_idx] = idle;
    g_prev_kernel[cpu_idx] = cpu_kernel;

    return ((uint32_t)this_kernel << 8) | (uint32_t)this_cpu;
}

/* System totals and memory history update from CalcCpuTime (perfpage.cpp:1788) */
TM_EXPORT uint32_t tm_perf_calc_totals(int64_t sum_idle,
                                       int64_t sum_kernel,
                                       int64_t sum_total,
                                       uint64_t committed_pages,
                                       int32_t update_history) {
    if (sum_total != 0) {
        g_cpu_usage = (uint8_t)(100 - ((sum_idle * 100) / sum_total));
    } else {
        g_cpu_usage = 0;
    }

    if (update_history) {
        if (sum_total != 0) {
            g_kernel_usage = (uint8_t)((sum_kernel * 100) / sum_total);
        } else {
            g_kernel_usage = 0;
        }
        g_mem_usage_kb = committed_pages * (uint64_t)(g_page_size / 1024u);
        tm_move(&g_mem_history[1], &g_mem_history[0], HIST_SIZE - 1);
        if (g_mem_max_kb != 0) {
            g_mem_history[0] = (uint8_t)((g_mem_usage_kb * 100u) / g_mem_max_kb);
        } else {
            g_mem_history[0] = 0;
        }
    }

    return g_cpu_usage;
}

TM_EXPORT uint32_t tm_perf_get_cpu_usage(void) {
    return g_cpu_usage;
}

TM_EXPORT uint32_t tm_perf_get_kernel_usage(void) {
    return g_kernel_usage;
}

TM_EXPORT uint64_t tm_perf_get_mem_usage_kb(void) {
    return g_mem_usage_kb;
}

TM_EXPORT uint64_t tm_perf_get_mem_max_kb(void) {
    return g_mem_max_kb;
}

TM_EXPORT uint32_t tm_perf_get_cpu_history(uint32_t cpu_idx, uint32_t sample_idx) {
    if (cpu_idx >= g_num_processors || sample_idx >= HIST_SIZE) return 0;
    return g_cpu_history[cpu_idx][sample_idx];
}

TM_EXPORT uint32_t tm_perf_get_kernel_history(uint32_t cpu_idx, uint32_t sample_idx) {
    if (cpu_idx >= g_num_processors || sample_idx >= HIST_SIZE) return 0;
    return g_kernel_history[cpu_idx][sample_idx];
}

TM_EXPORT uint32_t tm_perf_get_mem_history(uint32_t sample_idx) {
    if (sample_idx >= HIST_SIZE) return 0;
    return g_mem_history[sample_idx];
}

/* Scale calculation from CPerfPage::DrawCPUGraph (perfpage.cpp:464) */
TM_EXPORT int32_t tm_perf_graph_scale(int32_t width) {
    int32_t scale = (width - 1) / HIST_SIZE;
    if (scale == 0) {
        scale = 2;
    }
    return scale;
}

/* -------------------------------------------------------------------------
 * main.cpp ports
 * ------------------------------------------------------------------------- */

static const int32_t g_default_cols[] = {
    COL_IMAGENAME, COL_USERNAME, COL_CPU, COL_MEMUSAGE, -1
};
static const int32_t g_ts_cols[] = {
    COL_IMAGENAME, COL_USERNAME, COL_SESSIONID, COL_CPU, COL_MEMUSAGE, -1
};
static const int32_t g_net_default_cols[] = {
    COL_ADAPTERNAME, COL_NETWORKUTIL, COL_LINKSPEED, COL_STATE, -1
};

/* COptions::SetDefaultValues from main.cpp:365 */
TM_EXPORT void tm_options_set_defaults(TM_OPTIONS *opts,
                                       int32_t is_ts_enabled,
                                       int32_t is_single_user_ts,
                                       int32_t is_admin,
                                       int32_t screen_reader,
                                       int32_t min_width,
                                       int32_t min_height) {
    if (!opts) return;
    tm_zero(opts, sizeof(TM_OPTIONS));

    opts->cb_size = (uint32_t)sizeof(TM_OPTIONS);
    opts->timer_interval = screen_reader ? 0u : 1000u;
    opts->view_mode = VM_DETAILS;
    opts->hist_mode = CM_PANES;
    opts->update_speed = US_NORMAL;
    opts->flags = TM_OPT_MINIMIZE_ON_USE | TM_OPT_CONFIRMATIONS |
                  TM_OPT_ALWAYS_ON_TOP | TM_OPT_SHOW_16BIT;
    opts->current_page = -1;
    opts->rc_window.top = 10;
    opts->rc_window.left = 10;
    opts->rc_window.bottom = 10 + min_height;
    opts->rc_window.right = 10 + min_width;
    opts->show_all_process = (is_ts_enabled && !is_single_user_ts && is_admin) ? 1 : 0;

    const int32_t *pcol = (is_ts_enabled && !is_single_user_ts) ? g_ts_cols : g_default_cols;
    for (int32_t i = 0; i < NUM_COLUMN + 1; i++, pcol++) {
        opts->active_proc_col[i] = *pcol;
        if (*pcol == -1) break;
    }

    tm_fill(opts->col_widths, 0xFF, sizeof(opts->col_widths));
    tm_fill(opts->col_positions, 0xFF, sizeof(opts->col_positions));

    const int32_t *pnetcol = g_net_default_cols;
    for (int32_t i = 0; i < NUM_NETCOLUMN + 1; i++, pnetcol++) {
        opts->active_net_col[i] = *pnetcol;
        if (*pnetcol == -1) break;
    }

    tm_fill(opts->net_col_widths, 0xFF, sizeof(opts->net_col_widths));
    tm_fill(opts->net_col_positions, 0xFF, sizeof(opts->net_col_positions));

    opts->auto_size = 1;
    opts->graph_bytes_sent = 0;
    opts->graph_bytes_received = 0;
    opts->graph_bytes_total = 1;
    opts->net_show_all = 0;
    opts->show_scale = 1;
    opts->tab_always_active = 0;
}

/* -------------------------------------------------------------------------
 * netpage.cpp ports
 * ------------------------------------------------------------------------- */

/* InitNetInfo from netpage.cpp:950 */
TM_EXPORT uint32_t tm_net_init_info(void) {
    return 1;
}

/* CAdapter::GetScale from netpage.cpp:1248 */
TM_EXPORT uint32_t tm_net_get_scale(const TM_ADAPTER_INFO *info) {
    return info ? info->scale : 0;
}

/* CAdapter::SetScale from netpage.cpp:1277 */
TM_EXPORT void tm_net_set_scale(TM_ADAPTER_INFO *info, uint32_t scale) {
    if (info) {
        info->scale = scale;
    }
}

/* CAdapter::GetAdapterStat from netpage.cpp:1307 */
TM_EXPORT uint64_t tm_net_get_adapter_stat(const TM_ADAPTER_INFO *info,
                                           int32_t toggle,
                                           int32_t stat_id,
                                           int32_t accumulative) {
    if (!info) return 0;
    int32_t cur = toggle ? 1 : 0;
    int32_t prev = cur ? 0 : 1;
    const TM_IFROW *pifr_start = &info->start_stats;
    const TM_IFROW *pifr_last = &info->stats[prev];
    const TM_IFROW *pifr_curr = &info->stats[cur];
    uint64_t tick_diff = info->tick_count_diff;
    uint64_t ull = 0;

    switch (stat_id) {
        case COL_NETWORKUTIL:
        case COL_BYTESSENTTHRU:
        case COL_BYTESRECTHRU:
        case COL_BYTESTOTALTHRU: {
            uint64_t max_bytes = ((uint64_t)pifr_curr->speed * tick_diff) / (8ULL * 1000ULL);
            if (max_bytes == 0) {
                return 0;
            }
            if (stat_id == COL_BYTESTOTALTHRU || stat_id == COL_NETWORKUTIL) {
                ull = (uint64_t)(pifr_curr->in_octets - pifr_last->in_octets) +
                      (uint64_t)(pifr_curr->out_octets - pifr_last->out_octets);
            } else if (stat_id == COL_BYTESSENTTHRU) {
                ull = (uint64_t)(pifr_curr->out_octets - pifr_last->out_octets);
            } else {
                ull = (uint64_t)(pifr_curr->in_octets - pifr_last->in_octets);
            }
            ull *= 100ULL * PERCENT_SHIFT;
            ull /= max_bytes;
            return ull > 100ULL * PERCENT_SHIFT ? 99ULL * PERCENT_SHIFT : ull;
        }
        case COL_LINKSPEED:
            return pifr_start->speed;
        case COL_BYTESSENT:
            return (uint64_t)(pifr_curr->out_octets - (accumulative ? pifr_start->out_octets : 0u));
        case COL_BYTESREC:
            return (uint64_t)(pifr_curr->in_octets - (accumulative ? pifr_start->in_octets : 0u));
        case COL_BYTESTOTAL:
            return (uint64_t)((pifr_curr->in_octets + pifr_curr->out_octets) -
                              (accumulative ? (pifr_start->in_octets + pifr_start->out_octets) : 0u));
        case COL_BYTESSENTPERINTER:
            return (uint64_t)(pifr_curr->out_octets - pifr_last->out_octets);
        case COL_BYTESRECPERINTER:
            return (uint64_t)(pifr_curr->in_octets - pifr_last->in_octets);
        case COL_BYTESTOTALPERINTER:
            return (uint64_t)((pifr_curr->out_octets + pifr_curr->in_octets) -
                              (pifr_last->out_octets + pifr_last->in_octets));
        case COL_UNICASTSSSENT:
            return (uint64_t)(pifr_curr->in_ucast_pkts - (accumulative ? pifr_start->in_ucast_pkts : 0u));
        case COL_UNICASTSREC:
            return (uint64_t)(pifr_curr->out_ucast_pkts - (accumulative ? pifr_start->out_ucast_pkts : 0u));
        case COL_UNICASTSTOTAL:
            return (uint64_t)((pifr_curr->in_ucast_pkts + pifr_curr->out_ucast_pkts) -
                              (accumulative ? (pifr_start->in_ucast_pkts + pifr_start->out_ucast_pkts) : 0u));
        case COL_UNICASTSSENTPERINTER:
            return (uint64_t)(pifr_curr->out_ucast_pkts - pifr_last->out_ucast_pkts);
        case COL_UNICASTSRECPERINTER:
            return (uint64_t)(pifr_curr->in_ucast_pkts - pifr_last->in_ucast_pkts);
        case COL_UNICASTSTOTALPERINTER:
            return (uint64_t)((pifr_curr->out_ucast_pkts + pifr_curr->in_ucast_pkts) -
                              (pifr_last->out_ucast_pkts + pifr_last->in_ucast_pkts));
        case COL_NONUNICASTSSSENT:
            return (uint64_t)(pifr_curr->in_nucast_pkts - (accumulative ? pifr_start->in_nucast_pkts : 0u));
        case COL_NONUNICASTSREC:
            return (uint64_t)(pifr_curr->out_nucast_pkts - (accumulative ? pifr_start->out_nucast_pkts : 0u));
        case COL_NONUNICASTSTOTAL:
            return (uint64_t)((pifr_curr->in_nucast_pkts + pifr_curr->out_nucast_pkts) -
                              (accumulative ? (pifr_start->in_nucast_pkts + pifr_start->out_nucast_pkts) : 0u));
        case COL_NONUNICASTSSENTPERINTER:
            return (uint64_t)(pifr_curr->out_nucast_pkts - pifr_last->out_nucast_pkts);
        case COL_NONUNICASTSRECPERINTER:
            return (uint64_t)(pifr_curr->in_nucast_pkts - pifr_last->in_nucast_pkts);
        case COL_NONUNICASTSTOTALPERINTER:
            return (uint64_t)((pifr_curr->out_nucast_pkts + pifr_curr->in_nucast_pkts) -
                              (pifr_last->out_nucast_pkts + pifr_last->in_nucast_pkts));
        default:
            return 0;
    }
}

/* CAdapter::AdjustLinkSpeed from netpage.cpp:607 */
TM_EXPORT void tm_net_adjust_link_speed(TM_ADAPTER_INFO *info, int32_t toggle) {
    if (!info || info->tick_count_diff == 0) return;
    int32_t cur = toggle ? 1 : 0;
    int32_t prev = cur ? 0 : 1;

    uint64_t bytes_moved =
        ((uint64_t)info->stats[cur].in_octets + (uint64_t)info->stats[cur].out_octets) -
        ((uint64_t)info->stats[prev].in_octets + (uint64_t)info->stats[prev].out_octets);
    uint64_t bps = (bytes_moved * 8ULL * 1000ULL) / info->tick_count_diff;

    uint64_t new_speed = bps;
    if (info->link_speed > new_speed) new_speed = info->link_speed;
    if (info->stats[cur].speed > new_speed) new_speed = info->stats[cur].speed;
    info->stats[cur].speed = (uint32_t)new_speed;

    if (info->link_speed == 0) {
        info->link_speed = (uint32_t)info->stats[cur].speed;
    } else if (info->link_speed != info->stats[cur].speed && info->stats[cur].speed != 0) {
        uint32_t dw_speed = info->stats[cur].speed;
        for (uint32_t i = 0; i < HIST_SIZE; i++) {
            if (info->history[BYTES_RECEIVED_UTIL][i] != INVALID_VALUE) {
                info->history[BYTES_RECEIVED_UTIL][i] =
                    (uint32_t)(((uint64_t)info->history[BYTES_RECEIVED_UTIL][i] * info->link_speed) / dw_speed);
                info->history[BYTES_SENT_UTIL][i] =
                    (uint32_t)(((uint64_t)info->history[BYTES_SENT_UTIL][i] * info->link_speed) / dw_speed);
            }
        }
        info->link_speed = (uint32_t)dw_speed;
    }
}

/* CAdapter::AdvanceAdapterHistory from netpage.cpp:1191 */
TM_EXPORT int32_t tm_net_advance_history(TM_ADAPTER_INFO *info, int32_t toggle) {
    if (!info) return 0;

    uint32_t *rx = info->history[BYTES_RECEIVED_UTIL];
    tm_move(rx + 1, rx, sizeof(uint32_t) * (HIST_SIZE - 1));
    rx[0] = (uint32_t)tm_net_get_adapter_stat(info, toggle, COL_BYTESRECTHRU, 0);

    uint32_t *tx = info->history[BYTES_SENT_UTIL];
    tm_move(tx + 1, tx, sizeof(uint32_t) * (HIST_SIZE - 1));
    tx[0] = (uint32_t)tm_net_get_adapter_stat(info, toggle, COL_BYTESSENTTHRU, 0);

    return 1;
}

static uint32_t tm_u64_to_dec(uint64_t value, char *buf, uint32_t buf_len) {
    char tmp[32];
    uint32_t n = 0;
    if (buf_len == 0) return 0;
    if (value == 0) {
        if (buf_len > 1) {
            buf[0] = '0';
            buf[1] = '\0';
            return 1;
        }
        buf[0] = '\0';
        return 0;
    }
    while (value > 0 && n < sizeof(tmp)) {
        tmp[n++] = (char)('0' + (value % 10ULL));
        value /= 10ULL;
    }
    uint32_t out = 0;
    while (n > 0 && out + 1 < buf_len) {
        buf[out++] = tmp[--n];
    }
    buf[out] = '\0';
    return out;
}

/* CNetPage::CommaNumber logic from netpage.cpp:793 */
TM_EXPORT uint32_t tm_net_format_comma(uint64_t value, char *out_buf, uint32_t buf_len) {
    char raw[32];
    uint32_t len = tm_u64_to_dec(value, raw, sizeof(raw));
    if (buf_len == 0) return 0;
    uint32_t out = 0;
    for (uint32_t i = 0; i < len && out + 1 < buf_len; i++) {
        if (i > 0 && ((len - i) % 3) == 0) {
            out_buf[out++] = ',';
            if (out + 1 >= buf_len) break;
        }
        out_buf[out++] = raw[i];
    }
    out_buf[out] = '\0';
    return out;
}

/* CNetPage::SimplifyNumber unit selection from netpage.cpp:839 */
TM_EXPORT uint32_t tm_net_simplify_unit(uint64_t value, uint64_t *out_scaled) {
    uint64_t div_val = 1ULL;
    uint32_t unit = 0;
    if (value >= 1000000000ULL) {
        div_val = 1000000000ULL;
        unit = (uint32_t)'G';
    } else if (value >= 1000000ULL) {
        div_val = 1000000ULL;
        unit = (uint32_t)'M';
    } else if (value >= 1000ULL) {
        div_val = 1000ULL;
        unit = (uint32_t)'K';
    }
    if (out_scaled) {
        *out_scaled = value / div_val;
    }
    return unit;
}

/* CNetPage::FloatToString from netpage.cpp:895 */
TM_EXPORT uint32_t tm_net_format_float(uint64_t value,
                                       int32_t display_decimal,
                                       char *out_buf,
                                       uint32_t buf_len) {
    if (!out_buf || buf_len == 0) return 0;
    uint64_t integer_part = value / PERCENT_SHIFT;
    uint32_t pos = tm_u64_to_dec(integer_part, out_buf, buf_len);

    if (integer_part) {
        value -= integer_part * PERCENT_SHIFT;
    }
    if (!integer_part || display_decimal) {
        uint64_t dec = (value * 100ULL) / PERCENT_SHIFT;
        if (dec && pos + 1 < buf_len) {
            char dec_buf[32];
            tm_u64_to_dec(dec, dec_buf, sizeof(dec_buf));
            out_buf[pos++] = '.';
            if (dec < 10ULL && pos + 1 < buf_len) {
                out_buf[pos++] = '0';
            }
            if (dec_buf[0] && dec_buf[1] == '0') {
                dec_buf[1] = '\0';
            }
            for (uint32_t i = 0; dec_buf[i] && pos + 1 < buf_len; i++) {
                out_buf[pos++] = dec_buf[i];
            }
            out_buf[pos] = '\0';
        }
    }
    return pos;
}

/* -------------------------------------------------------------------------
 * ptrarray.cpp ports (CPtrArray backed by static freestanding arena)
 * ------------------------------------------------------------------------- */

#define TM_PTR_ARENA_SLOTS 1024u
static void *g_ptr_arena[TM_PTR_ARENA_SLOTS];
static uint32_t g_ptr_arena_used = 0;

static void **tm_ptr_alloc(uint32_t count) {
    if (count == 0 || count > TM_PTR_ARENA_SLOTS - g_ptr_arena_used) {
        return NULL;
    }
    void **base = &g_ptr_arena[g_ptr_arena_used];
    g_ptr_arena_used += count;
    tm_zero(base, (size_t)count * sizeof(void *));
    return base;
}

TM_EXPORT void tm_ptrarray_reset_arena(void) {
    g_ptr_arena_used = 0;
}

TM_EXPORT void tm_ptrarray_init(TM_PTR_ARRAY *arr) {
    if (!arr) return;
    arr->data = NULL;
    arr->size = 0;
    arr->max_size = 0;
    arr->grow_by = 0;
}

/* CPtrArray::SetSize from ptrarray.cpp:44 */
TM_EXPORT int32_t tm_ptrarray_set_size(TM_PTR_ARRAY *arr, int32_t new_size, int32_t grow_by) {
    if (!arr || new_size < 0) return 0;
    if (grow_by != -1) {
        arr->grow_by = grow_by;
    }
    if (new_size == 0) {
        arr->data = NULL;
        arr->size = 0;
        arr->max_size = 0;
        return 1;
    }
    if (arr->data == NULL) {
        void **pnew = tm_ptr_alloc((uint32_t)new_size);
        if (!pnew) return 0;
        arr->data = pnew;
        arr->size = new_size;
        arr->max_size = new_size;
    } else if (new_size <= arr->max_size) {
        if (new_size > arr->size) {
            tm_zero(&arr->data[arr->size], (size_t)(new_size - arr->size) * sizeof(void *));
        }
        arr->size = new_size;
    } else {
        if (grow_by <= 0) {
            grow_by = arr->size / 8;
            if (grow_by < 4) grow_by = 4;
            if (grow_by > 1024) grow_by = 1024;
        }
        int32_t new_max = (new_size < arr->max_size + grow_by) ? (arr->max_size + grow_by) : new_size;
        void **pnew = tm_ptr_alloc((uint32_t)new_max);
        if (!pnew) return 0;
        tm_move(pnew, arr->data, (size_t)arr->size * sizeof(void *));
        arr->data = pnew;
        arr->size = new_size;
        arr->max_size = new_max;
    }
    return 1;
}

/* CPtrArray::InsertAt from ptrarray.cpp:176 */
TM_EXPORT int32_t tm_ptrarray_insert_at(TM_PTR_ARRAY *arr, int32_t index, void *elem, int32_t count) {
    if (!arr || index < 0 || count <= 0) return 0;
    if (index >= arr->size) {
        if (!tm_ptrarray_set_size(arr, index + count, -1)) {
            return 0;
        }
    } else {
        int32_t old_size = arr->size;
        if (!tm_ptrarray_set_size(arr, arr->size + count, -1)) {
            return 0;
        }
        tm_move(&arr->data[index + count],
                &arr->data[index],
                (size_t)(old_size - index) * sizeof(void *));
        tm_zero(&arr->data[index], (size_t)count * sizeof(void *));
    }
    while (count--) {
        arr->data[index++] = elem;
    }
    return 1;
}

TM_EXPORT int32_t tm_ptrarray_add(TM_PTR_ARRAY *arr, void *elem) {
    if (!arr) return 0;
    return tm_ptrarray_insert_at(arr, arr->size, elem, 1);
}

TM_EXPORT void *tm_ptrarray_get_at(const TM_PTR_ARRAY *arr, int32_t index) {
    if (!arr || !arr->data || index < 0 || index >= arr->size) return NULL;
    return arr->data[index];
}
