/*
 * NT 5.1 Scheduled Maintenance Wizard (tuneup.exe) freestanding C -> WASM port.
 *
 * Sources referenced from /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/tuneup/:
 *   - main.h        (TUNEUP_*, TASK_*, TASK_ONCE..TASK_YEARLY, DEFAULT_TASK_FLAG*, DEFAULT_TIMESCHEME)
 *   - resource.h    (IDD_*, IDC_*, IDS_*)
 *   - tasks.cpp     (DefaultTasks[], CreateTasks, TasksScheduled, ThirdPartyAddOn validation)
 *   - schedwiz.cpp  (TASK_BIMONTH_*, TASK_QUARTER_*, TASK_WHOLE_YEAR, InitJobTime, SetTimeScheme, IncDate)
 *   - timeschm.cpp  (UpdateTimeScheme)
 *   - cleanup.cpp   (GetCleanupSettings StateFlags0000 / EVCF_ENABLEBYDEFAULT_AUTO selection rule)
 *   - howtorun.cpp  (HowToRunDlgProc default radio & IDOK action)
 *   - wizard.cpp    (CreateWizard page order, PSN_SETACTIVE button mask, PSN_WIZNEXT/BACK/FINISH)
 *
 * Additional SDK constants from public/sdk/inc/:
 *   - mstask.h      (TASK_FLAG_*, TASK_TIME_TRIGGER_*)
 *   - emptyvc.h     (EVCF_ENABLEBYDEFAULT_AUTO, EVCF_SETTINGSMODE)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Tuneup global flags (main.h). */
#define TUNEUP_CUSTOM       0x00000001u
#define TUNEUP_FINISHED     0x00000002u
#define TUNEUP_OLDADMIN     0x00000004u
#define TUNEUP_AUTORUN      0x00000008u
#define TUNEUP_RUNBACKUP    0x00000010u
#define TUNEUP_NOSCHEDULE   0x00000020u
#define TUNEUP_QUIT         0x00000040u

/* Task option flags (main.h). */
#define TASK_SCHEDULED      0x00000001u
#define TASK_NEW            0x00000002u
#define TASK_NOIDLE         0x00000004u

/* Schedule settings (main.h). */
#define TASK_ONCE           1u
#define TASK_DAILY          2u
#define TASK_WEEKLY         3u
#define TASK_MONTHLY        4u
#define TASK_BIMONTHLY      5u
#define TASK_QUARTLY        6u
#define TASK_YEARLY         7u

/* Special task identifier (tasks.cpp). */
#define TUNEUP_TASK_CI      0x00000001u

/* Task Scheduler job flags (mstask.h). */
#define TASK_FLAG_DISABLED                   0x00000004u
#define TASK_FLAG_START_ONLY_IF_IDLE         0x00000010u
#define TASK_FLAG_KILL_ON_IDLE_END           0x00000020u
#define TASK_FLAG_DONT_START_IF_ON_BATTERIES 0x00000040u
#define TASK_FLAG_KILL_IF_GOING_ON_BATTERIES 0x00000080u
#define TASK_FLAG_RESTART_ON_IDLE_RESUME     0x00000800u
#define TASK_FLAG_SYSTEM_REQUIRED            0x00001000u

/* Default job flags (main.h). */
#define DEFAULT_TASK_FLAG ( \
    TASK_FLAG_RESTART_ON_IDLE_RESUME | \
    TASK_FLAG_START_ONLY_IF_IDLE | \
    TASK_FLAG_KILL_ON_IDLE_END | \
    TASK_FLAG_DONT_START_IF_ON_BATTERIES | \
    TASK_FLAG_KILL_IF_GOING_ON_BATTERIES | \
    TASK_FLAG_SYSTEM_REQUIRED)

#define DEFAULT_TASK_FLAG2 ( \
    TASK_FLAG_DONT_START_IF_ON_BATTERIES | \
    TASK_FLAG_KILL_IF_GOING_ON_BATTERIES | \
    TASK_FLAG_SYSTEM_REQUIRED)

/* Task trigger types (mstask.h). */
#define TASK_TIME_TRIGGER_ONCE          0u
#define TASK_TIME_TRIGGER_DAILY         1u
#define TASK_TIME_TRIGGER_WEEKLY        2u
#define TASK_TIME_TRIGGER_MONTHLYDATE   3u

/* Day-of-week bitmasks (mstask.h / schedwiz.cpp). */
#define TASK_SUNDAY     0x01u
#define TASK_MONDAY     0x02u
#define TASK_TUESDAY    0x04u
#define TASK_WEDNESDAY  0x08u
#define TASK_THURSDAY   0x10u
#define TASK_FRIDAY     0x20u
#define TASK_SATURDAY   0x40u

/* Month bitmasks (mstask.h / schedwiz.cpp). */
#define TASK_JANUARY    0x0001u
#define TASK_FEBRUARY   0x0002u
#define TASK_MARCH      0x0004u
#define TASK_APRIL      0x0008u
#define TASK_MAY        0x0010u
#define TASK_JUNE       0x0020u
#define TASK_JULY       0x0040u
#define TASK_AUGUST     0x0080u
#define TASK_SEPTEMBER  0x0100u
#define TASK_OCTOBER    0x0200u
#define TASK_NOVEMBER   0x0400u
#define TASK_DECEMBER   0x0800u

/* Composite month masks (schedwiz.cpp). */
#define TASK_BIMONTH_ODD  (TASK_JANUARY | TASK_MARCH | TASK_MAY | TASK_JULY | TASK_SEPTEMBER | TASK_NOVEMBER)
#define TASK_BIMONTH_EVEN (TASK_FEBRUARY | TASK_APRIL | TASK_JUNE | TASK_AUGUST | TASK_OCTOBER | TASK_DECEMBER)
#define TASK_QUARTER_1    (TASK_JANUARY | TASK_MAY | TASK_SEPTEMBER)
#define TASK_QUARTER_2    (TASK_FEBRUARY | TASK_JUNE | TASK_OCTOBER)
#define TASK_QUARTER_3    (TASK_MARCH | TASK_JULY | TASK_NOVEMBER)
#define TASK_QUARTER_4    (TASK_APRIL | TASK_AUGUST | TASK_DECEMBER)
#define TASK_WHOLE_YEAR   (TASK_BIMONTH_ODD | TASK_BIMONTH_EVEN)

/* Volume cache cleanup flags (emptyvc.h / cleanup.cpp). */
#define EVCF_ENABLEBYDEFAULT_AUTO 0x0008u
#define EVCF_SETTINGSMODE         0x0020u

/* Dialog and control resource IDs (resource.h). */
#define IDD_FIRST       107u
#define IDD_PROGRESS    109u
#define IDD_WELCOME     1000u
#define IDD_TIME        1001u
#define IDD_STARTMENU   1002u
#define IDD_CLEANUP     1008u
#define IDD_TASK        1012u
#define IDD_SUMMARY     1013u
#define IDD_BACKUP      1014u

#define IDC_EXPRESS     1025u
#define IDC_MANUAL      1026u
#define IDC_NIGHT       1027u
#define IDC_DAY         1028u
#define IDC_EVENING     1029u
#define IDC_RUNNOW      1044u
#define IDC_CHANGE      1057u
#define IDC_CURRENT     1057u
#define IDC_RESET       1058u

#define DEFAULT_TIMESCHEME IDC_NIGHT

/* Property sheet wizard button flags (prsht.h / wizard.cpp). */
#define PSWIZB_BACK     0x0001u
#define PSWIZB_NEXT     0x0002u
#define PSWIZB_FINISH   0x0004u

/* String IDs used for default tasks (resource.h). */
#define IDS_TASK_CIDAEMON   2012u
#define IDS_TASK_CHKDSK     2014u
#define IDS_TASK_CLEANUP    2015u

#define TUNEUP_MAX_TASKS    16u
#define TUNEUP_MAX_PAGES    24u

typedef struct {
    uint32_t page_id;
    uint32_t job_name_id;
    uint32_t dw_flags;
    uint32_t dw_options;
    uint32_t schedule;
    uint32_t special;
    uint32_t trigger_type;
    uint32_t begin_year;
    uint32_t begin_month;
    uint32_t begin_day;
    uint32_t start_hour;
    uint32_t start_minute;
    uint32_t minutes_duration;
    uint32_t days_of_week_mask;
    uint32_t days_or_interval;
    uint32_t months_mask;
} TuneupTask;

typedef struct {
    uint32_t page_id;
    int32_t  task_index; /* -1 for non-task wizard pages */
} TuneupWizPage;

/* Static module state (kept off the 64 KiB wasm stack). */
static uint32_t       g_dw_flags = 0u;
static uint32_t       g_time_scheme = DEFAULT_TIMESCHEME;
static uint32_t       g_task_count = 0u;
static uint32_t       g_page_count = 0u;
static uint32_t       g_current_page = 0u;
static uint32_t       g_finished_ran_now = 0u;
static uint32_t       g_last_cleanup_selected = 0u;
static uint32_t       g_month_day_stagger = 0u;
static uint32_t       g_week_day_stagger = 1u;
static uint32_t       g_once_day_stagger = 1u;
static uint32_t       g_is_admin = 0u;
static uint32_t       g_has_startup_items = 0u;

static TuneupTask     g_tasks[TUNEUP_MAX_TASKS];
static TuneupWizPage  g_pages[TUNEUP_MAX_PAGES];

static const uint32_t k_days_mask[7] = {
    TASK_SUNDAY, TASK_MONDAY, TASK_TUESDAY, TASK_WEDNESDAY,
    TASK_THURSDAY, TASK_FRIDAY, TASK_SATURDAY
};

static const uint32_t k_months_mask[12] = {
    TASK_JANUARY, TASK_FEBRUARY, TASK_MARCH, TASK_APRIL,
    TASK_MAY, TASK_JUNE, TASK_JULY, TASK_AUGUST,
    TASK_SEPTEMBER, TASK_OCTOBER, TASK_NOVEMBER, TASK_DECEMBER
};

static const uint32_t k_quarters_mask[4] = {
    TASK_QUARTER_1, TASK_QUARTER_2, TASK_QUARTER_3, TASK_QUARTER_4
};

static const uint8_t k_month_days[12] = {
    31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
};

/* Byte-wise zeroing to avoid emitting libc memset. */
static void tuneup_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_leap_year(uint32_t year) {
    if ((year % 400u) == 0u) {
        return 1u;
    }
    if ((year % 100u) == 0u) {
        return 0u;
    }
    return ((year % 4u) == 0u) ? 1u : 0u;
}

static uint32_t days_in_month(uint32_t year, uint32_t month) {
    if (month < 1u || month > 12u) {
        return 30u;
    }
    if (month == 2u && is_leap_year(year)) {
        return 29u;
    }
    return (uint32_t)k_month_days[month - 1u];
}

/*
 * Calendar day advance matching IncDate() in schedwiz.cpp without 64-bit FILETIME math.
 * Preserves two-digit year expansion rule (80..99 -> 1980..1999, 0..79 -> 2000..2079).
 */
static void inc_date(uint32_t *year, uint32_t *month, uint32_t *day, uint32_t add_days) {
    uint32_t y = *year;
    uint32_t m = *month;
    uint32_t d = *day;
    uint32_t two_digit = 0u;
    uint32_t i;

    if (y < 100u) {
        two_digit = 1u;
        y += (y >= 80u) ? 1900u : 2000u;
    }
    if (m < 1u || m > 12u) {
        m = 1u;
    }
    if (d < 1u) {
        d = 1u;
    }

    for (i = 0u; i < add_days; i++) {
        uint32_t dim = days_in_month(y, m);
        d++;
        if (d > dim) {
            d = 1u;
            m++;
            if (m > 12u) {
                m = 1u;
                y++;
            }
        }
    }

    if (two_digit) {
        y -= (y <= 2000u) ? 1900u : 2000u;
    }

    *year = y;
    *month = m;
    *day = d;
}

/* Rebuild wizard page sequence matching CreateWizard() in wizard.cpp. */
static void rebuild_wizard_pages(void) {
    uint32_t i;
    g_page_count = 0u;

    /* Always start with IDD_WELCOME and IDD_TIME. */
    g_pages[g_page_count].page_id = IDD_WELCOME;
    g_pages[g_page_count].task_index = -1;
    g_page_count++;

    g_pages[g_page_count].page_id = IDD_TIME;
    g_pages[g_page_count].task_index = -1;
    g_page_count++;

    /* Include IDD_STARTMENU only if admin or user has startup items. */
    if (g_is_admin || g_has_startup_items) {
        g_pages[g_page_count].page_id = IDD_STARTMENU;
        g_pages[g_page_count].task_index = -1;
        g_page_count++;
    }

    /* Add one wizard page per task in g_tasks. */
    for (i = 0u; i < g_task_count && (g_page_count + 1u) < TUNEUP_MAX_PAGES; i++) {
        g_pages[g_page_count].page_id = g_tasks[i].page_id;
        g_pages[g_page_count].task_index = (int32_t)i;
        g_page_count++;
    }

    /* Always end with IDD_SUMMARY. */
    g_pages[g_page_count].page_id = IDD_SUMMARY;
    g_pages[g_page_count].task_index = -1;
    g_page_count++;

    if (g_current_page >= g_page_count) {
        g_current_page = 0u;
    }
}

/* Apply InitJobTime() logic from schedwiz.cpp to a single task entry. */
static void init_job_time(TuneupTask *task, uint32_t time_scheme,
                          uint32_t year, uint32_t month, uint32_t day, uint32_t dow) {
    uint32_t start_hour = 0u;
    uint32_t start_minute = 0u;
    uint32_t by = year;
    uint32_t bm = month;
    uint32_t bd = day;

    if (bm < 1u || bm > 12u) {
        bm = 1u;
    }
    if (bd < 1u || bd > 31u) {
        bd = 1u;
    }

    switch (time_scheme) {
        case IDC_NIGHT:
            start_hour = 0u;
            start_minute = 0u;
            break;
        case IDC_DAY:
            start_hour = 12u;
            start_minute = 0u;
            break;
        case IDC_EVENING:
            start_hour = 20u;
            start_minute = 0u;
            break;
        default:
            start_hour = 0u;
            start_minute = 0u;
            break;
    }

    task->minutes_duration = 999u;
    task->days_of_week_mask = 0u;
    task->days_or_interval = 0u;
    task->months_mask = 0u;

    switch (task->schedule) {
        case TASK_ONCE:
            task->trigger_type = TASK_TIME_TRIGGER_ONCE;
            inc_date(&by, &bm, &bd, g_once_day_stagger++);
            start_hour += 2u;
            break;
        case TASK_DAILY:
            task->trigger_type = TASK_TIME_TRIGGER_DAILY;
            task->days_or_interval = 1u;
            break;
        case TASK_WEEKLY:
            task->trigger_type = TASK_TIME_TRIGGER_WEEKLY;
            task->days_of_week_mask = k_days_mask[(dow + g_week_day_stagger++) % 7u];
            task->days_or_interval = 1u;
            start_minute += 30u;
            break;
        case TASK_MONTHLY:
        case TASK_BIMONTHLY:
        case TASK_QUARTLY:
        case TASK_YEARLY:
            task->trigger_type = TASK_TIME_TRIGGER_MONTHLYDATE;
            task->days_or_interval = (g_month_day_stagger++ % 28u) + 1u;
            start_hour += 1u;
            if (task->schedule == TASK_MONTHLY) {
                task->months_mask = TASK_WHOLE_YEAR;
            } else if (task->schedule == TASK_BIMONTHLY) {
                task->months_mask = (bm % 2u) ? TASK_BIMONTH_EVEN : TASK_BIMONTH_ODD;
            } else if (task->schedule == TASK_QUARTLY) {
                task->months_mask = k_quarters_mask[(bm + 1u) % 4u];
            } else {
                task->months_mask = k_months_mask[(bm + 1u) % 12u];
            }
            break;
        default:
            task->trigger_type = TASK_TIME_TRIGGER_ONCE;
            break;
    }

    task->begin_year = by;
    task->begin_month = bm;
    task->begin_day = bd;
    task->start_hour = start_hour;
    task->start_minute = start_minute;
}

static void add_default_task(uint32_t page_id, uint32_t job_name_id, uint32_t dw_flags,
                             uint32_t dw_options, uint32_t schedule, uint32_t special) {
    TuneupTask *t;
    if (g_task_count >= TUNEUP_MAX_TASKS) {
        return;
    }
    t = &g_tasks[g_task_count++];
    tuneup_zero_bytes((uint8_t *)t, (uint32_t)sizeof(TuneupTask));
    t->page_id = page_id;
    t->job_name_id = job_name_id;
    t->dw_flags = dw_flags;
    t->dw_options = dw_options | TASK_NEW | TASK_SCHEDULED;
    t->schedule = schedule;
    t->special = special;
}

/*
 * Reset tuneup state and populate DefaultTasks[] from tasks.cpp:
 *   0: SCANDISK.EXE (IDD_TASK,    DEFAULT_TASK_FLAG,  0,           TASK_WEEKLY,  IDS_TASK_CHKDSK)
 *   1: CLEANMGR.EXE (IDD_CLEANUP, DEFAULT_TASK_FLAG2, TASK_NOIDLE, TASK_MONTHLY, IDS_TASK_CLEANUP)
 *   2: TUNEUP.EXE   (IDD_TASK,    DEFAULT_TASK_FLAG,  0,           TASK_ONCE,    IDS_TASK_CIDAEMON, TUNEUP_TASK_CI)
 */
WASM_EXPORT uint32_t tuneup_reset(uint32_t flags, uint32_t is_admin,
                      uint32_t cisvc_running, uint32_t has_startup_items) {
    tuneup_zero_bytes((uint8_t *)g_tasks, (uint32_t)sizeof(g_tasks));
    tuneup_zero_bytes((uint8_t *)g_pages, (uint32_t)sizeof(g_pages));

    g_dw_flags = flags;
    g_time_scheme = DEFAULT_TIMESCHEME;
    g_task_count = 0u;
    g_current_page = 0u;
    g_finished_ran_now = 0u;
    g_last_cleanup_selected = 0u;
    g_month_day_stagger = 0u;
    g_week_day_stagger = 1u;
    g_once_day_stagger = 1u;
    g_is_admin = is_admin ? 1u : 0u;
    g_has_startup_items = has_startup_items ? 1u : 0u;

    add_default_task(IDD_TASK, IDS_TASK_CHKDSK, DEFAULT_TASK_FLAG, 0u, TASK_WEEKLY, 0u);
    add_default_task(IDD_CLEANUP, IDS_TASK_CLEANUP, DEFAULT_TASK_FLAG2, TASK_NOIDLE, TASK_MONTHLY, 0u);
    if (is_admin && !cisvc_running) {
        add_default_task(IDD_TASK, IDS_TASK_CIDAEMON, DEFAULT_TASK_FLAG, 0u, TASK_ONCE, TUNEUP_TASK_CI);
    }

    rebuild_wizard_pages();
    return g_task_count;
}

/* Validate and append a third-party add-on task matching ThirdPartyAddOn() in tasks.cpp. */
WASM_EXPORT uint32_t tuneup_add_addon_task(uint32_t schedule, uint32_t exists,
                               uint32_t has_job_name, uint32_t has_title, uint32_t has_actions) {
    if (g_task_count >= TUNEUP_MAX_TASKS) {
        return 0u;
    }
    if (!exists || !has_job_name || !has_title || !has_actions) {
        return 0u;
    }
    if (schedule < TASK_ONCE || schedule > TASK_YEARLY) {
        return 0u;
    }

    add_default_task(IDD_TASK, 0u, DEFAULT_TASK_FLAG, 0u, schedule, 0u);
    rebuild_wizard_pages();
    return g_task_count;
}

/* Update time scheme and recompute all task triggers (UpdateTimeScheme + SetTimeScheme). */
WASM_EXPORT uint32_t tuneup_set_time_scheme(uint32_t scheme_idc, uint32_t year,
                                uint32_t month, uint32_t day, uint32_t dow) {
    uint32_t i;

    if (scheme_idc != IDC_NIGHT && scheme_idc != IDC_DAY && scheme_idc != IDC_EVENING) {
        return 0u;
    }

    g_time_scheme = scheme_idc;
    g_month_day_stagger = 0u;
    g_week_day_stagger = 1u;
    g_once_day_stagger = 1u;

    for (i = 0u; i < g_task_count; i++) {
        init_job_time(&g_tasks[i], scheme_idc, year, month, day, dow);
    }

    g_dw_flags &= ~TUNEUP_NOSCHEDULE;
    return g_task_count;
}

/* TasksScheduled() from tasks.cpp. */
WASM_EXPORT uint32_t tuneup_get_scheduled_count(void) {
    uint32_t i;
    uint32_t found = 0u;
    for (i = 0u; i < g_task_count; i++) {
        if (!(g_dw_flags & TUNEUP_CUSTOM) || (g_tasks[i].dw_options & TASK_SCHEDULED)) {
            found++;
        }
    }
    return found;
}

WASM_EXPORT uint32_t tuneup_get_task_count(void) {
    return g_task_count;
}

WASM_EXPORT uint32_t tuneup_get_flags(void) {
    return g_dw_flags;
}

WASM_EXPORT uint32_t tuneup_set_custom_mode(uint32_t is_custom) {
    if (is_custom) {
        g_dw_flags |= TUNEUP_CUSTOM;
    } else {
        g_dw_flags &= ~TUNEUP_CUSTOM;
    }
    return g_dw_flags;
}

WASM_EXPORT uint32_t tuneup_get_time_scheme(void) {
    return g_time_scheme;
}

WASM_EXPORT uint32_t tuneup_set_task_scheduled(uint32_t index, uint32_t scheduled) {
    if (index >= g_task_count) {
        return 0u;
    }
    if (scheduled) {
        g_tasks[index].dw_options |= TASK_SCHEDULED;
        g_tasks[index].dw_flags &= ~TASK_FLAG_DISABLED;
    } else {
        g_tasks[index].dw_options &= ~TASK_SCHEDULED;
        g_tasks[index].dw_flags |= TASK_FLAG_DISABLED;
    }
    return g_tasks[index].dw_options;
}

WASM_EXPORT uint32_t tuneup_get_task_page_id(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].page_id : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_job_id(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].job_name_id : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_flags(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].dw_flags : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_options(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].dw_options : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_schedule(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].schedule : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_trigger_type(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].trigger_type : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_start_hm(uint32_t index) {
    if (index >= g_task_count) {
        return 0u;
    }
    return (g_tasks[index].start_hour << 8u) | (g_tasks[index].start_minute & 0xFFu);
}

WASM_EXPORT uint32_t tuneup_get_task_begin_date(uint32_t index) {
    if (index >= g_task_count) {
        return 0u;
    }
    return (g_tasks[index].begin_year << 16u) |
           ((g_tasks[index].begin_month & 0xFFu) << 8u) |
           (g_tasks[index].begin_day & 0xFFu);
}

WASM_EXPORT uint32_t tuneup_get_task_day_mask(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].days_of_week_mask : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_interval(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].days_or_interval : 0u;
}

WASM_EXPORT uint32_t tuneup_get_task_month_mask(uint32_t index) {
    return (index < g_task_count) ? g_tasks[index].months_mask : 0u;
}

/*
 * Disk Cleanup selection rule from GetCleanupSettings() in cleanup.cpp:
 *   - If StateFlags0000 exists and is 0, skip client.
 *   - If StateFlags0000 is 0/absent and !(dwInitializeFlags & EVCF_ENABLEBYDEFAULT_AUTO), skip.
 *   - Otherwise select client.
 */
WASM_EXPORT uint32_t tuneup_cleanup_should_select(uint32_t has_state_flags,
                                      uint32_t state_flags, uint32_t init_flags) {
    if (has_state_flags && state_flags == 0u) {
        return 0u;
    }
    if (state_flags == 0u && !(init_flags & EVCF_ENABLEBYDEFAULT_AUTO)) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t tuneup_eval_cleanup_batch(uint32_t mask_has_state, uint32_t mask_state_nonzero,
                                   uint32_t mask_enable_auto, uint32_t count) {
    uint32_t i;
    uint32_t selected = 0u;
    if (count > 32u) {
        count = 32u;
    }
    for (i = 0u; i < count; i++) {
        uint32_t bit = 1u << i;
        uint32_t has_sf = (mask_has_state & bit) ? 1u : 0u;
        uint32_t sf = (mask_state_nonzero & bit) ? 1u : 0u;
        uint32_t evcf = (mask_enable_auto & bit) ? EVCF_ENABLEBYDEFAULT_AUTO : 0u;
        if (tuneup_cleanup_should_select(has_sf, sf, evcf)) {
            selected |= bit;
        }
    }
    g_last_cleanup_selected = selected;
    return selected;
}

/* HowToRunDlgProc() helpers from howtorun.cpp. */
WASM_EXPORT uint32_t tuneup_howtorun_default_radio(uint32_t reg_change_val) {
    return reg_change_val ? IDC_CHANGE : IDC_RUNNOW;
}

WASM_EXPORT uint32_t tuneup_howtorun_decide(uint32_t change_checked) {
    /* Returns 1 to run wizard (EndDialog(hDlg, 1)), 0 to run tasks now. */
    return change_checked ? 1u : 0u;
}

/* Wizard navigation helpers matching wizard.cpp. */
WASM_EXPORT uint32_t tuneup_wiz_page_count(void) {
    return g_page_count;
}

WASM_EXPORT uint32_t tuneup_wiz_get_page_id(uint32_t page_index) {
    return (page_index < g_page_count) ? g_pages[page_index].page_id : 0u;
}

WASM_EXPORT uint32_t tuneup_wiz_current_page_index(void) {
    return g_current_page;
}

WASM_EXPORT uint32_t tuneup_wiz_current_page_id(void) {
    return (g_current_page < g_page_count) ? g_pages[g_current_page].page_id : 0u;
}

WASM_EXPORT uint32_t tuneup_wiz_buttons(uint32_t page_index) {
    uint32_t page_id;
    uint32_t mask = 0u;
    if (page_index >= g_page_count) {
        return 0u;
    }
    page_id = g_pages[page_index].page_id;
    if (page_id != IDD_WELCOME) {
        mask |= PSWIZB_BACK;
    }
    mask |= (page_id == IDD_SUMMARY) ? PSWIZB_FINISH : PSWIZB_NEXT;
    return mask;
}

WASM_EXPORT uint32_t tuneup_wiz_next(void) {
    uint32_t cur_id;
    if (g_page_count == 0u) {
        return 0u;
    }
    cur_id = g_pages[g_current_page].page_id;

    if (cur_id == IDD_TIME) {
        g_dw_flags &= ~TUNEUP_NOSCHEDULE;
        /* Express mode jumps directly from IDD_TIME to IDD_SUMMARY. */
        if (!(g_dw_flags & TUNEUP_CUSTOM)) {
            g_current_page = g_page_count - 1u;
            return g_pages[g_current_page].page_id;
        }
    }

    if ((g_current_page + 1u) < g_page_count) {
        g_current_page++;
    }
    return g_pages[g_current_page].page_id;
}

WASM_EXPORT uint32_t tuneup_wiz_back(void) {
    uint32_t cur_id;
    if (g_page_count == 0u) {
        return 0u;
    }
    cur_id = g_pages[g_current_page].page_id;

    if (cur_id == IDD_SUMMARY && !(g_dw_flags & TUNEUP_CUSTOM)) {
        /* Express mode returns directly from IDD_SUMMARY to IDD_TIME. */
        uint32_t i;
        for (i = 0u; i < g_page_count; i++) {
            if (g_pages[i].page_id == IDD_TIME) {
                g_current_page = i;
                return IDD_TIME;
            }
        }
    }

    if (g_current_page > 0u) {
        g_current_page--;
    }
    return g_pages[g_current_page].page_id;
}

WASM_EXPORT uint32_t tuneup_wiz_finish(uint32_t run_now_checked) {
    uint32_t i;
    uint32_t sched = tuneup_get_scheduled_count();
    g_dw_flags |= TUNEUP_FINISHED;

    /* ReleaseJobs(..., bFinish=TRUE) updates TASK_FLAG_DISABLED per task. */
    for (i = 0u; i < g_task_count; i++) {
        if (!(g_dw_flags & TUNEUP_CUSTOM) || (g_tasks[i].dw_options & TASK_SCHEDULED)) {
            g_tasks[i].dw_flags &= ~TASK_FLAG_DISABLED;
        } else {
            g_tasks[i].dw_flags |= TASK_FLAG_DISABLED;
        }
    }

    g_finished_ran_now = (run_now_checked && sched > 0u) ? 1u : 0u;
    return g_finished_ran_now;
}

WASM_EXPORT uint32_t tuneup_get_stats_packed(void) {
    uint32_t i;
    uint32_t cleanup_bits = 0u;
    uint32_t m = g_last_cleanup_selected;
    for (i = 0u; i < 32u; i++) {
        if (m & (1u << i)) {
            cleanup_bits++;
        }
    }
    return ((g_page_count & 0xFFu) << 24u) |
           ((tuneup_get_scheduled_count() & 0xFFu) << 16u) |
           ((g_task_count & 0xFFu) << 8u) |
           (cleanup_bits & 0xFFu);
}

/* Explicit export check for EVCF_SETTINGSMODE from cleanup.cpp / emptyvc.h. */
WASM_EXPORT uint32_t tuneup_get_evcf_settings_mode(void) {
    return EVCF_SETTINGSMODE;
}
