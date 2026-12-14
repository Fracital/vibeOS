/*
 * Windows 11 Weather UWP (Microsoft.Msn.Weather.exe / Microsoft.BingWeather_8wekyb3d8bbwe)
 * C11 reference decompilation for 1:1 Rust port.
 *
 * Covers:
 * - NavigationView sidebar (Forecast, Maps & Radar, Hourly, Historical, Locations, Settings)
 * - Current conditions hero card with atmospheric theme, feels-like, high/low, and alert banner
 * - Scrollable 24-hour forecast strip (8 visible slots, selection, precip probability)
 * - 7-day forecast cards with proportional weekly temperature range bars and day selection
 * - Metrics grid: Humidity, Wind (speed + compass bearing), UV Index, Pressure, Visibility,
 *   Dew Point, Air Quality Index (AQI), and Sunrise/Sunset
 * - Interactive Maps & Radar view (Precipitation, Temperature, Wind, Clouds, Radar layers,
 *   zoom controls, and animation playback)
 * - Saved Locations manager with city catalog, pin default, add/remove, and unit conversion
 * - Exact Win32 / UWP control IDs, layout geometry, hit-testing, and WndProc dispatch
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

#define UWP_VK_ESCAPE      0x1Bu
#define UWP_VK_SPACE       0x20u
#define UWP_VK_LEFT        0x25u
#define UWP_VK_RIGHT       0x27u
#define UWP_VK_1           0x31u
#define UWP_VK_2           0x32u
#define UWP_VK_3           0x33u
#define UWP_VK_4           0x34u
#define UWP_VK_5           0x35u
#define UWP_VK_6           0x36u
#define UWP_VK_C           0x43u
#define UWP_VK_F           0x46u
#define UWP_VK_R           0x52u
#define UWP_VK_F5          0x74u

#define UWP_TIMER_ID_TICK  1u

/* ------------------------------------------------------------------------- */
/* Dialog, menu, and accelerator resource IDs                                */
/* ------------------------------------------------------------------------- */

#define IDD_WEATHER_FORECAST   0x2401u
#define IDD_WEATHER_MAPS       0x2402u
#define IDD_WEATHER_HOURLY     0x2403u
#define IDD_WEATHER_HISTORICAL 0x2404u
#define IDD_WEATHER_LOCATIONS  0x2405u
#define IDD_WEATHER_SETTINGS   0x2406u

#define IDM_WEATHER_MAIN       0x2410u
#define IDM_WEATHER_CONTEXT    0x2411u
#define IDA_WEATHER_ACCEL      0x2420u

/* ------------------------------------------------------------------------- */
/* NavigationView and top header control IDs                                 */
/* ------------------------------------------------------------------------- */

#define ID_NAV_TOGGLE          3001u
#define ID_NAV_FORECAST        3002u
#define ID_NAV_MAPS            3003u
#define ID_NAV_HOURLY          3004u
#define ID_NAV_HISTORICAL      3005u
#define ID_NAV_LOCATIONS       3006u
#define ID_NAV_SETTINGS        3007u
#define ID_PAGE_TITLE          3008u

#define ID_HDR_LOC_PREV        3010u
#define ID_HDR_LOC_NEXT        3011u
#define ID_HDR_LOC_PIN         3012u
#define ID_HDR_UNIT_F          3013u
#define ID_HDR_UNIT_C          3014u
#define ID_HDR_REFRESH         3015u
#define ID_HDR_CITY_LABEL      3016u
#define ID_HDR_UPDATED_LABEL   3017u

/* ------------------------------------------------------------------------- */
/* Forecast page control IDs                                                 */
/* ------------------------------------------------------------------------- */

#define ID_CUR_TEMP_LABEL      3101u
#define ID_CUR_COND_LABEL      3102u
#define ID_CUR_FEELS_LABEL     3103u
#define ID_CUR_HILO_LABEL      3104u
#define ID_ALERT_BANNER        3105u
#define ID_ALERT_DISMISS       3106u

#define ID_HOURLY_PREV         3110u
#define ID_HOURLY_NEXT         3111u
#define ID_HOURLY_SLOT_BASE    3120u /* +0..7 */

#define ID_DAY_CARD_BASE       3140u /* +0..6 */

#define ID_METRIC_HUMIDITY     3160u
#define ID_METRIC_WIND         3161u
#define ID_METRIC_UV           3162u
#define ID_METRIC_PRESSURE     3163u
#define ID_METRIC_VISIBILITY   3164u
#define ID_METRIC_DEWPOINT     3165u
#define ID_METRIC_AQI          3166u
#define ID_METRIC_SUN          3167u

/* ------------------------------------------------------------------------- */
/* Maps & Radar page control IDs                                             */
/* ------------------------------------------------------------------------- */

#define ID_MAP_LAYER_PRECIP    3201u
#define ID_MAP_LAYER_TEMP      3202u
#define ID_MAP_LAYER_WIND      3203u
#define ID_MAP_LAYER_CLOUDS    3204u
#define ID_MAP_LAYER_RADAR     3205u
#define ID_MAP_ZOOM_IN         3206u
#define ID_MAP_ZOOM_OUT        3207u
#define ID_MAP_ZOOM_RESET      3208u
#define ID_MAP_PLAY_PAUSE      3209u
#define ID_MAP_STATUS_LABEL    3210u

/* ------------------------------------------------------------------------- */
/* Hourly detail & Historical page control IDs                               */
/* ------------------------------------------------------------------------- */

#define ID_HR_PAGE_PREV        3301u
#define ID_HR_PAGE_NEXT        3302u
#define ID_HR_METRIC_TEMP      3303u
#define ID_HR_METRIC_PRECIP    3304u
#define ID_HR_METRIC_WIND      3305u

#define ID_HIST_MONTH_PREV     3351u
#define ID_HIST_MONTH_NEXT     3352u
#define ID_HIST_MONTH_LABEL    3353u

/* ------------------------------------------------------------------------- */
/* Locations manager control IDs                                             */
/* ------------------------------------------------------------------------- */

#define ID_LOC_ADD_NEXT        3401u
#define ID_LOC_SELECT_BASE     3410u /* +0..7 */
#define ID_LOC_PIN_BASE        3420u /* +0..7 */
#define ID_LOC_REMOVE_BASE     3430u /* +0..7 */

/* ------------------------------------------------------------------------- */
/* Settings page control IDs                                                 */
/* ------------------------------------------------------------------------- */

#define ID_SET_UNIT_F          3501u
#define ID_SET_UNIT_C          3502u
#define ID_SET_WIND_MPH        3503u
#define ID_SET_WIND_KMH        3504u
#define ID_SET_WIND_MS         3505u
#define ID_SET_PRESS_INHG      3506u
#define ID_SET_PRESS_HPA       3507u
#define ID_SET_THEME_DARK      3508u
#define ID_SET_THEME_LIGHT     3509u
#define ID_SET_THEME_WIN10     3510u
#define ID_SET_AUTO_DETECT     3511u
#define ID_SET_ALERTS_TOGGLE   3512u

/* ------------------------------------------------------------------------- */
/* Capacities and default geometry constants                                 */
/* ------------------------------------------------------------------------- */

#define UWP_WEATHER_DEFAULT_W      1024
#define UWP_WEATHER_DEFAULT_H      720
#define UWP_WEATHER_MIN_W          520
#define UWP_WEATHER_MIN_H          420
#define UWP_WEATHER_NAV_EXPANDED   204
#define UWP_WEATHER_NAV_COMPACT    52
#define UWP_WEATHER_HEADER_H       52

#define UWP_WEATHER_HOURS_COUNT    24u
#define UWP_WEATHER_HOURS_VISIBLE  8u
#define UWP_WEATHER_DAYS_COUNT     7u
#define UWP_WEATHER_MAX_CITIES     8u
#define UWP_WEATHER_CATALOG_COUNT  8u
#define UWP_WEATHER_MAX_HITS       80u

#define UWP_WEATHER_MAP_ZOOM_MIN   1
#define UWP_WEATHER_MAP_ZOOM_MAX   8
#define UWP_WEATHER_MAP_ZOOM_DEF   4

/* ------------------------------------------------------------------------- */
/* Enums and data structures                                                 */
/* ------------------------------------------------------------------------- */

typedef enum UwpWeatherPage {
    WEATHER_PAGE_FORECAST   = 0,
    WEATHER_PAGE_MAPS       = 1,
    WEATHER_PAGE_HOURLY     = 2,
    WEATHER_PAGE_HISTORICAL = 3,
    WEATHER_PAGE_LOCATIONS  = 4,
    WEATHER_PAGE_SETTINGS   = 5
} UwpWeatherPage;

typedef enum UwpWeatherTheme {
    WEATHER_THEME_WIN11_DARK  = 0,
    WEATHER_THEME_WIN11_LIGHT = 1,
    WEATHER_THEME_WIN10_LIGHT = 2
} UwpWeatherTheme;

typedef enum UwpTempUnit {
    TEMP_UNIT_FAHRENHEIT = 0,
    TEMP_UNIT_CELSIUS    = 1
} UwpTempUnit;

typedef enum UwpWindUnit {
    WIND_UNIT_MPH = 0,
    WIND_UNIT_KMH = 1,
    WIND_UNIT_MS  = 2
} UwpWindUnit;

typedef enum UwpPressureUnit {
    PRESSURE_UNIT_INHG = 0,
    PRESSURE_UNIT_HPA  = 1
} UwpPressureUnit;

typedef enum UwpWeatherCondition {
    COND_SUNNY         = 0,
    COND_PARTLY_CLOUDY = 1,
    COND_CLOUDY        = 2,
    COND_RAIN          = 3,
    COND_THUNDERSTORM  = 4,
    COND_SNOW          = 5,
    COND_FOG           = 6,
    COND_CLEAR_NIGHT   = 7
} UwpWeatherCondition;

typedef enum UwpMapLayer {
    MAP_LAYER_PRECIP = 0,
    MAP_LAYER_TEMP   = 1,
    MAP_LAYER_WIND   = 2,
    MAP_LAYER_CLOUDS = 3,
    MAP_LAYER_RADAR  = 4
} UwpMapLayer;

typedef enum UwpHourlyMetric {
    HOURLY_METRIC_TEMP   = 0,
    HOURLY_METRIC_PRECIP = 1,
    HOURLY_METRIC_WIND   = 2
} UwpHourlyMetric;

typedef struct UwpWeatherRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} UwpWeatherRect;

typedef struct UwpWeatherHitRegion {
    uint32_t control_id;
    UwpWeatherRect rect;
} UwpWeatherHitRegion;

typedef struct UwpWeatherLayout {
    int32_t width;
    int32_t height;
    UwpWeatherRect sidebar;
    UwpWeatherRect header;
    UwpWeatherRect content;
    UwpWeatherRect current_card;
    UwpWeatherRect hourly_strip;
    UwpWeatherRect forecast_strip;
    UwpWeatherRect metrics_grid;
    UwpWeatherHitRegion hits[UWP_WEATHER_MAX_HITS];
    uint32_t hit_count;
} UwpWeatherLayout;

typedef struct UwpWeatherHour {
    uint8_t hour_24;             /* 0..23 */
    int16_t temp_f;              /* degrees F */
    uint8_t precip_pct;          /* 0..100 */
    uint8_t humidity_pct;        /* 0..100 */
    uint8_t wind_mph;            /* mph */
    uint8_t uv_index;            /* 0..11 */
    UwpWeatherCondition cond;
} UwpWeatherHour;

typedef struct UwpWeatherDay {
    char label[12];              /* "Today", "Tue", etc. */
    int16_t high_f;
    int16_t low_f;
    uint8_t precip_pct;
    uint8_t humidity_pct;
    uint8_t wind_mph;
    uint8_t uv_max;
    UwpWeatherCondition cond;
} UwpWeatherDay;

typedef struct UwpWeatherCity {
    uint32_t id;
    char name[32];
    char region[32];
    int16_t current_temp_f;
    int16_t feels_like_f;
    int16_t high_f;
    int16_t low_f;
    UwpWeatherCondition cond;
    uint8_t humidity_pct;        /* 0..100 */
    uint8_t wind_mph;
    char wind_dir[4];            /* N, NE, E, SE, S, SW, W, NW */
    uint8_t uv_index;            /* 0..11 */
    uint16_t pressure_inhg_x100; /* e.g., 3012 = 30.12 inHg */
    uint8_t visibility_mi;       /* miles */
    int16_t dew_point_f;
    uint16_t aqi;                /* 0..500 */
    char sunrise[8];             /* "6:42 AM" */
    char sunset[8];              /* "7:58 PM" */
    bool has_alert;
    char alert_title[48];
    bool pinned;
    UwpWeatherHour hourly[UWP_WEATHER_HOURS_COUNT];
    UwpWeatherDay days[UWP_WEATHER_DAYS_COUNT];
} UwpWeatherCity;

typedef struct UwpWeatherSettings {
    UwpTempUnit temp_unit;
    UwpWindUnit wind_unit;
    UwpPressureUnit pressure_unit;
    UwpWeatherTheme theme;
    bool auto_detect_location;
    bool severe_alerts_enabled;
} UwpWeatherSettings;

typedef struct UwpWeatherState {
    int32_t width;
    int32_t height;
    bool sidebar_expanded;
    bool closed;
    UwpWeatherPage page;

    UwpWeatherCity cities[UWP_WEATHER_MAX_CITIES];
    uint32_t city_count;
    uint32_t active_city;
    uint32_t next_catalog_idx;

    uint32_t hourly_scroll;      /* 0..16 */
    uint32_t selected_hour;      /* 0..23 */
    uint32_t selected_day;       /* 0..6 */
    bool alert_dismissed;

    UwpMapLayer map_layer;
    int32_t map_zoom;            /* 1..8 */
    bool map_playing;
    uint32_t map_frame;          /* 0..23 */

    UwpHourlyMetric hourly_metric;
    uint32_t hist_month;         /* 0..11 (Jan..Dec) */

    uint32_t refresh_count;
    uint32_t mins_since_update;
    uint64_t tick_ms;

    UwpWeatherSettings settings;
} UwpWeatherState;

/* ------------------------------------------------------------------------- */
/* Helper functions: unit conversions and labels                             */
/* ------------------------------------------------------------------------- */

static void uwp_copy_str(char *dst, size_t cap, const char *src) {
    if (cap == 0u) {
        return;
    }
    size_t len = strlen(src);
    if (len >= cap) {
        len = cap - 1u;
    }
    memcpy(dst, src, len);
    dst[len] = '\0';
}

int32_t uwp_weather_temp_convert(int16_t temp_f, UwpTempUnit unit) {
    if (unit == TEMP_UNIT_FAHRENHEIT) {
        return (int32_t)temp_f;
    }
    int32_t num = ((int32_t)temp_f - 32) * 5;
    if (num >= 0) {
        return (num + 4) / 9;
    }
    return (num - 4) / 9;
}

uint32_t uwp_weather_wind_convert(uint8_t mph, UwpWindUnit unit) {
    switch (unit) {
        case WIND_UNIT_MPH:
            return (uint32_t)mph;
        case WIND_UNIT_KMH:
            return ((uint32_t)mph * 1609u + 500u) / 1000u;
        case WIND_UNIT_MS:
            return ((uint32_t)mph * 447u + 500u) / 1000u;
    }
    return (uint32_t)mph;
}

uint32_t uwp_weather_pressure_hpa(uint16_t inhg_x100) {
    /* 1 inHg = 33.8639 hPa */
    return ((uint32_t)inhg_x100 * 3386u + 5000u) / 10000u;
}

const char *uwp_weather_condition_name(UwpWeatherCondition cond) {
    switch (cond) {
        case COND_SUNNY:         return "Sunny";
        case COND_PARTLY_CLOUDY: return "Partly cloudy";
        case COND_CLOUDY:        return "Mostly cloudy";
        case COND_RAIN:          return "Light rain";
        case COND_THUNDERSTORM:  return "Thunderstorms";
        case COND_SNOW:          return "Light snow";
        case COND_FOG:           return "Foggy";
        case COND_CLEAR_NIGHT:   return "Clear";
    }
    return "Clear";
}

const char *uwp_weather_uv_label(uint8_t uv) {
    if (uv <= 2u) {
        return "Low";
    }
    if (uv <= 5u) {
        return "Moderate";
    }
    if (uv <= 7u) {
        return "High";
    }
    if (uv <= 10u) {
        return "Very High";
    }
    return "Extreme";
}

const char *uwp_weather_aqi_label(uint16_t aqi) {
    if (aqi <= 50u) {
        return "Good";
    }
    if (aqi <= 100u) {
        return "Moderate";
    }
    if (aqi <= 150u) {
        return "Sensitive";
    }
    if (aqi <= 200u) {
        return "Unhealthy";
    }
    return "Hazardous";
}

const char *uwp_weather_month_name(uint32_t month) {
    static const char *const MONTHS[12] = {
        "January", "February", "March", "April",
        "May", "June", "July", "August",
        "September", "October", "November", "December"
    };
    return MONTHS[month % 12u];
}

/* ------------------------------------------------------------------------- */
/* Seeded city catalog builder                                               */
/* ------------------------------------------------------------------------- */

typedef struct UwpCitySeed {
    uint32_t id;
    const char *name;
    const char *region;
    int16_t temp_f;
    int16_t feels_f;
    int16_t high_f;
    int16_t low_f;
    UwpWeatherCondition cond;
    uint8_t humidity;
    uint8_t wind_mph;
    const char *wind_dir;
    uint8_t uv;
    uint16_t pressure_x100;
    uint8_t visibility_mi;
    int16_t dew_point_f;
    uint16_t aqi;
    const char *sunrise;
    const char *sunset;
    bool has_alert;
    const char *alert_title;
} UwpCitySeed;

static const UwpCitySeed g_city_catalog[UWP_WEATHER_CATALOG_COUNT] = {
    {
        1u, "Seattle", "Washington, US",
        56, 54, 61, 47, COND_PARTLY_CLOUDY,
        74u, 9u, "SW", 3u, 3008u, 10u, 48, 28u,
        "6:52 AM", "7:48 PM", true, "Wind Advisory until 8:00 PM"
    },
    {
        2u, "New York", "New York, US",
        72, 74, 77, 62, COND_SUNNY,
        52u, 11u, "NW", 7u, 3015u, 10u, 53, 42u,
        "6:24 AM", "7:32 PM", false, ""
    },
    {
        3u, "London", "United Kingdom",
        59, 57, 63, 50, COND_RAIN,
        82u, 14u, "W", 2u, 2984u, 6u, 53, 31u,
        "6:18 AM", "7:44 PM", true, "Yellow Rain Warning"
    },
    {
        4u, "Tokyo", "Japan",
        68, 69, 73, 58, COND_CLOUDY,
        64u, 8u, "SE", 5u, 3002u, 9u, 55, 48u,
        "5:31 AM", "6:12 PM", false, ""
    },
    {
        5u, "San Francisco", "California, US",
        63, 62, 67, 53, COND_FOG,
        79u, 13u, "W", 4u, 3011u, 5u, 56, 24u,
        "6:48 AM", "7:39 PM", false, ""
    },
    {
        6u, "Austin", "Texas, US",
        88, 92, 93, 71, COND_SUNNY,
        46u, 10u, "S", 9u, 2996u, 10u, 65, 58u,
        "7:05 AM", "7:55 PM", true, "Heat Advisory in effect"
    },
    {
        7u, "Reykjavik", "Iceland",
        38, 31, 41, 30, COND_SNOW,
        86u, 18u, "NE", 1u, 2948u, 4u, 34, 14u,
        "8:12 AM", "6:05 PM", true, "Winter Weather Advisory"
    },
    {
        8u, "Sydney", "Australia",
        75, 76, 79, 64, COND_PARTLY_CLOUDY,
        58u, 12u, "E", 8u, 3019u, 10u, 59, 21u,
        "6:36 AM", "6:04 PM", false, ""
    }
};

static void uwp_populate_city_from_seed(UwpWeatherCity *city, const UwpCitySeed *seed, bool pinned) {
    static const char *const DAY_NAMES[UWP_WEATHER_DAYS_COUNT] = {
        "Today", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"
    };
    static const int16_t HOUR_DELTA[UWP_WEATHER_HOURS_COUNT] = {
        0, 1, 2, 3, 4, 4, 3, 2, 1, 0, -2, -4,
        -5, -6, -7, -8, -8, -7, -6, -5, -3, -2, -1, 0
    };
    static const int16_t DAY_HI_DELTA[UWP_WEATHER_DAYS_COUNT] = { 0, 2, -3, -1, 4, 3, -2 };
    static const int16_t DAY_LO_DELTA[UWP_WEATHER_DAYS_COUNT] = { 0, 1, -2, -1, 2, 2, -1 };

    memset(city, 0, sizeof(*city));
    city->id = seed->id;
    uwp_copy_str(city->name, sizeof(city->name), seed->name);
    uwp_copy_str(city->region, sizeof(city->region), seed->region);
    city->current_temp_f = seed->temp_f;
    city->feels_like_f = seed->feels_f;
    city->high_f = seed->high_f;
    city->low_f = seed->low_f;
    city->cond = seed->cond;
    city->humidity_pct = seed->humidity;
    city->wind_mph = seed->wind_mph;
    uwp_copy_str(city->wind_dir, sizeof(city->wind_dir), seed->wind_dir);
    city->uv_index = seed->uv;
    city->pressure_inhg_x100 = seed->pressure_x100;
    city->visibility_mi = seed->visibility_mi;
    city->dew_point_f = seed->dew_point_f;
    city->aqi = seed->aqi;
    uwp_copy_str(city->sunrise, sizeof(city->sunrise), seed->sunrise);
    uwp_copy_str(city->sunset, sizeof(city->sunset), seed->sunset);
    city->has_alert = seed->has_alert;
    uwp_copy_str(city->alert_title, sizeof(city->alert_title), seed->alert_title);
    city->pinned = pinned;

    for (uint32_t i = 0u; i < UWP_WEATHER_HOURS_COUNT; ++i) {
        UwpWeatherHour *hr = &city->hourly[i];
        hr->hour_24 = (uint8_t)((12u + i) % 24u);
        hr->temp_f = (int16_t)(seed->temp_f + HOUR_DELTA[i]);
        uint32_t base_precip = (seed->cond == COND_RAIN || seed->cond == COND_SNOW ||
                                seed->cond == COND_THUNDERSTORM) ? 65u : 15u;
        hr->precip_pct = (uint8_t)((base_precip + (i * 7u) % 30u) % 100u);
        uint32_t hum = (uint32_t)seed->humidity + (i % 5u) * 2u;
        hr->humidity_pct = (uint8_t)(hum > 100u ? 100u : hum);
        hr->wind_mph = (uint8_t)(seed->wind_mph + (i % 4u));
        if (hr->hour_24 >= 8u && hr->hour_24 <= 17u) {
            uint32_t dist = hr->hour_24 > 13u ? (hr->hour_24 - 13u) : (13u - hr->hour_24);
            hr->uv_index = (uint8_t)(seed->uv > dist ? seed->uv - dist : 1u);
        } else {
            hr->uv_index = 0u;
        }
        if (hr->hour_24 >= 20u || hr->hour_24 <= 5u) {
            hr->cond = (seed->cond == COND_SUNNY) ? COND_CLEAR_NIGHT : seed->cond;
        } else {
            hr->cond = seed->cond;
        }
    }

    for (uint32_t d = 0u; d < UWP_WEATHER_DAYS_COUNT; ++d) {
        UwpWeatherDay *day = &city->days[d];
        uwp_copy_str(day->label, sizeof(day->label), DAY_NAMES[d]);
        day->high_f = (int16_t)(seed->high_f + DAY_HI_DELTA[d]);
        day->low_f = (int16_t)(seed->low_f + DAY_LO_DELTA[d]);
        uint32_t base_p = (seed->cond == COND_RAIN || seed->cond == COND_SNOW) ? 60u : 10u;
        day->precip_pct = (uint8_t)((base_p + d * 11u) % 95u);
        day->humidity_pct = (uint8_t)((seed->humidity + d * 3u) % 98u);
        day->wind_mph = (uint8_t)(seed->wind_mph + (d % 4u));
        day->uv_max = seed->uv;
        if (d == 0u) {
            day->cond = seed->cond;
        } else if (day->precip_pct >= 55u) {
            day->cond = (seed->cond == COND_SNOW) ? COND_SNOW : COND_RAIN;
        } else if (day->precip_pct >= 30u) {
            day->cond = COND_PARTLY_CLOUDY;
        } else {
            day->cond = COND_SUNNY;
        }
    }
}

void uwp_weather_init(UwpWeatherState *st) {
    memset(st, 0, sizeof(*st));
    st->width = UWP_WEATHER_DEFAULT_W;
    st->height = UWP_WEATHER_DEFAULT_H;
    st->sidebar_expanded = true;
    st->closed = false;
    st->page = WEATHER_PAGE_FORECAST;

    /* Default 4 saved cities: Seattle (pinned), New York, London, Tokyo */
    for (uint32_t i = 0u; i < 4u; ++i) {
        uwp_populate_city_from_seed(&st->cities[i], &g_city_catalog[i], i == 0u);
    }
    st->city_count = 4u;
    st->active_city = 0u;
    st->next_catalog_idx = 4u;

    st->hourly_scroll = 0u;
    st->selected_hour = 0u;
    st->selected_day = 0u;
    st->alert_dismissed = false;

    st->map_layer = MAP_LAYER_RADAR;
    st->map_zoom = UWP_WEATHER_MAP_ZOOM_DEF;
    st->map_playing = false;
    st->map_frame = 0u;

    st->hourly_metric = HOURLY_METRIC_TEMP;
    st->hist_month = 3u; /* April */

    st->refresh_count = 1u;
    st->mins_since_update = 0u;
    st->tick_ms = 0u;

    st->settings.temp_unit = TEMP_UNIT_FAHRENHEIT;
    st->settings.wind_unit = WIND_UNIT_MPH;
    st->settings.pressure_unit = PRESSURE_UNIT_INHG;
    st->settings.theme = WEATHER_THEME_WIN11_DARK;
    st->settings.auto_detect_location = true;
    st->settings.severe_alerts_enabled = true;
}

/* ------------------------------------------------------------------------- */
/* Layout geometry and hit-testing                                           */
/* ------------------------------------------------------------------------- */

static void uwp_add_hit(UwpWeatherLayout *layout, uint32_t id,
                        int32_t x, int32_t y, int32_t w, int32_t h) {
    if (layout->hit_count >= UWP_WEATHER_MAX_HITS || w <= 0 || h <= 0) {
        return;
    }
    UwpWeatherHitRegion *r = &layout->hits[layout->hit_count++];
    r->control_id = id;
    r->rect.x = x;
    r->rect.y = y;
    r->rect.w = w;
    r->rect.h = h;
}

static bool uwp_rect_contains(const UwpWeatherRect *r, int32_t x, int32_t y) {
    return x >= r->x && x < (r->x + r->w) && y >= r->y && y < (r->y + r->h);
}

void uwp_weather_compute_layout(const UwpWeatherState *st, UwpWeatherLayout *out) {
    memset(out, 0, sizeof(*out));
    int32_t w = st->width < UWP_WEATHER_MIN_W ? UWP_WEATHER_MIN_W : st->width;
    int32_t h = st->height < UWP_WEATHER_MIN_H ? UWP_WEATHER_MIN_H : st->height;
    out->width = w;
    out->height = h;

    int32_t nav_w = (st->sidebar_expanded && w >= 680)
                        ? UWP_WEATHER_NAV_EXPANDED
                        : UWP_WEATHER_NAV_COMPACT;

    out->sidebar.x = 0;
    out->sidebar.y = 0;
    out->sidebar.w = nav_w;
    out->sidebar.h = h;

    out->header.x = nav_w;
    out->header.y = 0;
    out->header.w = w - nav_w;
    out->header.h = UWP_WEATHER_HEADER_H;

    out->content.x = nav_w;
    out->content.y = UWP_WEATHER_HEADER_H;
    out->content.w = w - nav_w;
    out->content.h = h - UWP_WEATHER_HEADER_H;

    /* Sidebar hit regions */
    uwp_add_hit(out, ID_NAV_TOGGLE, 8, 10, 36, 32);
    static const uint32_t NAV_IDS[5] = {
        ID_NAV_FORECAST,
        ID_NAV_MAPS,
        ID_NAV_HOURLY,
        ID_NAV_HISTORICAL,
        ID_NAV_LOCATIONS
    };
    for (int32_t i = 0; i < 5; ++i) {
        uwp_add_hit(out, NAV_IDS[i], 6, 56 + i * 44, nav_w - 12, 38);
    }
    uwp_add_hit(out, ID_NAV_SETTINGS, 6, h - 50, nav_w - 12, 38);

    /* Top header hit regions */
    int32_t hx = out->header.x;
    int32_t hr_right = hx + out->header.w - 16;
    uwp_add_hit(out, ID_HDR_LOC_PREV, hx + 16, 12, 28, 28);
    uwp_add_hit(out, ID_HDR_LOC_NEXT, hx + 48, 12, 28, 28);
    uwp_add_hit(out, ID_HDR_REFRESH, hr_right - 76, 12, 76, 28);
    uwp_add_hit(out, ID_HDR_UNIT_C, hr_right - 114, 12, 32, 28);
    uwp_add_hit(out, ID_HDR_UNIT_F, hr_right - 150, 12, 32, 28);
    uwp_add_hit(out, ID_HDR_LOC_PIN, hr_right - 208, 12, 52, 28);

    int32_t cx = out->content.x + 16;
    int32_t cy = out->content.y + 12;
    int32_t cw = out->content.w - 32;

    if (st->page == WEATHER_PAGE_FORECAST) {
        /* Current conditions card */
        int32_t cur_h = 152;
        out->current_card.x = cx;
        out->current_card.y = cy;
        out->current_card.w = cw;
        out->current_card.h = cur_h;

        if (st->city_count > 0u && st->cities[st->active_city].has_alert &&
            st->settings.severe_alerts_enabled && !st->alert_dismissed) {
            uwp_add_hit(out, ID_ALERT_DISMISS, cx + cw - 86, cy + cur_h - 34, 74, 24);
        }

        /* Hourly strip (8 visible cards + prev/next buttons) */
        int32_t hy = cy + cur_h + 12;
        int32_t hh = 114;
        out->hourly_strip.x = cx;
        out->hourly_strip.y = hy;
        out->hourly_strip.w = cw;
        out->hourly_strip.h = hh;

        uwp_add_hit(out, ID_HOURLY_PREV, cx + cw - 68, hy + 6, 28, 24);
        uwp_add_hit(out, ID_HOURLY_NEXT, cx + cw - 36, hy + 6, 28, 24);

        int32_t slot_gap = 6;
        int32_t inner_w = cw - 16;
        int32_t slot_w = (inner_w - slot_gap * 7) / 8;
        if (slot_w < 36) {
            slot_w = 36;
        }
        for (uint32_t i = 0u; i < UWP_WEATHER_HOURS_VISIBLE; ++i) {
            int32_t sx = cx + 8 + (int32_t)i * (slot_w + slot_gap);
            uwp_add_hit(out, ID_HOURLY_SLOT_BASE + i, sx, hy + 34, slot_w, hh - 42);
        }

        /* 7-day forecast strip */
        int32_t fy = hy + hh + 12;
        int32_t fh = 128;
        out->forecast_strip.x = cx;
        out->forecast_strip.y = fy;
        out->forecast_strip.w = cw;
        out->forecast_strip.h = fh;

        int32_t day_gap = 6;
        int32_t day_w = (inner_w - day_gap * 6) / 7;
        if (day_w < 44) {
            day_w = 44;
        }
        for (uint32_t d = 0u; d < UWP_WEATHER_DAYS_COUNT; ++d) {
            int32_t dx = cx + 8 + (int32_t)d * (day_w + day_gap);
            uwp_add_hit(out, ID_DAY_CARD_BASE + d, dx, fy + 32, day_w, fh - 40);
        }

        /* Metrics grid (2 rows x 4 columns: Humidity, Wind, UV, Pressure, Visibility, Dew, AQI, Sun) */
        int32_t my = fy + fh + 12;
        int32_t mh = h - my - 12;
        if (mh < 120) {
            mh = 120;
        }
        out->metrics_grid.x = cx;
        out->metrics_grid.y = my;
        out->metrics_grid.w = cw;
        out->metrics_grid.h = mh;

        int32_t mgap = 8;
        int32_t cell_w = (cw - mgap * 3) / 4;
        int32_t cell_h = (mh - mgap) / 2;
        static const uint32_t METRIC_IDS[8] = {
            ID_METRIC_HUMIDITY, ID_METRIC_WIND, ID_METRIC_UV, ID_METRIC_PRESSURE,
            ID_METRIC_VISIBILITY, ID_METRIC_DEWPOINT, ID_METRIC_AQI, ID_METRIC_SUN
        };
        for (int32_t idx = 0; idx < 8; ++idx) {
            int32_t col = idx % 4;
            int32_t row = idx / 4;
            uwp_add_hit(out, METRIC_IDS[idx],
                        cx + col * (cell_w + mgap),
                        my + row * (cell_h + mgap),
                        cell_w, cell_h);
        }
    } else if (st->page == WEATHER_PAGE_MAPS) {
        static const uint32_t LAYER_IDS[5] = {
            ID_MAP_LAYER_RADAR, ID_MAP_LAYER_PRECIP, ID_MAP_LAYER_TEMP,
            ID_MAP_LAYER_WIND, ID_MAP_LAYER_CLOUDS
        };
        for (int32_t i = 0; i < 5; ++i) {
            uwp_add_hit(out, LAYER_IDS[i], cx + i * 98, cy, 90, 32);
        }
        int32_t by = h - 52;
        uwp_add_hit(out, ID_MAP_PLAY_PAUSE, cx, by, 84, 32);
        uwp_add_hit(out, ID_MAP_ZOOM_OUT, cx + cw - 140, by, 38, 32);
        uwp_add_hit(out, ID_MAP_ZOOM_RESET, cx + cw - 96, by, 52, 32);
        uwp_add_hit(out, ID_MAP_ZOOM_IN, cx + cw - 38, by, 38, 32);
    } else if (st->page == WEATHER_PAGE_HOURLY) {
        uwp_add_hit(out, ID_HR_METRIC_TEMP, cx, cy, 108, 32);
        uwp_add_hit(out, ID_HR_METRIC_PRECIP, cx + 116, cy, 108, 32);
        uwp_add_hit(out, ID_HR_METRIC_WIND, cx + 232, cy, 108, 32);
        uwp_add_hit(out, ID_HR_PAGE_PREV, cx + cw - 120, cy, 56, 32);
        uwp_add_hit(out, ID_HR_PAGE_NEXT, cx + cw - 56, cy, 56, 32);
    } else if (st->page == WEATHER_PAGE_HISTORICAL) {
        uwp_add_hit(out, ID_HIST_MONTH_PREV, cx, cy, 80, 32);
        uwp_add_hit(out, ID_HIST_MONTH_NEXT, cx + 220, cy, 80, 32);
    } else if (st->page == WEATHER_PAGE_LOCATIONS) {
        uwp_add_hit(out, ID_LOC_ADD_NEXT, cx, cy, 136, 34);
        for (uint32_t i = 0u; i < st->city_count; ++i) {
            int32_t ry = cy + 48 + (int32_t)i * 64;
            uwp_add_hit(out, ID_LOC_SELECT_BASE + i, cx, ry, cw - 156, 56);
            uwp_add_hit(out, ID_LOC_PIN_BASE + i, cx + cw - 148, ry + 12, 66, 32);
            uwp_add_hit(out, ID_LOC_REMOVE_BASE + i, cx + cw - 74, ry + 12, 66, 32);
        }
    } else if (st->page == WEATHER_PAGE_SETTINGS) {
        uwp_add_hit(out, ID_SET_UNIT_F, cx, cy + 28, 120, 34);
        uwp_add_hit(out, ID_SET_UNIT_C, cx + 130, cy + 28, 120, 34);

        uwp_add_hit(out, ID_SET_WIND_MPH, cx, cy + 96, 92, 34);
        uwp_add_hit(out, ID_SET_WIND_KMH, cx + 100, cy + 96, 92, 34);
        uwp_add_hit(out, ID_SET_WIND_MS, cx + 200, cy + 96, 92, 34);

        uwp_add_hit(out, ID_SET_PRESS_INHG, cx, cy + 164, 120, 34);
        uwp_add_hit(out, ID_SET_PRESS_HPA, cx + 130, cy + 164, 120, 34);

        uwp_add_hit(out, ID_SET_THEME_DARK, cx, cy + 232, 110, 34);
        uwp_add_hit(out, ID_SET_THEME_LIGHT, cx + 118, cy + 232, 110, 34);
        uwp_add_hit(out, ID_SET_THEME_WIN10, cx + 236, cy + 232, 110, 34);

        uwp_add_hit(out, ID_SET_AUTO_DETECT, cx, cy + 292, 260, 28);
        uwp_add_hit(out, ID_SET_ALERTS_TOGGLE, cx, cy + 328, 260, 28);
    }
}

uint32_t uwp_weather_hit_test(const UwpWeatherLayout *layout, int32_t x, int32_t y) {
    /* Iterate in reverse so top-most controls take precedence */
    for (uint32_t i = layout->hit_count; i > 0u; --i) {
        const UwpWeatherHitRegion *r = &layout->hits[i - 1u];
        if (uwp_rect_contains(&r->rect, x, y)) {
            return r->control_id;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* State transition helpers                                                  */
/* ------------------------------------------------------------------------- */

static void uwp_weather_select_city(UwpWeatherState *st, uint32_t idx) {
    if (st->city_count == 0u || idx >= st->city_count) {
        return;
    }
    st->active_city = idx;
    st->selected_day = 0u;
    st->selected_hour = 0u;
    st->hourly_scroll = 0u;
    st->alert_dismissed = false;
}

static void uwp_weather_pin_city(UwpWeatherState *st, uint32_t idx) {
    if (idx >= st->city_count) {
        return;
    }
    for (uint32_t i = 0u; i < st->city_count; ++i) {
        st->cities[i].pinned = (i == idx);
    }
}

static bool uwp_weather_add_next_city(UwpWeatherState *st) {
    if (st->city_count >= UWP_WEATHER_MAX_CITIES) {
        return false;
    }
    for (uint32_t tries = 0u; tries < UWP_WEATHER_CATALOG_COUNT; ++tries) {
        uint32_t cat_idx = (st->next_catalog_idx + tries) % UWP_WEATHER_CATALOG_COUNT;
        const UwpCitySeed *seed = &g_city_catalog[cat_idx];
        bool exists = false;
        for (uint32_t j = 0u; j < st->city_count; ++j) {
            if (st->cities[j].id == seed->id) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            uwp_populate_city_from_seed(&st->cities[st->city_count], seed, false);
            st->city_count++;
            st->next_catalog_idx = (cat_idx + 1u) % UWP_WEATHER_CATALOG_COUNT;
            return true;
        }
    }
    return false;
}

static bool uwp_weather_remove_city(UwpWeatherState *st, uint32_t idx) {
    if (st->city_count <= 1u || idx >= st->city_count) {
        return false;
    }
    bool was_pinned = st->cities[idx].pinned;
    for (uint32_t i = idx; i + 1u < st->city_count; ++i) {
        st->cities[i] = st->cities[i + 1u];
    }
    st->city_count--;
    if (st->active_city >= st->city_count) {
        st->active_city = st->city_count - 1u;
    }
    if (was_pinned && st->city_count > 0u) {
        st->cities[0].pinned = true;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* Command, keyboard, timer, and WndProc dispatch                            */
/* ------------------------------------------------------------------------- */

bool uwp_weather_dispatch_command(UwpWeatherState *st, uint32_t cmd_id) {
    switch (cmd_id) {
        case ID_NAV_TOGGLE:
            st->sidebar_expanded = !st->sidebar_expanded;
            return true;
        case ID_NAV_FORECAST:
            st->page = WEATHER_PAGE_FORECAST;
            return true;
        case ID_NAV_MAPS:
            st->page = WEATHER_PAGE_MAPS;
            return true;
        case ID_NAV_HOURLY:
            st->page = WEATHER_PAGE_HOURLY;
            return true;
        case ID_NAV_HISTORICAL:
            st->page = WEATHER_PAGE_HISTORICAL;
            return true;
        case ID_NAV_LOCATIONS:
            st->page = WEATHER_PAGE_LOCATIONS;
            return true;
        case ID_NAV_SETTINGS:
            st->page = WEATHER_PAGE_SETTINGS;
            return true;

        case ID_HDR_LOC_PREV:
            if (st->city_count > 1u) {
                uint32_t next = (st->active_city + st->city_count - 1u) % st->city_count;
                uwp_weather_select_city(st, next);
            }
            return true;
        case ID_HDR_LOC_NEXT:
            if (st->city_count > 1u) {
                uint32_t next = (st->active_city + 1u) % st->city_count;
                uwp_weather_select_city(st, next);
            }
            return true;
        case ID_HDR_LOC_PIN:
            uwp_weather_pin_city(st, st->active_city);
            return true;
        case ID_HDR_UNIT_F:
        case ID_SET_UNIT_F:
            st->settings.temp_unit = TEMP_UNIT_FAHRENHEIT;
            return true;
        case ID_HDR_UNIT_C:
        case ID_SET_UNIT_C:
            st->settings.temp_unit = TEMP_UNIT_CELSIUS;
            return true;
        case ID_HDR_REFRESH:
            st->refresh_count++;
            st->mins_since_update = 0u;
            return true;

        case ID_ALERT_DISMISS:
            st->alert_dismissed = true;
            return true;

        case ID_HOURLY_PREV:
        case ID_HR_PAGE_PREV:
            if (st->hourly_scroll >= 4u) {
                st->hourly_scroll -= 4u;
            } else {
                st->hourly_scroll = 0u;
            }
            return true;
        case ID_HOURLY_NEXT:
        case ID_HR_PAGE_NEXT:
            if (st->hourly_scroll + 4u <= (UWP_WEATHER_HOURS_COUNT - UWP_WEATHER_HOURS_VISIBLE)) {
                st->hourly_scroll += 4u;
            } else {
                st->hourly_scroll = UWP_WEATHER_HOURS_COUNT - UWP_WEATHER_HOURS_VISIBLE;
            }
            return true;

        case ID_MAP_LAYER_PRECIP:
            st->map_layer = MAP_LAYER_PRECIP;
            return true;
        case ID_MAP_LAYER_TEMP:
            st->map_layer = MAP_LAYER_TEMP;
            return true;
        case ID_MAP_LAYER_WIND:
            st->map_layer = MAP_LAYER_WIND;
            return true;
        case ID_MAP_LAYER_CLOUDS:
            st->map_layer = MAP_LAYER_CLOUDS;
            return true;
        case ID_MAP_LAYER_RADAR:
            st->map_layer = MAP_LAYER_RADAR;
            return true;
        case ID_MAP_ZOOM_IN:
            if (st->map_zoom < UWP_WEATHER_MAP_ZOOM_MAX) {
                st->map_zoom++;
            }
            return true;
        case ID_MAP_ZOOM_OUT:
            if (st->map_zoom > UWP_WEATHER_MAP_ZOOM_MIN) {
                st->map_zoom--;
            }
            return true;
        case ID_MAP_ZOOM_RESET:
            st->map_zoom = UWP_WEATHER_MAP_ZOOM_DEF;
            return true;
        case ID_MAP_PLAY_PAUSE:
            st->map_playing = !st->map_playing;
            return true;

        case ID_HR_METRIC_TEMP:
            st->hourly_metric = HOURLY_METRIC_TEMP;
            return true;
        case ID_HR_METRIC_PRECIP:
            st->hourly_metric = HOURLY_METRIC_PRECIP;
            return true;
        case ID_HR_METRIC_WIND:
            st->hourly_metric = HOURLY_METRIC_WIND;
            return true;

        case ID_HIST_MONTH_PREV:
            st->hist_month = (st->hist_month + 11u) % 12u;
            return true;
        case ID_HIST_MONTH_NEXT:
            st->hist_month = (st->hist_month + 1u) % 12u;
            return true;

        case ID_LOC_ADD_NEXT:
            return uwp_weather_add_next_city(st);

        case ID_SET_WIND_MPH:
            st->settings.wind_unit = WIND_UNIT_MPH;
            return true;
        case ID_SET_WIND_KMH:
            st->settings.wind_unit = WIND_UNIT_KMH;
            return true;
        case ID_SET_WIND_MS:
            st->settings.wind_unit = WIND_UNIT_MS;
            return true;
        case ID_SET_PRESS_INHG:
            st->settings.pressure_unit = PRESSURE_UNIT_INHG;
            return true;
        case ID_SET_PRESS_HPA:
            st->settings.pressure_unit = PRESSURE_UNIT_HPA;
            return true;
        case ID_SET_THEME_DARK:
            st->settings.theme = WEATHER_THEME_WIN11_DARK;
            return true;
        case ID_SET_THEME_LIGHT:
            st->settings.theme = WEATHER_THEME_WIN11_LIGHT;
            return true;
        case ID_SET_THEME_WIN10:
            st->settings.theme = WEATHER_THEME_WIN10_LIGHT;
            return true;
        case ID_SET_AUTO_DETECT:
            st->settings.auto_detect_location = !st->settings.auto_detect_location;
            return true;
        case ID_SET_ALERTS_TOGGLE:
            st->settings.severe_alerts_enabled = !st->settings.severe_alerts_enabled;
            return true;

        default:
            break;
    }

    if (cmd_id >= ID_HOURLY_SLOT_BASE &&
        cmd_id < ID_HOURLY_SLOT_BASE + UWP_WEATHER_HOURS_VISIBLE) {
        uint32_t slot = cmd_id - ID_HOURLY_SLOT_BASE;
        uint32_t hour_idx = st->hourly_scroll + slot;
        if (hour_idx < UWP_WEATHER_HOURS_COUNT) {
            st->selected_hour = hour_idx;
            return true;
        }
    }

    if (cmd_id >= ID_DAY_CARD_BASE &&
        cmd_id < ID_DAY_CARD_BASE + UWP_WEATHER_DAYS_COUNT) {
        st->selected_day = cmd_id - ID_DAY_CARD_BASE;
        return true;
    }

    if (cmd_id >= ID_LOC_SELECT_BASE &&
        cmd_id < ID_LOC_SELECT_BASE + UWP_WEATHER_MAX_CITIES) {
        uint32_t idx = cmd_id - ID_LOC_SELECT_BASE;
        if (idx < st->city_count) {
            uwp_weather_select_city(st, idx);
            st->page = WEATHER_PAGE_FORECAST;
            return true;
        }
    }

    if (cmd_id >= ID_LOC_PIN_BASE &&
        cmd_id < ID_LOC_PIN_BASE + UWP_WEATHER_MAX_CITIES) {
        uint32_t idx = cmd_id - ID_LOC_PIN_BASE;
        if (idx < st->city_count) {
            uwp_weather_pin_city(st, idx);
            return true;
        }
    }

    if (cmd_id >= ID_LOC_REMOVE_BASE &&
        cmd_id < ID_LOC_REMOVE_BASE + UWP_WEATHER_MAX_CITIES) {
        uint32_t idx = cmd_id - ID_LOC_REMOVE_BASE;
        return uwp_weather_remove_city(st, idx);
    }

    return false;
}

bool uwp_weather_dispatch_keydown(UwpWeatherState *st, uint32_t vk) {
    switch (vk) {
        case UWP_VK_1:
            return uwp_weather_dispatch_command(st, ID_NAV_FORECAST);
        case UWP_VK_2:
            return uwp_weather_dispatch_command(st, ID_NAV_MAPS);
        case UWP_VK_3:
            return uwp_weather_dispatch_command(st, ID_NAV_HOURLY);
        case UWP_VK_4:
            return uwp_weather_dispatch_command(st, ID_NAV_HISTORICAL);
        case UWP_VK_5:
            return uwp_weather_dispatch_command(st, ID_NAV_LOCATIONS);
        case UWP_VK_6:
            return uwp_weather_dispatch_command(st, ID_NAV_SETTINGS);
        case UWP_VK_F:
            return uwp_weather_dispatch_command(st, ID_HDR_UNIT_F);
        case UWP_VK_C:
            return uwp_weather_dispatch_command(st, ID_HDR_UNIT_C);
        case UWP_VK_R:
        case UWP_VK_F5:
            return uwp_weather_dispatch_command(st, ID_HDR_REFRESH);
        case UWP_VK_LEFT:
            if (st->page == WEATHER_PAGE_FORECAST || st->page == WEATHER_PAGE_HOURLY) {
                return uwp_weather_dispatch_command(st, ID_HOURLY_PREV);
            }
            if (st->page == WEATHER_PAGE_HISTORICAL) {
                return uwp_weather_dispatch_command(st, ID_HIST_MONTH_PREV);
            }
            return false;
        case UWP_VK_RIGHT:
            if (st->page == WEATHER_PAGE_FORECAST || st->page == WEATHER_PAGE_HOURLY) {
                return uwp_weather_dispatch_command(st, ID_HOURLY_NEXT);
            }
            if (st->page == WEATHER_PAGE_HISTORICAL) {
                return uwp_weather_dispatch_command(st, ID_HIST_MONTH_NEXT);
            }
            return false;
        case UWP_VK_SPACE:
            if (st->page == WEATHER_PAGE_MAPS) {
                return uwp_weather_dispatch_command(st, ID_MAP_PLAY_PAUSE);
            }
            return false;
        case UWP_VK_ESCAPE:
            return uwp_weather_dispatch_command(st, ID_ALERT_DISMISS);
        default:
            return false;
    }
}

void uwp_weather_tick(UwpWeatherState *st, uint32_t delta_ms) {
    st->tick_ms += (uint64_t)delta_ms;
    if (st->map_playing && delta_ms >= 250u) {
        st->map_frame = (st->map_frame + (delta_ms / 250u)) % 24u;
    }
    st->mins_since_update = (uint32_t)(st->tick_ms / 60000u);
}

int32_t uwp_weather_wndproc(UwpWeatherState *st, uint32_t msg, uint32_t wparam, int32_t lparam) {
    switch (msg) {
        case UWP_WM_CREATE:
            uwp_weather_init(st);
            return 0;
        case UWP_WM_SIZE: {
            int32_t nw = (int32_t)(lparam & 0xFFFF);
            int32_t nh = (int32_t)((lparam >> 16) & 0xFFFF);
            if (nw > 0) {
                st->width = nw < UWP_WEATHER_MIN_W ? UWP_WEATHER_MIN_W : nw;
            }
            if (nh > 0) {
                st->height = nh < UWP_WEATHER_MIN_H ? UWP_WEATHER_MIN_H : nh;
            }
            return 0;
        }
        case UWP_WM_COMMAND:
            return uwp_weather_dispatch_command(st, wparam & 0xFFFFu) ? 0 : 1;
        case UWP_WM_KEYDOWN:
            return uwp_weather_dispatch_keydown(st, wparam) ? 0 : 1;
        case UWP_WM_TIMER:
            if (wparam == UWP_TIMER_ID_TICK) {
                uwp_weather_tick(st, lparam > 0 ? (uint32_t)lparam : 500u);
                return 0;
            }
            return 1;
        case UWP_WM_LBUTTONDOWN: {
            int32_t mx = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t my = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            UwpWeatherLayout layout;
            uwp_weather_compute_layout(st, &layout);
            uint32_t hit = uwp_weather_hit_test(&layout, mx, my);
            if (hit != 0u) {
                return uwp_weather_dispatch_command(st, hit) ? 0 : 1;
            }
            return 1;
        }
        case UWP_WM_CLOSE:
            st->closed = true;
            return 0;
        default:
            return 1;
    }
}
