/*
 * Windows 11 Clock UWP (Time.exe / Microsoft.WindowsAlarms)
 * C11 reference decompilation for 1:1 Rust port.
 *
 * Covers:
 * - NavigationView sidebar (Focus sessions, Timer, Alarm, Stopwatch, World clock, Settings)
 * - Focus sessions with configurable duration, automatic breaks, daily goal, and streak
 * - Multi-timer engine with live countdown tick, progress ring permille, and ringing/dismiss
 * - Alarm manager with day-of-week bitmask, toggle, live trigger, snooze, and dismiss
 * - High-resolution millisecond stopwatch with lap splits and fastest/slowest tracking
 * - World clock with live UTC tick, city catalog, day/night indicator, and time comparison
 * - Exact Win32/UWP control IDs, layout geometry, hit-testing, and WndProc dispatch
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Win32 message and virtual key constants                                   */
/* ------------------------------------------------------------------------- */

#define UWP_WM_CREATE      0x0001u
#define UWP_WM_SIZE        0x0005u
#define UWP_WM_CLOSE       0x0010u
#define UWP_WM_KEYDOWN     0x0100u
#define UWP_WM_COMMAND     0x0111u
#define UWP_WM_TIMER       0x0113u
#define UWP_WM_LBUTTONDOWN 0x0201u

#define UWP_VK_SPACE       0x20u
#define UWP_VK_ESCAPE      0x1Bu
#define UWP_VK_1           0x31u
#define UWP_VK_2           0x32u
#define UWP_VK_3           0x33u
#define UWP_VK_4           0x34u
#define UWP_VK_5           0x35u
#define UWP_VK_L           0x4Cu
#define UWP_VK_R           0x52u

#define UWP_TIMER_ID_TICK  1u

/* ------------------------------------------------------------------------- */
/* Dialog resource IDs (UWP XAML pages mapped to Win32 DLGTEMPLATE IDs)      */
/* ------------------------------------------------------------------------- */

#define IDD_CLOCK_FOCUS       0x2101u
#define IDD_CLOCK_TIMER       0x2102u
#define IDD_CLOCK_ALARM       0x2103u
#define IDD_CLOCK_STOPWATCH   0x2104u
#define IDD_CLOCK_WORLD_CLOCK 0x2105u
#define IDD_CLOCK_SETTINGS    0x2106u

/* ------------------------------------------------------------------------- */
/* NavigationView and top chrome control IDs                                 */
/* ------------------------------------------------------------------------- */

#define IDC_NAV_TOGGLE        2001u
#define IDC_NAV_FOCUS         2002u
#define IDC_NAV_TIMER         2003u
#define IDC_NAV_ALARM         2004u
#define IDC_NAV_STOPWATCH     2005u
#define IDC_NAV_WORLD_CLOCK   2006u
#define IDC_NAV_SETTINGS      2007u
#define IDC_PAGE_TITLE        2008u

/* ------------------------------------------------------------------------- */
/* Focus sessions control IDs                                                */
/* ------------------------------------------------------------------------- */

#define IDC_FOCUS_TIME_DISPLAY  2101u
#define IDC_FOCUS_DUR_DEC       2102u
#define IDC_FOCUS_DUR_INC       2103u
#define IDC_FOCUS_DUR_LABEL     2104u
#define IDC_FOCUS_SKIP_BREAKS   2105u
#define IDC_FOCUS_START_PAUSE   2106u
#define IDC_FOCUS_RESET         2107u
#define IDC_FOCUS_GOAL_DEC      2108u
#define IDC_FOCUS_GOAL_INC      2109u
#define IDC_FOCUS_GOAL_LABEL    2110u
#define IDC_FOCUS_STREAK_LABEL  2111u
#define IDC_FOCUS_COMPACT       2112u

/* ------------------------------------------------------------------------- */
/* Timer page control IDs                                                    */
/* ------------------------------------------------------------------------- */

#define IDC_TIMER_ADD           2201u
#define IDC_TIMER_PRESET_1M     2202u
#define IDC_TIMER_PRESET_5M     2203u
#define IDC_TIMER_PRESET_10M    2204u
#define IDC_TIMER_TOGGLE_BASE   2210u /* +0..3 */
#define IDC_TIMER_RESET_BASE    2220u /* +0..3 */
#define IDC_TIMER_DELETE_BASE   2230u /* +0..3 */
#define IDC_TIMER_DISMISS_BASE  2240u /* +0..3 */

/* ------------------------------------------------------------------------- */
/* Alarm page control IDs                                                    */
/* ------------------------------------------------------------------------- */

#define IDC_ALARM_ADD           2301u
#define IDC_ALARM_HOUR_INC      2302u
#define IDC_ALARM_MIN_INC       2303u
#define IDC_ALARM_SNOOZE_CYCLE  2304u
#define IDC_ALARM_SNOOZE        2305u
#define IDC_ALARM_DISMISS       2306u
#define IDC_ALARM_TOGGLE_BASE   2310u /* +0..7 */
#define IDC_ALARM_SELECT_BASE   2320u /* +0..7 */
#define IDC_ALARM_DELETE_BASE   2330u /* +0..7 */

/* ------------------------------------------------------------------------- */
/* Stopwatch page control IDs                                                */
/* ------------------------------------------------------------------------- */

#define IDC_SW_DISPLAY          2401u
#define IDC_SW_START_PAUSE      2402u
#define IDC_SW_LAP              2403u
#define IDC_SW_RESET            2404u
#define IDC_SW_EXPAND           2405u
#define IDC_SW_LAP_LIST         2406u

/* ------------------------------------------------------------------------- */
/* World clock page control IDs                                              */
/* ------------------------------------------------------------------------- */

#define IDC_WC_ADD_CITY         2501u
#define IDC_WC_COMPARE_DEC      2502u
#define IDC_WC_COMPARE_INC      2503u
#define IDC_WC_COMPARE_RESET    2504u
#define IDC_WC_COMPARE_LABEL    2505u
#define IDC_WC_REMOVE_BASE      2510u /* +0..7 */

/* ------------------------------------------------------------------------- */
/* Settings page control IDs                                                 */
/* ------------------------------------------------------------------------- */

#define IDC_SET_THEME_DARK      2601u
#define IDC_SET_THEME_LIGHT     2602u
#define IDC_SET_THEME_WIN10     2603u
#define IDC_SET_24H_TOGGLE      2604u
#define IDC_SET_SHOW_SECONDS    2605u
#define IDC_SET_SOUND_TOGGLE    2606u

/* ------------------------------------------------------------------------- */
/* Capacities and default geometry constants                                 */
/* ------------------------------------------------------------------------- */

#define UWP_CLOCK_DEFAULT_W     900
#define UWP_CLOCK_DEFAULT_H     620
#define UWP_CLOCK_MIN_W         420
#define UWP_CLOCK_MIN_H         360
#define UWP_CLOCK_NAV_EXPANDED  210
#define UWP_CLOCK_NAV_COMPACT   52
#define UWP_CLOCK_HEADER_H      52

#define UWP_MAX_TIMERS          4u
#define UWP_MAX_ALARMS          8u
#define UWP_MAX_LAPS            16u
#define UWP_MAX_WORLD_CITIES    8u
#define UWP_MAX_HIT_REGIONS     64u

/* ------------------------------------------------------------------------- */
/* Enums and data structures                                                 */
/* ------------------------------------------------------------------------- */

typedef enum UwpClockPage {
    CLOCK_PAGE_FOCUS       = 0,
    CLOCK_PAGE_TIMER       = 1,
    CLOCK_PAGE_ALARM       = 2,
    CLOCK_PAGE_STOPWATCH   = 3,
    CLOCK_PAGE_WORLD_CLOCK = 4,
    CLOCK_PAGE_SETTINGS    = 5
} UwpClockPage;

typedef enum UwpClockTheme {
    CLOCK_THEME_WIN11_DARK  = 0,
    CLOCK_THEME_WIN11_LIGHT = 1,
    CLOCK_THEME_WIN10_LIGHT = 2
} UwpClockTheme;

typedef struct UwpClockRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} UwpClockRect;

typedef struct UwpClockHitRegion {
    uint32_t control_id;
    UwpClockRect rect;
} UwpClockHitRegion;

typedef struct UwpClockLayout {
    int32_t width;
    int32_t height;
    UwpClockRect sidebar;
    UwpClockRect header;
    UwpClockRect content;
    UwpClockHitRegion hits[UWP_MAX_HIT_REGIONS];
    uint32_t hit_count;
} UwpClockLayout;

typedef struct UwpFocusState {
    uint32_t duration_mins;      /* 15..240 in 15-min steps */
    uint64_t remaining_ms;
    bool running;
    bool in_break;
    bool skip_breaks;
    bool compact_mode;
    uint32_t daily_goal_mins;    /* 15..240 */
    uint32_t today_focus_secs;
    uint32_t streak_days;
    uint32_t completed_sessions;
} UwpFocusState;

typedef struct UwpTimerEntry {
    uint32_t id;
    char label[32];
    uint64_t total_ms;
    uint64_t remaining_ms;
    bool running;
    bool ringing;
} UwpTimerEntry;

typedef struct UwpAlarmEntry {
    uint32_t id;
    char label[32];
    uint8_t hour;                /* 0..23 */
    uint8_t minute;              /* 0..59 */
    uint8_t days_mask;           /* bit 0 = Sun .. bit 6 = Sat */
    uint8_t snooze_mins;         /* 5, 10, 15, or 20 */
    bool enabled;
    bool ringing;
    uint32_t snooze_remaining_secs;
} UwpAlarmEntry;

typedef struct UwpStopwatchLap {
    uint32_t index;
    uint64_t split_ms;
    uint64_t total_ms;
} UwpStopwatchLap;

typedef struct UwpStopwatchState {
    uint64_t elapsed_ms;
    uint64_t last_lap_total_ms;
    bool running;
    bool expanded;
    UwpStopwatchLap laps[UWP_MAX_LAPS];
    uint32_t lap_count;
} UwpStopwatchState;

typedef struct UwpWorldCity {
    char name[32];
    char region[32];
    int16_t utc_offset_mins;     /* e.g. -480 for UTC-8, +540 for UTC+9 */
} UwpWorldCity;

typedef struct UwpWorldClockState {
    uint32_t utc_seconds_of_day; /* 0..86399 */
    uint16_t utc_ms_frac;        /* 0..999 */
    uint8_t utc_day_of_week;     /* 0 = Sun .. 6 = Sat */
    int16_t compare_offset_mins; /* -720..+720 */
    UwpWorldCity cities[UWP_MAX_WORLD_CITIES];
    uint32_t city_count;
    uint32_t next_catalog_idx;
} UwpWorldClockState;

typedef struct UwpClockSettings {
    UwpClockTheme theme;
    bool use_24h;
    bool show_seconds;
    bool sound_enabled;
} UwpClockSettings;

typedef struct UwpClockState {
    UwpClockPage page;
    bool nav_expanded;
    bool closed;
    int32_t width;
    int32_t height;
    UwpFocusState focus;
    UwpTimerEntry timers[UWP_MAX_TIMERS];
    uint32_t timer_count;
    uint32_t next_timer_id;
    UwpAlarmEntry alarms[UWP_MAX_ALARMS];
    uint32_t alarm_count;
    uint32_t selected_alarm;
    uint32_t next_alarm_id;
    UwpStopwatchState stopwatch;
    UwpWorldClockState world;
    UwpClockSettings settings;
} UwpClockState;

/* ------------------------------------------------------------------------- */
/* Built-in world city catalog                                               */
/* ------------------------------------------------------------------------- */

typedef struct UwpCityCatalogEntry {
    const char *name;
    const char *region;
    int16_t utc_offset_mins;
} UwpCityCatalogEntry;

static const UwpCityCatalogEntry UWP_CITY_CATALOG[] = {
    {"Seattle",       "United States",  -480},
    {"New York",      "United States",  -300},
    {"London",        "United Kingdom",    0},
    {"Tokyo",         "Japan",           540},
    {"Paris",         "France",           60},
    {"Berlin",        "Germany",          60},
    {"Sydney",        "Australia",       600},
    {"Singapore",     "Singapore",       480},
    {"San Francisco", "United States",  -480},
    {"Chicago",       "United States",  -360}
};

#define UWP_CITY_CATALOG_LEN ((uint32_t)(sizeof(UWP_CITY_CATALOG) / sizeof(UWP_CITY_CATALOG[0])))

/* ------------------------------------------------------------------------- */
/* Helper functions                                                          */
/* ------------------------------------------------------------------------- */

static bool uwp_rect_contains(UwpClockRect r, int32_t x, int32_t y) {
    return x >= r.x && y >= r.y && x < (r.x + r.w) && y < (r.y + r.h);
}

static void uwp_layout_push_hit(UwpClockLayout *layout, uint32_t control_id, UwpClockRect rect) {
    if (layout->hit_count < UWP_MAX_HIT_REGIONS) {
        layout->hits[layout->hit_count].control_id = control_id;
        layout->hits[layout->hit_count].rect = rect;
        layout->hit_count += 1u;
    }
}

static void uwp_copy_str(char *dst, size_t cap, const char *src) {
    if (cap == 0u) {
        return;
    }
    size_t i = 0u;
    while (i + 1u < cap && src[i] != '\0') {
        dst[i] = src[i];
        i += 1u;
    }
    dst[i] = '\0';
}

uint32_t uwp_focus_break_count(uint32_t duration_mins, bool skip_breaks) {
    if (skip_breaks || duration_mins < 45u) {
        return 0u;
    }
    return (duration_mins - 15u) / 30u;
}

uint32_t uwp_progress_permille(uint64_t remaining_ms, uint64_t total_ms) {
    if (total_ms == 0u) {
        return 0u;
    }
    if (remaining_ms >= total_ms) {
        return 1000u;
    }
    return (uint32_t)((remaining_ms * 1000u) / total_ms);
}

/* Computes local hour/minute/second and relative day (-1, 0, +1) for a city. */
void uwp_world_city_local_time(
    const UwpWorldClockState *world,
    int16_t utc_offset_mins,
    uint8_t *out_hour,
    uint8_t *out_minute,
    uint8_t *out_second,
    int8_t *out_day_delta,
    bool *out_is_daytime
) {
    int32_t total_secs = (int32_t)world->utc_seconds_of_day
        + ((int32_t)utc_offset_mins + (int32_t)world->compare_offset_mins) * 60;
    int8_t delta = 0;
    while (total_secs < 0) {
        total_secs += 86400;
        delta -= 1;
    }
    while (total_secs >= 86400) {
        total_secs -= 86400;
        delta += 1;
    }
    uint8_t hour = (uint8_t)(total_secs / 3600);
    uint8_t minute = (uint8_t)((total_secs % 3600) / 60);
    uint8_t second = (uint8_t)(total_secs % 60);

    if (out_hour) {
        *out_hour = hour;
    }
    if (out_minute) {
        *out_minute = minute;
    }
    if (out_second) {
        *out_second = second;
    }
    if (out_day_delta) {
        *out_day_delta = delta;
    }
    if (out_is_daytime) {
        *out_is_daytime = (hour >= 6u && hour < 18u);
    }
}

/* ------------------------------------------------------------------------- */
/* Initialization                                                            */
/* ------------------------------------------------------------------------- */

void uwp_clock_init(UwpClockState *state) {
    memset(state, 0, sizeof(*state));
    state->page = CLOCK_PAGE_FOCUS;
    state->nav_expanded = true;
    state->closed = false;
    state->width = UWP_CLOCK_DEFAULT_W;
    state->height = UWP_CLOCK_DEFAULT_H;

    /* Focus session defaults (30 min session, 30 min daily goal) */
    state->focus.duration_mins = 30u;
    state->focus.remaining_ms = 30u * 60u * 1000u;
    state->focus.running = false;
    state->focus.in_break = false;
    state->focus.skip_breaks = false;
    state->focus.compact_mode = false;
    state->focus.daily_goal_mins = 30u;
    state->focus.today_focus_secs = 0u;
    state->focus.streak_days = 1u;
    state->focus.completed_sessions = 0u;

    /* Default timers: 1 min, 5 min, 10 min */
    state->timer_count = 3u;
    state->next_timer_id = 4u;

    state->timers[0].id = 1u;
    uwp_copy_str(state->timers[0].label, sizeof(state->timers[0].label), "1 min");
    state->timers[0].total_ms = 60u * 1000u;
    state->timers[0].remaining_ms = 60u * 1000u;

    state->timers[1].id = 2u;
    uwp_copy_str(state->timers[1].label, sizeof(state->timers[1].label), "5 min");
    state->timers[1].total_ms = 5u * 60u * 1000u;
    state->timers[1].remaining_ms = 5u * 60u * 1000u;

    state->timers[2].id = 3u;
    uwp_copy_str(state->timers[2].label, sizeof(state->timers[2].label), "10 min");
    state->timers[2].total_ms = 10u * 60u * 1000u;
    state->timers[2].remaining_ms = 10u * 60u * 1000u;

    /* Default alarms: 07:00 Wake up (Mon-Fri enabled), 08:30 Standup (Mon-Fri off) */
    state->alarm_count = 2u;
    state->selected_alarm = 0u;
    state->next_alarm_id = 3u;

    state->alarms[0].id = 1u;
    uwp_copy_str(state->alarms[0].label, sizeof(state->alarms[0].label), "Wake up");
    state->alarms[0].hour = 7u;
    state->alarms[0].minute = 0u;
    state->alarms[0].days_mask = 0x3Eu; /* Mon..Fri */
    state->alarms[0].snooze_mins = 10u;
    state->alarms[0].enabled = true;

    state->alarms[1].id = 2u;
    uwp_copy_str(state->alarms[1].label, sizeof(state->alarms[1].label), "Standup");
    state->alarms[1].hour = 8u;
    state->alarms[1].minute = 30u;
    state->alarms[1].days_mask = 0x3Eu; /* Mon..Fri */
    state->alarms[1].snooze_mins = 10u;
    state->alarms[1].enabled = false;

    /* Default world clock: 14:30:00 UTC Monday, 4 pinned cities */
    state->world.utc_seconds_of_day = 14u * 3600u + 30u * 60u;
    state->world.utc_ms_frac = 0u;
    state->world.utc_day_of_week = 1u; /* Monday */
    state->world.compare_offset_mins = 0;
    state->world.city_count = 4u;
    state->world.next_catalog_idx = 4u;
    for (uint32_t i = 0u; i < 4u; ++i) {
        uwp_copy_str(state->world.cities[i].name, sizeof(state->world.cities[i].name), UWP_CITY_CATALOG[i].name);
        uwp_copy_str(state->world.cities[i].region, sizeof(state->world.cities[i].region), UWP_CITY_CATALOG[i].region);
        state->world.cities[i].utc_offset_mins = UWP_CITY_CATALOG[i].utc_offset_mins;
    }

    /* Default settings: Windows 11 Dark, 12-hour, show seconds off, sound on */
    state->settings.theme = CLOCK_THEME_WIN11_DARK;
    state->settings.use_24h = false;
    state->settings.show_seconds = false;
    state->settings.sound_enabled = true;
}

/* ------------------------------------------------------------------------- */
/* State actions                                                             */
/* ------------------------------------------------------------------------- */

void uwp_clock_add_timer(UwpClockState *state, const char *label, uint64_t duration_ms) {
    if (state->timer_count >= UWP_MAX_TIMERS || duration_ms == 0u) {
        return;
    }
    UwpTimerEntry *t = &state->timers[state->timer_count];
    memset(t, 0, sizeof(*t));
    t->id = state->next_timer_id++;
    uwp_copy_str(t->label, sizeof(t->label), label);
    t->total_ms = duration_ms;
    t->remaining_ms = duration_ms;
    state->timer_count += 1u;
}

void uwp_clock_delete_timer(UwpClockState *state, uint32_t index) {
    if (index >= state->timer_count) {
        return;
    }
    for (uint32_t i = index; i + 1u < state->timer_count; ++i) {
        state->timers[i] = state->timers[i + 1u];
    }
    state->timer_count -= 1u;
}

void uwp_clock_add_alarm(UwpClockState *state, uint8_t hour, uint8_t minute, const char *label) {
    if (state->alarm_count >= UWP_MAX_ALARMS) {
        return;
    }
    UwpAlarmEntry *a = &state->alarms[state->alarm_count];
    memset(a, 0, sizeof(*a));
    a->id = state->next_alarm_id++;
    uwp_copy_str(a->label, sizeof(a->label), label);
    a->hour = hour % 24u;
    a->minute = minute % 60u;
    a->days_mask = 0x7Fu; /* Every day */
    a->snooze_mins = 10u;
    a->enabled = true;
    state->selected_alarm = state->alarm_count;
    state->alarm_count += 1u;
}

void uwp_clock_delete_alarm(UwpClockState *state, uint32_t index) {
    if (index >= state->alarm_count) {
        return;
    }
    for (uint32_t i = index; i + 1u < state->alarm_count; ++i) {
        state->alarms[i] = state->alarms[i + 1u];
    }
    state->alarm_count -= 1u;
    if (state->alarm_count == 0u) {
        state->selected_alarm = 0u;
    } else if (state->selected_alarm >= state->alarm_count) {
        state->selected_alarm = state->alarm_count - 1u;
    }
}

void uwp_clock_stopwatch_lap(UwpClockState *state) {
    if (!state->stopwatch.running || state->stopwatch.lap_count >= UWP_MAX_LAPS) {
        return;
    }
    UwpStopwatchLap *lap = &state->stopwatch.laps[state->stopwatch.lap_count];
    lap->index = state->stopwatch.lap_count + 1u;
    lap->total_ms = state->stopwatch.elapsed_ms;
    lap->split_ms = state->stopwatch.elapsed_ms - state->stopwatch.last_lap_total_ms;
    state->stopwatch.last_lap_total_ms = state->stopwatch.elapsed_ms;
    state->stopwatch.lap_count += 1u;
}

void uwp_clock_stopwatch_extremes(
    const UwpStopwatchState *sw,
    int32_t *out_fastest_idx,
    int32_t *out_slowest_idx
) {
    if (sw->lap_count < 2u) {
        if (out_fastest_idx) {
            *out_fastest_idx = -1;
        }
        if (out_slowest_idx) {
            *out_slowest_idx = -1;
        }
        return;
    }
    uint32_t fast = 0u;
    uint32_t slow = 0u;
    for (uint32_t i = 1u; i < sw->lap_count; ++i) {
        if (sw->laps[i].split_ms < sw->laps[fast].split_ms) {
            fast = i;
        }
        if (sw->laps[i].split_ms > sw->laps[slow].split_ms) {
            slow = i;
        }
    }
    if (out_fastest_idx) {
        *out_fastest_idx = (int32_t)fast;
    }
    if (out_slowest_idx) {
        *out_slowest_idx = (int32_t)slow;
    }
}

void uwp_clock_world_add_next_city(UwpClockState *state) {
    if (state->world.city_count >= UWP_MAX_WORLD_CITIES) {
        return;
    }
    uint32_t idx = state->world.next_catalog_idx % UWP_CITY_CATALOG_LEN;
    state->world.next_catalog_idx += 1u;
    UwpWorldCity *c = &state->world.cities[state->world.city_count];
    uwp_copy_str(c->name, sizeof(c->name), UWP_CITY_CATALOG[idx].name);
    uwp_copy_str(c->region, sizeof(c->region), UWP_CITY_CATALOG[idx].region);
    c->utc_offset_mins = UWP_CITY_CATALOG[idx].utc_offset_mins;
    state->world.city_count += 1u;
}

void uwp_clock_world_remove_city(UwpClockState *state, uint32_t index) {
    if (index >= state->world.city_count || state->world.city_count <= 1u) {
        return;
    }
    for (uint32_t i = index; i + 1u < state->world.city_count; ++i) {
        state->world.cities[i] = state->world.cities[i + 1u];
    }
    state->world.city_count -= 1u;
}

/* ------------------------------------------------------------------------- */
/* Live tick engine                                                          */
/* ------------------------------------------------------------------------- */

void uwp_clock_tick(UwpClockState *state, uint64_t delta_ms) {
    if (delta_ms == 0u) {
        return;
    }

    /* 1. Focus session countdown */
    if (state->focus.running) {
        if (delta_ms >= state->focus.remaining_ms) {
            uint64_t consumed = state->focus.remaining_ms;
            if (!state->focus.in_break) {
                state->focus.today_focus_secs += (uint32_t)(consumed / 1000u);
                state->focus.completed_sessions += 1u;
                if (state->focus.today_focus_secs >= state->focus.daily_goal_mins * 60u &&
                    state->focus.streak_days < 365u) {
                    state->focus.streak_days += 1u;
                }
            }
            state->focus.remaining_ms = 0u;
            state->focus.running = false;
        } else {
            state->focus.remaining_ms -= delta_ms;
            if (!state->focus.in_break) {
                state->focus.today_focus_secs += (uint32_t)(delta_ms / 1000u);
            }
        }
    }

    /* 2. Active countdown timers */
    for (uint32_t i = 0u; i < state->timer_count; ++i) {
        UwpTimerEntry *t = &state->timers[i];
        if (!t->running) {
            continue;
        }
        if (delta_ms >= t->remaining_ms) {
            t->remaining_ms = 0u;
            t->running = false;
            t->ringing = true;
        } else {
            t->remaining_ms -= delta_ms;
        }
    }

    /* 3. Stopwatch elapsed time */
    if (state->stopwatch.running) {
        state->stopwatch.elapsed_ms += delta_ms;
    }

    /* 4. World clock UTC advance and alarm matching */
    uint64_t total_ms = (uint64_t)state->world.utc_ms_frac + delta_ms;
    uint64_t whole_secs = total_ms / 1000u;
    state->world.utc_ms_frac = (uint16_t)(total_ms % 1000u);

    if (whole_secs > 0u) {
        uint64_t new_secs = (uint64_t)state->world.utc_seconds_of_day + whole_secs;
        uint64_t day_adv = new_secs / 86400u;
        state->world.utc_seconds_of_day = (uint32_t)(new_secs % 86400u);
        state->world.utc_day_of_week = (uint8_t)((state->world.utc_day_of_week + day_adv) % 7u);

        uint8_t cur_h = (uint8_t)(state->world.utc_seconds_of_day / 3600u);
        uint8_t cur_m = (uint8_t)((state->world.utc_seconds_of_day % 3600u) / 60u);
        uint8_t cur_s = (uint8_t)(state->world.utc_seconds_of_day % 60u);
        uint8_t day_bit = (uint8_t)(1u << state->world.utc_day_of_week);

        for (uint32_t i = 0u; i < state->alarm_count; ++i) {
            UwpAlarmEntry *a = &state->alarms[i];
            if (!a->enabled) {
                continue;
            }
            if (a->snooze_remaining_secs > 0u) {
                if (whole_secs >= a->snooze_remaining_secs) {
                    a->snooze_remaining_secs = 0u;
                    a->ringing = true;
                } else {
                    a->snooze_remaining_secs -= (uint32_t)whole_secs;
                }
            } else if ((a->days_mask & day_bit) != 0u &&
                       a->hour == cur_h && a->minute == cur_m && cur_s == 0u) {
                a->ringing = true;
            }
        }
    }
}

/* ------------------------------------------------------------------------- */
/* Layout geometry and hit-testing                                           */
/* ------------------------------------------------------------------------- */

void uwp_clock_compute_layout(const UwpClockState *state, UwpClockLayout *out) {
    memset(out, 0, sizeof(*out));
    int32_t w = state->width < UWP_CLOCK_MIN_W ? UWP_CLOCK_MIN_W : state->width;
    int32_t h = state->height < UWP_CLOCK_MIN_H ? UWP_CLOCK_MIN_H : state->height;
    out->width = w;
    out->height = h;

    int32_t nav_w = state->nav_expanded ? UWP_CLOCK_NAV_EXPANDED : UWP_CLOCK_NAV_COMPACT;
    if (w < 600) {
        nav_w = UWP_CLOCK_NAV_COMPACT;
    }

    out->sidebar = (UwpClockRect){0, 0, nav_w, h};
    out->header = (UwpClockRect){nav_w, 0, w - nav_w, UWP_CLOCK_HEADER_H};
    out->content = (UwpClockRect){nav_w, UWP_CLOCK_HEADER_H, w - nav_w, h - UWP_CLOCK_HEADER_H};

    /* Navigation sidebar hit targets */
    uwp_layout_push_hit(out, IDC_NAV_TOGGLE, (UwpClockRect){8, 10, 36, 32});
    static const uint32_t NAV_IDS[5] = {
        IDC_NAV_FOCUS, IDC_NAV_TIMER, IDC_NAV_ALARM, IDC_NAV_STOPWATCH, IDC_NAV_WORLD_CLOCK
    };
    for (int32_t i = 0; i < 5; ++i) {
        uwp_layout_push_hit(out, NAV_IDS[i], (UwpClockRect){6, 56 + i * 44, nav_w - 12, 38});
    }
    uwp_layout_push_hit(out, IDC_NAV_SETTINGS, (UwpClockRect){6, h - 48, nav_w - 12, 38});

    int32_t cx = out->content.x + 24;
    int32_t cy = out->content.y + 16;
    int32_t cw = out->content.w - 48;

    if (state->page == CLOCK_PAGE_FOCUS) {
        int32_t left_w = cw > 540 ? (cw * 58) / 100 : cw;
        uwp_layout_push_hit(out, IDC_FOCUS_DUR_DEC,     (UwpClockRect){cx + 24, cy + 168, 44, 34});
        uwp_layout_push_hit(out, IDC_FOCUS_DUR_INC,     (UwpClockRect){cx + 188, cy + 168, 44, 34});
        uwp_layout_push_hit(out, IDC_FOCUS_SKIP_BREAKS, (UwpClockRect){cx + 24, cy + 216, 210, 28});
        uwp_layout_push_hit(out, IDC_FOCUS_START_PAUSE, (UwpClockRect){cx + 24, cy + 260, 140, 38});
        uwp_layout_push_hit(out, IDC_FOCUS_RESET,       (UwpClockRect){cx + 176, cy + 260, 96, 38});
        uwp_layout_push_hit(out, IDC_FOCUS_COMPACT,     (UwpClockRect){cx + left_w - 110, cy + 16, 94, 30});

        int32_t gx = cw > 540 ? (cx + left_w + 16) : cx;
        int32_t gy = cw > 540 ? cy : (cy + 324);
        uwp_layout_push_hit(out, IDC_FOCUS_GOAL_DEC, (UwpClockRect){gx + 16, gy + 164, 40, 30});
        uwp_layout_push_hit(out, IDC_FOCUS_GOAL_INC, (UwpClockRect){gx + 140, gy + 164, 40, 30});
    } else if (state->page == CLOCK_PAGE_TIMER) {
        uwp_layout_push_hit(out, IDC_TIMER_ADD,        (UwpClockRect){cx, cy, 110, 34});
        uwp_layout_push_hit(out, IDC_TIMER_PRESET_1M,  (UwpClockRect){cx + 122, cy, 72, 34});
        uwp_layout_push_hit(out, IDC_TIMER_PRESET_5M,  (UwpClockRect){cx + 202, cy, 72, 34});
        uwp_layout_push_hit(out, IDC_TIMER_PRESET_10M, (UwpClockRect){cx + 282, cy, 80, 34});

        int32_t cols = cw >= 520 ? 2 : 1;
        int32_t card_w = cols == 2 ? (cw - 16) / 2 : cw;
        int32_t card_h = 200;
        for (uint32_t i = 0u; i < state->timer_count; ++i) {
            int32_t col = (int32_t)(i % (uint32_t)cols);
            int32_t row = (int32_t)(i / (uint32_t)cols);
            int32_t tx = cx + col * (card_w + 16);
            int32_t ty = cy + 48 + row * (card_h + 16);
            uwp_layout_push_hit(out, IDC_TIMER_TOGGLE_BASE + i, (UwpClockRect){tx + 16, ty + 148, 86, 34});
            uwp_layout_push_hit(out, IDC_TIMER_RESET_BASE + i,  (UwpClockRect){tx + 110, ty + 148, 72, 34});
            uwp_layout_push_hit(out, IDC_TIMER_DELETE_BASE + i, (UwpClockRect){tx + card_w - 44, ty + 12, 32, 28});
            if (state->timers[i].ringing) {
                uwp_layout_push_hit(out, IDC_TIMER_DISMISS_BASE + i, (UwpClockRect){tx + 190, ty + 148, 80, 34});
            }
        }
    } else if (state->page == CLOCK_PAGE_ALARM) {
        uwp_layout_push_hit(out, IDC_ALARM_ADD,          (UwpClockRect){cx, cy, 110, 34});
        uwp_layout_push_hit(out, IDC_ALARM_HOUR_INC,     (UwpClockRect){cx + 122, cy, 74, 34});
        uwp_layout_push_hit(out, IDC_ALARM_MIN_INC,      (UwpClockRect){cx + 204, cy, 74, 34});
        uwp_layout_push_hit(out, IDC_ALARM_SNOOZE_CYCLE, (UwpClockRect){cx + 286, cy, 108, 34});
        uwp_layout_push_hit(out, IDC_ALARM_SNOOZE,       (UwpClockRect){cx + 406, cy, 76, 34});
        uwp_layout_push_hit(out, IDC_ALARM_DISMISS,      (UwpClockRect){cx + 490, cy, 76, 34});

        for (uint32_t i = 0u; i < state->alarm_count; ++i) {
            int32_t ay = cy + 50 + (int32_t)i * 76;
            uwp_layout_push_hit(out, IDC_ALARM_TOGGLE_BASE + i, (UwpClockRect){cx + cw - 112, ay + 20, 52, 28});
            uwp_layout_push_hit(out, IDC_ALARM_DELETE_BASE + i, (UwpClockRect){cx + cw - 48, ay + 20, 36, 28});
            uwp_layout_push_hit(out, IDC_ALARM_SELECT_BASE + i, (UwpClockRect){cx, ay, cw - 120, 68});
        }
    } else if (state->page == CLOCK_PAGE_STOPWATCH) {
        int32_t mid = cx + cw / 2;
        uwp_layout_push_hit(out, IDC_SW_START_PAUSE, (UwpClockRect){mid - 156, cy + 126, 100, 40});
        uwp_layout_push_hit(out, IDC_SW_LAP,         (UwpClockRect){mid - 46,  cy + 126, 92,  40});
        uwp_layout_push_hit(out, IDC_SW_RESET,       (UwpClockRect){mid + 56,  cy + 126, 92,  40});
        uwp_layout_push_hit(out, IDC_SW_EXPAND,      (UwpClockRect){cx + cw - 92, cy + 8, 84, 30});
    } else if (state->page == CLOCK_PAGE_WORLD_CLOCK) {
        uwp_layout_push_hit(out, IDC_WC_ADD_CITY,      (UwpClockRect){cx, cy, 114, 34});
        uwp_layout_push_hit(out, IDC_WC_COMPARE_DEC,   (UwpClockRect){cx + 126, cy, 56, 34});
        uwp_layout_push_hit(out, IDC_WC_COMPARE_INC,   (UwpClockRect){cx + 190, cy, 56, 34});
        uwp_layout_push_hit(out, IDC_WC_COMPARE_RESET, (UwpClockRect){cx + 254, cy, 78, 34});

        for (uint32_t i = 0u; i < state->world.city_count; ++i) {
            int32_t ry = cy + 50 + (int32_t)i * 64;
            uwp_layout_push_hit(out, IDC_WC_REMOVE_BASE + i, (UwpClockRect){cx + cw - 44, ry + 14, 34, 28});
        }
    } else if (state->page == CLOCK_PAGE_SETTINGS) {
        uwp_layout_push_hit(out, IDC_SET_THEME_DARK,   (UwpClockRect){cx + 16, cy + 44, 130, 34});
        uwp_layout_push_hit(out, IDC_SET_THEME_LIGHT,  (UwpClockRect){cx + 156, cy + 44, 130, 34});
        uwp_layout_push_hit(out, IDC_SET_THEME_WIN10,  (UwpClockRect){cx + 296, cy + 44, 130, 34});
        uwp_layout_push_hit(out, IDC_SET_24H_TOGGLE,   (UwpClockRect){cx + 16, cy + 104, 220, 34});
        uwp_layout_push_hit(out, IDC_SET_SHOW_SECONDS, (UwpClockRect){cx + 16, cy + 152, 220, 34});
        uwp_layout_push_hit(out, IDC_SET_SOUND_TOGGLE, (UwpClockRect){cx + 16, cy + 200, 220, 34});
    }
}

uint32_t uwp_clock_hit_test(const UwpClockState *state, int32_t x, int32_t y) {
    UwpClockLayout layout;
    uwp_clock_compute_layout(state, &layout);
    for (uint32_t i = 0u; i < layout.hit_count; ++i) {
        if (uwp_rect_contains(layout.hits[i].rect, x, y)) {
            return layout.hits[i].control_id;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* Command dispatch and WndProc                                              */
/* ------------------------------------------------------------------------- */

bool uwp_clock_dispatch_command(UwpClockState *state, uint32_t cmd_id) {
    /* Navigation */
    switch (cmd_id) {
        case IDC_NAV_TOGGLE:
            state->nav_expanded = !state->nav_expanded;
            return true;
        case IDC_NAV_FOCUS:
            state->page = CLOCK_PAGE_FOCUS;
            return true;
        case IDC_NAV_TIMER:
            state->page = CLOCK_PAGE_TIMER;
            return true;
        case IDC_NAV_ALARM:
            state->page = CLOCK_PAGE_ALARM;
            return true;
        case IDC_NAV_STOPWATCH:
            state->page = CLOCK_PAGE_STOPWATCH;
            return true;
        case IDC_NAV_WORLD_CLOCK:
            state->page = CLOCK_PAGE_WORLD_CLOCK;
            return true;
        case IDC_NAV_SETTINGS:
            state->page = CLOCK_PAGE_SETTINGS;
            return true;

        /* Focus sessions */
        case IDC_FOCUS_DUR_DEC:
            if (!state->focus.running && state->focus.duration_mins > 15u) {
                state->focus.duration_mins -= 15u;
                state->focus.remaining_ms = (uint64_t)state->focus.duration_mins * 60u * 1000u;
            }
            return true;
        case IDC_FOCUS_DUR_INC:
            if (!state->focus.running && state->focus.duration_mins < 240u) {
                state->focus.duration_mins += 15u;
                state->focus.remaining_ms = (uint64_t)state->focus.duration_mins * 60u * 1000u;
            }
            return true;
        case IDC_FOCUS_SKIP_BREAKS:
            state->focus.skip_breaks = !state->focus.skip_breaks;
            return true;
        case IDC_FOCUS_START_PAUSE:
            if (state->focus.remaining_ms == 0u) {
                state->focus.remaining_ms = (uint64_t)state->focus.duration_mins * 60u * 1000u;
            }
            state->focus.running = !state->focus.running;
            return true;
        case IDC_FOCUS_RESET:
            state->focus.running = false;
            state->focus.in_break = false;
            state->focus.remaining_ms = (uint64_t)state->focus.duration_mins * 60u * 1000u;
            return true;
        case IDC_FOCUS_GOAL_DEC:
            if (state->focus.daily_goal_mins > 15u) {
                state->focus.daily_goal_mins -= 15u;
            }
            return true;
        case IDC_FOCUS_GOAL_INC:
            if (state->focus.daily_goal_mins < 240u) {
                state->focus.daily_goal_mins += 15u;
            }
            return true;
        case IDC_FOCUS_COMPACT:
            state->focus.compact_mode = !state->focus.compact_mode;
            return true;

        /* Timers */
        case IDC_TIMER_ADD:
            uwp_clock_add_timer(state, "3 min", 3u * 60u * 1000u);
            return true;
        case IDC_TIMER_PRESET_1M:
            uwp_clock_add_timer(state, "1 min", 60u * 1000u);
            return true;
        case IDC_TIMER_PRESET_5M:
            uwp_clock_add_timer(state, "5 min", 5u * 60u * 1000u);
            return true;
        case IDC_TIMER_PRESET_10M:
            uwp_clock_add_timer(state, "10 min", 10u * 60u * 1000u);
            return true;

        /* Alarms */
        case IDC_ALARM_ADD:
            uwp_clock_add_alarm(state, 9u, 0u, "Alarm");
            return true;
        case IDC_ALARM_HOUR_INC:
            if (state->selected_alarm < state->alarm_count) {
                state->alarms[state->selected_alarm].hour =
                    (uint8_t)((state->alarms[state->selected_alarm].hour + 1u) % 24u);
            }
            return true;
        case IDC_ALARM_MIN_INC:
            if (state->selected_alarm < state->alarm_count) {
                state->alarms[state->selected_alarm].minute =
                    (uint8_t)((state->alarms[state->selected_alarm].minute + 5u) % 60u);
            }
            return true;
        case IDC_ALARM_SNOOZE_CYCLE:
            if (state->selected_alarm < state->alarm_count) {
                uint8_t cur = state->alarms[state->selected_alarm].snooze_mins;
                state->alarms[state->selected_alarm].snooze_mins =
                    (cur == 5u) ? 10u : (cur == 10u) ? 15u : (cur == 15u) ? 20u : 5u;
            }
            return true;
        case IDC_ALARM_SNOOZE:
            for (uint32_t i = 0u; i < state->alarm_count; ++i) {
                if (state->alarms[i].ringing) {
                    state->alarms[i].ringing = false;
                    state->alarms[i].snooze_remaining_secs =
                        (uint32_t)state->alarms[i].snooze_mins * 60u;
                }
            }
            return true;
        case IDC_ALARM_DISMISS:
            for (uint32_t i = 0u; i < state->alarm_count; ++i) {
                state->alarms[i].ringing = false;
                state->alarms[i].snooze_remaining_secs = 0u;
            }
            return true;

        /* Stopwatch */
        case IDC_SW_START_PAUSE:
            state->stopwatch.running = !state->stopwatch.running;
            return true;
        case IDC_SW_LAP:
            uwp_clock_stopwatch_lap(state);
            return true;
        case IDC_SW_RESET:
            state->stopwatch.running = false;
            state->stopwatch.elapsed_ms = 0u;
            state->stopwatch.last_lap_total_ms = 0u;
            state->stopwatch.lap_count = 0u;
            return true;
        case IDC_SW_EXPAND:
            state->stopwatch.expanded = !state->stopwatch.expanded;
            return true;

        /* World clock */
        case IDC_WC_ADD_CITY:
            uwp_clock_world_add_next_city(state);
            return true;
        case IDC_WC_COMPARE_DEC:
            if (state->world.compare_offset_mins > -720) {
                state->world.compare_offset_mins -= 60;
            }
            return true;
        case IDC_WC_COMPARE_INC:
            if (state->world.compare_offset_mins < 720) {
                state->world.compare_offset_mins += 60;
            }
            return true;
        case IDC_WC_COMPARE_RESET:
            state->world.compare_offset_mins = 0;
            return true;

        /* Settings */
        case IDC_SET_THEME_DARK:
            state->settings.theme = CLOCK_THEME_WIN11_DARK;
            return true;
        case IDC_SET_THEME_LIGHT:
            state->settings.theme = CLOCK_THEME_WIN11_LIGHT;
            return true;
        case IDC_SET_THEME_WIN10:
            state->settings.theme = CLOCK_THEME_WIN10_LIGHT;
            return true;
        case IDC_SET_24H_TOGGLE:
            state->settings.use_24h = !state->settings.use_24h;
            return true;
        case IDC_SET_SHOW_SECONDS:
            state->settings.show_seconds = !state->settings.show_seconds;
            return true;
        case IDC_SET_SOUND_TOGGLE:
            state->settings.sound_enabled = !state->settings.sound_enabled;
            return true;

        default:
            break;
    }

    /* Indexed timer commands */
    if (cmd_id >= IDC_TIMER_TOGGLE_BASE && cmd_id < IDC_TIMER_TOGGLE_BASE + UWP_MAX_TIMERS) {
        uint32_t idx = cmd_id - IDC_TIMER_TOGGLE_BASE;
        if (idx < state->timer_count) {
            UwpTimerEntry *t = &state->timers[idx];
            if (t->remaining_ms == 0u) {
                t->remaining_ms = t->total_ms;
                t->ringing = false;
            }
            t->running = !t->running;
            return true;
        }
    }
    if (cmd_id >= IDC_TIMER_RESET_BASE && cmd_id < IDC_TIMER_RESET_BASE + UWP_MAX_TIMERS) {
        uint32_t idx = cmd_id - IDC_TIMER_RESET_BASE;
        if (idx < state->timer_count) {
            state->timers[idx].running = false;
            state->timers[idx].ringing = false;
            state->timers[idx].remaining_ms = state->timers[idx].total_ms;
            return true;
        }
    }
    if (cmd_id >= IDC_TIMER_DELETE_BASE && cmd_id < IDC_TIMER_DELETE_BASE + UWP_MAX_TIMERS) {
        uwp_clock_delete_timer(state, cmd_id - IDC_TIMER_DELETE_BASE);
        return true;
    }
    if (cmd_id >= IDC_TIMER_DISMISS_BASE && cmd_id < IDC_TIMER_DISMISS_BASE + UWP_MAX_TIMERS) {
        uint32_t idx = cmd_id - IDC_TIMER_DISMISS_BASE;
        if (idx < state->timer_count) {
            state->timers[idx].ringing = false;
            state->timers[idx].remaining_ms = state->timers[idx].total_ms;
            return true;
        }
    }

    /* Indexed alarm commands */
    if (cmd_id >= IDC_ALARM_TOGGLE_BASE && cmd_id < IDC_ALARM_TOGGLE_BASE + UWP_MAX_ALARMS) {
        uint32_t idx = cmd_id - IDC_ALARM_TOGGLE_BASE;
        if (idx < state->alarm_count) {
            state->alarms[idx].enabled = !state->alarms[idx].enabled;
            if (!state->alarms[idx].enabled) {
                state->alarms[idx].ringing = false;
                state->alarms[idx].snooze_remaining_secs = 0u;
            }
            return true;
        }
    }
    if (cmd_id >= IDC_ALARM_SELECT_BASE && cmd_id < IDC_ALARM_SELECT_BASE + UWP_MAX_ALARMS) {
        uint32_t idx = cmd_id - IDC_ALARM_SELECT_BASE;
        if (idx < state->alarm_count) {
            state->selected_alarm = idx;
            return true;
        }
    }
    if (cmd_id >= IDC_ALARM_DELETE_BASE && cmd_id < IDC_ALARM_DELETE_BASE + UWP_MAX_ALARMS) {
        uwp_clock_delete_alarm(state, cmd_id - IDC_ALARM_DELETE_BASE);
        return true;
    }

    /* Indexed world clock commands */
    if (cmd_id >= IDC_WC_REMOVE_BASE && cmd_id < IDC_WC_REMOVE_BASE + UWP_MAX_WORLD_CITIES) {
        uwp_clock_world_remove_city(state, cmd_id - IDC_WC_REMOVE_BASE);
        return true;
    }

    return false;
}

int32_t uwp_clock_wndproc(
    UwpClockState *state,
    uint32_t msg,
    uint64_t wparam,
    int64_t lparam
) {
    switch (msg) {
        case UWP_WM_CREATE:
            uwp_clock_init(state);
            return 0;
        case UWP_WM_SIZE: {
            int32_t w = (int32_t)(lparam & 0xFFFF);
            int32_t h = (int32_t)((lparam >> 16) & 0xFFFF);
            state->width = w < UWP_CLOCK_MIN_W ? UWP_CLOCK_MIN_W : w;
            state->height = h < UWP_CLOCK_MIN_H ? UWP_CLOCK_MIN_H : h;
            return 0;
        }
        case UWP_WM_COMMAND:
            return uwp_clock_dispatch_command(state, (uint32_t)(wparam & 0xFFFFu)) ? 0 : 1;
        case UWP_WM_TIMER:
            if ((uint32_t)wparam == UWP_TIMER_ID_TICK) {
                uint64_t delta = lparam > 0 ? (uint64_t)lparam : 100u;
                uwp_clock_tick(state, delta);
                return 0;
            }
            return 1;
        case UWP_WM_LBUTTONDOWN: {
            int32_t x = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t y = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            uint32_t hit = uwp_clock_hit_test(state, x, y);
            if (hit != 0u) {
                uwp_clock_dispatch_command(state, hit);
                return 0;
            }
            return 1;
        }
        case UWP_WM_KEYDOWN:
            switch ((uint32_t)wparam) {
                case UWP_VK_1: return uwp_clock_dispatch_command(state, IDC_NAV_FOCUS) ? 0 : 1;
                case UWP_VK_2: return uwp_clock_dispatch_command(state, IDC_NAV_TIMER) ? 0 : 1;
                case UWP_VK_3: return uwp_clock_dispatch_command(state, IDC_NAV_ALARM) ? 0 : 1;
                case UWP_VK_4: return uwp_clock_dispatch_command(state, IDC_NAV_STOPWATCH) ? 0 : 1;
                case UWP_VK_5: return uwp_clock_dispatch_command(state, IDC_NAV_WORLD_CLOCK) ? 0 : 1;
                case UWP_VK_SPACE:
                    if (state->page == CLOCK_PAGE_FOCUS) {
                        return uwp_clock_dispatch_command(state, IDC_FOCUS_START_PAUSE) ? 0 : 1;
                    }
                    if (state->page == CLOCK_PAGE_STOPWATCH) {
                        return uwp_clock_dispatch_command(state, IDC_SW_START_PAUSE) ? 0 : 1;
                    }
                    return 1;
                case UWP_VK_L:
                    if (state->page == CLOCK_PAGE_STOPWATCH) {
                        return uwp_clock_dispatch_command(state, IDC_SW_LAP) ? 0 : 1;
                    }
                    return 1;
                case UWP_VK_R:
                    if (state->page == CLOCK_PAGE_STOPWATCH) {
                        return uwp_clock_dispatch_command(state, IDC_SW_RESET) ? 0 : 1;
                    }
                    if (state->page == CLOCK_PAGE_FOCUS) {
                        return uwp_clock_dispatch_command(state, IDC_FOCUS_RESET) ? 0 : 1;
                    }
                    return 1;
                case UWP_VK_ESCAPE:
                    return uwp_clock_dispatch_command(state, IDC_ALARM_DISMISS) ? 0 : 1;
                default:
                    return 1;
            }
        case UWP_WM_CLOSE:
            state->closed = true;
            return 0;
        default:
            return 1;
    }
}
