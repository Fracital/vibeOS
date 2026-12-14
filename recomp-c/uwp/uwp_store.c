/*
 * WinStore.App.exe - Windows 11 Microsoft Store UWP Reference Decompilation (C11)
 * Package Family: Microsoft.WindowsStore_8wekyb3d8bbwe
 * Version: 22408.1401.6.0
 *
 * Self-contained C11 reference implementation covering:
 * - Win32 / UWP resource, dialog, menu, accelerator, and control IDs
 * - Left navigation rail (Home, Apps, Gaming, Library, Downloads, Settings)
 * - Top header bar with back navigation, search input, and theme toggle
 * - Featured hero spotlight carousel with prev/next, slide dots, and CTA
 * - Category filter chips and responsive app card grid with quick install actions
 * - Product detail page with ratings, metadata, and install/update/open controls
 * - Live install queue and downloads manager with pause, resume, cancel, and tick progress
 * - Exact layout geometry, hit-testing, and WndProc command/input/timer dispatch
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* -------------------------------------------------------------------------
 * PE / MSIX Package Metadata & Window Classes
 * ------------------------------------------------------------------------- */

#define STORE_PE_FILE_NAME         "WinStore.App.exe"
#define STORE_PACKAGE_FAMILY       "Microsoft.WindowsStore_8wekyb3d8bbwe"
#define STORE_APP_VERSION          "22408.1401.6.0"
#define STORE_MAIN_WND_CLASS       "ApplicationFrameWindow"
#define STORE_CORE_WND_CLASS       "Windows.UI.Core.CoreWindow"
#define STORE_XAML_ISLAND_CLASS    "Windows.UI.Composition.DesktopWindowContentBridge"

/* -------------------------------------------------------------------------
 * Dialog, Menu, and Accelerator Resource IDs
 * ------------------------------------------------------------------------- */

#define IDD_STORE_MAIN             100U
#define IDD_STORE_DETAIL           101U
#define IDD_STORE_DOWNLOADS        102U
#define IDD_STORE_SETTINGS         103U

#define IDM_STORE_MAIN             200U
#define IDM_STORE_APP_CTX          201U
#define IDA_STORE_ACCEL            300U

/* -------------------------------------------------------------------------
 * Win32 Message & Virtual Key Constants
 * ------------------------------------------------------------------------- */

#define WM_COMMAND                 0x0111U
#define WM_KEYDOWN                 0x0100U
#define WM_TIMER                   0x0113U
#define WM_LBUTTONDOWN             0x0201U
#define WM_MOUSEWHEEL              0x020AU

#define VK_BACK                    0x08U
#define VK_RETURN                  0x0DU
#define VK_ESCAPE                  0x1BU
#define VK_LEFT                    0x25U
#define VK_UP                      0x26U
#define VK_RIGHT                   0x27U
#define VK_DOWN                    0x28U
#define VK_F5                      0x74U
#define VK_KEY_1                   0x31U
#define VK_KEY_2                   0x32U
#define VK_KEY_3                   0x33U
#define VK_KEY_4                   0x34U
#define VK_KEY_5                   0x35U
#define VK_KEY_F                   0x46U
#define VK_KEY_R                   0x52U

#define STORE_TIMER_DOWNLOAD_TICK  1U

/* -------------------------------------------------------------------------
 * Control & Command IDs
 * ------------------------------------------------------------------------- */

#define ID_OK                      1U
#define ID_CANCEL                  2U

/* Left navigation rail controls */
#define ID_NAV_HOME                1001U
#define ID_NAV_APPS                1002U
#define ID_NAV_GAMING              1003U
#define ID_NAV_LIBRARY             1004U
#define ID_NAV_DOWNLOADS           1005U
#define ID_NAV_SETTINGS            1006U
#define ID_NAV_ACCOUNT             1007U

/* Top header controls */
#define ID_HDR_BACK                1101U
#define ID_HDR_SEARCH              1102U
#define ID_HDR_SEARCH_GO           1103U
#define ID_HDR_SEARCH_CLEAR        1104U
#define ID_HDR_THEME               1105U
#define ID_HDR_REFRESH             1106U

/* Featured hero banner controls */
#define ID_HERO_PREV               1201U
#define ID_HERO_NEXT               1202U
#define ID_HERO_ACTION             1203U
#define ID_HERO_DETAILS            1204U
#define ID_HERO_DOT_BASE           1210U

/* Category and library filter chips */
#define ID_CAT_ALL                 1301U
#define ID_CAT_PRODUCTIVITY        1302U
#define ID_CAT_DEVELOPER           1303U
#define ID_CAT_MEDIA               1304U
#define ID_CAT_GAMES               1305U
#define ID_CAT_UTILITIES           1306U

#define ID_LIB_ALL                 1351U
#define ID_LIB_INSTALLED           1352U
#define ID_LIB_UPDATES             1353U
#define ID_LIB_GET_UPDATES         1354U

/* Product detail page controls */
#define ID_DETAIL_PRIMARY          1401U
#define ID_DETAIL_UNINSTALL        1402U
#define ID_DETAIL_SHARE            1403U
#define ID_DETAIL_BACK             1404U

/* Downloads & install queue controls */
#define ID_DL_CHECK_UPDATES        1501U
#define ID_DL_UPDATE_ALL           1502U
#define ID_DL_PAUSE_ALL            1503U
#define ID_DL_RESUME_ALL           1504U
#define ID_DL_CLEAR_DONE           1505U
#define ID_DL_TICK_STEP            1506U

/* Settings dialog controls */
#define ID_SET_AUTO_UPDATE         1601U
#define ID_SET_OFFLINE_PERMS       1602U
#define ID_SET_VIDEO_AUTOPLAY      1603U
#define ID_SET_THEME_DARK          1604U
#define ID_SET_THEME_LIGHT         1605U
#define ID_SET_CLOSE               1606U

/* Dynamic item ID bases */
#define ID_CARD_BASE               2000U
#define ID_CARD_ACTION_BASE        2100U
#define ID_DL_ROW_PAUSE_BASE       2200U
#define ID_DL_ROW_CANCEL_BASE      2300U

/* -------------------------------------------------------------------------
 * Layout Constants
 * ------------------------------------------------------------------------- */

#define STORE_MAX_APPS             16
#define STORE_MAX_HERO             3
#define STORE_MAX_QUEUE            8
#define STORE_MAX_SEARCH_LEN       64

#define STORE_TITLEBAR_H           32
#define STORE_HEADER_H             52
#define STORE_NAV_RAIL_W           76
#define STORE_NAV_ITEM_H           58
#define STORE_STATUSBAR_H          26
#define STORE_CONTENT_PAD          20
#define STORE_HERO_H               210
#define STORE_CHIP_BAR_H           38
#define STORE_CHIP_W               104
#define STORE_CHIP_H               28
#define STORE_CHIP_GAP             8

#define STORE_CARD_W               212
#define STORE_CARD_H               148
#define STORE_CARD_GAP             14
#define STORE_QUEUE_ROW_H          68
#define STORE_QUEUE_GAP            10

/* -------------------------------------------------------------------------
 * Enumerations
 * ------------------------------------------------------------------------- */

typedef enum StoreNavPage {
    STORE_NAV_HOME = 0,
    STORE_NAV_APPS = 1,
    STORE_NAV_GAMING = 2,
    STORE_NAV_LIBRARY = 3,
    STORE_NAV_DOWNLOADS = 4,
    STORE_NAV_SETTINGS = 5
} StoreNavPage;

typedef enum StoreViewMode {
    STORE_VIEW_PAGE = 0,
    STORE_VIEW_DETAIL = 1
} StoreViewMode;

typedef enum StoreCategory {
    STORE_CAT_ALL = 0,
    STORE_CAT_PRODUCTIVITY = 1,
    STORE_CAT_DEVELOPER = 2,
    STORE_CAT_MEDIA = 3,
    STORE_CAT_GAMES = 4,
    STORE_CAT_UTILITIES = 5
} StoreCategory;

typedef enum StoreLibraryFilter {
    STORE_LIB_ALL = 0,
    STORE_LIB_INSTALLED = 1,
    STORE_LIB_UPDATES = 2
} StoreLibraryFilter;

typedef enum StoreDownloadStatus {
    STORE_DL_QUEUED = 0,
    STORE_DL_DOWNLOADING = 1,
    STORE_DL_INSTALLING = 2,
    STORE_DL_PAUSED = 3,
    STORE_DL_COMPLETED = 4,
    STORE_DL_CANCELED = 5
} StoreDownloadStatus;

typedef enum StoreTheme {
    STORE_THEME_DARK = 0,
    STORE_THEME_LIGHT = 1
} StoreTheme;

/* -------------------------------------------------------------------------
 * Geometry & Data Structures
 * ------------------------------------------------------------------------- */

typedef struct StoreRect {
    int32_t x;
    int32_t y;
    int32_t w;
    int32_t h;
} StoreRect;

typedef struct StoreAppEntry {
    uint32_t id;
    const char *name;
    const char *publisher;
    const char *version;
    const char *tagline;
    const char *description;
    StoreCategory category;
    uint32_t size_mb;
    uint16_t rating_tenths;
    uint32_t review_count;
    uint32_t price_cents;
    uint32_t accent_rgba;
    bool installed;
    bool update_available;
    bool is_game;
    bool featured_hero;
} StoreAppEntry;

typedef struct StoreDownloadItem {
    bool active;
    uint32_t app_index;
    StoreDownloadStatus status;
    uint8_t progress_pct;
    uint32_t downloaded_mb;
    uint32_t total_mb;
    uint32_t speed_mbps;
    bool is_update;
} StoreDownloadItem;

typedef struct StoreLayout {
    int32_t width;
    int32_t height;
    StoreRect titlebar;
    StoreRect nav_rail;
    StoreRect header;
    StoreRect content;
    StoreRect search_box;
    StoreRect back_btn;
    StoreRect theme_btn;
    StoreRect hero_banner;
    StoreRect chip_bar;
    StoreRect card_grid;
    StoreRect queue_header;
    StoreRect queue_list;
    StoreRect detail_panel;
    StoreRect statusbar;
    int32_t card_cols;
} StoreLayout;

typedef struct StoreState {
    StoreNavPage nav_page;
    StoreViewMode view_mode;
    StoreCategory category_filter;
    StoreLibraryFilter library_filter;
    StoreTheme theme;

    uint32_t hero_slide;
    uint32_t hero_app_indices[STORE_MAX_HERO];
    uint32_t hero_count;

    StoreAppEntry apps[STORE_MAX_APPS];
    uint32_t app_count;
    uint32_t selected_app;

    StoreDownloadItem queue[STORE_MAX_QUEUE];
    uint32_t queue_count;

    char search_query[STORE_MAX_SEARCH_LEN];
    int32_t scroll_y;
    uint32_t launch_count;
    uint32_t last_launched_app;

    bool auto_update;
    bool offline_perms;
    bool video_autoplay;
    bool signed_in;
    const char *account_name;
    const char *status_message;
} StoreState;

/* -------------------------------------------------------------------------
 * Geometry Helpers
 * ------------------------------------------------------------------------- */

static inline StoreRect store_rect_make(int32_t x, int32_t y, int32_t w, int32_t h) {
    StoreRect r;
    r.x = x;
    r.y = y;
    r.w = (w > 0) ? w : 0;
    r.h = (h > 0) ? h : 0;
    return r;
}

static inline bool store_rect_contains(StoreRect r, int32_t px, int32_t py) {
    return (r.w > 0) && (r.h > 0) &&
           (px >= r.x) && (py >= r.y) &&
           (px < r.x + r.w) && (py < r.y + r.h);
}

static char store_ascii_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static bool store_str_contains_ci(const char *haystack, const char *needle) {
    size_t nlen;
    size_t hlen;
    size_t i;
    size_t j;

    if (!needle || needle[0] == '\0') {
        return true;
    }
    if (!haystack) {
        return false;
    }

    nlen = strlen(needle);
    hlen = strlen(haystack);
    if (nlen > hlen) {
        return false;
    }

    for (i = 0; i + nlen <= hlen; ++i) {
        bool match = true;
        for (j = 0; j < nlen; ++j) {
            if (store_ascii_lower(haystack[i + j]) != store_ascii_lower(needle[j])) {
                match = false;
                break;
            }
        }
        if (match) {
            return true;
        }
    }
    return false;
}

/* -------------------------------------------------------------------------
 * Catalog Initialization
 * ------------------------------------------------------------------------- */

static StoreAppEntry store_make_app(
    uint32_t id,
    const char *name,
    const char *publisher,
    const char *version,
    const char *tagline,
    const char *description,
    StoreCategory category,
    uint32_t size_mb,
    uint16_t rating_tenths,
    uint32_t review_count,
    uint32_t price_cents,
    uint32_t accent_rgba,
    bool installed,
    bool update_available,
    bool is_game,
    bool featured_hero
) {
    StoreAppEntry e;
    e.id = id;
    e.name = name;
    e.publisher = publisher;
    e.version = version;
    e.tagline = tagline;
    e.description = description;
    e.category = category;
    e.size_mb = size_mb;
    e.rating_tenths = rating_tenths;
    e.review_count = review_count;
    e.price_cents = price_cents;
    e.accent_rgba = accent_rgba;
    e.installed = installed;
    e.update_available = update_available;
    e.is_game = is_game;
    e.featured_hero = featured_hero;
    return e;
}

void store_init(StoreState *st) {
    if (!st) {
        return;
    }
    memset(st, 0, sizeof(*st));

    st->nav_page = STORE_NAV_HOME;
    st->view_mode = STORE_VIEW_PAGE;
    st->category_filter = STORE_CAT_ALL;
    st->library_filter = STORE_LIB_ALL;
    st->theme = STORE_THEME_DARK;
    st->hero_slide = 0;
    st->selected_app = 0;
    st->auto_update = true;
    st->offline_perms = true;
    st->video_autoplay = false;
    st->signed_in = true;
    st->account_name = "Local User";
    st->status_message = "Ready";

    st->apps[0] = store_make_app(
        101U, "Windows Terminal", "Microsoft Corporation", "1.21.2361.0",
        "Fast, tabbed terminal for PowerShell, CMD, and WSL",
        "Modern command-line host with GPU-accelerated text rendering, split panes, profiles, and Unicode support.",
        STORE_CAT_DEVELOPER, 42U, 48U, 14820U, 0U, 0x0078D4FFU,
        true, false, false, true
    );
    st->apps[1] = store_make_app(
        102U, "Microsoft PowerToys", "Microsoft Corporation", "0.84.1.0",
        "Power user utilities for Windows 11 productivity",
        "Includes FancyZones, Color Picker, PowerRename, Command Palette, Image Resizer, and Keyboard Manager.",
        STORE_CAT_UTILITIES, 215U, 49U, 22410U, 0U, 0x0099BCFFU,
        true, true, false, true
    );
    st->apps[2] = store_make_app(
        103U, "Visual Studio Code", "Microsoft Corporation", "1.94.2.0",
        "Code editing redefined with extensions and debugging",
        "Lightweight yet full-featured source code editor with Git integration, IntelliSense, and terminal support.",
        STORE_CAT_DEVELOPER, 118U, 48U, 31200U, 0U, 0x0066B8FFU,
        false, false, false, false
    );
    st->apps[3] = store_make_app(
        104U, "Spotify Music", "Spotify AB", "1.2.48.0",
        "Stream songs, albums, and podcasts",
        "Discover new music, curated playlists, and podcasts across desktop and mobile devices.",
        STORE_CAT_MEDIA, 164U, 45U, 48900U, 0U, 0x1DB954FFU,
        true, false, false, false
    );
    st->apps[4] = store_make_app(
        105U, "Discord", "Discord Inc.", "1.0.9163.0",
        "Voice, video, and text chat for communities",
        "Hang out with friends in low-latency voice channels, share screens, and organize servers.",
        STORE_CAT_PRODUCTIVITY, 145U, 46U, 36700U, 0U, 0x5865F2FFU,
        false, false, false, false
    );
    st->apps[5] = store_make_app(
        106U, "Paint.NET", "dotPDN LLC", "5.0.13.0",
        "Layer-based image and photo editor for Windows",
        "Fast raster graphics editor with layers, blend modes, unlimited undo history, and plugin effects.",
        STORE_CAT_MEDIA, 68U, 47U, 12950U, 999U, 0xE74856FFU,
        false, false, false, false
    );
    st->apps[6] = store_make_app(
        107U, "Ubuntu 24.04 LTS", "Canonical Group Limited", "2404.1.12.0",
        "Linux environment on Windows Subsystem for Linux",
        "Run Ubuntu CLI tools, compilers, containers, and shells side by side with Windows apps.",
        STORE_CAT_DEVELOPER, 580U, 46U, 9840U, 0U, 0xE95420FFU,
        true, false, false, false
    );
    st->apps[7] = store_make_app(
        108U, "VLC Media Player", "VideoLAN", "3.0.21.0",
        "Open-source multimedia player for all formats",
        "Plays local files, streams, and optical discs without extra codec packs.",
        STORE_CAT_MEDIA, 84U, 47U, 27650U, 0U, 0xFF8800FFU,
        true, true, false, false
    );
    st->apps[8] = store_make_app(
        109U, "Minecraft Launcher", "Mojang", "2.28.14.0",
        "Unified launcher for Minecraft Java and Bedrock",
        "Manage installations, skins, realms, and updates for Minecraft on Windows.",
        STORE_CAT_GAMES, 320U, 44U, 64200U, 0U, 0x3C8527FFU,
        true, false, true, false
    );
    st->apps[9] = store_make_app(
        110U, "Forza Horizon 5", "Xbox Game Studios", "3.656.386.0",
        "Open-world racing across Mexico",
        "Explore hundreds of cars, seasonal festivals, and multiplayer events with HDR visuals.",
        STORE_CAT_GAMES, 112000U, 47U, 41300U, 5999U, 0xD83B01FFU,
        false, false, true, true
    );
    st->apps[10] = store_make_app(
        111U, "Halo Infinite", "Xbox Game Studios", "6.10025.0.0",
        "Free-to-play arena multiplayer and campaign",
        "Classic Spartan combat with Forge maps, ranked playlists, and seasonal operations.",
        STORE_CAT_GAMES, 48500U, 43U, 38100U, 0U, 0x107C10FFU,
        false, false, true, false
    );
    st->apps[11] = store_make_app(
        112U, "Sea of Thieves", "Rare Ltd", "2.131.540.0",
        "Shared-world pirate adventure with friends",
        "Sail, battle, and hunt for treasure across dynamic seas in solo or crew voyages.",
        STORE_CAT_GAMES, 82400U, 45U, 29400U, 3999U, 0x008272FFU,
        false, false, true, false
    );

    st->app_count = 12U;

    st->hero_app_indices[0] = 0U; /* Windows Terminal */
    st->hero_app_indices[1] = 1U; /* Microsoft PowerToys */
    st->hero_app_indices[2] = 9U; /* Forza Horizon 5 */
    st->hero_count = 3U;

    /* Pre-populate one active update in the download queue so Downloads is immediately live */
    st->queue[0].active = true;
    st->queue[0].app_index = 1U; /* PowerToys update */
    st->queue[0].status = STORE_DL_DOWNLOADING;
    st->queue[0].progress_pct = 35U;
    st->queue[0].total_mb = st->apps[1].size_mb;
    st->queue[0].downloaded_mb = (st->apps[1].size_mb * 35U) / 100U;
    st->queue[0].speed_mbps = 48U;
    st->queue[0].is_update = true;
    st->queue_count = 1U;
}

/* -------------------------------------------------------------------------
 * Filtering & Queue Query Helpers
 * ------------------------------------------------------------------------- */

bool store_app_matches_page(const StoreState *st, uint32_t app_index) {
    const StoreAppEntry *app;

    if (!st || app_index >= st->app_count) {
        return false;
    }
    app = &st->apps[app_index];

    if (st->search_query[0] != '\0') {
        bool hit_name = store_str_contains_ci(app->name, st->search_query);
        bool hit_pub = store_str_contains_ci(app->publisher, st->search_query);
        bool hit_tag = store_str_contains_ci(app->tagline, st->search_query);
        if (!hit_name && !hit_pub && !hit_tag) {
            return false;
        }
    }

    switch (st->nav_page) {
        case STORE_NAV_HOME:
            if (st->category_filter != STORE_CAT_ALL && app->category != st->category_filter) {
                return false;
            }
            return true;
        case STORE_NAV_APPS:
            if (app->is_game) {
                return false;
            }
            if (st->category_filter != STORE_CAT_ALL && app->category != st->category_filter) {
                return false;
            }
            return true;
        case STORE_NAV_GAMING:
            return app->is_game;
        case STORE_NAV_LIBRARY:
            switch (st->library_filter) {
                case STORE_LIB_ALL:
                    return app->installed || app->update_available;
                case STORE_LIB_INSTALLED:
                    return app->installed;
                case STORE_LIB_UPDATES:
                    return app->installed && app->update_available;
            }
            return false;
        case STORE_NAV_DOWNLOADS:
        case STORE_NAV_SETTINGS:
        default:
            return false;
    }
}

uint32_t store_collect_visible_apps(const StoreState *st, uint32_t *out_indices, uint32_t max_out) {
    uint32_t count = 0U;
    uint32_t i;

    if (!st || !out_indices) {
        return 0U;
    }
    for (i = 0U; i < st->app_count && count < max_out; ++i) {
        if (store_app_matches_page(st, i)) {
            out_indices[count++] = i;
        }
    }
    return count;
}

int32_t store_find_queue_slot_for_app(const StoreState *st, uint32_t app_index) {
    uint32_t i;
    if (!st) {
        return -1;
    }
    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active && st->queue[i].app_index == app_index &&
            st->queue[i].status != STORE_DL_COMPLETED &&
            st->queue[i].status != STORE_DL_CANCELED) {
            return (int32_t)i;
        }
    }
    return -1;
}

uint32_t store_active_download_count(const StoreState *st) {
    uint32_t count = 0U;
    uint32_t i;
    if (!st) {
        return 0U;
    }
    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active &&
            (st->queue[i].status == STORE_DL_QUEUED ||
             st->queue[i].status == STORE_DL_DOWNLOADING ||
             st->queue[i].status == STORE_DL_INSTALLING ||
             st->queue[i].status == STORE_DL_PAUSED)) {
            count++;
        }
    }
    return count;
}

uint32_t store_updates_available_count(const StoreState *st) {
    uint32_t count = 0U;
    uint32_t i;
    if (!st) {
        return 0U;
    }
    for (i = 0U; i < st->app_count; ++i) {
        if (st->apps[i].installed && st->apps[i].update_available) {
            count++;
        }
    }
    return count;
}

/* -------------------------------------------------------------------------
 * Install Queue Operations
 * ------------------------------------------------------------------------- */

bool store_enqueue_app(StoreState *st, uint32_t app_index, bool is_update) {
    int32_t existing;
    uint32_t slot;
    bool has_downloading = false;
    uint32_t i;

    if (!st || app_index >= st->app_count) {
        return false;
    }

    existing = store_find_queue_slot_for_app(st, app_index);
    if (existing >= 0) {
        if (st->queue[existing].status == STORE_DL_PAUSED) {
            st->queue[existing].status = STORE_DL_DOWNLOADING;
            st->status_message = "Resumed download";
        }
        return true;
    }

    if (st->queue_count >= STORE_MAX_QUEUE) {
        st->status_message = "Download queue full";
        return false;
    }

    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active &&
            (st->queue[i].status == STORE_DL_DOWNLOADING ||
             st->queue[i].status == STORE_DL_INSTALLING)) {
            has_downloading = true;
            break;
        }
    }

    slot = st->queue_count++;
    st->queue[slot].active = true;
    st->queue[slot].app_index = app_index;
    st->queue[slot].status = has_downloading ? STORE_DL_QUEUED : STORE_DL_DOWNLOADING;
    st->queue[slot].progress_pct = 0U;
    st->queue[slot].downloaded_mb = 0U;
    st->queue[slot].total_mb = st->apps[app_index].size_mb;
    st->queue[slot].speed_mbps = has_downloading ? 0U : 52U;
    st->queue[slot].is_update = is_update;
    st->status_message = is_update ? "Update queued" : "Download started";
    return true;
}

void store_promote_next_queued(StoreState *st) {
    uint32_t i;
    if (!st) {
        return;
    }
    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active &&
            (st->queue[i].status == STORE_DL_DOWNLOADING ||
             st->queue[i].status == STORE_DL_INSTALLING)) {
            return;
        }
    }
    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active && st->queue[i].status == STORE_DL_QUEUED) {
            st->queue[i].status = STORE_DL_DOWNLOADING;
            st->queue[i].speed_mbps = 54U;
            return;
        }
    }
}

uint32_t store_tick_downloads(StoreState *st, uint8_t delta_pct) {
    uint32_t completed_now = 0U;
    uint32_t i;

    if (!st || delta_pct == 0U) {
        return 0U;
    }

    for (i = 0U; i < st->queue_count; ++i) {
        StoreDownloadItem *item = &st->queue[i];
        if (!item->active) {
            continue;
        }
        if (item->status == STORE_DL_DOWNLOADING) {
            uint32_t next_pct = (uint32_t)item->progress_pct + (uint32_t)delta_pct;
            if (next_pct >= 85U) {
                item->progress_pct = 85U;
                item->downloaded_mb = item->total_mb;
                item->status = STORE_DL_INSTALLING;
                item->speed_mbps = 0U;
            } else {
                item->progress_pct = (uint8_t)next_pct;
                item->downloaded_mb = (item->total_mb * next_pct) / 100U;
                item->speed_mbps = 48U + ((i * 7U) % 24U);
            }
        } else if (item->status == STORE_DL_INSTALLING) {
            uint32_t next_pct = (uint32_t)item->progress_pct + (uint32_t)delta_pct;
            if (next_pct >= 100U) {
                item->progress_pct = 100U;
                item->downloaded_mb = item->total_mb;
                item->status = STORE_DL_COMPLETED;
                item->speed_mbps = 0U;
                if (item->app_index < st->app_count) {
                    st->apps[item->app_index].installed = true;
                    st->apps[item->app_index].update_available = false;
                }
                completed_now++;
                st->status_message = "Installation completed";
            } else {
                item->progress_pct = (uint8_t)next_pct;
            }
        }
    }

    store_promote_next_queued(st);
    return completed_now;
}

void store_clear_finished_downloads(StoreState *st) {
    uint32_t write_idx = 0U;
    uint32_t i;

    if (!st) {
        return;
    }
    for (i = 0U; i < st->queue_count; ++i) {
        if (st->queue[i].active &&
            st->queue[i].status != STORE_DL_COMPLETED &&
            st->queue[i].status != STORE_DL_CANCELED) {
            if (write_idx != i) {
                st->queue[write_idx] = st->queue[i];
            }
            write_idx++;
        }
    }
    for (i = write_idx; i < st->queue_count; ++i) {
        memset(&st->queue[i], 0, sizeof(st->queue[i]));
    }
    st->queue_count = write_idx;
}

void store_set_search_query(StoreState *st, const char *query) {
    size_t len;
    if (!st) {
        return;
    }
    if (!query) {
        st->search_query[0] = '\0';
        return;
    }
    len = strlen(query);
    if (len >= STORE_MAX_SEARCH_LEN) {
        len = STORE_MAX_SEARCH_LEN - 1U;
    }
    memcpy(st->search_query, query, len);
    st->search_query[len] = '\0';
    st->scroll_y = 0;
}

/* -------------------------------------------------------------------------
 * Layout Geometry Computation
 * ------------------------------------------------------------------------- */

void store_compute_layout(const StoreState *st, int32_t width, int32_t height, StoreLayout *out) {
    int32_t w = (width > 360) ? width : 360;
    int32_t h = (height > 280) ? height : 280;
    int32_t main_x = STORE_NAV_RAIL_W;
    int32_t main_w = w - STORE_NAV_RAIL_W;
    int32_t body_y = STORE_TITLEBAR_H + STORE_HEADER_H;
    int32_t body_h = h - body_y - STORE_STATUSBAR_H;
    int32_t inner_x = main_x + STORE_CONTENT_PAD;
    int32_t inner_w = main_w - (STORE_CONTENT_PAD * 2);
    int32_t cur_y = body_y + STORE_CONTENT_PAD;
    int32_t search_w;
    int32_t cols;

    if (!st || !out) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->width = w;
    out->height = h;

    out->titlebar = store_rect_make(0, 0, w, STORE_TITLEBAR_H);
    out->nav_rail = store_rect_make(0, STORE_TITLEBAR_H, STORE_NAV_RAIL_W, h - STORE_TITLEBAR_H - STORE_STATUSBAR_H);
    out->header = store_rect_make(main_x, STORE_TITLEBAR_H, main_w, STORE_HEADER_H);
    out->content = store_rect_make(main_x, body_y, main_w, body_h);
    out->statusbar = store_rect_make(0, h - STORE_STATUSBAR_H, w, STORE_STATUSBAR_H);

    out->back_btn = store_rect_make(main_x + 12, STORE_TITLEBAR_H + 10, 32, 32);
    out->theme_btn = store_rect_make(w - 46, STORE_TITLEBAR_H + 10, 32, 32);

    search_w = main_w - 260;
    if (search_w < 160) {
        search_w = 160;
    }
    if (search_w > 460) {
        search_w = 460;
    }
    out->search_box = store_rect_make(main_x + (main_w - search_w) / 2, STORE_TITLEBAR_H + 10, search_w, 32);

    cols = (inner_w + STORE_CARD_GAP) / (STORE_CARD_W + STORE_CARD_GAP);
    if (cols < 1) {
        cols = 1;
    }
    out->card_cols = cols;

    if (st->view_mode == STORE_VIEW_DETAIL) {
        out->detail_panel = store_rect_make(inner_x, cur_y, inner_w, body_h - STORE_CONTENT_PAD * 2);
        return;
    }

    if (st->nav_page == STORE_NAV_HOME || st->nav_page == STORE_NAV_APPS || st->nav_page == STORE_NAV_GAMING) {
        if (st->search_query[0] == '\0' && st->nav_page == STORE_NAV_HOME) {
            out->hero_banner = store_rect_make(inner_x, cur_y, inner_w, STORE_HERO_H);
            cur_y += STORE_HERO_H + 16;
        }
        if (st->nav_page != STORE_NAV_GAMING) {
            out->chip_bar = store_rect_make(inner_x, cur_y, inner_w, STORE_CHIP_BAR_H);
            cur_y += STORE_CHIP_BAR_H + 12;
        }
        out->card_grid = store_rect_make(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
    } else if (st->nav_page == STORE_NAV_LIBRARY) {
        out->chip_bar = store_rect_make(inner_x, cur_y, inner_w, STORE_CHIP_BAR_H);
        cur_y += STORE_CHIP_BAR_H + 14;
        out->card_grid = store_rect_make(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
    } else if (st->nav_page == STORE_NAV_DOWNLOADS) {
        out->queue_header = store_rect_make(inner_x, cur_y, inner_w, 44);
        cur_y += 56;
        out->queue_list = store_rect_make(inner_x, cur_y, inner_w, (body_y + body_h) - cur_y - 12);
    } else if (st->nav_page == STORE_NAV_SETTINGS) {
        out->detail_panel = store_rect_make(inner_x, cur_y, inner_w, body_h - STORE_CONTENT_PAD * 2);
    }
}

StoreRect store_nav_item_rect(const StoreLayout *lay, uint32_t slot) {
    if (!lay) {
        return store_rect_make(0, 0, 0, 0);
    }
    if (slot < 5U) {
        return store_rect_make(
            lay->nav_rail.x + 6,
            lay->nav_rail.y + 8 + (int32_t)slot * STORE_NAV_ITEM_H,
            lay->nav_rail.w - 12,
            STORE_NAV_ITEM_H - 6
        );
    }
    /* Slot 5 = Settings pinned to bottom of nav rail */
    return store_rect_make(
        lay->nav_rail.x + 6,
        lay->nav_rail.y + lay->nav_rail.h - STORE_NAV_ITEM_H - 6,
        lay->nav_rail.w - 12,
        STORE_NAV_ITEM_H - 6
    );
}

StoreRect store_hero_cta_rect(const StoreLayout *lay) {
    if (!lay || lay->hero_banner.h <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->hero_banner.x + 28,
        lay->hero_banner.y + lay->hero_banner.h - 54,
        126,
        34
    );
}

StoreRect store_hero_prev_rect(const StoreLayout *lay) {
    if (!lay || lay->hero_banner.h <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->hero_banner.x + lay->hero_banner.w - 86,
        lay->hero_banner.y + lay->hero_banner.h - 46,
        32,
        28
    );
}

StoreRect store_hero_next_rect(const StoreLayout *lay) {
    if (!lay || lay->hero_banner.h <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->hero_banner.x + lay->hero_banner.w - 46,
        lay->hero_banner.y + lay->hero_banner.h - 46,
        32,
        28
    );
}

StoreRect store_hero_dot_rect(const StoreLayout *lay, uint32_t idx, uint32_t count) {
    int32_t total_w;
    int32_t start_x;
    if (!lay || lay->hero_banner.h <= 0 || count == 0U || idx >= count) {
        return store_rect_make(0, 0, 0, 0);
    }
    total_w = (int32_t)count * 18 - 6;
    start_x = lay->hero_banner.x + (lay->hero_banner.w - total_w) / 2;
    return store_rect_make(start_x + (int32_t)idx * 18, lay->hero_banner.y + lay->hero_banner.h - 20, 12, 12);
}

StoreRect store_chip_rect(const StoreLayout *lay, uint32_t idx) {
    if (!lay || lay->chip_bar.h <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->chip_bar.x + (int32_t)idx * (STORE_CHIP_W + STORE_CHIP_GAP),
        lay->chip_bar.y + 4,
        STORE_CHIP_W,
        STORE_CHIP_H
    );
}

StoreRect store_lib_get_updates_rect(const StoreLayout *lay) {
    if (!lay || lay->chip_bar.h <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->chip_bar.x + lay->chip_bar.w - 130,
        lay->chip_bar.y + 4,
        130,
        STORE_CHIP_H
    );
}

StoreRect store_card_rect(const StoreLayout *lay, uint32_t visible_idx, int32_t scroll_y) {
    int32_t cols;
    int32_t col;
    int32_t row;
    if (!lay || lay->card_grid.w <= 0 || lay->card_cols <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    cols = lay->card_cols;
    col = (int32_t)(visible_idx % (uint32_t)cols);
    row = (int32_t)(visible_idx / (uint32_t)cols);
    return store_rect_make(
        lay->card_grid.x + col * (STORE_CARD_W + STORE_CARD_GAP),
        lay->card_grid.y + row * (STORE_CARD_H + STORE_CARD_GAP) - scroll_y,
        STORE_CARD_W,
        STORE_CARD_H
    );
}

StoreRect store_card_action_rect(StoreRect card) {
    return store_rect_make(card.x + card.w - 86, card.y + card.h - 36, 74, 26);
}

StoreRect store_queue_row_rect(const StoreLayout *lay, uint32_t slot) {
    if (!lay || lay->queue_list.w <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->queue_list.x,
        lay->queue_list.y + (int32_t)slot * (STORE_QUEUE_ROW_H + STORE_QUEUE_GAP),
        lay->queue_list.w,
        STORE_QUEUE_ROW_H
    );
}

StoreRect store_queue_pause_rect(StoreRect row) {
    return store_rect_make(row.x + row.w - 168, row.y + (row.h - 28) / 2, 76, 28);
}

StoreRect store_queue_cancel_rect(StoreRect row) {
    return store_rect_make(row.x + row.w - 84, row.y + (row.h - 28) / 2, 72, 28);
}

StoreRect store_queue_header_btn_rect(const StoreLayout *lay, uint32_t idx) {
    int32_t btn_w = 112;
    int32_t gap = 8;
    if (!lay || lay->queue_header.w <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->queue_header.x + lay->queue_header.w - (int32_t)(4U - idx) * (btn_w + gap) + gap,
        lay->queue_header.y + 8,
        btn_w,
        28
    );
}

StoreRect store_detail_primary_btn_rect(const StoreLayout *lay) {
    if (!lay || lay->detail_panel.w <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(lay->detail_panel.x + 116, lay->detail_panel.y + 84, 132, 34);
}

StoreRect store_detail_uninstall_btn_rect(const StoreLayout *lay) {
    if (!lay || lay->detail_panel.w <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(lay->detail_panel.x + 258, lay->detail_panel.y + 84, 104, 34);
}

StoreRect store_settings_toggle_rect(const StoreLayout *lay, uint32_t row) {
    if (!lay || lay->detail_panel.w <= 0) {
        return store_rect_make(0, 0, 0, 0);
    }
    return store_rect_make(
        lay->detail_panel.x + lay->detail_panel.w - 110,
        lay->detail_panel.y + 56 + (int32_t)row * 54,
        88,
        30
    );
}

/* -------------------------------------------------------------------------
 * Hit Testing
 * ------------------------------------------------------------------------- */

uint32_t store_hit_test(const StoreState *st, const StoreLayout *lay, int32_t px, int32_t py) {
    uint32_t i;

    if (!st || !lay) {
        return 0U;
    }

    /* Nav rail */
    if (store_rect_contains(lay->nav_rail, px, py)) {
        static const uint32_t nav_ids[6] = {
            ID_NAV_HOME, ID_NAV_APPS, ID_NAV_GAMING,
            ID_NAV_LIBRARY, ID_NAV_DOWNLOADS, ID_NAV_SETTINGS
        };
        for (i = 0U; i < 6U; ++i) {
            if (store_rect_contains(store_nav_item_rect(lay, i), px, py)) {
                return nav_ids[i];
            }
        }
        return 0U;
    }

    /* Header */
    if (store_rect_contains(lay->header, px, py)) {
        if (store_rect_contains(lay->back_btn, px, py)) {
            return ID_HDR_BACK;
        }
        if (store_rect_contains(lay->theme_btn, px, py)) {
            return ID_HDR_THEME;
        }
        if (store_rect_contains(lay->search_box, px, py)) {
            StoreRect clear_r = store_rect_make(
                lay->search_box.x + lay->search_box.w - 30,
                lay->search_box.y + 4,
                24,
                24
            );
            if (st->search_query[0] != '\0' && store_rect_contains(clear_r, px, py)) {
                return ID_HDR_SEARCH_CLEAR;
            }
            return ID_HDR_SEARCH;
        }
        return 0U;
    }

    /* Product detail view */
    if (st->view_mode == STORE_VIEW_DETAIL) {
        if (store_rect_contains(store_detail_primary_btn_rect(lay), px, py)) {
            return ID_DETAIL_PRIMARY;
        }
        if (st->selected_app < st->app_count && st->apps[st->selected_app].installed &&
            store_rect_contains(store_detail_uninstall_btn_rect(lay), px, py)) {
            return ID_DETAIL_UNINSTALL;
        }
        return 0U;
    }

    /* Settings page */
    if (st->nav_page == STORE_NAV_SETTINGS) {
        static const uint32_t set_ids[4] = {
            ID_SET_AUTO_UPDATE, ID_SET_OFFLINE_PERMS, ID_SET_VIDEO_AUTOPLAY, ID_HDR_THEME
        };
        for (i = 0U; i < 4U; ++i) {
            if (store_rect_contains(store_settings_toggle_rect(lay, i), px, py)) {
                return set_ids[i];
            }
        }
        return 0U;
    }

    /* Downloads page */
    if (st->nav_page == STORE_NAV_DOWNLOADS) {
        static const uint32_t hdr_ids[4] = {
            ID_DL_UPDATE_ALL, ID_DL_PAUSE_ALL, ID_DL_RESUME_ALL, ID_DL_CLEAR_DONE
        };
        for (i = 0U; i < 4U; ++i) {
            if (store_rect_contains(store_queue_header_btn_rect(lay, i), px, py)) {
                return hdr_ids[i];
            }
        }
        for (i = 0U; i < st->queue_count; ++i) {
            StoreRect row = store_queue_row_rect(lay, i);
            if (store_rect_contains(store_queue_pause_rect(row), px, py)) {
                return ID_DL_ROW_PAUSE_BASE + i;
            }
            if (store_rect_contains(store_queue_cancel_rect(row), px, py)) {
                return ID_DL_ROW_CANCEL_BASE + i;
            }
        }
        return 0U;
    }

    /* Hero banner */
    if (lay->hero_banner.h > 0 && store_rect_contains(lay->hero_banner, px, py)) {
        if (store_rect_contains(store_hero_cta_rect(lay), px, py)) {
            return ID_HERO_ACTION;
        }
        if (store_rect_contains(store_hero_prev_rect(lay), px, py)) {
            return ID_HERO_PREV;
        }
        if (store_rect_contains(store_hero_next_rect(lay), px, py)) {
            return ID_HERO_NEXT;
        }
        for (i = 0U; i < st->hero_count; ++i) {
            if (store_rect_contains(store_hero_dot_rect(lay, i, st->hero_count), px, py)) {
                return ID_HERO_DOT_BASE + i;
            }
        }
        return ID_HERO_DETAILS;
    }

    /* Category or Library filter chips */
    if (lay->chip_bar.h > 0 && store_rect_contains(lay->chip_bar, px, py)) {
        if (st->nav_page == STORE_NAV_LIBRARY) {
            static const uint32_t lib_ids[3] = {
                ID_LIB_ALL, ID_LIB_INSTALLED, ID_LIB_UPDATES
            };
            for (i = 0U; i < 3U; ++i) {
                if (store_rect_contains(store_chip_rect(lay, i), px, py)) {
                    return lib_ids[i];
                }
            }
            if (store_rect_contains(store_lib_get_updates_rect(lay), px, py)) {
                return ID_LIB_GET_UPDATES;
            }
        } else {
            static const uint32_t cat_ids[6] = {
                ID_CAT_ALL, ID_CAT_PRODUCTIVITY, ID_CAT_DEVELOPER,
                ID_CAT_MEDIA, ID_CAT_GAMES, ID_CAT_UTILITIES
            };
            uint32_t chip_count = (st->nav_page == STORE_NAV_APPS) ? 5U : 6U;
            for (i = 0U; i < chip_count; ++i) {
                if (store_rect_contains(store_chip_rect(lay, i), px, py)) {
                    return cat_ids[i];
                }
            }
        }
        return 0U;
    }

    /* App card grid */
    if (lay->card_grid.h > 0 && store_rect_contains(lay->card_grid, px, py)) {
        uint32_t vis[STORE_MAX_APPS];
        uint32_t vis_count = store_collect_visible_apps(st, vis, STORE_MAX_APPS);
        for (i = 0U; i < vis_count; ++i) {
            StoreRect card = store_card_rect(lay, i, st->scroll_y);
            if (store_rect_contains(card, px, py)) {
                if (store_rect_contains(store_card_action_rect(card), px, py)) {
                    return ID_CARD_ACTION_BASE + vis[i];
                }
                return ID_CARD_BASE + vis[i];
            }
        }
    }

    return 0U;
}

/* -------------------------------------------------------------------------
 * Command Dispatch & State Transitions
 * ------------------------------------------------------------------------- */

static bool store_trigger_app_primary_action(StoreState *st, uint32_t app_index) {
    StoreAppEntry *app;
    if (!st || app_index >= st->app_count) {
        return false;
    }
    app = &st->apps[app_index];
    if (app->installed && !app->update_available) {
        st->launch_count++;
        st->last_launched_app = app_index;
        st->status_message = "Launched app";
        return true;
    }
    return store_enqueue_app(st, app_index, app->installed && app->update_available);
}

bool store_dispatch_command(StoreState *st, uint32_t cmd_id) {
    uint32_t i;

    if (!st) {
        return false;
    }

    /* Dynamic card click -> open product detail */
    if (cmd_id >= ID_CARD_BASE && cmd_id < ID_CARD_BASE + STORE_MAX_APPS) {
        uint32_t app_idx = cmd_id - ID_CARD_BASE;
        if (app_idx < st->app_count) {
            st->selected_app = app_idx;
            st->view_mode = STORE_VIEW_DETAIL;
            st->status_message = "Viewing product details";
            return true;
        }
        return false;
    }

    /* Dynamic card quick-action button -> install / update / open */
    if (cmd_id >= ID_CARD_ACTION_BASE && cmd_id < ID_CARD_ACTION_BASE + STORE_MAX_APPS) {
        uint32_t app_idx = cmd_id - ID_CARD_ACTION_BASE;
        return store_trigger_app_primary_action(st, app_idx);
    }

    /* Dynamic hero slide dots */
    if (cmd_id >= ID_HERO_DOT_BASE && cmd_id < ID_HERO_DOT_BASE + STORE_MAX_HERO) {
        uint32_t slide = cmd_id - ID_HERO_DOT_BASE;
        if (slide < st->hero_count) {
            st->hero_slide = slide;
            return true;
        }
        return false;
    }

    /* Dynamic download queue row pause/resume */
    if (cmd_id >= ID_DL_ROW_PAUSE_BASE && cmd_id < ID_DL_ROW_PAUSE_BASE + STORE_MAX_QUEUE) {
        uint32_t slot = cmd_id - ID_DL_ROW_PAUSE_BASE;
        if (slot < st->queue_count && st->queue[slot].active) {
            StoreDownloadStatus cur = st->queue[slot].status;
            if (cur == STORE_DL_DOWNLOADING || cur == STORE_DL_QUEUED) {
                st->queue[slot].status = STORE_DL_PAUSED;
                st->queue[slot].speed_mbps = 0U;
                st->status_message = "Download paused";
                store_promote_next_queued(st);
                return true;
            }
            if (cur == STORE_DL_PAUSED) {
                st->queue[slot].status = STORE_DL_DOWNLOADING;
                st->queue[slot].speed_mbps = 50U;
                st->status_message = "Download resumed";
                return true;
            }
        }
        return false;
    }

    /* Dynamic download queue row cancel */
    if (cmd_id >= ID_DL_ROW_CANCEL_BASE && cmd_id < ID_DL_ROW_CANCEL_BASE + STORE_MAX_QUEUE) {
        uint32_t slot = cmd_id - ID_DL_ROW_CANCEL_BASE;
        if (slot < st->queue_count && st->queue[slot].active) {
            st->queue[slot].status = STORE_DL_CANCELED;
            st->queue[slot].speed_mbps = 0U;
            st->status_message = "Download canceled";
            store_promote_next_queued(st);
            return true;
        }
        return false;
    }

    switch (cmd_id) {
        case ID_NAV_HOME:
            st->nav_page = STORE_NAV_HOME;
            st->view_mode = STORE_VIEW_PAGE;
            st->scroll_y = 0;
            st->status_message = "Home";
            return true;

        case ID_NAV_APPS:
            st->nav_page = STORE_NAV_APPS;
            st->view_mode = STORE_VIEW_PAGE;
            if (st->category_filter == STORE_CAT_GAMES) {
                st->category_filter = STORE_CAT_ALL;
            }
            st->scroll_y = 0;
            st->status_message = "Apps";
            return true;

        case ID_NAV_GAMING:
            st->nav_page = STORE_NAV_GAMING;
            st->view_mode = STORE_VIEW_PAGE;
            st->scroll_y = 0;
            st->status_message = "Gaming";
            return true;

        case ID_NAV_LIBRARY:
            st->nav_page = STORE_NAV_LIBRARY;
            st->view_mode = STORE_VIEW_PAGE;
            st->scroll_y = 0;
            st->status_message = "Library";
            return true;

        case ID_NAV_DOWNLOADS:
            st->nav_page = STORE_NAV_DOWNLOADS;
            st->view_mode = STORE_VIEW_PAGE;
            st->scroll_y = 0;
            st->status_message = "Downloads";
            return true;

        case ID_NAV_SETTINGS:
            st->nav_page = STORE_NAV_SETTINGS;
            st->view_mode = STORE_VIEW_PAGE;
            st->scroll_y = 0;
            st->status_message = "Settings";
            return true;

        case ID_HDR_BACK:
        case ID_DETAIL_BACK:
            if (st->view_mode == STORE_VIEW_DETAIL) {
                st->view_mode = STORE_VIEW_PAGE;
                st->status_message = "Returned to catalog";
                return true;
            }
            if (st->nav_page != STORE_NAV_HOME) {
                st->nav_page = STORE_NAV_HOME;
                st->scroll_y = 0;
                return true;
            }
            return false;

        case ID_HDR_SEARCH_CLEAR:
            st->search_query[0] = '\0';
            st->scroll_y = 0;
            st->status_message = "Search cleared";
            return true;

        case ID_HDR_THEME:
            st->theme = (st->theme == STORE_THEME_DARK) ? STORE_THEME_LIGHT : STORE_THEME_DARK;
            st->status_message = (st->theme == STORE_THEME_DARK) ? "Dark theme" : "Light theme";
            return true;

        case ID_HERO_PREV:
            if (st->hero_count > 0U) {
                st->hero_slide = (st->hero_slide == 0U) ? (st->hero_count - 1U) : (st->hero_slide - 1U);
                return true;
            }
            return false;

        case ID_HERO_NEXT:
            if (st->hero_count > 0U) {
                st->hero_slide = (st->hero_slide + 1U) % st->hero_count;
                return true;
            }
            return false;

        case ID_HERO_ACTION:
            if (st->hero_slide < st->hero_count) {
                return store_trigger_app_primary_action(st, st->hero_app_indices[st->hero_slide]);
            }
            return false;

        case ID_HERO_DETAILS:
            if (st->hero_slide < st->hero_count) {
                st->selected_app = st->hero_app_indices[st->hero_slide];
                st->view_mode = STORE_VIEW_DETAIL;
                return true;
            }
            return false;

        case ID_CAT_ALL:
            st->category_filter = STORE_CAT_ALL;
            st->scroll_y = 0;
            return true;
        case ID_CAT_PRODUCTIVITY:
            st->category_filter = STORE_CAT_PRODUCTIVITY;
            st->scroll_y = 0;
            return true;
        case ID_CAT_DEVELOPER:
            st->category_filter = STORE_CAT_DEVELOPER;
            st->scroll_y = 0;
            return true;
        case ID_CAT_MEDIA:
            st->category_filter = STORE_CAT_MEDIA;
            st->scroll_y = 0;
            return true;
        case ID_CAT_GAMES:
            st->category_filter = STORE_CAT_GAMES;
            st->scroll_y = 0;
            return true;
        case ID_CAT_UTILITIES:
            st->category_filter = STORE_CAT_UTILITIES;
            st->scroll_y = 0;
            return true;

        case ID_LIB_ALL:
            st->library_filter = STORE_LIB_ALL;
            return true;
        case ID_LIB_INSTALLED:
            st->library_filter = STORE_LIB_INSTALLED;
            return true;
        case ID_LIB_UPDATES:
            st->library_filter = STORE_LIB_UPDATES;
            return true;

        case ID_LIB_GET_UPDATES:
        case ID_DL_CHECK_UPDATES:
        case ID_DL_UPDATE_ALL: {
            uint32_t queued = 0U;
            for (i = 0U; i < st->app_count; ++i) {
                if (st->apps[i].installed && st->apps[i].update_available) {
                    if (store_enqueue_app(st, i, true)) {
                        queued++;
                    }
                }
            }
            st->status_message = (queued > 0U) ? "Updates queued" : "All apps up to date";
            return true;
        }

        case ID_DETAIL_PRIMARY:
            return store_trigger_app_primary_action(st, st->selected_app);

        case ID_DETAIL_UNINSTALL:
            if (st->selected_app < st->app_count && st->apps[st->selected_app].installed) {
                st->apps[st->selected_app].installed = false;
                st->apps[st->selected_app].update_available = false;
                st->status_message = "App uninstalled";
                return true;
            }
            return false;

        case ID_DL_PAUSE_ALL:
            for (i = 0U; i < st->queue_count; ++i) {
                if (st->queue[i].active &&
                    (st->queue[i].status == STORE_DL_DOWNLOADING ||
                     st->queue[i].status == STORE_DL_QUEUED)) {
                    st->queue[i].status = STORE_DL_PAUSED;
                    st->queue[i].speed_mbps = 0U;
                }
            }
            st->status_message = "All downloads paused";
            return true;

        case ID_DL_RESUME_ALL:
            for (i = 0U; i < st->queue_count; ++i) {
                if (st->queue[i].active && st->queue[i].status == STORE_DL_PAUSED) {
                    st->queue[i].status = STORE_DL_QUEUED;
                }
            }
            store_promote_next_queued(st);
            st->status_message = "Downloads resumed";
            return true;

        case ID_DL_CLEAR_DONE:
            store_clear_finished_downloads(st);
            st->status_message = "Cleared finished downloads";
            return true;

        case ID_DL_TICK_STEP:
            (void)store_tick_downloads(st, 20U);
            return true;

        case ID_SET_AUTO_UPDATE:
            st->auto_update = !st->auto_update;
            return true;
        case ID_SET_OFFLINE_PERMS:
            st->offline_perms = !st->offline_perms;
            return true;
        case ID_SET_VIDEO_AUTOPLAY:
            st->video_autoplay = !st->video_autoplay;
            return true;
        case ID_SET_THEME_DARK:
            st->theme = STORE_THEME_DARK;
            return true;
        case ID_SET_THEME_LIGHT:
            st->theme = STORE_THEME_LIGHT;
            return true;

        default:
            return false;
    }
}

/* -------------------------------------------------------------------------
 * WndProc Message Router
 * ------------------------------------------------------------------------- */

intptr_t store_wnd_proc(
    StoreState *st,
    uint32_t msg,
    uintptr_t wparam,
    intptr_t lparam,
    int32_t width,
    int32_t height
) {
    if (!st) {
        return 0;
    }

    switch (msg) {
        case WM_COMMAND: {
            uint32_t cmd_id = (uint32_t)(wparam & 0xFFFFU);
            return store_dispatch_command(st, cmd_id) ? 1 : 0;
        }

        case WM_LBUTTONDOWN: {
            int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            StoreLayout lay;
            uint32_t hit_id;
            store_compute_layout(st, width, height, &lay);
            hit_id = store_hit_test(st, &lay, px, py);
            if (hit_id != 0U) {
                return store_dispatch_command(st, hit_id) ? 1 : 0;
            }
            return 0;
        }

        case WM_MOUSEWHEEL: {
            int16_t delta = (int16_t)((wparam >> 16) & 0xFFFFU);
            if (delta > 0) {
                st->scroll_y -= 48;
                if (st->scroll_y < 0) {
                    st->scroll_y = 0;
                }
            } else if (delta < 0) {
                st->scroll_y += 48;
                if (st->scroll_y > 600) {
                    st->scroll_y = 600;
                }
            }
            return 1;
        }

        case WM_TIMER: {
            if ((uint32_t)wparam == STORE_TIMER_DOWNLOAD_TICK) {
                (void)store_tick_downloads(st, 15U);
                return 1;
            }
            return 0;
        }

        case WM_KEYDOWN: {
            uint32_t vk = (uint32_t)wparam;
            switch (vk) {
                case VK_ESCAPE:
                case VK_BACK:
                    return store_dispatch_command(st, ID_HDR_BACK) ? 1 : 0;
                case VK_LEFT:
                    if (st->nav_page == STORE_NAV_HOME && st->view_mode == STORE_VIEW_PAGE) {
                        return store_dispatch_command(st, ID_HERO_PREV) ? 1 : 0;
                    }
                    return 0;
                case VK_RIGHT:
                    if (st->nav_page == STORE_NAV_HOME && st->view_mode == STORE_VIEW_PAGE) {
                        return store_dispatch_command(st, ID_HERO_NEXT) ? 1 : 0;
                    }
                    return 0;
                case VK_F5:
                    return store_dispatch_command(st, ID_DL_CHECK_UPDATES) ? 1 : 0;
                case VK_KEY_1:
                    return store_dispatch_command(st, ID_NAV_HOME) ? 1 : 0;
                case VK_KEY_2:
                    return store_dispatch_command(st, ID_NAV_APPS) ? 1 : 0;
                case VK_KEY_3:
                    return store_dispatch_command(st, ID_NAV_GAMING) ? 1 : 0;
                case VK_KEY_4:
                    return store_dispatch_command(st, ID_NAV_LIBRARY) ? 1 : 0;
                case VK_KEY_5:
                    return store_dispatch_command(st, ID_NAV_DOWNLOADS) ? 1 : 0;
                default:
                    return 0;
            }
        }

        default:
            return 0;
    }
}
