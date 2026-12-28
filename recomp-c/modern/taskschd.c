/*
 * Modern Windows taskschd.dll (Task Scheduler 2.0) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Task Scheduler 2.0 SDK contracts:
 *       taskschd.h (TASK_STATE, TASK_TRIGGER_TYPE2, TASK_ACTION_TYPE,
 *                   TASK_CREATION, TASK_LOGON_TYPE, TASK_RUNLEVEL_TYPE,
 *                   TASK_INSTANCES_POLICY, ITaskService, ITaskFolder,
 *                   IRegisteredTask, ITaskDefinition, ITrigger, IAction)
 *       winerror.h (S_OK, S_FALSE, E_FAIL, E_INVALIDARG, E_OUTOFMEMORY,
 *                   E_POINTER, E_NOTIMPL, HRESULT_FROM_WIN32,
 *                   SCHED_S_TASK_*, SCHED_E_*)
 *   - Microsoft Task Scheduler XML Schema (MS-TSCH):
 *       Namespace: "http://schemas.microsoft.com/windows/2004/02/mit/task"
 *       Schema versions: 1.2, 1.3, 1.4
 *       Elements: <Task>, <RegistrationInfo>, <Triggers>, <Principals>,
 *                 <Settings>, <Actions>
 *       Triggers: TimeTrigger, CalendarTrigger (ScheduleByDay,
 *                 ScheduleByWeek, ScheduleByMonth, ScheduleByMonthDayOfWeek),
 *                 BootTrigger, LogonTrigger, IdleTrigger, EventTrigger,
 *                 RegistrationTrigger, SessionStateChangeTrigger
 *       ISO 8601 duration (PT..S / P..Y..M..W..DT..H..M..S) and timestamp
 *                 (YYYY-MM-DDTHH:MM:SS[Z|+HH:MM|-HH:MM][.frac]) formats
 *   - Repo overlapping contract:
 *       rust/crates/vibe-win/src/msi_ucrt/taskschd_wevt.rs (TASK_XML_NS)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / Win32 / Task Scheduler status codes (winerror.h) ---- */

#define S_OK                                 ((HRESULT)0x00000000)
#define S_FALSE                              ((HRESULT)0x00000001)
#define E_NOTIMPL                            ((HRESULT)0x80004001u)
#define E_POINTER                            ((HRESULT)0x80004003u)
#define E_FAIL                               ((HRESULT)0x80004005u)
#define E_ACCESSDENIED                       ((HRESULT)0x80070005u)
#define E_OUTOFMEMORY                        ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                         ((HRESULT)0x80070057u)

#define ERROR_FILE_NOT_FOUND                 2u
#define ERROR_PATH_NOT_FOUND                 3u
#define ERROR_INVALID_HANDLE                 6u
#define ERROR_INVALID_DATA                   13u
#define ERROR_INVALID_PARAMETER              87u
#define ERROR_INSUFFICIENT_BUFFER            122u
#define ERROR_ALREADY_EXISTS                 183u
#define ERROR_NOT_FOUND                      1168u

#define HRESULT_FROM_WIN32(x) \
    ((HRESULT)(((DWORD)(x) & 0x0000FFFFu) | 0x80070000u))

#define SCHED_S_TASK_READY                   ((HRESULT)0x00041300u)
#define SCHED_S_TASK_RUNNING                 ((HRESULT)0x00041301u)
#define SCHED_S_TASK_DISABLED                ((HRESULT)0x00041302u)
#define SCHED_S_TASK_HAS_NOT_RUN             ((HRESULT)0x00041303u)
#define SCHED_S_TASK_NO_MORE_RUNS            ((HRESULT)0x00041304u)
#define SCHED_S_TASK_NOT_SCHEDULED           ((HRESULT)0x00041305u)
#define SCHED_S_TASK_TERMINATED              ((HRESULT)0x00041306u)
#define SCHED_S_TASK_NO_VALID_TRIGGERS       ((HRESULT)0x00041307u)

#define SCHED_E_TRIGGER_NOT_FOUND            ((HRESULT)0x80041309u)
#define SCHED_E_TASK_NOT_READY               ((HRESULT)0x8004130Au)
#define SCHED_E_TASK_NOT_RUNNING             ((HRESULT)0x8004130Bu)
#define SCHED_E_SERVICE_NOT_RUNNING          ((HRESULT)0x80041315u)
#define SCHED_E_INVALID_TASK                 ((HRESULT)0x8004130Fu)
#define SCHED_E_INVALIDVALUE                 ((HRESULT)0x80041318u)
#define SCHED_E_MISSINGNODE                  ((HRESULT)0x80041319u)
#define SCHED_E_MALFORMEDXML                 ((HRESULT)0x8004131Au)
#define SCHED_E_UNEXPECTEDNODE               ((HRESULT)0x80041316u)
#define SCHED_E_TOO_MANY_NODES               ((HRESULT)0x8004131Du)
#define SCHED_E_PAST_END_BOUNDARY            ((HRESULT)0x8004131Eu)
#define SCHED_E_ALREADY_RUNNING              ((HRESULT)0x8004131Fu)
#define SCHED_E_USER_NOT_LOGGED_ON           ((HRESULT)0x80041320u)
#define SCHED_E_INVALID_TASK_HASH            ((HRESULT)0x80041321u)
#define SCHED_E_UNSUPPORTED_ACTION_TYPE      ((HRESULT)0x80041325u)

/* ---- Task Scheduler 2.0 enums (taskschd.h) ---- */

#define TASK_STATE_UNKNOWN                   0u
#define TASK_STATE_DISABLED                  1u
#define TASK_STATE_QUEUED                    2u
#define TASK_STATE_READY                     3u
#define TASK_STATE_RUNNING                   4u

#define TASK_TRIGGER_EVENT                   0u
#define TASK_TRIGGER_TIME                    1u
#define TASK_TRIGGER_DAILY                   2u
#define TASK_TRIGGER_WEEKLY                  3u
#define TASK_TRIGGER_MONTHLY                 4u
#define TASK_TRIGGER_MONTHLYDOW              5u
#define TASK_TRIGGER_IDLE                    6u
#define TASK_TRIGGER_REGISTRATION            7u
#define TASK_TRIGGER_BOOT                    8u
#define TASK_TRIGGER_LOGON                   9u
#define TASK_TRIGGER_SESSION_STATE_CHANGE    11u
#define TASK_TRIGGER_CUSTOM_TRIGGER_01       12u

#define TASK_ACTION_EXEC                     0u
#define TASK_ACTION_COM_HANDLER              5u
#define TASK_ACTION_SEND_EMAIL               6u
#define TASK_ACTION_SHOW_MESSAGE             7u

#define TASK_VALIDATE_ONLY                   0x01u
#define TASK_CREATE                          0x02u
#define TASK_UPDATE                          0x04u
#define TASK_CREATE_OR_UPDATE                0x06u
#define TASK_DISABLE                         0x08u
#define TASK_DONT_ADD_PRINCIPAL_ACE          0x10u
#define TASK_IGNORE_REGISTRATION_TRIGGERS    0x20u

#define TASK_LOGON_NONE                      0u
#define TASK_LOGON_PASSWORD                  1u
#define TASK_LOGON_S4U                       2u
#define TASK_LOGON_INTERACTIVE_TOKEN         3u
#define TASK_LOGON_GROUP                     4u
#define TASK_LOGON_SERVICE_ACCOUNT           5u
#define TASK_LOGON_INTERACTIVE_TOKEN_OR_PWD  6u

#define TASK_RUNLEVEL_LUA                    0u
#define TASK_RUNLEVEL_HIGHEST                1u

#define TASK_INSTANCES_PARALLEL              0u
#define TASK_INSTANCES_QUEUE                 1u
#define TASK_INSTANCES_IGNORE_NEW            2u
#define TASK_INSTANCES_STOP_EXISTING         3u

/* Bitmasks for calendar triggers */
#define TS_DOW_SUNDAY                        (1u << 0)
#define TS_DOW_MONDAY                        (1u << 1)
#define TS_DOW_TUESDAY                       (1u << 2)
#define TS_DOW_WEDNESDAY                     (1u << 3)
#define TS_DOW_THURSDAY                      (1u << 4)
#define TS_DOW_FRIDAY                        (1u << 5)
#define TS_DOW_SATURDAY                      (1u << 6)
#define TS_DOW_ALL                           0x7Fu

#define TS_MONTH_ALL                         0x0FFFu
#define TS_DAY_LAST                          (1u << 31)
#define TS_WEEK_FIRST                        (1u << 0)
#define TS_WEEK_SECOND                       (1u << 1)
#define TS_WEEK_THIRD                        (1u << 2)
#define TS_WEEK_FOURTH                       (1u << 3)
#define TS_WEEK_LAST                         (1u << 4)
#define TS_WEEK_ALL                          0x1Fu

/* Task Scheduler 2.0 XML namespace */
#define TASK_XML_NS \
    "http://schemas.microsoft.com/windows/2004/02/mit/task"

/* ---- Static pool capacities ---- */

#define TS_MAX_SERVICES          4u
#define TS_MAX_FOLDERS           32u
#define TS_MAX_TASKS             64u
#define TS_MAX_TRIGGERS          8u
#define TS_MAX_ACTIONS           4u
#define TS_MAX_PATH              256u
#define TS_MAX_NAME              128u
#define TS_MAX_ID                64u
#define TS_MAX_TEXT              256u
#define TS_MAX_XML               4096u
#define TS_MAX_XML_DEPTH         16u
#define TS_SCRATCH_SIZE          32768u

/* Time constants */
#define TS_SEC_PER_MIN           60LL
#define TS_SEC_PER_HOUR          3600LL
#define TS_SEC_PER_DAY           86400LL
#define TS_SEC_PER_WEEK          604800LL
#define TS_MIN_YEAR              1601
#define TS_MAX_YEAR              9999
#define TS_NO_TIME               ((int64_t)(-9223372036854775807LL - 1LL))

/* ---- Data structures ---- */

typedef struct TS_TRIGGER {
    DWORD   type;
    BYTE    enabled;
    BYTE    has_start;
    BYTE    has_end;
    BYTE    pad0;
    int64_t start_epoch;
    int64_t end_epoch;
    DWORD   interval_days;
    DWORD   interval_weeks;
    DWORD   days_of_week;
    DWORD   months_of_year;
    DWORD   days_of_month;
    DWORD   weeks_of_month;
    int64_t rep_interval_sec;
    int64_t rep_duration_sec;
    char    id[TS_MAX_ID];
} TS_TRIGGER;

typedef struct TS_ACTION {
    DWORD type;
    char  id[TS_MAX_ID];
    char  command[TS_MAX_TEXT];
    char  arguments[TS_MAX_TEXT];
    char  working_dir[TS_MAX_TEXT];
    char  class_id[TS_MAX_ID];
    char  data[TS_MAX_TEXT];
} TS_ACTION;

typedef struct TS_TASK_DEF {
    char       schema_version[16];
    char       author[TS_MAX_NAME];
    char       description[TS_MAX_TEXT];
    char       uri[TS_MAX_PATH];
    char       user_id[TS_MAX_NAME];
    DWORD      logon_type;
    DWORD      run_level;
    DWORD      multiple_instances;
    DWORD      priority;
    int64_t    exec_time_limit_sec;
    BYTE       enabled;
    BYTE       hidden;
    BYTE       disallow_on_batteries;
    BYTE       stop_on_batteries;
    BYTE       start_when_available;
    BYTE       wake_to_run;
    BYTE       run_only_if_network;
    BYTE       has_registration;
    BYTE       has_settings;
    BYTE       has_principals;
    BYTE       has_actions;
    BYTE       pad0;
    DWORD      trigger_count;
    TS_TRIGGER triggers[TS_MAX_TRIGGERS];
    DWORD      action_count;
    TS_ACTION  actions[TS_MAX_ACTIONS];
} TS_TASK_DEF;

typedef struct TS_SERVICE {
    BYTE  in_use;
    BYTE  connected;
    BYTE  pad[2];
    DWORD generation;
} TS_SERVICE;

typedef struct TS_FOLDER {
    BYTE  in_use;
    BYTE  pad[3];
    DWORD service_idx;
    DWORD generation;
    char  path[TS_MAX_PATH];
} TS_FOLDER;

typedef struct TS_TASK {
    BYTE        in_use;
    BYTE        enabled;
    BYTE        pad[2];
    DWORD       service_idx;
    DWORD       folder_idx;
    DWORD       generation;
    DWORD       state;
    DWORD       last_task_result;
    DWORD       missed_runs;
    int64_t     last_run_epoch;
    char        name[TS_MAX_NAME];
    char        full_path[TS_MAX_PATH];
    DWORD       xml_len;
    char        xml[TS_MAX_XML];
    TS_TASK_DEF def;
} TS_TASK;

/* ---- Global static pools ---- */

static TS_SERVICE g_services[TS_MAX_SERVICES];
static TS_FOLDER  g_folders[TS_MAX_FOLDERS];
static TS_TASK    g_tasks[TS_MAX_TASKS];
static DWORD      g_next_gen = 1u;
static HRESULT    g_last_error = S_OK;
static BYTE       g_scratch[TS_SCRATCH_SIZE];
static DWORD      g_scratch_pos = 0u;
static TS_TASK_DEF g_tmp_def;

/* ---- Handle encoding: (index + 1) | (generation << 8) ---- */

INTERNAL DWORD ts_make_handle(DWORD idx, DWORD gen) {
    return ((idx & 0xFFu) + 1u) | ((gen & 0x00FFFFFFu) << 8);
}

INTERNAL BOOL ts_decode_handle(DWORD handle, DWORD max_items, DWORD *out_idx, DWORD *out_gen) {
    if (handle == 0u) return FALSE;
    DWORD raw = handle & 0xFFu;
    if (raw == 0u || raw > max_items) return FALSE;
    *out_idx = raw - 1u;
    *out_gen = handle >> 8;
    return TRUE;
}

/* ---- Freestanding memory & string helpers ---- */

INTERNAL void ts_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) p[i] = val;
}

INTERNAL void ts_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) d[i] = s[i];
}

INTERNAL size_t ts_strlen(const char *s) {
    if (!s) return 0u;
    size_t n = 0u;
    while (s[n] != '\0') n++;
    return n;
}

INTERNAL BYTE ts_tolower(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + ('a' - 'A'));
    return c;
}

INTERNAL BOOL ts_isdigit(BYTE c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

INTERNAL BOOL ts_isspace(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? TRUE : FALSE;
}

INTERNAL BOOL ts_is_alpha(BYTE c) {
    return ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) ? TRUE : FALSE;
}

INTERNAL BOOL ts_is_name_char(BYTE c) {
    return (ts_is_alpha(c) || ts_isdigit(c) || c == '_' || c == '-' || c == ':' || c == '.')
        ? TRUE : FALSE;
}

INTERNAL BOOL ts_streq(const char *a, const char *b) {
    if (!a || !b) return FALSE;
    size_t i = 0u;
    while (a[i] != '\0' && b[i] != '\0') {
        if (a[i] != b[i]) return FALSE;
        i++;
    }
    return (a[i] == b[i]) ? TRUE : FALSE;
}

INTERNAL BOOL ts_strieq(const char *a, const char *b) {
    if (!a || !b) return FALSE;
    size_t i = 0u;
    while (a[i] != '\0' && b[i] != '\0') {
        if (ts_tolower((BYTE)a[i]) != ts_tolower((BYTE)b[i])) return FALSE;
        i++;
    }
    return (a[i] == b[i]) ? TRUE : FALSE;
}

INTERNAL BOOL ts_streq_n(const char *a, size_t a_len, const char *b) {
    size_t i = 0u;
    while (i < a_len && b[i] != '\0') {
        if (a[i] != b[i]) return FALSE;
        i++;
    }
    return (i == a_len && b[i] == '\0') ? TRUE : FALSE;
}

INTERNAL BOOL ts_strieq_n(const char *a, size_t a_len, const char *b) {
    size_t i = 0u;
    while (i < a_len && b[i] != '\0') {
        if (ts_tolower((BYTE)a[i]) != ts_tolower((BYTE)b[i])) return FALSE;
        i++;
    }
    return (i == a_len && b[i] == '\0') ? TRUE : FALSE;
}

INTERNAL DWORD ts_strncpy_z(char *dst, DWORD cap, const char *src) {
    if (!dst || cap == 0u) return 0u;
    if (!src) {
        dst[0] = '\0';
        return 0u;
    }
    DWORD i = 0u;
    while (src[i] != '\0' && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

INTERNAL void ts_copy_trimmed(char *dst, DWORD cap, const char *src, size_t len) {
    if (!dst || cap == 0u) return;
    size_t start = 0u;
    while (start < len && ts_isspace((BYTE)src[start])) start++;
    size_t end = len;
    while (end > start && ts_isspace((BYTE)src[end - 1u])) end--;
    DWORD i = 0u;
    while (start + i < end && i + 1u < cap) {
        dst[i] = src[start + i];
        i++;
    }
    dst[i] = '\0';
}

INTERNAL BOOL ts_parse_u32_range(const char *s, size_t len, DWORD *out_val) {
    if (!s || len == 0u) return FALSE;
    uint64_t val = 0u;
    for (size_t i = 0u; i < len; i++) {
        BYTE c = (BYTE)s[i];
        if (!ts_isdigit(c)) return FALSE;
        val = val * 10u + (uint64_t)(c - '0');
        if (val > 0xFFFFFFFFULL) return FALSE;
    }
    *out_val = (DWORD)val;
    return TRUE;
}

INTERNAL BOOL ts_parse_bool(const char *s, BYTE *out_val) {
    if (!s || s[0] == '\0') return FALSE;
    if (ts_strieq(s, "true") || ts_streq(s, "1")) {
        *out_val = 1u;
        return TRUE;
    }
    if (ts_strieq(s, "false") || ts_streq(s, "0")) {
        *out_val = 0u;
        return TRUE;
    }
    return FALSE;
}

/* ---- Calendar / Gregorian date math ---- */

WASM_EXPORT BOOL TaskSchd_IsLeapYear(DWORD year) {
    if ((year % 4u) != 0u) return FALSE;
    if ((year % 100u) != 0u) return TRUE;
    return ((year % 400u) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT DWORD TaskSchd_DaysInMonth(DWORD year, DWORD month) {
    static const BYTE kDays[12] = {
        31u, 28u, 31u, 30u, 31u, 30u,
        31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) return 0u;
    if (month == 2u && TaskSchd_IsLeapYear(year)) return 29u;
    return (DWORD)kDays[month - 1u];
}

/* Howard Hinnant's exact civil-to-days conversion (days since 1970-01-01). */
INTERNAL int64_t ts_days_from_civil(int32_t y, uint32_t m, uint32_t d) {
    y -= (m <= 2u) ? 1 : 0;
    int64_t era = (y >= 0 ? y : y - 399) / 400;
    uint32_t yoe = (uint32_t)(y - (int32_t)(era * 400));
    uint32_t doy = (153u * (m + (m > 2u ? (uint32_t)(-3) : 9u)) + 2u) / 5u + d - 1u;
    uint32_t doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
    return era * 146097LL + (int64_t)doe - 719468LL;
}

INTERNAL void ts_civil_from_days(int64_t z, int32_t *out_y, uint32_t *out_m, uint32_t *out_d) {
    z += 719468LL;
    int64_t era = (z >= 0 ? z : z - 146096LL) / 146097LL;
    uint32_t doe = (uint32_t)(z - era * 146097LL);
    uint32_t yoe = (doe - doe / 1460u + doe / 36524u - doe / 146096u) / 365u;
    int64_t y = (int64_t)yoe + era * 400LL;
    uint32_t doy = doe - (365u * yoe + yoe / 4u - yoe / 100u);
    uint32_t mp = (5u * doy + 2u) / 153u;
    uint32_t d = doy - (153u * mp + 2u) / 5u + 1u;
    uint32_t m = mp + (mp < 10u ? 3u : (uint32_t)(-9));
    y += (m <= 2u) ? 1 : 0;
    *out_y = (int32_t)y;
    *out_m = m;
    *out_d = d;
}

/* Returns 0=Sunday, 1=Monday, ..., 6=Saturday. */
WASM_EXPORT DWORD TaskSchd_DayOfWeek(DWORD year, DWORD month, DWORD day) {
    if (year < (DWORD)TS_MIN_YEAR || year > (DWORD)TS_MAX_YEAR) return 0u;
    if (month < 1u || month > 12u) return 0u;
    DWORD dim = TaskSchd_DaysInMonth(year, month);
    if (day < 1u || day > dim) return 0u;
    int64_t days = ts_days_from_civil((int32_t)year, month, day);
    int64_t dow = (days + 4LL) % 7LL;
    if (dow < 0LL) dow += 7LL;
    return (DWORD)dow;
}

WASM_EXPORT int64_t TaskSchd_DateTimeToEpoch(
    DWORD year, DWORD month, DWORD day,
    DWORD hour, DWORD minute, DWORD second
) {
    if (year < (DWORD)TS_MIN_YEAR || year > (DWORD)TS_MAX_YEAR) return TS_NO_TIME;
    if (month < 1u || month > 12u) return TS_NO_TIME;
    DWORD dim = TaskSchd_DaysInMonth(year, month);
    if (day < 1u || day > dim) return TS_NO_TIME;
    if (hour > 23u || minute > 59u || second > 59u) return TS_NO_TIME;
    int64_t days = ts_days_from_civil((int32_t)year, month, day);
    return days * TS_SEC_PER_DAY
        + (int64_t)hour * TS_SEC_PER_HOUR
        + (int64_t)minute * TS_SEC_PER_MIN
        + (int64_t)second;
}

WASM_EXPORT HRESULT TaskSchd_EpochToDateTime(int64_t epoch, int32_t *out_ymd_hms) {
    if (!out_ymd_hms) return E_POINTER;
    int64_t days = epoch / TS_SEC_PER_DAY;
    int64_t rem = epoch % TS_SEC_PER_DAY;
    if (rem < 0LL) {
        rem += TS_SEC_PER_DAY;
        days -= 1LL;
    }
    int32_t y = 0;
    uint32_t m = 0u, d = 0u;
    ts_civil_from_days(days, &y, &m, &d);
    out_ymd_hms[0] = y;
    out_ymd_hms[1] = (int32_t)m;
    out_ymd_hms[2] = (int32_t)d;
    out_ymd_hms[3] = (int32_t)(rem / TS_SEC_PER_HOUR);
    rem %= TS_SEC_PER_HOUR;
    out_ymd_hms[4] = (int32_t)(rem / TS_SEC_PER_MIN);
    out_ymd_hms[5] = (int32_t)(rem % TS_SEC_PER_MIN);
    return S_OK;
}

/* ---- ISO 8601 duration parser & formatter ---- */

/*
 * Parses P[nY][nM][nW][nD][T[nH][nM][nS]] into total seconds.
 * Approximate calendar units match Task Scheduler conventions:
 *   1Y = 365 days, 1M = 30 days, 1W = 7 days, 1D = 86400s.
 * Zero-length "PT0S" is valid (meaning indefinite in Task Scheduler Repetition).
 */
WASM_EXPORT HRESULT TaskSchd_ParseIso8601Duration(const char *s, int64_t *out_seconds) {
    if (!s || !out_seconds) return E_POINTER;
    const char *p = s;
    while (ts_isspace((BYTE)*p)) p++;
    if (*p != 'P' && *p != 'p') return SCHED_E_INVALIDVALUE;
    p++;
    if (*p == '\0') return SCHED_E_INVALIDVALUE;

    BOOL in_time = FALSE;
    BOOL saw_component = FALSE;
    int64_t total = 0LL;

    while (*p != '\0' && !ts_isspace((BYTE)*p)) {
        if (*p == 'T' || *p == 't') {
            if (in_time) return SCHED_E_INVALIDVALUE;
            in_time = TRUE;
            p++;
            if (*p == '\0') return SCHED_E_INVALIDVALUE;
            continue;
        }
        if (!ts_isdigit((BYTE)*p)) return SCHED_E_INVALIDVALUE;

        uint64_t num = 0u;
        while (ts_isdigit((BYTE)*p)) {
            uint64_t d = (uint64_t)((BYTE)*p - '0');
            if (num > (0x7FFFFFFFFFFFFFFFULL - d) / 10u) return SCHED_E_INVALIDVALUE;
            num = num * 10u + d;
            p++;
        }

        BYTE unit = ts_tolower((BYTE)*p);
        if (unit == '\0') return SCHED_E_INVALIDVALUE;
        p++;

        int64_t mult = 0LL;
        if (!in_time) {
            if (unit == 'y')      mult = 365LL * TS_SEC_PER_DAY;
            else if (unit == 'm') mult = 30LL * TS_SEC_PER_DAY;
            else if (unit == 'w') mult = TS_SEC_PER_WEEK;
            else if (unit == 'd') mult = TS_SEC_PER_DAY;
            else return SCHED_E_INVALIDVALUE;
        } else {
            if (unit == 'h')      mult = TS_SEC_PER_HOUR;
            else if (unit == 'm') mult = TS_SEC_PER_MIN;
            else if (unit == 's') mult = 1LL;
            else return SCHED_E_INVALIDVALUE;
        }

        if (mult > 0LL && (int64_t)num > (0x7FFFFFFFFFFFFFFFLL - total) / mult) {
            return SCHED_E_INVALIDVALUE;
        }
        total += (int64_t)num * mult;
        saw_component = TRUE;
    }

    while (ts_isspace((BYTE)*p)) p++;
    if (*p != '\0' || !saw_component) return SCHED_E_INVALIDVALUE;

    *out_seconds = total;
    return S_OK;
}

INTERNAL DWORD ts_append_char(char *buf, DWORD cap, DWORD pos, char c) {
    if (pos + 1u < cap) buf[pos] = c;
    return pos + 1u;
}

INTERNAL DWORD ts_append_u64(char *buf, DWORD cap, DWORD pos, uint64_t val) {
    char tmp[24];
    DWORD n = 0u;
    if (val == 0u) {
        tmp[n++] = '0';
    } else {
        while (val > 0u) {
            tmp[n++] = (char)('0' + (val % 10u));
            val /= 10u;
        }
    }
    while (n > 0u) {
        pos = ts_append_char(buf, cap, pos, tmp[--n]);
    }
    return pos;
}

INTERNAL DWORD ts_append_2d(char *buf, DWORD cap, DWORD pos, DWORD val) {
    pos = ts_append_char(buf, cap, pos, (char)('0' + ((val / 10u) % 10u)));
    pos = ts_append_char(buf, cap, pos, (char)('0' + (val % 10u)));
    return pos;
}

INTERNAL DWORD ts_append_4d(char *buf, DWORD cap, DWORD pos, DWORD val) {
    pos = ts_append_char(buf, cap, pos, (char)('0' + ((val / 1000u) % 10u)));
    pos = ts_append_char(buf, cap, pos, (char)('0' + ((val / 100u) % 10u)));
    pos = ts_append_char(buf, cap, pos, (char)('0' + ((val / 10u) % 10u)));
    pos = ts_append_char(buf, cap, pos, (char)('0' + (val % 10u)));
    return pos;
}

WASM_EXPORT DWORD TaskSchd_FormatIso8601Duration(int64_t seconds, char *out_buf, DWORD out_cap) {
    if (!out_buf || out_cap < 4u || seconds < 0LL) return 0u;
    DWORD pos = 0u;
    pos = ts_append_char(out_buf, out_cap, pos, 'P');
    if (seconds == 0LL) {
        pos = ts_append_char(out_buf, out_cap, pos, 'T');
        pos = ts_append_char(out_buf, out_cap, pos, '0');
        pos = ts_append_char(out_buf, out_cap, pos, 'S');
    } else {
        uint64_t rem = (uint64_t)seconds;
        uint64_t d = rem / (uint64_t)TS_SEC_PER_DAY;
        rem %= (uint64_t)TS_SEC_PER_DAY;
        if (d > 0u) {
            pos = ts_append_u64(out_buf, out_cap, pos, d);
            pos = ts_append_char(out_buf, out_cap, pos, 'D');
        }
        if (rem > 0u) {
            pos = ts_append_char(out_buf, out_cap, pos, 'T');
            uint64_t h = rem / (uint64_t)TS_SEC_PER_HOUR;
            rem %= (uint64_t)TS_SEC_PER_HOUR;
            uint64_t m = rem / (uint64_t)TS_SEC_PER_MIN;
            uint64_t s = rem % (uint64_t)TS_SEC_PER_MIN;
            if (h > 0u) {
                pos = ts_append_u64(out_buf, out_cap, pos, h);
                pos = ts_append_char(out_buf, out_cap, pos, 'H');
            }
            if (m > 0u) {
                pos = ts_append_u64(out_buf, out_cap, pos, m);
                pos = ts_append_char(out_buf, out_cap, pos, 'M');
            }
            if (s > 0u) {
                pos = ts_append_u64(out_buf, out_cap, pos, s);
                pos = ts_append_char(out_buf, out_cap, pos, 'S');
            }
        }
    }
    if (pos >= out_cap) {
        out_buf[out_cap - 1u] = '\0';
        return 0u;
    }
    out_buf[pos] = '\0';
    return pos;
}

/* ---- ISO 8601 timestamp parser & formatter ---- */

INTERNAL BOOL ts_parse_digits(const char *p, DWORD count, DWORD *out_val) {
    DWORD val = 0u;
    for (DWORD i = 0u; i < count; i++) {
        BYTE c = (BYTE)p[i];
        if (!ts_isdigit(c)) return FALSE;
        val = val * 10u + (DWORD)(c - '0');
    }
    *out_val = val;
    return TRUE;
}

/*
 * Parses YYYY-MM-DDTHH:MM:SS[Z|+HH:MM|-HH:MM][.frac] into UTC epoch seconds.
 * Strings without a timezone suffix are treated as UTC.
 */
WASM_EXPORT HRESULT TaskSchd_ParseIso8601Timestamp(const char *s, int64_t *out_epoch) {
    if (!s || !out_epoch) return E_POINTER;
    const char *p = s;
    while (ts_isspace((BYTE)*p)) p++;

    DWORD year = 0u, month = 0u, day = 0u;
    DWORD hour = 0u, minute = 0u, second = 0u;

    if (!ts_parse_digits(p, 4u, &year)) return SCHED_E_INVALIDVALUE;
    p += 4;
    if (*p != '-') return SCHED_E_INVALIDVALUE;
    p++;
    if (!ts_parse_digits(p, 2u, &month)) return SCHED_E_INVALIDVALUE;
    p += 2;
    if (*p != '-') return SCHED_E_INVALIDVALUE;
    p++;
    if (!ts_parse_digits(p, 2u, &day)) return SCHED_E_INVALIDVALUE;
    p += 2;

    if (*p != 'T' && *p != 't') return SCHED_E_INVALIDVALUE;
    p++;
    if (!ts_parse_digits(p, 2u, &hour)) return SCHED_E_INVALIDVALUE;
    p += 2;
    if (*p != ':') return SCHED_E_INVALIDVALUE;
    p++;
    if (!ts_parse_digits(p, 2u, &minute)) return SCHED_E_INVALIDVALUE;
    p += 2;
    if (*p != ':') return SCHED_E_INVALIDVALUE;
    p++;
    if (!ts_parse_digits(p, 2u, &second)) return SCHED_E_INVALIDVALUE;
    p += 2;

    /* Optional fractional seconds */
    if (*p == '.') {
        p++;
        if (!ts_isdigit((BYTE)*p)) return SCHED_E_INVALIDVALUE;
        while (ts_isdigit((BYTE)*p)) p++;
    }

    int64_t tz_offset_sec = 0LL;
    if (*p == 'Z' || *p == 'z') {
        p++;
    } else if (*p == '+' || *p == '-') {
        int64_t sign = (*p == '+') ? 1LL : -1LL;
        p++;
        DWORD tz_h = 0u, tz_m = 0u;
        if (!ts_parse_digits(p, 2u, &tz_h)) return SCHED_E_INVALIDVALUE;
        p += 2;
        if (*p != ':') return SCHED_E_INVALIDVALUE;
        p++;
        if (!ts_parse_digits(p, 2u, &tz_m)) return SCHED_E_INVALIDVALUE;
        p += 2;
        if (tz_h > 23u || tz_m > 59u) return SCHED_E_INVALIDVALUE;
        tz_offset_sec = sign * ((int64_t)tz_h * TS_SEC_PER_HOUR + (int64_t)tz_m * TS_SEC_PER_MIN);
    }

    while (ts_isspace((BYTE)*p)) p++;
    if (*p != '\0') return SCHED_E_INVALIDVALUE;

    int64_t epoch = TaskSchd_DateTimeToEpoch(year, month, day, hour, minute, second);
    if (epoch == TS_NO_TIME) return SCHED_E_INVALIDVALUE;
    /* Convert local time with offset (+HH:MM means local is ahead of UTC) to UTC. */
    *out_epoch = epoch - tz_offset_sec;
    return S_OK;
}

WASM_EXPORT DWORD TaskSchd_FormatIso8601Timestamp(int64_t epoch, char *out_buf, DWORD out_cap) {
    if (!out_buf || out_cap < 21u) return 0u;
    int32_t dt[6];
    if (TaskSchd_EpochToDateTime(epoch, dt) != S_OK) return 0u;
    DWORD pos = 0u;
    pos = ts_append_4d(out_buf, out_cap, pos, (DWORD)dt[0]);
    pos = ts_append_char(out_buf, out_cap, pos, '-');
    pos = ts_append_2d(out_buf, out_cap, pos, (DWORD)dt[1]);
    pos = ts_append_char(out_buf, out_cap, pos, '-');
    pos = ts_append_2d(out_buf, out_cap, pos, (DWORD)dt[2]);
    pos = ts_append_char(out_buf, out_cap, pos, 'T');
    pos = ts_append_2d(out_buf, out_cap, pos, (DWORD)dt[3]);
    pos = ts_append_char(out_buf, out_cap, pos, ':');
    pos = ts_append_2d(out_buf, out_cap, pos, (DWORD)dt[4]);
    pos = ts_append_char(out_buf, out_cap, pos, ':');
    pos = ts_append_2d(out_buf, out_cap, pos, (DWORD)dt[5]);
    pos = ts_append_char(out_buf, out_cap, pos, 'Z');
    out_buf[pos] = '\0';
    return pos;
}

/* ---- Trigger next-run-time calculator ---- */

INTERNAL BOOL ts_check_repetition(
    int64_t occ_start,
    int64_t after_epoch,
    int64_t rep_interval_sec,
    int64_t rep_duration_sec,
    BYTE has_end,
    int64_t end_epoch,
    int64_t *out_next
) {
    if (occ_start > after_epoch) {
        if (has_end && occ_start > end_epoch) return FALSE;
        *out_next = occ_start;
        return TRUE;
    }
    if (rep_interval_sec <= 0LL) return FALSE;

    int64_t elapsed = after_epoch - occ_start;
    int64_t steps = (elapsed / rep_interval_sec) + 1LL;
    int64_t offset = steps * rep_interval_sec;
    if (rep_duration_sec > 0LL && offset > rep_duration_sec) return FALSE;

    int64_t cand = occ_start + offset;
    if (has_end && cand > end_epoch) return FALSE;
    *out_next = cand;
    return TRUE;
}

INTERNAL BOOL ts_match_monthly_day(DWORD year, DWORD month, DWORD day, DWORD days_mask) {
    if (day < 1u || day > 31u) return FALSE;
    if (days_mask & (1u << (day - 1u))) return TRUE;
    if ((days_mask & TS_DAY_LAST) && day == TaskSchd_DaysInMonth(year, month)) return TRUE;
    return FALSE;
}

INTERNAL BOOL ts_match_monthly_dow(
    DWORD year, DWORD month, DWORD day,
    DWORD weeks_mask, DWORD dow_mask
) {
    DWORD dow = TaskSchd_DayOfWeek(year, month, day);
    if ((dow_mask & (1u << dow)) == 0u) return FALSE;
    DWORD week_idx = (day - 1u) / 7u; /* 0..4 */
    if (week_idx < 4u && (weeks_mask & (1u << week_idx))) return TRUE;
    if ((weeks_mask & TS_WEEK_LAST) && (day + 7u > TaskSchd_DaysInMonth(year, month))) return TRUE;
    return FALSE;
}

INTERNAL HRESULT ts_compute_trigger_next_run(
    const TS_TRIGGER *tr,
    int64_t after_epoch,
    int64_t *out_next_epoch
) {
    if (!tr || !out_next_epoch) return E_POINTER;
    if (!tr->enabled) return SCHED_S_TASK_DISABLED;
    if (!tr->has_start) return SCHED_S_TASK_NOT_SCHEDULED;
    if (tr->has_end && tr->end_epoch <= after_epoch) return SCHED_S_TASK_NO_MORE_RUNS;
    if (tr->has_end && tr->end_epoch < tr->start_epoch) return SCHED_S_TASK_NO_MORE_RUNS;

    int64_t start = tr->start_epoch;
    int64_t rep_iv = tr->rep_interval_sec;
    int64_t rep_dur = tr->rep_duration_sec;

    /* For any trigger whose first occurrence is strictly after after_epoch. */
    if (tr->type == TASK_TRIGGER_TIME) {
        int64_t cand = 0LL;
        if (ts_check_repetition(start, after_epoch, rep_iv, rep_dur, tr->has_end, tr->end_epoch, &cand)) {
            *out_next_epoch = cand;
            return S_OK;
        }
        return SCHED_S_TASK_NO_MORE_RUNS;
    }

    int32_t sdt[6];
    if (TaskSchd_EpochToDateTime(start, sdt) != S_OK) return SCHED_E_INVALIDVALUE;
    int64_t start_day = ts_days_from_civil(sdt[0], (uint32_t)sdt[1], (uint32_t)sdt[2]);
    int64_t tod_sec = (int64_t)sdt[3] * TS_SEC_PER_HOUR
        + (int64_t)sdt[4] * TS_SEC_PER_MIN
        + (int64_t)sdt[5];

    if (tr->type == TASK_TRIGGER_DAILY) {
        DWORD iv = tr->interval_days > 0u ? tr->interval_days : 1u;
        int64_t base_day = start_day;
        if (after_epoch >= start) {
            int64_t after_day = (after_epoch >= 0LL)
                ? (after_epoch / TS_SEC_PER_DAY)
                : ((after_epoch - TS_SEC_PER_DAY + 1LL) / TS_SEC_PER_DAY);
            int64_t delta_days = after_day - start_day;
            if (delta_days > 0LL) {
                base_day = start_day + (delta_days / (int64_t)iv) * (int64_t)iv;
            }
        }
        /* Check current slot (for repetition) and next few slots. */
        for (DWORD tries = 0u; tries < 4u; tries++) {
            int64_t occ = base_day * TS_SEC_PER_DAY + tod_sec;
            if (occ >= start) {
                int64_t cand = 0LL;
                if (ts_check_repetition(occ, after_epoch, rep_iv, rep_dur, tr->has_end, tr->end_epoch, &cand)) {
                    *out_next_epoch = cand;
                    return S_OK;
                }
            }
            base_day += (int64_t)iv;
            if (tr->has_end && (base_day * TS_SEC_PER_DAY + tod_sec) > tr->end_epoch) {
                return SCHED_S_TASK_NO_MORE_RUNS;
            }
        }
        return SCHED_S_TASK_NO_MORE_RUNS;
    }

    if (tr->type == TASK_TRIGGER_WEEKLY) {
        DWORD iv_weeks = tr->interval_weeks > 0u ? tr->interval_weeks : 1u;
        DWORD dow_mask = tr->days_of_week & TS_DOW_ALL;
        if (dow_mask == 0u) return SCHED_S_TASK_NO_VALID_TRIGGERS;

        /* Sunday of the week containing start_day. */
        int64_t start_dow = (start_day + 4LL) % 7LL;
        if (start_dow < 0LL) start_dow += 7LL;
        int64_t start_week0 = start_day - start_dow;

        int64_t week0 = start_week0;
        if (after_epoch >= start) {
            int64_t after_day = (after_epoch >= 0LL)
                ? (after_epoch / TS_SEC_PER_DAY)
                : ((after_epoch - TS_SEC_PER_DAY + 1LL) / TS_SEC_PER_DAY);
            int64_t delta_days = after_day - start_week0;
            if (delta_days > 0LL) {
                int64_t week_span = (int64_t)iv_weeks * 7LL;
                week0 = start_week0 + (delta_days / week_span) * week_span;
            }
        }

        for (DWORD w = 0u; w < 3u; w++) {
            for (DWORD d = 0u; d < 7u; d++) {
                if ((dow_mask & (1u << d)) == 0u) continue;
                int64_t occ_day = week0 + (int64_t)d;
                int64_t occ = occ_day * TS_SEC_PER_DAY + tod_sec;
                if (occ < start) continue;
                if (tr->has_end && occ > tr->end_epoch) return SCHED_S_TASK_NO_MORE_RUNS;
                int64_t cand = 0LL;
                if (ts_check_repetition(occ, after_epoch, rep_iv, rep_dur, tr->has_end, tr->end_epoch, &cand)) {
                    *out_next_epoch = cand;
                    return S_OK;
                }
            }
            week0 += (int64_t)iv_weeks * 7LL;
        }
        return SCHED_S_TASK_NO_MORE_RUNS;
    }

    if (tr->type == TASK_TRIGGER_MONTHLY || tr->type == TASK_TRIGGER_MONTHLYDOW) {
        DWORD months_mask = tr->months_of_year & TS_MONTH_ALL;
        if (months_mask == 0u) return SCHED_S_TASK_NO_VALID_TRIGGERS;
        if (tr->type == TASK_TRIGGER_MONTHLY && tr->days_of_month == 0u) {
            return SCHED_S_TASK_NO_VALID_TRIGGERS;
        }
        if (tr->type == TASK_TRIGGER_MONTHLYDOW &&
            ((tr->weeks_of_month & TS_WEEK_ALL) == 0u || (tr->days_of_week & TS_DOW_ALL) == 0u)) {
            return SCHED_S_TASK_NO_VALID_TRIGGERS;
        }

        int32_t adt[6];
        int64_t scan_base = (after_epoch >= start) ? after_epoch : start;
        if (TaskSchd_EpochToDateTime(scan_base, adt) != S_OK) return SCHED_E_INVALIDVALUE;

        DWORD cur_y = (DWORD)adt[0];
        DWORD cur_m = (DWORD)adt[1];
        /* Scan up to 8 years (96 months) to handle Feb 29 leap years cleanly. */
        for (DWORD m_step = 0u; m_step < 97u; m_step++) {
            if (cur_y > (DWORD)TS_MAX_YEAR) return SCHED_S_TASK_NO_MORE_RUNS;
            if (months_mask & (1u << (cur_m - 1u))) {
                DWORD dim = TaskSchd_DaysInMonth(cur_y, cur_m);
                for (DWORD d = 1u; d <= dim; d++) {
                    BOOL match = (tr->type == TASK_TRIGGER_MONTHLY)
                        ? ts_match_monthly_day(cur_y, cur_m, d, tr->days_of_month)
                        : ts_match_monthly_dow(cur_y, cur_m, d, tr->weeks_of_month, tr->days_of_week);
                    if (!match) continue;
                    int64_t occ = ts_days_from_civil((int32_t)cur_y, cur_m, d) * TS_SEC_PER_DAY + tod_sec;
                    if (occ < start) continue;
                    if (tr->has_end && occ > tr->end_epoch) return SCHED_S_TASK_NO_MORE_RUNS;
                    int64_t cand = 0LL;
                    if (ts_check_repetition(occ, after_epoch, rep_iv, rep_dur, tr->has_end, tr->end_epoch, &cand)) {
                        *out_next_epoch = cand;
                        return S_OK;
                    }
                }
            }
            cur_m++;
            if (cur_m > 12u) {
                cur_m = 1u;
                cur_y++;
            }
        }
        return SCHED_S_TASK_NO_MORE_RUNS;
    }

    /* Non-time triggers (Boot, Logon, Idle, Event, Registration, SessionStateChange). */
    return SCHED_S_TASK_NOT_SCHEDULED;
}

/*
 * Direct JS/WASM-callable next-run-time calculator for Time/Daily/Weekly/Monthly/MonthlyDOW.
 * Returns S_OK and writes *out_next_epoch on match, or SCHED_S_TASK_NO_MORE_RUNS / error.
 */
WASM_EXPORT HRESULT TaskSchd_ComputeNextRunTime(
    DWORD trigger_type,
    int64_t start_epoch,
    BYTE has_end,
    int64_t end_epoch,
    DWORD interval,
    DWORD mask_primary,
    DWORD mask_secondary,
    DWORD mask_tertiary,
    int64_t rep_interval_sec,
    int64_t rep_duration_sec,
    int64_t after_epoch,
    int64_t *out_next_epoch
) {
    if (!out_next_epoch) return E_POINTER;
    TS_TRIGGER tr;
    ts_memset(&tr, 0, sizeof(tr));
    tr.type = trigger_type;
    tr.enabled = 1u;
    tr.has_start = 1u;
    tr.start_epoch = start_epoch;
    tr.has_end = has_end ? 1u : 0u;
    tr.end_epoch = end_epoch;
    tr.interval_days = interval > 0u ? interval : 1u;
    tr.interval_weeks = interval > 0u ? interval : 1u;
    tr.rep_interval_sec = rep_interval_sec;
    tr.rep_duration_sec = rep_duration_sec;

    if (trigger_type == TASK_TRIGGER_WEEKLY) {
        tr.days_of_week = mask_primary;
    } else if (trigger_type == TASK_TRIGGER_MONTHLY) {
        tr.days_of_month = mask_primary;
        tr.months_of_year = mask_secondary;
    } else if (trigger_type == TASK_TRIGGER_MONTHLYDOW) {
        tr.weeks_of_month = mask_primary;
        tr.days_of_week = mask_secondary;
        tr.months_of_year = mask_tertiary;
    }
    return ts_compute_trigger_next_run(&tr, after_epoch, out_next_epoch);
}

/* ---- Streaming MS-TSCH XML parser & validator ---- */

typedef struct TS_XML_CURSOR {
    const char *src;
    DWORD       len;
    DWORD       pos;
    HRESULT     err;
} TS_XML_CURSOR;

INTERNAL void ts_xml_skip_ws(TS_XML_CURSOR *c) {
    while (c->pos < c->len && ts_isspace((BYTE)c->src[c->pos])) c->pos++;
}

INTERNAL BOOL ts_xml_starts_with(const TS_XML_CURSOR *c, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (c->pos + i >= c->len || c->src[c->pos + i] != lit[i]) return FALSE;
        i++;
    }
    return TRUE;
}

INTERNAL void ts_xml_skip_ws_and_misc(TS_XML_CURSOR *c) {
    for (;;) {
        ts_xml_skip_ws(c);
        if (ts_xml_starts_with(c, "<?")) {
            c->pos += 2u;
            while (c->pos + 1u < c->len && !(c->src[c->pos] == '?' && c->src[c->pos + 1u] == '>')) {
                c->pos++;
            }
            if (c->pos + 1u >= c->len) {
                c->err = SCHED_E_MALFORMEDXML;
                return;
            }
            c->pos += 2u;
            continue;
        }
        if (ts_xml_starts_with(c, "<!--")) {
            c->pos += 4u;
            while (c->pos + 2u < c->len &&
                   !(c->src[c->pos] == '-' && c->src[c->pos + 1u] == '-' && c->src[c->pos + 2u] == '>')) {
                c->pos++;
            }
            if (c->pos + 2u >= c->len) {
                c->err = SCHED_E_MALFORMEDXML;
                return;
            }
            c->pos += 3u;
            continue;
        }
        break;
    }
}

INTERNAL BOOL ts_xml_parse_name(TS_XML_CURSOR *c, const char **out_ptr, DWORD *out_len) {
    DWORD start = c->pos;
    while (c->pos < c->len && ts_is_name_char((BYTE)c->src[c->pos])) c->pos++;
    if (c->pos == start) {
        c->err = SCHED_E_MALFORMEDXML;
        return FALSE;
    }
    *out_ptr = c->src + start;
    *out_len = c->pos - start;
    return TRUE;
}

/* Strips optional namespace prefix (e.g. "ns:Task" -> "Task"). */
INTERNAL void ts_xml_local_name(const char *name, DWORD len, const char **out_ptr, DWORD *out_len) {
    for (DWORD i = 0u; i < len; i++) {
        if (name[i] == ':') {
            *out_ptr = name + i + 1u;
            *out_len = len - (i + 1u);
            return;
        }
    }
    *out_ptr = name;
    *out_len = len;
}

INTERNAL DWORD ts_xml_unescape_into(const char *src, DWORD len, char *dst, DWORD cap) {
    if (!dst || cap == 0u) return 0u;
    DWORD i = 0u;
    DWORD o = 0u;
    while (i < len && o + 1u < cap) {
        if (src[i] == '&') {
            DWORD semi = i + 1u;
            while (semi < len && src[semi] != ';' && semi - i < 12u) semi++;
            if (semi < len && src[semi] == ';') {
                const char *ent = src + i + 1u;
                DWORD elen = semi - (i + 1u);
                if (ts_streq_n(ent, elen, "amp"))       { dst[o++] = '&';  i = semi + 1u; continue; }
                if (ts_streq_n(ent, elen, "lt"))        { dst[o++] = '<';  i = semi + 1u; continue; }
                if (ts_streq_n(ent, elen, "gt"))        { dst[o++] = '>';  i = semi + 1u; continue; }
                if (ts_streq_n(ent, elen, "quot"))      { dst[o++] = '"';  i = semi + 1u; continue; }
                if (ts_streq_n(ent, elen, "apos"))      { dst[o++] = '\''; i = semi + 1u; continue; }
            }
        }
        dst[o++] = src[i++];
    }
    dst[o] = '\0';
    return o;
}

INTERNAL void ts_xml_unescape_trimmed(const char *src, DWORD len, char *dst, DWORD cap) {
    DWORD start = 0u;
    while (start < len && ts_isspace((BYTE)src[start])) start++;
    DWORD end = len;
    while (end > start && ts_isspace((BYTE)src[end - 1u])) end--;
    ts_xml_unescape_into(src + start, end - start, dst, cap);
}

INTERNAL DWORD ts_map_day_name(const char *name) {
    if (ts_strieq(name, "Sunday"))    return TS_DOW_SUNDAY;
    if (ts_strieq(name, "Monday"))    return TS_DOW_MONDAY;
    if (ts_strieq(name, "Tuesday"))   return TS_DOW_TUESDAY;
    if (ts_strieq(name, "Wednesday")) return TS_DOW_WEDNESDAY;
    if (ts_strieq(name, "Thursday"))  return TS_DOW_THURSDAY;
    if (ts_strieq(name, "Friday"))    return TS_DOW_FRIDAY;
    if (ts_strieq(name, "Saturday"))  return TS_DOW_SATURDAY;
    return 0u;
}

INTERNAL DWORD ts_map_month_name(const char *name) {
    if (ts_strieq(name, "January"))   return (1u << 0);
    if (ts_strieq(name, "February"))  return (1u << 1);
    if (ts_strieq(name, "March"))     return (1u << 2);
    if (ts_strieq(name, "April"))     return (1u << 3);
    if (ts_strieq(name, "May"))       return (1u << 4);
    if (ts_strieq(name, "June"))      return (1u << 5);
    if (ts_strieq(name, "July"))      return (1u << 6);
    if (ts_strieq(name, "August"))    return (1u << 7);
    if (ts_strieq(name, "September")) return (1u << 8);
    if (ts_strieq(name, "October"))   return (1u << 9);
    if (ts_strieq(name, "November"))  return (1u << 10);
    if (ts_strieq(name, "December"))  return (1u << 11);
    return 0u;
}

INTERNAL DWORD ts_map_week_name(const char *name) {
    if (ts_streq(name, "1"))    return TS_WEEK_FIRST;
    if (ts_streq(name, "2"))    return TS_WEEK_SECOND;
    if (ts_streq(name, "3"))    return TS_WEEK_THIRD;
    if (ts_streq(name, "4"))    return TS_WEEK_FOURTH;
    if (ts_strieq(name, "Last")) return TS_WEEK_LAST;
    return 0u;
}

INTERNAL DWORD ts_map_logon_type(const char *s, BOOL *ok) {
    *ok = TRUE;
    if (ts_strieq(s, "None"))                         return TASK_LOGON_NONE;
    if (ts_strieq(s, "Password"))                     return TASK_LOGON_PASSWORD;
    if (ts_strieq(s, "S4U"))                          return TASK_LOGON_S4U;
    if (ts_strieq(s, "InteractiveToken"))             return TASK_LOGON_INTERACTIVE_TOKEN;
    if (ts_strieq(s, "Group"))                        return TASK_LOGON_GROUP;
    if (ts_strieq(s, "ServiceAccount"))               return TASK_LOGON_SERVICE_ACCOUNT;
    if (ts_strieq(s, "InteractiveTokenOrPassword"))   return TASK_LOGON_INTERACTIVE_TOKEN_OR_PWD;
    *ok = FALSE;
    return 0u;
}

typedef struct TS_PARSE_CTX {
    TS_TASK_DEF *def;
    const char  *stack[TS_MAX_XML_DEPTH];
    DWORD        stack_len[TS_MAX_XML_DEPTH];
    DWORD        depth;
    int32_t      cur_trigger_idx;
    int32_t      cur_action_idx;
    BYTE         in_repetition;
    BYTE         in_sched_by_day;
    BYTE         in_sched_by_week;
    BYTE         in_sched_by_month;
    BYTE         in_sched_by_month_dow;
    BYTE         in_days_of_week;
    BYTE         in_days_of_month;
    BYTE         in_weeks;
    BYTE         in_months;
    BYTE         in_principal;
    BYTE         in_reg_info;
    BYTE         in_settings;
    BYTE         in_actions;
    BYTE         in_triggers;
} TS_PARSE_CTX;

INTERNAL BOOL ts_ctx_parent_is(const TS_PARSE_CTX *ctx, const char *name) {
    if (ctx->depth < 2u) return FALSE;
    return ts_streq_n(ctx->stack[ctx->depth - 2u], ctx->stack_len[ctx->depth - 2u], name);
}

INTERNAL void ts_apply_xml_attr(
    TS_PARSE_CTX *ctx,
    const char *elem_local, DWORD elem_len,
    const char *attr_name, DWORD attr_len,
    const char *val_raw, DWORD val_len,
    TS_XML_CURSOR *c
) {
    char val[TS_MAX_TEXT];
    ts_xml_unescape_trimmed(val_raw, val_len, val, sizeof(val));

    if (ts_streq_n(elem_local, elem_len, "Task")) {
        if (ts_streq_n(attr_name, attr_len, "version")) {
            ts_strncpy_z(ctx->def->schema_version, sizeof(ctx->def->schema_version), val);
        } else if (ts_streq_n(attr_name, attr_len, "xmlns")) {
            if (!ts_streq(val, TASK_XML_NS)) {
                c->err = SCHED_E_INVALID_TASK;
            }
        }
        return;
    }

    if (ctx->cur_trigger_idx >= 0 && ts_streq_n(attr_name, attr_len, "id")) {
        TS_TRIGGER *tr = &ctx->def->triggers[ctx->cur_trigger_idx];
        ts_strncpy_z(tr->id, sizeof(tr->id), val);
    }
    if (ctx->cur_action_idx >= 0 && ts_streq_n(attr_name, attr_len, "id")) {
        TS_ACTION *ac = &ctx->def->actions[ctx->cur_action_idx];
        ts_strncpy_z(ac->id, sizeof(ac->id), val);
    }
    (void)ctx->in_principal;
}

INTERNAL void ts_apply_xml_text(
    TS_PARSE_CTX *ctx,
    const char *elem_local, DWORD elem_len,
    const char *text_raw, DWORD text_len,
    TS_XML_CURSOR *c
) {
    char text[TS_MAX_TEXT];
    ts_xml_unescape_trimmed(text_raw, text_len, text, sizeof(text));
    if (text[0] == '\0') return;

    TS_TASK_DEF *d = ctx->def;

    if (ctx->in_reg_info && ts_ctx_parent_is(ctx, "RegistrationInfo")) {
        if (ts_streq_n(elem_local, elem_len, "Author"))      ts_strncpy_z(d->author, sizeof(d->author), text);
        else if (ts_streq_n(elem_local, elem_len, "Description")) ts_strncpy_z(d->description, sizeof(d->description), text);
        else if (ts_streq_n(elem_local, elem_len, "URI"))    ts_strncpy_z(d->uri, sizeof(d->uri), text);
        return;
    }

    if (ctx->in_principal && ts_ctx_parent_is(ctx, "Principal")) {
        if (ts_streq_n(elem_local, elem_len, "UserId")) {
            ts_strncpy_z(d->user_id, sizeof(d->user_id), text);
        } else if (ts_streq_n(elem_local, elem_len, "LogonType")) {
            BOOL ok = FALSE;
            d->logon_type = ts_map_logon_type(text, &ok);
            if (!ok) c->err = SCHED_E_INVALIDVALUE;
        } else if (ts_streq_n(elem_local, elem_len, "RunLevel")) {
            if (ts_strieq(text, "LeastPrivilege"))     d->run_level = TASK_RUNLEVEL_LUA;
            else if (ts_strieq(text, "HighestAvailable")) d->run_level = TASK_RUNLEVEL_HIGHEST;
            else c->err = SCHED_E_INVALIDVALUE;
        }
        return;
    }

    if (ctx->in_settings && ts_ctx_parent_is(ctx, "Settings")) {
        BYTE b = 0u;
        if (ts_streq_n(elem_local, elem_len, "Enabled")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->enabled = b;
        } else if (ts_streq_n(elem_local, elem_len, "Hidden")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->hidden = b;
        } else if (ts_streq_n(elem_local, elem_len, "DisallowStartIfOnBatteries")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->disallow_on_batteries = b;
        } else if (ts_streq_n(elem_local, elem_len, "StopIfGoingOnBatteries")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->stop_on_batteries = b;
        } else if (ts_streq_n(elem_local, elem_len, "StartWhenAvailable")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->start_when_available = b;
        } else if (ts_streq_n(elem_local, elem_len, "WakeToRun")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->wake_to_run = b;
        } else if (ts_streq_n(elem_local, elem_len, "RunOnlyIfNetworkAvailable")) {
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else d->run_only_if_network = b;
        } else if (ts_streq_n(elem_local, elem_len, "Priority")) {
            DWORD prio = 0u;
            if (!ts_parse_u32_range(text, ts_strlen(text), &prio) || prio > 10u) c->err = SCHED_E_INVALIDVALUE;
            else d->priority = prio;
        } else if (ts_streq_n(elem_local, elem_len, "ExecutionTimeLimit")) {
            int64_t sec = 0LL;
            if (TaskSchd_ParseIso8601Duration(text, &sec) != S_OK) c->err = SCHED_E_INVALIDVALUE;
            else d->exec_time_limit_sec = sec;
        } else if (ts_streq_n(elem_local, elem_len, "MultipleInstancesPolicy")) {
            if (ts_strieq(text, "Parallel"))          d->multiple_instances = TASK_INSTANCES_PARALLEL;
            else if (ts_strieq(text, "Queue"))        d->multiple_instances = TASK_INSTANCES_QUEUE;
            else if (ts_strieq(text, "IgnoreNew"))    d->multiple_instances = TASK_INSTANCES_IGNORE_NEW;
            else if (ts_strieq(text, "StopExisting")) d->multiple_instances = TASK_INSTANCES_STOP_EXISTING;
            else c->err = SCHED_E_INVALIDVALUE;
        }
        return;
    }

    if (ctx->cur_trigger_idx >= 0) {
        TS_TRIGGER *tr = &d->triggers[ctx->cur_trigger_idx];
        if (ctx->in_repetition && ts_ctx_parent_is(ctx, "Repetition")) {
            int64_t sec = 0LL;
            if (ts_streq_n(elem_local, elem_len, "Interval")) {
                if (TaskSchd_ParseIso8601Duration(text, &sec) != S_OK || sec <= 0LL) c->err = SCHED_E_INVALIDVALUE;
                else tr->rep_interval_sec = sec;
            } else if (ts_streq_n(elem_local, elem_len, "Duration")) {
                if (TaskSchd_ParseIso8601Duration(text, &sec) != S_OK) c->err = SCHED_E_INVALIDVALUE;
                else tr->rep_duration_sec = sec;
            }
            return;
        }
        if (ctx->in_sched_by_day && ts_streq_n(elem_local, elem_len, "DaysInterval")) {
            DWORD iv = 0u;
            if (!ts_parse_u32_range(text, ts_strlen(text), &iv) || iv < 1u || iv > 365u) {
                c->err = SCHED_E_INVALIDVALUE;
            } else {
                tr->interval_days = iv;
            }
            return;
        }
        if (ctx->in_sched_by_week && ts_streq_n(elem_local, elem_len, "WeeksInterval")) {
            DWORD iv = 0u;
            if (!ts_parse_u32_range(text, ts_strlen(text), &iv) || iv < 1u || iv > 52u) {
                c->err = SCHED_E_INVALIDVALUE;
            } else {
                tr->interval_weeks = iv;
            }
            return;
        }
        if (ctx->in_days_of_month && ts_streq_n(elem_local, elem_len, "Day")) {
            if (ts_strieq(text, "Last")) {
                tr->days_of_month |= TS_DAY_LAST;
            } else {
                DWORD day = 0u;
                if (!ts_parse_u32_range(text, ts_strlen(text), &day) || day < 1u || day > 31u) {
                    c->err = SCHED_E_INVALIDVALUE;
                } else {
                    tr->days_of_month |= (1u << (day - 1u));
                }
            }
            return;
        }
        if (ctx->in_weeks && ts_streq_n(elem_local, elem_len, "Week")) {
            DWORD w = ts_map_week_name(text);
            if (w == 0u) c->err = SCHED_E_INVALIDVALUE;
            else tr->weeks_of_month |= w;
            return;
        }
        if (ts_streq_n(elem_local, elem_len, "StartBoundary")) {
            int64_t ep = 0LL;
            if (TaskSchd_ParseIso8601Timestamp(text, &ep) != S_OK) c->err = SCHED_E_INVALIDVALUE;
            else { tr->has_start = 1u; tr->start_epoch = ep; }
            return;
        }
        if (ts_streq_n(elem_local, elem_len, "EndBoundary")) {
            int64_t ep = 0LL;
            if (TaskSchd_ParseIso8601Timestamp(text, &ep) != S_OK) c->err = SCHED_E_INVALIDVALUE;
            else { tr->has_end = 1u; tr->end_epoch = ep; }
            return;
        }
        if (ts_streq_n(elem_local, elem_len, "Enabled")) {
            BYTE b = 0u;
            if (!ts_parse_bool(text, &b)) c->err = SCHED_E_INVALIDVALUE;
            else tr->enabled = b;
            return;
        }
    }

    if (ctx->cur_action_idx >= 0) {
        TS_ACTION *ac = &d->actions[ctx->cur_action_idx];
        if (ac->type == TASK_ACTION_EXEC) {
            if (ts_streq_n(elem_local, elem_len, "Command"))          ts_strncpy_z(ac->command, sizeof(ac->command), text);
            else if (ts_streq_n(elem_local, elem_len, "Arguments"))   ts_strncpy_z(ac->arguments, sizeof(ac->arguments), text);
            else if (ts_streq_n(elem_local, elem_len, "WorkingDirectory")) ts_strncpy_z(ac->working_dir, sizeof(ac->working_dir), text);
        } else if (ac->type == TASK_ACTION_COM_HANDLER) {
            if (ts_streq_n(elem_local, elem_len, "ClassId"))          ts_strncpy_z(ac->class_id, sizeof(ac->class_id), text);
            else if (ts_streq_n(elem_local, elem_len, "Data"))        ts_strncpy_z(ac->data, sizeof(ac->data), text);
        }
    }
}

INTERNAL void ts_ctx_enter_elem(TS_PARSE_CTX *ctx, const char *local, DWORD len, TS_XML_CURSOR *c) {
    TS_TASK_DEF *d = ctx->def;

    if (ctx->depth == 1u) {
        if (!ts_streq_n(local, len, "Task")) {
            c->err = SCHED_E_INVALID_TASK;
        }
        return;
    }

    if (ctx->depth == 2u) {
        if (ts_streq_n(local, len, "RegistrationInfo")) { ctx->in_reg_info = 1u; d->has_registration = 1u; }
        else if (ts_streq_n(local, len, "Triggers"))    { ctx->in_triggers = 1u; }
        else if (ts_streq_n(local, len, "Principals"))  { d->has_principals = 1u; }
        else if (ts_streq_n(local, len, "Settings"))    { ctx->in_settings = 1u; d->has_settings = 1u; }
        else if (ts_streq_n(local, len, "Actions"))     { ctx->in_actions = 1u; d->has_actions = 1u; }
        return;
    }

    if (ts_streq_n(local, len, "Principal")) {
        ctx->in_principal = 1u;
        return;
    }

    if (ctx->in_triggers && ctx->cur_trigger_idx < 0) {
        DWORD ttype = 0xFFFFFFFFu;
        if (ts_streq_n(local, len, "TimeTrigger"))                    ttype = TASK_TRIGGER_TIME;
        else if (ts_streq_n(local, len, "CalendarTrigger"))           ttype = TASK_TRIGGER_DAILY;
        else if (ts_streq_n(local, len, "BootTrigger"))               ttype = TASK_TRIGGER_BOOT;
        else if (ts_streq_n(local, len, "LogonTrigger"))              ttype = TASK_TRIGGER_LOGON;
        else if (ts_streq_n(local, len, "IdleTrigger"))               ttype = TASK_TRIGGER_IDLE;
        else if (ts_streq_n(local, len, "EventTrigger"))              ttype = TASK_TRIGGER_EVENT;
        else if (ts_streq_n(local, len, "RegistrationTrigger"))       ttype = TASK_TRIGGER_REGISTRATION;
        else if (ts_streq_n(local, len, "SessionStateChangeTrigger")) ttype = TASK_TRIGGER_SESSION_STATE_CHANGE;
        if (ttype != 0xFFFFFFFFu) {
            if (d->trigger_count >= TS_MAX_TRIGGERS) {
                c->err = SCHED_E_TOO_MANY_NODES;
                return;
            }
            ctx->cur_trigger_idx = (int32_t)d->trigger_count++;
            TS_TRIGGER *tr = &d->triggers[ctx->cur_trigger_idx];
            ts_memset(tr, 0, sizeof(*tr));
            tr->type = ttype;
            tr->enabled = 1u;
            tr->interval_days = 1u;
            tr->interval_weeks = 1u;
            return;
        }
    }

    if (ctx->cur_trigger_idx >= 0) {
        TS_TRIGGER *tr = &d->triggers[ctx->cur_trigger_idx];
        if (ts_streq_n(local, len, "Repetition")) {
            ctx->in_repetition = 1u;
        } else if (ts_streq_n(local, len, "ScheduleByDay")) {
            ctx->in_sched_by_day = 1u;
            tr->type = TASK_TRIGGER_DAILY;
            tr->interval_days = 1u;
        } else if (ts_streq_n(local, len, "ScheduleByWeek")) {
            ctx->in_sched_by_week = 1u;
            tr->type = TASK_TRIGGER_WEEKLY;
            tr->interval_weeks = 1u;
        } else if (ts_streq_n(local, len, "ScheduleByMonth")) {
            ctx->in_sched_by_month = 1u;
            tr->type = TASK_TRIGGER_MONTHLY;
        } else if (ts_streq_n(local, len, "ScheduleByMonthDayOfWeek")) {
            ctx->in_sched_by_month_dow = 1u;
            tr->type = TASK_TRIGGER_MONTHLYDOW;
        } else if (ts_streq_n(local, len, "DaysOfWeek")) {
            ctx->in_days_of_week = 1u;
        } else if (ts_streq_n(local, len, "DaysOfMonth")) {
            ctx->in_days_of_month = 1u;
        } else if (ts_streq_n(local, len, "Weeks")) {
            ctx->in_weeks = 1u;
        } else if (ts_streq_n(local, len, "Months")) {
            ctx->in_months = 1u;
        } else if (ctx->in_days_of_week) {
            char tmp[32];
            ts_xml_unescape_trimmed(local, len, tmp, sizeof(tmp));
            DWORD bit = ts_map_day_name(tmp);
            if (bit == 0u) c->err = SCHED_E_INVALIDVALUE;
            else tr->days_of_week |= bit;
        } else if (ctx->in_months) {
            char tmp[32];
            ts_xml_unescape_trimmed(local, len, tmp, sizeof(tmp));
            DWORD bit = ts_map_month_name(tmp);
            if (bit == 0u) c->err = SCHED_E_INVALIDVALUE;
            else tr->months_of_year |= bit;
        }
        return;
    }

    if (ctx->in_actions && ctx->cur_action_idx < 0) {
        DWORD atype = 0xFFFFFFFFu;
        if (ts_streq_n(local, len, "Exec"))             atype = TASK_ACTION_EXEC;
        else if (ts_streq_n(local, len, "ComHandler"))  atype = TASK_ACTION_COM_HANDLER;
        else if (ts_streq_n(local, len, "SendEmail"))   atype = TASK_ACTION_SEND_EMAIL;
        else if (ts_streq_n(local, len, "ShowMessage")) atype = TASK_ACTION_SHOW_MESSAGE;
        if (atype != 0xFFFFFFFFu) {
            if (d->action_count >= TS_MAX_ACTIONS) {
                c->err = SCHED_E_TOO_MANY_NODES;
                return;
            }
            ctx->cur_action_idx = (int32_t)d->action_count++;
            TS_ACTION *ac = &d->actions[ctx->cur_action_idx];
            ts_memset(ac, 0, sizeof(*ac));
            ac->type = atype;
        }
    }
}

INTERNAL void ts_ctx_leave_elem(TS_PARSE_CTX *ctx, const char *local, DWORD len) {
    if (ctx->depth == 2u) {
        if (ts_streq_n(local, len, "RegistrationInfo")) ctx->in_reg_info = 0u;
        else if (ts_streq_n(local, len, "Triggers"))    ctx->in_triggers = 0u;
        else if (ts_streq_n(local, len, "Settings"))    ctx->in_settings = 0u;
        else if (ts_streq_n(local, len, "Actions"))     ctx->in_actions = 0u;
        return;
    }
    if (ts_streq_n(local, len, "Principal")) { ctx->in_principal = 0u; return; }
    if (ctx->cur_trigger_idx >= 0) {
        if (ts_streq_n(local, len, "Repetition"))               { ctx->in_repetition = 0u; return; }
        if (ts_streq_n(local, len, "ScheduleByDay"))            { ctx->in_sched_by_day = 0u; return; }
        if (ts_streq_n(local, len, "ScheduleByWeek"))           { ctx->in_sched_by_week = 0u; return; }
        if (ts_streq_n(local, len, "ScheduleByMonth"))          { ctx->in_sched_by_month = 0u; return; }
        if (ts_streq_n(local, len, "ScheduleByMonthDayOfWeek")) { ctx->in_sched_by_month_dow = 0u; return; }
        if (ts_streq_n(local, len, "DaysOfWeek"))               { ctx->in_days_of_week = 0u; return; }
        if (ts_streq_n(local, len, "DaysOfMonth"))              { ctx->in_days_of_month = 0u; return; }
        if (ts_streq_n(local, len, "Weeks"))                    { ctx->in_weeks = 0u; return; }
        if (ts_streq_n(local, len, "Months"))                   { ctx->in_months = 0u; return; }
        if (ts_streq_n(local, len, "TimeTrigger") ||
            ts_streq_n(local, len, "CalendarTrigger") ||
            ts_streq_n(local, len, "BootTrigger") ||
            ts_streq_n(local, len, "LogonTrigger") ||
            ts_streq_n(local, len, "IdleTrigger") ||
            ts_streq_n(local, len, "EventTrigger") ||
            ts_streq_n(local, len, "RegistrationTrigger") ||
            ts_streq_n(local, len, "SessionStateChangeTrigger")) {
            ctx->cur_trigger_idx = -1;
            return;
        }
    }
    if (ctx->cur_action_idx >= 0) {
        if (ts_streq_n(local, len, "Exec") ||
            ts_streq_n(local, len, "ComHandler") ||
            ts_streq_n(local, len, "SendEmail") ||
            ts_streq_n(local, len, "ShowMessage")) {
            ctx->cur_action_idx = -1;
        }
    }
}

INTERNAL BOOL ts_parse_xml_element(TS_XML_CURSOR *c, TS_PARSE_CTX *ctx) {
    ts_xml_skip_ws_and_misc(c);
    if (c->err != S_OK) return FALSE;
    if (c->pos >= c->len || c->src[c->pos] != '<') {
        c->err = SCHED_E_MALFORMEDXML;
        return FALSE;
    }
    c->pos++;

    const char *full_name = NULL;
    DWORD full_len = 0u;
    if (!ts_xml_parse_name(c, &full_name, &full_len)) return FALSE;

    const char *local = NULL;
    DWORD local_len = 0u;
    ts_xml_local_name(full_name, full_len, &local, &local_len);

    if (ctx->depth >= TS_MAX_XML_DEPTH) {
        c->err = SCHED_E_TOO_MANY_NODES;
        return FALSE;
    }
    ctx->stack[ctx->depth] = local;
    ctx->stack_len[ctx->depth] = local_len;
    ctx->depth++;

    ts_ctx_enter_elem(ctx, local, local_len, c);
    if (c->err != S_OK) return FALSE;

    BOOL self_closing = FALSE;
    for (;;) {
        ts_xml_skip_ws(c);
        if (c->pos >= c->len) {
            c->err = SCHED_E_MALFORMEDXML;
            return FALSE;
        }
        if (ts_xml_starts_with(c, "/>")) {
            c->pos += 2u;
            self_closing = TRUE;
            break;
        }
        if (c->src[c->pos] == '>') {
            c->pos++;
            break;
        }
        const char *aname = NULL;
        DWORD alen = 0u;
        if (!ts_xml_parse_name(c, &aname, &alen)) return FALSE;
        ts_xml_skip_ws(c);
        if (c->pos >= c->len || c->src[c->pos] != '=') {
            c->err = SCHED_E_MALFORMEDXML;
            return FALSE;
        }
        c->pos++;
        ts_xml_skip_ws(c);
        if (c->pos >= c->len || (c->src[c->pos] != '"' && c->src[c->pos] != '\'')) {
            c->err = SCHED_E_MALFORMEDXML;
            return FALSE;
        }
        char quote = c->src[c->pos++];
        DWORD vstart = c->pos;
        while (c->pos < c->len && c->src[c->pos] != quote) c->pos++;
        if (c->pos >= c->len) {
            c->err = SCHED_E_MALFORMEDXML;
            return FALSE;
        }
        ts_apply_xml_attr(ctx, local, local_len, aname, alen, c->src + vstart, c->pos - vstart, c);
        c->pos++;
        if (c->err != S_OK) return FALSE;
    }

    if (!self_closing) {
        for (;;) {
            if (c->pos >= c->len) {
                c->err = SCHED_E_MALFORMEDXML;
                return FALSE;
            }
            if (ts_xml_starts_with(c, "</")) {
                c->pos += 2u;
                const char *cname = NULL;
                DWORD clen = 0u;
                if (!ts_xml_parse_name(c, &cname, &clen)) return FALSE;
                ts_xml_skip_ws(c);
                if (c->pos >= c->len || c->src[c->pos] != '>') {
                    c->err = SCHED_E_MALFORMEDXML;
                    return FALSE;
                }
                c->pos++;
                if (clen != full_len) {
                    c->err = SCHED_E_MALFORMEDXML;
                    return FALSE;
                }
                for (DWORD i = 0u; i < clen; i++) {
                    if (cname[i] != full_name[i]) {
                        c->err = SCHED_E_MALFORMEDXML;
                        return FALSE;
                    }
                }
                break;
            }
            if (ts_xml_starts_with(c, "<!--")) {
                ts_xml_skip_ws_and_misc(c);
                if (c->err != S_OK) return FALSE;
                continue;
            }
            if (c->src[c->pos] == '<') {
                if (!ts_parse_xml_element(c, ctx)) return FALSE;
                continue;
            }
            DWORD tstart = c->pos;
            while (c->pos < c->len && c->src[c->pos] != '<') c->pos++;
            ts_apply_xml_text(ctx, local, local_len, c->src + tstart, c->pos - tstart, c);
            if (c->err != S_OK) return FALSE;
        }
    }

    ts_ctx_leave_elem(ctx, local, local_len);
    ctx->depth--;
    return TRUE;
}

INTERNAL HRESULT ts_parse_and_validate_task_xml(const char *xml, DWORD xml_len, TS_TASK_DEF *out_def) {
    if (!xml || !out_def) return E_POINTER;
    if (xml_len == 0u || xml_len >= TS_MAX_XML) return SCHED_E_MALFORMEDXML;

    ts_memset(out_def, 0, sizeof(*out_def));
    out_def->enabled = 1u;
    out_def->priority = 7u;
    out_def->logon_type = TASK_LOGON_INTERACTIVE_TOKEN;
    out_def->run_level = TASK_RUNLEVEL_LUA;
    out_def->multiple_instances = TASK_INSTANCES_IGNORE_NEW;
    out_def->disallow_on_batteries = 1u;
    out_def->stop_on_batteries = 1u;
    out_def->exec_time_limit_sec = 72LL * TS_SEC_PER_HOUR;

    TS_XML_CURSOR cur;
    cur.src = xml;
    cur.len = xml_len;
    cur.pos = 0u;
    cur.err = S_OK;

    TS_PARSE_CTX ctx;
    ts_memset(&ctx, 0, sizeof(ctx));
    ctx.def = out_def;
    ctx.cur_trigger_idx = -1;
    ctx.cur_action_idx = -1;

    if (!ts_parse_xml_element(&cur, &ctx)) {
        return (cur.err != S_OK) ? cur.err : SCHED_E_MALFORMEDXML;
    }

    ts_xml_skip_ws_and_misc(&cur);
    if (cur.err != S_OK) return cur.err;
    if (cur.pos != cur.len) return SCHED_E_MALFORMEDXML;

    /* MS-TSCH schema validation checks. */
    if (out_def->schema_version[0] != '\0') {
        if (!ts_streq(out_def->schema_version, "1.2") &&
            !ts_streq(out_def->schema_version, "1.3") &&
            !ts_streq(out_def->schema_version, "1.4")) {
            return SCHED_E_INVALID_TASK;
        }
    }

    if (!out_def->has_actions || out_def->action_count == 0u) {
        return SCHED_E_MISSINGNODE;
    }

    for (DWORD i = 0u; i < out_def->action_count; i++) {
        const TS_ACTION *ac = &out_def->actions[i];
        if (ac->type == TASK_ACTION_EXEC && ac->command[0] == '\0') {
            return SCHED_E_MISSINGNODE;
        }
        if (ac->type == TASK_ACTION_COM_HANDLER && ac->class_id[0] == '\0') {
            return SCHED_E_MISSINGNODE;
        }
    }

    for (DWORD i = 0u; i < out_def->trigger_count; i++) {
        const TS_TRIGGER *tr = &out_def->triggers[i];
        if (tr->type == TASK_TRIGGER_TIME && !tr->has_start) {
            return SCHED_E_MISSINGNODE;
        }
        if (tr->has_start && tr->has_end && tr->end_epoch < tr->start_epoch) {
            return SCHED_E_INVALIDVALUE;
        }
        if (tr->type == TASK_TRIGGER_WEEKLY && (tr->days_of_week & TS_DOW_ALL) == 0u) {
            return SCHED_E_MISSINGNODE;
        }
        if (tr->type == TASK_TRIGGER_MONTHLY &&
            (tr->days_of_month == 0u || (tr->months_of_year & TS_MONTH_ALL) == 0u)) {
            return SCHED_E_MISSINGNODE;
        }
        if (tr->type == TASK_TRIGGER_MONTHLYDOW &&
            ((tr->weeks_of_month & TS_WEEK_ALL) == 0u ||
             (tr->days_of_week & TS_DOW_ALL) == 0u ||
             (tr->months_of_year & TS_MONTH_ALL) == 0u)) {
            return SCHED_E_MISSINGNODE;
        }
    }

    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_ValidateTaskXml(const char *xml, DWORD xml_len) {
    HRESULT hr = ts_parse_and_validate_task_xml(xml, xml_len, &g_tmp_def);
    g_last_error = hr;
    return hr;
}

/* ---- Folder path normalization ---- */

INTERNAL BOOL ts_is_invalid_path_char(BYTE c) {
    return (c < 0x20u || c == '*' || c == '?' || c == '"' ||
            c == '<' || c == '>' || c == '|' || c == ':') ? TRUE : FALSE;
}

WASM_EXPORT HRESULT TaskSchd_NormalizePath(const char *in_path, char *out_buf, DWORD out_cap) {
    if (!in_path || !out_buf || out_cap < 2u) return E_INVALIDARG;

    char tmp[TS_MAX_PATH];
    DWORD o = 0u;
    tmp[o++] = '\\';

    DWORD i = 0u;
    while (in_path[i] != '\0') {
        BYTE c = (BYTE)in_path[i++];
        if (c == '/') c = '\\';
        if (ts_is_invalid_path_char(c)) return E_INVALIDARG;
        if (c == '\\' && tmp[o - 1u] == '\\') continue;
        if (o + 1u >= TS_MAX_PATH) return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
        tmp[o++] = (char)c;
    }

    /* Strip trailing backslash unless root "\". */
    while (o > 1u && tmp[o - 1u] == '\\') o--;
    tmp[o] = '\0';

    /* Reject ".." and "." path segments. */
    DWORD s = 1u;
    while (s < o) {
        DWORD e = s;
        while (e < o && tmp[e] != '\\') e++;
        DWORD slen = e - s;
        if (slen == 1u && tmp[s] == '.') return E_INVALIDARG;
        if (slen == 2u && tmp[s] == '.' && tmp[s + 1u] == '.') return E_INVALIDARG;
        s = e + 1u;
    }

    if (o + 1u > out_cap) return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    ts_memcpy(out_buf, tmp, o + 1u);
    return S_OK;
}

/* ---- Internal lookup helpers ---- */

INTERNAL BOOL ts_resolve_service(DWORD service_handle, DWORD *out_idx) {
    DWORD idx = 0u, gen = 0u;
    if (!ts_decode_handle(service_handle, TS_MAX_SERVICES, &idx, &gen)) return FALSE;
    if (!g_services[idx].in_use || !g_services[idx].connected || g_services[idx].generation != gen) {
        return FALSE;
    }
    *out_idx = idx;
    return TRUE;
}

INTERNAL BOOL ts_resolve_folder(DWORD folder_handle, DWORD *out_idx) {
    DWORD idx = 0u, gen = 0u;
    if (!ts_decode_handle(folder_handle, TS_MAX_FOLDERS, &idx, &gen)) return FALSE;
    if (!g_folders[idx].in_use || g_folders[idx].generation != gen) return FALSE;
    *out_idx = idx;
    return TRUE;
}

INTERNAL BOOL ts_resolve_task(DWORD task_handle, DWORD *out_idx) {
    DWORD idx = 0u, gen = 0u;
    if (!ts_decode_handle(task_handle, TS_MAX_TASKS, &idx, &gen)) return FALSE;
    if (!g_tasks[idx].in_use || g_tasks[idx].generation != gen) return FALSE;
    *out_idx = idx;
    return TRUE;
}

INTERNAL int32_t ts_find_folder_by_path(DWORD svc_idx, const char *norm_path) {
    for (DWORD i = 0u; i < TS_MAX_FOLDERS; i++) {
        if (g_folders[i].in_use && g_folders[i].service_idx == svc_idx &&
            ts_strieq(g_folders[i].path, norm_path)) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL int32_t ts_find_task_in_folder(DWORD folder_idx, const char *name) {
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        if (g_tasks[i].in_use && g_tasks[i].folder_idx == folder_idx &&
            ts_strieq(g_tasks[i].name, name)) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL HRESULT ts_alloc_folder_slot(DWORD svc_idx, const char *norm_path, DWORD *out_idx) {
    for (DWORD i = 0u; i < TS_MAX_FOLDERS; i++) {
        if (!g_folders[i].in_use) {
            ts_memset(&g_folders[i], 0, sizeof(g_folders[i]));
            g_folders[i].in_use = 1u;
            g_folders[i].service_idx = svc_idx;
            g_folders[i].generation = g_next_gen++;
            if (g_next_gen == 0u) g_next_gen = 1u;
            ts_strncpy_z(g_folders[i].path, TS_MAX_PATH, norm_path);
            *out_idx = i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

INTERNAL HRESULT ts_build_full_path(const char *folder_path, const char *name, char *out_buf, DWORD out_cap) {
    DWORD flen = (DWORD)ts_strlen(folder_path);
    DWORD nlen = (DWORD)ts_strlen(name);
    BOOL is_root = (flen == 1u && folder_path[0] == '\\') ? TRUE : FALSE;
    DWORD need = flen + (is_root ? 0u : 1u) + nlen + 1u;
    if (need > out_cap) return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    DWORD pos = 0u;
    ts_memcpy(out_buf + pos, folder_path, flen);
    pos += flen;
    if (!is_root) out_buf[pos++] = '\\';
    ts_memcpy(out_buf + pos, name, nlen);
    pos += nlen;
    out_buf[pos] = '\0';
    return S_OK;
}

/* ---- Exported scratch buffer helpers for JS/WASM callers ---- */

WASM_EXPORT void TaskSchd_Reset(void) {
    ts_memset(g_services, 0, sizeof(g_services));
    ts_memset(g_folders, 0, sizeof(g_folders));
    ts_memset(g_tasks, 0, sizeof(g_tasks));
    g_next_gen = 1u;
    g_last_error = S_OK;
    g_scratch_pos = 0u;
}

WASM_EXPORT void TaskSchd_ResetScratch(void) {
    g_scratch_pos = 0u;
}

WASM_EXPORT DWORD TaskSchd_Alloc(DWORD size) {
    DWORD aligned = (size + 7u) & ~7u;
    if (aligned == 0u) aligned = 8u;
    if (g_scratch_pos + aligned > TS_SCRATCH_SIZE) return 0u;
    DWORD ptr = (DWORD)(uintptr_t)(&g_scratch[g_scratch_pos]);
    g_scratch_pos += aligned;
    return ptr;
}

WASM_EXPORT HRESULT TaskSchd_GetLastError(void) {
    return g_last_error;
}

/* ---- Service & Folder lifecycle ---- */

WASM_EXPORT HRESULT TaskSchd_Connect(DWORD *out_service_handle) {
    if (!out_service_handle) return E_POINTER;
    for (DWORD i = 0u; i < TS_MAX_SERVICES; i++) {
        if (!g_services[i].in_use) {
            g_services[i].in_use = 1u;
            g_services[i].connected = 1u;
            g_services[i].generation = g_next_gen++;
            if (g_next_gen == 0u) g_next_gen = 1u;

            DWORD root_idx = 0u;
            HRESULT hr = ts_alloc_folder_slot(i, "\\", &root_idx);
            if (hr != S_OK) {
                g_services[i].in_use = 0u;
                g_services[i].connected = 0u;
                g_last_error = hr;
                return hr;
            }
            *out_service_handle = ts_make_handle(i, g_services[i].generation);
            g_last_error = S_OK;
            return S_OK;
        }
    }
    g_last_error = E_OUTOFMEMORY;
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT TaskSchd_Disconnect(DWORD service_handle) {
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        if (g_tasks[i].in_use && g_tasks[i].service_idx == svc_idx) {
            g_tasks[i].in_use = 0u;
        }
    }
    for (DWORD i = 0u; i < TS_MAX_FOLDERS; i++) {
        if (g_folders[i].in_use && g_folders[i].service_idx == svc_idx) {
            g_folders[i].in_use = 0u;
        }
    }
    g_services[svc_idx].in_use = 0u;
    g_services[svc_idx].connected = 0u;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_CreateFolder(
    DWORD service_handle,
    const char *path,
    DWORD *out_folder_handle
) {
    if (!path || !out_folder_handle) return E_POINTER;
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    char norm[TS_MAX_PATH];
    HRESULT hr = TaskSchd_NormalizePath(path, norm, sizeof(norm));
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }
    if (ts_find_folder_by_path(svc_idx, norm) >= 0) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS);
        return g_last_error;
    }
    DWORD fidx = 0u;
    hr = ts_alloc_folder_slot(svc_idx, norm, &fidx);
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }
    *out_folder_handle = ts_make_handle(fidx, g_folders[fidx].generation);
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetFolder(
    DWORD service_handle,
    const char *path,
    DWORD *out_folder_handle
) {
    if (!path || !out_folder_handle) return E_POINTER;
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    char norm[TS_MAX_PATH];
    HRESULT hr = TaskSchd_NormalizePath(path, norm, sizeof(norm));
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }
    int32_t fidx = ts_find_folder_by_path(svc_idx, norm);
    if (fidx < 0) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_PATH_NOT_FOUND);
        return g_last_error;
    }
    *out_folder_handle = ts_make_handle((DWORD)fidx, g_folders[fidx].generation);
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_DeleteFolder(DWORD service_handle, const char *path) {
    if (!path) return E_POINTER;
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    char norm[TS_MAX_PATH];
    HRESULT hr = TaskSchd_NormalizePath(path, norm, sizeof(norm));
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }
    if (ts_streq(norm, "\\")) {
        g_last_error = E_ACCESSDENIED;
        return g_last_error;
    }
    int32_t fidx = ts_find_folder_by_path(svc_idx, norm);
    if (fidx < 0) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_PATH_NOT_FOUND);
        return g_last_error;
    }
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        if (g_tasks[i].in_use && g_tasks[i].folder_idx == (DWORD)fidx) {
            g_last_error = E_FAIL;
            return g_last_error;
        }
    }
    g_folders[fidx].in_use = 0u;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT DWORD TaskSchd_GetFolderCount(DWORD service_handle) {
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) return 0u;
    DWORD count = 0u;
    for (DWORD i = 0u; i < TS_MAX_FOLDERS; i++) {
        if (g_folders[i].in_use && g_folders[i].service_idx == svc_idx) count++;
    }
    return count;
}

WASM_EXPORT DWORD TaskSchd_GetTaskCount(DWORD folder_handle) {
    DWORD fidx = 0u;
    if (!ts_resolve_folder(folder_handle, &fidx)) return 0u;
    DWORD count = 0u;
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        if (g_tasks[i].in_use && g_tasks[i].folder_idx == fidx) count++;
    }
    return count;
}

/* ---- Task registration, lookup & state machine ---- */

INTERNAL BOOL ts_validate_task_name(const char *name) {
    if (!name || name[0] == '\0') return FALSE;
    DWORD len = 0u;
    while (name[len] != '\0') {
        BYTE c = (BYTE)name[len++];
        if (c == '\\' || c == '/' || ts_is_invalid_path_char(c)) return FALSE;
        if (len >= TS_MAX_NAME) return FALSE;
    }
    if (ts_streq(name, ".") || ts_streq(name, "..")) return FALSE;
    return TRUE;
}

WASM_EXPORT HRESULT TaskSchd_RegisterTaskDefinition(
    DWORD folder_handle,
    const char *name,
    const char *xml,
    DWORD xml_len,
    DWORD flags,
    DWORD *out_task_handle
) {
    if (!name || !xml) return E_POINTER;
    DWORD fidx = 0u;
    if (!ts_resolve_folder(folder_handle, &fidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    if (!ts_validate_task_name(name)) {
        g_last_error = E_INVALIDARG;
        return g_last_error;
    }

    HRESULT hr = ts_parse_and_validate_task_xml(xml, xml_len, &g_tmp_def);
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }

    if ((flags & TASK_VALIDATE_ONLY) && !(flags & (TASK_CREATE | TASK_UPDATE))) {
        if (out_task_handle) *out_task_handle = 0u;
        g_last_error = S_OK;
        return S_OK;
    }

    DWORD mode = flags & TASK_CREATE_OR_UPDATE;
    if (mode == 0u) mode = TASK_CREATE_OR_UPDATE;

    int32_t existing = ts_find_task_in_folder(fidx, name);
    DWORD tidx = 0u;

    if (existing >= 0) {
        if (mode == TASK_CREATE) {
            g_last_error = HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS);
            return g_last_error;
        }
        tidx = (DWORD)existing;
    } else {
        if (mode == TASK_UPDATE) {
            g_last_error = HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
            return g_last_error;
        }
        BOOL found = FALSE;
        for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
            if (!g_tasks[i].in_use) {
                tidx = i;
                found = TRUE;
                break;
            }
        }
        if (!found) {
            g_last_error = E_OUTOFMEMORY;
            return g_last_error;
        }
        ts_memset(&g_tasks[tidx], 0, sizeof(g_tasks[tidx]));
        g_tasks[tidx].generation = g_next_gen++;
        if (g_next_gen == 0u) g_next_gen = 1u;
        g_tasks[tidx].last_run_epoch = TS_NO_TIME;
        g_tasks[tidx].last_task_result = (DWORD)SCHED_S_TASK_HAS_NOT_RUN;
    }

    TS_TASK *t = &g_tasks[tidx];
    t->in_use = 1u;
    t->service_idx = g_folders[fidx].service_idx;
    t->folder_idx = fidx;
    ts_strncpy_z(t->name, sizeof(t->name), name);
    ts_build_full_path(g_folders[fidx].path, name, t->full_path, sizeof(t->full_path));
    t->xml_len = xml_len;
    ts_memcpy(t->xml, xml, xml_len);
    t->xml[xml_len] = '\0';
    ts_memcpy(&t->def, &g_tmp_def, sizeof(t->def));

    BYTE enabled = ((flags & TASK_DISABLE) != 0u) ? 0u : t->def.enabled;
    t->enabled = enabled;
    t->state = enabled ? TASK_STATE_READY : TASK_STATE_DISABLED;

    if (out_task_handle) {
        *out_task_handle = ts_make_handle(tidx, t->generation);
    }
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTask(
    DWORD folder_handle,
    const char *name,
    DWORD *out_task_handle
) {
    if (!name || !out_task_handle) return E_POINTER;
    DWORD fidx = 0u;
    if (!ts_resolve_folder(folder_handle, &fidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    int32_t tidx = ts_find_task_in_folder(fidx, name);
    if (tidx < 0) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        return g_last_error;
    }
    *out_task_handle = ts_make_handle((DWORD)tidx, g_tasks[tidx].generation);
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskByPath(
    DWORD service_handle,
    const char *full_path,
    DWORD *out_task_handle
) {
    if (!full_path || !out_task_handle) return E_POINTER;
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    char norm[TS_MAX_PATH];
    HRESULT hr = TaskSchd_NormalizePath(full_path, norm, sizeof(norm));
    if (hr != S_OK) {
        g_last_error = hr;
        return hr;
    }
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        if (g_tasks[i].in_use && g_tasks[i].service_idx == svc_idx &&
            ts_strieq(g_tasks[i].full_path, norm)) {
            *out_task_handle = ts_make_handle(i, g_tasks[i].generation);
            g_last_error = S_OK;
            return S_OK;
        }
    }
    g_last_error = HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
    return g_last_error;
}

WASM_EXPORT HRESULT TaskSchd_DeleteTask(DWORD folder_handle, const char *name) {
    if (!name) return E_POINTER;
    DWORD fidx = 0u;
    if (!ts_resolve_folder(folder_handle, &fidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    int32_t tidx = ts_find_task_in_folder(fidx, name);
    if (tidx < 0) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        return g_last_error;
    }
    g_tasks[tidx].in_use = 0u;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_RunTask(DWORD task_handle, int64_t now_epoch) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    TS_TASK *t = &g_tasks[tidx];
    if (!t->enabled) {
        g_last_error = SCHED_E_TASK_NOT_READY;
        return g_last_error;
    }
    if (t->state == TASK_STATE_RUNNING && t->def.multiple_instances == TASK_INSTANCES_IGNORE_NEW) {
        g_last_error = SCHED_E_ALREADY_RUNNING;
        return g_last_error;
    }
    t->state = TASK_STATE_RUNNING;
    t->last_run_epoch = now_epoch;
    t->last_task_result = (DWORD)SCHED_S_TASK_RUNNING;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_StopTask(DWORD task_handle) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    TS_TASK *t = &g_tasks[tidx];
    if (t->state != TASK_STATE_RUNNING) {
        g_last_error = SCHED_E_TASK_NOT_RUNNING;
        return g_last_error;
    }
    t->state = t->enabled ? TASK_STATE_READY : TASK_STATE_DISABLED;
    t->last_task_result = (DWORD)SCHED_S_TASK_TERMINATED;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_SetTaskEnabled(DWORD task_handle, BYTE enabled) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    TS_TASK *t = &g_tasks[tidx];
    t->enabled = enabled ? 1u : 0u;
    t->def.enabled = t->enabled;
    if (t->state != TASK_STATE_RUNNING) {
        t->state = t->enabled ? TASK_STATE_READY : TASK_STATE_DISABLED;
    }
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskEnabled(DWORD task_handle, BYTE *out_enabled) {
    if (!out_enabled) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    *out_enabled = g_tasks[tidx].enabled;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskState(DWORD task_handle, DWORD *out_state) {
    if (!out_state) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    *out_state = g_tasks[tidx].state;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskLastRunTime(DWORD task_handle, int64_t *out_epoch) {
    if (!out_epoch) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    *out_epoch = g_tasks[tidx].last_run_epoch;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskLastResult(DWORD task_handle, DWORD *out_result) {
    if (!out_result) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    *out_result = g_tasks[tidx].last_task_result;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskNextRunTime(
    DWORD task_handle,
    int64_t after_epoch,
    int64_t *out_next_epoch
) {
    if (!out_next_epoch) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) {
        g_last_error = HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
        return g_last_error;
    }
    const TS_TASK *t = &g_tasks[tidx];
    if (!t->enabled) {
        g_last_error = SCHED_S_TASK_DISABLED;
        return g_last_error;
    }
    if (t->def.trigger_count == 0u) {
        g_last_error = SCHED_S_TASK_NO_VALID_TRIGGERS;
        return g_last_error;
    }

    BOOL found = FALSE;
    int64_t best = 0LL;
    for (DWORD i = 0u; i < t->def.trigger_count; i++) {
        int64_t cand = 0LL;
        if (ts_compute_trigger_next_run(&t->def.triggers[i], after_epoch, &cand) == S_OK) {
            if (!found || cand < best) {
                best = cand;
                found = TRUE;
            }
        }
    }
    if (!found) {
        g_last_error = SCHED_S_TASK_NO_MORE_RUNS;
        return g_last_error;
    }
    *out_next_epoch = best;
    g_last_error = S_OK;
    return S_OK;
}

WASM_EXPORT DWORD TaskSchd_GetTaskTriggerCount(DWORD task_handle) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return g_tasks[tidx].def.trigger_count;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskTriggerType(DWORD task_handle, DWORD index, DWORD *out_type) {
    if (!out_type) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
    if (index >= g_tasks[tidx].def.trigger_count) return SCHED_E_TRIGGER_NOT_FOUND;
    *out_type = g_tasks[tidx].def.triggers[index].type;
    return S_OK;
}

WASM_EXPORT DWORD TaskSchd_GetTaskActionCount(DWORD task_handle) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return g_tasks[tidx].def.action_count;
}

WASM_EXPORT DWORD TaskSchd_GetTaskActionCommand(DWORD task_handle, DWORD index, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    if (index >= g_tasks[tidx].def.action_count) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].def.actions[index].command);
}

WASM_EXPORT DWORD TaskSchd_GetTaskActionArgs(DWORD task_handle, DWORD index, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    if (index >= g_tasks[tidx].def.action_count) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].def.actions[index].arguments);
}

WASM_EXPORT DWORD TaskSchd_GetTaskAuthor(DWORD task_handle, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].def.author);
}

WASM_EXPORT DWORD TaskSchd_GetTaskDescription(DWORD task_handle, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].def.description);
}

WASM_EXPORT DWORD TaskSchd_GetTaskName(DWORD task_handle, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].name);
}

WASM_EXPORT DWORD TaskSchd_GetTaskXml(DWORD task_handle, char *out_buf, DWORD out_cap) {
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return 0u;
    return ts_strncpy_z(out_buf, out_cap, g_tasks[tidx].xml);
}

WASM_EXPORT HRESULT TaskSchd_GetTaskPriority(DWORD task_handle, DWORD *out_priority) {
    if (!out_priority) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
    *out_priority = g_tasks[tidx].def.priority;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskRunLevel(DWORD task_handle, DWORD *out_runlevel) {
    if (!out_runlevel) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
    *out_runlevel = g_tasks[tidx].def.run_level;
    return S_OK;
}

WASM_EXPORT HRESULT TaskSchd_GetTaskMissedRuns(DWORD task_handle, DWORD *out_missed) {
    if (!out_missed) return E_POINTER;
    DWORD tidx = 0u;
    if (!ts_resolve_task(task_handle, &tidx)) return HRESULT_FROM_WIN32(ERROR_INVALID_HANDLE);
    *out_missed = g_tasks[tidx].missed_runs;
    return S_OK;
}

/*
 * Advances scheduler time to now_epoch and triggers any enabled READY task
 * whose next run time after its last_run_epoch (or now_epoch - 1) is <= now_epoch.
 * Returns the number of tasks transitioned to RUNNING.
 */
WASM_EXPORT DWORD TaskSchd_AdvanceClock(DWORD service_handle, int64_t now_epoch) {
    DWORD svc_idx = 0u;
    if (!ts_resolve_service(service_handle, &svc_idx)) return 0u;
    DWORD triggered = 0u;
    for (DWORD i = 0u; i < TS_MAX_TASKS; i++) {
        TS_TASK *t = &g_tasks[i];
        if (!t->in_use || t->service_idx != svc_idx || !t->enabled || t->state != TASK_STATE_READY) {
            continue;
        }
        int64_t ref_epoch = (t->last_run_epoch != TS_NO_TIME) ? t->last_run_epoch : (now_epoch - 1LL);
        int64_t next_ep = 0LL;
        BOOL due = FALSE;
        for (DWORD k = 0u; k < t->def.trigger_count; k++) {
            if (ts_compute_trigger_next_run(&t->def.triggers[k], ref_epoch, &next_ep) == S_OK) {
                if (next_ep <= now_epoch) {
                    due = TRUE;
                    break;
                }
            }
        }
        if (due) {
            t->state = TASK_STATE_RUNNING;
            t->last_run_epoch = now_epoch;
            t->last_task_result = (DWORD)SCHED_S_TASK_RUNNING;
            triggered++;
        }
    }
    return triggered;
}
